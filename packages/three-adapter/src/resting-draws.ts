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
 * is touched once where it was touched ten times. Its geometry's buffers are looked at once for all who share them, and
 * the recording it is in wakes it when that ends. What nobody changes as a rule (the layers it is in, a hook put on it)
 * is looked at in turns, all of them within {@link LOOK_FRAMES} frames.
 *
 * Only what is drawn as it stands rests: an object of the scene's own children with none itself, its matrices written
 * by its owner alone, whose program reads nothing of it but its place.
 */
import * as THREE from 'three';

import { SIDE_BY_SIDE_KEY } from './batch-members';
import { hearObject, type ObjectReader } from './object-news';
import type { HeldState } from './shadow-casters';

/** The frames in which every resting draw is looked at once. */
export const LOOK_FRAMES = 32;
const PLANES = 6;
/** So many places on one is looked for that is not where it was. */
const NEAR_PLACES = 4;

/** What a recording says of the draws in it that rest. */
export interface RestingPack {
  /** Those of them in view this frame, and the indices they draw. */
  resting: number;
  restingIndices: number;
}

/** A geometry's look (`static-draws.ts`), as far as it tells of changes. */
export interface RestingLook {
  readonly stamp: number;
}

export interface Restable<P extends RestingPack = RestingPack, L extends RestingLook = RestingLook> {
  readonly object: THREE.Object3D;
  readonly sphere: Float64Array | null;
  readonly pack: P | null;
  readonly k: { readonly buffers: L };
  readonly count: number;
  shown: boolean;
  /** Its place among those that rest (-1: it does not). */
  rest: number;
}

/** The children of a scene its walk passes by. */
export interface PassedBy {
  /** By their place among the children. */
  readonly passed: (THREE.Object3D | undefined)[];
  /** The child the walk is at (-1: something below one). */
  at: number;
  /** The child at `i` is `o` and not the one passed by there. True: it is another one that rests, and is passed by here from now on. */
  elsewhere(i: number, o: THREE.Object3D): boolean;
  /** All `count` children were gone through. */
  looked(count: number): void;
  /** Those passed by that cast a shadow go to `casters`, and where each is to `places` (x, y, z, r); `membersApart`: but for the batches whose members are asked elsewhere. */
  castersTo(casters: THREE.Object3D[], places?: number[] | null, membersApart?: boolean, ranks?: number[] | null): void;
  /**
   * Of those {@link castersTo} gave in this frame (in `casters` from `from` on, with their `ranks`), `see` hears of each
   * that `map` does not hold whole. `holds` says of one whether it does, once: nothing happens to what rests, so that
   * stands until the map lost something.
   */
  notHeld(map: HeldState, casters: readonly THREE.Object3D[], from: number, ranks: readonly number[], holds: (o: THREE.Object3D) => boolean, see: (o: THREE.Object3D) => void): void;
}

/** Whether a draw casts a shadow: not, as a whole, or as a batch whose members are in a list of their own ({@link SIDE_BY_SIDE_KEY}) as well. */
const CASTS = { not: 0, whole: 1, members: 2 } as const;
const castsAs = (o: THREE.Object3D): number => (!o.castShadow ? CASTS.not : o.userData[SIDE_BY_SIDE_KEY] === true ? CASTS.members : CASTS.whole);

/** Whether `o` is shown, casts and receives shadows, and its order, as one number. */
function valuesOf(o: THREE.Object3D): number {
  return o.renderOrder * 8 + (o.visible ? 4 : 0) + (o.castShadow ? 2 : 0) + (o.receiveShadow ? 1 : 0);
}

/** The geometry some of those resting share. */
interface Shared<M> {
  readonly stamp: number;
  readonly users: Set<M>;
}

