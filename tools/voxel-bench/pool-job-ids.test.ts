/**
 * Job ids on one worker pool with several producers: the pool hands the ids out, so producers that used to count on
 * their own (the far field and the shipped sea down from -1, each streamer's tracker up from 1) never meet; a submit
 * that does reuse a live id is refused and counted, never thrown. Real `worker_threads` workers running the bundled
 * stream worker.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DirtyTracker, poolCounters, WorkerPool, type JobOutcome } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundleWorker, nodePoolWorker, REPO } from './stream-node';

let workerFile = '';
const pools: WorkerPool[] = [];

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
  workerFile = await bundleWorker('stream-worker-node', join(base, `pool-job-ids-worker-${process.pid}.mjs`));
});

afterAll(() => {
  for (const p of pools) p.close();
  rmSync(workerFile, { force: true });
});

function pool(): WorkerPool {
  const p = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 10_000, maxQueued: 256 });
  pools.push(p);
  return p;
}

const JOBS_PER_SOURCE = 1000;

describe('worker pool job ids', () => {
  it('hands out positive ids counting up; two producers on one pool (a tracker and a far-field-like source), 1,000 jobs each: no id twice, every job settled done', async () => {
    const p = pool();
    // The two shapes producers take ids in: a tracker wired to the pool (every streamer of a world) and a bare id source.
    const tracker = new DirtyTracker(() => p.nextJobId());
    const farIds = (): number => p.nextJobId();
    const ids = new Set<number>();
    const outcomes: Promise<JobOutcome>[] = [];
    let last = 0;
    for (let i = 0; i < JOBS_PER_SOURCE; i++) {
      // Stay within the queue bound, as producers do (room()): a full queue would answer queue_full, not test ids.
      while (p.room() < 2 || p.backgroundRoom() < 2) await new Promise((r) => setTimeout(r, 1));
      const a = tracker.beginJob({ grid: 0, key: i }).id;
      tracker.expireJob(a);
      const b = farIds();
      for (const id of [a, b]) {
        expect(id).toBeGreaterThan(last);
        last = id;
        ids.add(id);
      }
      outcomes.push(p.submit({ id: a, kind: 'test-sleep', lane: 'near', distance: i, input: { ms: 0 }, transfer: [] }));
      outcomes.push(p.submit({ id: b, kind: 'test-sleep', lane: 'mip', distance: i, input: { ms: 0 }, transfer: [], background: true }));
    }
    const settled = await Promise.all(outcomes);
    expect(ids.size).toBe(2 * JOBS_PER_SOURCE);
    expect(settled.filter((o) => o.status === 'done').length).toBe(2 * JOBS_PER_SOURCE);
    expect(poolCounters(p.stats)).toEqual({ submitted: 2000, done: 2000, failed: 0, timeouts: 0, lateReplies: 0, replaced: 0, queueFull: 0, duplicateIds: 0, cancelledQueued: 0, cancelledSent: 0 });
  });

  it('answers a submit whose id is still live duplicate_id and counts it, without a throw; the live job runs on and the id is free again once it settled', async () => {
    const p = pool();
    const id = p.nextJobId();
    const live = p.submit({ id, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 50 }, transfer: [] });
    // A second producer counting on its own (the old far field and shipped sea) picks the same number.
    let again: Promise<JobOutcome> | undefined;
    expect(() => (again = p.submit({ id, kind: 'test-sleep', lane: 'far', distance: 0, input: { ms: 0 }, transfer: [], background: true }))).not.toThrow();
    expect((await again!).status).toBe('duplicate_id');
    expect(p.stats.duplicateIds).toBe(1);
    expect(p.isLive(id)).toBe(true);
    expect((await live).status).toBe('done');
    // The refusal is a refusal, not a queued job: it was never submitted, and the caller's fresh id runs.
    expect(p.stats.submitted).toBe(1);
    expect((await p.submit({ id: p.nextJobId(), kind: 'test-sleep', lane: 'far', distance: 0, input: { ms: 0 }, transfer: [] })).status).toBe('done');
    expect(poolCounters(p.stats)).toMatchObject({ submitted: 2, done: 2, duplicateIds: 1, queueFull: 0 });
  });
});
