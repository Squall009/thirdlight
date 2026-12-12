/**
 * How dabs combine in one height layer's sample (delta, target, weight):
 * the column's effective height is lerp(h, target, weight) + delta (h the
 * composite's height under the layer).
 *
 * - A **flatten** of strength s sets weight′ = w + (1 − w)·s, target′ the
 *   mean of the old target and the dab's weighted by w and (1 − w)·s, and
 *   scales delta by (1 − s): a whole flatten holds its target whatever the
 *   ground under it does.
 * - **Raise** and **lower** add to delta.
 * - **Smooth** adds the delta that smooths the composite as it was at the
 *   stroke (the caller computes it from the ground it reads then), so it
 *   goes stale when the ground under it changes later; a fresh smooth fixes
 *   it.
 *
 * Weights are kept as bytes (0 … 255), heights in whole height steps; every
 * result is exactly rounded, so the same dabs give the same bytes anywhere.
 */

/** One column's height sample. */
export interface HeightSample {
  readonly delta: number;
  readonly target: number;
  readonly weight: number;
}

const DELTA_MIN = -0x8000;
const DELTA_MAX = 0x7fff;
const clampDelta = (d: number): number => Math.min(DELTA_MAX, Math.max(DELTA_MIN, d));

/** A flatten dab toward `target` (height steps) at strength `s` (0 … 1, already times the dab's coverage). */
export function flattenSample(at: HeightSample, target: number, s: number): HeightSample {
  if (!(s >= 0 && s <= 1)) throw new RangeError('a flatten strength is 0 … 1');
  const w = at.weight / 255;
  const add = (1 - w) * s;
  const w2 = w + add;
  const weight = Math.round(w2 * 255);
  const mean = w2 === 0 ? target : (at.target * w + target * add) / w2;
  return { delta: Math.round(at.delta * (1 - s)), target: Math.round(mean), weight };
}

/** A raise (positive) or lower (negative) of `steps` height steps added to delta. */
export function raiseSample(at: HeightSample, steps: number): HeightSample {
  return { ...at, delta: clampDelta(at.delta + Math.round(steps)) };
}

/** The height a sample gives over ground at `h` (height steps), before a mask: lerp(h, target, weight) + delta. */
export function sampleHeight(at: HeightSample, h: number): number {
  return h + Math.round(((at.target - h) * at.weight) / 255) + at.delta;
}
