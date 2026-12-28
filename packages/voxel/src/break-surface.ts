/**
 * The surface of a break (carved-break.ts): what is left of the cells it
 * cuts, in the derive's surface layout. What is carved out of the solid is
 * closed by itself, as the base surface is without those cells, so nothing
 * shows between the two; what is left of a wall of thin sheets is drawn by
 * break-sheets.ts.
 *
 * - **Broken faces.** Between a point that stands and one that is gone lies
 *   a quad over the four vertices round the line between them (break-cell.ts).
 *   Flat shaded, the crack byte {@link SURFACE_INSIDE}.
 * - **Flat faces** (break-faces.ts). Toward a cell the break does not run on
 *   into (open air; a whole cell or the ground, where nobody sees it) a
 *   vertex stays on the cell's own plane, so a wall's faces run on flat up to
 *   the break. They carry the cell's crack strength, as the base surface's
 *   faces do.
 *
 * The broken faces' vertices name their own cell (the owner offset,
 * derived-mesh.ts), for its material says what is inside it and nothing
 * blends across a break; so do the flat faces' next to a roof's plane cell,
 * as the base surface's do there.
 */
import type { CrackOf } from './base-surface';
import { breakBars } from './break-bars';
import { corner, dual, dualAt, DUALS, loadPoints, out, owned, OWN_POINT, POINT_STRIDE, runsOn, startCell, value, WIDE } from './break-cell';
import { flatFace } from './break-faces';
import { sheetsOfCell } from './break-sheets';
import { BREAK_STEPS, type CarvedBreak } from './carved-break';
import { SURFACE_INSIDE, type SurfaceBuffer } from './derived-mesh';

/** The cosine two halves of a broken quad may bend by and still share one normal. */
const LEVEL = 0.97;

/** Writes the vertex at `o` of {@link dual}. */
function put(o: number, nx: number, ny: number, nz: number, crack: number): number {
  return out.vertex(corner[0]! + dual[o]!, corner[1]! + dual[o + 1]!, corner[2]! + dual[o + 2]!, nx, ny, nz, crack, crack === SURFACE_INSIDE || owned ? corner : null);
}

const normalA = [0, 0, 0];
const normalB = [0, 0, 0];

/** The unit normal of three vertices into `n`; false where they lie in one line. */
function normalOf(a: number, b: number, c: number, n: number[]): boolean {
  const ux = dual[b]! - dual[a]!, uy = dual[b + 1]! - dual[a + 1]!, uz = dual[b + 2]! - dual[a + 2]!;
  const vx = dual[c]! - dual[a]!, vy = dual[c + 1]! - dual[a + 1]!, vz = dual[c + 2]! - dual[a + 2]!;
  const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  const l = Math.sqrt(x * x + y * y + z * z);
  n[0] = l === 0 ? 0 : x / l;
  n[1] = l === 0 ? 0 : y / l;
  n[2] = l === 0 ? 0 : z / l;
  return l > 0;
}

const span = (a: number, b: number): number => (dual[a]! - dual[b]!) ** 2 + (dual[a + 1]! - dual[b + 1]!) ** 2 + (dual[a + 2]! - dual[b + 2]!) ** 2;

/**
 * A broken face over four vertices (counter-clockwise from the gone side,
 * which lies along ±`axis`): split along its shorter diagonal unless that
 * folds it, one normal where its halves lie level, else each its own.
 */
function brokenQuad(a: number, b: number, c: number, d: number, axis: number, dir: number): void {
  const folds = (p: number, q: number, r: number, s: number): boolean => {
    const one = normalOf(p, q, r, normalA), two = normalOf(p, r, s, normalB);
    return (one && normalA[axis]! * dir < 0) || (two && normalB[axis]! * dir < 0);
  };
  let turned = span(a, c) > span(b, d);
  if (turned ? folds(b, c, d, a) : folds(a, b, c, d)) turned = !turned;
  const p = turned ? b : a, q = turned ? c : b, r = turned ? d : c, s = turned ? a : d;
  const one = normalOf(p, q, r, normalA), two = normalOf(p, r, s, normalB);
  if (one && two && normalA[0]! * normalB[0]! + normalA[1]! * normalB[1]! + normalA[2]! * normalB[2]! > LEVEL) {
    const x = normalA[0]! + normalB[0]!, y = normalA[1]! + normalB[1]!, z = normalA[2]! + normalB[2]!;
    const l = Math.sqrt(x * x + y * y + z * z);
    const v = put(p, x / l, y / l, z / l, SURFACE_INSIDE);
    put(q, x / l, y / l, z / l, SURFACE_INSIDE);
    put(r, x / l, y / l, z / l, SURFACE_INSIDE);
    put(s, x / l, y / l, z / l, SURFACE_INSIDE);
    out.triangle(v, v + 1, v + 2);
    out.triangle(v, v + 2, v + 3);
    return;
  }
  if (one) brokenTriangle(p, q, r, normalA);
  if (two) brokenTriangle(p, r, s, normalB);
}

