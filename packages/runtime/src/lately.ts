/**
 * Which two touched each other a moment ago. Two who stand or walk in touch
 * meet again in every step, and only the first time is a bump.
 */

/** s: two who touched this lately are still at it. */
const LATELY = 0.25;

export class Lately {
  /** When each two touched last (s of the run). */
  private readonly touched = new Map<string, number>();
  private time = 0;

  /** A run starts. */
  reset(): void {
    this.touched.clear();
    this.time = 0;
  }

  /** `dt` s passed. */
  pass(dt: number): void {
    this.time += dt;
    if (this.touched.size > 0) for (const [key, at] of this.touched) if (this.time - at > LATELY) this.touched.delete(key);
  }

  /** Whether these two did not touch lately (they do now). */
  fresh(a: string, b: string): boolean {
    const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    const last = this.touched.get(key);
    this.touched.set(key, this.time);
    return last === undefined;
  }
}
