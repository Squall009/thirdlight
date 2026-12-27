/**
 * How the pictures of a dynamic screen (`content.players.screen.mode` `dynamic`) lie on it, and how each is aimed.
 *
 * Every player's picture is drawn as the whole screen and seen in their part of it alone. While the players are
 * together all the pictures are one, so their parts make up that one picture without a seam. As a picture becomes its
 * player's own, its middle moves from the middle of the screen to the middle of their part, where what its camera
 * follows then stands, and it widens to what the part has room for.
 *
 * Two players' parts are the halves on both sides of a line through the middle of the screen. `turn` is the way from
 * the first one's to the second's: radians, 0 to the right, a quarter turn up. The line lies across it. More players
 * have the parts a split screen gives them.
 *
 * Pure: no I/O.
 */
import { screenPartsOf, type ResolvedPlayerScreen } from './player-screens';

/** How a picture is aimed that is drawn as the whole screen. */
export interface ScreenAim {
  /** Where the middle of the view lies, from the middle of the screen: shares of its width (to the right) and of its height (up). */
  readonly x: number;
  readonly y: number;
  /** How many times as much it shows from side to side as its lens says (1: as the lens says). */
  readonly wide: number;
  /** What is seen of it: an outline's three or four corners in turn, clockwise, as shares of its width and height (absent: all of it). */
  readonly seen?: readonly OutlinePoint[];
}

/** A corner of an outline, from the top left of the screen. */
export type OutlinePoint = readonly [number, number];

/** A player's part of a dynamic screen that is split: the outline of what is seen of their picture, and how the picture is aimed. */
export interface DynamicPart {
  readonly aim: ScreenAim;
  readonly outline: readonly OutlinePoint[];
}

/** The whole screen for one picture. */
export const WHOLE_SCREEN_AIM: ScreenAim = Object.freeze({ x: 0, y: 0, wide: 1 });

/** How much wider than its lens a half under or over a flat line shows: such a half is half as high, and at the lens's own width the one it follows would fill it. */
const FLAT_HALF_WIDE = 1.4;

/** The half of a screen on one side of the line: toward `turn` (`side` 1) or away from it (−1). */
function halfOf(turn: number, side: 1 | -1, width: number, height: number): readonly OutlinePoint[] {
  const [nx, ny] = [Math.cos(turn) * side, -Math.sin(turn) * side];
  /** How far inside the half a point is. */
  const inside = ([x, y]: OutlinePoint): number => (x - width / 2) * nx + (y - height / 2) * ny;
  const corners: readonly OutlinePoint[] = [[0, 0], [width, 0], [width, height], [0, height]];
  const out: OutlinePoint[] = [];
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
function middleOf(outline: readonly OutlinePoint[]): OutlinePoint {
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

/** The parts of a split dynamic screen of this size for so many players, the first one's first. */
export function dynamicParts(screen: Pick<ResolvedPlayerScreen, 'two' | 'three' | 'four'>, count: number, turn: number, width: number, height: number): readonly DynamicPart[] {
  if (count === 2) {
    const wide = 1 + (FLAT_HALF_WIDE - 1) * Math.sin(turn) ** 2;
    return ([-1, 1] as const).map((side) => {
      const outline = halfOf(turn, side, width, height);
      const [x, y] = middleOf(outline);
      return { outline, aim: { x: x / width - 0.5, y: 0.5 - y / height, wide } };
    });
  }
  return screenPartsOf(screen, count).map((p) => {
    const [left, right, top, bottom] = [p.x * width, (p.x + p.width) * width, p.y * height, (p.y + p.height) * height];
    // (Of a part as high as the screen a lens shows what it does of the whole.)
    return { outline: [[left, top], [right, top], [right, bottom], [left, bottom]], aim: { x: p.x + p.width / 2 - 0.5, y: 0.5 - (p.y + p.height / 2), wide: 1 / p.height } };
  });
}

/** The picture on its way between everybody's (`own` 0) and its player's own (1). */
export function aimShare(aim: ScreenAim, own: number): ScreenAim {
  return own <= 0 ? WHOLE_SCREEN_AIM : { x: aim.x * own, y: aim.y * own, wide: aim.wide ** own };
}
