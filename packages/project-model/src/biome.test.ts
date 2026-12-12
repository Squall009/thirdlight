import { describe, expect, it } from 'vitest';
import { DRESSING_CONDITIONS, DRESSING_ANSWERED_BELOW_TAIL } from '@thirdlight/voxel';

import { BIOME_FORMAT, BIOME_REFUSED_CONDITIONS, biomeGroundIds, biomeMissingMaterials, canonicalBiome, canonicalBiomes, validateBiome, validateBiomes, type BiomeDef } from './biome';
import type { ModelErrorV2 } from './errors';

const base: BiomeDef = { biomeFormat: BIOME_FORMAT, biomeId: 'hills', name: 'Hills', colour: '#5a8f3c', depthM: 1, rules: [{ material: 4, conditions: { slope: { min: 40 } } }], fallback: 3 };
const errorsOf = (v: unknown): ModelErrorV2[] => {
  const errors: ModelErrorV2[] = [];
  validateBiome(v, '', errors);
  return errors;
};

describe('the biome record', () => {
  it('the refused conditions are the table\'s column, and every other condition is answered', () => {
    expect(BIOME_REFUSED_CONDITIONS).toEqual(DRESSING_CONDITIONS.filter((n) => !DRESSING_ANSWERED_BELOW_TAIL[n]));
    expect(BIOME_REFUSED_CONDITIONS).toEqual(['wetness', 'waterDepth', 'construction']);
  });

  it('keeps every field through the canonical form, the rules in order and their conditions canonical', () => {
    const b: BiomeDef = { ...base, depthM: 2.5, rules: [{ material: 4, conditions: { noise: { min: 0.5, scale: 8, seed: 0 }, material: [9, 2] } }, { material: 6, conditions: {} }, { material: 3 }] };
    const c = canonicalBiome(b);
    expect(Object.keys(c)).toEqual(['biomeFormat', 'biomeId', 'name', 'colour', 'depthM', 'rules', 'fallback']);
    expect(c).toEqual({ ...b, rules: [{ material: 4, conditions: { material: [2, 9], noise: { min: 0.5, scale: 8 } } }, { material: 6 }, { material: 3 }] });
    expect(canonicalBiome(c)).toEqual(c);
    expect(canonicalBiomes([{ ...base, biomeId: 'z' }, base]).map((x) => x.biomeId)).toEqual(['hills', 'z']);
    expect(errorsOf(c)).toEqual([]);
  });

  it('refuses a rule naming a condition not answered below the media tail, by name', () => {
    for (const name of BIOME_REFUSED_CONDITIONS) {
      const e = errorsOf({ ...base, rules: [{ material: 4, conditions: { [name]: { max: 1 } } }] });
      expect(e.map((x) => x.code)).toEqual(['biome_condition_refused']);
      expect(e[0]!.path).toBe(`/rules/0/conditions/${name}`);
      expect(e[0]!.message).toContain(name);
    }
  });

  it('refuses unknown fields, a newer format, a bad colour, depth, fallback or material, and an id twice', () => {
    expect(errorsOf({ ...base, extra: 1 }).map((x) => x.code)).toEqual(['field_unexpected']);
    expect(errorsOf({ ...base, biomeFormat: 2 }).map((x) => x.code)).toEqual(['biome_format_unsupported']);
    expect(errorsOf({ ...base, colour: '#ABCDEF' }).map((x) => x.path)).toEqual(['/colour']);
    expect(errorsOf({ ...base, depthM: 0.3 }).map((x) => x.path)).toEqual(['/depthM']);
    expect(errorsOf({ ...base, depthM: 0 }).map((x) => x.path)).toEqual(['/depthM']);
    expect(errorsOf({ ...base, fallback: 0 }).map((x) => x.path)).toEqual(['/fallback']);
    expect(errorsOf({ ...base, rules: [{ material: 4, other: 1 }] }).map((x) => x.path)).toEqual(['/rules/0/other']);
    expect(errorsOf({ ...base, rules: [{ material: 4, conditions: { slope: { min: 'x' } } }] }).length).toBeGreaterThan(0);
    const errors: ModelErrorV2[] = [];
    validateBiomes([base, base], '/biomes', errors);
    expect(errors.map((x) => x.code)).toEqual(['id_duplicate']);
  });

  it('names the material ids that are not ground: rules first, then the fallback', () => {
    const ground = biomeGroundIds([
      { materialId: 'grass', voxel: { id: 3, use: 'terrain' } },
      { materialId: 'water', voxel: { id: 5, use: 'liquid' } },
    ] as never);
    expect([...ground]).toEqual([3]);
    expect(biomeMissingMaterials({ rules: [{ material: 4 }, { material: 3 }], fallback: 5 }, ground)).toEqual([{ path: '/rules/0/material', material: 4 }, { path: '/fallback', material: 5 }]);
  });
});
