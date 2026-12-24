import { describe, expect, it } from 'vitest';

import { FramePacer, frameTargetMs, pacedIntervalMs } from './frame-pacing';

/** A page on a display of `hz` whose frames take `workMs(t)`: refreshes it works through give no callback. Drawn times. */
function play(p: FramePacer, hz: number, seconds: number, workMs: (t: number) => number, from: number): number[] {
  const refresh = 1000 / hz;
  const drawn: number[] = [];
  let n = 0;
  while (n * refresh < seconds * 1000) {
    const t = from + n * refresh;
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
/** Work that is over a 60 Hz refresh every other frame. */
const uneven60 = (): (() => number) => {
  let i = 0;
  return () => (i++ % 2 === 0 ? 12 : 20);
};

describe('the rate a page holds on a fast display', () => {
  it('120 Hz with room draws every refresh', () => {
    const p = new FramePacer();
    expect(new Set(gaps(play(p, 120, 5, () => 5, 0)))).toEqual(new Set([8]));
    expect(p.stats().steadyEvery).toBeUndefined();
  });

  it('120 Hz that keeps being missed becomes an even 60, not a mix of the two', () => {
    const p = new FramePacer();
    const drawn = play(p, 120, 10, uneven(), 0);
    expect(new Set(gaps(drawn.filter((t) => t > 4000)))).toEqual(new Set([17]));
    expect(p.stats().steadyEvery).toBe(2);
    expect(pacedIntervalMs(p.stats())).toBeCloseTo(1000 / 60, 1);
  });

  it('goes back to 120 once the work fits it, and not while it does not', () => {
    const p = new FramePacer();
    play(p, 120, 30, uneven(), 0);
    expect(p.stats().steadyEvery).toBe(2);
    play(p, 120, 20, () => 4, 30_000);
    expect(p.stats().steadyEvery).toBeUndefined();
  });

  it('tries the faster rate less often each time it does not hold (a GPU too slow for it shows no work here)', () => {
    const p = new FramePacer();
    let tries = 0;
    let every = 1;
    let t = 0;
    for (let i = 0; i < 300; i += 1) {
      // Only the page's work is told; the frame takes two refreshes whenever the page asks for each one.
      for (let k = 0; k < 120; k += 1) {
        const drew = p.frame(t);
        if (drew) p.worked(3);
        t += drew && (p.stats().steadyEvery ?? 1) === 1 && k % 3 === 0 ? 2000 / 120 : 1000 / 120;
      }
      const now = p.stats().steadyEvery ?? 1;
      if (now < every) tries += 1;
      every = now;
    }
    expect(tries).toBeGreaterThan(0);
    expect(tries).toBeLessThan(8);
  });

  it('a level capped at 60 is never halved, a 144 Hz display goes to 72, and a cap of 60 on 120 Hz stays 60', () => {
    const at60 = new FramePacer();
    at60.setLevelCap(60);
    play(at60, 60, 10, (t) => (Math.round(t / 17) % 2 === 0 ? 12 : 20), 0);
    expect(at60.stats().steadyEvery).toBeUndefined();
    const at144 = new FramePacer();
    let i = 0;
    play(at144, 144, 10, () => (i++ % 2 === 0 ? 5 : 9), 0);
    expect(at144.stats().steadyEvery).toBe(2);
    const capped = new FramePacer();
    capped.setLevelCap(60);
    play(capped, 120, 10, uneven(), 0);
    expect(capped.stats().steadyEvery).toBeUndefined();
    // 60 on 144 Hz alternates two and three refreshes: that is the cap, not a miss.
    const between = new FramePacer(60);
    play(between, 144, 10, () => 5, 0);
    expect(between.stats().steadyEvery).toBeUndefined();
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

  it('a level that promises a rate takes it back at once from one that was held lower', () => {
    const p = new FramePacer();
    p.setLevelCap(null);
    play(p, 60, 10, uneven60(), 0);
    expect(p.stats().steadyEvery).toBe(2);
    p.setLevelCap(60);
    expect(p.stats().steadyEvery).toBeUndefined();
    expect(new Set(gaps(play(p, 60, 3, () => 10, 10_000)))).toEqual(new Set([17]));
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
