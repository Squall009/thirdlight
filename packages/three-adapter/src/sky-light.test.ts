/**
 * The light of a sky: three's own light map, made a few draws a frame beside the one the scene is lit by, and in it
 * whole from one frame to the next. The maps are three's generator's, on a renderer that keeps what each texel was
 * drawn with (`cube-renderer-fixture.ts`): a map made in slices holds what one made at once does.
 */
import * as THREE from 'three';
import { uniform } from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { cubeRenderer } from './cube-renderer-fixture';
import type { SkyLike } from './environment';
import { SkyLight, type SkySource } from './sky-light';
import { isSkyLightDue } from './surface-probe-sky';

const DAY: SkyLike = { mode: 'procedural', turbidity: 6, sunFromLight: false, sunElevation: 30 };
const DUSK: SkyLike = { mode: 'gradient', topColor: '#402060', horizonColor: '#ff8040', bottomColor: '#201010' };
const NIGHT: SkyLike = { mode: 'gradient', topColor: '#000010', horizonColor: '#101030', bottomColor: '#000000' };
const COLOUR: SkyLike = { mode: 'color', color: '#4080ff' };
const from = (sky: SkyLike | null, picture: THREE.Texture | null = null): SkySource => ({ sky, picture });

/** A sky's picture `width` wide. */
function pictureOf(width: number): THREE.Texture {
  const t = new THREE.Texture({ width, height: width / 2 } as never);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.uuid = `a picture ${width} wide`;
  return t;
}
const PICTURE: SkyLike = { mode: 'texture', texture: 'pano' };

/** What a frame may read for it: one face of the second level, each texel 256 times. */
const FRAME_READS = 128 * 128 * 256;
/** The reads of one texel of a draw. */
const READS: Readonly<Record<string, number>> = { PMREM_integration: 768, PMREM_equirect: 4, '': 16 };
const readsOf = (d: { material: string; level: number; texels: number }): number => d.texels * (d.material === 'PMREM_ggx' ? (d.level === 0 ? 1 : 256) : (READS[d.material] ?? 16));

/** The scene's turns (`lighting-turns.ts`): `shown` false while nothing is on the screen, `turning` while some draws have the programs before. */
function turns() {
  const t = {
    stamp: 0,
    overAt: 0,
    shown: true,
    turning: false,
    waiting: [] as (() => void)[],
    over: (n: number): boolean => t.overAt > n || !t.shown,
    retire: (dispose: () => void): void => void t.waiting.push(dispose),
    drawn(): void {
      t.stamp += 1;
      if (!t.turning) t.overAt = t.stamp;
    },
  };
  return t;
}

function lit(options: { toCome?: readonly { sky?: SkyLike }[] } = {}) {
  const r = cubeRenderer();
  const scene = new THREE.Scene();
  const t = turns();
  const light = new SkyLight({ renderer: r.renderer as never, scene, drift: uniform(new THREE.Vector2()), turns: t, now: () => 0, ...(options.toCome !== undefined ? { toCome: () => options.toCome! } : {}) });
  let now = 0;
  const frame = (room: 'whole' | 'some' | 'later' = 'some'): boolean => {
    // All of it at once is what a frame is asked for with nothing on the screen (`environment-sky.ts`).
    t.shown = room !== 'whole';
    const more = light.frame((now += 16), room);
    t.drawn();
    return more;
  };
  /** Frames drawn until nothing is to come: how many, and what each of them read for it. */
  const until = (): { frames: number; reads: number[] } => {
    const reads: number[] = [];
    for (let more = true; more && reads.length < 2_000; ) {
      const before = r.draws.length;
      more = frame();
      reads.push(r.draws.slice(before).reduce((n, d) => n + readsOf(d), 0));
    }
    return { frames: reads.length, reads };
  };
  const holds = (): string => r.holds(scene.environment!);
  return { ...r, light, scene, turns: t, frame, until, lights: holds };
}

/** What a map of `s` made at once holds. */
function atOnce(s: SkySource): string {
  const one = lit();
  one.light.follow(s, null, null);
  one.frame('whole');
  return one.lights();
}

