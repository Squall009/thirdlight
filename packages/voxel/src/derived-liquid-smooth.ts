/**
 * The liquid's surface drawn as one slope where neighbouring columns stand
 * at different levels: a river running down its course, a settling surface.
 * The cells hold each column's level in fill steps (a fifteenth of a cell),
 * so a surface that descends along a course is a column of one level beside
 * a column of the next; drawn flat a cell each, that is a staircase of
 * terraces. Here each corner of a top takes the mean of the surfaces of the
 * columns meeting there that join it, so the tops of neighbouring columns
 * meet at their shared corners and the surface between them is a ramp.
 *
 * **Joined.** Two columns' tops join when they lie at most
 * {@link LIQUID_JOIN_STEPS} apart and neither column holds a closed cell
 * between them (a wall or a ledge between two pools keeps them apart). A
 * difference larger than that is a fall, drawn as before with its face. A
 * column's top that joins is the one nearest the asking top's height.
 *
 * **What stays.** A surface of one level (a lake, a pool, the sea) has every
 * corner at its own level: the mean of equal heights, exactly flat. A corner
 * of the waterline takes only liquid columns, so the drawn edge lies between
 * the levels of the water meeting there: never under the lowest of them nor
 * over the highest. The cells, the settle, the queries and the eye test read
 * the cells' own levels, which differ from the drawn surface by less than
 * half the step between two neighbouring columns.
 *
 * **Seams.** Each corner's value is read from cells within the derive's pad,
 * so two units sharing a corner draw it alike. Where the four columns round
 * a corner do not all join one another (a fall beside a slope), the tops
 * there may disagree at the corner; the side between two such tops is drawn
 * as a strip from the lower corners to the higher ({@link LIQUID_JOIN}), so
 * no gap opens.
 */
import type { LiquidCells } from './derived-liquid';
import { LIQUID_CLOSED } from './liquid-kind';
import { SHAPE_FULL } from './record';

/**
 * The largest difference (fill steps) between two neighbouring columns' surfaces drawn as one slope: a cell. A river
 * falls far less than a cell a column; a larger difference is a fall, and keeps its face.
 */
export const LIQUID_JOIN_STEPS = SHAPE_FULL;

/** The spare byte of a side strip closing a seam between two joined tops whose corners disagree. */
export const LIQUID_JOIN = 2;

/**
 * No top. Heights are counted from the unit's floor, so a surface in the rows under it (a river running down past the
 * floor) has a height below 0, never this low: a mark within reach would take that surface for none, and the units
 * over and under the floor would draw their shared corners at two heights.
 */
export const NO_TOP = -0x8000;

/** Rounds sum / n half up, in integers. */
function meanOf(sum: number, n: number): number {
  return Math.floor((2 * sum + n) / (2 * n));
}

/** The row of the cell holding a top `t` steps high (a full cell's top is its own row's). */
const rowOf = (t: number): number => Math.ceil(t / SHAPE_FULL) - 1;

/** The tops of a unit's columns and one column round it, and the drawn height of a top's corners. */
export class LiquidSurface {
  private readonly w: number;
  /** Per column, its tops (steps from the unit's floor), ascending. */
  private readonly tops: number[][];

  constructor(
    private readonly c: LiquidCells,
    e: number,
  ) {
    const w = (this.w = e + 2);
    this.tops = Array.from({ length: w * w }, () => []);
    // Every top a column shows within the reach: a top reads the cell over it, so the last row is the reach's last but one.
    const y0 = -c.r;
    const y1 = e + c.r - 2;
    for (let x = -1; x <= e; x++) for (let z = -1; z <= e; z++) {
      const list = this.tops[(x + 1) * w + z + 1]!;
      for (let y = y0; y <= y1; y++) {
        const t = c.top(x, y, z);
        if (t !== NO_TOP) list.push(t);
      }
    }
  }

  /** Whether column (x, z) holds a closed cell in the rows from the one holding height `a` to the one holding `b`. */
  private closedBetween(x: number, z: number, a: number, b: number): boolean {
    const lo = rowOf(Math.min(a, b));
    const hi = rowOf(Math.max(a, b));
    for (let y = lo; y <= hi; y++) if (this.c.kind(x, y, z) === LIQUID_CLOSED) return true;
    return false;
  }

  /**
   * The top of column (x, z) (−1 … e) that joins a top `h` steps high in column (ox, oz), or {@link NO_TOP}. The column's
   * own top at `h` joins itself. A top carried over a bank (`ox` null) stands over ground of its own, so only the
   * other column is looked through.
   */
  near(x: number, z: number, h: number, ox: number | null, oz: number): number {
    const list = this.tops[(x + 1) * this.w + z + 1]!;
    let best = NO_TOP;
    let gap = LIQUID_JOIN_STEPS + 1;
    for (const t of list) {
      const d = Math.abs(t - h);
      if (d < gap) {
        gap = d;
        best = t;
      }
    }
    if (best === NO_TOP || (x === ox && z === oz)) return best;
    return this.closedBetween(x, z, best, h) || (ox !== null && this.closedBetween(ox, oz, best, h)) ? NO_TOP : best;
  }

  /**
   * The drawn height (steps) of corner (cx, cz) (0 … e) of a top `h` steps high in column (ox, oz): the mean of the
   * tops joining it in the four columns round the corner, `h` itself where none does (`ox` null: a top carried over
   * a bank, {@link near}).
   */
  corner(cx: number, cz: number, h: number, ox: number | null, oz: number): number {
    let sum = 0;
    let n = 0;
    for (let x = cx - 1; x <= cx; x++) for (let z = cz - 1; z <= cz; z++) {
      const t = this.near(x, z, h, ox, oz);
      if (t === NO_TOP) continue;
      sum += t;
      n++;
    }
    return n === 0 ? h : meanOf(sum, n);
  }
}
