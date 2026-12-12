/**
 * The one hash every 2D layer kind draws from: `hash(world, layer, column)`.
 * A material kept "where its weight beats the column's hash" is a dither of
 * the weight; keyed by the layer as well as the world and the column, two
 * layers at half weight keep different columns, not the same ones twice.
 */
import { latticeHash4 } from '@thirdlight/shared';
import { WORLD_ID_BYTES } from '../region-file';

/** A world id (16 bytes) folded to the hash's seed (FNV-1a, 32 bits). */
export function layerWorldSeed(worldId: Uint8Array): number {
  if (worldId.length !== WORLD_ID_BYTES) throw new RangeError(`a world id is ${WORLD_ID_BYTES} bytes`);
  let h = 0x811c9dc5;
  for (const b of worldId) h = Math.imul(h ^ b, 0x01000193);
  return h >>> 0;
}

/** The hash of a column (cells x, z) of a layer of a world: an unsigned 32-bit value. */
export function layerColumnHash(worldSeed: number, layerId: number, x: number, z: number): number {
  return latticeHash4(x, layerId | 0, z, worldSeed);
}

/** The column's hash as a threshold a weight (0 … 255) must beat: 0 … 254, so a whole weight always does and none never. */
export function layerColumnThreshold(worldSeed: number, layerId: number, x: number, z: number): number {
  return layerColumnHash(worldSeed, layerId, x, z) % 255;
}
