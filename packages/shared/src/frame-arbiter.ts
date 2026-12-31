/**
 * The frame arbiter: the one place the engine's per-frame time slices come
 * from. A system that spreads work over frames (making staged draws,
 * selecting far nodes, building derive jobs, adding collision bodies,
 * merging static cells, clipping decals, preparing the surface cache,
 * placing probes, preparing a loaded scene, making stored scatter's sets,
 * reading far fine nodes' blocks, putting voxel ground cover's point sets
 * where their rows are drawn from, drawing a model's impostor atlas, filling fog's density window from the gas
 * parts, writing the voxel material pool's levels, making draws again under lights that changed, making a joining scene's objects, making the light of a sky, making the passes of a picture stack, saying where the texels to light are, putting the light of probes where materials read it) asks the arbiter how many
 * milliseconds it may spend in this frame or update, instead of keeping a
 * constant of its own; the profiler's budget table shows them beside the
 * categories they are spent in.
 *
 * A slice is a share of the frame interval (the frame-rate cap's) or a fixed
 * number of milliseconds: what one system may take. The defaults are what
 * each system used before it asked the arbiter; a quality tier's table
 * (project-model's frame budgets) is installed over them where a host knows
 * its tier.
 *
 * On a game's page, while its frames are shown, the systems share what a
 * frame has for them ({@link FrameArbiter.grant}): the interval less what the
 * page's own work needs of it and a reserve, at least
 * {@link PAGE_WORK_SHARE} of it. One alone has its slice as ever; several
 * with much to do have each a part in proportion to it, so a zone that
 * arrives (its draws, props, decals, cover, lights and copies at once) takes
 * more frames, not a longer one, and on a faster display all of it takes
 * less of each. A step cannot be cut, so a system that went beyond its part
 * waits until its next ones make up for it, and one whose steps are longer
 * than what is left of a frame waits for the next. Nothing is shared where no
 * frame is shown (the start, a picture held for its programs), in an editor's
 * views, or on a worker; nor on a page whose frames come so late, one after the
 * other, that what the systems take makes no difference to it (a software
 * renderer's, {@link LATE_ANYWAY}): held back to a part of an interval in frames
 * of many, what arrives there would pile up faster than it is worked off.
 *
 * While something of the page lies over the whole picture (a loading screen,
 * {@link FrameArbiter.cover}) nobody sees whether its frames come late, and
 * what the systems do is what is waited for: each has {@link COVERED_SLICE_MS}.
 *
 * One arbiter per thread (each page and worker has its own copy of this
 * module): the page's host installs its tier's slices on the page, the
 * simulation's on its own thread.
 */
import type { SpanCategory } from './profiler';

/** The time slices the arbiter hands out. */
export const FRAME_SLICE_IDS = ['voxelBatch', 'farSelect', 'voxelDerive', 'voxelEditDerive', 'voxelCollisionAdd', 'staticMerge', 'decalClip', 'surfacePrepare', 'probePlace', 'scenePrep', 'scatterBuild', 'farFinePack', 'voxelCover', 'fluidSettle', 'impostorBake', 'fogWindow', 'farRecolour', 'netSpawn', 'voxelMaterialUpload', 'instanceAttach', 'drawTurn', 'sceneRealize', 'skyLight', 'postStack', 'surfaceTexels', 'probeTiles', 'firstTextures'] as const;
export type FrameSliceId = (typeof FRAME_SLICE_IDS)[number];

/** Frame headroom (ms) kept for draw and present when slicing incremental page work. */
export const FRAME_WORK_RESERVE_MS = 4;
/** Frame headroom (ms) kept for the colour pass and present when deciding whether to run static shadow slices. */
export const FRAME_SHADOW_RESERVE_MS = 6;

