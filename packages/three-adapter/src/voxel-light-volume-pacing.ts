/**
 * How many bricks the light volume's update takes a frame: as many as its
 * share of the GPU frame (the live light's, `gpuPassBudgetMs`) holds, by a
 * model of the update's own timestamps: a fixed time a dispatch (the floor:
 * what a dispatch costs however little it holds, a ray's walk on one thread
 * and the pass's start) plus a cost a brick, fitted by least squares over the
 * recent readings. A cost a brick taken as a dispatch's ms over its bricks
 * folds the floor into every brick: a small dispatch then reads as dear,
 * the next one is smaller still, and the update collapsed to a few bricks a
 * frame while the GPU stood mostly idle.
 *
 * - The fit needs dispatches of different sizes: the bricks a frame step a
 *   quarter above and below the target in turn (one more at least), a step
 *   each reading (the mean stays at the target).
 * - Where fewer bricks are left than that, every dispatch takes all of them
 *   and their sizes are nearly one: a line through those is the readings'
 *   noise. What was known of the floor's part stays, the more the less the
 *   sizes differ. (Taken as it came, the floor was read as the whole cost and
 *   a brick as free: the next thousands of bricks went into one dispatch.)
 * - A dispatch costs the floor whatever it holds, so it is never shrunk
 *   below the floor's worth: its bricks take at least as long as the floor
 *   (up to the share), so at least half of what it costs is work. Under half
 *   the share's floor that is the share after the floor; past it the dispatch
 *   runs over the share, by at most the floor it pays anyway. The bricks move
 *   with the fitted floor without a step anywhere: the fit's floor wanders
 *   from reading to reading, and a step where it crosses the share swung
 *   dispatches between a few bricks and the share's whole worth.
 * - A dispatch grows at most to twice the most bricks a reading held, so a
 *   fit from small dispatches cannot ask for a size it never saw.
 * - A reading may hold a wait for work before the pass (its first stamp
 *   written while the GPU still drew the last frame; seen every other
 *   frame): one past half again what the model expects is left out, so
 *   stalled stamps cannot cut the update down. A cost that really rose (more
 *   lamps in reach) reads high every time: a high reading after a high one is
 *   taken.
 * - On a card with more to do than a frame holds every reading has such a
 *   wait, and the readings are as long whatever the dispatches held: the line
 *   through them says that a dispatch is all fixed time and a brick next to
 *   free, and the dispatches grew to several times their share just when the
 *   card had least to give. So while the dispatches read no shorter than
 *   they usually do (by the model over many readings) a brick is taken to
 *   cost about what one usually does; and never many times that, as a few
 *   bricks behind a wait read. (A wait makes no reading shorter: where they
 *   are, bricks have become cheaper, and the line is right.) Fixed time that
 *   comes to be most of a dispatch which had none to speak of is the wait: it
 *   is left out.
 */

/** Readings the fit is taken over (one in flight, every other frame: about a second at 30 Hz). */
const SEEN = 16;
/** A reading past this many times what the model expects held a wait before the pass. */
const STALLED = 1.5;
/** Readings the usual cost of a dispatch is taken over: longer than a card stays that busy at a time. One that held a wait tells as much less of it. */
const USUAL_OVER = 512;
const USUAL_WAITED = 1 / 8;
/** Of what a brick usually costs, the least it is taken to cost while the dispatches read no shorter than usual (nothing once they are a quarter shorter), and the most. */
const BRICK_LEAST = 0.8;
const BRICK_MOST = 4;
/** Of what the dispatches read take, the most their fixed time may come to over the usual one before it is a wait. */
const WAITED = 0.5;
/** The bricks a frame step this share above and below the target in turn (the fit's spread). */
const PROBE = 0.25;
/** A dispatch grows at most to this many times the most bricks a reading held. */
const GROW = 2;

/** The model of a dispatch's GPU ms: `floorMs` + `msPerBrick` × bricks. */
export interface VolumeDispatchModel {
  readonly floorMs: number;
  readonly msPerBrick: number;
}

/** How far the sizes read must lie round their mean (a share of it) for a line through them to count as much as what was known before. */
const TOLD_SPREAD = 0.1;

/**
 * The least-squares line through readings (bricks, ms), its slope kept above a small share of the mean cost a brick
 * (readings that cost the same whatever they held: the GPU not yet full) and its floor at 0 or more; null with fewer
 * than two sizes read and nothing `known`. `known`: the model so far, taken to the readings' cost as it is (both its
 * parts dearer or cheaper alike), which the line keeps to the more the less the sizes differ.
 */
