/**
 * Instanced copies culled on the GPU (occlusion culling's depth pyramid
 * path, WebGPU): the copies of instance-set chunks (scatter, ground cover,
 * kit copies), automatic batches and terrain pages' nodes
 * (terrain-node-culling.ts) the view draws are tested one by one against the
 * depth pyramid, and each pass draws only the copies its list names, through
 * an indirect draw (`geometry.setIndirect`) whose instance count the compute
 * wrote. The rule is `occlusion-instances-rule.ts`. Copies are tested as
 * their spheres, or as their world boxes where the draw carries them (terrain
 * nodes). Draws culled whole (occlusion-whole.ts) are rows of the same table,
 * each one copy tested as its box.
 *
 * - The CPU still decides what is in a draw: levels of detail, density
 *   thinning and the frustum (`view-cull.ts` puts the copies in view first,
 *   nearest first). The compute only leaves copies out of the first `n`.
 * - Except for stored copies' sets (`copy-rows.ts`): their rows are listed on
 *   every occlusion path (the table outlives the pyramid's path), and a
 *   compute pass picks their copies' levels, thinning and frustum each frame
 *   and fills their lists and counts on the GPU; the pyramid's tests then
 *   compact those lists like any other.
 * - Every culled draw has a range in shared pools: its copies' matrices (as
 *   drawn, paint slot and all) and world spheres by slot, written only when a
 *   copy changes, and its drawn order (the slot at each place), the only part
 *   a moving view writes each frame (4 bytes a copy in view); the visibility
 *   kept per slot and the two passes' lists (places) live on the GPU only.
 * - One dispatch before the first pass writes every draw's first list (every
 *   copy but those the frame before tested hidden, for draws the first pass
 *   draws); one after the pyramid tests the copies and writes the late lists.
 *   A workgroup per draw, so a list keeps the drawn order (nearest first).
 *   The second pass draws a late list only for rows tested as boxes (and
 *   every row under `lateCopies=same`); the others' late copies are drawn by
 *   the next frame's first pass, and their count is read back (`copies.late`).
 * - The pictures of a split screen are drawn from the same table one after
 *   another, both dispatches run anew for each ({@link InstanceOcclusion.begin}):
 *   its rows hold the copies in any picture's view, the first lists what lies in
 *   the picture's own, and the kept answers are each view's.
 * - The dispatches (occlusion-dispatches.ts) have their programs built beside
 *   the frames ({@link InstanceOcclusion.begin}); a frame that finds one
 *   missing is drawn whole in the same two passes, by neither list: the first
 *   leaves out what only the second lets in again.
 * - Only the view's draws in the two passes go indirect. Shadow maps, probe
 *   bakes, the cached static shadow and every other camera draw every copy
 *   from the draw's own columns, as before.
 * - A draw is marked before its first render object is made (the culler
 *   adopts it from its first `onBeforeRender`), so its build reads copies by
 *   list from the start; marking a draw already drawn builds its program
 *   again (once, when the path turns on). Turning the path off unmarks every
 *   draw: culling off draws with the programs it had before.
 *
 * Kept out of `occlusion.ts` and `occlusion-passes.ts`, which run it.
 */
