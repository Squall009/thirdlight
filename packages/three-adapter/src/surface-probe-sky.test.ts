/**
 * The sky probe looks again when the environment map is baked again in place (the same texture: its render target
 * drawn anew), not only when the look's numbers change: a look switched at once changes the numbers that frame and
 * bakes its sky's light up to a second later, and a probe that projected between the two kept the old sky's light.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { ENVIRONMENT_BAKES_KEY, lightByColour, SKY_CHECK_MS, SkyProbe } from './surface-probe-sky';

/** A renderer that draws nothing and reads back a sky of `level` everywhere (the map as it is now). */
function fakeRenderer(level: () => number): unknown {
  return {
    getRenderTarget: () => null,
    setRenderTarget: () => undefined,
    render: () => undefined,
    readRenderTargetPixelsAsync: async (_t: unknown, _x: number, _y: number, w: number) => new Float32Array(w * 4).map((_, i) => (i % 4 === 3 ? 1 : level())),
  };
}

describe('the sky probe', () => {
  it('projects again when the environment map is baked again in place, with the new light', async () => {
    let sky = 3;
    const renderer = fakeRenderer(() => sky);
    const scene = new THREE.Scene();
    const env = new THREE.Texture();
    scene.environment = env;
    const probe = new SkyProbe();
    let now = 0;
    const look = async (): Promise<void> => {
      probe.update(renderer, scene, now);
      await new Promise((r) => setTimeout(r, 0));
      now += SKY_CHECK_MS + 1;
    };
    await look();
    expect(probe.version).toBe(1);
    const day = probe.coefficients[0]!;
    expect(day).toBeGreaterThan(0);
    // The night look: its numbers at once (the probe projects the old map with them), the map's bake a little later.
    scene.environmentIntensity = 0.5;
    await look();
    expect(probe.version).toBe(2);
    sky = 0.01;
    env.userData[ENVIRONMENT_BAKES_KEY] = 1;
    await look();
    expect(probe.version).toBe(3);
    expect(probe.coefficients[0]!).toBeLessThan(day / 100);
    // Nothing changed since: no projection.
    await look();
    expect(probe.version).toBe(3);
  });

  it('is lit by a colour sky as strong as it is said to be, not by the map of another sky the lit programs keep', async () => {
    const scene = new THREE.Scene();
    scene.environment = new THREE.Texture();
    scene.environmentIntensity = 0;
    scene.background = new THREE.Color(0.5, 0.25, 1);
    const probe = new SkyProbe();
    let now = 0;
    const look = async (): Promise<number[]> => {
      probe.update(fakeRenderer(() => 9), scene, now);
      await new Promise((r) => setTimeout(r, 0));
      now += SKY_CHECK_MS + 1;
      return [...probe.coefficients.slice(0, 3)];
    };
    lightByColour(scene, 1);
    const [r, g, b] = await look();
    expect([g! / r!, b! / r!].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0.5, 2]);
    lightByColour(scene, 0.5);
    expect((await look())[0]! / r!).toBeCloseTo(0.5, 6);
    // The map's sky again: from the map.
    lightByColour(scene, null);
    scene.environmentIntensity = 1;
    const [mr, mg, mb] = await look();
    expect([mg! / mr!, mb! / mr!].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1, 1]);
  });
});
