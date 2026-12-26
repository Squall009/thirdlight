/**
 * Room for a character's capsule: whether it fits at a place and what is
 * under it there, and how far it moves along a line before it meets
 * something. Queries only, asked through the world's broad phase, so what one
 * costs follows what is near the place and not how large the world is: a
 * placement, a ledge climb and every parkour move ask them while the game
 * runs.
 *
 * Characters are never in the way of one another. A one-way collider never
 * blocks (the character passes through it from below and the sides) and
 * supports only a capsule whose lowest point along its up is on or above its
 * top. A loose body supports, and never blocks: it is pushed off the place.
 * What yields (somebody who is pushed aside) does neither.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { CharacterClearanceResult3D, PhysicsPort3D, PhysicsVec3 } from '@thirdlight/runtime';

import { CLEARANCE_PENETRATION_EPS, CLEARANCE_RAY_EPS, CLEARANCE_SUPPORT_PROBE } from './constants';
import { capsuleLowAlong, holds, upOf, type OneWayShape } from './oneway3d';

const IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };
const DOWN = { x: 0, y: -1, z: 0 };

/**
 * How much narrower and shorter the capsule cast along a line is (m): a
 * capsule resting at its skin on a floor, or beside a wall, is not stopped by
 * that surface when it moves along it.
 */
const CAST_INSET = 0.005;

/**
 * The longest stretch across the ground one cast covers (m), under a voxel
 * cell: Rapier's cast against a heightfield is exact only while it crosses no
 * more than about one of its cells (sweep3d.ts).
 */
const CAST_STRIDE = 0.45;

/** A character's capsule: its radius, its centre segment's half length and its centre from the origin. */
export interface RoomCapsule {
  readonly radius: number;
  readonly halfHeight: number;
  readonly offset: PhysicsVec3;
}

/** What the queries ask about a collider. */
export interface RoomCollider {
  /** Its one-way top and reach (absent: it holds from every side). */
  readonly oneWay?: OneWayShape;
  /** It is a loose body's (bodies3d.ts). */
  readonly loose?: true;
  /** It gives way to characters (`StaticColliderSpec3D.yields`). */
  readonly yields?: true;
}

/** What the queries read of the port (`world` is read each time: a rebuild replaces it). */
export interface RoomWorld {
  world(): RAPIER.World;
  /** Every character's collider handle. */
  readonly characterHandles: ReadonlySet<number>;
  /** The level's colliders, by their handles. */
  readonly infoByHandle: ReadonlyMap<number, RoomCollider>;
}

/** What keeps a character out: neither another character, nor a one-way collider, nor a loose body, nor what yields. */
const blocks = (w: RoomWorld) => (collider: RAPIER.Collider): boolean => {
  if (w.characterHandles.has(collider.handle)) return false;
  const info = w.infoByHandle.get(collider.handle);
  return info?.oneWay === undefined && info?.loose !== true && info?.yields !== true;
};

/**
 * The clearance of a character's capsule if its centre were at `c`: blocked
 * by the deepest overlap with a collider (a narrow-phase contact deeper than
 * the penetration epsilon), else supported by the nearest collider straight
 * below the capsule's lowest point, else `no_support`.
 */
export function clearanceAt(w: RoomWorld, shape: RoomCapsule, c: PhysicsVec3): CharacterClearanceResult3D {
  const world = w.world();
  const capsule = new RAPIER.Capsule(shape.halfHeight, shape.radius);
  let maxPenetration = 0;
  world.intersectionsWithShape(c, IDENTITY_Q, capsule, (collider) => {
    const contact = collider.contactShape(capsule, c, IDENTITY_Q, 0);
    if (contact !== null && contact.distance < -CLEARANCE_PENETRATION_EPS) maxPenetration = Math.max(maxPenetration, -contact.distance);
    return true;
  }, undefined, undefined, undefined, undefined, blocks(w));
  if (maxPenetration > 0) return { ok: false, reason: 'blocked', penetration: maxPenetration };
  const supports = (collider: RAPIER.Collider): boolean => {
    const info = w.infoByHandle.get(collider.handle);
    if (w.characterHandles.has(collider.handle) || info?.yields === true) return false;
    const oneWay = info?.oneWay;
    if (oneWay === undefined) return true;
    const body = collider.parent();
    if (body === null) return false;
    const u = upOf(body);
    const t = body.translation();
    return holds(capsuleLowAlong(c, shape.halfHeight, shape.radius, u), t.x * u.x + t.y * u.y + t.z * u.z + oneWay.localTop, 0);
  };
  const from = { x: c.x, y: c.y - (shape.halfHeight + shape.radius) + CLEARANCE_RAY_EPS, z: c.z };
  const hit = world.castRayAndGetNormal(new RAPIER.Ray(from, DOWN), CLEARANCE_SUPPORT_PROBE, true, undefined, undefined, undefined, undefined, supports);
  if (hit === null) return { ok: false, reason: 'no_support' };
  return { ok: true, supportNormal: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z }, penetration: 0 };
}

/** The share (0–1) of `delta` a character's capsule moves from the centre `c` before it meets a collider (1: all of it). */
export function sweepShare(w: RoomWorld, shape: RoomCapsule, c: PhysicsVec3, delta: PhysicsVec3): number {
  if (!(Math.hypot(delta.x, delta.y, delta.z) > 1e-9)) return 1;
  const world = w.world();
  const capsule = new RAPIER.Capsule(shape.halfHeight, Math.max(shape.radius * 0.5, shape.radius - CAST_INSET));
  const solid = blocks(w);
  const casts = Math.max(1, Math.ceil(Math.hypot(delta.x, delta.z) / CAST_STRIDE));
  const part = { x: delta.x / casts, y: delta.y / casts, z: delta.z / casts };
  for (let i = 0; i < casts; i += 1) {
    const from = { x: c.x + part.x * i, y: c.y + part.y * i, z: c.z + part.z * i };
    const hit = world.castShape(from, IDENTITY_Q, part, capsule, 0, 1, false, undefined, undefined, undefined, undefined, solid);
    if (hit !== null) return Math.max(0, Math.min(1, (i + hit.time_of_impact) / casts));
  }
  return 1;
}

/** The port's two room queries over its world. `capsuleOf`: the capsule of the character a query names (absent: the first), once the world can be asked. */
export function characterRoom3D(w: RoomWorld, capsuleOf: (op: string, characterId: string | undefined) => RoomCapsule): Required<Pick<PhysicsPort3D, 'characterClearance' | 'characterSweep'>> {
  const finite3 = (v: PhysicsVec3): boolean => typeof v === 'object' && v !== null && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
  const centre = (shape: RoomCapsule, origin: PhysicsVec3): PhysicsVec3 => ({ x: origin.x + shape.offset.x, y: origin.y + shape.offset.y, z: origin.z + shape.offset.z });
  return {
    characterClearance(origin: PhysicsVec3, characterId?: string): CharacterClearanceResult3D {
      const shape = capsuleOf('characterClearance', characterId);
      if (!finite3(origin)) throw new Error('characterClearance origin must be a finite { x, y, z }');
      return clearanceAt(w, shape, centre(shape, origin));
    },
    characterSweep(origin: PhysicsVec3, delta: PhysicsVec3, characterId?: string): number {
      const shape = capsuleOf('characterSweep', characterId);
      if (!finite3(origin) || !finite3(delta)) throw new Error('characterSweep needs a finite origin and delta { x, y, z }');
      return sweepShare(w, shape, centre(shape, origin), delta);
    },
  };
}
