/**
 * The live probes' records as the probes are placed again. In a large scene they are tens of megabytes: copied at once
 * they took a frame's time, and made anew at each placement they had the browser clear up its memory in the middle of
 * one. So the records of the placement before are the room for the next one's, and those of the probes that stay are
 * copied there a part a step, what is written meanwhile once more at the end.
 *
 * Pure.
 */
import type { Steps } from './steps';

/** Records copied in one step. */
const STEP_RECORDS = 8192;
/** Room made beyond what is asked for (a share), so a few more probes find it, and how many times what is asked for is kept for it. */
const ROOM_BEYOND = 0.25;
const ROOM_MOST = 4;

/** The records of a placement being made. */
export interface CarriedRecords {
  readonly next: Float32Array;
  /** The runs of probes that stay: of each its first new index, its first old one and how many. */
  readonly runs: readonly number[];
  /** Probes (old indices) written since the copy was begun. */
  readonly written: readonly number[];
}

export class ProbeRecords {
  now: Float32Array = new Float32Array(0);
  /** Room for the next ones (null: none, or a copy has it). */
  private spare: Float32Array | null = null;
  /** The probes written while a copy is made (null: none is). */
  private written: number[] | null = null;

  /** `size` numbers each. */
  constructor(private readonly size: number) {}

  /** Probe `i`'s record is written. */
  wrote(i: number): void {
    this.written?.push(i);
  }

  /** The records of `was.length` probes, a part a step: what probe `was[i]` has now, or zeros (-1). They are the records once `put` in. */
  *carry(was: Int32Array): Steps<CarriedRecords> {
    const { now, size } = this;
    const written: number[] = [];
    this.written = written;
    const next = this.room(was.length * size);
    const runs: number[] = [];
    for (let from = 0; from < was.length; from += STEP_RECORDS) {
      const to = Math.min(was.length, from + STEP_RECORDS);
      next.fill(0, from * size, to * size);
      for (let i = from; i < to; ) {
        const o = was[i]!;
        // Most were neighbours before as they are now: a run of them is one copy.
        let n = 1;
        if (o >= 0) {
          while (i + n < to && was[i + n] === o + n) n += 1;
          next.set(now.subarray(o * size, (o + n) * size), i * size);
          runs.push(i, o, n);
        }
        i += n;
      }
      yield;
    }
    return { next, runs, written };
  }

  /** The carried records are the records from here on; `became`: per old probe its new index (-1: gone). */
  put({ next, written }: CarriedRecords, became: Int32Array): void {
    const { now, size } = this;
    for (const o of written) if (became[o]! >= 0) next.set(now.subarray(o * size, (o + 1) * size), became[o]! * size);
    this.written = null;
    this.now = next;
    this.spare = next.length === 0 ? null : now;
  }

  private room(length: number): Float32Array {
    const had = this.spare;
    this.spare = null;
    if (had !== null && had.buffer.byteLength >= length * 4 && had.buffer.byteLength <= length * 4 * ROOM_MOST) return new Float32Array(had.buffer, 0, length);
    return new Float32Array(Math.ceil(length * (1 + ROOM_BEYOND))).subarray(0, length);
  }
}
