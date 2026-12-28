/**
 * The far field: the far tree's nodes (far-tree.ts) drawn past the near
 * rings over the whole world, read from the world's far cache and made in
 * the stream's workers as voxel-mip meshes (far-mesh.ts) or as distance
 * bricks a draw ray marches (far-bricks.ts), the selection and its swaps
 * the same for both.
 *
 * - **Where it runs.** Beside the world's streamer, with its pool (far jobs
 *   are the pool's background jobs, a few at a time: the near field's go
 *   first, yet a share of the workers stays the far field's, so it follows
 *   the eye during a fast flight too) and the far cache as its source
 *   (region files of the world's format a level, read by range in Play and
 *   the editor, whole in an export).
 * - **Order.** Nodes are made where the error drawn now is largest (nothing
 *   yet, then a coarse stand-in, then over-fine nodes behind the eye), and
 *   put in by the same order, whole groups up to a byte budget a commit, so
 *   the page's uploads between two frames stay small. The selection runs in
 *   slices of a couple of milliseconds.
 * - **What is drawn.** The selection by screen error ({@link FarSelection},
 *   from the stream focus) over every node the cache keeps: nothing is cut
 *   off at any distance. The near field is not left out of the selection:
 *   the far field draws under the near field everywhere and the draw hides
 *   it where the near field is drawn (by chunk), so a chunk the near field
 *   has not drawn yet still shows its far stand-in, never a hole.
 * - **Changes swap whole.** A node replacing others (a parent closing over
 *   its children, children opening a parent) goes in with their removal
 *   in one event once every new node of the group is meshed: the old
 *   nodes are drawn until then, so no area is drawn twice or not at all.
 * - **Edits.** When the world's files change (`refresh`, after the backend
 *   rebuilt the cache's ancestors of the changed chunks), those ancestors
 *   are read again and they and their neighbours (whose meshes read them)
 *   are meshed again and replaced each alone.
 */
import { FocusQueue, frameSliceMs, readAgain, threadProfiler, UNREACHABLE_WAIT_MS } from '@thirdlight/shared';

import { rulesRef, type AssemblyRuleSet } from './assembly';
import { DISTANCE_BRICK_SAMPLES } from './distance-brick-format';
import { chunksPerRegionSide, VOXEL_SIZE_M, type ChunkCoord, type ChunkGrid, type RegionFootprint } from './coords';
import { FAR_BRICK_BUILD, farBricksBytes, type FarBricks } from './far-bricks';
import { farBrickDirty, farBrickJobCells, farFineOf } from './far-bricks-baked';
import { farBricksGpuBytes } from './far-bricks-shade';
import { FarGpuLedger } from './far-gpu-ledger';
import { FarShown, FarWork } from './far-work';
import { FAR_SEEN_RELEASE_SHARE, FAR_SEEN_RESELECT_MS, FAR_SEEN_TURN_MS, FAR_UNSEEN_ERROR_SCALE, FarSeenLog, type FarSeenWire } from './far-seen';
import { FAR_FINE_COMMIT_BYTES, FAR_FINE_GPU_FORESEEN_BYTES, farFineBytes, farFineDirty, farFineFade, isFarFine, type FarFineCells, type FarFineHost, type FarFineRefused } from './far-fine';
import { FarFineNodes } from './far-fine-nodes';
import { FarEye, insideNearRing, type FarEyeAt } from './far-eye';
import { FarReadCache } from './far-read-cache';
import { farMeshBytes, farNeighbourIndex, type FarMesh, type FarMeshInput } from './far-mesh';
import { FAR_BUDGET_BYTES, FAR_ERROR_PIXELS, farAncestors, farCellPixels, farNodeBox, farNodeDistance, FarNodeIndex, type FarDrawn, type FarSelected } from './far-tree';
import { parseRegionFileName, REGION_ENTRY_BYTES, WORLD_GRID_ID, type RegionByteSource, type RegionChunkRead } from './region-file';
import { RegionChunkSource } from './region-source';
import type { StoredChunk } from './stream-job';
import { mipNodeKey, type MipNode } from './voxel-mips';
import type { FarSeaSource } from './far-sea';
import { SampleRing, type JobOutcome, type WorkerPool } from './worker-pool';

/**
 * How a voxel world is drawn past its near rings: `mesh` (the far tree's
 * nodes meshed from their voxel mips), `bricks` (the same nodes as distance
 * bricks, ray marched) or `off` (nothing past the load ring). Bricks are
 * the far field (the owner's chosen direction, held at the cap on the floor
 * GPU); meshes stay as the fallback a level or a page can switch to.
 */
export const FAR_FIELD_MODES = Object.freeze(['off', 'mesh', 'bricks'] as const);
export type FarFieldMode = (typeof FAR_FIELD_MODES)[number];

/** What a far node is made as: a mesh or bricks. */
export type FarDrawKind = Exclude<FarFieldMode, 'off'>;

/** A far field mode as the far field's view settings: on or off, and what its nodes are made as. */
export function farViewOf(mode: FarFieldMode): { readonly enabled: boolean; readonly draw?: FarDrawKind } {
  return mode === 'off' ? { enabled: false } : { enabled: true, draw: mode };
}

/** The far field mode each tier draws when a level leaves it out. */
export const FAR_FIELD_BY_TIER: Readonly<Record<'low' | 'medium' | 'high', FarFieldMode>> = Object.freeze({ low: 'bricks', medium: 'bricks', high: 'bricks' });

/** The on-screen error (pixels) a far node's cell may make at each tier (more nodes, sharper horizons, higher up). */
export const FAR_ERROR_PIXELS_BY_TIER: Readonly<Record<'low' | 'medium' | 'high', number>> = Object.freeze({ low: 8, medium: 4, high: 3 });

/**
 * GPU bytes each tier's far field may hold in the nodes it draws (bricks: their atlas regions and brick tables;
 * meshes: their buffers). The selection opens nodes by screen error, largest first, while they fit, so the budget is
 * a bound, not a target: on the 8 km test world low draws 50–85 MiB at its error and is never cut, medium ~155 MiB
 * at the town and high ~255 MiB. Sized inside the low tier's memory budget (`LOW_MEMORY_BUDGET_MIB` in
 * project-model); no tier holds less than low (medium and high are not measured on their own hardware yet).
 *
 * It bounds the selection's estimate, not what the field holds: over it, the field selects again at most
 * {@link FAR_OVER_BUDGET_RESELECTS} times and then fills past it (a field with nothing to close still fills), so
 * after a jump (a map jump, a teleport) it is exceeded by design until the nodes the view left close (474 MiB on the
 * town at low). The memory table sums it as a budget, not a hard limit.
 */
export const FAR_GPU_BUDGET_BYTES_BY_TIER: Readonly<Record<'low' | 'medium' | 'high', number>> = Object.freeze({ low: 384 * 2 ** 20, medium: 384 * 2 ** 20, high: 384 * 2 ** 20 });

/** Selections a far field makes again for one eye when what came in was over its GPU budget. */
const FAR_OVER_BUDGET_RESELECTS = 3;

/** The range a level's far field error may take (pixels). */
export const FAR_ERROR_PIXELS_RANGE = Object.freeze({ min: 0.5, max: 16 });

/** Pixels a radian of the view the far field selects for when the host gives none: 720 rows at a 60° vertical field of view. */
export const FAR_VIEW_PIXELS_PER_RADIAN = 720 / (2 * Math.tan(Math.PI / 6));

export { FAR_RESELECT_CELLS, type FarEyeAt, type FarNearRing } from './far-eye';

/** Far mesh jobs in the pool at once, a worker of it and at least: the near field's jobs keep the queue. */
const FAR_JOBS_A_WORKER = 4;
export const FAR_JOBS_IN_FLIGHT = 8;

/** A selection task as a span of its thread (the simulation's) in the frame profiler. */
const FAR_SELECT_SPAN = threadProfiler.span('far selection', 'voxelStream');

/** ms a far field waits after the pool sent a job back unrun before it sends again. */
const FAR_RETRY_MS = 100;


/** ms between pumps an update asks for when nothing came back meanwhile (a job, a read): the pool's room is all that changed. */
const FAR_PUMP_MS = 50;

/** Nodes remembered as read before the memory is cleared (each is read again when next wanted). */
const FAR_READ_DONE_KEPT = 8192;

/** Todo entries one pump looks through (the rest wait for the next). */
const FAR_PUMP_SCAN = 512;

/**
 * ms between two orders of the far field's work while there is work left in the old one: each looks at every node the
 * selection wants, and as nodes go in what is drawn changes many times a second.
 */
const FAR_ORDER_MS = 250;

/** ms meshes that land are gathered before they go in together (one walk of the selection for all of them). */
export const FAR_COMMIT_MS = 250;

/**
 * Bytes of made nodes one commit puts in (whole groups; at least one): what the page uploads between two frames
 * stays a small part of a frame (bricks ~3.6 kB of GPU texels a brick, ~1 kB of them sent), the rest goes in
 * {@link FAR_COMMIT_AGAIN_MS} later.
 */
export const FAR_COMMIT_BYTES = 1024 * 1024;

/** ms to the next commit when one was cut at {@link FAR_COMMIT_BYTES}. */
export const FAR_COMMIT_AGAIN_MS = 50;

/** Nodes whose neighbourhoods one read gathers (the files' runs read together). */
export const FAR_READ_BATCH = 64;

/** Stored node bytes the far field keeps read (what the meshes' aprons read again), least recently used dropped first. */
export const FAR_ENTRY_CACHE_BYTES = 16 * 1024 * 1024;

/** One kept level of a far cache: its region files (sorted names). */
export interface FarCacheLevelFiles {
  readonly level: number;
  readonly regions: readonly string[];
}

/**
 * A far source's reads at this level and past it name the baked bricks of
 * kept level `level − FAR_BAKED_LEVELS` (the far tree has at most
 * `FAR_MAX_LEVEL` levels, so the two never meet).
 */
export const FAR_BAKED_LEVELS = 64;

/**
 * A far source's reads at this level and past it name the liquid channel (far-liquid.ts) of kept level
 * `level − FAR_LIQUID_LEVELS`, past the baked bricks' levels.
 */
export const FAR_LIQUID_LEVELS = 128;

/**
 * A far source's reads at this level and past it name the gas channel (far-gas.ts) of kept level
 * `level − FAR_GAS_LEVELS`, past the liquid channel's levels.
 */
export const FAR_GAS_LEVELS = 192;

/**
 * How long a world's far changes wait for more before the backend builds them (ms; after the command's answer): a
 * drag in the editor sends a move every frame or few (well under this apart), so its moves land in one rebuild of
 * the final place, while a single command's far field is current this long after its answer plus the rebuild itself.
 * A page drawing the far field asks for the far cache this long after its last change, which answers once the rebuild
 * landed, and reads the changed nodes again then.
 */
