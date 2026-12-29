/**
 * The loaded scenes' suns, ambient and sky lights shown by one light of each kind: a border between two scenes changes
 * values and no light, the sun changes together with its shadows once those are drawn, and a light object is another
 * one only where the programs must do something new. The real scene lights and cached shadow maps, drawn with a
 * renderer that records its passes; the scene's turns are told by the test.
 */
import * as THREE from 'three/webgpu';
import { frameArbiter } from '@thirdlight/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CachedShadowNode } from './cached-shadow';
import { ABILITY_KEPT_MS } from './light-abilities';
import { isLayeredLight, lightsObject, applyObjectLightLayers } from './light-layers';
import { SHADOW_PROFILE } from './lighting';
import { SUN_CASTER_REACH_M, createSceneLights } from './lights-shadows';
import { isProbeHeld } from './probe-lighting';
import { StaticShadowRevision } from './shadow-casters';
import { recordingRenderer, shadowInside } from './shadow-renderer-fixture';
import { SUN_WAIT_FRAMES } from './shown-lights';
import { STATIC_KEY } from './static-merge';

const FRAME_MS = 1000 / 60;
let clock = 0;
beforeEach(() => {
  clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  frameArbiter.setInterval(FRAME_MS);
});
afterEach(() => {
  frameArbiter.endFrame();
  frameArbiter.setInterval(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Shade {
  readonly amount: { value: number };
}
type Lit = Record<string, unknown>;
const NOON: Lit = { type: 'directional', color: '#ffffff', intensity: 3, direction: [0.2, -1, 0.1], castShadow: true };
const DUSK: Lit = { type: 'directional', color: '#ff8040', intensity: 1, direction: [1, -0.2, 0], castShadow: true };
const FLAT: Lit = { type: 'directional', color: '#80a0ff', intensity: 0.5, direction: [0, -1, 0], castShadow: false };

/** Scenes of lights, drawn a frame at a time as the adapter does (`further`: the cameras of further pictures); `turns.over` is told by `turned`. */
function stage(o: { readonly turns?: boolean; readonly cached?: boolean; readonly further?: readonly THREE.Camera[] } = {}) {
  const scene = new THREE.Scene();
  for (let x = -20; x <= 20; x += 8) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshStandardNodeMaterial());
    m.position.set(x, 2, -10);
    m.castShadow = true;
    if (x !== 4) m.userData[STATIC_KEY] = 'scene-main';
    scene.add(m);
  }
  scene.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200);
  camera.position.set(0, 2, 10);
  camera.updateMatrixWorld(true);
  const told = { changed: 0 };
  const retired: (() => void)[] = [];
  /** As `LightingTurns`: `stamp` counts the frames; something is on the screen (`shown`), and a turn is on its way. */
  const turns = {
    stamp: 0, shown: false, turning: false, overAt: -1,
    over: (at: number): boolean => turns.overAt > at || (!turns.shown && !turns.turning),
    retire: (dispose: () => void): void => void (turns.shown ? retired.push(dispose) : dispose()),
  };
  const lights = createSceneLights({
    scene, resources: {} as never, loadCookie: null, bakedLight: () => false, place: () => undefined, tagBits: new Map(),
    ...(o.turns === false ? {} : { turns }), staticShadows: o.cached === false ? null : new StaticShadowRevision(),
    shadingChanged: () => {
      told.changed += 1;
      if (turns.shown) turns.turning = true;
    },
  });
  const ranks = new Map<string, number>();
  const load = (rank: number, sceneLights: Record<string, Lit>): void => {
    for (const [id, light] of Object.entries(sceneLights)) {
      ranks.set(id, rank);
      lights.realize({ id, components: { light } });
    }
  };
  const select = (hidden: readonly string[] = []): void => lights.select((id) => ranks.get(id) ?? -1, new Set(hidden));
  const unload = (...ids: string[]): void => ids.forEach((id) => lights.release(id));
  const { renderer, renders } = recordingRenderer();
  const of = <L extends THREE.Light>(kind: 'isDirectionalLight' | 'isAmbientLight' | 'isHemisphereLight'): L[] => scene.children.filter((c) => (c as unknown as Record<string, unknown>)[kind] === true) as L[];
  const sun = (): THREE.DirectionalLight => of<THREE.DirectionalLight>('isDirectionalLight')[0]!;
  /** What the sun's shadow is made of: how much of it shows, and the cached maps under its wrappers. */
  const shadeOf = (l: THREE.DirectionalLight): { shade: Shade; maps: CachedShadowNode } | null => {
    let n = l.shadow.shadowNode as unknown as { inner?: unknown } | undefined;
    if (n === undefined) return null;
    const shade = n as unknown as Shade;
    while (!(n instanceof CachedShadowNode) && n!.inner !== undefined) n = n!.inner as typeof n;
    return { shade, maps: n as unknown as CachedShadowNode };
  };
  const setUp = new Set<CachedShadowNode>();
  /** What the sun's kept map and the one drawn every frame have held so far. */
  const held = { static: new Set<THREE.Object3D>(), dynamic: new Set<THREE.Object3D>() };
  let frameId = 0;
  const further = o.further ?? [];
  /** Where the sun stood as each picture of the last frame was drawn, in the order they were. */
  const stood: { camera: THREE.Camera; x: number }[] = [];
  /** `n` frames; `read`: whether a program on the screen reads the sun's shadow. Answers the shadow passes of the last one. */
  const frame = (n = 1, read = true): { static: number; dynamic: number } => {
    let passes = { static: 0, dynamic: 0 };
    for (let i = 0; i < n; i += 1) {
      clock += FRAME_MS;
      frameArbiter.beginFrame(clock, FRAME_MS);
      lights.followCamera([camera, ...further]);
      lights.beforeFrame(renderer as never);
      renders.length = stood.length = 0;
      const s = of<THREE.DirectionalLight>('isDirectionalLight')[0];
      const maps = s === undefined ? undefined : shadeOf(s)?.maps;
      if (maps instanceof CachedShadowNode && read && !turns.turning) {
        const builder = { renderer, camera, createRenderTarget: (w: number, h: number) => new THREE.RenderTarget(w, h) };
        const inner = shadowInside<{ dynamicNode: { shadowMap: THREE.RenderTarget; ensureTarget(b: unknown): void } }>(maps);
        if (!setUp.has(maps)) {
          setUp.add(maps);
          (maps as unknown as { setup(b: unknown): void }).setup(builder);
          inner.dynamicNode.ensureTarget(builder);
        }
        frameId += 1;
        for (const seen of [...[...further].sort((a, b) => lights.squareOf(b) - lights.squareOf(a)), camera]) {
          lights.enter(seen);
          stood.push({ camera: seen, x: sun().target.position.x });
          (maps as unknown as { updateBefore(f: unknown): void }).updateBefore({ renderer, scene, camera: seen, frameId });
        }
        for (const r of renders) if (r.scene === scene) for (const m of r.drawn) held[r.target === inner.dynamicNode.shadowMap ? 'dynamic' : 'static'].add(m);
        const dynamic = renders.filter((r) => r.target === inner.dynamicNode.shadowMap && r.scene === scene).length;
        passes = { dynamic, static: renders.filter((r) => r.scene === scene).length - dynamic };
      }
      frameArbiter.endFrame();
      turns.shown = true;
      turns.stamp += 1;
      if (!turns.turning) turns.overAt = turns.stamp;
    }
    return passes;
  };
  /** A frame whose programs are all for the lights as they are now (the next one knows it): what the ones before read is let go. */
  const turned = (): void => {
    turns.turning = false;
    frame();
    for (const dispose of retired.splice(0)) dispose();
  };
  /** The way the sun shines, as three reads it. */
  const shines = (l = sun()): THREE.Vector3 => l.target.position.clone().sub(l.position).normalize();
  const along = (l: Lit): THREE.Vector3 => new THREE.Vector3(...(l['direction'] as [number, number, number])).normalize();
  return { scene, camera, lights, load, unload, select, frame, turned, turns, told, retired, of, sun, shadeOf, shines, along, stood, held };
}

