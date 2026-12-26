/**
 * The clock of a game nobody draws: frames a fixed time apart, held to the
 * wall clock rather than to the last frame's end, so a late timer makes the
 * next one sooner and the game keeps real time over hours. Each frame runs
 * the steps that are due (the runtime's own rule); a frame that comes very
 * late (the machine slept) drops what one frame may not catch up.
 */

/** A one-shot timer and a clock in milliseconds that never runs backwards (injected by tests). */
export interface LoopClock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}

export const threadLoopClock: LoopClock = Object.freeze({
  now: () => performance.now(),
  after: (ms: number, fn: () => void) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
});

/** Over this many frames late the loop starts its count again from now. */
const LATE_FRAMES_MAX = 4;

export class StepLoop {
  private cancel: (() => void) | null = null;
  private due = 0;
  /** The longest and the summed time frames took since the last `take`, and how many ran. */
  private load = { frames: 0, busyMs: 0, longestMs: 0, late: 0 };

  /** `frame` runs one frame at the clock's time (seconds) and says whether there is a next one. */
  constructor(
    private readonly hz: number,
    private readonly frame: (nowSeconds: number) => boolean,
    private readonly clock: LoopClock = threadLoopClock,
  ) {}

  get running(): boolean {
    return this.cancel !== null;
  }

  start(): void {
    if (this.cancel !== null) return;
    this.due = this.clock.now();
    this.next(0);
  }

  stop(): void {
    this.cancel?.();
    this.cancel = null;
  }

  /** What the frames took since the last call. */
  take(): { readonly frames: number; readonly busyMs: number; readonly longestMs: number; readonly late: number } {
    const out = this.load;
    this.load = { frames: 0, busyMs: 0, longestMs: 0, late: 0 };
    return out;
  }

  private next(ms: number): void {
    this.cancel = this.clock.after(ms, this.run);
  }

  private readonly run = (): void => {
    const started = this.clock.now();
    const going = this.frame(started / 1000);
    const ended = this.clock.now();
    const took = ended - started;
    this.load.frames += 1;
    this.load.busyMs += took;
    if (took > this.load.longestMs) this.load.longestMs = took;
    // Stopped from inside the frame, or the game ended.
    if (this.cancel === null) return;
    if (!going) {
      this.cancel = null;
      return;
    }
    const interval = 1000 / this.hz;
    this.due += interval;
    if (ended - this.due > interval * LATE_FRAMES_MAX) {
      this.load.late += 1;
      this.due = ended;
    }
    this.next(Math.max(0, this.due - ended));
  };
}
