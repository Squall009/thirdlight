/**
 * See-through's occluders: what really stands between the camera and a
 * subject, found on the CPU (`see-through.ts` fades only these).
 *
 * The volume: from the camera to the subject's body (its capsule's axis, from
 * its feet to its top), widened by the capsule's radius and the padding. It
 * ends at the body: what stands behind or beside the subject is not in it.
 *
 * Placed models: a draw whose bounds meet the volume is an occluder as a
 * whole. A draw of many members (a merged static cell, an instanced group)
 * says so ({@link SEE_THROUGH_MEMBERS_KEY}): its members' own bounds that
 * meet the volume are boxes, so only those members fade.
 */
import * as THREE from 'three/webgpu';

/** `userData[SEE_THROUGH_MEMBERS_KEY]` on a draw of many members: its members' world bounds (only those in front fade). */
export const SEE_THROUGH_MEMBERS_KEY = '__tlSeeThroughMembers';

/** A draw's members (world bounds), for see-through. */
export interface SeeThroughMembers {
  count(): number;
  /** Member `i`'s world bounds into `out` (false: none, an empty member). */
  box(i: number, out: THREE.Box3): boolean;
  /**
   * A value that stays the same (`===`) while every member's bounds do, with the draw's world matrix (absent: the
   * bounds are read again every frame the search runs). The search keeps the bounds it read while it holds.
   */
  stamp?(): unknown;
}

/** Floats per member in {@link readMemberBounds}: min xyz, max xyz, the centre and radius of the sphere round them. */
export const MEMBER_FLOATS = 10;

/** Every member's world bounds into `out` (grown when short; an empty member's radius is −1); the array. */
export function readMemberBounds(members: SeeThroughMembers, out: Float64Array): Float64Array {
  const n = members.count();
  const a = out.length >= n * MEMBER_FLOATS ? out : new Float64Array(n * MEMBER_FLOATS);
  for (let i = 0; i < n; i++) {
    const o = i * MEMBER_FLOATS;
    if (!members.box(i, _box) || _box.isEmpty()) {
      a[o + 9] = -1;
      continue;
    }
    const { min, max } = _box;
    a[o] = min.x;
    a[o + 1] = min.y;
    a[o + 2] = min.z;
    a[o + 3] = max.x;
    a[o + 4] = max.y;
    a[o + 5] = max.z;
    a[o + 6] = (min.x + max.x) / 2;
    a[o + 7] = (min.y + max.y) / 2;
    a[o + 8] = (min.z + max.z) / 2;
    a[o + 9] = min.distanceTo(max) / 2;
  }
  return a;
}

/** One occluder: a world box, the metres a pixel's point is moved against its normal, and a key that names it across frames. */
export interface OccluderBox {
  readonly key: string;
  readonly min: THREE.Vector3;
  readonly max: THREE.Vector3;
  nudge: number;
}

/** What a subject's volume is made from (`SubjectExtent` with the capsule's radius). */
export interface VolumeSubject {
  readonly centre: THREE.Vector3;
  readonly feet: number;
  readonly height: number;
  readonly radius: number;
}

const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _ab = new THREE.Vector3();
const _ac = new THREE.Vector3();
const _ap = new THREE.Vector3();

/** The squared distance from `p` to the triangle (a, b, c) (Ericson's closest point, region by region). */
function distanceToTriangleSq(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): number {
  _ab.subVectors(b, a);
  _ac.subVectors(c, a);
  _ap.subVectors(p, a);
  const d1 = _ab.dot(_ap);
  const d2 = _ac.dot(_ap);
  if (d1 <= 0 && d2 <= 0) return _ap.lengthSq();
  _d.subVectors(p, b);
  const d3 = _ab.dot(_d);
  const d4 = _ac.dot(_d);
  if (d3 >= 0 && d4 <= d3) return _d.lengthSq();
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return _c.copy(a).addScaledVector(_ab, d1 / (d1 - d3)).distanceToSquared(p);
  _d.subVectors(p, c);
  const d5 = _ab.dot(_d);
  const d6 = _ac.dot(_d);
  if (d6 >= 0 && d5 <= d6) return _d.lengthSq();
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return _c.copy(a).addScaledVector(_ac, d2 / (d2 - d6)).distanceToSquared(p);
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return _c.subVectors(c, b).multiplyScalar(w).add(b).distanceToSquared(p);
  }
  const denom = 1 / (va + vb + vc);
  return _c.copy(a).addScaledVector(_ab, vb * denom).addScaledVector(_ac, vc * denom).distanceToSquared(p);
}

