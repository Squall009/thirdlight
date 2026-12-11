/**
 * The simulation worker's frames while the page is hidden.
 *
 * The page drives the worker's frames from its animation frames, which stop
 * in a hidden tab. The page says when it is hidden; the worker then drives
 * itself at the project's hidden rate (`HiddenFloor`) on its own clock, set
 * to the page's at that moment so game time does not jump, and sends the
 * page nothing to draw. The change reaches the scripts as input at the next
 * step (`ctx.input.pageHidden()`). Each hidden frame catches up its own
 * interval, so game time keeps pace with real time; on return the page's
 * frames take over with the usual bound.
 */
import { HiddenFloor, type FloorTimers } from '@thirdlight/runtime';
import type { TickInputSource } from './tick-input';

export interface HiddenDriverOptions {
  /** Frames a second while hidden. */
  readonly hz: number;
  /** The worker's clock (seconds). */
  readonly clock: () => number;
  /** One frame at the page's time `now` (seconds) that may catch up `catchUpSeconds` of game time. */
  readonly frame: (now: number, catchUpSeconds: number) => void;
  /** The live input (null for a replay, whose frames say when its page was hidden). */
  readonly input: TickInputSource | null;
  readonly timers?: FloorTimers;
}

export interface HiddenDriver {
  /** The page was hidden or shown at its time `now` (seconds). */
  set(hidden: boolean, now: number): void;
  stop(): void;
}

export function createHiddenDriver(o: HiddenDriverOptions): HiddenDriver {
  let offset = 0;
  const floor: HiddenFloor = new HiddenFloor(o.hz, () => o.frame(o.clock() + offset, floor.catchUpSeconds), o.timers);
  return {
    set(hidden: boolean, now: number): void {
      if (hidden === floor.hidden) return;
      offset = now - o.clock();
      // The change rides on the next step's input; a hidden page holds no keys.
      o.input?.push({ stepIndex: 0, input: { hidden } });
      floor.set(hidden);
    },
    stop: () => floor.stop(),
  };
}

/** Tell `onChange` when this page is hidden or shown (nothing where there is no document); returns the unwatch. */
export function watchPageVisibility(onChange: (hidden: boolean) => void): () => void {
  const doc = (globalThis as { document?: { hidden: boolean; addEventListener(t: string, fn: () => void): void; removeEventListener(t: string, fn: () => void): void } }).document;
  if (doc === undefined || typeof doc.addEventListener !== 'function') return () => undefined;
  const fn = (): void => onChange(doc.hidden);
  doc.addEventListener('visibilitychange', fn);
  if (doc.hidden) fn();
  return () => doc.removeEventListener('visibilitychange', fn);
}
