/**
 * The bulk `columns` read of `queryVoxels`: a whole box of columns, each
 * column's top as the `[x, z]` point read answers it, packed as little-endian
 * arrays.
 *
 * Walked a region tile at a time (the tile's reads let go before the next),
 * then a chunk column at a time: a chunk column's cells are read as one box,
 * its chunks taken whole (absent ones skipped, uniform ones filled without a
 * decode, stored ones decoded once), and its columns answered by the surface
 * fields' block form (surface-fields.ts: the same arithmetic the per-point
 * form of a point read runs). A chunk column the box cannot answer alike (a
 * structure over it, a chunk that cannot be read, too few columns asked in
 * it) takes the point read, column by column. Slope is never answered here:
 * the box holds no neighbours.
 */
import { SURFACE_NO_ROW, surfaceFieldsOf, surfacePointOut, surfaceTable, surfaceTop, valueMaterial, valueRole, valueShape, VOXEL_SIZE_M, type SurfaceCells } from '@thirdlight/voxel';

/** A `columns` answer's none values: a cell row where a column has no top, a height or water where it has none. */
export const COLUMN_NO_CELL = -32768;

/** Fewer columns asked in a chunk column than this take the point read (a box of the whole chunk column costs more). */
export const COLUMN_BLOCK_MIN = 16;

/** A grid of columns asked (`heights`, or a bulk `columns` read): its first column, step and size. */
export interface ColumnGrid {
  readonly min: readonly [number, number];
  readonly step: number;
  readonly nx: number;
  readonly nz: number;
}

/** What a bulk read did, summed over reads: how its columns were answered and what it read for them. */
export interface ColumnCounts {
  /** Columns answered by the point read. */
  pointColumns: number;
  /** Columns answered from a chunk column's box. */
  blockColumns: number;
  /** Chunk columns a box was asked of. */
  chunkColumns: number;
  /** Cells the boxes held (a chunk column's whole box, every column of it). */
  blockCells: number;
  /** Stored chunks decoded (the cells' and the overlay's). */
  storedChunks: number;
  /** The most stored chunks one chunk column decoded. */
  storedMax: number;
}

/** A new set of counts at zero. */
export function columnCounts(): ColumnCounts {
  return { pointColumns: 0, blockColumns: 0, chunkColumns: 0, blockCells: 0, storedChunks: 0, storedMax: 0 };
}

/** The reads a bulk read takes of a world (`WorldRead`). */
export interface ColumnReader {
  /** Set when a read met a cell it cannot know; the bulk read clears it before each column. */
  damaged: boolean;
  readonly counts: ColumnCounts;
  /** The world grid's region tile side in cells. */
  tileCells(): number;
  /** The world grid's chunk edge in cells. */
  chunkEdge(): number;
  topY(x: number, z: number): number | null;
  cell(x: number, y: number, z: number): { readonly cell: readonly [number, number, number]; readonly material: number; readonly role: number; readonly shape: number } | null;
  surface(x: number, y: number, z: number, distances: false): { readonly height: number; readonly water: { readonly top: number } | null } | null | 'unknown';
  /** A chunk column's cells as one box, or null where it takes the point read. */
  columnBlock(cx: number, cz: number): SurfaceCells | null;
  releaseTile(): void;
}

const M = VOXEL_SIZE_M;
const cellOf = (v: number): number => Math.floor(v / M);

/**
 * The runs of a grid's axis (`count` columns from `min`, `step` apart, from index `from` to `to`) by the span of
 * `side` cells they stand in: flat [span, first, last] triples (a handful an axis, never one a column).
 */
function runs(min: number, step: number, from: number, to: number, side: number): number[] {
  const out: number[] = [];
  for (let i = from; i <= to; i++) {
    const t = Math.floor(cellOf(min + i * step) / side);
    if (out.length > 0 && out[out.length - 3] === t) out[out.length - 1] = i;
    else out.push(t, i, i);
  }
  return out;
}

/** The packed arrays of a bulk read. */
class ColumnArrays {
  readonly height: Float32Array;
  readonly cell: Int16Array;
  readonly material: Uint16Array;
  readonly role: Uint8Array;
  readonly shape: Uint8Array;
  readonly over: Uint8Array;
  readonly water: Float32Array;
  damaged = 0;

  constructor(n: number) {
    this.height = new Float32Array(n).fill(NaN);
    this.cell = new Int16Array(n).fill(COLUMN_NO_CELL);
    this.material = new Uint16Array(n);
    this.role = new Uint8Array(n);
    this.shape = new Uint8Array(n);
    this.over = new Uint8Array(n);
    this.water = new Float32Array(n).fill(NaN);
  }

