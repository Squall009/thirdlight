/**
 * Spawned copies wear their prefab's parts, in a real runtime and on the real
 * models realization of the page:
 *
 * - 400 networked copies of a prefab wearing a chest and boots, spawned in one
 *   step (`ctx.net.objects.spawn`), all answer the prefab's slots through
 *   `ctx.parts` once released, and the page, given the spawned documents as the
 *   scene sync gives them, wears both parts on all 400 (real GLB files);
 * - a copy spawned one at a time (`ctx.spawn`) wears them too;
 * - a slot written on 100 copies stays with them through despawn and the pool:
 *   the 100 new ids that take the pooled copies wear what was written, the
 *   other 300 still the prefab's slots.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { frameSliceMs } from '@thirdlight/shared';
import { SPAWN_COST_MS, createResourceManager } from '@thirdlight/runtime';
import { CHARACTER_PART_KEY, createModelsRealization, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';

import { modelRefsOf } from '../../../packages/three-adapter/src/entity-refs';
import { skinnedFigureGlb } from '../../support/skinned-figures';
import { startNet, T } from '../net/net-objects-harness';

type Any = any;
const COPIES = 400;
const JOINTS = 22;
const RIG = 'asset-rig';
const CHEST = 'asset-chest';
const CHEST_B = 'asset-chest-b';
const BOOTS = 'asset-boots';
const PART_RIGS = { [CHEST]: RIG, [CHEST_B]: RIG, [BOOTS]: RIG };
const SLOTS = { chest: { asset: CHEST }, boots: { asset: BOOTS } };
const PREFABS = [
  {
    prefabId: 'walker',
    displayName: 'walker',
    createdRevision: 1,
    entityCount: 1,
    depth: 1,
    entities: [{ localId: 'walker-root', components: { transform: T([0, 0, 0]), netObject: { space: 'game', netId: 0 }, model: { asset: { assetId: RIG } }, parts: { slots: SLOTS } } }],
  },
];
const FILES: Record<string, Uint8Array> = {
  [RIG]: skinnedFigureGlb({ seed: 7, jointCount: JOINTS, from: 0, to: 10 }),
  [CHEST]: skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 10, to: 16, clip: false, materialName: 'chest' }),
  [BOOTS]: skinnedFigureGlb({ seed: 2, jointCount: JOINTS, from: 16, to: 22, clip: false, materialName: 'boots' }),
};
const ROWS: SceneAdapterModelAsset[] = Object.keys(FILES).map((assetId) => ({ assetId, version: 1, sourceDigest: 'ab'.repeat(32), ...(assetId !== RIG ? { partFor: RIG } : {}) }));

describe('spawned copies wear their prefab\'s parts', () => {
  it('400 networked copies and a single spawn wear the prefab\'s slots; a pooled copy keeps what was written on it', { timeout: 120_000 }, async () => {
    let order: ((ctx: Any) => unknown) | null = null;
    let got: unknown = null;
    const h = startNet([], 1000, (ctx) => {
      if (order !== null) got = order(ctx);
      order = null;
    }, undefined, { prefabs: PREFABS, partRigs: PART_RIGS });
    try {
      const rt = h.rt;
      const parts = rt.entityAccess.parts.api;
      const find = (netId: number): string => rt.net.objects.api.find('game', netId);
      const wearing = (ids: readonly string[], slot: string, asset: string): number => ids.filter((id) => parts.get(id, slot) === asset).length;
      for (let i = 0; i < 4; i++) h.tick();
      const perStep = Math.floor(frameSliceMs('netSpawn') / SPAWN_COST_MS + 1e-9);
      const crowd = (from: number, n: number) => ({ prefab: 'walker', ids: Uint32Array.from({ length: n }, (_, i) => from + i), positions: new Float32Array(3 * n) });

      order = (ctx) => ctx.net.objects.spawn('game', crowd(1, COPIES));
      h.tick();
      expect(got).toBe(COPIES);
      for (let k = 0; k < Math.ceil(COPIES / perStep); k++) h.tick();
      const ids = Array.from({ length: COPIES }, (_, i) => find(i + 1));
      expect(ids.every((id) => typeof id === 'string')).toBe(true);
      expect([wearing(ids, 'chest', CHEST), wearing(ids, 'boots', BOOTS)]).toEqual([COPIES, COPIES]);

      // The page: the spawned documents (as the scene sync hands them over) realized on the real models realization.
      const docs = (rt.sceneSet().spawned as { id: string; components: unknown }[]).filter((e) => ids.includes(e.id));
      expect(docs).toHaveLength(COPIES);
      const holders = new Map<string, THREE.Object3D>();
      const made = createModelsRealization({
        schemaVersion: 4,
        models: { assets: ROWS, animation: [], resolveBytes: async (assetId) => FILES[assetId]!.slice().buffer },
        loader: createGltfLoaderPort(),
        modelEntities: new Map(),
        modelAnimationEntities: new Map(),
        resources: createResourceManager(),
        holderFor: (id) => {
          let o = holders.get(id);
          if (o === undefined) holders.set(id, (o = new THREE.Group()));
          return o;
        },
        viewFor: () => null,
      });
      if (!made.ok) throw new Error(made.error.message);
      const page = made.realization;
      page.addEntities(modelRefsOf(docs));
      const worn = (root: THREE.Object3D | undefined): string => {
        const out: string[] = [];
        root?.traverse((o) => {
          const m = o as THREE.SkinnedMesh;
          if (m.isSkinnedMesh === true && m.userData[CHARACTER_PART_KEY] !== undefined) out.push(`${m.userData[CHARACTER_PART_KEY]}:${(m.material as THREE.Material).name}`);
        });
        return out.sort().join(',');
      };
      // Files load on first use: wait (bounded) until every holder has its parts or nothing changes.
      const dressed = (): number => ids.filter((id) => worn(holders.get(id)) === 'boots:boots,chest:chest').length;
      for (let i = 0; i < 500 && dressed() < COPIES; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(dressed()).toBe(COPIES);
      expect(page.partsCounters()).toMatchObject({ failed: 0 });
      page.dispose();

      // One copy spawned on its own wears them too (a networked object of its own: one more row).
      order = (ctx) => ctx.spawn('walker', { position: [0, 0, 9] });
      h.tick();
      h.tick();
      const single = got as string;
      expect([parts.get(single, 'chest'), parts.get(single, 'boots')]).toEqual([CHEST, BOOTS]);

      // A slot written on 100 copies: despawned, pooled, taken by 100 new ids, still worn; the rest keep the prefab's.
      order = (ctx) => ctx.parts.setMany(ids.slice(0, 100).map((entityId) => ({ entityId, slot: 'chest', assetId: CHEST_B })));
      h.tick();
      expect(got).toBe(100);
      order = (ctx) => ctx.net.objects.despawn('game', Uint32Array.from({ length: 100 }, (_, i) => i + 1));
      h.tick();
      h.tick();
      expect(rt.net.objects.counts()).toMatchObject({ pooled: 100 });
      order = (ctx) => ctx.net.objects.spawn('game', crowd(1001, 100));
      h.tick();
      for (let k = 0; k < Math.ceil(100 / perStep); k++) h.tick();
      expect(rt.net.objects.counts()).toMatchObject({ rows: COPIES + 1, pooled: 0, queued: 0 });
      const taken = Array.from({ length: 100 }, (_, i) => find(1001 + i));
      expect(new Set(taken)).toEqual(new Set(ids.slice(0, 100)));
      expect([wearing(taken, 'chest', CHEST_B), wearing(taken, 'boots', BOOTS)]).toEqual([100, 100]);
      expect(wearing(ids.slice(100), 'chest', CHEST)).toBe(COPIES - 100);
      expect(rt.getDiagnostics().diagnostics.errors ?? []).toEqual([]);
    } finally {
      h.dispose();
    }
  });
});
