/**
 * Who is near somebody who plays, of thousands over kilometres: how many are
 * looked at in a step, that nobody a player comes upon is taken for far away,
 * and that those about a place are found wherever it is.
 */
import { describe, expect, it } from 'vitest';

import { NearList, NearPlayers, type Nearby } from './near-players';

const HZ = 120;
const RANGE = 60;

interface One extends Nearby {
  x: number;
  z: number;
  busy: boolean;
  size: number;
}

/** A level of these, and the places somebody plays at. */
function level(at: readonly (readonly [number, number])[], range = RANGE) {
  const ones = at.map(([x, z], i): One => ({ id: `n${String(i).padStart(5, '0')}`, near: false, x, z, busy: false, size: 0.3 }));
  const places: { x: number; z: number }[] = [];
  const told: string[] = [];
  const passed: string[] = [];
  let looks = 0;
  const players = new NearPlayers(range, HZ, (add) => places.forEach((p) => add(p.x, p.z)));
  const list = new NearList<One>(players, {
    see: (one, to) => {
      looks += 1;
      to.x = one.x;
      to.z = one.z;
      return Number.isFinite(one.x);
    },
    reach: (one) => one.size,
    busy: (one) => one.busy,
    comes: (one) => void told.push(`+${one.id}`),
    goes: (one) => void told.push(`-${one.id}`),
    passes: (one) => void passed.push(one.id),
  });
  for (const one of ones) list.add(one);
  /** A step, and how many were looked at in it. */
  const step = (): number => {
    looks = 0;
    passed.length = 0;
    players.step();
    list.follow();
    list.step();
    return looks;
  };
  const far = (one: One): number => Math.min(...places.map((p) => Math.hypot(one.x - p.x, one.z - p.z)));
  return { ones, places, players, list, told, passed, step, far };
}

/** `n` places on a grid with `gap` metres between them, its corner at (0, 0). */
const grid = (n: number, gap: number): [number, number][] => Array.from({ length: n }, (_, i) => [(i % Math.ceil(Math.sqrt(n))) * gap, Math.floor(i / Math.ceil(Math.sqrt(n))) * gap]);

describe('who takes part', () => {
  it('those within the range of any player, by id, from the first step on', () => {
    const g = level(grid(2500, 40));
    g.places.push({ x: 0, z: 0 }, { x: 1000, z: 1000 });
    g.step();
    const near = g.ones.filter((one) => g.far(one) <= RANGE + one.size);
    expect(near.length).toBeGreaterThan(12);
    expect(g.list.here).toEqual(near);
    expect(g.ones.filter((one) => one.near)).toEqual(near);
    expect(new Set(g.told)).toEqual(new Set(near.map((one) => `+${one.id}`)));
    // Far from both there is nobody of them.
    expect(near.some((one) => one.x > 500 && one.x < 900)).toBe(false);
  });

  it('nobody, when nobody plays; everybody without a range', () => {
    const empty = level(grid(100, 5));
    for (let i = 0; i < HZ; i += 1) empty.step();
    expect(empty.list.here).toEqual([]);
    const all = level(grid(100, 500), Infinity);
    all.step();
    expect(all.list.here).toEqual(all.ones);
  });

  it('one with whom something goes on, until it is over', () => {
    const g = level([[5000, 0], [5100, 0]]);
    g.places.push({ x: 0, z: 0 });
    g.step();
    expect(g.list.here).toEqual([]);
    const [a, b] = g.ones as [One, One];
    a.busy = true;
    g.list.joins(a);
    expect(g.list.here).toEqual([a]);
    for (let i = 0; i < HZ; i += 1) g.step();
    expect(g.list.here).toEqual([a]);
    // It is over, and another one begins by itself: both are found out within a quarter of a second.
    a.busy = false;
    b.busy = true;
    for (let i = 0; i < HZ / 4; i += 1) g.step();
    expect(g.list.here).toEqual([b]);
    expect([...g.told].sort()).toEqual([`+${a.id}`, `+${b.id}`, `-${a.id}`]);
  });

  it('one that comes into the game beside a player in the next step, and one that leaves never again', () => {
    const g = level(grid(2000, 100));
    g.places.push({ x: -500, z: 0 });
    g.step();
    const late: One = { id: 'late', near: false, x: -505, z: 0, busy: false, size: 0.3 };
    g.list.add(late);
    expect(late.near).toBe(false);
    g.step();
    expect(g.list.here).toEqual([late]);
    g.list.remove(late);
    expect(late.near).toBe(false);
    for (let i = 0; i < HZ; i += 1) g.step();
    expect(g.list.here).toEqual([]);
  });

  it('nobody comes and goes at the edge of the range', () => {
    const g = level([[RANGE + 1, 0]]);
    g.places.push({ x: 0, z: 0 });
    for (let i = 0; i < 1200; i += 1) {
      // The player walks two metres to and fro.
      g.places[0]!.x = 1 + Math.sin(i / 60);
      g.step();
    }
    expect(g.told).toHaveLength(1);
    g.places[0]!.x = -10;
    for (let i = 0; i < HZ; i += 1) g.step();
    expect(g.told).toHaveLength(2);
  });
});

