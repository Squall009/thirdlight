/**
 * A table of words a shader reads, kept between packings: a short front
 * (header and records) written anew each time, and behind it the blocks its
 * records point at (a model's surfels), each written once and staying where
 * it is while a packing still uses it.
 *
 * The surface lookups are packed again whenever a tile comes or goes, several
 * times a second for someone walking through a town, and hold megabytes of
 * surfels that did not change: written and uploaded whole, every packing
 * stopped the page and then the GPU process.
 *
 * Pure (no three.js, no device).
 */
import { grownArray, grownCapacity } from '@thirdlight/shared';

import { RangeAllocator } from './range-allocator';

/** A run of changed words. */
export interface WordRange {
  readonly start: number;
  readonly count: number;
}

/** A packed table: its words, and those changed since the last packing (null: the words are a new array, all of them). */
export interface PackedTable {
  readonly words: Uint32Array;
  readonly changed: readonly WordRange[] | null;
}

interface Block {
  /** Its place behind the front, and its words. */
  readonly at: number;
  readonly count: number;
  /** The last packing that used it. */
  pack: number;
}

export class BlockTable {
  private words = new Uint32Array(0);
  /** Words the front may take before everything moves. */
  private front = 0;
  private heap: RangeAllocator;
  private readonly blocks = new Map<object, Block>();
  private pack = 0;
  private changed: { start: number; count: number }[] = [];
  private whole = true;
  /** The most words the table may hold (what the device binds as one buffer): a block that fits only past it is refused. */
  limit = Number.POSITIVE_INFINITY;

  /** `least`: words the front and the blocks have room for at first (a multiple of four keeps both whole texels). */
  constructor(private readonly least: number) {
    this.heap = new RangeAllocator(least);
  }

  /** A new packing whose front takes at most `front` words: asked before any block, as a front that outgrows its room moves them. */
  begin(front: number): void {
    this.pack += 1;
    this.changed = [];
    this.whole = this.words.length === 0;
    if (front <= this.front && !this.whole) return;
    this.front = grownCapacity(this.front, front, this.least);
    this.blocks.clear();
    this.heap = new RangeAllocator(Math.min(this.heap.size, Math.max(1, this.limit - this.front)));
    this.words = new Uint32Array(this.front + this.heap.size);
    this.whole = true;
  }

  /** Where `key`'s block starts in the table; `make` gives its words the first time (the same number of them for a key); -1: no room within `limit`. */
  block(key: object, make: () => Uint32Array): number {
    const had = this.blocks.get(key);
    if (had !== undefined) {
      had.pack = this.pack;
      return this.front + had.at;
    }
    const made = make();
    this.heap.limit = this.limit - this.front;
    const at = this.heap.alloc(made.length);
    if (at < 0) return -1;
    if (this.front + this.heap.size > this.words.length) {
      this.words = grownArray(this.words, this.front + this.heap.size);
      this.whole = true;
    }
    this.words.set(made, this.front + at);
    this.blocks.set(key, { at, count: made.length, pack: this.pack });
    this.mark(this.front + at, made.length);
    return this.front + at;
  }

  /** The packing is done: `front`'s words are its front. Blocks it did not ask for give their places back. */
  end(front: Uint32Array): PackedTable {
    let from = 0;
    let to = front.length;
    while (from < to && this.words[from] === front[from]) from += 1;
    while (to > from && this.words[to - 1] === front[to - 1]) to -= 1;
    if (to > from) {
      this.words.set(front.subarray(from, to), from);
      this.mark(from, to - from);
    }
    for (const [key, b] of this.blocks) {
      if (b.pack === this.pack) continue;
      this.heap.release(b.at, b.count);
      this.blocks.delete(key);
    }
    return { words: this.words, changed: this.whole ? null : this.changed };
  }

  private mark(start: number, count: number): void {
    const last = this.changed.at(-1);
    if (last !== undefined && last.start + last.count === start) last.count += count;
    else if (count > 0) this.changed.push({ start, count });
  }
}
