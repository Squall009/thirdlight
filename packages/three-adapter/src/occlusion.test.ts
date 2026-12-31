/**
 * Occlusion culling's groundwork on a small scene: the registry follows the
 * scene's drawables and tells their kinds, bounds and facts; the culler picks
 * its path from the setting, the renderer and a pin, shows what it hid when
 * the path changes, and reports itself on the canvas and the scene's switch.
 */
import * as THREE from 'three';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { occludeeClassOf } from '@thirdlight/runtime';
import { type OcclusionCulling } from '@thirdlight/project-model';

import { markHostDrawing, markOccludee, markOccludeeGroup, OccludeeArrivals, occludeeCandidates, occludeeCandidatesAt, followOccludees, occludeeFactsOf, occludeeKindOf, OccludeeRegistry, OccludeeRound, occludeeWorldBounds, type Occludee } from './occludees';
import { OCCLUSION_NO_PATH_PROBLEM, OCCLUSION_SWITCH_KEY, OcclusionCuller, occlusionFromUrl, occlusionPyramidFromUrl, type OcclusionSwitch } from './occlusion';
import { OCCLUDER_STANDIN_KEY } from './occluders';
import { InstanceOcclusion } from './occlusion-instances';
import { createQualityControl } from './quality-control';
import { createRenderControl } from './render-control';
import { LodTuning } from './lod-switch';
import { AFTER_PYRAMID_KEY, liftedForSecondPass, PYRAMID_WANTED_DRAWS, twoPassFrameDrawn } from './occlusion-passes';
import { FAR_NODE_FLOATS, FarNodeCopies } from './voxel-far-cull';
import { SKIN_DRAW_KEY } from './skin-draw';
import { declareVertexReach, vertexReachOf } from './vertex-reach';
import { HIDDEN_BY_OCCLUSION, HIDDEN_BY_ROOM, hiddenFromView, hideFromView } from './view-hidden';

const box = (size = 1, transparent = false): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial({ transparent }));

describe('occludees', () => {
  it('tells a draw\'s kind: marked by its owner, transparent, instanced, alone; lights, lines and what three never culls are not occludees', () => {
    const single = box();
    const glass = box(1, true);
    const copies = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 4);
    const chunk = box();
    markOccludee(chunk, 'blocks');
    const terrain = box();
    terrain.frustumCulled = false;
    markOccludee(terrain, 'terrain');
    const sky = box();
    sky.frustumCulled = false;
    expect([single, glass, copies, chunk, terrain, sky].map(occludeeKindOf)).toEqual(['single', 'transparent', 'instanced', 'blocks', 'terrain', null]);
    expect(occludeeKindOf(new THREE.PointLight())).toBeNull();
    expect(occludeeKindOf(new THREE.Line(new THREE.BufferGeometry()))).toBeNull();
  });

  it('follows the scene\'s drawables: new ones in, gone ones out, a new material classified again', () => {
    const r = new OccludeeRegistry();
    const a = box();
    const b = box();
    const light = new THREE.DirectionalLight();
    const children: THREE.Object3D[] = [a, light, b];
    expect(r.sync(children)).toBe(true);
    expect(r.size).toBe(2);
    expect(r.sync(children)).toBe(false);
    // b leaves while a light comes: b is dropped.
    children.splice(2, 1, new THREE.PointLight());
    expect(r.sync(children)).toBe(true);
    expect([...r.values()].map((o) => o.object)).toEqual([a]);
    a.material = new THREE.MeshBasicMaterial({ transparent: true });
    expect(r.sync(children)).toBe(true);
    expect(r.get(a)?.kind).toBe('transparent');
    expect(r.counts()).toMatchObject({ transparent: 1, single: 0 });
  });

  it('follows the marked draws nested below a marked group (a voxel world\'s chunks), only while they are shown', () => {
    const r = new OccludeeRegistry();
    const root = new THREE.Group();
    const node = new THREE.Group();
    const chunk = box();
    const seam = box();
    const other = box();
    markOccludee(chunk, 'single');
    markOccludee(seam, 'single');
    node.add(chunk);
    root.add(node, seam, other);
    const out: THREE.Object3D[] = [];
    // Not marked: the group alone is followed (and is no draw).
    r.sync(occludeeCandidates([root], out));
    expect(r.size).toBe(0);
    markOccludeeGroup(root);
    expect(r.sync(occludeeCandidates([root], out))).toBe(true);
    expect([...r.values()].map((o) => o.object).sort((a, b) => a.id - b.id)).toEqual([chunk, seam]);
    expect(r.get(chunk)?.kind).toBe('single');
    // A hidden level (its group) leaves the registry; the whole root hidden, everything.
    node.visible = false;
    expect(r.sync(occludeeCandidates([root], out))).toBe(true);
    expect([...r.values()].map((o) => o.object)).toEqual([seam]);
    root.visible = false;
    r.sync(occludeeCandidates([root], out));
    expect(r.size).toBe(0);
  });

  it('bounds in the world and the facts the runtime decides on (an instanced draw: the box over every copy)', () => {
    const m = box(2);
    m.position.set(10, 0, 0);
    m.updateMatrixWorld();
    const r = new OccludeeRegistry();
    r.sync([m]);
    const o = r.get(m)!;
    const world = occludeeWorldBounds(o, new THREE.Box3());
    expect(world.min.toArray()).toEqual([9, -1, -1]);
    expect(world.max.toArray()).toEqual([11, 1, 1]);
    const facts = occludeeFactsOf(o, new THREE.Vector3(10, 0, 20), Math.tan(Math.PI / 6));
    expect(facts).toMatchObject({ kind: 'single', triangles: 12, items: 1 });
    expect(facts.screenShare).toBeCloseTo(Math.sqrt(3) / (20 * Math.tan(Math.PI / 6)));
    // Twelve triangles are not worth a test of their own.
    expect(occludeeClassOf(facts)).toBe('never');

    const copies = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3);
    for (let i = 0; i < 3; i += 1) copies.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 10, 0, 0));
    copies.updateMatrixWorld();
    r.sync([copies]);
    const c = r.get(copies)!;
    expect(occludeeWorldBounds(c, new THREE.Box3()).max.x).toBe(20.5);
    const cf = occludeeFactsOf(c, new THREE.Vector3(10, 0, 50), 0.5);
    expect(cf).toMatchObject({ kind: 'instanced', triangles: 12, items: 3 });
  });
});

