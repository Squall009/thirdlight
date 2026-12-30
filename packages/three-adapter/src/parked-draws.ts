/**
 * The listed drawables of a scene that a batch draws: they are out of the scene's children, and still what a ray picks
 * and what a host asks for.
 */
import type * as THREE from 'three';

export class ParkedDraws {
  readonly all = new Set<THREE.Object3D>();
  /** Those of them that are in no list of batches (`batch-members.ts`): who goes along that list looks at these alone beside it. */
  readonly apart = new Set<THREE.Object3D>();

  /** `o` is drawn through a batch from now on (or through another than before). `sideBySide`: that one and its members are in the scene's list of them. */
  add(o: THREE.Object3D, sideBySide: boolean): void {
    this.all.add(o);
    if (sideBySide) this.apart.delete(o);
    else this.apart.add(o);
  }

  has(o: THREE.Object3D): boolean {
    return this.all.has(o);
  }

  /** `o` is drawn on its own again, or gone (false: it was no batch's). */
  delete(o: THREE.Object3D): boolean {
    this.apart.delete(o);
    return this.all.delete(o);
  }
}
