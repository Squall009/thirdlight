/**
 * How much of something that ends at a distance is gone at a point: whole
 * before the end's last band, thinning across that band, gone at the end and
 * past it. One arithmetic for the CPU (the stamped models' fade, tests) and
 * for shaders (the copies' selection, the kit pieces' material), written over
 * {@link ScalarOps} so a twin cannot drift from what the GPU draws.
 */
import type { ScalarOps } from './scalar-ops';

/**
 * The share gone (0 whole … 1 gone) at `across` metres of something that ends at `end`, the last `share` of `end`
 * thinning linearly (a share of 0 ends it in one step at `end`).
 */
export function endBandGone<F, B>(o: ScalarOps<F, B>, across: F, end: F, share: F): F {
  const one = o.n(1);
  const band = o.max(o.mul(end, share), o.n(1e-6));
  const past = o.min(one, o.max(o.n(0), o.div(o.sub(across, o.sub(end, band)), band)));
  return o.select(o.lt(across, end), past, one);
}
