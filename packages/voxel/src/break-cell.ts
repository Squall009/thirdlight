/**
 * The cut cell whose surface is being drawn (break-surface.ts,
 * break-sheets.ts): the points of the break round it, the vertices between
 * them, and the buffer all of it goes to. The arrays are the thread's own,
 * good until the next cell, or the next sheet of one, is loaded.
 *
 * One vertex lies in each cube of eight points the break passes: where the
 * planes halfway between the standing and the gone chunks meet, so creases
 * and corners stay sharp. A point of a cell the break does not run on into
 * counts as 0: a vertex toward it stays on the cell's own plane.
 */
import { BREAK_POINTS, BREAK_STEPS, NO_CHUNK, POINT_STEP, sheetOn, SLOT_CHUNKS, type CarvedBreak } from './carved-break';
import { POSITION_STEPS_PER_CELL } from './derived-mesh';
import { SurfaceWriter } from './surface-writer';

/** What is drawn of the unit's break. */
export const out = new SurfaceWriter();
/** The cell being drawn: its corner in steps from the unit's, and whether its flat faces' vertices name it. */
export const corner = [0, 0, 0];
export let owned = false;

/** Starts on the cell at (x, y, z) of the unit; `alone`: its flat faces show its own material alone. */
export function startCell(x: number, y: number, z: number, alone: boolean): void {
  corner[0] = x * POSITION_STEPS_PER_CELL;
  corner[1] = y * POSITION_STEPS_PER_CELL;
  corner[2] = z * POSITION_STEPS_PER_CELL;
  owned = alone;
}

/** Position steps between two points of a cell. */
const PART = POSITION_STEPS_PER_CELL / BREAK_STEPS;

/** A cut cell's points and one more each way, x then z then y: their values (0: of a cell the break does not run on into) and where they are kept. */
export const WIDE = BREAK_STEPS + 2;
export const POINT_STRIDE = [WIDE * WIDE, 1, WIDE] as const;
/** The cell's own first point. */
export const OWN_POINT = WIDE * WIDE + WIDE + 1;
export const value = new Float32Array(WIDE ** 3);
const source = new Int32Array(WIDE ** 3);
/** Per neighbour (-1, 0, 1 an axis, + 1): the first and last place it takes there, and its point there. */
const WIDE_FROM = [0, 1, WIDE - 1] as const;
const WIDE_TO = [0, BREAK_STEPS, WIDE - 1] as const;
const WIDE_POINT = [BREAK_STEPS - 1, 0, 0] as const;

/** The vertices round a cell's points, one a cube of eight from the point before its first: steps from the cell's corner, worked out when asked for. */
export const DUALS = BREAK_STEPS + 1;
export const dual = new Int32Array(DUALS ** 3 * 3);
const dualKnown = new Uint8Array(DUALS ** 3);
/** A cube's corners from its lowest point (bit 0 x, 1 y, 2 z). */
const CORNERS = Array.from({ length: 8 }, (_, c) => (c & 1) * POINT_STRIDE[0] + ((c >> 1) & 1) * POINT_STRIDE[1] + (c >> 2) * POINT_STRIDE[2]);

/** How strongly a vertex is held to the middle of its crossings, against the planes that place it. */
const HOLD = 0.04;

/** Whether the break runs on from cut cell `i` into cell `j`: it cuts both, carving both out of the solid or tearing the sheets of both. */
export function runsOn(b: CarvedBreak, i: number, j: number): boolean {
  const t = b.slots[j]! - 1;
  return t >= 0 && (b.sheets[t] === 0) === (b.sheets[b.slots[i]! - 1] === 0);
}

/** Loads the points round carved cell `i`. */
export function loadPoints(b: CarvedBreak, i: number): void {
  const s = b.n.side;
  dualKnown.fill(0);
  for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) {
    const j = i + ((a - 1) * s + c - 1) * s + d - 1;
    const t = runsOn(b, i, j) ? b.slots[j]! - 1 : -1;
    for (let x = WIDE_FROM[a]!, px = WIDE_POINT[a]!; x <= WIDE_TO[a]!; x++, px++) for (let z = WIDE_FROM[c]!, pz = WIDE_POINT[c]!; z <= WIDE_TO[c]!; z++, pz++) for (let y = WIDE_FROM[d]!, py = WIDE_POINT[d]!; y <= WIDE_TO[d]!; y++, py++) {
      const p = (x * WIDE + z) * WIDE + y;
      const m = t * BREAK_POINTS + (px * BREAK_STEPS + pz) * BREAK_STEPS + py;
      value[p] = t < 0 ? 0 : b.points[m]!;
      source[p] = m;
    }
  }
}

