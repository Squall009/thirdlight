/**
 * The worker pool streaming jobs run on.
 *
 * - **Workers** are module workers behind {@link PoolWorker} (a browser
 *   `Worker`, or a Node `worker_threads` Worker in tests), each serving
 *   {@link serveJobs}. The pool's size is a setting; it holds no world state.
 * - **Priority.** Jobs wait in one {@link JobQueue} (edit, near, far, mip, then
 *   distance) and go to a worker as one frees up; a queued job can be moved
 *   (the focus moved) or cancelled.
 * - **Work ahead.** The pool's thread hears of a worker's answer only between
 *   its own tasks: a frame of a busy thread is longer than ten jobs. With
 *   `aheadMs` each worker is given that much work ahead of its answers, by
 *   what such jobs took so far, so that it has some while it waits to be
 *   heard. An edit's jobs do not queue up behind it: they go out at once and
 *   are the next their worker takes (job-worker.ts).
 * - **Background.** A job marked `background` (the far field's) waits in a
 *   queue of its own, bounded the same way, and goes to a worker when no
 *   other job waits or while fewer than `backgroundWorkers` workers run one
 *   (their share of the work ahead, where there is any): the near field's
 *   work goes first, yet a steady stream of it (a fast flight) never stops
 *   the background's.
 * - **Back-pressure.** At most `maxQueued` jobs wait; past that a submit is
 *   answered `queue_full` at once, and `room()` tells a producer how many
 *   more it may queue, so a fast flight never queues the whole ring.
 * - **Timeouts.** A job not answered within `timeoutMs` of being sent is
 *   answered `timeout`; its late reply is ignored by id. The worker stays
 *   busy until it does reply, and one silent for `hangMs` is replaced.
 * - **Job ids.** The pool hands them out ({@link WorkerPool.nextJobId}): every
 *   producer that sends to it takes its ids there, so two never meet. A job
 *   whose id is still live is answered `duplicate_id` and counted, never
 *   thrown (a throw inside a producer's pass surfaced as a page error), and the
 *   live job runs on.
 * - **Cancellation.** A queued job is dropped unsent; a sent one is answered
 *   `cancelled` at once and its reply ignored.
 * - **Workers that do not start.** A worker that fails before it has answered
 *   anything (its script did not load, or threw as it started) is started
 *   again after a wait, longer each time in a row (`againInMs`): a line that
 *   dropped comes back, and a script that is not there is not asked for
 *   without end. Its place takes no job meanwhile: they wait in the queue.
 *   After {@link WORKER_START_TRIES} failures a worker in a row the pool names
 *   why in `failure` and tells its `onFailure` listeners (once, until a worker
 *   has answered); it goes on trying.
 *
 * Buffers in a job's transfer list move to the worker when it is sent (not
 * when it is queued), and the reply's buffers move back.
 */
import { againInMs, threadProfiler, wallClock, type SpanId } from '@thirdlight/shared';

import { JobQueue } from './job-queue';
import { STREAM_JOB_VERSION, type JobErrorCode, type JobLane, type JobReply, type JobRequest } from './stream-job';

/** One module worker as the pool drives it. */
export interface PoolWorker {
  post(message: JobRequest, transfer: ArrayBuffer[]): void;
  /** Registers the pool's listeners (called once per worker). */
  listen(onMessage: (data: unknown) => void, onError: (error: unknown) => void): void;
  terminate(): void;
}

/** A browser `Worker` (or anything with its event API) as a {@link PoolWorker}. */
export function eventTargetWorker(w: {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: 'message' | 'error', listener: (ev: Event) => void): void;
  terminate(): void;
}): PoolWorker {
  return {
    post: (m, t) => w.postMessage(m, t),
    listen: (onMessage, onError) => {
      w.addEventListener('message', (ev) => onMessage((ev as MessageEvent).data));
      w.addEventListener('error', (ev) => onError(ev));
    },
    terminate: () => w.terminate(),
  };
}

