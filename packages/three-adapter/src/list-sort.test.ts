/** The sort's own programs, run here thread by thread: every list in the order of its keys, whatever its length and theirs. */
import * as TSLTyped from 'three/tsl';
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { listSort, SORT_BLOCK } from './list-sort';
import { computeWgsl, runCompute } from './test-wgsl';

const TSL: N = TSLTyped;

/** Sort `lists` lists of `size` keys, all but the last `idle` of them; the entries in the order found. */
function sorted(keys: Float32Array, size: number, lists: number, idle = 0): Uint32Array {
  const given = TSL.instancedArray(keys, 'float');
  const s = listSort(size, lists, (list, entry) => given.element(list.mul(TSL.uint(size)).add(entry)));
  s.over(lists - idle);
  for (const pass of s.passes) runCompute(pass);
  return s.order.value.array as Uint32Array;
}

describe('lists sorted on the graphics card', () => {
  it.each([2, 8, 64, SORT_BLOCK, 2 * SORT_BLOCK, 8 * SORT_BLOCK])('of %i entries are each in the order of their keys, every entry once', (size) => {
    const r = mulberry32(size);
    const lists = 3;
    // Some keys are the same.
    const keys = Float32Array.from({ length: size * lists }, () => (r() < 0.2 ? 5 : r() * 10 - 5));
    const order = sorted(keys, size, lists);
    for (let l = 0; l < lists; l++) {
      const here = [...order.subarray(l * size, (l + 1) * size)];
      expect([...here].sort((a, b) => a - b)).toEqual(Array.from({ length: size }, (_, i) => i));
      const found = here.map((e) => keys[l * size + e]!);
      expect(found).toEqual([...found].sort((a, b) => a - b));
    }
  });

  it('are as many as it is told: the others are left alone', () => {
    const r = mulberry32(1);
    const order = sorted(Float32Array.from({ length: 4 * 16 }, () => r()), 16, 4, 1);
    expect([...order.subarray(48)].every((v) => v === 0)).toBe(true);
    expect(new Set(order.subarray(32, 48)).size).toBe(16);
  });

  it('take one pass while they fit a workgroup, and one for all the nearer rounds after each that reaches farther', () => {
    const passes = (size: number): number => listSort(size, 1, (_list, entry) => TSL.float(entry)).passes.length;
    expect([2, 32, SORT_BLOCK].map(passes)).toEqual([1, 1, 1]);
    expect([2, 4, 8].map((n) => passes(n * SORT_BLOCK))).toEqual([1 + 2, 1 + 2 + 3, 1 + 2 + 3 + 4]);
  });

  it('are sorted by programs that wait for each other nowhere but where every thread does, the farther rounds all by one', () => {
    const s = listSort(4 * SORT_BLOCK, 1, (_list, entry) => TSL.float(entry));
    const programs = s.passes.map(computeWgsl);
    // (A way out for some threads ahead of a barrier is no program at all.)
    for (const p of programs) expect(p).not.toMatch(/return/);
    expect(new Set(programs).size).toBe(3);
  });
});
