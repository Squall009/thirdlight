/**
 * A world's sea (`voxelWorld.sea`): the open water connected to the world's
 * edge below the sea's level. Its cells are never written: every reader of
 * chunks composes them from the world's sea mask (far-liquid.ts, a bit a
 * 2 m column) as the prop overlay is composed, so an ocean costs no region
 * files.
 *
 * **The mask** ({@link floodSeaMask}): a 2 m column is **open** where any
 * of its cell columns holds air in the sea's surface row (the row holding
 * the level; the row under it when the level lies on a cell boundary); the
 * sea is the open columns reached from the box's edge through open columns,
 * four ways. So a basin below the level that ground surrounds at the
 * surface stays dry (a polder, a valley behind a ridge), and a breach that
 * opens a way joins it.
 *
 * **The column rule** ({@link composeSeaCells}): in a sea column an air
 * cell below the level is the sea's liquid only where its 0.5 m cell column
 * is air from it up to the sea's surface row: full, the surface row's cell
 * filled to the level (in 15ths, rounded; none when that rounds to 0). A
 * cell holding anything (ground, a built cell, a gas, a liquid, a prop) is
 * kept and closes its cell column below it, so a cave sealed under the sea
 * bed stays dry until a dig opens it (the settle then fills it from the
 * sea). A chunk below the surface row's chunk therefore composes with the
 * openness of the chunks over it ({@link seaOpenThrough}), read from the top
 * down; {@link SeaChunkSource} reads them.
 *
 * Pure: no I/O.
 */
import { VOXEL_SIZE_M, type ChunkCoord, type ChunkGrid } from './coords';
import type { DenseChunk } from './dense-chunk';
import { SEA_MASK_COLUMN_M, seaMaskAt, type SeaMask } from './far-liquid';
import { decodeInto, scratchOf } from './prop-source';
import { SHAPE_FULL, VOXEL_ROLE } from './record';
import { regionChunkCodecBytes, type RegionChunkRead } from './region-file';
import type { ChunkSource } from './region-source';

/** A world's sea: its level (metres) and its liquid's voxel material id. */
export interface SeaSpec {
  readonly level: number;
  readonly material: number;
}

/** Cells along a sea mask column's side. */
export const SEA_COLUMN_CELLS = SEA_MASK_COLUMN_M / VOXEL_SIZE_M;

/** The sea's rows: rows under `full` are full; row `full` holds `fill` 15ths (0: none). */
export function seaRows(level: number): { full: number; fill: number } {
  const rows = level / VOXEL_SIZE_M;
  const full = Math.floor(rows);
  return { full, fill: Math.round((rows - full) * SHAPE_FULL) };
}

/** The row the flood reads a column's openness in: the highest row the sea holds a cell in. */
export function seaSurfaceRow(level: number): number {
  const { full, fill } = seaRows(level);
  return fill > 0 ? full : full - 1;
}

/** The mask column holding cell column x (or z). */
export function seaColumnOf(cell: number): number {
  return Math.floor(cell / SEA_COLUMN_CELLS);
}

/**
 * Marks in `open` (a bit a column of the box, z-major, 1 open) the columns
 * of chunk (cx, cy, cz) holding air in the surface row, from its cells
 * (null: the chunk is air). A chunk not holding the row leaves `open` alone.
 * Columns start closed: a caller marks the chunks the world does not hold
 * (air) open with {@link markSeaOpenAir}.
 */
export function markSeaOpen(open: Uint8Array, box: { x0: number; z0: number; width: number; depth: number }, grid: ChunkGrid, cx: number, cy: number, cz: number, cells: DenseChunk | null, level: number): void {
  const row = seaSurfaceRow(level);
  const e = grid.edge;
  const ly = row - cy * e;
  if (ly < 0 || ly >= e) return;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) {
    const i = (((lx << grid.shift) | lz) << grid.shift) | ly;
    if (cells !== null && cells.material[i] !== 0) continue;
    const c = (seaColumnOf(cz * e + lz) - box.z0) * box.width + (seaColumnOf(cx * e + lx) - box.x0);
    if (c >= 0 && c < open.length) open[c] = 1;
  }
}

/** Marks open every column of the box that chunk column (cx, cz) covers (a chunk the world does not hold is air). */
export function markSeaOpenAir(open: Uint8Array, box: { x0: number; z0: number; width: number; depth: number }, grid: ChunkGrid, cx: number, cz: number): void {
  const e = grid.edge;
  for (let lx = 0; lx < e; lx += SEA_COLUMN_CELLS) for (let lz = 0; lz < e; lz += SEA_COLUMN_CELLS) {
    const i = seaColumnOf(cx * e + lx) - box.x0;
    const k = seaColumnOf(cz * e + lz) - box.z0;
    if (i >= 0 && k >= 0 && i < box.width && k < box.depth) open[k * box.width + i] = 1;
  }
}