/** Those of one pass; `woken` hears of each that rests no more (`seen`: it is in view this frame). */
export class RestingDraws<P extends RestingPack, L extends RestingLook, M extends Restable<P, L>> implements ObjectReader, PassedBy {
  readonly passed: (THREE.Object3D | undefined)[] = [];
  at = -1;
  /** By the place of a draw among those that rest. */
  private readonly draws: M[] = [];
  private readonly objects: THREE.Object3D[] = [];
  private readonly indices: number[] = [];
  private readonly casts: number[] = [];
  /** What a map had lost when it was found to hold all of it ({@link HeldState.losses}; 0: none was). */
  private readonly heldAt: number[] = [];
  /** What each of them wears and draws, and its other values as one number ({@link valuesOf}). */
  private readonly worn: unknown[] = [];
  private readonly geometries: unknown[] = [];
  private readonly values: number[] = [];
  private readonly packs: P[] = [];
  private readonly places: number[] = [];
  private spheres = new Float64Array(4 * 256);
  private inView = new Uint8Array(256);
  private drawn = new Uint8Array(256);
  private readonly byObject = new Map<THREE.Object3D, M>();
  private readonly byLook = new Map<L, Shared<M>>();
  /** Those that rest from the next walk on, and their places among the scene's children. */
  private readonly next: M[] = [];
  private readonly nextAt: number[] = [];
  /** The packs with some in view. */
  readonly touched: P[] = [];
  private turn = 0;
  /** Those that are not where they were among the children, while those are gone through. */
  private readonly astray: M[] = [];
  private forward = 1;
  /** What is in view is that of the frame at hand. */
  private gathered = false;

  constructor(private readonly woken: (m: M, seen: boolean) => void) {}

  get size(): number {
    return this.draws.length;
  }

  /** `m` was what it was for a while: it rests from the next walk on, if it can (asked in the walk, at its object). */
  offer(m: M): void {
    const o = m.object as THREE.Mesh;
    if (this.at < 0 || m.rest >= 0 || m.sphere === null || o.children.length > 0 || o.matrixAutoUpdate || o.matrixWorldAutoUpdate) return;
    this.next.push(m);
    this.nextAt.push(this.at);
  }

  elsewhere(i: number, o: THREE.Object3D): boolean {
    this.leftPlace(i);
    // Those after one that was taken out come forward. (One that came where none was from anywhere else is woken once it is looked at.)
    if (this.astray.length === 0 && !this.cameForward(i, o)) return false;
    const m = this.byObject.get(o);
    if (m === undefined) return false;
    const { rest } = m;
    const was = this.places[rest]!;
    if (was >= 0) this.passed[was] = undefined;
    this.places[rest] = i;
    this.passed[i] = o;
    return true;
  }

  /** Whether `o`, the child at `i` now, was a little after that, or as far after it as the last one found so. */
  private cameForward(i: number, o: THREE.Object3D): boolean {
    const { passed } = this;
    if (passed[i + this.forward] === o) return true;
    for (let k = 1; k <= NEAR_PLACES; k += 1) {
      if (passed[i + k] !== o) continue;
      this.forward = k;
      return true;
    }
    return false;
  }

  /** The one passed by at `i` is not there: it is looked for among the children after that. */
  private leftPlace(i: number): void {
    const o = this.passed[i];
    if (o === undefined) return;
    this.passed[i] = undefined;
    const m = this.byObject.get(o)!;
    this.places[m.rest] = -1;
    this.astray.push(m);
  }

  looked(count: number): void {
    const { passed, astray } = this;
    for (let i = count; i < passed.length; i += 1) this.leftPlace(i);
    if (passed.length > count) passed.length = count;
    for (const m of astray) if (m.rest >= 0 && this.places[m.rest] === -1) this.wake(m);
    astray.length = 0;
  }

  stirred(o: THREE.Object3D): void {
    const m = this.byObject.get(o);
    if (m !== undefined) this.wake(m);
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
    const { next, nextAt } = this;
    for (let i = 0; i < next.length; i += 1) {
      const m = next[i]!;
      if (m.rest >= 0 || m.pack === null || !hearObject(m.object, this)) continue;
      this.add(m, nextAt[i]!);
    }
    next.length = nextAt.length = 0;
  }