/** The share of the interval the page's systems may take together however full its frames are: what arrives still arrives, more slowly. */
export const PAGE_WORK_SHARE = 0.15;
/** The most of the interval kept for draw and present: a fast display's whole frame is hardly longer than {@link FRAME_WORK_RESERVE_MS}. */
const RESERVE_SHARE = 0.25;
/** A new frame begins once this much of the interval passed since the last: a game drawn at half its display's rate has work in the refreshes between. */
const NEXT_FRAME_SHARE = 0.75;
/** The interval taken where none is known (ms). */
const USUAL_INTERVAL_MS = 1000 / 60;
/** A part under this share of a system's own slice is no use to it: it waits for a frame with more. */
const LEAST_PART = 1 / 16;
/** What each of the page's systems may take of a frame nobody sees (ms): most of what it has to do at a time, and what lies over the picture still moves. */
export const COVERED_SLICE_MS = 25;
/** Frames after which a system waits no longer for what it went beyond before to be made up for. */
const MOST_WAITS = 8;
/**
 * Frames longer than this many intervals, without what the systems took of them, are late whatever they take: one that
 * they made late is at most two long without them (its own work fits in one, and the display's next refresh may be
 * nearly another away).
 */
const LATE_ANYWAY = 2.5;
/**
 * A page that is to take less than its frames do, because it makes them longer itself, is late whatever its systems
 * take only once they last this many times as long: long ones among them come of what arrives, and more of that at once
 * makes them longer still. Past it the page is a slow one, and what arrives would never be shown.
 */
const LATE_AIMS = 6;
/** The most intervals a frame counts for in how long the page's frames are, and its weight in that: a hitch or two, however long, are not how the page draws. */
const LONGEST_COUNTED = 6;
const LENGTH_WEIGHT = 1 / 8;
/** How fast what a frame's own work needs is taken to have fallen from its last peak, a frame. */
const PEAK_FALL = 0.1;
/** The same for the length of a system's steps, each time it worked: a long one among short ones comes again. */
const STEP_FALL = 0.02;

/** When this frame began (ms, the same for everything that runs until the next one; null: no page's thread). */
const pageFrameAt = (): number | null => {
  const at = (globalThis as { document?: { timeline?: { currentTime?: unknown } } }).document?.timeline?.currentTime;
  return typeof at === 'number' ? at : null;
};

/** One slice: a share of the frame interval, or fixed milliseconds; the budget category it is spent in, and the thread it runs on. */
export interface FrameSlice {
  readonly category: SpanCategory;
  /** `page`: the page's thread; `sim`: the simulation's (a worker, or the page in single-thread mode). */
  readonly thread: 'page' | 'sim';
  /** The share of the frame interval (0–1). */
  readonly share?: number;
  /** Fixed milliseconds (a slice that does not follow the frame rate). */
  readonly ms?: number;
}

