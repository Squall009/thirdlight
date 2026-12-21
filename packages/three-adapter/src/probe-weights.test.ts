/**
 * What a surface takes from the probes round it by whether they are lit: probes just placed hold no light, and read as
 * light they drew a city black until their turn to be lit came. The lit programs run the same steps
 * (probe-lighting.ts), checked in the WGSL they build.
 */
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { ProbeLighting, registerProbeLighting } from './probe-lighting';
import { PROBE_WEIGHT_FILLED, PROBE_WEIGHT_MOVED, PROBE_WEIGHT_VALID, probeLitShare } from './probe-weights';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';

describe('the light a surface takes from probes', () => {
  it('is none where no probe round it is lit, all of it from a filled probe up, and never jumps between', () => {
    const share = (w: number): number => probeLitShare(CPU_SCALAR_OPS, w);
    expect(share(0)).toBe(0);
    for (const w of [PROBE_WEIGHT_FILLED, PROBE_WEIGHT_MOVED, PROBE_WEIGHT_VALID]) expect(share(w)).toBe(1);
    expect(share(PROBE_WEIGHT_FILLED / 2)).toBeCloseTo(0.5);
  });

  it('a lit program scales the probes\' part by it', () => {
    const renderer = wgslRenderer();
    registerProbeLighting(renderer as never);
    const scene = litScene();
    scene.add(new ProbeLighting());
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshStandardMaterial());
    scene.add(mesh);
    const wgsl = wgslOf(renderer, scene, mesh) as string;
    expect(wgsl).toMatch(/tlProbeWeight = \( tlProbeWeight \* min\( 1\.0, max\( 0\.0, \( \w+\.w \/ 0\.015625 \) \) \) \)/);
  });
});
