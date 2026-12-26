/**
 * Work in counted pieces. What takes long is done by generators that yield
 * how much they did since the last time, in units of about ten nanoseconds;
 * whoever runs them stops when it is enough for one step of the game. Counted,
 * not timed: the same steps do the same on every machine.
 */

/** Work is done in stretches of about this much: some hundredths of a millisecond. */
export const STRETCH = 1000;

/** Work done in the first step, and the part of what was done so far by which each later one does more. */
const FIRST = 1000;
const MORE = 0.1;

/**
 * How much of one kind of work a step does: little at first, and more with
 * all that was done. Code that runs for the first times takes some ten times
 * as long as once the browser has compiled it, so the first steps would be
 * felt.
 */
export class Pace {
  private done = 0;

  most(work: number): number {
    return Math.min(work, FIRST + this.done * MORE);
  }
  did(work: number): void {
    this.done += work;
  }
}

/** Does a piece of work to its end. */
export function whole<T>(work: Generator<number, T>): T {
  for (;;) {
    const next = work.next();
    if (next.done === true) return next.value;
  }
}
