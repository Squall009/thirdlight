/**
 * Parts on characters in the models realization, on real GLB files made in
 * code and loaded by the real GLTFLoader port in Node (the page's resource
 * manager holding them):
 *
 * - A swap mid-clip keeps the rig instance (the animator player's key) and the
 *   mixer's action time: the animator is never restarted.
 * - 150 characters wearing one part share one geometry and one material.
 * - 1,000 swaps bring the files held, the worn parts, their meshes and
 *   material copies back to where they started.
 * - Every skinned mesh of a character carries its one sphere, which holds the
 *   bind bounds of the body and its parts.
 * - A part with a bone the rig lacks draws nothing and is listed in
 *   `failures()`; a part being loaded leaves the old one drawn until it is ready.
 */
import * as THREE from 'three';
import { createResourceManager } from '@thirdlight/runtime';
import { CHARACTER_PART_KEY, createModelsRealization, type ModelsRealization, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { describe, expect, it } from 'vitest';

import { skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 22;
const RIG = 'asset-rig';
const CHEST_A = 'asset-chest-a';
const CHEST_B = 'asset-chest-b';
const HELM = 'asset-helm';
const ODD = 'asset-odd';

const FILES: Record<string, Uint8Array> = {
  [RIG]: skinnedFigureGlb({ seed: 7, jointCount: JOINTS, from: 0, to: 10 }),
  [CHEST_A]: skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 10, to: 16, clip: false, materialName: 'chestA' }),
  [CHEST_B]: skinnedFigureGlb({ seed: 2, jointCount: JOINTS, from: 10, to: 17, clip: false, materialName: 'chestB', radius: 0.3 }),
  [HELM]: skinnedFigureGlb({ seed: 3, jointCount: JOINTS, from: 18, to: 22, clip: false, materialName: 'helm', radius: 0.4 }),
  // Two bones the rig lacks.
  [ODD]: skinnedFigureGlb({ seed: 4, jointCount: 24, from: 20, to: 24, clip: false, materialName: 'odd' }),
};
const ROWS: SceneAdapterModelAsset[] = Object.keys(FILES).map((assetId) => ({ assetId, version: 1, sourceDigest: 'ab'.repeat(32), ...(assetId !== RIG ? { partFor: RIG } : {}) }));

interface Realized {
  r: ModelsRealization;
  resources: ReturnType<typeof createResourceManager>;
  holders: Map<string, THREE.Object3D>;
  /** Bytes reads by asset (a gate may hold one back). */
  reads: Map<string, number>;
}

function realize(entities: readonly string[], slots: (id: string) => Record<string, { asset: string | null; castShadow?: false }>, gate?: { asset: string; open: Promise<void> }): Realized {
  const resources = createResourceManager();
  const holders = new Map<string, THREE.Object3D>();
  const reads = new Map<string, number>();
  const made = createModelsRealization({
    schemaVersion: 4,
    models: {
      assets: ROWS,
      animation: [],
      resolveBytes: async (assetId) => {
        reads.set(assetId, (reads.get(assetId) ?? 0) + 1);
        if (gate !== undefined && gate.asset === assetId) await gate.open;
        return FILES[assetId]!.slice().buffer;
      },
    },
    loader: createGltfLoaderPort(),
    modelEntities: new Map(entities.map((id) => [id, RIG])),
    modelAnimationEntities: new Map(),
    modelShared: new Set(entities),
    modelParts: new Map(entities.map((id) => [id, slots(id)])),
    resources,
    holderFor: (id) => {
      let h = holders.get(id);
      if (h === undefined) holders.set(id, (h = new THREE.Group()));
      return h;
    },
    viewFor: () => null,
  });
  if (!made.ok) throw new Error(made.error.message);
  return { r: made.realization, resources, holders, reads };
}

const skinnedOf = (root: THREE.Object3D): THREE.SkinnedMesh[] => {
  const out: THREE.SkinnedMesh[] = [];
  root.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && out.push(o as THREE.SkinnedMesh)));
  return out;
};
const partMeshes = (root: THREE.Object3D): THREE.SkinnedMesh[] => skinnedOf(root).filter((m) => m.userData[CHARACTER_PART_KEY] !== undefined);
const ticks = (n = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, n));

