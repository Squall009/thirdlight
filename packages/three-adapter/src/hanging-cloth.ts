/**
 * Spring joints (spring-bones.ts) on models nothing plays: curtains, banners, strip doors, hanging plants. A model whose
 * file carries them swings from its pose at rest; its object needs no animator, and nothing has to be set on it.
 *
 * - **One cloth for all pictures.** A split screen draws its scene once a player, each time from model instances of its
 *   own. What swings is the page's ({@link HangingCloth}): the first picture of a page frame that shows a cloth moves it on,
 *   the others turn their joints to the same points.
 * - **It sleeps.** Cloth that hangs still in still air is on no list: no step, no joint turned, no matrix composed, no
 *   bones sent to the GPU. Somebody who comes into its box wakes it (cloth-bodies.ts), and so do the wind and its object
 *   moving.
 * - **What nobody sees waits.** It stays as it is and goes on from there once a picture or a shadow shows it large
 *   enough. Only what somebody just went through swings out though everybody turned away from it.
 * - Its meshes' bounds reach as far as it can swing, so it is never culled while some of it is in view.
 */
import * as THREE from 'three';

import { relativeTo } from './character-parts';
import { BoxGrid } from './box-grid';
import { ClothBodies, type Astray, type ClothBodyDeps } from './cloth-bodies';
import { frameTimeMs } from './frame-time';
import type { InteractorView } from './interactors';
import { SeenBy, seenBy, type PoseViews } from './pose-seen';
import type { RenderGraph } from './render-graph';
import { springAir, SpringBones, WIND_MS, type SpringAir, type SpringAmounts, type SpringView } from './spring-bones';
import type { TouchBody } from './spring-touch';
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
/** How far past where it can get in the frame (m) somebody is taken to be near it. */
const NEAR_M = 0.05;
/** How much wider its meshes are bounded than its points can swing (a share): for the cloth beside them. */
const BOUNDS_MARGIN = 0.1;
/** Cloths out of sight that are tried in one frame, whether they hang still by themselves: a level brings hundreds at once. */
const TRIES = 8;

/** Springs as their file says. */
const AS_MADE: SpringAmounts = {};
const NOBODY: readonly TouchBody[] = [];

/** How much an object's spring joints swing (its `model.springs`). */
export function springAmountsOf(components: unknown): SpringAmounts {
  return (components as { model?: { springs?: SpringAmounts } } | undefined)?.model?.springs ?? AS_MADE;
}

/** The cloth of one object, the same in every picture. */
interface Cloth {
  readonly id: string;
  readonly copies: Set<Copy>;
  asleep: boolean;
  /** Its own clock (s): it stands still while the cloth waits. */
  seconds: number;
  /** The page's frame it was moved on in last, or slept until. */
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

/** A picture's instance of it. */
interface Copy {
  readonly cloth: Cloth;
  readonly picture: HangingPicture;
  readonly springs: SpringBones;
  /** Round everything it draws, however far it swings, in its object's frame. */
  readonly sphere: THREE.Sphere;
  /** The cloth's clock when its joints were last turned, and when it was last posed with them. */
  turned: number;
  shown: number;
}

/** What a picture's scene is asked. */
export interface HangingDeps {
  readonly graph: Pick<RenderGraph, 'node' | 'isHidden' | 'ensureAnimated' | 'world'>;
  /** Who presses into it, and what its objects are made of. */
  readonly pressing: Pick<InteractorView, 'subjects'> & { readonly deps: ClothBodyDeps };
  /** Where its figures are drawn, from where their objects are (absent: there). */
  readonly astray?: Astray;
}

/** The cloths a picture has, those posed in its last frame, their joints, and those of them somebody was in the way of. */
export interface HangingCounts {
  readonly objects: number;
  readonly swinging: number;
  readonly joints: number;
  readonly touched: number;
}

const _sphere = new THREE.Sphere();
const _box = new THREE.Box3();
const _at = new THREE.Vector3();
const _air: SpringAir = { x: 0, z: 0, turbulence: 0 };

/** The hanging cloth of a page, and who walks into it: the pictures of a split screen share it. */
export class HangingCloth {
  /** The cloths by object (the pictures' own). */
  readonly cloths = new Map<string, Cloth>();
  /** Those that may move. */
  readonly awake = new Set<Cloth>();
  /** Those that sleep and can be touched, by where they hang. */
  private readonly asleep = new BoxGrid<Cloth>();
  private readonly bodies = new ClothBodies();
  /** Each picture's subjects, as it last had them. */
  private readonly subjects = new Map<HangingPicture, readonly string[]>();
  /** How many models of the pictures' give way to somebody: while none does nobody is looked for. */
  private yielding = 0;
  private readonly found: TouchBody[] = [];
  /** The page's frame: its number, its time (s), and how long it is (s; 0: the game is paused). */
  frame = 0;
  now = Number.NaN;
  passed = 0;

