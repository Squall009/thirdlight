/**
 * The part of a kept shadow view in which something changed where it was reported: a rectangle of the view's tile, and
 * the camera that sees that part alone.
 *
 * A wall that is shot at is a few texels of a lamp's view, and the view holds a street of other casters that are as
 * they were. Only the rectangle is wiped and drawn again, by a camera whose picture is that rectangle of the view's:
 * its texels show what the same texels of the whole view would, and what lies outside it is left out as anything out of
 * a camera's view is.
 */
import * as THREE from 'three';

import { pageFlagOn } from '@thirdlight/shared';

import type { TexelRect } from './cached-shadow-shift';
import { pageSearch } from './renderer-factory';

/** The page flag that has a lamp's view drawn again whole after every static change in it (`?lampPatches=off`: a diagnostic comparison). */
export const LAMP_PATCHES_URL_PARAM = 'lampPatches';
let patches: boolean | null = null;
/** Whether the page draws patches (the page's address does not change). */
export const lampPatchesOn = (): boolean => (patches ??= pageFlagOn(pageSearch(), LAMP_PATCHES_URL_PARAM));

/** A patch reaches this many texels further than what changed: its edges fall between texels. */
const ROOM_TEXELS = 2;

/** A box's edges, by its corners (bit 0: x, bit 1: y, bit 2: z). */
const EDGES: readonly (readonly [number, number])[] = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((a) => [1, 2, 4].filter((bit) => (a & bit) === 0).map((bit) => [a, a | bit] as const));

/** The corners of a box as a camera projects them: x, y and w each. */
const _corners = new Float64Array(8 * 3);
const _m = new THREE.Matrix4();

export class ViewPatch {
  /** The rectangle in the view's picture (-1 to 1 each way, y up); `minX` over `maxX`: nothing changed. */
  private minX = Number.POSITIVE_INFINITY;
  private minY = Number.POSITIVE_INFINITY;
  private maxX = Number.NEGATIVE_INFINITY;
  private maxY = Number.NEGATIVE_INFINITY;

  get empty(): boolean {
    return this.minX > this.maxX || this.minY > this.maxY;
  }

  clear(): void {
    this.minX = this.minY = Number.POSITIVE_INFINITY;
    this.maxX = this.maxY = Number.NEGATIVE_INFINITY;
  }

  /** What `other` holds changed too. */
  take(other: ViewPatch): void {
    this.minX = Math.min(this.minX, other.minX);
    this.minY = Math.min(this.minY, other.minY);
    this.maxX = Math.max(this.maxX, other.maxX);
    this.maxY = Math.max(this.maxY, other.maxY);
    other.clear();
  }

  /** Something changed, nobody knows where. */
  addAll(): void {
    this.minX = this.minY = -1;
    this.maxX = this.maxY = 1;
  }

  /** Something changed within the box from `min` to `max` (world), as `camera` sees it. */
  add(camera: THREE.PerspectiveCamera, min: THREE.Vector3, max: THREE.Vector3): void {
    const e = _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    const c = _corners;
    const { near } = camera;
    for (let i = 0; i < 8; i += 1) {
      const x = (i & 1) === 0 ? min.x : max.x;
      const y = (i & 2) === 0 ? min.y : max.y;
      const z = (i & 4) === 0 ? min.z : max.z;
      const w = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
      c[i * 3] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
      c[i * 3 + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
      c[i * 3 + 2] = w;
      if (w >= near) this.reach(c[i * 3]! / w, c[i * 3 + 1]! / w);
    }
    // Where an edge comes through the near plane: what is nearer is not drawn.
    for (const [a, b] of EDGES) {
      const wa = c[a * 3 + 2]!;
      const wb = c[b * 3 + 2]!;
      if (wa >= near === wb >= near) continue;
      const t = (near - wa) / (wb - wa);
      this.reach((c[a * 3]! + t * (c[b * 3]! - c[a * 3]!)) / near, (c[a * 3 + 1]! + t * (c[b * 3 + 1]! - c[a * 3 + 1]!)) / near);
    }
  }

  private reach(x: number, y: number): void {
    this.minX = Math.min(this.minX, x);
    this.minY = Math.min(this.minY, y);
    this.maxX = Math.max(this.maxX, x);
    this.maxY = Math.max(this.maxY, y);
  }

  /** The texels of a tile of `size` it covers, into `out`; false: none. */
  texels(size: number, out: { -readonly [K in keyof TexelRect]: TexelRect[K] }): boolean {
    if (this.empty) return false;
    const at = (v: number): number => ((v + 1) / 2) * size;
    const x0 = Math.max(0, Math.floor(at(this.minX)) - ROOM_TEXELS);
    const x1 = Math.min(size, Math.ceil(at(this.maxX)) + ROOM_TEXELS);
    const y0 = Math.max(0, Math.floor(at(-this.maxY)) - ROOM_TEXELS);
    const y1 = Math.min(size, Math.ceil(at(-this.minY)) + ROOM_TEXELS);
    out.x = x0;
    out.y = y0;
    out.width = x1 - x0;
    out.height = y1 - y0;
    return x1 > x0 && y1 > y0;
  }
}

/** Have `into` see the part `rect` of what `view` draws into a tile of `size` texels: a caster lands on the same texels, at the same depth. */
export function seesPart(into: THREE.PerspectiveCamera, view: THREE.PerspectiveCamera, rect: TexelRect, size: number): void {
  into.copy(view, false);
  // (three's copy leaves it out.)
  (into as unknown as { _reversedDepth: boolean })._reversedDepth = view.reversedDepth;
  into.matrixWorld.copy(view.matrixWorld);
  into.matrixAutoUpdate = into.matrixWorldAutoUpdate = false;
  const sx = size / rect.width;
  const sy = size / rect.height;
  // The rectangle's middle in the view's picture comes to this one's.
  const mx = ((2 * rect.x + rect.width) / size - 1) * sx;
  const my = (1 - (2 * rect.y + rect.height) / size) * sy;
  into.projectionMatrix.premultiply(_m.set(sx, 0, 0, -mx, 0, sy, 0, -my, 0, 0, 1, 0, 0, 0, 0, 1));
  into.projectionMatrixInverse.copy(into.projectionMatrix).invert();
}
