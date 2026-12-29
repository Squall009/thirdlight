/**
 * The camera brain — which virtual camera is live, the blend to
 * it, each rig's state (turned, zoomed, riding its path), shake impulses and
 * the resolved view. Pure maths (camera-rig.ts), run by the runtime at the
 * end of every fixed step, after the camera phase: the resolved camera is
 * simulation state, so a replay, a second run and the simulation worker give
 * the same camera bit for bit, and screen rays (`ctx.camera.screenToRay`)
 * replay identically. The renderer only applies the resolved pose,
 * interpolated between the last two steps like every transform.
 *
 * Resolution: the live camera is the enabled virtual camera with the highest
 * priority; on a tie the one activated last (`activate` bumps it), then the
 * first in load order. The brain owns the view: without an enabled virtual
 * camera the view is the base pose the runtime gives it (the engine's default
 * pose with the project's lens), and it warns (a scene camera of an older
 * snapshot reaches it as its shot: snapshot.ts). When the live camera changes the view
 * blends from what is on screen to the new camera: a cut, a linear or an
 * eased move over the incoming camera's blend time (going back to the base
 * pose: the outgoing camera's), unless the script that caused it names a
 * blend. A blend interrupted by another change continues from the blended
 * view.
 */
import { virtualCameraOcclusion, VIRTUAL_CAMERA_LIMITS, type CameraOcclusion, type LookSettings } from '@thirdlight/project-model';

import type { ActionFrame } from './actions';
import { blendExposureLook, cameraExposureLook, type ExposureFields, type ExposureLook } from './auto-exposure';
import { blendFocus, focusOn, type CameraFocus } from './camera-focus';
import type { HeldObject } from './held-view';
import { firstPersonPitch, headFirstPerson, isAt, LeftOutList, lookOf, lookSpeedsOf, newFirstPerson, placeFirstPerson, targetLeftOut, turnFirstPerson, withLookSpeeds, type EyeCapsule, type FirstPersonState, type LookSpeeds } from './camera-first-person';
import { ViewImpulses } from './camera-impulses';
import { newPullIn, pullInDistance, resetPullIn, type PullInState } from './camera-pull-in';
import {
  applyShake,
  blendPoses,
  clampNum,
  copyPose,
  easeInOut,
  fittedFov,
  lookAtQuat,
  newPose,
  orbitOffset,
  pointOnPath,
  quatFromYawPitch,
  samplePath,
  screenToRay,
  seedOf,
  slerp,
  widened,
  worldToScreen,
  wrapped,
  yawPitchOf,
  type CameraPose,
  type Q4,
  type SampledPath,
  type ScreenPoint,
  type V3,
} from './camera-rig';

/** The virtualCamera component as the brain reads it (project-model `VirtualCameraComponent`; its auto-exposure fields: `ExposureFields`). */
export interface VirtualCameraData extends ExposureFields {
  readonly rig: 'follow' | 'orbitPoint' | 'topDown' | 'fixed' | 'rail' | 'track' | 'firstPerson';
  readonly priority?: number;
  readonly enabled?: boolean;
  readonly target?: string;
  readonly targetOffset?: readonly number[];
  readonly distance?: number;
  readonly minDistance?: number;
  readonly maxDistance?: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly pitchMin?: number;
  readonly pitchMax?: number;
  readonly yawAction?: string;
  readonly pitchAction?: string;
  readonly rotateSpeed?: number;
  readonly tiltSpeed?: number;
  readonly lookCurve?: number;
  readonly rimBoost?: number;
  readonly rimTime?: number;
  readonly zoomAction?: string;
  readonly zoomSpeed?: number;
  readonly turnLeftAction?: string;
  readonly turnRightAction?: string;
  readonly yawStep?: number;
  readonly turnTime?: number;
  readonly point?: readonly number[];
  readonly collision?: boolean;
  readonly collisionRadius?: number;
  readonly damping?: number;
  readonly path?: string;
  readonly progress?: number;
  readonly railSpeed?: number;
  readonly railMode?: 'once' | 'loop' | 'pingpong';
  readonly fovY?: number;
  readonly near?: number;
  readonly far?: number;
  readonly blend?: 'cut' | 'linear' | 'eased';
  readonly blendTime?: number;
  readonly letterbox?: number;
  readonly shakeAmplitude?: number;
  readonly shakeFrequency?: number;
  readonly shakeRotation?: number;
  /** Track: the camera's offset from the framed point, the dead zone (w, h, d) and the bounds of the framed point. */
  readonly trackOffset?: readonly number[];
  readonly deadZone?: readonly number[];
  readonly boundsMin?: readonly number[];
  readonly boundsMax?: readonly number[];
  /** Track: look-ahead seconds per axis, its cap (m) and smoothing (s). */
  readonly lookAhead?: readonly number[];
  readonly lookAheadMax?: readonly number[];
  readonly lookAheadSmoothing?: number;
  /** What it does about occluders (project-model `virtualCameraOcclusion` resolves an absent one) and pull-in's times. */
  readonly occlusion?: CameraOcclusion;
  readonly pullInTime?: number;
  readonly pullHoldTime?: number;
  readonly pullOutTime?: number;
  /** First person (camera-first-person.ts); the pointer speed turns a follow camera too. */
  readonly eyeDrop?: number;
  readonly pointerSpeed?: number;
  readonly leanAction?: string;
  readonly leanDistance?: number;
  readonly leanAngle?: number;
  readonly leanTime?: number;
  readonly stepSmoothing?: number;
  readonly showTarget?: boolean;
}

/** The cameraRegion component as the brain reads it (project-model `CameraRegionComponent`). */
export interface CameraRegionData {
  readonly size: readonly number[];
  readonly camera?: string;
  readonly priority?: number;
  readonly deadZone?: readonly number[];
  readonly boundsMin?: readonly number[];
  readonly boundsMax?: readonly number[];
  readonly distance?: number;
  readonly blendTime?: number;
}

/**
 * The track settings a region changes — the dead zone's half
 * size, the bounds of the framed point (±Infinity: none) and the distance
 * along the offset (null: the offset as it is).
 */
interface TrackParams {
  readonly half: V3;
  readonly lo: V3;
  readonly hi: V3;
  readonly dist: number | null;
}
/** Where a region blend starts: settings, or a blend frozen where it was interrupted. */
type TrackSource = { readonly p: TrackParams } | { readonly from: TrackSource; readonly to: TrackParams; readonly w: number };

/** The cameraPath component as the brain reads it. */
export interface CameraPathData {
  readonly points: readonly (readonly number[])[];
  readonly closed?: boolean;
  readonly smooth?: boolean;
}

/** The engine defaults (project-model VIRTUAL_CAMERA_DEFAULTS: the same values and reasons). */
const D = {
  priority: 0,
  distance: 5,
  minDistance: 0.5,
  maxDistance: 100,
  yaw: 0,
  pitch: 20,
  pitchMin: -30,
  pitchMax: 80,
  zoomSpeed: 10,
  yawStep: 90,
  turnTime: 0.25,
  collisionRadius: 0.2,
  damping: 0,
  railSpeed: 0,
  blendTime: 0.5,
  shakeFrequency: 8,
  lookAheadMax: 3,
  lookAheadSmoothing: 0.2,
} as const;

export type CameraBlendStyle = 'cut' | 'linear' | 'eased';

/** What the brain reads from the simulation each step. */
export interface CameraWorld {
  /** An entity's world position and rotation (false: not loaded). */
  worldOf(id: string, position: number[], rotation: number[]): boolean;
  /**
   * The nearest collider along a ray (pull-in's fallback where no sphere is
   * cast); `ignore`: an entity whose colliders do not count; `pullIn`: what a
   * follow camera looks past does not either.
   */
  raycast?(origin: V3, direction: V3, maxDistance: number, ignore?: string | null, pullIn?: boolean): { distance: number } | null;
  /** How far a sphere moves along a ray before it meets a collider (absent: the ray, less the radius). */
  castSphere?(origin: V3, direction: V3, radius: number, maxDistance: number, ignore?: string | null, pullIn?: boolean): { distance: number } | null;
  /** Whether a sphere overlaps any collider. */
  sphereOverlaps?(center: V3, radius: number, ignore?: string | null, pullIn?: boolean): boolean;
  /** A character's capsule as tall as it is now (null: the object is no character). */
  capsuleOf?(id: string): EyeCapsule | null;
  /** What a placement or a script did to a character this step: the way it was turned to face (radians about +Y; null: it was not) and whether it was put somewhere else (null: neither). */
  moved?(id: string): { readonly yaw: number | null; readonly placed: boolean } | null;
  /** What rides on an object's sockets, and on theirs. */
  ridersOf?(id: string): readonly string[];
  /** How the player looks around, over what each camera has (absent: as the cameras have it). */
  look?(): LookSettings;
}

