/**
 * What the streamer needs to lay its runtime overlay over the base store
 * outside a plain read: a chunk's merged content as a job payload, a worker
 * edit's whole chunks turned back into overrides, a chunk's base read from
 * the world's files again when a save needs it after the chunk left, and a
 * restored save's entries waiting for their chunks.
 */
import { readAgain } from '@thirdlight/shared';

import { exportOrAir } from './cell-delta';
import type { ChunkPayload } from './chunk-wire';
import { chunkKey, type ChunkCoord, type ChunkGrid } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import type { DirtyTracker } from './dirty-tracker';
import { createWorldStore, type PaletteStore } from './palette-store';
import type { VoxelStoreCandidate } from './store';
import { readValue, type VoxelRecord } from './record';
import type { RegionChunkRead } from './region-file';
import type { ChunkSource } from './region-source';
import { applySaveChunk, baseChunkHash, sameHash, savePayloadOf, type MismatchChoice, type SaveChunk } from './save-file';
import type { LoadInput, LoadOutput } from './stream-job';
import type { VoxelOverlay } from './voxel-overlay';
import type { WorkerPool } from './worker-pool';

export class OverlayMerge {
  /** Scratch store a chunk is merged in (empty between uses). */
  private readonly scratch: PaletteStore;
  private readonly cells: DenseChunk;
  private readonly v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

  constructor(
    private readonly base: PaletteStore,
    private readonly overlay: VoxelOverlay,
  ) {
    this.scratch = createWorldStore(base.grid, 'merge');
    this.cells = createDenseChunk(base.grid);
  }

  /**
   * A resident chunk's content with its overrides laid over it, as a job
   * payload (its own arrays). Without overrides it is the base's payload;
   * with, the base's arrays are copied and only the overridden cells written.
   */
  payload(cx: number, cy: number, cz: number): ChunkPayload {
    const o = this.overlay.chunkOverrides(cx, cy, cz);
    if (o === null) return this.base.chunkPayload(cx, cy, cz, true);
    const m = this.scratch;
    m.adoptPayload(cx, cy, cz, this.base.chunkPayload(cx, cy, cz, true));
    const g = this.base.grid;
    const s = g.shift;
    for (let k = 0; k < o.count; k++) {
      const i = o.cells[k]!;
      m.setVoxel((cx << s) | (i >>> (s << 1)), (cy << s) | (i & g.mask), (cz << s) | ((i >>> s) & g.mask), readValue(o.values[k]!, this.v));
    }
    // Handing the arrays over leaves the scratch store empty again.
    return m.chunkPayload(cx, cy, cz, false);
  }

  /** A worker edit answers whole chunks: the overlay keeps the cells that differ from the base. */
  adoptEdited(cx: number, cy: number, cz: number, p: ChunkPayload): void {
    this.scratch.adoptPayload(cx, cy, cz, p);
    exportOrAir(this.scratch, cx, cy, cz, this.cells);
    this.scratch.dropChunk(cx, cy, cz);
    this.overlay.importChunk(cx, cy, cz, this.cells);
  }
}

/** What reading base chunks again needs from the streamer. */
export interface BaseReader {
  readonly gridId: number;
  readonly source: ChunkSource;
  readonly pool: WorkerPool;
  readonly tracker: DirtyTracker;
}

/** Base chunks decoded at once: the rest wait here, not in the pool's queue, whose room the ground round the player needs. */
const BASES_AT_ONCE = 16;

/** How long (ms) a base chunk is given to the pool again while that has no room for it, or gave no answer, and the wait between. */
const BASE_PATIENCE_MS = 10_000;
const BASE_AGAIN_MS = 20;

/**
 * Reads chunks' base content from the source into `into` (stored chunks
 * decoded in workers, however many there are and whatever else those have to
 * do). Rejects when a chunk cannot be read or decoded: a save must not be
 * made against a base it does not have.
 */
