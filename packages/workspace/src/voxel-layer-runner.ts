/**
 * The compile runner of layered worlds: a change of a layer names boxes of
 * cells; the chunk columns they meet, grown by the layers' reach, are folded
 * again (voxel-layer-column.ts) and written into the world grid, the one
 * writer of `grid-0/` in a layered world, through the world's staged write.
 *
 * - A change of at most {@link LAYER_COMPILE_IN_COMMAND_COLUMNS} chunk
 *   columns compiles inside its command, in this thread, in one staged
 *   write. A larger one is queued: the runner folds its columns on the far
 *   cache worker threads, nearest the editor's camera first (a moving-focus
 *   queue of chunk columns, re-ordered when the focus moves a column), and
 *   writes them in batches through the world's queue, so commands go
 *   between batches: first the ring round the camera
 *   ({@link LAYER_COMPILE_RING} columns each way, at most 81 columns), then
 *   {@link LAYER_COMPILE_BATCH_COLUMNS} columns or
 *   {@link LAYER_COMPILE_BATCH_MS}, whichever comes first. Each batch is
 *   answered on the editors' feed and followed as a stroke is (the far
 *   follow).
 * - A compiled region column's content key goes into `compiled.json` once
 *   none of its columns waits any more (after its region files are written),
 *   and a compiled region file whose bytes equal the base layer's file is a
 *   hard link to it. A world opened with a region whose key does not match
 *   its stack queues that region again: a compile cut short finishes itself.
 * - The selected layer's cache (the composite under it, a region at a time,
 *   in the project's cache folder) lets a change at or above it fold only
 *   the layers from it up. It is made region by region nearest the camera
 *   while no column waits, kept under `LAYER_CACHE_BUDGET_BYTES` a world
 *   (least recently used regions dropped), and dropped where a change below
 *   the layer reaches.
 *
 * What the runner holds at once is the columns in flight (one a thread, each
 * a column and its ring) and one batch's answers: counted in its stats.
 */
import { existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FocusQueue } from '@thirdlight/shared';
import { gridFolder, type VoxelWorldManifest } from './voxel-world-manifest';
import { chunkGrid, chunksPerRegionSide, DERIVED_PART, LAYER_CACHE_BUDGET_BYTES, parseRegionFileName, WORLD_GRID_ID, type CellBox, type ChunkUndo } from '@thirdlight/voxel';
import type { ReadTurns } from './read-turns';
import { compiledLayers, columnKey, keyXZ, layerDirtyColumns, regionColumnFiles, regionColumnKey, regionColumns, regionKey, regionOfColumn, SourceDigests, stackRegions, type StackSplines } from './voxel-layer-keys';
import { foldLayerColumn, type LayerBiomes, type LayerColumnResult, type LayerColumnTask, type LayerResult, type LayerTask, type LayerWorldInfo } from './voxel-layer-column';
import { COMPILED_KEYS_FILE, LAYER_CACHE_SEGMENTS, layerCacheDir, readCompiledKeys, readLayerCacheKeys, writeCompiledKeys, writeLayerCacheKeys } from './voxel-layer-files';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import type { ColumnSquare, LayerMediaZones, MediaTailWrites } from './voxel-layer-media';
import { fileStamp, worldKey, type OpenWorld } from './voxel-world-answers';

/** Chunk columns a change compiles inside its command; a larger change goes to the runner. */
export const LAYER_COMPILE_IN_COMMAND_COLUMNS = 16;
/** Rings of chunk columns round the camera the first batch of a run holds (4: a 9 × 9 square, 64 m each way). */
export const LAYER_COMPILE_RING = 4;
/** Chunk columns a later batch holds at most. */
export const LAYER_COMPILE_BATCH_COLUMNS = 64;
/** Milliseconds a later batch gathers at most before it is written. */
export const LAYER_COMPILE_BATCH_MS = 250;

/** What a written batch (or an in-command compile) changed in the world grid. */
export interface LayerCompiled {
  /** The world's revision before the write, and after it. */
  readonly before: number;
  readonly revision: number;
  readonly chunks: Array<readonly [number, number, number]>;
  /** Of `chunks`, those of the sea's rows in the chunk columns the write joined to the sea or cut off from it. */
  readonly sea: ReadonlyArray<readonly [number, number, number]>;
  readonly cells: number;
  readonly parts: number;
  readonly materialSwaps: readonly number[];
  readonly box: CellBox;
  /** Compiled region files written, with their tags. */
  readonly files: ReadonlyArray<{ readonly name: string; readonly etag: string | null }>;
}

/** What the runner asks of the world's owner. */
export interface LayerRunnerHost {
  /** Runs `fn` after the world's queued commands (`holder` names it in a queue trace). */
  queued<T>(w: OpenWorld, fn: () => Promise<T>, holder?: string): Promise<T>;
  /** Writes the world grid's edited chunks and the next manifest as one staged write; the region files' tags. */
  save(w: OpenWorld): { ok: true; tags: Map<string, string | null> } | { ok: false; why: string };
  /** A batch written outside a command: followed as a stroke is and put on the feed. */
  landed(w: OpenWorld, compiled: LayerCompiled): Promise<void>;
  /** Runs a fold job (on a worker thread where there are some). */
  run(task: LayerTask): Promise<LayerResult>;
  /** Jobs the runner keeps in flight at once (the threads it may use). */
  readonly threads: number;
  /** The project's folder (its cache folder is under it). */
  projectDir(projectId: string): string | null;
  /** The splines writing into the world now, in their objects' id order (the spline layer's source). */
  splines(w: OpenWorld): StackSplines;
  /** The project's biomes as a biome layer's fold reads them, by resource id (the biome layers' source). */
  biomes(w: OpenWorld): LayerBiomes;
  /** Where the world's bodies keep their media through a compile (null: it has no body). */
  mediaZones(w: OpenWorld): LayerMediaZones | null;
  /**
   * The media tail over the columns a compile moved (world cells), written into the world grid in memory before the
   * compile's staged write (null: no body met).
   */
  tail(w: OpenWorld, box: CellBox): Promise<MediaTailWrites | null>;
  /** The chunks of the sea's rows in the chunk columns a written compile flipped against the sea's mask (none: no sea, or none flipped). */
  seaFlips(w: OpenWorld, chunks: ReadonlyArray<readonly [number, number, number]>): Array<readonly [number, number, number]>;
}