/**
 * The pool settings the streaming pages and runs use: a job unanswered in
 * 5 s is answered `timeout` (a derive takes milliseconds; 5 s means a stuck
 * worker), and up to 64 jobs a worker wait, at least 256 (a full ring's
 * refill at the low tier): a full queue stays back-pressure, not a pool
 * starved of work, however many workers it has. The work ahead of a worker
 * outlasts a frame of a thread that a level is loading on.
 */
export const STREAM_POOL_SETTINGS = Object.freeze({ timeoutMs: 5000, maxQueued: 256, queuedPerWorker: 64, aheadMs: 30 });

/** What a job counts for at least in the work ahead of a worker (µs): sending and hearing of it takes as long. */
const LEAST_JOB_US = 500;
/** What one of a kind and level that none has come back of yet counts for (µs). */
const UNKNOWN_JOB_US = 5000;
/** How far the mean time of a kind's jobs moves with each. */
const USUAL_FOLLOW = 1 / 8;

/** The share of a pool's workers kept for background jobs while they wait (at least one worker). */
export const BACKGROUND_WORKER_SHARE = 0.25;

/** A pool that had nothing to do for this long has done its world's first chunks: from then on {@link WorkerPool.busyAtMost} holds. */
export const FIRST_FILL_REST_MS = 250;

export interface WorkerPoolOptions {
  /** Workers (at least 1). */
  readonly size: number;
  /** Starts worker `index` (again, when one is replaced). */
  create(index: number): PoolWorker;
  /** A sent job not answered within this is answered `timeout`. */
  readonly timeoutMs: number;
  /** A worker silent this long on a sent job is replaced (default 4 × timeoutMs). */
  readonly hangMs?: number;
  /** Jobs that may wait (back-pressure); at least `queuedPerWorker` a worker when that is set. */
  readonly maxQueued: number;
  /** Jobs that may wait a worker (default 0: `maxQueued` alone); the bound follows the pool's size as it is resized. */
  readonly queuedPerWorker?: number;
  /** Milliseconds of work a worker is given ahead of its answers (see the module's comment; default 0: one job at a time). */
  readonly aheadMs?: number;
  /**
   * Workers background jobs may hold while other jobs wait (default {@link BACKGROUND_WORKER_SHARE} of the size, following a
   * resize; one at a time, at least one worker).
   */
  readonly backgroundWorkers?: number;
  /** What the workers run (a script's address), named when they do not start. */
  readonly script?: string;
}

/** Failed starts in a row, per worker of the pool, after which the pool says so (see the module's comment). */
export const WORKER_START_TRIES = 3;

export interface PoolJob {
  readonly id: number;
  readonly kind: string;
  readonly lane: JobLane;
  readonly distance: number;
  readonly input: unknown;
  readonly transfer: ArrayBuffer[];
  /** A background job: its own queue and share of the workers (see the module's comment). */
  readonly background?: boolean;
  /** The chunk-tree level it works on, for the longest-job stats (absent: the input's `level`, else 0). */
  readonly level?: number;
}

export type JobOutcome<O = unknown> =
  | { readonly status: 'done'; readonly output: O; readonly workerUs: number; readonly queueMs: number; readonly runMs: number }
  | { readonly status: 'cancelled' | 'timeout' | 'queue_full' | 'duplicate_id' | 'worker_lost' }
  | { readonly status: JobErrorCode; readonly message: string };

/** What the open pools of this thread have waiting and running (the profiler's queue counters). */
export interface PoolQueues {
  readonly pools: number;
  readonly workers: number;
  readonly queued: number;
  readonly backgroundQueued: number;
  readonly inFlight: number;
  /** The longest jobs by kind, lane and level over the open pools, longest first (at most {@link LONGEST_JOBS_SHOWN}). */
  readonly longest: readonly LongestJob[];
}

/**
 * The longest worker time seen for one kind, lane and level of job, and how many such jobs were answered: what
 * names the jobs that hold a worker past a frame (a slow load's culprit is a kind and level, not a mean).
 */
export interface LongestJob {
  readonly kind: string;
  readonly lane: JobLane;
  readonly level: number;
  /** The longest job's time on its worker (microseconds, the worker's own clock). */
  readonly workerUs: number;
  /** Jobs of this kind, lane and level answered. */
  readonly jobs: number;
}

