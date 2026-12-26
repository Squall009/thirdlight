/**
 * What a voxel streamer reads from its chunk source: the chunks it asks for,
 * in the read order its plan made (nearest the lead point first, in batches
 * of whole columns), the stored ones decoded in workers as the pool has room,
 * each landing in the store; and a resident chunk read again after another
 * writer changed the source, swapped in once its new content is decoded.
 *
 * Kept apart from the streamer (voxel-streamer.ts) because it is the one
 * place bytes come in from a `ChunkSource`: whatever the source composes
 * (region files by range, whole files in an export, layers laid over the
 * base), the streamer sees chunks landing and swapping, nothing more. The
 * streamer keeps the plan, the budget, the derives and the overlay.
 *
 * A source that cannot be reached (the network) is asked again after a wait
 * for as long as its chunks are wanted: until then they are chunks not read
 * yet, where a damaged one is given up.
 */
import { UNREACHABLE_WAIT_MS, UnreachableError } from '@thirdlight/shared';

import type { ChunkPayload } from './chunk-wire';
import { ALL_DERIVED_PARTS } from './record';
import { chunkKey, type ChunkGrid } from './coords';
import type { DirtyTracker } from './dirty-tracker';
import type { ChunkBox } from './grid-place';
import type { PaletteStore } from './palette-store';
import type { RegionChunkRead } from './region-file';
import type { ChunkSource } from './region-source';
import type { CellBox } from './stroke';
import type { JobLane, LoadInput, LoadOutput, StoredChunk } from './stream-job';
import { DEFAULT_STREAM_READS, motionDistance2, type StreamReadPlan, type WantedChunk } from './stream-reads';
import { chunkDistance2, RESIDENT_CHUNK_OVERHEAD_BYTES, type Focus } from './stream-ring';
import type { SectionDerives } from './stream-sections';
import type { StreamCounters, StreamEvent, StreamHeld } from './voxel-streamer';
import type { JobOutcome, SampleRing, WorkerPool } from './worker-pool';

type Phase = 'reading' | 'decoding' | 'resident' | 'damaged';

/** A change a refresh's swap rebuilds round: its cells' box (null: the whole chunk) and the parts it feeds. */
export interface RefreshEdit {
  box: CellBox | null;
  parts: number;
}

/** A chunk the streamer knows of: being read, decoded, resident or damaged. */
export interface StreamChunk {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly key: number;
  phase: Phase;
  /** Live load job id (0: none). */
  job: number;
  /** Bytes counted for it: store arrays + bookkeeping + derived parts. */
  bytes: number;
  /** Derived bytes by part (the derive placeholder's `derive`, later meshes, colliders, …). */
  parts: Map<string, number> | null;
  d2: number;
  wantedTick: number;
  /** Base hash from the load (when asked for). */
  hash: Uint8Array | null;
  /** The live refresh of a resident chunk (0: none): only the newest refresh swaps its content in. */
  refresh: number;
  /**
   * What the live refresh's changes make stale: each a changed-cell box (null: the chunk's whole extent), which
   * bounds what its swap rebuilds, and the derived parts (DERIVED_PART bits) it feeds there. An edit and the water
   * that followed it are two: the water's cells rebuild the liquid part alone.
   */
  refreshEdits: RefreshEdit[];
}

/** A chunk about to be read. */
function newChunk(cx: number, cy: number, cz: number, key: number, d2: number, tick: number): StreamChunk {
  return { cx, cy, cz, key, phase: 'reading', job: 0, bytes: 0, parts: null, d2, wantedTick: tick, hash: null, refresh: 0, refreshEdits: [] };
}

/** Window in which a chunk loaded again after being unloaded counts as churn. */
const CHURN_WINDOW_MS = 10_000;

/**
 * Share of the pool's queue loads leave free while bodies' collision-only derives wait (64 of the streaming pool's
 * 256), so a body's ground never waits behind a refill's decodes.
 */
export const STREAM_DERIVE_RESERVE_SHARE = 0.25;

