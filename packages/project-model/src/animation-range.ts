/**
 * How far from a player animators run in every step of the simulation: the
 * project setting `animation_range_m`, measured along the ground from each
 * player character and from what each view looks from, as the bumping range is
 * (`bump-range.ts`).
 *
 * Farther away an animator runs a few times a second, and whoever draws it
 * plays its clips on in between. All that is seen of it is that what somebody
 * does next begins up to a quarter of a second later. 60 m: on a screen of 1080
 * lines with a 50° view a person there is 35 pixels tall. What is larger is
 * seen from farther away, and its range is longer in proportion.
 *
 * Who takes part in bumping has their animators run in every step whatever
 * this says: a bump is felt when it happens.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';

export const ANIMATION_RANGE_KEY = 'animation_range_m';
export const ANIMATION_RANGE_DEFAULT = 60;
export const ANIMATION_RANGE_MIN = 10;
export const ANIMATION_RANGE_MAX = 10_000;
/** m: the largest side of what the range is said for: a person, arms held out. Twice as large, twice as far. */
export const ANIMATION_RANGE_SIZE = 2;

/** m: a project's animation range (its settings' `animation_range_m`, else the default). */
export function animationRangeOf(settings: unknown): number {
  const v = isPlainObject(settings) ? settings[ANIMATION_RANGE_KEY] : undefined;
  return typeof v === 'number' && v >= ANIMATION_RANGE_MIN && v <= ANIMATION_RANGE_MAX ? v : ANIMATION_RANGE_DEFAULT;
}
