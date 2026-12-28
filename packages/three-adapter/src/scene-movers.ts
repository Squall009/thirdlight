/**
 * What moves near the shadowed lamps, as spheres (x, y, z, r): the shadow
 * atlas draws again the views they are in.
 *
 * It hears the render graph's membership: a listed mesh (not three's
 * instanced meshes: their copies are noted by whoever writes them, through
 * `noteMoved`) that the graph moves is noted at once, where it was and where
 * it is, and so is one that comes into the scene, leaves it, or is shown after
 * it was kept from the frames; one that is posed every frame (a skinned
 * mesh, a part of an animated hierarchy, one whose matrix updates itself) is
 * looked at only when `movers` is asked, and only near the lamps, so a page
 * without shadowed lamps never pays for it.
 *
 * What is posed every frame need not move: a figure that stands is, and so is
 * a door whose animation has ended. It counts as moved once a joint, or the
 * part itself, has gone {@link MOVED_M} from where it was when it last did: a
 * shadow is as fine as a lamp's texels, not finer.
 *
 * What nobody marked static may still never move: most of a level's placed
 * models. One the graph has not moved for a while stands (`standsSince`), and
 * the atlas keeps its shadow as it does a static caster's until it moves.
 *
 * Another level of detail of what stands is neither a move nor something new:
 * it stands for as long as the level before it did, and is told apart from
 * what changed (`relevelled`), for its shadow is nearly the same.
 */
import * as THREE from 'three';

import type { BatchMembership } from './batching';
import { CharacterSkeleton } from './character-skeleton';
import { LOD_OWNER_KEY } from './lod-switch';
import { castsWithin, isStaticCaster, MOVING_CASTER_KEY, shadowMovesByMaterial } from './shadow-casters';
import { SPRITE_ROW_KEY } from './sprite-rows';

/** How far a part goes before it counts as moved (m): about a texel of a lamp's largest tile, a metre or two from the lamp. */
const MOVED_M = 0.005;
/** How far a figure's joint carries its flesh (a hand, a head), as a share of the figure's radius. */
const JOINT_REACH = 0.25;
/** The numbers kept of where a part was: its place and two of its axes. */
const PART_NUMBERS = 9;
/** Drawn frames a mesh stays where it is before it counts as standing: what moves is told of every frame. */
const STANDS_AFTER = 20;

const _sphere = new THREE.Sphere();
const _origin = new THREE.Vector3();

/** What moves near the lamps (x, y, z, r each). */
export interface FrameMovers {
  /** Where the lamps see something else since the last drawn frame that is no static caster: it came, left, or was moved from there or to there. */
  readonly changed: ArrayLike<number>;
  /** Where something was shown again that was kept from the frames: static casters among it. */
  readonly shown: ArrayLike<number>;
  /** Posed every frame, and moved since the last drawn one: where it is now (the views it was in are known by having shown it). */
  readonly moved: ArrayLike<number>;
  /** Posed every frame, and stands as it did when it last moved. */
  readonly still: ArrayLike<number>;
  /** Where something that stands is drawn in another level of detail since the last drawn frame. */
  readonly relevelled: ArrayLike<number>;
}

/** Where a mesh was when it was last told of, in which drawn frame, and the shape it had. */
interface Told {
  x: number;
  y: number;
  z: number;
  radius: number;
  frame: number;
  shape: number;
}

/** A thing with levels of detail that is not posed every frame. */
interface Levelled {
  /** Where it stood when a mesh of it was last told of, and the drawn frame since which it does. */
  readonly world: Float64Array;
  frame: number;
  /** The meshes of it in the scene. */
  readonly meshes: Set<THREE.Object3D>;
  /** Spheres of those that left it since the last drawn frame. */
  readonly left: number[];
}

