/**
 * Voxel far cache work off the backend's event loop: full builds, fine
 * bakes, the large-plant set's tiles and the rebuild after each edit run on worker threads
 * (`far-cache-worker.ts`).
 * A full build gets a thread of its own, so a world of kilometres being
 * built never delays another world's edit; edits share one kept thread,
 * stopped when idle. Run from source (tests), the work runs in this thread
 * (`inProcessFarJobs`): the cache bytes are the same either way.
 */
import { Worker } from 'node:worker_threads';

import { inProcessFarJobs, type FarBuildSummary, type FarCacheJobs, type FarFineResult, type FarFineTask, type FarChannelChunks, type FarRebuildReport, type LayerResult, type LayerTask, type PlantTileResult, type PlantTileTask } from '@thirdlight/workspace';

/** Where a world's structure grids stand, as the far jobs take them. */
type GridPlacement = NonNullable<Parameters<FarCacheJobs['build']>[2]>[number];
/** The world's sea and its mask, as the far jobs take them. */
type FarSea = Parameters<FarCacheJobs['build']>[3];

import { FAR_BAKE_THREADS, threadPoolRun, type ThreadAnswer, type ThreadJob } from './far-cache-threads';

/** One job for the worker. */
type FarCacheJob =
  | {
      readonly kind: 'build';
      readonly worldDir: string;
      readonly fresh: string;
      /** Where the world's structure grids stand (their objects' places): resampled into the far levels. */
      readonly grids: readonly GridPlacement[];
      /** The world's sea and its mask (null: none): composed into the cells read. */
      readonly sea: FarSea;
      /** The cache in use: what did not change is taken from it. */
      readonly from?: string;
      /** The build's stop flag (shared memory: set here, read by the worker between columns and files). */
      readonly stop?: Int32Array;
    }
  | {
      readonly kind: 'rebuild';
      readonly worldDir: string;
      readonly cacheDir: string;
      readonly chunks: ReadonlyArray<{
        readonly cx: number;
        readonly cy: number;
        readonly cz: number;
      }>;
      readonly grids: readonly GridPlacement[];
      readonly sea: FarSea;
      /** Chunks whose change only moved liquid, or gas: only the liquid or gas channel over them is built again. */
      readonly channels: FarChannelChunks;
    };

/** A job as posted, with the id its answer carries. */
export type FarCacheTask = FarCacheJob & { readonly id: number };

type Answer = { id: number; ok: true; report?: FarRebuildReport; build?: FarBuildSummary } | { id: number; ok: false; error: string };

/** Milliseconds the edits' worker is kept idle before it is stopped. */
const IDLE_MS = 30_000;

/** A worker thread answering jobs by id; `onIdle` when nothing waits on it any more. */
class FarWorker {
  private serial = 0;
  private readonly waiting = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void }>();
  private readonly worker: Worker;

  constructor(url: URL, onExit: () => void) {
    this.worker = new Worker(url);
    this.worker.on('message', (a: Answer) => {
      const p = this.waiting.get(a.id);
      this.waiting.delete(a.id);
      p?.resolve(a);
    });
    const fail = (e: Error): void => {
      for (const p of this.waiting.values()) p.reject(e);
      this.waiting.clear();
      onExit();
    };
    this.worker.on('error', fail);
    this.worker.on('exit', (code) => fail(new Error(`far cache worker stopped (exit ${code})`)));
    this.worker.unref();
  }

  get busy(): boolean {
    return this.waiting.size > 0;
  }

  async run(task: FarCacheJob): Promise<Answer & { ok: true }> {
    const id = ++this.serial;
    const a = await new Promise<Answer>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ ...task, id });
    });
    if (!a.ok) throw new Error(a.error);
    return a;
  }

  stop(): void {
    void this.worker.terminate();
  }
}

/**
 * Threads kept for a layered world's fold jobs (voxel-layer-column.ts): up to {@link FAR_BAKE_THREADS}, started when
 * a job comes and stopped once idle; a job goes to the thread with the fewest waiting.
 */
