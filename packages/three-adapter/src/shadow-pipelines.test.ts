/**
 * Shadow programs met while frames are drawn: the driver makes their pipelines on its own threads, the pass leaves
 * their casters out until they are there, and a picture that is kept (the sun's static map, a lamp's tile) is drawn
 * again once they are. The real cached sun node and the real lamp atlas draw through three r187's own renderer parts
 * (render objects, node manager, WGSL builder, the pipeline cache and its `isReady`), built in Node; stood in are the
 * device, which makes a pipeline at once or, asked for one in the background, when the test says so, and three's render
 * walk (visible meshes in the camera's layers and view, through the pass's render-object function). Counts, never time.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial, RenderTarget, WebGPUCoordinateSystem, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { CachedShadowNode } from './cached-shadow';
import type { ClusterLights } from './cluster-build';
import type { ClusterGpu } from './cluster-gpu';
import { drawWithAsyncPipelines, installBuildMarks, listenFrameBuilds, type FrameBuild } from './node-builds';
import { AdapterShadowAtlas, type AtlasLight, type AtlasRenderer } from './shadow-atlas-draw';
import { STATIC_CASTER_KEY, StaticShadowRevision } from './shadow-casters';
import { shadowInside } from './shadow-renderer-fixture';

interface Drawn {
  readonly object: THREE.Object3D;
  readonly target: THREE.RenderTarget | null;
  /** The tile it was drawn in (the target's viewport). */
  readonly tile: string;
}

/** A renderer over a device stood in for: what it draws into which target, and the pipelines made at once or asked for. */
async function deviceRenderer() {
  const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
  const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  const backend = (renderer as unknown as { backend: Record<string, unknown> & { get(o: object): { pipeline?: object; error?: boolean } } }).backend;
  const atOnce: string[] = [];
  const asked: { readonly name: string; make(): void; refuse(): void }[] = [];
  /** A pipeline is made for the formats of the target it draws into, and for its material's sides. */
  const formats = (): string => {
    const t = renderer.getRenderTarget();
    return t === null ? 'canvas' : [...t.textures.map((c) => `${c.format}:${c.type}`), t.depthTexture?.type].join(':');
  };
  Object.assign(backend, {
    init: async () => undefined,
    renderer,
    createProgram: () => undefined,
    needsRenderUpdate: () => false,
    getRenderCacheKey: (ro: { material: THREE.Material }) => `${formats()}|${ro.material.side}`,
    createRenderPipeline(ro: { pipeline: object; material: THREE.Material; object: THREE.Object3D }, promises: Promise<void>[] | null) {
      const data = backend.get(ro.pipeline);
      const name = `${ro.object.name}>${formats()}`;
      if (promises === null) {
        atOnce.push(name);
        data.pipeline = {};
        return;
      }
      // What a place of the kept map is emptied with is asked for with the first map, and never again.
      if (ro.object.name === 'static shadow wipe') {
        data.pipeline = {};
        return;
      }
      promises.push(
        new Promise<void>((resolve) => {
          asked.push({
            name,
            make: () => ((data.pipeline = {}), resolve()),
            refuse: () => ((data.error = true), resolve()),
          });
        }),
      );
    },
  });
  (renderer as unknown as { hasFeature: () => boolean }).hasFeature = () => false;
  await renderer.init();
  const r = renderer as unknown as {
    _objects: { get(...a: unknown[]): object };
    _nodes: { getForRender(ro: unknown): unknown };
    _pipelines: { updateForRender(ro: unknown): void; isReady(ro: unknown): boolean };
    _renderContexts: { get(t: unknown, mrt: unknown, depth: number, camera: unknown): unknown };
    _currentRenderContext: unknown;
    _handleObjectFunction: (...a: unknown[]) => void;
    render(s: THREE.Scene, c: THREE.Camera): void;
    shadowMap: { enabled: boolean };
  };
  r.shadowMap.enabled = true;
  const drawn: Drawn[] = [];
  const frustum = new THREE.Frustum();
  const pv = new THREE.Matrix4();
  r.render = (scene, camera) => {
    const target = renderer.getRenderTarget();
    r._currentRenderContext = r._renderContexts.get(target, renderer.getMRT(), 0, camera);
    r._handleObjectFunction = (object, material, s, c, lightsNode, _group, clippingContext, passId) => {
      const ro = r._objects.get(object, material, s, c, lightsNode, r._currentRenderContext, clippingContext, passId);
      r._nodes.getForRender(ro);
      r._pipelines.updateForRender(ro);
      if (r._pipelines.isReady(ro)) drawn.push({ object: object as THREE.Object3D, target, tile: target === null ? '' : target.viewport.toArray().join() });
    };
    const fn = renderer.getRenderObjectFunction() ?? ((...a: unknown[]) => (renderer.renderObject as (...b: unknown[]) => void)(...a));
    const lightsNode = renderer.lighting.getNode(scene);
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
    scene.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh !== true || !camera.layers.test(o.layers) || (o.frustumCulled && !frustum.intersectsObject(o))) return;
      (fn as (...a: unknown[]) => void)(o, scene, camera, mesh.geometry, mesh.material, null, lightsNode, null, null);
    });
  };
  expect(installBuildMarks(renderer)).toBe(true);
  const frameBuilds: FrameBuild[] = [];
  listenFrameBuilds(renderer, (b) => frameBuilds.push(b));
  return { renderer, drawn, atOnce, asked, frameBuilds };
}

