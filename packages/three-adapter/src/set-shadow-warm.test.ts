/**
 * An arriving instance set's shadow programs are built before a frame draws it: the program warmer hands its casting
 * draws to a shadow group, and the key light's cached shadow node builds them by a real pass of its two maps over
 * them alone. Real copy sets (`copies-gpu.ts`), the real cached shadow node, and three r187's own renderer parts
 * (render objects, node manager, the WGSL node builder) built in Node over a backend that draws nothing; three's
 * render walk is the test's (visible meshes in the camera's layers through the pass's render-object function and
 * three's own `renderObject`). Counts of programs built, never time.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial, WebGPURenderer, WebGPUCoordinateSystem, RenderTarget } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { CachedShadowNode } from './cached-shadow';
import { buildGpuCopySet, type GpuCopySetHandle } from './copies-gpu';
import { COPY_ROWS_ATTRIBUTE } from './copy-rows-draw';
import type { Precompile } from './environment-nodes';
import { INSTANCE_SET_KEY } from './instancing';
import { installBuildMarks, installBuildReuse, listenFrameBuilds, pinBuilds, type FrameBuild } from './node-builds';
import { InstanceOcclusion } from './occlusion-instances';
import { PrecompileGate } from './precompile-gate';
import { programKeyOf, ProgramWarmer, shadowKeyOf, WARM_SET_SHADOW_GROUP_DRAWS, warmShownModels } from './program-warmer';
import { shadowSourceCounts, shadowSourceKind, shadowSourceOf } from './shadow-source';
import { StaticShadowRevision } from './shadow-casters';
import type { ModelInstance } from './visual';
import { shadowInside } from './shadow-renderer-fixture';

const COPIES = 8;

/** A model of one level: two meshes of `material`. */
function template(material: THREE.Material): ModelInstance {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material), new THREE.Mesh(new THREE.BoxGeometry(0.5, 2, 0.5), material));
  return { glbRoot: root } as unknown as ModelInstance;
}

function copies(x: number): Float32Array {
  const f = new Float32Array(COPIES * INSTANCE_FLOATS);
  for (let c = 0; c < COPIES; c += 1) f.set([x + c * 2, 0, 0, 0, 0, 0, 1, 1, 1, 1], c * INSTANCE_FLOATS);
  return f;
}

/** A textured material that draws opaque (a plain shadow source: its map is not read by a shadow pass). */
function textured(name: string, side: THREE.Side = THREE.FrontSide): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ map: new THREE.Texture(), side });
  m.name = name;
  return m;
}

/** A cut-out material: its map's alpha tested (one shadow source for every map read alike). */
function cutout(name: string, map: THREE.Texture = new THREE.Texture()): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ map, alphaTest: 0.5 });
  m.name = name;
  return m;
}

/** A material whose vertices move (wind): its own shadow source. */
function windy(name: string): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ map: new THREE.Texture() });
  m.positionNode = TSL.positionLocal.add(TSL.vec3(TSL.sin(TSL.time), 0, 0));
  m.name = name;
  return m;
}

interface Built {
  readonly object: THREE.Object3D;
  readonly key: unknown;
  readonly scene: THREE.Scene;
}

/**
 * A WebGPU renderer whose backend draws nothing (initialised without a device) and whose render is three's walk over
 * a scene through the pass's render-object function and three's own `renderObject`; each render object is made and
 * its node program built by three's own parts.
 */
