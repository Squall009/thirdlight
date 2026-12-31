/**
 * The page's frame profile: one read of everything the frame profiler knows
 * (shared profiler.ts), for whatever shows it (an editor panel, a Play
 * overlay, a capture file, MCP diagnostics) and for tests and benches.
 *
 * - **Threads.** The page's own spans (the host's frame, the adapter's
 *   stages, the voxel draws made), the simulation worker's (posted with each
 *   tick's frame and taken in here) and the voxel job workers' (recorded
 *   where their pool runs: in the worker, or on the page in single-thread
 *   mode), each the last frames of its ring.
 * - **Counters.** Each page frame's draw calls and triangles (the adapter's
 *   frame counts, the numbers `ctx.stats` reports) and the page's heap where
 *   the browser tells it; at a read, the stats window and what the adapter
 *   and the voxel draws hold now; the voxel pools' queues as the last tick
 *   reported them.
 * - **GPU.** Pass shares where timestamps resolve (render against compute),
 *   never their milliseconds at a frame-rate cap: there the GPU's clock
 *   follows its load. Milliseconds per pass category come from the GPU
 *   measurement run on demand (gpu-measure.ts: `measureGpu()`, the
 *   global's `gpu.start()`), its progress and last result in `gpu.measure`.
 * - **Budget.** The tier's frame budget per thread and category, beside each
 *   category's use over the kept frames, and the frame arbiter's slices.
 * - **Spikes.** A frame whose interval passes {@link PROFILE_SPIKE_FACTOR}
 *   frame intervals, or whose own work or a tick's passes one, keeps what
 *   every thread did over it in a small ring of its own.
 *
 * Recording costs a few clock reads a span; nothing here makes objects until
 * something reads it.
 */
import { FRAME_BUDGET_BY_TIER, frameBudgetMs, type BehaviorStats, type FrameBudget } from '@thirdlight/runtime';
import { frameArbiter, PROFILE_FRAMES, packedFrames, residentBytes, SPAN_CATEGORIES, SpanRecorder, threadProfiler, wallClock, type FrameSliceReading, type PackedProfile, type ProfileFrame, type ResidentReading, type SpanCategory } from '@thirdlight/shared';
import type { PoolQueues } from '@thirdlight/voxel';
import { memoryReport, type ProfileMemory } from './page-memory';
import { GpuMeasureRun, type GpuMeasureOptions, type GpuMeasureState, type GpuMeasureTarget } from './gpu-measure';

/**
 * A frame is a spike when the time since the last one passes this many frame intervals (a frame at the cap
 * missed). Under a cap of half the display's rate (30 on a 60 Hz display) one missed frame is 1.5 intervals
 * exactly, so the threshold sits below that: 1.25 keeps a whole display interval of jitter out on either.
 */
export const PROFILE_SPIKE_FACTOR = 1.25;
/** Spikes kept (the newest). */
export const PROFILE_SPIKES = 8;
/** Page frames a spike waits for the other threads' frames of its time to arrive before it is kept. */
const SPIKE_SETTLE_FRAMES = 4;
/** Page counters a frame: frame id, draw calls, triangles, page heap bytes (-1: not told). */
const COUNTER_WORDS = 4;

/** What the page's profile reads from the host when it is read (each absent part reads as nothing). */
export interface ProfileSources {
  /** The last stats window (`ctx.stats`). */
  stats?(): BehaviorStats | null;
  /** The adapter's diagnostics at a read (instances, GPU memory counts), loosely typed: a read only picks fields. */
  diagnostics?(): unknown;
  /** GPU ms of the render and compute passes of the last timestamp resolve (null: none measured). */
  gpuPasses?(): { readonly renderMs: number; readonly computeMs: number | null } | null;
  /** The voxel draws now: chunks, instances, triangles, far GPU bytes, batches waiting (null: no voxel worlds). */
  voxels?(): ProfileVoxels | null;
  /** Whether the page has the GPU headroom meter (a voxel page). */
  meter?(): boolean;
  /** What the GPU measurement drives on this page's renderer (null: none). */
  gpuMeasure?(): GpuMeasureTarget | null;
}

export interface ProfileVoxels {
  readonly chunks: number;
  readonly instances: number;
  readonly triangles: number;
  readonly farGpuBytes: number;
  readonly batchesWaiting: number;
}

/** One page frame's counters. */
export interface ProfileFrameCounters {
  readonly frame: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly heapBytes: number | null;
}

/** One budget row: what a category may spend on a thread at the tier's frame rate, and what it spent over the kept frames. */
export interface ProfileBudgetRow {
  readonly thread: 'page' | 'sim' | 'jobs';
  readonly category: SpanCategory;
  readonly budgetMs: number;
  /** Mean own ms a frame over the kept frames (job workers: a frame's sum over every worker, divided by the workers). */
  readonly meanMs: number;
  readonly worstMs: number;
  /** meanMs against budgetMs (null: nothing budgeted). */
  readonly use: number | null;
}

