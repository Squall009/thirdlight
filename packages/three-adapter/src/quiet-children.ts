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
  private moved = new Uint8Array(256);
  private seen = new Uint8Array(256);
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
    if (i === this.moved.length) {
      const wider = new Float64Array(this.spheres.length * 2);
      wider.set(this.spheres);
      this.spheres = wider;
      const nextMoved = new Uint8Array(this.moved.length * 2);
      nextMoved.set(this.moved);
      this.moved = nextMoved;
      const nextSeen = new Uint8Array(this.seen.length * 2);
      nextSeen.set(this.seen);
      this.seen = nextSeen;
    }
    this.at.set(o, i);
    this.objects.push(m);
    this.bounds.push(liesWithinBounds(m) ? this.boundsOf(m.geometry) : null);
    this.moved[i] = 1;
    this.seen[i] = 0;
    const child: RestingChild = { object: o, place, wake: () => this.leave(this.at.get(o)!) };
    this.among.push(child);
    this.children.add(child);
    return true;
  }

  stirred(o: THREE.Object3D): void {
    this.moved[this.at.get(o)!] = 1;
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
    const { objects, seen, bounds, among, moved, spheres } = this;
    const turn = (this.turn + 1) & (QUIET_TURNS - 1);
    this.turn = turn;
    this.lookAtBounds();
    const p0 = planes[0]!, p1 = planes[1]!, p2 = planes[2]!, p3 = planes[3]!;
    const p4 = planes[4]!, p5 = planes[5]!, p6 = planes[6]!, p7 = planes[7]!;
    const p8 = planes[8]!, p9 = planes[9]!, p10 = planes[10]!, p11 = planes[11]!;
    const p12 = planes[12]!, p13 = planes[13]!, p14 = planes[14]!, p15 = planes[15]!;
    const p16 = planes[16]!, p17 = planes[17]!, p18 = planes[18]!, p19 = planes[19]!;
    const p20 = planes[20]!, p21 = planes[21]!, p22 = planes[22]!, p23 = planes[23]!;
    // (One that leaves has the last one put in its place: from the last on, none is passed over.)
    for (let i = objects.length - 1; i >= 0; i -= 1) {
      const o = objects[i]!;
      if (!o.visible) {
        if ((i & (QUIET_TURNS - 1)) === turn) {
          const b = bounds[i]!;
          if ((b === null ? o.frustumCulled : o.geometry !== b.geometry) || !stillKept(o) || (seen[i] !== 0 && this.recorded(o))) {
            this.leave(i);
            continue;
          }
        }
        if (seen[i] !== 0) seen[i] = 0;
        continue;
      }
      const b = bounds[i]!;
      const other = b === null ? o.frustumCulled : o.geometry !== b.geometry;
      if (other) {
        const { place } = among[i]!;
        this.leave(i);
        again(o, place);
        continue;
      }
      const due = (i & (QUIET_TURNS - 1)) === turn;
      let inView: boolean;
      if (!o.frustumCulled || b === null) {
        inView = true;
      } else {
        if (moved[i] !== 0) this.place(i, b);
        const p = i << 2;
        const x = spheres[p]!;
        const y = spheres[p + 1]!;
        const z = spheres[p + 2]!;
        const r = -spheres[p + 3]!;
        inView =
          p0 * x + p1 * y + p2 * z + p3 >= r &&
          p4 * x + p5 * y + p6 * z + p7 >= r &&
          p8 * x + p9 * y + p10 * z + p11 >= r &&
          p12 * x + p13 * y + p14 * z + p15 >= r &&
          p16 * x + p17 * y + p18 * z + p19 >= r &&
          p20 * x + p21 * y + p22 * z + p23 >= r;
      }
      // (A draw is recorded after it was seen.)
      if ((due && !stillKept(o)) || ((inView || seen[i] !== 0) && this.recorded(o))) {
        const { place } = among[i]!;
        this.leave(i);
        again(o, place);
        continue;
      }
      const nextSeen = inView ? 1 : 0;
      if (seen[i] !== nextSeen) seen[i] = nextSeen;
      if (inView) see(o);
    }
  }

  /** Those of them that are shown and cast go to `casters`, and where each is to `places` (x, y, z, r; r infinite: not known). */
  castersTo(casters: THREE.Object3D[], places: number[] | null = null): void {
    const { objects, bounds, moved, spheres } = this;
    const len = objects.length;
    for (let i = 0; i < len; i += 1) {
      const o = objects[i]!;
      if (!o.visible || !o.castShadow) continue;
      casters.push(o);
      if (places === null) continue;
      const b = bounds[i]!;
      if (b === null || !o.frustumCulled || o.geometry !== b.geometry) {
        const s = castsWithin(o, _sphere);
        if (s === null) places.push(0, 0, 0, Number.POSITIVE_INFINITY);
        else places.push(s.center.x, s.center.y, s.center.z, s.radius);
        continue;
      }
      if (moved[i] !== 0) this.place(i, b);
      const p = i << 2;
      places.push(spheres[p]!, spheres[p + 1]!, spheres[p + 2]!, spheres[p + 3]!);
    }
  }

  /** None is kept any more. */
  clear(): void {
    for (let i = this.objects.length - 1; i >= 0; i -= 1) this.leave(i);
  }

  private place(i: number, b: Bounds): void {
    const e = this.objects[i]!.matrixWorld.elements;
    const e0 = e[0]!, e1 = e[1]!, e2 = e[2]!;
    const e4 = e[4]!, e5 = e[5]!, e6 = e[6]!;
    const e8 = e[8]!, e9 = e[9]!, e10 = e[10]!;
    const bx = b.x, by = b.y, bz = b.z;
    const cx = e0 * bx + e4 * by + e8 * bz + e[12]!;
    const cy = e1 * bx + e5 * by + e9 * bz + e[13]!;
    const cz = e2 * bx + e6 * by + e10 * bz + e[14]!;
    const radius = b.r * Math.sqrt(Math.max(e0 * e0 + e1 * e1 + e2 * e2, e4 * e4 + e5 * e5 + e6 * e6, e8 * e8 + e9 * e9 + e10 * e10));
    const p = i * 4;
    const { spheres } = this;
    if (Number.isFinite(radius + cx + cy + cz)) {
      spheres[p] = cx;
      spheres[p + 1] = cy;
      spheres[p + 2] = cz;
      spheres[p + 3] = radius;
    } else {
      spheres[p] = 0;
      spheres[p + 1] = 0;
      spheres[p + 2] = 0;
      spheres[p + 3] = Number.POSITIVE_INFINITY;
    }
    this.moved[i] = 0;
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
      for (let i = 0; i < bounds.length; i += 1) if (bounds[i] === b) moved[i] = 1;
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
