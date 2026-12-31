/**
 * The page's voxel worker count and how open worlds share it: the count from the machine's threads (less three, at
 * least one, at most the cap; two when the browser does not say), and one total the pools lease from, the earlier
 * pools shrinking when another world opens and growing back when it closes. Workers here are stand-ins that count
 * what is started and ended, and answer a job when the test lets them (a busy worker past a smaller size ends only
 * after it answers).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STREAM_JOB_VERSION, type JobRequest } from './stream-job';
import { pageVoxelWorkers, VOXEL_WORKERS_CAP, VoxelWorkerBudget, voxelWorkerCount, voxelWorkersAtPlay, workerShares } from './worker-budget';
import { FIRST_FILL_REST_MS, STREAM_POOL_SETTINGS, type PoolWorker, type WorkerPool } from './worker-pool';

/** The pages' settings, each worker with one job at a time: how many are busy is told by the jobs that are out. */
const ONE_AT_A_TIME = { ...STREAM_POOL_SETTINGS, aheadMs: 0 };

describe('voxelWorkerCount', () => {
  it('16 threads → 12, 8 → 5, 4 → 1, a cap of 6 → 6, unknown → 2', () => {
    expect(voxelWorkerCount(16)).toBe(12);
    expect(voxelWorkerCount(8)).toBe(5);
    expect(voxelWorkerCount(4)).toBe(1);
    expect(voxelWorkerCount(16, 6)).toBe(6);
    expect(voxelWorkerCount(32)).toBe(VOXEL_WORKERS_CAP);
    for (const unknown of [undefined, 0, NaN, -1]) expect(voxelWorkerCount(unknown)).toBe(2);
    expect(voxelWorkerCount(undefined, 1)).toBe(1);
  });

  it('never past the threads less one, never under one, never past a cap, whatever the cap asked', () => {
    for (let cores = 1; cores <= 64; cores++)
      for (let cap = 1; cap <= 64; cap++) {
        const n = voxelWorkerCount(cores, Math.min(VOXEL_WORKERS_CAP, cap));
        expect(n).toBeGreaterThanOrEqual(1);
        if (cores >= 2) expect(n).toBeLessThanOrEqual(cores - 1);
        expect(n).toBeLessThanOrEqual(Math.min(VOXEL_WORKERS_CAP, cap));
        // A cap only lowers: never more than with no cap.
        expect(n).toBeLessThanOrEqual(voxelWorkerCount(cores));
      }
  });

  it('shares: even, the first ones one more, at least one each', () => {
    expect(workerShares(12, 1)).toEqual([12]);
    expect(workerShares(12, 2)).toEqual([6, 6]);
    expect(workerShares(12, 5)).toEqual([3, 3, 2, 2, 2]);
    expect(workerShares(2, 3)).toEqual([1, 1, 1]);
  });
});

/** Stand-in workers: started and ended counted; a job is answered when the test calls the reply it left. */
function standIns() {
  const live = new Set<object>();
  let started = 0;
  const replies: Array<() => void> = [];
  const create = (): PoolWorker => {
    const me = {};
    let answer: (d: unknown) => void = () => undefined;
    live.add(me);
    started++;
    return {
      post: (m: JobRequest) => void replies.push(() => answer({ v: STREAM_JOB_VERSION, id: m.id, ok: true, output: null, workerUs: 1 })),
      listen: (on) => {
        answer = on;
      },
      terminate: () => void live.delete(me),
    };
  };
  return { create, replies, live: () => live.size, started: () => started };
}

