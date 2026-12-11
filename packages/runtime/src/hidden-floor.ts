/**
 * The frames of a game whose page is hidden.
 *
 * A browser runs no animation frame in a hidden tab, so a game driven by
 * them stops: its connections go unread and a server drops it. While the
 * page is hidden the game is driven by a timer instead, at the project's
 * hidden rate (`hidden_step_hz`), and nothing is drawn. Each such frame may
 * catch up the time since the previous one (`hiddenCatchUpSeconds`), not just
 * a drawn frame's bound, so game time and the game's own timers (a server's
 * keep-alives) keep pace with real time while hidden. On return the drawn
 * frames' usual bound applies again, so nothing is played out in a burst.
 *
 * Where the simulation runs decides who drives: the runtime's own frame loop
 * on the page (single-thread mode), the simulation worker otherwise (the page
 * tells it when it is hidden; a worker's timers keep running in a hidden tab).
 */

import { HIDDEN_STEP_HZ_MIN } from '@thirdlight/project-model';

import { MAX_CATCHUP_SECONDS } from './frame-clock';

/**
 * The game time one hidden frame at `hz` may catch up: its own interval
 * (never less than a drawn frame's bound, never more than the slowest rate's).
 */
export function hiddenCatchUpSeconds(hz: number): number {
  const s = Number.isFinite(hz) && hz > 0 ? 1 / hz : MAX_CATCHUP_SECONDS;
  return Math.min(1 / HIDDEN_STEP_HZ_MIN, Math.max(MAX_CATCHUP_SECONDS, s));
}

/** A repeating timer (injected by tests to drive the clock by hand). */
export interface FloorTimers {
  /** Call `fn` every `ms` milliseconds until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
}

/** This thread's timers. */
export const threadTimers: FloorTimers = Object.freeze({
  every(ms: number, fn: () => void): () => void {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
});

export class HiddenFloor {
  private cancel: (() => void) | null = null;

  /** `frame` runs one frame (no drawing) every `1 / hz` seconds while hidden. */
  constructor(
    private readonly hz: number,
    private readonly frame: () => void,
    private readonly timers: FloorTimers = threadTimers,
  ) {}

  get hidden(): boolean {
    return this.cancel !== null;
  }

  /** The game time each of these frames may catch up. */
  get catchUpSeconds(): number {
    return hiddenCatchUpSeconds(this.hz);
  }

  /** The page was hidden or shown: start or stop the frames. Returns whether that changed anything. */
  set(hidden: boolean): boolean {
    if (hidden === this.hidden) return false;
    if (hidden) this.cancel = this.timers.every(1000 / this.hz, this.frame);
    else this.stop();
    return true;
  }

  stop(): void {
    this.cancel?.();
    this.cancel = null;
  }
}
