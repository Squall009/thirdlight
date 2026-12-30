/** The sort of lists of different lengths, run here thread by thread: as `list-sort.ts` sorts each by itself. */
import { mulberry32 } from '@thirdlight/shared';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { listSort, SORT_BLOCK } from './list-sort';
import { SortTogether } from './sort-together';
import { computeWgsl, runCompute } from './test-wgsl';

const TSL: N = TSLTyped;

/** Keys of lists of `sizes`, some of them the same, and where each list's begin. */
function given(sizes: readonly number[]): { keys: Float32Array; first: Uint32Array } {
  const r = mulberry32(sizes.length);
  let n = 0;
  const first = Uint32Array.from(sizes, (s) => (n += s) - s);
  return { keys: Float32Array.from({ length: n }, () => (r() < 0.2 ? 5 : r() * 10 - 5)), first };
}

function alone(keys: Float32Array, size: number): number[] {
  const node = TSL.instancedArray(keys, 'float');
  const s = listSort(size, 1, (_list, entry) => node.element(entry));
  s.over(1);
  for (const pass of s.passes) runCompute(pass);
  return [...(s.order.value.array as Uint32Array)];
}

/** A sort whose list `i` has the keys from `first[i]` on and its order `gap` places further along. */
function together(keys: Float32Array, first: Uint32Array, gap: number, grown?: () => void): { sort: SortTogether; order: Uint32Array } {
  const [k, f, order] = [TSL.instancedArray(keys, 'float'), TSL.instancedArray(first, 'uint'), TSL.instancedArray(keys.length + gap, 'uint')];
  order.value.array.fill(7777);
  return { sort: new SortTogether(order, (list, entry) => k.element(f.element(list).add(entry)), null, grown), order: order.value.array };
}

describe('lists of different lengths sorted together', () => {
  it.each([[[128, 64, 16, 16, 8, 2]], [[2]], [[8 * SORT_BLOCK, 2 * SORT_BLOCK, 2 * SORT_BLOCK, SORT_BLOCK, 32, 4]]])('%j are each as sorted by themselves', (sizes) => {
    const { keys, first } = given(sizes);
    const { sort, order } = together(keys, first, 3);
    for (const pass of sort.over(sizes.map((size, i) => ({ size, order: first[i]! + 3 })))) runCompute(pass);
    sizes.forEach((size, i) => expect([...order.subarray(first[i]! + 3, first[i]! + 3 + size)], `list ${i}`).toEqual(alone(keys.slice(first[i]!, first[i]! + size), size)));
    expect([...order.subarray(0, 3)]).toEqual([7777, 7777, 7777]);
  });

  it('are one pass while each fits a workgroup, and the farther rounds are passes over the longer ones alone', () => {
    const { keys, first } = given([512, 256, 128, 2]);
    const { sort } = together(keys, first, 0);
    const over = (...sizes: number[]): number[] => sort.over(sizes.map((size) => ({ size, order: 0 }))).map((p) => p.dispatchSize[0]);
    expect(over(128, 64, 2, 2)).toEqual([4]);
    expect(over(512, 256, 128, 2)).toEqual([8, 6, 6, 4, 4, 4]);
    expect(over(256, 128)).toEqual([3, 2, 2]);
    expect(over()).toEqual([]);
  });

  it('get larger tables when there are more of them than ever, and tell of it', () => {
    let grown = 0;
    const sizes = Array.from({ length: 300 }, () => 4);
    const { keys, first } = given(sizes);
    const { sort, order } = together(keys, first, 0, () => (grown += 1));
    for (const n of [3, 300, 5]) {
      order.fill(7777);
      for (const pass of sort.over(sizes.slice(0, n).map((size, i) => ({ size, order: first[i]! })))) runCompute(pass);
      expect([...order.subarray((n - 1) * 4, n * 4)].sort()).toEqual([0, 1, 2, 3]);
      expect([...order.subarray(n * 4)].every((v) => v === 7777)).toBe(true);
      expect(grown).toBe(n === 3 ? 0 : 2);
    }
  });

  it('are sorted by three programs, none of which lets a thread out ahead of a barrier', () => {
    const { keys, first } = given([1024]);
    const programs = together(keys, first, 0).sort.over([{ size: 1024, order: 0 }]).map(computeWgsl);
    for (const p of programs) expect(p).not.toMatch(/return/);
    expect(new Set(programs).size).toBe(3);
  });
});
