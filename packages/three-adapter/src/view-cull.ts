/**
 * Culling inside one draw: the members of an instanced batch, the copies of
 * an instance-set chunk and the objects merged into a static cell are tested
 * against the view one by one, and only those in view are drawn by the view's
 * pass.
 *
 * three culls a whole object by its bounding sphere, so a batch or a merged
 * cell that is partly on screen draws all of its content: in the village class
 * the automatic batches drew 108k triangles a frame of which 26k were in view
 * (their members are spread over the scene), and `?batching=off` was faster on
 * a GPU-bound frame.
 *
 * One draw serves several passes in a frame (the view, the shadow maps, a
 * probe), and the buffers it reads are written once per frame for all of them.
 * So nothing is removed from the draw's data: its content is put in an order
 * where what the view sees comes first (instance matrices, or a merged cell's
 * index), and the draw's count is chosen per pass right before it is drawn
 * (`onBeforeRender`): the view's camera draws the leading part, every other
 * camera (a shadow map, which needs off-screen casters too) draws all of it.
 * A draw is put in order again only when what is in view changed, so a still
 * camera writes nothing.
 *
 * The view is the camera the host draws the frame with (or the cameras: a split
 * screen's pictures are drawn from the one scene, and what any of them sees
 * leads the draw); a camera that is not one of them, or one moved since it was
 * culled, draws everything (never too little).
 */
import * as THREE from 'three';

import { aimOf, seenFrustum, seenOf } from './aimed-camera';
import { FAR_DEPTH_SPLIT } from './far-depth';
import { hearersOf, type MoveHearer } from './object-news';
import { frameTurns } from '@thirdlight/shared';

import type { BatchMembership } from './batching';

/**
 * `camera.userData[STATIC_SHADOW_CAMERA_KEY]`: the camera of a cached static
 * shadow map. It is drawn rarely and kept, so what it draws must not depend on
 * the view: an instance set draws every copy at its most detailed level there.
 */
export const STATIC_SHADOW_CAMERA_KEY = '__tlStaticShadowCamera';

/** `object.userData[VIEW_CULL_KEY]`: the drawable culls inside its draw ({@link ViewCullable}). */
export const VIEW_CULL_KEY = '__tlViewCull';

/** A draw whose content is culled one item at a time. */
export interface ViewCullable {
  /** Bring the draw's order and in-view count up to date for `view` (nothing to do when neither changed); true when it was put in order again. */
  cull(view: CullView): boolean;
  /**
   * Culled through this one instead of on its own (an instance-set chunk culls its draws: one check a frame for
   * all of them while neither the view nor the chunk changed; a batch goes with all others of its scene).
   */
  readonly group?: ViewCullable;
  /** The draws it culls, one that culls several (absent: it is one). */
  readonly size?: number;
  /**
   * Whether `view`, whose guarded twin was taken again, needs of it just what it needed when it was last culled: then it
   * is left to rest once more. Asked of one that is {@link ViewCullRest.still} (absent: it is culled for every such view).
   */
  asBefore?(view: CullView): boolean;
  /**
   * Kept by a draw culled for the guarded view alone: once it says it is `still`, it is asked again only in its turn
   * (one frame in {@link VIEW_REST_TURNS}), when it may be needed otherwise for a guarded view taken again
   * ({@link ViewCullable.asBefore}), or when it moved.
   */
  readonly rest?: ViewCullRest;
}

/** A draw culled through `group`, and how many copies of it the view sees (what a frame's probe reads). Of one class, as there are hundreds. */
export class CulledWithGroup implements ViewCullable {
  constructor(
    readonly group: ViewCullable,
    private readonly seen: () => number,
  ) {}

  cull(): boolean {
    return false;
  }

  get inView(): number {
    return this.seen();
  }
}

/** See {@link ViewCullable.rest}. */
export interface ViewCullRest {
  /** Nothing of it changed when it was last culled (it says otherwise itself the moment something does). */
  still: boolean;
  /** Set each frame it is in the scene, culled or left to rest (its owner takes it back). */
  visited: boolean;
  /**
   * Another number whenever what it holds may have changed: raised by its owner (at each cull), and here when it comes
   * into the scene or leaves it. Who reads what it holds has to only then.
   */
  news: number;
  /** Which of the view's parts it is culled with ({@link CullView.parts}, {@link nextGuardPart}; absent: none). */
  readonly part?: number;
}

/**
 * A resting draw is looked at once in this many frames of a common display, and in as many more of a faster one
 * ({@link restTurns}): what changes on it without a word (another material) is seen then.
 */
export const VIEW_REST_TURNS = 4;

