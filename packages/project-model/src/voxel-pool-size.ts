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
 * The most bytes one texture array may hold. A graphics card's memory says nothing of it: on a 32 GB card with 28 GB
 * free an array of 191 layers of 4096² (4,075 MiB) was made and one of 192 (4,096 MiB) refused.
 * What was made is the limit, so a pool never plans an array the device may refuse.
 */
export const VOXEL_ARRAY_MAX_BYTES = 4080 * 1024 * 1024;

/** Layers of `layerBytes` one array may hold ({@link VOXEL_ARRAY_MAX_BYTES}), at least two (an array). */
export function voxelArrayLayers(layerBytes: number): number {
  return Math.max(2, Math.floor(VOXEL_ARRAY_MAX_BYTES / Math.max(1, layerBytes)));
}

/**
 * Bytes one texture set's full slots hold in a pool at `edge` (each map a slot of `edge`² at `bytesPerTexel` with its
 * mips, a third more; the mip chain's block-padded levels under 4 texels, a few blocks, left out).
 */
export function voxelPoolSetBytes(edge: number, bytesPerTexel = 1): number {
  return VOXEL_TEXTURE_MAPS.length * Math.floor((edge * edge * bytesPerTexel * 4) / 3);
}

/**
 * Slots of a voxel material pool: `budgetBytes` over one set's bytes (each map a slot of `edge`² at `bytesPerTexel`
 * with its mips, a third more), at most `maxLayers` (the device's array layers) and what one array may hold
 * ({@link voxelArrayLayers}), at least two (an array).
 */
export function voxelPoolSlots(budgetBytes: number, edge: number, bytesPerTexel: number, maxLayers: number): number {
  const set = voxelPoolSetBytes(edge, bytesPerTexel);
  return Math.max(2, Math.min(maxLayers, voxelArrayLayers(set / VOXEL_TEXTURE_MAPS.length), Math.floor(budgetBytes / set)));
}

/** The most bytes a pool at `edge` can use: a map's array each as full as one may be, and a quarter albedo (a sixteenth of a slot) for every layer. */
export function voxelPoolUsableBytes(edge: number): number {
  const set = voxelPoolSetBytes(edge);
  const slot = set / VOXEL_TEXTURE_MAPS.length;
  return Math.min(VOXEL_POOL_MAX_LAYERS, voxelArrayLayers(slot)) * set + Math.ceil((VOXEL_POOL_MAX_LAYERS * slot) / 16);
}
