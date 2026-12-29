/**
 * The first person rig: a view through a character's eyes. The camera brain
 * keeps one {@link FirstPersonState} per first person camera and calls in here
 * with the camera's heading, pitch and lens; everything runs in the fixed step
 * on the step's committed positions, so a replay looks the same way.
 *
 * - The eyes sit `eyeDrop` under the top of the target character's capsule as
 *   tall as it is now, so crouching and lying down lower them. A target that
 *   is no character: where it is, plus the target offset.
 * - They trail a change of the ground's height (`stepSmoothing`), so stairs
 *   read as a slope. Only the ground's: a jump, a fall and a crouch show as
 *   they are.
 * - A lean moves them to the side and tilts them, as far as walls leave room.
 * - The mouse turns them by the distance it moved, whatever the step rate; a
 *   stick turns them at a speed. Both turn less while the view is zoomed in,
 *   by as much as the picture is enlarged.
 */
import { FIRST_PERSON_PITCH_DEFAULTS, VIRTUAL_CAMERA_DEFAULTS, type LookSettings } from '@thirdlight/project-model';

import type { ActionFrame, ActionValue } from './actions';
import type { CameraWorld, VirtualCameraData } from './camera-brain';
import { clampNum, easeInOut, quatFromYawPitchRoll, wrapped, type CameraPose, type V3 } from './camera-rig';

/** A character's capsule as it is now, over its object's position (m). */
export interface EyeCapsule {
  readonly bottom: number;
  readonly top: number;
  /** It stands on something. */
  readonly grounded: boolean;
}

/** What a first person camera keeps between steps. */
export interface FirstPersonState {
  /** It knows which way to look: authored, set by a script, or taken from its target. */
  headed: boolean;
  /** Where the target's feet were at the last step (null: none yet, or it was just put there) and whether it stood. */
  feet: number | null;
  stood: boolean;
  /** How far the eyes still are from where the ground's height puts them (m, up positive). */
  trail: number;
  /** The lean a script holds (null: the lean action's), and how far the lean is on its way, −1 (left) to 1 (right). */
  leanSet: number | null;
  lean: number;
  /** The lean on screen: eased, and what the walls left of it. */
  leaned: number;
}

/** How fast a camera turns: degrees a second at full input, and degrees for 100 pixels of mouse movement (null: the pointer turns it as an input at that speed). */
export interface LookSpeeds {
  readonly rotate: number;
  readonly tilt: number;
  readonly pointer: number | null;
}

/** What a camera's look keeps between steps: how far it is on the way to the faster turn at a stick's rim (0–1). */
export interface LookState {
  readonly speeds: LookSpeeds;
  rim: number;
}

/** The camera's own values the rig turns and reads (the brain's state of it). */
export interface FirstPersonCamera extends LookState {
  readonly data: VirtualCameraData;
  /** Whose eyes it looks through (null: nobody's). */
  readonly follows: string | null;
  readonly targetOffset: V3;
  yaw: number;
  pitch: number;
  /** Its field of view now, and as authored (degrees). */
  readonly fovY: number | null;
  readonly pose: CameraPose;
}

/**
 * The farthest the eyes trail the ground (m): past it (a drop off a ledge the
 * character was snapped down) they go along at once, or they would hang over
 * the character's head or sink into its chest.
 */
const TRAIL_MAX = 0.5;
/**
 * How near a camera a view counts as at it (m): a head and its shoulders reach
 * about as far, so a blend out of someone's eyes shows the body, and lets go of
 * what is held in their view, once it has left them.
 */
const INSIDE_TARGET = 0.5;
/** How far out a stick counts as at its rim: worn ones stop short of all the way, most of all to the corners. */
const RIM = 0.92;
/** The eased lean's fastest, in full leans per lean time: the slope of the ease at its middle. */
const LEAN_PEAK_SPEED = 1.5;
/** The view a pointer movement counted in shares of it is turned into pixels with before the host has said how large it is. */
const REFERENCE_VIEW = Object.freeze({ width: 1920, height: 1080 });
const NONE: readonly string[] = Object.freeze([]);
const DEG = Math.PI / 180;

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function newFirstPerson(d: VirtualCameraData): FirstPersonState {
  return { headed: typeof d.yaw === 'number', feet: null, stood: false, trail: 0, leanSet: null, lean: 0, leaned: 0 };
}

