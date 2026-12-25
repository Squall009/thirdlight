/**
 * Which picture a view shows of a sprite, and where that picture stands: a sprite sheet's frames as they are drawn, and
 * the side of a figure a view sees.
 *
 * A side is one of eight, 45 degrees apart (`SPRITE_DIRECTIONS`: `front` looks at the player, `right` to the right of
 * the picture). It follows from where the figure faces and from the way the view looks over the ground, not from the way
 * from the camera to the figure: figures that face one way show one side all over the picture, as they stand in one
 * plane with it. Near the border of two sides the last one stays for a little, so a figure or a camera that trembles
 * there does not flicker.
 *
 * What the sheet lacks never leaves a hole: a missing side shows the nearest there is, a missing animation or frame the
 * sheet's first picture. Pure: no three.js and no clock.
 */
import { SPRITE_DIRECTIONS, spriteDirectionFrames, spriteFrame, type SpriteAnimation, type SpriteComponent, type SpriteSheet } from '@thirdlight/project-model';
import type { SpritePicture } from '@thirdlight/runtime';

/** One frame of a sheet as it is drawn. */
export interface PictureFrame {
  readonly page: number;
  /** Its rectangle on the page as shares of the page: x, y (from the top left), width, height. */
  readonly on: readonly [number, number, number, number];
  /** Where it stands round the pivot, metres: left, bottom, width, height. */
  readonly at: readonly [number, number, number, number];
}

/** What a view shows of a sprite. */
export interface ShownFrame {
  readonly frame: PictureFrame;
  /** Flipped left to right about the pivot. */
  readonly mirrored: boolean;
}

/** The space a sheet's pictures take round the pivot at any turn, metres. */
export interface PictureBounds {
  /** The farthest corner. */
  readonly reach: number;
  /** The farthest edge to a side, and the lowest and highest one. */
  readonly side: number;
  readonly bottom: number;
  readonly top: number;
}

const TURN = 2 * Math.PI;
/** The angle of one side to the next. */
const SIDE = TURN / SPRITE_DIRECTIONS.length;
/** How far past the border of two sides the last one stays, as a share of the way from a side to its border. */
const STAYS = 1 / 6;
/** Half way between two sides the one seen from the side wins, by less than any heading shows. */
const TIE = 1e-6;

const awayFrom = (angle: number, side: number): number => {
  const d = Math.abs(angle - side * SIDE) % TURN;
  return (d > Math.PI ? TURN - d : d) - (side % 4 === 2 ? TIE : 0);
};

/**
 * The side of `sides` (places in `SPRITE_DIRECTIONS`, spread evenly) nearest to `angle` (radians: 0 looks at the
 * player, a quarter turn to the picture's right). `last`: the side shown before (-1: none), which stays a little past
 * its border.
 */
export function nearestSide(angle: number, sides: readonly number[], last = -1): number {
  if (sides.includes(last) && awayFrom(angle, last) <= (Math.PI / sides.length) * (1 + STAYS)) return last;
  let best = sides[0]!;
  for (const s of sides) if (awayFrom(angle, s) < awayFrom(angle, best)) best = s;
  return best;
}

/**
 * The view's right on the ground (x, z; length 1) from the camera's world matrix. A view rolled on its side has none:
 * the ground it looks over is what is left.
 */
export function groundRight(camera: ArrayLike<number>, out: [number, number]): [number, number] {
  let x = camera[0]!;
  let z = camera[2]!;
  if (Math.hypot(x, z) < 1e-3 * Math.hypot(x, camera[1]!, z)) {
    // A camera looks along its -Z, and right is a quarter turn from there.
    x = camera[10]!;
    z = -camera[8]!;
  }
  const l = Math.hypot(x, z);
  out[0] = l > 0 ? x / l : 1;
  out[1] = l > 0 ? z / l : 0;
  return out;
}

/** The angle a figure that faces (`x`, `z`) on the ground has to a picture whose right is `right`: 0 looks out of it, a quarter turn to its right. */
export function angleInPicture(x: number, z: number, right: readonly [number, number]): number {
  return Math.atan2(x * right[0] + z * right[1], z * right[0] - x * right[1]);
}

