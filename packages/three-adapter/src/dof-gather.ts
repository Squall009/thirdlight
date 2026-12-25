/**
 * What is out of focus and where it goes: the arithmetic of the depth of field (`post-dof.ts` draws it), written once
 * over `ScalarOps`, so tests run the same steps on numbers.
 *
 * Each point of a thing out of focus is seen as a disc, the wider the further the thing is from the focus. A pixel
 * takes the points whose discs reach it, and keeps what it takes in two layers:
 *
 * - what is nearer than the focus lies over everything its discs reach, thin at its edge and thinning outward;
 * - what is further than the focus stays behind what is not blurred: a pixel of it takes only its like, no further
 *   than its own disc, so the colour of a sharp thing in front never runs into it.
 *
 * What always stays sharp (a sprite marked so) is in neither layer, whatever its distance. Only a blurred thing that
 * stands before it lies over it ({@link dofBefore}).
 *
 * Distances are metres from the camera along the view, radii are texels of the picture the layers are gathered in,
 * which is half the size of the frame's.
 */
import { smoothstepSteps, type ScalarOps } from '@thirdlight/shared';

/** What is sharp, how far from it the blur is full (m), and how wide it is then. */
export interface DofLens<F> {
  readonly focus: F;
  readonly range: F;
  readonly radius: F;
}

/** Colour added up by shares: `rgb / share` is its mean. */
export interface DofSum<F> {
  readonly rgb: F;
  readonly share: F;
}

/** A texel of what may be blurred. */
export interface DofTexel<F> {
  /** How far away it is; 0: nothing is there; below 0: all of it stays sharp, that far away. */
  readonly at: F;
  /** How far its blur reaches; below 0: it is nearer than the focus. */
  readonly circle: F;
  /** How much of the texel it covers: less than all of it at a thing's edge, which else would move by whole texels. */
  readonly part: F;
}

/** A pixel of the frame: its colour (times its alpha), how far away it is, and whether it always stays sharp. */
export interface DofPixel<F, B> {
  readonly rgb: F;
  readonly alpha: F;
  readonly at: F;
  readonly keeps: B;
}

/** From where to where blur comes in: under half a pixel of the frame nobody sees it, at one and a half it is all there. */
export const DOF_SEEN = Object.freeze({ from: 0.25, full: 0.75 });
/** A texel's own reach: a disc narrower than it covers it all the same (π r² = 1). */
const TEXEL_REACH = 0.6;
/** How much further away what stays sharp must be than a blurred thing before that lies over it (m): the ground at a figure's feet does not. */
export const DOF_BEFORE = Object.freeze({ from: 0.25, full: 0.5 });
/** Farther than anything drawn. */
export const DOF_FAR_AWAY = 60_000;

const abs = <F, B>(o: ScalarOps<F, B>, v: F): F => o.max(v, o.sub(o.n(0), v));
const mean = <F, B>(o: ScalarOps<F, B>, s: DofSum<F>): F => o.div(s.rgb, o.max(s.share, o.n(1e-9)));
/** The share of a blur that reaches so far which is seen. */
const seen = <F, B>(o: ScalarOps<F, B>, reach: F): F => smoothstepSteps(o, o.n(DOF_SEEN.from), o.n(DOF_SEEN.full), reach);
/** Whether it is blurred by being nearer than the focus. */
const isNear = <F, B>(o: ScalarOps<F, B>, circle: F): B => o.lt(circle, o.n(-DOF_SEEN.from));
/** How much of a texel `away` from its middle a disc covers. */
const covers = <F, B>(o: ScalarOps<F, B>, reach: F, away: F): F => o.min(o.max(o.add(o.sub(reach, away), o.n(0.5)), o.n(0)), o.n(1));
/** What a point's disc leaves on a texel `away` from it: it spreads the point's light over all it covers. */
const spread = <F, B>(o: ScalarOps<F, B>, reach: F, away: F): F => {
  const wide = o.max(reach, o.n(TEXEL_REACH));
  return o.div(covers(o, reach, away), o.mul(wide, wide));
};

/** How far the blur of something `at` metres away reaches (below 0: it is nearer than the focus); what is not there, or stays sharp, has none. */
export function dofCircle<F, B>(o: ScalarOps<F, B>, at: F, lens: DofLens<F>): F {
  const off = o.sub(at, lens.focus);
  const reach = o.mul(smoothstepSteps(o, o.n(0), lens.range, abs(o, off)), lens.radius);
  return o.select(o.lt(o.n(0), at), o.select(o.lt(off, o.n(0)), o.sub(o.n(0), reach), reach), o.n(0));
}

/**
 * What of a square of the frame's pixels may be blurred, as one texel: only that, by how far its blur reaches, what is
 * near before the rest, and how much of the square (`part`) it covers.
 */
