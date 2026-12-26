/**
 * What a particle of a flock reads of the ones near it: the sums it reads
 * are of the others, wherever the cells' borders fall, in whatever order
 * they were added and however few places the table has.
 */
import { describe, expect, it } from 'vitest';

import { FLOCK_PUSH_MAX, FlockCells, flockCells, type FlockView, type Vec3 } from './index';

interface Bird {
  p: Vec3;
  v: Vec3;
}
const SPEC = { radius: 10, separation: 2, cells: flockCells(64) };
const cellsOf = (birds: readonly Bird[], spec = SPEC, step = 0): FlockCells => {
  const cells = new FlockCells(spec);
  cells.fill(Float32Array.from(birds.flatMap((b) => b.p)), Float32Array.from(birds.flatMap((b) => b.v)), birds.length, step);
  return cells;
};
/** What each bird reads (the view is written over by the next read). */
const readAll = (birds: readonly Bird[], cells = cellsOf(birds)): FlockView[] => birds.map((b) => structuredClone(cells.read(b.p, b.v)));

/** A deterministic scatter of birds (no wall clock, no Math.random). */
function scatter(n: number, spread: number): Bird[] {
  let s = 1;
  const next = (): number => (s = (s * 48271) % 2147483647) / 2147483647 - 0.5;
  return Array.from({ length: n }, () => ({ p: [next() * spread, next() * spread, next() * spread] as Vec3, v: [next() * 20, next() * 4, next() * 20] as Vec3 }));
}

/** The push off every other one, measured one by one: what the near cells stand for. */
function pushOneByOne(birds: readonly Bird[], i: number): number[] {
  const push = [0, 0, 0];
  birds.forEach((b, j) => {
    const way = birds[i]!.p.map((x, k) => (x - b.p[k]!) / SPEC.separation);
    const d = Math.hypot(...way);
    if (j !== i && d > 0 && d < 1) way.forEach((x, k) => (push[k]! += (x * (1 - d)) / d));
  });
  return push.map((x) => x * Math.min(1, FLOCK_PUSH_MAX / Math.hypot(...push)));
}

