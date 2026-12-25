/**
 * A pool whose workers do not start says why, and starts them again after
 * longer and longer waits; one whose workers ran and then crash keeps
 * replacing them. Real `worker_threads` workers: a script that is not there
 * (for good, or until the line is back), one that throws as it starts, one
 * that answers and then throws.
 */
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { STREAM_POOL_SETTINGS, WORKER_START_TRIES, WorkerPool, type PoolWorker } from '@thirdlight/voxel';

const workers: Worker[] = [];
function nodeWorker(w: Worker): PoolWorker {
  workers.push(w);
  return {
    post: (m, t) => w.postMessage(m, t),
    listen: (onMessage, onError) => {
      w.on('message', onMessage);
      w.on('error', onError);
    },
    terminate: () => void w.terminate(),
  };
}

const job = (id: number) => ({ id, kind: 'echo', lane: 'near' as const, distance: 0, input: null, transfer: [] });

/** Answers every job. */
const ECHO = `const { parentPort } = require('node:worker_threads'); parentPort.on('message', (m) => parentPort.postMessage({ v: m.v, id: m.id, ok: true, output: 1, workerUs: 1 }));`;

describe('workers that do not start', () => {
  afterEach(() => vi.useRealTimers());

  it('a missing script: the pool says so once after a few tries a worker, names the script, and keeps what is asked of it until it is closed', async () => {
    let created = 0;
    const missing = join(import.meta.dirname, 'no-such-voxel-worker.js');
    const pool = new WorkerPool({ size: 2, create: () => (created++, nodeWorker(new Worker(missing))), script: missing, ...STREAM_POOL_SETTINGS });
    const told: string[] = [];
    const sent = pool.submit(job(1));
    const reason = await new Promise<string>((resolve) => pool.onFailure((r) => (told.push(r), resolve(r))));
    expect(created).toBe(2 * WORKER_START_TRIES);
    expect(reason).toContain('no-such-voxel-worker.js');
    expect(pool.failure).toBe(reason);
    let late = '';
    pool.onFailure((r) => (late = r));
    expect(late).toBe(reason);
    // Sent to a worker that failed: lost, as a crashed worker's job is. One asked for now waits for a worker that starts.
    expect(await sent).toEqual({ status: 'worker_lost' });
    const waiting = pool.submit(job(2));
    pool.close();
    expect(await waiting).toEqual({ status: 'cancelled' });
    expect(told).toEqual([reason]);
  });

  it('each start in a row waits longer, and one that answered begins again with the shortest wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const made: Array<{ fail: () => void; answer: (m: unknown) => void; jobs: number[]; ended: boolean }> = [];
    const create = (): PoolWorker => {
      const w = { fail: (): void => undefined, answer: (_m: unknown): void => undefined, jobs: [] as number[], ended: false };
      made.push(w);
      return { post: (m) => void w.jobs.push(m.id), listen: (onMessage, onError) => ((w.answer = onMessage), (w.fail = () => onError(null))), terminate: () => void (w.ended = true) };
    };
    const pool = new WorkerPool({ size: 1, create, ...STREAM_POOL_SETTINGS });
    /** Fails the newest worker; the ms until the next is started. */
    const next = async (): Promise<number> => {
      const n = made.length;
      made[n - 1]!.fail();
      let ms = 0;
      for (; made.length === n; ms += 50) await vi.advanceTimersByTimeAsync(50);
      return ms;
    };
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) waits.push(await next());
    for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThan(waits[i - 1]!);
    expect(pool.failure).not.toBeNull();
    const asked = pool.submit(job(1));
    made.at(-1)!.answer({ v: 1, id: made.at(-1)!.jobs[0], ok: true, output: 1, workerUs: 1 });
    expect((await asked).status).toBe('done');
    expect(pool.failure).toBeNull();
    // It ran: a crash is replaced at once, and only a start that fails waits again.
    const n = made.length;
    made[n - 1]!.fail();
    expect(made).toHaveLength(n + 1);
    expect(await next()).toBeLessThan(waits[1]!);
    // Closed while it waits: nothing is started any more.
    made.at(-1)!.fail();
    pool.close();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(made).toHaveLength(n + 2);
    expect(made.every((w) => w.ended)).toBe(true);
  });

  it('a script that throws as it starts is told too', async () => {
    const pool = new WorkerPool({ size: 1, create: () => nodeWorker(new Worker('throw new Error("bad start")', { eval: true })), ...STREAM_POOL_SETTINGS });
    expect(await new Promise<string>((resolve) => pool.onFailure(resolve))).toContain('never started');
    pool.close();
  });

  it('a script that comes after all runs the jobs that waited for it', async () => {
    let created = 0;
    // The line is down for the first starts of both workers.
    const pool = new WorkerPool({ size: 2, create: () => nodeWorker(++created <= 4 ? new Worker(join(import.meta.dirname, 'no-such-voxel-worker.js')) : new Worker(ECHO, { eval: true })), ...STREAM_POOL_SETTINGS });
    const outcomes = await Promise.all(Array.from({ length: 12 }, (_, i) => pool.submit(job(i + 1))));
    // The two sent to the workers that failed are lost (their owner asks again); the others were kept.
    expect(outcomes.filter((o) => o.status === 'worker_lost').length).toBeLessThanOrEqual(4);
    expect(outcomes.filter((o) => o.status === 'done').length).toBeGreaterThanOrEqual(8);
    expect((await pool.submit(job(20))).status).toBe('done');
    expect(pool.failure).toBeNull();
    pool.close();
  });

  it('workers that answered and then crash are replaced every time, the pool never stops', async () => {
    let created = 0;
    // Answers its first job, throws on its second: every replacement has answered before it crashes.
    const code = `const { parentPort } = require('node:worker_threads'); let n = 0;
      parentPort.on('message', (m) => { if (n++ === 0) parentPort.postMessage({ v: m.v, id: m.id, ok: true, output: 1, workerUs: 1 }); else throw new Error('crash'); });`;
    const pool = new WorkerPool({ size: 1, create: () => (created++, nodeWorker(new Worker(code, { eval: true }))), ...STREAM_POOL_SETTINGS });
    const outcomes: string[] = [];
    for (let id = 1; id <= 4 * WORKER_START_TRIES; id++) outcomes.push((await pool.submit(job(id))).status);
    expect(pool.failure).toBeNull();
    expect(outcomes.filter((s) => s === 'done').length).toBe(2 * WORKER_START_TRIES);
    expect(outcomes.filter((s) => s === 'worker_lost').length).toBe(2 * WORKER_START_TRIES);
    expect(created).toBe(2 * WORKER_START_TRIES + 1);
    pool.close();
  });
});