export interface LayerRunnerOptions {
  /** Bytes of the selected layer's cache a world keeps (default {@link LAYER_CACHE_BUDGET_BYTES}). */
  readonly cacheBudgetBytes?: number;
}

/** Counts of a world's compile since it opened (never timings). */
export interface LayerRunnerStats {
  batches: number;
  /** Columns folded by the runner and by commands. */
  columns: number;
  inCommand: number;
  /** Results dropped because their column changed again while they were folded or waited for their write. */
  stale: number;
  /** Columns folded by the runner's threads and kept for a batch's write. */
  folded: number;
  /** The most jobs in flight at once, and the most cells one job's box held. */
  peakInFlight: number;
  peakHeldCells: number;
  /** Layers folded over all columns, and the columns started from the cache. */
  evaluated: number;
  cacheHits: number;
  cacheRegions: number;
  cacheDropped: number;
  /** Compiled region files made hard links to the base layer's. */
  links: number;
  /** Columns each batch wrote, in order. */
  batchColumns: number[];
  /**
   * Writes of compiled columns that failed (the columns queued again), and why the last run stopped (null: none
   * did): a world whose run stopped compiles no more in this process, and its regions' keys stay behind, so the next
   * open compiles them.
   */
  failedWrites: number;
  stopped: string | null;
  /** Media cells the folds kept from the compiled files (voxel-layer-media.ts). */
  carried: number;
  /** Writes whose moved columns met a body and were followed; writes that moved materials only, no body followed. */
  tailRuns: number;
  tailSkipped: number;
  /** Water bodies followed and the columns (x, z) their fill read, over all tails. */
  tailBodies: number;
  tailColumns: number;
  /** Water bodies a tail wrote whole from their seeds, and the square of every column a tail's fill read (null: none). */
  tailWhole: number;
  tailRead: ColumnSquare | null;
}

/** A column's answer and the change count it was folded at (a later change makes it old). */
interface FoldedColumn {
  readonly r: LayerColumnResult;
  readonly gen: number;
}

interface CacheState {
  readonly layer: number;
  readonly dir: string;
  /** Each cached region's files and bytes, least recently used first. */
  readonly regions: Map<string, { files: string[]; bytes: number; key: string }>;
  readonly queue: FocusQueue<string>;
}

interface WorldRun {
  readonly w: OpenWorld;
  readonly queue: FocusQueue<string>;
  /** Each column's change count: a result folded before a later change is dropped. */
  readonly gen: Map<string, number>;
  /** Columns queued or in flight, by region column: a region's key is written once none is left. */
  readonly outstanding: Map<string, Set<string>>;
  /** Regions whose columns were written since their key was: their key is due. */
  readonly due: Set<string>;
  keys: Map<string, string>;
  keysHash: string | null;
  cache: CacheState | null;
  first: boolean;
  running: Promise<void> | null;
  /** Waiters woken after each batch and when a run ends (`ringSettled`). */
  readonly wake: Array<() => void>;
  stopped: boolean;
  readonly stats: LayerRunnerStats;
  readonly digests: SourceDigests;
}

const emptyStats = (): LayerRunnerStats => ({ batches: 0, columns: 0, inCommand: 0, stale: 0, folded: 0, peakInFlight: 0, peakHeldCells: 0, evaluated: 0, cacheHits: 0, cacheRegions: 0, cacheDropped: 0, links: 0, batchColumns: [], failedWrites: 0, stopped: null, carried: 0, tailRuns: 0, tailSkipped: 0, tailBodies: 0, tailColumns: 0, tailWhole: 0, tailRead: null });

/** A compile's write of the world grid failed: its columns are queued again, the grid in memory as on disk. */
export class LayerCompileWriteFailed extends Error {
  override readonly name = 'LayerCompileWriteFailed';
}

/** A box of no cells (an answer that names its chunks). */
const NO_BOX: CellBox = { minX: 0, minY: 0, minZ: 0, maxX: -1, maxY: -1, maxZ: -1 };

export class LayerCompiler {
  private readonly runs = new Map<string, WorldRun>();
  private readonly budget: number;

  constructor(
    private readonly host: LayerRunnerHost,
    opts: LayerRunnerOptions = {},
  ) {
    this.budget = opts.cacheBudgetBytes ?? LAYER_CACHE_BUDGET_BYTES;
  }

  private stateOf(w: OpenWorld): WorldRun {
    const key = worldKey(w);
    let s = this.runs.get(key);
    if (s === undefined || s.w !== w) {
      if (s !== undefined) s.stopped = true;
      const keys = readCompiledKeys(w.dir);
      s = { w, queue: new FocusQueue(keyXZ, 1), gen: new Map(), outstanding: new Map(), due: new Set(), keys: keys ?? new Map(), keysHash: keys === null ? null : fileHash(join(w.dir, COMPILED_KEYS_FILE)), cache: null, first: true, running: null, wake: [], stopped: false, stats: emptyStats(), digests: new SourceDigests() };
      this.runs.set(key, s);
    }
    return s;
  }

  /** What a job reads of the world. */
  private info(m: VoxelWorldManifest): LayerWorldInfo {
    return { worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint };
  }

  /** The compiled stack (no props row). */
  private layersOf(w: OpenWorld): VoxelLayer[] {
    return compiledLayers(w.manifest.layers ?? []);
  }

  /** The splines a fold reads now: none unless the stack holds a spline layer that is on. */
  private splinesOf(w: OpenWorld): StackSplines {
    return (w.manifest.layers ?? []).some((l) => l.kind === 'spline' && l.on) ? this.host.splines(w) : [];
  }

