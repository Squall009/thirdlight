/**
 * How far the page gets ahead of the graphics card.
 *
 * Where the card needs longer for a picture than the page does, nothing keeps the page from handing it one after the
 * other, and the browser lets four or five wait in line. The card does them in turn, so no more of them are seen for
 * that: each is only begun so much too early, and what the player does is seen so much later.
 *
 * So a picture is begun once the card has no more than so many before it: on a fast display one, which it works on
 * while the next is drawn up, and on a slower one two ({@link BEFORE_ON_FAST}, {@link BEFORE}). Usually that is so by the
 * animation frame, and the picture is drawn in it as ever. One that has to wait is begun the moment the card is done
 * with another, between two animation frames, and goes out with the later of them. That one draws none itself, it
 * would be drawn over the one that is about to go out: on a fast display its own is begun right behind it, on a slower
 * one it is the next animation frame's.
 *
 * A card that says nothing (what drives it is busy with something else, or gone) holds a picture up for
 * {@link LONGEST_WAIT_MS}, and none after it until it is heard of again.
 */
import { nextTask } from '@thirdlight/shared';

import { FAST_DISPLAY_LEFT_MS, FAST_DISPLAY_MS } from './steady-rate';

/** Pictures the card may still have to do when the next is begun, on a fast display and on any other. */
const BEFORE_ON_FAST = 1;
const BEFORE = 2;
/** The longest a picture waits for the card (ms). */
const LONGEST_WAIT_MS = 250;

/** What became of the pictures (Play diagnostics). */
export interface PictureLineStats {
  /** Pictures the card may still have to do when the next is begun (null: any number), and those it has now. */
  readonly most: number | null;
  readonly before: number;
  /** Pictures that waited for the card, for how long in all (ms), and those that waited in vain. */
  readonly waited: number;
  readonly waitedMs: number;
  readonly unheard: number;
}

export class PictureLine {
  /** How many the card may still have before the next is begun (null: any number), whatever the display (undefined: that decides). */
  pinned: number | null | undefined = undefined;
  /** Pictures the card was handed and is not done with. */
  private before = 0;
  /** The picture that waits (null: none does), and since when. */
  private wanted: ((late: number | null) => void) | null = null;
  private wantedAt = 0;
  /** A picture was drawn since the last animation frame, and whether the one now running shows it. */
  private toGoOut = false;
  private goesOut = false;
  private fast = false;
  /** The card did not answer in time: nothing waits for it. */
  private silent = false;
  private waited = 0;
  private waitedMs = 0;
  private unheard = 0;

  /** `now`: the page's clock (ms); `soon`: runs what it is given in a task of its own, at once behind the running one. */
  constructor(private readonly now: () => number = () => performance.now(), private readonly soon: (run: () => void) => void = nextTask) {}

  /** The card was handed a picture; `done` settles when it is done with it. */
  handed(done: PromiseLike<unknown>): void {
    this.before += 1;
    const over = (): void => {
      this.before -= 1;
      this.silent = false;
      this.go();
    };
    done.then(over, over);
  }

  /** An animation frame runs at `nowMs`, on a display of `displayMs` (0: not known): true when a picture asked for or drawn before takes its place. */
  taken(nowMs: number, displayMs: number): boolean {
    this.fast = displayMs > 0 && displayMs <= (this.fast ? FAST_DISPLAY_LEFT_MS : FAST_DISPLAY_MS);
    this.goesOut = this.toGoOut;
    this.toGoOut = false;
    if (this.wanted === null) return this.goesOut && !this.fast;
    if (nowMs - this.wantedAt >= LONGEST_WAIT_MS) {
      this.unheard += 1;
      this.silent = true;
      this.soon(this.go);
    }
    return true;
  }

  /** The animation frame at `nowMs` asks for a picture: `draw` draws it now, or later at the time it is given (ms). */
  begin(nowMs: number, draw: (late: number | null) => void): void {
    const room = this.room();
    if (room && !this.goesOut) {
      draw(null);
      return;
    }
    this.wanted = draw;
    this.wantedAt = nowMs;
    if (room) this.soon(this.go);
    else this.waited += 1;
  }

  /** Pictures the card may still have before it when the next is begun (null: any number). */
  private get most(): number | null {
    return this.pinned !== undefined ? this.pinned : this.fast ? BEFORE_ON_FAST : BEFORE;
  }

  private room(): boolean {
    const { most } = this;
    return most === null || this.silent || this.before <= most;
  }

  /** The picture that waits is drawn, if the card has room for it. */
  private readonly go = (): void => {
    const { wanted } = this;
    if (wanted === null || !this.room()) return;
    this.wanted = null;
    this.toGoOut = true;
    const at = this.now();
    this.waitedMs += Math.max(0, at - this.wantedAt);
    wanted(at);
  };

  stats(): PictureLineStats {
    return { most: this.most, before: this.before, waited: this.waited, waitedMs: Math.round(this.waitedMs), unheard: this.unheard };
  }
}

/**
 * A page URL flag that pins how many pictures the graphics card may still have to do when the next is begun
 * (`?picturesAhead=1|2|3`; `off`: as many as the browser lets wait): a diagnostic comparison.
 */
export const PICTURES_AHEAD_URL_PARAM = 'picturesAhead';

/** What a page URL's search pins it to (null: any number; undefined: absent or not understood). */
export function picturesAheadFromUrl(search: string): number | null | undefined {
  const asked = new URLSearchParams(search).get(PICTURES_AHEAD_URL_PARAM);
  if (asked === 'off') return null;
  return asked !== null && /^[0-9]$/.test(asked) ? Number(asked) : undefined;
}
