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
 * part. A batch's members are of either, so a batch can be in both.
 */
import * as THREE from 'three';

import { seenFrustum } from './aimed-camera';
import { flatSceneOf } from './flat-scene';
import type { PassedBy } from './resting-draws';
import { objectLightLayers } from './light-layers';
import { LOD_OWNER_KEY } from './lod-switch';
import { passCastersOf } from './pass-casters';
import { casterMeetsRegion, castsWithin, isStaticCaster } from './shadow-casters';

type Drawable = THREE.Object3D & {
  isMesh?: boolean;
  isSkinnedMesh?: boolean;
  isInstancedMesh?: boolean;
  boundingSphere?: THREE.Sphere | null;
  geometry: THREE.BufferGeometry;
};

const NONE: THREE.Object3D[] = [];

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

/** An odd factor that spreads small numbers over 32 bits (the golden ratio's). */
const SPREAD = 0x9e3779b1;

/** An object and a number that goes with it, as a number whose sum over a set does not depend on its order. */
function spread(id: number, worn: number): number {
  const n = Math.imul(id ^ Math.imul(worn, SPREAD), SPREAD);
  return n ^ (n >>> 15);
}

/** A caster, what it wears, its light layers and since when it stands, as {@link spread} has them. */
function lookOf(o: THREE.Object3D, since: number): number {
  const { material } = o as THREE.Mesh;
  let worn = Math.imul(since, 31) + objectLightLayers(o);
  if (Array.isArray(material)) for (const m of material) worn = Math.imul(worn, 31) + m.id * 97 + m.version;
  else worn = Math.imul(worn, 31) + material.id * 97 + material.version;
  return spread(o.id, worn);
}

/** Since when a caster that is not marked static stands where it is (0: it moves). */
export type StandsSince = (o: THREE.Object3D) => number;
/** Nobody knows of any: only what is marked static stands. */
const NONE_STANDS: StandsSince = () => 0;

/** What a caster is told apart by: the thing it is a level of detail of, else itself. */
export const thingOf = (o: THREE.Object3D): THREE.Object3D => (o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined) ?? o;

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
const _lods = new Set<THREE.Object3D>();

/** Which of a region's casters a render is handed: those that stand ({@link isStaticCaster}, {@link StandsSince}), those that move, or all. */
export type CasterPart = 'standing' | 'moving' | 'all';

/** A region's casters. */
interface NearCasters {
  region: THREE.Sphere;
  readonly standing: THREE.Object3D[];
  readonly moving: THREE.Object3D[];
  /** Batches with members that stand and members that move. */
  readonly mixed: THREE.Object3D[];
  /** Which those that stand are and what they wear ({@link PassDrawList.steadyNear}), and those of them that are not marked static ({@link PassDrawList.unmarkedNear}; null: not asked). */
  steady: number;
  unmarked: number | null;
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
  /** The walk is done: those passed by that cast go to `casters`. Returns one to be listed after all (null: none is). */
  walked?(casters: THREE.Object3D[]): THREE.Object3D | null;
}

