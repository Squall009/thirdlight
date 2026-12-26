/**
 * The ways a character's body takes in its climbing and parkour moves: over
 * an edge, round a corner, from one hold to the next. Each is laid out as a
 * whole when the move starts and swept once with the character's capsule, so
 * a move that starts can be finished and passes through nothing; the
 * character then follows it a position a step.
 *
 * Positions are its origin's, in world metres.
 */
import { rightOf, type Ledge } from './climb-probe';

import type { GroundDir } from './climb-marks';
import type { PhysicsVec3 } from './ports';
import type { Character3DQueries } from './types-simulation';

/** A character's body as its moves need it. */
export interface ParkourBody {
  /** The character's object. */
  readonly id: string;
  /** Its capsule's radius and whole height. */
  readonly radius: number;
  readonly height: number;
  /** The gap its controller keeps from the world. */
  readonly skin: number;
  /** From its origin to its capsule's centre. */
  readonly offset: PhysicsVec3;
  readonly feetBelowOrigin: number;
  /** From its origin up to where its hands hold an edge. */
  readonly handsAbove: number;
  /** From the wall it holds to its capsule's centre. */
  readonly gap: number;
  /** The least upward part of the normal of a floor it stands on. */
  readonly floorMinY: number;
}

/** Places of its origin one after the other. */
export type Route = readonly PhysicsVec3[];

/** How far round an edge or a corner its body keeps from it beyond its skin (m). */
const CLEAR_M = 0.015;
/** How far off a bent route one sweep may cut (m; less than what its body keeps clear), and what it may leave of its stretch (m): a touch at its very end. */
const CUT_M = 0.012;
const TOUCH_M = 0.01;
/** A bend is laid out in pieces of at most this angle (rad): 15°, a few millimetres off the round. */
const BEND_RAD = Math.PI / 12;
/** How far behind an edge it ends up standing (m): its whole body on the top where there is room, else its middle, else just over it (a wall's top, a rail). */
const standDepths = (radius: number): readonly number[] => [radius + 0.05, 0.15, 0.06];
/** The floor behind an edge is looked for from this far over it to this far under it (m). */
const FLOOR_OVER_M = 0.5;
const FLOOR_UNDER_M = 0.35;
/** How fast it moves sideways through the air from hold to hold (m/s), and the shortest such move (s). */
const HOP_SPEED = 5;
const HOP_MIN_S = 0.15;

const DOWN: PhysicsVec3 = Object.freeze({ x: 0, y: -1, z: 0 });

const between = (a: PhysicsVec3, b: PhysicsVec3): PhysicsVec3 => ({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z });
export const lengthOf = (v: PhysicsVec3): number => Math.hypot(v.x, v.y, v.z);

export function routeLength(route: Route): number {
  let sum = 0;
  for (let i = 1; i < route.length; i += 1) sum += lengthOf(between(route[i - 1]!, route[i]!));
  return sum;
}

/** Slow at both ends, fastest in the middle. */
export const eased = (u: number): number => u * u * (3 - 2 * u);

/** A route as a place a step, by its length: `steps` steps, at an even speed or eased at its ends. */
export function timed(route: Route, steps: number, pace: (u: number) => number = (u) => u): PhysicsVec3[] {
  const total = routeLength(route);
  const out: PhysicsVec3[] = [route[0]!];
  let i = 1;
  let passed = 0;
  for (let k = 1; k < steps; k += 1) {
    const want = pace(k / steps) * total;
    let piece = lengthOf(between(route[i - 1]!, route[i]!));
    while (i < route.length - 1 && passed + piece < want) {
      passed += piece;
      i += 1;
      piece = lengthOf(between(route[i - 1]!, route[i]!));
    }
    const a = route[i - 1]!;
    const v = between(a, route[i]!);
    const f = piece > 1e-9 ? Math.min(1, (want - passed) / piece) : 1;
    out.push({ x: a.x + v.x * f, y: a.y + v.y * f, z: a.z + v.z * f });
  }
  out.push(route[route.length - 1]!);
  return out;
}

