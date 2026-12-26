/**
 * How far a walk over flat ground gets beside walls: along them, round their
 * corners, into the corner of two.
 *
 * A character pressed against a wall stands at its skin, where Rapier's sweep
 * reads the wall's direction tilted now and then: it came up to 15 mm nearer
 * or farther in one step, and its pace along the wall changed by a tenth
 * (measured, a box and a mesh). Through the character's own eyes the wall
 * shook. So where a walk meets nothing but fixed upright faces and their
 * edges, its end is worked out from them: the end it was asked for, moved
 * back to its skin from each. The walls it went along are looked at again in
 * its next step, by a ray at each: a controller that loses the speed its wall
 * takes pushes into it by less than a millimetre a step, which no cast meets.
 * Anything else in its way (a step, a slope, a body that moves) is the
 * sweep's to answer.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsVec3 } from '@thirdlight/runtime';

import { GROUND_NORMAL_TOLERANCE, REST_SETTLE_TOLERANCE } from './constants';
import type { SettleWorld } from './settle3d';

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
/** Two directions are the same face's when this near (their cosine, about 3.6°): the cast's own reading is up to a degree off at the skin. */
const SAME_WAY = 0.998;
/** A face or an edge is upright when its direction rises or falls by no more than this (about a degree). */
const UPRIGHT = 0.02;
/** At most this many casts: two walls, their corner, and the look at the way that is left. */
const CASTS = 4;

/** A wall seen from above: the middle of a character at its side stays where x·X + z·Z ≥ at. */
export interface WallLine {
  /** The way it faces (length 1). */
  readonly x: number;
  readonly z: number;
  readonly at: number;
  /** How far over the capsule's middle the two were nearest (m). */
  readonly over: number;
  readonly edge?: undefined;
}

/** What stops a walk sideways: a wall, or an edge it goes round. */
type Stop = WallLine | { readonly edge: readonly [number, number]; readonly at: number };

/** Where a walk beside walls ends. */
export interface WallWalk {
  /** The move across. */
  readonly x: number;
  readonly z: number;
  /** Walls bounded it (else they leave it its whole way). */
  readonly wall: boolean;
  /** The walls at its side, for its next step (null: it went round an edge, and what comes is not known). */
  readonly beside: readonly WallLine[] | null;
}

/** What the slide reads of its character. */
export interface WallWalker {
  readonly capsule: RAPIER.Capsule;
  /** Its own collider, and what else none of its queries sees (undefined: nothing). */
  readonly collider: RAPIER.Collider;
  readonly others: ((c: RAPIER.Collider) => boolean) | undefined;
  readonly skin: number;
  /** The cosine of the steepest slope it walks up on a collider. */
  climbCosOf(c: RAPIER.Collider): number;
}

/** How far a middle at x, z stands past its skin from a stop (negative: nearer). */
const roomAt = (s: Stop, x: number, z: number): number => (s.edge === undefined ? s.x * x + s.z * z - s.at : Math.hypot(x - s.edge[0], z - s.edge[1]) - s.at);

/**
 * What a ray from `from` straight at a wall that faces `n` (level, length 1)
 * reads of it: its line, exactly, where a cast's is worked out from two points
 * a skin apart. `other`: that face is no upright wall. Null: it met a face that
 * looks elsewhere, or none.
 */
function lineAt(c: WallWalker, from: PhysicsVec3, n: { x: number; z: number }, over: number, climbCos: number, ray: { readonly timeOfImpact: number; readonly normal: PhysicsVec3 } | null): WallLine | 'other' | null {
  if (ray === null) return null;
  const f = ray.normal;
  const length = Math.hypot(f.x, f.y, f.z);
  const level = Math.hypot(f.x, f.z);
  if (!(length > 0) || (f.x * n.x + f.z * n.z) / length <= SAME_WAY) return null;
  if (Math.abs(f.y) > UPRIGHT * length || f.y / length > climbCos - GROUND_NORMAL_TOLERANCE) return 'other';
  const x = f.x / level;
  const z = f.z / level;
  return { x, z, at: x * (from.x - n.x * ray.timeOfImpact) + z * (from.z - n.z * ray.timeOfImpact) + c.capsule.radius + c.skin, over };
}

