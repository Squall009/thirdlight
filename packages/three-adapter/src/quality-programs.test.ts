/**
 * A quality change without a program storm. A shadow map size change resizes
 * the sun's maps in place: the same light (three keys every lit program by
 * its lights' ids, checked on three's own `LightsNode` key), no shading
 * change, no precompile, the maps sized again at their next draw. A level
 * that changes programs asks one: the voxel worlds' and the environment's
 * draws compile first in groups while the present holds; then frames present
 * while the rest of the scene builds in the background a group a frame,
 * hidden until built. Real lights, gate, warmer and quality control; three's
 * `compileAsync` is counted in place of the GPU.
 */
import * as THREE from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QualityLevelConfig } from '@thirdlight/project-model';

import { PRECOMPILE_STALL_MS } from './adapter-types';
import { CachedShadowNode, staticShadowSize } from './cached-shadow';
import type { Precompile } from './environment-nodes';
import { LodTuning } from './lod-switch';
import { createSceneLights, type SceneLights } from './lights-shadows';
import { PrecompileGate } from './precompile-gate';
import { ProgramWarmer, WARM_GROUP_DRAWS } from './program-warmer';
import { createQualityControl } from './quality-control';
import { heldDraw, qualityGroups, rebuildPrograms } from './quality-programs';
import { createRenderControl } from './render-control';
import { StaticShadowRevision } from './shadow-casters';
import { shadowInside } from './shadow-renderer-fixture';

afterEach(() => vi.restoreAllMocks());

function sceneLights(scene: THREE.Scene, shading: { n: number }): SceneLights {
  return createSceneLights({ scene, resources: {} as never, loadCookie: null, bakedLight: () => false, place: () => undefined, shadingChanged: () => void (shading.n += 1), tagBits: new Map(), staticShadows: new StaticShadowRevision() });
}

const SUN = { id: 'sun', components: { light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0.5, -1, 0.4], castShadow: true, shadowMapSize: 4096 } } };

/** The sun's cached shadow node, under the wrappers (the sun field's, the contact shadows'). */
function cachedOf(light: THREE.DirectionalLight): CachedShadowNode {
  let n = light.shadow.shadowNode as unknown as { inner?: unknown };
  while (!(n instanceof CachedShadowNode) && n.inner !== undefined) n = n.inner as typeof n;
  return n as unknown as CachedShadowNode;
}

/** Three's key of the lit programs for these lights (`LightsNode.customCacheKey`). */
const litKey = (lights: THREE.Light[]): number => (new THREE.LightsNode().setLights(lights) as unknown as { customCacheKey(): number }).customCacheKey();

/** The real gate and warmer, frame by frame in the adapter's order, `compileAsync` counted (each settles the frame after). */
function page() {
  const gate = new PrecompileGate(() => false);
  const warmer = new ProgramWarmer({ idle: () => gate.idle(), want: () => gate.want(), wantGroups: (g) => gate.wantGroups(g), wantBackground: (g) => gate.wantBackground(g) });
  const compiles: { objects: readonly THREE.Object3D[]; frame: number }[] = [];
  const settles: (() => void)[] = [];
  let frameNo = 0;
  let hold = false;
  const compile = (objects?: readonly THREE.Object3D[]): Precompile => {
    compiles.push({ objects: objects ?? [], frame: frameNo });
    let settle: () => void = () => undefined;
    const done = new Promise<void>((r) => (settle = r));
    if (!hold) settles.push(settle);
    return { done, lastProgressAt: () => performance.now(), aside: (draw) => draw(), release: () => undefined };
  };
  const frame = async (): Promise<boolean> => {
    frameNo += 1;
    warmer.frame();
    const held = gate.holds(() => false, compile);
    for (const s of settles.splice(0)) s();
    await Promise.resolve();
    await Promise.resolve();
    return held;
  };
  /** The first present's compile run out (the page has presented), its compile not counted. */
  const start = async (): Promise<void> => {
    for (let i = 0; i < 10 && !gate.idle(); i++) await frame();
    compiles.length = 0;
  };
  return { gate, warmer, compiles, frame, start, never: (on: boolean) => void (hold = on) };
}

