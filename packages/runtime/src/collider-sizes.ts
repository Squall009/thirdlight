/**
 * Whether a copy's colliders can be built at the scale a script gives it.
 * The physics port refuses a shape past its size limits (a hull shrunk until
 * it spans no volume, a length over the engine's bound), and a refusal while
 * a copy comes in stops the game; asked here first, the spawn is refused
 * instead. Pure: no I/O.
 */
import { MAX_LEN, spansVolume, type PrefabDefinition } from '@thirdlight/project-model';

import { colliderSpecs3D, type ColliderContext } from './collider-specs';
import type { ColliderPrimitive3D, ColliderShape3D } from './ports';
import type { SpawnPlacement } from './spawn';

const points = (flat: ArrayLike<number>): [number, number, number][] => Array.from({ length: flat.length / 3 }, (_, i) => [flat[3 * i]!, flat[3 * i + 1]!, flat[3 * i + 2]!]);

function primitiveProblem(s: ColliderPrimitive3D): 'large' | 'small' | null {
  const sizes = (...halves: number[]): 'large' | 'small' | null => (halves.some((v) => v > MAX_LEN) ? 'large' : halves.some((v) => !(v > 0)) ? 'small' : null);
  switch (s.type) {
    case 'box':
      return sizes(s.hx, s.hy, s.hz);
    case 'sphere':
      return sizes(s.radius);
    case 'capsule':
      return s.halfHeight > MAX_LEN ? 'large' : sizes(s.radius);
    case 'cylinder':
      return sizes(s.radius, s.halfHeight);
    case 'convex': {
      const p = points(s.points);
      return p.some((q) => q.some((v) => Math.abs(v) > MAX_LEN)) ? 'large' : spansVolume(p) ? null : 'small';
    }
    case 'mesh':
      return points(s.vertices).some((q) => q.some((v) => Math.abs(v) > MAX_LEN)) ? 'large' : null;
    default:
      return null;
  }
}

const partsOf = (shape: ColliderShape3D): readonly ColliderPrimitive3D[] => (shape.type === 'compound' ? shape.parts.map((p) => p.shape) : [shape]);

/** Why the colliders of a copy cannot be built at `placement`'s scale (null: they can, or it is the scale the prefab has). */
export function copyShapesProblem(def: PrefabDefinition, placement: SpawnPlacement, ctx?: ColliderContext): string | null {
  const authored = def.entities[0]!.components.transform.scale;
  if (placement.scale.every((v, i) => v === authored[i])) return null;
  if (!def.entities.some((e) => e.components.collider !== undefined)) return null;
  const { position, rotation, scale } = placement;
  const entities = def.entities.map((e, i) => ({ id: e.localId, parentId: e.parentLocalId ?? null, components: i === 0 ? { ...e.components, transform: { position, rotation, scale } } : e.components }));
  for (const spec of colliderSpecs3D(entities, ctx)) {
    for (const part of partsOf(spec.shape as ColliderShape3D)) {
      const problem = primitiveProblem(part);
      if (problem !== null) return `at this scale a collider of prefab "${def.prefabId}" is too ${problem} for the physics`;
    }
  }
  return null;
}
