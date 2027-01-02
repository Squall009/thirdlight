/**
 * The voxel light volume (a candidate store for voxel worlds' soft light,
 * `?voxelLight=volume`, WebGPU only): light kept in the open cells that touch
 * a surface, six values a cell (voxel-light-volume-layout.ts), round the
 * camera, updated in compute (voxel-light-volume-wgsl.ts) and read by the
 * voxel surfaces in place of the flat ambient term.
 *
 * - **Where it is kept.** A window of 2 m bricks follows the camera (across,
 *   and by the eye's height up, lowered to keep the ground under a high eye
 *   in it; voxel-light-volume-windows.ts: with several players far apart
 *   there are several, over the one pool); a brick is kept where it holds an
 *   open cell next to a solid one (by the walk's blocks the draw batches
 *   bring), and takes a slot of the pool (an r32uint texture three owns,
 *   written by the pass and read by the surfaces). The window's index (a slot
 *   a brick, wrapped) is a texture written from here.
 * - **Coarse levels for open air.** Three more windows of bricks of 1, 2 and
 *   4 m cells (a clipmap, each reaching twice as far) in the same pool and
 *   index: a coarse cell holds light wherever no level-0 cell in it stops
 *   light; a coarse brick is kept near what is solid (by the same rule over
 *   its level-0 bricks), so a point in a room's middle or over a field finds
 *   light where it has no 0.5 m cell round it.
 * - **What is stale.** A brick that comes into its window or is kept anew
 *   (no light yet); the bricks a changed block's changed bricks can reach by
 *   a ray; the sun or the sky changed; the bricks a ray can reach a lamp's
 *   light from (its reach and the rays' past it) when a lamp came, went,
 *   moved or changed. A brick a change reaches starts again from nothing,
 *   its rays from the start of their sequence, so once settled it holds what
 *   a volume started with the new light holds: nothing of a light that went.
 *   While changes keep coming (a light or an edit within a second of the
 *   last: a blend of looks, a moving lamp, a brush stroke) the bricks farther
 *   than two from an edit keep half their history, so the light follows
 *   smoothly, and start again from nothing once the changes stop. A brick
 *   settles after its settle count of updates (the tier's `settleUpdates`).
 * - **Pacing.** Stale bricks nearest the eye first, as many a frame as the
 *   live light's share of the tier's GPU frame (`gpuPassBudgetMs`: the
 *   lighting row less the shadow maps') holds by a model of the pass's own
 *   timestamps, a fixed time a dispatch plus a cost a brick
 *   (voxel-light-volume-pacing.ts: its timestamps taken wide, the wait for the
 *   pool to be readable inside them). With room left, or nothing
 *   stale, settled bricks are refined (voxel-light-volume-refine.ts: the
 *   view in front first): a stale dispatch is filled to its size, and with
 *   nothing stale a dispatch of that size runs on the share of frames the
 *   live light's idle share holds (`gpuPassIdleBudgetMs`), until each brick
 *   has had its history (the tier's `historyUpdates`): then nothing is dispatched
 *   until something changes. A brick
 *   goes into the index the frame after its first update. The CPU's share
 *   (windows, keeping, marks) runs within the lighting preparation slice. Hidden by the GPU
 *   measurement under `lighting`. The pool is made once at its size (the
 *   tier's `lightVolume` row of the memory budget); bricks past it wait for a slot.
 * - **The lamps.** The clustered lights' record of the page's lamps
 *   (voxel-light-volume-lamps.ts; point, spot and area lights, lit at a hit
 *   as the per-pixel light lights them): a table of those whose reach meets
 *   the windows, and a list per kept brick of every level of those reaching it,
 *   built in compute when the table changes and for slots taken or given up;
 *   a ray's hit is lit by the list of the level-0 brick holding the open cell
 *   in front of it, else of the finest coarse brick holding it with a slot,
 *   else (no kept brick of any level holds it) by the whole table.
 * - **The colours bounced.** Each kept level-0 brick's open cells carry the
 *   mean colour of the solid cells across their faces (voxel-light-volume-
 *   colours.ts: a look's tint times its albedo texture's mean for the side
 *   seen, measured once on the GPU as the surfaces get their arrays; a white
 *   look before that bounces the grey the live probes bounce), and beside
 *   them the glow of the cells across their faces (a material's record's glow
 *   × its mean colour; a glow texture written only where some cell glows): a
 *   ray that meets a surface sees its glow added to its bounce. A record edit
 *   that changes what a material bounces or gives off ({@link
 *   VoxelLightVolume.looksChanged}) rewrites the cells beside it and marks
 *   what their light reaches.
 * - **The read** ({@link VoxelVolumeLight}'s node, built after every light
 *   the volume does not hold): every lit draw's pixel (voxel surfaces, kit
 *   pieces, props, moving objects; not a material that says otherwise) reads
 *   the eight cells round the point half a cell off it along its normal,
 *   trilinearly, only those holding light counted, level 0 first and the
 *   coarse levels for what it left, evaluates their ambient cubes with its
 *   normal, and takes that in place of the held ambient and hemisphere light
 *   and the environment's diffuse light; where no level holds light (past the
 *   windows, not lit yet) it keeps the flat term, faded by the weight found.
 */
import * as THREE from 'three/webgpu';
import { emptied, frameArbiter, residentBytes, threadProfiler } from '@thirdlight/shared';
import { gpuPassBudgetMs, gpuPassIdleBudgetMs, levelFrameBudget, MEMORY_BUDGET_BY_TIER, type QualityLevelConfig } from '@thirdlight/project-model';
import { VOXEL_SIZE_M, type LiquidPart, type WalkBlockView, type WalkBlockWire, type WalkTable } from '@thirdlight/voxel';

import { PipelineBuild, PipelineVariants, reportWgslErrors, type ComputePipeline, type ComputePipelineDevice } from './compute-pipelines';
import { gpuPassHides } from './gpu-pass-hides';
import { gpuPassTimes } from './gpu-pass-times';
import { gpuTextureOf, uploadTextureRegion, type RegionTextureRenderer } from './region-texture';
import { SkyProbe } from './surface-probe-sky';
import { BOUNCE_ALBEDO, SH_E0, SH_E1 } from './surface-probes';
import { VolumeColourCache, volumeCellColour, volumeCellGlow, volumeColourRgb, volumeGridChange, volumeLookGlow, volumeMaterialBricks, type VolumeBounceMeans } from './voxel-light-volume-colours';
import { VolumeLookWatch } from './voxel-light-volume-looks';
import { volumeReferenceFace, volumeRoomCells, type VolumeCheckCell, type VolumeLightWorld, type VolumeReferenceCounts } from './voxel-light-volume-reference';
import type { NearBakedLight } from './voxel-near-baked-light';
import type { VoxelMaterialLook } from './voxel-surface';
import type { VoxelWalkGpu } from './voxel-walk-gpu';
import { GPU_BUFFER_USAGE, GPU_MAP_READ, grownGpuBuffer, type GpuBuffer, type GpuEncoder, type GpuTexture } from './tracer-gpu';
import type { ClusterLights } from './cluster-build';
import { VOLUME_SUN_RECORD_WORDS, VOLUME_SUN_RECORDS } from './voxel-light-volume-sun';
import { NO_VOLUME_LAMPS, VolumeLampLists, volumeLampSet, volumeLampSetWithGlow, type VolumeBox, type VolumeLampListCounts, type VolumeLampListJob, type VolumeLampSet } from './voxel-light-volume-lamps';
import { VOLUME_ALBEDO_WIDTH, VOLUME_BRICK_M, VOLUME_BLOCK_BRICKS, VOLUME_BLOCK_BRICKS_SHIFT, VOLUME_BRICK_CELLS, VOLUME_CHUNK_EDGE, VOLUME_BRICK_TEXELS, VOLUME_BRICK_VOLUME, VOLUME_BRICKS_PER_ROW, VOLUME_FACES, VOLUME_GLOW_EMITTER, volumeBlendWeight, VOLUME_INDEX_ROWS, VOLUME_INDEX_WIDTH, VOLUME_LAMP_FLOATS, VOLUME_LEVEL_WINDOWS, VOLUME_LEVELS, VOLUME_POOL_WIDTH, VOLUME_WINDOW_BRICKS, volumeBesideKeys, volumeBlockBricks, volumeBrickKey, volumeBrickLamps, volumeCellM, volumeDecode, volumeLevelBrickKept, volumeLevelCellHolds, volumePoolTexel, volumeMarkBoxes, volumeRowRuns, volumeStripBoxes, type VolumeBlockBricks, type VolumeReadFlag } from './voxel-light-volume-layout';
import { VOLUME_UNSEEN_ROUNDS, VolumePacing, VolumeTurns } from './voxel-light-volume-pacing';
import { VolumeRefiner } from './voxel-light-volume-refine';
import { volumeEyeRound, volumeNearSettled } from './voxel-light-volume-eye-round';
import { StaleTurns, volumeFollowingOnly, volumeStaleWaits } from './voxel-light-volume-following';
import { VolumeBaked } from './voxel-light-volume-baked';
import { VolumePendingChanges, volumeWalkChange } from './voxel-light-volume-changes';
import { VolumeMarks } from './voxel-light-volume-marks';
import { VOLUME_LIST_SEEDED, VOLUME_SCALE_WORKGROUP, VOLUME_START_BLEND, volumeScaleWgsl } from './voxel-light-volume-start';
import { followCutUpdates, followWeight, VolumeFollow, VolumeSunSkyWatch, type VolumeLightChange } from './voxel-light-volume-follow';
import { VolumeTuning, type VolumeSettings } from './voxel-light-volume-settings';
import type { VoxelVolumeLight } from './voxel-light-volume-read';
import { uintTexture, VolumeLightSeat, type VolumeSeatTextures } from './voxel-light-volume-seat';
import { volumeFilterShare, volumeHistoryVariance, volumeRaysHeld } from './voxel-light-volume-filter';
import { VOLUME_LIST_WORDS, VOLUME_PARAM_COARSE, VOLUME_PARAM_FLOATS, volumeUpdateWgsl } from './voxel-light-volume-wgsl';
import { brickM, heldBefore, VolumeWindows, VolumeWindowSets, type VolumeIndexes, type WindowMove } from './voxel-light-volume-windows';

/** Frames between looks at the scene's lamps (a walk of the scene graph). */
const LAMP_LOOK_FRAMES = 15;
/** A change within this many frames of the last one continues it (two looks at the lamps: a lamp moved each look). */
const CHANGES_CONTINUE_FRAMES = 2 * LAMP_LOOK_FRAMES;
/**
 * Bytes of the volume's row kept for what is not slots (its index and the lamp lists' index, the update's and the lamps'
 * buffers, the lamp table: 1.0–1.1 MB at 600 lamps). The pool is made once with as many slots as the rest of the row holds and never replaced:
 * lit draws made before a replaced texture kept reading the old one (three keeps one binding per program and refreshes
 * only the first draw's group), so a pool grown by copy left the chunks drawn before it reading nothing. Bricks past
 * it wait for a slot to free, nearest first.
 */
const BUDGET_KEPT_BYTES = 2 * 1024 * 1024;
/** Bytes a slot takes on the GPU (its faces, its colours, its glows, its lamp list of `listEntries` lamps and its sun records). */
const slotBytes = (listEntries: number): number => (VOLUME_BRICK_TEXELS + 2 * VOLUME_BRICK_VOLUME + listEntries + 2 + VOLUME_SUN_RECORDS * VOLUME_SUN_RECORD_WORDS) * 4;
/** The largest 2D texture side the pool may take (WebGPU's default limit). */
const MAX_TEXTURE_ROWS = 8192;

const VOLUME_SPAN = threadProfiler.span('voxel light volume', 'lighting');
/**
 * What a batch's chunks and walk blocks ask of the volume as the batch is shown (inside the batch's own span): the
 * grids and cells as they were kept; what changed is found in the volume's slice of later frames.
 */
const VOLUME_GRIDS_SPAN = threadProfiler.span('voxel light volume grids', 'lighting');
const VOLUME_WALK_SPAN = threadProfiler.span('voxel light volume walk changes', 'lighting');

