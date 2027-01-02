/**
 * What a frame's renders draw, found in one walk of the scene. Three walks the whole scene for every render: a
 * two-pass frame with a sun shadow is three walks over every node of a city, most of them groups, copies out of
 * view and draws the pass has no use for. Here the scene is walked once, before the first render (by its flat lists:
 * `flat-scene.ts`); each render is then handed a flat list of its own draws as the scene's children, for as long as
 * three looks through them.
 *
 * Three stays the judge: it tests what it is handed again (visible, layers, frustum) and sorts it, so a list may
 * hold too much, never too little of what is seen. What gives its children more than a place (a light, a level of detail, a group
 * that orders or clips) is handed on whole.
 *
 * The scene is its own again at the render's first draw: a draw can render a shadow map, or run a hook that reads
 * the scene.
 *
 * The lamps' shadows are drawn before the frame's own renders, a render a view of a lamp, each over the few casters
 * near it: they take a walk of their own (`collectCasters`), which notes where each caster is. A view may be drawn in
 * two parts, the casters that stand apart from those that move (`shadow-atlas-draw.ts`): a region's list is kept by
 * part. A batch's members are of either, so a batch can be in both; they lie side by side in a list of their own
 * (`batch-members.ts`): that is asked for them, by the lamps and the sun, and no batch is among the casters found here.
 *
 * The sun's map of what moves goes over one that is kept and holds nearly all of a level. That it holds a caster is
 * asked of each once and remembered, until something of that map is lost.
 */
import * as THREE from 'three';

import { seenFrustum } from './aimed-camera';
import { batchMembersOf, type BatchMembers } from './batch-members';
import { lookOf, NONE_STANDS, thingLook, thingOf, type StandsSince } from './caster-looks';
import { flatSceneOf } from './flat-scene';
import { passCastersOf, sphereAt, type CastersOver } from './pass-casters';
import type { PassedBy } from './resting-draws';
import { casterMeetsRegion, castsWithin, isStaticCaster, type CasterRegionTest } from './shadow-casters';

type Drawable = THREE.Object3D & {
  isMesh?: boolean;
  isSkinnedMesh?: boolean;
  isInstancedMesh?: boolean;
  boundingSphere?: THREE.Sphere | null;
  geometry: THREE.BufferGeometry;
};

const NONE: THREE.Object3D[] = [];
const EMPTY_SET: ReadonlySet<THREE.Object3D> = new Set();

type CasterTest = (o: THREE.Object3D) => boolean;

/** Whether three draws `material` among the transparent draws (its `RenderList.push` rule: transparent, transmission, a backdrop). */
export function drawnAsTransparent(material: THREE.Material): boolean {
  const m = material as THREE.Material & { transmission?: number; transmissionNode?: { isNode?: boolean } | null; backdropNode?: { isNode?: boolean } | null };
  return m.transparent || (m.transmission ?? 0) > 0 || m.transmissionNode?.isNode === true || m.backdropNode?.isNode === true;
}

/** Whether all of a draw is among the transparent draws. */
function onlyTransparent(o: THREE.Object3D): boolean {
  const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
  return m !== undefined && !Array.isArray(m) && drawnAsTransparent(m);
}

/** Of a caster: it does not stand. */
const MOVES = -1;

/** Whether everything `o` hangs in is shown. */
function visibleAbove(o: THREE.Object3D): boolean {
  for (let p = o.parent; p !== null; p = p.parent) if (!p.visible) return false;
  return true;
}

const PLANES = 6;
const _frustum = new THREE.Frustum();
const _sphere = new THREE.Sphere();

/** Which of a region's casters a render is handed: those that stand ({@link isStaticCaster}, {@link StandsSince}), those that move, or all. */
export type CasterPart = 'standing' | 'moving' | 'all';

/** A region's casters. */
interface NearCasters {
  region: THREE.Sphere;
  /** (Those that are drawn as one object come first: `single` of them; the others are batches.) */
  readonly standing: THREE.Object3D[];
  single: number;
  readonly moving: THREE.Object3D[];
  /** Batches with members that stand and members that move. */
  readonly mixed: THREE.Object3D[];
  /** Which those that stand are and what they wear ({@link PassDrawList.steadyNear}), and those of them that are not marked static ({@link PassDrawList.unmarkedNear}; null: not asked). */
  steady: number;
  unmarked: number | null;
}

