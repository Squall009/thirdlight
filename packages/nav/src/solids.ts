/**
 * What a level is made of, as its floors are read from it: every body's shape
 * cut into convex pieces, triangles and ground fields that stand where the
 * body stands in the world.
 *
 * Round things become twelve-sided ones: a walker keeps a hand's width off
 * them anyway. A ball's and a capsule's top is no floor.
 */

import { STRETCH, whole } from './work';

export interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
export interface Turn extends Point {
  readonly w: number;
}

/** One shape of a body (metres, in the body's own frame; a capsule and a cylinder stand along their Y). */
export type SolidForm =
  | { readonly type: 'box'; readonly hx: number; readonly hy: number; readonly hz: number }
  | { readonly type: 'sphere'; readonly radius: number }
  | { readonly type: 'capsule'; readonly radius: number; readonly halfHeight: number }
  | { readonly type: 'cylinder'; readonly radius: number; readonly halfHeight: number }
  /** The hull of flat [x, y, z, …] points. */
  | { readonly type: 'convex'; readonly points: ArrayLike<number> }
  /** Triangles over flat points. `oriented`: counter-clockwise seen from outside, so what is behind them is solid. */
  | { readonly type: 'mesh'; readonly vertices: ArrayLike<number>; readonly indices: ArrayLike<number>; readonly oriented?: boolean }
  /** Ground: heights column by column from the lowest x, each from the lowest z; a cell is split from (+x, lowest z) to (lowest x, +z). */
  | { readonly type: 'heightfield'; readonly cellsX: number; readonly cellsZ: number; readonly cellX: number; readonly cellZ: number; readonly heights: ArrayLike<number> };

export type SolidShape = SolidForm | { readonly type: 'compound'; readonly parts: readonly { readonly shape: SolidForm; readonly position: Point; readonly rotation: Turn }[] };

/** A body that holds whoever walks: it is stood on and walked round. */
export interface Solid {
  readonly id: string;
  readonly shape: SolidShape;
  readonly position: Point;
  readonly rotation: Turn;
  /** The steepest part of it that is walked on, in radians, where that is less than elsewhere. */
  readonly maxSlope?: number;
  /** It holds only what stands on it: passed from below and from the sides. */
  readonly oneWay?: boolean;
}

/** The box round something: from above (x, z), and with its heights. */
export interface PlanBox {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}
export interface Box extends PlanBox {
  minY: number;
  maxY: number;
}

export interface ConvexPiece extends Box {
  readonly kind: 'convex';
  /** Its sides, outward: nx, ny, nz, d each (inside: n · p ≤ d). */
  readonly planes: Float64Array;
  /** Its corners, x, y, z each, and which two share an edge. */
  readonly corners: Float64Array;
  readonly edges: Uint16Array;
  /** Its outline from above, counter-clockwise from +x toward +z: x, z each. */
  readonly outline: Float64Array;
  /** Cut at any height it looks like its outline (an upright box, a pillar). */
  readonly straight: boolean;
  /** Its top may be a floor. */
  readonly floor: boolean;
}

export interface TrianglePiece extends Box {
  readonly kind: 'triangles';
  /** Nine numbers each. */
  readonly corners: Float64Array;
  readonly oriented: boolean;
}

export interface FieldPiece extends Box {
  readonly kind: 'field';
  /** Where its first height stands. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly cellsX: number;
  readonly cellsZ: number;
  readonly cellX: number;
  readonly cellZ: number;
  readonly heights: ArrayLike<number>;
}

export type Piece = ConvexPiece | TrianglePiece | FieldPiece;

/** The sides of what stands for something round. */
const ROUND = 12;
/** Its corners stand this much further out, so it is as big as the round it stands for. */
const ROUND_OUT = 2 / (1 + Math.cos(Math.PI / ROUND));
/** Two numbers of a hull's planes that differ by less than this are one. */
const SAME = 1e-5;

const emptyBox = (): Box => ({ minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });

function take(b: Box, x: number, y: number, z: number): void {
  if (x < b.minX) b.minX = x;
  if (x > b.maxX) b.maxX = x;
  if (y < b.minY) b.minY = y;
  if (y > b.maxY) b.maxY = y;
  if (z < b.minZ) b.minZ = z;
  if (z > b.maxZ) b.maxZ = z;
}

/** Where a frame stands and how it is turned: its axes as columns, then its origin. */
type Frame = readonly [number, number, number, number, number, number, number, number, number, number, number, number];

function frameOf(p: Point, q: Turn): Frame {
  const { x, y, z, w } = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    p.x, p.y, p.z,
  ];
}

