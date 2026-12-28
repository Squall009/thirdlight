/**
 * The rate a page can hold: every refresh, or every second, third, ... one.
 *
 * On a 120 Hz display a page that needs 9 ms a frame draws some frames after one refresh and some after two; the
 * picture moves unevenly though it averages 100 frames a second, and 60 even ones look smoother. So a page that keeps
 * missing refreshes draws every second one (then every third) for as long as it needs to, never fewer a second than it
 * is told: a quality level that promises a rate keeps to it, late frames and all, and any other goes down to
 * {@link HELD_FRAME_RATE}. Where many frames miss even that one, waiting for it evens nothing out: they are drawn as
 * they come ({@link SteadyRate.missed}), the quick ones sooner, until nearly all of them come in time for a rate again.
 * That one is then tried, and not soon again if it does not hold: frames that wait miss a rate more often than those
 * that did not said they would.
 *
 * A few late frames in every window, window after window, are a judder too: a GPU that needs 17.2 ms of a 16.7 ms
 * refresh misses one in thirty for as long as it runs. That rate is given up as well where the one below still is a
 * fast one, or where the GPU is known to need longer than the refresh. Late frames of the page's own are not worth half
 * of 60: they come and go.
 *
 * Resolution goes first: while the GPU would fit the refresh at the lowest resolution it may draw at, late frames are
 * dynamic resolution's to end, and it is given time to.
 *
 * It goes back up when the page's own work and what the GPU needs would fit the shorter time, after a while that doubles
 * each time the faster rate did not hold.
 */
import { HELD_FRAME_RATE } from '@thirdlight/project-model';

/** The rate a page is kept at least at counts as met this far under it (displays run at 59.94). */
const LEAST_SHARE = 0.98;
/** A rate that is still a fast one: a light judder above it is given up for it whatever caused it. */
const FAST_RATE = 60;
/** Drawn frames the rate is judged over, and one just raised (a try that fails is to be over soon). */
const WINDOW = 120;
const TRIAL_WINDOW = 40;
/** The share of a window's frames that may come late: past it the rate is given up. */
const LATE_SHARE = 0.1;
/** The share of them at the slowest rate past which no frame waits for it: several a second, whatever the others keep to. */
const MISSED_SHARE = 0.2;
/** The share past which a window judders, and the windows in a row that make it steady (8 s at 60 Hz). */
const JUDDER_SHARE = 0.02;
const JUDDER_WINDOWS = 4;
/** Windows of late frames left to dynamic resolution where a lower one would do. */
const RESOLUTION_WINDOWS = 2;
/** A frame this share of a refresh past its time missed it (of a cap's interval, where that is more). */
const LATE_BY = 0.6;
const LATE_BY_INTERVAL = 0.25;
/** Refreshes between two frames told apart: no rate that is held is slower. */
const MOST_REFRESHES = 16;
/** A gap longer than this (ms) is a stall or a hidden page, not the rate. */
const STALL_MS = 250;
/** A callback this long (ms) after its frame time, or the page's work this long past the refresh a frame was due at, held the frame up. */
export const LATE_CALLBACK_MS = 2;
/** The share of the shorter interval the page's work may take (its dearer frames) for the faster rate to be tried. */
const FITS_SHARE = 0.75;
/** The share of an interval the GPU's time may take to fit it (what dynamic resolution keeps it under), and for the faster rate to be tried. */
const GPU_FITS_SHARE = 0.9;
const GPU_TRY_SHARE = 0.8;
/** Time (ms) at a slower rate before the faster one is tried again, and drawn as they come before frames wait again: at first, and at most. */
const HOLD_MS = 10_000;
const HOLD_MAX_MS = 320_000;

/** What the GPU needs for a frame now, and what it would at the lowest resolution it may draw at (ms; null: not known). */
export interface GpuNeeds {
  readonly nowMs: number | null;
  readonly leastMs: number | null;
}

export class SteadyRate {
  /** The fewest frames a second it goes down to. */
  least: number = HELD_FRAME_RATE;
  /** Refreshes a drawn frame is shown for. */
  every = 1;
  /** So many frames take longer than that, the most there is, that they are drawn as they come. */
  missed = false;
  /** When they began to be, for how long at least, and when they last waited again. */
  private missedAt = 0;
  private missedFor = HOLD_MS;
  private waitedAt = Number.NEGATIVE_INFINITY;
  private gpuMs: number | null = null;
  private gpuLeastMs: number | null = null;
  private last = Number.NaN;
  private frames = 0;
  private late = 0;
  /** The window's frames by the refreshes since the one before. */
  private readonly after = new Uint16Array(MOST_REFRESHES + 1);
  private juddered = 0;
  private waited = 0;
  private trial = false;
  private readonly work = new Float64Array(WINDOW);
  private worked = 0;
  private ranAt = Number.NaN;
  /** When the page was done with the last frame. */
  private freeAt = Number.NaN;
  private hold = HOLD_MS;
  private since = 0;

  gpuNeeds(gpu: GpuNeeds): void {
    this.gpuMs = gpu.nowMs;
    this.gpuLeastMs = gpu.leastMs;
  }

