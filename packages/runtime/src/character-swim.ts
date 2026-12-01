/**
 * The 3D controller's swim state, the same free or locked to a plane: a
 * character swims while the fluid over its feet (`ctx.water`, its surface
 * with the waves) stands at its controller's `swimDepth` share of its
 * height, and walks again once it stands under that share less
 * {@link SWIM_LEAVE_SHARE} (and under its float share less the same), so it
 * does not switch at the line. Swimming there is no gravity: it moves at its
 * swim speed where the move input points, carried along by the fluid's flow,
 * and floats toward the height where its `swimFloat` share is under the
 * surface; the jump held lifts it at its swim speed up to that height, the
 * climb action (when the controller names one) pushed down takes it under.
 * Against a bank it climbs out (the controller's ledge climb, onto a top up to
 * `swimClimbOut` over the surface). Every value is the step's, so a run
 * replays alike.
 */
import type { ControllerSwimSettings } from '@thirdlight/project-model';
import { WATER_FOOT_LIFT_M } from './runtime-water';
import type { StepContext } from './types';

/** The share of its height under its swim and float shares at which a swimmer walks again. */
export const SWIM_LEAVE_SHARE = 0.1;

/**
 * How fast a swimmer's velocity turns to what it wants: the share of the difference left after a second is e^−6, so
 * it reaches its swim speed in about half a second and a fall into the water is stopped within about as long.
 */
export const SWIM_RESPONSE_HZ = 6;

/** How fast a swimmer rises or sinks toward its floating height, per metre off it (m/s per m). */
export const SWIM_FLOAT_RATE = 4;

/** What a swimmer wants this step: its velocity (m/s), and the fluid's surface over it. */
export interface SwimMove {
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  /** The surface over it with the waves (world metres). */
  readonly surfaceY: number;
}

/** One controller's swim state. */
export class CharacterSwim {
  swimming = false;
  /** The share of the difference a step takes away. */
  private readonly share: number;

  constructor(
    private readonly s: ControllerSwimSettings,
    /** The capsule's height (m). */
    private readonly height: number,
    /** From its origin down to its feet (m). */
    private readonly feetBelowOrigin: number,
    dt: number,
  ) {
    this.share = 1 - Math.exp(-SWIM_RESPONSE_HZ * dt);
  }

  /**
   * The step's swim, or null where it does not swim: `o` its origin, (`dx`, `dz`) the move input as a world direction
   * (length up to 1), `up` the jump held, `dive` the climb action's push (−1 … 1; 0 without one), `v` its velocity.
   */
  step(ctx: StepContext, o: { x: number; y: number; z: number }, dx: number, dz: number, up: boolean, dive: number, v: { vx: number; vy: number; vz: number }): SwimMove | null {
    const feetY = o.y - this.feetBelowOrigin;
    const w = ctx.water?.at(o.x, feetY + WATER_FOOT_LIFT_M, o.z) ?? null;
    const h = this.height;
    if (!this.swimming && w !== null && w.depth >= this.s.swimDepth * h) this.swimming = true;
    else if (this.swimming && (w === null || w.depth < (Math.min(this.s.swimDepth, this.s.swimFloat) - SWIM_LEAVE_SHARE) * h)) this.swimming = false;
    if (!this.swimming || w === null) return null;
    const speed = this.s.swimSpeed;
    const len = Math.hypot(dx, dz);
    const k = len > 1 ? 1 / len : 1;
    // Where the float share is under the surface: rise or sink toward it, faster with jump held below it.
    const err = w.surfaceY - this.s.swimFloat * h - feetY;
    let ty = Math.max(-speed, Math.min(speed, err * SWIM_FLOAT_RATE));
    if (up && err > 0) ty = speed;
    if (dive < 0) ty = dive * speed;
    return {
      vx: v.vx + (dx * k * speed + w.flow[0] - v.vx) * this.share,
      vy: v.vy + (ty - v.vy) * this.share,
      vz: v.vz + (dz * k * speed + w.flow[2] - v.vz) * this.share,
      surfaceY: w.surfaceY,
    };
  }
}
