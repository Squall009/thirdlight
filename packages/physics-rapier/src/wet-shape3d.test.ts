/**
 * How much of a body is under a surface: against known formulas where a shape
 * has one, and against counting points inside the true shape where it has not.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import * as RAPIER from '@dimforge/rapier3d-compat';

import type { PhysicsVec3 } from '@thirdlight/runtime';

import { nothingUnder, underOf, wetShapeOf, type WetShape } from './wet-shape3d';

beforeAll(() => RAPIER.init());

/** A body in a world of its own, where nothing moves it. */
const shapeOf = (...descs: RAPIER.ColliderDesc[]): { shape: WetShape; colliders: RAPIER.Collider[]; com: PhysicsVec3 } => {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic());
  const colliders = descs.map((d) => world.createCollider(d.setDensity(100), body));
  body.recomputeMassPropertiesFromColliders();
  world.step();
  const com = body.localCom();
  return { shape: wetShapeOf(body, colliders), colliders, com: { x: com.x, y: com.y, z: com.z } };
};
const unit = (x: number, y: number, z: number): PhysicsVec3 => {
  const r = Math.hypot(x, y, z);
  return { x: x / r, y: y / r, z: z / r };
};
const UP = { x: 0, y: 1, z: 0 };

/** The volume and the middle under the surface, by counting points strewn evenly over the shape (in no rows: one along a face would count it a row too thick). */
function counted(colliders: readonly RAPIER.Collider[], com: PhysicsVec3, shape: WetShape, n: PhysicsVec3, depth: number): { volume: number; at: PhysicsVec3 } {
  const POINTS = 120_000;
  // Each axis goes on by a power of one over this number: no two points come close.
  const STRIDE = 1.2207440846057596;
  const lowest = (k: number): number => Math.min(...shape.skins.map((s) => Math.min(...s.corners.filter((_, i) => i % 3 === k))), ...shape.balls.map((b) => [b.at.x, b.at.y, b.at.z][k]! - b.radius));
  const from = [0, 1, 2].map(lowest) as [number, number, number];
  const size = [shape.size.x, shape.size.y, shape.size.z] as const;
  const along = (i: number, k: 0 | 1 | 2): number => from[k] + ((0.5 + i / STRIDE ** (k + 1)) % 1) * size[k];
  let count = 0;
  const at = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < POINTS; i += 1) {
    const p = { x: along(i, 0), y: along(i, 1), z: along(i, 2) };
    if (p.x * n.x + p.y * n.y + p.z * n.z - depth >= 0) continue;
    const inside = colliders.filter((c) => c.containsPoint({ x: p.x + com.x, y: p.y + com.y, z: p.z + com.z })).length;
    count += inside;
    at.x += p.x * inside;
    at.y += p.y * inside;
    at.z += p.z * inside;
  }
  return { volume: (count / POINTS) * size[0] * size[1] * size[2], at: { x: at.x / count, y: at.y / count, z: at.z / count } };
}

