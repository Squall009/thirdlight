/**
 * How a stored copy set's draw reads its copies as a row of the culled-instance table (WebGPU; the table:
 * `occlusion-instances.ts`, the rows: `copy-rows.ts`, the per-draw table: `copy-draw-table.ts`). The selection pass
 * has already picked the copies the draw draws, so the vertex stage reads its row's entry from the shared per-draw
 * table (`draws`), then the copy at its place in the pass list (the pyramid's path) or in its list's order; no copy
 * is drawn as nothing.
 *
 * - On the `first-instance` path the vertex stage reads `rangeToRow[instance_index]` to find the row and subtracts
 *   `entry.rangeStart` from `instance_index` for its place in the list; zero per-row uniforms remain.
 * - On the `per-row` path (when the device lacks `indirect-first-instance` or row merging is disabled) the one
 *   per-object value is the row index, reading the exact same per-draw table.
 * - Mode and whether the pass reads its compacted list follow the pass, not the row.
 * - The view's draw reads its list's order (those in view), through the pass list on the pyramid's path.
 * - Another camera (a shadow map) reads every copy its list holds: the ones in view from the front, then the
 *   rest from the back of the list.
 * - A cached static shadow map reads every copy of the set in place order (its most detailed level's draws).
 *
 * A copy switching levels is drawn by both levels' draws for a moment: each keeps the complementary pixels of
 * one dither (`dither-fade.ts`), as far as the copy's fade has come. A copy partly gone (on its way in or out as a
 * whole, or near its end: the selection's share gone) keeps fewer pixels of the same dither, in the view only (a
 * shadow stays whole until the copy is listed nowhere).
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { RenderObjectRefreshType } from 'three';
import { NodeMaterial, StorageBufferAttribute, type NodeBuilder } from 'three/webgpu';

import {
  COPY_DRAW_STRIDE,
  DRAW_BEND,
  DRAW_CAP,
  DRAW_COLOR_B,
  DRAW_COLOR_G,
  DRAW_COLOR_R,
  DRAW_COPIES_FIRST,
  DRAW_LEVEL,
  DRAW_LIST_BASE,
  DRAW_LOCAL,
  DRAW_OUTPUT,
  DRAW_RANGE_START,
  DRAW_SHRINK_REACH,
  DRAW_STATE,
} from './copy-draw-table';
import { COPY_FADE_FULL, COPY_GONE_FULL } from './copy-rows-rule';
import { coverFadeSteps } from './cover-placement';
import { ditherThreshold } from './dither-fade';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { setCopyBend, setCopyRoot } from './node-materials';
import { addRefreshRule, watched, type NeedsRefresh } from './observer-refresh';
import { objectNumber } from './place-nodes';
import type { CopyRowBinding } from './occlusion-instances';
import type { CopyMergedPath } from './occlusion-instances-rule';
import { installProjectedDecalSteps, setCopyTintProvider } from './projected-decals';

const TSL: N = TSLTyped;

/** The marker attribute of a row draw's geometry: its program is its own (the source's position, never read under this name). */
export const COPY_ROWS_ATTRIBUTE = 'tlCopyRows';

/** `mesh.userData[COPY_ROW_KEY]`: what a row draw binds ({@link CopyRowDraw}). */
export const COPY_ROW_KEY = '__tlCopyRow';

/** `material.userData[COPY_ROW_TINT_KEY]`: white merged clone materials that read per-row RGB tint from the draw table. */
export const COPY_ROW_TINT_KEY = '__tlCopyRowTint';

/** `mesh.userData[COPY_MERGED_GROUP_KEY]`: the merged group owning a merged mesh. */
export const COPY_MERGED_GROUP_KEY = '__tlCopyMergedGroup';

/** Storage buffers read by a copy row's vertex stage. */
export interface CopyRowPools {
  readonly matrices: StorageBufferAttribute;
  readonly slots: StorageBufferAttribute;
  readonly lists: StorageBufferAttribute;
  readonly visible: StorageBufferAttribute;
  readonly counts: StorageBufferAttribute;
  readonly draws: StorageBufferAttribute;
  readonly rangeToRow: StorageBufferAttribute;
}

