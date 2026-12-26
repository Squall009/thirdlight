/**
 * How much of a loose body lies under a flat surface, and where the middle of
 * that part is: what a fluid lifts, and at which point.
 *
 * Each of its colliders is a closed skin of triangles in the body's own frame
 * (a ball is worked out as one). Cut off at the surface, the skin and the cut
 * enclose what is under; with the point the volumes are measured from lying on
 * the surface, the cut itself adds nothing and need not be built. The answer is
 * exact for boxes and hulls and has no steps in it, so a crate finds its level
 * and a barrel rolls on the water without preferring a side to lie on.
 */
import type { PhysicsVec3 } from '@thirdlight/runtime';
import * as RAPIER from '@dimforge/rapier3d-compat';

/** The flat sides of a barrel's or a capsule's skin, and the rings of a round end. */
const SIDES = 24;
const END_RINGS = 3;

/** A closed skin, its corners from the body's centre of mass in the body's frame. */
interface Skin {
  readonly corners: Float64Array;
  /** Three corners a triangle, outward side counter-clockwise. */
  readonly faces: Uint32Array;
  /** What the true shape holds for each m³ the skin does. */
  readonly fill: number;
  /** m³, and its middle (what a skin all under gives without being cut). */
  readonly volume: number;
  readonly middle: PhysicsVec3;
}

interface Ball {
  readonly at: PhysicsVec3;
  readonly radius: number;
  readonly volume: number;
}

/** What is under the surface. */
export interface Under {
  /** m³. */
  volume: number;
  /** Its middle, from the centre of mass in the body's frame. */
  readonly at: PhysicsVec3;
  /** m²: how large a hole the body makes in the surface. */
  cut: number;
  /** m: how far its lowest point is from the surface, away from the surface's upper side (below 0: all of it is over the surface). */
  deepest: number;
}

export interface WetShape {
  readonly skins: readonly Skin[];
  readonly balls: readonly Ball[];
  /** m³: all of it. */
  readonly volume: number;
  /** m: how long, high and wide it is along the axes of its frame. */
  readonly size: PhysicsVec3;
  /** m: how far it reaches from its centre of mass. */
  readonly reach: number;
  /** The axes of its frame it is round about: turning about one moves nothing out of its way. */
  readonly round: { readonly x: boolean; readonly y: boolean; readonly z: boolean };
}

/** Rotate a vector by a unit quaternion. */
export function turned(q: Readonly<RAPIER.Rotation>, v: Readonly<PhysicsVec3>): PhysicsVec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return { x: v.x + q.w * tx + (q.y * tz - q.z * ty), y: v.y + q.w * ty + (q.z * tx - q.x * tz), z: v.z + q.w * tz + (q.x * ty - q.y * tx) };
}

/** A closed skin round the Y axis through rings of a radius and a height, from the bottom up; the first and the last close it (a point, or a flat end). */
function lathe(rings: readonly (readonly [radius: number, y: number])[]): { corners: number[]; faces: number[] } {
  const corners: number[] = [];
  const faces: number[] = [];
  /** The first corner of each ring. */
  const starts: number[] = [];
  const wide = (k: number): number => (rings[k]![0] > 0 ? SIDES : 1);
  rings.forEach(([radius, y], k) => {
    starts.push(corners.length / 3);
    for (let i = 0; i < wide(k); i += 1) {
      const a = (2 * Math.PI * i) / SIDES;
      corners.push(radius * Math.sin(a), y, radius * Math.cos(a));
    }
  });
  const corner = (k: number, i: number): number => starts[k]! + (wide(k) === 1 ? 0 : i % SIDES);
  for (let k = 0; k + 1 < rings.length; k += 1) {
    for (let i = 0; i < SIDES; i += 1) {
      const [a, b, c, d] = [corner(k, i), corner(k, i + 1), corner(k + 1, i), corner(k + 1, i + 1)];
      if (a !== b) faces.push(a, b, d);
      if (c !== d) faces.push(a, d, c);
    }
  }
  const last = rings.length - 1;
  for (let i = 1; i + 1 < SIDES; i += 1) {
    if (wide(0) > 1) faces.push(corner(0, 0), corner(0, i + 1), corner(0, i));
    if (wide(last) > 1) faces.push(corner(last, 0), corner(last, i), corner(last, i + 1));
  }
  return { corners, faces };
}

const BOX_CORNERS: readonly PhysicsVec3[] = Array.from({ length: 8 }, (_, i) => ({ x: i & 1 ? 1 : -1, y: i & 2 ? 1 : -1, z: i & 4 ? 1 : -1 }));
const BOX_FACES: readonly number[] = [0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6];

