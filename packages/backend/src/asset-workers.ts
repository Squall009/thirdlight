/**
 * The threads an import's file work runs on (`asset-jobs.ts`): thousands of
 * files are read, hashed and inspected side by side while the backend's own
 * thread keeps answering the editor. Run from source (tests), the jobs run in
 * this thread, one at a time.
 */
import { availableParallelism, totalmem } from 'node:os';

import { ASSET_JOBS, type AssetJobInput, type AssetJobName, type AssetJobResult } from './asset-jobs';
import { createWorkerPool } from './worker-pool';

export interface AssetWorkers {
  /** How many jobs run at once (a caller with many keeps a few more than this waiting). */
  readonly parallelism: number;
  /** Run a job; `holds`: the size of the file it reads, counted against the memory the threads may hold together; `transfer`: buffers of the input moved to the thread. */
  run<K extends AssetJobName>(job: K, input: AssetJobInput<K>, options?: { holds?: number; transfer?: ArrayBuffer[] }): Promise<AssetJobResult<K>>;
  dispose(): void;
}

/** The threads at most: file work gains little past this, and an encoder beside it wants the cores. */
const ASSET_THREADS_MAX = 8;
/** How long a thread is kept after its last job. */
const ASSET_THREAD_IDLE_MS = 10_000;
/** What a job holds per byte it reads: the file, the copy without its pictures, the copy with its levels. */
const HELD_PER_BYTE = 3;
/** A file whose size the caller does not know counts as this large. */
const HOLDS_DEFAULT = 32 * 1024 * 1024;

/** The import threads for this host: every core but one, at most `ASSET_THREADS_MAX`. */
export function assetThreads(cores = availableParallelism()): number {
  return Math.max(1, Math.min(ASSET_THREADS_MAX, cores - 1));
}

/** Threads of the worker script at `url` (null: the jobs run in this thread). */
export function createAssetWorkers(url: URL | null, options: { threads?: number; idleMs?: number } = {}): AssetWorkers {
  if (url === null) {
    return {
      parallelism: 1,
      run: async <K extends AssetJobName>(job: K, input: AssetJobInput<K>): Promise<AssetJobResult<K>> => (await ASSET_JOBS[job](input as never)) as AssetJobResult<K>,
      dispose: () => undefined,
    };
  }
  const threads = options.threads ?? assetThreads();
  const pool = createWorkerPool<unknown>(url, {
    threads,
    idleMs: options.idleMs ?? ASSET_THREAD_IDLE_MS,
    budget: totalmem() / 8,
    lost: (reason) => ({ ok: false, code: 'import_failed', message: `the import stopped${reason === undefined ? '' : `: ${reason}`}` }),
  });
  return {
    parallelism: threads,
    run: async (job, input, o = {}) => (await pool.run({ job, input }, { cost: (o.holds ?? HOLDS_DEFAULT) * HELD_PER_BYTE, ...(o.transfer !== undefined ? { transfer: o.transfer } : {}) })) as never,
    dispose: () => pool.dispose(),
  };
}
