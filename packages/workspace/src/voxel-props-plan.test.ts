/**
 * The prop overlay's write after a step that moves a few large plants of a forest (`propChangePlan`): the chunks it
 * writes are exactly the ones the whole comparison of every placement writes, with each chunk's cells the same, while
 * only the moved plants and the unchanged plants that can reach their chunks are placed, not the forest.
 */
import { chunkGrid, propStampCell, type PropStamp } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { propChangePlan, propChunkWrites, propPlacements, type PropPlant, type PropRecords } from './voxel-props';

const grid = chunkGrid(32);

/** A trunk 1 m square, 4 m high, its foot at the model's origin (stamp cells of a quarter cell). */
function trunk(): PropStamp {
  const size: [number, number, number] = [8, 32, 8];
  const cells = new Uint8Array(size[0] * size[1] * size[2]).fill(propStampCell(15, true, 0));
  return { lo: [-4, 0, -4], size, cells };
}

function records(plants: readonly PropPlant[]): PropRecords {
  const stamp = trunk();
  return {
    scenes: [],
    models: new Map([['tree', { version: 1, digest: 'd'.repeat(64), voxelStamp: { solid: 3, cover: 4 } }]]),
    plants: () => plants,
    grids: () => new Map(),
    stamp: () => Promise.resolve(stamp),
  };
}

/** A forest: a plant every 3 m over 192 × 192 m (4,096 plants). */
function forest(): PropPlant[] {
  const out: PropPlant[] = [];
  for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) out.push({ id: `t${i}-${j}`, assetId: 'tree', at: [i * 3 + 0.25, 1, j * 3 + 0.25], yaw: (i * 37 + j * 11) % 360, scale: 1 + ((i + j) % 3) * 0.25 });
  return out;
}

describe('the overlay write of a step that moves a few plants', () => {
  it('writes what the whole comparison writes, placing only the plants that reach the changed chunks', async () => {
    const was = forest();
    // Two plants moved 2 m, one gone, one made: near the middle and at a chunk corner.
    const now = was.filter((p) => p.id !== 't20-20').map((p) => (p.id === 't32-32' || p.id === 't10-53' ? { ...p, at: [p.at[0] + 2, p.at[1], p.at[2] - 2] as [number, number, number] } : p));
    now.push({ id: 'new', assetId: 'tree', at: [95.75, 1, 96.25], yaw: 45, scale: 1.5 });
    const a = records(was);
    const b = records(now);
    const whole = propChunkWrites(grid, await propPlacements(a, 'w'), await propPlacements(b, 'w'));
    const plan = await propChangePlan(grid, a, b, 'w');
    expect(plan.writes.length).toBeGreaterThan(0);
    const key = (c: { grid: number; cx: number; cy: number; cz: number }): string => `${c.grid}:${c.cx},${c.cy},${c.cz}`;
    expect(plan.writes.map(key)).toEqual(whole.writes.map(key));
    for (let i = 0; i < whole.writes.length; i++) {
      const x = whole.writes[i]!.cells;
      const y = plan.writes[i]!.cells;
      expect(y === null, key(whole.writes[i]!)).toBe(x === null);
      if (x !== null && y !== null) for (const plane of ['material', 'role', 'shape', 'wetness'] as const) expect(Buffer.from(y[plane].buffer).equals(Buffer.from(x[plane].buffer)), `${key(whole.writes[i]!)} ${plane}`).toBe(true);
    }
    // The changed plants and their neighbours in the chunks they touch (16 m chunks, a plant every 3 m): an eighth of the
    // forest at most, not all of it.
    expect(plan.plantsPlaced).toBeLessThan(4096 / 8);
    expect(plan.plantsPlaced).toBeGreaterThan(6);
    // Nothing changed: nothing placed past the hand-placed objects, nothing written.
    const none = await propChangePlan(grid, a, records(was), 'w');
    expect(none.writes).toEqual([]);
    expect(none.plantsPlaced).toBe(0);
  });
});
