import { describe, expect, it } from 'vitest';

import { FairLine, mapLimited, orderedLimited, taskLimiter } from './limited';

/** A task that ends when told, and how many ran at once. */
function counted(): { run: (name: string) => Promise<string>; end: (name: string) => void; started: string[]; most: () => number } {
  const started: string[] = [];
  const open = new Map<string, () => void>();
  let running = 0;
  let most = 0;
  return {
    started,
    most: () => most,
    run: (name) => {
      started.push(name);
      running += 1;
      most = Math.max(most, running);
      return new Promise((done) =>
        open.set(name, () => {
          running -= 1;
          done(name.toUpperCase());
        }),
      );
    },
    end: (name) => open.get(name)!(),
  };
}

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('mapLimited', () => {
  it('runs at most the limit at once and answers in the items\' order', async () => {
    const c = counted();
    const all = mapLimited(['a', 'b', 'c', 'd'], 2, c.run);
    await settled();
    expect(c.started).toEqual(['a', 'b']);
    c.end('b');
    await settled();
    expect(c.started).toEqual(['a', 'b', 'c']);
    for (const n of ['c', 'a']) c.end(n);
    await settled();
    c.end('d');
    expect(await all).toEqual(['A', 'B', 'C', 'D']);
    expect(c.most()).toBe(2);
    expect(await mapLimited([], 3, c.run)).toEqual([]);
  });

  it('starts nothing after a failure and throws it once the running ones ended', async () => {
    const c = counted();
    const all = mapLimited(['x', 'bad', 'y', 'z'], 2, (n) => (n === 'bad' ? Promise.reject(new Error('no')) : c.run(n)));
    let thrown: unknown = null;
    void all.catch((e: unknown) => (thrown = e));
    await settled();
    expect([c.started, thrown]).toEqual([['x'], null]);
    c.end('x');
    await expect(all).rejects.toThrow('no');
    expect(c.started).toEqual(['x']);
  });
});

describe('taskLimiter', () => {
  it('gives a place freed to the next one waiting, also after a failure', async () => {
    const c = counted();
    const limited = taskLimiter(1);
    const bad = limited(() => Promise.reject(new Error('first')));
    const rest = ['a', 'b'].map((n) => limited(() => c.run(n)));
    await expect(bad).rejects.toThrow('first');
    await settled();
    expect(c.started).toEqual(['a']);
    c.end('a');
    await settled();
    expect(c.started).toEqual(['a', 'b']);
    c.end('b');
    expect(await Promise.all(rest)).toEqual(['A', 'B']);
    expect(c.most()).toBe(1);
  });

  it('gives a place freed to the group with the fewest running, so one of its own does not wait for all of another\'s', async () => {
    const c = counted();
    const limited = taskLimiter(2);
    const all = [...['a1', 'a2', 'a3', 'a4'].map((n) => limited(() => c.run(n), 'a')), ...['b1', 'b2'].map((n) => limited(() => c.run(n), 'b'))];
    await settled();
    expect(c.started).toEqual(['a1', 'a2']);
    // b has none running: its first goes ahead of a's waiting ones, then the two share the places.
    for (const [end, next] of [['a1', 'b1'], ['b1', 'b2'], ['a2', 'a3'], ['b2', 'a4']] as const) {
      c.end(end);
      await settled();
      expect(c.started.at(-1)).toBe(next);
    }
    for (const n of ['a3', 'a4']) c.end(n);
    expect(await Promise.all(all)).toEqual(['A1', 'A2', 'A3', 'A4', 'B1', 'B2']);
    expect(c.most()).toBe(2);
  });
});

describe('FairLine', () => {
  it('takes turns between the groups where one place is all there is, each group in its own order', () => {
    const line = new FairLine<string>();
    for (const n of ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'c1']) line.add(n[0]!, n);
    const went: string[] = [];
    for (let job = line.take(); job !== undefined; job = line.take()) {
      went.push(job);
      line.ended(job[0]!);
      // One that comes back while another waits has had its turn already.
      if (job === 'c1') line.add('c', 'c2');
    }
    expect(went).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'c2', 'a3', 'a4']);
  });

  it('counts what a group has running elsewhere, and hands back what waits in the order it came', () => {
    const line = new FairLine<string>();
    line.started('a');
    line.add('a', 'a1');
    line.add('b', 'b1');
    line.add('b', 'b2');
    expect([line.size, line.peek(), line.take()]).toEqual([3, 'b1', 'b1']);
    // One of each runs: the longest waiting goes.
    expect(line.peek()).toBe('a1');
    line.ended('b');
    expect(line.peek()).toBe('b2');
    expect([line.clear(), line.size, line.take()]).toEqual([['a1', 'b2'], 0, undefined]);
  });
});

describe('orderedLimited', () => {
  /** Items handed out one at a time, and how many were asked for. */
  async function* source(names: readonly string[], asked: string[]): AsyncGenerator<string> {
    for (const n of names) {
      asked.push(n);
      yield n;
    }
  }

  it('holds at most the limit of results, given in the items\' order, and asks for an item only when there is room', async () => {
    const c = counted();
    const asked: string[] = [];
    const got: string[] = [];
    const out = orderedLimited(source(['a', 'b', 'c', 'd'], asked), 2, c.run);
    const first = out.next();
    await settled();
    expect([asked, c.started]).toEqual([['a', 'b'], ['a', 'b']]);
    // b is made before a: it waits for its turn, and c for a's place.
    c.end('b');
    await settled();
    expect(asked).toEqual(['a', 'b']);
    c.end('a');
    got.push((await first).value as string, ((await out.next()).value as string));
    expect(asked).toEqual(['a', 'b', 'c']);
    const third = out.next();
    await settled();
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
    c.end('d');
    c.end('c');
    got.push((await third).value as string, ((await out.next()).value as string));
    expect([got, (await out.next()).done, c.most()]).toEqual([['A', 'B', 'C', 'D'], true, 2]);
  });

  it('throws a failure in its turn, once the ones running ended, and starts nothing after it', async () => {
    const c = counted();
    const asked: string[] = [];
    const got: string[] = [];
    const all = (async (): Promise<void> => {
      for await (const r of orderedLimited(source(['x', 'bad', 'y', 'z'], asked), 3, (n) => (n === 'bad' ? Promise.reject(new Error('no')) : c.run(n)))) got.push(r);
    })();
    let thrown: unknown = null;
    void all.catch((e: unknown) => (thrown = e));
    await settled();
    c.end('x');
    await settled();
    expect([got, asked, thrown]).toEqual([['X'], ['x', 'bad', 'y', 'z'], null]);
    for (const n of ['y', 'z']) c.end(n);
    await expect(all).rejects.toThrow('no');
  });
});