/** In how many frames a resting draw is looked at once now. */
export function restTurns(): number {
  return VIEW_REST_TURNS * frameTurns.of;
}

/** Where a sphere stands against the view: outside, crossing a plane, or wholly inside. */
export const SphereSide = { Outside: 0, Crossing: 1, Inside: 2 } as const;
export type SphereSide = (typeof SphereSide)[keyof typeof SphereSide];

/**
 * Where the key light's shadow maps take casters from in a frame: the point they follow, the light's direction (unit)
 * and the farthest across the light (m) any of their texels lies from that point. A caster farther across the light
 * casts into neither map; casters near the eye are kept as well (the lamps' shadows round the view).
 */
export interface ShadowCover {
  readonly point: readonly [number, number, number];
  readonly direction: readonly [number, number, number];
  readonly across: number;
  /** The farthest across the light (m) the map that draws moving casters reaches (absent: `across`). */
  readonly moving?: number;
  /** The points of further maps that lie as far and along the same direction (of pictures seen from far off `point`; absent: none). */
  readonly beside?: readonly (readonly [number, number, number])[];
}

const acrossSqFrom = (p: readonly [number, number, number], d: readonly [number, number, number], x: number, y: number, z: number): number => {
  const px = x - p[0], py = y - p[1], pz = z - p[2];
  const along = px * d[0] + py * d[1] + pz * d[2];
  return Math.max(0, px * px + py * py + pz * pz - along * along);
};

/** How far across the light (m) the point (x, y, z) lies from the line through `cover`'s point along its direction (the nearest of its points). */
export function acrossLight(cover: ShadowCover, x: number, y: number, z: number): number {
  let least = acrossSqFrom(cover.point, cover.direction, x, y, z);
  if (cover.beside !== undefined) for (const p of cover.beside) least = Math.min(least, acrossSqFrom(p, cover.direction, x, y, z));
  return Math.sqrt(least);
}

/** How far the points of `now` lie from those of `was` at most (endless: there are more of them, or fewer). */
function coverMoved(was: ShadowCover, now: ShadowCover): number {
  const [a, b] = [was.beside ?? [], now.beside ?? []];
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  const apart = (p: readonly number[], q: readonly number[]): number => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
  return a.reduce((most, p, i) => Math.max(most, apart(p, b[i]!)), apart(was.point, now.point));
}

/** Relative difference of a camera matrix entry below which the view counts as unchanged (far below a texel). */
const VIEW_SAME_TOLERANCE = 1e-9;

/** A frame draws the scene through so many cameras at most (one, or one for each picture of a split screen). */
export const MOST_VIEWS = 4;
/** The numbers of an eye (x, y, z), and of a camera's six planes. */
export const EYE = 3;
export const PLANES = 24;
/** Where a camera's planes hold the far one, and after it the near one: those before go through its eye (three's order). */
export const FAR_PLANE = 16;

const _frustum = new THREE.Frustum();
/** Where a view stood that goes on: its eye and its planes. */
const _was = { eye: new Float64Array(EYE), planes: new Float64Array(PLANES) };

/** Adds to `gone` how far a view of one camera went from {@link _was} to where it is now ({@link CullView.gone}). */
function addWay({ eyes, planes }: { readonly eyes: Float64Array; readonly planes: Float64Array }, gone: { way: number; turned: number; ranged: number }): void {
  const { eye, planes: was } = _was;
  let turned = 0;
  let ranged = 0;
  for (let i = 0; i < PLANES; i += 4) {
    const dx = planes[i]! - was[i]!, dy = planes[i + 1]! - was[i + 1]!, dz = planes[i + 2]! - was[i + 2]!;
    turned = Math.max(turned, dx * dx + dy * dy + dz * dz);
    // How far the far and the near plane lie from the eye (the others go through it).
    if (i < FAR_PLANE) continue;
    const before = was[i]! * eye[0]! + was[i + 1]! * eye[1]! + was[i + 2]! * eye[2]! + was[i + 3]!;
    const after = planes[i]! * eyes[0]! + planes[i + 1]! * eyes[1]! + planes[i + 2]! * eyes[2]! + planes[i + 3]!;
    ranged = Math.max(ranged, Math.abs(after - before));
  }
  gone.way += Math.hypot(eyes[0]! - eye[0]!, eyes[1]! - eye[1]!, eyes[2]! - eye[2]!);
  gone.turned += Math.sqrt(turned);
  gone.ranged += ranged;
}

