/**
 * Decal programs built ahead: a live frame never builds the program an object
 * needs because a decal came to reach it; the object is drawn with its own
 * program until the other is built. three's own renderer, node builder and
 * `renderObject`, with only the GPU device absent.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { beforeEach, describe, expect, it } from 'vitest';

import { attachDecalPrograms, DECAL_PROGRAM_WAIT_MS, DecalPrograms, awaitedWarmDraw } from './decal-programs';
import { drawWithAsyncPipelines } from './node-builds';
import { ProgramWarmer } from './program-warmer';
import { attachProjectedDecals, DECAL_LAYERS_KEY, DECALS_LATER_KEY, DECALS_REACH_KEY, ProjectedDecals, registerProjectedDecals } from './projected-decals';

const NEAR = { min: [-1, -1, -1], max: [1, 1, 1], layerMask: 1 };

interface Inner {
  _objects: { get(...a: unknown[]): object };
  _nodes: { getForRender(ro: object): object; get(ro: object): { nodeBuilderState?: object } };
  _renderContexts: { get(t: null): object };
  _currentRenderContext: object | null;
  _handleObjectFunction: (...a: never[]) => void;
  lighting: { getNode(s: THREE.Scene): object };
  renderObject(...a: unknown[]): void;
}

async function stage() {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  registerProjectedDecals(r as never);
  const inner = r as unknown as Inner;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const lights = inner.lighting.getNode(scene);
  inner._currentRenderContext = Object.assign(inner._renderContexts.get(null), { width: 1, height: 1, camera });
  /** What the last draw drew with, and the programs built by draws so far. */
  const seen = { material: null as THREE.Material | null, builds: 0 };
  // three's direct draw up to the node build (what follows needs a device).
  inner._handleObjectFunction = ((object: THREE.Object3D, material: THREE.Material, s: THREE.Scene, c: THREE.Camera, l: object, _g: unknown, clip: unknown, pass: unknown) => {
    const ro = inner._objects.get(object, material, s, c, l, inner._currentRenderContext, clip, pass);
    const before = (inner._nodes as unknown as { nodeBuilderCache: Map<unknown, unknown> }).nodeBuilderCache.size;
    inner._nodes.getForRender(ro);
    seen.builds += (inner._nodes as unknown as { nodeBuilderCache: Map<unknown, unknown> }).nodeBuilderCache.size - before;
    seen.material = material;
  }) as never;
  const draw = (m: THREE.Mesh, live = true): { builds: number; decals: boolean } => {
    const before = seen.builds;
    const pass = (): void => inner.renderObject(m, scene, camera, m.geometry, m.material, null, lights);
    if (live) drawWithAsyncPipelines(r, scene, camera, [], pass);
    else pass();
    return { builds: seen.builds - before, decals: seen.material !== m.material };
  };
  /** A precompile of `m` alone: how many programs it made. */
  const precompile = (m: THREE.Mesh): number => {
    const before = seen.builds;
    (r as unknown as { _compilationPromises: unknown })._compilationPromises = [];
    inner.renderObject(m, scene, camera, m.geometry, m.material, null, lights);
    (r as unknown as { _compilationPromises: unknown })._compilationPromises = null;
    return seen.builds - before;
  };
  const decals = new ProjectedDecals();
  attachProjectedDecals(scene, decals);
  const mesh = (): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    m.position.set(20, 0, 0);
    m.updateMatrixWorld();
    scene.add(m);
    return m;
  };
  const reach = (m: THREE.Mesh): void => {
    m.position.set(0, 0, 0);
    m.updateMatrixWorld();
  };
  decals.setBoxes([NEAR]);
  return { scene, draw, precompile, mesh, reach };
}