  /** The biomes a fold reads now: none unless the stack holds a biome layer that is on. */
  private biomesOf(w: OpenWorld): LayerBiomes {
    return (w.manifest.layers ?? []).some((l) => l.kind === 'biome' && l.on) ? this.host.biomes(w) : {};
  }

  private enqueue(s: WorldRun, col: string): void {
    s.gen.set(col, (s.gen.get(col) ?? 0) + 1);
    s.queue.add(col);
    const [cx, cz] = keyXZ(col);
    const r = regionKey(...regionOfColumn(s.w.manifest, cx, cz));
    let set = s.outstanding.get(r);
    if (set === undefined) s.outstanding.set(r, (set = new Set()));
    set.add(col);
  }

  /**
   * A change of the layer at stack place `from` over `boxes` (cells): its dirty columns, its caches dropped
   * where it reaches below the selected layer, then compiled here (at most
   * {@link LAYER_COMPILE_IN_COMMAND_COLUMNS} columns) or queued. Call it inside the world's queue, after the
   * layer's files and the manifest naming them are written.
   */
  async change(w: OpenWorld, from: number, boxes: readonly CellBox[]): Promise<{ compiled: LayerCompiled | null; queued: number }> {
    const s = this.stateOf(w);
    const layers = this.layersOf(w);
    const cols = layerDirtyColumns(layers, from, boxes, w.manifest.edge);
    if (s.cache !== null && from < this.cacheIndex(s, layers)) this.dropCache(s, cols);
    if (cols.size <= LAYER_COMPILE_IN_COMMAND_COLUMNS) {
      for (const c of cols) {
        s.queue.delete(c);
        s.gen.set(c, (s.gen.get(c) ?? 0) + 1);
      }
      const splines = this.splinesOf(w).map((x) => x.definition);
      const biomes = this.biomesOf(w);
      const media = this.host.mediaZones(w);
      const results = [...cols].map((c) => {
        const [cx, cz] = keyXZ(c);
        const r = foldLayerColumn({ kind: 'column', worldDir: w.dir, world: this.info(w.manifest), layers, compiled: this.compiledFilesOf(w, cx, cz), cx, cz, ...this.cacheUse(s, layers, cx, cz), splines, biomes, ...(media !== null ? { media } : {}) });
        this.count(s, r);
        return r;
      });
      s.stats.inCommand += results.length;
      for (const c of cols) {
        const [cx, cz] = keyXZ(c);
        const r = regionKey(...regionOfColumn(w.manifest, cx, cz));
        s.outstanding.get(r)?.delete(c);
        s.due.add(r);
      }
      let compiled: LayerCompiled | null;
      try {
        compiled = await this.write(s, results);
      } catch (e) {
        if (!(e instanceof LayerCompileWriteFailed)) throw e;
        // The columns wait in the queue again: the runner writes them in its next batch.
        this.kick(s);
        return { compiled: null, queued: cols.size };
      }
      this.kick(s);
      return { compiled, queued: 0 };
    }
    for (const c of cols) this.enqueue(s, c);
    this.kick(s);
    return { compiled: null, queued: cols.size };
  }

  /**
   * {@link change} after a layer's files are written, which never throws: a change whose compile in its command fails
   * (a fold that cannot read a file, a write refused) is queued for the runner instead, so the layer edit already on
   * disk keeps its undo step and the grid follows it in a batch (or, once the runner stops, at the next open, by its
   * keys).
   */
  async follow(w: OpenWorld, from: number, boxes: readonly CellBox[]): Promise<{ compiled: LayerCompiled | null; queued: number }> {
    try {
      return await this.change(w, from, boxes);
    } catch {
      const s = this.stateOf(w);
      const cols = layerDirtyColumns(this.layersOf(w), from, boxes, w.manifest.edge);
      for (const c of cols) this.enqueue(s, c);
      this.kick(s);
      return { compiled: null, queued: cols.size };
    }
  }

  /**
   * The keys of every region none of whose columns waits, computed again over the stack as it is now: after a stack
   * change that changes no compiled cell (a layer with no source added, or taken out again), so the next open finds
   * them current instead of compiling the world again. Call it inside the world's queue, after the manifest is written.
   */
  rekey(w: OpenWorld): void {
    if (w.manifest.layers === undefined) return;
    const s = this.stateOf(w);
    for (const r of stackRegions(w.manifest, this.layersOf(w), this.splinesOf(w))) if ((s.outstanding.get(r)?.size ?? 0) === 0) s.due.add(r);
    this.writeKeys(s);
  }

  /**
   * A body's media written into the world grid outside a compile (a water or fog body made, changed or stepped): the
   * columns of `chunks` a compile holds queued or in flight are folded again, so no answer folded from the files
   * before the write lands over it; `all`: every column of `chunks` is folded again (written where it differs).
   */
  mediaWritten(w: OpenWorld, chunks: ReadonlyArray<readonly [number, number, number]>, all = false): void {
    if (w.manifest.layers === undefined) return;
    const s = all ? this.stateOf(w) : this.runs.get(worldKey(w));
    if (s === undefined) return;
    let again = 0;
    for (const col of new Set(chunks.map(([cx, , cz]) => columnKey(cx, cz)))) {
      const [cx, cz] = keyXZ(col);
      if (!all && !(s.outstanding.get(regionKey(...regionOfColumn(w.manifest, cx, cz)))?.has(col) ?? false)) continue;
      this.enqueue(s, col);
      again++;
    }
    if (again > 0) this.kick(s);
  }

  /** The camera the Scene view shows (world cells; null: none): the queue works nearest it first. */
  focus(w: OpenWorld, at: readonly [number, number] | null): void {
    if (w.manifest.layers === undefined) return;
    const s = this.stateOf(w);
    const e = w.manifest.edge;
    const f = at === null ? null : [Math.floor(at[0] / e), Math.floor(at[1] / e)];
    // The ring round the new place goes first again.
    if (s.queue.setFocus(f)) s.first = true;
    if (s.cache !== null) s.cache.queue.setFocus(regionFocus(w.manifest, f));
  }