/** A collider's skin in its own frame (null: a ball, or a shape with no inside). */
function skinOf(c: RAPIER.Collider): { corners: ArrayLike<number>; faces: ArrayLike<number> } | null {
  switch (c.shape.type) {
    case RAPIER.ShapeType.Cuboid: {
      const h = c.halfExtents() ?? { x: 0, y: 0, z: 0 };
      return { corners: BOX_CORNERS.flatMap((p) => [p.x * h.x, p.y * h.y, p.z * h.z]), faces: BOX_FACES };
    }
    case RAPIER.ShapeType.Cylinder:
      return lathe([[c.radius(), -c.halfHeight()], [c.radius(), c.halfHeight()]]);
    case RAPIER.ShapeType.Capsule: {
      const [r, h] = [c.radius(), c.halfHeight()];
      const end = Array.from({ length: END_RINGS + 1 }, (_, i) => (i * Math.PI) / 2 / END_RINGS);
      const top = end.map((a, i) => [i === END_RINGS ? 0 : r * Math.cos(a), h + r * Math.sin(a)] as const);
      return lathe([...top.map(([w, y]) => [w, -y] as const).reverse(), ...top]);
    }
    case RAPIER.ShapeType.ConvexPolyhedron: {
      const faces = c.indices();
      return faces === undefined ? null : { corners: c.vertices(), faces };
    }
    default:
      return null;
  }
}

/** Six times the volume between a point `o` and the triangle a, b, c, all as offsets into `p` or numbers. */
const wedge = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number => ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

/** The shape of a body for `underOf`, from its colliders as they sit on it. */
export function wetShapeOf(body: RAPIER.RigidBody, colliders: readonly RAPIER.Collider[]): WetShape {
  const com = body.localCom();
  const skins: Skin[] = [];
  const balls: Ball[] = [];
  const low = { x: Infinity, y: Infinity, z: Infinity };
  const high = { x: -Infinity, y: -Infinity, z: -Infinity };
  let volume = 0;
  let reach = 0;
  const holds = (p: PhysicsVec3, r: number): void => {
    for (const k of ['x', 'y', 'z'] as const) {
      low[k] = Math.min(low[k], p[k] - r);
      high[k] = Math.max(high[k], p[k] + r);
    }
    reach = Math.max(reach, Math.hypot(p.x, p.y, p.z) + r);
  };
  for (const c of colliders) {
    const t = c.translationWrtParent() ?? { x: 0, y: 0, z: 0 };
    const q = c.rotationWrtParent() ?? { x: 0, y: 0, z: 0, w: 1 };
    const onBody = (v: PhysicsVec3): PhysicsVec3 => {
      const r = turned(q, v);
      return { x: r.x + t.x - com.x, y: r.y + t.y - com.y, z: r.z + t.z - com.z };
    };
    if (c.shape.type === RAPIER.ShapeType.Ball) {
      const ball = { at: onBody({ x: 0, y: 0, z: 0 }), radius: c.radius(), volume: c.volume() };
      balls.push(ball);
      holds(ball.at, ball.radius);
      volume += ball.volume;
      continue;
    }
    const made = skinOf(c);
    if (made === null) continue;
    const corners = new Float64Array(made.corners.length);
    for (let i = 0; i + 2 < corners.length; i += 3) {
      const p = onBody({ x: made.corners[i]!, y: made.corners[i + 1]!, z: made.corners[i + 2]! });
      corners.set([p.x, p.y, p.z], i);
      holds(p, 0);
    }
    const faces = Uint32Array.from(made.faces);
    let six = 0;
    const middle = { x: 0, y: 0, z: 0 };
    for (let i = 0; i + 2 < faces.length; i += 3) {
      const [a, b, d] = [faces[i]! * 3, faces[i + 1]! * 3, faces[i + 2]! * 3];
      const v = wedge(corners[a]!, corners[a + 1]!, corners[a + 2]!, corners[b]!, corners[b + 1]!, corners[b + 2]!, corners[d]!, corners[d + 1]!, corners[d + 2]!);
      six += v;
      middle.x += (v * (corners[a]! + corners[b]! + corners[d]!)) / 4;
      middle.y += (v * (corners[a + 1]! + corners[b + 1]! + corners[d + 1]!)) / 4;
      middle.z += (v * (corners[a + 2]! + corners[b + 2]! + corners[d + 2]!)) / 4;
    }
    if (!(six > 0)) continue;
    const own = c.volume();
    skins.push({ corners, faces, fill: own / (six / 6), volume: own, middle: { x: middle.x / six, y: middle.y / six, z: middle.z / six } });
    volume += own;
  }
  const none = !(volume > 0);
  const only = colliders.length === 1 ? colliders[0]! : null;
  const ball = only?.shape.type === RAPIER.ShapeType.Ball;
  const barrel = only !== null && (only.shape.type === RAPIER.ShapeType.Cylinder || only.shape.type === RAPIER.ShapeType.Capsule);
  const along = barrel ? turned(only.rotationWrtParent() ?? { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 1, z: 0 }) : null;
  const about = (k: 'x' | 'y' | 'z'): boolean => ball || (along !== null && Math.abs(along[k]) > 0.99);
  return {
    skins,
    balls,
    volume,
    size: none ? { x: 0, y: 0, z: 0 } : { x: high.x - low.x, y: high.y - low.y, z: high.z - low.z },
    reach,
    round: { x: about('x'), y: about('y'), z: about('z') },
  };
}

