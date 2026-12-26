/** Where somebody stands: from their object's place, turn and size, the way their model faces, and what they ride on. */
import { characterBodyOf } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { PlanStance, type StanceWorld } from './plan-stance';
import type { TransformState } from './types-simulation';

const DT = 1 / 60;
const about = (yaw: number): [number, number, number, number] => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];

/** One cow (its capsule 0.2 m under its object's origin and 0.3 m ahead of it) somewhere, perhaps on something. */
function cow(ride?: TransformState) {
  const curr = new Map<string, TransformState>([['cow', { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }]]);
  if (ride !== undefined) curr.set('ride', ride);
  let step = 0;
  let facing: number | null = null;
  const w: StanceWorld = { dt: DT, step: () => step, curr: () => curr, parentOf: (id) => (id === 'cow' && ride !== undefined ? 'ride' : null), facing: () => facing };
  const s = new PlanStance('cow', characterBodyOf({ capsule: { radius: 0.35, height: 1.4, offset: [0, -0.2, 0.3] }, length: 2.3 }));
  const t = curr.get('cow')!;
  return { s, t, w, look: (put = false) => s.look(w, t, put), next: () => void (step += 1), face: (yaw: number | null) => void (facing = yaw) };
}

describe('PlanStance', () => {
  it('stands on the feet of its object, turned and sized as that is', () => {
    const { s, t, look } = cow();
    Object.assign(t, { position: [5, 2, -3], rotation: about(Math.PI / 2), scale: [2, 2, 2] });
    expect(look()).toBe(true);
    // Ahead (+Z turned a quarter to the left is +X) 0.6 m, and the feet (0.2 + 0.7) × 2 under it.
    expect(s.shape.x).toBeCloseTo(5.6, 9);
    expect(s.shape.z).toBeCloseTo(-3, 9);
    expect(s.shape.low).toBeCloseTo(2 - 1.8, 9);
    expect(s.shape.high).toBeCloseTo(0.2 + 2.8, 9);
    expect([s.shape.ax, s.shape.az].map((x) => Math.round(x * 1e6) / 1e6)).toEqual([1, 0]);
    expect(s.shape.radius).toBeCloseTo(0.7, 9);
    expect(s.shape.half).toBeCloseTo(2.3 - 0.7, 9);
  });

  it('tipped over onto its face or its back it stands the way it did before', () => {
    const { s, t, look } = cow();
    for (const tip of [-1, 1]) {
      for (const yaw of [0, 1, -2.5]) {
        // A quarter over, sideways to where it faces, and then turned about the upright.
        const [h, c] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
        const q = tip * Math.SQRT1_2;
        Object.assign(t, { rotation: [c * q, h * Math.SQRT1_2, -h * q, c * Math.SQRT1_2] });
        look();
        expect(s.shape.ax).toBeCloseTo(Math.sin(yaw), 9);
        expect(s.shape.az).toBeCloseTo(Math.cos(yaw), 9);
      }
    }
  });

  it('looks again only when something changed, or it was put there', () => {
    const { s, t, look, face } = cow();
    look();
    expect(look()).toBe(false);
    expect(look(true)).toBe(true);
    s.shape.x = 9;
    expect(look()).toBe(false);
    (t.position as number[])[1] = 1;
    expect(look()).toBe(true);
    expect(s.shape.x).toBeCloseTo(0, 9);
    // Its model turned by itself: the shape stands that way.
    face(-Math.PI / 2);
    expect(look()).toBe(true);
    expect(s.shape.ax).toBeCloseTo(-1, 9);
  });

  it('is taken along by what it rides on, and by nothing when it was put there', () => {
    const cart: TransformState = { position: [10, 1, 0], rotation: about(Math.PI / 2), scale: [1, 1, 1] };
    const { s, t, look, next } = cow(cart);
    t.position.splice(0, 3, 0, 0, 2);
    look();
    expect(s.ride).toEqual({ x: 0, y: 0, z: 0 });
    // 2 m ahead on a cart that looks along +X, and 0.3 m further ahead its middle.
    expect(s.shape.x).toBeCloseTo(12.3, 9);
    next();
    cart.position[0]! += 0.05;
    cart.position[1]! += 0.01;
    look();
    expect(s.ride.x).toBeCloseTo(0.05 / DT, 6);
    expect(s.ride.y).toBeCloseTo(0.01 / DT, 6);
    expect(s.ride.z).toBeCloseTo(0, 6);
    expect(s.shape.x).toBeCloseTo(12.35, 9);
    // A way ahead on the cart is one along +X in the world, and back.
    const v = [0, 0, 0];
    s.outward(v, 0, 0, 1);
    expect(v[0]).toBeCloseTo(1, 9);
    s.inward(v, v[0]!, v[1]!, v[2]!);
    expect(v[2]).toBeCloseTo(1, 9);
    // Where a player stands who has made none of the way yet, half of it, and all of it again.
    s.rides(0, DT);
    expect(s.shape.x).toBeCloseTo(12.3, 9);
    s.rides(0.5, DT);
    expect(s.shape.x).toBeCloseTo(12.325, 9);
    s.rides(1, DT);
    expect(s.shape.x).toBeCloseTo(12.35, 9);
    // The cart stands: nobody is taken anywhere.
    next();
    look();
    expect(s.ride).toEqual({ x: 0, y: 0, z: 0 });
    // It stands somewhere else when a run starts.
    next();
    cart.position[0] = 0;
    look(true);
    expect(s.ride).toEqual({ x: 0, y: 0, z: 0 });
    expect(s.shape.x).toBeCloseTo(2.3, 9);
  });
});
