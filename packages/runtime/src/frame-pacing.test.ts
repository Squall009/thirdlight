import { describe, expect, it } from 'vitest';

import { displayControlOf, FramePacer, frameRateCapFromUrl, frameTargetMs, pacedFrameRateCap, pacingEstimateFromUrl } from './frame-pacing';

/** A seeded jitter in [-1, 1) (the same run every time). */
function jitter(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 2 ** 32) * 2 - 1;
  };
}

/**
 * Drive a pacer with a display of `hz` for `seconds` (callback times with up
 * to `jitterMs` of vsync jitter either way); returns the drawn times.
 */
function run(pacer: FramePacer, hz: number, seconds: number, jitterMs = 0, seed = 7): number[] {
  const rnd = jitter(seed);
  const drawn: number[] = [];
  const period = 1000 / hz;
  // A second before the counted run: the pacer learns the display's rate (every frame draws meanwhile).
  for (let i = 0; i * period < (seconds + 1) * 1000; i += 1) {
    const t = clock + i * period + rnd() * jitterMs;
    if (pacer.frame(t) && i * period >= 1000) drawn.push(t);
  }
  clock += (seconds + 1) * 1000 + 1000;
  return drawn;
}
let clock = 1000;

const gaps = (ts: number[]): number[] => ts.slice(1).map((t, i) => t - ts[i]!);

