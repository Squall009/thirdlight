/**
 * Where the copies of a set are kept that come and go while it is drawn.
 *
 * A set is made for the copies it has: its draws, its rows in the culled
 * table, its programs, and all who hold something of it (a kept shadow, a
 * recording) begin anew with another set. A world's plants change with every
 * few steps, a handful of hundreds, so their set is made with places to spare:
 * a plant that comes takes a free one, one that goes leaves its own, and only
 * these are written.
 *
 * Kept by cell, as the copies arrive: a copy is named by its cell and its
 * address there.
 */
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import type { BandCopies } from './stored-scatter';

/** Places a set of `copies` copies is made with: half as many again, and a few at least. */
export function placesFor(copies: number): number {
  return Math.max(PLACES_LEAST, Math.ceil(copies * 1.5));
}
const PLACES_LEAST = 16;

/** What a cell's copies are in their set: the copies as last written, and each one's place. */
interface Held {
  readonly copies: BandCopies;
  readonly at: Int32Array;
}

/**
 * Told of a place that has to be written: with copy `copy` of the cell's (-1: with nothing, nobody has it any more);
 * `moved`: another copy than before, or one placed otherwise (else only its presence is another).
 */
export type WritePlace = (index: number, copy: number, moved: boolean) => void;

export class CopyPlaces {
  private readonly cells = new Map<string, Held>();
  /** The free places, the one taken next last. */
  private readonly free: number[] = [];

  constructor(readonly size: number) {
    for (let i = size - 1; i >= 0; i -= 1) this.free.push(i);
  }

  /** Copies in their places now. */
  get taken(): number {
    return this.size - this.free.length;
  }

  /** The place of the copy (`ix`, `iz`) of `cell` (-1: none). */
  of(cell: string, ix: number, iz: number): number {
    const held = this.cells.get(cell);
    if (held === undefined) return -1;
    const { cells } = held.copies;
    for (let i = 0; i < held.at.length; i += 1) if (cells[i * 2] === ix && cells[i * 2 + 1] === iz) return held.at[i]!;
    return -1;
  }

  /**
   * `cell` has the copies `next` from now on (undefined: none); `write` is told of each place that is to be written for
   * that. False: there are too few places for those that came. Then nothing was changed.
   */
  take(cell: string, next: BandCopies | undefined, write: WritePlace): boolean {
    const was = this.cells.get(cell);
    if (was?.copies === next) return true;
    const count = next === undefined ? 0 : next.cells.length / 2;
    const at = new Int32Array(count).fill(-1);
    /** Those there was a place for, by address: what is left of them in the end is gone. */
    const left = new Map<string, number>();
    if (was !== undefined) for (let i = 0; i < was.at.length; i += 1) left.set(addressOf(was.copies, i), i);
    const stay = new Int32Array(count).fill(-1);
    let came = count;
    for (let i = 0; i < count; i += 1) {
      const address = addressOf(next!, i);
      const before = left.get(address);
      if (before === undefined) continue;
      left.delete(address);
      stay[i] = before;
      at[i] = was!.at[before]!;
      came -= 1;
    }
    const { free } = this;
    if (came > free.length + left.size) return false;
    // (The places of those that went are the next ones taken: those that come mostly stand where they stood.)
    const given = new Set<number>();
    for (const i of left.values()) {
      given.add(was!.at[i]!);
      free.push(was!.at[i]!);
    }
    for (let i = 0; i < count; i += 1) {
      const before = stay[i]!;
      if (before < 0) {
        at[i] = free.pop()!;
        given.delete(at[i]!);
        write(at[i]!, i, true);
        continue;
      }
      const moved = !samePlaced(was!.copies, before, next!, i);
      if (moved || presenceOf(was!.copies, before) !== presenceOf(next!, i)) write(at[i]!, i, moved);
    }
    for (const index of given) write(index, -1, true);
    if (next === undefined) this.cells.delete(cell);
    else this.cells.set(cell, { copies: next, at });
    return true;
  }
}

/** Whether two cells' copies of a rule are the same ones, each placed and present as the other. */
export function sameCopies(a: BandCopies | undefined, b: BandCopies | undefined): boolean {
  if (a === b) return true;
  const n = a === undefined ? 0 : a.cells.length / 2;
  if (n !== (b === undefined ? 0 : b.cells.length / 2)) return false;
  for (let i = 0; i < n; i += 1) {
    if (a!.cells[i * 2] !== b!.cells[i * 2] || a!.cells[i * 2 + 1] !== b!.cells[i * 2 + 1]) return false;
    if (!samePlaced(a!, i, b!, i) || presenceOf(a!, i) !== presenceOf(b!, i)) return false;
  }
  return true;
}

const addressOf = ({ cells }: BandCopies, i: number): string => `${cells[i * 2]!},${cells[i * 2 + 1]!}`;

/** A copy's presence word (0: it is simply there). */
export const presenceOf = ({ presence }: BandCopies, i: number): number => presence?.[i] ?? 0;

/** Whether copy `i` of `a` stands, is turned and is as large as copy `j` of `b`. */
function samePlaced(a: BandCopies, i: number, b: BandCopies, j: number): boolean {
  for (let k = 0; k < INSTANCE_FLOATS; k += 1) if (a.copies[i * INSTANCE_FLOATS + k] !== b.copies[j * INSTANCE_FLOATS + k]) return false;
  return true;
}
