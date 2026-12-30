/**
 * The sky as it is seen: one sky is the base, the others of a fade are laid over it, and what was drawn for a sky goes
 * on being drawn until the next one can be. Drawn here is what three would draw: each mesh of the scene, or, while its
 * program is not there, the meshes it names to stand in for it (`first-draws.ts`).
 */
import * as THREE from 'three';
import { uniform } from 'three/tsl';
import { describe, expect, it, vi } from 'vitest';

import { cubeRenderer } from './cube-renderer-fixture';
import type { SkyLike } from './environment';
import { EnvironmentSky, type SkyShare } from './environment-sky';
import { STAND_INS_KEY } from './first-draws';

const DUSK: SkyLike = { mode: 'gradient', topColor: '#402060' };
const DAWN: SkyLike = { mode: 'gradient', topColor: '#ff8040' };
const DAY: SkyLike = { mode: 'procedural', turbidity: 6, sunFromLight: false, sunElevation: 30 };
const COLOUR: SkyLike = { mode: 'color', color: '#4080ff' };
const PANO: SkyLike = { mode: 'texture', texture: 'pano', intensity: 0.8, rotation: 90 };
const alone = (sky: SkyLike | null): SkyShare[] => [{ sky, weight: 1 }];
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** The colour of a gradient's top, or what a dome shows. */
const nameOf = (m: THREE.Mesh): string => {
  const material = m.material as THREE.MeshBasicMaterial;
  const u = material.userData as { skyUniforms?: { top: { value: THREE.Color } }; skyImage?: { value: THREE.Texture } };
  if ((m as { isSkyMesh?: boolean }).isSkyMesh === true) return 'day';
  if (u.skyUniforms !== undefined) return `#${u.skyUniforms.top.value.getHexString()}`;
  return u.skyImage !== undefined ? 'picture' : `#${material.color.getHexString()}`;
};

function sky(options: { webgpu?: boolean; own?: THREE.Color } = {}) {
  const r = cubeRenderer();
  if (options.webgpu === false) Object.assign(r.renderer, { backend: {} });
  const scene = new THREE.Scene();
  scene.background = options.own ?? null;
  let shown = false;
  const turns = { stamp: 0, over: (n: number) => n !== Number.POSITIVE_INFINITY || !shown, retire: (dispose: () => void) => dispose() };
  const s = new EnvironmentSky({
    renderer: r.renderer as never,
    scene,
    drift: uniform(new THREE.Vector2()),
    loadTexture: async (id) => (id === 'missing' ? null : new THREE.Texture({ width: 4096, height: 2048 } as never)),
    ahead: { turns, toCome: () => [] },
  });
  /** Materials (and three's for a picture behind the scene) whose program is there. */
  const programs = new Set<unknown>();
  let now = 0;
  /** A frame: what is drawn of the sky, from the back (`builds`: programs asked for in it are there with the next one). */
  const frame = (builds = true): { seen: string[]; more: boolean } => {
    const more = s.frame((now += 16));
    const asked: unknown[] = [];
    const seen: string[] = [];
    const drawInstead = (o: { userData: Record<string, unknown> }): void => {
      for (const m of (o.userData[STAND_INS_KEY] as (() => THREE.Mesh[]) | undefined)?.() ?? []) seen.push(`${nameOf(m)} ${(m.material as THREE.Material).opacity}`);
    };
    const bg = scene.background as (THREE.Color & THREE.Texture) | null;
    if (bg?.isColor === true) seen.push(`behind #${bg.getHexString()}`);
    else if (bg !== null) {
      if (programs.has(bg)) seen.push('behind picture');
      else {
        asked.push(bg);
        drawInstead(scene);
      }
    }
    const domes = scene.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true && o.visible);
    domes.sort((a, b) => Number((a.material as THREE.Material).transparent) - Number((b.material as THREE.Material).transparent) || a.renderOrder - b.renderOrder);
    for (const m of domes) {
      if (programs.has(m.material)) seen.push(`${nameOf(m)} ${(m.material as THREE.Material).opacity}`);
      else {
        asked.push(m.material);
        drawInstead(m);
      }
    }
    s.frameDrawn();
    shown = true;
    if (builds) for (const a of asked) programs.add(a);
    return { seen, more };
  };
  return { ...r, sky: s, scene, frame };
}

