/**
 * Workers of their own for clipped decals (`decal-clip-worker.ts` answers
 * on them, in the view's worker script): a small pool started at the first
 * clip, each worker holding at most `DECAL_CLIP_IN_FLIGHT` jobs, the least
 * busy one taking the next. Without a worker script, or once a worker fails
 * to load or run, the clips are made on the page (`sideWorker` says 'page';
 * the jobs a failed pool held are its sender's to make again).
 */
import type { ClippedDecalWorkers } from './clipped-decals';
import type { MeshWorkerFactory, MeshWorkerPort } from './worker-port';

/** At most this many clip workers (the simulation, the voxel workers, the page and the GPU process want cores too). */
export const DECAL_CLIP_WORKERS_MAX = 2;
/** Jobs a clip worker holds at once (one being clipped, one waiting: the next starts without a round trip). */
const DECAL_CLIP_IN_FLIGHT = 2;

export class DecalClipWorkers implements ClippedDecalWorkers {
  private workers: { port: MeshWorkerPort; busy: number }[] | null = null;
  private failedOnce = false;
  private side: { reply(worker: number, message: unknown): void; failed(): void } | null = null;

  /** `worker`: starts one worker of the view's worker script (absent, or null from it: clips are made on the page). */
  constructor(private readonly worker: MeshWorkerFactory | undefined, private readonly count = DECAL_CLIP_WORKERS_MAX) {}

  onSideJobs(reply: (worker: number, message: unknown) => void, failed: () => void): void {
    this.side = { reply, failed };
  }

  sideWorker(): number | 'page' | null {
    if (this.worker === undefined || this.failedOnce) return 'page';
    this.start();
    const list = this.workers!;
    if (list.length === 0) return 'page';
    let w = -1;
    for (let i = 0; i < list.length; i++) if (list[i]!.busy < DECAL_CLIP_IN_FLIGHT && (w < 0 || list[i]!.busy < list[w]!.busy)) w = i;
    return w < 0 ? null : w;
  }

  postSide(worker: number, message: unknown, transfer?: readonly ArrayBuffer[]): void {
    const w = this.workers?.[worker];
    if (w === undefined) return;
    w.busy += 1;
    w.port.post(message, transfer);
  }

  dispose(): void {
    for (const w of this.workers ?? []) w.port.terminate();
    this.workers = [];
  }

  private start(): void {
    if (this.workers !== null || this.worker === undefined) return;
    const list: { port: MeshWorkerPort; busy: number }[] = [];
    for (let i = 0; i < Math.max(1, this.count); i++) {
      const port = this.worker();
      if (port === null) break;
      const entry = { port, busy: 0 };
      const index = list.length;
      port.listen((raw) => {
        // The view's worker script answers other jobs too: only clips are this pool's.
        if ((raw as { t?: unknown } | null)?.t !== 'decalClipped') return;
        entry.busy = Math.max(0, entry.busy - 1);
        this.side?.reply(index, raw);
      });
      port.onError(() => this.fail());
      list.push(entry);
    }
    this.workers = list;
  }

  private fail(): void {
    if (this.failedOnce) return;
    this.failedOnce = true;
    this.dispose();
    this.side?.failed();
  }
}
