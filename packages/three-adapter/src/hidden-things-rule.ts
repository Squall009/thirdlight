/**
 * Whether a thing is hidden for so sure that the page may leave it out of the frames to come (hidden-things.ts): the
 * card's answer is used some frames after it was asked, when the eye is elsewhere.
 *
 * What hides something hides it from where the eye was. Once the eye moved by `e`, the edge of what stands `d` away has moved over
 * the picture by `e / d` (as a slope), and what stands `D` away by `e / D` the same way: so something is hidden from there too
 * when it is hidden together with a rim of `e (1/d - 1/D)` on the side the eye goes to (a step ahead moves what hides it
 * outwards: that rim is on the side of the picture's middle). The eye is taken to go on as it went (`way`), and to stray from that by `reach`
 * in any direction: it needs a wide rim only where it is going. How far away what hides it stands is read off the depth in front of
 * it, where that is nearest, and a little less is taken: what stands just beside it may be nearer. A turn of the eye uncovers nothing but
 * what the edge of the screen cut off, so only what lies on the screen with its whole rim is ever called hidden.
 *
 * The dispatch (hidden-things-dispatch.ts) is this rule in TSL.
 */
import { depthOfViewZ, farthestIn, HIDDEN_DEPTH_MARGIN, HIDDEN_NEAR_MARGIN_M, HIDDEN_NEAR_MARGIN_SHARE, mul4, ndcOf, type SphereTest } from './occlusion-instances-rule';

/** What hides something is taken to stand this share of its distance away, and at least so far (m). */
export const HIDER_SHARE = 0.8;
export const HIDER_NEAREST_M = 0.3;
/** How many levels finer than a 2 x 2 read the pyramid is read: up to 8 x 8 texels, together hardly wider than what they are read for. */
export const FINER = 2;
/** The rim's least width in pixels (the picture's own offsets from frame to frame). */
export const RIM_PIXELS = 2;

/** How far the eye may have strayed from its way since an answer was asked for, for it to hold: the least (m; whoever starts to walk is no farther by then). */
export const REACH_MIN_M = 0.06;
/** The same over the length of the way. */
export const REACH_OVER_WAY = 0.25;
/**
 * The way is answered for in so many grades: hidden from its first quarter, from half of it and so on. It is a guess on the safe side
 * (the slowest answer, the fastest step), and mostly the eye has come half as far when the answer is used.
 */
export const GRADES = 4;
/** The longest way that is foreseen (m). */
export const WAY_MAX_M = 3;

/** How far the eye goes in `frames` at `perFrame` metres each. */
export const wayFor = (perFrame: number, frames: number): number => Math.min(WAY_MAX_M, perFrame * frames);
/** How far it may stray from a way that long. */
export const reachFor = (way: number): number => Math.max(REACH_MIN_M, way * REACH_OVER_WAY);

/** The view-space z (negative ahead) of a depth, as the projection wrote it. */
export function viewZOfDepth(depth: number, t: Pick<SphereTest, 'near' | 'far' | 'reversed' | 'logarithmic'>): number {
  const { near, far } = t;
  if (t.logarithmic) return -near * (far / near) ** depth;
  const d = t.reversed ? 1 - depth : depth;
  return (near * far) / ((far - near) * d - far);
}

/**
 * Whether what lies in a world box (min xyz, max xyz) is hidden from everywhere within `reach` metres of the eye of `t` (a perspective
 * view), and of all the way from there by `way` (in the world, m).
 */
export function surelyHidden(t: SphereTest, box: ArrayLike<number>, reach: number, way: readonly [number, number, number] = [0, 0, 0]): boolean {
  const corners: [number, number, number][] = [];
  let nearest = -Infinity;
  let farthest = Infinity;
  for (let k = 0; k < 8; k += 1) {
    const [x, y, z] = mul4(t.view, box[(k & 1) * 3]!, box[1 + ((k >> 1) & 1) * 3]!, box[2 + (k >> 2) * 3]!);
    corners.push([x, y, z]);
    nearest = Math.max(nearest, z);
    farthest = Math.min(farthest, z);
  }
  const [ox, oy, oz] = mul4(t.view, 0, 0, 0);
  const [wx, wy, wz] = mul4(t.view, ...way);
  const [ex, ey, ahead] = [wx - ox, wy - oy, oz - wz];
  const nearZ = nearest + HIDDEN_NEAR_MARGIN_M - nearest * HIDDEN_NEAR_MARGIN_SHARE;
  if (-nearZ - reach - Math.max(0, ahead) <= t.near) return false;
  const { x0, x1, y0, y1 } = ndcOf(t, corners);
  if (!(x0 >= -1 && x1 <= 1 && y0 >= -1 && y1 <= 1)) return false;
  const own = depthOfViewZ(nearZ, t);
  const behind = (far: number): boolean => (t.reversed ? own < far - HIDDEN_DEPTH_MARGIN : own > far + HIDDEN_DEPTH_MARGIN);
  if (!behind(farthestIn(t, x0, x1, y0, y1, FINER))) return false;
  const hider = Math.max(HIDER_NEAREST_M, -viewZOfDepth(farthestIn(t, x0, x1, y0, y1, FINER, true), t) * HIDER_SHARE - reach - Math.max(0, ahead));
  const slope = Math.max(0, 1 / hider - 1 / (reach + Math.max(0, -ahead) - farthest));
  const side = (at0: number, at1: number, scale: number, e: number, pixels: number): [number, number] => {
    const rim = slope * reach * Math.hypot(scale, Math.max(Math.abs(at0), Math.abs(at1))) + (2 * RIM_PIXELS) / pixels;
    return [at0 + Math.min(0, slope * (e * scale - at0 * ahead)) - rim, at1 + Math.max(0, slope * (e * scale - at1 * ahead)) + rim];
  };
  const [l, r] = side(x0, x1, t.projection[0]!, ex, t.layout.sourceWidth);
  const [b, u] = side(y0, y1, t.projection[5]!, ey, t.layout.sourceHeight);
  return l >= -1 && r <= 1 && b >= -1 && u <= 1 && behind(farthestIn(t, l, r, b, u, FINER));
}

/** From how much of `way` it is hidden for sure, in {@link GRADES} (0: not even from the first of them). */
export function surelyHiddenFor(t: SphereTest, box: ArrayLike<number>, way: readonly [number, number, number]): number {
  const length = Math.hypot(...way);
  let grade = 0;
  while (grade < GRADES) {
    const share = (grade + 1) / GRADES;
    if (!surelyHidden(t, box, reachFor(length * share), [way[0] * share, way[1] * share, way[2] * share])) break;
    grade += 1;
  }
  return grade;
}

/** The least grade that holds where the eye is `at` from where it was asked for, going `way` (0: none does). */
export function gradeNeeded(at: readonly [number, number, number], way: readonly [number, number, number]): number {
  const length = Math.hypot(...way);
  const along = length === 0 ? 0 : (at[0] * way[0] + at[1] * way[1] + at[2] * way[2]) / (length * length);
  for (let grade = 1; grade <= GRADES; grade += 1) {
    const share = grade / GRADES;
    // (As far along that part of its way as it is nearest to it.)
    const k = Math.min(share, Math.max(0, along));
    if (Math.hypot(at[0] - way[0] * k, at[1] - way[1] * k, at[2] - way[2] * k) <= reachFor(length * share)) return grade;
  }
  return 0;
}