/** The part of a `GPUDevice` the volume calls. */
export interface VolumeDevice extends ComputePipelineDevice {
  createBuffer(desc: { size: number; usage: number; label?: string }): GpuBuffer;
  createShaderModule(desc: { code: string; label?: string }): unknown;
  createBindGroup(desc: Record<string, unknown>): unknown;
  createCommandEncoder(): GpuEncoder & { resolveQuerySet?(q: unknown, first: number, count: number, dst: GpuBuffer, offset: number): void };
  createQuerySet?(desc: { type: string; count: number }): unknown;
  readonly features?: { has(name: string): boolean };
  readonly queue: { writeBuffer(b: GpuBuffer, offset: number, data: ArrayBufferView): void; submit(list: unknown[]): void };
}

/** What the volume reads of the page. */
export interface VoxelLightVolumeDeps {
  readonly scene: THREE.Scene;
  readonly renderer: RegionTextureRenderer;
  readonly device: VolumeDevice;
  /** The world whose walk the rays take, and its walk on the GPU (null: none yet). */
  walk(): VoxelWalkGpu | null;
  level(): QualityLevelConfig | null;
  look(material: number): VoxelMaterialLook;
  /** The top of what is solid under (x, z) (null: none known). */
  ground(x: number, z: number): number | null;
  /** The page's lamps as the clustered lights gathered them last (absent or null: none). */
  lamps?(): ClusterLights | null;
  /** What the surfaces' read does (absent: all of it; the page's `surfaceRead` flag, a comparison of what reading costs and changes). */
  readonly readFlag?: VolumeReadFlag;
  /** The scene's place for the volume's light, kept past this volume (absent: the volume makes and takes out its own). */
  readonly seat?: VolumeLightSeat;
  /** What an update costs on this device, known past this volume (absent: this one learns it from nothing). */
  readonly pacing?: VolumePacing;
  /** The cameras of the pictures drawn beside the first (absent: there is one picture). */
  further?(): readonly THREE.Camera[];
  /** The world's baked near light (absent or null: none, every brick is traced). */
  baked?(): NearBakedLight | null;
}


interface Brick {
  /** Its level (0: the 0.5 m cells beside surfaces; 1–3 the coarse levels) and place in bricks of that level. */
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  /** Its pool slot (−1: none free within the budget yet). */
  slot: number;
  updates: number;
  /** Updates it has had since kept (never reset: its next rays are the next points of its faces' sequence). */
  samples: number;
  /** The variance of its faces' blended mean in units of one update's estimate (the filter's share reads it). */
  variance: number;
  /** Its index entry is written (after its first update was listed). */
  published: boolean;
  /** The frame of its last update (−∞: none; the follow refreshes the longest waiting first). */
  seen: number;
  /** Updates it takes from nothing to settle (the tier's settle; fewer past a changed lamp's reach). */
  target: number;
  /** The volume's dispatch count when it last went stale (the update's order and the settle round a moving eye read it). */
  staleAt: number;
  /** What the baked light was asked for it, and gave it (voxel-light-volume-baked.ts). */
  asked?: number;
  baked?: string;
  held?: boolean;
}

/** How far the volume's light has caught up. */
export interface VoxelVolumeProgress {
  /** Cell faces written by updates so far. */
  readonly texelsWritten: number;
  /** Bricks not settled. */
  readonly staleUnits: number;
  /** Blocks waiting to be looked at and kept bricks waiting for a slot. */
  readonly waiting: number;
  readonly probesSettled: boolean;
  readonly probesStale: number;
  /** Nothing stale: every kept brick past its first settle (the light caught up with every change). */
  readonly settled: boolean;
  /** Settled round the eye (`volumeNearSettled`): what a scene's readiness waits for. */
  readonly nearSettled?: boolean;
  /** Settled, and every kept brick refined to its whole history: the update has stopped. */
  readonly refined: boolean;
  /** A moving sun or sky is being followed (kept bricks refreshed in turn; settled may hold meanwhile). */
  readonly following?: boolean;
  /** Changes of the sun and sky followed as steps and restarted for as jumps, and the last jump. */
  readonly lightChanges?: unknown;
}

/** One cell as read back from the pool (a check against the CPU's rules). */
export interface VoxelVolumeCell {
  readonly cell: readonly number[];
  /** Its brick is kept, has a slot, has been updated (times). */
  readonly kept: boolean;
  readonly slot: number;
  readonly updates: number;
  /** The CPU's rule: it holds light. */
  readonly holds: boolean;
  /** The six faces' light (null: the word 0). */
  readonly faces: readonly (readonly number[] | null)[];
}

/** A level-0 brick's lamp list as read back from the GPU, beside the CPU's rule for it (a check of the build). */
export interface VoxelVolumeLampList {
  readonly brick: readonly number[];
  /** Its brick is kept and holds a slot; a build of its list is still waiting (the table changed or the slot is new). */
  readonly kept: boolean;
  readonly slot: number;
  readonly pending: boolean;
  /** The lamps listed (table indices) and the count reaching it, on the GPU (null: no slot) and by the CPU's rule. */
  readonly gpu: { readonly listed: readonly number[]; readonly total: number } | null;
  readonly cpu: { readonly listed: readonly number[]; readonly total: number };
  /** The places of the lamps the GPU lists (x, y, z). */
  readonly at: readonly (readonly number[])[];
}

/** One way the reference is run (a page hook's check): its rays, bounces, reaches, and which colours it bounces. */
export interface VolumeReferenceVariant {
  readonly name: string;
  readonly rays: number;
  readonly bounces: number;
  readonly reach?: number;
  readonly sunReach?: number;
  /** The colour a hit bounces: its open cell's (the mean of the cells across its faces, as the update reads it) or its own face's (the material and side it shows). */
  readonly albedo: 'cells' | 'faces';
  /** The looks' colours alone (a textured white look the default grey), or times their texture means. */
  readonly colours: 'looks' | 'textures';
  /** Texture means by voxel id (wall, floor, ceiling linear rgb; absent: those measured). */
  readonly means?: Readonly<Record<string, readonly [readonly number[] | null, readonly number[] | null, readonly number[] | null]>>;
}

interface VolumeScratch {
  readonly blockCounts: Map<number, number>;
  listWords: Int32Array;
  listFloats: Float32Array;
  readonly sunDir: [number, number, number];
  /** Which sets of windows each row of a block's bricks may lie in (x, then y, then z). */
  readonly held: Int32Array;
}

const volumeScratchMap = new WeakMap<VoxelLightVolume, VolumeScratch>();

function getVolumeScratch(vol: VoxelLightVolume): VolumeScratch {
  let s = volumeScratchMap.get(vol);
  if (s === undefined) {
    const words = new Int32Array(0);
    s = { blockCounts: new Map(), listWords: words, listFloats: new Float32Array(words.buffer), sunDir: [0, 0, 0], held: new Int32Array(3 * VOLUME_BLOCK_BRICKS) };
    volumeScratchMap.set(vol, s);
  }
  return s;
}

function parseBlockKey(key: string): number {
  const i1 = key.indexOf(',');
  const i2 = key.indexOf(',', i1 + 1);
  if (i1 < 0 || i2 < 0) return NaN;
  return volumeBrickKey(Number(key.slice(0, i1)), Number(key.slice(i1 + 1, i2)), Number(key.slice(i2 + 1)), 0);
}

const brickBitSet = (arr: Uint32Array, x: number, y: number, z: number): boolean => {
  const i = (((x << 3) | z) << 3) | y;
  return ((arr[i >>> 5]! >>> (i & 31)) & 1) !== 0;
};

const NO_CAMERAS: readonly THREE.Camera[] = [];

export class VoxelLightVolume {
  readonly light: VoxelVolumeLight;
  /** Round which places bricks are kept, and where a brick is found. */
  private readonly windows: VolumeWindowSets<Brick>;
  private readonly bricks = new Map<number, Brick>();
  private readonly stale = new Set<Brick>();
  private readonly staleTurns = new StaleTurns<Brick>();
  private readonly blocks = new Map<number, VolumeBlockBricks | null>();
  /** Level-0 blocks (bx, by, bz) whose bricks are to be looked at again, by numeric key. */
  private readonly toLook = new Map<number, readonly [number, number, number]>();
  /** Coarse bricks (level, bx, by, bz) to be looked at again, by key. */
  private readonly toLookCoarse = new Map<number, readonly [number, number, number, number]>();
  private readonly freeSlots: number[] = [];
  private nextSlot = 0;
  /** Kept bricks waiting for a slot (the pool full). */
  private readonly waitingSlots = new Set<Brick>();
  /** Level-0 chunks' shader grids (the colours), by `cx,cy,cz`: the grid, or its one entry. */
  private readonly chunkCells = new Map<string, Uint16Array | number>();
  /** Chunks whose grid changed (by `cx,cy,cz`; the grid the volume last saw, undefined: none) and walk blocks whose cells did (`bx,by,bz`; their cells before): looked at in the volume's slice. */
  private readonly gridChanges = new VolumePendingChanges<Uint16Array | number | undefined>();
  private readonly walkChanges = new VolumePendingChanges<WalkBlockView | null>();
  private albedoDirty = new Set<Brick>();
  /** The colours and glows written, and record edits held against what each voxel id gave before. */
  private readonly looks = new VolumeLookWatch(this.chunkCells);
  private readonly sky = new SkyProbe();
  /** The albedo textures' mean colours by voxel id (none until measured). */
  /** The textures' means the colours bounce, by voxel id (null: none known: the looks' colours alone). */
  private bounceMeans: VolumeBounceMeans | null = null;
  /** The sun and the sky as last marked for (a step of theirs followed, a jump restarted for). */
  private readonly sunSky = new VolumeSunSkyWatch();
  private lamps: VolumeLampSet = NO_VOLUME_LAMPS;
  /** The lamp table changed since the lists were built: every level-0 brick's list is built again. */
  private lampsChanged = false;
  /** Slots whose lamp list is built (a brick) or cleared (null) at the next build. */
  private listJobs = new Map<number, Brick | null>();
  private frames = 0;
  /** The update's settings at the page's level (a page flag's values laid over them). */
  private readonly tuning = new VolumeTuning();
  /** What a change of light or an edit does to the bricks it reaches (from nothing; half while changes continue). */
  private readonly marks: VolumeMarks<Brick>;
  /** Which settled bricks are refined next while nothing changes. */
  private readonly refiner = new VolumeRefiner<Brick>();
  /** A moving sun or sky: followed (every brick refreshed in turn, its history bounded), not restarted. */
  private readonly lightFollow = new VolumeFollow<Brick>(CHANGES_CONTINUE_FRAMES);

  /** The bricks whose light a bake holds: taken from it, not traced. */
  private readonly baked: VolumeBaked<Brick>;

  private hidden = false;
  private readonly gpu: VolumeGpu;
  private readonly offs: Array<() => void> = [];
  /** The light in the scene and the hold on its ambient and hemisphere lights. */
  private readonly seat: VolumeLightSeat;
  private disposed = false;
  /** Bricks updated a frame, by the measured cost of one. */
  private readonly pacing: VolumePacing;
  private readonly turns = new VolumeTurns();
  /** The last dispatches timed: bricks of each level listed, the pass's ms and the wide reading's (diagnostics). */
  private readonly timings: number[][] = [];
  readonly stats = { updates: 0, bricksUpdated: 0, idleUpdated: 0, lastIdle: 0, texelsWritten: 0, lookedBlocks: 0, lookedCoarse: 0, frameMs: 0, lastBricks: 0, lastMs: 0, timedBricks: 0, timedMs: 0, shrunk: 0, followUpdated: 0, jumpScales: 0, newBricks: 0, newCoarse: 0, staleAdds: 0, windowMoved: -Infinity, followingOnly: false, settledAt: null as number | null, staleSince: performance.now() };