  /** A world is about to be answered as open: the files its keys are made of are read ahead of {@link opened}, in turns. */
  async opening(w: OpenWorld, turns: ReadTurns): Promise<void> {
    if (w.manifest.layers !== undefined) await this.stateOf(w).digests.readAhead(w.dir, this.layersOf(w), turns);
  }

  /**
   * A world opened: each region column whose compiled key does not match its stack now is queued again (a compile
   * cut short by a restart, or files changed by someone else). A world without layers has nothing to compile.
   */
  opened(w: OpenWorld): number {
    if (w.manifest.layers === undefined) return 0;
    const s = this.stateOf(w);
    const layers = this.layersOf(w);
    const splines = this.splinesOf(w);
    const biomes = this.biomesOf(w);
    let n = 0;
    for (const r of stackRegions(w.manifest, layers, splines)) {
      const [rx, rz] = keyXZ(r);
      const key = regionColumnKey(w.dir, w.manifest, layers, rx, rz, s.digests, splines, biomes);
      const files = regionColumnFiles(w.manifest.layout, w.manifest.regions, rx, rz);
      if (files.length > 0 && files.every((f) => s.keys.get(f) === key)) continue;
      for (const c of regionColumns(w.manifest, rx, rz)) this.enqueue(s, c);
      n++;
    }
    this.kick(s);
    return n;
  }

  /**
   * Biome resources of the project changed (made, their rules or depth changed, or deleted): each region column whose
   * key moved (it reads one of them: its biome grid files in reach list it in their headers) is queued, and the
   * selected layer's cache goes there; no other region is touched. Returns the region columns queued. A world whose
   * biome layers name none of `biomeIds` is left alone.
   */
  biomesChanged(w: OpenWorld, biomeIds: readonly string[]): number {
    const stack = w.manifest.layers;
    if (stack === undefined || !stack.some((l) => l.kind === 'biome' && l.on && l.settings.biomes.some((e) => biomeIds.includes(e.biome)))) return 0;
    const s = this.stateOf(w);
    const layers = this.layersOf(w);
    const splines = this.splinesOf(w);
    const biomes = this.biomesOf(w);
    let n = 0;
    for (const r of stackRegions(w.manifest, layers, splines)) {
      const [rx, rz] = keyXZ(r);
      const files = regionColumnFiles(w.manifest.layout, w.manifest.regions, rx, rz);
      // A region with no compiled file holds no ground a biome could paint.
      if (files.length === 0) continue;
      const key = regionColumnKey(w.dir, w.manifest, layers, rx, rz, s.digests, splines, biomes);
      if (files.every((f) => s.keys.get(f) === key)) continue;
      for (const c of regionColumns(w.manifest, rx, rz)) this.enqueue(s, c);
      n++;
    }
    const c = s.cache;
    if (c !== null) {
      const below = layers.slice(0, this.cacheIndex(s, layers));
      const stale = new Set<string>();
      for (const [r, held] of c.regions) if (held.key !== regionColumnKey(w.dir, w.manifest, below, ...keyXZ(r), s.digests, splines, biomes)) stale.add(r);
      if (stale.size > 0) this.dropCache(s, new Set([...stale].map((r) => regionColumns(w.manifest, ...keyXZ(r))[0]!)));
    }
    this.kick(s);
    return n;
  }

  /**
   * The layer whose cache below it the world keeps (null: none): every other layer's cache of the world goes, and
   * the regions of the world are queued to be cached, nearest the camera first, while no column waits.
   */
  select(w: OpenWorld, layerId: number | null): void {
    const s = this.stateOf(w);
    const projectDir = this.host.projectDir(w.projectId);
    if (projectDir === null) return;
    const root = join(projectDir, ...LAYER_CACHE_SEGMENTS, w.name);
    const layers = this.layersOf(w);
    const index = layerId === null ? -1 : layers.findIndex((l) => l.id === layerId);
    if (existsSync(root)) for (const d of readdirSync(root)) if (index <= 0 || d !== String(layerId)) rmSync(join(root, d), { recursive: true, force: true });
    if (index <= 0) {
      s.cache = null;
      return;
    }
    const dir = layerCacheDir(projectDir, w.name, layerId!);
    const cache: CacheState = { layer: layerId!, dir, regions: new Map(), queue: new FocusQueue(keyXZ, 1) };
    // What an earlier run cached stays where its key still holds.
    const kept = readLayerCacheKeys(projectDir, w.name, layerId!) ?? new Map<string, string>();
    const below = layers.slice(0, index);
    const splines = this.splinesOf(w);
    const biomes = this.biomesOf(w);
    const byRegion = new Map<string, string[]>();
    for (const name of kept.keys()) {
      const at = parseRegionFileName(w.manifest.layout, name);
      if (at === null) continue;
      const r = regionKey(at.rx, at.rz);
      byRegion.set(r, [...(byRegion.get(r) ?? []), name]);
    }
    for (const [r, files] of byRegion) {
      const [rx, rz] = keyXZ(r);
      const key = regionColumnKey(w.dir, w.manifest, below, rx, rz, s.digests, splines, biomes);
      if (files.every((f) => kept.get(f) === key && existsSync(join(dir, f)))) cache.regions.set(r, { files, bytes: files.reduce((n, f) => n + statSync(join(dir, f)).size, 0), key });
    }
    cache.queue.setFocus(regionFocus(w.manifest, s.queue.focus));
    for (const r of stackRegions(w.manifest, below, splines)) if (!cache.regions.has(r)) cache.queue.add(r);
    s.cache = cache;
    this.saveCacheKeys(s);
    this.kick(s);
  }

  /** Resolves once the world's queue is empty and every batch written (its keys too). */
  async settled(w: OpenWorld): Promise<void> {
    const s = this.runs.get(worldKey(w));
    while (s !== undefined && s.running !== null) await s.running;
  }