export const FAR_FOLLOW_SETTLE_MS = 250;

/**
 * A layer compile's far follow gathers its batches until this many chunk columns wait, or
 * {@link FAR_FOLLOW_BATCH_MS} passed since the first, or the compile settles: one rebuild costs seconds whatever it
 * holds (it reads and rewrites each touched level file once), so a world-wide change is a few rebuilds nearest the
 * camera first, not one a compile batch.
 */
export const FAR_FOLLOW_BATCH_COLUMNS = 256;
/** How long a layer compile's far follow gathers at most before it rebuilds (ms). */
export const FAR_FOLLOW_BATCH_MS = 10_000;
/**
 * Chunk columns a world held by an edit mode gathers at most before they are built all the same (a square kilometre):
 * strokes by hand stay under it for a whole session, while a change of the whole of a large world would gather
 * millions of chunks in memory.
 */
export const FAR_FOLLOW_HELD_COLUMNS = 4096;
/**
 * What a read of the far cache builds first of the changes the cache waits for: `always`, all of them, so it is
 * answered as the world is now; `unheld`, all of them unless an edit mode holds the world (refused `far_cache_held`
 * then); `never`, none (the cache as it stands, with the sea's mask as the last change left it).
 */
export type FarSettle = 'always' | 'unheld' | 'never';
/** The refusals of a far cache read that hold for a while only (its reader asks again): it is being built, or an edit mode holds it. */
export const FAR_LATER_CODES: ReadonlySet<string> = new Set(['far_cache_building', 'far_cache_held']);

/**
 * Far nodes a re-read after an edit reads at once, nearest the eye first (the shared moving-focus queue's rings, a
 * chunk wide): a world-wide change's nodes are read and meshed again round the camera before the horizon, each slice
 * drawn while the next is read.
 */
export const FAR_REREAD_SLICE = 64;

/** Where a far field reads the far cache's nodes. */
export interface FarNodeSource {
  readonly grid: ChunkGrid;
  readonly minLevel: number;
  readonly maxLevel: number;
  /** Every kept node that holds anything, with its stored bytes. */
  index(): Promise<FarNodeIndex>;
  /**
   * Nodes of one level as stored (one result each, in the order asked); a level of
   * {@link FAR_BAKED_LEVELS} and more reads that kept level's baked bricks.
   */
  read(level: number, nodes: readonly ChunkCoord[]): Promise<RegionChunkRead[]>;
  /** Whether the cache holds a kept level's bricks baked (absent or false: they are built here, from the nodes). */
  baked?(level: number): boolean;
  /** Whether the cache holds a kept level's liquid channel (absent or false: no far water is drawn at that level). */
  liquid?(level: number): boolean;
  /** Whether the cache holds a kept level's gas channel (absent or false: no far fog is drawn at that level). */
  gas?(level: number): boolean;
  /**
   * Whether a fine node's (level 0 or 1) bricks are baked: its level's region column is (absent: no fine level is). Its
   * entry is read at {@link FAR_BAKED_LEVELS} past its level, as a kept level's baked bricks are.
   */
  fineBaked?(n: MipNode): boolean;
  /**
   * The finest fine level the cache offers baked, whole or by the region columns baked so far (null or absent: none);
   * {@link fineBaked} tells a node's column.
   */
  fineBakeLevel?(): number | null;
  /** Forgets what it holds of these nodes' files (they were rewritten). */
  invalidate(level: number, nodes: readonly ChunkCoord[]): void;
  memoryBytes(): number;
  /**
   * The world's sea as far water draws it past the far nodes (far-sea.ts; absent or null: no sea, or its mask not read
   * yet). The same object while it holds; another when the sea or its mask changed.
   */
  sea?(): FarSeaSource | null;
  /**
   * Whether the server is building the cache now (absent or false: it is not, or the source cannot tell, as a shipped
   * cache cannot). While it is, {@link index} stays pending and the far field holds no scene's ready: past the rings
   * stays empty until it lands.
   */
  building?(): boolean;
  /** Why the cache is not there yet, in the server's own words, while {@link building} (absent or null: none given). */
  buildingWords?(): string | null;
}

export interface RegionFarSourceOptions {
  readonly worldId: Uint8Array;
  readonly grid: ChunkGrid;
  readonly footprint: RegionFootprint;
  readonly minLevel: number;
  readonly maxLevel: number;
  readonly levels: readonly FarCacheLevelFiles[];
  /** The kept levels whose bricks the cache holds baked, and their region files (none: built from the nodes). */
  readonly bricks?: readonly FarCacheLevelFiles[];
  /**
   * The fine levels (below `minLevel`) baked, their region files and the region columns baked so far (`rx,rz` at the
   * level's node coordinates; absent: every column, a level shipped whole). Read as `bricks` are.
   */
  readonly fine?: ReadonlyArray<FarCacheLevelFiles & { readonly columns?: readonly string[] }>;
  /** The kept levels' liquid channel, and their region files (none: the cache has none, no far water). */
  readonly liquid?: readonly FarCacheLevelFiles[];
  /** The kept levels' gas channel, and their region files (none: the cache has none, no far fog). */
  readonly gas?: readonly FarCacheLevelFiles[];
  /** A level's region file by name (null: not listed, all air); `level` past {@link FAR_BAKED_LEVELS}: a baked bricks file, past {@link FAR_LIQUID_LEVELS} a liquid channel file, past {@link FAR_GAS_LEVELS} a gas channel file. */
  open(level: number, name: string): RegionByteSource | null;
  /** Region tables kept open a level. */
  readonly maxOpen: number;
}

/**
 * A far cache read through region files a level (the far cache stores a
 * level's nodes as chunks of the world's format, layout stacked): the index
 * from every listed file's table, nodes by range.
 */
export function regionFarSource(o: RegionFarSourceOptions): FarNodeSource {
  const sources = new Map<number, RegionChunkSource>();
  const listed = new Map<number, Set<string>>();
  const addLevel = (level: number, regions: readonly string[]): Set<string> => {
    const names = new Set(regions);
    sources.set(level, new RegionChunkSource({ worldId: o.worldId, gridId: WORLD_GRID_ID, grid: o.grid, layout: 'stacked', footprint: o.footprint, maxOpen: o.maxOpen, open: (name) => (names.has(name) ? o.open(level, name) : null) }));
    return names;
  };
  for (const l of o.levels) listed.set(l.level, addLevel(l.level, l.regions));
  for (const l of o.bricks ?? []) addLevel(FAR_BAKED_LEVELS + l.level, l.regions);
  for (const l of o.liquid ?? []) addLevel(FAR_LIQUID_LEVELS + l.level, l.regions);
  const gasListed = new Map<number, Set<string>>();
  for (const l of o.gas ?? []) gasListed.set(l.level, addLevel(FAR_GAS_LEVELS + l.level, l.regions));
  // A fine level's node lies in the region column of its level's node coordinates, as its files tile them.
  const fineColumns = new Map<number, ReadonlySet<string> | null>();
  for (const l of o.fine ?? []) {
    if (l.level >= o.minLevel) continue;
    addLevel(FAR_BAKED_LEVELS + l.level, l.regions);
    fineColumns.set(l.level, l.columns === undefined ? null : new Set(l.columns));
  }
  const side = chunksPerRegionSide(o.grid, o.footprint);
  // From the coarsest fine level down (a bake runs level 1 first): the finest offered.
  let fineBakeLevel: number | null = null;
  for (let l = o.minLevel - 1; l >= 0 && fineColumns.has(l); l--) fineBakeLevel = l;
  const levelSource = (level: number): RegionChunkSource => {
    const s = sources.get(level);
    if (s === undefined) throw new RangeError(`far level ${level} is not kept`);
    return s;
  };
  return {
    grid: o.grid,
    minLevel: o.minLevel,
    maxLevel: o.maxLevel,
    async index(): Promise<FarNodeIndex> {
      const idx = new FarNodeIndex(o.grid, o.minLevel, o.maxLevel);
      const walk = async (level: number, names: ReadonlySet<string>, src: RegionChunkSource, each: (n: MipNode, bytes: number) => void): Promise<void> => {
        await Promise.all(
          [...names].map(async (name) => {
            const at = parseRegionFileName('stacked', name);
            if (at === null) return;
            const t = await src.table(at.rx, at.ry, at.rz);
            if (t === null) return;
            const k = { cx: 0, cy: 0, cz: 0 };
            for (let i = 0; i < t.size; i++) {
              t.coordOf(i, k);
              each({ level, nx: k.cx, ny: k.cy, nz: k.cz }, t.storedBytes(i) + REGION_ENTRY_BYTES);
            }
          }),
        );
      };
      for (const [level, names] of listed) await walk(level, names, levelSource(level), (n, bytes) => idx.add(n, bytes));
      // A node holding a gas run's top and nothing the levels keep (a bank over the node row of its ground) is drawn
      // for its fog: in the index with its channel's bytes.
      for (const [level, names] of gasListed) {
        if (!listed.has(level)) continue;
        await walk(level, names, levelSource(FAR_GAS_LEVELS + level), (n, bytes) => {
          if (!idx.has(n)) idx.add(n, bytes);
        });
      }
      return idx;
    },
    read: (level, nodes) => levelSource(level).read(nodes),
    baked: (level) => sources.has(FAR_BAKED_LEVELS + level),
    liquid: (level) => sources.has(FAR_LIQUID_LEVELS + level),
    gas: (level) => sources.has(FAR_GAS_LEVELS + level),
    fineBaked: (n) => {
      if (!fineColumns.has(n.level)) return false;
      const cols = fineColumns.get(n.level)!;
      return cols === null || cols.has(`${Math.floor(n.nx / side)},${Math.floor(n.nz / side)}`);
    },
    fineBakeLevel: () => fineBakeLevel,
    invalidate: (level, nodes) => levelSource(level).invalidate(nodes),
    memoryBytes: () => {
      let n = 0;
      for (const s of sources.values()) n += s.memoryBytes();
      return n;
    },
  };
}

/** A far node's draw. */
export interface FarNodeDraw {
  readonly level: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /**
   * Its mesh (the `mesh` mode), its bricks (the `bricks` mode) or, for a fine node (levels 0–1, far-fine.ts), the
   * cell block the page builds its bricks from: exactly one is present.
   */
  readonly mesh?: FarMesh;
  readonly bricks?: FarBricks;
  readonly fine?: FarFineCells;
  /** Its liquid channel's surface as rectangles (far-liquid-build.ts `farLiquidRects`; absent: no liquid on top in it). */
  readonly liquid?: Uint16Array;
  /** Its gas channel's runs as boxes (far-gas-build.ts `farGasBoxes`; absent: no gas run's top in it). */
  readonly gas?: Uint16Array;
}

