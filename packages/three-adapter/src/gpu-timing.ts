/**
 * The GPU's time per frame from timestamp queries (WebGPU's
 * `timestamp-query` feature, WebGL 2's `EXT_disjoint_timer_query_webgl2`),
 * where the renderer was made with `trackTimestamp` and the device has them.
 * Without them nothing is measured: `take()` answers null, never an estimate.
 *
 * three records a query per render pass; a resolve takes a while, so one
 * covers the frames drawn since the last one began, but what it answers is the
 * *last* covered frame's passes alone. That frame stands for the others:
 * sharing its time out over them would make a GPU that falls behind (its
 * resolves then cover more frames) read as a fast one, and dynamic resolution
 * would never step down when it has to.
 */
import { readbackOwner } from './frame-parts';

/** What three notes of the passes it times: where each one's queries are, and how long those of the last resolve took. */
interface QueryNotes {
  queryOffsets?: Map<string, number>;
  timestamps?: Map<string, number>;
}

interface TimestampRenderer {
  readonly backend?: { readonly trackTimestamp?: boolean; readonly disjoint?: unknown; readonly timestampQueryPool?: Readonly<Record<string, QueryNotes | null | undefined>> };
  resolveTimestampsAsync?(type?: string): Promise<number | undefined>;
}

export interface GpuTiming {
  /** A frame was drawn with `renderer`: its queries are resolved with the next resolve. */
  afterFrame(renderer: unknown): void;
  /** The GPU time and frames resolved since the last take; null while the renderer measures nothing. */
  take(): { ms: number; frames: number; worst: number } | null;
  /** GPU ms per frame resolved since the last call (a second reader beside `take`: dynamic resolution); null: none resolved. */
  recent(): number | null;
  /** Whether the last drawn frame's renderer measures GPU time. */
  measuring(): boolean;
  /** GPU ms per frame of the compute passes in the last resolve (three times them in a pool of their own; null: none measured). */
  computeMs(): number | null;
  /** GPU ms per frame of the render and the compute passes in the last resolve, taking nothing (null: none resolved; a profile's pass shares). */
  lastPasses(): { renderMs: number; computeMs: number | null } | null;
}

/** Whether this renderer records GPU timestamps (made with trackTimestamp, and the device has the queries). */
export function measuresGpuTime(renderer: unknown): boolean {
  const b = (renderer as TimestampRenderer | null)?.backend;
  // WebGL 2 without the disjoint timer extension leaves `disjoint` null.
  return b?.trackTimestamp === true && (b.disjoint === undefined || b.disjoint !== null);
}

/** The time of the passes in `r`'s pool of `type`. three clears what it notes of them with every resolve: it gets new Maps to go on with (see `emptied`). */
function resolve(r: TimestampRenderer, type: string): Promise<number | undefined> {
  const notes = r.backend?.timestampQueryPool?.[type];
  if (notes?.timestamps !== undefined) notes.timestamps = new Map(notes.timestamps);
  const total = readbackOwner('timestamps', () => r.resolveTimestampsAsync!(type));
  // (It has read them by now, unless the last ones are still on their way.)
  if (notes?.queryOffsets?.size === 0) notes.queryOffsets = new Map();
  return total;
}

export function createGpuTiming(): GpuTiming {
  let measuring = false;
  let resolving = false;
  let unresolved = 0;
  let ms = 0;
  let frames = 0;
  let worst = 0;
  let recentMs = 0;
  let recentFrames = 0;
  let compute: number | null = null;
  let lastRender: number | null = null;
  return {
    afterFrame(renderer) {
      measuring = measuresGpuTime(renderer);
      if (!measuring) return;
      unresolved += 1;
      const r = renderer as TimestampRenderer;
      if (resolving || typeof r.resolveTimestampsAsync !== 'function') return;
      resolving = true;
      const covered = unresolved;
      unresolved = 0;
      resolve(r, 'render')
        .then((total) => {
          const t = Number(total ?? 0);
          if (Number.isFinite(t) && t >= 0) {
            ms += t * covered;
            frames += covered;
            recentMs += t * covered;
            recentFrames += covered;
            worst = Math.max(worst, t);
            lastRender = t;
          }
          // The compute passes of the same frames (none recorded: three answers nothing).
          return resolve(r, 'compute');
        })
        .then(
          (total) => {
            resolving = false;
            const t = Number(total ?? 0);
            if (Number.isFinite(t) && t > 0) compute = t;
          },
          () => {
            resolving = false;
          },
        );
    },
    recent() {
      if (recentFrames === 0) return null;
      const v = recentMs / recentFrames;
      recentMs = 0;
      recentFrames = 0;
      return v;
    },
    measuring: () => measuring,
    computeMs: () => (measuring ? compute : null),
    lastPasses: () => (measuring && lastRender !== null ? { renderMs: lastRender, computeMs: compute } : null),
    take() {
      if (!measuring) return null;
      const out = { ms, frames, worst };
      ms = 0;
      frames = 0;
      worst = 0;
      return out;
    },
  };
}
