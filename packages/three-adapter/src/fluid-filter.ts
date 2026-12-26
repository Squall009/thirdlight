/**
 * How much of a fluid's moving surface one pixel can show, so that water
 * near and water far off is one surface seen from two distances.
 *
 * A wave (and the detail pattern over the waves) leaves the drawn normal as a
 * pixel comes to cover more than a quarter of its length and is gone at half
 * of it: past that it could only flicker. What leaves is not thrown away:
 * the slopes a pixel averages spread its highlights and its reflections, so
 * their variance widens the roughness in the normal's place ({@link rougher};
 * Bruneton, Neyret and Holzschuch 2010, "Real-time Realistic Ocean Lighting
 * using Seamless Transitions from Geometry to BRDF"). Calm water stays a
 * mirror to the horizon; choppy water turns to the broad sheen it has there.
 *
 * What a pixel covers of the water is far longer along the view than across
 * it, so a wave running across the view stays long after one running along
 * it is gone ({@link footprintAlong}).
 *
 * A surface raised in waves also shows an eye more of the slopes that lean
 * its way than of those that lean from it, and none of those that face away.
 * Where the waves are its own shape that comes by itself. Where they are in
 * its normal alone, it is done in the pixel, or water drawn flat would lie
 * in soft wide patches, bright with the low sky, that the same water raised
 * never shows: the wave is read where the view ray would have met it
 * ({@link raisedView}), and what that leaves to do at a low view, where a
 * ray passes over whole waves, the normal is turned by ({@link facingEye}).
 */
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';

const TSL: N = TSLTyped;
const { abs, cameraPosition, cameraProjectionMatrix, float, inverseSqrt, max, normalize, screenSize, select, smoothstep, sqrt, vec2, vec3 } = TSL;

/** The pixels a footprint is counted as: the picture is put together from several jittered frames, which show a little more than one can. */
const FOOTPRINT_PIXELS = 0.5;
/** The footprint's share of a wave's length, squared, up to which the wave is drawn whole, and from which it is not drawn. */
const SHOWN_WHOLE = 1 / 16;
const SHOWN_NONE = 1 / 4;
/** The least sine, squared, of the view's angle to the water a footprint is worked out for (at the horizon it has no end). */
const LEAST_SINE2 = 1e-6;

/** What a pixel covers of the level water at a point. */
export interface FluidFootprint {
  /** Metres, squared: across the view, and along it over the ground. */
  readonly across2: N;
  readonly along2: N;
  /** The view's way over the ground (unit x and z), and how steeply it meets the water (metres up a metre over the ground). */
  readonly dirX: N;
  readonly dirZ: N;
  readonly rise: N;
}

/** What a pixel covers of the level water at `world` (metres; either stage). */
export function fluidFootprint(world: N): FluidFootprint {
  const to = world.sub(cameraPosition);
  const ground2 = to.x.mul(to.x).add(to.z.mul(to.z));
  const d2 = ground2.add(to.y.mul(to.y));
  // Metres a pixel covers a metre from a lens; without a lens (an orthographic view) as many at any distance.
  const pixel = float(2 * FOOTPRINT_PIXELS).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y));
  const lens = cameraProjectionMatrix.element(3).w.equal(0);
  const across2 = pixel.mul(pixel).mul(select(lens, d2, float(1)));
  const along2 = across2.mul(select(lens, d2.div(max(to.y.mul(to.y), d2.mul(LEAST_SINE2))), float(1)));
  const inv = inverseSqrt(max(ground2, 1e-6));
  return { across2, along2, dirX: to.x.mul(inv), dirZ: to.z.mul(inv), rise: abs(to.y).mul(inv) };
}

/** How far a way over the ground (unit x and z) is the view's own: the cosine between them, squared. */
export function alongView2(f: FluidFootprint, ux: N, uz: N): N {
  const c = ux.mul(f.dirX).add(uz.mul(f.dirZ));
  return c.mul(c);
}

/** Metres, squared, the footprint covers along a way over the ground that is `way2` the view's own ({@link alongView2}). */
export const footprintAlong = (f: FluidFootprint, way2: N): N => f.across2.add(f.along2.sub(f.across2).mul(way2));

