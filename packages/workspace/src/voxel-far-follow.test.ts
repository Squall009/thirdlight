import { describe, expect, it, vi } from 'vitest';
import { FarFollow, type FarRun } from './voxel-far-follow';
import { farBuildStopped } from './voxel-far-stop';

const c = (cx: number) => ({ cx, cy: 0, cz: 0 });

/** A rebuild that runs until the test lands it. */
interface HeldRun extends FarRun {
  readonly chunks: number[];
  readonly before: number;
  land(): void;
}

describe('far changes gathered after commands', () => {
  it('builds a burst of changes once, after the last; a read settles at once; nothing gathered is lost', async () => {
    const runs: Array<{ before: number; chunks: number[] }> = [];
    const f = new FarFollow<{ n: number }>(async (_key, before, chunks) => {
      runs.push({ before, chunks: chunks.map((x) => x.cx).sort((a, b) => a - b) });
      return { result: { n: chunks.length }, revision: before };
    }, 40);
    // Ten moves 5 ms apart (the clock the test's): one rebuild of every chunk they touched, from the revision the
    // first found, once 40 ms passed after the last.
    vi.useFakeTimers();
    for (let i = 0; i < 10; i++) {
      expect(f.add('w', i === 0 ? 7 : (f.before('w') ?? -1), [c(i), c(i + 1)])).toBe(i + 2);
      await vi.advanceTimersByTimeAsync(5);
    }
    await vi.advanceTimersByTimeAsync(30);
    expect(runs.length).toBe(0);
    expect(f.pending('w')).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    vi.useRealTimers();
    expect(runs).toEqual([{ before: 7, chunks: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }]);
    expect(f.last.get('w')).toMatchObject({ commands: 10, chunks: 11, result: { n: 11 } });
    expect(f.pending('w')).toBe(false);
    // A reader settles what waits now, without the wait.
    f.add('w', 9, [c(3)]);
    expect(await f.settle('w')).toEqual({ n: 1 });
    expect(runs.length).toBe(2);
    expect(await f.settle('w')).toBeNull();
    // Another world's changes are its own.
    f.add('v', 1, [c(1)]);
    f.add('w', 9, [c(2)]);
    expect([await f.settle('v'), await f.settle('w')]).toEqual([{ n: 1 }, { n: 1 }]);
    // Dropped (the world read again): nothing built, a waiting reader answered null.
    f.add('w', 9, [c(5)]);
    const waiting = f.settle('w');
    f.drop('w');
    expect(await waiting).toEqual({ n: 1 });
    f.add('w', 9, [c(6)]);
    f.drop('w');
    expect(f.pending('w')).toBe(false);
    expect(runs.length).toBe(5);
  });

  it('builds a change gathered while a rebuild runs after it lands, from the revision it wrote', async () => {
    // The cache is at revision 4; a stroke (4 → 5) is gathered; its rebuild starts and is held. A second stroke
    // (5 → 6) runs before that rebuild lands: its base is the revision the cache still has, and its chunks are built
    // after the first rebuild lands, on the revision it wrote (6: the queue's world when it ran), not dropped.
    const runs: Array<{ before: number; chunks: number[] }> = [];
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    let world = 5;
    const f = new FarFollow<{ n: number }>(async (_key, before, chunks) => {
      runs.push({ before, chunks: chunks.map((x) => x.cx) });
      if (runs.length === 1) await held;
      return { result: { n: chunks.length }, revision: world };
    }, 40);
    vi.useFakeTimers();
    f.add('w', 4, [c(1)]);
    await vi.advanceTimersByTimeAsync(40);
    expect(runs).toEqual([{ before: 4, chunks: [1] }]);
    expect(f.building('w')).toBe(true);
    world = 6;
    expect(f.before('w')).toBe(4);
    f.add('w', f.before('w') ?? 5, [c(2)]);
    await vi.advanceTimersByTimeAsync(20);
    release();
    await vi.advanceTimersByTimeAsync(0);
    // Landed: a change gathered now is checked against the revision the first wrote.
    expect(f.building('w')).toBe(false);
    expect(f.before('w')).toBe(6);
    f.add('w', f.before('w') ?? 6, [c(3)]);
    await vi.advanceTimersByTimeAsync(40);
    vi.useRealTimers();
    await f.settle('w');
    expect(f.last.get('w')).toMatchObject({ result: { n: 2 }, commands: 2, chunks: 2 });
    expect(runs).toEqual([
      { before: 4, chunks: [1] },
      { before: 6, chunks: [2, 3] },
    ]);
    expect(f.pending('w')).toBe(false);
  });

  /** A follow whose rebuilds each run until the test lands them; a batch is three chunk columns. */
  function heldRuns(): { f: FarFollow<number>; runs: HeldRun[] } {
    const runs: HeldRun[] = [];
    const f = new FarFollow<number>((_key, before, chunks, _channels, { stop, behind }) => new Promise((ok) => runs.push({ chunks: chunks.map((x) => x.cx), before, stop, behind, land: () => ok({ result: chunks.length, revision: before }) })), 600_000, { columns: 3, ms: 600_000 });
    return { f, runs };
  }
  const turns = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it('lets go of a world: what is gathered is dropped, a small rebuild finishes, a large one is stopped, another world\'s goes on', async () => {
    const { f, runs } = heldRuns();
    // A stroke's rebuild runs, and more is gathered behind it.
    f.add('w', 1, [c(1), c(2)]);
    f.flush('w');
    f.add('w', 1, [c(3)]);
    await turns();
    let ended = false;
    const small = f.end('w').then(() => (ended = true));
    await turns();
    expect([farBuildStopped(runs[0]!.stop), ended], 'waited for, not stopped').toEqual([false, false]);
    runs[0]!.land();
    await small;
    expect(f.pending('w')).toBe(false);
    expect(runs.map((r) => r.chunks), 'what was gathered behind it never ran').toEqual([[1, 2]]);
    // A change of a batch's columns and more is stopped, and still waited for until it has ended.
    f.add('v', 1, [c(1), c(2), c(3), c(4)]);
    f.add('w', 1, [c(1), c(2), c(3), c(4)]);
    f.flush('v');
    f.flush('w');
    await turns();
    ended = false;
    const large = f.end('w').then(() => (ended = true));
    await turns();
    expect(runs.slice(1).map((r) => farBuildStopped(r.stop)), 'only this world\'s').toEqual([false, true]);
    expect(ended).toBe(false);
    runs[2]!.land();
    await large;
    expect([f.pending('w'), f.pending('v')]).toEqual([false, true]);
    await f.end('nothing gathered or running');
    runs[1]!.land();
    await f.settle('v');
  });

  it('tells a rebuild the revision before the first change it does not hold', async () => {
    const { f, runs } = heldRuns();
    f.add('w', 4, [c(1)]);
    f.flush('w');
    await turns();
    expect(runs[0]!.behind()).toBeUndefined();
    // Two strokes behind it (6 → 7, 7 → 8), then a rebuild of them started, then one more stroke (8 → 9).
    f.add('w', 6, [c(2)]);
    expect(runs[0]!.behind()).toBe(6);
    f.add('w', 7, [c(3)]);
    f.flush('w');
    f.add('w', 8, [c(4)]);
    expect(runs[0]!.behind(), 'the rebuild that waits for it holds the first of them').toBe(6);
    f.add('v', 1, [c(5)]);
    runs[0]!.land();
    await turns();
    expect(runs[1]!.chunks).toEqual([2, 3]);
    expect(runs[1]!.behind()).toBe(8);
    runs[1]!.land();
    await turns();
    f.flush('w');
    await turns();
    expect(runs[2]!.behind()).toBeUndefined();
    runs[2]!.land();
    f.drop('v');
    await f.settle('w');
  });

  it('holds a world\'s rebuilds until it is let go of, then builds everything gathered in one; another world\'s go on', async () => {
    const runs: Array<{ key: string; before: number; chunks: number[] }> = [];
    let world = 9;
    const f = new FarFollow<number>(async (key, before, chunks) => {
      runs.push({ key, before, chunks: chunks.map((x) => x.cx) });
      return { result: chunks.length, revision: world };
    }, 40, { columns: 3, ms: 100 });
    vi.useFakeTimers();
    try {
      // Gathered just before the hold: waits with what comes after it.
      f.add('w', 4, [c(1)]);
      f.hold('w');
      expect(f.waits('w')).toBe(true);
      // Strokes, a layer compile's batches past a batch's columns, and the compile's end.
      expect(f.add('w', 5, [c(2)])).toBe(2);
      expect(f.addBatch('w', 6, [c(3), c(4), c(5), c(6)])).toBe(6);
      f.flush('w');
      f.add('v', 1, [c(1)]);
      expect(f.waits('v')).toBe(false);
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(runs).toEqual([{ key: 'v', before: 1, chunks: [1] }]);
      expect([f.pending('w'), f.building('w')]).toEqual([true, false]);
      f.release('w');
      expect(f.waits('w')).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(runs.slice(1)).toEqual([{ key: 'w', before: 4, chunks: [1, 2, 3, 4, 5, 6] }]);
      expect(f.pending('w')).toBe(false);
      // Let go of, it follows each change again; let go of twice, nothing more.
      f.release('w');
      f.add('w', 9, [c(7)]);
      await vi.advanceTimersByTimeAsync(40);
      expect(runs.slice(2)).toEqual([{ key: 'w', before: 9, chunks: [7] }]);
      // A reader that must have the cache as the world is now has it built, and the hold goes on.
      f.hold('w');
      f.add('w', 9, [c(8)]);
      world = 10;
      expect(await f.settle('w')).toBe(1);
      expect(runs.slice(3)).toEqual([{ key: 'w', before: 9, chunks: [8] }]);
      expect(f.waits('w')).toBe(false);
      f.add('w', 10, [c(9)]);
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect([f.waits('w'), runs.length]).toEqual([true, 4]);
      f.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds what a held world gathered once it is more than a session of strokes', async () => {
    const runs: number[][] = [];
    const f = new FarFollow<number>(async (_key, before, chunks) => {
      runs.push(chunks.map((x) => x.cx));
      return { result: chunks.length, revision: before };
    }, 600_000, { columns: 2, ms: 600_000 }, 5);
    f.hold('w');
    f.add('w', 1, [c(1), c(2)]);
    f.addBatch('w', 1, [c(3), c(4)]);
    // A column again is not one more.
    f.add('w', 1, [c(1), c(4)]);
    await turns();
    expect(runs).toEqual([]);
    f.add('w', 1, [c(5)]);
    await turns();
    expect(runs).toEqual([[1, 2, 3, 4, 5]]);
    f.add('w', 1, [c(6)]);
    await turns();
    expect([runs.length, f.waits('w')], 'and it gathers again from there').toEqual([1, true]);
    f.close();
  });

  it('stops a large rebuild that another, small one waits for', async () => {
    const { f, runs } = heldRuns();
    f.add('w', 1, [c(1), c(2), c(3)]);
    f.flush('w');
    f.add('w', 1, [c(9)]);
    f.flush('w');
    await turns();
    expect(runs.length, 'the second waits for the first').toBe(1);
    const ended = f.end('w');
    expect(farBuildStopped(runs[0]!.stop)).toBe(true);
    runs[0]!.land();
    await turns();
    runs[1]!.land();
    await ended;
    expect(f.pending('w')).toBe(false);
  });

  it('when the process ends, stops every rebuild and starts none that was gathered', async () => {
    const { f, runs } = heldRuns();
    f.add('v', 1, [c(1)]);
    f.flush('v');
    f.add('w', 1, [c(1)]);
    f.flush('w');
    f.add('w', 1, [c(2)]);
    await turns();
    f.close();
    expect(runs.map((r) => farBuildStopped(r.stop))).toEqual([true, true]);
    for (const r of runs) r.land();
    await turns();
    expect([f.pending('v'), f.pending('w'), runs.length]).toEqual([false, false, 2]);
  });
});