import * as THREE from 'three';
import { IndirectStorageBufferAttribute, ReadbackBuffer, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import { CULLABLE_COPIES_KEY, CULLED_COPIES_KEY, culledCopiesSupported, INSTANCE_CULLER_KEY, type CullableCopies, type CulledCopies, type CulledDepth, type InstanceCullerHost, type InstanceViewDraw } from './attribute-instancing';
import { readbackOwner } from './frame-parts';
import { releaseReadback, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { drawTrianglesOf, OCCLUDEE_KIND_KEY } from './occludees';
import { copiesInViewWorthCulling, copiesWorthCulling, COPY_BOX_FLOAT, COPY_BYTES, COPY_FLOATS, type CopyMergedPath, drawsFirstInstance, LARGE_SCENE_COPIES, LARGE_SCENE_ROWS, largeScenePools, LIST_WORDS, PLACE_BYTES, poolCopiesLimit, type PoolDeviceLimits, poolPlacesLimit, PoolRefusals, selectCopyMergedPath } from './occlusion-instances-rule';
import { PoolPlaces } from './pool-places';
import { grownInPlace } from './growing-array';
import { growStorageByCopy } from './storage-growth';
import { LateCopiesFrame, type LateCopiesCount } from './occlusion-late';
import { ARGS_OTHER, ARGS_PASS, ARGS_POOLED, ARGS_STRIDE, COPY_ROWS_LAYOUT, CullDispatches, type CullPools, FLAG_BOX, FLAG_FAR_DEPTH, FLAG_FIRST_PASS, FLAG_FRESH, FLAG_NON_INDEXED, FLAG_OTHER_ONLY, FLAG_SELECTED, FLAG_SHARER, FLAG_WHOLE, type RowTests, ROW_COPIES, ROW_FIRST_INSTANCE, ROW_OUTPUT, ROW_POOLED_BASE_VERTEX, ROW_POOLED_FIRST, ROW_SHARERS, TABLE_STRIDE } from './occlusion-dispatches';
import { stirred } from './object-news';
import type { DepthPyramid } from './occlusion-pyramid';
import { vertexReachOf } from './vertex-reach';
import { MOST_VIEWS, VIEW_CULL_KEY, type CullView } from './view-cull';
import { CopyRowsTable, pooledBaseVertexOf, pooledFirstOf, setCopyRowColor, type CopyRow, type CopyRowsDiagnostics, type CopyRowsSource } from './copy-rows';
import { CopyMergedDraws, type CopyMergedCollectOptions } from './copy-merged-draws';
import type { CopyRowPools } from './copy-rows-draw';
import { COPY_LEVELS_LIMIT_PROBLEM, COPY_STATE_LEVELS } from './copy-rows-rule';
import { occlusionMayTestFor } from './view-hidden';

/** Copies, and places of lists and state, the pools hold at first (each grows as draws come). */
const POOL_COPIES = 4096;
/** Frames between read-backs of the drawn counts (diagnostics only). */
const READBACK_FRAMES = 60;

/**
 * A draw tested whole, as one copy of itself (`occlusion-whole.ts` lists them): its one place in the pools, its
 * world box written there ({@link InstanceOcclusion.wholeBox}), the pass that encodes it, and what its second pass's indirect draw draws. The late dispatch
 * writes which views see it into its row's first-pass instance count (no first pass draws it indirect), which the
 * read-back hands to `answer`.
 */
export interface WholeRow {
  readonly whole: true;
  readonly copy?: undefined;
  /** Its place in the pools' lists (its box is kept with the copies: {@link InstanceOcclusion.wholeBox}). */
  readonly base: number;
  /** The views (bits) whose pictures encode it in the second pass, as the test says; the others in the first (drawn whole there). */
  readonly second: number;
  /** The index (or vertex) count and first the view's draw draws. */
  readonly count: number;
  readonly first: number;
  /** This frame's row (-1: none), set by {@link InstanceOcclusion.addWhole}. */
  row: number;
  /** The read-back's answers for the frame it was listed in: the views (bits) that saw it, of those that `asked`. */
  answer(seen: number, asked: number): void;
}

/** One instanced draw in the pools. */
interface Draw extends CulledCopies {
  readonly whole?: undefined;
  readonly copy?: undefined;
  readonly handle: CullableCopies;
  readonly cap: number;
  /** Triangles one copy draws. */
  readonly triangles: number;
  base: number;
  copies: number;
  list: number;
  /** The drawn buffer's version (its order) copied into the pools, and its slots' version (NaN: none yet). */
  copied: number;
  copiedSlots: number;
  fresh: boolean;
  /** Its copies are tested as their boxes. */
  readonly box: boolean;
  /** How far its vertices may move past each copy's sphere (vertex-reach.ts), as its spheres were written with. */
  reach: number;
  /** Its row in this frame's table (-1: not culled this frame), whether the first pass draws it, and the copies tested. */
  row: number;
  firstPass: boolean;
  n: number;
  seen: number;
  /** This frame's pyramid while the draw reads it (a draw whose cost is its fragments, in the second pass). */
  depth: CulledDepth | null;
}

/** What the culling of instanced copies reports (the counts read back from the GPU, a few frames late). */
export interface InstanceOcclusionDiagnostics {
  /** Draws culled in the last frame, and copies their pools hold. */
  readonly draws: number;
  readonly poolCopies: number;
  /** Places of lists and state the pools hold (a list has one for every copy of its set). */
  readonly poolPlaces: number;
  /** The most copies the pools may hold on this device (its storage binding limit; null: no bound known). */
  readonly poolLimit: number | null;
  /** What asked for places past that limit and was refused (named; each also a `copy_pool_limit` Problem). */
  readonly poolRefused: readonly string[];
  /** GPU memory of the pools, the table and the indirect arguments. */
  readonly bytes: number;
  /** From the last read-back: copies tested, drawn in the first pass and in the second. */
  readonly tested: number;
  readonly drawn1: number;
  readonly drawn2: number;
  /** Copies left out of the first pass (by last frame's answer) in the draws it draws. */
  readonly pass1Left: number;
  /** Why the culling of copies stopped (null: it runs). */
  readonly error: string | null;
  /** From the last read-back: draws tested whole, those the second pass tested, and of those the hidden ones. */
  readonly whole: { readonly tested: number; readonly second: number; readonly culled: number };
  /** From the last read-back: terrain nodes tested and culled (counted among the copies too). */
  readonly terrain: { readonly tested: number; readonly culled: number };
  /**
   * Stored copies' sets as rows (copy-rows.ts); `drawn`: copies the view's rows drew after the pyramid (last
   * read-back; the lists' count off the pyramid's path); `otherDraws`: their indirect draws by other cameras (shadow
   * maps) in the last frame (three's draw counts leave indirect draws out).
   */
  readonly copies: Omit<CopyRowsDiagnostics, 'cover'> & {
    readonly drawn: number;
    readonly otherDraws: number;
    readonly mergedDraws: number;
    readonly offsetsIssued: number;
    readonly cover: CopyRowsDiagnostics['cover'] & { readonly drawn: number };
    readonly late: LateCopiesCount;
  };
}


/** The rows of a frame: instanced draws first, then copy sets' draws, then the draws tested whole. */
type Row = Draw | CopyRow | WholeRow;

/** What the table asks of the two-pass frame it is read by. */
export interface PassesNow {
  /** The pass drawing now (1, 2; 0: neither). */
  readonly drawing: 0 | 1 | 2;
  /** Whether the first pass draws `object`. */
  firstPass(object: THREE.Object3D): boolean;
  /** Moves whenever `firstPass` may answer otherwise for a copy set's row (absent: it may every frame). */
  readonly stamp?: number;
}

/** How a pass's camera draws a copy set's row: the view's, another camera's (a shadow map's), a cached static shadow map's. */
export type CopyCamera = 'view' | 'other' | 'static';

/** What a copy set's draw reads for the pass about to draw it (copy-rows-draw.ts binds it per object). */
export interface CopyRowBinding {
  /** 0: the list (the copies in view); 1: every copy, in place order (a static shadow map); 2: every copy listed. */
  mode: number;
  /** Where its pass list starts in the pools' lists (0: none: its order is read as drawn). */
  list: number;
  row: CopyRow | null;
}

/** Each range of a pool written since its last upload ([start, end) in array elements), joined when they touch. */
class DirtyRanges {
  private readonly ranges: [number, number][] = [];
  add(start: number, end: number): void {
    if (end > start) this.ranges.push([start, end]);
  }
  flush(attr: THREE.BufferAttribute): void {
    if (this.ranges.length === 0) return;
    this.ranges.sort((a, b) => a[0] - b[0]);
    let [s, e] = this.ranges[0]!;
    for (let i = 1; i < this.ranges.length; i += 1) {
      const r = this.ranges[i]!;
      if (r[0] <= e) e = Math.max(e, r[1]);
      else {
        attr.addUpdateRange(s, e - s);
        [s, e] = r;
      }
    }
    attr.addUpdateRange(s, e - s);
    attr.needsUpdate = true;
    this.ranges.length = 0;
  }
}

const syncOptsByTable = new WeakMap<
  InstanceOcclusion,
  {
    firstPass(row: CopyRow): boolean;
    bothPasses(row: CopyRow): boolean;
    bothLateSame: boolean;
    extraStaticRows: CopyRow[];
  }
>();

const firstPassByTable = new WeakMap<InstanceOcclusion, (o: THREE.Object3D) => boolean>();
const runBuffersScratch = {
  table: null as unknown as StorageBufferAttribute,
  args: null as unknown as StorageBufferAttribute,
};

export class InstanceOcclusion implements InstanceCullerHost {
  private readonly draws = new Map<CullableCopies, Draw>();
  /** Draws that cannot be culled one copy at a time (too few triangles, blended), by the material they were judged with. */
  private readonly passed = new WeakMap<CullableCopies, THREE.Mesh['material']>();
  /** Places of lists and state (`slots`, `visible`, `lists`), and copies (`matrices`, `spheres`). */
  readonly room = new PoolPlaces(POOL_COPIES, () => this.grow());
  /** Where a draw tested whole keeps its box, by its place. */
  private readonly wholeCopies = new Map<number, number>();
  private pools: CullPools;
  private generation = 0;
  /** The pools hold what a large scene goes on to need ({@link roomForLargeScene}). */
  private roomy = false;
  private table: StorageBufferAttribute;
  private args: IndirectStorageBufferAttribute;
  private rows = 0;
  private readonly frameRows: Row[] = [];
  private readonly dirty = { matrices: new DirtyRanges(), spheres: new DirtyRanges(), slots: new DirtyRanges(), visible: new DirtyRanges() };
  /** Stored copies' sets (their rows join every frame they are shown, on every occlusion path). */
  private readonly copyRows: CopyRowsTable;
  /** Merged render objects grouping eligible copy rows on the `first-instance` path. */
  readonly mergedDraws: CopyMergedDraws;
  /** How copy rows locate their per-draw table entry (chosen once from device features and page flag). */
  readonly mergedPath: CopyMergedPath;
  /** Every instanced draw may be adopted (the pyramid's path); else only copy sets are. */
  private allDraws = true;
  /** Copy rows' draws by cameras other than the view (shadow maps) in this frame, and in the last one. */
  private readonly otherDraws = { now: 0, last: 0 };
  private readonly dispatches: CullDispatches;
  /** The dispatches of the picture drawn now ran (a pass draws indirect only after its list was written). */
  private ranEarly = false;
  private ranLate = false;
  /** Its late dispatch where it never ran before (null: none): run after the pyramid's pass ({@link runFresh}). */
  private freshLate: N | null = null;
  /** It is drawn whole: a program of its tests, or of its pyramid, is still being built ({@link begin}). */
  private whole = false;
  /** The cameras the frame is drawn from, and the views (bits) whose late dispatch ran in it. */
  private cameras: THREE.Camera[] = [];
  private tested = 0;
  /** The frame's stamp and how late copies are drawn (`lateCopies.mode`: the page's `?lateCopies=`). */
  readonly lateCopies: LateCopiesFrame;
  private frames = 0;
  /** A read-back is asked for, or on its way. */
  private reading = false;
  read = { tested: 0, drawn1: 0, drawn2: 0, pass1Left: 0, whole: { tested: 0, second: 0, culled: 0 }, terrain: { tested: 0, culled: 0 }, copies: { drawn: 0, coverDrawn: 0 } };
  /** Where the read-back lands (made again when the arguments grow). */
  private readback: ReadbackBuffer | null = null;
  private disposed = false;
  /** Why the culling of copies stopped (null: it runs). */
  private failed: string | null = null;
  /** What was refused places past the pools' limit (each named once). */
  private readonly refusals: PoolRefusals;
  /** The picture's pyramid's finest level as culled draws drawn after it read it (null: none built yet), and those of the sizes met. */
  private frameDepth: CulledDepth | null = null;
  private depths: CulledDepth[] = [];

  constructor(
    private readonly renderer: WebGPURenderer,
    /** The pass drawing now (1, 2; 0: neither) and whether the first pass draws `object`. */
    private readonly passes: PassesNow,
    /** Something it draws changed and wants a frame drawn (a host drawing on demand draws again). */
    changed?: () => void,
    /** A problem for the game's author (a pool refused past the binding limit), and the limit itself (absent: the device's). */
    onProblem?: (code: string, message: string) => void,
    poolLimit?: number,
    rowMerge = true,
    /** The graphics memory a game may take on this machine (bytes; null: not known): what a large scene's pools are sized by. */
    private readonly gameBytes: () => number | null = () => null,
  ) {
    const device = (renderer as { backend?: { device?: { features?: { has?(name: string): boolean }; limits?: PoolDeviceLimits } | null } }).backend?.device;
    this.mergedPath = selectCopyMergedPath(drawsFirstInstance(renderer), rowMerge);
    this.refusals = new PoolRefusals(this.room.copies, this.room.places, onProblem);
    // The view's draws of first-pass rows tested as spheres (a set's near-shadow rows are no view draws).
    this.lateCopies = new LateCopiesFrame((out) => {
      for (const d of this.frameRows) {
        if (d.whole === true || !d.firstPass) continue;
        if (d.copy === true) {
          if (!d.otherOnly) out.push(d.mesh);
        } else if (!d.box) out.push(d.handle.mesh);
      }
    });
    // A model's level chain longer than a copy's state holds is drawn by its first levels; its author is told once.
    const toldLevels = new Set<string>();
    const tooManyLevels = (name: string, levels: number): void => {
      if (toldLevels.has(name)) return;
      toldLevels.add(name);
      onProblem?.(COPY_LEVELS_LIMIT_PROBLEM, `copy set "${name}" has ${levels} levels of detail; copies draw at most ${COPY_STATE_LEVELS}, so its first ${COPY_STATE_LEVELS} are drawn and the last of them stands in for the rest (fewer \`_LOD<n>\` levels in its model)`);
    };
    this.room.copies.limit = poolLimit ?? poolCopiesLimit(device?.limits);
    this.room.places.limit = poolLimit ?? poolPlacesLimit(device?.limits);
    // A three without the observer hook the culled draws' refresh wraps: nothing is culled on the GPU (every draw
    // drawn as without culling), reported in the diagnostics' error.
    if (!culledCopiesSupported()) this.failed = 'three has no NodeMaterial.setupObserver to refresh culled draws by';
    this.pools = makeOcclusionPools(this.room.copies.size, this.room.places.size, null);
    this.rows = 64;
    this.table = makeTableAttr(this.rows);
    this.args = makeArgsAttr(this.rows);
    const self = this;
    this.dispatches = new CullDispatches(
      renderer,
      {
        get table() {
          return self.table;
        },
        get args() {
          return self.args;
        },
        get pools() {
          return self.pools;
        },
      },
      this.lateCopies,
    );
    this.copyRows = new CopyRowsTable(
      renderer,
      {
        alloc: (n) => this.room.takePlaces(n),
        refused: (src, places) => this.refusals.tell(src.cover !== undefined ? `ground cover "${src.name ?? '?'}"` : `copy set "${src.name ?? '?'}"`, places),
        tooManyLevels: (src, levels) => tooManyLevels(src.name ?? '?', levels),
        release: (base, n) => this.room.places.release(base, n),
        allocCopies: (n) => this.room.takeCopies(n),
        releaseCopies: (base, n) => this.room.copies.release(base, n),
        reserve: (copies, places) => this.room.reserve(copies, places),
        get matrices() {
          return self.pools.matrices;
        },
        get spheres() {
          return self.pools.spheres;
        },
        get visible() {
          return self.pools.visible;
        },
        get slots() {
          return self.pools.slots;
        },
        get lists() {
          return self.pools.lists;
        },
        dirtyMatrices: (a, b) => this.dirty.matrices.add(a, b),
        zeroVisible: (a, b) => {
          (this.pools.visible.array as Uint32Array).fill(0, a, b);
          this.dirty.visible.add(a, b);
        },
        onFreeRow: (row) => this.mergedDraws.forgetRow(row),
      },
      COPY_ROWS_LAYOUT,
      changed,
      this.mergedPath,
    );
    const mergedPools: { -readonly [K in keyof CopyRowPools]: CopyRowPools[K] } = {
      matrices: this.pools.matrices,
      slots: this.pools.slots,
      lists: this.pools.lists,
      visible: this.pools.visible,
      counts: this.copyRows.countsBuffer,
      draws: this.copyRows.drawTable.draws,
      rangeToRow: this.copyRows.drawTable.rangeToRow,
    };
    const collectOptsObj: {
      argsStride: number;
      argsPass: number;
      argsOther: number;
      argsPooled: number;
      ran: boolean;
      ranEarly: boolean;
      ranLate: boolean;
      bothPasses: (row: CopyRow) => boolean;
    } = {
      argsStride: ARGS_STRIDE,
      argsPass: ARGS_PASS,
      argsOther: ARGS_OTHER,
      argsPooled: ARGS_POOLED,
      ran: false,
      ranEarly: false,
      ranLate: false,
      bothPasses: (row) => self.bothPasses(row.mesh),
    };
    const collectOpts = (): CopyMergedCollectOptions => {
      collectOptsObj.ran = self.copyRows.ran;
      collectOptsObj.ranEarly = self.ranEarly;
      collectOptsObj.ranLate = self.ranLate;
      return collectOptsObj;
    };
    const passContextObj = {
      argsBuffer: self.args,
      staticArgsBuffer: self.copyRows.drawTable.staticArgs,
      ranEarly: false,
      ranLate: false,
    };
    this.mergedDraws = new CopyMergedDraws(
      () => {
        const db = self.copyRows.drawBuffers();
        mergedPools.matrices = self.pools.matrices;
        mergedPools.slots = self.pools.slots;
        mergedPools.lists = self.pools.lists;
        mergedPools.visible = self.pools.visible;
        mergedPools.counts = self.copyRows.countsBuffer;
        mergedPools.draws = db.draws;
        mergedPools.rangeToRow = db.rangeToRow;
        return mergedPools;
      },
      this.mergedPath,
      () => {
        passContextObj.argsBuffer = self.args;
        passContextObj.staticArgsBuffer = self.copyRows.drawTable.staticArgs;
        passContextObj.ranEarly = self.ranEarly;
        passContextObj.ranLate = self.ranLate;
        return passContextObj;
      },
      collectOpts,
      (row, r, g, b) => setCopyRowColor(self.copyRows.drawTable, row, r, g, b),
    );
  }

  /** Whether every instanced draw is adopted (the pyramid's path) or only copy sets' rows are (off it: their draws were let go). */
  setAllDraws(on: boolean): void {
    if (on === this.allDraws) return;
    this.allDraws = on;
    if (!on) this.clearDraws();
  }

  /**
   * A copy set's draws become rows (WebGPU): its copies are picked in compute every frame it is shown. False:
   * not here (the culling of copies is off, or the set has nothing to draw); the set draws as without a table.
   * `after`: the set whose place it takes (its other size), let go with this.
   */
  adoptCopies(src: CopyRowsSource, after?: CopyRowsSource): boolean {
    if (this.disposed || this.failed !== null || !this.copyRows.adopt(src, after)) return false;
    this.guard(() => void this.copyRows.prepare({ table: this.table, args: this.args }));
    return true;
  }

  /** A copy set is gone (its places given back). */
  forgetCopies(src: CopyRowsSource): void {
    this.copyRows.forget(src);
  }

  /** The copy sets' rows (a set's row for a mesh, its copies in view as last read back). */
  get copySets(): Pick<CopyRowsTable, 'coming' | 'rowOf' | 'inViewOf' | 'sharedRowOf' | 'inViewOfShare' | 'placedOf' | 'relocateRowPool'> {
    return this.copyRows;
  }

  /**
   * How the pass about to draw a copy set's row by its own mesh draws it (`camera`: the view's, another's, a static
   * shadow map's): its indirect arguments (or none; its own geometry's, never its pool's), and what its vertex stage
   * reads ({@link CopyRowBinding}).
   */
  drawCopies(r: CopyRow, geometry: THREE.InstancedBufferGeometry, camera: CopyCamera, out: CopyRowBinding): void {
    out.row = r;
    out.list = 0;
    r.list = 0;
    const listed = this.copyRows.ran && r.row >= 0;
    if (camera === 'static') {
      const placed = r.staticAll && r.copies >= 0 && r.cap > 0;
      geometry.indirect = placed ? (this.copyRows.drawTable.staticArgs as never) : null;
      geometry.indirectOffset = placed ? this.copyRows.drawTable.staticArgsOffset(r.tableIndex) : 0;
      // Not placed yet (its copies are not in the pools): nothing, rather than another set's places.
      geometry.instanceCount = placed ? r.cap : 0;
      out.mode = 1;
      return;
    }
    geometry.instanceCount = Math.max(1, r.cap);
    if (!listed) {
      // Not listed this frame (shown since the frame's table was written): nothing until the next frame lists it.
      geometry.indirect = null;
      geometry.instanceCount = 0;
      out.mode = 2;
      return;
    }
    geometry.indirect = this.args as never;
    const pass = this.passes.drawing;
    if (camera === 'view' && !r.otherOnly) {
      out.mode = 0;
      const compacted = pass === 1 ? this.ranEarly : pass === 2 && this.ranLate;
      if (compacted) {
        geometry.indirectOffset = (r.row * ARGS_STRIDE + (pass - 1) * ARGS_PASS) * 4;
        r.list = 1 + r.base * 2;
        out.list = r.list;
      } else geometry.indirectOffset = r.row * ARGS_STRIDE * 4;
      return;
    }
    out.mode = 2;
    geometry.indirectOffset = (r.row * ARGS_STRIDE + ARGS_OTHER) * 4;
    this.otherDraws.now += 1;
  }

  /**
   * What a copy set's draw reads besides its pools: the pools' GPU-only u32 per place (where a set keeps its
   * per-copy state), each list's counts (in view, then all), the per-draw table, and the range-to-row lookup.
   */
  copyBuffers(): { readonly state: StorageBufferAttribute; readonly counts: StorageBufferAttribute; readonly draws: StorageBufferAttribute; readonly rangeToRow: StorageBufferAttribute } {
    const db = this.copyRows.drawBuffers();
    return { state: this.pools.visible, counts: this.copyRows.countsBuffer, draws: db.draws, rangeToRow: db.rangeToRow };
  }

  /** Watch `scene`'s draws: each is adopted before it is first drawn (its build then reads copies by list). */
  attach(scene: THREE.Scene): void {
    scene.userData[INSTANCE_CULLER_KEY] = this;
  }

  detach(scene: THREE.Scene): void {
    if (scene.userData[INSTANCE_CULLER_KEY] === this) delete scene.userData[INSTANCE_CULLER_KEY];
  }

  /**
   * Whether the second pass draws `object` too (a culled draw the first pass draws: the copies it did not, this
   * frame). Rows tested as boxes always; the others only under `same`; none in a frame drawn whole.
   */
  bothPasses(object: THREE.Object3D): boolean {
    const d = object.userData[CULLED_COPIES_KEY] as Draw | CopyRow | undefined;
    return d !== undefined && d.row >= 0 && d.firstPass && !this.whole && (this.lateCopies.mode === 'same' || (d.copy !== true && d.box));
  }

  /** Whether `object` draws a copy set's row (it may be drawn together with other rows, frame by frame). */
  isCopyRow(object: THREE.Object3D): boolean {
    return (object.userData[CULLED_COPIES_KEY] as Draw | CopyRow | undefined)?.copy === true;
  }

  /** Whether this frame's second pass may draw through the indirect arguments (its dispatch ran). */
  get secondListed(): boolean {
    return this.ranLate;
  }

  /** The indirect arguments and the byte offset of row `row`'s second-pass draw. */
  secondArgs(row: number): { readonly args: IndirectStorageBufferAttribute; readonly offset: number } {
    return { args: this.args, offset: (row * ARGS_STRIDE + ARGS_PASS) * 4 };
  }

  /** One place in the pools for a draw tested whole (the pools may grow; -1: not within their limit). */
  placeWhole(): number {
    const at = { base: -1, copies: -1 };
    if (!this.room.take(at, 1)) return -1;
    const { base } = at;
    this.wholeCopies.set(base, at.copies);
    (this.pools.slots.array as Uint32Array)[base] = 0;
    this.dirty.slots.add(base, base + 1);
    return base;
  }

  releaseWhole(base: number): void {
    this.room.give({ base, copies: this.wholeCopies.get(base) ?? -1 }, 1);
    this.wholeCopies.delete(base);
  }

  /** A draw tested whole: its world box (min xyz, max xyz) at its place, which it is tested as (written only when it changed). */
  wholeBox(base: number, box: ArrayLike<number>): void {
    const m = this.pools.matrices.array as Float32Array;
    const at = (this.wholeCopies.get(base) ?? 0) * COPY_FLOATS + COPY_BOX_FLOAT;
    let same = true;
    for (let a = 0; a < 3; a += 1) same &&= m[at + a] === Math.fround(box[a]!) && m[at + 4 + a] === Math.fround(box[3 + a]!);
    if (same) return;
    for (let a = 0; a < 3; a += 1) {
      m[at + a] = box[a]!;
      m[at + 4 + a] = box[3 + a]!;
    }
    this.dirty.matrices.add(at, at + 8);
  }

  /** List a draw tested whole in this frame's table (between {@link update}'s instanced rows and its upload). */
  addWhole(w: WholeRow): void {
    w.row = this.frameRows.length;
    this.frameRows.push(w);
  }

  adopt(handle: CullableCopies): void {
    if (this.disposed || this.failed !== null || !this.allDraws || this.draws.has(handle)) return;
    const mesh = handle.mesh;
    if (this.passed.get(handle) === mesh.material) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const items = handle.capacity;
    const triangles = drawTrianglesOf(mesh.geometry);
    // Vertices moved with no known bound (a graph's vertex offset, a billboard): never culled (terrain pages bound their own).
    const bounded = mesh.userData[OCCLUDEE_KIND_KEY] === 'terrain' || vertexReachOf(mesh) !== null;
    const transparent = materials.some((m) => m.transparent);
    const worth = bounded && (handle.fragmentBound === true ? !transparent : copiesWorthCulling(triangles, items, transparent));
    if (!worth) {
      this.passed.set(handle, mesh.material);
      return;
    }
    const self = this;
    const draw: Draw = {
      handle,
      cap: items,
      triangles,
      box: handle.boxes === true,
      reach: 0,
      base: -1,
      copies: -1,
      list: 0,
      copied: Number.NaN,
      copiedSlots: Number.NaN,
      fresh: true,
      row: -1,
      firstPass: false,
      n: 0,
      seen: this.lateCopies.stamp,
      depth: null,
      get matrices() {
        return self.pools.matrices;
      },
      get slots() {
        return self.pools.slots;
      },
      get lists() {
        return self.pools.lists;
      },
    };
    this.draws.set(handle, draw);
    mesh.userData[CULLED_COPIES_KEY] = draw;
    handle.indirect = {
      draw: (geometry, view) => this.drawPass(draw, geometry, view),
      release: () => this.forget(draw),
    };
    handle.markCulled(true);
  }

  /**
   * Those of `meshes` whose copies are worth testing, which are adopted: the others need not be handed to {@link update}
   * until they wear something else.
   */
  worthTesting(meshes: Iterable<THREE.Object3D>): THREE.Object3D[] {
    const worth: THREE.Object3D[] = [];
    for (const o of meshes) if (this.drawOf(o) !== null) worth.push(o);
    return worth;
  }

  /** The culled draw that draws `o` (null: its copies are not tested one by one). */
  private drawOf(o: THREE.Object3D): Draw | null {
    // Draws through instance-matrix columns carry their handle as their view culling (batches' and chunks' draws),
    // terrain pages theirs on its own.
    const handle = (o.userData[VIEW_CULL_KEY] ?? o.userData[CULLABLE_COPIES_KEY]) as Partial<CullableCopies> | undefined;
    if (handle === undefined || handle.mesh !== o || typeof handle.viewDraw !== 'function') return null;
    if (!this.draws.has(handle as CullableCopies)) this.adopt(handle as CullableCopies);
    return this.draws.get(handle as CullableCopies) ?? null;
  }

  /**
   * Once a frame, after the view's culling (for the view's `camera`, or all those of `view`): the
   * draws in the scene (`meshes`: the scene's drawables) are adopted, given ranges, copied where their
   * drawn buffers changed, and listed in the table the dispatches read.
   */
  update(meshes: Iterable<THREE.Object3D>, camera: THREE.Camera | null, wholes?: (host: InstanceOcclusion) => void, view: CullView | null = null): void {
    if (this.failed !== null) return;
    this.roomForLargeScene();
    this.copyRows.drawTable.retireOldBuffers();
    this.otherDraws.last = this.otherDraws.now;
    this.otherDraws.now = 0;
    if (camera !== null && view !== null) view.camerasInto(this.cameras);
    else this.cameras = camera === null ? [] : [camera];
    this.lateCopies.next(this.cameras);
    this.beginPicture();
    this.tested = 0;
    this.frameRows.length = 0;
    this.mergedDraws.beginFrame();
    asked += 1;
    for (const o of meshes) {
      const d = this.drawOf(o);
      if (d !== null) this.list(d);
    }
    // Draws below the scene's drawables (a voxel world's kit pieces, inside its chunk view) are no occludees of the
    // scene's own: they were adopted at their first draw and are listed while they are in the scene and shown.
    for (const d of this.draws.values()) if (d.handle.nested === true && d.seen !== this.lateCopies.stamp && shownInScene(d.handle.mesh)) this.list(d);
    // Draws gone from the scene give their ranges back (their marks stay: they may come back).
    for (const d of this.draws.values()) {
      if (d.seen === this.lateCopies.stamp || d.base < 0) continue;
      this.room.give(d, d.cap);
      d.row = -1;
    }
    // Copy sets' rows (every frame they are shown, on every path), before the draws tested whole.
    scratchExtraStatic.length = 0;
    let firstPassFn = firstPassByTable.get(this);
    if (firstPassFn === undefined) {
      firstPassFn = (o) => this.passes.firstPass(o);
      firstPassByTable.set(this, firstPassFn);
    }
    this.copyRows.list(this.frameRows, firstPassFn, scratchExtraStatic, this.passes.stamp);
    this.copyRows.writeCopies();
    if (camera !== null) wholes?.(this);
    // A table uploaded again holds 0 where the copies' rows keep their counts: their pick runs again to write them.
    const uploaded = this.writeTable();
    this.dirty.matrices.flush(this.pools.matrices);
    this.dirty.spheres.flush(this.pools.spheres);
    this.dirty.slots.flush(this.pools.slots);
    this.dirty.visible.flush(this.pools.visible);
    // The copies' selection: their levels, thinning and frustum, and their rows' lists and arguments.
    if (view !== null) {
      runBuffersScratch.table = this.table;
      runBuffersScratch.args = this.args;
      this.guard(() => this.copyRows.run(view, this.frameRows.length, runBuffersScratch, this.generation, uploaded));
    }
    if (this.mergedPath === 'first-instance') {
      scratchCopyRows.length = 0;
      let opts = syncOptsByTable.get(this);
      if (opts === undefined) {
        opts = {
          firstPass: (row) => row.firstPass,
          bothPasses: (row) => row.row >= 0 && row.firstPass && this.lateCopies.mode === 'same',
          bothLateSame: this.lateCopies.mode === 'same',
          extraStaticRows: scratchExtraStatic,
        };
        syncOptsByTable.set(this, opts);
      }
      opts.bothLateSame = this.lateCopies.mode === 'same';
      opts.extraStaticRows = scratchExtraStatic;
      // The same rows as in the last frame: what else they are drawn together by is all that may differ.
      if (!this.copyRows.held.still || !this.mergedDraws.syncStill(opts)) {
        for (let i = 0; i < this.frameRows.length; i += 1) {
          const r = this.frameRows[i]!;
          if (r.copy === true) scratchCopyRows.push(r);
        }
        this.mergedDraws.sync(scratchCopyRows, opts);
      }
      this.copyRows.drawTable.flush();
      scratchCopyRows.length = 0;
    } else if (this.mergedDraws.size > 0) {
      this.mergedDraws.clear();
      this.copyRows.drawTable.flush();
    }
    scratchExtraStatic.length = 0;
  }

  /** One draw in this frame's table, if the view's copies of it are worth testing (else drawn whole this frame). */
  private list(d: Draw): void {
    const whole = d.row < 0;
    d.seen = this.lateCopies.stamp;
    d.row = -1;
    const m = d.handle.mesh;
    if (!occlusionMayTestFor(m, this.cameras)) return;
    const vd = d.handle.viewDraw(asked);
    // Too few triangles in view to win back the draw's second encode and upkeep: drawn whole this frame (which draws
    // more than those in view where the columns do not lead with them).
    // A draw whose cost is its fragments is listed even with none in view (it draws none then, not all).
    if (vd === null || (d.handle.fragmentBound !== true && !copiesInViewWorthCulling(vd.whole ?? vd.count, d.triangles))) return;
    // How far wind moves its copies now (asked each frame: the wind changes); no known bound: drawn whole.
    const reach = d.box ? 0 : vertexReachOf(m);
    if (reach === null) return;
    if (reach !== d.reach) {
      d.reach = reach;
      d.copied = Number.NaN;
      d.copiedSlots = Number.NaN;
    }
    // No range within the pools' limit: drawn whole this frame. A draw whose columns do not lead with the copies in view
    // is let go of for good: it puts them first again, as without culling.
    if (d.base < 0 && !this.place(d)) {
      if (vd.whole !== undefined) this.letGo(d);
      return;
    }
    this.copy(d, vd);
    d.n = vd.count;
    d.firstPass = this.passes.firstPass(m);
    d.row = this.frameRows.push(d) - 1;
    // (A recording of it as it is drawn whole ends here.)
    if (whole) stirred(m);
  }

  /** `d` is not culled any more, nor taken again while it wears what it wears. */
  private letGo(d: Draw): void {
    this.forget(d);
    d.handle.indirect = null;
    d.handle.markCulled(false);
    this.passed.set(d.handle, d.handle.mesh.material);
  }

  /** Nothing of the picture drawn next has run. */
  private beginPicture(): void {
    this.ranEarly = this.ranLate = this.whole = false;
    this.freshLate = null;
  }

  /**
   * The picture `camera` sees is drawn from here on; whether the copies are tested against its `pyramid` (`built`: it can
   * be built in this frame): asked before its first pass. The dispatches the frame's rows take are asked for; while one
   * is being built the picture is drawn whole.
   */
  begin(pyramid: DepthPyramid, camera: THREE.Camera, built: boolean): boolean {
    this.beginPicture();
    this.lateCopies.enter(camera);
    let tests = built;
    this.guard(() => {
      if (!this.disposed && this.frameRows.length > 0 && !this.dispatches.ready(pyramid, camera, this.rowTests())) tests = false;
    });
    this.whole = !tests;
    return tests;
  }

  /** What the frame's rows are tested by: boxes only where a row has them (the sphere-only dispatch is lighter), the far draws' depth mapping only where one is drawn in it. */
  private rowTests(): RowTests {
    const boxes = this.frameRows.some((d) => d.whole === true || (d.copy !== true && d.box));
    return { first: this.anyFirst(), boxes, farDepth: boxes && this.frameRows.some((d) => d.whole !== true && d.copy !== true && d.box && d.handle.farDepth === true), several: this.cameras.length > 1 };
  }

  /**
   * Before the first pass of `camera`'s picture (absent: the frame's one): every draw's first list (the copies visible last
   * frame). A dispatch that fails (its build threw) turns the culling of
   * copies off for good, reported once: the frame is drawn whole instead of
   * not at all (the scene pass restores the renderer's targets only when its
   * render returns).
   */
  runEarly(camera: THREE.Camera | null = null): void {
    this.guard(() => this.early_(camera));
  }

  /**
   * After the pyramid: the copies tested against it, the second lists, and
   * the visibility kept for the next frame. Called while the pyramid is built
   * (its layout is this frame's): returns the dispatch to run in the
   * pyramid's own compute pass, or null (none, or a dispatch run for the first
   * time, which {@link runFresh} runs on its own once the pyramid's pass is
   * submitted, so that one that throws stays out of the pyramid's pass and
   * the dispatch still reads this frame's pyramid).
   */
  lateNode(pyramid: DepthPyramid, camera: THREE.Camera): N | null {
    let node: N | null = null;
    this.guard(() => {
      node = this.late_(pyramid, camera);
    });
    return node;
  }

  /** A dispatch new this frame (see {@link lateNode}), after the pyramid's pass. */
  runFresh(): void {
    const late = this.freshLate;
    if (late === null) return;
    this.freshLate = null;
    this.guard(() => void this.renderer.compute(late));
  }

  private guard(run: () => void): void {
    if (this.failed !== null) return;
    try {
      run();
    } catch (e) {
      this.failed = String(e);
      this.ranEarly = false;
      this.ranLate = false;
      this.freshLate = null;
      this.clear();
      console.warn(`[thirdlight] occlusion culling of instanced copies is off: ${this.failed}`);
    }
  }

  /** Whether a row has a first list: only draws the first pass draws do (cut-out scatter and cover are drawn in the second only). */
  private anyFirst(): boolean {
    return this.frameRows.some((d) => d.whole !== true && d.firstPass && !(d.copy === true && d.otherOnly));
  }

  private early_(camera: THREE.Camera | null): void {
    if (this.disposed || !this.anyFirst()) return;
    this.dispatches.runEarly(camera);
    this.ranEarly = true;
  }

  private late_(pyramid: DepthPyramid, camera: THREE.Camera): N | null {
    const late = this.disposed || this.frameRows.length === 0 ? null : this.dispatches.lateNode(pyramid, camera);
    if (late === null) return null;
    const level = pyramid.layout()!.levels[0]!;
    const storage = pyramid.storage()!;
    const { reversed } = pyramid;
    // One object while it holds (a culled draw's refresh compares it), a new one when the pyramid changes (each picture's of its size).
    if (this.depths[0] !== undefined && (this.depths[0].storage !== storage || this.depths[0].reversed !== reversed)) this.depths = [];
    let depth = this.depths.find((d) => d.width === level.width && d.height === level.height);
    if (depth === undefined) this.depths = [(depth = { storage, width: level.width, height: level.height, reversed }), ...this.depths].slice(0, MOST_VIEWS);
    this.frameDepth = depth;
    this.freshLate = late.fresh ? late.node : null;
    this.ranLate = true;
    for (const d of this.frameRows) if (d.whole !== true) d.fresh = false;
    // (The frame's first picture that is tested; its table says fresh of what is new for all of them.)
    if (this.tested === 0) this.frames += 1;
    this.tested |= this.lateCopies.bit;
    // Read after this frame's dispatches (queued: its last picture is submitted by then): every frame it can while draws
    // tested whole wait for their answers (they pick their pass by it), else now and then for the diagnostics.
    const wholes = this.frameRows.at(-1)!.whole === true;
    if (!this.reading && (wholes || this.frames % READBACK_FRAMES === 0)) {
      this.reading = true;
      queueMicrotask(() => this.readBack());
    }
    return late.fresh ? null : late.node;
  }

  diagnostics(): InstanceOcclusionDiagnostics {
    const p = this.pools;
    const bytes = p.copies * COPY_BYTES + p.places * PLACE_BYTES + this.rows * (TABLE_STRIDE + ARGS_STRIDE) * 4 + (this.readback?.maxByteLength ?? 0);
    let draws = 0;
    for (const d of this.frameRows) if (d.whole !== true && d.copy !== true) draws += 1;
    const c = this.copyRows.diagnostics();
    // Off the pyramid's path the view draws every copy its lists hold (a read-back from while it was on is stale).
    const read = this.allDraws && (this.ranLate || this.read.copies.drawn + this.read.copies.coverDrawn > 0);
    const drawn = read ? this.read.copies.drawn : c.inView;
    const cover = { ...c.cover, drawn: read ? this.read.copies.coverDrawn : c.cover.inView };
    const late = this.lateCopies.diagnostics();
    return {
      draws,
      poolCopies: p.copies,
      poolPlaces: p.places,
      poolLimit: Number.isFinite(this.room.copies.limit) ? this.room.copies.limit : null,
      poolRefused: this.refusals.names(),
      bytes: bytes + c.bytes,
      ...this.read,
      copies: {
        ...c,
        drawn,
        otherDraws: this.otherDraws.last,
        mergedDraws: this.mergedDraws.size,
        offsetsIssued: this.mergedDraws.offsetsIssued,
        cover,
        late,
      },
      error: this.failed,
    };
  }

  /** Every draw unmarked and drawn as before (the culling of copies stopped): copy sets too. */
  clear(): void {
    this.clearDraws();
    this.mergedDraws.clear();
    this.copyRows.clear();
    this.frameRows.length = 0;
  }

  /** Every instanced draw unmarked and drawn as before (off the pyramid's path); copy sets keep their rows. */
  private clearDraws(): void {
    for (const d of [...this.draws.values()]) {
      this.forget(d);
      d.handle.indirect = null;
      d.handle.markCulled(false);
    }
    this.frameRows.length = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    this.dispatches.dispose();
    this.mergedDraws.dispose();
    this.copyRows.dispose();
    const p = this.pools;
    releaseStorage(this.renderer, [p.matrices, p.spheres, p.slots, p.visible, p.lists, this.table, this.args]);
    this.dropReadback();
  }

  private forget(d: Draw): void {
    if (this.draws.get(d.handle) !== d) return;
    this.draws.delete(d.handle);
    this.room.give(d, d.cap);
    d.row = -1;
    d.list = 0;
    d.depth = null;
    if (d.handle.mesh.userData[CULLED_COPIES_KEY] === d) delete d.handle.mesh.userData[CULLED_COPIES_KEY];
    d.handle.mesh.geometry.indirect = null;
  }

  /** How `d` is drawn by the pass drawing now: its list through its indirect slot (the view, once its list is written), else whole. */
  private drawPass(d: Draw, geometry: THREE.InstancedBufferGeometry, view: boolean): void {
    const pass = this.passes.drawing;
    const ready = pass === 1 ? this.ranEarly : pass === 2 && this.ranLate;
    if (view && ready && d.row >= 0 && d.base >= 0) {
      geometry.indirect = this.args as never;
      geometry.indirectOffset = (d.row * ARGS_STRIDE + (pass - 1) * ARGS_PASS) * 4;
      d.list = 1 + d.base * 2;
    } else {
      geometry.indirect = null;
      d.list = 0;
    }
    // Only a draw whose cost is its fragments reads the pyramid (its program rejects hidden pixels before its work).
    d.depth = d.list > 0 && pass === 2 && d.handle.fragmentBound === true ? this.frameDepth : null;
  }

  private place(d: Draw): boolean {
    if (!this.room.take(d, d.cap)) {
      this.refusals.tell(d.handle.mesh.name !== '' ? `instanced draw "${d.handle.mesh.name}"` : 'an instanced draw', d.cap);
      return false;
    }
    d.fresh = true;
    d.copied = Number.NaN;
    d.copiedSlots = Number.NaN;
    return true;
  }

  /**
   * A scene that has proven large gets the room it goes on to need at once ({@link largeScenePools}): before a frame's
   * draws take theirs, so that the pools it had are on the graphics card, which then copies them by itself.
   */
  private roomForLargeScene(): void {
    if (this.roomy || (this.pools.copies < LARGE_SCENE_COPIES && this.pools.places < LARGE_SCENE_COPIES * 2)) return;
    const bytes = this.gameBytes();
    if (bytes === null) return;
    this.roomy = true;
    const { copies, places } = largeScenePools(bytes);
    this.room.reach(copies, places);
    // (Of the places in lists, about half are copy sets'.)
    this.copyRows.drawTable.reach(LARGE_SCENE_ROWS, copies);
    if (this.rows < LARGE_SCENE_ROWS) this.makeRows(LARGE_SCENE_ROWS);
  }

  /** The table and the arguments of `rows` rows, which the frame that asks for them writes whole. */
  private makeRows(rows: number): void {
    releaseStorage(this.renderer, [this.table, this.args]);
    this.dropReadback();
    this.rows = rows;
    this.table = makeTableAttr(rows);
    this.args = makeArgsAttr(rows);
    this.generation += 1;
  }

  /**
   * The pools at their allocators' sizes (nothing when they hold that already): what the CPU wrote is kept; when the
   * places grew and the GPU could not copy them over, what only it holds of them starts again (every draw fresh).
   */
  private grow(): void {
    const old = this.pools;
    const now = makeOcclusionPools(this.room.copies.size, this.room.places.size, old);
    if (now === old) return;
    this.pools = now;
    if (now.matrices !== old.matrices) {
      growStorageByCopy(this.renderer, [[old.matrices, now.matrices], [old.spheres, now.spheres]]);
      releaseStorage(this.renderer, [old.matrices, old.spheres]);
    }
    if (now.lists !== old.lists) {
      const kept = growStorageByCopy(this.renderer, [[old.slots, now.slots], [old.visible, now.visible], [old.lists, now.lists]]);
      releaseStorage(this.renderer, [old.slots, old.visible, old.lists]);
      if (!kept) for (const d of this.draws.values()) d.fresh = true;
      this.copyRows.regrown(kept);
    }
    this.generation += 1;
    // (What was recorded of the draws names the pools as they were, whether it reads them or not.)
    for (const d of this.draws.values()) stirred(d.handle.mesh);
  }

  /**
   * The draw's copies into its range, each at its slot: where the draw keeps its copies by slot, all of them only
   * when one changed and else just the order of the first `n` (the slot at each place); otherwise its first `n`
   * drawn copies (matrices as written, world spheres) whenever its drawn buffer changes.
   */
  private copy(d: Draw, vd: InstanceViewDraw): void {
    const { drawn, order, spheres, count: n, slots: bySlot } = vd;
    const p = this.pools;
    const m = p.matrices.array as Float32Array;
    const s = p.spheres.array as Float32Array;
    const sl = p.slots.array as Uint32Array;
    if (bySlot !== undefined) {
      if (d.copiedSlots !== bySlot.version) {
        const k = Math.min(bySlot.count, d.cap);
        const parts = bySlot.parts?.since(d.copiedSlots) ?? null;
        if (parts === null) {
          bySlot.write(m, d.copies);
          this.copySpheres(d, spheres, 0, k);
        } else {
          for (let i = 0; i < parts.length; i += 2) {
            const start = parts[i]!;
            const end = Math.min(k, parts[i + 1]!);
            if (end <= start) continue;
            bySlot.parts!.write(m, d.copies, start, end);
            this.copySpheres(d, spheres, start, end);
            // Another copy may be at a slot now: what was seen of the one before says nothing of it.
            (p.visible.array as Uint32Array).fill(0, d.base + start, d.base + end);
            this.dirty.visible.add(d.base + start, d.base + end);
          }
        }
        d.copiedSlots = bySlot.version;
      }
      if (d.copied !== vd.version) {
        sl.set(order.subarray(0, n), d.base);
        this.dirty.slots.add(d.base, d.base + n);
        d.copied = vd.version;
      }
      return;
    }
    if (d.copied === vd.version) return;
    for (let at = 0; at < n; at += 1) {
      const slot = order[at]!;
      const to = d.copies + slot;
      m.set(drawn.subarray(at * COPY_FLOATS, (at + 1) * COPY_FLOATS), to * COPY_FLOATS);
      s[to * 4] = spheres[slot * 4]!;
      s[to * 4 + 1] = spheres[slot * 4 + 1]!;
      s[to * 4 + 2] = spheres[slot * 4 + 2]!;
      s[to * 4 + 3] = spheres[slot * 4 + 3]! + d.reach;
      sl[d.base + at] = slot;
      this.dirty.matrices.add(to * COPY_FLOATS, (to + 1) * COPY_FLOATS);
      this.dirty.spheres.add(to * 4, (to + 1) * 4);
    }
    this.dirty.slots.add(d.base, d.base + n);
    d.copied = vd.version;
  }

  /** The world spheres of the draw's slots `start` to `end` beside its copies, which were just written: both go to the GPU. */
  private copySpheres(d: Draw, spheres: Float32Array, start: number, end: number): void {
    const s = this.pools.spheres.array as Float32Array;
    s.set(spheres.subarray(start * 4, end * 4), (d.copies + start) * 4);
    if (d.reach > 0) for (let i = start; i < end; i += 1) s[(d.copies + i) * 4 + 3] = s[(d.copies + i) * 4 + 3]! + d.reach;
    this.dirty.matrices.add((d.copies + start) * COPY_FLOATS, (d.copies + end) * COPY_FLOATS);
    this.dirty.spheres.add((d.copies + start) * 4, (d.copies + end) * 4);
  }

  /** The table the copy sets' rows were last written to, and whether one of them was fresh then (it is written again). */
  private writtenRows: { table: StorageBufferAttribute | null; fresh: boolean } = { table: null, fresh: false };

  private writeTable(): boolean {
    const rows = this.frameRows.length;
    if (rows > this.rows) this.makeRows(Math.max(rows, this.rows * 2));
    const t = this.table.array as Uint32Array;
    let dirtyMin = rows * TABLE_STRIDE;
    let dirtyMax = 0;
    // The copy sets' rows the table holds already (listed and written as they are now, none of them fresh).
    const written = this.writtenRows;
    const held = this.copyRows.held.still && written.table === this.table && !written.fresh;
    let fresh = false;
    for (let r = 0; r < rows; r += 1) {
      const d = this.frameRows[r]!;
      if (d.copy === true) {
        if (held) continue;
        fresh ||= d.fresh;
      }
      const o = r * TABLE_STRIDE;
      let v0: number;
      let v1: number;
      let v2: number;
      let v3: number;
      let v4: number;
      let v5: number;
      let v6: number;
      let v7: number;
      let v8: number;
      let v9: number;
      let v10: number;
      let v11: number;
      if (d.whole === true) {
        v0 = d.base;
        v1 = 1;
        v2 = 1;
        v3 = FLAG_WHOLE | FLAG_BOX;
        v4 = d.count;
        v5 = d.first;
        v6 = this.wholeCopies.get(d.base) ?? 0;
        v7 = 0;
        v8 = 0;
        v9 = 0;
        v10 = 0;
        v11 = 0;
      } else if (d.copy === true) {
        v0 = d.base;
        v1 = 0;
        v2 = d.cap;
        v3 =
          FLAG_SELECTED |
          (d.firstPass ? FLAG_FIRST_PASS : 0) |
          (d.fresh ? FLAG_FRESH : 0) |
          (d.owner ? 0 : FLAG_SHARER) |
          (d.otherOnly ? FLAG_OTHER_ONLY : 0) |
          (d.indexed ? 0 : FLAG_NON_INDEXED);
        v4 = d.indexCount;
        v5 = d.firstIndex;
        v6 = d.copies;
        v7 = d.output.index;
        v8 = d.sharers;
        v9 = pooledBaseVertexOf(d);
        v10 = this.mergedPath === 'first-instance' ? d.rangeStart : 0;
        v11 = pooledFirstOf(d);
      } else {
        const g = d.handle.mesh.geometry;
        const index = g.index;
        const indexed = index !== null;
        const total = index !== null ? index.count : (g.getAttribute('position')?.count ?? 0);
        const first = Math.max(0, g.drawRange.start);
        const count = Math.max(0, Math.min(total - first, g.drawRange.count));
        v0 = d.base;
        v1 = d.n;
        v2 = d.cap;
        v3 = (d.firstPass ? FLAG_FIRST_PASS : 0) | (d.fresh ? FLAG_FRESH : 0) | (d.box ? FLAG_BOX : 0) | (d.box && d.handle.farDepth === true ? FLAG_FAR_DEPTH : 0) | (indexed ? 0 : FLAG_NON_INDEXED);
        v4 = count;
        v5 = first;
        v6 = d.copies;
        v7 = 0;
        v8 = 0;
        v9 = 0;
        v10 = 0;
        v11 = 0;
      }
      if (t[o] !== v0) { t[o] = v0; if (o < dirtyMin) dirtyMin = o; if (o + 1 > dirtyMax) dirtyMax = o + 1; }
      if (t[o + 1] !== v1) { t[o + 1] = v1; if (o + 1 < dirtyMin) dirtyMin = o + 1; if (o + 2 > dirtyMax) dirtyMax = o + 2; }
      if (t[o + 2] !== v2) { t[o + 2] = v2; if (o + 2 < dirtyMin) dirtyMin = o + 2; if (o + 3 > dirtyMax) dirtyMax = o + 3; }
      if (t[o + 3] !== v3) { t[o + 3] = v3; if (o + 3 < dirtyMin) dirtyMin = o + 3; if (o + 4 > dirtyMax) dirtyMax = o + 4; }
      if (t[o + 4] !== v4) { t[o + 4] = v4; if (o + 4 < dirtyMin) dirtyMin = o + 4; if (o + 5 > dirtyMax) dirtyMax = o + 5; }
      if (t[o + 5] !== v5) { t[o + 5] = v5; if (o + 5 < dirtyMin) dirtyMin = o + 5; if (o + 6 > dirtyMax) dirtyMax = o + 6; }
      if (t[o + ROW_COPIES] !== v6) { t[o + ROW_COPIES] = v6; if (o + ROW_COPIES < dirtyMin) dirtyMin = o + ROW_COPIES; if (o + ROW_COPIES + 1 > dirtyMax) dirtyMax = o + ROW_COPIES + 1; }
      if (t[o + ROW_OUTPUT] !== v7) { t[o + ROW_OUTPUT] = v7; if (o + ROW_OUTPUT < dirtyMin) dirtyMin = o + ROW_OUTPUT; if (o + ROW_OUTPUT + 1 > dirtyMax) dirtyMax = o + ROW_OUTPUT + 1; }
      if (t[o + ROW_SHARERS] !== v8) { t[o + ROW_SHARERS] = v8; if (o + ROW_SHARERS < dirtyMin) dirtyMin = o + ROW_SHARERS; if (o + ROW_SHARERS + 1 > dirtyMax) dirtyMax = o + ROW_SHARERS + 1; }
      if (t[o + ROW_POOLED_BASE_VERTEX] !== v9) { t[o + ROW_POOLED_BASE_VERTEX] = v9; if (o + ROW_POOLED_BASE_VERTEX < dirtyMin) dirtyMin = o + ROW_POOLED_BASE_VERTEX; if (o + ROW_POOLED_BASE_VERTEX + 1 > dirtyMax) dirtyMax = o + ROW_POOLED_BASE_VERTEX + 1; }
      if (t[o + ROW_FIRST_INSTANCE] !== v10) { t[o + ROW_FIRST_INSTANCE] = v10; if (o + ROW_FIRST_INSTANCE < dirtyMin) dirtyMin = o + ROW_FIRST_INSTANCE; if (o + ROW_FIRST_INSTANCE + 1 > dirtyMax) dirtyMax = o + ROW_FIRST_INSTANCE + 1; }
      if (t[o + ROW_POOLED_FIRST] !== v11) { t[o + ROW_POOLED_FIRST] = v11; if (o + ROW_POOLED_FIRST < dirtyMin) dirtyMin = o + ROW_POOLED_FIRST; if (o + ROW_POOLED_FIRST + 1 > dirtyMax) dirtyMax = o + ROW_POOLED_FIRST + 1; }
    }
    if (!held) this.writtenRows = { table: this.table, fresh };
    this.dispatches.rows = rows;
    const changed = dirtyMax > dirtyMin;
    if (changed) {
      this.table.addUpdateRange(dirtyMin, dirtyMax - dirtyMin);
      this.table.needsUpdate = true;
    }
    return changed;
  }

  /**
   * The last frame's drawn counts and answers, read back from the GPU (one read at a time, into one buffer): the
   * diagnostics' counts (of the picture drawn last, a frame's first), and each draw tested whole told whether it was seen.
   */
  private readBack(): void {
    const asked = this.tested;
    const last = this.lateCopies.bit;
    // A first-pass row tested as spheres (a list's owner for copy sets): its late list is what `copies.late` counts.
    const rows: { whole: WholeRow | null; n: number; first: boolean; terrain: boolean; copy: boolean; owner: boolean; cover: boolean; late: boolean }[] = this.frameRows.map((d) =>
      d.whole === true ? { whole: d, n: 1, first: (d.second & last) === 0, terrain: false, copy: false, owner: false, cover: false, late: false } : d.copy === true ? { whole: null, n: 0, first: d.firstPass, terrain: false, copy: true, owner: d.owner && !d.otherOnly, cover: d.output.cover, late: d.firstPass && d.owner && !d.otherOnly } : { whole: null, n: d.n, first: d.firstPass, terrain: d.handle.mesh.userData[OCCLUDEE_KIND_KEY] === 'terrain', copy: false, owner: false, cover: false, late: d.firstPass && !d.box },
    );
    if (rows.length === 0 || this.disposed) {
      this.reading = false;
      return;
    }
    const args = this.args;
    const bytes = rows.length * ARGS_STRIDE * 4;
    this.readback ??= new ReadbackBuffer(this.rows * ARGS_STRIDE * 4);
    const target = this.readback;
    void readbackOwner('occlusion', () => this.renderer.getArrayBufferAsync(args as never, target as never, 0, bytes))
      .then(() => {
        if (target.buffer === null) return;
        const a = new Uint32Array(target.buffer, 0, rows.length * ARGS_STRIDE);
        let tested = 0;
        let drawn1 = 0;
        let drawn2 = 0;
        let pass1Left = 0;
        const whole = { tested: 0, second: 0, culled: 0 };
        const terrain = { tested: 0, culled: 0 };
        let copiesDrawn = 0;
        let coverDrawn = 0;
        let late = 0;
        rows.forEach((r, i) => {
          if (r.whole !== null) {
            const seen = a[i * ARGS_STRIDE + 1]!;
            whole.tested += 1;
            if (!r.first) {
              whole.second += 1;
              if ((seen & last) === 0) whole.culled += 1;
            }
            r.whole.answer(seen, asked);
            return;
          }
          const n1 = r.first ? a[i * ARGS_STRIDE + 1]! : 0;
          const n2 = a[i * ARGS_STRIDE + ARGS_PASS + 1]!;
          if (r.late) late += n2;
          // A copy set's list: what the view drew of it after the pyramid (its tests count in the copies' own report).
          if (r.owner && r.cover) coverDrawn += n1 + n2;
          else if (r.owner) copiesDrawn += n1 + n2;
          if (r.copy) return;
          tested += r.n;
          drawn1 += n1;
          drawn2 += n2;
          if (r.first) pass1Left += r.n - n1;
          if (r.terrain) {
            terrain.tested += r.n;
            terrain.culled += Math.max(0, r.n - n1 - n2);
          }
        });
        this.read = { tested, drawn1, drawn2, pass1Left, whole, terrain, copies: { drawn: copiesDrawn, coverDrawn } };
        this.lateCopies.read(late);
      })
      .catch(() => undefined)
      .finally(() => {
        this.reading = false;
        try {
          target.release();
          // Replaced while it was read (the arguments grew, or the culler was disposed): freed now.
          if (target !== this.readback) target.dispose();
        } catch {
          // The renderer was disposed while the read was in flight (Play stopped): its memory book was reset with it,
          // so three's own dispose bookkeeping throws for a buffer it no longer lists; nothing is left to free.
        }
      });
  }

  private dropReadback(): void {
    // One being read is freed once its read lands (readBack).
    const r = this.readback;
    this.readback = null;
    if (r !== null && !this.reading) releaseReadback(r);
  }
}

/** Whether `o` is drawn at all: it and every parent shown, up to a scene. */
function shownInScene(o: THREE.Object3D): boolean {
  for (let x: THREE.Object3D | null = o; x !== null; x = x.parent) {
    if (!x.visible) return false;
    if ((x as THREE.Scene).isScene === true) return true;
  }
  return false;
}

/** Frames of any table so far on the page: what a frame's draws are asked under. */
let asked = 0;
const scratchCopyRows: CopyRow[] = [];
const scratchExtraStatic: CopyRow[] = [];

/** The pools at `copies` and `places` (`from` itself when it holds that already; a half that holds enough is kept as it is). */
function makeOcclusionPools(copies: number, places: number, from: CullPools | null): CullPools {
  if (from !== null && from.copies === copies && from.places === places) return from;
  const attr = (a: Float32Array | Uint32Array, itemSize: number, name: string): StorageBufferAttribute => {
    const b = new StorageBufferAttribute(a, itemSize);
    b.name = `tl-occlusion-${name}`;
    return b;
  };
  // What the CPU wrote is kept, where it lies once it is large: pools grow in the middle of play, and copying one
  // would hold that frame up. The GPU-only pools start again.
  const f32 = (was: StorageBufferAttribute | undefined, n: number): Float32Array => (was === undefined ? new Float32Array(n) : grownInPlace(was.array as Float32Array<ArrayBuffer>, n));
  const u32 = (was: StorageBufferAttribute | undefined, n: number): Uint32Array => (was === undefined ? new Uint32Array(n) : grownInPlace(was.array as Uint32Array<ArrayBuffer>, n));
  const keepCopies = from !== null && from.copies === copies;
  const keepPlaces = from !== null && from.places === places;
  return {
    copies,
    places,
    matrices: keepCopies ? from.matrices : attr(f32(from?.matrices, copies * COPY_FLOATS), 4, 'matrices'),
    spheres: keepCopies ? from.spheres : attr(f32(from?.spheres, copies * 4), 4, 'spheres'),
    slots: keepPlaces ? from.slots : attr(u32(from?.slots, places), 1, 'slots'),
    visible: keepPlaces ? from.visible : attr(new Uint32Array(places), 1, 'visible'),
    // The pass flag first, then two lists a place.
    lists: keepPlaces ? from.lists : attr(new Uint32Array(1 + places * LIST_WORDS), 1, 'lists'),
  };
}

function makeTableAttr(rows: number): StorageBufferAttribute {
  const t = new StorageBufferAttribute(new Uint32Array(TABLE_STRIDE * rows), 1);
  t.name = 'tl-occlusion-table';
  return t;
}

function makeArgsAttr(rows: number): IndirectStorageBufferAttribute {
  const a = new IndirectStorageBufferAttribute(new Uint32Array(ARGS_STRIDE * rows), 1);
  a.name = 'tl-occlusion-args';
  return a;
}