/**
 * The sea mask of a box of columns: the open columns (`open`, a byte a
 * column, z-major, non-zero open) reached from the box's edge through open
 * columns four ways, built at `revision`.
 */
export function floodSeaMask(box: { x0: number; z0: number; width: number; depth: number }, open: Uint8Array, revision: number): SeaMask {
  const { width: w, depth: d } = box;
  if (open.length !== w * d) throw new RangeError(`a ${w} × ${d} flood reads ${w * d} columns, not ${open.length}`);
  const sea = new Uint8Array(w * d);
  const queue = new Int32Array(w * d);
  let head = 0;
  let tail = 0;
  const seed = (c: number): void => {
    if (open[c] !== 0 && sea[c] === 0) {
      sea[c] = 1;
      queue[tail++] = c;
    }
  };
  for (let i = 0; i < w; i++) {
    seed(i);
    seed((d - 1) * w + i);
  }
  for (let k = 0; k < d; k++) {
    seed(k * w);
    seed(k * w + w - 1);
  }
  while (head < tail) {
    const c = queue[head++]!;
    const i = c % w;
    if (i > 0) seed(c - 1);
    if (i < w - 1) seed(c + 1);
    if (c >= w) seed(c - w);
    if (c + w < w * d) seed(c + w);
  }
  const bits = new Uint8Array(Math.ceil((w * d) / 8));
  for (let c = 0; c < w * d; c++) if (sea[c] === 1) bits[c >> 3]! |= 1 << (c & 7);
  return { revision, x0: box.x0, z0: box.z0, width: w, depth: d, bits };
}

/** Whether any column of chunk (cx, cz) is sea, and whether the chunk lies below the sea's top row anywhere. */
export function seaReaches(grid: ChunkGrid, cx: number, cy: number, cz: number, sea: SeaSpec, mask: SeaMask): boolean {
  const e = grid.edge;
  if (cy * e > seaSurfaceRow(sea.level)) return false;
  for (let lx = 0; lx < e; lx += SEA_COLUMN_CELLS) for (let lz = 0; lz < e; lz += SEA_COLUMN_CELLS) if (seaMaskAt(mask, seaColumnOf(cx * e + lx), seaColumnOf(cz * e + lz))) return true;
  return false;
}

/** The highest chunk row (cy) the sea holds a cell in. */
export function seaTopChunk(grid: ChunkGrid, level: number): number {
  return Math.floor(seaSurfaceRow(level) / grid.edge);
}

/** A cell column openness for the top of {@link seaTopChunk}: a byte a cell column (lx * edge + lz), every one open. */
export function seaOpenStart(grid: ChunkGrid): Uint8Array {
  return new Uint8Array(grid.edge * grid.edge).fill(1);
}

/**
 * Carries `open` (a byte a cell column, 1: air from the chunk's top up to the
 * sea's surface row) from chunk row cy's top to its bottom over its cells
 * (null: air), as {@link composeSeaCells} does without composing.
 */
export function seaOpenThrough(cells: DenseChunk | null, grid: ChunkGrid, cy: number, level: number, open: Uint8Array): void {
  if (cells === null) return;
  const e = grid.edge;
  const hi = Math.min(e - 1, seaSurfaceRow(level) - cy * e);
  if (hi < 0) return;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) {
    const c = lx * e + lz;
    if (open[c] === 0) continue;
    for (let ly = hi; ly >= 0; ly--) {
      if (cells.material[(((lx << grid.shift) | lz) << grid.shift) | ly] !== 0) {
        open[c] = 0;
        break;
      }
    }
  }
}

/**
 * Lays the sea's cells into chunk (cx, cy, cz)'s cells `out` in place (the
 * column rule above); returns how many cells changed. `open` is the cell
 * columns' openness at the chunk's top ({@link seaOpenStart} for the top
 * chunk, else what the chunk over it left), carried to its bottom.
 */
export function composeSeaCells(out: DenseChunk, grid: ChunkGrid, cx: number, cy: number, cz: number, sea: SeaSpec, mask: SeaMask, open: Uint8Array): number {
  const e = grid.edge;
  const { full, fill } = seaRows(sea.level);
  const hi = Math.min(e - 1, seaSurfaceRow(sea.level) - cy * e);
  if (hi < 0) return 0;
  let changed = 0;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) {
    const c = lx * e + lz;
    if (open[c] === 0) continue;
    const inSea = seaMaskAt(mask, seaColumnOf(cx * e + lx), seaColumnOf(cz * e + lz));
    for (let ly = hi; ly >= 0; ly--) {
      const i = (((lx << grid.shift) | lz) << grid.shift) | ly;
      if (out.material[i] !== 0) {
        open[c] = 0;
        break;
      }
      if (!inSea) continue;
      out.material[i] = sea.material;
      out.role[i] = VOXEL_ROLE.liquid;
      out.shape[i] = cy * e + ly === full ? fill : SHAPE_FULL;
      out.wetness[i] = 0;
      changed++;
    }
  }
  return changed;
}

