/**
 * Cutting a sprite sheet's page into frames by its picture: the parts that
 * stand apart, the cells with nothing in them, and the empty room round a
 * frame.
 *
 * Pixels are RGBA, as large as the page (`SpritePage.size`), so a place in
 * them is a place on the page.
 */
import type { SpriteFrameRow } from '@thirdlight/project-model';
import { spriteFrame } from '@thirdlight/project-model/sprite-sheet-edit';

export interface PagePixels {
  readonly width: number;
  readonly height: number;
  /** Four bytes a pixel, the last its alpha. */
  readonly data: Uint8Array | Uint8ClampedArray;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A part being put together: its corners (the far ones not in it) and how many pixels it has. */
interface Part {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  pixels: number;
}

/** The touching pixels of the picture that are not wholly clear, as parts: a pixel belongs to its eight neighbours. */
function partsOf({ width, height, data }: PagePixels): Part[] {
  const parts: Part[] = [];
  /** Per part: the one it was found to be the same as (itself: none). */
  const same: number[] = [];
  const root = (i: number): number => {
    let r = i;
    while (same[r] !== r) r = same[r]!;
    while (same[i] !== r) [same[i], i] = [r, same[i]!];
    return r;
  };
  // Row by row: a run of pixels joins every run of the row above that it touches.
  let above: { from: number; to: number; part: number }[] = [];
  for (let y = 0; y < height; y++) {
    const here: typeof above = [];
    let k = 0;
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] === 0) continue;
      const from = x;
      while (x < width && data[(y * width + x) * 4 + 3] !== 0) x++;
      let part = -1;
      while (k < above.length && above[k]!.to < from) k++;
      for (let j = k; j < above.length && above[j]!.from <= x; j++) {
        const other = root(above[j]!.part);
        if (part === -1) part = other;
        else if (part !== other) {
          same[other] = part;
          const [a, b] = [parts[part]!, parts[other]!];
          Object.assign(a, { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), pixels: a.pixels + b.pixels });
        }
      }
      if (part === -1) {
        part = parts.length;
        parts.push({ x0: from, y0: y, x1: x, y1: y + 1, pixels: 0 });
        same.push(part);
      }
      const p = parts[part]!;
      p.x0 = Math.min(p.x0, from);
      p.x1 = Math.max(p.x1, x);
      p.y1 = y + 1;
      p.pixels += x - from;
      here.push({ from, to: x, part });
    }
    above = here;
  }
  return parts.filter((_, i) => same[i] === i);
}

export interface IslandOptions {
  /** Parts with fewer clear pixels than this between them are one picture (0: only those whose rectangles overlap). */
  readonly gap?: number;
  /** A picture with fewer pixels than this is left out (a speck). */
  readonly least?: number;
}

/** The pictures of a page that stand apart, each as the rectangle round it, line by line. */
export function islandsOf(pixels: PagePixels, { gap = 0, least = 1 }: IslandOptions = {}): Rect[] {
  let parts = partsOf(pixels);
  const near = (a: Part, b: Part): boolean => Math.max(b.x0 - a.x1, a.x0 - b.x1) < gap && Math.max(b.y0 - a.y1, a.y0 - b.y1) < gap;
  // A picture that took in another has grown, and may now be near a third: until none is near another.
  for (let before = -1; before !== parts.length; ) {
    before = parts.length;
    parts.sort((a, b) => a.y0 - b.y0);
    const kept: Part[] = [];
    /** Those that may still be near a part further down. */
    let open: Part[] = [];
    for (const p of parts) {
      open = open.filter((o) => o.y1 + gap > p.y0);
      const into = open.find((o) => near(o, p));
      if (into === undefined) {
        kept.push(p);
        open.push(p);
        continue;
      }
      Object.assign(into, { x0: Math.min(into.x0, p.x0), y0: Math.min(into.y0, p.y0), x1: Math.max(into.x1, p.x1), y1: Math.max(into.y1, p.y1), pixels: into.pixels + p.pixels });
    }
    parts = kept;
  }
  return inLines(parts.filter((p) => p.pixels >= least).map((p) => ({ x: p.x0, y: p.y0, w: p.x1 - p.x0, h: p.y1 - p.y0 }))).flat();
}