/** A row draw's metadata and table-buffer accessors. */
export interface CopyRowDraw {
  readonly binding: CopyRowBinding;
  /** The mesh's place in the model, and how readily the copies give way to subjects (mirrored into the per-draw table). */
  readonly local: THREE.Matrix4;
  readonly bend: number;
  /** Ground cover: its reach (m across the ground), where its copies have shrunk to nothing (absent: drawn at their size). */
  readonly shrinkReach?: number;
  /** Lookup path chosen for this row's table (defaults to the bound row's path or `first-instance`). */
  readonly mergedPath?: CopyMergedPath;
  /** The table's pools, counts and per-draw buffers it reads now (null: none yet). */
  pools(): CopyRowPools | null;
}

/** What a row's draw asks of the table that holds the row. */
export interface RowTable {
  readonly mergedPath?: CopyMergedPath;
  copyBuffers(): { readonly state: StorageBufferAttribute; readonly counts: StorageBufferAttribute; readonly draws: StorageBufferAttribute; readonly rangeToRow: StorageBufferAttribute };
}

/** A place of a row's draw no table fills yet. */
const NO_STORAGE = new StorageBufferAttribute(new Uint32Array(4), 1);

/**
 * The draw of one row of a set, a share or a cover, whose table is what `tableNow` says. There are hundreds, each asked by
 * every frame that draws it, so they are of one class: an object written out with a getter of its own shares its shape
 * with no other, and every read of one would be looked up by name.
 */
export class TableRowDraw implements CopyRowDraw {
  /** One object, refreshed in place: asked for every draw every frame. */
  private readonly now = { matrices: NO_STORAGE, slots: NO_STORAGE, lists: NO_STORAGE, visible: NO_STORAGE, counts: NO_STORAGE, draws: NO_STORAGE, rangeToRow: NO_STORAGE };

  constructor(
    readonly binding: CopyRowBinding,
    readonly local: THREE.Matrix4,
    readonly bend: number,
    private readonly tableNow: () => RowTable | null,
    readonly shrinkReach?: number,
  ) {}

  get mergedPath(): CopyMergedPath | undefined {
    return this.tableNow()?.mergedPath;
  }

  pools(): CopyRowPools | null {
    const table = this.tableNow();
    const { row } = this.binding;
    if (table === null || row === null) return null;
    const { now } = this;
    now.matrices = row.matrices;
    now.slots = row.slots;
    now.lists = row.lists;
    const extra = table.copyBuffers();
    now.visible = extra.state;
    now.counts = extra.counts;
    now.draws = extra.draws;
    now.rangeToRow = extra.rangeToRow;
    return now;
  }

  matchesPools(was: Bound): boolean {
    const table = this.tableNow();
    const { row } = this.binding;
    if (table === null || row === null) {
      return was.matrices === null && was.slots === null && was.lists === null && was.visible === null && was.counts === null && was.draws === null && was.rangeToRow === null;
    }
    const extra = table.copyBuffers();
    return (
      was.matrices === row.matrices &&
      was.slots === row.slots &&
      was.lists === row.lists &&
      was.visible === extra.state &&
      was.counts === extra.counts &&
      was.draws === extra.draws &&
      was.rangeToRow === extra.rangeToRow
    );
  }
}

const rowOf = (object: THREE.Object3D | null | undefined): CopyRowDraw | undefined => object?.userData[COPY_ROW_KEY] as CopyRowDraw | undefined;

const mergedPathOf = (builder: NodeBuilder | undefined): CopyMergedPath => {
  const obj = (builder as unknown as { object?: THREE.Object3D | null } | undefined)?.object;
  const d = rowOf(obj);
  return d?.mergedPath ?? d?.binding.row?.mergedPath ?? 'first-instance';
};

/** Whether a node build draws a row draw (its geometry carries the marker). */
export function buildDrawsCopyRows(builder: NodeBuilder): boolean {
  const g = (builder as unknown as { geometry?: THREE.BufferGeometry | null }).geometry;
  return g !== null && g !== undefined && typeof g.getAttribute === 'function' && g.getAttribute(COPY_ROWS_ATTRIBUTE) !== undefined;
}