describe('a border between two scenes', () => {
  it('each scene brings a sun, an ambient and a sky light: the scene keeps its own one of each, with the values of those that are on', () => {
    const s = stage();
    s.load(0, { a: NOON, aa: { type: 'ambient', color: '#ffffff', intensity: 1 }, ah: { type: 'hemisphere', color: '#ffffff', groundColor: '#000000', intensity: 1 } });
    s.load(1, { b: DUSK, ba: { type: 'ambient', color: '#ff0000', intensity: 0.25 }, bh: { type: 'hemisphere', color: '#0000ff', groundColor: '#00ff00', intensity: 0.5 } });
    s.select(['b', 'ba', 'bh']);
    s.frame(2);
    const own = [s.sun(), s.of('isAmbientLight')[0]!, s.of('isHemisphereLight')[0]!];
    expect(s.scene.children.filter((c) => (c as THREE.Light).isLight === true)).toEqual(own);
    const asked = s.told.changed;
    s.select();
    s.frame(6);
    expect(s.scene.children.filter((c) => (c as THREE.Light).isLight === true)).toEqual(own);
    expect(s.told.changed, 'no program is another').toBe(asked);
    expect([own[0]!.color.getHexString(), own[0]!.intensity]).toEqual(['ff8040', 1]);
    expect([own[1]!.color.getHexString(), own[1]!.intensity]).toEqual(['ff0000', 0.25]);
    expect([own[2]!.color.getHexString(), (own[2] as THREE.HemisphereLight).groundColor.getHexString(), own[2]!.intensity]).toEqual(['0000ff', '00ff00', 0.5]);
    // The scene left behind goes: nothing changes.
    s.unload('a', 'aa', 'ah');
    s.select();
    s.frame();
    expect(s.scene.children.filter((c) => (c as THREE.Light).isLight === true)).toEqual(own);
    expect(s.told.changed).toBe(asked);
  });

  it("the sun changes together with its shadows: the next one's static map is drawn beside the shown one first, a slice a frame", () => {
    const s = stage();
    s.load(0, { noon: NOON });
    s.select();
    expect(s.frame(), 'the first picture has both maps').toEqual({ static: 1, dynamic: 1 });
    expect(s.shines().angleTo(s.along(NOON))).toBeLessThan(1e-3);
    s.load(1, { dusk: DUSK });
    s.select();
    for (let i = 0; i < 4; i += 1) {
      expect(s.frame()).toEqual({ static: 1, dynamic: 1 });
      expect([s.sun().color.getHexString(), s.sun().intensity]).toEqual(['ffffff', 3]);
      expect(s.shines().angleTo(s.along(NOON))).toBeLessThan(1e-3);
      expect(s.lights.keyShadowCover()!.across, 'the next map takes casters from anywhere').toBe(Number.POSITIVE_INFINITY);
    }
    expect(s.frame(), 'and none in the frame that shows it').toEqual({ static: 0, dynamic: 1 });
    expect([s.sun().color.getHexString(), s.sun().intensity]).toEqual(['ff8040', 1]);
    expect(s.shines().angleTo(s.along(DUSK))).toBeLessThan(1e-3);
    expect(s.lights.keyShadowCover()!.across).toBeLessThan(200);
    expect(s.shadeOf(s.sun())!.shade.amount.value).toBe(1);
  });

  it('a sun that casts none shines at once, and no shadow map is drawn for it; the other comes back with its shadows', () => {
    const s = stage();
    s.load(0, { noon: NOON });
    s.load(1, { flat: FLAT });
    s.select(['flat']);
    s.frame(2);
    const own = s.sun();
    s.select();
    expect(s.frame()).toEqual({ static: 0, dynamic: 0 });
    expect(s.sun()).toBe(own);
    expect([own.color.getHexString(), own.intensity, s.shadeOf(own)!.shade.amount.value]).toEqual(['80a0ff', 0.5, 0]);
    expect(s.lights.keyShadowCover()).toBeNull();
    s.select(['flat']);
    for (let i = 0; i < 4; i += 1) {
      expect(s.frame(), 'the moving casters wait for the map they are drawn over').toEqual({ static: 1, dynamic: 0 });
      expect([own.intensity, s.shadeOf(own)!.shade.amount.value]).toEqual([0.5, 0]);
    }
    expect(s.frame()).toEqual({ static: 0, dynamic: 1 });
    expect([own.intensity, s.shadeOf(own)!.shade.amount.value]).toEqual([3, 1]);
  });

  it('at night no shadow map is drawn; at dawn the sun comes up with its shadows', () => {
    const s = stage();
    const day = { ...NOON };
    s.load(0, { sun: day });
    s.select();
    s.frame(2);
    const set = (intensity: number): void => void s.lights.applyOverrides(new Map([['sun', { intensity }]]), false, () => 0);
    set(0);
    expect(s.frame(3)).toEqual({ static: 0, dynamic: 0 });
    expect([s.sun().intensity, s.lights.keyShadowCover()]).toEqual([0, null]);
    set(0.1);
    for (let i = 0; i < 4; i += 1) {
      expect(s.frame()).toEqual({ static: 1, dynamic: 0 });
      expect(s.sun().intensity).toBe(0);
    }
    expect(s.frame()).toEqual({ static: 0, dynamic: 1 });
    expect(s.sun().intensity).toBe(0.1);
    expect(s.told.changed).toBe(1);
  });

  it('maps no program on the screen reads are not waited for longer than a few frames', () => {
    const s = stage();
    s.load(0, { noon: NOON });
    s.select();
    s.frame(2);
    s.load(1, { dusk: DUSK });
    s.select();
    s.frame(SUN_WAIT_FRAMES, false);
    expect(s.sun().intensity).toBe(3);
    s.frame(1, false);
    expect(s.sun().intensity).toBe(1);
  });
});

