/**
 * What scripts, and the people of a game, ask the world: the nearest thing
 * along a ray, the first one a ball meets on its way, and what a shape
 * touches. Asked through the world's broad phase, so what a query costs
 * follows what is near it and not how large the world is.
 *
 * What a query passes over is Rapier's to know as far as it can be: groups
 * for layers and stand-ins (groups3d.ts), and its flag for dynamic bodies,
 * which are the loose ones. A function it calls for every collider it comes
 * across is for the rest: with one, the queries of a crowd among crates took
 * half as long again.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { OverlapShape3D, PhysicsPort3D, PhysicsQuat, PhysicsQueryFilter3D, PhysicsVec3, RaycastHit3D, SphereHit3D } from '@thirdlight/runtime';

import { finite, isQuat, isVec3 } from './checks3d';
import type { CollisionGroups } from './groups3d';
import { castBall } from './sweep3d';

const IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };

/** m: a ray or a ball goes this far at most, and a query's shape reaches this far from its centre. */
const FARTHEST = 10000;
const WIDEST = 500;
/** The most objects an overlap names. */
const MOST = 64;

/** Which colliders a query or a sweep looks at. */
export type ColliderPredicate = (c: RAPIER.Collider) => boolean;

/** Both predicates (either may be absent). */
export function bothPredicates(a: ColliderPredicate | undefined, b: ColliderPredicate | undefined): ColliderPredicate | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return (c) => a(c) && b(c);
}

/** What the queries read of the port. */
export interface QueryWorld {
  /** The world, once the caller (`op`) can ask it. */
  world(op: string): RAPIER.World;
  readonly groups: CollisionGroups;
  /** The objects the level's colliders belong to, by the colliders' handles. */
  readonly infoByHandle: ReadonlyMap<number, { readonly entityId: string }>;
  /** The first character's capsule, which no query finds. */
  own(): RAPIER.Collider;
  /** Leaves out the other characters, and stand-ins no group tells apart (undefined: there are none). */
  others(): ColliderPredicate | undefined;
  /** What holds a character (undefined: everything does). */
  firm(): ColliderPredicate | undefined;
  /** Whether a heightfield is among the colliders. */
  fields(): boolean;
}

/** An overlap query's Rapier shape, or null for a bad one. */
function overlapShapeOf(shape: OverlapShape3D): RAPIER.Shape | null {
  const ok = (v: unknown): v is number => finite(v) && v > 0;
  const upTo = (v: number): number => Math.min(v, WIDEST);
  if (shape?.type === 'box' && ok(shape.hx) && ok(shape.hy) && ok(shape.hz)) return new RAPIER.Cuboid(upTo(shape.hx), upTo(shape.hy), upTo(shape.hz));
  if (shape?.type === 'sphere' && ok(shape.radius)) return new RAPIER.Ball(upTo(shape.radius));
  if (shape?.type === 'capsule' && ok(shape.radius) && finite(shape.halfHeight) && shape.halfHeight >= 0) return new RAPIER.Capsule(upTo(shape.halfHeight), upTo(shape.radius));
  if (shape?.type === 'cylinder' && ok(shape.radius) && ok(shape.halfHeight)) return new RAPIER.Cylinder(upTo(shape.halfHeight), upTo(shape.radius));
  return null;
}

/** The port's queries. */
export type Queries3D = Required<Pick<PhysicsPort3D, 'raycast' | 'castSphere' | 'overlap'>>;

export function queries3D(w: QueryWorld): Queries3D {
  const { infoByHandle } = w;
  /** The colliders of the objects a filter accepts. */
  const accepted = (accept: NonNullable<PhysicsQueryFilter3D['accept']>): ColliderPredicate => (c) => {
    const id = infoByHandle.get(c.handle)?.entityId;
    return id !== undefined && accept(id) === true;
  };
  const predicateOf = (filter: PhysicsQueryFilter3D | undefined): ColliderPredicate | undefined =>
    bothPredicates(bothPredicates(w.others(), filter?.holds === true ? w.firm() : undefined), filter?.accept === undefined ? undefined : accepted(filter.accept));
  const flagsOf = (filter: PhysicsQueryFilter3D | undefined): RAPIER.QueryFilterFlags | undefined => (filter?.loose === false ? RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC : undefined);
  /** A direction as a unit vector (null: it has none, or the rest of the question is no good either). */
  const unit = (origin: PhysicsVec3, direction: PhysicsVec3, maxDistance: number): PhysicsVec3 | null => {
    const len = Math.hypot(direction.x, direction.y, direction.z);
    if (!(len > 0) || !finite(maxDistance) || maxDistance <= 0 || !isVec3(origin)) return null;
    return { x: direction.x / len, y: direction.y / len, z: direction.z / len };
  };
  return {
    raycast(origin: PhysicsVec3, direction: PhysicsVec3, maxDistance: number, filter?: PhysicsQueryFilter3D): RaycastHit3D | null {
      const world = w.world('raycast');
      const u = unit(origin, direction, maxDistance);
      if (u === null) return null;
      const ray = new RAPIER.Ray({ x: origin.x, y: origin.y, z: origin.z }, u);
      const hit = world.castRayAndGetNormal(ray, Math.min(maxDistance, FARTHEST), true, flagsOf(filter), w.groups.query(filter?.layers), w.own(), undefined, predicateOf(filter));
      if (hit === null) return null;
      const entityId = infoByHandle.get(hit.collider.handle)?.entityId;
      const t = hit.timeOfImpact;
      return entityId === undefined ? null : { entityId, distance: t, normal: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z }, point: { x: origin.x + u.x * t, y: origin.y + u.y * t, z: origin.z + u.z * t } };
    },

    /** How far a ball moves before it meets a collider; what it starts in does not stop it (a target standing against a wall), only what it moves into. */
    castSphere(origin: PhysicsVec3, direction: PhysicsVec3, radius: number, maxDistance: number, filter?: PhysicsQueryFilter3D): SphereHit3D | null {
      const world = w.world('castSphere');
      const u = unit(origin, direction, maxDistance);
      if (u === null || !finite(radius) || radius <= 0) return null;
      const hit = castBall(world, { x: origin.x, y: origin.y, z: origin.z }, u, Math.min(radius, WIDEST), Math.min(maxDistance, FARTHEST), { flags: flagsOf(filter), groups: w.groups.query(filter?.layers), exclude: w.own(), predicate: predicateOf(filter) }, w.fields());
      if (hit === null) return null;
      const entityId = infoByHandle.get(hit.collider.handle)?.entityId;
      return entityId === undefined ? null : { entityId, distance: hit.distance, normal: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z } };
    },

    overlap(shape: OverlapShape3D, center: PhysicsVec3, rotation?: PhysicsQuat, filter?: PhysicsQueryFilter3D): string[] {
      const world = w.world('overlap');
      const s = isVec3(center) && (rotation === undefined || isQuat(rotation)) ? overlapShapeOf(shape) : null;
      if (s === null) return [];
      const ids = new Set<string>();
      world.intersectionsWithShape({ x: center.x, y: center.y, z: center.z }, rotation ?? IDENTITY_Q, s, (c) => {
        const id = infoByHandle.get(c.handle)?.entityId;
        if (id !== undefined) ids.add(id);
        return ids.size < MOST;
      }, flagsOf(filter), w.groups.query(filter?.layers), w.own(), undefined, predicateOf(filter));
      return [...ids].sort();
    },
  };
}