export class PassDrawList {
  /** What the view may draw, but what is only see-through. */
  readonly inView: THREE.Object3D[] = [];
  /** What the view may draw that is only see-through: in no order (three puts it in its own), and whoever draws some of it together may take those out and put theirs in. */
  readonly transparent: THREE.Object3D[] = [];
  /** What a shadow camera may draw. */
  readonly casters: THREE.Object3D[] = [];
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
  /** The regions asked for since the casters were collected (the first `regions` of the entries, kept to be filled again). */
  private readonly near: NearCasters[] = [];
  private regions = 0;
  private scene: THREE.Object3D | null = null;
  private children: THREE.Object3D[] | null = null;
  private readonly planes = new Float64Array(PLANES * 4);
  private culls = true;
  private viewMask = 0;
  private otherwise: DrawnOtherwise | null = null;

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
    const also = drawn?.walked?.(this.casters) ?? null;
    if (also !== null) this.inView.push(also);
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
    // (Where one that rests is, is known.)
    const flat = flatSceneOf(scene);
    flat.look(scene, this.visit, this.handWhole, flat.rests);
    flat.rests?.castersTo(this.casters, this.places);
  }

  /** The next render of the scene looks through the view's draws `drawn` takes and, `transparent`, all those only see-through, until {@link end}. */
  beginView(drawn: (o: THREE.Object3D) => boolean, transparent: boolean): void {
    if (!this.free()) return;
    this.fill(this.inView, drawn);
    if (transparent) this.handVisible(this.transparent);
    this.hand();
  }

  /**
   * The next render of the scene (a shadow map's) looks through the casters `drawn` takes (null: all), until {@link end},
   * and through `shown`: draws that were hidden as the scene was walked and are not for this render.
   */
  beginCasters(drawn: ((o: THREE.Object3D) => boolean) | null = null, shown: readonly THREE.Object3D[] = NONE): void {
    if (!this.free()) return;
    if (shown.length === 0) this.fill(this.casters, drawn);
    else {
      const also = new Set(shown);
      this.fill(this.casters, (o) => !also.has(o) && (drawn === null || drawn(o)));
      for (const o of shown) if (visibleAbove(o)) this.handed.push(o);
    }
    this.hand();
  }

  /**
   * The next render of the scene looks through the casters that can reach into `region` (`part` of them), until
   * {@link end} (after {@link collectCasters}). A region is looked through once, however many renders are for it.
   */
  beginCastersNear(region: THREE.Sphere, part: CasterPart = 'all'): void {
    if (!this.free()) return;
    const near = this.nearTo(region);
    const { handed, whole } = this;
    handed.length = 0;
    for (let i = 0; i < whole.length; i += 1) handed.push(whole[i]!);
    if (part !== 'moving') this.handVisible(near.standing);
    if (part !== 'standing') this.handVisible(near.moving);
    this.handVisible(near.mixed);
    this.hand();
  }

  /** The next render of the scene looks through `draws` alone, until {@link end} (after {@link collectCasters}). */
  beginThese(draws: readonly THREE.Object3D[]): void {
    if (!this.free()) return;
    const { handed, whole } = this;
    handed.length = 0;
    for (let i = 0; i < whole.length; i += 1) handed.push(whole[i]!);
    for (let i = 0; i < draws.length; i += 1) if (!whole.includes(draws[i]!)) handed.push(draws[i]!);
    this.hand();
  }

  /** Whether `o` stands: it is marked static, or was not moved for a while (after {@link collectCasters}). */
  stands(o: THREE.Object3D): boolean {
    return isStaticCaster(o) || this.standsSince(o) !== 0;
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
    this.eachUnmarked(region, (thing, as, o) => {
      if (thing !== o) {
        if (_lods.has(thing)) return;
        _lods.add(thing);
      }
      sum = (sum + as) | 0;
    });
    _lods.clear();
    near.unmarked = sum;
    return sum;
  }

  /**
   * Those same casters one by one: the thing each is of (itself, but for a level of detail of one), since when that
   * stands and what it wears, as one number (of a level of detail: the thing's, whichever level it is), and what three
   * is handed for it (a batch, for its members).
   */
  eachUnmarked(region: THREE.Sphere, see: (thing: THREE.Object3D, as: number, o: THREE.Object3D, draw: THREE.Object3D) => void): void {
    this.eachStanding(this.nearTo(region), (o, draw) => {
      const since = isStaticCaster(o) ? 0 : this.standsSince(o);
      if (since === 0) return;
      const thing = thingOf(o);
      see(thing, thing === o ? lookOf(o, since) : spread(thing.id, Math.imul(since, 31) + objectLightLayers(o)), o, draw);
    });
  }

  /** The casters of `near` that can stand though they are not marked static, the members of its batches one by one. */
  private eachStanding({ region, standing, mixed }: NearCasters, see: (o: THREE.Object3D, draw: THREE.Object3D) => void): void {
    let of: THREE.Object3D;
    const member = (m: THREE.Object3D): void => see(m, of);
    for (const list of [standing, mixed]) {
      for (let i = 0; i < list.length; i += 1) {
        const o = list[i]!;
        if (isStaticCaster(o)) continue;
        const batch = passCastersOf(o);
        if (batch?.eachMember !== undefined) {
          of = o;
          batch.eachMember(region, member);
        } else see(o, o);
      }
    }
    for (const w of this.whole) this.eachBelow(w, (o) => see(o, w));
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
    for (const list of [this.inView, this.transparent, this.casters, this.whole, this.parents, this.parentsChildren, this.handed, this.places, this.sinces, this.looks]) list.length = 0;
    for (let i = 0; i < this.regions; i += 1) this.near[i]!.standing.length = this.near[i]!.moving.length = this.near[i]!.mixed.length = 0;
    this.regions = 0;
  }

  /** Whether a render can be handed a list: a scene was walked, and none is handed now. */
  private free(): boolean {
    return this.scene !== null && this.children === null;
  }

  private fill(from: readonly THREE.Object3D[], drawn: ((o: THREE.Object3D) => boolean) | null): void {
    const { handed } = this;
    handed.length = 0;
    for (let i = 0; i < this.whole.length; i += 1) handed.push(this.whole[i]!);
    for (let i = 0; i < from.length; i += 1) {
      const o = from[i]!;
      if (o.visible && (drawn === null || drawn(o))) handed.push(o);
    }
  }

  private handVisible(from: readonly THREE.Object3D[]): void {
    for (let i = 0; i < from.length; i += 1) if (from[i]!.visible) this.handed.push(from[i]!);
  }

  private nearTo(region: THREE.Sphere): NearCasters {
    for (let i = 0; i < this.regions; i += 1) if (this.near[i]!.region === region) return this.near[i]!;
    const near = (this.near[this.regions] ??= { region, standing: [], moving: [], mixed: [], steady: 0, unmarked: null });
    this.regions += 1;
    near.region = region;
    near.unmarked = null;
    const { casters, places } = this;
    const { x, y, z } = region.center;
    const meets = (part: THREE.Sphere): boolean => part.intersectsSphere(region);
    let steady = 0;
    let standing = false;
    let moving = false;
    const sort = (o: THREE.Object3D): void => {
      const since = this.standsSince(o);
      if (since === 0) {
        moving = true;
        return;
      }
      standing = true;
      steady = (steady + lookOf(o, since)) | 0;
    };
    for (let i = 0; i < casters.length; i += 1) {
      const p = i * 4;
      const dx = places[p]! - x;
      const dy = places[p + 1]! - y;
      const dz = places[p + 2]! - z;
      const r = places[p + 3]! + region.radius;
      if (dx * dx + dy * dy + dz * dz > r * r) continue;
      const o = casters[i]!;
      if (!o.visible) continue;
      const batch = passCastersOf(o);
      // (A batch's members are each tested against the region below: whether any meets it need not be asked first.)
      const many = batch?.eachMember !== undefined && !isStaticCaster(o);
      if (!many) {
        if (casterMeetsRegion(o, meets, _sphere, region) === false) continue;
        const since = this.lookAt(i, o);
        if (since === MOVES) near.moving.push(o);
        else {
          near.standing.push(o);
          steady = (steady + this.looks[i]!) | 0;
        }
        continue;
      }
      standing = moving = false;
      batch!.eachMember!(region, sort);
      if (standing && moving) near.mixed.push(o);
      else if (standing) near.standing.push(o);
      else if (moving) near.moving.push(o);
    }
    // What is handed on whole is looked at too: a caster below it that stands is one of its render's.
    for (const w of this.whole) {
      this.eachBelow(w, (o) => {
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

  private readonly visit = (o: THREE.Object3D): void => {
    const casts = o.castShadow;
    const seen = (o.layers.mask & this.viewMask) !== 0 && this.otherwise?.take(o) !== true && !this.outside(o as Drawable);
    if (casts) {
      this.casters.push(o);
      if (this.placing) this.place(o);
    }
    if (seen) (onlyTransparent(o) ? this.transparent : this.inView).push(o);
    if ((casts || seen) && o.children.length > 0) this.parents.push(o);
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
    const e = o.matrixWorld.elements;
    const x = e[0]! * c.x + e[4]! * c.y + e[8]! * c.z + e[12]!;
    const y = e[1]! * c.x + e[5]! * c.y + e[9]! * c.z + e[13]!;
    const z = e[2]! * c.x + e[6]! * c.y + e[10]! * c.z + e[14]!;
    const r = radius * Math.sqrt(Math.max(
      e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!,
      e[4]! * e[4]! + e[5]! * e[5]! + e[6]! * e[6]!,
      e[8]! * e[8]! + e[9]! * e[9]! + e[10]! * e[10]!,
    ));
    const p = this.planes;
    for (let k = 0; k < PLANES * 4; k += 4) {
      if (p[k]! * x + p[k + 1]! * y + p[k + 2]! * z + p[k + 3]! < -r) return true;
    }
    return false;
  }
}
