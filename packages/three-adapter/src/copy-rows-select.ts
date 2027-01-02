/**
 * The compute passes that pick stored copies for the culled-instance table
 * (`occlusion-instances.ts`; the rule and its CPU reference:
 * `copy-rows-rule.ts`). Three dispatches, run once a frame before the view
 * draws, in one compute call:
 *
 * 1. **Select**: a thread per copy (a workgroup per run of 64 copies of one
 *    set) picks its level (the shared screen-size rule, with hysteresis and
 *    a cross-fade remembered per copy), thins it, writes its world sphere and
 *    tests it against the frustum, then appends it to its draws' lists (in
 *    view from the front, the rest from the back) with an atomic counter
 *    each. The order inside a list is the order the copies arrived in.
 * 2. **Outputs**: each list's two counts kept for the frame's draws (the
 *    counters zeroed for the next frame).
 * 3. **Rows**: each table row a list feeds gets its indirect arguments: the
 *    view's (the copies in view) and the other cameras' (every copy listed),
 *    each as its own mesh draws them and as its merged group does.
 *    On the depth pyramid's path the table's own dispatches then compact the
 *    view's lists by last frame's visibility and by the pyramid.
 */
import * as TSLTyped from 'three/tsl';
import { lodLevelStep, lodSwitchMargin, type LodLevelAcc } from '@thirdlight/shared';
import type { StorageBufferAttribute } from 'three/webgpu';

import { copyDensitySteps } from './copies-prepare';
import { COPY_FADE_FULL, COPY_GONE_FULL, copyGoneSteps, copySphereCentre, copyThinGoneSteps } from './copy-rows-rule';
import { coverShareSteps } from './cover-placement';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { writeRowArgs } from './occlusion-dispatches';
import type { EyeNodes } from './view-eyes';

const TSL: N = TSLTyped;

/** Threads a workgroup runs (copies of one set a workgroup takes). */
export const SELECT_WORKGROUP = 64;
/** Workgroups a dispatch row holds (WebGPU's guaranteed largest dispatch side). */
export const SELECT_DISPATCH_ROW = 65535;
/** An output index naming no list. */
export const NO_OUTPUT = 0xffffffff;

/**
 * u32 a selection's header takes in the selection data: its copies' first place in the pools, their count, where
 * its state starts, its level count, its flags, where its floats start, where its level outputs start, its
 * ungrouped output, its near output, and where its blocks' levels start (a set whose copies take their block's
 * level, picked on the page; {@link NO_OUTPUT}: each copy picks its own); then, for a set drawn through its model's
 * shared rows (`copy-rows.ts`), where its copies' spheres and its state are written again in the share's places
 * ({@link NO_OUTPUT}: no share) and what its copies' slots are offset by in the share's lists (0: none).
 */
export const SELECTION_U32 = 13;
/**
 * Selection flags: the last level is the cull size; the set thins by distance (the falloff by screen size); the set
 * is ground cover, thinned by its own share across the ground (`coverShareSteps`: the falloff's three floats are its
 * full, reach and least share, in metres).
 */
export const SELECT_CULLS = 1;
export const SELECT_THINS = 2;
export const SELECT_COVER = 4;
/**
 * Floats a selection's parameters take before its switch distances: the set's world matrix (16), its largest
 * world scale, metres → level units, the hysteresis share, the model's sphere radius (scale 1), how far its
 * vertices move (m; huge: no bound), the near list's reach (m), the falloff's start, end and least share, the
 * model's sphere centre (model space, scale 1; `modelSphereOf`), and the set's band (`CopyDrawEnd`): its end by its
 * model's size (metres a unit of scale, 0: none; its least and most; the share dithered) and its presence fade's seconds.
 */
