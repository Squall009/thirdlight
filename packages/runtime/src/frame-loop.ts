/**
 * The runtime's animation-frame driver: the one rAF loop a running runtime
 * owns, paced by the game's frame-rate cap (`FramePacer`), with `ctx.display`
 * over that pacer. It sits apart from the runtime so the loop's install,
 * cancel and pacing stay one small piece the runtime only starts and stops.
 */
import type { FrameRateCap } from '@thirdlight/project-model';

import { displayControlOf, FramePacer } from './frame-pacing';
import { HiddenFloor, type FloorTimers } from './hidden-floor';
import type { BehaviorDisplay } from './types-behavior-world';

export function hasRaf(): boolean {
  return typeof globalThis.requestAnimationFrame === 'function';
}

/** The page's clock in seconds (null: no `performance.now`, the host must inject one). */
export function defaultClock(): (() => number) | null {
  const p = globalThis.performance;
  if (p && typeof p.now === 'function') return () => p.now() / 1000;
  return null;
}

/** What the loop asks of the runtime it drives. */
export interface FrameLoopHost {
  /** Whether frames still run (a stop, a dispose or a fail-stop ends the loop). */
  running(): boolean;
  /** The runtime's clock (seconds): game time follows it, not the paced frames. */
  clock(): number;
  /** One frame update at `t` seconds (`catchUpSeconds`: the frame's catch-up bound, absent: the usual one). */
  runFrame(t: number, catchUpSeconds?: number): void;
  /** The page was hidden or shown (an input event for the next step). */
  visibility(hidden: boolean): void;
}

/** The part of the page's document the loop watches (absent in a worker or Node). */
interface VisibilitySource {
  readonly hidden: boolean;
  addEventListener(type: 'visibilitychange', fn: () => void): void;
  removeEventListener(type: 'visibilitychange', fn: () => void): void;
}

export class FrameLoop {
  /** Which animation frames draw under the game's frame-rate cap. */
  readonly pacer: FramePacer;
  /** `ctx.display` over the pacer. */
  readonly display: BehaviorDisplay;
  private rafId: number | null = null;
  /** The frames while the page is hidden (no animation frames run then). */
  private readonly floor: HiddenFloor;
  private page: VisibilitySource | null = null;

  /** `hiddenHz`: frames a second while the page is hidden (the project's `hidden_step_hz`). */
  constructor(
    cap: FrameRateCap | null,
    private readonly host: FrameLoopHost,
    hiddenHz: number,
    timers?: FloorTimers,
  ) {
    this.pacer = new FramePacer(cap);
    this.display = displayControlOf(this.pacer);
    this.floor = new HiddenFloor(hiddenHz, () => {
      if (this.host.running()) this.host.runFrame(this.host.clock(), this.floor.catchUpSeconds);
    }, timers);
  }

  /** The page is hidden: frames come from the hidden rate's timer and draw nothing. */
  get hidden(): boolean {
    return this.floor.hidden;
  }

  /**
   * Install the loop: exactly one live rAF callback while running (the wall anchor is set on its first frame),
   * and the page's visibility watched (`page`: the document, absent where there is none).
   */
  start(page: VisibilitySource | null = (globalThis as { document?: VisibilitySource }).document ?? null): void {
    this.rafId = globalThis.requestAnimationFrame(this.onFrame);
    if (page === null || typeof page.addEventListener !== 'function') return;
    this.page = page;
    page.addEventListener('visibilitychange', this.onVisibility);
    if (page.hidden) this.onVisibility();
  }

  /** Cancel the loop (its pending callback removed, the hidden frames stopped). */
  cancel(): void {
    this.cancelRaf();
    this.floor.stop();
    this.page?.removeEventListener('visibilitychange', this.onVisibility);
    this.page = null;
  }

  private cancelRaf(): void {
    if (this.rafId !== null) {
      const caf = globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') caf(this.rafId);
      this.rafId = null;
    }
  }

  private readonly onVisibility = (): void => {
    const page = this.page;
    if (page === null || !this.host.running() || !this.floor.set(page.hidden)) return;
    this.host.visibility(page.hidden);
    // Shown again: the animation frames take over (the clock drops what one frame cannot catch up).
    if (page.hidden) this.cancelRaf();
    else this.rafId = globalThis.requestAnimationFrame(this.onFrame);
  };

  /** A frame early for the frame-rate cap runs nothing: its steps run in the next drawn frame (game time is the clock's). */
  private readonly runs = (_t: number, _now: number, draws: boolean): void => {
    if (!draws || !this.host.running() || this.floor.hidden) return;
    const t = this.host.clock();
    this.host.runFrame(t);
    this.pacer.worked((this.host.clock() - t) * 1000);
  };

  private readonly onFrame = (ts?: number): void => {
    if (!this.host.running()) return; // cancelled
    if (this.floor.hidden) return; // the hidden rate's timer drives
    const now = this.host.clock() * 1000;
    try {
      this.pacer.runs(typeof ts === 'number' ? ts : now, now, this.runs);
    } finally {
      // The loop reschedules itself, so stop/dispose cancelling it leaves no duplicate loop. A frame whose presentation
      // throws ends itself alone (the browser logs it): with no frame after it the game would stand still, unsaid.
      if (this.host.running() && !this.floor.hidden) this.rafId = globalThis.requestAnimationFrame(this.onFrame);
    }
  };
}
