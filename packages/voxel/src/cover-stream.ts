/**
 * Ground cover as a voxel world streams: which chunk columns grow cover now,
 * and when each one's cover is made again.
 *
 * Cover is derived and never stored. It is not a derive part of a chunk: the
 * rule scatter core that places it sits above this package, so a column's
 * cover is a job of its own (`voxel-cover`, served by a worker entry beside
 * the stream jobs) asked once the column's chunks are drawn. It sits on the
 * shared foundations it needs and adds none: the surface fields job's input
 * ({@link surfaceFieldsInputOf}: the column and the eight round it), the
 * world's worker pool, and the chunk draw batches, which carry each answer to
 * where the world is drawn ({@link ChunkCoverWire}).
 *
 * **When a column is asked.** What lies and grows on the ground near a view
 * belongs to the first picture of that ground: a column within
 * {@link COVER_NEAR_M} of a view that has had no cover yet is asked in line
 * with the chunks' own jobs, by its distance, once it is whole. Every other
 * column waits in the pool's background queue, asked only while no load or
 * derive waits for a worker: no mesh waits for cover that nobody sees yet or
 * that only follows a change. No column is asked while a chunk its answer
 * reads is still to come: it would be made again for each of them.
 *
 * **The unit is a chunk column.** The job answers the points whose surface
 * lies in the rows of the column's chunks drawn at level 0, so cover exists
 * exactly where full-detail ground is drawn: it comes after the chunk's draw,
 * and goes in the batch that removes the column's last drawn chunk.
 *
 * **What makes a column's cover again** (the feeds):
 * - a drawn chunk of it or of a column beside it changed in shape, material,
 *   wetness or liquid ({@link COVER_FED_BY}; a gas-only change feeds nothing:
 *   no rule reads gas). A rule reads up to a chunk past its column (a
 *   species' spacing and the distance fields' search), so the eight columns
 *   round a change are made again too: once the changes rest
 *   ({@link COVER_REST_MS}), one after another. What is dug or broken changes
 *   many times in a row, and a column's job reads all the ground of nine: the
 *   ground that changed follows at once, beside it plants only shift a little;
 * - a chunk of it or beside it arrived that holds something (a column made at
 *   the load ring's rim read the missing chunk as air);
 * - a chunk of it was drawn or is no longer drawn at level 0 (its own
 *   column alone: no cell changed, so the detail ring moving over a world
 *   makes each column once as it enters);
 * - a structure's stamp over it or beside it landed or left (what `built`
 *   answers: the ground under a house is no surface);
 * - the table of what grows changed (a dressing, a material's dressing):
 *   every column, no chunk derived;
 * - a prop's keep-clear box came, went or moved: the columns within a
 *   species' largest spacing of where it was and is.
 *
 * **A column's job is handed only the keep-clear boxes within that same
 * reach** of its footprint, binned by column once when the list changes: a
 * scene of thousands of props costs a candidate the few boxes near it, and a
 * box that reaches no column is in no job. A box further off cannot change
 * the column's answer, which is what lets a moved box make only the columns
 * near it again.
 *
 * An answer equal to the one last sent is not sent again, so a change that
 * reaches a column without changing its plants costs the job and nothing
 * where the world is drawn.
 *
 * Pure: no I/O, no three.js.
 */
import { crc32 } from '@thirdlight/shared';

import { chunkKey, VOXEL_SIZE_M, type ChunkGrid } from './coords';
import type { ChunkPayload } from './chunk-wire';
import type { DirtyTracker } from './dirty-tracker';
import type { PaletteStore } from './palette-store';
import type { StreamColumns } from './stream-columns';
import { OverlayMerge } from './stream-overlay';
import type { VoxelOverlay } from './voxel-overlay';
import { DRESSING_CLEAR_FLOATS } from './dressing-rules';
import type { GridFrame } from './grid-place';
import { DERIVED_PART } from './record';
import { SURFACE_DISTANCE_CAP_M, SURFACE_FIELDS_FED_BY } from './surface-fields';
import { surfaceFieldsInputOf } from './surface-fields-job';
import { BACKGROUND_WORKER_SHARE, type JobOutcome, type WorkerPool } from './worker-pool';

