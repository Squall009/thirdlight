/**
 * The voxel far cache worker thread (built beside the backend bundle,
 * `dist/backend/far-cache-worker.mjs`): one job a message, a whole far
 * cache built into a fresh folder or an edit's ancestors built again in
 * place, answered when it is on disk. A mountain world's full build takes
 * minutes and an edit's rebuild a few hundred milliseconds; here neither
 * holds up the backend's event loop.
 *
 * A full build's region columns go to threads of this same file (`column`
 * messages, a column's nodes answered and written by the build as they
 * land), and so do its bake jobs (`bake` messages),
 * so a world of kilometres bakes in minutes rather than most of an hour. A
 * world's fine levels bake on threads of this file too (`fine` messages, a
 * region column each), sent by the backend's far cache jobs, and so do the
 * large-plant set's tiles (`plants` messages, a 256 m tile each), and a layered world's fold jobs (`layers`
 * messages: a chunk column compiled, answered with its changed chunks' bytes; or a region of the cache below the
 * selected layer, written to the project's cache). A world's far light is baked by a thread of its own (`lightBake`),
 * its squares on threads of this file (`light` messages).
 */
import { parentPort } from 'node:worker_threads';

import { bakeFarFineColumn, bakeFarLight, buildFarCacheInto, farBuildSummary, farColumnNodes, farGoOn, farSeaKey, FarWorldSource, plantTileJob, rebuildFarWorldCache, runFarBakeFromCache, runFarLightTask, runLayerTask, type FarBakeResult, type FarBakeRunner, type FarBakeTask, type FarColumnResult, type FarColumnRunner, type FarFineResult, type FarFineTask, type FarLightTask, type FarLightTaskResult, type LayerResult, type LayerTask, type PlantTileResult, type PlantTileTask } from '@thirdlight/workspace';

import { guardCompression } from './ending-threads';
import type { FarBuildTask, FarLightAnswer, FarLightBakeTask, FarRebuildAnswer, FarRebuildTask } from './far-cache-runner';
import { FAR_LIGHT_THREADS, threadPoolRun, type ThreadAnswer, type ThreadJob } from './far-cache-threads';

guardCompression();

/** A full build's bake jobs on threads of this file, answers as they land. */
function threadedBake(): FarBakeRunner {
  return (tasks) => threadPoolRun<FarBakeTask, FarBakeResult>(new URL(import.meta.url), 'bake', tasks);
}

/** One region column of a full build, as a column thread takes it. */
interface FarColumnTask {
  readonly worldDir: string;
  readonly rx: number;
  readonly rz: number;
  readonly minLevel: number;
  readonly grids: ConstructorParameters<typeof FarWorldSource>[1];
  readonly sea: ConstructorParameters<typeof FarWorldSource>[3];
}

/** A full build's region columns on threads of this file, answers as they land. */
function threadedColumns(worldDir: string, grids: FarColumnTask['grids'], sea: FarColumnTask['sea']): FarColumnRunner {
  return (columns, minLevel) => threadPoolRun<FarColumnTask, FarColumnResult>(new URL(import.meta.url), 'column', columns.map(([rx, rz]) => ({ worldDir, rx, rz, minLevel, grids, sea })));
}

/** The world a fine bake thread reads, kept while its jobs name the same folder. */
let fineWorld: { key: string; world: FarWorldSource } | null = null;

/** Posts a job's answer, its entries' bytes moved rather than copied. */
function answer(id: number, result: FarBakeResult | FarFineResult): void {
  const transfer = result.entries.flatMap((e) => ('stored' in e ? [e.stored.buffer as ArrayBuffer] : []));
  parentPort!.postMessage({ id, ok: true, result } satisfies ThreadAnswer<FarBakeResult | FarFineResult>, transfer);
}