/** A casting box of its own look: `cut` a cut-out one (its shadow program is another than a plain caster's). */
function caster(name: string, x: number, cut = false, y = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new MeshStandardNodeMaterial(cut ? { map: new THREE.Texture(), alphaTest: 0.5 } : {}));
  m.name = name;
  m.castShadow = true;
  m.userData[STATIC_CASTER_KEY] = true;
  m.position.set(x, y, 0);
  m.updateMatrixWorld(true);
  return m;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

/** A scene under a sun drawn through its cached maps; the first frame, before anything was shown, makes what it lacks at once. */
async function sunlit() {
  const live = await deviceRenderer();
  const scene = new THREE.Scene();
  const revision = new StaticShadowRevision(() => 0);
  const node = new CachedShadowNode(new THREE.DirectionalLight(), revision, { mapSize: 256, halfExtent: 30, near: 0.5, far: 200, distance: 100, bias: 0, normalBias: 0, turnDegrees: 0.25 });
  const builder = { renderer: live.renderer, camera: { coordinateSystem: WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new RenderTarget(w, h, { depthTexture: new THREE.DepthTexture(w, h) }) };
  node.setup(builder);
  shadowInside<{ dynamicNode: { ensureTarget(b: unknown): void } }>(node).dynamicNode.ensureTarget(builder);
  const maps = shadowInside<Record<'staticNode' | 'dynamicNode', { shadowMap: THREE.RenderTarget }>>(node);
  // The casters stand in view: the sun's map of each frame takes only what shades what the view sees.
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 20;
  camera.updateMatrixWorld(true);
  const centre = new THREE.Vector3();
  const along = new THREE.Vector3(-0.4, -0.8, -0.45).normalize();
  let frameId = 0;
  const pending: Promise<void>[] = [];
  const maps3 = (): void => {
    live.drawn.length = 0;
    live.frameBuilds.length = 0;
    node.roll();
    node.follow(centre, centre, along);
    node.updateBefore({ renderer: live.renderer, scene, camera, frameId: (frameId += 1) });
  };
  const names = (map: 'staticNode' | 'dynamicNode'): string[] => live.drawn.filter((d) => d.target === maps[map].shadowMap && d.object.name !== '' && d.object.name !== 'static shadow underlay').map((d) => d.object.name);
  return {
    ...live,
    scene,
    node,
    pending,
    add(m: THREE.Mesh): void {
      scene.add(m);
      revision.bump();
    },
    /** The first frame's maps. */
    first: maps3,
    /** A later frame's: the casters drawn into each map, and how often the static one has been drawn. */
    frame(): { readonly kept: string[]; readonly each: string[]; readonly redraws: number } {
      drawWithAsyncPipelines(live.renderer, scene, camera, pending, maps3, { shadows: true });
      return { kept: names('staticNode'), each: names('dynamicNode'), redraws: node.diagnostics().staticTotal };
    },
  };
}

/** Two lamps with tiles in the atlas: a spot over x = 0 and a point light at x = 20, both 6 m up. */
async function lamplit() {
  const live = await deviceRenderer();
  const scene = new THREE.Scene();
  let revision = 0;
  const atlas = new AdapterShadowAtlas({ movers: () => ({ changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] }), staticRevision: () => revision }, 2048);
  const view = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
  view.position.set(8, 6, 20);
  view.updateMatrixWorld(true);
  const spot = new THREE.SpotLight(0xffffff, 1, 12, 0.6);
  spot.position.set(0, 6, 0);
  spot.target.position.set(0, 0, 0);
  spot.updateMatrixWorld(true);
  spot.target.updateMatrixWorld(true);
  const light = (slot: number, kind: 'spot' | 'point', at: THREE.Vector3): AtlasLight => ({ slot, key: { slot }, kind, spot: kind === 'spot' ? spot : null, position: at, turn: null, reach: 12, range: 12, seen: true, casterMask: LIGHT_LAYERS_ALL, shadowed: true, cookie: false, twoSided: false });
  const lights = [light(0, 'spot', spot.position), light(1, 'point', new THREE.Vector3(20, 6, 0))];
  const input = { shadow: [] } as unknown as ClusterLights;
  const pending: Promise<void>[] = [];
  const tiles = (): void => {
    live.drawn.length = 0;
    live.frameBuilds.length = 0;
    atlas.prepare(live.renderer as unknown as AtlasRenderer, { setAtlas: () => undefined } as unknown as ClusterGpu, [view], lights, input);
    atlas.draw(live.renderer as unknown as AtlasRenderer, scene, view);
  };
  return {
    ...live,
    scene,
    atlas,
    add(m: THREE.Mesh): void {
      scene.add(m);
      revision += 1;
    },
    first: tiles,
    /** A later frame's tiles: how many were drawn, and the casters in them. */
    frame(): { readonly tiles: number; readonly casters: string[] } {
      drawWithAsyncPipelines(live.renderer, scene, view, pending, tiles, { shadows: true });
      return { tiles: new Set(live.drawn.map((d) => d.tile)).size, casters: live.drawn.map((d) => d.object.name).filter((n) => n !== 'shadow atlas wipe') };
    },
  };
}

