/**
 * How much a probe counts in the interpolation, by validity (baked and live
 * probes alike): a probe moved out of geometry saw its light from up to half
 * a spacing away (maybe the other side of a thin wall), one filled from its
 * neighbours inside geometry is only a fallback where no valid probe is
 * near. Pure.
 */
import { PROBE_FILLED, PROBE_MOVED } from '@thirdlight/project-model';

import type { ScalarOps } from '@thirdlight/shared';

export const PROBE_WEIGHT_VALID = 1;
export const PROBE_WEIGHT_MOVED = 0.5;
export const PROBE_WEIGHT_FILLED = 1 / 64;

/** A probe's weight from its validity. */
export function probeWeight(validity: number): number {
  return validity === PROBE_FILLED ? PROBE_WEIGHT_FILLED : validity === PROBE_MOVED ? PROBE_WEIGHT_MOVED : PROBE_WEIGHT_VALID;
}

/** A live probe's validity in its tile when it is never lit (dropped inside geometry, or a brick's probe standing in a room): no weight, and the debug view leaves it out. */
export const PROBE_NEVER_LIT = -1;

/**
 * How much of a surface's ambient the probes round it may replace, by their interpolated weight there: all of it from
 * a filled probe's weight up, none where none of them is lit yet (live probes just placed hold no light: read as they
 * are they would be black, not dim, so the flat ambient stays until their light comes in).
 */
export function probeLitShare<F, B>(o: ScalarOps<F, B>, weight: F): F {
  return o.min(o.n(1), o.max(o.n(0), o.div(weight, o.n(PROBE_WEIGHT_FILLED))));
}