/** Entries the live queues (and so the profile's digest) carry of the longest-job list. */
export const LONGEST_JOBS_SHOWN = 6;

/** A job's chunk-tree level: its own, else its input's `level`, else 0. */
function jobLevel(job: PoolJob): number {
  if (job.level !== undefined) return job.level;
  const l = (job.input as { level?: unknown } | null)?.level;
  return typeof l === 'number' && Number.isInteger(l) && l >= 0 ? l : 0;
}

/** The `n` longest entries of a pool's longest-job table (or several pools'), longest first. */
export function longestJobs(tables: Iterable<ReadonlyMap<string, LongestJob>>, n = LONGEST_JOBS_SHOWN): LongestJob[] {
  const all: LongestJob[] = [];
  for (const t of tables) all.push(...t.values());
  return all.sort((a, b) => b.workerUs - a.workerUs || b.jobs - a.jobs).slice(0, n);
}

/** The pools of this thread not yet closed. */
const openPools = new Set<WorkerPool>();

/**
 * How long a thread that closed a pool waits before it may itself be terminated. Chrome lets a worker that is
 * terminated while the workers it started are still ending outlive its page (and keep that page in memory: Play
 * stopped while a voxel world streamed in); the web gives no signal that a worker has ended, and this gap
 * measured clean where none or the jobs' answers alone were not.
 */
export const POOL_END_GRACE_MS = 250;
/** When this thread last closed a pool. */
let lastPoolClose = Number.NEGATIVE_INFINITY;

/** Resolves once the workers of this thread's closed pools have had {@link POOL_END_GRACE_MS} to end. */
export function poolWorkersEnded(): Promise<void> {
  const wait = lastPoolClose + POOL_END_GRACE_MS - performance.now();
  return wait > 0 ? new Promise((resolve) => setTimeout(resolve, wait)) : Promise.resolve();
}

/** The open pools' queues summed (null: no pool open). */
export function livePoolQueues(): PoolQueues | null {
  if (openPools.size === 0) return null;
  let workers = 0;
  let queued = 0;
  let backgroundQueued = 0;
  let inFlight = 0;
  for (const p of openPools) {
    workers += p.size;
    queued += p.queued;
    backgroundQueued += p.backgroundQueued;
    inFlight += p.inFlight;
  }
  return { pools: openPools.size, workers, queued, backgroundQueued, inFlight, longest: longestJobs([...openPools].map((p) => p.stats.longest)) };
}

/** A job kind's span in the thread's profiler (loading reads and decodes, the rest derive and mesh). */
const jobSpans = new Map<string, SpanId>();
const jobSpan = (kind: string): SpanId => {
  let id = jobSpans.get(kind);
  if (id === undefined) jobSpans.set(kind, (id = threadProfiler.span(`job ${kind}`, kind === 'load' ? 'voxelStream' : 'voxelMesh')));
  return id;
};

/** Samples kept per series (the newest; older ones are overwritten). */
const SAMPLES = 8192;

/** A bounded series of samples. */
export class SampleRing {
  private readonly a = new Float64Array(SAMPLES);
  private n = 0;
  add(v: number): void {
    this.a[this.n % SAMPLES] = v;
    this.n++;
  }
  get count(): number {
    return this.n;
  }
  /** The kept samples, sorted. */
  sorted(): Float64Array {
    return this.a.slice(0, Math.min(this.n, SAMPLES)).sort();
  }
  /** Quantile q (0 … 1) of the kept samples, NaN when empty. */
  quantile(q: number): number {
    const s = this.sorted();
    return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
  }
  clear(): void {
    this.n = 0;
  }
}

export interface PoolStats {
  submitted: number;
  done: number;
  failed: number;
  queueFull: number;
  /** Submits refused because a job with the same id was still live. */
  duplicateIds: number;
  cancelledQueued: number;
  cancelledSent: number;
  timeouts: number;
  /** Replies that came for a job no longer live (cancelled, timed out). */
  lateReplies: number;
  replaced: number;
  /** Milliseconds from submit to send, send to answer; worker microseconds per job. */
  readonly queueMs: SampleRing;
  readonly runMs: SampleRing;
  readonly workerUs: SampleRing;
  /** The longest job answered, keyed `kind/lane/level` ({@link longestJobs} lists them). */
  readonly longest: Map<string, LongestJob>;
}

