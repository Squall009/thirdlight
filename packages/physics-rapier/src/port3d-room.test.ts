/**
 * Room for a character's capsule on the real Rapier port: how far it moves
 * along a line before something is in the way, that asking whether it fits
 * costs what is near the place, not what the world holds, and that one its
 * hands hold goes where it is moved over a floor close under it.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PhysicsInitConfig3D, PhysicsVec3, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D, type RapierPhysicsPort3D } from './port3d';

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const RADIUS = 0.3;
const HALF = 0.6;
const SKIN = 0.01;
/** The origin (the capsule's centre) of a character standing on y = 0. */
const STAND = RADIUS + HALF + SKIN;

const box = (entityId: string, at: PhysicsVec3, half: PhysicsVec3, extra: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId,
  shape: { type: 'box', hx: half.x, hy: half.y, hz: half.z },
  position: at,
  rotation: IDENTITY,
  ...extra,
});
const FLOOR = box('floor', { x: 0, y: -0.5, z: 0 }, { x: 20, y: 0.5, z: 20 });

async function portOf(statics: StaticColliderSpec3D[], extra: Partial<PhysicsInitConfig3D> = {}): Promise<RapierPhysicsPort3D> {
  const made = await createPhysicsPort3D({
    character: { position: { x: 0, y: STAND, z: 0 }, radius: RADIUS, halfHeight: HALF, offset: { x: 0, y: 0, z: 0 } },
    statics,
    solver: { hz: 120, gravityY: -19.62 },
    controller: { offsetSkin: SKIN, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: false },
    ...extra,
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return made.port;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('how far a character moves along a line', () => {
  it('stops at a wall in front, and passes along a floor and a wall it rests against', async () => {
    // A wall whose face is 2 m ahead (z = −2), and one beside it at the skin's distance.
    const port = await portOf([FLOOR, box('ahead', { x: 0, y: 2, z: -2.5 }, { x: 4, y: 2, z: 0.5 }), box('beside', { x: RADIUS + SKIN + 0.5, y: 2, z: 2 }, { x: 0.5, y: 2, z: 3 })]);
    const at = { x: 0, y: STAND, z: 0 };
    expect(port.characterSweep(at, { x: 0, y: 0, z: -1 })).toBe(1);
    // The capsule's front meets the face after 2 − radius (the cast's inset more).
    expect(port.characterSweep(at, { x: 0, y: 0, z: -4 }) * 4).toBeCloseTo(2 - RADIUS, 1);
    expect(port.characterSweep(at, { x: 0, y: 0, z: 4 })).toBe(1);
    expect(port.characterSweep(at, { x: 1, y: 0, z: 0 })).toBeLessThan(0.05);
    expect(port.characterSweep(at, { x: 0, y: 0, z: 0 })).toBe(1);
    port.dispose();
  });

  it('meets a ceiling above and nothing behind it', async () => {
    const port = await portOf([FLOOR, box('ceiling', { x: 0, y: 3.5, z: 0 }, { x: 1, y: 0.5, z: 1 })]);
    const at = { x: 0, y: STAND, z: 0 };
    // The top of its head (2 × (radius + half) + skin) rises to the ceiling's underside at 3.
    expect(port.characterSweep(at, { x: 0, y: 4, z: 0 }) * 4).toBeCloseTo(3 - (2 * (RADIUS + HALF) + SKIN), 1);
    expect(port.characterSweep({ x: 3, y: STAND, z: 0 }, { x: 0, y: 4, z: 0 })).toBe(1);
    port.dispose();
  });

  it('a one-way platform and another character are never in the way', async () => {
    const port = await portOf([FLOOR, box('plank', { x: 0, y: 2.5, z: 0 }, { x: 2, y: 0.1, z: 2 }, { oneWay: true })]);
    port.addCharacter!({ id: 'p2', position: { x: 0, y: STAND, z: -1.5 }, radius: RADIUS, halfHeight: HALF, offset: { x: 0, y: 0, z: 0 } });
    expect(port.characterSweep({ x: 0, y: STAND, z: 0 }, { x: 0, y: 3, z: 0 })).toBe(1);
    expect(port.characterSweep({ x: 0, y: STAND, z: 0 }, { x: 0, y: 0, z: -3 })).toBe(1);
    expect(port.characterSweep({ x: 0, y: STAND, z: -1.5 }, { x: 0, y: 0, z: 3 }, 'p2')).toBe(1);
    port.dispose();
  });

  it('over bumpy ground it stops where it does on a mesh of the same ground', async () => {
    const N = 24;
    const CELL = 0.5;
    const n = N + 1;
    const heights = new Float32Array(n * n);
    for (let i = 0; i <= N; i++) for (let k = 0; k <= N; k++) heights[i * n + k] = (1.5 * Math.sin(i * 0.9) + 1.2 * Math.cos(k * 1.3) + ((i * 7 + k * 3) % 5) * 0.2) * CELL;
    const vertices: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i <= N; i++) for (let k = 0; k <= N; k++) vertices.push(i * CELL, heights[i * n + k]!, k * CELL);
    for (let i = 0; i < N; i++) for (let k = 0; k < N; k++) {
      const a = i * n + k;
      indices.push(a, a + 1, a + n, a + n, a + 1, a + n + 1);
    }
    const ground = (shape: StaticColliderSpec3D['shape']): StaticColliderSpec3D => ({ entityId: 'ground', shape, position: { x: -6, y: 0, z: -6 }, rotation: IDENTITY });
    const [field, mesh] = await Promise.all([
      portOf([ground({ type: 'heightfield', cellsX: N, cellsZ: N, cellX: CELL, cellZ: CELL, heights })]),
      portOf([ground({ type: 'mesh', vertices, indices, oriented: true })]),
    ]) as [RapierPhysicsPort3D, RapierPhysicsPort3D];
    let seed = 11;
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let met = 0;
    for (let t = 0; t < 200; t++) {
      const from = { x: (rnd() - 0.5) * 6, y: 3.2, z: (rnd() - 0.5) * 6 };
      const delta = { x: (rnd() - 0.5) * 6, y: -(1.5 + rnd() * 2), z: (rnd() - 0.5) * 6 };
      const length = Math.hypot(delta.x, delta.y, delta.z);
      const want = mesh.characterSweep(from, delta) * length;
      const got = field.characterSweep(from, delta) * length;
      if (want < length) met++;
      // A graze (a contact under a centimetre deep) may be seen by one and not the other.
      if (Math.abs(got - want) > 0.03) {
        const past = mesh.characterSweep({ x: from.x, y: from.y + 0.01, z: from.z }, delta) * length;
        expect(Math.abs(got - past), JSON.stringify({ from, delta, want, got })).toBeLessThan(0.1);
      }
    }
    expect(met).toBeGreaterThan(100);
    field.dispose();
    mesh.dispose();
  });
});

describe('whether a character fits somewhere', () => {
  it('looks only at what is near, however much the world holds, and says the same', async () => {
    const far: StaticColliderSpec3D[] = [];
    for (let i = 0; i < 40; i++) for (let k = 0; k < 40; k++) far.push(box(`far-${i}-${k}`, { x: 40 + i * 2, y: 0.5, z: k * 2 }, { x: 0.5, y: 0.5, z: 0.5 }));
    const port = await portOf([FLOOR, box('crate', { x: 3, y: 0.5, z: 0 }, { x: 0.5, y: 0.5, z: 0.5 }), ...far]);
    const contacts = vi.spyOn(RAPIER.Collider.prototype, 'contactShape');
    const rays = vi.spyOn(RAPIER.Collider.prototype, 'castRayAndGetNormal');
    expect(port.characterClearance({ x: 0, y: STAND, z: 0 })).toMatchObject({ ok: true, supportNormal: { y: 1 } });
    expect(port.characterClearance({ x: 3, y: STAND, z: 0 })).toMatchObject({ ok: false, reason: 'blocked' });
    expect(port.characterClearance({ x: 3, y: 1 + STAND, z: 0 })).toMatchObject({ ok: true });
    expect(port.characterClearance({ x: -30, y: STAND, z: 0 })).toMatchObject({ ok: false, reason: 'no_support' });
    expect(contacts.mock.calls.length + rays.mock.calls.length).toBeLessThan(10);
    port.dispose();
  });
});

describe('a character that its hands hold', () => {
  /** Moves of a second along x, 4 cm over the floor, after one that stood there; where they end. */
  async function along(held: boolean): Promise<{ heights: number[]; x: number }> {
    const port = await portOf([FLOOR, box('wall', { x: 2.5, y: 2, z: 0 }, { x: 0.5, y: 2, z: 4 })], { controller: { offsetSkin: SKIN, groundSnap: 0.3, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.25 } });
    port.stageCharacterMove({ x: 0, y: -0.001, z: 0 });
    port.step();
    port.stageCharacterMove({ x: 0, y: 0.04, z: 0 }, undefined, held);
    let last = port.step();
    const heights: number[] = [];
    for (let i = 0; i < 120; i += 1) {
      port.stageCharacterMove({ x: 2.4 / 120, y: 0, z: 0 }, undefined, held);
      last = port.step();
      heights.push(last.position.y);
    }
    port.dispose();
    return { heights, x: last.position.x };
  }

  it('is not drawn down to a floor close under it, and a wall still stops it', async () => {
    const held = await along(true);
    for (const y of held.heights) expect(y).toBeCloseTo(STAND + 0.04, 3);
    // The wall's face is at x = 2.
    expect(held.x).toBeCloseTo(2 - RADIUS - SKIN, 2);
    const walks = await along(false);
    expect(Math.max(...walks.heights)).toBeLessThan(STAND + 0.002);
  });
});
