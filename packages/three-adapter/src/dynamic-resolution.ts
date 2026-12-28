/**
 * Dynamic resolution: the render scale lowered while the GPU takes longer
 * than a frame's budget, raised again when it has room. Pure (no three.js):
 * the adapter feeds it each drawn frame and draws the next one at the scale
 * it answers.
 *
 * What it reads: the GPU's time per frame (timestamp queries, `gpu-timing.ts`)
 * where the renderer measures it (the only load a lower resolution relieves),
 * plus what passes in encoders of their own cost by their own timestamps
 * (`gpu-pass-times.ts`): they take from the same frame, so the scale has to
 * leave them room though it cannot make them cheaper.
 * Timestamps do not hold everything a frame costs the GPU (what no pass is
 * timed for, the browser's own drawing). Frames that keep coming late though
 * the page was ready for them say what is missing: the GPU then needs the
 * whole budget, and the difference is counted on top from there on. Where the
 * page's own work fills most of the budget, what it does besides and the
 * browser's thread that takes its draws are as likely late, and no more is
 * counted than goes with what is timed ({@link unseenMost}): a card timed at a
 * fifth of the budget is not what those frames waited for. And where the
 * lowest scale did not end them it was not the pixels: they are let be for a
 * while, and the picture is drawn at the scale its timed work allows.
 * Without GPU timing (WebGL 2 without the disjoint timer extension) it reads
 * the time between frames, and only counts a slow frame as the GPU's when
 * the page's own work was well inside the budget (a frame slow on the CPU
 * gets nothing from fewer pixels), or when such late frames keep coming.
 *
 * Never thrash (Unity's and Unreal's dynamic resolution have the same three
 * guards): decisions are made on windows of frames, not single frames; a
 * step down needs two slow windows in a row, a step up a longer run of fast
 * ones *predicted* to stay inside the budget at the higher scale (GPU time
 * grows with the pixels, the scale squared); and an up step undone by a down
 * step soon after doubles the wait before the next up step.
 */

/** The decision window: long enough to average a resolve's frames, short enough to react within half a second. */
export const DRS_WINDOW_MS = 250;
/** Scales are multiples of this, and the ends of the range (a step per decision, never per frame). */
export const DRS_STEP = 0.05;
/** A window is over budget past this share of it (the rest is headroom for spikes). */
export const DRS_OVER = 0.9;
/** A step down aims at this share of the budget. */
export const DRS_DOWN_TARGET = 0.8;
/** A step up is taken only when the load at the higher scale is predicted under this share of a 60 Hz frame's budget (`upTarget`). */
export const DRS_UP_TARGET = 0.7;
/** Slow windows in a row before a step down. */
export const DRS_DOWN_WINDOWS = 2;
/**
 * Fast windows in a row before a step up (doubled after an up step that did not hold, up to `DRS_UP_WINDOWS_MAX`),
 * each worth the frames a 60 Hz page draws in it: a page held at 30 waits twice as long, for as many frames.
 */
export const DRS_UP_WINDOWS = 6;
export const DRS_UP_WINDOWS_MAX = 48;
/** An up step followed by a down step within this time did not hold. */
export const DRS_HOLD_MS = 4000;
/** After this long without a down step the up wait is back to `DRS_UP_WINDOWS`. */
export const DRS_SETTLE_MS = 20000;
/** The largest single up step (a big jump from a short sample could overshoot). */
export const DRS_MAX_UP = 0.25;
/** The frame time a window's worth in frames is counted at (ms). */
const DRS_FRAME_60_MS = 1000 / 60;

/**
 * The share of the budget a step up may be predicted to fill. The room it leaves is the milliseconds a 60 Hz frame leaves:
 * as a share of a frame shown for two refreshes it would be twice that, and since a part of the load does not follow the
 * pixels, a scale once lowered for a busy moment then had no way back though a third of the frame stood empty. Never past
 * what a step down aims at.
 */