/**
 * Rectangles as they are read: lines from the top, each from the left. One
 * that reaches a quarter of its height into a line belongs to it: a figure
 * that jumps stays with those that stand, and a raised sword does not join
 * the line above.
 */
export function inLines<T extends Rect>(rects: readonly T[]): T[][] {
  const lines: T[][] = [];
  let bottom = Number.NEGATIVE_INFINITY;
  for (const r of [...rects].sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (r.y + r.h / 4 < bottom) {
      lines[lines.length - 1]!.push(r);
      bottom = Math.max(bottom, r.y + r.h);
    } else {
      lines.push([r]);
      bottom = r.y + r.h;
    }
  }
  return lines.map((line) => line.sort((a, b) => a.x - b.x || a.y - b.y));
}

/** Whether a rectangle of the page holds no picture. */
export function isClear({ width, height, data }: PagePixels, r: Rect): boolean {
  for (let y = Math.max(0, r.y); y < Math.min(height, r.y + r.h); y++) {
    for (let x = Math.max(0, r.x); x < Math.min(width, r.x + r.w); x++) if (data[(y * width + x) * 4 + 3] !== 0) return false;
  }
  return true;
}

/** No cell is guessed smaller than this, pixels. */
const LEAST_CELL = 4;

/** The cells a page seems to be drawn in, [width, height]: as many each way as cut no picture and leave no column and no row empty. */
export function guessCell(pictures: readonly Rect[], size: readonly [number, number]): [number, number] {
  const along = (from: (r: Rect) => number, length: (r: Rect) => number, all: number): number => {
    let cell = all;
    for (let n = 2; n <= all / LEAST_CELL; n++) {
      if (all % n !== 0) continue;
      const used = new Set<number>();
      const whole = pictures.every((r) => {
        const at = Math.floor((from(r) * n) / all);
        used.add(at);
        return (from(r) + length(r)) * n <= (at + 1) * all;
      });
      if (whole && used.size === n) cell = all / n;
    }
    return cell;
  };
  return [along((r) => r.x, (r) => r.w, size[0]), along((r) => r.y, (r) => r.h, size[1])];
}

/** The pixels of a rectangle that are not wholly clear, as the rectangle round them (null: there are none). */
export function filledPart({ width, height, data }: PagePixels, r: Rect): Rect | null {
  let [x0, y0, x1, y1] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, -1, -1];
  for (let y = Math.max(0, r.y); y < Math.min(height, r.y + r.h); y++) {
    for (let x = Math.max(0, r.x); x < Math.min(width, r.x + r.w); x++) {
      if (data[(y * width + x) * 4 + 3] === 0) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x + 1);
      y0 = Math.min(y0, y);
      y1 = y + 1;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A row's own pivot, when it has one. */
const pivotOf = (row: SpriteFrameRow): [] | [number, number] => (row.length === 12 ? [row[10], row[11]] : []);

/** A frame without the clear room round its picture: less is drawn of it, and it shows and stands as before (the row itself: there is none, or no picture). */
export function trimmedFrame(row: SpriteFrameRow, pixels: PagePixels): SpriteFrameRow {
  const f = spriteFrame(row);
  const part = filledPart(pixels, f);
  if (part === null || (part.w === f.w && part.h === f.h)) return row;
  const { x, y, w, h } = part;
  return [f.id, f.page, x, y, w, h, f.trimX + x - f.x, f.trimY + y - f.y, f.fullW, f.fullH, ...pivotOf(row)] as SpriteFrameRow;
}

/** A frame with the clear room round its picture again (the row itself: it has it all, or the page ends before it). */
export function untrimmedFrame(row: SpriteFrameRow, size: readonly [number, number]): SpriteFrameRow {
  const f = spriteFrame(row);
  const [x, y] = [f.x - f.trimX, f.y - f.trimY];
  if (row.length === 6 || x < 0 || y < 0 || x + f.fullW > size[0] || y + f.fullH > size[1]) return row;
  const pivot = pivotOf(row);
  return pivot.length === 0 ? [f.id, f.page, x, y, f.fullW, f.fullH] : [f.id, f.page, x, y, f.fullW, f.fullH, 0, 0, f.fullW, f.fullH, ...pivot];
}
