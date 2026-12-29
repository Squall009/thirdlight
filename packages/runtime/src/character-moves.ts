/**
 * What the 3D controller's movement profiles share: the move input turned
 * into a world direction, the climb input, facing, and the one controller
 * interface the module drives (each profile is its own step logic behind it).
 */
import type { ControllerStance } from '@thirdlight/project-model';

import { actionAxis, actionPhase } from './actions';

import type { ParkourWay } from './character-parkour';
import type { ControllerIntents } from './intents';
import type { CharacterMoveResult3D, CharacterParkourState, PhysicsVec3 } from './ports';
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
  /** The same whatever is in its way (absent: not known). */
  readonly wish?: readonly [number, number];
  readonly acceleration: number;
  readonly deceleration: number;
  /** How far it still turns (signed), and how fast; null: the controller does not turn it. */
  readonly turn: number | null;
  readonly turnSpeed: number;
  /** m: how far it still goes before it stops (absent: as long as it is steered like this). */
  readonly stopsIn?: number;
  /** A push gave it part of its velocity, and it has not caught itself yet. */
  readonly pushed?: boolean;
  /** The way to what keeps it from going where it would, as a unit vector (null, absent: nothing does). */
  readonly against?: readonly [number, number] | null;
}

/** m/s: what a push leaves somebody with, when that is enough to throw them off their stride. */
export const REELS = 0.4;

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
  /** Standing, crouched or lying down (or on its way there). */
  readonly stance: ControllerStance;
  /** m: how tall its capsule is now. */
  readonly height: number;
  /** The ledge, wall or obstacle it holds or passes (null: none). */
  readonly parkour: CharacterParkourState | null;
  /** The way of the move it makes there (null: it makes none). */
  readonly parkourWay: ParkourWay | null;
}

