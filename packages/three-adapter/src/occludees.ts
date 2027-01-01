/**
 * The occludees: every draw the view could leave out because something in
 * front hides it, with what it is and where it is.
 *
 * The scene's children are its drawables (render-graph.ts), so the registry
 * follows them: a draw that enters is classified once (its kind: instanced
 * copies, a merged cell, a terrain page, a block or architecture chunk, a
 * model alone, something transparent), one that leaves is dropped. Owners
 * whose draws cannot be told apart by their three.js type mark them
 * (`markOccludee`): block chunks, architecture chunks, terrain pages.
 *
 * Never occludees: lights, points, lines and sprites, a model's `_OCC`
 * stand-ins (occluders.ts: they hide, they are never hidden), a draw whose
 * vertices move past its bounds with no bound known (vertex-reach.ts:
 * skinned, morphed, a vertex offset; wind declares its reach), what a host
 * draws for itself (`markHostDrawing`: an editor's overlays), and what three
 * is told never to cull (`frustumCulled = false`: the sky, full-screen
 * passes) unless an owner marked it (terrain pages pick their own nodes and
 * are marked).
 *
 * Each occludee also has its occluder role (occluders.ts, the runtime's
 * `occluderRoleOf`): level geometry marked by its owner draws first, so the
 * depth a culling path reads is filled by what hides the most.
 *
 * What a culling path needs of an occludee is read when it asks: its world
 * bounds (the geometry's box, for instanced draws the box over every copy,
 * which their owners keep), its triangles and items, and from those the
 * facts the runtime's `occludeeClassOf` decides on.
 */
import * as THREE from 'three';
import { occludeeScreenShare, OCCLUDEE_KINDS, OCCLUDER_ROLES, type OccludeeFacts, type OccludeeKind, type OccluderRole } from '@thirdlight/runtime';

import { isOccluderStandin, NOT_OCCLUDER_KEY, OCCLUDER_EARLY_RENDER_ORDER, occluderRoleOfDraw } from './occluders';
import { mergedMembersOf } from './static-merge';
import { vertexReachOf } from './vertex-reach';
import { HIDDEN_BY_POOL, hiddenFromView } from './view-hidden';

/** `object.userData[OCCLUDEE_KIND_KEY]`: the kind an owner gave its draw (else it is told from its type). */
export const OCCLUDEE_KIND_KEY = '__tlOccludeeKind';

/** `object.userData[HOST_DRAWING_KEY]`: what a host draws for itself (an editor's overlays: outlines, gizmos, brush cursors), below this object. */
const HOST_DRAWING_KEY = '__tlHostDrawing';

/** Roots marked so far: a page without any (Play, an export) never walks a draw's parents for the mark. */
let hostDrawings = 0;

/** Mark `root` and everything below it as a host's own drawing: never an occludee (never culled, never tested). */
export function markHostDrawing(root: THREE.Object3D): void {
  if (root.userData[HOST_DRAWING_KEY] === true) return;
  root.userData[HOST_DRAWING_KEY] = true;
  hostDrawings += 1;
}

/** Whether `o` lies in a host's own drawing. */
function inHostDrawing(o: THREE.Object3D): boolean {
  if (hostDrawings === 0) return false;
  for (let x: THREE.Object3D | null = o; x !== null; x = x.parent) if (x.userData[HOST_DRAWING_KEY] === true) return true;
  return false;
}

/** Mark `o` as an occludee of `kind` (block, architecture and terrain draws, which look like any mesh); level geometry draws first. */
export function markOccludee(o: THREE.Object3D, kind: OccludeeKind): void {
  o.userData[OCCLUDEE_KIND_KEY] = kind;
  const m = o as THREE.Mesh;
  if (m.isMesh === true && occluderRoleOfDraw(m, occludeeKindOf(m)) === 'early') m.renderOrder = OCCLUDER_EARLY_RENDER_ORDER;
}

