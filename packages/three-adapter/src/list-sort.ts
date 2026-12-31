/**
 * Many short lists sorted at once on the graphics card, each by a number its entries have.
 *
 * The sort is bitonic: rounds of compare and swap, between entries ever farther apart and then nearer again, 28 rounds
 * for 128 entries. A round reads what the one before wrote. As passes of their own they wait for each other, and each
 * has to be recorded: twenty lists were hundreds of passes a frame. A workgroup keeps a block of a list in memory of its
 * own instead and goes through all the rounds that stay inside the block in one pass. Only a round that reaches past a
 * block is a pass of its own, and all the nearer ones after it are one again.
 */
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';

const TSL: N = TSLTyped;

/** Entries a workgroup sorts in its own memory: as many as it has threads, on every WebGPU device (those of the compatibility level have 128). */
export const SORT_BLOCK = 128;
/** Threads of a workgroup of a round that reaches past a block. */
const FAR_GROUP = 64;

export interface ListSort {
  /** For each place of each list, one list after the other, the entry that belongs there, counted within its list: the smallest key first. */
  readonly order: N;
  /** The passes, in turn; the first asks for the keys. */
  readonly passes: readonly N[];
  /** What the passes keep in the graphics card's memory of their own. */
  readonly buffers: readonly N[];
  /** The passes sort the first `lists` lists from now on. */
  over(lists: number): void;
}

/**
 * A sort of up to `lists` lists of `size` entries (a power of two); `key`: what entry `entry` of list `list` is sorted by.
 * The order goes into a buffer of its own, or into `into` from `at` on.
 */
export function listSort(size: number, lists: number, key: (list: N, entry: N) => N, into?: { readonly node: N; readonly at: N }): ListSort {
  const block = Math.min(size, SORT_BLOCK);
  const last = TSL.uint(size - 1);
  const order = into?.node ?? TSL.instancedArray(size * lists, 'uint');
  const ordered = (i: N): N => order.element(into === undefined ? i : into.at.add(i));
  // (Lists within a block need their keys in the workgroup alone.)
  const kept: N | null = size > block ? TSL.instancedArray(size * lists, 'float') : null;
  const keys = TSL.workgroupArray('float', block).setName('tlSortKeys');
  const from = TSL.workgroupArray('uint', block).setName('tlSortFrom');
  const place = TSL.instanceIndex;
  const thread = TSL.localId.x;

  /** Whether the entries at `place` and past it, keyed `a` and `b`, are to be swapped in the rounds of `reach`: halves of twice its length are sorted up and down in turn. */
  const misplaced = (reach: N, a: N, b: N): N => {
    const up = place.bitAnd(last).bitAnd(reach).equal(TSL.uint(0));
    return up.and(a.greaterThan(b)).or(up.not().and(a.lessThan(b)));
  };
  /** The rounds of `reach` from `far` entries apart on, in the workgroup's memory. */
  const near = (reach: N, start: N): void => {
    TSL.Loop({ start, end: TSL.uint(0), type: 'uint', condition: '>', update: '>>= 1u', name: 'apart' }, ({ apart }: { apart: N }) => {
      TSL.workgroupBarrier();
      const other = thread.bitXor(apart).toVar();
      TSL.If(thread.lessThan(other), () => {
        const a = keys.element(thread).toVar();
        const b = keys.element(other).toVar();
        TSL.If(misplaced(reach, a, b), () => {
          const entry = from.element(thread).toVar();
          keys.element(thread).assign(b);
          keys.element(other).assign(a);
          from.element(thread).assign(from.element(other));
          from.element(other).assign(entry);
        });
      });
    });
    TSL.workgroupBarrier();
  };
  const put = (): void => {
    ordered(place).assign(from.element(thread));
    kept?.element(place).assign(keys.element(thread));
  };

  const inBlocks = (body: () => void): N => TSL.Fn(body)().compute([1, 1, 1], [block]).setName('tl-list-sort');
  const first = inBlocks(() => {
    const entry = place.bitAnd(last).toVar();
    keys.element(thread).assign(key(place.shiftRight(TSL.uint(Math.log2(size))).toVar(), entry));
    from.element(thread).assign(entry);
    TSL.Loop({ start: TSL.uint(2), end: TSL.uint(block), type: 'uint', condition: '<=', update: '<<= 1u', name: 'reach' }, ({ reach }: { reach: N }) => {
      near(reach, reach.shiftRight(TSL.uint(1)));
    });
    put();
  });
  // The rounds and their numbers: the same program each time, told other ones.
  const farther = (of: number, by: number): N => {
    const reach = TSL.uniform(of, 'uint');
    const apart = TSL.uniform(by, 'uint');
    return TSL.Fn(() => {
      const other = place.bitXor(apart).toVar();
      TSL.If(place.lessThan(other), () => {
        const a = kept!.element(place).toVar();
        const b = kept!.element(other).toVar();
        TSL.If(misplaced(reach, a, b), () => {
          const entry = ordered(place).toVar();
          kept!.element(place).assign(b);
          kept!.element(other).assign(a);
          ordered(place).assign(ordered(other));
          ordered(other).assign(entry);
        });
      });
    })().compute([1, 1, 1], [FAR_GROUP]).setName('tl-list-sort-far');
  };
  const nearer = (of: number): N => {
    const reach = TSL.uniform(of, 'uint');
    return inBlocks(() => {
      keys.element(thread).assign(kept!.element(place));
      from.element(thread).assign(ordered(place));
      near(reach, TSL.uint(block >> 1));
      put();
    });
  };
  const passes = [first];
  for (let reach = block * 2; reach <= size; reach *= 2) {
    for (let apart = reach >> 1; apart >= block; apart >>= 1) passes.push(farther(reach, apart));
    passes.push(nearer(reach));
  }
  return {
    order,
    passes,
    buffers: [...(into === undefined ? [order] : []), ...(kept === null ? [] : [kept])],
    over(n) {
      for (const pass of passes) pass.dispatchSize[0] = (size * n) / pass.workgroupSize[0];
    },
  };
}
