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
 * Cloth that hangs (hanging-cloth.ts) is posed only as it swings, so the graph
 * says when that is, as it does of what it places: a curtain in a still room
 * stands, and nobody looks at its joints.
 *
 * How far each went is told with it (`movedBy`, `changedBy`): a sleeve in the
 * wind changes a lamp's view less than a runner does, and waits longer for it.
 *
 * What nobody marked static may still never move: most of a level's placed
 * models. One the graph has not moved for a while stands (`standsSince`), and
 * the atlas keeps its shadow as it does a static caster's until it moves. One
 * that stood and moved again only paused (what a walker carries): each time it
 * has to stand longer before it counts as standing again.
 *
 * A plant sways by its material's own wind, which ends some way from the eye
 * (wind-reach.ts), and leans from what presses into the interaction field
 * round it. Past both it is a mesh like any other, and most of a level's
 * plants are past both: it stands there, and stirs as an eye comes near it.
 *
 * Another level of detail of what stands is neither a move nor something new:
 * it stands for as long as the level before it did, and is told apart from
 * what changed (`relevelled`), for its shadow is nearly the same.
 *
 * The key light's kept map takes in what stands as well ({@link StandingCasters}),
 * and is told at once when one of those moves, goes or is changed.
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three';

import type { BatchMembership } from './batching';
import { CharacterSkeleton, PLACE_FLOATS } from './character-skeleton';
import { INTERACTION_REACH_M } from './interaction-field';
import { LOD_OWNER_KEY } from './lod-switch';
import type { MoveHearer } from './object-news';
import { castsForMany, castsWithin, HANGING_CASTER_KEY, isStaticCaster, MOVING_CASTER_KEY, shadowMovesWithin, type StandingCasters, type StaticShadowRevision } from './shadow-casters';
import { SPRITE_ROW_KEY } from './sprite-rows';
import { nearestSq, type EyeList } from './view-eyes';

/** How far a part goes before it counts as moved (m): about a texel of a lamp's largest tile, a metre or two from the lamp. */
const MOVED_M = 0.005;
/** How far a figure's joint carries its flesh (a hand, a head), as a share of the figure's radius. */
const JOINT_REACH = 0.25;
/** A joint nearer than this to the one that carries it (a finger's to its hand; a share of the same) goes where that one does. */
const JOINT_APART = 0.12;
/** The numbers kept of where a part was: its place and two of its axes. */
const PART_NUMBERS = 9;
/** Drawn frames a mesh stays where it is before it counts as standing: what moves is told of every frame. */
const STANDS_AFTER = 20;
/** Each time one that stood moves again it has to stay this many times as long as before, up to {@link STANDS_AFTER_MOST} frames. */
const STANDS_LONGER = 4;
const STANDS_AFTER_MOST = STANDS_AFTER * STANDS_LONGER ** 3;
/**
 * Drawn frames from one look at what a thing that stands wears and draws to the next. Who changes either says so
 * ({@link SceneMovers.changedInPlace}); this finds what nobody said, and hundreds of things are asked for every frame.
 */
const LOOKS_APART = 4;
/** How much farther than it sways (m) an eye has to be from a plant that swayed for it to stand: one at the edge does not come and go. */
const SWAY_BAND_M = 2;

const _sphere = new THREE.Sphere();
const _origin = new THREE.Vector3();

/** What moves near the lamps (x, y, z, r each). */
export interface FrameMovers {
  /** Where the lamps see something else since the last drawn frame that is no static caster: it came, left, or was moved from there or to there. */
  readonly changed: ArrayLike<number>;
  /** How far each of those went (m; Infinity: it came or left, or nobody knows). */
  readonly changedBy: ArrayLike<number>;
  /** Where something was shown again that was kept from the frames: static casters among it. */
  readonly shown: ArrayLike<number>;
  /** Posed every frame, and moved since the last drawn one: where it is now (the views it was in are known by having shown it). */
  readonly moved: ArrayLike<number>;
  /** How far the part of each that went the furthest did (m). */
  readonly movedBy: ArrayLike<number>;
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
  /** How it was placed ({@link PART_NUMBERS}), and the frames it has to stay there to stand. */
  readonly place: Float64Array;
  rest: number;
  /**
   * The drawn frame it was looked at in last ({@link LOOKS_APART}; 0: not yet), and what was found: how near an eye its
   * material moves its shadow ({@link shadowMovesWithin}), and whether something of it may change every frame unseen.
   */
  lookedAt: number;
  within: number | null;
  restless: boolean;
  /** Whether its material moved it when that was last asked (null: not yet), and the drawn frame that was in. */
  sways: boolean | null;
  swaysAt: number;
}

