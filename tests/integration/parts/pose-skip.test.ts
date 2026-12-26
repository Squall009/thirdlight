/**
 * Characters nothing draws are not posed, on real skinned GLB files made in
 * code (`tests/support/skinned-figures.ts`) worn through the real models
 * realization, posed by the real animator players (three's mixers) into the
 * real render graph, each frame as the adapter's frame runs it: the world
 * placed, then the poses tested against this frame's view and shadows, then
 * the hierarchies composed.
 *
 * - 69 characters, 20 in view: those 20 and the ones in the key light's
 *   moving-caster reach or a shadowed lamp's are posed; the rest have no mixer
 *   update and no matrix written, and their bones stay as they were.
 * - A character walking out of view while its clips run, then turned to, is
 *   posed in the first frame it is seen: its bones equal a twin's posed every
 *   frame at the same time. The place its last pose left it counts as seen.
 * - A character in view but hidden by occlusion stays posed, and counted.
 * - A reader of a skipped character's bones (`nodePoses`, as `renderedNodes`)
 *   poses it first: the bone and what hangs on it read as the twin's.
 * - One held in the view (hands, a tool) is posed wherever it stands.
 */
import * as THREE from 'three';
import { createResourceManager } from '@thirdlight/runtime';
import type { SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdapterModels } from '../../../packages/three-adapter/src/adapter-models';
import type { SceneAdapterOptions } from '../../../packages/three-adapter/src/adapter-types';
import type { AnimatorPoseLike } from '../../../packages/three-adapter/src/animator-player';
import { setHeldSight } from '../../../packages/three-adapter/src/held-sight';
import type { PoseViews } from '../../../packages/three-adapter/src/pose-seen';
import { RenderGraph } from '../../../packages/three-adapter/src/render-graph';
import type { ShadowCover } from '../../../packages/three-adapter/src/view-cull';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 22;
const RIG = 'asset-rig';
const CHEST = 'asset-chest';
const FILES: Record<string, Uint8Array> = {
  [RIG]: skinnedFigureGlb({ seed: 7, jointCount: JOINTS, from: 0, to: 10 }),
  [CHEST]: skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 10, to: 16, clip: false, materialName: 'chest' }),
};
const ROWS: SceneAdapterModelAsset[] = [
  { assetId: RIG, version: 1, sourceDigest: 'ab'.repeat(32) },
  { assetId: CHEST, version: 1, sourceDigest: 'ab'.repeat(32), partFor: RIG },
];
const COUNT = 69;
const IN_VIEW = 20;
/** The key light straight down: its reach across is the distance on the ground from the followed point (the eye). */
const KEY: ShadowCover = { point: [0, 0, 0], direction: [0, -1, 0], across: 90, moving: 30 };
const TOLERANCE = 1e-5;

/** Where character `i` stands: the first 20 ahead of the camera, 5 behind it in the key light's moving reach, the rest far behind. */
function placeOf(i: number): [number, number, number] {
  if (i < IN_VIEW) return [(i % 5) * 2 - 4, 0, -10 - Math.floor(i / 5) * 2];
  if (i < IN_VIEW + 5) return [(i - IN_VIEW) * 2 - 4, 0, 12];
  return [((i - IN_VIEW - 5) % 11) * 3 - 15, 0, 60 + Math.floor((i - IN_VIEW - 5) / 11) * 3];
}

/** The animator's pose at `t` (the simulation's: clip times and weights, a crossfade of two clips). */
const poseAt = (t: number): AnimatorPoseLike => ({ clips: [{ assetId: RIG, clip: 'idle', time: t % 2, weight: 0.7 }, { assetId: RIG, clip: 'walk', time: (t * 1.3) % 2, weight: 0.3 }] });

interface Page {
  readonly models: AdapterModels;
  readonly graph: RenderGraph;
  readonly ids: string[];
  readonly poses: Map<string, AnimatorPoseLike>;
  readonly places: Map<string, [number, number, number]>;
}