export interface ProfileSpike {
  /** When it was seen (wall ms) and why. */
  readonly at: number;
  readonly reason: 'interval' | 'page' | 'sim';
  /** The long stretch: the frame interval, or the thread's frame. */
  readonly ms: number;
  readonly thresholdMs: number;
  /** The window its threads' frames are kept over (wall ms). */
  readonly from: number;
  readonly to: number;
  readonly threads: { readonly page: readonly ProfileFrame[]; readonly sim: readonly ProfileFrame[]; readonly jobs: readonly ProfileFrame[] };
}

/** Stored copies drawn as the culled-instance table's rows, as the profile counts them. */
export interface ProfileCopyRows {
  readonly sets: number;
  readonly copies: number;
  readonly rows: number;
  readonly lists: number;
  readonly inView: number;
  readonly listed: number;
  readonly drawn: number;
  readonly triangles: number;
  /** Copies in view and their triangles by the level they draw (index: the level). */
  readonly levels: ReadonlyArray<{ readonly inView: number; readonly triangles: number }>;
  readonly bytes: number;
  /** Sets drawn through their model's shared rows, and the models those rows are (absent in older captures). */
  readonly shared?: number;
  readonly models?: number;
  /** First-pass rows' copies the depth pyramid admitted after the first pass (absent in older captures): see `LateCopiesCount`. */
  readonly late?: { readonly mode: string; readonly last: number; readonly mean: number; readonly reads: number; readonly cuts: number };
  /** Shared copy geometry pool buffers (absent in older captures). */
  readonly poolBytes?: number;
  readonly poolFree?: number;
  readonly poolChunks?: number;
  /** How rows locate their per-draw table entry (absent in older captures). */
  readonly mergedPath?: 'first-instance' | 'per-row';
  /** Active merged group render objects and indirect offsets issued this frame (absent in older captures). */
  readonly mergedDraws?: number;
  readonly offsetsIssued?: number;
}

/** The models with bones and how they are drawn, as the profile counts them (the renderer's own counts). */
export interface ProfileCharacters {
  readonly characters: number;
  readonly drawn: number;
  readonly meshes: number;
  readonly batches: number;
  readonly alone: number;
  readonly aloneBy: Readonly<Record<string, number>>;
  readonly posesWritten: number;
  readonly uploadedBytes: number;
}

/**
 * Characters' skinned draws as the profile counts them: characters wearing parts, skinned draws a pass, of them the
 * batches drawn from the palette pool and the meshes drawn alone (by reason), and the characters on the pool.
 */
export interface ProfileParts {
  readonly characters: number;
  readonly draws: number;
  readonly instanced: number;
  readonly alone: number;
  readonly aloneBy: Readonly<Record<string, number>>;
  readonly palettes: number;
  /**
   * Characters with an animator posed in the frame, not posed (nothing draws them), kept as they were posed (nobody could tell in the picture;
   * absent: older captures), and posed in view but occluded (all absent: older captures, `?poseSkip=off`).
   */
  readonly posed?: number;
  readonly poseSkipped?: number;
  readonly poseKept?: number;
  readonly poseOccluded?: number;
}

/**
 * Ground cover's point sets drawn as the culled-instance table's rows: rule sets, points their places hold, rows
 * (draws) and lists in the last frame, points the view's lists held (a read-back a few frames old), points the view
 * drew after the depth pyramid (its lists' count off that path), and their triangles.
 */
export interface ProfileCoverRows {
  readonly sets: number;
  readonly points: number;
  readonly rows: number;
  readonly lists: number;
  readonly inView: number;
  readonly drawn: number;
  readonly triangles: number;
}

