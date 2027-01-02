/**
 * The light volume's stale bricks under a moving eye (voxel-light-volume-following.ts), on the volume's own order and
 * settle rule driven as its update drives them (a dispatch a step: bricks entering the level-0 window stale from nothing,
 * leaving it dropped, a share taken and each settled after its updates):
 *
 * - an eye orbiting without end keeps new bricks entering the window's leading rows, so the stale set is seldom empty;
 *   with the rule the volume counts as settled round it again and again (only young edge rows stale);
 * - nearest first alone starved a far coarse brick for as long as new rows came nearer; the order takes it once it has
 *   waited half the bound;
 * - what keeps it unsettled: a stale brick nearer the eye than the edge rows, the windows still; an edge row waiting long does not;
 * - a start (the whole window stale at once, all of it waiting past the bound within a second): the bricks round the eye
 *   still have their first update within a few hundred dispatches; with waiting first alone they waited behind the
 *   window's thousands in the order they were found.
 */
import { describe, expect, it } from 'vitest';

import { StaleTurns, VOLUME_FOLLOW_EDGE_SHARE, VOLUME_ORDER_AHEAD, VOLUME_OVERDUE_SHARE, volumeAtWindowEdge, volumeFollowingOnly, volumeStaleOrder, type StaleBrick } from './voxel-light-volume-following';
import { VOLUME_WINDOW_BRICKS } from './voxel-light-volume-layout';
import { brickM } from './voxel-light-volume-windows';

type B = { level: number; bx: number; by: number; bz: number; slot: number; updates: number; staleAt: number };

const BOUND = 64;
const SETTLE = 8;
const DIMS = [24, 6, 24];
/** Metres a side of a level-0 brick. */
const brickM0 = brickM(0);

/** The orbit: a level-0 window following an eye round a circle, a brick a column at y 0, `n` bricks updated a dispatch. */
function orbit(steps: number, n: number, rule: boolean): { settledSteps: number; emptySteps: number; staleMin: number } {
  const bricks = new Map<string, B>();
  const stale = new Set<B>();
  const origin = [0, 0, 0];
  let moved = -Infinity;
  let settledSteps = 0;
  let emptySteps = 0;
  let staleMin = Infinity;
  for (let clock = 0; clock < steps; clock++) {
    // 2 m bricks, an orbit of 60 m radius at 6 m/s and 30 dispatches a second.
    const a = (clock * 0.1) / 30;
    const eye = [30 * Math.cos(a), 0.5, 30 * Math.sin(a)];
    const o = [Math.floor(eye[0]!) - DIMS[0]! / 2, -1, Math.floor(eye[2]!) - DIMS[2]! / 2];
    if (o[0] !== origin[0] || o[2] !== origin[2]) {
      origin[0] = o[0]!;
      origin[1] = o[1]!;
      origin[2] = o[2]!;
      moved = clock;
      for (const [k, b] of bricks) if (b.bx < o[0]! || b.bx >= o[0]! + DIMS[0]! || b.bz < o[2]! || b.bz >= o[2]! + DIMS[2]!) {
        bricks.delete(k);
        stale.delete(b);
      }
      for (let x = o[0]!; x < o[0]! + DIMS[0]!; x++) for (let z = o[2]!; z < o[2]! + DIMS[2]!; z++) {
        const k = `${x},${z}`;
        if (bricks.has(k)) continue;
        const b: B = { level: 0, bx: x, by: 0, bz: z, slot: 1, updates: 0, staleAt: clock };
        bricks.set(k, b);
        stale.add(b);
      }
    }
    for (const b of volumeStaleOrder(stale, eye.map((v) => v * 2), clock, BOUND / 2, n)) {
      b.updates++;
      if (b.updates >= SETTLE) stale.delete(b);
    }
    if (clock < 300) continue;
    staleMin = Math.min(staleMin, stale.size);
    if (stale.size === 0) emptySteps++;
    if (stale.size === 0 || (rule && volumeFollowingOnly(stale, clock, moved, BOUND, (b) => volumeAtWindowEdge(b, { origin, dims: DIMS })))) settledSteps++;
  }
  return { settledSteps, emptySteps, staleMin };
}