/** A virtual camera's live state as scripts read it (`ctx.camera.get`). */
export interface VirtualCameraState {
  readonly rig: VirtualCameraData['rig'];
  readonly enabled: boolean;
  readonly priority: number;
  readonly live: boolean;
  /** The target entity ('' for none). */
  readonly target: string;
  readonly distance: number;
  /** The heading the rig turns to (degrees; a snapped rig's current step). */
  readonly yaw: number;
  readonly pitch: number;
  /** A rail camera's place along its path (0–1). */
  readonly progress: number;
  readonly railSpeed: number;
  readonly fovY: number;
  readonly letterbox: number;
  /** First person: how far it leans now, −1 (left) to 1 (right), as walls leave room. */
  readonly lean?: number;
}

/** The resolved view as observers read it (committed at the last step). */
export interface CameraViewInfo {
  /** The live virtual camera, or null: the base pose. */
  readonly live: string | null;
  /** A blend in progress: from what, how far (0–1). */
  readonly blend: { readonly from: string | null; readonly progress: number; readonly style: CameraBlendStyle } | null;
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly fovY: number;
  readonly near: number;
  readonly far: number;
  readonly letterbox: number;
  /** The shake applied this step (m). */
  readonly shake: number;
  /** The camera region the live track camera is in (null: none; absent: no region loaded, or not a track camera). */
  readonly region?: string | null;
  /** The object the live camera follows or frames (absent: none) — what block layers' cut-aways test by default. */
  readonly target?: string;
  /** What the other players' cameras follow while all of them look at this one picture (absent: each has their own, or nobody else is there). */
  readonly beside?: readonly string[];
  /** Where that object is along the view, blended with the camera blend (absent: the view has no target): what a look's depth of field follows. */
  readonly focus?: CameraFocus;
  /** The objects this view is inside of and leaves out of the picture with all below them, their shadows still falling (a first person camera's target and what rides on its sockets; absent: none). */
  readonly leftOut?: readonly string[];
  /** The way a first person view is turned (degrees, as `yaw`), without what shakes and kicks it (absent: another rig, or a blend). */
  readonly heading?: number;
  /** The virtual camera whose place the view is at: the live one, or in a blend the one it has not left yet or has come to (absent: none of them, or no camera is live). */
  readonly at?: string;
  /** What is held in this view now, and where in its picture (absent: nothing). */
  readonly held?: readonly HeldObject[];
  /** See-through as the game's scripts set it (absent: no call yet; the project's settings stand). */
  readonly seeThrough?: import('./see-through-control').SeeThroughScriptState;
  /**
   * What the camera on screen does about occluders (absent: no camera is live; the project's see-through setting
   * stands). A blend takes the incoming camera's at its midpoint: a mode does not blend, and see-through eases
   * its own fade.
   */
  readonly occlusion?: CameraOcclusion;
  /** A loaded camera chooses see-through (absent: none does): the renderer builds its mask while the scene loads, not when the camera goes live. */
  readonly seeThroughLoaded?: true;
  /**
   * The auto-exposure on screen, blended with the camera blend (absent: none; the environment's fixed exposure
   * stands). The renderer meters the frame and adapts toward it.
   */
  readonly exposure?: ExposureLook;
  /** A loaded camera has auto-exposure (absent: none has): the renderer keeps its meter ready, so a camera switch builds nothing. */
  readonly autoExposureLoaded?: true;
}

/** Whose a view is, in a game whose players each have a character of their own. */
export interface ViewOwner {
  /** What a camera's target stands for in this view: in place of another player's character, what this view's own player drives. */
  follows(target: string): string;
  /** Whether a camera may go live in this view (one on another player's character does so only where no other can). */
  shows(cameraId: string): boolean;
  /** How long the view takes, eased, to something else that stands for what its live camera follows (s; absent: as that camera is changed to). */
  readonly settles?: number;
}

/** A camera as a brain keeps it between steps. */
export interface CamState {
  readonly id: string;
  readonly order: number;
  readonly data: VirtualCameraData;
  readonly seed: number;
  enabled: boolean;
  priority: number;
  serial: number;
  target: string | null;
  /** What it follows in this view (its target, or what stands for that here), and the target that was worked out from (undefined: not yet). */
  follows: string | null;
  followed: string | null | undefined;
  /** The view's own player's scripts named the target: it stands for itself. */
  literal: boolean;
  /** They changed something about it, which is no other view's. */
  own: boolean;
  targetOffset: V3;
  point: V3 | null;
  distance: number;
  /** How fast input turns it. */
  speeds: LookSpeeds;
  /** How far it is on the way to the faster turn at a stick's rim (0–1). */
  rim: number;
  yaw: number;
  pitch: number;
  /** First person: what it keeps between steps (null: another rig). */
  readonly first: FirstPersonState | null;
  turnFrom: number;
  turnTo: number;
  /** Steps into the current snapped turn. */
  turnElapsed: number;
  progress: number;
  railSpeed: number;
  railDir: 1 | -1;
  fovY: number | null;
  letterbox: number;
  pivot: V3 | null;
  /** Track: the offset from the framed point (resolved on its first evaluation when not authored). */
  trackOffset: V3 | null;
  /** Track: the camera region its target is in, when each region was entered, the settings in force and a blend between them. */
  region: string | null;
  readonly regionEntered: Map<string, number>;
  regionParams: TrackParams | null;
  /** The camera's own settings (its data does not change during a run). */
  ownParams: TrackParams | null;
  regionBlend: { from: TrackSource; steps: number; total: number } | null;
  /** Track: the target's last point and its eased velocity (look-ahead). */
  lookLast: V3 | null;
  readonly lookVel: V3;
  /** What it does about occluders, and its pull-in. */
  readonly occlusion: CameraOcclusion;
  readonly pull: PullInState;
  /** Its auto-exposure (null: off). */
  readonly exposure: ExposureLook | null;
  readonly pose: CameraPose;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** The base view's lens (the project's camera settings). */
export interface BaseLens {
  fovY: number;
  near: number;
  far: number;
}

/** A resolved camera pose as the interpolation reads it. */
export interface CameraPoseLike {
  readonly position: readonly number[];
  readonly rotation: readonly number[];
  readonly fovY: number;
  readonly near: number;
  readonly far: number;
  readonly letterbox: number;
}

/** The lens a view is drawn with. */
export interface DrawnLens {
  fovY: number;
  near: number;
  far: number;
  letterbox: number;
  /** How far a screen that splits while its players are apart is split now (0: one picture; absent: its pictures lie as the project lays them out). */
  open?: number;
  /** With two players on such a screen, the way from the first one's part to the second's (radians, 0 to the right, up positive): the line lies across it. */
  turn?: number;
  /** How far the drawn view is from the step before (0) to the last one (1; absent: at the last): what is held in it stands between its own two places by the same share. */
  between?: number;
}

/**
 * The camera's blend between its two step poses for a frame drawn at
 * `drawnAlpha`. The objects' rule (`interpolateTransformInto`) reads the step
 * itself at alpha 0 (a paused, held or re-anchored frame), so the camera does
 * too: both show the same step.
 */
export function cameraBlendOf(drawnAlpha: number): number {
  return drawnAlpha === 0 ? 1 : drawnAlpha;
}

/**
 * A view between two steps' poses (`alpha` 0–1) into `position`/`rotation`
 * and `lens` (returned). The camera brain and the page's mirror of the
 * simulation worker both draw with it; a drawn frame passes its alpha through
 * `cameraBlendOf` first.
 */
export function interpolateCameraPose(
  a: CameraPoseLike,
  b: CameraPoseLike,
  alpha: number,
  position: number[],
  rotation: number[],
  lens: DrawnLens,
  scratch: Q4 = [0, 0, 0, 1],
): DrawnLens {
  const t = clampNum(alpha, 0, 1);
  for (let k = 0; k < 3; k += 1) position[k] = a.position[k]! + (b.position[k]! - a.position[k]!) * t;
  slerp(a.rotation, b.rotation, t, scratch);
  for (let k = 0; k < 4; k += 1) rotation[k] = scratch[k]!;
  lens.fovY = a.fovY + (b.fovY - a.fovY) * t;
  lens.near = a.near + (b.near - a.near) * t;
  lens.far = a.far + (b.far - a.far) * t;
  lens.letterbox = a.letterbox + (b.letterbox - a.letterbox) * t;
  lens.between = t;
  return lens;
}

