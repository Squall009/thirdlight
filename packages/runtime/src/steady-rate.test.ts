import { describe, expect, it } from 'vitest';

import { FramePacer, frameTargetMs, pacedIntervalMs } from './frame-pacing';

/** A page on a display of `hz` whose frames take `workMs(t)`: refreshes it works through give no callback. `each`: what its host does before every callback. Drawn times. */
function play(p: FramePacer, hz: number, seconds: number, workMs: (t: number) => number, from: number, each: () => void = () => undefined): number[] {
  const refresh = 1000 / hz;
  const drawn: number[] = [];
  let n = 0;
  while (n * refresh < seconds * 1000) {
    const t = from + n * refresh;
    each();
    if (!p.frame(t)) {
      n += 1;
      continue;
    }
    drawn.push(t);
    const w = workMs(t);
    p.worked(w);
    n += Math.max(1, Math.ceil(w / refresh));
  }
  return drawn;
}
const gaps = (ts: number[]): number[] => ts.slice(1).map((t, i) => Math.round(t - ts[i]!));
/** Work that is over a 120 Hz refresh every other frame. */
const uneven = (): (() => number) => {
  let i = 0;
  return () => (i++ % 2 === 0 ? 7 : 10);
};
/** Every `nth` frame a refresh late while each refresh is asked for (a GPU's: the page is ready for them all), told what the GPU needs. */
function judder(p: FramePacer, hz: number, seconds: number, nth: number, gpu: { nowMs: number; leastMs: number } | null): void {
  let t = 0;
  for (let i = 0; t < seconds * 1000; i += 1) {
    if (gpu !== null) p.gpuNeeds(gpu);
    const drew = p.frame(t);
    if (drew) p.worked(3);
    t += drew && (p.stats().steadyEvery ?? 1) === 1 && i % nth === 0 ? 2000 / hz : 1000 / hz;
  }
}
/** Work of `ms` a frame, up to `spread` of it more or less, the same every time. */
const about = (ms: number, spread: number): (() => number) => {
  let seed = 9;
  return () => ms * (1 + spread * (2 * ((seed = (seed * 16807) % 2147483647) / 2147483647) - 1));
};
/** Work that is over a 60 Hz refresh every other frame. */
const uneven60 = (): (() => number) => {
  let i = 0;
  return () => (i++ % 2 === 0 ? 12 : 20);
};

