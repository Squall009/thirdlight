/**
 * Draws the view makes nothing of, though they are in the scene and shown: a set of copies has a draw for each mesh of each level of
 * detail, and one that casts is shown for as long as a shadow map may need it. While no copy in the view can be at its
 * level, the view's draw of it would be one of no copies. Its owner says so here and the view's lists leave it out;
 * every other camera sees it as before.
 */
import type * as THREE from 'three';

type MayBeUnseen = THREE.Object3D & { tlUnseen?: boolean };

/** Say whether the view draws nothing of `o` now. */
export function setUnseen(o: THREE.Object3D, unseen: boolean): void {
  if (unseen || (o as MayBeUnseen).tlUnseen !== undefined) (o as MayBeUnseen).tlUnseen = unseen;
}

/** Whether the view draws nothing of `o` now, by what its owner said. */
export function isUnseen(o: THREE.Object3D): boolean {
  return (o as MayBeUnseen).tlUnseen === true;
}
