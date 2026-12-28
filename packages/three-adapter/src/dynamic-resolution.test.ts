import { describe, expect, it } from 'vitest';

import { frameTargetMs } from '@thirdlight/runtime';

import { DRS_HOLD_MS, DRS_UP_WINDOWS, DRS_DOWN_TARGET, DRS_UP_TARGET, DRS_WINDOW_MS, DynamicResolution, slowFramesFromUrl, upTarget } from './dynamic-resolution';

const BUDGET = 1000 / 60;

/** Frames 16 ms apart for `ms`, each with `gpu(scale)` ms of GPU time (null: not measured). */
function run(d: DynamicResolution, from: number, ms: number, gpu: ((scale: number) => number) | null, extra: { interval?: number; cpu?: number; budget?: number; beside?: number } = {}): { now: number; scales: number[] } {
  const scales: number[] = [];
  let now = from;
  const interval = extra.interval ?? 16;
  for (; now < from + ms; now += interval) {
    const s = d.frame({ now, gpuMs: gpu === null ? null : gpu(d.current()), measuresGpu: gpu !== null, intervalMs: interval, cpuMs: extra.cpu ?? 2, budgetMs: extra.budget ?? BUDGET, besideMs: extra.beside ?? 0 });
    if (scales.at(-1) !== s) scales.push(s);
  }
  return { now, scales };
}

/** A GPU whose time grows with the pixels: `full` ms at scale 1. */
const pixels = (full: number) => (s: number) => full * s * s;