/**
 * Pool room loads may take: all of it, less {@link STREAM_DERIVE_RESERVE_SHARE} of the queue while `reserve` (a
 * body's collision-only derives are waiting). A refill reads and decodes in tasks of its own between updates;
 * without the reserve its decodes would fill the queue ahead of a stopped body's ground. Held back always, the
 * reserve slowed the refill itself: the level-0 ring after a stop waits for the chunks round it to load.
 */
export function loadRoom(pool: WorkerPool, reserve: boolean): number {
  return pool.room() - (reserve ? Math.floor(pool.capacity * STREAM_DERIVE_RESERVE_SHARE) : 0);
}

/** Whether a chunk lies in a box of chunks (absent: every chunk does). */
export function inBox(b: ChunkBox | null | undefined, cx: number, cy: number, cz: number): boolean {
  return b == null || (cx >= b.min[0] && cx <= b.max[0] && cy >= b.min[1] && cy <= b.max[1] && cz >= b.min[2] && cz <= b.max[2]);
}

/** A chunk's key in the dirty tracker's job references. */
export function jobRef(s: { readonly gridId: number; readonly grid: ChunkGrid }, c: { cx: number; cy: number; cz: number }): { grid: number; key: number } {
  return { grid: s.gridId, key: chunkKey(s.grid, c.cx, c.cy, c.cz) };
}

/** Bytes of a chunk's derived parts. */
export function partBytes(c: StreamChunk): number {
  let n = 0;
  if (c.parts !== null) for (const b of c.parts.values()) n += b;
  return n;
}

/** The lane a chunk column's load and derive go in: near round the focus and along the way read ahead of it at speed. */
export function laneOf(plan: Pick<StreamReadPlan<unknown>, 'near'>, focus: Focus, cx: number, cz: number): JobLane {
  return plan.near(focus, cx, cz) ? 'near' : 'far';
}

/** A refresh of a chunk that will not land: the chunk no longer counts it, and its sections stop waiting for its content. */
export function refreshDropped(c: StreamChunk, counters: StreamCounters, derives: SectionDerives | null): void {
  c.refresh = 0;
  counters.refreshDropped++;
  derives?.contentDropped(c.cx, c.cy, c.cz);
}

/** A stored chunk read and waiting for room in the pool. */
export interface HeldRead {
  readonly c: StreamChunk;
  readonly stored: StoredChunk;
}

/** The same of a refresh: what it is of ({@link StreamSource.readRefresh}). */
interface HeldRefresh extends HeldRead {
  readonly token: number;
  readonly version: number;
}

/** What the source's reads read and write of their streamer. */
export interface StreamSourceHost {
  readonly grid: ChunkGrid;
  readonly gridId: number;
  readonly opts: { readonly source: ChunkSource; readonly pool: WorkerPool; readonly extent?: ChunkBox | null; readonly readBatch?: number; readonly maxReads?: number };
  readonly chunks: Map<number, StreamChunk>;
  readonly plan: StreamReadPlan<HeldRead>;
  readonly tracker: DirtyTracker;
  readonly store: PaletteStore;
  readonly counters: StreamCounters;
  readonly held: StreamHeld;
  readonly times: { readonly adoptMs: SampleRing; readonly decodeUs: SampleRing; readonly decompressUs: SampleRing };
  focus(): Focus;
  tick(): number;
  /** Bodies' collision-only derives wait (loads leave them room in the pool). */
  collisionWaiting(): boolean;
  derives(): SectionDerives | null;
  emit(e: StreamEvent): void;
  poke(): void;
  /** A restored save's entry for a landing chunk laid into the overlay: the base's hash (undefined: none waited). */
  restored(c: StreamChunk): Uint8Array | undefined;
  /** A chunk landed resident (counted): what is built on it follows. */
  landed(c: StreamChunk): void;
  /** A refreshed chunk's new content is in the store: what its edits make stale is rebuilt. */
  swapped(c: StreamChunk, edits: readonly { readonly box: CellBox; readonly parts: number }[]): void;
}