/**
 * The slices as the systems had them: making staged voxel draws a quarter of
 * the frame interval (about 8 ms of a 30 Hz frame); far selection 2 ms a task;
 * derive jobs' aprons 2 ms an update, an edit's 8; collision bodies 4 ms an
 * update; static merging and the page's own decal clips 4 ms a frame; the
 * surface cache's charts and trace rings 1 ms, a probe placement 1 ms; a
 * loaded scene's preparation 4 ms a step; stored scatter's sets 4 ms a frame;
 * the far field's fine nodes' blocks 4 ms an update; voxel ground cover's
 * point sets arriving on the page, and their points written out for the GPU, 1 ms a frame; the liquid settle's tick 2 ms
 * (a reading only: the settle's work is bounded by cells a tick, so it moves
 * the same on every machine, and a tick over its slice is counted, never cut);
 * an impostor atlas's views 2 ms a frame (a bake drawn whole was 15–30 ms on
 * one frame, a visible hitch); fog's density window 1 ms a frame of chunks read
 * into it (a chunk's box at 0.5 m is 32 768 texels compared and written: a
 * Play start's dozens of gas chunks at once would land on one frame; a scroll's
 * slabs are never cut); the far bricks baked again after a far palette change
 * 4 ms a frame (a town's materials arriving changes the palette under every
 * resident far node: baked in one task, that is many frames' time at once);
 * networked copies a server asks for 2 ms a step (a crowd arriving with a map
 * is hundreds of copies: spread over steps, never one step's whole frame). The
 * spawn queue spends it by the copies' measured cost, not by a clock, so a
 * replay releases the same copies in the same steps. The voxel material
 * pool's level writes take 6 % of the frame interval (2 ms of a 30 Hz frame:
 * about the 4 MiB a frame they wrote before they asked, at the low tier's
 * bytes a millisecond); a 4K level is then written in row bands over a few
 * frames, never 16 MiB in one. Draws made again under lights that changed take
 * 8 % of the interval (about a dozen of a tenth of a millisecond each at 60 Hz:
 * a view's few hundred turn within half a second, where all of them in one
 * frame were two or three frames' time). The objects of a scene that joins or
 * leaves the loaded ones take 12 % (2 ms at 60 Hz: twenty to forty objects
 * made, about a second for a scene of a thousand). A sky's light, and the cube
 * of its picture, 1 ms a frame (42 draws made at once were 9 ms of the page; a
 * frame has room for a few, and what they cost the GPU bounds them as well). What
 * a picture stack's own passes draw with is made before it draws, 12 % of the
 * interval at a time (twenty programs and more, a few ms of the page each).
 * Where the texels are whose light the GPU works out in a frame, a tenth of the
 * interval: some 30,000 a millisecond, where a fast GPU has time for hundreds of
 * thousands. The bricks of probes whose light changed, 5 %: a fast GPU lights
 * thousands of probes in a frame, whose bricks made and sent with them were two
 * frames' time of the page. The textures of what is drawn for the first time,
 * 12 % (4 MiB at 60 Hz): a turn towards a street nobody had looked at yet sent
 * all that its houses wear in one frame.
 */
export const FRAME_SLICE_DEFAULTS: Readonly<Record<FrameSliceId, FrameSlice>> = Object.freeze({
  voxelBatch: Object.freeze({ category: 'voxelApply', thread: 'page', share: 0.25 }),
  farSelect: Object.freeze({ category: 'voxelStream', thread: 'sim', ms: 2 }),
  voxelDerive: Object.freeze({ category: 'voxelStream', thread: 'sim', ms: 2 }),
  voxelEditDerive: Object.freeze({ category: 'voxelStream', thread: 'sim', ms: 8 }),
  voxelCollisionAdd: Object.freeze({ category: 'physics', thread: 'sim', ms: 4 }),
  staticMerge: Object.freeze({ category: 'props', thread: 'page', ms: 4 }),
  decalClip: Object.freeze({ category: 'props', thread: 'page', ms: 4 }),
  surfacePrepare: Object.freeze({ category: 'lighting', thread: 'page', ms: 1 }),
  probePlace: Object.freeze({ category: 'lighting', thread: 'page', ms: 1 }),
  scenePrep: Object.freeze({ category: 'other', thread: 'sim', ms: 4 }),
  scatterBuild: Object.freeze({ category: 'props', thread: 'page', ms: 4 }),
  farFinePack: Object.freeze({ category: 'voxelStream', thread: 'sim', ms: 4 }),
  voxelCover: Object.freeze({ category: 'voxelApply', thread: 'page', ms: 1 }),
  fluidSettle: Object.freeze({ category: 'voxelStream', thread: 'sim', ms: 2 }),
  impostorBake: Object.freeze({ category: 'props', thread: 'page', ms: 2 }),
  fogWindow: Object.freeze({ category: 'voxelApply', thread: 'page', ms: 1 }),
  farRecolour: Object.freeze({ category: 'voxelApply', thread: 'page', ms: 4 }),
  netSpawn: Object.freeze({ category: 'other', thread: 'sim', ms: 2 }),
  voxelMaterialUpload: Object.freeze({ category: 'voxelApply', thread: 'page', share: 0.06 }),
  instanceAttach: Object.freeze({ category: 'props', thread: 'page', ms: 2.5 }),
  drawTurn: Object.freeze({ category: 'render', thread: 'page', share: 0.08 }),
  sceneRealize: Object.freeze({ category: 'props', thread: 'page', share: 0.12 }),
  skyLight: Object.freeze({ category: 'lighting', thread: 'page', ms: 1 }),
  postStack: Object.freeze({ category: 'render', thread: 'page', share: 0.12 }),
  surfaceTexels: Object.freeze({ category: 'lighting', thread: 'page', share: 0.1 }),
  probeTiles: Object.freeze({ category: 'lighting', thread: 'page', share: 0.05 }),
  firstTextures: Object.freeze({ category: 'render', thread: 'page', share: 0.12 }),
} satisfies Record<FrameSliceId, FrameSlice>);

