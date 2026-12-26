import { describe, expect, it } from 'vitest';

import { smoothSamples } from './smooth-samples';

describe('smoothing a row of samples', () => {
  it('leaves a line, a curve and a stop that a cubic can draw as they are, to the row\'s ends', () => {
    const cubic = Array.from({ length: 40 }, (_, i) => 2 + 0.5 * i - 0.03 * i * i + 0.0004 * i * i * i);
    smoothSamples(cubic, 8).forEach((v, i) => expect(v).toBeCloseTo(cubic[i]!, 9));
  });

  it('takes out a shake shorter than its reach', () => {
    const shaking = Array.from({ length: 120 }, (_, i) => 0.05 * i + 0.03 * Math.sin((2 * Math.PI * i) / 6));
    smoothSamples(shaking, 12).forEach((v, i) => {
      if (i > 12 && i < 107) expect(Math.abs(v - 0.05 * i)).toBeLessThan(0.006);
    });
  });

  it('reads rows shorter than its reach', () => {
    expect(smoothSamples([], 5)).toEqual([]);
    expect(smoothSamples([3], 5)).toEqual([3]);
    smoothSamples([1, 2, 4], 5).forEach((v, i) => expect(v).toBeCloseTo([1, 2, 4][i]!, 9));
  });
});
