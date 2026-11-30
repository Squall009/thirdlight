/**
 * Material rules: the conditions and their fades and the layer stack.
 */
import { describe, expect, it } from 'vitest';

import { SurfaceRuleSet, canonicalSurfaceRules, ruleNoise, ruleRangeAt, validateSurfaceRules, type SurfacePoint, type SurfaceRule } from './surface-rules';
import type { ModelErrorV2 } from './errors';

const at = (o: Partial<SurfacePoint>): SurfacePoint => ({ x: 0, y: 0, z: 0, slope: 0, wall: false, cavity: () => 0, ...o });
function layersOf(set: SurfaceRuleSet, p: SurfacePoint): Record<number, number> {
  const layers: number[] = [];
  const weights: number[] = [];
  const n = set.evaluate(p, layers, weights);
  const out: Record<number, number> = {};
  for (let i = 0; i < n; i++) out[layers[i]!] = weights[i]!;
  return out;
}

describe('surface rules', () => {
  it('ranges fade smoothly outside their ends', () => {
    expect(ruleRangeAt({ min: 30 }, 29)).toBe(0);
    expect(ruleRangeAt({ min: 30, fade: 10 }, 30)).toBe(1);
    expect(ruleRangeAt({ min: 30, fade: 10 }, 25)).toBe(0.5);
    expect(ruleRangeAt({ min: 30, fade: 10 }, 20)).toBe(0);
    expect(ruleRangeAt({ max: 5, fade: 2 }, 6)).toBe(0.5);
    expect(ruleRangeAt({ min: 0, max: 1 }, 0.5)).toBe(1);
  });

  it('stacks in order: a slope rule over the base, a later rule over both, weights summing to 255', () => {
    const set = new SurfaceRuleSet([{ layer: 3, slope: { min: 40 } }, { layer: 2, height: { min: 100 }, strength: 0.5 }]);
    expect(layersOf(set, at({ slope: 10 }))).toEqual({ 0: 255 });
    expect(layersOf(set, at({ slope: 60 }))).toEqual({ 3: 255 });
    expect(layersOf(set, at({ slope: 60, y: 120 }))).toEqual({ 3: 128, 2: 127 });
    expect(layersOf(set, at({ slope: 10, y: 120 }))).toEqual({ 0: 127, 2: 128 });
  });

  it('reads faces, block types, metadata, cavity and the layers so far', () => {
    const set = new SurfaceRuleSet([
      { layer: 1, face: 'wall' },
      { layer: 2, blocks: ['brick'] },
      { layer: 3, meta: { wet: true } },
    ]);
    expect(layersOf(set, at({ wall: true }))).toEqual({ 1: 255 });
    expect(layersOf(set, at({ block: 'brick' }))).toEqual({ 2: 255 });
    expect(layersOf(set, at({ block: 'stone' }))).toEqual({ 0: 255 });
    expect(layersOf(set, at({ meta: (k) => (k === 'wet' ? true : undefined) }))).toEqual({ 3: 255 });
    const hollow = new SurfaceRuleSet([{ layer: 1, cavity: { min: 0.5, radius: 4 } }, { layer: 2, weight: { layer: 1, max: 0.2 } }]);
    let asked = 0;
    // Measured once per point however many rules read it.
    expect(layersOf(hollow, at({ cavity: (r) => (asked++, r === 4 ? 1 : 0) }))).toEqual({ 1: 255 });
    expect(asked).toBe(1);
    expect(layersOf(hollow, at({ cavity: () => 0 }))).toEqual({ 2: 255 });
  });

  it('noise is a mask in world space, the same at the same point', () => {
    const a = ruleNoise(3.3, 1.2, -7.9, 5);
    expect(a).toBe(ruleNoise(3.3, 1.2, -7.9, 5));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
    expect(ruleNoise(3.3, 1.2, -7.9, 6)).not.toBe(a);
    const set = new SurfaceRuleSet([{ layer: 1, noise: { scale: 4, min: 0.5 } }]);
    let hits = 0;
    for (let x = 0; x < 64; x++) if ((layersOf(set, at({ x, z: x * 0.7 }))[1] ?? 0) > 0) hits += 1;
    expect(hits).toBeGreaterThan(8);
    expect(hits).toBeLessThan(56);
  });

  it('validates: block conditions on block layers only, their layers 0-3', () => {
    const check = (v: unknown, blocks: boolean): string[] => {
      const errors: ModelErrorV2[] = [];
      validateSurfaceRules(v, '/rules', errors, blocks);
      return errors.map((e) => e.path);
    };
    expect(check([{ layer: 5, slope: { min: 30, fade: 5 } }, { layer: 1, noise: { scale: 3, seed: 2, max: 0.4 } }], false)).toEqual([]);
    expect(check([{ layer: 5 }], true)).toEqual(['/rules/0/layer']);
    expect(check([{ layer: 1, blocks: ['a'] }], false)).toEqual(['/rules/0/blocks']);
    expect(check([{ layer: 1, slope: { min: 50, max: 40 } }, { layer: 1, noise: { min: 0 } }, { layer: 1, what: 1 }], false)).toEqual(['/rules/0/slope', '/rules/1/noise/scale', '/rules/2/what']);
    expect(canonicalSurfaceRules([{ layer: 1, strength: 1, slope: { fade: 0, min: 3 } }])).toEqual([{ layer: 1, slope: { min: 3 } }]);
  });
});
