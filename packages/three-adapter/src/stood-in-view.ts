/**
 * What stands in a kept shadow view though nobody marked it static, thing by thing.
 *
 * Things come to rest one after another: the pieces of what broke, a door that has swung, a barrel that was pushed. A
 * view that keeps the shadows of what stands takes each of them in. It holds a street of others that are as they were,
 * so what is new is drawn over it, and where one stands no more, only that place is drawn again (`shadow-patch.ts`).
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three';

import { planesOf, sphereOutside } from './pass-casters';
import type { PassDrawList } from './pass-draw-list';
import { castsWithin } from './shadow-casters';
import type { ViewPatch } from './shadow-patch';

/** A thing as the view was drawn with it. */
interface Stood {
  /** Since when it stands and what it wears, as one number ({@link PassDrawList.eachUnmarked}). */
  as: number;
  /** The sphere it is within (infinite: not known). */
  readonly at: THREE.Sphere;
  /** The comparison that last found it there. */
  turn: number;
}

/** What came to stand in a view since it was drawn. */
export class CameToStand {
  things = new Set<THREE.Object3D>();
  /** What three is handed for them: a batch for its members. */
  readonly draws: THREE.Object3D[] = [];
  /** Whether the view sees any of them. */
  seen = false;

  clear(): void {
    this.things = emptied(this.things);
    this.draws.length = 0;
    this.seen = false;
  }
}

const PLANE_NUMBERS = 24;
const _planes = new Float64Array(PLANE_NUMBERS);
const _sphere = new THREE.Sphere();
const _min = new THREE.Vector3();
const _max = new THREE.Vector3();

/** Whether what lies within `s` can be seen between {@link _planes}. */
const seenAt = ({ center: { x, y, z }, radius }: THREE.Sphere): boolean => !Number.isFinite(radius) || !sphereOutside(_planes, x, y, z, radius);

/** `at` holds what `o` casts as well. */
function reachTo(at: THREE.Sphere, o: THREE.Object3D): void {
  const s = castsWithin(o, _sphere);
  if (s === null) at.radius = Number.POSITIVE_INFINITY;
  else if (at.radius < 0) at.copy(s);
  else if (Number.isFinite(at.radius)) at.union(s);
}

export class StoodInView {
  private things = new Map<THREE.Object3D, Stood>();
  private turn = 0;

  /** The view is drawn with all that `list` has standing within `reach`. */
  take(list: PassDrawList, reach: THREE.Sphere): void {
    this.clear();
    list.eachUnmarked(reach, (thing, as, o) => {
      const known = this.things.get(thing);
      if (known !== undefined) reachTo(known.at, o);
      else this.add(thing, as, o);
    });
  }

  /**
   * What `list` has standing within `reach` by now, against what the view (`camera`'s) was drawn with: what is new goes
   * into `came`, the places of those that are gone, or are otherwise, into `changed`. The view is drawn so from here on.
   */
  compare(list: PassDrawList, reach: THREE.Sphere, camera: THREE.PerspectiveCamera, came: CameToStand, changed: ViewPatch): void {
    _planes.set(planesOf(camera));
    this.turn += 1;
    list.eachUnmarked(reach, (thing, as, o, draw) => {
      const known = this.things.get(thing);
      if (known !== undefined && came.things.has(thing)) reachTo(known.at, o);
      else if (known?.as === as) {
        known.turn = this.turn;
        return;
      } else {
        if (known !== undefined) gone(known, camera, changed);
        this.add(thing, as, o);
        came.things.add(thing);
      }
      if (!came.draws.includes(draw)) came.draws.push(draw);
    });
    for (const thing of came.things) came.seen ||= seenAt(this.things.get(thing)!.at);
    for (const [thing, known] of this.things) {
      if (known.turn === this.turn) continue;
      gone(known, camera, changed);
      this.things.delete(thing);
    }
  }

  clear(): void {
    this.things = emptied(this.things);
  }

  private add(thing: THREE.Object3D, as: number, o: THREE.Object3D): void {
    const at = new THREE.Sphere();
    reachTo(at, o);
    this.things.set(thing, { as, at, turn: this.turn });
  }
}

/** One is not in the view any more as it was drawn: its place goes into `changed`. */
function gone({ at }: Stood, camera: THREE.PerspectiveCamera, changed: ViewPatch): void {
  if (!seenAt(at)) return;
  if (!Number.isFinite(at.radius)) {
    changed.addAll();
    return;
  }
  changed.add(camera, _min.copy(at.center).subScalar(at.radius), _max.copy(at.center).addScalar(at.radius));
}