/** One camera as it was culled for: its matrices, and where in its picture its view had its middle and what of it was seen. */
class TakenCamera {
  camera: THREE.Camera | null = null;
  /** The camera's matrices as culled (view and projection). */
  readonly snap = new Float64Array(32);
  private readonly aim = new THREE.Vector2();
  /** What was seen of the picture ({@link SeenPart.stamp}). */
  private part = 0;

  take(camera: THREE.Camera): void {
    this.camera = camera;
    this.snap.set(camera.matrixWorldInverse.elements, 0);
    this.snap.set(camera.projectionMatrix.elements, 16);
    this.aim.copy(aimOf(camera));
    this.part = seenOf(camera)?.stamp ?? 0;
  }

  /**
   * The same view as culled, within {@link VIEW_SAME_TOLERANCE}: a camera blended between two equal steps
   * comes out a rounding error apart every other frame (seen: 6e-17 on the village class's still camera), which
   * must not cull everything again.
   */
  same(camera: THREE.Camera): boolean {
    const v = camera.matrixWorldInverse.elements;
    const s = this.snap;
    for (let k = 0; k < 16; k += 1) if (Math.abs(s[k]! - v[k]!) > VIEW_SAME_TOLERANCE * (1 + Math.abs(v[k]!))) return false;
    return this.sameLens(camera);
  }

  /** The same projection as culled, within the same tolerance. */
  sameLens(camera: THREE.Camera): boolean {
    const p = camera.projectionMatrix.elements;
    const s = this.snap;
    if (!this.aim.equals(aimOf(camera)) || this.part !== (seenOf(camera)?.stamp ?? 0)) return false;
    // A view offset's shift (the temporal upscale's sub-pixel jitter, set only while the frame draws) is not a new view.
    const shifted = (camera as THREE.PerspectiveCamera).view?.enabled === true;
    for (let k = 0; k < 16; k += 1) {
      if (shifted && (k === 8 || k === 9)) continue;
      if (Math.abs(s[16 + k]! - p[k]!) > VIEW_SAME_TOLERANCE * (1 + Math.abs(p[k]!))) return false;
    }
    return true;
  }

  depth(x: number, y: number, z: number): number {
    const m = this.snap;
    return -(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!);
  }
}

/**
 * What a frame is culled for: its camera, frustum planes and a stamp that changes with it.
 *
 * The pictures of a split screen are drawn from one scene, so what the draws hold is decided once for all of them: what
 * any of the cameras sees is in view, and how near something is counts from the camera nearest to it. Each picture's own
 * pass then leaves out what only the others see (a whole draw by its bounds, a copy on the graphics card).
 */
export class CullView {
  /** The first of the cameras (null: no view, every draw draws all of its content). */
  camera: THREE.Camera | null = null;
  /** The cameras it was culled for. */
  count = 0;
  /** Changes whenever the view changes (a draw culled at another stamp is out of date). */
  stamp = 0;
  /** The stamp at which every draw whose instances lie in one list of many draws' (batch-members.ts) was in order: it need not note that itself. */
  settled = -1;
  /** The six planes of what each camera sees (normal xyz, constant), pointing inwards (a compute pass tests copies against them too). */
  readonly planes = new Float64Array(PLANES * MOST_VIEWS);
  protected readonly taken = Array.from({ length: MOST_VIEWS }, () => new TakenCamera());
  /** Each camera's world position as culled (levels of detail are picked from them), and how many there are (without a view: as of the last). */
  readonly eyes = new Float64Array(EYE * MOST_VIEWS);
  eyeCount = 1;
  /** The largest zoom of the cameras' lenses. */
  zoom = 1;
  /** Where the key light's maps take casters this frame (null: no key light shadow: casters are not bounded by it). */
  shadowCover: ShadowCover | null = null;
  /** Whether any shadowed local light exists this frame (offscreen static casters must stay visible to dynamic passes). */
  hasLocalShadows = false;
  /** Timestamp captured once per {@link ViewCuller.update} call (0 when unset). */
  now = 0;
  /**
   * How far the view has gone on, ever since (each only grows): the way of its eye (m), how far its planes turned (as the
   * tips of their normals went), and how far the near and the far one moved toward the eye or from it (m). `cuts` counts
   * what these do not tell: another camera, several, a lens without a vanishing point. What was found for the view may
   * stand while it goes on (view-slack.ts).
   */
  readonly gone = { way: 0, turned: 0, ranged: 0, cuts: 0 };

