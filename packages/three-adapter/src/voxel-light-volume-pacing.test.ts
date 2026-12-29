import { describe, expect, it } from 'vitest';
import { FrameArbiter } from '@thirdlight/shared';
import { FRAME_BUDGET_BY_TIER, gpuPassBudgetMs } from '@thirdlight/project-model';

import { VOLUME_UNDRAWN_MS, VolumePacing, VolumeTurns, volumeBricksFor, volumeDispatchFit } from './voxel-light-volume-pacing';

/** A small deterministic generator (the readings' noise). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** One phase of a modelled GPU: a dispatch costs `fixed` ms (its floor) and `perBrick` ms a brick, for `frames` frames. */
interface Phase {
  readonly fixed: number;
  readonly perBrick: number;
  readonly frames: number;
}

/**
 * Frames of a modelled GPU through its phases: a reading is a dispatch's cost times a noise of ±`noise`, and every
 * `stallEvery`-th reading holds `stallMs` of the frame before it. Returns the bricks a frame and the modelled cost of
 * each frame.
 */
function run(phases: readonly Phase[], opts: { budget: number; noise: number; stallEvery?: number; stallMs?: number; read?: (cost: number) => number }): { bricks: number[]; cost: number[]; pacing: VolumePacing } {
  const pacing = new VolumePacing(32);
  const r = rng(7);
  const bricks: number[] = [];
  const cost: number[] = [];
  let f = 0;
  for (const p of phases) {
    for (let k = 0; k < p.frames; k++, f++) {
      const n = pacing.bricks(opts.budget);
      const c = n * p.perBrick + p.fixed;
      bricks.push(n);
      cost.push(c);
      // One reading in flight: every other frame is timed.
      if (f % 2 === 0) {
        let ms = (opts.read ?? ((x: number) => x))(c) * (1 + (r() * 2 - 1) * opts.noise);
        if ((opts.stallEvery ?? 0) > 0 && f % opts.stallEvery! === 0) ms += opts.stallMs ?? 0;
        pacing.read(n, ms);
      }
    }
  }
  return { bricks, cost, pacing };
}

const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;

