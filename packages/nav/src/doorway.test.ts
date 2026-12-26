import { describe, expect, it } from 'vitest';

import { Passages, type Goer, type Narrow } from './passages';
import { at, box, ground } from './test-helpers';
import { Town } from './town';
import type { Errand } from './walker';

const errand = (x: number, z: number, more: Partial<Errand> = {}): Errand => ({ to: at(x, z), fast: 1.4, within: 0.1, ...more });
/** A wall along z = 0 with a door of so many metres in it. */
const wall = (door: number) => [box('left', [-20, 0, -0.1], [-door / 2, 2.2, 0.1]), box('right', [door / 2, 0, -0.1], [20, 2.2, 0.1])];

describe('whose turn it is where there is no room for two', () => {
  const south: Narrow = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
  /** The same door, come upon from the other side: a step further on. */
  const north: Narrow = { x: 0.1, y: 0, z: 0.3, dx: 0.1, dz: -1 };
  const pass = (p: Passages, seconds: number, each: () => void): void => { for (let i = 0; i < seconds * 10; i += 1) { p.step(0.1); each(); } };

  it('the first one has it, and who goes the same way with them; from the other side one waits until they are out', () => {
    const p = new Passages();
    const [a, b, c] = [0, 0, 0].map((turn) => ({ turn })) as [Goer, Goer, Goer];
    const at = p.goes(a, south, 1, false);
    expect(at).toMatchObject(south);
    expect(p.goes(b, { ...south, x: 0.2 }, 1, false)).toBe(at);
    expect(p.goes(c, north, 1, false)).toBeNull();
    // One of them is out and says nothing any more, the other one is still in it.
    pass(p, 1, () => { p.goes(b, south, 1, true); expect(p.goes(c, north, 1, false)).toBeNull(); });
    p.step(0.3);
    expect(p.goes(c, north, 1, false)).toMatchObject(north);
    expect(p.goes(a, south, 1, false)).toBeNull();
  });

  it('nobody joins in any more once somebody has waited for a while', () => {
    const p = new Passages();
    const waits = { turn: 0 };
    /** Those who come one after the other, one a second, and since when each is let through; that takes them two seconds. */
    const come = Array.from({ length: 12 }, (_, i) => ({ turn: 0, from: i, since: Infinity }));
    let now = 0;
    let turn = Infinity;
    pass(p, 12, () => {
      now += 0.1;
      for (const who of come) {
        if (who.from > now || now - who.since > 2) continue;
        if (p.goes(who, south, 1, now - who.since > 0.5) !== null) who.since = Math.min(who.since, now);
      }
      if (p.goes(waits, north, 1, false) !== null) turn = Math.min(turn, now);
    });
    expect(turn).toBeGreaterThan(4);
    expect(turn).toBeLessThan(8);
  });

  it('two doors side by side, or one over the other, are two', () => {
    const p = new Passages();
    expect(p.goes({ turn: 0 }, south, 1, false)).not.toBeNull();
    expect(p.goes({ turn: 0 }, { ...north, x: 1.2 }, 1, false)).not.toBeNull();
    expect(p.goes({ turn: 0 }, { ...north, y: 3 }, 1, false)).not.toBeNull();
    expect(p.goes({ turn: 0 }, north, 1, false)).toBeNull();
    p.reset();
    expect(p.goes({ turn: 0 }, north, 1, false)).not.toBeNull();
  });
});