/**
 * Which of a list of casters a kept map was found to hold, and which it was found to lack, by their place in it: which
 * was there, and what the map had lost, or what had come to it, then (0: nothing was found).
 */
class KnownHeld {
  private readonly of: THREE.Object3D[] = [];
  private readonly heldAt: number[] = [];
  private readonly lackedAt: number[] = [];

  /** `see` hears of those of `casters` from `from` to `to` that `over` draws. */
  look(over: CastersOver, casters: readonly THREE.Object3D[], from: number, to: number, see: (o: THREE.Object3D) => void): void {
    const { of, heldAt, lackedAt } = this;
    const { losses, gains } = over.holding!;
    for (let i = from; i < to; i += 1) {
      const k = i - from;
      const o = casters[i]!;
      const same = of[k] === o;
      if (same && heldAt[k] === losses) continue;
      let lacked = same && lackedAt[k] === gains;
      if (!lacked) {
        of[k] = o;
        heldAt[k] = lackedAt[k] = 0;
        const holds = over.holdsWhole(o);
        // (What a batch draws can change while the map stays.)
        if (passCastersOf(o)?.eachMember === undefined) {
          (holds ? heldAt : lackedAt)[k] = holds ? losses : gains;
          lacked = !holds;
        }
        if (holds) continue;
      }
      if (over.walked(o, lacked)) see(o);
    }
  }
}

/** The list of the frame being drawn, by scene. */
const drawing = new WeakMap<THREE.Object3D, PassDrawList>();

/** The list of `scene`'s frame, while its renders run (null: none runs). */
export function passDrawListOf(scene: THREE.Object3D): PassDrawList | null {
  return drawing.get(scene) ?? null;
}

/** Who draws some of what is in view otherwise. */
export interface DrawnOtherwise {
  /** Whether `o` is drawn otherwise, or not at all: it is not listed. */
  take(o: THREE.Object3D): boolean;
  /** The children of the scene that need not be looked at (null: all are). */
  passedBy?(): PassedBy | null;
  /** The walk is done: those of the children passed by that are to be listed after all are put into `listed`. */
  walked?(listed: THREE.Object3D[]): void;
}

/** Who draws some of a shadow map's casters otherwise. */
export interface CastOtherwise {
  /** Whether `o`, which the map takes, is drawn otherwise, or not at all: it is not listed. */
  take(o: THREE.Object3D): boolean;
  /** All casters were asked: what the render is handed beside those listed (null: nothing). */
  listed(): THREE.Object3D | null;
}

export class PassDrawList {
  /** What the view may draw, but what is only see-through. */
  readonly inView: THREE.Object3D[] = [];
  /** What the view may draw that is only see-through: in no order (three puts it in its own), and whoever draws some of it together may take those out and put theirs in. */
  readonly transparent: THREE.Object3D[] = [];
  /** What a shadow camera may draw, but the batches whose members are asked elsewhere ({@link members}). */
  readonly casters: THREE.Object3D[] = [];
  /** From which of `casters` on those are that the walk passed by; and those as they are now, each with where it is ({@link eachResting}). */
  private restFrom = 0;
  private readonly resting: THREE.Object3D[] = [];
  private readonly restingPlaces: number[] = [];
  private readonly lods = new Set<THREE.Object3D>();
  private testRegion: THREE.Sphere | null = null;
  private readonly meetsTestRegion = (part: THREE.Sphere): boolean => part.intersectsSphere(this.testRegion!);
  private overOtherwise: CastOtherwise | null = null;
  private readonly pushOver = (o: THREE.Object3D): void => {
    if (o.visible && this.overOtherwise?.take(o) !== true) this.handed.push(o);
  };
  /** Which of those, and of the others, the sun's kept map holds. */
  private readonly restsHeld = new KnownHeld();
  private readonly held = new KnownHeld();
  /** The members of the scene's batches (null: nothing was collected for a view), and whether they know that this frame's shadows are about to ask. */
  private members: BatchMembers | null = null;
  private casting = false;
  /** Handed on with all below them, to every render. */
  readonly whole: THREE.Object3D[] = [];
  /** Listed draws with children (listed on their own): handed on without them. */
  private readonly parents: THREE.Object3D[] = [];
  private readonly parentsChildren: THREE.Object3D[][] = [];
  private readonly handed: THREE.Object3D[] = [];
  /** Where each caster is (x, y, z, r; r infinite: not known), when the casters alone were collected. */
  private readonly places: number[] = [];
  /** What each caster that is drawn as one object is to every region ({@link lookAt}; as many as were looked at, with gaps). */
  private readonly sinces: number[] = [];
  private readonly looks: number[] = [];
  private placing = false;
  private standsSince: StandsSince = NONE_STANDS;
  /** The members of the scene's batches (null: the view's draws were collected, not the casters alone). */
  private batches: BatchMembers | null = null;
  /** The regions asked for since the casters were collected (the first `regions` of the entries, kept to be filled again). */
  private readonly near: NearCasters[] = [];
  private regions = 0;
  private scene: THREE.Object3D | null = null;
  private children: THREE.Object3D[] | null = null;
  private readonly planes = new Float64Array(PLANES * 4);
  private culls = true;
  private viewMask = 0;
  private otherwise: DrawnOtherwise | null = null;
  private rests: PassedBy | null = null;