describe('a light the programs cannot show yet', () => {
  it("the first sun that casts: another light takes the sun's place unseen, and its shadows come up whole once every program has them", () => {
    const s = stage();
    s.load(0, { flat: FLAT });
    s.select();
    s.frame(2);
    const was = s.sun();
    expect([was.castShadow, was.intensity]).toEqual([false, 0.5]);
    s.load(1, { noon: NOON });
    s.select();
    s.frame(3);
    const now = s.sun();
    expect(now).not.toBe(was);
    expect(now.castShadow).toBe(true);
    expect(s.told.changed).toBe(2);
    // Some of the picture is drawn with each: they shine alike, and as the sun before did.
    for (const l of [was, now]) {
      expect([l.color.getHexString(), l.intensity]).toEqual(['80a0ff', 0.5]);
      expect(s.shines(l).angleTo(s.along(FLAT))).toBeLessThan(1e-3);
    }
    expect(was.position.toArray()).toEqual(now.position.toArray());
    expect(new THREE.Vector3().setFromMatrixPosition(was.matrixWorld).toArray()).toEqual(was.position.toArray());
    expect(s.shadeOf(now)!.shade.amount.value).toBe(0);
    s.turned();
    s.frame(4);
    expect(now.intensity).toBe(0.5);
    s.frame();
    expect([now.intensity, s.shadeOf(now)!.shade.amount.value]).toEqual([3, 1]);
  });

  it('the first sun at all stays out until every program has one', () => {
    const s = stage();
    s.load(0, { sky: { type: 'hemisphere', color: '#ffffff', groundColor: '#000000', intensity: 1 } });
    s.select();
    s.frame(2);
    s.load(1, { flat: FLAT });
    s.select();
    s.frame(3);
    expect([s.sun().intensity, s.of('isHemisphereLight')[0]!.intensity]).toEqual([0, 1]);
    s.turned();
    s.frame();
    expect(s.sun().intensity).toBe(0.5);
  });

  it('the light that left is let go once, after the last draw that had it; one asked for again meanwhile comes back', () => {
    const s = stage();
    s.load(0, { flat: FLAT });
    s.select();
    s.frame(2);
    const plain = s.sun();
    let gone = 0;
    plain.addEventListener('dispose', () => void (gone += 1));
    s.load(1, { narrow: { ...FLAT, lightMask: 1 } });
    s.select();
    s.frame();
    const layered = s.sun();
    expect([isLayeredLight(plain), isLayeredLight(layered)]).toEqual([false, true]);
    // The next picture waits for its programs: nothing goes on with what no light needs.
    s.unload('narrow');
    s.select();
    s.turns.shown = s.turns.turning = false;
    s.frame();
    expect(s.sun()).toBe(plain);
    for (const dispose of s.retired.splice(0)) dispose();
    expect(gone, 'it is the one shown again').toBe(0);
    s.lights.dispose();
    expect(gone).toBe(1);
  });

  it('the maps are one pair for all the sun\'s light objects: a change of its layers draws none again', () => {
    const s = stage();
    s.load(0, { noon: NOON });
    s.select();
    s.frame(2);
    const maps = s.shadeOf(s.sun())!.maps;
    const was = s.sun();
    s.lights.applyOverrides(new Map([['noon', { lightMask: 1 }]]), false, () => 0);
    s.frame();
    s.turned();
    expect(s.sun()).not.toBe(was);
    expect(s.shadeOf(s.sun())!.maps).toBe(maps);
    expect(s.frame()).toEqual({ static: 0, dynamic: 1 });
    const other = new THREE.Mesh();
    applyObjectLightLayers(other, 2);
    expect([lightsObject(s.sun(), s.scene.children[0]!), lightsObject(s.sun(), other)]).toEqual([true, false]);
  });

  it('a level without a sun that casts gets programs without its shadow after a while, and the maps are let go', () => {
    const s = stage();
    s.load(0, { noon: NOON, sky: { type: 'ambient', color: '#ffffff', intensity: 1 } });
    s.load(1, { flat: FLAT });
    s.select();
    s.frame(2);
    const maps = s.shadeOf(s.sun())!.maps;
    let let_go = 0;
    vi.spyOn(maps, 'dispose').mockImplementation(() => void (let_go += 1));
    s.unload('noon', 'sky');
    s.select();
    s.frame(2);
    expect(s.sun().castShadow).toBe(true);
    clock += ABILITY_KEPT_MS;
    s.frame();
    expect(s.sun().castShadow).toBe(false);
    expect(s.of('isAmbientLight'), 'an ambient light costs nothing: it stays, dark').toHaveLength(1);
    expect(s.of('isAmbientLight')[0]!.intensity).toBe(0);
    expect(let_go).toBe(0);
    s.turned();
    expect(let_go).toBe(1);
  });
});

