/**
 * Characters nothing draws are not posed, on real skinned GLB files made in
 * code (`tests/support/skinned-figures.ts`) worn through the real models
 * realization, posed by the real animator players into the
 * real render graph, each frame as the adapter's frame runs it: the world
 * placed, then the poses tested against this frame's view and shadows, then
 * the hierarchies composed.
 *
 * - 69 characters, 20 in view: those 20 and the ones in the key light's
 *   moving-caster reach or a shadowed lamp's are posed; the rest have no matrix
 *   written, and their bones stay as they were.
 * - A character walking out of view while its clips run, then turned to, is
 *   posed in the first frame it is seen: its bones equal a twin's posed every
 *   frame at the same time. The place its last pose left it counts as seen.
 * - A character in view but hidden by occlusion stays posed, and counted.
 * - A reader of a skipped character's bones (`nodePoses`, as `renderedNodes`)
 *   poses it first: the bone and what hangs on it read as the twin's.
 * - One held in the view (hands, a tool) is posed wherever it stands.
 *
 * And those the view draws where nobody could tell whether they are posed:
 *
 * - Far away one is posed only as often as what moves on it is seen, a few of
 *   a crowd in each frame: no bone is half a pixel from its twin's, however
 *   they walk, turn, and the view comes near or zooms in.
 * - Past its model's cull size it is not posed at all, and it is in the frame
 *   that draws it again.
 * - A part put on it stands in its place from the frame it comes in.
 * - One the simulation speaks of now and then goes on in between, by the clock
 *   of what is drawn.
 */
import * as THREE from 'three';
import { createResourceManager, type AnimatorPose } from '@thirdlight/runtime';
import type { SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { describe, expect, it } from 'vitest';

import { AdapterModels } from '../../../packages/three-adapter/src/adapter-models';
import type { SceneAdapterOptions } from '../../../packages/three-adapter/src/adapter-types';
import type { AnimatorPoseLike } from '../../../packages/three-adapter/src/animator-player';
import { CharacterSkeleton } from '../../../packages/three-adapter/src/character-skeleton';
import { setHeldSight } from '../../../packages/three-adapter/src/held-sight';
import type { PoseViews } from '../../../packages/three-adapter/src/pose-seen';
import { movedAnything, RenderGraph } from '../../../packages/three-adapter/src/render-graph';
import type { ShadowCover } from '../../../packages/three-adapter/src/view-cull';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 22;
const RIG = 'asset-rig';
const CHEST = 'asset-chest';
/** The rig in three levels, not drawn once it is smaller than a hundredth of the picture's height. */
const ENDS = 'asset-ends';
const FILES: Record<string, Uint8Array> = {
  [RIG]: skinnedFigureGlb({ seed: 7, jointCount: JOINTS, from: 0, to: 10 }),
  [CHEST]: skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 10, to: 16, clip: false, materialName: 'chest' }),
  [ENDS]: skinnedFigureGlb({ seed: 7, jointCount: JOINTS, levels: 3 }),
};
const ROWS: SceneAdapterModelAsset[] = [
  { assetId: RIG, version: 1, sourceDigest: 'ab'.repeat(32) },
  { assetId: CHEST, version: 1, sourceDigest: 'ab'.repeat(32), partFor: RIG },
  { assetId: ENDS, version: 1, sourceDigest: 'ab'.repeat(32), lod: { cullSize: 0.01 } },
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
const poseAt = (t: number, assetId: string): AnimatorPoseLike => ({ clips: [{ assetId, clip: 'idle', time: t % 2, weight: 0.7 }, { assetId, clip: 'walk', time: (t * 1.3) % 2, weight: 0.3 }] });

interface Page {
  readonly models: AdapterModels;
  readonly graph: RenderGraph;
  readonly ids: string[];
  readonly poses: Map<string, AnimatorPoseLike>;
  readonly places: Map<string, [number, number, number]>;
  /** Which way each looks (absent: ahead), as a turn about y in radians. */
  readonly turns: Map<string, number>;
  /** The moment the frame draws (s). */
  seconds: number;
  readonly rig: string;
}

async function page(skip: boolean, count = COUNT, { rig = RIG, worn = true }: { rig?: string; worn?: boolean } = {}): Promise<Page> {
  const ids = Array.from({ length: count }, (_, i) => `c${i}`);
  const poses = new Map<string, AnimatorPoseLike>();
  const places = new Map(ids.map((id, i) => [id, placeOf(i)] as const));
  const graph = new RenderGraph(new THREE.Scene(), () => false);
  for (const id of ids) {
    graph.addEntity(id, null);
    graph.world.setLocal(id, places.get(id)!, [0, 0, 0, 1], [1, 1, 1]);
  }
  graph.update();
  const made = { seconds: 0, rig };
  const opts = {
    snapshot: { scene: { schemaVersion: 4, entities: ids.map((id) => ({ id, components: { model: { asset: { assetId: rig } }, ...(rig === RIG ? { parts: { slots: worn ? { chest: { asset: CHEST } } : {} } } : {}) } })) } },
    models: { assets: ROWS, animation: [], resolveBytes: (assetId: string) => Promise.resolve(FILES[assetId]!.slice().buffer) },
    modelsLoader: createGltfLoaderPort(),
    // The simulation's side as the page reads it: the animators' newest poses.
    runtime: { animatorPoses: () => poses, get drawnSeconds() { return made.seconds; }, getDiagnostics: () => ({ ok: true, diagnostics: { stepIndex: 0 } }) },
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
    pressing: { subjects: () => [], deps: { matrix: () => false, drawn: () => [], components: () => undefined, interactors: () => [] } },
  });
  expect(await models.settled()).toMatchObject({ ok: true });
  for (let i = 0; i < 100 && models.realization!.partsCounters().loading > 0; i++) await new Promise((res) => setTimeout(res, 20));
  expect(models.realization!.partsCounters().worn).toBe(rig === RIG && worn ? count : 0);
  return Object.assign(made, { models, graph, ids, poses, places, turns: new Map<string, number>() });
}

