/**
 * Every realized entity's world matrix in flat arrays, for whoever presents
 * the world (the page's renderer): one row per entity, its parent, its
 * local transform as the frame interpolated it, and its world matrix
 * composed up its parents. No three.js — the renderer reads the matrices,
 * it does not keep a scene graph of entities to compose them.
 *
 * Rows are reused after removal, so an index is only stable while its
 * entity is in the table. Matrices are column-major (three.js
 * `Matrix4.elements` order), 16 floats per row.
 *
 * Only what moved is composed: a local transform equal to the one the row
 * has marks nothing, and `update` goes to the rows whose local transform
 * changed and from them down, to no other: a frame asks for it several times
 * (what is held in a view goes with the very camera of that frame), in a
 * world of ten thousand entities of which a few hundred move. The rows
 * composed by the last `update` are listed for the presenter
 * ({@link changedCount}, {@link changedId}), so it places only their drawables.
 */
import { composeMat4, invertMat4, mat4, mulMat4 } from '@thirdlight/shared';

const STRIDE = 16;
/** Floats of a local transform as it was given (position, rotation, scale). */
const TRS = 10;
/** `state` of a row whose parents are being resolved (meeting it again up the chain is a cycle). */
const RESOLVING = 3;

export class WorldMatrices {
  private readonly rows = new Map<string, number>();
  private ids: (string | null)[] = [];
  private parents: (string | null)[] = [];
  private free: number[] = [];
  /** Each row's local transform as last given (compared, so an unchanged one marks nothing). */
  private trs = new Float64Array(0);
  /** Rows whose local transform (or parent) changed since the last `update`: a mark each, and a list of them (a row that left may still be in it). */
  private dirty = new Uint8Array(0);
  private readonly dirtyRows: number[] = [];
  /**
   * The first of the rows under each row, and of those that wait for a parent that is not in the table, by its id; and of
   * each row the one after it and the one before it under the same parent (-1: none).
   */
  private first = new Int32Array(0);
  private readonly waiting = new Map<string, number>();
  private next = new Int32Array(0);
  private prior = new Int32Array(0);
  /** Per row in the running `update`: 1 composed this frame, 2 unchanged, `RESOLVING` its parents being resolved. */
  private state = new Uint8Array(0);
  /** The `update` that state is of, and the last one that went on to what is under the row. */
  private stateOf = new Uint32Array(0);
  private walkedIn = new Uint32Array(0);
  private round = 0;
  private readonly open: number[] = [];
  /** The rows the last `update` composed. */
  private changed = new Int32Array(0);
  private changedN = 0;
  /** World matrices composed since the table was made. */
  private composedTotal = 0;
  /** Rows found on a parent cycle (each composed from the cycle's cut; reported once). */
  private cyclesFound = 0;
  /** The parent's row (-1: a root, or its parent is not in the table). */
  private parentRow = new Int32Array(0);
  private local = new Float64Array(0);
  private worldM = new Float64Array(0);
  private readonly inverse = mat4();

  /** The world matrices, 16 per row (read with {@link indexOf}). */
  get world(): Float64Array {
    return this.worldM;
  }

  /** Add (or re-parent) an entity; its local transform starts at identity. */
  add(id: string, parentId: string | null): number {
    let i = this.rows.get(id);
    if (i === undefined) {
      i = this.free.pop() ?? this.ids.length;
      if (i === this.ids.length) {
        this.ids.push(null);
        this.parents.push(null);
        this.grow(i + 1);
      }
      this.rows.set(id, i);
      this.ids[i] = id;
      identity(this.local, i * STRIDE);
      identity(this.worldM, i * STRIDE);
      this.trs.fill(0, i * TRS, i * TRS + TRS);
      this.trs[i * TRS + 6] = 1;
      this.trs[i * TRS + 7] = 1;
      this.trs[i * TRS + 8] = 1;
      this.trs[i * TRS + 9] = 1;
      this.takeWaiting(i, id);
    } else if (this.parents[i] === parentId) return i;
    else this.unlink(i);
    this.mark(i);
    this.link(i, parentId);
    return i;
  }

  remove(id: string): void {
    const i = this.rows.get(id);
    if (i === undefined) return;
    this.unlink(i);
    this.leaveWaiting(i, id);
    this.rows.delete(id);
    this.ids[i] = null;
    this.parents[i] = null;
    this.parentRow[i] = -1;
    this.dirty[i] = 0;
    this.free.push(i);
  }

  /** Put row `i` under its parent, or among those that wait for it. */
  private link(i: number, parentId: string | null): void {
    this.parents[i] = parentId;
    const row = parentId === null ? -1 : (this.rows.get(parentId) ?? -1);
    this.parentRow[i] = row;
    this.prior[i] = -1;
    this.next[i] = -1;
    if (parentId === null) return;
    const head = row >= 0 ? this.first[row]! : (this.waiting.get(parentId) ?? -1);
    this.next[i] = head;
    if (head >= 0) this.prior[head] = i;
    if (row >= 0) this.first[row] = i;
    else this.waiting.set(parentId, i);
  }

