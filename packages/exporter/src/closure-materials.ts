/**
 * The materials a build ships: those the game uses (an object, a prefab, a
 * shipped model's default mapping, a block type, an effect or a timeline
 * names them), the loadable ones and the sheets decal materials draw cells
 * of — resolved (an instance ships
 * with its chain folded in).
 *
 * One function for the content closure and for whoever needs to know what a
 * build will hold without making one (the editor's decal atlas reads the
 * decal pages the build will plan from these).
 */
import { captureContentViewV3, decalSheetsOf, loadableAssetIds, loadableResourceIds, materialsInUse, resolveMaterialInstances, withResolvedPhysics, type DressingDef, type MaterialProfile, type EffectDef, type MaterialDef, type PrefabDefinition, type TimelineAsset } from '@thirdlight/project-model';

export interface ShippedMaterialsInput {
  /** The content block. */
  readonly content: unknown;
  /** Every object the build holds (all scenes'). */
  readonly entities: readonly { readonly components?: unknown }[];
  /** The shipped assets' rows (their default material mappings). */
  readonly assets: readonly { readonly materials?: unknown }[];
}

/** Every object of a build's scenes (a capture without a scene list holds its one scene). */
export function buildEntities(read: { readonly scene?: unknown; readonly scenes?: readonly unknown[] | undefined }): readonly { readonly components?: unknown }[] {
  return (read.scenes ?? [read.scene]).flatMap((sc) => (sc as { entities?: { components?: unknown }[] } | null | undefined)?.entities ?? []);
}

/** The shipped materials, resolved (undefined: the content has no material list). */
export function shippedMaterials(o: ShippedMaterialsInput): MaterialDef[] | undefined {
  const content = o.content as { materials?: MaterialDef[]; prefabs?: PrefabDefinition[]; effects?: EffectDef[]; timelines?: TimelineAsset[]; voxelKits?: { material?: string }[] } | null;
  const all = content?.materials;
  if (all === undefined) return undefined;
  const used = materialsInUse({
    entities: [...o.entities, ...(content?.prefabs ?? []).flatMap((d) => d.entities as unknown as { components?: unknown }[])],
    assets: o.assets as never,
    effects: content?.effects ?? [],
    timelines: content?.timelines ?? [],
    materials: all,
    voxelKits: content?.voxelKits ?? [],
  });
  // A loadable material ships too (a script may load it by name).
  for (const id of loadableResourceIds(o.content, 'material')) used.add(id);
  // A decal material drawing a trim sheet's cell ships with its sheet.
  const resolved = resolveMaterialInstances(all);
  for (const id of decalSheetsOf(resolved, used)) used.add(id);
  // A named instance ships resolved (its chain's graph, parameters and values folded
  // in), so the runtime never sees an instance; its parents ship only when something names them.
  // Physics ships resolved against the project's profiles (the runtime never reads a profile).
  return withResolvedPhysics(resolved.filter((m) => used.has(m.materialId)), (o.content as { materialProfiles?: MaterialProfile[] } | null)?.materialProfiles);
}

/**
 * The shipped materials of a captured project, as its build would find them
 * (the same view of the content), without
 * making the build. Null: the capture's content view is invalid (the build
 * would refuse it too).
 */
export function shippedMaterialsOfCapture(read: { readonly projectId: string; readonly revision: number; readonly scene: unknown; readonly content: unknown; readonly scenes?: readonly unknown[] }, sha256: (bytes: Uint8Array) => string): MaterialDef[] | undefined | null {
  const view = captureContentViewV3(read.scene, read.content, { projectId: read.projectId, revision: read.revision }, read.scenes, loadableAssetIds(read.content), sha256);
  if (!view.ok) return null;
  return shippedMaterials({ content: read.content, entities: buildEntities(read), assets: view.normalized.assets });
}

/**
 * The dressings a build ships, as its catalog's `dressings` block: those the shipped (resolved) materials name in
 * `voxel.dressing`, so a variant's own dressing ships and one nothing shipped names does not. Empty: no block.
 */
export function shippedDressingsBlock(dressings: readonly DressingDef[] | undefined, shipped: readonly MaterialDef[]): { dressings?: DressingDef[] } {
  const named = new Set(shipped.flatMap((m) => (m.voxel?.dressing !== undefined ? [m.voxel.dressing] : [])));
  const list = (dressings ?? []).filter((d) => named.has(d.dressingId));
  return list.length > 0 ? { dressings: list } : {};
}