export class StreamSource {
  /** Source reads in flight (first loads and refreshes). */
  reads = 0;
  /** Refresh loads decoding (those waiting for room in the pool or to be read again with them), and the newest refresh's token. */
  readonly refreshes = { live: 0, seq: 0 };
  /** When a source that could not be reached is asked again (`performance.now()` ms). */
  private askAgainAt = 0;
  /** Refreshes to read again with the next request: the source could not be reached, or the pool gave no answer. */
  private readonly unreadRefreshes: Array<{ readonly list: readonly StreamChunk[]; readonly token: number; readonly versions: readonly number[] }> = [];
  /** Refreshed chunks read and waiting for room in the pool: a change can name more of them than its queue holds. */
  private readonly heldRefreshes: HeldRefresh[] = [];
  /** The chunks to read in order ({@link setWanted}), and how far the reads got. */
  wanted: readonly WantedChunk[] = [];
  cursor = 0;
  /**
   * The keys of {@link wanted}: what a section waiting on a chunk not yet read may wait for. The list is rebuilt only
   * as the focus crosses a chunk, so the ring round the focus's exact place can hold a chunk the list does not; one
   * counted as coming then would never come, and the sections reaching it would wait for good instead of standing
   * as the world's edge.
   */
  private wantedKeys = new Set<number>();
  /** Squared distance loading stops short of while over budget (Infinity: none). */
  horizon = Infinity;
  /** When chunks unloaded (wall-clock ms), for the churn count. */
  private readonly unloadedAt = new Map<number, number>();

  constructor(private readonly host: StreamSourceHost) {}

  /** A new read list, read from its start. */
  setWanted(list: readonly WantedChunk[]): void {
    this.wanted = list;
    this.cursor = 0;
    this.wantedKeys = new Set(list.map((w) => chunkKey(this.host.grid, w.cx, w.cy, w.cz)));
  }

  /** Whether a chunk not held yet is on the read list within the horizon (it will be read while the focus stays in its chunk). */
  willRead(cx: number, cy: number, cz: number, d2: number): boolean {
    return d2 < this.horizon && this.wantedKeys.has(chunkKey(this.host.grid, cx, cy, cz));
  }

  /** A chunk unloaded now. */
  unloaded(key: number): void {
    this.unloadedAt.delete(key);
    this.unloadedAt.set(key, performance.now());
  }

  /** Forgets unloads older than the churn window (at `now`, ms). */
  forgetOld(now: number): void {
    for (const [key, at] of this.unloadedAt) {
      if (now - at <= CHURN_WINDOW_MS) break;
      this.unloadedAt.delete(key);
    }
  }

