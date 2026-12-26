/**
 * A world's sea (`voxelWorld.sea`): the open water connected to the world's
 * edge below the sea's level. Its cells are never written: every reader of
 * chunks composes them from the world's sea mask (far-liquid.ts, a bit a
 * 2 m column) as the prop overlay is composed, so an ocean costs no region
 * files.
 *
 * **The mask** ({@link floodSeaMask}): the flood runs over the cells of the
 * sea's surface row (the row holding the level; the row under it when the
 * level lies on a cell boundary), a cell open where it holds air or a gas:
 * the sea is the open cells reached from the box's edge through open cells,
 * four ways, and a 2 m column is sea where any of its cells is. So a basin
 * below the level that ground surrounds at the surface stays dry (a polder,
 * a valley behind a ridge, behind a dike one cell thick), and a breach that
 * opens a way joins it.
 *
 * **The column rule** ({@link composeSeaCells}): in a sea column an open
 * cell below the level is the sea's liquid only where its 0.5 m cell column
 * is open from it up to the sea's surface row and, in a column with ground
 * in the surface row, its surface cell is joined to the sea inside its
 * chunk column (closeUnreached: a dike inside a column keeps its far side
 * dry): full, the surface row's cell filled to the level (in 15ths,
 * rounded; none when that rounds to 0). A gas is open space: the sea takes
 * its place (fog lying on a bay keeps no sea out). A cell holding anything
 * else (ground, a built cell, a liquid, a prop) is kept and closes its cell
 * column below it, so a cave sealed under the sea bed stays dry until a dig
 * opens it (the settle then fills it from the sea). A chunk below the
 * surface row's chunk therefore composes with the openness of the chunks
 * over it ({@link seaOpenThrough}), read from the top
 * down; {@link SeaChunkSource} reads them.
 *
 * Pure: no I/O.
 */
import { chunkGrid, VOXEL_SIZE_M, type ChunkCoord, type ChunkGrid } from './coords';
import type { DenseChunk } from './dense-chunk';
import { SEA_MASK_COLUMN_M, seaMaskAt, type SeaMask } from './far-liquid';
import { decodeInto, scratchOf } from './prop-source';
import { SHAPE_FULL, VOXEL_ROLE } from './record';
import { isGasRole } from './role-traits';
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

/** Cells along a column's side, as the bits of a column's cells hold them (bit `lz * 4 + lx`). */
const CELL_BITS_SIDE = 4;
/** Every cell of a column. */
const ALL_CELLS = 0xffff;
/** A column's cells on its sides: −x, +x, −z, +z. */
const SIDE_MIN_X = 0x1111;
const SIDE_MAX_X = 0x8888;
const SIDE_MIN_Z = 0x000f;
const SIDE_MAX_Z = 0xf000;

if (SEA_COLUMN_CELLS !== CELL_BITS_SIDE) throw new Error('a sea column\'s cells are 4 × 4 bits');

/** Whether the sea passes cell `i` of a chunk's cells: it holds air or a gas (a medium is open space; the sea takes its place, as the level fill does). */
const seaPasses = (cells: DenseChunk, i: number): boolean => cells.material[i] === 0 || isGasRole(cells.role[i]!);

/** A cell's bit in its column's cells. */
const cellBit = (x: number, z: number): number => 1 << (((z & 3) << 2) | (x & 3));

/** `reached` grown four ways through `open` (bits of one column's cells) until it stops. */
function growCells(reached: number, open: number): number {
  let r = reached & open;
  for (;;) {
    const n = (r | ((r << 1) & 0xeeee) | ((r >> 1) & 0x7777) | ((r << 4) & ALL_CELLS) | (r >> 4)) & open;
    if (n === r) return r;
    r = n;
  }
}

/**
 * Marks in `open` (a column's cells a 16-bit word, z-major over the box, a
 * bit set where the cell is open) the cells of chunk (cx, cy, cz)'s surface
 * row holding air, from its cells (null: the chunk is air). A chunk not
 * holding the row leaves `open` alone. Cells start closed: a caller marks
 * the chunks the world does not hold (air) open with {@link markSeaOpenAir}.
 */