describe('a caster whose shadow pipeline is not there yet', () => {
  it('is left out of the sun\'s kept map with no pipeline made at once, and the map is drawn again with it, once, when it is there', async () => {
    const s = await sunlit();
    s.add(caster('wall', 0));
    s.first();
    expect(s.atOnce.length).toBeGreaterThan(0);
    s.atOnce.length = 0;
    const before = s.node.diagnostics().staticTotal;
    s.add(caster('fence', 4, true));
    // The change draws the map with what can be drawn; the rest is asked of the driver, once.
    expect(s.frame()).toEqual({ kept: ['wall'], each: [], redraws: before + 1 });
    expect(s.asked).toHaveLength(1);
    // It is not drawn again and again while the driver works.
    for (let i = 0; i < 5; i += 1) expect(s.frame()).toEqual({ kept: [], each: [], redraws: before + 1 });
    s.asked[0]!.make();
    await settle();
    expect(s.frame()).toEqual({ kept: ['wall', 'fence'], each: [], redraws: before + 2 });
    for (let i = 0; i < 5; i += 1) expect(s.frame().redraws).toBe(before + 2);
    expect(s.asked).toHaveLength(1);
    expect(s.atOnce).toEqual([]);
  });

  it('is waited for no longer when the device refuses its pipeline', async () => {
    const s = await sunlit();
    s.add(caster('wall', 0));
    s.first();
    s.add(caster('fence', 4, true));
    const { redraws } = s.frame();
    s.asked[0]!.refuse();
    await settle();
    for (let i = 0; i < 5; i += 1) expect(s.frame().redraws).toBeLessThanOrEqual(redraws + 1);
  });

  it('that moves appears in the sun\'s own map of each frame as soon as it can be drawn, and the kept map is not touched', async () => {
    const s = await sunlit();
    s.add(caster('wall', 0));
    s.first();
    const before = s.node.diagnostics().staticTotal;
    s.atOnce.length = 0;
    const walker = caster('walker', -4, true);
    delete walker.userData[STATIC_CASTER_KEY];
    s.scene.add(walker);
    expect(s.frame()).toEqual({ kept: [], each: [], redraws: before });
    s.asked[0]!.make();
    await settle();
    expect(s.frame()).toEqual({ kept: [], each: ['walker'], redraws: before });
    expect(s.atOnce).toEqual([]);
  });

  it('is left out of the lamps\' tiles, and only the tiles that lack it are drawn again when it is there', async () => {
    const s = await lamplit();
    s.add(caster('post', 0));
    s.add(caster('crate', 20));
    s.first();
    /** Frames until the lamps have nothing left to draw (their redraws share a frame's budget): the tiles drawn, and the casters in them. */
    const quiet = (): { tiles: number; casters: string[] } => {
      const all = { tiles: 0, casters: new Set<string>() };
      for (let i = 0; i < 12; i += 1) {
        const f = s.frame();
        all.tiles += f.tiles;
        for (const c of f.casters) all.casters.add(c);
      }
      expect(s.frame().tiles).toBe(0);
      return { tiles: all.tiles, casters: [...all.casters].sort() };
    };
    quiet();
    s.atOnce.length = 0;
    s.add(caster('fern', 20, true, 1.2));
    // A change reported as anywhere draws every tile (the spot's one, the point light's six); the new caster is in none.
    expect(quiet()).toEqual({ tiles: 7, casters: ['crate', 'post'] });
    expect(s.asked).toHaveLength(1);
    s.asked[0]!.make();
    await settle();
    // Under the point light alone, in the one face it stands in.
    expect(quiet()).toEqual({ tiles: 1, casters: ['crate', 'fern'] });
    expect(s.atOnce).toEqual([]);
  });
});

