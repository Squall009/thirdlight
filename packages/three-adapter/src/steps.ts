/**
 * Work done in steps: what would take a frame's whole time in one go is made a part of a frame at a time.
 *
 * A caller that holds a share of the frame takes one step after another (`next`) while there is time left and goes on
 * in the next frame; one that needs the result at once runs them through.
 *
 * Pure.
 */
export type Steps<T> = Generator<void, T, void>;

/** The result of steps run through at once. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done === true) return r.value;
  }
}

/** Whether `v` is work in steps rather than its result. */
export function isSteps<T>(v: T | Steps<T>): v is Steps<T> {
  return typeof (v as { next?: unknown } | null)?.next === 'function' && typeof (v as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';
}

/**
 * One such piece of work at a time, by what it is for: begun in one frame, carried on in later ones.
 *
 * What was begun is made to its end even where nothing asks for it meanwhile (a prop that left may be the first of the
 * list again in the next frame), so work that keeps being asked for in another order still comes to an end. A frame
 * takes one step of it whether or not it has time: what else spends the time it is given may do so in every frame.
 */
export class WorkInHand<K, T> {
  private job: { readonly key: K; readonly steps: Steps<T>; made: { readonly result: T } | null } | null = null;
  /** The frame's one step is yet to be taken. */
  private due = false;

  /** A frame goes on with what was begun, while there is time (`more`). */
  goOn(more: () => boolean): void {
    this.due = true;
    this.run(more);
  }

  private run(more: () => boolean): void {
    const { job } = this;
    if (job === null) return;
    while (job.made === null && (this.due || more())) {
      this.due = false;
      const r = job.steps.next();
      if (r.done === true) job.made = { result: r.value };
    }
  }

  /** What is made for `key`, handed out once (null: not yet): begun by `begin` where no other work is in hand. */
  take(key: K, begin: () => Steps<T>, more: () => boolean): T | null {
    if (this.job === null) {
      if (!this.due && !more()) return null;
      this.job = { key, steps: begin(), made: null };
    }
    const { job } = this;
    if (job.key !== key) return null;
    this.run(more);
    if (job.made === null) return null;
    this.job = null;
    return job.made.result;
  }

  /** What is made by now and was not taken is asked for by no one any more: room for other work. */
  dropMade(): void {
    if (this.job !== null && this.job.made !== null) this.job = null;
  }
}
