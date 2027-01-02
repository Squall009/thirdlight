/**
 * Spring joints (spring-bones.ts) on models nothing plays: curtains, banners, strip doors, hanging plants. A model whose
 * file carries them swings from its pose at rest; its object needs no animator, and nothing has to be set on it.
 *
 * - **It sleeps.** Cloth that hangs still in still air is on no list: no step, no joint turned, no matrix composed, no
 *   bones sent to the GPU. Somebody who comes into its box wakes it (cloth-bodies.ts), and so do the wind and its object
 *   moving.
 * - **What nobody sees waits.** It stays as it is and goes on from there once some player's picture or a shadow shows it
 *   large enough. Only what somebody just went through swings out though everybody turned away from it.
 * - **What is small in the picture goes on in long steps**, thirty times a second at most, unless somebody is in its way:
 *   a street of flags costs the frames of a fast display little more than those of a slow one.
 * - **What sways slowly goes on once it would show**, however large it is, in the steps it always takes.
 * - **Nobody is looked for where no cloth gives way**: whoever is so far off that the largest of them is too small there.
 * - **Its shadow is kept while it hangs still.** Its meshes are marked for who looks after what moves (scene-movers.ts):
 *   they are posed only as it swings.
 * - Where its joints stand is worked out as a character's are (model-pose.ts), over one list of numbers: the joints
 *   themselves stay at rest, and the skeleton takes its matrices from the list.
 * - Its meshes' bounds reach as far as it can swing, so it is never culled while some of it is in view.
 */
import * as THREE from 'three';

import { relativeTo } from './character-parts';
import { BoxGrid } from './box-grid';
import { CharacterSkeleton } from './character-skeleton';
import { ClothBodies, type Astray, type ClothBodyDeps } from './cloth-bodies';
import { frameTimeMs } from './frame-time';
import type { InteractorView } from './interactors';
import { ModelPose } from './model-pose';
import { SeenBy, seenBy, UNSEEN_PIXELS, type PoseViews } from './pose-seen';
import type { HierarchyPoser, RenderGraph } from './render-graph';
import { HANGING_CASTER_KEY } from './shadow-casters';
import { heightAt, springAir, SpringBones, WIND_MS, type SpringAir, type SpringAmounts, type SpringView } from './spring-bones';
import type { TouchBody } from './spring-touch';
import { dropMark } from './user-marks';
import { maxScaleOf } from './view-cull';

/** The longest frame (s): below 15 a second the cloth moves slower rather than from its pose again. */
const FRAME_MOST_S = 1 / 15;
/** Slower than this (m/s) it hangs still, and so long (s) before it sleeps. */
const STILL_MS = 0.005;
const CALM_S = 0.5;
/** Air slower than this (m/s) moves nothing. */
const AIR_LEAST = 0.05;
/** How long (s) after somebody went through it, and a picture showed it, it swings on unseen: loose cloth hangs still again after ten. */
const SWINGS_ON_S = 12;
/** The share of the view's height it can swing over from which the wind moves it, and from which it gives way to somebody. */
const SIZE_IN_WIND = 0.05;
const SIZE_IN_THE_WAY = 0.025;
/** Smaller than this, and with nobody in its way, it goes on every {@link SMALL_EVERY_S} at the soonest, in steps of {@link SMALL_STEP_S} at most. */
const SIZE_SMALL = 0.12;
const SMALL_EVERY_S = 1 / 30;
const SMALL_STEP_S = 1 / 20;
/** However slowly it moves, it goes on after this long (s): three steps of a spring's own length. */
const SLOW_EVERY_S = 1 / 20;
/** Spreads those small ones over the frames (the golden ratio's fraction). */
const SPREAD = 0.618;
/** How far past where it can get in the frame (m) somebody is taken to be near it. */
const NEAR_M = 0.05;
/** How far from a cloth (m, past its own reach) somebody is who may be in its way soon; one who was that near is until this much further. */
const COMES_M = 4;
const LEAVES_M = 8;
/** How much wider its meshes are bounded than its points can swing (a share): for the cloth beside them. */
const BOUNDS_MARGIN = 0.1;
/** Times (s) this near each other are the same. */
const ABOUT_S = 1e-3;
/** Cloths out of sight that are tried in one frame, whether they hang still by themselves: a level brings hundreds at once. */
const TRIES = 8;

/** Springs as their file says. */
const AS_MADE: SpringAmounts = {};
const NOBODY: readonly TouchBody[] = [];

/** How much an object's spring joints swing (its `model.springs`). */
export function springAmountsOf(components: unknown): SpringAmounts {
  return (components as { model?: { springs?: SpringAmounts } } | undefined)?.model?.springs ?? AS_MADE;
}