export function upTarget(budget: number): number {
  return Math.max(DRS_UP_TARGET, Math.min(DRS_DOWN_TARGET, 1 - ((1 - DRS_UP_TARGET) * DRS_FRAME_60_MS) / budget));
}
/** Without GPU timing: a frame interval past this share of the budget is a missed frame. */
export const DRS_FRAME_SLOW = 1.2;
/** The page's work under this share of the budget leaves the slow frame to the GPU. */
export const DRS_CPU_SHARE = 0.6;
/** Without GPU timing: the fixed step (there is no load to aim at). */
export const DRS_FRAME_STEP = 0.1;
/** Late frames the page was ready for are looked for over this many windows (four seconds; at most 32, a bit each) ... */
const WAIT_WINDOWS = 16;
/** ... and are the GPU's when this many of them had one: a hitch or two is not a GPU over its budget. */
const WAIT_LEAST = 4;
/** What they said is missing from the timestamps is forgotten after this long without one, twice as long each time it had to be learned again. */
const UNSEEN_HOLD_MS = 30_000;
const UNSEEN_HOLD_MAX_MS = 480_000;
/** What the timestamps may miss of a frame (ms) where the page is busy too: so much, and this share of what they hold. */
const UNSEEN_MOST_MS = 2;
const UNSEEN_MOST_SHARE = 0.5;
const unseenMost = (timedMs: number): number => UNSEEN_MOST_MS + UNSEEN_MOST_SHARE * timedMs;
/** Late frames that go on at the lowest scale are not the pixels' while what is timed fills less than this share of the budget, and are let be for this long (ms). */
const PIXELS_LEAST_SHARE = 0.5;
const LET_BE_MS = 480_000;
/** The share of a frame's GPU time that does not follow the pixels (shadow maps, the light's update, the upscale), for what the lowest scale would need. */
const FIXED_SHARE = 0.3;

export interface DynamicResolutionFrame {
  /** performance.now() of the frame. */
  readonly now: number;
  /** GPU ms per frame resolved since the last call (null: none resolved). */
  readonly gpuMs: number | null;
  /** GPU ms sent for this frame in passes the renderer does not time (they time themselves: `gpu-pass-times.ts`). */
  readonly besideMs?: number;
  /** Whether the renderer measures GPU time at all (else the frame interval stands in). */
  readonly measuresGpu: boolean;
  /** Time since the last drawn frame (null: the first). */
  readonly intervalMs: number | null;
  /** The page's own work for the frame (ms). */
  readonly cpuMs: number;
  /** The frame's budget (ms): the frame-rate cap's, else 60 fps. */
  readonly budgetMs: number;
  /** Frames since the last call that came late though the page was ready for them (`FramePacingStats.waitedFrames`; absent: not known). */
  readonly waited?: number;
}

export interface DynamicResolutionState {
  readonly scale: number;
  readonly source: 'gpu' | 'frame' | null;
  /** The last window's load (GPU ms with what its timestamps miss, or frame ms without GPU timing). */
  readonly loadMs: number | null;
  /** Of it, what late frames said the timestamps miss (ms). */
  readonly unseenMs: number;
  readonly stepsDown: number;
  readonly stepsUp: number;
  /** Windows of fast frames the next up step waits for. */
  readonly upWait: number;
  /** A forced load is being added (`stress`; a diagnostic). */
  readonly stressed: boolean;
}

const quantize = (s: number): number => Number((Math.round(s / DRS_STEP) * DRS_STEP).toFixed(4));
const floorStep = (s: number): number => Number((Math.floor(s / DRS_STEP + 1e-6) * DRS_STEP).toFixed(4));

export class DynamicResolution {
  private scale: number;
  private min: number;
  private max: number;
  private windowStart: number | null = null;
  private gpuSum = 0;
  private gpuN = 0;
  private besideSum = 0;
  private intervalSum = 0;
  private intervalN = 0;
  private cpuSum = 0;
  private cpuN = 0;
  private measuresGpu = false;
  private slow = 0;
  private fast = 0;
  private upWait = DRS_UP_WINDOWS;
  private lastUpAt = -Infinity;
  private lastDownAt = -Infinity;
  private stepsDown = 0;
  private stepsUp = 0;
  private loadMs: number | null = null;
  private source: 'gpu' | 'frame' | null = null;
  private stressUntil = -Infinity;
  private stressFrom = Infinity;
  private stressPending = 0;
  private lastNow = 0;
  private budget = 0;
  /** Whether each of the last windows had a frame the page waited for (a bit each, the newest lowest), and this window's. */
  private waits = 0;
  private waited = false;
  private unseen = 0;
  private unseenHold = UNSEEN_HOLD_MS;
  private waitedAt = -Infinity;
  private forgotAt = -Infinity;
  /** The late frames counted last came at the lowest scale, and until when none are counted since that did not end them. */
  private atLeast = false;
  private letBeUntil = -Infinity;

  constructor(min: number, max: number) {
    this.min = min;
    this.max = Math.max(min, max);
    this.scale = this.max;
  }

  /** The range (the project's or player's render scale is the most): the scale is kept inside it. */
  setRange(min: number, max: number): void {
    this.min = min;
    this.max = Math.max(min, max);
    this.scale = Math.min(this.max, Math.max(this.min, this.scale));
  }

