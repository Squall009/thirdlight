/**
 * The followed objects scripts move through fluids (an `interactor` without a
 * body: wading animals, boats), and the velocity their fluid events and wakes
 * read.
 *
 * A script's transform write lands at the end of a step, after the step's
 * fluid check, so the step's own displacement of such an object is always
 * none. Its velocity is the move between two fluid checks instead, over the
 * steps between them (a step a game mode holds makes no check). Pure
 * simulation state, read in step order, so a replay reads the same.
 */
export class FluidMovers {
  /** Each object's place at the last check and that check's step (null: not seen yet). */
  private readonly seen = new Map<string, { readonly at: readonly [number, number, number]; readonly step: number } | null>();
  /** The step whose check runs (null between checks). */
  private checking: number | null = null;

  track(id: string): void {
    this.seen.set(id, null);
  }

  has(id: string): boolean {
    return this.seen.has(id);
  }

  remove(ids: ReadonlySet<string>): void {
    for (const id of ids) this.seen.delete(id);
  }

  /** A new run: nothing seen yet (the first check after it reads no velocity). */
  reset(): void {
    for (const id of this.seen.keys()) this.seen.set(id, null);
    this.checking = null;
  }

  /** A step's check begins. */
  begin(step: number): void {
    this.checking = step;
  }

  /** The check ended: every object's place now is what the next check measures from. */
  end(positionOf: (id: string) => readonly number[] | undefined): void {
    const step = this.checking;
    this.checking = null;
    if (step === null) return;
    for (const id of this.seen.keys()) {
      const p = positionOf(id);
      this.seen.set(id, p === undefined ? null : { at: [p[0]!, p[1]!, p[2]!], step });
    }
  }

  /** An object's velocity during a check (m/s; undefined: not seen before, or not loaded). */
  velocity(id: string, now: readonly number[] | undefined, hz: number): readonly number[] | undefined {
    const last = this.seen.get(id);
    if (last === null || last === undefined || now === undefined || this.checking === null) return undefined;
    const rate = hz / Math.max(1, this.checking - last.step);
    return [(now[0]! - last.at[0]) * rate, (now[1]! - last.at[1]) * rate, (now[2]! - last.at[2]) * rate];
  }
}
