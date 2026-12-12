import { describe, expect, it } from 'vitest';
import type { MaterialDef, ModelErrorV2 } from '@thirdlight/project-model';
import { validateBiome } from '@thirdlight/project-model/biome';

import { BIOME_LEFT_OUT, biomeGroundOptions, biomeWith, newBiome, withRuleAdded, withRuleCondition, withRuleMaterial, withRuleMoved, withRuleRemoved } from './biome-edits';

const mat = (materialId: string, id: number, use: string, instanceOf?: string): MaterialDef => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use }, ...(instanceOf !== undefined ? { instanceOf } : {}) }) as unknown as MaterialDef;
const valid = (b: unknown): ModelErrorV2[] => {
  const errors: ModelErrorV2[] = [];
  validateBiome(b, '', errors);
  return errors;
};

describe('the Biome card\'s edits', () => {
  it('a new biome is a valid record: no rules, the fallback everywhere', () => {
    const b = newBiome('hills', 'Hills', 3);
    expect(valid(b)).toEqual([]);
    expect(b.rules).toEqual([]);
    expect(b.fallback).toBe(3);
  });

  it('adds, moves, changes and removes rules in order; each result is a valid record', () => {
    let b = withRuleAdded(withRuleAdded(newBiome('hills', 'Hills', 3), 4), 5);
    expect(b.rules.map((r) => r.material)).toEqual([4, 5]);
    b = withRuleMoved(b, 1, 0)!;
    expect(b.rules.map((r) => r.material)).toEqual([5, 4]);
    expect(withRuleMoved(b, 0, 2)).toBeNull();
    b = withRuleMaterial(b, 0, 6);
    b = withRuleCondition(b, 1, 'slope', { min: 40 });
    b = withRuleCondition(b, 1, 'material', [3]);
    // Kept in the format's order whatever order they were set in.
    expect(Object.keys(b.rules[1]!.conditions!)).toEqual(['material', 'slope']);
    expect(valid(b)).toEqual([]);
    b = withRuleCondition(withRuleCondition(b, 1, 'slope', undefined), 1, 'material', undefined);
    expect(b.rules[1]).toEqual({ material: 4 });
    b = withRuleRemoved(b, 0);
    expect(b.rules).toEqual([{ material: 4 }]);
    expect(biomeWith(b, { depthM: 2, colour: '#112233' })).toMatchObject({ depthM: 2, colour: '#112233', rules: [{ material: 4 }] });
  });

  it('leaves out exactly the conditions a biome refuses', () => {
    expect(BIOME_LEFT_OUT).toEqual(['wetness', 'waterDepth', 'construction']);
    for (const name of BIOME_LEFT_OUT) {
      const b = withRuleCondition(withRuleAdded(newBiome('wet', 'Wet', 3), 3), 0, name, { max: 1 });
      expect(valid(b).map((e) => e.code)).toContain('biome_condition_refused');
    }
  });

  it('offers the ground materials once each, instances folded in, never a liquid', () => {
    const list = [mat('rock', 4, 'terrain'), mat('grass', 3, 'terrain'), mat('water', 5, 'liquid'), mat('wall', 7, 'construction'), { ...mat('mossy', 8, 'terrain', 'rock'), voxel: { id: 8 } } as unknown as MaterialDef];
    expect(biomeGroundOptions(list).map((o) => o.id)).toEqual([3, 4, 7, 8]);
    expect(biomeGroundOptions(list)[0]!.label).toBe('grass · 3');
  });
});