/** A camera as its data has it, nothing done to it yet; `seeThrough`: what the project's see-through setting says. */
function freshCamera(id: string, d: VirtualCameraData, order: number, seeThrough: boolean): CamState {
  const yaw = num(d.yaw, D.yaw);
  const pitchMin = num(d.pitchMin, D.pitchMin);
  const pitchMax = num(d.pitchMax, D.pitchMax);
  const orbit = d.rig === 'follow' || d.rig === 'orbitPoint';
  const pitch = d.rig === 'firstPerson' ? firstPersonPitch(d).start : orbit ? clampNum(num(d.pitch, D.pitch), pitchMin, Math.max(pitchMin, pitchMax)) : num(d.pitch, D.pitch);
  const off = d.targetOffset;
  return {
    id,
    order,
    data: d,
    seed: seedOf(id),
    enabled: d.enabled !== false,
    priority: num(d.priority, D.priority),
    serial: 0,
    target: typeof d.target === 'string' && d.target !== '' ? d.target : null,
    follows: typeof d.target === 'string' && d.target !== '' ? d.target : null,
    followed: undefined,
    literal: false,
    own: false,
    targetOffset: [num(off?.[0], 0), num(off?.[1], 0), num(off?.[2], 0)],
    point: Array.isArray(d.point) && d.point.length === 3 ? [num(d.point[0], 0), num(d.point[1], 0), num(d.point[2], 0)] : null,
    distance: num(d.distance, D.distance),
    speeds: lookSpeedsOf(d),
    rim: 0,
    yaw,
    pitch,
    first: d.rig === 'firstPerson' ? newFirstPerson(d) : null,
    turnFrom: yaw,
    turnTo: yaw,
    turnElapsed: 0,
    progress: clampNum(num(d.progress, 0), 0, 1),
    railSpeed: num(d.railSpeed, D.railSpeed),
    railDir: 1,
    fovY: typeof d.fovY === 'number' ? d.fovY : null,
    letterbox: num(d.letterbox, 0),
    pivot: null,
    trackOffset: Array.isArray(d.trackOffset) && d.trackOffset.length === 3 ? [num(d.trackOffset[0], 0), num(d.trackOffset[1], 0), num(d.trackOffset[2], 0)] : null,
    region: null,
    regionEntered: new Map(),
    regionParams: null,
    ownParams: null,
    regionBlend: null,
    lookLast: null,
    lookVel: [0, 0, 0],
    occlusion: virtualCameraOcclusion(d, seeThrough),
    pull: newPullIn(),
    exposure: cameraExposureLook(d),
    pose: newPose(),
  };
}

/**
 * What a camera follows in this view from this step on. True: something else stands for its target now (its player
 * drives another object), so it frames that afresh.
 */
function followIn(s: CamState, owner: ViewOwner | null): boolean {
  const now = s.target === null || owner === null || s.literal ? s.target : owner.follows(s.target);
  const other = now !== s.follows && s.followed === s.target;
  s.followed = s.target;
  s.follows = now;
  if (!other) return false;
  s.pivot = null;
  s.lookLast = null;
  if (s.first !== null) {
    s.first.headed = false;
    s.first.feet = null;
  }
  return true;
}

/** Whether a camera goes live before another: the higher priority, then the one activated last, then the one loaded first. */
const comesBefore = (s: CamState, other: CamState | null): boolean =>
  other === null || s.priority > other.priority || (s.priority === other.priority && (s.serial > other.serial || (s.serial === other.serial && s.order < other.order)));

/** Where a new region blend starts — what is in force now (a blend in flight frozen where it is; at most two deep). */
function freezeSource(s: CamState): TrackSource {
  const rb = s.regionBlend;
  const now = s.regionParams!;
  if (rb === null) return { p: now };
  const w = easeInOut(clampNum(rb.steps / rb.total, 0, 1));
  const from: TrackSource = 'from' in rb.from ? { p: rb.from.to } : rb.from;
  return { from, to: now, w };
}

function clampSource(src: TrackSource, v: number, i: number): number {
  if ('p' in src) {
    const a = src.p.lo[i]!;
    const b = src.p.hi[i]!;
    return v < a ? a : v > b ? b : v;
  }
  const x = clampSource(src.from, v, i);
  const a = src.to.lo[i]!;
  const b = src.to.hi[i]!;
  const y = v < a ? a : v > b ? b : v;
  return x + (y - x) * src.w;
}

function halfSource(src: TrackSource, i: number): number {
  if ('p' in src) return src.p.half[i]!;
  const x = halfSource(src.from, i);
  return x + (src.to.half[i]! - x) * src.w;
}

/** The distance along the offset (null: the offset itself, as authored or placed). */
function distSource(src: TrackSource, o: V3): number | null {
  if ('p' in src) return src.p.dist;
  const x = distSource(src.from, o);
  const y = src.to.dist;
  if (x === null && y === null) return null;
  const len = Math.hypot(o[0], o[1], o[2]);
  const a = x ?? len;
  return a + ((y ?? len) - a) * src.w;
}

/** Vectors worked in and never kept (one step runs at a time, so every brain works in the same). */
const scratch = {
  tmpPos: [0, 0, 0] as number[],
  tmpRot: [0, 0, 0, 1] as number[],
  tmpQ: [0, 0, 0, 1] as Q4,
  selfPos: [0, 0, 0] as number[],
  selfRot: [0, 0, 0, 1] as number[],
  targetAt: [0, 0, 0] as V3,
  pivotAt: [0, 0, 0] as V3,
  pathAt: [0, 0, 0] as V3,
  pathTan: [0, 0, 0] as V3,
  originPos: [0, 0, 0] as number[],
  originRot: [0, 0, 0, 1] as number[],
  offAt: [0, 0, 0] as V3,
  aimAt: [0, 0, 0] as V3,
  regionPos: [0, 0, 0] as number[],
  regionRot: [0, 0, 0, 1] as number[],
};

export class CameraBrain {
  private readonly dt: number;
  private readonly hz: number;
  private stepCount = 0;
  private readonly cams = new Map<string, CamState>();
  /** The loaded camera regions, in load order. */
  private readonly regions = new Map<string, CameraRegionData>();
  private regionSerial = 0;
  private readonly paths = new Map<string, { data: CameraPathData; sampled: SampledPath }>();
  private order = 0;
  private serialCounter = 0;
  private liveId: string | null = null;
  /** The camera a timeline forces live (null: none); it wins over a game mode's camera. */
  private timelineOverrideId: string | null = null;
  private blend: { from: CameraPose; fromId: string | null; fromLive: boolean; steps: number; total: number; style: CameraBlendStyle; fromOcclusion: CameraOcclusion | null; fromExposure: ExposureLook | null; fromFocus: CameraFocus | null } | null = null;
  /**
   * The occlusion mode on screen (null: no camera's), whether a camera evaluated this step was pulled in past a
   * collider or its target was put somewhere else (the step is a cut), the auto-exposure and the focus on screen, the
   * camera whose place the view is at (null: none), and what the view leaves out (null: none).
   */
  private readonly occl: { view: CameraOcclusion | null; cut: boolean; exposure: ExposureLook | null; focus: CameraFocus | null; at: string | null; readonly leftOut: LeftOutList } = { view: null, cut: false, exposure: null, focus: null, at: null, leftOut: new LeftOutList() };
  /** A blend a script asked for with the change it made (used by the next switch). */
  private pendingBlend: { style: CameraBlendStyle; seconds: number } | null = null;
  /** What shakes and kicks the view (`ctx.camera.shake`, `kick`). */
  readonly impulses: ViewImpulses;
  private started = false;
  private time = 0;
  private aspect = 16 / 9;
  private viewport = { width: 0, height: 0 };
  private readonly basePose: CameraPose = newPose();
  private readonly out: CameraPose = newPose();
  private readonly unshaken: CameraPose = newPose();
  private readonly prev: CameraPose = newPose();
  private readonly curr: CameraPose = newPose();
  private lastShake = 0;
  private readonly lensOut: DrawnLens = { fovY: 60, near: 0.1, far: 100, letterbox: 0 };
  /** Warnings for missing targets or paths (reported once per camera). */
  private readonly warned = new Set<string>();
  /** How many times its own distance a camera that stands off from what it follows sits at (the one picture of several players backs away to hold them all: joined-views.ts). */
  away = 1;
  /** What its picture shows to either side at least (`CameraPose.across`: that one picture holds them all on a narrow page too). */
  across = 0;
  /** What made the last step a cut: another shot (or the first of a run), a place (a pull-in past a wall, a target put somewhere else); null: it moved on. */
  cutBy: 'shot' | 'place' | null = null;
  /**
   * The game mode's camera — live over every priority while the
   * mode is active (null: the priority rule). Set by the mode switch.
   */
  private overrideId: string | null = null;

  constructor(
    hz: number,
    private readonly baseLens: BaseLens,
    private readonly warn: (message: string) => void = () => undefined,
    /** The project's see-through setting: the occlusion of cameras that chose none. */
    private readonly projectSeeThrough: boolean = false,
  ) {
    this.dt = 1 / hz;
    this.hz = hz;
    this.impulses = new ViewImpulses(hz);
  }

  /** Any virtual camera loaded. */
  get active(): boolean {
    return this.cams.size > 0;
  }