describe('several pictures of the scene', () => {
  const at = (x: number): THREE.PerspectiveCamera => {
    const c = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200);
    c.position.set(x, 2, 10);
    c.updateMatrixWorld(true);
    return c;
  };
  const day = (further: readonly THREE.Camera[]) => {
    const s = stage({ further });
    s.load(0, { noon: { ...NOON, shadowMapSize: 1024, shadowExtent: 20 } });
    s.select();
    return s;
  };

  it('near each other read maps that are drawn once, round the middle between them', () => {
    const other = at(6);
    const s = day([other]);
    expect(s.frame()).toEqual({ static: 1, dynamic: 1 });
    expect(s.frame()).toEqual({ static: 0, dynamic: 1 });
    expect(s.stood.map((p) => [p.camera, Math.round(p.x)])).toEqual([[other, 3], [s.camera, 3]]);
    const cover = s.lights.keyShadowCover()!;
    expect([cover.point[0], cover.beside]).toEqual([3, undefined]);
  });

  it('one far off has maps of its own once they are there: the sun stands before it for its picture, and before the first for theirs', () => {
    const [other, third] = [at(100), at(4)];
    const s = day([third, other]);
    s.frame();
    // Until then the casters round it are kept in the scene, and it goes on without the sun's shadow maps.
    s.frame();
    expect(s.lights.keyShadowCover()!.beside!.map((p) => p[0])).toEqual([100]);
    const drawn: number[] = [];
    while (s.lights.squareOf(other) === 0 && drawn.length < 20) drawn.push(s.frame().dynamic);
    expect(drawn).toEqual([1, 1, 1, 2]);
    expect(s.frame()).toEqual({ static: 0, dynamic: 2 });
    // The pictures of the first's square come last, so what stays as it was drawn is theirs.
    expect(s.stood.map((p) => [p.camera, Math.round(p.x)])).toEqual([[other, 100], [third, 2], [s.camera, 2]]);
    expect(s.lights.keyShadowCover()!.beside!.map((p) => p[0])).toEqual([100]);
    // Back again: one square, and the casters over there are asked for no more.
    other.position.x = 0;
    other.updateMatrixWorld(true);
    s.frame(2);
    expect([s.lights.squareOf(other), s.lights.keyShadowCover()!.beside]).toEqual([0, undefined]);
    expect(s.frame()).toEqual({ static: 0, dynamic: 1 });
  });

  it('while the maps are drawn for another sun nobody changes square; where no maps are kept everybody has their own at once', () => {
    const other = at(4);
    const s = day([other]);
    s.frame(2);
    s.load(1, { dusk: DUSK });
    s.select();
    other.position.x = 100;
    other.updateMatrixWorld(true);
    s.frame();
    expect([s.shadeOf(s.sun())!.maps.changing, s.lights.squareOf(other)]).toEqual([true, 0]);
    s.frame(40);
    expect([s.shadeOf(s.sun())!.maps.changing, s.lights.squareOf(other)]).toEqual([false, 1]);
    const plain = stage({ cached: false, further: [other] });
    plain.load(0, { noon: NOON });
    plain.select();
    plain.frame(2);
    expect(plain.lights.squareOf(other)).toBe(1);
  });
});

