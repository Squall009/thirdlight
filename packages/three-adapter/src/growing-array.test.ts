import { describe, expect, it } from 'vitest';

import { GROWS_IN_PLACE_BYTES, grownInPlace } from './growing-array';

const LARGE = GROWS_IN_PLACE_BYTES / 4;

describe('an array that grows where it lies', () => {
  it('keeps what it held at its start and is zero past it, small or large', () => {
    for (const [length, grown] of [[4, 8], [4, LARGE + 3], [LARGE, LARGE * 2 + 1]] as const) {
      const from = new Float32Array(length).fill(1.5);
      const next = grownInPlace(from, grown);
      expect(next).toBeInstanceOf(Float32Array);
      expect(next.length).toBe(grown);
      expect([next[0], next[length - 1], next[length], next[grown - 1]]).toEqual([1.5, 1.5, 0, 0]);
    }
  });

  it('is itself when it is that long already', () => {
    const from = new Uint32Array(3);
    expect(grownInPlace(from, 3)).toBe(from);
  });

  it('copies a large one once at most: from then on its memory is the next array’s', () => {
    const small = new Uint32Array(8).fill(7);
    const large = grownInPlace(small, LARGE);
    expect(small[0]).toBe(7);
    large[LARGE - 1] = 9;
    const larger = grownInPlace(large, LARGE * 3);
    expect(large.length).toBe(0);
    expect([larger[0], larger[LARGE - 1], larger[LARGE]]).toEqual([7, 9, 0]);
    larger[LARGE] = 5;
    expect(grownInPlace(larger, LARGE * 4)[LARGE]).toBe(5);
  });

  it('is copied where the memory cannot grow any more, and holds what it held', () => {
    const large = grownInPlace(new Uint32Array(1).fill(3), LARGE);
    const grow = WebAssembly.Memory.prototype.grow;
    WebAssembly.Memory.prototype.grow = () => {
      throw new RangeError('no room');
    };
    try {
      const next = grownInPlace(large, LARGE * 2);
      expect([next[0], next.length, large[0]]).toEqual([3, LARGE * 2, 3]);
    } finally {
      WebAssembly.Memory.prototype.grow = grow;
    }
  });
});