  constructor(private readonly deps: VoxelLightVolumeDeps) {
    this.pacing = deps.pacing ?? new VolumePacing();
    const start = this.tuning.at(deps.level());
    // Level 0's window is the tier's (within the layout's, which the index wraps by); the coarse levels' are the layout's.
    const across = Math.min(VOLUME_WINDOW_BRICKS[0], Math.max(8, 2 * Math.round(start.windowBricks / 2)));
    // The settle count is the tier's at the volume's start (a brick's history is counted in its updates).
    this.marks = new VolumeMarks<Brick>(
      { bricks: this.bricks, settings: () => this.tuning.at(deps.level()), stale: (b) => this.markStale(b), refine: () => this.refiner.changed() },
      start.settleUpdates,
      CHANGES_CONTINUE_FRAMES,
    );
    this.seat = deps.seat ?? new VolumeLightSeat(deps.scene, deps.readFlag);
    const seated = this.seat.take(this.slotBudget(start.listEntries));
    this.light = seated.light;
    this.gpu = new VolumeGpu(deps.device, deps.renderer, seated, start.listEntries);
    const first = new VolumeWindows<Brick>(0, this.gpu.indexes(seated.indexTex));
    // The textures may hold what the volume before this one wrote: no entry of its index is left.
    this.gpu.writeIndex(first.gpu, first.index.words, Array.from({ length: VOLUME_INDEX_ROWS }, (_, y) => y));
    this.windows = new VolumeWindowSets(first, {
      make: () => new VolumeWindows(this.light.another(), this.gpu.indexes()),
      drop: (set) => this.gpu.dropIndexes(set.gpu),
      slots: this.gpu.capacity,
      across,
      ground: (x, z) => deps.ground(x, z),
    });
    this.baked = new VolumeBaked<Brick>({
      near: () => deps.baked?.() ?? null,
      bricks: this.bricks,
      stale: this.stale,
      write: (slot, words) => this.gpu.writeLight(slot, words),
      first: (b) => this.windows.firstUpdate(b),
      settled: (b) => {
        this.stale.delete(b);
        this.marks.history.forget(b);
      },
      again: (b) => this.marks.history.restart(b),
    });
    this.gpu.sunAim = this.tuning.sunAim;
    this.gpu.filterStops = this.tuning.filterStops;
    // What the looks give the volume now: a later record edit is held against it.
    this.looksChanged();
    this.offs.push(
      // Present while it exists, as the cache's pass: a moving eye makes bricks stale between windows, so a reading taken
      // only while some are stale at the start missed the orbit's update.
      gpuPassHides.register({ category: 'lighting', name: 'voxel light volume', present: () => true, hide: (h) => (this.hidden = h) }),
      // Its GPU bytes against its own row; the grids kept for its colours are a share of the chunks drawn.
      residentBytes.register('lightVolume', () => this.gpuBytes),
      residentBytes.register('voxelStream', () => this.pageBytes),
    );
  }

  /** The tier's row for the volume (bytes). */
  private budget(): number {
    return MEMORY_BUDGET_BY_TIER[this.deps.level()?.lighting ?? 'low'].entries.find((x) => x.id === 'lightVolume')?.bytes ?? 0;
  }

  /** Slots the row holds (and the pool's largest texture) with lists of `entries` lamps, after the index's bytes. */
  private slotBudget(entries: number): number {
    return Math.max(1, Math.min(Math.floor((this.budget() - BUDGET_KEPT_BYTES) / slotBytes(entries)), MAX_TEXTURE_ROWS * VOLUME_BRICKS_PER_ROW));
  }

  /** Bytes on the graphics card, the indexes of further sets of windows with them. */
  get gpuBytes(): number {
    return this.gpu.bytes + this.windows.furtherGpuBytes;
  }

  /** Bytes on the page: the bricks' records, the indexes, the blocks' bits and the grids kept. */
  get pageBytes(): number {
    let cells = this.deps.baked?.()?.bytes ?? 0;
    for (const c of this.chunkCells.values()) if (typeof c !== 'number') cells += c.byteLength;
    cells += this.looks.liquid.bytes;
    return this.bricks.size * 48 + this.windows.pageBytes + this.blocks.size * 2 * 64 + cells;
  }

  /**
   * A level-0 chunk's shader grid arrived (its draw or its shader data; null and −1: it went; undefined: unchanged, a
   * liquid-only change) and its liquid part (null: none or it went; undefined: not in this change).
   */
  chunkGrid(cx: number, cy: number, cz: number, cells: Uint16Array | null | undefined, solid: number, liquid?: LiquidPart | null): void {
    threadProfiler.begin(VOLUME_GRIDS_SPAN);
    const key = `${cx},${cy},${cz}`;
    if (cells !== undefined) {
      const was = this.chunkCells.get(key);
      if (cells === null && solid < 0) this.chunkCells.delete(key);
      else this.chunkCells.set(key, cells !== null ? cells.slice() : solid);
      this.looks.liquid.forget(cx, cy, cz);
      this.gridChanges.add(key, was);
    }
    if (liquid !== undefined && this.looks.liquid.set(cx, cy, cz, liquid)) {
      // A glowing liquid lay or lies here: the bricks in and round the chunk are written again (their glows and
      // emitters) and what their light reaches is marked.
      const B = VOLUME_BLOCK_BRICKS;
      const lo = [cx * B - 1, cy * B - 1, cz * B - 1];
      const hi = [cx * B + B, cy * B + B, cz * B + B];
      for (let x = lo[0]!; x <= hi[0]!; x++) for (let y = lo[1]!; y <= hi[1]!; y++) for (let z = lo[2]!; z <= hi[2]!; z++) {
        const b = this.bricks.get(volumeBrickKey(x, y, z, 0));
        if (b !== undefined && b.slot >= 0) this.albedoDirty.add(b);
      }
      this.marks.light(this.frames, [[lo, hi]]);
    }
    threadProfiler.end(VOLUME_GRIDS_SPAN);
  }


  /**
   * A chunk's grid changed since the volume last saw `was`: its bricks' colours are made again. What its surfaces give
   * the light otherwise now is marked as an edit is: a repaint, a cracked wall of another colour, and what a broken
   * block laid open (the walk told of the block before its wall was made again, when nothing had a colour there).
   */
  private gridChanged(key: string, was: Uint16Array | number | undefined): void {
    const [cx, cy, cz] = key.split(',').map(Number) as [number, number, number];
    const next = this.chunkCells.get(key);
    if (was !== undefined && next !== undefined) {
      const box = volumeGridChange(was, next, new VolumeColourCache(this.deps.look, this.bounceMeans));
      const brick = (v: number, a: number): number => Math.floor((v + [cx, cy, cz][a]! * VOLUME_CHUNK_EDGE) / VOLUME_BRICK_CELLS);
      if (box !== null) this.marks.edited([[box[0].map(brick), box[1].map(brick)]], performance.now());
    } else if (next !== undefined && this.looks.glowIds.size > 0) {
      // A grid not seen before (a chunk drawn before the volume came, repainted; or one arriving): what its glowing
      // cells light is marked, as nothing tells what changed.
      const glow = volumeMaterialBricks(next, [cx, cy, cz], this.looks.glowIds);
      if (glow !== null) this.marks.light(this.frames, [glow]);
    }
    const B = VOLUME_BLOCK_BRICKS;
    for (let x = 0; x < B; x++) for (let y = 0; y < B; y++) for (let z = 0; z < B; z++) {
      const b = this.bricks.get(volumeBrickKey(cx * B + x, cy * B + y, cz * B + z, 0));
      if (b !== undefined && b.slot >= 0) this.albedoDirty.add(b);
    }
  }

  /**
   * Before a batch's walk blocks go into the table: the level-0 blocks' cells as they were, to find what changed (a
   * block still waiting to be looked at keeps the cells of its first change).
   */
  beforeWalk(table: WalkTable, wires: readonly WalkBlockWire[]): Map<string, WalkBlockView | null> {
    threadProfiler.begin(VOLUME_WALK_SPAN);
    const was = new Map<string, WalkBlockView | null>();
    for (const w of wires) {
      const key = `${w.bx},${w.by},${w.bz}`;
      if (w.level === 0 && !this.walkChanges.has(key)) was.set(key, table.viewCopy(0, w.bx, w.by, w.bz, 'light'));
    }
    threadProfiler.end(VOLUME_WALK_SPAN);
    return was;
  }

  /** After them: the blocks' bits are read again when next needed, and what changed waits for the volume's slice. */
  afterWalk(_table: WalkTable, was: Map<string, WalkBlockView | null>): void {
    threadProfiler.begin(VOLUME_WALK_SPAN);
    for (const [key, before] of was) {
      this.deleteBlockKey(key);
      this.walkChanges.add(key, before);
    }
    threadProfiler.end(VOLUME_WALK_SPAN);
  }

  private deleteBlockKey(key: string): void {
    const k = parseBlockKey(key);
    if (!Number.isNaN(k)) this.blocks.delete(k);
  }