/** The cloth of one object. */
interface Cloth {
  readonly id: string;
  /** Its model. */
  readonly root: THREE.Object3D;
  readonly springs: SpringBones;
  /** Where its joints stand; the same as whoever draws it asks for it; and whether a chain hangs on another's joint. */
  readonly pose: ModelPose;
  readonly poser: HierarchyPoser;
  readonly nested: boolean;
  /** Round everything it draws, however far it swings, in its object's frame. */
  readonly sphere: THREE.Sphere;
  asleep: boolean;
  /** Its own clock (s): it stands still while the cloth waits. */
  seconds: number;
  /** How much of the time gone by (s) it has yet to be moved on by. */
  behind: number;
  /** Its clock when it was last posed. */
  shown: number;
  /** The frame it was moved on in last, or slept until. */
  frame: number;
  /** For how long (s) it has hung still. */
  calm: number;
  /** It has made a step: whether its pose at rest is how it hangs is known. */
  tried: boolean;
  /** When a picture last showed it, and when somebody was last in its way (s, the page's clock). */
  seenAt: number;
  touchedAt: number;
  /** Its object is not where it was when it was last moved on. */
  moved: boolean;
  /** How fast its fastest point goes (m/s), and the box round it. */
  pace: number;
  readonly box: THREE.Box3;
}

/** What the scene is asked. */
export interface HangingDeps {
  readonly graph: Pick<RenderGraph, 'node' | 'isHidden' | 'ensureAnimated' | 'setPoser' | 'world'>;
  /** Who presses into it, and what its objects are made of. */
  readonly pressing: Pick<InteractorView, 'subjects'> & { readonly deps: ClothBodyDeps };
  /** Where its figures are drawn, from where their objects are (absent: there). */
  readonly astray?: Astray;
}

/** The cloths there are, those posed in the last frame, their joints, and those of them somebody was in the way of. */
export interface HangingCounts {
  readonly objects: number;
  readonly swinging: number;
  readonly joints: number;
  readonly touched: number;
}

const _sphere = new THREE.Sphere();
const _box = new THREE.Box3();
const _air: SpringAir = { x: 0, z: 0, turbulence: 0 };

/** The hanging cloth of a scene, and who walks into it. */
export class HangingCloth {
  /** The cloths by object. */
  readonly cloths = new Map<string, Cloth>();
  /** Those that may move. */
  readonly awake = new Set<Cloth>();
  /** Those that sleep and can be touched, by where they hang. */
  private readonly asleep = new BoxGrid<Cloth>();
  private readonly bodies = new ClothBodies();
  /** How many models give way to somebody: while none does nobody is looked for. */
  private yielding = 0;
  /** How high a view may reach (m) where one of them stands for it to do so, and how far the widest of them reaches (m). */
  private yieldsTo = 0;
  private widest = 0;
  private readonly found: TouchBody[] = [];
  /** To be posed in the next frame, seen or not: new here, on an object that moved, or come to rest. */
  private readonly owed = new Set<Cloth>();
  /** Posed in this frame. */
  private readonly posed = new Set<string>();
  /** The frame: its number, its time (s), and how long it is (s; 0: the game is paused). */
  private frame = 0;
  private now = Number.NaN;
  private passed = 0;
  private touched = 0;
  private joints = 0;
  private tries = 0;
  /** The wind's revision the sleeping ones were last asked about. */
  private wind = 0;

  constructor(private readonly deps: HangingDeps) {}

  /** The model of an object is there (`root`, at rest under its node). One that swings by itself is taken: from now on it is posed only when it moved. */
  attached(id: string, root: THREE.Object3D): void {
    this.detached(id);
    const c = this.componentsOf(id) as { model?: unknown; animator?: unknown; modelAnimation?: unknown } | undefined;
    if (c?.model === undefined || c.animator !== undefined || c.modelAnimation !== undefined) return;
    const springs = SpringBones.of(root);
    if (springs === null) return;
    const sphere = boundsOf(springs, root);
    const joints = springs.bones(), reads = springs.reads();
    const pose = new ModelPose(root, [], { direct: true, skeleton: skeletonOf(root) });
    springs.through(pose.turned(joints));
    pose.read(reads);
    const cloth: Cloth = {
      id, root, springs, pose, poser: new PoserOf(pose), nested: reads.some((o) => joints.includes(o)), sphere, asleep: false, seconds: 0, behind: ((this.cloths.size * SPREAD) % 1) * SMALL_EVERY_S, shown: Number.NaN, frame: 0, calm: CALM_S, tried: false,
      seenAt: -Infinity, touchedAt: -Infinity, moved: false, pace: 0, box: springs.bounds(new THREE.Box3()),
    };
    this.cloths.set(id, cloth);
    this.awake.add(cloth);
    this.worn(springs, true);
    if (this.placed(cloth)) this.reaches(springs);
    this.owed.add(cloth);
    markHanging(root, true);
    // Pieces on its joints were taken in as parts that stand still.
    this.deps.graph.ensureAnimated(id);
  }

