/**
 * Tables of words a shader reads as one buffer, whose parts keep their places.
 *
 * The light on the static props is found through three of them (the materials' lookup, the resolve pass's and the
 * traced scene): megabytes, of which a prop that comes, goes or takes another level changes a record of a few words
 * and now and then one model's block. Packed anew and sent whole they stopped the page and then the GPU process,
 * several times a second for someone walking through a town.
 *
 * - {@link WordSink}: where a table's words are kept: a copy on the page ({@link PageWords}), or a GPU buffer alone
 *   (`growing-gpu-buffer.ts`).
 * - {@link BlockTable}: hands out blocks that stay where they are while they are held, behind a header at the start.
 * - {@link SharedBlocks}: blocks several records point at (a model's surfels), written once and given back with the
 *   last of them.
 * - {@link RecordBlock}: records of one size by index, of which only the parts that changed are written.
 *
 * Pure (no three.js, no device).
 */
import { grownArray, grownCapacity } from '@thirdlight/shared';

import { RangeAllocator } from './range-allocator';

/** Words a block's place is a multiple of: tables are read four words (a texel) at a time. */
const UNIT = 4;

/** Where a table's words are kept. */
export interface WordSink {
  /** The first `words` words are in use from here on: room for them, what is there staying as it is. */
  reserve(words: number): void;
  /** `count` words of `from`, from `start` on, written at `at` (within what is reserved). */
  write(at: number, from: Uint32Array, start: number, count: number): void;
}

/** A run of changed words. */
export interface WordRange {
  readonly start: number;
  readonly count: number;
}

/** A table's words on the page after a packing. */
export interface PackedTable {
  readonly words: Uint32Array;
  /** The words that changed since the last packing (null: all are new). */
  readonly changed: readonly WordRange[] | null;
  /** The last packing's words, where these are a larger array that begins as they were before `changed` (absent: the same array, or all are new). */
  readonly grownFrom?: Uint32Array;
}

/** A table's words kept on the page (a shader's copy is sent what {@link PageWords.take} says changed). */
export class PageWords implements WordSink {
  words: Uint32Array<ArrayBuffer>;
  private ranges: { start: number; count: number }[] = [];
  /** The array last taken (null: none yet). */
  private taken: Uint32Array | null = null;

  /** `least`: words it has room for at first. */
  constructor(least: number) {
    this.words = new Uint32Array(least);
  }

  reserve(words: number): void {
    if (words > this.words.length) this.words = grownArray(this.words, grownCapacity(this.words.length, words));
  }

  write(at: number, from: Uint32Array, start: number, count: number): void {
    if (count <= 0) return;
    this.words.set(start === 0 && count === from.length ? from : from.subarray(start, start + count), at);
    const last = this.ranges.at(-1);
    if (last !== undefined && last.start + last.count === at) last.count += count;
    else this.ranges.push({ start: at, count });
  }

  /** The words now, and what changed in them since the last call. */
  take(): PackedTable {
    const { words, taken, ranges } = this;
    this.taken = words;
    this.ranges = [];
    if (taken === null) return { words, changed: null };
    return taken === words ? { words, changed: ranges } : { words, changed: ranges, grownFrom: taken };
  }
}

export class BlockTable {
  /** The most words the table may hold (what the device binds as one buffer): a block that fits only past it is refused. */
  limit = Number.POSITIVE_INFINITY;
  /** In units of {@link UNIT} words, behind the header. */
  private readonly places = new RangeAllocator(1);

  /** `header`: words at the start that are no block's. */
  constructor(
    readonly sink: WordSink,
    private readonly header: number,
  ) {
    sink.reserve(header);
  }

  /** A block of `words` words: where it starts (-1: no room within `limit`). What it holds is unknown until written. */
  alloc(words: number): number {
    this.places.limit = Math.max(0, Math.floor((this.limit - this.header) / UNIT));
    const at = this.places.alloc(Math.ceil(words / UNIT));
    if (at < 0) return -1;
    this.sink.reserve(this.header + this.places.usedEnd() * UNIT);
    return this.header + at * UNIT;
  }