/** The pitch limits of a first person camera and the pitch it starts with. */
export function firstPersonPitch(d: VirtualCameraData): { readonly start: number; readonly min: number; readonly max: number } {
  const F = FIRST_PERSON_PITCH_DEFAULTS;
  const min = num(d.pitchMin, F.pitchMin);
  const max = Math.max(min, num(d.pitchMax, F.pitchMax));
  return { start: clampNum(num(d.pitch, F.pitch), min, max), min, max };
}

/** A camera's look speeds as its data has them. */
export function lookSpeedsOf(d: VirtualCameraData): LookSpeeds {
  const rotate = num(d.rotateSpeed, VIRTUAL_CAMERA_DEFAULTS.rotateSpeed);
  return {
    rotate,
    tilt: num(d.tiltSpeed, rotate),
    pointer: typeof d.pointerSpeed === 'number' ? d.pointerSpeed : d.rig === 'firstPerson' ? VIRTUAL_CAMERA_DEFAULTS.pointerSpeed : null,
  };
}

/** The speeds with what a script set of them: a turn speed takes the tilt along as the camera has the two, a tilt speed is that. */
export function withLookSpeeds(d: VirtualCameraData, speeds: LookSpeeds, set: { readonly rotate?: number; readonly tilt?: number; readonly pointer?: number }): LookSpeeds {
  const own = lookSpeedsOf(d);
  const rotate = set.rotate ?? speeds.rotate;
  const along = set.rotate === undefined ? speeds.tilt : own.rotate > 0 ? (rotate * own.tilt) / own.rotate : own.tilt;
  return { rotate, tilt: set.tilt ?? along, pointer: set.pointer ?? speeds.pointer };
}

/** Whether an action's value is an amount (the pointer's movement), not a level held (a stick, keys). */
const isAmount = (a: ActionValue): boolean => a.i !== undefined;

/**
 * What the pointer's movement asks for in one step, in degrees: the pointer
 * speed for 100 pixels, whatever the step rate; without one it turns at the
 * rotate speed (a follow camera's older rule).
 */
function pointerTurn(a: ActionValue, value: number, speeds: LookSpeeds, dt: number, extent: number): number {
  if (speeds.pointer === null) return value * speeds.rotate * dt;
  // Hundreds of pixels as they are; a share of the view (percent) through the view's size.
  return (a.i === 2 ? value : (value * extent) / 10_000) * speeds.pointer;
}

/** What a push of a stick becomes, by how far it is out: the camera's curve (along both axes at once, so it keeps its direction). */
function curved(d: VirtualCameraData, out: number): number {
  const curve = num(d.lookCurve, VIRTUAL_CAMERA_DEFAULTS.lookCurve);
  return curve === 1 || out <= 0 || out >= 1 ? 1 : out ** (curve - 1);
}

/**
 * What the turn and tilt actions ask for in one step, in degrees (right and up
 * positive), as the player's settings (`by`) have them. A 2D axis on the turn
 * action turns with its x and tilts with its y, unless a tilt action is named.
 */
export function lookOf(d: VirtualCameraData, action: ActionFrame | null, dt: number, view: { readonly width: number; readonly height: number }, s: LookState, by: LookSettings | null): { turn: number; tilt: number } {
  const acts = action?.actions;
  const a = d.yawAction !== undefined && d.rig !== 'orbitPoint' ? acts?.[d.yawAction] : undefined;
  const t = d.pitchAction !== undefined ? acts?.[d.pitchAction] : a?.x !== undefined ? a : undefined;
  const { speeds } = s;
  const x = a === undefined ? 0 : num(a.x, a.v);
  const y = t === undefined ? 0 : d.pitchAction !== undefined ? t.v : num(t.y, t.v);
  // How far the stick is out: both axes of one, each by itself of two actions.
  const outX = a === undefined || isAmount(a) ? 0 : t === a ? Math.hypot(x, y) : Math.abs(x);
  const outY = t === undefined || isAmount(t) ? 0 : t === a ? outX : Math.abs(y);
  const time = num(d.rimTime, VIRTUAL_CAMERA_DEFAULTS.rimTime);
  s.rim = outX < RIM ? 0 : time > 0 ? Math.min(1, s.rim + dt / time) : 1;
  const boost = 1 + (num(d.rimBoost, VIRTUAL_CAMERA_DEFAULTS.rimBoost) - 1) * s.rim;
  let turn = 0;
  if (a !== undefined) turn = isAmount(a) ? pointerTurn(a, x, speeds, dt, view.width > 0 ? view.width : REFERENCE_VIEW.width) : x * curved(d, outX) * speeds.rotate * boost * dt;
  let tilt = 0;
  if (t !== undefined) tilt = isAmount(t) ? pointerTurn(t, y, speeds, dt, view.height > 0 ? view.height : REFERENCE_VIEW.height) : y * curved(d, outY) * speeds.tilt * dt;
  if (by !== null) {
    const forTurn = a !== undefined && isAmount(a) ? by.mouse : by.stick;
    const forTilt = t !== undefined && isAmount(t) ? by.mouse : by.stick;
    turn *= forTurn.speed;
    tilt *= forTilt.invert ? -forTilt.speed : forTilt.speed;
  }
  return { turn, tilt };
}

