/**
 * What is saved in Thirdlight Studio, and one of it brought into a project it
 * is new to. Its files go into a folder of their own, with the receipt that
 * says what they are, and are imported; then what its set-up asks for is made
 * of them (`studioSetup`): a lamp's light, a car's doors, a sign's marks, a
 * scatter of grass. All of it is one undo step, which takes the files away
 * again too.
 *
 * It needs nothing of Studio but its list of what is saved, its catalogue and
 * its export: a Studio that does not look after games yet will do.
 */
import { RESOURCE_CREATING_OPS, type StudioAddReport, type StudioSavedAsset, type StudioShelf } from '@thirdlight/protocol';
import { compressedPictures, DEFAULT_ASSET_FOLDER, receiptFilePath, RECEIPT_SUFFIX, resourceKindOfName, studioSetup, takenBack, writeReceipt, type FoundReceipt, type PlacedFile, type StudioSetup, type WorkspaceService } from '@thirdlight/workspace';
import { sha256HexNative, type ModelPiece } from '@thirdlight/workspace/import-files';

import { hashUnread, type AssetFileCheck, type FilesAtWork } from './asset-files';
import type { AssetImport } from './asset-import';
import type { FolderImport } from './folder-import';
import type { StudioAnswer, StudioClient, StudioRefusal } from './studio-client';
import type { StudioLooks } from './studio-looks';
import { NOT_SET_UP, savedAs, type MadeAsset, type StudioRecipes } from './studio-recipes';
import type { UpdateUndos } from './studio-undo';

/** The family of what Studio's catalogue has no word for. */
const OTHER = 'Other';

export interface StudioAddDeps {
  readonly service: WorkspaceService;
  readonly imports: Pick<AssetImport, 'run'>;
  readonly assetFiles: Pick<AssetFileCheck, 'withFiles'>;
  readonly folderImport: Pick<FolderImport, 'importFiles'>;
  readonly looks: StudioLooks;
  readonly recipes: Pick<StudioRecipes, 'catalogue' | 'makeSaved'>;
  readonly undos: UpdateUndos;
  readonly client: () => StudioClient | null;
  readonly nowMs: () => number;
}

export interface StudioAddRequest {
  /** What it is saved as in Studio. */
  readonly name: string;
  /** The folder its own folder goes into (left out: the project's asset folder). */
  readonly folder?: string;
  /** Put it into a scene at once. */
  readonly place?: { readonly sceneId: string; readonly position: readonly [number, number, number] };
}

const refused = (message: string): StudioRefusal => ({ ok: false, code: 'studio_refused', message });

