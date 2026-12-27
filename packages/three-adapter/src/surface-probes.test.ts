/**
 * The live probes through changes of their scene (`surface-probes.ts`): the
 * light a probe keeps as the probes are placed again, those that stood
 * inside geometry, the marks of many boxes at once against a test of every
 * probe, and a bake's saved light given a few bricks a step while the probes
 * go on updating.
 */
import { describe, expect, it } from 'vitest';

import { LatticeIndex, ProbeMarks, brickSide, latticeKey } from './probe-bricks';
import { packProbeWords } from './surface-probe-pass';
import { PROBE_SLOT_WORDS, SKY_WORDS } from './surface-probe-wgsl';
import { LiveProbes, PROBE_AXES_AT, PROBE_FLOATS, PROBE_MIN_UPDATES, PROBE_MOVED_AT, PROBE_UPDATES_AT, liveProbeTileKey, type ProbePlacement, type SavedProbeGrid } from './surface-probes';
import type { Steps } from './steps';

const SPACING = 1;
const SIDE = brickSide(SPACING, 0);

function random(seed: number): () => number {
  let s = seed;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** `nx` × `nz` of the finest bricks side by side, solid where `solid` says so. */
function floor(key: string, nx: number, nz: number, solid: (p: readonly number[]) => boolean = () => false): ProbePlacement {
  const marks = new ProbeMarks(SPACING);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) marks.mark([(x + 0.5) * SIDE, 0.5 * SIDE, (z + 0.5) * SIDE], [(x + 0.5) * SIDE, 0.5 * SIDE, (z + 0.5) * SIDE], 0);
  return { key, geometry: () => ({ marks: marks.finish(), solid: { solid } }) };
}

/** Every stale probe lit, all with the light `c`, until none is. */
function settle(live: LiveProbes, c: number): void {
  for (let n = 0; !live.isSettled; n += 1) {
    if (n > 500) throw new Error('the probes never settle');
    const probes = live.plan([0, 0, 0], n);
    const values = new Float32Array(probes.length * PROBE_FLOATS);
    probes.forEach((_, k) => {
      values.fill(c, k * PROBE_FLOATS, k * PROBE_FLOATS + 12);
      values[k * PROBE_FLOATS + PROBE_UPDATES_AT] = 1;
    });
    live.accept(probes, values, true, n);
  }
}

/** The probes marked since they were settled, by a plan of them all. */
function marked(live: LiveProbes): number[] {
  const out = new Set<number>();
  for (let n = 0; !live.isSettled && n < 400; n += 1) {
    const probes = live.plan([0, 0, 0], n);
    const values = new Float32Array(probes.length * PROBE_FLOATS);
    probes.forEach((i, k) => {
      out.add(i);
      values.set(live.state.subarray(i * PROBE_FLOATS, (i + 1) * PROBE_FLOATS), k * PROBE_FLOATS);
    });
    live.accept(probes, values, true, n);
  }
  return [...out].sort((a, b) => a - b);
}

