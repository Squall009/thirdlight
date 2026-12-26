/**
 * A crowd of ordinary models with bones (no parts, no option set on them), on real skinned GLB files made in code,
 * through the real models realization, animator players, render graph and batcher, each frame in the adapter's order:
 *
 * - every copy of a model draws in one draw a mesh and level, whatever each one's pose, size and place;
 * - a level of detail is a draw of its own, and those past the levels are in none;
 * - a character that cannot share a draw (morph targets, a look of its own, a material that reads object space, …) is
 *   drawn by itself, counted by its reason, and has its programs built ahead as any mesh has;
 * - only the characters posed this frame are written, and only what changed of them is uploaded;
 * - one that leaves the scene, or is given parts, takes its place on the pool with it.
 */
import * as THREE from 'three';
import { createResourceManager } from '@thirdlight/runtime';
import { SkinPalettes, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { describe, expect, it } from 'vitest';

import { AdapterModels } from '../../../packages/three-adapter/src/adapter-models';
import type { SceneAdapterOptions } from '../../../packages/three-adapter/src/adapter-types';
import type { AnimatorPoseLike } from '../../../packages/three-adapter/src/animator-player';
import type { AttributeInstancedMesh } from '../../../packages/three-adapter/src/attribute-instancing';
import { batchRefusal, createAutoBatcher, markBatchable, type AutoBatcher } from '../../../packages/three-adapter/src/batching';
import { modelRefsOf } from '../../../packages/three-adapter/src/entity-refs';
import { OWN_DRAW_KEY } from '../../../packages/three-adapter/src/material-graph';
import { installMotionVectors } from '../../../packages/three-adapter/src/motion-vectors';
import { setEntityLook } from '../../../packages/three-adapter/src/node-materials';
import type { PooledCharacterCounts } from '../../../packages/three-adapter/src/pooled-characters';
import type { PoseViews } from '../../../packages/three-adapter/src/pose-seen';
import { meshesBelow } from '../../../packages/three-adapter/src/program-warmer';
import { applyObjectDecalLayers, objectDecalLayers } from '../../../packages/three-adapter/src/projected-decals';
import { RenderGraph } from '../../../packages/three-adapter/src/render-graph';
import { VIEW_CULL_KEY, ViewCuller, type ShadowCover } from '../../../packages/three-adapter/src/view-cull';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 22;
const KNIGHT = 'asset-knight';
const HORSE = 'asset-horse';
const GUARD = 'asset-guard';
const SHIELD = 'asset-shield';
const FILES: Record<string, Uint8Array> = {
  // Body and cloak, on one skin.
  [KNIGHT]: skinnedFigureGlb({ seed: 7, jointCount: JOINTS, meshes: [{ from: 0, to: 12 }, { from: 12, to: 22 }] }),
  [HORSE]: skinnedFigureGlb({ seed: 8, jointCount: 30 }),
  // Three levels of detail.
  [GUARD]: skinnedFigureGlb({ seed: 9, jointCount: JOINTS, levels: 3 }),
  [SHIELD]: skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 10, to: 16, clip: false, materialName: 'shield' }),
};
const ROWS: SceneAdapterModelAsset[] = [
  { assetId: KNIGHT, version: 1, sourceDigest: 'ab'.repeat(32) },
  { assetId: HORSE, version: 1, sourceDigest: 'ab'.repeat(32) },
  { assetId: GUARD, version: 1, sourceDigest: 'ab'.repeat(32), lod: { screenSizes: [0.3, 0.1], cullSize: 0.02 } },
  { assetId: SHIELD, version: 1, sourceDigest: 'ab'.repeat(32), partFor: KNIGHT },
];
/** A key light straight down that reaches 30 m of moving casters round the eye. */
const KEY: ShadowCover = { point: [0, 0, 0], direction: [0, -1, 0], across: 90, moving: 30 };
const PALETTE_BYTES = JOINTS * 64;

interface Placed {
  readonly id: string;
  readonly asset: string;
  at: [number, number, number];
  scale?: [number, number, number];
  readonly components?: Record<string, unknown>;
}

interface Page {
  readonly models: AdapterModels;
  readonly graph: RenderGraph;
  readonly batcher: AutoBatcher;
  readonly viewCull: ViewCuller;
  readonly pool: SkinPalettes;
  readonly placed: Placed[];
  readonly poses: Map<string, AnimatorPoseLike>;
  readonly camera: THREE.PerspectiveCamera;
}