/**
 * The volume from the camera to a subject's body, widened by the body's
 * radius and the padding: the triangle from the eye to the body's axis,
 * swept by a sphere of that width, cut off behind the body.
 */
export class SubjectVolume {
  readonly eye = new THREE.Vector3();
  /** The body's axis: its feet and its top. */
  readonly foot = new THREE.Vector3();
  readonly top = new THREE.Vector3();
  readonly centre = new THREE.Vector3();
  /** The capsule's radius and that plus the padding. */
  radius = 0;
  reach = 0;
  padding = 0;
  /** Height of the half-height plane (nothing below it fades). */
  half = 0;
  height = 0;
  feet = 0;
  /** Across the view, level (the side the rays are spread to), and along it, level, away from the eye (null length: a camera straight above). */
  readonly right = new THREE.Vector3();
  readonly away = new THREE.Vector3();
  /** The volume's bounding box. */
  readonly box = new THREE.Box3();

  set(eye: THREE.Vector3, s: VolumeSubject, padding: number): this {
    this.eye.copy(eye);
    this.centre.copy(s.centre);
    this.radius = s.radius;
    this.padding = padding;
    this.reach = s.radius + padding;
    this.feet = s.feet;
    this.height = s.height;
    this.half = s.feet + s.height / 2;
    this.foot.set(s.centre.x, s.feet, s.centre.z);
    this.top.set(s.centre.x, s.feet + s.height, s.centre.z);
    this.away.set(s.centre.x - eye.x, 0, s.centre.z - eye.z);
    const len = this.away.length();
    if (len > 1e-3) {
      this.away.divideScalar(len);
      this.right.set(-this.away.z, 0, this.away.x);
    } else {
      this.away.set(0, 0, 0);
      this.right.set(1, 0, 0);
    }
    this.box.makeEmpty().expandByPoint(eye).expandByPoint(this.foot).expandByPoint(this.top).expandByScalar(this.reach);
    return this;
  }

  /**
   * Whether a sphere (world centre, radius) meets the volume: within reach of the triangle from the eye to the
   * axis, not wholly below the half-height plane, and not wholly behind the body (farther from the eye across the
   * ground than the body's far side).
   */
  meetsSphere(c: THREE.Vector3, r: number): boolean {
    if (c.y + r < this.half) return false;
    const b = this.box;
    if (c.x + r < b.min.x || c.x - r > b.max.x || c.y + r < b.min.y || c.y - r > b.max.y || c.z + r < b.min.z || c.z - r > b.max.z) return false;
    const behind = (c.x - this.centre.x) * this.away.x + (c.z - this.centre.z) * this.away.z;
    if (behind - r > this.reach) return false;
    const w = r + this.reach;
    return distanceToTriangleSq(c, this.eye, this.foot, this.top) < w * w;
  }

  /** Whether a box meets the volume (by the sphere round it). */
  meetsBox(box: THREE.Box3): boolean {
    box.getCenter(_v);
    return this.meetsSphere(_v, box.min.distanceTo(box.max) / 2);
  }
}

const _v = new THREE.Vector3();
const _box = new THREE.Box3();
const _centre = new THREE.Vector3();

/**
 * A draw's members that meet the volume (by the sphere round each one's box, as {@link SubjectVolume.meetsBox}),
 * appended to `out` as boxes (no nudge: a member's bounds hold it whole); `bounds` as {@link readMemberBounds}
 * read them for `count` members.
 */
export function memberOccluders(draw: THREE.Object3D, bounds: Float64Array, count: number, vol: SubjectVolume, out: OccluderBox[]): void {
  for (let i = 0; i < count; i++) {
    const o = i * MEMBER_FLOATS;
    const r = bounds[o + 9]!;
    if (r < 0 || !vol.meetsSphere(_centre.set(bounds[o + 6]!, bounds[o + 7]!, bounds[o + 8]!), r)) continue;
    out.push({ key: `${draw.id}|m|${i}`, min: new THREE.Vector3(bounds[o], bounds[o + 1], bounds[o + 2]), max: new THREE.Vector3(bounds[o + 3], bounds[o + 4], bounds[o + 5]), nudge: 0 });
  }
}

/** The volume two boxes' union adds over their own (what merging them costs). */
function mergeCost(a: { min: THREE.Vector3; max: THREE.Vector3 }, b: { min: THREE.Vector3; max: THREE.Vector3 }): number {
  const vol = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number => Math.max(0, x1 - x0) * Math.max(0, y1 - y0) * Math.max(0, z1 - z0);
  const u = vol(Math.min(a.min.x, b.min.x), Math.min(a.min.y, b.min.y), Math.min(a.min.z, b.min.z), Math.max(a.max.x, b.max.x), Math.max(a.max.y, b.max.y), Math.max(a.max.z, b.max.z));
  return u - vol(a.min.x, a.min.y, a.min.z, a.max.x, a.max.y, a.max.z) - vol(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z);
}