const NO_VEC4 = new StorageBufferAttribute(new Float32Array(4), 4);
const NO_UINT = new StorageBufferAttribute(new Uint32Array(4), 1);
const NO_SLOTS = new StorageBufferAttribute(new Uint32Array(4), 1);
const NO_LISTS = new StorageBufferAttribute(new Uint32Array(4), 1);
const NO_COUNTS = new StorageBufferAttribute(new Uint32Array(4), 1);
const NO_DRAWS = new StorageBufferAttribute(new Uint32Array(COPY_DRAW_STRIDE), 1);
const NO_RANGE = new StorageBufferAttribute(new Uint32Array(4), 1);
const rMatrices: N = TSL.storage(NO_VEC4, 'vec4', 1).toReadOnly();
const rSlots: N = TSL.storage(NO_SLOTS, 'uint', 1).toReadOnly();
const rLists: N = TSL.storage(NO_LISTS, 'uint', 1).toReadOnly();
const rState: N = TSL.storage(NO_UINT, 'uint', 1).toReadOnly();
const rCounts: N = TSL.storage(NO_COUNTS, 'uint', 1).toReadOnly();
const rDraws: N = TSL.storage(NO_DRAWS, 'uint', 1).toReadOnly();
const rRangeToRow: N = TSL.storage(NO_RANGE, 'uint', 1).toReadOnly();

/** Pass-level mode (0: view, 1: static, 2: other cameras), binding the table's storage buffers on the way. */
const uMode: N = TSL.uniform(0, 'uint').onObjectUpdate(({ object }: { object: THREE.Object3D }) => {
  const d = rowOf(object);
  const p = d?.pools() ?? null;
  rMatrices.value = p?.matrices ?? NO_VEC4;
  rSlots.value = p?.slots ?? NO_SLOTS;
  rLists.value = p?.lists ?? NO_LISTS;
  rState.value = p?.visible ?? NO_UINT;
  rCounts.value = p?.counts ?? NO_COUNTS;
  rDraws.value = p?.draws ?? NO_DRAWS;
  rRangeToRow.value = p?.rangeToRow ?? NO_RANGE;
  return d?.binding.mode ?? 0;
});
/** Pass-level flag: whether the pass reads its compacted list (1) or the list order directly (0). */
const uUseList: N = objectNumber(0, 'uint', (object) => {
  const d = rowOf(object);
  return d !== undefined && d.binding.list > 0 ? 1 : 0;
});
/** Single per-object value used only on the `per-row` path (the row's slot in the per-draw table). */
const uRow: N = TSL.uniform(0, 'uint').onObjectUpdate(({ object }: { object: THREE.Object3D }) => {
  const d = rowOf(object);
  return Math.max(0, d?.binding.row?.tableIndex ?? 0);
});

/**
 * The scale a copy placed at `pos` (the draw's own space) is drawn at: ground cover shrinks over the same end band its
 * share of copies thins over (`coverFadeSteps`), so a clump left near the reach is small, never full sized at the line.
 * In the view only: a shadow camera's distance is not the view's, and a shadow stays whole as the copy's dither does.
 */
function shrinkOf(pos: N, shrinkReach: N): N {
  const world = TSL.modelWorldMatrix.mul(TSL.vec4(pos, 1)).xyz;
  const k = coverFadeSteps(TSL_SCALAR_OPS, TSL.length(world.xz.sub(TSL.cameraPosition.xz)), shrinkReach);
  return TSL.select(uMode.equal(0).and(shrinkReach.greaterThan(0)), k, TSL.float(1));
}

/**
 * This instance's copy (vertex stage): its row entry read from the shared per-draw table, its slot in the set,
 * its four vec4s, its fade toward this draw's level (x: share, y: +1 keep at or past it, -1 below it; z: share
 * gone), and its per-row local matrix, bend and shrink reach.
 */