describe('what it takes', () => {
  it('a handful are looked at in a step, and everybody in a quarter of a second', () => {
    const g = level(grid(6000, 60));
    g.places.push({ x: 0, z: 0 });
    g.step();
    let looks = 0;
    for (let i = 0; i < HZ; i += 1) {
      g.places[0]!.x += 2 / HZ;
      const now = g.step();
      expect(now).toBeLessThan(6000 / (HZ / 4) + 10);
      looks += now - g.list.here.length;
    }
    // Everybody four times in the second.
    expect(looks).toBeGreaterThan(3.9 * 6000);
  });

  it('nobody within half the range is taken for far away, however fast a player comes', () => {
    for (const speed of [2, 10, 60, 300, 2000]) {
      const g = level(grid(1600, 20));
      g.places.push({ x: -400, z: 390 });
      g.step();
      const last = g.ones[g.ones.length - 1]!;
      for (let i = 0; g.places[0]!.x < last.x + 100 && i < 3000; i += 1) {
        g.places[0]!.x += speed / HZ;
        if (speed < 60 && i === 0) g.places[0]!.x = 300;
        g.step();
        for (const one of g.ones) if (!one.near && g.far(one) < RANGE / 2) throw new Error(`at ${speed} m/s ${one.id} is ${g.far(one).toFixed(1)} m away and takes no part`);
      }
    }
  });

  it('one who is put somewhere else finds everybody there', () => {
    const g = level(grid(4000, 50));
    g.places.push({ x: -1000, z: -1000 });
    for (let i = 0; i < 10; i += 1) g.step();
    expect(g.list.here).toEqual([]);
    g.places[0] = { x: 1500, z: 1500 };
    g.step();
    expect(g.list.here).toEqual(g.ones.filter((one) => g.far(one) <= RANGE + one.size));
    // A second player joins somewhere: the same round them.
    g.places.push({ x: 0, z: 0 });
    g.step();
    expect(g.ones[0]!.near).toBe(true);
    expect(g.ones.filter((one) => one.near)).toEqual(g.list.here);
  });
});

describe('a run that starts over', () => {
  it('begins with a look at everybody, and those far away have the same turns as in the first', () => {
    const g = level(grid(3000, 10));
    g.places.push({ x: 0, z: 0 });
    const run = (): string[][] => {
      g.players.again();
      return Array.from({ length: 40 }, () => {
        g.step();
        return [...g.passed];
      });
    };
    const first = run();
    expect(first[0]!.length).toBe(3000 - g.list.here.length);
    expect(first[1]!.length).toBeLessThanOrEqual(100);
    // It stops in the middle of a round.
    for (let i = 0; i < 11; i += 1) g.step();
    expect(run()).toEqual(first);
  });
});

describe('who stands about a place', () => {
  it('is found wherever it is, also those who have walked on since their last turn', () => {
    const g = level(grid(4900, 7));
    g.places.push({ x: 0, z: 0 });
    g.step();
    let met = 0;
    for (let i = 0; i < 40; i += 1) {
      // Everybody walks, some of them fast.
      g.ones.forEach((one, k) => {
        one.x += ((k % 7) - 3) * 0.02;
        one.z += ((k % 5) - 2) * 0.02;
      });
      g.step();
      const [x, z, radius] = [(i * 53) % 480, (i * 97) % 480, 1 + (i % 9)];
      const found = new Set(g.list.about(x, z, radius));
      const there = g.ones.filter((one) => Math.hypot(one.x - x, one.z - z) <= radius + one.size);
      for (const one of there) expect(found.has(one)).toBe(true);
      expect(found.size).toBeLessThan(60);
      met += there.length;
    }
    expect(met).toBeGreaterThan(60);
  });

  it('across the origin and far below zero, and one that reaches far', () => {
    const g = level([[-0.5, -0.5], [0.5, 0.5], [-70_000, -90_000], [40, 0]]);
    g.places.push({ x: 1e6, z: 0 });
    const big: One = { id: 'whale', near: false, x: 25, z: 0, busy: false, size: 25 };
    g.list.add(big);
    g.step();
    const ids = (x: number, z: number, r: number): string[] => g.list.about(x, z, r).map((one) => one.id).sort();
    expect(ids(0, 0, 1)).toEqual(['n00000', 'n00001', 'whale']);
    expect(ids(-70_001, -90_001, 2)).toEqual(['n00002']);
    expect(ids(-70_200, -90_001, 2)).toEqual([]);
    // Wider than a world: everybody, and each of them once.
    expect(ids(0, 0, 1e9)).toEqual(['n00000', 'n00001', 'n00002', 'n00003', 'whale']);
  });

  it('one that is nowhere is near nobody', () => {
    const g = level([[Number.NaN, 0]]);
    g.places.push({ x: 0, z: 0 });
    for (let i = 0; i < 60; i += 1) g.step();
    expect(g.list.here).toEqual([]);
  });
});
