import { describe, expect, it } from 'vitest';

import { RangeAllocator } from './range-allocator';

describe('RangeAllocator.spare and reserve', () => {
  it('makes as much room again as is in use, once, keeping what is there', () => {
    const a = new RangeAllocator(100);
    const kept = a.alloc(90);
    a.spare();
    expect(a.size).toBe(180);
    expect(a.freeCopies()).toBe(90);
    a.spare();
    expect(a.size).toBe(180);
    expect(a.alloc(90)).toBe(kept + 90);
    expect(a.size).toBe(180);
  });

  it('counts what is in use, not how far it reaches: scenes that come and go do not grow the pool each time', () => {
    const a = new RangeAllocator(100);
    // A scene of 60, then what a walk brought while it was there; the scene goes, the walk's ranges stay at the end.
    const scene = a.alloc(60);
    a.spare();
    expect(a.size).toBe(120);
    a.alloc(50);
    a.release(scene, 60);
    a.spare();
    expect(a.size).toBe(120);
    for (let i = 0; i < 20; i += 1) {
      const again = a.alloc(60);
      const walked = a.alloc(10);
      a.spare();
      a.release(again, 60);
      a.release(walked, 10);
    }
    // Twice the most that was ever in use at once.
    expect(a.size).toBeLessThanOrEqual(2 * (50 + 60 + 10));
  });

  it('room is reserved by what is in use too, and in one piece', () => {
    const a = new RangeAllocator(100);
    const gone = a.alloc(90);
    a.alloc(10);
    a.release(gone, 90);
    a.reserve(95);
    expect(a.size).toBe(2 * (10 + 95));
    expect(a.alloc(95)).toBe(100);
  });

  it('stops at the limit, and a pool with room enough stays as it is', () => {
    const a = new RangeAllocator(100);
    a.limit = 120;
    a.alloc(90);
    a.spare();
    expect(a.size).toBe(120);
    const b = new RangeAllocator(100);
    b.alloc(20);
    b.spare();
    expect(b.size).toBe(100);
  });
});