describe('the sky', () => {
  it('of another kind is drawn once it can be, and until then the one before it', () => {
    const t = sky();
    t.sky.show(alone(DUSK));
    t.frame();
    expect(t.frame().seen).toEqual(['#402060 1']);
    const dusk = t.scene.children[0];
    t.sky.show(alone(DAY));
    for (let i = 0; i < 3; i += 1) expect(t.frame(false)).toEqual({ seen: ['#402060 1'], more: true });
    t.frame();
    expect(t.frame().seen).toEqual(['day 1']);
    expect(t.scene.children).toHaveLength(1);
    // The one that left waits with its program for the next sky of its kind.
    t.sky.show(alone(DAWN));
    expect(t.frame().seen).toEqual(['#ff8040 1']);
    expect(t.scene.children).toEqual([dusk]);
  });

  it('is also drawn as one that fades in while a game\'s shaders are recorded', async () => {
    vi.stubGlobal('location', { search: '?everyShader=on' });
    try {
      const { sky: s, frame } = sky();
      s.show(alone(PANO));
      await settled();
      for (let i = 0; i < 12; i += 1) frame();
      expect(frame().seen).toEqual(['behind #808080', 'picture 0.6']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('of the same kind takes its new numbers in place', () => {
    const t = sky();
    t.sky.show(alone(DUSK));
    t.frame();
    const [dome] = t.scene.children;
    t.sky.show(alone(DAWN));
    expect(t.frame().seen).toEqual(['#ff8040 1']);
    expect(t.scene.children).toEqual([dome]);
  });

  it('that fades into others is drawn below them, each over what is below it as strong as its share of the weights so far', () => {
    const t = sky();
    t.sky.show(alone(DUSK));
    t.frame();
    const fade = [
      { sky: DUSK, weight: 0.5 },
      { sky: DAY, weight: 0.3 },
      { sky: COLOUR, weight: 0.2 },
    ];
    t.sky.show(fade);
    expect(t.frame().seen, 'what is new has no program yet').toEqual(['#402060 1']);
    expect(t.frame().seen).toEqual(['#402060 1', `day ${0.3 / 0.8}`, '#4080ff 0.2']);
    // The mix is the weighted mean of the three.
    const [, day, colour] = [1, 0.3 / 0.8, 0.2];
    expect([(1 - day!) * (1 - colour!), day! * (1 - colour!), colour!].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([0.5, 0.3, 0.2]);
    // At its end the last one is alone, and the domes of the fade stand in for it until it is drawn whole.
    t.sky.show(alone(DAY));
    expect(t.frame().seen[0]).toBe('#402060 1');
    expect(t.frame().seen).toEqual(['day 1']);
    expect(t.scene.children).toHaveLength(1);
  });

  it('in a colour is what the frame is cleared to, and stays behind a dome that is not drawn yet', () => {
    const t = sky();
    t.sky.show(alone(COLOUR));
    expect(t.frame().seen).toEqual(['behind #4080ff']);
    expect(t.scene.children).toHaveLength(0);
    t.sky.show(alone({ ...COLOUR, color: '#103050' }));
    expect(t.frame().seen).toEqual(['behind #103050']);
    t.sky.show(alone(DAY));
    expect(t.frame(false).seen).toEqual(['behind #103050']);
    expect(t.frame().seen).toEqual(['behind #103050']);
    t.frame();
    expect(t.frame().seen).toEqual(['day 1']);
    // Back to a colour: there with the frame that clears to it.
    t.sky.show(alone(COLOUR));
    expect(t.frame().seen).toEqual(['behind #4080ff']);
    expect(t.scene.children).toHaveLength(0);
  });

  it('of a picture is laid over the one before it once it is loaded, and goes behind the scene once its cube is whole and can be drawn', async () => {
    const t = sky();
    t.sky.show(alone(DAY));
    t.frame();
    t.sky.show(alone(PANO));
    expect(t.frame().seen).toEqual(['day 1']);
    await settled();
    const ways: string[] = [];
    let frames = 0;
    while (ways.at(-1) !== 'behind picture' && (frames += 1) < 60) {
      const way = t.frame().seen.join(' + ');
      if (way !== ways.at(-1)) ways.push(way);
    }
    expect(ways).toEqual(['day 1', 'day 1 + picture 1', 'behind picture']);
    // Six faces, one a frame.
    expect(frames).toBeGreaterThanOrEqual(6);
    expect(t.scene.children).toHaveLength(0);
    expect(t.scene.userData[STAND_INS_KEY]).toBeUndefined();
    expect([t.scene.backgroundIntensity, t.scene.backgroundRotation.y]).toEqual([0.8, expect.closeTo(Math.PI / 2, 6)]);
    // And back: the picture is behind the dome that is on its way.
    t.sky.show(alone(DUSK));
    expect(t.frame().seen).toEqual(['behind picture']);
    t.frame();
    expect(t.frame().seen).toEqual(['#402060 1']);
    expect(t.scene.background).toBeNull();
  });

  it('a look does not have, or whose picture cannot be read, is the background the scene came with', async () => {
    const own = new THREE.Color('#112233');
    const t = sky({ own });
    t.sky.show(alone(null));
    expect(t.frame().seen).toEqual(['behind #112233']);
    t.sky.show(alone(DAY));
    t.frame();
    t.frame();
    t.sky.show(alone({ mode: 'texture', texture: 'missing' }));
    expect(t.frame().seen).toEqual(['day 1']);
    await settled();
    expect(t.frame().seen).toEqual(['behind #112233']);
    t.sky.show(alone(DUSK));
    t.frame();
    t.sky.dispose();
    expect([t.scene.background, t.scene.children.length, t.scene.environment]).toEqual([own, 0, null]);
  });

  it('that follows the sun moves with it, in place, and one that does not has its light made once', () => {
    const t = sky();
    const following: SkyLike = { mode: 'procedural', turbidity: 6 };
    t.sky.setKeyLight([0, -1, -1]);
    t.sky.show(alone(following));
    t.frame();
    const [dome] = t.scene.children;
    const rounded = (v: THREE.Vector3): number[] => v.toArray().map((n) => Math.round(n * 1000) / 1000 + 0);
    const sunOf = (): number[] => rounded((dome as unknown as { sunPosition: { value: THREE.Vector3 } }).sunPosition.value);
    expect(sunOf()).toEqual([0, 0.707, 0.707]);
    expect(rounded(t.sky.towardSun()!.normalize())).toEqual([0, 0.707, 0.707]);
    t.sky.setKeyLight([0, -1, 0]);
    for (let i = 0; i < 200; i += 1) t.frame();
    expect(sunOf()).toEqual([0, 1, 0]);
    expect(t.scene.children).toEqual([dome]);
    expect(t.sky.remadeLights).toBe(1);
    // Its own sun, or none: whatever the key light does.
    for (const still of [DAY, DUSK]) {
      t.sky.show(alone(still));
      for (let i = 0; i < 100; i += 1) t.frame();
      const made = t.draws.length;
      for (let i = 0; i < 100; i += 1) {
        t.sky.setKeyLight([Math.sin(i / 50), -Math.cos(i / 50), 0]);
        t.frame();
      }
      expect(t.draws.length).toBe(made);
    }
  });

  it('is there with its light at once where nothing is made beside the frames', async () => {
    const t = sky({ webgpu: false });
    t.sky.show(alone(DAY));
    expect(t.sky.frame(0)).toBe(true);
    expect(t.draws).toHaveLength(42);
    expect([t.scene.environment !== null, t.scene.environmentIntensity]).toEqual([true, 1]);
  });
});
