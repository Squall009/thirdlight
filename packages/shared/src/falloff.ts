/**
 * The ramps the engine's CPU light and fade arithmetic share with its shaders: a CPU twin that keeps its own copy
 * drifts from the others and from the GPU program it stands for.
 */

/** WGSL's and GLSL's `smoothstep`: `x` clamped between the edges, eased (Hermite); equal edges step at them. */
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = e1 === e0 ? (x < e0 ? 0 : 1) : Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * three's distance attenuation of a lamp on numbers (its `getDistanceAttenuation`): `1 / max(d^decay, 0.01)`, windowed
 * to none at `cutoff` (0: unbounded) by `(1 − (d/cutoff)⁴)²`.
 */
export function distanceAttenuation(d: number, cutoff: number, decay: number): number {
  const falloff = 1 / Math.max(Math.pow(d, decay), 0.01);
  if (!(cutoff > 0)) return falloff;
  const r = d / cutoff;
  const win = Math.min(1, Math.max(0, 1 - r * r * r * r));
  return falloff * win * win;
}
