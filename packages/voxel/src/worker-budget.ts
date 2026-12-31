/**
 * How many voxel workers a page runs, and how its open worlds share them.
 *
 * - **The page's count** ({@link voxelWorkerCount}): the machine's threads less three (the page, the simulation, and
 *   the browser's GPU process and texture transcoder), at least one, at most a cap ({@link VOXEL_WORKERS_CAP} unless a
 *   project's `voxel_workers` setting lowers it). A browser that does not say its thread count gets
 *   {@link VOXEL_WORKERS_UNKNOWN}. A setting never raises it: the count stays at most the threads less three, so
 *   always under the threads less one the page and its simulation need.
 * - **One total, leased** ({@link VoxelWorkerBudget}): every world's pool takes its workers from the page's budget, and
 *   the open pools' sizes add up to the count. A world that opens takes an even share and the pools already open
 *   shrink to make room (the earlier ones keep the odd worker); a world that closes gives its share back to the
 *   others. A pool made smaller lets each worker past its new size finish the job it runs, then ends it. Past as many
 *   open worlds as workers, each pool keeps one (a pool cannot run on none).
 *
 * - **Yielded** ({@link VoxelWorkerBudget.setYielded}): while another realm on the machine does the work the player sees
 *   (the editor's Scene view behind a running Play's Game view), the total is one and the open pools shrink through
 *   the same share; turned off, the count comes back. Only the editor yields (it is the one page that holds a second
 *   realm, Play's frame, beside its own pools); a runtime, a game host and a simulation worker never do.
 *
 * - **Arriving** ({@link VoxelWorkerBudget.setArriving}): until a page shows its first picture two more threads are
 *   kept ({@link VOXEL_WORKERS_ARRIVING_THREADS}): the page decodes its start models and builds their programs then, and
 *   workers on every thread only make that wait; the full count comes with the first picture, for the world round it.
 *
 * - **At play** ({@link VoxelWorkerBudget.setPlaying}): while somebody looks at a picture, a world whose first chunks are
 *   done has no more workers busy at once than there are cores to spare ({@link voxelWorkersAtPlay}). The count above is of
 *   threads, and two of those share a core on most machines: with all of them at work for the half second in which new
 *   ground comes, the page, the simulation and the graphics process each shared theirs with a worker, and every picture of
 *   it came late. The workers past it stay, with nothing to do, and all work again behind a loading screen.
 *
 * The budget is per thread (a realm): the pools of one page (or one simulation worker) share it as a hard total; a
 * second page has its own. Exports and a standalone Play are one realm; the editor and its Play are two, which is why
 * the editor yields while Play is the view in front.
 */
import { WorkerPool, type WorkerPoolOptions } from './worker-pool';

/** The most voxel workers a page runs by default (a project may lower it). */
export const VOXEL_WORKERS_CAP = 12;
/** Threads left to the page, the simulation, and the browser's GPU process and texture transcoder. */
export const VOXEL_WORKERS_KEPT_THREADS = 3;
/** Threads left besides those until the page shows its first picture. */
export const VOXEL_WORKERS_ARRIVING_THREADS = 2;
/** Cores left at play to the page, the simulation and the browser's GPU process, both threads of each. */
export const VOXEL_WORKERS_KEPT_CORES = 3;
/** Workers when the browser does not say how many threads the machine has. */
export const VOXEL_WORKERS_UNKNOWN = 2;

/**
 * The page's voxel workers on a machine of `cores` threads (undefined or not a positive number: not known): `cores`
 * less {@link VOXEL_WORKERS_KEPT_THREADS}, at least 1, at most `cap` (and the cap at most {@link VOXEL_WORKERS_CAP}
 * is the caller's: a project setting passes the smaller of the two).
 */
export function voxelWorkerCount(cores: number | undefined, cap: number = VOXEL_WORKERS_CAP): number {
  const most = Math.max(1, Math.floor(cap));
  if (cores === undefined || !Number.isFinite(cores) || cores < 1) return Math.min(most, VOXEL_WORKERS_UNKNOWN);
  return Math.max(1, Math.min(most, Math.floor(cores) - VOXEL_WORKERS_KEPT_THREADS));
}