describe('what of a body is under a surface', () => {
  it('is a slab of a box that lies level, and its cut the box seen from above', () => {
    const { shape } = shapeOf(RAPIER.ColliderDesc.cuboid(0.5, 0.3, 1));
    const u = underOf(shape, UP, -0.1, nothingUnder());
    expect(u.volume).toBeCloseTo(1 * 0.2 * 2, 6);
    expect(u.at.y).toBeCloseTo(-0.2, 6);
    expect(u.cut).toBeCloseTo(2, 6);
    expect(u.deepest).toBeCloseTo(0.2, 6);
    expect(shape.size.x).toBeCloseTo(1, 6);
    expect(shape.reach).toBeCloseTo(Math.hypot(0.5, 0.3, 1), 6);
  });

  it('is nothing over the surface and all of it well under', () => {
    for (const desc of [RAPIER.ColliderDesc.cuboid(0.3, 0.3, 0.3), RAPIER.ColliderDesc.ball(0.4), RAPIER.ColliderDesc.cylinder(0.5, 0.3), RAPIER.ColliderDesc.capsule(0.4, 0.2)]) {
      const { shape } = shapeOf(desc);
      const over = underOf(shape, UP, -2, nothingUnder());
      expect(over).toMatchObject({ volume: 0, cut: 0 });
      expect(over.deepest).toBeLessThan(-1);
      const under = underOf(shape, UP, 2, nothingUnder());
      expect(under.volume).toBeCloseTo(shape.volume, 9);
      expect(under.cut).toBe(0);
      expect(Math.hypot(under.at.x, under.at.y, under.at.z)).toBeLessThan(1e-6);
    }
  });

  it('is what a plane cuts off a ball', () => {
    const { shape } = shapeOf(RAPIER.ColliderDesc.ball(1));
    const half = underOf(shape, unit(1, 2, 3), 0, nothingUnder());
    expect(half.volume).toBeCloseTo((2 / 3) * Math.PI, 5);
    expect(half.cut).toBeCloseTo(Math.PI, 5);
    expect(Math.hypot(half.at.x, half.at.y, half.at.z)).toBeCloseTo(3 / 8, 6);
    expect(shape.round).toEqual({ x: true, y: true, z: true });
  });

  it('is right for leaning boxes, barrels, capsules, hulls and bodies of several shapes', () => {
    const wedge = new Float32Array([-0.5, -0.4, -0.6, 0.5, -0.4, -0.6, -0.5, -0.4, 0.6, 0.5, -0.4, 0.6, -0.5, 0.4, -0.5, 0.5, 0.4, -0.3]);
    const made: readonly (readonly [string, RAPIER.ColliderDesc[]])[] = [
      ['box', [RAPIER.ColliderDesc.cuboid(0.5, 0.25, 0.7)]],
      ['barrel', [RAPIER.ColliderDesc.cylinder(0.5, 0.36)]],
      ['capsule', [RAPIER.ColliderDesc.capsule(0.4, 0.3)]],
      ['hull', [RAPIER.ColliderDesc.convexHull(wedge)!]],
      // A dumb-bell that hangs over to one side, a part of it turned.
      ['several', [RAPIER.ColliderDesc.ball(0.3).setTranslation(-0.7, 0.1, 0), RAPIER.ColliderDesc.cuboid(0.35, 0.1, 0.1).setTranslation(0, 0, 0), RAPIER.ColliderDesc.cylinder(0.2, 0.3).setTranslation(0.75, 0, 0.1).setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 })]],
    ];
    for (const [name, descs] of made) {
      const { shape, colliders, com } = shapeOf(...descs);
      for (const [n, share] of [[unit(0.3, 1, 0.2), 0.2], [unit(-1, 1, 0.5), -0.1], [unit(1, 0.1, 0), 0.05]] as const) {
        const u = underOf(shape, n, share, nothingUnder());
        const c = counted(colliders, com, shape, n, share);
        expect(Math.abs(u.volume - c.volume) / shape.volume, `${name}: volume`).toBeLessThan(0.006);
        expect(Math.hypot(u.at.x - c.at.x, u.at.y - c.at.y, u.at.z - c.at.z) / shape.reach, `${name}: middle`).toBeLessThan(0.01);
      }
    }
  });

  it('cuts a barrel the same however it is rolled', () => {
    const { shape } = shapeOf(RAPIER.ColliderDesc.cylinder(0.5, 0.36));
    const found = Array.from({ length: 13 }, (_, i) => {
      const a = (i * Math.PI) / 24;
      const u = underOf(shape, { x: Math.sin(a), y: 0, z: Math.cos(a) }, 0.1, nothingUnder());
      return { volume: u.volume, down: -(u.at.x * Math.sin(a) + u.at.z * Math.cos(a)), side: u.at.x * Math.cos(a) - u.at.z * Math.sin(a) };
    });
    const whole = shape.volume;
    for (const f of found) {
      expect(Math.abs(f.volume - found[0]!.volume) / whole).toBeLessThan(2e-3);
      expect(Math.abs(f.down - found[0]!.down)).toBeLessThan(1e-3);
      expect(Math.abs(f.side)).toBeLessThan(1e-3);
    }
    expect(shape.round).toEqual({ x: false, y: true, z: false });
  });
});
