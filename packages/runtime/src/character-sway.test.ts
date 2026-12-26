/**
 * How somebody pushed is drawn: leaning the way they are pushed about their
 * feet, upright again after it, the small further and faster than the tall;
 * turned after what brushes past; facing the way they go; and the same in a
 * parent that is turned.
 */
import { describe, expect, it } from 'vitest';

import { Sway } from './character-sway';
import type { TransformState } from './types-simulation';

const DT = 1 / 60;
const at = (position: number[], rotation: number[] = [0, 0, 0, 1]): TransformState => ({ position, rotation, scale: [1, 1, 1] }) as unknown as TransformState;
const blank = (): TransformState => at([0, 0, 0]);
/** Where a point of the object (its own frame) is drawn. */
function pointOf(t: TransformState, p: readonly [number, number, number]): number[] {
  const [x, y, z, w] = t.rotation as readonly [number, number, number, number];
  const c = [y * p[2] - z * p[1], z * p[0] - x * p[2], x * p[1] - y * p[0]].map((v) => 2 * v) as [number, number, number];
  return [p[0] + w * c[0] + y * c[2] - z * c[1] + t.position[0]!, p[1] + w * c[1] + z * c[0] - x * c[2] + t.position[1]!, p[2] + w * c[2] + x * c[1] - y * c[0] + t.position[2]!];
}
/** The feet and the head of an adult whose origin is in the middle. */
const FEET = [0, -0.9, 0] as const;
const HEAD = [0, 0.9, 0] as const;
const leanOf = (s: Sway): { x: number; z: number } => {
  const h = pointOf(s.draw(blank(), false, FEET, null, blank()), HEAD);
  return { x: (Math.asin(h[0]! / 1.8) * 180) / Math.PI, z: (Math.asin(h[2]! / 1.8) * 180) / Math.PI };
};

describe('Sway', () => {
  it('leans the way it is pushed, holds it while it is pushed, and swings back upright', () => {
    const s = new Sway(1.8, 1);
    expect(s.still).toBe(true);
    const lean: number[] = [];
    for (let i = 0; i < 180; i += 1) {
      s.step(DT, i < 60 ? 1.5 : 0, 0, 0, 0);
      lean.push(leanOf(s).x);
    }
    // At a walking push some ten degrees, at once but not in a jerk.
    expect(lean[59]).toBeGreaterThan(6);
    expect(lean[59]).toBeLessThan(11);
    expect(lean[0]).toBeLessThan(0.5);
    expect(Math.max(...lean.slice(0, 60))).toBeLessThan(14);
    // Released it swings past upright once, a little, and stands.
    expect(Math.min(...lean.slice(60))).toBeLessThan(-0.5);
    expect(Math.min(...lean.slice(60))).toBeGreaterThan(-4);
    expect(lean[179]).toBeCloseTo(0, 1);
    for (let i = 0; i < 240; i += 1) s.step(DT, 0, 0, 0, 0);
    expect(s.still).toBe(true);
  });

  it('never leans further than somebody can, whatever hits them, and not at all when they are told to stay upright', () => {
    const s = new Sway(1.8, 1);
    let most = 0;
    for (let i = 0; i < 120; i += 1) {
      s.step(DT, 0, -40, 0, 0);
      most = Math.min(most, leanOf(s).z);
    }
    expect(most).toBeGreaterThan(-45);
    expect(leanOf(s).z).toBeCloseTo(-32, 0);
    const stiff = new Sway(1.8, 0);
    for (let i = 0; i < 60; i += 1) stiff.step(DT, 5, 5, 5, 0);
    expect(stiff.still).toBe(true);
  });

  it('the small are tipped further by the same push, and are upright again sooner', () => {
    const settled = (height: number): { most: number; steps: number } => {
      const s = new Sway(height, 1);
      let most = 0;
      let steps = 0;
      for (let i = 0; i < 600; i += 1) {
        s.step(DT, i < 40 ? 1 : 0, 0, 0, 0);
        most = Math.max(most, leanOf(s).x);
        if (i >= 40 && !s.still) steps += 1;
      }
      return { most, steps };
    };
    const [child, adult] = [settled(0.9), settled(1.8)];
    expect(child.most).toBeGreaterThan(1.2 * adult.most);
    expect(child.steps).toBeLessThan(adult.steps);
  });

  it('turns about its feet: they stay where they are', () => {
    const s = new Sway(1.8, 1);
    for (let i = 0; i < 20; i += 1) s.step(DT, 2, 1, 1, 0.4);
    // Its origin 0.3 m beside its feet, and turned by itself.
    const t = at([4, 2, -3], [0, Math.sin(0.5), 0, Math.cos(0.5)]);
    const feet = [0.3, -0.9, 0.1] as const;
    pointOf(s.draw(t, false, feet, null, blank()), feet).forEach((x, k) => expect(x).toBeCloseTo(pointOf(t, feet)[k]!, 9));
    // The step before is drawn as it was.
    const before = s.draw(t, true, feet, null, blank());
    s.step(DT, 0, 0, 0, 0);
    const after = s.draw(t, true, feet, null, blank());
    expect(after.rotation).not.toEqual(before.rotation);
  });

  it('what goes past turns it after itself, and it faces the way it is told without swinging past', () => {
    const s = new Sway(1.8, 1);
    const yaw = (): number => {
      const front = pointOf(s.draw(blank(), false, FEET, null, blank()), [0, 0, 1]);
      return (Math.atan2(front[0]!, front[2]!) * 180) / Math.PI;
    };
    for (let i = 0; i < 40; i += 1) s.step(DT, 0, 0, 2, 0);
    expect(yaw()).toBeGreaterThan(8);
    expect(yaw()).toBeLessThan(20);
    s.reset();
    let most = 0;
    for (let i = 0; i < 90; i += 1) {
      s.step(DT, 0, 0, 0, Math.PI / 2);
      most = Math.max(most, yaw());
    }
    expect(yaw()).toBeGreaterThan(89);
    expect(most).toBeLessThan(90.5);
  });

  it('leans the same way in the world when its parent is turned', () => {
    const s = new Sway(1.8, 1);
    for (let i = 0; i < 30; i += 1) s.step(DT, 2, 0, 0, 0);
    // The parent is turned a quarter about +Y: its own +Z is the world's +X.
    const up = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    const own = pointOf(s.draw(blank(), false, FEET, up, blank()), HEAD);
    const world = pointOf(at([0, 0, 0], up), own as [number, number, number]);
    const free = pointOf(s.draw(blank(), false, FEET, null, blank()), HEAD);
    world.forEach((x, k) => expect(x).toBeCloseTo(free[k]!, 9));
    expect(world[0]).toBeGreaterThan(0.1);
  });
});