  /**
   * The same view held still while the camera stays near where it was taken ({@link GuardedView}; null: none is
   * kept). What only decides whether something may be needed reads it, so it decides again when the camera left the
   * guard band and not on every frame it moves.
   */
  guard: GuardedView | null = null;
  /** More of them, each for a part of the many that are culled for one ({@link ViewCullRest.part}): not all are taken again in one picture. */
  parts: readonly GuardedView[] = [];
  /** How far (metres) an eye may have moved since this view was taken: what is measured from the eyes is grown by it. */
  readonly guardM: number = 0;
  /** And how far (radians) it may have turned: a sphere is grown by that of its distance as well. */
  readonly guardRad: number = 0;

  /** The guarded view for what is culled with `part` (null: none is kept). */
  guardFor(part: number | undefined): GuardedView | null {
    return (part === undefined ? undefined : this.parts[part]) ?? this.guard;
  }

  /** The key light's cover and local-shadow presence for this frame; a change makes every draw cull again (a new stamp). */
  setShadowCover(cover: ShadowCover | null, hasLocalShadows = false): void {
    const was = this.shadowCover;
    const localChanged = this.hasLocalShadows !== hasLocalShadows;
    this.shadowCover = cover;
    this.hasLocalShadows = hasLocalShadows;
    if (was === cover && !localChanged) return;
    const same = was !== null && cover !== null && was.across === cover.across && coverMoved(was, cover) === 0 && [0, 1, 2].every((k) => was.direction[k] === cover.direction[k]);
    if (!same || localChanged) this.stamp += 1;
  }

  /** The frame's view is `cameras` (one, or several) as they are now; true when that changed what is in view. */
  set(cameras: THREE.Camera | readonly THREE.Camera[]): boolean {
    const of = (cameras as THREE.Camera).isCamera === true ? null : (cameras as readonly THREE.Camera[]);
    const count = of === null ? 1 : Math.min(MOST_VIEWS, of.length);
    let same = count === this.count;
    for (let i = 0; i < count && same; i += 1) {
      const camera = of === null ? (cameras as THREE.Camera) : of[i]!;
      same = camera === this.taken[i]!.camera && this.taken[i]!.same(camera);
    }
    if (same) return false;
    const goesOn = count === 1 && this.count === 1 && this.camera === (of === null ? cameras : of[0]) && (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    if (goesOn) {
      _was.eye.set(this.eyes.subarray(0, EYE));
      _was.planes.set(this.planes.subarray(0, PLANES));
    }
    this.count = count;
    this.eyeCount = Math.max(1, count);
    this.zoom = 0;
    for (let i = 0; i < count; i += 1) this.take(i, of === null ? (cameras as THREE.Camera) : of[i]!);
    if (goesOn) addWay(this, this.gone);
    else this.gone.cuts += 1;
    for (let i = count; i < MOST_VIEWS; i += 1) this.taken[i]!.camera = null;
    this.camera = this.taken[0]!.camera;
    this.stamp += 1;
    return true;
  }

  protected take(view: number, camera: THREE.Camera): void {
    this.taken[view]!.take(camera);
    const w = camera.matrixWorld.elements;
    for (let k = 0; k < EYE; k += 1) this.eyes[view * EYE + k] = w[12 + k]!;
    this.zoom = Math.max(this.zoom, (camera as THREE.PerspectiveCamera).zoom ?? 1);
    seenFrustum(camera, _frustum);
    for (let i = 0; i < 6; i += 1) {
      const p = _frustum.planes[i]!;
      const at = view * PLANES + i * 4;
      this.planes[at] = p.normal.x;
      this.planes[at + 1] = p.normal.y;
      this.planes[at + 2] = p.normal.z;
      this.planes[at + 3] = p.constant;
    }
  }

  /** No view: every draw draws all of its content. */
  clear(): void {
    this.now = 0;
    if (this.camera === null) return;
    this.camera = null;
    this.count = 0;
    for (const t of this.taken) t.camera = null;
    this.gone.cuts += 1;
    this.stamp += 1;
  }

  /** The camera number `view` (null: there are not so many). */
  cameraOf(view: number): THREE.Camera | null {
    return this.taken[view]?.camera ?? null;
  }

  /** The cameras it was culled for, the first picture's first. */
  camerasInto(out: THREE.Camera[]): THREE.Camera[] {
    out.length = this.count;
    for (let i = 0; i < this.count; i += 1) out[i] = this.taken[i]!.camera!;
    return out;
  }

  /** Whether `camera`, as it is now, is one the draws were culled for. */
  is(camera: THREE.Camera): boolean {
    return this.viewOf(camera) >= 0;
  }

  /** Which of the cameras it was culled for `camera`, as it is now, is (-1: none). */
  viewOf(camera: THREE.Camera): number {
    for (let i = 0; i < this.count; i += 1) {
      const t = this.taken[i]!;
      if (t.camera === camera) return t.same(camera) ? i : -1;
    }
    return -1;
  }

  /** How far ahead of the camera a world point is (view-space depth, metres): of several cameras, the one it is least far ahead of. */
  depth(x: number, y: number, z: number): number {
    let least = this.taken[0]!.depth(x, y, z);
    for (let i = 1; i < this.count; i += 1) {
      const d = this.taken[i]!.depth(x, y, z);
      // What is behind one camera is drawn by another's pass.
      if (least < 0 ? d > least : d >= 0 && d < least) least = d;
    }
    return least;
  }

  /** How far (metres, squared) a world point is from the eye nearest to it. */
  nearSq(x: number, y: number, z: number): number {
    const e = this.eyes;
    let least = Infinity;
    for (let i = 0; i < this.eyeCount * EYE; i += EYE) {
      const dx = x - e[i]!, dy = y - e[i + 1]!, dz = z - e[i + 2]!;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < least) least = d;
    }
    return least;
  }