  /** Walk blocks that changed, looked at while `more()` says so (one at least): their bricks looked at again and, for an edit, what their changed bricks reach marked (`volumeWalkChange`). */
  private walkChanged(table: WalkTable, more: () => boolean): void {
    const boxes: VolumeBox[] = [];
    this.walkChanges.drain(more, (key, before) => {
      const [bx, by, bz] = key.split(',').map(Number) as [number, number, number];
      const after = table.view(0, bx, by, bz, 'light');
      this.blocks.delete(volumeBrickKey(bx, by, bz, 0));
      const { changed, box } = volumeWalkChange(before, after, [bx, by, bz], this.tuning.arrivalMarks);
      if (changed.length === 0) return;
      // The block and those beside it (their bricks along its faces may be kept or not now).
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= 1) this.toLook.set(volumeBrickKey(bx + dx, by + dy, bz + dz, 0), [bx + dx, by + dy, bz + dz]);
      // The coarse bricks over it and one brick round (a coarse brick is kept by what its neighbours hold too).
      for (let level = 1; level < VOLUME_LEVELS; level++) {
        const per = VOLUME_BLOCK_BRICKS >> level || 1;
        const c0 = [bx, by, bz].map((v) => Math.floor((v * VOLUME_BLOCK_BRICKS) / (1 << level)) - 1);
        for (let x = 0; x < per + 2; x++) for (let y = 0; y < per + 2; y++) for (let z = 0; z < per + 2; z++) this.lookCoarseLater(level, c0[0]! + x, c0[1]! + y, c0[2]! + z);
      }
      if (box !== null) {
        boxes.push(box);
        this.deps.baked?.()?.edited(bx, by, bz);
      }
    });
    this.marks.edited(boxes, performance.now());
  }

  /** A block's brick bits (cached; null: the walk does not know it, open air). */
  private blockBits(bx: number, by: number, bz: number): VolumeBlockBricks | null {
    const key = volumeBrickKey(bx, by, bz, 0);
    let b = this.blocks.get(key);
    if (b === undefined) {
      const t = this.deps.walk()?.table ?? null;
      const v = t === null ? null : t.view(0, bx, by, bz, 'light');
      b = v === null ? null : volumeBlockBricks(v);
      this.blocks.set(key, b);
    }
    return b;
  }

  /** The frame's share: the windows, keeping, the lights looked at, the update listed and dispatched. */
  frame(): void {
    if (this.disposed) return;
    const walk = this.deps.walk();
    const eye = this.light.eye;
    if (walk === null || walk.buffers() === null || !Number.isFinite(eye[0]!)) return;
    threadProfiler.begin(VOLUME_SPAN);
    const t0 = performance.now();
    this.frames++;
    this.follow(eye);
    const slice = this.lookWaiting() > 0 ? frameArbiter.grant('surfacePrepare') : 0;
    if (slice > 0) {
      this.look(walk.table, () => performance.now() - t0 < slice);
      frameArbiter.took('surfacePrepare', performance.now() - t0);
    }
    this.seat.hold();
    const reading = this.tuning.at(this.deps.level());
    this.light.indoorShare.value = reading.indoorShare;
    this.lights();
    this.marks.frame(this.frames, t0);
    if (this.lightFollow.frame(this.frames)) {
      // The light stopped moving: every brick's history cut to the follow's window, so the refining goes on from the
      // last estimates (the sun's old places fade out) and the volume is refined only once that is done.
      const cut = followCutUpdates(this.tuning.at(this.deps.level()).followWindow);
      for (const b of this.bricks.values()) if (!this.stale.has(b) && b.held !== true) b.updates = Math.min(b.updates, cut);
      this.refiner.changed();
    }
    if (this.albedoDirty.size > 0) {
      this.looks.write(this.albedoDirty, this.chunkCells, this.deps.look, this.bounceMeans, this.gpu, this.tuning.at(this.deps.level()).rayReachM);
      this.gpu.glowing = this.looks.glowing;
      this.albedoDirty = emptied(this.albedoDirty);
    }
    const near = this.deps.baked?.() ?? null;
    if (near !== null) near.frame(this.windows.eyes, [VOLUME_WINDOW_BRICKS[0] * VOLUME_BRICK_M / 2, VOLUME_WINDOW_BRICKS[1] * VOLUME_BRICK_M]);
    this.baked.frame(this.lamps, this.windows.boxes(), this.tuning.at(this.deps.level()).historyUpdates, frameArbiter.unseen);
    this.windows.publish();
    for (const set of this.windows.used) set.index.flush((words, rows) => this.gpu.writeIndex(set.gpu, words, rows));
    // (Between frames lit programs stand before the first picture's.)
    this.show(this.windows.sets.first);
    const passes = !this.hidden && this.gpu.ready();
    if (passes) this.buildLampLists();
    if (passes && (this.stale.size > 0 || !this.refiner.refined || this.lightFollow.following) && this.turns.due(frameArbiter.frames, performance.now(), frameArbiter.unseen)) this.update(walk);
    // Round a moving eye the new rows its windows take in keep it stale: settled once only they are (voxel-light-volume-following.ts).
    this.stats.followingOnly = this.stale.size > 0 && volumeFollowingOnly(this.stale, this.stats.updates, this.stats.windowMoved, this.tuning.at(this.deps.level()).historyUpdates, this.windows.atEdge);
    const quiet = this.stale.size === 0 || this.stats.followingOnly;
    if (quiet && this.lookWaiting() === 0 && this.stats.settledAt === null) this.stats.settledAt = performance.now();
    if (!quiet) this.stats.settledAt = null;
    this.stats.frameMs = performance.now() - t0;
    threadProfiler.end(VOLUME_SPAN);
  }

  /** Level-0 blocks and coarse bricks waiting to be looked at, changes from batches waiting for the volume's slice, and bricks waiting to start again once changes stop. */
  private lookWaiting(): number {
    return this.toLook.size + this.toLookCoarse.size + this.walkChanges.size + this.gridChanges.size + this.looks.waiting + this.marks.history.waiting;
  }

  /** The windows onto the players: bricks that leave the last window they were in are dropped, and what enters one is queued. */
  private follow(eye: readonly number[]): void {
    const moves = this.windows.follow(eye, this.light.forward, this.deps.further?.() ?? NO_CAMERAS);
    if (moves.length > 0) this.stats.windowMoved = this.stats.updates;
    for (const move of moves) {
      const { set, level } = move;
      for (const [key, b] of this.bricks) {
        if (b.level !== level) continue;
        if (set.holds(level, b.bx, b.by, b.bz)) set.put(b);
        // Its slot goes back, its index entries are cleared (the wrapped place is another's now).
        else if (!this.windows.hold(level, b.bx, b.by, b.bz)) this.drop(key, b);
        else set.forget(b);
      }
      if (Number.isFinite(set.origins[level]![0]!)) this.entered(move);
    }
  }

  /** What a window that moved took in is queued to be looked at (level 0 by blocks). */
  private entered(move: WindowMove<Brick>): void {
    const { set, level } = move;
    const origin = set.origins[level]!;
    const dims = set.dims[level]!;
    if (level > 0) {
      const [ox, oy, oz] = origin as [number, number, number];
      for (let x = ox; x < ox + dims[0]!; x++) for (let y = oy; y < oy + dims[1]!; y++) for (let z = oz; z < oz + dims[2]!; z++) if (!heldBefore(move, x, y, z, 1)) this.lookCoarseLater(level, x, y, z);
      return;
    }
    // Level 0: the blocks over the window's new part.
    const B = VOLUME_BLOCK_BRICKS;
    const blocks = (a: number): [number, number] => [Math.floor(origin[a]! / B), Math.floor((origin[a]! + dims[a]! - 1) / B)];
    const [x0, x1] = blocks(0);
    const [y0, y1] = blocks(1);
    const [z0, z1] = blocks(2);
    for (let bx = x0; bx <= x1; bx++) for (let by = y0; by <= y1; by++) for (let bz = z0; bz <= z1; bz++) if (!heldBefore(move, bx * B, by * B, bz * B, B)) this.toLook.set(volumeBrickKey(bx, by, bz, 0), [bx, by, bz]);
  }

  /** Lit programs find bricks by `set`'s windows from here on. */
  private show(set: VolumeWindows<Brick>): void {
    // (Before its first frame it stands nowhere, and so does the light.)
    if (Number.isFinite(set.origins[0]![0]!)) this.light.show(set, set.gpu.indexTex);
  }

  /** The picture `camera` sees is drawn next: its light is found by its player's windows. */
  enter(camera: THREE.Camera): void {
    this.show(this.windows.sets.of(camera));
  }

  private lookCoarseLater(level: number, bx: number, by: number, bz: number): void {
    this.toLookCoarse.set(volumeBrickKey(bx, by, bz, level), [level, bx, by, bz]);
  }

  private drop(key: number, b: Brick): void {
    this.bricks.delete(key);
    if (b.level === 0) {
      const counts = getVolumeScratch(this).blockCounts;
      const bk = volumeBrickKey(b.bx >> VOLUME_BLOCK_BRICKS_SHIFT, b.by >> VOLUME_BLOCK_BRICKS_SHIFT, b.bz >> VOLUME_BLOCK_BRICKS_SHIFT, 0);
      const left = (counts.get(bk) ?? 0) - 1;
      if (left <= 0) counts.delete(bk);
      else counts.set(bk, left);
    }
    this.stale.delete(b);
    this.marks.history.forget(b);
    this.albedoDirty.delete(b);
    if (b.level === 0) this.looks.dropped(b);
    this.waitingSlots.delete(b);
    this.windows.forget(b);
    if (b.slot >= 0) {
      this.listJobs.set(b.slot, null);
      this.giveSlot(b.slot);
      b.slot = -1;
    }
  }

  /** What batches changed, then the blocks and coarse bricks queued (their bricks kept or dropped), while `more()` says so (one of each at least). */
  private look(table: WalkTable, more: () => boolean): void {
    // (These may queue blocks to look at.)
    if (this.walkChanges.size > 0) this.walkChanged(table, more);
    if (this.gridChanges.size > 0) this.gridChanges.drain(more, (key, was) => this.gridChanged(key, was));
    if (this.looks.waiting > 0) {
      // The bricks beside a material a record edit changed: written again, and what their light reaches marked.
      this.looks.drain(more, (lo, hi) => {
        for (let x = lo[0]!; x <= hi[0]!; x++) for (let y = lo[1]!; y <= hi[1]!; y++) for (let z = lo[2]!; z <= hi[2]!; z++) {
          const b = this.bricks.get(volumeBrickKey(x, y, z, 0));
          if (b !== undefined && b.slot >= 0) this.albedoDirty.add(b);
        }
        this.marks.light(this.frames, [[lo, hi]]);
        for (let x = lo[0]! >> 3; x <= hi[0]! >> 3; x++) for (let y = lo[1]! >> 3; y <= hi[1]! >> 3; y++) for (let z = lo[2]! >> 3; z <= hi[2]! >> 3; z++) this.deps.baked?.()?.edited(x, y, z);
      });
    }
    let first = true;
    for (const [key, [bx, by, bz]] of this.toLook) {
      if (!first && !more()) return;
      first = false;
      this.toLook.delete(key);
      this.stats.lookedBlocks++;
      this.lookBlock(bx, by, bz);
    }
    let n = 0;
    for (const [key, [level, bx, by, bz]] of this.toLookCoarse) {
      // Coarse bricks are cheap to look at: the clock is read every 64.
      if ((n++ & 63) === 63 && !more()) return;
      this.toLookCoarse.delete(key);
      this.stats.lookedCoarse++;
      this.lookBrick(level, bx, by, bz, this.keeps(level, bx, by, bz));
    }
  }

  /** Whether a brick is kept: in a window of its level and beside what stops light. */
  private keeps(level: number, bx: number, by: number, bz: number): boolean {
    return this.windows.hold(level, bx, by, bz) && volumeLevelBrickKept((x, y, z) => this.blockBits(x, y, z), level, bx, by, bz);
  }

  private lookBlock(bx: number, by: number, bz: number): void {
    const B = VOLUME_BLOCK_BRICKS;
    const blockKey = volumeBrickKey(bx, by, bz, 0);
    const counts = getVolumeScratch(this).blockCounts;
    const liveCount = counts.get(blockKey) ?? 0;
    // Pre-fetch the block and its six face neighbours once (avoids 3,584 Map lookups per block).
    const c = this.blockBits(bx, by, bz);
    const px = this.blockBits(bx + 1, by, bz);
    const nx = this.blockBits(bx - 1, by, bz);
    const py = this.blockBits(bx, by + 1, bz);
    const ny = this.blockBits(bx, by - 1, bz);
    const pz = this.blockBits(bx, by, bz + 1);
    const nz = this.blockBits(bx, by, bz - 1);
    const hasSolid = (b: VolumeBlockBricks | null): boolean => b !== null && b.some.some((w) => w !== 0);
    const near = hasSolid(c) || hasSolid(px) || hasSolid(nx) || hasSolid(py) || hasSolid(ny) || hasSolid(pz) || hasSolid(nz);
    if (!near) {
      if (liveCount === 0) return;
      for (let x = 0; x < B; x++) for (let y = 0; y < B; y++) for (let z = 0; z < B; z++) {
        this.lookBrick(0, bx * B + x, by * B + y, bz * B + z, false);
      }
      return;
    }
    const { held } = getVolumeScratch(this);
    for (let a = 0; a < 3; a++) for (let k = 0; k < B; k++) held[a * B + k] = this.windows.heldAlong(a, (a === 0 ? bx : a === 1 ? by : bz) * B + k);
    const cAll = c !== null ? c.all : null;
    const cSome = c !== null ? c.some : null;
    const pxSome = px !== null ? px.some : null;
    const nxSome = nx !== null ? nx.some : null;
    const pySome = py !== null ? py.some : null;
    const nySome = ny !== null ? ny.some : null;
    const pzSome = pz !== null ? pz.some : null;
    const nzSome = nz !== null ? nz.some : null;
    const last = B - 1;
    for (let x = 0; x < B; x++) {
      const gx = bx * B + x;
      for (let y = 0; y < B; y++) {
        const gy = by * B + y;
        const inXY = held[x]! & held[B + y]!;
        for (let z = 0; z < B; z++) {
          const gz = bz * B + z;
          let keep = false;
          if ((inXY & held[2 * B + z]!) !== 0 && (cAll === null || !brickBitSet(cAll, x, y, z))) {
            keep = (cSome !== null && brickBitSet(cSome, x, y, z))
              || (x < last ? cSome !== null && brickBitSet(cSome, x + 1, y, z) : pxSome !== null && brickBitSet(pxSome, 0, y, z))
              || (x > 0 ? cSome !== null && brickBitSet(cSome, x - 1, y, z) : nxSome !== null && brickBitSet(nxSome, last, y, z))
              || (y < last ? cSome !== null && brickBitSet(cSome, x, y + 1, z) : pySome !== null && brickBitSet(pySome, x, 0, z))
              || (y > 0 ? cSome !== null && brickBitSet(cSome, x, y - 1, z) : nySome !== null && brickBitSet(nySome, x, last, z))
              || (z < last ? cSome !== null && brickBitSet(cSome, x, y, z + 1) : pzSome !== null && brickBitSet(pzSome, x, y, 0))
              || (z > 0 ? cSome !== null && brickBitSet(cSome, x, y, z - 1) : nzSome !== null && brickBitSet(nzSome, x, y, last));
          }
          if (keep || liveCount > 0) this.lookBrick(0, gx, gy, gz, keep);
        }
      }
    }
  }

  /** A brick kept (made, with a slot and from nothing, if it was not) or dropped. */
  private lookBrick(level: number, bx: number, by: number, bz: number, keep: boolean): void {
    const key = volumeBrickKey(bx, by, bz, level);
    const had = this.bricks.get(key);
    if (!keep) {
      if (had !== undefined) this.drop(key, had);
      return;
    }
    if (had !== undefined) return;
    const b: Brick = { level, bx, by, bz, slot: this.takeSlot(), updates: 0, samples: 0, variance: 1, published: false, seen: -Infinity, target: this.marks.history.settle, staleAt: 0 };
    if (b.slot >= 0) this.slotTaken(b);
    if (b.slot < 0) this.waitingSlots.add(b);
    // Coarse bricks' bounces read the level-0 cells' colours at their hits: they have none of their own.
    else if (level === 0) this.albedoDirty.add(b);
    this.bricks.set(key, b);
    if (level === 0) {
      const counts = getVolumeScratch(this).blockCounts;
      const bk = volumeBrickKey(bx >> VOLUME_BLOCK_BRICKS_SHIFT, by >> VOLUME_BLOCK_BRICKS_SHIFT, bz >> VOLUME_BLOCK_BRICKS_SHIFT, 0);
      counts.set(bk, (counts.get(bk) ?? 0) + 1);
      this.stats.newBricks++;
    } else this.stats.newCoarse++;
    this.markStale(b);
  }

  /** A brick to be updated toward its settle (nothing is refined while it waits). */
  private markStale(b: Brick): void {
    if (!this.stale.has(b)) {
      this.stats.staleAdds++;
      b.staleAt = this.stats.updates;
    }
    this.stale.add(b);
    this.refiner.changed();
  }

  /** A slot set free: a brick waiting for one takes it (from nothing), else it is kept for the next. */
  private giveSlot(slot: number): void {
    const w = this.waitingSlots.values().next();
    if (w.done === true) {
      this.freeSlots.push(slot);
      return;
    }
    const b = w.value;
    this.waitingSlots.delete(b);
    b.slot = slot;
    b.updates = 0;
    b.samples = 0;
    b.target = this.marks.history.settle;
    this.slotTaken(b);
    if (b.level === 0) this.albedoDirty.add(b);
  }

  /** A brick took a slot: its lamp list is built for it and found by it. */
  private slotTaken(b: Brick): void {
    b.held = false;
    this.windows.put(b);
    this.listJobs.set(b.slot, b);
  }

  /** The lamp lists built for what changed (every brick's when the table did), before the update reads them. */
  private buildLampLists(): void {
    const lists = this.gpu.lamps;
    for (const set of this.windows.used) set.lampSlots.flush((words, rows) => this.gpu.writeLampIndex(set.gpu, words, rows));
    const full = this.lampsChanged;
    if (full) for (const b of this.bricks.values()) if (b.slot >= 0) this.listJobs.set(b.slot, b);
    this.lampsChanged = false;
    if (this.listJobs.size > 0) {
      const jobs: VolumeLampListJob[] = [];
      for (const [slot, b] of this.listJobs) jobs.push({ slot, level: b?.level ?? 0, brick: b === null ? null : [b.bx, b.by, b.bz] });
      this.listJobs = emptied(this.listJobs);
      lists.build(jobs, full);
    }
    lists.count();
  }

  /** A free slot (−1: the pool is full; the brick waits for one). */
  private takeSlot(): number {
    const s = this.freeSlots.pop();
    if (s !== undefined) return s;
    if (this.nextSlot >= this.gpu.capacity) return -1;
    return this.nextSlot++;
  }

  /** The sun, the sky and the lamps as the update reads them; a change marks what it reaches. */
  private lights(): void {
    const scene = this.deps.scene;
    this.sky.update(this.deps.renderer, scene);
    const followWindow = this.tuning.at(this.deps.level()).followWindow;
    let jumped = false;
    let stepped = false;
    // A step of a moving sun or sky is followed (nothing restarts; every brick is refreshed in turn); a jump, or any
    // change with the follow off, restarts what it reaches as any change of light.
    const lightChanged = (c: VolumeLightChange): void => {
      if (c === 'none' || this.bricks.size === 0) return;
      if (c === 'step' && followWindow > 0) {
        this.lightFollow.change(this.frames);
        this.refiner.changed();
        stepped = true;
      } else {
        this.marks.all(this.frames, false);
        jumped = true;
      }
    };
    const atS = performance.now() / 1000;
    const skyChange = this.sunSky.sky(this.sky.version, this.sky.coefficients, atS);
    if (skyChange !== 'none') this.gpu.setSky(this.sky.coefficients);
    lightChanged(skyChange);
    const sun = keyLight(scene);
    const s = this.gpu.sun;
    let sunDir: readonly [number, number, number] | null = null;
    if (sun === null) s.fill(0);
    else {
      const dx = sun.position.x - sun.target.position.x;
      const dy = sun.position.y - sun.target.position.y;
      const dz = sun.position.z - sun.target.position.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const nx = dx / len;
      const ny = dy / len;
      const nz = dz / len;
      s[0] = nx;
      s[1] = ny;
      s[2] = nz;
      s[3] = sun.intensity > 0 && sun.visible ? 1 : 0;
      s[4] = sun.color.r * sun.intensity;
      s[5] = sun.color.g * sun.intensity;
      s[6] = sun.color.b * sun.intensity;
      const out = getVolumeScratch(this).sunDir;
      out[0] = nx;
      out[1] = ny;
      out[2] = nz;
      sunDir = out;
    }
    const lit = sun === null || !sun.visible ? 0 : sun.intensity * (sun.color.r + sun.color.g + sun.color.b);
    lightChanged(this.sunSky.sun(sunDir, lit, atS));
    // Darker at once everywhere, as the direct light is (a jump, or the steps' darkening once it is worth a pass); each
    // brick's start, or the follow, then blends from there.
    const scale = this.sunSky.scale(jumped, stepped, { sky: this.gpu.sky, sun: s });
    if (scale !== null) {
      this.gpu.scale(scale, this.nextSlot);
      this.stats.jumpScales++;
    }
    // The glowing faces' emitters go in the table as soon as they change; the lamps are looked at every few frames.
    const glowChanged = this.looks.takeEmitters();
    if (this.frames % LAMP_LOOK_FRAMES !== 1 && !glowChanged) return;
    const next = volumeLampSetWithGlow(volumeLampSet(this.deps.lamps?.() ?? null, this.windows.boxes()), this.looks.emitterTable);
    if (next.key === this.lamps.key) return;
    // What a ray can reach the changed lamps' light from is stale (their reach, and the rays' past it: a cell outside a
    // lamp's reach bounces its light from a hit inside; with the reach alone the shut hut's spot left 16 % of its bounce
    // on the far wall's cells), and every brick's list is built again.
    const was = new Map(this.lamps.spheres.map((sp, i) => [this.lamps.data.subarray(i * VOLUME_LAMP_FLOATS, (i + 1) * VOLUME_LAMP_FLOATS).join(), sp] as const));
    const now = new Set(next.spheres.map((_, i) => next.data.subarray(i * VOLUME_LAMP_FLOATS, (i + 1) * VOLUME_LAMP_FLOATS).join()));
    // An emitter of glowing faces changes with an edit or a record's, which marks what its cells reach already.
    const glowing = (k: string): boolean => ((Number(k.split(',')[11]) & VOLUME_GLOW_EMITTER) !== 0);
    const changed = [...[...was].filter(([k]) => !now.has(k) && !glowing(k)).map(([, sp]) => sp), ...next.spheres.filter((_, i) => !was.has(next.data.subarray(i * VOLUME_LAMP_FLOATS, (i + 1) * VOLUME_LAMP_FLOATS).join()) && (next.data[i * VOLUME_LAMP_FLOATS + 11]! & VOLUME_GLOW_EMITTER) === 0)];
    this.lamps = next;
    this.gpu.lamps.setLamps(next);
    this.lampsChanged = true;
    // The bricks within a changed lamp's reach start from nothing to the settle count; those past it, which saw only
    // its bounce, from nothing to the tier's fewer updates (their first update replaces the old bounce).
    this.marks.light(this.frames, changed.map((sp) => [[0, 1, 2].map((a) => Math.floor((sp[a]! - sp[3]!) / brickM(0))), [0, 1, 2].map((a) => Math.floor((sp[a]! + sp[3]!) / brickM(0)))] as const), { later: true, outer: this.tuning.at(this.deps.level()).outerSettle });
  }

  /**
   * The looks changed (a material record edit): each voxel id whose bounce colours or glow the volume reads changed is
   * looked for in the chunks' grids in the volume's slice, the cells beside it written again and what their light
   * reaches marked. The ms it took on this thread.
   */
  looksChanged(): number {
    const t0 = performance.now();
    this.looks.changed(this.deps.look, this.bounceMeans, this.chunkCells.keys());
    // A liquid's glow may have changed with them: the glow grids are made again.
    this.looks.liquid.forgetAll();
    return performance.now() - t0;
  }

  /**
   * Each voxel id's wall, floor and ceiling texture means (the material pool's, read from each texture's file; null:
   * none): from then on a textured look bounces its tint times its texture's mean and glows by the mean of what it draws
   * (every brick's colours and glows made again, the light started again as for a change of the sun).
   */
  setBounceMeans(means: VolumeBounceMeans | null): void {
    if (means === this.bounceMeans) return;
    this.bounceMeans = means;
    // Every brick is written again below: the looks as they read now are the ones held from here.
    this.looks.forget();
    this.looksChanged();
    for (const b of this.bricks.values()) if (b.level === 0 && b.slot >= 0) this.albedoDirty.add(b);
    if (this.bricks.size > 0) this.marks.all(this.frames, false);
  }

  /**
   * Bricks listed for this frame's update and the pass dispatched: stale ones nearest the eye first, as many as the live
   * light's share holds; with room left, settled bricks refined (as many as its share while idle holds).
   */
  private update(walk: VoxelWalkGpu): void {
    const level = this.deps.level();
    const fb = level === null ? null : levelFrameBudget(level);
    const planned = fb === null ? 0 : this.tuning.share('liveMs', gpuPassBudgetMs(fb, 'lighting'));
    if (fb === null || planned <= 0) return;
    // Unseen, a turn is for the stale bricks alone, and what is left of it for what the scene still lacks: nobody sees noise or a light a little behind.
    const { unseen } = frameArbiter;
    const { used, eyes, forwards } = this.windows;
    const held = unseen ? 1 : this.turns.share(fb.intervalMs);
    const n = this.pacing.bricks(planned * held, used.length);
    const settings = this.tuning.at(this.deps.level());
    // Nearest first, those waiting half the settle round a moving eye's bound or more before them (never starved).
    const list: Brick[] = this.staleTurns.take(this.stale, eyes, this.stats.updates, settings.historyUpdates / 2, n, this.tuning.overdueShare);
    const stale = list.length;
    // A moving light: the live share's room after the stale bricks refreshes kept ones in turn (the light follows).
    if (!unseen && this.lightFollow.following && list.length < n) this.lightFollow.take(() => this.bricks.values(), (b) => b.slot >= 0 && !this.stale.has(b), eyes, forwards, this.frames, n - list.length, list);
    const followed = list.length - stale;
    const still = this.refiner.worth * this.tuning.share('idleMs', gpuPassIdleBudgetMs(fb, 'lighting'));
    const own = this.pacing.worksEvenly(still * held) ? this.pacing.bricks(still * held, used.length) : null;
    const idle = unseen ? 0 : this.refiner.room(list.length, n, own, this.pacing.beside(still * held), still / planned);
    const cap = this.marks.refinedTo;
    if (idle > 0 && !this.lightFollow.following) this.refiner.take(() => this.bricks.values(), (b) => b.slot >= 0 && b.updates < cap && !this.stale.has(b), eyes, forwards, idle, list, cap);
    if (list.length === 0) return;
    this.stats.idleUpdated += list.length - stale - followed;
    this.stats.followUpdated += followed;
    this.stats.lastIdle = list.length - stale;
    this.updateOnce(walk, list, settings);
    if (!unseen) return;
    // What comes in unseen is shown once its light has settled: those of the turn still short of it go round again.
    for (let k = 1, round = list; k < VOLUME_UNSEEN_ROUNDS; k++) {
      round = round.filter((b) => this.stale.has(b));
      if (round.length === 0) return;
      this.updateOnce(walk, round, settings);
    }
  }

  /** One update of each brick of `list`. */
  private updateOnce(walk: VoxelWalkGpu, list: readonly Brick[], settings: VolumeSettings): void {
    const { used } = this.windows;
    // Each brick is updated once, in windows that hold it: those of one set in a dispatch of their own.
    if (used.length === 1) this.dispatch(walk, list, used[0]!, settings);
    else used.forEach((set, n) => this.dispatch(walk, list.filter((b) => this.windows.setOf(b) === n), set, settings));
    for (const b of list) {
      if (b.updates === 0) this.windows.firstUpdate(b);
      b.updates++;
      b.samples++;
      b.held = false;
      b.seen = this.frames;
      if (b.updates >= b.target) this.stale.delete(b);
    }
    this.stats.updates++;
    this.stats.bricksUpdated += list.length;
    this.stats.lastBricks = list.length;
    this.stats.texelsWritten += list.length * VOLUME_BRICK_TEXELS;
  }

  /** The pass over the bricks of `list`, which find each other by the windows of `set`. */
  private dispatch(walk: VoxelWalkGpu, list: readonly Brick[], set: VolumeWindows<Brick>, settings: VolumeSettings): void {
    const count = list.length;
    if (count === 0) return;
    const neededWords = count * VOLUME_LIST_WORDS;
    const scratch = getVolumeScratch(this);
    if (scratch.listWords.length < neededWords) {
      let nextLen = Math.max(scratch.listWords.length || 256 * VOLUME_LIST_WORDS, neededWords);
      while (nextLen < neededWords) nextLen *= 2;
      scratch.listWords = new Int32Array(nextLen);
      scratch.listFloats = new Float32Array(scratch.listWords.buffer);
    }
    const words = scratch.listWords.subarray(0, neededWords);
    const f = scratch.listFloats;
    const byLevel = [0, 0, 0, 0];
    for (let k = 0; k < count; k++) {
      const b = list[k]!;
      byLevel[b.level]!++;
      const o = k * VOLUME_LIST_WORDS;
      words[o] = b.bx;
      words[o + 1] = b.by;
      words[o + 2] = b.bz;
      words[o + 3] = b.slot;
      // A brick last updated before a moving light's step blends its estimate in by at least the follow's window; its
      // first update after a start blends over what it starts from (voxel-light-volume-start.ts): its own light from
      // before when its slot holds it (published), else its coarser levels' light (the seeded bit).
      const start = b.updates === 0;
      const blend = start ? VOLUME_START_BLEND : this.lightFollow.behind(b) ? followWeight(volumeBlendWeight(b.updates), settings.followWindow) : volumeBlendWeight(b.updates);
      f[o + 4] = blend;
      words[o + 5] = b.samples;
      words[o + 6] = b.level | (start && !b.published && this.tuning.startSeed ? VOLUME_LIST_SEEDED : 0);
      // The filter's share by the rays its faces hold after this blend (none at a first update: see the filter). What a
      // brick starts from counts as one estimate where it holds its own light; a new brick's seed may be none.
      if (start) b.variance = 1;
      b.variance = volumeHistoryVariance(b.variance, start && !b.published ? 1 : blend);
      f[o + 7] = b.updates === 0 ? 0 : volumeFilterShare(volumeRaysHeld(settings.rays, b.variance));
    }
    this.gpu.dispatch(walk, words, count, this.frames, settings, set, (ms) => {
      this.stats.lastMs = ms;
      this.timings.push([...byLevel, Number(ms.toFixed(3))]);
      if (this.timings.length > 16) this.timings.shift();
      this.stats.timedMs += ms;
      this.stats.timedBricks += count;
      this.pacing.read(count, ms);
    });
    // Its encoder is its own, so the renderer's GPU time of the frame leaves it out.
    gpuPassTimes.add(this.pacing.ms(count));
  }

  /** How far the light has caught up (cheap: read every frame by a bench). */
  progress(): VoxelVolumeProgress {
    const settled = (this.stale.size === 0 || this.stats.followingOnly) && this.lookWaiting() === 0 && this.bricks.size > 0;
    const pending = this.walkChanges.size === 0 && this.toLook.size === 0 ? null : (k: string): boolean => this.walkChanges.has(k) || (this.toLook.size > 0 && this.toLook.has(parseBlockKey(k)));
    let nearSettled = volumeNearSettled(this.light.eye, pending, this.bricks, this.stale);
    for (let k = 3; k < this.windows.eyes.length && nearSettled; k += 3) nearSettled = volumeNearSettled(this.windows.eyes.slice(k, k + 3), pending, this.bricks, this.stale);
    return { texelsWritten: this.stats.texelsWritten, staleUnits: this.stale.size, waiting: this.lookWaiting() + this.waitingSlots.size, probesSettled: settled, probesStale: 0, settled, nearSettled, refined: settled && this.refiner.refined && !this.marks.editing && !this.lightFollow.following, following: this.lightFollow.following, lightChanges: this.sunSky.counts };
  }

  /** What the volume holds now (diagnostics, benches, checks). */
  diagnostics(): Record<string, unknown> {
    const { first } = this.windows.sets;
    const levels = first.dims.map((d, l) => ({ cellM: volumeCellM(l), window: d.map((n) => n * brickM(l)), kept: 0, stale: 0, origin: [...first.origins[l]!] }));
    for (const k of this.bricks.values()) levels[k.level]!.kept++;
    for (const k of this.stale) levels[k.level]!.stale++;
    return {
      store: 'volume',
      eyeRound: volumeEyeRound(this.light.eye, this.toLook.values(), this.bricks.values(), this.stale),
      kept: this.bricks.size,
      levels,
      // The sets of windows, each by its level-0 window (corner and size, metres): one for players near each other.
      sets: this.windows.used.map(({ origins, dims }) => [origins[0]!, dims[0]!].map((v) => v.map((n) => n * brickM(0)))),
      slots: this.gpu.capacity,
      slotsUsed: this.nextSlot - this.freeSlots.length,
      stale: this.stale.size,
      waiting: this.lookWaiting() + this.waitingSlots.size,
      settled: this.progress().settled,
      origin: [...first.origins[0]!],
      perFrame: this.pacing.startBricks,
      msPerBrick: this.pacing.msPerBrick,
      floorMs: this.pacing.floorMs,
      timings: this.timings,
      raysPerFace: this.tuning.at(this.deps.level()).rays,
      rayReachM: this.tuning.at(this.deps.level()).rayReachM,
      settleUpdates: this.marks.history.settle,
      historyUpdates: this.tuning.at(this.deps.level()).historyUpdates,
      refined: this.progress().refined,
      following: this.lightFollow.following,
      lightChanges: this.sunSky.counts,
      followWindow: this.tuning.at(this.deps.level()).followWindow,
      // What the surfaces' read does (the page's comparison flag, proven by what a bench reads back here).
      read: { ...this.light.flag },
      refining: this.refiner.ordered,
      lamps: this.lamps.count,
      baked: this.baked.state,
      // Where a hit has no list (no kept brick of any level holds it with one: it loops over the whole table): past every
      // window (lamps whose reach goes past the windows' box), or a brick waiting for a slot.
      lampLists: { entries: this.gpu.lamps.entries, bytes: this.gpu.lamps.bytes, ...this.gpu.lamps.stats, counts: this.gpu.lamps.lastCounts satisfies VolumeLampListCounts | null, lampsPastWindows: lampsPast(this.lamps, this.windows.boxes()), waitingForSlot: this.waitingSlots.size },
      sun: [...this.gpu.sun],
      gpuBytes: this.gpuBytes,
      pageBytes: this.pageBytes,
      budgetBytes: this.budget(),
      chunkGrids: this.chunkCells.size,
      // The sky's light on a surface facing up and down with nothing over it (the SH's irradiance), to check open cells by.
      skyUp: [0, 1, 2].map((k) => this.sky.coefficients[k]! * SH_E0 + this.sky.coefficients[3 + k]! * SH_E1),
      skyDown: [0, 1, 2].map((k) => this.sky.coefficients[k]! * SH_E0 - this.sky.coefficients[3 + k]! * SH_E1),
      looksChanged: this.looks.edits,
      looksChangedIds: this.looks.lastIds,
      glowing: this.looks.glowing,
      // The sun's aimed ray on (off only by the comparison flag): a reading that tells a comparison's two runs apart.
      sunAim: this.gpu.sunAim,
      filterStops: this.gpu.filterStops,
      // Each glowing material's one value (glow × the mean of what it draws), and whether texture means are known.
      glowValues: Object.fromEntries([...this.looks.glowIds].map((m) => [m, volumeLookGlow(this.deps.look(m), this.bounceMeans?.get(m) ?? null)])),
      meansMeasured: this.bounceMeans !== null,
      ...this.stats,
      marks: this.marks.count,
      // The stale bricks' waits (dispatches) and how many lie in their windows' edge rows: what a moving eye's settle reads.
      staleWaits: volumeStaleWaits(this.stale, this.stats.updates, this.windows.atEdge),
    };
  }

  /**
   * The volume's light in the scene's lights or out of them (a measurement: with it out, no lit program holds the
   * volume's node, so what the programs cost with it in is told from what the store's own work costs).
   */
  setLightShown(on: boolean): void {
    this.light.visible = on;
  }

  /** Every kept brick stale from nothing (a bench keeping the pass at work to measure it). */
  relightAll(): void {
    this.marks.all(this.frames, true);
  }

  /** Cells of `level` read back from the pool with the CPU's rule beside each (null: no walk yet). */
  async cells(points: readonly (readonly number[])[], level = 0): Promise<VoxelVolumeCell[] | null> {
    const t = this.deps.walk()?.table ?? null;
    if (t === null) return null;
    const src = t.source();
    const wanted = points.map((p) => {
      const c = [0, 1, 2].map((a) => Math.floor(p[a]! / volumeCellM(level)));
      const b = this.bricks.get(volumeBrickKey(c[0]! >> 2, c[1]! >> 2, c[2]! >> 2, level)) ?? null;
      return { c, b };
    });
    const rows = new Set<number>();
    for (const w of wanted) if (w.b !== null && w.b.slot >= 0) for (let f = 0; f < VOLUME_FACES; f++) rows.add(volumePoolTexel(w.b.slot, cellOf(w.c), f)[1]);
    const read = await this.gpu.readRows([...rows]);
    return wanted.map(({ c, b }) => {
      const faces: (number[] | null)[] = [];
      for (let f = 0; f < VOLUME_FACES; f++) {
        if (b === null || b.slot < 0) {
          faces.push(null);
          continue;
        }
        const [x, y] = volumePoolTexel(b.slot, cellOf(c), f);
        const word = read.get(y)?.[x] ?? 0;
        faces.push(word === 0 ? null : volumeDecode(word));
      }
      return { cell: c, kept: b !== null, slot: b?.slot ?? -1, updates: b?.updates ?? 0, holds: volumeLevelCellHolds(src, level, c[0]!, c[1]!, c[2]!), faces };
    });
  }

  /**
   * The lamp lists of the bricks of `level` holding `points` (metres) read back from the GPU, the CPU's rule for each
   * beside it (null: no walk yet).
   */
  async lampLists(points: readonly (readonly number[])[], level = 0): Promise<VoxelVolumeLampList[] | null> {
    if (this.deps.walk() === null) return null;
    const seen = new Map<number, Brick | [number, number, number]>();
    for (const p of points) {
      const c = [0, 1, 2].map((a) => Math.floor(p[a]! / brickM(level))) as [number, number, number];
      const key = volumeBrickKey(c[0], c[1], c[2], level);
      if (!seen.has(key)) seen.set(key, this.bricks.get(key) ?? c);
    }
    const slots = [...seen.values()].filter((b): b is Brick => !Array.isArray(b) && b.slot >= 0).map((b) => b.slot);
    const lamps = this.lamps;
    const pendingAll = this.lampsChanged;
    const read = await this.gpu.lamps.readSlots(slots);
    return [...seen.values()].map((b) => {
      const brick = Array.isArray(b) ? b : [b.bx, b.by, b.bz];
      const slot = Array.isArray(b) ? -1 : b.slot;
      const gpu = slot >= 0 ? (read.get(slot) ?? null) : null;
      const at = (gpu?.listed ?? []).map((i) => [...lamps.data.subarray(i * VOLUME_LAMP_FLOATS, i * VOLUME_LAMP_FLOATS + 3)]);
      return { brick, kept: slot >= 0, slot, pending: pendingAll || this.listJobs.has(slot), gpu, cpu: volumeBrickLamps(lamps.data, lamps.count, brick[0]!, brick[1]!, brick[2]!, this.gpu.lamps.entries, level), at };
    });
  }

  /**
   * The CPU reference beside the volume (a check, seconds of page time): at the cells of the room round `eye` (or the
   * cells given; `grid`: the floor's cells on a grid of that step within that span), each cell face's light read back
   * from the GPU and the path-traced reference's for each variant (its rays, bounces, reaches and colours), with where
   * its rays ended.
   */
  async reference(o: { eye?: readonly number[]; cells?: readonly VolumeCheckCell[]; grid?: { step: number; span: number }; variants: readonly VolumeReferenceVariant[] }): Promise<unknown> {
    const t = this.deps.walk()?.table ?? null;
    if (t === null) return null;
    const src = t.source();
    const cells = o.cells ?? (o.eye === undefined ? [] : volumeRoomCells(src, o.eye, 12, o.grid?.step, o.grid?.span));
    const gpu = await this.cells(cells.map((c) => c.cell.map((v) => (v + 0.5) * VOXEL_SIZE_M)));
    const entry = (x: number, y: number, z: number): number => {
      const g = this.chunkCells.get(`${x >> 5},${y >> 5},${z >> 5}`);
      if (g === undefined) return 0;
      return typeof g === 'number' ? g : g[(((x & 31) + 1) * 34 + ((z & 31) + 1)) * 34 + ((y & 31) + 1)]!;
    };
    const out = [];
    for (const [i, c] of cells.entries()) {
      const variants: Record<string, unknown> = {};
      for (const v of o.variants) {
        const means: VolumeBounceMeans | null = v.colours === 'looks' ? null : v.means === undefined ? this.bounceMeans : new Map(Object.entries(v.means).map(([k, m]) => [Number(k), m] as const));
        const colours = new VolumeColourCache(this.deps.look, means);
        const albedo = (air: readonly number[], face: number): readonly number[] => {
          if (v.albedo === 'cells') {
            const [x, y, z] = air as [number, number, number];
            const g = this.chunkCells.get(`${x >> 5},${y >> 5},${z >> 5}`);
            return volumeColourRgb(g === undefined || typeof g === 'number' ? 0 : volumeCellColour(g, [x >> 5, y >> 5, z >> 5], x, y, z, colours));
          }
          const axis = face >> 1;
          const sgn = (face & 1) === 1 ? -1 : 1;
          const s = [...air];
          s[axis]! -= sgn;
          const e = entry(s[0]!, s[1]!, s[2]!);
          return volumeColourRgb(e === 0 ? 0 : colours.word(e, axis !== 1 ? 0 : sgn > 0 ? 1 : 2));
        };
        const glow = (air: readonly number[], face: number): readonly number[] => {
          const [x, y, z] = air as [number, number, number];
          if (v.albedo === 'cells') {
            const g = this.chunkCells.get(`${x >> 5},${y >> 5},${z >> 5}`);
            return volumeDecode(g === undefined || typeof g === 'number' ? 0 : volumeCellGlow(g, [x >> 5, y >> 5, z >> 5], x, y, z, colours));
          }
          const s = [x, y, z];
          s[face >> 1]! -= (face & 1) === 1 ? -1 : 1;
          const e = entry(s[0]!, s[1]!, s[2]!);
          return e === 0 ? [0, 0, 0] : (colours.glow(e) ?? [0, 0, 0]);
        };
        const world: VolumeLightWorld = { src, sky: this.sky.coefficients, sun: this.gpu.sun, lamps: this.lamps.data, lampCount: this.lamps.count, albedo, glow };
        const counts: VolumeReferenceCounts = { rays: 0, sky: 0, lost: 0, hits: 0, past: 0, sunLit: 0 };
        const t0 = performance.now();
        const rgb = volumeReferenceFace(world, c.cell, c.face, { rays: v.rays, bounces: v.bounces, updateReach: this.tuning.at(this.deps.level()).rayReachM, ...(v.reach !== undefined ? { reach: v.reach } : {}), ...(v.sunReach !== undefined ? { sunReach: v.sunReach } : {}) }, counts);
        variants[v.name] = { rgb: rgb.map((x) => Number(x.toPrecision(4))), counts, ms: Math.round(performance.now() - t0) };
      }
      out.push({ ...c, gpu: gpu?.[i]?.faces[c.face] ?? null, updates: gpu?.[i]?.updates ?? 0, variants });
    }
    return out;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.offs.splice(0)) off();
    // (The light stays with the seat: it has the seat's own index again.)
    this.show(this.windows.sets.first);
    if (this.deps.seat === undefined) this.seat.dispose();
    else this.seat.leave();
    this.sky.dispose();
    this.gpu.dispose();
    this.bricks.clear();
    this.stale.clear();
    this.chunkCells.clear();
    this.looks.liquid.forgetAll();
    this.gridChanges.clear();
    this.walkChanges.clear();
    this.marks.clear();
  }
}

