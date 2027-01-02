/**
 * What a copies set's cull (`copies-gpu.ts`) keeps of its blocks between frames: the per-block arrays a cull fills,
 * each block's world sphere for the world it was last placed at, and the set's whole sphere. A view that moves while
 * the set stays needs no matrix product a block; what holds for the whole sphere (wholly in view, wholly where the key
 * light's maps take casters, wholly short of its end) holds for every block in it.
 */
import type * as THREE from 'three';

import { BLOCK_FLOATS, type PreparedCopies } from './copies-prepare';
import type { CopyDrawEnd } from './copy-rows-rule';
import { acrossLight, maxScaleOf, SphereSide, type CullView } from './view-cull';

/** What of a set the passes of a view may need ({@link CopyBlocksCull.needs}; bits): copies it sees, copies the key light's maps take. */
export const NEEDS_SEEN = 1;
export const NEEDS_LIT = 2;

/** Whether the key light's maps may take a caster within this sphere (without a cover they take all). */
export function litWithin(view: CullView, x: number, y: number, z: number, r: number): boolean {
  const cover = view.shadowCover;
  if (cover === null) return true;
  const limit = cover.across + r;
  return (limit >= 0 && view.nearSq(x, y, z) <= limit * limit) || acrossLight(cover, x, y, z) - r <= cover.across;
}

/** The per-block arrays one cull fills: nearest metres, seen, past its end, where casters are taken, and (per copy) each group's level range. */
export interface CopyCullScratch {
  readonly near: Float32Array;
  readonly seen: Uint8Array;
  readonly ended: Uint8Array;
  readonly lit: Uint8Array;
  readonly lo: Int16Array;
  readonly hi: Int16Array;
}

/** A set's blocks as its cull reads them (see the module's header). */
export class CopyBlocksCull {
  /** The arrays the last cull filled (null: none yet). */
  scratch: CopyCullScratch | null = null;
  /** Each block's world sphere (centre, radius) for the world last placed at (null: to be worked out again). */
  private spheres: Float64Array | null = null;
  /** The set's world sphere as last culled (centre, radius). */
  readonly whole = new Float64Array(4);
  /** Whether {@link whole} and {@link wholeScale} match the set's current world matrix and bounds. */
  private wholeValid = false;
  /** The largest axis scale of the world matrix used to fill {@link whole}. */
  wholeScale = 1;
  private sizedCache: boolean | null = null;

  constructor(
    private readonly prepared: PreparedCopies,
    /** The farthest a model's point lies from its origin at scale 1 (a block's sphere grows by it, times its largest copy's scale). */
    private readonly reach: number,
  ) {}

  /** The set moved, or a copy was written in place (its block changed): the blocks' and whole spheres are worked out again. */
  forget(): void {
    this.spheres = null;
    this.wholeValid = false;
    this.wholeScale = 1;
    this.sizedCache = null;
  }

  /** The set's world sphere for world `w` kept in {@link whole}, that one's scale in {@link wholeScale} (valid until {@link forget}). */
  worldWhole(bounds: THREE.Sphere, w: ArrayLike<number>): Float64Array {
    if (!this.wholeValid) {
      const ws = maxScaleOf(w);
      const c = bounds.center;
      this.whole[0] = w[0]! * c.x + w[4]! * c.y + w[8]! * c.z + w[12]!;
      this.whole[1] = w[1]! * c.x + w[5]! * c.y + w[9]! * c.z + w[13]!;
      this.whole[2] = w[2]! * c.x + w[6]! * c.y + w[10]! * c.z + w[14]!;
      this.whole[3] = bounds.radius * ws;
      this.wholeScale = ws;
      this.wholeValid = true;
    }
    return this.whole;
  }

  /** The per-block arrays for `nb` blocks and `groups` LOD groups (kept between frames: no garbage per frame). */
  scratchFor(nb: number, groups: number): CopyCullScratch {
    if (this.scratch === null || this.scratch.seen.length < nb) this.scratch = { near: new Float32Array(nb), seen: new Uint8Array(nb), ended: new Uint8Array(nb), lit: new Uint8Array(nb), lo: new Int16Array(nb * groups), hi: new Int16Array(nb * groups) };
    return this.scratch;
  }

  /** Where the set's world sphere for world `w` ({@link worldWhole}) stands against the view (inside with no view camera). */
  wholeSide(view: CullView, bounds: THREE.Sphere, w: ArrayLike<number>): SphereSide {
    const whole = this.worldWhole(bounds, w);
    return view.camera === null ? SphereSide.Inside : view.side(whole[0]!, whole[1]!, whole[2]!, whole[3]!);
  }