/** One player controller of the module: its controller and transform phases, a run restart, its status. */
export interface ControllerOne {
  readonly id: string;
  controllerStep(ctx: StepContext, intents: ControllerIntents): void;
  transformStep(ctx: StepContext): void;
  restart(): void;
  status(): Character3DStatus;
  /** How it is steered (null while its feet do not carry it by the input: it climbs, swims or is switched off). Apart from its status, which many read in every step. */
  steering(): Steering | null;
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

/** Turn `yaw` toward `want` by at most `turnStep` radians (null: it stays). */
export function turnToward(yaw: number, want: number | null, turnStep: number): number {
  if (want === null) return yaw;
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

/** What is left of the velocity (tx, tz) when the share `of` it (0–1) is gone that goes the way `to`, a unit vector. */
function lessWay(tx: number, tz: number, to: readonly [number, number], of = 1): [number, number] {
  const into = Math.max(0, tx * to[0] + tz * to[1]) * of;
  return [tx - to[0] * into, tz - to[1] * into];
}

/** The way to the wall the last move ran into, as a unit vector (null: it ran into none). */
export function wallOf(last: CharacterMoveResult3D | undefined): readonly [number, number] | null {
  if (last === undefined || !last.contacts.wall) return null;
  const x = last.requested.x - last.applied.x;
  const z = last.requested.z - last.applied.z;
  const n = Math.hypot(x, z);
  return n < 1e-7 ? null : [x / n, z / n];
}

/** What is left of the velocity (tx, tz) beside a wall that way (all of it without one). */
export const besideWall = (tx: number, tz: number, wall: readonly [number, number] | null): [number, number] => (wall === null ? [tx, tz] : lessWay(tx, tz, wall));

/** The steering of somebody whom others kept from going (x, z) metres a second of it: as much of what it is after is in vain. */
export function heldBack(s: Steering, x: number, z: number): Steering {
  const n = Math.hypot(x, z);
  if (n < 1e-7) return s;
  const to = [x / n, z / n] as const;
  const into = s.vx * to[0] + s.vz * to[1];
  if (into < 1e-3) return s;
  const of = Math.min(1, n / into);
  const [vx, vz] = lessWay(s.vx, s.vz, to, of);
  const [toX, toZ] = lessWay(s.toX, s.toZ, to, of);
  return { ...s, vx, vz, toX, toZ, against: to };
}

/**
 * The yaw a controller turns its character to: where the view looks while the
 * live camera follows it (`faceView`, moving or not), else the way it is
 * pushed (`faceMovement`; `ux`, `uz`: that direction, `push`: how hard). Null:
 * it keeps its facing.
 */
export function facingWanted(ctx: StepContext, charId: string, s: { readonly faceView: boolean; readonly faceMovement: boolean }, ux: number, uz: number, push: number): number | null {
  const look = s.faceView ? ctx.viewFacing?.(charId) : undefined;
  if (look !== undefined) return look;
  return s.faceMovement && push > 1e-3 ? Math.atan2(ux, uz) : null;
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
export function moveOf(ctx: StepContext, intents: ControllerIntents, names: { readonly move: string; readonly run: string }, moveFrame: 'view' | 'world'): { dx: number; dz: number; run: boolean; inputX: number; inputY: number } {
  const cm = intents.characterMove;
  if (cm !== undefined && cm !== null) return { dx: cm.x, dz: cm.z, run: cm.run, inputX: cm.x, inputY: -cm.z };
  const [ax, ay] = actionAxis(ctx.action, names.move);
  const mx = intents.move ?? ax;
  const my = intents.move !== null ? (intents.moveY ?? 0) : ay;
  const camYaw = moveFrame === 'view' && typeof ctx.cameraYaw === 'number' && Number.isFinite(ctx.cameraYaw) ? ctx.cameraYaw : 0;
  const c = Math.cos(camYaw);
  const s = Math.sin(camYaw);
  const r = ctx.action.actions?.[names.run]?.p;
  // right = (cos, 0, −sin), forward = (−sin, 0, −cos): at yaw 0, x → +X and y → −Z.
  return { dx: mx * c - my * s, dz: -mx * s - my * c, run: r === 'pressed' || r === 'held', inputX: mx, inputY: my };
}

/**
 * Whether the run is on where a press of the run input switches it
 * (`runToggle`): another press ends it, and so does letting go of the move
 * input, so nobody sets off running after a stop. A press before the move
 * counts for as long as it is held. A script's move says by itself whether it
 * runs, and ends what was switched on.
 */
export class RunSwitch {
  private on = false;

  constructor(private readonly toggle: boolean) {}

  /** One step's move: whether it runs. */
  step(ctx: StepContext, intents: ControllerIntents, name: string, move: { readonly run: boolean; readonly inputX: number; readonly inputY: number }): boolean {
    if (!this.toggle || (intents.characterMove !== undefined && intents.characterMove !== null)) {
      this.on = false;
      return move.run;
    }
    if (actionPhase(ctx.action, name) === 'pressed') this.on = !this.on;
    if (!move.run && move.inputX === 0 && move.inputY === 0) this.on = false;
    return this.on;
  }

  stop(): void {
    this.on = false;
  }
}

/** Whether a character lets go of what it holds: its let-go action (null: it has none) pressed this step, or a script's `ctx.character.letGo`. */
export function letsGo(ctx: StepContext, intents: ControllerIntents, action: string | null): boolean {
  if (intents.letGo === true) return true;
  return action !== null && intents.inputHeld !== true && actionPhase(ctx.action, action) === 'pressed';
}

/** The climb input — the climb action's value (or y), else the move action's y (a script's control_move: its y). */
export function climbInputOf(ctx: StepContext, intents: ControllerIntents, move: string, climbAction: string | null): number {
  // A cutscene's hold (or a walk) keeps the player's climb input from the character too.
  if (intents.inputHeld === true) return 0;
  if (climbAction === null) return intents.move !== null ? (intents.moveY ?? 0) : actionAxis(ctx.action, move)[1];
  const a = ctx.action.actions?.[climbAction];
  return a === undefined ? 0 : (a.y ?? a.v);
}