class LayerThreads {
  private readonly threads: Array<{ worker: Worker; waiting: Map<number, { resolve: (r: LayerResult) => void; reject: (e: Error) => void }> }> = [];
  private serial = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly url: URL) {}

  run(task: LayerTask): Promise<LayerResult> {
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = null;
    let t = this.threads.reduce<(typeof this.threads)[number] | undefined>((best, x) => (best === undefined || x.waiting.size < best.waiting.size ? x : best), undefined);
    if (t === undefined || (t.waiting.size > 0 && this.threads.length < FAR_BAKE_THREADS)) t = this.start();
    const id = ++this.serial;
    const thread = t;
    return new Promise<LayerResult>((resolve, reject) => {
      thread.waiting.set(id, { resolve, reject });
      thread.worker.postMessage({ kind: 'layers', id, task } satisfies ThreadJob<LayerTask>);
    }).finally(() => this.sleepWhenIdle());
  }

  private start(): (typeof this.threads)[number] {
    const t = { worker: new Worker(this.url), waiting: new Map<number, { resolve: (r: LayerResult) => void; reject: (e: Error) => void }>() };
    t.worker.on('message', (a: ThreadAnswer<LayerResult>) => {
      const p = t.waiting.get(a.id);
      t.waiting.delete(a.id);
      if (a.ok) p?.resolve(a.result);
      else p?.reject(new Error(a.error));
    });
    const fail = (e: Error): void => {
      for (const p of t.waiting.values()) p.reject(e);
      t.waiting.clear();
      const i = this.threads.indexOf(t);
      if (i >= 0) this.threads.splice(i, 1);
    };
    t.worker.on('error', fail);
    t.worker.on('exit', (code) => fail(new Error(`layer fold worker stopped (exit ${code})`)));
    t.worker.unref();
    this.threads.push(t);
    return t;
  }

  private sleepWhenIdle(): void {
    if (this.threads.some((t) => t.waiting.size > 0)) return;
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
    this.idle.unref();
  }

  stop(): void {
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = null;
    for (const t of this.threads.splice(0)) void t.worker.terminate();
  }
}

/** The far cache jobs on worker threads at `workerUrl` (null: in this thread). */
export function createFarCacheJobs(workerUrl: URL | null): FarCacheJobs {
  if (workerUrl === null) return inProcessFarJobs();
  const builds = new Set<FarWorker>();
  let edits: FarWorker | null = null;
  const layerThreads = new LayerThreads(workerUrl);
  let idle: ReturnType<typeof setTimeout> | null = null;
  return {
    async build(worldDir, fresh, grids = [], sea = null, control = {}) {
      const w: FarWorker = new FarWorker(workerUrl, () => builds.delete(w));
      builds.add(w);
      try {
        return (await w.run({ kind: 'build', worldDir, fresh, grids, sea, ...control })).build;
      } finally {
        builds.delete(w);
        w.stop();
      }
    },
    async rebuild(worldDir, cacheDir, chunks, grids = [], sea = null, channels = { liquid: [], gas: [] }) {
      if (idle !== null) clearTimeout(idle);
      const w = (edits ??= new FarWorker(workerUrl, () => {
        if (edits === w) edits = null;
      }));
      try {
        return (
          await w.run({
            kind: 'rebuild',
            worldDir,
            cacheDir,
            chunks: chunks.map(({ cx, cy, cz }) => ({ cx, cy, cz })),
            grids,
            sea,
            channels: { liquid: channels.liquid.map(({ cx, cy, cz }) => ({ cx, cy, cz })), gas: channels.gas.map(({ cx, cy, cz }) => ({ cx, cy, cz })) },
          })
        ).report!;
      } finally {
        if (!w.busy) {
          idle = setTimeout(() => {
            if (edits === w && !w.busy) {
              edits = null;
              w.stop();
            }
          }, IDLE_MS);
          idle.unref();
        }
      }
    },
    bakeFine(tasks) {
      return threadPoolRun<FarFineTask, FarFineResult>(workerUrl, 'fine', tasks);
    },
    plants(tasks) {
      return threadPoolRun<PlantTileTask, PlantTileResult>(workerUrl, 'plants', tasks);
    },
    layers: (task) => layerThreads.run(task),
    layerThreads: FAR_BAKE_THREADS,
    close() {
      layerThreads.stop();
      if (idle !== null) clearTimeout(idle);
      for (const w of builds) w.stop();
      builds.clear();
      edits?.stop();
      edits = null;
    },
  };
}
