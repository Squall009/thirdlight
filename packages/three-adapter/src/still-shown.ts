/**
 * What was in the scene when its program was asked for and is in none by its turn: a gun put away, a model swapped for
 * another. An object that goes gets its file's own materials back as its scene's are let go of, so a compile of it then
 * would make programs that nothing ever draws. What was in no scene when it was asked for (a draw made only for its
 * program) is built as it is.
 */
import type * as THREE from 'three';

function inScene(o: THREE.Object3D): boolean {
  let top: THREE.Object3D = o;
  while (top.parent) top = top.parent;
  return (top as THREE.Scene).isScene === true;
}

export class StillShown {
  /** By group: those of its objects that were in a scene when it was handed over. */
  private readonly placed = new WeakMap<readonly THREE.Object3D[], ReadonlySet<THREE.Object3D>>();

  handed(group: readonly THREE.Object3D[]): void {
    this.placed.set(group, new Set(group.filter(inScene)));
  }

  /** What of the group is still to be built: the group itself where nothing of it went. */
  of(group: readonly THREE.Object3D[]): readonly THREE.Object3D[] {
    const placed = this.placed.get(group);
    if (placed === undefined || placed.size === 0) return group;
    const left = group.filter((o) => !placed.has(o) || inScene(o));
    return left.length === group.length ? group : left;
  }
}
