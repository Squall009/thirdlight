/**
 * What the GPU makes of a picture that is seen in part (`seen-part.ts`): its exposure is metered over that part alone,
 * and a place that nobody saw a frame ago starts over in the temporal upscale. Worked out as the GPU does
 * (`support/tsl-cpu.ts`).
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { betweenCorners } from '../packages/three-adapter/src/exposure-meter';
import { currentShare, NOT_DRAWN, wasDrawn } from '../packages/three-adapter/src/post-taau';
import { SeenPart } from '../packages/three-adapter/src/seen-part';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;

describe('the exposure of a picture that is seen in part', () => {
  const placeOf = (seen: SeenPart, x: number, y: number): number[] => {
    const at = seen.corners;
    const [upper, lower] = [TSL.vec4(at[0], at[1], at[2], at[3]), TSL.vec4(at[6], at[7], at[4], at[5])];
    return (evaluate(betweenCorners(upper, lower, TSL.vec2(x, y)), (v) => v) as number[]).map((v) => Math.round(v * 1e6) / 1e6);
  };

  it('is metered over that part, with its middle in the middle of it', () => {
    const seen = new SeenPart();
    expect([placeOf(seen, 0.25, 0.75), placeOf(seen, 0.5, 0.5)]).toEqual([[0.25, 0.75], [0.5, 0.5]]);
    // The right of a slanted line.
    seen.set([[0.4, 0], [1, 0], [1, 1], [0.6, 1]], 16 / 9);
    expect(placeOf(seen, 0.5, 0.5)).toEqual([0.75, 0.5]);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.03, 0.4], [0.9, 0.2]] as const) {
      const [px, py] = placeOf(seen, x, y) as [number, number];
      expect(px).toBeGreaterThanOrEqual(0.4 + 0.2 * py - 1e-6);
      expect([px <= 1, py >= 0, py <= 1]).toEqual([true, true, true]);
    }
  });

  it('lies within a part of three corners too', () => {
    const seen = new SeenPart();
    seen.set([[0, 0], [1, 0], [0, 1]], 16 / 9);
    for (let i = 0; i < 25; i += 1) {
      const [x, y] = placeOf(seen, (i % 5) / 4, Math.floor(i / 5) / 4) as [number, number];
      expect(x + y).toBeLessThanOrEqual(1 + 1e-6);
    }
  });
});

describe('a place of the picture that comes to be seen', () => {
  const share = (was: readonly [number, number], alpha: number): number =>
    evaluate(currentShare(wasDrawn(TSL.vec2(...was), TSL.float(alpha)), TSL.float(0), TSL.float(0)), (v) => v) as number;

  it('starts over where the last frame did not draw it, whatever its history was cleared with', () => {
    const goesOn = share([0.5, 0.5], 0);
    expect(goesOn).toBeLessThan(0.5);
    // (−1 to 1: what the histories of drawn places carry.)
    expect([share([0.5, 0.5], -1), share([0.5, 0.5], 1)]).toEqual([goesOn, goesOn]);
    expect(share([0.5, 0.5], NOT_DRAWN)).toBe(1);
    expect([share([1.01, 0.5], 0), share([0.5, -0.01], 0)]).toEqual([1, 1]);
  });
});