  /** The model of an object is gone, or something plays on it from now on. */
  detached(id: string): void {
    const cloth = this.cloths.get(id);
    if (cloth === undefined) return;
    this.cloths.delete(id);
    this.owed.delete(cloth);
    this.awake.delete(cloth);
    this.asleep.remove(cloth);
    this.worn(cloth.springs, false);
    markHanging(cloth.root, false);
    this.deps.graph.setPoser(id, null);
    cloth.pose.dispose();
  }

  /** Whether an object's cloth hangs here: it moves, however still the object stands. */
  has(id: string): boolean {
    return this.cloths.has(id);
  }

  /** Whether an object's cloth is as it was in the last frame: nothing of it has to be posed or sent. */
  rests(id: string): boolean {
    return this.cloths.has(id) && !this.posed.has(id);
  }

  /** An object is somewhere else. */
  moved(id: string): void {
    const cloth = this.cloths.get(id);
    if (cloth === undefined) return;
    cloth.moved = true;
    this.owed.add(cloth);
    this.wake(cloth);
  }

  /** The frame begins (before anything is posed): the clock goes on, and those who moved are looked for, where `view` could show it. */
  begin(paused: boolean, view: Pick<SpringView, 'lenses'> | null = null): void {
    const now = frameTimeMs() / 1000;
    // (A picture taken beside the frames is of the same moment.)
    if (now === this.now) return;
    const passed = now - this.now;
    this.now = now;
    this.frame += 1;
    this.passed = paused || !(passed > 0) ? 0 : Math.min(FRAME_MOST_S, passed);
    if (this.yielding === 0) {
      this.yieldsTo = this.widest = 0;
      return this.bodies.clear();
    }
    if (paused) return;
    const { pressing, astray } = this.deps;
    const far = (at: THREE.Vector3, was: boolean): boolean =>
      view !== null && heightAt(view.lenses, at.x, at.y, at.z, this.widest + (was ? LEAVES_M : COMES_M)) > this.yieldsTo;
    this.bodies.look(pressing.deps, pressing.subjects(), this.passed, far, astray);
    this.bodies.stirred((box) => this.asleep.near(box, (cloth) => void (cloth.box.intersectsBox(box) && this.wake(cloth))));
  }

  /** The springs of a model came (an animator's too: they may give way to somebody) or are gone. */
  worn(springs: SpringBones | null, now: boolean): void {
    if (springs?.touchable !== true) return;
    this.yielding += now ? 1 : -1;
    if (now) this.yieldsTo = Math.max(this.yieldsTo, springs.swingsTo);
  }

  /** The springs of a cloth reach as far as `_sphere` does. */
  private reaches({ touchable }: SpringBones): void {
    if (!touchable) return;
    this.widest = Math.max(this.widest, _sphere.radius);
    this.yieldsTo = Math.max(this.yieldsTo, _sphere.radius / SIZE_IN_THE_WAY);
  }

  /** Who is in the way of the springs object `id` wears. */
  near(id: string, springs: SpringBones): readonly TouchBody[] {
    if (!springs.touchable) return NOBODY;
    this.yieldsTo = Math.max(this.yieldsTo, springs.swingsTo);
    return this.inTheWay(id, springs.bounds(_box).expandByScalar(NEAR_M));
  }

  /** Move on what the pictures show (`view` null: no game runs, everything hangs as it was made). */
  swing(view: SpringView | null, views: PoseViews | null): void {
    this.posed.clear();
    this.touched = this.joints = this.tries = 0;
    if (view !== null && this.cloths.size > 0) {
      this.heed(view);
      for (const cloth of this.awake) this.follow(cloth, view, views);
    }
    for (const cloth of this.owed) this.pose(cloth);
    this.owed.clear();
  }

  counts(): HangingCounts {
    return { objects: this.cloths.size, swinging: this.posed.size, joints: this.joints, touched: this.touched };
  }

  dispose(): void {
    for (const id of [...this.cloths.keys()]) this.detached(id);
  }

  private wake(cloth: Cloth): void {
    if (!cloth.asleep) return;
    cloth.asleep = false;
    cloth.calm = 0;
    cloth.frame = this.frame - 1;
    this.asleep.remove(cloth);
    this.awake.add(cloth);
  }