  /** The farthest (metres, squared) an eye has moved from where `from` had it (`Infinity`: they are not as many). */
  movedSq(from: { readonly eyes: Float64Array; readonly count: number }): number {
    if (from.count !== this.eyeCount) return Infinity;
    const e = this.eyes;
    let most = 0;
    for (let i = 0; i < this.eyeCount * EYE; i += EYE) {
      const dx = e[i]! - from.eyes[i]!, dy = e[i + 1]! - from.eyes[i + 1]!, dz = e[i + 2]! - from.eyes[i + 2]!;
      most = Math.max(most, dx * dx + dy * dy + dz * dz);
    }
    return most;
  }

  /** The square of how far `x z` is from the nearest eye across the ground (the height left out). */
  acrossSq(x: number, z: number): number {
    const e = this.eyes;
    let least = Infinity;
    for (let i = 0; i < this.eyeCount * EYE; i += EYE) {
      const dx = x - e[i]!, dz = z - e[i + 2]!;
      const d = dx * dx + dz * dz;
      if (d < least) least = d;
    }
    return least;
  }

  /** Where a world-space sphere stands against the view: of several cameras, as the one that sees most of it. */
  side(x: number, y: number, z: number, r: number): SphereSide {
    let most = this.sideOf(0, x, y, z, r);
    for (let i = 1; i < this.count && most !== SphereSide.Inside; i += 1) most = Math.max(most, this.sideOf(i, x, y, z, r)) as SphereSide;
    return most;
  }

  /** Where it stands against what the camera number `view` sees. */
  sideOf(view: number, x: number, y: number, z: number, r: number): SphereSide {
    const pl = this.planes;
    let side: SphereSide = SphereSide.Inside;
    for (let i = view * PLANES, end = i + PLANES; i < end; i += 4) {
      const d = pl[i]! * x + pl[i + 1]! * y + pl[i + 2]! * z + pl[i + 3]!;
      if (d < -r) return SphereSide.Outside;
      if (d < r) side = SphereSide.Crossing;
    }
    return side;
  }
}

/** How far the eye may move (metres), and the view turn (radians), before what is decided for a guarded view is decided again. */
const GUARD_M = 0.75;
const GUARD_RAD = 0.06;
/**
 * How far the far plane may move (metres) meanwhile: over a voxel world it follows the near field's reach from the eye
 * (`far-depth.ts`), so it moves with every step, by up to this within the guard's own metres.
 */
const GUARD_FAR_M = GUARD_M / FAR_DEPTH_SPLIT;

/**
 * The angle (radians) by which the plane of a view farthest from where it was has turned: its camera turned, its lens
 * zoomed, its middle was moved in the picture, or another part of it is seen. A place's distance from a plane through the
 * eye changes by no more than that angle's share of how far away it is.
 */
function planesTurned(was: ArrayLike<number>, now: ArrayLike<number>, view: number): number {
  let least = 1;
  for (let k = view * PLANES, end = k + PLANES; k < end; k += 4) least = Math.min(least, was[k]! * now[k]! + was[k + 1]! * now[k + 1]! + was[k + 2]! * now[k + 2]!);
  return Math.acos(least);
}

/**
 * The frame's view as it was when a camera last left the guard band round it: {@link side} is asked of spheres
 * grown by what the camera may have moved and turned since, so nothing the view now sees is ever called outside, and
 * nothing it does not see wholly is called inside. For decisions that may err towards drawing (a table row the GPU
 * culls exactly); a draw whose own list is what the view sees reads the exact view.
 */
