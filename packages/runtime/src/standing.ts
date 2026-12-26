/**
 * Where somebody stands who was pushed aside: where whatever moves them has
 * them (their home), and how far a push has taken them from there. A guard's
 * home is their post; somebody who walks a patrol has a home that walks on,
 * and is beside it until they have caught up.
 *
 * The object's transform is the sum of the two, so everything that reads it
 * finds the body where it is drawn. What writes the transform is found out
 * from what it wrote (`note`):
 *
 * - a patrol, a mover, a timeline and a server write where the body belongs:
 *   that is its home, and the push stays on top;
 * - a script either does the same (a path worked out from the time), or takes
 *   the body on from where it finds it: from where it stood when the step
 *   began (`ctx.entity(id).get('transform')`) or from where it is now
 *   (`ctx.world.transform(id)`). Its own steps say which: read the right way
 *   they are even, read a wrong way they have the push in them. A script that
 *   takes the body on has accepted the push: its home is where it stands.
 *   Along a coordinate it does not write, or makes no step in, it has not
 *   said so, and the body belongs where it did.
 *
 * Positions are the object's own (in its parent's frame), so a push on a
 * moving platform moves along with it.
 *
 * Pure: no I/O.
 */

type Vec3 = [number, number, number];

/** m²: two readings of a step this near to each other (squared) say nothing (the rounding of a position some kilometres out). */
const STEP_NOISE = 1e-16;
/** One reading of a script's steps has to fit this much better (squared) than another to be believed. */
const CLEARLY = 0.25 * 0.25;
/** m in one step: nobody walks that far, it was put there. */
const JUMP = 1;

/** The ways to read what a script writes: a step from what it wrote last, from where the step began, from where the body is. */
const OWN = 0;
const BEGAN = 1;
const NOW = 2;
const READINGS = [OWN, BEGAN, NOW] as const;

export class Standing {
  /** Where whatever moves it has it. */
  readonly home: Vec3 = [0, 0, 0];
  /** How far it was pushed from there. */
  readonly off: Vec3 = [0, 0, 0];
  /** How far what moves it has taken it by itself, pushes left out: over the run, and in this step (x, z). */
  walkedX = 0;
  walkedZ = 0;
  stepX = 0;
  stepZ = 0;
  /** What was written last, before the push was put on top. */
  private readonly wrote: Vec3 = [0, 0, 0];
  /** Where it stood when the step began. */
  private readonly began: Vec3 = [0, 0, 0];
  /** The transform as this class left it. */
  private readonly left: Vec3 = [0, 0, 0];
  /** What each reading counts a step from, and the last step (x, z) it read. */
  private readonly from: readonly Vec3[] = [this.wrote, this.began, this.left];
  private readonly last: readonly [number, number][] = [[0, 0], [0, 0], [0, 0]];
  private reading: (typeof READINGS)[number] = BEGAN;
  /** Something wrote it in this step. */
  private written = false;

  /** The body is where `p` says, pushed by nobody. */
  start(p: readonly number[]): void {
    for (let k = 0; k < 3; k += 1) {
      this.home[k] = this.left[k] = this.began[k] = this.wrote[k] = p[k]!;
      this.off[k] = 0;
    }
    this.stepX = this.stepZ = 0;
    this.still();
  }

  /** Whether it stands where whatever moves it has it. */
  get atHome(): boolean {
    return this.off[0] === 0 && this.off[1] === 0 && this.off[2] === 0;
  }

  /** What moves the body has it at `at`: its transform `p` is as far from there as it was pushed. */
  place(p: number[], at: readonly number[]): void {
    this.walk(at[0]! - this.home[0], at[2]! - this.home[2]);
    this.belongs(p, at);
  }

  /**
   * It walks by itself, from wherever it stands, by (dx, dy, dz): what pushed
   * it there is part of its way now, and it belongs where it is.
   */
  stride(p: number[], dx: number, dy: number, dz: number): void {
    this.walk(dx, dz);
    this.takes(p, 0, dx);
    this.takes(p, 1, dy);
    this.takes(p, 2, dz);
  }

  /** Pushed by nobody, it went by itself to where its transform `p` is. */
  strolls(p: number[]): void {
    this.place(p, p);
  }