function culler(setting: { value: OcclusionCulling }, renderer: { value: 'webgpu' | 'webgl2' | null }, pinned: 'off' | 'hiz' | null = null) {
  const scene = new THREE.Scene();
  const marks: string[] = [];
  let changes = 0;
  const c = new OcclusionCuller({ scene, setting: () => setting.value, renderer: () => renderer.value, pinned, canvas: { setAttribute: (k, v) => void (k === 'data-tl-occlusion' && marks.push(v)) }, changed: () => void (changes += 1) });
  return { scene, c, marks, changes: () => changes };
}

describe('the walk for occludees', () => {
  it('finds what comes and goes in the same frame, at the scene and below a followed group, and a change in place within a few', () => {
    const { scene, c } = culler({ value: 'on' }, { value: 'webgpu' });
    const group = new THREE.Group();
    markOccludeeGroup(group);
    const a = box();
    scene.add(a, group);
    c.update();
    expect(c.registry.size).toBe(1);
    const b = box();
    markOccludee(b, 'blocks');
    group.add(b);
    c.update();
    expect(c.registry.get(b)).toBeDefined();
    group.remove(b);
    c.update();
    expect(c.registry.get(b)).toBeUndefined();
    a.material = new THREE.MeshBasicMaterial({ transparent: true });
    let frames = 0;
    while (c.registry.get(a)?.kind !== 'transparent' && frames < 20) {
      c.update();
      frames += 1;
    }
    expect(frames).toBeLessThanOrEqual(6);
  });
});