describe('the light volume update pacing', () => {
  const budget = gpuPassBudgetMs(FRAME_BUDGET_BY_TIER.low, 'lighting');

  it('takes the live light share of the low tier (3 ms: less would not let it settle)', () => {
    expect(budget).toBeCloseTo(3, 2);
  });

  it('fits a fixed time a dispatch and a cost a brick through readings of different sizes', () => {
    const m = volumeDispatchFit([[10, 2.8 + 0.5], [30, 2.8 + 1.5], [20, 2.8 + 1.0]])!;
    expect(m.floorMs).toBeCloseTo(2.8, 6);
    expect(m.msPerBrick).toBeCloseTo(0.05, 6);
    // One size only: nothing to fit a line through.
    expect(volumeDispatchFit([[20, 3], [20, 3.1]])).toBeNull();
    // The share after the floor at the brick's cost while the floor is under half the share; past that, the floor's
    // own time of work (2.5 ms at 0.0625 ms a brick: 40); where the floor alone takes the share, the share's own bricks.
    expect(volumeBricksFor({ floorMs: 1.5, msPerBrick: 0.05 }, 3.5)).toBe(40);
    expect(volumeBricksFor({ floorMs: 2.5, msPerBrick: 0.0625 }, 3.5)).toBe(40);
    expect(volumeBricksFor({ floorMs: 3.2, msPerBrick: 0.05 }, 3.0)).toBe(60);
  });

  it('gives neighbouring floors neighbouring bricks: no step where the fitted floor crosses the share', () => {
    // The fit's floor wanders by about a third from reading to reading (below): a step in the bricks where it crosses
    // the share (3.4 of 3.5 ms gave 2 bricks, 3.6 gave 70) swung dispatches between a few bricks and many.
    for (const share of [budget, 3.5]) {
      for (const perBrick of [0.02, 0.05, 0.1]) {
        let last = volumeBricksFor({ floorMs: 0, msPerBrick: perBrick }, share);
        let least = last;
        for (let f = 0.01; f <= 2.5 * share; f += 0.01) {
          const n = volumeBricksFor({ floorMs: f, msPerBrick: perBrick }, share);
          // 0.01 ms of floor moves the room by 0.01 ms: under one brick, one with the rounding.
          expect(Math.abs(n - last)).toBeLessThanOrEqual(1);
          least = Math.min(least, n);
          last = n;
        }
        // Never under half the share's bricks (the floor's own time of work at half the share), never past the share's.
        expect(least).toBeGreaterThanOrEqual(Math.floor(share / 2 / perBrick) - 1);
        expect(last).toBe(Math.floor(share / perBrick + 1e-9));
      }
    }
  });

  it('settles the bricks a frame so that the modelled cost of a frame sits at the budget', () => {
    for (const perBrick of [0.021, 0.03, 0.07, 0.24]) {
      const { bricks, cost } = run([{ fixed: 0.4, perBrick, frames: 400 }], { budget, noise: 0.15 });
      const late = cost.slice(200);
      // Within 5 % of the budget over the later frames; a frame past it by at most the probe's quarter of the bricks and the noise.
      expect(Math.abs(mean(late) / budget - 1)).toBeLessThan(0.05);
      expect(Math.max(...late) / budget).toBeLessThan(1.4);
      expect(bricks[0]).toBe(24);
      expect(bricks[399]!).toBeGreaterThan(0);
    }
  });

  it('holds the share over a floor under half of it: 1.2 ms a dispatch and 0.05 ms a brick take about (share − floor) / cost bricks, even after a dear spell', () => {
    // A spell where bricks cost twelve times as much (many lamps in reach) first: a pacing that divides a dispatch's ms
    // by its bricks sinks to one brick there and stays at a few, the floor read as each brick's cost.
    const { bricks, cost } = run([{ fixed: 1.2, perBrick: 0.6, frames: 100 }, { fixed: 1.2, perBrick: 0.05, frames: 300 }], { budget, noise: 0.1 });
    const late = bricks.slice(250);
    const want = (budget - 1.2) / 0.05;
    expect(Math.abs(mean(late) / want - 1)).toBeLessThan(0.2);
    expect(Math.min(...late)).toBeGreaterThan(4);
    expect(Math.abs(mean(cost.slice(250)) / budget - 1)).toBeLessThan(0.05);
  });

  it('over a floor past half the share (2.8 ms) works at least the floor\'s time, even after a dear spell, and runs over by at most the floor', () => {
    const { bricks, cost, pacing } = run([{ fixed: 2.8, perBrick: 0.6, frames: 100 }, { fixed: 2.8, perBrick: 0.05, frames: 300 }], { budget, noise: 0.1 });
    const late = bricks.slice(250);
    const want = 2.8 / 0.05;
    expect(Math.abs(mean(late) / want - 1)).toBeLessThan(0.2);
    expect(Math.min(...late)).toBeGreaterThan(4);
    expect(mean(cost.slice(250))).toBeLessThan(budget + 2.8);
    // The floor as fitted: ±10 % noise on the readings over a ±25 % spread of sizes holds the line's start to about a
    // third (the bricks a frame are what must be right, above, and they move with it without a step).
    expect(pacing.floorMs!).toBeGreaterThan(1.9);
    expect(pacing.floorMs!).toBeLessThan(3.7);
  });

  it('fills a dispatch whose floor alone takes the share (60 Hz) with the share\'s own bricks, not one', () => {
    const { bricks } = run([{ fixed: 3.2, perBrick: 0.05, frames: 400 }], { budget, noise: 0.1 });
    const late = mean(bricks.slice(200));
    expect(late).toBeGreaterThan(0.8 * (budget / 0.05));
    expect(late).toBeLessThan(1.2 * (budget / 0.05));
  });

  it('is not cut down by stalled readings (a reading holding the frame before it)', () => {
    const plain = run([{ fixed: 0.4, perBrick: 0.03, frames: 400 }], { budget, noise: 0.1 });
    const stalled = run([{ fixed: 0.4, perBrick: 0.03, frames: 400 }], { budget, noise: 0.1, stallEvery: 4, stallMs: 6.5 });
    const p = mean(plain.bricks.slice(200));
    const s = mean(stalled.bricks.slice(200));
    // Half the readings hold a whole frame's wait: the bricks a frame stay within a tenth of the unstalled ones.
    expect(Math.abs(s / p - 1)).toBeLessThan(0.1);
  });

  it('follows a cost that really rose (more lamps in reach) within a second of frames', () => {
    const { bricks } = run([{ fixed: 0.4, perBrick: 0.03, frames: 150 }, { fixed: 0.4, perBrick: 0.09, frames: 150 }], { budget, noise: 0 });
    const before = mean(bricks.slice(100, 150));
    const after = mean(bricks.slice(250, 300));
    expect(before / after).toBeGreaterThan(2.6);
    // 30 frames (a second at the low tier's cap) after the rise the cost is within a tenth of the budget.
    expect(Math.abs((mean(bricks.slice(180, 190)) * 0.09 + 0.4) / budget - 1)).toBeLessThan(0.1);
  });

  it('keeps what it knew of a dispatch\'s fixed time through dispatches that all hold as much', () => {
    const known = { floorMs: 0.2, msPerBrick: 0.001 };
    // All as large as each other: both parts dearer alike. (600 bricks cost 0.8 ms by what was known.)
    const dearer = volumeDispatchFit([[600, 1.2], [600, 1.2], [600, 1.2]], known)!;
    expect([dearer.floorMs, dearer.msPerBrick]).toEqual([expect.closeTo(0.3, 9), expect.closeTo(0.0015, 9)]);
    // Nearly so, and what differs is noise: the line through these alone has no slope at all.
    const noisy = [[600, 0.83], [601, 0.77], [600, 0.8], [602, 0.8]] as const;
    expect(volumeDispatchFit(noisy)!.floorMs).toBeGreaterThan(0.7);
    expect(volumeDispatchFit(noisy, known)!.floorMs).toBeCloseTo(0.2, 1);
    // Sizes a quarter to each side of their mean tell a new floor within a few readings all the same.
    const told = [[450, 1.45], [750, 1.75], [450, 1.45], [750, 1.75]] as const;
    let now = known;
    for (let k = 0; k < 3; k++) now = volumeDispatchFit(told, now)!;
    expect(now.floorMs).toBeCloseTo(1, 1);
  });

  it('does not put thousands of bricks into one dispatch after a while with few left', () => {
    const share = 1.2;
    for (const seed of [7, 8, 9]) {
      const r = rng(seed);
      const pacing = new VolumePacing(32);
      const turn = (left: number, k: number): number => {
        const n = Math.min(left, pacing.bricks(pacing.worksEvenly(share) ? share : 2 * share));
        const ms = 0.13 + 0.00135 * n;
        if (k % 2 === 0) pacing.read(n, ms * (1 + (r() * 2 - 1) * 0.06));
        return ms;
      };
      for (let k = 0; k < 100; k++) turn(Infinity, k);
      for (let k = 0; k < 200; k++) turn(600, k);
      // A wall breaks. (A dispatch goes a quarter past the share in its turn.)
      for (let k = 0; k < 100; k++) expect(turn(4000, k)).toBeLessThan(1.4 * share);
    }
  });

  it.each([1.5, 2.7, 4])('keeps to its share on a card so busy that every reading is as long as what it has to do before (%s ms)', (busy) => {
    const r = rng(7);
    const pacing = new VolumePacing(32);
    const turns = (count: number, left: number, before: number): number[] => Array.from({ length: count }, (_, k) => {
      const n = Math.min(left, pacing.bricks(budget));
      const ms = (0.1 + 0.0015 * n) * (1 + (r() * 2 - 1) * 0.1);
      if (k % 2 === 0) pacing.read(n, Math.max(ms, before));
      return ms;
    });
    turns(200, Infinity, 0);
    // A shot or two, then a blast: a few bricks, and then more than one dispatch holds.
    turns(40, 30, busy);
    const blast = turns(200, 5000, busy);
    // (A dispatch goes a quarter past the share in its turn.)
    expect(Math.max(...blast)).toBeLessThan(1.7 * budget);
    expect(mean(blast.slice(100))).toBeGreaterThan(0.6 * budget);
    expect(mean(blast.slice(100))).toBeLessThan(1.1 * budget);
    // And it is as before once the card has less to do.
    expect(Math.abs(mean(turns(200, Infinity, 0).slice(100)) / budget - 1)).toBeLessThan(0.1);
  });

  it('runs over by the factor its reading falls short: why the reading must hold the whole cost', () => {
    // A reading of the dispatch alone, 1.5 × short of what the frame pays: the frame's cost settles at 1.5 × the budget.
    const short = run([{ fixed: 0, perBrick: 0.03, frames: 400 }], { budget, noise: 0.05, read: (c) => c / 1.5 });
    expect(mean(short.cost.slice(200)) / budget).toBeGreaterThan(1.4);
  });
});

