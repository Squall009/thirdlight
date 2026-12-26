/**
 * A player seen through its own eyes, through the production game host on the
 * Rapier 3D backend: the eyes follow the capsule as it crouches, a stairway
 * reads as a slope, the character walks and faces where the mouse turns the
 * view, a lean stops at a wall, a script's placement turns the view, and the
 * simulation worker sees all of it the same way.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { ActionFrame } from '@thirdlight/runtime';

import { behaviorModule } from '../m22-worker/harness';
import { block, holdMove, HZ, runScene, sceneOf, STAND_Y, T, type Any, type Run } from './character-kit';

const runs: Run[] = [];
afterEach(async () => {
  for (const run of runs.splice(0)) await run.h.dispose();
});

const LOOKER = { faceView: true, crouch: true };
const eyes = (data: Record<string, unknown> = {}): Any => ({ id: 'eyes-0001', components: { transform: T([0, 3, 8]), virtualCamera: { rig: 'firstPerson', priority: 10, target: 'player-0001', yawAction: 'look', leanAction: 'lean', ...data } } });
/** The mouse moved this many pixels in a step. */
const mouse = (x: number, y = 0): Partial<ActionFrame> => ({ actions: { look: { v: x / 100, x: x / 100, y: y / 100, i: 2, p: 'none' } } });
const lean = (v: number): Partial<ActionFrame> => ({ actions: { lean: { v, p: 'held' } } });

async function play(controller: Any, extra: Any[], frames: readonly ActionFrame[], steps: number, more: Record<string, unknown> = {}): Promise<Run> {
  const run = await runScene('single', sceneOf(controller, [0, STAND_Y, 0], extra), frames, steps, more);
  runs.push(run);
  expect(run.errors).toEqual([]);
  return run;
}

/** Degrees between two ways to face, whatever turns apart. */
const apart = (a: number, b: number): number => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
/** How far the eyes are over the player's origin. */
const eyeHeight = (run: Run, step: number): number => run.at(step).view.position[1] - run.at(step).y;
/** m/s along an axis between two steps. */
const speed = (run: Run, axis: 'x' | 'z', from: number, to: number): number => ((run.at(to)[axis] - run.at(from)[axis]) / (to - from)) * HZ;

