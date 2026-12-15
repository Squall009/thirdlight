/**
 * A streaming derive's estimate, read from the chunk payload the page holds, and the cut of its sections into the
 * fewest jobs under the line: counts only (cells, units, jobs), never a time.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { cutByCost, JOB_COST_UNITS, KIT_COST_FACTOR, sectionCostUnits } from './derive-cost';
import { createWorldStore } from './palette-store';
import { buildPieceTable } from './piece-table';
import { SHAPE_FULL, voxel, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';

const grid = chunkGrid(32);
const STONE = 10;
const LOG = 11;

/** A store with chunk (0, 0, 0) filled below `top` (cells) with `material`, and air above. */
function ground(top: number, material = STONE) {
  const s = createWorldStore(grid);
  const solid = voxel(material, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < top; y++) s.setVoxel(x, y, z, solid);
  return s;
}

describe('sectionCostUnits', () => {
  it('air and uniform chunks cost nothing; a plane of ground costs only the sections it crosses', () => {
    expect(sectionCostUnits({ form: 'air' }, 32, 16, null)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(sectionCostUnits({ form: 'uniform', value: 5 }, 32, 16, null)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    // Ground to y = 10: the lower sections (y index 0) hold a surface, the upper ones are air through.
    const costs = sectionCostUnits(ground(10).chunkPayload(0, 0, 0), 32, 16, null);
    expect(costs.filter((c) => c === 16 ** 3)).toHaveLength(4);
    expect(costs.filter((c) => c === 0)).toHaveLength(4);
    // Ids: x, then z, then y fastest: y = 0 is the even ids.
    for (let id = 0; id < 8; id++) expect(costs[id]).toBe(id % 2 === 0 ? 16 ** 3 : 0);
    // On a brick boundary (y = 8) every brick is one value, but the lower sections hold two: still not uniform.
    expect(sectionCostUnits(ground(8).chunkPayload(0, 0, 0), 32, 16, null).filter((c) => c > 0)).toHaveLength(4);
    // 8³ sections: the surface lies in the second layer of sections (y index 1: cells 8–15).
    const small = sectionCostUnits(ground(10).chunkPayload(0, 0, 0), 32, 8, null);
    expect(small.filter((c) => c === 8 ** 3)).toHaveLength(16);
  });

  it('a section holding a material a kit binds counts its cells KIT_COST_FACTOR times', () => {
    const table = buildPieceTable([{ voxelKitId: 'log', materials: [LOG], slots: {} }], WORLD_RULES, 0).table;
    const plain = sectionCostUnits(ground(10).chunkPayload(0, 0, 0), 32, 16, table);
    expect(plain.filter((c) => c > 0).every((c) => c === 16 ** 3)).toBe(true);
    const kitted = sectionCostUnits(ground(10, LOG).chunkPayload(0, 0, 0), 32, 16, table);
    expect(kitted.filter((c) => c > 0)).toEqual([1, 2, 3, 4].map(() => 16 ** 3 * KIT_COST_FACTOR));
  });
});

describe('cutByCost', () => {
  it('a chunk under the line is one job; over it, the fewest groups each under the line', () => {
    expect(cutByCost([4096, 4096, 0, 0, 0, 0, 0, 0])).toEqual([[0, 1, 2, 3, 4, 5, 6, 7]]);
    const dense = [8192, 8192, 8192, 8192, 0, 0, 0, 0];
    const groups = cutByCost(dense);
    expect(groups).toHaveLength(4);
    for (const g of groups) expect(g.reduce((s, i) => s + dense[i]!, 0)).toBeLessThanOrEqual(JOB_COST_UNITS);
    // Every index once.
    expect(groups.flat().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // Eight plain sections of 4096: four jobs of two.
    expect(cutByCost(new Array(8).fill(4096)).map((g) => g.length)).toEqual([2, 2, 2, 2]);
    // Unequal: 6000 + 2000, 5000 + 3000 fit two jobs at 8192 (the lower bound).
    expect(cutByCost([6000, 5000, 3000, 2000])).toHaveLength(2);
  });

  it('a section over the line goes alone; nothing is lost or repeated', () => {
    const costs = [20_000, 100, 100, 9000, 0];
    const groups = cutByCost(costs);
    expect(groups.find((g) => g.includes(0))).toEqual([0]);
    expect(groups.find((g) => g.includes(3))).toEqual([3]);
    expect(groups.flat().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
    for (const g of groups) if (g.length > 1) expect(g.reduce((s, i) => s + costs[i]!, 0)).toBeLessThanOrEqual(JOB_COST_UNITS);
  });
});
