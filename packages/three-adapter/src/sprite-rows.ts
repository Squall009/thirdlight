/**
 * What each sprite's draw reads: which picture of its page, where that stands round the pivot, the sprite's look, and
 * where it was drawn last, as rows of one texture. It is what lets many sprites draw as one, and what makes a new
 * picture cost a few bytes and no program: a sprite that stands still writes nothing.
 *
 * A texture and not a storage buffer: the vertex stage finds its row by a number, and WebGL 2 reads nothing but
 * textures by a number there.
 *
 * Two values of a row are counts of drawn frames: the frame its picture changed in, and the frame it moved in. The
 * shader compares them with the frame being drawn, so a row says "new" and "moved" for as long as that holds without
 * being written again. A frame that was prepared but not drawn (held for its programs) counts for nothing: the next one
 * prepared is the same frame.
 *
 * The pictures of a split screen see a sprite from several sides. What each sees is its own: every further one has a
 * copy of the rows, of which its draws read the picture, where that stands and the frame it changed in; all else is
 * read from the first one's. A shadow is of what the first picture sees, whichever picture it falls in.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { freshTexture, uploadTextureRegion, type RegionUploadRenderer } from './region-texture';
import type { ShownFrame } from './sprite-pictures';
import { texelTexture } from './texel-texture-node';

const TSL: N = TSLTyped;

/**
 * Texels a row: the picture's rectangle on its page (shares of the page; a mirrored picture's runs from its right edge
 * with a negative width); its rectangle round the pivot (metres: left, bottom, width, height); the look (three packed
 * numbers, and {@link standOf} in the fourth); then the last X axis and the frame the picture changed in, the last Y
 * axis and the frame it moved in, the last place and the way the picture runs for a light ({@link SpriteRows.cast}).
 */
const ROW_TEXELS = 6;
const FLOATS = 4;
const TEXEL_BYTES = FLOATS * Float32Array.BYTES_PER_ELEMENT;
/** Rows a line of the texture: 2,048 lines, the fewest any device allows, hold half a million sprites. */
const ROWS_A_LINE = 256;
const MOST_ROWS = 2048 * ROWS_A_LINE;
const LINE_TEXELS = ROWS_A_LINE * ROW_TEXELS;
/** Drawn frames are counted round (19 hours at 60 a second), far below where a float skips whole numbers. */
const FRAMES_ROUND = 2 ** 22;
/** The frame of something that never happened: older than any count compares with. */
const NEVER = -FRAMES_ROUND;

/** `mesh.userData[SPRITE_ROW_KEY]`: a sprite's row (a batch's copies carry theirs beside their matrices). */
export const SPRITE_ROW_KEY = '__tlSpriteRow';

/**
 * What a draw carries for the row it reads where it is there for further picture `view` alone: the side that one sees
 * may lie on another page than the sprite's own draw has. Which of the two a picture is drawn by, its row says there
 * (`SpriteRows.picture`): in the other, and in every other picture, the quad is a point.
 */
export const drawForView = (row: number, view: number): number => row + view * MOST_ROWS;

/** How a sprite's picture stands, as its row says it. */
export const FACING = { upright: 0, camera: 1, fixed: 2 } as const;

/** A sprite's look as its row holds it (colours as `0xrrggbb`, shares 0-1). */
export interface SpriteLookValues {
  readonly tint: number;
  readonly flash: number;
  readonly flashAmount: number;
  readonly cutoff: number;
  readonly lightWrap: number;
  readonly paletteRow: number;
  /** Depth of field leaves it sharp. */
  readonly inFocus: boolean;
  readonly facing: (typeof FACING)[keyof typeof FACING];
}

/** How a sprite stands (one of four), whether it stays in focus, and its palette row: one whole number, and each of them again from it (the pixel's may be off by a hair). */
export const packedStand = (v: Pick<SpriteLookValues, 'facing' | 'inFocus' | 'paletteRow'>): number => v.facing + (v.inFocus ? 4 : 0) + v.paletteRow * 8;
export const standOf = {
  facing: (stand: N): N => TSL.floor(stand.add(0.5)).mod(4),
  /** 1 or 0. */
  inFocus: (stand: N): N => TSL.floor(stand.add(0.5).div(4)).mod(2),
  paletteRow: (stand: N): N => TSL.floor(stand.add(0.5).div(8)),
};

const byte = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);