/** A slice as a reader of the arbiter gets it: its milliseconds at the interval it was asked at. */
export interface FrameSliceReading extends FrameSlice {
  readonly id: FrameSliceId;
  /** Milliseconds at the current frame interval (null: a share and no interval known yet). */
  readonly msNow: number | null;
}

/** A system that takes slices of the page's frames. */
interface Taker {
  /** Its own slice as it asked last, and the part it has now (ms; null: none it did not report yet). */
  own: number;
  part: number | null;
  /** What it took beyond its parts and did not make up for yet (ms). */
  owed: number;
  /** How long a step of it is, from how far it went beyond its parts (ms). */
  step: number;
  /** Frames in a row without a part. */
  waited: number;
  /** It asked in this frame. */
  asked: boolean;
  /** It had more to do than its part allowed, in this frame and in the last one. */
  more: boolean;
  hadMore: boolean;
}

/** What a page's frame has for the systems that spread their work over frames, shared by those with work to do. */
class PageWork {
  /** When the frame began. */
  at: number | null = null;
  /** What the systems may take of it together, and what they took (ms). */
  room = 0;
  private taken = 0;
  private interval = USUAL_INTERVAL_MS;
  private aim = USUAL_INTERVAL_MS;
  /** What a frame needs beside them (ms). */
  private drawing = 0;
  private readonly takers = new Map<FrameSliceId, Taker>();
  /** The one that waited longest for a frame with room for a step of it: this one is kept for that. */
  private next: Taker | null = null;
  /** When the last frame was drawn, and what the systems took since (ms). */
  private drawnAt: number | null = null;
  private takenSince = 0;
  /** How long the page's frames are without what the systems take of them (intervals). */
  private length = 1;

  /** The page's frames come late whatever its systems take: each has its slice, whatever the others take. */
  get late(): boolean {
    return this.aim < this.interval ? this.interval > LATE_AIMS * this.aim : this.length > LATE_ANYWAY;
  }

  /** A frame begins at `at`; `aimMs`: what it is to take ({@link FrameArbiter.setInterval}). */
  open(at: number, intervalMs: number, aimMs: number): void {
    this.at = at;
    this.interval = intervalMs;
    this.aim = Math.min(aimMs, intervalMs);
    this.taken = 0;
    const span = this.late ? intervalMs : this.aim;
    this.room = Math.max(PAGE_WORK_SHARE * span, span - this.drawing - Math.min(FRAME_WORK_RESERVE_MS, RESERVE_SHARE * span));
    this.next = null;
    for (const t of this.takers.values()) {
      t.asked = false;
      t.hadMore = t.more;
      t.more = false;
      if (t.hadMore && (t.owed <= 0 || t.waited >= MOST_WAITS) && t.waited > (this.next?.waited ?? 0)) this.next = t;
    }
    if (this.next !== null) this.next.owed = 0;
  }

