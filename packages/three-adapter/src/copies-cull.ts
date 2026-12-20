/**
 * What a copies set's cull (`copies-gpu.ts`) keeps of its blocks between frames: the per-block arrays a cull fills,
 * each block's world sphere for the world it was last placed at, and the set's whole sphere. A view that moves while
 * the set stays needs no matrix product a block; what holds for the whole sphere (wholly in view, wholly where the key
 * light's maps take casters, wholly short of its end) holds for every block in it.
 */
import type * as THREE from 'three';

import { BLOCK_FLOATS, type PreparedCopies } from './copies-prepare';
import { maxScaleOf, SphereSide, type CullView } from './view-cull';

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
  }

  /** The set's world sphere for world `w` kept in {@link whole} (valid until {@link forget}). */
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

  /** The set's world sphere for world `w` (scale `ws`) kept in `whole`, and where it stands against the view (inside with no view camera). */
  wholeSide(view: CullView, bounds: THREE.Sphere, w: ArrayLike<number>, ws: number): SphereSide {
    if (!this.wholeValid) {
      const c = bounds.center;
      this.whole[0] = w[0]! * c.x + w[4]! * c.y + w[8]! * c.z + w[12]!;
      this.whole[1] = w[1]! * c.x + w[5]! * c.y + w[9]! * c.z + w[13]!;
      this.whole[2] = w[2]! * c.x + w[6]! * c.y + w[10]! * c.z + w[14]!;
      this.whole[3] = bounds.radius * ws;
      this.wholeScale = ws;
      this.wholeValid = true;
    }
    return view.camera === null ? SphereSide.Inside : view.side(this.whole[0]!, this.whole[1]!, this.whole[2]!, this.whole[3]!);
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
}