describe('the light volume update beside the drawing', () => {
  it('knows when a small dispatch is worth its fixed time', () => {
    const card = (floorMs: number): VolumePacing => {
      const pacing = new VolumePacing(32);
      expect(pacing.worksEvenly(1)).toBe(false);
      for (const n of [400, 600, 500, 700]) pacing.read(n, floorMs + n * 0.0015);
      return pacing;
    };
    expect(card(0.05).worksEvenly(0.9)).toBe(true);
    expect(card(4).worksEvenly(1.5)).toBe(false);
  });

  it('goes on with small dispatches while their fixed time, read anew each time, wanders round what they were begun at', () => {
    const pacing = new VolumePacing(32);
    /** Read often enough to be all that is known. */
    const floor = (ms: number): void => {
      for (let k = 0; k < 40; k++) pacing.read(k % 2 === 0 ? 450 : 750, ms + (k % 2 === 0 ? 450 : 750) * 0.001);
    };
    floor(0.4);
    expect(pacing.worksEvenly(1)).toBe(false);
    floor(0.3);
    expect(pacing.worksEvenly(1)).toBe(true);
    floor(0.5);
    expect(pacing.worksEvenly(1)).toBe(true);
    floor(0.7);
    expect(pacing.worksEvenly(1)).toBe(false);
    floor(0.5);
    expect(pacing.worksEvenly(1)).toBe(false);
  });

  it('says what a dispatch costs once two sizes were read, and nothing before', () => {
    const pacing = new VolumePacing(32);
    expect(pacing.ms(32)).toBe(0);
    pacing.read(20, 1 + 20 * 0.1);
    pacing.read(40, 1 + 40 * 0.1);
    expect(pacing.ms(30)).toBeCloseTo(4, 6);
  });

  it.each([1, 2, 3])('takes one turn a drawn frame when a picture is held for %i refreshes', (held) => {
    const arbiter = new FrameArbiter();
    const turns = new VolumeTurns();
    let taken = 0;
    for (let refresh = 0; refresh < 120; refresh++) {
      const now = refresh * (1000 / 60);
      if (refresh % held === 0) {
        arbiter.beginFrame(now);
        arbiter.endFrame();
      }
      if (turns.due(arbiter.frames, now)) taken++;
    }
    expect(taken).toBe(arbiter.frames);
    expect(taken).toBe(120 / held);
  });

  it('still takes turns where nothing is drawn, and the next drawn frame has its own at once', () => {
    const turns = new VolumeTurns();
    expect(turns.due(5, 0)).toBe(true);
    expect(turns.due(5, VOLUME_UNDRAWN_MS - 1)).toBe(false);
    expect(turns.due(5, VOLUME_UNDRAWN_MS)).toBe(true);
    expect(turns.due(5, VOLUME_UNDRAWN_MS + 1)).toBe(false);
    expect(turns.due(6, VOLUME_UNDRAWN_MS + 2)).toBe(true);
  });

  it.each([
    [30, 1],
    [60, 1],
    [100, 0.6],
    [240, 0.25],
  ])('at %i pictures a second a picture holds %f of a share planned for sixty', (rate, share) => {
    const turns = new VolumeTurns();
    expect(turns.share(1000 / 60)).toBe(1);
    for (let k = 0; k < 200; k++) turns.due(k, k * (1000 / rate));
    expect(turns.share(1000 / 60)).toBeCloseTo(share, 6);
  });

  it('takes the pictures it had nothing to do in for what they were, not for one long one', () => {
    const turns = new VolumeTurns();
    for (let k = 0; k < 50; k++) turns.due(k, k * 10);
    // Nothing was asked for over three hundred pictures of ten milliseconds each.
    turns.due(350, 3500);
    expect(turns.share(1000 / 60)).toBeCloseTo(0.6, 6);
  });

  it('follows a scene that grows heavier within a few pictures of its length', () => {
    const turns = new VolumeTurns();
    let now = 0;
    for (let k = 0; k < 50; k++) turns.due(k, (now += 8));
    for (let k = 50; k < 100; k++) turns.due(k, (now += 16));
    expect(turns.share(1000 / 60)).toBeGreaterThan(0.9);
  });

  it('has a turn whenever it is asked while what it lights comes in unseen', () => {
    const turns = new VolumeTurns();
    expect([0, 1, 2].map((now) => turns.due(5, now, true))).toEqual([true, true, true]);
    expect(turns.due(5, 3)).toBe(false);
  });
});
