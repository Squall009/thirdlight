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
 * estimate is the shortest cluster of the recent intervals (a few alike), or
 * of those that start at a skipped callback (no frame's work in them: one
 * refresh), where a page that works through nearly all of its refreshes has
 * them; and it rises on such alone, once they have been longer for a while (a
 * busy page's are for moments). A median of the intervals would read a slow
 * page's 33 ms as the display's, draw every callback under a 30 cap, and
 * then draw a fast frame one refresh after a slow one (40 Hz, not 30). A
 * display that truly slows mid-run without a skipped callback keeps the old
 * estimate; it draws the same frames either way.
 *
 * A drawn frame that comes a whole refresh late starts the grid again there:
 * the next one is a whole interval later, not a quick one to rejoin the old
 * grid (a frame that ran late would run late again in the shorter time).
 *
 * A display with a variable refresh rate has no refreshes to count ({@link VariableRefresh}): it shows a picture when it
 * is ready. Frames are drawn there as they come whatever its rate, none waits for a second refresh, and a cap is kept
 * by the clock alone: callbacks come at uneven times, and a frame that had to be late for that is followed by a
 * sooner one, or the cap would never be reached.
 *
 * Game time is not paced: the simulation steps by the clock whenever a frame
 * runs, and a skipped frame's steps run in the next drawn one.
 *
 * A page that cannot hold its rate draws every second (third) refresh instead of missing some (steady-rate.ts), down
 * to the level's own cap or 30 a second. That is a number of refreshes, counted from the last frame drawn: on a grid,
 * what the display's rate is read wrong by would add up, and one frame in a few come a refresh late. On a display of
 * 95 Hz and more its frames are drawn as they come instead, but for where 60 or more even ones cost next to none of
 * them. A pinned cap is a measurement and is left as it is. A late frame the page was ready for (done with the last one
 * in time, and its callback run at its frame time) was not held up by the page: those are counted apart, for dynamic
 * resolution to answer.
 *
 * The quality level drawn may cap the frames too (its `frameRateCap`, the
 * host tells it): the lower of the game's cap and the level's paces them, so
 * a player on an integrated GPU's low level draws at its 60 whatever the
 * game asks, and a game capped lower keeps its own.
 */
import { frameRateCapOf, HELD_FRAME_RATE, type FrameRateCap } from '@thirdlight/project-model';

import { PictureLine, picturesAheadFromUrl, type PictureLineStats } from './picture-line';
import { FAST_DISPLAY_MS, LATE_CALLBACK_MS, SteadyRate, type FreeFrames, type GpuNeeds } from './steady-rate';
import type { BehaviorDisplay } from './types-behavior-world';
import { VariableRefresh, variableRefreshFromUrl } from './variable-refresh';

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
/** A cluster's intervals lie within this ratio of its shortest (wide for vsync jitter, narrow enough that one refresh and two never meet). */
const CLUSTER_BAND = 1.5;
/**
 * A cluster within this share of the estimate is the same display's: the estimate goes this far towards it a callback.
 * A page that works through most refreshes has a few single ones among its intervals, each with its jitter, and what is
 * read from them alone is off by more than a held rate of three or four refreshes bears.
 */
const SAME_DISPLAY = 0.2;
const DISPLAY_FOLLOW = 0.01;
/** An interval this share of a refresh or less off a whole number of them is that number. */
const REFRESH_BAND = 0.35;
/** Callbacks in a row whose clusters are all longer than that before the display is taken to have slowed. */
const SLOWER_CALLBACKS = 60;
/** A drawn frame this share of a refresh past the grid missed its refresh (on time is within half a refresh). */
const LATE_SHARE = 0.75;
/** On a variable display, one this share of the cap's interval past it. */
const LATE_SHARE_VARIABLE = 0.75;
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
  /** Of the drawn ones, those that came late though the page was ready for them: the GPU (or the browser) needed the time. */
  readonly waitedFrames: number;
  /** The display's refresh interval (ms; the estimate pacing uses; 0: not known yet). */
  readonly displayMs: number;
  /** The display refreshes when a picture is ready, and `displayMs` is the shortest it was seen to take (absent: at a rate of its own, or not told apart yet). */
  readonly variableRefresh?: true;
  /** Refreshes a drawn frame is shown for because the page cannot hold more (absent: 1). */
  readonly steadyEvery?: number;
  /** So many frames take longer than that, the most it is held at, that each is drawn as soon as it can be (absent: they wait for it). */
  readonly steadyMissed?: true;
  /** On a fast display each frame is drawn as soon as it can be: how often, and what the page's work takes (absent: frames wait for their refresh, or all make the display's rate). */
  readonly free?: FreeFrames;
  /** How far the page gets ahead of the GPU (absent: nothing tells what the GPU is done with). */
  readonly ahead?: PictureLineStats;
  /** The last callbacks' intervals (ms): shortest, median and longest (absent: none yet). */
  readonly callbackMs?: { readonly least: number; readonly median: number; readonly most: number };
}