async function page(skip: boolean, count = COUNT): Promise<Page> {
  const ids = Array.from({ length: count }, (_, i) => `c${i}`);
  const poses = new Map<string, AnimatorPoseLike>();
  const places = new Map(ids.map((id, i) => [id, placeOf(i)] as const));
  const graph = new RenderGraph(new THREE.Scene(), () => false);
  for (const id of ids) {
    graph.addEntity(id, null);
    graph.world.setLocal(id, places.get(id)!, [0, 0, 0, 1], [1, 1, 1]);
  }
  graph.update();
  const opts = {
    snapshot: { scene: { schemaVersion: 4, entities: ids.map((id) => ({ id, components: { model: { asset: { assetId: RIG } }, parts: { slots: { chest: { asset: CHEST } } } } })) } },
    models: { assets: ROWS, animation: [], resolveBytes: (assetId: string) => Promise.resolve(FILES[assetId]!.slice().buffer) },
    modelsLoader: createGltfLoaderPort(),
    // The simulation's side as the page reads it: the animators' newest poses.
    runtime: { animatorPoses: () => poses, getDiagnostics: () => ({ ok: true, diagnostics: { stepIndex: 0 } }) },
    poseSkip: skip,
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
    attached: () => undefined,
    skinPalettes: null,
  });
  expect(await models.settled()).toMatchObject({ ok: true });
  for (let i = 0; i < 100 && models.realization!.partsCounters().loading > 0; i++) await new Promise((res) => setTimeout(res, 20));
  expect(models.realization!.partsCounters().worn).toBe(count);
  return { models, graph, ids, poses, places };
}

function viewCamera(lookZ = -1): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
  camera.position.set(0, 1.6, 0);
  camera.lookAt(0, 1.6, lookZ);
  camera.updateMatrixWorld();
  return camera;
}

function viewsOf(camera: THREE.Camera, o: { lights?: number[]; hidden?: (m: THREE.Object3D) => boolean } = {}): PoseViews {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  return { frustum, keyCover: KEY, lights: o.lights ?? [], ...(o.hidden !== undefined ? { hiddenWhole: o.hidden } : {}) };
}

/** One frame as the adapter's: the poses at `t`, the world placed, the poses for this frame's views, the hierarchies composed. */
function frame(p: Page, t: number, views: PoseViews | null): void {
  for (const id of p.ids) p.poses.set(id, poseAt(t));
  for (const id of p.ids) p.graph.world.setLocal(id, p.places.get(id)!, [0, 0, 0, 1], [1, 1, 1]);
  p.graph.update();
  p.models.animate(p.graph, views);
  p.graph.poseAnimated(p.models.skipped);
}

const bonesOf = (p: Page, id: string): THREE.Bone[] => {
  const out: THREE.Bone[] = [];
  p.graph.node(id)!.traverse((o) => void ((o as THREE.Bone).isBone === true && out.push(o as THREE.Bone)));
  return out;
};
const skinnedOf = (p: Page, id: string): THREE.SkinnedMesh[] => {
  const out: THREE.SkinnedMesh[] = [];
  p.graph.node(id)!.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && out.push(o as THREE.SkinnedMesh)));
  return out;
};
const worldsOf = (objects: readonly THREE.Object3D[]): number[] => objects.flatMap((o) => [...o.matrixWorld.elements]);
const worst = (a: readonly number[], b: readonly number[]): number => {
  expect(a.length).toBe(b.length);
  return a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);
};

/** The roots whose mixer was updated while `fn` ran (three's own mixers, counted where they update). */
function mixerRoots(fn: () => void): Set<THREE.Object3D> {
  const roots = new Set<THREE.Object3D>();
  const real = THREE.AnimationMixer.prototype.update;
  const spy = vi.spyOn(THREE.AnimationMixer.prototype, 'update').mockImplementation(function (this: THREE.AnimationMixer, dt: number) {
    roots.add(this.getRoot() as THREE.Object3D);
    return real.call(this, dt);
  });
  try {
    fn();
  } finally {
    spy.mockRestore();
  }
  return roots;
}

afterEach(() => vi.restoreAllMocks());

