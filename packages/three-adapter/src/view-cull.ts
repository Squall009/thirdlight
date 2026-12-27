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
 * The view is the camera the host draws the frame with; a camera that is not
 * it, or the same one moved since it was culled, draws everything (never too
 * little).
 */
import * as THREE from 'three';

import { aimOf } from './aimed-camera';
import { FAR_DEPTH_SPLIT } from './far-depth';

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
   * all of them while neither the view nor the chunk changed).
   */
  readonly group?: ViewCullable;
  /**
   * Kept by a draw culled for the guarded view alone: once it says it is `still`, it is asked again only in its turn
   * (one frame in {@link VIEW_REST_TURNS}), when the guarded view was taken again, or when it moved.
   */
  readonly rest?: ViewCullRest;
}

/** See {@link ViewCullable.rest}. */
export interface ViewCullRest {
  /** Nothing of it changed when it was last culled (it says otherwise itself the moment something does). */
  still: boolean;
  /** Set each frame it is in the scene, culled or left to rest (its owner takes it back). */
  visited: boolean;
}

/** A resting draw is looked at once in this many frames: what changes on it without a word (another material) is seen then. */
export const VIEW_REST_TURNS = 4;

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
}

/** How far across the light (m) the point (x, y, z) lies from the line through `cover`'s point along its direction. */
export function acrossLight(cover: ShadowCover, x: number, y: number, z: number): number {
  const px = x - cover.point[0], py = y - cover.point[1], pz = z - cover.point[2];
  const along = px * cover.direction[0] + py * cover.direction[1] + pz * cover.direction[2];
  return Math.sqrt(Math.max(0, px * px + py * py + pz * pz - along * along));
}

/** Relative difference of a camera matrix entry below which the view counts as unchanged (far below a texel). */
const VIEW_SAME_TOLERANCE = 1e-9;

const _projScreen = new THREE.Matrix4();
const _frustum = new THREE.Frustum();

/** The view a frame is culled for: its camera, frustum planes and a stamp that changes with it. */
export class CullView {
  camera: THREE.Camera | null = null;
  /** Changes whenever the view changes (a draw culled at another stamp is out of date). */
  stamp = 0;
  /** The frustum's six planes (normal xyz, constant), pointing inwards (a compute pass tests copies against them too). */
  readonly planes = new Float64Array(24);
  /** The camera's matrices as culled (view and projection). */
  protected readonly snap = new Float64Array(32);
  /** Where in its picture its view had its middle. */
  private readonly aim = new THREE.Vector2();
  /** The camera's world position and zoom as culled (levels of detail are picked from them). */
  readonly eye = new Float64Array(3);
  zoom = 1;
  /** Where the key light's maps take casters this frame (null: no key light shadow: casters are not bounded by it). */
  shadowCover: ShadowCover | null = null;
  /** Whether any shadowed local light exists this frame (offscreen static casters must stay visible to dynamic passes). */
  hasLocalShadows = false;
  /** Timestamp captured once per {@link ViewCuller.update} call (0 when unset). */
  now = 0;

  /**
   * The same view held still while the camera stays near where it was taken ({@link GuardedView}; null: none is
   * kept). What only decides whether something may be needed reads it, so it decides again when the camera left the
   * guard band and not on every frame it moves.
   */
  guard: GuardedView | null = null;
  /** How far (metres) the eye may have moved since this view was taken: what is measured from its eye is grown by it. */
  readonly guardM: number = 0;

  /** The key light's cover and local-shadow presence for this frame; a change makes every draw cull again (a new stamp). */
  setShadowCover(cover: ShadowCover | null, hasLocalShadows = false): void {
    const was = this.shadowCover;
    const localChanged = this.hasLocalShadows !== hasLocalShadows;
    this.shadowCover = cover;
    this.hasLocalShadows = hasLocalShadows;
    if (was === cover && !localChanged) return;
    const same = was !== null && cover !== null && was.across === cover.across && [0, 1, 2].every((k) => was.point[k] === cover.point[k] && was.direction[k] === cover.direction[k]);
    if (!same || localChanged) this.stamp += 1;
  }

  /** The frame's view is `camera` as it is now; true when that changed what is in view. */
  set(camera: THREE.Camera): boolean {
    if (camera === this.camera && this.same(camera)) return false;
    this.camera = camera;
    this.snap.set(camera.matrixWorldInverse.elements, 0);
    this.snap.set(camera.projectionMatrix.elements, 16);
    this.aim.copy(aimOf(camera));
    const w = camera.matrixWorld.elements;
    this.eye[0] = w[12]!;
    this.eye[1] = w[13]!;
    this.eye[2] = w[14]!;
    this.zoom = (camera as THREE.PerspectiveCamera).zoom ?? 1;
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const c = camera as THREE.Camera & { reversedDepth?: boolean };
    _frustum.setFromProjectionMatrix(_projScreen, camera.coordinateSystem, c.reversedDepth === true);
    for (let i = 0; i < 6; i += 1) {
      const p = _frustum.planes[i]!;
      this.planes[i * 4] = p.normal.x;
      this.planes[i * 4 + 1] = p.normal.y;
      this.planes[i * 4 + 2] = p.normal.z;
      this.planes[i * 4 + 3] = p.constant;
    }
    this.stamp += 1;
    return true;
  }

