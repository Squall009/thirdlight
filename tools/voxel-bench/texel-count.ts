/**
 * How sharp a flat pattern came out: the share of a picture's pixels that show a mix of two texels instead of one of
 * the pattern's own colours. The pattern is unlit and has few colours, so what the view makes of each (tone mapping,
 * a grade) is one drawn colour, and those are found in the picture itself: the colours most of its pixels have.
 */
import type { Image } from '../../tests/e2e/png';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Rgb = readonly [number, number, number];

/** How far a channel may stray (of 255) and still be the same drawn colour. */
export const SAME_COLOUR = 8;

const near = (a: Rgb, b: Rgb): boolean => Math.abs(a[0] - b[0]) <= SAME_COLOUR && Math.abs(a[1] - b[1]) <= SAME_COLOUR && Math.abs(a[2] - b[2]) <= SAME_COLOUR;

/** The `n` colours most pixels of the box have, each apart from the others. */
export function mainColours(img: Image, box: Box, n: number): Rgb[] {
  const count = new Map<number, number>();
  for (let y = box.y; y < box.y + box.height; y += 1) {
    for (let x = box.x; x < box.x + box.width; x += 1) {
      const [r, g, b] = img.pixel(x, y);
      const k = (r << 16) | (g << 8) | b;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  const out: Rgb[] = [];
  for (const [k] of [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    const c: Rgb = [k >> 16, (k >> 8) & 255, k & 255];
    if (!out.some((o) => near(o, c))) out.push(c);
    if (out.length === n) break;
  }
  return out;
}

/** The share (0–1) of the box's pixels that are none of `colours`. */
export function blendedShare(img: Image, box: Box, colours: readonly Rgb[]): number {
  let blended = 0;
  for (let y = box.y; y < box.y + box.height; y += 1) {
    for (let x = box.x; x < box.x + box.width; x += 1) {
      const [r, g, b] = img.pixel(x, y);
      if (!colours.some((c) => near(c, [r, g, b]))) blended += 1;
    }
  }
  return blended / Math.max(1, box.width * box.height);
}

/** The widths (pixels) of the runs of one colour along a row: even texels give runs of one width. */
export function runWidths(img: Image, y: number, x0: number, x1: number): number[] {
  const out: number[] = [];
  let from = x0;
  for (let x = x0 + 1; x <= x1; x += 1) {
    const [r, g, b] = img.pixel(from, y);
    if (x < x1) {
      const [r2, g2, b2] = img.pixel(x, y);
      if (near([r, g, b], [r2, g2, b2])) continue;
    }
    out.push(x - from);
    from = x;
  }
  return out;
}
