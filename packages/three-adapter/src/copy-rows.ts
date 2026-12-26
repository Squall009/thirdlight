/**
 * Stored copies as rows of the culled-instance table (`occlusion-instances.ts`): what the table keeps of each
 * set of copies the GPU draws (`copies-gpu.ts` on WebGPU), and the frame's selection data the copies' compute
 * pass reads (`copy-rows-select.ts`; the rule: `copy-rows-rule.ts`).
 *
 * - **A set** keeps its copies once in the table's pools (a place per copy, its floats written only when a
 *   copy changes) and its per-copy state (level, fade) beside them, a place per copy and LOD group.
 * - **A list** (an output) is what one or more draws draw: a level of a LOD group, the meshes outside every
 *   group, or the near-shadow draws. Each has a range of its own in the pools for its order (the copies the
 *   pass appended: those in view from the front, the rest from the back), its visibility and its two passes'
 *   lists, as any culled draw has.
 * - **A row** is one draw (a mesh of a list): the list's first mesh compacts the list on the pyramid's path
 *   and writes the arguments of the meshes that share it; near-shadow rows are drawn by shadow cameras only.
 *
 * Sets are listed every frame some pass draws them, whatever the occlusion path: on WebGPU every stored copy of
 * a listed set is picked in compute, and the pyramid's tests only come on top. A set in the scene that no pass
 * needs (none of its blocks seen, none casting) keeps its places unlisted.
 *
 * - **A share** (`CopyRowsShare`): sets of one model with nothing of their own draw through one row per mesh and
 *   level. Each keeps its own places, state and selection; their selections append to the share's lists, a set's
 *   copies at its own range of slots there (`ShareSlots`). The share's draws read one frame: each set's copies are
 *   written again, composed with its world, into the share's places (`writeComposedCopies`), with their spheres and
 *   state (the selection writes those). A share's lists hold its sets' counts summed, grown, never refitted a set.
 */
