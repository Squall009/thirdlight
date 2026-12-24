import { describe, expect, it } from 'vitest';

import { BlockTable, type PackedTable } from './block-table';

const block = (n: number, v: number): Uint32Array => new Uint32Array(n).fill(v);
/** One packing: a front of a count and each key's place. */
function pack(t: BlockTable, keys: readonly { v: number; n: number }[], made: number[] = []): PackedTable {
  t.begin(1 + keys.length);
  const at = keys.map((k) => t.block(k, () => (made.push(k.v), block(k.n, k.v))));
  return t.end(Uint32Array.from([keys.length, ...at]));
}
/** What the GPU's copy holds after the packings: only what each said had changed is sent. */
class Copy {
  words = new Uint32Array(0);
  sent = 0;
  take(p: PackedTable): this {
    this.sent = 0;
    if (p.changed === null) {
      this.words = p.words.slice();
      this.sent = p.words.length;
    } else {
      expect(p.words.length).toBe(this.words.length);
      for (const { start, count } of p.changed) {
        this.words.set(p.words.subarray(start, start + count), start);
        this.sent += count;
      }
    }
    return this;
  }
  read(i: number, n: number): number[] {
    const at = this.words[1 + i]!;
    return [...this.words.subarray(at, at + n)];
  }
}

describe('a table whose blocks keep their places', () => {
  it('writes and sends a block once, however often it is packed', () => {
    const t = new BlockTable(64);
    const keys = [1, 2, 3].map((v) => ({ v, n: 8 }));
    const made: number[] = [];
    const gpu = new Copy().take(pack(t, keys, made));
    expect(gpu.take(pack(t, keys, made)).sent).toBe(0);
    const more = [...keys, { v: 4, n: 8 }];
    // The new block and the front's words that name it.
    expect(gpu.take(pack(t, more, made)).sent).toBeLessThanOrEqual(8 + 5);
    expect(made).toEqual([1, 2, 3, 4]);
    for (const [i, k] of more.entries()) expect(gpu.read(i, k.n)).toEqual([...block(k.n, k.v)]);
  });

  it('reads right after blocks go, come back, and outgrow the room of the front and the blocks', () => {
    const t = new BlockTable(8);
    const gpu = new Copy();
    const all = Array.from({ length: 40 }, (_, i) => ({ v: 100 + i, n: 4 + (i % 5) * 4 }));
    let wholes = 0;
    for (let step = 0; step < 60; step += 1) {
      const keys = all.filter((_, i) => (i * 7 + step * 3) % 11 < 1 + (step % 9));
      const p = pack(t, keys);
      if (p.changed === null) wholes += 1;
      gpu.take(p);
      expect(gpu.words[0]).toBe(keys.length);
      keys.forEach((k, i) => expect(gpu.read(i, k.n)).toEqual([...block(k.n, k.v)]));
    }
    // It settles: the room doubles, so few packings are whole ones.
    expect(wholes).toBeLessThan(12);
  });

  it('never grows past what the device binds: a block with no room is refused, and finds room once others go', () => {
    const t = new BlockTable(8);
    t.limit = 64;
    const keys = Array.from({ length: 10 }, (_, v) => ({ v, n: 8 }));
    t.begin(8);
    const at = keys.map((k) => t.block(k, () => block(k.n, k.v)));
    const p = t.end(new Uint32Array(8));
    expect(p.words.length).toBeLessThanOrEqual(64);
    expect(at.filter((a) => a >= 0)).toHaveLength(7);
    for (const [i, a] of at.entries()) if (a >= 0) expect([...p.words.subarray(a, a + 8)]).toEqual([...block(8, i)]);
    t.begin(8);
    t.end(new Uint32Array(8));
    t.begin(8);
    expect(t.block(keys[9]!, () => block(8, 9))).toBeGreaterThanOrEqual(0);
  });
});