/** The adapter's frame parts as a capture keeps them (plain numbers). */
export interface ProfileFrameParts {
  readonly passes: { readonly first: Readonly<Record<string, number>>; readonly second: Readonly<Record<string, number>> };
  readonly submits: number;
  readonly acquires: number;
  readonly readbacks: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** Everything the profile knows, as plain JSON-serialisable data. */
export interface ProfileReport {
  readonly at: number;
  readonly quality: string | null;
  readonly frameRateCap: number | null;
  /** The interval the frames are judged by (the cap's, else the tier's budget interval). */
  readonly intervalMs: number;
  readonly threads: { readonly page: readonly ProfileFrame[]; readonly sim: readonly ProfileFrame[]; readonly jobs: readonly ProfileFrame[] };
  readonly counters: {
    readonly frames: readonly ProfileFrameCounters[];
    /** The last stats window (`ctx.stats`: draw calls and triangles of its last frame, texture and geometry bytes, objects). */
    readonly stats: BehaviorStats | null;
    readonly instances: { readonly copies: number; readonly inView: number } | null;
    readonly gpuResources: { readonly geometries: number; readonly textures: number; readonly programs: number } | null;
    readonly voxels: ProfileVoxels | null;
    readonly queues: PoolQueues | null;
    /** The interaction field round the camera: objects stamped this frame, whether readers read it, its GPU bytes (absent in older captures; null: no field). */
    readonly interaction?: { readonly stamps: number; readonly live: boolean; readonly bytes: number } | null;
    /**
     * Stored copies drawn as rows of the culled-instance table (WebGPU; absent in older captures, null: no table):
     * sets, rows (draws) and lists in the last frame; copies the view's lists held and all lists held (a read-back
     * a few frames old); copies the view drew after the depth pyramid (its lists' count off that path), and its
     * triangles; the selection's GPU bytes.
     */
    readonly copyRows?: ProfileCopyRows | null;
    /** Ground cover's point sets as rows of the same table (absent in older captures; null: no table). */
    readonly coverRows?: ProfileCoverRows | null;
    /** The models with bones (absent in older captures; null: none placed). */
    readonly characters?: ProfileCharacters | null;
    /** Characters' skinned draws (absent in older captures; null: no character wears parts). */
    readonly parts?: ProfileParts | null;
    /** Bytes resident by memory budget against the tier's table (`page-memory.ts`; absent in older captures). */
    readonly memory?: ProfileMemory;
    /**
     * The frame's parts, summed since the page started (a page that writes captures; absent otherwise): per scene
     * pass the draws listed (opaque, transparent), drawn and their render-object time; queue submits; canvas texture
     * acquires; readbacks by owner (started, done, failed, in flight, most in flight, ms to answer summed).
     */
    readonly frameParts?: ProfileFrameParts;
  };
  readonly gpu: {
    /** Whether the renderer resolves timestamps. */
    readonly timestamps: boolean;
    /** Render and compute passes' shares of the GPU time the last resolve measured (null: not measured). */
    readonly shares: { readonly render: number; readonly compute: number } | null;
    /** Room at the cap: never from timestamps; the headroom meter measures it on demand where the page has it. */
    readonly room: 'headroom meter' | 'not measurable here';
    /** The GPU measurement per pass category: idle, running (its progress), done (its result) (absent in older captures). */
    readonly measure?: GpuMeasureState;
  };
  readonly budget: {
    readonly tier: FrameBudget['tier'];
    readonly hz: number;
    readonly intervalMs: number;
    readonly rows: readonly ProfileBudgetRow[];
    /** The GPU's planned shares (compared with pass shares, not milliseconds). */
    readonly gpu: Readonly<Partial<Record<SpanCategory, number>>>;
  };
  readonly slices: readonly FrameSliceReading[];
  /** What the page's slices may take of a frame together now (ms; null or absent: each its own, whatever the others take). */
  readonly slicesSharedMs?: number | null;
  readonly spikes: readonly ProfileSpike[];
  /** The profiler's own cost: spans the page records a frame, and a span's measured cost on this page (ns). */
  readonly cost: { readonly pageSpansPerFrame: number; readonly nsPerSpan: number };
  /** How many frames of each thread and how many spikes the page has taken in so far: a reader's cursor (`read(after)`). */
  readonly seq: ProfileCursor;
}

/**
 * Where a reader of the profile is: frames of the page and the simulation and
 * spikes taken in so far (each counts up by arrival, so a simulation frame
 * that arrives after a later page frame is still new to a reader).
 */
export interface ProfileCursor {
  readonly page: number;
  readonly sim: number;
  readonly spikes: number;
}

/** A thread's frames made into objects once each (a read makes only the frames that arrived since the last). */
interface FrameCache {
  /** Frames the recorder closed when the cache last caught up. */
  arrived: number;
  own: ProfileFrame[];
  /** The arrival number of each of `own` (the first frame closed is 0). */
  ownSeq: number[];
  jobs: ProfileFrame[];
  jobsSeq: number[];
}

const newCache = (): FrameCache => ({ arrived: 0, own: [], ownSeq: [], jobs: [], jobsSeq: [] });

interface PendingSpike {
  readonly at: number;
  readonly reason: ProfileSpike['reason'];
  readonly ms: number;
  readonly thresholdMs: number;
  from: number;
  to: number;
  until: number;
}

/** The frames of a recorder a spike was settled over, by their place in the order they closed: `first`, and those before `end`. */
interface FrameRange {
  readonly first: number;
  readonly end: number;
}

/**
 * A spike as it is kept: its frames stay in the recorders' rings, and become objects only when the profile is read or
 * the rings are about to lose them. (Where every second picture is a long one a kept spike has gone for a newer one
 * long before that, and the objects of one are hundreds of kB: made for nobody, they made the next picture long.)
 */
interface KeptSpike {
  readonly told: Omit<ProfileSpike, 'threads'>;
  readonly page: FrameRange;
  readonly sim: FrameRange;
  threads: ProfileSpike['threads'] | null;
}

/** A recorder's kept frames that ended at `from` or later. */
function framesSince(rec: SpanRecorder, from: number): FrameRange {
  let back = 0;
  // Frames close in order, so the newest ending before `from` ends the walk (NaN: past the ring).
  while (rec.closedEnd(back) >= from) back++;
  return { first: rec.frameCount - back, end: rec.frameCount };
}

const overlaps = (f: ProfileFrame, from: number, to: number): boolean => f.start <= to && f.start + f.ms >= from;

/** Those of a range that lie over [from, to] (and their job frames), without making any other. */
function framesOver(rec: SpanRecorder, r: FrameRange, from: number, to: number): { own: ProfileFrame[]; jobs: ProfileFrame[] } {
  if (r.first >= r.end) return { own: [], jobs: [] };
  const read = rec.read(rec.frameCount - r.first, rec.frameCount - r.end);
  return { own: read.own.filter((f) => overlaps(f, from, to)), jobs: read.jobs.filter((f) => overlaps(f, from, to)) };
}
/** Frames from one look at the page's heap to the next: the browser gathers what it says each time it is asked. */
const HEAP_EVERY = 8;
const heapNow = (): number => {
  const m = (globalThis as { performance?: { memory?: { usedJSHeapSize?: unknown } } }).performance?.memory?.usedJSHeapSize;
  return typeof m === 'number' ? m : -1;
};

export class PageProfile {
  private readonly page = threadProfiler;
  private readonly sim = new SpanRecorder('sim');
  private readonly counters = new Float64Array(PROFILE_FRAMES * COUNTER_WORDS);
  private lastStart: number | null = null;
  /** The page's heap as last looked at (bytes; -1: not told). */
  private heap = -1;
  private sources: ProfileSources = {};
  private queues: PoolQueues | null = null;
  /** The simulation worker's last resident-bytes reading (none in single-thread mode: its systems register on the page). */
  private simResident: ResidentReading = {};
  private readonly pending: PendingSpike[] = [];
  private readonly spikes: KeptSpike[] = [];
  /** Spikes kept so far (the newest of them are in `spikes`). */
  private spikesKept = 0;
  private readonly pageCache = newCache();
  private readonly simCache = newCache();
  private nsPerSpan: number | null = null;
  /** The interval frames are judged by now, and the tier's budget. */
  private intervalMs: number = FRAME_BUDGET_BY_TIER.medium.intervalMs;
  private budget: FrameBudget = FRAME_BUDGET_BY_TIER.medium;
  private cap: number | null = null;
  private readonly gpu = new GpuMeasureRun(() => ({ target: this.sources.gpuMeasure?.() ?? null, intervalMs: this.intervalMs, budget: this.budget }));

