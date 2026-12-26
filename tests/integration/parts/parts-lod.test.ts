/**
 * One level-of-detail switch per character over its rig and its parts, in
 * the render graph, on real GLB files made in code (parts with generated-like
 * `figure_LOD<n>` levels) loaded by the real GLTFLoader port in Node:
 *
 * - A character of five parts is one switch in the render graph.
 * - Past a switch distance every part changes level in the same frame; a part
 *   of one level stays at it (its copy drawn at the coarser level).
 * - Wearing a part with more levels than the rig adds levels; taking it off
 *   removes them.
 * - Past the rig's cull size the character draws no part (and no body).
 * - Without the rig's own sizes, a level of the character takes over where its
 *   worst member's difference is too small to see, when all of them say.
 */
import * as THREE from 'three';
import { createResourceManager } from '@thirdlight/runtime';
import { LOD_ERROR_SCREEN, LOD_REFERENCE_FOV_DEG, LOD_SCREEN_SIZES_DEFAULT, lodDistanceForSize, type ModelLodSettings } from '@thirdlight/project-model';
import { glbBytes, readGlb } from '@thirdlight/shared';
import { CHARACTER_LOD_NAME, CHARACTER_PART_KEY, createModelsRealization, type ModelsRealization, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { describe, expect, it } from 'vitest';

import { RenderGraph } from '../../../packages/three-adapter/src/render-graph';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 22;
const RIG = 'asset-rig';
const base = { jointCount: JOINTS, clip: false } as const;
/** Five parts: three of three levels, one of two, one of one. */
const PARTS: Record<string, { file: Uint8Array; levels: number }> = {
  'asset-legs': { file: skinnedFigureGlb({ ...base, seed: 1, from: 0, to: 6, levels: 3, materialName: 'legs' }), levels: 3 },
  'asset-chest': { file: skinnedFigureGlb({ ...base, seed: 2, from: 10, to: 16, levels: 3, materialName: 'chest' }), levels: 3 },
  'asset-gloves': { file: skinnedFigureGlb({ ...base, seed: 3, from: 12, to: 14, levels: 2, materialName: 'gloves', radius: 0.3 }), levels: 2 },
  'asset-helm': { file: skinnedFigureGlb({ ...base, seed: 4, from: 18, to: 22, levels: 3, materialName: 'helm' }), levels: 3 },
  'asset-boots': { file: skinnedFigureGlb({ ...base, seed: 5, from: 0, to: 2, materialName: 'boots', radius: 0.26 }), levels: 1 },
};
const SLOTS = { legs: 'asset-legs', chest: 'asset-chest', gloves: 'asset-gloves', head: 'asset-helm', feet: 'asset-boots' } as const;
const RIG_FILE = skinnedFigureGlb({ seed: 7, jointCount: JOINTS, from: 6, to: 10 });

interface World {
  r: ModelsRealization;
  graph: RenderGraph;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
}

function world(slots: Record<string, string>, lod?: ModelLodSettings): World {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => true);
  graph.addEntity('c1', null);
  const rows: SceneAdapterModelAsset[] = [
    { assetId: RIG, version: 1, sourceDigest: 'ab'.repeat(32), ...(lod !== undefined ? { lod } : {}) },
    ...Object.keys(PARTS).map((assetId) => ({ assetId, version: 1, sourceDigest: 'ab'.repeat(32), partFor: RIG })),
  ];
  const made = createModelsRealization({
    schemaVersion: 4,
    models: { assets: rows, animation: [], resolveBytes: (assetId) => Promise.resolve((assetId === RIG ? RIG_FILE : PARTS[assetId]!.file).slice().buffer) },
    loader: createGltfLoaderPort(),
    modelEntities: new Map([['c1', RIG]]),
    modelAnimationEntities: new Map(),
    modelParts: new Map([['c1', Object.fromEntries(Object.entries(slots).map(([k, a]) => [k, { asset: a }]))]]),
    resources: createResourceManager(),
    holderFor: (id) => graph.nodeFor(id) ?? null,
    viewFor: () => null,
  });
  if (!made.ok) throw new Error(made.error.message);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
  return { r: made.realization, graph, scene, camera };
}

