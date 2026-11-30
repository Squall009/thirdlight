/**
 * Terrain sizes read by modules the terrain's own modules load: in a module
 * of their own with no imports, so they are there whatever loads first.
 */

/** The tile sizes a terrain may use (samples per side, 2ⁿ + 1). */
export const TERRAIN_TILE_SAMPLES: readonly number[] = Object.freeze([17, 33, 65, 129, 257, 513, 1025]);
