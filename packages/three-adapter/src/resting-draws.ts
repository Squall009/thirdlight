/**
 * Recorded draws nothing happens to, left alone until something does.
 *
 * A draw that comes out of a recording (`draw-packs.ts`) is still found in the scene, asked whether it is what it was,
 * tested against the view and looked over once more, at every picture: little each time, but for thousands of objects
 * that lie all over the memory it is most of the page's work for them, and nearly none of them ever changes.
 *
 * So a draw that was what it was for a while rests. The walk of the scene passes it by without touching it, what the
 * view asks of it (where it is, whether it was drawn) lies side by side in lists, and it has no other cost. It is
 * woken, and goes the way it went before, by whatever may change it. Who places it tells (`object-news.ts`). Whether it
 * is shown, what it draws and wears, its order and its shadows are its own values, read once a frame before the walk: it
 * is touched once where it was touched ten times. Its geometry says when something of it changes (`geometry-news.ts`), and
 * the recording it is in wakes it when that ends. What nobody changes as a rule (the layers it is in, a hook put on it)
 * is looked at in turns, all of them within {@link LOOK_FRAMES} frames.
 *
 * Only what is drawn as it stands rests: an object of the scene's own children with none itself, its matrices written
 * by its owner alone, whose program reads nothing of it but its place.
 */
import * as THREE from 'three';

import { SIDE_BY_SIDE_KEY } from './batch-members';
import { listNews, listNoNews, type GeometryReader } from './geometry-news';
import { hearObject, type ObjectReader } from './object-news';
import { QuietChildren } from './quiet-children';

/** The frames in which every resting draw is looked at once. */
export const LOOK_FRAMES = 32;
/** The frames in which every geometry of one is read once, whether it told anything or not. */
export const GEOMETRY_FRAMES = 128;
const PLANES = 6;

/** What a recording says of the draws in it that rest. */
export interface RestingPack {
  /** Those of them in view this frame, and the indices they draw. */
  resting: number;
  restingIndices: number;
}

/** A geometry's look (`static-draws.ts`), as far as it tells of changes. */
export interface RestingLook extends GeometryReader {
  readonly stamp: number;
}

export interface Restable<P extends RestingPack = RestingPack, L extends RestingLook = RestingLook> {
  readonly object: THREE.Object3D;
  readonly sphere: Float64Array | null;
  readonly pack: P | null;
  readonly k: { readonly buffers: L };
  readonly count: number;
  /** A decal that marks it, as a number (which ones say none or any is the owner's). */
  readonly by: number;
  shown: boolean;
  /** Its place among those that rest (-1: it does not). */
  rest: number;
  /** It rests, and the view draws others of its copies than were written for it. */
  others: boolean;
}

/** The children of a scene its walk passes by. */
export interface PassedBy {
  /** By their place among the children. */
  readonly passed: (THREE.Object3D | undefined)[];
  /** The child the walk is at (-1: something below one). */
  at: number;
  /** The child at `i` is `o` and not the one passed by there. True: it is another one that rests, and is passed by here from now on. */
  elsewhere(i: number, o: THREE.Object3D): boolean;
  /** The child at `i` was not there at the last walk. */
  came(i: number): void;
  /** The child `o` at `i`, which draws, is not passed by. True: it is kept from now on where no walk need find it ({@link quiet}). */
  awake(i: number, o: THREE.Object3D): boolean;
  /** All `count` children were gone through. */
  looked(count: number): void;
  /** Those passed by that cast a shadow go to `casters`, and where each is to `places` (x, y, z, r): all but the batches whose members are asked elsewhere ({@link SIDE_BY_SIDE_KEY}). */
  castersTo(casters: THREE.Object3D[], places?: number[] | null): void;
  /** Those that are in no recording and passed by all the same. */
  readonly quiet: QuietChildren;
}

/** A child is passed by for good, in a recording or not, after so many walks in which it was where it is and nothing woke it. */
export const QUIET_AFTER_WALKS = 32;

/** Whether a draw is a caster of its own: it casts, and is no batch whose members are asked elsewhere. */
const castsItself = (o: THREE.Object3D): boolean => o.castShadow && o.userData[SIDE_BY_SIDE_KEY] !== true;

