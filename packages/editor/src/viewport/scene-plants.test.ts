/**
 * The Scene view's large plants by tile: the plants route is asked only for the tiles within the world's reach of
 * the point the view orbits (never the whole world at open), a tile is let go once the target has left it behind,
 * a change reads again only the held tiles it names, and the tiles held carry their counts for the world map. The
 * route answers as the editor's does (each tile asked, its plants named); the adapter's plants are stood in by
 * what the Scene view calls of them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLANT_TILE_M, type PlantTileDraw, type ShippedPlant } from '@thirdlight/voxel';
import type { VoxelPlants } from '@thirdlight/three-adapter';
import { ScenePlants } from './scene-plants';

/** Three plants in every tile, named by the tile. */
function tilePlants(tx: number, tz: number): { tile: [number, number]; plants: ShippedPlant[]; ids: string[] } {
  const plants = [0, 1, 2].map((i) => ({ dressing: 'woods', species: 0, at: [tx * PLANT_TILE_M + 10 + i, 5 + i, tz * PLANT_TILE_M + 10] as [number, number, number], yaw: 0, scale: 1 }));
  return { tile: [tx, tz], plants, ids: plants.map((_, i) => `woods:0:${tx}:${tz}:${i}`) };
}

/** A stand-in for the adapter's plants: what the view hands it, and its watch, called as its frame update would. */
function adapterPlants(): { plants: VoxelPlants; tiles: Map<string, number>; tell: (world: string, reach: number | null) => void } {
  const tiles = new Map<string, number>();
  let watcher: ((world: string, x: number, z: number, reach: number | null) => void) | null = null;
  const plants = {
    setTable: () => undefined,
    setTiles: (world: string, list: Iterable<PlantTileDraw>) => {
      for (const t of list) tiles.set(`${world}:${t.tile[0]},${t.tile[1]}`, t.plants.length);
    },
    watch: (fn: typeof watcher) => void (watcher = fn),
    close: () => undefined,
  } as unknown as VoxelPlants;
  return { plants, tiles, tell: (world, reach) => watcher?.(world, 0, 0, reach) };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.unstubAllGlobals());

describe("the Scene view's large plants by tile", () => {
  it('asks only the tiles within reach of the target, lets go those it leaves, and reads again only held tiles a change names', async () => {
    const asked: string[][] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const q = new URL(url, 'http://x').searchParams.get('tiles');
      // The whole world asked (no tiles) is what the Scene view must never do.
      if (q === null) throw new Error('the whole world was asked');
      const tiles = q.split(';').map((s) => s.split(',').map(Number) as [number, number]);
      asked.push(tiles.map((t) => t.join(',')));
      return new Response(JSON.stringify({ tiles: tiles.map(([x, z]) => tilePlants(x, z)) }));
    });
    const a = adapterPlants();
    let redraws = 0;
    const sp = new ScenePlants({ url: (w) => `http://backend/voxels/${w}`, headers: {} }, () => a.plants, () => void redraws++);
    sp.opened('town');
    sp.focus(10, 10);
    // No reach told yet (the adapter has not drawn a frame): nothing asked.
    await settle();
    expect(asked).toEqual([]);
    // The adapter's frame tells the world's reach (64 m): the target's own tile and nothing more (64 + 32 m of 256 m tiles).
    a.tell('town', 64);
    await settle();
    expect(asked).toHaveLength(1);
    expect([...asked[0]!].sort()).toEqual(['-1,-1', '-1,0', '0,-1', '0,0']);
    expect(sp.held('town')).toEqual(['-1,-1', '-1,0', '0,-1', '0,0']);
    expect(a.tiles.get('town:0,0')).toBe(3);
    expect(sp.tiles().map((t) => [t.tile.join(','), t.count])).toEqual(expect.arrayContaining([['0,0', 3], ['-1,-1', 3]]));
    expect(redraws).toBeGreaterThan(0);
    // The target moves 2 km east: the new tiles round it are read, the old ones let go (emptied in the adapter).
    sp.focus(2048 + 128, 128);
    await settle();
    expect([...asked[1]!].sort()).toEqual(['8,0']);
    expect(sp.held('town')).toEqual(['8,0']);
    for (const k of ['0,0', '-1,-1', '-1,0', '0,-1']) expect(a.tiles.get(`town:${k}`)).toBe(0);
    expect(sp.tiles().map((t) => t.tile.join(','))).toEqual(['8,0']);
    // A change naming a held tile and one not held: only the held one is read again.
    sp.feed({ world: 'town', revision: 2, plantTiles: [[8, 0], [0, 0]] } as never);
    await settle();
    expect(asked[2]).toEqual(['8,0']);
    expect(asked).toHaveLength(3);
    // A change that names a box to read again (a heightmap import, no tiles listed): every tile held is read again.
    sp.feed({ world: 'town', revision: 3, chunks: [], reread: 'box' } as never);
    await settle();
    expect(asked[3]).toEqual(['8,0']);
    expect(asked).toHaveLength(4);
    // The world is no longer drawn (null reach): its tiles go; closed, nothing more is asked.
    a.tell('town', null);
    await settle();
    expect(sp.held('town')).toEqual([]);
    sp.closed('town');
    sp.focus(0, 0);
    a.tell('town', 64);
    await settle();
    expect(asked).toHaveLength(4);
  });
});
