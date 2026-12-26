/**
 * A character on the ground gets the whole of its way: along a wall it
 * pushes into at an angle, on level ground and on ramps, and over open
 * ground, at every speed and step rate, whether it is pressed on the ground
 * by a step of gravity or not. Rapier's own sweep lost steps where a wall
 * meets the ground, held a character on a ramp there for good, and let one
 * sink into the ground, which it then took for a wall.
 */
import { describe, expect, it } from 'vitest';
import type { PhysicsPort3D, PhysicsVec3, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const G = -19.62;
const RADIUS = 0.3;
const HALF_HEIGHT = 0.6;
const SKIN = 0.01;
const REST = HALF_HEIGHT + RADIUS + SKIN;
const RATES = [60, 120];
type Flat = { x: number; z: number };
type Step = PhysicsVec3 & { wall: boolean };

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** Level ground as one box, its top at y = 0. */
const SLAB: StaticColliderSpec3D = { entityId: 'ground', shape: { type: 'box', hx: 15, hy: 0.5, hz: 15 }, position: { x: 0, y: -0.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

/** Ground as a mesh of 2 m cells, rising toward +x at `tilt` degrees through the origin. */
function ramp(tilt: number): StaticColliderSpec3D {
  const [size, cells] = [30, 15];
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= cells; i++) {
    for (let j = 0; j <= cells; j++) {
      const x = (i / cells - 0.5) * size;
      vertices.push(x, x * Math.tan(rad(tilt)), (j / cells - 0.5) * size);
      if (i === cells || j === cells) continue;
      const a = i * (cells + 1) + j;
      indices.push(a, a + 1, a + cells + 1, a + cells + 1, a + 1, a + cells + 2);
    }
  }
  return { entityId: 'ground', shape: { type: 'mesh', vertices, indices, oriented: true }, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
}

/** Level ground as a heightfield of 2 m cells (it lies toward +x and +z of its position). */
const FIELD: StaticColliderSpec3D = { entityId: 'ground', shape: { type: 'heightfield', cellsX: 15, cellsZ: 15, cellX: 2, cellZ: 2, heights: new Float32Array(16 * 16) }, position: { x: -15, y: 0, z: -15 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

/** The direction `deg` around the vertical from +x (toward +z). */
const heading = (deg: number): Flat => ({ x: Math.cos(rad(deg)), z: Math.sin(rad(deg)) });

/** A wall through the origin whose face looks along `out`. */
function wall(entityId: string, out: number): StaticColliderSpec3D {
  const n = heading(out);
  return { entityId, shape: { type: 'box', hx: 0.25, hy: 8, hz: 12 }, position: { x: -n.x * 0.25, y: 0, z: -n.z * 0.25 }, rotation: { x: 0, y: Math.sin(rad(-out) / 2), z: 0, w: Math.cos(rad(-out) / 2) } };
}

/** A world of `statics` with a character standing on the ground (rising at `tilt` degrees) at `from`. */
async function standing(statics: StaticColliderSpec3D[], from: Flat, tilt: number, hz: number): Promise<PhysicsPort3D> {
  const made = await createPhysicsPort3D({
    character: { position: { x: from.x, y: from.x * Math.tan(rad(tilt)) + HALF_HEIGHT + (RADIUS + SKIN) / Math.cos(rad(tilt)), z: from.z }, radius: RADIUS, halfHeight: HALF_HEIGHT, offset: { x: 0, y: 0, z: 0 } },
    statics,
    solver: { hz, gravityY: G },
    controller: { offsetSkin: SKIN, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: false },
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return made.port;
}

/** Walk at `velocity` for `seconds`, `pressed` on the ground by a step of gravity or not; where it was after each step. */
function walk(port: PhysicsPort3D, velocity: Flat, hz: number, seconds: number, pressed: boolean): Step[] {
  const at: Step[] = [];
  for (let i = 0; i < seconds * hz; i++) {
    port.stageCharacterMove({ x: velocity.x / hz, y: pressed ? G / hz / hz : 0, z: velocity.z / hz });
    const { position, contacts } = port.step();
    at.push({ ...position, wall: contacts.wall });
  }
  port.dispose();
  return at;
}

/** How far the last `share` of a walk went along `u`. */
function gone(at: readonly PhysicsVec3[], u: Flat, share: number): number {
  const [a, b] = [at[Math.floor(at.length * (1 - share)) - 1]!, at.at(-1)!];
  return (b.x - a.x) * u.x + (b.z - a.z) * u.z;
}

describe('a character on the ground pushing into a wall at an angle', () => {
  /** From 5 cm off the wall whose face looks along `out`, walking at `speed`, `deg` into it from the way along it (to its left or right by the sign). */
  const pushing = (out: number, speed: number, deg: number): { from: Flat; along: Flat; velocity: Flat } => {
    const n = heading(out);
    const along = { x: -n.z * Math.sign(deg), z: n.x * Math.sign(deg) };
    const [into, on] = [speed * Math.sin(rad(Math.abs(deg))), speed * Math.cos(rad(deg))];
    const off = RADIUS + SKIN + 0.05;
    return { from: { x: n.x * off - along.x * 3, z: n.z * off - along.z * 3 }, along, velocity: { x: along.x * on - n.x * into, z: along.z * on - n.z * into } };
  };

  for (const [name, ground] of [['a box', SLAB], ['a mesh', ramp(0)]] as const) {
    it(`on level ground (${name}) it keeps the whole of its speed along the wall`, async () => {
      const short: string[] = [];
      for (const hz of RATES) for (const pressed of [true, false]) for (const out of [0, 30]) for (const speed of [1.5, 4]) for (const deg of [-70, -20, 45]) {
        const { from, along, velocity } = pushing(out, speed, deg);
        const at = walk(await standing([ground, wall('wall', out)], from, 0, hz), velocity, hz, 1.2, pressed);
        const share = gone(at, along, 0.75) / (speed * Math.cos(rad(deg)) * 0.9);
        if (share < 0.98) short.push(`${hz} Hz, pressed ${pressed}, wall ${out}°, ${speed} m/s, ${deg}°: ${share.toFixed(3)} of its way`);
      }
      expect(short).toEqual([]);
    });
  }

  it('on a ramp it goes along the wall, up or down, as fast as it would go that way with no wall there', async () => {
    const short: string[] = [];
    for (const tilt of [10, 25]) for (const hz of RATES) for (const pressed of [true, false]) for (const out of [45, 90, 135]) for (const deg of [-60, 30]) {
      const { from, along, velocity } = pushing(out, 4, deg);
      const on = 4 * Math.cos(rad(deg));
      const open = gone(walk(await standing([ramp(tilt)], from, tilt, hz), { x: along.x * on, z: along.z * on }, hz, 1.2, pressed), along, 0.75);
      const walled = gone(walk(await standing([ramp(tilt), wall('wall', out)], from, tilt, hz), velocity, hz, 1.2, pressed), along, 0.75);
      if (walled < open * 0.95) short.push(`ramp ${tilt}°, ${hz} Hz, pressed ${pressed}, wall ${out}°, ${deg}°: ${walled.toFixed(2)} m, ${open.toFixed(2)} m with no wall`);
    }
    expect(short).toEqual([]);
  });

  it('in a corner it stops, and stays out of both walls and the ground', async () => {
    for (const tilt of [0, 15]) for (const hz of RATES) for (const pressed of [true, false]) for (const [a, b] of [[0, 90], [30, 150]] as const) {
      const middle = heading((a + b) / 2);
      // Not straight into the corner: 12° toward one of its walls, so it meets that one first and goes along it.
      const push = heading((a + b) / 2 + 180 + 12);
      const at = walk(await standing([ramp(tilt), wall('one', a), wall('two', b)], { x: middle.x * 1.2, z: middle.z * 1.2 }, tilt, hz), { x: push.x * 4, z: push.z * 4 }, hz, 1.2, pressed);
      const label = `corner of ${a}° and ${b}°, ramp ${tilt}°, ${hz} Hz, pressed ${pressed}`;
      const [late, last] = [at.slice(-Math.round(hz / 2)), at.at(-1)!];
      for (const n of [heading(a), heading(b)]) expect(Math.min(...late.map((p) => p.x * n.x + p.z * n.z)), label).toBeGreaterThan(RADIUS);
      expect(Math.min(...at.map((p) => (p.y - p.x * Math.tan(rad(tilt)) - HALF_HEIGHT) * Math.cos(rad(tilt)))), label).toBeGreaterThan(RADIUS);
      expect(Math.max(...late.map((p) => Math.hypot(p.x - last.x, p.z - last.z))), label).toBeLessThan(0.02);
    }
  });
});

describe('a character walking over open level ground', () => {
  for (const [name, ground] of [['a box', SLAB], ['a mesh', ramp(0)], ['a heightfield', FIELD]] as const) {
    it(`never takes it for a wall, and never sinks into it (${name})`, async () => {
      const wrong: string[] = [];
      for (const hz of RATES) for (const pressed of [true, false]) for (const speed of [1.5, 4, 7]) for (const deg of [45, 90, 135, 200, 315]) {
        const u = heading(deg);
        const at = walk(await standing([ground], { x: -u.x * speed, z: -u.z * speed }, 0, hz), { x: u.x * speed, z: u.z * speed }, hz, 2, pressed);
        const [walls, lowest] = [at.filter((p) => p.wall).length, Math.min(...at.map((p) => p.y))];
        // (Its skin is the gap the physics keeps under it: within that it stands on the ground.)
        if (walls > 0 || lowest <= REST - SKIN) wrong.push(`${hz} Hz, pressed ${pressed}, ${speed} m/s, ${deg}°: ${walls} steps told of a wall, ${(1000 * (REST - SKIN - lowest)).toFixed(1)} mm into the ground`);
      }
      expect(wrong).toEqual([]);
    });
  }
});