import * as THREE from 'three';
import { Asked, HeldListing } from './copy-rows-held';
import { DECAL_LAYERS_ALL } from '@thirdlight/project-model';
import { grownCapacity } from '@thirdlight/shared';
import * as TSLTyped from 'three/tsl';
import { ReadbackBuffer, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import type { CulledCopies, CulledDepth } from './attribute-instancing';
import { readbackOwner } from './frame-parts';
import { COPY_LEVEL_FADE_S, COPY_ROW_FLOATS, COPY_STATE_LEVELS, copyFadeStep, type CopyDrawEnd } from './copy-rows-rule';
import { copySelectKernels, NO_OUTPUT, SELECT_COVER, SELECT_DISPATCH_ROW, SELECT_THINS, SELECT_CULLS, SELECT_WORKGROUP, SELECTION_F32, SELECTION_U32, type SelectKernels, type SelectTableLayout } from './copy-rows-select';
import type { CoverThinning } from './cover-placement';
import { releaseReadback, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import type { LodTuning } from './lod-switch';
import { ShareSlots, writeComposedCopies } from './copy-rows-share';
import { CopyDrawTable } from './copy-draw-table';
import { CopyGeometryPools, geometryLayoutKey, type CopyGeometryPoolLease } from './copy-geometry-pool';
import { type CopyMergedPath } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { PAINT_COPIES_KEY, PAINT_STREAM_KEY } from './vertex-paint-draw';
import { maxScaleOf, type CullView } from './view-cull';
import { WIND_STILL_ATTRIBUTE } from './wind-reach';
import { WrittenSpans } from './written-spans';

const TSL: N = TSLTyped;

/** Frames between read-backs of the lists' counts (diagnostics and the frame probe's count). */
const READBACK_FRAMES = 30;
/** Seconds a frame's fade may run at most (a page that drew nothing for a while finishes its fades, no more). */
const MAX_FADE_DT_S = 0.25;
/** Places a share's lists start with (grown by doubling as sets join). */
const SHARE_LEAST = 64;
/** Milliseconds past the last change (and a fade's time) before a still view's pick is no longer run. */
const STILL_MARGIN_MS = 250;
/** A sphere radius no frustum or pyramid test leaves out (vertices with no known bound). */
const UNBOUNDED_REACH_M = 1e9;
/** Places the selection data's parts start with (grown by doubling). */
const FIRST_CHUNKS = 64;
const FIRST_OUTPUTS = 64;
const FIRST_HEADS = 1024;
const FIRST_FLOATS = 1024;

/** One draw of a set as the table reads it. */
export interface CopyRowsMesh {
  readonly mesh: THREE.Mesh;
  /** Its LOD group and level (group -1: drawn at every level but the cull). */
  readonly group: number;
  readonly level: number;
  /** A shadow-only draw of the copies near the eye (most detailed level). */
  readonly near: boolean;
  /** A cached static shadow map draws every copy through it. */
  readonly staticAll: boolean;
  /** Optional initial per-row values written into the per-draw table on adopt. */
  readonly local?: THREE.Matrix4;
  readonly bend?: number;
  readonly shrinkReach?: number;
  /** Optional geometry pool placement overriding the mesh's own drawRange. */
  readonly firstIndex?: number;
  readonly baseVertex?: number;
}

/** A set of stored copies the table draws (copies-gpu.ts's, on WebGPU). */
export interface CopyRowsSource {
  /** What the set is, for a refusal's message (a cover's `<source>:<rule>`; absent: "a copy set"). */
  readonly name?: string;
  readonly count: number;
  readonly groups: readonly { readonly distances: readonly number[]; readonly culls: boolean }[];
  readonly meshes: readonly CopyRowsMesh[];
  /** Changes whenever a copy does (its floats are written again). */
  readonly copiesVersion: number;
  /**
   * The copies' {@link COPY_ROW_FLOATS} floats into `target` from copy `at`: every copy, or (with `since`, the
   * version last written) only those changed since, returned as [start, end) pairs of copies; null: every copy
   * was written. `before`: the copies of the set this one takes the place of still stand from there on (its first
   * write only): what both hold is copied from them.
   */
  writeCopies(target: Float32Array, at: number, since?: number, before?: number): readonly number[] | null;
  /** Only its first so many copies are looked at now (absent: all; it moves {@link changes}): the rest need not be written. */
  readonly used?: number;
  /** Ground cover: what the set's places are (a set of point sets) and how it thins across the ground; absent: stored copies. */
  readonly cover?: CoverThinning | null;
  /**
   * The model's shared rows it draws through (absent or null: rows of its own), read when the table takes it. Its
   * groups and level outputs are the share's; its world must stay rigid with one scale while it shares (the copies
   * are written composed with it; a set whose world is not leaves the share and is taken again without it).
   */
  readonly share?: CopyRowsShare | null;
  /** The set's world matrix (the copies' places are in its frame). */
  readonly world: THREE.Matrix4;
  /** The model's sphere at scale 1 (`modelSphereOf`): its radius, and its centre in model space. */
  readonly modelReach: number;
  readonly modelCentre: readonly [number, number, number];
  /** The falloff by distance (level units at scale 1), null: none. */
  readonly density: { readonly from: number; readonly to: number; readonly min: number } | null;
  /** The near-shadow draws' reach (m; null: none). */
  readonly nearReach: number | null;
  /** Where its copies end by its model's size (absent or null: no end; the copies' own cull level stands). */
  readonly end?: CopyDrawEnd | null;
  /**
   * Where each block of copies draws one level (the set's copies do not pick their own): its blocks' levels per
   * group, block-major (`[block × groups + group]`, -1: none picked yet), picked on the page with the hysteresis;
   * each copy's block index rides in its floats. Null: each copy picks its own level.
   */
  blockLevels(): Int16Array | null;
  /**
   * Changes whenever its blocks' levels, its falloff, its end or {@link used} may have (absent: they may every frame). What else its
   * selection reads (its copies, world, tuning, vertices' reach) is asked on its own.
   */
  readonly changes?: number;
  readonly tuning: LodTuning;
  /** How far the draws' vertices move past their copies' spheres now (m; null: no known bound). */
  vertexReach(): number | null;
  /** Some draw of it is in the scene and shown. */
  shown(): boolean;
  /**
   * Some draw of it is needed by a pass this frame (absent: whenever shown). A set shown but not drawn keeps its places
   * and is not listed: no selection, no parameters, no rows until a pass needs it again.
   */
  drawn?(): boolean;
  /**
   * Its copies are drawn into a cached static shadow map whatever the view (absent: never): while no pass of the
   * view lists it, its copies are still placed and kept written (not listed: no selection), for that map's pass.
   */
  castsStatic?(): boolean;
  /** The table let go of it (disposed): its draws draw as they would without one. */
  released(): void;
}

/** The draws several sets of one model share (one row per mesh and level), in one frame. */
export interface CopyRowsShare {
  readonly name?: string;
  readonly groups: CopyRowsSource['groups'];
  readonly meshes: readonly CopyRowsMesh[];
  /** The share's draws' world matrix: its sets' copies are written composed into this frame. */
  readonly world: THREE.Matrix4;
}

/** One list of a set or a share: the draws of one level of one group, the ungrouped draws, or the near-shadow draws. */
interface Output {
  readonly key: string;
  /** A ground cover set's (counted apart from stored copies). */
  readonly cover: boolean;
  /** Its places (a share's: its capacity, grown as sets join). */
  cap: number;
  base: number;
  /** This frame's index (its counts' place), -1 when not listed: its slot, kept while it has places. */
  index: number;
  slot: number;
  readonly rows: CopyRow[];
  /** Copies in view and copies listed, from the last read-back. */
  front: number;
  back: number;
}

/** Per group (at least one): its level outputs, the ungrouped output (group 0) and its near output. */
type Selections = { readonly group: number; readonly levels: (Output | null)[]; readonly ungrouped: Output | null; readonly near: Output | null }[];

/** A set's entry. */
interface CopySet {
  readonly src: CopyRowsSource;
  /** Its copies' first place, its state's, and the places its state takes (copies × groups). */
  copies: number;
  state: number;
  readonly places: number;
  copied: number;
  /** The copies' places of the set it took the place of, held until its own are first written (null: none). */
  before: { readonly copies: number; readonly count: number } | null;
  /** Its own outputs (none when it draws through a share). */
  readonly outputs: Output[];
  readonly selections: Selections;
  listed: boolean;
  /** What its source said when it was last asked. */
  asked: Asked;
  /** Its places did not fit within the pools' limit (retried each frame it is shown). */
  refused: boolean;
  /** The share it draws through (null: its own rows), its first slot in the share's lists, and what of its copies was last written there (version; NaN: nothing, or written again). */
  share: ShareEntry | null;
  shareAt: number;
  composed: number;
  /** Its world as this frame has it, how often it has changed, and the change its composed copies were written at. */
  readonly world: Float64Array;
  moves: number;
  composedAt: number;
  /**
   * Its selection data's places, kept for its life (-1: none yet): its chunks (pairs), its headers with its level
   * outputs and blocks' levels after them, its parameters (floats); and whether its chunks name its headers now.
   */
  chunkAt: number;
  headAt: number;
  headN: number;
  floatAt: number;
  floatN: number;
  active: boolean;
  chunksWrittenHeadAt: number;
  /** What its headers and its parameters were last written from ({@link CopyRowsSource.changes}; NaN: write them). */
  dataAt: number;
  readonly given: { changes: number; moves: number; tuning: number; invZoom: number; reach: number };
}

/** A share's entry: its lists and rows, its places (copies × groups, as a set's), its sets. */
interface ShareEntry {
  readonly share: CopyRowsShare;
  readonly outputs: Output[];
  readonly selections: Selections;
  readonly slots: ShareSlots;
  readonly members: Set<CopySet>;
  /** Copies its lists and places hold (its members' summed at least). */
  capacity: number;
  /** Its copies' first place, and its state's (-1: none now). */
  copies: number;
  state: number;
  /** The frame its lists were last listed in. */
  listedIn: number;
}

/** One row of the table that draws a set's list (a mesh). */
export interface CopyRow extends CulledCopies {
  readonly copy: true;
  readonly whole?: undefined;
  readonly mesh: THREE.Mesh;
  readonly output: Output;
  /** The list's first row compacts it and writes the arguments of the others (its sharers). */
  owner: boolean;
  sharers: number;
  /** Drawn by shadow cameras only (a near-shadow draw). */
  readonly otherOnly: boolean;
  readonly staticAll: boolean;
  /** The set's copies' first place (its spheres, its floats). */
  copies: number;
  /** Its state's first place (the group's). */
  stateAt: number;
  /** The level it draws (-1: no fade: ungrouped or near). */
  readonly level: number;
  row: number;
  firstPass: boolean;
  fresh: boolean;
  list: number;
  depth: CulledDepth | null;
  /** Triangles one copy draws (diagnostics). */
  readonly triangles: number;
  /** Stable slot index inside {@link CopyRowsTable.drawTable} (-1 once freed). */
  tableIndex: number;
  /** Lookup path used by this row's table. */
  readonly mergedPath: CopyMergedPath;
  /** Start of this row's range of `cap` places in the shared range space. */
  rangeStart: number;
  /** Per-row placement and visual parameters mirrored into the per-draw table. */
  local: THREE.Matrix4;
  bend: number;
  shrinkReach: number;
  colorR: number;
  colorG: number;
  colorB: number;
  /** Geometry draw parameters (overridden by pool placement when pooled). */
  firstIndex: number;
  baseVertex: number;
  indexCount: number;
  indexed: boolean;
  /** Reference-counted lease into {@link CopyRowsTable.geometryPools} when pooled. */
  poolLease: CopyGeometryPoolLease | null;
  leaseHasWindStill: boolean;
  /** World matrix the row is drawn under (a share's origin holder or an own set's world). */
  readonly world: THREE.Matrix4;
  /** True for model shares (origin shares merge across models); false for own sets. */
  readonly sharedWorld: boolean;
  /** Dirty-tracking for {@link syncDrawRow} so steady frames skip redundant table writes. */
  tableDirty?: boolean;
  syncedPlaced?: boolean;
  syncedBase?: number;
  syncedOutputIndex?: number;
  syncedCap?: number;
  syncedCopies?: number;
  syncedStateAt?: number;
}

/** One read-back of the lists' counts, summed ({@link CopyRowsDiagnostics} says what each is). */
export interface CopyCountsRead {
  readonly inView: number;
  readonly listed: number;
  readonly triangles: number;
  readonly levels: ReadonlyArray<{ readonly inView: number; readonly triangles: number }>;
  readonly coverInView: number;
  readonly coverTriangles: number;
}

/**
 * The lists' counts as the diagnostics sum them: each list's copies in view (`front`) and those only shadow cameras
 * hold (`back`), times its rows' triangles. Ground cover apart; a near-shadow list is counted as listed, never in view.
 */
export function tallyCopyCounts(outputs: ReadonlyArray<{ readonly key: string; readonly cover: boolean; readonly front: number; readonly back: number; readonly rows: ReadonlyArray<{ readonly level: number; readonly triangles: number }> }>): CopyCountsRead {
  let inView = 0;
  let listed = 0;
  let triangles = 0;
  let coverInView = 0;
  let coverTriangles = 0;
  const levels: Array<{ inView: number; triangles: number }> = [];
  for (const o of outputs) {
    let tris = 0;
    for (const r of o.rows) tris += o.front * r.triangles;
    if (o.cover) {
      coverInView += o.front;
      coverTriangles += tris;
      continue;
    }
    if (!o.key.startsWith('near')) {
      inView += o.front;
      triangles += tris;
      const level = Math.max(0, o.rows[0]?.level ?? 0);
      while (levels.length <= level) levels.push({ inView: 0, triangles: 0 });
      levels[level]!.inView += o.front;
      levels[level]!.triangles += tris;
    }
    listed += o.front + o.back;
  }
  return { inView, listed, triangles, levels, coverInView, coverTriangles };
}

/** The pools and the allocator the table lends its copy sets. */
export interface CopyRowsHost {
  /**
   * A range of `n` places of lists and state: a few bytes each, and many (a list holds every copy of its set, and a
   * set has a list a level); -1: the pools cannot grow to it within the device's binding limit.
   */
  alloc(n: number): number;
  /** A range of `n` copies (their floats and spheres: most of the pools' bytes, so only what is stored takes one); -1 as above. */
  allocCopies(n: number): number;
  releaseCopies(base: number, n: number): void;
  /** Room made at once for what is about to be asked. */
  reserve?(copies: number, places: number): void;
  /** A set's places were refused (`places` in all): it is not drawn while they do not fit. */
  refused?(src: CopyRowsSource, places: number): void;
  /** A set's level group has more levels (`levels`) than a copy's state holds: only its first ones are drawn. */
  tooManyLevels?(src: CopyRowsSource, levels: number): void;
  release(base: number, n: number): void;
  readonly matrices: StorageBufferAttribute;
  readonly spheres: StorageBufferAttribute;
  readonly visible: StorageBufferAttribute;
  readonly slots: StorageBufferAttribute;
  readonly lists: StorageBufferAttribute;
  /** A range of the matrices written (uploaded with the frame's pools). */
  dirtyMatrices(start: number, end: number): void;
  /** A range of the GPU-only state zeroed (a place newly given). */
  zeroVisible(start: number, end: number): void;
  /** Called immediately after a row's draw-table slot is freed. */
  onFreeRow?(row: CopyRow): void;
}

/** What a kind of set reports: sets, their places, the last frame's rows and lists, and (from the last read-back) the copies the view's lists held and their triangles. */
export interface CopyRowsKindDiagnostics {
  readonly sets: number;
  readonly copies: number;
  readonly rows: number;
  readonly lists: number;
  readonly inView: number;
  readonly triangles: number;
}

/** What the copy sets report (diagnostics and the profiler's counters); the stored copies' sets, ground cover's in `cover`. */
export interface CopyRowsDiagnostics {
  readonly sets: number;
  readonly copies: number;
  /** Rows and lists in the last frame's table. */
  readonly rows: number;
  readonly lists: number;
  /** Stored copies' sets drawn through their model's shared rows, and the shares (models) they draw through. */
  readonly shared: number;
  readonly models: number;
  /** From the last read-back: copies the view's lists held (in view) and all lists held (shadow cameras too). */
  readonly inView: number;
  readonly listed: number;
  /** Triangles the view's lists hold (before the pyramid's tests). */
  readonly triangles: number;
  /** The view's stored copies and their triangles by the level they draw (index: the level; ungrouped and models without levels: 0). */
  readonly levels: ReadonlyArray<{ readonly inView: number; readonly triangles: number }>;
  /** Ground cover's point sets as rows (their places are points, held or free). */
  readonly cover: CopyRowsKindDiagnostics;
  /** GPU memory of the selection data and the counters (the copies' places are the pools'). */
  readonly bytes: number;
  /** Selections run (frames) since made, and frames that kept the last one (nothing changed). */
  readonly runs: number;
  readonly skipped: number;
  /** Values of the selection data (u32: chunks, headers, lists' places) and of its parameters (floats) the last frame wrote. */
  readonly selectionWrites: { readonly data: number; readonly floats: number };
  /** Shared geometry pool buffers: bytes allocated, bytes free, and live chunk count. */
  readonly poolBytes: number;
  readonly poolFree: number;
  readonly poolChunks: number;
  /** How rows locate their per-draw table entry (`first-instance` or `per-row`). */
  readonly mergedPath: CopyMergedPath;
}


/** The selection passes' uniform nodes (see `SelectView`). */
function selectUniforms(): { eye: N; planes: N; fadeStep: N; now: N; rowCount: N; chunkCount: N; headersAt: N; outsAt: N; outputCount: N } {
  return {
    eye: TSL.uniform(new THREE.Vector3()),
    planes: TSL.uniformArray(Array.from({ length: 6 }, () => new THREE.Vector4())),
    fadeStep: TSL.uniform(0, 'uint'),
    now: TSL.uniform(0),
    rowCount: TSL.uniform(0, 'uint'),
    chunkCount: TSL.uniform(0, 'uint'),
    headersAt: TSL.uniform(0, 'uint'),
    outsAt: TSL.uniform(0, 'uint'),
    outputCount: TSL.uniform(0, 'uint'),
  };
}

/** The copy sets of one table. */
const drawBuffersByTable = new WeakMap<
  CopyRowsTable,
  { draws: StorageBufferAttribute; rangeToRow: StorageBufferAttribute; staticArgs: StorageBufferAttribute }
>();

export class CopyRowsTable {
  /** Shared vertex/index geometry pools keyed by material and layout. */
  readonly geometryPools = new CopyGeometryPools();
  /** Per-draw storage table, range-to-row lookup and static indirect args. */
  readonly drawTable: CopyDrawTable;
  private readonly sets = new Map<CopyRowsSource, CopySet>();
  private readonly shares = new Map<CopyRowsShare, ShareEntry>();
  private readonly frameSets: CopySet[] = [];
  private readonly frameOutputs: Output[] = [];
  /** The last frame's listing, taken again while it holds. */
  readonly held = new HeldListing<CopySet>();
  private data: StorageBufferAttribute;
  private floats: StorageBufferAttribute;
  private tally: StorageBufferAttribute;
  private counts: StorageBufferAttribute;
  /** Their generation: a pick runs again when a buffer is made anew. */
  private generation = 0;
  private kernels: SelectKernels | null = null;
  /** The passes' uniforms (set every run). */
  private readonly uniforms = selectUniforms();
  /**
   * The selection data's places, each set's (and each list's counts slot) kept for its life and used again once let
   * go: chunks (pairs of u32), lists' slots, the sets' headers (from a first, empty one), their parameters.
   */
  private readonly chunkPlaces = new RangeAllocator(FIRST_CHUNKS);
  private readonly outPlaces = new RangeAllocator(FIRST_OUTPUTS);
  private readonly headPlaces = new RangeAllocator(FIRST_HEADS);
  private readonly floatPlaces = new RangeAllocator(FIRST_FLOATS);
  /** The places the data is laid out for (made anew when one of them grew) and the listing it was last written for, and where its parts start. */
  private readonly laidOut = { chunks: 0, outs: 0, heads: 0, listing: -1 };
  private readonly layoutAt = { headers: 0, outs: 0 };
  /** What of the data and the parameters was written since their last upload. */
  private readonly dataSpans = new WrittenSpans();
  private readonly floatSpans = new WrittenSpans();
  /** Values of the selection data and of the parameters the last run wrote. */
  private lastWrites = { data: 0, floats: 0 };
  /** Something a pick reads changed this frame (the data, the parameters, the copies), and when it last did. */
  private changed = true;
  private lastChange = 0;
  private readonly sig = { view: Number.NaN, rows: -1, rowsSig: -1, tableGen: -1, gen: -1 };
  private rowsSig = 0;
  /** Frames whose pick was not run (nothing changed since the last one). */
  private skipped = 0;
  private lastRun = Number.NaN;
  /** This frame's selection ran (the rows' lists and arguments are this frame's). */
  ran = false;
  private runs = 0;
  private frames = 0;
  private reading = false;
  /** A pick ran since the counts were last read. */
  private unread = false;
  private readback: ReadbackBuffer | null = null;
  private read: CopyCountsRead = tallyCopyCounts([]);

  constructor(
    private readonly renderer: WebGPURenderer,
    private readonly host: CopyRowsHost,
    private readonly layout: SelectTableLayout,
    /** Asked for another frame (a host drawing on demand): a set taken, or a pick whose fades are still running. */
    private readonly onChange?: () => void,
    mergedPath: CopyMergedPath = 'first-instance',
  ) {
    this.drawTable = new CopyDrawTable(renderer, mergedPath);
    this.data = makeBuffer('uint', 64, 'data');
    this.floats = makeBuffer('float', FIRST_FLOATS, 'floats');
    // The empty header (no copies) every chunk of no set names.
    this.headPlaces.alloc(SELECTION_U32);
    this.tally = makeBuffer('uint', 16, 'tally');
    this.counts = makeBuffer('uint', 16, 'counts');
  }

  get mergedPath(): CopyMergedPath {
    return this.drawTable.mergedPath;
  }

  /**
   * A set's draws become table rows, its own or its share's (false: it cannot: nothing to draw). `after`: the set it
   * takes the place of (another size of it), let go with this once its copies there were handed on.
   */
  adopt(src: CopyRowsSource, after?: CopyRowsSource): boolean {
    if (this.sets.has(src)) return true;
    if (src.count <= 0 || src.meshes.length === 0) return false;
    const groups = Math.max(1, src.groups.length);
    // A copy's state keeps its level in a few bits: a longer chain (an authored `_LOD<n>` one) draws its first levels,
    // its last kept level standing in for the rest, and the author is told.
    const longest = Math.max(0, ...src.groups.map((gr) => gr.distances.length));
    if (longest > COPY_STATE_LEVELS) this.host.tooManyLevels?.(src, longest);
    const share = src.share ?? null;
    const entry = share === null ? null : this.shareOf(share);
    const own = entry === null ? this.makeOutputs(src.groups, src.meshes, src.count, src.cover !== undefined, src.world, false) : null;
    const before = after === undefined ? null : takeWritten(this.sets.get(after));
    if (after !== undefined) this.forget(after);
    const set: CopySet = { src, copies: -1, state: -1, places: src.count * groups, copied: Number.NaN, before, outputs: own?.outputs ?? [], selections: entry?.selections ?? own!.selections, listed: false, asked: Asked.Gone, refused: false, share: entry, shareAt: -1, composed: Number.NaN, world: new Float64Array(16).fill(Number.NaN), moves: 0, composedAt: -1, chunkAt: -1, headAt: -1, headN: 0, floatAt: -1, floatN: 0, active: false, chunksWrittenHeadAt: -1, dataAt: Number.NaN, given: { changes: Number.NaN, moves: -1, tuning: -1, invZoom: Number.NaN, reach: Number.NaN } };
    if (entry !== null) this.join(entry, set);
    this.sets.set(src, set);
    this.held.drop();
    // Its rows are listed from the next frame on: a host drawing on demand draws one more.
    this.onChange?.();
    return true;
  }

  /** The lists and rows of a set's (or a share's) draws, `cap` places each. */
  private makeOutputs(srcGroups: CopyRowsSource['groups'], meshes: readonly CopyRowsMesh[], cap: number, cover: boolean, world: THREE.Matrix4, sharedWorld: boolean): { outputs: Output[]; selections: Selections } {
    const outputs: Output[] = [];
    const selections: Selections = [];
    const groups = Math.max(1, srcGroups.length);
    const outputOf = (key: string): Output => {
      let o = outputs.find((x) => x.key === key);
      if (o === undefined) outputs.push((o = { key, cover, cap, base: -1, index: -1, slot: -1, rows: [], front: 0, back: 0 }));
      return o;
    };
    for (let g = 0; g < groups; g += 1) selections.push({ group: g, levels: Array.from({ length: Math.min(COPY_STATE_LEVELS, srcGroups[g]?.distances.length ?? 1) }, () => null), ungrouped: null, near: null });
    const self = this;
    for (const m of meshes) {
      // A model without levels draws its meshes as the one level of a group of one.
      const group = srcGroups.length === 0 ? 0 : m.group;
      if (!m.near && group >= 0 && m.level >= COPY_STATE_LEVELS) continue;
      const sel = selections[Math.max(0, group)]!;
      const key = m.near ? `near:${Math.max(0, group)}` : group < 0 ? 'ungrouped' : `${group}:${m.level}`;
      const out = outputOf(key);
      if (m.near) (sel as { near: Output | null }).near = out;
      else if (group < 0) (sel as { ungrouped: Output | null }).ungrouped = out;
      else sel.levels[m.level] = out;
      const g = m.mesh.geometry;
      const index = g.index;
      const indexed = index !== null;
      const total = indexed ? index.count : (g.getAttribute('position')?.count ?? 0);
      const rawStart = Math.max(0, Math.min(total, g.drawRange.start));
      const rawCount = g.drawRange.count === Infinity ? total - rawStart : Math.max(0, g.drawRange.count);
      const rawIndexCount = Math.min(total - rawStart, rawCount);
      const poolLease = this.mergedPath === 'first-instance' ? acquireRowPoolLease(this.geometryPools, m.mesh) : null;
      const useLease = poolLease !== null && m.firstIndex === undefined && m.baseVertex === undefined;
      const firstIndex = useLease
        ? (poolLease.indexed ? poolLease.firstIndex : poolLease.vertexOffset)
        : (m.firstIndex ?? rawStart);
      const baseVertex = useLease
        ? (poolLease.indexed ? poolLease.baseVertex : 0)
        : (m.baseVertex ?? 0);
      const indexCount = useLease
        ? (poolLease.indexed ? poolLease.indexCount : poolLease.vertexCount)
        : rawIndexCount;
      const tris = total / 3;
      const tableIndex = this.drawTable.allocRow();
      const row: CopyRow = {
        copy: true,
        mesh: m.mesh,
        output: out,
        owner: false,
        sharers: 0,
        otherOnly: m.near,
        staticAll: m.staticAll,
        copies: -1,
        stateAt: -1,
        level: m.near || group < 0 ? -1 : m.level,
        row: -1,
        firstPass: false,
        fresh: true,
        list: 0,
        depth: null,
        triangles: Math.floor(tris),
        tableIndex,
        mergedPath: self.mergedPath,
        rangeStart: 0,
        local: m.local !== undefined ? m.local.clone() : new THREE.Matrix4(),
        bend: m.bend ?? 1,
        shrinkReach: m.shrinkReach ?? 0,
        colorR: 1,
        colorG: 1,
        colorB: 1,
        firstIndex,
        baseVertex,
        indexCount,
        indexed: useLease ? poolLease.indexed : indexed,
        poolLease,
        leaseHasWindStill: poolLease !== null && poolLease.chunk.layout.attributeNames.has(WIND_STILL_ATTRIBUTE),
        world,
        sharedWorld,
        get base() {
          return out.base;
        },
        get cap() {
          return out.cap;
        },
        get matrices() {
          return self.host.matrices;
        },
        get slots() {
          return self.host.slots;
        },
        get lists() {
          return self.host.lists;
        },
      };
      syncDrawRow(this.drawTable, row);
      out.rows.push(row);
    }
    for (const o of outputs) o.rows.forEach((r, i) => (r.owner = i === 0));
    return { outputs, selections };
  }

  /** Update a row's per-row parameters and mirror them immediately into the per-draw table. */
  setRowParams(
    row: CopyRow,
    params: {
      readonly local?: THREE.Matrix4;
      readonly bend?: number;
      readonly shrinkReach?: number;
      readonly firstIndex?: number;
      readonly baseVertex?: number;
      readonly indexCount?: number;
      readonly indexed?: boolean;
    },
  ): void {
    if (params.local !== undefined) row.local.copy(params.local);
    if (params.bend !== undefined) row.bend = params.bend;
    if (params.shrinkReach !== undefined) row.shrinkReach = params.shrinkReach;
    if (params.firstIndex !== undefined) row.firstIndex = params.firstIndex;
    if (params.baseVertex !== undefined) row.baseVertex = params.baseVertex;
    if (params.indexCount !== undefined) row.indexCount = params.indexCount;
    if (params.indexed !== undefined) row.indexed = params.indexed;
    row.tableDirty = true;
    this.held.drop();
    syncDrawRow(this.drawTable, row);
    this.drawTable.flush();
    // Drain pending pool upload records while preserving each attribute's updateRanges/needsUpdate
    // so three uploads only dirty sub-ranges via device.queue.writeBuffer (never re-uploading earlier chunks).
    this.geometryPools.flushUploads(() => undefined);
  }

  /**
   * Relocate a row to the pool chunk matching its geometry's current layout
   * (e.g. after a wind-mark attribute is added or removed). Releases the old
   * lease, acquires the new one, updates draw offsets, and syncs the table.
   */
  relocateRowPool(row: CopyRow): boolean {
    if (this.mergedPath !== 'first-instance') return false;
    const moved = relocateCopyRowLease(this.geometryPools, this.drawTable, row);
    if (!moved) return false;
    this.held.drop();
    this.drawTable.flush();
    this.geometryPools.flushUploads(() => undefined);
    return true;
  }

  /** The entry of `share` (made with its lists and rows at its first set). */
  private shareOf(share: CopyRowsShare): ShareEntry {
    let e = this.shares.get(share);
    if (e === undefined) {
      const made = this.makeOutputs(share.groups, share.meshes, 0, false, share.world, true);
      e = { share, outputs: made.outputs, selections: made.selections, slots: new ShareSlots(), members: new Set(), capacity: 0, copies: -1, state: -1, listedIn: -1 };
      this.shares.set(share, e);
    }
    return e;
  }

  /** `set` takes a range of the share's slots (the share grows to them when the frame's rows are next listed). */
  private join(e: ShareEntry, set: CopySet): void {
    set.shareAt = e.slots.take(set.src.count);
    e.members.add(set);
  }

  /**
   * A share whose sets' slots passed its capacity: its lists and places made anew, grown (before the frame's rows are
   * listed, so no draw of the frame reads places given back).
   */
  private growShares(): void {
    for (const e of this.shares.values()) {
      const need = e.slots.end;
      if (need <= e.capacity) continue;
      this.unplaceShare(e);
      e.capacity = grownCapacity(e.capacity, need, SHARE_LEAST);
      for (const o of e.outputs) o.cap = e.capacity;
      syncOutputDrawRows(this.drawTable, e.outputs);
    }
  }

  /** `set` leaves its share: its slots given back, its copies there cleared; the last one out takes the share's places with it. */
  private leave(set: CopySet): void {
    const e = set.share;
    if (e === null) return;
    this.clearComposed(set);
    e.slots.give(set.shareAt);
    e.members.delete(set);
    set.share = null;
    set.shareAt = -1;
    if (e.members.size > 0) return;
    this.unplaceShare(e);
    freeOutputDrawRows(this.drawTable, e.outputs, this.host.onFreeRow);
    this.shares.delete(e.share);
  }

  /**
   * Room for every set without places, asked for before the first of them is placed: a world's sets come many at a
   * time, and pools that doubled on the way to them would be made and uploaded over and over in the frames they come.
   */
  private reservePlaces(): void {
    let copies = 0;
    let places = 0;
    const lists = (outputs: readonly Output[]): void => {
      for (const o of outputs) if (o.base < 0) places += o.cap;
    };
    for (const set of this.sets.values()) {
      if (set.copies >= 0 || set.refused) continue;
      copies += set.src.count;
      places += set.places;
      if (set.share === null) lists(set.outputs);
    }
    for (const e of this.shares.values()) {
      if (e.copies >= 0) continue;
      copies += e.capacity;
      places += e.capacity * e.selections.length;
      lists(e.outputs);
    }
    if (copies > 0 || places > 0) this.host.reserve?.(copies, places);
  }

  /** The share's places and lists given back (made again when one of its sets is next placed). */
  private unplaceShare(e: ShareEntry): void {
    givePlaces(this.host, e, e.capacity, e.capacity * e.selections.length);
    for (const o of e.outputs) {
      for (const r of o.rows) {
        r.copies = -1;
        r.stateAt = -1;
      }
      this.unplaceOutput(o);
    }
    for (const m of e.members) m.composed = Number.NaN;
  }

  /** A set's copies in its share's places zeroed (drawn as nothing by a draw of every place, a cached static shadow map's). */
  private clearComposed(set: CopySet): void {
    const e = set.share;
    if (e === null || e.copies < 0 || Number.isNaN(set.composed)) return;
    const from = (e.copies + set.shareAt) * COPY_ROW_FLOATS;
    const to = from + set.src.count * COPY_ROW_FLOATS;
    (this.host.matrices.array as Float32Array).fill(0, from, to);
    this.host.dirtyMatrices(from, to);
    set.composed = Number.NaN;
  }

  /** A set's rows go (its places given back). */
  forget(src: CopyRowsSource): void {
    const set = this.sets.get(src);
    if (set === undefined) return;
    this.held.drop();
    this.sets.delete(src);
    this.unplace(set);
    dropBefore(this.host, set);
    freeOutputDrawRows(this.drawTable, set.outputs, this.host.onFreeRow);
    this.leave(set);
    this.releaseSelection(set);
  }

  /** The row that draws `mesh` of `share` (null: none, or no set of it is taken). */
  sharedRowOf(share: CopyRowsShare, mesh: THREE.Mesh): CopyRow | null {
    const e = this.shares.get(share);
    if (e === undefined) return null;
    for (const o of e.outputs) for (const r of o.rows) if (r.mesh === mesh) return r;
    return null;
  }

  /** Copies in view of `share`'s view lists, all its sets' (from the last read-back; diagnostics). */
  inViewOfShare(share: CopyRowsShare): number {
    let n = 0;
    for (const o of this.shares.get(share)?.outputs ?? []) if (!o.key.startsWith('near')) n += o.front;
    return n;
  }

  /** The row that draws `mesh` of `src` (null: none). */
  rowOf(src: CopyRowsSource, mesh: THREE.Mesh): CopyRow | null {
    const set = this.sets.get(src);
    if (set === undefined) return null;
    for (const o of set.outputs) for (const r of o.rows) if (r.mesh === mesh) return r;
    return null;
  }

  /** Copies in view of `src`'s view lists (from the last read-back; diagnostics; a set drawn through a share: 0, its share counts them). */
  inViewOf(src: CopyRowsSource): number {
    const set = this.sets.get(src);
    let n = 0;
    for (const o of set?.outputs ?? []) if (!o.key.startsWith('near')) n += o.front;
    return n;
  }

  get size(): number {
    return this.sets.size;
  }

  /**
   * The frame's rows (appended to `rows`, list by list, the list's first row first): every set shown in the
   * scene is placed (its copies written when they changed) and its lists listed. Returns whether a set's places
   * moved the pools (the table then copies them again).
   */
  list(rows: unknown[], firstPass: (o: THREE.Object3D) => boolean, extraStaticRows?: CopyRow[]): void {
    if (extraStaticRows !== undefined) extraStaticRows.length = 0;
    this.growShares();
    const { held } = this;
    if (held.look(this.sets.values(), rows.length, firstPass, this.mergedPath === 'first-instance' ? windLayoutChanged : NEVER)) held.repeat(rows, extraStaticRows);
    else this.listAnew(rows, firstPass, extraStaticRows);
    this.drawTable.flush();
    // Drain pending pool upload records while preserving each attribute's updateRanges/needsUpdate
    // so three uploads only dirty sub-ranges via device.queue.writeBuffer (never re-uploading earlier chunks).
    this.geometryPools.flushUploads(() => undefined);
  }

  private listAnew(rows: unknown[], firstPass: (o: THREE.Object3D) => boolean, extraStaticRows?: CopyRow[]): void {
    const { held } = this;
    held.begin(rows.length);
    this.reservePlaces();
    this.rowsSig = 0;
    this.frameSets.length = 0;
    this.frameOutputs.length = 0;
    for (const e of this.shares.values()) {
      for (const o of e.outputs) {
        o.index = -1;
        for (const r of o.rows) r.row = -1;
      }
    }
    for (const set of this.sets.values()) {
      set.listed = set.asked !== Asked.Gone;
      const outputs = set.outputs;
      for (let i = 0; i < outputs.length; i += 1) {
        const o = outputs[i]!;
        o.index = -1;
        const oRows = o.rows;
        for (let j = 0; j < oRows.length; j += 1) oRows[j]!.row = -1;
      }
      if (!set.listed) {
        this.unplace(set);
        continue;
      }
      if (set.asked !== Asked.Drawn) {
        set.listed = false;
        if (set.asked === Asked.Static && this.place(set)) {
          held.staticSets.push(set);
          const copies = set.share !== null ? set.share.copies : set.copies;
          for (const o of set.share?.outputs ?? set.outputs) {
            for (const r of o.rows) {
              if (this.mergedPath === 'first-instance' && windLayoutChanged(r)) relocateCopyRowLease(this.geometryPools, this.drawTable, r);
              r.copies = copies;
              r.firstPass = firstPass(r.mesh);
              syncDrawRow(this.drawTable, r);
              held.statics.push(r);
              if (extraStaticRows !== undefined && r.staticAll) extraStaticRows.push(r);
            }
          }
        } else {
          syncOutputDrawRows(this.drawTable, set.outputs);
        }
        continue;
      }
      if (!this.place(set)) {
        set.listed = false;
        continue;
      }
      this.frameSets.push(set);
      const e = set.share;
      if (e !== null && e.listedIn === held.listings) continue;
      if (e !== null) e.listedIn = held.listings;
      const copies = e !== null ? e.copies : set.copies;
      for (const o of e?.outputs ?? set.outputs) {
        if (o.slot < 0) o.slot = this.outPlaces.alloc(1);
        o.index = o.slot;
        this.frameOutputs.push(o);
        const oRows = o.rows;
        const sharers = oRows.length - 1;
        for (let i = 0; i < oRows.length; i += 1) {
          const r = oRows[i]!;
          if (this.mergedPath === 'first-instance' && windLayoutChanged(r)) relocateCopyRowLease(this.geometryPools, this.drawTable, r);
          r.copies = copies;
          r.owner = i === 0;
          r.sharers = i === 0 && !r.otherOnly ? sharers : 0;
          r.firstPass = firstPass(r.mesh);
          r.row = rows.length;
          this.rowsSig = (Math.imul(this.rowsSig, 33) + r.row + 1) >>> 0;
          syncDrawRow(this.drawTable, r);
          rows.push(r);
          held.rows.push(r);
        }
      }
    }
    for (const e of this.shares.values()) {
      if (e.listedIn !== held.listings) syncOutputDrawRows(this.drawTable, e.outputs);
    }
  }

  /**
   * A set's places in the pools (its copies, its lists), its copies written when they changed. False: they do not
   * fit within the pools' limit (what it took is given back; the host is told; it is not drawn this frame).
   */
  private place(set: CopySet): boolean {
    const h = this.host;
    let placedNew = set.refused;
    if (set.copies < 0) {
      // Where both sizes of a set do not fit, its last one goes first (all its copies are written again then).
      if (!takePlaces(h, set, set.src.count, set.places) && !(dropBefore(h, set) && takePlaces(h, set, set.src.count, set.places))) return this.refuse(set);
      set.copied = Number.NaN;
      placedNew = true;
    }
    const e = set.share;
    if (e !== null && e.copies < 0) {
      if (!takePlaces(this.host, e, e.capacity, e.capacity * e.selections.length)) {
        this.unplace(set);
        return this.refuse(set);
      }
      const at = e.copies;
      // Slots no set holds draw as nothing where every place is drawn (a cached static shadow map).
      (h.matrices.array as Float32Array).fill(0, at * COPY_ROW_FLOATS, (at + e.capacity) * COPY_ROW_FLOATS);
      h.dirtyMatrices(at * COPY_ROW_FLOATS, (at + e.capacity) * COPY_ROW_FLOATS);
      for (const m of e.members) m.composed = Number.NaN;
      placedNew = true;
    }
    for (const o of e?.outputs ?? set.outputs) {
      if (o.base >= 0) continue;
      const at = h.alloc(o.cap);
      if (at < 0) {
        this.unplace(set);
        return this.refuse(set);
      }
      o.base = at;
      for (const r of o.rows) r.fresh = true;
      placedNew = true;
    }
    set.refused = false;
    if (!placedNew) return true;
    const copies = e !== null ? e.copies : set.copies;
    const sels = set.selections;
    for (let i = 0; i < sels.length; i += 1) {
      const sel = sels[i]!;
      const stateAt = e !== null ? e.state + i * e.capacity : set.state + i * set.src.count;
      const levels = sel.levels;
      for (let k = 0; k < levels.length; k += 1) {
        const out = levels[k];
        if (out === null || out === undefined) continue;
        const rows = out.rows;
        for (let r = 0; r < rows.length; r += 1) {
          rows[r]!.copies = copies;
          rows[r]!.stateAt = stateAt;
        }
      }
      if (sel.ungrouped !== null) {
        const rows = sel.ungrouped.rows;
        for (let r = 0; r < rows.length; r += 1) {
          rows[r]!.copies = copies;
          rows[r]!.stateAt = stateAt;
        }
      }
      if (sel.near !== null) {
        const rows = sel.near.rows;
        for (let r = 0; r < rows.length; r += 1) {
          rows[r]!.copies = copies;
          rows[r]!.stateAt = stateAt;
        }
      }
    }
    return true;
  }

  private refuse(set: CopySet): false {
    const e = set.share;
    if (!set.refused) this.host.refused?.(set.src, set.places + (e !== null ? e.capacity * e.selections.length : 0) + (e?.outputs ?? set.outputs).reduce((n, o) => n + o.cap, 0));
    set.refused = true;
    // Asked for again each frame, until it fits.
    this.held.drop();
    return false;
  }

  /** The sets whose places did not fit within the pools' limit (not drawn), by name. */
  refusedSets(): string[] {
    const out: string[] = [];
    for (const set of this.sets.values()) if (set.refused) out.push(set.src.name ?? 'a copy set');
    return out;
  }

  /**
   * The pools of lists and state grew: made anew and zeroed, every list starts fresh; `kept`: what they held came with
   * them. The copies the pools hold are kept as they grow, so none is written again.
   */
  regrown(kept = false): void {
    this.held.drop();
    if (kept) return;
    for (const set of this.sets.values()) for (const o of set.outputs) for (const r of o.rows) r.fresh = true;
    for (const e of this.shares.values()) for (const o of e.outputs) for (const r of o.rows) r.fresh = true;
  }

  /** Write the listed sets' copies where they changed (after any growth of the pools this frame). */
  writeCopies(): void {
    const m = this.host.matrices.array as Float32Array;
    for (let i = 0; i < this.frameSets.length; i += 1) followWorld(this.frameSets[i]!);
    for (let i = 0; i < this.held.staticSets.length; i += 1) followWorld(this.held.staticSets[i]!);
    for (let i = 0; i < this.frameSets.length; i += 1) if (writeSetCopies(this.host, this.frameSets[i]!, m)) this.changed = true;
    for (let i = 0; i < this.held.staticSets.length; i += 1) if (writeSetCopies(this.host, this.held.staticSets[i]!, m)) this.changed = true;
    for (let i = 0; i < this.frameSets.length; i += 1) this.writeComposed(this.frameSets[i]!);
    for (let i = 0; i < this.held.staticSets.length; i += 1) this.writeComposed(this.held.staticSets[i]!);
  }

  /** Whether `src`'s copies are in the pools, written (into its share's places too, when it shares): a pass drawing every copy draws them. */
  placedOf(src: CopyRowsSource): boolean {
    const set = this.sets.get(src);
    return set !== undefined && set.copies >= 0 && !Number.isNaN(set.copied) && (set.share === null || !Number.isNaN(set.composed));
  }

  /** A shared set's copies composed with its world into its share's places, when they, its world or the places changed. */
  private writeComposed(set: CopySet): void {
    const e = set.share;
    if (e === null || e.copies < 0) return;
    if (set.composedAt === set.moves && set.composed === set.src.copiesVersion) return;
    const m = this.host.matrices.array as Float32Array;
    const to = e.copies + set.shareAt;
    // A world no longer rigid with one scale draws nothing here until its set is taken again without the share.
    if (!writeComposedCopies(m, set.copies, set.src.count, set.src.world, e.share.world, m, to, set.shareAt)) m.fill(0, to * COPY_ROW_FLOATS, (to + set.src.count) * COPY_ROW_FLOATS);
    this.host.dirtyMatrices(to * COPY_ROW_FLOATS, (to + set.src.count) * COPY_ROW_FLOATS);
    set.composed = set.src.copiesVersion;
    set.composedAt = set.moves;
    this.changed = true;
  }

  private unplace(set: CopySet): void {
    if (set.copies >= 0) this.held.drop();
    givePlaces(this.host, set, set.src.count, set.places);
    // Its copies in its share's places go with its own (it is not drawn until placed again).
    this.clearComposed(set);
    for (const o of set.outputs) {
      for (const r of o.rows) {
        r.copies = -1;
        r.stateAt = -1;
      }
      this.unplaceOutput(o);
    }
  }

  /** A list's places and its counts' slot given back. */
  private unplaceOutput(o: Output): void {
    if (o.base >= 0 || o.slot >= 0) this.held.drop();
    if (o.base >= 0) this.host.release(o.base, o.cap);
    if (o.slot >= 0) this.outPlaces.release(o.slot, 1);
    o.base = -1;
    o.slot = -1;
    o.index = -1;
    for (const r of o.rows) {
      r.row = -1;
      r.tableDirty = true;
      syncDrawRow(this.drawTable, r);
    }
  }

  /**
   * After the table is written: the selection data for this frame's sets (written when what is listed changed),
   * their parameters, and the three dispatches. `view` is the frame's view (its eye and frustum).
   */
  run(view: CullView, rowCount: number, buffers: { table: StorageBufferAttribute; args: StorageBufferAttribute }, tableGeneration: number, tableUploaded = false): void {
    this.ran = false;
    this.lastWrites.data = 0;
    this.lastWrites.floats = 0;
    if (this.frameSets.length === 0 || view.camera === null) {
      this.changed = true;
      return;
    }
    const now = performance.now();
    const chunks = this.writeData();
    this.writeFloats(view);
    const sig = this.sig;
    if (
      sig.view !== view.stamp ||
      sig.rows !== rowCount ||
      sig.rowsSig !== this.rowsSig ||
      sig.tableGen !== tableGeneration ||
      sig.gen !== this.generation ||
      tableUploaded
    ) {
      this.changed = true;
      sig.view = view.stamp;
      sig.rows = rowCount;
      sig.rowsSig = this.rowsSig;
      sig.tableGen = tableGeneration;
      sig.gen = this.generation;
    }
    if (this.changed) this.lastChange = now;
    this.changed = false;
    // Nothing a pick reads changed (a still view, the same copies, rows and parameters) and every fade is done: the
    // lists and arguments the last pass wrote still hold.
    if (this.runs > 0 && now - this.lastChange > COPY_LEVEL_FADE_S * 1000 + STILL_MARGIN_MS) {
      this.ran = true;
      this.skipped += 1;
      // The counts of the last pick, read once it holds still.
      if (this.unread && !this.reading) {
        this.unread = false;
        queueMicrotask(() => this.readBack());
      }
      return;
    }
    const dt = Number.isFinite(this.lastRun) ? Math.min(MAX_FADE_DT_S, (now - this.lastRun) / 1000) : 0;
    this.lastRun = now;
    // Until the picks hold still (fades run their course), a host drawing on demand keeps drawing.
    this.onChange?.();
    this.ensureCounters(this.outPlaces.size * 2);
    const h = this.host;
    const bound = { matrices: h.matrices, spheres: h.spheres, visible: h.visible, slots: h.slots, data: this.data, floats: this.floats, tally: this.tally, counts: this.counts, table: buffers.table, args: buffers.args };
    this.kernels ??= copySelectKernels(bound, this.uniforms, this.layout);
    this.kernels.bind(bound);
    const u = this.uniforms;
    u.eye.value.set(view.eye[0]!, view.eye[1]!, view.eye[2]!);
    const planes = view.planes;
    const uPlanes = u.planes.array as THREE.Vector4[];
    for (let i = 0; i < 6; i += 1) uPlanes[i]!.set(planes[i * 4]!, planes[i * 4 + 1]!, planes[i * 4 + 2]!, planes[i * 4 + 3]!);
    u.fadeStep.value = copyFadeStep(dt);
    // The clock the copies' presence words were written by (voxel-plants-draw.ts reads the same one).
    u.now.value = now / 1000;
    u.rowCount.value = rowCount;
    u.chunkCount.value = chunks;
    u.headersAt.value = this.layoutAt.headers;
    u.outsAt.value = this.layoutAt.outs;
    const outputs = this.outPlaces.usedEnd();
    u.outputCount.value = outputs;
    const k = this.kernels;
    k.select.dispatchSize = [Math.min(chunks, SELECT_DISPATCH_ROW), Math.ceil(chunks / SELECT_DISPATCH_ROW), 1];
    k.outputs.dispatchSize = [Math.max(1, Math.ceil((outputs * 2) / SELECT_WORKGROUP)), 1, 1];
    k.rows.dispatchSize = [Math.max(1, Math.ceil(rowCount / SELECT_WORKGROUP)), 1, 1];
    void this.renderer.compute([k.select, k.outputs, k.rows]);
    this.ran = true;
    this.runs += 1;
    this.frames += 1;
    this.unread = true;
    if (!this.reading && this.frames % READBACK_FRAMES === 0) {
      this.unread = false;
      queueMicrotask(() => this.readBack());
    }
  }

  /**
   * The selection data: each listed set's chunks (naming its headers), its headers, level outputs and blocks' levels,
   * each at its own places, and the listed lists' places at their slots; a set no longer listed has its chunks name
   * the empty header. Written where a value changed (a still frame writes nothing). Returns the chunks to dispatch.
   */
  private writeData(): number {
    const { frameSets, laidOut, dataSpans: spans } = this;
    // The same sets with the same places: only the levels a set picked for its blocks can differ.
    if (laidOut.listing === this.held.listings) {
      const d = this.data.array as Uint32Array;
      for (let i = 0; i < frameSets.length; i += 1) if (frameSets[i]!.src.changes !== frameSets[i]!.dataAt) writeSelection(frameSets[i]!, d, this.layoutAt.headers, spans);
    } else {
      laidOut.listing = this.held.listings;
      for (let i = 0; i < frameSets.length; i += 1) this.placeSelection(frameSets[i]!);
      this.layOutData();
      const d = this.data.array as Uint32Array;
      for (const set of this.sets.values()) {
        const on = set.listed && set.headAt >= 0;
        if (set.chunkAt < 0 || (!on && !set.active) || (on && set.active && set.chunksWrittenHeadAt === set.headAt)) continue;
        set.active = on;
        set.chunksWrittenHeadAt = on ? set.headAt : -1;
        let at = set.chunkAt * 2;
        const selsLen = set.selections.length;
        const count = set.src.count;
        for (let g = 0; g < selsLen; g += 1) {
          const hv = on ? set.headAt + g * SELECTION_U32 : 0;
          for (let c = 0; c < count; c += SELECT_WORKGROUP, at += 2) {
            if (d[at] !== hv) { d[at] = hv; spans.mark(at); }
            const cv = on ? c : 0;
            if (d[at + 1] !== cv) { d[at + 1] = cv; spans.mark(at + 1); }
          }
        }
      }
      for (let i = 0; i < frameSets.length; i += 1) writeSelection(frameSets[i]!, d, this.layoutAt.headers, spans);
      const outs = this.layoutAt.outs;
      const frameOutputs = this.frameOutputs;
      for (let i = 0; i < frameOutputs.length; i += 1) {
        const o = frameOutputs[i]!;
        const at = outs + o.index * 2;
        if (d[at] !== o.base) { d[at] = o.base; spans.mark(at); }
        if (d[at + 1] !== o.cap) { d[at + 1] = o.cap; spans.mark(at + 1); }
      }
    }
    this.lastWrites.data = spans.count;
    spans.count = 0;
    if (spans.flush(this.data)) this.changed = true;
    return this.chunkPlaces.usedEnd();
  }

  /** A set's selection places, taken at its first listing (and again if what it holds changed size). */
  private placeSelection(set: CopySet): void {
    let levels = 0;
    for (const sel of set.selections) levels += sel.levels.length;
    const sels = set.selections.length;
    const headN = sels * SELECTION_U32 + levels + (set.src.blockLevels()?.length ?? 0);
    const floatN = sels * SELECTION_F32 + levels;
    if (set.chunkAt < 0) set.chunkAt = this.chunkPlaces.alloc(sels * Math.ceil(set.src.count / SELECT_WORKGROUP));
    if (set.headN !== headN) {
      if (set.headAt >= 0) this.headPlaces.release(set.headAt, set.headN);
      set.headAt = this.headPlaces.alloc(headN);
      set.headN = headN;
    }
    if (set.floatN !== floatN) {
      if (set.floatAt >= 0) this.floatPlaces.release(set.floatAt, set.floatN);
      set.floatAt = this.floatPlaces.alloc(floatN);
      set.given.changes = Number.NaN;
      set.floatN = floatN;
    }
  }

  /** A set's selection places given back; its chunks name no set from the next upload on. */
  private releaseSelection(set: CopySet): void {
    if (set.chunkAt >= 0) {
      const n = set.selections.length * Math.ceil(set.src.count / SELECT_WORKGROUP);
      const d = this.data.array as Uint32Array;
      if (set.active && (set.chunkAt + n) * 2 <= d.length) {
        d.fill(0, set.chunkAt * 2, (set.chunkAt + n) * 2);
        this.dataSpans.mark(set.chunkAt * 2, n * 2);
        this.changed = true;
      }
      this.chunkPlaces.release(set.chunkAt, n);
    }
    if (set.headAt >= 0) this.headPlaces.release(set.headAt, set.headN);
    if (set.floatAt >= 0) this.floatPlaces.release(set.floatAt, set.floatN);
    set.chunkAt = set.headAt = set.floatAt = -1;
    set.headN = set.floatN = 0;
    set.given.changes = Number.NaN;
    set.active = false;
    set.chunksWrittenHeadAt = -1;
  }

  /**
   * The data laid out for its places (chunks, lists' slots, headers): made anew when one of them grew (its sets'
   * values are then written again as they are listed; a chunk of no set is zero, naming the empty header).
   */
  private layOutData(): void {
    const l = this.laidOut;
    const chunks = this.chunkPlaces.size;
    const outs = this.outPlaces.size;
    const heads = this.headPlaces.size;
    if (chunks === l.chunks && outs === l.outs && heads === l.heads) return;
    l.chunks = chunks;
    l.outs = outs;
    l.heads = heads;
    this.layoutAt.outs = chunks * 2;
    this.layoutAt.headers = chunks * 2 + outs * 2;
    releaseStorage(this.renderer, [this.data]);
    this.data = makeBuffer('uint', this.layoutAt.headers + heads, 'data');
    this.generation += 1;
    this.dataSpans.clear();
    for (const set of this.sets.values()) {
      set.active = false;
      set.chunksWrittenHeadAt = -1;
    }
    this.changed = true;
  }

  /** Each selection's parameters at its set's places (written where they changed: the world, the zoom, the wind's reach). */
  private writeFloats(view: CullView): void {
    if (this.floatPlaces.size > this.floats.count) {
      const was = this.floats.array as Float32Array;
      releaseStorage(this.renderer, [this.floats]);
      this.floats = makeBuffer('float', this.floatPlaces.size, 'floats');
      // Kept where they were: only what changes from here on is written again.
      (this.floats.array as Float32Array).set(was);
      this.floatSpans.clear();
      this.generation += 1;
    }
    const f = this.floats.array as Float32Array;
    const spans = this.floatSpans;
    const frameSets = this.frameSets;
    const invZoom = 1 / view.zoom;
    let at = 0;
    let x = 0;
    for (let si = 0; si < frameSets.length; si += 1) {
      const set = frameSets[si]!;
      const src = set.src;
      const r = src.vertexReach() ?? UNBOUNDED_REACH_M;
      const { given } = set;
      if (given.changes === src.changes && given.moves === set.moves && given.tuning === src.tuning.revision && given.invZoom === invZoom && r <= given.reach && r >= given.reach * 0.5) continue;
      given.changes = src.changes ?? Number.NaN;
      given.moves = set.moves;
      given.tuning = src.tuning.revision;
      given.invZoom = invZoom;
      // The vertices' reach (the wind's sway) is taken when it grows, or falls to under half, for every group alike: a
      // sphere kept larger never leaves out a copy, and a sway that breathes does not make a still view pick again.
      if (!(r <= given.reach && r >= given.reach * 0.5)) given.reach = r;
      const w = src.world.elements;
      const ws = maxScaleOf(w);
      const toDistance = invZoom / src.tuning.bias;
      const d = src.density;
      const c = src.cover ?? null;
      const cFull = c?.full ?? d?.from ?? 0;
      const cReach = c?.reach ?? d?.to ?? 0;
      const cMin = c?.min ?? d?.min ?? 1;
      const mc = src.modelCentre;
      const end = src.end ?? null;
      const endPerScale = end?.perScale ?? 0;
      const endMin = end?.min ?? 0;
      const endMax = end?.max ?? 0;
      const endShare = end?.share ?? 0;
      const endFadeS = end?.fadeS ?? COPY_LEVEL_FADE_S;
      const sels = set.selections;
      const srcGroups = src.groups;
      at = set.floatAt;
      for (let g = 0; g < sels.length; g += 1) {
        const selLevels = sels[g]!.levels;
        for (let i = 0; i < 16; i += 1) {
          x = Math.fround(w[i]!);
          if (f[at] !== x) { f[at] = x; spans.mark(at); }
          at += 1;
        }
        x = Math.fround(ws);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(toDistance);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(src.tuning.hysteresis);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(src.modelReach);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(given.reach);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(src.nearReach ?? -1);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        // A cover set's thinning takes the falloff's place (its full share's reach, its end, its least share; metres).
        x = Math.fround(cFull);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(cReach);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(cMin);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(mc[0]!);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(mc[1]!);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(mc[2]!);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(endPerScale);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(endMin);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(endMax);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(endShare);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        x = Math.fround(endFadeS);
        if (f[at] !== x) { f[at] = x; spans.mark(at); }
        at += 1;
        const dist = srcGroups[g]?.distances ?? ZERO_DISTANCES;
        for (let k = 0; k < selLevels.length; k += 1) {
          x = Math.fround(dist[k] ?? 0);
          if (f[at] !== x) { f[at] = x; spans.mark(at); }
          at += 1;
        }
      }
    }
    this.lastWrites.floats = spans.count;
    spans.count = 0;
    if (spans.flush(this.floats)) this.changed = true;
  }

  private ensureCounters(n: number): void {
    if (n <= this.tally.count) return;
    releaseStorage(this.renderer, [this.tally, this.counts]);
    const size = grownCapacity(this.tally.count, n, 16);
    this.tally = makeBuffer('uint', size, 'tally');
    this.counts = makeBuffer('uint', size, 'counts');
    this.dropReadback();
    this.generation += 1;
  }

  /** The counts the draws read (the front count of an output, for a shadow camera's place → order). */
  get countsBuffer(): StorageBufferAttribute {
    return this.counts;
  }

  /** Per-draw table, range-to-row lookup and static indirect argument buffers. */
  drawBuffers(): { readonly draws: StorageBufferAttribute; readonly rangeToRow: StorageBufferAttribute; readonly staticArgs: StorageBufferAttribute } {
    let cached = drawBuffersByTable.get(this);
    if (cached === undefined) {
      cached = { draws: this.drawTable.draws, rangeToRow: this.drawTable.rangeToRow, staticArgs: this.drawTable.staticArgs };
      drawBuffersByTable.set(this, cached);
    } else {
      cached.draws = this.drawTable.draws;
      cached.rangeToRow = this.drawTable.rangeToRow;
      cached.staticArgs = this.drawTable.staticArgs;
    }
    return cached;
  }

  diagnostics(): CopyRowsDiagnostics {
    const n = { sets: 0, copies: 0, rows: 0, lists: 0 };
    const c = { sets: 0, copies: 0, rows: 0, lists: 0 };
    let shared = 0;
    for (const set of this.sets.values()) {
      const k = set.src.cover !== undefined ? c : n;
      k.sets += 1;
      k.copies += set.src.count;
      if (set.share !== null) shared += 1;
    }
    for (const o of this.frameOutputs) {
      const k = o.cover ? c : n;
      k.rows += o.rows.length;
      k.lists += 1;
    }
    const bytes = (this.data.count + this.floats.count + this.tally.count + this.counts.count) * 4 + this.drawTable.bytes() + (this.readback?.maxByteLength ?? 0);
    const r = this.read;
    const gp = this.geometryPools.stats();
    return { ...n, shared, models: this.shares.size, inView: r.inView, listed: r.listed, triangles: r.triangles, levels: r.levels, cover: { ...c, inView: r.coverInView, triangles: r.coverTriangles }, bytes, runs: this.runs, skipped: this.skipped, selectionWrites: { ...this.lastWrites }, poolBytes: gp.poolBytes, poolFree: gp.poolFree, poolChunks: gp.poolChunks, mergedPath: this.mergedPath };
  }

  /** The lists' counts, read back now and then (one read at a time). */
  private readBack(): void {
    const outputs = this.frameOutputs.map((o) => [o, o.index] as const);
    if (outputs.length === 0) return;
    let slots = 0;
    for (const [, i] of outputs) slots = Math.max(slots, i + 1);
    const bytes = slots * 2 * 4;
    this.readback ??= new ReadbackBuffer(this.counts.count * 4);
    const target = this.readback;
    this.reading = true;
    void readbackOwner('occlusion', () => this.renderer.getArrayBufferAsync(this.counts as never, target as never, 0, bytes))
      .then(() => {
        if (target.buffer === null) return;
        const a = new Uint32Array(target.buffer, 0, slots * 2);
        for (const [o, i] of outputs) {
          o.front = a[i * 2]!;
          o.back = a[i * 2 + 1]!;
        }
        this.read = tallyCopyCounts(outputs.map(([o]) => o));
      })
      .catch(() => undefined)
      .finally(() => {
        this.reading = false;
        try {
          target.release();
          if (target !== this.readback) target.dispose();
        } catch {
          // The renderer was disposed while the read was in flight: nothing is left to free.
        }
      });
  }

  private dropReadback(): void {
    const r = this.readback;
    this.readback = null;
    if (r !== null && !this.reading) releaseReadback(r);
  }

  /** Every set let go (each draws as without the table from now on). */
  clear(): void {
    this.held.drop();
    for (const set of [...this.sets.values()]) {
      this.sets.delete(set.src);
      this.unplace(set);
      dropBefore(this.host, set);
      freeOutputDrawRows(this.drawTable, set.outputs, this.host.onFreeRow);
      this.leave(set);
      this.releaseSelection(set);
      set.src.released();
    }
  }

  dispose(): void {
    this.clear();
    this.drawTable.dispose();
    this.geometryPools.dispose();
    disposeCopyKernels(this.kernels);
    this.kernels = null;
    releaseStorage(this.renderer, [this.data, this.floats, this.tally, this.counts]);
    this.dropReadback();
  }
}

function disposeCopyKernels(k: SelectKernels | null): void {
  if (k === null) return;
  for (const n of [k.select, k.outputs, k.rows]) (n as { dispose?: () => void }).dispose?.();
}

/** The copies and the state of a set or a share given back. */
function givePlaces(host: CopyRowsHost, of: { copies: number; state: number }, copies: number, places: number): void {
  if (of.copies >= 0) host.releaseCopies(of.copies, copies);
  if (of.state >= 0) host.release(of.state, places);
  of.copies = -1;
  of.state = -1;
}

/** The places of a set's written copies taken from it, for the set that takes its place to read them from (null: it has none). */
function takeWritten(set: CopySet | undefined): CopySet['before'] {
  if (set === undefined) return null;
  // Never written itself: what it was handed.
  let written = set.before;
  set.before = null;
  if (set.copies >= 0 && !Number.isNaN(set.copied)) {
    written = { copies: set.copies, count: set.src.count };
    set.copies = -1;
  }
  return written;
}

/** The places a set held of the one before it given back; false: it holds none. */
function dropBefore(host: CopyRowsHost, set: CopySet): boolean {
  if (set.before === null) return false;
  host.releaseCopies(set.before.copies, set.before.count);
  set.before = null;
  return true;
}

/** Both taken; false: they do not fit. */
function takePlaces(host: CopyRowsHost, of: { copies: number; state: number }, copies: number, places: number): boolean {
  of.copies = host.allocCopies(copies);
  of.state = of.copies < 0 ? -1 : host.alloc(places);
  if (of.state < 0) {
    givePlaces(host, of, copies, places);
    return false;
  }
  host.zeroVisible(of.state, of.state + places);
  return true;
}

/** `set.world` brought up to its source's world. */
function followWorld(set: CopySet): void {
  const e = set.src.world.elements;
  const w = set.world;
  let same = true;
  for (let k = 0; k < 16 && same; k += 1) same = w[k] === e[k];
  if (same) return;
  w.set(e);
  set.moves += 1;
}

/** A listed set's headers, its level outputs and its blocks' levels in `d`, its headers `headers` in, written where they changed. */
function writeSelection(set: CopySet, d: Uint32Array, headers: number, spans: WrittenSpans): void {
  set.dataAt = set.src.changes ?? Number.NaN;
  const sels = set.selections;
  let h = headers + set.headAt;
  let li = h + sels.length * SELECTION_U32;
  let levels = 0;
  for (let g = 0; g < sels.length; g += 1) levels += sels[g]!.levels.length;
  const bi = li + levels;
  let fi = set.floatAt;
  const thins = set.src.density !== null;
  const hasCover = set.src.cover !== undefined && set.src.cover !== null;
  const byBlock = set.src.blockLevels();
  const e = set.share;
  const srcGroups = set.src.groups;
  for (let g = 0; g < sels.length; g += 1) {
    const sel = sels[g]!;
    const selLevels = sel.levels;
    const flags = (srcGroups[g]?.culls === true ? SELECT_CULLS : 0) | (hasCover ? SELECT_COVER : thins ? SELECT_THINS : 0);
    let v = set.copies;
    if (d[h] !== v) { d[h] = v; spans.mark(h); }
    v = set.src.used ?? set.src.count;
    if (d[h + 1] !== v) { d[h + 1] = v; spans.mark(h + 1); }
    v = set.state + g * set.src.count;
    if (d[h + 2] !== v) { d[h + 2] = v; spans.mark(h + 2); }
    v = selLevels.length;
    if (d[h + 3] !== v) { d[h + 3] = v; spans.mark(h + 3); }
    if (d[h + 4] !== flags) { d[h + 4] = flags; spans.mark(h + 4); }
    if (d[h + 5] !== fi) { d[h + 5] = fi; spans.mark(h + 5); }
    if (d[h + 6] !== li) { d[h + 6] = li; spans.mark(h + 6); }
    v = sel.ungrouped?.index ?? NO_OUTPUT;
    if (d[h + 7] !== v) { d[h + 7] = v; spans.mark(h + 7); }
    v = sel.near?.index ?? NO_OUTPUT;
    if (d[h + 8] !== v) { d[h + 8] = v; spans.mark(h + 8); }
    v = byBlock === null ? NO_OUTPUT : bi + g;
    if (d[h + 9] !== v) { d[h + 9] = v; spans.mark(h + 9); }
    // Its copies in its share's lists: their spheres and state written again in the share's places, their slots past its range's start.
    v = e === null ? NO_OUTPUT : e.copies + set.shareAt;
    if (d[h + 10] !== v) { d[h + 10] = v; spans.mark(h + 10); }
    v = e === null ? NO_OUTPUT : e.state + g * e.capacity + set.shareAt;
    if (d[h + 11] !== v) { d[h + 11] = v; spans.mark(h + 11); }
    v = e === null ? 0 : set.shareAt;
    if (d[h + 12] !== v) { d[h + 12] = v; spans.mark(h + 12); }
    for (let k = 0; k < selLevels.length; k += 1) {
      v = selLevels[k]?.index ?? NO_OUTPUT;
      if (d[li + k] !== v) { d[li + k] = v; spans.mark(li + k); }
    }
    h += SELECTION_U32;
    li += selLevels.length;
    fi += SELECTION_F32 + selLevels.length;
  }
  // Each block's level, block-major: a selection reads `[its start + block × groups]` (its start: the set's + its group).
  if (byBlock !== null) {
    for (let k = 0; k < byBlock.length; k += 1) {
      const bv = Math.max(0, byBlock[k]!);
      if (d[bi + k] !== bv) { d[bi + k] = bv; spans.mark(bi + k); }
    }
  }
}

function writeSetCopies(host: CopyRowsHost, set: CopySet, m: Float32Array): boolean {
  if (set.copied === set.src.copiesVersion) return false;
  const ranges = set.src.writeCopies(m, set.copies, Number.isNaN(set.copied) ? undefined : set.copied, set.before?.copies);
  dropBefore(host, set);
  if (ranges === null) host.dirtyMatrices(set.copies * COPY_ROW_FLOATS, (set.copies + set.src.count) * COPY_ROW_FLOATS);
  else for (let i = 0; i + 1 < ranges.length; i += 2) host.dirtyMatrices((set.copies + ranges[i]!) * COPY_ROW_FLOATS, (set.copies + ranges[i + 1]!) * COPY_ROW_FLOATS);
  set.copied = set.src.copiesVersion;
  return ranges === null || ranges.length > 0;
}

function makeBuffer(type: 'uint' | 'float', n: number, name: string): StorageBufferAttribute {
  const a = new StorageBufferAttribute(type === 'uint' ? new Uint32Array(n) : new Float32Array(n), 1);
  a.name = `tl-copy-rows-${name}`;
  return a;
}

/** Update a row's linear RGB tint in the per-draw table (skipped when freed or unchanged). */
export function setCopyRowColor(drawTable: CopyDrawTable, row: CopyRow, r: number, g: number, b: number): void {
  if (row.tableIndex < 0) return;
  if (row.colorR === r && row.colorG === g && row.colorB === b) return;
  row.colorR = r;
  row.colorG = g;
  row.colorB = b;
  drawTable.writeRowColor(row.tableIndex, r, g, b);
}

const scratchRowColor: [number, number, number] = [1, 1, 1];

function syncDrawRow(drawTable: CopyDrawTable, r: CopyRow): void {
  if (r.tableIndex < 0) return;
  const placed = r.copies >= 0 && r.output.base >= 0;
  const base = r.output.base;
  const outputIndex = r.output.index;
  const cap = r.output.cap;
  const copies = r.copies;
  const stateAt = r.stateAt;
  if (
    r.tableDirty !== true &&
    r.syncedPlaced === placed &&
    r.syncedBase === base &&
    r.syncedOutputIndex === outputIndex &&
    r.syncedCap === cap &&
    r.syncedCopies === copies &&
    r.syncedStateAt === stateAt
  ) {
    return;
  }
  scratchRowColor[0] = r.colorR ?? 1;
  scratchRowColor[1] = r.colorG ?? 1;
  scratchRowColor[2] = r.colorB ?? 1;
  r.rangeStart = drawTable.writeRow(r.tableIndex, {
    listBase: base,
    cap,
    copiesFirst: copies,
    state: stateAt,
    output: outputIndex,
    level: r.level + 1,
    local: r.local.elements,
    bend: r.bend,
    shrinkReach: r.shrinkReach,
    color: scratchRowColor,
    firstIndex: r.firstIndex,
    baseVertex: r.baseVertex,
    indexCount: r.indexCount,
    indexed: r.indexed,
    placed,
    staticAll: r.staticAll,
  });
  r.tableDirty = false;
  r.syncedPlaced = placed;
  r.syncedBase = base;
  r.syncedOutputIndex = outputIndex;
  r.syncedCap = cap;
  r.syncedCopies = copies;
  r.syncedStateAt = stateAt;
}

function syncOutputDrawRows(drawTable: CopyDrawTable, outputs: readonly Output[]): void {
  for (const o of outputs) for (const r of o.rows) syncDrawRow(drawTable, r);
}

function freeOutputDrawRows(drawTable: CopyDrawTable, outputs: readonly Output[], onFreeRow?: (row: CopyRow) => void): void {
  for (const o of outputs) {
    for (const r of o.rows) {
      r.poolLease?.release();
      r.poolLease = null;
      if (r.tableIndex >= 0) {
        drawTable.freeRow(r.tableIndex);
        r.tableIndex = -1;
      }
      onFreeRow?.(r);
    }
  }
}

const NEVER = (): boolean => false;
const ZERO_DISTANCES: readonly number[] = [0];

function windLayoutChanged(row: CopyRow): boolean {
  if (row.poolLease === null) return false;
  return (row.mesh.geometry.attributes[WIND_STILL_ATTRIBUTE] !== undefined) !== row.leaseHasWindStill;
}

function relocateCopyRowLease(pools: CopyGeometryPools, drawTable: CopyDrawTable, row: CopyRow): boolean {
  const g = row.mesh.geometry;
  const prevLease = row.poolLease;
  if (prevLease !== null && prevLease.chunk.layout.key === geometryLayoutKey(g)) return false;
  const nextLease = acquireRowPoolLease(pools, row.mesh);
  prevLease?.release();
  row.poolLease = nextLease;
  row.leaseHasWindStill = nextLease !== null && nextLease.chunk.layout.attributeNames.has(WIND_STILL_ATTRIBUTE);
  if (nextLease !== null) {
    row.firstIndex = nextLease.indexed ? nextLease.firstIndex : nextLease.vertexOffset;
    row.baseVertex = nextLease.indexed ? nextLease.baseVertex : 0;
    row.indexCount = nextLease.indexed ? nextLease.indexCount : nextLease.vertexCount;
    row.indexed = nextLease.indexed;
  } else {
    const index = g.index;
    const indexed = index !== null;
    const total = indexed ? index.count : (g.getAttribute('position')?.count ?? 0);
    const rawStart = Math.max(0, Math.min(total, g.drawRange.start));
    const rawCount = g.drawRange.count === Infinity ? total - rawStart : Math.max(0, g.drawRange.count);
    row.firstIndex = rawStart;
    row.baseVertex = 0;
    row.indexCount = Math.min(total - rawStart, rawCount);
    row.indexed = indexed;
  }
  row.tableDirty = true;
  syncDrawRow(drawTable, row);
  return true;
}

function acquireRowPoolLease(pools: CopyGeometryPools, mesh: THREE.Mesh): CopyGeometryPoolLease | null {
  if (Array.isArray(mesh.material)) return null;
  const mat = mesh.material as THREE.Material & {
    transmission?: number;
    transmissionNode?: { isNode?: boolean } | null;
    backdropNode?: { isNode?: boolean } | null;
  };
  if (mat.transparent || (mat.transmission ?? 0) > 0 || mat.transmissionNode?.isNode === true || mat.backdropNode?.isNode === true) return null;
  if (mesh.userData[PAINT_STREAM_KEY] !== undefined || mesh.userData[PAINT_COPIES_KEY] !== undefined) return null;
  const decalLayers = mesh.userData[DECAL_LAYERS_KEY] as number | undefined;
  if (decalLayers !== undefined && decalLayers !== DECAL_LAYERS_ALL) return null;
  const g = mesh.geometry;
  const pos = g.getAttribute('position');
  if (pos === undefined || pos.count <= 0) return null;
  const index = g.index;
  if (index !== null && (index.count <= 0 || (!(index.array instanceof Uint16Array) && !(index.array instanceof Uint32Array)))) {
    return null;
  }
  return pools.acquireMesh(mesh);
}
