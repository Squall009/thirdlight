/**
 * Archived in 48.7 (the clipped-decal store option went: nothing passed one): the case moved out of
 * clipped-decals.test.ts with the helpers it used, as they stood. Kept as record; not run.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it, vi } from 'vitest';

import { bakedDecalMaterialName, clipDecal, decalClipGlb } from '@thirdlight/project-model';

import { BATCH_KEY, createAutoBatcher } from './batching';
import { CLIPPED_DECAL_EMPTY_WAIT_MS, CLIPPED_DECAL_KEY, CLIPPED_DECAL_SETTLE_MS, ClippedDecals, CLIPPED_DECAL_STORE_PREFIX, isDecalSurface, type ClippedDecalStore, type ClippedDecalWorkers } from './clipped-decals';
import { answerDecalClipJob, type DecalClipJobRequest, type DecalClipReceiverData } from './decal-clip-worker';
import { DECAL_FADE_ATTRIBUTE } from './decal-material';
import { digestOf } from './material-graph';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { decalRenderOrderFor, installDecalDraw } from './mesh-decals';
import { DECAL_LAYERS_KEY, DECAL_SURFACE_KEY } from './projected-decals';
import { RenderGraph } from './render-graph';
import { STATIC_KEY } from './static-merge';
import { litScene, settle, testTexture, wgslOf, wgslRenderer } from './test-wgsl';

/** A decal material as the library makes one (any material with the decal drawing will do here). */
function decalMaterial(sortOrder = 0): THREE.Material {
  const m = new THREE.MeshStandardMaterial();
  installDecalDraw(m, { blend: 'blend', sortOrder });
  return m;
}

/** A floor `size` m square at height `y` (world), facing up, made of 2 × 2 m quads (a block chunk's top). */
function floor(size: number, y: number, mark: 'surface' | 'batch' = 'surface'): THREE.Mesh {
  const g = new THREE.PlaneGeometry(size, size, size / 2, size / 2);
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial());
  m.userData[mark === 'surface' ? DECAL_SURFACE_KEY : BATCH_KEY] = true;
  m.updateMatrixWorld(true);
  return m;
}

/** Down: the box's −Z along world −Y. */
const DOWN = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

interface Rig {
  graph: RenderGraph;
  clipped: ClippedDecals;
  materials: Map<string, THREE.Material>;
  frame(): void;
  decal(id: string, at: number[], decal: Record<string, unknown>, opts?: { rotation?: number[]; parent?: string; scope?: string | null }): void;
}

function rig(opts: { workers?: ClippedDecalWorkers | null; store?: ClippedDecalStore | null; surfacesIn?: () => boolean } = {}): Rig {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  const materials = new Map<string, THREE.Material>([['mark', decalMaterial(2)]]);
  const clipped = new ClippedDecals({
    node: (id) => graph.nodeFor(id) ?? null,
    dress: (mesh, id) => {
      const m = materials.get(id);
      if (m === undefined) return null;
      const before = mesh.material;
      mesh.material = m;
      return () => void (mesh.material = before);
    },
    workers: opts.workers ?? null,
    store: opts.store ?? null,
    changed: () => undefined,
    ...(opts.surfacesIn !== undefined ? { surfacesIn: opts.surfacesIn } : {}),
  });
  graph.onSurfaces(clipped);
  return {
    graph,
    clipped,
    materials,
    frame: () => {
      graph.update();
      clipped.beforeFrame();
    },
    decal: (id, at, decal, o = {}) => {
      graph.addEntity(id, o.parent ?? null);
      graph.world.setLocal(id, at, o.rotation ?? DOWN, [1, 1, 1]);
      graph.update();
      graph.nodeFor(id);
      clipped.set(id, { size: [1, 1, 1], material: 'mark', mode: 'clipped', ...decal } as never, o.scope === undefined ? 'scene-a' : o.scope);
    },
  };
}

const ys = (m: THREE.Mesh): number[] => [...new Set(Array.from({ length: m.geometry.getAttribute('position').count }, (_, i) => Math.round(m.geometry.getAttribute('position').getZ(i) * 1000) / 1000))];

describe('clipped decals', () => {
  it('an exported game finds its clips in the store on a second visit', async () => {
    const kept = new Map<string, Uint8Array>();
    const store: ClippedDecalStore = { get: async (k) => kept.get(k) ?? null, put: (k, b) => void kept.set(k, b) };
    const visit = async (): Promise<Rig> => {
      const r = rig({ store });
      r.graph.listStatic(floor(8, 0));
      r.decal('d1', [0.3, 0, 0.2], {});
      r.frame();
      r.frame();
      for (let i = 0; i < 4; i++) {
        await settle();
        r.frame();
      }
      return r;
    };
    const first = await visit();
    expect(first.clipped.diagnostics().made).toMatchObject({ page: 1, store: 0 });
    expect([...kept.keys()].every((k) => k.startsWith(CLIPPED_DECAL_STORE_PREFIX))).toBe(true);
    const second = await visit();
    expect(second.clipped.diagnostics().made).toMatchObject({ page: 0, store: 1 });
    const a = first.clipped.meshOf('d1')!.geometry.getAttribute('position').array;
    const b = second.clipped.meshOf('d1')!.geometry.getAttribute('position').array;
    expect(Array.from(b)).toEqual(Array.from(a));
  });
});