  /** Walk `scene` for a frame seen by `camera` (its world matrices are up to date); `drawn`: the draws in view it takes are drawn otherwise, and not listed. */
  collect(scene: THREE.Object3D, camera: THREE.Camera, drawn: DrawnOtherwise | null = null): void {
    this.empty();
    this.otherwise = drawn;
    this.scene = scene;
    this.placing = false;
    this.viewMask = camera.layers.mask;
    // An array camera sees by its own cameras' frusta: three tests those.
    this.culls = (camera as THREE.ArrayCamera).isArrayCamera !== true;
    if (this.culls) {
      seenFrustum(camera, _frustum);
      for (let i = 0; i < PLANES; i += 1) {
        const { normal, constant } = _frustum.planes[i]!;
        this.planes[i * 4] = normal.x;
        this.planes[i * 4 + 1] = normal.y;
        this.planes[i * 4 + 2] = normal.z;
        this.planes[i * 4 + 3] = constant;
      }
    }
    const flat = flatSceneOf(scene);
    const rests = drawn?.passedBy?.() ?? null;
    if (rests !== null) flat.rests = rests;
    flat.look(scene, this.visit, this.handWhole, rests);
    if (rests !== null) {
      this.rests = rests;
      rests.quiet.look(this.planes, this.see, this.visitAgain);
    }
    this.restFrom = this.casters.length;
    rests?.castersTo(this.casters);
    drawn?.walked?.(this.inView);
    this.members = batchMembersOf(scene);
    this.casting = false;
    drawing.set(scene, this);
  }

  /** Walk `scene` for its casters alone, and where each is (its world matrices are up to date); `standsSince`: which of them stand though they are not marked static. */
  collectCasters(scene: THREE.Object3D, standsSince: StandsSince = NONE_STANDS): void {
    this.empty();
    this.otherwise = null;
    this.scene = scene;
    this.standsSince = standsSince;
    this.placing = true;
    this.viewMask = 0;
    // (Where one that rests is, is known, and where the members of the batches are.)
    const flat = flatSceneOf(scene);
    flat.look(scene, this.visit, this.handWhole, flat.rests, true);
    flat.rests?.castersTo(this.casters, this.places);
    this.batches = batchMembersOf(scene);
    this.batches.look(standsSince);
  }

  /** The next render of the scene looks through the view's draws `drawn` takes and, `transparent`, all those only see-through, until {@link end}. */
  beginView(drawn: (o: THREE.Object3D) => boolean, transparent: boolean): void {
    if (!this.free()) return;
    this.fill(this.inView, drawn);
    if (transparent) this.handVisible(this.transparent);
    this.hand();
  }

