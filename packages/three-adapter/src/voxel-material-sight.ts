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
}