describe('a page on a fast display', () => {
  it('draws every refresh while it has room', () => {
    const p = new FramePacer();
    expect(new Set(gaps(play(p, 120, 5, () => 5, 0)))).toEqual(new Set([8]));
    expect(p.stats().steadyEvery).toBeUndefined();
    expect(p.stats().free).toBeUndefined();
  });

  it('draws its frames as they come where it misses some: none waits, and a frame has the time they usually take', () => {
    const p = new FramePacer();
    const drawn = play(p, 120, 30, uneven(), 0);
    expect(p.stats()).toMatchObject({ skippedFrames: 0, free: { everyMs: 12.5, pageMs: 8.5 } });
    expect(new Set(gaps(drawn))).toEqual(new Set([8, 17]));
    expect(pacedIntervalMs(p.stats())).toBeCloseTo(12.5, 1);
    // One that makes 40 a second is not held at 40, nor at 30: some of its frames are quicker.
    const slow = new FramePacer();
    slow.setLevelCap(null);
    play(slow, 120, 1, () => 3, 0);
    play(slow, 120, 30, about(20, 0.4), 1000);
    expect(slow.stats()).toMatchObject({ skippedFrames: 0 });
    // Longer than a thirtieth of a second a frame's time is not taken to be, however long the page takes.
    play(slow, 120, 30, () => 60, 31_000);
    expect(pacedIntervalMs(slow.stats())).toBeCloseTo(1000 / 30, 1);
  });

  it('that has less to do never draws fewer frames, and few less than it can', () => {
    /** Frames a second of a page that begins each frame when the last is done, late for the last refresh gone by, as a browser has it. */
    const drawnAt = (ms: number): number => {
      const p = new FramePacer();
      p.setLevelCap(null);
      const work = about(ms, 0.25);
      const refresh = 1000 / 120;
      let drawn = 0;
      let free = 0;
      for (let n = 0; n < 120 * 60; n = Math.max(n + 1, Math.floor(free / refresh))) {
        const now = Math.max(n * refresh, free);
        if (!p.frame(n * refresh, now)) continue;
        const w = n < 120 ? 3 : work();
        p.worked(w);
        free = now + w;
        if (n >= 120 * 30) drawn += 1;
      }
      return drawn / 30;
    };
    const pages = [5, 7, 8, 9, 10, 12, 14, 16, 18, 22, 28, 36];
    const rates = pages.map(drawnAt);
    rates.slice(1).forEach((fps, i) => expect(fps).toBeLessThan(rates[i]! * 1.02));
    rates.forEach((fps, i) => expect(fps).toBeGreaterThan(0.86 * Math.min(120, 1000 / pages[i]!)));
  });

  /** Seven frames of eight take two refreshes, one a single one: 64 a second as they come. */
  const nearly60 = (): (() => number) => {
    let i = 0;
    return () => (i++ % 8 === 7 ? 6 : 14);
  };

  it('makes an even 60 of a few frames more, and no longer once there would be many more', () => {
    const p = new FramePacer();
    const even = play(p, 120, 40, nearly60(), 0);
    expect(p.stats()).toMatchObject({ steadyEvery: 2 });
    expect(p.stats().free).toBeUndefined();
    expect(new Set(gaps(even.filter((t) => t > 20_000)))).toEqual(new Set([17]));
    const quicker = play(p, 120, 40, uneven(), 40_000);
    expect(p.stats().steadyEvery).toBeUndefined();
    expect(quicker.filter((t) => t > 60_000).length).toBeGreaterThan(20 * 75);
  });

  it('stays at an even 60 while the GPU is known to need the time, and gives it up at once where frames do not make it', () => {
    const p = new FramePacer();
    play(p, 120, 40, nearly60(), 0);
    expect(p.stats().steadyEvery).toBe(2);
    play(p, 120, 40, () => 3, 40_000, () => p.gpuNeeds({ nowMs: 14, leastMs: 11 }));
    expect(p.stats().steadyEvery).toBe(2);
    play(p, 120, 4, about(20, 0.2), 80_000);
    expect(p.stats().steadyEvery).toBeUndefined();
    // Each time it is given up soon after, longer until the next.
    let waits = 0;
    let was = 1;
    for (let k = 0; k < 60; k += 1) {
      play(p, 120, 10, nearly60(), 84_000 + k * 12_000, () => {
        const now = p.stats().steadyEvery ?? 1;
        if (now > was) waits += 1;
        was = now;
      });
      play(p, 120, 2, () => 20, 94_000 + k * 12_000);
    }
    expect(waits).toBeGreaterThan(1);
    expect(waits).toBeLessThan(10);
  });

  it('under a cap waits for that alone', () => {
    const capped = new FramePacer();
    capped.setLevelCap(60);
    play(capped, 120, 30, uneven(), 0);
    expect(capped.stats().steadyEvery).toBeUndefined();
    // 60 on 144 Hz alternates two and three refreshes: that is the cap, not a miss.
    const between = new FramePacer(60);
    play(between, 144, 30, () => 5, 0);
    expect(between.stats().steadyEvery).toBeUndefined();
    // And one that misses a cap of 60 is not held at 40.
    const missing = new FramePacer(60);
    play(missing, 120, 30, about(20, 0.3), 0);
    expect(missing.stats().steadyEvery).toBeUndefined();
  });

  it('has its GPU budgeted for 60 a second, or for what its own work takes: more frames cost no pixels', () => {
    const quick = new FramePacer();
    play(quick, 144, 1, () => 3, 0);
    play(quick, 144, 20, uneven(), 1000);
    expect(frameTargetMs(quick.stats())).toBeCloseTo(1000 / 60, 3);
    const slow = new FramePacer();
    slow.setLevelCap(null);
    play(slow, 120, 1, () => 3, 0);
    play(slow, 120, 20, () => 24, 1000);
    expect(frameTargetMs(slow.stats())).toBeCloseTo(24, 3);
    play(slow, 120, 20, () => 50, 21_000);
    expect(frameTargetMs(slow.stats())).toBeCloseTo(1000 / 30, 3);
    // The GPU keeps frames that make 60 waiting as well: those are no reason for fewer pixels.
    const waited = new FramePacer();
    judder(waited, 120, 20, 2, null);
    expect(waited.stats().waitedFrames).toBe(0);
  });

  it('is a page on an ordinary one again once the display slows, and the other way round', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    play(p, 60, 10, uneven60(), 0);
    expect(p.stats().steadyEvery).toBe(2);
    play(p, 120, 10, () => 3, 10_000);
    play(p, 120, 10, uneven(), 20_000);
    expect(p.stats()).toMatchObject({ free: { pageMs: 8.5 } });
    expect(p.stats().steadyEvery).toBeUndefined();
  });

  it('reads the display right from frames that work through most of its refreshes, each callback a little late', () => {
    const p = new FramePacer();
    const work = about(16, 0.4);
    const late = about(0.8, 1);
    const refresh = 1000 / 120;
    for (let n = 0; n < 120 * 60; ) {
      const t = n * refresh + late();
      p.frame(t);
      const w = n < 60 ? 3 : work();
      p.worked(w);
      n += Math.max(1, Math.ceil(w / refresh));
      if (n > 1200) expect(Math.abs(p.stats().displayMs / refresh - 1)).toBeLessThan(0.03);
    }
  });
});

