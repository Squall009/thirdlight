/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of root-colour.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { scatterRuleSeed, type ScatterRule } from '@thirdlight/project-model';
import { COVER_DRAW_KEY, installCoverPlacement } from './cover-gpu';
import { planCover } from './cover-placement';
import { rootBlendAt } from './foliage-nodes';
import { createMaterialLibrary } from './material-library';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';

describe('root-colour.test.ts: heightfield terrain (retired)', () => {
  it('is the setting at the root, none from its height up, and falls smoothly between', () => {
    expect(rootBlendAt(0, 0.8, 0.4)).toBeCloseTo(0.8, 6);
    expect(rootBlendAt(0.4, 0.8, 0.4)).toBe(0);
    expect(rootBlendAt(1, 0.8, 0.4)).toBe(0);
    expect(rootBlendAt(0.2, 0.8, 0.4)).toBeCloseTo(0.4, 6);
    let last = Infinity;
    for (let r = 0; r <= 1; r += 0.05) {
      const k = rootBlendAt(r, 1, 0.5);
      expect(k).toBeLessThanOrEqual(last);
      last = k;
    }
  });
});