/** One frame of the graph seen from `distance` m in front of the character. */
function frame(w: World, distance: number): void {
  w.camera.position.set(0, 0.8, distance);
  w.camera.updateMatrixWorld();
  w.graph.update();
  w.graph.poseAnimated();
  w.graph.updateLods(w.camera);
}

/** The skinned meshes in the scene now, by part slot ('' for the body) → the character level each is drawn at. */
function drawn(w: World): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const o of w.scene.children) {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh !== true) continue;
    const slot = (o.userData[CHARACTER_PART_KEY] as string | undefined) ?? '';
    const level = Number(/^LOD(\d+)$/.exec(o.parent?.name ?? '')?.[1] ?? -1);
    out.set(slot, [...(out.get(slot) ?? []), level]);
  }
  return out;
}

function characterLod(w: World): THREE.LOD {
  let lod: THREE.LOD | null = null;
  w.r.instanceOf('c1')!.instance.root.traverse((o) => void (o.name === CHARACTER_LOD_NAME && (lod = o as THREE.LOD)));
  return lod!;
}

const ticks = (n = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, n));

describe('LOD together', () => {
  it('a character of five parts is one switch; past a switch distance every part changes level in the same frame', async () => {
    const w = world(SLOTS);
    expect(await w.r.settled()).toMatchObject({ ok: true });
    expect(w.r.partsCounters()).toMatchObject({ worn: 5 });
    expect(w.graph.counts().lodSwitches).toBe(1);
    const lod = characterLod(w);
    // Three levels: the most any part has (the rig has one).
    expect(lod.levels.filter((l) => l.object.children.length > 0)).toHaveLength(3);
    const first = lod.levels[1]!.distance;
    const second = lod.levels[2]!.distance;
    frame(w, first * 0.5);
    const near = drawn(w);
    expect([...near.keys()].sort()).toEqual(['', 'chest', 'feet', 'gloves', 'head', 'legs']);
    for (const levels of near.values()) expect(levels).toEqual([0]);
    frame(w, (first + second) / 2);
    const mid = drawn(w);
    expect(mid.size).toBe(6);
    for (const levels of mid.values()) expect(levels).toEqual([1]);
    frame(w, second * 1.5);
    for (const levels of drawn(w).values()) expect(levels).toEqual([2]);
    w.r.dispose();
  });

  it('a part with one level stays at it; the levels the others have are theirs', async () => {
    const w = world(SLOTS);
    expect(await w.r.settled()).toMatchObject({ ok: true });
    const lod = characterLod(w);
    const vertsAt = (slot: string, level: number): number[] =>
      lod.levels[level]!.object.children.filter((o) => o.userData[CHARACTER_PART_KEY] === slot).map((o) => (o as THREE.SkinnedMesh).geometry.getAttribute('position').count);
    // Boots: the one geometry at every level. Gloves: their level 1 at levels 1 and 2. Chest: its own three.
    expect(new Set([0, 1, 2].map((k) => vertsAt('feet', k)[0])).size).toBe(1);
    expect(vertsAt('gloves', 2)).toEqual(vertsAt('gloves', 1));
    expect(vertsAt('gloves', 1)[0]).toBeLessThan(vertsAt('gloves', 0)[0]!);
    expect(new Set([0, 1, 2].map((k) => vertsAt('chest', k)[0])).size).toBe(3);
    // The body (one level) is in every level too, its own mesh at 0 and copies after, on the one skeleton.
    const bodies = [0, 1, 2].map((k) => lod.levels[k]!.object.children.find((o) => o.userData[CHARACTER_PART_KEY] === undefined) as THREE.SkinnedMesh);
    expect(new Set(bodies.map((b) => b.geometry)).size).toBe(1);
    expect(new Set(bodies.map((b) => b.skeleton)).size).toBe(1);
    w.r.dispose();
  });

  it('wearing a part with more levels than the rig adds levels; taking it off removes them', async () => {
    const w = world({ feet: 'asset-boots' });
    expect(await w.r.settled()).toMatchObject({ ok: true });
    const real = (): number => characterLod(w).levels.filter((l) => l.object.children.length > 0).length;
    expect(real()).toBe(1);
    w.r.setParts('c1', { feet: { asset: 'asset-boots' }, chest: { asset: 'asset-chest' } });
    await ticks();
    expect(real()).toBe(3);
    expect(w.graph.counts().lodSwitches).toBe(1);
    w.r.setParts('c1', { feet: { asset: 'asset-boots' } });
    expect(real()).toBe(1);
    expect(w.graph.counts().lodSwitches).toBe(1);
    w.r.dispose();
  });

  it('switch distances come from the rig\'s settings on the character\'s radius; past its cull size no part is drawn', async () => {
    const settings: ModelLodSettings = { screenSizes: [0.3, 0.1], cullSize: 0.02 };
    const w = world(SLOTS, settings);
    expect(await w.r.settled()).toMatchObject({ ok: true });
    const lod = characterLod(w);
    // The radius the switch points were put on: the whole character's (y 0–1.6, about 0.3 m wide), not the
    // body's alone (y 0.44–0.73).
    const radius = lod.levels[1]!.distance / lodDistanceForSize(1, 0.3);
    expect(radius).toBeGreaterThan(0.85);
    expect(radius).toBeLessThan(0.95);
    expect(lod.levels[2]!.distance).toBeCloseTo(lodDistanceForSize(radius, 0.1), 6);
    const cullAt = lodDistanceForSize(radius, 0.02);
    expect(lod.levels.at(-1)!.distance).toBeCloseTo(cullAt, 6);
    expect(w.graph.counts().lodSwitches).toBe(1);
    frame(w, cullAt * 0.9);
    expect(drawn(w).size).toBe(6);
    frame(w, cullAt * 1.2);
    expect(drawn(w).size).toBe(0);
    w.r.dispose();
  });

  it('a level of the character is as good as its worst member says; one member that does not say leaves it at the default sizes', async () => {
    /** A part's file whose levels say how far they lie from the first. */
    const saying = (file: Uint8Array, errors: readonly number[]): Uint8Array => {
      const { json, bin } = readGlb(file) as { json: { nodes: { name: string; extras?: unknown }[] }; bin: Uint8Array };
      errors.forEach((lodError, i) => void (json.nodes.find((n) => n.name === `figure_LOD${i + 1}`)!.extras = { lodError }));
      return glbBytes(JSON.stringify(json), bin);
    };
    const [legs, chest] = [PARTS['asset-legs']!.file, PARTS['asset-chest']!.file];
    PARTS['said-legs'] = { file: saying(legs, [0.001, 0.02]), levels: 3 };
    PARTS['said-chest'] = { file: saying(chest, [0.004, 0.01]), levels: 3 };
    const distances = async (slots: Record<string, string>): Promise<number[]> => {
      const w = world(slots);
      expect(await w.r.settled()).toMatchObject({ ok: true });
      const out = characterLod(w).levels.slice(1).map((l) => l.distance);
      w.r.dispose();
      return out;
    };
    // The metres a level is off: its share of the part's own size, the diagonal of its bounds at rest.
    const sizeOf = (file: Uint8Array): number => {
      const a = (readGlb(file) as { json: { accessors: { min: number[]; max: number[] }[] } }).json.accessors[0]!;
      return Math.hypot(...a.max.map((v, i) => v - a.min[i]!));
    };
    const metres = [Math.max(0.001 * sizeOf(legs), 0.004 * sizeOf(chest)), Math.max(0.02 * sizeOf(legs), 0.01 * sizeOf(chest))];
    expect(metres[0]).toBe(0.004 * sizeOf(chest));
    expect(metres[1]).toBe(0.02 * sizeOf(legs));
    const said = await distances({ legs: 'said-legs', chest: 'said-chest', feet: 'asset-boots' });
    // So many metres off are the share of the view's height that cannot be seen from this far, whatever the character's own size.
    const from = (m: number): number => m / (2 * Math.tan((LOD_REFERENCE_FOV_DEG * Math.PI) / 360) * LOD_ERROR_SCREEN);
    expect(said).toEqual(metres.map((m) => expect.closeTo(from(m), 1)));
    const some = await distances({ legs: 'said-legs', chest: 'asset-chest', feet: 'asset-boots' });
    expect(some[0]! / some[1]!).toBeCloseTo(LOD_SCREEN_SIZES_DEFAULT[1]! / LOD_SCREEN_SIZES_DEFAULT[0]!, 6);
  });
});