  /** Sources a host or its page gives (laid over the ones given before: a new host's replace the last one's). */
  attach(sources: ProfileSources): void {
    this.sources = { ...this.sources, ...sources };
    // A page with a host is read through its global (Play, an export, the benches and tests).
    (globalThis as Record<string, unknown>)[PROFILE_HOOK] ??= {
      read: (after?: ProfileCursor) => this.read(after),
      readFrames: (after?: ProfileCursor) => this.frames(after),
      gpu: { start: (o?: GpuMeasureOptions) => this.measureGpu(o), state: () => this.gpuState(), cancel: () => this.cancelGpu() },
    };
  }

  /**
   * Starts the GPU measurement (unless one runs): it takes a minute or two and
   * loads the GPU past its cap while it runs. The state now.
   */
  measureGpu(options?: GpuMeasureOptions): GpuMeasureState {
    return this.gpu.start(options);
  }

  /** The GPU measurement's progress, or its last result. */
  gpuState(): GpuMeasureState {
    return this.gpu.state();
  }

  /** A running GPU measurement stops at its next window. */
  cancelGpu(): void {
    this.gpu.cancel();
  }

  /**
   * The frame rate and tier the page draws at: the interval frames are judged by (`pacedMs`: as they are paced on this
   * display; absent or null: the cap's, else the tier's), and the slices the page's arbiter hands out (`aimMs`: of what a
   * frame is to take of that interval; absent or null: all of it).
   */
  follow(frameRateCap: number | null, tier: FrameBudget['tier'], pacedMs: number | null = null, aimMs: number | null = null): void {
    this.cap = frameRateCap;
    this.budget = FRAME_BUDGET_BY_TIER[tier];
    this.intervalMs = pacedMs ?? (frameRateCap !== null ? 1000 / frameRateCap : this.budget.intervalMs);
    frameArbiter.setInterval(this.intervalMs, aimMs);
    frameArbiter.install(this.budget.slices);
  }

