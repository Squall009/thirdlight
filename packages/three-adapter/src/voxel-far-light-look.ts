/**
 * What a bake of the far field's light is told of the look shown now (`@thirdlight/voxel` far-light-trace.ts
 * `FarLightLook`), gathered where it is drawn so the bake lights as the picture does: the sun (the key light), the sky
 * and the ambient and hemisphere lights as one probe, every lamp, and each material's far colour and glow.
 */
import * as THREE from 'three';
import { FAR_GLOW_MATERIALS, LIGHT_LAMP_WORDS, type FarGlowPalette, type FarLightLook, type FarPalette } from '@thirdlight/voxel';

import type { ClusterLights } from './cluster-build';
import { isProbeHeld } from './probe-lighting';
import type { SkyProbe } from './surface-probe-sky';
import { SH_E0, SH_E1 } from './surface-probes';
import { keyLight } from './voxel-light-volume';
import { volumeLampSet } from './voxel-light-volume-lamps';

/** Six decimals: a look is sent as text. */
const short = (v: number): number => Math.round(v * 1e6) / 1e6;
const EVERYWHERE = [[[-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity]]] as const;

/** How long the sky's probe stays as it is before it counts as the look's (ms: a preset's sky is made over some frames), and the longest that is waited for. */
const SKY_STILL_MS = 700;
const SKY_WAIT_MS = 15_000;

/** The scene's sky as a probe sees it, once it stops changing (`frame`: draws one). */
export async function settledSky(probe: SkyProbe, renderer: unknown, scene: THREE.Scene, frame: () => Promise<void>): Promise<Float32Array> {
  const t0 = performance.now();
  let version = -1;
  let since = t0;
  for (;;) {
    await frame();
    const now = performance.now();
    probe.update(renderer, scene, now);
    if (probe.version !== version || probe.behind) {
      version = probe.version;
      since = now;
    }
    if ((version > 0 && now - since > SKY_STILL_MS) || now - t0 > SKY_WAIT_MS) return probe.coefficients.slice();
  }
}

/**
 * The look: `sky` is the scene's sky probe (`SkyProbe.coefficients`: the environment and the lights a probe holds; the
 * ambient and hemisphere lights it leaves out are added here, since the bake stands for all of them), `ids` the
 * materials to tell, with their colour in `palette` and their glow.
 */
export function farLightLook(scene: THREE.Scene, sky: ArrayLike<number>, lamps: ClusterLights | null, ids: Iterable<number>, palette: FarPalette, glow: FarGlowPalette): FarLightLook {
  const sh = Array.from({ length: 12 }, (_, i) => sky[i]!);
  for (const o of scene.children) {
    const l = o as THREE.HemisphereLight & { isAmbientLight?: boolean };
    if (!l.visible || isProbeHeld(l) || (l.isAmbientLight !== true && l.isHemisphereLight !== true)) continue;
    const up = l.color.clone().multiplyScalar(l.intensity);
    const down = l.isHemisphereLight === true ? l.groundColor.clone().multiplyScalar(l.intensity) : up;
    [up.r, up.g, up.b].forEach((v, k) => {
      const w = [down.r, down.g, down.b][k]!;
      sh[k]! += (v + w) / 2 / SH_E0;
      sh[3 + k]! += (v - w) / 2 / SH_E1;
    });
  }
  const key = keyLight(scene);
  const sun = key === null || !key.visible || !(key.intensity > 0) ? null : { dir: key.getWorldPosition(new THREE.Vector3()).sub(key.target.getWorldPosition(new THREE.Vector3())).normalize().toArray().map(short), colour: [key.color.r, key.color.g, key.color.b].map((c) => short(c * key.intensity)) };
  const set = volumeLampSet(lamps, EVERYWHERE);
  const materials: Record<string, number[]> = {};
  for (const id of ids) {
    if (id < 1 || id >= FAR_GLOW_MATERIALS) continue;
    materials[id] = [0, 1, 2].map((c) => short(palette[id * 4 + c]! / 255)).concat([0, 1, 2].map((c) => short(glow[id * 3 + c]!)));
  }
  return { sun: sun as FarLightLook['sun'], sky: sh.map(short), lamps: Array.from(set.data.subarray(0, set.count * LIGHT_LAMP_WORDS), short), materials };
}