function viewCamera(lookZ = -1): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
  camera.position.set(0, 1.6, 0);
  camera.lookAt(0, 1.6, lookZ);
  camera.updateMatrixWorld();
  return camera;
}

function viewsOf(camera: THREE.PerspectiveCamera, o: { lights?: number[]; hidden?: (m: THREE.Object3D) => boolean; lines?: number } = {}): PoseViews {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  return { frustums: [frustum], keyCover: KEY, lights: o.lights ?? [], ...(o.hidden !== undefined ? { hiddenWhole: o.hidden } : {}), ...(o.lines !== undefined ? { lenses: [{ camera, lines: o.lines }] } : {}) };
}

/** One frame as the adapter's: everybody's pose (the one at `t`), the world placed, the poses for this frame's views, the hierarchies composed. */
function frame(p: Page, t: number, views: PoseViews | null, pose = poseAt(t, p.rig)): void {
  p.seconds = t;
  for (const id of p.ids) p.poses.set(id, pose);
  for (const id of p.ids) {
    const half = (p.turns.get(id) ?? 0) / 2;
    p.graph.world.setLocal(id, p.places.get(id)!, [0, Math.sin(half), 0, Math.cos(half)], [1, 1, 1]);
  }
  p.graph.update();
  p.models.animate(p.graph, views);
  p.graph.poseAnimated(p.models.asBefore);
}

