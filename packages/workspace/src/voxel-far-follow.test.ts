import { describe, expect, it, vi } from 'vitest';
import { FarFollow } from './voxel-far-follow';

const c = (cx: number) => ({ cx, cy: 0, cz: 0 });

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
});