  /** The part of its own slice `id` has now (ms; 0: it waits for the next frame). */
  part(id: FrameSliceId, own: number): number {
    if (this.late) return own;
    const t = this.takers.get(id) ?? { own, part: null, owed: 0, step: 0, waited: 0, asked: false, more: false, hadMore: false };
    this.takers.set(id, t);
    t.own = own;
    const first = !t.asked;
    t.asked = true;
    const left = this.room - this.taken - (this.next !== null && this.next !== t && !this.next.asked ? this.next.step : 0);
    // Those that had more to do in the last frame, and did not have their turn in this one yet, have their parts too.
    let all = own;
    for (const o of this.takers.values()) if (o !== t && o.hadMore && !o.asked && o.owed <= 0) all += o.own;
    let part = Math.min(own, (left * own) / all);
    if (first && part > 0) {
      const makesUp = Math.min(t.owed, part);
      t.owed -= makesUp;
      part -= makesUp;
    }
    const least = own * LEAST_PART;
    // A step longer than what is left is the first of a frame, or waits for one kept for it.
    if (t === this.next) part = Math.max(part, least);
    else if (this.taken > 0) part = t.step > left ? 0 : Math.min(part, Math.max(left - t.step, least));
    if (part >= least) t.waited = 0;
    else {
      part = 0;
      t.more = true;
      if (first) t.waited += 1;
    }
    t.part = part;
    return part;
  }

  took(id: FrameSliceId, ms: number): void {
    this.taken += ms;
    this.takenSince += ms;
    const t = this.takers.get(id);
    if (t === undefined || t.part === null) return;
    const { part } = t;
    t.part = null;
    // It asked in vain: how long its steps are is known no better than before.
    if (part === 0 && ms === 0) return;
    const beyond = ms - part;
    if (beyond >= 0) {
      t.more = true;
      t.owed += beyond;
    }
    // Longer beyond its part than the part was: the first step already was.
    t.step = Math.max(beyond > part ? ms : beyond, t.step * (1 - STEP_FALL));
  }

  /** The frame was drawn at `nowMs`: what it took beside the systems is kept free in the next ones. */
  drawn(nowMs: number): void {
    const own = Math.min(this.interval, Math.max(0, nowMs - this.at! - this.taken));
    this.drawing = Math.max(own, this.drawing + (own - this.drawing) * PEAK_FALL);
    if (this.drawnAt !== null) this.length += (Math.min(LONGEST_COUNTED, (nowMs - this.drawnAt - this.takenSince) / this.interval) - this.length) * LENGTH_WEIGHT;
    this.drawnAt = nowMs;
    this.takenSince = 0;
    // Who waited has its turn, and owes nothing once the frames are shared again.
    if (this.late) this.takers.clear();
  }
}

export class FrameArbiter {
  private slices: Readonly<Record<FrameSliceId, FrameSlice>> = FRAME_SLICE_DEFAULTS;
  private interval: number | null = null;
  /** What a frame is to take, where the host says less than the interval (null: it does not). */
  private aim: number | null = null;
  private frameStart: number | null = null;
  private frameBudget: number | null = null;
  private begun = 0;
  private readonly page = new PageWork();
  /** A game's frames are shown, one after the other. */
  private showing = false;
  /** Something lies over the picture: nobody sees its frames. */
  private covered = false;
  private readonly coverHearers = new Set<(covered: boolean) => void>();

  /** `frameAt`: when the page's frame began ({@link pageFrameAt}). */
  constructor(private readonly frameAt: () => number | null = pageFrameAt) {}

  /** A tier's slices replace the current ones (every id must be there). */
  install(slices: Readonly<Record<FrameSliceId, FrameSlice>>): void {
    this.slices = slices;
  }

