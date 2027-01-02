/**
 * Which object is in which row of the transforms a frame carries to the page.
 *
 * An object keeps its row for as long as it is there: one that goes leaves its
 * row empty, one that comes gets a row after the last. So the page hears of
 * those alone, and all it keeps by row stays as it is. (A game in which
 * something appears or goes ten times a second would else have it go through
 * the whole level ten times a second.) The rows are in the runtime's order,
 * which takes out what goes and puts what comes at its end.
 *
 * Where at least half of the last rows are empty, the objects in them are
 * numbered anew: those that come and go are mostly the last ones, so this
 * touches few.
 */
import type { RowsNews } from './sim-protocol';

/** An empty row's object. */
export const NO_OBJECT = '';

/** The empty rows are looked at each time this many more were left. */
const LOOK_AFTER = 64;

/** Page side: which object is in which row. */
export class RowsShown {
  /** The object in each row (`NO_OBJECT`: none), and the row of each. */
  readonly ids: string[] = [];
  readonly index = new Map<string, number>();

  /** What a frame says of them; `left` hears of each row that is empty now, or holds another object. */
  take({ gone, from, ids }: RowsNews, left: (row: number) => void): void {
    const leave = (row: number): void => {
      this.index.delete(this.ids[row]!);
      this.ids[row] = NO_OBJECT;
      left(row);
    };
    for (const row of gone) leave(row);
    for (let row = from; row < this.ids.length; row += 1) if (this.ids[row] !== NO_OBJECT) leave(row);
    this.ids.length = Math.min(from, this.ids.length);
    for (const id of ids) this.index.set(id, this.ids.push(id) - 1);
  }
}

/** Worker side: the row of each object, told object by object in the runtime's order. */
export class ObjectRows {
  /** The objects in the runtime's order, and the row of each (they rise along it). */
  private readonly order: string[] = [];
  private readonly rowOf: number[] = [];
  /** How many objects there were, how many of them this round is past, and how many it has met. */
  private had = 0;
  private passed = 0;
  private met = 0;
  /** The rows left since the last frame, and how many since the empty ones were looked at. */
  private gone: number[] = [];
  private left = 0;

  /** How many rows there are, empty ones too. */
  get count(): number {
    return this.met === 0 ? 0 : this.rowOf[this.met - 1]! + 1;
  }

  /** The runtime's objects are told anew. */
  begin(): void {
    this.had = this.order.length;
    this.passed = 0;
    this.met = 0;
    this.gone = [];
  }

  /** The row of the next object. */
  next(id: string): number {
    const at = this.passed;
    if (at >= this.had || this.order[at] !== id) return this.changed(id);
    const row = this.rowOf[at]!;
    this.passed = at + 1;
    if (at !== this.met) this.put(id, row);
    this.met += 1;
    return row;
  }

  /** An object that is not the next one there was: those before it have gone, and once all of them have it is new. */
  private changed(id: string): number {
    while (this.passed < this.had && this.order[this.passed] !== id) this.gone.push(this.rowOf[this.passed++]!);
    const row = this.passed < this.had ? this.rowOf[this.passed++]! : this.count;
    this.put(id, row);
    this.met += 1;
    return row;
  }

  private put(id: string, row: number): void {
    this.order[this.met] = id;
    this.rowOf[this.met] = row;
  }

  /**
   * All objects were told: what changed (null: nothing). `moved` hears of each
   * object that has another row now (never one that another object still has).
   */
  end(moved: (from: number, to: number) => void): RowsNews | null {
    // (Those that were there and were met lie before what came: as many as were passed and have not gone.)
    let first = this.passed - this.gone.length;
    while (this.passed < this.had) this.gone.push(this.rowOf[this.passed++]!);
    this.order.length = this.rowOf.length = this.met;
    const { gone } = this;
    if (gone.length === 0 && first === this.met) return null;
    this.left += gone.length;
    if (this.left >= LOOK_AFTER) {
      this.left = 0;
      const sparse = this.sparse();
      if (sparse < this.met) {
        first = Math.min(first, sparse);
        for (let i = sparse, row = this.after(sparse); i < this.met; i += 1, row += 1) {
          if (this.rowOf[i] === row) continue;
          moved(this.rowOf[i]!, row);
          this.rowOf[i] = row;
        }
      }
    }
    return { gone, from: this.after(first), ids: this.order.slice(first) };
  }

  /** The first row past the objects before the one at `place`. */
  private after(place: number): number {
    return place === 0 ? 0 : this.rowOf[place - 1]! + 1;
  }

  /** The earliest place in the order with an empty row before it from which on at least half of the rows are empty (`met`: there is none). */
  private sparse(): number {
    const { count, met } = this;
    let from = met;
    for (let i = met - 1; i >= 0; i -= 1) {
      const at = this.after(i);
      if (this.rowOf[i] !== at && count - at >= 2 * (met - i)) from = i;
    }
    return from;
  }
}