describe('the live probes as their scene changes', () => {
  it('an index of lattice points says what a map says, near the middle and far out, and nothing of a point never put in', () => {
    const rnd = random(3);
    const at = (far: number): number => Math.floor((rnd() * 2 - 1) * far);
    const key = (i: number): number => (i % 4 === 0 ? latticeKey(at(900_000), at(1000), at(900_000)) : latticeKey(at(24), at(24), at(24)));
    const keys = [...new Set(Array.from({ length: 30_000 }, (_, i) => key(i)))];
    // A corner of the lattice has the key 0: a point as any other.
    keys.push(latticeKey(-(2 ** 20), -(2 ** 10), -(2 ** 20)));
    const index = new LatticeIndex(keys.length);
    const map = new Map<number, number>();
    keys.forEach((k, i) => {
      index.set(k, i);
      map.set(k, i);
    });
    for (let i = 0; i < 100; i += 1) {
      index.set(keys[i * 7]!, 5_000_000 + i);
      map.set(keys[i * 7]!, 5_000_000 + i);
    }
    const asked = [...keys, ...Array.from({ length: 30_000 }, (_, i) => key(i))];
    expect(asked.filter((k) => index.get(k) !== (map.get(k) ?? -1))).toEqual([]);
    expect(asked.some((k) => !map.has(k))).toBe(true);
    // Its memory used again: as a new one is. Not for more than it has room for, and not kept for a few.
    const again = LatticeIndex.of(keys.length - 100, index);
    expect(again).toBe(index);
    expect(keys.filter((k) => again.get(k) !== -1)).toEqual([]);
    expect(LatticeIndex.of(keys.length * 4, index)).not.toBe(index);
    expect(LatticeIndex.of(100, index)).not.toBe(index);
  });

  it('a probe a wall stood round is lit once the wall is gone; those that stood free keep their light', () => {
    const live = new LiveProbes(SPACING, 1);
    const wall = (p: readonly number[]): boolean => p[0]! < 1.5;
    live.place(floor('walled', 4, 4, wall));
    settle(live, 0.25);
    const inside = Array.from({ length: live.count }, (_, i) => i).filter((i) => !live.probeLit(i));
    expect(inside.length).toBeGreaterThan(0);

    live.place(floor('open', 4, 4));
    expect(live.isSettled).toBe(false);
    const again = marked(live);
    // Those in the first two columns of points, and no other.
    const first = Array.from({ length: live.count }, (_, i) => i).filter((i) => live.positions[i * 3]! < 1.5);
    expect(again).toEqual(first);
    expect(first.length).toBe(inside.length);
    for (let i = 0; i < live.count; i += 1) {
      expect(live.probeLit(i)).toBe(true);
      if (!first.includes(i)) expect(live.state[i * PROBE_FLOATS]).toBe(0.25);
    }
    // The wall built again: none of what is inside waits for light.
    live.place(floor('walled again', 4, 4, wall));
    expect(live.isSettled).toBe(true);
  });

  it('placed again and again while they are lit and seeded: each keeps what it holds by then, and is what one placed there from the start is', () => {
    const rnd = random(5);
    const live = new LiveProbes(SPACING, 1);
    /** Floors of bricks, a wall in each, on ground that reaches over their lowest points here and there: those are lifted, those in the wall dropped. */
    const scene = (k: number): ProbePlacement => {
      const nx = 14 + ((k * 5) % 9);
      const wall = 3 + ((k * 7) % 20);
      const ground = (p: readonly number[]): number => [-0.5, 0.1, 0.3][(Math.floor(p[0]! / 5) + 30 + k) % 3]!;
      const inWall = (p: readonly number[]): boolean => p[0]! > wall && p[0]! < wall + 1.6;
      const marks = new ProbeMarks(SPACING);
      for (let z = 0; z < 22; z += 1) for (let x = 0; x < nx; x += 1) marks.mark([(x + 0.5) * SIDE, 0.5 * SIDE, (z + 0.5) * SIDE], [(x + 0.5) * SIDE, 0.5 * SIDE, (z + 0.5) * SIDE], 0);
      return { key: `${k}`, geometry: () => ({ marks: marks.finish(), solid: { solid: (p) => inWall(p) || p[1]! < ground(p), ground: (p) => (inWall(p) ? null : ground(p)) } }) };
    };
    /** Each probe by its brick's point: one lifted has the name it had. */
    const namesOf = (of: LiveProbes): string[] => {
      const out: string[] = [];
      for (const g of of.grids) for (let l = 0; l < 4 ** 3; l += 1) out[of.lattice[g.at + l]!] = [l % 4, (l >> 2) % 4, l >> 4].map((n, a) => g.min[a]! + (n * (g.max[a]! - g.min[a]!)) / 3).join();
      return out;
    };
    /** Some probes take light of their own. */
    let light = 0;
    const lit = (): void => {
      const probes = Uint32Array.from({ length: 6 }, () => Math.floor(rnd() * live.count)).filter((i) => live.probeLit(i));
      const values = new Float32Array(probes.length * PROBE_FLOATS);
      probes.forEach((p, n) => {
        values.fill((light += 1), n * PROBE_FLOATS, (n + 1) * PROBE_FLOATS);
        values[n * PROBE_FLOATS + PROBE_MOVED_AT] = live.state[p * PROBE_FLOATS + PROBE_MOVED_AT]!;
      });
      live.accept(probes, values, false, 0);
    };
    /** A bake's light for every grid, with walls between its points here and there. */
    const seeding = (): Steps<void> => {
      const by = new Map(live.grids.map((g) => [liveProbeTileKey(g), g]));
      const read = (_l: number, of: Float32Array, walls: Float32Array): { filled: boolean } => {
        of.fill(0.25);
        for (let a = 0; a < 3; a += 1) walls.set([rnd() < 0.3 ? 1 : 0, rnd()], a * 2);
        return { filled: false };
      };
      return live.seedSteps((key) => {
        const g = by.get(key);
        return g === undefined ? null : { min: g.min, max: g.max, resolution: g.resolution, read };
      });
    };
    let names: string[] = [];
    let during = 0;
    for (let k = 0; k < 9; k += 1) {
      const { layout } = live;
      // The array they are in until the placement is put in: it holds then what they held last.
      const before = live.state;
      const wasLit = names.map((_, i) => live.probeLit(i));
      const had = new Map(names.map((name, i) => [name, i]));
      const seed = seeding();
      for (const steps = live.placeSteps(scene(k)); steps.next().done !== true; during += 1) {
        expect(live.layout).toBe(layout);
        if (live.count > 0) lit();
        // Two probes in three have no light of their own yet: the bake's comes a few grids at a time.
        if (during % 5 === 0) seed.next();
      }
      const fresh = new LiveProbes(SPACING, 1);
      fresh.place(scene(k));
      names = namesOf(live);
      expect(names).toEqual(namesOf(fresh));
      const count = { wrong: [] as string[], kept: 0, walls: 0, lifted: 0, dropped: 0 };
      for (let i = 0; i < live.count; i += 1) {
        if (live.probeLit(i) !== fresh.probeLit(i) || live.probeMoved(i) !== fresh.probeMoved(i)) count.wrong.push(`${names[i]!} is not what it would be`);
        if (live.probeMoved(i)) count.lifted += 1;
        if (!live.probeLit(i)) count.dropped += 1;
        const o = had.get(names[i]!);
        // One that was in a wall had no light to keep, one in a wall now needs none.
        const keeps = o !== undefined && wasLit[o]! && live.probeLit(i);
        const now = live.state.subarray(i * PROBE_FLOATS, (i + 1) * PROBE_FLOATS);
        const was = keeps ? before.subarray(o * PROBE_FLOATS, (o + 1) * PROBE_FLOATS) : new Float32Array(PROBE_FLOATS);
        if (now.some((v, c) => c !== PROBE_MOVED_AT && v !== was[c])) count.wrong.push(`${names[i]!} has ${now.join(' ')} for ${was.join(' ')}`);
        if (keeps && was[0] !== 0) count.kept += 1;
        if (keeps && was[0] === 0.25 && was.subarray(PROBE_AXES_AT, PROBE_AXES_AT + 6).some((v) => v > 0)) count.walls += 1;
      }
      expect(count.wrong.slice(0, 5)).toEqual([]);
      expect(count.lifted).toBeGreaterThan(100);
      expect(count.dropped).toBeGreaterThan(100);
      if (k > 0) expect(count.kept).toBeGreaterThan(1000);
      if (k > 0) expect(count.walls).toBeGreaterThan(300);
      for (let n = 0; n < 200; n += 1) lit();
    }
    expect(during).toBeGreaterThan(300);
  });

  it('many boxes mark at once the probes a test of each probe finds in one of them, and none twice', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('wide', 24, 24));
    const rnd = random(11);
    const wide = 24 * SIDE;
    const box = (size: number): { min: number[]; max: number[] } => {
      const c = [rnd() * wide, rnd() * SIDE, rnd() * wide];
      const h = [0, 1, 2].map(() => rnd() * size);
      return { min: c.map((v, k) => v - h[k]!), max: c.map((v, k) => v + h[k]!) };
    };
    const rounds = [
      // A lamp's reach, small things among it and beside it, one round nothing.
      [box(20), ...Array.from({ length: 30 }, () => box(2)), { min: [0.2, 0.2, 0.2], max: [0.3, 0.3, 0.3] }],
      [{ min: [-1, -1, -1], max: [wide + 1, SIDE + 1, wide + 1] }],
      [{ min: [wide + 5, 0, 0], max: [wide + 9, SIDE, wide] }],
      [],
    ];
    for (const boxes of rounds) {
      settle(live, 0.5);
      live.markBoxes(boxes);
      live.sweepMarks(() => true);
      const want: number[] = [];
      for (let i = 0; i < live.count; i += 1) {
        const p = live.positions.subarray(i * 3, i * 3 + 3);
        if (boxes.some(({ min, max }) => [0, 1, 2].every((k) => p[k]! >= min[k]! && p[k]! <= max[k]!))) want.push(i);
      }
      expect(live.diagnostics().stale).toBe(want.length);
      expect(marked(live)).toEqual(want);
    }
    settle(live, 0.5);
    live.markBoxes(null);
    live.sweepMarks(() => true);
    expect(live.diagnostics().stale).toBe(live.count);
  });

  it('an update takes the probes nearest any eye first, and orders them again once one of them is elsewhere', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('long', 40, 2));
    const far = 40 * SIDE - 1;
    const nearest = (eyes: readonly number[], i: number): number => {
      const p = live.positions.subarray(i * 3, i * 3 + 3);
      let least = Infinity;
      for (let e = 0; e < eyes.length; e += 3) least = Math.min(least, Math.hypot(p[0]! - eyes[e]!, p[1]! - eyes[e + 1]!, p[2]! - eyes[e + 2]!));
      return least;
    };
    let n = 0;
    const planned = (eyes: readonly number[]): number[] => {
      const taken = Array.from(live.plan(eyes, n));
      n += 1;
      expect(taken.length).toBeGreaterThan(0);
      expect(taken.length).toBeLessThan(live.count);
      // None left out is nearer than one taken.
      const least = Math.max(...taken.map((i) => nearest(eyes, i)));
      const out = Array.from({ length: live.count }, (_, i) => i).filter((i) => !taken.includes(i));
      expect(Math.min(...out.map((i) => nearest(eyes, i)))).toBeGreaterThanOrEqual(least - 1e-4);
      return taken;
    };
    const x = (i: number): number => live.positions[i * 3]!;
    const alone = planned([1, 1, 1]);
    expect(Math.max(...alone.map(x))).toBeLessThan(far / 2);
    // A second player at the far end: probes round both, half of them each.
    const both = planned([1, 1, 1, far, 1, 1]);
    expect(both.some((i) => x(i) > far * 0.75)).toBe(true);
    expect(both.some((i) => x(i) < far * 0.25)).toBe(true);
    expect(both.every((i) => x(i) < far * 0.4 || x(i) > far * 0.6)).toBe(true);
    // It walks to the middle: the next update goes by where it is now.
    expect(planned([1, 1, 1, far / 2, 1, 1]).some((i) => Math.abs(x(i) - far / 2) < 2)).toBe(true);
  });

  it('a frame marks a part of them: none is missed that was marked while others were, and until all are it is not settled', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('wide', 24, 24));
    settle(live, 0.5);
    const wide = 24 * SIDE;
    const at = (from: number, to: number): { min: number[]; max: number[] } => ({ min: [from * wide, -1, -1], max: [to * wide, SIDE + 1, wide + 1] });
    const inside = (boxes: readonly { min: readonly number[]; max: readonly number[] }[]): number[] => {
      const out: number[] = [];
      for (let i = 0; i < live.count; i += 1) if (boxes.some(({ min, max }) => [0, 1, 2].every((k) => live.positions[i * 3 + k]! >= min[k]! && live.positions[i * 3 + k]! <= max[k]!))) out.push(i);
      return out;
    };
    const boxes = [at(0.6, 0.9)];
    live.markBoxes(boxes);
    expect(live.isSettled).toBe(false);
    let frames = 0;
    let most = 0;
    let was = 0;
    const frame = (): void => {
      live.sweepMarks(() => false);
      const now = live.diagnostics();
      expect(now.settled).toBe(false);
      most = Math.max(most, now.stale - was);
      was = now.stale;
      frames += 1;
    };
    frame();
    // One more when the first has begun, where the sweep has been already; and one it lies in.
    for (const b of [at(0, 0.2), at(0.05, 0.1)]) {
      boxes.push(b);
      live.markBoxes([b]);
      frame();
    }
    while (live.marking) frame();
    expect(marked(live)).toEqual(inside(boxes));
    expect(frames).toBeGreaterThan(5);
    expect(most).toBeLessThan(live.count / 4);
    // Placed again before a mark was looked through: the probes that stay are marked all the same, beside those that came.
    settle(live, 0.5);
    const late = at(0.3, 0.5);
    live.markBoxes([late]);
    live.sweepMarks(() => false);
    const places = (): string[] => Array.from({ length: live.count }, (_, i) => live.positions.subarray(i * 3, i * 3 + 3).join());
    const had = new Set(places());
    live.place(floor('wider', 26, 24));
    live.sweepMarks(() => true);
    const stay = new Set(inside([late]));
    expect(stay.size).toBeGreaterThan(0);
    expect(live.diagnostics().stale).toBe(places().filter((p, i) => stay.has(i) || !had.has(p)).length);
    // Marked nearer than what an update was planned for: the next one has them, not only those the ones before set aside.
    settle(live, 0.5);
    live.markBoxes([at(0.8, 0.9)]);
    live.sweepMarks(() => true);
    live.plan([0, 0, 0], 0);
    const near = [at(0, 0.02)];
    live.markBoxes(near);
    live.sweepMarks(() => true);
    const next = live.plan([0, 0, 0], 1);
    expect(next.length).toBeGreaterThan(0);
    expect([...next].filter((i) => !inside(near).includes(i))).toEqual([]);
    // Everything starts over: a mark that waited has nothing to add to it.
    live.markBoxes(null);
    live.restart();
    expect(live.marking).toBe(false);
  });
});

