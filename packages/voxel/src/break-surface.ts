/**
 * The surface of a carved break (carved-break.ts): what is left of the cells
 * it cuts, in the derive's surface layout. It is closed by itself, as the
 * base surface is without those cells, so nothing shows between the two.
 *
 * - **Broken faces.** Between a point that stands and one that is gone lies
 *   a quad over the four vertices round the line between them, one vertex a
 *   cube of eight points: where the planes halfway between the standing and
 *   the gone chunks meet, so creases and corners stay sharp. Flat shaded,
 *   the crack byte {@link SURFACE_INSIDE}.
 * - **Flat faces.** Toward a cell the break does not cut (open air; a whole
 *   cell or the ground, where nobody sees it) a vertex stays on the cell's
 *   own plane, so a wall's faces run on flat up to the break. The squares of
 *   such a face the break does not touch are merged into rectangles. They
 *   carry the cell's crack strength, as the base surface's faces do.
 * - **No T-junctions.** An edge of a cell the break comes near
 *   ({@link edgeSplit}) is split at its quarter points in every face that
 *   has it, any other in none; inside a face a rectangle's side takes every
 *   point another polygon has a corner at.
 *
 * The broken faces' vertices name their own cell (the owner offset,
 * derived-mesh.ts), for its material says what is inside it and nothing
 * blends across a break; so do the flat faces' next to a roof's plane cell,
 * as the base surface's do there.
 */
import type { CrackOf } from './base-surface';
import { BREAK_POINTS, BREAK_STEPS, NO_CHUNK, SLOT_CHUNKS, type CarvedBreak } from './carved-break';
import { breakBars } from './break-bars';
import { POSITION_STEPS_PER_CELL, SURFACE_INSIDE, type SurfaceBuffer } from './derived-mesh';
import { SurfaceWriter } from './surface-writer';

/** Position steps between two points of a cell. */
const PART = POSITION_STEPS_PER_CELL / BREAK_STEPS;

/** A cut cell's points and one more each way, x then z then y: their values (0: of a cell the break does not cut) and where they are kept. */
const WIDE = BREAK_STEPS + 2;
const POINT_STRIDE = [WIDE * WIDE, 1, WIDE] as const;
/** The cell's own first point. */
const OWN_POINT = WIDE * WIDE + WIDE + 1;
const value = new Float32Array(WIDE ** 3);
const source = new Int32Array(WIDE ** 3);
/** Per neighbour (-1, 0, 1 an axis, + 1): the first and last place it takes there, and its point there. */
const WIDE_FROM = [0, 1, WIDE - 1] as const;
const WIDE_TO = [0, BREAK_STEPS, WIDE - 1] as const;
const WIDE_POINT = [BREAK_STEPS - 1, 0, 0] as const;

/** The vertices round a cell's points, one a cube of eight from the point before its first: steps from the cell's corner, worked out when asked for. */
const DUALS = BREAK_STEPS + 1;
const dual = new Int32Array(DUALS ** 3 * 3);
const dualKnown = new Uint8Array(DUALS ** 3);
/** A cube's corners from its lowest point (bit 0 x, 1 y, 2 z). */
const CORNERS = Array.from({ length: 8 }, (_, c) => (c & 1) * POINT_STRIDE[0] + ((c >> 1) & 1) * POINT_STRIDE[1] + (c >> 2) * POINT_STRIDE[2]);

/** How strongly a vertex is held to the middle of its crossings, against the planes that place it. */
const HOLD = 0.04;
/** The cosine two halves of a broken quad may bend by and still share one normal. */
const LEVEL = 0.97;

const out = new SurfaceWriter();
/** The cell being drawn: its corner in steps from the unit's, and whether its flat faces' vertices name it. */
const corner = [0, 0, 0];
let owned = false;

