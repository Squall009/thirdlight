/**
 * The voxel streamer: keeps the chunks around a focus point loaded in one
 * world store, within one memory budget, with the per-cell work in workers.
 *
 * Each {@link VoxelStreamer.update} (one call a frame, or less) plans and
 * returns; reads and jobs finish later and land in the store when they do:
 * - chunks past the unload bounds are dropped (a dirty one stays until it
 *   is saved), loads for them are cancelled, queued loads are re-ordered by
 *   the new distances;
 * - over budget, the farthest clean chunks are evicted (least recently
 *   wanted first among equals) and loading stops short of them until there
 *   is room again;
 * - missing chunks inside the load bounds (of the focus, and of a point a
 *   second ahead along its motion) are read from the source in batches of
 *   whole columns, nearest that lead point first (stream-reads.ts); stored
 *   ones wait for room in the pool (back-pressure) before they are decoded;
 *   absent and uniform chunks land at once, stored ones go to a worker
 *   (`load`);
 * - with derive on, a chunk whose neighbours within R are all known gets a
 *   `derive` job (the placeholder for meshing and its kin) with its apron;
 * - with assembly rules, the chunk tree's coarser levels are built from
 *   the resident chunks and derived within their rings, after all level-0
 *   work (stream-mips.ts);
 * - bodies get their ground on a path of their own (stream-collision.ts):
 *   collision-only derives round the collision foci its host names, ahead
 *   of the drawing work;
 * - faster than {@link STREAM_DETAIL_SPEED} level 0 is held back: the
 *   levels drawn leave it out, no streaming level-0 derive goes out and
 *   those waiting in the pool are cancelled; once the speed has stayed
 *   down, they are derived nearest the focus first and drawn.
 *
 * Every job carries a tracker id and the input stamps it read; a result
 * whose chunk was edited, reloaded or had a neighbour within R change
 * meanwhile is refused, and a reply for a cancelled or timed-out job is
 * ignored. Edits (on the main thread, or as `edit` jobs) bump the edited
 * chunks and invalidate every chunk within R of the edit, whose derived
 * results are then rebuilt in the `edit` lane.
 *
 * A map eye ({@link VoxelStreamer.setMap}: a camera high over the world, the
 * editor's world map) lets the near field go: while it is set no chunk is
 * read, every chunk held is dropped, and the far field is selected from that
 * eye with no near ring to leave to, so only far nodes are drawn and the
 * nodes are as coarse as the eye's distance makes them. Cleared, the focus
 * is planned again from nothing, as after a jump.
 *
 * When another writer changed the source (a backend applied an edit command
 * and saved it), {@link VoxelStreamer.refresh} reads the chunks it names
 * again: a resident chunk keeps its content until the new one lands, then
 * swaps it and everything within R is rebuilt in the `edit` lane.
 *
 * The store holds the chunks as the world's files hold them (the base) and
 * is never written by an edit: runtime edits go to the streamer's
 * {@link VoxelOverlay}, and everything read from the world (`voxelAt`, the
 * payloads and aprons of derive jobs, edits run in workers) is the overlay
 * laid over the base. Overrides are not chunk content: they stay when their
 * chunk unloads, apply again when it loads, count against the budget and are
 * never evicted; a save keeps the fields the game marks saved
 * ({@link VoxelStreamer.saveChunks}). An edited chunk is therefore never
 * dirty (nothing of it is to be written back) and unloads like any other.
 * A restored save goes into the overlay too ({@link VoxelStreamer.restoreSave}):
 * its entries for chunks not loaded wait and land in the overlay with their
 * chunk, so the base always stays what the files hold and a later save's
 * base hashes are of the shipped chunks.
 */
import { frameSliceMs } from '@thirdlight/shared';

import { StreamDetail } from './stream-detail';
import { CollisionDerives, type CollisionEvent } from './stream-collision';
import { CollisionPasses } from './collision-pass';
import { copyCoverage, countGround, emptyCoverage, type GroundCoverage, type GroundQuery } from './stream-coverage';
import { checkRadius } from './apron';
import type { JoinedChunk, JoinedDraw, JoinTimes } from './chunk-join';
import type { SectionCollision } from './derived-collision';
import { jobRadius, type AssemblyRuleSet } from './assembly';
import { ALL_DERIVED_PARTS, DEFAULT_SAVED_FIELDS, DERIVED_PART, MATERIAL_AIR, type VoxelRecord } from './record';
import { payloadTransfer } from './chunk-wire';
import type { PieceTable } from './piece-table';
import { StreamPieces } from './stream-pieces';
import { StreamFlow } from './stream-flow';
import type { CellWrites } from './water/body';
import type { FlowField } from './water/flow';
import { writeCells } from './water/write-cells';
import type { ReliefRing, ReliefRingSettings } from './relief-ring';
import { StreamRelief, type ReliefEvent } from './stream-relief';
import { quietReach as quietReachOf } from './stream-quiet';
import { chunkInWorld, chunkKey, chunkKeyOrNone, DEFAULT_SECTION_EDGE, type CellGrid, type ChunkCoord, type ChunkGrid, type SectionEdge } from './coords';
import { createDenseChunk } from './dense-chunk';
import { DirtyTracker } from './dirty-tracker';
import type { ChunkBox } from './grid-place';
import type { CollisionRingBounds } from './collision-ring';
import { applyEdit, editBounds, editChunks, EditRefused, type ChunkUndo, type EditOutcome } from './edit-apply';
import type { VoxelEditCommand } from './edit-command';
import { createWorldStore, type PaletteStore } from './palette-store';
import type { ChunkSource } from './region-source';
import type { MismatchChoice, SaveChunk } from './save-file';
import { stampShapeHash, type StampShape } from './stamp-shape';
import type { CellBox } from './stroke';
import type { DeriveOutput, EditInput, EditOutput } from './stream-job';
import { StreamMips, type MipEvent } from './stream-mips';
import type { LevelEvent } from './stream-lod';
import type { SeamEvent } from './stream-seams';
import type { LevelRings } from './lod-select';
import { geometryParts, SectionDerives, type DeriveView, type SectionEvent } from './stream-sections';
import { motionDistance2, readOrder, STREAM_PREFETCH_SECONDS, StreamReadPlan } from './stream-reads';
import { checkRing, chunkDistance2, DEFAULT_LEVEL_RINGS, DEFAULT_STREAM_RING, mipRingsFor, type Focus, type MipRing, type StreamRing } from './stream-ring';
import { chunkUndos, decodeUndoRecord } from './undo-store';
import { FarField, type FarFieldOptions } from './far-field';
import type { FarFineHost } from './far-fine';
import { StreamReadReach } from './stream-read-reach';
import { OverlayMerge, PendingRestore, readBaseChunks } from './stream-overlay';
import { VoxelOverlay } from './voxel-overlay';
import { SampleRing, type WorkerPool } from './worker-pool';
import { inBox, jobRef, laneOf, loadRoom, partBytes, refreshDropped, StreamSource, type HeldRead, type RefreshEdit, type StreamChunk } from './stream-source';

export interface VoxelStreamerOptions {
  /**
   * The world store chunks stream into (createWorldStore): the base, as the
   * world's files hold it; runtime edits never write it.
   */
  readonly store: PaletteStore;
  /** Which grid this streamer serves (0: the world grid). */
  readonly gridId?: number;
  /**
   * The only chunks it reads (a structure grid's: the chunks its files hold with a margin round them; absent: any in
   * the load ring). A chunk outside is never asked of the source.
   */
  readonly extent?: ChunkBox | null;
  readonly source: ChunkSource;
  readonly pool: WorkerPool;
  /** Shared with saves (one id space for jobs and saves); a new one when absent. */
  readonly tracker?: DirtyTracker;
  readonly ring?: StreamRing;
  /** The memory budget in bytes (VOXEL_STREAM_BUDGET_BYTES[tier]). */
  readonly budgetBytes: number;
  /** The rules' dependency radius R in cells (aprons and invalidation). */
  readonly dependencyRadius: number;
  /** Run the derive placeholder on loaded chunks (or, with `rules`, the assembly derive). */
  readonly derive?: boolean;
  /**
   * Derive with these assembly rules (derive-assembly.ts) instead of the
   * placeholder; the dependency radius must then be their job radius
   * (rule radius + consumer reach), and absent chunks next to non-air ones
   * are derived too (their cells can stand on a neighbour's ground).
   */
  readonly rules?: AssemblyRuleSet;
  /** Chunks per source read (default 64; a batch ends with a whole column, see stream-reads.ts). */
  readonly readBatch?: number;
  /** Source reads in flight at once (default `DEFAULT_STREAM_READS`, stream-reads.ts). */
  readonly maxReads?: number;
  /**
   * Seconds of the focus's motion read ahead (default
   * {@link STREAM_PREFETCH_SECONDS}; 0: the ring around the focus only).
   * The lead is capped at the near radius.
   */
  readonly prefetchSeconds?: number;
  /** Level 0 held back whatever the focus's speed, as past the detail speed (a bench's switch; absent: by speed). */
  readonly detailHeld?: boolean;
  /**
   * Main-thread milliseconds an update may spend building aprons for derive
   * jobs (default: the frame arbiter's `voxelDerive` slice): the rest wait
   * for the next update, so a burst of landed chunks never stalls a frame.
   */
  readonly deriveMsPerUpdate?: number;
  /**
   * Main-thread milliseconds an update (or an edit) may spend building the
   * jobs of an edit's rebuilds (default: the arbiter's `voxelEditDerive`
   * slice): an edit is waited on, so its jobs go out first and get more room
   * than streaming's.
   */
  readonly editDeriveMsPerUpdate?: number;
  /**
   * Edge of the derive sections (8, 16 or 32 cells): what is derived,
   * swapped and reported as one unit. Smaller sections need assembly rules;
   * the default is {@link DEFAULT_SECTION_EDGE} with rules whose radius
   * fits one, else the chunk edge.
   */
  readonly sectionEdge?: SectionEdge;
  /**
   * The chunk tree's levels kept derived, with `rules` (default: each
   * default level to the load ring, `mipRingsFor`, following the ring when
   * it changes; empty: none). Nodes are built in workers from the resident
   * chunks, never stored.
   */
  readonly mips?: readonly MipRing[];
  /**
   * Where each level is drawn, with mips (default
   * {@link DEFAULT_LEVEL_RINGS}): `mips.lod` chooses, from it and the foci.
   */
  readonly levels?: LevelRings;
  /**
   * The lowest level whose nodes draw prop cells (default 1): below it they
   * are open, as at level 0, and the objects' models draw there instead
   * (`mips.setPropCellsLevel` changes it).
   */
  readonly propCellsLevel?: number;
  /**
   * The world's kit piece table (piece-table.ts, built for `rules`): what
   * the derives choose detail pieces from. Absent: no kit, no pieces
   * (`pieces.set` changes it).
   */
  readonly pieces?: PieceTable | null;
  /**
   * The world's flow records (water/flow.ts: its flow guides, its liquids' speed scales) its liquid's vertices read.
   * Absent: none, a surface flows by its slope alone (`flow.set` changes it).
   */
  readonly flow?: FlowField | null;
  /**
   * The relief ring, with `rules` (relief-ring.ts; absent or n 0: none):
   * level-0 sections round the focus also derive a relief mesh `n` lattice
   * steps a cell, drawn in place of their surfaces, displaced to `radius`
   * cells; collision and every other output stay the plain derive's. The
   * ring is planned again as the focus moves (`relief.set` changes it) and holds at most its share of the budget
   * (`RELIEF_BUDGET_SHARE`), shrinking to fit; the base world keeps the rest.
   */
  readonly relief?: ReliefRingSettings;
  /**
   * The far field as voxel-mip meshes, with `rules` (far-field.ts; absent:
   * nothing is drawn past the near rings): the far cache's nodes selected by
   * screen error from the focus, meshed in this pool after everything else.
   */
  readonly far?: FarFieldOptions;
}