parentPort?.on('message', (t: FarBuildTask | FarRebuildTask | ThreadJob<FarColumnTask> | ThreadJob<FarBakeTask> | ThreadJob<FarFineTask> | ThreadJob<PlantTileTask> | ThreadJob<LayerTask> | ThreadJob<FarLightTask> | FarLightBakeTask) => {
  if (t.kind === 'light') {
    const { id, task } = t as ThreadJob<FarLightTask>;
    try {
      const result = runFarLightTask(task);
      parentPort!.postMessage({ id, ok: true, result } satisfies ThreadAnswer<FarLightTaskResult>, [...result.parts.flatMap((p) => [p.at.buffer as ArrayBuffer, p.light.buffer as ArrayBuffer]), ...(result.near ?? []).flat().map((c) => c.packed.buffer as ArrayBuffer)]);
    } catch (e) {
      parentPort!.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies ThreadAnswer<never>);
    }
    return;
  }
  if (t.kind === 'lightBake') {
    const { worldDir, farDir, dir, asks, grids, sea, near, stop } = (t as FarLightBakeTask).job;
    const tell = (a: FarLightAnswer): void => parentPort!.postMessage(a);
    bakeFarLight(worldDir, farDir, dir, asks, {
      grids,
      sea,
      ...(near === true ? { near } : {}),
      ...(stop !== undefined ? { stop } : {}),
      run: (tasks) => threadPoolRun<FarLightTask, FarLightTaskResult>(new URL(import.meta.url), 'light', tasks, FAR_LIGHT_THREADS),
      progress: (done, total) => tell({ done, total }),
    }).then((manifest) => tell({ manifest }), (e: unknown) => tell({ error: e instanceof Error ? e.message : String(e) }));
    return;
  }
  if (t.kind === 'layers') {
    const { id, task } = t as ThreadJob<LayerTask>;
    try {
      const result = runLayerTask(task);
      // The chunks' bytes are moved, not copied.
      const transfer = result.kind === 'column' ? result.chunks.flatMap((c) => (c.entry !== null && 'stored' in c.entry ? [c.entry.stored.buffer as ArrayBuffer] : [])) : [];
      parentPort!.postMessage({ id, ok: true, result } satisfies ThreadAnswer<LayerResult>, transfer);
    } catch (e) {
      parentPort!.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies ThreadAnswer<never>);
    }
    return;
  }
  if (t.kind === 'column') {
    // A region column read by a source of its own (what the source keeps of the column goes with it).
    const { id, task } = t as ThreadJob<FarColumnTask>;
    try {
      const result = farColumnNodes(new FarWorldSource(task.worldDir, task.grids, true, task.sea ?? null), task.rx, task.rz, task.minLevel);
      const transfer = [...new Set(result.levels.flatMap(([, entries]) => entries.flatMap((e) => ('stored' in e ? [e.stored.buffer as ArrayBuffer] : []))))];
      parentPort!.postMessage({ id, ok: true, result } satisfies ThreadAnswer<FarColumnResult>, transfer);
    } catch (e) {
      parentPort!.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies ThreadAnswer<never>);
    }
    return;
  }
  if (t.kind === 'plants') {
    // A large-plant tile: read from the world's files, answered with its list's bytes (written by the backend).
    const id = (t as ThreadJob<PlantTileTask>).id;
    try {
      const result = plantTileJob((t as ThreadJob<PlantTileTask>).task);
      parentPort!.postMessage({ id, ok: true, result } satisfies ThreadAnswer<PlantTileResult>);
    } catch (e) {
      parentPort!.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies ThreadAnswer<never>);
    }
    return;
  }
  if (t.kind === 'bake' || t.kind === 'fine') {
    try {
      if (t.kind === 'bake') answer(t.id, runFarBakeFromCache((t as ThreadJob<FarBakeTask>).task));
      else {
        const task = (t as ThreadJob<FarFineTask>).task;
        const key = `${task.worldDir}\u0000${JSON.stringify(task.grids ?? [])}\u0000${farSeaKey(task.sea)}`;
        if (fineWorld?.key !== key) fineWorld = { key, world: new FarWorldSource(task.worldDir, task.grids, true, task.sea ?? null) };
        answer(t.id, bakeFarFineColumn(fineWorld.world, task));
      }
    } catch (e) {
      parentPort!.postMessage({ id: t.id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies ThreadAnswer<never>);
    }
    return;
  }
  if (t.kind === 'rebuild') {
    const job = t as FarRebuildTask;
    let result: FarRebuildAnswer;
    try {
      result = { ok: true, report: rebuildFarWorldCache(job.worldDir, job.cacheDir, job.chunks, job.grids, job.sea, job.channels, () => farGoOn(job.stop)) };
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    parentPort!.postMessage({ id: job.id, result });
    return;
  }
  const job = t as FarBuildTask;
  void (async () => {
    try {
      const r = await buildFarCacheInto(job.worldDir, job.fresh, { run: threadedColumns(job.worldDir, job.grids, job.sea), bake: threadedBake(), grids: job.grids, sea: job.sea, ...(job.from !== undefined ? { from: job.from } : {}), ...(job.stop !== undefined ? { stop: job.stop } : {}) });
      parentPort!.postMessage({ id: job.id, ok: true, build: farBuildSummary(r) });
    } catch (e) {
      parentPort!.postMessage({
        id: job.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  })();
});
