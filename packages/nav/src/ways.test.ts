import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { nearestOn, piecesOf, type ConvexPiece, type Point, type Solid } from './solids';
import { at, box, clutter, GROWN, ground, Level } from './test-helpers';
import { whole } from './work';

/** A house of two storeys: walls three metres high round (−5, −5)–(5, 5) with a door in the east, and a stair in its south-west corner up to a floor with a hole over it. */
const house = (): Solid[] => [
  box('north', [-5, 0, -5.1], [5, 3, -4.9]), box('south', [-5, 0, 4.9], [5, 3, 5.1]), box('west', [-5.1, 0, -5], [-4.9, 3, 5]),
  box('east 1', [4.9, 0, -5], [5.1, 3, -0.45]), box('east 2', [4.9, 0, 0.45], [5.1, 3, 5]),
  ...Array.from({ length: 12 }, (_, i) => box(`stair ${i}`, [-4.9, 0, 3.72 - 0.28 * i], [-3.7, 0.25 * (i + 1), 4 - 0.28 * i])),
  box('floor 1', [-3.3, 2.8, -4.9], [4.9, 3, 4.9]), box('floor 2', [-4.9, 2.8, -4.9], [-3.3, 3, 0.65]),
];

/** The nearest anything of a level comes to a way (seen from above). */
function closest(points: readonly Point[], solids: readonly Solid[]): number {
  const outlines = solids.map((s) => (whole(piecesOf(s))[0] as ConvexPiece).outline);
  let least = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.02);
    for (let k = 0; k <= n; k += 1) for (const o of outlines) least = Math.min(least, nearestOn(o, o.length / 2, a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n));
  }
  return Math.sqrt(least);
}