/** The cover job's kind in a worker pool (a worker entry that makes cover serves it beside the stream jobs). */
export const VOXEL_COVER_JOB = 'voxel-cover';

/** The derived parts whose change makes cover again: what the surface fields read, less gas (no rule condition reads it). */
export const COVER_FED_BY = SURFACE_FIELDS_FED_BY & ~DERIVED_PART.gas;

/** Bytes a cover point takes in a set (four floats: the point-set path's own form). */
export const COVER_POINT_BYTES = 16;

/** ms before a column that could not be asked (the pool's queue full, or work of the near field waiting) is asked again. */
export const COVER_RETRY_MS = 100;

/**
 * ms the changes beside a column rest before its cover is made again for them, and the longest it waits for changes
 * that do not rest.
 */
export const COVER_REST_MS = 1000;
export const COVER_LONGEST_REST_MS = 5000;

/**
 * How near a view (metres) a column's first cover goes in line with the chunks' jobs: about as far as cover is drawn,
 * so that ground is not seen bare first.
 */
export const COVER_NEAR_M = 64;

/**
 * The boxes rule plants keep clear of, each named by what keeps it clear (a prop's object id, unique in the list):
 * {@link DRESSING_CLEAR_FLOATS} floats a box in `boxes` (`propClearances`), in the order of `ids`.
 */
export interface CoverClearBoxes {
  readonly ids: readonly string[];
  readonly boxes: Float32Array;
}

/**
 * The columns (chunk columns of `side` metres) a keep-clear box at float `o` of `b` reaches: those within a species'
 * largest spacing ({@link SURFACE_DISTANCE_CAP_M}) of it, the first and last column on each axis.
 */
export function clearBoxColumns(b: Float32Array, o: number, side: number): { readonly x0: number; readonly x1: number; readonly z0: number; readonly z1: number } {
  return {
    x0: Math.floor((b[o]! - SURFACE_DISTANCE_CAP_M) / side),
    x1: Math.floor((b[o + 3]! + SURFACE_DISTANCE_CAP_M) / side),
    z0: Math.floor((b[o + 2]! - SURFACE_DISTANCE_CAP_M) / side),
    z1: Math.floor((b[o + 5]! + SURFACE_DISTANCE_CAP_M) / side),
  };
}

/** The boxes of a list binned by the columns each reaches ({@link clearBoxColumns}): a column's own list, by its key. */
export function binClearBoxes(boxes: Float32Array, side: number, keyOf: (cx: number, cz: number) => string): Map<string, Float32Array> {
  const offsets = new Map<string, number[]>();
  for (let o = 0; o + DRESSING_CLEAR_FLOATS <= boxes.length; o += DRESSING_CLEAR_FLOATS) {
    const r = clearBoxColumns(boxes, o, side);
    for (let cx = r.x0; cx <= r.x1; cx++)
      for (let cz = r.z0; cz <= r.z1; cz++) {
        const k = keyOf(cx, cz);
        let list = offsets.get(k);
        if (list === undefined) offsets.set(k, (list = []));
        list.push(o);
      }
  }
  const out = new Map<string, Float32Array>();
  for (const [k, list] of offsets) {
    const bin = new Float32Array(list.length * DRESSING_CLEAR_FLOATS);
    list.forEach((o, i) => bin.set(boxes.subarray(o, o + DRESSING_CLEAR_FLOATS), i * DRESSING_CLEAR_FLOATS));
    out.set(k, bin);
  }
  return out;
}

/**
 * A keep-clear list (world metres) in a structure grid's frame: each box turned into the grid and grown to the box
 * round its four turned corners, so a prop standing on a structure's floor keeps that floor's cover clear as it
 * keeps the ground's. The ids are kept: a moved prop is told apart as in the world's own list.
 */