describe('shadow programs built ahead of a held set\'s first frame', () => {
  it('for the sun\'s two maps and the lamps: made in the background, there once their promises settle, and none is built when the set shows', async () => {
    const s = await sunlit();
    s.add(caster('wall', 0));
    s.first();
    s.atOnce.length = 0;
    const held = caster('fence', 4, true);
    held.visible = false;
    s.scene.add(held);
    const pipelines: Promise<void>[] = [];
    expect(s.node.warmCasters(s.renderer, s.scene, [held], pipelines)).toBe(2);
    expect(held.visible).toBe(false);
    expect(s.atOnce).toEqual([]);
    // Both maps' passes draw into the same formats: one pipeline.
    expect(pipelines).toHaveLength(1);
    s.asked[0]!.make();
    await Promise.all(pipelines);
    held.visible = true;
    s.add(held);
    expect(s.frame().kept).toEqual(['wall', 'fence']);
    expect(s.frameBuilds).toEqual([]);
    expect([s.asked.length, s.atOnce.length]).toEqual([1, 0]);

    const l = await lamplit();
    const fern = caster('fern', 0, true);
    fern.visible = false;
    l.scene.add(fern);
    // No lamp has a tile yet: there is nothing to match.
    expect(l.atlas.warmCasters(l.renderer as unknown as AtlasRenderer, l.scene, [fern], [])).toBe(0);
    l.first();
    for (let i = 0; i < 8; i += 1) l.frame();
    l.atOnce.length = 0;
    const lampPipelines: Promise<void>[] = [];
    expect(l.atlas.warmCasters(l.renderer as unknown as AtlasRenderer, l.scene, [fern], lampPipelines)).toBe(1);
    expect(lampPipelines).toHaveLength(1);
    l.asked[0]!.make();
    await Promise.all(lampPipelines);
    fern.visible = true;
    l.add(fern);
    expect(l.frame().casters).toEqual(['fern']);
    expect(l.frameBuilds).toEqual([]);
    expect([l.asked.length, l.atOnce.length]).toEqual([1, 0]);
  });

  it('casters that cast alike share one program: in the sun\'s two maps, and under the lamps', async () => {
    const s = await sunlit();
    const mover = caster('walker', -4);
    delete mover.userData[STATIC_CASTER_KEY];
    s.scene.add(mover);
    s.add(caster('wall', 0));
    s.first();
    expect(s.drawn.map((d) => d.object.name)).toEqual(expect.arrayContaining(['wall', 'walker']));
    expect(s.frameBuilds.filter((b) => b.pass === 'shadow')).toHaveLength(1);

    const l = await lamplit();
    for (let i = 0; i < 6; i += 1) l.add(caster(`post${i}`, i % 2 === 0 ? 0 : 20));
    l.first();
    expect(l.frameBuilds.filter((b) => b.pass === 'shadow')).toHaveLength(1);
  });

  it('readyForWarm warms the atlas wipe and caster before the first lamp tile while keeping needsWipe for the real draw', async () => {
    const l = await lamplit();
    const fern = caster('fern', 0, true);
    fern.visible = false;
    l.scene.add(fern);
    expect(l.atlas.warmCasters(l.renderer as unknown as AtlasRenderer, l.scene, [fern], [])).toBe(0);
    l.atlas.readyForWarm(l.renderer as unknown as AtlasRenderer);
    const warmPipelines: Promise<void>[] = [];
    expect(l.atlas.warmCasters(l.renderer as unknown as AtlasRenderer, l.scene, [fern], warmPipelines)).toBe(1);
    expect(l.asked.map((a) => a.name.split('>')[0])).toEqual(['shadow atlas wipe', 'fern']);
    for (const a of l.asked) a.make();
    await Promise.all(warmPipelines);
    // First real draw must still wipe the full-resolution atlas, and build no new shadow program for fern.
    fern.visible = true;
    l.add(fern);
    l.first();
    expect(l.drawn.some((d) => d.object.name === 'shadow atlas wipe')).toBe(true);
    expect(l.frameBuilds).toEqual([]);
  });

  it('paces live shadow node builds via _renderObjectDirect so one builds per frame and deferred casters redraw once warmed', async () => {
    const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
    const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
    const backend = (renderer as unknown as { backend: Record<string, unknown> & { get(o: object): { pipeline?: object; error?: boolean } } }).backend;
    Object.assign(backend, {
      init: async () => undefined,
      renderer,
      createProgram: () => undefined,
      needsRenderUpdate: () => false,
      draw: () => undefined,
      getRenderCacheKey: (ro: { material: THREE.Material }) => `shadow|${ro.material.side}`,
      createRenderPipeline(ro: { pipeline: object }) {
        backend.get(ro.pipeline).pipeline = {};
      },
    });
    (renderer as unknown as { hasFeature: () => boolean }).hasFeature = () => false;
    await renderer.init();
    const r = renderer as unknown as {
      _objects: { get(...a: unknown[]): object };
      _nodes: { getForRender(ro: unknown): unknown; needsRefresh(): number };
      _geometries: { updateForRender(): void };
      _bindings: { updateForRender(): void; updateSharedForRender(): void };
      _pipelines: { updateForRender(ro: unknown): void; isReady(ro: unknown): boolean };
      _renderContexts: { get(t: unknown, mrt: unknown, depth: number, camera: unknown): unknown };
      _currentRenderContext: unknown;
      _renderObjectDirect(object: THREE.Object3D, material: THREE.Material, scene: THREE.Scene, camera: THREE.Camera, lightsNode: unknown, group: unknown, clippingContext: unknown, passId: unknown): void;
      shadowMap: { enabled: boolean };
    };
    r._nodes.needsRefresh = () => 0;
    r._geometries.updateForRender = () => undefined;
    r._bindings.updateForRender = () => undefined;
    r._bindings.updateSharedForRender = () => undefined;
    r._pipelines.updateForRender = (ro: unknown) => {
      r._nodes.getForRender(ro);
    };
    r._pipelines.isReady = () => true;
    r.shadowMap.enabled = true;
    expect(installBuildMarks(renderer)).toBe(true);
    const frameBuilds: FrameBuild[] = [];
    listenFrameBuilds(renderer, (b) => frameBuilds.push(b));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 100);
    const target = new RenderTarget(64, 64, { depthTexture: new THREE.DepthTexture(64, 64) });
    renderer.setRenderTarget(target);
    const shadowMat = new THREE.MeshBasicMaterial() as THREE.MeshBasicMaterial & { isShadowPassMaterial?: boolean };
    shadowMat.isShadowPassMaterial = true;
    const objects = ['a', 'b', 'c', 'd'].map((name, i) => {
      const m = caster(name, i * 2, true);
      m.geometry = new THREE.BoxGeometry(1, 1, 1);
      // Distinct vertex attribute layouts so each needs its own shadow program.
      m.geometry.setAttribute(`extra_${name}`, new THREE.BufferAttribute(new Float32Array(24), 1));
      return m;
    });
    const deferred: { object: THREE.Object3D; done: () => void }[] = [];
    const { LeftOutDraws, notingLeftOut } = await import('./left-out-draws');
    const leftOut = new LeftOutDraws();
    const pass = (list: THREE.Object3D[]): void => {
      r._currentRenderContext = r._renderContexts.get(target, null, 0, camera);
      const lightsNode = renderer.lighting.getNode(scene);
      for (const o of list) {
        r._renderObjectDirect(o, shadowMat, scene, camera, lightsNode, null, null, null);
      }
    };
    const pending: Promise<void>[] = [];
    // Frame 1: first caster builds synchronously, remaining 3 are deferred and noted in leftOut.
    frameBuilds.length = 0;
    leftOut.clear();
    drawWithAsyncPipelines(
      renderer,
      scene,
      camera,
      pending,
      () => notingLeftOut(renderer, leftOut, () => pass(objects)),
      { shadows: true, deferShadow: (object, done) => void deferred.push({ object, done }) },
    );
    expect(frameBuilds).toHaveLength(1);
    expect(deferred).toHaveLength(3);
    expect(leftOut.any()).toBe(true);
    expect(leftOut.ready()).toBe(false);
    // Warm deferred objects ahead and complete their callbacks.
    const { buildingAhead } = await import('./node-builds');
    while (deferred.length > 0) {
      const item = deferred.shift()!;
      buildingAhead(() => pass([item.object]), pending);
      item.done();
    }
    expect(leftOut.ready()).toBe(true);
    // Frame 2: redraw has zero synchronous builds and waits for nothing.
    frameBuilds.length = 0;
    leftOut.clear();
    drawWithAsyncPipelines(
      renderer,
      scene,
      camera,
      pending,
      () => notingLeftOut(renderer, leftOut, () => pass(objects)),
      { shadows: true, deferShadow: (object, done) => void deferred.push({ object, done }) },
    );
    expect(frameBuilds).toEqual([]);
    expect(deferred).toEqual([]);
    expect(leftOut.any()).toBe(false);
  });
});
