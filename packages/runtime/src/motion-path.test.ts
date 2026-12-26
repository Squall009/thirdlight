/** The way an object is going: steered as its controller moves it, or watched. */
import { describe, expect, it } from 'vitest';

import { angleDelta, approach2, speedsUp, turnToward, type Steering } from './character-moves';
import type { PathPoint } from './motion-frames';
import { MotionPath } from './motion-path';

const DT = 1 / 60;
const AHEAD = [1 / 3, 2 / 3, 1];
const ahead = (path: MotionPath): PathPoint[] => {
  const out: PathPoint[] = [];
  path.ahead(AHEAD, out);
  return out;
};
const steer = (extra: Partial<Steering>): Steering => ({ vx: 0, vz: 0, toX: 0, toZ: 0, acceleration: 8, deceleration: 10, turn: 0, turnSpeed: 6, ...extra });

describe('a steered object', () => {
  it('will be where its controller takes it while the input stays', () => {
    // From running along Z to running along X, turning as it goes.
    let [x, z, vx, vz, yaw] = [0, 0, 0, 3, 0];
    const [toX, toZ] = [3, 0];
    const path = new MotionPath();
    path.move(x, z, yaw, 1, steer({ vx, vz, toX, toZ, turn: Math.PI / 2 }), DT);
    const told = ahead(path);
    AHEAD.forEach((t, i) => {
      [x, z, vx, vz, yaw] = [0, 0, 0, 3, 0];
      for (let k = 0; k < Math.round(t / DT); k += 1) {
        [vx, vz] = approach2(vx, vz, toX, toZ, (speedsUp(vx, vz, toX, toZ) ? 8 : 10) * DT);
        yaw = turnToward(yaw, Math.PI / 2, 6 * DT);
        x += vx * DT;
        z += vz * DT;
      }
      expect(Math.hypot(told[i]!.x - x, told[i]!.z - z), `after ${t} s`).toBeLessThan(0.04);
      expect(told[i]!.yaw).toBeCloseTo(yaw, 6);
    });
  });

  it('comes to rest where its deceleration leaves it, and keeps its facing', () => {
    const path = new MotionPath();
    path.move(1, 2, 0.5, 1, steer({ vx: 0, vz: 4, turn: 0 }), DT);
    const [, , last] = ahead(path);
    // 4 m/s at 10 m/s²: 0.8 m.
    expect(last!.z - 2).toBeCloseTo(0.8, 1);
    expect(last!.x).toBeCloseTo(1, 9);
    expect(last!.yaw).toBeCloseTo(0.5, 9);
  });

  it('tells what it is after, so a change of the input shows at once', () => {
    const path = new MotionPath();
    path.move(0, 0, 0.25, 1, steer({ toZ: 3, turn: 0.5 }), DT);
    expect(path.wants()).toEqual([0, 3, 0.75]);
  });
});

describe('a watched object', () => {
  it('goes on as it has moved, and a turn it is in runs out', () => {
    const path = new MotionPath();
    // Two metres a second round to the left, a radian a second.
    let [x, z, yaw] = [0, 0, 0];
    for (let i = 0; i < 60; i += 1) {
      yaw += DT;
      x += 2 * Math.sin(yaw) * DT;
      z += 2 * Math.cos(yaw) * DT;
      path.move(x, z, yaw, 1, null, DT);
    }
    expect(Math.hypot(path.vx, path.vz)).toBeCloseTo(2, 1);
    expect(path.wants()).toBeNull();
    const points = ahead(path);
    const last = points[2]!;
    expect(Math.hypot(last.x - x, last.z - z)).toBeCloseTo(2, 1);
    expect(angleDelta(yaw, last.yaw)).toBeGreaterThan(0.1);
    expect(angleDelta(yaw, last.yaw)).toBeLessThan(0.3);
  });

  it('that was put somewhere else has not moved there; one its ground carries does not go anywhere', () => {
    const path = new MotionPath();
    path.move(0, 0, 0, 1, null, DT);
    expect(path.placed).toBe(true);
    path.move(0.05, 0, 0, 1, null, DT);
    expect(path.placed).toBe(false);
    path.move(40, 0, 0, 1, null, DT);
    expect(path.placed).toBe(true);
    expect(path.vx).toBe(0);
    for (let i = 1; i <= 30; i += 1) {
      path.carry(0.02, 0);
      path.move(40 + 0.02 * i, 0, 0, 1, null, DT);
    }
    expect(path.vx).toBeCloseTo(0, 9);
  });
});