describe('what comes and goes, followed on its own', () => {
  it('is asked by itself whether its copies are worth testing, and all are once more where a walk of the scene finds a change, and for another renderer', () => {
    const asked: number[] = [];
    const worthTesting = vi.spyOn(InstanceOcclusion.prototype, 'worthTesting').mockImplementation((draws) => {
      const list = [...draws];
      asked.push(list.length);
      return list.slice(1);
    });
    const handed: number[] = [];
    const update = vi.spyOn(InstanceOcclusion.prototype, 'update').mockImplementation((draws) => void handed.push([...draws].length));
    onTestFinished(() => [worthTesting, update].forEach((s) => s.mockRestore()));
    let gpu: object | null = {};
    const scene = new THREE.Scene();
    const copies = (): THREE.InstancedMesh => new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 4);
    const first = Array.from({ length: 5 }, copies);
    scene.add(box(), ...first);
    const c = new OcclusionCuller({ scene, setting: () => 'on', renderer: () => 'webgpu', pinned: null, gpu: () => gpu });
    onTestFinished(() => c.dispose());
    const frame = (): [number[], number | undefined] => {
      asked.length = handed.length = 0;
      c.update();
      return [[...asked], handed.at(-1)];
    };
    expect(frame()).toEqual([[5], 4]);
    expect(frame()).toEqual([[], 4]);
    const [one, other] = [copies(), copies()];
    scene.add(one, other);
    expect(frame()).toEqual([[2], 5]);
    scene.remove(other, first[1]!);
    expect(frame()).toEqual([[], 3]);
    // Another material of one is found as the scene is gone through: that one is asked, and once through it all are.
    first[2]!.material = new THREE.MeshBasicMaterial();
    const found: ReturnType<typeof frame>[] = [];
    for (let k = 0; k < 20; k += 1) {
      const now = frame();
      if (now[0].length > 0) found.push(now);
    }
    expect(found).toEqual([[[1], 2], [[5], 4]]);
    gpu = {};
    expect(frame()).toEqual([[5], 4]);
    gpu = null;
    frame();
    scene.remove(one);
    gpu = {};
    expect(frame()).toEqual([[4], 3]);
  });

  it('leaves the registry as a walk of the whole scene would, whatever comes, goes, is hidden or moves between groups', () => {
    const scene = new THREE.Scene();
    followOccludees(scene);
    const arrivals = new OccludeeArrivals();
    arrivals.listen(true);
    onTestFinished(() => arrivals.listen(false));
    const own = new OccludeeRegistry();
    const whole = new OccludeeRegistry();
    const told = new Set<Occludee>();
    own.reader = { came: (o) => void told.add(o), left: (o) => expect(told.delete(o)).toBe(true) };
    const out: THREE.Object3D[] = [];
    const follow = (o: THREE.Object3D): void => void own.came(o, occludeeCandidatesAt(scene, o, out));
    const groups = [new THREE.Group(), new THREE.Group()];
    for (const g of groups) markOccludeeGroup(g);
    scene.add(...groups);
    expect(arrivals.take(follow), 'the first time nothing is told apart').toBe(false);
    own.sync(occludeeCandidates(scene.children, out));
    let seed = 11;
    const rnd = (n: number): number => (seed = (seed * 16807) % 2147483647) % n;
    const made: THREE.Object3D[] = [];
    let most = 0;
    for (let frame = 0; frame < 300; frame += 1) {
      for (let k = rnd(4); k > 0; k -= 1) {
        const places = [scene, ...groups];
        if (made.length < 8 || rnd(2) === 0) {
          const m = box(1, rnd(4) === 0);
          if (rnd(3) > 0) markOccludee(m, 'single');
          const node = new THREE.Group();
          node.visible = rnd(4) > 0;
          const o = rnd(2) === 0 ? m : node.add(m);
          made.push(o);
          places[rnd(3)]!.add(o);
        } else {
          const o = made[rnd(made.length)]!;
          if (rnd(2) === 0) o.removeFromParent();
          else places[rnd(3)]!.add(o);
        }
      }
      // A group goes with all it holds, and comes back.
      if (rnd(20) === 0) (groups[0]!.parent === null ? scene.add(groups[0]!) : scene.remove(groups[0]!));
      expect(arrivals.take(follow)).toBe(true);
      whole.sync(occludeeCandidates(scene.children, out));
      const ids = (r: OccludeeRegistry): number[] => [...r.values()].map((o) => o.object.id).sort((a, b) => a - b);
      expect(ids(own), `frame ${frame}`).toEqual(ids(whole));
      expect(own.counts()).toEqual(whole.counts());
      expect(told).toEqual(new Set(own.values()));
      most = Math.max(most, own.size);
    }
    expect(most).toBeGreaterThan(8);
    own.clear();
    expect(told.size).toBe(0);
  });

  it('gone through in parts comes to what a walk of the whole scene finds, whatever changes in place meanwhile', () => {
    const scene = new THREE.Scene();
    followOccludees(scene);
    const arrivals = new OccludeeArrivals();
    arrivals.listen(true);
    onTestFinished(() => arrivals.listen(false));
    const own = new OccludeeRegistry();
    const told = new Set<Occludee>();
    own.reader = { came: (o) => void told.add(o), left: (o) => expect(told.delete(o)).toBe(true) };
    const round = new OccludeeRound();
    const out: THREE.Object3D[] = [];
    const at = (o: THREE.Object3D): THREE.Object3D[] => occludeeCandidatesAt(scene, o, out);
    const groups = [new THREE.Group(), new THREE.Group()];
    for (const g of groups) markOccludeeGroup(g);
    const meshes: THREE.Mesh[] = [];
    const nodes: THREE.Group[] = [];
    for (let k = 0; k < 40; k += 1) {
      const m = box(1, k % 7 === 0);
      if (k % 3 > 0) markOccludee(m, 'single');
      meshes.push(m);
      const node = new THREE.Group();
      if (k % 2 === 0) nodes.push(node.add(m));
      [scene, groups[0]!, groups[1]!][k % 5 > 2 ? 0 : (k % 5) % 3]!.add(k % 2 === 0 ? node : m);
    }
    scene.add(...groups);
    arrivals.take(() => undefined);
    own.sync(occludeeCandidates(scene.children, out));
    round.begin(out.length);
    let looks = 0;
    let rounds = 0;
    const frame = (n: number): void => {
      expect(arrivals.take((o) => void own.came(o, at(o)))).toBe(true);
      looks = 0;
      if (round.next(scene, n, (o) => (looks += 1, own.again(o)))) {
        own.roundDone(at);
        rounds += 1;
      }
      expect(looks).toBeLessThanOrEqual(n);
      expect(told).toEqual(new Set(own.values()));
    };
    let seed = 5;
    const rnd = (n: number): number => (seed = (seed * 16807) % 2147483647) % n;
    const found = new Set<string>();
    for (let k = 0; k < 60; k += 1) {
      for (let f = rnd(12); f > 0; f -= 1) {
        const m = meshes[rnd(meshes.length)]!;
        const what = rnd(5);
        if (what === 0) m.material = new THREE.MeshBasicMaterial({ transparent: rnd(2) === 0 });
        else if (what === 1) m.visible = !m.visible;
        else if (what === 2) nodes[rnd(nodes.length)]!.visible = rnd(2) === 0;
        // Below a node nobody is told of what comes and goes.
        else if (what === 3) nodes[rnd(nodes.length)]!.add(m);
        else scene.add(m);
        frame(1 + rnd(7));
      }
      const from = rounds;
      while (rounds < from + 3) frame(5);
      const whole = new OccludeeRegistry();
      whole.sync(occludeeCandidates(scene.children, out));
      const ids = (r: OccludeeRegistry): number[] => [...r.values()].map((o) => o.object.id).sort((a, b) => a - b);
      expect(ids(own), `after ${k}`).toEqual(ids(whole));
      expect([own.counts(), own.roleCounts()]).toEqual([whole.counts(), whole.roleCounts()]);
      found.add(ids(own).join());
    }
    expect(found.size).toBeGreaterThan(20);
  });

  it('of what is gone through in parts drops nothing it passed over, others having left before it', () => {
    const scene = new THREE.Scene();
    followOccludees(scene);
    const boxes = Array.from({ length: 12 }, () => box());
    scene.add(...boxes);
    const r = new OccludeeRegistry();
    r.sync(scene.children);
    const left: Occludee[] = [];
    r.reader = { came: () => undefined, left: (o) => void left.push(o) };
    const round = new OccludeeRound();
    round.begin(12);
    const met: THREE.Object3D[] = [];
    const again = (o: THREE.Object3D): void => {
      met.push(o);
      r.again(o);
    };
    expect(round.next(scene, 6, again)).toBe(false);
    scene.remove(...boxes.slice(0, 3));
    for (const b of boxes.slice(0, 3)) r.came(b, []);
    const { revision } = r;
    expect(round.next(scene, 6, again)).toBe(true);
    expect(met.length, 'three were passed over').toBe(9);
    expect(r.roundDone((o) => occludeeCandidatesAt(scene, o, []))).toBe(false);
    expect([r.size, left.length, r.revision]).toEqual([9, 3, revision]);
    expect(round.size).toBe(9);
    // One that left with nobody told is gone with the round after.
    scene.children.splice(4, 1);
    boxes[7]!.parent = null;
    while (!round.next(scene, 4, again));
    expect(r.roundDone((o) => occludeeCandidatesAt(scene, o, []))).toBe(true);
    expect([r.size, left.length]).toEqual([8, 4]);
  });

  it('gone through in parts knows of stand-ins as long as the scene has some', () => {
    const scene = new THREE.Scene();
    const standin = box();
    standin.userData[OCCLUDER_STANDIN_KEY] = true;
    scene.add(box(), standin, box());
    const r = new OccludeeRegistry();
    r.sync(scene.children);
    expect(r.hasStandins).toBe(true);
    const round = new OccludeeRound();
    const once = (): void => {
      while (!round.next(scene, 2, (o) => r.again(o)));
      r.roundDone((o) => occludeeCandidatesAt(scene, o, []));
    };
    once();
    once();
    expect(r.hasStandins).toBe(true);
    scene.remove(standin);
    once();
    expect(r.hasStandins).toBe(false);
    scene.add(standin);
    round.next(scene, 3, (o) => r.again(o));
    expect(r.hasStandins, 'at once').toBe(true);
  });

  it('tells its revision only when something changed, and gives up telling apart past a flood', () => {
    const r = new OccludeeRegistry();
    const scene = new THREE.Scene();
    followOccludees(scene);
    const a = box();
    scene.add(a);
    r.sync(scene.children);
    const { revision } = r;
    r.sync(scene.children);
    expect([r.came(a, [a]), r.revision]).toEqual([false, revision]);
    expect(r.came(a, [])).toBe(true);
    expect(r.revision).toBeGreaterThan(revision);
    const arrivals = new OccludeeArrivals();
    arrivals.listen(true);
    onTestFinished(() => arrivals.listen(false));
    arrivals.take(() => undefined);
    for (let i = 0; i < 2000; i += 1) scene.add(new THREE.Object3D());
    let told = 0;
    expect([arrivals.take(() => (told += 1)), told]).toEqual([false, 0]);
    scene.add(box());
    expect([arrivals.take(() => (told += 1)), told]).toEqual([true, 1]);
  });
});

