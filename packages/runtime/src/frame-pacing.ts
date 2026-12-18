/**
 * Frame pacing: which animation frames the page draws under the game's
 * frame-rate cap (`ctx.display`, the `frame_rate_cap` setting).
 *
 * The browser calls the page once per display refresh; under a cap the page
 * skips the callbacks that come early. The drawn frames keep to a fixed grid
 * of the cap's interval, so the average is the cap exactly on any display
 * faster than it: a 144 Hz display at 60 alternates two and three refreshes
 * per drawn frame instead of drifting to 72. A callback counts as on time
 * when it is less than half a refresh early (the refresh closest to the
 * grid), so the vsync jitter of a 60 Hz display at a 30 cap never moves a
 * draw to the neighbouring refresh.
 *
 * A cap at (or within 10 % above) the display's own rate draws every
 * callback: a 60 Hz display at a 60 cap, whose real rate is 59.9 or 60.05 Hz,
 * would otherwise slip a refresh every few seconds against the exact grid.
 *
 * The display's rate is read from the callbacks, and a page whose drawn
 * frames take longer than a refresh gets no callback for the refreshes it
 * worked through: its intervals are its own, not the display's. So the
 * estimate is the shortest cluster of the recent intervals (a few alike), and
 * it rises only on intervals that start at a skipped callback (no work in
 * them: one refresh exactly). A median of the intervals would read a slow
 * page's 33 ms as the display's, draw every callback under a 30 cap, and
 * then draw a fast frame one refresh after a slow one (40 Hz, not 30). A
 * display that truly slows mid-run without a skipped callback keeps the old
 * estimate; it draws the same frames either way.
 *
 * A drawn frame that comes a whole refresh late starts the grid again there:
 * the next one is a whole interval later, not a quick one to rejoin the old
 * grid (a frame that ran late would run late again in the shorter time).
 *
 * Game time is not paced: the simulation steps by the clock whenever a frame
 * runs, and a skipped frame's steps run in the next drawn one.
 *
 * The quality level drawn may cap the frames too (its `frameRateCap`, the
 * host tells it): the lower of the game's cap and the level's paces them, so
 * a player on an integrated GPU's low level draws at its 30 whatever the
 * game asks, and a game capped lower keeps its own.
 */
import { frameRateCapOf, type FrameRateCap } from '@thirdlight/project-model';

import type { BehaviorDisplay } from './types-behavior-world';

/** A callback at most this share of the cap's interval early draws (and at most half a refresh early). */
const EARLY_SHARE = 0.25;
/**
 * A cap at least this share of the display's rate draws every frame: the two
 * differ by clock drift and by the noise of the measured rate, not by intent.
 */
const DISPLAY_MATCH = 0.9;
/** Callback intervals the display's rate is read from (a dropped frame or a hitch does not move it). */
const DISPLAY_SAMPLES = 30;
/** Intervals that make a cluster: one or two short ones (a late callback's successor) are not the display. */
const CLUSTER_MIN = 3;
/**
 * A cluster's intervals lie within this ratio of its shortest (wide for vsync jitter, narrow enough that one
 * refresh and two never meet); a cluster this much above the estimate is the page's own interval, not the display's.
 */
const CLUSTER_BAND = 1.5;
/** A drawn frame this share of a refresh past the grid missed its refresh (on time is within half a refresh). */
const LATE_SHARE = 0.75;
/** The page flag that paces by the median of the callback intervals instead (an A/B against the old estimate). */
export const PACING_URL_PARAM = 'pacing';
/** How the display's rate is estimated: the short cluster (the default), or the median of the intervals. */
export type PacingEstimate = 'cluster' | 'median';
/** Callbacks the display's rate needs before pacing starts (every frame draws until then: a few at the start). */
const DISPLAY_MIN_SAMPLES = 5;