/** `inner` placed in `outer`. */
function within(outer: Frame, inner: Frame): Frame {
  const o = outer;
  const i = inner;
  const at = (r: number, x: number, y: number, z: number): number => o[r * 3]! * x + o[r * 3 + 1]! * y + o[r * 3 + 2]! * z;
  return [
    at(0, i[0], i[3], i[6]), at(0, i[1], i[4], i[7]), at(0, i[2], i[5], i[8]),
    at(1, i[0], i[3], i[6]), at(1, i[1], i[4], i[7]), at(1, i[2], i[5], i[8]),
    at(2, i[0], i[3], i[6]), at(2, i[1], i[4], i[7]), at(2, i[2], i[5], i[8]),
    at(0, i[9], i[10], i[11]) + o[9], at(1, i[9], i[10], i[11]) + o[10], at(2, i[9], i[10], i[11]) + o[11],
  ];
}

/** Flat points of a frame, in the world. */
function placed(points: ArrayLike<number>, f: Frame): Float64Array {
  const out = new Float64Array(points.length);
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i]!;
    const y = points[i + 1]!;
    const z = points[i + 2]!;
    out[i] = f[0] * x + f[1] * y + f[2] * z + f[9];
    out[i + 1] = f[3] * x + f[4] * y + f[5] * z + f[10];
    out[i + 2] = f[6] * x + f[7] * y + f[8] * z + f[11];
  }
  return out;
}

// ---- outlines ------------------------------------------------------------------------------

/** Which of some points of a plane (two numbers each) are its outline, in order: the first number's way turned toward the second's. None on a straight side. */
function ringOf(points: ArrayLike<number>): number[] {
  const order = Array.from({ length: points.length >> 1 }, (_, i) => i).sort((a, b) => points[a * 2]! - points[b * 2]! || points[a * 2 + 1]! - points[b * 2 + 1]!);
  const turn = (a: number, b: number, c: number): number => (points[b * 2]! - points[a * 2]!) * (points[c * 2 + 1]! - points[a * 2 + 1]!) - (points[b * 2 + 1]! - points[a * 2 + 1]!) * (points[c * 2]! - points[a * 2]!);
  const half = (list: readonly number[]): number[] => {
    const out: number[] = [];
    for (const i of list) {
      while (out.length >= 2 && turn(out[out.length - 2]!, out[out.length - 1]!, i) <= 1e-9) out.pop();
      out.push(i);
    }
    out.pop();
    return out;
  };
  const ring = [...half(order), ...half([...order].reverse())];
  return ring.length > 0 ? ring : order.slice(0, 1);
}

/** The outline of points seen from above (x, z each), from +x toward +z round. */
export function outlineOf(points: ArrayLike<number>): Float64Array {
  const ring = ringOf(points);
  const out = new Float64Array(ring.length * 2);
  ring.forEach((i, k) => {
    out[k * 2] = points[i * 2]!;
    out[k * 2 + 1] = points[i * 2 + 1]!;
  });
  return out;
}

/** The point of an outline (or inside it) nearest to somewhere: {@link nearestOn} writes it here. */
export const nearestPoint = { x: 0, z: 0 };