  /** Reads the next wanted chunks in batches while reads and the pool have room (nothing while the source is out of reach). */
  request(): void {
    const h = this.host;
    if (performance.now() < this.askAgainAt) return;
    for (const r of this.unreadRefreshes.splice(0)) {
      this.refreshes.live--;
      const still = r.list.flatMap((c, i) => (h.chunks.get(c.key) === c && c.phase === 'resident' && c.refresh === r.token ? [i] : []));
      if (still.length > 0) this.readRefresh(still.map((i) => r.list[i]!), r.token, still.map((i) => r.versions[i]!));
    }
    const batch = h.opts.readBatch ?? 64;
    const maxReads = h.opts.maxReads ?? DEFAULT_STREAM_READS;
    // Most chunks read are air or uniform and need no worker: reads go on while the pool has room for what waits.
    while (this.reads < maxReads && loadRoom(h.opts.pool, h.collisionWaiting()) > h.plan.held.length && this.cursor < this.wanted.length) {
      const list: StreamChunk[] = [];
      let column = -1;
      while (this.cursor < this.wanted.length) {
        const w = this.wanted[this.cursor]!;
        // A batch ends between columns: a column is one byte range in its region file.
        if (list.length >= batch && w.column !== column) break;
        this.cursor++;
        if (w.d2 >= this.horizon) continue;
        column = w.column;
        const key = chunkKey(h.grid, w.cx, w.cy, w.cz);
        if (h.chunks.has(key)) continue;
        const c = newChunk(w.cx, w.cy, w.cz, key, w.d2, h.tick());
        h.chunks.set(key, c);
        list.push(c);
      }
      if (list.length === 0) break;
      const axis = h.opts.source.rowAxis;
      if (axis !== undefined) {
        const focus = h.focus();
        for (const n of h.plan.rowNeighbours(focus, axis, list)) {
          const key = chunkKey(h.grid, n.cx, n.cy, n.cz);
          const d2 = chunkDistance2(h.grid, focus, n.cx, n.cy, n.cz);
          if (h.chunks.has(key) || d2 >= this.horizon || !inBox(h.opts.extent, n.cx, n.cy, n.cz)) continue;
          const c = newChunk(n.cx, n.cy, n.cz, key, d2, h.tick());
          h.chunks.set(key, c);
          list.push(c);
        }
      }
      this.reads++;
      h.opts.source
        .read(list)
        .then(
          (reads) => this.onReads(list, reads),
          (e: unknown) => {
            if (e instanceof UnreachableError) {
              // As if never asked for: they are read once the source answers, if they are still wanted.
              for (const c of list) if (h.chunks.get(c.key) === c && c.phase === 'reading') h.chunks.delete(c.key);
              this.cursor = 0;
              this.unreached(e);
              return;
            }
            const reason = e instanceof Error ? e.message : String(e);
            this.onReads(
              list,
              list.map((c) => ({ cx: c.cx, cy: c.cy, cz: c.cz, kind: 'damaged', reason })),
            );
          },
        )
        .finally(() => {
          this.reads--;
          h.poke();
        });
    }
  }

  /** The source could not be reached: it is left alone for a while. */
  private unreached(e: UnreachableError): void {
    this.askAgainAt = performance.now() + UNREACHABLE_WAIT_MS;
    this.host.counters.unreached++;
    this.host.emit({ type: 'unreached', reason: e.message });
  }

  private onReads(list: readonly StreamChunk[], reads: readonly RegionChunkRead[]): void {
    const h = this.host;
    list.forEach((c, i) => {
      if (h.chunks.get(c.key) !== c || c.phase !== 'reading') return;
      const r = reads[i]!;
      if (r.kind === 'damaged') {
        c.phase = 'damaged';
        h.counters.damaged++;
        h.emit({ type: 'damaged', cx: c.cx, cy: c.cy, cz: c.cz, reason: r.reason });
        return;
      }
      if (r.kind !== 'stored') {
        this.land(c, r.kind === 'air' ? { form: 'air' } : { form: 'uniform', value: r.value }, null);
        return;
      }
      const stored: StoredChunk = { stored: r.bytes.slice(), raw: r.raw };
      if (h.plan.held.length > 0 || loadRoom(h.opts.pool, h.collisionWaiting()) <= 0) {
        h.plan.held.push({ c, stored });
        return;
      }
      this.decode(c, stored);
    });
  }

  /** Sends a read stored chunk to a worker to decode. */
  decode(c: StreamChunk, stored: StoredChunk): void {
    const h = this.host;
    const job = h.tracker.beginJob(jobRef(h, c));
    c.phase = 'decoding';
    c.job = job.id;
    const id = job.id;
    const input: LoadInput = { edge: h.grid.edge, chunk: { grid: h.gridId, cx: c.cx, cy: c.cy, cz: c.cz }, bytes: stored, hash: false };
    const transfer = 'stored' in stored ? [stored.stored.buffer as ArrayBuffer] : [];
    const focus = h.focus();
    void h.opts.pool.submit<LoadOutput>({ id, kind: 'load', lane: laneOf(h.plan, focus, c.cx, c.cz), distance: motionDistance2(h.grid, focus, h.plan.lead, c.cx, c.cy, c.cz), input, transfer }).then((o) => {
      if (o.status === 'done') {
        h.times.decompressUs.add(o.output.decompressUs);
        h.times.decodeUs.add(o.output.decodeUs);
      }
      this.onLoaded(c, id, o, (out) => ({ payload: out.payload, hash: out.hash }));
    });
  }