export function clearBoxesInFrame(list: CoverClearBoxes, frame: Pick<GridFrame, 'toGrid'>): CoverClearBoxes {
  const out = new Float32Array(list.ids.length * DRESSING_CLEAR_FLOATS);
  for (let i = 0; i < list.ids.length; i++) {
    const o = i * DRESSING_CLEAR_FLOATS;
    const b = list.boxes;
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    let y = 0;
    for (let k = 0; k < 4; k++) {
      const g = frame.toGrid(k & 1 ? b[o + 3]! : b[o]!, b[o + 1]!, k & 2 ? b[o + 5]! : b[o + 2]!);
      x0 = Math.min(x0, g[0]);
      x1 = Math.max(x1, g[0]);
      z0 = Math.min(z0, g[2]);
      z1 = Math.max(z1, g[2]);
      y = g[1];
    }
    out.set([x0, y, z0, x1, y + (b[o + 4]! - b[o + 1]!), z1], o);
  }
  return { ids: [...list.ids], boxes: out };
}

/** One species' points over a chunk column as the cover job answers them: opaque here but for the buffer handed over. */
export interface ChunkCoverSetWire {
  readonly points: { readonly count: number; readonly data: Float32Array };
}

/** A chunk column's ground cover in a draw batch: every species that grows on it (absent: it grows nothing any more). */
export interface ChunkCoverWire {
  readonly cx: number;
  readonly cz: number;
  readonly sets?: readonly ChunkCoverSetWire[];
}

/** What the cover stream reads of a streamer. */
export interface ChunkCoverFeed {
  readonly grid: ChunkGrid;
  readonly gridId: number;
  readonly tracker: Pick<DirtyTracker, 'beginJob' | 'expireJob'>;
  on(listener: (e: { readonly type: string; readonly cx?: number; readonly cy?: number; readonly cz?: number }) => void): void;
  isResident(cx: number, cy: number, cz: number): boolean;
  /** Where a column stands among the chunks' jobs, and whether all of it is there (absent: none is taken for near a view). */
  readonly columns?: Pick<StreamColumns, 'place' | 'coming'>;
  /** The base chunks and the game's changes over them: a job reads a chunk as the game sees it. */
  readonly store: PaletteStore;
  readonly overlay: VoxelOverlay;
}

export interface ChunkCoverStreamOptions {
  readonly stream: ChunkCoverFeed;
  readonly pool: Pick<WorkerPool, 'submit' | 'cancelQueued' | 'size' | 'waiting'>;
  /** A column's cover leaves for where the world is drawn (the draw batcher's `cover`). */
  send(w: ChunkCoverWire): void;
  /** 1 a cell (a chunk's local index) where something not in the voxels stands (a structure's stamp); absent or null: nothing. */
  built?(cx: number, cy: number, cz: number): Uint8Array | null;
  /** Every column's cover is made and sent again after work ({@link ChunkCoverStream.settled} turned true). */
  idle?(): void;
  /** The clock changes rest by (ms; absent: the page's or the worker's). */
  now?(): number;
}

/** What the cover stream holds and did (diagnostics, benches, tests). */
export interface ChunkCoverStats {
  /** Columns with a chunk drawn at level 0, those whose cover is to be made (again), jobs out. */
  readonly columns: number;
  readonly waiting: number;
  readonly live: number;
  /** Jobs answered, answers sent on (changed), answers equal to what was sent, jobs dropped (the column changed or left meanwhile). */
  readonly jobs: number;
  readonly sent: number;
  readonly same: number;
  readonly dropped: number;
  /** Columns holding cover where the world is drawn, and their points. */
  readonly covered: number;
  readonly points: number;
  /** Worker ms of the answered jobs: their sum and the last one's. */
  readonly workerMs: number;
  readonly lastMs: number;
}

interface Column {
  readonly cx: number;
  readonly cz: number;
  /** Its chunk rows drawn at level 0. */
  readonly drawn: Set<number>;
  /** Its cover is to be made (again), and the order it was asked in. */
  dirty: boolean;
  order: number;
  /** Only changes beside it are to be followed: from when on (NaN: it is to be made as soon as may be), and since when. */
  due: number;
  since: number;
  /** Its cover was made and sent from all it reads: from then on it only follows changes. */
  made: boolean;
  /** What it reads was not all there when last looked at: left alone until the next look round. */
  held: boolean;
  /** Its place among the chunks' jobs at the last look round (NaN: not asked for since). */
  place: number;
  /** The live job (0: none), whether all of it was there when it was asked, and whether its answer is already out of date. */
  job: number;
  whole: boolean;
  stale: boolean;
  /** What was sent last: its digest (null: nothing grows, or nothing sent) and its points. */
  hash: number | null;
  points: number;
}