export function dofSource<F, B>(o: ScalarOps<F, B>, pixels: readonly DofPixel<F, B>[], lens: DofLens<F>): { readonly rgb: F; readonly at: F; readonly part: F } {
  const [zero, one] = [o.n(0), o.n(1)];
  let [nearPart, restPart] = [zero, zero];
  let [near, rest]: DofSum<F>[] = [{ rgb: zero, share: zero }, { rgb: zero, share: zero }];
  let [nearAt, restAt, keptAt, plain] = [o.n(DOF_FAR_AWAY), zero, zero, zero];
  for (const p of pixels) {
    const circle = dofCircle(o, p.at, lens);
    const at = o.min(p.at, o.n(DOF_FAR_AWAY));
    // What is in focus counts a little: where nothing is blurred it is what there is.
    const share = o.select(p.keeps, zero, o.select(o.lt(zero, p.alpha), o.add(abs(o, circle), o.n(1e-5)), zero));
    const before = isNear(o, circle);
    const [n, r] = [o.select(before, share, zero), o.select(before, zero, share)];
    near = { rgb: o.add(near!.rgb, o.mul(p.rgb, n)), share: o.add(near!.share, o.mul(p.alpha, n)) };
    rest = { rgb: o.add(rest!.rgb, o.mul(p.rgb, r)), share: o.add(rest!.share, o.mul(p.alpha, r)) };
    nearAt = o.min(nearAt!, o.select(o.lt(zero, n), at, nearAt!));
    restAt = o.max(restAt!, o.select(o.lt(zero, r), at, zero));
    keptAt = o.max(keptAt!, o.select(p.keeps, at, zero));
    nearPart = o.add(nearPart!, o.select(o.lt(zero, n), o.n(1 / pixels.length), zero));
    restPart = o.add(restPart!, o.select(o.lt(zero, r), o.n(1 / pixels.length), zero));
    plain = o.add(plain!, o.mul(p.rgb, o.n(1 / pixels.length)));
  }
  const [hasNear, hasRest] = [o.lt(zero, near!.share), o.lt(zero, rest!.share)];
  return {
    rgb: o.select(hasNear, mean(o, near!), o.select(hasRest, mean(o, rest!), plain!)),
    at: o.select(hasNear, nearAt!, o.select(hasRest, restAt!, o.sub(zero, keptAt!))),
    part: o.select(hasNear, nearPart!, o.select(hasRest, restPart!, one)),
  };
}

/** What is near about a pixel: how far that blurs at most, and how far away the nearest blurred thing is. */
export interface DofAbout<F> {
  readonly near: F;
  readonly nearest: F;
}

/** What a texel gives to a pixel's two layers, and what it would give the near one if something near were all over it: the near layer's share is of that. */
export interface DofGives<F> {
  readonly near: F;
  readonly far: F;
  readonly of: F;
}

/** What a pixel gives to its own two layers. */
export function dofOwn<F, B>(o: ScalarOps<F, B>, here: DofTexel<F>, about: DofAbout<F>): DofGives<F> {
  const [zero, own, near] = [o.n(0), abs(o, here.circle), isNear(o, here.circle)];
  const of = spread(o, o.select(near, own, about.near), zero);
  return { near: o.select(near, o.mul(o.mul(here.part, seen(o, own)), of), zero), far: o.select(near, zero, o.select(o.lt(zero, here.at), o.n(1), zero)), of };
}

/** What the texel `tap`, `away` from a pixel, gives to that pixel's two layers. */
export function dofTap<F, B>(o: ScalarOps<F, B>, here: DofTexel<F>, tap: DofTexel<F>, away: F, about: DofAbout<F>): DofGives<F> {
  const zero = o.n(0);
  const [own, reach, at] = [abs(o, here.circle), abs(o, tap.circle), abs(o, tap.at)];
  const [near, ofNear] = [isNear(o, tap.circle), isNear(o, here.circle)];
  const disc = spread(o, reach, away);
  // Through the thin edge of a near thing shows what is further away than it, sharp or not.
  const behind = o.select(o.lt(here.at, at), covers(o, own, away), zero);
  // Among far things each blurs over the next, but never further over one than that one is blurred itself.
  const beside = o.select(o.lt(zero, tap.circle), covers(o, o.min(reach, own), away), zero);
  // Whether something near goes on behind what stands before it, nobody knows: that counts neither way.
  const open = o.select(o.lt(o.select(ofNear, here.at, about.nearest), at), spread(o, o.select(ofNear, own, about.near), away), zero);
  return {
    near: o.select(near, o.mul(o.mul(tap.part, seen(o, reach)), disc), zero),
    far: o.select(near, zero, o.select(ofNear, behind, beside)),
    of: o.select(near, o.select(ofNear, disc, spread(o, about.near, away)), open),
  };
}