async function liveRenderer() {
  const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
  const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  const backend = (renderer as unknown as { backend: Record<string, unknown> }).backend;
  backend.init = async () => undefined;
  backend.renderer = renderer;
  (renderer as unknown as { hasFeature: () => boolean }).hasFeature = () => false;
  await renderer.init();
  const r = renderer as unknown as {
    _objects: { get(...a: unknown[]): { initialCacheKey: unknown } };
    _nodes: { getForRender(ro: unknown): unknown };
    _renderContexts: { get(t: unknown, mrt: unknown, depth: number, camera: unknown): unknown };
    _currentRenderContext: unknown;
    _handleObjectFunction: (...a: unknown[]) => void;
    render(s: THREE.Scene, c: THREE.Camera): void;
    shadowMap: { enabled: boolean };
    compute: () => void;
  };
  r.shadowMap.enabled = true;
  r.compute = () => undefined;
  const built: Built[] = [];
  r.render = (scene, camera) => {
    r._currentRenderContext = r._renderContexts.get(renderer.getRenderTarget(), renderer.getMRT(), 0, camera);
    r._handleObjectFunction = (object, material, s, c, lightsNode, _group, clippingContext, passId) => {
      const ro = r._objects.get(object, material, s, c, lightsNode, r._currentRenderContext, clippingContext, passId);
      r._nodes.getForRender(ro);
      built.push({ object: object as THREE.Object3D, key: ro.initialCacheKey, scene: s as THREE.Scene });
    };
    const fn = renderer.getRenderObjectFunction() ?? ((...a: unknown[]) => (renderer.renderObject as (...b: unknown[]) => void)(...a));
    const lightsNode = renderer.lighting.getNode(scene);
    scene.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh !== true || !camera.layers.test(o.layers)) return;
      (fn as (...a: unknown[]) => void)(o, scene, camera, mesh.geometry, mesh.material, null, lightsNode, null, null);
    });
  };
  expect(installBuildMarks(renderer)).toBe(true);
  const frameBuilds: FrameBuild[] = [];
  listenFrameBuilds(renderer, (b) => frameBuilds.push(b));
  return { renderer, built, frameBuilds };
}

