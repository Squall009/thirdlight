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
import { programKeyOf, ProgramWarmer, warmShownModels } from './program-warmer';
import { StaticShadowRevision } from './shadow-casters';
import type { ModelInstance } from './visual';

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

/** A textured material (three keys a shadow pass's program by each textured material, not by its kind). */
function textured(name: string): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ map: new THREE.Texture() });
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
  (node as unknown as { dynamicNode: { ensureTarget(b: unknown): void } }).dynamicNode.ensureTarget(builder);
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
  it('hands its colour draws and its casting draws to the warmer, one a program key, built in held frames before it shows; a second set of the model hands none', async () => {
    const gate = new PrecompileGate(() => false);
    const warmer = new ProgramWarmer({ idle: () => gate.idle(), want: () => gate.want(), wantGroups: (g) => gate.wantGroups(g), wantBackground: (g) => gate.wantBackground(g), wantShadows: (g) => gate.wantShadows(g) });
    let shown: ((id: string, sub: THREE.Object3D) => void) | null = null;
    const ids = new Set<string>();
    warmShownModels({ onShown: (fn) => void (shown = fn), node: (id) => (ids.has(id) ? {} : undefined) }, warmer, () => false, () => true);
    const scene = new THREE.Scene();
    const model = template(textured('bark'));
    model.glbRoot.add(new THREE.Mesh(new THREE.BoxGeometry(), textured('leaf')));
    const make = (id: string, x: number): GpuCopySetHandle => {
      const set = buildGpuCopySet(model, copies(x), COPIES, id, { chunkSize: 8 });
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
      const frames: { held: boolean; shown: boolean }[] = [];
      for (let i = 0; i < 20; i += 1) {
        warmer.frame();
        const held = gate.holds(() => false, (objects) => (objects !== undefined && compiled.push([...objects]), settled), (objects) => (warmedShadows.push([...objects]), settled));
        frames.push({ held, shown: set.group.visible });
        await Promise.resolve();
        await Promise.resolve();
        if (gate.idle() && warmer.stats().waiting === 0) break;
      }
      return frames;
    };
    const first = make('a', 0);
    const frames = await run(first);
    // Two materials (each a program key): two colour draws compiled, two casting draws' shadow programs built.
    const keys = (objs: THREE.Object3D[][]) => new Set(objs.flat().map((o) => programKeyOf(o as THREE.Mesh)));
    expect(keys(compiled).size).toBe(2);
    expect(compiled.flat()).toHaveLength(2);
    expect(warmedShadows.flat()).toHaveLength(2);
    expect(keys(warmedShadows)).toEqual(keys(compiled));
    // One shadow group a held frame (no frame presents between two), and the set hidden until both kinds are built.
    expect(warmedShadows.every((g) => g.length === 1)).toBe(true);
    expect(frames.filter((f) => f.shown && f.held)).toHaveLength(0);
    const firstShown = frames.findIndex((f) => f.shown);
    expect(firstShown).toBeGreaterThan(0);
    expect(frames.slice(0, firstShown).every((f) => !f.shown)).toBe(true);
    expect(warmer.stats().handed).toMatchObject({ copies: 2, 'copies-shadow': 2 });
    // A second set of the model: its programs are built, it hands nothing and shows at once.
    const before = { compiled: compiled.length, shadows: warmedShadows.length };
    const second = make('b', 40);
    await run(second);
    expect(compiled.length).toBe(before.compiled);
    expect(warmedShadows.length).toBe(before.shadows);
    expect(second.group.visible).toBe(true);
    expect(warmer.stats().handed['copies-shadow']).toBe(2);
  });

  it('builds a set\'s shadow programs by a real pass of both maps over its draws alone: its first drawn frame builds none, the warm and the real draw share one build key', async () => {
    const s = await stage();
    // The maps have drawn before (a caster already in the scene), as in a running game.
    s.add(textured('ground'), -40);
    s.frame();
    s.frame();
    s.frameBuilds.length = 0;
    const warmed = s.add(textured('bark'), 0);
    const plain = s.add(textured('stone'), 20);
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
});