/** `object.userData[OCCLUDEE_GROUP_KEY]`: a scene child whose own drawables are nested below it (a voxel world's chunks). */
const OCCLUDEE_GROUP_KEY = '__tlOccludeeGroup';

/**
 * Mark `root` (a child of the scene) as holding occludees below it: its visible meshes an owner marked
 * ({@link markOccludee}) are followed as the scene's own children are. Other meshes below it are not.
 */
export function markOccludeeGroup(root: THREE.Object3D): void {
  root.userData[OCCLUDEE_GROUP_KEY] = true;
  followOccludees(root);
}

/** Past so many at once, what came and went is not told apart: everything is walked again. */
const MOST_COME = 512;

/**
 * What came under or left anything {@link followOccludees} follows since it was last taken (a page with several scenes:
 * of all of them). Whoever listens takes it every frame, so that nothing gone is held on to.
 */
export class OccludeeArrivals {
  private readonly objects = new Set<THREE.Object3D>();
  private all = true;

  listen(on: boolean): void {
    if (on === listeners.has(this)) return;
    this.objects.clear();
    this.all = true;
    if (on) listeners.add(this);
    else listeners.delete(this);
  }

  note(o: THREE.Object3D): void {
    if (this.all) return;
    this.objects.add(o);
    if (this.objects.size <= MOST_COME) return;
    this.objects.clear();
    this.all = true;
  }

  /** Those that came or left (null: any may have), handed to `each` one by one; told apart anew from here on. */
  take(each: (o: THREE.Object3D) => void): boolean {
    if (this.all) {
      this.all = false;
      return false;
    }
    if (this.objects.size > 0) {
      for (const o of this.objects) each(o);
      this.objects.clear();
    }
    return true;
  }
}

const listeners = new Set<OccludeeArrivals>();
const treeChanged = (e: { readonly child: THREE.Object3D }): void => {
  for (const l of listeners) l.note(e.child);
};

/** Children coming and going directly below `o` are told to every {@link OccludeeArrivals} that listens. */
export function followOccludees(o: THREE.Object3D): void {
  // three keeps one listener of a function an object, however often it is added.
  o.addEventListener('childadded', treeChanged as never);
  o.addEventListener('childremoved', treeChanged as never);
}

function pushMarkedVisible(parent: THREE.Object3D, out: THREE.Object3D[]): void {
  const kids = parent.children;
  for (let i = 0; i < kids.length; i += 1) pushIfMarked(kids[i]!, out);
}

/** `o`, in a marked group, and what is below it: the visible marked meshes. */
function pushIfMarked(o: THREE.Object3D, out: THREE.Object3D[]): void {
  if (!o.visible) return;
  if (isMarked(o)) out.push(o);
  if (o.children.length > 0) pushMarkedVisible(o, out);
}

/** As {@link pushIfMarked}, handed over one by one. */
function eachMarked(o: THREE.Object3D, each: (o: THREE.Object3D) => void): void {
  if (!o.visible) return;
  if (isMarked(o)) each(o);
  for (let i = 0; i < o.children.length; i += 1) eachMarked(o.children[i]!, each);
}

/** Whether an owner marked it. One a pool draws with others makes no draw of the view's: there is nothing to leave out while it does. */
const isMarked = (o: THREE.Object3D): boolean => o.userData[OCCLUDEE_KIND_KEY] !== undefined && (o as THREE.Mesh).isMesh === true && !hiddenFromView(o, HIDDEN_BY_POOL);

