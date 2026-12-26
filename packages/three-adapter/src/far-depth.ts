/**
 * The depth a draw past the camera's far plane writes (a voxel world's far
 * field, voxel-far-common.ts): the camera's own perspective depth of the
 * distance pushed back by {@link FAR_DEPTH_PUSH} up to {@link FAR_DEPTH_SPLIT}
 * of the far plane, and past it the distance's logarithm up to
 * {@link FAR_DEPTH_MAX_M} in what remains of the depth range. So far draws
 * sort among themselves at any distance and behind the near scene where both
 * cover a pixel.
 *
 * Kept apart from the far field's draws because occlusion culling tests far
 * draws' boxes against the depth pyramid (occlusion-instances.ts) in the
 * same mapping their fragments write: the camera's own depth of a box
 * kilometres past its far plane is past the far plane's, and would be hidden
 * by the sky. The TSL and the CPU forms are one rule; the tests hold them
 * together.
 */
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';

const TSL: N = TSLTyped;
const { clamp, float, log, mix, select } = TSL;

/** How far behind its distance a far fragment's depth is (near the camera): where it meets the near field, the near field is in front. */
export const FAR_DEPTH_PUSH = 1.05;

/** The share of the camera's far plane up to which far depth is the camera's own (past it, logarithmic). */
export const FAR_DEPTH_SPLIT = 0.5;

/** The distance (metres) the far depth range ends at: a far node past it sorts as if there. */
export const FAR_DEPTH_MAX_M = 64_000;

/**
 * The camera's normalized depth (NDC z) of a distance `x` along the view axis from its projection's depth terms
 * (`a` = element [2][2], `b` = [3][2], column-major): standard, reversed and either range alike.
 */
const ndcOf = (a: N, b: N, x: N): N => a.negate().add(b.div(x));

/**
 * The far draws' normalized depth (NDC z) of a point `viewZ` metres along the view axis (negative in front), from
 * the projection's depth terms `a`, `b` and the far plane (TSL).
 */
export function farNdcDepthOf(viewZ: N, a: N, b: N, far: N): N {
  const x = viewZ.negate().mul(FAR_DEPTH_PUSH).max(1e-3).toVar();
  const split = far.mul(FAR_DEPTH_SPLIT);
  const zSplit = ndcOf(a, b, split);
  const zEnd = mix(zSplit, ndcOf(a, b, far), 0.9999);
  const t = clamp(log(x.div(split)).div(log(float(FAR_DEPTH_MAX_M).div(split))), 0, 1);
  return select(x.lessThan(split), ndcOf(a, b, x), mix(zSplit, zEnd, t));
}

/**
 * The camera's own clip z of a point `w` metres along the view axis (its clip w), as if it were `push` times as far:
 * one straight line in w, so it holds behind the camera too, where there is no distance to read a depth at.
 */
export const pushedClipZ = (w: N, a: N, b: N, push: number): N => a.negate().mul(w).add(b.div(push));

/**
 * The far draws' clip z of a face's corner `viewZ` metres along the view axis (negative in front) whose clip w is `w`:
 * {@link farNdcDepthOf} in front of the camera, and behind it the near part of that rule carried straight on. A corner
 * behind the camera given the depth of a distance would lie past the far plane, and the clipping would take what the
 * face has in front of the camera with it: every long face beside the view, the sheets of the open sea first.
 */
export function farClipZOf(viewZ: N, w: N, a: N, b: N, far: N): N {
  return select(viewZ.lessThan(0), farNdcDepthOf(viewZ, a, b, far).mul(w), pushedClipZ(w, a, b, FAR_DEPTH_PUSH));
}

/**
 * The least camera far plane (metres) at which a near surface `reachM` from the camera still writes the camera's own
 * depth below the split: past the split a far draw's depth is logarithmic over kilometres, so a near surface there
 * would sort behind far hits that lie behind it (a lens's far plane of 100 m puts the split at 50 m, inside the near
 * field's rings).
 */
export function farPlaneHolding(reachM: number): number {
  return reachM / FAR_DEPTH_SPLIT;
}

/**
 * A view camera's far plane each frame: the lens's own, raised to {@link farPlaneHolding} the near field's reach where
 * a voxel world draws. The lens's far is kept apart from the camera's (which holds last frame's raised one), so the
 * plane comes back down when the reach shrinks or goes; without a lens, the far plane the camera had before the first
 * raise, or one its host set since. Kept per camera: a view that swaps cameras and back finds each camera's own lens,
 * never the far it raised while that camera was last drawn.
 */
export class ViewFarPlane {
  /** Each camera's lens far, and the far plane last written to it (a camera holding another was set by its host since). */
  private readonly cameras = new WeakMap<object, { lens: number; written: number }>();

  /** The lens's far plane for `camera` this frame (the camera brain's). */
  setLens(camera: object, far: number): void {
    const c = this.cameras.get(camera);
    if (c === undefined) this.cameras.set(camera, { lens: far, written: Number.NaN });
    else c.lens = far;
  }

  /** `camera.far` for this frame from the lens's far and the near field's reach (metres; null: no world draws near). */
  apply(camera: { far: number }, reachM: number | null): number {
    let c = this.cameras.get(camera);
    if (c === undefined || camera.far !== c.written) {
      this.setLens(camera, camera.far);
      c = this.cameras.get(camera)!;
    }
    const far = reachM === null ? c.lens : Math.max(c.lens, farPlaneHolding(reachM));
    camera.far = far;
    c.written = far;
    return far;
  }
}

/** {@link farNdcDepthOf} on the CPU: `projection` column-major (three's `elements`). */
export function farNdcDepthCpu(viewZ: number, projection: ArrayLike<number>, far: number): number {
  const a = projection[10]!;
  const b = projection[14]!;
  const ndc = (x: number): number => -a + b / x;
  const x = Math.max(-viewZ * FAR_DEPTH_PUSH, 1e-3);
  const split = far * FAR_DEPTH_SPLIT;
  if (x < split) return ndc(x);
  const zSplit = ndc(split);
  const zEnd = zSplit + (ndc(far) - zSplit) * 0.9999;
  const t = Math.min(1, Math.max(0, Math.log(x / split) / Math.log(FAR_DEPTH_MAX_M / split)));
  return zSplit + (zEnd - zSplit) * t;
}
