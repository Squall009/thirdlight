/**
 * The pool's longest-job table: real `worker_threads` workers (through `eventTargetWorker`, the browser's worker
 * shape) running the stream worker's `test-spin` jobs of set work. The table names the longest job by kind, lane and
 * level, counts the jobs of each, and the live queues (what the profile's digest carries) list them longest first.
 * The order is checked against the times the workers themselves reported: on a busy host a short job can be held
 * longer than one of a hundred times its work.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { eventTargetWorker, livePoolQueues, LONGEST_JOBS_SHOWN, longestJobs, WorkerPool, type JobOutcome, type PoolJob } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundleWorker, REPO } from './stream-node';

let workerFile = '';
const pools: WorkerPool[] = [];
/** Replies the workers posted, as they came (read before the pool takes them). */
const replies: Record<string, unknown>[] = [];

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
  workerFile = await bundleWorker('stream-worker-node', join(base, `pool-longest-worker-${process.pid}.mjs`));
});

afterAll(() => {
  for (const p of pools) p.close();
  rmSync(workerFile, { force: true });
});

/** A `worker_threads` Worker in the browser worker's event shape. */
function eventWorker(file: string): Parameters<typeof eventTargetWorker>[0] {
  const w = new Worker(file);
  return {
    postMessage: (m, t) => w.postMessage(m, t as ArrayBuffer[]),
    addEventListener: (type, listener) =>
      w.on(type, (d: unknown) => {
        if (type === 'message') replies.push(d as Record<string, unknown>);
        listener((type === 'message' ? { data: d } : d) as Event);
      }),
    terminate: () => void w.terminate(),
  };
}

describe('the worker pool keeps the longest job by kind, lane and level', () => {
  it('stub jobs of set work: the longest of each kind/lane/level, its count, and the list longest first', async () => {
    const pool = new WorkerPool({ size: 3, create: () => eventTargetWorker(eventWorker(workerFile)), timeoutMs: 60_000, maxQueued: 256 });
    pools.push(pool);
    // What each job is, and how much work it does: the level from the input (a derive's), or the job's own (a mip's).
    const plan: { kind: string; lane: PoolJob['lane']; level: number; viaInput: boolean; units: number }[] = [];
    for (let i = 0; i < 4; i++) plan.push({ kind: 'test-spin', lane: 'near', level: 0, viaInput: true, units: 100 });
    for (let i = 0; i < 6; i++) plan.push({ kind: 'test-spin', lane: 'mip', level: 2, viaInput: false, units: 10 });
    for (let i = 0; i < 5; i++) plan.push({ kind: 'test-spin', lane: 'far', level: 1, viaInput: true, units: 1 });
    plan.push({ kind: 'test-sleep', lane: 'edit', level: 0, viaInput: false, units: 0 });
    const outs: Promise<JobOutcome>[] = plan.map((j) =>
      pool.submit({
        id: pool.nextJobId(),
        kind: j.kind,
        lane: j.lane,
        distance: 0,
        input: j.kind === 'test-sleep' ? { ms: 0 } : { units: j.units, ...(j.viaInput ? { level: j.level } : {}) },
        transfer: [],
        ...(j.viaInput ? {} : { level: j.level }),
      }),
    );
    const settled = await Promise.all(outs);
    expect(settled.every((o) => o.status === 'done')).toBe(true);
    // Each job answered with the work it was set (its own count).
    const units = settled.map((o) => (o.status === 'done' ? (o.output as { units?: number }).units ?? 0 : -1));
    expect(units).toEqual(plan.map((j) => j.units));

    const t = pool.stats.longest;
    expect([...t.keys()].sort()).toEqual(['test-sleep/edit/0', 'test-spin/far/1', 'test-spin/mip/2', 'test-spin/near/0']);
    expect(t.get('test-spin/near/0')!.jobs).toBe(4);
    expect(t.get('test-spin/mip/2')!.jobs).toBe(6);
    expect(t.get('test-spin/far/1')!.jobs).toBe(5);
    expect(t.get('test-sleep/edit/0')!.jobs).toBe(1);
    // Each key's longest is the longest worker time any of its jobs reported (never a sum), and the list is in that order.
    const list = longestJobs([t]);
    const longest = (key: string): number => Math.max(...settled.map((o, i) => (o.status === 'done' && `${plan[i]!.kind}/${plan[i]!.lane}/${plan[i]!.level}` === key ? o.workerUs : 0)));
    for (const [key, row] of t) expect(row.workerUs, key).toBe(longest(key));
    expect(list.length).toBe(4);
    expect(list.map((x) => x.workerUs)).toEqual([...t.keys()].map(longest).sort((a, b) => b - a));

    // The live queues (the profile digest's) carry the same list, at most LONGEST_JOBS_SHOWN entries.
    const q = livePoolQueues()!;
    expect(q.longest.length).toBeLessThanOrEqual(LONGEST_JOBS_SHOWN);
    expect(q.longest.map((x) => `${x.kind}/${x.lane}/${x.level}`)).toEqual(list.map((x) => `${x.kind}/${x.lane}/${x.level}`));

    // Every reply named its start on the worker's wall clock (optional in the contract; this worker sends it).
    const answered = replies.filter((r) => typeof r['id'] === 'number');
    expect(answered.length).toBe(plan.length);
    expect(answered.every((r) => typeof r['workerStartUs'] === 'number' && Number.isFinite(r['workerStartUs']))).toBe(true);
  }, 120_000);
});