  private unlink(i: number): void {
    const [row, parentId, prior, next] = [this.parentRow[i]!, this.parents[i]!, this.prior[i]!, this.next[i]!];
    if (next >= 0) this.prior[next] = prior;
    if (prior >= 0) this.next[prior] = next;
    else if (row >= 0) this.first[row] = next;
    else if (parentId !== null) {
      if (next >= 0) this.waiting.set(parentId, next);
      else this.waiting.delete(parentId);
    }
  }

  /** Row `i`, which is new, is `id`'s: those that waited for it stand under it. */
  private takeWaiting(i: number, id: string): void {
    const head = this.waiting.get(id) ?? -1;
    this.first[i] = head;
    if (head < 0) return;
    this.waiting.delete(id);
    for (let r = head; r >= 0; r = this.next[r]!) this.parentRow[r] = i;
  }

  /** `id` leaves row `i`: those under it are roots and wait for it to come again. */
  private leaveWaiting(i: number, id: string): void {
    const head = this.first[i]!;
    if (head < 0) return;
    this.waiting.set(id, head);
    for (let r = head; r >= 0; r = this.next[r]!) {
      this.parentRow[r] = -1;
      this.mark(r);
    }
  }

  has(id: string): boolean {
    return this.rows.has(id);
  }

  indexOf(id: string): number | undefined {
    return this.rows.get(id);
  }

  parentOf(id: string): string | null | undefined {
    const i = this.rows.get(id);
    return i === undefined ? undefined : this.parents[i];
  }

  /**
   * Set an entity's local transform (relative to its parent); false when it
   * is not in the table. The same values as the row has change nothing.
   */
  setLocal(id: string, p: ArrayLike<number>, r: ArrayLike<number>, s: ArrayLike<number>): boolean {
    const i = this.rows.get(id);
    if (i === undefined) return false;
    const t = this.trs;
    const o = i * TRS;
    if (
      t[o] === p[0] && t[o + 1] === p[1] && t[o + 2] === p[2] &&
      t[o + 3] === r[0] && t[o + 4] === r[1] && t[o + 5] === r[2] && t[o + 6] === r[3] &&
      t[o + 7] === s[0] && t[o + 8] === s[1] && t[o + 9] === s[2]
    ) return true;
    t[o] = p[0]!;
    t[o + 1] = p[1]!;
    t[o + 2] = p[2]!;
    t[o + 3] = r[0]!;
    t[o + 4] = r[1]!;
    t[o + 5] = r[2]!;
    t[o + 6] = r[3]!;
    t[o + 7] = s[0]!;
    t[o + 8] = s[1]!;
    t[o + 9] = s[2]!;
    composeMat4(this.local.subarray(i * STRIDE, i * STRIDE + STRIDE), p, r, s);
    this.mark(i);
    return true;
  }

  /**
   * Set where an entity stands in the world, under its parent as the last
   * `update` composed it (false: not in the table), for what a frame places
   * itself. The next local transform it is given applies, whatever it is.
   */
  setWorld(id: string, world: ArrayLike<number>): boolean {
    const i = this.rows.get(id);
    if (i === undefined) return false;
    const local = this.local.subarray(i * STRIDE, i * STRIDE + STRIDE);
    const p = this.parentRow[i]!;
    if (p < 0) local.set(world);
    else mulMat4(local, invertMat4(this.inverse, this.worldM.subarray(p * STRIDE, p * STRIDE + STRIDE)), world);
    // Equal to nothing it can be given.
    this.trs[i * TRS] = Number.NaN;
    this.mark(i);
    return true;
  }

  /**
   * Compose the world matrices of the rows that changed and their
   * descendants (parents first); nothing when nothing changed.
   */
  update(): void {
    this.changedN = 0;
    const { dirtyRows } = this;
    if (dirtyRows.length === 0) return;
    this.round += 1;
    for (const i of dirtyRows) this.composeFrom(i);
    for (const i of dirtyRows) this.dirty[i] = 0;
    dirtyRows.length = 0;
  }

  /** Compose row `i` and all that is under it, each once in an `update`. */
  private composeFrom(i: number): void {
    const { open, next, first, walkedIn, round } = this;
    open.push(i);
    for (let r = open.pop(); r !== undefined; r = open.pop()) {
      if (walkedIn[r] === round) continue;
      walkedIn[r] = round;
      if (this.resolve(r)) for (let k = first[r]!; k >= 0; k = next[k]!) open.push(k);
    }
  }

  /** How many rows the last `update` composed. */
  get changedCount(): number {
    return this.changedN;
  }

  /** The entity of the k-th row the last `update` composed. */
  changedId(k: number): string {
    return this.ids[this.changed[k]!]!;
  }

