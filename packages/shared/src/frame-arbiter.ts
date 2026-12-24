/**
 * The frame arbiter: the one place the engine's per-frame time slices come
 * from. A system that spreads work over frames (making staged draws,
 * selecting far nodes, building derive jobs, adding collision bodies,
 * merging static cells, clipping decals, preparing the surface cache,
 * placing probes, preparing a loaded scene, making stored scatter's sets,
 * reading far fine nodes' blocks, putting voxel ground cover's point sets
 * where their rows are drawn from, drawing a model's impostor atlas, filling fog's density window from the gas
 * parts, writing the voxel material pool's levels, making draws again under lights that changed, making a joining scene's objects) asks the arbiter how many
 * milliseconds it may spend in this frame or update, instead of keeping a
 * constant of its own; the profiler's budget table shows them beside the
 * categories they are spent in.
 *
 * A slice is a share of the frame interval (the frame-rate cap's) or a fixed
 * number of milliseconds. The defaults are what each system used before it
 * asked the arbiter, so asking changes no pacing; a quality tier's table
 * (project-model's frame budgets) is installed over them where a host knows
 * its tier.
 *
 * One arbiter per thread (each page and worker has its own copy of this
 * module): the page's host installs its tier's slices on the page, the
 * simulation's on its own thread.
 */
import type { SpanCategory } from './profiler';

/** The time slices the arbiter hands out. */
export const FRAME_SLICE_IDS = ['voxelBatch', 'farSelect', 'voxelDerive', 'voxelEditDerive', 'voxelCollisionAdd', 'staticMerge', 'decalClip', 'surfacePrepare', 'probePlace', 'scenePrep', 'scatterBuild', 'farFinePack', 'voxelCover', 'fluidSettle', 'impostorBake', 'fogWindow', 'farRecolour', 'netSpawn', 'voxelMaterialUpload', 'instanceAttach', 'drawTurn', 'sceneRealize'] as const;
export type FrameSliceId = (typeof FRAME_SLICE_IDS)[number];

/** Frame headroom (ms) kept for draw and present when slicing incremental page work. */
export const FRAME_WORK_RESERVE_MS = 4;
/** Frame headroom (ms) kept for the colour pass and present when deciding whether to run static shadow slices. */
export const FRAME_SHADOW_RESERVE_MS = 6;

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
 * point sets arriving on the page 1 ms a frame; the liquid settle's tick 2 ms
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
 * made, about a second for a scene of a thousand).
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
} satisfies Record<FrameSliceId, FrameSlice>);

/** A slice as a reader of the arbiter gets it: its milliseconds at the interval it was asked at. */
export interface FrameSliceReading extends FrameSlice {
  readonly id: FrameSliceId;
  /** Milliseconds at the current frame interval (null: a share and no interval known yet). */
  readonly msNow: number | null;
}

export class FrameArbiter {
  private slices: Readonly<Record<FrameSliceId, FrameSlice>> = FRAME_SLICE_DEFAULTS;
  private interval: number | null = null;
  private frameStart: number | null = null;
  private frameBudget: number | null = null;
  private begun = 0;

  /** A tier's slices replace the current ones (every id must be there). */
  install(slices: Readonly<Record<FrameSliceId, FrameSlice>>): void {
    this.slices = slices;
  }

  /** The frame interval (ms) the host draws at now (null: not known). */
  setInterval(ms: number | null): void {
    this.interval = ms !== null && ms > 0 && Number.isFinite(ms) ? ms : null;
  }

  get intervalMs(): number | null {
    return this.interval;
  }

  /** Start tracking remaining time for the current frame. */
  beginFrame(startMs: number, budgetMs?: number | null): void {
    this.begun += 1;
    this.frameStart = Number.isFinite(startMs) ? startMs : null;
    const chosen = budgetMs !== undefined && budgetMs !== null && budgetMs > 0 && Number.isFinite(budgetMs) ? budgetMs : this.interval;
    this.frameBudget = this.frameStart !== null ? chosen : null;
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

  /** Configured slice capped by the active frame's remaining headroom after `reserveMs`. */
  availableSliceMs(id: FrameSliceId, nowMs: number, reserveMs = 0, intervalMs?: number): number {
    const base = this.sliceMs(id, intervalMs);
    const rem = this.remainingMs(nowMs, reserveMs);
    return rem === null ? base : Math.min(base, rem);
  }

  /** The milliseconds a slice may take now; a share slice at `intervalMs`, else at the interval the host set. */
  sliceMs(id: FrameSliceId, intervalMs?: number): number {
    const s = this.slices[id];
    if (s.ms !== undefined) return s.ms;
    const interval = intervalMs ?? this.interval;
    if (interval === null || !(interval > 0)) throw new RangeError(`the ${id} slice is a share of the frame interval, and no interval is known`);
    return (s.share ?? 0) * interval;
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

/** The milliseconds slice `id` may take now on this thread (`intervalMs`: the interval a share slice is taken from). */
export function frameSliceMs(id: FrameSliceId, intervalMs?: number): number {
  return frameArbiter.sliceMs(id, intervalMs);
}