describe("an update's words", () => {
  it('name each probe with where it stands, then hold the sky, the suns\' colour that texels hold only a share of, and the rooms', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('two', 2, 1));
    const sky = Float32Array.from({ length: SKY_WORDS }, (_, i) => i + 0.5);
    const slots = Uint32Array.of(7, 0, live.count - 1);
    for (const rooms of [null, Uint32Array.of(11, 12, 13)]) {
      const p = packProbeWords({ probes: live, slots, sky, sun: [4, 5, 6], rooms });
      // As the shaders read them: the layout first, the rest after it.
      const all = new Uint32Array([...p.layout.words, ...p.tail]);
      const f = new Float32Array(all.buffer);
      slots.forEach((i, s) => {
        const at = p.slotsAt + s * PROBE_SLOT_WORDS;
        expect(all[at]).toBe(i);
        expect([...f.subarray(at + 2, at + 6)]).toEqual([...live.positions.subarray(i * 3, i * 3 + 3), live.reach[i]!]);
      });
      expect([...f.subarray(p.skyAt, p.skyAt + SKY_WORDS)]).toEqual([...sky]);
      expect([...f.subarray(p.skyAt + SKY_WORDS, p.skyAt + SKY_WORDS + 3)]).toEqual([4, 5, 6]);
      if (rooms === null) expect(p.roomsAt).toBe(0);
      else expect([...all.subarray(p.roomsAt)]).toEqual([...rooms]);
    }
  });
});

