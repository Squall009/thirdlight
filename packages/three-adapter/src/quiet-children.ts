/**
 * Children of a scene that are in no recording and yet need no walk to be found.
 *
 * A full level's scene has a thousand things that are neither recorded nor gone: panes of glass, which are drawn in an
 * order of their own, levels of detail that are hidden, plants of the ground that are culled by themselves, things no
 * view has come to yet. Every walk of a frame came to each of them, asked it what it is and where, and found for most
 * that nothing of it is to be drawn.
 *
 * One that has been where it is among the children for a while is kept here. The walks pass it by (`resting-draws.ts`
 * `PassedBy`), and where it is lies side by side with the others, worked out anew once whoever places it says so
 * (`object-news.ts`): a thing that moves may be kept as well. Whether it is shown, casts, is culled, and which geometry
 * it draws is read from it at each look, which touches it once. What is in view goes the way of all draws from there.
 *
 * One of whose moves nobody tells is only kept as long as no view culls it. What hardly ever changes (something came
 * below it, its geometry has other bounds) is asked in turns: it is noticed within twice {@link QUIET_TURNS} looks.
 */
import * as THREE from 'three';

import { hearObject, movesAreTold, type ObjectReader } from './object-news';
import type { RestingChild } from './resting-draws';
import { castsForMany, castsWithin } from './shadow-casters';

/** In every how many looks each is asked what hardly ever changes (later once, when it takes another's place in the list). */
export const QUIET_TURNS = 8;

type Drawn = THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; boundingSphere?: THREE.Sphere | null };

const isInstanced = (g: THREE.BufferGeometry): boolean => (g as THREE.InstancedBufferGeometry).isInstancedBufferGeometry === true;

/** Whether the bounds of its geometry say where `o` is and what it casts lies, and whoever places it says so. */
const liesWithinBounds = (o: Drawn): boolean =>
  movesAreTold(o) && o.isSkinnedMesh !== true && o.isInstancedMesh !== true && o.boundingSphere === undefined && !isInstanced(o.geometry) && !castsForMany(o);

const canBeKept = (o: Drawn): boolean =>
  o.isMesh === true && o.children.length === 0 && !o.matrixAutoUpdate && !o.matrixWorldAutoUpdate && (!o.frustumCulled || liesWithinBounds(o));

const stillKept = (o: Drawn): boolean =>
  o.children.length === 0 && !o.matrixAutoUpdate && !o.matrixWorldAutoUpdate && (!o.frustumCulled || (movesAreTold(o) && o.boundingSphere === undefined && !isInstanced(o.geometry) && !castsForMany(o)));

/** The bounds of a geometry some of those kept draw, as they were last seen. */
interface Bounds {
  readonly geometry: THREE.BufferGeometry;
  x: number;
  y: number;
  z: number;
  r: number;
  users: number;
}

const _sphere = new THREE.Sphere();

/** Which of a scene's children are passed by (`resting-draws.ts` `RestingChildren`). */
interface Children {
  add(c: RestingChild): void;
  remove(c: RestingChild): void;
}

export class QuietChildren implements ObjectReader {
  private readonly objects: Drawn[] = [];
  private readonly among: RestingChild[] = [];
  /** By which bounds each is placed (null: no view culls it, and where it casts is asked each time). */
  private readonly bounds: (Bounds | null)[] = [];
  /** Its sphere is to be worked out. */
  private readonly moved: boolean[] = [];
  private readonly seen: boolean[] = [];
  /** Where each is that has bounds (x, y, z, r; r infinite: everywhere). */
  private spheres = new Float64Array(4 * 256);
  private readonly at = new Map<THREE.Object3D, number>();
  private readonly known: Bounds[] = [];
  private readonly byGeometry = new Map<THREE.BufferGeometry, Bounds>();
  private turn = 0;

