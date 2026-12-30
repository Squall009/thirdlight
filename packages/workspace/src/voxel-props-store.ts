/**
 * The prop overlays as a voxel world's store holds them (the writer that
 * decides their cells is voxel-props.ts): a chunk's cells put into its
 * lattice's overlay only where they differ, the answer a write gives the
 * editor's feeds, and the files an export ships with each overlay laid into
 * its lattice's own region files.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { chunkKey, chunkOfKey, composePropCells, createDenseChunk, DERIVED_PART, exportOrAir, type CellBox, type ChunkCoord, type DenseChunk } from '@thirdlight/voxel';
import { sha256HexNative } from './digest';
import { addressName, addressOf, pickStore, RegionWorld } from './voxel-world-files';

/** One chunk of a lattice's overlay as the writer makes it (null cells: nothing stamped there). */
export interface PropChunkWrite {
  /** The lattice: 0 the world grid, else a structure grid's id. */
  readonly grid: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /** Made each time it is read, held by nobody: a forest placed in one step is tens of thousands of chunks. */
  readonly cells: DenseChunk | null;
}

/**
 * What a change of prop cells feeds where it is read composed: everything but the mesh (a prop cell is not drawn
 * near): collision, navigation and light by its cover, the shader data by its material (the coarser levels wear
 * it), and the liquid and gas parts where it takes a medium's cell.
 */
export const PROP_WRITE_PARTS = DERIVED_PART.collision | DERIVED_PART.nav | DERIVED_PART.light | DERIVED_PART.shader | DERIVED_PART.liquid | DERIVED_PART.gas;

const sameCells = (a: DenseChunk, b: DenseChunk): boolean => {
  for (let i = 0; i < a.material.length; i++) if (a.material[i] !== b.material[i] || a.role[i] !== b.role[i] || a.shape[i] !== b.shape[i] || a.wetness[i] !== b.wetness[i]) return false;
  return true;
};

const isAir = (c: DenseChunk): boolean => {
  for (let i = 0; i < c.material.length; i++) if (c.material[i] !== 0) return false;
  return true;
};

/**
 * Puts each write's cells into its lattice's overlay (`overlayOf`), loading
 * its file first, only where they differ from what it holds; returns the
 * chunks that changed, dirty for the next save. Throws when a chunk's file
 * is damaged (it is never written over as air).
 */
export async function applyPropWrites(overlayOf: (grid: number) => RegionWorld, writes: readonly PropChunkWrite[]): Promise<PropChunkWrite[]> {
  const changed: PropChunkWrite[] = [];
  const byGrid = new Map<number, PropChunkWrite[]>();
  for (const wr of writes) (byGrid.get(wr.grid) ?? byGrid.set(wr.grid, []).get(wr.grid)!).push(wr);
  for (const [grid, list] of [...byGrid].sort((a, b) => a[0] - b[0])) {
    const o = overlayOf(grid);
    await o.ensure(list);
    const now = createDenseChunk(o.opts.grid);
    for (const wr of list) {
      if (!o.loaded(o.gridId, wr.cx, wr.cy, wr.cz)) throw new Error(`prop overlay of grid ${grid}: chunk ${wr.cx},${wr.cy},${wr.cz} is damaged`);
      exportOrAir(o.store, wr.cx, wr.cy, wr.cz, now);
      const { cells } = wr;
      const next = cells === null || isAir(cells) ? null : cells;
      if (next === null ? isAir(now) : sameCells(now, next)) continue;
      if (next === null) o.store.dropChunk(wr.cx, wr.cy, wr.cz);
      else o.store.importChunk(wr.cx, wr.cy, wr.cz, next);
      o.markEdited([wr]);
      changed.push(wr);
    }
  }
  return changed;
}

/** The cells of a set of chunks (inclusive; NO cells for none). */
export function chunksBox(shift: number, chunks: readonly ChunkCoord[]): CellBox {
  const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (const c of chunks) {
    b.minX = Math.min(b.minX, c.cx << shift);
    b.minY = Math.min(b.minY, c.cy << shift);
    b.minZ = Math.min(b.minZ, c.cz << shift);
    b.maxX = Math.max(b.maxX, ((c.cx + 1) << shift) - 1);
    b.maxY = Math.max(b.maxY, ((c.cy + 1) << shift) - 1);
    b.maxZ = Math.max(b.maxZ, ((c.cz + 1) << shift) - 1);
  }
  return chunks.length === 0 ? { minX: 0, minY: 0, minZ: 0, maxX: -1, maxY: -1, maxZ: -1 } : b;
}

/**
 * A lattice's region files as an export ships them, with its prop overlay
 * laid in: a region the overlay holds nothing in ships as it is; one it
 * does is written again into `outDir` (emptied first) with every chunk of
 * the base's file composed with the overlay's (`composePropCells`), and a
 * region only the overlay holds is written there too. By file name: the
 * path, its digest and length.
 */
export async function flattenedFiles(base: RegionWorld, overlay: RegionWorld | undefined, outDir: string): Promise<Map<string, { path: string; digest: string; byteLength: number }>> {
  const out = new Map<string, { path: string; digest: string; byteLength: number }>();
  if (overlay === undefined) return out;
  await overlay.ensureAll();
  const grid = base.opts.grid;
  const o = base.opts;
  const regionOf = (c: ChunkCoord): string => addressName(addressOf(grid, o.layout, o.footprint, c));
  const byRegion = new Map<string, ChunkCoord[]>();
  for (const key of overlay.store.chunkKeys()) {
    const c = chunkOfKey(grid, key);
    (byRegion.get(regionOf(c)) ?? byRegion.set(regionOf(c), []).get(regionOf(c))!).push(c);
  }
  if (byRegion.size === 0) return out;
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const cells = createDenseChunk(grid);
  const prop = createDenseChunk(grid);
  for (const [name, overlaid] of [...byRegion].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    await base.ensure(overlaid);
    const store = pickStore(grid);
    const keys = new Set<number>();
    for (const key of base.store.chunkKeys()) if (regionOf(chunkOfKey(grid, key)) === name) keys.add(key);
    for (const c of overlaid) keys.add(chunkKey(grid, c.cx, c.cy, c.cz));
    for (const key of [...keys].sort((a, b) => a - b)) {
      const c = chunkOfKey(grid, key);
      exportOrAir(base.store, c.cx, c.cy, c.cz, cells);
      exportOrAir(overlay.store, c.cx, c.cy, c.cz, prop);
      composePropCells(cells, prop);
      if (!isAir(cells)) store.importChunk(c.cx, c.cy, c.cz, cells);
    }
    RegionWorld.create(outDir, o, store);
    const path = join(outDir, name);
    if (!existsSync(path)) continue;
    out.set(name, { path, digest: sha256HexNative(readFileSync(path)), byteLength: statSync(path).size });
  }
  base.trim();
  overlay.trim();
  return out;
}
