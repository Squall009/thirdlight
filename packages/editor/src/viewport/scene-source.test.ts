/**
 * The authored scene drawn through the scene adapter (no renderer needed:
 * `sync` brings the adapter's world up to date): documents, world matrices,
 * edits that realize an entity again or only move it, overlays that ride on
 * an entity, inactive objects and the editor lighting rig.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createSceneAdapter, type SceneAdapter } from '@thirdlight/three-adapter';

import type { ProjectedEntity } from '../session/projection';
import { SceneSource } from './scene-source';

function entity(id: string, over: Partial<ProjectedEntity> = {}): ProjectedEntity {
  const position = over.position ?? [0, 0, 0];
  return {
    id,
    name: id,
    parentId: null,
    kind: 'box',
    active: true,
    visible: true,
    locked: false,
    static: false,
    keepLoaded: false,
    tags: 0,
    position,
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    sceneId: 'scene-main',
    components: { transform: { position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, box: { size: [1, 1, 1], material: { color: '#808080' } } },
    ...over,
  };
}

function setup(entities: ProjectedEntity[]): { source: SceneSource; adapter: SceneAdapter } {
  const source = new SceneSource({ assetKey: () => '', sheetKey: () => '', sheet: () => undefined, instanceChunkSize: () => undefined });
  source.setCamera(new THREE.PerspectiveCamera());
  source.sync(entities, null);
  const adapter = createSceneAdapter(null, { runtime: source, snapshot: { scene: { schemaVersion: 4, entities: [] }, scenes: [] } as never });
  adapter.sync!();
  return { source, adapter };
}

const at = (adapter: SceneAdapter, id: string): number[] => {
  const m = new THREE.Matrix4();
  expect(adapter.worldMatrix!(id, m)).toBe(true);
  return new THREE.Vector3().setFromMatrixPosition(m).toArray();
};

describe('SceneSource through the scene adapter', () => {
  it('draws the authored boxes with their world matrices, children under their parents', () => {
    const parent = entity('p', { kind: 'entity', position: [10, 0, 0], components: { transform: { position: [10, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } } });
    const child = entity('c', { parentId: 'p', position: [0, 2, 0] });
    const { adapter } = setup([parent, child]);
    expect(at(adapter, 'c')).toEqual([10, 2, 0]);
    // Only the box is in the scene; the logic-only parent has no Object3D.
    const meshes = adapter.threeScene!().children.filter((o) => (o as THREE.Mesh).isMesh === true);
    expect(meshes).toHaveLength(1);
    expect(adapter.entityOf!(meshes[0]!)).toBe('c');
    expect(adapter.entityObject!('p')).toBeNull();
  });

  it('a transform edit moves the entity; a component edit realizes it again', () => {
    const a = entity('a');
    const { source, adapter } = setup([a]);
    const node = adapter.entityObject!('a');
    const moved = entity('a', { position: [3, 0, 0] });
    source.sync([moved], [moved]);
    adapter.sync!();
    expect(at(adapter, 'a')).toEqual([3, 0, 0]);
    // The same node: nothing realized again for a move.
    expect(adapter.entityObject!('a')).toBe(node);
    const resized = entity('a', { position: [3, 0, 0], components: { ...moved.components, box: { size: [2, 2, 2], material: { color: '#808080' } } } });
    source.sync([resized], [resized]);
    adapter.sync!();
    expect(adapter.entityObject!('a')).not.toBe(node);
    expect(at(adapter, 'a')).toEqual([3, 0, 0]);
  });

  it('a sprite sheet that was read or edited makes its sprites again, and nothing else', () => {
    const version = { hero: '' };
    const source = new SceneSource({ assetKey: () => '', sheetKey: (id) => version[id as 'hero'], sheet: () => undefined, instanceChunkSize: () => undefined });
    const transform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const entities = [entity('a'), entity('s', { kind: 'entity', components: { transform, sprite: { sheet: 'hero' } } })];
    const docs = (): readonly unknown[] => {
      source.sync(entities, null);
      return source.sceneSet().batches.flatMap((b) => b.entities);
    };
    const [box, sprite] = docs();
    expect(docs()).toEqual([box, sprite]);
    version.hero = '1';
    const after = docs();
    expect([after[0] === box, after[1] === sprite]).toEqual([true, false]);
    expect(docs()[1]).toBe(after[1]);
  });

  it('a gizmo override draws the entity there until it is cleared', () => {
    const { source, adapter } = setup([entity('a')]);
    source.setOverride('a', { position: [0, 5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
    adapter.sync!();
    expect(at(adapter, 'a')).toEqual([0, 5, 0]);
    source.setOverride('a', null);
    adapter.sync!();
    expect(at(adapter, 'a')).toEqual([0, 0, 0]);
  });

  it('an overlay rides on its entity, stays when the entity is realized again, and hides with it', () => {
    const a = entity('a', { kind: 'entity', components: { transform: { position: [1, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }, position: [1, 0, 0] });
    const { source, adapter } = setup([a]);
    const icon = new THREE.Group();
    const line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
    icon.add(line);
    adapter.attachOverlay!('a', icon);
    adapter.sync!();
    const scene = adapter.threeScene!();
    expect(scene.children).toContain(line);
    expect(new THREE.Vector3().setFromMatrixPosition(line.matrixWorld).toArray()).toEqual([1, 0, 0]);
    // A component edit: the entity is realized again, the overlay comes back on it.
    const tagged = { ...a, components: { ...a.components, playerSpawn: {} } };
    source.sync([tagged], [tagged]);
    adapter.sync!();
    expect(scene.children).toContain(line);
    // Inactive: hidden with what rides on it.
    source.setHidden(new Set(['a']));
    adapter.sync!();
    expect(scene.children).not.toContain(line);
  });

  it('editor lighting replaces the scenes’ lights with the rig', () => {
    const sun = entity('sun', { kind: 'light', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, light: { type: 'directional', color: '#ffffff', intensity: 2, direction: [0, -1, 0] } } });
    const { source, adapter } = setup([sun]);
    const on = (): unknown => {
      const seen = adapter.diagnostics();
      return seen.ok ? seen.diagnostics.lights : seen.error;
    };
    expect(on()).toMatchObject({ directional: 'sun', ambient: null });
    source.setRig(true, [sun]);
    adapter.sync!();
    expect(on()).toMatchObject({ directional: expect.stringContaining('editor-rig:key'), ambient: expect.stringContaining('editor-rig:fill') });
    source.setRig(false, [sun]);
    adapter.sync!();
    expect(on()).toMatchObject({ directional: 'sun', ambient: null });
  });
});