/**
 * What happened to a chunk, for the systems built on the streamer (render,
 * physics, navigation). `derived` and `shader` (only the shader data was
 * derived again: material or wetness changed, the other outputs stand)
 * name a derive section in section coordinates (chunks when the section
 * edge is the chunk edge); `chunk` names a storage chunk whose sections
 * took new results in one task (its joined draw is to be replaced); `swap`
 * closes an edit's atomic swap, after the `chunk` events of its chunks;
 * `node` names a chunk-tree node whose derived result changed
 * ({@link VoxelStreamer.mips}); `seams` names the seams between levels
 * built and dropped in one swap (`mips.seams`), just before the `swap` or
 * after the `node` event of what changed them; `levels` names the nodes
 * drawn and no longer drawn (`mips.lod`): a change of the levels drawn,
 * just after the `seams` event of the same swap, or nodes that can no
 * longer be drawn.
 */
export type StreamEvent =
  | { readonly type: 'loaded' | 'unloaded'; readonly cx: number; readonly cy: number; readonly cz: number }
  | SectionEvent
  | { readonly type: 'damaged'; readonly cx: number; readonly cy: number; readonly cz: number; readonly reason: string }
  /** The chunk source could not be reached (the network): what was asked for is asked again after a wait. */
  | { readonly type: 'unreached'; readonly reason: string }
  | { readonly type: 'mismatch'; readonly cx: number; readonly cy: number; readonly cz: number; readonly applied: boolean }
  | MipEvent
  | SeamEvent
  | LevelEvent
  | ReliefEvent
  | CollisionEvent;

/** A refresh's edits for a chunk joined with what is already in flight: the same parts' boxes grow into one, a whole chunk swallows a box. */
function joinEdits(into: RefreshEdit[], add: RefreshEdit): void {
  const same = into.find((e) => e.parts === add.parts);
  if (same === undefined) into.push({ box: add.box === null ? null : { ...add.box }, parts: add.parts });
  else same.box = same.box === null || add.box === null ? null : unionBox(same.box, add.box);
}

/** The part of a cell box inside chunk (cx, cy, cz) (null: none). */
function boxInChunk(grid: ChunkGrid, b: CellBox, cx: number, cy: number, cz: number): CellBox | null {
  const s = grid.shift;
  const out = { minX: Math.max(b.minX, cx << s), minY: Math.max(b.minY, cy << s), minZ: Math.max(b.minZ, cz << s), maxX: Math.min(b.maxX, ((cx + 1) << s) - 1), maxY: Math.min(b.maxY, ((cy + 1) << s) - 1), maxZ: Math.min(b.maxZ, ((cz + 1) << s) - 1) };
  return out.minX > out.maxX || out.minY > out.maxY || out.minZ > out.maxZ ? null : out;
}

/** A change that followed a refresh's own in the same answer (the water a stroke wrote): its chunks, its cells' box, the parts it feeds. */
export interface RefreshFollow {
  readonly chunks: readonly ChunkCoord[];
  readonly box: CellBox;
  readonly parts: number;
}

/** The longest `settle` waits between updates for a read or a job to end before it updates anyway. */
const SETTLE_POLL_MS = 4;

/** Main-thread ms an update may spend building derive jobs now (the option, else the frame arbiter's slice). */
const deriveMsOf = (opts: VoxelStreamerOptions): number => opts.deriveMsPerUpdate ?? frameSliceMs('voxelDerive');

/**
 * Whether a change feeding `parts` (DERIVED_PART bits) reaches the coarser levels and the fine far bricks: anything
 * but the liquid part alone (they draw no liquid and read it as air), the shader data included (a node wears the
 * material its surface shows).
 */
const feedsLevels = (parts: number): boolean => geometryParts(parts) || (parts & DERIVED_PART.shader) !== 0;

/** Fraction of the budget eviction brings the total down to, and below which loading resumes past the eviction horizon. */
const EVICT_TO = 0.95;
const RESUME_BELOW = 0.85;
/** Distance offset placing far-ring level-0 derives behind mip-node work in the mip lane. */
const FAR_DERIVE_DISTANCE_OFFSET = 1e12;
/** Share of pool queue capacity kept free of far-ring level-0 derives so loads, collision and mips never starve. */
const FAR_DERIVE_ROOM_RESERVE_SHARE = 0.5;

export interface StreamCounters {
  /** Times the load ring narrowed or widened for the focus's speed (stream-ring.ts `speedRing`). */
  speedRings: number;
  /** Updates, and those where the ground under the focus or its lead point was not resident and derived, or out of the ring's height (stream-coverage.ts). */
  readonly ground: GroundCoverage;
  loads: number;
  loadsStored: number;
  loadsUniform: number;
  loadsAir: number;
  unloads: number;
  evictions: number;
  /** Loads of a chunk unloaded less than CHURN_WINDOW_MS before. */
  reloads: number;
  cancelledLoads: number;
  staleRefused: number;
  retried: number;
  damaged: number;
  /** Reads the source could not be reached for (each asked again after a wait). */
  unreached: number;
  derives: number;
  /** Derives of the shader data alone (a change of material or wetness only). */
  shaderDerives: number;
  /** Derives of the liquid part alone (a change only between air and liquid, or of a liquid's fill or material). */
  liquidDerives: number;
  /** Derives of the gas part alone (a change only between air and gas, or of a gas's density or material). */
  gasDerives: number;
  /** Chunks the derive planner looked at (a blocked chunk is looked at again only after a neighbour lands). */
  deriveChecks: number;
  /** Ticks that ended over budget with nothing evictable (dirty or unknown neighbourhood). */
  overBudgetTicks: number;
  /** Ticks a dirty chunk past the unload bounds was kept. */
  heldDirty: number;
  mismatches: number;
  /** Resident chunks read again after their source changed, and swapped in. */
  refreshed: number;
  /** Refreshes not swapped in: damaged, superseded by a later refresh, or the chunk was edited here meanwhile. */
  refreshDropped: number;
  /** Edits (and relief ring changes, `relief.plans`) whose rebuilt sections were swapped in together. */
  swaps: number;
  /** Of the derives, sections answered empty without a job (air with air all round). */
  airDerives: number;
  /** Derive jobs cancelled while still queued: their chunk unloaded, or left the collision ring while level 0 was held back. */
  cancelledDerives: number;
  /** Streaming derives whose estimate passed the line (derive-cost.ts), sent as several section jobs swapped in together; the jobs they sent. */
  cutDerives: number;
  cutJobs: number;
  /** Times level 0 was held back for the focus's speed, and let go again. */
  detailHolds: number;
  /** Collision-only derives that landed round bodies (stream-collision.ts), air chunks among them answered without a job, and those refused. */
  collisionDerives: number;
  collisionAir: number;
  collisionRefused: number;
  /** Bumped by whatever may give an update something new to do: a read or a job ending, an event, a changed ring ({@link VoxelStreamer.idle}). */
  activity: number;
}

export interface StreamMetrics {
  readonly resident: number;
  readonly residentStored: number;
  readonly reading: number;
  readonly decoding: number;
  readonly damaged: number;
  readonly deriving: number;
  /** Bytes counted against the budget: chunks (store + bookkeeping), derived parts, the runtime overlay, open tables (and region files a source holds whole), the chunk tree's nodes, the page's kit meshes and textures. */
  readonly bytes: { readonly total: number; readonly chunks: number; readonly derived: number; readonly overlay: number; readonly tables: number; readonly mips: number; readonly kits: number; readonly budget: number; readonly relief: number; readonly reliefShare: number };
  /** The store's own count of its arrays (to check the streamer's sum). */
  readonly storeBytes: number;
  readonly counters: Readonly<StreamCounters>;
  /** Worker µs a level-0 section evaluating the rules, all sections and those drawing pieces (null: nothing derived). */
  readonly evaluateUs: { readonly all: SampleSummary; readonly pieces: SampleSummary } | null;
  /** Worker µs a level-0 section building its relief mesh (null: none asked for, or nothing derived). */
  readonly reliefUs: SampleSummary | null;
  /** Worker µs a level-0 section's open regions took, beside its mesh producers and its whole derive (null: none yet). */
  readonly regionsUs: { readonly regions: SampleSummary; readonly mesh: SampleSummary; readonly derive: SampleSummary } | null;
  /** The relief ring (cells; null: the streamer derives no sections with rules). */
  readonly relief: ReturnType<ReliefRing['state']> | null;
  /** Updates counted, those where the ground under the focus or its lead point was not resident and derived, and those with no ground within the ring's height (stream-coverage.ts). */
  readonly coverage: Readonly<GroundCoverage>;
}

/** Quantiles of a sample ring (µs) and how many samples it holds. */
export interface SampleSummary {
  readonly p50: number;
  readonly p95: number;
  readonly n: number;
}

const summarize = (r: SampleRing): SampleSummary => ({ p50: Number(r.quantile(0.5).toFixed(1)), p95: Number(r.quantile(0.95).toFixed(1)), n: r.count });

/**
 * Bytes a stream holds by part (chunk payloads, derived results, the runtime overlay) and, with what it reads from
 * outside (open tables, the chunk tree's nodes, the page's kits), its total against the budget: the count the
 * memory report reads (`stats().bytes.total`).
 */
export class StreamHeld {
  chunks = 0;
  derived = 0;
  overlay = 0;
  constructor(private readonly outside: () => number) {}
  get total(): number {
    return this.chunks + this.derived + this.overlay + this.outside();
  }
}

/** One derive section's result and its section coordinates. */
export interface DerivedChunk {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly result: DeriveOutput;
}