/**
 * Before the input: a placement (a spawn, a respawn, a script's) or a script
 * that turned the target turns the view with it, and a camera without a
 * heading of its own takes the target's. True when the target was put
 * somewhere else: the view goes there in one step.
 */
export function headFirstPerson(s: FirstPersonCamera, f: FirstPersonState, world: CameraWorld, pos: number[], rot: number[]): boolean {
  if (s.follows === null) return false;
  const moved = world.moved?.(s.follows) ?? null;
  // A target faces its +Z, a camera looks along its −Z: half a turn apart.
  if (moved !== null && moved.yaw !== null) {
    s.yaw = wrapped(moved.yaw / DEG + 180);
    f.headed = true;
  } else if (!f.headed && world.worldOf(s.follows, pos, rot)) {
    s.yaw = wrapped((2 * Math.atan2(rot[1]!, rot[3]!)) / DEG + 180);
    f.headed = true;
  }
  if (moved?.placed !== true) return false;
  s.pitch = firstPersonPitch(s.data).start;
  f.feet = null;
  return true;
}

/** One step's input: the look and the lean. `lens`: the field of view of a camera without its own. */
export function turnFirstPerson(s: FirstPersonCamera, f: FirstPersonState, action: ActionFrame | null, dt: number, view: { readonly width: number; readonly height: number }, lens: number, by: LookSettings | null): void {
  const d = s.data;
  const look = lookOf(d, action, dt, view, s, by);
  // Zoomed in, the picture is enlarged: the same movement of the hand moves it as far on the screen.
  const authored = num(d.fovY, lens);
  const now = s.fovY ?? lens;
  const zoom = now === authored ? 1 : Math.tan((now * DEG) / 2) / Math.tan((authored * DEG) / 2);
  const pitch = firstPersonPitch(d);
  if (look.turn !== 0) s.yaw = wrapped(s.yaw - look.turn * zoom);
  if (look.tilt !== 0) s.pitch = clampNum(s.pitch - look.tilt * zoom, pitch.min, pitch.max);
  const a = d.leanAction !== undefined ? action?.actions?.[d.leanAction] : undefined;
  const wanted = clampNum(f.leanSet ?? (a === undefined ? 0 : num(a.x, a.v)), -1, 1);
  const time = num(d.leanTime, VIRTUAL_CAMERA_DEFAULTS.leanTime);
  const step = time > 0 ? dt / time : 2;
  f.lean += clampNum(wanted - f.lean, -step, step);
}

/** Where the target's eyes are before a lean, into `eye` (false: no target, or it is not loaded). */
function eyesOf(s: FirstPersonCamera, f: FirstPersonState, world: CameraWorld, dt: number, eye: V3, rot: number[]): boolean {
  if (s.follows === null || !world.worldOf(s.follows, eye, rot)) return false;
  const capsule = world.capsuleOf?.(s.follows) ?? null;
  if (capsule === null) f.feet = null;
  else {
    const feet = eye[1] + capsule.bottom;
    const time = num(s.data.stepSmoothing, VIRTUAL_CAMERA_DEFAULTS.stepSmoothing);
    if (!(time > 0) || f.feet === null) f.trail = 0;
    else {
      // The ground rose or fell under it: the eyes stay where they were, then settle.
      if (capsule.grounded && f.stood) f.trail = clampNum(f.trail + f.feet - feet, -TRAIL_MAX, TRAIL_MAX);
      f.trail *= Math.exp(-dt / time);
    }
    f.feet = feet;
    f.stood = capsule.grounded;
    eye[1] += Math.max(capsule.bottom, capsule.top - num(s.data.eyeDrop, VIRTUAL_CAMERA_DEFAULTS.eyeDrop)) + f.trail;
  }
  return true;
}

