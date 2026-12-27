/**
 * What packs make their prefabs with: objects put into the scene a pack is
 * added to, kept as a prefab, and taken out again.
 */
import type { Command, Vec3 } from './pieces.mts';

export type Json = Record<string, unknown>;

/** An object of the project's start scene: on its own, or under another one. */
export const make = (ref: string, name: string, at: Vec3, components: Json, more: { model?: string; parent?: string; rotation?: readonly number[]; tags?: readonly string[] } = {}): Command => ({
  op: 'createEntity',
  args: {
    sceneId: '$ref:scene', kind: more.model !== undefined ? 'model' : 'group', name,
    ...(more.tags !== undefined ? { tags: more.tags } : {}),
    ...(more.model !== undefined ? { model: { asset: { assetId: more.model } } } : {}),
    ...(more.parent !== undefined ? { parentId: `$ref:${more.parent}` } : {}),
    transform: { position: at, ...(more.rotation !== undefined ? { rotation: more.rotation } : {}) }, components,
  },
  ref,
});
export const script = (on: string, behaviorId: string, values: Json = {}): Command => ({ op: 'setBehaviorProperties', args: { entityId: `$ref:${on}`, behaviorId, values } });

/** A prefab made of what `parts` puts under the object `prefabId`; that one itself goes again. */
export const prefab = (prefabId: string, displayName: string, parts: readonly Command[]): Command[] => [
  ...parts,
  { op: 'createPrefab', args: { prefabId, displayName, sourceEntityId: `$ref:${prefabId}` } },
  { op: 'deleteEntity', args: { entityId: `$ref:${prefabId}` } },
];
