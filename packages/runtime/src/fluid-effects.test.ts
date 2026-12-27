/**
 * The wakes behind what moves through a fluid: who leaves one, how often,
 * and how many of the loose bodies at once.
 */
import { describe, expect, it } from 'vitest';

import { FluidEffects, WAKE_INTERVAL_S, WAKE_MAX_ADRIFT, type FluidEffectRequest } from './fluid-effects';

const HZ = 60;
/** Puffs of one that moves for so many seconds: at once, and then at intervals. */
const puffsIn = (seconds: number): number => 1 + seconds / WAKE_INTERVAL_S;

interface Thing {
  readonly at: readonly [number, number, number];
  readonly speed?: readonly [number, number, number];
  readonly depth?: number;
}

/** A stream along +x (m/s) with things in it, those a script or a player moves and loose bodies; the camera at the origin. */
function stream(flow: number, things: { readonly followed?: Record<string, Thing>; readonly loose?: Record<string, Thing> }, cameras: readonly (readonly number[])[] = [[0, 0, 0]]) {
  const { followed = {}, loose = {} } = things;
  const of = (id: string): Thing | undefined => followed[id] ?? loose[id];
  const effects = new FluidEffects({
    events: () => [],
    inside: () => new Map(Object.keys(followed).map((id) => [id, 1])),
    adrift: () => Object.entries(loose).map(([id, t]) => ({ id, surfaceY: 0, depth: t.depth ?? 0.1, flow: [flow, 0, 0] })),
    positionOf: (id) => of(id)?.at,
    velocityOf: (id) => of(id)?.speed ?? [0, 0, 0],
    at: (x, _y, z) => ({ surfaceY: 0, depth: Object.values(followed).find((t) => t.at[0] === x && t.at[2] === z)?.depth ?? 0.1, flow: [flow, 0, 0] }) as never,
    cameras: () => cameras,
    fallsIn: () => [],
  });
  const puffs: FluidEffectRequest[] = [];
  return {
    puffs,
    run(seconds: number): readonly FluidEffectRequest[] {
      puffs.length = 0;
      for (let i = 0; i < Math.round(seconds * HZ); i += 1) effects.step(HZ, (r) => puffs.push(r));
      return puffs;
    },
  };
}

describe('wakes', () => {
  it('trail what moves through the water, a player and a crate alike, and nothing that goes with it', () => {
    const s = stream(2, {
      followed: { swims: { at: [0, 0, 5], speed: [0, 0, 2] }, drifts: { at: [0, 0, 6], speed: [2, 0, 0] } },
      loose: { held: { at: [0, 0, 7] }, carried: { at: [0, 0, 8], speed: [1.9, 0, 0] }, sunk: { at: [0, 0, 9], depth: 3 } },
    });
    const z = s.run(2).map((p) => Math.round(p.position[2]!));
    expect(z.filter((v) => v === 5)).toHaveLength(puffsIn(2));
    // One the stream runs past: its wake is on the side the water goes to.
    expect(z.filter((v) => v === 7)).toHaveLength(puffsIn(2));
    expect(s.puffs.find((p) => p.position[2] === 7)!.position[0]).toBeGreaterThan(0.2);
    expect(z).toHaveLength(2 * puffsIn(2));
  });

  it('begin at once when something begins to move, again after it stood still', () => {
    const crate: Record<string, Thing> = { crate: { at: [0, 0, 5] } };
    const s = stream(0, { loose: crate });
    expect(s.run(1)).toHaveLength(0);
    for (let i = 0; i < 2; i += 1) {
      crate['crate'] = { at: [0, 0, 5], speed: [1, 0, 0] };
      expect(s.run(1 / HZ)).toHaveLength(1);
      expect(s.run(WAKE_INTERVAL_S / 2)).toHaveLength(0);
      crate['crate'] = { at: [0, 0, 5] };
      expect(s.run(1 / HZ)).toHaveLength(0);
    }
  });

  it('come from the loose bodies nearest to the camera only, and from every player', () => {
    const many = (from: number, n: number): Record<string, Thing> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`o${from + i}`, { at: [0, 0, from + i], speed: [1, 0, 0] } as Thing]));
    const s = stream(0, { followed: many(500, 20), loose: many(1, 60) });
    const puffs = s.run(1);
    const from = [...new Set(puffs.map((p) => p.position[2]!))].sort((a, b) => a - b);
    expect(from.filter((z) => z < 500)).toEqual(Array.from({ length: WAKE_MAX_ADRIFT }, (_, i) => i + 1));
    expect(from.filter((z) => z >= 500)).toHaveLength(20);
    expect(puffs).toHaveLength((WAKE_MAX_ADRIFT + 20) * puffsIn(1));
  });

  it('with a camera for each player, come from the loose bodies nearest to either', () => {
    const many: Record<string, Thing> = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`o${i}`, { at: [0, 0, i], speed: [1, 0, 0] } as Thing]));
    const s = stream(0, { loose: many }, [[0, 0, 0], [0, 0, 99]]);
    const from = [...new Set(s.run(1).map((p) => p.position[2]!))].sort((a, b) => a - b);
    const half = WAKE_MAX_ADRIFT / 2;
    expect(from).toEqual([...Array.from({ length: half }, (_, i) => i), ...Array.from({ length: half }, (_, i) => 100 - half + i)]);
  });
});
