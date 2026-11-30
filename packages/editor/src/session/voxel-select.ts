/**
 * The world mode's Select rail, apart from its drawing: the box a drag lays
 * on a lattice's cells, the box held by Copy or Cut, where a paste of it
 * lands under the cursor (turned and mirrored), and the one `copy` edit
 * command a click sends (edit command v4). The editor holds the box, never
 * its cells: a paste reads the source where it stands, so a copy is the
 * backend's, exact, and nothing is stored.
 *
 * Cells are a lattice's own (the world's, or a structure's grid), whole.
 *
 * Pure.
 */
import { copyBoxes, VOXEL_EDIT_VERSION, VOXEL_SIZE_M, type CopyTurn } from '@thirdlight/voxel';

export type Cell = readonly [number, number, number];

/** A box of cells of one lattice, both corners inclusive. */
export interface SelectBox {
  readonly grid: number;
  readonly min: Cell;
  readonly max: Cell;
  /** The row the box was laid from (the lower of the drag's two cells): a paste puts it on the row under the cursor. */
  readonly anchorY: number;
}

/** The box Copy (or Cut: `move`) holds. */
export interface HeldBox extends SelectBox {
  readonly move: boolean;
}

/** How a paste stands: its turn and mirror, and whether air in the source is skipped. */
export interface PastePose {
  readonly turn: CopyTurn;
  readonly mirror: 'x' | 'z' | null;
  readonly skipAir: boolean;
}

export const PASTE_START: PastePose = Object.freeze({ turn: 0, mirror: null, skipAir: false });

/** How far a laid box reaches under and over the cells dragged between (metres): a box of ground takes the ground under its surface. */
export interface SelectReach {
  readonly depthM: number;
  readonly heightM: number;
}

export const SELECT_REACH_START: SelectReach = Object.freeze({ depthM: 2, heightM: 6 });

const cellsOf = (m: number): number => Math.max(0, Math.round(m / VOXEL_SIZE_M));

/**
 * The box a drag from cell `a` to cell `b` lays: their columns' rectangle,
 * from `depthM` under the lower of the two cells to `heightM` over the
 * higher (each at least the cells themselves).
 */
export function selectBox(grid: number, a: Cell, b: Cell, reach: SelectReach): SelectBox {
  const low = Math.min(a[1], b[1]);
  const high = Math.max(a[1], b[1]);
  return {
    grid,
    min: [Math.min(a[0], b[0]), low - cellsOf(reach.depthM), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), high + cellsOf(reach.heightM), Math.max(a[2], b[2])],
    anchorY: low,
  };
}

/** A box's size in cells (x, y, z). */
export function boxCells(b: Pick<SelectBox, 'min' | 'max'>): [number, number, number] {
  return [b.max[0] - b.min[0] + 1, b.max[1] - b.min[1] + 1, b.max[2] - b.min[2] + 1];
}

/**
 * Where a paste of `held` lands with the cursor on `cursor` (a cell met):
 * the turned box's footprint centred on the cursor's column (its lower
 * middle cell when even), its anchor row on the cursor's row, so ground
 * copied from a surface lands at the surface pasted on.
 */
export function pasteTo(held: HeldBox, cursor: Cell, pose: Pick<PastePose, 'turn'>): Cell {
  const [w, , d] = boxCells(held);
  const [tw, td] = pose.turn % 2 === 1 ? [d, w] : [w, d];
  return [cursor[0] - Math.floor((tw - 1) / 2), cursor[1] - (held.anchorY - held.min[1]), cursor[2] - Math.floor((td - 1) / 2)];
}

/** The `copy` command a paste of `held` at `to` sends: version 4, the defaults left out (the backend's canonical form). */
export function copyCommand(held: HeldBox, to: Cell, pose: PastePose): Record<string, unknown> {
  return {
    v: VOXEL_EDIT_VERSION,
    grid: held.grid,
    kind: 'copy',
    min: [...held.min],
    max: [...held.max],
    to: [...to],
    ...(pose.turn !== 0 ? { turn: pose.turn } : {}),
    ...(pose.mirror !== null ? { mirror: pose.mirror } : {}),
    ...(held.move ? { move: true } : {}),
    ...(pose.skipAir ? { skipAir: true } : {}),
  };
}

/** The box a paste writes (its cells, inclusive), from the command's own arithmetic. */
export function pasteBox(held: HeldBox, to: Cell, pose: Pick<PastePose, 'turn'>): { min: Cell; max: Cell } {
  const d = copyBoxes({ v: 4, grid: held.grid, kind: 'copy', min: held.min, max: held.max, to, ...(pose.turn !== 0 ? { turn: pose.turn as 1 | 2 | 3 } : {}) }).dest;
  return { min: [d.minX, d.minY, d.minZ], max: [d.maxX, d.maxY, d.maxZ] };
}

/** The next turn (R): a quarter turn more, counter-clockwise seen from above. */
export const nextTurn = (t: CopyTurn): CopyTurn => ((t + 1) % 4) as CopyTurn;

/** The next mirror (M): none, across x, none. */
export const nextMirror = (m: PastePose['mirror']): PastePose['mirror'] => (m === null ? 'x' : null);

/** The twelve edges of a box of cells in its lattice's metres, as line pairs. */
export function cellBoxLines(min: Cell, max: Cell): number[] {
  const m = VOXEL_SIZE_M;
  const x0 = min[0] * m;
  const y0 = min[1] * m;
  const z0 = min[2] * m;
  const x1 = (max[0] + 1) * m;
  const y1 = (max[1] + 1) * m;
  const z1 = (max[2] + 1) * m;
  const c: Array<[number, number]> = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, z] = c[i]!;
    const [nx, nz] = c[(i + 1) % 4]!;
    out.push(x, y0, z, nx, y0, nz, x, y1, z, nx, y1, nz, x, y0, z, x, y1, z);
  }
  return out;
}

/** A box's size in metres, said: "4.0 × 3.0 × 2.5 m". */
export function boxSize(b: Pick<SelectBox, 'min' | 'max'>, turn: CopyTurn = 0): string {
  const [w, h, d] = boxCells(b);
  const [tw, td] = turn % 2 === 1 ? [d, w] : [w, d];
  return `${(tw * VOXEL_SIZE_M).toFixed(1)} × ${(h * VOXEL_SIZE_M).toFixed(1)} × ${(td * VOXEL_SIZE_M).toFixed(1)} m`;
}