export const nothingUnder = (): Under => ({ volume: 0, at: { x: 0, y: 0, z: 0 }, cut: 0, deepest: -Infinity });

/** How high each corner of the skin at hand is over the surface (kept between calls: no corner list is made for each cut). */
let heights = new Float64Array(64);

/**
 * What of a shape is under a surface. In the body's frame: `n` is the unit
 * vector up out of the surface, and `depth` how far its centre of mass is
 * under it (below 0: over it).
 */
export function underOf(shape: WetShape, n: Readonly<PhysicsVec3>, depth: number, out: Under): Under {
  let volume = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  let cut = 0;
  let lowest = Infinity;
  const take = (v: number, atX: number, atY: number, atZ: number): void => {
    volume += v;
    x += v * atX;
    y += v * atY;
    z += v * atZ;
  };
  for (const b of shape.balls) {
    const over = n.x * b.at.x + n.y * b.at.y + n.z * b.at.z - depth;
    lowest = Math.min(lowest, over - b.radius);
    const s = Math.max(-1, Math.min(1, -over / b.radius));
    if (s === -1) continue;
    // The part of a ball a plane cuts off, and how far its middle is from the ball's.
    const off = (0.75 * b.radius * (1 - s) ** 2) / (2 - s);
    take(b.volume * (0.5 + 0.75 * s - 0.25 * s ** 3), b.at.x - n.x * off, b.at.y - n.y * off, b.at.z - n.z * off);
    cut += Math.PI * b.radius ** 2 * (1 - s * s);
  }
  for (const k of shape.skins) {
    const p = k.corners;
    const count = p.length / 3;
    if (heights.length < count) heights = new Float64Array(count);
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < count; i += 1) {
      const h = n.x * p[3 * i]! + n.y * p[3 * i + 1]! + n.z * p[3 * i + 2]! - depth;
      heights[i] = h;
      if (h < low) low = h;
      if (h > high) high = h;
    }
    lowest = Math.min(lowest, low);
    if (low >= 0) continue;
    if (high <= 0) {
      take(k.volume, k.middle.x, k.middle.y, k.middle.z);
      continue;
    }
    // Everything is measured from this point of the surface.
    const ox = n.x * depth;
    const oy = n.y * depth;
    const oz = n.z * depth;
    const face = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): void => {
      const v = (wedge(ax - ox, ay - oy, az - oz, bx - ox, by - oy, bz - oz, cx - ox, cy - oy, cz - oz) / 6) * k.fill;
      take(v, (ox + ax + bx + cx) / 4, (oy + ay + by + cy) / 4, (oz + az + bz + cz) / 4);
      // The faces under and the cut close: the cut is what the faces lack along the surface's up.
      const [ux, uy, uz, wx, wy, wz] = [bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az];
      cut -= 0.5 * (n.x * (uy * wz - uz * wy) + n.y * (uz * wx - ux * wz) + n.z * (ux * wy - uy * wx));
    };
    for (let i = 0; i + 2 < k.faces.length; i += 3) {
      let a = k.faces[i]!;
      let b = k.faces[i + 1]!;
      let c = k.faces[i + 2]!;
      const under = (heights[a]! < 0 ? 1 : 0) + (heights[b]! < 0 ? 1 : 0) + (heights[c]! < 0 ? 1 : 0);
      if (under === 0) continue;
      if (under === 3) {
        face(p[3 * a]!, p[3 * a + 1]!, p[3 * a + 2]!, p[3 * b]!, p[3 * b + 1]!, p[3 * b + 2]!, p[3 * c]!, p[3 * c + 1]!, p[3 * c + 2]!);
        continue;
      }
      // Turned until `a` is the corner alone on its side of the surface.
      const alone = under === 1 ? 1 : 0;
      while ((heights[a]! < 0 ? 1 : 0) !== alone) [a, b, c] = [b, c, a];
      const [ax, ay, az] = [p[3 * a]!, p[3 * a + 1]!, p[3 * a + 2]!];
      const [bx, by, bz] = [p[3 * b]!, p[3 * b + 1]!, p[3 * b + 2]!];
      const [cx, cy, cz] = [p[3 * c]!, p[3 * c + 1]!, p[3 * c + 2]!];
      const s = heights[a]! / (heights[a]! - heights[b]!);
      const t = heights[a]! / (heights[a]! - heights[c]!);
      const [px, py, pz] = [ax + (bx - ax) * s, ay + (by - ay) * s, az + (bz - az) * s];
      const [qx, qy, qz] = [ax + (cx - ax) * t, ay + (cy - ay) * t, az + (cz - az) * t];
      if (alone === 1) {
        face(ax, ay, az, px, py, pz, qx, qy, qz);
      } else {
        face(px, py, pz, bx, by, bz, cx, cy, cz);
        face(px, py, pz, cx, cy, cz, qx, qy, qz);
      }
    }
  }
  out.volume = volume;
  out.cut = Math.max(0, cut);
  out.deepest = -lowest;
  const some = volume > 0;
  out.at.x = some ? x / volume : 0;
  out.at.y = some ? y / volume : 0;
  out.at.z = some ? z / volume : 0;
  return out;
}
