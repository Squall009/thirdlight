/**
 * What a loose body (an object with a `physicsBody`) is made of.
 *
 * A body is one solid thing: the colliders of the objects under it are part
 * of it (a table's legs, a cart's sides), down to an object that is a body of
 * its own or that something else moves (a mover, a networked object). Unity's
 * rigidbodies take their children's colliders the same way. A part lies where
 * it was when the body was made, or when a part last came, went or was
 * switched; a script or an animation that moves it afterwards moves its
 * picture, not the shape.
 *
 * The body's collider answers for all of them: its layers count, and a ray
 * that hits a part names the body.
 *
 * Pure: no I/O, no three.js.
 */
import { isPlainObject, quatMultiply } from '@thirdlight/shared';
import { physicsBodyOf } from '@thirdlight/project-model';

import { rotate3 } from './geometry3';
import type { ColliderShape3D, StaticColliderSpec3D } from './ports';
import type { LooseBodySpec3D } from './ports-bodies';

/** What an object is to the colliders under it: a loose body they are part of, something that moves by itself (they follow it), or neither. */
export type CarrierKind = 'body' | 'moves' | null;

/** Parent chains deeper than this are not followed (a cycle cannot hang a step). */
const MAX_CHAIN = 64;

type Part = Extract<ColliderShape3D, { type: 'compound' }>['parts'][number];

export function carrierKindOf(components: unknown): CarrierKind {
  if (!isPlainObject(components)) return null;
  if (components['mover'] !== undefined || components['netTransform'] !== undefined || components['controller'] !== undefined) return 'moves';
  return components['physicsBody'] !== undefined && components['collider'] !== undefined ? 'body' : null;
}

/** The loose body an object's collider is part of (null: none, it stands for itself). */
export function carrierOf(id: string, parentOf: (id: string) => string | null | undefined, kindOf: (id: string) => CarrierKind): string | null {
  if (kindOf(id) !== null) return null;
  let at = parentOf(id);
  for (let depth = 0; at !== null && at !== undefined && depth < MAX_CHAIN; depth += 1) {
    const kind = kindOf(at);
    if (kind !== null) return kind === 'body' ? at : null;
    at = parentOf(at);
  }
  return null;
}

/** The port's form of a `physicsBody`. */
export function looseSpecOf(component: unknown): LooseBodySpec3D {
  const { startAsleep, ...rest } = physicsBodyOf(component);
  return { ...rest, asleep: startAsleep };
}

/** Whether a shape has an inside (a mesh and a heightfield are surfaces: no body is made of them). */
export function isSolid(shape: unknown): boolean {
  if (!isPlainObject(shape)) return false;
  if (shape['type'] === 'compound') return Array.isArray(shape['parts']) && (shape['parts'] as { shape?: unknown }[]).every((p) => isSolid(p.shape));
  return shape['type'] !== 'mesh' && shape['type'] !== 'heightfield';
}

/** Why a collider cannot be part of a body (null: it can). */
export function partProblem(spec: StaticColliderSpec3D): string | null {
  if (!isSolid(spec.shape)) return 'a mesh is a surface with no inside (use box, sphere, capsule, cylinder or convex)';
  return spec.oneWay === true ? 'a one-way collider only holds what stands on it' : null;
}

const partsOf = (shape: ColliderShape3D): readonly Part[] => (shape.type === 'compound' ? shape.parts : [{ shape, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }]);

/** A body's collider with the shapes of its parts on it, each where it lies in the body's frame. */
export function withParts(own: StaticColliderSpec3D, parts: readonly StaticColliderSpec3D[]): StaticColliderSpec3D {
  if (parts.length === 0) return own;
  const inverse = [-own.rotation.x, -own.rotation.y, -own.rotation.z, own.rotation.w];
  const all: Part[] = [...partsOf(own.shape as ColliderShape3D)];
  for (const p of parts) {
    const turn = quatMultiply(inverse, [p.rotation.x, p.rotation.y, p.rotation.z, p.rotation.w]);
    const at = rotate3(inverse, [p.position.x - own.position.x, p.position.y - own.position.y, p.position.z - own.position.z]);
    for (const s of partsOf(p.shape as ColliderShape3D)) {
      const o = rotate3(turn, [s.position.x, s.position.y, s.position.z]);
      const q = quatMultiply(turn, [s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w]);
      all.push({ shape: s.shape, position: { x: at[0] + o[0], y: at[1] + o[1], z: at[2] + o[2] }, rotation: { x: q[0], y: q[1], z: q[2], w: q[3] } });
    }
  }
  return { ...own, shape: { type: 'compound', parts: all } };
}
