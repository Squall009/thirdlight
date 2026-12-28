/**
 * The ground's colour where its cover ends. Ground cover is drawn only inside the detail ring and thins to nothing at
 * its reach; a meadow seen past it would change colour at the line where the grass ends (green clumps over a duller
 * ground). So the ground of a covered material is tinted toward its cover's mean colour by the cover's share, by as
 * much as the cover has thinned away: none where every clump is drawn, the whole share at the reach and everywhere
 * farther. The near surface and the mesh rings (one program) ramp it by distance; the far field (its palette, meshes and
 * fine bricks, every far draw's `farColour`) is past every reach and takes the whole share.
 *
 * A material-table value (the table's cover tint block, a storage buffer: no texture unit), one texel a material:
 * the cover's mean colour (linear rgb) and, in a, its share (the fraction) and its reach (the whole metres: the farthest
 * of its cover species' own distances, absent the cover default). The world's cover reach is the surface's uniform; a
 * material's cover ends at the nearer of the two, as its plants do (`coverReachOf`). Nothing is stored: the host
 * computes the values from the dressings when it hands the table its looks.
 *
 * The thinning is the cover's own (`coverShareSteps`, the share of clumps kept across the ground), so the colour comes in
 * exactly as the clumps go out; where a quality level or a player draws only a share of the cover, the ground takes the
 * colour of the clumps left out there too.
 *
 * Only where the view grazes the ground: there the cover, had it been drawn, would hide its ground and show its own
 * colour, and the tint joins the meadow past the clumps into one field. Seen from above or on a hillside facing the eye
 * the ground shows between the plants, so the cover's paler colour there drew a band where the clumps end and dulled
 * the hills; the weight falls to none as the surface turns toward the eye ({@link coverGrazeSteps}). A colour drawn
 * with no view (the far palette, baked into the coarse bricks) is the face-on one: untinted.
 */
import * as TSLTyped from 'three/tsl';
import { CPU_SCALAR_OPS, smoothstepSteps, type ScalarOps } from '@thirdlight/shared';

import { coverShareSteps } from './cover-placement';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { COVER_TINT_BLOCK, TABLE_BLOCK_ENTRIES } from './voxel-surface-sets';

const TSL: N = TSLTyped;
const { cameraPosition, dot, float, floor, max, min, mix, normalize, positionView, positionWorld, transformNormalToView, uniform } = TSL;

/** A material's cover tint: its cover's mean colour (linear), the share of the ground it covers (0 … 1) and its reach (metres). */
export interface CoverTint {
  readonly rgb: readonly [number, number, number];
  readonly share: number;
  readonly reachM: number;
}

/** The largest share a texel's a keeps below its whole metres (the fraction holds the share). */
const SHARE_MAX = 0.999;

/** A tint's a: its reach's whole metres plus its share (below 1). */
export function coverTintWord(share: number, reachM: number): number {
  return Math.max(0, Math.floor(reachM)) + Math.min(SHARE_MAX, Math.max(0, share));
}

/**
 * How far the ground is tinted (0 … the share) at `d` metres from the eye across the ground for cover reaching `reach`,
 * of whose clumps `density` (0 … 1) is drawn at most: the share of clumps not drawn there times the cover's share; the
 * whole share at the reach and past it.
 */
export function coverTintSteps<F, B>(o: ScalarOps<F, B>, d: F, reach: F, share: F, density: F): F {
  return o.mul(share, o.sub(o.n(1), o.min(density, coverShareSteps(o, d, reach, reach, o.n(0)))));
}

/** The cosine between the surface and the eye below which the tint is whole: the view grazes the ground. */
export const COVER_GRAZE_FULL_NV = 0.05;
/** The cosine at and past which no tint is laid: a surface this much turned toward the eye shows its own ground. */
export const COVER_GRAZE_NONE_NV = 0.25;

/**
 * How much of a cover tint a surface takes for `nv`, the cosine between its normal and the direction to the eye: 1
 * where the view grazes it, easing to 0 as it turns toward the eye.
 */
export function coverGrazeSteps<F, B>(o: ScalarOps<F, B>, nv: F): F {
  return o.sub(o.n(1), smoothstepSteps(o, o.n(COVER_GRAZE_FULL_NV), o.n(COVER_GRAZE_NONE_NV), nv));
}

/** {@link coverGrazeSteps} on numbers. */
export function coverGrazeAt(nv: number): number {
  return coverGrazeSteps(CPU_SCALAR_OPS, nv);
}

