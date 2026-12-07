/**
 * A tree's crown through the mips: a made crown (a sphere shell of a stamped
 * object's partly covered cells, as leaf cards stamp) taken up levels 1–3 by
 * the downsample, counting the coarse cells it holds against the coarse cells
 * it passes through. The far forest is drawn from these levels, so these
 * counts say how much of a crown is left to draw at 1 m, 2 m and 4 m.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, localIndex } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { MATERIAL_AIR, SHAPE_FULL, VOXEL_ROLE } from './record';
import { downsampleMip, MIP_FAR_HOLD_SHAPE, MIP_FAR_ROLES } from './voxel-mips';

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

/** Cells a node holds of a body drawn only far (the role the traits table gives the far hold). */
function farCells(c: DenseChunk): number {
  let n = 0;
  for (let i = 0; i < c.material.length; i++) if (c.material[i] !== MATERIAL_AIR && MIP_FAR_ROLES.includes(c.role[i]!)) n++;
  return n;
}

/** Per level 1–3: the coarse cells held and the coarse cells the level-0 crown passes through. */
function throughLevels(made: ReturnType<typeof crown>): Array<{ held: number; passed: number }> {
  const out: Array<{ held: number; passed: number }> = [];
  let node = made.chunk;
  for (let level = 1; level <= 3; level++) {
    const parent = createDenseChunk(grid);
    // The crown lies in the first octant, so each level's node holds it in its first eighth; the others are air.
    downsampleMip(grid, [node, null, null, null, null, null, null, null], parent);
    const passed = new Set(made.cells.map((p) => p.map((v) => v >> level).join(','))).size;
    out.push({ held: farCells(parent), passed });
    node = parent;
  }
  return out;
}

describe('a crown through the mips', () => {
  it('a thin crown (a shell 3 m across its radius, one 0.5 m cell deep) is half held at 1 m, nearly gone at 2 m and gone at 4 m', () => {
    const made = crown(6, 1, SHAPE_FULL - 1);
    expect(made.cells.length).toBe(376);
    // A coarse cell is held where half its 8 cells are the crown's; a one-cell shell crosses most parents in fewer.
    expect(throughLevels(made)).toEqual([
      { held: 61, passed: 122 },
      { held: 3, passed: 38 },
      { held: 0, passed: 11 },
    ]);
  });

  it('the same crown at under half cover (sparse cards) is gone from level 1', () => {
    const made = crown(6, 1, MIP_FAR_HOLD_SHAPE - 1);
    expect(throughLevels(made).map((l) => l.held)).toEqual([0, 0, 0]);
  });

  it('a filled crown of the same size keeps its volume, not its outline: 1 of 11 cells at 4 m', () => {
    const made = crown(6, 6, SHAPE_FULL - 1);
    expect(made.cells.length).toBe(902);
    expect(throughLevels(made)).toEqual([
      { held: 118, passed: 161 },
      { held: 14, passed: 39 },
      { held: 1, passed: 11 },
    ]);
  });
});