/** Of `o` and what is below it, those {@link occludeeCandidates} finds in `scene` now (none: it is not in the scene, or not where they are looked for). */
export function occludeeCandidatesAt(scene: THREE.Object3D, o: THREE.Object3D, out: THREE.Object3D[]): THREE.Object3D[] {
  out.length = 0;
  if (o.parent === scene) {
    out.push(o);
    if (o.userData[OCCLUDEE_GROUP_KEY] === true && o.visible) pushMarkedVisible(o, out);
    return out;
  }
  // Below a marked group of the scene, everything between them visible.
  let group = o.parent;
  while (group !== null && group.parent !== scene && group.visible) group = group.parent;
  if (group !== null && group.visible && group.parent === scene && group.userData[OCCLUDEE_GROUP_KEY] === true) pushIfMarked(o, out);
  return out;
}

/**
 * The scene's drawables, those of {@link occludeeCandidates}, gone through again and again with a part in each frame.
 * They are thousands, nearly all as they were: all of them in one frame make it a millisecond longer than the next.
 */
export class OccludeeRound {
  /** The next of the scene's children, and the marked group before it whose own are gone through first (null: none), from which on. */
  private child = 0;
  private group: THREE.Object3D | null = null;
  private below = 0;
  private met = 0;
  /** How many there were the last time round. */
  size = 0;

  /** The round begins anew, `size` being how many there are. */
  begin(size: number): void {
    this.child = this.met = 0;
    this.group = null;
    this.size = size;
  }

  /**
   * Hands `each` the next `n` of them (one below a group together with what is below it). True once the round is through,
   * the next call beginning another. (Where children left meanwhile it may have passed some over.)
   */
  next(scene: THREE.Object3D, n: number, each: (o: THREE.Object3D) => void): boolean {
    const children = scene.children;
    for (let left = n; left > 0; left -= 1) {
      const { group } = this;
      const kid = group !== null && group.parent === scene && group.visible ? group.children[this.below] : undefined;
      if (kid !== undefined) {
        this.below += 1;
        this.met += 1;
        eachMarked(kid, each);
        continue;
      }
      this.group = null;
      const c = children[this.child];
      if (c === undefined) {
        this.begin(this.met);
        return true;
      }
      this.child += 1;
      this.met += 1;
      each(c);
      if (c.userData[OCCLUDEE_GROUP_KEY] !== true) continue;
      this.group = c;
      this.below = 0;
    }
    return false;
  }
}

/** The scene's children and, below each marked group, its visible marked meshes: what the registry follows ({@link OccludeeRegistry.sync}). */
export function occludeeCandidates(children: readonly THREE.Object3D[], out: THREE.Object3D[]): THREE.Object3D[] {
  out.length = 0;
  for (let i = 0; i < children.length; i += 1) {
    const c = children[i]!;
    out.push(c);
    if (c.userData[OCCLUDEE_GROUP_KEY] !== true || !c.visible) continue;
    pushMarkedVisible(c, out);
  }
  return out;
}

function hasTransparentMaterial(m: THREE.Mesh): boolean {
  const mat = m.material;
  if (!Array.isArray(mat)) return mat.transparent;
  for (let i = 0; i < mat.length; i += 1) if (mat[i]!.transparent) return true;
  return false;
}

function materialVersionOf(mat: THREE.Mesh['material']): number {
  if (!Array.isArray(mat)) return mat.version;
  let sum = 0;
  for (let i = 0; i < mat.length; i += 1) sum = (sum + mat[i]!.version) | 0;
  return sum;
}