/** Whether the places of a route between two of them lie on the straight way from the one to the other, near enough for one sweep. */
function isStraight(route: Route, a: number, b: number): boolean {
  const v = between(route[a]!, route[b]!);
  const square = v.x * v.x + v.y * v.y + v.z * v.z;
  for (let i = a + 1; i < b; i += 1) {
    const w = between(route[a]!, route[i]!);
    const t = square > 1e-12 ? Math.max(0, Math.min(1, (w.x * v.x + w.y * v.y + w.z * v.z) / square)) : 0;
    if (Math.hypot(w.x - v.x * t, w.y - v.y * t, w.z - v.z * t) > CUT_M) return false;
  }
  return true;
}

/** Whether the character's capsule goes the whole route without meeting anything. */
export function isFree(q: Character3DQueries, id: string, route: Route): boolean {
  let from = 0;
  for (let i = 1; i < route.length; i += 1) {
    if (i < route.length - 1 && isStraight(route, from, i + 1)) continue;
    const v = between(route[from]!, route[i]!);
    const len = lengthOf(v);
    if (len > 1e-6 && (1 - q.sweep(route[from]!, v, id)) * len > TOUCH_M) return false;
    from = i;
  }
  return true;
}

/** What a body goes over, seen from the side: its frame at an edge, metres out from it (`p`), over it (`y`) and to its right. */
interface Profile {
  /** Where the body's lower round end is centred at the start. */
  readonly p0: number;
  readonly y0: number;
  readonly side0: number;
  /** The distance its lower end keeps from the edges it goes round. */
  readonly r: number;
  /** The origin of a body whose lower end is centred at (`p`, `y`), `side` to the right. */
  at(p: number, y: number, side: number): PhysicsVec3;
}

function profileOf(b: ParkourBody, o: PhysicsVec3, e: Ledge): Profile {
  const right = rightOf(e.out);
  const cx = o.x + b.offset.x - e.at.x;
  const cz = o.z + b.offset.z - e.at.z;
  return {
    p0: cx * e.out.x + cz * e.out.z,
    y0: o.y - b.feetBelowOrigin + b.radius - e.at.y,
    side0: cx * right.x + cz * right.z,
    r: b.radius + b.skin + CLEAR_M,
    at: (p, y, side) => ({ x: e.at.x + e.out.x * p + right.x * side - b.offset.x, y: e.at.y + y - b.radius + b.feetBelowOrigin, z: e.at.z + e.out.z * p + right.z * side - b.offset.z }),
  };
}

/**
 * The angle round an edge (0: straight out before it, 90°: straight over it)
 * at which the straight way from (`p`, `y`) touches the circle of radius `r`
 * about it.
 */
const touching = (p: number, y: number, r: number): number => Math.atan2(y, p) + Math.acos(Math.min(1, r / Math.max(1e-6, Math.hypot(p, y))));

/** The angles from `a` to `b` in even pieces, both ends included (none: the way round is not taken). */
function bend(a: number, b: number): number[] {
  if (Math.abs(b - a) < 1e-6) return [a];
  const pieces = Math.max(1, Math.ceil(Math.abs(b - a) / BEND_RAD));
  return Array.from({ length: pieces + 1 }, (_, i) => a + ((b - a) * i) / pieces);
}

/**
 * How much farther out than its edge a side is taken to come (m), one after
 * the other until the way is free: not at all, as far as a voxel cell's
 * rounding draws the edge back, and up to the body, which then goes straight
 * up. `far`: from the edge to the body, less what it keeps clear.
 */
const COMES_OUT_M = 0.25;
const comesOut = (far: number): readonly number[] => (far <= 0 ? [0] : far <= COMES_OUT_M ? [0, far] : [0, COMES_OUT_M, far]);

/** Where the way over an edge ends, and what is known of the way. */
interface Over {
  /** How far behind the edge (m), how far to the right of its point, and at which height its feet are then. */
  readonly depth: number;
  readonly side: number;
  readonly feetY: number;
  /** How much higher than the edge the top is on the way (m): a rounded edge, a roof. */
  readonly rise: number;
  /** How much farther out than the edge the side under it comes (m). */
  readonly out: number;
}