/** A box as packed: world bounds, its nudge (metres) and its fade. */
export interface PackedBox {
  readonly min: THREE.Vector3;
  readonly max: THREE.Vector3;
  nudge: number;
  fade: number;
}

/** Two boxes as one: their union, the smaller nudge, the larger fade (into `a`). */
function absorb(a: PackedBox, b: PackedBox): void {
  a.min.min(b.min);
  a.max.max(b.max);
  a.nudge = Math.min(a.nudge, b.nudge);
  a.fade = Math.max(a.fade, b.fade);
}

/**
 * Boxes the pairwise merge takes at most: above it they are first grouped by place (a cut at the middle box along
 * the widest spread of centres, again in each half), O(n log² n), so a row of hundreds of instanced members costs
 * a sort, not n³ pair tests.
 */
export const MERGE_PAIRWISE = 32;

/** `boxes[from, to)` grouped by place into `groups` boxes, each the union of its group (written to `out`). */
function groupByPlace(boxes: PackedBox[], from: number, to: number, groups: number, out: PackedBox[]): void {
  if (groups <= 1 || to - from <= 1) {
    const a = boxes[from]!;
    for (let i = from + 1; i < to; i++) absorb(a, boxes[i]!);
    out.push(a);
    return;
  }
  // Centres doubled (min + max): only their order and spread matter.
  const spread = (axis: 'x' | 'y' | 'z'): number => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = from; i < to; i++) {
      const c = boxes[i]!.min[axis] + boxes[i]!.max[axis];
      lo = Math.min(lo, c);
      hi = Math.max(hi, c);
    }
    return hi - lo;
  };
  const sx = spread('x');
  const sy = spread('y');
  const sz = spread('z');
  const axis = sx >= sy && sx >= sz ? 'x' : sy >= sz ? 'y' : 'z';
  const part = boxes.slice(from, to).sort((p, q) => p.min[axis] + p.max[axis] - (q.min[axis] + q.max[axis]));
  for (let i = 0; i < part.length; i++) boxes[from + i] = part[i]!;
  const left = groups >> 1;
  const mid = from + Math.round(((to - from) * left) / groups);
  groupByPlace(boxes, from, mid, left, out);
  groupByPlace(boxes, mid, to, groups - left, out);
}

/**
 * Fit `boxes` into `size`: while there are more, the two whose union adds the least volume become their union
 * (the smaller nudge, the larger fade), so no occluder is ever left out. More than {@link MERGE_PAIRWISE} are
 * grouped by place first. Changes `boxes` in place.
 */
export function mergeToFit(boxes: PackedBox[], size: number): void {
  if (boxes.length > MERGE_PAIRWISE && boxes.length > size) {
    const grouped: PackedBox[] = [];
    groupByPlace(boxes, 0, boxes.length, Math.max(size, MERGE_PAIRWISE), grouped);
    boxes.length = 0;
    for (const b of grouped) boxes.push(b);
  }
  while (boxes.length > size) {
    let bi = 0;
    let bj = 1;
    let best = Infinity;
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const c = mergeCost(boxes[i]!, boxes[j]!);
        if (c < best) {
          best = c;
          bi = i;
          bj = j;
        }
      }
    absorb(boxes[bi]!, boxes[bj]!);
    boxes.splice(bj, 1);
  }
}

/** Whether a sphere (world) comes within `r` of a box. */
export function sphereMeetsBox(c: THREE.Vector3, r: number, min: THREE.Vector3, max: THREE.Vector3): boolean {
  const dx = Math.max(min.x - c.x, 0, c.x - max.x);
  const dy = Math.max(min.y - c.y, 0, c.y - max.y);
  const dz = Math.max(min.z - c.z, 0, c.z - max.z);
  return dx * dx + dy * dy + dz * dz < r * r;
}

/** Metres a draw's bounds are grown by for the test (a wind or a vertex offset past them). */
export const BOUNDS_MARGIN = 0.5;
const _sphere = new THREE.Sphere();

/** A draw's culling bounds in world space (null: it has none, {@link drawBounds}); one shared sphere, valid until the next call. */
export function drawSphere(o: THREE.Object3D): THREE.Sphere | null {
  const b = drawBounds(o);
  return b === null ? null : _sphere.copy(b).applyMatrix4(o.matrixWorld);
}