  /** That row's place in {@link world}. */
  changedRow(k: number): number {
    return this.changed[k]!;
  }

  /** World matrices composed since the table was made (diagnostics). */
  get composed(): number {
    return this.composedTotal;
  }

  /** Copy a row's world position into `out` (false: not in the table). */
  position(id: string, out: number[]): boolean {
    const i = this.rows.get(id);
    if (i === undefined) return false;
    const o = i * STRIDE;
    out[0] = this.worldM[o + 12]!;
    out[1] = this.worldM[o + 13]!;
    out[2] = this.worldM[o + 14]!;
    return true;
  }

  private mark(i: number): void {
    if (this.dirty[i] === 1) return;
    this.dirty[i] = 1;
    this.dirtyRows.push(i);
  }

  /** Parent cycles met so far (diagnostics; the data the runtime is given has none). */
  get cycles(): number {
    return this.cyclesFound;
  }

  /**
   * Whether row i's world changes this update (composed then, its parent
   * first). Any depth composes in full; a parent cycle (which no valid scene
   * has) is cut where it closes, and reported.
   */
  private resolve(i: number): boolean {
    const { round, stateOf } = this;
    const known = stateOf[i] === round ? this.state[i]! : 0;
    if (known === 1 || known === 2) return known === 1;
    const p = this.parentRow[i]!;
    this.state[i] = RESOLVING;
    stateOf[i] = round;
    let root = p < 0;
    if (!root && this.state[p] === RESOLVING) {
      root = true;
      this.cyclesFound += 1;
      if (this.cyclesFound === 1) console.error(`[thirdlight] the parent chain of ${String(this.ids[i])} loops back to it; its world is drawn as if it had no parent`);
    }
    const parentChanged = !root && this.resolve(p);
    if (this.dirty[i] === 0 && !parentChanged) {
      this.state[i] = 2;
      return false;
    }
    this.state[i] = 1;
    const o = i * STRIDE;
    if (root) for (let k = 0; k < STRIDE; k += 1) this.worldM[o + k] = this.local[o + k]!;
    else multiplyInto(this.worldM, o, this.worldM, p * STRIDE, this.local, o);
    this.changed[this.changedN] = i;
    this.changedN += 1;
    this.composedTotal += 1;
    return true;
  }

  private grow(rows: number): void {
    if (this.parentRow.length >= rows) return;
    const cap = Math.max(rows, this.parentRow.length * 2, 64);
    const pr = new Int32Array(cap);
    pr.set(this.parentRow);
    pr.fill(-1, this.parentRow.length);
    this.parentRow = pr;
    const links = (was: Int32Array): Int32Array<ArrayBuffer> => {
      const all = new Int32Array(cap);
      all.set(was);
      return all;
    };
    this.first = links(this.first);
    this.next = links(this.next);
    this.prior = links(this.prior);
    this.changed = links(this.changed);
    const di = new Uint8Array(cap);
    di.set(this.dirty);
    this.dirty = di;
    this.state = new Uint8Array(cap);
    this.stateOf = new Uint32Array(cap);
    this.walkedIn = new Uint32Array(cap);
    const tr = new Float64Array(cap * TRS);
    tr.set(this.trs);
    this.trs = tr;
    const lo = new Float64Array(cap * STRIDE);
    lo.set(this.local);
    this.local = lo;
    const wo = new Float64Array(cap * STRIDE);
    wo.set(this.worldM);
    this.worldM = wo;
  }
}

function identity(m: Float64Array, o: number): void {
  for (let k = 0; k < STRIDE; k += 1) m[o + k] = k % 5 === 0 ? 1 : 0;
}

/** out[o..] := a[ao..] · b[bo..] (column-major; out may not alias b's row). */
function multiplyInto(out: Float64Array, o: number, a: Float64Array, ao: number, b: Float64Array, bo: number): void {
  const a0 = a[ao]!, a1 = a[ao + 1]!, a2 = a[ao + 2]!, a3 = a[ao + 3]!;
  const a4 = a[ao + 4]!, a5 = a[ao + 5]!, a6 = a[ao + 6]!, a7 = a[ao + 7]!;
  const a8 = a[ao + 8]!, a9 = a[ao + 9]!, a10 = a[ao + 10]!, a11 = a[ao + 11]!;
  const a12 = a[ao + 12]!, a13 = a[ao + 13]!, a14 = a[ao + 14]!, a15 = a[ao + 15]!;
  for (let c = 0; c < 4; c += 1) {
    const b0 = b[bo + c * 4]!, b1 = b[bo + c * 4 + 1]!, b2 = b[bo + c * 4 + 2]!, b3 = b[bo + c * 4 + 3]!;
    out[o + c * 4] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
    out[o + c * 4 + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
    out[o + c * 4 + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
    out[o + c * 4 + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
  }
}