/** Whether two keep-clear boxes are the same six floats. */
function sameBox(a: Float32Array, ao: number, b: Float32Array, bo: number): boolean {
  for (let k = 0; k < DRESSING_CLEAR_FLOATS; k++) if (a[ao + k] !== b[bo + k]) return false;
  return true;
}

/** A column's key in the stream's maps (and in its keep-clear bins). */
const columnKey = (cx: number, cz: number): string => `${cx},${cz}`;

/** A digest of a column's answer: every set's fields and its points' bytes. */
function digestOf(sets: readonly ChunkCoverSetWire[]): number {
  let h = 0;
  for (const s of sets) {
    const text = JSON.stringify(s, (k, v: unknown) => (k === 'data' ? undefined : v));
    const head = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) head[i] = text.charCodeAt(i) & 0xff;
    h = (Math.imul(h, 31) + crc32(head)) | 0;
    h = (Math.imul(h, 31) + crc32(new Uint8Array(s.points.data.buffer, s.points.data.byteOffset, s.points.data.byteLength))) | 0;
  }
  return h;
}

/** The cover of a streamed voxel grid's chunk columns, made in its pool and sent with its draws (see the module's header). */
export class ChunkCoverStream {
  private readonly columns = new Map<string, Column>();
  /** Per column: the chunk rows resident (what a job reads up to). */
  private readonly rows = new Map<string, Set<number>>();
  private table: unknown = null;
  /** The keep-clear list as last given (null: none), and its boxes binned by the columns each reaches. */
  private clear: CoverClearBoxes | null = null;
  private clearBins = new Map<string, Float32Array>();
  private seq = 0;
  /** Jobs out, and those of them in line with the chunks' own. */
  private live = 0;
  private readonly inLine = new Set<number>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private queued = false;
  /** A job was asked since the stream last told it was idle. */
  private busy = false;
  private closed = false;
  private readonly counts = { jobs: 0, sent: 0, same: 0, dropped: 0, workerMs: 0, lastMs: 0 };
  /** Chunks as the game sees them, for the jobs (the streamer's own merge is its derives'). */
  private readonly merged: OverlayMerge;

  constructor(private readonly o: ChunkCoverStreamOptions) {
    this.merged = new OverlayMerge(o.stream.store, o.stream.overlay);
    o.stream.on((e) => {
      if (this.closed || (e.type !== 'loaded' && e.type !== 'unloaded')) return;
      const key = columnKey(e.cx!, e.cz!);
      let set = this.rows.get(key);
      if (e.type === 'loaded') {
        if (set === undefined) this.rows.set(key, (set = new Set()));
        const again = set.has(e.cy!);
        set.add(e.cy!);
        // A column made before this chunk came read it as air: one that comes and is air changes nothing.
        if (again || o.stream.overlay.chunkForm(e.cx!, e.cy!, e.cz!) !== 'absent') this.touch(e.cx!, e.cz!, 1);
      } else if (set !== undefined) {
        set.delete(e.cy!);
        if (set.size === 0) this.rows.delete(key);
      }
    });
  }

  /**
   * What grows from now on (the cover job's table: the dressings and which voxel material grows which; null: nothing):
   * every column's cover is made again, and no chunk is derived for it.
   */
  setTable(table: unknown): void {
    if (this.closed || JSON.stringify(table) === JSON.stringify(this.table)) return;
    this.table = table;
    for (const c of this.columns.values()) this.mark(c);
    this.pump();
  }