/**
 * From where the character is over an edge to a place behind it: straight to
 * the edge's roundness, round the edge as closely as its lower end allows,
 * and straight on. From a hang it goes straight up, from a run toward the
 * obstacle it rises slantwise.
 */
function overEdge(b: ParkourBody, o: PhysicsVec3, e: Ledge, to: Over): PhysicsVec3[] {
  const f = profileOf(b, o, e);
  // Where it passes a sloping edge to the side, the edge is as high as the higher end of what it passes.
  const slope = e.along.y / Math.max(1e-6, Math.hypot(e.along.x, e.along.z));
  const lift = Math.max(0, to.rise, slope * f.side0, slope * to.side);
  // Metres from the outermost of the side under it.
  const p0 = f.p0 - to.out;
  const p1 = -to.depth - to.out;
  const y1 = Math.max(to.feetY + b.radius - e.at.y - lift, p1 > -f.r ? Math.sqrt(f.r * f.r - p1 * p1) : -Infinity);
  const start = touching(p0, f.y0 - lift, f.r);
  const end = Math.PI - touching(-p1, y1, f.r);
  const at = (p: number, y: number): PhysicsVec3 => f.at(p + to.out, y + lift, f.side0 + (to.side - f.side0) * (p0 - p1 > 1e-6 ? (p0 - p) / (p0 - p1) : 1));
  return [o, ...(end > start ? bend(start, end).map((a) => at(f.r * Math.cos(a), f.r * Math.sin(a))) : []), at(p1, y1)];
}

/** A route that ends on a floor, its last stretch sinking to the skin's distance over it: it stands there, it does not fall the last bit. */
function setDown(route: PhysicsVec3[]): PhysicsVec3[] {
  const last = route[route.length - 1]!;
  route[route.length - 1] = { x: last.x, y: last.y - CLEAR_M, z: last.z };
  return route;
}

/** Onto the top behind an edge, to stand there; null: no floor, no room there, or none on the way. `slant`: metres to the right a metre inward. */
export function ontoTop(q: Character3DQueries, b: ParkourBody, o: PhysicsVec3, e: Ledge, slant = 0): PhysicsVec3[] | null {
  const right = rightOf(e.out);
  const f = profileOf(b, o, e);
  for (const depth of standDepths(b.radius)) {
    const side = f.side0 + slant * (f.p0 + depth);
    const x = e.at.x - e.out.x * depth + right.x * side;
    const z = e.at.z - e.out.z * depth + right.z * side;
    const floor = q.raycast({ x, y: e.at.y + FLOOR_OVER_M, z }, DOWN, FLOOR_OVER_M + FLOOR_UNDER_M);
    if (floor === null || floor.distance <= 1e-6 || floor.normal.y < b.floorMinY) continue;
    const rise = FLOOR_OVER_M - floor.distance;
    // Its round lower end stands on a slope with its side.
    const feetY = e.at.y + rise + b.radius * (1 / floor.normal.y - 1) + b.skin + CLEAR_M;
    const land = { x: x - b.offset.x, y: feetY + b.feetBelowOrigin, z: z - b.offset.z };
    if (q.clearance(land, b.id)?.ok !== true) continue;
    for (const out of comesOut(f.p0 - f.r)) {
      const route = overEdge(b, o, e, { depth, feetY, side, rise, out });
      if (isFree(q, b.id, route)) return setDown(route);
    }
  }
  return null;
}

/** An obstacle ends where nothing is found this little under its edge any more (m), looked for in steps of this (m). */
const ENDS_LOWER_M = 0.3;
const DEPTH_STEP_M = 0.1;
/** How far behind an obstacle it comes down (m), beyond its own radius. */
const LAND_AHEAD_M = 0.4;
/** A floor this much lower than where it started (m) is not one it is set down on: it flies on from about where it started. Nothing this far down: it does not go over. */
const LAND_LOWER_M = 0.3;
const DROP_BEHIND_M = 3;

/** A way over an obstacle, how deep that is (m), and whether the way ends on a floor (else in the air). */
export interface OverWay {
  readonly route: PhysicsVec3[];
  readonly depth: number;
  readonly lands: boolean;
}

