/**
 * The rate a page can hold: every refresh, or every second, third, ... one.
 *
 * On a 120 Hz display a page that needs 9 ms a frame draws some frames after one refresh and some after two; the
 * picture moves unevenly though it averages 100 frames a second, and 60 even ones look smoother. So a page that keeps
 * missing refreshes draws every second one (then every third) for as long as it needs to, never fewer a second than it
 * is told: a quality level that promises a rate keeps to it, late frames and all, and any other goes down to
 * {@link HELD_FRAME_RATE}.
 *
 * It goes back up when the page's own work would fit the shorter time, after a while that doubles each time the
 * faster rate did not hold (what the GPU needs is not known here, only that the rate was missed).
 */
import { HELD_FRAME_RATE } from '@thirdlight/project-model';

/** The rate a page is kept at least at counts as met this far under it (displays run at 59.94). */
const LEAST_SHARE = 0.98;
/** Drawn frames the rate is judged over. */
const WINDOW = 120;
/** The share of a window's frames that may come late. */
const LATE_SHARE = 0.1;
/** A frame this share of a refresh past its time missed it (of a cap's interval, where that is more). */
const LATE_BY = 0.6;
const LATE_BY_INTERVAL = 0.25;
/** A gap longer than this (ms) is a stall or a hidden page, not the rate. */
const STALL_MS = 250;
/** The share of the shorter interval the page's work may take (its dearer frames) for the faster rate to be tried. */
const FITS_SHARE = 0.75;
/** Time (ms) at a slower rate before the faster one is tried again: at first, and at most. */
const HOLD_MS = 10_000;
const HOLD_MAX_MS = 320_000;

export class SteadyRate {
  /** The fewest frames a second it goes down to. */
  least: number = HELD_FRAME_RATE;
  /** Refreshes a drawn frame is shown for. */
  every = 1;
  private last = Number.NaN;
  private frames = 0;
  private late = 0;
  private readonly work = new Float64Array(WINDOW);
  private worked = 0;
  private hold = HOLD_MS;
  private since = 0;

  /** The page's own work in the frame just drawn (ms). */
  did(ms: number): void {
    if (this.worked < WINDOW) this.work[this.worked++] = ms;
  }

  /** A frame is drawn at `t` (ms) on a display of `displayMs`, asked for every `intervalMs` at least (0: every refresh). */
  drew(t: number, displayMs: number, intervalMs: number): void {
    const gap = t - this.last;
    this.last = t;
    if (!(displayMs > 0) || !(gap > 0)) return;
    if (gap > STALL_MS) {
      this.judgeAnew();
      return;
    }
    this.frames += 1;
    // A cap between two divisions of the display alternates them: the longer of the two is on time.
    const expected = Math.max(this.every, Math.ceil(intervalMs / displayMs - 0.1)) * displayMs;
    if (gap > expected + Math.max(LATE_BY * displayMs, LATE_BY_INTERVAL * intervalMs)) this.late += 1;
    if (this.frames < WINDOW) return;
    if (this.late > LATE_SHARE * WINDOW) this.slower(t, displayMs, intervalMs);
    else if (this.every > 1) this.faster(t, displayMs);
    this.judgeAnew();
  }

  private slower(t: number, displayMs: number, intervalMs: number): void {
    // From the rate drawn now: one a cap already holds below the display's is divided further.
    const next = Math.max(this.every, Math.round(intervalMs / displayMs)) + 1;
    if (1000 / (next * displayMs) < this.least * LEAST_SHARE) return;
    // Missed again soon after it was tried: longer until the next try.
    this.hold = t - this.since < this.hold ? Math.min(HOLD_MAX_MS, this.hold * 2) : HOLD_MS;
    this.every = next;
    this.since = t;
  }

  private faster(t: number, displayMs: number): void {
    if (t - this.since < this.hold) return;
    const w = this.work.subarray(0, this.worked).sort();
    if (w.length > 0 && w[Math.floor(w.length * 0.95)]! > (this.every - 1) * displayMs * FITS_SHARE) return;
    this.every -= 1;
    this.since = t;
  }

  private judgeAnew(): void {
    this.frames = 0;
    this.late = 0;
    this.worked = 0;
  }
}
