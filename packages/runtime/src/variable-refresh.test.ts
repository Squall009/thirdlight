import { describe, expect, it } from 'vitest';

import { FramePacer, frameTargetMs, pacingPinsFromUrl } from './frame-pacing';
import { VariableRefresh, variableRefreshFromUrl } from './variable-refresh';

/** The same numbers from 0 to 1 every time. */
const numbers = (): (() => number) => {
  let seed = 9;
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
};

/** The refreshes of a 48 to 120 Hz G-SYNC monitor in 3 s behind an empty page (ms, how often), 78.6 a second. */
const MEASURED: readonly (readonly [number, number])[] = [
  [8.33, 86], [9, 5], [10, 12], [11.1, 27], [12, 1], [13, 4], [13.9, 25], [15, 5], [16, 5], [16.7, 37], [18, 2], [20, 1], [20.8, 28],
];
const measured = (): (() => number) => {
  const all = MEASURED.flatMap(([ms, n]) => new Array<number>(n).fill(ms));
  const next = numbers();
  return () => all[Math.floor(next() * all.length)]!;
};

/** A page on a display that refreshes at `gap()` whatever it does. Frames a second over the last half, and the longest refreshes held. */
function onMeasured(p: FramePacer, seconds: number, from = 0): { fps: number; held: number } {
  const gap = measured();
  let drawn = 0;
  let held = 1;
  for (let t = from; t < from + seconds * 1000; t += gap()) {
    const draws = p.frame(t);
    held = Math.max(held, p.stats().steadyEvery ?? 1);
    if (!draws) continue;
    p.worked(3);
    if (t >= from + seconds * 500) drawn += 1;
  }
  return { fps: drawn / (seconds / 2), held };
}

/** A page whose frames take `ms`, up to a third more or less, on a display that shows each when it is ready (`variable`) or at its next refresh. Frames a second over the last half. */
function page(p: FramePacer, hz: number, ms: number, variable: boolean, seconds = 60, from = 0): number {
  const next = numbers();
  const refresh = 1000 / hz;
  let drawn = 0;
  for (let t = 0; t < seconds * 1000; ) {
    let work = 0;
    if (p.frame(from + t)) {
      work = ms * (0.7 + 0.6 * next());
      p.worked(work);
      if (t >= seconds * 500) drawn += 1;
    }
    t += variable ? Math.max(refresh, work) : refresh * Math.max(1, Math.ceil(work / refresh));
  }
  return drawn / (seconds / 2);
}

describe('telling a variable display from a fixed one', () => {
  it('no page makes a fixed display look variable, however slow or uneven it is, late callbacks and whole milliseconds included', () => {
    for (const hz of [50, 59.94, 60, 75, 90, 100, 120, 144, 165]) {
      for (const work of [3, 8, 12, 16, 20, 28]) {
        for (const spread of [0.1, 0.4]) {
          for (const whole of [false, true]) {
            const v = new VariableRefresh();
            const next = numbers();
            const refresh = 1000 / hz;
            let n = 0;
            let last = Number.NaN;
            let found = 0;
            for (let i = 0; i < 3000; i += 1) {
              const at = n * refresh + next();
              const t = whole ? Math.round(at) : at;
              v.sample(t - last);
              last = t;
              if (v.on) found += 1;
              n += Math.max(1, Math.ceil((work * (1 + spread * (2 * next() - 1))) / refresh));
            }
            expect(found, `${hz} Hz, ${work} ms, ${spread}, ${whole}`).toBe(0);
          }
        }
      }
    }
  });

  it('a variable one is found within a few seconds, and is a fixed one again once it has been even for a while', () => {
    const p = new FramePacer();
    onMeasured(p, 4);
    expect(p.stats()).toMatchObject({ variableRefresh: true, displayMs: 8.33 });
    // (The player moves the window to a 60 Hz screen.)
    page(p, 60, 3, false, 2, 4000);
    expect(p.stats().variableRefresh).toBe(true);
    page(p, 60, 3, false, 12, 6000);
    expect(p.stats().variableRefresh).toBeUndefined();
    expect(p.stats().displayMs).toBeCloseTo(1000 / 60, 1);
  });

  it('the page flag decides whatever is seen', () => {
    expect(['?variableRefresh=on', '?a=1&variableRefresh=off', '?variableRefresh=2', ''].map(variableRefreshFromUrl)).toEqual([true, false, undefined, undefined]);
    expect(['', '?variableRefresh=off', '?picturesAhead=off&variableRefresh=on'].map(pacingPinsFromUrl)).toEqual([null, { variableRefresh: false }, { ahead: null, variableRefresh: true }]);
    const off = new FramePacer();
    off.gpuNeeds({ nowMs: null, leastMs: null, variableRefresh: false });
    onMeasured(off, 10);
    expect(off.stats().variableRefresh).toBeUndefined();
    const on = new FramePacer();
    on.gpuNeeds({ nowMs: null, leastMs: null, variableRefresh: true });
    page(on, 60, 3, false, 10);
    expect(on.stats().variableRefresh).toBe(true);
  });
});

describe('a page on a variable display', () => {
  it('shows every frame it makes at any rate, where a fixed one of that rate holds it at every second refresh', () => {
    for (const hz of [75, 90]) {
      const fixed = new FramePacer();
      expect(page(fixed, hz, 18, false)).toBeLessThan(46);
      const p = new FramePacer();
      expect(page(p, hz, 18, true), `${hz} Hz`).toBeGreaterThan(54);
      expect(p.stats()).toMatchObject({ variableRefresh: true, skippedFrames: expect.any(Number) });
      expect(p.stats().steadyEvery).toBeUndefined();
    }
  });

  it('draws on every refresh of an uneven monitor, and keeps near a cap', () => {
    const p = new FramePacer();
    expect(onMeasured(p, 40)).toMatchObject({ held: 1 });
    expect(p.stats().skippedFrames).toBe(0);
    for (const [cap, least] of [[60, 56.5], [30, 29.5]] as const) {
      const { fps } = onMeasured(new FramePacer(cap), 40);
      expect(fps).toBeGreaterThan(least);
      expect(fps).toBeLessThan(cap + 0.5);
    }
  });

  it('has its GPU budgeted for 60 a second whatever the display is read as: a frame fits no whole refreshes there', () => {
    const p = new FramePacer();
    page(p, 120, 14, true);
    expect(frameTargetMs(p.stats())).toBeCloseTo(1000 / 60, 1);
    expect(frameTargetMs({ frameRateCap: null, displayMs: 1000 / 75 })).toBeCloseTo(1000 / 75);
    expect(frameTargetMs({ frameRateCap: null, displayMs: 1000 / 75, variableRefresh: true })).toBeCloseTo(1000 / 60);
    expect(frameTargetMs({ frameRateCap: 120, displayMs: 1000 / 144, variableRefresh: true })).toBeCloseTo(1000 / 120);
  });

  it('a worker is asked in time though the next frame may come late', () => {
    const p = new FramePacer(60);
    const gap = measured();
    let ticked = false;
    let without = 0;
    let drawn = 0;
    for (let t = 0; t < 40_000; t += gap()) {
      const draws = p.frame(t);
      if (draws && t > 5000) {
        drawn += 1;
        if (!ticked) without += 1;
      }
      if (draws) ticked = false;
      if (p.ticksFor(t, t, draws, ticked) !== null) ticked = true;
    }
    expect(without / drawn).toBeLessThan(0.05);
  });
});