export function createStudioAdd(deps: StudioAddDeps) {
  const { service, imports, looks, recipes, client } = deps;
  /** What is on its way into which project. */
  const adding = new Set<string>();

  const scenesOf = (projectId: string): readonly string[] => {
    const captured = service.readCapturedV3(projectId);
    return captured.ok ? (captured.read.scenes ?? []).map((s) => (s as { sceneId: string }).sceneId) : [];
  };

  const materialsOf = (projectId: string): readonly string[] => {
    const captured = service.readCapturedV3(projectId);
    return captured.ok ? ((captured.read.content as { materials?: { materialId: string }[] }).materials ?? []).map((m) => m.materialId) : [];
  };

  /** Whether a receipt is of what is saved as `name`, or of this project's own variant of it. */
  const isOf = ({ receipt }: FoundReceipt, name: string): boolean => receipt.kind === 'asset' && (savedAs(receipt)?.name ?? receipt.name) === name;

  /** The receipts of the project whose assets are in it (files alone, left by an asset that was deleted, are not). */
  async function receiptsHere(projectId: string): Promise<readonly FoundReceipt[]> {
    const found = await looks.readReceipts(projectId);
    const byFile = looks.assetsByFile(projectId);
    return found.ok ? found.value.filter((r) => r.receipt.files.some((f) => byFile.has(receiptFilePath(r.path, f.name)))) : [];
  }

  async function shelf(projectId: string): Promise<StudioAnswer<StudioShelf>> {
    const c = client();
    if (c === null) return NOT_SET_UP;
    const saved = await c.all();
    if (!saved.ok) return saved;
    const [sorts, here] = await Promise.all([recipes.catalogue(c, saved.value.map((s) => s.sort)), receiptsHere(projectId)]);
    if (!sorts.ok) return sorts;
    const known = new Map(sorts.value.map((s) => [s.id, s]));
    const assets = saved.value.map(({ sort, project, ...asset }): StudioSavedAsset => ({ ...asset, label: known.get(sort)?.label ?? sort, family: known.get(sort)?.family || OTHER, game: project, here: here.find((r) => isOf(r, asset.name))?.path ?? null }));
    const families = [...new Set([...sorts.value.map((s) => s.family), OTHER])].filter((f) => assets.some((a) => a.family === f));
    return { ok: true, value: { families, game: looks.nameOf(projectId), assets } };
  }

  /** The pieces of each model among a delivery's files. */
  async function modelsOf(projectId: string, paths: readonly string[], byFile: ReadonlyMap<string, readonly string[]>): Promise<Map<string, readonly ModelPiece[]>> {
    const models = paths.filter((p) => /\.glb$/i.test(p)).flatMap((path) => (byFile.get(path) ?? []).slice(0, 1).map((id) => ({ id, path })));
    const pieces = await Promise.all(models.map(({ path }) => imports.run(projectId, 'piecesOfModel', { path })));
    return new Map(models.map(({ id }, i) => [id, pieces[i]!.ok ? pieces[i]!.pieces : []]));
  }

  /** Make the objects of a set-up in a scene; answers their ids (null: they could not be made, which is noted). */
  function makeObjects(files: FilesAtWork, sceneId: string, { objects, models }: StudioSetup, notes: string[]): readonly string[] | null {
    const made = files.make('createEntities', { sceneId, entities: objects });
    if (!made.ok) return notes.push(`It could not be put into the scene: ${made.message}`), null;
    const [first, ...more] = models.map((m) => ({ id: made.ids[m.object]!, value: m.value }));
    if (first === undefined) return made.ids;
    const told = files.run('setComponent', { entityId: first.id, component: 'model', value: first.value, ...(more.length > 0 ? { entityIds: more.map((m) => m.id), values: more.map((m) => m.value) } : {}) });
    if (!told.ok && told.code !== 'no_change') notes.push(`Its pieces keep the usual distances at which they get simpler: ${told.message}`);
    return made.ids;
  }

  /** Make the prefab of a set-up, out of objects that are there for that only; whether there is one now. */
  function makePrefab(files: FilesAtWork, sceneId: string | undefined, folder: string, setup: StudioSetup, notes: string[]): boolean {
    if (sceneId === undefined) return notes.push('The project has no scene to put it together in, so it has no prefab.'), false;
    const ids = makeObjects(files, sceneId, setup, notes);
    if (ids === null) return false;
    const { prefabId, displayName, object } = setup.prefab!;
    const kept = files.run('createPrefab', { prefabId, displayName, sourceEntityId: ids[object]!, folder });
    if (!kept.ok) notes.push(`No prefab could be made of it: ${kept.message}`);
    const [top, ...tops] = ids.filter((_, i) => setup.objects[i]!['parentId'] === undefined);
    files.run('deleteEntity', { entityId: top!, ...(tops.length > 0 ? { entityIds: tops } : {}) });
    return kept.ok;
  }

  /** What there is to do once an asset's files are the project's: its records, its prefab, and the object somebody asked for. */
  function setUp(files: FilesAtWork, setup: StudioSetup, folder: string, sceneId: string | undefined, place: boolean, notes: string[]): Pick<StudioAddReport, 'prefabId' | 'materials' | 'voxelKits' | 'dressings' | 'placed'> {
    const made = { materials: [] as StudioAddReport['materials'][number][], voxelKits: [] as string[], dressings: [] as string[] };
    for (const { op, args } of setup.records) {
      const r = files.run(op, RESOURCE_CREATING_OPS.includes(op) ? { ...args, folder } : args);
      if (!r.ok && r.code !== 'no_change') notes.push(`Part of its set-up could not be done (${op}): ${r.message}`);
      if (!r.ok) continue;
      const { material, kit, dressing } = args as Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;
      if (material !== undefined) made.materials.push({ materialId: material['materialId'] as string, name: String(material['name'] ?? material['materialId']), use: material['voxel'] !== undefined ? 'build' : material['shader'] === 'decal' ? 'mark' : null });
      if (kit !== undefined) made.voxelKits.push(kit['voxelKitId'] as string);
      if (dressing !== undefined) made.dressings.push(dressing['dressingId'] as string);
    }
    const prefabId = setup.prefab !== null && makePrefab(files, sceneId, folder, setup, notes) ? setup.prefab.prefabId : null;
    let placed: string | null = null;
    if (place && prefabId !== null) {
      const copy = files.make('instantiatePrefab', { prefabId, sceneId: sceneId!, transform: { position: [...setup.at] } });
      if (copy.ok) placed = copy.ids[0]!;
      else notes.push(`It could not be put into the scene: ${copy.message}`);
    } else if (place && setup.prefab === null && setup.objects.length > 0) placed = makeObjects(files, sceneId!, setup, notes)?.[0] ?? null;
    return { prefabId, ...made, placed };
  }

  /** The finished asset put in its folder, imported and set up. */
  async function bringIn(projectId: string, files: FilesAtWork, asset: MadeAsset, { name, place }: StudioAddRequest, folder: string): Promise<StudioAnswer<StudioAddReport>> {
    const receiptPath = `${folder}/${name}${RECEIPT_SUFFIX}`;
    const bytes = new TextEncoder().encode(writeReceipt(asset.about, asset.files, new Date(deps.nowMs())));
    const all = [...asset.files.map((f) => ({ path: `${folder}/${f.name}`, sha256: f.sha256, content: f.content })), { path: receiptPath, sha256: sha256HexNative(bytes), content: bytes }];
    for (const f of all) {
      const held = await imports.run(projectId, 'holdFetched', { bytes: f.content, digest: f.sha256 }, { holds: f.content.length });
      if (!held.ok) return refused(`${f.path} could not be kept: ${held.message}`);
    }
    const paths = all.map((f) => f.path);
    await hashUnread(service, imports, projectId, paths);
    // The files an asset of that name left when it was deleted make room for the new ones; anybody else's do not.
    const old = looks.of(projectId).receipts.get(receiptPath);
    const placed = all.map((f): PlacedFile => ({ path: f.path, had: old !== undefined && isOf(old, name) ? service.gameFileDigest(projectId, f.path) : null, want: f.sha256 }));
    const found = async (): Promise<readonly { path: string; digest: string }[]> => {
      const r = await imports.run(projectId, 'folderFiles', { folder });
      return r.ok ? r.found : [];
    };
    const before = new Set([...(await found()).map((f) => f.path), ...paths]);
    /** What came with it besides its own files: pictures that were inside its model. */
    const brought = async (): Promise<PlacedFile[]> => (await found()).filter((f) => !before.has(f.path)).map(({ path, digest }) => ({ path, had: null, want: digest }));
    const put = await imports.run(projectId, 'placeFiles', { files: placed });
    if (!put.ok) return refused(put.message);

    const texts = new Map(asset.files.filter((f) => /\.json$/i.test(f.name)).map((f) => [f.name, new TextDecoder().decode(f.content)]));
    const compressed = compressedPictures(texts);
    const encodingOf = (f: { readonly name: string }): 'color' | 'normal' | 'data' | undefined => (/\.(png|jpe?g|webp)$/i.test(f.name) ? compressed.get(f.name.replace(/\.[^.]+$/, '')) : undefined);
    const hadMaterials = materialsOf(projectId);
    const notes: string[] = [];
    for (const ktx2 of new Set(asset.files.map(encodingOf))) {
      const alike = asset.files.filter((f) => encodingOf(f) === ktx2).map((f) => `${folder}/${f.name}`);
      notes.push(...(await deps.folderImport.importFiles(projectId, alike, ktx2 === undefined ? {} : { ktx2 }, files.run)));
    }
    const ofImport = materialsOf(projectId).filter((id) => !hadMaterials.includes(id));
    if (all.some((f) => resourceKindOfName(f.path.slice(f.path.lastIndexOf('/') + 1)) !== null)) notes.push(...files.takeResources());
    const byFile = looks.assetsByFile(projectId);
    const assetIds = paths.flatMap((p) => byFile.get(p) ?? []);
    if (assetIds.length === 0) {
      await imports.run(projectId, 'placeFiles', { files: takenBack([...(await brought()), ...placed]) });
      return refused(`it could not be taken into the project: ${notes.join('; ')}`);
    }
    const setup = studioSetup(texts, { name, at: place?.position ?? [0, 0, 0], ...looks.namesIn(projectId, receiptPath, asset.files.map((f) => f.name)), models: await modelsOf(projectId, paths, byFile) });
    const done = setUp(files, setup, folder, place?.sceneId ?? scenesOf(projectId)[0], place !== undefined, notes);
    // The import makes a leaf its material; where the set-up gave it another, nothing uses that one (a used one is not deleted).
    for (const materialId of ofImport) files.run('deleteMaterial', { materialId });
    // The ones in folders of their own first: taken away one by one, the asset's own folder is empty with the last.
    deps.undos.add(projectId, files.ran[0]!, [...(await brought()), ...placed]);
    return { ok: true, value: { path: receiptPath, name, assetIds, ...done, notes: [...notes, ...setup.left], revision: service.undoHistory(projectId)?.revision ?? 0 } };
  }

  async function add(projectId: string, request: StudioAddRequest): Promise<StudioAnswer<StudioAddReport>> {
    const c = client();
    if (c === null) return NOT_SET_UP;
    const { name, place } = request;
    const key = `${projectId} ${name}`;
    if (adding.has(key)) return refused(`${name} is being added already`);
    adding.add(key);
    try {
      if (place !== undefined && !scenesOf(projectId).includes(place.sceneId)) return refused(`there is no scene "${place.sceneId}" in this project`);
      const here = (await receiptsHere(projectId)).find((r) => isOf(r, name));
      if (here !== undefined) return refused(`${name} is in this project already, in ${here.path.slice(0, here.path.lastIndexOf('/'))}`);
      const made = await recipes.makeSaved(projectId, c, name);
      if (!made.ok) return made;
      const into = request.folder ?? DEFAULT_ASSET_FOLDER;
      const folder = into.slice(into.lastIndexOf('/') + 1) === name ? into : `${into}/${name}`;
      return await deps.assetFiles.withFiles(projectId, (files) => bringIn(projectId, files, made.value, request, folder));
    } finally {
      adding.delete(key);
      void looks.look(projectId);
    }
  }

  return { shelf, add };
}
export type StudioAdd = ReturnType<typeof createStudioAdd>;