  /**
   * The next render of the scene (a shadow map's) looks through the casters `drawn` takes (null: all), but those
   * `otherwise` takes, until {@link end}, and through `shown`: draws that were hidden as the scene was walked and are not
   * for this render. `meets`: the part of the map it is for (null: all of it): what lies beside it is not asked for, and
   * of the batches those with a member there are looked through.
   */
  beginCasters(drawn: CasterTest | null = null, shown: readonly THREE.Object3D[] = NONE, meets: CasterRegionTest | null = null, otherwise: CastOtherwise | null = null): void {
    if (!this.free()) return;
    const { handed, casters, restFrom } = this;
    this.handWholes();
    const see = (o: THREE.Object3D): void => {
      if (o.visible && (drawn === null || drawn(o)) && otherwise?.take(o) !== true) handed.push(o);
    };
    const hasAlso = shown.length > 0;
    const also = hasAlso ? new Set(shown) : EMPTY_SET;
    if (hasAlso) {
      for (let i = 0; i < restFrom; i += 1) {
        const o = casters[i]!;
        if (!also.has(o)) see(o);
      }
    } else {
      for (let i = 0; i < restFrom; i += 1) see(casters[i]!);
    }
    this.eachResting(meets, also, see);
    if (hasAlso) for (let i = 0; i < shown.length; i += 1) { const o = shown[i]!; if (visibleAbove(o)) see(o); }
    this.membersNow()?.eachCasting(meets, see);
    const under = otherwise?.listed() ?? null;
    if (under !== null) handed.push(under);
    this.hand();
  }

  /** The next render of the scene (a kept shadow map's) looks through what draws those of `added` that `drawn` takes, until {@link end}; `shown`: as {@link beginCasters}. */
  beginAdded(added: ReadonlySet<THREE.Object3D>, drawn: CasterTest, shown: readonly THREE.Object3D[]): void {
    if (!this.free()) return;
    const { handed, casters } = this;
    this.handWholes();
    // (They are a handful of thousands: what else could be asked of each is asked of those alone.)
    for (let i = 0; i < casters.length; i += 1) {
      const o = casters[i]!;
      if (added.has(o) && o.visible && !shown.includes(o) && drawn(o)) handed.push(o);
    }
    for (const o of shown) if (visibleAbove(o)) handed.push(o);
    this.membersNow()?.eachCastingOf(added, (o) => {
      if (drawn(o)) handed.push(o);
    });
    this.hand();
  }

  /**
   * The casters the walk passed by, but `also`, go to `see`: where `meets` is given, none of which it is known where it
   * is and that lies beside that.
   */
  private eachResting(meets: CasterRegionTest | null, also: ReadonlySet<THREE.Object3D>, see: (o: THREE.Object3D) => void): void {
    const { casters, restFrom, resting, restingPlaces: places } = this;
    resting.length = places.length = 0;
    if (meets !== null) this.rests?.castersTo(resting, places);
    const hasAlso = also.size > 0;
    let at = 0;
    for (let i = restFrom; i < casters.length; i += 1) {
      const o = casters[i]!;
      // (What was hidden as the scene was walked and is shown for this render is there as well.)
      if (hasAlso) while (at < resting.length && resting[at] !== o && also.has(resting[at]!)) at += 1;
      if (resting[at] === o) {
        const p = at * 4;
        at += 1;
        if (!meets!(sphereAt(places[p]!, places[p + 1]!, places[p + 2]!, places[p + 3]!))) continue;
      }
      if (!hasAlso || !also.has(o)) see(o);
    }
  }

  /** The next render of the scene (a shadow map's that goes over one that is kept) looks through the casters that `over` draws, but those `otherwise` takes, until {@link end}. */
  beginCastersOver(over: CastersOver, otherwise: CastOtherwise | null = null): void {
    if (!this.free()) return;
    const { handed, casters, restFrom } = this;
    this.handWholes();
    this.overOtherwise = otherwise;
    try {
      this.held.look(over, casters, 0, restFrom, this.pushOver);
      this.restsHeld.look(over, casters, restFrom, casters.length, this.pushOver);
      this.membersNow()?.eachOver(over, this.pushOver);
    } finally {
      this.overOtherwise = null;
    }
    const also = otherwise?.listed() ?? null;
    if (also !== null) handed.push(also);
    this.hand();
  }

  /** The members of the scene's batches, for the shadows of a view's frame. */
  private membersNow(): BatchMembers | null {
    if (!this.casting) this.members?.casting();
    this.casting = true;
    return this.members;
  }

