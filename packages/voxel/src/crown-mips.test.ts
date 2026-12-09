/**
 * A tree's crown through the mips: a made crown (a sphere shell of a stamped
 * object's partly covered cells, as leaf cards stamp) taken up levels 1–3 by
 * the downsample, counting the coarse cells it draws (its mean coverage at
 * the far hold share) against the coarse cells it passes through, every one
 * of which holds it. The far forest is drawn from these levels, so these
 * counts say how much of a crown is left to draw at 1 m, 2 m and 4 m.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, localIndex } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { MATERIAL_AIR, SHAPE_FULL, VOXEL_ROLE } from './record';
import { downsampleMip, farDrawnFill, MIP_FAR_HOLD_SHAPE, MIP_FAR_ROLES } from './voxel-mips';

const grid = chunkGrid(32);
const LEAVES = 7;
/** Off the cell grid on every axis, so the shell does not line up with the parents' boundaries. */
const CENTRE = [12.3, 13.1, 12.7] as const;

/** A sphere of radius `r` cells and `thick` cells deep from its surface, every cell of the stamped object's role at cover `shape`. */
function crown(r: number, thick: number, shape: number): { chunk: DenseChunk; cells: Array<readonly [number, number, number]> } {
  const chunk = createDenseChunk(grid);
  const cells: Array<readonly [number, number, number]> = [];
  for (let x = 0; x < grid.edge; x++) for (let y = 0; y < grid.edge; y++) for (let z = 0; z < grid.edge; z++) {
    const d = Math.hypot(x + 0.5 - CENTRE[0], y + 0.5 - CENTRE[1], z + 0.5 - CENTRE[2]);
    if (d >= r || d < r - thick) continue;
    const i = localIndex(grid, x, y, z);
    chunk.material[i] = LEAVES;
    chunk.role[i] = VOXEL_ROLE.prop;
    chunk.shape[i] = shape;
    cells.push([x, y, z]);
  }
  return { chunk, cells };
}

/** Cells a node holds of a body drawn only far (the role the traits table gives the far hold), and those it draws. */
function farCells(c: DenseChunk): { held: number; drawn: number } {
  let held = 0, drawn = 0;
  for (let i = 0; i < c.material.length; i++) {
    if (c.material[i] === MATERIAL_AIR || !MIP_FAR_ROLES.includes(c.role[i]!)) continue;
    held++;
    if (farDrawnFill(c.role[i]!, c.shape[i]!) === SHAPE_FULL) drawn++;
  }
  return { held, drawn };
}

/** Per level 1–3: the coarse cells drawn, held and the coarse cells the level-0 crown passes through. */
function throughLevels(made: ReturnType<typeof crown>): Array<{ drawn: number; held: number; passed: number }> {
  const out: Array<{ drawn: number; held: number; passed: number }> = [];
  let node = made.chunk;
  for (let level = 1; level <= 3; level++) {
    const parent = createDenseChunk(grid);
    // The crown lies in the first octant, so each level's node holds it in its first eighth; the others are air.
    downsampleMip(grid, [node, null, null, null, null, null, null, null], parent);
    const passed = new Set(made.cells.map((p) => p.map((v) => v >> level).join(','))).size;
    out.push({ ...farCells(parent), passed });
    node = parent;
  }
  return out;
}

describe('a crown through the mips', () => {
  it('a thin crown (a shell 3 m across its radius, one 0.5 m cell deep) is held wherever it passes, drawn at its mean coverage: most of it at 1 m, a quarter at 2 m, none at 4 m', () => {
    const made = crown(6, 1, SHAPE_FULL - 1);
    expect(made.cells.length).toBe(376);
    // Each coarse cell carries the shell's mean coverage of its 8 (a vote of the level below kept 61, 3 and 0).
    expect(throughLevels(made)).toEqual([
      { drawn: 94, held: 122, passed: 122 },
      { drawn: 9, held: 38, passed: 38 },
      { drawn: 0, held: 11, passed: 11 },
    ]);
  });

  it('the same crown at under half cover (sparse cards) is still held at every level, and drawn where its mean reaches the hold share', () => {
    const made = crown(6, 1, 7);
    const levels = throughLevels(made);
    expect(levels.map((l) => l.held)).toEqual(levels.map((l) => l.passed));
    // Cards at under half cover counted nowhere before; their mean now draws half the 1 m cells, none coarser.
    expect(levels.map((l) => l.drawn)).toEqual([61, 0, 0]);
  });

  it('a filled crown of the same size keeps its volume and more of its outline: 2 of 11 cells at 4 m', () => {
    const made = crown(6, 6, SHAPE_FULL - 1);
    expect(made.cells.length).toBe(902);
    expect(throughLevels(made)).toEqual([
      { drawn: 142, held: 161, passed: 161 },
      { drawn: 20, held: 39, passed: 39 },
      { drawn: 2, held: 11, passed: 11 },
    ]);
  });

  it('a coarse cell under the hold share yields to a medium among its 8, and holds the cell where none is', () => {
    const child = createDenseChunk(grid);
    // One leaf cell (cover 7: a mean of 1 over 8) and seven cells of fog at density 6.
    for (let c = 0; c < 8; c++) {
      const i = localIndex(grid, c & 1, (c >> 1) & 1, (c >> 2) & 1);
      child.material[i] = c === 0 ? LEAVES : 40;
      child.role[i] = c === 0 ? VOXEL_ROLE.prop : VOXEL_ROLE.gas;
      child.shape[i] = c === 0 ? 7 : 6;
    }
    const parent = createDenseChunk(grid);
    downsampleMip(grid, [child, null, null, null, null, null, null, null], parent);
    const at = localIndex(grid, 0, 0, 0);
    expect([parent.role[at], parent.shape[at]]).toEqual([VOXEL_ROLE.gas, 5]);
    // Without the fog the leaf cell holds the parent at its mean coverage, one step (not drawn).
    for (let c = 1; c < 8; c++) child.material[localIndex(grid, c & 1, (c >> 1) & 1, (c >> 2) & 1)] = MATERIAL_AIR;
    downsampleMip(grid, [child, null, null, null, null, null, null, null], parent);
    expect([parent.role[at], parent.shape[at], parent.material[at]]).toEqual([VOXEL_ROLE.prop, 1, LEAVES]);
    expect(farDrawnFill(parent.role[at]!, parent.shape[at]!)).toBe(0);
    expect(MIP_FAR_HOLD_SHAPE).toBeGreaterThan(1);
  });
});