  /**
   * Resolves once no column of the ring round the focus ({@link LAYER_COMPILE_RING} columns each way) waits or is
   * in flight: what a Play starting there reads first. A batch's media tail goes out in its own write, so the ring's
   * bodies are followed by then. With no focus there is no start ring known, and it waits for the whole compile.
   * Answers what is still waiting elsewhere.
   */
  async ringSettled(w: OpenWorld): Promise<{ columns: number; regions: number }> {
    const s = this.runs.get(worldKey(w));
    if (s === undefined) return { columns: 0, regions: 0 };
    if (s.queue.focus === null) await this.settled(w);
    while (s.running !== null && this.ringPending(s) > 0) await new Promise<void>((r) => s.wake.push(r));
    return this.pending(w);
  }

  /** Columns of the ring round a world's focus still waiting or in flight (none without a focus or a compile). */
  ringPendingOf(w: OpenWorld): number {
    const s = this.runs.get(worldKey(w));
    return s === undefined ? 0 : this.ringPending(s);
  }

  /** Columns of the ring round the focus still waiting or in flight (none without a focus). */
  private ringPending(s: WorldRun): number {
    const f = s.queue.focus;
    if (f === null) return 0;
    const [fx = 0, fz = 0] = f;
    let n = 0;
    for (const set of s.outstanding.values())
      for (const col of set) {
        const [cx, cz] = keyXZ(col);
        if (Math.max(Math.abs(cx - fx), Math.abs(cz - fz)) <= LAYER_COMPILE_RING) n++;
      }
    return n;
  }

  private wakeAll(s: WorldRun): void {
    for (const r of s.wake.splice(0)) r();
  }

  /** Columns waiting or in flight, and regions whose key is not written yet. */
  pending(w: OpenWorld): { columns: number; regions: number } {
    const s = this.runs.get(worldKey(w));
    if (s === undefined) return { columns: 0, regions: 0 };
    let columns = 0;
    let regions = 0;
    for (const set of s.outstanding.values()) {
      columns += set.size;
      if (set.size > 0) regions++;
    }
    return { columns, regions };
  }

  /** A copy of a world's counts since its runner started (null: none yet). */
  stats(w: OpenWorld): LayerRunnerStats | null {
    const s = this.runs.get(worldKey(w))?.stats;
    return s === undefined ? null : { ...s, batchColumns: [...s.batchColumns], tailRead: s.tailRead === null ? null : { ...s.tailRead } };
  }

  /** Stops a world's runner (its world closed): nothing more is folded or written for it. */
  stop(key: string): void {
    const s = this.runs.get(key);
    if (s === undefined) return;
    s.stopped = true;
    this.runs.delete(key);
  }

  /** Stops the runners of a project's worlds (or of every world): its worlds were closed. */
  stopProject(projectId?: string): void {
    for (const [key, s] of [...this.runs]) {
      if (projectId !== undefined && s.w.projectId !== projectId) continue;
      s.stopped = true;
      this.runs.delete(key);
    }
  }

  private cacheIndex(s: WorldRun, layers: readonly VoxelLayer[]): number {
    return s.cache === null ? -1 : layers.findIndex((l) => l.id === s.cache!.layer);
  }

  /** The cache a column job may start from: the selected layer's, where it holds the column's region. */
  private cacheUse(s: WorldRun, layers: readonly VoxelLayer[], cx: number, cz: number): { cache?: { dir: string; index: number; files: string[] } } {
    const c = s.cache;
    if (c === null) return {};
    const index = this.cacheIndex(s, layers);
    const r = regionKey(...regionOfColumn(s.w.manifest, cx, cz));
    const held = c.regions.get(r);
    if (index <= 0 || held === undefined) return {};
    // Used: the region is the most recently used.
    c.regions.delete(r);
    c.regions.set(r, held);
    return { cache: { dir: c.dir, index, files: held.files } };
  }

  /** The cache's regions a change below the selected layer reaches go (and are made again later). */
  private dropCache(s: WorldRun, cols: ReadonlySet<string>): void {
    const c = s.cache!;
    const regions = new Set([...cols].map((k) => regionKey(...regionOfColumn(s.w.manifest, ...keyXZ(k)))));
    for (const r of regions) {
      const held = c.regions.get(r);
      if (held !== undefined) {
        for (const f of held.files) rmSync(join(c.dir, f), { force: true });
        c.regions.delete(r);
        s.stats.cacheDropped++;
      }
      c.queue.add(r);
    }
    this.saveCacheKeys(s);
  }

  private saveCacheKeys(s: WorldRun): void {
    const c = s.cache;
    const projectDir = this.host.projectDir(s.w.projectId);
    if (c === null || projectDir === null) return;
    const keys = new Map<string, string>();
    for (const held of c.regions.values()) for (const f of held.files) keys.set(f, held.key);
    writeLayerCacheKeys(projectDir, s.w.name, c.layer, keys);
  }

  private compiledFilesOf(w: OpenWorld, cx: number, cz: number): string[] {
    const [rx, rz] = regionOfColumn(w.manifest, cx, cz);
    return regionColumnFiles(w.manifest.layout, w.manifest.regions, rx, rz);
  }

  private count(s: WorldRun, r: LayerColumnResult): void {
    s.stats.columns++;
    s.stats.evaluated += r.evaluated;
    if (r.cached) s.stats.cacheHits++;
    s.stats.peakHeldCells = Math.max(s.stats.peakHeldCells, r.heldCells);
    s.stats.carried += r.carried;
  }

