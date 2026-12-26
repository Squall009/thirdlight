/**
 * Ranges in a pool of copies: first fit, freed ranges joined with their
 * neighbours; when nothing fits, the pool grows (at least doubling, never past
 * `limit`), and the new range starts where the old pool ended. A range that
 * fits only past `limit` is refused (-1): the pool stays as it is.
 */
export class RangeAllocator {
  /** Free ranges, by start. */
  private readonly free: { start: number; size: number }[] = [];
  size: number;
  /** The most copies the pool may grow to (the device's binding limit over a copy's bytes). */
  limit = Number.POSITIVE_INFINITY;

  constructor(initial: number) {
    this.size = Math.max(1, Math.floor(initial));
    this.free.push({ start: 0, size: this.size });
  }

  /** A range of `n` copies (the pool may have grown: compare `size`); -1: it fits only past `limit`. */
  alloc(n: number): number {
    const want = Math.max(1, Math.floor(n));
    for (let i = 0; i < this.free.length; i += 1) {
      const f = this.free[i]!;
      if (f.size < want) continue;
      const at = f.start;
      f.start += want;
      f.size -= want;
      if (f.size === 0) this.free.splice(i, 1);
      return at;
    }
    // Grow: the free range at the end (if any) is extended, the rest appended.
    const last = this.free.at(-1);
    const tail = last !== undefined && last.start + last.size === this.size ? last.size : 0;
    if (this.size - tail + want > this.limit) return -1;
    const grown = Math.min(this.limit, Math.max(this.size * 2, this.size - tail + want));
    if (tail > 0) last!.size += grown - this.size;
    else this.free.push({ start: this.size, size: grown - this.size });
    this.size = grown;
    return this.alloc(want);
  }

  /**
   * Room for `n` more copies, grown to at once: what is about to be asked in many ranges then grows the pool one time,
   * not at each doubling on the way (as far as `limit` lets it; ranges in use keep their places). It grows to twice
   * what is needed then: a pool's growth is a late frame (all of it is uploaded again), and a world coming in asks
   * where such a frame costs least.
   */
  reserve(n: number): void {
    const free = this.freeCopies();
    if (free < n) this.growTo((this.size - free + n) * 2);
  }

  /** Room for as much again as is in use, where a growth costs nothing (behind a loading screen): what a walk then brings fits. */
  spare(): void {
    this.growTo((this.size - this.freeCopies()) * 2);
  }

  /**
   * The pool as large as `size` (never smaller, nor past `limit`), the new room at its end. Both callers ask for twice
   * what is in use, counted wherever it lies: measured to the end of the last range, a range left at the pool's end
   * would double the pool with every scene that comes in, up to the device's limit.
   */
  private growTo(size: number): void {
    const from = this.size;
    this.size = Math.max(from, Math.min(this.limit, size));
    if (this.size > from) this.release(from, this.size - from);
  }

  release(start: number, n: number): void {
    const size = Math.max(1, Math.floor(n));
    let i = 0;
    while (i < this.free.length && this.free[i]!.start < start) i += 1;
    this.free.splice(i, 0, { start, size });
    // Joined with the next, then with the previous.
    const at = this.free[i]!;
    const next = this.free[i + 1];
    if (next !== undefined && at.start + at.size === next.start) {
      at.size += next.size;
      this.free.splice(i + 1, 1);
    }
    const prev = this.free[i - 1];
    if (prev !== undefined && prev.start + prev.size === at.start) {
      prev.size += at.size;
      this.free.splice(i, 1);
    }
  }

  /** The end of the last range in use (0: none): what a pass over every place in use must cover. */
  usedEnd(): number {
    const last = this.free.at(-1);
    return last !== undefined && last.start + last.size === this.size ? last.start : this.size;
  }

  /** Copies free in all. */
  freeCopies(): number {
    return this.free.reduce((s, f) => s + f.size, 0);
  }
}
