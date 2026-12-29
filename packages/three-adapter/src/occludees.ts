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

import { rootOfRest, stillBelow, type FlatScene } from './flat-scene';
import { isOccluderStandin, NOT_OCCLUDER_KEY, OCCLUDER_EARLY_RENDER_ORDER, occluderRoleOfDraw } from './occluders';
import { restOf, type Rest, type Resting } from './resting';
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

/** Counts what came under or left a followed object, on this page. */
let treeRevision = 0;
const treeChanged = (): void => {
  treeRevision += 1;
};

/** Children coming and going directly below `o` count as a change of the occludees (`occludeeTreeRevision`). */
export function followOccludees(o: THREE.Object3D): void {
  // three keeps one listener of a function an object, however often it is added.
  o.addEventListener('childadded', treeChanged);
  o.addEventListener('childremoved', treeChanged);
}

/** A number that changes when an object comes under, or leaves, anything {@link followOccludees} follows. */
export function occludeeTreeRevision(): number {
  return treeRevision;
}

/** Whether an owner marked `o`, below a group, as an occludee (one a pool draws with others makes no draw of the view's: there is nothing to leave out while it does). */
const isMarked = (o: THREE.Object3D): boolean => o.userData[OCCLUDEE_KIND_KEY] !== undefined && (o as THREE.Mesh).isMesh === true && !hiddenFromView(o, HIDDEN_BY_POOL);

function pushMarkedVisible(parent: THREE.Object3D, out: THREE.Object3D[], awake: boolean): void {
  if (awake && stillBelow(parent)) return;
  const kids = parent.children;
  for (let i = 0; i < kids.length; i += 1) {
    const o = kids[i]!;
    if ((awake && restOf(o) !== null) || !o.visible) continue;
    if (isMarked(o)) out.push(o);
    if (o.children.length > 0) pushMarkedVisible(o, out, awake);
  }
}

/** Whether {@link occludeeCandidates} lists one at rest were it awake (null: it is not known yet whether it is a child of the scene). */
function isCandidate(rest: Rest): boolean | null {
  const root = rootOfRest(rest);
  if (root === rest.object) return true;
  if (root !== null) return root.userData[OCCLUDEE_GROUP_KEY] === true && isMarked(rest.object);
  for (let o = rest.object.parent; o !== null; o = o.parent) if (o.userData[OCCLUDEE_GROUP_KEY] === true) return isMarked(rest.object);
  return null;
}

/**
 * The scene's children and, below each marked group, its visible marked meshes: what the registry follows
 * ({@link OccludeeRegistry.sync}). `flat` (its scene's lists): but for those at rest, whom
 * {@link OccludeeRegistry.syncResting} follows.
 */