describe('a way', () => {
  it('is straight where nothing is between', () => {
    const way = new Level([ground()]).way(at(-7.3, 2.1), at(9.2, -4.4));
    expect(way).toMatchObject({ status: 'found', points: [at(-7.3, 2.1), at(9.2, -4.4)] });
    expect(way.length).toBeCloseTo(Math.hypot(16.5, 6.5));
  });

  it('begins where one stands, also when only the floor beside that is known yet', () => {
    // The floors are read in pieces that meet at z = 0: here the northern one is known when somebody just south of it asks.
    const level = new Level([ground()]);
    const floors = level.map.floors(GROWN);
    level.map.nearest(floors, at(-6, -4), 0.3);
    level.settle();
    expect(level.map.nearest(floors, at(-6, 1), 0.3)).toBeUndefined();
    expect(level.way(at(-6, 1), at(6, 2)).points).toEqual([at(-6, 1), at(6, 2)]);
  });

  it('goes through the door, and up the stairs when that is where the point is', () => {
    const level = new Level([ground(), ...house()]);
    const down = level.way(at(10, 8), at(-2, -2));
    expect(down.status).toBe('found');
    expect(down.points.some((p) => Math.abs(p.x - 5) < 0.6 && Math.abs(p.z) < 0.2)).toBe(true);
    expect(down.points.every((p) => p.y < 0.01)).toBe(true);
    expect(down.length).toBeLessThan(Math.hypot(5, 8) + Math.hypot(7, 2) + 1);
    const up = level.way(at(10, 8), at(-2, -2, 3));
    expect(up.status).toBe('found');
    expect(up.points.at(-1)).toEqual(at(-2, -2, 3));
    expect(up.points.some((p) => p.y > 0.5 && p.y < 2.5 && p.x < -3.7)).toBe(true);
    expect(up.length).toBeGreaterThan(down.length + 10);
  });

  it('leads as near as one gets when the point is shut in, and nowhere when there is no floor to start from', () => {
    const level = new Level([ground(), ...house().filter((s) => !s.id.startsWith('east')), box('east', [4.9, 0, -5], [5.1, 3, 5])]);
    const way = level.way(at(10, 8), at(4, 0));
    expect(way.status).toBe('partial');
    expect(Math.hypot(way.points.at(-1)!.x - 4, way.points.at(-1)!.z)).toBeLessThan(1.7);
    // From inside, everything outside is out of reach just the same.
    expect(level.way(at(0, 0), at(10, 0)).status).toBe('partial');
    expect(level.way(at(60, 60), at(0, 0))).toMatchObject({ status: 'unreachable', reason: 'from' });
    // Over nothing: as near as the ground goes.
    const over = level.way(at(10, 8), at(26, 8));
    expect(over).toMatchObject({ status: 'partial', reason: 'to' });
    expect(over.points.at(-1)!.x).toBeGreaterThan(19.4);
  });

  it('comes no nearer to anything than one is wide, and keeps more room where there is more', () => {
    for (let seed = 1; seed <= 8; seed += 1) {
      const solids = clutter(seed, 90, 18);
      const level = new Level([ground(), ...solids]);
      const r = mulberry32(seed);
      for (let n = 0; n < 6; n += 1) {
        const way = level.way(at(r() * 34 - 17, r() * 34 - 17), at(r() * 34 - 17, r() * 34 - 17));
        if (way.points.length < 3) continue;
        // Its first and last places are given: only what is between them is chosen.
        expect(closest(way.points.slice(1, -1), solids)).toBeGreaterThan(0.21);
      }
    }
    const pillar = [box('pillar', [-0.5, 0, -0.5], [0.5, 2, 0.5])];
    const round = new Level([ground(), ...pillar]).way(at(-8, 0), at(8, 0));
    expect(closest(round.points, pillar)).toBeGreaterThan(0.5);
    expect(round.length).toBeLessThan(16.6);
  });

  it('goes round ground it is told to avoid when that is not much longer', () => {
    const level = new Level([ground()]);
    const watched = { x: 0, z: 0, radius: 6 };
    const round = level.way(at(-12, 0), at(12, 0), { avoid: [{ ...watched, cost: 5 }] });
    expect(round.status).toBe('found');
    expect(Math.min(...round.points.map((p) => Math.hypot(p.x, p.z)))).toBeGreaterThan(4);
    expect(round.length).toBeGreaterThan(25);
    // A wall across the whole ground leaves no other way.
    const gate = new Level([ground(), box('a', [-0.1, 0, -20], [0.1, 2, -1]), box('b', [-0.1, 0, 1], [0.1, 2, 20])]);
    expect(gate.way(at(-12, 0), at(12, 0), { avoid: [{ ...watched, cost: 5 }] }).status).toBe('found');
  });

  it('is the same however little is done of it a step', () => {
    const solids = [ground(), ...clutter(5, 80, 18), ...house()];
    const [quick, slow] = [new Level(solids), new Level(solids)];
    for (const [from, to] of [[at(15, 15), at(-15, -12)], [at(-15, 14), at(0, 0, 3)], [at(14, -15), at(2, 3)]] as const) {
      const a = quick.way(from, to, {}, 1e9);
      const b = slow.way(from, to, {}, 2_000);
      expect(a.steps).toBe(1);
      expect(b.steps).toBeGreaterThan(5);
      expect({ ...b, steps: 0 }).toEqual({ ...a, steps: 0 });
    }
  });

  it('looks at few places for its length, in a warren of rooms too', () => {
    const r = mulberry32(5);
    const walls: Solid[] = [];
    for (let i = -5; i <= 5; i += 1) {
      for (let k = -5; k < 5; k += 1) {
        for (const across of [true, false]) {
          const door = r() < 0.2 ? 99 : 1 + r() * 6;
          const wall = (from: number, to: number): void => {
            if (to - from < 0.1) return;
            const id = `wall ${walls.length}`;
            walls.push(across ? box(id, [i * 8 - 0.1, 0, k * 8 + from], [i * 8 + 0.1, 3, k * 8 + to]) : box(id, [k * 8 + from, 0, i * 8 - 0.1], [k * 8 + to, 3, i * 8 + 0.1]));
          };
          wall(-0.1, Math.min(8.1, door - 0.5));
          wall(door + 0.5, 8.1);
        }
      }
    }
    const level = new Level([ground(42), ...walls]);
    level.way(at(-38, -38), at(38, 38));
    let [work, metres] = [0, 0];
    for (let n = 0; n < 12; n += 1) {
      const id = level.map.ask(level.map.floors(level.gait), { from: at(r() * 76 - 38, r() * 76 - 38), to: at(r() * 76 - 38, r() * 76 - 38), radius: 0.3 });
      while (!level.ways.has(id)) work += level.map.update(5_000).find;
      metres += level.ways.get(id)!.length;
    }
    // Reading a tile is some 100,000 of the same: a metre of way costs less than a fiftieth of that.
    expect(metres).toBeGreaterThan(300);
    expect(work / metres).toBeLessThan(4_000);
  });
});