  /** A picture is about to be drawn: with the first one of a page frame the clock goes on, and those who moved are looked for. */
  begin(picture: HangingPicture, { pressing, astray }: HangingDeps, paused: boolean): void {
    this.subjects.set(picture, pressing.subjects());
    const now = frameTimeMs() / 1000;
    if (now === this.now) return;
    const passed = now - this.now;
    this.now = now;
    this.frame += 1;
    this.passed = paused || !(passed > 0) ? 0 : Math.min(FRAME_MOST_S, passed);
    if (this.yielding === 0) return this.bodies.clear();
    if (paused) return;
    this.bodies.look(pressing.deps, [...this.subjects.values()].flat(), this.passed, astray);
    this.bodies.stirred((box) => this.asleep.near(box, (cloth) => void (cloth.box.intersectsBox(box) && this.wake(cloth))));
  }

  /** The bodies in `box` now, but those of the objects `but` names (valid until the next call). */
  within(box: THREE.Box3, but: (id: string) => boolean): readonly TouchBody[] {
    this.found.length = 0;
    this.bodies.within(box, but, this.found);
    return this.found;
  }

  /** A model that gives way to somebody came (1) or went (-1). */
  yields(by: 1 | -1): void {
    this.yielding += by;
  }

  wake(cloth: Cloth): void {
    if (!cloth.asleep) return;
    cloth.asleep = false;
    cloth.calm = 0;
    cloth.frame = this.frame - 1;
    this.asleep.remove(cloth);
    this.awake.add(cloth);
  }

  /** It hangs still: every picture shows it so once more, and then it is left alone. */
  rest(cloth: Cloth): void {
    cloth.asleep = true;
    this.awake.delete(cloth);
    for (const copy of cloth.copies) copy.picture.owes(copy);
    if ([...cloth.copies].some((c) => c.springs.touchable)) this.asleep.set(cloth, cloth.box);
  }

  join(copy: Copy): void {
    const { cloth } = copy;
    cloth.copies.add(copy);
    this.cloths.set(cloth.id, cloth);
    if (!cloth.asleep) this.awake.add(cloth);
    if (copy.springs.touchable) this.yields(1);
  }

  leave(copy: Copy): void {
    const { cloth } = copy;
    cloth.copies.delete(copy);
    if (copy.springs.touchable) this.yields(-1);
    if (cloth.copies.size > 0) return;
    this.awake.delete(cloth);
    this.asleep.remove(cloth);
    if (this.cloths.get(cloth.id) === cloth) this.cloths.delete(cloth.id);
  }

  /** A picture is gone. */
  forget(picture: HangingPicture): void {
    this.subjects.delete(picture);
  }
}

/** One picture's instances of the hanging cloth. */
export class HangingPicture {
  private readonly copies = new Map<string, Copy>();
  /** To be posed in the next frame, seen or not: new here, on an object that moved, or come to rest. */
  private readonly owed = new Set<Copy>();
  /** Posed in this frame. */
  private readonly posed = new Set<string>();
  private touched = 0;
  private joints = 0;
  private tries = 0;
  /** The wind's revision the sleeping ones were last asked about. */
  private wind = 0;

  constructor(
    private readonly page: HangingCloth,
    private readonly deps: HangingDeps,
  ) {}

