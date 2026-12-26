/**
 * Upright bodies seen from above: when two touch and where, for people
 * (circles) and long animals (lines with round ends), and which way somebody
 * goes who is pushed.
 */
import { describe, expect, it } from 'vitest';

import { planContact, planShape, sameHeight, slipOf, touching, type PlanShape } from './plan-shapes';

const at = (x: number, z: number, radius: number, extra: Partial<PlanShape> = {}): PlanShape => ({ ...planShape(), x, z, radius, high: 1.8, ...extra });

describe('touching', () => {
  const c = planContact();

  it('two people touch where their circles do', () => {
    expect(touching(at(0, 0, 0.3), at(0.6, 0, 0.3), c)).toBe(false);
    expect(touching(at(0, 0, 0.3), at(0.5, 0, 0.3), c)).toBe(true);
    expect(c.depth).toBeCloseTo(0.1, 12);
    expect([c.nx, c.nz]).toEqual([1, 0]);
    expect(c.x).toBeCloseTo(0.25, 12);
    expect(touching(at(0, 0, 0.3), at(0.3, -0.4, 0.3), c)).toBe(true);
    expect(c.nx).toBeCloseTo(0.6, 12);
    expect(c.nz).toBeCloseTo(-0.8, 12);
  });

  it('a cow is met at its flank, its nose and its rump, not in the corners of a box round it', () => {
    // 2.3 m long, along X.
    const cow = at(0, 0, 0.35, { half: 0.8, ax: 1, az: 0 });
    expect(touching(at(0.5, 0.6, 0.3), cow, c)).toBe(true);
    expect([c.depth, c.nx, c.nz].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([0.05, 0, -1]);
    expect(touching(at(1.4, 0, 0.3), cow, c)).toBe(true);
    expect([c.depth, c.nx].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([0.05, -1]);
    expect(touching(at(1.3, 0.45, 0.3), cow, c)).toBe(false);
    // The other way round it is the same place, seen from the cow.
    expect(touching(cow, at(0.5, 0.6, 0.3), c)).toBe(true);
    expect(c.nz).toBeCloseTo(1, 12);
    expect(c.z).toBeCloseTo(0.325, 12);
  });

  it('two animals across each other, and two at the very same place, have a way apart', () => {
    const a = at(0, 0, 0.3, { half: 1, ax: 1, az: 0 });
    const b = at(0.2, 0.1, 0.3, { half: 1, ax: 0, az: 1 });
    expect(touching(a, b, c)).toBe(true);
    expect(c.depth).toBeCloseTo(0.6, 12);
    expect(Math.hypot(c.nx, c.nz)).toBeCloseTo(1, 12);
    expect(c.nx).toBeGreaterThan(0);
    expect(touching(at(1, 1, 0.3), at(1, 1, 0.3), c)).toBe(true);
    expect(c.depth).toBeCloseTo(0.6, 12);
    expect(Math.hypot(c.nx, c.nz)).toBeCloseTo(1, 12);
  });

  it('one over the other\'s head does not bump', () => {
    expect(sameHeight(at(0, 0, 0.3), at(0, 0, 0.3, { low: 1.75, high: 3 }))).toBe(false);
    expect(sameHeight(at(0, 0, 0.3), at(0, 0, 0.3, { low: 1.5, high: 3 }))).toBe(true);
    // A dog is bumped by shins.
    expect(sameHeight(at(0, 0, 0.3), at(0, 0, 0.2, { high: 0.6 }))).toBe(true);
  });
});

describe('slipOf', () => {
  const out = { x: 0, z: 0, stretch: 0 };
  const degrees = (x: number, z: number): number => (Math.atan2(x, z) * 180) / Math.PI;

  it('sends somebody off to the side they are on, and just far enough', () => {
    // The other comes along +Z; the pushed one is 10 degrees to its left (+X).
    const n = [Math.sin(Math.PI / 18), Math.cos(Math.PI / 18)] as const;
    slipOf(n[0], n[1], 0, 3, out);
    expect(degrees(out.x, out.z)).toBeCloseTo(40, 9);
    expect((out.x * n[0] + out.z * n[1]) * out.stretch).toBeCloseTo(1, 12);
    slipOf(-n[0], n[1], 0, 3, out);
    expect(degrees(out.x, out.z)).toBeCloseTo(-40, 9);
    // Hit from the side it goes straight away from the other.
    slipOf(1, 0, 0, 3, out);
    expect([out.x, out.z, out.stretch]).toEqual([1, 0, 1]);
  });

  it('sends one hit dead centre to the left of the one who comes, whichever way that is', () => {
    slipOf(0, 1, 0, 1, out);
    expect(degrees(out.x, out.z)).toBeCloseTo(40, 9);
    slipOf(0, -1, 0, -1, out);
    expect(out.x).toBeLessThan(0);
    // Two who walk into each other both go left, and pass.
    const a = { ...slipOf(1, 0, 1, 0, { x: 0, z: 0, stretch: 0 }) };
    const b = { ...slipOf(-1, 0, -1, 0, { x: 0, z: 0, stretch: 0 }) };
    expect(a.z).toBeCloseTo(-b.z, 12);
    expect(a.z).not.toBeCloseTo(0, 3);
  });

  it('pushes straight away when neither moves', () => {
    slipOf(0.6, 0.8, 0, 0, out);
    expect([out.x, out.z, out.stretch]).toEqual([0.6, 0.8, 1]);
  });
});