  /**
   * The frame interval (ms) the host draws at now (null: not known). `aimMs`: what a frame is to take where that is
   * less, because the page itself makes its frames longer: the slices are shares of this one. (Of the longer one a
   * system would take more the later the frames come, and they would come later for it.)
   */
  setInterval(ms: number | null, aimMs: number | null = null): void {
    const known = (v: number | null): number | null => (v !== null && v > 0 && Number.isFinite(v) ? v : null);
    this.interval = known(ms);
    this.aim = known(aimMs);
  }

  get intervalMs(): number | null {
    return this.interval;
  }

  /** What a frame is to take of the interval (ms; null: not known): the most a frame of the page's own work goes by. */
  get aimMs(): number | null {
    return this.interval === null ? null : this.aimed(this.interval);
  }

  /** Start tracking remaining time for the current frame. */
  beginFrame(startMs: number, budgetMs?: number | null): void {
    this.begun += 1;
    this.frameStart = Number.isFinite(startMs) ? startMs : null;
    const chosen = budgetMs !== undefined && budgetMs !== null && budgetMs > 0 && Number.isFinite(budgetMs) ? budgetMs : this.interval;
    this.frameBudget = this.frameStart !== null ? chosen : null;
    // What the systems share is a drawn frame's, not a display refresh's between two of them.
    const at = this.showing ? this.frameAt() : null;
    if (at !== null && at !== this.page.at) this.openPage(at);
  }

  /** End tracking remaining time for the current frame. */
  endFrame(): void {
    this.frameStart = null;
    this.frameBudget = null;
  }

  /** Frames begun so far: work beside the drawing (in an animation-frame loop of its own) tells by it whether one was drawn since it last ran. */
  get frames(): number {
    return this.begun;
  }

  get inFrame(): boolean {
    return this.frameStart !== null;
  }

  /** Milliseconds left in the active frame after `reserveMs` (null outside a tracked frame or without a budget). */
  remainingMs(nowMs: number, reserveMs = 0): number | null {
    if (this.frameStart === null || this.frameBudget === null) return null;
    const elapsed = Math.max(0, nowMs - this.frameStart);
    return Math.max(0, this.frameBudget - reserveMs - elapsed);
  }

  /**
   * The milliseconds the page's system `id` may take from here on in this frame: its slice, or while a game's frames
   * are shown its part of what the frame has for all of them (0: nothing in this one). A system asks once there is
   * something to do, where it does it, and reports what it {@link took}.
   */
  grant(id: FrameSliceId, intervalMs?: number): number {
    const own = this.sliceMs(id, intervalMs);
    return this.shares() ? this.page.part(id, own) : own;
  }

  /** `id` took `ms` of this frame: on what it was granted last, or without asking (work that must not wait). */
  took(id: FrameSliceId, ms: number): void {
    if (this.shares()) this.page.took(id, ms);
  }

  /** A game's frame was drawn, at `nowMs` (the page's clock): the page's systems share the ones that follow. */
  shown(nowMs: number): void {
    this.showing = true;
    if (this.shares()) this.page.drawn(nowMs);
  }

  /** The picture stands still for now: no frame waits for the page's systems. */
  held(): void {
    this.showing = false;
  }

  /** Whether something lies over the whole picture from now on: its frames are nothing to leave time to ({@link COVERED_SLICE_MS}). */
  cover(on: boolean): void {
    if (on === this.covered) return;
    this.covered = on;
    for (const hear of this.coverHearers) hear(on);
  }

  /** `hear` is told whenever something begins to lie over the whole picture or no longer does, until the function answered is called. */
  onCover(hear: (covered: boolean) => void): () => void {
    this.coverHearers.add(hear);
    return () => void this.coverHearers.delete(hear);
  }

  /** Whether it does, and what is made for the picture comes in unseen: a system then brings in all at once what it brings in bit by bit for someone who looks on. */
  get unseen(): boolean {
    return this.covered;
  }