  /** It hangs still: it is shown so once more, and then it is left alone. */
  private rest(cloth: Cloth): void {
    cloth.asleep = true;
    this.awake.delete(cloth);
    if (cloth.shown !== cloth.seconds) this.owed.add(cloth);
    if (cloth.springs.touchable) this.asleep.set(cloth, cloth.box);
  }

  private componentsOf(id: string): unknown {
    return this.deps.pressing.deps.components(id);
  }

  /** The wind changed somewhere: what it reaches now wakes. */
  private heed(view: SpringView): void {
    const revision = view.wind?.revision ?? 0;
    if (revision === this.wind) return;
    this.wind = revision;
    for (const cloth of this.cloths.values()) {
      if (cloth.asleep && this.placed(cloth) && this.windy(cloth, view)) this.wake(cloth);
    }
  }

  /** Move a cloth on, and show it as it is, if some picture does. */
  private follow(cloth: Cloth, view: SpringView, views: PoseViews | null): void {
    const { springs } = cloth;
    if (!this.placed(cloth)) return;
    this.reaches(springs);
    const size = this.sizeIn(view, views, cloth.id);
    const seen = size >= SIZE_IN_THE_WAY;
    if (seen) cloth.seenAt = this.now;
    const swingsOn = this.now - cloth.seenAt < SWINGS_ON_S && this.now - cloth.touchedAt < SWINGS_ON_S;
    const tries = !cloth.tried && (seen || (this.tries += 1) <= TRIES);
    if (cloth.frame !== this.frame && this.passed > 0 && (seen || swingsOn || tries)) {
      const near = springs.touchable ? this.inTheWay(cloth.id, this.withinReach(cloth)) : NOBODY;
      if (near.length > 0) cloth.touchedAt = this.now;
      if (size >= SIZE_IN_WIND || swingsOn || near.length > 0 || tries) {
        const alone = near.length === 0 && !cloth.moved;
        cloth.behind += this.passed;
        if (alone && this.waits(cloth, view, size)) cloth.frame = this.frame;
        else this.step(cloth, view, near, alone && size < SIZE_SMALL ? SMALL_STEP_S : undefined);
      }
    }
    if (seen && cloth.shown !== cloth.seconds) this.pose(cloth);
  }

  /** Whether a cloth may go on later: it is small in the picture, or nobody could tell what has moved on it since. (`_sphere`: round it) */
  private waits({ behind, tried, pace }: Cloth, { lenses, lines }: SpringView, size: number): boolean {
    if (size < SIZE_SMALL && behind < SMALL_EVERY_S - ABOUT_S) return true;
    if (!tried || behind > SLOW_EVERY_S - ABOUT_S) return false;
    const { center: c, radius } = _sphere;
    return pace * behind * lines < UNSEEN_PIXELS * heightAt(lenses, c.x, c.y, c.z, radius);
  }

  /** Move a cloth on by the time it is behind, in steps of `most` (s) at most (absent: as its springs take them). */
  private step(cloth: Cloth, view: SpringView, near: readonly TouchBody[], most?: number): void {
    const { springs, behind } = cloth;
    // It waited, and its object went elsewhere or somebody is in it by now: from its pose, out of their way at once.
    if (cloth.frame < this.frame - 1 && (cloth.moved || near.length > 0)) springs.reset();
    cloth.moved = false;
    cloth.frame = this.frame;
    cloth.seconds += behind;
    cloth.behind = 0;
    if (near.length > 0) this.touched += 1;
    const amounts = springAmountsOf(this.componentsOf(cloth.id));
    springs.restore();
    // What it hangs on has to be where it is by now.
    if (cloth.nested || cloth.pose.left) cloth.pose.place();
    springs.update(cloth.seconds, amounts, springAir(springs.airy ? view.wind : null, _sphere.center.x, _sphere.center.z, _air), true, near, most);
    springs.bounds(cloth.box);
    const pace = springs.pace();
    cloth.pace = pace ?? 0;
    if (pace === null) return;
    cloth.tried = true;
    cloth.calm = pace < STILL_MS ? cloth.calm + behind : 0;
    if (cloth.calm >= CALM_S && !this.windy(cloth, view)) this.rest(cloth);
  }

  /** It is drawn as it is now, its matrices composed in this frame. */
  private pose(cloth: Cloth): void {
    cloth.shown = cloth.seconds;
    cloth.pose.write();
    this.deps.graph.setPoser(cloth.id, cloth.poser);
    if (!this.posed.has(cloth.id)) this.joints += cloth.springs.joints;
    this.posed.add(cloth.id);
  }