describe('frame pacing', () => {
  it('draws every frame without a cap', () => {
    const p = new FramePacer();
    expect(run(p, 144, 2).length).toBe(288);
    // The second before the counted two draws too.
    expect(p.stats()).toMatchObject({ frameRateCap: null, skippedFrames: 0, drawnFrames: 432 });
  });

  it('a 60 Hz display at a 60 cap keeps every frame through vsync jitter and clock drift', () => {
    // ±2 ms of jitter, and displays a little off 60 Hz (an exact grid would slip a refresh now and then).
    for (const hz of [60, 59.94, 60.05, 61]) {
      const p = new FramePacer(60);
      run(p, hz, 10, 2);
      expect(p.stats().skippedFrames, `${hz} Hz`).toBe(0);
    }
  });

  it('a 60 Hz display at a 30 cap draws every other frame, jitter or not', () => {
    const p = new FramePacer(30);
    const drawn = run(p, 60, 10, 2);
    // 600 refreshes → 300 draws, each two refreshes apart (never one or three).
    expect(drawn.length).toBe(300);
    for (const g of gaps(drawn)) {
      expect(g).toBeGreaterThan(2 * 16.667 - 7);
      expect(g).toBeLessThan(2 * 16.667 + 7);
    }
  });

  it('a 144 Hz display at a 60 cap draws 60 a second, alternating two and three refreshes', () => {
    const p = new FramePacer(60);
    const drawn = run(p, 144, 10, 0.5);
    expect(drawn.length).toBeGreaterThanOrEqual(599);
    expect(drawn.length).toBeLessThanOrEqual(601);
    const refreshes = gaps(drawn).map((g) => Math.round(g / (1000 / 144)));
    expect(new Set(refreshes)).toEqual(new Set([2, 3]));
    // Never two long or two short gaps more than twice in a row (12 refreshes per 5 frames: 3,2,3,2,2).
    expect(refreshes.join('')).not.toMatch(/333|2222/);
  });

  it('a 120 Hz display at a 30 cap draws every fourth refresh; 240 Hz at 120 every other', () => {
    const p30 = new FramePacer(30);
    const d30 = run(p30, 120, 5, 1);
    expect(d30.length).toBe(150);
    expect(new Set(gaps(d30).map((g) => Math.round(g / (1000 / 120))))).toEqual(new Set([4]));
    const p120 = new FramePacer(120);
    const d120 = run(p120, 240, 5, 0.5);
    expect(d120.length).toBe(600);
  });

  it('a cap above the display rate draws every frame (a 60 Hz display at 120)', () => {
    const p = new FramePacer(120);
    expect(run(p, 60, 5, 2).length).toBe(300);
  });

  it('an uncapped browser (1000 callbacks a second) draws the cap', () => {
    for (const cap of [30, 60, 120] as const) {
      const p = new FramePacer(cap);
      const n = run(p, 1000, 5, 0.1).length;
      expect(n, `cap ${cap}`).toBeGreaterThanOrEqual(cap * 5 - 1);
      expect(n, `cap ${cap}`).toBeLessThanOrEqual(cap * 5 + 1);
    }
  });

  it('after a hitch the grid starts again (no burst of catch-up draws)', () => {
    const p = new FramePacer(30);
    const drawn: number[] = [];
    // A second at 60 Hz, a 200 ms stall, then a second more.
    for (let i = 0; i < 120; i += 1) {
      const t = 1000 + i * (1000 / 60) + (i >= 60 ? 200 : 0);
      if (p.frame(t) && i >= 60) drawn.push(t);
    }
    expect(drawn.length).toBe(30);
    for (const g of gaps(drawn)) expect(g).toBeGreaterThan(30);
  });

  it('the cap changes live; a pinned cap wins over the game; only caps are taken', () => {
    const p = new FramePacer(null);
    expect(run(p, 240, 1).length).toBe(240);
    expect(p.setCap(60)).toBe(true);
    expect(run(p, 240, 1).length).toBe(60);
    expect(p.setCap(45)).toBe(false);
    expect(p.setCap('none')).toBe(true);
    expect(p.frameRateCap).toBeNull();
    expect(p.setCap(30)).toBe(true);
    expect(p.pinCap(null)).toBe(true);
    expect(p.pacingCap).toBeNull();
    expect(p.frameRateCap).toBe(30);
    const pinned = run(p, 240, 1).length;
    expect(pinned).toBe(240);
    expect(p.stats()).toMatchObject({ frameRateCap: 30, pinned: 'none' });
    expect(p.pinCap(undefined)).toBe(true);
    expect(p.stats().pinned).toBeUndefined();
  });

  it('the frame before a draw is told so (the worker tick goes there)', () => {
    const p = new FramePacer(30);
    const period = 1000 / 120;
    const before: boolean[] = [];
    let last = false;
    for (let i = 0; i < 240; i += 1) {
      const t = 1000 + i * period;
      const draws = p.frame(t);
      if (draws && i > 20) before.push(last);
      last = p.drawsNext(t);
    }
    // Every draw after the display rate is known came right after a frame that expected it.
    expect(before.length).toBeGreaterThan(50);
    expect(before.every((b) => b)).toBe(true);
    // ...and only about one frame in four sends one.
    let sends = 0;
    for (let i = 240; i < 480; i += 1) {
      const t = 1000 + i * period;
      p.frame(t);
      if (p.drawsNext(t)) sends += 1;
    }
    expect(sends).toBe(60);
  });

  it('ctx.display reads and sets the cap; the URL flag pins one', () => {
    const p = new FramePacer(60);
    const d = displayControlOf(p);
    expect(d.frameRateCap).toBe(60);
    expect(d.setFrameRateCap(null)).toBe(true);
    expect(d.frameRateCap).toBeNull();
    expect(d.setFrameRateCap(144)).toBe(false);
    expect(d.frameRateCap).toBeNull();
    expect(frameRateCapFromUrl('?project=p&frameRateCap=none')).toBeNull();
    expect(frameRateCapFromUrl('?frameRateCap=30&renderer=webgl2')).toBe(30);
    expect(frameRateCapFromUrl('?frameRateCap=45')).toBeUndefined();
    expect(frameRateCapFromUrl('?project=p')).toBeUndefined();
  });

  it('the frame time to budget against: the paced cap (a pin over the game\'s), never under the display\'s refresh', () => {
    expect(frameTargetMs(null)).toBeCloseTo(1000 / 60);
    expect(frameTargetMs({ frameRateCap: 30, displayMs: 16.7 })).toBeCloseTo(1000 / 30);
    expect(frameTargetMs({ frameRateCap: null, pinned: 30, displayMs: 16.7 })).toBeCloseTo(1000 / 30);
    expect(frameTargetMs({ frameRateCap: 30, pinned: 'none', displayMs: 16.7 })).toBeCloseTo(16.7);
    expect(frameTargetMs({ frameRateCap: 120, displayMs: 1000 / 60 })).toBeCloseTo(1000 / 60);
    expect(frameTargetMs({ frameRateCap: null, displayMs: 20 })).toBe(20);
    expect(frameTargetMs({ frameRateCap: 120, displayMs: 1000 / 144 })).toBeCloseTo(1000 / 120);
  });

  it('a quality level\'s cap paces with the game\'s: the lower one holds, a pin wins over both, and the frame budget follows', () => {
    const p = new FramePacer(null);
    expect(p.setLevelCap(30)).toBe(true);
    // A game with no cap at a level capped at 30: 60 Hz display, every other refresh drawn.
    expect(run(p, 60, 2).length).toBe(60);
    expect(p.pacingCap).toBe(30);
    expect(p.stats()).toMatchObject({ frameRateCap: null, levelCap: 30 });
    expect(frameTargetMs(p.stats())).toBeCloseTo(1000 / 30);
    // The game's own 60 does not lift the level's 30; a game at 30 under a level at 60 keeps its own.
    p.setCap(60);
    expect(p.pacingCap).toBe(30);
    expect(p.frameRateCap).toBe(60);
    p.setCap(30);
    p.setLevelCap(60);
    expect(p.pacingCap).toBe(30);
    // A level without a cap: the game's alone; not a cap: refused, nothing changes.
    expect(p.setLevelCap(null)).toBe(true);
    expect(p.stats().levelCap).toBeUndefined();
    expect(p.setLevelCap(45)).toBe(false);
    p.setCap(null);
    expect(p.pacingCap).toBeNull();
    // A measurement's pin wins over the level's cap.
    p.setLevelCap(30);
    p.pinCap(60);
    expect(p.pacingCap).toBe(60);
    expect(run(p, 60, 2).length).toBe(120);
    expect(pacedFrameRateCap(p.stats())).toBe(60);
    p.pinCap(undefined);
    expect(pacedFrameRateCap(p.stats())).toBe(30);
    expect(pacedFrameRateCap({ frameRateCap: 120, levelCap: 60 })).toBe(60);
    expect(pacedFrameRateCap({ frameRateCap: null, pinned: 'none', levelCap: 30 })).toBeNull();
  });
});

