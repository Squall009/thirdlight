/**
 * The sheet editor's view of a page: how far it is zoomed and where, which
 * frame lies under the pointer, and what a drag makes of a rectangle.
 *
 * Canvas places are device pixels, page places the page's own. A page pixel
 * is a whole number of device pixels wide from one up, so every one is as
 * large as the next on any display.
 */
import type { SpriteFrameRow } from '@thirdlight/project-model';

import type { Rect } from './sprite-cut';

export const PAGE_ZOOMS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48] as const;

export interface PageView {
  /** Device pixels a page pixel. */
  readonly zoom: number;
  /** The place of the page at the canvas's top left corner. */
  readonly x: number;
  readonly y: number;
}

type Place = readonly [x: number, y: number];

/** Room left round a page that is fitted into the canvas, device pixels. */
const MARGIN = 16;

export const toPage = (v: PageView, [x, y]: Place): Place => [v.x + x / v.zoom, v.y + y / v.zoom];
export const toCanvas = (v: PageView, [x, y]: Place): Place => [(x - v.x) * v.zoom, (y - v.y) * v.zoom];

/** The whole page in the middle of the canvas, as large as fits. */
export function fitPage(size: Place, canvas: Place): PageView {
  const room = Math.min((canvas[0] - 2 * MARGIN) / size[0], (canvas[1] - 2 * MARGIN) / size[1]);
  const zoom = PAGE_ZOOMS.filter((z) => z <= room).at(-1) ?? PAGE_ZOOMS[0];
  // On a whole device pixel: the page's own would fall between two.
  const at = (i: 0 | 1): number => -Math.floor((canvas[i] - size[i] * zoom) / 2) / zoom;
  return { zoom, x: at(0), y: at(1) };
}

/** One zoom nearer (`steps` 1) or farther (-1), with the place under `at` staying where it is. */
export function zoomPage(v: PageView, steps: number, at: Place): PageView {
  const now = PAGE_ZOOMS.findIndex((z) => z >= v.zoom);
  const zoom = PAGE_ZOOMS[Math.max(0, Math.min(PAGE_ZOOMS.length - 1, now + steps))]!;
  const [x, y] = toPage(v, at);
  return { zoom, x: Math.round(x * zoom - at[0]) / zoom, y: Math.round(y * zoom - at[1]) / zoom };
}

/** Moved by a drag of so many device pixels. */
export const panPage = (v: PageView, [dx, dy]: Place): PageView => ({ zoom: v.zoom, x: v.x - Math.round(dx) / v.zoom, y: v.y - Math.round(dy) / v.zoom });

export const rectOfRow = (row: SpriteFrameRow): Rect => ({ x: row[2], y: row[3], w: row[4], h: row[5] });

/** The frame at a place of the page: of several the smallest, which a larger one would hide otherwise. */
export function frameAt(frames: readonly SpriteFrameRow[], [x, y]: Place): SpriteFrameRow | null {
  let best: SpriteFrameRow | null = null;
  for (const f of frames) {
    if (x < f[2] || y < f[3] || x >= f[2] + f[4] || y >= f[3] + f[5]) continue;
    if (best === null || f[4] * f[5] < best[4] * best[5]) best = f;
  }
  return best;
}

/** The frames a rectangle touches. */
export function framesIn(frames: readonly SpriteFrameRow[], r: Rect): string[] {
  return frames.filter((f) => f[2] < r.x + r.w && r.x < f[2] + f[4] && f[3] < r.y + r.h && r.y < f[3] + f[5]).map((f) => f[0]);
}

/** The whole pixels between two places, both inside the page. */
export function rectBetween(a: Place, b: Place, size: Place): Rect {
  const low = (i: 0 | 1): number => Math.max(0, Math.min(size[i] - 1, Math.floor(Math.min(a[i], b[i]))));
  const high = (i: 0 | 1): number => Math.max(1, Math.min(size[i], Math.ceil(Math.max(a[i], b[i]))));
  const [x, y] = [low(0), low(1)];
  return { x, y, w: Math.max(1, high(0) - x), h: Math.max(1, high(1) - y) };
}

/** The part of a rectangle a drag takes hold of: which edges move (-1 left or top, 1 right or bottom). */
export type Grip = readonly [across: -1 | 0 | 1, down: -1 | 0 | 1];
export const GRIPS: readonly Grip[] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/** Where a grip of a rectangle is drawn. */
export const gripPlace = (v: PageView, r: Rect, [i, j]: Grip): Place => toCanvas(v, [r.x + (r.w * (i + 1)) / 2, r.y + (r.h * (j + 1)) / 2]);

/** The grip under a canvas place (`reach`: how near, device pixels). */
export function gripAt(v: PageView, r: Rect, at: Place, reach: number): Grip | null {
  return GRIPS.find((g) => gripPlace(v, r, g).every((p, i) => Math.abs(p - at[i]!) <= reach)) ?? null;
}

/** A rectangle with the edges of a grip dragged by so many page pixels: none shorter than one. */
export function dragGrip(r: Rect, [i, j]: Grip, [dx, dy]: Place): Rect {
  const edge = (from: number, length: number, side: -1 | 0 | 1, by: number): [number, number] => {
    const d = Math.round(by);
    if (side === 0) return [from, length];
    if (side === 1) return [from, Math.max(1, length + d)];
    const moved = Math.min(d, length - 1);
    return [from + moved, length - moved];
  };
  const [x, w] = edge(r.x, r.w, i, dx);
  const [y, h] = edge(r.y, r.h, j, dy);
  return { x, y, w, h };
}

/** How far some frames can move and stay on their page, of a way they are asked to go. */
export function moveWithin(rects: readonly Rect[], [dx, dy]: Place, size: Place): Place {
  const within = (by: number, from: (r: Rect) => number, length: (r: Rect) => number, end: number): number =>
    Math.min(Math.min(...rects.map((r) => end - from(r) - length(r))), Math.max(-Math.min(...rects.map(from)), Math.round(by)));
  return [within(dx, (r) => r.x, (r) => r.w, size[0]), within(dy, (r) => r.y, (r) => r.h, size[1])];
}
