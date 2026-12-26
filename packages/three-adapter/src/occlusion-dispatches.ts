/**
 * The compute dispatches over the culled-instance table (occlusion-instances.ts): the one before the first pass, which
 * compacts each draw's first list, and the one after the depth pyramid, which tests what the rows bound against it,
 * writes the second lists and keeps the answers for the next frame. The table's layout, which they and the page's
 * writer share, is here with them.
 *
 * One is built for what its code is (the depth's direction and mapping, the camera's kind, whether any row is tested
 * as boxes or in the far draws' depth); the buffers it reads are bound. Their programs are built beside the frames:
 * {@link CullDispatches.ready} says whether a frame can run those its rows take.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import type { IndirectStorageBufferAttribute, StorageBufferAttribute, WebGPURenderer } from 'three/webgpu';

import { dropPass, passReady } from './compute-passes';
import type { SelectTableLayout } from './copy-rows-select';
import type { N } from './effects-tsl';
import { farNdcDepthOf } from './far-depth';
import { COPY_BOX_FLOAT, COPY_FLOATS, HIDDEN_ANY, HIDDEN_DEPTH_MARGIN, HIDDEN_NEAR_MARGIN_M, HIDDEN_NEAR_MARGIN_SHARE, KEPT_VISIBLE } from './occlusion-instances-rule';
import type { LateCopiesFrame } from './occlusion-late';
import { depthOfViewZNode, type DepthPyramid } from './occlusion-pyramid';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;

/** Threads of a draw's workgroup (its copies are compacted this many at a time). */
const WORKGROUP = 64;
/** Workgroups a dispatch row holds (WebGPU's guaranteed largest dispatch side): draws past it go to the next row. */
const DISPATCH_ROW = 65535;
/**
 * u32 a draw's row of the table holds: range start, copies tested, capacity, flags, vertex or index count, first
 * vertex or index of its own geometry, where its copies' floats and spheres are, the list a
 * copy set's selection fills (its counts' index), the rows after it that share its list, its geometry's base vertex in
 * its geometry pool (0: in none), its first instance, and its first vertex or index in that pool.
 */
export const TABLE_STRIDE = 12;
export const ROW_COPIES = 6;
export const ROW_OUTPUT = 7;
export const ROW_SHARERS = 8;
export const ROW_POOLED_BASE_VERTEX = 9;
export const ROW_FIRST_INSTANCE = 10;
export const ROW_POOLED_FIRST = 11;
/**
 * u32 a draw's indirect arguments take: two passes of five (indexed: count, instances, first, base vertex, first
 * instance), then the other cameras' five (a copy set's rows: every copy its list holds), as the draw's own mesh draws
 * them from its own buffers; then the same fifteen from its geometry pool's buffers, which only the merged group its
 * row is in draws (copy-merged-draws.ts).
 */
export const ARGS_STRIDE = 30;
export const ARGS_PASS = 5;
export const ARGS_OTHER = 10;
export const ARGS_POOLED = 15;
/**
 * Table flags: the first pass draws the draw; its range is new (no visibility kept); a draw tested whole
 * (occlusion-whole.ts); its copies tested as their boxes (in their pool floats from `COPY_BOX_FLOAT`).
 */
export const FLAG_FIRST_PASS = 1;
export const FLAG_FRESH = 2;
export const FLAG_WHOLE = 4;
export const FLAG_BOX = 8;
/** Its copies' boxes are tested in the far draws' depth mapping (far-depth.ts). */
export const FLAG_FAR_DEPTH = 16;
/**
 * A copy set's row (copy-rows.ts): its copies tested are its list's count in view, written by the copies' selection
 * pass; a row sharing the list of the row before it (its arguments written by that one); a row only shadow
 * cameras draw (no list to compact).
 */
export const FLAG_SELECTED = 32;
export const FLAG_SHARER = 64;
export const FLAG_OTHER_ONLY = 128;
export const FLAG_NON_INDEXED = 256;

/** The layout above as the stored copies' selection takes it (copy-rows-select.ts), which writes its rows' counts and arguments. */
export const COPY_ROWS_LAYOUT: SelectTableLayout = {
  stride: TABLE_STRIDE,
  argsStride: ARGS_STRIDE,
  argsOther: ARGS_OTHER,
  argsPooled: ARGS_POOLED,
  flagSelected: FLAG_SELECTED,
  flagNonIndexed: FLAG_NON_INDEXED,
  outputField: ROW_OUTPUT,
  pooledBaseVertexField: ROW_POOLED_BASE_VERTEX,
  firstInstanceField: ROW_FIRST_INSTANCE,
  pooledFirstField: ROW_POOLED_FIRST,
};

