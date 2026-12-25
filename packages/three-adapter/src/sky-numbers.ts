/**
 * A sky's numbers: what tells one kind of sky from another, where its sun is, and what its light is made from.
 *
 * Skies of the same kind (a mode, and a picture's files) are one sky whose numbers move: its draws take them as
 * uniforms, and its light is made again only once they have moved far enough to be seen in it.
 */
import * as THREE from 'three';
import { SKY_DEFAULTS } from '@thirdlight/runtime';

import type { SkyLike } from './environment';
import { gradientSkyUniforms, type SkyParams } from './environment-nodes';
import type { PhysicalSky } from './physical-sky';

/** The gradient's colours where a sky gives none (below the horizon a neutral grey: no ground colour is assumed). */
const GRADIENT = { top: '#3d7cd6', horizon: '#bfe3ff', bottom: '#757575' } as const;
/** A colour sky's colour where it gives none. */
export const SKY_COLOR = '#7ec8ff';

/** A sky's structure (its mode and images): skies with the same one blend field by field. */
export function skyStruct(sky: SkyLike): string {
  return sky.mode === 'texture' ? `texture|${sky.texture ?? ''}|${(sky.cube ?? []).join(',')}` : sky.mode;
}

/**
 * How far a blended sky's inputs must move from the ones the
 * image-based lighting was last baked from before it is baked again: a
 * colour channel (0–1, sRGB) by more than `color`, a procedural sky number
 * by more than `relative` of itself, the sun by more than `sunDegrees`.
 * Smaller changes are not visible in diffuse and blurred reflections, and a
 * bake (a cube render and blur passes) is the only costly part of a blend.
 */
export const SKY_REBAKE_THRESHOLD = Object.freeze({ color: 0.01, relative: 0.01, sunDegrees: 0.5 });

/** "#rrggbb" → sRGB 0–1 channels into `out` at `at` (an invalid colour counts as white). */
function srgbInto(hex: string, out: number[], at: number): void {
  const v = /^#[0-9a-fA-F]{6}$/.test(hex) ? parseInt(hex.slice(1), 16) : 0xffffff;
  out[at] = ((v >> 16) & 255) / 255;
  out[at + 1] = ((v >> 8) & 255) / 255;
  out[at + 2] = (v & 255) / 255;
}

/**
 * Whether two skies' bake inputs differ past `SKY_REBAKE_THRESHOLD`
 * (gradient: the three colours as sRGB channels; procedural: turbidity,
 * rayleigh, Mie coefficient and direction, the unit sun direction, then the
 * clouds' coverage and density).
 */
export function skyInputsDiffer(mode: 'gradient' | 'procedural', a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return true;
  if (mode === 'gradient') {
    for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i]! - b[i]!) > SKY_REBAKE_THRESHOLD.color) return true;
    return false;
  }
  for (let i = 0; i < 4; i += 1) {
    const scale = Math.max(Math.abs(a[i]!), Math.abs(b[i]!), 1e-6);
    if (Math.abs(a[i]! - b[i]!) > SKY_REBAKE_THRESHOLD.relative * scale) return true;
  }
  // The clouds' coverage and density (shares, 0–1) as a colour channel is.
  for (let i = 7; i < a.length; i += 1) if (Math.abs(a[i]! - b[i]!) > SKY_REBAKE_THRESHOLD.color) return true;
  const dot = a[4]! * b[4]! + a[5]! * b[5]! + a[6]! * b[6]!;
  return dot < Math.cos(THREE.MathUtils.degToRad(SKY_REBAKE_THRESHOLD.sunDegrees));
}

/** Toward the sun: away from the key light when the sky follows it, else the sky's own elevation and azimuth. */
export function sunDirectionOf(sky: SkyLike, keyLight: readonly [number, number, number] | null): THREE.Vector3 {
  if (sky.sunFromLight !== false && keyLight !== null) return new THREE.Vector3(-keyLight[0], -keyLight[1], -keyLight[2]).normalize();
  const phi = THREE.MathUtils.degToRad(90 - (sky.sunElevation ?? 35));
  const theta = THREE.MathUtils.degToRad(sky.sunAzimuth ?? 160);
  return new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
}

/** A gradient or procedural sky's bake inputs into `out` (see {@link skyInputsDiffer}; none of any other sky). */
export function skyInputs(sky: SkyLike, keyLight: readonly [number, number, number] | null, out: number[]): void {
  out.length = 0;
  if (sky.mode === 'gradient') {
    srgbInto(sky.topColor ?? GRADIENT.top, out, 0);
    srgbInto(sky.horizonColor ?? GRADIENT.horizon, out, 3);
    srgbInto(sky.bottomColor ?? GRADIENT.bottom, out, 6);
  } else if (sky.mode === 'procedural') {
    const sun = sunDirectionOf(sky, keyLight);
    out.push(sky.turbidity ?? 6, sky.rayleigh ?? 1.5, sky.mieCoefficient ?? 0.005, sky.mieDirectionalG ?? 0.8, sun.x, sun.y, sun.z, sky.cloudCoverage ?? SKY_DEFAULTS.cloudCoverage, sky.cloudDensity ?? SKY_DEFAULTS.cloudDensity);
  }
}

/** A physical sky's inputs as the parameters it is made with. */
export function physicalSkyParams(inputs: readonly number[]): SkyParams {
  const [turbidity, rayleigh, mieCoefficient, mieDirectionalG, x, y, z, cloudCoverage, cloudDensity] = inputs as [number, number, number, number, number, number, number, number, number];
  return { turbidity, rayleigh, mieCoefficient, mieDirectionalG, sun: new THREE.Vector3(x, y, z), cloudCoverage, cloudDensity };
}

/** A gradient's or a physical sky's draw takes `inputs` (uniforms: no new program). */
export function setSkyInputs(mesh: THREE.Mesh, inputs: readonly number[]): void {
  const gradient = gradientSkyUniforms(mesh.material as THREE.Material);
  if (gradient !== null) {
    const [top, horizon, bottom] = [gradient.top.value, gradient.horizon.value, gradient.bottom.value];
    [top, horizon, bottom].forEach((c, i) => c.setRGB(inputs[i * 3]!, inputs[i * 3 + 1]!, inputs[i * 3 + 2]!, THREE.SRGBColorSpace));
    return;
  }
  const m = mesh as PhysicalSky;
  m.turbidity.value = inputs[0];
  m.rayleigh.value = inputs[1];
  m.mieCoefficient.value = inputs[2];
  m.mieDirectionalG.value = inputs[3];
  (m.sunPosition.value as THREE.Vector3).set(inputs[4]!, inputs[5]!, inputs[6]!);
  m.cloudCoverage.value = inputs[7];
  m.cloudDensity.value = inputs[8];
}
