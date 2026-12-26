import { describe, expect, it } from 'vitest';

import { roundAt } from './follow';
import { at, box, clutter, ground } from './test-helpers';
import { Town } from './town';
import type { Errand, Walker } from './walker';

const errand = (x: number, z: number, more: Partial<Errand> = {}): Errand => ({ to: at(x, z), fast: 1.4, within: 0.1, ...more });
const apart = (a: Walker, b: Walker): number => Math.hypot(a.feet.x - b.feet.x, a.feet.z - b.feet.z);
const from = (w: Walker, x: number, z: number): number => Math.hypot(w.feet.x - x, w.feet.z - z);

/** The nearest any two of them come to each other in so many seconds. */
function closest(town: Town, seconds: number): number {
  let least = Infinity;
  town.pass(seconds, () => town.walkers.forEach((a, i) => town.walkers.slice(0, i).forEach((b) => { least = Math.min(least, apart(a, b)); })));
  return least;
}

/** A wall along z = 0 from x = −20 to 20 with an opening this wide in the middle. */
const wall = (opening: number) => [box('wall 1', [-20, 0, -0.1], [-opening / 2, 3, 0.1]), box('wall 2', [opening / 2, 0, -0.1], [20, 3, 0.1])];

describe('somebody sent to a place', () => {
  it('gets up to their pace, walks there, stops there and says so once', () => {
    const town = new Town([ground()]);
    const w = town.add(-5, 1);
    w.yaw = Math.PI / 2;
    w.send(errand(5, 1), town);
    let fastest = 0;
    let before = 0;
    town.pass(9, () => {
      fastest = Math.max(fastest, w.speed);
      expect(Math.abs(w.speed - before)).toBeLessThanOrEqual(w.manner.gains / town.hz + 1e-9);
      before = w.speed;
    });
    expect(fastest).toBeCloseTo(1.4);
    expect(from(w, 5, 1)).toBeLessThan(0.15);
    expect(town.news).toEqual(['0 arrived']);
    expect(w).toMatchObject({ status: 'arrived', rests: true, left: 0 });
    expect(w.yaw).toBeCloseTo(Math.PI / 2);
  });

  it('knows how far it still goes before it stands, and that it does not stop where it only comes by', () => {
    const town = new Town([ground()]);
    const [stays, by] = [town.add(-5, 1), town.add(-5, -3)];
    stays.send(errand(5, 1), town);
    by.send(errand(5, -3, { on: true }), town);
    town.pass(3);
    expect(by.stopsIn).toBe(Infinity);
    const [there, told] = [stays.feet.x, stays.stopsIn];
    town.pass(9);
    expect(stays.status).toBe('arrived');
    expect(stays.feet.x - there).toBeCloseTo(told, 1);
  });

  it('is there as soon as they are as near as they were told to come', () => {
    const town = new Town([ground()]);
    const w = town.add(0, 0);
    w.send(errand(0, 8, { within: 2 }), town);
    town.pass(8);
    expect(w.status).toBe('arrived');
    expect(from(w, 0, 8)).toBeGreaterThan(1.7);
    // Sent to where they are already: nothing to do.
    w.send(errand(0, 8.2, { within: 2 }), town);
    town.pass(1);
    expect(town.news).toEqual(['0 arrived']);
  });

  it('turns round first when it lies behind them, at no more than they can turn', () => {
    const town = new Town([ground()]);
    const w = town.add(0, 0, { turns: Math.PI });
    w.send(errand(0.5, -6), town);
    let before = 0;
    let strayed = 0;
    town.pass(6, () => {
      expect(Math.abs(Math.atan2(Math.sin(w.yaw - before), Math.cos(w.yaw - before)))).toBeLessThanOrEqual(Math.PI / town.hz + 1e-9);
      before = w.yaw;
      strayed = Math.max(strayed, w.feet.z);
    });
    expect(strayed).toBeLessThan(0.05);
    expect(w.status).toBe('arrived');
  });

  it('looks at what they are told to while they walk, and once they stand', () => {
    const town = new Town([ground()]);
    const w = town.add(0, 0);
    w.facing = { x: 0, z: 20 };
    w.send(errand(6, 0), town);
    town.pass(3);
    expect(w.speed).toBeCloseTo(1.4);
    expect(w.yaw).toBeCloseTo(Math.atan2(-w.feet.x, 20), 1);
    town.pass(4);
    w.facing = { x: 20, z: 0 };
    town.pass(1);
    expect(w).toMatchObject({ status: 'arrived', turn: 0 });
    expect(w.yaw).toBeCloseTo(Math.PI / 2, 2);
  });

  it('goes round what stands between, and slower round a corner the faster they are', () => {
    const run = (fast: number): { slowest: number; room: number; town: Town } => {
      const town = new Town([ground(), box('wall', [-0.2, 0, -20], [0.2, 3, 5])]);
      const w = town.add(-4, 0);
      w.send(errand(4, 0, { fast }), town);
      let slowest = Infinity;
      let room = Infinity;
      town.pass(18, () => {
        room = Math.min(room, Math.hypot(Math.max(0, Math.abs(w.feet.x) - 0.2), Math.max(0, w.feet.z - 5)));
        if (Math.abs(w.feet.x) < 0.5 && w.feet.z > 4) slowest = Math.min(slowest, w.speed);
      });
      expect(town.news).toEqual(['0 arrived']);
      return { slowest, room, town };
    };
    const walked = run(1.4);
    const ran = run(5);
    expect(walked.room).toBeGreaterThan(0.27);
    expect(ran.room).toBeGreaterThan(0.27);
    expect(walked.slowest).toBeGreaterThan(1);
    expect(ran.slowest).toBeLessThan(4);
    expect(roundAt(0, 5)).toBeLessThan(roundAt(0.7, 5));
    expect(roundAt(-1, 5)).toBeLessThan(roundAt(0, 5));
    expect(roundAt(1, 5)).toBeGreaterThan(50);
  });

  it('takes another way when theirs is shut, and tells when there is none until there is one again', () => {
    const town = new Town([ground(), ...wall(1.2), box('fence', [-20, 0, -8.1], [-19, 1, -8])]);
    const w = town.add(0, 6);
    w.send(errand(0, -6), town);
    town.pass(1);
    // The door shuts while they come up to it.
    town.level.map.put(box('door', [-0.6, 0, -0.1], [0.6, 2, 0.1]));
    town.pass(12);
    expect(town.news).toEqual(['0 blocked']);
    expect(w.status).toBe('blocked');
    expect(w.feet.z).toBeGreaterThan(0.2);
    town.level.map.take('door');
    town.pass(22);
    expect(town.news).toEqual(['0 blocked', '0 arrived']);
    expect(from(w, 0, -6)).toBeLessThan(0.15);
  });

  it('stops inside what is near enough, never short of it, however slow or fast they come', () => {
    for (const [fast, within] of [[0.3, 0.1], [1.4, 0.1], [6, 0.1], [1.4, 0], [6, 1.5]] as const) {
      const town = new Town([ground()]);
      const w = town.add(-4, 0);
      w.send(errand(2, 0, { fast, within }), town);
      town.pass(fast < 1 ? 24 : 8);
      expect(w.status, `${fast} m/s`).toBe('arrived');
      expect(from(w, 2, 0), `${fast} m/s`).toBeLessThanOrEqual(Math.max(within, 0.03));
      expect(from(w, 2, 0), `${fast} m/s`).toBeGreaterThan(within - 0.1);
      // However slow, they faced where they went.
      expect(w.yaw).toBeCloseTo(Math.PI / 2, 1);
    }
  });

  it('walks along behind somebody at their pace, and is there when they stand', () => {
    const town = new Town([ground()]);
    const w = town.add(-8, 0);
    const target = { x: -6, z: 0 };
    let slowest = Infinity;
    let [nearest, furthest] = [Infinity, 0];
    const walk = (seconds: number, x: number, z: number): void => {
      slowest = Infinity;
      town.pass(seconds, () => {
        target.x += x / town.hz;
        target.z += z / town.hz;
        w.send(errand(target.x, target.z, { fast: 2.5, within: 1 }), town);
        slowest = Math.min(slowest, w.speed);
        [nearest, furthest] = [Math.min(nearest, from(w, target.x, target.z)), Math.max(furthest, from(w, target.x, target.z))];
      });
    };
    walk(4, 1.2, 0);
    [nearest, furthest] = [Infinity, 0];
    walk(4, 1.2, 0);
    expect(slowest).toBeCloseTo(1.2, 1);
    // Straight across from where they were going.
    walk(4, 0, 1.2);
    expect(slowest).toBeGreaterThan(0.3);
    expect(nearest).toBeGreaterThan(0.9);
    expect(furthest).toBeLessThan(1.2);
    expect(town.news).toEqual([]);
    walk(1, 0, 0);
    expect(town.news).toEqual(['0 arrived']);
    expect(w).toMatchObject({ status: 'arrived', rests: true });
    // They had them before their eyes all the time: one way was enough.
    expect(town.asks).toBeLessThan(4);
  });

  it('goes to who stands there without going round them, and keeps the distance they were told', () => {
    const town = new Town([ground()]);
    town.people.push({ x: 3, z: 0, vx: 0, vz: 0, radius: 0.3 });
    const w = town.add(-3, 0);
    w.send(errand(3, 0, { within: 0.8 }), town);
    let strayed = 0;
    town.pass(7, () => { strayed = Math.max(strayed, Math.abs(w.feet.z)); });
    expect(w.status).toBe('arrived');
    expect(strayed).toBeLessThan(0.02);
    expect(from(w, 3, 0)).toBeGreaterThan(0.7);
  });

  it('sent somewhere else on the way, turns off without a stop; past a place they go on from, they do not slow down', () => {
    const town = new Town([ground()]);
    const w = town.add(-8, 0);
    w.send(errand(0, 0, { on: true }), town);
    town.pass(2);
    let slowest = Infinity;
    const pace = (): void => { slowest = Math.min(slowest, w.speed); };
    while (w.status !== 'arrived') {
      town.step();
      pace();
    }
    w.send(errand(7, 3), town);
    town.pass(1, pace);
    expect(slowest).toBeGreaterThan(1.3);
    // To the side of where they go.
    slowest = Infinity;
    w.send(errand(w.feet.x + 2, 9), town);
    town.pass(1, pace);
    expect(slowest).toBeGreaterThan(0.6);
  });

  it('does not look round in the same step as all the others, sent together or not', () => {
    const town = new Town([ground()]);
    const steps: number[] = [];
    for (let i = 0; i < 12; i += 1) town.add(-10, i - 6).send(errand(10, i - 6), town);
    const { others } = town;
    Object.assign(town, { others: (...a: Parameters<typeof others>) => {
      steps.push(town.steps);
      return others(...a);
    } });
    town.pass(3);
    // 10 times a second each, one in six steps: no step has all of them.
    const each = [...new Set(steps)].filter((s) => s > 120).map((s) => steps.filter((x) => x === s).length);
    expect(each.reduce((a, b) => a + b, 0)).toBeGreaterThan(100);
    expect(Math.max(...each)).toBeLessThanOrEqual(4);
  });

  it('keeps after somebody who walks on without asking for a way at every step', () => {
    const town = new Town([ground(), ...clutter(7, 14, 9)]);
    const w = town.add(-12, -12);
    let angle = 0;
    const target = { x: 0, z: 0 };
    let furthest = 0;
    town.pass(40, () => {
      angle += 1 / town.hz / 12;
      target.x = 11.5 * Math.cos(angle);
      target.z = 11.5 * Math.sin(angle);
      w.send(errand(target.x, target.z, { fast: 2.5, within: 1 }), town);
      if (town.steps > 25 * town.hz) furthest = Math.max(furthest, from(w, target.x, target.z));
    });
    expect(furthest).toBeLessThan(2);
    expect(town.asks).toBeLessThan(3 * 40);
  });

  it('stops where they are when they are told to', () => {
    const town = new Town([ground()]);
    const w = town.add(0, 0);
    w.send(errand(0, 10), town);
    town.pass(2);
    const { z } = w.feet;
    w.stop(town);
    town.pass(1);
    expect(w).toMatchObject({ status: 'idle', rests: true });
    expect(w.feet.z - z).toBeLessThan(0.3);
    expect(town.news).toEqual([]);
  });
});