/** Whether `m` draws copies of one geometry (three's instanced meshes, or instance attributes). */
export function isInstancedDraw(m: THREE.Mesh): boolean {
  return (m as THREE.InstancedMesh).isInstancedMesh === true || (m.geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry === true;
}

/** What `o` is as an occludee (null: never one). */
export function occludeeKindOf(o: THREE.Object3D): OccludeeKind | null {
  const m = o as THREE.Mesh;
  if (m.isMesh !== true || isOccluderStandin(m) || inHostDrawing(m)) return null;
  const marked = o.userData[OCCLUDEE_KIND_KEY] as OccludeeKind | undefined;
  // Its bounds would not hold what it draws (terrain pages bound their own heights).
  if (marked !== 'terrain' && vertexReachOf(m) === null) return null;
  if (hasTransparentMaterial(m)) return 'transparent';
  if (marked !== undefined) return marked;
  if (o.frustumCulled === false) return null;
  if (mergedMembersOf(m) !== null) return 'merged';
  return isInstancedDraw(m) ? 'instanced' : 'single';
}

/** The most items a draw can draw: the copies it holds, a merged cell's members, or 1. */
export function drawCapacityOf(mesh: THREE.Mesh, members: readonly unknown[] | null = mergedMembersOf(mesh)): number {
  if (members !== null) return Math.max(1, members.length);
  if ((mesh as THREE.InstancedMesh).isInstancedMesh === true) return Math.max(1, (mesh as THREE.InstancedMesh).count);
  const g = mesh.geometry as THREE.InstancedBufferGeometry;
  if (g.isInstancedBufferGeometry !== true) return 1;
  let n = 0;
  for (const a of Object.values(g.attributes)) {
    const ia = a as THREE.BufferAttribute & { isInstancedBufferAttribute?: boolean; data?: { isInstancedInterleavedBuffer?: boolean; count: number } };
    if (ia.isInstancedBufferAttribute === true) n = Math.max(n, ia.count);
    else if (ia.data?.isInstancedInterleavedBuffer === true) n = Math.max(n, ia.data.count);
  }
  if (Number.isFinite(g.instanceCount)) n = Math.max(n, g.instanceCount);
  return Math.max(1, n);
}

/** Triangles one copy of the geometry draws (its draw range). */
export function drawTrianglesOf(g: THREE.BufferGeometry): number {
  const total = g.index !== null ? g.index.count : (g.getAttribute('position')?.count ?? 0);
  const start = Math.max(0, g.drawRange.start);
  return Math.floor(Math.max(0, Math.min(total - start, g.drawRange.count)) / 3);
}

/** One draw the view could leave out. */
export interface Occludee {
  readonly object: THREE.Mesh;
  readonly kind: OccludeeKind;
  /** What it is among the occluders (`occluderRoleOf`). */
  readonly role: OccluderRole;
  /** Its geometry was found to hold too little to be worth a test of the whole draw (`occlusion-whole.ts`). */
  small?: boolean;
}

/** Who keeps a list of occludees. */
export interface OccludeeReader {
  /** `o` is one from now on, or was classified again (the one it was before left). */
  came(o: Occludee): void;
  left(o: Occludee): void;
}

interface Entry extends Occludee {
  kind: OccludeeKind;
  role: OccluderRole;
  /** What it was classified with (a new material, geometry or occluder flag classifies it again). */
  material: THREE.Mesh['material'];
  geometry: THREE.BufferGeometry;
  optedOut: boolean;
  seen: number;
}

const _sphere = new THREE.Sphere();

interface RejectedEntry {
  material: THREE.Mesh['material'];
  matVer: number;
  geometry: THREE.BufferGeometry;
  frustumCulled: boolean;
  marked: unknown;
  standin: boolean;
  optedOut: boolean;
  transparent: boolean;
  hostDrawings: number;
}

/** The draws in the scene that occlusion culling may leave out of the view. */
export class OccludeeRegistry {
  /** Hears of each that comes and goes (null: nobody does). */
  reader: OccludeeReader | null = null;
  private readonly entries = new Map<THREE.Object3D, Entry>();
  private rejected = new WeakMap<THREE.Object3D, RejectedEntry>();
  private stamp = 0;
  /** The stamp the round of {@link again} began with, whether it changed anything so far, and met a stand-in. */
  private round = 0;
  private roundChanged = false;
  private standinMet = false;
  /** Those of the entries met since the stamp last moved. */
  private seen = 0;
  /** Moves whenever an entry came, went or was classified again. */
  revision = 0;
  hasStandins = false;
  private readonly kinds: Record<OccludeeKind, number> = Object.fromEntries(OCCLUDEE_KINDS.map((k) => [k, 0])) as Record<OccludeeKind, number>;
  private readonly roles: Record<OccluderRole, number> = Object.fromEntries(OCCLUDER_ROLES.map((r) => [r, 0])) as Record<OccluderRole, number>;

  /** Follow the scene's drawables (`scene.children`): new ones classified, gone ones dropped; true when that changed anything. */
  sync(children: readonly THREE.Object3D[]): boolean {
    this.stamp += 1;
    this.hasStandins = false;
    this.seen = 0;
    let changed = false;
    for (let i = 0; i < children.length; i += 1) if (this.look(children[i]!)) changed = true;
    // Some left the scene: drop them.
    if (this.seen < this.entries.size) {
      for (const e of this.entries.values()) if (e.seen !== this.stamp) this.drop(e);
      changed = true;
    }
    if (changed) this.revision += 1;
    this.beginRound();
    return changed;
  }

  private beginRound(): void {
    this.stamp += 1;
    this.round = this.stamp;
    this.roundChanged = this.standinMet = false;
  }

  /** `o`, which the scene holds, is looked at again: what it wears or is made of may be another. */
  again(o: THREE.Object3D): void {
    if (!this.look(o)) return;
    this.revision += 1;
    this.roundChanged = true;
  }

  /**
   * All the scene holds was looked at {@link again}, over many frames: what was not met is asked for once more (`now`:
   * the drawables to follow of it and what is below it), and dropped where there are none. True when the round changed
   * anything. The next one begins.
   */
  roundDone(now: (o: THREE.Object3D) => readonly THREE.Object3D[]): boolean {
    for (const e of this.entries.values()) if (e.seen < this.round && this.came(e.object, now(e.object))) this.roundChanged = true;
    const { roundChanged } = this;
    this.hasStandins = this.standinMet;
    this.beginRound();
    return roundChanged;
  }

  /**
   * `o` came or left (or both): of it and everything below it, `now` are the drawables to follow from here on, the
   * others are dropped; true when that changed anything. The rest of the scene stays as {@link sync} found it.
   */
  came(o: THREE.Object3D, now: readonly THREE.Object3D[]): boolean {
    this.stamp += 1;
    let changed = false;
    for (let i = 0; i < now.length; i += 1) if (this.look(now[i]!)) changed = true;
    if (this.dropUnseen(o)) changed = true;
    if (changed) this.revision += 1;
    return changed;
  }

  private dropUnseen(o: THREE.Object3D): boolean {
    let dropped = false;
    const e = this.entries.get(o);
    if (e !== undefined && e.seen !== this.stamp) {
      this.drop(e);
      dropped = true;
    }
    const kids = o.children;
    for (let i = 0; i < kids.length; i += 1) if (this.dropUnseen(kids[i]!)) dropped = true;
    return dropped;
  }

  private drop(e: Entry): void {
    this.entries.delete(e.object);
    this.kinds[e.kind] -= 1;
    this.roles[e.role] -= 1;
    this.reader?.left(e);
  }

  /** Follow one drawable, classified when it is new or wears something else; true when that changed anything. */
  private look(o: THREE.Object3D): boolean {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true) return false;
    const known = this.entries.get(o);
    const ud = m.userData;
    const optedOut = ud[NOT_OCCLUDER_KEY] === true;
    if (known !== undefined && known.material === m.material && known.geometry === m.geometry && known.optedOut === optedOut) {
      known.seen = this.stamp;
      this.seen += 1;
      return false;
    }
    const mat = m.material;
    const matVer = Array.isArray(mat) ? materialVersionOf(mat) : mat.version;
    const geo = m.geometry;
    const frustumCulled = o.frustumCulled;
    const marked = ud[OCCLUDEE_KIND_KEY];
    const standin = isOccluderStandin(m);
    if (standin) this.hasStandins = this.standinMet = true;
    const transparent = Array.isArray(mat) ? hasTransparentMaterial(m) : mat.transparent;
    if (known === undefined) {
      const rej = this.rejected.get(o);
      if (
        rej !== undefined &&
        rej.material === mat &&
        rej.matVer === matVer &&
        rej.geometry === geo &&
        rej.frustumCulled === frustumCulled &&
        rej.marked === marked &&
        rej.standin === standin &&
        rej.optedOut === optedOut &&
        rej.transparent === transparent &&
        rej.hostDrawings === hostDrawings
      ) {
        return false;
      }
    } else this.drop(known);
    const kind = occludeeKindOf(o);
    if (kind === null) {
      this.rejected.set(o, { material: mat, matVer, geometry: geo, frustumCulled, marked, standin, optedOut, transparent, hostDrawings });
      return known !== undefined;
    }
    this.rejected.delete(o);
    const role = occluderRoleOfDraw(m, kind);
    const e: Entry = { object: m, kind, role, material: mat, geometry: geo, optedOut, seen: this.stamp };
    this.entries.set(o, e);
    this.kinds[kind] += 1;
    this.roles[role] += 1;
    this.seen += 1;
    this.reader?.came(e);
    return true;
  }

  get size(): number {
    return this.entries.size;
  }

  /** The occludees (in the order they entered). */
  values(): IterableIterator<Occludee> {
    return this.entries.values();
  }

  /** The occludee `o` is (undefined: not one). */
  get(o: THREE.Object3D): Occludee | undefined {
    return this.entries.get(o);
  }

  /** How many occludees there are of each kind. */
  counts(): Readonly<Record<OccludeeKind, number>> {
    return { ...this.kinds };
  }

  /** How many occludees there are of each occluder role. */
  roleCounts(): Readonly<Record<OccluderRole, number>> {
    return { ...this.roles };
  }

  clear(): void {
    this.revision += 1;
    for (const e of this.entries.values()) this.reader?.left(e);
    this.entries.clear();
    this.rejected = new WeakMap();
    this.hasStandins = false;
    for (const k of OCCLUDEE_KINDS) this.kinds[k] = 0;
    for (const r of OCCLUDER_ROLES) this.roles[r] = 0;
  }
}