  private onLoaded<O>(c: StreamChunk, id: number, o: JobOutcome<O>, take: (out: O) => { payload: ChunkPayload; hash: Uint8Array | null }): void {
    const h = this.host;
    h.poke();
    if (o.status === 'cancelled') return;
    const mine = h.chunks.get(c.key) === c && c.phase === 'decoding' && c.job === id;
    if (o.status !== 'done') {
      h.tracker.expireJob(id);
      if (!mine) return;
      if (o.status === 'refused' || o.status === 'failed') {
        c.phase = 'damaged';
        h.counters.damaged++;
        h.emit({ type: 'damaged', cx: c.cx, cy: c.cy, cz: c.cz, reason: o.message });
      } else {
        // Timed out, queue full or worker lost: forget it so the next update asks again.
        h.counters.retried++;
        h.chunks.delete(c.key);
        this.cursor = 0;
      }
      return;
    }
    const acc = h.tracker.acceptResult(id);
    if (!acc.ok || !mine) {
      h.counters.staleRefused++;
      if (mine) {
        h.chunks.delete(c.key);
        this.cursor = 0;
      }
      return;
    }
    const { payload, hash } = take(o.output);
    this.land(c, payload, hash);
  }

  /** A chunk's content arrives: into the store, counted, neighbours within R invalidated. */
  private land(c: StreamChunk, payload: ChunkPayload, hash: Uint8Array | null): void {
    const h = this.host;
    const t0 = performance.now();
    h.store.adoptPayload(c.cx, c.cy, c.cz, payload);
    h.times.adoptMs.add(performance.now() - t0);
    // A restored save's entry is in the overlay before anything reads the chunk.
    const restored = h.restored(c);
    if (restored !== undefined) hash = restored;
    c.phase = 'resident';
    c.job = 0;
    c.hash = hash;
    c.bytes = h.store.chunkBytes(c.cx, c.cy, c.cz) + RESIDENT_CHUNK_OVERHEAD_BYTES;
    h.held.chunks += c.bytes;
    h.counters.loads++;
    if (payload.form === 'stored') h.counters.loadsStored++;
    else if (payload.form === 'uniform') h.counters.loadsUniform++;
    else h.counters.loadsAir++;
    const at = this.unloadedAt.get(c.key);
    if (at !== undefined && performance.now() - at <= CHURN_WINDOW_MS) h.counters.reloads++;
    h.tracker.loaded(jobRef(h, c));
    h.landed(c);
  }

  /** Reads resident chunks again for the refresh `token` (their edit versions now in `versions`); each swaps in as it is decoded. */
  readRefresh(list: readonly StreamChunk[], token: number, versions: readonly number[]): void {
    const h = this.host;
    this.reads++;
    h.opts.source
      .read(list)
      .then(
        (reads) => list.forEach((c, i) => this.onRefreshRead(c, token, versions[i]!, reads[i]!)),
        (e: unknown) => {
          if (e instanceof UnreachableError) {
            this.refreshes.live++;
            this.unreadRefreshes.push({ list, token, versions });
            this.unreached(e);
            return;
          }
          for (const c of list) if (c.refresh === token) refreshDropped(c, h.counters, h.derives());
        },
      )
      .finally(() => {
        this.reads--;
        h.poke();
      });
  }

