/**
 * Archived in 48.2 (block layers removed): cases moved out of cover-placement.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { bakeScatterCell, flatTerrainTile, scatterRuleSeed, SplineScatterBands, terrainScatterSurface, terrainSplineInputs, TerrainField, ruleRangeAt, type ScatterRule, type SplineComponent, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';
import { COVER_DRAW_KEY, CoverGpu, installCoverPlacement } from './cover-gpu';
import { coverDrawPlacement } from './cover-gpu-texels';
import { coverCandidate, coverMaskSide, coverRandom, coverShare, listCoverPatches, planCover, type CoverPatch, type CoverRuleConsts, type CoverTexels, type CoverTileRef } from './cover-placement';
import { CoverGenerator } from './cover-worker';
import { metresPerStep, packHeightNormalAlone, packLayers, TERRAIN_TEXEL_BYTES } from './terrain-texels';
import { terrainUniforms } from './terrain-material';
import type { TerrainCoverSurface } from './terrain-view';
import { createMaterialLibrary } from './material-library';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { CullView } from './view-cull';
import type { ModelInstance } from './visual';

describe('cover-placement.test.ts: block layers (retired)', () => {
  it('makes a rule\'s mask over a tile that matches the stored scatter\'s own band, region and cavity tests', () => {
    const gen = generator();
    const bands = new SplineScatterBands(terrainSplineInputs([{ id: road.id, components: { spline: road.component, transform: { position: road.origin } } }]));
    const excluded = regionExcluder([{ regions: new Map([['yard', regions[0]!.boxes]]), cellSize: [2, 2, 2], origin: [0, 0, 0] }]);
    const ground = terrainScatterSurface(field);
    const masks = { g: gen.mask('t', 'g', 0, 0), h: gen.mask('t', 'h', 0, 0), f: gen.mask('t', 'f', 0, 0) };
    for (const m of Object.values(masks)) expect(m?.length).toBe(side * side);
    const refs: Record<string, (x: number, z: number) => number> = {
      g: (x, z) => (bands.cleared(x, z, 'g') ? 0 : 1),
      f: (x, z) => (bands.cleared(x, z, 'f') || excluded(x, z, ['yard']) ? 0 : 1),
      h: (x, z) => (bands.cleared(x, z, 'h') ? 0 : ((g) => (g === null ? 1 : ruleRangeAt(hollow.cavity!, g.cavity(3))))(ground.at(x, z))),
    };
    let rnd = 12345;
    const next = (): number => ((rnd = (Math.imul(rnd, 1103515245) + 12345) >>> 0) / 4294967296);
    let checked = 0;
    for (let n = 0; n < 4000; n++) {
      const x = ORIGIN[0]! + next() * TILE;
      const z = ORIGIN[2]! + next() * TILE;
      for (const [id, ref] of Object.entries(refs)) {
        // A point a texel from where the reference changes may read either side.
        const here = ref(x, z);
        const edge = [[-1, -1], [1, -1], [-1, 1], [1, 1]].some(([dx, dz]) => Math.abs(ref(x + dx! * texel, z + dz! * texel) - here) > 0.05);
        if (edge) continue;
        checked += 1;
        expect(Math.abs(at(masks[id as keyof typeof masks], x, z) / 255 - here)).toBeLessThan(0.06);
      }
    }
    expect(checked).toBeGreaterThan(8000);
    // The road and the region are cleared, the cavity varies.
    expect(at(masks.g, 0, 70)).toBe(0);
    expect(at(masks.g, 0, 90)).toBe(255);
    expect(at(masks.f, 70, 20)).toBe(0);
    expect(at(masks.g, 70, 20)).toBe(255);
    expect(new Set(masks.h).size).toBeGreaterThan(20);
    // A tile no band, region or cavity touches needs none.
    const far = new CoverGenerator();
    far.apply({ t: 'coverTile', digest: 'x', tile: rollingTile() });
    far.apply({ t: 'coverSource', id: 't', source: { kind: 'terrain', component: { ...COMP, scatter: [flat] }, origin: ORIGIN, rules: [flat] } });
    expect(far.mask('t', 'g', 0, 0)).toBeNull();
  });
});
