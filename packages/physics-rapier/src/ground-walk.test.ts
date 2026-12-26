/**
 * Walking over flat ground on the Rapier 3D port (real WASM): every step
 * keeps its pace and the height at the skin, on a large box and on a mesh, on
 * a floor and on a ramp, whichever way it goes (Rapier's own sweep cut one to
 * three steps of a hundred to a tenth on a floor, and wavered by millimetres);
 * a wall still stops it, a curb under its side still holds it up, and at an
 * edge it still falls.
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

interface Stride {
  x: number;
  y: number;
  z: number;
  /** How much of the asked move across the step kept. */
  kept: number;
  grounded: boolean;
}

/** Walk from near the middle at `speed` (m/s) toward `degrees` for `steps` steps, gravity pushing it down as a controller's does. */
async function walk(statics: StaticColliderSpec3D[], speed: number, degrees: number, steps: number, from = REST): Promise<Stride[]> {
  const config: PhysicsInitConfig3D = {
    character: { position: { x: 0.37, y: from, z: 0.37 }, radius: RADIUS, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics,
    solver: { hz: HZ, gravityY: G },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: false },
  };
  const made = await createPhysicsPort3D(config);
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  const { port } = made;
  const pace = speed / HZ;
  const move = { x: Math.cos((degrees * Math.PI) / 180) * pace, z: Math.sin((degrees * Math.PI) / 180) * pace };
  let fall = 0;
  let grounded = true;
  const out: Stride[] = [];
  for (let i = 0; i < steps; i += 1) {
    fall = (grounded ? 0 : fall) + G / HZ;
    port.stageCharacterMove({ x: move.x, y: fall / HZ, z: move.z });
    const r = port.step();
    grounded = r.grounded;
    out.push({ x: r.position.x, y: r.position.y, z: r.position.z, kept: Math.hypot(r.applied.x, r.applied.z) / pace, grounded });
  }
  port.dispose();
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
        expect(path.every((s) => s.grounded)).toBe(true);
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

  it('stands on a large floor along its exact diagonal, where the sweep sank into it', async () => {
    const path = await walk([box('ground', [0, -0.5, 0], [60, 0.5, 60])], 2, 45, 900);
    expect(offTheGround(path)).toBeLessThan(1e-5);
  });

  it('a wall still stops it, and it slides along it', async () => {
    const floor = box('ground', [0, -0.5, 0], [60, 0.5, 60]);
    const wall = box('wall', [3, 1, 0], [0.5, 1, 20]);
    const into = await walk([floor, wall], 4, 0, 240);
    expect(into.at(-1)!.x).toBeCloseTo(2.5 - RADIUS - 0.01, 3);
    expect(into.at(-1)!.kept).toBeLessThan(0.01);
    const along = await walk([floor, wall], 4, 45, 240);
    expect(along.at(-1)!.x).toBeCloseTo(2.5 - RADIUS - 0.01, 3);
    expect(along.at(-1)!.z).toBeGreaterThan(5);
    expect(offTheGround(along)).toBeLessThan(1e-5);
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