export class GuardedView extends CullView {
  override readonly guardM = GUARD_M;
  override readonly guardRad = GUARD_RAD;
  /** Each camera's depth range when the view was taken. */
  private readonly ranges = new Float64Array(2 * MOST_VIEWS);
  private readonly cameras: THREE.Camera[] = [];

  constructor(private readonly exact: CullView) {
    super();
  }

  /**
   * After the exact view was set for the frame: taken again when one of its cameras left the guard band. Returns how much
   * of the band is used up (0: it was taken now, 1: at its edge).
   */
  follow(): number {
    const e = this.exact;
    this.now = e.now;
    if (e.camera === null) {
      this.clear();
      return 0;
    }
    const used = this.used();
    if (used <= 1) return used;
    this.again();
    return 0;
  }

  /** Taken again as the exact view is now. */
  again(): void {
    const e = this.exact;
    this.cameras.length = 0;
    for (let i = 0; i < e.count; i += 1) this.cameras.push(e.cameraOf(i)!);
    this.set(this.cameras);
    this.setShadowCover(e.shadowCover, e.hasLocalShadows);
  }

  protected override take(view: number, camera: THREE.Camera): void {
    super.take(view, camera);
    const { near, far } = camera as THREE.PerspectiveCamera;
    this.ranges[view * 2] = near;
    this.ranges[view * 2 + 1] = far;
    this.planes[view * PLANES + FAR_PLANE + 3]! += GUARD_FAR_M;
  }

  override viewOf(camera: THREE.Camera): number {
    return this.exact.viewOf(camera);
  }

  override sideOf(view: number, x: number, y: number, z: number, r: number): SphereSide {
    const e = view * EYE;
    const dx = x - this.eyes[e]!, dy = y - this.eyes[e + 1]!, dz = z - this.eyes[e + 2]!;
    const grown = r + GUARD_M + GUARD_RAD * Math.sqrt(dx * dx + dy * dy + dz * dz);
    const side = super.sideOf(view, x, y, z, grown);
    if (side !== SphereSide.Inside) return side;
    // The far plane is kept moved out by its part of the band; it may as well have come in by it.
    const pl = this.planes;
    const far = view * PLANES + FAR_PLANE;
    const beforeFar = pl[far]! * x + pl[far + 1]! * y + pl[far + 2]! * z + pl[far + 3]!;
    return beforeFar < grown + 2 * GUARD_FAR_M ? SphereSide.Crossing : side;
  }

  /**
   * How much of the band round this view the cameras of the exact one have used up, its lens and the key light's cover
   * too: 1 at its edge, more or no number at all past it.
   */
  private used(): number {
    const e = this.exact;
    if (e.count !== this.count || e.hasLocalShadows !== this.hasLocalShadows) return Infinity;
    let most = coverUsed(this.shadowCover, e.shadowCover);
    for (let i = 0; i < e.count; i += 1) most = Math.max(most, this.usedBy(i));
    return most;
  }

  private usedBy(view: number): number {
    const e = this.exact;
    const camera = e.cameraOf(view)!;
    if (camera !== this.cameraOf(view)) return Infinity;
    const { near, far } = camera as THREE.PerspectiveCamera;
    if (near !== this.ranges[view * 2]) return Infinity;
    // (The sides of a view without a vanishing point do not go through its eye: another lens moves them without turning them.)
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera !== true && !this.taken[view]!.sameLens(camera)) return Infinity;
    const at = view * EYE;
    const way = Math.hypot(e.eyes[at]! - this.eyes[at]!, e.eyes[at + 1]! - this.eyes[at + 1]!, e.eyes[at + 2]! - this.eyes[at + 2]!);
    return Math.max(Math.abs(far - this.ranges[view * 2 + 1]!) / GUARD_FAR_M, way / GUARD_M, planesTurned(this.planes, e.planes, view) / GUARD_RAD);
  }
}

/** How much of the guard's metres the place where the key light takes casters has used up (its point's shift and its direction's, at its reach). */
function coverUsed(was: ShadowCover | null, now: ShadowCover | null): number {
  if (was === now) return 0;
  if (was === null || now === null || was.across !== now.across || was.moving !== now.moving) return Infinity;
  const p = coverMoved(was, now);
  const d = Math.hypot(was.direction[0] - now.direction[0], was.direction[1] - now.direction[1], was.direction[2] - now.direction[2]);
  return (p + d * was.across) / GUARD_M;
}

