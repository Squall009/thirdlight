/**
 * What the projected decals' frame looks for (`decal-projectors.ts`): which of the level's decals are somewhere else
 * now, which of them can be seen from where the frame's eyes are, and whether an image of a material they wear arrived
 * or changed.
 *
 * A level may have thousands of them, all over its ground and walls, and next to nothing of that is news. One is looked
 * at in every frame from when it said that it moved until it has been at rest for a while; what moves without a word is
 * found by going over all of them, a share a frame. Those that fade out with the distance count only while an eye is
 * near enough to see them, asked anew once an eye came a few steps on: how many a map has costs neither its receivers
 * nor its index.
 */
import type * as THREE from 'three/webgpu';
import { frameTurns, RESTLESS_FRAMES } from '@thirdlight/shared';

import { eyesMoved, type EyePlaces } from './eye-places';
import { decalSourceOf, type DecalSource } from './material-library';

/** How many of the level's decals that said nothing are looked at in a frame at most. */
const LOOKED_AT_MOST = 256;
/** How far (m) an eye goes before it is asked again what can be seen from it. */
const EYES_ON_M = 4;
/**
 * A decal is taken in this far (m) before anything of it can be seen, so further than an eye goes unasked; and let go
 * of only at the second, so that walking to and fro takes none in and out.
 */
const NEAR_M = 8;
const LEFT_M = 24;
/** Of each decal: where it is, how far it can be seen from there (m). */
const SPHERE = 4;

/** What is looked at of a decal. */
export interface LookedAtDecal {
  readonly node: THREE.Object3D;
  readonly material: THREE.Material | null;
  readonly decal: { readonly size: readonly number[]; readonly fadeDistance?: number };
  /** The world matrix the table holds. */
  readonly seen: Float64Array;
}

/** One of the level's. */
export interface LevelDecal extends LookedAtDecal {
  /** In how many frames more its place is looked at in every one (0: in its turn). */
  restless: number;
  /** Its place among them (−1: it is none of them). */
  at: number;
  /** Whether an eye is near enough for anything of it to be seen. */
  near: boolean;
}

/** Whether `e` is somewhere else than the table has it; from now on it is there. */
export function elsewhere(e: LookedAtDecal): boolean {
  const w = e.node.matrixWorld.elements;
  for (let k = 0; k < 16; k += 1) {
    if (e.seen[k] === w[k]) continue;
    e.seen.set(w);
    return true;
  }
  return false;
}

/** The level's decals: who of them moved, and who of them is near. */
export class LevelDecals<E extends LevelDecal> {
  private readonly all: E[] = [];
  private spheres = new Float64Array(64 * SPHERE);
  /** Those looked at in every frame. */
  private readonly restless = new Set<E>();
  /** The share of all of them whose turn it is. */
  private share = 0;
  /** Where the eyes were when all were last asked whether they are near (null: not since one came). */
  private asked: number[] | null = null;

  /** One came, or it is another decal now: where it stands is seen in the next frame. */
  put(e: E): void {
    if (e.at < 0) {
      e.at = this.all.push(e) - 1;
      if (this.spheres.length < this.all.length * SPHERE) {
        const grown = new Float64Array(this.spheres.length * 2);
        grown.set(this.spheres);
        this.spheres = grown;
      }
    }
    e.seen.fill(NaN);
    this.stir(e);
  }

  remove(e: E): void {
    const { at } = e;
    if (at < 0) return;
    this.restless.delete(e);
    e.at = -1;
    const last = this.all.pop()!;
    if (last === e) return;
    this.all[at] = last;
    this.spheres.copyWithin(at * SPHERE, last.at * SPHERE, (last.at + 1) * SPHERE);
    last.at = at;
  }

  /** It said that it moved. */
  stir(e: E): void {
    e.restless = RESTLESS_FRAMES;
    this.restless.add(e);
  }

  /** Add to `changed` those that are somewhere else than they were, and those an eye came near to or left behind. */
  look(eyes: EyePlaces | undefined, changed: Set<E>): void {
    for (const e of this.restless) {
      e.restless -= 1;
      this.lookAt(e, eyes, changed);
      if (e.restless <= 0) this.restless.delete(e);
    }
    const { all } = this;
    // Each once in a turn, or in as many frames more as it takes to look at no more than so many in one.
    const shares = Math.max(frameTurns.of, Math.ceil(all.length / LOOKED_AT_MOST));
    this.share = (this.share + 1) % shares;
    const to = Math.floor((all.length * (this.share + 1)) / shares);
    for (let i = Math.floor((all.length * this.share) / shares); i < to; i += 1) if (all[i]!.restless === 0) this.lookAt(all[i]!, eyes, changed);
    if (eyes === undefined || (this.asked !== null && eyesMoved(eyes, this.asked) < EYES_ON_M)) return;
    this.asked = Array.from(eyes);
    for (const e of all) this.ask(e, eyes, changed);
  }