/** A longer hold-up (ms) is a stall or a hidden page, not what drawing costs. */
const MAX_HELD_MS = 100;
/** How much of a longer hold-up each shorter one after it forgets. */
const HELD_FORGET = 0.02;

export class FramePacer {
  /** The game's cap (null: none). */
  private cap: FrameRateCap | null;
  /** A cap the page pins for pacing whatever the game sets (undefined: the game's applies). */
  private pin: FrameRateCap | null | undefined = undefined;
  /** The quality level's cap (null: none). */
  private level: FrameRateCap | null = null;
  private drawn = 0;
  private skipped = 0;
  private waited = 0;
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
  /** The callbacks in a row whose clusters were longer than the estimate. */
  private slowerFor = 0;
  private readonly steady = new SteadyRate();
  /** How long a draw and the page's jobs behind it hold up the next callback (ms): the longest of late, forgotten over a few seconds. */
  private heldMs = 0;
  private drawnAt = Number.NEGATIVE_INFINITY;
  private readonly variable = new VariableRefresh();
  /** Which of the frames drawn the GPU still has before it. */
  readonly line = new PictureLine();
  private followsGpu = false;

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
    // (A host tells it before every frame.)
    if (cap === this.level) return true;
    this.level = cap;
    // A level's own cap is the rate it is made to hold: a miss now and then is better than half of it.
    this.steady.least = Math.min(cap ?? HELD_FRAME_RATE, UNCAPPED_TARGET_FPS);
    if (this.steady.every > 1 && cap !== null) this.steady.every = 1;
    this.steady.missed = false;
    return true;
  }

  /** The cap the frames are paced by now (a pinned one, else the lower of the game's and the level's). */
  get pacingCap(): FrameRateCap | null {
    return this.effective();
  }

  /** The page's own work in the frame just drawn (ms): whether a faster rate would hold. */
  worked(ms: number): void {
    this.held(ms);
    this.steady.did(ms);
  }

  /** What the GPU needs for a frame: whether a rate fits it, and whether a lower resolution would do; and when it is done with the last one. */
  gpuNeeds(gpu: GpuNeeds): void {
    this.variable.pinned = gpu.variableRefresh;
    this.steady.gpuNeeds(gpu);
    if (gpu.done === undefined || gpu.done === null) return;
    this.followsGpu = true;
    this.line.pinned = gpu.ahead;
    this.line.handed(gpu.done);
  }

  /** The time between drawn frames (ms) the cap asks for (0: every refresh). */
  private capped(): number {
    const cap = this.effective();
    return cap === null ? 0 : 1000 / cap;
  }

  /** The time between drawn frames (ms) asked for now (0: every refresh). */
  private interval(): number {
    const held = this.pin === undefined && !this.steady.missed && this.steady.every > 1;
    return held ? Math.max(this.capped(), this.steady.heldMs(this.displayMs)) : this.capped();
  }

  /** A frame is drawn at `t`, its callback run at `nowMs`. */
  private draws(t: number, nowMs: number): true {
    this.drawn += 1;
    if (this.pin === undefined && this.steady.drew(t, nowMs, this.displayMs, this.capped())) this.waited += 1;
    return true;
  }

  /** The cap pacing follows now. */
  private effective(): FrameRateCap | null {
    return this.pin !== undefined ? this.pin : lowerCap(this.cap, this.level);
  }

  /** The display's refresh interval (ms) from the callbacks so far (0: not known yet). */
  private sampleDisplay(t: number): void {
    const dt = t - this.last;
    this.last = t;
    const idle = this.lastSkipped;
    if (!(dt > 0)) return;
    const varied = this.variable.on;
    this.variable.sample(dt);
    this.deltas[this.deltaAt] = dt;
    this.deltaAt = (this.deltaAt + 1) % DISPLAY_SAMPLES;
    if (this.deltaCount < DISPLAY_SAMPLES) this.deltaCount += 1;
    if (idle) {
      this.idle[this.idleAt] = dt;
      this.idleAt = (this.idleAt + 1) % DISPLAY_SAMPLES;
      if (this.idleCount < DISPLAY_SAMPLES) this.idleCount += 1;
    }
    this.steady.variable = this.variable.on;
    if (this.variable.on && this.variable.leastMs > 0) {
      // Its intervals are the pictures', not refreshes to count: what it can do at best is all there is to know.
      this.displayMs = this.variable.leastMs;
      this.slowerFor = 0;
      return;
    }
    // No longer: it is a display of the even rate that told so.
    if (varied && this.variable.leastMs > 0) this.displayMs = this.variable.leastMs;
    const idleMs = shortestCluster(this.sortedOf(this.idle, this.idleCount)) ?? Number.POSITIVE_INFINITY;
    const s = this.sortedOf(this.deltas, this.deltaCount);
    const cluster = Math.min(shortestCluster(s) ?? Number.POSITIVE_INFINITY, idleMs);
    if (cluster === Number.POSITIVE_INFINITY) {
      if (this.displayMs === 0) this.displayMs = s[s.length >> 1]!;
      return;
    }
    const off = cluster - this.displayMs;
    if (this.displayMs === 0 || off < -this.displayMs * SAME_DISPLAY) {
      // The first estimate, or a faster display than the page's own intervals let it be taken for.
      this.displayMs = cluster;
    } else if (off < this.displayMs * SAME_DISPLAY) this.displayMs += (this.perRefresh() - this.displayMs) * DISPLAY_FOLLOW;
    else if (idleMs !== Number.POSITIVE_INFINITY) {
      // The short intervals are gone, the idle ones too: the display itself slowed, if that stays so.
      this.slowerFor += 1;
      if (this.slowerFor < SLOWER_CALLBACKS) return;
      this.displayMs = idleMs;
    } else return;
    this.slowerFor = 0;
  }

  /**
   * A refresh (ms) by what the last intervals come to over the refreshes they are, each interval's jitter in the next one
   * again: a single cluster of a few is off by all of it. Only those of one and two, the others may be taken for a wrong number.
   */
  private perRefresh(): number {
    let ms = 0;
    let refreshes = 0;
    for (let i = 0; i < this.deltaCount; i += 1) {
      const n = Math.round(this.deltas[i]! / this.displayMs);
      if (n < 1 || n > 2 || Math.abs(this.deltas[i]! / this.displayMs - n) > REFRESH_BAND) continue;
      ms += this.deltas[i]!;
      refreshes += n;
    }
    return refreshes === 0 ? this.displayMs : ms / refreshes;
  }

  private sortedOf(ring: Float64Array, n: number): Float64Array {
    const s = this.sorted.subarray(0, n);
    s.set(ring.subarray(0, n));
    return s.sort();
  }

  /**
   * The animation frame at `t` (ms), its callback run at `nowMs`: `run` runs it, told the frame time, the time it runs
   * at and whether it draws. One the GPU is not ready for is drawn as soon as it is, for that time; and none runs whose
   * place is taken by one asked for or drawn before ({@link PictureLine}).
   */
  runs(t: number, nowMs: number, run: (t: number, nowMs: number, draws: boolean) => void): void {
    this.sampleDisplay(t);
    if (this.line.taken(nowMs, this.displayMs, this.variable.on)) this.lastSkipped = false;
    else if (this.frame(t, nowMs)) this.line.begin(nowMs, (late) => run(late ?? t, late ?? nowMs, true));
    else run(t, nowMs, false);
  }

  /** The animation frame at `t` (ms), its callback run at `nowMs`: true to draw it, false to skip it (early for the cap). */
  frame(t: number, nowMs = t): boolean {
    this.sampleDisplay(t);
    const interval = this.interval();
    this.lastSkipped = false;
    if (interval === 0 || this.deltaCount < DISPLAY_MIN_SAMPLES || interval <= this.displayMs / DISPLAY_MATCH) {
      // Uncapped, the display's rate not known yet, or the display no faster than the cap: every frame draws
      // (the grid starts again when that changes).
      this.next = Number.NaN;
      return this.draws(t, nowMs);
    }
    const late = this.variable.on ? interval * LATE_SHARE_VARIABLE : this.displayMs * LATE_SHARE;
    if (!Number.isFinite(this.next) || t >= this.next + late) {
      // The first capped frame, or a refresh late (a slow frame or a hitch): the grid starts here.
      this.next = t + interval;
      return this.draws(t, nowMs);
    }
    if (t < this.next - this.earlyMs(interval)) {
      this.skipped += 1;
      this.lastSkipped = true;
      return false;
    }
    this.next = interval > this.capped() ? t + interval : this.next + interval;
    return this.draws(t, nowMs);
  }

  /**
   * Whether the animation frame after the one at `t` (ms) is expected to
   * draw: a worker's tick sent then is answered in time for that draw, so
   * the input it samples reaches the screen a refresh later, not a cap's
   * interval later. On a variable display the next one may come as late as
   * most do: a tick a frame early is better than none in time.
   */
  drawsNext(t: number): boolean {
    const interval = this.interval();
    if (interval === 0 || !Number.isFinite(this.next)) return true;
    return t + (this.variable.on ? Math.max(this.displayMs, this.variable.mostMs) : this.displayMs) >= this.next - this.earlyMs(interval);
  }

  /**
   * The frame time a worker's tick is to be sent for at the animation frame at `t` (null: none is due now): its own on
   * the frame before a draw, and on a draw nothing `ticked` for. When the drawing begun now (`nowMs`) is expected to
   * run past that frame before the next draw, the tick goes out ahead of the drawing, for that later frame's time: sent
   * by a callback held up behind the drawing, its answer would miss the draw and the view stand still for a whole one.
   */
  ticksFor(t: number, nowMs: number, draws: boolean, ticked: boolean): number | null {
    if (draws) this.drawnAt = nowMs;
    else if (nowMs - t > LATE_CALLBACK_MS && nowMs - this.drawnAt < MAX_HELD_MS) this.held(nowMs - this.drawnAt);
    if (this.drawsNext(t)) return draws || !ticked ? t : null;
    if (!draws) return null;
    if (!ticked) return t;
    const before = this.next - this.displayMs;
    return nowMs + this.heldMs > before ? before : null;
  }

  private held(ms: number): void {
    this.heldMs = Math.max(ms, this.heldMs + (ms - this.heldMs) * HELD_FORGET);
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
      waitedFrames: this.waited,
      displayMs: round3(this.displayMs),
      ...(this.variable.on ? { variableRefresh: true as const } : {}),
      ...(this.pin === undefined && this.steady.every > 1 ? { steadyEvery: this.steady.every, ...(this.steady.missed ? { steadyMissed: true } : {}) } : {}),
      ...(this.pin === undefined && this.steady.free !== null ? { free: this.steady.free } : {}),
      ...(this.followsGpu ? { ahead: this.line.stats() } : {}),
      ...(this.deltaCount > 0 ? { callbackMs: this.callbackSpread() } : {}),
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

/** The lower of two caps (null: none). */
function lowerCap(a: FrameRateCap | null, b: FrameRateCap | null): FrameRateCap | null {
  return a === null ? b : b === null ? a : (Math.min(a, b) as FrameRateCap);
}

/** The cap a pacing's stats say the frames follow: a pinned one (null: pinned uncapped), else the lower of the game's and the level's. */
export function pacedFrameRateCap(stats: Pick<FramePacingStats, 'frameRateCap' | 'pinned' | 'levelCap'>): FrameRateCap | null {
  if (stats.pinned !== undefined) return stats.pinned === 'none' ? null : stats.pinned;
  return lowerCap(stats.frameRateCap, stats.levelCap ?? null);
}

/** What the time a drawn frame has is worked out from. */
type PacedStats = Pick<FramePacingStats, 'frameRateCap' | 'pinned' | 'levelCap' | 'displayMs' | 'variableRefresh' | 'steadyEvery' | 'free'>;
/** Frames that tell how long the page waits for the GPU in one. */
const AIM_WINDOW = 10;
/** The longest a frame's time is taken to be (ms), however long the page takes: a slower one is late. */
const LONGEST_PACED_MS = 1000 / HELD_FRAME_RATE;

/**
 * The time between drawn frames (ms) as they are paced now: the cap's, never less than the refreshes each is shown for,
 * and the usual one of those drawn as they come (null: not known yet).
 */
export function pacedIntervalMs(stats: PacedStats): number | null {
  const cap = pacedFrameRateCap(stats);
  const ms = Math.max(cap === null ? 0 : 1000 / cap, stats.displayMs * (stats.steadyEvery ?? 1), Math.min(stats.free?.everyMs ?? 0, LONGEST_PACED_MS));
  return ms > 0 ? ms : null;
}

/** The least a drawn frame is aimed to take (ms), however fast the display: what a page brings in bit by bit needs some of each. */
const LEAST_AIM_MS = 1000 / 120;

/**
 * What a drawn frame is to take ({@link pacedIntervalMs}, ms), where frames on a fast display are drawn as they come and
 * the page itself makes them longer than the display's refresh: that refresh, and what the page waits for the GPU in a
 * frame besides (`waits`), which it has for free. A page that shares out the longer time among the systems that spread
 * their work over frames gives them more the later its frames are, and has later ones for it.
 */
export class PacedAim {
  private waitedMs = 0;
  private drawn = 0;
  private waits = 0;

  read(stats: PacedStats & Pick<FramePacingStats, 'ahead' | 'drawnFrames'>): number | null {
    const paced = pacedIntervalMs(stats);
    const { ahead } = stats;
    // (Nothing tells what the page waited: its frames are as long as they are.)
    if (paced === null || ahead === undefined) return paced;
    const frames = stats.drawnFrames - this.drawn;
    if (frames >= AIM_WINDOW || frames < 0) {
      this.waits = frames > 0 ? Math.max(0, ahead.waitedMs - this.waitedMs) / frames : 0;
      this.waitedMs = ahead.waitedMs;
      this.drawn = stats.drawnFrames;
    }
    return stats.free === undefined ? paced : Math.min(paced, Math.max(pacedIntervalMs({ ...stats, free: undefined }) ?? 0, LEAST_AIM_MS) + this.waits);
  }
}

/** The frame rate a frame's time is measured against when nothing caps it (and the display's rate is not known). */
export const UNCAPPED_TARGET_FPS = 60;
/** Refreshes this much longer than a 60 Hz one still count as it (displays run at 59.94, and their rate is measured). */
const REFRESH_SLACK = 1.02;

/**
 * The time a drawn frame has (ms) under the pacing: the interval of the cap
 * the frames are paced by (a pinned one, else the lower of the game's and the
 * level's), and never less than the refreshes a frame is shown for (a page
 * held at every second one, a 50 Hz display, or a cap of 120 on a 60 Hz one,
 * draws no faster than the display). With no cap it is as many whole refreshes
 * as still make 60 a second: a 75 Hz display's one, 13.3 ms, since a frame
 * that takes 16.7 is shown there for one and two by turns. On a fast display,
 * where frames are drawn as they come, it is a sixtieth of a second, or what the
 * page's own work takes where that is more: more frames are not worth fewer
 * pixels there, nor would these help a page that is late by itself. A variable
 * display is the same at any rate, and has no whole refreshes to fit. Dynamic
 * resolution budgets from it: measured against a shorter one, every frame of a
 * capped or slower display would look slow.
 */
export function frameTargetMs(stats: PacedStats | null | undefined): number {
  const cap = stats === null || stats === undefined ? null : pacedFrameRateCap(stats);
  const refresh = stats?.displayMs ?? 0;
  const shown = Math.max(refresh * (stats?.steadyEvery ?? 1), Math.min(stats?.free?.pageMs ?? 0, LONGEST_PACED_MS));
  const longest = 1000 / (cap ?? UNCAPPED_TARGET_FPS);
  if (cap !== null || stats?.variableRefresh === true || refresh <= FAST_DISPLAY_MS) return Math.max(longest, shown);
  return Math.max(refresh * Math.max(1, Math.floor((longest * REFRESH_SLACK) / refresh)), shown);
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

/** What a page URL's search pins of the pacing for a comparison (null: nothing), told with what the GPU needs. */
export function pacingPinsFromUrl(search: string): Pick<GpuNeeds, 'ahead' | 'variableRefresh'> | null {
  const ahead = picturesAheadFromUrl(search);
  const variableRefresh = variableRefreshFromUrl(search);
  if (ahead === undefined && variableRefresh === undefined) return null;
  return { ...(ahead !== undefined ? { ahead } : {}), ...(variableRefresh !== undefined ? { variableRefresh } : {}) };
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
