/**
 * Where a world's far cache work runs. The backend gives it worker threads,
 * so a full build (minutes for a world of kilometres), a fine bake (hours
 * for one baked to 0.5 m) and the rebuild after each edit (a few hundred
 * milliseconds) never hold its event loop; from source all run in this
 * thread.
 */
import type { GridPlacement } from '@thirdlight/voxel';
import { rebuildFarCache, type FarRebuildReport, type FarSea } from './voxel-far-cache';
import { buildFarCacheInto, yieldingFarRunner, type FarBuildReport } from './voxel-far-build';
import { rebuildFarLiquid } from './voxel-far-liquid-build';
import { rebuildFarGas } from './voxel-far-gas-build';
import type { FarChannelChunks } from './voxel-far-follow';
import { inThreadFarFine, rebakeFarFine, type FarFineResult, type FarFineTask } from './voxel-far-fine';
import { inThreadPlantTiles, type PlantTileResult, type PlantTileTask } from './voxel-plants';
import type { LayerResult, LayerTask } from './voxel-layer-column';
import { foldLayerCache, foldLayerColumn } from './voxel-layer-column';

/** What a full build is told besides its world: the cache in use it may take from, and its stop flag. */
export interface FarBuildControl {
  readonly from?: string;
  readonly stop?: Int32Array;
}

/** A full build's counts as a thread answers them. */
export type FarBuildSummary = Pick<FarBuildReport, 'columns' | 'bricks' | 'held' | 'ms' | 'bakeMs'>;

/** A build's report cut to what crosses a thread. */
export function farBuildSummary(r: FarBuildReport): FarBuildSummary {
  return { columns: r.columns, bricks: r.bricks, held: r.held, ms: r.ms, bakeMs: r.bakeMs };
}

export interface FarCacheJobs {
  /**
   * A whole cache built into `fresh` ({@link buildFarCacheInto}), structure grids resampled where `grids` place them;
   * the cache in use (`control.from`) is left as it is and what did not change is taken from it; `control.stop` ends
   * the build at its next column or file (it throws `FarBuildStopped`, its folder left for a later build to go on).
   */
  build(worldDir: string, fresh: string, grids?: readonly GridPlacement[], sea?: FarSea | null, control?: FarBuildControl): Promise<FarBuildSummary | void>;
  /**
   * The kept ancestors of `chunks` and the baked fine nodes over them built again in place ({@link rebuildFarWorldCache}), the grids where `grids`
   * place them; the liquid channel over them and over `channels.liquid` (chunks whose change only moved liquid), the gas channel over `channels.gas` (every chunk whose change moved gas).
   */
  rebuild(worldDir: string, cacheDir: string, chunks: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly cz: number }>, grids?: readonly GridPlacement[], sea?: FarSea | null, channels?: FarChannelChunks): Promise<FarRebuildReport>;
  /** Fine bake jobs (voxel-far-fine.ts), each answered as it is built (nothing is written: the caller writes the columns). */
  bakeFine(tasks: readonly FarFineTask[]): AsyncIterable<FarFineResult>;
  /** Tile jobs of the large-plant set (voxel-plants.ts), each answered as it is made (nothing is written: the caller writes the lists); absent: run in this thread. */
  plants?(tasks: readonly PlantTileTask[]): AsyncIterable<PlantTileResult>;
  /** A layered world's fold job (voxel-layer-column.ts), answered when made (a column's chunks; a cache region written); absent: run in this thread. */
  layers?(task: LayerTask): Promise<LayerResult>;
  /** Fold jobs it runs at once (its threads; absent: one). */
  readonly layerThreads?: number;
  /** Stops what it started (its worker threads). */
  close(): void;
}

/** A layered world's fold job in this thread. */
export function runLayerTaskHere(task: LayerTask): Promise<LayerResult> {
  return Promise.resolve(task.kind === 'column' ? foldLayerColumn(task) : foldLayerCache(task));
}

/**
 * A rebuild after an edit: the kept levels' ancestors of `chunks` and their
 * baked bricks ({@link rebuildFarCache}), then the fine nodes over them in
 * the baked fine columns ({@link rebakeFarFine}), then the liquid channel
 * over them and over `channels.liquid`, the chunks whose change moved only
 * liquid (voxel-far-liquid-build.ts), and the gas channel over
 * `channels.gas` alone, the chunks whose change moved gas
 * (voxel-far-gas-build.ts: the channel reads gas cells only, so ground dug or
 * built where no gas was or is leaves it as it is): for the channels' own
 * chunks no node or brick is built, and a channel with no chunk is not
 * touched.
 */
export function rebuildFarWorldCache(worldDir: string, cacheDir: string, chunks: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly cz: number }>, grids: readonly GridPlacement[] = [], sea: FarSea | null = null, channels: FarChannelChunks = { liquid: [], gas: [] }): FarRebuildReport {
  const t0 = performance.now();
  const coarse: FarRebuildReport = chunks.length > 0 ? rebuildFarCache(worldDir, cacheDir, chunks, grids, sea) : { rebuilt: [], files: [], ms: 0 };
  const fine = chunks.length > 0 ? rebakeFarFine(worldDir, cacheDir, chunks, undefined, grids, sea) : undefined;
  const wet = [...chunks, ...channels.liquid];
  const liquid = wet.length > 0 ? rebuildFarLiquid(worldDir, cacheDir, wet, grids, sea) : undefined;
  const gas = channels.gas.length > 0 ? rebuildFarGas(worldDir, cacheDir, channels.gas, sea) : undefined;
  return { ...coarse, ms: performance.now() - t0, ...(fine !== undefined ? { fine } : {}), ...(liquid !== undefined ? { liquid } : {}), ...(gas !== undefined ? { gas } : {}) };
}

/** Far cache work in this thread: a full build and a fine bake give the event loop back between region columns. */
export function inProcessFarJobs(): FarCacheJobs {
  return {
    build: async (worldDir, fresh, grids = [], sea = null, control = {}) => farBuildSummary(await buildFarCacheInto(worldDir, fresh, { run: yieldingFarRunner(worldDir, grids, sea), grids, sea, ...control })),
    rebuild: (worldDir, cacheDir, chunks, grids = [], sea = null, channels = { liquid: [], gas: [] }) => Promise.resolve(rebuildFarWorldCache(worldDir, cacheDir, chunks, grids, sea, channels)),
    bakeFine: (tasks) => inThreadFarFine()(tasks),
    plants: (tasks) => inThreadPlantTiles(tasks),
    layers: runLayerTaskHere,
    layerThreads: 1,
    close: () => undefined,
  };
}