/** A chunk's codec bytes (null: air) with the sea composed, from its read (stored or air) and `open` at its top (carried to its bottom). */
export function seaComposedCodec(grid: ChunkGrid, read: RegionChunkRead, sea: SeaSpec, mask: SeaMask, open: Uint8Array, decompress: (b: Uint8Array) => Uint8Array): Uint8Array | null {
  const s = scratchOf(grid);
  decodeInto(s, regionChunkCodecBytes(grid, read, decompress), s.base);
  composeSeaCells(s.base, grid, read.cx, read.cy, read.cz, sea, mask, open);
  s.store.importChunk(0, 0, 0, s.base);
  const bytes = s.store.encodeChunk(0, 0, 0);
  s.store.dropChunk(0, 0, 0);
  return bytes;
}

/**
 * A lattice's chunks with the world's sea composed: a chunk the sea does not
 * reach is the inner source's read unchanged; one it reaches is decoded,
 * composed and answered as raw codec bytes, its cell columns' openness read
 * from the chunks over it up to the sea's top chunk (read from the inner
 * source with the batch, those not asked for as well). `sea()` is read at
 * each read (null: no sea, or no mask yet), so a rebuilt mask is seen at once.
 */
export class SeaChunkSource implements ChunkSource {
  readonly rowAxis: ChunkSource['rowAxis'];
  /** Chunks the sea was composed into. */
  composed = 0;

  constructor(private readonly o: { readonly grid: ChunkGrid; readonly inner: ChunkSource; sea(): { readonly spec: SeaSpec; readonly mask: SeaMask } | null; decompress(bytes: Uint8Array): Uint8Array }) {
    this.rowAxis = o.inner.rowAxis;
  }

  async read(chunks: readonly ChunkCoord[]): Promise<RegionChunkRead[]> {
    const reads = await this.o.inner.read(chunks);
    const sea = this.o.sea();
    if (sea === null) return reads;
    const { grid } = this.o;
    const top = seaTopChunk(grid, sea.spec.level);
    const key = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;
    const byKey = new Map<string, RegionChunkRead>();
    for (const r of reads) byKey.set(key(r.cx, r.cy, r.cz), r);
    // The reached chunks by column, and the chunks over them the batch did not ask for.
    const columns = new Map<string, number[]>();
    const extra: ChunkCoord[] = [];
    reads.forEach((r, i) => {
      if (r.kind === 'damaged' || !seaReaches(grid, r.cx, r.cy, r.cz, sea.spec, sea.mask)) return;
      const ck = `${r.cx},${r.cz}`;
      let list = columns.get(ck);
      if (list === undefined) columns.set(ck, (list = []));
      list.push(i);
      for (let y = r.cy + 1; y <= top; y++) {
        const k = key(r.cx, y, r.cz);
        if (byKey.has(k) || extra.some((c) => c.cx === r.cx && c.cy === y && c.cz === r.cz)) continue;
        extra.push({ cx: r.cx, cy: y, cz: r.cz });
      }
    });
    if (columns.size === 0) return reads;
    if (extra.length > 0) for (const r of await this.o.inner.read(extra)) byKey.set(key(r.cx, r.cy, r.cz), r);
    const out = reads.slice();
    const s = scratchOf(grid);
    for (const list of columns.values()) {
      list.sort((a, b) => reads[b]!.cy - reads[a]!.cy);
      const { cx, cz } = reads[list[0]!]!;
      const open = seaOpenStart(grid);
      let y = top;
      let failed: string | null = null;
      for (const i of list) {
        const r = reads[i]!;
        try {
          if (failed !== null) throw new Error(failed);
          for (; y > r.cy; y--) {
            const over = byKey.get(key(cx, y, cz))!;
            if (over.kind === 'damaged') throw new Error((failed = `the chunk over it at row ${y}: ${over.reason}`));
            decodeInto(s, regionChunkCodecBytes(grid, over, this.o.decompress), s.prop);
            seaOpenThrough(s.prop, grid, y, sea.spec.level, open);
          }
          y = r.cy - 1;
          const bytes = seaComposedCodec(grid, r, sea.spec, sea.mask, open, this.o.decompress);
          this.composed++;
          out[i] = bytes === null ? { cx: r.cx, cy: r.cy, cz: r.cz, kind: 'air' } : { cx: r.cx, cy: r.cy, cz: r.cz, kind: 'stored', bytes, raw: true };
        } catch (e) {
          out[i] = { cx: r.cx, cy: r.cy, cz: r.cz, kind: 'damaged', reason: `sea: ${e instanceof Error ? e.message : String(e)}` };
        }
      }
    }
    return out;
  }

  memoryBytes(): number {
    return this.o.inner.memoryBytes();
  }

  invalidate(chunks: readonly ChunkCoord[]): void {
    this.o.inner.invalidate?.(chunks);
  }
}