/** The share (1 whole … 0 none) of a pattern `length2` metres long, squared, that a pixel covering `foot2` metres, squared, along it shows. */
export function shownShare(foot2: N, length2: N): N {
  return float(1).sub(smoothstep(SHOWN_WHOLE, SHOWN_NONE, foot2.div(length2)));
}

/** `roughness` widened by the variance of the slopes (both ways over the ground together) a pixel averages instead of drawing. */
export function rougher(roughness: N, variance: N): N {
  const r2 = roughness.mul(roughness);
  return sqrt(sqrt(r2.mul(r2).add(variance)));
}

/** How a view ray meets waves that are not the surface's own shape. */
export interface RaisedView {
  /** Metres to take off the level surface's point at the pixel for the still point whose wave the ray meets (vec2 x, z). */
  readonly shift: N;
  /** The share (0 looking down … 1 along the water) of what such waves do to the slopes an eye sees that the shift does not. */
  readonly left: N;
}

/**
 * The view of waves drawn on a flat surface at a pixel of footprint `foot`, which would raise its point by `height` and
 * move it by `dx` and `dz` (metres; `below`: 1 where the eye is under the surface, else 0). A ray that comes to the
 * level at a point has met a wave of height h before it, h over its rise away. The lower the view, the farther; past
 * the point where it would pass over the next wave one step tells nothing, so the rise is taken no lower than twice the
 * spread of the slopes (`spread2`: their variance along the view), and the waves keep their order.
 */
export function raisedView(foot: FluidFootprint, spread2: N, height: N, dx: N, dz: N, below: N): RaisedView {
  const low2 = spread2.mul(4);
  const reach2 = max(foot.rise.mul(foot.rise).add(low2), 1e-8);
  const back = height.mul(inverseSqrt(reach2)).mul(float(1).sub(below.mul(2)));
  return { shift: vec2(dx.add(foot.dirX.mul(back)), dz.add(foot.dirZ.mul(back))), left: low2.div(reach2) };
}

/** How squarely the slope of `normal` (world, upward; any length) faces the eye: the view's rise less the slope's own fall away from it (negative: it faces away). */
const facing = (normal: N, foot: FluidFootprint, below: N): N => foot.rise.sub(normal.x.mul(foot.dirX).add(normal.z.mul(foot.dirZ)).div(normal.y).mul(float(1).sub(below.mul(2))));

/**
 * How squarely it is seen to, among slopes of variance `spread2` along the view that are not the surface's own shape:
 * (A + √(A² + 4 · spread2)) / 2 of A as it lies. Never away; on the mean what a normal spread of slopes shows of itself,
 * each counted by the picture it fills; A itself where the eye looks down on them or there are none.
 */
const facingSeen = (faces: N, spread2: N): N => faces.add(sqrt(faces.mul(faces).add(spread2.mul(4)))).mul(0.5);

/** The unit normal of the slopes an eye sees of a wavy surface at a pixel of footprint `foot`: `normal` (world, upward; any length) turned toward the eye until it faces it as {@link facingSeen} says. */
export function facingEye(normal: N, foot: FluidFootprint, spread2: N, below: N): N {
  const faces = facing(normal, foot, below);
  const turn = facingSeen(faces, spread2).sub(faces).mul(normal.y).mul(float(1).sub(below.mul(2)));
  return normalize(normal.sub(vec3(foot.dirX.mul(turn), 0, foot.dirZ.mul(turn))));
}

/** The footprint of the pixel on a slope of the surface (`normal`, among others of variance `spread2` as {@link facingEye}'s) in place of the level: shorter where it leans toward the eye. */
export function footprintOn(foot: FluidFootprint, normal: N, spread2: N, below: N): FluidFootprint {
  const face = facingSeen(facing(normal, foot, below), spread2);
  const along2 = foot.across2.mul(max(foot.rise.mul(foot.rise).add(1).div(max(face.mul(face), LEAST_SINE2)), 1));
  return { ...foot, along2 };
}