/**
 * A 60 Hz display that calls the page at the first refresh after its last callback's work ended (as a browser
 * does: a refresh the page worked through gets no callback). `work(i)` is the i-th drawn frame's work (ms); a
 * skipped callback works 0.2 ms. Returns the drawn frames' intervals in refreshes.
 */
function slowPage(pacer: FramePacer, frames: number, work: (i: number) => number): number[] {
  const refresh = 1000 / 60;
  let k = 600;
  const drawnAt: number[] = [];
  while (drawnAt.length < frames) {
    const t = k * refresh;
    const draws = pacer.frame(t);
    const ms = draws ? work(drawnAt.length) : 0.2;
    if (draws) drawnAt.push(k);
    k = Math.floor((t + ms) / refresh) + 1;
  }
  return drawnAt.slice(1).map((v, i) => v - drawnAt[i]!);
}

describe('frame pacing: a slow page on a 60 Hz display at a 30 cap', () => {
  // A second of a quick page (the display's rate learnt from idle refreshes), then frames of 23–26 ms with one
  // in five quick (8 ms, one of them right after each slow one) and one in 40 slow (40 ms): the owner's machine's mix.
  const mix = (i: number): number => (i < 30 ? 4 : i % 40 === 0 ? 40 : i % 5 === 1 ? 8 : 23 + (i % 4));

  it('keeps two refreshes a frame through slow frames; the display estimate is not the page\'s own interval', () => {
    const p = new FramePacer(30);
    const refreshes = slowPage(p, 600, mix).slice(40);
    // Never a frame one refresh after the last: a quick frame waits for the grid.
    expect(refreshes.filter((r) => r === 1)).toHaveLength(0);
    expect(refreshes.filter((r) => r === 2).length).toBeGreaterThan(refreshes.length * 0.9);
    expect(p.stats().displayMs).toBeCloseTo(1000 / 60, 1);
  });

  it('a page slow from its first frame still learns the display from its quick frames', () => {
    const p = new FramePacer(30);
    const refreshes = slowPage(p, 600, (i) => (i % 5 === 0 ? 8 : 23 + (i % 4)));
    expect(refreshes.slice(60).filter((r) => r === 1)).toHaveLength(0);
    // At most the few quick frames before the short intervals make a cluster.
    expect(refreshes.filter((r) => r === 1).length).toBeLessThanOrEqual(3);
  });

  it('after a frame a whole refresh late the grid restarts there: 3, 2, 2, never 3, 1', () => {
    const p = new FramePacer(30);
    const refreshes = slowPage(p, 400, mix).slice(40);
    const late = refreshes.map((r, i) => (r === 3 ? i : -1)).filter((i) => i >= 0 && i + 1 < refreshes.length);
    expect(late.length).toBeGreaterThan(3);
    for (const i of late) expect(refreshes[i + 1]).toBe(2);
  });

  it('the median estimate (?pacing=median) reads the page\'s 33 ms as the display\'s and draws quick frames a refresh apart', () => {
    const p = new FramePacer(30);
    p.setEstimate('median');
    const refreshes = slowPage(p, 600, mix).slice(40);
    expect(refreshes.filter((r) => r === 1).length).toBeGreaterThan(30);
    expect(p.stats()).toMatchObject({ estimate: 'median' });
    expect(p.stats().displayMs).toBeGreaterThan(30);
    expect(pacingEstimateFromUrl('?capture=60&pacing=median')).toBe('median');
    expect(pacingEstimateFromUrl('?pacing=cluster')).toBe('cluster');
    expect(pacingEstimateFromUrl('')).toBe('cluster');
  });

  it('a real 30 Hz display at a 30 cap draws every callback; a 60 Hz one alone keeps its estimate', () => {
    const p = new FramePacer(30);
    expect(run(p, 30, 5, 1).length).toBe(150);
    expect(p.stats().skippedFrames).toBe(0);
    expect(p.stats().displayMs).toBeCloseTo(1000 / 30, 0);
    // Callbacks 33 ms apart with a 16.7 among every few: the display is 60 Hz, the cap 30.
    const q = new FramePacer(30);
    let t = 1000;
    for (let i = 0; i < 300; i += 1) {
      q.frame(t);
      t += i % 4 === 3 ? 1000 / 60 : 1000 / 30;
    }
    expect(q.stats().displayMs).toBeCloseTo(1000 / 60, 1);
    expect(q.stats().callbackMs).toMatchObject({ least: expect.closeTo(16.667, 2), most: expect.closeTo(33.333, 2) });
  });
});
