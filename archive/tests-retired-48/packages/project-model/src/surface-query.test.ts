/**
 * One surface query over terrain: the height, normal and slope it reports,
 * a hole, a point sunk into the ground, and the material layer weights
 * (terrain's baked layers). Neutral fixtures only.
 */
import { describe, expect, it } from 'vitest';

import { surfaceAt, type SurfaceSource } from './surface-query';
import { TerrainField } from './terrain-field';
import { flatTerrainTile, setTerrainHole, writeSampleLayers, TERRAIN_WEIGHT_BYTES, type TerrainTile } from './terrain-tile';
import { terrainFlatStep, type TerrainComponent } from './terrain';

/** A 16 × 16 m terrain (one tile of 17 samples, 1 m apart) at the origin, flat at 1 m, layer 1 on its +x half. */
function terrain(hole?: [number, number]): SurfaceSource {
  const comp: TerrainComponent = { tileSamples: 17, spacing: 1, heightRange: [0, 2], tiles: [{ x: 0, z: 0, data: 'd' }] };
  const t: TerrainTile = flatTerrainTile(17, terrainFlatStep(comp.heightRange));
  t.heights.fill(Math.round(65535 / 2));
  t.weights = new Uint8Array(17 * 17 * TERRAIN_WEIGHT_BYTES);
  for (let z = 0; z < 17; z++) for (let x = 0; x < 17; x++) writeSampleLayers(t.weights, (z * 17 + x) * TERRAIN_WEIGHT_BYTES, x >= 8 ? [1, 0] : [0], x >= 8 ? [200, 55] : [255]);
  if (hole !== undefined) setTerrainHole(t, hole[0], hole[1], true);
  return { kind: 'terrain', id: 'ground', field: new TerrainField(comp, [0, 0, 0], new Map([['0,0', t]])) };
}

describe('surfaceAt', () => {
  it('answers from the terrain: its height, normal and the layers its samples show', () => {
    const sources = [terrain()];
    const off = surfaceAt(sources, 2.2, 5, 6)!;
    expect(off).toMatchObject({ source: 'terrain', object: 'ground', layers: [0], weights: [1], wetness: 0 });
    expect(off.height).toBeCloseTo(1, 4);
    expect(surfaceAt(sources, 12, 5, 6)!.layers).toEqual([1, 0]);
    expect(surfaceAt(sources, 12, 5, 6)!.weights[0]).toBeCloseTo(200 / 255, 6);
    // Off it, or over a hole: none.
    expect(surfaceAt(sources, -5, 5, 6)).toBeNull();
    expect(surfaceAt([terrain([5, 5])], 5.5, 5, 5.5)).toBeNull();
  });

  it('a point sunk into the ground stands on it; one deep in the ground climbs to it', () => {
    expect(surfaceAt([terrain()], 6, 0.9, 6)).toMatchObject({ source: 'terrain' });
    expect(surfaceAt([terrain()], 2, -4, 2)!.height).toBeCloseTo(1, 4);
    expect(surfaceAt([terrain()], 6, Infinity, 6)).toMatchObject({ source: 'terrain' });
  });

  it('refuses a point that is not one', () => {
    expect(surfaceAt([terrain()], Number.NaN, 0, 0)).toBeNull();
    expect(surfaceAt([terrain()], 0, Number.NaN, 0)).toBeNull();
  });
});