describe('the page’s voxel worker budget', () => {
  it('two worlds on 16 threads split 12 as 6 + 6: the first shrinks when the second opens and grows back when it closes; the sum is the total', () => {
    const w = standIns();
    const budget = new VoxelWorkerBudget(() => 16);
    expect(budget.total).toBe(12);
    const a = budget.open({ create: w.create, ...ONE_AT_A_TIME });
    expect(budget.sizes()).toEqual([12]);
    expect(w.live()).toBe(12);
    // The queue's bound follows the workers: 64 a worker, at least 256.
    expect(a.capacity).toBe(12 * 64);
    const b = budget.open({ create: w.create, ...ONE_AT_A_TIME });
    expect(budget.sizes()).toEqual([6, 6]);
    expect(budget.sizes().reduce((s, n) => s + n, 0)).toBe(12);
    // Idle workers past the first pool's new size ended at once: 12 running in all, never more.
    expect(w.live()).toBe(12);
    expect(w.started()).toBe(18);
    expect(a.capacity).toBe(6 * 64);
    const c = budget.open({ create: w.create, ...ONE_AT_A_TIME });
    expect(budget.sizes()).toEqual([4, 4, 4]);
    expect(w.live()).toBe(12);
    c.close();
    expect(budget.sizes()).toEqual([6, 6]);
    b.close();
    expect(budget.sizes()).toEqual([12]);
    expect(a.size).toBe(12);
    expect(w.live()).toBe(12);
    a.close();
    expect(budget.sizes()).toEqual([]);
    expect(w.live()).toBe(0);
  });

  it('a project setting lowers the total and the open pools follow; it never raises it', () => {
    const w = standIns();
    const budget = new VoxelWorkerBudget(() => 16);
    budget.open({ create: w.create, ...ONE_AT_A_TIME });
    budget.open({ create: w.create, ...ONE_AT_A_TIME });
    budget.setLimit(6);
    expect(budget.total).toBe(6);
    expect(budget.sizes()).toEqual([3, 3]);
    expect(w.live()).toBe(6);
    budget.setLimit(40);
    expect(budget.total).toBe(12);
    expect(budget.sizes()).toEqual([6, 6]);
    budget.setLimit(null);
    expect(budget.total).toBe(12);
    // 4 threads: one worker, whatever the setting.
    expect(new VoxelWorkerBudget(() => 4).total).toBe(1);
    // A browser that does not say: two.
    expect(new VoxelWorkerBudget(() => undefined).total).toBe(2);
  });

  it('a busy worker past a smaller size finishes its job, then ends; nothing new goes to it', async () => {
    const w = standIns();
    const budget = new VoxelWorkerBudget(() => 8);
    const a = budget.open({ create: w.create, ...ONE_AT_A_TIME });
    expect(a.size).toBe(5);
    const outs = [1, 2, 3, 4, 5].map((id) => a.submit({ id, kind: 'k', lane: 'near', distance: id, input: null, transfer: [] }));
    expect(a.inFlight).toBe(5);
    budget.open({ create: w.create, ...ONE_AT_A_TIME });
    expect(budget.sizes()).toEqual([3, 2]);
    // The first pool's two workers past its size still run their jobs: they end when they answer.
    expect(w.live()).toBe(5 + 2);
    const more = a.submit({ id: 6, kind: 'k', lane: 'near', distance: 6, input: null, transfer: [] });
    expect(a.queued).toBe(1);
    for (const r of w.replies.splice(0, 5)) r();
    expect((await Promise.all(outs)).every((o) => o.status === 'done')).toBe(true);
    expect(w.live()).toBe(5);
    // The waiting job went to one of the three kept workers.
    expect(a.inFlight).toBe(1);
    w.replies.shift()!();
    expect((await more).status).toBe('done');
  });

  it('yielded: two pools at 16 threads [6, 6] → [1, 1] (busy workers finish and answer, every queued job resolves) → back [6, 6]; a limit set while yielded holds once back', async () => {
    const w = standIns();
    const budget = new VoxelWorkerBudget(() => 16);
    const a = budget.open({ create: w.create, ...ONE_AT_A_TIME });
    const b = budget.open({ create: w.create, ...ONE_AT_A_TIME });
    expect(budget.sizes()).toEqual([6, 6]);
    const job = (id: number) => ({ id, kind: 'k', lane: 'near' as const, distance: id, input: null, transfer: [] });
    // Every worker busy, and more waiting in each queue.
    const outs = [...Array.from({ length: 9 }, (_, i) => a.submit(job(i))), ...Array.from({ length: 9 }, (_, i) => b.submit(job(100 + i)))];
    expect(a.inFlight + b.inFlight).toBe(12);
    budget.setYielded(true);
    expect(budget.total).toBe(1);
    expect(budget.sizes()).toEqual([1, 1]);
    // Busy workers past the new size still run their jobs.
    expect(w.live()).toBe(12);
    // Answer whatever is posted until every job resolved: busy ones end as they answer, the queues drain onto the one kept worker each.
    let rounds = 0;
    while (w.replies.length > 0 && rounds++ < 100) {
      for (const r of w.replies.splice(0)) r();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect((await Promise.all(outs)).every((o) => o.status === 'done')).toBe(true);
    expect(w.live()).toBe(2);
    expect(a.queued + b.queued).toBe(0);
    budget.setYielded(false);
    expect(budget.sizes()).toEqual([6, 6]);
    expect(w.live()).toBe(12);
    budget.setYielded(true);
    budget.setLimit(4);
    expect(budget.sizes()).toEqual([1, 1]);
    budget.setYielded(false);
    expect(budget.sizes()).toEqual([2, 2]);
    expect(w.live()).toBe(4);
    a.close();
    b.close();
    expect(w.live()).toBe(0);
  });

  it('until the first picture two more threads are kept: 8 threads run 3, then 5 again; never under one, a lower limit holds', () => {
    const w = standIns();
    const budget = new VoxelWorkerBudget(() => 8);
    budget.setArriving(true);
    budget.open({ create: w.create, ...ONE_AT_A_TIME });
    expect(budget.sizes()).toEqual([3]);
    expect(w.live()).toBe(3);
    budget.setLimit(2);
    expect(budget.total).toBe(2);
    budget.setLimit(4);
    expect(budget.total).toBe(3);
    budget.setLimit(null);
    budget.setArriving(false);
    expect(budget.sizes()).toEqual([5]);
    expect(w.live()).toBe(5);
    for (const threads of [undefined, 1, 4, 5]) {
      const small = new VoxelWorkerBudget(() => threads);
      small.setArriving(true);
      expect(small.total).toBe(1);
    }
  });

  describe('at play', () => {
    let now = 0;
    beforeEach(() => void vi.spyOn(performance, 'now').mockImplementation(() => now));
    afterEach(() => void vi.restoreAllMocks());
    const job = (id: number, lane: 'near' | 'edit' = 'near') => ({ id, kind: 'k', lane, distance: id, input: null, transfer: [] });
    const ask = (pool: WorkerPool, from: number, count: number, background = false): void => {
      for (let id = from; id < from + count; id++) void pool.submit({ ...job(id), ...(background ? { background: true } : {}) });
    };
    /** Answers every job that is out, once. */
    const answer = (w: ReturnType<typeof standIns>): void => w.replies.splice(0).forEach((reply) => reply());
    /** A pool that has its world's first chunks behind it. */
    const filled = (w: ReturnType<typeof standIns>, budget: VoxelWorkerBudget): WorkerPool => {
      const pool = budget.open({ create: w.create, ...ONE_AT_A_TIME });
      void pool.submit(job(0));
      answer(w);
      return pool;
    };

    it('is a core each of those not kept, at least two: 5 of 16 threads, 13 of 32, 2 of 8, 4 or unknown', () => {
      expect(voxelWorkersAtPlay(16)).toBe(5);
      expect(voxelWorkersAtPlay(32)).toBe(13);
      for (const few of [8, 4, 1, undefined, NaN]) expect(voxelWorkersAtPlay(few)).toBe(2);
    });

    it('all work on a world’s first chunks, however they are asked for; once it rested, only so many at once', () => {
      const w = standIns();
      const budget = new VoxelWorkerBudget(() => 16);
      budget.setPlaying(true);
      const pool = budget.open({ create: w.create, ...ONE_AT_A_TIME });
      now = 5000;
      // What says where the chunks are comes alone, and they are asked for as soon as it is there.
      void pool.submit(job(1));
      answer(w);
      now += FIRST_FILL_REST_MS - 1;
      ask(pool, 2, 14);
      expect(pool.inFlight).toBe(12);
      answer(w);
      expect(pool.inFlight).toBe(2);
      answer(w);
      now += FIRST_FILL_REST_MS;
      ask(pool, 20, 14);
      expect(pool.inFlight).toBe(5);
      answer(w);
      expect(pool.inFlight).toBe(5);
      // None was ended for it.
      expect([w.live(), w.started()]).toEqual([12, 12]);
    });

    it('all work again behind a loading screen, and at what an edit changed', () => {
      const w = standIns();
      const budget = new VoxelWorkerBudget(() => 16);
      const pool = filled(w, budget);
      now += FIRST_FILL_REST_MS;
      budget.setPlaying(true);
      ask(pool, 1, 30);
      expect(pool.inFlight).toBe(5);
      budget.setPlaying(false);
      expect(pool.inFlight).toBe(12);
      // Back in play those at work finish what they have, and no more than five are given anything new.
      budget.setPlaying(true);
      expect(pool.inFlight).toBe(12);
      answer(w);
      expect(pool.inFlight).toBe(5);
      for (let id = 50; id < 60; id++) void pool.submit(job(id, 'edit'));
      expect(pool.inFlight).toBe(12);
      expect([w.live(), w.started()]).toEqual([12, 12]);
    });

    it('as many as the page names', () => {
      const w = standIns();
      const budget = new VoxelWorkerBudget(() => 16);
      const pool = filled(w, budget);
      now += FIRST_FILL_REST_MS;
      budget.setPlaying(true, 3);
      ask(pool, 1, 20);
      expect(pool.inFlight).toBe(3);
      budget.setPlaying(true);
      expect(pool.inFlight).toBe(5);
    });

    it('worlds share them, and a machine with fewer workers keeps its count; background work goes to them alone', () => {
      const w = standIns();
      const two = new VoxelWorkerBudget(() => 16);
      two.setPlaying(true);
      const pools = [filled(w, two), filled(w, two)];
      const few = new VoxelWorkerBudget(() => 4);
      few.setPlaying(true);
      const small = filled(w, few);
      const alone = new VoxelWorkerBudget(() => 16);
      alone.setPlaying(true);
      const back = filled(w, alone);
      now += FIRST_FILL_REST_MS;
      for (const pool of [...pools, small]) ask(pool, 1, 12);
      ask(back, 1, 12, true);
      expect([...pools, small, back].map((pool) => pool.inFlight)).toEqual([3, 2, 1, 5]);
    });
  });

  it('the page has one budget for its pools', () => {
    expect(pageVoxelWorkers).toBeInstanceOf(VoxelWorkerBudget);
    expect(pageVoxelWorkers.total).toBeGreaterThanOrEqual(1);
    expect(pageVoxelWorkers.total).toBeLessThanOrEqual(VOXEL_WORKERS_CAP);
  });
});
