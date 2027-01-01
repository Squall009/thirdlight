/**
 * How sharp a texture of the voxel material pool is ever seen: the level of its slot that the pictures drawn now can
 * show, by how near its nearest surface lies. Pure.
 *
 * A slot of 4,096 texels a side over a tile of four metres holds a thousand texels a metre. A screen shows that many
 * pixels a metre within a few metres of the eye alone, and of all a town is built of most is further away: its finest
 * level would be read, transcoded and sent for nobody, and it is three quarters of the bytes.
 *
 * At `d` metres from the eye the middle of a picture shows ½ · lines · cot(half its height's angle) / d pixels a metre.
 * Off the middle, at the tangent t from its axis, perspective stretches what it shows: √(1 + t²) times round the axis,
 * and 1 + t² times away from it, which in the corners of a wide picture is more than five times. What stands there
 * passes by, so a slot is filled in two steps: `first` to what is seen round the axis everywhere in the picture (with a
 * margin that covers the other way too over most of it), and when nothing is waited for any more, `whole` to the most
 * its corners show.
 */

/** Pixels a metre covers at one metre from the eye, at the sharpest place of a picture: as far as a slot is filled at first, and in the end. */
export interface PictureSight {
  readonly first: number;
  readonly whole: number;
}

/** How much more than the picture shows round its axis a slot is filled to at first. */
const FIRST_MARGIN = 1.25;
/** Frustum padding for per-box sight so fast camera turns pre-fetch edges before they appear. */
const FRUSTUM_PAD = 1.15;
/** Metres around the eye kept sharp in all directions for instant turn-arounds. */
const CLOSE_TURN_METRES = 4;

/** A perspective picture's eye, orthonormal camera axes (right, up, forward), tangent half-extents, and global sight limits. */
export interface SightView {
  readonly ex: number;
  readonly ey: number;
  readonly ez: number;
  readonly rx: number;
  readonly ry: number;
  readonly rz: number;
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  readonly fx: number;
  readonly fy: number;
  readonly fz: number;
  readonly tx: number;
  readonly ty: number;
  readonly middle: number;
  readonly first: number;
  readonly whole: number;
}

/** Mutable pixels-per-metre demand output for a box across views. */
export interface SightPixels {
  first: number;
  whole: number;
}

function pastHalf(d: number, half: number): number {
  return d > half ? d - half : d < -half ? d + half : 0;
}

/** Build a {@link SightView} from projection and world matrices (null for orthographic or empty lines). */
export function sightView(projection: ArrayLike<number>, matrixWorld: ArrayLike<number>, lines: number, eye?: readonly number[]): SightView | null {
  const sight = pictureSight(projection, lines);
  if (sight === null) return null;
  const rLen = Math.hypot(matrixWorld[0]!, matrixWorld[1]!, matrixWorld[2]!) || 1;
  const uLen = Math.hypot(matrixWorld[4]!, matrixWorld[5]!, matrixWorld[6]!) || 1;
  const fLen = Math.hypot(matrixWorld[8]!, matrixWorld[9]!, matrixWorld[10]!) || 1;
  const tx = (1 + Math.abs(projection[8]!)) / Math.abs(projection[0]!);
  const ty = (1 + Math.abs(projection[9]!)) / Math.abs(projection[5]!);
  const middle = (lines / 2) * Math.abs(projection[5]!);
  return {
    ex: eye !== undefined ? eye[0]! : matrixWorld[12]!,
    ey: eye !== undefined ? eye[1]! : matrixWorld[13]!,
    ez: eye !== undefined ? eye[2]! : matrixWorld[14]!,
    rx: matrixWorld[0]! / rLen,
    ry: matrixWorld[1]! / rLen,
    rz: matrixWorld[2]! / rLen,
    ux: matrixWorld[4]! / uLen,
    uy: matrixWorld[5]! / uLen,
    uz: matrixWorld[6]! / uLen,
    fx: -matrixWorld[8]! / fLen,
    fy: -matrixWorld[9]! / fLen,
    fz: -matrixWorld[10]! / fLen,
    tx,
    ty,
    middle,
    first: sight.first,
    whole: sight.whole,
  };
}