describe('poses of characters nothing draws', () => {
  it('69 characters, 20 in view: the 20 and those in a shadow reach are posed, the rest get no mixer update and no matrix', async () => {
    const p = await page(true);
    const camera = viewCamera();
    // A shadowed lamp far behind reaches two of the far ones (c25 at (-15, 0, 60), c26 at (-12, 0, 60)).
    const lamp = [-13.5, 2, 60, 2.5];
    frame(p, 0.1, viewsOf(camera, { lights: lamp }));
    const far = p.ids.slice(IN_VIEW + 5).filter((id) => id !== 'c25' && id !== 'c26');
    const before = new Map(far.map((id) => [id, worldsOf(bonesOf(p, id))]));
    const writes0 = p.graph.counts().matrixWritesTotal;
    const roots = mixerRoots(() => frame(p, 0.6, viewsOf(camera, { lights: lamp })));
    const counts = p.models.poseCounts()!;
    // 20 in view, 5 in the key light's moving reach, 2 in the lamp's.
    expect(counts).toEqual({ posed: 27, skipped: COUNT - 27, occluded: 0 });
    expect([...p.models.skipped].sort()).toEqual([...far].sort());
    const rootOf = (id: string): THREE.Object3D => p.graph.node(id)!.children[0]!;
    for (const id of far) expect(roots.has(rootOf(id)), `${id} mixer`).toBe(false);
    for (const id of p.ids.slice(0, IN_VIEW + 7)) expect(roots.has(rootOf(id)), `${id} mixer`).toBe(true);
    // Matrices written this frame: the posed characters' parts alone.
    const partsOf = (id: string): number => skinnedOf(p, id).length;
    const posedParts = p.ids.filter((id) => !far.includes(id)).reduce((n, id) => n + partsOf(id), 0);
    expect(p.graph.counts().matrixWrites.posed).toBe(posedParts);
    expect(p.graph.counts().matrixWritesTotal - writes0).toBe(posedParts + p.graph.counts().matrixWrites.entities + p.graph.counts().matrixWrites.drawables);
    // The skipped ones' bones are where the frame before left them, though their clips moved on.
    for (const id of far) expect(worst(worldsOf(bonesOf(p, id)), before.get(id)!), id).toBe(0);
    // Past the moving casters' reach but inside the static map's (c25.. at z 60 is 60 m across; moving reach 30): skipped.
    expect(KEY.across).toBeGreaterThan(60);
  });

  it('a character that walked out of view is posed on the frame it is seen again, as a twin posed every frame', async () => {
    const p = await page(true, 2);
    const twin = await page(false, 2);
    const ahead = viewCamera(-1);
    const behind = viewCamera(1);
    const noShadow = (v: PoseViews): PoseViews => ({ ...v, keyCover: null });
    const both = (t: number, camera: THREE.PerspectiveCamera): void => {
      frame(p, t, noShadow(viewsOf(camera)));
      frame(twin, t, noShadow(viewsOf(camera)));
    };
    both(0.05, ahead);
    expect(p.models.poseCounts()).toMatchObject({ posed: 2, skipped: 0 });
    // c0 walks away behind the camera over 12 frames while its clips run on; the view keeps looking ahead.
    for (let f = 1; f <= 12; f += 1) {
      for (const q of [p, twin]) q.places.set('c0', [0, 0, 5 + f]);
      both(0.05 + f * 0.033, ahead);
      if (f >= 2) expect(p.models.skipped.has('c0'), `frame ${f}`).toBe(true);
    }
    // Skipped, it was left where and as its last pose had it.
    expect(worst(worldsOf(bonesOf(p, 'c0')), worldsOf(bonesOf(twin, 'c0')))).toBeGreaterThan(TOLERANCE);
    // The camera turns to it: posed in that frame, at the twin's pose and place.
    both(0.05 + 13 * 0.033, behind);
    expect(p.models.skipped.has('c0')).toBe(false);
    expect(worst(worldsOf(bonesOf(p, 'c0')), worldsOf(bonesOf(twin, 'c0')))).toBeLessThan(TOLERANCE);
    expect(worst(worldsOf(skinnedOf(p, 'c0')), worldsOf(skinnedOf(twin, 'c0')))).toBeLessThan(TOLERANCE);
    // c1 (in view ahead, skipped while the camera looks behind): the view turning back to where its last pose
    // left it poses it there, a frame later at the twin's pose.
    both(0.5, behind);
    expect(p.models.skipped.has('c1')).toBe(true);
    for (const q of [p, twin]) q.places.set('c1', [40, 0, 2]);
    both(0.6, ahead);
    // c1 now stands outside the view, but its drawables were left in it: posed, and moved to where it is.
    expect(p.models.skipped.has('c1')).toBe(false);
    expect(worst(worldsOf(bonesOf(p, 'c1')), worldsOf(bonesOf(twin, 'c1')))).toBeLessThan(TOLERANCE);
    both(0.7, ahead);
    expect(p.models.skipped.has('c1')).toBe(true);
  });

  it('a character in view hidden by occlusion keeps being posed, counted as occluded, at the twin pose', async () => {
    const p = await page(true, 2);
    const twin = await page(false, 2);
    const camera = viewCamera();
    const occluded = new Set(skinnedOf(p, 'c0'));
    const hidden = (m: THREE.Object3D): boolean => occluded.has(m as THREE.SkinnedMesh);
    for (let f = 0; f < 5; f += 1) {
      frame(p, f * 0.1, viewsOf(camera, { hidden }));
      frame(twin, f * 0.1, viewsOf(camera));
      expect(p.models.poseCounts()).toEqual({ posed: 2, skipped: 0, occluded: 1 });
    }
    expect(worst(worldsOf(bonesOf(p, 'c0')), worldsOf(bonesOf(twin, 'c0')))).toBeLessThan(TOLERANCE);
  });

  it('a skipped character whose bones are read is posed first: the bone and what hangs on it read as the twin', async () => {
    const p = await page(true, 1);
    const twin = await page(false, 1);
    const away = viewCamera(1);
    const views = (): PoseViews => ({ ...viewsOf(away), keyCover: null });
    // Something hung on a bone of the page's model (as an attachment drawn on it).
    const hang = (q: Page): THREE.Object3D => {
      const bone = bonesOf(q, 'c0').find((b) => b.name === 'joint15')!;
      const o = new THREE.Object3D();
      o.position.set(0.1, 0.2, 0);
      bone.add(o);
      return o;
    };
    const hung = hang(p);
    const hungTwin = hang(twin);
    for (let f = 0; f < 6; f += 1) {
      for (const q of [p, twin]) q.places.set('c0', [f * 0.5, 0, -10]);
      frame(p, f * 0.07, views());
      frame(twin, f * 0.07, views());
    }
    expect(p.models.skipped.has('c0')).toBe(true);
    expect(worst(worldsOf([hung]), worldsOf([hungTwin]))).toBeGreaterThan(TOLERANCE);
    const read = p.models.nodePoses('c0', ['joint15']);
    const readTwin = twin.models.nodePoses('c0', ['joint15']);
    expect(read).not.toBeNull();
    expect(worst([...read!.joint15!.position, ...read!.joint15!.rotation], [...readTwin!.joint15!.position, ...readTwin!.joint15!.rotation])).toBeLessThan(TOLERANCE);
    expect(worst(worldsOf([hung]), worldsOf([hungTwin]))).toBeLessThan(TOLERANCE);
  });

  it('one held in the view is posed wherever its bones say it is, for as long as it is shown', async () => {
    const p = await page(true, 1);
    const twin = await page(false, 1);
    const away = viewCamera(1);
    const views = (): PoseViews => ({ ...viewsOf(away), keyCover: null });
    setHeldSight(p.graph.node('c0')!, { camera: away, across: 1, acrossWas: 1 });
    for (const t of [0.1, 0.4]) {
      frame(p, t, views());
      frame(twin, t, views());
      expect(p.models.poseCounts()).toMatchObject({ posed: 1, skipped: 0 });
    }
    expect(worst(worldsOf(bonesOf(p, 'c0')), worldsOf(bonesOf(twin, 'c0')))).toBeLessThan(TOLERANCE);
    setHeldSight(p.graph.node('c0')!, null);
    frame(p, 0.7, views());
    expect(p.models.skipped.has('c0')).toBe(true);
  });

  it('with skipping off every character is posed every frame', async () => {
    const p = await page(false);
    const roots = mixerRoots(() => frame(p, 0.3, viewsOf(viewCamera())));
    expect(roots.size).toBe(COUNT);
    expect(p.models.poseCounts()).toBeNull();
    expect(p.models.skipped.size).toBe(0);
  });
});
