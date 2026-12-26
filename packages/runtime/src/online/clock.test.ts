import { describe, expect, it } from 'vitest';
import { LedClock, Playback, PLAYBACK_DELAY_MIN_MS } from './clock';

const STEP = 1000 / 120;

describe('a clock led by another', () => {
  it('moves on evenly while the time it follows comes in bursts', () => {
    const c = new LedClock();
    c.step(STEP, 1000);
    let last = c.now!;
    let least = Infinity;
    let most = 0;
    for (let frame = 1; frame <= 120; frame += 1) {
      // Two steps a frame read the same clock.
      for (let i = 0; i < 2; i += 1) {
        const t = c.step(STEP, 1000 + frame * 2 * STEP)!;
        least = Math.min(least, t - last);
        most = Math.max(most, t - last);
        last = t;
      }
    }
    expect(least).toBeGreaterThan(STEP * 0.97);
    expect(most).toBeLessThan(STEP * 1.03);
    expect(Math.abs(last - (1000 + 240 * STEP))).toBeLessThan(STEP);
  });

  it('takes up a difference bit by bit, and a large one at once', () => {
    const c = new LedClock();
    c.step(STEP, 0);
    let steps = 0;
    while (Math.abs(100 + steps * STEP - c.now!) > 5 && steps < 2000) {
      steps += 1;
      const before = c.now!;
      const t = c.step(STEP, 100 + steps * STEP)!;
      expect(t - before).toBeLessThanOrEqual(STEP * 1.1 + 1e-9);
    }
    expect(steps).toBeLessThan(600);
    c.step(STEP, 50_000);
    expect(c.now).toBe(50_000);
    // Nothing to follow: it runs on by itself.
    c.step(STEP, null);
    expect(c.now).toBeCloseTo(50_000 + STEP, 6);
  });
});

describe('the time another machine is shown at', () => {
  /** Messages every `every` ms that take `ms(i)` to come; returns how often the shown time had no message after it. */
  const play = (every: number, ms: (i: number) => number, seconds = 10): { late: number; delay: number } => {
    const p = new Playback();
    const mail: { stamp: number; at: number }[] = [];
    for (let i = 0; i * every < seconds * 1000; i += 1) mail.push({ stamp: i * every, at: i * every + ms(i) });
    // One connection keeps its messages in order.
    for (let i = 1; i < mail.length; i += 1) mail[i]!.at = Math.max(mail[i]!.at, mail[i - 1]!.at);
    let next = 0;
    let late = 0;
    for (let now = 0; now < seconds * 1000; now += STEP) {
      while (next < mail.length && mail[next]!.at <= now) p.heard(mail[next++]!.stamp, now);
      const t = p.step(STEP, now);
      if (now > 2000 && (t === null || t > p.told!)) late += 1;
    }
    return { late, delay: p.delay };
  };

  it('stays a little more than the travel time and one gap behind', () => {
    const lan = play(1000 / 30, () => 2);
    expect(lan.late).toBe(0);
    expect(lan.delay).toBeLessThan(65);
    const far = play(1000 / 30, () => 80);
    expect(far.late).toBe(0);
    expect(far.delay).toBeGreaterThan(110);
    expect(far.delay).toBeLessThan(145);
  });

  it('keeps more room on a connection whose messages come unevenly', () => {
    // 40 to 90 ms, in a fixed uneven pattern.
    const r = play(1000 / 30, (i) => 40 + ((i * 37) % 51));
    expect(r.late).toBeLessThan(12);
    expect(r.delay).toBeGreaterThan(100);
  });

  it('goes on as before after a connection that stood still for a while', () => {
    const stall = (i: number): number => (i >= 90 && i < 150 ? 2000 - (i - 90) * 33 + 30 : 30);
    const before = play(1000 / 30, () => 30, 3);
    // Two seconds of nothing, then all of it at once: not a second behind from then on.
    const after = play(1000 / 30, stall, 5.5);
    expect(after.delay).toBeLessThan(before.delay + 200);
    expect(play(1000 / 30, stall, 20).delay).toBeLessThan(before.delay + 10);
  });

  it('is never ahead of this machine by a wrong estimate of the server time', () => {
    const p = new Playback();
    p.heard(1000, 900);
    p.step(STEP, 900);
    expect(p.delay).toBeGreaterThanOrEqual(PLAYBACK_DELAY_MIN_MS);
    expect(p.now!).toBeLessThan(900);
  });
});