  /** Start again at the most (a new range from a setting, dynamic resolution turned on). */
  reset(): void {
    this.scale = this.max;
    this.windowStart = null;
    this.slow = 0;
    this.fast = 0;
    this.upWait = DRS_UP_WINDOWS;
    this.waits = 0;
    this.unseen = 0;
    this.unseenHold = UNSEEN_HOLD_MS;
    this.atLeast = false;
    this.letBeUntil = -Infinity;
    this.clearWindow();
  }

  /** What the GPU needs for a frame at the scale drawn now (ms; null: not measured). */
  gpuMs(): number | null {
    return this.source === 'gpu' ? this.loadMs : null;
  }

  /** What it would need at the lowest scale of the range (ms; null: not measured). */
  leastGpuMs(): number | null {
    const now = this.gpuMs();
    return now === null ? null : now * (FIXED_SHARE + (1 - FIXED_SHARE) * (this.min / this.scale) ** 2);
  }

  /**
   * A diagnostic: for `ms` from the next frame on, every frame counts as two
   * budgets slower than it was — a forced overload (`?slowFrames=`), so a test
   * sees the scale step down and, after it, back up.
   */
  stress(ms: number): void {
    this.stressPending = ms;
  }

  current(): number {
    return this.scale;
  }

  state(): DynamicResolutionState {
    return { scale: this.scale, source: this.source, loadMs: this.loadMs, stepsDown: this.stepsDown, stepsUp: this.stepsUp, upWait: this.upWait, unseenMs: this.unseen, stressed: this.lastNow >= this.stressFrom && this.lastNow < this.stressUntil };
  }

  /** One drawn frame; the scale to draw the next one at. */
  frame(f: DynamicResolutionFrame): number {
    this.lastNow = f.now;
    if (this.stressPending > 0) {
      this.stressFrom = f.now;
      this.stressUntil = f.now + this.stressPending;
      this.stressPending = 0;
    }
    if (this.windowStart === null) this.windowStart = f.now;
    // Frames are to come faster than before: the scale they fit at is taken now, not after two windows of late ones.
    if (f.budgetMs < this.budget * DRS_OVER && this.source === 'gpu' && this.loadMs !== null && this.loadMs > f.budgetMs * DRS_OVER) {
      this.down(f.now, this.aim(f.budgetMs, this.loadMs));
      this.windowStart = f.now;
      this.clearWindow();
    }
    this.budget = f.budgetMs;
    if ((f.waited ?? 0) > 0) this.waited = true;
    const stress = f.now >= this.stressFrom && f.now < this.stressUntil ? f.budgetMs * 2 : 0;
    this.measuresGpu = f.measuresGpu;
    if (f.gpuMs !== null) {
      this.gpuSum += f.gpuMs + stress;
      this.gpuN += 1;
    }
    if (f.intervalMs !== null) {
      this.intervalSum += f.intervalMs + stress;
      this.intervalN += 1;
    }
    this.besideSum += f.besideMs ?? 0;
    this.cpuSum += f.cpuMs;
    this.cpuN += 1;
    if (f.now - this.windowStart < DRS_WINDOW_MS) return this.scale;
    this.decide(f.now, f.budgetMs);
    this.windowStart = f.now;
    this.clearWindow();
    return this.scale;
  }

  private clearWindow(): void {
    this.gpuSum = 0;
    this.gpuN = 0;
    this.besideSum = 0;
    this.intervalSum = 0;
    this.intervalN = 0;
    this.cpuSum = 0;
    this.cpuN = 0;
  }

