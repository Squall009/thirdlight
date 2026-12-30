/**
 * Taking a child out of a parent of thousands.
 *
 * three's own way moves every later child up by one. Whoever goes through the children and knows each by its place
 * (`flat-scene.ts`, `resting-draws.ts`) then finds another at nearly every place, and looks at all of them anew. The
 * order of a scene's children says nothing (three puts what it draws in an order of its own), so the last one takes the
 * place that is free.
 */
import type * as THREE from 'three';

/** Take `o` out of its parent, if it has one: the last of the children comes where it was. */
export function takeOut(o: THREE.Object3D): void {
  const { parent } = o;
  if (parent === null) return;
  const { children } = parent;
  const i = children.indexOf(o);
  const last = children.length - 1;
  if (i >= 0 && i < last) {
    children[i] = children[last]!;
    children[last] = o;
  }
  parent.remove(o);
}