/** Lamps of a table whose reach goes past every one of the boxes (the windows': some of their light is in no list). */
function lampsPast(lamps: VolumeLampSet, boxes: readonly VolumeBox[]): number {
  return lamps.spheres.filter(([x, y, z, r]) => boxes.every(([lo, hi]) => [x!, y!, z!].some((v, a) => v - r! < lo[a]! || v + r! > hi[a]!))).length;
}

function cellOf(c: readonly number[]): number {
  return (c[0]! & 3) + 4 * ((c[1]! & 3) + 4 * (c[2]! & 3));
}

/** The scene's key light: the first shadow-casting directional light at its top, else the first directional one. */
export function keyLight(scene: THREE.Scene): THREE.DirectionalLight | null {
  let first: THREE.DirectionalLight | null = null;
  for (const o of scene.children) {
    const l = o as THREE.DirectionalLight;
    if (l.isDirectionalLight !== true) continue;
    if (l.castShadow) return l;
    first ??= l;
  }
  return first;
}

// ---------------------------------------------------------------------------------------------------------------
// The GPU side

/** A slot's sun records with none in them. */
const NO_SUN = new Uint32Array(VOLUME_SUN_RECORDS * VOLUME_SUN_RECORD_WORDS);

const SCALE_LABEL = 'voxel light volume scale';