describe('a player seen through its own eyes', () => {
  it('looks out a little under the top of its capsule, and lower as it crouches', async () => {
    const run = await play(LOOKER, [eyes()], holdMove(300, 0, 1, (i) => (i >= 60 && i < 180 ? { actions: { crouch: { v: 1, p: i === 60 ? 'pressed' : 'held' } } } : {})), 300);
    // (To the millimetre or two the walk over a floor wavers by.)
    expect(eyeHeight(run, 59)).toBeCloseTo(0.8, 2);
    expect(eyeHeight(run, 150)).toBeCloseTo(0.2, 2);
    expect(eyeHeight(run, 290)).toBeCloseTo(0.8, 2);
    // Down with the capsule: never up again on the way.
    for (let i = 61; i < 120; i += 1) expect(eyeHeight(run, i)).toBeLessThan(eyeHeight(run, i - 1) + 2e-3);
    expect(run.at(150).view.leftOut).toEqual(['player-0001']);
  });

  it('walks where the mouse turns it, faces that way standing still, and strafes and backs up without turning', async () => {
    // Ahead (+Z); then a quarter turn to the right; then to its right; then back; then standing, turned about.
    const part = (i: number): [number, number] => (i < 180 ? [0, 1] : i < 300 ? [1, 0] : i < 420 ? [0, -1] : [0, 0]);
    const frames = holdMove(540, 0, 0, (i) => {
      const [moveX, moveY] = part(i);
      return { moveX, moveY, ...(i >= 60 && i < 75 ? mouse(100) : i === 440 ? mouse(-3000) : {}) };
    });
    const run = await play(LOOKER, [eyes()], frames, 540);
    expect(apart(run.at(50).facing, 0)).toBeCloseTo(0, 6);
    expect(speed(run, 'z', 20, 50)).toBeGreaterThan(1.9);
    // 1,500 pixels at 6 degrees for 100: 90 degrees, to face −X.
    expect(apart(run.at(150).view.heading!, 90)).toBeCloseTo(0, 6);
    expect(apart(run.at(150).facing, -90)).toBeCloseTo(0, 6);
    expect(speed(run, 'x', 120, 170)).toBeLessThan(-1.9);
    // Facing −X its right is −Z.
    expect(speed(run, 'z', 230, 290)).toBeLessThan(-1.9);
    expect(apart(run.at(290).facing, -90)).toBeCloseTo(0, 6);
    expect(speed(run, 'x', 350, 410)).toBeGreaterThan(1.9);
    expect(apart(run.at(410).facing, -90)).toBeCloseTo(0, 6);
    expect(apart(run.at(530).facing, 90)).toBeCloseTo(0, 6);
  });

  it('goes back to facing its movement while another camera shows it', async () => {
    const far: Any = { id: 'far-0001', components: { transform: T([0, 5, 20]), virtualCamera: { rig: 'fixed', priority: 20, blend: 'cut' } } };
    const run = await play(LOOKER, [eyes(), far], holdMove(120, 1, 0), 120);
    // That camera looks along −Z: right is +X.
    expect(speed(run, 'x', 60, 110)).toBeGreaterThan(1.9);
    expect(apart(run.at(110).facing, 90)).toBeCloseTo(0, 6);
    expect(run.at(110).view.leftOut).toBeUndefined();
  });

  it('sees a stairway as a slope', async () => {
    // Ten steps of 0.2 m, 0.5 m deep.
    const stairs = Array.from({ length: 10 }, (_, k) => block(`stair-${k}000`.slice(0, 10), [0, 0.1 * (k + 1), 2 + 0.5 * k + 5], [3, 0.1 * (k + 1), 5]));
    const run = await play(LOOKER, [eyes(), ...stairs], holdMove(480, 0, 1), 480);
    let body = 0;
    let view = 0;
    for (let i = 60; i < 440; i += 1) {
      body = Math.max(body, run.at(i).y - run.at(i - 1).y);
      view = Math.max(view, run.at(i).view.position[1] - run.at(i - 1).view.position[1]);
    }
    expect(run.at(440).y).toBeGreaterThan(2.8);
    // What a slope from edge to edge would lift it by in a step, walking at 2 m/s.
    const slope = ((0.2 / 0.5) * 2) / HZ;
    expect(body).toBeGreaterThan(4 * slope);
    expect(view).toBeLessThan(2 * slope);
    // At the top they stand where they do on any floor.
    expect(eyeHeight(run, 470)).toBeCloseTo(0.8, 2);
  });

  it('leans out to the side as far as a wall leaves room', async () => {
    // Facing +Z its right is −X: a wall half a metre that way.
    const wall = block('wall-0001', [-1, 1, 0], [0.5, 1, 2]);
    const run = await play(LOOKER, [eyes(), wall], holdMove(240, 0, 0, (i) => lean(i < 120 ? 1 : -1)), 240);
    // The eyes' own clearance (0.2 m) stays between them and the wall.
    expect(run.at(110).view.position[0] - run.at(110).x).toBeCloseTo(-0.3, 2);
    expect(run.at(230).view.position[0] - run.at(230).x).toBeCloseTo(0.4, 6);
  });

  it('a script that places the player turns the view with it, at once and level', async () => {
    const PLACER = `export default { instantiate: () => ({}), step: (_s, ctx) => {
      if (ctx.phase !== 'intent') return;
      if (ctx.stepIndex === 112) ctx.character.place([10, ${STAND_Y}, 5], 90);
    } };`;
    const placer = { id: 'placer', components: { transform: T([0, 0, 5]), behavior: { behaviorId: 'placer', values: {} } } };
    const run = await play(LOOKER, [eyes(), placer], holdMove(240, 0, 0, (i) => (i === 20 ? mouse(400, 300) : {})), 240, { behaviors: [behaviorModule('placer', PLACER)] });
    const placedAt = Array.from({ length: 200 }, (_, i) => i + 20).find((i) => run.at(i).x > 5)!;
    const before = run.at(placedAt - 1).view;
    expect(Math.asin(2 * (before.rotation[3] * before.rotation[0] - before.rotation[1] * before.rotation[2]))).toBeGreaterThan(0.2);
    const { view } = run.at(placedAt);
    expect(view.position[0]).toBeCloseTo(10, 2);
    // Facing +X: a heading of −90, level.
    expect(apart(view.heading!, -90)).toBeCloseTo(0, 6);
    expect(view.rotation[0]).toBeCloseTo(0, 9);
    expect(apart(run.at(placedAt + 1).facing, 90)).toBeCloseTo(0, 6);
  });

  it('sees and walks the same in the simulation worker', async () => {
    const frames = holdMove(240, 0.3, 1, (i) => (i % 3 === 0 ? mouse(40 - (i % 7) * 11, 5 - (i % 5) * 2) : i > 100 ? lean(1) : {}));
    const scene = sceneOf(LOOKER, [0, STAND_Y, 0], [eyes()]);
    const here = await play(LOOKER, [eyes()], frames, 240);
    const there = await runScene('worker', scene, frames, 240);
    runs.push(there);
    expect(there.errors).toEqual([]);
    expect(there.digests.slice(0, 240)).toEqual(here.digests.slice(0, 240));
  });
});
