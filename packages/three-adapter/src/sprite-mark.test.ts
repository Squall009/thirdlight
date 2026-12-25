/** What becomes of a sprite's mark under everything the engine draws over it. */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { blendedMaterials, blendOver } from './blend-fixture';
import { SHARP_MARK, SPRITE_MARK } from './sprite-mark';

/** The engine's own blends (three's additive one is not among them: it adds the alphas up). */
const drawn = blendedMaterials().filter(([name]) => !name.startsWith('additive') && !name.startsWith('subtractive'));
const alphaAfter = (m: THREE.Material, alpha: number, behind: number): number => blendOver(m, [1, 1, 1, alpha], [1, 1, 1, behind])[3]!;

describe('the mark of a sprite in the alpha of the scene\'s colour', () => {
  it('stays while less than half of the pixel is covered', () => {
    expect(drawn.map(([name]) => name)).toEqual(expect.arrayContaining(['normal', 'effect alpha', 'effect additive', 'effect premultiplied', 'effect multiply', 'decal blend', 'decal multiply', 'decal add']));
    for (const [name, m] of drawn) {
      expect(alphaAfter(m, 0.45, SPRITE_MARK), name).toBeGreaterThan(SPRITE_MARK - 0.5);
      expect(alphaAfter(m, 0.45, SHARP_MARK), name).toBeGreaterThan(SPRITE_MARK + 1 / 64);
    }
  });

  it('comes from nothing else: no glow adds up to one, nor makes a sprite one that is always in focus', () => {
    for (const [name, m] of drawn) {
      for (const behind of [1, SPRITE_MARK]) {
        let alpha = behind;
        for (let i = 0; i < 20; i++) alpha = alphaAfter(m, 0.9, alpha);
        expect(alpha, name).toBeLessThanOrEqual(behind + 1e-9);
      }
    }
  });

  it('is left as it was by what only adds light', () => {
    for (const name of ['effect additive', 'decal add']) {
      const m = drawn.find(([n]) => n === name)![1];
      expect(blendOver(m, [0.5, 1, 0, 0.5], [1, 1, 1, SHARP_MARK]), name).toEqual([1.25, 1.5, 1, SHARP_MARK]);
    }
  });
});
