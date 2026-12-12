/**
 * A queue that hands out the item nearest a moving focus first: work spread
 * over a world (columns to compile, far nodes to bake again) whose result
 * matters most where someone is looking.
 *
 * Items sit in rings of distance round the focus: an item's ring is its
 * largest per-axis distance from the focus divided by the ring size, so ring
 * 0 is the square (or cube) round the focus, ring 1 the band round that, and
 * so on. `take` gives an item of the nearest ring that holds one, and within
 * a ring the item nearest the focus (straight-line distance), so a ring is
 * worked from its middle out. When the focus moves by a ring or more on any
 * axis from where the items were last placed, every item left is placed
 * again in the rings round the new focus; a smaller move keeps the rings
 * (the order is then off by less than a ring).
 *
 * With no focus every item is in ring 0 and they come out in the order they
 * were added. An item added twice is held once, at its first place in the
 * order.
 */
export class FocusQueue<K> {
  /** Each held item's position and ring. */
  readonly #held = new Map<K, { readonly at: readonly number[]; ring: number; order: number }>();
  /** The items of each ring (sorted by distance once a take reaches it). */
  readonly #rings = new Map<number, { items: K[]; sorted: boolean }>();
  #focus: readonly number[] | null = null;
  /** Where the focus was when the items were placed in their rings. */
  #placedAt: readonly number[] | null = null;
  #order = 0;
  /** Times every held item was placed again (the focus moved by a ring or more). */
  replaced = 0;

  /**
   * `position`: an item's place (any number of axes, the focus's); `ringSize`: the width of a ring in the
   * same unit (above 0).
   */
  constructor(
    private readonly position: (item: K) => readonly number[],
    readonly ringSize: number,
  ) {
    if (!(ringSize > 0)) throw new RangeError('a focus queue’s ring size is above 0');
  }

  get size(): number {
    return this.#held.size;
  }

  get focus(): readonly number[] | null {
    return this.#focus;
  }

  has(item: K): boolean {
    return this.#held.has(item);
  }

  /** The ring an item is in now (undefined: not held). */
  ringOf(item: K): number | undefined {
    return this.#held.get(item)?.ring;
  }

  /** The nearest ring that holds an item (undefined: empty). */
  nearestRing(): number | undefined {
    let best: number | undefined;
    for (const [r, b] of this.#rings) if (b.items.length > 0 && (best === undefined || r < best)) best = r;
    return best;
  }

  /** The items held, in no order. */
  items(): IterableIterator<K> {
    return this.#held.keys();
  }

  #ring(at: readonly number[]): number {
    const f = this.#placedAt;
    if (f === null) return 0;
    let d = 0;
    for (let a = 0; a < f.length; a++) d = Math.max(d, Math.abs((at[a] ?? 0) - f[a]!));
    return Math.floor(d / this.ringSize);
  }

  #distance(at: readonly number[]): number {
    const f = this.#placedAt;
    if (f === null) return 0;
    let d = 0;
    for (let a = 0; a < f.length; a++) d += ((at[a] ?? 0) - f[a]!) ** 2;
    return d;
  }

  #place(item: K, ring: number): void {
    let b = this.#rings.get(ring);
    if (b === undefined) this.#rings.set(ring, (b = { items: [], sorted: true }));
    b.items.push(item);
    b.sorted = b.items.length <= 1;
  }

  /** Adds an item (one held already keeps its place). */
  add(item: K): void {
    if (this.#held.has(item)) return;
    const at = [...this.position(item)];
    const ring = this.#ring(at);
    this.#held.set(item, { at, ring, order: this.#order++ });
    this.#place(item, ring);
  }

  /** Takes an item away without handing it out; whether it was held. */
  delete(item: K): boolean {
    const h = this.#held.get(item);
    if (h === undefined) return false;
    this.#held.delete(item);
    const b = this.#rings.get(h.ring)!;
    b.items.splice(b.items.indexOf(item), 1);
    return true;
  }

  /**
   * Moves the focus (null: none). Every held item is placed again when the focus moved by a ring or more on an
   * axis since they were placed, or came or went; true when it was.
   */
  setFocus(focus: readonly number[] | null): boolean {
    this.#focus = focus === null ? null : [...focus];
    const was = this.#placedAt;
    const moved = focus === null || was === null ? focus !== was : focus.some((v, a) => Math.abs(v - (was[a] ?? 0)) >= this.ringSize);
    if (!moved) return false;
    this.#placedAt = this.#focus;
    this.#rings.clear();
    for (const [item, h] of [...this.#held].sort((p, q) => p[1].order - q[1].order)) {
      h.ring = this.#ring(h.at);
      this.#place(item, h.ring);
    }
    this.replaced++;
    return true;
  }

  /** The next item: of the nearest ring, the one nearest the focus (no focus: the first added); undefined when empty. */
  take(): K | undefined {
    const ring = this.nearestRing();
    if (ring === undefined) return undefined;
    const b = this.#rings.get(ring)!;
    if (!b.sorted) {
      // Nearest the focus first, ties (and no focus) in the order added; taken from the end.
      const key = (k: K): [number, number] => {
        const h = this.#held.get(k)!;
        return [this.#distance(h.at), h.order];
      };
      b.items.sort((p, q) => {
        const [dp, op] = key(p);
        const [dq, oq] = key(q);
        return dq - dp || oq - op;
      });
      b.sorted = true;
    }
    const item = b.items.pop()!;
    this.#held.delete(item);
    return item;
  }

  /** Drops every item (the focus stays). */
  clear(): void {
    this.#held.clear();
    this.#rings.clear();
  }
}
