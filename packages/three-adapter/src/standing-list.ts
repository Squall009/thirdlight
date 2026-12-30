/**
 * What only stands for now in a shadow map that is kept: what each wore when it was drawn into it, and the sphere it
 * lay within, side by side.
 *
 * A town has thousands of them, and every part of the map that is drawn again asks all of them whether they lie in it:
 * the sphere says of nearly each that it does not. One that goes leaves its place empty until the looks at them
 * ({@link StandingList.lookAt}) have come round: they go on where they were, and miss none.
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three';

const SPHERE = 4;
const FIRST_PLACES = 256;

export class StandingList {
  private readonly of: (THREE.Object3D | null)[] = [];
  private readonly worn: unknown[] = [];
  private readonly looks: number[] = [];
  private spheres = new Float64Array(FIRST_PLACES * SPHERE);
  private places = new Map<THREE.Object3D, number>();
  private next = 0;
  private readonly sphere = new THREE.Sphere();

  get size(): number {
    return this.places.size;
  }

  has(o: THREE.Object3D): boolean {
    return this.places.has(o);
  }

  clear(): void {
    this.places = emptied(this.places);
    this.of.length = this.worn.length = this.looks.length = this.next = 0;
  }

  /** `o` was drawn in `material`, which looked so, and lies within `at` (null: nobody knows where). Returns whether it was here. */
  put(o: THREE.Object3D, material: unknown, look: number, at: THREE.Sphere | null): boolean {
    const known = this.places.get(o);
    const i = known ?? this.of.length;
    if (known === undefined) this.places.set(o, i);
    if ((i + 1) * SPHERE > this.spheres.length) {
      const more = new Float64Array(this.spheres.length * 2);
      more.set(this.spheres);
      this.spheres = more;
    }
    this.of[i] = o;
    this.worn[i] = material;
    this.looks[i] = look;
    const { spheres } = this;
    spheres[i * SPHERE] = at?.center.x ?? 0;
    spheres[i * SPHERE + 1] = at?.center.y ?? 0;
    spheres[i * SPHERE + 2] = at?.center.z ?? 0;
    spheres[i * SPHERE + 3] = at?.radius ?? Number.POSITIVE_INFINITY;
    return known !== undefined;
  }

  /** The sphere `o` was drawn within, until another is asked for (null: it is not here). */
  sphereOf(o: THREE.Object3D): THREE.Sphere | null {
    const i = this.places.get(o);
    return i === undefined ? null : this.sphereIn(i);
  }

  take(o: THREE.Object3D): void {
    const i = this.places.get(o);
    if (i !== undefined) this.empty(i, o);
  }

  /** Visit each with the sphere it was drawn within, which is another's afterwards. */
  forEach(fn: (o: THREE.Object3D, at: THREE.Sphere) => void): void {
    for (let i = 0; i < this.of.length; i += 1) {
      const o = this.of[i];
      if (o !== null) fn(o!, this.sphereIn(i));
    }
  }

  /** Those of which `gone` says so are not here any more, and `went` is told; it is asked of none whose sphere `near` rules out. */
  takeThose(gone: (o: THREE.Object3D) => boolean, near: ((at: THREE.Sphere) => boolean) | null, went: (o: THREE.Object3D) => void): void {
    for (let i = 0; i < this.of.length; i += 1) {
      const o = this.of[i];
      if (o === null || (near !== null && !near(this.sphereIn(i))) || !gone(o!)) continue;
      this.empty(i, o!);
      went(o!);
    }
  }

  /** The next `n` of them, with what they were drawn in, up to the last; then they are begun again. */
  lookAt(n: number, see: (o: THREE.Object3D, material: unknown, look: number) => void): void {
    for (let left = n; left > 0; ) {
      const i = this.next;
      if (i >= this.of.length) {
        this.next = 0;
        this.close();
        return;
      }
      this.next += 1;
      const o = this.of[i];
      if (o === null) continue;
      left -= 1;
      see(o!, this.worn[i], this.looks[i]!);
    }
  }

  private empty(i: number, o: THREE.Object3D): void {
    this.places.delete(o);
    this.of[i] = this.worn[i] = null;
  }

  /** The empty places are filled, by those after them. */
  private close(): void {
    const { of, worn, looks, spheres, places } = this;
    if (places.size === of.length) return;
    let n = 0;
    for (let i = 0; i < of.length; i += 1) {
      const o = of[i];
      if (o === null) continue;
      if (n !== i) {
        of[n] = o!;
        worn[n] = worn[i];
        looks[n] = looks[i]!;
        spheres.copyWithin(n * SPHERE, i * SPHERE, (i + 1) * SPHERE);
        places.set(o!, n);
      }
      n += 1;
    }
    of.length = worn.length = looks.length = n;
  }

  private sphereIn(i: number): THREE.Sphere {
    const { spheres, sphere } = this;
    sphere.center.set(spheres[i * SPHERE]!, spheres[i * SPHERE + 1]!, spheres[i * SPHERE + 2]!);
    sphere.radius = spheres[i * SPHERE + 3]!;
    return sphere;
  }
}