/** Accumulate the pixels-per-metre a world-aligned box covers in `view` seen from `(ox, oy, oz)`. */
export function boxSightAt(view: SightView, ox: number, oy: number, oz: number, cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, from: number, out: SightPixels): void {
  const dx = cx - ox;
  const dy = cy - oy;
  const dz = cz - oz;
  const vx = dx * view.rx + dy * view.ry + dz * view.rz;
  const vy = dx * view.ux + dy * view.uy + dz * view.uz;
  const vz = dx * view.fx + dy * view.fy + dz * view.fz;
  const hxv = hx * Math.abs(view.rx) + hy * Math.abs(view.ry) + hz * Math.abs(view.rz);
  const hyv = hx * Math.abs(view.ux) + hy * Math.abs(view.uy) + hz * Math.abs(view.uz);
  const hzv = hx * Math.abs(view.fx) + hy * Math.abs(view.fy) + hz * Math.abs(view.fz);
  const d = Math.max(0.05, from, Math.hypot(pastHalf(vx, hxv), pastHalf(vy, hyv), pastHalf(vz, hzv)));
  const vzMax = vz + hzv;
  const inFrustum = vzMax > 0 && Math.abs(vx) - hxv <= vzMax * view.tx * FRUSTUM_PAD && Math.abs(vy) - hyv <= vzMax * view.ty * FRUSTUM_PAD;
  if (inFrustum) {
    const zNear = Math.max(0.1, vz - hzv);
    const ax = Math.min(view.tx, (Math.abs(vx) + hxv) / zNear);
    const ay = Math.min(view.ty, (Math.abs(vy) + hyv) / zNear);
    const stretch = 1 + ax * ax + ay * ay;
    const pFirst = Math.min(view.first, view.middle * Math.sqrt(stretch) * FIRST_MARGIN) / d;
    const pWhole = Math.max(pFirst, Math.min(view.whole, view.middle * stretch) / d);
    if (pFirst > out.first) out.first = pFirst;
    if (pWhole > out.whole) out.whole = pWhole;
  } else if (d <= CLOSE_TURN_METRES) {
    const pClose = (view.middle * FIRST_MARGIN) / d;
    if (pClose > out.first) out.first = pClose;
    if (pClose > out.whole) out.whole = pClose;
  }
}

/** The finest level a sampler reads of a texture of `texels` a metre covering `pxPerMetre` screen pixels a metre. */
export function levelSeenPx(texels: number, pxPerMetre: number): number {
  if (!(pxPerMetre > 0)) return Infinity;
  const apixel = texels / pxPerMetre;
  return apixel < 2 ? 0 : Math.floor(Math.log2(apixel));
}

/**
 * What a picture shows, from its camera's projection matrix (column-major elements) and the lines it is drawn with;
 * null: no distance says how sharp (a projection without perspective shows all there is alike).
 */
export function pictureSight(projection: ArrayLike<number>, lines: number): PictureSight | null {
  if (projection[15] !== 0 || !(lines > 0)) return null;
  const x = (1 + Math.abs(projection[8]!)) / Math.abs(projection[0]!);
  const y = (1 + Math.abs(projection[9]!)) / Math.abs(projection[5]!);
  const middle = (lines / 2) * Math.abs(projection[5]!);
  const stretch = 1 + x * x + y * y;
  const first = middle * Math.sqrt(stretch) * FIRST_MARGIN;
  return { first, whole: Math.max(first, middle * stretch) };
}

/** What the sharper of two pictures shows (null: one of them says nothing, so nothing is known of both). */
export function sharperSight(a: PictureSight | null, b: PictureSight | null): PictureSight | null {
  return a === null || b === null ? null : { first: Math.max(a.first, b.first), whole: Math.max(a.whole, b.whole) };
}

/** The finest level a sampler reads of a texture of `texels` a metre (at its level 0) seen from `metres` away, `perMetre` pixels a metre at one metre. */
export function levelSeen(texels: number, metres: number, perMetre: number): number {
  const apixel = (texels * metres) / perMetre;
  return apixel < 2 ? 0 : Math.floor(Math.log2(apixel));
}

/** How near a texture of `texels` a metre has to be for anything finer than `level` to be read of it (metres). */
export function metresFiner(level: number, texels: number, perMetre: number): number {
  return (2 ** level * perMetre) / texels;
}

/** The tiles a pool's materials are laid in: how many texels a metre of each a slot holds, and so what is seen of it. */
export class MaterialTiles {
  /** Each material's largest tile (metres): it holds the fewest texels a metre (null: not known). */
  private of: ((material: number) => number) | null = null;
  private widest = 0;

  /** `materials` are laid in tiles of so many metres from now on (null: not known). */
  lay(materials: Iterable<number>, of: ((material: number) => number) | null): void {
    this.of = of;
    this.widest = 0;
    if (of !== null) for (const m of materials) this.widest = Math.max(this.widest, of(m));
  }

  /** How near one of them has to be for the pictures to show anything finer than `level` of a slot of `edge` texels (metres; null: nothing says). */
  finerWithin(level: number, edge: number, sight: PictureSight | null): number | null {
    return sight === null || this.of === null ? null : metresFiner(level, edge / this.widest, sight.whole);
  }

  /** The finest levels of a slot of `edge` texels the pictures show of `material` from `metres` away: at first, and in the end. */
  seen(material: number, edge: number, metres: number, sight: PictureSight): { readonly first: number; readonly whole: number } {
    const texels = edge / this.of!(material);
    return { first: levelSeen(texels, metres, sight.first), whole: levelSeen(texels, metres, sight.whole) };
  }

  /** The finest levels of a slot of `edge` texels for measured screen pixel densities (`pxPerMetre`). */
  seenPx(material: number, edge: number, firstPx: number, wholePx: number): { readonly first: number; readonly whole: number } {
    const texels = edge / this.of!(material);
    return { first: levelSeenPx(texels, firstPx), whole: levelSeenPx(texels, wholePx) };
  }
}
