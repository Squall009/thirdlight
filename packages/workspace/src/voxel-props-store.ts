/**
 * The prop overlays as a voxel world's store holds them (the writer that
 * decides their cells is voxel-props.ts): a chunk's cells put into its
 * lattice's overlay only where they differ, the answer a write gives the
 * editor's feeds, and the files an export ships with each overlay laid into
 * its lattice's own region files.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/** What a flattened file was made from (the hash of each lattice's own file, null: it has none) and what came of it (null: nothing but air). */
interface FlatEntry {
  readonly base: string | null;
  readonly overlay: string;
  readonly made: { readonly digest: string; readonly byteLength: number } | null;
}
const FLAT_INDEX = 'flat.json';
/** To be raised when the same two files would be laid into each other in another way. */
const FLAT_VERSION = 1;

const hasDirty = (w: RegionWorld): boolean => {
  for (const _d of w.tracker.dirty()) return true;
  return false;
};

function readFlatIndex(dir: string): Map<string, FlatEntry> {
  try {
    const doc = JSON.parse(readFileSync(join(dir, FLAT_INDEX), 'utf8')) as { v?: unknown; files?: Record<string, FlatEntry> };
    return new Map(doc.v === FLAT_VERSION ? Object.entries(doc.files ?? {}) : []);
  } catch {
    return new Map();
  }
}

/**
 * A lattice's region files as an export ships them, with its prop overlay
 * laid in: a region the overlay holds nothing in ships as it is; one it
 * does is written again into `outDir` with every chunk of
 * the base's file composed with the overlay's (`composePropCells`), and a
 * region only the overlay holds is written there too. By file name: the
 * path, its digest and length.
 *
 * What was made of the same two files before is taken as it is: laying a
 * city's props in takes minutes, and an edit changes a few of its files.
 */
export async function flattenedFiles(base: RegionWorld, overlay: RegionWorld | undefined, outDir: string): Promise<Map<string, { path: string; digest: string; byteLength: number }>> {
  const out = new Map<string, { path: string; digest: string; byteLength: number }>();
  const listed = overlay?.listedRegions() ?? [];
  if (overlay === undefined || listed.length === 0) return out;
  // Cells that are not in a file yet are in no hash either.
  const saved = !hasDirty(base) && !hasDirty(overlay);
  const before = saved ? readFlatIndex(outDir) : new Map<string, FlatEntry>();
  const index: Record<string, FlatEntry> = {};
  const sizeOf = (name: string): number => statSync(join(outDir, name), { throwIfNoEntry: false })?.size ?? -1;
  const toMake: string[] = [];
  for (const name of listed) {
    const from = { base: base.files.get(name)?.hash ?? null, overlay: overlay.files.get(name)?.hash ?? '' };
    const had = before.get(name);
    const same = from.overlay !== '' && had?.base === from.base && had.overlay === from.overlay && (had.made === null || sizeOf(name) === had.made.byteLength);
    if (same) index[name] = had;
    else toMake.push(name);
  }
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(outDir)) if (index[name]?.made == null) rmSync(join(outDir, name), { recursive: true, force: true });
  if (toMake.length > 0) await flatten(base, overlay, outDir, toMake, index);
  if (saved) writeFileSync(join(outDir, FLAT_INDEX), JSON.stringify({ v: FLAT_VERSION, files: index }));
  for (const name of listed) {
    const made = index[name]?.made;
    if (made != null) out.set(name, { path: join(outDir, name), digest: made.digest, byteLength: made.byteLength });
  }
  return out;
}

/** Writes the named region files of `base` into `outDir` with the overlay's cells laid in, and what came of each into `index`. */
async function flatten(base: RegionWorld, overlay: RegionWorld, outDir: string, names: readonly string[], index: Record<string, FlatEntry>): Promise<void> {
  const grid = base.opts.grid;
  const cells = createDenseChunk(grid);
  const prop = createDenseChunk(grid);
  for (const name of names) {
    // What else the process does goes on between two files. It may drop what this one needs, so that is made sure of
    // here, and nothing waits again until the file is written.
    await new Promise<void>((ok) => setImmediate(ok));
    await base.ensureAll([name]);
    await overlay.ensureAll([name]);
    const from = { base: base.files.get(name)?.hash ?? null, overlay: overlay.files.get(name)?.hash ?? '' };
    const store = pickStore(grid);
    const keys = new Set([...(base.files.get(name)?.entries.keys() ?? []), ...(overlay.files.get(name)?.entries.keys() ?? [])]);
    for (const key of [...keys].sort((a, b) => a - b)) {
      const c = chunkOfKey(grid, key);
      exportOrAir(base.store, c.cx, c.cy, c.cz, cells);
      exportOrAir(overlay.store, c.cx, c.cy, c.cz, prop);
      composePropCells(cells, prop);
      if (!isAir(cells)) store.importChunk(c.cx, c.cy, c.cz, cells);
    }
    RegionWorld.create(outDir, base.opts, store);
    const path = join(outDir, name);
    index[name] = { ...from, made: existsSync(path) ? { digest: sha256HexNative(readFileSync(path)), byteLength: statSync(path).size } : null };
  }
  base.trim();
  overlay.trim();
}