/** How far (squared, m²) a place is from an outline of `n` corners, listed either way round; 0 inside. The nearest point goes to {@link nearestPoint}. */
export function nearestOn(outline: ArrayLike<number>, n: number, x: number, z: number): number {
  let best = Infinity;
  let left = n > 2;
  let right = left;
  for (let i = 0; i < n; i += 1) {
    const j = i + 1 === n ? 0 : i + 1;
    const ax = outline[i * 2]!;
    const az = outline[i * 2 + 1]!;
    const ex = outline[j * 2]! - ax;
    const ez = outline[j * 2 + 1]! - az;
    const px = x - ax;
    const pz = z - az;
    const side = ex * pz - ez * px;
    if (side < 0) left = false;
    else if (side > 0) right = false;
    const len = ex * ex + ez * ez;
    let t = len > 0 ? (px * ex + pz * ez) / len : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + ex * t;
    const qz = az + ez * t;
    const d = (x - qx) * (x - qx) + (z - qz) * (z - qz);
    if (d < best) {
      best = d;
      nearestPoint.x = qx;
      nearestPoint.z = qz;
    }
  }
  // A point on both sides of nothing (an outline without width) is on none.
  if (left === right) return best;
  nearestPoint.x = x;
  nearestPoint.z = z;
  return 0;
}

// ---- convex pieces -------------------------------------------------------------------------

function convexPiece(corners: Float64Array, planes: readonly number[], edges: readonly number[], floor: boolean): ConvexPiece {
  const box = emptyBox();
  const flat: number[] = [];
  for (let i = 0; i < corners.length; i += 3) {
    take(box, corners[i]!, corners[i + 1]!, corners[i + 2]!);
    flat.push(corners[i]!, corners[i + 2]!);
  }
  let straight = true;
  for (let i = 1; i < planes.length; i += 4) {
    const up = Math.abs(planes[i]!);
    if (up > 1e-6 && up < 1 - 1e-6) straight = false;
  }
  return { kind: 'convex', ...box, planes: Float64Array.from(planes), corners, edges: Uint16Array.from(edges), outline: outlineOf(flat), straight, floor };
}

/** A shape whose top and bottom are alike: `ring` corners (x, z each) from −half to half along Y. */
function prism(ring: readonly (readonly [number, number])[], half: number, f: Frame, floor: boolean): ConvexPiece {
  const n = ring.length;
  const corners = placed(ring.flatMap(([x, z]) => [x, -half, z, x, half, z]), f);
  const planes: number[] = [];
  const edges: number[] = [];
  /** A side through a corner, its way out given in the shape's frame. */
  const side = (nx: number, ny: number, nz: number, corner: number): void => {
    const x = f[0] * nx + f[1] * ny + f[2] * nz;
    const y = f[3] * nx + f[4] * ny + f[5] * nz;
    const z = f[6] * nx + f[7] * ny + f[8] * nz;
    planes.push(x, y, z, x * corners[corner * 3]! + y * corners[corner * 3 + 1]! + z * corners[corner * 3 + 2]!);
  };
  side(0, -1, 0, 0);
  side(0, 1, 0, 1);
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const [ax, az] = ring[i]!;
    const [bx, bz] = ring[j]!;
    const len = Math.hypot(bx - ax, bz - az);
    side((bz - az) / len, 0, -(bx - ax) / len, i * 2);
    edges.push(i * 2, i * 2 + 1, i * 2, j * 2, i * 2 + 1, j * 2 + 1);
  }
  return convexPiece(corners, planes, edges, floor);
}

const round = (radius: number): (readonly [number, number])[] =>
  Array.from({ length: ROUND }, (_, i) => {
    const a = (i * 2 * Math.PI) / ROUND;
    return [radius * ROUND_OUT * Math.cos(a), radius * ROUND_OUT * Math.sin(a)] as const;
  });

/**
 * The hull of points (null: they span no volume). One of its sides is found
 * by trying, then it is walked round: over each edge of a side to the side
 * beyond, which holds every point that is flat on it (four and more on a box).
 */
