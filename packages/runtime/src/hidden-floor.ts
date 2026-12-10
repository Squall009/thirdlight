/**
 * The frames of a game whose page is hidden.
 *
 * A browser runs no animation frame in a hidden tab, so a game driven by
 * them stops: its connections go unread and a server drops it. While the
 * page is hidden the game is driven by a timer instead, at the project's
 * hidden rate (`hidden_step_hz`), and nothing is drawn. Each such frame is an
 * ordinary frame of the runtime's clock, so it runs at most the bounded
 * catch-up of steps and the rest of the hidden time is dropped: the game runs
 * slower while hidden and never plays the hidden span out at full rate on
 * return.
 *
 * Where the simulation runs decides who drives: the runtime's own frame loop
 * on the page (single-thread mode), the simulation worker otherwise (the page
 * tells it when it is hidden; a worker's timers keep running in a hidden tab).
 */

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
