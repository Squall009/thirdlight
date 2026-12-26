/**
 * Whether loose bodies (crates, barrels) press somebody against a wall: they
 * cannot get out of the way then, and are as firm as the wall is.
 */
import type { Footing } from './footing';

export class Pinned {
  /** They were, in the last step. */
  before = false;
  private now = false;
  /** The way they are pressed in this step (world, any length). */
  private x = 0;
  private z = 0;

  reset(): void {
    this.before = false;
    this.clear();
  }

  /** A body presses them along (x, z). */
  press(x: number, z: number): void {
    this.x += x;
    this.z += z;
  }

  /** They went as far as the world let them: whether that was a wall in the way they are pressed. */
  met(footing: Footing): void {
    this.now ||= footing.heldAcross(this.x, this.z);
  }

  endStep(): void {
    this.before = this.now;
    this.clear();
  }

  private clear(): void {
    this.now = false;
    this.x = this.z = 0;
  }
}
