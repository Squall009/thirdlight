/**
 * What is left of a wall of thin sheets round a hole (a material whose edge
 * is `sheet`, damage-stages.ts): a sheet on each open side of its cut cells
 * and nothing between them (carved-break.ts), so through the hole one looks
 * past the torn front into the hollow and at the back of the sheet behind.
 *
 * - **A sheet** is the flat face of its side (break-faces.ts) and the same
 *   face again, seen from inside the wall, a little behind it. The two meet
 *   where it is torn, so nothing shows between them. Its inner side carries
 *   the crack byte {@link SURFACE_INSIDE}: what the material names as its
 *   inside, the sheet's bare back.
 * - **The rim curls out.** Where a sheet is torn its edge is bent away from
 *   the wall, a flap in two folds from every stretch of the edge: how far it
 *   reaches and how much it curls belongs to the vertices of the edge, so
 *   the flaps of one hole are one bent strip with slits in it, whichever
 *   cells they start from. Where the edge ends against something that is
 *   not torn there is none.
 *
 * All of it comes from the break's points and their places in the world, so
 * two units that meet draw the same edge. The flaps are only seen: a ray or
 * a body meets the sheet (carved-break.ts `CutCells`), not what curls from it.
 */
import { latticeHash4, valueNoise01 } from '@thirdlight/shared';
import { corner, dual, dualAt, DUALS, loadSheet, out, owned, OWN_POINT, POINT_STRIDE, sheetEnds, value } from './break-cell';
import { flatFace } from './break-faces';
import { BREAK_STEPS, sheetOn, type CarvedBreak } from './carved-break';
import { POSITION_STEPS_PER_CELL, SURFACE_INSIDE } from './derived-mesh';

/** How far the inner side of a sheet lies behind its outer one (position steps): enough that neither shades the other. */
const THICK = 26;
/** How far a torn edge itself is bent out of the wall's plane at most (cells). */
const FLARE = 0.045;
/** The share of a flap's length up to its fold. */
const FOLD = 0.45;
/** Lattice waves a cell of the noise that says how long the flaps of a stretch are, and of the one that says how they bend. */
const LONG_WAVES = 0.55;
const BEND_WAVES = 0.75;
const SEED = 0x7a00;

/** The vertices of a sheet, by r · 5 + t (break-faces.ts), and what is kept of each where the sheet is torn. */
const PLACES = DUALS * DUALS;
/** Whether it is torn there, and how far the flap from there reaches (steps; 0: the end of a slit). */
const torn = new Uint8Array(PLACES);
const reach = new Float32Array(PLACES);
/** Where it is, where its flap folds (on the outer and on the inner side) and where that ends: x, y, z each, steps from the cell's corner. */
const POSTS = 4;
const posts = new Int32Array(PLACES * POSTS * 3);
/** The outer side's normal at its edge, its fold and its end. */
const NORMALS = 3;
const normals = new Float32Array(PLACES * NORMALS * 3);

/** The sheet being drawn: the axis it looks along and which way, and the axes in it. */
let axis = 0;
let dir = 0;
let u = 0;
let w = 0;