  /** The model of an object is there (`root`, at rest under its node). One that swings by itself is taken: from now on it is posed only when it moved. */
  attached(id: string, root: THREE.Object3D): void {
    this.detached(id);
    const c = this.componentsOf(id) as { model?: unknown; animator?: unknown; modelAnimation?: unknown } | undefined;
    if (c?.model === undefined || c.animator !== undefined || c.modelAnimation !== undefined) return;
    const have = this.page.cloths.get(id);
    const [other] = have?.copies ?? [];
    const springs = SpringBones.of(root, other?.springs);
    if (springs === null) return;
    // (Its file may be another by now than the one the other pictures still show.)
    const shared = have !== undefined && other !== undefined && springs.swingsWith(other.springs);
    const cloth = shared ? have : { id, copies: new Set<Copy>(), asleep: false, seconds: 0, frame: 0, calm: CALM_S, tried: false, seenAt: -Infinity, touchedAt: -Infinity, moved: false, pace: 0, box: springs.bounds(new THREE.Box3()) };
    const copy: Copy = { cloth, picture: this, springs, sphere: boundsOf(springs, root), turned: Number.NaN, shown: Number.NaN };
    this.copies.set(id, copy);
    this.page.join(copy);
    this.owed.add(copy);
    // Pieces on its joints were taken in as parts that stand still.
    this.deps.graph.ensureAnimated(id);
  }

  /** The model of an object is gone, or something plays on it from now on. */
  detached(id: string): void {
    const copy = this.copies.get(id);
    if (copy === undefined) return;
    this.copies.delete(id);
    this.owed.delete(copy);
    this.page.leave(copy);
  }

  /** Whether an object's cloth hangs here: it moves, however still the object stands. */
  has(id: string): boolean {
    return this.copies.has(id);
  }

  /** Whether an object's cloth is as it was in the last frame: nothing of it has to be posed or sent. */
  rests(id: string): boolean {
    return this.copies.has(id) && !this.posed.has(id);
  }

  /** An object is somewhere else. */
  moved(id: string): void {
    const copy = this.copies.get(id);
    if (copy === undefined) return;
    copy.cloth.moved = true;
    this.owed.add(copy);
    this.page.wake(copy.cloth);
  }

  owes(copy: Copy): void {
    if (copy.shown !== copy.cloth.seconds) this.owed.add(copy);
  }

  /** The frame begins (before anything is posed). */
  begin(paused: boolean): void {
    this.page.begin(this, this.deps, paused);
  }

  /** The springs of a model an animator plays came or are gone: they too may give way to somebody. */
  worn(springs: SpringBones | null, now: boolean): void {
    if (springs?.touchable === true) this.page.yields(now ? 1 : -1);
  }

  /** Who is in the way of the springs object `id` wears. */
  near(id: string, springs: SpringBones): readonly TouchBody[] {
    return springs.touchable ? this.inTheWay(id, springs.bounds(_box).expandByScalar(NEAR_M)) : NOBODY;
  }

  /** Move on what this picture shows (`view` null: no game runs, everything hangs as it was made). */
  swing(view: SpringView | null, views: PoseViews | null): void {
    this.posed.clear();
    this.touched = this.joints = this.tries = 0;
    if (view !== null && this.copies.size > 0) {
      this.heed(view);
      for (const cloth of this.page.awake) {
        const copy = this.copies.get(cloth.id);
        if (copy?.cloth === cloth) this.follow(copy, view, views);
      }
    }
    for (const copy of this.owed) this.pose(copy, view !== null);
    this.owed.clear();
  }

  counts(): HangingCounts {
    return { objects: this.copies.size, swinging: this.posed.size, joints: this.joints, touched: this.touched };
  }

  dispose(): void {
    for (const id of [...this.copies.keys()]) this.detached(id);
    this.page.forget(this);
  }

  private componentsOf(id: string): unknown {
    return this.deps.pressing.deps.components(id);
  }

  /** The wind changed somewhere: what it reaches now wakes. */
  private heed(view: SpringView): void {
    const revision = view.wind?.revision ?? 0;
    if (revision === this.wind) return;
    this.wind = revision;
    for (const copy of this.copies.values()) {
      if (copy.cloth.asleep && this.placed(copy) && this.windy(copy, view)) this.page.wake(copy.cloth);
    }
  }

  /** Move a cloth on, unless another picture did in this page frame, and show it as it is, if this picture does. */
  private follow(copy: Copy, view: SpringView, views: PoseViews | null): void {
    const { page } = this;
    const { cloth, springs } = copy;
    if (!this.placed(copy)) return;
    const size = this.sizeIn(view, views, cloth.id);
    const seen = size >= SIZE_IN_THE_WAY;
    if (seen) cloth.seenAt = page.now;
    const swingsOn = page.now - cloth.seenAt < SWINGS_ON_S && page.now - cloth.touchedAt < SWINGS_ON_S;
    const tries = !cloth.tried && (seen || (this.tries += 1) <= TRIES);
    if (cloth.frame !== page.frame && page.passed > 0 && (seen || swingsOn || tries)) {
      const near = springs.touchable ? this.inTheWay(cloth.id, this.withinReach(cloth)) : NOBODY;
      if (near.length > 0) cloth.touchedAt = page.now;
      if (size >= SIZE_IN_WIND || swingsOn || near.length > 0 || tries) this.step(copy, view, near);
    }
    if (seen && copy.shown !== cloth.seconds) this.pose(copy, true);
  }