/** A scene as a page draws one: a voxel world's view (hidden draws made for their programs, chunks), the sky, props, an LOD. */
function drawnScene() {
  const scene = new THREE.Scene();
  const view = heldDraw(new THREE.Group());
  const surface = new THREE.MeshStandardNodeMaterial();
  const box = new THREE.BoxGeometry();
  const warmOnly = new THREE.Mesh(box, surface);
  warmOnly.visible = false;
  view.add(warmOnly);
  for (let i = 0; i < 30; i++) view.add(new THREE.Mesh(box, surface));
  const piece = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
  view.add(piece);
  scene.add(view);
  const sky = heldDraw(new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshBasicNodeMaterial()));
  scene.add(sky);
  // Forty props of twenty materials, one hidden, and an LOD of two levels.
  const props: THREE.Mesh[] = [];
  for (let i = 0; i < 40; i++) {
    const m = new THREE.Mesh(box, i % 2 === 0 ? new THREE.MeshStandardNodeMaterial() : (props[i - 1]!.material as THREE.Material));
    props.push(m);
    scene.add(m);
  }
  const hidden = new THREE.Mesh(box, new THREE.MeshStandardNodeMaterial());
  hidden.visible = false;
  scene.add(hidden);
  const lod = new THREE.LOD();
  const near = new THREE.Mesh(box, new THREE.MeshStandardNodeMaterial());
  const far = new THREE.Mesh(box, new THREE.MeshStandardNodeMaterial());
  lod.addLevel(near, 0);
  lod.addLevel(far, 50);
  scene.add(lod);
  return { scene, view, warmOnly, piece, sky, props, hidden, lod, near, far };
}

