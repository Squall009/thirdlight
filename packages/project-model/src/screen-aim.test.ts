import { describe, expect, it } from 'vitest';

import { aimAtHalf, aimAtPart, aimShare, screenHalf, WHOLE_SCREEN_AIM } from './screen-aim';

const RIGHT = 0;
const UP = Math.PI / 2;
const area = (outline: readonly (readonly [number, number])[]): number =>
  Math.abs(outline.reduce((n, [ax, ay], i) => { const [bx, by] = outline[(i + 1) % outline.length]!; return n + ax * by - bx * ay; }, 0)) / 2;
const round = (outline: readonly (readonly number[])[]): number[][] => outline.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6 + 0));

describe('the halves of a screen', () => {
  it('lie on both sides of a line across the way from the first player to the second', () => {
    expect(round(screenHalf(RIGHT, false, 1600, 900))).toEqual([[0, 0], [800, 0], [800, 900], [0, 900]]);
    expect(round(screenHalf(RIGHT, true, 1600, 900))).toEqual([[800, 0], [1600, 0], [1600, 900], [800, 900]]);
    // The second player stands further up: theirs is the upper half.
    expect(round(screenHalf(UP, true, 1600, 900))).toEqual([[0, 0], [1600, 0], [1600, 450], [0, 450]]);
  });

  it('are as large whichever way the line lies, and leave the line between them', () => {
    for (let turn = -Math.PI; turn < Math.PI; turn += 0.1) {
      const [a, b] = [screenHalf(turn, false, 1600, 900), screenHalf(turn, true, 1600, 900)];
      expect(area(a)).toBeCloseTo(800 * 900, 3);
      expect(area(b)).toBeCloseTo(800 * 900, 3);
      const [c, d] = [screenHalf(turn, false, 1600, 900, 10), screenHalf(turn, true, 1600, 900, 10)];
      const left = 1600 * 900 - area(c) - area(d);
      // A line of 10 px as long as the way across the screen.
      const across = Math.min(1600 / Math.abs(Math.sin(turn)), 900 / Math.abs(Math.cos(turn)));
      expect(left / (10 * across)).toBeCloseTo(1, 1);
    }
  });
});

describe('the picture for a part of the screen', () => {
  it('has its middle in the middle of the part and shows what the part would as a screen of its own', () => {
    expect(aimAtPart({ x: 0, y: 0, width: 1, height: 1 })).toEqual(WHOLE_SCREEN_AIM);
    expect(aimAtPart({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 })).toEqual({ x: 0.25, y: -0.25, wide: 2 });
  });

  it('follows the line as it turns, without a jump', () => {
    const [left, right] = [aimAtHalf(RIGHT, false, 16 / 9), aimAtHalf(RIGHT, true, 16 / 9)];
    expect([left.x, left.y, left.wide]).toEqual([expect.closeTo(-0.25), expect.closeTo(0), 1]);
    expect(right.x).toBeCloseTo(0.25);
    const over = aimAtHalf(UP, true, 16 / 9);
    expect([over.x, over.y]).toEqual([expect.closeTo(0), expect.closeTo(0.25)]);
    expect(over.wide).toBeGreaterThan(1);
    let was = aimAtHalf(-Math.PI, true, 16 / 9);
    for (let turn = -Math.PI; turn <= Math.PI; turn += 0.01) {
      const now = aimAtHalf(turn, true, 16 / 9);
      expect(Math.hypot(now.x - was.x, now.y - was.y)).toBeLessThan(0.01);
      // It is on its own side of the line.
      expect(now.x * Math.cos(turn) * (16 / 9) + now.y * Math.sin(turn)).toBeGreaterThan(0.2);
      was = now;
    }
  });

  it('is the whole screen’s while everybody shares it', () => {
    const half = aimAtHalf(UP, true, 2);
    expect(aimShare(half, 0)).toEqual(WHOLE_SCREEN_AIM);
    expect(aimShare(half, 1)).toEqual(half);
    expect(aimShare(half, 0.5).y).toBeCloseTo(half.y / 2);
  });
});
