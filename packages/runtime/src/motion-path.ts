/**
 * What a matching motion looks for in its clips: where an object is on the
 * ground, how it moves and where it will be in the next second, and what the
 * character does (it walks, it is in the air, it holds on to something).
 *
 * A player controller tells what it is after (the velocity and the facing it
 * steers to, and how fast it gets there), so its path ahead is the one it will
 * take while the input stays as it is. Any other object is only watched: it
 * goes on as it has moved, and a turn it is in runs out.
 */
import type { ControllerStance } from '@thirdlight/project-model';

import { angleDelta, approach2, speedsUp, type Steering } from './character-moves';
import type { ParkourWay } from './character-parkour';
import type { PathPoint } from './path-point';
import type { CharacterParkourState } from './ports';

/** What a character does with its hands. */
export interface HandsDo extends Omit<CharacterParkourState, 'object'> {
  /** The way of the move it makes (null: it only holds on). */
  readonly way: ParkourWay | null;
}

/** What a character does in a step, besides going its way. */
export interface Doing {
  /** Something carries it (an object of which nobody knows better: always). */
  readonly grounded: boolean;
  /** How fast it rises (m/s). */
  readonly vy: number;
  readonly stance: ControllerStance;
  /** Null: nothing. */
  readonly hands: HandsDo | null;
}

/** It goes about on its feet. */
export const ON_FOOT: Doing = Object.freeze({ grounded: true, vy: 0, stance: 'stand', hands: null });

/** Steps a second a steered path is worked out in. */
const RATE = 30;
/** How soon a watched object's speed and turn are believed (seconds), and how long its turn goes on. */
const WATCHED = 0.1;
const TURN_LASTS = 0.25;
/** An object further from its last place than it could have moved was put there (metres a second). */
const PLACED_AT = 60;

export class MotionPath {
  /** The place on the ground, the facing, and the ground velocity (metres, radians, seconds). */
  readonly now: PathPoint = { x: 0, y: 0, z: 0, yaw: 0 };
  vx = 0;
  vz = 0;
  /** How it went in the last step, without what it stands on. */
  readonly went = { x: 0, z: 0, yaw: 0 };
  does: Doing = ON_FOOT;
  /** Metres of the world in one of the model's units. */
  scale = 1;
  /** It was put somewhere else since the last step (or this is its first). */
  placed = true;
  /** It has been seen since the start. */
  seen = false;
  private turning = 0;
  private steering: Steering | null = null;

  /** What the object stands on has moved it by (x, z): that is no way it went. */
  carry(x: number, z: number): void {
    this.now.x += x;
    this.now.z += z;
  }

  /** One step on: where the object is now, and what steers it (null: it is only watched). */
  move(x: number, z: number, yaw: number, scale: number, steering: Steering | null, dt: number): void {
    const last = this.now;
    const [dx, dz] = [x - last.x, z - last.z];
    this.placed = !this.seen || Math.hypot(dx, dz) > PLACED_AT * dt;
    this.went.x = this.placed ? 0 : dx;
    this.went.z = this.placed ? 0 : dz;
    this.went.yaw = this.placed ? 0 : angleDelta(last.yaw, yaw);
    if (this.placed) {
      this.vx = 0;
      this.vz = 0;
      this.turning = 0;
    } else {
      // Settles over a few steps.
      const k = Math.min(1, dt / WATCHED);
      this.vx += (dx / dt - this.vx) * k;
      this.vz += (dz / dt - this.vz) * k;
      this.turning += (this.went.yaw / dt - this.turning) * k;
    }
    // A steered object's velocity is known.
    if (steering !== null) {
      this.vx = steering.vx;
      this.vz = steering.vz;
    }
    last.x = x;
    last.z = z;
    last.yaw = yaw;
    this.scale = scale;
    this.steering = steering;
    this.seen = true;
  }

  /** What it wants to do, as numbers that jump when the steering does (null: watched, it gives no warning). */
  wants(): readonly [x: number, z: number, yaw: number] | null {
    const s = this.steering;
    return s === null ? null : [s.toX, s.toZ, this.now.yaw + (s.turn ?? 0)];
  }

  /** How far it will have turned after `t` seconds. */
  private turned(t: number): number {
    const s = this.steering;
    if (s === null || s.turn === null) return this.turning * TURN_LASTS * (1 - Math.exp(-t / TURN_LASTS));
    return Math.sign(s.turn) * Math.min(Math.abs(s.turn), s.turnSpeed * t);
  }

  /** Where it will be after each of `seconds` (in rising order). */
  ahead(seconds: readonly number[], out: PathPoint[]): void {
    const s = this.steering;
    let { x, z } = this.now;
    let [vx, vz] = [this.vx, this.vz];
    let time = 0;
    seconds.forEach((t, i) => {
      const turned = this.turned(t);
      const yaw = this.now.yaw + turned;
      if (s === null) {
        // The way goes round with the turn: along the mean of its headings.
        const [c, k] = [Math.cos(turned / 2), Math.sin(turned / 2)];
        out[i] = { x: x + (vx * c + vz * k) * t, y: 0, z: z + (vz * c - vx * k) * t, yaw };
        return;
      }
      while (time < t - 1e-9) {
        const dt = Math.min(1 / RATE, t - time);
        const rate = speedsUp(vx, vz, s.toX, s.toZ) ? s.acceleration : s.deceleration;
        const [ux, uz] = approach2(vx, vz, s.toX, s.toZ, rate * dt);
        x += ((vx + ux) / 2) * dt;
        z += ((vz + uz) / 2) * dt;
        [vx, vz] = [ux, uz];
        time += dt;
      }
      out[i] = { x, y: 0, z, yaw };
    });
  }
}
