/**
 * How the pictures of a dynamic screen (`content.players.screen.mode` `dynamic`) lie on it, and how each is aimed.
 *
 * Every player's picture is drawn as the whole screen and seen in their part of it alone. While the players are
 * together all the pictures are one, so their parts make up that one picture without a seam. As a picture becomes its
 * player's own, its middle moves from the middle of the screen to the middle of their part, where what its camera
 * follows then stands, and it widens to what the part has room for.
 *
 * Two players' parts are the halves on both sides of a line through the middle of the screen. `turn` is the way from
 * the first one's to the second's: radians, 0 to the right, a quarter turn up. The line lies across it.
 *
 * Pure: no I/O.
 */
import type { ScreenPart } from './player-screens';

/** How a picture is aimed that is drawn as the whole screen. */
export interface ScreenAim {
  /** Where the middle of the view lies, from the middle of the screen: shares of its width (to the right) and of its height (up). */
  readonly x: number;
  readonly y: number;
  /** How many times as much it shows from side to side as its lens says (1: as the lens says). */
  readonly wide: number;
}

/** The whole screen for one picture. */
export const WHOLE_SCREEN_AIM: ScreenAim = Object.freeze({ x: 0, y: 0, wide: 1 });

/** How much wider than its lens a half under or over a flat line shows: such a half is half as high, and at the lens's own width the one it follows would fill it. */
const FLAT_HALF_WIDE = 1.4;

type Point = readonly [number, number];

/** The picture for a part of the screen that is a rectangle: what the part would show as a screen of its own. */
export function aimAtPart(p: ScreenPart): ScreenAim {
  return { x: p.x + p.width / 2 - 0.5, y: 0.5 - (p.y + p.height / 2), wide: 1 / p.height };
}

/** The outline of one half of a screen (from its top left, down): the second player's lies toward `turn`. `gap`: the line's width, half of which each side leaves out. */
export function screenHalf(turn: number, second: boolean, width: number, height: number, gap = 0): Point[] {
  const side = second ? 1 : -1;
  const [nx, ny] = [Math.cos(turn) * side, -Math.sin(turn) * side];
  /** How far inside the half a point is. */
  const inside = ([x, y]: Point): number => (x - width / 2) * nx + (y - height / 2) * ny - gap / 2;
  const corners: readonly Point[] = [[0, 0], [width, 0], [width, height], [0, height]];
  const out: Point[] = [];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % 4]!;
    const [da, db] = [inside(a), inside(b)];
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  });
  return out;
}

/** The middle of an outline (its centre of area). */
function middleOf(outline: readonly Point[]): Point {
  let [area, x, y] = [0, 0, 0];
  outline.forEach(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length]!;
    const cross = ax * by - bx * ay;
    area += cross;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  });
  return [x / (3 * area), y / (3 * area)];
}

/** The picture for one half of a screen of this aspect (its width over its height). */
export function aimAtHalf(turn: number, second: boolean, aspect: number): ScreenAim {
  const [x, y] = middleOf(screenHalf(turn, second, aspect, 1));
  return { x: x / aspect - 0.5, y: 0.5 - y, wide: 1 + (FLAT_HALF_WIDE - 1) * Math.sin(turn) ** 2 };
}

/** The picture on its way between everybody's (`own` 0) and its player's own (1). */
export function aimShare(aim: ScreenAim, own: number): ScreenAim {
  return own <= 0 ? WHOLE_SCREEN_AIM : { x: aim.x * own, y: aim.y * own, wide: aim.wide ** own };
}
