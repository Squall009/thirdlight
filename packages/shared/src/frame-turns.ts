/**
 * Turns: work of the page's frames that nobody sees done a frame later.
 *
 * Much of a frame goes into asking whether something is as it was: a material's values, who stands by a curtain, how
 * sharp a texture has to be. The answer is yes nearly every time. At 30 frames a second it is up to 33 ms old and nobody
 * sees it; at 120 the same questions are asked four times as often, in a quarter of the time a frame has. So what is
 * asked like that has its turn in one of a few frames ({@link FrameTurns.of}), as many as go into {@link TURN_LATE_MS}:
 * every frame up to 47 a second, every second one from there, every third from 72, every fifth from 120.
 *
 * Several things asked the same have their turns one after the other ({@link FrameTurns.has}): a third of them in this
 * frame, a third in the next, so that no frame is longer than the one before it.
 *
 * What follows the eye more closely (which level of detail is near enough, how far the ground cover reaches, light that
 * is on its way) is asked soon ({@link FrameTurns.soon}): as often as a 60 Hz display would have it, which is every
 * second frame of one at 120.
 *
 * What changes in the picture has none: where something is, how it is posed and what plays on it is taken in every
 * frame, or from the turn that saw it begin.
 *
 * Two on one page (a game beside the view it is made in) each draw frames of their own: each goes by its own count and
 * its own rate ({@link FrameTurns.begin}).
 */
import { frameArbiter, type FrameArbiter } from './frame-arbiter';

/**
 * How long (ms) what has turns may go unasked: five frames of a 120 Hz display, two and a half of a 60 Hz one. A page that
 * falls behind such a display (80 or 90 frames a second) still asks a third of everything in a frame: if it asked more
 * the slower it is, it would be slower for that.
 */
export const TURN_LATE_MS = 42;

/** How long (ms) what is asked soon may go unasked: in every frame up to 83 a second, in every second one from there to 125. */
export const SOON_LATE_MS = 24;

/**
 * For so many frames more what was seen to change in its turn is asked in every one: what plays (a colour, a place)
 * is not taken every third time.
 */
export const RESTLESS_FRAMES = 60;

/** The page flag that asks everything in every frame (`?turns=off`), or gives everything a turn in so many frames whatever their rate (`?turns=3`): a diagnostic comparison. */
export const TURNS_URL_PARAM = 'turns';

/** The most frames a turn is given in. */
const MOST_FRAMES = 9;
/** The same of what is asked soon, where the page's address says in how many. */
const SOON_FIXED = 2;
/** A turn keeps its number of frames until so many of them take this much longer than they may (a rate that sways round a step does not change it every frame). */
const HELD_OVER = 1.09;
/** How much of the frames' measured interval one frame says, and how much longer than it a frame counts at most (one long frame says little of the rate). */
const RATE_SHARE = 1 / 16;
const RATE_MOST = 2;

/** The frames the page's address gives everything a turn in (null: as the frame rate has it). */
export function turnsFromUrl(search: string): number | null {
  const v = new URLSearchParams(search).get(TURNS_URL_PARAM);
  if (v === 'off') return 1;
  return v !== null && /^\d$/.test(v) ? Math.min(MOST_FRAMES, Math.max(1, Number(v))) : null;
}

/** The frames of one that draws: how many so far, when the last began, how far they lie apart, and how many a turn has, and one that comes soon. */
interface Frames {
  count: number;
  at: number;
  apartMs: number | null;
  of: number;
  soonOf: number;
}

const noFrames = (): Frames => ({ count: 0, at: Number.NaN, apartMs: null, of: 1, soonOf: 1 });

/** In how many frames, `apartMs` apart, a turn comes that may be `lateMs` late; it was `held`. */
function framesFor(lateMs: number, apartMs: number, held: number): number {
  const fit = Math.max(1, Math.min(MOST_FRAMES, Math.floor(lateMs / apartMs)));
  return fit > held || held * apartMs > lateMs * HELD_OVER ? fit : held;
}

export class FrameTurns {
  /** The frames everything has a turn in, whatever their rate (null: {@link of} goes by the rate). */
  fixed: number | null = null;
  private readonly drawers = new WeakMap<object, Frames>();
  /** The frames of the one drawing now. */
  private frames = noFrames();

  constructor(private readonly arbiter: Pick<FrameArbiter, 'intervalMs' | 'unseen'> = frameArbiter) {}

  /** `who` begins its next frame at `now` (ms): what is asked from here on has its turns by that one's frames. */
  begin(who: object, now: number): void {
    let f = this.drawers.get(who);
    if (f === undefined) this.drawers.set(who, (f = noFrames()));
    this.frames = f;
    f.count += 1;
    const took = now - f.at;
    f.at = now;
    if (!(took > 0)) return;
    f.apartMs = f.apartMs === null ? took : f.apartMs + (Math.min(took, RATE_MOST * f.apartMs) - f.apartMs) * RATE_SHARE;
    f.of = framesFor(TURN_LATE_MS, f.apartMs, f.of);
    f.soonOf = framesFor(SOON_LATE_MS, f.apartMs, f.soonOf);
  }

  /** In how many frames each has its turn (1: in every one, also where no display sets their pace and while nobody sees them). */
  get of(): number {
    return this.fixed ?? (this.everyFrame ? 1 : this.frames.of);
  }

  /** In how many frames each has its turn of what is asked soon. */
  get soonOf(): number {
    return this.fixed !== null ? Math.min(this.fixed, SOON_FIXED) : this.everyFrame ? 1 : this.frames.soonOf;
  }

  private get everyFrame(): boolean {
    return this.arbiter.intervalMs === null || this.arbiter.unseen;
  }

  /** Whether `one` of the things asked the same (any whole number that is its own) has its turn in this frame. */
  has(one: number): boolean {
    const { of } = this;
    return of === 1 || (this.frames.count + one) % of === 0;
  }

  /** The same for what is asked soon ({@link SOON_LATE_MS}): one with an even number has its turn beside one with an odd one. */
  soon(one: number): boolean {
    const { soonOf } = this;
    return soonOf === 1 || (this.frames.count + one) % soonOf === 0;
  }
}

/** The page's turns. */
export const frameTurns = new FrameTurns();