/** A pool's counters as diagnostics show them (one list, so a new counter shows everywhere at once). */
export interface PoolCounters {
  readonly submitted: number;
  readonly done: number;
  readonly failed: number;
  readonly timeouts: number;
  readonly lateReplies: number;
  readonly replaced: number;
  readonly queueFull: number;
  readonly duplicateIds: number;
  readonly cancelledQueued: number;
  readonly cancelledSent: number;
}

/** The counters of a pool's stats, without its sample series. */
export function poolCounters(s: PoolStats): PoolCounters {
  return { submitted: s.submitted, done: s.done, failed: s.failed, timeouts: s.timeouts, lateReplies: s.lateReplies, replaced: s.replaced, queueFull: s.queueFull, duplicateIds: s.duplicateIds, cancelledQueued: s.cancelledQueued, cancelledSent: s.cancelledSent };
}

interface Pending {
  readonly job: PoolJob;
  readonly resolve: (o: JobOutcome) => void;
  readonly queuedAt: number;
  sentAt: number;
  worker: number;
  /** Its lane now (it can be moved while it waits). */
  lane: JobLane;
  /** What it counts for in the work ahead of its worker (µs; set when it is sent). */
  usualUs: number;
  /** Answered already (timed out or cancelled): a reply now is ignored. */
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  hang: ReturnType<typeof setTimeout> | null;
}

interface Slot {
  worker: PoolWorker;
  /** Jobs sent and not yet replied to (including settled ones still running). */
  readonly sent: Set<number>;
  /** How long those are thought to take (µs), and the edits' among them. */
  aheadUs: number;
  editUs: number;
  generation: number;
  /** It has answered something (a worker that fails before is one that did not start). */
  answered: boolean;
  /** How many before it, in a row, did not start. */
  readonly failed: number;
  /** Its worker did not start: the wait until the next one is (it takes no job meanwhile). */
  again: ReturnType<typeof setTimeout> | null;
}

export class WorkerPool {
  private readonly opts: Required<Omit<WorkerPoolOptions, 'backgroundWorkers'>> & Pick<WorkerPoolOptions, 'backgroundWorkers'>;
  /**
   * Workers jobs are sent to: the first `active` slots. A slot past it (the pool was made smaller) gets nothing new and
   * ends once its jobs are answered.
   */
  private active: number;
  /** The most of them given jobs at once ({@link busyAtMost}; null: all). */
  private most: number | null = null;
  /** Since when nothing is asked of the pool (null: something is), and whether its world's first chunks are done ({@link FIRST_FILL_REST_MS}). */
  private idleSince: number | null = null;
  private filled = false;
  private readonly closeListeners: (() => void)[] = [];
  private readonly queue = new JobQueue<Pending>();
  private readonly back = new JobQueue<Pending>();
  /** Background jobs sent and not yet answered, and how long they are thought to take (µs). */
  private backRunning = 0;
  private backUs = 0;
  /** What a job of a kind and level took so far (µs), the newest counting most. */
  private readonly usual = new Map<string, number>();
  private readonly live = new Map<number, Pending>();
  private readonly slots: Slot[] = [];
  private closed = false;
  /** The last job id handed out. */
  private lastJobId = 0;
  /** Workers that failed before answering anything since a worker last answered. */
  private failedStarts = 0;
  /** Why nothing is answered: its workers did not start, time after time (null: they run, or were not tried often enough to say). */
  failure: string | null = null;
  private readonly failureListeners: ((reason: string) => void)[] = [];
  readonly stats: PoolStats = {
    submitted: 0,
    done: 0,
    failed: 0,
    queueFull: 0,
    duplicateIds: 0,
    cancelledQueued: 0,
    cancelledSent: 0,
    timeouts: 0,
    lateReplies: 0,
    replaced: 0,
    queueMs: new SampleRing(),
    runMs: new SampleRing(),
    workerUs: new SampleRing(),
    longest: new Map(),
  };

