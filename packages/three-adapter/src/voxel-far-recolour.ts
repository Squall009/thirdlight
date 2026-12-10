/**
 * A far palette change's recolour, a step at a time: the brick nodes resident when the change was read back are
 * visited in order and baked again while the caller's slice lasts, at least one a step. A change that touches every
 * resident far node (a town's materials arriving) is many frames' work in one task; stepped, it moves on by the arbiter's
 * `farRecolour` slice a frame, and the far colours catch up over the frames after it. A node gone or replaced since
 * the list was taken is skipped by the visit (a node added after it is baked from the new palette when it arrives).
 */
export class FarRecolourQueue<K> {
  private keys: K[] = [];
  private next = 0;
  /** Steps taken and nodes visited since made. */
  steps = 0;
  visited = 0;
  /** Bricks baked again since made, and the ms the last change's took over its steps. */
  bricks = 0;
  lastMs = 0;

  /** A new change's nodes replace whatever an earlier change left. */
  start(keys: Iterable<K>): void {
    this.keys = [...keys];
    this.next = 0;
  }

  /** Nodes still to visit. */
  get pending(): number {
    return this.keys.length - this.next;
  }

  /** Visits the next node, then more while `more()` is true; true once none is left. */
  step(more: () => boolean, visit: (key: K) => void): boolean {
    if (this.pending === 0) return true;
    this.steps++;
    while (this.next < this.keys.length) {
      visit(this.keys[this.next++]!);
      this.visited++;
      if (!more()) break;
    }
    if (this.pending > 0) return false;
    this.keys = [];
    this.next = 0;
    return true;
  }

  /** Drops what is left (the view let go of its palette). */
  clear(): void {
    this.keys = [];
    this.next = 0;
  }
}
