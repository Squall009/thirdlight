/**
 * What a stage that smooths edges leaves alone (three-adapter `sprite-mark.ts`): the shader's own arithmetic evaluated
 * on the CPU node by node, the way the GPU runs its WGSL (tests/support/tsl-cpu.ts), over a small picture's alphas.
 */
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { isSprite, SPRITE_MARK, touchesSprite } from '../packages/three-adapter/src/sprite-mark';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;

/** Which pixels of a picture are left as they were drawn (`s`: a sprite's, `.`: the 3D world's, `-`: the empty sky). */
function kept(picture: readonly string[]): string[] {
  const alpha: Record<string, number> = { s: SPRITE_MARK, '.': 1, '-': 0 };
  const at = (x: number, y: number): number => alpha[picture[Math.min(picture.length - 1, Math.max(0, y))]![Math.min(picture[0]!.length - 1, Math.max(0, x))]!]!;
  return picture.map((row, y) => [...row].map((_, x) => (evaluate(touchesSprite((right, down) => TSL.uniform(at(x + right, y + down))), Math.fround) === true ? '#' : ' ')).join(''));
}

/** What is left of an alpha under a see-through surface that covers `share` of the pixel. */
const under = (alpha: number, share: number): boolean => evaluate(isSprite(TSL.uniform(alpha * (1 - share) + share)), Math.fround) as boolean;

describe('what an edge smoothing leaves alone', () => {
  it('is every pixel of a sprite and those beside, above and below one', () => {
    expect(kept(['.....', '.....', '..s..', '.....', '-----'])).toEqual(['     ', '  #  ', ' ### ', '  #  ', '     ']);
    expect(kept(['ss---', 'ss---', '.....'])).toEqual(['###  ', '###  ', '##   ']);
  });

  it('is nothing where no sprite is, whatever else is drawn', () => {
    expect(kept(['..--', '.---', '....'])).toEqual(['    ', '    ', '    ']);
  });

  it('is a sprite behind glass while it makes up more than half of the pixel', () => {
    expect([0, 0.3, 0.49, 0.6, 1].map((share) => under(SPRITE_MARK, share))).toEqual([true, true, true, false, false]);
    // The world under any of it is not taken for one.
    expect([0, 0.5, 1].map((share) => under(1, share))).toEqual([false, false, false]);
  });
});
