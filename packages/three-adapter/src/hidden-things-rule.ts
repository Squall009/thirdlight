/**
 * Whether a thing is hidden for so sure that the page may leave it out of the frames to come (hidden-things.ts): the
 * card's answer is used some frames after it was asked, when the eye is elsewhere.
 *
 * What hides something hides it from where the eye was. Once the eye moved by `reach`, the edge of what stands `d` away has moved
 * over the picture by `reach / d` (as a slope), so something is hidden from everywhere within `reach` when it is hidden
 * together with a rim of that width around it. How far away what hides it stands is read off the depth in front of it, where
 * that is nearest, and a little less is taken: what stands just beside it may be nearer. A turn of the eye uncovers nothing but what
 * the edge of the screen cut off, so only what lies on the screen with its whole rim is ever called hidden.
 *
 * The dispatch (hidden-things-dispatch.ts) is this rule in TSL.
 */
import { depthOfViewZ, farthestIn, HIDDEN_DEPTH_MARGIN, HIDDEN_NEAR_MARGIN_M, HIDDEN_NEAR_MARGIN_SHARE, mul4, ndcOf, type SphereTest } from './occlusion-instances-rule';

/** What hides something is taken to stand this share of its distance away, and at least so far (m). */
export const HIDER_SHARE = 0.8;
export const HIDER_NEAREST_M = 1;
/** How many levels finer than a 2 x 2 read the pyramid is read: up to 8 x 8 texels, together hardly wider than what they are read for. */
export const FINER = 2;
/** The rim's least width in pixels (the picture's own offsets from frame to frame). */
export const RIM_PIXELS = 2;

/** How far the eye may have moved since an answer was asked for, for it to hold: the least, and the most (m). */
export const REACH_MIN_M = 0.25;
export const REACH_MAX_M = 3;
/** The reach over the way the eye is likely to go until the answer is used. */
const REACH_OVER_WAY = 1.3;

/** The reach to ask with when the eye moves `perFrame` metres a frame and answers are used `frames` later. */
export function reachFor(perFrame: number, frames: number): number {
  return Math.min(REACH_MAX_M, Math.max(REACH_MIN_M, perFrame * frames * REACH_OVER_WAY));
}

/** The view-space z (negative ahead) of a depth, as the projection wrote it. */
export function viewZOfDepth(depth: number, t: Pick<SphereTest, 'near' | 'far' | 'reversed' | 'logarithmic'>): number {
  const { near, far } = t;
  if (t.logarithmic) return -near * (far / near) ** depth;
  const d = t.reversed ? 1 - depth : depth;
  return (near * far) / ((far - near) * d - far);
}

/** Whether what lies in a world box (min xyz, max xyz) is hidden from everywhere within `reach` metres of the eye of `t` (a perspective view). */
export function surelyHidden(t: SphereTest, box: ArrayLike<number>, reach: number): boolean {
  const corners: [number, number, number][] = [];
  let nearest = -Infinity;
  for (let k = 0; k < 8; k += 1) {
    const [x, y, z] = mul4(t.view, box[(k & 1) * 3]!, box[1 + ((k >> 1) & 1) * 3]!, box[2 + (k >> 2) * 3]!);
    corners.push([x, y, z]);
    nearest = Math.max(nearest, z);
  }
  const nearZ = nearest + reach + HIDDEN_NEAR_MARGIN_M - nearest * HIDDEN_NEAR_MARGIN_SHARE;
  if (-nearZ <= t.near) return false;
  const { x0, x1, y0, y1 } = ndcOf(t, corners);
  const onScreen = (gx: number, gy: number): boolean => x0 - gx >= -1 && x1 + gx <= 1 && y0 - gy >= -1 && y1 + gy <= 1;
  if (!onScreen(0, 0)) return false;
  const own = depthOfViewZ(nearZ, t);
  const behind = (far: number): boolean => (t.reversed ? own < far - HIDDEN_DEPTH_MARGIN : own > far + HIDDEN_DEPTH_MARGIN);
  const far = farthestIn(t, x0, x1, y0, y1, FINER);
  if (!behind(far)) return false;
  const slope = reach / Math.max(HIDER_NEAREST_M, -viewZOfDepth(farthestIn(t, x0, x1, y0, y1, FINER, true), t) * HIDER_SHARE);
  const gx = slope * t.projection[0]! + (2 * RIM_PIXELS) / t.layout.sourceWidth;
  const gy = slope * t.projection[5]! + (2 * RIM_PIXELS) / t.layout.sourceHeight;
  return onScreen(gx, gy) && behind(farthestIn(t, x0 - gx, x1 + gx, y0 - gy, y1 + gy, FINER));
}
