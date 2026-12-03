/**
 * Engine-owned test kits for the piece table (piece-table.ts): plain kit
 * sources with the fields a table reads (slots, their meshes' weights and
 * rotations, the material binding), no meshes. Shared by the kit-piece tests
 * and the `cases --pieces` measurement.
 */
import { SEAM_CASE_IDS, WORLD_RULES, type CaseCatalogueDef, type PieceKitSource } from '@thirdlight/voxel';
import { MAT } from './world-kit';

/** The town's and the scenes' construction materials. */
export const BUILDING_MATERIALS: readonly number[] = Object.freeze([MAT.stone, MAT.timber, MAT.plaster, MAT.roofTile, MAT.plank, MAT.brick]);

/** `n` slot meshes weighted 1, 2, … n. */
export function weightedVariants(n: number): { weight: number }[] {
  return Array.from({ length: n }, (_, k) => ({ weight: k + 1 }));
}

/**
 * A kit with every slot of `catalogue` (the world's) filled, `variants` meshes each; the seam slots only with
 * `seams`. A seam slot is set on purpose on a few materials (where two of one role meet on a wall, each one's kit
 * dresses the seam), so a test kit bound to every building material leaves them out unless a test asks for them.
 */
export function fullTestKit(id: string, materials: readonly number[], variants = 2, catalogue: CaseCatalogueDef = WORLD_RULES.catalogue!, seams = false): PieceKitSource {
  const slots: Record<string, { meshes: { weight: number }[] }> = {};
  for (const c of catalogue.cases) if (seams || !(SEAM_CASE_IDS as readonly string[]).includes(c.id)) slots[c.id] = { meshes: weightedVariants(variants) };
  return { voxelKitId: id, materials: [...materials], slots };
}
