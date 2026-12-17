import { describe, expect, it } from 'vitest';

import { INSTANCE_FLOATS, PLANT_TILE_M } from '@thirdlight/project-model';

import { DENSE, DENSE_START, denseLayout, denseModelGlb, denseModelParts, densePrimitives, denseTileOrigin } from './instance-sets-dense';

describe('the dense instance-sets bench', () => {
  it('130 models of 2 to 28 primitives, most of them few', () => {
    const counts = Array.from({ length: DENSE.models }, (_, i) => densePrimitives(i, 1));
    expect(Math.min(...counts)).toBe(DENSE.minPrimitives);
    expect(Math.max(...counts)).toBeLessThanOrEqual(DENSE.maxPrimitives);
    expect(Math.max(...counts)).toBeGreaterThan(20);
    expect(counts.filter((n) => n <= 8).length).toBeGreaterThan(DENSE.models / 2);
    expect(denseModelParts(7, 1)).toHaveLength(densePrimitives(7, 1));
    // A GLB: the magic `glTF` and its length in the header.
    const glb = denseModelGlb(7, 1);
    expect(new TextDecoder().decode(glb.subarray(0, 4))).toBe('glTF');
    expect(new DataView(glb.buffer, glb.byteOffset).getUint32(8, true)).toBe(glb.byteLength);
  });

  it('one set a model a tile, its copies inside its tile, the start view inside the strip', () => {
    const sets = denseLayout(1);
    expect(sets).toHaveLength(DENSE.columns * DENSE.rows * DENSE.setsPerTile);
    expect(new Set(sets.map((s) => s.name)).size).toBe(sets.length);
    const byTile = new Map<string, number[]>();
    for (const s of sets) {
      const key = s.tile.join(',');
      byTile.set(key, [...(byTile.get(key) ?? []), s.model]);
      const [ox, oz] = denseTileOrigin(s.tile[0], s.tile[1]);
      expect(s.floats).toHaveLength(DENSE.copies * INSTANCE_FLOATS);
      for (let c = 0; c < DENSE.copies; c++) {
        const x = s.floats[c * INSTANCE_FLOATS]!;
        const z = s.floats[c * INSTANCE_FLOATS + 2]!;
        expect(x >= ox && x < ox + PLANT_TILE_M && z >= oz && z < oz + PLANT_TILE_M).toBe(true);
      }
    }
    for (const models of byTile.values()) expect(new Set(models).size).toBe(models.length);
    expect(new Set(sets.map((s) => s.model)).size).toBe(DENSE.models);
    const [sx, sz] = DENSE_START;
    const [x0] = denseTileOrigin(0, 0);
    expect(sx > x0 && sx < x0 + DENSE.columns * PLANT_TILE_M && sz > 0 && sz + 2300 < DENSE.rows * PLANT_TILE_M).toBe(true);
    expect(denseLayout(1)[100]!.floats).toEqual(sets[100]!.floats);
  });
});
