/**
 * The nodes that work a value out from the drawn object's world matrix and from nothing else.
 *
 * What a program is given for an object is worked out by nodes three runs for every draw. Of one named here the value is
 * the same for as long as the object stands where it is, so a draw whose world matrix was compared need not run it to
 * know that (`node-inputs.ts`, `kept-draws.ts`).
 */
import * as TSLTyped from 'three/tsl';

const ofPlace = new WeakSet<object>([TSLTyped.modelNormalMatrix, TSLTyped.modelWorldMatrixInverse]);

/** Say that `node` reads nothing of the object drawn but its world matrix; returns it. */
export function readsPlaceOnly<T extends object>(node: T): T {
  ofPlace.add(node);
  return node;
}

/** The parts of an object's place three's own node of it works out from the world matrix alone (`viewPosition` hangs on the camera too). */
const PLACES: readonly (string | undefined)[] = ['worldMatrix', 'position', 'scale', 'direction'];

/** Whether `node` reads nothing of the object drawn but its world matrix. */
export function isPlaceNode(node: { readonly type?: string; readonly scope?: string }): boolean {
  return ofPlace.has(node) || (node.type === 'ModelNode' && PLACES.includes(node.scope));
}
