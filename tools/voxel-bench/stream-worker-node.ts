/**
 * The streaming worker for Node (`worker_threads`): the same job handlers a
 * browser module worker runs (stream-worker-browser.ts), served on
 * `parentPort`, which speaks the same message API as a worker's `self`.
 * The decoder is fzstd, the browser's, so tests and the benchmark run the
 * code path an exported game runs.
 *
 * Two extra kinds exist for the pool's own tests and nothing else:
 * `test-sleep` (answers after `ms`, with its input), `test-spin` (a set
 * amount of arithmetic, `units` rounds, answered with its count) and
 * `test-crash` (ends the worker with an uncaught error).
 *
 * The cover job (project-model's: a chunk's ground cover points from its
 * cells and its materials' dressings) is served beside the stream jobs, as
 * a worker entry that makes cover serves it.
 */
import { parentPort } from 'node:worker_threads';
import { voxelCoverJobHandlers } from '@thirdlight/project-model';
import { serveJobs, streamJobHandlers, type JobEndpoint } from '@thirdlight/voxel';
import { decompress } from 'fzstd';

/** Arithmetic steps in one `test-spin` unit. */
const SPIN_ROUND = 10_000;

const handlers = {
  ...streamJobHandlers({ decompress: (b) => decompress(b) }),
  ...voxelCoverJobHandlers({ decompress: (b) => decompress(b) }),
  'test-sleep': async (input: unknown) => {
    const { ms, buf } = input as { ms: number; buf?: ArrayBuffer };
    await new Promise((r) => setTimeout(r, ms));
    return { output: { ms, bytes: buf?.byteLength ?? 0, buf }, transfer: buf === undefined ? [] : [buf] };
  },
  'test-spin': (input: unknown) => {
    const { units } = input as { units: number };
    let x = 0;
    for (let i = 0; i < units * SPIN_ROUND; i++) x = (x * 31 + i) % 1_000_003;
    return { output: { units, x }, transfer: [] };
  },
  'test-crash': () => {
    setTimeout(() => {
      throw new Error('test crash');
    }, 0);
    return { output: null, transfer: [] };
  },
};

serveJobs(parentPort as unknown as JobEndpoint, handlers);
