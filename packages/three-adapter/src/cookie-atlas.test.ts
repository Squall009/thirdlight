/** Where a point light's octahedral cookie holds each direction: the layout a cookie is painted for. */
import { describe, expect, it } from 'vitest';

import { pointCookieUv } from './cookie-atlas';

type V3 = [number, number, number];

/** The direction a place on the picture stands for (what a tool painting one computes). */
function directionAt(u: number, v: number): V3 {
  let x = u * 2 - 1;
  let z = v * 2 - 1;
  const y = Math.abs(x) + Math.abs(z) - 1;
  if (y > 0) [x, z] = [(1 - Math.abs(z)) * (x >= 0 ? 1 : -1), (1 - Math.abs(x)) * (z >= 0 ? 1 : -1)];
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

describe('a point light\'s cookie', () => {
  it('has straight down in its middle, +X right, +Z at the bottom, the horizon on the sides\' middles and straight up in its corners', () => {
    expect(pointCookieUv([0, -1, 0])).toEqual([0.5, 0.5]);
    expect(pointCookieUv([5, 0, 0])).toEqual([1, 0.5]);
    expect(pointCookieUv([0, 0, 2])).toEqual([0.5, 1]);
    expect(pointCookieUv([0, 1, 0])).toEqual([1, 1]);
    const [u, v] = pointCookieUv([0.1, -1, 0.05]);
    expect(u).toBeGreaterThan(0.5);
    expect(v).toBeGreaterThan(0.5);
  });

  it('gives every direction one place, and every place its direction back', () => {
    for (let i = 0; i < 40; i += 1)
      for (let k = 0; k < 40; k += 1) {
        const at: [number, number] = [(i + 0.5) / 40, (k + 0.5) / 40];
        const got = pointCookieUv(directionAt(...at));
        expect(got[0]).toBeCloseTo(at[0], 9);
        expect(got[1]).toBeCloseTo(at[1], 9);
      }
  });
});
