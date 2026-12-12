/**
 * A fill's column mask (edit command version 9): which columns of the fill's
 * box it writes, from the box's bottom row to its top (a 1-bit raster
 * between two heights). Two forms, both plain JSON:
 *
 * - `runs`: run lengths over the box's columns, row by row (x fastest, then
 *   along +z), the first run unset, then set, then unset and so on; they add
 *   up to the box's columns exactly. A leading unset run may be 0, every
 *   other run is at least 1, so one raster has one payload.
 * - `polygon`: x z pairs in metres of the command's grid, at least three
 *   corners; a column is written where its centre lies inside (even-odd: a
 *   ray from it crosses the outline an odd number of times).
 *
 * A mask held in an image is read by the backend into `runs` before the
 * stroke runs (`image`, refused here: the voxel package reads no files).
 *
 * The rows read back as intervals of set columns, so a mask over a large box
 * costs its runs or its polygon's crossings, never a cell or byte a column.
 * Only +, −, ×, ÷ and comparisons: the same columns in any JavaScript engine.
 */
import { VOXEL_SIZE_M } from './coords';

/** A fill's mask: run lengths over its box's columns, or a polygon in metres. */
export type FillMask = { readonly runs: readonly number[] } | { readonly polygon: readonly number[] };

/** A mask the command format refuses: `path` names the field below the mask, `message` why. */
export class FillMaskError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

/** The columns of a box's x and z extents (both corners inclusive). */
export function maskColumns(min: readonly number[], max: readonly number[]): { readonly width: number; readonly depth: number } {
  return { width: max[0]! - min[0]! + 1, depth: max[2]! - min[2]! + 1 };
}

/** A mask rebuilt field by field for a box of `width` × `depth` columns, or {@link FillMaskError}. */
export function canonicalFillMask(v: unknown, width: number, depth: number): FillMask {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new FillMaskError('', 'expected {runs} or {polygon}');
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 1) throw new FillMaskError('', 'a mask is one of {runs} or {polygon}');
  if (keys[0] === 'image') throw new FillMaskError('/image', 'an image mask is read by the backend (editVoxels): it reaches a stroke as its runs');
  if (keys[0] === 'runs') return { runs: canonicalRuns(o.runs, width * depth) };
  if (keys[0] === 'polygon') return { polygon: canonicalPolygon(o.polygon) };
  throw new FillMaskError(`/${keys[0]}`, 'unknown field');
}

function canonicalRuns(v: unknown, columns: number): number[] {
  if (!Array.isArray(v) || v.length === 0) throw new FillMaskError('/runs', 'expected run lengths, at least one');
  let sum = 0;
  const out: number[] = [];
  for (let i = 0; i < v.length; i++) {
    const n = v[i];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < (i === 0 ? 0 : 1)) throw new FillMaskError(`/runs/${i}`, i === 0 ? 'expected a whole number ≥ 0 (the first, unset run)' : 'expected a whole number ≥ 1');
    sum += n;
    out.push(n);
  }
  if (sum !== columns) throw new FillMaskError('/runs', `the runs add up to ${sum} columns; the box has ${columns}`);
  return out;
}

function canonicalPolygon(v: unknown): number[] {
  if (!Array.isArray(v) || v.length < 6 || v.length % 2 !== 0) throw new FillMaskError('/polygon', 'expected x z pairs in metres, at least three corners');
  return v.map((n, i) => {
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new FillMaskError(`/polygon/${i}`, 'expected a finite number');
    // −0 and 0 must not give two payloads for one stroke.
    return n === 0 ? 0 : n;
  });
}

/**
 * The set columns of each row of a box (index: z less the box's min z), as
 * intervals of x offsets from the box's min x, start inclusive, end
 * exclusive, ascending; an empty list where the row writes nothing.
 */
export function maskRows(mask: FillMask, min: readonly number[], max: readonly number[]): number[][] {
  const { width, depth } = maskColumns(min, max);
  const rows: number[][] = Array.from({ length: depth }, () => []);
  if ('runs' in mask) {
    let at = 0;
    for (let i = 0; i < mask.runs.length; i++) {
      const n = mask.runs[i]!;
      if (i % 2 === 1) {
        // A set run may span rows: cut it at each row's end.
        let start = at;
        const end = at + n;
        while (start < end) {
          const row = Math.floor(start / width);
          const rowEnd = Math.min(end, (row + 1) * width);
          rows[row]!.push(start - row * width, rowEnd - row * width);
          start = rowEnd;
        }
      }
      at += n;
    }
    return rows;
  }
  const p = mask.polygon;
  const corners = p.length / 2;
  const crossings: number[] = [];
  for (let r = 0; r < depth; r++) {
    const zc = (min[2]! + r + 0.5) * VOXEL_SIZE_M;
    crossings.length = 0;
    for (let i = 0; i < corners; i++) {
      const j = (i + 1) % corners;
      const x1 = p[2 * i]!;
      const z1 = p[2 * i + 1]!;
      const x2 = p[2 * j]!;
      const z2 = p[2 * j + 1]!;
      if (z1 > zc !== z2 > zc) crossings.push(x1 + ((zc - z1) * (x2 - x1)) / (z2 - z1));
    }
    if (crossings.length === 0) continue;
    crossings.sort((a, b) => a - b);
    // A column is inside where the crossings past its centre are odd: between crossing 2k and 2k + 1.
    const row = rows[r]!;
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      // The first and last column whose centre (x + ½)·m lies in [a, b).
      const a = crossings[k]!;
      const b = crossings[k + 1]!;
      const first = Math.max(0, Math.ceil(a / VOXEL_SIZE_M - 0.5) - min[0]!);
      const end = Math.min(width, Math.ceil(b / VOXEL_SIZE_M - 0.5) - min[0]!);
      if (end > first) row.push(first, end);
    }
  }
  return rows;
}

/** Whether column `dx` (an offset from the box's min x) is set in a row's intervals. */
export function rowHolds(row: readonly number[], dx: number): boolean {
  // Few intervals a row in practice; a binary search keeps a long row of them cheap.
  let lo = 0;
  let hi = row.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (row[2 * mid + 1]! <= dx) lo = mid + 1;
    else hi = mid;
  }
  return lo < row.length / 2 && row[2 * lo]! <= dx;
}

/** The set columns of a mask over a box (what a fill with it writes a row of). */
export function maskCount(mask: FillMask, min: readonly number[], max: readonly number[]): number {
  let n = 0;
  for (const row of maskRows(mask, min, max)) for (let k = 0; k < row.length; k += 2) n += row[k + 1]! - row[k]!;
  return n;
}