  /** `recorded`: whether a pass draws `o` out of a recording, and is to be asked about it in every walk. */
  constructor(
    private readonly children: Children,
    private readonly recorded: (o: THREE.Object3D) => boolean,
  ) {}

  get size(): number {
    return this.objects.length;
  }

  /** Whether the child `o` at `place` is kept from now on. */
  take(place: number, o: THREE.Object3D): boolean {
    const m = o as Drawn;
    if (!canBeKept(m) || this.recorded(o) || !hearObject(o, this)) return false;
    const i = this.objects.length;
    if (i * 4 === this.spheres.length) {
      const wider = new Float64Array(this.spheres.length * 2);
      wider.set(this.spheres);
      this.spheres = wider;
    }
    this.at.set(o, i);
    this.objects.push(m);
    this.bounds.push(liesWithinBounds(m) ? this.boundsOf(m.geometry) : null);
    this.moved.push(true);
    this.seen.push(false);
    const child: RestingChild = { object: o, place, wake: () => this.leave(this.at.get(o)!) };
    this.among.push(child);
    this.children.add(child);
    return true;
  }

  stirred(o: THREE.Object3D): void {
    this.moved[this.at.get(o)!] = true;
  }

  /** (How many copies it draws is nothing that is kept.) */
  recounted(): void {}

  shifted(o: THREE.Object3D): void {
    this.stirred(o);
  }

  /**
   * Each that is shown and in view of `planes` (inward, four numbers each) goes to `see`. One that is not what it was is
   * kept no longer, and goes to `again` with its place among the children: it is to be asked as the walk would have.
   */
  look(planes: Float64Array, see: (o: THREE.Object3D) => void, again: (o: THREE.Object3D, place: number) => void): void {
    const { objects, seen, bounds, among } = this;
    this.turn = (this.turn + 1) % QUIET_TURNS;
    this.lookAtBounds();
    // (One that leaves has the last one put in its place: from the last on, none is passed over.)
    for (let i = objects.length - 1; i >= 0; i -= 1) {
      const o = objects[i]!;
      const due = i % QUIET_TURNS === this.turn;
      if (!o.visible && !due) {
        seen[i] = false;
        continue;
      }
      const b = bounds[i]!;
      const inView = o.visible && (!o.frustumCulled || b === null || this.meets(i, b, planes));
      const other = b === null ? o.frustumCulled : o.geometry !== b.geometry;
      // (A draw is recorded after it was seen.)
      if (other || (due && !stillKept(o)) || ((inView || seen[i]!) && this.recorded(o))) {
        const { place } = among[i]!;
        this.leave(i);
        if (o.visible) again(o, place);
        continue;
      }
      seen[i] = inView;
      if (inView) see(o);
    }
  }

  /** Those of them that are shown and cast go to `casters`, and where each is to `places` (x, y, z, r; r infinite: not known). */
  castersTo(casters: THREE.Object3D[], places: number[] | null = null): void {
    const { objects } = this;
    for (let i = 0; i < objects.length; i += 1) {
      const o = objects[i]!;
      if (!o.visible || !o.castShadow) continue;
      casters.push(o);
      if (places === null) continue;
      const b = this.bounds[i]!;
      if (b === null || !o.frustumCulled || o.geometry !== b.geometry) {
        const s = castsWithin(o, _sphere);
        if (s === null) places.push(0, 0, 0, Number.POSITIVE_INFINITY);
        else places.push(s.center.x, s.center.y, s.center.z, s.radius);
        continue;
      }
      if (this.moved[i]!) this.place(i, b);
      const p = i * 4;
      const { spheres } = this;
      places.push(spheres[p]!, spheres[p + 1]!, spheres[p + 2]!, spheres[p + 3]!);
    }
  }

  /** None is kept any more. */
  clear(): void {
    for (let i = this.objects.length - 1; i >= 0; i -= 1) this.leave(i);
  }