export function hullPiece(points: Float64Array): ConvexPiece | null {
  const n = Math.floor(points.length / 3);
  // Seen from its first corner: far from the world's middle a difference of products would lose its last digits.
  const p = Float64Array.from({ length: n * 3 }, (_, i) => points[i]! - points[i % 3]!);
  const planes: number[] = [];
  /** Where in `p` a corner of each side is. */
  const cornerOf: number[] = [];
  const edges: number[] = [];
  const known = new Uint8Array(n * n);
  const open: { from: number; to: number; side: number }[] = [];

  /** The side three points lie on: every other point is on it or behind it (false: they lie on none). */
  const side = (a: number, b: number, c: number): boolean => {
    const [ux, uy, uz] = [p[b * 3]! - p[a * 3]!, p[b * 3 + 1]! - p[a * 3 + 1]!, p[b * 3 + 2]! - p[a * 3 + 2]!];
    const [vx, vy, vz] = [p[c * 3]! - p[a * 3]!, p[c * 3 + 1]! - p[a * 3 + 1]!, p[c * 3 + 2]! - p[a * 3 + 2]!];
    let [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-10) return false;
    let way = 0;
    const on: number[] = [];
    for (let i = 0; i < n; i += 1) {
      const off = (nx * (p[i * 3]! - p[a * 3]!) + ny * (p[i * 3 + 1]! - p[a * 3 + 1]!) + nz * (p[i * 3 + 2]! - p[a * 3 + 2]!)) / len;
      if (Math.abs(off) <= SAME) on.push(i);
      else if (way === 0) way = Math.sign(off);
      else if (Math.sign(off) !== way) return false;
    }
    if (way === 0) return false;
    [nx, ny, nz] = [(-way * nx) / len, (-way * ny) / len, (-way * nz) / len];
    /** How far a corner is over one of the sides already found. */
    const over = (i: number, k: number): number => planes[k]! * (p[i * 3]! - p[cornerOf[k >> 2]!]!) + planes[k + 1]! * (p[i * 3 + 1]! - p[cornerOf[k >> 2]! + 1]!) + planes[k + 2]! * (p[i * 3 + 2]! - p[cornerOf[k >> 2]! + 2]!);
    for (let k = 0; k < planes.length; k += 4) if (nx * planes[k]! + ny * planes[k + 1]! + nz * planes[k + 2]! > 0.9 && [a, b, c].every((i) => Math.abs(over(i, k)) <= 2 * SAME)) return true;
    cornerOf.push(a * 3);
    planes.push(nx, ny, nz, nx * points[a * 3]! + ny * points[a * 3 + 1]! + nz * points[a * 3 + 2]!);
    const l = Math.hypot(ux, uy, uz);
    const [tx, ty, tz] = [(ny * uz - nz * uy) / l, (nz * ux - nx * uz) / l, (nx * uy - ny * ux) / l];
    const flat = on.flatMap((i) => [(p[i * 3]! * ux + p[i * 3 + 1]! * uy + p[i * 3 + 2]! * uz) / l, p[i * 3]! * tx + p[i * 3 + 1]! * ty + p[i * 3 + 2]! * tz]);
    const ring = ringOf(flat).map((i) => on[i]!);
    ring.forEach((from, i) => {
      const to = ring[(i + 1) % ring.length]!;
      if (known[to * n + from] === 0 && known[from * n + to] === 0) edges.push(from, to);
      known[from * n + to] = 1;
      open.push({ from, to, side: planes.length - 4 });
    });
    return true;
  };

  // A corner that is on the hull for sure, and any side it belongs to.
  let first = 0;
  for (let i = 1; i < n; i += 1) if ((p[i * 3]! - p[first * 3]! || p[i * 3 + 1]! - p[first * 3 + 1]! || p[i * 3 + 2]! - p[first * 3 + 2]!) < 0) first = i;
  for (let b = 0; b < n && planes.length === 0; b += 1) for (let c = b + 1; c < n && planes.length === 0; c += 1) side(first, b, c);

  for (let e = open.pop(); e !== undefined && planes.length < n * 16; e = open.pop()) {
    if (known[e.to * n + e.from] === 1) continue;
    const [nx, ny, nz] = [planes[e.side]!, planes[e.side + 1]!, planes[e.side + 2]!];
    const [ax, ay, az] = [p[e.from * 3]!, p[e.from * 3 + 1]!, p[e.from * 3 + 2]!];
    const [dx, dy, dz] = [p[e.to * 3]! - ax, p[e.to * 3 + 1]! - ay, p[e.to * 3 + 2]! - az];
    const [ox, oy, oz] = [dy * nz - dz * ny, dz * nx - dx * nz, dx * ny - dy * nx];
    // The side beyond an edge bends the least: it goes through the point that is furthest out for how far behind it is.
    let next = -1;
    let best = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const [x, y, z] = [p[i * 3]! - ax, p[i * 3 + 1]! - ay, p[i * 3 + 2]! - az];
      const behind = -(x * nx + y * ny + z * nz);
      if (behind <= SAME) continue;
      const out = (x * ox + y * oy + z * oz) / behind;
      if (out <= best) continue;
      best = out;
      next = i;
    }
    if (next !== -1) side(e.from, e.to, next);
  }
  // Points a hair off a side can leave one out: then every three are tried.
  for (let e = 0; e < edges.length; e += 2) {
    if (known[edges[e]! * n + edges[e + 1]!] === 1 && known[edges[e + 1]! * n + edges[e]!] === 1) continue;
    for (let a = 0; a < n; a += 1) for (let b = a + 1; b < n; b += 1) for (let c = b + 1; c < n; c += 1) side(a, b, c);
    break;
  }
  return planes.length < 16 ? null : convexPiece(points, planes, edges, true);
}

