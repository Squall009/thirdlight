/**
 * Things with a sphere each, gone through all together. The spheres stand side by side as plain numbers, so a few
 * thousand are asked where they stand without an object being read for each: only those the answer is about are.
 *
 * For what is asked now and then of all at once (a list made again when the camera left the band round its guarded
 * view). What is asked in every frame keeps each one's answer until it could be another (`view-slack.ts`).
 */
import type * as THREE from 'three';

import { EYE, PLANES, type CullView } from './view-cull';
import { SPHERE_NUMBERS } from './view-slack';

export interface WorldBox {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/** Whether any of `boxes` meets the box round the sphere at `x`, `y`, `z` of radius `r`. */
export function meetsAny(x: number, y: number, z: number, r: number, boxes: readonly WorldBox[]): boolean {
  for (let i = 0; i < boxes.length; i += 1) {
    const { min, max } = boxes[i]!;
    if (min[0]! <= x + r && max[0]! >= x - r && min[1]! <= y + r && max[1]! >= y - r && min[2]! <= z + r && max[2]! >= z - r) return true;
  }
  return false;
}

/** What a {@link SphereList} holds. */
export interface Listed {
  readonly sphere: THREE.Sphere;
  /** Its place in the list (-1: it is in none). */
  listedAt: number;
}

export class SphereList<T extends Listed> {
  /** What is in the list, by its place. (One that leaves gives its place to the last.) */
  readonly all: T[] = [];
  private spheres = new Float64Array(64 * SPHERE_NUMBERS);

  /** `one` is in the list from now on, its sphere as it is now. */
  put(one: T): void {
    if (one.listedAt < 0) {
      one.listedAt = this.all.push(one) - 1;
      if (this.all.length * SPHERE_NUMBERS > this.spheres.length) {
        const more = new Float64Array(this.spheres.length * 2);
        more.set(this.spheres);
        this.spheres = more;
      }
    }
    const { center, radius } = one.sphere;
    const o = one.listedAt * SPHERE_NUMBERS;
    this.spheres[o] = center.x;
    this.spheres[o + 1] = center.y;
    this.spheres[o + 2] = center.z;
    this.spheres[o + 3] = radius;
  }

  drop(one: T): void {
    const at = one.listedAt;
    if (at < 0) return;
    const last = this.all.pop()!;
    if (last !== one) {
      this.all[at] = last;
      this.spheres.copyWithin(at * SPHERE_NUMBERS, last.listedAt * SPHERE_NUMBERS, (last.listedAt + 1) * SPHERE_NUMBERS);
      last.listedAt = at;
    }
    one.listedAt = -1;
  }

  /** Those `view` sees any of in its picture `i` ({@link CullView.sideOf}), each with how far its nearest point lies from the eye. */
  inView(view: CullView, i: number, take: (one: T, away: number) => void): void {
    const { all, spheres } = this;
    const { planes, eyes, guardM, guardRad } = view;
    const ex = eyes[i * EYE]!, ey = eyes[i * EYE + 1]!, ez = eyes[i * EYE + 2]!;
    const first = i * PLANES, end = first + PLANES;
    each: for (let k = 0, o = 0; k < all.length; k += 1, o += SPHERE_NUMBERS) {
      const x = spheres[o]!, y = spheres[o + 1]!, z = spheres[o + 2]!, r = spheres[o + 3]!;
      const dx = x - ex, dy = y - ey, dz = z - ez;
      const away = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const out = -(r + guardM + guardRad * away);
      for (let p = first; p < end; p += 4) if (planes[p]! * x + planes[p + 1]! * y + planes[p + 2]! * z + planes[p + 3]! < out) continue each;
      take(all[k]!, away - r);
    }
  }

  /** Those that may lie in one of `boxes` ({@link meetsAny}). */
  near(boxes: readonly WorldBox[], take: (one: T) => void): void {
    const { all, spheres } = this;
    for (let k = 0, o = 0; k < all.length; k += 1, o += SPHERE_NUMBERS) {
      if (meetsAny(spheres[o]!, spheres[o + 1]!, spheres[o + 2]!, spheres[o + 3]!, boxes)) take(all[k]!);
    }
  }
}
