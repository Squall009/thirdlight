/**
 * A pool whose workers never start stops and says why instead of starting
 * them again without end; one whose workers ran and then crash keeps
 * replacing them. Real `worker_threads` workers: a script that is not there,
 * one that throws as it starts, one that answers and then throws.
 */
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';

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

describe('workers that never start', () => {
  it('a missing script: the pool stops after a few tries a worker, names the script, and answers new jobs at once', async () => {
    let created = 0;
    const missing = join(import.meta.dirname, 'no-such-voxel-worker.js');
    const pool = new WorkerPool({ size: 2, create: () => (created++, nodeWorker(new Worker(missing))), script: missing, ...STREAM_POOL_SETTINGS });
    const queued = pool.submit(job(1));
    const reason = await new Promise<string>((resolve) => pool.onFailure(resolve));
    // The tries are counted over the pool: the last start of the other worker was already under way.
    expect(created).toBe(2 * WORKER_START_TRIES + 1);
    expect(reason).toContain('no-such-voxel-worker.js');
    expect(pool.failure).toBe(reason);
    // Sent to a worker that failed: lost, as a crashed worker's job is.
    expect(await queued).toEqual({ status: 'worker_lost' });
    expect(await pool.submit(job(2))).toEqual({ status: 'worker_lost' });
    // Nothing more is started, and a listener added later hears it at once.
    await new Promise((r) => setTimeout(r, 50));
    expect(created).toBe(2 * WORKER_START_TRIES + 1);
    let late = '';
    pool.onFailure((r) => (late = r));
    expect(late).toBe(reason);
    pool.close();
  });

  it('a script that throws as it starts stops the pool too', async () => {
    let created = 0;
    const pool = new WorkerPool({ size: 1, create: () => (created++, nodeWorker(new Worker('throw new Error("bad start")', { eval: true }))), ...STREAM_POOL_SETTINGS });
    await new Promise<string>((resolve) => pool.onFailure(resolve));
    expect(created).toBe(WORKER_START_TRIES);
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
