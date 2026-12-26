/**
 * What its hands hold, stays where they hold it: a floor close under a
 * character that hangs, is pulled up or climbs a ledge does not draw it down
 * for a step and let it go again, and a climb ends where it then stands. A
 * camera at its eyes would show every tremble.
 */
import { describe, expect, it } from 'vitest';

import { block, marked, movesOf, play, sceneOf, STAND_Y, type Any, type Step } from './kit';

/** From the highest place of these steps on: the most it rises and the most it sinks in one step (m). */
function settling(steps: readonly Step[]): { rises: number; sinks: number } {
  const top = steps.reduce((best, s, i) => (s.y > steps[best]!.y ? i : best), 0);
  let rises = 0;
  let sinks = 0;
  for (let i = top + 1; i < steps.length; i += 1) {
    const d = steps[i]!.y - steps[i - 1]!.y;
    rises = Math.max(rises, d);
    sinks = Math.max(sinks, -d);
  }
  return { rises, sinks };
}

/** It only settles: what it rises again is rounding, and it sinks two millimetres in a step at most. */
function settles(steps: readonly Step[], floor: number): void {
  const { rises, sinks } = settling(steps);
  expect(rises).toBeLessThan(0.0005);
  expect(sinks).toBeLessThan(0.002);
  expect(steps[steps.length - 1]).toMatchObject({ grounded: true });
  expect(steps[steps.length - 1]!.y).toBeCloseTo(floor + STAND_Y, 2);
}

/** A block 4 m wide and deep whose top is `top` metres up, its front at z −2. */
const deck = (top: number): Any => block('deck-0001', [0, top / 2, -4], [2, top / 2, 2]);

describe('its height', () => {
  it.each([
    ['', {}],
    [' with the arcade controls', { profile: 'arcade' }],
  ])('holds still on a ledge that leaves its feet just over the floor%s', async (_, controller) => {
    // 2.1 m up: its feet are 5 cm over the floor.
    const p = await play('single', sceneOf(controller, [0, STAND_Y, -1], [marked(deck(2.1))]), (s) => ({ y: s < 60 ? 1 : 0, x: s > 150 ? 1 : 0, jump: s > 30 && s < 40 }), 240);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    const hangs = p.steps.slice(120);
    expect(hangs[hangs.length - 1]!.x).toBeGreaterThan(0.5);
    for (const s of hangs) expect(Math.abs(s.y - 0.95)).toBeLessThan(0.0005);
  });

  it.each([
    ['', {}],
    [' with the arcade controls', { profile: 'arcade' }],
  ])('settles where it is pulled up%s', async (_, controller) => {
    const p = await play('single', sceneOf(controller, [0, STAND_Y, -1], [marked(deck(2.5))]), (s) => ({ y: s < 60 || (s > 150 && s < 240) ? 1 : 0, jump: s > 30 && s < 40 }), 330);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    settles(p.steps.slice(151), 2.5);
  });

  it('settles where it jumps onto a block at a run', async () => {
    const p = await play('single', sceneOf({}, [0, STAND_Y, 1], [marked(deck(0.9))]), (s) => ({ y: s < 110 ? 1 : 0, jump: s >= 66 && s < 74, actions: { run: true } }), 220);
    expect(movesOf(p.steps)).toEqual(['climbUp']);
    settles(p.steps.slice(66), 0.9);
  });

  it('settles on a ledge that a push takes it up', async () => {
    const p = await play('single', sceneOf({ ledgeClimb: true, ledgeHeight: 1.2 }, [0, STAND_Y, -1], [deck(1)]), (s) => ({ y: s < 140 ? 1 : 0 }), 240);
    expect(movesOf(p.steps)).toEqual([]);
    settles(p.steps, 1);
  });
});
