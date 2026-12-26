/**
 * Walking up steps on the real Rapier world, the two ways the port does it
 * (the lift onto the step, the arcade ride over its edge): straight at them
 * and at a slant, up stairs whose treads are shallower than the character
 * is wide, and not where there is no room for it.
 */
import { describe, expect, it } from 'vitest';

import type { StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const G = -19.62;
const REST = 0.91;
const SPEED = 4;
const WAYS = [false, true] as const;

/** A box from corner to corner. */
const box = (entityId: string, min: readonly [number, number, number], max: readonly [number, number, number]): StaticColliderSpec3D => ({
  entityId,
  shape: { type: 'box', hx: (max[0] - min[0]) / 2, hy: (max[1] - min[1]) / 2, hz: (max[2] - min[2]) / 2 },
  position: { x: (min[0] + max[0]) / 2, y: (min[1] + max[1]) / 2, z: (min[2] + max[2]) / 2 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
});
const FLOOR = box('floor', [-20, -1, -40], [40, 0, 40]);
/** What stands on the floor from x = 2 on: a step so high, or stairs of `n` steps. */
const step = (rise: number, to = 40): StaticColliderSpec3D => box('step', [2, -0.5, -40], [to, rise, 40]);
const stairs = (n: number, rise: number, tread: number): StaticColliderSpec3D[] =>
  Array.from({ length: n }, (_, i) => box(`stair-${i}`, [2 + i * tread, -0.5, -40], [i === n - 1 ? 40 : 2 + (i + 1) * tread, (i + 1) * rise, 40]));

interface Walked {
  readonly path: readonly { readonly x: number; readonly y: number; readonly z: number; readonly grounded: boolean }[];
  /** Seconds from touching what stands at x = 2 to standing `height` over the floor (Infinity: never). */
  up(height: number): number;
}

/** Walk from (1, 0) for `seconds`, `deg` off the way along what stands at x = 2 (90: straight at it), at `pace` times its speed in each step. */
async function walk(statics: StaticColliderSpec3D[], deg: number, ride: boolean, seconds = 1.5, hz = 120, pace = (_i: number): number => 1): Promise<Walked> {
  const made = await createPhysicsPort3D({
    character: { position: { x: 1, y: REST, z: 0 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics: [FLOOR, ...statics],
    solver: { hz: hz as 60 | 120, gravityY: G },
    controller: { offsetSkin: 0.01, groundSnap: 0.3, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.3, ...(ride ? { autostepRide: true } : {}) },
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  const { port } = made;
  const a = (deg * Math.PI) / 180;
  const path: { x: number; y: number; z: number; grounded: boolean }[] = [];
  let fall = G / hz;
  for (let i = 0; i < seconds * hz; i += 1) {
    const across = (SPEED * pace(i)) / hz;
    port.stageCharacterMove({ x: across * Math.sin(a), y: fall / hz, z: -across * Math.cos(a) });
    const r = port.step();
    fall = r.grounded ? G / hz : fall + G / hz;
    path.push({ ...r.position, grounded: r.grounded });
  }
  port.dispose();
  const touched = path.findIndex((p) => p.x > 2 - 0.3 - 0.015);
  return {
    path,
    up: (height) => {
      const on = path.findIndex((p) => p.y > REST + height - 0.003);
      return on < 0 ? Infinity : (on - touched) / hz;
    },
  };
}
const last = (w: Walked): { x: number; y: number; z: number } => w.path.at(-1)!;
const top = (w: Walked): number => Math.max(...w.path.map((p) => p.y)) - REST;

describe('walking up steps', () => {
  it('goes up a step at any slant, by the lift without losing any of its way', async () => {
    for (const hz of [60, 120]) for (const deg of [90, 70, 45, 15]) {
      const free = last(await walk([], deg, false, 1.5, hz));
      const lift = await walk([step(0.2)], deg, false, 1.5, hz);
      // It is up there as soon as its middle is.
      expect(lift.path.find((p) => p.x > 2.01)!.y).toBeGreaterThan(REST + 0.197);
      expect(last(lift).y).toBeCloseTo(REST + 0.2, 2);
      expect(Math.hypot(last(lift).x - free.x, last(lift).z - free.z)).toBeLessThan(0.03);
      const ride = await walk([step(0.2)], deg, true, 1.5, hz);
      expect(ride.up(0.2)).toBeLessThan(0.6);
      expect(last(ride).y).toBeCloseTo(REST + 0.2, 2);
    }
  });

  it('goes up over the edge of a step by and by, and stands on it wherever it stops or turns back', async () => {
    const flight = stairs(8, 0.17, 0.28);
    const rises = (await walk(flight, 90, false)).path.map((p, i, all) => p.y - (all[i - 1]?.y ?? p.y));
    // (Its round bottom rises 6 cm at most over an edge this high in 3.3 cm of way; the whole step at once would be 17.)
    expect(Math.max(...rises)).toBeLessThan(0.06);
    expect(Math.min(...rises)).toBeGreaterThan(-0.001);
    // Halfway up the flight, at every place of one step of it.
    for (let at = 45; at < 45 + (0.28 / SPEED) * 120; at += 1) for (const then of [0, -1]) {
      const w = await walk(flight, 90, false, 1.2, 120, (i) => (i < at ? 1 : then));
      expect(w.path.every((p) => p.grounded)).toBe(true);
      expect(w.path[at - 1]!.y).toBeGreaterThan(REST + 0.3);
      // (It settles onto its skin: some millimetres.)
      if (then === 0) expect(last(w).y).toBeGreaterThan(w.path[at - 1]!.y - 0.012);
      else expect(last(w).y).toBeCloseTo(REST, 2);
    }
  });

  it('goes up stairs shallower than it is wide, straight on and at a slant', async () => {
    // (The last as steep as a ship's: what puts a foot on one of its treads meets the edge of the next. The arcade ride slides back there.)
    for (const [rise, tread, ways] of [[0.17, 0.28, WAYS], [0.2, 0.25, WAYS], [0.2, 0.175, [false]]] as const) for (const deg of [90, 45]) {
      const seconds = 3;
      const free = last(await walk([], deg, false, seconds));
      for (const ride of ways) {
        const w = await walk(stairs(8, rise, tread), deg, ride, seconds);
        expect(last(w).y).toBeCloseTo(REST + 8 * rise, 2);
        if (!ride) expect(Math.hypot(last(w).x - free.x, last(w).z - free.z)).toBeLessThan(0.05);
      }
    }
  });

  it('goes up stairs between walls, along the wall it leans on, without going into it', async () => {
    const wide = 0.42;
    const walls = [box('left', [-20, -1, wide], [40, 9, wide + 1]), box('right', [-20, -1, -wide - 1], [40, 9, -wide])];
    for (const hz of [60, 120]) for (const deg of [75, 60, 45, 35]) for (const [rise, tread] of [[0.17, 0.28], [0.2, 0.25], [0.265, 0.21]] as const) {
      const w = await walk([...stairs(8, rise, tread), ...walls], deg, false, 1.8, hz);
      const what = `${rise}/${tread} at ${deg}° and ${hz} Hz`;
      expect(last(w).y, what).toBeCloseTo(REST + 8 * rise, 2);
      expect(w.path.every((p) => p.grounded), what).toBe(true);
      expect(Math.max(...w.path.map((p) => Math.abs(p.z))), what).toBeLessThan(wide - 0.31 + 0.001);
      // Nothing but the wall takes some of its way.
      expect(last(w).x, what).toBeGreaterThan(1 + 1.8 * SPEED * Math.sin((deg * Math.PI) / 180) - 0.05);
    }
  });

  it('does not sink back once it is lifted onto a low step', async () => {
    for (const rise of [0.1, 0.12, 0.14]) for (const deg of [90, 30]) {
      const w = await walk([step(rise)], deg, false);
      expect(w.up(rise)).toBeLessThan(0.15);
      // (Passing over the edge, the sweep takes it for the start of a slope: up to 8 mm, for a few steps.)
      for (let i = 1; i < w.path.length; i += 1) expect(w.path[i]!.y).toBeGreaterThan(w.path[i - 1]!.y - 0.01);
    }
  });

  it('gets over a low wall that is thinner than its foot at a slant, and down again', async () => {
    for (const ride of WAYS) {
      const w = await walk([step(0.2, 2.1)], 45, ride);
      expect(top(w)).toBeGreaterThan(0.19);
      expect(last(w).x).toBeGreaterThan(2.5);
      expect(last(w).y).toBeCloseTo(REST, 2);
    }
  });

  it('stays down, and keeps its pace along it, where there is no room for it on top', async () => {
    const places: [string, StaticColliderSpec3D[]][] = [
      ['a block higher than a step', [step(0.5)]],
      ['a step 0.1 m deep before a wall', [step(0.2), box('wall', [2.1, -0.5, -40], [3, 3, 40])]],
      ['a step under a low ceiling', [step(0.2), box('ceiling', [1.9, 1.9, -40], [40, 2.2, 40])]],
      ['a step with a rail over its edge', [step(0.2), box('rail', [2.02, 0.35, -40], [2.06, 0.45, 40])]],
    ];
    for (const [name, statics] of places) for (const ride of WAYS) for (const deg of [90, 45]) {
      const w = await walk(statics, deg, ride);
      expect(top(w), name).toBeLessThan(0.005);
      expect(last(w).x, name).toBeLessThan(1.72);
      expect(last(w).z, name).toBeCloseTo(-SPEED * Math.cos((deg * Math.PI) / 180) * 1.5, 1);
    }
    // Between two posts on the step's edge a foot fits, its body does not.
    const posts = [box('left', [2, -0.5, 0.2], [2.1, 3, 0.4]), box('right', [2, -0.5, -0.4], [2.1, 3, -0.2])];
    expect(top(await walk([step(0.2), ...posts], 90, false))).toBeLessThan(0.005);
  });

  it('goes along a step it hardly leans on, and up it when it means to', async () => {
    const along = await walk([box('step', [1.31, -0.5, -40], [40, 0.2, 40])], 1, false);
    expect(top(along)).toBeLessThan(0.005);
    expect(last(along).z).toBeCloseTo(-SPEED * 1.5, 1);
    const onto = await walk([box('step', [1.31, -0.5, -40], [40, 0.2, 40])], 4, false);
    expect(last(onto).y).toBeCloseTo(REST + 0.2, 2);
  });
});