  private step(copy: Copy, view: SpringView, near: readonly TouchBody[]): void {
    const { page } = this;
    const { cloth, springs } = copy;
    // It waited, and its object went elsewhere or somebody is in it by now: from its pose, out of their way at once.
    if (cloth.frame < page.frame - 1 && (cloth.moved || near.length > 0)) springs.reset();
    cloth.moved = false;
    cloth.frame = page.frame;
    cloth.seconds += page.passed;
    if (near.length > 0) this.touched += 1;
    const amounts = springAmountsOf(this.componentsOf(cloth.id));
    springs.restore();
    springs.update(cloth.seconds, amounts, springAir(springs.airy ? view.wind : null, _sphere.center.x, _sphere.center.z, _air), true, near);
    copy.turned = cloth.seconds;
    springs.bounds(cloth.box);
    const pace = springs.pace();
    cloth.pace = pace ?? 0;
    if (pace === null) return;
    cloth.tried = true;
    cloth.calm = pace < STILL_MS ? cloth.calm + page.passed : 0;
    if (cloth.calm >= CALM_S && !this.windy(copy, view)) page.rest(cloth);
  }

  /** This picture's instance as the cloth is now, its matrices composed in this frame. */
  private pose(copy: Copy, turn: boolean): void {
    const { cloth, springs } = copy;
    if (turn && copy.turned !== cloth.seconds) {
      springs.restore();
      springs.update(cloth.seconds, springAmountsOf(this.componentsOf(cloth.id)), springAir(null, 0, 0, _air));
      copy.turned = cloth.seconds;
    }
    copy.shown = cloth.seconds;
    if (!this.posed.has(cloth.id)) this.joints += springs.joints;
    this.posed.add(cloth.id);
  }

  /** The sphere round a cloth where its object stands now, into `_sphere` (false: the object is not there). */
  private placed({ cloth, sphere }: Copy): boolean {
    const node = this.deps.graph.node(cloth.id);
    if (node === undefined) return false;
    _sphere.center.copy(sphere.center).applyMatrix4(node.matrixWorld);
    _sphere.radius = sphere.radius * maxScaleOf(node.matrixWorld.elements);
    return true;
  }

  /** How large what lies in `_sphere` is in this picture, as a share of the view's height (0: neither it nor a shadow in it shows). */
  private sizeIn(view: SpringView, views: PoseViews | null, id: string): number {
    const { center: c, radius } = _sphere;
    if (this.deps.graph.isHidden(id) || (views !== null && seenBy(views, c.x, c.y, c.z, radius) === SeenBy.None)) return 0;
    return radius / Math.max(1e-6, 2 * c.distanceTo(view.eye) * view.tanHalf);
  }

  /** Whether the air can move a cloth where it hangs (`_sphere`). */
  private windy({ cloth, springs }: Copy, view: SpringView): boolean {
    if (view.wind === null || !springs.airy) return false;
    return view.wind.most(_sphere.center.x, _sphere.center.z) * WIND_MS * (springAmountsOf(this.componentsOf(cloth.id)).wind ?? 1) > AIR_LEAST;
  }

  /** Where a cloth can be by the end of this frame: anywhere in `_sphere` where its object has moved. */
  private withinReach(cloth: Cloth): THREE.Box3 {
    if (cloth.moved) return _sphere.getBoundingBox(_box);
    return _box.copy(cloth.box).expandByScalar(cloth.pace * this.page.passed + NEAR_M);
  }

  /** The bodies in `box`, but the object's own and those of what it hangs on. */
  private inTheWay(id: string, box: THREE.Box3): readonly TouchBody[] {
    const { world } = this.deps.graph;
    return this.page.within(box, (who) => {
      for (let at: string | null | undefined = id; at !== null && at !== undefined; at = world.parentOf(at)) if (at === who) return true;
      return false;
    });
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