export function volumeDispatchFit(readings: readonly (readonly [number, number])[], known: VolumeDispatchModel | null = null): VolumeDispatchModel | null {
  const n = readings.length;
  if (n < 2) return null;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of readings) {
    sx += x;
    sy += y;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  for (const [x, y] of readings) {
    sxx += (x - mx) * (x - mx);
    sxy += (x - mx) * (y - my);
  }
  if (known === null && !(sxx > 1e-9 * mx * mx)) return null;
  const holds = known === null ? 0 : n * (TOLD_SPREAD * mx) ** 2;
  const was = known === null ? 0 : (known.msPerBrick * my) / (known.floorMs + known.msPerBrick * mx);
  // A line through the mean with a slope of at least a hundredth of the mean ms a brick: never free bricks.
  const slope = Math.max((sxy + holds * was) / (sxx + holds), (0.01 * my) / Math.max(mx, 1));
  const floor = Math.max(0, my - slope * mx);
  return { floorMs: floor, msPerBrick: floor === 0 ? my / Math.max(mx, 1) : slope };
}

/**
 * The bricks a dispatch takes for `shareMs` under `m` (at least 1): the share after the floor, but never less work than
 * the floor's own time, up to the share (continuous in the floor: neighbouring floors give neighbouring counts).
 */
export function volumeBricksFor(m: VolumeDispatchModel, shareMs: number): number {
  const room = Math.max(shareMs - m.floorMs, Math.min(m.floorMs, shareMs));
  return Math.max(1, Math.floor(room / m.msPerBrick));
}

/** A target's bricks on the probe's side: a quarter above or below it, and never the same size on both sides (a target of one steps to two). */
function probed(target: number, up: boolean): number {
  return up ? Math.max(target + 1, Math.round(target * (1 + PROBE))) : Math.max(1, Math.round(target * (1 - PROBE)));
}

export class VolumePacing {
  /** The fitted model (null: not yet two sizes read). */
  model: VolumeDispatchModel | null = null;
  private readonly seen: (readonly [number, number])[] = [];
  /** The model over many readings (null: none yet), and how many. */
  private usual: VolumeDispatchModel | null = null;
  private fits = 0;
  /** The last reading was high (past {@link STALLED} × the expected) and left out. */
  private high = false;
  /** Which side of the target the next dispatch takes (flipped each reading). */
  private probeUp = false;
  /** What {@link worksEvenly} said last. */
  private even = false;

  /** `start`: bricks a frame before the model is known. */
  constructor(private readonly start = START_BRICKS) {}

  /** Bricks a frame while the model is not known (null: it is; diagnostics). */
  get startBricks(): number | null {
    return this.model === null ? this.start : null;
  }

  /** The model's cost a brick (null before it is known; diagnostics). */
  get msPerBrick(): number | null {
    return this.model?.msPerBrick ?? null;
  }

  /** The model's fixed ms a dispatch (null before it is known; diagnostics). */
  get floorMs(): number | null {
    return this.model?.floorMs ?? null;
  }

  /** What a dispatch of `bricks` costs by the model (ms; 0 before it is known). */
  ms(bricks: number): number {
    return this.model === null ? 0 : this.model.floorMs + this.model.msPerBrick * bricks;
  }

  /** A dispatch of `bricks` read at `ms` (its wide stamps). */
  read(bricks: number, ms: number): void {
    if (!(ms > 0) || bricks <= 0) return;
    this.probeUp = !this.probeUp;
    const expect = this.model === null ? this.leastPerBrick() * bricks : this.model.floorMs + this.model.msPerBrick * bricks;
    const high = expect > 0 && ms > STALLED * expect;
    const skip = high && !this.high;
    this.high = high;
    if (skip) return;
    this.seen.push([bricks, ms]);
    if (this.seen.length > SEEN) this.seen.shift();
    const fit = volumeDispatchFit(this.seen, this.model);
    if (fit === null) return;
    // (What is usual is told from the third round of readings on: the first may hold any wait.)
    this.fits += 1;
    const usual = this.fits > 2 * SEEN ? this.usual! : fit;
    this.model = this.waitless(fit, usual);
    const share = (this.model === fit ? 1 : USUAL_WAITED) / Math.min(this.fits, USUAL_OVER);
    this.usual = { floorMs: usual.floorMs + (this.model.floorMs - usual.floorMs) * share, msPerBrick: usual.msPerBrick + (this.model.msPerBrick - usual.msPerBrick) * share };
  }

  /** The line through the readings without the waits that they may hold, by what a dispatch usually costs (`fit` itself: there are none). */
  private waitless(fit: VolumeDispatchModel, usual: VolumeDispatchModel): VolumeDispatchModel {
    const n = this.seen.length;
    const [bricks, ms] = this.seen.reduce(([x, y], r) => [x + r[0] / n, y + r[1] / n], [0, 0]);
    const ofUsual = Math.min(1, ms / (usual.floorMs + usual.msPerBrick * bricks));
    const least = BRICK_LEAST * Math.max(0, 4 * ofUsual - 3) * usual.msPerBrick;
    const msPerBrick = Math.min(BRICK_MOST * usual.msPerBrick, Math.max(least, fit.msPerBrick));
    const floorMs = msPerBrick === fit.msPerBrick ? fit.floorMs : Math.max(0, ms - msPerBrick * bricks);
    if (floorMs - usual.floorMs > WAITED * ms) return { floorMs: usual.floorMs, msPerBrick };
    return msPerBrick === fit.msPerBrick ? fit : { floorMs, msPerBrick };
  }