/** A scene with a shadow-casting sun drawn through the cached shadow node, and the frame's shadow draw. */
async function stage() {
  const live = await liveRenderer();
  const scene = new THREE.Scene();
  // The culled-instance table sets join at their first draw (its rows give their geometry another layout).
  const occ = new InstanceOcclusion(live.renderer as never, { drawing: 0, firstPass: () => true });
  occ.attach(scene);
  const light = new THREE.DirectionalLight();
  light.castShadow = true;
  const revision = new StaticShadowRevision(() => 0);
  const node = new CachedShadowNode(light, revision, { mapSize: 256, halfExtent: 30, near: 0.5, far: 200, distance: 100, bias: 0, normalBias: 0, turnDegrees: 0.25 });
  const builder = { renderer: live.renderer, camera: { coordinateSystem: WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new RenderTarget(w, h) };
  node.setup(builder);
  shadowInside<{ dynamicNode: { ensureTarget(b: unknown): void } }>(node).dynamicNode.ensureTarget(builder);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  camera.position.set(0, 3, 10);
  camera.lookAt(0, 0, 0);
  const point = new THREE.Vector3();
  const dir = new THREE.Vector3(-0.4, -0.8, -0.45).normalize();
  let frameId = 0;
  return {
    ...live,
    scene,
    node,
    add(material: THREE.Material | ModelInstance, x: number): GpuCopySetHandle {
      const model = (material as THREE.Material).isMaterial === true ? template(material as THREE.Material) : (material as ModelInstance);
      const set = buildGpuCopySet(model, copies(x), COPIES, `set-${x}`, { chunkSize: 8 });
      for (const m of set.drawMeshes) m.castShadow = true;
      scene.add(set.group);
      scene.updateMatrixWorld(true);
      return set;
    },
    /** A drawn frame's colour pass (the view's camera, the canvas). */
    colour(): void {
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      live.renderer.setRenderTarget(null);
      live.renderer.render(scene, camera);
    },
    /** A drawn frame's shadow: the maps placed and drawn as the frame draws them. */
    frame(): void {
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      node.follow(point, point, dir);
      node.roll();
      node.updateBefore({ renderer: live.renderer, scene, camera, frameId: (frameId += 1) });
    },
  };
}

/** The shadow programs drawn frames built for `material` (by name). */
const shadowBuildsOf = (builds: readonly FrameBuild[], material: string): number => builds.filter((b) => b.pass === 'shadow' && b.material === material).length;

/** An instance set's draws, as the realization's render flags leave them (they cast). */
const isSetDraw = (o: unknown): boolean => (o as THREE.Object3D | null)?.userData?.[INSTANCE_SET_KEY] === true;

describe("an instance set's shadow programs, built when it arrives", () => {
  it('hands its colour draws to the warmer one a program key and its casting draws one a shadow key, its shadow programs built one draw a presented frame while it stays hidden, before it shows; a second set of the model hands none', async () => {
    const gate = new PrecompileGate(() => false);
    const warmer = new ProgramWarmer({ idle: () => gate.idle(), want: () => gate.want(), wantGroups: (g) => gate.wantGroups(g), wantBackground: (g, done) => gate.wantBackground(g, done), wantShadows: (g, presents, done) => gate.wantShadows(g, presents, done) });
    let shown: ((id: string, sub: THREE.Object3D) => void) | null = null;
    const ids = new Set<string>();
    warmShownModels({ onShown: (fn) => void (shown = fn), node: (id) => (ids.has(id) ? {} : undefined) }, warmer, () => false, () => true);
    const scene = new THREE.Scene();
    const model = template(textured('bark'));
    model.glbRoot.add(new THREE.Mesh(new THREE.BoxGeometry(), cutout('leaf')));
    const make = (id: string, x: number, of = model): GpuCopySetHandle => {
      const set = buildGpuCopySet(of, copies(x), COPIES, id, { chunkSize: 8 });
      for (const m of set.drawMeshes) m.castShadow = true;
      scene.add(set.group);
      ids.add(id);
      shown!(id, set.group);
      return set;
    };
    const settled: Precompile = { done: Promise.resolve(), lastProgressAt: () => performance.now(), aside: (d) => d(), release: () => undefined };
    const compiled: THREE.Object3D[][] = [];
    const warmedShadows: THREE.Object3D[][] = [];
    /** Frames until the warmer and the gate are idle: whether each was held, and whether the set was shown in it. */
    const run = async (set: GpuCopySetHandle) => {
      const frames: { held: boolean; shown: boolean; shadowWarm: boolean; gateIdle: boolean }[] = [];
      for (let i = 0; i < 20; i += 1) {
        warmer.frame();
        const gateIdle = gate.idle();
        const warmsBefore = warmedShadows.length;
        const held = gate.holds(() => false, (objects) => (objects !== undefined && compiled.push([...objects]), settled), (objects) => (warmedShadows.push([...objects]), settled));
        frames.push({ held, shown: set.group.visible, shadowWarm: warmedShadows.length > warmsBefore, gateIdle });
        await Promise.resolve();
        await Promise.resolve();
        if ((gate.idle() && warmer.stats().waiting === 0) || set.group.visible) break;
      }
      return frames;
    };
    const first = make('a', 0);
    const frames = await run(first);
    // Two materials (each a program key): two colour draws compiled; a plain and a cut-out look: two shadow keys built.
    const keys = (objs: THREE.Object3D[][]) => new Set(objs.flat().map((o) => programKeyOf(o as THREE.Mesh)));
    expect(keys(compiled).size).toBe(2);
    expect(compiled.flat()).toHaveLength(2);
    expect(warmedShadows.flat()).toHaveLength(2);
    expect(new Set(warmedShadows.flat().map((o) => shadowKeyOf(o as THREE.Mesh))).size).toBe(2);
    // Shadow groups of one draw, one a frame, each frame presenting (the set is hidden while held: no pass of it draws
    // the set), and the set hidden until both kinds are built.
    const groups = 2;
    expect(warmedShadows.every((g) => g.length === WARM_SET_SHADOW_GROUP_DRAWS)).toBe(true);
    const warmFrames = frames.filter((f) => f.shadowWarm);
    expect(warmFrames).toHaveLength(groups);
    expect(warmFrames.every((f) => !f.held && !f.shown)).toBe(true);
    expect(gate.diagnostics()?.shadowGroups).toBe(groups);
    expect(frames.filter((f) => f.shown && f.held)).toHaveLength(0);
    const firstShown = frames.findIndex((f) => f.shown);
    expect(firstShown).toBeGreaterThan(0);
    expect(frames.slice(0, firstShown).every((f) => !f.shown)).toBe(true);
    expect(warmer.stats().handed).toMatchObject({ copies: 2, 'copies-shadow': 2 });
    expect(warmer.stats().setsShown.count).toBe(1);
    // A second set of the model: its programs are built, it hands nothing and shows at once.
    const before = { compiled: compiled.length, shadows: warmedShadows.length };
    const second = make('b', 40);
    await run(second);
    expect(compiled.length).toBe(before.compiled);
    expect(warmedShadows.length).toBe(before.shadows);
    expect(second.group.visible).toBe(true);
    expect(warmer.stats().handed['copies-shadow']).toBe(2);
    // Two sets of new models a frame apart: the first shows once its own groups are built, while the gate still
    // builds the second's; the second shows once its own are.
    const modelOf = (name: string) => {
      const m = template(cutout(`${name}0`));
      for (let i = 1; i < 6; i += 1) m.glbRoot.add(new THREE.Mesh(new THREE.BoxGeometry(), cutout(`${name}${i}`)));
      return m;
    };
    const third = make('c', 80, modelOf('fern'));
    warmer.frame();
    gate.holds(() => false, (objects) => (objects !== undefined && compiled.push([...objects]), settled), (objects) => (warmedShadows.push([...objects]), settled));
    await Promise.resolve();
    await Promise.resolve();
    const fourth = make('d', 120, modelOf('reed'));
    const later = await run(third);
    expect(third.group.visible).toBe(true);
    expect(fourth.group.visible).toBe(false);
    // The frame it was first drawn in: the gate had the fourth's colour group still to build.
    expect(later.at(-1)!.gateIdle).toBe(false);
    expect(later.every((f) => !f.held)).toBe(true);
    await run(fourth);
    expect(fourth.group.visible).toBe(true);
    // Three waited (the second, all built, was never held).
    expect(warmer.stats().setsShown.count).toBe(3);
  });

  it('holds the present for a group the picture waits for (voxel stand-ins at the start), not for a set\'s', async () => {
    const gate = new PrecompileGate(() => false);
    const settled: Precompile = { done: Promise.resolve(), lastProgressAt: () => performance.now(), aside: (d) => d(), release: () => undefined };
    const warmed: THREE.Object3D[] = [];
    const frame = async (): Promise<boolean> => {
      const held = gate.holds(() => false, () => settled, (objects) => (warmed.push(...objects), settled));
      await Promise.resolve();
      await Promise.resolve();
      return held;
    };
    // The first present's precompile, then nothing wanted.
    await frame();
    expect(await frame()).toBe(false);
    const standIn = new THREE.Mesh();
    const setDraw = new THREE.Mesh();
    gate.wantShadows([[standIn]], false);
    gate.wantShadows([[setDraw]], true);
    expect(await frame()).toBe(true);
    expect(warmed).toEqual([standIn]);
    expect(await frame()).toBe(false);
    expect(warmed).toEqual([standIn, setDraw]);
    expect(gate.idle()).toBe(true);
  });

  it('builds a set\'s shadow programs by a real pass of both maps over its draws alone: its first drawn frame builds none, the warm and the real draw share one build key through the shadow-source wrap', async () => {
    const s = await stage();
    // The maps have drawn before (a caster already in the scene), as in a running game.
    s.add(textured('ground'), -40);
    s.frame();
    s.frame();
    s.frameBuilds.length = 0;
    // A cut-out and a material that moves: two shadow sources, each its own build.
    const warmed = s.add(cutout('bark'), 0);
    const plain = s.add(windy('stone'), 20);
    const builtBefore = s.built.length;
    expect(s.node.warmCasters(s.renderer, s.scene, warmed.drawMeshes)).toBe(2);
    // Its first draw was the warm's: it joined the frame's scene's table then, as a drawn frame's would have.
    expect(warmed.drawMeshes.every((m) => m.geometry.getAttribute(COPY_ROWS_ATTRIBUTE) !== undefined)).toBe(true);
    // Built ahead (a held frame), not as a drawn frame's builds; the map passes drew nothing of it.
    expect(shadowBuildsOf(s.frameBuilds, 'bark')).toBe(0);
    const warmKeys = new Map(s.built.slice(builtBefore).map((b) => [b.object, b.key] as const));
    expect(warmKeys.size).toBe(warmed.drawMeshes.length);
    s.built.length = 0;
    s.frame();
    // The warmed set's first drawn frame builds no shadow program; the set nobody warmed builds its own.
    expect(shadowBuildsOf(s.frameBuilds, 'bark')).toBe(0);
    expect(shadowBuildsOf(s.frameBuilds, 'stone')).toBeGreaterThan(0);
    expect(s.frameBuilds.every((b) => b.material === 'stone')).toBe(true);
    // The real pass's draw of each warmed mesh has the build key its warm draw had.
    const real = s.built.filter((b) => warmKeys.has(b.object));
    expect(real.length).toBeGreaterThanOrEqual(warmed.drawMeshes.length);
    for (const b of real) expect(b.key).toBe(warmKeys.get(b.object));
    void plain;
  });

  it('keeps what a let-go set built while its scenes are loaded: made again from its model read again, its colour program builds nothing; the scene let go releases the pin', async () => {
    const s = await stage();
    let now = 0;
    const reuse = installBuildReuse(s.renderer, 10_000, () => now)!;
    expect(reuse).not.toBeNull();
    // Ground of another look (three shares a colour program between materials of one look).
    s.add(Object.assign(new MeshStandardNodeMaterial({ roughness: 0.3 }), { name: 'ground' }), -40);
    s.frame();
    s.colour();
    const unpin = pinBuilds(isSetDraw);
    const map = new THREE.Texture();
    /** The set's model as its file is read again after a let-go: new materials of the same look. */
    const read = (): THREE.Material => Object.assign(new MeshStandardNodeMaterial({ map }), { name: 'bark' });
    const colourBuilds = (): number => s.frameBuilds.filter((b) => b.pass === 'colour' && b.material === 'bark').length;
    const letGo = (set: GpuCopySetHandle, material: THREE.Material): void => {
      set.dispose();
      // Its model let go with it: its materials go, and with them the draws' render objects.
      material.dispose();
    };
    const first = read();
    const a = s.add(first, 0);
    s.colour();
    s.frame();
    expect(colourBuilds()).toBe(1);
    letGo(a, first);
    expect(reuse.held().pinned).toBeGreaterThan(0);
    // Past the keep time the pin still holds them.
    now = 25_000;
    reuse.sweep();
    const pinned = reuse.held().pinned;
    expect(pinned).toBeGreaterThan(0);
    // Walked back: the set made again from its model read again builds no colour program.
    const second = read();
    const b = s.add(second, 0);
    s.colour();
    s.frame();
    expect(colourBuilds()).toBe(1);
    letGo(b, second);
    // The scene let go: the pin goes, and what it kept goes after the keep time.
    unpin();
    expect(reuse.held().pinned).toBe(0);
    reuse.sweep(now + 9_000);
    expect(reuse.held().builds).toBeGreaterThan(0);
    reuse.sweep(now + 10_001);
    expect(reuse.held().builds).toBe(0);
    // Without a pin, a set let go past the keep time builds its colour program again when it comes back.
    const third = read();
    s.add(third, 0);
    s.colour();
    expect(colourBuilds()).toBe(2);
    reuse.releaseAll();
  });

  it('builds as many shadow programs for 30 sets of 12 plain looks as there are sides and layouts, not sets times materials', async () => {
    const s = await stage();
    const plainBefore = shadowSourceCounts().plain;
    const looks = (i: number): THREE.Material => textured(`look${i % 12}`, i % 12 < 6 ? THREE.FrontSide : THREE.DoubleSide);
    // One set of each side first: what a frame builds for them is all 30 build.
    s.add(looks(0), 0);
    s.add(looks(6), 6);
    s.frame();
    const firstTwo = s.frameBuilds.filter((b) => b.pass === 'shadow').length;
    expect(firstTwo).toBeGreaterThan(0);
    // Two maps (static and dynamic) at most, each one program a side.
    expect(firstTwo).toBeLessThanOrEqual(2 * 2);
    // 28 more sets, each its own material instances of one of the 12 looks (as a model read per prop gives them).
    for (let i = 2; i < 30; i += 1) s.add(looks(i), i * 3);
    s.frame();
    s.frame();
    expect(s.frameBuilds.filter((b) => b.pass === 'shadow').length).toBe(firstTwo);
    // Two plain sources made (one a side pair), at most: the renderer's.
    expect(shadowSourceCounts().plain - plainBefore).toBeLessThanOrEqual(2);
    expect(s.scene.children.length).toBeGreaterThanOrEqual(30);
  });

  it('a set let go and made again with new material instances of its looks hands no shadow draw and builds no shadow program', async () => {
    // The warmer: the casting draws' shadow keys were built, so the set made again hands none.
    const gate = new PrecompileGate(() => false);
    const warmer = new ProgramWarmer({ idle: () => gate.idle(), want: () => gate.want(), wantGroups: (g) => gate.wantGroups(g), wantBackground: (g, done) => gate.wantBackground(g, done), wantShadows: (g, presents, done) => gate.wantShadows(g, presents, done) });
    let shown: ((id: string, sub: THREE.Object3D) => void) | null = null;
    const ids = new Set<string>();
    warmShownModels({ onShown: (fn) => void (shown = fn), node: (id) => (ids.has(id) ? {} : undefined) }, warmer, () => false, () => true);
    const settled: Precompile = { done: Promise.resolve(), lastProgressAt: () => performance.now(), aside: (d) => d(), release: () => undefined };
    const warmedShadows: THREE.Object3D[][] = [];
    const settle = async (set: GpuCopySetHandle): Promise<void> => {
      for (let i = 0; i < 20; i += 1) {
        warmer.frame();
        if (set.group.visible) break;
        gate.holds(() => false, () => settled, (objects) => (warmedShadows.push([...objects]), settled));
        await Promise.resolve();
        await Promise.resolve();
      }
    };
    const scene = new THREE.Scene();
    const make = (id: string): GpuCopySetHandle => {
      const set = buildGpuCopySet(template(textured('crate')), copies(0), COPIES, id, { chunkSize: 8 });
      for (const m of set.drawMeshes) m.castShadow = true;
      scene.add(set.group);
      ids.add(id);
      shown!(id, set.group);
      return set;
    };
    const a = make('a');
    await settle(a);
    expect(a.group.visible).toBe(true);
    expect(warmedShadows.flat()).toHaveLength(1);
    a.dispose();
    ids.delete('a');
    const b = make('b');
    await settle(b);
    expect(b.group.visible).toBe(true);
    expect(warmedShadows.flat()).toHaveLength(1);
    expect(warmer.stats().handed['copies-shadow']).toBe(1);

    // The renderer: the set made again builds no shadow program (the pin keeps the build while its scene is loaded).
    const s = await stage();
    let now = 0;
    const reuse = installBuildReuse(s.renderer, 10_000, () => now)!;
    // Ground of a cut-out look: the plain build is the crate's alone.
    s.add(cutout('ground'), -40);
    s.frame();
    const unpin = pinBuilds(isSetDraw);
    const first = textured('crate');
    const c = s.add(first, 0);
    s.frame();
    expect(shadowBuildsOf(s.frameBuilds, 'crate')).toBeGreaterThan(0);
    const builtFirst = shadowBuildsOf(s.frameBuilds, 'crate');
    c.dispose();
    first.dispose();
    now = 25_000;
    reuse.sweep();
    s.add(textured('crate'), 0);
    s.frame();
    expect(shadowBuildsOf(s.frameBuilds, 'crate')).toBe(builtFirst);
    unpin();
    reuse.releaseAll();
  });

  it('gives cut-outs one shadow source, key and build whatever their textures and thresholds; a map read another way its own', async () => {
    const a = cutout('leafA');
    const b = cutout('leafB');
    b.alphaTest = 0.25;
    const clamped = new THREE.Texture();
    clamped.magFilter = THREE.NearestFilter;
    const c = cutout('leafC', clamped);
    expect([a, b, c].map((m) => shadowSourceKind(m))).toEqual(['cutout', 'cutout', 'cutout']);
    const s = await stage();
    expect(shadowSourceOf(a, s.renderer)).toBe(shadowSourceOf(b, s.renderer));
    expect(shadowSourceOf(c, s.renderer)).not.toBe(shadowSourceOf(a, s.renderer));
    const meshOf = (m: THREE.Material): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), m);
    expect(shadowKeyOf(meshOf(a))).toBe(shadowKeyOf(meshOf(b)));
    expect(shadowKeyOf(meshOf(c))).not.toBe(shadowKeyOf(meshOf(a)));
    s.add(a, 0);
    s.frame();
    const one = s.frameBuilds.filter((x) => x.pass === 'shadow').length;
    expect(one).toBeGreaterThan(0);
    s.add(b, 20);
    s.frame();
    expect(shadowBuildsOf(s.frameBuilds, 'leafB')).toBe(0);
    s.add(c, 40);
    s.frame();
    expect(shadowBuildsOf(s.frameBuilds, 'leafC')).toBe(one);
  });

  it('gives materials moved by nodes of their own a shadow source each, and those sharing their nodes one key and build', async () => {
    const made = shadowSourceCounts().nodes;
    const w1 = windy('reeds');
    const w2 = windy('reeds');
    const s = await stage();
    expect(shadowSourceKind(w1)).toBe('nodes');
    expect(shadowSourceOf(w1, s.renderer)).not.toBe(shadowSourceOf(w2, s.renderer));
    const meshOf = (m: THREE.Material): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), m);
    expect(shadowKeyOf(meshOf(w1))).not.toBe(shadowKeyOf(meshOf(w2)));
    s.add(w1, 0);
    s.frame();
    const one = shadowBuildsOf(s.frameBuilds, 'reeds');
    expect(one).toBeGreaterThan(0);
    s.add(w2, 20);
    s.frame();
    expect(shadowBuildsOf(s.frameBuilds, 'reeds')).toBe(2 * one);
    expect(shadowSourceCounts().nodes - made).toBe(2);
    const w3 = windy('rushes');
    w3.positionNode = w1.positionNode;
    expect(shadowKeyOf(meshOf(w3))).toBe(shadowKeyOf(meshOf(w1)));
    s.add(w3, 40);
    s.frame();
    expect(shadowBuildsOf(s.frameBuilds, 'rushes')).toBe(0);
  });

  it('shows each set of a burst once its own groups are built: one sharing a key an earlier set builds shows with it, before the burst\'s later key is built', async () => {
    const gate = new PrecompileGate(() => false);
    const warmer = new ProgramWarmer({ idle: () => gate.idle(), want: () => gate.want(), wantGroups: (g) => gate.wantGroups(g), wantBackground: (g, done) => gate.wantBackground(g, done), wantShadows: (g, presents, done) => gate.wantShadows(g, presents, done) });
    let shown: ((id: string, sub: THREE.Object3D) => void) | null = null;
    const ids = new Set<string>();
    warmShownModels({ onShown: (fn) => void (shown = fn), node: (id) => (ids.has(id) ? {} : undefined) }, warmer, () => false, () => true);
    const settled: Precompile = { done: Promise.resolve(), lastProgressAt: () => performance.now(), aside: (d) => d(), release: () => undefined };
    const scene = new THREE.Scene();
    const make = (id: string, material: THREE.Material): GpuCopySetHandle => {
      const set = buildGpuCopySet(template(material), copies(0), COPIES, id, { chunkSize: 8 });
      for (const m of set.drawMeshes) m.castShadow = true;
      scene.add(set.group);
      ids.add(id);
      shown!(id, set.group);
      return set;
    };
    const t1 = new THREE.Texture();
    // The first frame's precompile, then nothing wanted.
    gate.holds(() => false, () => settled, () => settled);
    await Promise.resolve();
    await Promise.resolve();
    const a = make('a', cutout('fernA', t1));
    const b = make('b', windy('fernB'));
    const c = make('c', cutout('fernA', t1));
    const seen: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      warmer.frame();
      seen.push([a, b, c].map((x) => (x.group.visible ? '1' : '0')).join(''));
      if (b.group.visible) break;
      gate.holds(() => false, () => settled, () => settled);
      await Promise.resolve();
      await Promise.resolve();
    }
    // Two shadow keys for three sets: the third waits for the first's group, not one of its own.
    expect(warmer.stats().handed['copies-shadow']).toBe(2);
    // The first and third show together, a frame before the second (its key is built after theirs).
    const ac = seen.indexOf('101');
    expect(ac).toBeGreaterThan(0);
    expect(seen.slice(0, ac).every((x) => x === '000')).toBe(true);
    expect(seen.at(-1)).toBe('111');
    expect(seen.length - 1).toBeGreaterThan(ac);
    expect(warmer.stats().setsShown.count).toBe(3);
  });
});
