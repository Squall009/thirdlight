import { describe, expect, it } from 'vitest';

import { boxDistance, eyesMoved } from './eye-places';

describe('where a frame is seen from', () => {
  it('a box is as far as from the eye nearest to it, and 0 with an eye in it', () => {
    const [min, max] = [[0, 0, 0], [2, 2, 2]];
    expect(boxDistance(min, max, [5, 1, 1])).toBe(3);
    expect(boxDistance(min, max, [5, 6, 1])).toBe(5);
    expect(boxDistance(min, max, [500, 1, 1, 1, 1, -4])).toBe(4);
    expect(boxDistance(min, max, [500, 1, 1, 1, 1, 1])).toBe(0);
    // As the frame's own store hands them: the shown ones' numbers only.
    expect(boxDistance(min, max, new Float64Array([500, 1, 1, 1, 1, -4, 0, 0, 0]).subarray(0, 6))).toBe(4);
  });

  it('moved as far as the one that moved farthest; as many as there were not: past any distance', () => {
    expect(eyesMoved([1, 0, 0], [1, 0, 0])).toBe(0);
    expect(eyesMoved([1, 0, 0, 10, 3, 4], [1, 0, 0, 10, 0, 0])).toBe(5);
    expect(eyesMoved([1, 0, 0, 1, 0, 0], [1, 0, 0])).toBe(Infinity);
    expect(eyesMoved([1, 0, 0], [])).toBe(Infinity);
  });
});