describe('at a door', () => {
  const nearest = (town: Town): number => {
    let least = Infinity;
    town.walkers.forEach((a, i) => town.walkers.slice(0, i).forEach((b) => { least = Math.min(least, Math.hypot(a.feet.x - b.feet.x, a.feet.z - b.feet.z)); }));
    return least;
  };

  it('two who meet in it let each other through without a touch', () => {
    for (const door of [0.9, 1.2, 1.6]) {
      const town = new Town([ground(), ...wall(door)]);
      town.add(0.1, 4).send(errand(0, -4), town);
      town.add(0, -4).send(errand(0.1, 4), town);
      let least = Infinity;
      town.pass(12, () => { least = Math.min(least, nearest(town)); });
      expect(town.news.sort(), `${door}`).toEqual(['0 arrived', '1 arrived']);
      expect(least, `${door}`).toBeGreaterThan(0.6);
    }
  });

  it('five from either side are through in good time, nobody in anybody\'s way', () => {
    for (const door of [0.9, 1.6]) {
      const town = new Town([ground(), ...wall(door)]);
      for (let i = 0; i < 10; i += 1) {
        const side = i < 5 ? 1 : -1;
        const x = ((i % 5) - 2) * 0.9;
        town.add(x, side * (3.5 + (i % 2))).send(errand(x, side * -4.5), town);
      }
      let least = Infinity;
      town.pass(22, () => { least = Math.min(least, nearest(town)); });
      expect(town.walkers.map((w) => w.status), `${door}`).toEqual(Array(10).fill('arrived'));
      expect(least, `${door}`).toBeGreaterThan(0.5);
    }
  });

  it('who waits stands beside it, not before it; and does not wait for ever', () => {
    const town = new Town([ground(), ...wall(1)]);
    // Somebody comes and comes, and never gets there: an animal that is driven against the door.
    const cow = { x: 0, z: -0.6, vx: 0, vz: 0.5, radius: 0.35 };
    town.people.push(cow);
    const w = town.add(0, 4);
    w.send(errand(0, -5), town);
    town.pass(8);
    expect(w.status).toBe('walking');
    expect(w.feet.z).toBeGreaterThan(0.6);
    expect(Math.hypot(w.feet.x, w.feet.z)).toBeGreaterThan(1);
    town.people.pop();
    town.pass(8);
    expect(w.status).toBe('arrived');
  });

  it('nobody waits where there is room for two', () => {
    const alone = new Town([ground(), ...wall(3)]);
    const a = alone.add(-0.7, 4);
    a.send(errand(-0.7, -4), alone);
    const both = new Town([ground(), ...wall(3)]);
    const b = both.add(-0.7, 4);
    b.send(errand(-0.7, -4), both);
    both.add(0.7, -4).send(errand(0.7, 4), both);
    for (const town of [alone, both]) for (; town.walkers[0]!.status !== 'arrived' && town.steps < 900;) town.step();
    expect(both.steps - alone.steps).toBeLessThan(20);
  });
});

describe('what is too narrow', () => {
  it('is found on the way, from the middle of it, where walls or crates stand close on both sides', () => {
    const town = new Town([ground(), ...wall(1)]);
    // Nobody looks out for it who is alone.
    const by = { x: 3, z: 1.5, vx: 0, vz: 0, radius: 0.3 };
    town.people.push(by);
    const w = town.add(0.05, 3);
    w.send(errand(0, -4), town);
    const seen: { far: number; n: Narrow }[] = [];
    town.pass(5, () => { if (w.door.narrow !== null) seen.push({ far: w.feet.z, n: w.door.narrow }); });
    expect(seen[0]!.far).toBeGreaterThan(1.5);
    expect(seen[0]!.far).toBeLessThan(2.5);
    for (const { n } of seen) {
      expect(Math.hypot(n.x, n.z)).toBeLessThan(0.35);
      expect(n.dz).toBeCloseTo(-1, 2);
    }
    // Past it, it is forgotten.
    expect(w.door.narrow).toBeNull();
    const open = new Town([ground(), ...wall(2.4)]);
    open.people.push(by);
    const o = open.add(0, 3);
    o.send(errand(0, -4), open);
    open.pass(5, () => expect(o.door.narrow).toBeNull());
  });

  it('is not a wall on one side alone, nor a row of posts one passes by', () => {
    const along = new Town([ground(), box('wall', [0.4, 0, -10], [0.6, 2, 10]), ...[-6, -4, -2, 0, 2, 4, 6].map((z, i) => box(`post-${i}`, [-2.2, 0, z - 0.1], [-2, 2, z + 0.1]))]);
    along.people.push({ x: -1.5, z: 0, vx: 0, vz: 0, radius: 0.3 });
    const w = along.add(0, 8);
    w.send(errand(0, -8), along);
    along.pass(13, () => expect(w.door.narrow).toBeNull());
    expect(w.status).toBe('arrived');
  });
});