  /**
   * The next render of the scene looks through the casters that can reach into `region` (`part` of them), but those
   * `otherwise` takes, until {@link end} (after {@link collectCasters}). A region is looked through once, however many
   * renders are for it.
   */
  beginCastersNear(region: THREE.Sphere, part: CasterPart = 'all', otherwise: CastOtherwise | null = null): void {
    if (!this.free()) return;
    const near = this.nearTo(region);
    const { handed } = this;
    this.handWholes();
    if (part !== 'moving') this.handVisible(near.standing, otherwise);
    if (part !== 'standing') this.handVisible(near.moving, otherwise);
    this.handVisible(near.mixed, otherwise);
    const also = otherwise?.listed() ?? null;
    if (also !== null) handed.push(also);
    this.hand();
  }

  /** The next render of the scene looks through `draws` alone, until {@link end} (after {@link collectCasters}). */
  beginThese(draws: readonly THREE.Object3D[]): void {
    if (!this.free()) return;
    const { handed, whole } = this;
    this.handWholes();
    for (let i = 0; i < draws.length; i += 1) if (!whole.includes(draws[i]!)) handed.push(draws[i]!);
    this.hand();
  }

  /**
   * Whether `o` stands: it is marked static, or was not moved for a while (after {@link collectCasters}). `batch`: what
   * draws it, in the copy `slot`, if it is a batch's member.
   */
  stands(o: THREE.Object3D, batch: THREE.Object3D | null = null, slot = 0): boolean {
    const known = batch === null || this.batches === null ? null : this.batches.standsIn(batch, slot);
    return known ?? (isStaticCaster(o) || this.standsSince(o) !== 0);
  }

  /**
   * Which casters that stand can reach into `region`, what they wear (materials and their versions) and since when they
   * stand, as one number (after {@link collectCasters}): another number, another picture of them. What else changes of a
   * static one is reported where it happens (`StaticShadowRevision`).
   */
  steadyNear(region: THREE.Sphere): number {
    return this.nearTo(region).steady;
  }

  /**
   * The same of those that are not marked static alone, whichever level of detail each is drawn in. Of a static one it
   * is reported where it comes, goes or changes; else it is only drawn otherwise, in another level of detail, alone or
   * together with others, and casts nearly the same.
   */
  unmarkedNear(region: THREE.Sphere): number {
    const near = this.nearTo(region);
    if (near.unmarked !== null) return near.unmarked;
    let sum = 0;
    const { lods } = this;
    lods.clear();
    this.eachUnmarked(region, (thing, as, o) => {
      if (thing !== o) {
        if (lods.has(thing)) return;
        lods.add(thing);
      }
      sum = (sum + as) | 0;
    });
    lods.clear();
    near.unmarked = sum;
    return sum;
  }

  /**
   * Those same casters one by one: the thing each is of (itself, but for a level of detail of one), since when that
   * stands and what it wears, as one number (of a level of detail: the thing's, whichever level it is), and what three
   * is handed for it (a batch, for its members).
   */
  eachUnmarked(region: THREE.Sphere, see: (thing: THREE.Object3D, as: number, o: THREE.Object3D, draw: THREE.Object3D) => void): void {
    const { standing, single } = this.nearTo(region);
    const one = (o: THREE.Object3D, draw: THREE.Object3D): void => {
      const since = isStaticCaster(o) ? 0 : this.standsSince(o);
      if (since === 0) return;
      const thing = thingOf(o);
      see(thing, thingLook(o, thing, since), o, draw);
    };
    for (let i = 0; i < single; i += 1) one(standing[i]!, standing[i]!);
    for (const w of this.whole) this.eachBelow(w, (o) => one(o, w));
    this.batches?.eachUnmarked(region, see);
  }

  /** The casters below what is handed on whole. */
  private eachBelow(w: THREE.Object3D, see: (o: THREE.Object3D) => void): void {
    if (w.children.length === 0) return;
    w.traverseVisible((o) => {
      if (o.castShadow && (o as THREE.Mesh).isMesh === true) see(o);
    });
  }

  /** The scene is its own again. */
  end(): void {
    if (this.children === null) return;
    this.scene!.children = this.children;
    this.children = null;
    for (let i = 0; i < this.parents.length; i += 1) this.parents[i]!.children = this.parentsChildren[i]!;
  }