/** Where a picture stands in the world: its pivot, and a metre of it to the right and up. */
export interface PicturePlace {
  readonly pivot: ArrayLike<number>;
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/** Where a ray (`dir` of length 1) meets a picture: how far along it, or null when it passes by. */
export function rayHitsPicture(origin: ArrayLike<number>, dir: ArrayLike<number>, { pivot, right, up }: PicturePlace, { frame, mirrored }: ShownFrame): number | null {
  const out = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
  const slope = dot(dir, out);
  const way = [pivot[0]! - origin[0]!, pivot[1]! - origin[1]!, pivot[2]! - origin[2]!];
  const far = dot(way, out) / slope;
  if (!Number.isFinite(far) || far < 0) return null;
  const at = [dir[0]! * far - way[0]!, dir[1]! * far - way[1]!, dir[2]! * far - way[2]!];
  const [left, bottom, width, height] = frame.at;
  const x = (dot(at, right) / dot(right, right)) * (mirrored ? -1 : 1);
  const y = dot(at, up) / dot(up, up);
  return x >= left && x <= left + width && y >= bottom && y <= bottom + height ? far : null;
}

/** What a sprite shows where no simulation says it: the first picture of what its component starts. */
export function firstPicture(c: Pick<SpriteComponent, 'sheet' | 'animation' | 'frame' | 'direction'>, animations: SpriteSheet['animations']): SpritePicture {
  const known = animations.some((a) => a.name === c.animation) ? c.animation! : (animations[0]?.name ?? null);
  return {
    sheet: c.sheet,
    animation: c.frame === undefined ? known : null,
    step: 0,
    frame: c.frame ?? null,
    direction: c.direction === undefined || c.direction === 'movement' ? 'object' : c.direction,
  };
}

interface Sides {
  /** The sides it has, by their place in `SPRITE_DIRECTIONS`. */
  readonly has: readonly number[];
  readonly frames: ReadonlyMap<number, { readonly frames: readonly PictureFrame[]; readonly mirrored: boolean }>;
}

/** A sheet's frames as they are drawn, found by what a sprite shows. */
export class SheetPictures {
  readonly frames: readonly PictureFrame[];
  readonly bounds: PictureBounds;
  private readonly ids = new Map<string, number>();
  private readonly animations = new Map<string, Sides>();

  constructor(readonly sheet: SpriteSheet) {
    const metres = 1 / sheet.pixelsPerMetre;
    let [reach, side, bottom, top] = [0, 0, 0, 0];
    this.frames = sheet.frames.map((row, i) => {
      const f = spriteFrame(row, sheet.pivot);
      const [width, height] = sheet.pages[f.page]!.size;
      const left = (f.trimX - f.fullW / 2 - f.pivotX) * metres;
      const low = (f.fullH - f.trimY - f.h - f.pivotY) * metres;
      const [w, h] = [f.w * metres, f.h * metres];
      const far = Math.max(Math.abs(left), Math.abs(left + w));
      side = Math.max(side, far);
      bottom = Math.min(bottom, low);
      top = Math.max(top, low + h);
      reach = Math.max(reach, Math.hypot(far, Math.max(Math.abs(low), Math.abs(low + h))));
      this.ids.set(f.id, i);
      return { page: f.page, on: [f.x / width, f.y / height, f.w / width, f.h / height], at: [left, low, w, h] } as const;
    });
    this.bounds = { reach, side, bottom, top };
    for (const a of sheet.animations) this.animations.set(a.name, this.sidesOf(a));
  }

  private sidesOf(a: SpriteAnimation): Sides {
    const frames = new Map<number, { frames: readonly PictureFrame[]; mirrored: boolean }>();
    SPRITE_DIRECTIONS.forEach((d, i) => {
      const of = spriteDirectionFrames(a, d);
      if (of !== null) frames.set(i, { frames: of.frames.map((id) => this.frames[this.ids.get(id)!]!), mirrored: of.mirrored });
    });
    return { has: [...frames.keys()], frames };
  }

  /** Whether the sheet has the animation or the frame `p` names (what it lacks shows the first picture). */
  has(p: Pick<SpritePicture, 'animation' | 'frame'>): boolean {
    if (p.frame !== null) return this.ids.has(p.frame);
    return p.animation === null || this.animations.has(p.animation);
  }

  /** The side `p` shows for a figure at `angle` in the picture (places in `SPRITE_DIRECTIONS`; 0 where it has but one). `last`: the side shown before. */
  side(p: SpritePicture, angle: number, last: number): number {
    const has = this.animationOf(p)?.has;
    if (p.frame !== null || has === undefined || has.length === 1) return has?.[0] ?? 0;
    const own = typeof p.direction === 'string' ? (SPRITE_DIRECTIONS as readonly string[]).indexOf(p.direction) : -1;
    return own < 0 ? nearestSide(angle, has, last) : nearestSide(own * SIDE, has);
  }

  /** The frame `p` shows from `side` (null: the sheet has no frames). */
  show(p: SpritePicture, side: number): ShownFrame | null {
    const own = p.frame === null ? undefined : this.ids.get(p.frame);
    if (own !== undefined) return { frame: this.frames[own]!, mirrored: false };
    const a = this.animationOf(p);
    if (a === undefined) return this.frames.length > 0 ? { frame: this.frames[0]!, mirrored: false } : null;
    const of = a.frames.get(side) ?? a.frames.get(a.has[0]!)!;
    return { frame: of.frames[Math.min(p.step, of.frames.length - 1)]!, mirrored: of.mirrored };
  }

  /** The animation `p` plays: its own, or (it names none there is) the sheet's first. */
  private animationOf(p: SpritePicture): Sides | undefined {
    if (p.frame !== null && this.ids.has(p.frame)) return undefined;
    return (p.animation === null ? undefined : this.animations.get(p.animation)) ?? this.animations.values().next().value;
  }
}