  private decide(now: number, budget: number): void {
    if (now - this.lastDownAt > DRS_SETTLE_MS) this.upWait = DRS_UP_WINDOWS;
    const waiting = this.keepsWaiting(now);
    const cpu = this.cpuSum / Math.max(1, this.cpuN);
    if (this.measuresGpu) {
      // A window without a resolved GPU time (resolves lag a few frames) decides nothing.
      if (this.gpuN === 0) return;
      const timed = this.gpuSum / this.gpuN + this.besideSum / this.cpuN;
      if (waiting) this.unseen = this.notThePixels(now, timed, budget) ? 0 : Math.max(this.unseen, budget - timed);
      // (Also what was learned while the page had less to do.)
      if (cpu >= budget * DRS_CPU_SHARE) this.unseen = Math.min(this.unseen, unseenMost(timed));
      const load = timed + this.unseen;
      this.source = 'gpu';
      this.loadMs = load;
      if (load > budget * DRS_OVER) {
        this.fast = 0;
        // Two slow windows, or late frames over several.
        if (++this.slow < DRS_DOWN_WINDOWS && !waiting) return;
        this.down(now, this.aim(budget, load));
        return;
      }
      this.slow = 0;
      if (this.scale >= this.max) return;
      const fits = this.scale * Math.sqrt((budget * upTarget(budget)) / load);
      const up = Math.min(this.scale + DRS_MAX_UP, fits >= this.max ? this.max : floorStep(fits));
      if (up <= this.scale + 1e-6) {
        this.fast = 0;
        return;
      }
      if ((this.fast += Math.min(1, DRS_FRAME_60_MS / budget)) < this.upWait - 1e-6) return;
      this.up(now, up);
      return;
    }
    if (this.intervalN === 0) return;
    const interval = this.intervalSum / this.intervalN;
    this.source = 'frame';
    this.loadMs = interval;
    if (waiting || (interval > budget * DRS_FRAME_SLOW && cpu < budget * DRS_CPU_SHARE)) {
      this.fast = 0;
      if (++this.slow < DRS_DOWN_WINDOWS && !waiting) return;
      this.down(now, this.scale - DRS_FRAME_STEP);
      return;
    }
    this.slow = 0;
    if (this.scale >= this.max || interval > budget * DRS_FRAME_SLOW) {
      this.fast = 0;
      return;
    }
    // No load to aim at: a fixed step, after twice the wait (a step that does not hold costs a visible change).
    if (++this.fast < this.upWait * 2) return;
    this.up(now, this.scale + DRS_FRAME_STEP);
  }

  /** GPU time follows the pixels: the scale that brings `load` to the target share of `budget`, at least one step down. */
  private aim(budget: number, load: number): number {
    return Math.min(floorStep(this.scale * Math.sqrt((budget * DRS_DOWN_TARGET) / load)), this.scale - DRS_STEP);
  }

  /**
   * Whether frames the page was ready for came late in enough of the last windows, asked once a window. The windows are
   * then looked at anew: what the next ones hold is the next scale's. Long without one, what they said is forgotten
   * (the scene that needed it may be gone).
   */
  private keepsWaiting(now: number): boolean {
    if (now < this.letBeUntil) this.waited = false;
    this.waits = ((this.waits << 1) | (this.waited ? 1 : 0)) & ((1 << WAIT_WINDOWS) - 1);
    if (this.waited) this.waitedAt = now;
    this.waited = false;
    let n = 0;
    for (let bits = this.waits; bits !== 0; bits &= bits - 1) n += 1;
    if (n >= WAIT_LEAST) {
      this.waits = 0;
      if (this.unseen === 0) this.unseenHold = now - this.forgotAt < this.unseenHold ? Math.min(UNSEEN_HOLD_MAX_MS, this.unseenHold * 2) : UNSEEN_HOLD_MS;
      return true;
    }
    if (this.unseen > 0 && now - this.waitedAt > this.unseenHold) {
      this.unseen = 0;
      this.forgotAt = now;
    }
    return false;
  }

  /** Whether late frames that keep coming (`timed`: what the timestamps hold of a frame) came at the lowest scale the last time already: fewer pixels do not end them. */
  private notThePixels(now: number, timed: number, budget: number): boolean {
    const before = this.atLeast;
    this.atLeast = this.scale <= this.min + 1e-6;
    if (!before || !this.atLeast || timed >= budget * PIXELS_LEAST_SHARE) return false;
    this.atLeast = false;
    this.letBeUntil = now + LET_BE_MS;
    return true;
  }

  private down(now: number, to: number): void {
    const next = Math.max(this.min, quantize(to));
    this.slow = 0;
    this.fast = 0;
    if (next >= this.scale) return;
    if (now - this.lastUpAt < DRS_HOLD_MS) this.upWait = Math.min(DRS_UP_WINDOWS_MAX, this.upWait * 2);
    this.scale = next;
    this.lastDownAt = now;
    this.stepsDown += 1;
  }

  private up(now: number, to: number): void {
    // The most need not be a multiple of the step (two thirds of the screen is not): it is reached all the same.
    const next = to >= this.max ? this.max : quantize(to);
    this.fast = 0;
    if (next <= this.scale) return;
    this.scale = next;
    this.lastUpAt = now;
    this.stepsUp += 1;
  }
}

/** The page flag that forces slow frames for this many seconds after the first one (`?slowFrames=3`; a diagnostic of dynamic resolution). */
export const SLOW_FRAMES_URL_PARAM = 'slowFrames';

/** The forced overload a page's query string asks for (ms; 0: none). */
export function slowFramesFromUrl(search: string): number {
  const v = Number(new URLSearchParams(search).get(SLOW_FRAMES_URL_PARAM));
  return Number.isFinite(v) && v > 0 ? Math.min(600, v) * 1000 : 0;
}