export class VoxelStreamer {
  readonly grid: ChunkGrid;
  readonly gridId: number;
  readonly store: PaletteStore;
  /** The runtime edits over the base store: what every read of the world sees first. */
  readonly overlay: VoxelOverlay;
  readonly tracker: DirtyTracker;
  readonly radius: number;
  budgetBytes: number;
  readonly counters: StreamCounters = { loads: 0, loadsStored: 0, loadsUniform: 0, loadsAir: 0, unloads: 0, evictions: 0, reloads: 0, cancelledLoads: 0, staleRefused: 0, retried: 0, damaged: 0, unreached: 0, derives: 0, shaderDerives: 0, liquidDerives: 0, gasDerives: 0, deriveChecks: 0, overBudgetTicks: 0, heldDirty: 0, mismatches: 0, refreshed: 0, refreshDropped: 0, swaps: 0, speedRings: 0, airDerives: 0, cancelledDerives: 0, cutDerives: 0, cutJobs: 0, detailHolds: 0, collisionDerives: 0, collisionAir: 0, collisionRefused: 0, activity: 0, ground: emptyCoverage() };
  /** Main-thread milliseconds: planning per update, adopting a chunk, building an apron. */
  readonly planMs = new SampleRing();
  readonly adoptMs = new SampleRing();
  readonly apronMs = new SampleRing();
  /** Worker microseconds per stored load: decompress and decode. */
  readonly decompressUs = new SampleRing();
  readonly decodeUs = new SampleRing();
  /** Apron bytes per derive job. */
  readonly apronBytes = new SampleRing();
  /** Worker µs per finished derive job (the assembly evaluation, meshes and consumer outputs). */
  readonly deriveUs = new SampleRing();
  /** Main-thread µs joining a chunk's sections into one draw ({@link joinedChunk}). */
  readonly joinUs = new SampleRing();

  private readonly opts: VoxelStreamerOptions;
  private readonly chunks = new Map<number, StreamChunk>();
  /** A restored save's entries for chunks not loaded yet: each lands in the overlay with its chunk. */
  private readonly restoring = new PendingRestore();
  private readonly listeners: Array<(e: StreamEvent) => void> = [];
  private focus: Focus = { x: 0, y: 0, z: 0 };
  /** The map eye (cells; null: none): set, the near field is let go and the far field is seen from here; and whether the levels were dormant before it. */
  private map: { readonly eye: readonly [number, number, number]; readonly dormant: boolean } | null = null;
  /** Motion, lead point and held reads (stream-reads.ts). */
  private readonly plan: StreamReadPlan<HeldRead>;
  /** How far the voxels are read round the focus: the ring as set, ended on a baked world at the detail ring's reach. */
  readonly readReach: StreamReadReach;
  private tick = 0;
  /** What is read from the chunk source: the read order, first loads and refreshes (stream-source.ts). */
  private readonly source: StreamSource;
  /** Bytes the stream holds by part: chunk payloads, derived results, the runtime overlay. */
  readonly held = new StreamHeld(() => this.opts.source.memoryBytes() + (this.mips?.bytes ?? 0) + this.pieces.gpuBytes);
  /** Payloads, worker results and save bases with the overlay laid over the base. */
  private readonly merged: OverlayMerge;
  private readonly heldOutside = new Set<number>();
  /** The derive sections (null when the streamer derives nothing). */
  private readonly derives: SectionDerives | null;
  /** The chunk tree's coarser levels: their nodes' derived results, metrics and bytes (null without rules or levels). */
  readonly mips: StreamMips | null;
  private wake: (() => void) | null = null;
  /**
   * The relief ring (null: no sections derived with rules): `relief.set`
   * changes it without a reload (the next update plans it; the sections it
   * changes swap in together), `relief.radius` is where it displaces now.
   */
  readonly relief: StreamRelief | null;
  /** The kit piece table the derives choose pieces from ({@link StreamPieces.set} changes it). */
  readonly pieces: StreamPieces;
  /** The flow records the liquid's derives read ({@link StreamFlow.set} changes them). */
  readonly flow: StreamFlow;
  /** The far field (null: none): its events go to the draws beside the stream's. */
  readonly far: FarField | null;
  /** Level 0 held back at speed (stream-detail.ts): `detail.held` now. */
  readonly detail: StreamDetail;
  /**
   * Collision on its own path (stream-collision.ts; null without derives and rules): its host names the collision
   * foci (`setFoci`) and the ring's add bounds (`bounds`, cells) each update; `source` is a chunk's collision-only
   * join until its full result is in.
   */
  readonly collision: CollisionDerives | null;
  /** The objects whose whole prop cells give no collision ({@link setCollisionPass}). */
  private readonly passes = new CollisionPasses();

