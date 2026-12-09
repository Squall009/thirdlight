import { describe, expect, it } from 'vitest';
import { distanceAttenuation, smoothstep, smoothstepSteps } from './falloff';
import { CPU_SCALAR_OPS } from './scalar-ops';

describe('the shared CPU ramps', () => {
  it('smoothstep is WGSL\'s: clamped Hermite between the edges in that order; equal edges step at them', () => {
    expect([smoothstep(2, 4, 1), smoothstep(2, 4, 3), smoothstep(2, 4, 5)]).toEqual([0, 0.5, 1]);
    expect(smoothstep(0, 1, 0.25)).toBeCloseTo(0.15625, 12);
    // Falling edges (a spot's cone read the other way) ease the same way down.
    expect(smoothstep(1, 0, 0.25)).toBeCloseTo(1 - 0.15625, 12);
    expect([smoothstep(1, 1, 0.5), smoothstep(1, 1, 1)]).toEqual([0, 1]);
  });

  it('its steps over ScalarOps (what a shader runs) are the same numbers between differing edges', () => {
    for (const [e0, e1] of [[2, 4], [0, 1], [1, 0], [0.05, 0.35]] as const) {
      for (let x = -1; x <= 5; x += 0.125) expect(smoothstepSteps(CPU_SCALAR_OPS, e0, e1, x)).toBe(smoothstep(e0, e1, x));
    }
  });

  it('distance attenuation is three\'s: inverse power by decay, windowed to none at the cutoff, unbounded at cutoff 0', () => {
    expect(distanceAttenuation(2, 0, 2)).toBeCloseTo(0.25, 12);
    expect(distanceAttenuation(0.01, 0, 2)).toBe(100);
    expect(distanceAttenuation(2, 4, 2)).toBeCloseTo(0.25 * (1 - 1 / 16) ** 2, 12);
    expect(distanceAttenuation(4, 4, 2)).toBe(0);
    expect(distanceAttenuation(5, 4, 2)).toBe(0);
    expect(distanceAttenuation(2, 8, 1)).toBeCloseTo(0.5 * (1 - 1 / 256) ** 2, 12);
  });
});