  private kick(s: WorldRun): void {
    if (s.running !== null || s.stopped || s.stats.stopped !== null) return;
    if (s.queue.size === 0 && (s.cache?.queue.size ?? 0) === 0 && s.due.size === 0) return;
    // A run that cannot write stops here: its columns stay outstanding and their regions' keys behind (the next open compiles them).
    const run = this.loop(s).catch((e: unknown) => {
      s.stats.stopped = e instanceof Error ? e.message : String(e);
    });
    s.running = run.finally(() => {
      s.running = null;
      this.wakeAll(s);
      // A change queued while the last batch was written starts the next run.
      if (!s.stopped && (s.queue.size > 0 || (s.cache?.queue.size ?? 0) > 0)) this.kick(s);
    });
  }

  /**
   * Batches until the queue is empty; then the selected layer's cache, a region at a time while nothing else waits.
   * The next batch is folded while the one before waits for the world's queue and is written, so the threads stay
   * busy through a write; batches are written one at a time, in the order they were folded.
   */
  private async loop(s: WorldRun): Promise<void> {
    let writing: Promise<void> | null = null;
    let failed: { readonly e: unknown } | null = null;
    const written = async (): Promise<void> => {
      if (writing !== null) await writing;
      writing = null;
      if (failed !== null) throw failed.e;
    };
    try {
      while (!s.stopped) {
        if (s.queue.size > 0) {
          const done = await this.fold(s);
          await written();
          if (s.stopped) return;
          // Kept with a handler at once: a write that fails is thrown at the next batch, or when the queue is empty.
          writing = this.writeBatch(s, done).then(
            () => this.wakeAll(s),
            (e: unknown) => void (failed = { e }),
          );
          continue;
        }
        if (writing !== null) {
          // The last batch's write may queue columns again (a body's media written beside them): seen before settling.
          await written();
          continue;
        }
        // Settled: the keys still due (none of whose columns waits any more).
        if (s.due.size > 0) await this.host.queued(s.w, () => Promise.resolve(this.writeKeys(s)), 'compile-keys');
        if (s.stopped || s.queue.size > 0) continue;
        if (s.cache !== null && s.cache.queue.size > 0) {
          await this.cacheRegion(s);
          continue;
        }
        return;
      }
    } finally {
      // A run stopped while a batch was written ends after it.
      await (writing as Promise<void> | null);
    }
  }

  /**
   * One batch's columns folded on the threads, nearest the focus first: the ring round the camera for a run's first
   * batch, then {@link LAYER_COMPILE_BATCH_COLUMNS} columns or {@link LAYER_COMPILE_BATCH_MS}, whichever first. Each
   * answer keeps the column's change count it was folded at.
   */
  private async fold(s: WorldRun): Promise<FoldedColumn[]> {
    const w = s.w;
    const first = s.first;
    s.first = false;
    const cap = first ? (2 * LAYER_COMPILE_RING + 1) ** 2 : LAYER_COMPILE_BATCH_COLUMNS;
    const t0 = performance.now();
    const inFlight = new Map<string, Promise<{ col: string; gen: number; r: LayerResult }>>();
    const done: FoldedColumn[] = [];
    let taken = 0;
    let splines: LayerColumnTask['splines'];
    let biomes: LayerBiomes | undefined;
    let media: LayerMediaZones | null | undefined;
    for (;;) {
      const timeUp = !first && performance.now() - t0 >= LAYER_COMPILE_BATCH_MS;
      // The focus moved since this batch began (`first` set again): the batch ends with what it took, and the next
      // begins with the ring round the new place.
      while (!s.stopped && !s.first && !timeUp && inFlight.size < this.host.threads && taken < cap && s.queue.size > 0) {
        if (first && s.queue.focus !== null && (s.queue.nearestRing() ?? 0) > LAYER_COMPILE_RING) break;
        const col = s.queue.take()!;
        const [cx, cz] = keyXZ(col);
        const layers = this.layersOf(w);
        const gen = s.gen.get(col) ?? 0;
        splines ??= this.splinesOf(w).map((x) => x.definition);
        biomes ??= this.biomesOf(w);
        if (media === undefined) media = this.host.mediaZones(w);
        const task: LayerTask = { kind: 'column', worldDir: w.dir, world: this.info(w.manifest), layers, compiled: this.compiledFilesOf(w, cx, cz), cx, cz, ...this.cacheUse(s, layers, cx, cz), splines, biomes, ...(media !== null ? { media } : {}) };
        inFlight.set(col, this.host.run(task).then((r) => ({ col, gen, r })));
        taken++;
        s.stats.peakInFlight = Math.max(s.stats.peakInFlight, inFlight.size);
      }
      if (inFlight.size === 0) break;
      const got = await Promise.race(inFlight.values());
      inFlight.delete(got.col);
      if (got.r.kind !== 'column') continue;
      this.count(s, got.r);
      // Changed again while it was folded: the column is queued again and this answer is old.
      if ((s.gen.get(got.col) ?? 0) !== got.gen || s.queue.has(got.col)) {
        s.stats.stale++;
        continue;
      }
      done.push({ r: got.r, gen: got.gen });
    }
    s.stats.folded += done.length;
    return done;
  }

  /** A folded batch written in the world's queue, then answered on the feed and followed. */
  private async writeBatch(s: WorldRun, done: readonly FoldedColumn[]): Promise<void> {
    const w = s.w;
    const compiled = await this.host.queued(
      w,
      async () => {
        if (s.stopped) return null;
        // A column changed since it was folded (compiled by a command, reached by a body's write, or queued again and
        // perhaps folding in the next batch) is written from its later answer: this one is old.
        const fresh: LayerColumnResult[] = [];
        for (const d of done) {
          const col = columnKey(d.r.cx, d.r.cz);
          if ((s.gen.get(col) ?? 0) !== d.gen || s.queue.has(col)) {
            s.stats.stale++;
            continue;
          }
          fresh.push(d.r);
          const reg = regionKey(...regionOfColumn(w.manifest, d.r.cx, d.r.cz));
          s.outstanding.get(reg)?.delete(col);
          s.due.add(reg);
        }
        s.stats.batches++;
        s.stats.batchColumns.push(fresh.length);
        return this.write(s, fresh);
      },
      'compile-batch',
    );
    if (compiled !== null && compiled.chunks.length > 0) await this.host.landed(w, compiled);
  }