/** Of the 3 × 3 cells round the sheet's in its plane (first along the axis after its own, then the next): whether the break cuts the cell and the sheet does not run on into it. */
const ends = new Uint8Array(9);

/** Whether the loaded sheet ends at its vertex (r, t), 0 … 4 along the two axes, against another cut cell, whose hollow would show the gap between the sheet's two sides. */
export function sheetEnds(r: number, t: number): boolean {
  const a = r === 0 ? 0 : r === BREAK_STEPS ? 2 : 1, c = t === 0 ? 0 : t === BREAK_STEPS ? 2 : 1;
  return (ends[a * 3 + c]! | ends[3 + c]! | ends[a * 3 + 1]!) === 1;
}

/** Loads the points of the sheet on the lower (`up` 0) or upper (1) side of cell `i` along an axis, with those of the sheets that run on from it beside the cell: each sheet is worked out in its own plane. */
export function loadSheet(b: CarvedBreak, i: number, axis: number, up: number): void {
  const s = b.n.side;
  const stride = [s * s, 1, s];
  const u = (axis + 1) % 3, w = (axis + 2) % 3;
  dualKnown.fill(0);
  value.fill(0);
  const p0 = (up === 1 ? BREAK_STEPS : 1) * POINT_STRIDE[axis]!;
  const m0 = up === 1 ? (BREAK_STEPS - 1) * POINT_STEP[axis]! : 0;
  for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) {
    const t = b.slots[i + (a - 1) * stride[u]! + (c - 1) * stride[w]!]! - 1;
    const on = t >= 0 && sheetOn(b.sheets[t]!, axis, up);
    ends[a * 3 + c] = t >= 0 && !on ? 1 : 0;
    if (!on) continue;
    for (let r = WIDE_FROM[a]!, pr = WIDE_POINT[a]!; r <= WIDE_TO[a]!; r++, pr++) for (let q = WIDE_FROM[c]!, pq = WIDE_POINT[c]!; q <= WIDE_TO[c]!; q++, pq++) {
      const p = p0 + r * POINT_STRIDE[u]! + q * POINT_STRIDE[w]!;
      const m = t * BREAK_POINTS + m0 + pr * POINT_STEP[u]! + pq * POINT_STEP[w]!;
      value[p] = b.points[m]!;
      source[p] = m;
    }
  }
}

const standing = [0, 0, 0];
const missing = [0, 0, 0];

/** Where the chunk of kind `k` (0 standing, 1 gone) nearest the point at `p` lies, in point steps from the lowest point (x, y, z) of a cube holding it at corner `c`; false: none near. */
function chunkFrom(b: CarvedBreak, p: number, k: number, c: number, x: number, y: number, z: number, to: number[]): boolean {
  const m = source[p]!;
  const g = b.nearest[m * 2 + k]!;
  if (g === NO_CHUNK) return false;
  const o = Math.floor(m / BREAK_POINTS) * SLOT_CHUNKS + g * 3;
  to[0] = (Math.floor((x + (c & 1)) / BREAK_STEPS) + b.chunks[o]!) * BREAK_STEPS - (x + 0.5);
  to[1] = (Math.floor((y + ((c >> 1) & 1)) / BREAK_STEPS) + b.chunks[o + 1]!) * BREAK_STEPS - (y + 0.5);
  to[2] = (Math.floor((z + (c >> 2)) / BREAK_STEPS) + b.chunks[o + 2]!) * BREAK_STEPS - (z + 0.5);
  return true;
}

const inside = (v: number): number => Math.max(0.02, Math.min(0.98, v));

/**
 * Works out the vertex of the cube of eight points from (x, y, z) up: the
 * least squares point of the break's planes where they cross the cube's
 * edges, held to the crossings' middle; on a cell's own plane across an axis
 * where the cube reaches out of the cut cells.
 */
