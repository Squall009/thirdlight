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
 * One before it is too few where the page needs about as long for a picture as the card does. What the page draws up
 * takes its way through the browser, the card is done with the one before it meanwhile, and waits; so do the pictures
 * after it, each for the last but one. So on a fast display a picture is begun with two before it as soon as the card
 * will need it ({@link PictureLine.neededAt}): so long before the card is done with both as the page takes to draw it
 * up and the browser to hand it on. Where the card is the slower one that is no sooner than it is done with the first
 * of them, and the page as slow as the card is not kept waiting.
 *
 * A card that says nothing (what drives it is busy with something else, or gone) holds a picture up for
 * {@link LONGEST_WAIT_MS}, and none after it until it is heard of again.
 *
 * What a picture shows may be worked out elsewhere: a simulation in a worker is asked with one picture and answers in
 * time for the next. An animation frame leaves it the time, a picture begun behind the last does not always: drawn
 * without the answer it shows what the last one showed, and the one after it takes both their ways at once. So one that
 * is not drawn in its animation frame waits for an answer that is about to come, {@link LONGEST_FOR_ANSWER_MS} at most:
 * the card has the picture before it to do meanwhile. Where answers usually take longer than that it does not wait, it
 * would be begun later and show no more. One the card will need waits like any other: mostly its answer came while the
 * page drew the last one, and only has to be read.
 */
import { nextTask } from '@thirdlight/shared';

import { FAST_DISPLAY_LEFT_MS, FAST_DISPLAY_MS } from './steady-rate';

/** Pictures the card may still have to do when the next is begun, on a fast display and on any other. */
const BEFORE_ON_FAST = 1;
const BEFORE = 2;
/**
 * What a picture takes from the page to the card, as a share of what drawing it up took: the browser checks and
 * translates all the page told the card to do, so that is the longer the more there was.
 */
const WAY = 0.8;
/** A picture is begun so much sooner than the card needs it (ms): what waits for a time is told of it in whole milliseconds. */
const SOON_MS = 0.5;
/** The page hears of the card between two pieces of work only: told so soon after it handed a picture over (ms), it may have been done while the page drew that. */
const HEARD_BEHIND_MS = 2;
/**
 * When it was done then is only guessed: the usual time after the one before, and this share of the way from there to
 * the middle of what the page took. A guess upon a guess strays: too early, each picture is begun a little sooner than
 * the last and a line builds up; too late, each waits for nothing. And the page hears of neither.
 */
const GUESS_DRAWN_IN = 1 / 8;
/** The longest a picture waits for the card (ms). */
const LONGEST_WAIT_MS = 250;
/** The longest a picture that could be begun waits for the answer it is to show (ms). */
const LONGEST_FOR_ANSWER_MS = 4;
/** The share of a new time the usual one takes on, and the most of the usual one it counts as (a stall says nothing about the next). */
const FOLLOW = 1 / 16;
const COUNTS_AS_MOST = 2;

/** The usual time (ms; 0: not known yet) once another came. */
function followed(usual: number, ms: number): number {
  return usual === 0 ? ms : usual + (Math.min(ms, usual * COUNTS_AS_MOST) - usual) * FOLLOW;
}

/** What a picture's way is written down as ({@link PictureLog}): a number each, and when. */
export const PICTURE_LOG_MARKS = Object.freeze({
  /** An animation frame ran, and one that shows a picture drawn before it. */
  frame: 1,
  frameShows: 2,
  /** A picture was begun in it; behind it. */
  begun: 3,
  begunBehind: 4,
  /** It has to wait for the card; for the answer it shows. */
  waitsForCard: 5,
  waitsForAnswer: 6,
  /** It was handed over; the card is done with one. */
  handed: 7,
  done: 8,
  /** What the next one shows was asked for; came. */
  asked: 9,
  answered: 10,
});

/** The page flag that has the way of every picture written down (`?pictureLog=on`): a diagnostic. */
export const PICTURE_LOG_URL_PARAM = 'pictureLog';
/** Where a page that writes it down has it. */
export const PICTURE_LOG_HOOK = '__tlPictureLog';

