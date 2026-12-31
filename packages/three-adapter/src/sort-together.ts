/**
 * Many lists of different lengths sorted at once on the graphics card.
 *
 * `list-sort.ts` sorts lists of one length, with passes of their own for each length. The card does passes that write
 * one buffer strictly one after the other, each a few microseconds however little it sorts: a street with thirty fires
 * had some twenty of them a frame. Here a workgroup is told by a table which list it works on, and which block of it:
 * all lists are one pass, but for the rounds that reach past a block, which only longer lists have. Those are passes
 * over the longer lists alone, one for all of the same reach.
 *
 * It swaps what `list-sort.ts` swaps, in the same order: entries with the same key come out alike too.
 */
import * as TSLTyped from 'three/tsl';
import * as THREE from 'three/webgpu';

import { grownCapacity } from '@thirdlight/shared';

import { releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { SORT_BLOCK } from './list-sort';

const TSL: N = TSLTyped;

/** The page flag that sorts the particles of all effects together (`?sharedSort=on`: off until it is measured). */
export const SHARED_SORT_URL_PARAM = 'sharedSort';

export interface SortedList {
  /** Entries: a power of two. */
  readonly size: number;
  /** Where its order begins in the buffer of all orders. */
  readonly order: number;
}

/** Words of a list in the table: its size, where its order and where its keys begin. */
const WORDS = 3;
/** A workgroup's block: its list in the low bits, which of the list's blocks above them. */
const LIST_BITS = 16;
const MOST_LISTS = 2 ** LIST_BITS;
const START_LISTS = 128;

interface Reach {
  /** Only lists of at least so many entries have this round. */
  readonly least: number;
  readonly pass: N;
}

export class SortTogether {
  /** By list: {@link WORDS}. */
  private readonly lists: N = TSL.instancedArray(START_LISTS * WORDS, 'uint');
  /** By workgroup: which block of which list. */
  private readonly blocks: N = TSL.instancedArray(START_LISTS, 'uint');
  /** The keys of lists longer than a block, between their passes. */
  private readonly kept: N = TSL.instancedArray(SORT_BLOCK * 4, 'float');
  private readonly first: N;
  /** The rounds past a block, in turn, for lists as long as there were so far. */
  private readonly farther: Reach[] = [];
  private longest = SORT_BLOCK;

  /**
   * `order`: for each place of each list the entry that belongs there, counted within its list, the smallest key first;
   * `key`: what entry `entry` of list `list` is sorted by; `grown`: a buffer the passes bind was replaced by a larger one.
   */
  constructor(private readonly order: N, key: (list: N, entry: N) => N, private readonly renderer: THREE.WebGPURenderer | null = null, private readonly grown: () => void = () => undefined) {
    this.first = this.inBlocks((at, mem) => {
      TSL.If(at.place.lessThan(at.size), () => {
        mem.keys.element(at.thread).assign(key(at.list, at.place));
        mem.from.element(at.thread).assign(at.place);
      });
      // (Every thread meets at every barrier, so the rounds a short list has not are gone through as well, and do nothing.)
      TSL.Loop({ start: TSL.uint(2), end: TSL.uint(SORT_BLOCK), type: 'uint', condition: '<=', update: '<<= 1u', name: 'reach' }, ({ reach }: { reach: N }) => {
        near(at, mem, reach, reach.shiftRight(TSL.uint(1)));
      });
      this.put(at, mem);
    });
  }

  /** What to run, in turn, to sort `lists`, the longest first; list `i` is the `i`th of them. */
  over(lists: readonly SortedList[]): readonly N[] {
    if (lists.length === 0) return [];
    if (lists.length > MOST_LISTS) throw new Error(`SortTogether: ${lists.length} lists`);
    const blocksOf = (l: SortedList): number => Math.max(1, l.size / SORT_BLOCK);
    let blocks = 0;
    let keys = 0;
    for (const l of lists) {
      blocks += blocksOf(l);
      if (l.size > SORT_BLOCK) keys += l.size;
    }
    const table = this.room(this.lists, lists.length * WORDS).array as Uint32Array;
    const groups = this.room(this.blocks, blocks).array as Uint32Array;
    this.room(this.kept, keys);
    let block = 0;
    let kept = 0;
    lists.forEach((l, i) => {
      table[i * WORDS] = l.size;
      table[i * WORDS + 1] = l.order;
      table[i * WORDS + 2] = kept;
      if (l.size > SORT_BLOCK) kept += l.size;
      for (let k = 0; k < blocksOf(l); k += 1) groups[block++] = (i | (k << LIST_BITS)) >>> 0;
    });
    sendFirst(this.lists, lists.length * WORDS);
    sendFirst(this.blocks, blocks);
    this.passesFor(lists[0]!.size);
    this.first.dispatchSize[0] = blocks;
    const passes = [this.first];
    for (const { least, pass } of this.farther) {
      let n = 0;
      for (const l of lists) {
        if (l.size < least) break;
        n += blocksOf(l);
      }
      if (n === 0) break;
      pass.dispatchSize[0] = n;
      passes.push(pass);
    }
    return passes;
  }

  /** The buffers {@link over} wrote. */
  get written(): readonly THREE.BufferAttribute[] {
    return [this.lists.value, this.blocks.value];
  }

  /** The passes that sort lists of up to `size` entries (to have them made ahead). */
  passesFor(size: number): readonly N[] {
    for (; this.longest < size; this.longest *= 2) this.reachTo(this.longest * 2);
    return [this.first, ...this.farther.filter((f) => f.least <= size).map((f) => f.pass)];
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    for (const p of this.passesFor(this.longest)) p.dispose?.();
    releaseStorage(renderer, [this.lists.value, this.blocks.value, this.kept.value]);
  }

  private reachTo(of: number): void {
    const reach = TSL.uniform(of, 'uint');
    for (let by = of >> 1; by >= SORT_BLOCK; by >>= 1) {
      const apart = TSL.uniform(by, 'uint');
      this.farther.push({
        least: of,
        pass: TSL.Fn(() => {
          const at = this.at();
          const other = at.place.bitXor(apart).toVar();
          TSL.If(at.place.lessThan(other), () => {
            const mine = at.kept.add(at.place).toVar();
            const its = at.kept.add(other).toVar();
            const a = this.kept.element(mine).toVar();
            const b = this.kept.element(other.sub(at.place).add(mine)).toVar();
            TSL.If(misplaced(at, reach, a, b), () => {
              const entry = this.order.element(at.order.add(at.place)).toVar();
              this.kept.element(mine).assign(b);
              this.kept.element(its).assign(a);
              this.order.element(at.order.add(at.place)).assign(this.order.element(at.order.add(other)));
              this.order.element(at.order.add(other)).assign(entry);
            });
          });
        })().compute([1, 1, 1], [SORT_BLOCK]).setName('tl-sort-keys'),
      });
    }
    this.farther.push({
      least: of,
      pass: this.inBlocks((at, mem) => {
        mem.keys.element(at.thread).assign(this.kept.element(at.kept.add(at.place)));
        mem.from.element(at.thread).assign(this.order.element(at.order.add(at.place)));
        near(at, mem, reach, TSL.uint(SORT_BLOCK >> 1));
        this.put(at, mem);
      }),
    });
  }

  private inBlocks(body: (at: At, mem: Memory) => void): N {
    const mem = { keys: TSL.workgroupArray('float', SORT_BLOCK).setName('tlSortKeys'), from: TSL.workgroupArray('uint', SORT_BLOCK).setName('tlSortFrom') };
    return TSL.Fn(() => body(this.at(), mem))().compute([1, 1, 1], [SORT_BLOCK]).setName('tl-sort');
  }

  /** Which entry of which list a thread stands at. */
  private at(): At {
    const thread = TSL.localId.x;
    const block = this.blocks.element(TSL.workgroupId.x).toVar();
    const list = block.bitAnd(TSL.uint(MOST_LISTS - 1)).toVar();
    const row = list.mul(TSL.uint(WORDS)).toVar();
    const word = (k: number): N => this.lists.element(row.add(TSL.uint(k))).toVar();
    return { thread, list, place: block.shiftRight(TSL.uint(LIST_BITS)).mul(TSL.uint(SORT_BLOCK)).add(thread).toVar(), size: word(0), order: word(1), kept: word(2) };
  }

  private put(at: At, mem: Memory): void {
    TSL.If(at.place.lessThan(at.size), () => {
      this.order.element(at.order.add(at.place)).assign(mem.from.element(at.thread));
      TSL.If(at.size.greaterThan(TSL.uint(SORT_BLOCK)), () => {
        this.kept.element(at.kept.add(at.place)).assign(mem.keys.element(at.thread));
      });
    });
  }

  /** `node`'s buffer, with room for `count` items: nothing in it outlives a sort. */
  private room(node: N, count: number): THREE.BufferAttribute {
    const old = node.value as THREE.StorageInstancedBufferAttribute;
    const length = grownCapacity(old.count, count);
    if (length === old.count) return old;
    const Kind = old.array.constructor as new (n: number) => Uint32Array;
    const larger = new THREE.StorageInstancedBufferAttribute(new Kind(length), 1);
    node.value = larger;
    releaseStorage(this.renderer, [old]);
    this.grown();
    return larger;
  }
}

interface At {
  readonly thread: N;
  readonly list: N;
  readonly place: N;
  readonly size: N;
  readonly order: N;
  readonly kept: N;
}
/** A workgroup's own: its block's keys, and the entries they are of. */
interface Memory {
  readonly keys: N;
  readonly from: N;
}

/** Whether the entries at a thread's place and past it, keyed `a` and `b`, are to be swapped in the rounds of `reach`: halves of twice its length are sorted up and down in turn. */
function misplaced(at: At, reach: N, a: N, b: N): N {
  const up = at.place.bitAnd(reach).equal(TSL.uint(0));
  return up.and(a.greaterThan(b)).or(up.not().and(a.lessThan(b)));
}

/** The rounds of `reach` from `start` entries apart on, in the workgroup's memory. */
function near(at: At, { keys, from }: Memory, reach: N, start: N): void {
  TSL.Loop({ start, end: TSL.uint(0), type: 'uint', condition: '>', update: '>>= 1u', name: 'apart' }, ({ apart }: { apart: N }) => {
    TSL.workgroupBarrier();
    const other = at.thread.bitXor(apart).toVar();
    TSL.If(at.thread.lessThan(other).and(reach.lessThanEqual(at.size)), () => {
      const a = keys.element(at.thread).toVar();
      const b = keys.element(other).toVar();
      TSL.If(misplaced(at, reach, a, b), () => {
        const entry = from.element(at.thread).toVar();
        keys.element(at.thread).assign(b);
        keys.element(other).assign(a);
        from.element(at.thread).assign(from.element(other));
        from.element(other).assign(entry);
      });
    });
  });
  TSL.workgroupBarrier();
}

/** The first `count` numbers of `node`'s buffer go to the card. */
function sendFirst(node: N, count: number): void {
  const a = node.value as THREE.BufferAttribute;
  a.clearUpdateRanges();
  a.addUpdateRange(0, count);
}