  /** The frame's renders are done: nothing of the scene is held. */
  clear(): void {
    this.end();
    if (this.scene !== null) drawing.delete(this.scene);
    this.scene = null;
    this.empty();
  }

  private empty(): void {
    this.batches = this.members = this.rests = null;
    this.inView.length = 0;
    this.transparent.length = 0;
    this.casters.length = 0;
    this.whole.length = 0;
    this.parents.length = 0;
    this.parentsChildren.length = 0;
    this.handed.length = 0;
    this.places.length = 0;
    this.sinces.length = 0;
    this.looks.length = 0;
    this.resting.length = 0;
    this.restingPlaces.length = 0;
    for (let i = 0; i < this.regions; i += 1) this.near[i]!.standing.length = this.near[i]!.moving.length = this.near[i]!.mixed.length = 0;
    this.regions = 0;
  }

  /** Whether a render can be handed a list: a scene was walked, and none is handed now. */
  private free(): boolean {
    return this.scene !== null && this.children === null;
  }

  /** What is handed on whole is all that a render is handed so far. */
  private handWholes(): void {
    const { handed, whole } = this;
    handed.length = 0;
    for (let i = 0; i < whole.length; i += 1) handed.push(whole[i]!);
  }

  private fill(from: readonly THREE.Object3D[], drawn: CasterTest): void {
    const { handed } = this;
    this.handWholes();
    for (let i = 0; i < from.length; i += 1) {
      const o = from[i]!;
      if (o.visible && drawn(o)) handed.push(o);
    }
  }

  private handVisible(from: readonly THREE.Object3D[], otherwise: CastOtherwise | null = null): void {
    const handed = this.handed;
    const len = from.length;
    if (otherwise === null) {
      for (let i = 0; i < len; i += 1) {
        const o = from[i]!;
        if (o.visible) handed.push(o);
      }
    } else {
      for (let i = 0; i < len; i += 1) {
        const o = from[i]!;
        if (o.visible && !otherwise.take(o)) handed.push(o);
      }
    }
  }

  private nearTo(region: THREE.Sphere): NearCasters {
    for (let i = 0; i < this.regions; i += 1) if (this.near[i]!.region === region) return this.near[i]!;
    const near = (this.near[this.regions] ??= { region, standing: [], single: 0, moving: [], mixed: [], steady: 0, unmarked: null });
    this.regions += 1;
    near.region = region;
    near.unmarked = null;
    const { casters, places, looks } = this;
    const { x, y, z } = region.center;
    const radius = region.radius;
    const len = casters.length;
    const standing = near.standing;
    const moving = near.moving;
    this.testRegion = region;
    let steady = 0;
    try {
      for (let i = 0; i < len; i += 1) {
        const p = i * 4;
        const dx = places[p]! - x;
        const dy = places[p + 1]! - y;
        const dz = places[p + 2]! - z;
        const r = places[p + 3]! + radius;
        if (dx * dx + dy * dy + dz * dz > r * r) continue;
        const o = casters[i]!;
        if (!o.visible) continue;
        if (casterMeetsRegion(o, this.meetsTestRegion, _sphere, region) === false) continue;
        const since = this.lookAt(i, o);
        if (since === MOVES) moving.push(o);
        else {
          standing.push(o);
          steady = (steady + looks[i]!) | 0;
        }
      }
    } finally {
      this.testRegion = null;
    }
    near.single = standing.length;
    if (this.batches !== null) steady = (steady + this.batches.near(region, standing, moving, near.mixed)) | 0;
    // What is handed on whole is looked at too: a caster below it that stands is one of its render's.
    const whole = this.whole;
    for (let wi = 0, wLen = whole.length; wi < wLen; wi += 1) {
      this.eachBelow(whole[wi]!, (o) => {
        if (this.stands(o)) steady = (steady + lookOf(o, this.standsSince(o))) | 0;
      });
    }
    near.steady = steady;
    return near;
  }

