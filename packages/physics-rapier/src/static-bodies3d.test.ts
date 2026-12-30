/**
 * Static bodies that change while the real Rapier world runs: some taken out
 * and others put in as one change, the world never seen without either, and
 * several bodies that are pieces of one thing of the game.
 */
import { World } from '@dimforge/rapier3d-compat';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PhysicsInitConfig3D, StaticColliderSpec3D } from '@thirdlight/runtime';

import { ColliderInfos } from './collider-infos';
import { createPhysicsPort3D, type RapierPhysicsPort3D } from './index';
import { OneWaySweeps } from './oneway3d';

const LEVEL = { x: 0, y: 0, z: 0, w: 1 };
const DOWN = { x: 0, y: -1, z: 0 };
const box = (entityId: string, at: [number, number, number], half: [number, number, number], more: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId, shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, position: { x: at[0], y: at[1], z: at[2] }, rotation: LEVEL, ...more,
});
/** A piece of ground 4 m a side with its top at `top`, west (−1) or east (0) of x 0. */
const piece = (side: -1 | 0, top: number): StaticColliderSpec3D => box(`ground/${side}`, [side * 4 + 2, top - 0.5, 0], [2, 0.5, 4], { partOf: 'ground' });

async function world(statics: StaticColliderSpec3D[], more: Partial<PhysicsInitConfig3D> = {}): Promise<RapierPhysicsPort3D> {
  const made = await createPhysicsPort3D({
    character: { position: { x: -1, y: 0.91, z: 0 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics,
    solver: { hz: 60, gravityY: -19.62 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.35 },
    ...more,
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return made.port;
}

/** The ground's height and whose it is under (x, 0). */
const under = (port: RapierPhysicsPort3D, x: number): [string, number] | null => {
  const hit = port.raycast({ x, y: 5, z: 0.3 }, DOWN, 20);
  return hit === null ? null : [hit.entityId, Math.round((5 - hit.distance) * 1e4) / 1e4];
};

afterEach(() => vi.restoreAllMocks());

describe('static bodies replaced while the world runs', () => {
  it('changes in one update of the world, however many bodies go and come, and whoever stands on one stands on', async () => {
    const port = await world([piece(-1, 0), piece(0, 0), box('wall', [0, 1, -3], [4, 1, 0.2])]);
    const walk = (): { grounded: boolean; on: string | null; y: number } => {
      port.stageCharacterMove({ x: 0, y: -0.02, z: 0 });
      const r = port.step();
      return { grounded: r.grounded, on: r.groundEntityId ?? null, y: r.position.y };
    };
    for (let i = 0; i < 10; i += 1) walk();
    const stood = walk();
    expect(stood).toMatchObject({ grounded: true, on: 'ground' });
    const updates = vi.spyOn(World.prototype, 'step');
    // Both pieces made again, the wall gone, a post instead.
    port.replaceStaticColliders(['ground/-1', 'ground/0', 'wall'], [piece(-1, 0), piece(0, -1), box('post', [3, 1, 3], [0.2, 1, 0.2])]);
    expect(updates).toHaveBeenCalledTimes(1);
    expect([under(port, -1), under(port, 1)]).toEqual([['ground', 0], ['ground', -1]]);
    expect(port.overlap({ type: 'box', hx: 4, hy: 4, hz: 4 }, { x: 0, y: 0, z: 0 })).toEqual(['ground', 'post']);
    expect(port.diagnostics()).toMatchObject({ worldBodyCount: 3 });
    for (let i = 0; i < 5; i += 1) {
      const now = walk();
      expect(now).toMatchObject({ grounded: true, on: 'ground' });
      expect(now.y).toBeCloseTo(stood.y, 4);
    }
    port.dispose();
  });

  it('one that comes or goes makes nothing go through all the others', async () => {
    const port = await world([piece(-1, 0), piece(0, 0)]);
    const listed = vi.spyOn(OneWaySweeps.prototype, 'relist');
    const through = [vi.spyOn(ColliderInfos.prototype, 'values'), vi.spyOn(ColliderInfos.prototype, 'entries'), vi.spyOn(ColliderInfos.prototype, Symbol.iterator)];
    port.addStaticColliders([box('post', [3, 1, 3], [0.2, 1, 0.2])]);
    port.removeStaticColliders(['post']);
    expect(listed).not.toHaveBeenCalled();
    for (const t of through) expect(t).not.toHaveBeenCalled();
    // One that a sweep may leave out is listed as it comes, and let go of as it goes.
    port.addStaticColliders([box('platform', [3, 1, 3], [0.2, 0.1, 0.2], { oneWay: true })]);
    port.removeStaticColliders(['platform']);
    expect(listed).toHaveBeenCalledTimes(2);
    port.dispose();
  });

  it('refused, it leaves everything as it was', async () => {
    const port = await world([piece(-1, 0), piece(0, 0)]);
    const heard: string[] = [];
    port.solids!.watch((id) => heard.push(id));
    const flat: StaticColliderSpec3D = { entityId: 'flat', shape: { type: 'convex', points: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1] }, position: { x: 0, y: 0, z: 0 }, rotation: LEVEL };
    for (const [specs, why] of [
      [[piece(-1, -1), flat], /volume/],
      // One that stays, and one twice.
      [[piece(-1, -1), piece(0, -1)], /"ground\/0" already exists/],
      [[piece(-1, -1), piece(-1, -2)], /"ground\/-1" already exists/],
      [[{ ...piece(-1, -1), partOf: '' }], /partOf/],
      [[{ ...piece(-1, -1), partOf: 7 as never }], /partOf/],
    ] as const) {
      expect(() => port.replaceStaticColliders(['ground/-1'], specs)).toThrow(why);
      expect([under(port, -1), under(port, 1)]).toEqual([['ground', 0], ['ground', 0]]);
      expect([...port.solids!.ids()].sort()).toEqual(['ground/-1', 'ground/0']);
    }
    expect(heard).toEqual([]);
    expect(port.diagnostics()).toMatchObject({ worldBodyCount: 2 });
    port.dispose();
  });

  it('names a piece by what it is a piece of to whatever meets it, and by its own id to who reads the bodies, over a run\'s start too', async () => {
    const port = await world([piece(-1, 0), piece(0, 0)]);
    const heard: string[] = [];
    port.solids!.watch((id) => heard.push(id));
    port.replaceStaticColliders(['ground/0'], [piece(0, 0.25)]);
    expect(heard).toEqual(['ground/0']);
    const seen: string[] = [];
    expect(port.castSphere({ x: 1, y: 5, z: 0 }, DOWN, 0.2, 20, { accept: (id) => seen.push(id) > 0 })).toMatchObject({ entityId: 'ground' });
    expect(new Set(seen)).toEqual(new Set(['ground']));
    port.restartWorld();
    expect([under(port, -1), under(port, 1)]).toEqual([['ground', 0], ['ground', 0.25]]);
    expect(port.solids!.of('ground/0')).toMatchObject({ entityId: 'ground/0', partOf: 'ground', position: { x: 2, y: -0.25, z: 0 } });
    // A piece goes alone.
    port.removeStaticColliders(['ground/0']);
    expect([under(port, -1), under(port, 1)]).toEqual([['ground', 0], null]);
    port.dispose();
  });

  it('waits for the run\'s start in a world made for one', async () => {
    const port = await world([piece(-1, 0), piece(0, 0)], { buildAtRunStart: true });
    const updates = vi.spyOn(World.prototype, 'step');
    port.replaceStaticColliders(['ground/-1', 'ground/0'], [piece(-1, -1)]);
    expect(updates).not.toHaveBeenCalled();
    port.restartWorld();
    expect([under(port, -1), under(port, 1)]).toEqual([['ground', -1], null]);
    port.dispose();
  });
});