/** A character's bones, their own world matrices as its last pose had them. */
const bonesOf = (p: Page, id: string): THREE.Bone[] => {
  const out: THREE.Bone[] = [];
  for (const { skeleton } of skinnedOf(p, id)) if (skeleton instanceof CharacterSkeleton) skeleton.settle();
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

/** The characters whose bones moved while `fn` ran. */
function movedBy(p: Page, fn: () => void): Set<string> {
  const before = new Map(p.ids.map((id) => [id, worldsOf(bonesOf(p, id))]));
  fn();
  return new Set(p.ids.filter((id) => worst(worldsOf(bonesOf(p, id)), before.get(id)!) > 0));
}

describe('poses of characters nothing draws', () => {
  it('69 characters, 20 in view: the 20 and those in a shadow reach are posed, the rest keep their bones and get no matrix', async () => {
    const p = await page(true);
    const camera = viewCamera();
    // A shadowed lamp far behind reaches two of the far ones (c25 at (-15, 0, 60), c26 at (-12, 0, 60)).
    const lamp = [-13.5, 2, 60, 2.5];
    frame(p, 0.1, viewsOf(camera, { lights: lamp }));
    const far = p.ids.slice(IN_VIEW + 5).filter((id) => id !== 'c25' && id !== 'c26');
    const writes0 = p.graph.counts().matrixWritesTotal;
    const moved = movedBy(p, () => frame(p, 0.6, viewsOf(camera, { lights: lamp })));
    const counts = p.models.poseCounts()!;
    // 20 in view, 5 in the key light's moving reach, 2 in the lamp's.
    expect(counts).toEqual({ posed: 27, skipped: COUNT - 27, kept: 0, occluded: 0 });
    expect([...p.models.skipped].sort()).toEqual([...far].sort());
    // The skipped ones' bones are where the frame before left them, though their clips moved on.
    expect([...moved].sort()).toEqual(p.ids.filter((id) => !far.includes(id)).sort());
    // Matrices written this frame: the posed characters' parts alone.
    const partsOf = (id: string): number => skinnedOf(p, id).length;
    const posedParts = p.ids.filter((id) => !far.includes(id)).reduce((n, id) => n + partsOf(id), 0);
    expect(p.graph.counts().matrixWrites.posed).toBe(posedParts);
    expect(movedAnything(p.graph.writes)).toBe(true);
    expect(p.graph.counts().matrixWritesTotal - writes0).toBe(posedParts + p.graph.counts().matrixWrites.entities + p.graph.counts().matrixWrites.drawables);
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
      expect(p.models.poseCounts()).toEqual({ posed: 2, skipped: 0, kept: 0, occluded: 1 });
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
    expect(movedBy(p, () => frame(p, 0.3, viewsOf(viewCamera()))).size).toBe(COUNT);
    expect(p.models.poseCounts()).toBeNull();
    expect(p.models.skipped.size).toBe(0);
  });
});

describe('poses of characters far away in the view', () => {
  const LINES = 1080;
  const DT = 1 / 60;
  const at = new THREE.Vector3();
  /** The farthest any bone of `ids` is from its twin's, in pixels of the picture. */
  const apart = (p: Page, twin: Page, camera: THREE.PerspectiveCamera, ids = p.ids): number => {
    let most = 0;
    for (const id of ids) {
      const theirs = bonesOf(twin, id);
      for (const [i, bone] of bonesOf(p, id).entries()) {
        const a = at.setFromMatrixPosition(bone.matrixWorld).project(camera).toArray();
        const b = at.setFromMatrixPosition(theirs[i]!.matrixWorld).project(camera).toArray();
        most = Math.max(most, (Math.hypot((a[0] - b[0]) * camera.aspect, a[1] - b[1]) * LINES) / 2);
      }
    }
    return most;
  };
  const noShadow = (camera: THREE.PerspectiveCamera): PoseViews => ({ ...viewsOf(camera, { lines: LINES }), keyCover: null });
  const lookingFar = (): THREE.PerspectiveCamera => {
    const camera = viewCamera();
    camera.far = 10_000;
    camera.updateProjectionMatrix();
    return camera;
  };

  it('are as often as it shows: evenly over the frames, and no bone half a pixel from where it would be', async () => {
    const count = 60;
    const [p, twin] = [await page(true, count), await page(false, count)];
    const camera = lookingFar();
    const both = (t: number): void => {
      frame(p, t, noShadow(camera));
      frame(twin, t, noShadow(camera));
    };
    // From 1 to 4 km away, some of them walking across the view, some on the spot, some turning round.
    const walk = (f: number): void => {
      for (const q of [p, twin]) for (const [i, id] of q.ids.entries()) {
        q.places.set(id, [(i % 20) * 30 - 300 + (i % 3 === 0 ? f * DT * 3 : 0), 0, -1000 - i * 50]);
        if (i % 3 === 1) q.turns.set(id, f * DT * 2);
      }
    };
    let [most, posed, worstApart] = [0, 0, 0];
    const FRAMES = 90;
    for (let f = 0; f < FRAMES; f += 1) {
      walk(f);
      both(f * DT);
      const counts = p.models.poseCounts()!;
      expect(counts.posed + counts.kept).toBe(count);
      if (f === 0) continue;
      most = Math.max(most, counts.posed);
      posed += counts.posed / (FRAMES - 1);
      worstApart = Math.max(worstApart, apart(p, twin, camera));
    }
    expect(posed).toBeLessThan(count / 4);
    expect(most).toBeLessThan(2 * posed + 2);
    // They do stand still between two poses: something is let go by.
    expect(worstApart).toBeGreaterThan(0.02);
    expect(worstApart).toBeLessThan(0.5);
    // Through a lens that brings them near, and with the view beside them, they are posed at once.
    const t = FRAMES * DT;
    camera.zoom = 40;
    camera.lookAt(-300, 1.6, -1000);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    both(t);
    expect(p.models.skipped.has('c0')).toBe(false);
    expect(apart(p, twin, camera, ['c0'])).toBeLessThan(0.01);
    camera.zoom = 1;
    camera.position.set(-300, 1.6, -990);
    camera.lookAt(-300, 1.6, -1000);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    both(t + DT);
    expect(p.models.skipped.has('c0')).toBe(false);
    expect(apart(p, twin, camera, ['c0'])).toBeLessThan(0.01);
    // Near ones are posed in every frame.
    for (let f = 2; f < 6; f += 1) {
      both(t + f * DT);
      expect(p.models.skipped.has('c0')).toBe(false);
    }
  });

  it("past its model's cull size it is not, and is again in the frame that draws it", async () => {
    const [p, twin] = [await page(true, 1, { rig: ENDS }), await page(false, 1, { rig: ENDS })];
    const camera = lookingFar();
    const drawn = (q: Page): number => skinnedOf(q, 'c0').filter((m) => q.graph.draws(m)).length;
    const both = (t: number): void => {
      for (const q of [p, twin]) {
        frame(q, t, noShadow(camera));
        q.graph.updateLods(camera);
      }
    };
    /** It comes and goes along the view. */
    const stand = (z: number): void => {
      for (const q of [p, twin]) q.places.set('c0', [0, 0, -z]);
    };
    let t = 0;
    stand(2000);
    both(t);
    expect(drawn(twin)).toBe(0);
    let [kept, shown] = [0, 0];
    // From 2 km to where a hundredth of the height begins and on, by 7 m a frame, and out again.
    const way = [...Array.from({ length: 280 }, (_, f) => 2000 - f * 7), ...Array.from({ length: 280 }, (_, f) => 47 + f * 7)];
    for (const z of way) {
      t += DT;
      stand(z);
      both(t);
      expect(drawn(p), `${z} m`).toBe(drawn(twin));
      if (drawn(twin) === 0) {
        if (p.models.poseCounts()!.kept === 1) kept += 1;
        continue;
      }
      shown += 1;
      expect(apart(p, twin, camera), `${z} m`).toBeLessThan(0.5);
    }
    expect(shown).toBeGreaterThan(30);
    // (It is posed now and then as it goes, to know how far away its levels of detail are.)
    expect(kept).toBeGreaterThan(0.95 * (way.length - shown));
    expect(kept).toBeGreaterThan(200);
  });

  it('have a part that is put on them in its place, in the frame that draws it first', async () => {
    const [p, twin] = [await page(true, 1, { worn: false }), await page(false, 1, { worn: false })];
    const camera = lookingFar();
    const both = (t: number): void => {
      for (const q of [p, twin]) {
        q.places.set('c0', [40, 0, -3000]);
        frame(q, t, noShadow(camera));
      }
    };
    let t = 0;
    const until = (what: () => boolean): void => {
      for (let i = 0; i < 60 && !what(); i += 1) both((t += DT));
      expect(what()).toBe(true);
    };
    until(() => p.models.poseCounts()!.kept === 1);
    for (const q of [p, twin]) {
      const models = q.models.realization!;
      models.setParts('c0', { chest: { asset: CHEST } });
      for (let i = 0; i < 100 && models.partsCounters().worn === 0; i += 1) await new Promise((res) => setTimeout(res, 20));
      expect(models.partsCounters().worn).toBe(1);
    }
    both((t += DT));
    const parts = (q: Page): THREE.SkinnedMesh[] => skinnedOf(q, 'c0');
    expect(parts(p).length).toBe(2);
    expect(worst(worldsOf(parts(p)), worldsOf(parts(twin)))).toBeLessThan(TOLERANCE);
    // And they are left alone again afterwards.
    until(() => p.models.poseCounts()!.kept === 1);
  });

  it('go on between what the simulation says of them, by the clock of what is drawn', async () => {
    const [p, twin] = [await page(true, 1), await page(false, 1)];
    const camera = viewCamera();
    const since = 0.4;
    const { clips } = poseAt(since, RIG);
    const told: AnimatorPose = { state: 'idle', clips: clips.map((c) => ({ ...c, rate: c.clip === 'walk' ? 1.3 : 1, length: 2, loops: true })), since };
    let most = 0;
    // (The last two frames draw the same moment: the game stands.)
    for (const t of [...Array.from({ length: 200 }, (_, f) => since + f * DT), 3.75, 3.75]) {
      frame(p, t, viewsOf(camera), told);
      frame(twin, t, viewsOf(camera));
      most = Math.max(most, worst(worldsOf(bonesOf(p, 'c0')), worldsOf(bonesOf(twin, 'c0'))));
    }
    expect(p.models.poseCounts()).toMatchObject({ posed: 1 });
    expect(most).toBeLessThan(TOLERANCE);
  });

  it('are those some picture shows, and may stay only where no picture shows the difference', async () => {
    const p = await page(true);
    const [ahead, behind] = [viewCamera(-1), viewCamera(1)];
    const none = (v: PoseViews): PoseViews => ({ ...v, keyCover: null });
    const alone = [ahead, behind].map((c) => {
      frame(p, 0.1, none(viewsOf(c)));
      return p.models.poseCounts()!.posed;
    });
    const views = (...cameras: THREE.PerspectiveCamera[]): PoseViews => none({ ...viewsOf(ahead), frustums: cameras.map((c) => viewsOf(c).frustums![0]!), lenses: cameras.map((camera) => ({ camera, lines: 1080 })) });
    const posed = (t: number, ...cameras: THREE.PerspectiveCamera[]): number => {
      frame(p, t, views(...cameras));
      return p.models.poseCounts()!.posed;
    };
    expect(alone.every((n) => n > 0 && n < COUNT)).toBe(true);
    frame(p, 0.2, none({ ...viewsOf(ahead), frustums: [ahead, behind].map((c) => viewsOf(c).frustums![0]!) }));
    expect(p.models.poseCounts()!.posed).toBe(alone[0]! + alone[1]!);
    // Seen from very far away nobody sees a hundredth of a second of a walk; from here one does.
    const far = viewCamera(-1);
    far.position.z = 250;
    far.updateMatrixWorld();
    posed(0.3, far, ahead);
    const seenNear = posed(0.31, far, ahead);
    posed(0.4, far);
    const seenFar = posed(0.401, far);
    expect(seenNear).toBeGreaterThanOrEqual(alone[0]!);
    expect(seenFar).toBeLessThan(alone[0]!);
  });
});