describe('what moves its vertices past its bounds', () => {
  it('is no occludee unless it says how far (wind does); its bounds grow by that reach', () => {
    const plain = box(2);
    expect(vertexReachOf(plain)).toBe(0);
    const skinned = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const pooled = box();
    pooled.userData[SKIN_DRAW_KEY] = {};
    const morphed = box();
    morphed.geometry.morphAttributes['position'] = [morphed.geometry.getAttribute('position').clone()];
    const offset = box();
    (offset.material as unknown as { positionNode: unknown }).positionNode = {};
    const windy = box(2);
    (windy.material as unknown as { positionNode: unknown }).positionNode = {};
    let wind = 0.25;
    declareVertexReach(windy.material as THREE.Material, () => wind);
    expect([skinned, pooled, morphed, offset].map((m) => vertexReachOf(m))).toEqual([null, null, null, null]);
    expect([skinned, pooled, morphed, offset, windy].map(occludeeKindOf)).toEqual([null, null, null, null, 'single']);
    // A terrain page bounds its own heights: marked, it stays one.
    const page = box();
    (page.material as unknown as { positionNode: unknown }).positionNode = {};
    markOccludee(page, 'terrain');
    expect(occludeeKindOf(page)).toBe('terrain');
    // The wind's reach now grows the bounds; stronger wind, larger bounds.
    const r = new OccludeeRegistry();
    r.sync([windy]);
    expect(occludeeWorldBounds(r.get(windy)!, new THREE.Box3()).max.toArray()).toEqual([1.25, 1.25, 1.25]);
    wind = 1;
    expect(occludeeWorldBounds(r.get(windy)!, new THREE.Box3()).min.toArray()).toEqual([-2, -2, -2]);
    // A clone carries no declared reach: never culled.
    const clone = new THREE.Mesh(windy.geometry, (windy.material as THREE.Material).clone());
    (clone.material as unknown as { positionNode: unknown }).positionNode = {};
    expect(occludeeKindOf(clone)).toBeNull();
  });
});