describe('dynamic resolution', () => {
  it('steps down while the GPU runs over budget, to a scale that fits, and stays there', () => {
    const d = new DynamicResolution(0.5, 1);
    // 24 ms at full resolution: over a 16.7 ms budget; the scale aims at 80 % of it.
    const { scales } = run(d, 0, 5000, pixels(24));
    expect(scales[0]).toBe(1);
    const settled = scales.at(-1)!;
    expect(settled).toBeLessThan(1);
    expect(24 * settled * settled).toBeLessThan(BUDGET * 0.9);
    // At most two changes (a first step, maybe a correction), never back up and down.
    expect(scales.length).toBeLessThanOrEqual(3);
    expect(d.state()).toMatchObject({ source: 'gpu', stepsUp: 0 });
  });

  it('steps back up when the GPU has room, and not past the most', () => {
    const d = new DynamicResolution(0.5, 0.9);
    const slow = run(d, 0, 3000, pixels(40));
    expect(d.current()).toBeLessThan(0.6);
    // Now light: room at the higher scale; up in a few steps of at most 0.25 each, ending at 0.9.
    const light = run(d, slow.now, 8000, pixels(4));
    expect(light.scales.at(-1)).toBe(0.9);
    for (let i = 1; i < light.scales.length; i++) expect(light.scales[i]! - light.scales[i - 1]!).toBeLessThanOrEqual(0.25 + 1e-9);
  });

  it('comes back to a most that is no multiple of the step (two thirds of the screen)', () => {
    for (const gpu of [pixels(4), null]) {
      const d = new DynamicResolution(0.5, 0.667);
      d.stress(2000);
      const slow = run(d, 0, 2500, gpu);
      expect(Math.min(...slow.scales)).toBeLessThan(0.65);
      const light = run(d, slow.now, 20_000, gpu);
      expect(light.scales.at(-1)).toBe(0.667);
    }
  });

  it('does not thrash at the edge: an up step that does not hold doubles the wait for the next', () => {
    const d = new DynamicResolution(0.5, 1);
    // A load the pixel model mispredicts: cheap up to 0.8, over budget above (an effect that only fits at lower
    // resolutions). Every up step is predicted to fit and does not.
    const edge = (s: number) => (s > 0.8 ? 20 : 5);
    const { scales } = run(d, 0, 60_000, edge);
    // Changes per minute stay few (a window is 250 ms: thrashing would be a change every few windows).
    expect(scales.length).toBeLessThan(20);
    expect(d.state().upWait).toBeGreaterThan(DRS_UP_WINDOWS);
  });

  it('without GPU timing, budgeted from the pacing\'s frame time: a 30 cap or a 50 Hz display is not slow, and it recovers', () => {
    // A 30 cap (pinned by the page or the game's): frames 33 ms apart are on time.
    const capped = new DynamicResolution(0.5, 1);
    run(capped, 0, 5000, null, { interval: 33.3, cpu: 3, budget: frameTargetMs({ frameRateCap: 30, displayMs: 16.7 }) });
    expect(capped.current()).toBe(1);
    const pinned = new DynamicResolution(0.5, 1);
    run(pinned, 0, 5000, null, { interval: 33.3, cpu: 3, budget: frameTargetMs({ frameRateCap: null, pinned: 30, displayMs: 16.7 }) });
    expect(pinned.current()).toBe(1);
    // A 50 Hz display, uncapped or a cap of 60 or 120 above it.
    const slowDisplay = new DynamicResolution(0.5, 1);
    run(slowDisplay, 0, 5000, null, { interval: 20, cpu: 3, budget: frameTargetMs({ frameRateCap: 120, displayMs: 20 }) });
    expect(slowDisplay.current()).toBe(1);
    // Forced slow frames step it down; after them it comes back to the most.
    slowDisplay.stress(2000);
    const down = run(slowDisplay, 5000, 2500, null, { interval: 20, cpu: 3, budget: 20 });
    expect(Math.min(...down.scales)).toBeLessThan(1);
    run(slowDisplay, 7500, 30_000, null, { interval: 20, cpu: 3, budget: 20 });
    expect(slowDisplay.current()).toBe(1);
  });

  it('without GPU timing reads the frame interval, and leaves CPU-bound frames alone', () => {
    const gpuBound = new DynamicResolution(0.5, 1);
    run(gpuBound, 0, 2000, null, { interval: 33, cpu: 3 });
    expect(gpuBound.current()).toBeLessThan(1);
    expect(gpuBound.state().source).toBe('frame');
    const cpuBound = new DynamicResolution(0.5, 1);
    run(cpuBound, 0, 2000, null, { interval: 33, cpu: 30 });
    expect(cpuBound.current()).toBe(1);
  });

  it('a forced overload steps it down, and after it ends the scale comes back up', () => {
    const d = new DynamicResolution(0.5, 1);
    d.stress(3000);
    const forced = run(d, 1000, 3000, pixels(3));
    expect(d.current()).toBeLessThan(1);
    expect(forced.scales[0]).toBe(1);
    const after = run(d, forced.now, 6000, pixels(3));
    expect(after.scales.at(-1)).toBe(1);
    expect(d.state()).toMatchObject({ stressed: false });
    expect(d.state().stepsUp).toBeGreaterThan(0);
  });

  it('decides per window, never per frame', () => {
    const d = new DynamicResolution(0.5, 1);
    // One very slow frame among fast ones: no change.
    let now = 0;
    for (let i = 0; i < 200; i++, now += 16) d.frame({ now, gpuMs: i === 50 ? 200 : 3, measuresGpu: true, intervalMs: 16, cpuMs: 2, budgetMs: BUDGET });
    expect(d.current()).toBe(1);
    expect(DRS_WINDOW_MS).toBeGreaterThan(100);
    expect(DRS_HOLD_MS).toBeGreaterThan(DRS_WINDOW_MS * DRS_UP_WINDOWS);
  });

  describe('late frames the page was ready for', () => {
    /** 60 frames a second for `ms`, `gpu(scale)` timed; `late(at)`: the frame at that time (ms from the start) came late. */
    function waiting(d: DynamicResolution, from: number, ms: number, gpu: (scale: number) => number, late: (at: number, scale: number) => boolean): void {
      for (let i = 0; (i * 1000) / 60 < ms; i++) {
        const at = (i * 1000) / 60;
        d.frame({ now: from + at, gpuMs: gpu(d.current()), measuresGpu: true, intervalMs: BUDGET, cpuMs: 2, budgetMs: BUDGET, waited: late(at, d.current()) ? 1 : 0 });
      }
    }
    const everySecond = (at: number): boolean => at % 1000 < 16;

    it('that keep coming mean GPU time no timestamp holds: it is counted, and the scale goes down', () => {
      const d = new DynamicResolution(0.5, 1);
      // 9 ms timed, and a frame a second late: something else takes the rest.
      waiting(d, 0, 4500, pixels(9), everySecond);
      expect(d.current()).toBeLessThan(1);
      expect(d.state().unseenMs).toBeCloseTo(BUDGET - 9, 6);
      expect(d.gpuMs()!).toBeGreaterThan(9);
      // Gone at the lower scale: it holds there, though what is timed says there is room.
      const settled = d.current();
      waiting(d, 4500, 25_000, pixels(9), () => false);
      expect(d.current()).toBe(settled);
    });

    it('where the page is busy too, no more is counted than goes with what is timed', () => {
      const HELD = 1000 / 30;
      const late = (cpuMs: number, timedMs: number): DynamicResolution => {
        const d = new DynamicResolution(0.5, 1);
        for (let i = 0; i < 300; i++) d.frame({ now: i * HELD, gpuMs: timedMs, measuresGpu: true, intervalMs: HELD, cpuMs, budgetMs: HELD, waited: i % 5 === 0 ? 1 : 0 });
        return d;
      };
      // A card timed at a fifth of the frame: something of the page's was late.
      const page = late(28, 7);
      expect(page.current()).toBe(1);
      expect(page.gpuMs()!).toBeLessThan(HELD / 2);
      // One that is timed at two thirds is behind it all the same, and so is one the page leaves nearly all of the frame.
      expect(late(28, 22).current()).toBeLessThan(1);
      expect(late(8, 7).current()).toBeLessThan(1);
      // Nor is what was learned while the page had little to do (a loading screen) kept once it is busy.
      const after = new DynamicResolution(0.5, 1);
      for (let i = 0; i < 120; i++) after.frame({ now: i * HELD, gpuMs: 7, measuresGpu: true, intervalMs: HELD, cpuMs: 8, budgetMs: HELD, waited: i % 5 === 0 ? 1 : 0 });
      expect(after.state().unseenMs).toBeGreaterThan(HELD / 2);
      for (let i = 120; i < 360; i++) after.frame({ now: i * HELD, gpuMs: 7, measuresGpu: true, intervalMs: HELD, cpuMs: 28, budgetMs: HELD, waited: i % 5 === 0 ? 1 : 0 });
      expect(after.current()).toBe(1);
      expect(after.state().unseenMs).toBeLessThan(HELD / 4);
    });

    it('where the lowest scale does not end them they are not the pixels: the picture is drawn at its own again', () => {
      const d = new DynamicResolution(0.5, 1);
      // Late once a second at any scale, 6 ms timed: a browser's thread that needs as long whatever is drawn.
      waiting(d, 0, 20_000, pixels(6), everySecond);
      expect(d.state().stepsDown).toBeGreaterThan(1);
      waiting(d, 20_000, 40_000, pixels(6), everySecond);
      expect(d.current()).toBe(1);
      expect(d.state().unseenMs).toBe(0);
      const downs = d.state().stepsDown;
      waiting(d, 60_000, 240_000, pixels(6), everySecond);
      expect(d.current()).toBe(1);
      expect(d.state().stepsDown).toBe(downs);
    });

    it('a card timed at most of the budget stays at the lowest scale through them', () => {
      const d = new DynamicResolution(0.8, 1);
      waiting(d, 0, 60_000, pixels(14), everySecond);
      expect(d.current()).toBe(0.8);
    });

    it('two or three hitches are not that', () => {
      const d = new DynamicResolution(0.5, 1);
      waiting(d, 0, 30_000, pixels(9), (at) => at % 5000 < 1500 && everySecond(at));
      expect(d.current()).toBe(1);
      expect(d.state().unseenMs).toBe(0);
    });

    it('it is forgotten after a while without one, each time later', () => {
      const d = new DynamicResolution(0.5, 1);
      const ups: number[] = [];
      let was = 1;
      // Late at any scale above 0.9, for good.
      for (let s = 0; s < 400; s++) {
        waiting(d, s * 1000, 1000, pixels(9), (at) => d.current() > 0.9 && everySecond(at));
        if (d.current() > was && d.current() > 0.9) ups.push(s);
        was = d.current();
      }
      expect(ups.length).toBeGreaterThan(1);
      expect(ups.length).toBeLessThan(6);
      for (let i = 2; i < ups.length; i++) expect(ups[i]! - ups[i - 1]!).toBeGreaterThan(1.5 * (ups[i - 1]! - ups[i - 2]!));
    });

    it('without GPU timing they step it down too', () => {
      const d = new DynamicResolution(0.5, 1);
      for (let i = 0; i < 600; i++) d.frame({ now: (i * 1000) / 60, gpuMs: null, measuresGpu: false, intervalMs: BUDGET, cpuMs: 2, budgetMs: BUDGET, waited: i % 30 === 0 ? 1 : 0 });
      expect(d.current()).toBeLessThan(1);
    });
  });

  it('frames asked for faster than before are drawn at the scale that fits at once', () => {
    const d = new DynamicResolution(0.5, 1);
    const { now } = run(d, 0, 5000, pixels(20), { interval: 2 * BUDGET, budget: 2 * BUDGET });
    expect(d.current()).toBe(1);
    const next = d.frame({ now, gpuMs: 20, measuresGpu: true, intervalMs: 2 * BUDGET, cpuMs: 2, budgetMs: BUDGET });
    expect(20 * next ** 2).toBeLessThan(BUDGET * 0.9);
    expect(20 * next ** 2).toBeGreaterThan(BUDGET * 0.6);
  });

  describe('a level held at every second refresh', () => {
    const HELD = 2 * BUDGET;
    const held = { interval: HELD, budget: HELD };
    /** A frame of 14 ms that no resolution changes and 22 ms that follows the pixels. */
    const plaza = (s: number) => 14 + 22 * s * s;

    it('holds still under a steady load that fits', () => {
      const d = new DynamicResolution(0.5, 0.7);
      expect(run(d, 0, 30_000, plaza, held).scales).toEqual([0.7]);
    });

    it('leaves room for the passes beside the renderer\'s, and settles', () => {
      const alone = new DynamicResolution(0.5, 0.85);
      run(alone, 0, 30_000, plaza, held);
      const d = new DynamicResolution(0.5, 0.85);
      const { scales } = run(d, 0, 30_000, plaza, { ...held, beside: 5 });
      expect(d.current()).toBeLessThan(alone.current());
      expect(plaza(d.current()) + 5).toBeLessThan(HELD * 0.9);
      expect(d.state().loadMs).toBeCloseTo(plaza(d.current()) + 5, 6);
      expect(scales.length).toBeLessThanOrEqual(4);
    });

    it('takes a lone spike without a step, and a rising load in steps that never turn back', () => {
      const d = new DynamicResolution(0.5, 0.85);
      let now = 0;
      for (let i = 0; i < 300; i++, now += HELD) d.frame({ now, gpuMs: i % 60 === 30 ? 45 : 20, measuresGpu: true, intervalMs: HELD, cpuMs: 10, budgetMs: HELD });
      expect(d.current()).toBe(0.85);
      let rise = 0;
      const { scales } = run(d, now, 20_000, (s) => 14 + (22 + (rise += 0.02)) * s * s, held);
      expect(scales.length).toBeGreaterThan(1);
      for (let i = 1; i < scales.length; i++) expect(scales[i]!).toBeLessThan(scales[i - 1]!);
    });

    it('stops at the floor under a load nothing relieves, and at the most when it is gone', () => {
      const d = new DynamicResolution(0.5, 0.85);
      const over = run(d, 0, 5000, plaza, { ...held, beside: 40 });
      expect(d.current()).toBe(0.5);
      run(d, over.now, 60_000, () => 6, held);
      expect(d.current()).toBe(0.85);
    });

    it('comes back from a busy moment once it is a little calmer, though much of the load does not follow the pixels', () => {
      const d = new DynamicResolution(0.5, 0.65);
      const settled = run(d, 0, 10_000, plaza, held);
      expect(d.current()).toBe(0.65);
      const busy = run(d, settled.now, 2000, (s) => plaza(s) + 12, held);
      expect(d.current()).toBeLessThan(0.6);
      const { scales } = run(d, busy.now, 30_000, (s) => plaza(s) + 0.5, held);
      expect(scales.at(-1)).toBe(0.65);
      for (let i = 1; i < scales.length; i++) expect(scales[i]!).toBeGreaterThan(scales[i - 1]!);
    });

    it('leaves a step up the same milliseconds as at 60, never more of the frame than a step down aims at', () => {
      expect(upTarget(BUDGET)).toBeCloseTo(DRS_UP_TARGET, 9);
      expect(upTarget(BUDGET / 2)).toBe(DRS_UP_TARGET);
      expect(upTarget(20)).toBeCloseTo(1 - (0.3 * BUDGET) / 20, 9);
      expect(upTarget(HELD)).toBe(DRS_DOWN_TARGET);
    });

    it('waits as many frames for a step up as at 60, and follows the interval when it changes', () => {
      const framesToUp = (interval: number): number => {
        const d = new DynamicResolution(0.5, 1);
        const slow = run(d, 0, 2000, () => interval * 3, { interval, budget: interval });
        const from = d.current();
        let frames = 0;
        for (let now = slow.now; d.current() === from; now += interval, frames++) d.frame({ now, gpuMs: interval * 0.1, measuresGpu: true, intervalMs: interval, cpuMs: 2, budgetMs: interval });
        return frames;
      };
      const at60 = framesToUp(BUDGET);
      expect(Math.abs(framesToUp(HELD) / at60 - 1)).toBeLessThan(0.1);
      // 20 ms fits the held interval and not a 60 Hz one: the same controller steps down when the hold ends.
      const d = new DynamicResolution(0.5, 1);
      const first = run(d, 0, 5000, pixels(20), held);
      expect(d.current()).toBe(1);
      run(d, first.now, 5000, pixels(20));
      expect(20 * d.current() ** 2).toBeLessThan(BUDGET * 0.9);
    });
  });

  it('reads the page flag', () => {
    expect(slowFramesFromUrl('?slowFrames=3')).toBe(3000);
    expect(slowFramesFromUrl('?renderer=webgl2')).toBe(0);
    expect(slowFramesFromUrl('?slowFrames=x')).toBe(0);
  });
});