/** Whether `o` is shown, casts and receives shadows, and its order, as one number. */
function valuesOf(o: THREE.Object3D): number {
  return o.renderOrder * 8 + (o.visible ? 4 : 0) + (o.castShadow ? 2 : 0) + (o.receiveShadow ? 1 : 0);
}

/** The geometry some of those resting share. */
interface Shared<M> {
  stamp: number;
  readonly users: Set<M>;
  /** Its place among those that are. */
  at: number;
}

/** A child of a scene that rests: its place among the children (-1: it is looked for), and who wakes it. */
export interface RestingChild {
  readonly object: THREE.Object3D;
  place: number;
  wake(): void;
}

/** The children of a scene that rest, in the recordings of whichever of its passes: a walk for all of these passes by them. */
export class RestingChildren implements PassedBy {
  readonly passed: (THREE.Object3D | undefined)[] = [];
  at = -1;
  private readonly byObject = new Map<THREE.Object3D, RestingChild>();
  /** Those that are not where they were among the children, while those are gone through. */
  private readonly astray: RestingChild[] = [];
  /** The passes some rest for, and those kept in none. */
  readonly of = new Set<Pick<PassedBy, 'castersTo'>>();
  readonly quiet: QuietChildren;
  /** In which walk each of the others, by its place, came there or was woken. */
  private readonly since: number[] = [];
  private walks = 0;

  /** `recorded`: whether a pass draws an object out of a recording. */
  constructor(recorded: (o: THREE.Object3D) => boolean = () => false) {
    this.quiet = new QuietChildren(this, recorded);
    this.of.add(this.quiet);
  }

  add(c: RestingChild): void {
    this.byObject.set(c.object, c);
    this.passed[c.place] = c.object;
  }

  remove(c: RestingChild): void {
    this.byObject.delete(c.object);
    if (this.passed[c.place] === c.object) this.passed[c.place] = undefined;
    if (c.place >= 0) this.since[c.place] = this.walks;
  }

  came(i: number): void {
    this.since[i] = this.walks;
  }

  awake(i: number, o: THREE.Object3D): boolean {
    const since = (this.since[i] ??= this.walks);
    if (this.walks - since < QUIET_AFTER_WALKS) return false;
    if (this.quiet.take(i, o)) return true;
    // (One that cannot be kept is asked again after as long.)
    this.since[i] = this.walks;
    return false;
  }

  elsewhere(i: number, o: THREE.Object3D): boolean {
    this.leftPlace(i);
    const c = this.byObject.get(o);
    if (c === undefined) return false;
    if (c.place >= 0) this.passed[c.place] = undefined;
    c.place = i;
    this.passed[i] = o;
    return true;
  }

  /** The one passed by at `i` is not there: it is looked for among the children after that. */
  private leftPlace(i: number): void {
    const o = this.passed[i];
    if (o === undefined) return;
    this.passed[i] = undefined;
    const c = this.byObject.get(o)!;
    c.place = -1;
    this.astray.push(c);
  }

  looked(count: number): void {
    const { passed, astray } = this;
    for (let i = count; i < passed.length; i += 1) this.leftPlace(i);
    if (passed.length > count) passed.length = count;
    for (const c of astray) if (c.place === -1) c.wake();
    astray.length = 0;
    this.walks += 1;
  }

  castersTo(casters: THREE.Object3D[], places: number[] | null = null): void {
    for (const r of this.of) r.castersTo(casters, places);
  }
}

/**
 * Those of one pass among the `children` that rest; `woken` hears of each that rests no more (`seen`: it is in view this
 * frame), `counts` of each of whose copies others are drawn, and `bounds` of each whose bounds are others (whether it is
 * what it was within them): its sphere is brought up to date there.
 */