/** The pools: the copies' own floats (`matrices`, `spheres`) in one space, their lists and state in another. */
export interface CullPools {
  readonly copies: number;
  readonly places: number;
  readonly matrices: StorageBufferAttribute;
  readonly spheres: StorageBufferAttribute;
  readonly slots: StorageBufferAttribute;
  readonly visible: StorageBufferAttribute;
  readonly lists: StorageBufferAttribute;
}

/** What a row draws, for {@link writeRowArgs}: the same count, copies and first instance from its own buffers and from its pool's. */
export interface RowArgs {
  readonly count: N;
  readonly instances: N;
  readonly first: N;
  readonly pooledFirst: N;
  readonly pooledBaseVertex: N;
  readonly firstInstance: N;
  readonly nonIndexed: N;
}

/**
 * A row's five words of indirect arguments from word `at` of `args`, as its own mesh draws it, and `pooled` words on
 * as its merged group does. Without an index there is no base vertex: the first instance stands in its place.
 */
export function writeRowArgs(args: N, at: N, pooled: number, r: RowArgs): void {
  for (const [set, first, baseVertex] of [[0, r.first, TSL.uint(0)], [pooled, r.pooledFirst, r.pooledBaseVertex]] as const) {
    args.element(at.add(set)).assign(r.count);
    args.element(at.add(set + 1)).assign(r.instances);
    args.element(at.add(set + 2)).assign(first);
    args.element(at.add(set + 3)).assign(TSL.select(r.nonIndexed, r.firstInstance, baseVertex));
    args.element(at.add(set + 4)).assign(TSL.select(r.nonIndexed, TSL.uint(0), r.firstInstance));
  }
}

/** What the dispatches read and write, as it is now (each made anew as it grows). */
export interface CullBuffers {
  readonly table: StorageBufferAttribute;
  readonly args: IndirectStorageBufferAttribute;
  readonly pools: CullPools;
}

/** What a frame's rows take of the dispatches: a first list, the box test, the far draws' depth mapping. */
export interface RowTests {
  readonly first: boolean;
  readonly boxes: boolean;
  readonly farDepth: boolean;
}

/**
 * A dispatch over the table, and the buffers it reads bound as they are now (a buffer made larger is swapped into the
 * program as it stands: building it again would hold up the frame the pools grew or the view was resized in).
 */
interface TableKernel {
  readonly node: N;
  bind(pyramid: DepthPyramid | null): void;
}

/** A dispatch after the pyramid: the depth and camera it is built for, the tests it makes, and whether it ran before. */
interface LateKernel extends TableKernel {
  readonly kind: string;
  readonly boxes: boolean;
  readonly farDepth: boolean;
  ran: boolean;
}

export class CullDispatches {
  private readonly drawCount = TSL.uniform(0, 'uint');
  private readonly viewMatrix = TSL.uniform(new THREE.Matrix4());
  private readonly projection = TSL.uniform(new THREE.Matrix4());
  private readonly near = TSL.uniform(0.1);
  private readonly far = TSL.uniform(1000);
  private readonly source = { width: TSL.uniform(1, 'uint'), height: TSL.uniform(1, 'uint'), levels: TSL.uniform(1, 'uint') };
  private early: TableKernel | null = null;
  /** The pyramid's dispatches by what they are built for (a frame with no boxes to test runs the lighter one), and this frame's (null: none). */
  private readonly lates = new Map<string, LateKernel>();
  private late: LateKernel | null = null;

  constructor(
    private readonly renderer: WebGPURenderer,
    private readonly from: CullBuffers,
    private readonly stamps: Pick<LateCopiesFrame, 'hiddenAt' | 'stampNow' | 'travel'>,
  ) {}

  /** Rows the table holds this frame (a workgroup each). */
  set rows(n: number) {
    this.drawCount.value = n;
  }

  /** Whether the programs the frame's rows take are there; those that are not are being built. */
  ready(pyramid: DepthPyramid, camera: THREE.Camera, tests: RowTests): boolean {
    if (pyramid.storage() === null) return false;
    const early = !tests.first || passReady(this.renderer, this.earlyKernel().node);
    this.late = this.lateFor(pyramid, camera, tests);
    return early && this.late !== null;
  }