describe('a flock\'s cells', () => {
  it('a particle alone sees nothing: never itself', () => {
    for (const p of [[0, 0, 0], [3.3, -7.1, 12], [-10, 20, 5]] as Vec3[]) {
      const [view] = readAll([{ p, v: [5, 1, -3] }]);
      expect(view).toEqual({ near: 0, middle: [0, 0, 0], velocity: [0, 0, 0], push: [0, 0, 0] });
    }
  });

  it('one near is seen where it is and going the way it goes, and pushes when closer than the distance kept', () => {
    const [far] = readAll([{ p: [1, 1, 1], v: [0, 0, 0] }, { p: [5, 2, -1], v: [6, -2, 3] }]);
    expect(far!.near).toBeGreaterThan(0);
    // To the size of a step: a 4096th of a cell for the place, a 256th of a cell a second for the velocity.
    [4, 1, -2].forEach((x, k) => expect(far!.middle[k]).toBeCloseTo(x, 2));
    [6, -2, 3].forEach((x, k) => expect(Math.abs(far!.velocity[k]! - x)).toBeLessThan(10 / 256));
    expect(far!.push).toEqual([0, 0, 0]);
    // Half the distance kept away, on its left: pushed right, half as hard as by one touching.
    const [close] = readAll([{ p: [1, 1, 1], v: [0, 0, 0] }, { p: [0, 1, 1], v: [0, 0, 0] }]);
    expect(close!.push[0]).toBeCloseTo(0.5, 3);
    expect(close!.push[1]).toBeCloseTo(0, 3);
    expect(close!.push[2]).toBeCloseTo(0, 3);
  });

  it('is pushed off each of the ones close by, up to three in a cell, whether it is in there with them or not', () => {
    const still = (...places: Vec3[]): Bird[] => places.map((p) => ({ p, v: [0, 0, 0] }));
    // Three round the middle of one near cell, which their middle hides, and one in the cell beside it.
    const birds = still([0.3, 0.2, 0.4], [1.7, 1.5, 0.3], [0.9, 1.6, 1.7], [2.2, 1, 1]);
    const views = readAll(birds);
    birds.forEach((_, i) => pushOneByOne(birds, i).forEach((x, k) => expect(views[i]!.push[k], `${i}, axis ${k}`).toBeCloseTo(x, 1.7)));
  });

  it('two close together far from the others are hardly ever missed, and not for long', () => {
    const places = scatter(64 * 20, 4000);
    const steps = 4;
    let [missed, missedAlways] = [0, 0];
    for (let flock = 0; flock < 20; flock++) {
      const pairs = places.slice(flock * 64, (flock + 1) * 64).flatMap((b) => [b, { ...b, p: [b.p[0] + 0.5, b.p[1], b.p[2]] as Vec3 }]);
      const spec = { ...SPEC, cells: flockCells(pairs.length) };
      const views = Array.from({ length: steps }, (_, step) => readAll(pairs, cellsOf(pairs, spec, step)));
      pairs.forEach((_, i) => {
        const times = views.filter((v) => Math.hypot(...v[i]!.push) === 0).length;
        missed += times;
        if (times === steps) missedAlways += 1;
      });
    }
    expect(missed / (2 * places.length * steps)).toBeLessThan(0.03);
    expect(missedAlways).toBe(0);
  });

  it('reads the same whatever order the particles were added in', () => {
    const birds = scatter(60, 30);
    const back = [...birds].reverse();
    expect(readAll(birds, cellsOf(back))).toEqual(readAll(birds));
  });

  it('what it reads does not jump as a particle crosses from one cell to the next', () => {
    const others = scatter(40, 24);
    const at = (x: number): FlockView => structuredClone(cellsOf([{ p: [x, 1, 1], v: [1, 0, 0] }, ...others]).read([x, 1, 1], [1, 0, 0]));
    // Across a wide cell's border (0) and its middle (5), where the eight cells read change.
    for (const x of [0, 5, 10]) {
      const [a, b] = [at(x - 1e-3), at(x + 1e-3)];
      expect(a.near).toBeGreaterThan(1);
      expect(Math.abs(a.near - b.near)).toBeLessThan(0.02);
      for (let k = 0; k < 3; k++) {
        expect(Math.abs(a.middle[k]! - b.middle[k]!)).toBeLessThan(0.05);
        expect(Math.abs(a.velocity[k]! - b.velocity[k]!)).toBeLessThan(0.05);
      }
    }
  });

  it('cells that share a place in the table are not read: some are missed, none is ever imagined', () => {
    const birds = scatter(60, 30);
    const whole = readAll(birds, cellsOf(birds, { ...SPEC, cells: 1 << 16 }));
    let missed = 0;
    readAll(birds, cellsOf(birds, { ...SPEC, cells: 16 })).forEach((v, i) => {
      expect(v.near).toBeLessThanOrEqual(whole[i]!.near + 1e-6);
      if (v.near < whole[i]!.near - 1e-6) missed += 1;
    });
    expect(missed).toBeGreaterThan(0);
    // With the table a system of that many gets, most of what is near is seen.
    const seen = (views: readonly FlockView[]): number => views.reduce((n, v) => n + v.near, 0);
    expect(seen(readAll(birds)) / seen(whole)).toBeGreaterThan(0.8);
  });

  it('the push of a crowd is bounded, and one on the same spot pushes nowhere', () => {
    const crowd: Bird[] = Array.from({ length: 50 }, (_, i) => ({ p: [0.2 + i * 1e-3, 0, 0] as Vec3, v: [0, 0, 0] as Vec3 }));
    const [view] = readAll([{ p: [0.1, 0, 0], v: [0, 0, 0] }, ...crowd]);
    expect(Math.hypot(...view!.push)).toBeCloseTo(FLOCK_PUSH_MAX, 5);
    const [same] = readAll([{ p: [1, 1, 1], v: [0, 0, 0] }, { p: [1, 1, 1], v: [0, 0, 0] }]);
    expect(same!.push).toEqual([0, 0, 0]);
  });

  it('a system has two places or more for each particle it may hold', () => {
    for (const n of [1, 100, 128, 129, 3000, 262_144]) {
      expect(flockCells(n)).toBeGreaterThanOrEqual(2 * n);
      expect(Math.log2(flockCells(n)) % 1).toBe(0);
    }
  });
});