  /**
   * Puts folded columns into the world grid and writes them as one staged write, then the keys of the regions none of
   * whose columns wait any more (after their region files), and their links. Runs in the world's queue. The chunks go
   * into the region files as the threads packed them, so a batch costs this thread the files' writing: a file is
   * loaded only where a body's media are followed through its cells.
   */
  private async write(s: WorldRun, results: readonly LayerColumnResult[]): Promise<LayerCompiled | null> {
    const w = s.w;
    const chunks: Array<readonly [number, number, number]> = [];
    for (const r of results) for (const c of r.chunks) chunks.push([r.cx, c.cy, r.cz]);
    const media = this.host.mediaZones(w) !== null;
    if (media) await w.world.ensure(chunks.map(([cx, cy, cz]) => ({ cx, cy, cz })));
    let cells = 0;
    let parts = 0;
    const swaps = new Set<number>();
    const e = w.manifest.edge;
    // What puts memory back if the write fails.
    const before: ChunkUndo[] = [];
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const r of results) {
      cells += r.cells;
      parts |= r.parts;
      for (const sw of r.materialSwaps) swaps.add(sw);
      for (const c of r.chunks) {
        const was = w.world.putPacked({ cx: r.cx, cy: c.cy, cz: r.cz }, c.entry, media);
        if (was !== null) before.push(was);
        const at = [r.cx, c.cy, r.cz];
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a]!, at[a]! * e);
          hi[a] = Math.max(hi[a]!, at[a]! * e + e - 1);
        }
      }
    }
    // The media tail over the columns whose stack cells moved (a change of materials alone moved none), in the same write.
    const moved = media ? mediaBox(results, e) : null;
    let tail: MediaTailWrites | null = null;
    if (moved !== null) {
      tail = await this.host.tail(w, moved);
      if (tail !== null) {
        s.stats.tailRuns++;
        s.stats.tailBodies += tail.water;
        s.stats.tailColumns += tail.columns;
        s.stats.tailWhole += tail.whole;
        const r = tail.read;
        const was = s.stats.tailRead;
        if (r !== null) s.stats.tailRead = was === null ? { ...r } : { minX: Math.min(was.minX, r.minX), maxX: Math.max(was.maxX, r.maxX), minZ: Math.min(was.minZ, r.minZ), maxZ: Math.max(was.maxZ, r.maxZ) };
        cells += tail.cells;
        parts |= tail.parts;
        for (const sw of tail.materialSwaps) swaps.add(sw);
        const have = new Set(chunks.map((c) => c.join(',')));
        for (const c of tail.chunks) if (!have.has(c.join(','))) chunks.push(c);
        if (tail.box !== null) {
          lo[0] = Math.min(lo[0]!, tail.box.minX);
          lo[1] = Math.min(lo[1]!, tail.box.minY);
          lo[2] = Math.min(lo[2]!, tail.box.minZ);
          hi[0] = Math.max(hi[0]!, tail.box.maxX);
          hi[1] = Math.max(hi[1]!, tail.box.maxY);
          hi[2] = Math.max(hi[2]!, tail.box.maxZ);
        }
      }
    } else if (media && results.some((r) => r.chunks.length > 0)) s.stats.tailSkipped++;
    let tags = new Map<string, string | null>();
    let sea: LayerCompiled['sea'] = [];
    const revisionBefore = w.manifest.revision;
    if (chunks.length > 0) {
      const saved = this.host.save(w);
      if (!saved.ok) {
        // The grid in memory goes back to what its files hold, and the columns wait again: a later batch writes them.
        if (tail !== null) w.world.undo([...tail.record]);
        w.world.dropPacked(chunks.map(([cx, cy, cz]) => ({ cx, cy, cz })));
        w.world.undo(before);
        s.stats.failedWrites++;
        for (const r of results) this.enqueue(s, columnKey(r.cx, r.cz));
        w.world.trim();
        throw new LayerCompileWriteFailed(`voxel world ${w.name}: the compile's write failed: ${saved.why}`);
      }
      w.world.trim();
      tags = saved.tags;
      if (tail !== null) this.refoldTaken(s, tail.chunks, results);
      // A compile that joins a basin to the sea (or cuts one off) moves the sea's cells in the columns it flipped: named with it.
      const have = new Set(chunks.map((c) => c.join(',')));
      sea = this.host.seaFlips(w, chunks);
      for (const c of sea) if (!have.has(c.join(','))) chunks.push(c);
    }
    this.writeKeys(s);
    if (chunks.length === 0) return null;
    const box: CellBox = { minX: lo[0]!, minY: lo[1]!, minZ: lo[2]!, maxX: hi[0]!, maxY: hi[1]!, maxZ: hi[2]! };
    return { before: revisionBefore, revision: w.manifest.revision, chunks, sea, cells, parts, materialSwaps: [...swaps].sort((a, b) => a - b), box: chunks.length === 0 ? NO_BOX : box, files: [...tags].map(([name, etag]) => ({ name, etag })) };
  }

  /**
   * A media tail wrote into chunk columns outside the write's own: those already taken from the queue (being folded,
   * or folded and waiting for their batch's write) were folded from the files before it, so they are queued again and
   * folded from the files as written (their media carried).
   */
  private refoldTaken(s: WorldRun, chunks: ReadonlyArray<readonly [number, number, number]>, results: readonly LayerColumnResult[]): void {
    const own = new Set(results.map((r) => columnKey(r.cx, r.cz)));
    for (const col of new Set(chunks.map(([cx, , cz]) => columnKey(cx, cz)))) {
      if (own.has(col) || s.queue.has(col)) continue;
      const [cx, cz] = keyXZ(col);
      if (s.outstanding.get(regionKey(...regionOfColumn(s.w.manifest, cx, cz)))?.has(col) ?? false) this.enqueue(s, col);
    }
  }

  /** The keys of the regions due whose columns all landed, written after their files; their unchanged files linked to the base's. */
  private writeKeys(s: WorldRun): void {
    const w = s.w;
    const layers = this.layersOf(w);
    let splines: StackSplines | undefined;
    let biomes: LayerBiomes | undefined;
    let changed = false;
    for (const r of [...s.due]) {
      if ((s.outstanding.get(r)?.size ?? 0) > 0) continue;
      s.due.delete(r);
      s.outstanding.delete(r);
      const [rx, rz] = keyXZ(r);
      splines ??= this.splinesOf(w);
      biomes ??= this.biomesOf(w);
      const key = regionColumnKey(w.dir, w.manifest, layers, rx, rz, s.digests, splines, biomes);
      const files = regionColumnFiles(w.manifest.layout, w.manifest.regions, rx, rz);
      for (const [name] of [...s.keys].filter(([n]) => {
        const at = parseRegionFileName(w.manifest.layout, n);
        return at !== null && at.rx === rx && at.rz === rz && !files.includes(n);
      }))
        s.keys.delete(name);
      for (const f of files) {
        if (s.keys.get(f) !== key) changed = true;
        s.keys.set(f, key);
        if (this.link(s, f)) s.stats.links++;
      }
    }
    if (changed) s.keysHash = writeCompiledKeys(w.dir, s.keys, s.keysHash);
  }

  /** A compiled region file whose bytes equal the base layer's file of that name becomes a link to it (one blob in git). */
  private link(s: WorldRun, name: string): boolean {
    const w = s.w;
    const base = w.manifest.layers?.[0];
    if (base === undefined || !base.files.includes(name)) return false;
    const compiledPath = join(w.dir, gridFolder(WORLD_GRID_ID), name);
    const basePath = join(w.dir, layerFolder(base.id), name);
    const own = w.world.files.get(name)?.hash;
    if (own == null || s.digests.digest(basePath) !== own) return false;
    if (statSync(compiledPath).ino === statSync(basePath).ino) return false;
    const tmp = join(w.dir, gridFolder(WORLD_GRID_ID), `.${name}.link-${process.pid}`);
    rmSync(tmp, { force: true });
    linkSync(basePath, tmp);
    renameSync(tmp, compiledPath);
    w.stamps.set(compiledPath, fileStamp(compiledPath));
    return true;
  }

  /** The nearest uncached region folded below the selected layer and kept, within the budget. */
  private async cacheRegion(s: WorldRun): Promise<void> {
    const c = s.cache!;
    const r = c.queue.take()!;
    if (c.regions.has(r)) return;
    let total = 0;
    for (const held of c.regions.values()) total += held.bytes;
    // Full: what is cached stays (a region farther from the camera than every cached one is not worth a nearer one).
    if (total >= this.budget) {
      c.queue.clear();
      return;
    }
    const w = s.w;
    const layers = this.layersOf(w);
    const index = this.cacheIndex(s, layers);
    if (index <= 0) return;
    const [rx, rz] = keyXZ(r);
    const splines = this.splinesOf(w);
    const biomes = this.biomesOf(w);
    const key = regionColumnKey(w.dir, w.manifest, layers.slice(0, index), rx, rz, s.digests, splines, biomes);
    mkdirSync(c.dir, { recursive: true });
    const made = await this.host.run({ kind: 'cache', worldDir: w.dir, world: this.info(w.manifest), layers, rx, rz, dir: c.dir, index, splines: splines.map((x) => x.definition), biomes });
    if (made.kind !== 'cache' || s.cache !== c || s.stopped) return;
    s.stats.cacheRegions++;
    s.stats.peakHeldCells = Math.max(s.stats.peakHeldCells, made.heldCells);
    s.stats.evaluated += made.evaluated;
    c.regions.set(r, { files: made.files.map((f) => f.name), bytes: made.files.reduce((n, f) => n + f.bytes, 0), key });
    // Over the budget: the least recently used regions go.
    total += made.files.reduce((n, f) => n + f.bytes, 0);
    for (const [k, held] of c.regions) {
      if (total <= this.budget || k === r) break;
      for (const f of held.files) rmSync(join(c.dir, f), { force: true });
      c.regions.delete(k);
      total -= held.bytes;
      s.stats.cacheDropped++;
    }
    this.saveCacheKeys(s);
  }
}

