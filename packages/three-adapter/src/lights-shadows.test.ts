/**
 * The key light's cached shadow when the key light changes: only the key
 * light's map hears of the static casters' changes, so a sun that becomes the
 * key light again (an additive scene with its own sun unloaded, its sun
 * hidden) draws its static map again instead of reusing what it held.
 *
 * Point and spot lights on a page whose rooms come and go: realized as
 * layered lights once, when the first rooms arrive, and kept so when the
 * rooms go (realizing them again would rebuild every lit program).
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QUALITY_LEVELS, levelLighting } from '@thirdlight/project-model';

import type { StaticMapSchedule } from './cached-shadow';
import { isLayeredLight } from './light-layers';
import { createSceneLights } from './lights-shadows';
import { StaticShadowRevision } from './shadow-casters';

describe('the key light', () => {
  it('a sun becoming the key light again draws its static shadow map again', () => {
    const scene = new THREE.Scene();
    const lights = createSceneLights({
      scene,
      startView: [0, 2, 6],
      resources: {} as never,
      loadCookie: null,
      bakedLight: () => false,
      place: () => undefined,
      shadingChanged: () => undefined,
      tagBits: new Map(),
      staticShadows: new StaticShadowRevision(),
    });
    const sun = (id: string) => ({ id, components: { light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0.5, -1, 0.4], castShadow: true } } });
    lights.realize(sun('sun-a'));
    lights.realize(sun('sun-b'));
    // The cached shadow node under the wrappers (the sun field's, the contact shadows').
    const nodeOf = (light: THREE.Object3D): StaticMapSchedule => {
      let n = (light as THREE.DirectionalLight).shadow.shadowNode as unknown as { inner?: unknown; schedule?: StaticMapSchedule };
      while (n.schedule === undefined && n.inner !== undefined) n = n.inner as typeof n;
      return n.schedule!;
    };
    const [a] = scene.children.filter((c): c is THREE.DirectionalLight => (c as THREE.DirectionalLight).isDirectionalLight === true);
    expect(nodeOf(a!)).toBeDefined();
    // Sun A is key (B's scene ranks below it); its map was drawn.
    const rank = (top: string) => (id: string) => (id === top ? 1 : 0);
    lights.select(rank('sun-a'), new Set());
    expect(lights.keyDirection()).toBeDefined();
    // Drawn: nothing pending.
    nodeOf(a!).drawn();
    // B's scene comes in above: B is key; then it unloads (B hidden) and A is key again.
    lights.select(rank('sun-b'), new Set());
    expect(a!.visible).toBe(false);
    lights.select(rank('sun-a'), new Set(['sun-b']));
    expect(a!.visible).toBe(true);
    expect(nodeOf(a!).pending, "A's map saw none of the changes made while B was key").toBe(true);
    lights.dispose();
  });
});

describe('shadows on a renderer made for a lost one', () => {
  const lit = (): ReturnType<typeof createSceneLights> => {
    const lights = createSceneLights({ scene: new THREE.Scene(), startView: [0, 2, 6], resources: {} as never, loadCookie: null, bakedLight: () => false, place: () => undefined, shadingChanged: () => undefined, tagBits: new Map(), staticShadows: new StaticShadowRevision() });
    lights.realize({ id: 'sun', components: { light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0.5, -1, 0.4], castShadow: true } } });
    lights.select(() => 0, new Set());
    return lights;
  };
  const renderer = (): THREE.WebGPURenderer => ({ shadowMap: { enabled: false, type: 0 } }) as unknown as THREE.WebGPURenderer;

  it('are turned on without a probe once they were drawn, so a first frame that fails there does not take them away', () => {
    const lights = lit();
    const first = renderer();
    expect(lights.beforeFrame(first), 'the first frame is the probe').toBe(true);
    expect(lights.beforeFrame(first)).toBe(false);
    lights.rendererReplaced();
    const second = renderer();
    expect(lights.beforeFrame(second)).toBe(false);
    expect(second.shadowMap.enabled).toBe(true);
    lights.dispose();
  });

  it('are probed there when they were never drawn', () => {
    const lights = lit();
    expect(lights.beforeFrame(renderer())).toBe(true);
    // Its device was lost before the probe frame was drawn.
    lights.rendererReplaced();
    expect(lights.beforeFrame(renderer())).toBe(true);
    lights.dispose();
  });
});

describe('the level applied before any sun exists', () => {
  it("a sun realized later redraws its static map at the level's turn step (every third 0.1° frame at low)", () => {
    const scene = new THREE.Scene();
    const lights = createSceneLights({ scene, startView: [0, 2, 6], resources: {} as never, loadCookie: null, bakedLight: () => false, place: () => undefined, shadingChanged: () => undefined, tagBits: new Map(), staticShadows: new StaticShadowRevision() });
    const low = levelLighting(DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low')!);
    expect(low.staticShadowTurnDeg).toBe(0.25);
    // The level first, with no light in the scene; then the scene's sun.
    lights.setLimits({ shadowMapSize: null, staticShadowTurnDeg: low.staticShadowTurnDeg });
    lights.realize({ id: 'sun', components: { light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0.5, -1, 0.4], castShadow: true } } });
    const [light] = scene.children.filter((c): c is THREE.DirectionalLight => (c as THREE.DirectionalLight).isDirectionalLight === true);
    let n = light!.shadow.shadowNode as unknown as { inner?: unknown; schedule?: StaticMapSchedule };
    while (n.schedule === undefined && n.inner !== undefined) n = n.inner as typeof n;
    const schedule = n.schedule!;
    const point = new THREE.Vector3(12, 3, -40);
    const dir = new THREE.Vector3();
    let draws = 0;
    const frames = 300;
    for (let i = 0; i <= frames; i += 1) {
      const a = THREE.MathUtils.degToRad(30 + i * 0.1);
      dir.set(Math.cos(a), -Math.sin(a), 0);
      schedule.follow(point, dir, 8);
      if (schedule.pending) {
        draws += 1;
        schedule.drawn();
      }
    }
    // The first draw, then one every third frame (a turn of more than 0.25°), not one every frame (medium's 0.05°).
    expect(draws).toBe(1 + frames / 3);
    lights.dispose();
  });
});

describe('room-bound lights', () => {
  it('stay the same layered lights when the rooms go and come back', () => {
    const placed = new Map<string, THREE.Light>();
    const lights = createSceneLights({
      scene: new THREE.Scene(),
      startView: [0, 2, 6],
      resources: {} as never,
      loadCookie: null,
      bakedLight: () => false,
      place: (id, light) => void placed.set(id, light),
      shadingChanged: () => undefined,
      tagBits: new Map(),
      staticShadows: null,
    });
    lights.realize({ id: 'lamp', components: { light: { type: 'point', color: '#ffffff', intensity: 1, range: 4 } } });
    lights.select(() => 0, new Set());
    expect(isLayeredLight(placed.get('lamp'))).toBe(false);
    lights.setRoomLights(true);
    const layered = placed.get('lamp')!;
    expect(isLayeredLight(layered)).toBe(true);
    lights.setRoomLights(false);
    lights.setRoomLights(true);
    expect(placed.get('lamp'), 'not realized again').toBe(layered);
    // A light realized while there are no rooms any more is layered too (the page had rooms).
    lights.setRoomLights(false);
    lights.realize({ id: 'lamp-2', components: { light: { type: 'spot', color: '#ffffff', intensity: 1, range: 4 } } });
    expect(isLayeredLight(placed.get('lamp-2'))).toBe(true);
    lights.dispose();
  });
});
