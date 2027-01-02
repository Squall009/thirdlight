/**
 * Which drawables cast into the cached static shadow map, and the revision
 * that says it must be drawn again.
 *
 * The key light's shadow is two maps (`cached-shadow.ts`): a static one drawn
 * only when what it shows changed, and a dynamic one drawn every frame. A
 * drawable belongs to the static map when its object never moves and nothing
 * moves its vertices:
 *
 * - the meshes of `static` objects (`STATIC_KEY`, set by the host), and what
 *   stands for them: merged static cells, instanced batches whose members are
 *   all static (`STATIC_CASTER_KEY`);
 * - instance sets that do not move, and their model's shared draws while every
 *   member does not (`set-static-cast.ts` marks them `STATIC_CASTER_KEY`);
 * - block-layer chunks: they change only by being re-meshed, which lists new
 *   chunk meshes;
 * - never skinned meshes, the parts of an animated hierarchy
 *   (`MOVING_CASTER_KEY`, set by the render graph), or a material that moves
 *   its vertices (wind, a graph's vertex offset: `positionNode`) or whose
 *   alpha changes with time (`CHANGING_ALPHA_KEY`).
 *
 * What may move mostly does not: a door, a crate, a pane. One that has stood
 * for a while ({@link StandingCasters}) is in the static map too, from the
 * next time that is drawn or added to, until it is moved, goes or casts
 * otherwise (`strayed`): the map is then drawn again where it stood, and it
 * casts through the dynamic one until it has stood long enough again.
 *
 * Whatever changes what the static map shows is reported here, and the map is
 * drawn again on the next frame:
 *
 * - where it happened, when that is known (`touched`): a static drawable
 *   entering or leaving the scene where it stands (a hide, a block chunk
 *   meshed again). Only a change within the map's reach draws it again, and
 *   only there (`cached-shadow-patch.ts`);
 * - another level of detail of what stands (`levelled`): its shadow is nearly
 *   the same, so the map keeps the one it has, and takes the new one along
 *   with what is drawn there, or after a while where it is near the eye; a
 *   lamp's view takes it once the levels in it have settled. While the camera
 *   walks through a furnished town several things switch in every frame;
 * - anywhere (`bump`): a static drawable's world matrix written (an editor or
 *   script move, a load), a merged cell built or dropped, a batch turning
 *   static, the static marks set;
 * - an arrival (`arrived`): an instance set that became a static caster. It
 *   casts through the dynamic map meanwhile, and the map takes it at its next
 *   drawing, or once arrivals within its reach have been quiet a while: a town
 *   of sets streaming in draws the map once, not once a set.
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three';

import { LOD_OWNER_KEY } from './lod-switch';
import { StandingList } from './standing-list';
import { staticScopeOf } from './static-merge';
import { windReachOf } from './wind-reach';

/** `object.userData[STATIC_CASTER_KEY]`: casts into the static map though it carries no static scope (cells, static batches, instance sets, chunks). */
export const STATIC_CASTER_KEY = '__tlStaticCaster';

/** `object.userData[MOVING_CASTER_KEY]`: posed every frame (an animated hierarchy's part): never in the static map. */
export const MOVING_CASTER_KEY = '__tlMovingCaster';

/**
 * `object.userData[HANGING_CASTER_KEY]`: a part of such a hierarchy that is posed in the frames it moves in alone (cloth
 * that hangs, hanging-cloth.ts): between them it stands, as a placed model does.
 */
export const HANGING_CASTER_KEY = '__tlHangingCaster';

/**
 * `material.userData[CHANGING_ALPHA_KEY]`: its opacity or alpha clip reads the
 * clock (set by the material library from the compiled graph): what it cuts
 * out of its shadow changes with time.
 */
export const CHANGING_ALPHA_KEY = '__tlChangingAlpha';

/**
 * `material.userData[STEADY_SHAPE_KEY]`: its position node places vertices
 * from data its owner reports changing (a terrain's height textures, whose
 * owner redraws the static map after a sculpt), not from the clock: it casts
 * into the static map like a mesh that never moves.
 */
export const STEADY_SHAPE_KEY = '__tlSteadyShape';

/**
 * A material whose shadow can change every frame on its own: it moves its
 * vertices in its own shader (wind, a vertex offset) or its alpha changes with
 * time.
 */
function changesOwnShadow(m: THREE.Material | null | undefined): boolean {
  if (m === null || m === undefined) return false;
  const n = m as { positionNode?: unknown; castShadowPositionNode?: unknown };
  const moves = m.userData[STEADY_SHAPE_KEY] !== true && ((n.positionNode !== null && n.positionNode !== undefined) || (n.castShadowPositionNode !== null && n.castShadowPositionNode !== undefined));
  return moves || m.userData[CHANGING_ALPHA_KEY] === true;
}

/** Whether `o` is drawn into the cached static shadow map (else into the dynamic one). */
export function isStaticCaster(o: THREE.Object3D): boolean {
  const u = o.userData;
  if (u[MOVING_CASTER_KEY] === true) return false;
  if (u[STATIC_CASTER_KEY] !== true && staticScopeOf(o) === null) return false;
  if ((o as THREE.SkinnedMesh).isSkinnedMesh === true) return false;
  const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
  if (Array.isArray(m)) {
    for (const x of m) if (changesOwnShadow(x)) return false;
    return true;
  }
  return !changesOwnShadow(m);
}

/**
 * How near an eye (metres) a material moves its own shadow: null for one that does everywhere (a clock-driven alpha, a
 * vertex offset, a wind without an end), 0 for one that never does, a plant's wind's reach (wind-reach.ts).
 */
