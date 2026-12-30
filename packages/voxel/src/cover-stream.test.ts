/**
 * When a chunk column's ground cover is made again after a change: the ground that changed at once, what lies beside it
 * when the changes rest. The jobs are answered by hand and the clock is the test's; what a job answers, and every other
 * feed, is tested where a worker makes it (`tools/voxel-bench/cover-stream.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { chunkGrid } from './coords';
import { ChunkCoverStream, COVER_LONGEST_REST_MS, COVER_REST_MS, COVER_RETRY_MS, type ChunkCoverWire } from './cover-stream';
import { DirtyTracker } from './dirty-tracker';
import { createWorldStore } from './palette-store';
import { ALL_DERIVED_PARTS, DERIVED_PART } from './record';
import { VoxelOverlay } from './voxel-overlay';
import type { JobOutcome, PoolJob } from './worker-pool';

const COLUMNS = [0, 1, 2].flatMap((cx) => [0, 1, 2].map((cz) => `${cx},${cz}`));
const BESIDE = COLUMNS.filter((c) => c !== '1,1');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Three by three columns of one drawn chunk each, their cover made; the pool has room for three background jobs at once. */
async function meadow() {
  const store = createWorldStore(chunkGrid(32));
  let now = 0;
  /** The columns asked for, in order; and those out, each with the way to answer it. */
  const asked: string[] = [];
  const out = new Map<string, (points: number) => void>();
  const sent: string[] = [];
  let idle = 0;
  const cover = new ChunkCoverStream({
    stream: { grid: store.grid, gridId: 0, tracker: new DirtyTracker(), on: () => undefined, isResident: () => false, store, overlay: new VoxelOverlay(store, 'runtime') },
    pool: {
      size: 12,
      waiting: 0,
      cancelQueued: () => false,
      submit: <O>(job: PoolJob) => new Promise<JobOutcome<O>>((done) => {
        const { cx, cz } = (job.input as { fields: { cx: number; cz: number } }).fields;
        asked.push(`${cx},${cz}`);
        out.set(`${cx},${cz}`, (points) => done({ status: 'done', output: { sets: [{ points: { count: points, data: new Float32Array(points * 4) } }] }, workerUs: 1000 } as unknown as JobOutcome<O>));
      }),
    },
    send: (w: ChunkCoverWire) => void sent.push(`${w.cx},${w.cz}`),
    idle: () => void (idle += 1),
    now: () => now,
  });
  cover.setTable({ grows: 'grass' });
  let points = 0;
  /** The jobs out are answered, each with other plants than before, and what is asked for then is out. */
  const answer = async (...columns: string[]): Promise<void> => {
    points += 1;
    for (const c of columns.length > 0 ? columns : [...out.keys()]) {
      const done = out.get(c)!;
      out.delete(c);
      done(points);
    }
    await vi.advanceTimersByTimeAsync(0);
  };
  /** Time goes by; with `answering` a worker answers what it is asked at once. */
  const pass = async (ms: number, answering = false): Promise<void> => {
    for (let t = 0; t < ms; t += COVER_RETRY_MS) {
      now += COVER_RETRY_MS;
      await vi.advanceTimersByTimeAsync(COVER_RETRY_MS);
      while (answering && out.size > 0) await answer();
    }
  };
  const change = async (cx: number, cz: number, parts: number = DERIVED_PART.mesh): Promise<void> => {
    cover.drawn(cx, 0, cz, parts);
    await vi.advanceTimersByTimeAsync(0);
  };
  for (const c of COLUMNS) {
    const [cx, cz] = c.split(',').map(Number) as [number, number];
    await change(cx, cz, ALL_DERIVED_PARTS);
  }
  while (out.size > 0) await answer();
  expect(cover.settled).toBe(true);
  asked.length = sent.length = idle = 0;
  return { cover, asked, out, sent, answer, pass, change, idles: () => idle };
}

describe('ground cover after a change', () => {
  it('is made again at once where the ground changed, and beside it once the changes rest, one column at a time', async () => {
    const { cover, asked, out, sent, answer, pass, change, idles } = await meadow();
    // A wall breaks block by block for three times as long as changes rest.
    for (let k = 1; k <= 6; k += 1) {
      await change(1, 1);
      expect(asked).toEqual(Array(k).fill('1,1'));
      await answer();
      await pass(COVER_REST_MS / 2);
    }
    expect([sent, idles(), cover.settled]).toEqual([Array(6).fill('1,1'), 0, false]);
    asked.length = 0;
    await pass(COVER_REST_MS / 2);
    for (let k = 1; k <= 8; k += 1) {
      expect([asked.length, out.size]).toEqual([k, 1]);
      await answer();
    }
    expect([...asked].sort()).toEqual(BESIDE);
    await pass(COVER_LONGEST_REST_MS);
    expect([asked.length, idles(), cover.settled]).toEqual([8, 1, true]);
  });

  it('follows changes beside it that never rest after the longest wait', async () => {
    const { asked, pass, change } = await meadow();
    for (let t = 0; t < COVER_LONGEST_REST_MS - COVER_REST_MS / 2; t += COVER_REST_MS / 2) {
      await change(1, 1);
      await pass(COVER_REST_MS / 2, true);
    }
    expect(asked.filter((c) => c !== '1,1')).toEqual([]);
    await change(1, 1);
    await pass(COVER_REST_MS / 2, true);
    expect(asked.filter((c) => c !== '1,1').sort()).toEqual(BESIDE);
  });

  it('is used when only something beside it changed while it was made, and dropped when its own ground did', async () => {
    const { cover, asked, sent, answer, change } = await meadow();
    await change(0, 1);
    await change(1, 1);
    expect(asked).toEqual(['0,1', '1,1']);
    await answer();
    expect([sent, cover.stats().dropped]).toEqual([['0,1', '1,1'], 0]);
    await change(1, 1);
    await change(1, 1);
    await answer('1,1');
    expect([sent.length, cover.stats().dropped]).toEqual([2, 1]);
    // Asked again at once.
    expect(asked).toEqual(['0,1', '1,1', '1,1', '1,1']);
  });

  it('waits for nothing where the ground itself changes while it follows one beside it', async () => {
    const { asked, answer, pass, change } = await meadow();
    await change(1, 1);
    await answer();
    await change(2, 1);
    expect(asked).toEqual(['1,1', '2,1']);
    await answer();
    await pass(COVER_REST_MS + COVER_LONGEST_REST_MS, true);
    // It has followed the first change already; the first column now follows it.
    expect(asked.slice(2).sort()).toEqual(COLUMNS.filter((c) => c !== '2,1'));
  });
});