/** The bounds a draw is culled by, when they are its geometry's (null: an instanced, batched or skinned draw, or one never culled). */
function drawBounds(o: THREE.Object3D): THREE.Sphere | null {
  const m = o as THREE.Mesh & { isInstancedMesh?: boolean; isBatchedMesh?: boolean; isSkinnedMesh?: boolean };
  if (m.isMesh !== true || m.frustumCulled === false || m.isInstancedMesh === true || m.isBatchedMesh === true || m.isSkinnedMesh === true) return null;
  const g = m.geometry;
  if (g === undefined || g === null) return null;
  if (g.boundingSphere === null) g.computeBoundingSphere();
  const b = g.boundingSphere;
  return b !== null && Number.isFinite(b.radius) ? b : null;
}

/** A draw's members' world bounds as read ({@link readMemberBounds}), and what they were read for. */
interface MemberBounds {
  members: SeeThroughMembers;
  stamp: unknown;
  frame: number;
  readonly matrix: THREE.Matrix4;
  count: number;
  bounds: Float64Array;
  /** The draw's own bounds (world; radius −1: none), tested first. */
  readonly sphere: THREE.Sphere;
}

/** Frames a draw of many members stays searched after it was last drawn. */
const MEMBER_DRAW_FRAMES = 30;

/** The draws of many members some picture drew lately: every picture's search goes through them all. */
export class MemberDraws {
  /** By the frame they were last drawn in. */
  private readonly draws = new Map<THREE.Object3D, number>();
  private readonly bounds = new WeakMap<THREE.Object3D, MemberBounds>();
  /** One came, went or moved its members since the last search. */
  changed = false;

  /** Some picture draws one in this frame. */
  drawn(draw: THREE.Object3D, frame: number): void {
    if (!this.draws.has(draw)) this.changed = true;
    this.draws.set(draw, frame);
  }

  /** Before a frame's searches: those not drawn for a while go (unloaded, or out of view), and those that moved tell. */
  begin(frame: number): void {
    for (const [draw, at] of this.draws) {
      if (frame - at <= MEMBER_DRAW_FRAMES) continue;
      this.draws.delete(draw);
      this.changed = true;
    }
    if (!this.changed) this.changed = this.moved();
  }

  /**
   * Whether a draw's members moved since the search read them (its stamp, or the draw itself): they are searched again
   * though the camera and the subjects stand still (a script moving instances). A draw without a stamp is read again
   * with each search only.
   */
  private moved(): boolean {
    for (const draw of this.draws.keys()) {
      const m = this.bounds.get(draw);
      const members = draw.userData[SEE_THROUGH_MEMBERS_KEY] as SeeThroughMembers | undefined;
      if (m === undefined || members === undefined || m.stamp === undefined) continue;
      if (m.members !== members || m.stamp !== members.stamp?.() || !m.matrix.equals(draw.matrixWorld)) return true;
    }
    return false;
  }

  /** Off: hold none (an unloaded instanced draw is let go now, not when see-through comes back on). */
  forget(): void {
    if (this.draws.size === 0) return;
    this.draws.clear();
    this.changed = true;
  }

  /** Appends the members that meet a subject's volume. */
  find(vol: SubjectVolume, frame: number, out: OccluderBox[]): void {
    for (const draw of this.draws.keys()) {
      const members = draw.userData[SEE_THROUGH_MEMBERS_KEY] as SeeThroughMembers | undefined;
      if (members === undefined) continue;
      const m = this.boundsOf(draw, members, frame);
      if (m.sphere.radius >= 0 && !vol.meetsSphere(m.sphere.center, m.sphere.radius + BOUNDS_MARGIN)) continue;
      memberOccluders(draw, m.bounds, m.count, vol, out);
    }
  }

  /** A draw's members' bounds, read again only when its stamp or world matrix changed (without a stamp: once a frame). */
  private boundsOf(draw: THREE.Object3D, members: SeeThroughMembers, frame: number): MemberBounds {
    const stamp = members.stamp?.();
    let m = this.bounds.get(draw);
    if (m !== undefined && m.members === members && (stamp === undefined ? m.frame === frame : m.stamp === stamp && m.matrix.equals(draw.matrixWorld))) return m;
    if (m === undefined) this.bounds.set(draw, (m = { members, stamp, frame, matrix: draw.matrixWorld.clone(), count: 0, bounds: new Float64Array(0), sphere: new THREE.Sphere() }));
    m.members = members;
    m.stamp = stamp;
    m.frame = frame;
    m.matrix.copy(draw.matrixWorld);
    m.count = members.count();
    m.bounds = readMemberBounds(members, m.bounds);
    const sphere = drawSphere(draw);
    if (sphere === null) m.sphere.radius = -1;
    else m.sphere.copy(sphere);
    return m;
  }
}
