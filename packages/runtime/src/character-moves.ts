/**
 * What the 3D controller's movement profiles share: the move input turned
 * into a world direction, the climb input, facing, and the one controller
 * interface the module drives (each profile is its own step logic behind it).
 */
import type { ControllerStance } from '@thirdlight/project-model';

import { actionAxis } from './actions';

import type { ControllerIntents } from './intents';
import type { CharacterMoveResult3D, PhysicsVec3 } from './ports';
import type { StepContext } from './types';

/**
 * Where a controller is taking its character and how fast it gets there
 * (metres, radians, seconds): what follows from the input as it is now. A
 * matching motion reads the way ahead from it.
 */
export interface Steering {
  /** Its velocity over the ground. */
  readonly vx: number;
  readonly vz: number;
  /** The velocity it is after (none of it into a wall it pushes against). */
  readonly toX: number;
  readonly toZ: number;
  readonly acceleration: number;
  readonly deceleration: number;
  /** How far it still turns (signed), and how fast; null: the controller does not turn it. */
  readonly turn: number | null;
  readonly turnSpeed: number;
}

/** What the controller reports about itself (the runtime's `characterState` reads it). */
export interface Character3DStatus {
  readonly enabled: boolean;
  readonly climbing: boolean;
  /** The climb volume it holds on to (null: none). */
  readonly climbVolume: string | null;
  /** It swims (in a fluid deep enough). */
  readonly swimming: boolean;
  /** Radians about +Y, 0 facing +Z. */
  readonly yaw: number;
  /** Null while its feet do not carry it by the input: it climbs, swims or is switched off. */
  readonly steering: Steering | null;
  /** Standing, crouched or lying down (or on its way there). */
  readonly stance: ControllerStance;
  /** m: how tall its capsule is now. */
  readonly height: number;
}

/** One player controller of the module: its controller and transform phases, a run restart, its status. */
export interface ControllerOne {
  readonly id: string;
  controllerStep(ctx: StepContext, intents: ControllerIntents): void;
  transformStep(ctx: StepContext): void;
  restart(): void;
  status(): Character3DStatus;
}

const TAU = Math.PI * 2;

/** How far the climb input must be pushed to take hold of a climb volume (a stick's resting drift or a mostly sideways push does not grab). */
export const CLIMB_GRAB_INPUT = 0.5;

/** The shortest signed angle from `a` to `b` (radians, in (−π, π]). */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d <= -Math.PI) d += TAU;
  return d;
}

/** The yaw (about +Y) of an upright rotation quaternion [x, y, z, w]. */
export function yawOf(q: readonly number[]): number {
  const y = q[1] ?? 0;
  const w = q[3] ?? 1;
  return 2 * Math.atan2(y, w);
}

/** Turn `yaw` toward the direction (ux, uz) by at most `turnStep` radians. */
export function turnToward(yaw: number, ux: number, uz: number, turnStep: number): number {
  const want = Math.atan2(ux, uz);
  const d = angleDelta(yaw, want);
  return angleDelta(0, Math.abs(d) <= turnStep ? want : yaw + Math.sign(d) * turnStep);
}

/** Move the velocity (vx, vz) toward (tx, tz) by at most `most` (never past it). */
export function approach2(vx: number, vz: number, tx: number, tz: number, most: number): [number, number] {
  const dx = tx - vx;
  const dz = tz - vz;
  const d = Math.hypot(dx, dz);
  if (d <= most || d === 0) return [tx, tz];
  return [vx + (dx / d) * most, vz + (dz / d) * most];
}

/** Whether a velocity on its way to (tx, tz) speeds up along the way it goes (else it brakes or turns, at the deceleration). */
export function speedsUp(vx: number, vz: number, tx: number, tz: number): boolean {
  const speed = Math.hypot(tx, tz);
  return speed > 1e-9 && vx * tx + vz * tz >= 0 && speed >= Math.hypot(vx, vz);
}

/** Two contacts are of one wall when they face within this cosine of each other (about 8°: a round one turns with every step). */
const SAME_WALL = 0.99;
/** A wall counts for this long after the last step that ran into it (s): one slides along it now and then a hair off it. */
const WALL_HELD_S = 0.1;

/** The walls a character pushes against: which way it can go beside them. */
export class HeldWalls {
  private readonly walls: { x: number; z: number; left: number }[] = [];
  private readonly steps: number;