describe('where nothing is on the screen, or no turns are kept', () => {
  it('every light is there with the first picture', () => {
    const s = stage();
    s.load(0, { noon: { ...NOON, lightMask: 3 }, sky: { type: 'hemisphere', color: '#ffffff', groundColor: '#000000', intensity: 1 } });
    s.select();
    expect(s.frame()).toEqual({ static: 1, dynamic: 1 });
    expect([s.sun().intensity, isLayeredLight(s.sun()), s.of('isHemisphereLight')[0]!.intensity]).toEqual([3, true, 1]);
  });

  it('without turns a change is there at once, the light before it let go', () => {
    const s = stage({ turns: false });
    s.load(0, { flat: FLAT });
    s.select();
    s.frame();
    const was = s.sun();
    let gone = 0;
    was.addEventListener('dispose', () => void (gone += 1));
    s.load(1, { noon: NOON });
    s.select();
    s.frame();
    expect(s.sun()).not.toBe(was);
    expect([gone, s.sun().intensity, s.shadeOf(s.sun())!.shade.amount.value]).toEqual([1, 3, 1]);
  });

  it('without cached maps the sun has a map of its own, sized for the one that is on', () => {
    const s = stage({ cached: false });
    s.load(0, { noon: { ...NOON, shadowMapSize: 1024, shadowExtent: 20 } });
    s.select();
    s.frame();
    const { shadow } = s.sun();
    expect([shadow.mapSize.x, shadow.camera.right]).toEqual([1024, 22]);
    s.load(1, { dusk: { ...DUSK, shadowMapSize: 2048, shadowExtent: 30 } });
    s.select();
    s.frame();
    expect(s.sun().shadow).toBe(shadow);
    expect([shadow.mapSize.x, shadow.camera.right, s.sun().intensity]).toEqual([2048, 32, 1]);
  });
});

