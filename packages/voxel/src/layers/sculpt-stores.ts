/**
 * A sculpt layer's two stores: the cells it writes as something (its cells
 * store: any non-air value is a written cell) and the cells it writes as air
 * (its dug store: air or `LAYER_DUG_VALUE` only). A cell is written in
 * at most one of them. Both are plain region files of form-2 values, so the
 * store, the staged write, canonical bytes, range reads and undo images are
 * the region file's own.
 */
import { chunkOfKey, type ChunkCoord } from '../coords';
import { createDenseChunk } from '../dense-chunk';
import { recordValue } from '../record';
import type { VoxelStoreCandidate } from '../store';
import { checkDugValue } from './layer-format';

/** Throws unless every cell of a dug store is air or the dug value (`what` names where it was read). */
export function checkDugStore(store: VoxelStoreCandidate, what: string): void {
  const grid = store.grid;
  const cells = createDenseChunk(grid);
  const c: ChunkCoord = { cx: 0, cy: 0, cz: 0 };
  for (const key of store.chunkKeys()) {
    chunkOfKey(grid, key, c);
    if (!store.exportChunk(c.cx, c.cy, c.cz, cells)) continue;
    for (let i = 0; i < cells.material.length; i++) {
      if (cells.material[i] === 0) continue;
      checkDugValue(recordValue(cells.material[i]!, cells.role[i]!, cells.shape[i]!, cells.wetness[i]!), `${what}: chunk ${c.cx},${c.cy},${c.cz}`);
    }
  }
}

/**
 * Throws unless a sculpt layer's stores agree: the dug store holds only dug
 * cells, and no cell is written in both. `what` names the layer.
 */
export function checkSculptStores(cells: VoxelStoreCandidate, dug: VoxelStoreCandidate, what: string): void {
  if (cells.grid.edge !== dug.grid.edge) throw new RangeError(`${what}: its stores have different chunk edges`);
  checkDugStore(dug, `${what} dug store`);
  const grid = cells.grid;
  const a = createDenseChunk(grid);
  const b = createDenseChunk(grid);
  const c: ChunkCoord = { cx: 0, cy: 0, cz: 0 };
  const held = new Set<number>(cells.chunkKeys());
  for (const key of dug.chunkKeys()) {
    if (!held.has(key)) continue;
    chunkOfKey(grid, key, c);
    if (!cells.exportChunk(c.cx, c.cy, c.cz, a) || !dug.exportChunk(c.cx, c.cy, c.cz, b)) continue;
    for (let i = 0; i < a.material.length; i++) {
      if (a.material[i] !== 0 && b.material[i] !== 0) throw new RangeError(`${what}: chunk ${c.cx},${c.cy},${c.cz} cell ${i} is written in both its cells and its dug store`);
    }
  }
}
