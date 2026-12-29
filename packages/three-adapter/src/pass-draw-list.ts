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
import { objectLightLayers } from './light-layers';
import { LOD_OWNER_KEY } from './lod-switch';
import { passCastersOf } from './pass-casters';
import { mayRest, NOBODY, restOf, type Resting } from './resting';
import { casterMeetsRegion, castReports, castsForMany, castsWithin, isStaticCaster } from './shadow-casters';
import { isUnseen } from './unseen-draw';
import { worldSphereOf, type WorldSphere } from './world-sphere';

const NONE: THREE.Object3D[] = [];

/** Whether three draws `material` among the transparent draws (its `RenderList.push` rule: transparent, transmission, a backdrop). */
export function drawnAsTransparent(material: THREE.Material): boolean {
  const m = material as THREE.Material & { transmission?: number; transmissionNode?: { isNode?: boolean } | null; backdropNode?: { isNode?: boolean } | null };
  return m.transparent || (m.transmission ?? 0) > 0 || m.transmissionNode?.isNode === true || m.backdropNode?.isNode === true;
}

/** Whether all of a draw is among the transparent draws. */
function onlyTransparent({ material }: { readonly material?: THREE.Material | THREE.Material[] }): boolean {
  const m = material;
  return m !== undefined && !Array.isArray(m) && drawnAsTransparent(m);
}

