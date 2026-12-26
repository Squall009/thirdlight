/**
 * How somebody's legs carry them, and what the loose bodies (crates, barrels)
 * in their way take of that. Who walks into one is as slow as it is from then
 * on, and wins their pace back as hard as somebody can push: a light one goes
 * along with them, a heavy one stops them.
 *
 * Speeds are the world's, in m/s along the ground.
 */
import { pushForceOf } from '@thirdlight/project-model';

export class Legs {
  /** How they carry them with nothing before them: their own way and their way back. */
  x = 0;
  z = 0;
  /** What of that is taken from them. */
  lessX = 0;
  lessZ = 0;

  /** They stand. */
  reset(): void {
    this.x = this.z = this.lessX = this.lessZ = 0;
  }

  /** Whether anything is taken from them. */
  get held(): boolean {
    return this.lessX !== 0 || this.lessZ !== 0;
  }

  /** They go (x, z) in this step. When they turned, no more is taken than what they do that way now. */
  carry(x: number, z: number): void {
    this.x = x;
    this.z = z;
    const less = Math.hypot(this.lessX, this.lessZ);
    if (less > 0) this.keeps(Math.min(1, Math.max(0, x * this.lessX + z * this.lessZ) / (less * less)));
  }

  /** A body changes their speed by `by` along the unit vector (nx, nz): how much of that their legs take, and win back later. */
  takes(nx: number, nz: number, by: number): number {
    // They carry them against that; or along with it, slower than they could for something else before them.
    const against = (this.lessX - this.x) * nx + (this.lessZ - this.z) * nz;
    const takes = Math.min(by, against > 0 ? against : Math.max(0, this.lessX * nx + this.lessZ * nz));
    this.lessX -= nx * takes;
    this.lessZ -= nz * takes;
    return takes;
  }

  /** They lose their feet: nothing of their pace is left. */
  trip(): void {
    this.lessX = this.x;
    this.lessZ = this.z;
  }

  /** A step of `dt` s is over: they win their pace back (`gravityY`: m/s², what gives their feet a hold). */
  recover(dt: number, gravityY: number): void {
    const less = Math.hypot(this.lessX, this.lessZ);
    if (less > 0) this.keeps(Math.max(0, 1 - (pushForceOf(1, gravityY) * dt) / less));
  }

  private keeps(share: number): void {
    this.lessX *= share;
    this.lessZ *= share;
  }
}
