/**
 * How far from a player people, animals and loose objects still bump into each
 * other: the project setting `bump_range_m`, measured along the ground from
 * each player character and from what each view looks from.
 *
 * It is what makes a crowd cost what is near instead of what the level holds,
 * so it is as short as nobody notices. 60 m: on a screen of 1080 lines with a
 * 50° view somebody there is 35 pixels tall and 10 wide, and whether two of
 * them brush past or through each other cannot be made out. A game that looks
 * closer (a telescope, a rifle's scope) or wider (a map from above) sets more.
 * No less than 10 m: whoever a player runs into has to be there before them.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';

export const BUMP_RANGE_KEY = 'bump_range_m';
export const BUMP_RANGE_DEFAULT = 60;
export const BUMP_RANGE_MIN = 10;
export const BUMP_RANGE_MAX = 10_000;

/** m: a project's bumping range (its settings' `bump_range_m`, else the default). */
export function bumpRangeOf(settings: unknown): number {
  const v = isPlainObject(settings) ? settings[BUMP_RANGE_KEY] : undefined;
  return typeof v === 'number' && v >= BUMP_RANGE_MIN && v <= BUMP_RANGE_MAX ? v : BUMP_RANGE_DEFAULT;
}
