/**
 * Colliders that yield (people and animals a character pushes aside) on the
 * Rapier 3D port, real WASM: a character walks through one, is not lifted
 * onto it, stands up under it and may be placed inside it; rays, sweeps and
 * overlaps find it and a loose body comes to rest on it. And the ball sweep's
 * answer: the way out of the surface it met.
 */
import { describe, expect, it } from 'vitest';

import type { PhysicsInitConfig3D, PhysicsPort3D, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const HZ = 60;
const G = -19.62;
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
/** A capsule origin's height standing on the floor (half of 1.8 m plus the skin). */
const STANDING = 0.91;
const box = (entityId: string, at: [number, number, number], half: [number, number, number], extra: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId,
  shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] },
  position: { x: at[0], y: at[1], z: at[2] },
  rotation: IDENTITY,
  ...extra,
});
const FLOOR = box('floor', [0, -0.5, 0], [20, 0.5, 20]);
/** Somebody who stands at x = 3 and gives way: 1.8 m tall, moved by the game. */
const PERSON: StaticColliderSpec3D = { entityId: 'person', shape: { type: 'capsule', radius: 0.3, halfHeight: 0.6 }, position: { x: 3, y: 0.9, z: 0 }, rotation: IDENTITY, kinematic: true, yields: true };