  /** Since when the caster `o` at `i` stands (0: it is static; {@link MOVES}: it does not), and into `looks` how it does: found once for all regions. */
  private lookAt(i: number, o: THREE.Object3D): number {
    const known = this.sinces[i];
    if (known !== undefined) return known;
    let since = 0;
    if (!isStaticCaster(o)) {
      since = this.standsSince(o);
      if (since === 0) since = MOVES;
    }
    if (since !== MOVES) this.looks[i] = lookOf(o, since);
    this.sinces[i] = since;
    return since;
  }

  /** The scene's children are the list, until {@link end}. */
  private hand(): void {
    const scene = this.scene!;
    for (let i = 0; i < this.parents.length; i += 1) {
      const p = this.parents[i]!;
      this.parentsChildren[i] = p.children;
      p.children = NONE;
    }
    this.children = scene.children;
    scene.children = this.handed;
  }

  private readonly handWhole = (o: THREE.Object3D): void => void this.whole.push(o);

  private readonly visit = (o: THREE.Object3D, sideBySide: boolean): void => {
    const casts = o.castShadow;
    const seen = (o.layers.mask & this.viewMask) !== 0 && this.otherwise?.take(o) !== true && !this.outside(o as Drawable);
    if (casts && !sideBySide) {
      this.casters.push(o);
      if (this.placing) this.place(o);
    }
    if (seen) (onlyTransparent(o) ? this.transparent : this.inView).push(o);
    if ((casts || seen) && o.children.length > 0) this.parents.push(o);
  };

  /** `o`, no batch, is in view, and what of it casts is listed elsewhere. */
  private readonly see = (o: THREE.Object3D): void => {
    if ((o.layers.mask & this.viewMask) !== 0 && this.otherwise?.take(o) !== true) (onlyTransparent(o) ? this.transparent : this.inView).push(o);
  };

  /** The child `o` of the scene, at `place`, was passed by and is not any more. */
  private readonly visitAgain = (o: THREE.Object3D, place: number): void => {
    this.rests!.at = place;
    this.visit(o, false);
    this.rests!.at = -1;
  };

  private place(o: THREE.Object3D): void {
    const s = castsWithin(o, _sphere);
    if (s === null) this.places.push(0, 0, 0, Number.POSITIVE_INFINITY);
    else this.places.push(s.center.x, s.center.y, s.center.z, s.radius);
  }

  /** Whether a mesh lies outside the view by its geometry's sphere, as three tests it (one with bounds of its own is three's to test). */
  private outside(o: Drawable): boolean {
    if (!this.culls || !o.frustumCulled || o.isMesh !== true || o.isSkinnedMesh === true || o.isInstancedMesh === true || o.boundingSphere !== undefined) return false;
    const g = o.geometry;
    if (g.boundingSphere === null) g.computeBoundingSphere();
    const { center: c, radius } = g.boundingSphere!;
    const cx = c.x;
    const cy = c.y;
    const cz = c.z;
    const e = o.matrixWorld.elements;
    const e0 = e[0]!, e1 = e[1]!, e2 = e[2]!;
    const e4 = e[4]!, e5 = e[5]!, e6 = e[6]!;
    const e8 = e[8]!, e9 = e[9]!, e10 = e[10]!;
    const x = e0 * cx + e4 * cy + e8 * cz + e[12]!;
    const y = e1 * cx + e5 * cy + e9 * cz + e[13]!;
    const z = e2 * cx + e6 * cy + e10 * cz + e[14]!;
    const nr = -radius * Math.sqrt(Math.max(e0 * e0 + e1 * e1 + e2 * e2, e4 * e4 + e5 * e5 + e6 * e6, e8 * e8 + e9 * e9 + e10 * e10));
    const p = this.planes;
    if (p[0]! * x + p[1]! * y + p[2]! * z + p[3]! < nr) return true;
    if (p[4]! * x + p[5]! * y + p[6]! * z + p[7]! < nr) return true;
    if (p[8]! * x + p[9]! * y + p[10]! * z + p[11]! < nr) return true;
    if (p[12]! * x + p[13]! * y + p[14]! * z + p[15]! < nr) return true;
    if (p[16]! * x + p[17]! * y + p[18]! * z + p[19]! < nr) return true;
    if (p[20]! * x + p[21]! * y + p[22]! * z + p[23]! < nr) return true;
    return false;
  }
}