/** The box in the draw's own space over everything it draws (every copy of an instanced draw). */
function localBox(o: Occludee): THREE.Box3 {
  const inst = o.object as THREE.InstancedMesh;
  if (inst.isInstancedMesh === true) {
    if (inst.boundingBox === null) inst.computeBoundingBox();
    return inst.boundingBox!;
  }
  const g = o.object.geometry;
  if (g.boundingBox === null) g.computeBoundingBox();
  return g.boundingBox!;
}

/** An occludee's bounds in the world now, grown by how far its vertices may move (empty: it draws nothing). */
export function occludeeWorldBounds(o: Occludee, out: THREE.Box3): THREE.Box3 {
  out.copy(localBox(o)).applyMatrix4(o.object.matrixWorld);
  return o.kind === 'terrain' || out.isEmpty() ? out : out.expandByScalar(vertexReachOf(o.object) ?? 0);
}

/**
 * What the runtime decides an occludee's test on, seen from `eye` with a
 * perspective view whose vertical half-angle has tangent `tanHalfFovY`.
 */
export function occludeeFactsOf(o: Occludee, eye: THREE.Vector3, tanHalfFovY: number, box = new THREE.Box3()): OccludeeFacts {
  const world = occludeeWorldBounds(o, box);
  const items = drawCapacityOf(o.object);
  if (world.isEmpty()) return { kind: o.kind, triangles: 0, items, screenShare: 0 };
  world.getBoundingSphere(_sphere);
  return { kind: o.kind, triangles: drawTrianglesOf(o.object.geometry), items, screenShare: occludeeScreenShare(_sphere.radius, _sphere.center.distanceTo(eye), tanHalfFovY) };
}
