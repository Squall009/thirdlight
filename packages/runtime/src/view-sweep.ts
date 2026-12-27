/**
 * Reading the cells round where the game is looked at, a row of them a step
 * (no step reads a whole box): round each player's view in turn, where each
 * has their own. What lies round two of them is found once, by the first.
 *
 * The places are the simulation's (its cameras and what they follow), so a
 * replay finds the same in the same steps.
 */
import { VOXEL_SIZE_M, type CellBox } from '@thirdlight/voxel';

type Place = readonly number[];

/** Metres round a place that are read: across, and up or down. */
export interface SweepReach {
  readonly across: number;
  readonly up: number;
}

/** How far a place is from the nearest of the views (metres squared). */
export const fromNearest = (views: readonly Place[], at: Place): number => Math.min(...views.map((v) => (at[0]! - v[0]!) ** 2 + (at[1]! - v[1]!) ** 2 + (at[2]! - v[2]!) ** 2));

const cell = (metres: number): number => Math.floor(metres / VOXEL_SIZE_M);
/** (What is found in a cell lies over its floor, up to its top.) */
const holds = (b: CellBox, at: Place): boolean => {
  const [x, z] = [cell(at[0]!), cell(at[2]!)];
  const y = at[1]! / VOXEL_SIZE_M;
  return x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && y > b.minY && y <= b.maxY + 1;
};

export class ViewSweep {
  /** The boxes of this round, the one being read and its next row. */
  private boxes: readonly CellBox[] = [];
  private box = 0;
  private row = 0;

  constructor(
    private readonly reach: SweepReach,
    /** Where the game is looked at now, one place for each view. */
    private readonly views: () => readonly Place[],
  ) {}

  /**
   * One row: `read` gets its cells, and `fresh` tells whether a place found in them was not found round another view
   * before. After a round's last row: where the views are by then, to choose from what was found by (null before; none
   * while nobody looks).
   */
  step(read: (row: CellBox, fresh: (at: Place) => boolean) => void): readonly Place[] | null {
    if (this.boxes.length === 0) {
      const { across, up } = this.reach;
      this.boxes = this.views().map((c) => ({ minX: cell(c[0]! - across), maxX: cell(c[0]! + across), minY: cell(c[1]! - up), maxY: cell(c[1]! + up), minZ: cell(c[2]! - across), maxZ: cell(c[2]! + across) }));
      if (this.boxes.length === 0) return [];
      this.box = 0;
      this.row = this.boxes[0]!.minY;
    }
    const box = this.boxes[this.box]!;
    const before = this.boxes.slice(0, this.box);
    read({ ...box, minY: this.row, maxY: this.row }, (at) => !before.some((b) => holds(b, at)));
    this.row += 1;
    if (this.row <= box.maxY) return null;
    this.box += 1;
    const next = this.boxes[this.box];
    if (next !== undefined) {
      this.row = next.minY;
      return null;
    }
    this.boxes = [];
    return this.views();
  }

  /** The next step begins a new round. */
  reset(): void {
    this.boxes = [];
  }
}
