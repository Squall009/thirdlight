/**
 * The voxel surface's looks from the project's material records: the voxel
 * material table (`voxel-surface.ts`) is built from each voxel material's
 * record, so a voxel id draws what its material says, in Play, an export,
 * the Scene view and the voxel world page alike.
 *
 * From a record (instances folded in, as a build ships them): its colour
 * (`params.color`; it tints the record's texture sets, white when it has a
 * set and names none), its tile (`voxel.tileMetres`, on both the construction
 * and the terrain projection, so one repeat is what the record names however
 * a cell is projected), its height depth (`voxel.heightDepth`: how its
 * heights blend, fill with water and displace) and its blend distance
 * (`voxel.blendMetres`; absent: the world's) and its glow (`params.emissive` × `params.emissiveIntensity`, in linear
 * light: the radiance its surfaces give off, drawn times their colour and given off into the light volume times its
 * mean colour), and for a gas material its look (`voxel.gas`: its colour and full density per metre, its lit share and glow, the
 * record's defaults where it names none), and what the broken faces of a wall it cuts show (`voxel.damage.inside`, on
 * the wall and on each material its damaged cells are drawn in). What a record does not say stays the
 * base look's (by default the per-id stand-in, `voxelStandInLook`), as do
 * ids no record has. A record's surface texture sets draw from the material
 * pool (`voxelRecordFaces`: each id's wall, floor and ceiling sets, and its
 * breaks'), handed to the surface apart from the looks.
 *
 * A tile must divide the surface's phase (`PHASE_CELLS` cells), so the phase
 * never moves a texture; a record's tile is drawn at the nearest one that
 * does (e.g. 3 m as 2.994 m over a 512 m phase).
 */
import { isVoxelMaterial, resolveMaterialInstances, VOXEL_SURFACES, voxelBreakInsides, voxelDamageInfos, voxelGasLook, voxelMaterialFaces, voxelSurfaceSet, type MaterialDef, type VoxelMaterialFaces } from '@thirdlight/project-model';
import { VOXEL_SIZE_M } from '@thirdlight/voxel';
import { recordGlow } from './material-glow';
import { voxelStandInLook } from './voxel-chunk-view';
import type { VoxelMaterialLook } from './voxel-surface';
import { PHASE_CELLS } from './voxel-surface-projection';

export { recordGlow };

/** A material record as the looks read it (a stored or a shipped one). */
export type VoxelLookRecord = Pick<MaterialDef, 'materialId' | 'shader' | 'params'> & Partial<Pick<MaterialDef, 'instanceOf' | 'voxel' | 'graph' | 'textures' | 'name'>>;

/** The tile drawn for `metres`: the nearest that divides the phase of `cellMetres` cells. */
export function phaseTileMetres(metres: number, cellMetres = VOXEL_SIZE_M): number {
  const phase = PHASE_CELLS * cellMetres;
  return phase / Math.max(1, Math.round(phase / metres));
}

const HEX = /^#?([0-9a-f]{6})$/i;

/**
 * Each voxel id's look from the records (instances resolved here; a shipped list is already resolved), over
 * `base` for what a record leaves out and for ids without one.
 */
export function voxelRecordLooks(materials: readonly VoxelLookRecord[], base: (material: number) => VoxelMaterialLook = voxelStandInLook): (material: number) => VoxelMaterialLook {
  const byId = new Map<number, VoxelLookRecord>();
  const resolved = resolveMaterialInstances(materials as unknown as MaterialDef[]) as unknown as VoxelLookRecord[];
  for (const m of resolved) if (m.voxel !== undefined && isVoxelMaterial(m) && !byId.has(m.voxel.id)) byId.set(m.voxel.id, m);
  const insides = voxelBreakInsides(voxelDamageInfos(resolved));
  return (id) => {
    const look = base(id);
    const m = byId.get(id);
    if (m === undefined) return look;
    // A record's colour tints its texture sets; one with a set and no colour draws the set as authored (white), not
    // the stand-in swatch.
    const named = typeof m.params['color'] === 'string' ? HEX.exec(m.params['color'])?.[1] : undefined;
    const colour = named ?? (VOXEL_SURFACES.some((s) => voxelSurfaceSet(m.voxel!, s)?.albedo !== undefined) ? 'ffffff' : undefined);
    const tile = m.voxel!.tileMetres;
    const depth = m.voxel!.heightDepth;
    const blend = m.voxel!.blendMetres;
    const glow = recordGlow(m.params);
    const inside = insides.get(id);
    const gas = m.voxel!.use === 'gas' ? voxelGasLook(m.voxel) : null;
    return {
      ...look,
      ...(colour !== undefined ? { colour: parseInt(colour, 16) } : {}),
      ...(tile !== undefined ? { constructionTileMetres: phaseTileMetres(tile), terrainTileMetres: phaseTileMetres(tile) } : {}),
      ...(depth !== undefined ? { heightDepthMetres: depth } : {}),
      ...(blend !== undefined ? { blendMetres: blend } : {}),
      ...(glow !== null ? { glow } : {}),
      ...(inside !== undefined ? { inside } : {}),
      ...(gas !== null ? { gas: { colour: parseInt(gas.color.slice(1), 16), density: gas.density, lit: gas.lit, glow: gas.glow, noiseMetres: gas.noiseMetres ?? 0, regrowSeconds: gas.interactive ? gas.regrowSeconds : 0 } } : {}),
    };
  };
}

/** A key that changes exactly when the looks {@link voxelRecordLooks} makes of `materials` may (what of the records it reads). */
export function voxelLooksKey(materials: readonly VoxelLookRecord[]): string {
  return JSON.stringify(materials.map((m) => [m.materialId, m.instanceOf ?? null, m.shader, m.params['color'] ?? null, m.params['emissive'] ?? null, m.params['emissiveIntensity'] ?? null, m.voxel ?? null, m.graph !== undefined]));
}

/** Each voxel id's wall, floor and ceiling texture sets, and its breaks', as the material pool reads them (instances resolved here). */
export function voxelRecordFaces(materials: readonly VoxelLookRecord[]): ReadonlyMap<number, VoxelMaterialFaces> {
  return voxelMaterialFaces(resolveMaterialInstances(materials as unknown as MaterialDef[]));
}