function rowNodes(builder?: NodeBuilder): { slot: N; v: N[]; fade: N; local: N; bend: N; shrinkReach: N } {
  const useRange = mergedPathOf(builder) === 'first-instance';
  const rowIdx = (useRange ? rRangeToRow.element(TSL.instanceIndex) : uRow).toVar();
  const entryBase = rowIdx.mul(COPY_DRAW_STRIDE).toVar();
  const dU = (off: number): N => rDraws.element(entryBase.add(off));
  const dF = (off: number): N => TSL.uintBitsToFloat(rDraws.element(entryBase.add(off)));

  const listBase = dU(DRAW_LIST_BASE).toVar();
  const cap = dU(DRAW_CAP).toVar();
  const copies = dU(DRAW_COPIES_FIRST).toVar();
  const stateAt = dU(DRAW_STATE).toVar();
  const output = dU(DRAW_OUTPUT).toVar();
  const rowLevel = dU(DRAW_LEVEL).toVar();
  const rangeStart = dU(DRAW_RANGE_START).toVar();
  const bend = dF(DRAW_BEND).toVar();
  const shrinkReach = dF(DRAW_SHRINK_REACH).toVar();
  const local = TSL.mat4(...Array.from({ length: 16 }, (_, k) => dF(DRAW_LOCAL + k))).toVar();

  const i = (useRange ? TSL.instanceIndex.sub(rangeStart) : TSL.instanceIndex).toVar();
  const front = rCounts.element(output.mul(2));
  // The other cameras' place: those in view from the front, then the rest from the list's back.
  const other = TSL.select(i.lessThan(front), i, cap.sub(1).sub(i.sub(front)));
  const listed = rLists.element(TSL.uint(1).add(listBase.mul(2)).add(rLists.element(TSL.uint(0)).mul(cap)).add(i));
  const place = TSL.select(uUseList.greaterThan(0), listed, TSL.select(uMode.equal(2), other, i));
  const slot = TSL.select(uMode.equal(1), i, rSlots.element(listBase.add(place))).toVar();
  const at = copies.add(slot).mul(4);
  const v = [0, 1, 2, 3].map((k) => rMatrices.element(at.add(k)).toVar());
  const state = rState.element(stateAt.add(slot)).toVar();
  const level = state.bitAnd(0x1f);
  const left = state.shiftRight(5).bitAnd(0x1f);
  const gone = TSL.select(uMode.equal(0), TSL.float(state.shiftRight(10).bitAnd(0x3f)).div(COPY_GONE_FULL), TSL.float(0));
  const done = TSL.float(1).sub(TSL.float(state.shiftRight(16)).div(COPY_FADE_FULL));
  const fading = uMode.equal(0).and(rowLevel.greaterThan(0)).and(left.notEqual(0)).and(left.notEqual(level));
  // Coming in (this draw's level is the copy's): keep below the share; going out (the level it left): keep at or past it.
  const fade = TSL.select(fading.and(level.equal(rowLevel)), TSL.vec2(done, -1), TSL.select(fading.and(left.equal(rowLevel)), TSL.vec2(done, 1), TSL.vec2(0, 1)));
  return { slot, v, fade: TSL.vec3(fade, gone), local, bend, shrinkReach };
}

/** Per-row linear RGB tint varying for white merged clone copy-row colour draws (null on shadows, unmerged rows, `per-row`, and other meshes). */
function copyRowTintNode(builder: NodeBuilder): N | null {
  if (!buildDrawsCopyRows(builder)) return null;
  if (mergedPathOf(builder) !== 'first-instance') return null;
  const mat = (builder as unknown as { material?: { isShadowPassMaterial?: boolean; userData?: Record<string, unknown> } | null }).material;
  if (mat?.isShadowPassMaterial === true || mat?.userData?.[COPY_ROW_TINT_KEY] !== true) return null;
  const obj = (builder as unknown as { object?: THREE.Object3D | null }).object;
  if (rowOf(obj) === undefined) return null;
  const rowIdx = rRangeToRow.element(TSL.instanceIndex).toVar();
  const entryBase = rowIdx.mul(COPY_DRAW_STRIDE).toVar();
  const dF = (off: number): N => TSL.uintBitsToFloat(rDraws.element(entryBase.add(off)));
  return TSL.varying(TSL.vec3(dF(DRAW_COLOR_R), dF(DRAW_COLOR_G), dF(DRAW_COLOR_B)), 'tlCopyTint');
}

