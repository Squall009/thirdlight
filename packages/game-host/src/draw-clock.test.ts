import { describe, expect, it } from 'vitest';

import { DrawClock } from './draw-clock';
import { FrameMirror } from './sim-state';
import { CAMERA_POSE_FLOATS, STEP_PAIR_STRIDE, TRANSFORM_STRIDE, type FrameState } from './sim-protocol';

const STEP = 1 / 60;

/** What the worker finished at `steps` (a whole one and a part): a thing and the camera, both standing at the step's own number. */
function answer(seq: number, steps: number): FrameState {
  const step = Math.floor(steps);
  const xf = new Float64Array(STEP_PAIR_STRIDE);
  const pose = new Array<number>(2 * CAMERA_POSE_FLOATS).fill(1);
  [step - 1, step].forEach((x, i) => {
    xf.set([x, 0, 0, 0, 0, 0, 1, 1, 1, 1], i * TRANSFORM_STRIDE);
    pose.splice(i * CAMERA_POSE_FLOATS, 7, x, 0, 0, 0, 0, 0, 1);
  });
  return { seq, stepIndex: step, simTime: step * STEP, alpha: steps - step, rate: 1, frameCount: seq, state: 'running', paused: false, debugHeld: false, rows: { gone: [], from: 0, ids: ['a'] }, xf, cam: { pose, view: {} } } as unknown as FrameState;
}

/**
 * A page at `frames` (display times, in refreshes): each frame applies the answer to the tick before and draws. The
 * simulation runs whole steps by the tick's time; what is drawn is the game time a moving thing is shown at, and the
 * camera with it.
 */
function drawn(frames: readonly number[], answered: (i: number) => boolean = () => true): number[] {
  const clock = new DrawClock();
  const mirror = new FrameMirror();
  mirror.stepSeconds = STEP;
  const waiting: { state: FrameState; at: number }[] = [];
  const at = [0, 0, 0];
  const camera = [0, 0, 0];
  return frames.map((f, i) => {
    const now = clock.at(f * STEP);
    if (answered(i)) for (const w of waiting.splice(0)) mirror.apply(w.state, clock.stand(w.at, now));
    waiting.push({ at: now, state: answer(i, now / STEP + 1e-6) });
    mirror.present(now);
    if (mirror.rowCount() === 0) return 0;
    mirror.readRow(0, at, [0, 0, 0, 1], [1, 1, 1]);
    mirror.views.read(mirror.alpha, camera, [0, 0, 0, 1]);
    expect(camera[0]).toBeCloseTo(at[0]!, 9);
    return at[0]!;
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

  it('moves the view about as far as the time between two pictures, though they begin unevenly', () => {
    // Pictures begun as the graphics card lets go of the ones before: 0.75, 1 or 1.45 steps apart.
    const at: number[] = [10];
    for (let i = 1; i < 400; i += 1) at.push(at[i - 1]! + [1.2, 0.75, 1.3, 1, 1.45, 0.8, 1.1][i % 7]!);
    const v = drawn(at);
    const off = moves(v).slice(20).map((m, i) => m - (at[i + 21]! - at[i + 20]!));
    // Never a whole step ahead, with a picture that stands still behind it.
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(0.6);
    expect(Math.min(...moves(v).slice(20))).toBeGreaterThan(0.3);
  });

  it('does not run backwards', () => {
    const c = new DrawClock();
    expect(c.at(5)).toBe(5);
    expect(c.at(4.99)).toBe(5);
    expect(c.at(5.01)).toBe(5.01);
  });
});
