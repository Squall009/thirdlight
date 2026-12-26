/**
 * What is solid in the real Rapier world, as those who read a level's floors
 * from it learn of it: every body whole and where it is now, and word of each
 * that came, went or moved, and of no other.
 */
import { describe, expect, it } from 'vitest';

import type { ColliderShape3D, KinematicPose3D, PhysicsInitConfig3D, PhysicsPort3D, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const HZ = 60;
const LEVEL = { x: 0, y: 0, z: 0, w: 1 };
const box = (entityId: string, at: [number, number, number], half: [number, number, number], more: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId, shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, position: { x: at[0], y: at[1], z: at[2] }, rotation: LEVEL, ...more,
});
const FLOOR = box('floor', [0, -0.5, 0], [20, 0.5, 20]);
const LOOSE: StaticColliderSpec3D['dynamic'] = { mass: 10, density: 100, friction: 0.5, bounce: 0, drag: 0.05, spinDrag: 0.5, gravityScale: 1, turn: 'free', asleep: false, impactSpeed: 1, buoyancy: 1, fluidDrag: 1 };
const lift = (y: number, turn = 0): KinematicPose3D => ({ entityId: 'lift', position: { x: 5, y, z: 0 }, rotation: { x: 0, y: Math.sin(turn / 2), z: 0, w: Math.cos(turn / 2) } });