const entityOf = (p: Placed): { id: string; components: Record<string, unknown> } => ({ id: p.id, components: { model: { asset: { assetId: p.asset } }, ...p.components } });

async function page(placed: Placed[]): Promise<Page> {
  const poses = new Map<string, AnimatorPoseLike>();
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  for (const c of placed) graph.addEntity(c.id, null);
  const viewCull = new ViewCuller();
  const batcher = createAutoBatcher(scene, { merging: 'off', viewCull, park: (o, on) => graph.park(o, on) });
  graph.setMembership(batcher);
  const pool = new SkinPalettes();
  const opts = {
    snapshot: { scene: { schemaVersion: 4, entities: placed.map(entityOf) } },
    models: { assets: ROWS, animation: [], resolveBytes: (assetId: string) => Promise.resolve(FILES[assetId]!.slice().buffer) },
    modelsLoader: createGltfLoaderPort(),
    runtime: { animatorPoses: () => poses, getDiagnostics: () => ({ ok: true, diagnostics: { stepIndex: 0 } }) },
  } as unknown as SceneAdapterOptions;
  const models = new AdapterModels(opts, {
    graph,
    materialLibrary: null,
    resources: createResourceManager(),
    entityMaterials: () => null,
    entityMaterialParams: () => undefined as never,
    instanceEnd: () => null,
    instanceEndStamp: () => 0,
    movesByItself: () => false,
    copiesMoved: () => undefined,
    repainted: () => undefined,
    // As the adapter: cast and receive (the objects' render flags), and marked batchable.
    attached: (_id, root) => {
      root.traverse((x) => void ((x as THREE.Mesh).isMesh === true && ((x as THREE.Mesh).castShadow = true, (x as THREE.Mesh).receiveShadow = true)));
      markBatchable(root);
    },
    skinPalettes: pool,
    drawOf: (m) => batcher.drawOf(m),
  });
  expect(await models.settled()).toMatchObject({ ok: true });
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
  camera.position.set(0, 1.6, 0);
  camera.lookAt(0, 1.6, -1);
  camera.updateMatrixWorld();
  return { models, graph, batcher, viewCull, pool, placed, poses, camera };
}

function viewsOf(camera: THREE.Camera): PoseViews {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  return { frustum, keyCover: KEY, lights: [] };
}

/** One frame at `t` as the adapter's: the world placed, the poses, the levels, the batches, the palettes, the view. */
function frame(p: Page, t: number): PooledCharacterCounts {
  for (const [i, c] of p.placed.entries()) {
    p.graph.world.setLocal(c.id, c.at, [0, 0, 0, 1], c.scale ?? [1, 1, 1]);
    // Each at its own time of its own clip.
    p.poses.set(c.id, { clips: [{ assetId: c.asset, clip: 'idle', time: (t + i * 0.137) % 2, weight: 1 }] });
  }
  p.graph.update();
  p.models.animate(p.graph, viewsOf(p.camera));
  p.graph.poseAnimated(p.models.skipped);
  p.graph.updateLods(p.camera);
  p.batcher.update(p.camera);
  p.models.realization!.paletteFrame(p.models.skipped);
  p.viewCull.update(p.camera);
  const counts = p.models.realization!.characterCounts()!;
  // Drawn: three uploads the ranges and clears them.
  p.pool.attribute.clearUpdateRanges();
  return counts;
}

