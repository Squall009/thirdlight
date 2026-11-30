/**
 * Archived in 48.2 (block layers removed): cases moved out of terrain.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it, vi } from 'vitest';
import { canonicalTerrain, terrainFlatStep, terrainHeightOf, terrainStepOf, terrainTileKey, validateTerrainComponent, type TerrainComponent } from './terrain';
import { holeTerrain, paintTerrain, paintTerrainSample, rampTerrain, sculptTerrain, TerrainSamples, terrainNoise, type TerrainSculptKind } from './terrain-edit';
import { TerrainField } from './terrain-field';
import { decodeHeightmap, importHeightmap } from './terrain-import';
import { decodeTerrainTile, encodeTerrainTile, flatTerrainTile, readTerrainTileBlob, setTerrainHole, terrainHoleAt, terrainLayersAt, terrainTileBlobBytes, terrainTileBytes, wrapTerrainTile, TERRAIN_PAINT_BYTES, type TerrainTile } from './terrain-tile';
import type { ModelErrorV2 } from './errors';

describe('terrain.test.ts: block layers (retired)', () => {
describe('block layer to terrain', () => {
  const TYPES: BlockType[] = [{ blockId: 'soil', name: 'Soil', variants: [{ color: '#886644' }], shape: 'full' }];
  const types = new Map(TYPES.map((t) => [t.blockId, t]));
  const LAYER: BlockLayerComponent = { cellSize: [2, 0.5, 2], bounds: { min: [0, 0, 0], max: [8, 16, 8] } };

  it('takes the corner heights at every sample and cuts holes over empty columns', () => {
    const g = new BlockGrid(LAYER);
    const columns: number[] = [];
    // A slope rising along x by one row per column (corners in rows), one column left empty.
    for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) if (!(x === 3 && z === 3)) columns.push(x, z, 2 + x, 3 + x, 3 + x, 2 + x);
    const r = applyBlockEdits(g, [{ kind: 'fill', box: [0, 0, 0, 8, 1, 8], cell: { block: 'soil' } }, { kind: 'cells', at: [3, 0, 3], cell: null }, { kind: 'surface', columns }], { types, stamps: new Map() });
    expect(r.ok).toBe(true);
    const data = g.toData('layer-1', null, g.chunkKeys());
    const s = new TerrainSamples({ tileSamples: 17, spacing: 1, heightRange: [-10, 54] }, new Map());
    // The layer sits at (10, 1, 0); the terrain object at (10, 0, 0): the layer's x 0 is the terrain's x 0.
    const out = blockLayerToTerrain(s, { component: LAYER, data, types, origin: [10, 1, 0] }, [10, 0, 0]);
    expect(out.added).toBe(1);
    expect(out.clamped).toBe(0);
    // Sample (x, z) metres → layer column x / 2: height = 1 + rows × 0.5 with rows = 2 + x / 2 along the slope.
    for (const x of [0, 2, 5, 9, 16]) expect(s.heightOf(s.step(x, 5)!)).toBeCloseTo(1 + (2 + x / 2) * 0.5, 2);
    const t = s.tile(0, 0)!;
    expect(terrainHoleAt(t, 6, 6)).toBe(true);
    expect(terrainHoleAt(t, 7, 7)).toBe(true);
    expect(terrainHoleAt(t, 4, 4)).toBe(false);
    expect(out.holes).toBe(4);
  });
});
});