  /** A page frame starts (`at`: its animation frame's time on the wall clock). */
  frameStart(at: number): void {
    this.page.beginFrame(at);
  }

  /** The page frame ends (at `end`, else now): its counts, then whether it was a spike. */
  frameEnd(drawCalls: number, triangles: number, end: number = wallClock()): void {
    this.page.endFrame(end);
    const frame = this.page.frameCount - 1;
    const o = (frame % PROFILE_FRAMES) * COUNTER_WORDS;
    this.counters[o] = frame;
    this.counters[o + 1] = drawCalls;
    this.counters[o + 2] = triangles;
    if (frame % HEAP_EVERY === 0) this.heap = heapNow();
    this.counters[o + 3] = this.heap;
    const start = this.page.closedStart();
    const interval = this.lastStart !== null ? start - this.lastStart : 0;
    const threshold = PROFILE_SPIKE_FACTOR * this.intervalMs;
    if (interval > threshold) this.spike('interval', interval, threshold, this.lastStart!, end);
    else if (end - start > this.intervalMs) this.spike('page', end - start, this.intervalMs, start, end);
    this.lastStart = start;
    this.settle(false);
    for (const s of this.spikes) if (this.page.frameCount - s.page.first >= this.page.frames) this.made(s);
  }

  /** A tick's frame from the simulation worker: its profiler frames and its pools' queues. */
  simFrames(profile: PackedProfile | undefined, queues: PoolQueues | undefined, resident?: ResidentReading): void {
    if (queues !== undefined) this.queues = queues;
    if (resident !== undefined) this.simResident = resident;
    if (profile === undefined) return;
    const before = this.sim.frameCount;
    const coming = packedFrames(profile);
    for (const s of this.spikes) if (before + coming - s.sim.first > this.sim.frames) this.made(s);
    if (!this.sim.ingest(profile)) return;
    for (let back = 0; back < this.sim.frameCount - before; back++) {
      const start = this.sim.closedStart(back);
      const ms = this.sim.closedEnd(back) - start;
      if (ms > this.intervalMs) this.spike('sim', ms, this.intervalMs, start, start + ms);
    }
  }

  private spike(reason: ProfileSpike['reason'], ms: number, thresholdMs: number, from: number, to: number): void {
    const open = this.pending.find((p) => p.from <= to && p.to >= from);
    if (open !== undefined) {
      open.from = Math.min(open.from, from);
      open.to = Math.max(open.to, to);
      return;
    }
    this.pending.push({ at: wallClock(), reason, ms, thresholdMs, from, to, until: this.page.frameCount + SPIKE_SETTLE_FRAMES });
  }

  /** Spikes whose other threads' frames had time to arrive are kept (`all`: every pending one, for a read). */
  private settle(all: boolean): void {
    if (this.pending.length === 0) return;
    const now = this.page.frameCount;
    for (let i = 0; i < this.pending.length; ) {
      const p = this.pending[i]!;
      if (!all && p.until > now) {
        i++;
        continue;
      }
      this.pending.splice(i, 1);
      const told = { at: p.at, reason: p.reason, ms: p.ms, thresholdMs: p.thresholdMs, from: p.from, to: p.to };
      this.spikes.push({ told, page: framesSince(this.page, p.from), sim: framesSince(this.sim, p.from), threads: null });
      this.spikesKept += 1;
      if (this.spikes.length > PROFILE_SPIKES) this.spikes.splice(0, this.spikes.length - PROFILE_SPIKES);
    }
  }

  /** A kept spike with the frames over its window, made into objects now unless they were before. */
  private made(s: KeptSpike): ProfileSpike {
    const { from, to } = s.told;
    if (s.threads === null) {
      const page = framesOver(this.page, s.page, from, to);
      const sim = framesOver(this.sim, s.sim, from, to);
      s.threads = { page: page.own, sim: sim.own, jobs: [...page.jobs, ...sim.jobs].sort((a, b) => a.start - b.start) };
    }
    return { ...s.told, threads: s.threads };
  }

  /**
   * The cache catches up with its recorder: only frames closed since the last
   * time are made into objects (a spike or a read right after another costs
   * the new frames, not the whole rings). The cache keeps what the ring keeps.
   */
  private catchUp(rec: SpanRecorder, c: FrameCache): void {
    const n = rec.frameCount;
    const fresh = Math.min(n - c.arrived, rec.frames);
    if (fresh <= 0) return;
    const r = rec.read(fresh);
    // The frames read are the newest `r.own.length` closed (an open frame may hold the oldest slot).
    const first = n - r.own.length;
    r.own.forEach((f, i) => {
      c.own.push(f);
      c.ownSeq.push(first + i);
    });
    // A frame's job workers' frame shares its slot, so its start.
    const seqOfStart = new Map(r.own.map((f, i) => [f.start, first + i]));
    for (const j of r.jobs) {
      c.jobs.push(j);
      c.jobsSeq.push(seqOfStart.get(j.start) ?? n - 1);
    }
    c.arrived = n;
    const drop = c.own.length - rec.frames;
    if (drop > 0) {
      c.own.splice(0, drop);
      c.ownSeq.splice(0, drop);
    }
    const oldest = c.ownSeq[0] ?? n;
    let k = 0;
    while (k < c.jobsSeq.length && c.jobsSeq[k]! < oldest) k++;
    if (k > 0) {
      c.jobs.splice(0, k);
      c.jobsSeq.splice(0, k);
    }
  }

