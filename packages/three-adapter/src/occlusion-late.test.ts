/**
 * The frame clock of culled copies with one and with several views: the bit each view's answers are kept in, and what
 * its first pass may go by after it moved, jumped or was away.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { VIEW_CUT_MOVE_M } from './occlusion-instances-rule';
import { LateCopiesFrame } from './occlusion-late';

const cameraAt = (x: number): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  moved(c, x);
  return c;
};
const moved = (c: THREE.Camera, x: number): void => {
  c.position.x = x;
  c.updateMatrixWorld();
};

describe('the clock of culled copies', () => {
  /** What the passes are told for each of the frame's views: its bit, what its first pass hides, its travel. */
  const told = (clock: LateCopiesFrame, ...cameras: THREE.Camera[]): number[][] => {
    clock.next(cameras);
    return cameras.map((c) => {
      clock.enter(c);
      return [clock.bit, clock.hides.value as number, clock.travel.value as number];
    });
  };

  it('hides nothing at a view\'s first frame or after its jump, and tells each view its own travel', () => {
    const clock = new LateCopiesFrame(() => undefined);
    const [a, b] = [cameraAt(0), cameraAt(5)];
    expect(told(clock, a, b)).toEqual([[1, 0, 0], [2, 0, 0]]);
    moved(b, 7);
    expect(told(clock, a, b)).toEqual([[1, 1, 0], [2, 2, 2]]);
    // One jumps: the other goes by its answers as before.
    moved(a, 2 * VIEW_CUT_MOVE_M);
    expect(told(clock, a, b)).toEqual([[1, 0, 0], [2, 2, 0]]);
    expect(told(clock, a, b)).toEqual([[1, 1, 0], [2, 2, 0]]);
  });

  it('keeps a view\'s bit while it is drawn, whatever the order, and hands a free one on to a view that comes: new to it, whoever had it', () => {
    const clock = new LateCopiesFrame(() => undefined);
    const [a, b, c] = [cameraAt(0), cameraAt(1), cameraAt(2)];
    told(clock, a, b);
    expect([clock.all, clock.fresh]).toEqual([3, 3]);
    expect(told(clock, b, a)).toEqual([[2, 2, 0], [1, 1, 0]]);
    expect([clock.all, clock.fresh]).toEqual([3, 0]);
    // The first is gone for a frame: its bit is free, and what it knew is out of date when it is back.
    expect(told(clock, b)).toEqual([[2, 2, 0]]);
    expect([clock.all, clock.fresh]).toEqual([2, 0]);
    expect(told(clock, b, c)).toEqual([[2, 2, 0], [1, 0, 0]]);
    expect([clock.all, clock.fresh]).toEqual([3, 1]);
    expect(told(clock, b, c, a)).toEqual([[2, 2, 0], [1, 1, 0], [4, 0, 0]]);
    expect([clock.all, clock.fresh]).toEqual([7, 4]);
  });

  it('counts a frame once, and a camera that draws none of its views hides nothing', () => {
    const clock = new LateCopiesFrame(() => undefined);
    const [a, b] = [cameraAt(0), cameraAt(1)];
    told(clock, a, b);
    told(clock, a, b);
    expect(clock.stamp).toBe(2);
    clock.enter(cameraAt(3));
    expect([clock.bit, clock.hides.value]).toEqual([1, 0]);
    told(clock);
    expect([clock.stamp, clock.all]).toEqual([3, 0]);
  });
});