describe('a quality change without a program storm', () => {
  it('resizes the sun\'s shadow maps in place: the same light and three\'s lit key, no shading change, the maps sized again at their next draw', () => {
    const scene = new THREE.Scene();
    const shading = { n: 0 };
    const lights = sceneLights(scene, shading);
    const camera = new THREE.PerspectiveCamera();
    lights.setLimits({ shadowMapSize: 2048 });
    lights.realize(SUN);
    lights.select(() => 0, new Set());
    lights.followCamera(camera);
    const sun = scene.children.find((c): c is THREE.DirectionalLight => (c as THREE.DirectionalLight).isDirectionalLight === true)!;
    const node = cachedOf(sun);
    const id = sun.id;
    const key = litKey([sun]);
    const before = shading.n;
    expect([sun.shadow.mapSize.x, node.mapSize, lights.diagnostics().shadowMapSize]).toEqual([2048, 2048, 2048]);
    // Up: the cap lifted, the light's own 4096.
    lights.setLimits({ shadowMapSize: null });
    lights.followCamera(camera);
    const now = scene.children.find((c): c is THREE.DirectionalLight => (c as THREE.DirectionalLight).isDirectionalLight === true)!;
    expect(now).toBe(sun);
    expect([now.id, cachedOf(now)]).toEqual([id, node]);
    expect([sun.shadow.mapSize.x, node.mapSize, lights.diagnostics().shadowMapSize]).toEqual([4096, 4096, 4096]);
    expect(shading.n).toBe(before);
    expect(litKey([sun])).toBe(key);
    // The stand-ins' maps sized again (three's pass sets its target's size from these at the next draw).
    const stand = shadowInside<{ dynamicLight: { shadow: THREE.LightShadow }; staticLight: { shadow: THREE.LightShadow }; schedule: { pending: boolean } }>(node);
    expect(stand.dynamicLight.shadow.mapSize.x).toBe(4096);
    expect(stand.staticLight.shadow.mapSize.x).toBe(staticShadowSize({ mapSize: 4096, halfExtent: 1 }).mapSize);
    expect(stand.schedule.pending).toBe(true);
    // Down again: the same.
    lights.setLimits({ shadowMapSize: 1024 });
    lights.followCamera(camera);
    expect([sun.shadow.mapSize.x, node.mapSize, shading.n, litKey([sun])]).toEqual([1024, 1024, before, key]);
    // What realizing the light again (the old way) would have done: another id, another key for every lit program.
    const again = new THREE.DirectionalLight();
    again.castShadow = true;
    expect(litKey([again])).not.toBe(key);
    lights.dispose();
  });

  it('three r187 reallocates a map whose size changed at its next draw: its target sized again lets the old texture go', () => {
    const target = new THREE.RenderTarget(2048, 2048);
    target.depthTexture = new THREE.DepthTexture(2048, 2048);
    let disposed = 0;
    target.addEventListener('dispose', () => void (disposed += 1));
    // ShadowNode.renderShadow calls this with the shadow's mapSize every draw: the same size keeps the map.
    target.setSize(2048, 2048, 1);
    expect(disposed).toBe(0);
    target.setSize(4096, 4096, 1);
    expect([disposed, target.width, (target.texture.image as { width: number }).width]).toEqual([1, 4096, 4096]);
  });

  it('a level differing only in its shadow map size asks no precompile and keeps the lights; a level of another lighting tier asks one', async () => {
    const { scene } = drawnScene();
    const shading = { n: 0 };
    const lights = sceneLights(scene, shading);
    lights.realize(SUN);
    lights.select(() => 0, new Set());
    const camera = new THREE.PerspectiveCamera();
    lights.followCamera(camera);
    shading.n = 0;
    const sun = scene.children.find((c) => (c as THREE.DirectionalLight).isDirectionalLight === true)!;
    const p = page();
    const levels: QualityLevelConfig[] = [
      { id: 'a', lighting: 'medium', shadowMapSize: 1024 },
      { id: 'b', lighting: 'medium', shadowMapSize: 4096 },
      { id: 'c', lighting: 'high', shadowMapSize: 4096 },
    ];
    let asked = 0;
    const q = createQualityControl(
      {
        renderControl: createRenderControl({}),
        lodTuning: new LodTuning(),
        setLightLimits: (l) => lights.setLimits(l),
        programsChanged: () => void (asked += 1, rebuildPrograms(scene, p.gate, p.warmer)),
        setPixelRatioCap: () => undefined,
        environment: () => null,
        changed: () => undefined,
      },
      { project: { quality: 'a', qualityLevels: levels } },
    );
    await p.start();
    expect(q.choose('b')).toBe(true);
    lights.followCamera(camera);
    expect([asked, shading.n, p.gate.idle()]).toEqual([0, 0, true]);
    expect(scene.children.find((c) => (c as THREE.DirectionalLight).isDirectionalLight === true)).toBe(sun);
    expect((sun as THREE.DirectionalLight).shadow.mapSize.x).toBe(4096);
    expect(q.choose('c')).toBe(true);
    expect(asked).toBe(1);
    expect(p.gate.idle()).toBe(false);
    lights.dispose();
  });

  it('splits the scene: the held draws (a world\'s, hidden ones too, and the sky) one a program; the props shown one a program, hidden as they are or by their LOD', () => {
    const s = drawnScene();
    const g = qualityGroups(s.scene);
    const world = g.world.flat();
    // The world's surface (its hidden draw first), its piece, the sky: three programs.
    expect(world).toEqual([s.warmOnly, s.piece, s.sky]);
    // Twenty prop materials and the LOD's two levels: 22 programs, in groups of the bound.
    expect(g.rest.map((r) => r.length)).toEqual([WARM_GROUP_DRAWS, 22 - WARM_GROUP_DRAWS]);
    expect(g.rest.flat()).toContain(s.near);
    expect(g.rest.flat()).not.toContain(s.hidden);
    // Every prop shown is hidden while the rest builds; the LOD's levels by their LOD.
    expect(g.hide.length).toBe(41);
    expect(g.hide).toContain(s.lod);
    expect(g.hide).not.toContain(s.near);
    expect(g.hide).not.toContain(s.hidden);
  });

  it('holds the present for the world\'s first groups only, then presents while the rest builds a group a frame, hidden until built', async () => {
    const s = drawnScene();
    const p = page();
    await p.start();
    const shown = (): boolean[] => [...s.props, s.lod].map((o) => o.visible);
    rebuildPrograms(s.scene, p.gate, p.warmer);
    const frames: { held: boolean; propsShown: boolean; background: boolean }[] = [];
    for (let i = 0; i < 12; i++) {
      const before = p.compiles.length;
      const held = await p.frame();
      // At most one compile a frame, none over the bound: the programs built a frame are bounded.
      expect(p.compiles.length - before).toBeLessThanOrEqual(1);
      frames.push({ held, propsShown: shown().every((v) => v), background: !p.gate.idle() && !held });
    }
    for (const c of p.compiles) expect(c.objects.length).toBeLessThanOrEqual(WARM_GROUP_DRAWS);
    // The first compile is the world's: the present held for it alone.
    expect(p.compiles[0]!.objects).toEqual([s.warmOnly, s.piece, s.sky]);
    expect(frames[0]!.held).toBe(true);
    expect(frames.filter((f) => f.held)).toHaveLength(1);
    // Then frames present while the two background groups build, the props hidden meanwhile.
    const during = frames.filter((f) => f.background);
    expect(during.length).toBeGreaterThan(0);
    for (const f of during) expect(f.propsShown).toBe(false);
    expect(p.compiles.map((c) => c.objects.length)).toEqual([3, WARM_GROUP_DRAWS, 22 - WARM_GROUP_DRAWS]);
    // Built: every prop shown as it was, the hidden one still hidden.
    expect(p.gate.idle()).toBe(true);
    expect(shown().every((v) => v)).toBe(true);
    expect(s.hidden.visible).toBe(false);
    const d = p.gate.diagnostics()!;
    expect([d.qualityHolds, d.background, d.gaveUp]).toEqual([1, 2, 0]);
  });

  it('a change while an earlier one is still built begins again with all of the rest, and leaves each object shown as it was', async () => {
    const s = drawnScene();
    const p = page();
    await p.start();
    const shown = (): boolean[] => [...s.props, s.lod].map((o) => o.visible);
    const first = rebuildPrograms(s.scene, p.gate, p.warmer);
    expect(p.warmer.rebuilding()).toBe(true);
    // The world's group and one of the rest built, the props hidden.
    while (p.compiles.length < 2) await p.frame();
    expect(shown().some((v) => v)).toBe(false);
    const again = rebuildPrograms(s.scene, p.gate, p.warmer);
    expect(again.rest).toEqual(first.rest);
    expect(again.hide).toEqual(first.hide);
    await p.frame();
    expect(p.warmer.rebuilding()).toBe(true);
    expect(shown().some((v) => v)).toBe(false);
    for (let i = 0; i < 12; i++) await p.frame();
    expect(p.warmer.rebuilding()).toBe(false);
    expect(shown().every((v) => v)).toBe(true);
    expect(s.hidden.visible).toBe(false);
  });

  it('gives the hold up at the stall cap: frames present and the world\'s groups left build in the background', async () => {
    const s = drawnScene();
    const p = page();
    await p.start();
    let clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    // A world compile that never settles.
    p.never(true);
    rebuildPrograms(s.scene, p.gate, p.warmer);
    expect(await p.frame()).toBe(true);
    clock += PRECOMPILE_STALL_MS - 1;
    expect(await p.frame()).toBe(true);
    clock += 2;
    p.never(false);
    // Past the cap: presented; the hold counted over its aim.
    expect(await p.frame()).toBe(false);
    const d = p.gate.diagnostics()!;
    expect([d.qualityHolds, d.qualityHoldsOver, d.gaveUp]).toEqual([1, 1, 1]);
    for (let i = 0; i < 6; i++) expect(await p.frame()).toBe(false);
    expect(p.gate.idle()).toBe(true);
  });
});