describe('several of them', () => {
  it('two who come at each other pass on the right without touching, the same way every time', () => {
    const run = (): number[] => {
      const town = new Town([ground()]);
      const [a, b] = [town.add(-6, 0), town.add(6, 0)];
      a.send(errand(6, 0), town);
      b.send(errand(-6, 0), town);
      let side = 0;
      let least = Infinity;
      town.pass(12, () => {
        if (apart(a, b) < least) {
          least = apart(a, b);
          side = a.feet.z;
        }
      });
      expect(town.news.sort()).toEqual(['0 arrived', '1 arrived']);
      expect(least).toBeGreaterThan(0.6);
      // Walking toward +X, +Z is on the right.
      expect(side).toBeGreaterThan(0.2);
      return [least, a.feet.x, a.feet.z, b.feet.x, b.feet.z];
    };
    expect(run()).toEqual(run());
  });

  it('a dozen cross a square, all at once', () => {
    const town = new Town([ground()]);
    for (let i = 0; i < 12; i += 1) {
      const [x, z] = [6 * Math.cos((i / 6) * Math.PI), 6 * Math.sin((i / 6) * Math.PI)];
      town.add(x, z).send(errand(-x, -z), town);
    }
    expect(closest(town, 20)).toBeGreaterThan(0.6);
    expect(town.news).toHaveLength(12);
  });

  it('a file goes through a door one after the other, and people from both sides get through it', () => {
    const town = new Town([ground(), ...wall(1)]);
    for (let i = 0; i < 6; i += 1) town.add((i % 3) - 1, 3 + Math.floor(i / 3)).send(errand((i % 3) * 1.5 - 1.5, -5 - Math.floor(i / 3) * 1.5), town);
    expect(closest(town, 20)).toBeGreaterThan(0.5);
    expect(town.news.filter((n) => n.endsWith('arrived'))).toHaveLength(6);
    const both = new Town([ground(), ...wall(1.2)]);
    for (let i = 0; i < 6; i += 1) both.add((i % 3) - 1, i < 3 ? 3 : -3).send(errand((i % 3) * 1.5 - 1.5, i < 3 ? -5 : 5), both);
    both.pass(30);
    expect(both.news.filter((n) => n.endsWith('arrived'))).toHaveLength(6);
  });

  it('goes round those who stand about, who do not step aside', () => {
    const town = new Town([ground()]);
    for (let i = 0; i < 9; i += 1) town.people.push({ x: (i - 4) * 0.65, z: 0, vx: 0, vz: 0, radius: 0.3 });
    const w = town.add(0, 5);
    w.send(errand(0, -5), town);
    let least = Infinity;
    town.pass(16, () => { for (const p of town.people) least = Math.min(least, from(w, p.x, p.z)); });
    expect(w.status).toBe('arrived');
    expect(least).toBeGreaterThan(0.55);
  });

  it('sees in time that those who stand about leave no gap, and goes round them without a stop', () => {
    // Too little room between any two of them, though nearly enough.
    for (const gap of [0.7, 0.9, 1.1, 1.25]) {
      const town = new Town([ground()]);
      for (let i = 0; i < 5; i += 1) town.people.push({ x: (i - 2) * gap, z: 0, vx: 0, vz: 0, radius: 0.3 });
      const w = town.add(0.1, 6);
      w.send(errand(0, -5), town);
      let least = Infinity;
      let slowest = Infinity;
      town.pass(14, () => {
        for (const p of town.people) least = Math.min(least, from(w, p.x, p.z));
        if (town.steps > 60 && w.feet.z > -3) slowest = Math.min(slowest, w.speed);
      });
      expect(w.status, `${gap}`).toBe('arrived');
      expect(least, `${gap}`).toBeGreaterThan(0.6);
      expect(slowest, `${gap}`).toBeGreaterThan(0.3);
    }
  });

  it('gets to a place close before a wall, however fast, while somebody is about who is not in the way', () => {
    for (const fast of [1.4, 4]) {
      const town = new Town([ground(), box('wall', [-3, 0, 5], [3, 3, 5.2])]);
      const [w] = [town.add(0.6, 0), town.add(2.4, 2)];
      w.send(errand(0, 4.68, { fast }), town);
      town.pass(5);
      expect(w.status).toBe('arrived');
      expect(from(w, 0, 4.68)).toBeLessThan(0.15);
    }
  });

  it('gets to a place between others who stand close to it', () => {
    const town = new Town([ground()]);
    for (const [x, z] of [[4, -1.1], [4, 1.1], [2.6, 0], [3, 0.9]] as const) town.people.push({ x, z, vx: 0, vz: 0, radius: 0.3 });
    const w = town.add(-4, 0);
    w.send(errand(4, 0), town);
    town.pass(12);
    expect(w.status).toBe('arrived');
    expect(from(w, 4, 0)).toBeLessThanOrEqual(0.1);
  });

  it('twenty sent to one place stand round it, each as near as it gets', () => {
    const town = new Town([ground()]);
    for (let i = 0; i < 20; i += 1) town.add(6 * Math.cos((i / 10) * Math.PI), 6 * Math.sin((i / 10) * Math.PI)).send(errand(0, 0), town);
    expect(closest(town, 25)).toBeGreaterThan(0.5);
    expect(town.news.sort()).toEqual(Array.from({ length: 20 }, (_, i) => `${i} arrived`).sort());
    expect(Math.max(...town.walkers.map((w) => from(w, 0, 0)))).toBeLessThan(2.6);
  });

  it('eight sent to one place all come to rest round it', () => {
    const town = new Town([ground()]);
    for (let i = 0; i < 8; i += 1) town.add(5 * Math.cos((i / 4) * Math.PI), 5 * Math.sin((i / 4) * Math.PI)).send(errand(0, 0), town);
    expect(closest(town, 20)).toBeGreaterThan(0.5);
    expect(town.news).toHaveLength(8);
    for (const w of town.walkers) {
      expect(w).toMatchObject({ status: 'arrived', rests: true });
      expect(from(w, 0, 0)).toBeLessThan(1.6);
    }
  });
});