/** `v` turned by unit quaternion `q`. */
const rotate = (q: N, v: N): N => {
  const t = TSL.cross(q.xyz, v).mul(2);
  return v.add(t.mul(q.w)).add(TSL.cross(q.xyz, t));
};

/** A scale safe to divide by (a copy shrunk to nothing draws nothing anyway). */
const safeScale = (s: N): N => TSL.select(TSL.abs(s).lessThan(1e-6), TSL.vec3(1), s);

/** How far a copy's fade has come and how much of it is gone (`rowNodes`), handed from its placement to its pixels. */
const rowFade: N = TSL.varyingProperty('vec3', 'tlCopyFade');

/** Whether a material's draws leave out the pixels a fading copy does not keep: the view's, never a shadow pass's (a shadow stays whole). */
const dropsFaded = (m: THREE.Material): boolean => (m as { isShadowPassMaterial?: boolean }).isShadowPassMaterial !== true && m.colorWrite !== false;

/** The placement every row draw shares (cover-gpu.ts's placement hook applies it). */
export const rowsPlacement = {
  place: TSL.Fn((builder: NodeBuilder) => {
    const c = rowNodes(builder);
    const pos = c.v[0]!.xyz;
    const quat = c.v[1]!;
    const scale = c.v[2]!.xyz.mul(shrinkOf(pos, c.shrinkReach)).toVar();
    const point = (p: N): N => rotate(quat, c.local.mul(TSL.vec4(p, 1)).xyz.mul(scale)).add(pos);
    setCopyRoot(builder, pos, point);
    setCopyBend(builder, c.bend);
    if (dropsFaded(builder.material!)) rowFade.assign(c.fade);
    TSL.positionLocal.assign(point(TSL.positionLocal));
    const b = builder as unknown as { needsPreviousData?: () => boolean; hasGeometryAttribute?: (name: string) => boolean };
    // Velocity passes: the copies stand still (their previous place is this one).
    if (b.needsPreviousData?.() === true) TSL.positionPrevious.assign(point(TSL.positionPrevious));
    if (b.hasGeometryAttribute?.('normal') !== false) TSL.normalLocal.assign(TSL.normalize(rotate(quat, TSL.normalize(c.local.mul(TSL.vec4(TSL.normalLocal, 0)).xyz).div(safeScale(scale)))));
    // A normal map's own frame turns with the copy (its scale without the shrink: a copy shrunk to nothing draws nothing).
    if (b.hasGeometryAttribute?.('tangent') === true) TSL.tangentLocal.assign(rotate(quat, c.local.mul(TSL.vec4(TSL.tangentLocal, 0)).xyz.mul(c.v[2]!.xyz)));
  }, 'void') as unknown as () => void,
};

/** Column `i` of a row draw's copy's matrix as instance columns hold it (column 0's w: the paint slot). */
export function rowsColumn(i: number, builder?: NodeBuilder): N {
  const c = rowNodes(builder);
  const quat = c.v[1]!;
  const scale = c.v[2]!;
  if (i === 3) return TSL.vec4(c.v[0]!.xyz, 1);
  const axis = i === 0 ? TSL.vec3(scale.x, 0, 0) : i === 1 ? TSL.vec3(0, scale.y, 0) : TSL.vec3(0, 0, scale.z);
  return TSL.vec4(rotate(quat, axis), i === 0 ? scale.w : TSL.float(0));
}

/**
 * A row draw's copy's slot in its set (its identity for a material's per-copy variation): a shared draw's slot less
 * its set's first slot in the share's lists, which its copy's last float carries (1 + that slot; 1 in a set's own).
 */
export function rowsIndex(builder?: NodeBuilder): N {
  const c = rowNodes(builder);
  return c.slot.sub(TSL.uint(c.v[3]!.w.sub(1)));
}

/** What a row draw's render object last bound (buffers by identity, pass flags, and tableIndex on `per-row`). */
interface Bound {
  matrices: unknown;
  slots: unknown;
  lists: unknown;
  visible: unknown;
  counts: unknown;
  draws: unknown;
  rangeToRow: unknown;
  useList: boolean;
  mode: number;
  tableIndex: number;
}
const seen = new WeakMap<object, Bound>();

type RowDraw = NonNullable<ReturnType<typeof rowOf>>;