  private onRefreshRead(c: StreamChunk, token: number, version: number, r: RegionChunkRead): void {
    const h = this.host;
    if (h.chunks.get(c.key) !== c || c.phase !== 'resident' || c.refresh !== token) return;
    if (r.kind === 'damaged') {
      refreshDropped(c, h.counters, h.derives());
      return;
    }
    if (r.kind !== 'stored') {
      this.swapIn(c, token, version, r.kind === 'air' ? { form: 'air' } : { form: 'uniform', value: r.value });
      return;
    }
    this.refreshes.live++;
    this.heldRefreshes.push({ c, token, version, stored: { stored: r.bytes.slice(), raw: r.raw } });
    this.decodeRefreshes();
  }

  /** Refreshed chunks go to the pool as it has room, before the loads that wait for it (one refreshed again since is let go). */
  decodeRefreshes(): void {
    const h = this.host;
    let n = 0;
    while (n < this.heldRefreshes.length && h.opts.pool.room() > 0) {
      const r = this.heldRefreshes[n++]!;
      if (h.chunks.get(r.c.key) === r.c && r.c.refresh === r.token) this.decodeRefresh(r);
      else this.refreshes.live--;
    }
    if (n > 0) this.heldRefreshes.splice(0, n);
  }

  private decodeRefresh({ c, token, version, stored }: HeldRefresh): void {
    const h = this.host;
    const job = h.tracker.beginJob(jobRef(h, c));
    // The load does not read neighbours, and staleness is the refresh token's and the edit version's: the job id only routes the reply.
    h.tracker.expireJob(job.id);
    const input: LoadInput = { edge: h.grid.edge, chunk: { grid: h.gridId, cx: c.cx, cy: c.cy, cz: c.cz }, bytes: stored, hash: false };
    void h.opts.pool.submit<LoadOutput>({ id: job.id, kind: 'load', lane: 'edit', distance: c.d2, input, transfer: 'stored' in stored ? [stored.stored.buffer as ArrayBuffer] : [] }).then((o) => {
      this.refreshes.live--;
      h.poke();
      if (o.status === 'done') {
        this.swapIn(c, token, version, o.output.payload);
      } else if (c.refresh === token) {
        if (o.status === 'refused' || o.status === 'failed' || o.status === 'cancelled') refreshDropped(c, h.counters, h.derives());
        else this.readAgain(c, token, version);
      }
    });
  }

  /** A refresh whose job timed out, found no room or lost its worker: as a first load's, its chunk is read again. */
  private readAgain(c: StreamChunk, token: number, version: number): void {
    this.host.counters.retried++;
    this.refreshes.live++;
    this.unreadRefreshes.push({ list: [c], token, versions: [version] });
  }

  /** A refreshed chunk's new content replaces its old one (unless it was refreshed again or edited here meanwhile). */
  private swapIn(c: StreamChunk, token: number, version: number, payload: ChunkPayload): void {
    const h = this.host;
    if (h.chunks.get(c.key) !== c || c.phase !== 'resident' || c.refresh !== token) return;
    const ref = jobRef(h, c);
    if (h.tracker.version(ref) !== version) {
      refreshDropped(c, h.counters, h.derives());
      return;
    }
    c.refresh = 0;
    const t0 = performance.now();
    h.store.adoptPayload(c.cx, c.cy, c.cz, payload);
    h.times.adoptMs.add(performance.now() - t0);
    const bytes = h.store.chunkBytes(c.cx, c.cy, c.cz) + RESIDENT_CHUNK_OVERHEAD_BYTES + partBytes(c);
    h.held.chunks += bytes - c.bytes;
    c.bytes = bytes;
    h.tracker.loaded(ref);
    h.counters.refreshed++;
    const s = h.grid.shift;
    const whole = { minX: c.cx << s, minY: c.cy << s, minZ: c.cz << s, maxX: ((c.cx + 1) << s) - 1, maxY: ((c.cy + 1) << s) - 1, maxZ: ((c.cz + 1) << s) - 1 };
    const edits = c.refreshEdits.length === 0 ? [{ box: whole, parts: ALL_DERIVED_PARTS }] : c.refreshEdits.map((e) => ({ box: e.box ?? whole, parts: e.parts }));
    c.refreshEdits = [];
    h.swapped(c, edits);
  }
}