/** How the animation frames were paced (Play diagnostics). */
export interface FramePacingStats {
  /** The game's cap (frames per second; null: none, the display's rate). */
  readonly frameRateCap: FrameRateCap | null;
  /** A cap the page pins whatever the game sets (`?frameRateCap=`; absent: none pinned). */
  readonly pinned?: FrameRateCap | 'none';
  /** The quality level's cap (absent: the level sets none). */
  readonly levelCap?: FrameRateCap;
  /** Animation frames drawn and skipped (early for the cap) since the start. */
  readonly drawnFrames: number;
  readonly skippedFrames: number;
  /** The display's refresh interval (ms; the estimate pacing uses; 0: not known yet). */
  readonly displayMs: number;
  /** The last callbacks' intervals (ms): shortest, median and longest (absent: none yet). */
  readonly callbackMs?: { readonly least: number; readonly median: number; readonly most: number };
  /** The estimate pacing reads the display's rate with (absent: the short cluster, the default). */
  readonly estimate?: 'median';
}

export class FramePacer {
  /** The game's cap (null: none). */
  private cap: FrameRateCap | null;
  /** A cap the page pins for pacing whatever the game sets (undefined: the game's applies). */
  private pin: FrameRateCap | null | undefined = undefined;
  /** The quality level's cap (null: none). */
  private level: FrameRateCap | null = null;
  private drawn = 0;
  private skipped = 0;
  /** The grid time (ms) the next drawn frame is due at (NaN: anchor at the next frame). */
  private next = Number.NaN;
  private last = Number.NaN;
  private readonly deltas = new Float64Array(DISPLAY_SAMPLES);
  private readonly sorted = new Float64Array(DISPLAY_SAMPLES);
  private deltaCount = 0;
  private deltaAt = 0;
  /** Intervals that started at a skipped callback (the page did nothing in them: one refresh each). */
  private readonly idle = new Float64Array(DISPLAY_SAMPLES);
  private idleCount = 0;
  private idleAt = 0;
  private lastSkipped = false;
  private displayMs = 0;
  private mode: PacingEstimate = 'cluster';

  constructor(cap: FrameRateCap | null = null) {
    this.cap = cap;
  }

  /** The game's cap (null: none). */
  get frameRateCap(): FrameRateCap | null {
    return this.cap;
  }

  /** Set the game's cap (30, 60, 120, or null/0/'none' for none); false for another value (nothing changes). */
  setCap(fps: unknown): boolean {
    const cap = frameRateCapOf(fps);
    if (cap === undefined) return false;
    this.cap = cap;
    return true;
  }

  /** Pin pacing to a cap whatever the game sets (null: uncapped), or unpin it (undefined); false for another value. */
  pinCap(fps: unknown): boolean {
    if (fps === undefined) {
      this.pin = undefined;
      return true;
    }
    const cap = frameRateCapOf(fps);
    if (cap === undefined) return false;
    this.pin = cap;
    return true;
  }

  /** The quality level's cap (30, 60, 120, or null/0/'none' for none); false for another value (nothing changes). */
  setLevelCap(fps: unknown): boolean {
    const cap = frameRateCapOf(fps);
    if (cap === undefined) return false;
    this.level = cap;
    return true;
  }

  /** The cap the frames are paced by now (a pinned one, else the lower of the game's and the level's). */
  get pacingCap(): FrameRateCap | null {
    return this.effective();
  }

  /** The cap pacing follows now. */
  private effective(): FrameRateCap | null {
    return this.pin !== undefined ? this.pin : lowerCap(this.cap, this.level);
  }

  /** Pace by the median of the callback intervals (`median`), or by their short cluster (`cluster`, the default). */
  setEstimate(mode: PacingEstimate): void {
    this.mode = mode;
  }