  private lookAt(e: E, eyes: EyePlaces | undefined, changed: Set<E>): void {
    // Before the draw updates the scene's matrices: a decal moved this frame is indexed where it is drawn.
    e.node.updateWorldMatrix(true, false);
    if (!elsewhere(e)) return;
    this.stir(e);
    changed.add(e);
    const { size, fadeDistance } = e.decal;
    const w = e.seen;
    let half = 0;
    for (let a = 0; a < 3; a += 1) half += (Math.abs(size[a] ?? 1) * Math.hypot(w[a * 4]!, w[a * 4 + 1]!, w[a * 4 + 2]!)) / 2;
    const o = e.at * SPHERE;
    this.spheres[o] = w[12]!;
    this.spheres[o + 1] = w[13]!;
    this.spheres[o + 2] = w[14]!;
    this.spheres[o + 3] = fadeDistance !== undefined && fadeDistance > 0 ? fadeDistance + half : Infinity;
    this.ask(e, eyes, changed);
  }

  /** Whether an eye is near `e` now (without eyes: as if one was). */
  private ask(e: E, eyes: EyePlaces | undefined, changed: Set<E>): void {
    const o = e.at * SPHERE;
    const { spheres } = this;
    const far = spheres[o + 3]! + (e.near ? LEFT_M : NEAR_M);
    let near = eyes === undefined || far === Infinity;
    for (let i = 0; !near && i < eyes!.length; i += 3) {
      const [x, y, z] = [eyes![i]! - spheres[o]!, eyes![i + 1]! - spheres[o + 1]!, eyes![i + 2]! - spheres[o + 2]!];
      near = x * x + y * y + z * z < far * far;
    }
    if (near === e.near) return;
    e.near = near;
    changed.add(e);
  }
}

/** Keep `now` as the `k`-th of what was seen: whether it was another. */
function other(was: unknown[], k: number, now: unknown): boolean {
  if (was[k] === now) return false;
  was[k] = now;
  return true;
}

/** Keep in `was` what a decal's source looks like (its images arriving or changing change it): whether it looked otherwise. */
function looksOther(was: unknown[], s: DecalSource | null): boolean {
  let differs = other(was, 0, s);
  if (s === null) return differs;
  const { images, place } = s;
  let k = 1;
  for (const image of [images.albedo, images.normal, images.orm, images.emissive]) {
    differs = other(was, k++, image?.texture) || differs;
    differs = other(was, k++, image?.layer) || differs;
  }
  for (const v of place.rect) differs = other(was, k++, v) || differs;
  differs = other(was, k++, images.albedoComing) || differs;
  differs = other(was, k++, place.mip) || differs;
  return other(was, k, place.size[0]) || differs;
}

/** A material decals wear: who does, what it is read from, and what that looked like when it was last asked. */
interface Worn<E> {
  readonly by: Set<E>;
  source: DecalSource | null;
  readonly look: unknown[];
}

/** The few materials the decals wear. */
export class WornMaterials<E extends LookedAtDecal> {
  private readonly worn = new Map<THREE.Material, Worn<E>>();

  /** `e` wears its material from now on. */
  put(e: E): void {
    if (e.material === null) return;
    let w = this.worn.get(e.material);
    if (w === undefined) {
      this.worn.set(e.material, (w = { by: new Set(), source: decalSourceOf(e.material), look: [] }));
      looksOther(w.look, w.source);
    }
    w.by.add(e);
  }

  /** `e` no longer wears its material: the source nobody reads any more, if it was the last that did. */
  take(e: E): DecalSource | null {
    const w = e.material === null ? undefined : this.worn.get(e.material);
    if (w === undefined || !w.by.delete(e) || w.by.size > 0) return null;
    this.worn.delete(e.material!);
    return w.source;
  }

  /**
   * Add to `changed` those that wear a material whose images arrived or changed since it was last asked (each once in a
   * turn); `gone` hears of the source each of these was read from.
   */
  look(changed: Set<E>, gone: (source: DecalSource) => void): void {
    if (!frameTurns.has(0)) return;
    for (const [material, w] of this.worn) {
      const source = decalSourceOf(material);
      if (!looksOther(w.look, source)) continue;
      if (w.source !== null) gone(w.source);
      w.source = source;
      for (const e of w.by) changed.add(e);
    }
  }
}