// ---- triangles and ground ------------------------------------------------------------------

function* trianglePiece(vertices: ArrayLike<number>, indices: ArrayLike<number>, oriented: boolean, f: Frame): Generator<number, TrianglePiece> {
  const at = placed(vertices, f);
  yield vertices.length;
  const corners = new Float64Array(indices.length * 3);
  const box = emptyBox();
  for (let i = 0; i < indices.length; i += 1) {
    if (i % STRETCH === STRETCH - 1) yield STRETCH * 3;
    const v = indices[i]! * 3;
    for (let k = 0; k < 3; k += 1) corners[i * 3 + k] = at[v + k]!;
    take(box, at[v]!, at[v + 1]!, at[v + 2]!);
  }
  return { kind: 'triangles', ...box, corners, oriented };
}

function* fieldPiece(s: Extract<SolidForm, { type: 'heightfield' }>, f: Frame): Generator<number, Piece> {
  const level = f[0] > 1 - 1e-9 && f[4] > 1 - 1e-9;
  if (level) {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < s.heights.length; i += 1) {
      const h = s.heights[i]!;
      if (h < low) low = h;
      if (h > high) high = h;
    }
    yield s.heights.length;
    return { kind: 'field', x: f[9], y: f[10], z: f[11], cellsX: s.cellsX, cellsZ: s.cellsZ, cellX: s.cellX, cellZ: s.cellZ, heights: s.heights, minX: f[9], minZ: f[11], maxX: f[9] + s.cellsX * s.cellX, maxZ: f[11] + s.cellsZ * s.cellZ, minY: f[10] + low, maxY: f[10] + high };
  }
  const deep = s.cellsZ + 1;
  const vertices = new Float64Array((s.cellsX + 1) * deep * 3);
  const indices: number[] = [];
  for (let i = 0; i <= s.cellsX; i += 1) {
    for (let k = 0; k <= s.cellsZ; k += 1) {
      const v = i * deep + k;
      vertices.set([i * s.cellX, s.heights[v]!, k * s.cellZ], v * 3);
      if (i < s.cellsX && k < s.cellsZ) indices.push(v, v + 1, v + deep, v + deep, v + 1, v + deep + 1);
    }
  }
  return yield* trianglePiece(vertices, indices, true, f);
}

/** The pieces of a body, where it stands; every value it yields is the work done since the last. */
export function* piecesOf(solid: Solid): Generator<number, Piece[]> {
  const out: Piece[] = [];
  function* add(s: SolidForm, f: Frame): Generator<number, void> {
    switch (s.type) {
      case 'box':
        out.push(prism([[-s.hx, -s.hz], [s.hx, -s.hz], [s.hx, s.hz], [-s.hx, s.hz]], s.hy, f, true));
        break;
      case 'cylinder':
        out.push(prism(round(s.radius), s.halfHeight, f, true));
        break;
      case 'capsule':
        out.push(prism(round(s.radius), s.halfHeight + s.radius, f, false));
        break;
      case 'sphere':
        out.push(prism(round(s.radius), s.radius, [1, 0, 0, 0, 1, 0, 0, 0, 1, f[9], f[10], f[11]], false));
        break;
      case 'convex': {
        const hull = hullPiece(placed(s.points, f));
        if (hull !== null) out.push(hull);
        yield (s.points.length / 3) ** 2;
        break;
      }
      case 'mesh':
        out.push(yield* trianglePiece(s.vertices, s.indices, s.oriented === true, f));
        break;
      default:
        out.push(yield* fieldPiece(s, f));
    }
    yield 100;
  }
  const frame = frameOf(solid.position, solid.rotation);
  if (solid.shape.type === 'compound') for (const p of solid.shape.parts) yield* add(p.shape, within(frame, frameOf(p.position, p.rotation)));
  else yield* add(solid.shape, frame);
  return out;
}

