/**
 * Where a pushed body belongs and where it is, for each kind of thing that
 * moves it: a path keeps its own way with the push on top, a script that
 * takes the body on from where it finds it keeps the push, gravity takes both
 * along, and a body put somewhere else is there.
 */
import { describe, expect, it } from 'vitest';

import { Standing } from './standing';

/** A body whose transform is `p`; `write` is what moves it, told where it stood when the step began and where it is now. */
function run(steps: number, write: ((n: number, began: readonly number[], now: readonly number[]) => readonly number[] | null) | null, push: (n: number) => readonly [number, number], path = false, from: readonly number[] = [0, 0, 0]): { s: Standing; p: number[]; track: number[][] } {
  const s = new Standing();
  const p = [...from];
  s.start(p);
  const track: number[][] = [];
  for (let n = 1; n <= steps; n += 1) {
    const began = [...p];
    // A player pushes before the scripts move it.
    const [dx, dz] = push(n);
    if (dx !== 0 || dz !== 0) s.shift(p, dx, 0, dz);
    const at = write?.(n, began, [...p]) ?? null;
    if (at !== null) for (let k = 0; k < 3; k += 1) p[k] = at[k]!;
    s.note(p, path);
    s.endStep();
    track.push([...p]);
  }
  return { s, p, track };
}

/** Pushed 2 cm a step to the side, for ten steps. */
const shove = (n: number): readonly [number, number] => (n > 5 && n <= 15 ? [0, 0.02] : [0, 0]);
const near = (a: readonly number[], b: readonly number[]): void => a.forEach((x, k) => expect(x).toBeCloseTo(b[k]!, 9));

describe('Standing', () => {
  it('a body nothing moves is as far from home as it was pushed', () => {
    const { s, p } = run(20, null, shove);
    near(p, [0, 0, 0.2]);
    near(s.home, [0, 0, 0]);
    expect(s.atHome).toBe(false);
    s.back(p);
    near(p, [0, 0, 0]);
    expect(s.atHome).toBe(true);
  });

  it('a patrol goes on its own way, the push on top', () => {
    const { s, p } = run(40, (n) => [n * 0.03, 0, 0], shove, true);
    near(p, [1.2, 0, 0.2]);
    near(s.home, [1.2, 0, 0]);
    near(s.off, [0, 0, 0.2]);
    expect(s.walkedX).toBeCloseTo(1.2, 9);
    expect(s.walkedZ).toBe(0);
  });

  it('a script that works its place out by itself is told from one that goes on from where the body is', () => {
    // The first knows nothing of the push: it stays on top of a straight way, and of a circle.
    const straight = run(40, (n) => [n * 0.03, 0, 0], shove);
    near(straight.p, [1.2, 0, 0.2]);
    near(straight.s.off, [0, 0, 0.2]);
    const circle = (n: number): number[] => [2 * Math.cos(n / 60), 0, 2 * Math.sin(n / 60)];
    const round = run(200, circle, shove, false, circle(0));
    near(round.p, [circle(200)[0]!, 0, circle(200)[2]! + 0.2]);
    // The second takes the body on, from where the step began or from where the push has it now: that is where it goes on from.
    const on = run(40, (_, began) => [began[0]! + 0.03, 0, began[2]! + 0.01], shove);
    const live = run(40, (_, _began, now) => [now[0]! + 0.03, 0, now[2]! + 0.01], shove);
    for (const { s, p } of [on, live]) {
      near(p, [1.2, 0, 0.6]);
      expect(s.atHome).toBe(true);
    }
    // None makes the body jump or go faster when the push comes or ends, and its own steps are the script's.
    for (const [{ track, s }, z] of [[straight, 0], [on, 0.01], [live, 0.01]] as const) {
      for (let n = 1; n < track.length; n += 1) {
        expect(track[n]![0]! - track[n - 1]![0]!).toBeCloseTo(0.03, 9);
        expect(track[n]![2]! - track[n - 1]![2]!).toBeCloseTo(z + shove(n + 1)[1], 9);
      }
      expect(s.walkedX).toBeCloseTo(1.2, 9);
      expect(s.walkedZ).toBeCloseTo(40 * z, 9);
    }
  });

  it('along a coordinate a script does not write, or makes no step in, the body belongs where it did', () => {
    const writes: readonly ((n: number, began: readonly number[], now: readonly number[]) => readonly number[])[] = [
      // Along x by the time or on from where it is, z left as it is; and z written, but as it was when the step began.
      (n, _began, now) => [n * 0.03, now[1]!, now[2]!],
      (_n, _began, now) => [now[0]! + 0.03, now[1]!, now[2]!],
      (_n, began) => [began[0]! + 0.03, 0, began[2]!],
    ];
    // Pushed across its way only, and slantwise.
    for (const push of [shove, (n: number): readonly [number, number] => [shove(n)[1] / 4, shove(n)[1]]]) {
      for (const write of writes) {
        const { s, p, track } = run(60, write, push);
        expect(p[2]).toBeCloseTo(0.2, 9);
        expect(s.home[2]).toBeCloseTo(0, 9);
        for (let n = 1; n < track.length; n += 1) expect(track[n]![2]! - track[n - 1]![2]!).toBeCloseTo(push(n + 1)[1], 9);
        s.back(p);
        expect(p[2]).toBeCloseTo(0, 9);
      }
    }
  });

  it('a script that writes the same place every step holds the body there, the push on top', () => {
    const { s, p } = run(40, () => [0, 0, 0], shove);
    near(p, [0, 0, 0.2]);
    near(s.off, [0, 0, 0.2]);
    expect(s.walkedX).toBe(0);
    // Released from the push it is where it belongs, and what the script writes there is no step.
    s.back(p);
    p[0] = p[1] = p[2] = 0;
    s.note(p, false);
    expect(s.atHome).toBe(true);
    expect([s.stepX, s.stepZ]).toEqual([0, 0]);
  });

  it('a script that turns while the body is pushed is read right again as soon as the push changes', () => {
    // It turns by a right angle in the very step the push begins: that step could be read either way.
    const { p } = run(60, (n, began) => (n < 6 ? [began[0]! + 0.03, 0, began[2]!] : [began[0]!, 0, began[2]! - 0.03]), shove);
    expect(p[0]).toBeCloseTo(0.15, 6);
    // 55 steps of 3 cm the other way, less the push: at most one step of the push is counted wrong.
    expect(Math.abs(p[2]! - (-55 * 0.03 + 0.2))).toBeLessThan(0.05);
  });

  it('a fall takes home along', () => {
    const { s, p } = run(20, null, shove);
    p[1]! -= 0.5;
    expect(s.note(p, false)).toBe(false);
    near(s.home, [0, -0.5, 0]);
    near(s.off, [0, 0, 0.2]);
    near(p, [0, -0.5, 0.2]);
  });

  it('a body put somewhere else is there, whoever pushed it before', () => {
    const { s, p } = run(20, null, shove);
    p[0] = 5;
    expect(s.note(p, false)).toBe(true);
    near(p, [5, 0, 0.2]);
    expect(s.atHome).toBe(true);
    // A patrol that starts over is told by its own steps, though the body stood elsewhere.
    const walker = run(40, (n) => [n * 0.03, 0, 0], shove, true);
    walker.p[0] = 0;
    walker.p[2] = 0;
    expect(walker.s.note(walker.p, true)).toBe(true);
    near(walker.p, [0, 0, 0]);
  });
});