  /**
   * The props rule plants keep clear of, as boxes in the grid's metres named by their props (`propClearances`; null:
   * none): the columns near a box that came, went or moved are made again. Boxes are told apart by their ids.
   */
  setClear(list: CoverClearBoxes | null): void {
    if (this.closed) return;
    const old = this.clear;
    const was = new Map<string, number>();
    if (old !== null) old.ids.forEach((id, i) => was.set(id, i * DRESSING_CLEAR_FLOATS));
    const next = list !== null && list.ids.length > 0 ? { ids: [...list.ids], boxes: list.boxes.slice(0, list.ids.length * DRESSING_CLEAR_FLOATS) } : null;
    const changed: [Float32Array, number][] = [];
    if (next !== null)
      next.ids.forEach((id, i) => {
        const o = i * DRESSING_CLEAR_FLOATS;
        const at = was.get(id);
        was.delete(id);
        if (at !== undefined && sameBox(old!.boxes, at, next.boxes, o)) return;
        changed.push([next.boxes, o]);
        if (at !== undefined) changed.push([old!.boxes, at]);
      });
    for (const o of was.values()) changed.push([old!.boxes, o]);
    this.clear = next;
    if (changed.length === 0) return;
    const side = this.o.stream.grid.edge * VOXEL_SIZE_M;
    this.clearBins = next === null ? new Map() : binClearBoxes(next.boxes, side, columnKey);
    // A plant a prop cleared no longer holds its neighbours off: what changes reaches a species' largest spacing past the box.
    for (const [b, o] of changed) {
      const r = clearBoxColumns(b, o, side);
      for (let cx = r.x0; cx <= r.x1; cx++) for (let cz = r.z0; cz <= r.z1; cz++) {
        const c = this.columns.get(columnKey(cx, cz));
        if (c !== undefined) this.mark(c);
      }
    }
    this.pump();
  }

  /** A level-0 chunk's draw was sent or changed (`parts`: the derived parts that changed; every part for a new draw). */
  drawn(cx: number, cy: number, cz: number, parts: number): void {
    if (this.closed) return;
    const key = columnKey(cx, cz);
    let c = this.columns.get(key);
    if (c === undefined) this.columns.set(key, (c = { cx, cz, drawn: new Set(), dirty: false, order: 0, due: Number.NaN, since: 0, made: false, held: false, place: Number.NaN, job: 0, whole: false, stale: false, hash: null, points: 0 }));
    const fresh = !c.drawn.has(cy);
    c.drawn.add(cy);
    // A chunk drawn for the first time changed no cell (the columns beside read it when it loaded): its own column
    // alone is made. A drawn chunk that changed is read by the columns round it too.
    const changed = !fresh && (parts & COVER_FED_BY) !== 0;
    if (fresh || changed) this.mark(c);
    if (changed) for (let k = 0; k < 9; k++) {
      const beside = k === 4 ? undefined : this.columns.get(columnKey(cx + (k % 3) - 1, cz + Math.floor(k / 3) - 1));
      if (beside !== undefined) this.follow(beside);
    }
    this.pump();
  }

  /**
   * What stands on a chunk column other than its voxels changed (a structure's stamp landed or left: `built`): the
   * column and the eight round it are made again.
   */
  builtChanged(cx: number, cz: number): void {
    if (!this.closed) this.touch(cx, cz, 1);
  }

  /** A level-0 chunk is no longer drawn: its points go, with the column's cover when it was its last. */
  removed(cx: number, cy: number, cz: number): void {
    if (this.closed) return;
    const key = columnKey(cx, cz);
    const c = this.columns.get(key);
    if (c === undefined || !c.drawn.delete(cy)) return;
    if (c.drawn.size > 0) {
      this.mark(c);
      this.pump();
      return;
    }
    this.columns.delete(key);
    if (c.job !== 0) this.drop(c);
    if (c.hash !== null) this.o.send({ cx, cz });
  }

  /** The columns within `ring` columns of (cx, cz) that have a drawn chunk are made again. */
  private touch(cx: number, cz: number, ring: number): void {
    let any = false;
    for (let dx = -ring; dx <= ring; dx++) for (let dz = -ring; dz <= ring; dz++) {
      const c = this.columns.get(columnKey(cx + dx, cz + dz));
      if (c === undefined) continue;
      this.mark(c);
      any = true;
    }
    if (any) this.pump();
  }

  /** A column's cover is to be made (again) as soon as may be. */
  private mark(c: Column): void {
    if (c.job !== 0) c.stale = true;
    c.due = Number.NaN;
    if (c.dirty) return;
    c.dirty = true;
    c.order = this.seq++;
  }