  constructor(opts: WorkerPoolOptions) {
    if (!Number.isInteger(opts.size) || opts.size < 1) throw new RangeError(`pool size ${opts.size}`);
    if (!(opts.timeoutMs > 0) || !Number.isInteger(opts.maxQueued) || opts.maxQueued < 1) throw new RangeError('pool timeout and queue bound must be positive');
    this.opts = { hangMs: opts.timeoutMs * 4, aheadMs: 0, script: 'the worker script', queuedPerWorker: 0, ...opts };
    this.active = opts.size;
    for (let i = 0; i < opts.size; i++) this.slots.push(this.start(i, 0));
    openPools.add(this);
  }

  /**
   * Sends jobs to `size` workers from now: more are started at once; past it, a worker running a job finishes it and
   * ends, an idle one ends now. The queue's bound and the background share follow the size.
   */
  resize(size: number): void {
    if (!Number.isInteger(size) || size < 1) throw new RangeError(`pool size ${size}`);
    if (this.closed) return;
    this.active = size;
    while (this.slots.length < size) this.slots.push(this.start(this.slots.length, 0));
    this.endRetired();
    this.pump();
  }

  /**
   * No more than `n` workers are given jobs at once from now on (null: all again). The others stay: for a world's first
   * chunks and for what an edit changed, which somebody waits for, all are given jobs whatever `n`.
   */
  busyAtMost(n: number | null): void {
    if (n === this.most) return;
    this.most = n;
    this.pump();
  }

  /** The workers that are given jobs now. */
  private get given(): number {
    return this.most === null || !this.filled ? this.active : Math.min(this.active, this.most);
  }

  /** Ends the slots past the size from the last while they run nothing (a busy one ends when it answers). */
  private endRetired(): void {
    while (this.slots.length > this.active && this.slots[this.slots.length - 1]!.sent.size === 0) this.end(this.slots.pop()!);
  }

  /** Ends a slot's worker, and the wait for its next. */
  private end(slot: Slot): void {
    if (slot.again !== null) clearTimeout(slot.again);
    slot.again = null;
    try {
      slot.worker.terminate();
    } catch {
      // A worker that is already gone cannot be terminated again.
    }
  }

  /** Calls `listener` once the pool is closed. */
  onClose(listener: () => void): void {
    if (this.closed) listener();
    else this.closeListeners.push(listener);
  }

  /** The jobs that may wait in each queue now. */
  private get bound(): number {
    return Math.max(this.opts.maxQueued, this.opts.queuedPerWorker * this.active);
  }

  /** Whether a background job may go out while others wait. */
  private backgroundTurn(): boolean {
    const share = this.opts.backgroundWorkers ?? this.given * BACKGROUND_WORKER_SHARE;
    return this.opts.aheadMs > 0 ? this.backUs < share * this.opts.aheadMs * 1000 : this.backRunning < Math.max(1, Math.round(share));
  }

  private start(index: number, generation: number, failed = 0): Slot {
    const worker = this.opts.create(index);
    const slot: Slot = { worker, sent: new Set(), aheadUs: 0, editUs: 0, generation, answered: false, failed, again: null };
    worker.listen(
      (data) => {
        if (this.slots[index] !== slot) return;
        slot.answered = true;
        this.failedStarts = 0;
        this.failure = null;
        this.reply(index, data);
      },
      () => {
        if (this.closed || this.slots[index] !== slot || slot.again !== null) return;
        if (slot.answered || index >= this.active) this.replace(index);
        else this.startAgainLater(index);
      },
    );
    return slot;
  }

  /** Slot `index`'s worker failed before it answered anything: another is started after a wait. */
  private startAgainLater(index: number): void {
    const slot = this.slots[index]!;
    this.end(slot);
    slot.again = setTimeout(() => {
      this.slots[index] = this.start(index, slot.generation + 1, slot.failed + 1);
      this.pump();
    }, againInMs(slot.failed + 1));
    if (++this.failedStarts >= WORKER_START_TRIES * this.slots.length && this.failure === null) this.tellFailure();
    this.lose(slot);
    this.pump();
  }

