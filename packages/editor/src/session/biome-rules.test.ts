/**
 * The Rules rail's biome section in words: the backend's probe answer (the
 * biome at a column, the rule that won, each earlier rule's failing
 * condition or fade) named with the project's biomes and materials.
 */
import type { BiomeDef, MaterialDef } from '@thirdlight/project-model';
import { surfacePointOut, VOXEL_ROLE, VOXEL_SIZE_M, type BiomeProbe, type SurfacePoint } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { biomeProbeColumn, biomeRulesText, type BiomeProbeRead } from './biome-rules';

const mat = (id: number, name: string): MaterialDef => ({ materialId: name.toLowerCase(), name, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'terrain' } });
const MATERIALS = [mat(3, 'Turf'), mat(4, 'Rock'), mat(5, 'Sand')];
const MEADOW: BiomeDef = { biomeFormat: 1, biomeId: 'meadow', name: 'Meadow', colour: '#40a040', depthM: 1, rules: [{ material: 4, conditions: { slope: { min: 40 } } }, { material: 5, conditions: { height: { max: 0 } } }], fallback: 3 };
const ground = (over: Partial<SurfacePoint> = {}): SurfacePoint => ({ ...surfacePointOut(), row: 3, height: 2, slope: 12, material: 3, role: VOXEL_ROLE.terrain, sky: 1, ...over });
const probe = (over: Partial<BiomeProbe>): BiomeProbe => ({ own: 1, id: 1, masked: false, point: ground(), threshold: 0.4, rules: [], won: -1, material: 3, ...over });
const read = (p: BiomeProbe | null, o: Partial<BiomeProbeRead> = {}): BiomeProbeRead => ({ world: 'w', layer: 7, x: 20, z: 30, own: 'meadow', biome: 'meadow', probe: p, ...o });

describe('the Rules rail: the biome at the held point', () => {
  it('asks for the world column under a point in metres', () => {
    expect(biomeProbeColumn(10.2, -0.1)).toEqual({ x: Math.floor(10.2 / VOXEL_SIZE_M), z: -1 });
  });
  it('names the rule that won, and each earlier rule\'s failing condition with the value read', () => {
    const a = biomeRulesText(read(probe({ point: ground({ height: -1 }), rules: [{ index: 0, material: 4, share: 0, why: 'slope' }, { index: 1, material: 5, share: 1, why: null }], won: 1, material: 5 })), [MEADOW], MATERIALS);
    expect(a.biome).toBe('meadow');
    expect(a.note).toBe('Meadow here: rule 2 gives Sand.');
    expect(a.rules.map((r) => [r.index, r.won])).toEqual([[0, false], [1, true]]);
    expect(a.rules[0]!.text).toBe('gives Rock: not here, the slope here is 12°; it grows where it is at least 40°');
    expect(a.rules[1]!.text).toBe('gives Sand: it won here (its share 100 %, the column needed over 40 %)');
  });
  it('says when the fallback gave the material, a rule fading here, and a column the border blend changed', () => {
    const a = biomeRulesText(read(probe({ rules: [{ index: 0, material: 4, share: 0.25, why: 'thinned' }, { index: 1, material: 5, share: 0, why: 'height' }] }), { own: null }), [MEADOW], MATERIALS);
    expect(a.note).toBe('Meadow here (the map says no biome; the border blend gives this column Meadow): no rule won: the fallback gives Turf.');
    expect(a.rules[0]!.text).toBe("gives Rock: its conditions hold, but it is fading here (its share 25 % did not beat the column's 40 %)");
    expect(a.rules[1]!.text).toMatch(/^gives Sand: not here, the height here is 2 m; it grows where it is at most 0 m/);
  });
  it('says why the layer passes: no layer, no biome, a biome the project lacks, the mask, no surface', () => {
    expect(biomeRulesText(read(null, { layer: null, own: null, biome: null }), [MEADOW], MATERIALS).note).toMatch(/no biome layer switched on/);
    expect(biomeRulesText(read(probe({ won: null, material: 0 }), { own: null, biome: null }), [MEADOW], MATERIALS).note).toMatch(/^No biome here: /);
    expect(biomeRulesText(read(probe({}), { own: 'gone', biome: 'gone' }), [MEADOW], MATERIALS).note).toMatch(/"gone" here, which the project does not hold/);
    expect(biomeRulesText(read(probe({ masked: true, won: null, material: 0 })), [MEADOW], MATERIALS).note).toMatch(/mask keeps it off/);
    expect(biomeRulesText(read(probe({ point: null, won: null, material: 0 })), [MEADOW], MATERIALS).note).toMatch(/over no top surface/);
  });
});