  /** No view: every draw draws all of its content. */
  clear(): void {
    this.now = 0;
    if (this.camera === null) return;
    this.camera = null;
    this.stamp += 1;
  }

  /** Whether `camera`, as it is now, is the view the draws were culled for. */
  is(camera: THREE.Camera): boolean {
    return camera === this.camera && this.same(camera);
  }

  /**
   * The same view as culled, within {@link VIEW_SAME_TOLERANCE}: a camera blended between two equal steps
   * comes out a rounding error apart every other frame (seen: 6e-17 on the village class's still camera), which
   * must not cull everything again.
   */
  private same(camera: THREE.Camera): boolean {
    const v = camera.matrixWorldInverse.elements;
    const s = this.snap;
    for (let k = 0; k < 16; k += 1) if (Math.abs(s[k]! - v[k]!) > VIEW_SAME_TOLERANCE * (1 + Math.abs(v[k]!))) return false;
    return this.sameLens(camera);
  }

  /** The same projection as culled, within the same tolerance. */
  private sameLens(camera: THREE.Camera): boolean {
    const p = camera.projectionMatrix.elements;
    const s = this.snap;
    if (!this.aim.equals(aimOf(camera))) return false;
    // A view offset's shift (the temporal upscale's sub-pixel jitter, set only while the frame draws) is not a new view.
    const shifted = (camera as THREE.PerspectiveCamera).view?.enabled === true;
    for (let k = 0; k < 16; k += 1) {
      if (shifted && (k === 8 || k === 9)) continue;
      if (Math.abs(s[16 + k]! - p[k]!) > VIEW_SAME_TOLERANCE * (1 + Math.abs(p[k]!))) return false;
    }
    return true;
  }

  /** How far ahead of the camera a world point is (view-space depth, metres). */
  depth(x: number, y: number, z: number): number {
    const m = this.snap;
    return -(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!);
  }

