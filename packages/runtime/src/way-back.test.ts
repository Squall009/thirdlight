/**
 * The way back of somebody who was pushed off: when they set out, straight or
 * the way they came, what they do when they do not get on, and that they
 * always arrive in the end.
 */
import { describe, expect, it } from 'vitest';

import { WayBack, type Got } from './way-back';

const DT = 1 / 60;

/** Somebody who belongs at (0, 0), stands at (`x`, `z`) and came there along `came`; `lets` says how much of a step the world lets them go (1: all of it), `sees` whether the straight way looks free. */
function walker(x: number, z: number, o: { came?: readonly (readonly [number, number])[]; delay?: number; speed?: number; lets?: (x: number, z: number, n: number) => number; level?: boolean; sees?: (x: number, z: number) => boolean } = {}) {
  const back = new WayBack(o.delay ?? 0.5, o.speed ?? 1.2);
  const at = { x, z, n: 0, looks: 0 };
  const out = { x: 0, z: 0 };
  back.reset();
  for (const [px, pz] of [...(o.came ?? []), [x, z] as const]) back.note(px, pz, 0, 0);
  back.disturbed();
  const step = (): Got | 'rests' => {
    at.n += 1;
    if (!back.rested(DT)) return 'rests';
    back.step(DT, at.x, at.z, 0, 0, () => {
      at.looks += 1;
      return o.sees?.(at.x, at.z) ?? true;
    }, out);
    const share = o.lets?.(at.x + out.x, at.z + out.z, at.n) ?? 1;
    at.x += out.x * share;
    at.z += out.z * share;
    back.note(at.x, at.z, 0, 0);
    return back.made(DT, at.x, at.z, 0, 0, share < 1 && o.level !== false);
  };
  /** Steps until one goes as `until` says: how many (`most`: it never did). */
  const run = (until: Got, most = 6000): number => {
    for (let i = 1; i <= most; i += 1) if (step() === until) return i;
    return most;
  };
  return { back, at, step, run };
}

describe('WayBack', () => {
  it('waits, then walks: gently off, never faster than its pace, gently to a stop', () => {
    const w = walker(2, 1);
    const speeds: number[] = [];
    let last = { ...w.at };
    for (let i = 0; i < 1000; i += 1) {
      const got = w.step();
      speeds.push(Math.hypot(w.at.x - last.x, w.at.z - last.z) / DT);
      last = { ...w.at };
      if (got === 'back') break;
    }
    const waits = speeds.findIndex((v) => v > 0);
    expect(waits * DT).toBeCloseTo(0.5, 1);
    expect(Math.max(...speeds)).toBeCloseTo(1.2, 6);
    // From one step to the next it never changes by more than its ease (4 m/s²).
    for (let i = 1; i < speeds.length - 1; i += 1) expect(Math.abs(speeds[i]! - speeds[i - 1]!)).toBeLessThan(4 * DT + 0.02);
    // 2.24 m at 1.2 m/s, and a little for both ends.
    expect(speeds.length * DT).toBeGreaterThan(0.5 + 2.236 / 1.2);
    expect(speeds.length * DT).toBeLessThan(0.5 + 2.236 / 1.2 + 0.8);
    expect(Math.hypot(w.at.x, w.at.z)).toBeLessThan(1e-3);
  });

  it('a push on the way makes it wait again', () => {
    const w = walker(2, 0);
    for (let i = 0; i < 60; i += 1) w.step();
    expect(w.back.speed).toBeGreaterThan(1);
    w.back.disturbed();
    expect(w.back.speed).toBe(0);
    for (let i = 0; i < 29; i += 1) expect(w.step()).toBe('rests');
    expect(w.run('back')).toBeLessThan(200);
  });

  it('goes the way it came where the straight way is not free, and straight again once it is', () => {
    // It was pushed round a corner: along x, then along z.
    const came = Array.from({ length: 20 }, (_, i): [number, number] => (i < 10 ? [i * 0.3, 0] : [3, (i - 9) * 0.3]));
    const seen: [number, number][] = [];
    const w = walker(3, 3.3, { came, sees: (x) => x < 2.5, lets: (x, z) => {
      seen.push([x, z]);
      return 1;
    } });
    expect(w.run('back')).toBeLessThan(6000);
    // It kept to the corner instead of cutting it.
    expect(Math.min(...seen.map(([x, z]) => Math.max(Math.abs(x - 3), Math.abs(z))))).toBeLessThan(0.35);
    // It does not look every step.
    expect(w.at.looks).toBeLessThan(w.at.n / 8);
  });

  it('takes the way it came when it does not get on straight, though that looked free', () => {
    const came = Array.from({ length: 12 }, (_, i): [number, number] => (i < 6 ? [0, i * 0.5] : [(i - 5) * 0.5, 2.5]));
    // A low wall across the straight way, or a cow: open at x = 0.
    for (const level of [true, false]) {
      const w = walker(3, 2.5, { came, level, lets: (x, z) => (z < 1.5 && z > 1.2 && x > 0.3 ? 0 : 1) });
      expect(w.run('back')).toBeLessThan(900);
    }
  });

  it('stands and tries again later when somebody is in its place, and is back once they are gone', () => {
    const w = walker(2, 0, { level: false, lets: (x, _z, n) => (x < 0.6 && n < 1500 ? 0 : 1) });
    const first = w.run('blocked');
    expect(first * DT).toBeLessThan(0.5 + 1.4 / 1.2 + 1.5 + 0.5);
    expect(w.back.speed).toBe(0);
    expect(w.step()).toBe('rests');
    // Again and again, and it never goes through them.
    for (let i = 0; i < 8; i += 1) expect(w.run('blocked')).toBeLessThan(200);
    expect(w.back.lost).toBe(false);
    expect(w.at.x).toBeGreaterThan(0.59);
    expect(w.run('back')).toBeLessThan(400);
  });

  it('gives itself longer to go round something, and stands for a while when that led nowhere', () => {
    let gone = false;
    const w = walker(2, 0, { level: false, lets: (x) => (x < 1 && !gone ? 0 : 1) });
    /** Steps until one goes as `until` says, going round what holds it at 1 m. */
    const run = (until: Got | 'rests'): number => {
      for (let i = 1; ; i += 1) {
        if (w.step() === until || i > 6000) return i * DT;
        if (!gone && w.at.x < 1.05) w.back.rounds();
      }
    };
    expect(run('blocked')).toBeGreaterThan(0.5 + 1 / 1.2 + 6);
    expect(w.at.x).toBeGreaterThan(0.99);
    expect(run('on')).toBeGreaterThan(5);
    // Nothing in the way any more: it is as quick to stop as ever when it does not get on then.
    gone = true;
    expect(run('back')).toBeLessThan(2);
    const again = walker(2, 0, { level: false, lets: (x) => (x < 0.5 ? 0 : 1) });
    for (let i = 0; i < 60; i += 1) again.step();
    again.back.rounds();
    expect(again.run('blocked') * DT).toBeLessThan(3);
  });

  it('one only the level keeps from there goes through it in the end', () => {
    const w = walker(2, 0, { lets: (x) => (x < 1 ? 0 : 1) });
    let tries = 0;
    while (!w.back.lost && tries < 20) {
      w.run('blocked');
      tries += 1;
    }
    expect(tries).toBe(5);
    expect(w.at.x).toBeGreaterThanOrEqual(1);
    // A new push starts it over.
    w.back.disturbed();
    expect(w.back.lost).toBe(false);
  });
});
