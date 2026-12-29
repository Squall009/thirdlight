/** What a bake of the far light is told of the sky: only once the sky lights the scene. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { skyLightDue, type SkyProbe } from './surface-probe-sky';
import { settledSky } from './voxel-far-light-look';

/** A probe that sees the scene's `environmentIntensity` as its light, and frames of 100 ms that call `each` with their number. */
function run(scene: THREE.Scene, each: (n: number) => void): { sky: Promise<Float32Array | null>; frames(): number } {
  let now = 0;
  let n = 0;
  const probe = {
    version: 0,
    behind: false,
    coefficients: new Float32Array(12).fill(-1),
    update(_: unknown, s: THREE.Scene): void {
      if (this.coefficients[0] === s.environmentIntensity) return;
      this.coefficients.fill(s.environmentIntensity);
      this.version += 1;
    },
  };
  const frame = (): Promise<void> => {
    now += 100;
    each((n += 1));
    return Promise.resolve();
  };
  return { sky: settledSky(probe as unknown as SkyProbe, null, scene, frame, () => now), frames: () => n };
}

describe('the sky a bake of the far light is told', () => {
  it('is waited for while it does not light the scene yet, however long it stays the same dark one', async () => {
    const scene = new THREE.Scene();
    scene.environmentIntensity = 0;
    skyLightDue(scene, true);
    const r = run(scene, (n) => {
      if (n !== 50) return;
      scene.environmentIntensity = 2;
      skyLightDue(scene, false);
    });
    expect((await r.sky)?.[0]).toBe(2);
    expect(r.frames()).toBeLessThan(70);
  });

  it('is none where its light never comes', async () => {
    const scene = new THREE.Scene();
    skyLightDue(scene, true);
    expect(await run(scene, () => undefined).sky).toBeNull();
  });
});
