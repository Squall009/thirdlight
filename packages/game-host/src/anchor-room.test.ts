import { describe, expect, it } from 'vitest';

import { anchorPlace, inOutline, roomOfBox, type AnchorRoom } from './anchor-room';

const at = (room: AnchorRoom, x: number, y: number, o: { front?: boolean; margin?: number | null } = {}): unknown[] => {
  const out = [0, 0, 0];
  const how = anchorPlace(room, x, y, o.front ?? true, o.margin === undefined ? 20 : o.margin, out);
  return [how, ...out.map((v) => Math.round(v * 100) / 100)];
};

describe('where a widget over a place in the world may be', () => {
  const page = roomOfBox(0, 0, 1000, 500);

  it('hangs over its place while that is in the picture, its edges included', () => {
    expect(at(page, 250, 100)).toEqual(['on', 250, 100, 0]);
    expect([at(page, 0, 0)[0], at(page, 1000, 500)[0], at(page, 1001, 100, { margin: null })[0]]).toEqual(['on', 'on', 'offscreen']);
    // Behind the camera it is nowhere, whatever side to turn to that is on.
    expect(at(page, 250, 100, { front: false, margin: null })[0]).toBe('offscreen');
  });

  it('one that points the way is held short of the edge, on the line from the middle, and turned that way', () => {
    expect(at(page, 1500, 250)).toEqual(['clamped', 980, 250, 0]);
    expect(at(page, 500, -250)).toEqual(['clamped', 500, 20, -1.57]);
    // On the way to a corner the nearer edge holds it.
    expect(at(page, 1500, 1250)).toEqual(['clamped', 730, 480, 0.79]);
    // Straight behind: down, toward the player.
    expect(at(page, 500, 250, { front: false })).toEqual(['clamped', 500, 480, 1.57]);
    // An edge nearer than the margin holds it where the view's middle is.
    expect(at(roomOfBox(0, 0, 30, 500), 90, 250)).toEqual(['clamped', 15, 250, 0]);
  });

  it('in the half on one side of a slanted line, by that half and the middle of its view', () => {
    /** The upper left half of the page, along its diagonal. */
    const half: AnchorRoom = { middle: [300, 150], outline: [[0, 0], [1000, 0], [0, 500]] };
    expect([inOutline(half.outline, 300, 300), inOutline(half.outline, 700, 300)]).toEqual([true, false]);
    expect(at(half, 700, 300, { margin: null })[0]).toBe('offscreen');
    const [how, x, y] = at(half, 700, 350) as [string, number, number];
    expect(how).toBe('clamped');
    // 20 px short of the line (its distance from a place: how far x + 2 y is from 1000).
    expect((1000 - x - 2 * y) / Math.hypot(1, 2)).toBeCloseTo(20, 1);
    expect((y - 150) / (x - 300)).toBeCloseTo(0.5, 2);
  });
});
