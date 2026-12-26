import { describe, expect, it } from 'vitest';

import { Feet } from './feet';
import { at, body, box, ground, Level, turned } from './test-helpers';
import type { Solid } from './solids';

/** Somebody 0.6 m wide in a level that has been read. */
function standing(solids: readonly Solid[], x: number, z: number, y = 0): Feet {
  const level = new Level(solids);
  const floors = level.map.floors(level.gait);
  level.map.ask(floors, { from: at(x, z, y), to: at(x + 0.1, z, y), radius: 0.3 });
  level.settle();
  const feet = new Feet(floors, 0.3);
  expect(feet.put(x, y, z)).toBe(true);
  return feet;
}

describe('somebody on the floors', () => {
  it('goes where a step takes them, and along a wall that is in the way', () => {
    const feet = standing([ground(), box('wall', [2, 0, -10], [2.2, 3, 10])], 0, 0);
    feet.go(1, 0.5);
    expect([feet.x, feet.y, feet.z]).toEqual([expect.closeTo(1), 0, expect.closeTo(0.5)]);
    // A long step into the wall: up to it, and on along it.
    for (let i = 0; i < 10; i += 1) feet.go(0.2, 0.1);
    expect(feet.x).toBeCloseTo(1.7, 1);
    expect(feet.z).toBeGreaterThan(1.2);
    expect(feet.stands).toBe(true);
  });

  it('stays in a corner, and at the edge of the ground', () => {
    const feet = standing([ground(), box('a', [2, 0, -10], [2.2, 3, 10]), box('b', [-10, 0, 2], [10, 3, 2.2])], 0, 0);
    for (let i = 0; i < 30; i += 1) feet.go(0.2, 0.15);
    expect([feet.x, feet.z]).toEqual([expect.closeTo(1.7, 1), expect.closeTo(1.7, 1)]);
    const edge = standing([ground(5)], 4, 0);
    for (let i = 0; i < 20; i += 1) edge.go(0.2, 0);
    expect(edge.x).toBeGreaterThan(4.4);
    expect(edge.x).toBeLessThan(5);
  });

  it('is as high as the floor: up a ramp and up steps, and never up a wall', () => {
    const ramp = standing([ground(), body('ramp', { type: 'box', hx: 4, hy: 0.1, hz: 2 }, at(4, 0, 0.9), turned('z', 15))], -1, 0);
    let highest = 0;
    for (let i = 0; i < 40; i += 1) {
      ramp.go(0.15, 0);
      expect(ramp.y - highest).toBeLessThan(0.1);
      highest = Math.max(highest, ramp.y);
    }
    expect(ramp.x).toBeCloseTo(5, 1);
    expect(ramp.y).toBeCloseTo(0.9 + 0.1 / Math.cos(Math.PI / 12) + Math.tan(Math.PI / 12) * (ramp.x - 4), 1);
    const steps = standing([ground(), ...Array.from({ length: 6 }, (_, i) => box(`step ${i}`, [1 + 0.4 * i, 0, -2], [6, 0.2 * (i + 1), 2]))], 0, 0);
    for (let i = 0; i < 30; i += 1) steps.go(0.15, 0);
    expect(steps.y).toBeCloseTo(1.2, 2);
  });

  it('says whether the way is clear, and whether a point is reached on the same floor', () => {
    const feet = standing([ground(), box('table', [2, 0, -1], [3, 0.8, 1]), box('bridge', [-6, 2.5, -1], [-3, 2.7, 1])], 0, 0);
    expect(feet.clear(1.5, 0)).toBe(true);
    expect(feet.clear(4, 0)).toBe(false);
    expect(feet.clear(4, 3)).toBe(true);
    expect(feet.sees(at(-4, 0))).toBe(true);
    // On the bridge, over the same spot: not from down here.
    expect(feet.sees(at(-4, 0, 2.7))).toBe(false);
  });

  it('who stands too near to something may go along it and away, not nearer', () => {
    const feet = standing([ground(), box('wall', [2, 0, -10], [2.2, 3, 10])], 1.85, 0.125);
    expect(feet.room).toBeCloseTo(0.15, 2);
    feet.go(0.1, 0);
    expect(feet.x).toBeCloseTo(1.85, 2);
    feet.go(0, 1);
    expect(feet.z).toBeCloseTo(1.125, 2);
    feet.go(-0.5, 0);
    expect(feet.room).toBeCloseTo(0.3, 2);
    // Once there is room it is kept.
    feet.go(0.5, 0);
    expect(feet.x).toBeCloseTo(1.7, 2);
  });

  it('does not stand where no floor is, or one much higher or lower', () => {
    const feet = standing([ground(), box('high', [5, 0, 5], [9, 2, 9])], 0, 0);
    expect(feet.put(7, 0, 7)).toBe(false);
    expect(feet.stands).toBe(false);
    expect(feet.put(7, 2, 7)).toBe(true);
    expect(feet.put(0, 1, 0)).toBe(false);
    expect(feet.put(0, 0.2, 0)).toBe(true);
    expect(feet.y).toBe(0);
  });
});