  /** Where a world-space sphere stands against the view. */
  side(x: number, y: number, z: number, r: number): SphereSide {
    const pl = this.planes;
    let side: SphereSide = SphereSide.Inside;
    for (let i = 0; i < 24; i += 4) {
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
/** Where a view's planes hold the far plane's constant. */
const FAR_PLANE = 16;

/** The angle (radians) by which the edge of a view farthest from where it was has moved, from one projection (`was`, from `o` on) to another: its lens zoomed, or its middle was moved in the picture. */
function edgesMoved(was: ArrayLike<number>, o: number, now: ArrayLike<number>): number {
  let most = 0;
  for (let axis = 0; axis < 2; axis += 1) {
    for (const side of [-1, 1]) {
      const edge = (e: ArrayLike<number>, at: number): number => Math.atan((side + e[at + 8 + axis]!) / e[at + axis * 5]!);
      most = Math.max(most, Math.abs(edge(was, o) - edge(now, 0)));
    }
  }
  return most;
}

/**
 * The frame's view as it was when the camera last left the guard band round it: {@link side} is asked of spheres
 * grown by what the camera may have moved and turned since, so nothing the view now sees is ever called outside, and
 * nothing it does not see wholly is called inside. For decisions that may err towards drawing (a table row the GPU
 * culls exactly); a draw whose own list is what the view sees reads the exact view.
 */
export class GuardedView extends CullView {
  override readonly guardM = GUARD_M;
  /** The camera's depth range when the view was taken. */
  private near = Number.NaN;
  private far = Number.NaN;

  constructor(private readonly exact: CullView) {
    super();
  }

  /** After the exact view was set for the frame: taken again when it left the guard band. */
  follow(): void {
    const e = this.exact;
    this.now = e.now;
    if (e.camera === null) {
      this.clear();
      return;
    }
    if (!this.held()) {
      this.set(e.camera);
      this.setShadowCover(e.shadowCover, e.hasLocalShadows);
    }
  }

  override set(camera: THREE.Camera): boolean {
    if (!super.set(camera)) return false;
    const { near, far } = camera as THREE.PerspectiveCamera;
    this.near = near;
    this.far = far;
    this.planes[FAR_PLANE + 3]! += GUARD_FAR_M;
    return true;
  }

  override is(camera: THREE.Camera): boolean {
    return this.exact.is(camera);
  }

  override side(x: number, y: number, z: number, r: number): SphereSide {
    const dx = x - this.eye[0]!, dy = y - this.eye[1]!, dz = z - this.eye[2]!;
    const grown = r + GUARD_M + GUARD_RAD * Math.sqrt(dx * dx + dy * dy + dz * dz);
    const side = super.side(x, y, z, grown);
    if (side !== SphereSide.Inside) return side;
    // The far plane is kept moved out by its part of the band; it may as well have come in by it.
    const pl = this.planes;
    const beforeFar = pl[FAR_PLANE]! * x + pl[FAR_PLANE + 1]! * y + pl[FAR_PLANE + 2]! * z + pl[FAR_PLANE + 3]!;
    return beforeFar < grown + 2 * GUARD_FAR_M ? SphereSide.Crossing : side;
  }

  /** Whether the exact view is still within the band round this one (its lens and the key light's cover too). */
  private held(): boolean {
    const e = this.exact;
    const camera = e.camera!;
    if (camera !== this.camera || e.hasLocalShadows !== this.hasLocalShadows) return false;
    const { near, far } = camera as THREE.PerspectiveCamera;
    if (near !== this.near || !(Math.abs(far - this.far) <= GUARD_FAR_M)) return false;
    const dx = e.eye[0]! - this.eye[0]!, dy = e.eye[1]! - this.eye[1]!, dz = e.eye[2]! - this.eye[2]!;
    if (dx * dx + dy * dy + dz * dz > GUARD_M * GUARD_M) return false;
    const v = camera.matrixWorldInverse.elements;
    const s = this.snap;
    // The angle between two turns, from the trace of one by the other's inverse (1 + 2 cos).
    let trace = 0;
    for (let c = 0; c < 12; c += 4) trace += s[c]! * v[c]! + s[c + 1]! * v[c + 1]! + s[c + 2]! * v[c + 2]!;
    // An edge of the picture that moved is as far from where it was as one of a camera turned by that angle.
    const turned = Math.acos(Math.min(1, (trace - 1) / 2)) + edgesMoved(s, 16, camera.projectionMatrix.elements);
    return turned <= GUARD_RAD && coverHeld(this.shadowCover, e.shadowCover);
  }
}

/** Whether the key light takes casters where it did, within the guard's metres (its point's shift and its direction's, at its reach). */
function coverHeld(was: ShadowCover | null, now: ShadowCover | null): boolean {
  if (was === null || now === null || was === now) return was === now;
  if (was.across !== now.across || was.moving !== now.moving) return false;
  const p = Math.hypot(was.point[0] - now.point[0], was.point[1] - now.point[1], was.point[2] - now.point[2]);
  const d = Math.hypot(was.direction[0] - now.direction[0], was.direction[1] - now.direction[1], was.direction[2] - now.direction[2]);
  return p + d * was.across <= GUARD_M;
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
  private readonly guarded = new GuardedView(this.view);
  private readonly items = new Set<ViewCullable>();
  /** The guarded view's stamp at the last frame, and whose turn it is among the draws at rest. */
  private restedAt = -1;
  private turn = 0;
  private readonly byRoot = new Map<THREE.Object3D, ViewCullable[]>();
  /** How many listed objects hold each cullable found below them (a chunk's group: one per draw). */
  private readonly listings = new Map<ViewCullable, number>();
  private reorders = 0;
  private lastReorders = 0;

  add(c: ViewCullable): void {
    this.items.add(c);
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
    }
  }

  moved(o: THREE.Object3D): void {
    // Each draw compares its own world matrix when it is culled: one at rest is not left to its turn.
    for (const c of this.byRoot.get(o) ?? NONE) if (c.rest !== undefined) c.rest.still = false;
  }

  dropped(): void {
    // Nothing kept of a drawable not in the scene.
  }

  /** Cull every draw for the frame drawn with `camera` (after the world matrices and the batches are current). */
  update(camera: THREE.Camera): void {
    this.reorders = 0;
    this.view.now = performance.now();
    this.view.set(camera);
    this.view.guard = this.guarded;
    this.guarded.follow();
    const taken = this.guarded.stamp;
    const rests = this.view.guard !== null && taken === this.restedAt;
    this.restedAt = taken;
    this.turn = (this.turn + 1) % VIEW_REST_TURNS;
    let turn = this.turn;
    for (const c of this.items) {
      const { rest } = c;
      if (rest !== undefined) {
        rest.visited = true;
        turn = turn === 0 ? VIEW_REST_TURNS - 1 : turn - 1;
        if (rests && rest.still && turn !== 0) continue;
      }
      if (c.cull(this.view)) this.reorders += 1;
    }
    this.lastReorders = this.reorders;
  }

  diagnostics(): ViewCullDiagnostics {
    return { draws: this.items.size, reorders: this.lastReorders };
  }

  dispose(): void {
    this.items.clear();
    this.byRoot.clear();
    this.listings.clear();
    this.view.clear();
  }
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
    unlisted: (o) => {
      a.unlisted(o);
      b.unlisted(o);
    },
    moved: (o) => {
      a.moved(o);
      b.moved(o);
    },
    dropped: (o) => {
      a.dropped(o);
      b.dropped(o);
    },
  };
}