function movesShadowWithin(m: THREE.Material | null | undefined): number | null {
  if (!changesOwnShadow(m)) return 0;
  const reach = m!.userData[CHANGING_ALPHA_KEY] === true ? null : windReachOf(m!);
  return reach === null || reach <= 0 ? null : reach;
}

/** The same of what `o` wears. */
export function shadowMovesWithin(o: THREE.Object3D): number | null {
  const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
  if (!Array.isArray(m)) return movesShadowWithin(m);
  let far = 0;
  for (const x of m) {
    const reach = movesShadowWithin(x);
    if (reach === null) return null;
    far = Math.max(far, reach);
  }
  return far;
}

/** Who knows which casters that are not marked static stand where they are, for now (scene-movers.ts). */
export interface StandingCasters {
  /** Whether `o`, or what is drawn in its place as another level of detail, does: it was not moved for a while, and nothing else changes its shadow. */
  stands(o: THREE.Object3D): boolean;
  /** `o` was found to cast otherwise than it did: it stands once it has stayed as it is for a while. */
  stirs(o: THREE.Object3D): void;
  /** The meshes in the scene now of the thing `o` is a level of detail of (none: it is of no such thing). */
  levelsOf(o: THREE.Object3D): Iterable<THREE.Object3D>;
}

/** Whether a material `o` wears moves or cuts its own shadow (wind, a vertex offset, a clock-driven alpha): it casts every frame. */
export function shadowMovesByMaterial(o: THREE.Object3D): boolean {
  return materialChangesOwnShadow((o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined);
}

/** Whether `o` or a mesh under it casts a shadow at all (`castShadow`): what casts none is in neither map. */
export function castsAnyShadow(o: THREE.Object3D): boolean {
  if (o.castShadow && (o as THREE.Mesh).isMesh === true) return true;
  const ch = o.children;
  for (let i = 0, len = ch.length; i < len; i += 1) if (castsAnyShadow(ch[i]!)) return true;
  return false;
}

/** A signature of what a material (or a draw's materials) casts with: their versions (a change in place bumps a version). */
function lookOfMaterial(m: THREE.Material | THREE.Material[] | undefined | null): number {
  if (m === undefined || m === null) return 0;
  if (!Array.isArray(m)) return m.version;
  let v = m.length;
  for (const x of m) v = (v * 31 + x.version) | 0;
  return v;
}

/** Whether a material (or any of a draw's materials) moves or cuts its own shadow (see `changesOwnShadow`). */
function materialChangesOwnShadow(m: THREE.Material | THREE.Material[] | undefined | null): boolean {
  if (!Array.isArray(m)) return changesOwnShadow(m);
  for (const x of m) if (changesOwnShadow(x)) return true;
  return false;
}

/**
 * Draws that report their own changes to the static map (an instance set's draws and its model's shared draws), with
 * the world sphere their copies lie in (null: not known now). The static map does not walk them for a swap or a turn
 * to moving: their set reports those, where they happened.
 */
const selfReporting = new WeakMap<THREE.Object3D, (out: THREE.Sphere) => THREE.Sphere | null>();

/** `o` reports its own changes to the static map from now on, its copies within `sphere` (null: it no longer does). */
export function reportsOwnCasts(o: THREE.Object3D, sphere: ((out: THREE.Sphere) => THREE.Sphere | null) | null): void {
  if (sphere === null) selfReporting.delete(o);
  else selfReporting.set(o, sphere);
}

/** Whether `o` draws many objects and reports their changes to the static map itself. */
export function castsForMany(o: THREE.Object3D): boolean {
  return selfReporting.has(o);
}

/** The world sphere a self-reporting draw's copies lie in, written to `out` (null: not one, or not known now). */
export function casterSphereOf(o: THREE.Object3D, out: THREE.Sphere): THREE.Sphere | null {
  return selfReporting.get(o)?.(out) ?? null;
}

/** Predicate testing whether a world-space sphere meets a target shadow region (frustum or shift strip). */
export type CasterRegionTest = (sphere: THREE.Sphere) => boolean;

/**
 * Whether anything a draw casts can lie in a region: `meets` tests a sphere against it. `region` given: `meets` is a
 * function of this one question, of the region as it is now, asked of many draws in turn, which may be answered for
 * all of them at once: the sphere the region is (a lamp asks every draw, every frame, from where it hangs), or null
 * where it is none (a part of the sun's map).
 */
export type CasterBoundsTest = (meets: CasterRegionTest, scratch: THREE.Sphere, region?: THREE.Sphere | null) => boolean;

const casterRegions = new WeakMap<THREE.Object3D, CasterBoundsTest>();

/** Register (or clear with null) a tighter multi-sphere bounds test for shadow reach checks on `o`. */
export function setCasterBoundsTest(o: THREE.Object3D, test: CasterBoundsTest | null): void {
  if (test === null) casterRegions.delete(o);
  else casterRegions.set(o, test);
}

/** Test `o`'s registered multi-sphere bounds against `meets` (`region`: as {@link CasterBoundsTest} takes it), or `null` when none is registered. */
export function casterMeetsRegion(o: THREE.Object3D, meets: CasterRegionTest, scratch: THREE.Sphere, region?: THREE.Sphere | null): boolean | null {
  const fn = casterRegions.get(o);
  return fn === undefined ? null : fn(meets, scratch, region);
}

/**
 * The world sphere everything `o` casts lies in, written to `out` (null: not known, it may be anywhere): what it
 * reports of its copies, else its own bounds where three culls it by them.
 */
export function castsWithin(o: THREE.Object3D, out: THREE.Sphere): THREE.Sphere | null {
  const reported = selfReporting.get(o);
  if (reported !== undefined) return reported(out);
  const m = o as THREE.Mesh & { boundingSphere?: THREE.Sphere | null };
  if (m.isMesh !== true || !m.frustumCulled) return null;
  let local = m.boundingSphere;
  if (local === undefined) {
    // The bounds of an instanced geometry are its one copy's, wherever its instances stand.
    if ((m.geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry === true) return null;
    if (m.geometry.boundingSphere === null) m.geometry.computeBoundingSphere();
    local = m.geometry.boundingSphere;
  }
  if (local === null) return null;
  out.copy(local).applyMatrix4(m.matrixWorld);
  return Number.isFinite(out.radius + out.center.x + out.center.y + out.center.z) ? out : null;
}

/** Whether something `o` casts can lie within `region`, by the tightest bounds known of it (none known: it can). */
export function castsNear(o: THREE.Object3D, region: THREE.Sphere): boolean {
  const s = castsWithin(o, scratchSphere);
  if (s !== null && !s.intersectsSphere(region)) return false;
  return casterMeetsRegion(o, (part) => part.intersectsSphere(region), scratchSphere, region) !== false;
}

/**
 * What a map holds, as two numbers no other map ever has: another `losses` where something is not in it any more (what
 * was found to be in it is asked again), another `gains` where something came into it (so is what was found not to be).
 */
export interface HeldState {
  readonly losses: number;
  readonly gains: number;
}
let changes = 0;

/** Of those that stand for now, as many are looked at a frame at least, and all of them within so many frames; and of the static ones. */
const LOOKS_LEAST = 64;
const LOOKS_ROUND = 32;
const STATIC_LOOKS_ROUND = 8;

/**
 * The casters a static map was drawn with and what each wore (its material
 * and their versions). A change made in place, which reports nothing (a
 * texture arriving, a graph compiled again, a material swapped, wind or a
 * clock-driven alpha gained), shows as a different material or version, or a
 * caster no longer static, and the map is drawn again. A level has a thousand
 * of them, and hardly one ever does: a frame looks at some ({@link changed}).
 *
 * Self-reporting draws (instance sets') are not walked one by one: their set reports a swap or a turn to moving,
 * and the frame's poll looks once at each distinct material they wear (its version, and whether it moves its own
 * shadow now), a few hundred draws sharing a hundred or so materials.
 *
 * Those that only stand for now ({@link StandingCasters}) are kept apart, each with the place it was drawn at: one
 * that changes takes nothing but itself out of the map ({@link leaves}). There can be thousands of them, so a frame
 * looks at some ({@link lookAtStanding}).
 */
export class DrawnCasters implements HeldState {
  losses = (changes += 1);
  gains = (changes += 1);
  private drawn = new Map<THREE.Object3D, { material: unknown; look: number }>();
  private reporting = new Set<THREE.Object3D>();
  private looks = new Map<THREE.Material | THREE.Material[], number>();
  /** Those that only stand for now, where they stood when they were drawn. */
  private readonly standing = new StandingList();
  /** The meshes among those of each LOD that has any. */
  private standingOf = new Map<unknown, THREE.Object3D[]>();
  /** How far the looks at the static ones have come. */
  private staticLook: Iterator<[THREE.Object3D, { material: unknown; look: number }], unknown> | null = null;
  /** The LODs a level of which is among the casters. */
  private things = new Set<unknown>();

  /** The map is being drawn again: forget the last drawing. */
  clear(): void {
    this.lost();
    this.drawn = emptied(this.drawn);
    this.reporting = emptied(this.reporting);
    this.looks = emptied(this.looks);
    this.standing.clear();
    this.standingOf = emptied(this.standingOf);
    this.staticLook = null;
    this.things = emptied(this.things);
  }

  private lost(): void {
    this.losses = changes += 1;
  }

  /** `o` was drawn into the map now, and may have been in it before. */
  add(o: THREE.Object3D): void {
    const thing: unknown = o.userData[LOD_OWNER_KEY];
    if (!this.has(o) || (thing !== undefined && !this.things.has(thing))) this.gains = changes += 1;
    if (thing !== undefined) this.things.add(thing);
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (selfReporting.has(o)) {
      this.reporting.add(o);
      if (m !== undefined && !this.looks.has(m)) this.looks.set(m, lookOfMaterial(m));
      return;
    }
    const look = lookOfMaterial(m);
    if (isStaticCaster(o)) {
      this.drawn.set(o, { material: m, look });
      return;
    }
    if (this.standing.put(o, m, look, castsWithin(o, scratchSphere)) || thing === undefined) return;
    const beside = this.standingOf.get(thing);
    if (beside === undefined) this.standingOf.set(thing, [o]);
    else beside.push(o);
  }

  /**
   * `o`, which stood for a while, is not where or as it was: the map is without it from now on, and without any other
   * level of detail of the thing it is one of. True: it held some of that, all of it within `out`.
   */
  leaves(o: THREE.Object3D, out: THREE.Sphere): boolean {
    const thing: unknown = o.userData[LOD_OWNER_KEY];
    const all = thing === undefined ? undefined : this.standingOf.get(thing);
    if (all === undefined) {
      const at = this.standing.sphereOf(o);
      if (at === null) return false;
      out.copy(at);
      this.lost();
      this.standing.take(o);
      return true;
    }
    this.lost();
    out.makeEmpty();
    for (const x of all) {
      out.union(this.standing.sphereOf(x)!);
      this.standing.take(x);
    }
    this.standingOf.delete(thing);
    this.things.delete(thing);
    return true;
  }

  /** Look at some of those that stand for now, at others the next time: `strays` is told of each that `stands` says does not any more, or that casts otherwise than it was drawn. */
  lookAtStanding(stands: (o: THREE.Object3D) => boolean, strays: (o: THREE.Object3D) => void): void {
    this.standing.lookAt(Math.max(LOOKS_LEAST, Math.ceil(this.standing.size / LOOKS_ROUND)), (o, material, look) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (m !== material || lookOfMaterial(m) !== look || !o.castShadow || !stands(o)) strays(o);
    });
  }

  /** Visit those that stand for now, each with the sphere it was drawn within, which is another's afterwards. */
  forEachStanding(fn: (o: THREE.Object3D, at: THREE.Sphere) => void): void {
    this.standing.forEach(fn);
  }

  /** How many stand for now. */
  get standingCount(): number {
    return this.standing.size;
  }

  /**
   * A part of the map was drawn again, with `casters`: what was in the map, meets that part (`meets`) and is none of
   * them is not in it any more. Returns those it held nothing of before: a part of each is in it now. (`near`: whether
   * a sphere meets that part. Hardly one of them does, and those that stand for now are where they were drawn.)
   */
  drawnAgain(casters: readonly THREE.Object3D[], meets: (o: THREE.Object3D) => boolean, near: CasterRegionTest): THREE.Object3D[] {
    const now = new Set(casters);
    const held = casters.filter((o) => this.has(o));
    this.drop((o) => !now.has(o) && meets(o), near);
    for (const o of held) {
      this.add(o);
      now.delete(o);
    }
    return [...now];
  }

  /** What `gone` takes of what the map was drawn with is not in it any more. (`near`: a sphere it takes none outside of, for those that stand for now; null: none is known.) */
  drop(gone: (o: THREE.Object3D) => boolean, near: CasterRegionTest | null = null): void {
    let any = false;
    const went = (o: THREE.Object3D): void => {
      any = true;
      this.things.delete(o.userData[LOD_OWNER_KEY]);
    };
    for (const list of [this.drawn, this.reporting]) {
      for (const o of list.keys()) {
        if (!gone(o)) continue;
        list.delete(o);
        went(o);
      }
    }
    this.standing.takeThose(gone, near, (o) => {
      went(o);
      const thing: unknown = o.userData[LOD_OWNER_KEY];
      const beside = this.standingOf.get(thing);
      if (beside === undefined) return;
      beside.splice(beside.indexOf(o), 1);
      if (beside.length === 0) this.standingOf.delete(thing);
    });
    if (any) this.lost();
  }

  has(o: THREE.Object3D): boolean {
    return this.drawn.has(o) || this.reporting.has(o) || this.standing.has(o);
  }

  /** Whether `o` casts from the map: it was drawn into it, or another level of detail of the thing it is one of was. */
  stands(o: THREE.Object3D): boolean {
    if (this.has(o)) return true;
    const thing: unknown = o.userData[LOD_OWNER_KEY];
    return thing !== undefined && this.things.has(thing);
  }

  /** Visit every caster of the last drawing that is static (those that stand for now: {@link forEachStanding}). */
  forEachObject(fn: (o: THREE.Object3D) => void): void {
    for (const o of this.drawn.keys()) fn(o);
    for (const o of this.reporting) fn(o);
  }

  /**
   * Whether a caster drawn has since changed what its shadow looks like, or stopped being static: some are looked at
   * now, others the next time. A batch is not static any more once something of it moves: what is static of it stands in
   * the map as it did, and is kept by itself from now on where the map takes it so (`membersOf`; null: it does not).
   */
  changed(membersOf: (o: THREE.Object3D) => readonly THREE.Object3D[] | null = () => null): boolean {
    for (let left = Math.max(LOOKS_LEAST, Math.ceil(this.drawn.size / STATIC_LOOKS_ROUND)); left > 0; left -= 1) {
      const next = (this.staticLook ??= this.drawn.entries()).next();
      if (next.done === true) {
        this.staticLook = null;
        break;
      }
      const [o, w] = next.value;
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (m !== w.material || lookOfMaterial(m) !== w.look) return true;
      if (isStaticCaster(o)) continue;
      const members = membersOf(o);
      if (members === null) return true;
      this.drawn.delete(o);
      for (const x of members) if (isStaticCaster(x)) this.add(x);
    }
    for (const [m, look] of this.looks) if (lookOfMaterial(m) !== look || materialChangesOwnShadow(m)) return true;
    return false;
  }
}

/**
 * Who reported a change where it happened (counted by the static map's redraws it causes): a voxel view's level-0
 * chunk, coarser node or seam shown or taken away, its kit pieces built again, a portal's caster, an instance set let
 * go or arrived, a model's shared draws turning, a scene mesh entering or leaving (a LOD switch, a hide, a batch), one
 * that stood for a while moving on.
 */
export type StaticChangeSource = 'voxel chunk' | 'voxel node' | 'voxel seam' | 'voxel pieces' | 'portal' | 'set left' | 'set arrived' | 'share' | 'mesh' | 'stood' | 'other';

/** Changes reported where they happened that are kept between two looks at most (more count as anywhere). */
const CHANGES_KEPT = 4096;

/** Levels of detail taken that a static map keeps in mind among its changes (it does not miss the rest: it casts nearly the same). */
const LEVELS_KEPT = 1024;

/** A change reported where it happened, kept until a static map takes it. */
export interface KeptChange {
  readonly sphere: THREE.Sphere;
  /** The box it lies in as well, when `boxed` (else its sphere alone is known). */
  readonly box: THREE.Box3;
  boxed: boolean;
  source: StaticChangeSource;
  /** What stands there is only drawn in another level of detail from now on (it casts nearly the same), and since when. */
  level: boolean;
  at: number;
}

/** Numbers of a change's box in {@link LocalShadowChanges}: x, y, z of its least corner, then of its greatest. */
export const BOX_NUMBERS = 6;

const scratchSphere = new THREE.Sphere();
const scratchCentre = new THREE.Vector3();

/**
 * Whether a change reported where it happened meets a map's reach: its sphere, and its box when the reporter knew one
 * (a voxel draw's cells: far tighter than the sphere round them; null: the sphere alone).
 */
export type ChangeReach = (sphere: THREE.Sphere, box: THREE.Box3 | null) => boolean;

/** The changes reported where they happened since the local lights' shadow atlas last took them. */
export interface LocalShadowChanges {
  /** Spheres, x, y, z, r each (world metres). */
  readonly spheres: ArrayLike<number>;
  /** The box each lies in as well, its least and its greatest corner (`BOX_NUMBERS` a change; NaN first: none is known; absent: of none). */
  readonly boxes?: ArrayLike<number>;
  /** More were reported than are kept: count them as a change everywhere. */
  readonly all: boolean;
  /** Spheres of those that are only another level of detail of what stands there (absent: of none). */
  readonly levels?: ArrayLike<number>;
}

/** What a static map holds of the casters that only stand for now. */
export interface StoodInMap {
  /** Whether it holds `o`, or another level of detail of the thing `o` is one of. */
  stands(o: THREE.Object3D): boolean;
  /** `o` is not where or as it was: the map is without it, and those levels, from now on (true: it held some of that, all of it within `out`). */
  leaves(o: THREE.Object3D, out: THREE.Sphere): boolean;
}

/** What changed among the static shadow casters since the map last looked. */
export class StaticShadowRevision {
  /** Bumped by a change anywhere (the map compares it with the one it was drawn at). */
  value = 0;
  /** Monotonic count of any recorded static caster change (global, regional, touched, or arrived). */
  changeCount = 0;
  /** Monotonic stamp bumped whenever the cached static shadow map's drawn caster set updates. */
  drawnStamp = 0;
  /** Who knows what stands though it is not marked static (null: nobody, a static map holds what is marked alone). */
  standing: StandingCasters | null = null;
  private drawnCheck: ((o: THREE.Object3D) => boolean) | null = null;
  /** What that map holds of those ({@link DrawnCasters.stands}, {@link DrawnCasters.leaves}). */
  private stood: StoodInMap | null = null;
  /** Whether that map reaches an object (null: not asked, it is the only map). */
  private reachCheck: ((o: THREE.Object3D) => boolean) | null = null;
  /** The looks of further static maps at the same changes ({@link beside}), and the one this is a further look of. */
  private readonly others: StaticShadowRevision[] = [];
  private of: StaticShadowRevision | null = null;
  /** The changes reported where they happened, since the last `drain` (the first `used`, in the order they were reported). */
  private readonly kept: KeptChange[] = [];
  private used = 0;
  /** Holds in force (`hold`): changes are kept, not drained, until the last is let go. */
  private holds = 0;
  /**
   * The same changes for the shadow atlas (x, y, z, r each, and their boxes), kept apart from the key light's: the two read them at
   * different points of the frame, and a page with no shadowed local light never takes them (they then stop at the
   * cap as "everywhere", which costs nothing until a light asks).
   */
  private local: number[] = [];
  private localTaken: number[] = [];
  private localBoxes: number[] = [];
  private localBoxesTaken: number[] = [];
  private localLevels: number[] = [];
  private localLevelsTaken: number[] = [];
  private localAll = false;
  /** Static casters arrived since the map last looked (x, y, z, r each), and the hold their arrival keeps while more come. */
  private readonly arrivals: number[] = [];
  private arriving = false;
  private arrivedAt = Number.NEGATIVE_INFINITY;

  /** `now`: the clock arrivals and a set's stillness are timed by (ms). */
  constructor(readonly now: () => number = () => performance.now()) {}

  /**
   * A further look at the same changes, for a second static map drawn of the scene: what is reported here is reported
   * there too, and each takes and forgets it on its own. {@link end} lets go of it.
   */
  beside(): StaticShadowRevision {
    const r = new StaticShadowRevision(this.now);
    r.of = this;
    r.standing = this.standing;
    // The shadow atlas reads the changes here alone.
    r.localAll = true;
    r.holds = this.holds - (this.arriving ? 1 : 0);
    this.others.push(r);
    return r;
  }

  /** Nothing is reported to this further look any more. */
  end(): void {
    const { of } = this;
    if (of === null) return;
    of.others.splice(of.others.indexOf(this), 1);
    of.drawnStamp += 1;
    this.of = null;
  }

  /** Register (or clear with null) the live static map's drawn-caster lookup, what the map reaches, and what of it only stands for now. */
  setDrawnCheck(check: ((o: THREE.Object3D) => boolean) | null, reach: ((o: THREE.Object3D) => boolean) | null = null, stood: StoodInMap | null = null): void {
    this.drawnCheck = check;
    this.reachCheck = reach;
    this.stood = stood;
    this.markDrawnUpdated();
  }

  /** Signal that the static shadow map's drawn caster set changed. */
  markDrawnUpdated(): void {
    this.drawnStamp += 1;
    if (this.of !== null) this.of.drawnStamp += 1;
  }

  /** Whether `o` is currently drawn into and held by the live cached static shadow map: by every one of them that reaches it, where there are several. */
  holdsInStaticMap(o: THREE.Object3D): boolean {
    if (this.others.length === 0) return this.drawnCheck !== null && this.drawnCheck(o);
    let held = false;
    for (let i = -1; i < this.others.length; i += 1) {
      const r = i < 0 ? this : this.others[i]!;
      if (r.drawnCheck === null) continue;
      if (r.drawnCheck(o)) held = true;
      else if (r.reachCheck?.(o) !== false) return false;
    }
    return held;
  }

  /**
   * Hold the changes back (true) or let them go (false; holds count): while
   * held, reported changes and static casters the map does not hold yet draw
   * the map nothing, and when the last hold goes they draw it once. A bulk
   * re-mesh (a kit swapped) holds while its chunks arrive over several
   * frames, so the map is drawn once, not once a frame.
   */
  hold(on: boolean): void {
    this.held(on);
    for (const r of this.others) r.held(on);
  }

  private held(on: boolean): void {
    this.holds = Math.max(0, this.holds + (on ? 1 : -1));
  }

  get holding(): boolean {
    return this.holds > 0;
  }

  /**
   * A static caster arrived within the sphere at (x, y, z) of `radius` (an instance set attached or still again): it
   * casts through the dynamic map until the static map is drawn. An arrival within the map's reach holds the map's
   * redraws ({@link settle}) until arrivals have been quiet a while, or until the map is drawn for another cause.
   */
  arrived(x: number, y: number, z: number, radius: number): void {
    for (const r of this.others) r.arrived(x, y, z, radius);
    this.changeCount += 1;
    this.keepLocal(x, y, z, radius);
    if (this.arrivals.length >= CHANGES_KEPT * 4) this.arrivals.length = 0;
    this.arrivals.push(x, y, z, radius);
  }

  /**
   * What casts below `root` became static casters where it stands (a static object's model attached; its world matrices
   * are current): arrivals, a mesh each. One whose bounds are not known counts as a change anywhere.
   */
  arrivedUnder(root: THREE.Object3D): void {
    root.traverse((o) => {
      if (!o.castShadow || (o as THREE.Mesh).isMesh !== true || !isStaticCaster(o)) return;
      const s = castsWithin(o, scratchSphere);
      if (s === null) this.bump();
      else this.arrived(s.center.x, s.center.y, s.center.z, s.radius);
    });
  }

  /**
   * The map's look at the arrivals (once a frame, before it drains): one within `reach` (re)starts the arrivals' hold
   * at `now`; with none for `quietMs`, the hold goes. True when it went this frame: the arrivals are drawn now.
   */
  settle(reach: ChangeReach, now: number, quietMs: number): boolean {
    const a = this.arrivals;
    let hit = false;
    for (let i = 0; i < a.length && !hit; i += 4) hit = reach(scratchSphere.set(scratchCentre.set(a[i]!, a[i + 1]!, a[i + 2]!), a[i + 3]!), null);
    a.length = 0;
    if (hit) {
      if (!this.arriving) this.held(true);
      this.arriving = true;
      this.arrivedAt = now;
      return false;
    }
    if (!this.arriving || now - this.arrivedAt < quietMs) return false;
    this.arriving = false;
    this.held(false);
    return true;
  }

  /** The map was drawn now: every change reported so far is in it (the arrivals' hold goes; other holds stay). */
  mapDrawn(): void {
    this.used = 0;
    this.arrivals.length = 0;
    if (!this.arriving) return;
    this.arriving = false;
    this.held(false);
  }

  /**
   * The static map shifted across the light: drop only kept changes and waiting
   * arrivals that lie wholly inside the newly drawn strips. Holds and every
   * other kept change or arrival stay untouched for the next whole drawing.
   */
  mapShifted(inStrips: ChangeReach): void {
    this.takeKept(inStrips, () => true);
    let keptArrivals = 0;
    const a = this.arrivals;
    for (let i = 0; i < a.length; i += 4) {
      const x = a[i]!;
      const y = a[i + 1]!;
      const z = a[i + 2]!;
      const r = a[i + 3]!;
      if (inStrips(scratchSphere.set(scratchCentre.set(x, y, z), r), null)) continue;
      if (keptArrivals !== i) {
        a[keptArrivals] = x;
        a[keptArrivals + 1] = y;
        a[keptArrivals + 2] = z;
        a[keptArrivals + 3] = r;
      }
      keptArrivals += 4;
    }
    a.length = keptArrivals;
  }

  /** A change anywhere. */
  bump(): void {
    this.bumped();
    for (const r of this.others) r.bumped();
  }

  private bumped(): void {
    this.value += 1;
    this.changeCount += 1;
  }

  /**
   * Static members of a batch that was none, for others of it move, are drawn by themselves or in a static batch from
   * now on. A map that takes what stands takes each member by itself and has them: what draws them now and is not in it
   * goes over it once met. One that does not left them to the moving map with their batch: it lacks them.
   */
  staticApart(): void {
    if (this.standing === null) this.bump();
  }

  /** `o` entered or left the scene where it stands (its world matrix is current); without bounds it counts as anywhere. */
  touched(o: THREE.Object3D, source: StaticChangeSource = 'mesh'): void {
    for (const r of this.others) r.touched(o, source);
    if (!placeOf(o, scratchSphere)) {
      this.bumped();
      return;
    }
    this.slot(source).sphere.copy(scratchSphere);
    this.keepLocal(scratchSphere.center.x, scratchSphere.center.y, scratchSphere.center.z, scratchSphere.radius);
  }

  /**
   * `o` entered or left the scene where it stands, as the thing it belongs to is drawn in another level of detail from
   * now on, or is not drawn any more from as far off as it is (its world matrix is current): what casts there casts
   * nearly the same, or is a speck.
   */
  levelled(o: THREE.Object3D): void {
    for (const r of this.others) r.levelled(o);
    if (!placeOf(o, scratchSphere)) {
      this.bumped();
      return;
    }
    this.keepLevel('mesh');
    if (this.localAll || this.localLevels.length >= LEVELS_KEPT * 4) return;
    const { center: c, radius } = scratchSphere;
    this.localLevels.push(c.x, c.y, c.z, radius);
  }

  /**
   * `o`, which is not marked static and stood for a while, was moved, went or casts otherwise from now on: a static map
   * that holds it, or another level of detail of the thing it is one of, is without it at once and drawn again where it
   * was. `speck`: it is not drawn any more from as far off as it is, and its place can wait as another level's does.
   */
  strayed(o: THREE.Object3D, speck = false): void {
    for (const r of this.others) r.strayed(o, speck);
    if (this.stood?.leaves(o, scratchSphere) !== true) return;
    if (speck) this.keepLevel('stood');
    else if (this.used >= CHANGES_KEPT) this.overflow();
    else this.slot('stood').sphere.copy(scratchSphere);
  }

  /** `o` is another level of detail of what stood for a while: a static map that holds that takes it along with what is drawn there ({@link levelled}). */
  relevelled(o: THREE.Object3D): void {
    for (const r of this.others) r.relevelled(o);
    if (this.stood?.stands(o) === true && placeOf(o, scratchSphere)) this.keepLevel('stood');
  }

  /** Another level of detail within `scratchSphere`: a map does not miss it (past a good many none is kept). */
  private keepLevel(source: StaticChangeSource): void {
    if (this.used >= LEVELS_KEPT) return;
    const k = this.slot(source);
    k.sphere.copy(scratchSphere);
    k.level = true;
    k.at = this.now();
  }

  /** More changes than are kept: they count as one anywhere. */
  private overflow(): void {
    this.used = 0;
    this.bumped();
  }

  /**
   * A change within the sphere at (x, y, z) of `radius` (world metres): a terrain tile's ground came, went or changed
   * there. With `box` (copied), the change also lies within it (a voxel draw's cells: the map's reach tests the box).
   */
  changedWithin(x: number, y: number, z: number, radius: number, source: StaticChangeSource = 'other', box?: THREE.Box3): void {
    for (const r of this.others) r.changedWithin(x, y, z, radius, source, box);
    this.keepLocal(x, y, z, radius, box);
    // Changes nothing drains (no cached map to draw) are not kept without end: past a few thousand, anywhere.
    if (this.used >= CHANGES_KEPT) {
      this.overflow();
      return;
    }
    const { sphere } = this.slot(source, box);
    sphere.center.set(x, y, z);
    sphere.radius = radius;
  }

  /** The next change, its source and box (if any) kept: its sphere is the caller's to set. */
  private slot(source: StaticChangeSource, box?: THREE.Box3): KeptChange {
    this.changeCount += 1;
    const k = (this.kept[this.used] ??= { sphere: new THREE.Sphere(), box: new THREE.Box3(), boxed: false, source, level: false, at: 0 });
    this.used += 1;
    k.source = source;
    k.level = false;
    k.boxed = box !== undefined;
    if (box !== undefined) k.box.copy(box);
    return k;
  }

  private keepLocal(x: number, y: number, z: number, r: number, box?: THREE.Box3): void {
    if (this.localAll) return;
    if (this.local.length >= CHANGES_KEPT * 4) {
      this.local.length = this.localBoxes.length = 0;
      this.localAll = true;
      return;
    }
    this.local.push(x, y, z, r);
    if (box === undefined) this.localBoxes.push(Number.NaN, 0, 0, 0, 0, 0);
    else this.localBoxes.push(box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z);
  }

  /**
   * The changes reported where they happened since the last call, for the shadow atlas: a local light's tile (a
   * face of it) whose view one reaches is drawn again; the next call forgets them. The spheres are valid until then.
   */
  takeLocal(): LocalShadowChanges {
    const out = { spheres: this.local, boxes: this.localBoxes, all: this.localAll, levels: this.localLevels };
    [this.local, this.localTaken] = [this.localTaken, this.local];
    [this.localBoxes, this.localBoxesTaken] = [this.localBoxesTaken, this.localBoxes];
    [this.localLevels, this.localLevelsTaken] = [this.localLevelsTaken, this.localLevels];
    this.local.length = this.localBoxes.length = this.localLevels.length = 0;
    this.localAll = false;
    return out;
  }

  /**
   * Whether a change reported where it happened lies within `reach`, and forget them. With `hits`, every source with a
   * change within reach is added to it (each looked at, not only up to the first). With `later`, a change within reach
   * that `later` holds off (one the map's reach holds but nothing samples there yet) is kept for the next look instead
   * of drawing the map now; a drawing of the map forgets it ({@link mapDrawn}).
   */
  drain(reach: ChangeReach | null, hits?: Set<StaticChangeSource>, later?: ChangeReach): boolean {
    if (this.holds > 0 && reach !== null) return false;
    if (reach === null) {
      this.used = 0;
      return false;
    }
    let hit = false;
    let left = 0;
    for (let i = 0; i < this.used; i += 1) {
      const k = this.kept[i]!;
      // Once the map is drawn, nothing needs keeping: only sources not found yet are looked at.
      if (hit && (hits === undefined || hits.has(k.source))) continue;
      const box = k.boxed ? k.box : null;
      if (!reach(k.sphere, box)) continue;
      if (!hit && later?.(k.sphere, box) === true) {
        this.keep(i, left);
        left += 1;
        continue;
      }
      hit = true;
      hits?.add(k.source);
      if (hits === undefined) break;
    }
    this.used = hit ? 0 : left;
    return hit;
  }

  /**
   * Whether a change kept since the last drawing (or reported since the last look) meets `reach` now, each source that
   * does added to `hits`; nothing is forgotten (a drawing of the map forgets them all).
   */
  meets(reach: ChangeReach, hits: Set<StaticChangeSource>): boolean {
    let hit = false;
    for (let i = 0; i < this.used; i += 1) {
      const k = this.kept[i]!;
      if (hits.has(k.source) || !reach(k.sphere, k.boxed ? k.box : null)) continue;
      hit = true;
      hits.add(k.source);
    }
    return hit;
  }

  /** Whether a change `source` reported waits to be drawn, but for another level of detail. */
  keeps(source: StaticChangeSource): boolean {
    for (let i = 0; i < this.used; i += 1) if (this.kept[i]!.source === source && !this.kept[i]!.level) return true;
    return false;
  }

  /** Go through the kept changes that meet `reach`, in the order they were reported: those `take` answers true to are forgotten (the map is drawn again where they lie). */
  takeKept(reach: ChangeReach, take: (change: KeptChange) => boolean): void {
    let left = 0;
    for (let i = 0; i < this.used; i += 1) {
      const k = this.kept[i]!;
      if (reach(k.sphere, k.boxed ? k.box : null) && take(k)) continue;
      this.keep(i, left);
      left += 1;
    }
    this.used = left;
  }

  /** Change `from` moved to slot `to` (`to` ≤ `from`: the kept ones are packed at the front, in their order). */
  private keep(from: number, to: number): void {
    if (from !== to) [this.kept[to], this.kept[from]] = [this.kept[from]!, this.kept[to]!];
  }
}

/** The world sphere round what `o` draws where it stands, into `out` (its world matrix is current; false: it is not known). */
function placeOf(o: THREE.Object3D, out: THREE.Sphere): boolean {
  const m = o as THREE.Mesh & { isInstancedMesh?: boolean; boundingSphere?: THREE.Sphere | null; computeBoundingSphere?: () => void };
  let local: THREE.Sphere | null | undefined;
  if (m.isInstancedMesh === true) {
    if (m.boundingSphere === null) m.computeBoundingSphere?.();
    local = m.boundingSphere;
  } else if (m.geometry !== undefined) {
    if (m.geometry.boundingSphere === null) m.geometry.computeBoundingSphere();
    local = m.geometry.boundingSphere;
  }
  if (local === null || local === undefined) return false;
  // Its radius scaled by the largest axis scale (three's own bound for a transformed sphere).
  out.copy(local).applyMatrix4(o.matrixWorld);
  return Number.isFinite(out.radius) && Number.isFinite(out.center.x + out.center.y + out.center.z);
}

/**
 * What draws hung under a scene outside its render graph (a voxel world's chunks, voxel-world-draws.ts) need of its
 * shadows: where to report a change of their static casters (null: the scene draws every caster into one map every
 * frame), and how they tell the ground under a point (the key light's shadow square is centred on it; null: none
 * known there). The scene adapter keeps the link on its scene, as it keeps the voxel worlds' decal link.
 */
export interface SceneShadowLink {
  readonly revision: StaticShadowRevision | null;
  /** The height (world metres) of the ground under (x, z), set by whoever knows it (null: the scene's plane, y = 0). */
  ground: ((x: number, z: number) => number | null) | null;
  /** The sun heights the key light's march reads past its map, following the cameras of the frame's pictures (set by the voxel draws; absent: none). */
  sunField?: { follow(cameras: readonly THREE.Camera[], dir: THREE.Vector3, farFrom: number): void } | null;
}

const shadowLinks = new WeakMap<object, SceneShadowLink>();

/** Keep `link` on `scene` (null: take it off). */
export function attachSceneShadows(scene: object, link: SceneShadowLink | null): void {
  if (link === null) shadowLinks.delete(scene);
  else shadowLinks.set(scene, link);
}

/** The shadow link kept on `scene` (null: none, the scene casts no shadow its adapter knows of). */
export function sceneShadowsOf(scene: object): SceneShadowLink | null {
  return shadowLinks.get(scene) ?? null;
}

/** The page flag that draws every caster into one shadow map every frame (`?shadowcache=off`: a diagnostic comparison). */
export const SHADOW_CACHE_URL_PARAM = 'shadowcache';

/** The page flag that ends the sun's maps a few metres past their square toward the sun (`?sunReach=near`: a comparison). */
export const SUN_REACH_URL_PARAM = 'sunReach';

/**
 * Whether they reach past the houses there (not with {@link SUN_REACH_URL_PARAM}), and what only stands for now is in
 * the static one with it: that map begins a little nearer to the sun than the dynamic one, and holds of a house there
 * and a crate behind it the house alone.
 */
export function sunReachesFar(search: string): boolean {
  return new URLSearchParams(search).get(SUN_REACH_URL_PARAM) !== 'near';
}

/** Whether `renderer` is inside a precompile (`compileAsync` collecting or building its work): shadow maps are not drawn then. */
export function isPreCompiling(renderer: unknown): boolean {
  return ((renderer as { _precompilationState?: unknown } | null)?._precompilationState ?? null) !== null;
}
