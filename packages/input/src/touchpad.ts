/**
 * The fingers on a gamepad's touchpad, as its reports tell of them.
 *
 * A gamepad reports far more often than the game samples it: what happened in
 * between is kept until the next sample takes it, so a quick swipe is never
 * missed. No browser API and no clock here: the time comes with the report.
 */
import type { SwipeDirection } from '@thirdlight/project-model';
import type { TouchSample } from '@thirdlight/runtime';

/** A finger as a report tells of it: its place is a share of the touchpad from the top left. */
export interface Finger {
  /** The same for as long as it stays down. */
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

/** What the fingers did since the last sample. */
export interface PadTouch {
  /** Where they are now, in the order they were put down. */
  readonly fingers: readonly TouchSample[];
  /** How far the finger put down first moved: percent of the touchpad's width along both axes, up positive. */
  readonly movedX: number;
  readonly movedY: number;
  readonly swipes: readonly SwipeDirection[];
}

/** A swipe goes this far (share of the touchpad's width) within {@link SWIPE_MS}: a third of a DualSense's height, which no resting thumb does. */
const SWIPE_WIDTH = 0.2;
const SWIPE_MS = 300;
/** Its direction is clear: this much further along the one axis than along the other. */
const SWIPE_CLEAR = 1.5;
/** The places a swipe is measured from are this far apart in time (ms). */
const MARK_MS = SWIPE_MS / 2;
/** The most swipes kept for one sample. */
const SWIPES_MAX = 4;
/** Nobody took a sample for so long (ms): the game was not looking (its page was hidden), and what happened meanwhile is nothing to it. */
const STALE_MS = 500;
const PERCENT = 100;

/** A place a finger was at. */
interface Mark {
  readonly x: number;
  readonly y: number;
  readonly at: number;
}

interface Contact {
  readonly id: number;
  x: number;
  y: number;
  /** Where the last sample saw it (where it was put down, before the first one). */
  seenX: number;
  seenY: number;
  /** Where it was up to {@link SWIPE_MS} ago, and up to half of that. */
  from: Mark;
  next: Mark;
  swiped: boolean;
}

const share = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;
const step = (v: number): number => Math.round(Math.min(1, Math.max(-1, v)) * 1e4) / 1e4 + 0;

/** The touchpad of one gamepad; `aspect`: its height as a share of its width. */
export function createTouchpad(aspect: number) {
  let contacts: Contact[] = [];
  let swipes: SwipeDirection[] = [];
  let movedX = 0;
  let movedY = 0;
  let takenAt = -Infinity;

  /** What nobody took is forgotten. */
  const forget = (): void => {
    for (const c of contacts) {
      c.seenX = c.x;
      c.seenY = c.y;
    }
    swipes = [];
    movedX = 0;
    movedY = 0;
  };
  /** The way a finger went since a mark, when that is a swipe. */
  const swipeOf = (c: Contact): SwipeDirection | null => {
    const dx = c.x - c.from.x;
    const dy = (c.y - c.from.y) * aspect;
    const [along, across] = [Math.max(Math.abs(dx), Math.abs(dy)), Math.min(Math.abs(dx), Math.abs(dy))];
    if (along < SWIPE_WIDTH || along < across * SWIPE_CLEAR) return null;
    if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'right' : 'left';
    return dy > 0 ? 'down' : 'up';
  };

  return {
    /** One report: every finger that is down, at this time (ms). */
    report(fingers: readonly Finger[], at: number): void {
      contacts = contacts.filter((c) => fingers.some((f) => f.id === c.id));
      for (const f of fingers) {
        let c = contacts.find((one) => one.id === f.id);
        if (c === undefined) {
          const mark = { x: f.x, y: f.y, at };
          contacts.push((c = { ...f, seenX: f.x, seenY: f.y, from: mark, next: mark, swiped: false }));
        }
        if (c === contacts[0]) {
          movedX += (f.x - c.x) * PERCENT;
          movedY -= (f.y - c.y) * aspect * PERCENT;
        }
        c.x = f.x;
        c.y = f.y;
        if (at - c.next.at >= MARK_MS) {
          c.from = c.next;
          c.next = { x: f.x, y: f.y, at };
        }
        const swipe = c.swiped ? null : swipeOf(c);
        if (swipe !== null) {
          // (One swipe a touch: the finger is lifted before the next.)
          c.swiped = true;
          if (swipes.length < SWIPES_MAX) swipes.push(swipe);
        }
      }
    },
    /** What happened since the last call (null: nothing, and no finger is down). */
    take(now: number): PadTouch | null {
      if (now - takenAt > STALE_MS) forget();
      takenAt = now;
      if (contacts.length === 0 && swipes.length === 0 && movedX === 0 && movedY === 0) return null;
      const out: PadTouch = {
        fingers: contacts.map((c) => ({ id: c.id, x: share(c.x), y: share(c.y), dx: step(c.x - c.seenX), dy: step(c.y - c.seenY) })),
        movedX,
        movedY,
        swipes,
      };
      forget();
      return out;
    },
  };
}