/** The row index a draw's program reads. Merged group draws never depend on a single member row: only bound buffer identities and pass flags matter. */
function rowIndexOf(object: THREE.Object3D, d: RowDraw): number {
  if (object.userData[COPY_MERGED_GROUP_KEY] !== undefined) return -1;
  const path = d.mergedPath ?? d.binding.row?.mergedPath ?? 'first-instance';
  return path === 'per-row' ? (d.binding.row?.tableIndex ?? -1) : -1;
}

function takeRow(object: THREE.Object3D, d: RowDraw): Bound {
  const p = d.pools();
  return {
    matrices: p?.matrices ?? null,
    slots: p?.slots ?? null,
    lists: p?.lists ?? null,
    visible: p?.visible ?? null,
    counts: p?.counts ?? null,
    draws: p?.draws ?? null,
    rangeToRow: p?.rangeToRow ?? null,
    useList: d.binding.list > 0,
    mode: d.binding.mode,
    tableIndex: rowIndexOf(object, d),
  };
}

function bindsAsRow(was: Bound, object: THREE.Object3D, d: RowDraw): boolean {
  if (was.mode !== d.binding.mode || was.useList !== d.binding.list > 0 || was.tableIndex !== rowIndexOf(object, d)) return false;
  if (d instanceof TableRowDraw) return d.matchesPools(was);
  const p = d.pools();
  if (p === null) {
    return was.matrices === null && was.slots === null && was.lists === null && was.visible === null && was.counts === null && was.draws === null && was.rangeToRow === null;
  }
  return (
    was.matrices === p.matrices &&
    was.slots === p.slots &&
    was.lists === p.lists &&
    was.visible === p.visible &&
    was.counts === p.counts &&
    was.draws === p.draws &&
    was.rangeToRow === p.rangeToRow
  );
}

/** A full refresh whenever a bound buffer identity, pass flag, or (on `per-row`) row index changed. */
function refreshOnRowChange(base: NeedsRefresh): NeedsRefresh {
  const refreshed: NeedsRefresh = (renderObject, frame) => {
    const refresh = base(renderObject, frame);
    const { object } = renderObject;
    const d = rowOf(object);
    if (d === undefined) return refresh;
    const was = seen.get(renderObject);
    if (was !== undefined && bindsAsRow(was, object, d)) return refresh;
    seen.set(renderObject, takeRow(object, d));
    return RenderObjectRefreshType.FULL;
  };
  return watched(refreshed, {
    own: ({ object }) => {
      const ud = object.userData;
      const d = ud[COPY_ROW_KEY] as CopyRowDraw | undefined;
      if (d === undefined) return () => ud[COPY_ROW_KEY] === undefined;
      const was = takeRow(object, d);
      return () => {
        const now = ud[COPY_ROW_KEY] as CopyRowDraw | undefined;
        return now !== undefined && bindsAsRow(was, object, now);
      };
    },
  });
}

let installed = false;

/** Teach the node materials to fade and refresh row draws (idempotent; the placement hook is cover-gpu.ts's). */
export function installCopyRows(): void {
  if (installed) return;
  installed = true;
  installProjectedDecalSteps();
  setCopyTintProvider(copyRowTintNode);
  const proto = NodeMaterial.prototype as unknown as { setupDiffuseColor(builder: NodeBuilder): unknown };
  const diffuse = proto.setupDiffuseColor;
  proto.setupDiffuseColor = function setupDiffuseColorWithCopyFade(this: THREE.Material, builder): unknown {
    if (buildDrawsCopyRows(builder) && dropsFaded(this)) {
      // The level's cross-fade and the share gone on one dither: a pixel the copy keeps keeps both.
      const level = TSL.select(rowFade.y.greaterThan(0), ditherThreshold.greaterThanEqual(rowFade.x), ditherThreshold.lessThan(rowFade.x));
      level.and(ditherThreshold.greaterThanEqual(rowFade.z)).not().discard();
    }
    return diffuse.call(this, builder);
  };
  addRefreshRule('copy-rows', (needs, builder) => (buildDrawsCopyRows(builder as unknown as NodeBuilder) ? refreshOnRowChange(needs) : null));
}
