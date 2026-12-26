/**
 * What the import of a model made for it besides its own record: the pictures
 * it wrote out of the model's file, the model's own instance of each graph
 * material the file asks for, and the materials it shares with other models
 * (the graph material that is an instance of, the foliage material of a wind
 * distance). A deleted model takes them along, unless anything else uses them
 * (`file-deletes.ts` asks).
 *
 * A delete is for good once the project is closed, so only what is the
 * import's for certain is named here:
 *
 * - a picture by where it is: in the folder an import writes a model's
 *   pictures to (`pictureFolderOf`). One kept beside the model, or in its
 *   `textures/`, was put there by somebody, though the model draws with it. A
 *   folder that is only named like an import's, with no model of that name
 *   beside it, counts when it holds nothing but pictures of models: that is
 *   what a model deleted earlier leaves for the others that share them;
 * - a model's own material by its id and what it is an instance of;
 * - a shared material by what it says: one changed since is somebody's work.
 *
 * What a script may load by a label or an address stays too, and so does a
 * picture a packed texture was made of: no reference says that it is used.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { canonicalMaterials, isLoadable, liveLoadable, type ContentCatalogV4, type MaterialDef } from '@thirdlight/project-model';
import { canonicalJsonUtf16 } from '@thirdlight/shared';

import { assetRoot, currentVersionOf, DEFAULT_ASSET_FOLDER, fileOfRecord, fileStem, isLeftByFileBrowser, isPictureFolderName, pictureFolderOf, readGameFile, sidecarPath, type RecordLike } from './asset-files';
import type { ContentContext } from './content-store';
import { foliageMaterialOf, graphInstanceId, graphMaterialOf, isGraphMaterialId, readGlbImportSettings } from './glb-import-settings';

/** What goes with one model. */
export interface ImportMade {
  /** The model's asset id. */
  readonly model: string;
  readonly items: readonly { readonly kind: 'asset' | 'material'; readonly id: string }[];
  /** The folders its pictures are in. */
  readonly folders: readonly string[];
}

/** What the imports of these models made for each (one with nothing is left out). */
export function madeByImports(ctx: ContentContext, content: ContentCatalogV4, models: readonly RecordLike[]): ImportMade[] {
  const some = models.filter((m) => m.materials !== undefined || m.textures !== undefined);
  if (some.length === 0) return [];
  const materialsOf = importedMaterials(ctx, content, some);
  const picturesOf = importedPictures(ctx, content.assets as unknown as readonly RecordLike[]);
  return some.flatMap((m) => {
    const pictures = picturesOf(m);
    const items = [...materialsOf(m).map((id) => ({ kind: 'material' as const, id })), ...pictures.map((p) => ({ kind: 'asset' as const, id: p.id }))];
    return items.length === 0 ? [] : [{ model: m.assetId, items, folders: [...new Set(pictures.map((p) => folderOf(p.file)))] }];
  });
}

/** The texture assets a model's import made of its pictures, by the same rule. */
export function picturesMadeFor(ctx: ContentContext, content: ContentCatalogV4, model: RecordLike): string[] {
  return importedPictures(ctx, content.assets as unknown as readonly RecordLike[])(model).map((p) => p.id);
}

// ---- materials -----------------------------------------------------------------

/** The ids of the materials made for each of `models`. */
function importedMaterials(ctx: ContentContext, content: ContentCatalogV4, models: readonly RecordLike[]): (model: RecordLike) => string[] {
  const list = content.materials ?? [];
  const byId = new Map(list.map((m) => [m.materialId, m]));
  const loadable = new Set(liveLoadable(content).flatMap((e) => (e.kind === 'material' ? [e.id] : [])));

  /** A model's own instances: the ones it is drawn with, and the ones its import made when it is drawn with others since. */
  const instancesOf = (model: RecordLike): MaterialDef[] =>
    Object.entries(model.materials ?? {}).flatMap(([slot, drawn]) => {
      const made = graphInstanceId(model.assetId, slot);
      const isMade = (id: string): boolean => id === made || (id.startsWith(made) && /^-\d+$/.test(id.slice(made.length)));
      return [...new Set([drawn, made])].flatMap((id) => {
        const m = byId.get(id);
        return m?.instanceOf !== undefined && isGraphMaterialId(m.instanceOf) && isMade(id) && m.voxel === undefined && !loadable.has(id) ? [m] : [];
      });
    });
  const instances = new Map(models.map((m) => [m, instancesOf(m)]));
  const going = new Set([...instances.values()].flat().map((m) => m.materialId));

  /** Whether the graph material `id` can go with its last instances: a file that brings it still says what it says. */
  const asBrought = (id: string): boolean => {
    const stored = byId.get(id);
    if (stored === undefined || loadable.has(id) || list.some((m) => m.instanceOf === id && !going.has(m.materialId))) return false;
    for (const [model, own] of instances) {
      const file = own.some((m) => m.instanceOf === id) ? fileOfRecord(model) : null;
      const glb = file === null ? null : readGameFile(ctx, file);
      const asks = glb === null ? null : readGlbImportSettings(glb);
      const brought = Object.values(asks?.graphs ?? {}).map(graphMaterialOf).find((g) => g.materialId === id);
      if (brought !== undefined) return saysTheSame(stored, brought);
    }
    return false;
  };
  const graphs = new Set([...new Set([...instances.values()].flat().map((m) => m.instanceOf!))].filter(asBrought));

  const isFoliage = (m: MaterialDef | undefined): boolean => {
    const far = m?.shader === 'foliage' ? m.params['windDistance'] : undefined;
    if (m === undefined || typeof far !== 'number' || loadable.has(m.materialId)) return false;
    const made = foliageMaterialOf(far);
    return made.materialId === m.materialId && saysTheSame(m, made);
  };
  return (model) => {
    const own = instances.get(model) ?? [];
    return [...new Set([...own.map((m) => m.materialId), ...own.map((m) => m.instanceOf!).filter((id) => graphs.has(id)), ...Object.values(model.materials ?? {}).filter((id) => isFoliage(byId.get(id)))])];
  };
}

