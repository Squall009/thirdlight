import { VOXEL_SIZE_M, type CellBox } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { fromNearest, ViewSweep } from './view-sweep';

const REACH = { across: 4, up: 1 };
const ROWS = (2 * REACH.up) / VOXEL_SIZE_M + 1;

describe('the cells round where the game is looked at', () => {
  it('are read a row a step, round one view after the other, and chosen from where the views are by then', () => {
    const views = [[0, 0, 0], [100, 10, 0]];
    const sweep = new ViewSweep(REACH, () => views);
    const rows: CellBox[] = [];
    const ends = Array.from({ length: 2 * ROWS }, () => sweep.step((row) => rows.push(row)));
    expect(rows.every((r) => r.minY === r.maxY)).toBe(true);
    expect(rows.map((r) => r.minY)).toEqual([...Array.from({ length: ROWS }, (_, i) => i - 2), ...Array.from({ length: ROWS }, (_, i) => i + 18)]);
    expect([rows[0]!.minX, rows[0]!.maxX, rows[ROWS]!.minX, rows[ROWS]!.maxX]).toEqual([-8, 8, 192, 208]);
    expect(ends.slice(0, -1).every((e) => e === null)).toBe(true);
    expect(ends.at(-1)).toBe(views);
    expect(fromNearest(views, [98, 10, 0])).toBe(4);
  });

  it('give what lies round two views once', () => {
    const sweep = new ViewSweep(REACH, () => [[0, 0, 0], [5, 0.5, 0]]);
    // Something on every cell's floor, a little over it.
    const found: string[] = [];
    for (let i = 0; i < 2 * ROWS; i += 1) {
      sweep.step((row, fresh) => {
        for (let x = row.minX; x <= row.maxX; x += 1) for (let z = row.minZ; z <= row.maxZ; z += 1) {
          const at = [(x + 0.5) * VOXEL_SIZE_M, (row.minY + 1) * VOXEL_SIZE_M, (z + 0.5) * VOXEL_SIZE_M];
          if (fresh(at)) found.push(at.join());
        }
      });
    }
    expect(new Set(found).size).toBe(found.length);
    // 17 × 17 a row round each, but for the seven columns and four rows of the second's box that are the first's too.
    expect(found).toHaveLength(2 * 17 * 17 * ROWS - 7 * 17 * 4);
  });

  it('are not read while nobody looks', () => {
    let views: number[][] = [];
    const sweep = new ViewSweep(REACH, () => views);
    let rows = 0;
    const read = (): void => void (rows += 1);
    expect(sweep.step(read)).toEqual([]);
    expect(rows).toBe(0);
    views = [[0, 0, 0]];
    expect(sweep.step(read)).toBeNull();
    // A new run begins again.
    sweep.reset();
    for (let i = 0; i < ROWS - 1; i += 1) expect(sweep.step(read)).toBeNull();
    expect(sweep.step(read)).toEqual(views);
    expect(rows).toBe(1 + ROWS);
  });
});
