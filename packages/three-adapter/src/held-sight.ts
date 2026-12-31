/**
 * How the objects held in the view are seen: which drawn objects they are,
 * and how much wider each is drawn than the view would draw it (its own field
 * of view). Whoever places, draws, culls or measures one asks here.
 *
 * Kept beside the objects, not on them: three copies an object's `userData`
 * as text, and a camera is none.
 */
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';

const TSL: N = TSLTyped;

export interface HeldSight {
  /** The camera of the view it is held in: another camera (a light's shadow) draws it as any object. */
  camera: THREE.Camera | null;
  /** How far across the screen its places are drawn for each one the view would give them (1: the view's own field of view), now and on the last frame. */
  across: number;
  acrossWas: number;
}

const sights = new WeakMap<THREE.Object3D, HeldSight>();
/** Objects held now, on the page: with none, a draw costs no lookup. */
let held = 0;

/** How `o` (an entity's node, or a mesh under it) is seen while it is held in the view (undefined: it is not). */
export function heldSightOf(o: THREE.Object3D): HeldSight | undefined {
  return held === 0 ? undefined : sights.get(o);
}

/** Hold `o` by `sight` (null: let it go); true when that changed whether it is held. */
export function setHeldSight(o: THREE.Object3D, sight: HeldSight | null): boolean {
  const was = sights.get(o) ?? null;
  if (was === sight) return false;
  if (sight !== null) sights.set(o, sight);
  else sights.delete(o);
  if (was !== null && sight !== null) return false;
  held += sight !== null ? 1 : -1;
  return true;
}

/** Bring a place in the world on `o` to where it shows on the screen (itself, unless `o` is held with a field of view of its own): what is drawn there by the world's rules meets the object. */
export function toSeenPlace(o: THREE.Object3D, place: THREE.Vector3): THREE.Vector3 {
  const s = heldSightOf(o);
  if (s === undefined || s.camera === null || s.across === 1) return place;
  place.applyMatrix4(s.camera.matrixWorldInverse);
  place.x *= s.across;
  place.y *= s.across;
  return place.applyMatrix4(s.camera.matrixWorld);
}

const acrossOf = (pick: (s: HeldSight) => number): N => TSL.uniform(1).onObjectUpdate(({ object }: { object: THREE.Object3D }) => {
  const s = heldSightOf(object);
  return s === undefined ? 1 : pick(s);
});

/** {@link HeldSight.across} of the object drawn, now and on the last frame. */
export const heldAcross: N = acrossOf((s) => s.across);
export const heldAcrossWas: N = acrossOf((s) => s.acrossWas);

/** `material[HELD_DRAW]`: the material of an object drawn as held in the view (a variant's own mark: held-draws.ts). */
export const HELD_DRAW = '_tlHeld';

/** Whether a material is drawn, or a build made, for an object held in the view. */
export const isHeldDraw = (material: unknown): boolean => (material as Record<string, unknown> | null | undefined)?.[HELD_DRAW] === true;
