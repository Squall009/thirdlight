/**
 * What a caster looks like to whoever keeps a drawing of its shadow, as a number: another number, another shadow.
 * The numbers of many go into one sum, which says whether any of them is not what it was.
 */
import type * as THREE from 'three';

import { objectLightLayers } from './light-layers';
import { LOD_OWNER_KEY } from './lod-switch';

/** Since when a caster that is not marked static stands where it is (0: it moves). */
export type StandsSince = (o: THREE.Object3D) => number;
/** Nobody knows of any: only what is marked static stands. */
export const NONE_STANDS: StandsSince = () => 0;

/** What a caster is told apart by: the thing it is a level of detail of, else itself. */
export const thingOf = (o: THREE.Object3D): THREE.Object3D => (o.userData[LOD_OWNER_KEY] as THREE.Object3D | undefined) ?? o;

/** An odd factor that spreads small numbers over 32 bits (the golden ratio's). */
const SPREAD = 0x9e3779b1;

/** An object and a number that goes with it, as a number whose sum over a set does not depend on its order. */
function spread(id: number, worn: number): number {
  const n = Math.imul(id ^ Math.imul(worn, SPREAD), SPREAD);
  return n ^ (n >>> 15);
}

/** A caster, what it wears, its light layers and since when it stands. */
export function lookOf(o: THREE.Object3D, since: number): number {
  const { material } = o as THREE.Mesh;
  let worn = Math.imul(since, 31) + objectLightLayers(o);
  if (Array.isArray(material)) for (const m of material) worn = Math.imul(worn, 31) + m.id * 97 + m.version;
  else worn = Math.imul(worn, 31) + material.id * 97 + material.version;
  return spread(o.id, worn);
}

/** The same of a caster by the `thing` it is of: one number, whichever level of detail of that is drawn. */
export function thingLook(o: THREE.Object3D, thing: THREE.Object3D, since: number): number {
  return thing === o ? lookOf(o, since) : spread(thing.id, Math.imul(since, 31) + objectLightLayers(o));
}
