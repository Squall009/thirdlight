/**
 * The placeholder voxel texture sets as the engine binds them: each map a
 * single-image KTX2 with its whole mip chain (voxel textures are KTX2 only;
 * the engine never encodes one). Made once here, by the same Basis encoder
 * an import of a PNG model texture uses, from the deterministic texels of
 * `texture-sets.ts`: the albedo as colour (ETC1S, its height in A), the
 * normal with the normal preset and the ORM as data (UASTC). Engine-owned
 * bench and test data only.
 */
import { encodeKtx2, type Ktx2Mode } from '../../packages/backend/src/texture-encode';
import { placeholderPng, type PLACEHOLDER_MAPS } from './texture-sets';

/** How each map of a set is encoded. */
export const PLACEHOLDER_MAP_MODE: Readonly<Record<(typeof PLACEHOLDER_MAPS)[number], Ktx2Mode>> = { albedo: 'color', normal: 'normal', orm: 'data' };

/** A map's texels (RGBA, `size`²) as its KTX2. */
export async function placeholderKtx2(rgba: Uint8Array, size: number, map: (typeof PLACEHOLDER_MAPS)[number]): Promise<Uint8Array> {
  const r = await encodeKtx2(placeholderPng(rgba, size), PLACEHOLDER_MAP_MODE[map]);
  if (!r.ok) throw new Error(`the ${map} map could not be encoded: ${r.message}`);
  return r.ktx2;
}