describe('the light volume under a moving eye', () => {
  it('an endless orbit never empties the stale set; round the moving eye it counts as settled once only young edge rows are stale', () => {
    const steps = 3000;
    const counted = steps - 300;
    const withRule = orbit(steps, 25, true);
    const without = orbit(steps, 25, false);
    // New rows keep entering: nothing stale is rare (what kept E6 unsettled), and by that alone it is seldom settled.
    expect(withRule.emptySteps).toBeLessThan(counted / 10);
    expect(without.settledSteps).toBe(withRule.emptySteps);
    // With the rule it is settled most of the time the update keeps up.
    expect(withRule.settledSteps).toBeGreaterThan(counted * 0.8);
    // An update that cannot keep up (ten bricks a dispatch) is never settled: the rows wait past the bound.
    expect(orbit(steps, 10, true).settledSteps).toBe(0);
  });

  it('a far brick waiting is taken once it has waited half the bound, though new bricks keep coming nearer', () => {
    const far: B = { level: 3, bx: 40, by: 0, bz: 40, slot: 1, updates: 0, staleAt: 0 };
    const stale = new Set<B>([far]);
    let takenAt: number | null = null;
    let nearestTakenAt: number | null = null;
    for (let clock = 0; clock < 200; clock++) {
      // Twenty new level-0 bricks next to the eye every dispatch; ten taken a dispatch.
      for (let k = 0; k < 20; k++) stale.add({ level: 0, bx: k, by: 0, bz: clock, slot: 1, updates: 0, staleAt: clock });
      const list = volumeStaleOrder(stale, [0, 0, clock * 2], clock, BOUND / 2, 10);
      if (takenAt === null && list.includes(far)) takenAt = clock;
      // Nearest first alone (no brick ever counts as waiting long).
      if (nearestTakenAt === null && volumeStaleOrder(stale, [0, 0, clock * 2], clock, Infinity, 10).includes(far)) nearestTakenAt = clock;
      for (const b of list) if (b !== far) stale.delete(b);
    }
    expect(takenAt).toBe(BOUND / 2);
    expect(nearestTakenAt).toBeNull();
    // A brick with no slot is never listed.
    expect(volumeStaleOrder([{ ...far, slot: -1 }], [0, 0, 0], 1000, 1, 10)).toEqual([]);
  });

  it('what keeps it unsettled: a stale brick inside the edge rows, the windows still; an edge row waiting long does not', () => {
    const box = { origin: [10, 0, 10], dims: DIMS };
    const edge = Math.round(DIMS[0]! * VOLUME_FOLLOW_EDGE_SHARE);
    const at = (bx: number, bz: number, staleAt: number): StaleBrick => ({ level: 0, bx, by: 0, bz, slot: 1, updates: 0, staleAt });
    expect(volumeAtWindowEdge(at(10, 20, 0), box)).toBe(true);
    expect(volumeAtWindowEdge(at(10 + DIMS[0]! - 1, 20, 0), box)).toBe(true);
    expect(volumeAtWindowEdge(at(10 + edge, 10 + edge, 0), box)).toBe(false);
    const rows = [at(10, 15, 90), at(33, 20, 95), at(20, 10, 99)];
    const atEdge = (b: StaleBrick): boolean => volumeAtWindowEdge(b, box);
    expect(volumeFollowingOnly(rows, 100, 99, BOUND, atEdge)).toBe(true);
    expect(volumeFollowingOnly([...rows, at(22, 22, 99)], 100, 99, BOUND, atEdge)).toBe(false);
    expect(volumeFollowingOnly([...rows, at(10, 16, 100 - 5 * BOUND)], 100, 99, BOUND, atEdge)).toBe(true);
    expect(volumeFollowingOnly(rows, 100, 100 - BOUND, BOUND, atEdge)).toBe(false);
  });

  it('a start: every brick of the window stale at once, the bricks round the eye are lit first, not after the window', () => {
    // A level-0 window of 48 × 4 × 48 bricks found row by row (as the look queue finds them), all stale from dispatch 0;
    // the eye in its middle; ten bricks a dispatch (a slow start's share), each settled after its updates.
    const stale = new Set<B>();
    for (let x = 0; x < 48; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 48; z++) stale.add({ level: 0, bx: x, by: y, bz: z, slot: 1, updates: 0, staleAt: 0 });
    const eye = [24 * 2, 1 * 2, 24 * 2];
    const round = [...stale].filter((b) => Math.max(Math.abs(b.bx - 24), Math.abs(b.by - 1), Math.abs(b.bz - 24)) <= 4);
    expect(round.length).toBe(4 * 9 * 9);
    let allLitAt: number | null = null;
    let lateTaken = 0;
    for (let clock = 0; clock < 2000 && allLitAt === null; clock++) {
      const list = volumeStaleOrder(stale, eye, clock, BOUND / 2, 10);
      expect(list.length).toBe(10);
      expect(new Set(list).size).toBe(10);
      for (const b of list) {
        if (clock >= BOUND / 2 && Math.max(Math.abs(b.bx - 24), Math.abs(b.bz - 24)) > 20) lateTaken++;
        b.updates++;
        if (b.updates >= SETTLE) stale.delete(b);
      }
      if (round.every((b) => b.updates > 0)) allLitAt = clock;
    }
    // Every brick round the eye has its first update while the window's far bricks still wait their turn: within the
    // dispatches its share of nearest first takes to settle them in turn (under 324 × 8 / 5).
    expect(allLitAt).not.toBeNull();
    expect(allLitAt!).toBeLessThan(Math.ceil((round.length * SETTLE) / (10 * (1 - VOLUME_OVERDUE_SHARE))));
    // The far bricks waiting are taken meanwhile too (waiting first keeps its share).
    expect(lateTaken).toBeGreaterThan(0);
  });

  it('reuses scratch buffers cleanly across repeated calls with coarse-before-fine and overdue ordering', () => {
    const coarseNear: B = { level: 1, bx: 0, by: 0, bz: 0, slot: 1, updates: 0, staleAt: 20 };
    const fineNear: B = { level: 0, bx: 0, by: 0, bz: 0, slot: 2, updates: 0, staleAt: 20 };
    const fineOld: B = { level: 0, bx: 10, by: 0, bz: 0, slot: 3, updates: 0, staleAt: 0 };
    const first = volumeStaleOrder([fineNear, coarseNear, fineOld], [0, 0, 0], 50, 20, 2, 0.5);
    expect(first).toEqual([fineOld, coarseNear]);
    // A second call with a smaller set must not retain entries from the first call.
    const second = volumeStaleOrder([fineNear], [0, 0, 0], 50, 20, 5, 0.5);
    expect(second).toEqual([fineNear]);
  });

  it('matches the reference full-sort two-pass ordering across 200 deterministic randomized cases', () => {
    const refOrder = (stale: readonly B[], eye: readonly number[], clock: number, overdue: number, n: number, share: number): B[] => {
      if (n <= 0) return [];
      const ex = Math.floor(eye[0]! / 2);
      const ey = Math.floor(eye[1]! / 2);
      const ez = Math.floor(eye[2]! / 2);
      const gap = (lo: number, len: number, v: number): number => (v < lo ? lo - v : v >= lo + len ? v - lo - len + 1 : 0);
      const dist = (b: B): number => {
        const span = 1 << b.level;
        return Math.max(gap(b.bx * span, span, ex), gap(b.by * span, span, ey), gap(b.bz * span, span, ez));
      };
      const eligible = stale.filter((b) => b.slot >= 0);
      const late = eligible.filter((b) => clock - b.staleAt >= overdue).sort((a, b) => a.staleAt - b.staleAt);
      const lateLimit = Math.min(n, Math.ceil(n * share));
      const out = late.slice(0, lateLimit);
      const maxReach = Math.max(...VOLUME_WINDOW_BRICKS);
      if (out.length < n) {
        const taken = new Set(out);
        const byNear = eligible
          .filter((b) => !taken.has(b))
          .map((b, idx) => ({ b, d: Math.min(maxReach, dist(b)), coarse: b.level > 0 ? 0 : 1, idx }))
          .sort((a, b) => a.d - b.d || a.coarse - b.coarse || a.idx - b.idx);
        for (const item of byNear) {
          out.push(item.b);
          if (out.length >= n) break;
        }
      }
      return out;
    };
    let seed = 0x9e3779b9;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const shares = [0, 0.25, 0.5, 0.75, 1];
    for (let c = 0; c < 200; c++) {
      const count = c === 0 ? 0 : 1 + Math.floor(rand() * 80);
      const bricks: B[] = [];
      for (let i = 0; i < count; i++) {
        const level = c === 1 ? 0 : Math.floor(rand() * 4);
        const satZero = c === 2;
        const bx = satZero ? 0 : Math.floor((rand() - 0.5) * 40);
        const by = satZero ? 0 : Math.floor((rand() - 0.5) * 8);
        const bz = satZero ? 0 : Math.floor((rand() - 0.5) * 40);
        const slot = rand() < 0.15 ? -1 : i;
        const staleAt = Math.floor(rand() * 6); // heavy ties on staleAt
        bricks.push({ level, bx, by, bz, slot, updates: 0, staleAt });
      }
      const eye = [Math.floor((rand() - 0.5) * 20), Math.floor((rand() - 0.5) * 6), Math.floor((rand() - 0.5) * 20)];
      const clock = 4 + Math.floor(rand() * 6);
      const overdue = Math.floor(rand() * 6);
      const n = c === 3 ? 0 : c === 4 ? 1 : Math.floor(rand() * 20);
      const share = c === 5 ? 0 : c === 6 ? 1 : shares[Math.floor(rand() * shares.length)]!;
      const got = volumeStaleOrder(bricks, eye, clock, overdue, n, share);
      const want = refOrder(bricks, eye, clock, overdue, n, share);
      expect(got, `case ${c} (n=${n}, share=${share}, overdue=${overdue}, clock=${clock})`).toEqual(want);
    }
  });

  it('tightens capDist dynamically across dense near/coarse/far distances and matches full sort with overdue overlap', () => {
    const bricks: B[] = [];
    // Populate heavy near (d=0..2) and far (d=5..20) bricks with coarse + fine + overlapping overdue bricks.
    for (let i = 0; i < 30; i++) bricks.push({ level: 0, bx: 15, by: 0, bz: i, slot: 1, updates: 0, staleAt: 0 });
    for (let d = 0; d < 20; d++) {
      for (let k = 0; k < 6; k++) {
        bricks.push({ level: k % 2 === 0 ? 1 : 0, bx: d, by: 0, bz: 0, slot: 1, updates: 0, staleAt: k < 2 ? 0 : 10 });
      }
    }
    const eye = [0, 0, 0];
    const clock = 12;
    const overdue = 6;
    const n = 12;
    const got = volumeStaleOrder(bricks, eye, clock, overdue, n, 0.5);
    expect(got).toHaveLength(n);
    expect(new Set(got).size).toBe(n);
    // First half must be overdue (staleAt=0), second half must be nearest eligible bricks not already taken.
    for (let i = 0; i < 6; i++) expect(got[i]!.staleAt).toBe(0);
    // Confirm reference parity including coarse-before-fine at each distance.
    const taken = new Set(got.slice(0, 6));
    const nearExpected = bricks
      .filter((b) => !taken.has(b))
      .map((b, idx) => {
        const span = 1 << b.level;
        const d = Math.max(0, b.bx * span > 0 ? b.bx * span : 0, b.bz * span > 0 ? b.bz * span : 0);
        return { b, d, coarse: b.level > 0 ? 0 : 1, idx };
      })
      .sort((a, b) => a.d - b.d || a.coarse - b.coarse || a.idx - b.idx)
      .slice(0, 6)
      .map((x) => x.b);
    expect(got.slice(6)).toEqual(nearExpected);
  });
});