export function markSeaOpen(open: Uint16Array, box: { x0: number; z0: number; width: number; depth: number }, grid: ChunkGrid, cx: number, cy: number, cz: number, cells: DenseChunk | null, level: number): void {
  const row = seaSurfaceRow(level);
  const e = grid.edge;
  const ly = row - cy * e;
  if (ly < 0 || ly >= e) return;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) {
    const i = (((lx << grid.shift) | lz) << grid.shift) | ly;
    if (cells !== null && !seaPasses(cells, i)) continue;
    const x = cx * e + lx;
    const z = cz * e + lz;
    const ci = seaColumnOf(x) - box.x0;
    const ck = seaColumnOf(z) - box.z0;
    if (ci >= 0 && ck >= 0 && ci < box.width && ck < box.depth) open[ck * box.width + ci]! |= cellBit(x, z);
  }
}

/** Marks open every cell of the box's columns that chunk column (cx, cz) covers (a chunk the world does not hold is air). */
export function markSeaOpenAir(open: Uint16Array, box: { x0: number; z0: number; width: number; depth: number }, grid: ChunkGrid, cx: number, cz: number): void {
  const e = grid.edge;
  for (let lx = 0; lx < e; lx += SEA_COLUMN_CELLS) for (let lz = 0; lz < e; lz += SEA_COLUMN_CELLS) {
    const i = seaColumnOf(cx * e + lx) - box.x0;
    const k = seaColumnOf(cz * e + lz) - box.z0;
    if (i >= 0 && k >= 0 && i < box.width && k < box.depth) open[k * box.width + i] = ALL_CELLS;
  }
}

/**
 * The open cells (`open`: each column's cells a 16-bit word, z-major over a `w` × `d` box) reached from the cells
 * `seed` hands `give` through open cells four ways: each column's reached cells. A column is looked at again only when
 * a neighbour hands it a cell it had not reached (at most once a cell).
 */
function floodCells(w: number, d: number, open: Uint16Array, seed: (give: (c: number, cells: number) => void) => void): Uint16Array {
  const n = w * d;
  const reached = new Uint16Array(n);
  const queued = new Uint8Array(n);
  // A ring: a column is in it at most once at a time.
  const queue = new Int32Array(Math.max(1, n));
  let head = 0;
  let size = 0;
  const give = (c: number, cells: number): void => {
    const add = cells & open[c]! & ~reached[c]!;
    if (add === 0) return;
    reached[c] = growCells(reached[c]! | add, open[c]!);
    if (queued[c] === 1) return;
    queued[c] = 1;
    queue[(head + size++) % n] = c;
  };
  seed(give);
  while (size > 0) {
    const c = queue[head]!;
    head = (head + 1) % n;
    size--;
    queued[c] = 0;
    const r = reached[c]!;
    const i = c % w;
    if (i > 0) give(c - 1, (r & SIDE_MIN_X) << 3);
    if (i < w - 1) give(c + 1, (r & SIDE_MAX_X) >> 3);
    if (c >= w) give(c - w, (r & SIDE_MIN_Z) << 12);
    if (c + w < n) give(c + w, (r & SIDE_MAX_Z) >> 12);
  }
  return reached;
}

/**
 * The sea mask of a box of columns: from `open` (each column's open cells in
 * the surface row, {@link markSeaOpen}), the open cells reached from the
 * box's edge through open cells four ways, a column sea where any of its
 * cells is; built at `revision`.
 */
export function floodSeaMask(box: { x0: number; z0: number; width: number; depth: number }, open: Uint16Array, revision: number): SeaMask {
  const { width: w, depth: d } = box;
  const n = w * d;
  if (open.length !== n) throw new RangeError(`a ${w} × ${d} flood reads ${n} columns, not ${open.length}`);
  const reached = floodCells(w, d, open, (give) => {
    for (let i = 0; i < w; i++) {
      give(i, SIDE_MIN_Z);
      give((d - 1) * w + i, SIDE_MAX_Z);
    }
    for (let k = 0; k < d; k++) {
      give(k * w, SIDE_MIN_X);
      give(k * w + w - 1, SIDE_MAX_X);
    }
  });
  const bits = new Uint8Array(Math.ceil(n / 8));
  for (let c = 0; c < n; c++) if (reached[c] !== 0) bits[c >> 3]! |= 1 << (c & 7);
  return { revision, x0: box.x0, z0: box.z0, width: w, depth: d, bits };
}

