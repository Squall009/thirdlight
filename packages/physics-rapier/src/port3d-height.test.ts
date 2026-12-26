/**
 * A character's capsule made lower and as tall again on the Rapier 3D port
 * (real rapier3d-compat WASM): its lowest point stays where it is and it
 * stays on its ground; lower it passes under what the taller one is stopped
 * by; it gets taller only where the whole taller capsule fits, with the gap
 * its controller keeps; what lets a head through (one-way colliders, other
 * characters) is never in the way; a restart gives it its own height back.
 */
import { describe, expect, it } from 'vitest';

import type { PhysicsInitConfig3D, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D, type RapierPhysicsPort3D } from './index';

const HZ = 120;
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
/** The capsule origin's height standing on y = 0 (half of 1.8 m plus the skin). */
const STAND = 0.91;
/** Half heights of a 1.8 m, a 1.2 m and a 0.6 m capsule of radius 0.3 m. */
const TALL = 0.6;
const LOW = 0.3;
const FLAT = 0;

const box = (entityId: string, at: [number, number, number], half: [number, number, number], extra: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId,
  shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] },
  position: { x: at[0], y: at[1], z: at[2] },
  rotation: IDENTITY,
  ...extra,
});
const FLOOR = box('floor', [0, -0.5, 0], [20, 0.5, 20]);
/** A slab over x 1 to 5 whose lower side is at `under`. */
const slab = (under: number, extra: Partial<StaticColliderSpec3D> = {}) => box('slab', [3, under + 0.5, 0], [2, 0.5, 5], extra);

async function portOf(statics: StaticColliderSpec3D[], start: [number, number, number] = [0, STAND, 0], more: Partial<PhysicsInitConfig3D> = {}): Promise<RapierPhysicsPort3D> {
  const made = await createPhysicsPort3D({
    character: { position: { x: start[0], y: start[1], z: start[2] }, radius: 0.3, halfHeight: TALL, offset: { x: 0, y: 0, z: 0 } },
    statics: [FLOOR, ...statics],
    solver: { hz: HZ, gravityY: -19.62 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: false },
    ...more,
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return made.port;
}

/** Walk along x at 3 m/s for `steps` steps, on the ground. */
function walk(port: RapierPhysicsPort3D, steps: number) {
  const step = () => {
    port.stageCharacterMove({ x: 3 / HZ, y: -0.001, z: 0 });
    return port.step();
  };
  for (let i = 1; i < steps; i += 1) step();
  return step();
}

describe("a character's height on the 3D port", () => {
  it('lower, it stays where it stands and walks under what stops it at its own height', async () => {
    const tall = await portOf([slab(1.3)]);
    expect(walk(tall, 240).position.x).toBeLessThan(0.71);
    const low = await portOf([slab(1.3)]);
    expect(low.resizeCharacter(LOW)).toBe(true);
    const r = walk(low, 240);
    expect(r.position.x).toBeGreaterThan(5.5);
    expect(r.grounded).toBe(true);
    // Its origin has not come down with its head.
    expect(r.position.y).toBeCloseTo(STAND, 2);
  });

  it('gets taller only where the taller capsule fits; a refused one changes nothing', async () => {
    const port = await portOf([slab(1.3)]);
    port.resizeCharacter(FLAT);
    expect(walk(port, 120).position.x).toBeGreaterThan(2.5);
    expect(port.resizeCharacter(TALL)).toBe(false);
    expect(port.resizeCharacter(TALL, undefined, true)).toBe(false);
    expect(port.resizeCharacter(LOW, undefined, true)).toBe(true);
    // The probe and the refusals left it lying: it gets under 0.7 m, which a crouched one does not.
    port.addStaticColliders([box('low', [7, 1.2, 0], [1, 0.5, 5])]);
    expect(walk(port, 300).position.x).toBeGreaterThan(8.5);
    expect(port.resizeCharacter(TALL)).toBe(true);
    expect(port.resizeCharacter(TALL)).toBe(true);
  });

  it('keeps the gap over its head that its controller keeps: 1.82 m is room enough, 1.81 m is not', async () => {
    // Standing, its feet are one skin (0.01 m) over the ground and its top at 1.81 m; its controller keeps one more over it.
    const enough = await portOf([slab(1.825)], [3, STAND, 0]);
    enough.resizeCharacter(LOW);
    expect(enough.resizeCharacter(TALL)).toBe(true);
    expect(walk(enough, 60).position.x).toBeGreaterThan(4.3);
    const short = await portOf([slab(1.813)], [3, STAND, 0]);
    short.resizeCharacter(LOW);
    expect(short.resizeCharacter(TALL)).toBe(false);
  });

  it('a one-way collider and another character over it are not in the way', async () => {
    const shelf = await portOf([slab(1.3, { oneWay: true })], [3, STAND, 0]);
    shelf.resizeCharacter(LOW);
    expect(shelf.resizeCharacter(TALL)).toBe(true);
    const under = await portOf([], [0, STAND, 0], { characters: [{ id: 'other', position: { x: 0, y: STAND + 1.3, z: 0 }, radius: 0.3, halfHeight: TALL, offset: { x: 0, y: 0, z: 0 } }] });
    under.resizeCharacter(LOW);
    expect(under.resizeCharacter(TALL)).toBe(true);
    // Each has its own height.
    expect(under.resizeCharacter(FLAT, 'other')).toBe(true);
    expect(() => under.resizeCharacter(LOW, 'nobody')).toThrow(/nobody/);
  });

  it('a wall it stands against does not keep it down', async () => {
    const port = await portOf([box('wall', [1, 1.5, 0], [0.5, 1.5, 5])]);
    port.resizeCharacter(LOW);
    expect(walk(port, 120).contacts.wall).toBe(true);
    expect(port.resizeCharacter(TALL)).toBe(true);
  });

  it('a restart makes every character as tall as it was made; a height over its own is refused', async () => {
    const port = await portOf([slab(1.3)]);
    port.resizeCharacter(LOW);
    port.restartWorld();
    expect(walk(port, 240).position.x).toBeLessThan(0.71);
    expect(() => port.resizeCharacter(TALL + 0.1)).toThrow(/halfHeight/);
    expect(() => port.resizeCharacter(Number.NaN)).toThrow(/halfHeight/);
    port.dispose();
    expect(() => port.resizeCharacter(LOW)).toThrow();
  });
});
