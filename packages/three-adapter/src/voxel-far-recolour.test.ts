/** A far palette change's recolour steps: nodes visited a step within the caller's slice, at least one, in order. */
import { describe, expect, it } from 'vitest';

import { FarRecolourQueue } from './voxel-far-recolour';

describe('the far recolour queue', () => {
  it('visits at least one node a step and stops where the slice ends, in order, until none is left', () => {
    const q = new FarRecolourQueue<string>();
    const seen: string[] = [];
    q.start(['a', 'b', 'c', 'd', 'e']);
    // A slice already spent: one node.
    expect(q.step(() => false, (k) => seen.push(k))).toBe(false);
    expect(seen).toEqual(['a']);
    // A slice that lasts two more visits after the first: three nodes.
    let left = 2;
    expect(q.step(() => left-- > 0, (k) => seen.push(k))).toBe(false);
    expect(seen).toEqual(['a', 'b', 'c', 'd']);
    expect(q.pending).toBe(1);
    expect(q.step(() => true, (k) => seen.push(k))).toBe(true);
    expect(seen).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect([q.steps, q.visited, q.pending]).toEqual([3, 5, 0]);
    // Nothing left: a step visits nothing and is not counted.
    expect(q.step(() => true, (k) => seen.push(k))).toBe(true);
    expect(q.steps).toBe(3);
  });

  it('a new change replaces what an earlier one left, and a clear drops it', () => {
    const q = new FarRecolourQueue<number>();
    const seen: number[] = [];
    q.start([1, 2, 3]);
    q.step(() => false, (k) => seen.push(k));
    q.start([7, 8]);
    expect(q.pending).toBe(2);
    q.step(() => false, (k) => seen.push(k));
    q.clear();
    expect(q.pending).toBe(0);
    expect(seen).toEqual([1, 7]);
  });
});