  /** A push, or a step of the way back: the body and its transform `p` go on by (dx, dy, dz). */
  shift(p: number[], dx: number, dy: number, dz: number): void {
    this.off[0] += dx;
    this.off[1] += dy;
    this.off[2] += dz;
    this.put(p);
  }

  /** It is back where it belongs. */
  back(p: number[]): void {
    this.off[0] = this.off[1] = this.off[2] = 0;
    this.put(p);
  }

  /**
   * What was written to its transform `p` since this class left it (`path`:
   * by something that writes where the body belongs). The push is put on top
   * where the writer does not know of it. True when the body was put
   * somewhere else: it stands there, pushed by nobody.
   */
  note(p: number[], path: boolean): boolean {
    const { home, off, left, began, wrote } = this;
    if (p[0] === left[0] && p[2] === left[2]) {
      // Nobody moved it, or it only fell or rose (gravity): where it belongs too.
      const dy = p[1]! - left[1];
      if (dy !== 0) {
        for (const v of [home, wrote, began]) v[1] += dy;
        left[1] = p[1]!;
      }
      return false;
    }
    if (this.from.every((f) => sq(p[0]! - f[0], p[2]! - f[2]) > JUMP * JUMP)) {
      this.start(p);
      return true;
    }
    this.read(p, path);
    const [x, z] = this.last[this.reading]!;
    this.walk(x, z);
    for (let k = 0; k < 3; k += 1) {
      const at = p[k]!;
      if (at === left[k]) continue;
      const last = wrote[k]!;
      wrote[k] = at;
      if (this.reading === OWN) {
        // How far it is from what was written last is how far it was pushed.
        off[k] = left[k]! - last;
        home[k] = at;
      } else if (this.reading === BEGAN && at === began[k]) {
        // No step: only the push since the step began is missing in it.
        p[k] = left[k]!;
        continue;
      } else {
        // It went on from where the step began (what pushed the body since comes on top), or from where it is.
        home[k] = this.reading === BEGAN ? at + left[k]! - began[k]! : at;
        off[k] = 0;
      }
      left[k] = p[k] = home[k]! + off[k]!;
    }
    return false;
  }

  /** The step is over: a script finds the body where it is now. */
  endStep(): void {
    for (let k = 0; k < 3; k += 1) this.began[k] = this.left[k]!;
    if (!this.written) this.still();
    this.written = false;
    this.stepX = this.stepZ = 0;
  }

  /** The step a write made by each reading, and which of them to believe. */
  private read(p: readonly number[], path: boolean): void {
    let best: (typeof READINGS)[number] = this.reading;
    let least = Infinity;
    let now = 0;
    for (const r of READINGS) {
      const x = p[0] === this.left[0] ? 0 : p[0]! - this.from[r]![0];
      const z = p[2] === this.left[2] ? 0 : p[2]! - this.from[r]![2];
      const last = this.last[r]!;
      const off = sq(x - last[0], z - last[1]);
      last[0] = x;
      last[1] = z;
      if (r === this.reading) now = off;
      if (off < least) {
        least = off;
        best = r;
      }
    }
    if (path) this.reading = OWN;
    else if (now > STEP_NOISE && least < CLEARLY * now) this.reading = best;
  }

  /** Along one coordinate it goes on from where it stands, and belongs there. */
  private takes(p: number[], k: number, by: number): void {
    this.off[k] = 0;
    this.home[k] = this.wrote[k] = this.left[k] = p[k] = this.left[k]! + by;
  }

  /** Its home is at `at`, the push on top. */
  private belongs(p: number[], at: readonly number[]): void {
    for (let k = 0; k < 3; k += 1) {
      this.home[k] = this.wrote[k] = at[k]!;
      this.left[k] = p[k] = this.home[k]! + this.off[k]!;
    }
  }

  private walk(x: number, z: number): void {
    this.stepX += x;
    this.stepZ += z;
    this.walkedX += x;
    this.walkedZ += z;
    this.written = true;
  }

  private still(): void {
    for (const l of this.last) l[0] = l[1] = 0;
  }

  private put(p: number[]): void {
    for (let k = 0; k < 3; k += 1) this.left[k] = p[k] = this.home[k]! + this.off[k]!;
  }
}

const sq = (x: number, z: number): number => x * x + z * z;