  constructor(opts: VoxelStreamerOptions) {
    this.opts = opts;
    this.store = opts.store;
    this.grid = opts.store.grid;
    this.gridId = opts.gridId ?? 0;
    this.tracker = opts.tracker ?? new DirtyTracker(() => opts.pool.nextJobId());
    const ring = opts.ring ?? DEFAULT_STREAM_RING;
    checkRing(ring);
    this.readReach = new StreamReadReach(
      {
        grid: this.grid,
        far: () => this.far?.cache.source ?? null,
        detailReach: () => this.mips?.lod.detailReadReach() ?? null,
        focus: () => this.focus,
        setBase: (r) => {
          this.plan.setBase(r);
          if (this.opts.mips === undefined) this.mips?.setRings(mipRingsFor(this.plan.ring));
          this.poke();
        },
        completeChanged: () => fineDrawChanged(this),
      },
      ring,
    );
    this.plan = new StreamReadPlan(this.grid, ring, opts.prefetchSeconds ?? STREAM_PREFETCH_SECONDS);
    this.plan.detailPinned = opts.detailHeld === true;
    this.source = new StreamSource({
      grid: this.grid,
      gridId: this.gridId,
      opts,
      chunks: this.chunks,
      plan: this.plan,
      tracker: this.tracker,
      store: this.store,
      counters: this.counters,
      held: this.held,
      times: this,
      focus: () => this.focus,
      tick: () => this.tick,
      collisionWaiting: () => this.collision?.waiting === true,
      derives: () => this.derives,
      emit: (e) => this.emit(e),
      poke: () => this.poke(),
      restored: (c) => {
        const r = this.restoring.take(c.key);
        if (r === undefined) return undefined;
        const hash = this.restoreInto(r, 0);
        this.held.overlay = this.overlay.memoryBytes() + this.restoring.bytes;
        return hash;
      },
      landed: (c) => {
        this.derives?.chunkLanded(c.cx, c.cy, c.cz);
        this.mips?.chunkLanded(c.cx, c.cy, c.cz);
        this.far?.fineNodes.residency();
        this.emit({ type: 'loaded', cx: c.cx, cy: c.cy, cz: c.cz });
      },
      swapped: (c, edits) => {
        // The nodes join the refresh's group before its sections can swap.
        for (const e of edits) {
          if (!feedsLevels(e.parts)) continue;
          this.mips?.changed([c], e.box, this.derives?.refreshGroup(c.cx, c.cy, c.cz) ?? undefined);
          this.far?.fineNodes.changed([c]);
        }
        this.derives?.contentLanded(c.cx, c.cy, c.cz, edits);
        this.emit({ type: 'loaded', cx: c.cx, cy: c.cy, cz: c.cz });
      },
    });
    this.detail = new StreamDetail(this.plan);
    checkRadius(this.grid.edge, opts.dependencyRadius);
    if (opts.rules !== undefined && jobRadius(opts.rules) !== opts.dependencyRadius) throw new RangeError(`dependency radius ${opts.dependencyRadius} for rules ${opts.rules.id} (needs ${jobRadius(opts.rules)})`);
    this.radius = opts.dependencyRadius;
    if (!(opts.budgetBytes > 0)) throw new RangeError('the streaming budget must be positive');
    this.budgetBytes = opts.budgetBytes;
    this.overlay = new VoxelOverlay(this.store, 'runtime');
    this.merged = new OverlayMerge(this.store, this.overlay);
    const view: DeriveView = {
      grid: this.grid,
      voxelAt: (x, y, z, out) => this.overlay.voxelAt(x, y, z, out),
      chunkForm: (cx, cy, cz) => this.overlay.chunkForm(cx, cy, cz),
      chunkPayload: (cx, cy, cz) => this.merged.payload(cx, cy, cz),
    };
    const isComing = (cx: number, cy: number, cz: number): boolean => {
      const k = chunkKeyOrNone(this.grid, cx, cy, cz);
      if (k < 0) return false;
      const c = this.chunks.get(k);
      if (c !== undefined) return c.phase === 'reading' || c.phase === 'decoding';
      // Only what the read list holds is read (never a chunk outside the grid's extent): a section waiting on anything else waits for nothing.
      return this.source.willRead(cx, cy, cz, chunkDistance2(this.grid, this.focus, cx, cy, cz));
    };
    const isNearDerive = (cx: number, cy: number, cz: number): boolean =>
      laneOf(this.plan, this.focus, cx, cz) === 'near' || this.mips?.lod.inLevel0Reach(cx, cy, cz) === true;
    let restOrderSeq = 0;
    let restFx = NaN;
    let restFy = NaN;
    let restFz = NaN;
    let restLx = NaN;
    let restLy = NaN;
    let restLz = NaN;
    let restFast = false;
    let restDormant = true;
    let restExtraLen = -1;
    let restExtraSum = NaN;
    let restR0 = NaN;
    this.derives =
      opts.derive === true
        ? new SectionDerives(
            {
              store: view,
              grid: this.grid,
              gridId: this.gridId,
              pool: opts.pool,
              tracker: this.tracker,
              radius: this.radius,
              rules: opts.rules,
              pieceTable: () => this.pieces.table,
              passNear: (cx, cy, cz) => this.passNear(cx, cy, cz),
              flowNear: (cx, cy, cz) => this.flow.near(cx, cy, cz),
              relief: (sx, sy, sz) => this.relief?.ring.optionsFor(sx, sy, sz) ?? null,
              counters: this.counters,
              rings: { apronMs: this.apronMs, apronBytes: this.apronBytes, deriveUs: this.deriveUs, joinUs: this.joinUs },
              isResident: (cx, cy, cz) => this.isResident(cx, cy, cz),
              extent: opts.extent ?? null,
              coming: isComing,
              lane: (cx, cy, cz) => {
                if (this.mips === null || this.mips.isDormant) return laneOf(this.plan, this.focus, cx, cz);
                return isNearDerive(cx, cy, cz) ? 'near' : 'mip';
              },
              distance2: (cx, cy, cz) => {
                const d2 = motionDistance2(this.grid, this.focus, this.plan.lead, cx, cy, cz);
                if (this.mips === null || this.mips.isDormant || isNearDerive(cx, cy, cz)) return d2;
                return FAR_DERIVE_DISTANCE_OFFSET + d2;
              },
              restOrderStamp: () => {
                if (this.detail.nearOnly) return ++restOrderSeq;
                const f = this.focus;
                const lead = this.plan.lead;
                const fast = this.detail.fast;
                const dormant = this.mips === null || this.mips.isDormant;
                const extra = this.mips?.lod.extraFoci;
                const extraLen = extra?.length ?? 0;
                let extraSum = 0;
                if (extra !== undefined) {
                  for (let i = 0; i < extra.length; i++) {
                    const ef = extra[i]!;
                    extraSum += ef.x + ef.y + ef.z;
                  }
                }
                const r0 = this.mips?.lod.levelRings.radii[0] ?? NaN;
                if (
                  f.x !== restFx ||
                  f.y !== restFy ||
                  f.z !== restFz ||
                  lead.x !== restLx ||
                  lead.y !== restLy ||
                  lead.z !== restLz ||
                  fast !== restFast ||
                  dormant !== restDormant ||
                  extraLen !== restExtraLen ||
                  extraSum !== restExtraSum ||
                  !Object.is(r0, restR0)
                ) {
                  restFx = f.x;
                  restFy = f.y;
                  restFz = f.z;
                  restLx = lead.x;
                  restLy = lead.y;
                  restLz = lead.z;
                  restFast = fast;
                  restDormant = dormant;
                  restExtraLen = extraLen;
                  restExtraSum = extraSum;
                  restR0 = r0;
                  restOrderSeq++;
                }
                return restOrderSeq;
              },
              setPart: (cx, cy, cz, part, bytes) => this.setPart(cx, cy, cz, part, bytes),
              emit: (e) => {
                this.emit(e);
                // A chunk's drawn surfaces changed: the seams reading them follow (a group's own are rebuilt in its swap), and it may be drawable now.
                if (e.type === 'chunk' && !e.shaderOnly) {
                  this.mips?.seams.chunkChanged(e.cx, e.cy, e.cz);
                  this.mips?.lod.changed();
                }
              },
              poke: () => this.poke(),
              deriveNow: (cx, cy, cz) => this.detail.deriveNow(cx, cy, cz),
              seamHold: (groups, chunks, surfaces, ready) => this.mips?.holdEdit(groups, chunks, surfaces, ready) ?? null,
            },
            opts.sectionEdge ?? defaultSectionEdge(this.grid, opts.rules, this.radius),
            () => opts.editDeriveMsPerUpdate ?? frameSliceMs('voxelEditDerive'),
          )
        : null;
    const derives = this.derives;
    this.collision =
      derives !== null && opts.rules !== undefined
        ? new CollisionDerives({
            store: view,
            grid: this.grid,
            gridId: this.gridId,
            pool: opts.pool,
            tracker: this.tracker,
            radius: this.radius,
            rules: opts.rules,
            sectionEdge: derives.sections.edge as SectionEdge,
            extent: opts.extent ?? null,
            pieceTable: () => this.pieces.table,
            passNear: (cx, cy, cz) => this.passNear(cx, cy, cz),
            isResident: (cx, cy, cz) => this.isResident(cx, cy, cz),
            fullReady: (cx, cy, cz) => derives.chunkReady(cx, cy, cz),
            fullCurrent: (cx, cy, cz) => derives.chunkCurrent(cx, cy, cz),
            stamps: (cx, cy, cz) => derives.stampsOf(cx, cy, cz),
            derivable: (cx, cy, cz) => derives.chunkDerivable(cx, cy, cz),
            setPart: (cx, cy, cz, part, bytes) => this.setPart(cx, cy, cz, part, bytes),
            emit: (e) => this.emit(e),
            poke: () => this.poke(),
            counters: this.counters,
          })
        : null;
    this.relief = this.derives !== null && opts.rules !== undefined ? new StreamRelief(this.derives, this.grid, (cx, cy, cz) => this.chunks.get(chunkKey(this.grid, cx, cy, cz))?.parts ?? null) : null;
    if (opts.relief !== undefined && opts.relief.n !== 0) {
      if (this.relief === null) throw new RangeError('relief needs a streamer deriving with assembly rules');
      this.relief.set(opts.relief);
    }
    const rings = opts.mips ?? mipRingsFor(ring);
    const streamer = this;
    const chunks = this.chunks;
    this.mips =
      this.derives !== null && opts.rules !== undefined && rings.length > 0
        ? new StreamMips(
            {
              grid: this.grid,
              gridId: this.gridId,
              pool: opts.pool,
              tracker: this.tracker,
              rules: opts.rules,
              pieceTable: () => this.pieces.table,
              radius: this.radius,
              isResident: (cx, cy, cz) => this.isResident(cx, cy, cz),
              coming: isComing,
              *residentChunks() {
                for (const c of chunks.values()) if (c.phase === 'resident') yield { cx: c.cx, cy: c.cy, cz: c.cz };
              },
              chunkPayload: (cx, cy, cz) => this.merged.payload(cx, cy, cz),
              chunkSurfaces: (cx, cy, cz, axis, plane) => this.derives?.seamSurfaces(cx, cy, cz, axis, plane),
              chunkReady: (cx, cy, cz) => this.derives?.chunkReady(cx, cy, cz) ?? false,
              get ring() {
                return streamer.ring;
              },
              extent: opts.extent ?? null,
              focus: () => this.focus,
              emit: (e) => this.emit(e),
              poke: () => this.poke(),
            },
            rings,
            opts.levels ?? DEFAULT_LEVEL_RINGS,
          )
        : null;
    if (opts.propCellsLevel !== undefined) this.mips?.setPropCellsLevel(opts.propCellsLevel);
    if (opts.far !== undefined && opts.rules === undefined) throw new RangeError('the far field needs a streamer deriving with assembly rules');
    const fineHost: FarFineHost = {
      // Outside the world is air: a fine node at the world's edge reads it as such.
      resident: (cx, cy, cz) => {
        if ((cx | 0) !== cx || (cy | 0) !== cy || (cz | 0) !== cz) return true;
        const k = chunkKeyOrNone(this.grid, cx, cy, cz);
        return k < 0 || this.chunks.get(k)?.phase === 'resident';
      },
      holds: (cx, cy, cz) => {
        if (!this.isResident(cx, cy, cz)) return false;
        const form = this.overlay.chunkForm(cx, cy, cz);
        if (form !== 'uniform') return form === 'stored';
        const s = this.grid.shift;
        return this.overlay.voxelAt(cx << s, cy << s, cz << s, fineProbe).material !== MATERIAL_AIR;
      },
      cells: (cx, cy, cz, out) => this.isResident(cx, cy, cz) && this.overlay.exportChunk(cx, cy, cz, out),
      nearDrawn: (cx, cy, cz) => nearDrawn(this.mips, cx, cy, cz, () => this.isResident(cx, cy, cz)),
      // Level 0's speed rule holds for baked fine reads too.
      fast: () => this.plan.detailHeld,
    };
    this.far = opts.far !== undefined && opts.rules !== undefined ? new FarField(opts.far, { grid: this.grid, pool: opts.pool, jobId: () => opts.pool.nextJobId(), rules: opts.rules, fine: fineHost, indexed: () => fineLevelsChanged(this) }) : null;
    if (this.far?.fineNodes.wanted === true) setNearOnly(this, true);
    const merged = this.merged;
    this.pieces = new StreamPieces(
      {
        rules: opts.rules,
        derives: this.derives,
        mips: this.mips,
        deriveMs: () => deriveMsOf(this.opts),
        *resident() {
          for (const c of chunks.values()) if (c.phase === 'resident') yield { cx: c.cx, cy: c.cy, cz: c.cz, payload: () => merged.payload(c.cx, c.cy, c.cz) };
        },
      },
      opts.pieces ?? null,
    );
    this.flow = new StreamFlow(
      {
        grid: this.grid,
        derives: this.derives,
        deriveMs: () => deriveMsOf(this.opts),
        *resident() {
          for (const c of chunks.values()) if (c.phase === 'resident') yield { cx: c.cx, cy: c.cy, cz: c.cz, payload: () => merged.payload(c.cx, c.cy, c.cz) };
        },
      },
      opts.flow ?? null,
    );
  }

  /**
   * The voxel at a cell as the game sees it: the overlay's value, else the
   * base's. A cell of a chunk that is not resident reads its override or air
   * (ask {@link isResident} first).
   */
  voxelAt(x: number, y: number, z: number, out: VoxelRecord): VoxelRecord {
    return this.overlay.voxelAt(x, y, z, out);
  }

  /** The grid of derive sections (the chunk grid when sections are whole chunks). */
  get sections(): CellGrid {
    return this.derives?.sections ?? this.grid;
  }

  /** Listens to chunk events (loaded, unloaded, derived, damaged, mismatch). */
  on(listener: (e: StreamEvent) => void): void {
    this.listeners.push(listener);
  }

  private emit(e: StreamEvent): void {
    this.counters.activity++;
    // Where the near field draws decides where fine far nodes open (a node it draws whole stays closed).
    if (e.type === 'levels') this.far?.fineNodes.residency();
    for (const l of this.listeners) l(e);
  }

  /**
   * Restores a game's save in place of every runtime edit: the overlay is
   * cleared and each entry of this grid goes into it, never into the base
   * store. A resident chunk's entry is laid over it now (reads see it at
   * once; what it changes is rebuilt in the returned group, as for
   * {@link clearOverlay}); any other waits and lands with its chunk, before
   * the chunk counts as resident. `onMismatch` is the game's choice when an
   * entry's base hash differs from the shipped chunk's: the player's cells
   * on the new base (`save`), or the new base alone (`base`, the entry
   * dropped); either way a `mismatch` event reports the chunk.
   */
  restoreSave(entries: Iterable<SaveChunk>, onMismatch: MismatchChoice): number {
    const group = this.clearOverlay(false);
    this.restoring.start(onMismatch);
    for (const e of entries) {
      if (e.grid !== this.gridId) continue;
      if (this.isResident(e.cx, e.cy, e.cz)) this.restoreInto(e, group);
      else this.restoring.put(chunkKey(this.grid, e.cx, e.cy, e.cz), e);
    }
    this.held.overlay = this.overlay.memoryBytes() + this.restoring.bytes;
    this.settleRebuild(group);
    return group;
  }

  /**
   * Lays a save entry over its chunk's base in the overlay and returns the
   * base's hash; `group`: rebuild what it changed there (0: the chunk is
   * landing, so everything around it is derived anyway).
   */
  private restoreInto(e: SaveChunk, group: number): Uint8Array {
    const out = this.restoring.apply(this.store, this.overlay, e);
    if (out.mismatch) {
      this.counters.mismatches++;
      this.emit({ type: 'mismatch', cx: e.cx, cy: e.cy, cz: e.cz, applied: out.applied });
    }
    if (group !== 0) this.rebuildOverrides(e, group);
    return out.baseNow;
  }