function placeDual(b: CarvedBreak, x: number, y: number, z: number, o: number): void {
  const p0 = ((x + 1) * WIDE + z + 1) * WIDE + y + 1;
  let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0, rx = 0, ry = 0, rz = 0, mx = 0, my = 0, mz = 0, crossings = 0, planes = 0, fixed = 0;
  for (let axis = 0; axis < 3; axis++) for (let c = 0; c < 8; c++) {
    if (((c >> axis) & 1) === 1) continue;
    const d = c | (1 << axis);
    const p = p0 + CORNERS[c]!, q = p0 + CORNERS[d]!;
    const vp = value[p]!, vq = value[q]!;
    if (vp === 0 || vq === 0) {
      if (vp !== vq) fixed |= 1 << axis;
      continue;
    }
    if (vp > 0 === vq > 0) continue;
    const t = Math.max(0.1, Math.min(0.9, vp / (vp - vq)));
    const hx = axis === 0 ? t : c & 1, hy = axis === 1 ? t : (c >> 1) & 1, hz = axis === 2 ? t : c >> 2;
    mx += hx;
    my += hy;
    mz += hz;
    crossings++;
    const up = vp > 0;
    if (!chunkFrom(b, up ? p : q, 0, up ? c : d, x, y, z, standing) || !chunkFrom(b, up ? q : p, 1, up ? d : c, x, y, z, missing)) continue;
    let nx = missing[0]! - standing[0]!, ny = missing[1]! - standing[1]!, nz = missing[2]! - standing[2]!;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const r = nx * hx + ny * hy + nz * hz;
    xx += nx * nx;
    yy += ny * ny;
    zz += nz * nz;
    xy += nx * ny;
    xz += nx * nz;
    yz += ny * nz;
    rx += nx * r;
    ry += ny * r;
    rz += nz * r;
    planes++;
  }
  let ax = 0.5, ay = 0.5, az = 0.5;
  if (crossings > 0) {
    if ((fixed & 1) === 0) ax = mx / crossings;
    if ((fixed & 2) === 0) ay = my / crossings;
    if ((fixed & 4) === 0) az = mz / crossings;
    if (planes > 1) {
      xx += HOLD;
      yy += HOLD;
      zz += HOLD;
      rx += HOLD * ax;
      ry += HOLD * ay;
      rz += HOLD * az;
      // An axis held on a cell's plane leaves the others to solve.
      if ((fixed & 1) !== 0) {
        ry -= xy * 0.5;
        rz -= xz * 0.5;
        xy = xz = 0;
        xx = 1;
        rx = 0.5;
      }
      if ((fixed & 2) !== 0) {
        rx -= xy * 0.5;
        rz -= yz * 0.5;
        xy = yz = 0;
        yy = 1;
        ry = 0.5;
      }
      if ((fixed & 4) !== 0) {
        rx -= xz * 0.5;
        ry -= yz * 0.5;
        xz = yz = 0;
        zz = 1;
        rz = 0.5;
      }
      const c0 = yy * zz - yz * yz, c1 = xz * yz - xy * zz, c2 = xy * yz - xz * yy;
      const det = xx * c0 + xy * c1 + xz * c2;
      if (Math.abs(det) > 1e-9) {
        const c4 = xx * zz - xz * xz, c5 = xy * xz - xx * yz, c8 = xx * yy - xy * xy;
        if ((fixed & 1) === 0) ax = inside((c0 * rx + c1 * ry + c2 * rz) / det);
        if ((fixed & 2) === 0) ay = inside((c1 * rx + c4 * ry + c5 * rz) / det);
        if ((fixed & 4) === 0) az = inside((c2 * rx + c5 * ry + c8 * rz) / det);
      }
    }
  }
  // Rounded within the cube, so a neighbour that counts the cube from its own corner lands on the same step.
  dual[o] = x * PART + PART / 2 + Math.round(ax * PART);
  dual[o + 1] = y * PART + PART / 2 + Math.round(ay * PART);
  dual[o + 2] = z * PART + PART / 2 + Math.round(az * PART);
}

/** The offset in {@link dual} of the vertex of the cube from point (x, y, z) of the cell up (each -1 … 3). */
export function dualAt(b: CarvedBreak, x: number, y: number, z: number): number {
  const k = ((x + 1) * DUALS + z + 1) * DUALS + y + 1;
  if (dualKnown[k] === 0) {
    dualKnown[k] = 1;
    placeDual(b, x, y, z, k * 3);
  }
  return k * 3;
}