  /**
   * Bricks a frame for `budgetMs` of GPU time (one at least once a cost is known), in `dispatches` dispatches (a set of
   * windows each, voxel-light-volume-windows.ts) that cost the floor each.
   */
  bricks(budgetMs: number, dispatches = 1): number {
    const m = this.model;
    // Before two sizes are read: the start, stepped as the probe steps it.
    const target = m === null ? this.start : Math.min(volumeBricksFor({ floorMs: m.floorMs * dispatches, msPerBrick: m.msPerBrick }, budgetMs), GROW * dispatches * Math.max(...this.seen.map((r) => r[0])));
    return probed(target, this.probeUp);
  }

  /**
   * Whether a dispatch of `ms` is mostly work, its fixed time a small part of it: then nearly as much is done by a small
   * one every frame as by a large one every other, and one frame takes as long as the next. It stays so until that time is
   * most of it: read anew with every dispatch, it wanders. (Not before two sizes were read.)
   */
  worksEvenly(ms: number): boolean {
    this.even = this.model !== null && this.model.floorMs <= (this.even ? EVEN_UNTIL_SHARE : EVEN_FROM_SHARE) * ms;
    return this.even;
  }

  /** The least ms a brick read (the stall test before a model). */
  private leastPerBrick(): number {
    let least = 0;
    for (const [b, ms] of this.seen) if (least === 0 || ms / b < least) least = ms / b;
    return least;
  }
}

/**
 * Of a dispatch, the most its fixed time may be for one every frame to begin, and for it to go on
 * ({@link VolumePacing.worksEvenly}): one every other frame, twice as long, does a quarter more in the same time at the
 * first, twice as much at the second.
 */
const EVEN_FROM_SHARE = 1 / 3;
const EVEN_UNTIL_SHARE = 2 / 3;

/** Bricks a frame before the cost of one is known. */
const START_BRICKS = 32;

/**
 * Updates a turn takes while what the light is for comes in unseen. No picture is there to be in time for, and a scene
 * is shown once the light round the eye has settled, which takes several updates of each brick: one a turn, and it waits
 * for as many turns of a page that has a level to build.
 */
export const VOLUME_UNSEEN_ROUNDS = 4;

/** Without a drawn frame for this long the update runs all the same (a view drawn only when something changes). */
export const VOLUME_UNDRAWN_MS = 100;

/** Drawn frames over which {@link VolumeTurns.share} takes how long one lasts: even from frame to frame, and right again soon after a scene grows lighter or heavier. */
const PACE_FRAMES = 16;

/**
 * Whether the light volume's update has its turn: once a drawn frame. The worlds tick at every refresh of the display,
 * and a level held at every second one drew half as often as it updated: each picture paid for two updates, a share meant
 * for one. Where nothing is drawn the light still has to arrive, so after {@link VOLUME_UNDRAWN_MS} it has a turn anyway.
 *
 * What a turn may take is planned for a frame of the budget's length. Pictures that come faster than planned hold less
 * of it each ({@link share}), so the light works as much a second, and is as far behind a change, at any rate above the
 * planned one. With the whole share a picture it took a fifth of a graphics card's time at sixty pictures a second and a
 * third at a hundred: the faster a scene could be drawn, the more the light held it back.
 */
export class VolumeTurns {
  private frame = -1;
  private at = -Infinity;
  /** What a drawn frame lasts (ms; 0: not known yet). */
  private pace = 0;

  /**
   * `frames`: the frames drawn so far (`FrameArbiter.frames`); `unseen`: what the light is for comes in unseen, and waits
   * for it (each call has its turn). A turn answered with true is taken.
   */
  due(frames: number, now: number, unseen = false): boolean {
    if (!unseen && frames === this.frame && now - this.at < VOLUME_UNDRAWN_MS) return false;
    const drawn = this.frame < 0 ? 0 : frames - this.frame;
    // (By the frame: with nothing to do for a while there were none of its turns, but there were frames.)
    if (!unseen && drawn > 0) {
      const lasted = (now - this.at) / drawn;
      this.pace = this.pace === 0 ? lasted : this.pace + (lasted - this.pace) * Math.min(1, drawn / PACE_FRAMES);
    }
    this.frame = frames;
    this.at = now;
    return true;
  }

  /** How much of what is planned for a frame of `plannedMs` a drawn frame holds now: all of it, or less where they come faster. */
  share(plannedMs: number): number {
    return this.pace > 0 ? Math.min(1, this.pace / plannedMs) : 1;
  }
}