/** The far nodes drawn changed: these go in (a node again: its draw is replaced) and these go, between the same two frames. */
export interface FarEvent {
  readonly type: 'far';
  /** The event's number (1 up): a round of visibility feedback names the last one its frame drew ({@link FarSeenWire.farSeq}). */
  readonly seq: number;
  readonly added: readonly FarNodeDraw[];
  readonly removed: readonly MipNode[];
  /** With fine nodes on: where their textures fade to the far palette's colour (metres from the eye, far-fine.ts `farFineFade`). */
  readonly fineFade?: readonly [number, number];
}

export interface FarFieldOptions {
  readonly source: FarNodeSource;
  /** Whether anything is drawn (default true): off, every far draw goes and nothing is read or meshed. */
  readonly enabled?: boolean;
  /** What nodes are made as (default `mesh`); a change makes every drawn node again, swapped in node by node. */
  readonly draw?: FarDrawKind;
  /** On-screen error a drawn node's cell may make (pixels; {@link FAR_ERROR_PIXELS}). */
  readonly errorPixels?: number;
  /** Pixels a radian of the view ({@link FAR_VIEW_PIXELS_PER_RADIAN}). */
  readonly pixelsPerRadian?: number;
  /** Stored bytes of the nodes drawn at once ({@link FAR_BUDGET_BYTES}). */
  readonly budgetBytes?: number;
  /** GPU bytes the drawn nodes may hold (default the medium tier's, {@link FAR_GPU_BUDGET_BYTES_BY_TIER}). */
  readonly gpuBudgetBytes?: number;
  /** ms an unseen node keeps its detail ({@link FAR_SEEN_TURN_MS}); feedback comes through {@link FarField.feedback}. */
  readonly seenTurnMs?: number;
  /**
   * Fine bricks (default off; bricks only, with a host that has the chunks): levels 0–1 drawn past the near field's
   * detail ring from the streamer's chunks, their bricks built on the page's GPU (far-fine.ts).
   */
  readonly fine?: boolean;
  /**
   * Metres within which level-1 nodes open into baked level-0 nodes whatever their error (absent: by the error alone):
   * baked 0.5 m bricks cost no build, only memory and drawing, so a tier holds them farther than its error would.
   */
  readonly fineHoldM?: number;
  /** Share of the fine fade's end where fine bricks' textures begin to fade (absent: far-fine.ts `FAR_FINE_FADE_START_SHARE`). */
  readonly fineFadeShare?: number;
}

/**
 * Wanted nodes outside the near field's cylinder still drawn by a coarser stand-in: how many (`coarse`: two or more
 * levels coarser), the nearest of those (metres from the eye), and the largest error a stand-in makes in pixels
 * with the error its wanted node would make there.
 */
export interface FarStandIns {
  readonly pending: number;
  readonly coarse: number;
  readonly nearestCoarseM: number | null;
  readonly worstPx: number;
  readonly wantedPx: number;
}

/** What the far field takes from the world it draws for. */
export interface FarFieldHost {
  readonly grid: ChunkGrid;
  readonly pool: WorkerPool;
  /** Ids for the far field's jobs (the pool's {@link WorkerPool.nextJobId}). */
  jobId(): number;
  readonly rules: AssemblyRuleSet;
  /** Where fine nodes' cells come from (absent: no fine bricks). */
  readonly fine?: FarFineHost;
  /** The far index was read (what the cache bakes is known from then). */
  indexed?(): void;
}

interface Ready {
  /** Null: the node draws nothing. */
  readonly made: { readonly mesh?: FarMesh; readonly bricks?: FarBricks; readonly fine?: FarFineCells; readonly liquid?: Uint16Array; readonly gas?: Uint16Array } | null;
  /** Its GPU bytes where it is drawn. */
  readonly gpu: number;
}

/** GPU bytes a made node holds where it is drawn. */
function madeGpuBytes(made: Ready['made']): number {
  return made === null ? 0 : (made.mesh !== undefined ? farMeshBytes(made.mesh) : 0) + (made.bricks !== undefined ? farBricksGpuBytes(made.bricks) : 0) + (made.fine !== undefined ? FAR_FINE_GPU_FORESEEN_BYTES : 0) + (made.liquid?.byteLength ?? 0) + (made.gas?.byteLength ?? 0);
}

/** The finest baked fine level a far field draws now (null: none drawn, or none offered): {@link FarFineNodes.useBaked}. */
function fineBakeLevelDrawn(fine: FarFineNodes, draw: FarDrawKind, source: FarNodeSource): number | null {
  return fine.bakedOn && draw === 'bricks' ? (source.fineBakeLevel?.() ?? null) : null;
}

/**
 * One world's far field ({@link FarFieldOptions}); `update` after a view
 * moves (`setEyes`), `refresh` when the world's files changed.
 */
export class FarField {
  private index: FarNodeIndex | null = null;
  private failed: string | null = null;
  /** A cache build was reported ({@link buildingNote}); cleared once it is not building. */
  private buildNoted = false;
  /** The eye, the near ring round it and the selection made from there. */
  private readonly look = new FarEye();
  /** Nodes drawn now (null mesh: drawn as nothing, a node of air surfaces). */
  private readonly shown = new FarShown();
  /** The drawn nodes that show water. */
  private readonly wet = new Set<string>();
  /** The drawn and made nodes' GPU bytes, and the budget's bookkeeping. */
  private readonly gpu = new FarGpuLedger();
  /** Meshes made for target nodes, waiting for their group. */
  private readonly ready = new Map<string, Ready>();
  /** Nodes whose draw must be made again (an edit): replaced alone when ready. */
  private readonly stale = new Set<string>();
  private readonly jobs = new Map<string, { id: number; stamp: number }>();
  private readonly stamps = new Map<string, number>();
  /** Stored nodes read, least recently used first. */
  private readonly read = new FarReadCache(FAR_ENTRY_CACHE_BYTES);
  private reading = false;
  /** When the last pump ran (an update between events pumps at most every {@link FAR_PUMP_MS}). */
  private pumpedAt = -Infinity;
  /** Target nodes to mesh, in order ({@link todoList}), and how far {@link pump} got through them. */
  private readonly work = new FarWork();
  /** A job came back unrun (a busy pool): nothing is sent for {@link FAR_RETRY_MS}. */
  private waitUpdate = false;
  private commitTimer: ReturnType<typeof setTimeout> | null = null;
  /** Edits whose nodes are being read again. */
  private rereads = 0;
  private closed = false;
  private readonly listeners: Array<(e: FarEvent) => void> = [];
  private readonly waiters: Array<() => void> = [];
  /**
   * Selection ms and mesh worker µs; ms a far job waited in the pool's queue and a batch of neighbourhoods took to
   * read; ms the far field's own work took on the world's thread (a pump's scan, a commit's walk).
   */
  readonly samples = { selectMs: new SampleRing(), meshUs: new SampleRing(), queueMs: new SampleRing(), readMs: new SampleRing(), pumpMs: new SampleRing(), commitMs: new SampleRing() };
  readonly counters = { selections: 0, orders: 0, meshes: 0, events: 0, reads: 0, edits: 0, triangles: 0, bricks: 0, unrun: 0, swappedIn: 0, swappedOut: 0, commitsCut: 0, seenReselects: 0, fineSent: 0, fineBytes: 0, readBytes: 0, bakedReads: 0, bakedReadBytes: 0 };
  /** The fine nodes (levels 0–1 from the streamer's chunks, far-fine.ts): `fineNodes.changed` after an edit, `residency` as chunks come and go. */
  readonly fineNodes: FarFineNodes;
  /** When (ms since the far field was made) its stages first happened: the index read, a job sent, a node drawn. */
  readonly firsts: { index: number | null; job: number | null; drawn: number | null } = { index: null, job: null, drawn: null };
  private readonly made = performance.now();
  /** GPU bytes of the far draws, as the page reports them. */
  gpuBytes = 0;
  /** What the draws reported seen (visibility feedback; none: every node counts as seen). */
  readonly seen: FarSeenLog;

  /**
   * What reads the far cache beside the far field (the coarse floor, far-ground.ts): its source and its index once
   * read (null before).
   */
  readonly cache: { readonly source: FarNodeSource; index(): FarNodeIndex | null };

  /** The world's sea as far water draws it past the far nodes ({@link FarNodeSource.sea}; null: none). */
  sea(): FarSeaSource | null {
    return this.opts.source.sea?.() ?? null;
  }

  constructor(
    private readonly opts: FarFieldOptions,
    private readonly host: FarFieldHost,
  ) {
    this.cache = { source: opts.source, index: () => this.index };
    this.fineNodes = new FarFineNodes({
      grid: host.grid,
      fine: host.fine,
      wanted: () => this.opts.fine === true && this.draw === 'bricks',
      baked: () => (this.draw === 'bricks' && opts.source.fineBaked !== undefined ? { baked: (n) => opts.source.fineBaked!(n) } : null),
      held: (key) => this.shown.has(key) || this.look.target.has(key),
      remake: (key) => this.remake(key),
      made: (key, fine) => {
        this.ready.set(key, { made: fine === null ? null : { fine }, gpu: fine === null ? 0 : FAR_FINE_GPU_FORESEEN_BYTES });
        this.commitSoon();
      },
      rework: () => {
        this.work.todo = null;
        if (!this.closed) void this.pump();
      },
      reselect: () => {
        this.look.due = true;
        setTimeout(() => this.update(), 0);
      },
    });
    this.seen = new FarSeenLog(opts.seenTurnMs ?? FAR_SEEN_TURN_MS, opts.source.maxLevel, host.grid.edge);
    // A closed pool hands every job back unrun, and an unrun job is sent again: a far field left with it would do that
    // for as long as the page is open, and keep the world it belongs to in memory.
    host.pool.onClose(() => this.close());
    this.reached(() => opts.source.index()).then(
      (idx) => {
        this.index = idx;
        this.fineNodes.setIndex(idx);
        this.firsts.index = performance.now() - this.made;
        this.host.indexed?.();
        this.look.due = true;
        this.update();
      },
      (e: unknown) => {
        this.failed = e instanceof Error ? e.message : String(e);
        this.wake();
      },
    );
  }

  on(listener: (e: FarEvent) => void): void {
    this.listeners.push(listener);
  }

  /** Why the far cache could not be read (null: it was, or is being read). */
  get problem(): string | null {
    return this.failed;
  }

  /** Whether the far cache is being built where it is served ({@link FarNodeSource.building}). */
  get building(): boolean {
    return this.opts.source.building?.() === true;
  }

  /**
   * The server's words for a cache build the first time they are asked during that build (null: not building, or given
   * already for this build): one report a build, given again for a later one.
   */
  buildingNote(): string | null {
    const building = this.building;
    const first = building && !this.buildNoted;
    this.buildNoted = building;
    return first ? (this.opts.source.buildingWords?.() ?? 'the far cache is being built where it is served') : null;
  }

