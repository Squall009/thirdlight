import { describe, expect, it } from 'vitest';
import type { VoxelCoverTable } from '@thirdlight/runtime';
import type { PlantTileDraw, ShippedPlant } from '@thirdlight/voxel';
import { pagePlants, type PagePlantsDraw } from './voxel-plants-page';

const TABLE = { materials: [], dressings: [] } as unknown as VoxelCoverTable;

/** The adapter's plants as the page sees them: where it says each world is seen from, and what it was handed. */
function fakeDraw() {
  let watcher: ((world: string, x: number, z: number, reach: number | null) => void) | null = null;
  const tiles: string[] = [];
  const draw: PagePlantsDraw = {
    setTable: () => undefined,
    setWorld: () => undefined,
    setTiles: (world: string, list: Iterable<PlantTileDraw>) => {
      for (const t of list) tiles.push(`${world}:${t.tile[0]},${t.tile[1]}:${t.plants.length}`);
    },
    watch: (fn) => void (watcher = fn),
    close: (world) => void tiles.push(`${world}:closed`),
  };
  return { draw, tiles, see: (world: string, x: number, z: number, reach: number | null) => watcher?.(world, x, z, reach) };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("Play's page plants by tile", () => {
  it('reads the tiles in reach once the world draws, the tiles a change names again, and nothing of a structure grid', async () => {
    const asked: string[] = [];
    const tree: ShippedPlant = { dressing: 'wood', species: 0, at: [1, 0, 1], yaw: 0, scale: 1 };
    const read = async (world: string, tiles: ReadonlyArray<readonly [number, number]>): Promise<PlantTileDraw[]> => {
      asked.push(`${world}:${tiles.map((t) => t.join(',')).join(';')}`);
      return tiles.map((t) => ({ tile: t, plants: [tree] }));
    };
    const f = fakeDraw();
    const plants = pagePlants({ tiles: read }, () => f.draw, TABLE);
    // Seen from before the world draws: nothing read.
    f.see('vale', 128, 128, 64);
    expect(asked).toEqual([]);
    plants.seen('vale');
    plants.seen('vale#3');
    f.see('vale', 128, 128, 64);
    await settle();
    expect(asked).toEqual(['vale:0,0']);
    expect(f.tiles.at(-1)).toBe('vale:0,0:1');
    plants.changed('vale', [[0, 0], [9, 9]]);
    plants.changed('elsewhere', [[0, 0]]);
    await settle();
    expect(asked).toEqual(['vale:0,0', 'vale:0,0']);
    // A whole re-read (a change too large for the bridge) reads every tile held.
    plants.changed('vale', null);
    await settle();
    expect(asked).toHaveLength(3);
    plants.seen('vale', true);
    expect(f.tiles.at(-1)).toBe('vale:closed');
    f.see('vale', 128, 128, 64);
    expect(asked).toHaveLength(3);
  });
});
