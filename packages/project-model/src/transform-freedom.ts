/**
 * What an object's components leave its transform to do. The scene's
 * validation refuses the rest (a spawn's and a structure's transform, a
 * physics body's turn and scale); whoever turns or scales several objects at
 * once asks here first, so that one of them does not refuse the others' edit.
 */
import { colliderShapeParts } from './collider-shapes';

export interface TransformFreedom {
  /** `upright`: about the vertical axis only. */
  readonly turn: 'free' | 'upright' | 'none';
  /** `uniform`: by the same factor on every axis. */
  readonly scale: 'free' | 'uniform' | 'none';
}

const ROUND = new Set<unknown>(['sphere', 'capsule', 'cylinder']);

/** `components`: the object's, as a scene stores them. */
export function transformFreedom(components: Readonly<Record<string, unknown>>): TransformFreedom {
  if (components['playerSpawn'] !== undefined || components['controller'] !== undefined) return { turn: 'none', scale: 'none' };
  if (components['voxelStructure'] !== undefined) return { turn: 'upright', scale: 'none' };
  const shape = (components['collider'] as { shape?: unknown } | undefined)?.shape;
  return { turn: 'free', scale: colliderShapeParts(shape).some((part) => ROUND.has(part['type'])) ? 'uniform' : 'free' };
}