  constructor(hz: number) {
    this.steps = Math.ceil(WALL_HELD_S * hz);
  }

  /** The last move ended (`last`: its result). */
  met(last: CharacterMoveResult3D): void {
    for (let i = this.walls.length - 1; i >= 0; i -= 1) if ((this.walls[i]!.left -= 1) <= 0) this.walls.splice(i, 1);
    for (const n of last.walls ?? []) {
      const h = Math.hypot(n.x, n.z);
      const [x, z] = [n.x / h, n.z / h];
      const same = this.walls.find((w) => w.x * x + w.z * z > SAME_WALL);
      if (same === undefined) this.walls.push({ x, z, left: this.steps });
      else [same.x, same.z, same.left] = [x, z, this.steps];
    }
  }

  clear(): void {
    this.walls.length = 0;
  }

  /** What is left of the velocity (x, z) along them: none of it into one, and nothing in a corner that it goes into. */
  beside(x: number, z: number): [number, number] {
    const into = (w: { x: number; z: number }): number => Math.min(0, x * w.x + z * w.z);
    for (const w of this.walls) {
      const d = into(w);
      x -= w.x * d;
      z -= w.z * d;
    }
    return this.walls.some((w) => into(w) < -1e-6) ? [0, 0] : [x, z];
  }
}

/** Write the facing `yaw` into the character's committed rotation (about +Y only). */
export function writeFacing(ctx: StepContext, charId: string, yaw: number): void {
  const t = ctx.state.curr.get(charId);
  if (t === undefined) return;
  const qy = Math.sin(yaw / 2);
  const qw = Math.cos(yaw / 2);
  if (t.rotation[0] !== 0 || t.rotation[1] !== qy || t.rotation[2] !== 0 || t.rotation[3] !== qw) {
    t.rotation[0] = 0;
    t.rotation[1] = qy;
    t.rotation[2] = 0;
    t.rotation[3] = qw;
  }
}

/** The character's committed origin (the origin of the world before its first step). */
export function originOf(ctx: StepContext, charId: string): PhysicsVec3 {
  const t = ctx.state.curr.get(charId);
  return t !== undefined ? { x: t.position[0], y: t.position[1], z: t.position[2] } : { x: 0, y: 0, z: 0 };
}

/**
 * The step's move as a world direction (x, z; length up to 1 for a full push)
 * and whether it runs: a script's `character_move` direction, else the move
 * input (a `control_move` intent, else the move action) turned by the live
 * camera's yaw when the move frame is `view`, else along the world axes.
 */
export function moveOf(ctx: StepContext, intents: ControllerIntents, names: { readonly move: string; readonly run: string }, moveFrame: 'view' | 'world'): { dx: number; dz: number; run: boolean; inputX: number } {
  const cm = intents.characterMove;
  if (cm !== undefined && cm !== null) return { dx: cm.x, dz: cm.z, run: cm.run, inputX: cm.x };
  const [ax, ay] = actionAxis(ctx.action, names.move);
  const mx = intents.move ?? ax;
  const my = intents.move !== null ? (intents.moveY ?? 0) : ay;
  const camYaw = moveFrame === 'view' && typeof ctx.cameraYaw === 'number' && Number.isFinite(ctx.cameraYaw) ? ctx.cameraYaw : 0;
  const c = Math.cos(camYaw);
  const s = Math.sin(camYaw);
  const r = ctx.action.actions?.[names.run]?.p;
  // right = (cos, 0, −sin), forward = (−sin, 0, −cos): at yaw 0, x → +X and y → −Z.
  return { dx: mx * c - my * s, dz: -mx * s - my * c, run: r === 'pressed' || r === 'held', inputX: mx };
}

/** The climb input — the climb action's value (or y), else the move action's y (a script's control_move: its y). */
export function climbInputOf(ctx: StepContext, intents: ControllerIntents, move: string, climbAction: string | null): number {
  // A cutscene's hold (or a walk) keeps the player's climb input from the character too.
  if (intents.inputHeld === true) return 0;
  if (climbAction === null) return intents.move !== null ? (intents.moveY ?? 0) : actionAxis(ctx.action, move)[1];
  const a = ctx.action.actions?.[climbAction];
  return a === undefined ? 0 : (a.y ?? a.v);
}