describe('the rate a page holds', () => {
  it('goes back to every refresh once the work fits it, and not while it does not', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    play(p, 60, 30, uneven60(), 0);
    expect(p.stats().steadyEvery).toBe(2);
    play(p, 60, 20, () => 8, 30_000);
    expect(p.stats().steadyEvery).toBeUndefined();
  });

  it('tries the faster rate less often each time it does not hold (a GPU too slow for it shows no work here)', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    let tries = 0;
    let every = 1;
    let t = 0;
    for (let i = 0; i < 300; i += 1) {
      // Only the page's work is told; the frame takes two refreshes whenever the page asks for each one.
      for (let k = 0; k < 120; k += 1) {
        const drew = p.frame(t);
        if (drew) p.worked(3);
        t += drew && (p.stats().steadyEvery ?? 1) === 1 && k % 3 === 0 ? 2000 / 60 : 1000 / 60;
      }
      const now = p.stats().steadyEvery ?? 1;
      if (now < every) tries += 1;
      every = now;
    }
    expect(tries).toBeGreaterThan(0);
    expect(tries).toBeLessThan(8);
  });

  it('is never half of what a level is capped at', () => {
    const at60 = new FramePacer();
    at60.setLevelCap(60);
    play(at60, 60, 10, (t) => (Math.round(t / 17) % 2 === 0 ? 12 : 20), 0);
    expect(at60.stats().steadyEvery).toBeUndefined();
  });

  it('a level without a cap that cannot hold 60 becomes an even 30, no slower, and its frames are budgeted for 30', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    const drawn = play(p, 60, 10, uneven60(), 0);
    expect(new Set(gaps(drawn.filter((t) => t > 5000)))).toEqual(new Set([33]));
    expect(frameTargetMs(p.stats())).toBeCloseTo(1000 / 30, 1);
    // Work past a 30 Hz frame as well: 20 would be worse than 30 with misses.
    play(p, 60, 30, () => 40, 10_000);
    expect(p.stats().steadyEvery).toBe(2);
  });

  /** A page whose frames take two refreshes of a 90 Hz display, `share` of them four; the first second shows it how fast that is. */
  function heavy(p: FramePacer, from: number, seconds: number, share: number): number[] {
    let i = 0;
    if (from === 0) play(p, 90, 1, () => 3, 0);
    // (A host tells it the level's cap before every frame.)
    return play(p, 90, seconds, () => ((i++ * share) % 1 < share ? 37 : 20), from + 1000, () => void p.setLevelCap(null));
  }

  it('frames wait for the slowest rate no more once many of them miss it, and again, for the rate they come at, once nearly all are in time for one', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    const missed = heavy(p, 0, 30, 0.5).filter((t) => t > 20_000);
    expect(p.stats()).toMatchObject({ steadyEvery: 3, steadyMissed: true });
    // As they come: nothing is put off to the third refresh.
    expect(new Set(gaps(missed))).toEqual(new Set([22, 44]));
    // The page's own work is no reason to draw fewer pixels: they are budgeted as before.
    expect(frameTargetMs(p.stats())).toBeCloseTo(1000 / 30, 1);
    const held = gaps(heavy(p, 30_000, 30, 0.05).filter((t) => t > 50_000));
    expect(p.stats()).toMatchObject({ steadyEvery: 2 });
    expect(p.stats().steadyMissed).toBeUndefined();
    expect(held.filter((g) => g === 22).length).toBeGreaterThan(held.length * 0.9);
    // One in eight is too many for that rate, and still worth the wait for the next.
    heavy(p, 60_000, 30, 1 / 8);
    expect(p.stats()).toMatchObject({ steadyEvery: 3 });
    expect(p.stats().steadyMissed).toBeUndefined();
  });

  it('frames that would be in time but for the waiting are not made to wait again and again', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    play(p, 90, 1, () => 3, 0);
    let i = 0;
    let waiting = 0;
    let waits = 0;
    let was = true;
    // As they come one in twelve takes four refreshes, and the others two or three; put off to the third, three in ten do.
    const drawn = play(
      p,
      90,
      300,
      () => ((i++ * 0.37) % 1 < (p.stats().steadyMissed === true ? 1 / 12 : 0.3) ? 37 : i % 4 === 0 ? 30 : 20),
      1000,
      () => {
        p.setLevelCap(null);
        const now = p.stats().steadyEvery === 3 && p.stats().steadyMissed !== true;
        if (now) waiting += 1;
        if (now && !was) waits += 1;
        was = now;
      },
    );
    // Each try is a second or two, and each is twice as long after the last.
    expect(waits).toBeGreaterThan(2);
    expect(waits).toBeLessThan(8);
    expect(waiting).toBeLessThan(300 * 90 * 0.1);
    expect(gaps(drawn).filter((g) => g === 22).length).toBeGreaterThan(drawn.length * 0.6);
  });

  it('a held rate keeps to its refreshes though the display is read from few callbacks, each a little off', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    const refresh = 1000 / 90;
    let seed = 7;
    const drawn: number[] = [];
    // The page works through two refreshes, but for one frame in six; its callbacks come up to 2 ms late.
    for (let n = 0; n < 90 * 120; ) {
      const draws = p.frame(n * refresh + 2 * ((seed = (seed * 16807) % 2147483647) / 2147483647));
      const slow = draws && n > 90 && drawn.length % 6 !== 0;
      if (draws) {
        p.worked(slow ? 27 : 3);
        drawn.push(n);
      }
      n += slow ? 3 : 1;
    }
    const gapsHeld = drawn.slice(1).map((n, i) => n - drawn[i]!).slice(-2000);
    expect(p.stats().steadyEvery).toBe(3);
    expect(gapsHeld.filter((g) => g !== 3)).toEqual([]);
    expect(p.stats().displayMs / refresh).toBeGreaterThan(0.95);
    expect(p.stats().displayMs / refresh).toBeLessThan(1.05);
  });

  it('for a moment of longer intervals the display is not taken to have slowed, nor drawn slower than the least rate; for good it is', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    heavy(p, 0, 20, 1 / 8);
    expect(p.stats()).toMatchObject({ steadyEvery: 3 });
    const was = p.stats().displayMs;
    expect(was).toBeCloseTo(1000 / 90, 1);
    // Half a second of callbacks a third further apart, now and then.
    let t = 21_000;
    const drawn: number[] = [];
    const callbacks = (n: number, apart: number): void => {
      for (let i = 0; i < n; i += 1) {
        if (p.frame(t)) {
          p.worked(3);
          drawn.push(t);
        }
        t += apart;
      }
    };
    for (let k = 0; k < 10; k += 1) {
      callbacks(40, 14.9);
      callbacks(90, 1000 / 90);
    }
    expect(p.stats().displayMs / was).toBeLessThan(1.1);
    expect(Math.max(...gaps(drawn))).toBeLessThan(46);
    // A display that stays slower is one, and it is not drawn at fewer frames a second for that.
    drawn.length = 0;
    callbacks(600, 14.9);
    expect(p.stats().displayMs).toBeCloseTo(14.9, 1);
    expect(Math.max(...gaps(drawn))).toBeLessThan(35);
  });

  it('a level that promises a rate takes it back at once from one that was held lower', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    play(p, 60, 10, uneven60(), 0);
    expect(p.stats().steadyEvery).toBe(2);
    p.setLevelCap(60);
    expect(p.stats().steadyEvery).toBeUndefined();
    expect(new Set(gaps(play(p, 60, 3, () => 10, 10_000)))).toEqual(new Set([17]));
  });

  it('60 is halved for them only where the GPU needs longer than a refresh at its lowest resolution', () => {
    const page = new FramePacer();
    page.setLevelCap(null);
    judder(page, 60, 30, 30, { nowMs: 9, leastMs: 7 });
    expect(page.stats().steadyEvery).toBeUndefined();
    const gpu = new FramePacer();
    gpu.setLevelCap(null);
    judder(gpu, 60, 30, 30, { nowMs: 17.2, leastMs: 17.2 });
    expect(gpu.stats().steadyEvery).toBe(2);
    expect(gpu.stats().waitedFrames).toBeGreaterThan(10);
  });

  it('gives a lower resolution time to end the late frames, and not for ever', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    const lowers = { nowMs: 20, leastMs: 13 };
    judder(p, 60, 5, 3, lowers);
    expect(p.stats().steadyEvery).toBeUndefined();
    judder(p, 60, 12, 3, lowers);
    expect(p.stats().steadyEvery).toBe(2);
    // A GPU that no resolution helps: the rate is given up at once.
    const none = new FramePacer();
    none.setLevelCap(null);
    judder(none, 60, 5, 3, { nowMs: 20, leastMs: 18 });
    expect(none.stats().steadyEvery).toBe(2);
  });

  it('a late frame is the GPU\'s only when the page was done in time and its callback ran at its frame time', () => {
    const waits = (workMs: number, lateBy: number): number => {
      const p = new FramePacer();
      for (let i = 0; i < 60; i += 1) {
        p.frame((i * 1000) / 60);
        p.worked(5);
      }
      const last = (59 * 1000) / 60;
      p.worked(workMs);
      const t = last + 2000 / 60;
      p.frame(t, t + lateBy);
      return p.stats().waitedFrames;
    };
    expect(waits(5, 0.3)).toBe(1);
    // The page's own work ran past the refresh the frame was due at, or held its callback up.
    expect(waits(24, 0.3)).toBe(0);
    expect(waits(5, 6)).toBe(0);
  });

  it('a pinned cap is a measurement: every refresh it asks for is drawn', () => {
    const p = new FramePacer();
    p.pinCap(null);
    play(p, 120, 10, uneven(), 0);
    expect(p.stats().skippedFrames).toBe(0);
  });
});

