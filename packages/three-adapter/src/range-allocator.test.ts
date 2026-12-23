import { describe, expect, it } from 'vitest';

import { RangeAllocator } from './range-allocator';

describe('RangeAllocator.spare', () => {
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
