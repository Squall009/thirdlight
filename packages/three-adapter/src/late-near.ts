/**
 * Draws in the order of their distance: near ones first, so that the card need not colour what they cover.
 *
 * It is the large things that count, a wall before the eye and the walls behind it. So an order is put right only where
 * a large thing comes clearly later than a farther one that is large too, and one a little off is left: it saves nearly
 * as much, and recording costs the page.
 */
import type * as THREE from 'three';

/** How far the eye goes before an order is looked at again, and the frames between two packs put in order. */
export const REORDER_MOVED_M = 2;
export const REORDER_FRAMES = 8;
/** What is seen under a smaller angle (its radius by its distance) neither covers nor costs much. */
const LARGE = 0.1;
/** A near thing is late when it comes after one farther by this much, and by this part of the farther one's distance. */
const LATE_M = 2;
const LATE_PART = 0.25;

/** A recorded draw, as far as its place in the order hangs on it. */
export interface Ordered {
  readonly k: { readonly geometry: { readonly id: number } };
  /** Its sphere in the world (x, y, z, r; null: not known). */
  readonly sphere: Float64Array | null;
  readonly wanted: number;
  /** Whether it is left alone while nothing changes (0 and up: `shown` says whether it is in the picture). */
  readonly rest?: number;
  readonly shown?: boolean;
}

/** How far the front of `s` is, about: a long wall's sphere reaches far before its face, so half its radius counts. */
function frontOf(s: Float64Array | null, eye: THREE.Vector3): number {
  if (s === null) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.hypot(s[0]! - eye.x, s[1]! - eye.y, s[2]! - eye.z) - s[3]! / 2);
}

/** Sorts `draws` near first. Those of one geometry stay together, by the nearest: fewer buffers are set. */
export function nearFirst(draws: Ordered[], eye: THREE.Vector3): void {
  const front = new Map<Ordered, number>();
  const nearest = new Map<number, number>();
  for (const d of draws) {
    const f = frontOf(d.sphere, eye);
    front.set(d, f);
    const { id } = d.k.geometry;
    nearest.set(id, Math.min(nearest.get(id) ?? Number.POSITIVE_INFINITY, f));
  }
  // (Infinity less itself is no number.)
  const by = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1);
  draws.sort((a, b) => {
    const [g, h] = [a.k.geometry.id, b.k.geometry.id];
    return g === h ? by(front.get(a)!, front.get(b)!) : by(nearest.get(g)!, nearest.get(h)!) || g - h;
  });
}

/** Whether, of the `draws` in the picture of `frame`, a large one comes clearly after a large one farther away. */
export function comesLate(draws: readonly (Ordered | null)[], eye: THREE.Vector3, frame: number): boolean {
  let farthest = 0;
  for (let i = 0; i < draws.length; i += 1) {
    const d = draws[i];
    if (d === null || d === undefined || ((d.rest ?? -1) >= 0 ? d.shown !== true : d.wanted !== frame) || d.sphere === null) continue;
    const f = frontOf(d.sphere, eye);
    if (d.sphere[3]! < LARGE * f) continue;
    if (f < farthest - Math.max(LATE_M, LATE_PART * farthest)) return true;
    if (f > farthest) farthest = f;
  }
  return false;
}

/** How far the place of `o` is from the eye of `camera`. */
export function distanceTo(o: THREE.Object3D, camera: THREE.Camera): number {
  const a = o.matrixWorld.elements;
  const b = camera.matrixWorld.elements;
  return Math.hypot(a[12]! - b[12]!, a[13]! - b[13]!, a[14]! - b[14]!);
}