describe('which grids hold probes that changed', () => {
  const told = (live: LiveProbes): string[] => {
    const out = new Set<string>();
    live.takeChangedGrids((gi) => out.add(live.grids[gi]!.key));
    return [...out].sort();
  };
  const holding = (live: LiveProbes, probes: readonly number[]): string[] => live.grids.filter((g) => live.lattice.subarray(g.at, g.at + 4 ** 3).some((i) => probes.includes(i))).map((g) => g.key).sort();

  it('are told once: those round the probes that took light, also over a placement; a grid is lit once all its probes are', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('wide', 6, 6, (p) => p[0]! < 1.5 && p[1]! < 1.5));
    expect([live.changes, told(live)]).toEqual([false, []]);
    const light = (probes: readonly number[]): void => {
      const values = new Float32Array(probes.length * PROBE_FLOATS);
      probes.forEach((_, k) => {
        values.fill(0.5, k * PROBE_FLOATS, k * PROBE_FLOATS + 12);
        values[k * PROBE_FLOATS + PROBE_UPDATES_AT] = 1;
      });
      live.accept(Uint32Array.from(probes), values, true, 0);
    };
    const some = [3, 200, live.count - 1].filter((i) => live.probeLit(i));
    light(some);
    light(some);
    expect(live.changes).toBe(true);
    expect(told(live)).toEqual(holding(live, some));
    expect([live.changes, told(live)]).toEqual([false, []]);
    const g = live.grids.findIndex((b) => b.level === 0);
    const own = [...new Set(live.lattice.subarray(live.grids[g]!.at, live.grids[g]!.at + 4 ** 3))].filter((i) => live.probeLit(i));
    light(own.slice(1).filter((i) => !some.includes(i)));
    expect(live.gridLit(g)).toBe(some.includes(own[0]!));
    light([own[0]!]);
    expect(live.gridLit(g)).toBe(true);
    // Not taken yet when the probes are placed again: told under the grids there are then.
    const at = own.map((i) => [...live.positions.subarray(i * 3, i * 3 + 3)].join());
    live.place(floor('narrower', 5, 6, (p) => p[0]! < 1.5 && p[1]! < 1.5));
    const now = Array.from({ length: live.count }, (_, i) => i).filter((i) => at.includes([...live.positions.subarray(i * 3, i * 3 + 3)].join()));
    expect(now.length).toBe(own.length);
    expect(told(live)).toEqual(holding(live, now));
  });

  it('a probe a wall came round, or that stood in one that went, is told as changed', () => {
    const inWall = (p: readonly number[]): boolean => p[0]! > 5.5 && p[0]! < 6.5;
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('free', 4, 2));
    settle(live, 0.5);
    told(live);
    live.place(floor('walled', 4, 2, inWall));
    const dropped = Array.from({ length: live.count }, (_, i) => i).filter((i) => !live.probeLit(i));
    expect(dropped.length).toBeGreaterThan(0);
    expect(told(live)).toEqual(holding(live, dropped));
    live.place(floor('free again', 4, 2));
    expect(told(live)).toEqual(holding(live, Array.from({ length: live.count }, (_, i) => i).filter((i) => live.positions[i * 3]! > 5.5 && live.positions[i * 3]! < 6.5)));
    // Placed again as they were: nothing changed.
    live.place(floor('the same', 4, 2));
    expect(told(live)).toEqual([]);
  });
});

