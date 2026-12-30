/**
 * The rows of the culler's table (`occlusion-instances.ts`) and where each stands in it. What draws a row by its
 * arguments is recorded with their place, so a row keeps its place from its first listing until it is given back,
 * listed in a frame or not: with rows numbered frame by frame, everything behind one that came or went is another place
 * on, and a walk that brings and takes a few rows a second has every recorded draw made anew as often. Whoever writes
 * the table empties the places a frame no longer lists ({@link TableRows.settle}): what still names one draws nothing.
 */
import type * as THREE from 'three';

import { RangeAllocator } from './range-allocator';

/** Places at first (more are made as rows come: the table is as long as {@link TableRows.end} says). */
const FIRST_PLACES = 64;

/** Rows of the table sent as one: what a few of them hold costs less to send than another write does. */
const BLOCK_ROWS = 64;

/** Which rows of the table were written since its last upload. */
export class WrittenRows {
  private readonly blocks: boolean[] = [];

  mark(place: number): void {
    this.blocks[Math.floor(place / BLOCK_ROWS)] = true;
  }

  /** Their blocks handed to `attr` (`stride` values a row) for its next upload; false: none was written. */
  flush(attr: THREE.BufferAttribute, stride: number): boolean {
    const { blocks } = this;
    const { length } = blocks;
    const values = BLOCK_ROWS * stride;
    for (let b = 0; b < length; b += 1) {
      if (blocks[b] !== true) continue;
      let end = b + 1;
      while (blocks[end] === true || (blocks[end + 1] === true && end + 1 < length)) end += 1;
      const start = b * values;
      attr.addUpdateRange(start, Math.min(end * values, attr.array.length) - start);
      b = end;
    }
    blocks.length = 0;
    if (length > 0) attr.needsUpdate = true;
    return length > 0;
  }
}

/** What stands in the table. */
export interface TableRow {
  /** Its place while a frame lists it (-1: this one does not). */
  row: number;
}

export class TableRows<R extends TableRow> {
  /** This frame's rows, in the order they were listed. */
  readonly listed: R[] = [];
  readonly written = new WrittenRows();
  private readonly places = new RangeAllocator(FIRST_PLACES);
  /** By place: the frame it was last listed in. */
  private readonly seen: number[] = [];
  private frame = 0;
  /** The places the last settled frame listed, and an array to note the next one's in. */
  private was: number[] = [];
  private next: number[] = [];

  /** `n` places side by side, kept until they are given back. */
  take(n = 1): number {
    return this.places.alloc(n);
  }

  give(at: number, n = 1): void {
    if (at >= 0) this.places.release(at, n);
  }

  /** The end of the last place taken: what a pass over the table must cover. */
  get end(): number {
    return this.places.usedEnd();
  }

  /** Another frame: nothing is listed yet. */
  begin(): void {
    this.listed.length = 0;
  }

  /** `row` is in this frame, at its place `at`. */
  list(row: R, at: number): void {
    row.row = at;
    this.listed.push(row);
  }

  /** All of this frame's rows are listed: each place the frame before listed and this one does not goes to `left`. */
  settle(left: (place: number) => void): void {
    this.frame += 1;
    const { listed, seen, frame, was, next } = this;
    next.length = 0;
    for (let i = 0; i < listed.length; i += 1) {
      const at = listed[i]!.row;
      seen[at] = frame;
      next.push(at);
    }
    for (let i = 0; i < was.length; i += 1) if (seen[was[i]!] !== frame) left(was[i]!);
    this.was = next;
    this.next = was;
  }
}