  /** Calls `listener` with the reason each time the pool's workers turn out not to start (at once if they do not now). */
  onFailure(listener: (reason: string) => void): void {
    this.failureListeners.push(listener);
    if (this.failure !== null) listener(this.failure);
  }

  private tellFailure(): void {
    this.failure = `its ${this.slots.length} worker(s) never started (${this.failedStarts} failed before answering anything): ${this.opts.script} did not load or failed as it started (is it served, as JavaScript, to the thread that starts it?); it is tried again until it starts`;
    for (const l of [...this.failureListeners]) l(this.failure);
  }

  /** Whether the pool runs jobs (its owner has not closed it). */
  get open(): boolean {
    return !this.closed;
  }

  /** Workers jobs are sent to (a resize down leaves the busy ones past it to finish their jobs). */
  get size(): number {
    return this.active;
  }

  /** Jobs waiting (background ones apart). */
  get queued(): number {
    return this.queue.size;
  }

  /** Jobs whose turn is still to come (background ones apart): those queued and those given to workers ahead. */
  get waiting(): number {
    let out = 0;
    for (const s of this.slots) out += s.sent.size;
    return this.queue.size + Math.max(0, out - this.backRunning - this.given);
  }

  /** Background jobs waiting. */
  get backgroundQueued(): number {
    return this.back.size;
  }

  /** How many more background jobs may be queued now. */
  backgroundRoom(): number {
    return Math.max(0, this.bound - this.back.size);
  }

