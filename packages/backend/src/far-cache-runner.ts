/**
 * Voxel far cache work off the backend's event loop: full builds, fine
 * bakes, the large-plant set's tiles and the rebuild after each edit run on worker threads
 * (`far-cache-worker.ts`).
 * A full build gets a thread of its own, so a world of kilometres being
 * built never delays another world's edit; the rebuilds after edits run a
 * world a thread, kept for the next one and ended when idle, since the one
 * after a change of a whole landscape takes minutes. Run from source
 * (tests), the work runs in this thread (`inProcessFarJobs`): the cache
 * bytes are the same either way.
 */
import type { Worker } from 'node:worker_threads';

import { inProcessFarJobs, type FarBuildSummary, type FarCacheJobs, type FarFineResult, type FarFineTask, type FarLightJob, type FarLightManifest, type FarChannelChunks, type FarRebuildReport, type LayerResult, type LayerTask, type PlantTileResult, type PlantTileTask } from '@thirdlight/workspace';

/** Where a world's structure grids stand, as the far jobs take them. */
type GridPlacement = NonNullable<Parameters<FarCacheJobs['build']>[2]>[number];
/** The world's sea and its mask, as the far jobs take them. */
type FarSea = Parameters<FarCacheJobs['build']>[3];

import { endThread, startThread } from './ending-threads';
import { FAR_BAKE_THREADS, threadPoolRun, type ThreadAnswer, type ThreadJob } from './far-cache-threads';
import { createWorkerPool } from './worker-pool';

/** A full build as posted, with the id its answer carries. */
export interface FarBuildTask {
  readonly kind: 'build';
  readonly id: number;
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

/** A rebuild after a change as posted, with the id its answer carries. */
export interface FarRebuildTask {
  readonly kind: 'rebuild';
  readonly id: number;
  readonly worldDir: string;
  readonly cacheDir: string;
  readonly chunks: readonly FarChunk[];
  readonly grids: readonly GridPlacement[];
  readonly sea: FarSea;
  /** Chunks whose change only moved liquid, or gas: only the liquid or gas channel over them is built again. */
  readonly channels: FarChannelChunks;
  /** The rebuild's stop flag (shared memory: set here, read by the worker before each node). */
  readonly stop?: Int32Array;
}

/** A light bake as posted to a thread of its own. */
export interface FarLightBakeTask {
  readonly kind: 'lightBake';
  readonly job: FarLightJob;
}

/** What a light bake's thread says: squares done, then the manifest or why not. */
export type FarLightAnswer = { readonly done: number; readonly total: number } | { readonly manifest: FarLightManifest } | { readonly error: string };

type FarChunk = Parameters<FarCacheJobs['rebuild']>[2][number];

/** What a rebuild's thread answers. */
export type FarRebuildAnswer = { readonly ok: true; readonly report: FarRebuildReport } | { readonly ok: false; readonly error: string };

type BuildAnswer = { id: number; ok: true; build: FarBuildSummary } | { id: number; ok: false; error: string };

/** Milliseconds a kept thread is idle before it is ended. */
const IDLE_MS = 30_000;

/** Worlds rebuilt after a change at once, a thread each: two at least, however few cores there are, so one world's minutes never hold up another's stroke. */
const REBUILD_THREADS = Math.max(2, FAR_BAKE_THREADS);

/** A full build on a thread of its own: what it answered, and how to end it early. */
function buildThread(url: URL, task: FarBuildTask): { readonly built: Promise<FarBuildSummary>; stop(): void } {
  const worker = startThread(url);
  worker.unref();
  const stop = (): void => void endThread(worker);
  const built = new Promise<FarBuildSummary>((resolve, reject) => {
    worker.on('message', (a: BuildAnswer) => (a.ok ? resolve(a.build) : reject(new Error(a.error))));
    worker.on('error', reject);
    worker.on('exit', (code) => reject(new Error(`far cache worker stopped (exit ${code})`)));
    worker.postMessage(task);
  }).finally(stop);
  return { built, stop };
}

/** A light bake on a thread of its own (its squares on more of them), and how to end it at once. */
function lightThread(url: URL, job: FarLightJob, progress: (done: number, total: number) => void): { readonly built: Promise<FarLightManifest>; stop(): void } {
  const worker = startThread(url);
  worker.unref();
  const stop = (): void => void endThread(worker);
  const built = new Promise<FarLightManifest>((resolve, reject) => {
    worker.on('message', (a: FarLightAnswer) => {
      if ('done' in a) progress(a.done, a.total);
      else if ('manifest' in a) resolve(a.manifest);
      else reject(new Error(a.error));
    });
    worker.on('error', reject);
    worker.on('exit', (code) => reject(new Error(`far light worker stopped (exit ${code})`)));
    worker.postMessage({ kind: 'lightBake', job } satisfies FarLightBakeTask);
  }).finally(stop);
  return { built, stop };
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
    const t = { worker: startThread(this.url), waiting: new Map<number, { resolve: (r: LayerResult) => void; reject: (e: Error) => void }>() };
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
    for (const t of this.threads.splice(0)) void endThread(t.worker);
  }
}

/** The far cache jobs on worker threads at `workerUrl` (null: in this thread). */
export function createFarCacheJobs(workerUrl: URL | null): FarCacheJobs {
  if (workerUrl === null) return inProcessFarJobs();
  const builds = new Set<{ stop(): void }>();
  const rebuilds = createWorkerPool<FarRebuildAnswer>(workerUrl, { threads: REBUILD_THREADS, idleMs: IDLE_MS, lost: (reason) => ({ ok: false, error: `far cache worker stopped${reason === undefined ? '' : `: ${reason}`}` }) });
  const layerThreads = new LayerThreads(workerUrl);
  const plain = (chunks: readonly FarChunk[]): FarChunk[] => chunks.map(({ cx, cy, cz }) => ({ cx, cy, cz }));
  return {
    async build(worldDir, fresh, grids = [], sea = null, control = {}) {
      const b = buildThread(workerUrl, { kind: 'build', id: 1, worldDir, fresh, grids, sea, ...control });
      builds.add(b);
      try {
        return await b.built;
      } finally {
        builds.delete(b);
      }
    },
    async rebuild(worldDir, cacheDir, chunks, grids = [], sea = null, channels = { liquid: [], gas: [] }, stop) {
      const task: Omit<FarRebuildTask, 'id'> = { kind: 'rebuild', worldDir, cacheDir, chunks: plain(chunks), grids, sea, channels: { liquid: plain(channels.liquid), gas: plain(channels.gas) }, ...(stop !== undefined ? { stop } : {}) };
      const a = await rebuilds.run({ ...task }, { group: cacheDir });
      if (!a.ok) throw new Error(a.error);
      return a.report;
    },
    bakeFine(tasks) {
      return threadPoolRun<FarFineTask, FarFineResult>(workerUrl, 'fine', tasks);
    },
    plants(tasks) {
      return threadPoolRun<PlantTileTask, PlantTileResult>(workerUrl, 'plants', tasks);
    },
    async light(job, progress) {
      const b = lightThread(workerUrl, job, progress);
      builds.add(b);
      try {
        return await b.built;
      } finally {
        builds.delete(b);
      }
    },
    layers: (task) => layerThreads.run(task),
    layerThreads: FAR_BAKE_THREADS,
    close() {
      layerThreads.stop();
      for (const b of builds) b.stop();
      builds.clear();
      rebuilds.dispose();
    },
  };
}