  /**
   * Something beside a column changed: its cover is made again when that rests. An answer on its way is used all the
   * same: it is of the column's own ground as it is.
   */
  private follow(c: Column): void {
    if (!c.made) {
      this.mark(c);
      return;
    }
    // (To be made as soon as may be: it reads the change then.)
    if (c.dirty && Number.isNaN(c.due)) return;
    const now = this.now();
    if (!c.dirty) {
      c.dirty = true;
      c.order = this.seq++;
      c.since = now;
    }
    c.due = Math.min(now + COVER_REST_MS, c.since + COVER_LONGEST_REST_MS);
  }

  private now(): number {
    return this.o.now?.() ?? performance.now();
  }

  /** A column's live job is given up: a queued one never runs, a sent one's answer is not used. */
  private drop(c: Column): void {
    this.o.pool.cancelQueued(c.job);
    this.o.stream.tracker.expireJob(c.job);
    this.inLine.delete(c.job);
    c.job = 0;
    c.stale = false;
    this.live--;
    this.counts.dropped++;
  }

  /** Jobs are asked at the end of the task: every change of one task is one job a column. */
  private pump(): void {
    if (this.queued || this.closed) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.submit();
    });
  }

  private submit(): void {
    if (this.closed) return;
    if (this.table !== null) this.askNear();
    // The background's share of the workers, as the far field's jobs have: cover never fills the pool.
    const most = Math.max(1, Math.floor(this.o.pool.size * BACKGROUND_WORKER_SHARE));
    if (this.live - this.inLine.size >= most) return;
    const now = this.now();
    const waiting: Column[] = [];
    let resting = false;
    for (const c of this.columns.values()) {
      if (!c.dirty || c.job !== 0) continue;
      if (c.due > now) resting = true;
      else waiting.push(c);
    }
    if (resting) this.later();
    // Coverage first: while a load or a derive waits for a worker, cover asks for none in the background (it would take
    // one of them); asked again a little later.
    if (waiting.length > 0 && this.table !== null && this.o.pool.waiting > 0) {
      this.later();
      return;
    }
    for (const c of waiting.sort((a, b) => a.order - b.order)) {
      if (this.live - this.inLine.size >= most) return;
      // What only follows a change beside it is in no hurry: one worker does it.
      if (!Number.isNaN(c.due) && this.live > this.inLine.size) continue;
      if (this.table === null) {
        // Nothing grows: a column that held cover lets it go, with no job.
        c.dirty = false;
        if (c.hash !== null) {
          c.hash = null;
          c.points = 0;
          this.o.send({ cx: c.cx, cz: c.cz });
        }
        continue;
      }
      if (this.there(c, false)) this.ask(c);
      else this.later();
    }
    // A look round to come says that something still waits.
    if (this.live === 0 && this.busy && this.retry === null) {
      this.busy = false;
      this.o.idle?.();
    }
  }

  /**
   * The columns near a view that hold nothing yet, nearest first, in line with the chunks' jobs: each once it is whole
   * (it would be made again for each row of it drawn after), as many at a time as the pool has workers.
   */
  private askNear(): void {
    const s = this.o.stream.columns;
    if (s === undefined) return;
    const near: Column[] = [];
    for (const c of this.columns.values()) {
      if (!c.dirty || c.made || c.held || c.job !== 0) continue;
      if (Number.isNaN(c.place)) c.place = Math.min(...[...c.drawn].map((cy) => s.place(c.cx, cy, c.cz)));
      if (c.place <= (COVER_NEAR_M / VOXEL_SIZE_M) ** 2) near.push(c);
    }
    for (const c of near.sort((a, b) => a.place - b.place)) {
      if (this.inLine.size >= this.o.pool.size) return;
      if (this.there(c, true)) this.ask(c, c.place);
      else this.later();
    }
  }

  /** Whether all a column's answer reads is there: its chunks and those of the eight columns round it loaded, and with `results` its own derived. */
  private there(c: Column, results: boolean): boolean {
    const s = this.o.stream.columns;
    if (s === undefined) return true;
    for (let k = 0; k < 9 && !c.held; k++) c.held = s.coming(c.cx + (k % 3) - 1, c.cz + Math.floor(k / 3) - 1, results && k === 4);
    return !c.held;
  }

  /** The waiting columns are looked at again in a while (nothing else may wake the stream by then). */
  private later(): void {
    if (this.retry !== null || this.closed) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      for (const c of this.columns.values()) {
        c.held = false;
        c.place = Number.NaN;
      }
      this.submit();
    }, COVER_RETRY_MS);
  }

  /** Asks for a column's cover: at `place` among the chunks' jobs, or (none given) in the pool's background queue. */
  private ask(c: Column, place?: number): void {
    const s = this.o.stream;
    let low = Infinity;
    let high = -Infinity;
    for (const cy of c.drawn) {
      low = Math.min(low, cy);
      high = Math.max(high, cy);
    }
    // A surface reads the cells over it as far as chunks are loaded (its sky, its water), and a row under its own chunk's.
    let top = high;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const cy of this.rows.get(columnKey(c.cx + dx, c.cz + dz)) ?? []) top = Math.max(top, cy);
    const store = { grid: s.grid, chunkPayload: (x: number, y: number, z: number): ChunkPayload => (s.isResident(x, y, z) ? this.merged.payload(x, y, z) : { form: 'air' }) };
    const { input: fields, transfer } = surfaceFieldsInputOf(store, c.cx, c.cz, low - 1, top, this.o.built);
    const id = s.tracker.beginJob({ grid: s.gridId, key: chunkKey(s.grid, c.cx, high, c.cz) }).id;
    c.dirty = false;
    c.due = Number.NaN;
    c.stale = false;
    c.job = id;
    c.whole = place !== undefined || s.columns === undefined || !s.columns.coming(c.cx, c.cz, true);
    this.live++;
    if (place !== undefined) this.inLine.add(id);
    this.busy = true;
    // Only the keep-clear boxes within the column's reach: a box further off changes nothing of its answer.
    const clear = this.clearBins.get(columnKey(c.cx, c.cz));
    const input = { fields, rows: [low, high], table: this.table, ...(clear !== undefined ? { clear } : {}) };
    void this.o.pool.submit<{ sets: ChunkCoverSetWire[] }>({ id, kind: VOXEL_COVER_JOB, input, transfer, ...(place === undefined ? { lane: 'mip', distance: c.order, background: true } : { lane: 'near', distance: place }) }).then((out) => this.answered(c, id, out));
  }

  private answered(c: Column, id: number, out: JobOutcome<{ sets: ChunkCoverSetWire[] }>): void {
    if (this.closed || c.job !== id) return;
    this.o.stream.tracker.expireJob(id);
    this.inLine.delete(id);
    c.job = 0;
    this.live--;
    if (out.status !== 'done') {
      // A full queue or a lost worker: asked again, a little later when nothing else will wake the stream.
      this.mark(c);
      this.later();
      return;
    }
    this.counts.jobs++;
    this.counts.lastMs = out.workerUs / 1000;
    this.counts.workerMs += this.counts.lastMs;
    if (c.stale) {
      // The column changed while the job ran: the answer is of cells that are no longer there.
      c.stale = false;
      this.counts.dropped++;
    } else {
      c.made ||= c.whole;
      const sets = out.output.sets;
      const hash = sets.length === 0 ? null : digestOf(sets);
      if (hash === c.hash) this.counts.same++;
      else {
        c.hash = hash;
        c.points = sets.reduce((n, s) => n + s.points.count, 0);
        this.counts.sent++;
        this.o.send(sets.length === 0 ? { cx: c.cx, cz: c.cz } : { cx: c.cx, cz: c.cz, sets });
      }
    }
    this.submit();
  }

  /** Whether every column's cover is made and sent (nothing waits, no job is out). */
  get settled(): boolean {
    if (this.live > 0) return false;
    for (const c of this.columns.values()) if (c.dirty) return false;
    return true;
  }

  stats(): ChunkCoverStats {
    let waiting = 0;
    let covered = 0;
    let points = 0;
    for (const c of this.columns.values()) {
      if (c.dirty) waiting++;
      if (c.hash !== null) covered++;
      points += c.points;
    }
    return { columns: this.columns.size, waiting, live: this.live, ...this.counts, covered, points };
  }

  /** The world closed: jobs out are given up and nothing more is sent (its draws go with its batcher's last batch). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    for (const c of this.columns.values()) if (c.job !== 0) this.drop(c);
    this.columns.clear();
    this.rows.clear();
  }
}
