/**
 * What a 3D character's controller says about where it is taking its
 * character (a matching motion reads the way ahead from it): the velocity it
 * has and the one it is after, how fast it gets there, and the turn that is
 * left — checked against where the character really goes.
 */
import { describe, expect, it } from 'vitest';

import { block, DT, holdMove, runScene, sceneOf, STAND_Y, type Any, type Run } from './character-kit';

const SPEED = 4;
const wall = block('wall-1', [2.25, 1.5, 0], [0.25, 1.5, 6]);

/** Hold a move for `held` steps, in a run of `steps`. */
async function walk(controller: Any, extra: Any[], held: number, move: [number, number], steps = held, frame?: (i: number) => Any): Promise<Run> {
  const r = await runScene('single', sceneOf(controller, [0, STAND_Y, 0], extra), holdMove(held, move[0], move[1], frame), steps);
  await r.h.dispose();
  expect(r.errors).toEqual([]);
  return r;
}

describe.each([['plain', {}], ['arcade', { profile: 'arcade', faceMovement: true }]])('the %s controller tells where it takes its character', (profile, base) => {
  const controller = { walkSpeed: SPEED, acceleration: 10, deceleration: 20, turnSpeed: 180, ...base };

  it('along its input: the speed, the way it goes from here and the turn that is left', async () => {
    const r = await walk(controller, [], 120, [1, 0]);
    const from = r.steers[11];
    expect(from.toX).toBeCloseTo(SPEED, 6);
    expect(from.toZ).toBeCloseTo(0, 6);
    expect(from.vx).toBeCloseTo(10 * 12 * DT, 6);
    // From +Z toward +X, a quarter turn less what twelve steps turned.
    expect(from.turnSpeed).toBeCloseTo(Math.PI, 6);
    expect(from.turn).toBeCloseTo(Math.PI / 2 - Math.PI * 12 * DT, 4);
    // The way ahead worked out from it is the one it goes.
    let [x, v] = [r.path[11]![0]!, from.vx as number];
    for (let i = 12; i < 90; i += 1) {
      v = Math.min(from.toX, v + from.acceleration * DT);
      x += v * DT;
    }
    expect(r.path[89]![0]!).toBeCloseTo(x, 2);
    expect(r.steers[89].turn).toBeCloseTo(0, 6);
  }, 60_000);

  it('to rest when the input is let go, keeping its facing', async () => {
    const r = await walk(controller, [], 100, [1, 0], 110);
    const letGo = r.steers.findIndex((s) => s.toX === 0);
    expect(letGo).toBeGreaterThan(50);
    expect(r.steers[letGo]).toMatchObject({ deceleration: 20, turn: 0 });
    expect(r.steers[letGo].vx).toBeCloseTo(SPEED - 20 * DT, 6);
    expect(r.steers[letGo + 5].vx).toBeCloseTo(SPEED - 6 * 20 * DT, 6);
  }, 60_000);

  it('none of it into a wall it pushes against, all of it along the wall, and nowhere in a corner', async () => {
    // (At every step from half a second after it got there, the input still held. A trace is left: the physics keeps a skin between the two.)
    const late = async (walls: Any[], move: [number, number]): Promise<Any[]> => (await walk(controller, walls, 240, move)).steers.slice(155, 225);
    for (const straight of await late([wall], [1, 0])) {
      expect(Math.hypot(straight.toX, straight.toZ)).toBeLessThan(0.05 * SPEED);
      expect(Math.abs(straight.vx)).toBeLessThan(0.05 * SPEED);
    }
    for (const along of await late([wall], [0.7071, 0.7071])) {
      expect(Math.abs(along.toX)).toBeLessThan(0.05);
      expect(along.toZ).toBeCloseTo(-SPEED * 0.7071, 1);
      expect(along.vz).toBeLessThan(-SPEED * 0.7071 * 0.97);
    }
    for (const corner of await late([wall, block('wall-2', [0, 1.5, -2.25], [6, 1.5, 0.25])], [0.7071, 0.7071])) expect(Math.hypot(corner.toX, corner.toZ)).toBeLessThan(0.05);
  }, 60_000);

  if (profile === 'arcade') return;

  it('less sharply in the air, and nowhere while it climbs a ledge', async () => {
    const jump = await walk({ ...controller, airControl: 0.25 }, [], 60, [1, 0], 60, (i) => (i >= 30 ? { jump: i === 30 ? 'pressed' : 'held' } : {}));
    const up = jump.path.findIndex((p) => p[3] === 0);
    expect(up).toBeGreaterThan(5);
    expect(jump.steers[up - 2].acceleration).toBeCloseTo(10, 6);
    expect(jump.steers[up + 2].acceleration).toBeCloseTo(2.5, 6);

    const ledge = await walk({ ...controller, ledgeClimb: true }, [block('ledge-1', [3, 0.5, 0], [1, 0.5, 2])], 200, [1, 0]);
    const rising = ledge.path.flatMap((p, i) => (p[1]! > STAND_Y + 0.1 && p[1]! < STAND_Y + 0.9 ? [i] : []));
    expect(rising.length).toBeGreaterThan(10);
    expect(rising.filter((i) => ledge.steers[i] !== null)).toEqual([]);
    expect(ledge.steers[0]).not.toBeNull();
  }, 60_000);
});