export class RestingDraws<P extends RestingPack, L extends RestingLook, M extends Restable<P, L>> implements ObjectReader {
  /** By the place of a draw among those that rest. */
  private readonly draws: M[] = [];
  private readonly objects: THREE.Object3D[] = [];
  private readonly indices: number[] = [];
  private readonly casts: boolean[] = [];
  private readonly by: number[] = [];
  /** What each of them wears and draws, and its other values as one number ({@link valuesOf}). */
  private readonly worn: unknown[] = [];
  private readonly geometries: unknown[] = [];
  private readonly values: number[] = [];
  private readonly packs: P[] = [];
  private readonly among: RestingChild[] = [];
  private spheres = new Float64Array(4 * 256);
  private inView = new Uint8Array(256);
  private drawn = new Uint8Array(256);
  private readonly byObject = new Map<THREE.Object3D, M>();
  private readonly byLook = new Map<L, Shared<M>>();
  /** The geometries of those that rest one after another, whose turn it is to be read, and those that told of something. */
  private readonly looks: L[] = [];
  private geometryTurn = 0;
  private readonly told = new Set<GeometryReader>();
  /** Those that rest from the next walk on, and their places among the scene's children. */
  private readonly offered: M[] = [];
  private readonly offeredAt: number[] = [];
  /** The packs with some in view. */
  readonly touched: P[] = [];
  private turn = 0;
  /** What is in view is that of the frame at hand. */
  private gathered = false;

  constructor(
    private readonly children: RestingChildren,
    private readonly woken: (m: M, seen: boolean) => void,
    private readonly counts: (m: M) => void,
    private readonly bounds: (m: M) => boolean,
  ) {
    children.of.add(this);
  }

  /** (None of them rests any more.) */
  dispose(): void {
    this.children.of.delete(this);
  }

  get size(): number {
    return this.draws.length;
  }

  /** `m` was what it was for a while: it rests from the next walk on, if it can (asked in the walk, at its object). */
  offer(m: M): void {
    const o = m.object as THREE.Mesh;
    const { at } = this.children;
    if (at < 0 || m.rest >= 0 || m.sphere === null || o.children.length > 0 || o.matrixAutoUpdate || o.matrixWorldAutoUpdate) return;
    this.offered.push(m);
    this.offeredAt.push(at);
  }

  stirred(o: THREE.Object3D): void {
    const m = this.byObject.get(o);
    if (m !== undefined) this.wake(m);
  }

  /** (It rests on: nothing of it is asked but how many there are, once it is in view.) */
  recounted(o: THREE.Object3D): void {
    const m = this.byObject.get(o);
    if (m === undefined) return;
    this.counts(m);
    m.others = true;
    this.spheres.set(m.sphere!, m.rest * 4);
  }

  /** (It rests on within its bounds of now, if what they reach changes nothing of it.) */
  shifted(o: THREE.Object3D): void {
    const m = this.byObject.get(o);
    if (m === undefined) return;
    if (!this.bounds(m)) {
      this.wake(m);
      return;
    }
    this.spheres.set(m.sphere!, m.rest * 4);
    this.by[m.rest] = m.by;
  }

  /** Whether `m`, which rests, is in view this frame. */
  sees(m: M): boolean {
    return this.gathered && this.inView[m.rest] === 1;
  }

  /** The frame before is over: nothing is in view of the one at hand yet. */
  nextFrame(): void {
    this.gathered = false;
  }

  /** A frame begins, and is about to be walked: those that are not what they were are woken (`holds` looks closer at some). */
  begin(holds: (m: M) => boolean): void {
    this.gathered = false;
    const { draws, objects, worn, geometries, values } = this;
    this.turn = (this.turn + 1) % LOOK_FRAMES;
    // (One that is woken has the last one put in its place: from the last on, none is passed over.)
    for (let i = draws.length - 1; i >= 0; i -= 1) {
      const o = objects[i] as THREE.Mesh;
      if (o.material !== worn[i] || o.geometry !== geometries[i] || valuesOf(o) !== values[i] || (i % LOOK_FRAMES === this.turn && !holds(draws[i]!))) this.wake(draws[i]!);
    }
  }

