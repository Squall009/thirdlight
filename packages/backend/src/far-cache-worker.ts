/**
 * The voxel far cache worker thread (built beside the backend bundle,
 * `dist/backend/far-cache-worker.mjs`): one job a message, a whole far
 * cache built into a fresh folder or an edit's ancestors built again in
 * place, answered when it is on disk. A mountain world's full build takes
 * minutes and an edit's rebuild a few hundred milliseconds; here neither
 * holds up the backend's event loop.
 *
 * A full build bakes every node's bricks too, a few times the nodes' own
 * build: its bake jobs go to threads of this same file (`bake` messages),
 * so a world of kilometres bakes in minutes rather than most of an hour. A
 * world's fine levels bake on threads of this file too (`fine` messages, a
 * region column each), sent by the backend's far cache jobs, and so do the
 * large-plant set's tiles (`plants` messages, a 256 m tile each), and a layered world's fold jobs (`layers`
 * messages: a chunk column compiled, answered with its changed chunks' bytes; or a region of the cache below the
 * selected layer, written to the project's cache).
 */
import { parentPort } from 'node:worker_threads';

import { bakeFarFineColumn, buildFarCacheInto, farSeaKey, FarWorldSource, foldLayerCache, foldLayerColumn, plantTileJob, rebuildFarWorldCache, runFarBakeFromCache, type FarBakeResult, type FarBakeRunner, type FarBakeTask, type FarFineResult, type FarFineTask, type LayerResult, type LayerTask, type PlantTileResult, type PlantTileTask } from '@thirdlight/workspace';

import type { FarCacheTask } from './far-cache-runner';
import { threadPoolRun, type ThreadAnswer, type ThreadJob } from './far-cache-threads';

/** A full build's bake jobs on threads of this file, answers as they land. */
function threadedBake(): FarBakeRunner {
  return (tasks) => threadPoolRun<FarBakeTask, FarBakeResult>(new URL(import.meta.url), 'bake', tasks);
}

/** The world a fine bake thread reads, kept while its jobs name the same folder. */
let fineWorld: { key: string; world: FarWorldSource } | null = null;

/** Posts a job's answer, its entries' bytes moved rather than copied. */
function answer(id: number, result: FarBakeResult | FarFineResult): void {
  const transfer = result.entries.flatMap((e) => ('stored' in e ? [e.stored.buffer as ArrayBuffer] : []));
  parentPort!.postMessage({ id, ok: true, result } satisfies ThreadAnswer<FarBakeResult | FarFineResult>, transfer);
}

parentPort?.on('message', (t: FarCacheTask | ThreadJob<FarBakeTask> | ThreadJob<FarFineTask> | ThreadJob<PlantTileTask> | ThreadJob<LayerTask>) => {
  if (t.kind === 'layers') {
    const { id, task } = t as ThreadJob<LayerTask>;
    try {
      const result = task.kind === 'column' ? foldLayerColumn(task) : foldLayerCache(task);
      // The chunks' bytes are moved, not copied.
      const transfer = result.kind === 'column' ? result.chunks.flatMap((c) => (c.bytes === null ? [] : [c.bytes.buffer as ArrayBuffer])) : [];
      parentPort!.postMessage({ id, ok: true, result } satisfies ThreadAnswer<LayerResult>, transfer);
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
  const job = t as FarCacheTask;
  void (async () => {
    try {
      if (job.kind === 'build') {
        await buildFarCacheInto(job.worldDir, job.fresh, { bake: threadedBake(), grids: job.grids, sea: job.sea });
        parentPort!.postMessage({ id: job.id, ok: true });
      } else {
        parentPort!.postMessage({
          id: job.id,
          ok: true,
          report: rebuildFarWorldCache(job.worldDir, job.cacheDir, job.chunks, job.grids, job.sea, job.channels),
        });
      }
    } catch (e) {
      parentPort!.postMessage({
        id: job.id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  })();
});
