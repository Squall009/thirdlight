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
 *
 * What a picture shows may be worked out elsewhere: a simulation in a worker is asked with one picture and answers in
 * time for the next. An animation frame leaves it the time, a picture begun behind the last does not always: drawn
 * without the answer it shows what the last one showed, and the one after it takes both their ways at once. So one that
 * is not drawn in its animation frame waits for an answer that is about to come, {@link LONGEST_FOR_ANSWER_MS} at most:
 * the card has the picture before it to do meanwhile. Where answers usually take longer than that it does not wait, it
 * would be begun later and show no more.
 */
import { nextTask } from '@thirdlight/shared';

import { FAST_DISPLAY_LEFT_MS, FAST_DISPLAY_MS } from './steady-rate';

/** Pictures the card may still have to do when the next is begun, on a fast display and on any other. */
const BEFORE_ON_FAST = 1;
const BEFORE = 2;
/** The longest a picture waits for the card (ms). */
const LONGEST_WAIT_MS = 250;
/** The longest a picture the card has room for waits for the answer it is to show (ms). */
const LONGEST_FOR_ANSWER_MS = 4;
/** The share of a new answer's time the usual one takes on, and the most of the usual one it counts as (a stall says nothing about the next). */
const FOLLOW = 1 / 16;
const ANSWER_MOST = 2;

/** What became of the pictures (Play diagnostics). */
export interface PictureLineStats {
  /** Pictures the card may still have to do when the next is begun (null: any number), and those it has now. */
  readonly most: number | null;
  readonly before: number;
  /** Pictures that waited for the card, for how long in all (ms), and those that waited in vain. */
  readonly waited: number;
  readonly waitedMs: number;
  readonly unheard: number;
  /** Pictures that waited for what they show. */
  readonly forAnswer: number;
}

/** What the next picture shows, asked for elsewhere and on its way. */
class Answer {
  /** When it was asked for (null: it is here, or nobody asked), and how long one usually takes (ms; 0: none came yet). */
  private askedAt: number | null = null;
  private usual = 0;
  /** Until when a picture waits for it (null: none did). */
  private until: number | null = null;
  waited = 0;

  asked(at: number): void {
    this.askedAt = at;
    this.until = null;
  }

  came(at: number): void {
    if (this.askedAt === null) return;
    const took = at - this.askedAt;
    this.usual = this.usual === 0 ? took : this.usual + (Math.min(took, this.usual * ANSWER_MOST) - this.usual) * FOLLOW;
    this.askedAt = null;
  }

  /** A picture that could be begun at `at` waits for it. `over` is run (`later`) once it has waited long enough; none waits for the same answer after that. */
  awaited(at: number, later: (run: () => void, ms: number) => void, over: () => void): boolean {
    const { askedAt } = this;
    if (askedAt === null) return false;
    if (this.until === null) {
      if (askedAt + this.usual > at + LONGEST_FOR_ANSWER_MS) return false;
      this.until = at + LONGEST_FOR_ANSWER_MS;
      this.waited += 1;
      later(() => {
        if (this.askedAt !== askedAt) return;
        this.until = Number.NEGATIVE_INFINITY;
        over();
      }, LONGEST_FOR_ANSWER_MS);
    }
    return at < this.until;
  }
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
  private readonly answer = new Answer();

  /** `now`: the page's clock (ms); `soon`: runs what it is given in a task of its own, at once behind the running one; `later`: so many ms from now. */
  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly soon: (run: () => void) => void = nextTask,
    private readonly later: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms),
  ) {}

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

  /** What the next picture shows is asked for: `answered` tells that it is here. */
  asked(): void {
    this.answer.asked(this.now());
  }

  /** What was asked for is here: a picture that waits for it is drawn. */
  answered(): void {
    this.answer.came(this.now());
    this.go();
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

  /** The picture that waits is drawn, if the card has room for it and what it shows is not about to come. */
  private readonly go = (): void => {
    const { wanted } = this;
    if (wanted === null || !this.room()) return;
    const at = this.now();
    if (this.answer.awaited(at, this.later, this.go)) return;
    this.wanted = null;
    this.toGoOut = true;
    this.waitedMs += Math.max(0, at - this.wantedAt);
    wanted(at);
  };

  stats(): PictureLineStats {
    return { most: this.most, before: this.before, waited: this.waited, waitedMs: Math.round(this.waitedMs), unheard: this.unheard, forAnswer: this.answer.waited };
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