/**
 * Closes in `open` (a byte a cell column of chunk (cx, cy, cz)) the cell columns of its sea columns whose surface
 * cell the sea does not reach, where the chunk holds the surface row (null cells: air). The mask says which 2 m
 * columns are sea; a column with ground in the surface row (mixed) is read by its cells: the chunk's open surface
 * cells are flooded from its columns open throughout that are sea (every cell of one is sea), and a mixed sea column
 * keeps the cells that flood reaches, so a dike one cell thick keeps the far side of its column dry. A mixed sea
 * column the flood does not reach inside the chunk (the sea reaches it from the next chunk column only) keeps all
 * its open cells.
 */
function closeUnreached(cells: DenseChunk | null, grid: ChunkGrid, cx: number, cy: number, cz: number, level: number, mask: SeaMask, open: Uint8Array): void {
  if (cells === null) return;
  const e = grid.edge;
  const ly = seaSurfaceRow(level) - cy * e;
  if (ly < 0 || ly >= e) return;
  const n = e / SEA_COLUMN_CELLS;
  const x0 = seaColumnOf(cx * e);
  const z0 = seaColumnOf(cz * e);
  const cellsOpen = new Uint16Array(n * n);
  let mixed = false;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) {
    const i = (((lx << grid.shift) | lz) << grid.shift) | ly;
    if (seaPasses(cells, i)) cellsOpen[(lz >> 2) * n + (lx >> 2)]! |= cellBit(lx, lz);
  }
  for (let c = 0; c < n * n; c++) if (cellsOpen[c] !== ALL_CELLS && seaMaskAt(mask, x0 + (c % n), z0 + Math.floor(c / n))) mixed = true;
  if (!mixed) return;
  const reached = floodCells(n, n, cellsOpen, (give) => {
    for (let c = 0; c < n * n; c++) if (cellsOpen[c] === ALL_CELLS && seaMaskAt(mask, x0 + (c % n), z0 + Math.floor(c / n))) give(c, ALL_CELLS);
  });
  for (let c = 0; c < n * n; c++) {
    const bits = cellsOpen[c]!;
    if (bits === ALL_CELLS || reached[c] === 0 || reached[c] === bits || !seaMaskAt(mask, x0 + (c % n), z0 + Math.floor(c / n))) continue;
    const lx0 = (c % n) * SEA_COLUMN_CELLS;
    const lz0 = Math.floor(c / n) * SEA_COLUMN_CELLS;
    for (let a = 0; a < SEA_COLUMN_CELLS; a++) for (let b = 0; b < SEA_COLUMN_CELLS; b++) if ((reached[c]! & (1 << ((b << 2) | a))) === 0) open[(lx0 + a) * e + lz0 + b] = 0;
  }
}

/** Whether any column of chunk (cx, cz) is sea, and whether the chunk lies below the sea's top row anywhere. */
export function seaReaches(grid: ChunkGrid, cx: number, cy: number, cz: number, sea: SeaSpec, mask: SeaMask): boolean {
  const e = grid.edge;
  if (cy * e > seaSurfaceRow(sea.level)) return false;
  for (let lx = 0; lx < e; lx += SEA_COLUMN_CELLS) for (let lz = 0; lz < e; lz += SEA_COLUMN_CELLS) if (seaMaskAt(mask, seaColumnOf(cx * e + lx), seaColumnOf(cz * e + lz))) return true;
  return false;
}

/** The part of a mask over chunk column (cx, cz) (what a column's composition reads; a worker is sent no more). */
export function seaMaskOfChunkColumn(grid: ChunkGrid, mask: SeaMask, cx: number, cz: number): SeaMask {
  const n = grid.edge / SEA_COLUMN_CELLS;
  const x0 = seaColumnOf(cx * grid.edge);
  const z0 = seaColumnOf(cz * grid.edge);
  const bits = new Uint8Array(Math.ceil((n * n) / 8));
  for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) if (seaMaskAt(mask, x0 + i, z0 + k)) bits[(k * n + i) >> 3]! |= 1 << ((k * n + i) & 7);
  return { revision: mask.revision, x0, z0, width: n, depth: n, bits };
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
 * sea's surface row, its surface cell reached) from chunk (cx, cy, cz)'s top
 * to its bottom over its cells (null: air), as {@link composeSeaCells} does
 * without composing.
 */
