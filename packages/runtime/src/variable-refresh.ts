/**
 * Whether the display refreshes when a picture is ready (G-SYNC, FreeSync, adaptive sync) or at a rate of its own.
 *
 * No browser says so. But a page is called once for each refresh, so the times between its animation frames tell: at a
 * fixed rate each is a whole number of refreshes, however slow the page is, and on a variable one they are anything
 * between the display's shortest and its longest. So the last intervals are laid on a grid of one refresh. How long that is
 * need not show: a page that never makes a single one has 17 and 25 ms at 120 Hz. So every length is tried from the
 * shortest interval down to {@link SHORTEST_STEP_MS}, and where many intervals fit none of them the display is a
 * variable one. (On a faster display than that a page much slower than it may be taken for one on a variable display.
 * Its frames are drawn as they come either way.)
 *
 * A page that keeps an even rate on a variable display looks like one on a fixed display of that rate, and what is
 * right for the one is for the other. So a display found to be variable is taken for one until its intervals have been
 * even for a good while ({@link EVEN_CHECKS}): a window moved to another screen, or the player turned it off.
 */

/** Intervals the display is told from, and how many come between two looks at them. */
const SAMPLES = 120;
const CHECK_EVERY = 30;
/** The share of them off the grid that makes a display a variable one, and the share under which they are even. */
const UNEVEN_SHARE = 0.12;
const EVEN_SHARE = 0.05;
/** Looks in a row that find them even before the display is taken for a fixed one again (4 s at 120 Hz). */
const EVEN_CHECKS = 15;
/** An interval is off the grid by more than this share of a refresh, and more than this (ms): some browsers give whole milliseconds. */
const OFF_SHARE = 0.2;
const OFF_MS = 1;
/** The shortest refresh looked for (ms; 240 Hz), and how much shorter each length tried is than the last: over the longest intervals it is off by less than what counts as off. */
const SHORTEST_STEP_MS = 4.1;
const NEXT_STEP = 0.99;
/** The shortest interval is no more refreshes than this. */
const MOST_PARTS = 6;
/** Longer intervals (ms) are the page's own hold-ups: a small error of the grid's step adds up over them. */
const LONGEST_MS = 50;
/** The shortest interval is the one a twentieth of them are shorter than: one alone is a late callback's successor. */
const SHORTEST_SHARE = 0.05;
/** The first length tried is so much longer than it: it has its jitter. */
const FIRST_STEP = 1.4;
/** The usual longest one: nine in ten are no longer. */
const LONGEST_SHARE = 0.9;

export class VariableRefresh {
  /** A page flag's say, whatever is seen (undefined: what is seen decides). */
  pinned: boolean | undefined = undefined;
  private seen = false;
  /** The display's shortest refresh seen, and the time most callbacks come within (ms; 0: not known). */
  leastMs = 0;
  mostMs = 0;
  private readonly ring = new Float64Array(SAMPLES);
  private readonly sorted = new Float64Array(SAMPLES);
  private count = 0;
  private at = 0;
  private evenFor = 0;

  /** The display refreshes when a picture is ready. */
  get on(): boolean {
    return this.pinned ?? this.seen;
  }

  /** The next animation frame came `ms` after the last. */
  sample(ms: number): void {
    if (!(ms > 0) || ms > LONGEST_MS) return;
    this.ring[this.at] = ms;
    this.at = (this.at + 1) % SAMPLES;
    if (this.count < SAMPLES) this.count += 1;
    if (this.count === SAMPLES && this.at % CHECK_EVERY === 0) this.look();
  }

  private look(): void {
    this.sorted.set(this.ring);
    this.sorted.sort();
    const least = this.sorted[Math.floor(SAMPLES * SHORTEST_SHARE)]!;
    const off = this.offGrid(least);
    if (off >= UNEVEN_SHARE) {
      this.seen = true;
      this.evenFor = 0;
    } else if (off <= EVEN_SHARE && this.seen) {
      this.evenFor += 1;
      if (this.evenFor >= EVEN_CHECKS) this.seen = false;
    } else this.evenFor = 0;
    // (A page slower than the display shows longer ones only: the shortest seen stays.)
    this.leastMs = this.on && this.leastMs > 0 ? Math.min(this.leastMs, least) : least;
    this.mostMs = this.sorted[Math.floor(SAMPLES * LONGEST_SHARE)]!;
  }

  /** The share of the intervals that are no whole number of refreshes, however long one is. */
  private offGrid(least: number): number {
    let fewest = SAMPLES;
    const last = Math.min(least, Math.max(least / MOST_PARTS, SHORTEST_STEP_MS));
    for (let step = least * FIRST_STEP; step >= last && fewest > 0; step *= NEXT_STEP) fewest = Math.min(fewest, this.offStep(step, fewest));
    return fewest / SAMPLES;
  }

  /** How many intervals are off a grid of `step` (`enough`: no more are counted). */
  private offStep(step: number, enough: number): number {
    const most = Math.max(OFF_MS, OFF_SHARE * step);
    let off = 0;
    for (let i = 0; i < SAMPLES && off < enough; i += 1) {
      const ms = this.ring[i]!;
      if (Math.abs(ms - Math.max(1, Math.round(ms / step)) * step) > most) off += 1;
    }
    return off;
  }
}

/**
 * A page URL flag that says what the display is, whatever its animation frames look like (`?variableRefresh=on|off`):
 * a diagnostic comparison.
 */
export const VARIABLE_REFRESH_URL_PARAM = 'variableRefresh';

/** What a page URL's search says of it (undefined: absent or not understood). */
export function variableRefreshFromUrl(search: string): boolean | undefined {
  const asked = new URLSearchParams(search).get(VARIABLE_REFRESH_URL_PARAM);
  return asked === 'on' ? true : asked === 'off' ? false : undefined;
}