/** Whether a material says what an import makes (its name aside: the first file gave that, or somebody since). */
function saysTheSame(stored: MaterialDef, made: object): boolean {
  const said = (m: MaterialDef): string => canonicalJsonUtf16({ ...m, name: '' });
  return said(stored) === said(canonicalMaterials([made as MaterialDef])[0]!);
}

// ---- pictures ------------------------------------------------------------------

interface Picture {
  readonly id: string;
  readonly file: string;
}

const folderOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));
const stemOf = (file: string): string => file.slice(file.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
/** A picture's name in every version of its model: one that changed comes in as `<name>-2`, then `<name>-3`. */
const nameInAnyVersion = (p: Picture): string => stemOf(p.file).replace(/-\d+$/, '').toLowerCase();

/** The pictures an import wrote for a model, in any version of its file. */
export function importedPictures(ctx: ContentContext, assets: readonly RecordLike[]): (model: RecordLike) => Picture[] {
  const textures = new Map<string, Picture>();
  /** The textures no reference says are used: loaded by name, or packed into another. */
  const wanted = new Set<string>();
  for (const a of assets) {
    const file = a.kind === 'texture' ? fileOfRecord(a) : null;
    if (file !== null) textures.set(a.assetId, { id: a.assetId, file });
    if (isLoadable(a as { address?: unknown; labels?: unknown })) wanted.add(a.assetId);
    for (const layer of currentVersionOf(a)?.packedFrom?.layers ?? []) for (const c of layer) if ('assetId' in c) wanted.add(c.assetId);
  }
  const byFolder = new Map<string, Picture[]>();
  for (const p of textures.values()) {
    const at = folderOf(p.file).toLowerCase();
    const there = byFolder.get(at);
    if (there === undefined) byFolder.set(at, [p]);
    else there.push(p);
  }
  const drawnBy = (model: RecordLike): Picture[] => Object.values(model.textures ?? {}).flatMap((id) => textures.get(id) ?? []);
  /** The files of the pictures models draw with, and their sidecars (lower case). */
  const ofModels = new Set(assets.flatMap(drawnBy).flatMap((p) => [p.file.toLowerCase(), sidecarPath(p.file).toLowerCase()]));
  const seen = new Map<string, boolean>();
  const holdsOnlyPictures = (folder: string): boolean => {
    const known = seen.get(folder);
    if (known !== undefined) return known;
    let only: boolean;
    try {
      only = readdirSync(join(assetRoot(ctx), ...folder.split('/')), { withFileTypes: true }).every((e) => isLeftByFileBrowser(e.name) || ofModels.has(`${folder}/${e.name}`.toLowerCase()));
    } catch {
      only = false;
    }
    seen.set(folder, only);
    return only;
  };
  return (model) => {
    const file = fileOfRecord(model);
    const drawn = drawnBy(model);
    if (file === null || drawn.length === 0) return [];
    const beside = folderOf(file) === '' ? DEFAULT_ASSET_FOLDER : folderOf(file);
    const own = new Set([stemOf(file), fileStem(stemOf(file), model.assetId)].map((stem) => pictureFolderOf(beside, stem).toLowerCase()));
    const names = new Set(drawn.map(nameInAnyVersion));
    const written = [
      ...drawn.filter((p) => own.has(folderOf(p.file).toLowerCase()) || (isPictureFolderName(folderOf(p.file)) && holdsOnlyPictures(folderOf(p.file)))),
      ...[...own].flatMap((folder) => byFolder.get(folder) ?? []).filter((p) => names.has(nameInAnyVersion(p))),
    ];
    return [...new Set(written)].filter((p) => !wanted.has(p.id));
  };
}