  /** A block of `words` words at `at` is given back. */
  release(at: number, words: number): void {
    this.places.release((at - this.header) / UNIT, Math.ceil(words / UNIT));
  }

  write(at: number, words: Uint32Array, start = 0, count = words.length): void {
    this.sink.write(at, words, start, count);
  }
}

/** Blocks by what they hold, each used by any number of records. */
export class SharedBlocks<K extends object> {
  private readonly blocks = new Map<K, { readonly at: number; readonly words: number; uses: number }>();

  constructor(private readonly table: BlockTable) {}

  /**
   * One more record points at `key`'s block of `words` words: where it starts (-1: no room; it is not used then). The
   * first has it written with what `make` gives for that place.
   */
  use(key: K, words: number, make: (at: number) => Uint32Array): number {
    const had = this.blocks.get(key);
    if (had !== undefined) {
      had.uses += 1;
      return had.at;
    }
    const at = this.table.alloc(words);
    if (at < 0) return -1;
    this.table.write(at, make(at));
    this.blocks.set(key, { at, words, uses: 1 });
    return at;
  }

  /** Whether `key`'s block is in the table. */
  has(key: K): boolean {
    return this.blocks.has(key);
  }

  /** A record no longer points at `key`'s block. */
  drop(key: K): void {
    const b = this.blocks.get(key);
    if (b === undefined) return;
    b.uses -= 1;
    if (b.uses > 0) return;
    this.table.release(b.at, b.words);
    this.blocks.delete(key);
  }
}

/** Words whose changes are written together: a few pieces of a page each cost less than many of a record. */
const PIECE = 1024;

/** Records of one size, by index: written on the page, of which {@link RecordBlock.flush} sends the pieces that changed. */
export class RecordBlock {
  /** The records' words, one after another, and the same as floats. */
  u: Uint32Array<ArrayBuffer> = new Uint32Array(0);
  f = new Float32Array(this.u.buffer);
  /** Where the first starts in the table (-1: none has room yet). */
  at = -1;
  /** Records there is room for. */
  capacity = 0;
  private dirty = new Uint8Array(0);

  /** `size`: a record's words; `least`: records there is room for at first. */
  constructor(
    private readonly table: BlockTable,
    readonly size: number,
    private readonly least: number,
  ) {}

  /** Room for `count` records, new ones zero; true: they start elsewhere in the table now. Without room in the table {@link capacity} stays below. */
  reserve(count: number): boolean {
    if (count <= this.capacity) return false;
    const capacity = grownCapacity(Math.max(this.capacity, this.least), count);
    const at = this.table.alloc(capacity * this.size);
    if (at < 0) return false;
    if (this.at >= 0) this.table.release(this.at, this.capacity * this.size);
    this.at = at;
    this.capacity = capacity;
    this.u = grownArray(this.u, capacity * this.size);
    this.f = new Float32Array(this.u.buffer);
    this.dirty = new Uint8Array(Math.ceil(this.u.length / PIECE)).fill(1);
    return true;
  }

  /** Record `i` was written. */
  touch(i: number): void {
    const last = Math.floor(((i + 1) * this.size - 1) / PIECE);
    for (let p = Math.floor((i * this.size) / PIECE); p <= last; p += 1) this.dirty[p] = 1;
  }

  /** What was written goes into the table. */
  flush(): void {
    const { dirty } = this;
    for (let p = 0; p < dirty.length; p += 1) {
      if (dirty[p] === 0) continue;
      const from = p;
      while (p < dirty.length && dirty[p] === 1) dirty[p++] = 0;
      const start = from * PIECE;
      this.table.write(this.at + start, this.u, start, Math.min(this.u.length, p * PIECE) - start);
    }
  }
}