  /** Moves the focus (cells; fractions allowed). Planning happens in the next {@link update}. */
  setFocus(x: number, y: number, z: number): void {
    this.focus = { x, y, z };
    this.plan.moved(this.focus, performance.now());
  }

  /**
   * The map eye (cells; null: none, the near field streams round the focus again): while it is set nothing is read,
   * every chunk held is let go at the next update, and the far field is selected from the eye with no near ring.
   */
  setMap(eye: readonly [number, number, number] | null): void {
    const was = this.map;
    if (eye === null && was !== null) {
      // Planned again from nothing at the next update, wherever the focus is now; the levels rebuilt if they were.
      if (!was.dormant) this.mips?.setDormant(false);
      this.plan.setBase(this.plan.baseRing);
      this.plan.moved(this.focus, performance.now());
    }
    // The levels over level 0 hold nothing while the map is open: they would be built from chunks that are let go.
    if (eye !== null && was === null) this.mips?.setDormant(true);
    this.map = eye === null ? null : { eye: [eye[0], eye[1], eye[2]], dormant: was?.dormant ?? this.mips?.isDormant ?? true };
    this.poke();
  }

  /**
   * Whether every derive section of a chunk has its result, or waits for a chunk that is not coming (the load ring's
   * edge; without derives: whether it is resident). A chunk's `chunk` event comes with its first sections' results,
   * its body then built from those; what stands on it waits for this.
   */
  chunkReady(cx: number, cy: number, cz: number): boolean {
    return this.derives?.chunkReady(cx, cy, cz) ?? this.isResident(cx, cy, cz);
  }

  /**
   * Whether a section of a chunk has no result and none is coming while the world stays as loaded (its ground there is
   * not known); with `lo` and `hi` (cells), only a section reaching those heights counts; with `near` (cells: x, z and
   * a reach), only one whose side lies within the reach of that point.
   */
  chunkStranded(cx: number, cy: number, cz: number, lo?: number, hi?: number, near?: readonly [number, number, number]): boolean {
    return this.derives?.chunkStranded(cx, cy, cz, lo, hi, near) ?? false;
  }

  /** Whether a derive section has no result and none is coming while the world stays as loaded (stream-sections.ts). */
  sectionStranded(sx: number, sy: number, sz: number): boolean {
    return this.derives?.sectionStranded(sx, sy, sz) ?? false;
  }

  /**
   * Whether a resident chunk's level-0 results are still to come: a section has none yet and is not stranded, and
   * level 0 is derived there (near only: within the detail ring's reach; at speed it comes once the focus slows). What
   * a path query waits for rather than answering past it.
   */
  resultsComing(cx: number, cy: number, cz: number): boolean {
    return this.isResident(cx, cy, cz) && !this.chunkReady(cx, cy, cz) && (!this.detail.nearOnly || this.detail.inReach(cx, cy, cz));
  }

  /** Whether a chunk's content is in the store (loaded, uniform or known air). */
  isResident(cx: number, cy: number, cz: number): boolean {
    if ((cx | 0) !== cx || (cy | 0) !== cy || (cz | 0) !== cz) return false;
    const k = chunkKeyOrNone(this.grid, cx, cy, cz);
    return k >= 0 && this.chunks.get(k)?.phase === 'resident';
  }

  /** Whether a chunk was read and could not be: it stays missing while it is held, so nothing waits for it. */
  isUnreadable(cx: number, cy: number, cz: number): boolean {
    const k = chunkKeyOrNone(this.grid, cx, cy, cz);
    return k >= 0 && this.chunks.get(k)?.phase === 'damaged';
  }

  /**
   * A derive section's current result, in section coordinates (null: none
   * yet, or a rebuild pending); `drawn`: the newest committed result, the
   * one drawn and collided, even while a rebuild is pending.
   */
  derivedOf(sx: number, sy: number, sz: number, drawn = false): DeriveOutput | null {
    return this.derives?.derivedOf(sx, sy, sz, drawn) ?? null;
  }

  /**
   * A storage chunk's draw: its derive sections' newest results joined into
   * one ground and one base surface, one instance list and one shader grid
   * of the chunk (chunk-join.ts). Called when a `chunk` event names it; null
   * when the chunk has nothing derived with assembly rules. Given `cells`,
   * the join is as a renderer uploads it ({@link JoinedDraw}): the shader
   * grid's entries are written there (side³) unless it is one solid entry,
   * so no palette is packed only to be expanded again.
   */
  joinedChunk(cx: number, cy: number, cz: number, times?: JoinTimes): JoinedChunk | null;
  joinedChunk(cx: number, cy: number, cz: number, times: JoinTimes | undefined, cells: Uint16Array): JoinedDraw | null;
  joinedChunk(cx: number, cy: number, cz: number, times?: JoinTimes, cells?: Uint16Array): JoinedChunk | JoinedDraw | null {
    if (this.derives === null) return null;
    return cells === undefined ? this.derives.joinedChunk(cx, cy, cz, times) : this.derives.joinedDraw(cx, cy, cz, cells, times);
  }

  /** What a chunk's bodies are made of, by derive section, as its last `chunk` event left it (null: nothing derived). */
  collisionSections(cx: number, cy: number, cz: number): SectionCollision | null {
    return this.derives?.collisionSections(cx, cy, cz) ?? null;
  }

  /** Every derive section with a current result. */
  *derivedChunks(): IterableIterator<DerivedChunk> {
    if (this.derives !== null) yield* this.derives.derived();
  }

  /**
   * Registers what a derived representation of a resident chunk costs
   * (bytes; 0 removes it), so meshes, colliders, light and the rest count
   * against the same budget as the voxels. False when the chunk is not
   * resident (its data is then not kept either).
   */
  setPart(cx: number, cy: number, cz: number, part: string, bytes: number): boolean {
    const c = this.chunks.get(chunkKey(this.grid, cx, cy, cz));
    if (c === undefined || c.phase !== 'resident') return false;
    c.parts ??= new Map();
    const old = c.parts.get(part) ?? 0;
    if (bytes > 0) c.parts.set(part, bytes);
    else c.parts.delete(part);
    c.bytes += bytes - old;
    this.held.derived += bytes - old;
    if (this.relief !== null && StreamRelief.isPart(part)) this.relief.bytes += bytes - old;
    return true;
  }

  metrics(): StreamMetrics {
    let resident = 0;
    let stored = 0;
    let reading = 0;
    let decoding = 0;
    let damaged = 0;
    for (const c of this.chunks.values()) {
      if (c.phase === 'resident') {
        resident++;
        if (this.store.chunkForm(c.cx, c.cy, c.cz) === 'stored') stored++;
      } else if (c.phase === 'reading') reading++;
      else if (c.phase === 'decoding') decoding++;
      else damaged++;
    }
    const deriving = this.derives?.deriving ?? 0;
    const tables = this.opts.source.memoryBytes();
    const mips = this.mips?.bytes ?? 0;
    const kits = this.pieces.gpuBytes;
    return {
      resident,
      residentStored: stored,
      reading,
      decoding,
      damaged,
      deriving,
      bytes: { total: this.held.total, chunks: this.held.chunks, derived: this.held.derived, overlay: this.held.overlay, tables, mips, kits, budget: this.budgetBytes, relief: this.relief?.bytes ?? 0, reliefShare: this.relief?.share(this.budgetBytes) ?? 0 },
      storeBytes: this.store.memoryBytes(),
      counters: { ...this.counters, ground: copyCoverage(this.counters.ground) },
      evaluateUs: this.derives === null ? null : { all: summarize(this.derives.evaluateUs.all), pieces: summarize(this.derives.evaluateUs.pieces) },
      reliefUs: this.derives === null || this.derives.reliefUs.count === 0 ? null : summarize(this.derives.reliefUs),
      regionsUs: this.derives === null || this.derives.regionsUs.regions.count === 0 ? null : { regions: summarize(this.derives.regionsUs.regions), mesh: summarize(this.derives.regionsUs.mesh), derive: summarize(this.derives.regionsUs.derive) },
      relief: this.relief?.ring.state() ?? null,
      coverage: copyCoverage(this.counters.ground),
    };
  }

  /** The load ring (its unload bounds hold every resident chunk). */
  get ring(): StreamRing {
    return this.plan.ring;
  }

  /**
   * A new load ring, applied without a reload: the next update plans again,
   * so chunks past the new unload bounds go (their draws and bodies with
   * them) and those now inside load; the levels kept derived follow the
   * load ring unless the streamer was given its own (`mips`).
   */
  setRing(ring: StreamRing): void {
    checkRing(ring);
    ring = this.readReach.ringSet(ring);
    this.plan.setRing(ring);
    if (this.opts.mips === undefined) this.mips?.setRings(mipRingsFor(ring));
    this.mips?.lod.changed();
    this.poke();
  }


