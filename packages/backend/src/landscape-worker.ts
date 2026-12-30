/**
 * A landscape thread (built to `dist/backend/landscape-worker.mjs`): one job
 * a message (`{id, job, input}`: a new landscape's folder written, an image
 * or a biome map imported over a world's files, an image read), answered
 * `{id, result}` once its files are on disk.
 *
 * A job's region tiles are made side by side on threads of this same file
 * (`{id, tile}`, answered with the tile's files, their bytes moved): this
 * thread reads the image and writes what they made, so several cores work on
 * one landscape and one thread writes it.
 */
import { parentPort } from 'node:worker_threads';

import { buildHeightmapTile, runLandscapeJob, type HeightmapTileResult, type HeightmapTileTask, type LandscapeJobName } from '@thirdlight/workspace';

import { guardCompression } from './ending-threads';
import { openHeightmap } from './heightmap-readers';
import { landscapeTileThreads, type LandscapeAnswer } from './landscape-runner';
import { createWorkerPool } from './worker-pool';

guardCompression();

/** How long a tile thread is kept after its last tile (the next command's landscape finds it running). */
const TILE_THREAD_IDLE_MS = 2_000;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const threads = landscapeTileThreads();
const pool = createWorkerPool<LandscapeAnswer>(new URL(import.meta.url), {
  threads,
  idleMs: TILE_THREAD_IDLE_MS,
  lost: (reason) => ({ ok: false, message: `a landscape's tile thread stopped${reason === undefined ? '' : `: ${reason}`}` }),
});
const tiles = {
  threads,
  run: async (tile: HeightmapTileTask): Promise<HeightmapTileResult> => {
    const a = await pool.run({ tile });
    if (!a.ok) throw new Error(a.message);
    return a.value as HeightmapTileResult;
  },
};

/** The buffers of a tile's files, each its own (one shared with other bytes is copied instead). */
function buffersOf(tile: HeightmapTileResult): ArrayBuffer[] {
  const all = [...tile.files.flatMap((f) => [f.before, f.after]), tile.level?.bytes ?? null];
  return all.flatMap((b) => (b !== null && b.byteLength === b.buffer.byteLength ? [b.buffer as ArrayBuffer] : []));
}

function makeTile(id: number, task: HeightmapTileTask): void {
  try {
    const files: Array<HeightmapTileResult['files'][number]> = [];
    const made: HeightmapTileResult = { ...buildHeightmapTile(task, (name, before, after) => files.push({ name, before, after })), files };
    parentPort!.postMessage({ id, result: { ok: true, value: made } satisfies LandscapeAnswer }, buffersOf(made));
  } catch (e) {
    parentPort!.postMessage({ id, result: { ok: false, message: messageOf(e) } satisfies LandscapeAnswer });
  }
}

parentPort?.on('message', (m: { id: number } & ({ tile: HeightmapTileTask } | { tile?: undefined; job: LandscapeJobName; input: never })) => {
  if (m.tile !== undefined) {
    makeTile(m.id, m.tile);
    return;
  }
  const { id, job, input } = m;
  runLandscapeJob(job, input, { open: openHeightmap, tiles }).then(
    (value) => parentPort!.postMessage({ id, result: { ok: true, value } satisfies LandscapeAnswer }),
    (e: unknown) => parentPort!.postMessage({ id, result: { ok: false, message: messageOf(e) } satisfies LandscapeAnswer }),
  );
});
