/** Says in the Console where a place was put so that nobody gets to it. */
import type { BehaviorContext } from '@thirdlight/runtime';

import { far, spotOf, type Place } from '@lib/town';

/** Metres somebody may end up beside a spot, and places between asking about one and reading the answer. */
const BESIDE = 0.35;
const LATER = 5;
/** Of a place with endless room (a front door) this many spots are looked at. */
const SPOTS = 8;

/**
 * Looks at one place more each time it is called. Of a floor nobody asked
 * about before the level knows nothing yet, so each is asked about once, and
 * again when it has been read.
 */
export function checks(ctx: BehaviorContext, places: readonly Place[], n: number): void {
  for (const [place, reads] of [[places[n], false], [places[n - LATER], true]] as const) {
    if (place === undefined) continue;
    for (let i = 0; i < Math.min(place.people, place.gap > 0 ? SPOTS : 1); i += 1) {
      const spot = spotOf(ctx, place, i);
      if (spot === null) continue;
      const floor = ctx.nav.nearest(spot.at, 2);
      if (reads && (floor === null || far(floor, spot.at) > BESIDE)) ctx.log('warn', `Nobody gets to spot ${i + 1} of ${place.id} (${place.what}): something stands there, or there is no floor.`);
    }
  }
}