/** The pool, the colours, the index and the update pass on three's device. */
class VolumeGpu {
  readonly pool: THREE.StorageTexture;
  readonly albedo: THREE.StorageTexture;
  /** The cells' glow words (as the colours: a word a cell, 0 none), read by the update only while {@link glowing}. */
  readonly glow: THREE.StorageTexture;
  /** Some kept cell glows: the update's rays read the glow words (none does: they are not read). */
  glowing = false;
  /** The cells under cover aim a ray at the sun records round them (off only for the page's comparison flag). */
  sunAim = true;
  /** The filter stops across surfaces and cover (off only for the page's comparison flag: no cover walks). */
  filterStops = true;
  /** Each slot's sun records (written and read by the update: a level-0 brick's sun-lit faces its neighbours aim at). */
  private readonly sunRecords: GpuBuffer;
  readonly capacity: number;
  /** Toward the sun (xyz), on (w); its colour × intensity. */
  readonly sun = new Float32Array(7);
  private readonly skyCoefficients = new Float32Array(12);
  /** The lamp table and the lamp lists. */
  readonly lamps: VolumeLampLists;
  /** The update's pipelines, asked for when first needed: with the area lights' code (1), with the glow emitters' (2). */
  private readonly updates = new PipelineVariants((v) => this.updateBuild((v & 1) !== 0, (v & 2) !== 0));
  private readonly params: GpuBuffer;
  /** The scale pass's pipeline (asked for with the volume, so a jump of the sun or the sky finds it) and its parameters. */
  private readonly scalePass: PipelineBuild;
  private scaleParams: GpuBuffer | null = null;
  private list: GpuBuffer | null = null;
  private readonly paramFloats = new Float32Array(VOLUME_PARAM_FLOATS);
  private readonly paramInts = new Int32Array(this.paramFloats.buffer);
  private readonly paramUints = new Uint32Array(this.paramFloats.buffer);
  private readBuf: GpuBuffer | null = null;
  private readonly query: unknown;
  private readonly stamps: GpuBuffer | null;
  private timing = false;
  private timingRuns = 0;