/**
 * A pixel's two layers from the sums of what its taps give. The near one is as thick as the share of the disc that near
 * things take. The far one is what takes the pixel's own place: for something near what is behind it, as thick as the
 * share of the disc that leaves open; for something far its like, as thick as that is blurred.
 */
export function dofLayers<F, B>(o: ScalarOps<F, B>, here: DofTexel<F>, near: DofSum<F>, far: DofSum<F>, of: F): { readonly near: DofSum<F>; readonly far: DofSum<F> } {
  const [zero, one] = [o.n(0), o.n(1)];
  const cover = shareOf(o, near, of);
  const own = abs(o, here.circle);
  const wide = o.max(own, o.n(TEXEL_REACH));
  const behind = o.min(o.div(far.share, o.max(o.mul(o.mul(wide, wide), of), o.n(1e-9))), one);
  const thick = o.select(o.lt(zero, far.share), o.select(isNear(o, here.circle), behind, o.min(own, one)), zero);
  return { near: { rgb: o.mul(mean(o, near), cover), share: cover }, far: { rgb: o.mul(mean(o, far), thick), share: thick } };
}
const shareOf = <F, B>(o: ScalarOps<F, B>, sum: DofSum<F>, of: F): F => o.min(o.div(sum.share, o.max(of, o.n(1e-9))), o.n(1));

/** A pixel that may be blurred, with its layers: as much of it as is blurred gives way to them, the near one over the far one. */
export function dofShown<F, B>(o: ScalarOps<F, B>, p: DofPixel<F, B>, near: DofSum<F>, far: DofSum<F>, lens: DofLens<F>): { readonly rgb: F; readonly alpha: F } {
  const [zero, one] = [o.n(0), o.n(1)];
  const circle = dofCircle(o, p.at, lens);
  const gone = o.select(o.lt(o.n(1e-3), far.share), seen(o, abs(o, circle)), zero);
  const left = o.sub(one, near.share);
  // Something near is in the near layer itself: only what that leaves of its blur is what is behind it.
  const behind = o.select(isNear(o, circle), o.max(o.sub(gone, near.share), zero), o.mul(gone, left));
  const rgb = o.add(near.rgb, o.add(o.mul(o.mul(mean(o, far), p.alpha), behind), o.mul(p.rgb, o.sub(left, behind))));
  return { rgb, alpha: o.add(near.share, o.mul(p.alpha, left)) };
}

/** What the texel `tap`, `away` from a pixel that stays sharp `at` metres off, leaves on it, if it stands before it; of what it would if the widest disc about (`wide`) were there. */
export function dofBefore<F, B>(o: ScalarOps<F, B>, at: F, tap: DofTexel<F>, away: F, wide: F): { readonly share: F; readonly of: F } {
  const zero = o.n(0);
  const reach = abs(o, tap.circle);
  const before = smoothstepSteps(o, o.n(DOF_BEFORE.from), o.n(DOF_BEFORE.full), o.sub(at, tap.at));
  const share = o.mul(o.mul(o.mul(before, tap.part), seen(o, reach)), spread(o, reach, away));
  return { share: o.select(o.lt(zero, tap.at), share, zero), of: spread(o, wide, away) };
}

/** A pixel that stays sharp, under what `dofBefore` summed up. */
export function dofUnder<F, B>(o: ScalarOps<F, B>, p: DofPixel<F, B>, before: DofSum<F>, of: F): { readonly rgb: F; readonly alpha: F } {
  const cover = shareOf(o, before, of);
  const left = o.sub(o.n(1), cover);
  return { rgb: o.add(o.mul(mean(o, before), cover), o.mul(p.rgb, left)), alpha: o.add(cover, o.mul(p.alpha, left)) };
}

/** How wide a tile is whose widest disc has `radius`: as wide as that, so what blurs over a pixel is in its tile or in one beside it. */
export const dofTileSide = (radius: number): number => Math.max(DOF_TILE_MIN, Math.ceil(radius));
/** The least a tile is wide. */
export const DOF_TILE_MIN = 8;

/** Taps of a pixel whose layers reach `reach` texels. */
export function dofTaps<F, B>(o: ScalarOps<F, B>, reach: F): F {
  return o.floor(o.min(o.max(o.add(o.n(6), o.mul(o.n(2), reach)), o.n(8)), o.n(DOF_TAPS_MAX)));
}
/** The most taps a pixel takes, and those of a pixel that stays sharp behind something blurred: nothing evens those out after it. */
export const DOF_TAPS_MAX = 56;
export const DOF_BEFORE_TAPS = 48;
/** Neighbours take turns with the points of one spiral: this many of them (3 × 3, whose layers are then evened out) hold it whole. */
export const DOF_PHASES = 9;