/** A wall the character went along, as it is now (null: it is not at its side any more). */
function stillBeside(w: SettleWorld, c: WallWalker, start: PhysicsVec3, l: WallLine): WallLine | null {
  const from = { x: start.x, y: start.y + l.over, z: start.z };
  // As far as a skin's width off where it rests: from there on a cast meets the wall again.
  const ray = w.world.castRayAndGetNormal(new RAPIER.Ray(from, { x: -l.x, y: 0, z: -l.z }), c.capsule.radius + 2 * c.skin, true, undefined, undefined, c.collider, undefined, c.others);
  if (ray === null || !w.fixed(ray.collider)) return null;
  const line = lineAt(c, from, l, l.over, c.climbCosOf(ray.collider), ray);
  return line === 'other' ? null : line;
}

/** What the cast met: a flat upright face, an upright edge, or null (not for this rule). */
function stopAt(w: SettleWorld, c: WallWalker, start: PhysicsVec3, way: PhysicsVec3, hit: RAPIER.ColliderShapeCastHit): Stop | null {
  if (!w.fixed(hit.collider)) return null;
  const toward = hit.normal1.x * way.x + hit.normal1.z * way.z > 0 ? -1 : 1;
  const n = { x: hit.normal1.x * toward, y: hit.normal1.y * toward, z: hit.normal1.z * toward };
  const across = Math.hypot(n.x, n.z);
  if (Math.abs(n.y) > UPRIGHT || !(across > 0)) return null;
  const { radius, halfHeight } = c.capsule;
  const at = { x: start.x + way.x * hit.time_of_impact, y: start.y + way.y * hit.time_of_impact, z: start.z + way.z * hit.time_of_impact };
  const from = { x: at.x, y: Math.min(at.y + halfHeight, Math.max(at.y - halfHeight, hit.witness1.y)), z: at.z };
  const level = { x: n.x / across, z: n.z / across };
  const ray = hit.collider.castRayAndGetNormal(new RAPIER.Ray(from, { x: -level.x, y: 0, z: -level.z }), (radius + c.skin) * 1.5, true);
  const line = lineAt(c, from, level, from.y - at.y, c.climbCosOf(hit.collider), ray);
  return line === 'other' ? null : (line ?? { edge: [hit.witness1.x, hit.witness1.z], at: radius + c.skin });
}

/** `end`, moved straight back from a stop to its skin from it (as it is when it stands farther off). */
function heldBy(s: Stop, end: readonly [number, number], room: number): [number, number] {
  const over = roomAt(s, end[0], end[1]) - room;
  if (over >= 0) return [end[0], end[1]];
  if (s.edge === undefined) return [end[0] - s.x * over, end[1] - s.z * over];
  const away = [end[0] - s.edge[0], end[1] - s.edge[1]] as const;
  const length = Math.hypot(away[0], away[1]);
  return length > 0 ? [end[0] - (away[0] / length) * over, end[1] - (away[1] / length) * over] : [end[0], end[1]];
}

/** The corner two walls make, at the skin from both (null: they run side by side). */
function cornerOf(a: Stop, b: Stop, roomA: number, roomB: number): [number, number] | null {
  if (a.edge !== undefined || b.edge !== undefined) return null;
  const det = a.x * b.z - a.z * b.x;
  if (Math.abs(det) < 1e-3) return null;
  const p = a.at + roomA;
  const q = b.at + roomB;
  return [(p * b.z - q * a.z) / det, (q * a.x - p * b.x) / det];
}

