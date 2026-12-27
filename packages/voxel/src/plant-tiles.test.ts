import { describe, expect, it } from 'vitest';
import { PLANT_TILE_M, PLANT_TILE_MARGIN_M, PlantTileReader, plantTileDistance, plantTilesWithin, tileHeld, tileHoldReach, type PlantTileDraw } from './plant-tiles';
import type { ShippedPlant } from './shipped-world';

const plant = (x: number, z: number): ShippedPlant => ({ dressing: 'wood', species: 0, at: [x, 0, z], yaw: 0, scale: 1 });

/** A read that answers when told, and what it was asked; the sink's lists by world. */
function harness() {
  const asked: string[][] = [];
  const pending: Array<() => void> = [];
  const failing = { next: false };
  const read = (world: string, tiles: ReadonlyArray<readonly [number, number]>): Promise<readonly PlantTileDraw[]> => {
    asked.push(tiles.map((t) => `${world}:${t[0]},${t[1]}`));
    const fail = failing.next;
    failing.next = false;
    return new Promise((ok, no) => pending.push(() => (fail ? no(new Error('down')) : ok(tiles.map((t) => ({ tile: t, plants: [plant(t[0] * PLANT_TILE_M + 1, t[1] * PLANT_TILE_M + 1)] }))))));
  };
  const got: Array<{ world: string; tile: string; plants: number }> = [];
  const failed: string[] = [];
  const reader = new PlantTileReader(read, { setTiles: (world, tiles) => { for (const t of tiles) got.push({ world, tile: `${t.tile[0]},${t.tile[1]}`, plants: t.plants.length }); } }, (w) => failed.push(w));
  const answer = async (): Promise<void> => {
    for (const p of pending.splice(0)) p();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { reader, asked, got, answer, failing, failed };
}

describe('the plant tile reader', () => {
  it('measures a tile from a point across the ground and lists those within a reach', () => {
    expect(plantTileDistance([0, 0], 10, 10)).toBe(0);
    expect(plantTileDistance([1, 0], 200, 10)).toBe(56);
    expect(plantTileDistance([1, 1], 200, 200)).toBeCloseTo(Math.hypot(56, 56));
    expect(plantTilesWithin(128, 128, 100)).toEqual([[0, 0]]);
    // (1, -1)'s corner is hypot(6, 10) away: past the reach.
    expect(plantTilesWithin(250, 10, 11).sort()).toEqual([[0, -1], [0, 0], [1, 0]].sort());
  });

  it('asks only the tiles within the reach and its margin, once, and hands each to the sink', async () => {
    const h = harness();
    // A camera in the middle of tile (0, 0) with a 64 m reach: no other tile is within 96 m of it.
    h.reader.focus('w', [[128, 128]], 64);
    expect(h.asked).toEqual([['w:0,0']]);
    await h.answer();
    expect(h.got).toEqual([{ world: 'w', tile: '0,0', plants: 1 }]);
    // Moved 100 m east: tile (1, 0) is 28 m away, within the reach; (0, 0) is held and not asked again.
    h.reader.focus('w', [[228, 128]], 64);
    expect(h.asked.at(-1)).toEqual(['w:1,0']);
    await h.answer();
    expect(h.reader.tiles('w')).toEqual(['0,0', '1,0']);
    // Standing still asks nothing.
    h.reader.focus('w', [[228, 128]], 64);
    expect(h.asked).toHaveLength(2);
  });

  it('reads what any eye has in reach once, and keeps it as long as one of them does', async () => {
    const h = harness();
    h.reader.focus('w', [[128, 128], [1920, 128], [130, 128]], 64);
    expect(h.asked).toEqual([['w:0,0', 'w:7,0']]);
    await h.answer();
    // They change places: nothing to read or to let go.
    h.reader.focus('w', [[1920, 128], [128, 128]], 64);
    expect([h.asked.length, h.reader.tiles('w')]).toEqual([1, ['0,0', '7,0']]);
    // The one there left.
    h.reader.focus('w', [[128, 128]], 64);
    expect(h.reader.tiles('w')).toEqual(['0,0']);
    expect(h.got.at(-1)).toEqual({ world: 'w', tile: '7,0', plants: 0 });
  });

  it('lets a tile go only past the reach and twice the margin, with an empty list, and reads it again when it comes back', async () => {
    const h = harness();
    h.reader.focus('w', [[250, 128]], 64);
    await h.answer();
    expect(h.reader.tiles('w')).toEqual(['0,0', '1,0']);
    h.got.length = 0;
    // Tile (0, 0) ends at x 256: 100 m away is past the reach and one margin but inside two margins: kept.
    const kept = 256 + 64 + PLANT_TILE_MARGIN_M + 4;
    h.reader.focus('w', [[kept, 128]], 64);
    expect(h.reader.tiles('w')).toEqual(['0,0', '1,0']);
    expect(h.got).toEqual([]);
    // Past twice the margin: let go.
    h.reader.focus('w', [[256 + 64 + 2 * PLANT_TILE_MARGIN_M + 1, 128]], 64);
    expect(h.reader.tiles('w')).toEqual(['1,0']);
    expect(h.got).toEqual([{ world: 'w', tile: '0,0', plants: 0 }]);
    // Back again: read again.
    h.reader.focus('w', [[250, 128]], 64);
    expect(h.asked.at(-1)).toEqual(['w:0,0']);
    // Not drawn (no reach): every tile goes.
    h.got.length = 0;
    await h.answer();
    h.reader.focus('w', [[250, 128]], null);
    expect(h.reader.tiles('w')).toEqual([]);
    expect(h.got.filter((g) => g.plants === 0).map((g) => g.tile).sort()).toEqual(['0,0', '1,0']);
  });

  it('reads again only the held tiles a change names, and drops an answer whose tile left or was read again', async () => {
    const h = harness();
    h.reader.focus('w', [[128, 128]], 64);
    await h.answer();
    h.reader.changed('w', [[0, 0], [5, 5]]);
    expect(h.asked.at(-1)).toEqual(['w:0,0']);
    // A newer read of the same tile begins before the first answers: only the newer lands.
    h.reader.changed('w', [[0, 0]]);
    h.got.length = 0;
    await h.answer();
    expect(h.got).toEqual([{ world: 'w', tile: '0,0', plants: 1 }]);
    // A tile asked, then let go before its answer: the answer is dropped.
    h.reader.focus('w', [[228, 128]], 64);
    h.reader.focus('w', [[128 + 2000, 128]], 64);
    h.got.length = 0;
    await h.answer();
    expect(h.got.filter((g) => g.tile === '1,0')).toEqual([]);
    // A world not read: nothing asked.
    const n = h.asked.length;
    h.reader.changed('elsewhere', [[0, 0]]);
    expect(h.asked).toHaveLength(n);
  });

  it('asks a tile again after a read that failed, and forgets a closed world', async () => {
    const h = harness();
    h.failing.next = true;
    h.reader.focus('w', [[128, 128]], 64);
    await h.answer();
    expect(h.failed).toEqual(['w']);
    expect(h.reader.tiles('w')).toEqual([]);
    h.reader.focus('w', [[128.5, 128]], 64);
    expect(h.asked).toEqual([['w:0,0'], ['w:0,0']]);
    h.reader.close('w');
    h.got.length = 0;
    await h.answer();
    expect(h.got).toEqual([]);
  });
});

describe('the tile hold rule', () => {
  it('reads at reach + the margin, keeps to reach + twice it, and lets go past', () => {
    const reach = 100;
    // Tile (1, 0) starts at x 256: a point on z 10 west of it is (256 - x) away.
    const at = (d: number): [number, number] => [PLANT_TILE_M - d, 10];
    expect(tileHoldReach(reach, false)).toBe(reach + PLANT_TILE_MARGIN_M);
    expect(tileHoldReach(reach, true)).toBe(reach + 2 * PLANT_TILE_MARGIN_M);
    // Not held yet: read only within reach + 32.
    expect(tileHeld([[1, 0]], ...at(reach + PLANT_TILE_MARGIN_M), reach, false)).toBe(true);
    expect(tileHeld([[1, 0]], ...at(reach + PLANT_TILE_MARGIN_M + 1), reach, false)).toBe(false);
    // Held: kept out to reach + 64, let go past it.
    expect(tileHeld([[1, 0]], ...at(reach + PLANT_TILE_MARGIN_M + 1), reach, true)).toBe(true);
    expect(tileHeld([[1, 0]], ...at(reach + 2 * PLANT_TILE_MARGIN_M), reach, true)).toBe(true);
    expect(tileHeld([[1, 0]], ...at(reach + 2 * PLANT_TILE_MARGIN_M + 1), reach, true)).toBe(false);
  });

  it('holds a thing on several tiles by its nearest, and nothing with no reach', () => {
    const far: [number, number] = [9, 0];
    expect(tileHeld([far], 10, 10, 50, false)).toBe(false);
    expect(tileHeld([far, [0, 0]], 10, 10, 50, false)).toBe(true);
    expect(tileHeld([], 10, 10, 50, true)).toBe(false);
    expect(tileHeld([[0, 0]], 10, 10, null, true)).toBe(false);
    expect(tileHeld([[0, 0]], 10, 10, -1, true)).toBe(false);
    expect(tileHoldReach(null, true)).toBeNull();
  });
});