  /** The walk is done: what is in view of `planes` (inward, four numbers each) is counted, `write` hears of each that came into view or left it (and says so: {@link wrote}). Returns how many are in view. */
  gather(planes: Float64Array, write: (m: M, shown: boolean) => void): number {
    const { draws, packs, touched, indices } = this;
    for (const p of touched) p.resting = p.restingIndices = 0;
    touched.length = 0;
    const { spheres, inView, drawn } = this;
    let n = 0;
    for (let i = 0; i < draws.length; i += 1) {
      const x = spheres[i * 4]!;
      const y = spheres[i * 4 + 1]!;
      const z = spheres[i * 4 + 2]!;
      const r = -spheres[i * 4 + 3]!;
      let seen = 1;
      for (let k = 0; k < PLANES * 4; k += 4) {
        if (planes[k]! * x + planes[k + 1]! * y + planes[k + 2]! * z + planes[k + 3]! < r) {
          seen = 0;
          break;
        }
      }
      inView[i] = seen;
      if (seen !== drawn[i]) write(draws[i]!, seen === 1);
      if (seen === 0) continue;
      n += 1;
      const p = packs[i]!;
      if (p.resting === 0) touched.push(p);
      p.resting += 1;
      p.restingIndices += indices[i]!;
    }
    this.gathered = true;
    return n;
  }

  /** Those offered in the walk that is done rest. */
  settle(): void {
    const { offered, offeredAt } = this;
    for (let i = 0; i < offered.length; i += 1) {
      const m = offered[i]!;
      if (m.rest >= 0 || m.pack === null || !hearObject(m.object, this)) continue;
      this.add(m, offeredAt[i]!);
    }
    offered.length = offeredAt.length = 0;
  }

  private add(m: M, place: number): void {
    const { draws } = this;
    const i = draws.length;
    if (i === this.inView.length) this.grow();
    m.rest = i;
    draws.push(m);
    this.packs.push(m.pack!);
    const child = { object: m.object, place, wake: () => this.wake(m) };
    this.among.push(child);
    this.children.add(child);
    this.objects.push(m.object);
    this.indices.push(m.count);
    this.casts.push(castsItself(m.object));
    this.by.push(m.by);
    this.worn.push((m.object as THREE.Mesh).material);
    this.geometries.push((m.object as THREE.Mesh).geometry);
    this.values.push(valuesOf(m.object));
    this.spheres.set(m.sphere!, i * 4);
    this.inView[i] = 0;
    this.drawn[i] = m.shown ? 1 : 0;
    this.byObject.set(m.object, m);
    const look = m.k.buffers;
    let shared = this.byLook.get(look);
    if (shared === undefined) {
      this.byLook.set(look, (shared = { stamp: look.stamp, users: new Set(), at: this.looks.length }));
      this.looks.push(look);
      listNews(look, this.told);
    }
    shared.users.add(m);
  }

  private grow(): void {
    const n = this.inView.length * 2;
    const { spheres, inView, drawn } = this;
    (this.spheres = new Float64Array(4 * n)).set(spheres);
    (this.inView = new Uint8Array(n)).set(inView);
    (this.drawn = new Uint8Array(n)).set(drawn);
  }

  /** `m` goes the way it went before it rested. */
  wake(m: M): void {
    const i = m.rest;
    if (i < 0) return;
    m.rest = -1;
    m.others = false;
    hearObject(m.object, null);
    this.byObject.delete(m.object);
    const shared = this.byLook.get(m.k.buffers)!;
    shared.users.delete(m);
    if (shared.users.size === 0) this.leaveLook(m.k.buffers, shared.at);
    this.children.remove(this.among[i]!);
    const seen = this.gathered && this.inView[i] === 1;
    const p = this.packs[i]!;
    if (seen) {
      p.resting -= 1;
      p.restingIndices -= this.indices[i]!;
    }
    const last = this.draws.length - 1;
    if (i !== last) {
      const moved = (this.draws[i] = this.draws[last]!);
      moved.rest = i;
      this.packs[i] = this.packs[last]!;
      this.among[i] = this.among[last]!;
      this.objects[i] = this.objects[last]!;
      this.indices[i] = this.indices[last]!;
      this.casts[i] = this.casts[last]!;
      this.by[i] = this.by[last]!;
      this.worn[i] = this.worn[last];
      this.geometries[i] = this.geometries[last];
      this.values[i] = this.values[last]!;
      this.spheres.copyWithin(i * 4, last * 4, last * 4 + 4);
      this.inView[i] = this.inView[last]!;
      this.drawn[i] = this.drawn[last]!;
    }
    this.draws.pop();
    this.packs.pop();
    this.among.pop();
    this.objects.pop();
    this.indices.pop();
    this.casts.pop();
    this.by.pop();
    this.worn.pop();
    this.geometries.pop();
    this.values.pop();
    this.woken(m, seen);
  }