/** In how many parts what rests is culled ({@link CullView.parts}). */
const GUARD_PARTS = 4;
/** Where in its band a view counts as leaving it when it is asked whether several will at once: no two pictures go on by quite the same. */
const NEARLY_OUT = 0.95;
/** The share of what the views' bands use up that is taken again in each picture of a fast turn (a little less than all: some last for one picture more). */
const EVENLY = 0.9;
let partsGiven = 0;

/** The part of the next one that asks for one: they are dealt out in turn, so that each part has about as much to do. */
export function nextGuardPart(): number {
  partsGiven = (partsGiven + 1) % GUARD_PARTS;
  return partsGiven;
}

/**
 * The guarded views of one exact view: one for each part of what rests, and the one whatever else asks reads.
 *
 * What was decided for a guarded view is decided again in the picture in which it is taken again. With one for all, that
 * picture had everything to do at once and came late, several times a second while a player walks and in every third
 * picture while they turn. So each part has its own, and one is taken before it has to be where several would leave their
 * bands in the same picture. A view that turns fast leaves more than one behind in a picture: as even a number as can be.
 */
class GuardParts {
  readonly parts: readonly GuardedView[];
  /** (Never taken early: it counts for when the others are.) */
  readonly other: GuardedView;
  private readonly all: readonly GuardedView[];
  private readonly used: Float64Array;
  private readonly sorted: Float64Array;
  /** Each one's stamp in the last picture, and whether it is still that. */
  private readonly stamps: Float64Array;
  private readonly held: Uint8Array;

  constructor(exact: CullView) {
    this.parts = Array.from({ length: GUARD_PARTS }, () => new GuardedView(exact));
    this.other = new GuardedView(exact);
    this.all = [...this.parts, this.other];
    this.used = new Float64Array(this.all.length);
    this.sorted = new Float64Array(this.all.length);
    this.stamps = new Float64Array(this.all.length).fill(-1);
    this.held = new Uint8Array(this.all.length);
  }

  /** Once a picture, after the exact view was set for it. */
  follow(): void {
    const { all, used } = this;
    let grown = 0;
    let taken = 0;
    for (let i = 0; i < all.length; i += 1) {
      const { stamp } = all[i]!;
      const now = all[i]!.follow();
      if (all[i]!.stamp !== stamp) taken += 1;
      else grown = Math.max(grown, now - used[i]!);
      used[i] = now;
    }
    // One in a picture is enough while a band lasts for as many pictures as there are views; a fast turn needs more.
    const each = Math.max(1, Math.round(EVENLY * all.length * grown));
    while (taken < each && this.crowded(grown, each)) {
      let most = 0;
      for (let i = 1; i < this.parts.length; i += 1) if (used[i]! > used[most]!) most = i;
      if (used[most] === 0) break;
      all[most]!.again();
      used[most] = 0;
      taken += 1;
    }
    for (let i = 0; i < all.length; i += 1) {
      const { stamp } = all[i]!;
      this.held[i] = stamp === this.stamps[i] ? 1 : 0;
      this.stamps[i] = stamp;
    }
  }

  /** Whether the view of `part` (absent: the one of whatever else asks) is the one of the picture before. */
  heldFor(part: number | undefined): boolean {
    return this.held[part ?? GUARD_PARTS] === 1;
  }

  /** Whether more of them will have left their bands within some pictures than are taken by then at `each` in one, when every picture uses up `grown` of a band. */
  private crowded(grown: number, each: number): boolean {
    if (!(grown > 0)) return false;
    const { sorted } = this;
    sorted.set(this.used);
    sorted.sort();
    for (let k = each; k < sorted.length; k += 1) if (sorted[sorted.length - 1 - k]! + Math.floor(k / each) * grown > NEARLY_OUT) return true;
    return false;
  }
}

/** The largest axis scale of a column-major 4×4 matrix (three's bound for a transformed sphere). */
export function maxScaleOf(e: ArrayLike<number>, o = 0): number {
  const sx = e[o]! * e[o]! + e[o + 1]! * e[o + 1]! + e[o + 2]! * e[o + 2]!;
  const sy = e[o + 4]! * e[o + 4]! + e[o + 5]! * e[o + 5]! + e[o + 6]! * e[o + 6]!;
  const sz = e[o + 8]! * e[o + 8]! + e[o + 9]! * e[o + 9]! + e[o + 10]! * e[o + 10]!;
  return Math.sqrt(Math.max(sx, sy, sz));
}

export interface ViewCullDiagnostics {
  /** Draws culled inside. */
  readonly draws: number;
  /** Draws put in order again in the last frame (what the view sees changed). */
  readonly reorders: number;
}

const NONE: readonly ViewCullable[] = [];

