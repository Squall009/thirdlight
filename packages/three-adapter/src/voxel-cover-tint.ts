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
 * exactly as the clumps go out.
 */
import * as TSLTyped from 'three/tsl';
import { CPU_SCALAR_OPS, type ScalarOps } from '@thirdlight/shared';

import { coverShareSteps } from './cover-placement';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { COVER_TINT_BLOCK, TABLE_BLOCK_ENTRIES } from './voxel-surface-sets';

const TSL: N = TSLTyped;
const { cameraPosition, float, floor, max, min, mix, positionWorld, uniform } = TSL;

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
 * How far the ground is tinted (0 … the share) at `d` metres from the eye across the ground for cover reaching `reach`:
 * the share of clumps thinned away there times the cover's share; the whole share at the reach and past it.
 */
export function coverTintSteps<F, B>(o: ScalarOps<F, B>, d: F, reach: F, share: F): F {
  return o.mul(share, o.sub(o.n(1), coverShareSteps(o, d, reach, reach, o.n(0))));
}

/** {@link coverTintSteps} on numbers. */
export function coverTintAt(d: number, reachM: number, share: number): number {
  return coverTintSteps(CPU_SCALAR_OPS, d, reachM, share);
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

  /** The tints last written (a new map writes the block again; the same map, every frame, writes nothing). */
  private written: ReadonlyMap<number, CoverTint> | null = null;

  constructor(private readonly look: (m: N, block: number) => N) {}

  /** Writes `tints` into the table's floats when they are not the ones written last: the range to upload, else null. */
  write(data: Float32Array, tints: ReadonlyMap<number, CoverTint>): [number, number] | null {
    if (tints === this.written) return null;
    this.written = tints;
    return writeCoverTints(data, tints);
  }

  /** Material `m`'s tint colour and how far it is laid at this pixel (`full`: past every reach, the far field). */
  private at(m: N, full: boolean): { rgb: N; w: N } {
    const t = this.look(m, COVER_TINT_BLOCK).toVar();
    const own = floor(t.w);
    const share = t.w.sub(own);
    if (full) return { rgb: t.rgb, w: share };
    const d = positionWorld.xz.sub(cameraPosition.xz).length();
    return { rgb: t.rgb, w: coverTintSteps(TSL_SCALAR_OPS, d, min(own, this.worldReach), share) };
  }

  /** The near surface's colour `blended` (materials `a`, `b` mixed by `share`) tinted by their covers at the pixel. */
  near(blended: N, a: N, b: N, share: N): N {
    const ta = this.at(a, false);
    const tb = this.at(b, false);
    const w = mix(ta.w, tb.w, share);
    const tint = mix(ta.rgb.mul(ta.w), tb.rgb.mul(tb.w), share).div(max(w, float(1e-6)));
    return mix(blended, tint, w);
  }

  /** A far draw's colour `colour` of material `m`, tinted by its cover's whole share. */
  far(colour: N, m: N): N {
    const t = this.at(m, true);
    return mix(colour, t.rgb, t.w);
  }
}
