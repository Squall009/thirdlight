/**
 * Loose objects and people in a landscape that is loaded round the player (the running game of fluid-kit.ts, its ring
 * of solid ground 16 m round the player): what stands where no ground is loaded waits there, in the air or on a heap,
 * and goes on as it was once a player comes; when they leave it waits again, exactly where it lay. A heap is held and
 * let go as one, so it never falls into itself. What each step asks of the landscape goes by what moves near the
 * player, not by how much lies about in the level.
 */
import { VoxelWorldHost } from '@thirdlight/runtime';
import { describe, expect, it, vi } from 'vitest';
import { fluidGames, STAND_Y, T, type Any, type Game } from './fluid-kit';

const game = fluidGames('loose-ground');

const HALF = 0.3;
const crate = (id: string, at: number[], body: Any = {}): Any => ({ id, components: { transform: T(at), collider: { shape: { type: 'box', hx: HALF, hy: HALF, hz: HALF } }, physicsBody: { mass: 40, ...body } } });
/** Crates on each other, each let down 1 cm above where it will lie. */
const heap = (id: string, x: number, z: number, n: number): Any[] => Array.from({ length: n }, (_, i) => crate(`${id}-${i}`, [x, HALF + i * 2 * HALF + (i + 1) * 0.01, z]));
/** Where the player starts: the lake and the river are loaded from there too, nothing east of x = 16 m is solid. */
const HOME = [-14, STAND_Y, 24];
/** The player is put somewhere. */
const goes = (g: Game, x: number, z: number): Promise<unknown> => g.inStep((ctx) => ctx.character.place([x, STAND_Y, z]));
const at = (g: Game, id: string): Promise<{ position: number[]; rotation: number[] }> => g.inStep((ctx) => structuredClone(ctx.world.transform(id, { space: 'world' })));
const waits = (g: Game, ids: string[]): Promise<boolean[]> => g.inStep((ctx) => ids.map((id) => ctx.physics.isSuspended(id)));
/** Steps until `yes` (the ground comes in from disk in its own time). */
async function until(g: Game, yes: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (await yes()) return;
    await g.steps(4);
  }
  throw new Error('it never came to that');
}
/** Steps until all the ground that is loaded from where the player is has come in. */
const rests = (g: Game): Promise<void> =>
  until(g, async () => {
    await new Promise((r) => setTimeout(r, 5));
    const d = g.rt.getDiagnostics();
    const { stream, pool } = (d.ok ? d.diagnostics.voxelWorlds?.[0] : undefined) as Any;
    return stream.reading + stream.decoding + stream.deriving + pool.queued + pool.inFlight === 0;
  });

describe('in a landscape that is loaded round the player', () => {
  it('a heap far away waits as it was put, stands when the player comes, and waits where it lies when they leave', { timeout: 120_000 }, async () => {
    // Across the border of two of the world's chunks (at x = 16 m).
    const things = [...heap('heap', 16.1, 24, 5), crate('up', [17.4, 4, 26])];
    const ids = things.map((t) => t.id);
    const g = await game(HOME, {}, undefined, things);
    try {
      await g.ready();
      await g.steps(30);
      expect(await waits(g, ids)).toEqual(ids.map(() => true));
      for (const t of things) expect((await at(g, t.id)).position).toEqual(t.components.transform.position);

      await goes(g, 8, 26);
      await until(g, async () => (await waits(g, ids)).every((w) => !w));
      // Ground that comes in beside what lies there wakes it.
      await rests(g);
      await g.steps(120);
      const lay: Any[] = [];
      for (const id of ids) lay.push(await at(g, id));
      lay.slice(0, 5).forEach((t, i) => {
        expect(Math.hypot(t.position[0] - 16.1, t.position[2] - 24)).toBeLessThan(0.01);
        expect(t.position[1]).toBeCloseTo(HALF + i * 2 * HALF, 1);
      });
      expect(lay[5].position[1]).toBeCloseTo(HALF, 1);
      expect(await g.inStep((ctx) => ids.every((id) => ctx.body.get(id).asleep))).toBe(true);

      await goes(g, HOME[0]!, HOME[2]!);
      await until(g, async () => (await waits(g, ids)).every((w) => w));
      await g.steps(60);
      for (let i = 0; i < ids.length; i += 1) expect(await at(g, ids[i]!)).toEqual(lay[i]);
      await goes(g, 8, 26);
      await until(g, async () => (await waits(g, ids)).every((w) => !w));
      await g.steps(60);
      for (let i = 0; i < ids.length; i += 1) (await at(g, ids[i]!)).position.forEach((x, k) => expect(Math.abs(x - lay[i].position[k])).toBeLessThan(0.002));
    } finally {
      g.dispose();
    }
  });

  it('what slides out of the loaded ground is held there with its speed, and slides on when the player follows', { timeout: 120_000 }, async () => {
    const g = await game(HOME, {}, undefined, [crate('sled', [-10, 0.31, 24], { friction: 0, drag: 0, turn: 'fixed' })]);
    try {
      await g.ready();
      await until(g, async () => !(await waits(g, ['sled']))[0]);
      await rests(g);
      await g.inStep((ctx) => ctx.body.setVelocity('sled', [5, 0, 0]));
      await until(g, async () => (await waits(g, ['sled']))[0]!);
      const held = (await at(g, 'sled')).position;
      expect(held[0]).toBeGreaterThan(10);
      expect(held[1]).toBeCloseTo(HALF, 1);
      await g.steps(60);
      expect((await at(g, 'sled')).position).toEqual(held);
      expect((await g.inStep((ctx) => ctx.body.get('sled').velocity as number[]))[0]).toBeCloseTo(5, 1);
      await goes(g, held[0]!, 27);
      await until(g, async () => !(await waits(g, ['sled']))[0]);
      await g.steps(30);
      const on = (await at(g, 'sled')).position;
      expect(on[0]! - held[0]!).toBeGreaterThan(2);
      expect(on[1]).toBeCloseTo(HALF, 1);
    } finally {
      g.dispose();
    }
  });

  it('asks the landscape about what moves and what is near, not about everything that lies about', { timeout: 120_000 }, async () => {
    const asked = vi.spyOn(VoxelWorldHost.prototype, 'collisionReadyAt');
    const perStep = async (things: Any[]): Promise<number> => {
      const g = await game(HOME, {}, undefined, things);
      try {
        await g.ready();
        await rests(g);
        await g.steps(240);
        asked.mockClear();
        await g.steps(120);
        return asked.mock.calls.length / 120;
      } finally {
        g.dispose();
      }
    };
    try {
      const person = (i: number): Any => ({ id: `person-${i}`, components: { transform: T([200 + (i % 10), 0.9, Math.floor(i / 10)]), characterBody: {} } });
      const alone = await perStep([]);
      const far = await perStep([...Array.from({ length: 60 }, (_, i) => heap(`far-${i}`, 100 + (i % 10), Math.floor(i / 10), 5)).flat(), ...Array.from({ length: 100 }, (_, i) => person(i))]);
      const near = await perStep(heap('near', -10, 24, 5));
      // 300 crates and 100 people out there ask nothing at all; 5 crates that lie still beside the player do so now and then, each at five places.
      expect(far).toBe(alone);
      expect(near - alone).toBeGreaterThan(0);
      expect(near - alone).toBeLessThan(0.3 * 5 * 5);
    } finally {
      asked.mockRestore();
    }
  });
});