  /**
   * Whether the far field holds a scene's ready back: until its first nodes are drawn, unless there is nothing to wait
   * for — its cache being built (it may take minutes; asked again each time, so a cache landing while a scene still
   * waits holds it again until drawn), unreadable, the far field off, or an index read with no node in it. A pending
   * index on a source not building holds (a shipped cache is being read).
   */
  get holdsReady(): boolean {
    if (this.building || this.failed !== null || this.opts.enabled === false) return false;
    if (this.index !== null && this.index.counts().every((n) => n === 0)) return false;
    return this.firsts.drawn === null;
  }

  /** Where the far field is looked at from (world cells; one place at least), and the near field's load cylinder round each. */
  setEyes(eyes: readonly FarEyeAt[]): void {
    this.seen.near = eyes;
    if (this.look.move(eyes)) this.gpu.overReselects = 0;
  }

  /** The selection's settings changed (a quality level): selects again. */
  setView(o: Pick<FarFieldOptions, 'enabled' | 'errorPixels' | 'budgetBytes' | 'gpuBudgetBytes' | 'pixelsPerRadian' | 'draw' | 'fine' | 'fineHoldM' | 'fineFadeShare'>): void {
    const drawWas = this.opts.draw ?? 'mesh';
    Object.assign(this.opts as { -readonly [K in keyof FarFieldOptions]: FarFieldOptions[K] }, o);
    this.gpu.overReselects = 0;
    if ((this.opts.draw ?? 'mesh') !== drawWas) this.remakeAll();
    this.look.due = true;
    this.update();
  }

  /** A node's draw is made again (its old one stays until the new one replaces it). */
  private remake(key: string): void {
    this.stamps.set(key, (this.stamps.get(key) ?? 0) + 1);
    this.ready.delete(key);
    const j = this.jobs.get(key);
    if (j !== undefined) {
      this.host.pool.cancel(j.id);
      this.jobs.delete(key);
    }
    if (this.shown.has(key)) this.stale.add(key);
  }

  /** Every node is made again (the draw kind changed): each drawn one stays until its new draw replaces it. */
  private remakeAll(): void {
    for (const key of new Set([...this.shown.keys(), ...this.look.wanted.keys(), ...this.look.target.keys(), ...this.jobs.keys()])) {
      this.stamps.set(key, (this.stamps.get(key) ?? 0) + 1);
      if (this.shown.has(key)) this.stale.add(key);
    }
    for (const j of this.jobs.values()) this.host.pool.cancel(j.id);
    this.jobs.clear();
    this.ready.clear();
    this.work.todo = null;
  }

  /** The page let go of every node it drew (its graphics device was lost): all are made and sent again. */
  again(): void {
    if (this.closed) return;
    this.remakeAll();
    this.look.due = true;
    this.update();
  }

  /** What nodes are made as now. */
  get draw(): FarDrawKind {
    return this.opts.draw ?? 'mesh';
  }