/**
 * The camera's pose for this step. `self`: where the camera's own object is
 * (without a loaded target it looks from there: false).
 */
export function placeFirstPerson(s: FirstPersonCamera, f: FirstPersonState, world: CameraWorld, dt: number, self: readonly number[], rot: number[]): boolean {
  const d = s.data;
  const eye = s.pose.position;
  const found = eyesOf(s, f, world, dt, eye, rot);
  if (!found) {
    eye[0] = self[0]!;
    eye[1] = self[1]!;
    eye[2] = self[2]!;
  }
  const cos = Math.cos(s.yaw * DEG);
  const sin = Math.sin(s.yaw * DEG);
  // The offset in the target's own axes as it would stand facing where the view looks: +Z ahead, +X to its left.
  const [ox, oy, oz] = s.targetOffset;
  eye[0] += -ox * cos - oz * sin;
  eye[1] += oy;
  eye[2] += ox * sin - oz * cos;
  // Leaning: along the view's right, a little down as a body bent at the hips goes, no farther than a wall leaves room.
  const D = VIRTUAL_CAMERA_DEFAULTS;
  const eased = Math.sign(f.lean) * easeInOut(Math.abs(f.lean));
  const reach = num(d.leanDistance, D.leanDistance);
  const angle = num(d.leanAngle, D.leanAngle);
  let room = 1;
  if (eased !== 0 && reach > 0) {
    const side = Math.sign(eased);
    const hit = world.castSphere?.([eye[0], eye[1], eye[2]], [cos * side, 0, -sin * side], num(d.collisionRadius, D.collisionRadius), reach, s.follows) ?? null;
    if (hit !== null) room = clampNum(hit.distance / reach, 0, 1);
  }
  // Out into the open at a lean's own speed (a wall that ends does not throw the view); back from a wall at once.
  const time = num(d.leanTime, D.leanTime);
  const step = time > 0 ? (LEAN_PEAK_SPEED * dt) / time : 2;
  f.leaned = clampNum(clampNum(eased, f.leaned - step, f.leaned + step), -room, room);
  eye[0] += cos * reach * f.leaned;
  eye[1] -= reach * Math.tan((angle * DEG) / 2) * Math.abs(f.leaned);
  eye[2] -= sin * reach * f.leaned;
  quatFromYawPitchRoll(s.yaw, s.pitch, angle * f.leaned, s.pose.rotation);
  return found;
}

/** The objects a view leaves out: the target it is inside of and what rides on it (the same list while neither changes). */
export class LeftOutList {
  ids: readonly string[] | null = null;
  private riders: readonly string[] = [];

  set(target: string | null, world: CameraWorld | null): void {
    if (target === null) {
      this.ids = null;
      return;
    }
    const riders = world?.ridersOf?.(target) ?? NONE;
    if (this.ids !== null && this.ids[0] === target && riders === this.riders) return;
    this.riders = riders;
    this.ids = Object.freeze([target, ...riders]);
  }
}

/** Whether a view at `eye` is at this camera's place, or near enough to be inside what that camera sits in. */
export function isAt(s: { readonly pose: CameraPose } | null, eye: readonly number[]): boolean {
  if (s === null) return false;
  const p = s.pose.position;
  return Math.hypot(p[0] - eye[0]!, p[1] - eye[1]!, p[2] - eye[2]!) < INSIDE_TARGET;
}

/** What a view at a camera's place leaves out of the picture: a first person camera's target, which it is inside of (null: nothing; another rig, or the camera shows it). */
export function targetLeftOut(s: FirstPersonCamera | null): string | null {
  return s !== null && s.data.rig === 'firstPerson' && s.data.showTarget !== true ? s.follows : null;
}