  /** What the page's systems may take of this frame together (ms; null: each has its slice, whatever the others take). */
  get sharedMs(): number | null {
    return this.showing && !this.covered && this.page.at !== null && !this.page.late ? this.page.room : null;
  }

  /** Whether the page's systems share its frames, the one they are in begun. */
  private shares(): boolean {
    const at = this.showing && !this.covered ? this.frameAt() : null;
    if (at === null) return false;
    const interval = this.interval ?? USUAL_INTERVAL_MS;
    if (this.page.at === null || at < this.page.at || at - this.page.at >= NEXT_FRAME_SHARE * interval) this.openPage(at);
    return true;
  }

  /** What a frame is to take of `ms` between two. (Of a page whose frames are late anyway: all of it.) */
  private aimed(ms: number): number {
    return this.aim === null || this.page.late ? ms : Math.min(ms, this.aim);
  }

  private openPage(at: number): void {
    const interval = this.interval ?? USUAL_INTERVAL_MS;
    this.page.open(at, interval, this.aim ?? interval);
  }

  /** The milliseconds a slice may take now; a share slice at `intervalMs`, else at the interval the host set. */
  sliceMs(id: FrameSliceId, intervalMs?: number): number {
    const s = this.slices[id];
    const least = this.covered && s.thread === 'page' ? COVERED_SLICE_MS : 0;
    if (s.ms !== undefined) return Math.max(least, s.ms);
    const asked = intervalMs ?? this.interval;
    const interval = asked !== null && s.thread === 'page' ? this.aimed(asked) : asked;
    if (interval === null || !(interval > 0)) throw new RangeError(`the ${id} slice is a share of the frame interval, and no interval is known`);
    return Math.max(least, (s.share ?? 0) * interval);
  }

  /** Every slice with its milliseconds now (a reader's view: the profile's budget table). */
  read(): FrameSliceReading[] {
    return FRAME_SLICE_IDS.map((id) => {
      const s = this.slices[id];
      const msNow = s.ms ?? (this.interval !== null ? (s.share ?? 0) * this.interval : null);
      return { id, ...s, msNow };
    });
  }
}

/** This thread's arbiter. */
export const frameArbiter = new FrameArbiter();

/**
 * A system's time in a frame where its work has several parts, done one after the other: they spend one grant, asked
 * for with the first that has something to do, and what they took together is reported once.
 */
export class FrameSpending {
  /** What is left of the frame's grant (null: not asked for yet). */
  private left: number | null = null;
  private spent = 0;
  private unhurried = false;

  constructor(private readonly id: FrameSliceId, private readonly arbiter: FrameArbiter = frameArbiter) {}

  /** A frame begins. `unhurried`: its work is done whole, however long it takes (no frame is shown meanwhile). */
  open(unhurried = false): void {
    this.close();
    this.spent = 0;
    this.unhurried = unhurried;
  }

  /** One part of the work: it asks `more` before each step but those it must do whether or not there is time left. */
  spend<T>(work: (more: () => boolean) => T): T {
    const from = performance.now();
    this.left ??= this.unhurried ? Infinity : this.arbiter.grant(this.id, this.arbiter.intervalMs ?? USUAL_INTERVAL_MS);
    const until = from + this.left;
    const made = work(() => performance.now() < until);
    const ms = performance.now() - from;
    this.left -= ms;
    this.spent += ms;
    return made;
  }

  /** What the frame's parts took so far (ms; once they are done: the last frame's). */
  get ms(): number {
    return this.spent;
  }

  /** The frame's parts are done. */
  close(): void {
    if (this.left === null) return;
    this.left = null;
    this.arbiter.took(this.id, this.spent);
  }
}

/** The milliseconds of slice `id` on this thread, whatever else its frame holds (`intervalMs`: the interval a share slice is taken from). */
export function frameSliceMs(id: FrameSliceId, intervalMs?: number): number {
  return frameArbiter.sliceMs(id, intervalMs);
}
