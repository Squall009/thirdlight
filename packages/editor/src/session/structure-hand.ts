/**
 * What the structure mode's Hand edits arm the voxel brush with, on the
 * structure's own grid: Dig, Add and Paint of its cells, the fog brush
 * (Fog painted into its open cells at a density, Erase, Smooth: the world
 * mode's fog brush, a gas picked) and Fill (fog flooded from a room's floor
 * to a level). The tool, its grid and its commands are the world mode's:
 * the brush tool sends each stroke as one `editVoxels` command naming the
 * grid (`command.grid`), a fill as one `flood` naming it. A structure's fog
 * is its own: world fog does not draw inside its box.
 *
 * Pure.
 */
import { VOXEL_ROLE } from '@thirdlight/voxel';

import { fogDensity, isFogKind, type VoxelBrushKind, type VoxelBrushVoxel, type VoxelPaletteEntry } from './voxel-brush';
import { pickedEntry } from './world-mode';

/** A hand edit's tool: the cells' Dig, Add and Paint, the fog brush's three, and the fog fill. */
export type StructureHandKind = Extract<VoxelBrushKind, 'dig' | 'add' | 'paint' | 'fog' | 'fog-erase' | 'fog-smooth'> | 'fill';

/** What the column holds for its tools. */
export interface StructureHandState {
  /** Add's role and the material Add and Paint write. */
  readonly role: number;
  readonly material: number;
  /** The gas the fog brush and Fill write (null: the palette's first). */
  readonly gas: number | null;
  /** The fog brush's density (1 … full): what Fog writes and Erase takes out. */
  readonly density: number;
  /** Fill: the level a click gives over the point clicked, its reach and its fade under the level (metres). */
  readonly depth: number;
  readonly reach: number;
  readonly fade: number;
}

/** What the column arms the brush with (beside the world, grid, structure and brush store the mode gives). */
export interface StructureHandArming {
  readonly kind: VoxelBrushKind;
  readonly soft: boolean;
  readonly voxel: VoxelBrushVoxel | null;
  readonly density?: number;
  readonly fill?: { readonly kind: 'fog'; readonly material: number | null; readonly depthM: number; readonly reachM: number; readonly fadeM: number; readonly sceneId: null };
}

/** Whether a tool writes fog (the fog brush or the fill): it reads the gas palette. */
export function handWritesFog(kind: StructureHandKind): boolean {
  return kind === 'fill' || isFogKind(kind);
}

/**
 * A tool's arming: Dig none; Add the material and role; Paint the material alone (each cell keeps its role); the fog
 * brush the picked gas at the density with a soft rim (Erase takes any gas out); Fill a fog flood of the picked gas
 * at the depth, reach and fade (`gases`: the project's gas palette; none picked: the tool says so and sends nothing).
 */
export function structureHandArming(kind: StructureHandKind, s: StructureHandState, gases: readonly VoxelPaletteEntry[]): StructureHandArming {
  const gas = pickedEntry(gases, s.gas);
  if (kind === 'fill') return { kind: 'fog', soft: false, voxel: null, fill: { kind: 'fog', material: gas?.id ?? null, depthM: Math.max(0, s.depth), reachM: Math.max(1, s.reach), fadeM: Math.max(0, s.fade), sceneId: null } };
  if (isFogKind(kind)) return { kind, soft: true, voxel: gas === null ? null : { material: gas.id, role: VOXEL_ROLE.gas, wetness: 0 }, density: fogDensity(s.density) };
  if (kind === 'dig') return { kind, soft: false, voxel: null };
  return { kind, soft: false, voxel: kind === 'paint' ? { material: s.material, wetness: 0 } : { material: s.material, role: s.role, wetness: 0 } };
}