  /** Each block's world sphere for world `w` (scale `ws`): kept until {@link forget}. */
  spheresFor(w: ArrayLike<number>, ws: number): Float64Array {
    if (this.spheres !== null) return this.spheres;
    const bl = this.prepared.blocks;
    const nb = bl.length / BLOCK_FLOATS;
    const out = new Float64Array(nb * 4);
    for (let b = 0; b < nb; b += 1) {
      const o = b * BLOCK_FLOATS;
      const cx = bl[o]!, cy = bl[o + 1]!, cz = bl[o + 2]!;
      out[b * 4] = w[0]! * cx + w[4]! * cy + w[8]! * cz + w[12]!;
      out[b * 4 + 1] = w[1]! * cx + w[5]! * cy + w[9]! * cz + w[13]!;
      out[b * 4 + 2] = w[2]! * cx + w[6]! * cy + w[10]! * cz + w[14]!;
      out[b * 4 + 3] = (bl[o + 3]! + this.reach * bl[o + 5]!) * ws;
    }
    this.spheres = out;
    return out;
  }

  /** Whether some copy has a size: a set kept ready for copies to come, or whose last one left, has none, and no pass draws it. */
  sized(): boolean {
    if (this.sizedCache !== null) return this.sizedCache;
    const bl = this.prepared.blocks;
    for (let o = 5; o < bl.length; o += BLOCK_FLOATS) {
      if (bl[o]! > 0) return (this.sizedCache = true);
    }
    return (this.sizedCache = false);
  }

  /** Whether the key light's maps may take a cast of the set for `view`, wherever its copies stand (`w`: the world it stands at). */
  reached(view: CullView, bounds: THREE.Sphere, w: ArrayLike<number>): boolean {
    if (bounds.isEmpty()) return true;
    const whole = this.worldWhole(bounds, w);
    return litWithin(view, whole[0]!, whole[1]!, whole[2]!, whole[3]! + view.guardM);
  }

  /**
   * Whether no pass of `view` needs any of the set, from its whole sphere alone ({@link whole}, `side` of the view):
   * wholly past `end`, the end of its largest copy, or unseen while none of its draws casts (`casts`: one does, and not
   * from the static map) or the sphere lies where the key light's maps take no casters.
   */
  unneeded(view: CullView, side: SphereSide, end: CopyDrawEnd | null, casts: boolean): boolean {
    const cx = this.whole[0]!, cy = this.whole[1]!, cz = this.whole[2]!, r = this.whole[3]! + view.guardM;
    if (end !== null && end.perScale > 0) {
      const limit = end.max + r;
      if (limit < 0 || view.acrossSq(cx, cz) > limit * limit) return true;
    }
    if (view.camera === null || side !== SphereSide.Outside) return false;
    return !casts || !litWithin(view, cx, cy, cz, r);
  }

  /**
   * What the passes of `view` may need of the set ({@link NEEDS_SEEN}, {@link NEEDS_LIT}; the second asked only where
   * `casts`), from the spheres of its blocks, each short of its own largest copy's end. What holds for the set's whole
   * sphere holds for every block in it: a set wholly in view, wholly where the key light's maps take casters or wholly
   * short of its end tests none of its blocks for it. `w`: the world it stands at.
   */
  needs(view: CullView, side: SphereSide, end: CopyDrawEnd | null, casts: boolean, w: ArrayLike<number>): number {
    const bl = this.prepared.blocks;
    const nb = bl.length / BLOCK_FLOATS;
    const { whole, wholeScale: ws } = this;
    const bs = this.spheresFor(w, ws);
    const grow = view.guardM;
    const sr = whole[3]! + grow;
    const cover = view.shadowCover;
    const allSeen = view.camera === null || side === SphereSide.Inside;
    const allLit = cover === null || (cover.across >= sr && view.nearSq(whole[0]!, whole[1]!, whole[2]!) <= (cover.across - sr) * (cover.across - sr));
    const least = end === null ? 0 : Math.min(end.max, end.min);
    const noneEnded = end === null || !(end.perScale > 0) || (least >= sr && view.acrossSq(whole[0]!, whole[2]!) <= (least - sr) * (least - sr));
    let seen = false;
    let lit = false;
    for (let b = 0; b < nb && !(seen && (lit || !casts)); b += 1) {
      const scale = bl[b * BLOCK_FLOATS + 5]!;
      // (Nothing of it is drawn: no copy of it has a size.)
      if (scale <= 0) continue;
      const x = bs[b * 4]!, y = bs[b * 4 + 1]!, z = bs[b * 4 + 2]!, own = bs[b * 4 + 3]!, r = own + grow;
      const sees = allSeen || view.side(x, y, z, own) !== SphereSide.Outside;
      if ((seen || !sees) && (lit || !casts)) continue;
      if (!noneEnded) {
        const limit = Math.min(end!.max, Math.max(end!.min, end!.perScale * scale * ws)) + r;
        if (limit < 0 || view.acrossSq(x, z) > limit * limit) continue;
      }
      seen ||= sees;
      lit ||= casts && (allLit || litWithin(view, x, y, z, r));
    }
    return (seen ? NEEDS_SEEN : 0) | (lit ? NEEDS_LIT : 0);
  }
}