  /**
   * The nodes a node's job reads: for bricks built from finer cells the block
   * of descendants that many levels down covering it and one of theirs round
   * it (the build reads nothing else), else (meshes, and bricks at the lowest
   * kept level) itself and its 26 neighbours.
   */
  private reads(n: MipNode): MipNode[] {
    const sides = [this.liquidReadOf(n), this.gasReadOf(n)].filter((m): m is MipNode => m !== null);
    const b = this.bakedReadOf(n);
    if (b !== null) return [b, ...sides];
    const f = farFineOf(n, this.draw === 'bricks' ? FAR_BRICK_BUILD.scale : 1, this.index?.minLevel ?? Infinity);
    if (f !== null) return [...f.nodes, ...sides];
    const out: MipNode[] = [...sides];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) out.push({ level: n.level, nx: n.nx + dx, ny: n.ny + dy, nz: n.nz + dz });
    return out;
  }


  /**
   * A node's liquid channel entry (null: none read): bricks of a kept level whose channel the cache holds. Fine nodes
   * and the mesh fallback draw no far water.
   */
  private liquidReadOf(n: MipNode): MipNode | null {
    return this.draw === 'bricks' && !isFarFine(n) && this.opts.source.liquid?.(n.level) === true ? { level: FAR_LIQUID_LEVELS + n.level, nx: n.nx, ny: n.ny, nz: n.nz } : null;
  }

  /** A node's gas channel entry (null: none read), as {@link liquidReadOf}: fine nodes and the mesh fallback draw no far fog. */
  private gasReadOf(n: MipNode): MipNode | null {
    return this.draw === 'bricks' && !isFarFine(n) && this.opts.source.gas?.(n.level) === true ? { level: FAR_GAS_LEVELS + n.level, nx: n.nx, ny: n.ny, nz: n.nz } : null;
  }

  /** A node's baked entry: a kept level's bricks, or a fine node read from the cache's baked levels (null: built). */
  private bakedReadOf(n: MipNode): MipNode | null {
    if (!isFarFine(n)) return bakedRead(this.opts.source, this.draw, n);
    return this.fineNodes.readBaked(n) ? { level: FAR_BAKED_LEVELS + n.level, nx: n.nx, ny: n.ny, nz: n.nz } : null;
  }

  /** Selects again if the eye moved far enough, and starts the meshes the selection needs. */
  update(): void {
    if (this.closed || this.index === null) return;
    if (this.look.due && this.look.running === null) {
      this.look.take();
      if (this.opts.enabled === false) this.selected(null);
      else {
        const coarseGpu = this.gpu.foresee();
        const fineIndex = this.fineNodes.selectIndex;
        const fine = fineIndex !== null;
        fineIndex?.selecting();
        // A fine node's bricks are built on the page: foreseen at a fixed size (the ledger's ratio is the stored nodes').
        const gpuBytesOf = fine ? (n: MipNode, stored: number) => (isFarFine(n) ? FAR_FINE_GPU_FORESEEN_BYTES : coarseGpu(n, stored)) : coarseGpu;
        const at = (this.seen.selectingAt = performance.now());
        // Unseen nodes are released only near the GPU budget: below it they keep their detail and only wait behind.
        const unseen = this.seen.running(at) && this.liveGpu >= FAR_SEEN_RELEASE_SHARE * this.gpuBudget ? (n: MipNode) => this.seen.unseen(n, at) : undefined;
        // Baked level 0 is held to the tier's reach (levels 2 and 1 open over it there): it costs no build, only memory and drawing.
        const hold = fine && this.opts.fineHoldM !== undefined && fineBakeLevelDrawn(this.fineNodes, this.draw, this.opts.source) === 0 ? this.opts.fineHoldM / VOXEL_SIZE_M : undefined;
        this.look.start(fineIndex ?? this.index, { pixelsPerRadian: this.opts.pixelsPerRadian ?? FAR_VIEW_PIXELS_PER_RADIAN, errorPixels: this.opts.errorPixels ?? FAR_ERROR_PIXELS, budgetBytes: this.opts.budgetBytes ?? FAR_BUDGET_BYTES, gpuBudgetBytes: this.gpuBudget, gpuBytesOf, near: null, ...(unseen !== undefined ? { unseen, unseenScale: FAR_UNSEEN_ERROR_SCALE } : {}), ...(hold !== undefined ? { openWithin: [undefined, hold, hold] } : {}) });
        this.selectStep();
      }
      return;
    }
    // Between events (a job back, a read done, a selection) the pool's room is all that can change: looked at now and then.
    if (performance.now() - this.pumpedAt >= FAR_PUMP_MS) void this.pump();
  }

  /**
   * Runs the selection for at most the frame arbiter's `farSelect` slice and goes on in a later task until it is done (a
   * selection of thousands of nodes takes 10–30 ms: whole, it held the world's thread for frames at a time while the
   * eye moved). The drawn nodes and the jobs follow the last finished selection meanwhile.
   */
  private selectStep(): void {
    const s = this.look.running;
    if (s === null || this.closed) return;
    const t0 = performance.now();
    const slice = frameSliceMs('farSelect');
    const span = threadProfiler.now();
    for (;;) {
      const r = s.steps.next();
      if (r.done === true) {
        s.ms += performance.now() - t0;
        threadProfiler.add(FAR_SELECT_SPAN, span, performance.now() - t0);
        this.samples.selectMs.add(s.ms);
        this.look.running = null;
        this.selected(r.value);
        // The eye moved on meanwhile: the next selection starts at the next update.
        return;
      }
      if (performance.now() - t0 >= slice) break;
    }
    s.ms += performance.now() - t0;
    threadProfiler.add(FAR_SELECT_SPAN, span, performance.now() - t0);
    setTimeout(() => this.selectStep(), 0);
  }

  /** A selection finished: it is the target; jobs for nodes it no longer holds go. */
  private selected(sel: FarSelected | null): void {
    this.counters.selections++;
    this.gpu.selected = sel?.gpuBytes ?? 0;
    this.gpu.held = sel?.heldByBudget ?? 0;
    this.look.wanted = new Map((sel?.drawn ?? []).map((d) => [mipNodeKey(d.node), d]));
    const at = this.seen.selectingAt;
    this.seen.selectedUnseen = new Set();
    if (this.seen.running(at) && this.liveGpu >= FAR_SEEN_RELEASE_SHARE * this.gpuBudget) for (const [key, d] of this.look.wanted) if (this.seen.unseen(d.node, at)) this.seen.selectedUnseen.add(key);
    this.restep();
    this.commitSoon();
    void this.pump();
  }

  /**
   * The next nodes toward the selection from what is drawn ({@link FarEye.target}): a wanted node is made itself when it is
   * drawn, nothing is drawn over it, its stand-in is one level coarser, or the step between is not kept; else the
   * stand-in's child over it is made first. Jobs and made nodes no step needs go.
   */
  private restep(): void {
    const next = new Map<string, FarDrawn>();
    const over = (this.work.standIns = new Map());
    const ppr = this.opts.pixelsPerRadian ?? FAR_VIEW_PIXELS_PER_RADIAN;
    for (const [key, d] of this.look.wanted) {
      const a = this.shown.has(key) ? null : drawnAbove(this.shown, d.node, this.index?.maxLevel ?? d.node.level);
      if (a !== null) over.set(key, a);
      if (a === null || a - d.node.level < 2 || this.index === null) {
        next.set(key, d);
        continue;
      }
      const up = a - 1 - d.node.level;
      const step: MipNode = { level: a - 1, nx: d.node.nx >> up, ny: d.node.ny >> up, nz: d.node.nz >> up };
      const sk = mipNodeKey(step);
      if (next.has(sk)) continue;
      if (!(this.fineNodes.has(step) ?? this.index.has(step))) {
        next.set(key, d);
        continue;
      }
      const distance = farNodeDistance(this.host.grid, step, ...this.look.eyes.map((e) => e.at));
      over.set(sk, a);
      next.set(sk, { node: step, errorPixels: farCellPixels(step.level, distance, ppr), distance, bytes: this.index.bytesOf(step), nearOverlap: false });
    }
    this.look.target = next;
    for (const [key, j] of this.jobs) {
      if (this.look.target.has(key)) continue;
      this.host.pool.cancel(j.id);
      this.jobs.delete(key);
    }
    for (const key of [...this.ready.keys()]) if (!this.look.target.has(key)) this.ready.delete(key);
    this.work.old = true;
  }


  /** GPU bytes the drawn nodes may hold. */
  get gpuBudget(): number {
    return this.opts.gpuBudgetBytes ?? FAR_GPU_BUDGET_BYTES_BY_TIER.medium;
  }

  /** GPU bytes of the drawn nodes and of those made and waiting to go in. */
  private get liveGpu(): number {
    let n = this.gpu.drawn;
    for (const r of this.ready.values()) n += r.gpu;
    return n;
  }

  /** Puts in what is ready a little later, once for everything that lands meanwhile (a commit walks the whole selection). */
  private commitSoon(ms = FAR_COMMIT_MS): void {
    if (this.commitTimer !== null || this.closed) return;
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      if (!this.closed) this.commit();
    }, ms);
  }

  /**
   * The target nodes still to make, the largest error drawn in their place now first (made again after a
   * selection or an edit): where nothing is drawn yet, then where a coarse ancestor stands in (its cell's error
   * at the node's distance, in pixels), then where finer nodes are drawn than the selection wants (a node behind
   * the eye closing over its children: the threshold's worth, so it gives memory back before the small refinements;
   * over the GPU budget before every refinement); nearest first among equals. Nodes wholly inside the near field's
   * load cylinder go after all others: the near field draws over them once its chunks are in, so the far work goes
   * to the nodes round its edge first (not where the stand-in shows water: past its detail ring the near field draws
   * ground alone, and the far water over it is in full view). With visibility feedback a stand-in seen lately counts
   * by the error it was seen at (its nearest pixel's), and nodes the eye has not met for a turn window go after the
   * seen ones: what the eye sees too coarse is refined first. Once what is drawn has changed the order is made again
   * {@link FAR_ORDER_MS} after the last, or as soon as nothing of the old one is left (`now`: at once).
   */
  private todoList(now = false): FarDrawn[] {
    if (this.work.todo !== null && this.work.old) {
      while (this.work.cursor < this.work.todo.length && !this.needs(mipNodeKey(this.work.todo[this.work.cursor]!.node))) this.work.cursor++;
      if (now || this.work.cursor >= this.work.todo.length || performance.now() - this.work.at >= FAR_ORDER_MS) this.work.todo = null;
    }
    if (this.work.todo === null) {
      const ppr = this.opts.pixelsPerRadian ?? FAR_VIEW_PIXELS_PER_RADIAN;
      const coarsen = this.opts.errorPixels ?? FAR_ERROR_PIXELS;
      const at = performance.now();
      this.work.at = at;
      this.work.old = false;
      this.counters.orders++;
      const fed = this.seen.running(at);
      const list: Array<{ key: string; d: FarDrawn; error: number; hidden: boolean; unseen: boolean }> = [];
      // Over the GPU budget, nodes closing over finer ones go before refinements: they give memory back.
      const over = this.liveGpu > this.gpuBudget;
      this.work.over = over;
      this.work.refines = new Set();
      for (const [key, d] of this.look.target) {
        if (!this.needs(key)) continue;
        let error: number;
        let wet = false;
        if (this.shown.has(key)) error = d.errorPixels;
        else {
          const a = this.work.standIns.get(key);
          if (a !== undefined) {
            const cell = 2 ** a;
            const up = a - d.node.level;
            const standIn = { level: a, nx: d.node.nx >> up, ny: d.node.ny >> up, nz: d.node.nz >> up };
            const seenPx = fed ? this.seen.seenError(standIn, at, ppr) : null;
            wet = this.wet.has(mipNodeKey(standIn));
            error = seenPx ?? (cell * ppr) / Math.max(d.distance, cell);
            this.work.refines.add(key);
          } else error = this.shown.closesOver(key) ? (over ? Number.MAX_VALUE : coarsen) : Infinity;
        }
        // Only refinements wait for the eye: nothing drawn in its place is a hole, and a node closing over finer ones
        // gives memory back (first over the budget).
        const unseen = fed && this.work.refines.has(key) && this.seen.unseen(d.node, at);
        list.push({ key, d, error, hidden: !wet && underNear(this.host.grid, d.node, this.look.eyes), unseen });
      }
      list.sort((a, b) => Number(a.hidden) - Number(b.hidden) || Number(a.unseen) - Number(b.unseen) || b.error - a.error || a.d.distance - b.d.distance);
      this.work.todo = list.map((e) => e.d);
      this.work.rank = new Map(list.map((e, i) => [e.key, i]));
      this.work.cursor = 0;
    }
    return this.work.todo;
  }

  /**
   * A round of visibility feedback from the draws ({@link FarSeenWire}; stale rounds are dropped). When it changes
   * which wanted nodes are unseen, the work's order is made again and, at most every {@link FAR_SEEN_RESELECT_MS},
   * the selection: what came into view refines, what left it for a turn window coarsens.
   */
  feedback(fb: FarSeenWire): void {
    if (this.closed || this.index === null) return;
    const now = performance.now();
    if (!this.seen.apply(fb, now, this.counters.events) || !this.seen.running(now)) return;
    let moved = false;
    for (const [key, d] of this.look.wanted) {
      if (this.seen.unseen(d.node, now) === this.seen.selectedUnseen.has(key)) continue;
      moved = true;
      break;
    }
    if (!moved) return;
    this.work.todo = null;
    // Below the release share a selection would draw the same nodes: only the order changes.
    if (this.liveGpu < FAR_SEEN_RELEASE_SHARE * this.gpuBudget && this.seen.selectedUnseen.size === 0) return;
    if (this.look.due || this.look.running !== null || now - this.seen.reselectedAt < FAR_SEEN_RESELECT_MS) return;
    this.seen.reselectedAt = now;
    this.counters.seenReselects++;
    this.look.due = true;
    setTimeout(() => this.update(), 0);
  }

  /** The next `count` nodes the far field makes, in its order (diagnostics and tests: where the work goes first). */
  next(count: number): MipNode[] {
    if (this.index === null) return [];
    const out: MipNode[] = [];
    for (const d of this.todoList(true)) {
      if (out.length >= count) break;
      if (this.needs(mipNodeKey(d.node))) out.push(d.node);
    }
    return out;
  }



  /** Whether a target node needs a mesh it does not have yet. */
  private needs(key: string): boolean {
    return this.look.target.has(key) && (!this.shown.has(key) || this.stale.has(key)) && !this.ready.has(key);
  }

  /** Whether the far field still has selection, reads, or mesh/brick jobs in progress. */
  get working(): boolean {
    if (this.closed || this.failed !== null || this.index === null) return false;
    return this.look.due || this.look.running !== null || this.reading || this.jobs.size > 0 || (this.work.todo !== null && this.work.cursor < this.work.todo.length);
  }

  /** Nodes still to mesh before what is drawn is the selection. */
  get pending(): number {
    let n = 0;
    for (const key of this.look.target.keys()) if ((!this.shown.has(key) || this.stale.has(key)) && !this.ready.has(key)) n++;
    for (const key of this.look.wanted.keys()) if (!this.look.target.has(key)) n++;
    return n;
  }

  /** Resolves once the drawn nodes are the selection (or the far cache could not be read). */
  settle(): Promise<void> {
    if (this.idle) return Promise.resolve();
    return new Promise((ok) => this.waiters.push(ok));
  }

  /** Nothing left to read, mesh or put in (or nothing can be: closed, or the cache failed). */
  private get idle(): boolean {
    if (this.closed || this.failed !== null) return true;
    return this.index !== null && !this.look.due && this.look.running === null && !this.waitUpdate && this.rereads === 0 && !this.reading && this.jobs.size === 0 && this.commitTimer === null && this.pending === 0;
  }

  private wake(): void {
    if (!this.idle) return;
    for (const w of this.waiters.splice(0)) w();
  }

  /**
   * Starts mesh jobs for target nodes without one, in the todo's order, a few at
   * a time; their neighbourhoods are read ahead in batches of
   * {@link FAR_READ_BATCH} nodes (one coalesced request a file run), so
   * reading never waits on one node at a time.
   */
  private async pump(): Promise<void> {
    if (this.closed || this.index === null || this.waitUpdate) return;
    const tp = performance.now();
    this.pumpedAt = tp;
    const todo = this.todoList();
    while (this.work.cursor < todo.length && !this.needs(mipNodeKey(todo[this.work.cursor]!.node))) this.work.cursor++;
    if (this.work.cursor >= todo.length && this.jobs.size === 0) return this.wake();
    // Fine nodes take no worker: their blocks are read here, within a share of the thread an update, in the todo's order.
    if (this.fineNodes.on) {
      // The world's thread's time an update may spend reading fine nodes' blocks (each a few chunks exported).
      const slice = frameSliceMs('farFinePack');
      let spent = 0;
      let left = false;
      for (let i = this.work.cursor, seen = 0; i < todo.length && seen < FAR_PUMP_SCAN; i++, seen++) {
        const n = todo[i]!.node;
        if (!this.fineNodes.built(n)) continue;
        const key = mipNodeKey(n);
        if (!this.needs(key)) continue;
        if (spent >= slice) {
          left = true;
          break;
        }
        spent += this.fineNodes.make(n, key);
      }
      if (left) setTimeout(() => void this.pump(), 0);
    }
    // Background jobs: the near field's go first, yet a share of the workers is the far field's while it waits.
    let room = Math.min(Math.max(FAR_JOBS_IN_FLIGHT, FAR_JOBS_A_WORKER * this.host.pool.size) - this.jobs.size, this.host.pool.backgroundRoom());
    // Over the GPU budget refinements wait while other jobs (nodes closing over finer ones first) are out: those give
    // memory back. With none out they go, so a far field over its budget with nothing to close still fills.
    const hold = this.jobs.size > 0 && this.liveGpu > this.gpuBudget;
    const unread: MipNode[] = [];
    // A node is looked at once a scan by key alone: whether its neighbourhood was read (or asked for) is remembered,
    // and its 27 + fine reads are checked again only when it is sent. A scan of every node's reads at every update
    // took the world's thread whole (10 ms a pump, ~90 pumps a second in Play).
    for (let i = this.work.cursor, seen = 0; i < todo.length && seen < FAR_PUMP_SCAN && (room > 0 || (!this.reading && unread.length < FAR_READ_BATCH)); i++, seen++) {
      const n = todo[i]!.node;
      const key = mipNodeKey(n);
      if (this.fineNodes.built(n) || !this.needs(key) || this.jobs.has(key) || (hold && this.work.refines.has(key))) continue;
      if (this.read.done.has(key)) {
        if (room <= 0) continue;
        if (this.neighbourhoodRead(n)) {
          this.read.done.delete(key);
          this.submit(n);
          room--;
        } else this.read.done.delete(key);
      } else if (!this.reading && unread.length < FAR_READ_BATCH) unread.push(n);
    }
    this.samples.pumpMs.add(performance.now() - tp);
    if (this.reading || unread.length === 0) return;
    this.reading = true;
    const t0 = performance.now();
    try {
      await this.reached(() => this.readNeighbourhoods(unread));
      this.samples.readMs.add(performance.now() - t0);
    } catch (e) {
      this.failed = e instanceof Error ? e.message : String(e);
      this.reading = false;
      this.wake();
      return;
    }
    if (this.read.done.size > FAR_READ_DONE_KEPT) this.read.done.clear();
    for (const n of unread) this.read.done.add(mipNodeKey(n));
    this.reading = false;
    if (!this.closed) void this.pump();
  }

  /** A read of the far cache, asked again while it cannot be reached (the network) and the far field is open. */
  private reached<T>(read: () => Promise<T>): Promise<T> {
    return readAgain(read, () => (this.closed ? null : UNREACHABLE_WAIT_MS));
  }

  /** Whether a node's 27 cells are read (a mesh job can be sent). */
  private neighbourhoodRead(n: MipNode): boolean {
    for (const m of this.reads(n)) if (!this.read.has(mipNodeKey(m)) && holdsRead(this.index!, m)) return false;
    return true;
  }

  /** Reads every stored node the batch's meshes need (each node and its 26 neighbours) that is not read yet. */
  private async readNeighbourhoods(nodes: readonly MipNode[]): Promise<void> {
    const byLevel = new Map<number, Map<string, ChunkCoord>>();
    for (const n of nodes) {
      for (const m of this.reads(n)) {
        const key = mipNodeKey(m);
        if (this.read.has(key)) continue;
        let l = byLevel.get(m.level);
        if (l === undefined) byLevel.set(m.level, (l = new Map()));
        if (!holdsRead(this.index!, m)) {
          this.read.keep(key, null);
          continue;
        }
        l.set(key, { cx: m.nx, cy: m.ny, cz: m.nz });
      }
    }
    for (const [level, want] of byLevel) {
      if (want.size === 0) continue;
      const keys = [...want.keys()];
      const reads = await this.opts.source.read(level, [...want.values()]);
      this.counters.reads += reads.length;
      // The source's stored bytes as read (compressed, as on disk or over HTTP): the baked fine levels apart, so a
      // world's bake level can be judged by what it reads, not only by what it holds.
      const baked = level >= FAR_BAKED_LEVELS;
      if (baked) this.counters.bakedReads += reads.length;
      reads.forEach((r, i) => {
        if (r.kind === 'damaged') throw new Error(`far node ${keys[i]!}: ${r.reason}`);
        if (r.kind === 'stored') {
          this.counters.readBytes += r.bytes.byteLength;
          if (baked) this.counters.bakedReadBytes += r.bytes.byteLength;
        }
        // A copy: a read's bytes may be a view of the whole range fetched for many nodes, which a kept view would hold.
        this.read.keep(keys[i]!, r.kind === 'air' ? null : r.kind === 'uniform' ? { uniform: r.value } : { stored: r.bytes.slice(), raw: r.raw });
      });
    }
  }

  private submit(n: MipNode): void {
    const key = mipNodeKey(n);
    const baked = this.bakedReadOf(n);
    // A baked fine node the cache does not hold draws nothing (only nodes that draw are stored).
    if (baked !== null && isFarFine(n) && this.read.cellsOf(baked) === null) {
      this.ready.set(key, { made: null, gpu: 0 });
      this.commitSoon();
      return;
    }
    if (baked !== null && isFarFine(n)) this.fineNodes.counters.baked++;
    const rules = rulesRef(this.host.rules);
    const edge = this.host.grid.edge;
    // A copy of each entry: the stored bytes stay here for the neighbours' jobs while the job takes its own across.
    // Baked bricks are only decoded there; else the builder gets the cells the bake gave it (farBrickJobCells).
    const input: FarMeshInput =
      baked !== null
        ? { edge, level: n.level, node: [n.nx, n.ny, n.nz], cells: [], rules, baked: copyCells(this.read.cellsOf(baked)) }
        : this.draw === 'bricks'
          ? { edge, rules, ...farBrickJobCells(n, FAR_BRICK_BUILD, this.index?.minLevel ?? Infinity, (m) => copyCells(this.read.cellsOf(m))) }
          : { edge, rules, level: n.level, node: [n.nx, n.ny, n.nz], cells: farMeshCells(n, (m) => copyCells(this.read.cellsOf(m))) };
    const q = this.liquidReadOf(n);
    const liquid = q === null ? null : copyCells(this.read.cellsOf(q));
    if (liquid !== null) (input as { liquid?: StoredChunk }).liquid = liquid;
    const g = this.gasReadOf(n);
    const gas = g === null ? null : copyCells(this.read.cellsOf(g));
    if (gas !== null) (input as { gas?: StoredChunk }).gas = gas;
    const transfer: ArrayBuffer[] = [];
    for (const c of [...input.cells, ...(input.fine?.cells ?? []), ...(input.baked != null ? [input.baked] : []), ...(liquid !== null ? [liquid] : []), ...(gas !== null ? [gas] : [])]) if (c !== null && 'stored' in c) transfer.push(c.stored.buffer as ArrayBuffer);
    const id = this.host.jobId();
    const stamp = this.stamps.get(key) ?? 0;
    this.jobs.set(key, { id, stamp });
    // Its place in the todo list (by the error drawn there now) orders it among the far field's jobs.
    const distance = this.work.rank.get(key) ?? 0;
    const kind = this.draw;
    this.firsts.job ??= performance.now() - this.made;
    void this.host.pool.submit<FarMesh | FarBricks>({ id, kind: kind === 'bricks' ? 'far-bricks' : 'far-mesh', lane: 'mip', distance, input, transfer, background: true }).then((o) => this.meshed(n, key, id, stamp, kind, o));
  }

  private meshed(n: MipNode, key: string, id: number, stamp: number, kind: FarDrawKind, o: JobOutcome<FarMesh | FarBricks>): void {
    const j = this.jobs.get(key);
    if (j === undefined || j.id !== id) return;
    this.jobs.delete(key);
    if (this.closed) return;
    if (o.status !== 'done') {
      if (o.status !== 'cancelled') this.counters.unrun++;
      // Cancelled with its node, or the pool was busy or refused the id: the next pump asks again while the node is still wanted.
      if (o.status !== 'cancelled' && o.status !== 'queue_full' && o.status !== 'duplicate_id' && o.status !== 'timeout' && o.status !== 'worker_lost') this.failed = `far node ${key}: ${o.status}${'message' in o ? `: ${o.message}` : ''}`;
      // Asked again at the next update, never in this task: a busy pool answers at once, and asking again at once
      // would never give the near field's work the thread back.
      this.work.todo = null;
      if (!this.waitUpdate) {
        this.waitUpdate = true;
        setTimeout(() => {
          this.waitUpdate = false;
          void this.pump();
        }, FAR_RETRY_MS);
      }
      return;
    }
    if ((this.stamps.get(key) ?? 0) !== stamp || !this.look.target.has(key)) {
      void this.pump();
      return;
    }
    this.samples.meshUs.add(o.workerUs);
    this.samples.queueMs.add(o.queueMs);
    this.counters.meshes++;
    let made: Ready['made'];
    if (kind === 'bricks') {
      const b = o.output as FarBricks & { readonly liquid?: Uint16Array; readonly gas?: Uint16Array };
      // A node of water, fog and air only draws its media: its bricks are empty (the bricks skip media).
      const media = { ...(b.liquid !== undefined && b.liquid.length > 0 ? { liquid: b.liquid } : {}), ...(b.gas !== undefined && b.gas.length > 0 ? { gas: b.gas } : {}) };
      made = b.samples.length === 0 ? (media.liquid !== undefined || media.gas !== undefined ? media : null) : { bricks: b, ...media };
    } else {
      const m = o.output as FarMesh;
      made = m.indices.length === 0 ? null : { mesh: m };
    }
    const gpu = madeGpuBytes(made);
    this.ready.set(key, { made, gpu });
    // The foreseen bytes were off: the selection is made again with the made nodes' ratio.
    if (this.gpu.made(key, gpu, this.look.target.get(key)?.bytes ?? 0) && !this.look.due) {
      this.look.due = true;
      setTimeout(() => this.update(), 0);
    }
    this.commitSoon();
    void this.pump();
  }


  /** Puts in every group of changes whose new nodes are all meshed, and takes out what they replace. */
  private commit(): void {
    const tc = performance.now();
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      let r = k;
      while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
      parent.set(k, r);
      return r;
    };
    const join = (a: string, b: string): void => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    const fresh: string[] = [];
    for (const [key, d] of this.look.target) {
      if (this.shown.has(key)) continue;
      fresh.push(key);
      find(key);
      const a = ancestorIn(this.shown, d.node, this.index?.maxLevel ?? d.node.level);
      if (a !== null) join(key, a);
    }
    const gone: string[] = [];
    for (const [key, n] of this.shown) {
      if (this.look.target.has(key)) continue;
      gone.push(key);
      find(key);
      const a = ancestorIn(this.look.target, n, this.index?.maxLevel ?? n.level);
      if (a !== null) join(key, a);
    }
    const blocked = new Set<string>();
    for (const key of fresh) if (!this.ready.has(key)) blocked.add(find(key));
    // The groups that can go in, in the todo's order (the largest error drawn first), up to the commit's bytes.
    const groups = new Map<string, { fresh: string[]; gone: string[]; rank: number; bytes: number; fine: number }>();
    const groupOf = (key: string): { fresh: string[]; gone: string[]; rank: number; bytes: number; fine: number } | null => {
      const root = find(key);
      if (blocked.has(root)) return null;
      let g = groups.get(root);
      if (g === undefined) groups.set(root, (g = { fresh: [], gone: [], rank: Infinity, bytes: 0, fine: 0 }));
      return g;
    };
    for (const key of fresh) {
      const g = groupOf(key);
      if (g === null) continue;
      g.fresh.push(key);
      g.rank = Math.min(g.rank, this.work.rank.get(key) ?? Infinity);
      g.bytes += readyBytes(this.ready.get(key)!);
      g.fine += readyFineBytes(this.ready.get(key)!);
    }
    for (const key of gone) groupOf(key)?.gone.push(key);
    const added: FarNodeDraw[] = [];
    const removed: MipNode[] = [];
    let bytes = 0;
    let fineBytes = 0;
    let cut = false;
    let moved = false;
    const unshow = (key: string): void => {
      removed.push(this.shown.get(key)!);
      this.shown.delete(key);
      this.wet.delete(key);
      this.gpu.unshow(key);
    };
    // Fine blocks have a budget of their own: the page builds them over frames, it does not upload them in the commit.
    const over = (b: number, f: number): boolean => (bytes > 0 && bytes + b > FAR_COMMIT_BYTES) || (fineBytes > 0 && fineBytes + f > FAR_FINE_COMMIT_BYTES);
    for (const g of [...groups.values()].sort((a, b) => a.rank - b.rank)) {
      if (over(g.bytes, g.fine)) {
        cut = true;
        continue;
      }
      bytes += g.bytes;
      fineBytes += g.fine;
      moved = true;
      for (const key of g.gone) unshow(key);
      for (const key of g.fresh) this.show(key, added);
    }
    // Nodes an edit made stale: replaced alone (their place is drawn either way).
    for (const key of [...this.stale]) {
      if (!this.shown.has(key) || !this.look.target.has(key)) {
        if (!this.look.target.has(key)) this.stale.delete(key);
        continue;
      }
      if (!this.ready.has(key)) continue;
      if (over(readyBytes(this.ready.get(key)!), readyFineBytes(this.ready.get(key)!))) {
        cut = true;
        continue;
      }
      bytes += readyBytes(this.ready.get(key)!);
      fineBytes += readyFineBytes(this.ready.get(key)!);
      this.stale.delete(key);
      unshow(key);
      this.show(key, added);
    }
    if (added.length > 0 || removed.length > 0) {
      this.counters.events++;
      this.counters.swappedIn += added.length;
      this.counters.swappedOut += removed.length;
      this.firsts.drawn ??= performance.now() - this.made;
      // Baked fine levels need no chunk resident: the load ring does not end them.
      const ring = fineBakeLevelDrawn(this.fineNodes, this.draw, this.opts.source) !== null ? Infinity : Math.min(...this.look.eyes.map((e) => e.near?.radius ?? Infinity));
      const holdM = fineBakeLevelDrawn(this.fineNodes, this.draw, this.opts.source) === 0 ? (this.opts.fineHoldM ?? 0) : 0;
      const fade = this.fineNodes.selecting ? farFineFade(this.opts.errorPixels ?? FAR_ERROR_PIXELS, this.opts.pixelsPerRadian ?? FAR_VIEW_PIXELS_PER_RADIAN, ring, this.host.grid.edge, holdM, this.opts.fineFadeShare) : null;
      const e: FarEvent = { type: 'far', seq: this.counters.events, added, removed, ...(fade !== null ? { fineFade: fade } : {}) };
      for (const l of this.listeners) l(e);
    }
    // What is drawn moved toward the selection: the next steps are made from it.
    if (moved) this.restep();
    this.samples.commitMs.add(performance.now() - tc);
    // Over the budget or back under it: the todo's order changes (nodes closing over finer ones first, or not).
    if (this.liveGpu > this.gpuBudget !== this.work.over) this.work.todo = null;
    // All in, yet over the budget: the selection foresaw nodes it had not made smaller than they came. It selects
    // again with the drawn nodes' own bytes (a few times at most before the eye moves on).
    if (this.gpu.drawn > this.gpuBudget && this.ready.size === 0 && this.jobs.size === 0 && !this.look.due && this.look.running === null && this.gpu.overReselects < FAR_OVER_BUDGET_RESELECTS && [...this.look.wanted.keys()].every((k) => this.shown.has(k))) {
      this.gpu.overReselects++;
      this.look.due = true;
      setTimeout(() => this.update(), 0);
    }
    if (cut) {
      this.counters.commitsCut++;
      this.commitSoon(FAR_COMMIT_AGAIN_MS);
    }
    if (moved) void this.pump();
    this.wake();
  }

  private show(key: string, added: FarNodeDraw[]): void {
    const d = this.look.target.get(key)!;
    const r = this.ready.get(key)!;
    this.ready.delete(key);
    this.shown.set(key, d.node);
    this.gpu.show(key, r.gpu);
    if (r.made !== null) {
      if (r.made.liquid !== undefined) this.wet.add(key);
      if (r.made.mesh !== undefined) this.counters.triangles += r.made.mesh.indices.length / 3;
      if (r.made.bricks !== undefined) this.counters.bricks += r.made.bricks.samples.length / DISTANCE_BRICK_SAMPLES;
      if (r.made.fine !== undefined) {
        this.counters.fineSent++;
        this.counters.fineBytes += farFineBytes(r.made.fine);
      }
      added.push({ level: d.node.level, nx: d.node.nx, ny: d.node.ny, nz: d.node.nz, ...r.made });
    }
  }

  /**
   * The world's files changed at these chunks (the far cache rebuilt their
   * ancestors with them): the ancestors are read again, and every drawn or
   * wanted node whose mesh reads one is meshed again.
   */
  refresh(chunks: readonly ChunkCoord[]): void {
    // Before the index is read there is nothing drawn to change: the index is read after the change.
    if (this.closed || chunks.length === 0 || this.index === null) return;
    const src = this.opts.source;
    const ancestors = farAncestors(chunks, src.minLevel, src.maxLevel);
    this.counters.edits++;
    const byLevel = new Map<number, ChunkCoord[]>();
    for (const a of ancestors) {
      const l = byLevel.get(a.level) ?? [];
      l.push({ cx: a.nx, cy: a.ny, cz: a.nz });
      byLevel.set(a.level, l);
    }
    for (const [level, nodes] of byLevel) src.invalidate(level, nodes);
    // The liquid channel of the ancestors and the nodes over and under them (a surface moves between node rows): read
    // again when their nodes are made again (reread below makes the ancestors' neighbours again).
    // The gas channel's the same way (a run's top moves between node rows too).
    for (const [base, holds] of [[FAR_LIQUID_LEVELS, src.liquid], [FAR_GAS_LEVELS, src.gas]] as const) {
      if (this.draw !== 'bricks' || holds === undefined) continue;
      const channelByLevel = new Map<number, ChunkCoord[]>();
      for (const a of ancestors) {
        if (!holds(a.level)) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const q = { level: base + a.level, nx: a.nx, ny: a.ny + dy, nz: a.nz };
          this.read.drop(mipNodeKey(q));
          channelByLevel.set(q.level, [...(channelByLevel.get(q.level) ?? []), { cx: q.nx, cy: q.ny, cz: q.nz }]);
        }
      }
      for (const [level, nodes] of channelByLevel) src.invalidate(level, nodes);
    }
    // Baked bricks the edit made stale (the backend baked them again with the rebuild): read again when sent. Their
    // drawn nodes are made again below with the ancestors' neighbours, which hold every one of them.
    if (this.draw === 'bricks' && src.baked !== undefined) {
      const dirty = farBrickDirty(chunks, this.host.grid.edge, FAR_BRICK_BUILD, src.minLevel, src.maxLevel).filter((n) => src.baked!(n.level));
      const bakedByLevel = new Map<number, ChunkCoord[]>();
      for (const n of dirty) {
        const b = { level: FAR_BAKED_LEVELS + n.level, nx: n.nx, ny: n.ny, nz: n.nz };
        this.read.drop(mipNodeKey(b));
        bakedByLevel.set(b.level, [...(bakedByLevel.get(b.level) ?? []), { cx: n.nx, cy: n.ny, cz: n.nz }]);
      }
      for (const [level, nodes] of bakedByLevel) src.invalidate(level, nodes);
    }
    // Baked fine nodes whose blocks read a changed chunk: baked again with the rebuild, read again where held. The
    // chunks need not be resident (the read ring may end short of them), so they are made again here, not by the streamer.
    if (this.draw === 'bricks' && src.fineBaked !== undefined) {
      const fineByLevel = new Map<number, ChunkCoord[]>();
      for (const n of farFineDirty(chunks)) {
        if (!src.fineBaked(n)) continue;
        const b = { level: FAR_BAKED_LEVELS + n.level, nx: n.nx, ny: n.ny, nz: n.nz };
        this.read.drop(mipNodeKey(b));
        fineByLevel.set(b.level, [...(fineByLevel.get(b.level) ?? []), { cx: n.nx, cy: n.ny, cz: n.nz }]);
        const key = mipNodeKey(n);
        if (this.shown.has(key) || this.look.target.has(key)) this.remake(key);
      }
      for (const [level, nodes] of fineByLevel) src.invalidate(level, nodes);
    }
    this.rereads++;
    this.reached(() => this.reread(ancestors)).then(
      () => {
        this.rereads--;
        this.update();
      },
      (e: unknown) => {
        this.rereads--;
        this.failed = e instanceof Error ? e.message : String(e);
        this.wake();
      },
    );
  }

  private async reread(ancestors: readonly MipNode[]): Promise<void> {
    if (this.index === null) return;
    for (const a of ancestors) {
      const key = mipNodeKey(a);
      this.read.drop(key);
    }
    const grid = this.host.grid;
    const queue = new FocusQueue<MipNode>((n) => {
      const b = farNodeBox(grid, n);
      return [0, 1, 2].map((a) => (b.min[a]! + b.max[a]!) / 2);
    }, grid.edge);
    queue.setFocus(this.look.eyes[0]!.at);
    for (const a of ancestors) queue.add(a);
    while (queue.size > 0 && this.index !== null && !this.closed) {
      // The eye where it is now: a camera that moved while the last slice was read is followed.
      queue.setFocus(this.look.eyes[0]!.at);
      const slice: MipNode[] = [];
      while (slice.length < FAR_REREAD_SLICE && queue.size > 0) slice.push(queue.take()!);
      await this.rereadSlice(slice);
    }
  }

  /** A slice of a re-read's nodes read again, and the drawn or wanted nodes whose mesh reads one made again. */
  private async rereadSlice(ancestors: readonly MipNode[]): Promise<void> {
    if (this.index === null) return;
    const byLevel = new Map<number, MipNode[]>();
    for (const a of ancestors) byLevel.set(a.level, [...(byLevel.get(a.level) ?? []), a]);
    for (const [level, nodes] of byLevel) {
      const reads = await this.opts.source.read(level, nodes.map((n) => ({ cx: n.nx, cy: n.ny, cz: n.nz })));
      reads.forEach((r, i) => {
        const n = nodes[i]!;
        const key = mipNodeKey(n);
        const cells: StoredChunk | null = r.kind === 'stored' ? { stored: r.bytes.slice(), raw: r.raw } : r.kind === 'uniform' ? { uniform: r.value } : null;
        this.read.keep(key, cells);
        if (cells === null) this.index!.remove(n);
        else this.index!.add(n, ('stored' in cells ? cells.stored.byteLength : 0) + REGION_ENTRY_BYTES);
      });
    }
    for (const a of ancestors) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const key = mipNodeKey({ level: a.level, nx: a.nx + dx, ny: a.ny + dy, nz: a.nz + dz });
        if (!this.shown.has(key) && !this.look.target.has(key)) continue;
        this.stamps.set(key, (this.stamps.get(key) ?? 0) + 1);
        this.ready.delete(key);
        const j = this.jobs.get(key);
        if (j !== undefined) {
          this.host.pool.cancel(j.id);
          this.jobs.delete(key);
        }
        if (this.shown.has(key)) this.stale.add(key);
      }
    }
    this.work.todo = null;
    this.look.due = true;
  }

  /** What the far field holds and draws. */
  metrics(): { draw: FarDrawKind; nodes: number; drawn: number; pending: number; jobs: number; entryBytes: number; sourceBytes: number; selectMs: { p50: number; p95: number }; meshUs: { p50: number; p95: number }; queueMs: { p50: number; p95: number }; readMs: { p50: number; p95: number; n: number }; pumpMs: { p50: number; p95: number; n: number; sum: number }; commitMs: { p50: number; p95: number; n: number }; firsts: FarField['firsts']; problem: string | null; building: boolean; counters: FarField['counters']; gpu: { budget: number; drawn: number; live: number; selected: number; held: number; reselects: number; perStored: number }; standIns: FarStandIns; index: number[] | null; seen: FarSeenLog['counters'] & { unseenWanted: number; turnMs: number }; fine: FarFineNodes['counters'] & { on: boolean; bakeLevel: number | null; bakedDrawn: boolean; refused: FarFineRefused | null; ms: { p50: number; p95: number; n: number; sum: number }; drawn: number[] } } {
    return {
      draw: this.draw,
      nodes: this.look.wanted.size,
      drawn: this.shown.size,
      pending: this.pending,
      jobs: this.jobs.size,
      entryBytes: this.read.bytes,
      sourceBytes: this.opts.source.memoryBytes(),
      selectMs: { p50: this.samples.selectMs.quantile(0.5), p95: this.samples.selectMs.quantile(0.95) },
      meshUs: { p50: this.samples.meshUs.quantile(0.5), p95: this.samples.meshUs.quantile(0.95) },
      queueMs: { p50: this.samples.queueMs.quantile(0.5), p95: this.samples.queueMs.quantile(0.95) },
      readMs: { p50: this.samples.readMs.quantile(0.5), p95: this.samples.readMs.quantile(0.95), n: this.samples.readMs.count },
      pumpMs: { p50: this.samples.pumpMs.quantile(0.5), p95: this.samples.pumpMs.quantile(0.95), n: this.samples.pumpMs.count, sum: sumOf(this.samples.pumpMs) },
      commitMs: { p50: this.samples.commitMs.quantile(0.5), p95: this.samples.commitMs.quantile(0.95), n: this.samples.commitMs.count },
      firsts: { ...this.firsts },
      problem: this.failed,
      building: this.building,
      counters: { ...this.counters },
      gpu: { budget: this.gpuBudget, drawn: this.gpu.drawn, live: this.liveGpu, selected: this.gpu.selected, held: this.gpu.held, reselects: this.gpu.overReselects, perStored: this.gpu.ratio },
      standIns: farStandIns(this.look.wanted, this.shown, this.index?.maxLevel ?? 0, this.opts.pixelsPerRadian ?? FAR_VIEW_PIXELS_PER_RADIAN, (n) => underNear(this.host.grid, n, this.look.eyes)),
      index: this.index?.counts() ?? null,
      seen: { ...this.seen.counters, unseenWanted: this.seen.selectedUnseen.size, turnMs: this.seen.turnMs },
      fine: { on: this.fineNodes.on, bakeLevel: this.opts.source.fineBakeLevel?.() ?? null, bakedDrawn: fineBakeLevelDrawn(this.fineNodes, this.draw, this.opts.source) !== null, ...this.fineNodes.counters, refused: this.fineNodes.selectIndex?.refused ?? null, ms: { p50: this.fineNodes.ms.quantile(0.5), p95: this.fineNodes.ms.quantile(0.95), n: this.fineNodes.ms.count, sum: sumOf(this.fineNodes.ms) }, drawn: [0, 1].map((l) => [...this.shown.values()].filter((n) => n.level === l).length) },
    };
  }


  /** Bytes the far field holds where the world runs (its read nodes and the source's tables). */
  get bytes(): number {
    return this.read.bytes + this.opts.source.memoryBytes();
  }

  /** Ends it: nothing more is read, made or sent, and what it read is let go. Its pool closing ends it too. */
  close(): void {
    this.closed = true;
    this.fineNodes.close();
    if (this.commitTimer !== null) clearTimeout(this.commitTimer);
    this.commitTimer = null;
    for (const j of this.jobs.values()) this.host.pool.cancel(j.id);
    this.jobs.clear();
    this.ready.clear();
    this.read.clear();
    for (const w of this.waiters.splice(0)) w();
  }
}