  private meets(i: number, b: Bounds, planes: Float64Array): boolean {
    if (this.moved[i]!) this.place(i, b);
    const { spheres } = this;
    const p = i * 4;
    const x = spheres[p]!;
    const y = spheres[p + 1]!;
    const z = spheres[p + 2]!;
    const r = -spheres[p + 3]!;
    if (planes[0]! * x + planes[1]! * y + planes[2]! * z + planes[3]! < r) return false;
    if (planes[4]! * x + planes[5]! * y + planes[6]! * z + planes[7]! < r) return false;
    if (planes[8]! * x + planes[9]! * y + planes[10]! * z + planes[11]! < r) return false;
    if (planes[12]! * x + planes[13]! * y + planes[14]! * z + planes[15]! < r) return false;
    if (planes[16]! * x + planes[17]! * y + planes[18]! * z + planes[19]! < r) return false;
    if (planes[20]! * x + planes[21]! * y + planes[22]! * z + planes[23]! < r) return false;
    return true;
  }

  private place(i: number, b: Bounds): void {
    _sphere.center.set(b.x, b.y, b.z);
    _sphere.radius = b.r;
    const { center: c, radius } = _sphere.applyMatrix4(this.objects[i]!.matrixWorld);
    if (Number.isFinite(radius + c.x + c.y + c.z)) {
      this.spheres[i * 4] = c.x;
      this.spheres[i * 4 + 1] = c.y;
      this.spheres[i * 4 + 2] = c.z;
      this.spheres[i * 4 + 3] = radius;
    } else {
      this.spheres.fill(0, i * 4, i * 4 + 3);
      this.spheres[i * 4 + 3] = Number.POSITIVE_INFINITY;
    }
    this.moved[i] = false;
  }

  private boundsOf(geometry: THREE.BufferGeometry): Bounds {
    let b = this.byGeometry.get(geometry);
    if (b === undefined) {
      this.byGeometry.set(geometry, (b = { geometry, x: 0, y: 0, z: 0, r: 0, users: 0 }));
      this.known.push(b);
      boundAgain(b);
    }
    b.users += 1;
    return b;
  }

  /** The geometries whose turn it is: where those that draw one with other bounds are, is to be worked out. */
  private lookAtBounds(): void {
    const { known, bounds, moved } = this;
    for (let k = this.turn; k < known.length; k += QUIET_TURNS) {
      const b = known[k]!;
      if (!boundAgain(b)) continue;
      for (let i = 0; i < bounds.length; i += 1) if (bounds[i] === b) moved[i] = true;
    }
  }

  private leave(i: number): void {
    const { objects, among, bounds, moved, seen, spheres } = this;
    const o = objects[i]!;
    hearObject(o, null);
    this.at.delete(o);
    this.children.remove(among[i]!);
    const b = bounds[i]!;
    if (b !== null && (b.users -= 1) === 0) {
      this.byGeometry.delete(b.geometry);
      this.known.splice(this.known.indexOf(b), 1);
    }
    const last = objects.length - 1;
    if (i !== last) {
      objects[i] = objects[last]!;
      among[i] = among[last]!;
      bounds[i] = bounds[last]!;
      moved[i] = moved[last]!;
      seen[i] = seen[last]!;
      spheres.copyWithin(i * 4, last * 4, last * 4 + 4);
      this.at.set(objects[i]!, i);
    }
    objects.pop();
    among.pop();
    bounds.pop();
    moved.pop();
    seen.pop();
  }
}

/** Read the bounds of `b`'s geometry; true when they are others. */
function boundAgain(b: Bounds): boolean {
  const { geometry: g } = b;
  if (g.boundingSphere === null) g.computeBoundingSphere();
  const { center, radius } = g.boundingSphere!;
  if (b.x === center.x && b.y === center.y && b.z === center.z && b.r === radius) return false;
  b.x = center.x;
  b.y = center.y;
  b.z = center.z;
  b.r = radius;
  return true;
}
