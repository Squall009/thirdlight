/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of surface-rules.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { SurfaceRuleSet, canonicalSurfaceRules, ruleNoise, ruleRangeAt, validateSurfaceRules, type SurfacePoint, type SurfaceRule } from './surface-rules';
import { bakeTerrainRules, terrainBakeMargin, terrainBakeRect } from './terrain-rules';
import { TerrainSamples, paintTerrain, sculptTerrain } from './terrain-edit';
import { cloneTerrainTile, flatTerrainTile, terrainBakedLayers, terrainLayersAt, TERRAIN_WEIGHT_BYTES, type TerrainTile } from './terrain-tile';
import { terrainFlatStep, terrainStepOf, terrainTileKey, type TerrainComponent } from './terrain';
import type { ModelErrorV2 } from './errors';


// ---- terrain ----------------------------------------------------------------------------------------

const TERRAIN: Pick<TerrainComponent, 'tileSamples' | 'spacing' | 'heightRange'> = { tileSamples: 33, spacing: 1, heightRange: [-50, 150] };
const N = 32;
/** 2 × 2 tiles of rolling ground with a steep wall along x = 40 (rising 12 m over 4 m). */
function rolling(): Map<string, TerrainTile> {
  const tiles = new Map<string, TerrainTile>();
  for (let tz = 0; tz < 2; tz++) {
    for (let tx = 0; tx < 2; tx++) {
      const t = flatTerrainTile(33, terrainFlatStep(TERRAIN.heightRange));
      for (let j = 0; j <= N; j++) {
        for (let i = 0; i <= N; i++) {
          const x = tx * N + i;
          const z = tz * N + j;
          const h = 2 * Math.sin(x / 7) * Math.cos(z / 9) + Math.max(0, Math.min(12, (x - 38) * 3));
          t.heights[j * 33 + i] = terrainStepOf(TERRAIN.heightRange, h);
        }
      }
      tiles.set(terrainTileKey(tx, tz), t);
    }
  }
  return tiles;
}
const RULES: SurfaceRule[] = [
  { layer: 5, slope: { min: 50, fade: 8 } },
  { layer: 2, cavity: { min: 0.3, fade: 0.3, radius: 3 } },
  { layer: 7, noise: { scale: 6, seed: 3, min: 0.7, fade: 0.1 }, weight: { layer: 5, max: 0.2 } },
];
const ORIGIN = [100, 5, -40];
const bytes = (tiles: ReadonlyMap<string, TerrainTile>): string[] => [...tiles.entries()].sort().map(([k, t]) => `${k}:${(t.weights ?? new Uint8Array(0)).join(',')}`);

describe('terrain rule bake', () => {
  it('paints steep ground by slope; edge samples two tiles share agree', () => {
    const s = new TerrainSamples(TERRAIN, rolling());
    expect(bakeTerrainRules(s, new SurfaceRuleSet(RULES), ORIGIN, null)).toBeGreaterThan(100);
    const t10 = s.tile(1, 0)!;
    // Sample (x 40, z 10) is on the wall: layer 5; (x 20, z 10) is gentle ground.
    expect(terrainBakedLayers(t10, 10 * 33 + 8).layers[0]).toBe(5);
    const gentle = terrainBakedLayers(s.tile(0, 0)!, 10 * 33 + 20);
    expect(gentle.layers).not.toContain(5);
    for (let j = 0; j <= N; j++) {
      const a = s.tile(0, 0)!.weights!.subarray((j * 33 + N) * TERRAIN_WEIGHT_BYTES, (j * 33 + N + 1) * TERRAIN_WEIGHT_BYTES);
      const b = s.tile(1, 0)!.weights!.subarray(j * 33 * TERRAIN_WEIGHT_BYTES, (j * 33 + 1) * TERRAIN_WEIGHT_BYTES);
      expect([...a]).toEqual([...b]);
    }
  });

  it('an edit baked over the samples it moved gives the bytes of a full bake', () => {
    const set = new SurfaceRuleSet(RULES);
    const base = new TerrainSamples(TERRAIN, rolling());
    bakeTerrainRules(base, set, ORIGIN, null);
    const before = new Map([...base.all()].map(([k, t]) => [k, cloneTerrainTile(t)]));
    // A sculpt near the tiles' corner, then a bake of only what it changed.
    const s = new TerrainSamples(TERRAIN, before);
    sculptTerrain(s, { kind: 'raise', at: [31, 30], radius: 5, strength: 6, falloff: 'smooth' });
    const written = new Map([...s.touched].map((k) => [k, s.all().get(k)!]));
    const rect = terrainBakeRect(before, written, N, terrainBakeMargin(set, 1));
    expect(rect).not.toBeNull();
    bakeTerrainRules(s, set, ORIGIN, rect);
    const full = new TerrainSamples(TERRAIN, new Map([...s.all()].map(([k, t]) => [k, cloneTerrainTile(t)])));
    bakeTerrainRules(full, set, ORIGIN, null);
    expect(bytes(s.all())).toEqual(bytes(full.all()));
    // And the edit changed something there.
    expect(bytes(s.all())).not.toEqual(bytes(before));
  });

  it('hand paint stays over the rules through a bake', () => {
    const s = new TerrainSamples(TERRAIN, rolling());
    paintTerrain(s, { at: [40, 10], radius: 2, strength: 1, falloff: 'constant', layer: 9 });
    bakeTerrainRules(s, new SurfaceRuleSet(RULES), ORIGIN, null);
    const t = s.tile(1, 0)!;
    expect(terrainLayersAt(t, 10 * 33 + 8)).toEqual({ layers: [9], weights: [255] });
    // Next to the paint the rules show.
    expect(terrainLayersAt(t, 20 * 33 + 8).layers[0]).toBe(5);
    // No rules: every sample back to layer 0 (the weights hold their default).
    bakeTerrainRules(s, new SurfaceRuleSet([]), ORIGIN, null);
    expect(terrainBakedLayers(s.tile(1, 0)!, 20 * 33 + 8)).toEqual({ layers: [0], weights: [255] });
    expect(terrainLayersAt(s.tile(1, 0)!, 10 * 33 + 8)).toEqual({ layers: [9], weights: [255] });
  });
});
