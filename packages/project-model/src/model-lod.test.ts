/**
 * Levels of detail as data: a model's switch points with the defaults
 * filling what it leaves out, the project's tuning, an instance set's
 * density falloff and the record's validation.
 */
import { describe, expect, it } from 'vitest';

import { validateModelComponent } from './components';
import { canonicalScatterRules, validateScatterRules, type ScatterRule } from './scatter';
import { canonicalModelLod, INSTANCE_DENSITY_MIN_NEW, instanceDensityOf, LOD_ERROR_SCREEN, LOD_SCREEN_SIZES_DEFAULT, lodCullSizeOf, lodErrorOf, lodScreenSizesFor, lodTuningOf, modelLodProblems } from './model-lod';

describe('model LOD settings', () => {
  it('the defaults are the engine-wide sizes; levels past the list keep the last', () => {
    expect(lodScreenSizesFor(undefined, 3)).toEqual([0.08, 0.03]);
    expect(lodScreenSizesFor(undefined, 7)).toEqual([...LOD_SCREEN_SIZES_DEFAULT, 0.005, 0.005]);
    expect(lodScreenSizesFor(undefined, 1)).toEqual([]);
  });

  it("a model's own sizes come first; past them the defaults, kept below its last", () => {
    expect(lodScreenSizesFor({ screenSizes: [0.2] }, 3)).toEqual([0.2, 0.03]);
    expect(lodScreenSizesFor({ screenSizes: [0.02] }, 4)).toEqual([0.02, 0.01, 0.005]);
    expect(lodCullSizeOf({ cullSize: 0.004 })).toBe(0.004);
    expect(lodCullSizeOf(undefined)).toBe(0);
  });

  it('a level that says how far off it is takes over where that is too small to see, unless the model has its own sizes', () => {
    const at = (error: number): number => LOD_ERROR_SCREEN / error;
    expect(lodScreenSizesFor(undefined, 4, [0.002, 0.005, 0.02])).toEqual([at(0.002), at(0.005), at(0.02)]);
    // One that does not say goes by the default, kept below the one before it.
    expect(lodScreenSizesFor(undefined, 4, [0.002, null, 0.05])).toEqual([at(0.002), 0.03, at(0.05)]);
    expect(lodScreenSizesFor(undefined, 3, [0.05, null])).toEqual([at(0.05), at(0.05)]);
    // One no worse than the level before it is drawn in its place; one good enough with the model filling the screen from there on.
    expect(lodScreenSizesFor(undefined, 3, [0.01, 0.004])).toEqual([at(0.01), at(0.01)]);
    expect(lodScreenSizesFor(undefined, 2, [LOD_ERROR_SCREEN / 3])).toEqual([1]);
    expect(lodScreenSizesFor({ screenSizes: [0.2] }, 3, [0.002, 0.02])).toEqual([0.2, at(0.02)]);
    expect(lodScreenSizesFor({ screenSizes: [0.02] }, 3, [0.002, 0.01])).toEqual([0.02, 0.01]);
    for (const [extras, error] of [[{ lodError: 0.01 }, 0.01], [{ lodError: 0 }, null], [{ lodError: -1 }, null], [{ lodError: '0.01' }, null], [{}, null], [undefined, null]] as const) expect(lodErrorOf(extras)).toBe(error);
  });

  it('validates sizes, cull and keys; an empty value is not stored', () => {
    expect(modelLodProblems({ screenSizes: [0.1, 0.05], cullSize: 0.01 }, '/lod')).toEqual([]);
    expect(modelLodProblems({ screenSizes: [0.1, 0.1] }, '/lod').map((e) => e.path)).toEqual(['/lod/screenSizes/1']);
    expect(modelLodProblems({ screenSizes: [0] }, '/lod')).toHaveLength(1);
    expect(modelLodProblems({ cullSize: 1 }, '/lod')).toHaveLength(1);
    expect(modelLodProblems({ other: 1, cullSize: 0.1 }, '/lod').map((e) => e.code)).toEqual(['field_unexpected']);
    expect(modelLodProblems({}, '/lod')).toHaveLength(1);
    expect(canonicalModelLod({ cullSize: 0 })).toBeUndefined();
  });

  it('the project tuning clamps to its ranges; an instance set fills its falloff from the defaults', () => {
    expect(lodTuningOf({})).toEqual({ bias: 1, hysteresis: 0.1 });
    expect(lodTuningOf({ lod_bias: 10, lod_hysteresis: 0 })).toEqual({ bias: 4, hysteresis: 0 });
    // A set that does not set densityMin keeps every copy (as sets did before thinning); new sets write 0.25.
    expect(instanceDensityOf(undefined)).toEqual({ start: 0.02, end: 0.005, min: 1 });
    expect(instanceDensityOf({ densityMin: INSTANCE_DENSITY_MIN_NEW })).toEqual({ start: 0.02, end: 0.005, min: 0.25 });
    expect(instanceDensityOf({ densityMin: 1, densityEnd: 0.5 })).toEqual({ start: 0.02, end: 0.02, min: 1 });
  });
});

describe('switch points of a placement and of a rule, in place of the model\'s', () => {
  const paths = (run: (errors: never[]) => void): string[] => {
    const errors: never[] = [];
    run(errors);
    return errors.map((e) => (e as { path: string }).path);
  };

  it('a model component\'s own lod: validated as the asset\'s, absent when not set', () => {
    const model = (lod?: unknown) => ({ asset: { assetId: 'rocks' }, piece: 'stump', ...(lod !== undefined ? { lod } : {}) });
    expect(paths((e) => validateModelComponent(model(), '/model', e))).toEqual([]);
    expect(paths((e) => validateModelComponent(model({ screenSizes: [0.6, 0.35, 0.18] }), '/model', e))).toEqual([]);
    expect(paths((e) => validateModelComponent(model({ screenSizes: [0.6, 0.7] }), '/model', e))).toEqual(['/model/lod/screenSizes/1']);
    expect(paths((e) => validateModelComponent(model({ cullSize: 1 }), '/model', e))).toEqual(['/model/lod/cullSize']);
  });

  it('a scatter rule\'s own lod: validated, kept field by field in canonical form, left out when empty', () => {
    const rule: ScatterRule = { id: 'shrub', asset: { assetId: 'forest', piece: 'shrub' }, density: 0.5 };
    expect(paths((e) => validateScatterRules([{ ...rule, lod: { screenSizes: [0.4], cullSize: 0.01 } }], '/r', e, false))).toEqual([]);
    expect(paths((e) => validateScatterRules([{ ...rule, lod: { screenSizes: [] } }], '/r', e, false))).toEqual(['/r/0/lod/screenSizes']);
    const [kept, plain] = canonicalScatterRules([{ ...rule, lod: { cullSize: 0.01, screenSizes: [0.4] } }, { ...rule, lod: {} }]);
    expect(kept!.lod).toEqual({ screenSizes: [0.4], cullSize: 0.01 });
    expect(Object.keys(kept!.lod!)).toEqual(['screenSizes', 'cullSize']);
    expect('lod' in plain!).toBe(false);
  });
});