  constructor(
    private readonly device: VolumeDevice,
    private readonly renderer: RegionTextureRenderer,
    /** The slots and the textures the read loads: the seat's, kept past this volume. */
    private readonly seated: VolumeSeatTextures,
    listEntries: number,
  ) {
    this.capacity = seated.capacity;
    this.pool = seated.pool;
    this.lamps = new VolumeLampLists(device, this.capacity, listEntries);
    this.albedo = uintTexture(VOLUME_ALBEDO_WIDTH, Math.ceil(this.capacity / VOLUME_BRICKS_PER_ROW), 'voxel light volume colours');
    this.glow = uintTexture(VOLUME_ALBEDO_WIDTH, Math.ceil(this.capacity / VOLUME_BRICKS_PER_ROW), 'voxel light volume glows');
    this.sunRecords = device.createBuffer({ size: this.capacity * VOLUME_SUN_RECORDS * VOLUME_SUN_RECORD_WORDS * 4, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST, label: 'voxel light volume sun records' });
    this.updates.get(0);
    this.scalePass = new PipelineBuild(device, { layout: 'auto', compute: { module: device.createShaderModule({ code: volumeScaleWgsl(), label: SCALE_LABEL }), entryPoint: 'main' }, label: SCALE_LABEL });
    this.params = device.createBuffer({ size: VOLUME_PARAM_FLOATS * 4, usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST, label: 'voxel light volume params' });
    const timed = device.features?.has('timestamp-query') === true && device.createQuerySet !== undefined;
    this.query = timed ? device.createQuerySet!({ type: 'timestamp', count: 2 }) : null;
    this.stamps = timed ? device.createBuffer({ size: 16, usage: GPU_BUFFER_USAGE.QUERY_RESOLVE | GPU_BUFFER_USAGE.COPY_SRC, label: 'voxel light volume timestamps' }) : null;
    gpuTextureOf(renderer, this.pool);
    gpuTextureOf(renderer, this.albedo);
    gpuTextureOf(renderer, this.glow);
  }

  /** The indexes of a set of windows: of the seat's texture (the first's), or of one of its own (all zeros: nothing is found by it yet). */
  indexes(indexTex: THREE.StorageTexture = uintTexture(VOLUME_INDEX_WIDTH, VOLUME_INDEX_ROWS, 'voxel light volume index')): VolumeIndexes {
    gpuTextureOf(this.renderer, indexTex);
    return { indexTex, lampIndex: this.device.createBuffer({ size: INDEX_BYTES, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST, label: 'voxel light volume lamp list index' }) };
  }

  dropIndexes({ indexTex, lampIndex }: VolumeIndexes): void {
    if (indexTex !== this.seated.indexTex) indexTex.dispose();
    lampIndex.destroy();
  }

  private updateBuild(areas: boolean, glow: boolean): PipelineBuild {
    const label = `voxel light volume${areas ? ' (area lights)' : ''}${glow ? ' (glow emitters)' : ''}`;
    const module = this.device.createShaderModule({ code: volumeUpdateWgsl(areas, glow, this.lamps.entries), label });
    reportWgslErrors(module, label);
    return new PipelineBuild(this.device, { layout: 'auto', compute: { module, entryPoint: 'main' }, label });
  }

  /** The update's pipeline for the lamps in the table (null: none that reads each of them as what it is is there yet). */
  private updatePipeline(): ComputePipeline | null {
    return this.updates.get((this.lamps.hasAreas ? 1 : 0) | (this.lamps.hasGlow ? 2 : 0));
  }

  /**
   * Whether the lists and the update can run for the lamps as they are. Until then nothing is dispatched: the bricks
   * stay stale and show the light they have, and no frame waits for a compile.
   */
  ready(): boolean {
    return this.lamps.ready && this.updatePipeline() !== null;
  }

  /** GPU bytes: the pool, the colours, the glows, the first windows' indexes, the pass's buffers and the lamps' (the lists counted in the slots). */
  get bytes(): number {
    return this.capacity * slotBytes(this.lamps.entries) + 2 * INDEX_BYTES + (this.list?.size ?? 0) + VOLUME_PARAM_FLOATS * 4 + this.lamps.bytes - this.lamps.lists.size;
  }