/** Copies the points round cut cell `i`. */
function loadPoints(b: CarvedBreak, i: number): void {
  const s = b.n.side;
  dualKnown.fill(0);
  for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) {
    const t = b.slots[i + ((a - 1) * s + c - 1) * s + d - 1]! - 1;
    for (let x = WIDE_FROM[a]!, px = WIDE_POINT[a]!; x <= WIDE_TO[a]!; x++, px++) for (let z = WIDE_FROM[c]!, pz = WIDE_POINT[c]!; z <= WIDE_TO[c]!; z++, pz++) for (let y = WIDE_FROM[d]!, py = WIDE_POINT[d]!; y <= WIDE_TO[d]!; y++, py++) {
      const p = (x * WIDE + z) * WIDE + y;
      const m = t * BREAK_POINTS + (px * BREAK_STEPS + pz) * BREAK_STEPS + py;
      value[p] = t < 0 ? 0 : b.points[m]!;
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
function dualAt(b: CarvedBreak, x: number, y: number, z: number): number {
  const k = ((x + 1) * DUALS + z + 1) * DUALS + y + 1;
  if (dualKnown[k] === 0) {
    dualKnown[k] = 1;
    placeDual(b, x, y, z, k * 3);
  }
  return k * 3;
}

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

/** The broken faces of the cell's standing points toward the gone ones beside them. */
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

/** The eighths of a cell in its lower and its upper half along an axis (carved-break.ts `gone`). */
const HALVES = [[0b01010101, 0b10101010], [0b00110011, 0b11001100], [0b00001111, 0b11110000]] as const;

/**
 * Whether the break comes near an edge of cell `i`: a point is gone within
 * two of it, in any of the cells it borders or those past its ends. The edge
 * runs along `along`, at the cell's lower (0) or upper (1) side of the axes
 * `p` and `q`. Every cell that has the edge finds the same.
 */
function edgeSplit(b: CarvedBreak, i: number, along: number, p: number, ps: number, q: number, qs: number): boolean {
  const s = b.n.side;
  const stride = [s * s, 1, s];
  for (let dp = 0; dp < 2; dp++) for (let dq = 0; dq < 2; dq++) {
    const j = i + (dp === 0 ? 0 : ps === 1 ? stride[p]! : -stride[p]!) + (dq === 0 ? 0 : qs === 1 ? stride[q]! : -stride[q]!);
    const near = HALVES[p]![dp === 0 ? ps : 1 - ps]! & HALVES[q]![dq === 0 ? qs : 1 - qs]!;
    if ((b.gone[j]! & near) !== 0 || (b.gone[j - stride[along]!]! & near & HALVES[along]![1]) !== 0 || (b.gone[j + stride[along]!]! & near & HALVES[along]![0]) !== 0) return true;
  }
  return false;
}

/** A flat face's points (r along the axis after its own, t along the next, 0 … 4), by r · 5 + t: whether a polygon has a corner there. */
const marks = new Uint8Array(DUALS * DUALS);
/** Whether its sides are split at their quarter points: r = 0, r = 4, t = 0, t = 4. */
const split = [false, false, false, false];
/** One polygon's points: offsets in {@link dual}, counter-clockwise from outside. */
const ring: number[] = [];
/** The face's vertices written so far, by place in {@link dual}. */
const written = new Int32Array(DUALS ** 3);

/** The face being drawn. */
let faceAxis = 0;
let faceDir = 0;

/** Adds the face's point (r, t) to the ring; one on a side that is not split moves to the side's end. */
function addPoint(b: CarvedBreak, r: number, t: number): void {
  const E = BREAK_STEPS;
  if ((r === 0 || r === E) && t % E !== 0) {
    if (!split[r === 0 ? 0 : 1]) t = t * 2 <= E ? 0 : E;
  } else if ((t === 0 || t === E) && r % E !== 0 && !split[t === 0 ? 2 : 3]) r = r * 2 <= E ? 0 : E;
  const at = [0, 0, 0];
  at[faceAxis] = faceDir > 0 ? E - 1 : -1;
  at[(faceAxis + 1) % 3] = r - 1;
  at[(faceAxis + 2) % 3] = t - 1;
  const o = dualAt(b, at[0]!, at[1]!, at[2]!);
  if (ring.length === 0 || (ring[ring.length - 1] !== o && ring[0] !== o)) ring.push(o);
}

/** Twice the area of three of the face's vertices, seen from outside. */
function faceArea(a: number, b: number, c: number): number {
  const u = (faceAxis + 1) % 3, w = (faceAxis + 2) % 3;
  return faceDir * ((dual[b + u]! - dual[a + u]!) * (dual[c + w]! - dual[a + w]!) - (dual[b + w]! - dual[a + w]!) * (dual[c + u]! - dual[a + u]!));
}

/** Draws the ring as a fan from the corner that folds none of it and leaves the fewest triangles without area (those only close a side against the points on it). */
function drawRing(crack: number): void {
  const n = ring.length;
  if (n < 3) return;
  if (faceDir < 0) ring.reverse();
  let from = 0;
  for (let a = 0, least = Infinity; a < n && least > 0; a++) {
    let cost = 0;
    for (let k = 1; k + 1 < n; k++) {
      const area = faceArea(ring[a]!, ring[(a + k) % n]!, ring[(a + k + 1) % n]!);
      cost += area > 0 ? 0 : area === 0 ? 1 : n;
    }
    if (cost < least) {
      least = cost;
      from = a;
    }
  }
  const vertex = (k: number): number => {
    const o = ring[(from + k) % n]!;
    if (written[o / 3]! < 0) written[o / 3] = put(o, faceAxis === 0 ? faceDir : 0, faceAxis === 1 ? faceDir : 0, faceAxis === 2 ? faceDir : 0, crack);
    return written[o / 3]!;
  };
  for (let k = 1; k + 1 < n; k++) out.triangle(vertex(0), vertex(k), vertex(k + 1));
}

/** Draws the face's rectangle (r0, t0) … (r1, t1) with every marked point on its sides. */
function drawRect(b: CarvedBreak, r0: number, t0: number, r1: number, t1: number, crack: number): void {
  ring.length = 0;
  const marked = (r: number, t: number): boolean => marks[r * DUALS + t] === 1;
  for (let r = r0; r < r1; r++) if (r === r0 || marked(r, t0)) addPoint(b, r, t0);
  for (let t = t0; t < t1; t++) if (t === t0 || marked(r1, t)) addPoint(b, r1, t);
  for (let r = r1; r > r0; r--) if (r === r1 || marked(r, t1)) addPoint(b, r, t1);
  for (let t = t1; t > t0; t--) if (t === t1 || marked(r0, t)) addPoint(b, r0, t);
  drawRing(crack);
}

const rects: number[] = [];
const lost = new Uint8Array(WIDE * WIDE);

/** The flat face of cell `i` toward the cell along ±`axis`, which the break does not cut. */
function flatFace(b: CarvedBreak, i: number, axis: number, dir: number, crack: number): void {
  const E = BREAK_STEPS;
  const u = (axis + 1) % 3, w = (axis + 2) % 3;
  const su = POINT_STRIDE[u]!, sw = POINT_STRIDE[w]!, beyond = dir * POINT_STRIDE[axis]!;
  const p0 = OWN_POINT + (dir > 0 ? (E - 1) * POINT_STRIDE[axis]! : 0);
  for (let r = -1; r <= E; r++) for (let t = -1; t <= E; t++) {
    const p = p0 + r * su + t * sw;
    lost[(r + 1) * WIDE + t + 1] = value[p]! < 0 || value[p + beyond]! < 0 ? 1 : 0;
  }
  // The squares round its standing points: those the break leaves alone (no gone point round a corner of theirs), and the rest.
  let clear = 0, touched = 0;
  for (let r = 0; r < E; r++) for (let t = 0; t < E; t++) {
    if (value[p0 + r * su + t * sw]! < 0) continue;
    let near = 0;
    for (let k = 0; k < 9; k++) near |= lost[(r + Math.floor(k / 3)) * WIDE + t + (k % 3)]!;
    if (near === 0) clear |= 1 << (r * E + t);
    else touched |= 1 << (r * E + t);
  }
  if ((clear | touched) === 0) return;
  faceAxis = axis;
  faceDir = dir;
  written.fill(-1);
  const over = dir > 0 ? 1 : 0;
  split[0] = edgeSplit(b, i, w, u, 0, axis, over);
  split[1] = edgeSplit(b, i, w, u, 1, axis, over);
  split[2] = edgeSplit(b, i, u, w, 0, axis, over);
  split[3] = edgeSplit(b, i, u, w, 1, axis, over);
  marks.fill(0);
  for (let k = 0; k <= E; k++) {
    if (split[0]) marks[k] = 1;
    if (split[1]) marks[E * DUALS + k] = 1;
    if (split[2]) marks[k * DUALS] = 1;
    if (split[3]) marks[k * DUALS + E] = 1;
  }
  const mark = (r0: number, t0: number, r1: number, t1: number): void => {
    marks[r0 * DUALS + t0] = marks[r1 * DUALS + t0] = marks[r1 * DUALS + t1] = marks[r0 * DUALS + t1] = 1;
  };
  // Rectangles over the clear squares, row by row.
  rects.length = 0;
  for (let left = clear; left !== 0; ) {
    const k = 31 - Math.clz32(left & -left);
    const r0 = Math.floor(k / E), t0 = k % E;
    let t1 = t0 + 1;
    while (t1 < E && ((left >>> (r0 * E + t1)) & 1) === 1) t1++;
    const row = ((1 << (t1 - t0)) - 1) << t0;
    let r1 = r0 + 1;
    while (r1 < E && ((left >>> (r1 * E)) & row) === row) r1++;
    for (let r = r0; r < r1; r++) left &= ~(row << (r * E));
    rects.push(r0, t0, r1, t1);
    mark(r0, t0, r1, t1);
  }
  for (let k = 0; k < E * E; k++) if (((touched >>> k) & 1) === 1) mark(Math.floor(k / E), k % E, Math.floor(k / E) + 1, (k % E) + 1);
  for (let k = 0; k < rects.length; k += 4) drawRect(b, rects[k]!, rects[k + 1]!, rects[k + 2]!, rects[k + 3]!, crack);
  for (let k = 0; k < E * E; k++) if (((touched >>> k) & 1) === 1) drawRect(b, Math.floor(k / E), k % E, Math.floor(k / E) + 1, (k % E) + 1, crack);
}

/** Whether a roof's plane cell lies among the 26 round cell `i`. */
function besideRoof(roofs: Uint32Array, i: number, s: number): boolean {
  for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++) if (roofs[i + (a * s + c) * s + d] !== 0) return true;
  return false;
}

/** The surface of a unit's break, with the steel bars its materials leave in it (break-bars.ts). */
export function breakSurface(b: CarvedBreak, roofs: Uint32Array, crackOf: CrackOf | null): SurfaceBuffer {
  const { side: s, pad: p, edge: e, values } = b.n;
  const stride = [s * s, 1, s];
  out.start();
  for (const i of b.cells) {
    const x = Math.floor(i / (s * s)) - p, z = (Math.floor(i / s) % s) - p, y = (i % s) - p;
    if (x < 0 || y < 0 || z < 0 || x >= e || y >= e || z >= e || b.standing[b.slots[i]! - 1] === 0) continue;
    corner[0] = x * POSITION_STEPS_PER_CELL;
    corner[1] = y * POSITION_STEPS_PER_CELL;
    corner[2] = z * POSITION_STEPS_PER_CELL;
    owned = besideRoof(roofs, i, s);
    loadPoints(b, i);
    brokenFaces(b);
    const crack = crackOf === null ? 0 : crackOf(values[i]!);
    for (let axis = 0; axis < 3; axis++) for (let dir = -1; dir <= 1; dir += 2) if (b.slots[i + dir * stride[axis]!] === 0) flatFace(b, i, axis, dir, crack);
  }
  breakBars(b, out);
  return out.surface();
}