  /** None of those that rest has the geometry `look` is of, the one at `at`, any more. */
  private leaveLook(look: L, at: number): void {
    const { byLook, looks } = this;
    byLook.delete(look);
    listNoNews(look, this.told);
    const last = looks.pop()!;
    if (last === look) return;
    looks[at] = last;
    byLook.get(last)!.at = at;
  }

  /** The draws of `pack` that rest are woken. */
  wakeOf(pack: P): void {
    for (let i = this.draws.length - 1; i >= 0; i -= 1) if (this.packs[i] === pack) this.wake(this.draws[i]!);
  }

  wakeAll(): void {
    for (let i = this.draws.length - 1; i >= 0; i -= 1) this.wake(this.draws[i]!);
    this.offered.length = this.offeredAt.length = 0;
  }

  /** Those a change of the decals reaches (`reaches` says it of the decal known to mark them and their spheres, each four numbers from a place on) that `changed` says are not what they were by it are woken. */
  wakeWithin(reaches: (by: number, spheres: Float64Array, at: number) => boolean, changed: (m: M) => boolean): void {
    for (let i = this.draws.length - 1; i >= 0; i -= 1) {
      if (!reaches(this.by[i]!, this.spheres, i * 4)) continue;
      const m = this.draws[i]!;
      if (changed(m)) this.wake(m);
      else this.by[i] = m.by;
    }
  }

  /**
   * Those whose geometry is not what it was (`stampOf` looks at it) are woken, but for those that said others of their
   * copies are drawn: what became of it is asked with their number. Only what told of something is looked at, and a few
   * more in turns.
   */
  lookAtGeometries(stampOf: (look: L) => number): void {
    const { looks, told } = this;
    this.geometryTurn = (this.geometryTurn + 1) % GEOMETRY_FRAMES;
    for (let i = this.geometryTurn; i < looks.length; i += GEOMETRY_FRAMES) {
      looks[i]!.told = true;
      told.add(looks[i]!);
    }
    for (const reader of told) {
      const look = reader as L;
      const stamp = stampOf(look);
      // (What was written since it was looked at in this frame is seen in the next one.)
      if (!look.told) told.delete(look);
      const shared = this.byLook.get(look)!;
      if (stamp === shared.stamp) continue;
      shared.stamp = stamp;
      for (const m of [...shared.users]) if (!m.others) this.wake(m);
    }
  }

  /** The numbers of `m` were written: it is drawn from now on, or not (`shown`). */
  wrote(m: M, shown: boolean): void {
    if (m.rest >= 0) this.drawn[m.rest] = shown ? 1 : 0;
  }

  /** One that is in view, woken (null: there is none). */
  wakeOne(): M | null {
    const i = this.gathered ? this.inView.subarray(0, this.draws.length).indexOf(1) : -1;
    if (i < 0) return null;
    const m = this.draws[i]!;
    this.packs[i]!.resting -= 1;
    this.packs[i]!.restingIndices -= this.indices[i]!;
    this.inView[i] = 0;
    this.wake(m);
    return m;
  }

  castersTo(casters: THREE.Object3D[], places: number[] | null = null): void {
    const { objects, casts, spheres } = this;
    for (let i = 0; i < objects.length; i += 1) {
      if (!casts[i]!) continue;
      casters.push(objects[i]!);
      if (places !== null) places.push(spheres[i * 4]!, spheres[i * 4 + 1]!, spheres[i * 4 + 2]!, spheres[i * 4 + 3]!);
    }
  }
}
