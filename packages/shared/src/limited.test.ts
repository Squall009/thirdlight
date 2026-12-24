import { describe, expect, it } from 'vitest';

import { mapLimited, taskLimiter } from './limited';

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
});