/** One row as the vertex stage reads it. */
export interface SpriteRowNodes {
  readonly on: N;
  readonly at: N;
  readonly tint: N;
  readonly flash: N;
  /** Flash amount, cut-off and light wrap. */
  readonly shares: N;
  /** {@link standOf} reads it. */
  readonly stand: N;
  /** Frames drawn since the picture changed (0: it is new; below 0: long ago, the count went round). */
  readonly pictureAge: N;
  /** Whether the last place is that of the frame before this one (else it did not move). */
  readonly moved: N;
  readonly lastX: N;
  readonly lastY: N;
  readonly lastPlace: N;
  /** The way the picture runs for a light, along the ground. */
  readonly runs: N;
}

export class SpriteRows {
  /** The frame prepared now, counted in frames drawn. */
  now = 1;
  /** Lines of rows, and the pictures there is a copy of them for. */
  private lines = 1;
  private views = 1;
  private data = new Float32Array(LINE_TEXELS * FLOATS);
  private texture = this.make();
  /** By line: the texels changed since the last upload, from and to (none: from is past to). */
  private readonly changed: { from: number; to: number }[] = [{ from: LINE_TEXELS, to: 0 }];
  private readonly given: number[] = [];
  private made = 0;
  private readonly table: N = texelTexture(this.texture);
  private readonly frame: N = TSL.uniform(1).setGroup(TSL.renderGroup);
  /** The picture drawn, and the first line of its copy. */
  private readonly view: N = TSL.uniform(0, 'int').setGroup(TSL.renderGroup);
  private readonly line: N = TSL.uniform(0, 'int').setGroup(TSL.renderGroup);

  /** Rows sprites hold. */
  get size(): number {
    return this.made - this.given.length;
  }

  private make(): THREE.DataTexture {
    const t = new THREE.DataTexture(this.data, LINE_TEXELS, this.lines * this.views, THREE.RGBAFormat, THREE.FloatType);
    t.name = 'sprite rows';
    return freshTexture(t);
  }

  /** A row for one sprite. */
  take(): number {
    const row = this.given.pop() ?? this.made++;
    if (row >= this.lines * ROWS_A_LINE) this.resize(this.lines * 2, this.views);
    // A row given back still says when its last sprite moved and changed, and what the further pictures saw.
    this.write(row, 3, NEVER, 3);
    this.write(row, 4, NEVER, 3);
    for (let view = 1; view < this.views; view += 1) this.picture(row, null, view);
    return row;
  }

  give(row: number): void {
    this.given.push(row);
  }

  /** Room for what `views` pictures see (the first one's number is 0). */
  hold(views: number): void {
    if (views > this.views) this.resize(this.lines, views);
  }

  private resize(lines: number, views: number): void {
    const [had, has] = [this.lines, lines].map((n) => n * LINE_TEXELS * FLOATS) as [number, number];
    const data = new Float32Array(has * views);
    for (let v = 0; v < this.views; v += 1) data.set(this.data.subarray(v * had, (v + 1) * had), v * has);
    [this.data, this.lines, this.views] = [data, lines, views];
    const old = this.texture;
    this.texture = this.make();
    this.table.value = this.texture;
    old.dispose();
    this.enter(0);
    while (this.changed.length < lines * views) this.changed.push({ from: LINE_TEXELS, to: 0 });
    // Made anew it is sent whole.
    for (const c of this.changed) [c.from, c.to] = [LINE_TEXELS, 0];
  }

  /** Picture number `view` is drawn next (between frames: the first). */
  enter(view: number): void {
    const held = view < this.views ? view : 0;
    this.view.value = held;
    this.line.value = held * this.lines;
  }

  private touch(row: number, texel: number, view = 0): number {
    const line = Math.floor(row / ROWS_A_LINE) + view * this.lines;
    const x = (row % ROWS_A_LINE) * ROW_TEXELS + texel;
    const c = this.changed[line]!;
    c.from = Math.min(c.from, x);
    c.to = Math.max(c.to, x + 1);
    return (line * LINE_TEXELS + x) * FLOATS;
  }

  private write(row: number, texel: number, v: number, part: number, view = 0): void {
    this.data[this.touch(row, texel, view) + part] = v;
  }

  /**
   * The picture `row` shows from this frame on in picture `view` (null: nothing). `apart`: by the draw that is there
   * for that one alone ({@link drawForView}), its height below 0 saying so.
   */
  picture(row: number, shown: ShownFrame | null, view = 0, apart = false): void {
    const [x, y, w, h] = shown?.frame.on ?? [0, 0, 0, 0];
    const [left, bottom, width, height] = shown?.frame.at ?? [0, 0, 0, 0];
    const mirrored = shown?.mirrored === true;
    this.data.set(mirrored ? [x + w, y, -w, h] : [x, y, w, h], this.touch(row, 0, view));
    this.data.set([mirrored ? -(left + width) : left, bottom, width, apart ? -height : height], this.touch(row, 1, view));
    this.write(row, 3, this.now, 3, view);
  }

