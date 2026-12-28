/**
 * The flat faces of a cut cell (break-surface.ts, break-sheets.ts): what is
 * left of its side toward a cell the break does not run on into, as polygons
 * on the vertices between the break's points (break-cell.ts). The squares of
 * the side the break does not touch are merged into rectangles.
 *
 * No T-junctions: an edge of a cell the break comes near ({@link edgeSplit})
 * is split at its quarter points in every face that has it, any other in
 * none; inside a face a rectangle's side takes every point another polygon
 * has a corner at.
 */
import { BREAK_STEPS, type CarvedBreak } from './carved-break';
import { dual, dualAt, DUALS, OWN_POINT, POINT_STRIDE, value, WIDE } from './break-cell';

/** Draws one polygon of a face: its vertices (offsets in `dual`), counter-clockwise from outside, a fan from the first. */
export type Fan = (ring: readonly number[]) => void;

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
/** One polygon's vertices: offsets in {@link dual}, counter-clockwise from outside. */
const ring: number[] = [];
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

/** Hands the ring to `fan`, from the corner that folds none of it and leaves the fewest triangles without area (those only close a side against the points on it). */
function drawRing(fan: Fan): void {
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
  for (; from > 0; from--) ring.push(ring.shift()!);
  fan(ring);
}

/** Draws the face's rectangle (r0, t0) … (r1, t1) with every marked point on its sides. */
function drawRect(b: CarvedBreak, r0: number, t0: number, r1: number, t1: number, fan: Fan): void {
  ring.length = 0;
  const marked = (r: number, t: number): boolean => marks[r * DUALS + t] === 1;
  for (let r = r0; r < r1; r++) if (r === r0 || marked(r, t0)) addPoint(b, r, t0);
  for (let t = t0; t < t1; t++) if (t === t0 || marked(r1, t)) addPoint(b, r1, t);
  for (let r = r1; r > r0; r--) if (r === r1 || marked(r, t1)) addPoint(b, r, t1);
  for (let t = t1; t > t0; t--) if (t === t1 || marked(r0, t)) addPoint(b, r0, t);
  drawRing(fan);
}

const rects: number[] = [];
const lost = new Uint8Array(WIDE * WIDE);

/** The flat face of the loaded cell `i` toward the cell along ±`axis`, which the break does not run on into. */
export function flatFace(b: CarvedBreak, i: number, axis: number, dir: number, fan: Fan): void {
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
  for (let k = 0; k < rects.length; k += 4) drawRect(b, rects[k]!, rects[k + 1]!, rects[k + 2]!, rects[k + 3]!, fan);
  for (let k = 0; k < E * E; k++) if (((touched >>> k) & 1) === 1) drawRect(b, Math.floor(k / E), k % E, Math.floor(k / E) + 1, (k % E) + 1, fan);
}