/** The cosine between a surface's object-space normal `n` and the direction to the eye, at the pixel or vertex (view space). */
export const viewGrazeCosine = (n: N): N => dot(normalize(transformNormalToView(n)), normalize(positionView.negate()));

/** {@link coverTintSteps} on numbers. */
export function coverTintAt(d: number, reachM: number, share: number, density = 1): number {
  return coverTintSteps(CPU_SCALAR_OPS, d, reachM, share, density);
}

/** A colour (linear rgb) tinted toward `tint` by `w` (0 … 1): what the surface and the far colour draw. */
export function coverTinted(colour: readonly number[], tint: readonly number[], w: number): [number, number, number] {
  return [0, 1, 2].map((k) => colour[k]! + (tint[k]! - colour[k]!) * w) as [number, number, number];
}

/** The texel index of material `m`'s tint in the table. */
export const coverTintIndex = (m: number): number => COVER_TINT_BLOCK * TABLE_BLOCK_ENTRIES + m;

/**
 * Writes `tints` (by voxel material id) into the table's floats, every other material's cleared (no tint): the entry
 * range written, for the table's upload ([first, end) in entries).
 */
export function writeCoverTints(data: Float32Array, tints: ReadonlyMap<number, CoverTint>): [number, number] {
  const first = coverTintIndex(0);
  data.fill(0, first * 4, (first + TABLE_BLOCK_ENTRIES) * 4);
  for (const [m, t] of tints) {
    if (m < 0 || m >= TABLE_BLOCK_ENTRIES) continue;
    const i = coverTintIndex(m) * 4;
    data[i] = t.rgb[0];
    data[i + 1] = t.rgb[1];
    data[i + 2] = t.rgb[2];
    data[i + 3] = coverTintWord(t.share, t.reachM);
  }
  return [first, first + TABLE_BLOCK_ENTRIES];
}

/** A surface's tint nodes over its table's `look` (texel `m` of block `block`). */
export class CoverTintNodes {
  /** The world's cover reach (metres; until the host says, far past any: each material's own reach ends it). */
  readonly worldReach: N = uniform(1e9);

  /** The share of the clumps drawn at most (the drawn level's ground cover: where fewer stand, more of the ground takes their colour). */
  readonly density: N = uniform(1);

  /** The tints last written (a new map writes the block again; the same map, every frame, writes nothing). */
  private written: ReadonlyMap<number, CoverTint> | null = null;

  constructor(private readonly look: (m: N, block: number) => N) {}

  /** Writes `tints` into the table's floats when they are not the ones written last: the range to upload, else null. */
  write(data: Float32Array, tints: ReadonlyMap<number, CoverTint>): [number, number] | null {
    if (tints === this.written) return null;
    this.written = tints;
    return writeCoverTints(data, tints);
  }

  /**
   * Material `m`'s tint colour and how far it is laid at this pixel (`full`: past every reach, the far field), seen at
   * cosine `nv` between the surface and the eye.
   */
  private at(m: N, full: boolean, nv: N): { rgb: N; w: N } {
    const t = this.look(m, COVER_TINT_BLOCK).toVar();
    const own = floor(t.w);
    const share = t.w.sub(own);
    const graze = coverGrazeSteps(TSL_SCALAR_OPS, nv);
    if (full) return { rgb: t.rgb, w: share.mul(graze) };
    const d = positionWorld.xz.sub(cameraPosition.xz).length();
    return { rgb: t.rgb, w: coverTintSteps(TSL_SCALAR_OPS, d, min(own, this.worldReach), share, this.density).mul(graze) };
  }

  /**
   * The near surface's colour `blended` (materials `a`, `b` mixed by `share`) tinted by their covers at the pixel, `n`
   * its object-space normal (the surface's own, which the light's normal is bent from).
   */
  near(blended: N, a: N, b: N, share: N, n: N): N {
    const nv = viewGrazeCosine(n).toVar();
    const ta = this.at(a, false, nv);
    const tb = this.at(b, false, nv);
    const w = mix(ta.w, tb.w, share);
    const tint = mix(ta.rgb.mul(ta.w), tb.rgb.mul(tb.w), share).div(max(w, float(1e-6)));
    return mix(blended, tint, w);
  }

  /** A far draw's colour `colour` of material `m`, tinted by its cover's whole share as seen at cosine `nv` (surface to eye). */
  far(colour: N, m: N, nv: N): N {
    const t = this.at(m, true, nv);
    return mix(colour, t.rgb, t.w);
  }
}
