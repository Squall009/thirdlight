/**
 * The fall points in a box of cells (flow.ts `fallPointsIn`), on made cells: what the mist's and the ambient sound's
 * sweeps read a row of every simulation step. Each cell of the box is read once whatever the four sides need, so a box
 * with no liquid costs one read a cell; a pool on a ledge gives its lips by side, then row, then along the lip.
 */
import { describe, expect, it } from 'vitest';

import { VOXEL_SIZE_M } from '../coords';
import { LIQUID_CLOSED, LIQUID_GROUND, LIQUID_OPEN } from '../liquid-kind';
import { SHAPE_FULL } from '../record';
import { fallPointsIn, type FlowCells } from './flow';

/** Cells from a function, counting the reads. */
function counted(kind: (x: number, y: number, z: number) => number): FlowCells & { reads: number } {
  const c = {
    reads: 0,
    kind: (x: number, y: number, z: number) => {
      c.reads++;
      return kind(x, y, z);
    },
    material: () => 7,
  };
  return c;
}

describe('fall points in a box', () => {
  it('reads each cell of a box holding no liquid once (not once a side)', () => {
    const dry = counted((_x, y) => (y < 0 ? LIQUID_GROUND : LIQUID_OPEN));
    const box = { minX: -10, maxX: 9, minY: -2, maxY: 2, minZ: -10, maxZ: 9 };
    expect(fallPointsIn(dry, null, box)).toEqual([]);
    expect(dry.reads).toBe(20 * 5 * 20);
  });

  it('a full pool on a ledge pours over the two open sides: one point a side, sorted by side, its width and drop', () => {
    // Ground to row 0 everywhere, to row 4 under the ledge x 0..3, z 0..3; the pool fills row 5 of the ledge, walled
    // (closed) at x = -1 and z = -1, open at x = 4 and z = 4 where the ground is 4 rows lower.
    const ledge = (x: number, z: number): boolean => x >= 0 && x <= 3 && z >= 0 && z <= 3;
    const cells = counted((x, y, z) => {
      if (x === -1 || z === -1) return y <= 6 ? LIQUID_CLOSED : LIQUID_OPEN;
      if (ledge(x, z)) return y <= 4 ? LIQUID_GROUND : y === 5 ? SHAPE_FULL : LIQUID_OPEN;
      return y <= 0 ? LIQUID_GROUND : LIQUID_OPEN;
    });
    const points = fallPointsIn(cells, null, { minX: -2, maxX: 6, minY: 5, maxY: 5, minZ: -2, maxZ: 6 });
    const m = VOXEL_SIZE_M;
    expect(points.map((p) => [p.normal, p.at, p.width, p.height, p.material])).toEqual([
      [[1, 0], [4 * m, 6 * m, 2 * m], 4 * m, 5 * m, 7],
      [[0, 1], [2 * m, 6 * m, 4 * m], 4 * m, 5 * m, 7],
    ]);
  });
});