/**
 * Over an obstacle at most `maxDepth` deep and down behind it; null: it is
 * deeper, there is no room or no floor behind it, or something is in the
 * way. `slant`: metres to the right a metre inward.
 */
export function overObstacle(q: Character3DQueries, b: ParkourBody, o: PhysicsVec3, e: Ledge, maxDepth: number, slant: number): OverWay | null {
  const f = profileOf(b, o, e);
  const right = rightOf(e.out);
  const sideAt = (p: number): number => f.side0 + slant * (f.p0 - p);
  const point = (p: number, y: number): PhysicsVec3 => ({ x: e.at.x + e.out.x * p + right.x * sideAt(p), y, z: e.at.z + e.out.z * p + right.z * sideAt(p) });
  // Along its top until that ends: how high it is on the way, and how deep it is.
  let top = 0;
  let depth: number | null = null;
  for (let d = DEPTH_STEP_M; depth === null; d += DEPTH_STEP_M) {
    const hit = q.raycast(point(-d, e.at.y + FLOOR_OVER_M), DOWN, FLOOR_OVER_M + ENDS_LOWER_M);
    if (hit === null) {
      const far = q.raycast(point(-d, e.at.y - 0.05), { x: e.out.x, y: 0, z: e.out.z }, d);
      depth = far === null ? d : d - far.distance;
    } else if (hit.distance <= 1e-6 || d > maxDepth + COMES_OUT_M + ENDS_LOWER_M) return null;
    else top = Math.max(top, FLOOR_OVER_M - hit.distance);
  }
  if (depth > maxDepth) return null;
  const feet = o.y - b.feetBelowOrigin;
  const over = Math.PI / 2;
  for (const out of comesOut(f.p0 - f.r)) {
    // Its two sides: where it goes up, and where it comes down.
    const near = out;
    const back = -depth - Math.min(out, COMES_OUT_M);
    const p1 = back - f.r - LAND_AHEAD_M;
    const floor = q.raycast(point(p1, e.at.y + top), DOWN, e.at.y + top - feet + DROP_BEHIND_M);
    if (floor === null || floor.distance <= 1e-6) continue;
    const floorY = e.at.y + top - floor.distance;
    const lands = floorY > feet - LAND_LOWER_M;
    const y1 = (lands ? floorY : feet) + b.skin + CLEAR_M + b.radius - e.at.y;
    const start = touching(f.p0 - near, f.y0 - top, f.r);
    const end = Math.PI - touching(back - p1, y1 - top, f.r);
    const round = (p: number, a: number): PhysicsVec3 => {
      const at = p + f.r * Math.cos(a);
      return f.at(at, top + f.r * Math.sin(a), sideAt(at));
    };
    const route = [o, ...bend(Math.min(start, over), over).map((a) => round(near, a)), ...bend(over, Math.max(end, over)).map((a) => round(back, a)), f.at(p1, y1, sideAt(p1))];
    if (isFree(q, b.id, route)) return { route: lands ? setDown(route) : route, depth, lands };
  }
  return null;
}

/** How much of a climb up is done when its body is straight over the edge; the rest is the way in, to where it stands. */
const CLIMB_UP_OVER = 0.85;
/** How much of a vault is done when its body is straight over the near edge; twice as much is over the far one. */
const VAULT_OVER = 1 / 3;
/** The way up to an obstacle's edge that a vault counts, in heights of the body: from farther off it has not begun. */
const VAULT_RISE = 2 / 3;

/**
 * How much of a move over an edge is done at each place of its path (0–1):
 * by where the body is over what its hands hold, not by the time. An
 * animation that goes by it keeps its hands on the edge at any height, depth
 * and speed. Up to the edge it counts the metres still to go. A climb up is
 * the whole one from a hang, and starts where that is at the same height: later
 * for something low. `depth`: of the obstacle it goes over (m); null: it ends on
 * the top.
 */