/** Works out how the sheet's edge bends at its vertex (r, t), one round which a point is gone. `cell`: the drawn cell's place in the world. */
function bend(b: CarvedBreak, cell: readonly number[], r: number, t: number): void {
  const E = BREAK_STEPS;
  const k = r * DUALS + t;
  const at = [0, 0, 0];
  at[axis] = dir > 0 ? E - 1 : -1;
  at[u] = r - 1;
  at[w] = t - 1;
  const o = dualAt(b, at[0]!, at[1]!, at[2]!);
  // Toward what is gone of the four points round it.
  let toU = 0, toW = 0, held = false;
  for (let q = 0; q < 4; q++) {
    const v = value[OWN_POINT + at[0]! * POINT_STRIDE[0] + at[1]! * POINT_STRIDE[1] + at[2]! * POINT_STRIDE[2] + (dir > 0 ? 0 : POINT_STRIDE[axis]!) + (q & 1) * POINT_STRIDE[u]! + (q >> 1) * POINT_STRIDE[w]!]!;
    if (v === 0) held = true;
    if (v >= 0) continue;
    toU += (q & 1) * 2 - 1;
    toW += (q >> 1) * 2 - 1;
  }
  const l = Math.sqrt(toU * toU + toW * toW);
  const place = [0, 1, 2].map((a) => cell[a]! * E + at[a]! + 1) as [number, number, number];
  const side = axis * 2 + (dir > 0 ? 1 : 0);
  const random = (n: number): number => latticeHash4(place[0], place[1], place[2], SEED + side * 8 + n) / 4294967296;
  const noise = (waves: number, n: number): number => valueNoise01((place[0] * waves) / E, (place[2] * waves) / E, SEED + 64 + side * 8 + n, (place[1] * waves) / E);
  torn[k] = 1;
  let length = 0, first = 0, second = 0;
  if (l > 0 && !held) {
    const long = noise(LONG_WAVES, 0);
    if (random(0) >= 0.42 - 0.3 * long) length = 0.06 + (0.1 + 0.62 * long * long) * (0.3 + 0.7 * random(1));
    first = 0.15 + 0.75 * noise(BEND_WAVES, 1) + 0.35 * random(2);
    second = first + 0.2 + 0.95 * random(3);
  }
  const S = POSITION_STEPS_PER_CELL;
  reach[k] = length * S;
  if (length > 0) dual[o + axis]! += dir * Math.round(FLARE * S * Math.min(1, length * 4));
  const gu = l > 0 ? toU / l : 0, gw = l > 0 ? toW / l : 0;
  /** `along` toward the hole and `off` the wall, from a vertex. */
  const move = (post: number, from: number, along: number, off: number): void => {
    const p = (k * POSTS + post) * 3, q = (k * POSTS + from) * 3;
    posts[p + axis] = posts[q + axis]! + Math.round(dir * off * S);
    posts[p + u] = posts[q + u]! + Math.round(gu * along * S);
    posts[p + w] = posts[q + w]! + Math.round(gw * along * S);
  };
  const normal = (n: number, angle: number): void => {
    const p = (k * NORMALS + n) * 3;
    normals[p + axis] = dir * Math.cos(angle);
    normals[p + u] = -gu * Math.sin(angle);
    normals[p + w] = -gw * Math.sin(angle);
  };
  for (let a = 0; a < 3; a++) posts[k * POSTS * 3 + a] = dual[o + a]!;
  move(1, 0, Math.cos(first) * length * FOLD, Math.sin(first) * length * FOLD);
  move(3, 1, Math.cos(second) * length * (1 - FOLD), Math.sin(second) * length * (1 - FOLD));
  const thick = length > 0 ? THICK / S : 0;
  move(2, 1, Math.sin(first) * thick, -Math.cos(first) * thick);
  normal(0, length > 0 ? first * 0.5 : 0);
  normal(1, (first + second) / 2);
  normal(2, second);
}

/** Writes post `post` of the torn vertex `k`, with its normal `n`, on the sheet's outer side or its inner one (`crack` {@link SURFACE_INSIDE}). */
function putPost(k: number, post: number, n: number, crack: number, alone: boolean): number {
  const p = (k * POSTS + post) * 3, q = (k * NORMALS + n) * 3;
  const way = crack === SURFACE_INSIDE ? -1 : 1;
  return out.vertex(corner[0]! + posts[p]!, corner[1]! + posts[p + 1]!, corner[2]! + posts[p + 2]!, way * normals[q]!, way * normals[q + 1]!, way * normals[q + 2]!, crack, alone ? corner : null);
}

/** The flap from the stretch of edge between torn vertices `ka` and `kb`, in the order the sheet's own polygon has them seen from outside. */
function flap(ka: number, kb: number): void {
  if (reach[ka] === 0 && reach[kb] === 0) return;
  for (const crack of [0, SURFACE_INSIDE]) {
    const inner = crack === SURFACE_INSIDE;
    const fold = inner ? 2 : 1;
    const triangle = (p: number, q: number, r: number): void => (inner ? out.triangle(p, r, q) : out.triangle(p, q, r));
    const a0 = putPost(ka, 0, 0, crack, true), b0 = putPost(kb, 0, 0, crack, true);
    // Where a slit ends the flap runs out to a point.
    const a1 = reach[ka] === 0 ? a0 : putPost(ka, fold, 1, crack, true), b1 = reach[kb] === 0 ? b0 : putPost(kb, fold, 1, crack, true);
    if (a1 !== a0) triangle(a0, a1, b1);
    if (b1 !== b0) triangle(a0, b1, b0);
    const a2 = a1 === a0 ? a0 : putPost(ka, 3, 2, crack, true), b2 = b1 === b0 ? b0 : putPost(kb, 3, 2, crack, true);
    if (a2 !== a1) triangle(a1, a2, b2);
    if (b2 !== b1) triangle(a1, b2, b1);
  }
}