  /** One planning step (see the file comment); cheap when the focus stays in its chunk. */
  update(): void {
    if (this.map !== null) return this.mapUpdate();
    const t0 = performance.now();
    this.tick++;
    const g = this.grid;
    const replanned = this.plan.update(this.focus, t0);
    if (this.plan.detailChanged) {
      // Baked fine nodes are held back at speed as level 0 is, and come back with it.
      this.far?.fineNodes.residency();
      this.counters.detailHolds++;
      this.mips?.lod.setDetail(!this.plan.detailHeld);
      this.poke();
    }
    if (replanned) {
      // Another chunk: whether the fine levels round the focus are baked (the read reach) may have changed.
      this.readReach.moved();
      if (this.plan.ringChanged) {
        if (this.opts.mips === undefined) this.mips?.setRings(mipRingsFor(this.ring));
        this.mips?.lod.changed();
        this.counters.speedRings++;
      }
      const wanted = readOrder(g, this.ring, this.focus, this.plan.lead, this.plan.leadRadius, this.opts.extent ?? null);
      this.source.setWanted(wanted);
      for (const w of wanted) {
        const c = this.chunks.get(chunkKey(g, w.cx, w.cy, w.cz));
        if (c !== undefined) c.wantedTick = this.tick;
      }
      for (const c of [...this.chunks.values()]) {
        c.d2 = chunkDistance2(g, this.focus, c.cx, c.cy, c.cz);
        if (this.plan.pastUnload(this.focus, c.cx, c.cy, c.cz)) this.drop(c, false);
        else if (c.phase === 'decoding') this.opts.pool.reprioritize(c.job, laneOf(this.plan, this.focus, c.cx, c.cz), motionDistance2(g, this.focus, this.plan.lead, c.cx, c.cy, c.cz));
      }
      this.mips?.focusMoved();
      // Held back, the level-0 derives still waiting in the pool are not built for nothing (bodies have their own path);
      // near only, neither are those for chunks the detail ring has left.
      if (this.detail.fast) this.derives?.cancelQueued(() => false);
      else if (this.detail.nearOnly) this.derives?.cancelQueued((cx, cy, cz) => this.detail.deriveNow(cx, cy, cz));
    } else if (this.heldOutside.size > 0) {
      for (const key of [...this.heldOutside]) {
        const c = this.chunks.get(key);
        if (c !== undefined && this.plan.pastUnload(this.focus, c.cx, c.cy, c.cz)) this.drop(c, false);
        else this.heldOutside.delete(key);
      }
    }
    this.relief?.plan(this.focus);
    this.enforceBudget();
    // The draws' fade follows the ring's centre and where it displaces now.
    const told = this.relief?.drawState(this.focus) ?? null;
    if (told !== null) this.emit(told);
    // Loads leave room for bodies' ground while it waits (looked at once an update: the collision foci's chunks).
    this.collision?.look();
    this.source.decodeRefreshes();
    // Held stored chunks go to the pool as it has room (a dropped chunk's bytes are let go).
    const held = this.plan.held;
    let n = 0;
    while (n < held.length && loadRoom(this.opts.pool, this.collision?.waiting === true) > 0) {
      const { c, stored } = held[n++]!;
      if (this.chunks.get(c.key) === c && c.phase === 'reading') this.source.decode(c, stored);
    }
    if (n > 0) held.splice(0, n);
    this.source.request();
    // Bodies' ground before the drawing work: it is what a player waits for, and it is cheap.
    const deriveMs = deriveMsOf(this.opts);
    this.collision?.request(deriveMs);
    let farRoomFloor = 0;
    if (this.mips !== null && !this.mips.isDormant) {
      const visibleBusy =
        this.source.reads > 0 ||
        this.plan.held.length > 0 ||
        this.collision?.waiting === true ||
        this.mips.running > 0 ||
        this.mips.seams.running > 0 ||
        this.mips.lod.swapping ||
        this.far?.working === true ||
        this.opts.pool.backgroundQueued > 0 ||
        this.mips.pending(false);
      farRoomFloor = visibleBusy ? Infinity : Math.floor(this.opts.pool.capacity * FAR_DERIVE_ROOM_RESERVE_SHARE);
    }
    this.derives?.request(deriveMs, false, farRoomFloor);
    this.mips?.request(deriveMs);
    // The far field selects from the focus too; its jobs go last in the pool.
    this.far?.setEye(this.focus.x, this.focus.y, this.focus.z, { radius: this.ring.loadRadius, height: this.ring.loadHeight, drawn: (cx, cy, cz) => nearDrawn(this.mips, cx, cy, cz, () => this.chunks.get(chunkKey(this.grid, cx, cy, cz))?.phase === 'resident') });
    this.far?.update();
    // Whether the ground under the focus and its lead point is resident and derived this update (stream-coverage.ts).
    const ground: GroundQuery = {
      isResident: (x, y, z) => this.isResident(x, y, z),
      chunkReady: (x, y, z) => this.chunkReady(x, y, z),
      isAir: (x, y, z) => this.store.chunkForm(x, y, z) === 'absent',
      gap: (x, y, z) => {
        const c = this.chunks.get(chunkKey(this.grid, x, y, z));
        if (c === undefined) return 'unread';
        if (c.phase === 'reading') return 'reading';
        if (c.phase === 'decoding') return 'decoding';
        return this.derives?.chunkBlocked(x, y, z) === true ? 'blocked' : 'deriving';
      },
    };
    countGround(this.counters.ground, this.grid, this.focus, this.plan.lead, this.ring.loadHeight, ground);
    this.source.forgetOld(t0);
    this.planMs.add(performance.now() - t0);
  }

  /** An update under a map eye: nothing asked of the source, every chunk let go, the far field seen from the eye. */
  private mapUpdate(): void {
    const t0 = performance.now();
    this.tick++;
    for (const c of [...this.chunks.values()]) this.drop(c, false);
    this.plan.held.length = 0;
    this.source.setWanted([]);
    this.derives?.cancelQueued(() => false);
    const [x, y, z] = this.map!.eye;
    this.far?.setEye(x, y, z, null);
    this.far?.update();
    this.planMs.add(performance.now() - t0);
  }

  /**
   * Resolves once nothing is being read, decoded or derived and nothing
   * more can be requested. A read or a job wakes the next update when it
   * ends; work no one answers (air derived around air within an update's
   * derive time, sections waiting for it) goes on after
   * {@link SETTLE_POLL_MS} at the latest, so a world of air settles too.
   * Once the pool is closed nothing can be requested: it answers a job at once
   * and never with a result, so asking again would not end, nor let anything
   * else on this thread run.
   */
  async settle(maxUpdates = 100_000): Promise<void> {
    for (let i = 0; i < maxUpdates; i++) {
      if (!this.opts.pool.open) return;
      this.update();
      if (this.idle()) return;
      await new Promise<void>((resolve) => {
        const poll = setTimeout(() => this.poke(), SETTLE_POLL_MS);
        this.wake = () => {
          clearTimeout(poll);
          resolve();
        };
      });
    }
    throw new Error('streamer did not settle');
  }

  /**
   * Whether nothing is being read, decoded or derived and nothing more can be requested (what
   * {@link settle} waits for). `quiet`: also that nothing waits on time passing (level 0 held or the ring narrowed for
   * speed), so an update now, with the focus where it was, would do nothing until `counters.activity` or the focus
   * moves: how a host streaming many grids skips a grid's update.
   */
  idle(quiet = false): boolean {
    // Under a map eye nothing is asked and nothing held: idle once the reads already out have come back.
    if (this.map !== null) return this.source.reads === 0 && this.chunks.size === 0;
    if (quiet) {
      // Quiet looks past work out (reads, decodes, jobs: each ends with a poke, moving `activity`) at what could be
      // asked for now: stored chunks held for the pool's room, sections, nodes and bodies' ground that could go out.
      if (!this.plan.atRest || this.plan.held.length > 0 || this.source.refreshes.live > 0) return false;
    } else {
      if (this.source.reads > 0 || this.source.refreshes.live > 0) return false;
      for (const c of this.chunks.values()) if (c.phase === 'reading' || c.phase === 'decoding') return false;
    }
    const out = !quiet;
    if (this.derives?.pending(out) === true || this.mips?.pending(out) === true || this.collision?.pending(out) === true) return false;
    const { wanted, cursor, horizon } = this.source;
    for (let i = cursor; i < wanted.length; i++) {
      const w = wanted[i]!;
      if (w.d2 >= horizon) continue;
      if (!this.chunks.has(chunkKey(this.grid, w.cx, w.cy, w.cz))) return false;
    }
    return true;
  }

  /**
   * How far (cells) the focus may move from where it was at the last {@link update} before an update could choose
   * anything else (stream-quiet.ts), for a streamer with an extent that is {@link idle}(true) after it; 0 when it
   * cannot say so cheaply: no extent, other foci for the level choice, level 0 held or the ring narrowed for speed,
   * near only, relief, a far field, or loads held back by the budget. `held`: the chunks of the extent that hold
   * cells; `collision`: the focus is also the collision ring's one focus, with these bounds.
   */
  quietReach(held?: ChunkBox, collision?: CollisionRingBounds): number {
    const e = this.opts.extent ?? null;
    const mips = this.mips;
    if (e === null || mips === null || this.far !== null || !this.plan.atRest || this.detail.nearOnly || this.source.horizon !== Infinity) return 0;
    if ((this.relief?.ring.n ?? 0) !== 0 || mips.lod.extraFoci.length > 0) return 0;
    return quietReachOf({ grid: this.grid, extent: e, focus: this.focus, lead: this.plan.lead, ring: this.ring, levelRings: mips.lod.levelRings, maxLevel: mips.maxLevel, mipRadii: mips.ringRadii, ...(held === undefined ? {} : { held }), ...(collision === undefined ? {} : { collision }) });
  }

