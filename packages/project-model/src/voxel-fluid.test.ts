/**
 * The fluid block's pure rules: the engine's defaults filled in under a
 * block (the settle's flow rate from the material's physics, else the water
 * profile's); an instance chain folded group by group, field by field; the
 * `water` shader's params read as the block's own fields; and the asset ids
 * a block names, by kind.
 */
import { describe, expect, it } from 'vitest';
import { ENGINE_MATERIAL_PROFILES } from './material-profiles';
import { MATERIAL_PARAMS } from './material-schema';
import { FLUID_DEFAULTS, mergeVoxelFluid, resolveVoxelFluid, validateVoxelFluid, voxelFluidRefs, waterParamsAsFluid } from './voxel-fluid';
import type { ModelErrorV2 } from './errors';

const profile = (id: string): number => ENGINE_MATERIAL_PROFILES.find((p) => p.profileId === id)!.flowRate!;

describe('the fluid block', () => {
  it('reads the defaults under what a block leaves out, the flow rate from the material (else water)', () => {
    const none = resolveVoxelFluid(undefined);
    expect(none.look).toEqual(FLUID_DEFAULTS.look);
    expect(none.flow.flowRate).toBe(profile('water'));
    expect(none.sound).toEqual({});
    expect(resolveVoxelFluid(undefined, profile('lava')).flow.flowRate).toBe(0.05);
    const own = resolveVoxelFluid({ flow: { flowRate: 0.3 }, waves: { count: 0 } }, profile('lava'));
    expect(own.flow.flowRate).toBe(0.3);
    expect(own.waves).toEqual({ ...FLUID_DEFAULTS.waves, count: 0 });
    // Mesh water and a fluid saying nothing look alike: the shared quantities' defaults are the water shader's.
    const W = MATERIAL_PARAMS.water;
    expect([none.look.deepColor, none.look.shallowColor, none.look.roughness, none.look.normalScale, none.look.normalTiling, none.look.fresnel]).toEqual([W['color']!.default, W['shallowColor']!.default, W['roughness']!.default, W['normalScale']!.default, W['waveScale']!.default, W['fresnel']!.default]);
    // Every default lies in its field's range.
    const errors: ModelErrorV2[] = [];
    validateVoxelFluid(JSON.parse(JSON.stringify({ ...FLUID_DEFAULTS, flow: { ...FLUID_DEFAULTS.flow, flowRate: profile('water') } })), '/fluid', errors);
    expect(errors).toEqual([]);
  });

  it('folds an instance chain group by group, field by field', () => {
    const root = { look: { deepColor: '#111111', roughness: 0.2 }, waves: { amplitude: 1 }, preset: 'lake' };
    const instance = { look: { roughness: 0.6 }, foam: { shoreWidth: 3 } };
    expect(mergeVoxelFluid([root, undefined, instance])).toEqual({ look: { deepColor: '#111111', roughness: 0.6 }, waves: { amplitude: 1 }, foam: { shoreWidth: 3 }, preset: 'lake' });
    expect(mergeVoxelFluid([undefined, {}])).toBeUndefined();
  });

  it("reads a water shader's params as the block's fields, nothing out of its range", () => {
    const f = waterParamsAsFluid({ color: '#102030', shallowColor: '#405060', opacity: 0.8, roughness: 0.3, normalScale: 2, flow: [0.5, -0.25], waveScale: 6, fresnel: 5, doubleSided: true }, { normalMap: 'tex-waves' });
    expect(f.look?.absorption).toBeCloseTo(-Math.log(0.2), 12);
    expect(f).toEqual({ look: { deepColor: '#102030', shallowColor: '#405060', absorption: f.look?.absorption, roughness: 0.3, normalScale: 2, normalTiling: 6, fresnel: 5, normalMap: 'tex-waves' }, flow: { drift: [0.5, -0.25] } });
    // A fully opaque water is the most absorbing fluid; a param left out leaves the default standing.
    expect(waterParamsAsFluid({ opacity: 1 }).look?.absorption).toBe(100);
    expect(waterParamsAsFluid({})).toEqual({});
    const errors: ModelErrorV2[] = [];
    validateVoxelFluid(waterParamsAsFluid({ opacity: 1, color: '#000000', flow: [10, -10], waveScale: 100 }), '/fluid', errors);
    expect(errors).toEqual([]);
  });

  it('names its textures and sounds apart', () => {
    expect(voxelFluidRefs({ look: { normalMap: 'b' }, foam: { texture: 'a' }, sound: { still: 's2', falling: 's1' } })).toEqual({ textures: ['a', 'b'], sounds: ['s1', 's2'] });
    expect(voxelFluidRefs(undefined)).toEqual({ textures: [], sounds: [] });
  });
});