/** The most of them busy at once at play on a machine of `threads` threads: a core each, of those not kept (at least two). */
export function voxelWorkersAtPlay(threads: number | undefined): number {
  if (threads === undefined || !Number.isFinite(threads)) return VOXEL_WORKERS_UNKNOWN;
  return Math.max(2, Math.floor(threads / 2) - VOXEL_WORKERS_KEPT_CORES);
}

/** The threads this page's browser says the machine has (undefined: it does not say). */
export function pageThreads(): number | undefined {
  return (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency;
}

/** `total` split over `n` pools: even shares, the first ones one more while the rest lasts, each at least 1. */
export function workerShares(total: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.max(1, Math.floor(total / n) + (i < total % n ? 1 : 0)));
  return out;
}

/** The page's voxel workers, leased to the pools of its open worlds (see the module's comment). */
export class VoxelWorkerBudget {
  private readonly pools: WorkerPool[] = [];
  /** The project's lower cap (null: none). */
  private limit: number | null = null;
  /** Another realm's work is in front: the total is one meanwhile. */
  private yielded = false;
  /** The page has not shown its first picture yet. */
  private arriving = false;
  /** Somebody looks at a picture, and the most workers busy at once then (undefined: as the threads say). */
  private playing = false;
  private atPlay: number | undefined;

  /** `threads`: the machine's (default: what the browser says; tests pass their own). */
  constructor(private readonly threads: () => number | undefined = pageThreads) {}

  /** The page's count now: every open pool's size added up (while no more worlds are open than it). */
  get total(): number {
    if (this.yielded) return 1;
    const n = voxelWorkerCount(this.threads(), Math.min(VOXEL_WORKERS_CAP, this.limit ?? VOXEL_WORKERS_CAP));
    if (!this.arriving) return n;
    return Math.min(n, Math.max(1, voxelWorkerCount(this.threads()) - VOXEL_WORKERS_ARRIVING_THREADS));
  }

  /** A project's `voxel_workers` (null: none): it lowers the count, never raises it; the open pools follow. */
  setLimit(limit: number | null): void {
    this.limit = limit;
    this.share();
  }

  /**
   * While `on`, the total is one (the open pools shrink to a worker each, a busy one finishing its job first); off,
   * the count (and any project limit set meanwhile) comes back.
   */
  setYielded(on: boolean): void {
    if (this.yielded === on) return;
    this.yielded = on;
    this.share();
  }

  /** While `on` (the page's first picture is still to come) the total keeps more threads for the page; off, the count comes back. */
  setArriving(on: boolean): void {
    if (this.arriving === on) return;
    this.arriving = on;
    this.share();
  }

  /** While `on` somebody looks at a picture, and only so many workers are busy at once (`most`, absent: {@link voxelWorkersAtPlay}); off (a level loads behind its screen), all. */
  setPlaying(on: boolean, most?: number): void {
    if (this.playing === on && this.atPlay === most) return;
    this.playing = on;
    this.atPlay = most;
    this.share();
  }

  /** Opens a pool at its share of the total, the pools open shrinking to make room; it gives its share back when closed. */
  open(o: Omit<WorkerPoolOptions, 'size'>): WorkerPool {
    const shares = workerShares(this.total, this.pools.length + 1);
    // The pools open first make room: the new one then starts at its own share, nothing over the total meanwhile.
    this.pools.forEach((p, i) => p.resize(shares[i]!));
    const pool = new WorkerPool({ ...o, size: shares[this.pools.length]! });
    this.pools.push(pool);
    this.share();
    pool.onClose(() => {
      const at = this.pools.indexOf(pool);
      if (at < 0) return;
      this.pools.splice(at, 1);
      this.share();
    });
    return pool;
  }

  /** The open pools' sizes, in the order they opened. */
  sizes(): number[] {
    return this.pools.map((p) => p.size);
  }

  private share(): void {
    const shares = workerShares(this.total, this.pools.length);
    const atPlay = this.playing ? workerShares(this.atPlay ?? voxelWorkersAtPlay(this.threads()), this.pools.length) : null;
    this.pools.forEach((p, i) => {
      p.resize(shares[i]!);
      p.busyAtMost(atPlay?.[i] ?? null);
    });
  }
}

/** This thread's voxel worker budget: every world's pool on the page leases from it. */
export const pageVoxelWorkers = new VoxelWorkerBudget();