  private poke(): void {
    this.counters.activity++;
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  /**
   * Drops a chunk: cancels its read or job, or unloads it from the store.
   * A resident chunk that may not unload (dirty, or in a save) stays and is
   * retried each update. `evict`: dropped for the budget, not the ring.
   */
  private drop(c: StreamChunk, evict: boolean): boolean {
    if (c.phase === 'resident') {
      const ref = jobRef(this, c);
      if (!this.tracker.canUnload(ref)) {
        this.counters.heldDirty++;
        this.heldOutside.add(c.key);
        return false;
      }
      this.derives?.chunkDropped(c.cx, c.cy, c.cz);
      this.collision?.dropped(c.cx, c.cy, c.cz);
      this.store.dropChunk(c.cx, c.cy, c.cz);
      this.mips?.chunkDropped(c.cx, c.cy, c.cz);
      this.far?.fineNodes.residency();
      this.tracker.unload(ref);
      this.held.chunks -= c.bytes - partBytes(c);
      this.held.derived -= partBytes(c);
      if (this.relief !== null) this.relief.bytes -= reliefPartBytes(c);
      this.source.unloaded(c.key);
      this.counters.unloads++;
      if (evict) this.counters.evictions++;
      this.emit({ type: 'unloaded', cx: c.cx, cy: c.cy, cz: c.cz });
    } else if (c.phase === 'decoding') {
      this.opts.pool.cancel(c.job);
      this.tracker.expireJob(c.job);
      this.counters.cancelledLoads++;
    } else if (c.phase === 'reading') this.counters.cancelledLoads++;
    this.heldOutside.delete(c.key);
    this.chunks.delete(c.key);
    return true;
  }

  private enforceBudget(): void {
    const tables = this.opts.source.memoryBytes();
    // Relief keeps to its own share: its ring shrinks, the world's chunks are never evicted for it.
    this.relief?.fit(this.budgetBytes);
    const budget = this.budgetBytes - (this.relief?.share(this.budgetBytes) ?? 0);
    // The overlay counts but is never evicted: it is the game's changes, not a copy of the files.
    // Mip nodes count too; they leave with the chunks under them. The kit meshes stay as long as the kits do.
    let total = this.held.chunks + this.held.derived - (this.relief?.bytes ?? 0) + this.held.overlay + tables + (this.mips?.bytes ?? 0) + this.pieces.gpuBytes;
    if (total <= budget) {
      if (total < budget * RESUME_BELOW && this.source.horizon !== Infinity) {
        this.source.horizon = Infinity;
        this.source.cursor = 0;
      }
      return;
    }
    const candidates = [...this.chunks.values()].filter((c) => c.phase === 'resident' && this.tracker.canUnload(jobRef(this, c)));
    candidates.sort((a, b) => b.d2 - a.d2 || a.wantedTick - b.wantedTick);
    for (const c of candidates) {
      if (total <= budget * EVICT_TO) break;
      const bytes = c.bytes - reliefPartBytes(c);
      const mips = this.mips?.bytes ?? 0;
      if (!this.drop(c, true)) continue;
      total -= bytes + mips - (this.mips?.bytes ?? 0);
      this.source.horizon = Math.min(this.source.horizon, c.d2);
    }
    if (total > budget) this.counters.overBudgetTicks++;
  }

  /**
   * After an edit changed `changed` in the overlay: move their input stamps
   * (jobs reading them are stale; they do not become dirty, the base is
   * unchanged), recount the overlay, and rebuild what the changed fields
   * feed in the edit's group: the shader data alone of the sections within
   * the shader border of `box` when only material or wetness changed (and
   * the sections holding `box` whole when the paint moved cells to another
   * kit's pieces), else every section within R of `box`. The jobs go out at once (an edit is
   * waited on), and the group swaps when all are back.
   */
  private afterEdit(changed: readonly ChunkCoord[], box: CellBox, parts: number): number {
    for (const ch of changed) this.tracker.invalidated(jobRef(this, ch));
    this.held.overlay = this.overlay.memoryBytes();
    const d = this.derives;
    if (d === null) return 0;
    const group = d.newGroup();
    if (changed.length > 0) {
      d.invalidate(box, 'edit', parts, group);
      if (feedsLevels(parts)) {
        this.mips?.changed(changed, box, group);
        this.far?.fineNodes.changed(changed, true);
      }
    }
    d.request(deriveMsOf(this.opts), true);
    // The drawn nodes the edit changed swap with it: their rebuilds go out now, in the edit lane.
    this.mips?.advanceEdits();
    d.settleGroup(group);
    return group;
  }

  /**
   * Applies an edit command to the overlay on the main thread (small
   * strokes: tens of µs). Every chunk it can touch must be resident, else
   * it is refused before any write; every section within R of the edit (or
   * within the shader border, for a material or wetness change) is rebuilt
   * in the edit lane. Reads see the edit at once; the rebuilt sections swap
   * in together (the `swap` event naming `group`).
   */
  edit(cmd: VoxelEditCommand, stamps?: readonly { readonly id: string; readonly shape: StampShape }[]): EditOutcome & { readonly group: number } {
    const resolve = resolver(stamps);
    const outcome = applyEdit({ store: (g) => (g === this.gridId ? this.overlay : undefined) }, cmd, { stamps: resolve, loaded: (g, cx, cy, cz) => g === this.gridId && this.isResident(cx, cy, cz) });
    const group = this.afterEdit(outcome.chunks, editBounds(this.grid, cmd, resolve), this.pieces.feeds(outcome.parts, outcome.materialSwaps));
    return { ...outcome, group };
  }

  /**
   * Writes cells into the overlay as an edit writes them (the run-time settle's writes, one chunk's a call): each
   * cell's derived parts decided by what changed in it, so liquid moved between air and liquid feeds the liquid part
   * alone and a wetness change the shader data alone, rebuilt round the cells written. Every chunk written must be
   * resident (the caller read the cells from it).
   */
  editCells(writes: CellWrites): { readonly cells: number; readonly group: number } {
    for (let i = 0; i < writes.cells.length; i += 3) {
      const s = this.grid.shift;
      if (!this.isResident(writes.cells[i]! >> s, writes.cells[i + 1]! >> s, writes.cells[i + 2]! >> s)) throw new EditRefused('chunk_not_loaded', `cell (${writes.cells[i]}, ${writes.cells[i + 1]}, ${writes.cells[i + 2]}) is not loaded`);
    }
    const done = writeCells(this.overlay, this.gridId, writes);
    if (done.cells === 0) return { cells: 0, group: 0 };
    const group = this.afterEdit(done.chunks, done.box!, this.pieces.feeds(done.parts, done.materialSwaps));
    return { cells: done.cells, group };
  }

  /**
   * Applies an edit command in a worker (large fills and stamps): the
   * chunks it touches are sent as copies, and the result is adopted only if
   * none of them changed meanwhile (else `superseded`: send it again, the
   * apply is deterministic).
   */
  async editInWorker(cmd: VoxelEditCommand, stamps?: readonly { readonly id: string; readonly shape: StampShape }[]): Promise<{ status: 'done'; cells: number; undo: ChunkUndo[]; group: number } | { status: 'superseded' | 'refused' | 'failed'; message: string }> {
    const resolve = resolver(stamps);
    const touched = editChunks(this.grid, cmd, resolve);
    for (const t of touched) if (cmd.grid !== this.gridId || !this.isResident(t.cx, t.cy, t.cz)) throw new EditRefused('chunk_not_loaded', `chunk (${t.cx}, ${t.cy}, ${t.cz}) of grid ${cmd.grid} is not loaded`);
    const job = this.tracker.beginJob(touched.map((t) => jobRef(this, t)));
    const chunks = touched.map((t) => ({ chunk: { grid: this.gridId, cx: t.cx, cy: t.cy, cz: t.cz }, payload: this.merged.payload(t.cx, t.cy, t.cz) }));
    const transfer: ArrayBuffer[] = [];
    for (const ch of chunks) payloadTransfer(ch.payload, transfer);
    const input: EditInput = { edge: this.grid.edge, command: cmd, chunks, ...(stamps === undefined ? {} : { stamps: stamps.map((s) => ({ id: s.id, shape: s.shape })) }) };
    const o = await this.opts.pool.submit<EditOutput>({ id: job.id, kind: 'edit', lane: 'edit', distance: 0, input, transfer });
    if (o.status !== 'done') {
      this.tracker.expireJob(job.id);
      return { status: o.status === 'refused' ? 'refused' : 'failed', message: 'message' in o ? o.message : o.status };
    }
    if (!this.tracker.acceptResult(job.id).ok) {
      this.counters.staleRefused++;
      return { status: 'superseded', message: 'a chunk changed while the edit ran' };
    }
    const changed: ChunkCoord[] = [];
    for (const ch of o.output.chunks) {
      const { cx, cy, cz } = ch.chunk;
      this.merged.adoptEdited(cx, cy, cz, ch.payload);
      changed.push({ cx, cy, cz });
    }
    const group = this.afterEdit(changed, editBounds(this.grid, cmd, resolve), this.pieces.feeds(o.output.parts, o.output.materialSwaps));
    return { status: 'done', cells: o.output.cells, undo: chunkUndos(decodeUndoRecord(this.grid, o.output.undo)), group };
  }

  /**
   * Reads chunks again because the source changed them (another writer
   * applied and saved an edit). Resident chunks keep their content until the
   * new content lands, then swap it in; chunks still being read or decoded
   * are read again; others load as usual when they are wanted. The far nodes
   * over them stay as they are: the far cache follows a change after its
   * answer, and the caller reads them again (`far.refresh`) once it has.
   *
   * `box`, when the caller knows it (the cells the edit could change,
   * `editBounds`), bounds what is rebuilt: the refreshed chunks and every
   * chunk within the dependency radius of the box. Without it every chunk
   * within the radius of a refreshed chunk's whole extent is rebuilt.
   * `parts` (DERIVED_PART bits, the edit's `EditOutcome.parts`; default
   * all) says what the change makes stale: only the shader data or the
   * liquid part rebuilds those of the chunks within their one-cell border
   * of the box (or of the refreshed chunks) and nothing else, and a change
   * of only the liquid part leaves the coarser levels and the fine far
   * bricks as they are (they draw no liquid, and read it as air). `materialSwaps`
   * (the edit's `EditOutcome.materialSwaps`) tell a shader-only change that
   * keeps every kit piece (wetness, a paint within one kit) from one moving
   * cells to another kit's, which derives the sections holding them whole;
   * without them, while a kit binds a material, a shader-only change counts
   * as the latter.
   *
   * `follow` is a second change of the same answer (the water a stroke
   * wrote after its edit): its chunks are read again too, and each rebuilds
   * `follow.parts` round the follow's cells inside it, apart from the
   * edit's own box and parts, so water that followed a dig across a lake
   * rebuilds the liquid part alone there.
   *
   * Returns the refresh's edit group: what it rebuilds swaps in together,
   * once every resident chunk named has landed again (the `swap` event
   * naming it; 0 when the streamer derives nothing).
   */
  refresh(chunks: readonly ChunkCoord[], box?: CellBox, parts: number = ALL_DERIVED_PARTS, materialSwaps?: readonly number[], follow?: RefreshFollow): number {
    parts = this.pieces.feeds(parts, materialSwaps);
    const followed = new Set((follow?.chunks ?? []).map((c) => `${c.cx},${c.cy},${c.cz}`));
    const all = follow === undefined ? chunks : [...chunks, ...follow.chunks.filter((c) => !chunks.some((d) => d.cx === c.cx && d.cy === c.cy && d.cz === c.cz))];
    this.opts.source.invalidate?.(all);
    const list: StreamChunk[] = [];
    const token = ++this.source.refreshes.seq;
    const group = this.derives?.newGroup() ?? 0;
    for (const ch of all) {
      if (!chunkInWorld(this.grid, ch.cx, ch.cy, ch.cz)) continue;
      const c = this.chunks.get(chunkKey(this.grid, ch.cx, ch.cy, ch.cz));
      if (c === undefined) continue;
      if (c.phase === 'resident') {
        // A refresh still in flight was superseded: its new content lands with this one, so its cells count too.
        if (c.refresh === 0) c.refreshEdits = [];
        if (chunks.includes(ch)) joinEdits(c.refreshEdits, { box: box ?? null, parts });
        const own = follow !== undefined && followed.has(`${ch.cx},${ch.cy},${ch.cz}`) ? boxInChunk(this.grid, follow.box, ch.cx, ch.cy, ch.cz) : null;
        if (own !== null) joinEdits(c.refreshEdits, { box: own, parts: this.pieces.feeds(follow!.parts, materialSwaps) });
        c.refresh = token;
        list.push(c);
        this.derives?.awaitChunk(group, c.cx, c.cy, c.cz);
      } else {
        // Bytes read before the change must not land: forget the chunk, the next update reads it again.
        this.drop(c, false);
        this.source.cursor = 0;
      }
    }
    if (list.length === 0) {
      this.derives?.settleGroup(group);
      return group;
    }
    const versions = list.map((c) => this.tracker.version(jobRef(this, c)));
    this.source.readRefresh(list, token, versions);
    return group;
  }


  /**
   * Sets (null: removes) the passing box of object `id` (collision-pass.ts `collisionPassBox`, in this streamer's
   * lattice): the whole prop cells in it give no collision, every other part reads them as before. The resident
   * chunks the old or the new box reaches are derived again in one group, which it returns (0: nothing changed, or
   * the streamer derives nothing).
   */
  setCollisionPass(id: string, box: Float32Array | null): number {
    const reach = this.passes.set(id, box);
    const d = this.derives;
    if (reach.length === 0 || d === null) return 0;
    const group = d.newGroup();
    const shift = this.grid.shift;
    const done = new Set<string>();
    for (const r of reach) {
      for (let cx = r.minX >> shift; cx <= r.maxX >> shift; cx++) for (let cy = r.minY >> shift; cy <= r.maxY >> shift; cy++) for (let cz = r.minZ >> shift; cz <= r.maxZ >> shift; cz++) {
        const key = `${cx},${cy},${cz}`;
        if (done.has(key) || !this.isResident(cx, cy, cz)) continue;
        done.add(key);
        d.rederiveChunk(cx, cy, cz, group);
      }
    }
    d.request(deriveMsOf(this.opts), true);
    d.settleGroup(group);
    return group;
  }

  /** The passing boxes that reach chunk (cx, cy, cz) (undefined: none). */
  private passNear(cx: number, cy: number, cz: number): Float32Array | undefined {
    if (this.passes.size === 0) return undefined;
    const e = this.grid.edge;
    return this.passes.near({ minX: cx * e, minY: cy * e, minZ: cz * e, maxX: cx * e + e - 1, maxY: cy * e + e - 1, maxZ: cz * e + e - 1 });
  }

  /**
   * Drops every runtime edit (the game quit, or loads another save) and
   * rebuilds what they changed around the resident chunks in one group,
   * which it returns (0: nothing to rebuild, or the streamer derives
   * nothing). Reads see the base at once. `settle` false leaves the group
   * open for more (a restore's entries).
   */
  clearOverlay(settle = true): number {
    const group = this.derives?.newGroup() ?? 0;
    for (const c of this.overlay.changedChunks()) if (this.isResident(c.cx, c.cy, c.cz)) this.rebuildOverrides(c, group);
    this.overlay.clear();
    this.restoring.clear();
    this.held.overlay = 0;
    if (settle) this.settleRebuild(group);
    return group;
  }

  /** Invalidates a resident chunk's jobs and rebuilds, in `group`, the sections around the cells it overrides (bounded by them, as for an edit). */
  private rebuildOverrides(c: ChunkCoord, group: number): void {
    const o = this.overlay.chunkOverrides(c.cx, c.cy, c.cz);
    if (o === null) return;
    this.tracker.invalidated(jobRef(this, c));
    const g = this.grid;
    const s = g.shift;
    const box = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
    for (let k = 0; k < o.count; k++) {
      const i = o.cells[k]!;
      const x = (c.cx << s) | (i >>> (s << 1));
      const y = (c.cy << s) | (i & g.mask);
      const z = (c.cz << s) | ((i >>> s) & g.mask);
      box.minX = Math.min(box.minX, x);
      box.minY = Math.min(box.minY, y);
      box.minZ = Math.min(box.minZ, z);
      box.maxX = Math.max(box.maxX, x);
      box.maxY = Math.max(box.maxY, y);
      box.maxZ = Math.max(box.maxZ, z);
    }
    this.derives?.invalidate(box, 'edit', ALL_DERIVED_PARTS, group);
    this.mips?.changed([c], box, group);
    this.far?.fineNodes.changed([c], true);
  }

  private settleRebuild(group: number): void {
    const d = this.derives;
    if (d === null) return;
    d.request(deriveMsOf(this.opts), true);
    this.mips?.advanceEdits();
    d.settleGroup(group);
  }

  /**
   * The save entries of the runtime edits (save-file.ts): each chunk with
   * overrides against its base as the world's files hold it, keeping the
   * fields in `saved` (a PLANE_BIT mask; default material, role and shape:
   * wetness is not saved). A chunk whose kept fields equal the base gives
   * no entry. Chunks unloaded since they were edited,
   * and those whose files changed and are being read again (a refresh not
   * landed yet), are read from the source again for their base, so the
   * base hashes are of the files as they are now; the entries are then
   * taken in one task, so no edit lands half in a save. Refused (rejects)
   * when such a base cannot be read. A restored save's entries whose chunks
   * have not loaded since are kept as they were restored (their base hash
   * is the one they were made against).
   */
  async saveChunks(saved: number = DEFAULT_SAVED_FIELDS): Promise<SaveChunk[]> {
    const bases = createWorldStore(this.grid, 'save-base');
    const have = new Set<number>();
    // Its store holds the base as the files have it now: resident, with no refresh waiting.
    const current = (c: ChunkCoord): boolean => this.isResident(c.cx, c.cy, c.cz) && this.chunks.get(chunkKey(this.grid, c.cx, c.cy, c.cz))!.refresh === 0;
    // Chunks can unload (or be refreshed) while bases are read: read until every chunk away has its base here.
    for (;;) {
      const away = this.overlay.changedChunks().filter((c) => !current(c) && !have.has(chunkKey(this.grid, c.cx, c.cy, c.cz)));
      if (away.length === 0) break;
      await readBaseChunks(away, bases, { gridId: this.gridId, source: this.opts.source, pool: this.opts.pool, tracker: this.tracker });
      for (const c of away) have.add(chunkKey(this.grid, c.cx, c.cy, c.cz));
    }
    const out: SaveChunk[] = [];
    const scratch = createDenseChunk(this.grid);
    for (const c of this.overlay.changedChunks()) {
      const e = this.overlay.saveChunk(this.gridId, c.cx, c.cy, c.cz, have.has(chunkKey(this.grid, c.cx, c.cy, c.cz)) ? bases : this.store, saved, scratch);
      if (e !== null) out.push(e);
    }
    out.push(...this.restoring.entries());
    return out;
  }
}

/** Bytes of a chunk's relief parts (its sections' relief meshes and their draw). */
function reliefPartBytes(c: StreamChunk): number {
  let n = 0;
  if (c.parts !== null) for (const [name, b] of c.parts) if (StreamRelief.isPart(name)) n += b;
  return n;
}

function resolver(stamps?: readonly { readonly id: string; readonly shape: StampShape }[]): ((id: string) => { shape: StampShape; hash: string } | undefined) | undefined {
  if (stamps === undefined) return undefined;
  const m = new Map(stamps.map((s) => [s.id, { shape: s.shape, hash: stampShapeHash(s.shape) }]));
  return (id) => m.get(id);
}

/**
 * Sections of the engine default edge when assembly rules can derive them
 * (their radius fits a section, the chunk splits into them), else whole
 * chunks.
 */
function defaultSectionEdge(grid: ChunkGrid, rules: AssemblyRuleSet | undefined, radius: number): SectionEdge {
  if (rules === undefined || grid.edge <= DEFAULT_SECTION_EDGE || grid.edge % DEFAULT_SECTION_EDGE !== 0 || radius > DEFAULT_SECTION_EDGE) return grid.edge as SectionEdge;
  return DEFAULT_SECTION_EDGE;
}

function unionBox(a: CellBox, b: CellBox): CellBox {
  return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ) };
}