  setSky(c: Float32Array): void {
    this.skyCoefficients.set(c);
  }

  /** The sky's coefficients the update lights by. */
  get sky(): Float32Array {
    return this.skyCoefficients;
  }

  /** A slot's light as given (six words a cell), its sun records forgotten: the brick before's lay elsewhere, and none was looked for. */
  writeLight(slot: number, words: Uint32Array): void {
    uploadTextureRegion(this.renderer, this.pool, words, { x: (slot % VOLUME_BRICKS_PER_ROW) * VOLUME_BRICK_TEXELS, y: Math.floor(slot / VOLUME_BRICKS_PER_ROW), z: 0, width: VOLUME_BRICK_TEXELS, height: 1, depth: 1 }, 4);
    this.device.queue.writeBuffer(this.sunRecords, slot * NO_SUN.byteLength, NO_SUN);
  }

  writeAlbedo(slot: number, words: Uint32Array): void {
    this.writeSlots(this.albedo, slot, words);
  }

  writeGlow(slot: number, words: Uint32Array): void {
    this.writeSlots(this.glow, slot, words);
  }

  /** The words of the slots from `slot` on, as many as `words` holds. */
  private writeSlots(texture: THREE.Texture, slot: number, words: Uint32Array): void {
    for (const { from, slots, ...box } of volumeStripBoxes(slot, words.length / VOLUME_BRICK_VOLUME)) {
      uploadTextureRegion(this.renderer, texture, words.subarray(from * VOLUME_BRICK_VOLUME, (from + slots) * VOLUME_BRICK_VOLUME), { ...box, z: 0, depth: 1 }, 4);
    }
  }

  writeIndex(to: VolumeIndexes, words: Uint32Array, rows: Iterable<number>): void {
    const w = VOLUME_INDEX_WIDTH;
    for (const [y, height] of volumeRowRuns(rows)) uploadTextureRegion(this.renderer, to.indexTex, words.subarray(y * w, (y + height) * w), { x: 0, y, z: 0, width: w, height, depth: 1 }, 4);
  }

  writeLampIndex(to: VolumeIndexes, words: Uint32Array, rows: Iterable<number>): void {
    const w = VOLUME_INDEX_WIDTH;
    for (const [y, height] of volumeRowRuns(rows)) this.device.queue.writeBuffer(to.lampIndex, y * w * 4, words.subarray(y * w, (y + height) * w));
  }

  /** The update of `count` listed bricks dispatched in the windows of `set` (its GPU ms given to `timed` once read, at most one reading in flight). */
  dispatch(walk: VoxelWalkGpu, words: Int32Array, count: number, frame: number, settings: Pick<VolumeSettings, 'rays' | 'rayReachM' | 'sunReachM' | 'reachCoarse'>, set: VolumeWindows<Brick>, timed: (ms: number) => void): boolean {
    const wb = walk.buffers();
    if (wb === null) return false;
    const d = this.device;
    const STORAGE = GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST;
    this.list = grownGpuBuffer(d, this.list, Math.max(words.byteLength, 256), STORAGE, 'voxel light volume bricks');
    d.queue.writeBuffer(this.list, 0, words);
    const lamps = this.lamps;
    const p = this.paramFloats;
    const pi = this.paramInts;
    const pu = this.paramUints;
    const o0 = set.origins[0]!;
    pi[0] = o0[0]!;
    pi[1] = o0[1]!;
    pi[2] = o0[2]!;
    pi[3] = count;
    pi[4] = VOLUME_WINDOW_BRICKS[0];
    pi[5] = VOLUME_WINDOW_BRICKS[1];
    pi[6] = VOLUME_WINDOW_BRICKS[2];
    pi[7] = settings.rays;
    p[8] = this.sun[0]!;
    p[9] = this.sun[1]!;
    p[10] = this.sun[2]!;
    p[11] = this.sun[3]!;
    p[12] = this.sun[4]!;
    p[13] = this.sun[5]!;
    p[14] = this.sun[6]!;
    p[15] = settings.sunReachM;
    for (let b = 0; b < 4; b++) {
      const dst = 16 + b * 4;
      const src = b * 3;
      p[dst] = this.skyCoefficients[src]!;
      p[dst + 1] = this.skyCoefficients[src + 1]!;
      p[dst + 2] = this.skyCoefficients[src + 2]!;
      p[dst + 3] = 0;
    }
    p[32] = settings.rayReachM;
    p[33] = lamps.lampCount;
    p[34] = BOUNCE_ALBEDO;
    p[35] = frame;
    pu[36] = wb.maxLevel;
    pu[37] = this.glowing ? 1 : 0;
    pu[38] = this.sunAim ? 1 : 0;
    pu[39] = this.filterStops ? 1 : 0;
    // The first coarse corner's last word: a ray past the reach reads the coarse levels' light there.
    for (let l = 1; l < VOLUME_LEVELS; l++) {
      const dst = VOLUME_PARAM_COARSE + (l - 1) * 4;
      const ol = set.origins[l]!;
      pi[dst] = ol[0]!;
      pi[dst + 1] = ol[1]!;
      pi[dst + 2] = ol[2]!;
      pi[dst + 3] = l === 1 && settings.reachCoarse > 0 ? 1 : 0;
    }
    d.queue.writeBuffer(this.params, 0, p);
    const pipeline = this.updatePipeline();
    if (pipeline === null) return false;
    const group = this.bindings(set, pipeline, wb, this.list);
    if (group === null) return false;
    const enc = d.createCommandEncoder();
    const run = this.timingRuns++;
    const time = this.query !== null && this.stamps !== null && !this.timing && (run < 4 || (run & 7) === 0);
    const pass = enc.beginComputePass(time ? { label: 'voxel light volume', timestampWrites: { querySet: this.query, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : { label: 'voxel light volume' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    (pass as unknown as { dispatchWorkgroups(x: number, y: number): void }).dispatchWorkgroups(count, VOLUME_FACES);
    pass.end();
    let read: GpuBuffer | null = null;
    if (time) {
      read = (this.readBuf ??= d.createBuffer({ size: 16, usage: GPU_MAP_READ | GPU_BUFFER_USAGE.COPY_DST, label: 'voxel light volume timestamps read' }));
      enc.resolveQuerySet!(this.query, 0, 2, this.stamps!, 0);
      enc.copyBufferToBuffer(this.stamps!, 0, read, 0, 16);
    }
    d.queue.submit([enc.finish()]);
    if (read !== null) {
      this.timing = true;
      const r = read;
      queueMicrotask(() => {
        if (r !== this.readBuf) {
          r.destroy();
          this.timing = false;
          return;
        }
        r.mapAsync(GPU_MAP_READ).then(
          () => {
            const t = new BigUint64Array(r.getMappedRange());
            const ms = Number(t[1]! - t[0]!) / 1e6;
            r.unmap();
            if (r !== this.readBuf) r.destroy();
            this.timing = false;
            if (ms > 0) timed(ms);
          },
          () => {
            if (r !== this.readBuf) r.destroy();
            this.timing = false;
          },
        );
      });
    }
    return true;
  }

  /** What the update's pipeline is bound to in the windows of `set`: made anew once a buffer or a texture is another. */
  private bindings(set: VolumeWindows<Brick>, pipeline: ComputePipeline, walk: { readonly table: GpuBuffer; readonly pages: GpuBuffer }, list: GpuBuffer): unknown {
    const view = (t: THREE.Texture): { createView(): unknown } | null => gpuTextureOf(this.renderer, t) as { createView(): unknown } | null;
    const { lamps } = this;
    const pool = view(this.pool);
    const albedo = view(this.albedo);
    const glow = view(this.glow);
    const index = view(set.gpu.indexTex);
    if (pool === null || albedo === null || glow === null || index === null) return null;
    const of = [pipeline, this.params, list, lamps.lampBuffer, walk.table, walk.pages, pool, index, albedo, lamps.lists, set.gpu.lampIndex, glow, this.sunRecords];
    if (set.bound === null || set.bound.of.some((v, k) => v !== of[k])) {
      const resources = [
        { buffer: this.params },
        { buffer: list },
        { buffer: lamps.lampBuffer },
        { buffer: walk.table },
        { buffer: walk.pages },
        pool.createView(),
        index.createView(),
        albedo.createView(),
        { buffer: lamps.lists },
        { buffer: set.gpu.lampIndex },
        glow.createView(),
        { buffer: this.sunRecords },
      ];
      set.bound = { of, group: this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: resources.map((resource, binding) => ({ binding, resource })) }) };
    }
    return set.bound.group;
  }

  /**
   * The light of every slot up to `slots` scaled colour by colour, in one pass (a jump of the sun or the sky:
   * voxel-light-volume-start.ts). Slots no kept brick holds are scaled too: a brick that takes one starts from its
   * coarser levels, never from what the slot held. Without its pipeline yet (the volume's first moments) nothing is
   * scaled: the bricks' own updates bring the change.
   */
  scale(scale: readonly number[], slots: number): void {
    const rows = Math.ceil(slots / VOLUME_BRICKS_PER_ROW);
    const pool = gpuTextureOf(this.renderer, this.pool) as { createView(): unknown } | null;
    const pipeline = this.scalePass.ready;
    if (rows === 0 || pool === null || pipeline === null) return;
    const d = this.device;
    this.scaleParams ??= d.createBuffer({ size: 32, usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST, label: `${SCALE_LABEL} params` });
    const p = new Float32Array(8);
    p.set([scale[0]!, scale[1]!, scale[2]!, 0], 0);
    new Uint32Array(p.buffer).set([rows, 0, 0, 0], 4);
    d.queue.writeBuffer(this.scaleParams, 0, p);
    const group = d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.scaleParams } }, { binding: 1, resource: pool.createView() }] });
    const enc = d.createCommandEncoder();
    const pass = enc.beginComputePass({ label: SCALE_LABEL });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    (pass as unknown as { dispatchWorkgroups(x: number, y: number): void }).dispatchWorkgroups(Math.ceil(VOLUME_POOL_WIDTH / VOLUME_SCALE_WORKGROUP), rows);
    pass.end();
    d.queue.submit([enc.finish()]);
  }

  /** Whole pool rows read back (a check of what the pass wrote). */
  async readRows(rows: readonly number[]): Promise<Map<number, Uint32Array>> {
    const out = new Map<number, Uint32Array>();
    const pool = gpuTextureOf(this.renderer, this.pool) as GpuTexture | null;
    if (pool === null || rows.length === 0) return out;
    const d = this.device;
    const bytes = VOLUME_POOL_WIDTH * 4;
    const buf = d.createBuffer({ size: bytes * rows.length, usage: GPU_MAP_READ | GPU_BUFFER_USAGE.COPY_DST, label: 'voxel light volume read' });
    const enc = d.createCommandEncoder();
    rows.forEach((y, k) => enc.copyTextureToBuffer!({ texture: pool, origin: { x: 0, y, z: 0 } }, { buffer: buf, offset: k * bytes, bytesPerRow: bytes, rowsPerImage: 1 } as { buffer: GpuBuffer; bytesPerRow: number; rowsPerImage: number }, { width: VOLUME_POOL_WIDTH, height: 1, depthOrArrayLayers: 1 }));
    d.queue.submit([enc.finish()]);
    await buf.mapAsync(GPU_MAP_READ);
    const all = new Uint32Array(buf.getMappedRange().slice(0));
    buf.unmap();
    buf.destroy();
    rows.forEach((y, k) => out.set(y, all.subarray((k * bytes) / 4, ((k + 1) * bytes) / 4)));
    return out;
  }

  dispose(): void {
    const readBuf = this.readBuf;
    this.readBuf = null;
    if (readBuf !== null && !this.timing) readBuf.destroy();
    for (const b of [this.params, this.list, this.stamps, this.sunRecords, this.scaleParams]) b?.destroy();
    this.lamps.dispose();
    (this.query as { destroy?(): void } | null)?.destroy?.();
    this.albedo.dispose();
    this.glow.dispose();
  }
}

/** Bytes of an index of a set of windows (a word a brick of every level's window, stacked by rows). */
const INDEX_BYTES = VOLUME_INDEX_WIDTH * VOLUME_INDEX_ROWS * 4;
