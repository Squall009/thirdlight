/**
 * Material seams with no winner (the owner's rule): where two materials of
 * one role meet on a flat wall, each of the two whose kit fills the seam
 * slot dresses it, so where both kits fill it both draw. That overlap is
 * rare and accidental (seam kits are set on purpose on a few materials), and
 * the project's Problems name it until the author fixes it: the pairs here
 * are the materials whose kits could overlap; the backend looks for a place
 * where a pair meets.
 */
import { SEAM_CASE_IDS, type SeamCaseId } from '@thirdlight/voxel';
import { boundVoxelKits, resolvedVoxelParts, type BindableMaterial } from './voxel-materials';

/** A kit as the pairs read it: its id and name and which slots it fills. */
export interface SeamPairKit {
  readonly voxelKitId: string;
  readonly name?: string;
  readonly materials?: readonly number[];
  readonly slots: Readonly<Record<string, { readonly meshes?: readonly unknown[] }>>;
}

/** Two voxel materials of two kits that both fill a seam slot: the materials (ascending ids), their kits and names, the seams. */
export interface SeamOverlapPair {
  readonly materials: readonly [number, number];
  readonly kits: readonly [string, string];
  readonly names: readonly [string, string];
  readonly kinds: readonly SeamCaseId[];
}

/**
 * Every pair of voxel materials whose kits (as the materials bind them, `boundVoxelKits`) both fill a seam slot,
 * the kits different (two materials of one kit draw its piece once), ascending by the materials' ids. A material
 * two kits bind takes the first in kit order.
 */
export function seamOverlapPairs(kits: readonly SeamPairKit[], materials: readonly (BindableMaterial & { readonly name?: string })[]): SeamOverlapPair[] {
  const kitOf = new Map<number, SeamPairKit>();
  for (const k of boundVoxelKits(kits, materials)) for (const id of k.materials ?? []) if (!kitOf.has(id)) kitOf.set(id, k);
  const nameOf = new Map<number, string>();
  for (const [materialId, v] of resolvedVoxelParts(materials)) if (!nameOf.has(v.id)) nameOf.set(v.id, materials.find((m) => m.materialId === materialId)?.name ?? materialId);
  const fills = (k: SeamPairKit, kind: SeamCaseId): boolean => (k.slots[kind]?.meshes?.length ?? 0) > 0;
  const ids = [...kitOf.keys()].filter((id) => SEAM_CASE_IDS.some((s) => fills(kitOf.get(id)!, s))).sort((a, b) => a - b);
  const out: SeamOverlapPair[] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const a = kitOf.get(ids[i]!)!;
    const b = kitOf.get(ids[j]!)!;
    if (a.voxelKitId === b.voxelKitId) continue;
    const kinds = SEAM_CASE_IDS.filter((s) => fills(a, s) && fills(b, s));
    if (kinds.length === 0) continue;
    const label = (id: number): string => nameOf.get(id) ?? `voxel material ${id}`;
    out.push({ materials: [ids[i]!, ids[j]!], kits: [a.name ?? a.voxelKitId, b.name ?? b.voxelKitId], names: [label(ids[i]!), label(ids[j]!)], kinds });
  }
  return out;
}