/** The key of a node's nearest ancestor in `set` (null: none), walking up to level `top`. */
function ancestorIn(set: ReadonlyMap<string, unknown>, n: MipNode, top: number): string | null {
  for (let l = n.level + 1; l <= top; l++) {
    const d = l - n.level;
    const key = mipNodeKey({ level: l, nx: n.nx >> d, ny: n.ny >> d, nz: n.nz >> d });
    if (set.has(key)) return key;
  }
  return null;
}

/** The level of the drawn node over `n` (null: none is drawn over it). */
function drawnAbove(shown: ReadonlyMap<string, MipNode>, n: MipNode, top: number): number | null {
  for (let l = n.level + 1; l <= top; l++) {
    const d = l - n.level;
    if (shown.has(mipNodeKey({ level: l, nx: n.nx >> d, ny: n.ny >> d, nz: n.nz >> d }))) return l;
  }
  return null;
}

/**
 * Whether the near field draws every chunk of a node now, in every eye's picture: each draws what lies inside the load
 * cylinder round its own eye (view-parts.ts), and the far field past it.
 */
function underNear(grid: ChunkGrid, n: MipNode, eyes: readonly FarEyeAt[]): boolean {
  const b = farNodeBox(grid, n);
  if (!eyes.every((e) => e.near !== null && insideNearRing(b.min, b.max, e.at, e.near))) return false;
  const r = eyes[0]!.near!;
  const side = 1 << n.level;
  const x0 = n.nx * side, y0 = n.ny * side, z0 = n.nz * side;
  for (let x = x0; x < x0 + side; x++) for (let y = y0; y < y0 + side; y++) for (let z = z0; z < z0 + side; z++) if (!r.drawn(x, y, z)) return false;
  return true;
}

