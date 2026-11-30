/**
 * `ctx.surface` in the simulation: the ground of a terrain, read from the
 * tiles the page handed over (heights, holes and layer weights, those maybe
 * later; nothing where a tile has not arrived or was let go), scenery
 * terrain without collision included, and the answers following unloading.
 */
import { describe, expect, it } from 'vitest';
import { TERRAIN_WEIGHT_BYTES, flatTerrainTile, type EntityV3, type TerrainComponent } from '@thirdlight/project-model';

import { RuntimeLevel } from './level-sim';

/** A 16 m terrain tile (17 samples, 1 m apart) flat at 1 m, layer 1 east of x = 8, with or without collision. */
const TERRAIN: TerrainComponent = { tileSamples: 17, spacing: 1, heightRange: [0, 2], tiles: [{ x: 0, z: 0, data: 'tile-a' }] };
const ground = (collision: boolean): EntityV3 => ({ id: 'ground', components: { transform: { position: [0, 0, 0] }, terrain: { ...TERRAIN, ...(collision ? {} : { collision: false }) } } }) as unknown as EntityV3;
function tileData(): { digest: string; samples: number; heights: Uint16Array; holes: null; weights: Uint8Array; paint: null } {
  const t = flatTerrainTile(17, 0);
  t.heights.fill(32767);
  const weights = new Uint8Array(17 * 17 * TERRAIN_WEIGHT_BYTES);
  // Per sample: four layer indices, then their weights (one layer, all of it).
  for (let z = 0; z < 17; z++) {
    for (let x = 0; x < 17; x++) {
      weights[(z * 17 + x) * TERRAIN_WEIGHT_BYTES] = x >= 8 ? 1 : 0;
      weights[(z * 17 + x) * TERRAIN_WEIGHT_BYTES + 4] = 255;
    }
  }
  return { digest: 'tile-a', samples: 17, heights: t.heights, holes: null, weights, paint: null };
}

describe('ctx.surface', () => {
  it('reads the terrain from the tiles handed over, scenery terrain without collision included', () => {
    for (const collision of [true, false]) {
      const level = new RuntimeLevel(collision);
      level.add([ground(collision)]);
      const s = level.surface.api;
      // No tile yet: no ground.
      expect(s.at([2, 5, 6])).toBeNull();
      level.addTerrainData([tileData()]);
      const line = [2, 5, 12].map((x) => s.at([x, 3, 5.5]));
      expect(line.map((p) => p?.source)).toEqual(['terrain', 'terrain', 'terrain']);
      expect(line[0]!.height).toBeCloseTo(1, 3);
      expect(line[1]).toMatchObject({ layers: [0], weights: [1] });
      expect(line[2]).toMatchObject({ layers: [1], weights: [1], wetness: 0 });
      expect(Object.isFrozen(line[0])).toBe(true);
      expect(s.top(12, 5.5)).toMatchObject({ source: 'terrain', object: 'ground' });
      // Not a point: null.
      expect(s.at([Number.NaN, 0, 0] as unknown as [number, number, number])).toBeNull();
      expect(s.top(1, Number.POSITIVE_INFINITY)).toBeNull();
    }
  });

  it('follows the layer weights handed over later, the tile let go, and unloading', () => {
    const level = new RuntimeLevel(true);
    level.add([ground(true)]);
    level.addTerrainData([tileData()]);
    const s = level.surface.api;
    expect(level.terrain.memory()!.layerBytes).toBe(17 * 17 * TERRAIN_WEIGHT_BYTES);
    // Heights first, the layer weights handed over later (a worker's page spreads them over frames): layer 0 until then.
    const { weights, ...heights } = tileData();
    level.addTerrainData([{ ...heights, digest: 'tile-a' }]);
    expect(s.at([12, 3, 5.5])).toMatchObject({ layers: [0] });
    level.addTerrainData([{ digest: 'tile-a', layer: 'weights', bytes: weights.slice(0, 10) }, { digest: 'other', layer: 'weights', bytes: weights }]);
    expect(s.at([12, 3, 5.5])).toMatchObject({ layers: [0] });
    level.addTerrainData([{ digest: 'tile-a', layer: 'weights', bytes: weights }]);
    expect(s.at([12, 3, 5.5])).toMatchObject({ layers: [1] });
    level.addTerrainData([{ digest: 'tile-a', dropped: true }]);
    expect(s.at([2, 3, 5.5])).toBeNull();
    level.addTerrainData([tileData()]);
    level.remove(new Set(['ground']));
    expect(s.at([2, 3, 5.5])).toBeNull();
  });
});
