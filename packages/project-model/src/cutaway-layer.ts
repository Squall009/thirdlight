/**
 * How long a cut-away takes to fade: what is cut from the view round a
 * subject (see-through's occluders, a cut-away's zones) fades out and back
 * in over this time rather than blinking.
 */

/** A fade's time when none is named (seconds): quick enough to follow a walk through a door. */
export const CUTAWAY_FADE_SECONDS = 0.25;
export const CUTAWAY_FADE_RANGE = Object.freeze({ min: 0, max: 10 });
