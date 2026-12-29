/**
 * The nodes that work a value out for every draw though it hangs on less than the object drawn: on the object's world
 * matrix and nothing else, or on the material and the scene it is drawn in and nothing else.
 *
 * What a program is given for an object is worked out by nodes three runs for every draw. Of one named here the value is
 * the same for as long as the object stands where it is, so a draw whose world matrix was compared need not run it to
 * know that (`node-inputs.ts`, `kept-draws.ts`). A value of the material's is asked once for all that wear it.
 */
import type { Object3D } from 'three';
import * as TSLTyped from 'three/tsl';
import { TextureNode } from 'three/webgpu';

import type { N } from './material-graph-types';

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

const readers = new WeakMap<object, (object: Object3D) => number>();

/** A uniform holding the number `read` finds at the object drawn. Whether it is another one is asked of `read` alone, without running the node. */
export function objectNumber(initial: number, type: 'float' | 'int' | 'uint', read: (object: Object3D) => number): N {
  const node: N = (TSLTyped.uniform as unknown as (value: number, type: string) => N)(initial, type).onObjectUpdate(({ object }: { object?: Object3D | null }) => (object ? read(object) : undefined));
  readers.set(node, read);
  return node;
}

/** What finds the number of `node` at the object drawn (undefined: not one of {@link objectNumber}). */
export const readerOf = (node: object): ((object: Object3D) => number) | undefined => readers.get(node);

const ofCopies = new WeakSet<object>();

/** Say that what `node` reads of the object drawn changes only as its copies do, which a draw of copies tells of (`object-news.ts` `TELLS_KEY`); returns it. */
export function readsCopiesOnly<T extends object>(node: T): T {
  ofCopies.add(node);
  return node;
}

/** Whether `node` was said to be ({@link readsCopiesOnly}). */
export const isCopiesNode = (node: object): boolean => ofCopies.has(node);

const ofMaterial = new WeakSet<object>([TSLTyped.materialEnvIntensity, TSLTyped.materialEnvRotation]);

/** Say that `node` reads nothing of the object drawn but its material (in a shadow pass: what stands for it, or the one worn); returns it. */
export function readsMaterialOnly<T extends object>(node: T): T {
  ofMaterial.add(node);
  return node;
}

/** How a texture lies, which three works out for every object: it hangs on the texture alone, and that on the material. (The textures an object's own nodes set are tables read texel by texel, which lie no way.) */
const texture = TextureNode.prototype as unknown as { _getMatrixUniform?(this: object): object };
const { _getMatrixUniform: matrixOf } = texture;
if (matrixOf !== undefined) texture._getMatrixUniform = function matrixOfMaterial(this: object): object {
  return readsMaterialOnly(matrixOf.call(this));
};

/** Whether `node` reads nothing but the material and the scene of a draw. */
export const isMaterialNode = (node: object): boolean => ofMaterial.has(node);
