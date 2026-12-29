/** A player that runs, through the production game host on the Rapier 3D backend: while its key is held, or switched on by a press until the move input is let go. */
import { afterEach, expect, it } from 'vitest';

import type { ActionFrame } from '@thirdlight/runtime';

import { HZ, runScene, sceneOf, STAND_Y, type Any, type Run } from './character-kit';

const runs: Run[] = [];
afterEach(async () => {
  for (const run of runs.splice(0)) await run.h.dispose();
});

/** A move along x while `moves`, with the run key pressed at some steps and held between others. */
async function play(controller: Any, steps: number, moves: (i: number) => boolean, presses: readonly number[], held: readonly [number, number] = [-1, -1]): Promise<(from: number, to: number) => number> {
  const frames = Array.from({ length: steps }, (_, i) => ({
    stepIndex: i,
    actions: { move: { v: moves(i) ? 1 : 0, x: moves(i) ? 1 : 0, y: 0, p: 'none' }, run: presses.includes(i) ? { v: 1, p: 'pressed' } : i >= held[0] && i < held[1] ? { v: 1, p: 'held' } : { v: 0, p: 'none' } },
  })) as unknown as ActionFrame[];
  const run = await runScene('single', sceneOf({ walkSpeed: 2, runSpeed: 5, ...controller }, [0, STAND_Y, 0], []), frames, steps);
  runs.push(run);
  expect(run.errors).toEqual([]);
  return (from, to) => ((run.at(to).x - run.at(from).x) / (to - from)) * HZ;
}

it('runs while the key is held; switched, from one press to the next', async () => {
  const always = (): boolean => true;
  const holding = await play({}, 360, always, [100]);
  expect(holding(160, 340)).toBeCloseTo(2, 1);
  const switched = await play({ runToggle: true }, 360, always, [100, 240]);
  expect(switched(60, 99)).toBeCloseTo(2, 1);
  expect(switched(160, 239)).toBeCloseTo(5, 1);
  expect(switched(300, 350)).toBeCloseTo(2, 1);
});

it('letting go of the stick ends a switched run; a key held before the move counts', async () => {
  const speed = await play({ runToggle: true }, 480, (i) => i < 200 || i >= 260, [60]);
  expect(speed(120, 199)).toBeCloseTo(5, 1);
  expect(speed(330, 470)).toBeCloseTo(2, 1);
  const before = await play({ runToggle: true }, 240, (i) => i >= 40, [20], [21, 60]);
  expect(before(120, 230)).toBeCloseTo(5, 1);
});