describe('parts on a character', () => {
  it('a swap mid-clip keeps the rig instance and the mixer\'s action time', async () => {
    const { r } = realize(['c1'], () => ({ chest: { asset: CHEST_A } }));
    expect(await r.settled()).toMatchObject({ ok: true });
    const before = r.instanceOf('c1')!.instance;
    const mixer = new THREE.AnimationMixer(before.root);
    const action = mixer.clipAction(before.animationClips()[0]!).play();
    mixer.update(0.6);
    const time = action.time;
    r.setParts('c1', { chest: { asset: CHEST_B } });
    await ticks(20);
    expect(partMeshes(before.root).map((m) => (m.material as THREE.Material).name)).toEqual(['chestB']);
    expect(r.instanceOf('c1')!.instance).toBe(before);
    expect(action.time).toBe(time);
    expect(mixer.existingAction(before.animationClips()[0]!)).toBe(action);
    // The part follows the same skeleton the mixer poses.
    expect(new Set(skinnedOf(before.root).map((m) => m.skeleton)).size).toBe(1);
    r.dispose();
  });

  it('150 characters wearing one part share one geometry and one material', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `c${i}`);
    const { r, holders, reads } = realize(ids, () => ({ chest: { asset: CHEST_A } }));
    expect(await r.settled()).toMatchObject({ ok: true, instances: 150 });
    const meshes = ids.flatMap((id) => partMeshes(holders.get(id)!));
    expect(meshes).toHaveLength(150);
    expect(new Set(meshes.map((m) => m.geometry)).size).toBe(1);
    expect(new Set(meshes.map((m) => m.material)).size).toBe(1);
    // One skeleton a character, never shared between characters.
    expect(new Set(meshes.map((m) => m.skeleton)).size).toBe(150);
    expect(reads.get(CHEST_A)).toBe(1);
    expect(r.partsCounters()).toMatchObject({ characters: 150, worn: 150, meshes: 150, loading: 0, failed: 0 });
    r.dispose();
  });

  it('1,000 swaps bring the held files, worn parts, meshes and material copies back to the start', async () => {
    const { r, resources, holders } = realize(['c1'], () => ({ chest: { asset: CHEST_A }, head: { asset: HELM } }));
    expect(await r.settled()).toMatchObject({ ok: true });
    // Chest B worn once and taken off again: what is held after the settle is the start.
    r.setParts('c1', { chest: { asset: CHEST_B }, head: { asset: HELM } });
    await ticks(20);
    r.setParts('c1', { chest: { asset: CHEST_A }, head: { asset: HELM } });
    resources.settle();
    const start = { parts: r.partsCounters(), models: r.counters(), resident: resources.observe().resident, children: holders.get('c1')!.children[0]!.children.length };
    expect(start.parts).toMatchObject({ worn: 2, meshes: 2, materials: 2, holders: 2 });
    for (let i = 0; i < 1000; i += 1) {
      r.setParts('c1', { chest: { asset: i % 2 === 0 ? CHEST_B : CHEST_A }, head: { asset: i % 3 === 0 ? null : HELM } });
      await ticks(0);
    }
    r.setParts('c1', { chest: { asset: CHEST_A }, head: { asset: HELM } });
    await ticks(20);
    resources.settle();
    expect(r.partsCounters()).toEqual(start.parts);
    expect(r.counters()).toEqual(start.models);
    expect(resources.observe().resident).toEqual(start.resident);
    expect(holders.get('c1')!.children[0]!.children.length).toBe(start.children);
    r.setParts('c1', null);
    expect(r.partsCounters()).toMatchObject({ worn: 0, meshes: 0, materials: 0, holders: 0 });
    r.dispose();
  });

  it('every skinned mesh of a character carries its one sphere, holding the body and its parts', async () => {
    const { r, holders } = realize(['c1'], () => ({ chest: { asset: CHEST_B }, head: { asset: HELM } }));
    expect(await r.settled()).toMatchObject({ ok: true });
    const root = holders.get('c1')!.children[0]!;
    root.updateMatrixWorld(true);
    const meshes = skinnedOf(root);
    expect(meshes).toHaveLength(3);
    const spheres = meshes.map((m) => m.boundingSphere!.clone().applyMatrix4(m.matrixWorld));
    for (const s of spheres) {
      expect(s.center.distanceTo(spheres[0]!.center)).toBeLessThan(1e-6);
      expect(Math.abs(s.radius - spheres[0]!.radius)).toBeLessThan(1e-6);
    }
    // From the root (y 0) to the helm's top (y 1.6), with the margin.
    const sphere = spheres[0]!;
    expect(sphere.containsPoint(new THREE.Vector3(0, 0, 0))).toBe(true);
    expect(sphere.containsPoint(new THREE.Vector3(0.4, 1.6, 0))).toBe(true);
    expect(sphere.radius).toBeGreaterThan(0.8);
    r.dispose();
  });

  it('a part with a bone the rig lacks draws nothing and is listed in failures()', async () => {
    const { r, holders } = realize(['c1'], () => ({ chest: { asset: CHEST_A }, hat: { asset: ODD } }));
    expect(await r.settled()).toMatchObject({ ok: true });
    const root = holders.get('c1')!.children[0]!;
    expect(partMeshes(root).map((m) => (m.material as THREE.Material).name)).toEqual(['chestA']);
    expect(r.failures().get(ODD)).toMatchObject({ code: 'part_bones_missing' });
    expect(r.failures().get(ODD)!.message).toContain("'joint22', 'joint23'");
    r.dispose();
  });

  it('while a new part loads the old one stays drawn; it is replaced once ready', async () => {
    let open!: () => void;
    const gate = { asset: CHEST_B, open: new Promise<void>((resolve) => (open = resolve)) };
    const { r, holders } = realize(['c1'], () => ({ chest: { asset: CHEST_A } }), gate);
    expect(await r.settled()).toMatchObject({ ok: true });
    const root = holders.get('c1')!.children[0]!;
    r.setParts('c1', { chest: { asset: CHEST_B } });
    await ticks(20);
    expect(partMeshes(root).map((m) => (m.material as THREE.Material).name)).toEqual(['chestA']);
    expect(r.partsCounters()).toMatchObject({ worn: 1, loading: 1 });
    open();
    await ticks(20);
    expect(partMeshes(root).map((m) => (m.material as THREE.Material).name)).toEqual(['chestB']);
    expect(r.partsCounters()).toMatchObject({ worn: 1, loading: 0, holders: 1 });
    // A slot with its shadow off casts none.
    r.setParts('c1', { chest: { asset: CHEST_B, castShadow: false } });
    expect(partMeshes(root).every((m) => !m.castShadow)).toBe(true);
    r.dispose();
  });
});