/** The newest marks of the pictures' ways: pairs of what and when (ms, the page's clock), the oldest first. */
export class PictureLog {
  private readonly ring = new Float64Array(2 * 65_536);
  private n = 0;

  add(what: number, at: number): void {
    const o = (2 * this.n) % this.ring.length;
    this.ring[o] = what;
    this.ring[o + 1] = at;
    this.n += 1;
  }

  /** The marks from `since` on. */
  read(since = 0): number[] {
    const out: number[] = [];
    const size = this.ring.length / 2;
    for (let i = Math.max(0, this.n - size); i < this.n; i += 1) {
      const o = (2 * i) % this.ring.length;
      if (this.ring[o + 1]! >= since) out.push(this.ring[o]!, this.ring[o + 1]!);
    }
    return out;
  }
}

/** What became of the pictures (Play diagnostics). */
export interface PictureLineStats {
  /** Pictures the card may still have to do when the next is begun (null: any number), and those it has now. */
  readonly most: number | null;
  readonly before: number;
  /** Pictures that waited for the card, for how long in all (ms), and those that waited in vain. */
  readonly waited: number;
  readonly waitedMs: number;
  readonly unheard: number;
  /** Pictures begun with one more before them, for the card to have them in time. */
  readonly ahead: number;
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
    this.usual = followed(this.usual, at - this.askedAt);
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
  /** When the last picture was begun and handed over, and what is usual between two begins and from the one to the other (ms; 0: not known). */
  private begunAt = 0;
  private handedAt = 0;
  private every = 0;
  private page = 0;
  /** When the card was done with the last picture it told of. */
  private doneAt = 0;
  /** What waits is looked at again at a time of its own. */
  private looksAgain = false;
  private waited = 0;
  private waitedMs = 0;
  private unheard = 0;
  private aheadOf = 0;
  private readonly answer = new Answer();
  /** Where the pictures' ways are written down (null: nowhere). */
  log: PictureLog | null = pictureLogFromUrl((globalThis as { location?: { search?: string } }).location?.search ?? '');