/** How much coarser than the selection the far field is drawn now outside the near field ({@link FarStandIns}). */
function farStandIns(wanted: ReadonlyMap<string, FarDrawn>, shown: ReadonlyMap<string, MipNode>, top: number, ppr: number, hidden: (n: MipNode) => boolean): FarStandIns {
  const out = { pending: 0, coarse: 0, nearestCoarseM: null as number | null, worstPx: 0, wantedPx: 0 };
  for (const [key, d] of wanted) {
    if (shown.has(key) || hidden(d.node)) continue;
    const a = drawnAbove(shown, d.node, top);
    if (a === null) continue;
    out.pending++;
    const px = farCellPixels(a, d.distance, ppr);
    if (px > out.worstPx) {
      out.worstPx = px;
      out.wantedPx = d.errorPixels;
    }
    if (a - d.node.level < 2) continue;
    out.coarse++;
    const m = d.distance * VOXEL_SIZE_M;
    if (out.nearestCoarseM === null || m < out.nearestCoarseM) out.nearestCoarseM = m;
  }
  return out;
}

/** Bytes of a made node (what its event carries). */
function readyBytes(r: Ready): number {
  return r.made === null ? 0 : (r.made.mesh !== undefined ? farMeshBytes(r.made.mesh) : 0) + (r.made.bricks !== undefined ? farBricksBytes(r.made.bricks) : 0);
}