  /** Jobs waiting by kind and lane (`derive/near`, …; diagnostics: what fills the queue). */
  queuedKinds(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const p of this.live.values()) if (!p.settled && p.worker < 0) out[`${p.job.kind}/${p.lane}`] = (out[`${p.job.kind}/${p.lane}`] ?? 0) + 1;
    return out;
  }

  /** Jobs sent and not yet answered (timed-out jobs still running not counted). */
  get inFlight(): number {
    let n = 0;
    for (const s of this.slots) for (const id of s.sent) if (this.live.get(id)?.settled === false) n++;
    return n;
  }

  /** How many jobs may wait at most (the back-pressure bound). */
  get capacity(): number {
    return this.bound;
  }

  /** How many more jobs may be queued now. */
  room(): number {
    return Math.max(0, this.bound - this.queue.size);
  }

  /** Whether a job is queued or sent and not yet answered. */
  isLive(id: number): boolean {
    const p = this.live.get(id);
    return p !== undefined && !p.settled;
  }

  /** A fresh job id (positive, counting up): the one source of ids for jobs sent to this pool. */
  nextJobId(): number {
    return ++this.lastJobId;
  }

  /** Queues a job; the promise is its outcome (never rejected, never thrown: a live id is answered `duplicate_id`). */
  submit<O = unknown>(job: PoolJob): Promise<JobOutcome<O>> {
    if (this.closed) return Promise.resolve({ status: 'worker_lost' });
    if (this.live.has(job.id)) {
      this.stats.duplicateIds++;
      return Promise.resolve({ status: 'duplicate_id' });
    }
    const queue = job.background === true ? this.back : this.queue;
    if (queue.size >= this.bound) {
      this.stats.queueFull++;
      return Promise.resolve({ status: 'queue_full' });
    }
    this.stats.submitted++;
    const now = performance.now();
    if (this.idleSince !== null && now - this.idleSince >= FIRST_FILL_REST_MS) this.filled = true;
    this.idleSince = null;
    return new Promise<JobOutcome<O>>((resolve) => {
      const p: Pending = { job, resolve: resolve as (o: JobOutcome) => void, queuedAt: now, sentAt: 0, worker: -1, lane: job.lane, usualUs: 0, settled: false, timer: null, hang: null };
      this.live.set(job.id, p);
      queue.push(job.id, job.lane, job.distance, p);
      this.pump();
    });
  }

  /** Moves a queued job to a new lane and distance; false when it is not queued. */
  reprioritize(id: number, lane: JobLane, distance: number): boolean {
    if (!this.queue.update(id, lane, distance) && !this.back.update(id, lane, distance)) return false;
    this.live.get(id)!.lane = lane;
    return true;
  }

  /** Cancels a job only while it waits unsent (true: it was dropped); a sent one runs on. */
  cancelQueued(id: number): boolean {
    const p = this.live.get(id);
    if (p === undefined || p.settled || p.sentAt !== 0) return false;
    return this.cancel(id);
  }

  /** Cancels a job: a queued one is dropped unsent, a sent one answered now (its reply is ignored). */
  cancel(id: number): boolean {
    const p = this.live.get(id);
    if (p === undefined || p.settled) return false;
    if (this.queue.remove(id) !== undefined || this.back.remove(id) !== undefined) {
      this.live.delete(id);
      if (this.live.size === 0) this.idleSince = performance.now();
      this.stats.cancelledQueued++;
    } else {
      this.stats.cancelledSent++;
    }
    this.settle(p, { status: 'cancelled' });
    return true;
  }

  private settle(p: Pending, o: JobOutcome): void {
    if (p.settled) return;
    p.settled = true;
    if (p.timer !== null) clearTimeout(p.timer);
    p.timer = null;
    p.resolve(o);
  }

  /** Sends queued jobs to workers with room. */
  private pump(): void {
    while (this.queue.size > 0 || this.back.size > 0) {
      const from = this.back.size > 0 && (this.queue.size === 0 || this.backgroundTurn()) ? this.back : this.queue;
      const index = this.slotFor(from.peek()!.lane === 'edit');
      if (index < 0) return;
      this.send(index, from.pop()!.value);
    }
  }

  /** The worker the next job goes to: the one with room and the least work before it (-1: none has room). `edit`: it is of that lane. */
  private slotFor(edit: boolean): number {
    const most = this.opts.aheadMs * 1000;
    let best = -1;
    let least = Infinity;
    let behind = Infinity;
    for (let i = 0; i < Math.min(edit ? this.active : this.given, this.slots.length); i++) {
      const s = this.slots[i]!;
      if (s.again !== null) continue;
      // Before an edit's job only the edits' and the one that runs are done.
      const before = edit ? s.editUs : s.aheadUs;
      // One that has answered nothing may never start, and what it was given is lost with it.
      if ((s.sent.size > 0 && (!s.answered || before >= most)) || before > least || (before === least && s.aheadUs >= behind)) continue;
      best = i;
      least = before;
      behind = s.aheadUs;
    }
    return best;
  }

  /** What a job counts for in the work ahead of its worker (µs). */
  private usualUs(job: PoolJob): number {
    return Math.max(LEAST_JOB_US, this.usual.get(`${job.kind}/${jobLevel(job)}`) ?? UNKNOWN_JOB_US);
  }

  private send(index: number, p: Pending): void {
    const slot = this.slots[index]!;
    p.worker = index;
    p.sentAt = performance.now();
    p.usualUs = this.usualUs(p.job);
    if (p.job.background === true) {
      this.backRunning++;
      this.backUs += p.usualUs;
    }
    this.stats.queueMs.add(p.sentAt - p.queuedAt);
    slot.sent.add(p.job.id);
    slot.aheadUs += p.usualUs;
    const edit = p.lane === 'edit';
    if (edit) slot.editUs += p.usualUs;
    const req: JobRequest = { v: STREAM_JOB_VERSION, id: p.job.id, kind: p.job.kind, input: p.job.input, ...(edit ? { next: true as const } : {}) };
    p.timer = setTimeout(() => {
      p.timer = null;
      if (p.settled) return;
      this.stats.timeouts++;
      this.settle(p, { status: 'timeout' });
    }, this.opts.timeoutMs);
    p.hang = setTimeout(() => {
      p.hang = null;
      if (this.slots[index] === slot && slot.sent.has(p.job.id)) this.replace(index);
    }, this.opts.hangMs);
    try {
      slot.worker.post(req, p.job.transfer);
    } catch (e) {
      this.finish(slot, p);
      this.stats.failed++;
      this.settle(p, { status: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Forgets a sent job on its worker. */
  private finish(slot: Slot, p: Pending): void {
    if (slot.sent.delete(p.job.id)) {
      const none = slot.sent.size === 0;
      slot.aheadUs = none ? 0 : slot.aheadUs - p.usualUs;
      if (p.lane === 'edit') slot.editUs = none ? 0 : slot.editUs - p.usualUs;
      if (p.job.background === true) this.backUs = --this.backRunning === 0 ? 0 : this.backUs - p.usualUs;
    }
    this.live.delete(p.job.id);
    if (this.live.size === 0) this.idleSince = performance.now();
    if (p.hang !== null) clearTimeout(p.hang);
    p.hang = null;
  }

  private reply(index: number, data: unknown): void {
    const r = data as Partial<JobReply>;
    if (typeof r !== 'object' || r === null || typeof r.id !== 'number') return;
    const slot = this.slots[index]!;
    const p = this.live.get(r.id);
    if (p === undefined || !slot.sent.has(r.id)) {
      this.stats.lateReplies++;
      return;
    }
    this.finish(slot, p);
    if (p.settled) this.stats.lateReplies++;
    else if (r.ok === true) {
      const now = performance.now();
      this.stats.done++;
      this.stats.runMs.add(now - p.sentAt);
      this.stats.workerUs.add(r.workerUs ?? 0);
      this.noteLongest(p.job, r.workerUs ?? 0);
      // The job's time on its worker as a span of the job workers' lane: from its start on the worker's wall clock
      // where the worker reports it, else ending at its answer.
      const workMs = (r.workerUs ?? 0) / 1000;
      const startMs = typeof r.workerStartUs === 'number' ? r.workerStartUs / 1000 : wallClock() - workMs;
      threadProfiler.job(jobSpan(p.job.kind), index, startMs, workMs);
      this.settle(p, { status: 'done', output: r.output, workerUs: r.workerUs ?? 0, queueMs: p.sentAt - p.queuedAt, runMs: now - p.sentAt });
    } else {
      this.stats.failed++;
      const e = r as { code?: JobErrorCode; message?: string };
      this.settle(p, { status: e.code ?? 'failed', message: e.message ?? '' });
    }
    if (index >= this.active) this.endRetired();
    this.pump();
  }

  private noteLongest(job: PoolJob, workerUs: number): void {
    const level = jobLevel(job);
    const kind = `${job.kind}/${level}`;
    const usual = this.usual.get(kind);
    this.usual.set(kind, usual === undefined ? workerUs : usual + (workerUs - usual) * USUAL_FOLLOW);
    const key = `${job.kind}/${job.lane}/${level}`;
    const was = this.stats.longest.get(key);
    this.stats.longest.set(key, { kind: job.kind, lane: job.lane, level, workerUs: Math.max(was?.workerUs ?? 0, workerUs), jobs: (was?.jobs ?? 0) + 1 });
  }

  /** Answers a lost worker's unanswered jobs `worker_lost`. */
  private lose(slot: Slot): void {
    this.stats.replaced++;
    for (const id of [...slot.sent]) {
      const p = this.live.get(id);
      if (p === undefined) continue;
      this.finish(slot, p);
      this.settle(p, { status: 'worker_lost' });
    }
  }

  /** Replaces a worker that crashed or hung; its unanswered jobs are answered `worker_lost`. */
  private replace(index: number): void {
    const slot = this.slots[index]!;
    this.end(slot);
    this.lose(slot);
    if (this.closed) return;
    if (index >= this.active) {
      // Past the size: not started again; it ends with the others past it.
      slot.sent.clear();
      this.endRetired();
      return;
    }
    this.slots[index] = this.start(index, slot.generation + 1);
    this.pump();
  }

  /** Answers every job `cancelled` and ends the workers. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    openPools.delete(this);
    for (const p of [...this.live.values()]) {
      this.queue.remove(p.job.id);
      this.back.remove(p.job.id);
      if (p.hang !== null) clearTimeout(p.hang);
      this.settle(p, { status: 'cancelled' });
    }
    this.live.clear();
    for (const s of this.slots) this.end(s);
    lastPoolClose = performance.now();
    for (const l of this.closeListeners.splice(0)) l();
  }
}