/** A thing with levels of detail that is not posed every frame. */
interface Levelled {
  /** Where it stood when a mesh of it was last told of, the drawn frame since which it does, and the frames it has to stay there to stand. */
  readonly world: Float64Array;
  frame: number;
  rest: number;
  /** The meshes of it in the scene. */
  readonly meshes: Set<THREE.Object3D>;
  /** Spheres of those that left it since the last drawn frame, one of them, and whether they did because the thing is a speck from where it is seen. */
  readonly left: number[];
  one: THREE.Object3D | null;
  speck: boolean;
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

/** Numbers of an axis (and of the place) in a matrix's elements. */
const MATRIX_COLUMN = 4;
/** The same in a pose's list (character-skeleton.ts). */
const PLACE_COLUMN = PLACE_FLOATS / 4;

/**
 * How far a part is from the place `was` has of it (from `at`), or a point `arm` metres from its origin by its turn if
 * that went further, squared. `e` holds how it is placed from `from` on: its axes and its place, `column` numbers each.
 */
function partStep(e: ArrayLike<number>, from: number, column: number, was: Float64Array, at: number, arm: number): number {
  const p = from + 3 * column;
  const dx = e[p]! - was[at]!;
  const dy = e[p + 1]! - was[at + 1]!;
  const dz = e[p + 2]! - was[at + 2]!;
  let far = dx * dx + dy * dy + dz * dz;
  const armSq = arm * arm;
  // A turn moves at least one of two axes by most of what it moves any point; they are as long as the part is scaled.
  const a0x = e[from]!;
  const a0y = e[from + 1]!;
  const a0z = e[from + 2]!;
  const t0x = a0x - was[at + 3]!;
  const t0y = a0y - was[at + 4]!;
  const t0z = a0z - was[at + 5]!;
  const long0 = a0x * a0x + a0y * a0y + a0z * a0z;
  if (long0 > 0) {
    const s0 = ((t0x * t0x + t0y * t0y + t0z * t0z) * armSq) / long0;
    if (s0 > far) far = s0;
  }
  const f1 = from + column;
  const a1x = e[f1]!;
  const a1y = e[f1 + 1]!;
  const a1z = e[f1 + 2]!;
  const t1x = a1x - was[at + 6]!;
  const t1y = a1y - was[at + 7]!;
  const t1z = a1z - was[at + 8]!;
  const long1 = a1x * a1x + a1y * a1y + a1z * a1z;
  if (long1 > 0) {
    const s1 = ((t1x * t1x + t1y * t1y + t1z * t1z) * armSq) / long1;
    if (s1 > far) far = s1;
  }
  return far;
}

/** Keep how a part is placed ({@link partStep}'s `e`) in `into`, from `at` on. */
function keepPart(e: ArrayLike<number>, from: number, column: number, into: Float64Array, at: number): void {
  const f1 = from + column;
  const p = from + 3 * column;
  into[at] = e[p]!;
  into[at + 1] = e[p + 1]!;
  into[at + 2] = e[p + 2]!;
  into[at + 3] = e[from]!;
  into[at + 4] = e[from + 1]!;
  into[at + 5] = e[from + 2]!;
  into[at + 6] = e[f1]!;
  into[at + 7] = e[f1 + 1]!;
  into[at + 8] = e[f1 + 2]!;
}

/**
 * Which of a figure's `bones` are looked at to tell whether it moved (their places in the list): those at least `apart`
 * metres from the nearest one looked at that carries them. Half of a figure's bones are its fingers and its face.
 */
function jointsApart(bones: readonly THREE.Bone[], posed: CharacterSkeleton['posedAt'], apart: number): Int32Array {
  const index = new Map<THREE.Object3D, number>(bones.map((b, k) => [b, k]));
  const at = (k: number, i: number): number => (posed !== null ? posed.places[posed.from[k]! + 3 * PLACE_COLUMN + i]! : bones[k]!.matrixWorld.elements[3 * MATRIX_COLUMN + i]!);
  // By bone, the one looked at for it: itself, or one that carries it.
  const by = new Int32Array(bones.length).fill(-1);
  const lookedAt = (k: number): number => {
    if (by[k]! >= 0) return by[k]!;
    let up = bones[k]!.parent;
    while (up !== null && !index.has(up)) up = up.parent;
    const p = up === null ? k : lookedAt(index.get(up)!);
    return (by[k] = Math.hypot(at(k, 0) - at(p, 0), at(k, 1) - at(p, 1), at(k, 2) - at(p, 2)) < apart ? p : k);
  };
  return Int32Array.from(new Set(bones.map((_, k) => lookedAt(k))));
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

/** A listed mesh, and what is kept of it: what moves is told of in every frame, and is not looked for each time. */
class Listed implements MoveHearer {
  /** It is posed every frame, whether it moves or not. */
  posed = false;
  /** Where it was when it was last told of (null: not yet, or it is posed). */
  told: Told | null = null;
  /** The drawn frame it was looked at in as one that is posed. */
  lookedAt = -1;

  constructor(
    readonly o: THREE.Object3D,
    readonly of: SceneMovers,
  ) {}

  moved(): void {
    this.of.movedNow(this);
  }
}

interface TrackedMesh extends THREE.Object3D {
  _tlMover?: Listed;
}

export class SceneMovers implements BatchMembership, StandingCasters {
  private readonly tracked = new Map<THREE.Object3D, Listed>();
  private shared = false;
  /** The listed meshes posed every frame, whether they move or not. */
  private readonly posed = new Set<Listed>();
  /** Where each of those was when it last moved: a skeleton's joints that are looked at, or the mesh itself. */
  private readonly places = new WeakMap<object, { readonly joints: Int32Array | null; readonly was: Float64Array }>();
  /** The things with levels of detail, by their LOD, and those a mesh of has left the scene since the last drawn frame. */
  private readonly levelled = new WeakMap<THREE.Object3D, Levelled>();
  private leaving = new Set<Levelled>();
  /** The drawn frames so far, and the eyes this one is seen from (null: not known, the wind may reach anything). */
  private frame = 1;
  private eyes: EyeList | null = null;
  /** Spheres of what changed the frame before (what `movers` answers) and this frame (filling), and how far each went. */
  private changed: number[] = [];
  private changedFrame: number[] = [];
  private changedBy: number[] = [];
  private changedByFrame: number[] = [];
  private shownLast: number[] = [];
  private shownFrame: number[] = [];
  private relevelled: number[] = [];
  private relevelledFrame: number[] = [];
  /** Spheres of the posed meshes looked at since the last drawn frame: those that moved, how far, and those that stand. */
  private readonly moving: number[] = [];
  private readonly movingBy: number[] = [];
  private readonly still: number[] = [];
  /** How far a skeleton went since the last drawn frame (several meshes share one). */
  private skeletons = new Map<THREE.Skeleton, number>();

  /** `statics`: what the key light's kept maps hear (null: there are none). */
  constructor(private readonly statics: Pick<StaticShadowRevision, 'strayed' | 'relevelled'> | null = null) {}

  private listedOf(o: THREE.Object3D): Listed | undefined {
    const l = (o as TrackedMesh)._tlMover;
    if (l !== undefined && l.of === this) return l;
    return this.shared ? this.tracked.get(o) : undefined;
  }

  listed(o: THREE.Object3D): void {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true || (m as THREE.InstancedMesh).isInstancedMesh === true) return;
    let l = this.listedOf(o);
    if (l === undefined) {
      l = new Listed(o, this);
      this.tracked.set(o, l);
      const prev = (o as TrackedMesh)._tlMover;
      if (prev !== undefined && prev.of !== this) {
        this.shared = true;
        prev.of.shared = true;
      }
      (o as TrackedMesh)._tlMover = l;
    }
    this.isPosed(l);
    this.noteMover(l, true, true);
  }

  unlisted(o: THREE.Object3D, byLevel = false): void {
    const l = this.listedOf(o);
    if (l === undefined) return;
    this.tracked.delete(o);
    if ((o as TrackedMesh)._tlMover === l) (o as TrackedMesh)._tlMover = undefined;
    this.noteMover(l, false, false, byLevel);
    this.posed.delete(l);
  }

  moved(o: THREE.Object3D): void {
    this.listedOf(o)?.moved();
  }

  hears(o: THREE.Object3D, into: MoveHearer[]): void {
    const l = this.listedOf(o);
    if (l !== undefined) into.push(l);
  }

  /** `l`, which is listed, was placed. */
  movedNow(l: Listed): void {
    if (!this.isPosed(l)) this.noteMover(l, true);
  }

  /** Whether the listed mesh `l` is posed every frame. (One that hung may be played on from now on, and the other way round.) */
  private isPosed(l: Listed): boolean {
    const { o } = l;
    const posed = o.userData[HANGING_CASTER_KEY] !== true && ((o as THREE.SkinnedMesh).isSkinnedMesh === true || o.userData[MOVING_CASTER_KEY] === true || o.matrixWorldAutoUpdate || o.matrixAutoUpdate);
    if (posed === l.posed) return posed;
    l.posed = posed;
    if (posed) {
      this.posed.add(l);
      l.told = null;
      this.statics?.strayed(o);
    } else this.posed.delete(l);
    return posed;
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
        if (!(this.listedOf(o) !== undefined && placeSphere(o)) && castsWithin(o, _sphere) === null) _sphere.set(_origin, Infinity);
        this.noteSphere(this.shownFrame);
      });
    }
  }

  /** Spheres (x, y, z, r) of what moved outside the render graph's hearing (copies of an instance set written in place), nobody knows how far. */
  noteMoved(spheres: ArrayLike<number>): void {
    for (let i = 0; i < spheres.length; i++) this.changedFrame.push(spheres[i]!);
    for (let i = 0; i < spheres.length; i += 4) this.changedByFrame.push(Number.POSITIVE_INFINITY);
  }

  /**
   * The mesh `o`, which draws many copies, holds them all within other bounds now. (Whoever writes the copies says which
   * went where: {@link noteMoved}.) Its wind, and what else depends on how near an eye is to it, is asked by these.
   */
  rebound(o: THREE.Object3D): void {
    const told = this.listedOf(o)?.told ?? null;
    if (told === null || !placeSphere(o)) return;
    told.x = _sphere.center.x;
    told.y = _sphere.center.y;
    told.z = _sphere.center.z;
    told.radius = _sphere.radius;
    told.swaysAt = 0;
  }

  /** Once a drawn frame, seen from `eyes`: what changed since the last one becomes what `movers` answers. */
  update(eyes: EyeList | null = null): void {
    this.frame += 1;
    this.eyes = eyes;
    for (const thing of this.leaving) this.noteLeft(thing);
    this.leaving = emptied(this.leaving);
    [this.changed, this.changedFrame] = [this.changedFrame, this.changed];
    [this.changedBy, this.changedByFrame] = [this.changedByFrame, this.changedBy];
    this.changedFrame.length = this.changedByFrame.length = 0;
    [this.relevelled, this.relevelledFrame] = [this.relevelledFrame, this.relevelled];
    this.relevelledFrame.length = 0;
    [this.shownLast, this.shownFrame] = [this.shownFrame, this.shownLast];
    this.shownFrame.length = 0;
    this.moving.length = this.movingBy.length = 0;
    this.still.length = 0;
    this.skeletons = emptied(this.skeletons);
  }

  /**
   * The drawn frame since which the mesh `o`, which is no static caster, stands as it is: it was not moved for a while,
   * and nothing else changes its shadow either (0: it moves, moved just now, or is not known here).
   */
  standsSince(o: THREE.Object3D): number {
    return this.standsListed(o, this.listedOf(o)?.told ?? null);
  }

  private standsListed(o: THREE.Object3D, t: Told | null): number {
    // (What moved just now is asked for by every map that draws it: whatever else became of it is looked at once it rests.)
    if (t === null || this.frame - t.frame < t.rest) return 0;
    if (t.lookedAt === 0 || this.frame - t.lookedAt >= LOOKS_APART) this.lookAt(o, t);
    if (t.restless || this.sways(t)) return 0;
    return this.frame - t.frame < t.rest ? 0 : t.frame;
  }

  /** Look at what `o`, which was not moved for a while, wears and draws. */
  private lookAt(o: THREE.Object3D, t: Told): void {
    // (Those first looked at in one frame are not all looked at in one frame again.)
    t.lookedAt = t.lookedAt === 0 ? Math.max(1, this.frame - (o.id % LOOKS_APART)) : this.frame;
    t.within = shadowMovesWithin(o);
    t.restless = o.userData[SPRITE_ROW_KEY] !== undefined || (o as THREE.Mesh).morphTargetInfluences !== undefined;
    const shape = shapeOf(o);
    if (shape === t.shape) return;
    t.shape = shape;
    t.rest = restAfter(this.frame - t.frame, t.rest);
    t.frame = this.frame;
  }

  /** Whether its material moves the shadow of what `t` is told of in this drawn frame: a plant's does near an eye. (Asked for each of several maps, worked out once.) */
  private sways(t: Told): boolean {
    const { within } = t;
    if (within === 0) return false;
    if (within === null || this.eyes === null) return true;
    if (t.swaysAt === this.frame) return t.sways!;
    const lim = Math.max(within, INTERACTION_REACH_M) + (t.sways === true ? SWAY_BAND_M : 0) + t.radius;
    const sways = lim > 0 && nearestSq(this.eyes, t.x, t.y, t.z) < lim * lim;
    if (t.sways !== null && sways !== t.sways) {
      if (sways) t.rest = restAfter(this.frame - t.frame, t.rest);
      t.frame = this.frame;
    }
    t.sways = sways;
    t.swaysAt = this.frame;
    return sways;
  }

  stands(o: THREE.Object3D): boolean {
    // A draw of many objects tells the static maps of them itself.
    if (castsForMany(o)) return false;
    const l = this.listedOf(o);
    if (l !== undefined) return this.standsListed(o, l.told) !== 0;
    // It left the scene for another level of detail of its thing, which casts nearly the same.
    const lod = o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined;
    const thing = lod === undefined ? undefined : this.levelled.get(lod);
    return thing !== undefined && thing.meshes.size > 0 && this.frame - thing.frame >= thing.rest;
  }

  stirs(o: THREE.Object3D): void {
    const t = this.listedOf(o)?.told;
    if (t !== undefined && t !== null) {
      t.rest = restAfter(this.frame - t.frame, t.rest);
      t.frame = this.frame;
    }
    const lod = o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined;
    if (lod !== undefined) {
      const lt = this.levelled.get(lod);
      if (lt !== undefined) {
        lt.rest = restAfter(this.frame - lt.frame, lt.rest);
        lt.frame = this.frame;
      }
    }
  }

  levelsOf(o: THREE.Object3D): Iterable<THREE.Object3D> {
    const lod = o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined;
    return (lod === undefined ? undefined : this.levelled.get(lod)?.meshes) ?? NO_LEVELS;
  }

  /** What the mesh `o` draws or wears was changed where it stands: it casts otherwise from now on. */
  changedInPlace(o: THREE.Object3D): void {
    if (this.listedOf(o) === undefined || isStaticCaster(o)) return;
    this.stirs(o);
    this.statics?.strayed(o);
  }

  /** What moved since the last drawn frame, and what could have and did not, within the spheres `lamps` (x, y, z, r each). */
  movers(lamps: ArrayLike<number>): FrameMovers {
    for (const l of this.posed) {
      const { o } = l;
      if (!o.castShadow || l.lookedAt === this.frame || !placeSphere(o) || !reaches(_sphere, lamps)) continue;
      l.lookedAt = this.frame;
      const { center: c, radius } = _sphere;
      const by = this.left(o, radius);
      if (by > 0) this.movingBy.push(by);
      (by > 0 ? this.moving : this.still).push(c.x, c.y, c.z, radius);
    }
    return { changed: this.changed, changedBy: this.changedBy, shown: this.shownLast, moved: this.moving, movedBy: this.movingBy, still: this.still, relevelled: this.relevelled };
  }

  /** How far a posed mesh is from the place it was in when it last left one (0: it has not left it; else it is there from now on). */
  private left(o: THREE.Object3D, radius: number): number {
    const skeleton = (o as THREE.SkinnedMesh).isSkinnedMesh === true ? (o as THREE.SkinnedMesh).skeleton : undefined;
    if (skeleton === undefined) return this.leftPlace(o, radius);
    let gone = this.skeletons.get(skeleton);
    if (gone === undefined) this.skeletons.set(skeleton, (gone = this.leftPose(skeleton, radius)));
    return gone;
  }

  private leftPlace(o: THREE.Object3D, radius: number): number {
    const { elements } = o.matrixWorld;
    let last = this.places.get(o);
    let far = Number.POSITIVE_INFINITY;
    if (last === undefined) this.places.set(o, (last = { joints: null, was: new Float64Array(PART_NUMBERS) }));
    else far = partStep(elements, 0, MATRIX_COLUMN, last.was, 0, 2 * radius);
    if (far <= MOVED_M * MOVED_M) return 0;
    keepPart(elements, 0, MATRIX_COLUMN, last.was, 0);
    return Math.sqrt(far);
  }

  /** The same of a figure `radius` metres large, by its joints: from the list its pose has them in, or from the bones themselves. */
  private leftPose(skeleton: THREE.Skeleton, radius: number): number {
    const posed = skeleton instanceof CharacterSkeleton ? skeleton.posedAt : null;
    let last = this.places.get(skeleton);
    let far = 0;
    if (last === undefined) {
      const joints = jointsApart(skeleton.bones, posed, JOINT_APART * radius);
      this.places.set(skeleton, (last = { joints, was: new Float64Array(joints.length * PART_NUMBERS) }));
      far = Number.POSITIVE_INFINITY;
    }
    const { was } = last;
    const joints = last.joints!;
    if (posed !== null) {
      const { places, from } = posed;
      if (far === 0) {
        const arm = JOINT_REACH * radius;
        for (let i = 0; i < joints.length; i += 1) {
          const step = partStep(places, from[joints[i]!]!, PLACE_COLUMN, was, i * PART_NUMBERS, arm);
          if (step > far) far = step;
        }
      }
      if (far <= MOVED_M * MOVED_M) return 0;
      for (let i = 0; i < joints.length; i += 1) {
        keepPart(places, from[joints[i]!]!, PLACE_COLUMN, was, i * PART_NUMBERS);
      }
    } else {
      const { bones } = skeleton;
      if (far === 0) {
        const arm = JOINT_REACH * radius;
        for (let i = 0; i < joints.length; i += 1) {
          const step = partStep(bones[joints[i]!]!.matrixWorld.elements, 0, MATRIX_COLUMN, was, i * PART_NUMBERS, arm);
          if (step > far) far = step;
        }
      }
      if (far <= MOVED_M * MOVED_M) return 0;
      for (let i = 0; i < joints.length; i += 1) {
        keepPart(bones[joints[i]!]!.matrixWorld.elements, 0, MATRIX_COLUMN, was, i * PART_NUMBERS);
      }
    }
    return Math.sqrt(far);
  }

  /**
   * `l` came into the scene (`came`), left it (it is not `here`) or was moved. A static caster is not a mover: what changes
   * of it is reported to the static shadows, which the lamps hear too.
   */
  private noteMover(l: Listed, here: boolean, came = false, byLevel = false): void {
    const { o, posed, told: was } = l;
    if (!o.castShadow || isStaticCaster(o) || !placeSphere(o)) return;
    // What hangs was posed again: it moved if its joints did.
    const swung = here && o.userData[HANGING_CASTER_KEY] === true ? this.left(o, _sphere.radius) : null;
    if (swung === 0 && !came && was !== null) return;
    const lod = posed ? undefined : (o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined);
    if (lod !== undefined && this.noteLevel(l, lod, here, came, byLevel)) return;
    // (One that moved in the last drawn frame has left the kept maps already: they take what stands for a while.)
    if (!posed && (came || !here || was === null || this.frame - was.frame > 1)) this.statics?.strayed(o);
    this.noteSphere(this.changedFrame);
    const { elements } = o.matrixWorld;
    const { center: c, radius } = _sphere;
    const by = was === null || came || !here ? Number.POSITIVE_INFINITY : (swung ?? Math.sqrt(partStep(elements, 0, MATRIX_COLUMN, was.place, 0, 2 * radius)));
    this.changedByFrame.push(by);
    if (posed) return;
    if (was === null) {
      l.told = this.toldNow(o, this.frame, lod === undefined ? STANDS_AFTER : this.levelled.get(lod)!.rest);
      return;
    }
    // A view that holds only the place it left would keep its shadow there.
    if (was.x !== c.x || was.y !== c.y || was.z !== c.z) {
      this.changedFrame.push(was.x, was.y, was.z, was.radius);
      this.changedByFrame.push(by);
    }
    was.x = c.x;
    was.y = c.y;
    was.z = c.z;
    was.radius = radius;
    was.rest = restAfter(this.frame - was.frame, was.rest);
    was.frame = this.frame;
    keepPart(elements, 0, MATRIX_COLUMN, was.place, 0);
  }

  /** What is told of `o` (`_sphere` round it), which stands there since the drawn frame `frame`. */
  private toldNow(o: THREE.Object3D, frame: number, rest: number): Told {
    const { center: c, radius } = _sphere;
    const place = new Float64Array(PART_NUMBERS);
    keepPart(o.matrixWorld.elements, 0, MATRIX_COLUMN, place, 0);
    return { x: c.x, y: c.y, z: c.z, radius, frame, shape: shapeOf(o), place, rest, lookedAt: 0, within: null, restless: false, sways: null, swaysAt: 0 };
  }

  /**
   * The same (`_sphere` round it) of a mesh of `lod`. True: it is a level that comes or goes of what stands there
   * (whether one that goes leaves another behind is known once the frame's have come: {@link noteLeft}).
   */
  private noteLevel(l: Listed, lod: THREE.Object3D, inScene: boolean, came: boolean, byLevel: boolean): boolean {
    const { o } = l;
    let thing = this.levelled.get(lod);
    if (thing === undefined) this.levelled.set(lod, (thing = { world: new Float64Array(16).fill(Number.NaN), frame: 0, rest: STANDS_AFTER, meshes: new Set(), left: [], one: null, speck: false }));
    const { center: c, radius } = _sphere;
    if (!inScene) {
      thing.meshes.delete(o);
      thing.left.push(c.x, c.y, c.z, radius);
      thing.one = o;
      thing.speck = byLevel;
      this.leaving.add(thing);
      return true;
    }
    const { elements } = lod.matrixWorld;
    const here = came && thing.frame < this.frame && (thing.left.length > 0 || thing.meshes.size > 0) && thing.world.every((v, i) => v === elements[i]);
    thing.meshes.add(o);
    if (!here) {
      if (thing.frame > 0) thing.rest = restAfter(this.frame - thing.frame, thing.rest);
      thing.world.set(elements);
      thing.frame = this.frame;
      return false;
    }
    l.told = this.toldNow(o, thing.frame, thing.rest);
    this.noteSphere(this.relevelledFrame);
    this.statics?.relevelled(o);
    return true;
  }

  /** What left `thing` since the last drawn frame was a level of it where another is in the scene now; else it is gone. */
  private noteLeft(thing: Levelled): void {
    const gone = thing.meshes.size === 0;
    const into = gone ? this.changedFrame : this.relevelledFrame;
    for (let i = 0; i < thing.left.length; i += 1) into.push(thing.left[i]!);
    if (gone) {
      for (let i = 0; i < thing.left.length; i += 4) this.changedByFrame.push(Number.POSITIVE_INFINITY);
      this.statics?.strayed(thing.one!, thing.speck);
    }
    thing.left.length = 0;
    thing.one = null;
  }

  private noteSphere(into: number[]): void {
    const { center: c, radius } = _sphere;
    into.push(c.x, c.y, c.z, radius);
  }
}

const NO_LEVELS: readonly THREE.Object3D[] = [];

/** The frames a thing that moves now, `stayed` frames after it last did, has to stay from now on to stand (it had to stay `rest`). */
function restAfter(stayed: number, rest: number): number {
  return stayed < rest ? rest : Math.min(rest * STANDS_LONGER, STANDS_AFTER_MOST);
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
