/**
 * Whoever moves an object says so, for those who keep a record of it.
 *
 * Where an object is, is sixteen numbers, and a full level has thousands of objects that never move: comparing them all
 * at every picture costs more than all that is done for those that did. They are written in one place, the render
 * graph's, which tells with {@link stirred}.
 */
import type * as THREE from 'three';

/** Whoever keeps a record of objects. */
export interface ObjectReader {
  /** `o` is not what it was, or not where. */
  stirred(o: THREE.Object3D): void;
}

const readers = new WeakMap<THREE.Object3D, ObjectReader>();

/** `reader` hears of `o` from now on (null: nobody does). False: somebody else does. */
export function hearObject(o: THREE.Object3D, reader: ObjectReader | null): boolean {
  if (reader === null) {
    readers.delete(o);
    return true;
  }
  const other = readers.get(o);
  if (other !== undefined && other !== reader) return false;
  readers.set(o, reader);
  return true;
}

/** `o` was placed elsewhere, or something it is drawn with has ended. */
export function stirred(o: THREE.Object3D): void {
  readers.get(o)?.stirred(o);
}