  /** Every thread's kept frames (`after`: only those that arrived since that cursor). */
  private threads(after?: ProfileCursor): { page: ProfileFrame[]; sim: ProfileFrame[]; jobs: ProfileFrame[] } {
    this.catchUp(this.page, this.pageCache);
    this.catchUp(this.sim, this.simCache);
    const cut = (frames: ProfileFrame[], seq: number[], from: number | undefined): ProfileFrame[] => (from === undefined ? [...frames] : frames.filter((_, i) => seq[i]! >= from));
    const p = this.pageCache;
    const s = this.simCache;
    const jobs = [...cut(p.jobs, p.jobsSeq, after?.page), ...cut(s.jobs, s.jobsSeq, after?.sim)].sort((a, b) => a.start - b.start);
    return { page: cut(p.own, p.ownSeq, after?.page), sim: cut(s.own, s.ownSeq, after?.sim), jobs };
  }

  private counterFrames(): ProfileFrameCounters[] {
    const out: ProfileFrameCounters[] = [];
    const n = this.page.frameCount;
    for (let f = Math.max(0, n - PROFILE_FRAMES); f < n; f++) {
      const o = (f % PROFILE_FRAMES) * COUNTER_WORDS;
      const heap = this.counters[o + 3]!;
      out.push({ frame: this.counters[o]!, drawCalls: this.counters[o + 1]!, triangles: this.counters[o + 2]!, heapBytes: heap >= 0 ? heap : null });
    }
    return out;
  }

  private budgetRows(t: { page: ProfileFrame[]; sim: ProfileFrame[]; jobs: ProfileFrame[] }): ProfileBudgetRow[] {
    const rows: ProfileBudgetRow[] = [];
    const workers = Math.max(1, this.queues?.workers ?? 1);
    for (const thread of ['page', 'sim', 'jobs'] as const) {
      const frames = t[thread];
      for (const category of SPAN_CATEGORIES) {
        const budgetMs = frameBudgetMs(this.budget, thread, category);
        let sum = 0;
        let worst = 0;
        for (const f of frames) {
          const v = (f.byCategory[category] ?? 0) / (thread === 'jobs' ? workers : 1);
          sum += v;
          worst = Math.max(worst, v);
        }
        if (budgetMs === 0 && sum === 0) continue;
        // Job frames exist only where a job answered: the mean is over the page's frames, as the budget is a frame's.
        const n = thread === 'jobs' ? Math.max(1, t.page.length) : Math.max(1, frames.length);
        const meanMs = sum / n;
        rows.push({ thread, category, budgetMs, meanMs, worstMs: worst, use: budgetMs > 0 ? meanMs / budgetMs : null });
      }
    }
    return rows;
  }

  /** A span's cost on this page (ns), measured once on a recorder of its own. */
  private spanCost(): number {
    if (this.nsPerSpan !== null) return this.nsPerSpan;
    const r = new SpanRecorder('page', 1, 5000);
    const id = r.span('cost', 'other');
    // Enough spans that a page's coarse clock (0.1 ms where the page is not cross-origin isolated) reads them to a few ns.
    const n = 5000;
    const t0 = performance.now();
    r.beginFrame();
    for (let i = 0; i < n; i++) {
      r.begin(id);
      r.end();
    }
    r.endFrame();
    this.nsPerSpan = ((performance.now() - t0) * 1e6) / n;
    return this.nsPerSpan;
  }

  /** Bytes resident by memory budget now, against the tier's table (the report's `counters.memory`). */
  memory(): ProfileMemory {
    const d = this.sources.diagnostics?.() as { ok?: boolean; diagnostics?: unknown } | undefined;
    return this.memoryOf(d?.ok === true ? d.diagnostics : undefined);
  }

  private memoryOf(diagnostics: unknown): ProfileMemory {
    return memoryReport(this.budget.tier, [residentBytes.read(), this.simResident], diagnostics);
  }