/**
 * Fine far bricks on or off (far-fine.ts), without a reload: on, the far field draws levels 0–1 past the detail ring
 * from the streamer's chunks and the near field draws only its level-0 ring (no level 1 or 2 is derived or drawn);
 * off, the near field's rings are as they were. A streamer without a far field draws none; one given its own mip
 * rings has the load ring's again.
 */
export function setFineBricks(streamer: VoxelStreamer, on: boolean): void {
  const far = streamer.far;
  if (far === null) return;
  far.setView({ fine: on });
  fineLevelsChanged(streamer);
}

/**
 * The near field, the far field's baked fine levels and the read ring for the fine far levels at hand: built from
 * the chunks (the world's fine build, WebGPU) or baked in the far cache.
 *
 * Fine bricks stand in for the near field's level-1/2 rings past the detail ring only where they draw level 0
 * (0.5 m) there, as the rings' finest level does: where they are built (any bake), or where the cache holds level 0
 * baked for every column round the focus. A world baked to 1 m with nothing built, a bake still under way or stale
 * round the focus, and a world baked to 2 m keep their near rings (and the far field draws out from them, as for a
 * 2 m world): never 1 m or 2 m bricks where the rings drew 0.5 m. Only where level 0 is baked round the focus is no
 * voxel past the detail ring needed: the read ring ends at the detail ring's reach ({@link StreamLod.detailReadReach}).
 */
export function fineLevelsChanged(streamer: VoxelStreamer): void {
  const far = streamer.far;
  if (far === null) return;
  const offered = far.draw === 'bricks' ? (far.cache.source.fineBakeLevel?.() ?? null) : null;
  streamer.readReach.setBaked(offered === 0 ? 0 : null);
  fineDrawChanged(streamer);
}

/** The near rings given up or back, and the far field's baked fine levels drawn or not, as {@link fineLevelsChanged} rules. */
function fineDrawChanged(streamer: VoxelStreamer): void {
  const far = streamer.far;
  if (far === null) return;
  const fine = far.fineNodes.wanted || streamer.readReach.complete;
  far.fineNodes.useBaked(fine);
  setNearOnly(streamer, fine);
}

/**
 * The near field as fine far bricks leave it (true) or with every ring (false): near only, the level choice draws the
 * level-0 ring alone, the coarser levels do no work at all (no downsample, derive or node kept), and level 0 is
 * derived only within the detail ring's reach of a focus; the load ring still reads every chunk the far field's fine
 * nodes are built from. Off, the levels are rebuilt from the resident chunks and level 0 is derived ring-wide again.
 */
export function setNearOnly(streamer: VoxelStreamer, on: boolean): void {
  const mips = streamer.mips;
  streamer.detail.setReach(on && mips !== null ? (cx, cy, cz) => mips.lod.inDetailReach(cx, cy, cz) : null);
  mips?.lod.setNearOnly(on);
  mips?.setDormant(on);
}

/** A cell read to tell a uniform chunk's value (the fine host's `holds`). */
const fineProbe: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

/**
 * Whether a streamer's near field draws a chunk now (a drawn level covers it; without levels, it is resident): the
 * draws it chose were sent to be drawn (a scene's readiness asks it at the focus).
 */
export function nearFieldDraws(streamer: VoxelStreamer, cx: number, cy: number, cz: number): boolean {
  return nearDrawn(streamer.mips, cx, cy, cz, () => streamer.isResident(cx, cy, cz));
}

/** Whether the near field draws a chunk now: a drawn level covers it (without levels: `resident`). */
function nearDrawn(mips: StreamMips | null, cx: number, cy: number, cz: number, resident: () => boolean): boolean {
  if (mips === null) return resident();
  const d = mips.lod.drawn;
  for (let l = 0; l <= mips.maxLevel; l++) if (d.drawn(l, cx >> l, cy >> l, cz >> l)) return true;
  return false;
}
