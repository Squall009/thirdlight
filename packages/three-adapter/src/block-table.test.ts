import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { BlockTable, PageWords, RecordBlock, SharedBlocks, type PackedTable } from './block-table';

const HEADER = 4;
const RECORD = 4;

/** What a shader's copy of a table holds: only what each packing says changed is sent, a larger one begins as the copy was. */
class Copy {
  words = new Uint32Array(0);
  sent = 0;
  take({ words, changed, grownFrom }: PackedTable): void {
    this.sent = 0;
    if (changed === null) {
      this.words = words.slice();
      this.sent = words.length;
      return;
    }
    if (grownFrom !== undefined) {
      expect(grownFrom.length).toBe(this.words.length);
      const larger = new Uint32Array(words.length);
      larger.set(this.words);
      this.words = larger;
    }
    expect(words.length).toBe(this.words.length);
    for (const { start, count } of changed) {
      this.words.set(words.subarray(start, start + count), start);
      this.sent += count;
    }
  }
}

/** A thing that is listed: a record names its block, of which others may have the same. */
interface Shape {
  readonly value: number;
  readonly words: number;
}
const wordsOf = (s: Shape): Uint32Array => Uint32Array.from({ length: s.words }, (_, i) => s.value * 1000 + i);

/** A table as its users keep one: a record by index (the block's place, its length, a value of its own), a header that says where the records are. */
class Listing {
  readonly page = new PageWords(16);
  readonly table = new BlockTable(this.page, HEADER);
  readonly blocks = new SharedBlocks<Shape>(this.table);
  readonly records = new RecordBlock(this.table, RECORD, 4);
  readonly held: ({ shape: Shape; own: number } | undefined)[] = [];
  made = 0;
  refused = 0;

  put(i: number, shape: Shape, own: number): void {
    this.records.reserve(i + 1);
    const at = i < this.records.capacity ? this.blocks.use(shape, shape.words, () => ((this.made += 1), wordsOf(shape))) : -1;
    const was = this.held[i];
    if (was !== undefined) this.blocks.drop(was.shape);
    this.held[i] = at < 0 ? undefined : { shape, own };
    if (at < 0) this.refused += 1;
    if (i >= this.records.capacity) return;
    this.records.u.set(at < 0 ? [0, 0, 0, 0] : [at, shape.words, own, 1], i * RECORD);
    this.records.touch(i);
  }

  clear(i: number): void {
    const was = this.held[i];
    if (was === undefined) return;
    this.blocks.drop(was.shape);
    this.held[i] = undefined;
    this.records.u.fill(0, i * RECORD, (i + 1) * RECORD);
    this.records.touch(i);
  }

  pack(): PackedTable {
    this.records.flush();
    this.table.write(0, Uint32Array.of(Math.max(0, this.records.at), this.records.capacity));
    return this.page.take();
  }
}

/** Everything listed is read right from a copy of the words, and nothing else is listed. */
function readsRight(l: Listing, words: Uint32Array): void {
  const [at, capacity] = [words[0]!, words[1]!];
  for (let i = 0; i < capacity; i += 1) {
    const r = [...words.subarray(at + i * RECORD, at + (i + 1) * RECORD)];
    const h = l.held[i];
    if (h === undefined) {
      expect(r[3]).toBe(0);
      continue;
    }
    expect(r.slice(1)).toEqual([h.shape.words, h.own, 1]);
    expect([...words.subarray(r[0]!, r[0]! + h.shape.words)]).toEqual([...wordsOf(h.shape)]);
  }
}

describe('a table whose parts keep their places', () => {
  it('writes a block once however many records name it, and lets its room go with the last of them', () => {
    const l = new Listing();
    const [a, b, c] = [{ value: 1, words: 40 }, { value: 2, words: 40 }, { value: 3, words: 40 }];
    for (let i = 0; i < 3; i += 1) l.put(i, a, i);
    l.put(3, b, 3);
    readsRight(l, l.pack().words);
    expect(l.made).toBe(2);
    expect(l.blocks.has(a)).toBe(true);
    // Two of three gone: it stays. The third gone: its place is the next one's.
    const place = l.records.u[0]!;
    l.clear(0);
    l.clear(1);
    expect(l.blocks.has(a)).toBe(true);
    l.clear(2);
    expect(l.blocks.has(a)).toBe(false);
    l.put(0, c, 7);
    expect(l.records.u[0]).toBe(place);
    readsRight(l, l.pack().words);
  });

  it('a copy that is sent only what changed reads right, whatever comes, goes and grows', () => {
    const r = mulberry32(5);
    const l = new Listing();
    const copy = new Copy();
    const shapes = Array.from({ length: 60 }, (_, i) => ({ value: i + 1, words: 1 + Math.floor(r() * 90) }));
    let grew = 0;
    for (let step = 0; step < 250; step += 1) {
      for (let n = Math.floor(r() * 5); n > 0; n -= 1) {
        // The records in use grow for a while, then come and go.
        const i = Math.floor(r() * Math.min(120, 4 + step));
        if (r() < 0.35) l.clear(i);
        else l.put(i, shapes[Math.floor(r() * shapes.length)]!, step);
      }
      const p = l.pack();
      if (p.grownFrom !== undefined) grew += 1;
      copy.take(p);
      readsRight(l, copy.words);
    }
    // Its room doubles: seldom a larger one.
    expect(grew).toBeGreaterThan(1);
    expect(grew).toBeLessThan(12);
    expect(l.refused).toBe(0);
  });

  it('sends a record that changed, not the thousands that did not', () => {
    const l = new Listing();
    const copy = new Copy();
    const shape = { value: 9, words: 30 };
    for (let i = 0; i < 3000; i += 1) l.put(i, shape, i);
    copy.take(l.pack());
    l.put(1500, shape, -1 >>> 0);
    copy.take(l.pack());
    readsRight(l, copy.words);
    // The piece of the page it is on, and the header.
    expect(copy.sent).toBeLessThan(1200);
    copy.take(l.pack());
    expect(copy.sent).toBeLessThanOrEqual(HEADER);
  });

  it('refuses what has no room within the limit, and takes it once others went', () => {
    const l = new Listing();
    l.table.limit = 128;
    for (let i = 0; i < 4; i += 1) l.put(i, { value: i + 1, words: 32 }, i);
    // 4 words of header, 16 of records: three blocks of 32 fit.
    expect(l.held.filter((h) => h !== undefined)).toHaveLength(3);
    expect(l.refused).toBe(1);
    const p = l.pack();
    readsRight(l, p.words);
    expect(l.records.at + l.records.capacity * RECORD).toBeLessThanOrEqual(128);
    // More records than there is room for: those there are stay.
    l.put(200, { value: 50, words: 4 }, 1);
    expect(l.held[200]).toBeUndefined();
    readsRight(l, l.pack().words);
    l.clear(0);
    l.put(3, { value: 60, words: 32 }, 3);
    expect(l.held[3]).toBeDefined();
    readsRight(l, l.pack().words);
  });
});
