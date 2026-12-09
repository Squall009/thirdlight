/**
 * The ramps the engine's CPU light and fade arithmetic share with its shaders: a CPU twin that keeps its own copy
 * drifts from the others and from the GPU program it stands for.
 */
import { CPU_SCALAR_OPS, type ScalarOps } from './scalar-ops';

/** WGSL's and GLSL's `smoothstep`: `x` clamped between the edges, eased (Hermite); equal edges step at them. */
export function smoothstep(e0: number, e1: number, x: number): number {
  if (e1 === e0) return x < e0 ? 0 : 1;
  return smoothstepSteps(CPU_SCALAR_OPS, e0, e1, x);
}

/**
 * {@link smoothstep} written over {@link ScalarOps}, so a shader's ease and its CPU twin are one set of steps. The edges
 * must differ (a shader's equal edges divide by zero, as WGSL's own does).
 */
export function smoothstepSteps<F, B>(o: ScalarOps<F, B>, e0: F, e1: F, x: F): F {
  const t = o.min(o.max(o.div(o.sub(x, e0), o.sub(e1, e0)), o.n(0)), o.n(1));
  return o.mul(o.mul(t, t), o.sub(o.n(3), o.mul(o.n(2), t)));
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
