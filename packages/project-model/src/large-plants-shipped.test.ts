/**
 * The large plants as a page draws them and a build ships them: placed
 * plants by the tile each stands in now, the tiles whose drawn plants a step
 * changed (what the change feed names), and a world row's `plants` block,
 * held to its fields and kept through the row's canonical form.
 */
import { describe, expect, it } from 'vitest';
import { canonicalShippedVoxelWorld, shippedVoxelWorldsProblem, type ShippedVoxelWorld } from '@thirdlight/voxel';
import { changedPlantTiles, plantsByTile, type PlacedPlant } from './large-plants';

const p = (id: string, x: number, z: number, yaw = 0, scale = 1): PlacedPlant => ({ id, dressing: 'woods', species: 0, at: [x, 2, z], yaw, scale });

const ROW: ShippedVoxelWorld = { world: 'forest', worldId: '2a3b4c5d6e7f80918293a4b5c6d7e8f9', edge: 32, layout: 'stacked', footprint: 512, revision: 3, files: [] };

describe('the large plants drawn and shipped', () => {
  it('groups placed plants by the tile each stands in now, without their names', () => {
    const by = plantsByTile([p('a', 10, 10), p('+0', 300, 10), p('b', 20, 600), p('c', 250, 5)]);
    expect([...by.keys()]).toEqual(['0,0', '1,0', '0,2']);
    expect(by.get('0,0')!.plants).toEqual([{ dressing: 'woods', species: 0, at: [10, 2, 10], yaw: 0, scale: 1 }, { dressing: 'woods', species: 0, at: [250, 2, 5], yaw: 0, scale: 1 }]);
    expect(by.get('1,0')!.tile).toEqual([1, 0]);
  });

  it('names the tiles a step changed: a plant moved across a tile edge names both, a turn its own, nothing changed none', () => {
    const before = [p('a', 10, 10), p('b', 250, 10), p('c', 20, 300)];
    expect(changedPlantTiles(before, before.map((q) => ({ ...q })))).toEqual([]);
    expect(changedPlantTiles(before, [p('a', 10, 10), p('b', 260, 10), p('c', 20, 300)])).toEqual([[0, 0], [1, 0]]);
    expect(changedPlantTiles(before, [p('a', 10, 10, 30), p('b', 250, 10), p('c', 20, 300)])).toEqual([[0, 0]]);
    expect(changedPlantTiles(before, [p('a', 10, 10), p('b', 250, 10)])).toEqual([[0, 1]]);
  });

  it("holds a world row's plants block to its fields, after far and grids, and keeps it in the canonical row", () => {
    const plants = [{ dressing: 'woods', species: 0, at: [10, 2, 10] as const, yaw: 30, scale: 1.2 }];
    expect(shippedVoxelWorldsProblem([{ ...ROW, plants }])).toBeNull();
    expect(canonicalShippedVoxelWorld({ ...ROW, plants }).plants).toEqual(plants);
    expect(Object.keys(canonicalShippedVoxelWorld({ ...ROW, plants })).at(-1)).toBe('plants');
    expect(canonicalShippedVoxelWorld({ ...ROW, plants: [] }).plants).toBeUndefined();
    const bad = (v: unknown): string | null => shippedVoxelWorldsProblem([{ ...ROW, plants: v }]);
    expect(bad([{ ...plants[0], key: [1, 2] }])).toMatch(/plants\[0\] has the keys/);
    expect(bad([{ ...plants[0], yaw: 400 }])).toMatch(/yaw/);
    expect(bad([{ ...plants[0], scale: 0 }])).toMatch(/scale/);
    expect(bad([{ ...plants[0], dressing: 'Woods!' }])).toMatch(/dressing/);
    expect(bad({})).toMatch(/plants is a list/);
    // Its place among the row's fields: after far and grids.
    const { files, ...head } = ROW;
    expect(shippedVoxelWorldsProblem([{ ...head, plants, files }])).toMatch(/has the keys/);
  });
});