describe('the two-pass frame', () => {
  it('hides only childless first-pass draws while the second render walks the scene: a child (glass, a light) under one is still found', () => {
    const solid = box();
    const withGlass = box();
    withGlass.add(box(0.5, true));
    const withLight = box();
    withLight.add(new THREE.PointLight());
    const r = new OccludeeRegistry();
    r.sync([solid, withGlass, withLight, box(1, true)]);
    const lifted = [...r.values()].map((o) => liftedForSecondPass(o, false, false));
    expect(lifted).toEqual([true, false, false, false]);
    // Drawn by the second pass too, or moved to it: never hidden from it.
    expect(liftedForSecondPass(r.get(solid)!, true, false)).toBe(false);
    expect(liftedForSecondPass(r.get(solid)!, false, true)).toBe(false);
  });
});

describe('occlusion culler', () => {
  it('culls on the setting\'s path for the renderer; the page flag pins one; off keeps no occludees', () => {
    const setting = { value: 'on' as OcclusionCulling };
    const renderer = { value: null as 'webgpu' | 'webgl2' | null };
    const h = culler(setting, renderer);
    h.scene.add(box(), box(), new THREE.AmbientLight());
    h.c.update();
    expect(h.c.diagnostics()).toMatchObject({ setting: 'on', path: 'off', occludees: 0 });
    renderer.value = 'webgpu';
    h.c.update();
    expect(h.c.diagnostics()).toMatchObject({ path: 'hiz', source: 'setting', occludees: 2, tested: 0, culled: 0, pass1Culled: 0, pass2Drawn: 0, gpuMs: null });
    expect(h.marks[h.marks.length - 1]).toBe('hiz|2|0|0|0');
    // On WebGL 2 nothing is culled (it has no culling path).
    renderer.value = 'webgl2';
    h.c.update();
    expect(h.c.diagnostics()).toMatchObject({ setting: 'on', path: 'off', occludees: 0 });
    // Auto (a project that does not set it) culls nothing on either renderer for now.
    setting.value = 'auto';
    h.c.update();
    expect(h.c.path()).toBe('off');
    renderer.value = 'webgpu';
    h.c.update();
    expect(h.c.diagnostics()).toMatchObject({ setting: 'auto', path: 'off', occludees: 0 });
    setting.value = 'off';
    h.c.update();
    expect(h.c.diagnostics()).toMatchObject({ setting: 'off', path: 'off', occludees: 0 });
    expect(h.marks[h.marks.length - 1]).toBe('off|0|0|0|0');
    expect(occlusionFromUrl('?occlusion=hiz&x=1')).toBe('hiz');
    expect(occlusionFromUrl('?occlusion=on')).toBeNull();
    expect(occlusionFromUrl('?occlusion=queries')).toBeNull();
    // The pyramid's debug view pins the path that builds it.
    expect(occlusionFromUrl('?occlusion=pyramid')).toBe('hiz');
    expect(occlusionFromUrl('?occlusion=pyramid:4')).toBe('hiz');
    expect([occlusionPyramidFromUrl('?occlusion=pyramid'), occlusionPyramidFromUrl('?occlusion=pyramid:4'), occlusionPyramidFromUrl('?occlusion=hiz'), occlusionPyramidFromUrl('?occlusion=pyramid:x')]).toEqual([0, 4, null, null]);
    const pinned = culler({ value: 'on' }, { value: 'webgpu' }, 'off');
    expect(pinned.c.diagnostics()).toMatchObject({ path: 'off', source: 'page', pinned: 'off' });
  });

  it('auto takes the pyramid only while a voxel far field draws: none drawn (or 2 s and enough two-pass frames after its last draw) builds no two-pass frame and lists no occludee; on always takes it', () => {
    const clock = { now: 1000 };
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    onTestFinished(() => now.mockRestore());
    const setting = { value: 'auto' as OcclusionCulling };
    const gpu = {};
    const scene = new THREE.Scene();
    // A voxel world's far field (its node boxes' draw, drawn after the pyramid when there is one) and draws that could be culled.
    const far = box(50);
    const farNodes = new FarNodeCopies(far, new THREE.InstancedInterleavedBuffer(new Float32Array(4 * FAR_NODE_FLOATS), FAR_NODE_FLOATS), new Float32Array(4 * 6), 4);
    expect(far.userData[AFTER_PYRAMID_KEY]).toBe(true);
    scene.add(far, ...Array.from({ length: 6 }, () => box(4)));
    const c = new OcclusionCuller({ scene, setting: () => setting.value, renderer: () => 'webgpu', pinned: null, gpu: () => gpu });
    const off = (): void => {
      expect(c.needsEnvironment()).toBe(false);
      expect(c.scenePasses()).toBeNull();
      expect(c.diagnostics()).toMatchObject({ setting: 'auto', path: 'off', source: 'setting', occludees: 0, tested: 0, pass1Culled: 0, pass2Drawn: 0, pyramid: null, gpuMs: null });
    };
    // No far field drawn yet: nothing culls.
    for (let i = 0; i < 3; i++) c.update();
    off();
    // The view draws the far field: auto takes the pyramid.
    farNodes.beforeDraw(scene, true);
    c.update();
    expect(c.diagnostics()).toMatchObject({ setting: 'auto', path: 'hiz', source: 'setting' });
    expect(c.diagnostics().occludees).toBeGreaterThan(0);
    const drawnWithoutAsk = (): void => {
      for (let i = 0; i < PYRAMID_WANTED_DRAWS; i++) twoPassFrameDrawn(scene);
    };
    // A draw that is not the view's (a shadow map) never asks.
    clock.now += 2001;
    drawnWithoutAsk();
    farNodes.beforeDraw(scene, false);
    c.update();
    off();
    // The view's draw again, then 2 s without one: the path is given back once frames were drawn without it.
    farNodes.beforeDraw(scene, true);
    c.update();
    expect(c.path()).toBe('hiz');
    clock.now += 1999;
    c.update();
    expect(c.path()).toBe('hiz');
    clock.now += 2;
    c.update();
    expect(c.path(), 'no frame drawn since its ask (a held present): kept').toBe('hiz');
    drawnWithoutAsk();
    c.update();
    off();
    setting.value = 'on';
    c.update();
    expect(c.needsEnvironment()).toBe(true);
    expect(c.diagnostics()).toMatchObject({ setting: 'on', path: 'hiz', source: 'setting' });
    expect(c.diagnostics().occludees).toBeGreaterThan(0);
    setting.value = 'auto';
    c.update();
    off();
    c.dispose();
  });

  it('an on setting on WebGL 2 draws everything and says so once; auto and a WebGPU renderer say nothing', () => {
    const problems: string[] = [];
    const setting = { value: 'auto' as OcclusionCulling };
    const renderer = { value: 'webgl2' as 'webgpu' | 'webgl2' };
    const c = new OcclusionCuller({ scene: new THREE.Scene(), setting: () => setting.value, renderer: () => renderer.value, pinned: null, onProblem: (code, message) => void problems.push(`${code}: ${message}`) });
    c.update();
    expect(problems).toEqual([]);
    setting.value = 'on';
    renderer.value = 'webgpu';
    c.update();
    expect([c.path(), problems.length]).toEqual(['hiz', 0]);
    renderer.value = 'webgl2';
    c.update();
    c.update();
    expect(c.path()).toBe('off');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^${OCCLUSION_NO_PATH_PROBLEM}: occlusion_culling is on, but only WebGPU culls`));
    c.dispose();
  });

  it('the scene\'s switch: tools read the path and pin one; what the old path hid is shown at once, other reasons stay', () => {
    const h = culler({ value: 'on' }, { value: 'webgpu' });
    const a = box();
    const b = box();
    h.scene.add(a, b);
    h.c.update();
    const sw = h.scene.userData[OCCLUSION_SWITCH_KEY] as OcclusionSwitch;
    expect(sw.path()).toBe('hiz');
    // What a path hid (here by hand, as a path would): back in view when the path changes.
    hideFromView(a, HIDDEN_BY_OCCLUSION, true);
    hideFromView(b, HIDDEN_BY_OCCLUSION, true);
    hideFromView(b, HIDDEN_BY_ROOM, true);
    const before = h.changes();
    sw.pin('off');
    expect(sw.path()).toBe('off');
    expect(hiddenFromView(a, HIDDEN_BY_OCCLUSION)).toBe(false);
    expect(a.layers.isEnabled(0)).toBe(true);
    expect(hiddenFromView(b, HIDDEN_BY_ROOM)).toBe(true);
    expect(b.layers.isEnabled(0)).toBe(false);
    expect(h.changes()).toBeGreaterThan(before);
    // Pinned off, a frame hides nothing again (an oracle's own hiding stands).
    hideFromView(a, HIDDEN_BY_OCCLUSION, true);
    h.c.update();
    expect(hiddenFromView(a, HIDDEN_BY_OCCLUSION)).toBe(true);
    sw.pin(null);
    expect(sw.path()).toBe('hiz');
    expect(hiddenFromView(a, HIDDEN_BY_OCCLUSION)).toBe(false);
    h.c.dispose();
    expect(h.scene.userData[OCCLUSION_SWITCH_KEY]).toBeUndefined();
  });

  it('a quality level turns it off over the project\'s setting, and the level above takes the project\'s again', () => {
    const renderControl = createRenderControl({ occlusionCulling: 'on' });
    const q = createQualityControl(
      { renderControl, lodTuning: new LodTuning(), setLightLimits: () => undefined, setPixelRatioCap: () => undefined, environment: () => null, changed: () => undefined },
      { project: { quality: 'low', qualityLevels: [{ id: 'low', occlusionCulling: 'off' }, { id: 'high' }] } },
    );
    const h = culler({ get value() { return renderControl.occlusionCulling(); } } as { value: OcclusionCulling }, { value: 'webgpu' });
    expect(renderControl.diagnostics().occlusionCulling).toBe('off');
    expect(h.c.path()).toBe('off');
    q.choose('high');
    expect(renderControl.occlusionCulling()).toBe('on');
    expect(h.c.path()).toBe('hiz');
    renderControl.set({ occlusionCulling: 'off' });
    expect(h.c.path()).toBe('off');
  });

  it('caches rejected non-occludee meshes and invalidates on frustumCulled, material swap, transparent toggle, markHostDrawing, and clear', () => {
    const reg = new OccludeeRegistry();
    const sky = box();
    sky.frustumCulled = false;
    const matOpaque = new THREE.MeshBasicMaterial({ transparent: false });
    const matTrans = new THREE.MeshBasicMaterial({ transparent: true });
    const parent = new THREE.Group();
    const hosted = box();
    parent.add(hosted);

    // Non-meshes are skipped and frustumCulled=false mesh is rejected once.
    const light = new THREE.PointLight();
    expect(reg.sync([light, sky])).toBe(false);
    expect(reg.size).toBe(0);
    expect(reg.sync([light, sky])).toBe(false);

    // Changing frustumCulled reclassifies the cached rejected mesh.
    sky.frustumCulled = true;
    expect(reg.sync([sky])).toBe(true);
    expect(reg.get(sky)?.kind).toBe('single');

    // Swapping to an unculled transparent material transitions back to rejected (none when marked off) — test frustumCulled false -> transparent material swap.
    sky.frustumCulled = false;
    sky.material = matTrans;
    reg.clear();
    expect(reg.sync([sky])).toBe(true);
    expect(reg.get(sky)?.kind).toBe('transparent');

    // Skinned mesh with no reach is rejected; toggling frustumCulled or swapping material / transparent invalidates rejection cache cleanly.
    const rej = box();
    rej.frustumCulled = false;
    rej.material = matOpaque;
    reg.clear();
    expect(reg.sync([rej])).toBe(false);
    expect(reg.size).toBe(0);
    matOpaque.transparent = true;
    expect(reg.sync([rej])).toBe(true);
    expect(reg.get(rej)?.kind).toBe('transparent');

    // markHostDrawing invalidates a previously accepted/rejected mesh below the marked root.
    reg.clear();
    expect(reg.sync([hosted])).toBe(true);
    expect(reg.size).toBe(1);
    markHostDrawing(parent);
    reg.clear();
    const rechecked = box();
    rechecked.frustumCulled = false;
    const hostWrap = new THREE.Group();
    hostWrap.add(rechecked);
    expect(reg.sync([rechecked])).toBe(false);
    markHostDrawing(hostWrap);
    rechecked.frustumCulled = true;
    expect(reg.sync([rechecked])).toBe(false);
    expect(reg.get(rechecked)).toBeUndefined();

    // occludeeCandidates recurses into visible marked groups only and skips invisible subtrees.
    const group = new THREE.Group();
    markOccludeeGroup(group);
    const visLeaf = box();
    markOccludee(visLeaf, 'blocks');
    const hiddenBranch = new THREE.Group();
    hiddenBranch.visible = false;
    const hiddenLeaf = box();
    markOccludee(hiddenLeaf, 'blocks');
    hiddenBranch.add(hiddenLeaf);
    group.add(visLeaf, hiddenBranch);
    const out: THREE.Object3D[] = [];
    occludeeCandidates([group], out);
    expect(out).toEqual([group, visLeaf]);

    // hasStandins toggles true when a stand-in enters and false when it leaves or clears.
    const standin = box();
    standin.userData['__tlOccluderStandin'] = true;
    reg.sync([rechecked, standin]);
    expect(reg.hasStandins).toBe(true);
    reg.sync([rechecked]);
    expect(reg.hasStandins).toBe(false);
    reg.sync([standin]);
    expect(reg.hasStandins).toBe(true);
    reg.clear();
    expect(reg.hasStandins).toBe(false);
  });
});