it.each([
  { search: '', reach: SUN_CASTER_REACH_M },
  { search: '?sunReach=near', reach: SHADOW_PROFILE.distance },
])("what stands or moves up to $reach m toward the sun is in its maps, and what is farther is not (page '$search')", ({ search, reach }) => {
  vi.stubGlobal('location', { search });
  const s = stage();
  const at = (metres: number, stands: boolean): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshStandardNodeMaterial());
    // From the ground under the camera, where the maps' square stands.
    m.position.set(s.camera.position.x, 0, s.camera.position.z).addScaledVector(s.along(DUSK), -metres);
    m.castShadow = true;
    if (stands) m.userData[STATIC_KEY] = 'scene-main';
    s.scene.add(m);
    return m;
  };
  const [house, tree] = [at(reach - 5, true), at(reach - 5, false)];
  // The static map begins some metres nearer to the sun than the other.
  const [hill, bird] = [at(reach + 20, true), at(reach + 20, false)];
  s.scene.updateMatrixWorld(true);
  s.load(0, { dusk: DUSK });
  s.select();
  s.frame(4);
  s.turned();
  s.frame(4);
  expect([s.held.static.has(house), s.held.dynamic.has(tree)]).toEqual([true, true]);
  expect([s.held.static.has(hill), s.held.dynamic.has(bird)]).toEqual([false, false]);
  s.lights.dispose();
});

it('an ambient light in a probe bake is held as long as it is the one that is on', () => {
  const s = stage();
  s.load(0, { baked: { type: 'ambient', color: '#ffffff', intensity: 1, mode: 'baked' } });
  s.load(1, { live: { type: 'ambient', color: '#ffffff', intensity: 1 } });
  s.select(['live']);
  s.frame();
  const light = s.of('isAmbientLight')[0]!;
  expect(isProbeHeld(light)).toBe(true);
  s.select();
  s.frame();
  expect([s.of('isAmbientLight')[0], isProbeHeld(light)]).toEqual([light, false]);
});