/** What a mesh draws of its geometry, as a number: another one once its vertices were written again. */
function shapeOf(o: THREE.Object3D): number {
  const { id, attributes, index, drawRange } = (o as THREE.Mesh).geometry;
  const p = attributes['position'] as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  const written = p === undefined ? 0 : (p as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true ? (p as THREE.InterleavedBufferAttribute).data.version : (p as THREE.BufferAttribute).version;
  let n = Math.imul(id, 31) + written;
  n = Math.imul(n, 31) + (index?.version ?? 0);
  n = Math.imul(n, 31) + drawRange.start;
  return (Math.imul(n, 31) + (Number.isFinite(drawRange.count) ? drawRange.count : -1)) | 0;
}

/** Whether a part placed by the matrix `e` left the place `was` has of it (from `at`), or turned so that a point `arm` metres from its origin did. */
function partMoved(e: ArrayLike<number>, was: Float64Array, at: number, arm: number): boolean {
  let far = 0;
  for (let i = 0; i < 3; i += 1) far += (e[12 + i]! - was[at + i]!) ** 2;
  const step = MOVED_M * MOVED_M;
  if (far > step) return true;
  // A turn moves at least one of two axes by most of what it moves any point; they are as long as the part is scaled.
  for (let axis = 0; axis < 2; axis += 1) {
    let turn = 0;
    let long = 0;
    for (let i = 0; i < 3; i += 1) {
      const v = e[axis * 4 + i]!;
      turn += (v - was[at + 3 + axis * 3 + i]!) ** 2;
      long += v * v;
    }
    if (turn * arm * arm > step * long) return true;
  }
  return false;
}

function keepPart(e: ArrayLike<number>, into: Float64Array, at: number): void {
  for (let i = 0; i < 3; i += 1) {
    into[at + i] = e[12 + i]!;
    into[at + 3 + i] = e[i]!;
    into[at + 6 + i] = e[4 + i]!;
  }
}

/** Where a listed mesh's sphere lies, into `_sphere` (false: it has none). */
function placeSphere(o: THREE.Object3D): boolean {
  const m = o as THREE.SkinnedMesh;
  if (m.geometry === undefined) return false;
  let bounds = m.isSkinnedMesh === true ? (m.boundingSphere ?? null) : null;
  if (bounds === null) {
    if (m.geometry.boundingSphere === null) m.geometry.computeBoundingSphere();
    bounds = m.geometry.boundingSphere;
  }
  if (bounds === null) return false;
  _sphere.copy(bounds).applyMatrix4(o.matrixWorld);
  return true;
}

export class SceneMovers implements BatchMembership {
  private readonly tracked = new Set<THREE.Object3D>();
  /** The listed meshes posed every frame, whether they move or not. */
  private readonly posed = new Set<THREE.Object3D>();
  /** Where each of those was when it last moved: a skeleton's joints, or the mesh itself. */
  private readonly places = new WeakMap<object, Float64Array>();
  /** Where each of the others was when it was last told of. */
  private readonly told = new WeakMap<THREE.Object3D, Told>();
  /** The things with levels of detail, by their LOD, and those a mesh of has left the scene since the last drawn frame. */
  private readonly levelled = new WeakMap<THREE.Object3D, Levelled>();
  private readonly leaving = new Set<Levelled>();
  /** The drawn frames so far. */
  private frame = 1;
  /** Spheres of what changed the frame before (what `movers` answers) and this frame (filling). */
  private changed: number[] = [];
  private changedFrame: number[] = [];
  private shownLast: number[] = [];
  private shownFrame: number[] = [];
  private relevelled: number[] = [];
  private relevelledFrame: number[] = [];
  /** Spheres of the posed meshes looked at since the last drawn frame: those that moved, and those that stand. */
  private readonly moving: number[] = [];
  private readonly still: number[] = [];
  /** The posed meshes looked at since the last drawn frame, and what was found of a skeleton (several meshes share one). */
  private readonly looked = new Set<THREE.Object3D>();
  private readonly skeletons = new Map<THREE.Skeleton, boolean>();

  listed(o: THREE.Object3D): void {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true || (m as THREE.InstancedMesh).isInstancedMesh === true) return;
    this.tracked.add(o);
    if ((o as THREE.SkinnedMesh).isSkinnedMesh === true || o.userData[MOVING_CASTER_KEY] === true || o.matrixWorldAutoUpdate || o.matrixAutoUpdate) this.posed.add(o);
    this.noteMover(o, true);
  }

  unlisted(o: THREE.Object3D): void {
    if (!this.tracked.delete(o)) return;
    this.noteMover(o);
    this.posed.delete(o);
    this.told.delete(o);
  }

  moved(o: THREE.Object3D): void {
    if (this.tracked.has(o) && !this.posed.has(o)) this.noteMover(o);
  }

  dropped(o: THREE.Object3D): void {
    this.unlisted(o);
  }

  /** The meshes below `root` were told to cast (a model just attached: it was listed before that was known). */
  castsNow(root: THREE.Object3D): void {
    root.traverse((o) => this.moved(o));
  }

  /**
   * `roots` are in the frames again, which were kept from them while their programs were built: what is below them
   * casts from now on, static or not. The key light's map finds what it lacks as it draws; a lamp's view drawn
   * meanwhile stays without it until it is told.
   */
  shown(roots: readonly THREE.Object3D[]): void {
    for (const root of roots) {
      root.traverse((o) => {
        if (!o.castShadow || (o as THREE.Mesh).isMesh !== true) return;
        // A draw of many objects that does not say where they are: anywhere.
        if (!(this.tracked.has(o) && placeSphere(o)) && castsWithin(o, _sphere) === null) _sphere.set(_origin, Infinity);
        this.noteSphere(this.shownFrame);
      });
    }
  }

  /** Spheres (x, y, z, r) of what moved outside the render graph's hearing (copies of an instance set written in place). */
  noteMoved(spheres: ArrayLike<number>): void {
    for (let i = 0; i < spheres.length; i++) this.changedFrame.push(spheres[i]!);
  }

  /** Once a drawn frame: what changed since the last one becomes what `movers` answers. */
  update(): void {
    this.frame += 1;
    for (const thing of this.leaving) this.noteLeft(thing);
    this.leaving.clear();
    [this.changed, this.changedFrame] = [this.changedFrame, this.changed];
    this.changedFrame.length = 0;
    [this.relevelled, this.relevelledFrame] = [this.relevelledFrame, this.relevelled];
    this.relevelledFrame.length = 0;
    [this.shownLast, this.shownFrame] = [this.shownFrame, this.shownLast];
    this.shownFrame.length = 0;
    this.moving.length = 0;
    this.still.length = 0;
    this.looked.clear();
    this.skeletons.clear();
  }

  /**
   * The drawn frame since which the mesh `o`, which is no static caster, stands as it is: it was not moved for a while,
   * and nothing else changes its shadow either (0: it moves, moved just now, or is not known here).
   */
  standsSince(o: THREE.Object3D): number {
    const t = this.told.get(o);
    if (t === undefined || shadowMovesByMaterial(o) || o.userData[SPRITE_ROW_KEY] !== undefined || (o as THREE.Mesh).morphTargetInfluences !== undefined) return 0;
    const shape = shapeOf(o);
    if (shape !== t.shape) {
      t.shape = shape;
      t.frame = this.frame;
    }
    return this.frame - t.frame < STANDS_AFTER ? 0 : t.frame;
  }

  /** What moved since the last drawn frame, and what could have and did not, within the spheres `lamps` (x, y, z, r each). */
  movers(lamps: ArrayLike<number>): FrameMovers {
    for (const o of this.posed) {
      if (!o.castShadow || this.looked.has(o) || !placeSphere(o) || !reaches(_sphere, lamps)) continue;
      this.looked.add(o);
      const { center: c, radius } = _sphere;
      (this.left(o, radius) ? this.moving : this.still).push(c.x, c.y, c.z, radius);
    }
    return { changed: this.changed, shown: this.shownLast, moved: this.moving, still: this.still, relevelled: this.relevelled };
  }

  /** Whether a posed mesh left the place it was in when it last did (it is there from now on). */
  private left(o: THREE.Object3D, radius: number): boolean {
    const skeleton = (o as THREE.SkinnedMesh).isSkinnedMesh === true ? (o as THREE.SkinnedMesh).skeleton : undefined;
    if (skeleton === undefined) return this.leftPlace(o, [o], 2 * radius);
    let gone = this.skeletons.get(skeleton);
    if (gone === undefined) {
      if (skeleton instanceof CharacterSkeleton) skeleton.settle();
      this.skeletons.set(skeleton, (gone = this.leftPlace(skeleton, skeleton.bones, JOINT_REACH * radius)));
    }
    return gone;
  }

  private leftPlace(key: object, parts: readonly THREE.Object3D[], arm: number): boolean {
    let was = this.places.get(key);
    let gone = was === undefined || was.length !== parts.length * PART_NUMBERS;
    for (let i = 0; i < parts.length && !gone; i += 1) gone = partMoved(parts[i]!.matrixWorld.elements, was!, i * PART_NUMBERS, arm);
    if (!gone) return false;
    if (was === undefined || was.length !== parts.length * PART_NUMBERS) this.places.set(key, (was = new Float64Array(parts.length * PART_NUMBERS)));
    for (let i = 0; i < parts.length; i += 1) keepPart(parts[i]!.matrixWorld.elements, was, i * PART_NUMBERS);
    return true;
  }

  /**
   * `o` came into the scene (`came`), left it or was moved. A static caster is not a mover: what changes of it is
   * reported to the static shadows, which the lamps hear too.
   */
  private noteMover(o: THREE.Object3D, came = false): void {
    if (!o.castShadow || isStaticCaster(o) || !placeSphere(o)) return;
    const posed = this.posed.has(o);
    const lod = posed ? undefined : (o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined);
    if (lod !== undefined && this.noteLevel(o, lod, came)) return;
    this.noteSphere(this.changedFrame);
    if (posed) return;
    const { center: c, radius } = _sphere;
    const was = this.told.get(o);
    if (was === undefined) {
      this.told.set(o, { x: c.x, y: c.y, z: c.z, radius, frame: this.frame, shape: shapeOf(o) });
      return;
    }
    // A view that holds only the place it left would keep its shadow there.
    if (was.x !== c.x || was.y !== c.y || was.z !== c.z) this.changedFrame.push(was.x, was.y, was.z, was.radius);
    was.x = c.x;
    was.y = c.y;
    was.z = c.z;
    was.radius = radius;
    was.frame = this.frame;
  }

  /**
   * The same (`_sphere` round it) of a mesh of `lod`. True: it is a level that comes or goes of what stands there
   * (whether one that goes leaves another behind is known once the frame's have come: {@link noteLeft}).
   */
  private noteLevel(o: THREE.Object3D, lod: THREE.Object3D, came: boolean): boolean {
    let thing = this.levelled.get(lod);
    if (thing === undefined) this.levelled.set(lod, (thing = { world: new Float64Array(16).fill(Number.NaN), frame: 0, meshes: new Set(), left: [] }));
    const { center: c, radius } = _sphere;
    if (!this.tracked.has(o)) {
      thing.meshes.delete(o);
      thing.left.push(c.x, c.y, c.z, radius);
      this.leaving.add(thing);
      return true;
    }
    const { elements } = lod.matrixWorld;
    const here = came && thing.frame < this.frame && (thing.left.length > 0 || thing.meshes.size > 0) && thing.world.every((v, i) => v === elements[i]);
    thing.meshes.add(o);
    if (!here) {
      thing.world.set(elements);
      thing.frame = this.frame;
      return false;
    }
    this.told.set(o, { x: c.x, y: c.y, z: c.z, radius, frame: thing.frame, shape: shapeOf(o) });
    this.noteSphere(this.relevelledFrame);
    return true;
  }

  /** What left `thing` since the last drawn frame was a level of it where another is in the scene now; else it is gone. */
  private noteLeft(thing: Levelled): void {
    const into = thing.meshes.size > 0 ? this.relevelledFrame : this.changedFrame;
    for (let i = 0; i < thing.left.length; i += 1) into.push(thing.left[i]!);
    thing.left.length = 0;
  }

  private noteSphere(into: number[]): void {
    const { center: c, radius } = _sphere;
    into.push(c.x, c.y, c.z, radius);
  }
}

/** Whether `s` reaches into one of `spheres` (x, y, z, r each). */
function reaches(s: THREE.Sphere, spheres: ArrayLike<number>): boolean {
  const { center: c, radius } = s;
  for (let i = 0; i + 3 < spheres.length; i += 4) {
    const r = spheres[i + 3]! + radius;
    if ((spheres[i]! - c.x) ** 2 + (spheres[i + 1]! - c.y) ** 2 + (spheres[i + 2]! - c.z) ** 2 < r * r) return true;
  }
  return false;
}