/** Whether what `m` draws is always the same (copies come and go, and are sorted, within a geometry; so do the points of one that is written again and again). */
function keepsItsShape({ geometry }: THREE.Mesh): boolean {
  const at = geometry.attributes['position'] as (THREE.BufferAttribute & { readonly isInterleavedBufferAttribute?: boolean }) | undefined;
  return (geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry !== true && at !== undefined && (at.isInterleavedBufferAttribute === true || at.usage === THREE.StaticDrawUsage);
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

/** Whether everything `o` hangs in is shown. */
function visibleAbove(o: THREE.Object3D): boolean {
  for (let p = o.parent; p !== null; p = p.parent) if (!p.visible) return false;
  return true;
}

const PLANES = 6;
/** Objects the view does not draw that are laid to rest in a frame, at most. */
const LAID_A_FRAME = 64;
const _frustum = new THREE.Frustum();
const _sphere = new THREE.Sphere();
const _castPlanes = new Float64Array(PLANES * 4);
const _lods = new Set<THREE.Object3D>();

/** The six planes of what `camera` sees, into `planes` (x, y, z, constant each). */
function planesOf(camera: THREE.Camera, planes: Float64Array): Float64Array {
  seenFrustum(camera, _frustum);
  for (let i = 0; i < PLANES; i += 1) {
    const { normal, constant } = _frustum.planes[i]!;
    planes[i * 4] = normal.x;
    planes[i * 4 + 1] = normal.y;
    planes[i * 4 + 2] = normal.z;
    planes[i * 4 + 3] = constant;
  }
  return planes;
}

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

/** Draws of the view that are drawn otherwise than from its list. */
export interface DrawnOtherwise {
  /** Whether `o` is (`inView`: it is known to be in view by the sphere three tests it by; else that is not known). */
  take(o: THREE.Object3D, inView: boolean): boolean;
  /** The same of those at rest: `marks` is 1 for each in view, and is to be 0 for each that is drawn otherwise. */
  takeResting(resting: Resting): void;
  /** Whether `o`, in the view by its sphere, is left out of it: something hides it. Asked before {@link take} (absent: nothing is). */
  hides?(o: THREE.Object3D, sphere: WorldSphere): boolean;
  /** The same of those at rest: `marks` is to be 0 for each that is. */
  hidesResting?(resting: Resting): void;
}

/** The list of the frame being drawn, by scene. */
const drawing = new WeakMap<THREE.Object3D, PassDrawList>();

/** The list of `scene`'s frame, while its renders run (null: none runs). */
export function passDrawListOf(scene: THREE.Object3D): PassDrawList | null {
  return drawing.get(scene) ?? null;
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
  /**
   * Where each caster is (x, y, z, r; r infinite: not known): all it casts, when the casters alone were collected
   * (`placing`), else the sphere three tests it by.
   */
  private readonly places: number[] = [];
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
  private frame = 0;
  /** What the view does not draw and stood for long: laid to rest after the walk. */
  private readonly idle: THREE.Object3D[] = [];
  private idleOf: THREE.Object3D | null = null;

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
      planesOf(camera, this.planes);
    }
    this.frame += 1;
    if (this.idle.length > 0) this.layIdle(scene);
    this.idleOf = scene;
    this.walk(scene);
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
    this.walk(scene);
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
   * and through `shown`: draws that were hidden as the scene was walked and are not for this render. `camera`: the
   * one it is seen by (its matrices up to date): what three would find outside of it is not handed on, nor touched.
   */
  beginCasters(drawn: ((o: THREE.Object3D) => boolean) | null = null, shown: readonly THREE.Object3D[] = NONE, camera: THREE.Camera | null = null): void {
    if (!this.free()) return;
    if (shown.length === 0) this.fill(this.casters, drawn, camera === null || this.placing ? null : camera);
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
    this.eachStanding(near, (o) => {
      const since = isStaticCaster(o) ? 0 : this.standsSince(o);
      if (since === 0) return;
      const lod = o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined;
      if (lod === undefined) sum = (sum + lookOf(o, since)) | 0;
      else if (!_lods.has(lod)) {
        _lods.add(lod);
        sum = (sum + spread(lod.id, Math.imul(since, 31) + objectLightLayers(o))) | 0;
      }
    });
    _lods.clear();
    near.unmarked = sum;
    return sum;
  }

  /** The casters of `near` that can stand though they are not marked static, the members of its batches one by one. */
  private eachStanding({ region, standing, mixed }: NearCasters, see: (o: THREE.Object3D) => void): void {
    const meets = (part: THREE.Sphere): boolean => part.intersectsSphere(region);
    for (const list of [standing, mixed]) {
      for (let i = 0; i < list.length; i += 1) {
        const o = list[i]!;
        if (isStaticCaster(o)) continue;
        const batch = passCastersOf(o);
        if (batch?.eachMember !== undefined) batch.eachMember(meets, see);
        else see(o);
      }
    }
    for (const w of this.whole) this.eachBelow(w, see);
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
    for (const list of [this.inView, this.transparent, this.casters, this.whole, this.parents, this.parentsChildren, this.handed, this.places]) list.length = 0;
    for (let i = 0; i < this.regions; i += 1) this.near[i]!.standing.length = this.near[i]!.moving.length = this.near[i]!.mixed.length = 0;
    this.regions = 0;
  }

  private walk(scene: THREE.Object3D): void {
    const flat = flatSceneOf(scene);
    flat.look(scene, this.visit, this.handWhole);
    this.walkResting(flat.resting);
  }

  /** Those at rest: what is asked of them is at hand in arrays, none of them is touched. */
  private walkResting(resting: Resting): void {
    const { count, objects, rests, spheres, casts, masks, marks } = resting;
    if (count === 0) return;
    const { viewMask, casters, places, otherwise, planes: p, culls } = this;
    for (let row = 0; row < count; row += 1) {
      if (casts[row] === 0) continue;
      casters.push(objects[row]!);
      places.push(spheres[row * 4]!, spheres[row * 4 + 1]!, spheres[row * 4 + 2]!, spheres[row * 4 + 3]!);
    }
    if (viewMask === 0) return;
    for (let row = 0, s = 0; row < count; row += 1, s += 4) {
      let seen = (masks[row]! & viewMask) !== 0;
      if (seen && culls) {
        const x = spheres[s]!;
        const y = spheres[s + 1]!;
        const z = spheres[s + 2]!;
        const r = -spheres[s + 3]!;
        for (let k = 0; seen && k < PLANES * 4; k += 4) seen = !(p[k]! * x + p[k + 1]! * y + p[k + 2]! * z + p[k + 3]! < r);
      }
      marks[row] = seen ? 1 : 0;
    }
    if (culls) otherwise?.hidesResting?.(resting);
    otherwise?.takeResting(resting);
    for (let row = 0; row < count; row += 1) {
      if (marks[row] === 0) continue;
      const o = objects[row]!;
      const rest = rests[row]!;
      const through = onlyTransparent(rest);
      (through ? this.transparent : this.inView).push(o);
      // (It rested while nobody saw it: drawn in the view it may be recorded, for which it has to be awake.)
      if (!through && rest.rider === NOBODY) rest.end();
    }
  }

  /** Whether a render can be handed a list: a scene was walked, and none is handed now. */
  private free(): boolean {
    return this.scene !== null && this.children === null;
  }

  /** `from` handed on, as far as `drawn` takes it and, `camera` (`from` is then the casters), as it can be seen by it. */
  private fill(from: readonly THREE.Object3D[], drawn: ((o: THREE.Object3D) => boolean) | null, camera: THREE.Camera | null = null): void {
    const { handed, places: at } = this;
    const p = camera === null ? null : planesOf(camera, _castPlanes);
    handed.length = 0;
    for (let i = 0; i < this.whole.length; i += 1) handed.push(this.whole[i]!);
    for (let i = 0; i < from.length; i += 1) {
      if (p !== null) {
        const x = at[i * 4]!;
        const y = at[i * 4 + 1]!;
        const z = at[i * 4 + 2]!;
        const r = -at[i * 4 + 3]!;
        let seen = true;
        for (let k = 0; seen && k < PLANES * 4; k += 4) seen = !(p[k]! * x + p[k + 1]! * y + p[k + 2]! * z + p[k + 3]! < r);
        if (!seen) continue;
      }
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
      if (!o.visible || casterMeetsRegion(o, meets, _sphere, region) === false) continue;
      if (isStaticCaster(o)) {
        near.standing.push(o);
        steady = (steady + lookOf(o, 0)) | 0;
        continue;
      }
      standing = moving = false;
      const batch = passCastersOf(o);
      if (batch?.eachMember !== undefined) batch.eachMember(meets, sort);
      else sort(o);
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
    const sphere = worldSphereOf(o);
    const inView = (o.layers.mask & this.viewMask) !== 0 && !isUnseen(o) && (sphere === null || !this.culls || (!this.outside(sphere) && this.otherwise?.hides?.(o, sphere) !== true));
    // (What is out of view, or hidden, is asked nothing more: a recorded draw is looked at again once it is seen.)
    const seen = inView && this.otherwise?.take(o, sphere !== null && this.culls) !== true;
    if (casts) {
      this.casters.push(o);
      if (this.placing) this.place(o, sphere);
      else if (sphere === null) this.places.push(0, 0, 0, Number.POSITIVE_INFINITY);
      else this.places.push(sphere.x, sphere.y, sphere.z, sphere.radius);
    }
    if (seen) (onlyTransparent(o as THREE.Mesh) ? this.transparent : this.inView).push(o);
    if ((casts || seen) && o.children.length > 0) this.parents.push(o);
    else if (sphere !== null && this.viewMask !== 0 && (!inView || (seen && onlyTransparent(o as THREE.Mesh)))) this.noteIdle(o, sphere);
  };

  /**
   * For how long `o` stood is counted: the view does not draw it (it is out of it, hidden, or only there for the shadow maps), or draws it one by one
   * whatever it does (what is seen through). Nobody keeps a recording of it that would have to be told.
   */
  private noteIdle(o: THREE.Object3D, sphere: WorldSphere): void {
    if (sphere.stoodAs !== sphere.version) {
      sphere.stoodAs = sphere.version;
      sphere.stood = this.frame;
    } else if (this.idle.length < LAID_A_FRAME && mayRest(o, this.frame - sphere.stood) && !isUnseen(o) && keepsItsShape(o as THREE.Mesh)) this.idle.push(o);
  }

  /** Those found idle in the last frame are laid to rest, before the walk that gives each its place in the scene's lists. */
  private layIdle(scene: THREE.Object3D): void {
    const { resting } = flatSceneOf(scene);
    if (this.idleOf === scene) for (const o of this.idle) if (mayRest(o, Number.POSITIVE_INFINITY)) resting.lay(o, NOBODY);
    this.idle.length = 0;
  }

  private place(o: THREE.Object3D, sphere: WorldSphere | null): void {
    const { places } = this;
    // (The bounds of an instanced geometry are its one copy's, and what reports its own casts knows better.)
    if (sphere !== null && ((o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry !== true && !this.placesItself(o, sphere) && Number.isFinite(sphere.radius + sphere.x + sphere.y + sphere.z)) {
      places.push(sphere.x, sphere.y, sphere.z, sphere.radius);
      return;
    }
    const s = castsWithin(o, _sphere);
    if (s === null) places.push(0, 0, 0, Number.POSITIVE_INFINITY);
    else places.push(s.center.x, s.center.y, s.center.z, s.radius);
  }

  /** Whether `o` tells itself where its casts are (asked again once anything began or ended to). */
  private placesItself(o: THREE.Object3D, sphere: WorldSphere): boolean {
    if (sphere.reports !== castReports()) {
      sphere.reports = castReports();
      sphere.many = castsForMany(o);
    }
    return sphere.many;
  }

  /** Whether `o` lies outside the view by the sphere three tests it by. */
  private outside({ x, y, z, radius }: WorldSphere): boolean {
    const p = this.planes;
    for (let k = 0; k < PLANES * 4; k += 4) {
      if (p[k]! * x + p[k + 1]! * y + p[k + 2]! * z + p[k + 3]! < -radius) return true;
    }
    return false;
  }
}
