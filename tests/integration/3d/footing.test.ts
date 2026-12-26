/**
 * How far a pushed body gets on the real physics world: up to a wall and
 * along it, past a corner, onto a kerb and down a stair, to the edge of what
 * it stands on and no further; an animal with its whole length, and somebody
 * who leans on a wall not into it.
 */
import { describe, expect, it } from 'vitest';

import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import type { PhysicsPort3D, StaticColliderSpec3D } from '@thirdlight/runtime';

import { Footing, type Holds, type Went } from '../../../packages/runtime/src/footing';
import { planShape, type PlanShape } from '../../../packages/runtime/src/plan-shapes';

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const box = (entityId: string, at: [number, number, number], half: [number, number, number], rotation = IDENTITY): StaticColliderSpec3D => ({ entityId, shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, position: { x: at[0], y: at[1], z: at[2] }, rotation });
/** Turned by `degrees` about +Y. */
const about = (degrees: number): typeof IDENTITY => ({ x: 0, y: Math.sin((degrees * Math.PI) / 360), z: 0, w: Math.cos((degrees * Math.PI) / 360) });

/** A floor whose top is y = 0 from x = −10 to 10, and what stands on it. */
async function world(...more: StaticColliderSpec3D[]): Promise<PhysicsPort3D> {
  const made = await createPhysicsPort3D({
    noCharacter: true,
    character: { position: { x: 0, y: 50, z: 0 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics: [box('floor', [0, -2, 0], [10, 2, 10]), ...more],
    solver: { hz: 60, gravityY: -19.62 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.6, autostep: false },
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return made.port;
}

const person = (x: number, z: number, low = 0): PlanShape => ({ ...planShape(), x, z, radius: 0.3, low, high: low + 1.8 });
/** A cow along x. */
const cow = (x: number, z: number): PlanShape => ({ x, z, ax: 1, az: 0, half: 0.8, radius: 0.35, low: 0, high: 1.4 });

/** Pushed by (dx, dz) a step, for some steps: where it is, and how it got there. */
function pushed(port: PhysicsPort3D, s: PlanShape, dx: number, dz: number, steps: number, holds: Holds = 'all'): { x: number; y: number; z: number } {
  const footing = new Footing(() => port);
  const went: Went = { x: 0, y: 0, z: 0 };
  const gap = footing.gapUnder(s);
  for (let i = 0; i < steps; i += 1) {
    footing.go(s, gap, holds, dx, dz, went);
    s.x += went.x;
    s.z += went.z;
    s.low += went.y;
    s.high += went.y;
  }
  return { x: s.x, y: s.low, z: s.z };
}

describe('Footing', () => {
  it('goes freely where nothing is in the way, and keeps its height over the ground', async () => {
    const port = await world();
    const to = pushed(port, person(0, 0, 0.03), 0.05, 0.02, 60);
    expect(to.x).toBeCloseTo(3, 6);
    expect(to.z).toBeCloseTo(1.2, 6);
    expect(to.y).toBeCloseTo(0.03, 5);
    port.dispose();
  });

  it('stops at a wall, goes along one it is pushed against slantwise, and gets out of a corner only backwards', async () => {
    const port = await world(box('wall', [3, 1.5, 0], [0.5, 1.5, 6]), box('side', [0, 1.5, 6.5], [6, 1.5, 0.5]));
    const straight = pushed(port, person(1, 0), 0.05, 0, 60);
    expect(straight.x).toBeGreaterThan(2.5 - 0.31);
    expect(straight.x).toBeLessThan(2.5 - 0.27);
    expect(straight.z).toBeCloseTo(0, 4);
    // At 45 degrees it goes on along the wall at the pace that is left.
    const slant = pushed(port, person(1, 0), 0.05, 0.05, 60);
    expect(slant.x).toBeLessThan(2.5 - 0.27);
    expect(slant.z).toBeCloseTo(3, 1);
    // Into the corner.
    const corner = pushed(port, person(1, 0), 0.05, 0.05, 200);
    expect(corner.x).toBeLessThan(2.5 - 0.27);
    expect(corner.z).toBeLessThan(6 - 0.27);
    expect(corner.z).toBeGreaterThan(6 - 0.32);
    port.dispose();
  });

  it('a wall that stands askew, and one it already leans on', async () => {
    const port = await world(box('askew', [3, 1.5, 0], [0.5, 1.5, 6], about(30)));
    const at = pushed(port, person(1, 0), 0.05, 0, 100);
    // How far its middle is from the wall's near face, whose way out is (-cos 30, sin 30).
    const off = (3 - at.x) * Math.cos(Math.PI / 6) + at.z * Math.sin(Math.PI / 6) - 0.5;
    expect(off).toBeGreaterThan(0.27);
    expect(off).toBeLessThan(0.31);
    // Half of the push is along the wall, less the way to it.
    expect(at.z).toBeGreaterThan(1);
    port.dispose();
    // Its middle 0.1 m from the wall: pushed at it, straight and slantwise, it never comes through.
    const near = await world(box('wall', [3, 1.5, 0], [0.5, 1.5, 6]));
    for (const dz of [0, 0.02, 0.05]) expect(pushed(near, person(2.4, 0), 0.05, dz, 60).x).toBeLessThan(2.45);
    // Away from it, it goes.
    expect(pushed(near, person(2.4, 0), -0.05, 0, 20).x).toBeCloseTo(1.4, 5);
    near.dispose();
  });

  it('steps onto a kerb and down a stair, and is stopped by a table', async () => {
    const port = await world(box('kerb', [4, 0.1, 0], [2, 0.1, 5]), box('table', [-3, 0.75, 0], [1, 0.03, 1]));
    const up = pushed(port, person(1, 0), 0.05, 0, 60);
    expect(up).toMatchObject({ x: expect.closeTo(4, 4), y: expect.closeTo(0.2, 4) });
    const down = pushed(port, person(5, 0, 0.2), 0.05, 0, 40);
    expect(down).toMatchObject({ x: expect.closeTo(7, 4), y: expect.closeTo(0, 4) });
    expect(pushed(port, person(-1, 0), -0.05, 0, 60).x).toBeGreaterThan(-2 + 0.26);
    port.dispose();
  });

  it('goes to an edge and no further; one who may fall goes over it; ground does not matter to one in the air', async () => {
    const port = await world();
    const at = pushed(port, person(9, 0), 0.05, 0, 60);
    expect(at.x).toBeGreaterThan(9.9);
    expect(at.x).toBeLessThan(10.001);
    expect(pushed(port, person(9, 0), 0.05, 0, 60, 'walls').x).toBeCloseTo(12, 4);
    expect(pushed(port, person(9, 0, 3), 0.05, 0, 60)).toMatchObject({ x: expect.closeTo(12, 4), y: 3 });
    port.dispose();
  });

  it('walks up a ramp, and not up a slope too steep to stand on', async () => {
    const tilt = (degrees: number): typeof IDENTITY => ({ x: 0, y: 0, z: Math.sin((degrees * Math.PI) / 360), w: Math.cos((degrees * Math.PI) / 360) });
    // Planes through the origin, rising along x.
    const slope = (degrees: number): StaticColliderSpec3D => {
      const a = (degrees * Math.PI) / 180;
      return box('ramp', [4 * Math.cos(a) + Math.sin(a), 4 * Math.sin(a) - Math.cos(a), 0], [4, 1, 3], tilt(degrees));
    };
    const ramp = await world(slope(25));
    const up = pushed(ramp, person(-0.5, 0), 0.05, 0, 40);
    expect(up.x).toBeCloseTo(1.5, 3);
    expect(up.y).toBeCloseTo(1.5 * Math.tan((25 * Math.PI) / 180), 2);
    ramp.dispose();
    const steep = await world(slope(65));
    expect(pushed(steep, person(-0.5, 0), 0.05, 0, 60).x).toBeLessThan(0.25);
    steep.dispose();
  });

  it('an animal is stopped by a post anywhere along its side', async () => {
    for (const x of [-0.8, -0.4, 0, 0.5, 0.8]) {
      const port = await world({ entityId: 'post', shape: { type: 'cylinder', radius: 0.1, halfHeight: 1 }, position: { x, y: 1, z: 2 }, rotation: IDENTITY });
      expect(pushed(port, cow(0, 0), 0, 0.05, 60).z).toBeLessThan(2 - 0.1 - 0.2);
      port.dispose();
    }
  });

  it('others who are pushed do not hold it, one that is to go through goes through, and without physics nothing holds it', async () => {
    const friend = box('friend', [3, 1, 0], [0.3, 1, 0.3]);
    const port = await world({ ...friend, kinematic: true, yields: true });
    expect(pushed(port, person(1, 0), 0.05, 0, 100).x).toBeCloseTo(6, 4);
    port.dispose();
    const walled = await world(friend);
    expect(pushed(walled, person(1, 0), 0.05, 0, 100).x).toBeLessThan(2.5);
    expect(pushed(walled, person(1, 0), 0.05, 0, 100, 'nothing').x).toBeCloseTo(6, 4);
    walled.dispose();
    const went: Went = { x: 0, y: 0, z: 0 };
    expect(new Footing(() => undefined).go(person(0, 0), null, 'all', 0.4, 0.3, went)).toEqual({ x: 0.4, y: 0, z: 0.3 });
  });
});