export const SELECTION_F32 = 33;
const F_WORLD = 0;
const F_SCALE = 16;
const F_TO_DISTANCE = 17;
const F_HYSTERESIS = 18;
const F_MODEL_REACH = 19;
const F_VERTEX_REACH = 20;
const F_NEAR = 21;
const F_DENSITY = 22;
const F_CENTRE = 25;
export const F_END = 28;
const F_PRESENCE_FADE = 32;

/** What the passes read and write (the table's pools and buffers). */
export interface SelectBuffers {
  readonly matrices: StorageBufferAttribute;
  readonly spheres: StorageBufferAttribute;
  readonly visible: StorageBufferAttribute;
  readonly slots: StorageBufferAttribute;
  readonly data: StorageBufferAttribute;
  readonly floats: StorageBufferAttribute;
  readonly tally: StorageBufferAttribute;
  readonly counts: StorageBufferAttribute;
  readonly table: StorageBufferAttribute;
  readonly args: StorageBufferAttribute;
}

/** The planes of a frustum. */
export const FRUSTUM_PLANES = 6;

/** The frame's view as the select pass reads it (uniform nodes, set by the table each frame). */
export interface SelectView {
  readonly eyes: EyeNodes;
  /** The six planes (normal, constant) of each eye's frustum, pointing inwards. */
  readonly planes: N;
  /** How far a fade runs down since the last select (`copyFadeStep`, a uint). */
  readonly fadeStep: N;
  /** The page's clock (seconds) the copies' presence words are read at. */
  readonly now: N;
  /** The band of ranks thinning fades (`COPY_THIN_FADE_BAND`; 0: none). */
  readonly thinBand: N;
  readonly rowCount: N;
  /**
   * The selection data's layout (u32): the chunks (where its selection's header lies past `headersAt`, its first
   * copy) from 0, `chunkCount` of them (a chunk of no set names the empty header at `headersAt`: no copies); each
   * output's list (its first place in the pools, its capacity) from `outsAt`, `outputCount` of them; the sets'
   * headers, level outputs and blocks' levels from `headersAt`, each set at a place of its own for its life.
   */
  readonly chunkCount: N;
  readonly headersAt: N;
  readonly outsAt: N;
  readonly outputCount: N;
}

/** The table's row layout as the rows pass reads it (`occlusion-dispatches.ts` owns it). */
export interface SelectTableLayout {
  readonly stride: number;
  readonly argsStride: number;
  readonly argsOther: number;
  readonly argsPooled: number;
  readonly flagSelected: number;
  readonly flagNonIndexed: number;
  readonly outputField: number;
  readonly pooledBaseVertexField: number;
  readonly firstInstanceField: number;
  readonly pooledFirstField: number;
}

/**
 * The dispatches, and the buffers they read bound anew: a buffer made larger is swapped into the passes as they are
 * (their programs know its kind, not its length), where building them again would hold up the frame it grew in.
 */
export interface SelectKernels {
  readonly select: N;
  readonly outputs: N;
  readonly rows: N;
  bind(b: SelectBuffers): void;
}

