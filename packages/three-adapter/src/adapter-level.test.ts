/**
 * The level's parts wired as the page has them, the lamps' shadow atlas drawn after them each frame by a renderer that
 * records its renders (no GPU): what is kept from the frames while its programs are built casts a lamp's shadow once it
 * is shown, though the lamp's views were drawn without it and nothing moved since.
 */
import * as THREE from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { createAdapterLevel } from './adapter-level';
import { ClusterLights } from './cluster-build';
import type { Precompile } from './environment-nodes';
import { PrecompileGate } from './precompile-gate';
import { hiddenWarmDraw, meshWarmDraw } from './program-warmer';
import { RenderGraph } from './render-graph';
import { AdapterShadowAtlas, type AtlasLight } from './shadow-atlas-draw';
import { reportsOwnCasts, STATIC_CASTER_KEY } from './shadow-casters';
import { recordingRenderer } from './shadow-renderer-fixture';
import { ViewCuller } from './view-cull';

/** A page with one shadowed lamp 3 m over the origin, a frame at a time in the adapter's order. */
function page() {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  const gate = new PrecompileGate(() => false);
  const asked = { frames: 0 };
  const level = createAdapterLevel({
    opts: { runtime: {}, clippedDecals: false, onChange: () => void (asked.frames += 1) } as never,
    scene, resources: {} as never, canvas: null, graph, materialLibrary: null,
    effectiveMaterials: () => undefined, components: () => undefined, realization: () => null, lightmaps: () => null,
    staticShadows: null, batcher: null, viewCull: new ViewCuller(), renderer: () => null,
    qualityLevel: () => null, machine: () => null, lights: {} as never, precompile: () => gate,
    startModelsIn: () => true, interactors: () => [], interactorWrites: () => new Map(), view: () => null,
  });
  const { renderer, renders } = recordingRenderer();
  const atlas = new AdapterShadowAtlas({ movers: (lamps) => level.movers.movers(lamps), staticRevision: () => 0 }, 2048);
  const input = new ClusterLights();
  const position = new THREE.Vector3(0, 3, 0);
  const lamp: AtlasLight = {
    slot: input.add({ kind: 'point', position: position.toArray(), color: [1, 1, 1], reach: 10 }),
    key: {}, kind: 'point', spot: null, position, turn: null, reach: 10, range: 10, seen: true, casterMask: LIGHT_LAYERS_ALL, shadowed: true, cookie: false, twoSided: false,
  };
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
  camera.position.set(0, 2, 15);
  camera.updateMatrixWorld(true);
  const building: (() => void)[] = [];
  const compile = (): Precompile => ({ done: new Promise<void>((r) => void building.push(r)), lastProgressAt: () => performance.now(), aside: (draw) => draw(), release: () => undefined });
  /** One frame: what each of the lamp's views drawn in it holds, by name. */
  const frame = async (): Promise<string[][]> => {
    renders.length = 0;
    level.movers.update();
    level.warmer.frame();
    gate.holds(() => false, compile);
    atlas.prepare(renderer as never, { setAtlas: () => undefined } as never, [camera], [lamp], input);
    atlas.draw(renderer as never, scene, camera);
    await Promise.resolve();
    await Promise.resolve();
    return renders.filter((r) => r.scene === scene).map((r) => r.drawn.filter((o) => o.parent === scene).map((o) => o.name));
  };
  return {
    scene, level, asked,
    /** Frames until no view is drawn any more, the programs asked for built between them or not: the views drawn, and all they hold. */
    async settled(builds: boolean): Promise<{ views: number; holding: string[] }> {
      const views: string[][] = [];
      for (let still = 0; still < 40; ) {
        const drawn = await frame();
        still = drawn.length === 0 ? still + 1 : 0;
        views.push(...drawn);
        if (!builds) continue;
        for (const done of building.splice(0)) done();
        for (let i = 0; i < 4; i += 1) await Promise.resolve();
      }
      return { views: views.length, holding: [...new Set(views.flat())].sort() };
    },
  };
}

function box(name: string, x: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial({ name }));
  m.name = name;
  m.position.x = x;
  m.castShadow = true;
  m.updateMatrixWorld(true);
  return m;
}

beforeEach(() => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 1));
});
afterEach(() => vi.restoreAllMocks());

describe('a lamp\'s shadow of what comes to be seen, and of what is moved', () => {
  const wall = (): THREE.Mesh => {
    const m = box('wall', 2);
    m.userData[STATIC_CASTER_KEY] = true;
    return m;
  };
  /** Copies drawn at once, far from where the mesh that draws them stands: they say where. */
  const posts = (): THREE.Mesh => {
    const m = box('posts', 500);
    m.frustumCulled = false;
    reportsOwnCasts(m, (out) => out.set(new THREE.Vector3(2, 0, 0), 1));
    return m;
  };
  const batch = (): THREE.Mesh => {
    const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial(), 1);
    m.setMatrixAt(0, new THREE.Matrix4().makeTranslation(2, 0, 0));
    m.name = 'batch';
    m.castShadow = true;
    m.frustumCulled = false;
    return m;
  };
  for (const [what, make, views] of [
    ['an object', () => box('crate', 2), 2],
    ['a static object', wall, 2],
    ['copies that say where they are', posts, 2],
    ['a batch nobody knows the place of', batch, 6],
  ] as const) {
    it(`casts a lamp's shadow once it is shown, though the lamp's views were drawn without it: ${what}`, async () => {
      const p = page();
      const held = make();
      p.scene.add(box('ground', 0), held);
      p.level.warmer.add(hiddenWarmDraw([held], [held]));
      expect((await p.settled(false)).holding).toEqual(['ground']);
      const before = p.asked.frames;
      // Only the views it is in are drawn again, each once.
      expect(await p.settled(true)).toEqual({ views, holding: ['ground', held.name].sort() });
      // They are drawn a frame after it is shown: a host that draws on demand is asked for that one.
      expect(p.asked.frames).toBeGreaterThan(before);
      expect(p.level.warmer.stats()).toMatchObject({ waiting: 0, warmed: 1 });
    });
  }

  it('leaves no shadow behind of an object that is somewhere else from one frame to the next', async () => {
    const p = page();
    const crate = box('crate', 2);
    p.scene.add(crate);
    p.level.movers.listed(crate);
    expect((await p.settled(false)).views).toBe(6);
    crate.position.x = -2;
    crate.updateMatrixWorld(true);
    p.level.movers.moved(crate);
    // The view it was in alone, the one it is in alone, and the one below that held it before and after.
    expect(await p.settled(false)).toEqual({ views: 3, holding: ['crate'] });
  });

  it('has no view drawn again for what was built ahead and never hidden', async () => {
    const p = page();
    const crate = box('crate', 2);
    p.scene.add(crate);
    p.level.warmer.add(meshWarmDraw('model', () => [crate], new Set()));
    expect((await p.settled(false)).holding).toEqual(['crate']);
    expect(await p.settled(true)).toEqual({ views: 0, holding: [] });
    expect(p.level.warmer.stats()).toMatchObject({ waiting: 0, warmed: 1 });
  });
});
