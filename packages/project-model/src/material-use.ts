/**
 * The project materials a game uses — the ones the runtime
 * manifest ships (an unused material is left out of the game).
 *
 * A material is used when something the game can draw names it:
 *
 * - an object's material mapping (`materials`: slot → materialId) or its
 *   graph-material overrides (`materialParams`, keyed by materialId), in any
 *   scene or in a prefab a script may spawn;
 * - a decal's material (`decal.material`; a decal material drawing a trim
 *   sheet's cell ships with that sheet, `decalSheetsOf`);
 * - a shipped model asset's default mapping (`materials` on the asset row);
 * - an effect's Output block that shades with a project material;
 * - a timeline's material track;
 * - every voxel material (one with a voxel use) when something holds a
 *   voxel world (a `voxelWorld` object): a world's cells name materials by
 *   voxel id, any id may be in its files or painted at run time, so the
 *   build ships them all rather than reading every region file;
 * - the material a voxel kit names (`material`: its pieces draw its texture
 *   set), when something holds a voxel world, as the voxel materials.
 *
 * Any of these may name a material instance; the instance is
 * then the used material and ships resolved against its parents
 * (`resolveMaterialInstances`), so its parents are not uses of their own.
 *
 * Nothing else reaches a material at run time: scripts set parameters on the
 * materials an object wears (`ctx.materials`), they never put a material on
 * an object, so a script cannot name a material that none of the above does.
 */
import { decalMaterialOf } from './decals';
import { effectMaterialRefs, type EffectDef } from './effects';
import { timelineRefs, type TimelineAsset } from './timelines';
import { resolvedVoxelParts, type BindableMaterial } from './voxel-materials';

export interface MaterialUseInput {
  /** Every scene's and every spawnable prefab's entities. */
  readonly entities: Iterable<{ readonly components?: unknown }>;
  /** The game's asset rows (a model's default mapping in `materials`). */
  readonly assets?: readonly { readonly materials?: Readonly<Record<string, string>> }[];
  readonly effects?: readonly EffectDef[];
  readonly timelines?: readonly TimelineAsset[];
  /** The project's materials (stored, instances not folded in): their voxel materials are used when a voxel world is. */
  readonly materials?: readonly BindableMaterial[];
  /** The project's voxel kits: the material each names is used when a voxel world is. */
  readonly voxelKits?: readonly { readonly material?: string }[];
}

/** The materialIds the game uses (see the module comment). */
export function materialsInUse(input: MaterialUseInput): Set<string> {
  const used = new Set<string>();
  let voxelWorld = false;
  const mapping = (m: unknown): void => {
    if (typeof m !== 'object' || m === null) return;
    for (const id of Object.values(m as Record<string, unknown>)) if (typeof id === 'string') used.add(id);
  };
  for (const e of input.entities) {
    const c = e.components as { materials?: unknown; materialParams?: unknown; voxelWorld?: unknown } | undefined;
    if (c === undefined || c === null) continue;
    if (c.voxelWorld !== undefined) voxelWorld = true;
    mapping(c.materials);
    const decal = decalMaterialOf(c);
    if (decal !== null) used.add(decal);
    if (typeof c.materialParams === 'object' && c.materialParams !== null) for (const id of Object.keys(c.materialParams)) used.add(id);
  }
  for (const a of input.assets ?? []) mapping(a.materials);
  for (const fx of input.effects ?? []) for (const id of effectMaterialRefs(fx)) used.add(id);
  for (const id of timelineRefs(input.timelines).materials) used.add(id);
  if (voxelWorld) for (const [id, v] of resolvedVoxelParts(input.materials ?? [])) if (v.use !== undefined) used.add(id);
  if (voxelWorld) for (const k of input.voxelKits ?? []) if (k.material !== undefined) used.add(k.material);
  return used;
}