/** The three dispatches (see the module's header). */
export function copySelectKernels(b: SelectBuffers, v: SelectView, t: SelectTableLayout): SelectKernels {
  const matrices: N = TSL.storage(b.matrices, 'vec4', b.matrices.count).toReadOnly();
  const spheres: N = TSL.storage(b.spheres, 'vec4', b.spheres.count);
  const state: N = TSL.storage(b.visible, 'uint', b.visible.count);
  const slots: N = TSL.storage(b.slots, 'uint', b.slots.count);
  const data: N = TSL.storage(b.data, 'uint', b.data.count).toReadOnly();
  const floats: N = TSL.storage(b.floats, 'float', b.floats.count).toReadOnly();
  const tally: N = TSL.storage(b.tally, 'uint', b.tally.count).toAtomic();
  const counts: N = TSL.storage(b.counts, 'uint', b.counts.count);
  // Written too: a copy row's count in view goes into its row (the table's passes read it there).
  const table: N = TSL.storage(b.table, 'uint', b.table.count);
  const args: N = TSL.storage(b.args, 'uint', b.args.count);
  const o = TSL_SCALAR_OPS;

  const select = TSL.Fn(() => {
    const wg = TSL.workgroupId.x.add(TSL.workgroupId.y.mul(SELECT_DISPATCH_ROW));
    TSL.If(wg.lessThan(v.chunkCount), () => {
      const c = data.element(wg.mul(2).add(1)).add(TSL.localId.x).toVar();
      const h = data.element(wg.mul(2)).add(v.headersAt).toVar();
      const copies = data.element(h).toVar();
      const count = data.element(h.add(1));
      TSL.If(c.lessThan(count), () => {
        const stateAt = data.element(h.add(2)).add(c).toVar();
        const levels = data.element(h.add(3)).toVar();
        const flags = data.element(h.add(4)).toVar();
        const f = data.element(h.add(5)).toVar();
        const outAt = data.element(h.add(6)).toVar();
        const sharedAt = data.element(h.add(10)).toVar();
        const sharedState = data.element(h.add(11)).toVar();
        const slotOffset = data.element(h.add(12)).toVar();
        const fl = (i: number): N => floats.element(f.add(i));
        const at = copies.add(c).mul(4).toVar();
        const v0 = matrices.element(at).toVar();
        const v3 = matrices.element(at.add(3)).toVar();
        const world = TSL.mat4(...Array.from({ length: 16 }, (_, i) => fl(F_WORLD + i))).toVar();
        const wp = world.mul(TSL.vec4(v0.xyz, 1)).xyz.toVar();
        const s = v3.x.mul(fl(F_SCALE)).toVar();
        const eye = v.eyes.nearest(wp);
        const metres = TSL.length(wp.sub(eye)).toVar();
        const d = metres.mul(fl(F_TO_DISTANCE)).toVar();
        // The level: the shared rule, step by step over the group's switches (state: level + 1, left + 1, fade left).
        const was = state.element(stateAt).toVar();
        const cur = was.bitAnd(0x1f).toVar();
        const fade = was.shiftRight(16).toVar();
        const curF = TSL.float(cur).sub(1).toVar();
        const level = TSL.float(0).toVar();
        const open = TSL.float(1).toVar();
        TSL.Loop({ start: TSL.uint(1), end: levels, type: 'uint', condition: '<', name: 'k' }, ({ k }: { k: N }) => {
          const acc: LodLevelAcc<N> = lodLevelStep(o, { level, open }, d, floats.element(f.add(SELECTION_F32).add(k)).mul(s), lodSwitchMargin(o, curF, TSL.float(k), fl(F_HYSTERESIS)));
          level.assign(acc.level);
          open.assign(acc.open);
        });
        const target = TSL.uint(level).toVar();
        // A set whose blocks each draw one level: the page's pick for the copy's block (its index rides in the copy's floats).
        const blocks = data.element(h.add(9)).toVar();
        TSL.If(blocks.notEqual(NO_OUTPUT), () => {
          target.assign(data.element(blocks.add(TSL.uint(v3.y))));
        });
        // Never past the selection's levels (they are clamped to what the state's bits hold where it is written).
        target.assign(TSL.min(target, levels.sub(1)));
        // `nextCopyState` (copy-rows-rule.ts).
        const nextLeft = was.shiftRight(5).bitAnd(0x1f).toVar();
        const nextFade = fade.toVar();
        TSL.If(cur.equal(0), () => {
          nextLeft.assign(0);
          nextFade.assign(0);
        })
          .ElseIf(target.add(1).notEqual(cur), () => {
            nextLeft.assign(cur);
            nextFade.assign(COPY_FADE_FULL);
          })
          .Else(() => {
            nextFade.assign(fade.sub(TSL.min(fade, v.fadeStep)));
          });
        TSL.If(nextFade.equal(0), () => {
          nextLeft.assign(0);
        });
        const across = TSL.length(wp.xz.sub(eye.xz)).toVar();
        const thins = flags.bitAnd(SELECT_THINS).notEqual(0);
        const cover = flags.bitAnd(SELECT_COVER).notEqual(0);
        const share = TSL.float(1).toVar();
        TSL.If(cover, () => {
          share.assign(coverShareSteps(o, across, fl(F_DENSITY), fl(F_DENSITY + 1), fl(F_DENSITY + 2)));
        }).ElseIf(thins, () => {
          share.assign(copyDensitySteps(o, d, fl(F_DENSITY).mul(s), fl(F_DENSITY + 1).mul(s), fl(F_DENSITY + 2)));
        });
        // How much of it is gone (`copyGoneSteps`): on its way in or out (its presence word), or past its end; and as the
        // share kept comes down to its rank (`copyThinGoneSteps`).
        const goneF = copyGoneSteps(o, v3.z, v.now, fl(F_PRESENCE_FADE), across, s, fl(F_END), fl(F_END + 1), fl(F_END + 2), fl(F_END + 3)).max(copyThinGoneSteps(o, v0.w, share, fl(F_DENSITY + 2), v.thinBand));
        const gone = TSL.uint(TSL.min(TSL.float(COPY_GONE_FULL), TSL.ceil(goneF.mul(COPY_GONE_FULL).sub(1e-6)))).toVar();
        // Masked to its 5 bits, as `packCopyState`: a level never spills into the level left or the share gone.
        const word = target.add(1).bitAnd(0x1f).bitOr(nextLeft.shiftLeft(5)).bitOr(gone.shiftLeft(10)).bitOr(nextFade.shiftLeft(16)).toVar();
        state.element(stateAt).assign(word);
        // A set drawn through its model's shared rows: the shared draws read its copies' state at the share's places.
        const shared = sharedAt.notEqual(NO_OUTPUT);
        TSL.If(shared, () => {
          state.element(sharedState.add(c)).assign(word);
        });
        // Its world sphere around the model's centre as placed (the late pass tests the pyramid with it) and the frustum.
        const v1 = matrices.element(at.add(1)).toVar();
        const v2 = matrices.element(at.add(2)).toVar();
        const local = copySphereCentre(o, [v0.x, v0.y, v0.z], [v1.x, v1.y, v1.z, v1.w], [v2.x, v2.y, v2.z], [fl(F_CENTRE), fl(F_CENTRE + 1), fl(F_CENTRE + 2)]);
        const sc = world.mul(TSL.vec4(local[0], local[1], local[2], 1)).xyz.toVar();
        const r = fl(F_MODEL_REACH).mul(s).add(fl(F_VERTEX_REACH)).toVar();
        spheres.element(copies.add(c)).assign(TSL.vec4(sc, r));
        TSL.If(shared, () => {
          spheres.element(sharedAt.add(c)).assign(TSL.vec4(sc, r));
        });
        const inView = TSL.bool(true).toVar();
        const within = (first: N | null, seen: N): void => {
          for (let p = 0; p < FRUSTUM_PLANES; p += 1) {
            const plane = v.planes.element(first === null ? p : first.add(p));
            seen.assign(seen.and(plane.xyz.dot(sc).add(plane.w).greaterThanEqual(r.negate())));
          }
        };
        within(null, inView);
        // In view of any: each picture's own pass leaves out what only another sees.
        TSL.If(v.eyes.more.greaterThan(0), () => {
          TSL.Loop({ start: TSL.int(1), end: v.eyes.more.add(1), type: 'int', condition: '<', name: 'viewOf' }, ({ viewOf }: { viewOf: N }) => {
            TSL.If(inView.not(), () => {
              const seen = TSL.bool(true).toVar();
              within(viewOf.mul(FRUSTUM_PLANES), seen);
              inView.assign(seen);
            });
          });
        });
        const kept = s.greaterThan(0).and(gone.lessThan(COPY_GONE_FULL)).and(v0.w.lessThan(share).or(thins.or(cover).not())).toVar();
        const last = levels.sub(1);
        const culls = flags.bitAnd(SELECT_CULLS).notEqual(0);
        const culled = culls.and(target.equal(last)).toVar();
        const emit = (out: N, front: N): void => {
          TSL.If(out.notEqual(NO_OUTPUT), () => {
            const o2 = out.mul(2);
            const n = TSL.atomicAdd(tally.element(o2.add(TSL.select(front, TSL.uint(0), TSL.uint(1)))), TSL.uint(1)).toVar();
            const list = data.element(v.outsAt.add(o2)).toVar();
            const cap = data.element(v.outsAt.add(o2).add(1));
            slots.element(list.add(TSL.select(front, n, cap.sub(1).sub(n)))).assign(c.add(slotOffset));
          });
        };
        TSL.If(kept.and(culled.not()), () => {
          emit(data.element(outAt.add(target)), inView);
          emit(data.element(h.add(7)), inView);
          TSL.If(metres.lessThanEqual(fl(F_NEAR)), () => {
            emit(data.element(h.add(8)), TSL.bool(false));
          });
        });
        // A copy fading out of the level it left: listed there for the view too, until its fade is done.
        const leftLevel = nextLeft.sub(1);
        TSL.If(kept.and(inView).and(nextLeft.notEqual(0)).and(leftLevel.notEqual(target)).and(culls.and(leftLevel.equal(last)).not()), () => {
          emit(data.element(outAt.add(leftLevel)), TSL.bool(true));
        });
      });
    });
  })().compute([1, 1, 1], [SELECT_WORKGROUP]).setName('tl-copies-select');

  // Dispatched by size and bounded by their own uniforms: a compute node made with a thread count bakes an early return
  // at that count.
  const outputs = TSL.Fn(() => {
    const i = TSL.instanceIndex;
    TSL.If(i.lessThan(v.outputCount.mul(2)), () => {
      counts.element(i).assign(TSL.atomicLoad(tally.element(i)));
      TSL.atomicStore(tally.element(i), TSL.uint(0));
    });
  })().compute([1, 1, 1], [SELECT_WORKGROUP]).setName('tl-copies-outputs');

  const rows = TSL.Fn(() => {
    const r = TSL.instanceIndex;
    TSL.If(r.lessThan(v.rowCount), () => {
      const row = r.mul(t.stride).toVar();
      const flags = table.element(row.add(3)).toVar();
      TSL.If(flags.bitAnd(t.flagSelected).notEqual(0), () => {
        const out = table.element(row.add(t.outputField)).mul(2).toVar();
        const front = counts.element(out).toVar();
        const cap = table.element(row.add(2)).toVar();
        table.element(row.add(1)).assign(TSL.min(front, cap));
        const all = front.add(counts.element(out.add(1)));
        const field = (i: number): N => table.element(row.add(i)).toVar();
        const drawn = {
          count: field(4),
          first: field(5),
          pooledFirst: field(t.pooledFirstField),
          pooledBaseVertex: field(t.pooledBaseVertexField),
          firstInstance: field(t.firstInstanceField),
          nonIndexed: flags.bitAnd(t.flagNonIndexed).notEqual(0),
        };
        const a = r.mul(t.argsStride).toVar();
        for (const [at, n] of [[0, front], [t.argsOther, all]] as const) {
          writeRowArgs(args, a.add(at).toVar(), t.argsPooled, { ...drawn, instances: TSL.min(n, cap).toVar() });
        }
      });
    });
  })().compute([1, 1, 1], [SELECT_WORKGROUP]).setName('tl-copies-rows');

  const nodes: Record<keyof SelectBuffers, N> = { matrices, spheres, visible: state, slots, data, floats, tally, counts, table, args };
  return {
    select,
    outputs,
    rows,
    bind: (now) => {
      for (const k in nodes) nodes[k as keyof SelectBuffers].value = now[k as keyof SelectBuffers];
    },
  };
}