export function seaOpenThrough(cells: DenseChunk | null, grid: ChunkGrid, cx: number, cy: number, cz: number, level: number, mask: SeaMask, open: Uint8Array): void {
  if (cells === null) return;
  closeUnreached(cells, grid, cx, cy, cz, level, mask, open);
  const e = grid.edge;
  const hi = Math.min(e - 1, seaSurfaceRow(level) - cy * e);
  if (hi < 0) return;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) {
    const c = lx * e + lz;
    if (open[c] === 0) continue;
    for (let ly = hi; ly >= 0; ly--) {
      if (!seaPasses(cells, (((lx << grid.shift) | lz) << grid.shift) | ly)) {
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
  closeUnreached(out, grid, cx, cy, cz, sea.level, mask, open);
  let changed = 0;
  for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) {
    const c = lx * e + lz;
    if (open[c] === 0) continue;
    const inSea = seaMaskAt(mask, seaColumnOf(cx * e + lx), seaColumnOf(cz * e + lz));
    for (let ly = hi; ly >= 0; ly--) {
      const i = (((lx << grid.shift) | lz) << grid.shift) | ly;
      if (!seaPasses(out, i)) {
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

/** The sea job's kind: a chunk column's composition run in a voxel worker (where the region frames are decoded). */
export const SEA_COMPOSE_JOB = 'sea-compose';

/**
 * One chunk column's composition: its reads from the sea's top chunk down
 * to its lowest asked chunk (rows descending, none skipped), and which of
 * them were asked for (`want`, indices into `reads`).
 */
export interface SeaColumnInput {
  readonly edge: ChunkGrid['edge'];
  readonly sea: SeaSpec;
  readonly mask: SeaMask;
  readonly reads: readonly RegionChunkRead[];
  readonly want: readonly number[];
}

/**
 * The asked chunks of a column with the sea composed (in `want`'s order):
 * raw codec bytes, air, or damaged (a damaged chunk over one leaves it
 * unread). The one composition: the calling thread runs it where it can
 * decode a frame, a voxel worker's {@link SEA_COMPOSE_JOB} where it cannot.
 */
export function composeSeaColumn(grid: ChunkGrid, input: SeaColumnInput, decompress: (b: Uint8Array) => Uint8Array): RegionChunkRead[] {
  const { sea, mask, reads } = input;
  const wanted = new Set(input.want);
  const byIndex = new Map<number, RegionChunkRead>();
  const open = seaOpenStart(grid);
  const s = scratchOf(grid);
  let failed: string | null = null;
  reads.forEach((r, i) => {
    const ask = wanted.has(i);
    if (r.kind === 'damaged') {
      if (ask) byIndex.set(i, r);
      failed ??= `the chunk over it at row ${r.cy}: ${r.reason}`;
      return;
    }
    const at = { cx: r.cx, cy: r.cy, cz: r.cz };
    try {
      if (failed !== null) throw new Error(failed);
      if (!ask) {
        decodeInto(s, regionChunkCodecBytes(grid, r, decompress), s.prop);
        seaOpenThrough(s.prop, grid, r.cx, r.cy, r.cz, sea.level, mask, open);
        return;
      }
      const bytes = seaComposedCodec(grid, r, sea, mask, open, decompress);
      byIndex.set(i, bytes === null ? { ...at, kind: 'air' } : { ...at, kind: 'stored', bytes, raw: true });
    } catch (e) {
      if (ask) byIndex.set(i, { ...at, kind: 'damaged', reason: `sea: ${e instanceof Error ? e.message : String(e)}` });
      failed ??= e instanceof Error ? e.message : String(e);
    }
  });
  return input.want.map((i) => byIndex.get(i)!);
}

/** The sea job's handler body (stream-handlers.ts registers it): a column composed with the worker's decoder. */
export function seaComposeJob(decompress: (b: Uint8Array) => Uint8Array, raw: unknown): { output: { reads: RegionChunkRead[] }; transfer: ArrayBuffer[] } {
  const input = raw as SeaColumnInput;
  const reads = composeSeaColumn(chunkGrid(input.edge), input, decompress);
  return { output: { reads }, transfer: reads.flatMap((r) => (r.kind === 'stored' ? [r.bytes.buffer as ArrayBuffer] : [])) };
}

/**
 * A lattice's chunks with the world's sea composed: a chunk the sea does not
 * reach is the inner source's read unchanged; one it reaches is decoded,
 * composed and answered as raw codec bytes, its cell columns' openness read
 * from the chunks over it up to the sea's top chunk (read from the inner
 * source with the batch, those not asked for as well). `sea()` is read at
 * each read (null: no sea, or no mask yet), so a rebuilt mask is seen at once.
 * Nothing is composed under the world's floor (a stacked world's lowest
 * stack), so a column with no ground under it ends there.
 * A thread that decodes frames composes in place (`decompress`); one that
 * cannot (an exported game's simulation thread) hands each column to a
 * voxel worker (`compose`, the {@link SEA_COMPOSE_JOB}).
 */
export class SeaChunkSource implements ChunkSource {
  readonly rowAxis: ChunkSource['rowAxis'];
  /** Chunks the sea was composed into. */
  composed = 0;

  constructor(private readonly o: { readonly grid: ChunkGrid; readonly inner: ChunkSource; sea(): { readonly spec: SeaSpec; readonly mask: SeaMask } | null; /** Told the chunks answered while {@link sea} is null. */ readonly dry?: (chunks: readonly ChunkCoord[]) => void; /** The world's floor (its lowest cell row, `WorldColumns.minY`): no sea under it (absent or null: none). */ readonly floor?: number | null } & ({ decompress(bytes: Uint8Array): Uint8Array } | { compose(input: SeaColumnInput): Promise<RegionChunkRead[]> })) {
    this.rowAxis = o.inner.rowAxis;
  }

  async read(chunks: readonly ChunkCoord[]): Promise<RegionChunkRead[]> {
    const reads = await this.o.inner.read(chunks);
    const sea = this.o.sea();
    if (sea === null) {
      this.o.dry?.(chunks);
      return reads;
    }
    const { grid, floor } = this.o;
    const top = seaTopChunk(grid, sea.spec.level);
    const key = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;
    const byKey = new Map<string, RegionChunkRead>();
    for (const r of reads) byKey.set(key(r.cx, r.cy, r.cz), r);
    // The reached chunks by column, and the chunks over them the batch did not ask for.
    const columns = new Map<string, number[]>();
    const extra: ChunkCoord[] = [];
    const asked = new Set<string>();
    reads.forEach((r, i) => {
      if (r.kind === 'damaged' || (floor != null && r.cy * grid.edge < floor) || !seaReaches(grid, r.cx, r.cy, r.cz, sea.spec, sea.mask)) return;
      const ck = `${r.cx},${r.cz}`;
      let list = columns.get(ck);
      if (list === undefined) columns.set(ck, (list = []));
      list.push(i);
      for (let y = r.cy + 1; y <= top; y++) {
        const k = key(r.cx, y, r.cz);
        if (byKey.has(k) || asked.has(k)) continue;
        asked.add(k);
        extra.push({ cx: r.cx, cy: y, cz: r.cz });
      }
    });
    if (columns.size === 0) return reads;
    if (extra.length > 0) for (const r of await this.o.inner.read(extra)) byKey.set(key(r.cx, r.cy, r.cz), r);
    const out = reads.slice();
    await Promise.all(
      [...columns.values()].map(async (list) => {
        list.sort((a, b) => reads[b]!.cy - reads[a]!.cy);
        const { cx, cz } = reads[list[0]!]!;
        const lowest = reads[list[list.length - 1]!]!.cy;
        const column: RegionChunkRead[] = [];
        for (let y = top; y >= lowest; y--) column.push(byKey.get(key(cx, y, cz))!);
        const input: SeaColumnInput = { edge: grid.edge, sea: sea.spec, mask: seaMaskOfChunkColumn(grid, sea.mask, cx, cz), reads: column, want: list.map((i) => top - reads[i]!.cy) };
        const done = 'decompress' in this.o ? composeSeaColumn(grid, input, this.o.decompress) : await this.o.compose(input);
        list.forEach((i, k) => (out[i] = done[k]!));
        this.composed += list.length;
      }),
    );
    return out;
  }

  memoryBytes(): number {
    return this.o.inner.memoryBytes();
  }

  invalidate(chunks: readonly ChunkCoord[]): void {
    this.o.inner.invalidate?.(chunks);
  }
}