  /** Column `k` (at x, z metres) by the point read: its top, that cell, the cell over it, the surface. */
  point(read: ColumnReader, k: number, x: number, z: number): void {
    read.damaged = false;
    const top = read.topY(x, z);
    const c = top === null ? null : read.cell(x, top, z);
    const s = top === null ? null : read.surface(x, top, z, false);
    const above = top === null ? null : read.cell(x, top + M, z);
    if (read.damaged) {
      this.damaged++;
      return;
    }
    if (c !== null) {
      this.cell[k] = c.cell[1];
      this.material[k] = c.material;
      this.role[k] = c.role;
      this.shape[k] = c.shape;
    }
    if (above !== null) this.over[k] = above.role;
    if (s !== null && s !== 'unknown') {
      this.height[k] = s.height;
      if (s.water !== null) this.water[k] = s.water.top;
    }
  }
}

/**
 * A bulk `columns` read: every column's top as the `[x, z]` point read answers it (its top cell, that cell's
 * material, role and shape, the role of the cell over it, the surface's height and the water's top over it), z then x,
 * each array little-endian in base64; none values where a column has no top. A column whose own cells cannot be read
 * holds none values and is counted.
 */
export function readColumns(read: ColumnReader, g: ColumnGrid): Record<string, unknown> {
  const a = new ColumnArrays(g.nx * g.nz);
  const out = surfacePointOut();
  const tile = read.tileCells();
  const edge = read.chunkEdge();
  const xs = runs(g.min[0], g.step, 0, g.nx - 1, tile);
  const zs = runs(g.min[1], g.step, 0, g.nz - 1, tile);
  for (let ta = 0; ta < zs.length; ta += 3)
    for (let tb = 0; tb < xs.length; tb += 3) {
      const cz = runs(g.min[1], g.step, zs[ta + 1]!, zs[ta + 2]!, edge);
      const cx = runs(g.min[0], g.step, xs[tb + 1]!, xs[tb + 2]!, edge);
      for (let ca = 0; ca < cz.length; ca += 3)
        for (let cb = 0; cb < cx.length; cb += 3) {
          const z0 = cz[ca + 1]!;
          const z1 = cz[ca + 2]!;
          const x0 = cx[cb + 1]!;
          const x1 = cx[cb + 2]!;
          const count = (z1 - z0 + 1) * (x1 - x0 + 1);
          const block = count < COLUMN_BLOCK_MIN ? null : read.columnBlock(cx[cb]!, cz[ca]!);
          if (block === null) {
            read.counts.pointColumns += count;
            for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) a.point(read, iz * g.nx + ix, g.min[0] + ix * g.step, g.min[1] + iz * g.step);
            continue;
          }
          read.counts.blockColumns += count;
          const t = surfaceTable(block);
          const { sy, values } = block;
          for (let iz = z0; iz <= z1; iz++)
            for (let ix = x0; ix <= x1; ix++) {
              const lx = cellOf(g.min[0] + ix * g.step) - block.ox;
              const lz = cellOf(g.min[1] + iz * g.step) - block.oz;
              const row = surfaceTop(t, lx, lz);
              if (row === SURFACE_NO_ROW) continue;
              const k = iz * g.nx + ix;
              const at = (lx * block.sz + lz) * sy + row;
              const v = values[at]!;
              a.cell[k] = block.oy + row;
              a.material[k] = valueMaterial(v);
              a.role[k] = valueRole(v);
              a.shape[k] = valueShape(v);
              a.over[k] = row + 1 < sy ? valueRole(values[at + 1]!) : 0;
              surfaceFieldsOf(t, lx, lz, row, false, out);
              a.height[k] = out.height;
              if (out.waterMaterial !== 0) a.water[k] = out.waterTop;
            }
        }
      read.releaseTile();
    }
  return { min: g.min, step: g.step, nx: g.nx, nz: g.nz, order: 'z-then-x', height: littleEndian(a.height), cell: littleEndian(a.cell), material: littleEndian(a.material), role: littleEndian(a.role), shape: littleEndian(a.shape), over: littleEndian(a.over), water: littleEndian(a.water), damaged: a.damaged };
}

/** An array's values as little-endian bytes in base64, whatever the host's order. */
function littleEndian(a: Float32Array | Int16Array | Uint16Array | Uint8Array): string {
  const out = new Uint8Array(a.byteLength);
  const v = new DataView(out.buffer);
  if (a instanceof Float32Array) for (let i = 0; i < a.length; i++) v.setFloat32(i * 4, a[i]!, true);
  else if (a instanceof Int16Array) for (let i = 0; i < a.length; i++) v.setInt16(i * 2, a[i]!, true);
  else if (a instanceof Uint16Array) for (let i = 0; i < a.length; i++) v.setUint16(i * 2, a[i]!, true);
  else out.set(a);
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString('base64');
}