/**
 * The cells of the columns whose stack cells moved in more than their materials (their written rows; null: none): what
 * the media tail follows. A column changed only in materials or wetness keeps its media as the fold carried them.
 */
function mediaBox(results: readonly LayerColumnResult[], e: number): CellBox | null {
  let b: CellBox | null = null;
  for (const r of results) {
    if (r.chunks.length === 0 || (r.parts & ~DERIVED_PART.shader) === 0) continue;
    const ys = r.chunks.map((c) => c.cy);
    const c: CellBox = { minX: r.cx * e, maxX: r.cx * e + e - 1, minZ: r.cz * e, maxZ: r.cz * e + e - 1, minY: Math.min(...ys) * e, maxY: Math.max(...ys) * e + e - 1 };
    b = b === null ? c : { minX: Math.min(b.minX, c.minX), minY: Math.min(b.minY, c.minY), minZ: Math.min(b.minZ, c.minZ), maxX: Math.max(b.maxX, c.maxX), maxY: Math.max(b.maxY, c.maxY), maxZ: Math.max(b.maxZ, c.maxZ) };
  }
  return b;
}

/** A focus in chunk columns as region columns (the cache's queue works by region). */
function regionFocus(m: VoxelWorldManifest, f: readonly number[] | null): number[] | null {
  const side = chunksPerRegionSide(chunkGrid(m.edge), m.footprint);
  return f === null ? null : [Math.floor(f[0]! / side), Math.floor(f[1]! / side)];
}

/** A file's digest as its keys' `expect` (null: absent). */
function fileHash(path: string): string | null {
  return existsSync(path) ? new SourceDigests().digest(path) : null;
}
