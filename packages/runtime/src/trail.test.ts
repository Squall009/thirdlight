/** Finding back: straight home from nearby, the way one came round a corner, never a circle twice, and to a place that has moved on meanwhile. */
import { describe, expect, it } from 'vitest';

import { Trail } from './trail';

/** Pushed along these points (5 cm a step) from the origin, then walked back 3 cm a step: the way back. */
function there(to: readonly (readonly [number, number])[]): { back: [number, number][]; length: number } {
  const t = new Trail();
  let [x, z] = [0, 0];
  for (const [tx, tz] of to) {
    for (let far = Math.hypot(tx - x, tz - z); far > 1e-9; far = Math.hypot(tx - x, tz - z)) {
      const s = Math.min(1, 0.05 / far);
      x += (tx - x) * s;
      z += (tz - z) * s;
      t.note(x, z, 0, 0);
    }
  }
  const length = t.length(x, z, 0, 0);
  const back: [number, number][] = [];
  const next = { x: 0, z: 0 };
  for (let i = 0; i < 2000 && Math.hypot(x, z) > 1e-9; i += 1) {
    t.next(x, z, 0, 0, next);
    const far = Math.hypot(next.x - x, next.z - z);
    const s = Math.min(1, 0.03 / far);
    x += (next.x - x) * s;
    z += (next.z - z) * s;
    back.push([x, z]);
  }
  return { back, length };
}

describe('Trail', () => {
  it('goes straight home from nearby', () => {
    const { back, length } = there([[0.5, 0.1]]);
    expect(back.length).toBe(Math.ceil(Math.hypot(0.5, 0.1) / 0.03));
    expect(length).toBeCloseTo(Math.hypot(0.5, 0.1), 9);
    expect(back[back.length - 1]).toEqual([0, 0]);
  });

  it('goes back round the corner it was pushed round', () => {
    // The corner of a wall is at (3, 0): the way led past it on the outside.
    const { back, length } = there([[3, 0], [3, 3]]);
    expect(back[back.length - 1]).toEqual([0, 0]);
    expect(length).toBeGreaterThan(5);
    expect(length).toBeLessThan(6.1);
    for (const [x, z] of back) expect(Math.min(Math.abs(z), Math.abs(x - 3))).toBeLessThan(0.45);
  });

  it('leaves out the circles', () => {
    const round = there([[3, 0], [3, 3], [0, 3], [0, 0.3]]);
    expect(round.length).toBeCloseTo(0.3, 6);
    expect(round.back.length).toBeLessThan(12);
    // A circle on the way out, and further on from where it closed.
    const loop = there([[2, 0], [2, 2], [4, 2], [4, 0], [2, 0], [2, -3]]);
    expect(loop.length).toBeLessThan(5.7);
  });

  it('follows where they belong round its own corners, and leaves out where that came back', () => {
    // Pushed off to (0, 2) while a patrol walks along x, then along z.
    const t = new Trail();
    for (let z = 0; z <= 2 + 1e-9; z += 0.05) t.note(0, z, 0, 0);
    for (let x = 0; x <= 3 + 1e-9; x += 0.05) t.note(0, 2, x, 0);
    for (let z = 0; z >= -3 - 1e-9; z -= 0.05) t.note(0, 2, 3, z);
    // Down to where they were pushed off, along x, and down z.
    expect(t.length(0, 2, 3, -3)).toBeGreaterThan(7);
    expect(t.length(0, 2, 3, -3)).toBeLessThan(8.01);
    // The patrol comes back the same way: what it walked twice is no part of it any more (to a point's distance).
    for (let z = -3; z <= 1e-9; z += 0.05) t.note(0, 2, 3, z);
    for (let x = 3; x >= -1e-9; x -= 0.05) t.note(0, 2, x, 0);
    expect(t.length(0, 2, 0, 0)).toBeLessThan(2 + 2 * 0.61);
    // It walks right up to them: there is nothing left to go.
    for (let z = 0; z <= 1.6; z += 0.05) t.note(0, 2, 0, z);
    expect(t.known).toBe(false);
  });

  it('knows when it is no other way than the straight one', () => {
    const walked = (from: readonly [number, number], to: number, t: Trail): [number, number] => {
      for (let s = 0; s <= to; s += 0.02) t.note(from[0] * (1 - s), from[1] * (1 - s), 0, 0);
      return [from[0] * (1 - to), from[1] * (1 - to)];
    };
    // Thrown there in one go, they walk straight home and are stopped on the way: the trail leads back to where they set out, and past here again.
    const straight = new Trail();
    const [x, z] = walked([3, 1], 0.7, straight);
    expect(straight.leadsBack(x, z, 0, 0)).toBe(true);
    // Pushed round a corner, they tried to go straight: the way they came is another one.
    const corner = new Trail();
    for (let s = 0; s <= 3; s += 0.05) corner.note(s, 0, 0, 0);
    for (let s = 0; s <= 3; s += 0.05) corner.note(3, s, 0, 0);
    const [cx, cz] = walked([3, 3], 0.4, corner);
    expect(corner.leadsBack(cx, cz, 0, 0)).toBe(false);
  });

  it('forgets a way too long to remember', () => {
    const t = new Trail();
    let most = 0;
    for (let x = 0; x < 200; x += 0.3) {
      t.note(x, 0, 0, 0);
      most = Math.max(most, t.length(x, 0, 0, 0));
    }
    expect(most).toBeLessThan(200);
    expect(most).toBeGreaterThan(50);
  });
});