export async function readBaseChunks(list: readonly ChunkCoord[], into: PaletteStore, r: BaseReader): Promise<void> {
  // A line that drops for a moment does not cost the player a save.
  const reads = await readAgain(() => r.source.read(list));
  let next = 0;
  const some = async (): Promise<void> => {
    while (next < list.length) {
      const c = list[next]!;
      const read = reads[next++]!;
      if (read.kind === 'damaged') throw new Error(`the base of chunk (${c.cx}, ${c.cy}, ${c.cz}) cannot be read: ${read.reason}`);
      if (read.kind === 'uniform') into.adoptPayload(c.cx, c.cy, c.cz, { form: 'uniform', value: read.value });
      else if (read.kind === 'stored') into.adoptPayload(c.cx, c.cy, c.cz, await decodeBase(c, read, into.grid, r));
    }
  };
  // Refused at the first that fails: the others stop there.
  await Promise.all(Array.from({ length: Math.min(BASES_AT_ONCE, list.length) }, some)).finally(() => (next = list.length));
}

async function decodeBase(c: ChunkCoord, read: Extract<RegionChunkRead, { kind: 'stored' }>, grid: ChunkGrid, r: BaseReader): Promise<ChunkPayload> {
  const since = performance.now();
  for (;;) {
    // The id only routes the reply: the base is the files' content, which no edit here changes.
    const id = r.tracker.beginJob({ grid: r.gridId, key: chunkKey(grid, c.cx, c.cy, c.cz) }).id;
    r.tracker.expireJob(id);
    const stored = read.bytes.slice();
    const input: LoadInput = { edge: grid.edge, chunk: { grid: r.gridId, cx: c.cx, cy: c.cy, cz: c.cz }, bytes: { stored, raw: read.raw }, hash: false };
    const o = await r.pool.submit<LoadOutput>({ id, kind: 'load', lane: 'far', distance: 0, input, transfer: [stored.buffer as ArrayBuffer] });
    if (o.status === 'done') return o.output.payload;
    const unanswered = o.status === 'queue_full' || o.status === 'timeout' || o.status === 'worker_lost';
    if (!unanswered || !r.pool.open || performance.now() - since > BASE_PATIENCE_MS) throw new Error(`the base of chunk (${c.cx}, ${c.cy}, ${c.cz}) did not load (${'message' in o ? o.message : o.status})`);
    await new Promise((again) => setTimeout(again, BASE_AGAIN_MS));
  }
}

/** A save entry's per-entry bookkeeping beside its payload (the entry object, key and hash). */
const PENDING_ENTRY_OVERHEAD_BYTES = 96;

/**
 * A restored save's entries for chunks that are not loaded, by chunk key,
 * and the game's choice for a base mismatch. Their bytes count in the
 * overlay's part of the budget: they are the game's changes too.
 */
export class PendingRestore {
  private readonly waiting = new Map<number, { readonly entry: SaveChunk; readonly bytes: number }>();
  private choice: MismatchChoice = 'save';
  bytes = 0;

  /** A new restore: the game's choice for every mismatch of it. */
  start(onMismatch: MismatchChoice): void {
    this.clear();
    this.choice = onMismatch;
  }

  put(key: number, entry: SaveChunk): void {
    this.take(key);
    const bytes = savePayloadOf(entry.content).length + PENDING_ENTRY_OVERHEAD_BYTES;
    this.waiting.set(key, { entry, bytes });
    this.bytes += bytes;
  }

  /** The entry waiting for a chunk, taken out (undefined: none). */
  take(key: number): SaveChunk | undefined {
    const w = this.waiting.get(key);
    if (w === undefined) return undefined;
    this.waiting.delete(key);
    this.bytes -= w.bytes;
    return w.entry;
  }

  /** The entries still waiting, as they were restored. */
  entries(): SaveChunk[] {
    return [...this.waiting.values()].map((w) => w.entry);
  }

  clear(): void {
    this.waiting.clear();
    this.bytes = 0;
  }

  /**
   * Lays an entry over its chunk's base (in `base`) into the overlay: on a
   * matching base, or a mismatch the game keeps, the player's cells are
   * written, so every other cell reads the base (on the base it was made
   * against that is the saved chunk whole); on a mismatch where the game
   * takes the base, nothing.
   */
  apply(base: PaletteStore, overlay: VoxelStoreCandidate, e: SaveChunk): { mismatch: boolean; applied: boolean; baseNow: Uint8Array } {
    const baseNow = baseChunkHash(base.grid, base.encodeChunk(e.cx, e.cy, e.cz));
    const mismatch = !sameHash(baseNow, e.base);
    const applied = !mismatch || this.choice === 'save';
    // Only the player's cells go in: the overlay holds what differs from the base, nothing else.
    if (applied) applySaveChunk(overlay, e, false);
    return { mismatch, applied, baseNow };
  }
}
