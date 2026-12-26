/**
 * Walking over flat ground on the Rapier 3D port (real WASM): every step
 * keeps its pace and the height at the skin, on a large box and on a mesh, on
 * a floor and on a ramp, whichever way it goes (Rapier's own sweep cut one to
 * three steps of a hundred to a tenth on a floor, and wavered by millimetres);
 * along a wall it keeps its pace and its distance too, two walls hold it in
 * their corner, a curb under its side still holds it up, and at an edge it
 * still falls.
 */
import { describe, expect, it } from 'vitest';

import type { PhysicsInitConfig3D, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const HZ = 120;
const G = -19.62;
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const RADIUS = 0.3;
/** The capsule's middle over the ground it rests on: half its height and the skin. */
const REST = 0.9 + 0.01;

const box = (entityId: string, center: [number, number, number], half: [number, number, number]): StaticColliderSpec3D => ({ entityId, shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, position: { x: center[0], y: center[1], z: center[2] }, rotation: IDENTITY });

/** A flat grid of triangles, 96 m wide, through the origin, rising toward +x by `slope` (metres for each metre). */
function grid(slope = 0): StaticColliderSpec3D {
  const n = 24;
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= n; i += 1) for (let k = 0; k <= n; k += 1) {
    const x = (i / n - 0.5) * 96;
    vertices.push(x, x * slope, (k / n - 0.5) * 96);
  }
  for (let i = 0; i < n; i += 1) {
    for (let k = 0; k < n; k += 1) {
      const a = i * (n + 1) + k;
      indices.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1);
    }
  }
  return { entityId: 'ground', shape: { type: 'mesh', vertices, indices }, position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY };
}

/** An upright wall of triangles a metre wide at x, 80 m long and 3 m high, facing −x. */
function upright(x: number): StaticColliderSpec3D {
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= 80; i += 1) for (let k = 0; k <= 3; k += 1) vertices.push(x, k, i - 40);
  for (let i = 0; i < 80; i += 1) for (let k = 0; k < 3; k += 1) {
    const a = i * 4 + k;
    indices.push(a, a + 1, a + 4, a + 1, a + 5, a + 4);
  }
  return { entityId: 'wall', shape: { type: 'mesh', vertices, indices }, position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY };
}

interface Stride {
  x: number;
  y: number;
  z: number;
  /** How much of the asked move across the step kept. */
  kept: number;
  grounded: boolean;
  /** A wall was in its way. */
  wall: boolean;
}

/** A character near the middle (its middle at `from`) that is moved across a step at a time, gravity pushing it down as a controller's does. */
async function walker(statics: StaticColliderSpec3D[], from = REST): Promise<{ step(x: number, z: number): Stride; dispose(): void }> {
  const config: PhysicsInitConfig3D = {
    character: { position: { x: 0.37, y: from, z: 0.37 }, radius: RADIUS, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics,
    solver: { hz: HZ, gravityY: G },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: false },
  };
  const made = await createPhysicsPort3D(config);
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  const { port } = made;
  let fall = 0;
  let grounded = true;
  return {
    step(x, z) {
      fall = (grounded ? 0 : fall) + G / HZ;
      port.stageCharacterMove({ x, y: fall / HZ, z });
      const r = port.step();
      grounded = r.grounded;
      return { x: r.position.x, y: r.position.y, z: r.position.z, kept: Math.hypot(r.applied.x, r.applied.z) / Math.hypot(x, z), grounded, wall: r.contacts.wall };
    },
    dispose: () => port.dispose(),
  };
}

/** Walk from near the middle at `speed` (m/s) toward `degrees` for `steps` steps. */
async function walk(statics: StaticColliderSpec3D[], speed: number, degrees: number, steps: number, from = REST): Promise<Stride[]> {
  const w = await walker(statics, from);
  const move = { x: (Math.cos((degrees * Math.PI) / 180) * speed) / HZ, z: (Math.sin((degrees * Math.PI) / 180) * speed) / HZ };
  const out: Stride[] = [];
  for (let i = 0; i < steps; i += 1) out.push(w.step(move.x, move.z));
  w.dispose();
  return out;
}

/** The farthest it was from its height on the ground, once it had landed. */
const offTheGround = (path: readonly Stride[]): number => Math.max(...path.slice(1).map((s) => Math.abs(s.y - REST)));

