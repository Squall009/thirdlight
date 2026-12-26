/**
 * The threads landscapes are made on (`landscape-worker.ts`), so the
 * backend's own thread keeps answering every project while one is built from
 * its image. Run from source (tests), the jobs run in this thread.
 */
import { availableParallelism } from 'node:os';

import { landscapeJobsHere, type LandscapeJobs } from '@thirdlight/workspace';

import { openHeightmap } from './heightmap-readers';
import { processMemory } from './host-memory';
import { createWorkerPool } from './worker-pool';

/** What a landscape thread answers a job (or a tile) with. */
export type LandscapeAnswer = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

/** Landscapes made at once (each spreads over the cores by itself, and holds its image). A look at an image goes on one more thread. */
const LANDSCAPES_AT_ONCE = 2;
/** The tile threads of one landscape at most: past this, one thread's reading and writing holds them up. */
const TILE_THREADS_MAX = 8;
/** What a tile thread adds to the process: its script, a tile of 256 m, and what compressing its chunks leaves to be collected (measured: 360 MiB each, one to three of them). */
const TILE_THREAD_BYTES = 360 * 1024 * 1024;
/** The landscapes' threads hold at most this share of the memory together. */
const LANDSCAPE_MEMORY_SHARE = 1 / 4;
/** How long a landscape thread is kept after its last job. */
const LANDSCAPE_THREAD_IDLE_MS = 10_000;

/** The threads one landscape's tiles are made on: every core but the server's own thread's, which goes on answering, as many as its share of the memory holds. */
export function landscapeTileThreads(cores = availableParallelism(), memory = processMemory()): number {
  return Math.max(1, Math.min(TILE_THREADS_MAX, cores - 1, Math.floor((memory * LANDSCAPE_MEMORY_SHARE) / LANDSCAPES_AT_ONCE / TILE_THREAD_BYTES)));
}

export interface LandscapeThreads extends LandscapeJobs {
  /** Ends the threads for good: a job running fails once its thread has ended (its command then puts the files back), and none starts. */
  dispose(): void;
}

/** Threads of the worker script at `url` (null: the jobs run in this thread). */
export function createLandscapeThreads(url: URL | null, options: { idleMs?: number } = {}): LandscapeThreads {
  if (url === null) return { ...landscapeJobsHere(openHeightmap), dispose: () => undefined };
  const pool = createWorkerPool<LandscapeAnswer>(url, {
    threads: LANDSCAPES_AT_ONCE,
    idleMs: options.idleMs ?? LANDSCAPE_THREAD_IDLE_MS,
    lost: (reason) => ({ ok: false, message: `the thread it was made on stopped${reason === undefined ? '' : `: ${reason}`}` }),
  });
  let closed = false;
  return {
    run: async (job, input) => {
      if (closed) throw new Error('the backend is closing');
      const a = await pool.run({ job, input }, { urgent: job === 'read' });
      if (!a.ok) throw new Error(a.message);
      return a.value as never;
    },
    dispose: () => {
      closed = true;
      pool.dispose();
    },
  };
}
