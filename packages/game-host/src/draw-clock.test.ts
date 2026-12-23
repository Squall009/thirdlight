import { describe, expect, it } from 'vitest';

import { DrawClock } from './draw-clock';
import { FrameMirror } from './sim-state';
import type { FrameState } from './sim-protocol';

const STEP = 1 / 60;

/**
 * A page at `frames` (display times, in refreshes): each frame applies the answer to the tick before and draws. The
 * simulation runs whole steps by the tick's time; what is drawn is the game time of the view.
 */
function drawn(frames: readonly number[], answered: (i: number) => boolean = () => true): number[] {
  const clock = new DrawClock();
  const mirror = new FrameMirror();
  mirror.stepSeconds = STEP;
  const waiting: { state: FrameState; at: number }[] = [];
  let step = 0;
  return frames.map((f, i) => {
    const now = clock.at(f * STEP);
    if (answered(i)) for (const w of waiting.splice(0)) {
      mirror.apply(w.state, clock.stand(w.at, now));
      step = w.state.stepIndex;
    }
    const steps = now / STEP + 1e-6;
    waiting.push({ at: now, state: { seq: i, stepIndex: Math.floor(steps), simTime: 0, alpha: steps - Math.floor(steps), rate: 1, frameCount: i, state: 'running', paused: false, debugHeld: false } as unknown as FrameState });
    mirror.present(now);
    return step - 1 + mirror.alpha;
  });
}
const moves = (v: readonly number[]): number[] => v.slice(1).map((x, i) => x - v[i]!);

describe('the draw clock', () => {
  it('moves the view one step a refresh on an even display, whatever the phase', () => {
    for (const phase of [0.02, 0.5, 0.97]) for (const m of moves(drawn(Array.from({ length: 60 }, (_, i) => 10 + phase + i)).slice(3))) expect(m).toBeCloseTo(1, 3);
  });

  it('follows a faster display evenly', () => {
    for (const m of moves(drawn(Array.from({ length: 120 }, (_, i) => 10.3 + i / 2)).slice(3))) expect(m).toBeCloseTo(0.5, 3);
  });

  it('is back in place the frame after a missed refresh', () => {
    const at = [...Array.from({ length: 30 }, (_, i) => 10.4 + i), ...Array.from({ length: 30 }, (_, i) => 41.4 + i)];
    const v = drawn(at);
    // One refresh behind the display before the miss, and after it within the little the lag took on.
    expect(at[29]! - v[29]!).toBeCloseTo(2, 3);
    for (let i = 31; i < 60; i += 1) expect(Math.abs(at[i]! - v[i]! - 2)).toBeLessThan(0.07);
  });

  it('an answer a frame late never moves the view back, and leaves it in place', () => {
    const at = Array.from({ length: 40 }, (_, i) => 10.4 + i);
    const v = drawn(at, (i) => i !== 20);
    for (const m of moves(v.slice(3))) expect(m).toBeGreaterThanOrEqual(0);
    expect(at[30]! - v[30]!).toBeCloseTo(2, 1);
  });

  it('does not run backwards', () => {
    const c = new DrawClock();
    expect(c.at(5)).toBe(5);
    expect(c.at(4.99)).toBe(5);
    expect(c.at(5.01)).toBe(5.01);
  });
});
