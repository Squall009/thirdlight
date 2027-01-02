/**
 * The workers three's KTX2Loader transcodes on, in place of its own pool: the four calls the loader makes on its
 * `workerPool` ({@link TranscoderWorkers.setWorkerCreator}, {@link TranscoderWorkers.setWorkerLimit},
 * {@link TranscoderWorkers.postMessage}, {@link TranscoderWorkers.dispose}).
 *
 * - **How many** is asked before each texture and can come down: three's pool goes on giving work to every worker it
 *   ever started. One past the count is ended once it has done its texture; what waits is done by the others.
 * - **A few at a time** go to each ({@link TEXTURES_AHEAD}). The page hears that one is done between two of its frames
 *   at the earliest, or once a long task of its start is over: handed the next one only then, a worker did one texture a
 *   frame and rested for most of it, and what a scene brought into a running game was seconds late for its textures.
 * - **None that rests**: a worker holds its transcoder's memory (16 MiB to start with, as much as its largest texture
 *   took from then on), so those with nothing to do for {@link TRANSCODER_REST_MS} are ended. The next texture starts
 *   one again.
 * - **One that fails** is not used again: a transcoder that ran out of memory fails every texture after it too. One
 *   that dies fails the texture it was at, where three's pool never answers and what waits for it waits for ever. What
 *   was handed to it ahead goes to another (a copy was).
 */

/** A transcoder worker with nothing to do for this long (ms) is ended. */
export const TRANSCODER_REST_MS = 30_000;
/** Textures a worker has at a time, the one it is at among them. */
export const TEXTURES_AHEAD = 4;
/** A larger one (bytes) is handed to a worker that has none: ahead it would be copied, and the page has the copying to do. */
export const AHEAD_BYTES_MAX = 1024 * 1024;

/** What the pool does with a worker (a `Worker` is one). */
export interface TranscoderWorker {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: 'message' | 'error', listener: (e: MessageEvent & ErrorEvent) => void): void;
  terminate(): void;
}

interface Job {
  readonly message: unknown;
  readonly transfer: Transferable[];
  readonly resolve: (answer: MessageEvent) => void;
  readonly reject: (reason: Error) => void;
}

export class TranscoderWorkers {
  private create: (() => TranscoderWorker) | null = null;
  private limit: () => number;
  private readonly waiting: Job[] = [];
  /** The workers with something to do, and what each has, in the order it answers. */
  private readonly busy = new Map<TranscoderWorker, Job[]>();
  private readonly idle: TranscoderWorker[] = [];
  private resting: ReturnType<typeof setTimeout> | null = null;

  /** `limit`: how many may work now (at least one does). */
  constructor(limit: () => number) {
    this.limit = limit;
  }

  /** Workers started and not ended yet. */
  get size(): number {
    return this.busy.size + this.idle.length;
  }

  setWorkerCreator(create: () => TranscoderWorker): void {
    this.create = create;
  }

  setWorkerLimit(limit: number): void {
    this.limit = () => limit;
    this.trim();
    this.start();
  }

  postMessage(message: unknown, transfer: Transferable[]): Promise<MessageEvent> {
    return new Promise((resolve, reject) => {
      this.waiting.push({ message, transfer, resolve, reject });
      this.start();
    });
  }

  /** Ends the idle workers past the count now. */
  trim(): void {
    while (this.idle.length > 0 && this.size > this.most()) this.idle.pop()!.terminate();
  }

  dispose(): void {
    for (const w of [...this.busy.keys(), ...this.idle]) w.terminate();
    this.busy.clear();
    this.idle.length = 0;
    this.waiting.length = 0;
    this.rested(false);
  }

  private most(): number {
    return Math.max(1, this.limit());
  }

  private start(): void {
    if (this.waiting.length === 0) return;
    this.rested(false);
    for (;;) {
      const job = this.waiting[0];
      if (job === undefined) return;
      const worker = this.busy.size < this.most() ? (this.idle.pop() ?? this.open()) : this.aheadFor(job);
      if (worker === null) return;
      this.waiting.shift();
      const has = this.busy.get(worker);
      if (has === undefined) this.busy.set(worker, [job]);
      else has.push(job);
      worker.postMessage(job.message, has === undefined ? job.transfer : []);
    }
  }

  /** The worker that takes `job` behind what it has (null: none may). */
  private aheadFor(job: Job): TranscoderWorker | null {
    if (this.size > this.most() || job.transfer.reduce<number>((n, t) => n + ((t as ArrayBuffer).byteLength ?? 0), 0) > AHEAD_BYTES_MAX) return null;
    let least: TranscoderWorker | null = null;
    let has = TEXTURES_AHEAD;
    for (const [worker, jobs] of this.busy) if (jobs.length < has) [least, has] = [worker, jobs.length];
    return least;
  }

  private open(): TranscoderWorker {
    const worker = this.create!();
    worker.addEventListener('message', (e) => {
      const failed = (e.data as { type?: unknown } | null)?.type === 'error';
      this.done(worker, !failed)?.resolve(e);
    });
    worker.addEventListener('error', (e) => {
      this.done(worker, false)?.reject(new Error(`the texture transcoder stopped: ${e.message || 'its worker did not start'}`));
    });
    return worker;
  }

  /** `worker` is through with its first job (returned): it goes on with the next, takes another, rests, or is ended (not to be kept, or one too many). */
  private done(worker: TranscoderWorker, keep: boolean): Job | undefined {
    const jobs = this.busy.get(worker) ?? [];
    const job = jobs.shift();
    const stays = keep && this.size <= this.most();
    if (!stays || jobs.length === 0) {
      this.busy.delete(worker);
      const at = this.idle.indexOf(worker);
      if (at >= 0) this.idle.splice(at, 1);
      if (stays) this.idle.push(worker);
      else {
        worker.terminate();
        this.waiting.unshift(...jobs);
      }
    }
    this.start();
    if (this.busy.size === 0 && this.idle.length > 0) this.rested(true);
    return job;
  }

  /** The idle workers' rest begins (`on`), or is over. */
  private rested(on: boolean): void {
    if (this.resting !== null) clearTimeout(this.resting);
    this.resting = on ? setTimeout(() => ((this.resting = null), this.idle.splice(0).forEach((w) => w.terminate())), TRANSCODER_REST_MS) : null;
  }
}