  /** The display's refresh interval (ms) from the callbacks so far (0: not known yet). */
  private sampleDisplay(t: number): void {
    const dt = t - this.last;
    this.last = t;
    const idle = this.lastSkipped;
    if (!(dt > 0)) return;
    this.deltas[this.deltaAt] = dt;
    this.deltaAt = (this.deltaAt + 1) % DISPLAY_SAMPLES;
    if (this.deltaCount < DISPLAY_SAMPLES) this.deltaCount += 1;
    if (idle) {
      this.idle[this.idleAt] = dt;
      this.idleAt = (this.idleAt + 1) % DISPLAY_SAMPLES;
      if (this.idleCount < DISPLAY_SAMPLES) this.idleCount += 1;
    }
    const s = this.sortedOf(this.deltas, this.deltaCount);
    if (this.mode === 'median') {
      this.displayMs = s[s.length >> 1]!;
      return;
    }
    const cluster = shortestCluster(s);
    if (cluster === null) {
      if (this.displayMs === 0) this.displayMs = s[s.length >> 1]!;
    } else if (this.displayMs === 0 || cluster <= this.displayMs * CLUSTER_BAND) {
      // The first estimate, or the short cluster where it was (or shorter): follow it.
      this.displayMs = cluster;
    } else if (this.idleCount >= CLUSTER_MIN) {
      // The short intervals are gone: only idle intervals say the display itself slowed.
      const m = this.sortedOf(this.idle, this.idleCount);
      const idleMs = m[m.length >> 1]!;
      if (idleMs > this.displayMs * CLUSTER_BAND) this.displayMs = idleMs;
    }
  }

  private sortedOf(ring: Float64Array, n: number): Float64Array {
    const s = this.sorted.subarray(0, n);
    s.set(ring.subarray(0, n));
    return s.sort();
  }

  /** The animation frame at `t` (ms): true to draw it, false to skip it (early for the cap). */
  frame(t: number): boolean {
    this.sampleDisplay(t);
    const cap = this.effective();
    const interval = cap === null ? 0 : 1000 / cap;
    this.lastSkipped = false;
    if (cap === null || this.deltaCount < DISPLAY_MIN_SAMPLES || interval <= this.displayMs / DISPLAY_MATCH) {
      // Uncapped, the display's rate not known yet, or the display no faster than the cap: every frame draws
      // (the grid starts again when that changes).
      this.next = Number.NaN;
      this.drawn += 1;
      return true;
    }
    const late = this.mode === 'median' ? interval : this.displayMs * LATE_SHARE;
    if (!Number.isFinite(this.next) || t >= this.next + late) {
      // The first capped frame, or a refresh late (a slow frame or a hitch): the grid starts here.
      this.next = t + interval;
      this.drawn += 1;
      return true;
    }
    if (t < this.next - this.earlyMs(interval)) {
      this.skipped += 1;
      this.lastSkipped = true;
      return false;
    }
    this.next += interval;
    this.drawn += 1;
    return true;
  }

  /**
   * Whether the animation frame after the one at `t` (ms) is expected to
   * draw: a worker's tick sent then is answered in time for that draw, so
   * the input it samples reaches the screen a refresh later, not a cap's
   * interval later.
   */
  drawsNext(t: number): boolean {
    const cap = this.effective();
    if (cap === null || !Number.isFinite(this.next)) return true;
    return t + this.displayMs >= this.next - this.earlyMs(1000 / cap);
  }

  /** How early a frame may come and still draw: half a refresh (the closest refresh to the grid), at most a quarter interval. */
  private earlyMs(interval: number): number {
    return Math.min(interval * EARLY_SHARE, this.displayMs / 2);
  }

  stats(): FramePacingStats {
    return {
      frameRateCap: this.cap,
      ...(this.pin !== undefined ? { pinned: this.pin ?? 'none' } : {}),
      ...(this.level !== null ? { levelCap: this.level } : {}),
      drawnFrames: this.drawn,
      skippedFrames: this.skipped,
      displayMs: round3(this.displayMs),
      ...(this.deltaCount > 0 ? { callbackMs: this.callbackSpread() } : {}),
      ...(this.mode === 'median' ? { estimate: 'median' as const } : {}),
    };
  }