export function shareDone(b: ParkourBody, path: Route, e: Ledge, depth: number | null): number[] {
  const metres = [0];
  for (let i = 1; i < path.length; i += 1) metres.push(metres[i - 1]! + lengthOf(between(path[i - 1]!, path[i]!)));
  const total = metres[path.length - 1]!;
  const before = path.map((p) => (p.x + b.offset.x - e.at.x) * e.out.x + (p.z + b.offset.z - e.at.z) * e.out.z);
  // The metres of the way at which the body is straight over a line so far behind the edge.
  const over = (behind: number): number => {
    const k = before.findIndex((d) => d <= -behind);
    if (k < 1) return k < 0 ? total : 0;
    const step = before[k - 1]! - before[k]!;
    return metres[k - 1]! + (metres[k]! - metres[k - 1]!) * (step > 1e-9 ? (before[k - 1]! + behind) / step : 1);
  };
  const near = over(0);
  const far = depth === null ? near : over(depth);
  const up = depth === null ? CLIMB_UP_OVER : VAULT_OVER;
  const across = depth === null ? up : 2 * VAULT_OVER;
  // Straight up from a height (its origin's over the edge) and round the edge.
  const r = b.radius + b.skin + CLEAR_M;
  const climbFrom = (y: number): number => {
    const low = y - b.feetBelowOrigin + b.radius;
    return low < 0 ? (Math.PI / 2) * r - low : r * Math.acos(Math.min(1, low / r));
  };
  const rise = depth === null ? climbFrom(-b.handsAbove) : VAULT_RISE * b.height;
  return metres.map((m, i) => {
    if (m < near) return up * Math.max(0, 1 - Math.min(near - m, depth === null ? climbFrom(path[i]!.y - e.at.y) : Infinity) / rise);
    if (m < far) return up + ((across - up) * (m - near)) / (far - near);
    return total - far > 1e-9 ? across + ((1 - across) * (m - far)) / (total - far) : 1;
  });
}

/**
 * Through the air from one place to another under gravity `g` (m/s², down
 * positive): straight up it arrives at the top of its jump, to the side in
 * an arc. A place a step.
 */
export function hop(from: PhysicsVec3, to: PhysicsVec3, g: number, hz: number): PhysicsVec3[] {
  const v = between(from, to);
  const fall = Math.max(1e-3, g);
  const seconds = Math.max(HOP_MIN_S, Math.sqrt((2 * Math.max(0, v.y)) / fall), Math.hypot(v.x, v.z) / HOP_SPEED);
  const steps = Math.max(1, Math.round(seconds * hz));
  const t = steps / hz;
  const up = v.y / t + (fall * t) / 2;
  const out: PhysicsVec3[] = [];
  for (let k = 0; k <= steps; k += 1) {
    const u = k / steps;
    const s = u * t;
    out.push({ x: from.x + v.x * u, y: from.y + up * s - (fall * s * s) / 2, z: from.z + v.z * u });
  }
  out[steps] = to;
  return out;
}

/** Round an upright corner of what it holds: along to the corner, about it at the distance it holds on from, and on to a place on the next side. */
export function roundCorner(b: ParkourBody, o: PhysicsVec3, corner: { readonly x: number; readonly z: number }, from: GroundDir, into: GroundDir, to: PhysicsVec3): PhysicsVec3[] {
  const a0 = Math.atan2(from.z, from.x);
  let turn = Math.atan2(into.z, into.x) - a0;
  if (turn > Math.PI) turn -= 2 * Math.PI;
  else if (turn < -Math.PI) turn += 2 * Math.PI;
  const flat: PhysicsVec3[] = [o];
  const pieces = Math.max(1, Math.ceil(Math.abs(turn) / BEND_RAD));
  for (let i = 0; i <= pieces; i += 1) {
    const a = a0 + (turn * i) / pieces;
    flat.push({ x: corner.x + Math.cos(a) * b.gap - b.offset.x, y: o.y, z: corner.z + Math.sin(a) * b.gap - b.offset.z });
  }
  flat.push({ ...to, y: o.y });
  // Its height changes evenly over the way.
  const total = routeLength(flat);
  let passed = 0;
  return flat.map((p, i) => {
    if (i > 0) passed += lengthOf(between(flat[i - 1]!, p));
    return { x: p.x, y: o.y + (to.y - o.y) * (total > 1e-9 ? passed / total : 1), z: p.z };
  });
}
