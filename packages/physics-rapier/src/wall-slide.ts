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
 * back to its skin from each. Anything else in its way (a step, a slope, a
 * body that moves) is the sweep's to answer.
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

/** What stops a walk sideways, seen from above: a wall's line (x·X + z·Z ≥ at), or an edge it goes round. */
type Stop = { readonly x: number; readonly z: number; readonly at: number; readonly edge?: undefined } | { readonly edge: readonly [number, number]; readonly at: number };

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
  // The face's own direction: a ray reads it exactly, where the cast's is worked out from two points a skin apart.
  const ray = hit.collider.castRayAndGetNormal(new RAPIER.Ray(from, { x: -n.x / across, y: 0, z: -n.z / across }), (radius + c.skin) * 1.5, true);
  if (ray !== null) {
    const f = ray.normal;
    const length = Math.hypot(f.x, f.y, f.z);
    const level = Math.hypot(f.x, f.z);
    if (length > 0 && (f.x * n.x + f.z * n.z) / (length * across) > SAME_WAY) {
      if (Math.abs(f.y) > UPRIGHT * length || f.y / length > c.climbCosOf(hit.collider) - GROUND_NORMAL_TOLERANCE) return null;
      const x = f.x / level;
      const z = f.z / level;
      return { x, z, at: x * (from.x - (n.x / across) * ray.timeOfImpact) + z * (from.z - (n.z / across) * ray.timeOfImpact) + radius + c.skin };
    }
  }
  return { edge: [hit.witness1.x, hit.witness1.z], at: radius + c.skin };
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

/**
 * Where a walk from `start` (the capsule's middle) by `walk` over flat ground
 * ends beside the walls it meets: the move across. `open`: it meets nothing.
 * `other`: something else is in its way, or the walls leave it no way this
 * rule knows. A character that stands nearer than its skin comes away by a
 * millimetre a step.
 */
export function slideAlongWalls(w: SettleWorld, c: WallWalker, start: PhysicsVec3, walk: PhysicsVec3): { x: number; z: number } | 'open' | 'other' {
  // A little narrower, so that what it stands at the skin of (the ground, a wall it goes along) is not met again.
  const slim = new RAPIER.Capsule(c.capsule.halfHeight, Math.max(c.capsule.radius - REST_SETTLE_TOLERANCE, c.capsule.radius / 2));
  const wanted = [start.x + walk.x, start.z + walk.z] as const;
  const pace = Math.hypot(walk.x, walk.z);
  const stops: Stop[] = [];
  const rooms: number[] = [];
  let end: [number, number] = [wanted[0], wanted[1]];
  for (let i = 0; i < CASTS; i += 1) {
    const x = end[0] - start.x;
    const z = end[1] - start.z;
    if (Math.hypot(x, z) < 1e-7) return { x, z };
    // Along the ground: as much of its rise as it goes of its way.
    const way = { x, y: walk.y * (pace > 0 ? Math.max(-1, Math.min(1, (x * walk.x + z * walk.z) / (pace * pace))) : 0), z };
    const hit = w.world.castShape(start, IDENTITY, way, slim, c.skin, 1, false, undefined, undefined, c.collider, undefined, c.others);
    if (hit === null) return stops.length > 0 ? { x, z } : 'open';
    const stop = stops.length < 2 ? stopAt(w, c, start, way, hit) : null;
    if (stop === null) return 'other';
    stops.push(stop);
    rooms.push(Math.min(0, roomAt(stop, start.x, start.z) + REST_SETTLE_TOLERANCE));
    end = heldBy(stop, wanted, rooms.at(-1)!);
    if (stops.length === 2) {
      const [a, b] = [stops[0]!, stops[1]!];
      // Held by the second alone, by one after the other, or by both: into their corner.
      if (roomAt(a, end[0], end[1]) < rooms[0]! - 1e-9) {
        end = heldBy(b, heldBy(a, wanted, rooms[0]!), rooms[1]!);
        if (roomAt(a, end[0], end[1]) < rooms[0]! - 1e-9) {
          const corner = cornerOf(a, b, rooms[0]!, rooms[1]!);
          if (corner === null) return 'other';
          end = corner;
        }
      }
    }
  }
  return 'other';
}