async function world(statics: StaticColliderSpec3D[]): Promise<{ port: PhysicsPort3D; step(n?: number, poses?: KinematicPose3D[]): string[] }> {
  const config: PhysicsInitConfig3D = {
    character: { position: { x: -10, y: 0.91, z: -10 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics,
    solver: { hz: HZ, gravityY: -19.62 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.35 },
  };
  const made = await createPhysicsPort3D(config);
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  const { port } = made;
  const heard: string[] = [];
  port.solids!.watch((id) => heard.push(id));
  return {
    port,
    /** Steps the world, movers posed before each; gives who was told of. */
    step(n = 1, poses = []) {
      for (let i = 0; i < n; i += 1) {
        if (poses.length > 0) port.setKinematicPoses!(poses);
        port.stageCharacterMove({ x: 0, y: -0.01, z: 0 });
        port.step();
        port.bodies!.afterStep(() => undefined);
      }
      return heard.splice(0).sort();
    },
  };
}

describe('what is solid', () => {
  it('is every body with its whole shape, and nobody who is walked through', async () => {
    const mesh: Extract<ColliderShape3D, { type: 'mesh' }> = { type: 'mesh', vertices: [0, 0, 0, 4, 0, 0, 0, 0, 4, 4, 1, 4], indices: [0, 2, 1, 1, 2, 3], oriented: true };
    const heights = Array.from({ length: 9 }, (_, i) => i / 4);
    const field: Extract<ColliderShape3D, { type: 'heightfield' }> = { type: 'heightfield', cellsX: 2, cellsZ: 2, cellX: 3, cellZ: 3, heights };
    const { port } = await world([FLOOR, { ...FLOOR, entityId: 'rocks', shape: mesh }, { ...FLOOR, entityId: 'hills', shape: { type: 'compound', parts: [{ shape: field, position: { x: 1, y: 0, z: 0 }, rotation: LEVEL }] } }, box('steep', [9, 0, 9], [1, 1, 1], { maxSlope: 0.4, oneWay: true }), box('person', [3, 0.9, 0], [0.3, 0.9, 0.3], { kinematic: true, yields: true }), box('stand-in', [3, 0.9, 3], [0.3, 0.9, 0.3], { among: true })]);
    port.step();
    const solids = port.solids!;
    expect([...solids.ids()].sort()).toEqual(['floor', 'hills', 'person', 'rocks', 'stand-in', 'steep']);
    expect(solids.of('floor')).toEqual(FLOOR);
    const rocks = solids.of('rocks')!.shape as Extract<ColliderShape3D, { type: 'mesh' }>;
    // The world may number its points its own way: the corners of its triangles are those given.
    const corners = (m: typeof rocks): string[] => [...m.indices].map((i) => [0, 1, 2].map((k) => m.vertices[i * 3 + k]).join(' ')).sort();
    expect(corners(rocks)).toEqual(corners(mesh));
    expect(rocks.oriented).toBe(true);
    const hills = solids.of('hills')!.shape as Extract<ColliderShape3D, { type: 'compound' }>;
    expect([...(hills.parts[0]!.shape as typeof field).heights]).toEqual(heights);
    expect(hills.parts[0]!.position.x).toBe(1);
    expect(solids.of('steep')).toMatchObject({ maxSlope: 0.4, oneWay: true });
    expect([solids.of('person'), solids.of('stand-in'), solids.of('nobody'), solids.at('person')]).toEqual([null, null, null, null]);
    expect(solids.at('steep')).toMatchObject({ position: { x: 9, y: 0, z: 9 }, rotation: LEVEL });
  });

  it('tells of what comes and goes', async () => {
    const { port, step } = await world([FLOOR]);
    expect(step(3)).toEqual([]);
    port.addStaticColliders!([box('wall', [2, 1, 0], [0.1, 1, 2]), box('gate', [4, 1, 0], [0.1, 1, 2])]);
    expect(step()).toEqual(['gate', 'wall']);
    port.removeStaticColliders!(['wall']);
    expect(port.solids!.of('wall')).toBeNull();
    expect(step(3)).toEqual(['wall']);
    port.solids!.watch(null);
    port.removeStaticColliders!(['gate']);
    expect(step()).toEqual([]);
  });

  it('tells of a mover in the steps it moves in, however slowly, and where it is', async () => {
    const { port, step } = await world([FLOOR, box('lift', [5, 1, 0], [1, 0.1, 1], { kinematic: true })]);
    expect(step(5, [lift(1)])).toEqual([]);
    expect(step(1, [lift(1.5)])).toEqual(['lift']);
    expect(port.solids!.of('lift')!.position.y).toBeCloseTo(1.5, 5);
    expect(port.solids!.at('lift')!.position.y).toBeCloseTo(1.5, 5);
    expect(step(5, [lift(1.5)])).toEqual([]);
    expect(step(1, [lift(1.5, 0.01)])).toEqual(['lift']);
    // A tenth of a millimetre a step: word of it each millimetre.
    let told = 0;
    for (let i = 1; i <= 100; i += 1) told += step(1, [lift(1.5 + i * 1e-4, 0.01)]).length;
    expect(told).toBeGreaterThanOrEqual(8);
    expect(told).toBeLessThanOrEqual(10);
  });

  it('says nothing of a person who walks about', async () => {
    const { step } = await world([FLOOR, box('lift', [5, 1, 0], [0.3, 0.9, 0.3], { kinematic: true, yields: true })]);
    for (let i = 0; i < 5; i += 1) expect(step(1, [lift(1 + i)])).toEqual([]);
  });

  it('tells of a crate while it falls and rolls, not once it lies still, and again when it is taken out of the world', async () => {
    const { port, step } = await world([FLOOR, box('crate', [0, 3, 0], [0.25, 0.25, 0.25], { dynamic: LOOSE })]);
    expect(new Set(step(20))).toEqual(new Set(['crate']));
    step(400);
    expect(step(10)).toEqual([]);
    expect(port.solids!.of('crate')!.position.y).toBeCloseTo(0.25, 1);
    port.bodies!.suspend('crate', true);
    expect(step()).toEqual(['crate']);
    expect(port.solids!.of('crate')).toBeNull();
    port.bodies!.suspend('crate', false);
    expect(step()).toContain('crate');
    expect(port.solids!.of('crate')).not.toBeNull();
  });

  it('tells of all that can have moved when a run starts again', async () => {
    const { port, step } = await world([FLOOR, box('lift', [5, 1, 0], [1, 0.1, 1], { kinematic: true }), box('crate', [0, 3, 0], [0.25, 0.25, 0.25], { dynamic: LOOSE })]);
    step(500, [lift(2)]);
    port.restartWorld!();
    expect(new Set(step(0))).toEqual(new Set(['crate', 'lift']));
    expect(port.solids!.of('lift')!.position.y).toBeCloseTo(1, 5);
    expect(port.solids!.of('crate')!.position.y).toBeCloseTo(3, 5);
  });
});
