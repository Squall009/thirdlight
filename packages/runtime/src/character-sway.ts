/**
 * How somebody who is pushed moves with it above their feet: they lean the
 * way they are pushed and come upright again, swinging back a little; what
 * brushes past a shoulder turns them after it; and a longer way back they walk
 * facing it.
 *
 * It is drawn, not simulated: the object's transform stays upright, so rays,
 * scripts and the physics world do not see it. It is worked out in the step
 * all the same, so that a slow page and a fast one draw the same swing.
 *
 * Lean and turn are damped springs. How far a push tips somebody follows from
 * their height, as for anything that balances on its feet: the small are
 * tipped further by the same speed and are upright again sooner.
 */
import { quatMultiply, type Quat } from '@thirdlight/shared';

import { rotateInto } from './geometry3';
import type { TransformState } from './types-simulation';

/** m/s²: what brings somebody upright again. */
const GRAVITY = 9.81;
/** How far a push tips them, for each part of the speed they would fall over with (√(gravity × height)). */
const LEAN = 0.5;
/** rad: they never lean further. */
const MOST_LEAN = (32 * Math.PI) / 180;
/** How quickly they swing (times √(gravity / height), rad/s), and how much of the swing is left after a quarter of it. */
const SWING = 4.2;
const DAMPING = 0.45;
/** rad for each m/s of what brushes past, and the most of it. */
const TWIST = 0.11;
const MOST_TWIST = (35 * Math.PI) / 180;
/** rad/s: how quickly they turn to face their way (without swinging past it). */
const FACE = 9;
/** rad, rad/s: less than this is standing upright. */
const UPRIGHT = 5e-4;

/** A lean toward +X and +Z and a turn about +Y (rad, world). */
interface Tilt {
  x: number;
  z: number;
  turn: number;
}

const tilt = (): Tilt => ({ x: 0, z: 0, turn: 0 });
const isUpright = (t: Tilt): boolean => t.x === 0 && t.z === 0 && t.turn === 0;

export class Sway {
  /** Now, and a step before. */
  private readonly now = tilt();
  private readonly was = tilt();
  private leanX = 0;
  private leanZ = 0;
  private twist = 0;
  private face = 0;
  private speedX = 0;
  private speedZ = 0;
  private speedT = 0;
  private speedF = 0;
  /** rad for each m/s it is pushed. */
  private readonly gain: number;
  private readonly rate: number;
  /** What `drawn` answers: now, and a step before. */
  private readonly shown: [TransformState | null, TransformState | null] = [null, null];

  /** `height` (m) of the one who sways, and how much of it shows (1: all; 0: they stay upright). */
  constructor(height: number, private readonly amount: number) {
    this.gain = (LEAN * amount) / Math.sqrt(GRAVITY * height);
    this.rate = Math.min(20, Math.max(4, SWING * Math.sqrt(GRAVITY / height)));
  }

  /** Whether they are upright, in this step and the one before. */
  get still(): boolean {
    return isUpright(this.now) && isUpright(this.was);
  }

  /** rad to the left of the way they stand: how far they have turned to face their way. */
  get faces(): number {
    return this.face;
  }

  reset(): void {
    this.leanX = this.leanZ = this.twist = this.face = 0;
    this.speedX = this.speedZ = this.speedT = this.speedF = 0;
    Object.assign(this.now, tilt());
    Object.assign(this.was, tilt());
  }

  /** Nothing moves in this step. */
  hold(): void {
    Object.assign(this.was, this.now);
  }

