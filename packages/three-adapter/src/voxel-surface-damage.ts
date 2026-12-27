/**
 * What damage does to a voxel surface's pixel, for the surface's programs
 * (voxel-surface.ts). One vertex attribute says it ({@link VOXEL_CRACK_ATTRIBUTE},
 * from the derive's crack byte):
 *
 * - **Cracks.** A cracked block's faces (voxel damage stage 1) carry the
 *   overlay's strength; the crack texture (voxel-crack-texture.ts: the
 *   engine's, or the material's kit's own) is laid on the grid exactly as the
 *   material's (the same metres and phase), so cracked cells side by side show
 *   one pattern; the texels at or above 1 − strength darken the face, in
 *   lines smoothed between them, so the cracks grow as the integrity drops.
 * - **A break's own faces** (voxel break-surface.ts) carry the first of the two
 *   values above the strengths. They show what the wall is made of: the
 *   material the table names as the inside of their own cell's (the owner
 *   offset: no blend across a break), read on three axes as ground is, for
 *   the small faces turn every way and one projection a face would part the
 *   texture at each of their edges.
 * - **A steel bar** in a break carries the second, and draws as rusty steel.
 */
import * as TSLTyped from 'three/tsl';

import { SURFACE_BAR, SURFACE_INSIDE } from '@thirdlight/voxel';
import type { N } from './effects-tsl';
import type { VoxelMaterialTable } from './voxel-material-table';
import { NORMAL_LAYER_BLOCK } from './voxel-surface-sets';

const TSL: N = TSLTyped;
const { Fn, If, attribute, float, mod, select, smoothstep, vec3 } = TSL;

/**
 * The surface geometry's attribute holding what damage does to a face (the derive's crack byte / 255): the crack
 * overlay's strength on a cracked cell's faces, {@link SURFACE_INSIDE} or {@link SURFACE_BAR} on a break's own, else 0.
 */
export const VOXEL_CRACK_ATTRIBUTE = 'voxelCrack';

/** How much a crack darkens the face under it (0 … 1), and between which shares of the texels round a pixel its edge fades in. */
const CRACK_DARKEN = 0.7;
const CRACK_EDGE = [0.3, 0.55] as const;

/**
 * The steel bars in a break: their colour (linear), mottled by the height of the concrete's texture where they lie from
 * the first share of it to the sum of both, and their AO, roughness and metalness (rust is no bare metal).
 */
const BAR_COLOUR = [0.115, 0.05, 0.028] as const;
const BAR_MOTTLE = [0.55, 0.9] as const;
export const BAR_ORM = [1, 0.62, 0.55] as const;

/** What damage does to the face a pixel is on. */
export interface FaceDamage {
  /** Whether it is a break's own (a broken face or a bar), and whether it is a bar. */
  readonly broken: N;
  readonly bar: N;
  /** The crack overlay's strength on it (0 … 1; none on a break's own). */
  readonly cracks: N;
}

/** Reads a face's damage (a geometry without the attribute has none). */
export function faceDamage(): FaceDamage {
  const mark = Fn((builder: { hasGeometryAttribute(name: string): boolean }) => (builder.hasGeometryAttribute(VOXEL_CRACK_ATTRIBUTE) ? attribute(VOXEL_CRACK_ATTRIBUTE, 'float').mul(255) : float(0)))().toVar();
  const broken = mark.greaterThan(SURFACE_INSIDE - 0.5).toVar();
  return { broken, bar: mark.greaterThan(SURFACE_BAR - 0.5).toVar(), cracks: select(broken, float(0), mark.div(255)).toVar() };
}

/** The two materials a face shows, given what a whole wall would (`mA`, `mB`: key material + construction · `matMask`): on a break's own face its cell's inside, as ground is drawn. */
export function materialsShown(d: FaceDamage, look: (m: N, block: number) => N, matMask: number, mA: N, mB: N): { readonly mA: N; readonly mB: N } {
  const own = mod(mA, matMask).toVar();
  const named = look(own, NORMAL_LAYER_BLOCK).w.toVar();
  const inside = select(named.greaterThan(0.5), named, own).toVar();
  return { mA: select(d.broken, inside, mA).toVar(), mB: select(d.broken, inside, mB).toVar() };
}

/** How much of a face's light the cracks take (0 … 1), at `uv` of the crack tile of layer `layer`. The map is read on a cracked face alone. */
export function crackDarkening(d: FaceDamage, table: VoxelMaterialTable, uv: N, layer: N): N {
  const dark = float(0).toVar();
  // The strongest overlay (voxel CRACK_STRENGTH_MAX) still leaves out the texels that hold no crack.
  If(d.cracks.greaterThan(0.002), () => {
    dark.assign(smoothstep(CRACK_EDGE[0], CRACK_EDGE[1], table.crackShown(uv, layer, float(1).sub(d.cracks))).mul(CRACK_DARKEN));
  });
  return dark;
}

/** A face's colour, given its materials' (linear rgb) and the height of their texture there (0 … 1): a bar's is the steel's. */
export function damagedColour(d: FaceDamage, colour: N, height: N): N {
  return select(d.bar, vec3(...BAR_COLOUR).mul(height.mul(BAR_MOTTLE[1]).add(BAR_MOTTLE[0])), colour);
}
