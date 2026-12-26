/**
 * A fast 64-bit hash of runs of numbers as 16 hex digits: what tells whether
 * a mesh, or whatever else is made of arrays, is the one it was. Its two
 * 32-bit lanes and their mixing are `hashText64`'s (cyrb53's), each number
 * taken as a 32-bit word: the same bits in every engine, not made to resist
 * collisions on purpose.
 */
export class WordHash {
  private h1 = 0xdeadbeef;
  private h2 = 0x41c6ce57;

  words(w: Uint32Array | Uint16Array | Uint8Array): void {
    let h1 = this.h1;
    let h2 = this.h2;
    for (let i = 0; i < w.length; i++) {
      const v = w[i]!;
      h1 = Math.imul(h1 ^ v, 2654435761);
      h2 = Math.imul(h2 ^ v, 1597334677);
    }
    this.h1 = h1;
    this.h2 = h2;
  }

  word(v: number): void {
    this.h1 = Math.imul(this.h1 ^ v, 2654435761);
    this.h2 = Math.imul(this.h2 ^ v, 1597334677);
  }

  /** The hash of the words so far. */
  digest(): string {
    let h1 = this.h1;
    let h2 = this.h2;
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }
}
