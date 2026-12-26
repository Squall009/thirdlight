/**
 * Who is told to go into a fluid and to come out of it, on a lake whose
 * surface lies at 0 m, for the objects followed after a step (characters,
 * movers) and for the loose bodies the physics port asks about before it:
 * one that is now the one and now the other goes in once and comes out once.
 */
import { describe, expect, it } from 'vitest';

import { RuntimeWater } from './runtime-water';

const WATER = 7;

/** A lake over all of the world, and objects standing where `at` says. */
function lake(at: Record<string, readonly [number, number, number]>) {
  const loose = new Set<string>();
  const waves = { height: 0 };
  let step = 0;
  const water = new RuntimeWater({
    liquidAt: () => ({ material: WATER, surface: 0, bed: -10, flow: [0, 0, 0] }) as never,
    wavesOf: () => ({}) as never,
    densityOf: () => 1000,
    wavesAt: () => ({ height: waves.height, dx: 0, dz: 0, nx: 0, ny: 1, nz: 0 }),
    positionOf: (id) => at[id],
    velocityOf: () => [0, -2, 0],
    loose: (id) => loose.has(id),
  });
  return {
    water,
    /** The surface's height over the lake's level now. */
    waves,
    /** A step: the loose bodies are looked at before its physics, everybody followed after it; what happened in it. */
    go(): string[] {
      step += 1;
      for (const id of loose) {
        const [x, y, z] = at[id]!;
        water.seen(id, water.at(x, y, z), waves.height, x, y, z, () => -2, step);
      }
      water.step(step);
      return water.events().map((e) => `${e.entity} ${e.type}`);
    },
    /** It is a loose body from now on, or no longer. */
    becomes(id: string, body: boolean): void {
      if (body) loose.add(id);
      else {
        loose.delete(id);
        water.ashore(id);
      }
    },
  };
}

describe('what goes into a fluid', () => {
  it('a loose body that something else moves for a while is told of once, going in and coming out', () => {
    const at: Record<string, readonly [number, number, number]> = { crate: [0, 2, 0] };
    const g = lake(at);
    g.water.track('crate', 0);
    g.becomes('crate', true);
    expect(g.go()).toEqual([]);
    at.crate = [0, -1, 0];
    expect(g.go()).toEqual(['crate fluidEnter']);
    // A timeline takes it along under water and lets go of it there.
    g.becomes('crate', false);
    expect(g.go()).toEqual([]);
    expect([...g.water.insideNow()]).toEqual([['crate', WATER]]);
    g.becomes('crate', true);
    expect(g.go()).toEqual([]);
    // As a loose body it is no longer among those followed.
    expect([...g.water.insideNow()]).toEqual([]);
    g.becomes('crate', false);
    at.crate = [0, 3, 0];
    expect(g.go()).toEqual(['crate fluidLeave']);
    expect(g.go()).toEqual([]);
  });

  it('a loose body rides the waves and stays in; one that keeps its height is told of neither', () => {
    const at: Record<string, readonly [number, number, number]> = { raft: [0, -0.2, 0], swimmer: [0, -0.2, 0] };
    const g = lake(at);
    g.water.track('swimmer', 0);
    g.becomes('raft', true);
    expect(g.go()).toEqual(['raft fluidEnter', 'swimmer fluidEnter']);
    for (const height of [0.6, -0.6, 0.3]) {
      g.waves.height = height;
      at.raft = [0, height - 0.2, 0];
      expect(g.go()).toEqual([]);
    }
    // Thrown out of the water it leaves it, whatever the height of the wave.
    at.raft = [0, 0.5, 0];
    expect(g.go()).toEqual(['raft fluidLeave']);
  });

  it('one that nobody follows any more is in no fluid, and goes in anew', () => {
    const at: Record<string, readonly [number, number, number]> = { crate: [0, -1, 0] };
    const g = lake(at);
    g.becomes('crate', true);
    expect(g.go()).toEqual(['crate fluidEnter']);
    g.becomes('crate', false);
    expect(g.go()).toEqual([]);
    g.becomes('crate', true);
    expect(g.go()).toEqual(['crate fluidEnter']);
  });
});