/** Bytes of a made fine node's block (what its event carries for the page to build from). */
function readyFineBytes(r: Ready): number {
  return r.made?.fine !== undefined ? farFineBytes(r.made.fine) : 0;
}

/** The kept samples' sum. */
function sumOf(r: SampleRing): number {
  let n = 0;
  for (const v of r.sorted()) n += v;
  return n;
}

/** A node's stored cells as a job's own copy (the stored bytes stay here for the jobs that read them again). */
/** A brick node's baked entry (a read at {@link FAR_BAKED_LEVELS} past its level), when the cache holds it baked. */
function bakedRead(source: FarNodeSource, draw: FarDrawKind, n: MipNode): MipNode | null {
  return draw === 'bricks' && source.baked?.(n.level) === true ? { level: FAR_BAKED_LEVELS + n.level, nx: n.nx, ny: n.ny, nz: n.nz } : null;
}

/** Whether a read node holds anything (a baked entry: whether its node does; a fine node's is known only once read). */
function holdsRead(index: FarNodeIndex, m: MipNode): boolean {
  if (m.level >= FAR_GAS_LEVELS) return index.has({ level: m.level - FAR_GAS_LEVELS, nx: m.nx, ny: m.ny, nz: m.nz });
  if (m.level >= FAR_LIQUID_LEVELS) return index.has({ level: m.level - FAR_LIQUID_LEVELS, nx: m.nx, ny: m.ny, nz: m.nz });
  if (m.level >= FAR_BAKED_LEVELS && isFarFine({ level: m.level - FAR_BAKED_LEVELS })) return true;
  return index.has(m.level >= FAR_BAKED_LEVELS ? { level: m.level - FAR_BAKED_LEVELS, nx: m.nx, ny: m.ny, nz: m.nz } : m);
}

/** A mesh job's cells: the node and its 26 neighbours (index {@link farNeighbourIndex}). */
function farMeshCells(n: MipNode, cellsOf: (m: MipNode) => StoredChunk | null): Array<StoredChunk | null> {
  const cells = new Array<StoredChunk | null>(27).fill(null);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) cells[farNeighbourIndex(dx, dy, dz)] = cellsOf({ level: n.level, nx: n.nx + dx, ny: n.ny + dy, nz: n.nz + dz });
  return cells;
}

function copyCells(c: StoredChunk | null): StoredChunk | null {
  return c === null ? null : 'uniform' in c ? c : { stored: c.stored.slice(), raw: c.raw };
}

/** Bytes of the meshes and bricks in a far event. */
export function farEventBytes(e: Pick<FarEvent, 'added'>): number {
  let n = 0;
  for (const a of e.added) n += (a.mesh !== undefined ? farMeshBytes(a.mesh) : 0) + (a.bricks !== undefined ? farBricksBytes(a.bricks) : 0) + (a.fine !== undefined ? farFineBytes(a.fine) : 0) + (a.liquid?.byteLength ?? 0) + (a.gas?.byteLength ?? 0);
  return n;
}
