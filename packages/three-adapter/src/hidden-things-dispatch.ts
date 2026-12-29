/**
 * The card's side of hidden-things.ts: one dispatch over the boxes of all things, after the depth pyramid, that writes
 * for each whether it is hidden for sure, and from how much of the eye's way (the rule is hidden-things-rule.ts's `surelyHiddenFor`).
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import type { StorageBufferAttribute, WebGPURenderer } from 'three/webgpu';

import { dropPass, passReady } from './compute-passes';
import type { N } from './effects-tsl';
import { FINER, GRADES, HIDER_NEAREST_M, HIDER_SHARE, REACH_MIN_M, REACH_OVER_WAY, RIM_PIXELS } from './hidden-things-rule';
import { HIDDEN_DEPTH_MARGIN, HIDDEN_NEAR_MARGIN_M, HIDDEN_NEAR_MARGIN_SHARE } from './occlusion-instances-rule';
import { depthOfViewZNode, farthestOver, type DepthPyramid } from './occlusion-pyramid';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;

const WORKGROUP = 64;

export class HiddenDispatch {
  private readonly viewMatrix = TSL.uniform(new THREE.Matrix4());
  private readonly projection = TSL.uniform(new THREE.Matrix4());
  private readonly near = TSL.uniform(0.1);
  private readonly far = TSL.uniform(1000);
  private readonly size = { width: TSL.uniform(1, 'uint'), height: TSL.uniform(1, 'uint'), levels: TSL.uniform(1, 'uint') };
  private readonly things = TSL.uniform(0, 'uint');
  /** The eye's way in the view's space: right, up, ahead. */
  private readonly way = TSL.uniform(new THREE.Vector3());
  /** By the depth's mapping (it may turn logarithmic while the page runs). */
  private readonly kernels = new Map<string, { readonly node: N; readonly levels: N; ran: boolean }>();

  constructor(
    private readonly renderer: WebGPURenderer,
    /** Two vec4 a thing: its box's least corner and 1 (0: there is none), its greatest. */
    private readonly boxes: StorageBufferAttribute,
    /** One u32 a thing. */
    private readonly answers: StorageBufferAttribute,
  ) {}

  /** The dispatch that asks for the first `count` things from `camera` (perspective) and its `way` to come (in the world), bound for this frame (null: its program is being built). `fresh`: it never ran. */
  node(pyramid: DepthPyramid, camera: THREE.PerspectiveCamera, count: number, way: THREE.Vector3): { readonly node: N; readonly fresh: boolean } | null {
    const layout = pyramid.layout();
    const depth = pyramid.storage();
    if (layout === null || depth === null) return null;
    const logarithmic = (this.renderer as unknown as { logarithmicDepthBuffer?: boolean }).logarithmicDepthBuffer === true;
    const key = `${pyramid.reversed}|${logarithmic}`;
    let k = this.kernels.get(key);
    if (k === undefined) this.kernels.set(key, (k = { ...this.kernel(depth, pyramid.reversed, logarithmic), ran: false }));
    if (!passReady(this.renderer, k.node)) return null;
    k.levels.value = depth;
    this.viewMatrix.value.copy(camera.matrixWorldInverse);
    this.projection.value.copy(camera.projectionMatrix);
    this.near.value = camera.near;
    this.far.value = camera.far;
    this.size.width.value = layout.sourceWidth;
    this.size.height.value = layout.sourceHeight;
    this.size.levels.value = layout.levels.length;
    this.things.value = count;
    const w = this.way.value as THREE.Vector3;
    const v = camera.matrixWorldInverse.elements;
    w.set(v[0]! * way.x + v[4]! * way.y + v[8]! * way.z, v[1]! * way.x + v[5]! * way.y + v[9]! * way.z, -(v[2]! * way.x + v[6]! * way.y + v[10]! * way.z));
    k.node.dispatchSize = [Math.ceil(count / WORKGROUP), 1, 1];
    const fresh = !k.ran;
    k.ran = true;
    return { node: k.node, fresh };
  }

  dispose(): void {
    for (const k of this.kernels.values()) dropPass(k.node);
    this.kernels.clear();
  }

  private kernel(depth: THREE.BufferAttribute, reversed: boolean, logarithmic: boolean): { node: N; levels: N } {
    const levels: N = TSL.storage(depth, 'float', depth.count).toReadOnly();
    const boxes: N = TSL.storage(this.boxes, 'vec4', this.boxes.count).toReadOnly();
    const answers: N = TSL.storage(this.answers, 'uint', this.answers.count);
    const { viewMatrix, projection, near, far, size, things, way } = this;
    const node = TSL.Fn(() => {
      const i = TSL.instanceIndex;
      TSL.If(i.lessThan(things), () => {
        const hidden = TSL.uint(0).toVar();
        const lo = boxes.element(i.mul(2)).toVar();
        const hi = boxes.element(i.mul(2).add(1)).toVar();
        const x0 = TSL.float(1e9).toVar();
        const x1 = TSL.float(-1e9).toVar();
        const y0 = TSL.float(1e9).toVar();
        const y1 = TSL.float(-1e9).toVar();
        const corners: N[] = [];
        for (const x of [lo.x, hi.x]) for (const y of [lo.y, hi.y]) for (const z of [lo.z, hi.z]) corners.push(viewMatrix.mul(TSL.vec4(x, y, z, 1)).xyz.toVar());
        const nearest = corners.map((c) => c.z).reduce((a: N, b: N): N => TSL.max(a, b)).toVar();
        const farthest = corners.map((c) => c.z).reduce((a: N, b: N): N => TSL.min(a, b)).toVar();
        const nearZ = nearest.add(HIDDEN_NEAR_MARGIN_M).sub(nearest.mul(HIDDEN_NEAR_MARGIN_SHARE)).toVar();
        TSL.If(lo.w.greaterThan(0).and(nearZ.negate().greaterThan(near)), () => {
          for (const v of corners) {
            const c = projection.mul(TSL.vec4(v, 1)).toVar();
            const ndc = c.xy.div(c.w).toVar();
            x0.assign(TSL.min(x0, ndc.x));
            x1.assign(TSL.max(x1, ndc.x));
            y0.assign(TSL.min(y0, ndc.y));
            y1.assign(TSL.max(y1, ndc.y));
          }
          const onScreen = (): N => x0.greaterThanEqual(-1).and(x1.lessThanEqual(1)).and(y0.greaterThanEqual(-1)).and(y1.lessThanEqual(1));
          const own = depthOfViewZNode(nearZ, near, far, { perspective: true, reversed, logarithmic }).toVar();
          const behind = (d: N): N => (reversed ? own.lessThan(d.sub(HIDDEN_DEPTH_MARGIN)) : own.greaterThan(d.add(HIDDEN_DEPTH_MARGIN)));
          TSL.If(onScreen(), () => {
            const hider = TSL.float(0).toVar();
            const first = farthestOver(levels, size, reversed, x0, x1, y0, y1, FINER, hider).toVar();
            TSL.If(behind(first), () => {
              const hiderZ = logarithmic ? TSL.logarithmicDepthToViewZ(hider, near, far) : TSL.perspectiveDepthToViewZ(reversed ? TSL.float(1).sub(hider) : hider, near, far);
              const hiderAt = hiderZ.negate().mul(HIDER_SHARE).toVar();
              TSL.Loop({ start: TSL.uint(0), end: TSL.uint(GRADES), type: 'uint', condition: '<' }, ({ i: grade }: { i: N }) => {
                const share = TSL.float(grade).add(1).div(GRADES).toVar();
                const w = way.mul(share).toVar();
                const reach = TSL.max(REACH_MIN_M, w.length().mul(REACH_OVER_WAY)).toVar();
                const ahead = w.z.max(0);
                const slope = TSL.max(0, TSL.float(1).div(TSL.max(HIDER_NEAREST_M, hiderAt.sub(reach).sub(ahead))).sub(TSL.float(1).div(reach.add(w.z.negate().max(0)).sub(farthest)))).toVar();
                const side = (at0: N, at1: N, scale: N, e: N, pixels: N): N => {
                  const rim = slope.mul(reach).mul(TSL.length(TSL.vec2(scale, TSL.max(at0.abs(), at1.abs())))).add(TSL.float(2 * RIM_PIXELS).div(TSL.float(pixels))).toVar();
                  return TSL.vec2(
                    at0.add(slope.mul(e.mul(scale).sub(at0.mul(w.z))).min(0)).sub(rim),
                    at1.add(slope.mul(e.mul(scale).sub(at1.mul(w.z))).max(0)).add(rim),
                  ).toVar();
                };
                const across = side(x0, x1, projection.element(0).x, w.x, size.width);
                const upright = side(y0, y1, projection.element(1).y, w.y, size.height);
                const whole = across.x.greaterThanEqual(-1).and(across.y.lessThanEqual(1)).and(upright.x.greaterThanEqual(-1)).and(upright.y.lessThanEqual(1));
                TSL.If(whole.and(nearZ.negate().sub(reach).sub(ahead).greaterThan(near)).not(), () => {
                  TSL.Break();
                });
                TSL.If(behind(farthestOver(levels, size, reversed, across.x, across.y, upright.x, upright.y, FINER)).not(), () => {
                  TSL.Break();
                });
                hidden.assign(grade.add(1));
              });
            });
          });
        });
        answers.element(i).assign(hidden);
      });
    })().compute([1, 1, 1], [WORKGROUP]);
    return { node, levels };
  }
}
