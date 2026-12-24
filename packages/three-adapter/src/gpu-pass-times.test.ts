import { describe, expect, it } from 'vitest';

import { GpuPassTimes } from './gpu-pass-times';

describe('GPU time of passes that time themselves', () => {
  it('adds up what was sent since the last take, and leaves out what is not a time', () => {
    const t = new GpuPassTimes();
    expect(t.take()).toBe(0);
    t.add(2);
    t.add(1.5);
    t.add(0);
    t.add(Number.NaN);
    t.add(-3);
    expect(t.take()).toBeCloseTo(3.5, 9);
    expect(t.take()).toBe(0);
  });
});
