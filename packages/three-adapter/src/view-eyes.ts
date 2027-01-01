/**
 * The eyes a frame is seen from, as programs read them.
 *
 * The pictures of a split screen are drawn from one scene, and what is drawn for one is mostly drawn for the others. So
 * what goes by how far away it is (a copy's level of detail, where it thins out and ends, whether the wind still moves
 * it) goes by the eye nearest to it, and by the same one in every pass: a shadow has the shape of what casts it, and
 * what the page listed for the draws is what they find.
 *
 * With one picture that is a comparison with the count, and the eye itself.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { EYE, MOST_VIEWS } from './view-cull';

const TSL: N = TSLTyped;

/** The places of a frame's eyes, {@link EYE} numbers each. */
export interface EyeList {
  readonly eyes: ArrayLike<number>;
  readonly count: number;
}

/** A picture of a frame as what goes by its size reads it: the camera it is seen through, and how many lines it has. */
export interface ViewLens<C extends THREE.Camera = THREE.Camera> {
  readonly camera: C;
  readonly lines: number;
}

/** One eye. */
export function eyeAt(x: number, y: number, z: number): EyeList {
  return { eyes: [x, y, z], count: 1 };
}

/** How far a place is from the nearest of the eyes, squared. */
export function nearestSq({ eyes, count }: EyeList, x: number, y: number, z: number): number {
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count * EYE; i += EYE) {
    const [dx, dy, dz] = [eyes[i]! - x, eyes[i + 1]! - y, eyes[i + 2]! - z];
    least = Math.min(least, dx * dx + dy * dy + dz * dz);
  }
  return least;
}

/** How far a place is across the ground from the nearest of the eyes. */
export function nearestAcross({ eyes, count }: EyeList, x: number, z: number): number {
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count * EYE; i += EYE) {
    const [dx, dz] = [eyes[i]! - x, eyes[i + 2]! - z];
    least = Math.min(least, dx * dx + dz * dz);
  }
  return Math.sqrt(least);
}

/**
 * Whether the eyes are where they were when they were kept here last, none farther than `within` across the ground from
 * its place then.
 */
export class KeptEyes implements EyeList {
  readonly eyes = new Float64Array(MOST_VIEWS * EYE);
  count = 0;

  keep({ eyes, count }: EyeList): void {
    this.count = count;
    for (let i = 0; i < count * EYE; i += 1) this.eyes[i] = eyes[i]!;
  }

  /** (No eye was kept, or another number of them: they are not.) */
  hold({ eyes, count }: EyeList, within: number): boolean {
    if (count !== this.count || count === 0) return false;
    for (let i = 0; i < count * EYE; i += EYE) {
      const [dx, dz] = [eyes[i]! - this.eyes[i]!, eyes[i + 2]! - this.eyes[i + 2]!];
      if (dx * dx + dz * dz > within * within) return false;
    }
    return true;
  }

  forget(): void {
    this.count = 0;
  }
}

/** The eyes in the world (`vec3`), or across the ground of a frame of their own (`vec2`). */
export class EyeNodes {
  /** The first eye; the others, `more` of them. */
  readonly first: N;
  readonly others: N;
  readonly more: N;

  constructor(private readonly flat = false) {
    const place = (): THREE.Vector2 | THREE.Vector3 => (flat ? new THREE.Vector2() : new THREE.Vector3());
    this.first = TSL.uniform(place());
    this.others = TSL.uniformArray(Array.from({ length: MOST_VIEWS - 1 }, place), flat ? 'vec2' : 'vec3');
    this.more = TSL.uniform(0, 'int');
  }

  /** Read by every program of a pass alike: sent once a pass, whatever number of draws reads them. */
  shared(): this {
    for (const n of [this.first, this.others, this.more]) n.setGroup(TSL.renderGroup);
    return this;
  }

  /** The eyes of this frame. */
  set({ eyes, count }: EyeList): void {
    this.setFrom(eyes, count);
  }

  /** The eyes of this frame without allocating a wrapper object; skips redundant single-eye writes. */
  setFrom(eyes: ArrayLike<number>, count: number): void {
    if (count === 1 && this.more.value === 0) {
      const x = eyes[0]!;
      const y = eyes[1]!;
      const z = eyes[2]!;
      if (this.flat) {
        const v = this.first.value as THREE.Vector2;
        if (v.x === x && v.y === z) return;
        v.set(x, z);
        return;
      }
      const v = this.first.value as THREE.Vector3;
      if (v.x === x && v.y === y && v.z === z) return;
      v.set(x, y, z);
      return;
    }
    this.count(count);
    for (let i = 0; i < Math.max(1, count); i += 1) this.put(i, eyes[i * EYE]!, eyes[i * EYE + 1]!, eyes[i * EYE + 2]!);
  }

  count(n: number): void {
    this.more.value = Math.max(0, n - 1);
  }

  /** The eye number `i` stands here (`vec2`: at x and z). */
  put(i: number, x: number, y: number, z: number): void {
    const at = i === 0 ? this.first.value : this.others.array[i - 1];
    if (this.flat) (at as THREE.Vector2).set(x, z);
    else (at as THREE.Vector3).set(x, y, z);
  }

  /** The eye nearest to `p` (in a `Fn`). */
  nearest(p: N): N {
    const eye = (this.flat ? TSL.vec2(this.first) : TSL.vec3(this.first)).toVar();
    TSL.If(this.more.greaterThan(0), () => {
      const squared = (to: N): N => TSL.dot(to.sub(p), to.sub(p));
      const least = squared(eye).toVar();
      TSL.Loop({ start: TSL.int(0), end: this.more, type: 'int', condition: '<', name: 'eyeOf' }, ({ eyeOf }: { eyeOf: N }) => {
        const other = this.others.element(eyeOf).toVar();
        const far = squared(other).toVar();
        TSL.If(far.lessThan(least), () => {
          least.assign(far);
          eye.assign(other);
        });
      });
    });
    return eye;
  }
}
