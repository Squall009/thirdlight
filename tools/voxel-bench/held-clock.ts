/**
 * A page clock a tool holds: one drawn frame for each step of game time, however long the drawing takes. A machine
 * that draws in software (no graphics card) then shows, frame by frame, what a player at 60 Hz sees one after
 * another; only how long a frame takes is lost, and nothing here says anything about speed.
 *
 * `installHeldClock` runs in the page before its own scripts (`page.addInitScript`). Until `__holdClock()` the page
 * runs as it is; then `requestAnimationFrame` callbacks wait and `performance.now` stands still until
 * `__stepClock(ms)` moves both on and draws one frame.
 */

/** The page's hooks once the clock is installed. */
export interface HeldClockWindow {
  __holdClock(): void;
  /** Moves the clock on by `ms`, runs the frame that waits, and answers once the browser has presented it. */
  __stepClock(ms: number): Promise<void>;
}

/** One frame of game time at 60 Hz (ms). */
export const FRAME_MS = 1000 / 60;

/** Runs in the page: it uses nothing from this module. */
export function installHeldClock(): void {
  const w = window as unknown as HeldClockWindow;
  const raf = window.requestAnimationFrame.bind(window);
  const caf = window.cancelAnimationFrame.bind(window);
  const now = performance.now.bind(performance);
  let held = false;
  let at = 0;
  // Ids of waiting callbacks are negative, so a cancel tells them from the browser's own.
  let next = -1;
  let waiting: { id: number; run: FrameRequestCallback }[] = [];
  const wait = (run: FrameRequestCallback): number => {
    waiting.push({ id: next, run });
    next -= 1;
    return next + 1;
  };
  performance.now = () => (held ? at : now());
  window.requestAnimationFrame = (run) => (held ? wait(run) : raf((t) => (held ? void wait(run) : run(t))));
  window.cancelAnimationFrame = (id) => {
    if (id < 0) waiting = waiting.filter((x) => x.id !== id);
    else caf(id);
  };
  w.__holdClock = () => {
    at = now();
    held = true;
  };
  w.__stepClock = (ms) =>
    new Promise((done) => {
      raf(() => {
        at += ms;
        const run = waiting;
        waiting = [];
        for (const x of run) x.run(at);
        raf(() => done());
      });
    });
}