describe('when a worker\'s tick is sent', () => {
  /** A 60 Hz page at a 30 cap whose drawing takes `workMs`; each drawn frame with the tick sent since the last, as [when, for which frame time]. */
  function ticks(workOf: number | ((draw: number) => number), jobsMs = 0): { drawn: number; sent: number; at: number }[] {
    const p = new FramePacer(30);
    const out: { drawn: number; sent: number; at: number }[] = [];
    let busy = 0;
    let ticked = false;
    let last: { sent: number; at: number } | null = null;
    for (let i = 0; i < 240; i += 1) {
      const t = i * (1000 / 60);
      const now = Math.max(t + 0.5, busy);
      const draws = p.frame(t);
      const due = p.ticksFor(t, now, draws, ticked);
      const answered: { sent: number; at: number } | null = last;
      if (due !== null) {
        last = { sent: now, at: due };
        ticked = true;
      }
      if (!draws) continue;
      ticked = due !== null;
      if (answered !== null) out.push({ drawn: t, ...answered });
      const workMs = typeof workOf === 'number' ? workOf : workOf(out.length);
      p.worked(workMs);
      busy = now + workMs + jobsMs;
    }
    return out.slice(60);
  }

  it('a draw that fits its refresh leaves the tick to the frame before the next draw: input a refresh old', () => {
    const r = ticks(10);
    expect(r.length).toBeGreaterThan(40);
    for (const x of r) {
      expect(x.drawn - x.at).toBeCloseTo(1000 / 60, 3);
      expect(x.sent - x.at).toBeLessThan(1);
    }
  });

  it('one that runs past it is ticked for before it is drawn: every draw has an answer of the same age, a refresh or more in the making', () => {
    const r = ticks(24);
    expect(r.length).toBeGreaterThan(40);
    for (const x of r) {
      expect(x.drawn - x.at).toBeCloseTo(1000 / 60, 3);
      expect(x.drawn - x.sent).toBeGreaterThan(1000 / 60);
    }
    // One tick a draw.
    expect(new Set(r.map((x) => x.at)).size).toBe(r.length);
  });

  it('the page\'s own jobs behind a draw count: they hold up the callback as much as the draw', () => {
    for (const x of ticks(10, 14)) expect(x.drawn - x.sent).toBeGreaterThan(1000 / 60);
  });

  it('a draw that runs long now and then is ticked for early in between too', () => {
    for (const x of ticks((draw) => (draw % 8 === 0 ? 24 : 10))) expect(x.drawn - x.sent).toBeGreaterThan(1000 / 60);
  });
});
