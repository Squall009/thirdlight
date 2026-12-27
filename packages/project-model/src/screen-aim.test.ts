import { describe, expect, it } from 'vitest';

import { PLAYER_SCREEN_DEFAULTS } from './player-screens';
import { aimShare, dynamicParts, WHOLE_SCREEN_AIM, type OutlinePoint } from './screen-aim';

const UP = Math.PI / 2;
const parts = (count: number, turn = 0, width = 1600, height = 900) => dynamicParts(PLAYER_SCREEN_DEFAULTS, count, turn, width, height);
const area = (outline: readonly OutlinePoint[]): number => Math.abs(outline.reduce((n, [ax, ay], i) => { const [bx, by] = outline[(i + 1) % outline.length]!; return n + ax * by - bx * ay; }, 0)) / 2;
const round = (outline: readonly OutlinePoint[]): number[][] => outline.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6 + 0));

describe('the parts of a dynamic screen', () => {
  it('are for two players the halves on both sides of a line across the way from the first to the second', () => {
    expect(parts(2).map((p) => round(p.outline))).toEqual([
      [[0, 0], [800, 0], [800, 900], [0, 900]],
      [[800, 0], [1600, 0], [1600, 900], [800, 900]],
    ]);
    // The second player stands further up: theirs is the upper half.
    expect(round(parts(2, UP)[1]!.outline)).toEqual([[0, 0], [1600, 0], [1600, 450], [0, 450]]);
    for (let turn = -Math.PI; turn < Math.PI; turn += 0.1) for (const p of parts(2, turn)) expect(area(p.outline)).toBeCloseTo(800 * 900, 3);
  });

  it('are for more players those of a split screen', () => {
    expect(parts(1).map((p) => p.aim)).toEqual([WHOLE_SCREEN_AIM]);
    const quarters = parts(4);
    expect(quarters[3]).toEqual({ outline: [[800, 450], [1600, 450], [1600, 900], [800, 900]], aim: { x: 0.25, y: -0.25, wide: 2 } });
  });

  it('have each picture’s middle in their own, wherever the line turns, and without a jump', () => {
    const [left, right] = parts(2) as [ReturnType<typeof parts>[0], ReturnType<typeof parts>[0]];
    expect([left.aim.x, left.aim.y, left.aim.wide]).toEqual([expect.closeTo(-0.25), expect.closeTo(0), 1]);
    expect(right.aim.x).toBeCloseTo(0.25);
    const over = parts(2, UP)[1]!.aim;
    expect([over.x, over.y]).toEqual([expect.closeTo(0), expect.closeTo(0.25)]);
    expect(over.wide).toBeGreaterThan(1);
    let was = parts(2, -Math.PI)[1]!.aim;
    for (let turn = -Math.PI; turn <= Math.PI; turn += 0.01) {
      const now = parts(2, turn)[1]!.aim;
      expect(Math.hypot(now.x - was.x, now.y - was.y)).toBeLessThan(0.01);
      // It is on its own side of the line.
      expect(now.x * Math.cos(turn) * (16 / 9) + now.y * Math.sin(turn)).toBeGreaterThan(0.2);
      was = now;
    }
  });

  it('take the picture from the whole screen’s, which everybody shares', () => {
    const { aim } = parts(2, UP)[1]!;
    expect(aimShare(aim, 0)).toEqual(WHOLE_SCREEN_AIM);
    expect(aimShare(aim, 1)).toEqual(aim);
    expect(aimShare(aim, 0.5).y).toBeCloseTo(aim.y / 2);
  });
});