  /** `now`: the page's clock (ms); `soon`: runs what it is given in a task of its own, at once behind the running one; `later`: so many ms from now. */
  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly soon: (run: () => void) => void = nextTask,
    private readonly later: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms),
  ) {}

  /** The card was handed a picture; `done` settles when it is done with it. */
  handed(done: PromiseLike<unknown>): void {
    this.before += 1;
    this.handedAt = this.now();
    this.log?.add(PICTURE_LOG_MARKS.handed, this.handedAt);
    this.page = followed(this.page, this.handedAt - this.begunAt);
    const over = (): void => {
      this.before -= 1;
      this.silent = false;
      this.done(this.now());
      this.go();
    };
    done.then(over, over);
  }

  /** The page is told at `at` that the card is done with another picture. */
  private done(at: number): void {
    this.log?.add(PICTURE_LOG_MARKS.done, at);
    if (at - this.handedAt >= HEARD_BEHIND_MS) {
      this.doneAt = at;
      return;
    }
    const guess = Math.min(at, Math.max(this.begunAt, this.doneAt + this.every));
    this.doneAt = guess + ((this.begunAt + at) / 2 - guess) * GUESS_DRAWN_IN;
  }

  /** What the next picture shows is asked for: `answered` tells that it is here. */
  asked(): void {
    const at = this.now();
    this.log?.add(PICTURE_LOG_MARKS.asked, at);
    this.answer.asked(at);
  }

  /** What was asked for is here: a picture that waits for it is drawn. */
  answered(): void {
    const at = this.now();
    this.log?.add(PICTURE_LOG_MARKS.answered, at);
    this.answer.came(at);
    this.go();
  }

  /** An animation frame runs at `nowMs`, on a display of `displayMs` (0: not known; `variable`: it shows a picture when it is ready, as good as a fast one at any rate): true when a picture asked for or drawn before takes its place. */
  taken(nowMs: number, displayMs: number, variable = false): boolean {
    this.fast = variable || (displayMs > 0 && displayMs <= (this.fast ? FAST_DISPLAY_LEFT_MS : FAST_DISPLAY_MS));
    this.goesOut = this.toGoOut;
    this.toGoOut = false;
    this.log?.add(this.goesOut ? PICTURE_LOG_MARKS.frameShows : PICTURE_LOG_MARKS.frame, this.now());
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
    const at = this.now();
    const room = this.room();
    if (room && !this.goesOut) {
      this.log?.add(PICTURE_LOG_MARKS.begun, at);
      this.begins(at);
      draw(null);
      return;
    }
    this.wanted = draw;
    this.wantedAt = nowMs;
    // (One the card will need is begun behind this frame too: the answer it shows may lie there, not read yet.)
    if (room || this.needed(at)) this.soon(this.go);
    else {
      this.waited += 1;
      this.log?.add(PICTURE_LOG_MARKS.waitsForCard, at);
      this.lookAgain(at);
    }
  }

  /** A picture is begun at `at`. */
  private begins(at: number): void {
    if (this.begunAt > 0) this.every = followed(this.every, at - this.begunAt);
    this.begunAt = at;
    if (!this.room()) this.aheadOf += 1;
  }

  /** Pictures the card may still have before it when the next is begun (null: any number). */
  private get most(): number | null {
    return this.pinned !== undefined ? this.pinned : this.fast ? BEFORE_ON_FAST : BEFORE;
  }

  private room(): boolean {
    const { most } = this;
    return most === null || this.silent || this.before <= most;
  }

  /**
   * When a picture with one too many before it is to be begun for the card to have it in time (ms; infinite: it waits
   * until the card is done with one of them). The card is done with them so long after the last it told of as there
   * usually is between as many.
   */
  private neededAt(): number {
    if (this.pinned !== undefined || this.before !== BEFORE_ON_FAST + 1 || this.doneAt === 0) return Number.POSITIVE_INFINITY;
    return this.doneAt + this.before * this.every - (1 + WAY) * this.page;
  }

  private needed(at: number): boolean {
    return at >= this.neededAt() - SOON_MS;
  }

  /** What waits at `at` is begun once the card will need it, if that comes first. */
  private lookAgain(at: number): void {
    const ms = this.neededAt() - at;
    if (this.looksAgain || ms === Number.POSITIVE_INFINITY) return;
    this.looksAgain = true;
    this.later(() => {
      this.looksAgain = false;
      this.go();
    }, ms);
  }

  /** The picture that waits is drawn, if the card has room for it or will need it, and what it shows is not about to come. */
  private readonly go = (): void => {
    const { wanted } = this;
    if (wanted === null) return;
    const at = this.now();
    if (!this.room() && !this.needed(at)) {
      this.lookAgain(at);
      return;
    }
    if (this.answer.awaited(at, this.later, this.go)) {
      this.log?.add(PICTURE_LOG_MARKS.waitsForAnswer, at);
      return;
    }
    this.log?.add(PICTURE_LOG_MARKS.begunBehind, at);
    this.wanted = null;
    this.toGoOut = true;
    this.waitedMs += Math.max(0, at - this.wantedAt);
    this.begins(at);
    wanted(at);
  };

  stats(): PictureLineStats {
    return { most: this.most, before: this.before, waited: this.waited, waitedMs: Math.round(this.waitedMs), unheard: this.unheard, ahead: this.aheadOf, forAnswer: this.answer.waited };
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

/** The log a page's address asks for (null: none), where a reader finds it ({@link PICTURE_LOG_HOOK}). */
export function pictureLogFromUrl(search: string, on: Record<string, unknown> = globalThis as unknown as Record<string, unknown>): PictureLog | null {
  if (new URLSearchParams(search).get(PICTURE_LOG_URL_PARAM) !== 'on') return null;
  const log = new PictureLog();
  on[PICTURE_LOG_HOOK] = log;
  return log;
}