/** What a body that turns on the spot takes up: the upright round it sweeps about the place it stands at. */
export function roundOf(solid: Solid): Solid {
  const { x, z } = solid.position;
  let [far, low, high] = [0, Infinity, -Infinity];
  for (const p of whole(piecesOf(solid))) {
    low = Math.min(low, p.minY);
    high = Math.max(high, p.maxY);
    if (p.kind === 'field') far = Math.max(far, Math.hypot(Math.max(x - p.minX, p.maxX - x), Math.max(z - p.minZ, p.maxZ - z)));
    else for (let i = 0; i < p.corners.length; i += 3) far = Math.max(far, Math.hypot(p.corners[i]! - x, p.corners[i + 2]! - z));
  }
  return { ...solid, shape: { type: 'cylinder', radius: far, halfHeight: Math.max(0, high - low) / 2 }, position: { x, y: (low + high) / 2, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
}

/** The box round a body from above, without cutting it into pieces. */
export function planBoxOf(solid: Solid): PlanBox {
  const box: PlanBox = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  const grow = (x: number, z: number, rx: number, rz: number): void => {
    box.minX = Math.min(box.minX, x - rx);
    box.maxX = Math.max(box.maxX, x + rx);
    box.minZ = Math.min(box.minZ, z - rz);
    box.maxZ = Math.max(box.maxZ, z + rz);
  };
  /** A box of the shape's frame round (cx, cy, cz). */
  const half = (f: Frame, hx: number, hy: number, hz: number, cx = 0, cy = 0, cz = 0): void => grow(
    f[0] * cx + f[1] * cy + f[2] * cz + f[9], f[6] * cx + f[7] * cy + f[8] * cz + f[11],
    Math.abs(f[0]) * hx + Math.abs(f[1]) * hy + Math.abs(f[2]) * hz, Math.abs(f[6]) * hx + Math.abs(f[7]) * hy + Math.abs(f[8]) * hz,
  );
  const add = (s: SolidForm, f: Frame): void => {
    switch (s.type) {
      case 'box':
        half(f, s.hx, s.hy, s.hz);
        break;
      case 'cylinder':
      case 'capsule': {
        const r = s.radius * ROUND_OUT;
        half(f, r, s.halfHeight + (s.type === 'capsule' ? s.radius : 0), r);
        break;
      }
      case 'sphere':
        grow(f[9], f[11], s.radius * ROUND_OUT, s.radius * ROUND_OUT);
        break;
      case 'convex':
      case 'mesh': {
        const p = s.type === 'convex' ? s.points : s.vertices;
        for (let i = 0; i + 2 < p.length; i += 3) grow(f[0] * p[i]! + f[1] * p[i + 1]! + f[2] * p[i + 2]! + f[9], f[6] * p[i]! + f[7] * p[i + 1]! + f[8] * p[i + 2]! + f[11], 0, 0);
        break;
      }
      default: {
        let low = Infinity;
        let high = -Infinity;
        for (let i = 0; i < s.heights.length; i += 1) {
          low = Math.min(low, s.heights[i]!);
          high = Math.max(high, s.heights[i]!);
        }
        const [w, d] = [(s.cellsX * s.cellX) / 2, (s.cellsZ * s.cellZ) / 2];
        half(f, w, (high - low) / 2, d, w, (high + low) / 2, d);
      }
    }
  };
  const frame = frameOf(solid.position, solid.rotation);
  if (solid.shape.type === 'compound') for (const p of solid.shape.parts) add(p.shape, within(frame, frameOf(p.position, p.rotation)));
  else add(solid.shape, frame);
  return box;
}