  /**
   * A step of `dt` seconds: pushed at (pushX, pushZ) m/s, something going past
   * at `past` m/s (positive: it turns them to the left), and facing `face`
   * radians to the left of the way they stand.
   */
  step(dt: number, pushX: number, pushZ: number, past: number, face: number): void {
    const { rate, was, now } = this;
    was.x = now.x;
    was.z = now.z;
    was.turn = now.turn;
    if (pushX === 0 && pushZ === 0 && past === 0 && face === 0 && isUpright(now)) return;
    let toX = pushX * this.gain;
    let toZ = pushZ * this.gain;
    const far = Math.hypot(toX, toZ);
    if (far > MOST_LEAN) {
      toX *= MOST_LEAN / far;
      toZ *= MOST_LEAN / far;
    }
    const toTwist = Math.max(-MOST_TWIST, Math.min(MOST_TWIST, past * TWIST * this.amount));
    const drag = 2 * DAMPING * rate;
    this.speedX += (rate * rate * (toX - this.leanX) - drag * this.speedX) * dt;
    this.speedZ += (rate * rate * (toZ - this.leanZ) - drag * this.speedZ) * dt;
    this.speedT += (rate * rate * (toTwist - this.twist) - drag * this.speedT) * dt;
    this.speedF += (FACE * FACE * (face - this.face) - 2 * FACE * this.speedF) * dt;
    this.leanX += this.speedX * dt;
    this.leanZ += this.speedZ * dt;
    this.twist += this.speedT * dt;
    this.face += this.speedF * dt;
    const quiet = Math.max(...[this.leanX, this.leanZ, this.twist, this.face, this.speedX, this.speedZ, this.speedT, this.speedF].map(Math.abs)) < UPRIGHT;
    if (quiet && toX === 0 && toZ === 0 && toTwist === 0 && face === 0) {
      this.leanX = this.leanZ = this.twist = this.face = 0;
      this.speedX = this.speedZ = this.speedT = this.speedF = 0;
    }
    now.x = this.leanX;
    now.z = this.leanZ;
    now.turn = this.twist + this.face;
  }

  /** How `t` is drawn (`draw`): `t` itself while they are upright, else a transform that the next answer uses again. */
  drawn(t: TransformState, before: boolean, feet: readonly number[], up: readonly number[] | null): TransformState {
    if (this.still) return t;
    return this.draw(t, before, feet, up, (this.shown[before ? 1 : 0] ??= { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }));
  }

  /**
   * How `t` (an upright object's transform, in its parent's frame) is drawn
   * leaning, now or a step before, into `out`: turned about its feet, which
   * are at `feet` in its own frame. `up`: the rotation of its parent in the
   * world (null: it has none).
   */
  draw(t: TransformState, before: boolean, feet: readonly number[], up: readonly number[] | null, out: TransformState): TransformState {
    const lean = before ? this.was : this.now;
    let q = tiltRotation(lean);
    if (up !== null) q = quatMultiply(quatMultiply([-up[0]!, -up[1]!, -up[2]!, up[3]!], q), up);
    // The feet stay where they are; everything above turns about them.
    const own = t.rotation;
    rotateInto(FOOT, own[0]!, own[1]!, own[2]!, own[3]!, feet[0]! * t.scale[0]!, feet[1]! * t.scale[1]!, feet[2]! * t.scale[2]!);
    rotateInto(MOVED, q[0], q[1], q[2], q[3], FOOT[0], FOOT[1], FOOT[2]);
    for (let k = 0; k < 3; k += 1) {
      out.position[k] = t.position[k]! + FOOT[k]! - MOVED[k]!;
      out.scale[k] = t.scale[k]!;
    }
    const r = quatMultiply(q, t.rotation);
    for (let k = 0; k < 4; k += 1) out.rotation[k] = r[k]!;
    return out;
  }
}

const FOOT: [number, number, number] = [0, 0, 0];
const MOVED: [number, number, number] = [0, 0, 0];

/** The turn about +Y, then the lean: +Y goes toward (x, z). */
function tiltRotation(t: Tilt): Quat {
  const turn: Quat = [0, Math.sin(t.turn / 2), 0, Math.cos(t.turn / 2)];
  const angle = Math.hypot(t.x, t.z);
  if (angle < 1e-9) return turn;
  const s = Math.sin(angle / 2) / angle;
  return quatMultiply([t.z * s, 0, -t.x * s, Math.cos(angle / 2)], turn);
}