function brokenTriangle(a: number, b: number, c: number, n: readonly number[]): void {
  const v = put(a, n[0]!, n[1]!, n[2]!, SURFACE_INSIDE);
  put(b, n[0]!, n[1]!, n[2]!, SURFACE_INSIDE);
  put(c, n[0]!, n[1]!, n[2]!, SURFACE_INSIDE);
  out.triangle(v, v + 1, v + 2);
}

/** The broken faces of the loaded cell's standing points toward the gone ones beside them. */
function brokenFaces(b: CarvedBreak): void {
  const at = [0, 0, 0];
  for (let x = 0; x < BREAK_STEPS; x++) for (let z = 0; z < BREAK_STEPS; z++) for (let y = 0; y < BREAK_STEPS; y++) {
    const p = OWN_POINT + (x * WIDE + z) * WIDE + y;
    if (value[p]! < 0) continue;
    for (let axis = 0; axis < 3; axis++) for (let dir = -1; dir <= 1; dir += 2) {
      if (value[p + dir * POINT_STRIDE[axis]!]! >= 0) continue;
      const u = (axis + 1) % 3, w = (axis + 2) % 3;
      at[0] = x;
      at[1] = y;
      at[2] = z;
      if (dir < 0) at[axis]!--;
      at[u]!--;
      at[w]!--;
      const q0 = dualAt(b, at[0]!, at[1]!, at[2]!);
      at[u]!++;
      const q1 = dualAt(b, at[0]!, at[1]!, at[2]!);
      at[w]!++;
      const q2 = dualAt(b, at[0]!, at[1]!, at[2]!);
      at[u]!--;
      const q3 = dualAt(b, at[0]!, at[1]!, at[2]!);
      if (dir > 0) brokenQuad(q0, q1, q2, q3, axis, dir);
      else brokenQuad(q3, q2, q1, q0, axis, dir);
    }
  }
}

/** The flat face's vertices written so far, by place in {@link dual}. */
const written = new Int32Array(DUALS ** 3);

/** The flat faces of the loaded cell `i`. */
function flatFaces(b: CarvedBreak, i: number, crack: number): void {
  const s = b.n.side;
  const stride = [s * s, 1, s];
  for (let axis = 0; axis < 3; axis++) for (let dir = -1; dir <= 1; dir += 2) {
    if (runsOn(b, i, i + dir * stride[axis]!)) continue;
    written.fill(-1);
    const vertex = (o: number): number => (written[o / 3]! < 0 ? (written[o / 3] = put(o, axis === 0 ? dir : 0, axis === 1 ? dir : 0, axis === 2 ? dir : 0, crack)) : written[o / 3]!);
    flatFace(b, i, axis, dir, (ring) => {
      for (let k = 1; k + 1 < ring.length; k++) out.triangle(vertex(ring[0]!), vertex(ring[k]!), vertex(ring[k + 1]!));
    });
  }
}

/** Whether a roof's plane cell lies among the 26 round cell `i`. */
function besideRoof(roofs: Uint32Array, i: number, s: number): boolean {
  for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++) if (roofs[i + (a * s + c) * s + d] !== 0) return true;
  return false;
}

/** The surface of a unit's break, with the steel bars its materials leave in it (break-bars.ts). */
export function breakSurface(b: CarvedBreak, roofs: Uint32Array, crackOf: CrackOf | null): SurfaceBuffer {
  const { side: s, pad: p, edge: e, values } = b.n;
  out.start();
  for (const i of b.cells) {
    const x = Math.floor(i / (s * s)) - p, z = (Math.floor(i / s) % s) - p, y = (i % s) - p;
    const t = b.slots[i]! - 1;
    if (x < 0 || y < 0 || z < 0 || x >= e || y >= e || z >= e || b.standing[t] === 0) continue;
    startCell(x, y, z, besideRoof(roofs, i, s));
    const crack = crackOf === null ? 0 : crackOf(values[i]!);
    if (b.sheets[t] !== 0) {
      sheetsOfCell(b, i, crack);
      continue;
    }
    loadPoints(b, i);
    brokenFaces(b);
    flatFaces(b, i, crack);
  }
  breakBars(b, out);
  return out.surface();
}
