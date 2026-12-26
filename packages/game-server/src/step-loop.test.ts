import { describe, expect, it } from 'vitest';

import { StepLoop, type LoopClock } from './step-loop';

/** A clock the test moves: timers run in their order, each at its time or later. */
class TestClock implements LoopClock {
  at = 1000;
  private timers: { at: number; fn: () => void }[] = [];
  now = (): number => this.at;
  after = (ms: number, fn: () => void): (() => void) => {
    const t = { at: this.at + ms, fn };
    this.timers.push(t);
    return () => void (this.timers = this.timers.filter((x) => x !== t));
  };

  run(ms: number, late = 0): void {
    const end = this.at + ms;
    for (;;) {
      const next = this.timers.sort((a, b) => a.at - b.at)[0];
      if (next === undefined || next.at > end) break;
      this.timers.shift();
      this.at = Math.max(this.at, next.at + late);
      next.fn();
    }
    this.at = Math.max(this.at, end);
  }
}

describe('the clock of a game nobody draws', () => {
  it('keeps real time when every timer comes late', () => {
    const clock = new TestClock();
    const times: number[] = [];
    const loop = new StepLoop(50, (now) => (times.push(now), true), clock);
    loop.start();
    clock.run(10_000, 3);
    // Fifty a second over the whole time, though each comes 3 ms after it was due.
    expect(times.length).toBeGreaterThanOrEqual(499);
    expect(times.length).toBeLessThanOrEqual(501);
    expect(times[0]).toBeCloseTo(1.003);
    loop.stop();
    clock.run(1000);
    expect([times.length <= 501, loop.running]).toEqual([true, false]);
  });

  it('starts its count again after a long sleep instead of running after it', () => {
    const clock = new TestClock();
    let slow = 0;
    let frames = 0;
    const loop = new StepLoop(50, () => {
      frames += 1;
      clock.at += slow;
      slow = 0;
      return true;
    }, clock);
    loop.start();
    clock.run(1000);
    expect(loop.take()).toEqual({ frames: 51, busyMs: 0, longestMs: 0, late: 0 });
    // The machine slept for a minute in the middle of a frame.
    slow = 60_000;
    clock.run(61_000);
    frames = 0;
    clock.run(1000);
    expect(frames).toBe(50);
    const { late, longestMs } = loop.take();
    expect([late, longestMs]).toEqual([1, 60_000]);
    // A short hold-up is caught up with.
    slow = 50;
    clock.run(1000);
    expect(loop.take().frames).toBe(50);
  });

  it('ends with the frame that says so, or that stops it', () => {
    const clock = new TestClock();
    let left = 3;
    const loop = new StepLoop(50, () => (left -= 1) > 0, clock);
    loop.start();
    clock.run(1000);
    expect([left, loop.running]).toEqual([0, false]);
    const other: StepLoop = new StepLoop(50, () => (other.stop(), true), clock);
    other.start();
    clock.run(1000);
    expect([other.running, other.take().frames]).toEqual([false, 1]);
  });
});