  /** The sphere round a cloth where its object stands now, into `_sphere` (false: the object is not there). */
  private placed({ id, sphere }: Cloth): boolean {
    const node = this.deps.graph.node(id);
    if (node === undefined) return false;
    _sphere.center.copy(sphere.center).applyMatrix4(node.matrixWorld);
    _sphere.radius = sphere.radius * maxScaleOf(node.matrixWorld.elements);
    return true;
  }

  /** How large what lies in `_sphere` is in the picture nearest to it, as a share of the view's height (0: neither it nor a shadow in it shows in any). */
  private sizeIn(view: SpringView, views: PoseViews | null, id: string): number {
    const { center: c, radius } = _sphere;
    if (this.deps.graph.isHidden(id) || (views !== null && seenBy(views, c.x, c.y, c.z, radius) === SeenBy.None)) return 0;
    return radius / heightAt(view.lenses, c.x, c.y, c.z);
  }

  /** Whether the air can move a cloth where it hangs (`_sphere`). */
  private windy({ id, springs }: Cloth, view: SpringView): boolean {
    if (view.wind === null || !springs.airy) return false;
    return view.wind.most(_sphere.center.x, _sphere.center.z) * WIND_MS * (springAmountsOf(this.componentsOf(id)).wind ?? 1) > AIR_LEAST;
  }

  /** Where a cloth can be by the end of this frame: anywhere in `_sphere` where its object has moved. */
  private withinReach(cloth: Cloth): THREE.Box3 {
    if (cloth.moved) return _sphere.getBoundingBox(_box);
    return _box.copy(cloth.box).expandByScalar(cloth.pace * (cloth.behind + this.passed) + NEAR_M);
  }

  /** The bodies in `box`, but the object's own and those of what it hangs on (valid until the next call). */
  private inTheWay(id: string, box: THREE.Box3): readonly TouchBody[] {
    const { world } = this.deps.graph;
    this.found.length = 0;
    this.bodies.within(box, (who) => {
      for (let at: string | null | undefined = id; at !== null && at !== undefined; at = world.parentOf(at)) if (at === who) return true;
      return false;
    }, this.found);
    return this.found;
  }
}

/** Whether what `root` draws is posed as it swings alone ({@link HANGING_CASTER_KEY}), or every frame. */
function markHanging(root: THREE.Object3D, on: boolean): void {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh !== true) return;
    if (on) o.userData[HANGING_CASTER_KEY] = true;
    else dropMark(o.userData, HANGING_CASTER_KEY);
  });
}

/** The one skeleton of a model's meshes (null: they have each their own). */
function skeletonOf(root: THREE.Object3D): CharacterSkeleton | null {
  let found: CharacterSkeleton | null = null;
  root.traverse((o) => {
    const { skeleton } = o as THREE.SkinnedMesh;
    if (skeleton instanceof CharacterSkeleton) found ??= skeleton;
  });
  return found;
}

/** `pose` as the render graph asks for it. */
class PoserOf implements HierarchyPoser {
  constructor(private readonly pose: ModelPose) {}

  place(): void {
    this.pose.place();
  }

  places(o: THREE.Object3D): boolean {
    return this.pose.has(o);
  }

  read(nodes: Iterable<THREE.Object3D>): void {
    this.pose.read(nodes);
  }

  get placed(): number {
    return this.pose.count;
  }
}

/**
 * The sphere round everything a model draws, however far its springs swing, in its object's frame. Its skinned meshes get
 * one as wide each: they are culled by where their bones can take them.
 */
function boundsOf(springs: SpringBones, root: THREE.Object3D): THREE.Sphere {
  const reach = springs.reach(new THREE.Sphere());
  reach.radius *= 1 + BOUNDS_MARGIN;
  const whole = reach.clone();
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (mesh.isMesh !== true) return;
    const place = relativeTo(mesh, root);
    if (mesh.isSkinnedMesh === true) {
      const own = _sphere.copy(reach).applyMatrix4(place.clone().invert());
      mesh.boundingSphere = mesh.boundingSphere === null ? own.clone() : mesh.boundingSphere.clone().union(own);
      whole.union(_sphere.copy(mesh.boundingSphere).applyMatrix4(place));
      return;
    }
    if (mesh.geometry.boundingSphere === null) mesh.geometry.computeBoundingSphere();
    if (mesh.geometry.boundingSphere !== null) whole.union(_sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(place));
  });
  if (root.matrixAutoUpdate) root.updateMatrix();
  return whole.applyMatrix4(root.matrix);
}