async function portOf(statics: StaticColliderSpec3D[], x = 0): Promise<PhysicsPort3D> {
  const cfg: PhysicsInitConfig3D = {
    character: { position: { x, y: STANDING, z: 0 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics,
    solver: { hz: HZ, gravityY: G },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.35 },
  };
  const made = await createPhysicsPort3D(cfg);
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return made.port;
}

/** Walk along +x at `speed` for `steps` steps: the highest the character got, whether a side ever stopped it, and where it ended. */
function walk(port: PhysicsPort3D, speed: number, steps: number): { x: number; top: number; wall: boolean } {
  let vy = 0;
  let top = 0;
  let wall = false;
  let x = 0;
  for (let i = 0; i < steps; i++) {
    vy = Math.max(-30, vy + G / HZ);
    port.stageCharacterMove({ x: speed / HZ, y: vy / HZ, z: 0 });
    const r = port.step();
    if (r.grounded) vy = 0;
    top = Math.max(top, r.position.y);
    wall ||= r.contacts.wall;
    x = r.position.x;
  }
  return { x, top, wall };
}

describe('colliders that yield on the 3D port', () => {
  it('a character walks through somebody who yields, without a stop or a step up; the same capsule holds it when it does not', async () => {
    const port = await portOf([FLOOR, PERSON]);
    const through = walk(port, 3, 2 * HZ);
    expect(through.x).toBeCloseTo(6, 1);
    expect(through.wall).toBe(false);
    expect(through.top).toBeCloseTo(STANDING, 2);
    port.dispose();
    const firm = await portOf([FLOOR, { ...PERSON, yields: false }]);
    const held = walk(firm, 3, 2 * HZ);
    expect(held.x).toBeLessThan(2.5);
    expect(held.wall).toBe(true);
    firm.dispose();
  });

  it('one that yields neither keeps a crouched character down nor blocks or supports a place', async () => {
    const above = { ...PERSON, position: { x: 0, y: 2.2, z: 0 } };
    const port = await portOf([FLOOR, above]);
    expect(port.resizeCharacter!(0.2)).toBe(true);
    expect(port.resizeCharacter!(0.6)).toBe(true);
    expect(port.characterClearance!({ x: 0, y: 1.5, z: 0 })).toMatchObject({ ok: true });
    // High above the floor, on nothing but its head: no place to stand.
    port.removeStaticColliders!(['floor']);
    expect(port.characterClearance!({ x: 0, y: 4.01, z: 0 })).toMatchObject({ ok: false, reason: 'no_support' });
    port.dispose();
    const firm = await portOf([FLOOR, { ...above, yields: false }]);
    expect(firm.resizeCharacter!(0.2)).toBe(true);
    expect(firm.resizeCharacter!(0.6)).toBe(false);
    expect(firm.characterClearance!({ x: 0, y: 1.5, z: 0 })).toMatchObject({ ok: false, reason: 'blocked' });
    firm.removeStaticColliders!(['floor']);
    expect(firm.characterClearance!({ x: 0, y: 4.01, z: 0 })).toMatchObject({ ok: true });
    firm.dispose();
  });

  it('rays, sweeps and overlaps find it, and a loose crate comes to rest on it', async () => {
    const crate = box('crate', [3, 2.6, 0], [0.4, 0.2, 0.4], { dynamic: { mass: 5, density: 600, friction: 0.8, bounce: 0, drag: 0, spinDrag: 0.5, gravityScale: 1, turn: 'free', asleep: false, impactSpeed: 1, buoyancy: 1, fluidDrag: 1 } });
    const flat = box('person', [3, 0.9, 0], [0.3, 0.9, 0.3], { kinematic: true, yields: true });
    const port = await portOf([FLOOR, flat, crate], -5);
    expect(port.raycast!({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 10)?.entityId).toBe('person');
    expect(port.castSphere!({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 0.2, 10)?.entityId).toBe('person');
    expect(port.overlap!({ type: 'sphere', radius: 0.5 }, { x: 3, y: 1, z: 0 })).toEqual(['person']);
    for (let i = 0; i < 2 * HZ; i++) port.step();
    expect(port.raycast!({ x: 3, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }, 10)?.point!.y).toBeCloseTo(2.2, 1);
    port.dispose();
  });

  it('a wrong value is refused', async () => {
    const made = await portOf([FLOOR]);
    expect(() => made.addStaticColliders!([{ ...PERSON, yields: 1 as never }])).toThrow(/yields/);
    made.dispose();
  });

  it('comes and goes with its scene, beside one-way colliders', async () => {
    const port = await portOf([FLOOR]);
    port.addStaticColliders!([{ ...PERSON, yields: false }]);
    expect(walk(port, 3, 2 * HZ).wall).toBe(true);
    port.removeStaticColliders!(['person']);
    port.addStaticColliders!([PERSON, box('shelf', [6, 1.2, 0], [1, 0.1, 2], { oneWay: true })]);
    const on = walk(port, 3, 2 * HZ);
    expect(on.wall).toBe(false);
    expect(on.x).toBeGreaterThan(7);
    port.dispose();
  });
});

describe('what a swept ball answers', () => {
  it('the way out of the surface it met: a wall turned aside, a slope, a floor, and with a filter', async () => {
    const turned = { x: 0, y: Math.sin(Math.PI / 12), z: 0, w: Math.cos(Math.PI / 12) };
    const tilted = { x: 0, y: 0, z: Math.sin(Math.PI / 18), w: Math.cos(Math.PI / 18) };
    const port = await portOf([
      box('wall', [5, 0, 0], [0.5, 5, 6], { rotation: turned }),
      box('slope', [-10, 0, 0], [4, 0.5, 4], { rotation: tilted }),
    ], 40);
    const wall = port.castSphere!({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, 0.3, 20)!;
    // The wall's face, turned 30 degrees about Y, faces back toward the ball.
    expect(wall.normal.x).toBeCloseTo(-Math.cos(Math.PI / 6), 3);
    expect(wall.normal.z).toBeCloseTo(Math.sin(Math.PI / 6), 3);
    const slope = port.castSphere!({ x: -10, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }, 0.3, 20, { accept: () => true })!;
    expect(slope.normal.x).toBeCloseTo(-Math.sin(Math.PI / 9), 3);
    expect(slope.normal.y).toBeCloseTo(Math.cos(Math.PI / 9), 3);
    port.dispose();
  });

  it('on the ground of a terrain and on a plate that is a mesh', async () => {
    // Rising 2 m in every 10 m along x.
    const heights = Float32Array.from({ length: 25 }, (_, i) => Math.floor(i / 5) * 2);
    // Rising 4 m over 4 m along z.
    const plate = { type: 'mesh' as const, vertices: [8, 0, -2, 12, 0, -2, 12, 4, 2, 8, 4, 2], indices: [0, 2, 1, 0, 3, 2] };
    const port = await portOf([
      { entityId: 'ground', shape: { type: 'heightfield', cellsX: 4, cellsZ: 4, cellX: 10, cellZ: 10, heights }, position: { x: -50, y: -3, z: -20 }, rotation: IDENTITY },
      { entityId: 'plate', shape: plate, position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY },
    ], 60);
    const ground = port.castSphere!({ x: -30, y: 20, z: 1 }, { x: 0, y: -1, z: 0 }, 0.3, 40)!;
    expect(ground.entityId).toBe('ground');
    expect(ground.normal.x).toBeCloseTo(-2 / Math.hypot(2, 10), 3);
    expect(ground.normal.y).toBeCloseTo(10 / Math.hypot(2, 10), 3);
    const plateHit = port.castSphere!({ x: 10, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, 0.3, 40)!;
    expect(plateHit.entityId).toBe('plate');
    expect(plateHit.normal.y).toBeCloseTo(Math.SQRT1_2, 3);
    expect(plateHit.normal.z).toBeCloseTo(-Math.SQRT1_2, 3);
    port.dispose();
  });
});