  /** Entities came in (scene loads, the start set): their cameras and paths. */
  add(entities: readonly { id: string; components: unknown }[]): void {
    for (const e of entities) {
      const c = e.components as { virtualCamera?: VirtualCameraData; cameraPath?: CameraPathData; cameraRegion?: CameraRegionData };
      if (c.cameraRegion !== undefined && Array.isArray(c.cameraRegion.size) && c.cameraRegion.size.length >= 2) this.regions.set(e.id, c.cameraRegion);
      if (c.cameraPath !== undefined && Array.isArray(c.cameraPath.points) && c.cameraPath.points.length >= 2) {
        this.paths.set(e.id, { data: c.cameraPath, sampled: samplePath(c.cameraPath.points, c.cameraPath.closed === true, c.cameraPath.smooth !== false) });
      }
      if (c.virtualCamera !== undefined && !this.cams.has(e.id)) this.cams.set(e.id, freshCamera(e.id, c.virtualCamera, this.order++, this.projectSeeThrough));
    }
  }

  /** Entities left: a live camera that leaves hands over like a deactivation. */
  remove(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      this.cams.delete(id);
      this.paths.delete(id);
      this.regions.delete(id);
    }
  }

  /**
   * Start as another view stands: its cameras as the game set and its player turned them, without what the scripts of
   * its player's own character did to them.
   */
  startAs(other: CameraBrain): void {
    for (const [id, r] of other.regions) this.regions.set(id, r);
    for (const [id, p] of other.paths) this.paths.set(id, p);
    for (const [id, o] of other.cams) {
      const s = freshCamera(id, o.data, o.order, this.projectSeeThrough);
      s.yaw = o.yaw;
      s.pitch = o.pitch;
      s.turnFrom = o.turnFrom;
      s.turnTo = o.turnTo;
      s.turnElapsed = o.turnElapsed;
      if (!o.own) {
        s.enabled = o.enabled;
        s.priority = o.priority;
        s.serial = o.serial;
        s.target = o.target;
        s.targetOffset = [...o.targetOffset];
        s.point = o.point === null ? null : [...o.point];
        s.distance = o.distance;
        s.speeds = o.speeds;
        s.progress = o.progress;
        s.railSpeed = o.railSpeed;
        s.railDir = o.railDir;
        s.fovY = o.fovY;
        s.letterbox = o.letterbox;
      }
      this.cams.set(id, s);
    }
    this.order = other.order;
    this.serialCounter = other.serialCounter;
    this.stepCount = other.stepCount;
    this.timelineOverrideId = other.timelineOverrideId;
    this.overrideId = other.overrideId;
    this.setViewport(other.viewport.width, other.viewport.height);
  }

  /** A new run: every camera back to its data, the view back to the start. */
  reset(): void {
    for (const [id, s] of this.cams) this.cams.set(id, freshCamera(id, s.data, s.order, this.projectSeeThrough));
    this.liveId = null;
    this.blend = null;
    this.pendingBlend = null;
    this.timelineOverrideId = null;
    this.impulses.reset();
    this.started = false;
    this.serialCounter = 0;
    this.regionSerial = 0;
    this.stepCount = 0;
    this.time = 0;
    this.overrideId = null;
    this.occl.view = null;
    this.occl.exposure = null;
    this.occl.focus = null;
    this.occl.at = null;
    this.occl.leftOut.set(null, null);
    this.away = 1;
    this.across = 0;
  }

  /**
   * A game mode's camera (null: back to the priority rule) and
   * the blend into it (the incoming camera's own when absent). A camera that
   * is not loaded is warned once and the priority rule applies.
   */
  setOverride(id: string | null, options?: unknown): void {
    this.overrideId = id;
    if (id !== null && !this.cams.has(id)) this.warnOnce(`override:${id}`, `the game mode's camera "${id}" is not a loaded virtual camera; the priority rule applies`);
    this.noteBlend(options);
  }

  /** The game mode's camera (null: none). */
  get override(): string | null {
    return this.overrideId;
  }

  // ---- the script surface (ctx.camera) -------------------------------------------

  private noteBlend(options: unknown): void {
    if (typeof options !== 'object' || options === null) return;
    const o = options as { blend?: unknown; time?: unknown };
    const style = o.blend === 'cut' || o.blend === 'linear' || o.blend === 'eased' ? o.blend : null;
    const seconds = typeof o.time === 'number' && Number.isFinite(o.time) ? clampNum(o.time, 0, 30) : null;
    if (style === null && seconds === null) return;
    this.pendingBlend = { style: style ?? 'eased', seconds: seconds ?? D.blendTime };
  }

  activate(id: string, options?: unknown): boolean {
    const s = this.cams.get(String(id));
    if (s === undefined) return false;
    s.enabled = true;
    s.serial = ++this.serialCounter;
    this.noteBlend(options);
    return true;
  }

  deactivate(id: string, options?: unknown): boolean {
    const s = this.cams.get(String(id));
    if (s === undefined) return false;
    s.enabled = false;
    this.noteBlend(options);
    return true;
  }

  setPriority(id: string, priority: number): boolean {
    const s = this.cams.get(String(id));
    if (s === undefined || typeof priority !== 'number' || !Number.isFinite(priority)) return false;
    s.priority = clampNum(Math.round(priority), -1000, 1000);
    return true;
  }

  setTarget(id: string, entityId: string | null | undefined): boolean {
    const s = this.cams.get(String(id));
    if (s === undefined) return false;
    if (entityId === null || entityId === undefined || entityId === '') s.target = null;
    else if (typeof entityId === 'string' && entityId.length <= 64) s.target = entityId;
    else return false;
    s.pivot = null;
    s.literal = false;
    this.warned.delete(`target:${s.id}`);
    return true;
  }

  /** The scripts of this view's own player changed a camera (`target`: named what it follows, which stands for itself then). */
  changedByOwner(id: string, target = false): void {
    const s = this.cams.get(id);
    if (s === undefined) return;
    s.own = true;
    if (target) s.literal = true;
  }

  set(id: string, params: unknown): boolean {
    const s = this.cams.get(String(id));
    if (s === undefined || typeof params !== 'object' || params === null) return false;
    const p = params as Record<string, unknown>;
    const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    if (fin(p['distance'])) s.distance = clampNum(p['distance'], 0.1, 10000);
    if (fin(p['yaw'])) {
      s.yaw = p['yaw'];
      if (s.first !== null) s.first.headed = true;
      s.turnFrom = s.yaw;
      s.turnTo = s.yaw;
      s.turnElapsed = 0;
    }
    if (fin(p['pitch'])) {
      const orbit = s.data.rig === 'follow' || s.data.rig === 'orbitPoint';
      const lo = num(s.data.pitchMin, D.pitchMin);
      const eyes = s.first !== null ? firstPersonPitch(s.data) : null;
      s.pitch = eyes !== null ? clampNum(p['pitch'], eyes.min, eyes.max) : orbit ? clampNum(p['pitch'], lo, Math.max(lo, num(s.data.pitchMax, D.pitchMax))) : clampNum(p['pitch'], -89, 90);
    }
    const speed = (key: 'rotateSpeed' | 'tiltSpeed' | 'pointerSpeed'): number | undefined => (fin(p[key]) ? clampNum(p[key], 0, VIRTUAL_CAMERA_LIMITS[key === 'pointerSpeed' ? key : 'rotateSpeed'].max) : undefined);
    const [rotate, tilt, pointer] = [speed('rotateSpeed'), speed('tiltSpeed'), speed('pointerSpeed')];
    if (rotate !== undefined || tilt !== undefined || pointer !== undefined) s.speeds = withLookSpeeds(s.data, s.speeds, { rotate, tilt, pointer });
    if (s.first !== null && (fin(p['lean']) || p['lean'] === null)) s.first.leanSet = p['lean'] === null ? null : clampNum(p['lean'] as number, -1, 1);
    if (fin(p['progress'])) s.progress = clampNum(p['progress'], 0, 1);
    if (fin(p['railSpeed'])) s.railSpeed = clampNum(p['railSpeed'], -1000, 1000);
    if (fin(p['fovY'])) s.fovY = clampNum(p['fovY'], 1, 179);
    if (fin(p['letterbox'])) s.letterbox = clampNum(p['letterbox'], 0, 0.5);
    const pt = p['point'];
    if (Array.isArray(pt) && pt.length === 3 && pt.every(fin)) s.point = [pt[0] as number, pt[1] as number, pt[2] as number];
    const off = p['targetOffset'];
    if (Array.isArray(off) && off.length === 3 && off.every(fin)) s.targetOffset = [off[0] as number, off[1] as number, off[2] as number];
    return true;
  }

  /** Turn a snapped rig by whole steps (orbitPoint: its `yawStep`; others: 90°). */
  turn(id: string, steps: number): boolean {
    const s = this.cams.get(String(id));
    if (s === undefined || typeof steps !== 'number' || !Number.isFinite(steps)) return false;
    this.turnBy(s, Math.round(steps));
    return true;
  }

  private turnBy(s: CamState, steps: number): void {
    if (steps === 0) return;
    const step = num(s.data.yawStep, D.yawStep);
    s.turnFrom = s.yaw;
    s.turnTo += steps * step;
    s.turnElapsed = 0;
  }

  live(): string | null {
    return this.liveId;
  }

  blending(): boolean {
    return this.blend !== null;
  }

  get(id: string): VirtualCameraState | null {
    const s = this.cams.get(String(id));
    if (s === undefined) return null;
    const rig = s.data.rig;
    const yaw = rig === 'orbitPoint' ? s.turnTo : s.yaw;
    return Object.freeze({
      rig,
      enabled: s.enabled,
      priority: s.priority,
      live: this.liveId === s.id,
      target: s.target ?? '',
      distance: s.distance,
      yaw,
      pitch: rig === 'topDown' ? 90 : s.pitch,
      progress: s.progress,
      railSpeed: s.railSpeed,
      fovY: s.fovY ?? this.baseLens.fovY,
      letterbox: s.letterbox,
      ...(s.first !== null ? { lean: s.first.leaned } : {}),
    });
  }

  setViewport(width: number, height: number): boolean {
    if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && width <= 16384 && height <= 16384)) return false;
    this.viewport = { width, height };
    this.aspect = width / height;
    return true;
  }

  worldToScreen(position: readonly number[]): ScreenPoint {
    return worldToScreen(this.curr, this.aspect, num(position?.[0], 0), num(position?.[1], 0), num(position?.[2], 0));
  }

  screenToRay(x: number, y: number): { origin: V3; direction: V3 } {
    return screenToRay(this.curr, this.aspect, num(x, 0.5), num(y, 0.5));
  }

  // ---- the step ------------------------------------------------------------------

  /**
   * The camera a timeline forces live (over priorities and over
   * a game mode's camera while the timeline shows it), with the blend of the
   * change; null gives the view back (to the mode's camera, else the
   * priorities). Inert unless a timeline uses it.
   */
  setTimelineOverride(id: string | null, options?: unknown): boolean {
    if (id !== null && !this.cams.has(id)) return false;
    if (id === this.timelineOverrideId) return true;
    this.timelineOverrideId = id;
    this.noteBlend(options);
    return true;
  }

  timelineOverride(): string | null {
    return this.timelineOverrideId;
  }

  /** The camera that is live by the timelines, the mode and the priorities, among those the view's owner lets (every one where they let none). */
  private best(owner: ViewOwner | null): CamState | null {
    // A timeline's camera wins while the timeline shows one.
    if (this.timelineOverrideId !== null) {
      const t = this.cams.get(this.timelineOverrideId);
      if (t !== undefined) return t;
    }
    // A game mode's camera is live over every priority.
    if (this.overrideId !== null) {
      const o = this.cams.get(this.overrideId);
      if (o !== undefined) return o;
    }
    let best: CamState | null = null;
    let any: CamState | null = null;
    for (const s of this.cams.values()) {
      if (!s.enabled) continue;
      if (comesBefore(s, any)) any = s;
      if (owner !== null && comesBefore(s, best) && owner.shows(s.id)) best = s;
    }
    return best ?? any;
  }

  /** The next change of what is on screen is a cut. */
  cuts(): void {
    this.pendingBlend = { style: 'cut', seconds: 0 };
  }

  /**
   * One fixed step: the base view (the pose while no camera is live), the
   * step's input, then resolve, advance and blend. `owner`: whose view it is
   * (null: a game of one player, whose view it is anyway).
   */
  step(base: { position: readonly number[]; rotation: readonly number[] }, action: ActionFrame | null, world: CameraWorld, owner: ViewOwner | null = null): void {
    const dt = this.dt;
    this.stepCount += 1;
    this.time = this.stepCount / this.hz;
    const bp = this.basePose;
    bp.position[0] = base.position[0]!;
    bp.position[1] = base.position[1]!;
    bp.position[2] = base.position[2]!;
    bp.rotation[0] = base.rotation[0]!;
    bp.rotation[1] = base.rotation[1]!;
    bp.rotation[2] = base.rotation[2]!;
    bp.rotation[3] = base.rotation[3]!;
    bp.fovY = this.baseLens.fovY;
    bp.near = this.baseLens.near;
    bp.far = this.baseLens.far;
    bp.letterbox = 0;

    const next = this.best(owner);
    const nextId = next?.id ?? null;
    let turned = false;
    for (const s of this.cams.values()) if (followIn(s, owner) && s === next) turned = true;
    let cut = !this.started;
    if (this.started && (nextId !== this.liveId || turned)) {
      // The camera changes, or what it follows: blend from what is on screen now.
      const leaving = this.liveId !== null ? this.cams.get(this.liveId) : undefined;
      const settles = nextId === this.liveId ? owner?.settles : undefined;
      const style: CameraBlendStyle = this.pendingBlend?.style ?? (settles !== undefined ? 'eased' : next !== null ? (next.data.blend ?? 'eased') : (leaving?.data.blend ?? 'eased'));
      const seconds = this.pendingBlend?.seconds ?? settles ?? num(next !== null ? next.data.blendTime : leaving?.data.blendTime, D.blendTime);
      if (style === 'cut' || !(seconds > 0)) {
        this.blend = null;
        cut = true;
      } else if (this.blend === null && nextId !== this.liveId && (leaving !== undefined || this.liveId === null)) {
        // From the camera that was live, still moving (or the base pose).
        this.blend = { from: newPose(), fromId: this.liveId, fromLive: true, steps: 0, total: Math.max(1, Math.round(seconds * this.hz)), style, fromOcclusion: this.occl.view, fromExposure: this.occl.exposure, fromFocus: this.occl.focus };
      } else {
        // Interrupted blend (or a camera that left, or follows something else): from the blended view, frozen.
        this.blend = { from: copyPose(this.unshaken, newPose()), fromId: null, fromLive: false, steps: 0, total: Math.max(1, Math.round(seconds * this.hz)), style, fromOcclusion: this.occl.view, fromExposure: this.occl.exposure, fromFocus: this.occl.focus };
      }
      // A camera going live starts from where its rig is now (no damping lag from a previous pivot, no old pull-in).
      if (next !== null) {
        next.pivot = null;
        resetPullIn(next.pull);
        if (next.first !== null) next.first.feet = null;
      }
    }
    this.pendingBlend = null;
    // Nothing live: the view holds the base pose (said once each time it starts to).
    if (nextId === null && (this.liveId !== null || !this.started)) this.warn('no virtual camera is live: the view holds the default pose (add a camera to a loaded scene, or enable one)');
    this.liveId = nextId;
    this.started = true;

    // Advance and evaluate the live camera (it alone reads input and rides its rail).
    this.occl.cut = false;
    // A first person camera turns with its target's placements, live or not: a respawn behind another shot shows where it faces.
    for (const s of this.cams.values()) {
      if (s.first !== null && headFirstPerson(s, s.first, world, scratch.tmpPos, scratch.tmpRot) && s === next) this.occl.cut = true;
    }
    let focus: CameraFocus | null = null;
    if (next !== null) {
      this.advance(next, action, dt, world.look?.() ?? null);
      this.evaluate(next, world, dt);
      // (A first person view is of nothing in particular: it sits in its target.)
      focus = next.first === null && this.targetPoint(next, world, scratch.targetAt) ? focusOn(next.pose, scratch.targetAt) : null;
    }
    // A blend source that is a live camera keeps moving while the view leaves it.
    const b = this.blend;
    let fromPose: CameraPose | null = null;
    if (b !== null) {
      if (b.fromLive) {
        const src = b.fromId !== null ? this.cams.get(b.fromId) : undefined;
        if (b.fromId === null) fromPose = bp;
        else if (src !== undefined) {
          this.evaluate(src, world, dt);
          fromPose = src.pose;
          b.fromFocus = src.first === null && this.targetPoint(src, world, scratch.targetAt) ? focusOn(src.pose, scratch.targetAt) : null;
        } else {
          // The source left mid-blend: continue from where it was.
          b.fromLive = false;
          copyPose(this.unshaken, b.from);
          fromPose = b.from;
          b.fromFocus = this.occl.focus;
        }
      } else fromPose = b.from;
    }
    const target = next !== null ? next.pose : bp;
    if (b !== null && fromPose !== null) {
      b.steps += 1;
      const t = clampNum(b.steps / b.total, 0, 1);
      const w = b.style === 'eased' ? easeInOut(t) : t;
      blendPoses(fromPose, target, w, this.unshaken);
      // A mode cannot be half one and half the other: the incoming camera's from the blend's midpoint.
      this.occl.view = t < 0.5 ? b.fromOcclusion : (next?.occlusion ?? null);
      // The exposure settings and the focus blend as the pose does.
      this.occl.exposure = blendExposureLook(b.fromExposure, next?.exposure ?? null, w);
      this.occl.focus = blendFocus(b.fromFocus, focus, w);
      const from = b.fromLive && b.fromId !== null ? (this.cams.get(b.fromId) ?? null) : null;
      const [come, left] = [isAt(next, this.unshaken.position) ? next : null, isAt(from, this.unshaken.position) ? from : null];
      this.occl.at = (come ?? left)?.id ?? null;
      this.occl.leftOut.set(targetLeftOut(come) ?? targetLeftOut(left), world);
      if (t >= 1) this.blend = null;
    } else {
      copyPose(target, this.unshaken);
      this.occl.view = next?.occlusion ?? null;
      this.occl.exposure = next?.exposure ?? null;
      this.occl.focus = focus;
      this.occl.at = nextId;
      this.occl.leftOut.set(targetLeftOut(next), world);
    }

    // Shake: the live camera's constant shake (weighted by the blend), and the shakes and kicks scripts gave the view.
    copyPose(this.unshaken, this.out);
    let amp = 0;
    let rot = 0;
    let freq: number = D.shakeFrequency;
    let seed = 0;
    if (next !== null) {
      const w = this.blend === null ? 1 : easeInOut(this.blend.steps / this.blend.total);
      amp = num(next.data.shakeAmplitude, 0) * w;
      rot = num(next.data.shakeRotation, 0) * w;
      freq = num(next.data.shakeFrequency, D.shakeFrequency);
      seed = next.seed;
    }
    let shakeTotal = 0;
    if (amp > 0 || rot > 0) {
      applyShake(this.out, seed, this.time, freq, amp, rot);
      shakeTotal += amp;
    }
    this.lastShake = shakeTotal + this.impulses.apply(this.out);
    this.out.across = this.across;

    // Commit: prev := curr (a cut: the new pose on both, so nothing streaks; a pull-in past a wall too, so no drawn frame is inside it).
    this.cutBy = cut ? 'shot' : this.occl.cut ? 'place' : null;
    copyPose(this.cutBy !== null ? this.out : this.curr, this.prev);
    copyPose(this.out, this.curr);
  }

  /**
   * The live camera (`first`: that one, before any is live) stands as the same one does in other views, which are what is
   * on screen: turned and zoomed to the middle of theirs (one turned by whole steps: as the first's), and at rest behind
   * what it follows, as one does that goes live.
   */
  standAs(others: readonly Readonly<CamState>[], first: string | null = null): void {
    const s = this.cams.get(this.liveId ?? first ?? '');
    const lead = others[0];
    if (s === undefined || lead === undefined || s.first !== null) return;
    const middle = (of: (o: Readonly<CamState>) => number): number => others.reduce((sum, o) => sum + of(o), 0) / others.length;
    const snapped = s.data.rig === 'orbitPoint';
    s.yaw = snapped ? lead.yaw : lead.yaw + middle((o) => wrapped(o.yaw - lead.yaw));
    s.turnFrom = snapped ? lead.turnFrom : s.yaw;
    s.turnTo = snapped ? lead.turnTo : s.yaw;
    s.turnElapsed = lead.turnElapsed;
    s.pitch = middle((o) => o.pitch);
    s.distance = middle((o) => o.distance);
    s.progress = lead.progress;
    s.railDir = lead.railDir;
    s.pivot = null;
    resetPullIn(s.pull);
  }

  /**
   * What this view shows is on its way between another picture (`own` 0) and its own (1), through a lens `wide` times as
   * wide. Its cameras go on as they were; its pose, and with it every ray and the way a walk goes by it, is the picture's.
   * `cut`: it is there at once.
   */
  leanTo(other: CameraBrain, own: number, wide = 1, cut = false): void {
    if (own < 1) {
      blendPoses(other.curr, this.curr, own, this.curr);
      this.occl.focus = blendFocus(other.occl.focus, this.occl.focus, own);
      if (this.occl.exposure !== other.occl.exposure) this.occl.exposure = blendExposureLook(other.occl.exposure, this.occl.exposure, own);
      // It is at no camera's place, so it is inside of nothing either.
      this.occl.at = null;
      this.occl.leftOut.set(null, null);
    }
    if (wide !== 1) this.curr.fovY = widened(this.curr.fovY, wide);
    if (cut || (own > 0 && this.cutBy !== null) || (own < 1 && other.cutBy !== null)) copyPose(this.curr, this.prev);
  }

  /** The live camera's input and motion for one step. */
  private advance(s: CamState, action: ActionFrame | null, dt: number, look: LookSettings | null): void {
    const d = s.data;
    const acts = action?.actions;
    const axis = (name: string | undefined): number => (name === undefined ? 0 : (acts?.[name]?.v ?? 0));
    const pressed = (name: string | undefined): boolean => name !== undefined && acts?.[name]?.p === 'pressed';
    if (s.first !== null) {
      turnFirstPerson(s, s.first, action, dt, this.viewport, this.baseLens.fovY, look);
    } else if (d.rig === 'follow' || d.rig === 'orbitPoint') {
      if (d.rig === 'follow') {
        const turned = lookOf(d, action, dt, this.viewport, s, look);
        s.yaw -= turned.turn;
        if (turned.tilt !== 0) s.pitch += turned.tilt;
      } else {
        if (pressed(d.turnLeftAction)) this.turnBy(s, 1);
        if (pressed(d.turnRightAction)) this.turnBy(s, -1);
        const tt = num(d.turnTime, D.turnTime);
        if (s.turnTo !== s.yaw || s.turnElapsed > 0) {
          s.turnElapsed += 1;
          const total = Math.round(tt * this.hz);
          const t = total > 0 ? clampNum(s.turnElapsed / total, 0, 1) : 1;
          s.yaw = s.turnFrom + (s.turnTo - s.turnFrom) * easeInOut(t);
          if (t >= 1) {
            s.yaw = s.turnTo;
            s.turnFrom = s.turnTo;
            s.turnElapsed = 0;
          }
        }
        const { tilt } = lookOf(d, action, dt, this.viewport, s, look);
        if (tilt !== 0) s.pitch += tilt;
      }
      const lo = num(d.pitchMin, D.pitchMin);
      s.pitch = clampNum(s.pitch, lo, Math.max(lo, num(d.pitchMax, D.pitchMax)));
      const zoom = axis(d.zoomAction);
      if (zoom !== 0) {
        const zlo = num(d.minDistance, D.minDistance);
        s.distance = clampNum(s.distance + zoom * num(d.zoomSpeed, D.zoomSpeed) * dt, Math.max(0.1, zlo), Math.max(zlo, num(d.maxDistance, D.maxDistance)));
      }
    } else if (d.rig === 'rail' && s.railSpeed !== 0) {
      const path = d.path !== undefined ? this.paths.get(d.path) : undefined;
      if (path !== undefined && path.sampled.length > 0) {
        let p = s.progress + (s.railSpeed * s.railDir * dt) / path.sampled.length;
        const mode = d.railMode ?? 'once';
        if (mode === 'loop') p -= Math.floor(p);
        else if (mode === 'pingpong') {
          if (p > 1) {
            p = 2 - p;
            s.railDir = s.railDir === 1 ? -1 : 1;
          } else if (p < 0) {
            p = -p;
            s.railDir = s.railDir === 1 ? -1 : 1;
          }
        }
        s.progress = clampNum(p, 0, 1);
      }
    }
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.warn(message);
  }

  /** The target's world position plus the offset into `out` (false: none or not loaded). */
  private targetPoint(s: CamState, world: CameraWorld, out: V3): boolean {
    if (s.follows === null) return false;
    if (!world.worldOf(s.follows, scratch.tmpPos, scratch.tmpRot)) {
      this.warnOnce(`target:${s.id}`, `virtual camera "${s.id}": its target "${s.follows}" is not loaded; it centres on itself`);
      return false;
    }
    out[0] = scratch.tmpPos[0]! + s.targetOffset[0];
    out[1] = scratch.tmpPos[1]! + s.targetOffset[1];
    out[2] = scratch.tmpPos[2]! + s.targetOffset[2];
    return true;
  }

  /** The camera entity's own world pose into `pos`/`rot` (false: not loaded). */
  private selfPose(s: CamState, world: CameraWorld, pos: number[], rot: number[]): boolean {
    return world.worldOf(s.id, pos, rot);
  }

  /** Compute the camera's pose for this step from its rig state. */
  evaluate(s: CamState, world: CameraWorld, dt: number): void {
    const d = s.data;
    const pose = s.pose;
    pose.fovY = s.fovY ?? this.baseLens.fovY;
    pose.near = num(d.near, this.baseLens.near);
    pose.far = num(d.far, this.baseLens.far);
    if (!(pose.far > pose.near)) pose.far = pose.near * 1000;
    pose.letterbox = s.letterbox;
    const selfPos = scratch.selfPos;
    const selfRot = scratch.selfRot;
    const haveSelf = this.selfPose(s, world, selfPos, selfRot);
    if (s.first !== null) {
      if (!placeFirstPerson(s, s.first, world, dt, selfPos, scratch.tmpRot) && s.follows !== null) this.warnOnce(`target:${s.id}`, `virtual camera "${s.id}": its target "${s.follows}" is not loaded; it looks from where it is placed`);
      return;
    }
    const target = scratch.targetAt;
    const haveTarget = this.targetPoint(s, world, target);
    if (d.rig === 'fixed') {
      pose.position[0] = selfPos[0]!;
      pose.position[1] = selfPos[1]!;
      pose.position[2] = selfPos[2]!;
      if (haveTarget) lookAtQuat(pose.position, target, selfRot, pose.rotation);
      else for (let k = 0; k < 4; k += 1) pose.rotation[k] = selfRot[k]!;
      return;
    }
    if (d.rig === 'rail') {
      const path = d.path !== undefined ? this.paths.get(d.path) : undefined;
      const origin = scratch.originPos;
      const originRot = scratch.originRot;
      if (path === undefined || d.path === undefined || !world.worldOf(d.path, origin, originRot)) {
        this.warnOnce(`path:${s.id}`, `virtual camera "${s.id}": its path "${d.path ?? ''}" is not loaded (or carries no cameraPath); it stays where it is placed`);
        pose.position[0] = selfPos[0]!;
        pose.position[1] = selfPos[1]!;
        pose.position[2] = selfPos[2]!;
        if (haveTarget) lookAtQuat(pose.position, target, selfRot, pose.rotation);
        else for (let k = 0; k < 4; k += 1) pose.rotation[k] = selfRot[k]!;
        return;
      }
      const p = scratch.pathAt;
      const tan = scratch.pathTan;
      pointOnPath(path.sampled, s.progress, p, tan);
      pose.position[0] = origin[0]! + p[0];
      pose.position[1] = origin[1]! + p[1];
      pose.position[2] = origin[2]! + p[2];
      if (haveTarget) lookAtQuat(pose.position, target, selfRot, pose.rotation);
      else {
        const k = s.railDir * (s.railSpeed < 0 ? -1 : 1);
        const yp = yawPitchOf(tan[0] * k, tan[1] * k, tan[2] * k);
        if (yp !== null) quatFromYawPitch(yp.yaw, yp.pitch, pose.rotation);
        else for (let j = 0; j < 4; j += 1) pose.rotation[j] = selfRot[j]!;
      }
      return;
    }
    if (d.rig === 'track') {
      this.evaluateTrack(s, haveTarget, target, haveSelf, selfPos, selfRot, world, dt);
      return;
    }
    // follow / orbitPoint / topDown: around a pivot.
    const pivot = scratch.pivotAt;
    pivot[0] = 0;
    pivot[1] = 0;
    pivot[2] = 0;
    if (d.rig === 'orbitPoint' && s.point !== null) {
      pivot[0] = s.point[0];
      pivot[1] = s.point[1];
      pivot[2] = s.point[2];
    } else if (haveTarget) {
      pivot[0] = target[0];
      pivot[1] = target[1];
      pivot[2] = target[2];
    } else if (haveSelf) {
      pivot[0] = selfPos[0]! + s.targetOffset[0];
      pivot[1] = selfPos[1]! + s.targetOffset[1];
      pivot[2] = selfPos[2]! + s.targetOffset[2];
    }
    const damping = num(d.damping, D.damping);
    if (damping > 0 && s.pivot !== null) {
      const k = 1 - Math.exp(-dt / damping);
      s.pivot[0] += (pivot[0] - s.pivot[0]) * k;
      s.pivot[1] += (pivot[1] - s.pivot[1]) * k;
      s.pivot[2] += (pivot[2] - s.pivot[2]) * k;
    } else s.pivot = [pivot[0], pivot[1], pivot[2]];
    const pv = s.pivot;
    const pitch = d.rig === 'topDown' ? 90 : s.pitch;
    let dist = s.distance * this.away;
    const off = orbitOffset(s.yaw, pitch, 1, scratch.offAt);
    if (d.rig === 'follow' && s.occlusion === 'pullIn' && dist > 0) {
      // The target's own colliders do not count: the casts start inside them (a target that is not the character).
      dist = pullInDistance(s.pull, d, world, pv, off, dist, this.hz, haveTarget ? s.follows : null);
      if (s.pull.cut) this.occl.cut = true;
    }
    pose.position[0] = pv[0] + off[0] * dist;
    pose.position[1] = pv[1] + off[1] * dist;
    pose.position[2] = pv[2] + off[2] * dist;
    quatFromYawPitch(s.yaw, pitch, pose.rotation);
  }

  /**
   * The track rig — a standalone follow that keeps the camera's
   * placed rotation. The framed point (`pivot`) moves only when the target
   * (plus `targetOffset`) leaves the dead zone around it (per world axis: the
   * point follows the target's overflow past the half size), eased by
   * `damping` (an exponential lag; 0: at once), then kept inside the bounds
   * (per axis, each optional). The camera sits at the framed point plus its
   * offset — authored, else where it was placed relative to the target when
   * it first evaluated (so a camera placed 12 m in front of a character keeps
   * that framing, whatever the depth). Without a target it stays where it is
   * placed.
   *
   * With `lookAhead` the dead zone follows a point ahead of the
   * target — its velocity (eased over `lookAheadSmoothing`) times the
   * look-ahead seconds, per axis, capped at `lookAheadMax`. A camera region
   * the target is in replaces the dead zone, the bounds and the distance
   * along the offset; entering or leaving one blends the old settings into
   * the new (eased over the region's blend time: the entered region's, or
   * the left one's when entering none). Bounds blend as the two clamped
   * points, so a bound that appears or goes away moves the view smoothly.
   * Without look-ahead and regions the maths is the plain dead-zone rig's,
   * bit for bit.
   */
  private evaluateTrack(s: CamState, haveTarget: boolean, target: V3, haveSelf: boolean, selfPos: readonly number[], selfRot: readonly number[], world: CameraWorld, dt: number): void {
    const d = s.data;
    const pose = s.pose;
    for (let k = 0; k < 4; k += 1) pose.rotation[k] = selfRot[k]!;
    if (!haveTarget) {
      pose.position[0] = selfPos[0]!;
      pose.position[1] = selfPos[1]!;
      pose.position[2] = selfPos[2]!;
      return;
    }
    if (s.trackOffset === null) s.trackOffset = haveSelf ? [selfPos[0]! - target[0], selfPos[1]! - target[1], selfPos[2]! - target[2]] : [0, 0, D.distance];
    // Going live (or the first step, or an editor preview): frame the target at once, no blend.
    const going = s.pivot === null;
    // The region the target is in, and the settings in force.
    const rid = this.regions.size > 0 ? this.regionFor(s, target, world) : null;
    if (rid !== s.region) {
      const left = s.region;
      s.region = rid;
      const bt = num((rid !== null ? this.regions.get(rid) : left !== null ? this.regions.get(left) : undefined)?.blendTime, D.blendTime);
      const total = Math.round(Math.max(0, bt) * this.hz);
      s.regionBlend = going || total <= 0 || s.regionParams === null ? null : { from: freezeSource(s), steps: 0, total };
    }
    const to = this.trackParams(s, rid, world);
    s.regionParams = to;
    let src: TrackSource = { p: to };
    const rb = s.regionBlend;
    if (rb !== null) {
      rb.steps += 1;
      const t = clampNum(rb.steps / rb.total, 0, 1);
      if (t >= 1) s.regionBlend = null;
      else src = { from: rb.from, to, w: easeInOut(t) };
    }
    // Look-ahead: the point the dead zone follows.
    const aim = scratch.aimAt;
    aim[0] = target[0];
    aim[1] = target[1];
    aim[2] = target[2];
    const la = d.lookAhead;
    if (Array.isArray(la) && la.length === 3 && (num(la[0], 0) > 0 || num(la[1], 0) > 0 || num(la[2], 0) > 0)) {
      if (going || s.lookLast === null) {
        s.lookLast = [target[0], target[1], target[2]];
        s.lookVel[0] = 0;
        s.lookVel[1] = 0;
        s.lookVel[2] = 0;
      } else {
        const sm = num(d.lookAheadSmoothing, D.lookAheadSmoothing);
        const k = sm > 0 ? 1 - Math.exp(-dt / sm) : 1;
        for (let i = 0; i < 3; i += 1) {
          const raw = (target[i]! - s.lookLast[i]!) / dt;
          s.lookVel[i] = s.lookVel[i]! + (raw - s.lookVel[i]!) * k;
          s.lookLast[i] = target[i]!;
        }
      }
      const mx = d.lookAheadMax;
      for (let i = 0; i < 3; i += 1) {
        const cap = Array.isArray(mx) && mx.length === 3 ? Math.max(0, num(mx[i], D.lookAheadMax)) : D.lookAheadMax;
        aim[i] = target[i]! + clampNum(s.lookVel[i]! * Math.max(0, num(la[i], 0)), -cap, cap);
      }
    } else s.lookLast = null;
    if (going) {
      s.pivot = [clampSource(src, aim[0], 0), clampSource(src, aim[1], 1), clampSource(src, aim[2], 2)];
    } else {
      const damping = num(d.damping, D.damping);
      const k = damping > 0 ? 1 - Math.exp(-dt / damping) : 1;
      const pv = s.pivot!;
      for (let i = 0; i < 3; i += 1) {
        const half = halfSource(src, i);
        const off = aim[i]! - pv[i]!;
        const want = off > half ? aim[i]! - half : off < -half ? aim[i]! + half : pv[i]!;
        pv[i] = clampSource(src, pv[i]! + (want - pv[i]!) * k, i);
      }
    }
    const o = s.trackOffset;
    const pv = s.pivot!;
    const dist = distSource(src, o);
    const { away } = this;
    if (dist === null) {
      pose.position[0] = pv[0]! + o[0] * away;
      pose.position[1] = pv[1]! + o[1] * away;
      pose.position[2] = pv[2]! + o[2] * away;
    } else {
      // Along the offset's direction (straight back along +Z for a camera placed on its target).
      const len = Math.hypot(o[0], o[1], o[2]);
      const u0 = len > 1e-9 ? o[0] / len : 0;
      const u1 = len > 1e-9 ? o[1] / len : 0;
      const u2 = len > 1e-9 ? o[2] / len : 1;
      pose.position[0] = pv[0]! + u0 * dist * away;
      pose.position[1] = pv[1]! + u1 * dist * away;
      pose.position[2] = pv[2]! + u2 * dist * away;
    }
  }

  /**
   * The region a track camera's target point is in — among the
   * regions for this camera (or for every track camera), the highest
   * priority, then the one entered last, then the first loaded. Entering is
   * noted per camera, so a region re-entered counts as entered last again.
   */
  private regionFor(s: CamState, target: V3, world: CameraWorld): string | null {
    let best: string | null = null;
    let bestPriority = -Infinity;
    let bestSerial = -1;
    const pos = scratch.regionPos;
    for (const [id, r] of this.regions) {
      if (r.camera !== undefined && r.camera !== s.id) continue;
      let inside = world.worldOf(id, pos, scratch.regionRot);
      if (inside) {
        for (let i = 0; i < 3 && inside; i += 1) {
          const size = r.size[i];
          // A region without a depth holds every depth.
          if (i === 2 && typeof size !== 'number') break;
          inside = Math.abs(target[i]! - pos[i]!) <= Math.max(0, num(size, 0)) / 2;
        }
      }
      if (!inside) {
        s.regionEntered.delete(id);
        continue;
      }
      let serial = s.regionEntered.get(id);
      if (serial === undefined) {
        serial = ++this.regionSerial;
        s.regionEntered.set(id, serial);
      }
      const pr = num(r.priority, 0);
      if (pr > bestPriority || (pr === bestPriority && serial > bestSerial)) {
        best = id;
        bestPriority = pr;
        bestSerial = serial;
      }
    }
    for (const id of s.regionEntered.keys()) if (!this.regions.has(id)) s.regionEntered.delete(id);
    return best;
  }

  /** The camera's own track settings, with a region's in their place (its bounds from where it is now). */
  private trackParams(s: CamState, rid: string | null, world: CameraWorld): TrackParams {
    const d = s.data;
    const r = rid !== null ? this.regions.get(rid) : undefined;
    if (r === undefined && s.ownParams !== null) return s.ownParams;
    const v3 = (v: readonly number[] | undefined): readonly number[] | null => (Array.isArray(v) && v.length === 3 ? v : null);
    const dz = v3(r?.deadZone) ?? v3(d.deadZone);
    const half: V3 = [0, 0, 0];
    for (let i = 0; i < 3; i += 1) half[i] = dz !== null ? Math.max(0, num(dz[i], 0)) / 2 : 0;
    const lo: V3 = [-Infinity, -Infinity, -Infinity];
    const hi: V3 = [Infinity, Infinity, Infinity];
    const at = scratch.regionPos;
    const haveAt = r !== undefined && rid !== null && world.worldOf(rid, at, scratch.regionRot);
    const fill = (out: V3, own: readonly number[] | null, region: readonly number[] | null): void => {
      for (let i = 0; i < 3; i += 1) {
        if (region !== null && haveAt) out[i] = Number.isFinite(region[i]) ? at[i]! + region[i]! : out[i]!;
        else if (own !== null && Number.isFinite(own[i])) out[i] = own[i]!;
      }
    };
    fill(lo, v3(d.boundsMin), v3(r?.boundsMin));
    fill(hi, v3(d.boundsMax), v3(r?.boundsMax));
    const dist = r !== undefined && typeof r.distance === 'number' && Number.isFinite(r.distance) ? Math.max(0.1, r.distance) : null;
    const out = { half, lo, hi, dist };
    if (r === undefined) s.ownParams = out;
    return out;
  }

  /**
   * The pose a camera's rig gives from the world as it is, without input or
   * damping (the editor's frustum preview uses the same maths as Play); null
   * when there is no such camera.
   */
  previewPose(id: string, world: CameraWorld): CameraPose | null {
    const s = this.cams.get(String(id));
    if (s === undefined) return null;
    s.pivot = null;
    s.follows = s.target;
    resetPullIn(s.pull);
    if (s.first !== null) headFirstPerson(s, s.first, world, scratch.tmpPos, scratch.tmpRot);
    this.evaluate(s, world, this.dt);
    return copyPose(s.pose, newPose());
  }

  /** The resolved view between the last two steps (`alpha` 0–1) into `position`/`rotation`; the lens it is drawn through in the viewport's shape. */
  readInterpolated(alpha: number, position: number[], rotation: number[]): DrawnLens {
    const { prev, curr } = this;
    const lens = interpolateCameraPose(prev, curr, alpha, position, rotation, this.lensOut, scratch.tmpQ);
    if (prev.across > 0 || curr.across > 0) lens.fovY = fittedFov(lens.fovY, prev.across + (curr.across - prev.across) * clampNum(alpha, 0, 1), this.aspect);
    return lens;
  }

  /** Whether the brain has resolved a view yet (it has stepped once). */
  hasView(): boolean {
    return this.started;
  }

  /** The committed view's pose: to read at once, the next step writes into it (`view()` is a copy). */
  get pose(): Readonly<CameraPose> {
    return this.curr;
  }

  /** The live camera as it stands (null: none is live). */
  get onAir(): Readonly<CamState> | null {
    return this.liveId === null ? null : (this.cams.get(this.liveId) ?? null);
  }

  /** The object the live camera follows (null: none). */
  get follows(): string | null {
    return this.onAir?.follows ?? null;
  }

  /** Where a first person view looks along the ground, without what shakes it (degrees; null: another view, or one that is still being changed to). */
  get heading(): number | null {
    const live = this.onAir;
    return live !== null && live.first !== null && this.blend === null ? live.yaw : null;
  }

  /** The committed view (observers, digests). */
  view(): CameraViewInfo {
    const c = this.curr;
    const b = this.blend;
    const live = this.onAir;
    const { follows, heading } = this;
    return {
      live: this.liveId,
      blend: b === null ? null : { from: b.fromLive ? b.fromId : null, progress: clampNum(b.steps / b.total, 0, 1), style: b.style },
      position: [c.position[0], c.position[1], c.position[2]],
      rotation: [c.rotation[0], c.rotation[1], c.rotation[2], c.rotation[3]],
      fovY: c.fovY,
      near: c.near,
      far: c.far,
      letterbox: c.letterbox,
      shake: this.lastShake,
      ...(this.occl.view !== null ? { occlusion: this.occl.view } : {}),
      ...([...this.cams.values()].some((s) => s.occlusion === 'seeThrough' || s.occlusion === 'cutAway') ? { seeThroughLoaded: true as const } : {}),
      ...(this.occl.exposure !== null ? { exposure: this.occl.exposure } : {}),
      ...([...this.cams.values()].some((s) => s.exposure !== null) ? { autoExposureLoaded: true as const } : {}),
      // The live track camera's region, while regions are loaded.
      ...(this.regions.size > 0 && live?.data.rig === 'track' ? { region: live.region } : {}),
      // The object the live camera follows, when it has one.
      ...(follows !== null ? { target: follows } : {}),
      ...(this.occl.focus !== null ? { focus: this.occl.focus } : {}),
      ...(this.occl.leftOut.ids !== null ? { leftOut: this.occl.leftOut.ids } : {}),
      ...(heading !== null ? { heading } : {}),
      ...(this.occl.at !== null ? { at: this.occl.at } : {}),
    };
  }

  /** The viewport the host reported (0 × 0 until it does). */
  viewportSize(): { width: number; height: number; aspect: number } {
    return { width: this.viewport.width, height: this.viewport.height, aspect: this.aspect };
  }
}