export function occludeeCandidates(children: readonly THREE.Object3D[], out: THREE.Object3D[], flat: FlatScene | null = null): THREE.Object3D[] {
  out.length = 0;
  const take = (c: THREE.Object3D): void => {
    if (flat !== null && restOf(c) !== null) return;
    out.push(c);
    if (c.userData[OCCLUDEE_GROUP_KEY] !== true || !c.visible) return;
    pushMarkedVisible(c, out, flat !== null);
  };
  if (flat === null) for (let i = 0; i < children.length; i += 1) take(children[i]!);
  else flat.eachAwake(children, take);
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
/** Those at rest are looked at again every so many looks (what is marked on them, or changes within their materials, tells nobody). */
const RESTING_LOOKS = 16;
/** Counts those rounds, over all registries of the page. */
let restingRounds = 0;

export class OccludeeRegistry {
  private readonly entries = new Map<THREE.Object3D, Entry>();
  private rejected = new WeakMap<THREE.Object3D, RejectedEntry>();
  private stamp = 0;
  /** The looks at those at rest, since which of their rounds what is known of them holds, and the host drawings then. */
  private restingLooks = 0;
  private restingSince = (restingRounds += 1);
  private restingHosts = 0;
  hasStandins = false;
  private readonly kinds: Record<OccludeeKind, number> = Object.fromEntries(OCCLUDEE_KINDS.map((k) => [k, 0])) as Record<OccludeeKind, number>;
  private readonly roles: Record<OccluderRole, number> = Object.fromEntries(OCCLUDER_ROLES.map((r) => [r, 0])) as Record<OccluderRole, number>;

  /**
   * The same as {@link sync} of `candidates` (those that are awake; it is added to) and those at rest. They are slow to read, and what they
   * are to this one changes only once they are awake: they are looked at when they come to rest, and once in a while.
   */
  syncResting(candidates: THREE.Object3D[], resting: Resting): boolean {
    if ((this.restingLooks += 1) % RESTING_LOOKS === 0 || this.restingHosts !== hostDrawings) this.restingSince = restingRounds += 1;
    this.restingHosts = hostDrawings;
    const { rests } = resting;
    const fresh: Rest[] = [];
    let still = 0;
    for (const rest of rests) {
      if (rest.occludeeAt !== this.restingSince) fresh.push(rest);
      else if (rest.occludee !== null) {
        rest.occludee.seen = this.stamp + 1;
        still += 1;
      }
    }
    for (const rest of fresh) if (isCandidate(rest) ?? this.entries.has(rest.object)) candidates.push(rest.object);
    const changed = this.sync(candidates, still);
    for (const rest of fresh) {
      rest.occludee = this.entries.get(rest.object) ?? null;
      // (A stand-in is counted at every look.)
      if (rest.placed && !isOccluderStandin(rest.object)) rest.occludeeAt = this.restingSince;
    }
    return changed;
  }

  /** Follow the scene's drawables (`scene.children`): new ones classified, gone ones dropped; true when that changed anything. `still`: so many more are known to be there, their `seen` this look's. */
  sync(children: readonly THREE.Object3D[], still = 0): boolean {
    this.stamp += 1;
    this.hasStandins = false;
    let changed = false;
    let seen = still;
    for (let i = 0; i < children.length; i += 1) {
      const o = children[i]!;
      const m = o as THREE.Mesh;
      if (m.isMesh !== true) continue;
      const known = this.entries.get(o);
      const optedOut = m.userData[NOT_OCCLUDER_KEY] === true;
      if (known !== undefined && known.material === m.material && known.geometry === m.geometry && known.optedOut === optedOut) {
        known.seen = this.stamp;
        seen += 1;
        continue;
      }
      const mat = m.material;
      const matVer = Array.isArray(mat) ? materialVersionOf(mat) : mat.version;
      const geo = m.geometry;
      const frustumCulled = o.frustumCulled;
      const marked = o.userData[OCCLUDEE_KIND_KEY];
      const standin = isOccluderStandin(m);
      if (standin) this.hasStandins = true;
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
          continue;
        }
        const kind = occludeeKindOf(o);
        if (kind === null) {
          if (rej !== undefined) {
            rej.material = mat;
            rej.matVer = matVer;
            rej.geometry = geo;
            rej.frustumCulled = frustumCulled;
            rej.marked = marked;
            rej.standin = standin;
            rej.optedOut = optedOut;
            rej.transparent = transparent;
            rej.hostDrawings = hostDrawings;
          } else {
            this.rejected.set(o, { material: mat, matVer, geometry: geo, frustumCulled, marked, standin, optedOut, transparent, hostDrawings });
          }
          continue;
        }
        this.rejected.delete(o);
        const role = occluderRoleOfDraw(m, kind);
        this.entries.set(o, { object: m, kind, role, material: mat, geometry: geo, optedOut, seen: this.stamp });
        this.kinds[kind] += 1;
        this.roles[role] += 1;
        seen += 1;
        changed = true;
        continue;
      }
      const kind = occludeeKindOf(o);
      this.kinds[known.kind] -= 1;
      this.roles[known.role] -= 1;
      this.entries.delete(o);
      changed = true;
      if (kind === null) {
        this.rejected.set(o, { material: mat, matVer, geometry: geo, frustumCulled, marked, standin, optedOut, transparent, hostDrawings });
        continue;
      }
      this.rejected.delete(o);
      const role = occluderRoleOfDraw(m, kind);
      this.entries.set(o, { object: m, kind, role, material: mat, geometry: geo, optedOut, seen: this.stamp });
      this.kinds[kind] += 1;
      this.roles[role] += 1;
      seen += 1;
    }
    // Some left the scene: drop them.
    if (seen < this.entries.size) {
      for (const [o, e] of this.entries) {
        if (e.seen === this.stamp) continue;
        this.entries.delete(o);
        this.kinds[e.kind] -= 1;
        this.roles[e.role] -= 1;
      }
      changed = true;
    }
    return changed;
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
    this.restingSince = restingRounds += 1;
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
