/**
 * What the animators of somebody who can be bumped into are told: how fast
 * they go over the ground and which way from where they face, whether they
 * stand on it, and a bump as they feel it (from the left, from behind).
 */
import type { BodyAnimatorFeed } from './animator-system';

/** m/s: falling faster than this, somebody has lost the ground (a step down is no fall). */
const LOST_GROUND = 1.5;
/** m/s²: how quickly the pace follows. A push sets somebody going at once, and their legs would jump from standing into a run. */
const QUICKENS = 15;

/** `now` nearer to `to` by at most `most`. */
const toward = (now: number, to: number, most: number): number => now + Math.max(-most, Math.min(most, to - now));

export class BumpTold implements BodyAnimatorFeed {
  pace = 0;
  grounded = true;
  velocityX = 0;
  velocityY = 0;
  velocityZ = 0;
  landed = false;
  bumped = false;
  bumpX = 0;
  bumpZ = 0;
  /** m: how much room they still have to make for somebody. */
  room = 0;
  /** m/s: how fast they went over the ground in this step, and how much of that to their right and forward. */
  private speed = 0;
  private right = 0;
  private ahead = 0;
  /** The way this step's bumps send them (world, any length). */
  private feltX = 0;
  private feltZ = 0;
  /** The step in which `alone` was told last. */
  private aloneAt = -1;

  /** They stand on the ground, at rest. */
  reset(): void {
    this.pace = this.speed = this.right = this.ahead = this.velocityX = this.velocityY = this.velocityZ = this.feltX = this.feltZ = this.room = 0;
    this.landed = this.bumped = false;
    this.grounded = true;
    this.aloneAt = -1;
  }

  /** A new step (of `dt` s): their pace follows how they went in the last one, and as far as is known they stand and nothing happens to them. */
  next(dt: number): void {
    const most = QUICKENS * dt;
    this.pace = toward(this.pace, this.speed, most);
    this.velocityX = toward(this.velocityX, this.right, most);
    this.velocityZ = toward(this.velocityZ, this.ahead, most);
    this.speed = this.right = this.ahead = 0;
    this.landed = this.bumped = false;
  }

  /** They went at (x, z) m/s over what they stand on, facing along the unit vector (ax, az). */
  goes(x: number, z: number, ax: number, az: number): void {
    this.speed = Math.hypot(x, z);
    this.right = z * ax - x * az;
    this.ahead = x * ax + z * az;
  }

  /** Nothing happens to them, and nobody follows how they move: by step `step` (of `dt` s) their object went from `from` to `to`, falling at `falling` m/s. Who asks now and then hears what came of all the steps since. */
  alone(step: number, dt: number, from: readonly number[], to: readonly number[], falling: number): void {
    if (this.aloneAt === step) return;
    const since = this.aloneAt < 0 ? 1 : step - this.aloneAt;
    this.aloneAt = step;
    this.next(dt * since);
    // From so far away nobody sees that somebody goes sideways: they face the way they go.
    this.goes(0, Math.hypot(to[0]! - from[0]!, to[2]! - from[2]!) / dt, 0, 1);
    this.height(0, 0, falling);
  }

  /** They feel a bump that sends them along (x, z). */
  feels(x: number, z: number): void {
    this.feltX += x;
    this.feltZ += z;
  }

  /** Whether they felt one that is not told yet. */
  get felt(): boolean {
    return this.feltX !== 0 || this.feltZ !== 0;
  }

  /** All the bumps of a step are felt, by one who stands along the unit vector (ax, az). */
  bumps(ax: number, az: number): void {
    const { feltX: x, feltZ: z } = this;
    this.bumped = this.felt;
    this.feltX = this.feltZ = 0;
    if (!this.bumped) return;
    const far = Math.hypot(x, z);
    this.bumpX = (x * -az + z * ax) / far;
    this.bumpZ = (x * ax + z * az) / far;
  }

  /** Everything has moved: they are `air` metres up from a throw and rise at `rises` m/s, or fall by themselves at `falling` m/s. */
  height(air: number, rises: number, falling: number): void {
    const thrown = air > 0 || rises > 0;
    const up = thrown || falling > LOST_GROUND;
    this.velocityY = thrown ? rises : up ? -falling : 0;
    this.landed = !up && !this.grounded;
    this.grounded = !up;
  }
}
