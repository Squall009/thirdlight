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
import { grownArray } from '@thirdlight/shared';
import * as TSLTyped from 'three/tsl';
import { IndirectStorageBufferAttribute, ReadbackBuffer, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import { CULLABLE_COPIES_KEY, CULLED_COPIES_KEY, culledCopiesSupported, INSTANCE_CULLER_KEY, type CullableCopies, type CulledCopies, type CulledDepth, type InstanceCullerHost, type InstanceViewDraw } from './attribute-instancing';
import { readbackOwner } from './frame-parts';
import { releaseReadback, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { drawTrianglesOf, OCCLUDEE_KIND_KEY } from './occludees';
import { COPY_BOX_FLOAT, COPY_FLOATS, copiesInViewWorthCulling, copiesWorthCulling, HIDDEN_ANY, HIDDEN_DEPTH_MARGIN, HIDDEN_NEAR_MARGIN_M, HIDDEN_NEAR_MARGIN_SHARE, KEPT_VISIBLE, LIST_WORDS, poolCopiesLimit, poolPlacesLimit, PoolRefusals, drawsFirstInstance, selectCopyMergedPath, type CopyMergedPath, type PoolDeviceLimits } from './occlusion-instances-rule';
import { PoolPlaces } from './pool-places';
import { growStorageByCopy } from './storage-growth';
import { LateCopiesFrame, type LateCopiesCount } from './occlusion-late';
import { farNdcDepthOf } from './far-depth';
import { depthOfViewZNode, type DepthPyramid } from './occlusion-pyramid';
import { vertexReachOf } from './vertex-reach';
import { VIEW_CULL_KEY, type CullView } from './view-cull';
import { CopyRowsTable, setCopyRowColor, type CopyRow, type CopyRowsDiagnostics, type CopyRowsSource } from './copy-rows';
import { CopyMergedDraws, type CopyMergedCollectOptions } from './copy-merged-draws';
import type { CopyRowPools } from './copy-rows-draw';
import { COPY_LEVELS_LIMIT_PROBLEM, COPY_STATE_LEVELS } from './copy-rows-rule';
import { occlusionMayTest } from './view-hidden';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;

/** Threads of a draw's workgroup (its copies are compacted this many at a time). */
const WORKGROUP = 64;
/** Workgroups a dispatch row holds (WebGPU's guaranteed largest dispatch side): draws past it go to the next row. */
const DISPATCH_ROW = 65535;
/**
 * u32 a draw's row of the table holds: range start, copies tested, capacity, flags, vertex or index count, first
 * vertex or index, where its copies' floats and spheres are, the list a
 * copy set's selection fills (its counts' index), and the rows after it that share its list.
 */
const TABLE_STRIDE = 12;
const ROW_COPIES = 6;
const ROW_OUTPUT = 7;
const ROW_SHARERS = 8;
const ROW_BASE_VERTEX = 9;
const ROW_FIRST_INSTANCE = 10;
/**
 * u32 a draw's indirect arguments take: two passes of five (indexed: count, instances, first, base vertex, first
 * instance), then the other cameras' five (a copy set's rows: every copy its list holds).
 */
const ARGS_STRIDE = 15;
const ARGS_PASS = 5;
const ARGS_OTHER = 10;
/**
 * Table flags: the first pass draws the draw; its range is new (no visibility kept); a draw tested whole
 * (occlusion-whole.ts); its copies tested as their boxes (in their pool floats from `COPY_BOX_FLOAT`).
 */
const FLAG_FIRST_PASS = 1;
const FLAG_FRESH = 2;
const FLAG_WHOLE = 4;
const FLAG_BOX = 8;
/** Its copies' boxes are tested in the far draws' depth mapping (far-depth.ts). */
const FLAG_FAR_DEPTH = 16;
/**
 * A copy set's row (copy-rows.ts): its copies tested are its list's count in view, written by the copies' selection
 * pass; a row sharing the list of the row before it (its arguments written by that one); a row only shadow
 * cameras draw (no list to compact).
 */
const FLAG_SELECTED = 32;
const FLAG_SHARER = 64;
const FLAG_OTHER_ONLY = 128;
const FLAG_NON_INDEXED = 256;
/** Copies, and places of lists and state, the pools hold at first (each grows as draws come). */
const POOL_COPIES = 4096;
/** Frames between read-backs of the drawn counts (diagnostics only). */
const READBACK_FRAMES = 60;

/**
 * A draw tested whole, as one copy of itself (`occlusion-whole.ts` lists them): its one place in the pools, its
 * world box written there ({@link InstanceOcclusion.wholeBox}), the pass that encodes it, and what its second pass's indirect draw draws. The late dispatch
 * writes whether it is seen into its row's first-pass instance count (no first pass draws it indirect), which the
 * read-back hands to `answer`.
 */
export interface WholeRow {
  readonly whole: true;
  readonly copy?: undefined;
  /** Its place in the pools' lists (its box is kept with the copies: {@link InstanceOcclusion.wholeBox}). */
  readonly base: number;
  /** Encoded in the first pass (drawn whole there); else in the second, as the test says. */
  readonly firstPass: boolean;
  /** The index (or vertex) count and first the view's draw draws. */
  readonly count: number;
  readonly first: number;
  /** This frame's row (-1: none), set by {@link InstanceOcclusion.addWhole}. */
  row: number;
  /** The read-back's answer for the frame it was listed in. */
  answer(seen: boolean): void;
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

/** The pools: the copies' own floats (`matrices`, `spheres`) in one space, their lists and state in another. */
interface Pools {
  readonly copies: number;
  readonly places: number;
  readonly matrices: StorageBufferAttribute;
  readonly spheres: StorageBufferAttribute;
  readonly slots: StorageBufferAttribute;
  readonly visible: StorageBufferAttribute;
  readonly lists: StorageBufferAttribute;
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
  private pools: Pools;
  private generation = 0;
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
  private readonly drawCount = TSL.uniform(0, 'uint');
  private readonly viewMatrix = TSL.uniform(new THREE.Matrix4());
  private readonly projection = TSL.uniform(new THREE.Matrix4());
  private readonly near = TSL.uniform(0.1);
  private readonly far = TSL.uniform(1000);
  private readonly source = { width: TSL.uniform(1, 'uint'), height: TSL.uniform(1, 'uint'), levels: TSL.uniform(1, 'uint') };
  private early: TableKernel | null = null;
  /** The pyramid's dispatches by what they are built for (a frame with no boxes to test runs the lighter one). */
  private readonly lates = new Map<string, TableKernel>();
  private late: TableKernel | null = null;
  /** This frame's dispatches ran (a pass draws indirect only after its list was written). */
  private ranEarly = false;
  private ranLate = false;
  /** This frame's late dispatch is new: run after the pyramid's pass ({@link runFresh}). */
  private freshLate = false;
  /** The frame's stamp and how late copies are drawn (`lateCopies.mode`: the page's `?lateCopies=`). */
  readonly lateCopies: LateCopiesFrame;
  private frames = 0;
  private reading = false;
  read = { tested: 0, drawn1: 0, drawn2: 0, pass1Left: 0, whole: { tested: 0, second: 0, culled: 0 }, terrain: { tested: 0, culled: 0 }, copies: { drawn: 0, coverDrawn: 0 } };
  /** Where the read-back lands (made again when the arguments grow). */
  private readback: ReadbackBuffer | null = null;
  private disposed = false;
  /** Why the culling of copies stopped (null: it runs). */
  private failed: string | null = null;
  /** What was refused places past the pools' limit (each named once). */
  private readonly refusals: PoolRefusals;
  /** This frame's pyramid's finest level as culled draws drawn after it read it (null: none built yet). */
  private frameDepth: CulledDepth | null = null;

  constructor(
    private readonly renderer: WebGPURenderer,
    /** The pass drawing now (1, 2; 0: neither) and whether the first pass draws `object`. */
    private readonly passes: { readonly drawing: 0 | 1 | 2; firstPass(object: THREE.Object3D): boolean },
    /** Something it draws changed and wants a frame drawn (a host drawing on demand draws again). */
    changed?: () => void,
    /** A problem for the game's author (a pool refused past the binding limit), and the limit itself (absent: the device's). */
    onProblem?: (code: string, message: string) => void,
    poolLimit?: number,
    rowMerge = true,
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
      {
        stride: TABLE_STRIDE,
        argsStride: ARGS_STRIDE,
        argsOther: ARGS_OTHER,
        flagSelected: FLAG_SELECTED,
        flagNonIndexed: FLAG_NON_INDEXED,
        outputField: ROW_OUTPUT,
        baseVertexField: ROW_BASE_VERTEX,
        firstInstanceField: ROW_FIRST_INSTANCE,
      },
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
      ran: boolean;
      ranEarly: boolean;
      ranLate: boolean;
      bothPasses: (row: CopyRow) => boolean;
    } = {
      argsStride: ARGS_STRIDE,
      argsPass: ARGS_PASS,
      argsOther: ARGS_OTHER,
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
    if (this.disposed || this.failed !== null) return false;
    return this.copyRows.adopt(src, after);
  }

  /** A copy set is gone (its places given back). */
  forgetCopies(src: CopyRowsSource): void {
    this.copyRows.forget(src);
  }

  /** The copy sets' rows (a set's row for a mesh, its copies in view as last read back). */
  get copySets(): Pick<CopyRowsTable, 'rowOf' | 'inViewOf' | 'sharedRowOf' | 'inViewOfShare' | 'placedOf' | 'relocateRowPool'> {
    return this.copyRows;
  }

  /**
   * How the pass about to draw a copy set's row draws it (`camera`: the view's, another's, a static shadow map's):
   * its indirect arguments (or none), and what its vertex stage reads ({@link CopyRowBinding}).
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
   * frame). Rows tested as boxes always; the others only under `same`.
   */
  bothPasses(object: THREE.Object3D): boolean {
    const d = object.userData[CULLED_COPIES_KEY] as Draw | CopyRow | undefined;
    return d !== undefined && d.row >= 0 && d.firstPass && (this.lateCopies.mode === 'same' || (d.copy !== true && d.box));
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
   * Once a frame, after the view's culling (for the view's `camera`): the
   * draws in the scene (`meshes`: the scene's drawables) are adopted, given ranges, copied where their
   * drawn buffers changed, and listed in the table the dispatches read.
   */
  update(meshes: Iterable<THREE.Object3D>, camera: THREE.Camera | null, wholes?: (host: InstanceOcclusion) => void, view: CullView | null = null): void {
    if (this.failed !== null) return;
    this.copyRows.drawTable.retireOldBuffers();
    this.otherDraws.last = this.otherDraws.now;
    this.otherDraws.now = 0;
    this.lateCopies.next(camera);
    this.ranEarly = false;
    this.ranLate = false;
    this.freshLate = false;
    this.frameRows.length = 0;
    this.mergedDraws.beginFrame();
    for (const o of meshes) {
      // Draws through instance-matrix columns carry their handle as their view culling (batches' and chunks' draws),
      // terrain pages theirs on its own.
      const handle = (o.userData[VIEW_CULL_KEY] ?? o.userData[CULLABLE_COPIES_KEY]) as Partial<CullableCopies> | undefined;
      if (handle === undefined || handle.mesh !== o || typeof handle.viewDraw !== 'function') continue;
      let d = this.draws.get(handle as CullableCopies);
      if (d === undefined) {
        this.adopt(handle as CullableCopies);
        d = this.draws.get(handle as CullableCopies);
        if (d === undefined) continue;
      }
      this.list(d, camera);
    }
    // Draws below the scene's drawables (a voxel world's kit pieces, inside its chunk view) are no occludees of the
    // scene's own: they were adopted at their first draw and are listed while they are in the scene and shown.
    for (const d of this.draws.values()) if (d.handle.nested === true && d.seen !== this.lateCopies.stamp && shownInScene(d.handle.mesh)) this.list(d, camera);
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
    this.copyRows.list(this.frameRows, firstPassFn, scratchExtraStatic);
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
      for (let i = 0; i < this.frameRows.length; i += 1) {
        const r = this.frameRows[i]!;
        if (r.copy === true) scratchCopyRows.push(r);
      }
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
      this.mergedDraws.sync(scratchCopyRows, opts);
      this.copyRows.drawTable.flush();
      scratchCopyRows.length = 0;
    } else if (this.mergedDraws.size > 0) {
      this.mergedDraws.clear();
      this.copyRows.drawTable.flush();
    }
    scratchExtraStatic.length = 0;
  }

  /** One draw in this frame's table, if the view's copies of it are worth testing (else drawn whole this frame). */
  private list(d: Draw, camera: THREE.Camera | null): void {
    d.seen = this.lateCopies.stamp;
    d.row = -1;
    const m = d.handle.mesh;
    if (camera === null || !occlusionMayTest(m, camera)) return;
    const vd = d.handle.viewDraw();
    // Too few triangles in view to win back the draw's second encode and upkeep: drawn whole this frame.
    // A draw whose cost is its fragments is listed even with none in view (it draws none then, not all).
    if (vd === null || (d.handle.fragmentBound !== true && !copiesInViewWorthCulling(vd.count, d.triangles))) return;
    // How far wind moves its copies now (asked each frame: the wind changes); no known bound: drawn whole.
    const reach = d.box ? 0 : vertexReachOf(m);
    if (reach === null) return;
    if (reach !== d.reach) {
      d.reach = reach;
      d.copied = Number.NaN;
      d.copiedSlots = Number.NaN;
    }
    // No range within the pools' limit: drawn whole this frame.
    if (d.base < 0 && !this.place(d)) return;
    this.copy(d, vd);
    d.n = vd.count;
    d.firstPass = this.passes.firstPass(m);
    d.row = this.frameRows.length;
    this.frameRows.push(d);
  }

  /**
   * Before the first pass: every draw's first list (the copies visible last
   * frame). A dispatch that fails (its build threw) turns the culling of
   * copies off for good, reported once: the frame is drawn whole instead of
   * not at all (the scene pass restores the renderer's targets only when its
   * render returns).
   */
  runEarly(): void {
    this.guard(() => this.early_());
  }

  /**
   * After the pyramid: the copies tested against it, the second lists, and
   * the visibility kept for the next frame. Called while the pyramid is built
   * (its layout is this frame's): returns the dispatch to run in the
   * pyramid's own compute pass, or null (none, or a dispatch new this frame,
   * which {@link runFresh} runs on its own once the pyramid's pass is
   * submitted, so that a build that throws stays out of the pyramid's pass and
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
    if (!this.freshLate) return;
    this.freshLate = false;
    this.guard(() => {
      void this.renderer.compute(this.late!.node);
    });
  }

  private guard(run: () => void): void {
    if (this.failed !== null) return;
    try {
      run();
    } catch (e) {
      this.failed = String(e);
      this.ranEarly = false;
      this.ranLate = false;
      this.freshLate = false;
      this.clear();
      console.warn(`[thirdlight] occlusion culling of instanced copies is off: ${this.failed}`);
    }
  }

  private early_(): void {
    // Only draws the first pass draws have a first list (cut-out scatter and cover are drawn in the second only).
    if (this.disposed || !this.frameRows.some((d) => d.firstPass && d.whole !== true && !(d.copy === true && d.otherOnly))) return;
    this.early ??= this.kernel('early', null, false, false, true);
    this.early.bind(null);
    this.early.node.dispatchSize = this.dispatchSize();
    void this.renderer.compute(this.early.node);
    this.ranEarly = true;
  }

  private late_(pyramid: DepthPyramid, camera: THREE.Camera): N | null {
    const layout = pyramid.layout();
    if (this.frameRows.length === 0 || this.disposed || layout === null || pyramid.storage() === null) return null;
    const r = this.renderer as unknown as { reversedDepthBuffer?: boolean; logarithmicDepthBuffer?: boolean };
    const reversed = pyramid.reversed;
    const logarithmic = r.logarithmicDepthBuffer === true;
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    // The box test only where a row needs it (draws culled whole, terrain nodes): the sphere-only kernel is lighter.
    const boxes = this.frameRows.some((d) => d.whole === true || (d.copy !== true && d.box));
    // The far draws' depth mapping only where a row needs it (far field boxes).
    const farDepth = boxes && this.frameRows.some((d) => d.whole !== true && d.copy !== true && d.box && d.handle.farDepth === true);
    // Built by what its code is; the buffers it reads (the pools as they grow, a resized frame's pyramid) are bound.
    const key = `${reversed}|${logarithmic}|${perspective}|${boxes}|${farDepth}`;
    let late = this.lates.get(key);
    const fresh = late === undefined;
    if (late === undefined) {
      late = this.kernel('late', pyramid, reversed, logarithmic, perspective, boxes, farDepth);
      this.lates.set(key, late);
    }
    late.bind(pyramid);
    this.late = late;
    const c = camera as THREE.PerspectiveCamera;
    this.viewMatrix.value.copy(camera.matrixWorldInverse);
    this.projection.value.copy(camera.projectionMatrix);
    this.near.value = c.near;
    this.far.value = c.far;
    this.source.width.value = layout.sourceWidth;
    this.source.height.value = layout.sourceHeight;
    this.source.levels.value = layout.levels.length;
    const level = layout.levels[0]!;
    const storage = pyramid.storage()!;
    const fd = this.frameDepth;
    // One object while it holds (a culled draw's refresh compares it), a new one when the pyramid changes.
    if (fd === null || fd.storage !== storage || fd.width !== level.width || fd.height !== level.height || fd.reversed !== reversed) this.frameDepth = { storage, width: level.width, height: level.height, reversed };
    late.node.dispatchSize = this.dispatchSize();
    this.freshLate = fresh;
    this.ranLate = true;
    this.lateCopies.lateRan();
    for (const d of this.frameRows) if (d.whole !== true) d.fresh = false;
    this.frames += 1;
    // Read after this frame's dispatch (queued once the pyramid's pass is submitted): every frame it can while draws
    // tested whole wait for their answers (they pick their pass by it), else now and then for the diagnostics.
    const wholes = this.frameRows.length > 0 && this.frameRows.at(-1)!.whole === true;
    if (!this.reading && (wholes || this.frames % READBACK_FRAMES === 0)) queueMicrotask(() => this.readBack());
    return fresh ? null : late.node;
  }

  diagnostics(): InstanceOcclusionDiagnostics {
    const p = this.pools;
    const bytes = p.copies * (COPY_FLOATS * 4 + 16) + p.places * (4 + 4 + LIST_WORDS * 4) + this.rows * (TABLE_STRIDE + ARGS_STRIDE) * 4 + (this.readback?.maxByteLength ?? 0);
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
    this.early?.node.dispose?.();
    for (const k of this.lates.values()) k.node.dispose?.();
    this.lates.clear();
    this.early = null;
    this.late = null;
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
        bySlot.write(m, d.copies);
        s.set(spheres.subarray(0, k * 4), d.copies * 4);
        if (d.reach > 0) for (let i = 0; i < k; i += 1) s[(d.copies + i) * 4 + 3] = s[(d.copies + i) * 4 + 3]! + d.reach;
        this.dirty.matrices.add(d.copies * COPY_FLOATS, (d.copies + k) * COPY_FLOATS);
        this.dirty.spheres.add(d.copies * 4, (d.copies + k) * 4);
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

  /** The table the copy sets' rows were last written to, and whether one of them was fresh then (it is written again). */
  private writtenRows: { table: StorageBufferAttribute | null; fresh: boolean } = { table: null, fresh: false };

  private writeTable(): boolean {
    const rows = this.frameRows.length;
    if (rows > this.rows) {
      releaseStorage(this.renderer, [this.table, this.args]);
      this.dropReadback();
      this.rows = Math.max(rows, this.rows * 2);
      this.table = makeTableAttr(this.rows);
      this.args = makeArgsAttr(this.rows);
      this.generation += 1;
    }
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
      if (d.whole === true) {
        v0 = d.base;
        v1 = 1;
        v2 = 1;
        v3 = FLAG_WHOLE | FLAG_BOX | (d.firstPass ? FLAG_FIRST_PASS : 0);
        v4 = d.count;
        v5 = d.first;
        v6 = this.wholeCopies.get(d.base) ?? 0;
        v7 = 0;
        v8 = 0;
        v9 = 0;
        v10 = 0;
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
        v9 = d.baseVertex;
        v10 = this.mergedPath === 'first-instance' ? d.rangeStart : 0;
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
      if (t[o + ROW_BASE_VERTEX] !== v9) { t[o + ROW_BASE_VERTEX] = v9; if (o + ROW_BASE_VERTEX < dirtyMin) dirtyMin = o + ROW_BASE_VERTEX; if (o + ROW_BASE_VERTEX + 1 > dirtyMax) dirtyMax = o + ROW_BASE_VERTEX + 1; }
      if (t[o + ROW_FIRST_INSTANCE] !== v10) { t[o + ROW_FIRST_INSTANCE] = v10; if (o + ROW_FIRST_INSTANCE < dirtyMin) dirtyMin = o + ROW_FIRST_INSTANCE; if (o + ROW_FIRST_INSTANCE + 1 > dirtyMax) dirtyMax = o + ROW_FIRST_INSTANCE + 1; }
    }
    if (!held) this.writtenRows = { table: this.table, fresh };
    this.drawCount.value = rows;
    const changed = dirtyMax > dirtyMin;
    if (changed) {
      this.table.addUpdateRange(dirtyMin, dirtyMax - dirtyMin);
      this.table.needsUpdate = true;
    }
    return changed;
  }

  private dispatchSize(): [number, number, number] {
    const rows = this.frameRows.length;
    return [Math.min(rows, DISPATCH_ROW), Math.ceil(rows / DISPATCH_ROW), 1];
  }

  private kernel(phase: 'early' | 'late', pyramid: DepthPyramid | null, reversed: boolean, logarithmic: boolean, perspective: boolean, boxes = false, farDepth = false): TableKernel {
    const p = this.pools;
    const table: N = TSL.storage(this.table, 'uint', this.table.count).toReadOnly();
    const args: N = TSL.storage(this.args, 'uint', this.args.count);
    const slots: N = TSL.storage(p.slots, 'uint', p.slots.count).toReadOnly();
    const visible: N = TSL.storage(p.visible, 'uint', p.visible.count);
    const lists: N = TSL.storage(p.lists, 'uint', p.lists.count);
    const spheres: N = phase === 'late' ? TSL.storage(p.spheres, 'vec4', p.spheres.count).toReadOnly() : null;
    // Boxes ride in the copies' floats (their vec4s from COPY_BOX_FLOAT / 4).
    const copies: N = phase === 'late' && boxes ? TSL.storage(p.matrices, 'vec4', p.matrices.count).toReadOnly() : null;
    const depthAttr = pyramid?.storage() ?? null;
    const levels: N = depthAttr === null ? null : TSL.storage(depthAttr, 'float', depthAttr.count).toReadOnly();
    const scan = TSL.workgroupArray('uint', WORKGROUP);
    const { drawCount } = this;
    const { hiddenAt, stampNow } = this.lateCopies;
    const bounds = phase === 'late' ? this.boundsTests(levels, reversed, logarithmic, perspective) : null;
    const bind = (pyramidNow: DepthPyramid | null): void => {
      const now = this.pools;
      table.value = this.table;
      args.value = this.args;
      slots.value = now.slots;
      visible.value = now.visible;
      lists.value = now.lists;
      if (spheres !== null) spheres.value = now.spheres;
      if (copies !== null) copies.value = now.matrices;
      const depth = pyramidNow?.storage() ?? null;
      if (levels !== null && depth !== null) levels.value = depth;
    };
    const node = TSL.Fn(() => {
      const d = TSL.workgroupId.x.add(TSL.workgroupId.y.mul(DISPATCH_ROW));
      const lid = TSL.localId.x;
      // Uniform for the whole workgroup (a uniform and a read-only table): the barriers below stay in uniform control flow.
      // A row sharing the list of the row before it, or one only shadow cameras draw, has no list to compact.
      const rowFlags = table.element(TSL.min(d, drawCount.max(1).sub(1)).mul(TABLE_STRIDE).add(3));
      TSL.If(d.lessThan(drawCount).and(rowFlags.bitAnd(FLAG_SHARER | FLAG_OTHER_ONLY).equal(0)), () => {
        const row = d.mul(TABLE_STRIDE);
        const base = table.element(row).toVar();
        const cap = table.element(row.add(2)).toVar();
        const flags = table.element(row.add(3)).toVar();
        // A copy set's row: its count in view was written into the row by the copies' selection (rows pass).
        const n = table.element(row.add(1)).toVar();
        const spheresAt = table.element(row.add(ROW_COPIES)).toVar();
        const sharers = table.element(row.add(ROW_SHARERS)).toVar();
        const firstPass = flags.bitAnd(FLAG_FIRST_PASS).notEqual(0);
        const fresh = flags.bitAnd(FLAG_FRESH).notEqual(0);
        const whole = flags.bitAnd(FLAG_WHOLE).notEqual(0);
        const boxed = flags.bitAnd(FLAG_BOX).notEqual(0);
        const farRow = farDepth ? flags.bitAnd(FLAG_FAR_DEPTH).notEqual(0) : null;
        const out = phase === 'early' ? base.mul(2).add(1).toVar() : base.mul(2).add(1).add(cap).toVar();
        // The pass the vertex stages read their list for (one write a dispatch; nothing in it reads the flag).
        TSL.If(d.equal(0).and(lid.equal(0)), () => {
          lists.element(TSL.uint(0)).assign(TSL.uint(phase === 'early' ? 0 : 1));
        });
        const running = TSL.uint(0).toVar();
        TSL.Loop({ start: TSL.uint(0), end: n, type: 'uint', condition: '<', update: WORKGROUP, name: 'chunk' }, ({ chunk }: { chunk: N }) => {
          const place = chunk.add(lid);
          const flag = TSL.uint(0).toVar();
          TSL.If(place.lessThan(n), () => {
            const slot = slots.element(base.add(place)).toVar();
            // Left out of the first pass only when tested hidden in the frame it hides (keptHidden in the rule).
            const kept = visible.element(base.add(slot)).toVar();
            const hidden = kept.notEqual(KEPT_VISIBLE).and(kept.equal(hiddenAt).or(hiddenAt.equal(HIDDEN_ANY)));
            const was = firstPass.and(fresh.or(hidden.not()));
            if (phase === 'early') flag.assign(TSL.select(was, TSL.uint(1), TSL.uint(0)));
            else {
              const now = TSL.bool(true).toVar();
              // Bounds not wholly on the screen keep no stamp: what of them a turn brings in was never tested (drawn first).
              const off = TSL.bool(false).toVar();
              if (boxes) {
                TSL.If(boxed, () => {
                  const v = spheresAt.add(slot).mul(COPY_FLOATS / 4).add(COPY_BOX_FLOAT / 4);
                  now.assign(bounds!.box(copies.element(v).xyz, copies.element(v.add(1)).xyz, farRow, off));
                }).Else(() => {
                  now.assign(bounds!.sphere(spheres.element(spheresAt.add(slot)), off));
                });
              } else now.assign(bounds!.sphere(spheres.element(spheresAt.add(slot)), off));
              visible.element(base.add(slot)).assign(TSL.select(now.or(off), TSL.uint(KEPT_VISIBLE), stampNow));
              flag.assign(TSL.select(now.and(was.not()), TSL.uint(1), TSL.uint(0)));
              // A draw tested whole is never drawn indirect by the first pass: its answer is kept there for the read-back.
              TSL.If(whole, () => {
                args.element(d.mul(ARGS_STRIDE).add(1)).assign(TSL.select(now, TSL.uint(1), TSL.uint(0)));
              });
            }
          });
          // An inclusive sum over the workgroup: each flagged copy's place in the list, in order.
          scan.element(lid).assign(flag);
          TSL.workgroupBarrier();
          for (let off = 1; off < WORKGROUP; off *= 2) {
            const v = TSL.select(lid.greaterThanEqual(off), scan.element(TSL.max(lid, TSL.uint(off)).sub(off)), TSL.uint(0)).toVar();
            TSL.workgroupBarrier();
            scan.element(lid).addAssign(v);
            TSL.workgroupBarrier();
          }
          TSL.If(flag.notEqual(0), () => {
            lists.element(out.add(running).add(scan.element(lid)).sub(1)).assign(place);
          });
          running.addAssign(scan.element(TSL.uint(WORKGROUP - 1)));
          // Every thread read the sum before the next copies overwrite it.
          TSL.workgroupBarrier();
        });
        TSL.If(lid.equal(0), () => {
          // Its own arguments, then those of the rows that share its list (each with its own mesh's count, base vertex and first instance).
          TSL.Loop({ start: TSL.uint(0), end: sharers.add(1), type: 'uint', condition: '<', name: 'j' }, ({ j }: { j: N }) => {
            const own = d.add(j).toVar();
            const ownRow = own.mul(TABLE_STRIDE).toVar();
            const ownCap = table.element(ownRow.add(2)).toVar();
            const ownFlags = table.element(ownRow.add(3)).toVar();
            const ownNonIndexed = ownFlags.bitAnd(FLAG_NON_INDEXED).notEqual(0);
            const ownBaseVertex = table.element(ownRow.add(ROW_BASE_VERTEX)).toVar();
            const ownFirstInstance = table.element(ownRow.add(ROW_FIRST_INSTANCE)).toVar();
            const a = own.mul(ARGS_STRIDE).add(phase === 'early' ? 0 : ARGS_PASS).toVar();
            args.element(a).assign(table.element(ownRow.add(4)));
            args.element(a.add(1)).assign(TSL.min(running, ownCap));
            args.element(a.add(2)).assign(table.element(ownRow.add(5)));
            args.element(a.add(3)).assign(TSL.select(ownNonIndexed, ownFirstInstance, ownBaseVertex));
            args.element(a.add(4)).assign(TSL.select(ownNonIndexed, TSL.uint(0), ownFirstInstance));
          });
        });
      });
    })().compute([1, 1, 1], [WORKGROUP]);
    return { node, bind };
  }

  /** Whether a world sphere (vec4: centre, radius) or box (min, max) may show a pixel against the pyramid (the rule's `sphereMayShow` and `boxMayShow`, in TSL). */
  private boundsTests(levels: N, reversed: boolean, logarithmic: boolean, perspective: boolean): { sphere(s: N, off: N): N; box(lo: N, hi: N, farRow: N | null, off: N): N } {
    const { viewMatrix } = this;
    const { travel } = this.lateCopies;
    const rect = this.rectTest(levels, reversed, logarithmic, perspective);
    return {
      sphere: (s: N, off: N): N => {
        const vc = viewMatrix.mul(TSL.vec4(s.xyz, 1)).xyz.toVar();
        // Grown by the eye's travel since the last frame: the answer kept for the next frame leans to drawn.
        const r = s.w.add(travel);
        const corners: N[] = [];
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) corners.push(vc.add(TSL.vec3(sx, sy, sz).mul(r)));
        return rect(corners, vc.z.add(r), null, off);
      },
      box: (lo: N, hi: N, farRow: N | null, off: N): N => {
        const corners: N[] = [];
        for (const x of [lo.x, hi.x]) for (const y of [lo.y, hi.y]) for (const z of [lo.z, hi.z]) corners.push(viewMatrix.mul(TSL.vec4(x, y, z, 1)).xyz.toVar());
        let nearest: N = corners[0]!.z;
        for (const c of corners.slice(1)) nearest = TSL.max(nearest, c.z);
        return rect(corners, nearest, farRow, off);
      },
    };
  }

  /**
   * The rule's `rectMayShow` in TSL: `corners` (view space) bound what may be drawn, `nearest` is the view-space z of
   * its nearest point; `off` is set when the bounds do not lie wholly on the screen (off it, or across its edge).
   */
  private rectTest(levels: N, reversed: boolean, logarithmic: boolean, perspective: boolean): (corners: N[], nearest: N, farRow: N | null, off: N) => N {
    const { projection, near, far } = this;
    const { width: W, height: H, levels: levelCount } = this.source;
    const farther = reversed ? (a: N, b: N) => TSL.min(a, b) : (a: N, b: N) => TSL.max(a, b);
    return (corners: N[], nearest: N, farRow: N | null, off: N): N => {
      const show = TSL.bool(true).toVar();
      const nearZ = TSL.float(nearest).add(HIDDEN_NEAR_MARGIN_M).sub(TSL.float(nearest).mul(HIDDEN_NEAR_MARGIN_SHARE)).toVar();
      // Bounds reaching the near plane are kept; else every corner is ahead of the camera.
      TSL.If(nearZ.negate().greaterThan(near), () => {
        const x0 = TSL.float(1e9).toVar();
        const x1 = TSL.float(-1e9).toVar();
        const y0 = TSL.float(1e9).toVar();
        const y1 = TSL.float(-1e9).toVar();
        for (const v of corners) {
          const c = projection.mul(TSL.vec4(v, 1));
          const ndc = c.xy.div(c.w);
          x0.assign(TSL.min(x0, ndc.x));
          x1.assign(TSL.max(x1, ndc.x));
          y0.assign(TSL.min(y0, ndc.y));
          y1.assign(TSL.max(y1, ndc.y));
        }
        // Every corner is ahead of the near plane here, so a projection wholly off the screen is outside the frustum.
        const inside = x1.greaterThanEqual(-1).and(x0.lessThanEqual(1)).and(y1.greaterThanEqual(-1)).and(y0.lessThanEqual(1));
        const fw = TSL.float(W);
        const fh = TSL.float(H);
        const px = (v: N, size: N, f: N): N => TSL.min(TSL.uint(TSL.floor(TSL.clamp(v, 0, 1).mul(f))), size.sub(1));
        const px0 = px(x0.mul(0.5).add(0.5), W, fw).toVar();
        const px1 = px(x1.mul(0.5).add(0.5), W, fw).toVar();
        // Screen rows run down: the top of the box is the smallest row.
        const py0 = px(TSL.float(0.5).sub(y1.mul(0.5)), H, fh).toVar();
        const py1 = px(TSL.float(0.5).sub(y0.mul(0.5)), H, fh).toVar();
        const span = TSL.max(px1.sub(px0), py1.sub(py0));
        const l = TSL.select(span.greaterThan(0), TSL.uint(TSL.max(TSL.ceil(TSL.log2(TSL.float(span.add(1)))).sub(2), 0)), TSL.uint(0)).toVar();
        TSL.If(px1.shiftRight(l.add(1)).sub(px0.shiftRight(l.add(1))).greaterThan(1).or(py1.shiftRight(l.add(1)).sub(py0.shiftRight(l.add(1))).greaterThan(1)), () => {
          l.addAssign(1);
        });
        l.assign(TSL.min(l, levelCount.sub(1)));
        // The level's place in the buffer: each level half the last, rounded up.
        const offset = TSL.uint(0).toVar();
        const lw = W.add(1).div(2).toVar();
        const lh = H.add(1).div(2).toVar();
        TSL.Loop({ start: TSL.uint(0), end: l, type: 'uint', condition: '<', name: 'k' }, () => {
          offset.addAssign(lw.mul(lh));
          lw.assign(lw.add(1).div(2));
          lh.assign(lh.add(1).div(2));
        });
        const tx0 = TSL.min(px0.shiftRight(l.add(1)), lw.sub(1));
        const tx1 = TSL.min(px1.shiftRight(l.add(1)), lw.sub(1));
        const ty0 = TSL.min(py0.shiftRight(l.add(1)), lh.sub(1));
        const ty1 = TSL.min(py1.shiftRight(l.add(1)), lh.sub(1));
        const at = (x: N, y: N): N => levels.element(offset.add(y.mul(lw)).add(x));
        const farthest = farther(farther(at(tx0, ty0), at(tx1, ty0)), farther(at(tx0, ty1), at(tx1, ty1)));
        const own = depthOfViewZNode(nearZ, near, far, { perspective, reversed, logarithmic });
        const depth = farRow === null ? own : TSL.select(farRow, farNdcDepthOf(nearZ, projection.element(2).z, projection.element(3).z, far), own);
        const hidden = reversed ? depth.lessThan(farthest.sub(HIDDEN_DEPTH_MARGIN)) : depth.greaterThan(farthest.add(HIDDEN_DEPTH_MARGIN));
        show.assign(hidden.not().and(inside));
        off.assign(x0.greaterThanEqual(-1).and(x1.lessThanEqual(1)).and(y0.greaterThanEqual(-1)).and(y1.lessThanEqual(1)).not());
      });
      return show;
    };
  }

  /**
   * The last frame's drawn counts and answers, read back from the GPU (one read at a time, into one buffer): the
   * diagnostics' counts, and each draw tested whole told whether it was seen.
   */
  private readBack(): void {
    // A first-pass row tested as spheres (a list's owner for copy sets): its late list is what `copies.late` counts.
    const rows: { whole: WholeRow | null; n: number; first: boolean; terrain: boolean; copy: boolean; owner: boolean; cover: boolean; late: boolean }[] = this.frameRows.map((d) =>
      d.whole === true ? { whole: d, n: 1, first: d.firstPass, terrain: false, copy: false, owner: false, cover: false, late: false } : d.copy === true ? { whole: null, n: 0, first: d.firstPass, terrain: false, copy: true, owner: d.owner && !d.otherOnly, cover: d.output.cover, late: d.firstPass && d.owner && !d.otherOnly } : { whole: null, n: d.n, first: d.firstPass, terrain: d.handle.mesh.userData[OCCLUDEE_KIND_KEY] === 'terrain', copy: false, owner: false, cover: false, late: d.firstPass && !d.box },
    );
    if (rows.length === 0) return;
    const args = this.args;
    const bytes = rows.length * ARGS_STRIDE * 4;
    this.readback ??= new ReadbackBuffer(this.rows * ARGS_STRIDE * 4);
    const target = this.readback;
    this.reading = true;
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
            const seen = a[i * ARGS_STRIDE + 1]! !== 0;
            whole.tested += 1;
            if (!r.first) {
              whole.second += 1;
              if (!seen) whole.culled += 1;
            }
            r.whole.answer(seen);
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

/**
 * A dispatch over the table, and the buffers it reads bound as they are now (a buffer made larger is swapped into the
 * program as it stands: building it again would hold up the frame the pools grew or the view was resized in).
 */
interface TableKernel {
  readonly node: N;
  bind(pyramid: DepthPyramid | null): void;
}

/** Whether `o` is drawn at all: it and every parent shown, up to a scene. */
function shownInScene(o: THREE.Object3D): boolean {
  for (let x: THREE.Object3D | null = o; x !== null; x = x.parent) {
    if (!x.visible) return false;
    if ((x as THREE.Scene).isScene === true) return true;
  }
  return false;
}

const scratchCopyRows: CopyRow[] = [];
const scratchExtraStatic: CopyRow[] = [];

/** The pools at `copies` and `places` (`from` itself when it holds that already; a half that holds enough is kept as it is). */
function makeOcclusionPools(copies: number, places: number, from: Pools | null): Pools {
  if (from !== null && from.copies === copies && from.places === places) return from;
  const attr = (a: Float32Array | Uint32Array, itemSize: number, name: string): StorageBufferAttribute => {
    const b = new StorageBufferAttribute(a, itemSize);
    b.name = `tl-occlusion-${name}`;
    return b;
  };
  // What the CPU wrote is kept; the GPU-only pools start again.
  const f32 = (was: StorageBufferAttribute | undefined, n: number): Float32Array => (was === undefined ? new Float32Array(n) : grownArray(was.array as Float32Array<ArrayBuffer>, n));
  const u32 = (was: StorageBufferAttribute | undefined, n: number): Uint32Array => (was === undefined ? new Uint32Array(n) : grownArray(was.array as Uint32Array<ArrayBuffer>, n));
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