  /** The time between frames at the rate held on a display of `displayMs`: that many refreshes, and never fewer frames a second than it goes down to, whatever the display is read as for a moment. */
  heldMs(displayMs: number): number {
    return Math.min(this.every * displayMs, 1000 / (this.least * LEAST_SHARE));
  }

  /** The page's own work in the frame just drawn (ms). */
  did(ms: number): void {
    if (this.worked < WINDOW) this.work[this.worked++] = ms;
    this.freeAt = this.ranAt + ms;
  }

  /**
   * A frame is drawn at `t` (ms), its callback run at `nowMs`, on a display of `displayMs`, asked for every
   * `intervalMs` at least (0: every refresh). True: it came late though the page was ready for it.
   */
  drew(t: number, nowMs: number, displayMs: number, intervalMs: number): boolean {
    const from = this.last;
    const freeAt = this.freeAt;
    this.last = t;
    this.ranAt = nowMs;
    if (!(displayMs > 0) || !(t > from)) return false;
    if (t - from > STALL_MS) {
      this.judgeAnew();
      return false;
    }
    this.frames += 1;
    this.after[Math.min(MOST_REFRESHES, Math.max(1, Math.round((t - from) / displayMs)))]! += 1;
    // A cap between two divisions of the display alternates them: the longer of the two is on time.
    const due = from + Math.max(this.heldMs(displayMs), Math.ceil(intervalMs / displayMs - 0.1) * displayMs);
    const late = t > due + Math.max(LATE_BY * displayMs, LATE_BY_INTERVAL * intervalMs);
    if (late) this.late += 1;
    if (this.frames >= (this.trial ? TRIAL_WINDOW : WINDOW)) {
      this.judge(t, displayMs, intervalMs);
      this.judgeAnew();
    }
    return late && nowMs - t <= LATE_CALLBACK_MS && freeAt <= due + LATE_CALLBACK_MS;
  }

  private judge(t: number, displayMs: number, intervalMs: number): void {
    const interval = Math.max(this.heldMs(displayMs), intervalMs);
    const late = this.late / this.frames;
    if (this.missed) {
      const every = this.inTimeFor();
      if (every > this.every || t - this.missedAt < this.missedFor) return;
      this.missed = false;
      this.every = every;
      this.since = this.waitedAt = t;
      this.trial = true;
      return;
    }
    const trial = this.trial;
    this.trial = false;
    this.juddered = late > JUDDER_SHARE ? this.juddered + 1 : 0;
    if (late > LATE_SHARE) {
      if (!trial && this.waited < RESOLUTION_WINDOWS && this.over(this.gpuMs, interval) === true && this.over(this.gpuLeastMs, interval) === false) this.waited += 1;
      else this.slower(t, displayMs, intervalMs, late);
      return;
    }
    this.waited = 0;
    if (this.juddered >= JUDDER_WINDOWS) {
      if (1000 / (this.below(displayMs, intervalMs) * displayMs) >= FAST_RATE * LEAST_SHARE || this.over(this.gpuLeastMs, interval) === true) this.slower(t, displayMs, intervalMs, late);
    } else if (this.every > 1) this.faster(t, displayMs);
  }

  /** The fewest refreshes in which nearly all of the window's frames came. */
  private inTimeFor(): number {
    let came = 0;
    let every = 0;
    while (every < MOST_REFRESHES && came < this.frames * (1 - LATE_SHARE)) came += this.after[++every]!;
    return every;
  }

  /** Whether a frame of the GPU's time runs past its share of an interval (null: not known). */
  private over(gpuMs: number | null, intervalMs: number, share = GPU_FITS_SHARE): boolean | null {
    return gpuMs === null ? null : gpuMs > intervalMs * share;
  }

  /** The refreshes a frame is shown for one rate further down: from the rate drawn now (one a cap already holds below the display's is divided further). */
  private below(displayMs: number, intervalMs: number): number {
    return Math.max(this.every, Math.round(intervalMs / displayMs)) + 1;
  }

  private slower(t: number, displayMs: number, intervalMs: number, late: number): void {
    const next = this.below(displayMs, intervalMs);
    if (1000 / (next * displayMs) < this.least * LEAST_SHARE) {
      if (this.every === 1 || late <= MISSED_SHARE) return;
      this.missedFor = t - this.waitedAt < this.missedFor ? Math.min(HOLD_MAX_MS, this.missedFor * 2) : HOLD_MS;
      this.missed = true;
      this.missedAt = t;
      return;
    }
    // Missed again soon after it was tried: longer until the next try.
    this.hold = t - this.since < this.hold ? Math.min(HOLD_MAX_MS, this.hold * 2) : HOLD_MS;
    this.every = next;
    this.since = t;
    this.juddered = 0;
    this.waited = 0;
  }

  private faster(t: number, displayMs: number): void {
    if (t - this.since < this.hold || this.over(this.gpuLeastMs, (this.every - 1) * displayMs, GPU_TRY_SHARE) === true) return;
    const w = this.work.subarray(0, this.worked).sort();
    if (w.length > 0 && w[Math.floor(w.length * 0.95)]! > (this.every - 1) * displayMs * FITS_SHARE) return;
    this.every -= 1;
    this.since = t;
    this.trial = true;
  }

  private judgeAnew(): void {
    this.frames = 0;
    this.late = 0;
    this.after.fill(0);
    this.worked = 0;
  }
}