describe('walking over flat ground', () => {
  it('keeps its pace and its height in every step, on a large box and on a mesh', async () => {
    for (const ground of [box('ground', [0, -0.5, 0], [60, 0.5, 60]), grid()]) {
      for (const [speed, degrees] of [[2, 0], [4, 17], [4, 123], [2, 300]] as const) {
        const path = await walk([ground], speed, degrees, 600);
        expect(Math.min(...path.map((s) => s.kept))).toBeGreaterThan(0.99);
        // (It lands in its first step.)
        expect(offTheGround(path)).toBeLessThan(1e-5);
        expect(path.every((s) => s.grounded && !s.wall)).toBe(true);
      }
    }
  });

  it('keeps them on a ramp: up it, across it and down it', async () => {
    const angle = (20 * Math.PI) / 180;
    const rise = Math.tan(angle);
    // Over a slope the round bottom rests higher above the point under its middle.
    const rest = 0.6 + (RADIUS + 0.01) / Math.cos(angle);
    const ramp: StaticColliderSpec3D = { ...box('ground', [0.5 * Math.sin(angle), -0.5 * Math.cos(angle), 0], [60, 0.5, 60]), rotation: { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) } };
    for (const ground of [ramp, grid(rise)]) {
      for (const degrees of [0, 45, 90, 180]) {
        const path = (await walk([ground], 4, degrees, 500, rest + 0.37 * rise)).slice(2);
        expect(Math.max(...path.map((s) => Math.abs(s.y - rest - s.x * rise)))).toBeLessThan(1e-4);
        // Uphill it is slowed by the slope, the same at every step to a few percent (it was 13).
        const paces = path.map((s) => s.kept);
        expect(Math.min(...paces)).toBeGreaterThan(Math.max(...paces) * 0.95);
        expect(path.every((s) => s.grounded)).toBe(true);
      }
    }
  });

  it('stands on a large floor along its exact diagonals, where the sweep sank into it and took it for a wall', async () => {
    for (const [speed, degrees] of [[2, 45], [4, 135], [7, 315]] as const) {
      const path = await walk([box('ground', [0, -0.5, 0], [60, 0.5, 60])], speed, degrees, 900);
      expect(offTheGround(path)).toBeLessThan(1e-5);
      expect(path.filter((s) => s.wall)).toEqual([]);
    }
  });

  it('along a wall it keeps its pace and its distance in every step: a box, a turned one, one of triangles', async () => {
    const floor = box('ground', [0, -0.5, 0], [60, 0.5, 60]);
    const turned: StaticColliderSpec3D = { ...box('wall', [3, 1, 0], [0.5, 1, 40]), rotation: { x: 0, y: Math.sin(Math.PI / 12), z: 0, w: Math.cos(Math.PI / 12) } };
    // Each wall: its direction (from its face, level), a point of its face, and the way walked into it (degrees).
    const walls: [StaticColliderSpec3D, [number, number], [number, number], number][] = [
      [box('wall', [3, 1, 0], [0.5, 1, 40]), [-1, 0], [2.5, 0], 20],
      [box('wall', [3, 1, 0], [0.5, 1, 40]), [-1, 0], [2.5, 0], 70],
      [turned, [-Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)], [3 - 0.5 * Math.cos(Math.PI / 6), 0.5 * Math.sin(Math.PI / 6)], 10],
      [upright(2.5), [-1, 0], [2.5, 0], 50],
    ];
    for (const [wall, n, p, degrees] of walls) {
      const path = await walk([floor, wall], 4, degrees, 600);
      const beside = path.slice(240);
      const off = beside.map((s) => (s.x - p[0]) * n[0] + (s.z - p[1]) * n[1] - RADIUS - 0.01);
      expect(Math.max(...off.map(Math.abs))).toBeLessThan(1e-5);
      const share = Math.abs(Math.cos((degrees * Math.PI) / 180) * n[1] - Math.sin((degrees * Math.PI) / 180) * n[0]);
      for (const s of beside) expect(s.kept).toBeCloseTo(share, 4);
      expect(beside.every((s) => s.wall)).toBe(true);
      expect(offTheGround(path)).toBeLessThan(1e-5);
    }
  });

  it('however lightly it is pushed against its walls: along one, and in the corner of two', async () => {
    // A controller that loses the speed a wall takes pushes into it only by what one step's acceleration adds: millimetres, or a hundredth of one.
    const statics = [box('ground', [0, -0.5, 0], [60, 0.5, 60]), box('wall', [3, 1, 0], [0.5, 1, 40]), box('end', [0, 1, 10], [20, 1, 0.5])];
    for (const push of [3e-3, 7e-4, 1e-5]) {
      const w = await walker(statics);
      let z = 0;
      for (let i = 0; i < 90; i += 1) z = w.step(4 / HZ, 0).z;
      for (let i = 0; i < 200; i += 1) {
        const s = w.step(push, 4 / HZ);
        expect(s.wall).toBe(true);
        expect(s.x).toBeCloseTo(2.5 - RADIUS - 0.01, 5);
        expect(s.z - z).toBeCloseTo(4 / HZ, 5);
        z = s.z;
      }
      for (let i = 0; i < 120; i += 1) w.step(push, 4 / HZ);
      for (let i = 0; i < 60; i += 1) {
        const s = w.step(push, push);
        expect(s.wall).toBe(true);
        expect(s.x).toBeCloseTo(2.5 - RADIUS - 0.01, 5);
        expect(s.z).toBeCloseTo(9.5 - RADIUS - 0.01, 5);
      }
      // Away from it nothing holds it.
      const [from, away] = [w.step(-4 / HZ, 0), w.step(-4 / HZ, 0)];
      expect(away.x).toBeCloseTo(from.x - 4 / HZ, 5);
      expect(away.wall).toBe(false);
      w.dispose();
    }
  });

  it('a wall ahead stops it at its skin, two walls hold it in their corner, sharp or wide, and it goes round an upright edge', async () => {
    const floor = box('ground', [0, -0.5, 0], [60, 0.5, 60]);
    const wall = box('wall', [3, 1, 0], [0.5, 1, 20]);
    const into = await walk([floor, wall], 4, 0, 240);
    expect(into.at(-1)!.x).toBeCloseTo(2.5 - RADIUS - 0.01, 5);
    expect(into.at(-1)!.kept).toBeLessThan(1e-5);
    const corner = await walk([floor, wall, box('end', [0, 1, 4], [20, 1, 0.5])], 4, 60, 480);
    for (const s of corner.slice(300)) {
      expect(s.x).toBeCloseTo(2.5 - RADIUS - 0.01, 5);
      expect(s.z).toBeCloseTo(3.5 - RADIUS - 0.01, 5);
    }
    // A corner wider than a right angle holds it too, still: the walls lean away from the push by `lean` each.
    for (const lean of [30, 10]) {
      const [c, s] = [Math.cos((lean * Math.PI) / 180), Math.sin((lean * Math.PI) / 180)];
      const [half, quarter] = [Math.sin((lean * Math.PI) / 360), Math.cos((lean * Math.PI) / 360)];
      const side = (entityId: string, way: 1 | -1): StaticColliderSpec3D => ({ ...box(entityId, [3 + 0.5 * c, 1, 0.37 + way * 0.5 * s], [0.5, 1, 20]), rotation: { x: 0, y: -way * half, z: 0, w: quarter } });
      const wide = await walk([floor, side('one', 1), side('two', -1)], 4, 5, 480);
      const end = wide.at(-1)!;
      for (const p of wide.slice(300)) expect(Math.hypot(p.x - end.x, p.z - end.z)).toBeLessThan(1e-5);
      expect(end.x).toBeCloseTo(3 - (RADIUS + 0.01) / c, 4);
      expect(end.z).toBeCloseTo(0.37, 4);
    }
    // Past the end of a short wall: never nearer to its edge than its skin, and on its way again behind it.
    const round = await walk([floor, box('short', [3, 1, 0], [0.5, 1, 3])], 4, 45, 480);
    const near = Math.min(...round.map((s) => Math.hypot(s.x - Math.min(3.5, Math.max(2.5, s.x)), s.z - Math.min(3, Math.max(-3, s.z)))));
    expect(near).toBeGreaterThan(RADIUS + 0.01 - 1e-3);
    expect(round.at(-1)!.kept).toBeCloseTo(1, 4);
    expect(round.at(-1)!.x).toBeGreaterThan(8);
  });

  it('a curb under its side holds it up while the ground under its middle is lower', async () => {
    // A strip 4 cm high beside the way: its edge is 12 cm from the capsule's middle line.
    const floor = box('ground', [0, -0.5, 0], [60, 0.5, 60]);
    const curb = box('curb', [5, 0.02, 0.37 + 0.12 + 1], [3, 0.02, 1]);
    const path = await walk([floor, curb], 2, 0, 300);
    const beside = path.filter((s) => s.x > 3 && s.x < 5);
    expect(beside.length).toBeGreaterThan(60);
    // The round bottom rests on the curb's edge: higher than on the floor, lower than on the curb. (Its edge pushes it aside a little.)
    for (const s of beside) {
      const aside = 0.37 + 0.12 - s.z;
      const onEdge = 0.04 + Math.sqrt((RADIUS + 0.01) ** 2 - aside * aside) + 0.6;
      expect(s.y).toBeGreaterThan(Math.max(REST, onEdge) - 3e-3);
    }
  });

  it('walks off an edge and falls', async () => {
    const path = await walk([box('ground', [0, -0.5, 0], [2, 0.5, 2])], 4, 0, 160);
    expect(path.at(-1)!.grounded).toBe(false);
    expect(path.at(-1)!.y).toBeLessThan(0);
  });
});
