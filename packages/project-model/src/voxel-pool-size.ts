/**
 * The voxel material pool's sizes: a slot's edge at a texel density, a set's bytes at an edge and the slots a memory
 * holds. Apart from the surface arrays (voxel-surface-textures.ts) so the memory table (quality-levels.ts) reads them
 * without importing the materials' modules, which import the table.
 */
import { CONSTRUCTION_TILE_METRES } from '@thirdlight/voxel';

import { VOXEL_TEXTURE_MAPS } from './voxel-materials';

/** A voxel material pool's slot edge (texels) at a texel density: one construction tile at that density. */
export function voxelPoolSlotEdge(texelsPerMetre: number): number {
  return CONSTRUCTION_TILE_METRES * texelsPerMetre;
}

/** The array layers a voxel material pool asks for at most where the device says nothing (WebGPU's default limit). */
export const VOXEL_POOL_MAX_LAYERS = 256;

/**
 * Bytes one texture set's full slots hold in a pool at `edge` (each map a slot of `edge`² at `bytesPerTexel` with its
 * mips, a third more; the mip chain's block-padded levels under 4 texels, a few blocks, left out).
 */
export function voxelPoolSetBytes(edge: number, bytesPerTexel = 1): number {
  return VOXEL_TEXTURE_MAPS.length * Math.floor((edge * edge * bytesPerTexel * 4) / 3);
}

/**
 * Slots of a voxel material pool: `budgetBytes` over one set's bytes (each map a slot of `edge`² at `bytesPerTexel`
 * with its mips, a third more), at most `maxLayers` (the device's array layers), at least two (an array).
 */
export function voxelPoolSlots(budgetBytes: number, edge: number, bytesPerTexel: number, maxLayers: number): number {
  return Math.max(2, Math.min(maxLayers, Math.floor(budgetBytes / voxelPoolSetBytes(edge, bytesPerTexel))));
}