  /** What `row` shows is new in this frame, in every picture: nothing drawn before counts for it. */
  renew(row: number): void {
    for (let view = 0; view < this.views; view += 1) this.write(row, 3, this.now, 3, view);
  }

  look(row: number, v: SpriteLookValues): void {
    this.data.set([v.tint, v.flash, byte(v.flashAmount) * 65536 + byte(v.cutoff) * 256 + byte(v.lightWrap), packedStand(v)], this.touch(row, 2));
  }

  /** `row`'s sprite stands elsewhere in this frame than it was drawn last: its world matrix then. */
  moved(row: number, last: ArrayLike<number>): void {
    for (let i = 0; i < 3; i += 1) {
      this.write(row, 3, last[i]!, i);
      this.write(row, 4, last[4 + i]!, i);
      this.write(row, 5, last[12 + i]!, i);
    }
    this.write(row, 4, this.now, 3);
  }

  /**
   * The way `row`'s picture runs where it is turned to a light and not to the view: the angle of its right on the
   * ground, from +X toward +Z. A shadow is drawn where no view is known, and may be kept while the view turns.
   */
  cast(row: number, angle: number): void {
    this.write(row, 5, angle, 3);
  }

  /** Send what changed; the bytes it took. */
  upload(renderer: RegionUploadRenderer): number {
    let bytes = 0;
    this.changed.forEach((c, line) => {
      if (c.from >= c.to) return;
      const at = (line * LINE_TEXELS + c.from) * FLOATS;
      const width = c.to - c.from;
      bytes += uploadTextureRegion(renderer, this.texture, this.data.subarray(at, at + width * FLOATS), { x: c.from, y: line, z: 0, width, height: 1, depth: 1 }, TEXEL_BYTES);
      [c.from, c.to] = [LINE_TEXELS, 0];
    });
    return bytes;
  }

  /** The frame prepared is on the screen: what comes now belongs to the next. */
  drawn(): void {
    this.now = this.now + 1 < FRAMES_ROUND ? this.now + 1 : 1;
    this.frame.value = this.now;
  }

  /** The values a draw reads by its number `draw` ({@link SPRITE_ROW_KEY}, a whole number as a float), vertex stage only; `shadow`: in a shadow pass. */
  nodes(draw: N, shadow = false): SpriteRowNodes {
    const id = TSL.int(draw.add(0.5)).toVar();
    const at = id.mod(MOST_ROWS).toVar();
    const first = TSL.ivec2(at.mod(ROWS_A_LINE).mul(ROW_TEXELS), at.div(ROWS_A_LINE)).toVar();
    const texel = (i: number): N => this.table.load(first.add(TSL.ivec2(i, 0))).toVar();
    const [look, x, y, last] = [2, 3, 4, 5].map(texel) as [N, N, N, N];
    // What the picture drawn sees of its own.
    const seen = (i: number): N => (shadow ? texel(i) : this.table.load(first.add(TSL.ivec2(i, this.line))).toVar());
    const [on, stands] = [seen(0), seen(1)];
    const alone = id.div(MOST_ROWS);
    const drawn = TSL.select(shadow ? alone.equal(0) : TSL.select(stands.w.lessThan(0), alone.equal(this.view), alone.equal(0)), 1, 0);
    /** Part `i` of three bytes packed in a float, 0-1. */
    const part = (packed: N, i: number): N => TSL.float(TSL.uint(packed).shiftRight(TSL.uint(16 - 8 * i)).bitAnd(TSL.uint(255))).div(255);
    const bytes = (packed: N): N => TSL.vec3(part(packed, 0), part(packed, 1), part(packed, 2));
    return {
      on,
      at: TSL.vec4(stands.xyz, TSL.abs(stands.w)).mul(drawn),
      tint: TSL.sRGBTransferEOTF(bytes(look.x)),
      flash: TSL.sRGBTransferEOTF(bytes(look.y)),
      shares: bytes(look.z),
      stand: look.w,
      pictureAge: this.frame.sub(seen(3).w),
      moved: y.w.equal(this.frame),
      lastX: x.xyz,
      lastY: y.xyz,
      lastPlace: last.xyz,
      runs: TSL.vec3(TSL.cos(last.w), 0, TSL.sin(last.w)),
    };
  }

  dispose(): void {
    this.texture.dispose();
  }
}
