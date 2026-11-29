/**
 * The Stamp section of a model asset's Inspector, apart from its drawing:
 * the voxel materials a stamp's cells may carry (a ground or construction
 * material: a gas or a liquid is no body), the model's two stamp materials
 * (`voxelStamp`: the solid cells', its trunk or stone, and the partly
 * covered cells', its leaves) as one `setAssetOptions` each, and the clear
 * that lets the next stamp make plain ones again.
 *
 * Whether an object is stamped is its own: an object marked Static with a
 * model is, unless its model component says `stamp: false`.
 *
 * Pure.
 */
import type { MaterialDef, ModelVoxelStamp } from '@thirdlight/project-model';

/** A voxel material a stamp may name: its voxel id and its name. */
export interface StampMaterialOption {
  readonly id: number;
  readonly name: string;
}

/** The project's voxel materials whose cells are bodies (terrain and construction uses), by voxel id. */
export function stampMaterialOptions(materials: readonly MaterialDef[]): StampMaterialOption[] {
  const out = new Map<number, StampMaterialOption>();
  for (const m of materials) {
    const v = m.voxel;
    if (v === undefined || v.use === 'gas' || v.use === 'liquid' || out.has(v.id)) continue;
    out.set(v.id, { id: v.id, name: m.name });
  }
  return [...out.values()].sort((a, b) => a.id - b.id);
}

/** The `setAssetOptions` arguments that give a model's stamp part `part` the voxel material `id` (null: that part named by none). */
export function withStampMaterial(assetId: string, current: ModelVoxelStamp | undefined, part: 'solid' | 'cover', id: number | null): { assetId: string; voxelStamp: ModelVoxelStamp | null } | null {
  const next: { solid?: number; cover?: number } = { ...(current ?? {}) };
  if (id === null) delete next[part];
  else next[part] = id;
  if (current?.[part] === next[part]) return null;
  return { assetId, voxelStamp: next.solid === undefined && next.cover === undefined ? null : next };
}

/** The `setAssetOptions` arguments that clear a model's stamp materials (the next stamp makes plain ones from its colours); null: none set. */
export function stampCleared(assetId: string, current: ModelVoxelStamp | undefined): { assetId: string; voxelStamp: null } | null {
  return current === undefined ? null : { assetId, voxelStamp: null };
}