describe('the light of a sky', () => {
  it('is made at once where nothing is on the screen, and a few draws a frame where something is, into one texture', () => {
    const l = lit();
    l.light.follow(from(DUSK), null, null);
    expect(l.frame('whole')).toBe(false);
    expect(l.draws).toHaveLength(42);
    const texture = l.scene.environment;
    expect(texture).not.toBeNull();
    expect(l.scene.environmentIntensity).toBe(1);
    l.draws.length = 0;
    // Another sky: the scene is lit as it was until the new light is whole, then by it, in a map that is still the same.
    l.light.follow(from(DAY), null, null);
    const seen = new Set<string>();
    let most = 0;
    let frames = 0;
    for (let more = true; more; frames += 1) {
      const before = l.draws.length;
      more = l.frame();
      most = Math.max(most, l.draws.slice(before).reduce((n, d) => n + readsOf(d), 0));
      seen.add(l.lights());
      expect(l.scene.environment).toBe(texture);
      expect(l.scene.environmentIntensity).toBe(1);
    }
    expect([...seen]).toEqual([atOnce(from(DUSK)), atOnce(from(DAY))]);
    expect(l.draws).toHaveLength(42);
    expect(most).toBeLessThanOrEqual(FRAME_READS);
    expect(frames).toBeGreaterThan(8);
    l.light.dispose();
    expect(l.scene.environment).toBeNull();
  });

  it("is made of a picture's sky in squares, a large one's over a second, and holds what one made at once does", () => {
    for (const width of [1024, 4096]) {
      const picture = pictureOf(width);
      const l = lit();
      l.light.follow(from(PICTURE, picture), null, null);
      const { frames, reads } = l.until();
      expect(l.lights()).toBe(atOnce(from(PICTURE, picture)));
      // A sixtieth of a large one is more than a frame's reads: it is what bounds its frames.
      const all = reads.reduce((a, b) => a + b, 0);
      expect(Math.max(...reads)).toBeLessThanOrEqual(Math.max(FRAME_READS, all / 60 + 1));
      expect(frames).toBeLessThan(width === 1024 ? 30 : 110);
    }
  });

  it('is due from the time a sky is wanted until the scene is lit by it, also while its picture loads', () => {
    const l = lit();
    l.light.follow(from(PICTURE), null, null);
    for (let n = 0; n < 20; n += 1) l.frame();
    expect(isSkyLightDue(l.scene)).toBe(true);
    l.light.follow(from(PICTURE, pictureOf(1024)), null, null);
    l.frame();
    expect(isSkyLightDue(l.scene)).toBe(true);
    l.until();
    expect([isSkyLightDue(l.scene), l.scene.environmentIntensity]).toEqual([false, 1]);
    // Another sky is due while the scene is still lit by the one before; a colour's is its own light.
    l.light.follow(from(DAY), null, null);
    l.frame();
    expect(isSkyLightDue(l.scene)).toBe(true);
    l.light.follow(from(COLOUR), null, null);
    l.frame();
    expect(isSkyLightDue(l.scene)).toBe(false);
  });

  it('is made ahead for the sky that gains while two fade, and is there in the frame that sky is the heavier one', () => {
    const l = lit();
    l.light.follow(from(DUSK), null, null);
    l.frame('whole');
    const texture = l.scene.environment;
    l.draws.length = 0;
    // The first half of the fade.
    l.light.follow(from(DUSK), from(DAY), null);
    l.until();
    expect(l.draws).toHaveLength(42);
    expect(l.lights()).toBe(atOnce(from(DUSK)));
    // The second one: nothing is left to draw.
    l.light.follow(from(DAY), null, null);
    expect(l.frame()).toBe(false);
    expect(l.draws).toHaveLength(42);
    expect(l.lights()).toBe(atOnce(from(DAY)));
    expect(l.scene.environment).toBe(texture);
  });

  it('is not made for a sky that turns back before it lights the scene', () => {
    const l = lit();
    l.light.follow(from(DUSK), null, null);
    l.frame('whole');
    l.light.follow(from(DUSK), from(DAY), null);
    l.frame();
    l.draws.length = 0;
    l.light.follow(from(DUSK), null, null);
    expect(l.frame()).toBe(false);
    expect(l.draws).toHaveLength(0);
    expect(l.lights()).toBe(atOnce(from(DUSK)));
  });

  it('is made again as its sky moves, against the numbers it was made with, at most every 30th frame', () => {
    const l = lit();
    l.light.follow(from(DAY), null, null);
    l.frame('whole');
    l.draws.length = 0;
    // The sun sets an eighth of a degree a frame.
    let frames = 0;
    for (; frames < 240; frames += 1) {
      l.light.follow(from({ ...DAY, sunElevation: 30 - frames / 8 }), null, null);
      l.frame();
    }
    expect(l.draws.length / 42).toBeGreaterThan(6);
    expect(l.draws.length / 42).toBeLessThanOrEqual(frames / 30);
    l.until();
    expect(l.light.remade).toBeGreaterThanOrEqual(7);
    // The last one is of the sky as it stands.
    expect(l.lights()).toBe(atOnce(from({ ...DAY, sunElevation: 30 - 239 / 8 })));
    // Under what its light shows: none.
    l.draws.length = 0;
    l.light.follow(from({ ...DAY, sunElevation: 30 - 239 / 8 + 0.2 }), null, null);
    for (let i = 0; i < 60; i += 1) expect(l.frame()).toBe(false);
    expect(l.draws).toHaveLength(0);
  });

  it('stays in the programs, dark, while the look has a colour or no sky, and is there from the start where a look to come has one', () => {
    const l = lit({ toCome: [{ sky: DAY }] });
    l.light.follow(from(COLOUR), null, null);
    l.frame('whole');
    const texture = l.scene.environment;
    expect(texture).not.toBeNull();
    expect(l.scene.environmentIntensity).toBe(0);
    l.light.follow(from(DAY), null, null);
    let dark = 0;
    while (l.frame()) {
      expect(l.scene.environment).toBe(texture);
      dark += l.scene.environmentIntensity === 0 ? 1 : 0;
    }
    expect(dark, 'dark until its light is whole').toBeGreaterThan(5);
    expect(l.scene.environmentIntensity).toBe(1);
    expect(l.lights()).toBe(atOnce(from(DAY)));
    l.light.follow(from(null), null, null);
    l.frame();
    expect([l.scene.environment === texture, l.scene.environmentIntensity]).toEqual([true, 0]);
    // Back again: the map still holds it.
    l.draws.length = 0;
    l.light.follow(from({ ...DAY, environmentIntensity: 0.6 }), null, null);
    l.frame();
    expect([l.scene.environmentIntensity, l.draws.length]).toEqual([0.6, 0]);
  });

  it("gives way to a picture's of another size, which is let go only once nothing is drawn with it", () => {
    const l = lit();
    l.light.follow(from({ ...DAY, environmentIntensity: 0.5 }), null, null);
    l.frame('whole');
    const plain = l.scene.environment;
    let gone = 0;
    l.draws.find((d) => d.target.texture === plain)!.target.addEventListener('dispose', () => (gone += 1));
    const picture = pictureOf(2048);
    l.turns.turning = true;
    l.light.follow(from({ ...PICTURE, environmentIntensity: 2 }, picture), null, null);
    for (let i = 0; l.scene.environment === plain && i < 200; i += 1) l.frame();
    expect(l.lights()).toBe(atOnce(from(PICTURE, picture)));
    // Draws of both maps are on the screen: at the lower of the two strengths, so none flares up.
    expect(l.scene.environmentIntensity).toBe(0.5);
    expect(l.frame()).toBe(true);
    expect([l.turns.waiting.length, gone]).toEqual([1, 0]);
    l.turns.turning = false;
    l.frame();
    l.frame();
    expect(l.scene.environmentIntensity).toBe(2);
    l.turns.waiting[0]!();
    expect(gone).toBe(1);
  });

  it('waits for a picture that is on its way, and then takes it', () => {
    const l = lit();
    l.light.follow(from(NIGHT), null, null);
    l.frame('whole');
    l.draws.length = 0;
    l.light.follow(from(PICTURE), null, null);
    for (let i = 0; i < 20; i += 1) l.frame();
    expect(l.draws).toHaveLength(0);
    expect(l.lights()).toBe(atOnce(from(NIGHT)));
    const picture = pictureOf(1024);
    l.light.follow(from(PICTURE, picture), null, null);
    l.until();
    expect(l.lights()).toBe(atOnce(from(PICTURE, picture)));
  });

  it("is a picture's own size from the start where the look to come has one, so the programs built before it comes stay", () => {
    const l = lit({ toCome: [{ sky: DAY }, { sky: PICTURE }] });
    l.light.follow(from(COLOUR), null, null);
    l.frame('whole');
    const { environment } = l.scene;
    const picture = pictureOf(4096);
    l.light.follow(from(PICTURE), null, null);
    l.frame('whole');
    expect(l.scene.environment).toBe(environment);
    l.light.follow(from(PICTURE, picture), null, null);
    l.frame('whole');
    expect(l.scene.environment).toBe(environment);
    expect(l.scene.environmentIntensity).toBe(1);
    expect(l.lights()).toBe(atOnce(from(PICTURE, picture)));
    // A sky that is no picture is not made larger for one that may come.
    const plain = lit({ toCome: [{ sky: PICTURE }] });
    plain.light.follow(from(DAY), null, null);
    plain.frame('later');
    const own = plain.scene.environment;
    plain.until();
    expect(plain.scene.environment).toBe(own);
  });

  it('is there with a picture that is held for its programs, and gives a frame that has none to spare nothing to do', () => {
    const l = lit();
    l.light.follow(from(DUSK), null, null);
    l.frame('whole');
    l.draws.length = 0;
    l.light.follow(from(DAY), null, null);
    for (let i = 0; i < 5; i += 1) expect(l.frame('later')).toBe(true);
    expect(l.draws).toHaveLength(0);
    l.frame();
    l.light.settle(1_000);
    expect(l.lights()).toBe(atOnce(from(DAY)));
  });

  it('that cannot be made leaves the scene the light it has, and is not tried again each frame', () => {
    const l = lit();
    l.light.follow(from(DUSK), null, null);
    l.frame('whole');
    const before = l.lights();
    const { render } = l.renderer;
    let tries = 0;
    l.renderer.render = () => {
      tries += 1;
      throw new Error('the device is gone');
    };
    l.light.follow(from(DAY), null, null);
    expect(() => l.frame()).toThrow('the device is gone');
    for (let i = 0; i < 40; i += 1) l.frame();
    expect(tries).toBe(1);
    expect(l.lights()).toBe(before);
    l.renderer.render = render;
    l.light.follow(from(NIGHT), null, null);
    l.until();
    expect(l.lights()).toBe(atOnce(from(NIGHT)));
  });
});
