/**
 * The way between where somebody belongs and where they were pushed to, so
 * that they find back. Nobody is pushed through a wall, so going back the way
 * they came always works, round every corner they were pushed round, without
 * knowing anything about the level. Where they belong may move on meanwhile (a
 * patrol walks its way): that end of the trail is remembered as well. A circle
 * is left out, at either end.
 *
 * Positions are on the ground (x, z), in the frame of whoever keeps them.
 */

/** m: a point is kept each time an end has come this far. */
const GAP = 0.6;
/** m: a point this near has been reached. */
const REACHED = 0.15;
/** So many points are a way nobody remembers. */
const LONGEST = 100;

export class Trail {
  /** From where they belong outward, two numbers a point. */
  private readonly points: number[] = [];
  /** Where they belonged when that was looked at last. */
  private startX = 0;
  private startZ = 0;

  clear(): void {
    this.points.length = 0;
  }

  /** Whether it says anything: they are further away than a few steps. */
  get known(): boolean {
    return this.points.length > 0;
  }

  /** They are at (x, z) now and belong at (homeX, homeZ). */
  note(x: number, z: number, homeX: number, homeZ: number): void {
    const { points } = this;
    if (points.length > 2 * LONGEST || near(x - homeX, z - homeZ, GAP)) this.clear();
    if (points.length === 0) {
      this.startX = homeX;
      this.startZ = homeZ;
      if (!near(x - homeX, z - homeZ, GAP)) points.push(x, z);
      return;
    }
    if (!near(homeX - this.startX, homeZ - this.startZ, GAP)) this.goesOn(homeX, homeZ);
    // Near a place they passed before: from there on they went in a circle.
    const passed = this.pointNear(x, z);
    if (passed < 0) points.push(x, z);
    else points.length = passed + 2;
  }

  /** Where they belong has moved to (x, z). */
  private goesOn(x: number, z: number): void {
    const passed = this.pointNear(x, z);
    if (passed < 0) this.points.unshift(this.startX, this.startZ);
    else this.points.splice(0, passed);
    this.startX = x;
    this.startZ = z;
  }

  /** The first point (its place in the list) near (x, z), or −1. */
  private pointNear(x: number, z: number): number {
    const { points } = this;
    for (let i = 0; i < points.length; i += 2) if (near(x - points[i]!, z - points[i + 1]!, GAP)) return i;
    return -1;
  }

  /** Where they go next from (x, z) on their way back, into `out`. */
  next(x: number, z: number, homeX: number, homeZ: number, out: { x: number; z: number }): void {
    const { points } = this;
    while (points.length > 0 && near(x - points[points.length - 2]!, z - points[points.length - 1]!, REACHED)) points.length -= 2;
    out.x = points.length > 0 ? points[points.length - 2]! : homeX;
    out.z = points.length > 0 ? points[points.length - 1]! : homeZ;
  }

  /** Whether the way back from (x, z) comes past there again: they set out straight from its end, and it is no other way than that. */
  leadsBack(x: number, z: number, homeX: number, homeZ: number): boolean {
    const { points } = this;
    let i = points.length - 2;
    while (i >= 0 && near(x - points[i]!, z - points[i + 1]!, GAP)) i -= 2;
    for (; i >= 0; i -= 2) {
      const [ax, az] = [points[i]!, points[i + 1]!];
      const [bx, bz] = i > 0 ? [points[i - 2]!, points[i - 1]!] : [homeX, homeZ];
      const long = (bx - ax) * (bx - ax) + (bz - az) * (bz - az);
      const t = long > 0 ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / long)) : 0;
      if (near(x - ax - t * (bx - ax), z - az - t * (bz - az), GAP / 2)) return true;
    }
    return false;
  }

  /** m: how far the way back is from (x, z). */
  length(x: number, z: number, homeX: number, homeZ: number): number {
    let far = 0;
    for (let i = this.points.length - 2; i >= 0; i -= 2) {
      far += Math.hypot(x - this.points[i]!, z - this.points[i + 1]!);
      x = this.points[i]!;
      z = this.points[i + 1]!;
    }
    return far + Math.hypot(x - homeX, z - homeZ);
  }
}

const near = (dx: number, dz: number, far: number): boolean => dx * dx + dz * dz < far * far;