/** `n` copies of a model on a grid ahead of the eye, each of its own size. */
const crowd = (asset: string, n: number, name: string, z = -6): Placed[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${name}${i}`, asset, at: [(i % 10) * 0.8 - 3.6, 0, z - Math.floor(i / 10)], scale: [0.9 + (i % 3) * 0.1, 0.9 + (i % 5) * 0.05, 0.9 + (i % 3) * 0.1] }));

function skinnedOf(p: Page, id: string): THREE.SkinnedMesh[] {
  const out: THREE.SkinnedMesh[] = [];
  p.graph.node(id)!.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && out.push(o as THREE.SkinnedMesh)));
  return out;
}

const drawsOf = (p: Page, ids: Iterable<string>): Set<THREE.Object3D | null> => new Set([...ids].flatMap((id) => skinnedOf(p, id).map((m) => p.batcher.drawOf(m))));

/** How many of a batch's members the view draws. */
function inView(p: Page, draw: THREE.Object3D): number {
  const mesh = draw as THREE.Mesh;
  mesh.onBeforeRender(null as never, null as never, p.camera, mesh.geometry, mesh.material as THREE.Material, null as never);
  return (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
}

describe('a crowd of ordinary models with bones', () => {
  it('100 copies of a two-mesh model are two draws, 20 of another model a third, each posed and sized by itself', async () => {
    const p = await page([...crowd(KNIGHT, 100, 'k'), ...crowd(HORSE, 20, 'h', -20)]);
    const counts = frame(p, 0.3);
    expect(counts).toMatchObject({ characters: 120, drawn: 120, meshes: 220, batches: 3, alone: 0, aloneBy: {}, posesWritten: 120 });
    // The first frame's buffer goes up whole: room for every bone, twice.
    expect(counts.uploadedBytes).toBe(p.pool.bytes());
    const knights = [...drawsOf(p, p.placed.filter((c) => c.asset === KNIGHT).map((c) => c.id))];
    expect(knights).toHaveLength(2);
    expect(knights.map((d) => inView(p, d!))).toEqual([100, 100]);
    // Each instance skins from its own character's bones.
    for (const d of knights) {
      const batch = d!.userData[VIEW_CULL_KEY] as AttributeInstancedMesh;
      expect(new Set(batch.paletteBases!.subarray(0, 100)).size).toBe(100);
    }
    // One skeleton a character: its meshes read the same bones.
    expect(new Set(skinnedOf(p, 'k0').map((m) => m.skeleton)).size).toBe(1);
    // Posed again: this frame's half of each palette alone.
    const next = frame(p, 0.4);
    expect(next.posesWritten).toBe(120);
    expect(next.uploadedBytes).toBe(100 * PALETTE_BYTES + 20 * 30 * 64);
    p.models.dispose();
    p.batcher.dispose();
  });

  it('a character no view or shadow draws is neither posed nor written; those that stand still upload nothing', async () => {
    const p = await page([...crowd(KNIGHT, 30, 'near'), ...crowd(KNIGHT, 40, 'far', 80)]);
    frame(p, 0.1);
    const counts = frame(p, 0.2);
    expect(p.models.skipped.size).toBe(40);
    expect(counts).toMatchObject({ characters: 70, posesWritten: 30, batches: 2, uploadedBytes: 30 * PALETTE_BYTES });
    // The clock stands (a paused game): the other half catches up once, then nothing moves.
    expect(frame(p, 0.2).uploadedBytes).toBe(30 * PALETTE_BYTES);
    expect(frame(p, 0.2)).toMatchObject({ posesWritten: 30, uploadedBytes: 0 });
    p.models.dispose();
    p.batcher.dispose();
  });

  it('a crowd on the move sends no list of where it stood: its bones say it', async () => {
    installMotionVectors();
    const p = await page(crowd(KNIGHT, 10, 'w'));
    frame(p, 0.1);
    p.batcher.drawn();
    for (const c of p.placed) c.at = [c.at[0] + 0.02, 0, c.at[2]];
    const batch = drawsOf(p, ['w0']).values().next().value!.userData[VIEW_CULL_KEY] as AttributeInstancedMesh;
    const before = batch.getMatrixAt(0, new THREE.Matrix4()).elements[12]!;
    frame(p, 0.2);
    expect(batch.getMatrixAt(0, new THREE.Matrix4()).elements[12]! - before).toBeCloseTo(0.02, 6);
    // Any list is sent through the renderer, and there is none here.
    expect(() => p.batcher.upload(null as never)).not.toThrow();
    p.models.dispose();
    p.batcher.dispose();
  });

  it('each level of detail is a draw of its own, and a character past the last is in none', async () => {
    const at = (id: string, z: number): Placed => ({ id, asset: GUARD, at: [0, 0, z] });
    const p = await page([at('a0', -2), at('a1', -2.5), at('b0', -9), at('b1', -9.5), at('b2', -10), at('c0', -30), at('gone', -250)]);
    const counts = frame(p, 0.1);
    expect(counts).toMatchObject({ characters: 7, drawn: 6, meshes: 6, batches: 3, alone: 0 });
    // By level: the two near, the three farther, the far one.
    const byDraw = new Map<THREE.Object3D, string[]>();
    for (const c of p.placed) for (const d of drawsOf(p, [c.id])) if (d !== null) byDraw.set(d, [...(byDraw.get(d) ?? []), c.id]);
    expect([...byDraw.values()]).toEqual([['a0', 'a1'], ['b0', 'b1', 'b2'], ['c0']]);
    expect(counts.posesWritten).toBe(6);
    p.models.dispose();
    p.batcher.dispose();
  });

  it('one that cannot share a draw is drawn by itself for its reason, and only its programs are built ahead as a mesh\'s', async () => {
    const p = await page(crowd(KNIGHT, 8, 'k'));
    frame(p, 0.1);
    const touch = (id: string, mark: (m: THREE.SkinnedMesh) => void): void => {
      for (const m of skinnedOf(p, id)) mark(m);
      p.batcher.touch(p.graph.node(id)!);
    };
    touch('k0', (m) => void (m.morphTargetInfluences = [0]));
    setEntityLook(p.graph.node('k1')!, { emissive: '#ff4000' });
    p.batcher.touch(p.graph.node('k1')!);
    touch('k2', (m) => {
      const own = (m.material as THREE.Material).clone();
      own.userData[OWN_DRAW_KEY] = true;
      m.material = own;
    });
    touch('k3', (m) => void (m.bindMode = THREE.DetachedBindMode));
    const counts = frame(p, 0.2);
    expect(counts).toMatchObject({ drawn: 8, meshes: 16, batches: 2, alone: 8, aloneBy: { 'morph targets': 2, 'own material': 2, 'reads object space or index': 2, bind: 2 }, posesWritten: 4 });
    for (const id of ['k0', 'k1', 'k2', 'k3']) expect(meshesBelow(p.graph.node(id)!)).toEqual(skinnedOf(p, id));
    for (const id of ['k4', 'k7']) expect(meshesBelow(p.graph.node(id)!)).toEqual([]);
    p.models.dispose();
    p.batcher.dispose();
  });

  it('takes projected decals only when told to, as a character drawn by itself', async () => {
    const p = await page(crowd(KNIGHT, 6, 'k'));
    applyObjectDecalLayers(p.graph.node('k0')!, 5);
    frame(p, 0.1);
    const [own] = drawsOf(p, ['k0']);
    const [rest] = drawsOf(p, ['k1', 'k2', 'k3', 'k4', 'k5']);
    expect(own).not.toBe(rest);
    expect([own, rest].map((d) => objectDecalLayers(d!))).toEqual([5, 0]);
    p.models.dispose();
    p.batcher.dispose();
  });

  it('goes from the pool with its model, and wears parts on the place it has', async () => {
    const p = await page([...crowd(KNIGHT, 5, 'k'), { id: 'armed', asset: KNIGHT, at: [0, 0, -4], components: { parts: { slots: { arm: { asset: SHIELD } } } } }]);
    for (let i = 0; i < 100 && p.models.realization!.partsCounters().loading > 0; i++) await new Promise((res) => setTimeout(res, 20));
    // The armed one's body in the others' draws, its shield in one more.
    expect(frame(p, 0.1)).toMatchObject({ characters: 6, drawn: 6, meshes: 13, batches: 3, alone: 0, posesWritten: 6 });
    expect(p.pool.counts()).toMatchObject({ characters: 6, used: 6 * JOINTS });
    p.models.realization!.removeEntities(new Set(['k0', 'armed']));
    p.placed.splice(0, p.placed.length, ...p.placed.filter((c) => c.id !== 'k0' && c.id !== 'armed'));
    for (const id of ['k0', 'armed']) p.graph.removeEntity(id);
    expect(frame(p, 0.2)).toMatchObject({ characters: 4, meshes: 8, batches: 2, posesWritten: 4 });
    expect(p.pool.counts()).toMatchObject({ characters: 4, used: 4 * JOINTS });
    p.models.dispose();
    expect(p.pool.counts()).toMatchObject({ characters: 0, bytes: 0 });
    p.batcher.dispose();
  });

  it('is asked of no option: a project that sets the shared skeleton draws as one that does not', () => {
    const refs = (model: Record<string, unknown>): unknown => modelRefsOf([{ id: 'a', components: { model: { asset: { assetId: KNIGHT }, ...model } } }]);
    expect(refs({ skeleton: 'shared' })).toEqual(refs({}));
  });
});
