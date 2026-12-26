/** What a character is after once something keeps it from going there: a wall, or somebody who does not give way. */
import { describe, expect, it } from 'vitest';

import { besideWall, heldBack, wallOf, type Steering } from './character-moves';
import type { CharacterMoveResult3D } from './ports';

/** A step that asked for one move along the ground and got another. */
const moved = (asked: readonly [number, number], got: readonly [number, number], wall = true): CharacterMoveResult3D =>
  ({ requested: { x: asked[0], y: 0, z: asked[1] }, applied: { x: got[0], y: 0, z: got[1] }, contacts: { wall } }) as CharacterMoveResult3D;
const STEERING: Steering = { vx: 0, vz: 4, toX: 0, toZ: 5, acceleration: 8, deceleration: 10, turn: 0, turnSpeed: 6 };

describe('a wall', () => {
  it('is on the side the last move was cut on, and leaves what goes along it', () => {
    const wall = wallOf(moved([0.02, 0.05], [0.02, 0]))!;
    expect(wall[0]).toBeCloseTo(0, 9);
    expect(wall[1]).toBeCloseTo(1, 9);
    expect(besideWall(2, 5, wall)).toEqual([2, 0]);
    // Away from it everything is left.
    expect(besideWall(2, -5, wall)).toEqual([2, -5]);
  });

  it('is none without a contact, before the first move, and when nothing was cut', () => {
    expect(wallOf(undefined)).toBeNull();
    expect(wallOf(moved([0, 0.05], [0, 0], false))).toBeNull();
    expect(wallOf(moved([0, 0.05], [0, 0.05]))).toBeNull();
    expect(besideWall(2, 5, null)).toEqual([2, 5]);
  });
});

describe('somebody others hold back', () => {
  it('wants in vain what is in vain: all of it before one who does not move, a part of it when they are pushed along', () => {
    const stopped = heldBack(STEERING, 0, 4);
    expect([stopped.vx, stopped.vz, stopped.toX, stopped.toZ]).toEqual([0, 0, 0, 0]);
    expect(stopped.against).toEqual([0, 1]);
    const slowed = heldBack(STEERING, 0, 1);
    expect(slowed.vz).toBeCloseTo(3, 9);
    expect(slowed.toZ).toBeCloseTo(3.75, 9);
    // The rest of how it goes about stays.
    expect(slowed).toMatchObject({ acceleration: 8, deceleration: 10, turn: 0, turnSpeed: 6 });
  });

  it('goes on beside who is only in part of its way, and as it was when nobody is in it or they push it on', () => {
    const past = heldBack({ ...STEERING, vx: 3, toX: 3 }, 3, 0);
    expect([past.vx, past.vz, past.toX, past.toZ]).toEqual([0, 4, 0, 5]);
    expect(heldBack(STEERING, 0, 0)).toBe(STEERING);
    expect(heldBack(STEERING, 0, -2)).toBe(STEERING);
  });
});