/**
 * The draws culled inside, and the frame's view. It hears from the render
 * graph what enters and leaves the scene (an instance set's chunks); the
 * batcher adds its batches and merged cells itself.
 */
export class ViewCuller implements BatchMembership {
  readonly view = new CullView();
  private readonly guards = new GuardParts(this.view);
  private readonly items = new Set<ViewCullable>();
  /** Whose turn it is among the draws at rest. */
  private turn = 0;
  private readonly byRoot = new Map<THREE.Object3D, ViewCullable[]>();
  /** How many listed objects hold each cullable found below them (a chunk's group: one per draw). */
  private readonly listings = new Map<ViewCullable, number>();
  private reorders = 0;
  private lastReorders = 0;

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /** (Culled through its {@link ViewCullable.group}, which stays, where it has one.) */
  add(c: ViewCullable): void {
    this.items.add(c.group ?? c);
  }

  remove(c: ViewCullable): void {
    this.items.delete(c);
  }

  listed(o: THREE.Object3D): void {
    if (this.byRoot.has(o)) return;
    const list: ViewCullable[] = [];
    o.traverse((x) => {
      const found = x.userData[VIEW_CULL_KEY] as ViewCullable | undefined;
      if (found === undefined) return;
      const c = found.group ?? found;
      list.push(c);
      this.items.add(c);
      this.listings.set(c, (this.listings.get(c) ?? 0) + 1);
      if (c.rest !== undefined) c.rest.news += 1;
    });
    if (list.length > 0) this.byRoot.set(o, list);
  }

  unlisted(o: THREE.Object3D): void {
    const list = this.byRoot.get(o);
    if (list === undefined) return;
    this.byRoot.delete(o);
    for (const c of list) {
      // A group stays while any of its members is listed.
      const left = (this.listings.get(c) ?? 1) - 1;
      if (left > 0) {
        this.listings.set(c, left);
        continue;
      }
      this.listings.delete(c);
      this.items.delete(c);
      if (c.rest === undefined) continue;
      c.rest.visited = false;
      c.rest.news += 1;
    }
  }

  moved(o: THREE.Object3D): void {
    stirAll(this.byRoot.get(o) ?? NONE);
  }

  hears(o: THREE.Object3D, into: MoveHearer[]): void {
    const list = this.byRoot.get(o);
    if (list !== undefined) into.push({ moved: () => stirAll(list) });
  }

  dropped(): void {
    // Nothing kept of a drawable not in the scene.
  }

  /** Cull every draw for the frame drawn with `cameras` (after the world matrices and the batches are current). */
  update(cameras: THREE.Camera | readonly THREE.Camera[]): void {
    this.reorders = 0;
    this.view.now = this.clock();
    this.view.set(cameras);
    this.view.guard = this.guards.other;
    this.view.parts = this.guards.parts;
    this.guards.follow();
    const turns = restTurns();
    this.turn = (this.turn + 1) % turns;
    let turn = this.turn;
    for (const c of this.items) {
      const { rest } = c;
      if (rest !== undefined) {
        rest.visited = true;
        turn = turn === 0 ? turns - 1 : turn - 1;
        if (rest.still && turn !== 0 && (this.guards.heldFor(rest.part) || c.asBefore?.(this.view) === true)) continue;
      }
      if (c.cull(this.view)) this.reorders += 1;
    }
    this.lastReorders = this.reorders;
  }

  diagnostics(): ViewCullDiagnostics {
    let draws = 0;
    for (const c of this.items) draws += c.size ?? 1;
    return { draws, reorders: this.lastReorders };
  }

  dispose(): void {
    this.items.clear();
    this.byRoot.clear();
    this.listings.clear();
    this.view.clear();
  }
}

/** Each draw compares its own world matrix when it is culled: one at rest is not left to its turn. */
function stirAll(list: readonly ViewCullable[]): void {
  for (const c of list) if (c.rest !== undefined) c.rest.still = false;
}

/** Tell both `a` and `b` what enters and leaves the scene (either may be absent). */
export function bothMemberships(a: BatchMembership | null, b: BatchMembership | null): BatchMembership | null {
  if (a === null) return b;
  if (b === null) return a;
  return {
    listed: (o) => {
      a.listed(o);
      b.listed(o);
    },
    unlisted: (o, byLevel) => {
      a.unlisted(o, byLevel);
      b.unlisted(o, byLevel);
    },
    moved: (o) => {
      a.moved(o);
      b.moved(o);
    },
    hears: (o, into) => {
      hearersOf(a, o, into);
      hearersOf(b, o, into);
    },
    dropped: (o) => {
      a.dropped(o);
      b.dropped(o);
    },
  };
}