  /**
   * Only the threads' frames that arrived since `after` (every kept frame without it), the interval they are judged
   * by and the cursor for the next call: a cheap read for a reader that follows frames (the diagnostics, budget and
   * counters a whole {@link read} gathers are not asked).
   */
  frames(after?: ProfileCursor): { threads: { page: ProfileFrame[]; sim: ProfileFrame[]; jobs: ProfileFrame[] }; intervalMs: number; seq: ProfileCursor } {
    const threads = this.threads(after);
    return { threads, intervalMs: this.intervalMs, seq: { page: this.page.frameCount, sim: this.sim.frameCount, spikes: this.spikesKept } };
  }

  /**
   * The whole profile now (plain data). With `after` (a cursor an earlier
   * read returned as `seq`), the threads' frames, the page's counter frames
   * and the spikes are only those taken in since; the budget's use is still
   * over every kept frame.
   */
  read(after?: ProfileCursor): ProfileReport {
    this.settle(true);
    const all = this.threads();
    const t = after === undefined ? all : this.threads(after);
    const counterFrames = this.counterFrames();
    const stats = this.sources.stats?.() ?? null;
    const d = this.sources.diagnostics?.() as { ok?: boolean; diagnostics?: { lod?: { instances?: { copies?: number; inView?: number } }; gpu?: { geometries?: number; textures?: number; programs?: number }; interaction?: { field?: { stamps: number; live: boolean; bytes: number } }; characters?: ProfileCharacters; parts?: ProfileParts; frameParts?: ProfileFrameParts; occlusion?: { copies?: (ProfileCopyRows & { cover?: { sets: number; copies: number; rows: number; lists: number; inView: number; drawn: number; triangles: number } }) | null } } } | undefined;
    const inst = d?.ok === true ? d.diagnostics?.lod?.instances : undefined;
    const gpuMem = d?.ok === true ? d.diagnostics?.gpu : undefined;
    const field = d?.ok === true ? d.diagnostics?.interaction?.field : undefined;
    const rows = d?.ok === true ? d.diagnostics?.occlusion?.copies : undefined;
    const characters = d?.ok === true ? d.diagnostics?.characters : undefined;
    const parts = d?.ok === true ? d.diagnostics?.parts : undefined;
    const frameParts = d?.ok === true ? d.diagnostics?.frameParts : undefined;
    const voxels = this.sources.voxels?.() ?? null;
    const memory = this.memoryOf(d?.ok === true ? d.diagnostics : undefined);
    const passes = this.sources.gpuPasses?.() ?? null;
    const total = passes === null ? 0 : passes.renderMs + (passes.computeMs ?? 0);
    const spans = all.page.reduce((n, f) => n + f.spans.length + f.dropped, 0);
    const newSpikes = after === undefined ? this.spikes.length : Math.max(0, Math.min(this.spikes.length, this.spikesKept - after.spikes));
    return {
      at: wallClock(),
      quality: stats?.quality ?? null,
      frameRateCap: this.cap,
      intervalMs: this.intervalMs,
      threads: t,
      counters: {
        frames: after === undefined ? counterFrames : counterFrames.filter((c) => c.frame >= after.page),
        stats,
        instances: inst !== undefined ? { copies: inst.copies ?? 0, inView: inst.inView ?? 0 } : null,
        gpuResources: gpuMem !== undefined ? { geometries: gpuMem.geometries ?? 0, textures: gpuMem.textures ?? 0, programs: gpuMem.programs ?? 0 } : null,
        voxels,
        queues: this.queues,
        interaction: field !== undefined ? { stamps: field.stamps, live: field.live, bytes: field.bytes } : null,
        copyRows: rows !== undefined && rows !== null ? { sets: rows.sets, copies: rows.copies, rows: rows.rows, lists: rows.lists, inView: rows.inView, listed: rows.listed, drawn: rows.drawn, triangles: rows.triangles, levels: rows.levels, bytes: rows.bytes, ...(rows.shared !== undefined ? { shared: rows.shared } : {}), ...(rows.models !== undefined ? { models: rows.models } : {}), ...(rows.late !== undefined ? { late: { ...rows.late } } : {}), ...(rows.poolBytes !== undefined ? { poolBytes: rows.poolBytes } : {}), ...(rows.poolFree !== undefined ? { poolFree: rows.poolFree } : {}), ...(rows.poolChunks !== undefined ? { poolChunks: rows.poolChunks } : {}), ...(rows.mergedPath !== undefined ? { mergedPath: rows.mergedPath } : {}), ...(rows.mergedDraws !== undefined ? { mergedDraws: rows.mergedDraws } : {}), ...(rows.offsetsIssued !== undefined ? { offsetsIssued: rows.offsetsIssued } : {}) } : null,
        memory,
        ...(frameParts !== undefined ? { frameParts } : {}),
        characters: characters !== undefined ? { ...characters, aloneBy: { ...characters.aloneBy } } : null,
        parts: parts !== undefined ? { characters: parts.characters, draws: parts.draws, instanced: parts.instanced, alone: parts.alone, aloneBy: { ...parts.aloneBy }, palettes: parts.palettes, ...(parts.posed !== undefined ? { posed: parts.posed, poseSkipped: parts.poseSkipped ?? 0, ...(parts.poseKept !== undefined ? { poseKept: parts.poseKept } : {}), poseOccluded: parts.poseOccluded ?? 0 } : {}) } : null,
        coverRows: rows?.cover !== undefined ? { sets: rows.cover.sets, points: rows.cover.copies, rows: rows.cover.rows, lists: rows.cover.lists, inView: rows.cover.inView, drawn: rows.cover.drawn, triangles: rows.cover.triangles } : null,
      },
      gpu: {
        timestamps: passes !== null,
        shares: passes !== null && total > 0 ? { render: passes.renderMs / total, compute: (passes.computeMs ?? 0) / total } : null,
        room: this.sources.meter?.() === true ? 'headroom meter' : 'not measurable here',
        measure: this.gpu.state(),
      },
      budget: { tier: this.budget.tier, hz: this.budget.hz, intervalMs: this.budget.intervalMs, rows: this.budgetRows(all), gpu: this.budget.gpu },
      slices: frameArbiter.read(),
      slicesSharedMs: frameArbiter.sharedMs,
      spikes: this.spikes.slice(this.spikes.length - newSpikes).map((s) => this.made(s)),
      cost: { pageSpansPerFrame: all.page.length > 0 ? spans / all.page.length : 0, nsPerSpan: this.spanCost() },
      seq: { page: this.page.frameCount, sim: this.sim.frameCount, spikes: this.spikesKept },
    };
  }
}

/** A profile in a few numbers, for a bench's line (own ms a frame per thread, the busy share of the wall time its frames cover). */
export interface ProfileSummary {
  readonly frames: { readonly page: number; readonly sim: number; readonly jobs: number };
  /** Own ms a page frame: the page's spans, and the simulation's and the job workers' over the same frames. */
  readonly msPerFrame: { readonly page: number; readonly sim: number | null; readonly jobs: number | null };
  readonly busy: { readonly page: number; readonly sim: number | null };
  /** Per thread and category, the mean own ms a frame where it is above zero, beside its budget. */
  readonly rows: readonly ProfileBudgetRow[];
  readonly spikes: number;
  readonly spansPerFrame: number;
  readonly nsPerSpan: number;
}

const ownMs = (frames: readonly ProfileFrame[]): number => frames.reduce((n, f) => n + Object.values(f.byCategory).reduce((m, v) => m + (v ?? 0), 0), 0);
const wallMs = (frames: readonly ProfileFrame[]): number => (frames.length === 0 ? 0 : frames[frames.length - 1]!.start + frames[frames.length - 1]!.ms - frames[0]!.start);
const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** The summary of a profile read (`ProfileReport`). */
export function profileSummary(r: ProfileReport): ProfileSummary {
  const { page, sim, jobs } = r.threads;
  const per = (frames: readonly ProfileFrame[]): number | null => (frames.length === 0 ? null : round3(ownMs(frames) / frames.length));
  const busy = (frames: readonly ProfileFrame[]): number | null => (frames.length < 2 ? null : round3(ownMs(frames) / Math.max(1e-9, wallMs(frames))));
  return {
    frames: { page: page.length, sim: sim.length, jobs: jobs.length },
    msPerFrame: { page: per(page) ?? 0, sim: per(sim), jobs: jobs.length === 0 ? null : round3(ownMs(jobs) / Math.max(1, page.length)) },
    busy: { page: busy(page) ?? 0, sim: busy(sim) },
    rows: r.budget.rows.filter((x) => x.meanMs > 0).map((x) => ({ ...x, meanMs: round3(x.meanMs), worstMs: round3(x.worstMs), budgetMs: round3(x.budgetMs), use: x.use === null ? null : round3(x.use) })),
    spikes: r.spikes.length,
    spansPerFrame: round3(r.cost.pageSpansPerFrame),
    nsPerSpan: Math.round(r.cost.nsPerSpan),
  };
}

/** This page's profile (one per page: every host on it records into the same page thread). */
export const pageProfile = new PageProfile();

/** The host's stages of a page frame as spans (the adapter's stages nest inside the render). */
export const HOST_SPAN = Object.freeze({
  scenes: threadProfiler.span('scene requests', 'other'),
  input: threadProfiler.span('input and UI', 'ui'),
  overlays: threadProfiler.span('overlays', 'ui'),
  host: threadProfiler.span('saves, problems and assets', 'other'),
  audio: threadProfiler.span('sounds and music', 'audio'),
  render: threadProfiler.span('render frame', 'render'),
  anchors: threadProfiler.span('UI anchors', 'ui'),
});

/** The global a page's tools read the profile through (Play, an export, the benches and e2e tests). */
export const PROFILE_HOOK = '__tlProfiler';