describe('an order made several dispatches ahead', () => {
  const row = (n: number, staleAt = 0): B[] => Array.from({ length: n }, (_, i) => ({ level: 0, bx: i, by: 0, bz: 0, slot: 1, updates: 0, staleAt }));

  it('takes the same bricks again until they have settled, then the ones behind them, on one order', () => {
    const bricks = row(40, 100);
    const stale = new Set(bricks);
    const turns = new StaleTurns<B>();
    expect(turns.take(stale, [0, 0, 0], 100, 32, 10)).toEqual(bricks.slice(0, 10));
    expect(turns.take(stale, [0, 0, 0], 101, 32, 10)).toEqual(bricks.slice(0, 10));
    for (const b of bricks.slice(0, 4)) stale.delete(b);
    expect(turns.take(stale, [0, 0, 0], 102, 32, 10)).toEqual(bricks.slice(4, 14));
    expect(turns.made).toBe(1);
    // What went stale since then nearest the eye has its place with the next order.
    const near = { level: 1, bx: 0, by: 0, bz: 0, slot: 1, updates: 0, staleAt: 102 };
    stale.add(near);
    expect(turns.take(stale, [0, 0, 0], 100 + VOLUME_ORDER_AHEAD - 1, 32, 10)).not.toContain(near);
    expect(turns.take(stale, [0, 0, 0], 100 + VOLUME_ORDER_AHEAD, 32, 10)).toContain(near);
    expect(turns.made).toBe(2);
  });

  it('is made anew when it runs out and when the eye comes into another brick', () => {
    const bricks = row(40, 100);
    const stale = new Set(bricks);
    const turns = new StaleTurns<B>();
    turns.take(stale, [0, 0, 0], 100, 32, 10);
    for (const b of bricks.slice(0, 15)) stale.delete(b);
    expect(turns.take(stale, [0, 0, 0], 101, 32, 10)).toEqual(bricks.slice(15, 25));
    expect(turns.made).toBe(2);
    const far = brickM0 * 39;
    expect(turns.take(stale, [far, 0, 0], 102, 32, 10)).toEqual([...bricks.slice(30, 40)].reverse());
    expect(turns.made).toBe(3);
  });

  it('gives those waiting long their share of each dispatch and no more, and lists each brick once', () => {
    const near = row(30, 100);
    const far = row(30, 0).map((b) => ({ ...b, bx: b.bx + 100 }));
    const stale = new Set([...near, ...far]);
    const turns = new StaleTurns<B>();
    for (let clock = 100; clock < 100 + VOLUME_ORDER_AHEAD; clock++) {
      const list = turns.take(stale, [0, 0, 0], clock, 32, 10);
      expect(new Set(list).size).toBe(10);
      expect(list.filter((b) => b.staleAt === 0)).toHaveLength(Math.ceil(10 * VOLUME_OVERDUE_SHARE));
      for (const b of list) stale.delete(b);
    }
    // Nothing near is left: the ones waiting long have all of it. A brick without a place is never listed.
    for (const b of near) stale.delete(b);
    expect(turns.take(stale, [0, 0, 0], 110, 32, 6)).toHaveLength(6);
    expect(turns.take(new Set([{ ...near[0]!, slot: -1 }]), [0, 0, 0], 200, 32, 6)).toEqual([]);
  });
});