describe('an object a decal comes to reach', () => {
  let s: Awaited<ReturnType<typeof stage>>;
  let asked: { object: THREE.Object3D; done: (tried: boolean) => void }[];
  let now: number;
  beforeEach(async () => {
    s = await stage();
    asked = [];
    now = 1000;
    attachDecalPrograms(s.scene, new DecalPrograms((object, done) => void asked.push({ object, done }), () => now));
  });

  it('keeps its own program, building nothing in live frames, until the one with decals is built', () => {
    const m = s.mesh();
    expect(s.draw(m)).toEqual({ builds: 1, decals: false });
    s.reach(m);
    for (let i = 0; i < 3; i += 1) expect(s.draw(m)).toEqual({ builds: 0, decals: false });
    expect(asked.map((a) => a.object)).toEqual([m]);
    // The background build draws outside a live frame: it takes the decals, so it makes that program.
    expect(s.draw(m, false)).toEqual({ builds: 1, decals: true });
    // Its pipeline may still be on the way: not shown before the build says it is done.
    expect(s.draw(m)).toEqual({ builds: 0, decals: false });
    asked[0]!.done(true);
    expect(s.draw(m)).toEqual({ builds: 0, decals: true });
    expect(asked).toHaveLength(1);
  });

  it('has both programs made by a precompile behind a loading screen, and builds nothing when a decal reaches it', () => {
    let hidden = false;
    attachDecalPrograms(s.scene, new DecalPrograms((object, done) => void asked.push({ object, done }), () => now, () => hidden));
    // In play one that nothing reaches is built for what it is.
    expect(s.precompile(s.mesh())).toBe(1);
    hidden = true;
    const m = s.mesh();
    (m.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    expect(s.precompile(m)).toBe(2);
    hidden = false;
    expect(s.draw(m)).toEqual({ builds: 0, decals: false });
    s.reach(m);
    expect(s.draw(m)).toEqual({ builds: 0, decals: true });
    expect(asked).toEqual([]);
  });

  it('makes no second program of what no decal ever lies on, but of what stands for something they do', () => {
    attachDecalPrograms(s.scene, new DecalPrograms((object, done) => void asked.push({ object, done }), () => now, () => true));
    const made = [{ [DECAL_LAYERS_KEY]: 0 }, { [DECALS_REACH_KEY]: false }, { [DECALS_REACH_KEY]: false, [DECALS_LATER_KEY]: true }].map((marks, i) => {
      const m = s.mesh();
      m.material = new THREE.MeshStandardMaterial({ alphaTest: 0.5, side: ([THREE.FrontSide, THREE.BackSide, THREE.DoubleSide] as const)[i]! });
      Object.assign(m.userData, marks);
      return s.precompile(m);
    });
    expect(made).toEqual([1, 1, 2]);
  });

  it('shares one build with the others that need the same program', () => {
    const a = s.mesh();
    const b = s.mesh();
    b.material = a.material;
    s.draw(a);
    s.draw(b);
    s.reach(a);
    s.reach(b);
    s.draw(a);
    s.draw(b);
    expect(asked).toHaveLength(1);
    s.draw(a, false);
    asked[0]!.done(true);
    expect([s.draw(a), s.draw(b)]).toEqual([{ builds: 0, decals: true }, { builds: 0, decals: true }]);
  });

  it('builds at once when it has no program of its own to be drawn with, or when the picture is not a live frame', () => {
    const fresh = s.mesh();
    s.reach(fresh);
    expect(s.draw(fresh)).toEqual({ builds: 1, decals: true });
    const captured = s.mesh();
    captured.geometry.setAttribute('color', captured.geometry.getAttribute('normal'));
    s.draw(captured);
    s.reach(captured);
    expect(s.draw(captured, false)).toEqual({ builds: 1, decals: true });
    expect(asked).toHaveLength(0);
  });

  it('never goes without its decals for good: a build that does not come, or made another program, leaves it to the draw', () => {
    const late = s.mesh();
    s.draw(late);
    s.reach(late);
    s.draw(late);
    now += DECAL_PROGRAM_WAIT_MS;
    expect(s.draw(late)).toEqual({ builds: 1, decals: true });
    const missed = s.mesh();
    missed.geometry.setAttribute('color', missed.geometry.getAttribute('normal'));
    s.draw(missed);
    s.reach(missed);
    s.draw(missed);
    asked[1]!.done(true);
    expect(s.draw(missed)).toEqual({ builds: 1, decals: true });
    expect(asked).toHaveLength(2);
  });
});

describe('the draw that builds a decal program', () => {
  const warmer = (): { warmer: ProgramWarmer; groups: THREE.Object3D[][]; built: () => void } => {
    const groups: THREE.Object3D[][] = [];
    const dones: (() => void)[] = [];
    return {
      groups,
      built: () => dones.splice(0).forEach((d) => d()),
      warmer: new ProgramWarmer({
        idle: () => false,
        want: () => undefined,
        wantGroups: () => undefined,
        wantBackground: (g, done) => {
          groups.push(...g.map((x) => [...x]));
          dones.push(() => done?.(true));
        },
      }),
    };
  };

  it('is built in the background with its object left drawn, and reported once built', () => {
    const w = warmer();
    const scene = new THREE.Scene();
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(m);
    let done = 0;
    w.warmer.add(awaitedWarmDraw('decals', m, () => void (done += 1)));
    w.warmer.frame();
    expect([w.groups, m.visible, done]).toEqual([[[m]], true, 0]);
    w.built();
    w.warmer.frame();
    expect([m.visible, done]).toEqual([true, 1]);
  });

  it('leaves nothing behind for an object let go while its program was built', () => {
    const w = warmer();
    const scene = new THREE.Scene();
    const [stays, goes] = [new THREE.Mesh(), new THREE.Mesh()];
    scene.add(stays, goes);
    const told: THREE.Object3D[] = [];
    for (const m of [stays, goes]) {
      m.addEventListener('dispose', () => void told.push(m));
      w.warmer.add(awaitedWarmDraw('first-draw', m, () => undefined));
    }
    w.warmer.frame();
    goes.removeFromParent();
    // The build made render objects for both: the renderer keeps them until an object says it is gone.
    w.built();
    expect(told).toEqual([goes]);
  });

  it('is let go, and reported, when its object leaves the scene first', () => {
    const w = warmer();
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    let done = 0;
    w.warmer.add(awaitedWarmDraw('decals', m, () => void (done += 1)));
    w.warmer.frame();
    expect(w.groups).toEqual([]);
    expect(done).toBeGreaterThan(0);
  });
});
