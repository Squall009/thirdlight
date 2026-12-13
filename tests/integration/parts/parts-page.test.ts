/**
 * The parts a running game wrote, worn on the page: the runtime's written
 * slots (`WrittenVisuals.parts`) reach the real models realization through
 * the page's sync, on real GLB files loaded by the real GLTFLoader port in
 * Node:
 *
 * - each written object gets its authored slots with the written ones over
 *   them, once per change (an unchanged revision gives nothing again);
 * - an object written before it is on the page wears its slots when it comes;
 * - writes gone (a new run, a load) put the authored slots back;
 * - a part the rig cannot wear is reported once to the problems, beside
 *   `failures()` and the diagnostics' counters.
 */
import * as THREE from 'three';
import { createResourceManager } from '@thirdlight/runtime';
import { CHARACTER_PART_KEY, PartWritesSync, createModelsRealization, type ModelsRealization, type PartWritesLike, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import type { PartSlot } from '@thirdlight/project-model';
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
const AUTHORED: Record<string, PartSlot> = { chest: { asset: CHEST_A } };

function realize(ids: readonly string[]): { r: ModelsRealization; holders: Map<string, THREE.Object3D> } {
  const holders = new Map<string, THREE.Object3D>();
  const made = createModelsRealization({
    schemaVersion: 4,
    models: { assets: ROWS, animation: [], resolveBytes: async (assetId) => FILES[assetId]!.slice().buffer },
    loader: createGltfLoaderPort(),
    modelEntities: new Map(ids.map((id) => [id, RIG])),
    modelAnimationEntities: new Map(),
    modelShared: new Set(ids),
    modelParts: new Map(ids.map((id) => [id, AUTHORED])),
    resources: createResourceManager(),
    holderFor: (id) => {
      let h = holders.get(id);
      if (h === undefined) holders.set(id, (h = new THREE.Group()));
      return h;
    },
    viewFor: () => null,
  });
  if (!made.ok) throw new Error(made.error.message);
  return { r: made.realization, holders };
}

const worn = (root: THREE.Object3D): string[] => {
  const out: string[] = [];
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh === true && m.userData[CHARACTER_PART_KEY] !== undefined) out.push(`${m.userData[CHARACTER_PART_KEY]}:${(m.material as THREE.Material).name}`);
  });
  return out.sort();
};
const ticks = (n = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, n));

describe('written parts on the page', () => {
  it('wears what the runtime wrote over the authored slots, once per change, and the authored slots when the writes go', async () => {
    const { r, holders } = realize(['c1', 'c2']);
    expect(await r.settled()).toMatchObject({ ok: true });
    const calls: string[] = [];
    const target = { setParts: (id: string, s: Readonly<Record<string, PartSlot>> | null) => void (calls.push(id), r.setParts(id, s)), partsCounters: () => r.partsCounters(), failures: () => r.failures() };
    const onPage = new Set(['c1', 'c2']);
    const components = (id: string): unknown => (onPage.has(id) ? { model: { asset: { assetId: RIG } }, parts: { slots: AUTHORED } } : undefined);
    const problems: [string, string][] = [];
    const sync = new PartWritesSync((code, message) => void problems.push([code, message]));
    const slots = new Map<string, Readonly<Record<string, PartSlot>>>([
      ['c1', Object.freeze({ chest: { asset: CHEST_B } })],
      ['c2', Object.freeze({ helm: { asset: HELM } })],
      ['c3', Object.freeze({ helm: { asset: HELM } })],
    ]);
    let writes: PartWritesLike = { revision: 1, slots };
    sync.update(writes, components, target);
    await ticks();
    expect(worn(holders.get('c1')!)).toEqual(['chest:chestB']);
    expect(worn(holders.get('c2')!)).toEqual(['chest:chestA', 'helm:helm']);
    expect(calls.sort()).toEqual(['c1', 'c2']);
    // The same revision again: nothing is given again.
    for (let i = 0; i < 10; i += 1) sync.update(writes, components, target);
    expect(calls).toHaveLength(2);
    // c3 comes to the page: it wears its written slots then (it was written before it came).
    onPage.add('c3');
    sync.update(writes, components, target);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toBe('c3');
    // A part with bones the rig lacks: drawn nowhere, reported once, listed in failures() and the counters.
    slots.set('c1', Object.freeze({ chest: { asset: CHEST_B }, hat: { asset: ODD } }));
    writes = { revision: 2, slots };
    sync.update(writes, components, target);
    await ticks();
    for (let i = 0; i < 5; i += 1) sync.update(writes, components, target);
    expect(calls).toHaveLength(4);
    expect(problems).toHaveLength(1);
    expect(problems[0]![0]).toBe('part_bones_missing');
    expect(problems[0]![1]).toContain(ODD);
    expect(r.failures().get(ODD)).toMatchObject({ code: 'part_bones_missing' });
    expect(r.partsCounters()).toMatchObject({ failed: 1 });
    expect(worn(holders.get('c1')!)).toEqual(['chest:chestB']);
    // The writes go (a new run): every object wears its authored slots again.
    writes = { revision: 3, slots: new Map() };
    sync.update(writes, components, target);
    await ticks();
    expect(worn(holders.get('c1')!)).toEqual(['chest:chestA']);
    expect(worn(holders.get('c2')!)).toEqual(['chest:chestA']);
    expect(calls).toHaveLength(7);
    r.dispose();
  });
});