/** Where a walk to `wanted` ends before up to two stops, as near to it as they let it: held by one of them alone, or by both in their corner (null: they leave it no way this rule knows). */
function endBefore(stops: readonly Stop[], rooms: readonly number[], wanted: readonly [number, number]): [number, number] | null {
  const last = stops.at(-1);
  if (last === undefined) return [wanted[0], wanted[1]];
  const end = heldBy(last, wanted, rooms.at(-1)!);
  const first = stops[0]!;
  const leaves = (i: number, p: readonly [number, number]): boolean => roomAt(stops[i]!, p[0], p[1]) >= rooms[i]! - 1e-9;
  if (first === last || leaves(0, end)) return end;
  const other = heldBy(first, wanted, rooms[0]!);
  if (leaves(1, other)) return other;
  const corner = cornerOf(first, last, rooms[0]!, rooms[1]!);
  if (corner !== null) return corner;
  // Beside an edge: from the one to the other.
  const both = heldBy(last, other, rooms[1]!);
  return leaves(0, both) ? both : null;
}

/**
 * A sweep from `start` (the capsule's middle) taken back to its skin from the
 * walls its last step went along (`along`): one that meets something else as
 * well (a step) misses such a wall now and then, and goes up to its whole way
 * into it.
 */
export function heldBeside(w: SettleWorld, c: WallWalker, start: PhysicsVec3, swept: PhysicsVec3, along: readonly WallLine[]): PhysicsVec3 {
  let end: readonly [number, number] = [start.x + swept.x, start.z + swept.z];
  for (const l of along) {
    const wall = roomAt(l, end[0], end[1]) < 0 ? stillBeside(w, c, start, l) : null;
    if (wall !== null) end = heldBy(wall, end, Math.min(0, roomAt(wall, start.x, start.z) + REST_SETTLE_TOLERANCE));
  }
  return { x: end[0] - start.x, y: swept.y, z: end[1] - start.z };
}

/**
 * Where a walk from `start` (the capsule's middle) by `walk` over flat ground
 * (`ground`: its normal) ends beside walls: those its last step went along
 * (`along`) and those it meets. `open`: nothing is in its way. `other`:
 * something else is, or the walls leave it no way this rule knows. A character
 * that stands nearer than its skin comes away by a millimetre a step.
 */
export function slideAlongWalls(w: SettleWorld, c: WallWalker, start: PhysicsVec3, walk: PhysicsVec3, ground: PhysicsVec3, along: readonly WallLine[]): WallWalk | 'open' | 'other' {
  // A little narrower, so that what it stands at the skin of (the ground, a wall it goes along) is not met again.
  const slim = new RAPIER.Capsule(c.capsule.halfHeight, Math.max(c.capsule.radius - REST_SETTLE_TOLERANCE, c.capsule.radius / 2));
  const wanted = [start.x + walk.x, start.z + walk.z] as const;
  const stops: Stop[] = [];
  const rooms: number[] = [];
  const stopBy = (s: Stop): void => {
    stops.push(s);
    rooms.push(Math.min(0, roomAt(s, start.x, start.z) + REST_SETTLE_TOLERANCE));
  };
  const beside = along.flatMap((l) => stillBeside(w, c, start, l) ?? []);
  for (const l of beside) if (roomAt(l, wanted[0], wanted[1]) < 0) stopBy(l);
  const ended = (x: number, z: number): WallWalk => {
    const met = stops.filter((s) => s.edge === undefined);
    return { x, z, wall: stops.length > 0, beside: met.length < stops.length ? null : [...met, ...beside.filter((l) => !met.includes(l))].slice(0, 2) };
  };
  for (let i = 0; i < CASTS; i += 1) {
    const end = endBefore(stops, rooms, wanted);
    if (end === null) return 'other';
    const x = end[0] - start.x;
    const z = end[1] - start.z;
    if (Math.hypot(x, z) < 1e-7) return ended(x, z);
    // Along the ground: a wall may turn a walk across a slope uphill.
    const way = { x, y: -(ground.x * x + ground.z * z) / ground.y, z };
    const hit = w.world.castShape(start, IDENTITY, way, slim, c.skin, 1, false, undefined, undefined, c.collider, undefined, c.others);
    if (hit === null) return stops.length + beside.length > 0 ? ended(x, z) : 'open';
    const stop = stops.length < 2 ? stopAt(w, c, start, way, hit) : null;
    if (stop === null) return 'other';
    stopBy(stop);
  }
  return 'other';
}