  /** The late dispatch rows are tested by: the one for just what they need, or, while that is being built, one that does more (null: neither is there). */
  private lateFor(pyramid: DepthPyramid, camera: THREE.Camera, { boxes, farDepth }: RowTests): LateKernel | null {
    const reversed = pyramid.reversed;
    const logarithmic = (this.renderer as unknown as { logarithmicDepthBuffer?: boolean }).logarithmicDepthBuffer === true;
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const kind = `${reversed}|${logarithmic}|${perspective}`;
    const key = `${kind}|${boxes}|${farDepth}`;
    let late = this.lates.get(key);
    if (late === undefined) this.lates.set(key, (late = { ...this.kernel('late', pyramid, reversed, logarithmic, perspective, boxes, farDepth), kind, boxes, farDepth, ran: false }));
    if (passReady(this.renderer, late.node)) return late;
    for (const l of this.lates.values()) if (l.kind === kind && (l.boxes || !boxes) && (l.farDepth || !farDepth) && passReady(this.renderer, l.node)) return l;
    return null;
  }

  private earlyKernel(): TableKernel {
    return (this.early ??= this.kernel('early', null, false, false, true));
  }

  runEarly(): void {
    const early = this.earlyKernel();
    early.bind(null);
    early.node.dispatchSize = this.size();
    void this.renderer.compute(early.node);
  }

  /** The dispatch after `pyramid`, bound for this frame as `camera` sees (null: none was {@link ready}), and whether it never ran before. */
  lateNode(pyramid: DepthPyramid, camera: THREE.Camera): { readonly node: N; readonly fresh: boolean } | null {
    const layout = pyramid.layout();
    const { late } = this;
    if (late === null || layout === null || pyramid.storage() === null) return null;
    const fresh = !late.ran;
    late.ran = true;
    late.bind(pyramid);
    const c = camera as THREE.PerspectiveCamera;
    this.viewMatrix.value.copy(camera.matrixWorldInverse);
    this.projection.value.copy(camera.projectionMatrix);
    this.near.value = c.near;
    this.far.value = c.far;
    this.source.width.value = layout.sourceWidth;
    this.source.height.value = layout.sourceHeight;
    this.source.levels.value = layout.levels.length;
    late.node.dispatchSize = this.size();
    return { node: late.node, fresh };
  }

  dispose(): void {
    dropPass(this.early?.node ?? null);
    for (const k of this.lates.values()) dropPass(k.node);
    this.lates.clear();
    this.early = this.late = null;
  }

  private size(): [number, number, number] {
    const rows = this.drawCount.value as number;
    return [Math.min(rows, DISPATCH_ROW), Math.ceil(rows / DISPATCH_ROW), 1];
  }

  private kernel(phase: 'early' | 'late', pyramid: DepthPyramid | null, reversed: boolean, logarithmic: boolean, perspective: boolean, boxes = false, farDepth = false): TableKernel {
    const { table: tableNow, args: argsNow, pools: p } = this.from;
    const table: N = TSL.storage(tableNow, 'uint', tableNow.count).toReadOnly();
    const args: N = TSL.storage(argsNow, 'uint', argsNow.count);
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
    const { hiddenAt, stampNow } = this.stamps;
    const bounds = phase === 'late' ? this.boundsTests(levels, reversed, logarithmic, perspective) : null;
    const bind = (pyramidNow: DepthPyramid | null): void => {
      const { table: tableOfNow, args: argsOfNow, pools: now } = this.from;
      table.value = tableOfNow;
      args.value = argsOfNow;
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
          // Its own arguments, then those of the rows that share its list (each with its own mesh's count, first and first instance).
          TSL.Loop({ start: TSL.uint(0), end: sharers.add(1), type: 'uint', condition: '<', name: 'j' }, ({ j }: { j: N }) => {
            const own = d.add(j).toVar();
            const ownRow = own.mul(TABLE_STRIDE).toVar();
            const field = (i: number): N => table.element(ownRow.add(i)).toVar();
            writeRowArgs(args, own.mul(ARGS_STRIDE).add(phase === 'early' ? 0 : ARGS_PASS).toVar(), ARGS_POOLED, {
              count: field(4),
              instances: TSL.min(running, field(2)).toVar(),
              first: field(5),
              pooledFirst: field(ROW_POOLED_FIRST),
              pooledBaseVertex: field(ROW_POOLED_BASE_VERTEX),
              firstInstance: field(ROW_FIRST_INSTANCE),
              nonIndexed: field(3).bitAnd(FLAG_NON_INDEXED).notEqual(0),
            });
          });
        });
      });
    })().compute([1, 1, 1], [WORKGROUP]);
    return { node, bind };
  }

  /** Whether a world sphere (vec4: centre, radius) or box (min, max) may show a pixel against the pyramid (the rule's `sphereMayShow` and `boxMayShow`, in TSL). */
  private boundsTests(levels: N, reversed: boolean, logarithmic: boolean, perspective: boolean): { sphere(s: N, off: N): N; box(lo: N, hi: N, farRow: N | null, off: N): N } {
    const { viewMatrix } = this;
    const { travel } = this.stamps;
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
}
