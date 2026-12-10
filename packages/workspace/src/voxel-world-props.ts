/**
 * A lattice's prop overlay on disk: region files (region file v2, in that
 * lattice's own cells, its grid id in their headers) in the world's
 * `props/` folder for the world grid, `grid-<id>/props/` for a structure
 * grid, holding only prop values, listed by the manifest's `props`. The
 * store layer alone reads and writes them; every reader composes them over
 * the base cells (`composePropValue`).
 */
import { join } from 'node:path';
import { checkPropOverlayValue, chunkOfKey, createDenseChunk, recordValue, WORLD_GRID_ID, type ChunkCoord, type PaletteStore } from '@thirdlight/voxel';
import { RegionWorld } from './voxel-world-files';
import { propsFolder, readVoxelWorldManifest, worldOptions, type VoxelWorldManifest } from './voxel-world-manifest';

/** Throws unless every cell of a store is air or a prop value (`what` names where it was read). */
export function checkPropOverlayStore(store: PaletteStore, what: string): void {
  const grid = store.grid;
  const cells = createDenseChunk(grid);
  const c: ChunkCoord = { cx: 0, cy: 0, cz: 0 };
  for (const key of store.chunkKeys()) {
    chunkOfKey(grid, key, c);
    if (!store.exportChunk(c.cx, c.cy, c.cz, cells)) continue;
    for (let i = 0; i < cells.material.length; i++) {
      if (cells.material[i] === 0) continue;
      checkPropOverlayValue(recordValue(cells.material[i]!, cells.role[i]!, cells.shape[i]!, cells.wetness[i]!), `${what}: chunk ${c.cx},${c.cy},${c.cz}`);
    }
  }
}

/** The lattice's overlay as the manifest lists it (null: none). */
export function listedPropRegions(m: VoxelWorldManifest, gridId: number): readonly string[] | null {
  const props = gridId === WORLD_GRID_ID ? m.props : m.grids.find((g) => g.id === gridId)?.props;
  return props?.regions ?? null;
}

/**
 * A lattice's prop overlay opened whole (it holds a stand of trees, not a
 * world's ground): the region files its manifest lists, each checked to hold
 * its tile and lattice as any region file, and every cell checked to be air
 * or a prop value. Null where the manifest lists none. A listed file that is
 * missing or unreadable is a damaged region (`damagedRegions`), never air.
 */
export async function openPropOverlay(worldDir: string, m: VoxelWorldManifest, gridId: number): Promise<RegionWorld | null> {
  const listed = listedPropRegions(m, gridId);
  if (listed === null) return null;
  const { world } = await RegionWorld.open(join(worldDir, propsFolder(gridId)), worldOptions(m, gridId), listed);
  checkPropOverlayStore(world.store, propsFolder(gridId));
  return world;
}

/**
 * Writes a lattice's prop overlay from a store's chunks into a folder that
 * holds none yet, refusing any cell that is not air or a prop value; the
 * names to list in the manifest's `props` (the world grid's, or the grid
 * entry's).
 */
export function writePropOverlay(worldDir: string, m: VoxelWorldManifest, gridId: number, store: PaletteStore): string[] {
  checkPropOverlayStore(store, propsFolder(gridId));
  return RegionWorld.create(join(worldDir, propsFolder(gridId)), worldOptions(m, gridId), store).listedRegions();
}

/**
 * Every chunk a world's prop overlays hold on disk, by lattice: what a rebuild of the overlays from the records
 * writes over, so a chunk the records no longer reach is emptied.
 */
export async function heldPropChunks(worldDir: string): Promise<Array<{ grid: number; cx: number; cy: number; cz: number }>> {
  const m = readVoxelWorldManifest(worldDir);
  const out: Array<{ grid: number; cx: number; cy: number; cz: number }> = [];
  for (const id of [WORLD_GRID_ID, ...m.grids.map((g) => g.id)]) {
    const o = await openPropOverlay(worldDir, m, id);
    if (o === null) continue;
    for (const k of o.store.chunkKeys()) out.push({ grid: id, ...chunkOfKey(o.store.grid, k) });
  }
  return out;
}
