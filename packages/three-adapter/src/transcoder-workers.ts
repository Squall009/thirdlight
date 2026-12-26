/**
 * The workers three's KTX2Loader transcodes on, in place of its own pool: the four calls the loader makes on its
 * `workerPool` ({@link TranscoderWorkers.setWorkerCreator}, {@link TranscoderWorkers.setWorkerLimit},
 * {@link TranscoderWorkers.postMessage}, {@link TranscoderWorkers.dispose}).
 *
 * - **How many** is asked before each texture and can come down: three's pool goes on giving work to every worker it
 *   ever started. One past the count is ended once it has done its texture; what waits is done by the others.
 * - **None that rests**: a worker holds its transcoder's memory (16 MiB to start with, as much as its largest texture
 *   took from then on), so those with nothing to do for {@link TRANSCODER_REST_MS} are ended. The next texture starts
 *   one again.
 * - **One that fails** is not used again: a transcoder that ran out of memory fails every texture after it too. One
 *   that dies fails the texture it was at, where three's pool never answers and what waits for it waits for ever.
 */

/** A transcoder worker with nothing to do for this long (ms) is ended. */
export const TRANSCODER_REST_MS = 10_000;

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
  private readonly busy = new Map<TranscoderWorker, Job>();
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
    const most = this.most();
    while (this.waiting.length > 0 && this.busy.size < most) {
      const worker = this.idle.pop() ?? this.open();
      const job = this.waiting.shift()!;
      this.busy.set(worker, job);
      worker.postMessage(job.message, job.transfer);
    }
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

  /** `worker` is through with its job (returned): it takes another, rests, or is ended (not to be kept, or one too many). */
  private done(worker: TranscoderWorker, keep: boolean): Job | undefined {
    const job = this.busy.get(worker);
    this.busy.delete(worker);
    const at = this.idle.indexOf(worker);
    if (at >= 0) this.idle.splice(at, 1);
    if (keep && this.size < this.most()) this.idle.push(worker);
    else worker.terminate();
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
