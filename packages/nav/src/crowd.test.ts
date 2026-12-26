import { describe, expect, it } from 'vitest';

import { AHEAD, among, touches, type Other } from './crowd';

const nobody = { x: 0, z: 0, vx: 0, vz: 0, radius: 0.3, minds: false };
const somebody = (more: Partial<Other>): Other => ({ ...nobody, ...more });
const free = (): boolean => true;

/** What somebody at the origin does who wants to go along +Z at 1.4 m/s and does so already. */
function goes(others: readonly Other[], open: (dx: number, dz: number) => boolean = free, care = 1): { x: number; z: number } {
  const out = { x: 0, z: 0 };
  among({ x: 0, z: 0, vx: 0, vz: 1.4, radius: 0.3 }, others, 0, 1, 1.4, care, open, out);
  return out;
}

describe('when two touch', () => {
  it('is when the discs meet, never when they pass or part, and now when they overlap and close in', () => {
    // 10 m apart, 0.6 m between the middles when they touch, closing at 2 m/s.
    expect(touches(0, 10, 0, 2, 0.6)).toBeCloseTo(4.7);
    expect(touches(0.7, 10, 0, 2, 0.6)).toBe(Infinity);
    expect(touches(0, 10, 0, -2, 0.6)).toBe(Infinity);
    expect(touches(0, 0.5, 0, 1, 0.6)).toBe(0);
    expect(touches(0, 0.5, 0, -1, 0.6)).toBe(Infinity);
  });
});

describe('somebody among others', () => {
  it('goes straight on when nobody comes near', () => {
    expect(goes([])).toEqual({ x: 0, z: 1.4 });
    // Beside them, behind them, crossing far ahead, and further off than they look.
    expect(goes([somebody({ x: 1 }), somebody({ z: -1 }), somebody({ x: 6, z: 3, vx: -0.5 }), somebody({ z: 1.4 * AHEAD + 1 })])).toEqual({ x: 0, z: 1.4 });
  });

  it('goes round who stands there, on the side with more room', () => {
    const right = goes([somebody({ x: 0.2, z: 2 })]);
    expect(right.x).toBeLessThan(-0.2);
    expect(right.z).toBeGreaterThan(1);
    expect(goes([somebody({ x: -0.2, z: 2 })]).x).toBeGreaterThan(0.2);
  });

  it('turns to the right hand when somebody comes straight at them, and less when they give way too', () => {
    const come = { z: 3, vz: -1.4 };
    const alone = goes([somebody(come)]);
    const both = goes([somebody({ ...come, minds: true })]);
    // Facing +Z, −X is to the right.
    expect(alone.x).toBeLessThan(0);
    expect(both.x).toBeLessThan(0);
    expect(both.x).toBeGreaterThanOrEqual(alone.x);
  });

  it('turns no way that a wall is on, and stands still where there is none', () => {
    const wall = somebody({ x: 0, z: 1 });
    // Room on their left only.
    expect(goes([wall], (dx) => dx >= 0).x).toBeGreaterThan(0.2);
    expect(goes([wall], () => false)).toEqual({ x: 0, z: 0 });
  });

  it('brushes past when they no longer care', () => {
    expect(goes([somebody({ z: 0.9 })], free, 0)).toEqual({ x: 0, z: 1.4 });
  });
});
