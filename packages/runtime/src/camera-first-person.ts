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
import { FIRST_PERSON_PITCH_DEFAULTS, VIRTUAL_CAMERA_DEFAULTS } from '@thirdlight/project-model';

import type { ActionFrame, ActionValue } from './actions';
import type { CameraWorld, VirtualCameraData } from './camera-brain';
import { clampNum, easeInOut, quatFromYawPitchRoll, type CameraPose, type V3 } from './camera-rig';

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
  readonly pointer: number | null;
}

/** The camera's own values the rig turns and reads (the brain's state of it). */
export interface FirstPersonCamera {
  readonly data: VirtualCameraData;
  /** Whose eyes it looks through (null: nobody's). */
  readonly follows: string | null;
  readonly targetOffset: V3;
  readonly speeds: LookSpeeds;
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

/** Degrees in (−180, 180]. */
const wrapped = (deg: number): number => {
  const d = deg % 360;
  return d > 180 ? d - 360 : d <= -180 ? d + 360 : d;
};

/** A camera's look speeds as its data has them. */
export function lookSpeedsOf(d: VirtualCameraData): LookSpeeds {
  return {
    rotate: num(d.rotateSpeed, VIRTUAL_CAMERA_DEFAULTS.rotateSpeed),
    pointer: typeof d.pointerSpeed === 'number' ? d.pointerSpeed : d.rig === 'firstPerson' ? VIRTUAL_CAMERA_DEFAULTS.pointerSpeed : null,
  };
}

/**
 * What a turning action's value asks for in one step, in degrees. A level (a
 * stick, keys) turns at the rotate speed. An amount (the pointer's movement)
 * turns by the pointer speed for 100 pixels, whatever the step rate; without
 * one it turns as a level does (a follow camera's older rule).
 */
function turnOf(a: ActionValue, value: number, speeds: LookSpeeds, dt: number, extent: number): number {
  if (a.i === undefined || speeds.pointer === null) return value * speeds.rotate * dt;
  // Hundreds of pixels as they are; a share of the view (percent) through the view's size.
  return (a.i === 2 ? value : (value * extent) / 10_000) * speeds.pointer;
}

/**
 * What the turn and tilt actions ask for in one step, in degrees (right and up
 * positive). A 2D axis on the turn action turns with its x and tilts with its
 * y, unless a tilt action is named.
 */
export function lookOf(d: VirtualCameraData, action: ActionFrame | null, dt: number, view: { readonly width: number; readonly height: number }, speeds: LookSpeeds): { turn: number; tilt: number } {
  const acts = action?.actions;
  const a = d.yawAction !== undefined ? acts?.[d.yawAction] : undefined;
  const t = d.pitchAction !== undefined ? acts?.[d.pitchAction] : a?.x !== undefined ? a : undefined;
  return {
    turn: a === undefined ? 0 : turnOf(a, num(a.x, a.v), speeds, dt, view.width > 0 ? view.width : REFERENCE_VIEW.width),
    tilt: t === undefined ? 0 : turnOf(t, d.pitchAction !== undefined ? t.v : num(t.y, t.v), speeds, dt, view.height > 0 ? view.height : REFERENCE_VIEW.height),
  };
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
export function turnFirstPerson(s: FirstPersonCamera, f: FirstPersonState, action: ActionFrame | null, dt: number, view: { readonly width: number; readonly height: number }, lens: number): void {
  const d = s.data;
  const look = lookOf(d, action, dt, view, s.speeds);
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