  private add(m: M, place: number): void {
    const { draws } = this;
    const i = draws.length;
    if (i === this.inView.length) this.grow();
    m.rest = i;
    draws.push(m);
    this.packs.push(m.pack!);
    this.places.push(place);
    this.objects.push(m.object);
    this.indices.push(m.count);
    this.casts.push(castsAs(m.object));
    this.heldAt.push(0);
    this.worn.push((m.object as THREE.Mesh).material);
    this.geometries.push((m.object as THREE.Mesh).geometry);
    this.values.push(valuesOf(m.object));
    this.spheres.set(m.sphere!, i * 4);
    this.inView[i] = 0;
    this.drawn[i] = m.shown ? 1 : 0;
    this.passed[place] = m.object;
    this.byObject.set(m.object, m);
    const look = m.k.buffers;
    let shared = this.byLook.get(look);
    if (shared === undefined) this.byLook.set(look, (shared = { stamp: look.stamp, users: new Set() }));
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
    hearObject(m.object, null);
    this.byObject.delete(m.object);
    const shared = this.byLook.get(m.k.buffers)!;
    shared.users.delete(m);
    if (shared.users.size === 0) this.byLook.delete(m.k.buffers);
    if (this.passed[this.places[i]!] === m.object) this.passed[this.places[i]!] = undefined;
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
      this.places[i] = this.places[last]!;
      this.objects[i] = this.objects[last]!;
      this.indices[i] = this.indices[last]!;
      this.casts[i] = this.casts[last]!;
      this.heldAt[i] = this.heldAt[last]!;
      this.worn[i] = this.worn[last];
      this.geometries[i] = this.geometries[last];
      this.values[i] = this.values[last]!;
      this.spheres.copyWithin(i * 4, last * 4, last * 4 + 4);
      this.inView[i] = this.inView[last]!;
      this.drawn[i] = this.drawn[last]!;
    }
    this.draws.pop();
    this.packs.pop();
    this.places.pop();
    this.objects.pop();
    this.indices.pop();
    this.casts.pop();
    this.heldAt.pop();
    this.worn.pop();
    this.geometries.pop();
    this.values.pop();
    this.woken(m, seen);
  }

  /** The draws of `pack` that rest are woken. */
  wakeOf(pack: P): void {
    for (let i = this.draws.length - 1; i >= 0; i -= 1) if (this.packs[i] === pack) this.wake(this.draws[i]!);
  }

  wakeAll(): void {
    for (let i = this.draws.length - 1; i >= 0; i -= 1) this.wake(this.draws[i]!);
    this.next.length = this.nextAt.length = 0;
  }

  /** Those a change reaches (`reaches` says it of their spheres) that `changed` says are not what they were by it are woken. */
  wakeWithin(reaches: (s: Float64Array) => boolean, changed: (m: M) => boolean): void {
    for (let i = this.draws.length - 1; i >= 0; i -= 1) if (reaches(this.spheres.subarray(i * 4, i * 4 + 4)) && changed(this.draws[i]!)) this.wake(this.draws[i]!);
  }

  /** Those whose geometry is not what it was (`stampOf` looks at it) are woken. */
  lookAtGeometries(stampOf: (look: L) => number): void {
    for (const [look, { stamp, users }] of this.byLook) if (stampOf(look) !== stamp) for (const m of [...users]) this.wake(m);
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

  castersTo(casters: THREE.Object3D[], places: number[] | null = null, membersApart = false, ranks: number[] | null = null): void {
    const { objects, casts, spheres } = this;
    for (let i = 0; i < objects.length; i += 1) {
      if (casts[i] === CASTS.not || (membersApart && casts[i] === CASTS.members)) continue;
      casters.push(objects[i]!);
      ranks?.push(i);
      if (places !== null) places.push(spheres[i * 4]!, spheres[i * 4 + 1]!, spheres[i * 4 + 2]!, spheres[i * 4 + 3]!);
    }
  }

  notHeld(map: HeldState, casters: readonly THREE.Object3D[], from: number, ranks: readonly number[], holds: (o: THREE.Object3D) => boolean, see: (o: THREE.Object3D) => void): void {
    const { objects, heldAt } = this;
    const { losses } = map;
    for (let k = 0; k < ranks.length; k += 1) {
      const i = ranks[k]!;
      const o = casters[from + k]!;
      // (One that was woken since, and another in its place.)
      const rests = objects[i] === o;
      if (rests && heldAt[i] === losses) continue;
      if (!holds(o)) see(o);
      else if (rests) heldAt[i] = losses;
    }
  }
}