/** The vertices of the sheet written so far, by place in {@link dual}: on its outer side, and on its inner one. */
const outer = new Int32Array(DUALS ** 3);
const inner = new Int32Array(DUALS ** 3);

/** The sheet on the side of cell `i` the drawn axis and way name. */
function sheet(b: CarvedBreak, i: number, cell: readonly number[], crack: number): void {
  const E = BREAK_STEPS;
  loadSheet(b, i, axis, dir > 0 ? 1 : 0);
  const p0 = OWN_POINT + (dir > 0 ? (E - 1) * POINT_STRIDE[axis]! : 0);
  const at = (r: number, t: number): number => value[p0 + r * POINT_STRIDE[u]! + t * POINT_STRIDE[w]!]!;
  torn.fill(0);
  for (let r = 0; r <= E; r++) for (let t = 0; t <= E; t++) if (at(r, t) < 0 || at(r - 1, t) < 0 || at(r, t - 1) < 0 || at(r - 1, t - 1) < 0) bend(b, cell, r, t);
  /** Writes the vertex at `o` of {@link dual} on one side of the sheet: a torn one is on both. */
  const vertex = (o: number, crackByte: number): number => {
    const x = Math.floor(o / 3 / PLACES), y = (o / 3) % DUALS, z = Math.floor(o / 3 / DUALS) % DUALS;
    const spot = [x, y, z];
    const k = spot[u]! * DUALS + spot[w]!;
    const inside = crackByte === SURFACE_INSIDE;
    if (torn[k] === 1) return putPost(k, 0, 0, crackByte, inside || owned);
    const way = inside ? -dir : dir, behind = inside && !sheetEnds(spot[u]!, spot[w]!) ? dir * THICK : 0;
    return out.vertex(corner[0]! + dual[o]! - (axis === 0 ? behind : 0), corner[1]! + dual[o + 1]! - (axis === 1 ? behind : 0), corner[2]! + dual[o + 2]! - (axis === 2 ? behind : 0), axis === 0 ? way : 0, axis === 1 ? way : 0, axis === 2 ? way : 0, crackByte, inside || owned ? corner : null);
  };
  outer.fill(-1);
  inner.fill(-1);
  const once = (to: Int32Array, o: number, crackByte: number): number => (to[o / 3]! < 0 ? (to[o / 3] = vertex(o, crackByte)) : to[o / 3]!);
  flatFace(b, i, axis, dir, (ring) => {
    for (let k = 1; k + 1 < ring.length; k++) {
      out.triangle(once(outer, ring[0]!, crack), once(outer, ring[k]!, crack), once(outer, ring[k + 1]!, crack));
      out.triangle(once(inner, ring[0]!, SURFACE_INSIDE), once(inner, ring[k + 1]!, SURFACE_INSIDE), once(inner, ring[k]!, SURFACE_INSIDE));
    }
  });
  // Each stretch of edge between a square that stands and one that is gone, along the standing one's outline.
  const stretch = (r0: number, t0: number, r1: number, t1: number): void => (dir > 0 ? flap(r0 * DUALS + t0, r1 * DUALS + t1) : flap(r1 * DUALS + t1, r0 * DUALS + t0));
  for (let r = 0; r < E; r++) for (let t = 0; t < E; t++) {
    if (at(r, t) <= 0) continue;
    if (at(r, t - 1) < 0) stretch(r, t, r + 1, t);
    if (at(r + 1, t) < 0) stretch(r + 1, t, r + 1, t + 1);
    if (at(r, t + 1) < 0) stretch(r + 1, t + 1, r, t + 1);
    if (at(r - 1, t) < 0) stretch(r, t + 1, r, t);
  }
}

/** The sheets left of cut cell `i` (break-cell.ts has been told where it is), its outer faces with crack byte `crack`. */
export function sheetsOfCell(b: CarvedBreak, i: number, crack: number): void {
  const sheets = b.sheets[b.slots[i]! - 1]!;
  const cell = [0, 1, 2].map((a) => corner[a]! / POSITION_STEPS_PER_CELL + b.origin[a]!);
  for (axis = 0; axis < 3; axis++) for (dir = -1; dir <= 1; dir += 2) {
    if (!sheetOn(sheets, axis, dir > 0 ? 1 : 0)) continue;
    u = (axis + 1) % 3;
    w = (axis + 2) % 3;
    sheet(b, i, cell, crack);
  }
}