describe("a bake's saved light on the live probes", () => {
  /** What a bake saved: every grid's points with the light `c`, none at the points `skip` names. */
  const saved = (live: LiveProbes, c: number, skip: (key: string, l: number) => boolean = () => false): ((key: string) => SavedProbeGrid | null) => {
    const by = new Map(live.grids.map((g) => [liveProbeTileKey(g), g]));
    return (key) => {
      const g = by.get(key);
      if (g === undefined) return null;
      return {
        min: g.min,
        max: g.max,
        resolution: g.resolution,
        read: (l, light) => {
          if (skip(key, l)) return null;
          light.fill(c);
          return { filled: false };
        },
      };
    };
  };

  it('is taken by the probes never lit, and settles them; one updated between the steps keeps the light it was given there', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('wide', 24, 24));
    const layout = live.layout;
    const own = [live.count - 1, live.count - 40];
    const steps = live.seedSteps(saved(live, 0.75));
    let n = 0;
    for (; steps.next().done !== true; n += 1) {
      if (n !== 1) continue;
      const values = new Float32Array(own.length * PROBE_FLOATS).fill(0.1);
      own.forEach((_, k) => (values[k * PROBE_FLOATS + PROBE_UPDATES_AT] = 1));
      live.accept(Uint32Array.from(own), values, false, 0);
    }
    expect(n).toBeGreaterThan(10);
    expect(live.takeSeeded()).toBe(live.count - own.length);
    expect(live.takeSeeded()).toBe(0);
    // Its records are to go to the graphics card again.
    expect(live.layout).toBe(layout + 1);
    for (let i = 0; i < live.count; i += 1) {
      const mine = own.includes(i);
      expect(live.state[i * PROBE_FLOATS]).toBeCloseTo(mine ? 0.1 : 0.75, 6);
      expect(live.state[i * PROBE_FLOATS + PROBE_UPDATES_AT]).toBe(mine ? 1 : PROBE_MIN_UPDATES);
    }
    expect(marked(live)).toEqual([...own].sort((a, b) => a - b));

    // Given again: every probe has light of its own now.
    expect(live.seed(saved(live, 0.9))).toBe(0);
    expect(live.layout).toBe(layout + 1);
  });

  it('settles what was marked before it was given, though no frame had marked those probes yet', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('wide', 24, 24));
    live.markBoxes(null);
    expect(live.marking).toBe(true);
    live.seed(saved(live, 0.75));
    expect(live.isSettled).toBe(true);
    live.sweepMarks(() => true);
    expect(live.diagnostics().stale).toBe(0);
  });

  it('a probe no saved grid has light for waits for the live light; one a neighbouring grid saved takes it from there', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('two', 2, 1));
    const without = live.grids.find((g) => g.level === 0)!;
    const pointsOf = (g: (typeof live.grids)[number]): number[] => [...live.lattice.subarray(g.at, g.at + 4 ** 3)];
    const elsewhere = new Set(live.grids.filter((g) => g !== without).flatMap(pointsOf));
    const alone = [...new Set(pointsOf(without))].filter((i) => !elsewhere.has(i)).sort((x, y) => x - y);
    expect(alone.length).toBeGreaterThan(0);
    expect(alone.length).toBeLessThan(4 ** 3);
    expect(live.seed(saved(live, 0.5, (key) => key === liveProbeTileKey(without)))).toBe(live.count - alone.length);
    expect(marked(live)).toEqual(alone);
  });

  it('a placement put in meanwhile ends it: nothing is written among the new probes', () => {
    const live = new LiveProbes(SPACING, 1);
    live.place(floor('wide', 24, 24));
    const steps = live.seedSteps(saved(live, 0.75));
    for (let i = 0; i < 4; i += 1) steps.next();
    live.place(floor('narrow', 24, 8));
    const { layout } = live;
    const before = live.state.slice();
    expect(steps.next().done).toBe(true);
    expect(live.state).toEqual(before);
    expect(live.layout).toBe(layout);
  });
});