  private callbackSpread(): { least: number; median: number; most: number } {
    const s = this.sortedOf(this.deltas, this.deltaCount);
    return { least: round3(s[0]!), median: round3(s[s.length >> 1]!), most: round3(s[s.length - 1]!) };
  }
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * The display's interval from sorted callback intervals: the median of the shortest run of at least
 * {@link CLUSTER_MIN} intervals within {@link CLUSTER_BAND} of its first (null: no such run).
 */
function shortestCluster(sorted: Float64Array): number | null {
  for (let i = 0; i + CLUSTER_MIN <= sorted.length; i += 1) {
    const top = sorted[i]! * CLUSTER_BAND;
    let j = i;
    while (j < sorted.length && sorted[j]! <= top) j += 1;
    if (j - i >= CLUSTER_MIN) return sorted[(i + j) >> 1]!;
  }
  return null;
}

/** The estimate a page URL's search asks for (`?pacing=median`; absent or anything else: the default). */
export function pacingEstimateFromUrl(search: string): PacingEstimate {
  return new RegExp(`[?&]${PACING_URL_PARAM}=median(?:[&#]|$)`).test(search) ? 'median' : 'cluster';
}

/** The lower of two caps (null: none). */
function lowerCap(a: FrameRateCap | null, b: FrameRateCap | null): FrameRateCap | null {
  return a === null ? b : b === null ? a : (Math.min(a, b) as FrameRateCap);
}

/** The cap a pacing's stats say the frames follow: a pinned one (null: pinned uncapped), else the lower of the game's and the level's. */
export function pacedFrameRateCap(stats: Pick<FramePacingStats, 'frameRateCap' | 'pinned' | 'levelCap'>): FrameRateCap | null {
  if (stats.pinned !== undefined) return stats.pinned === 'none' ? null : stats.pinned;
  return lowerCap(stats.frameRateCap, stats.levelCap ?? null);
}

/** The frame rate a frame's time is measured against when nothing caps it (and the display's rate is not known). */
export const UNCAPPED_TARGET_FPS = 60;

/**
 * The time a drawn frame has (ms) under the pacing: the interval of the cap
 * the frames are paced by (a pinned one, else the lower of the game's and the
 * level's; none: 60 fps), and
 * never less than the display's refresh (a 50 Hz display, or a cap of 120 on
 * a 60 Hz one, draws no faster than the display). Dynamic resolution budgets
 * from it: measured against a shorter one, every frame of a capped or slower
 * display would look slow.
 */
export function frameTargetMs(stats: Pick<FramePacingStats, 'frameRateCap' | 'pinned' | 'levelCap' | 'displayMs'> | null | undefined): number {
  const cap = stats === null || stats === undefined ? null : pacedFrameRateCap(stats);
  return Math.max(1000 / (cap ?? UNCAPPED_TARGET_FPS), stats?.displayMs ?? 0);
}

/**
 * A page URL flag that pins the frame-rate cap whatever the game sets
 * (`?frameRateCap=none|30|60|120`; Play passes the editor's on): measurements
 * run uncapped (none) on any game, and a cap can be tried without editing the
 * project.
 */
export const FRAME_RATE_CAP_URL_PARAM = 'frameRateCap';

/** The cap a page URL's search pins (null: none, uncapped; undefined: absent or not a cap). */
export function frameRateCapFromUrl(search: string): FrameRateCap | null | undefined {
  const m = new RegExp(`[?&]${FRAME_RATE_CAP_URL_PARAM}=([a-z0-9]{1,8})(?:[&#]|$)`).exec(search);
  return m === null ? undefined : frameRateCapOf(m[1]);
}

/** `ctx.display` over a pacer: scripts read and set the game's cap (presentation; never in the digest). */
export function displayControlOf(pacer: FramePacer): BehaviorDisplay {
  return Object.freeze({
    get frameRateCap(): number | null {
      return pacer.frameRateCap;
    },
    setFrameRateCap: (fps: number | null): boolean => pacer.setCap(fps),
  });
}

/**
 * Debugging and tests: an editor page URL flag that slows Play's simulation
 * worker by this many milliseconds per frame (`?simDelayMs=40`), to see the
 * page keep drawing at the display's rate while the simulation lags. Only
 * editor Play reads it (an exported game's address is the player's).
 */
export const SIM_DELAY_URL_PARAM = 'simDelayMs';

/** The worker delay the page URL asks for (ms; 0 when absent or not understood). */
export function simDelayFromUrl(search: string): number {
  const m = new RegExp(`[?&]${SIM_DELAY_URL_PARAM}=([0-9]{1,4})(?:[&#]|$)`).exec(search);
  return m === null ? 0 : Math.min(1000, Number(m[1]));
}
