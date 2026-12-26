/**
 * "Extract textures": a model's import setting that takes the images out of
 * its GLB and makes them texture assets the model draws with (Godot's glTF
 * importer extracts by default; Unity's model importer has "Extract
 * Textures"). The textures are then like any texture asset: counted in the
 * texture budget, streamed by mip when they are KTX2 with a chain, shared by
 * every model whose file carries the same image.
 *
 * An extraction (`model-extraction.ts` does the work, for any number of
 * models at once):
 *
 * 1. reads the GLB's images (`glb-images.ts`) and, for each, finds the
 *    texture asset already made from the same bytes with the same encoding
 *    (another model's, or this model's before a re-import), or writes the
 *    image as a file of the game folder (`<model folder>/<model>_textures/`)
 *    and prepares its import: a PNG, JPEG or WebP is encoded to KTX2 with
 *    mips (colour, normal map or data, from what the materials sample it
 *    as), a KTX2 file and an image over the largest the encoder takes
 *    (`KTX2_IMAGE_PIXELS_MAX`) come in as they are. A JPEG or WebP whose
 *    lossless original sits beside the model (a PNG of the image's name and
 *    size, in the model's folder or its `textures/`) is encoded from that
 *    PNG instead, so a lossy image is not compressed a second time;
 * 2. writes the GLB without those images (one-pixel stand-ins) into the
 *    import cache: the model version's stored bytes, converted from the GLB
 *    (`convertedFrom: {format: "glb", converter: texture-extract}`), so a
 *    cleared cache is made again from the file;
 * 3. brings the new texture files in with one `importAssets` and publishes
 *    the model with `textures` (image index → texture asset id).
 *
 * An image whose texture cannot be made stays inside the file (and is
 * counted with the model, as before); the report says why. Nothing here
 * writes project state except through those commands.
 */
import { DEFAULT_ASSET_FOLDER, fileStem, recordFieldsOf, type WorkspaceService } from '@thirdlight/workspace';
import { MODEL_LOD_RATIOS, extractTexturesEverywhere } from '@thirdlight/project-model/limits';
import { isPlainObject } from '@thirdlight/shared';

import { factsArgs, type AssetImport } from './asset-import';
import type { ConvertedModelFacts, ModelConvertedFrom } from './asset-jobs';
import { followImages, type GraphBinding, type ModelAsks } from './glb-graph-materials';
import { besideRequestId, makeFoliageMaterials } from './glb-import-settings';
import type { LodsWanted } from './glb-lods';
import type { ExtractionInput, ExtractionPlan, ModelExtraction, TextureExtractionReport, TextureRecordLike } from './model-extraction';

export type { ExtractedImage, TextureExtractionReport } from './model-extraction';

/**
 * Whether a new model's import extracts its images when the request does not
 * say (an existing model keeps its own setting until a re-import changes it).
 */
const EXTRACT_TEXTURES_ON_NEW_IMPORT = true;

export interface TextureExtractionDeps {
  service: WorkspaceService;
  imports: Pick<AssetImport, 'modelAsks' | 'run'>;
  extraction: ModelExtraction;
}

/** What `run` returns for a command the extraction sends. */
export type ExtractionCommandResult = { ok: true; revision: number; change: unknown } | { ok: false; code: string; message: string };

type Refusal = { ok: false; code: string; message: string };

/** What a model's import converts: its images taken out, its levels generated. */
export interface ModelConversion {
  readonly extract: boolean;
  readonly lods: LodsWanted;
}

/**
 * What a model is converted to when it is imported: as the request asks
 * (levels at the engine's shares), else as its record has it (`had`; levels
 * again at the shares of its current version). An older model keeps its
 * images on a re-import unless the project extracts every model's; a new one
 * (`had` null) that nobody says anything about has levels if bones move it.
 */
export function modelConversion(asked: { extractTextures?: unknown; generateLods?: unknown }, had: ModelConversion | null, projectSettings: unknown): ModelConversion {
  return {
    extract: typeof asked.extractTextures === 'boolean' ? asked.extractTextures : had === null ? EXTRACT_TEXTURES_ON_NEW_IMPORT : had.extract || extractTexturesEverywhere(projectSettings),
    lods: typeof asked.generateLods === 'boolean' ? (asked.generateLods ? MODEL_LOD_RATIOS : null) : had === null ? 'with-bones' : had.lods,
  };
}

/** The project content a model's publish is planned by. */
interface PublishContent {
  assets?: (TextureRecordLike & { displayName?: string; extractTextures?: true; partFor?: string; materials?: Record<string, string>; textures?: Record<string, string> })[];
  settings?: unknown;
}

/**
 * A model's publish: what to convert (null: nothing, it runs with `args`), and its args without what the conversion
 * decides. `levels`: those wanted of a model converted from another format already.
 */
interface ModelPublish {
  readonly input: ExtractionInput | null;
  readonly args: Record<string, unknown>;
  readonly levels?: LodsWanted;
}

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/**
 * What a `publishAsset` converts: its images taken out when "extract
 * textures" is on (the args say so; a new model by default; a re-import as
 * its record says), its levels generated as its settings say. Null: not a
 * model publish to convert (the command runs as sent).
 */
function modelPublish(content: PublishContent | null, args: Record<string, unknown>, held: (digest: string) => Uint8Array | null): ModelPublish | null {
  const assetId = args['assetId'];
  if (typeof assetId !== 'string' || args['textures'] !== undefined) return null;
  const record = content?.assets?.find((a) => a.assetId === assetId);
  const create = args['mode'] === 'create';
  const isModel = create ? (args['kind'] ?? 'model') === 'model' && record === undefined : record?.kind === 'model';
  if (!isModel) return null;
  const current = record?.versions.find((v) => v.version === record.currentVersion);
  const { extract: on, lods } = modelConversion(args, create ? null : { extract: record?.extractTextures === true, lods: current?.convertedFrom?.lods ?? null }, content?.settings);
  // The command layer never sees the levels' setting: what it asks for is in the facts sent on.
  const { generateLods: asked, ...sent } = args;
  if (!on && lods === null) return asked === undefined ? null : { input: null, args: sent };
  // A model converted from another format (an FBX) keeps its images.
  if (args['convertedFrom'] !== undefined) {
    const { extractTextures: _setting, ...rest } = sent;
    return { input: null, args: rest, levels: lods };
  }
  const digest = args['sourceDigest'];
  if (typeof digest !== 'string' || typeof args['sourceByteLength'] !== 'number') return null;
  const sourcePath = typeof args['sourcePath'] === 'string' ? args['sourcePath'] : undefined;
  const bytes = sourcePath === undefined ? held(digest) : null;
  // Bytes that are not there are the command's to refuse.
  if (sourcePath === undefined && bytes === null) return null;
  const existingFile = current?.convertedFrom?.sourcePath ?? current?.sourcePath;
  const folder = sourcePath !== undefined ? folderOf(sourcePath) : typeof args['folder'] === 'string' ? args['folder'] : existingFile !== undefined ? folderOf(existingFile) : DEFAULT_ASSET_FOLDER;
  const name = sourcePath !== undefined ? sourcePath.slice(sourcePath.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '') : typeof args['displayName'] === 'string' ? args['displayName'] : (record?.displayName ?? assetId);
  return {
    input: { source: sourcePath !== undefined ? { path: sourcePath } : { bytes: bytes! }, digest, folder: folder === '' ? DEFAULT_ASSET_FOLDER : folder, stem: fileStem(name, assetId), extract: on, lods },
    args: { ...sent, ...(on ? { extractTextures: true } : {}) },
  };
}

/** The publish's args with the converted model's facts in place of its file's. */
function convertedArgs(args: Record<string, unknown>, model: ConvertedModelFacts): Record<string, unknown> {
  const { sourcePath: _path, skin: _skin, ...rest } = args;
  return { ...rest, ...factsArgs(model), convertedFrom: model.convertedFrom };
}

export function createTextureExtraction(deps: TextureExtractionDeps) {
  const { service, imports, extraction } = deps;

  const contentOf = (projectId: string): { ok: true; content: PublishContent | null } | Refusal => {
    const captured = service.readCapturedV3(projectId);
    return captured.ok ? { ok: true, content: captured.read.content as PublishContent | null } : { ok: false, code: captured.error.code, message: captured.error.message ?? captured.error.code };
  };

  const discard = (projectId: string, p: ExtractionPlan, code: string, message: string): Refusal => {
    for (const w of p.written) service.removeWrittenFile(projectId, w.path, w.digest);
    return { ok: false, code, message };
  };

  /**
   * Bring the plan's new texture files in (one `importAssets` through `run`)
   * and answer the model's `textures`. A refused import takes its files back.
   */
  function commit(projectId: string, p: ExtractionPlan, run: (op: string, args: Record<string, unknown>) => ExtractionCommandResult): { ok: true; textures: Record<string, string> } | Refusal {
    if (p.files.length > 0) {
      const prepared = service.prepareAssetImport(projectId, p.folder, p.files);
      if (!prepared.ok) return discard(projectId, p, prepared.error.code, prepared.error.message ?? prepared.error.code);
      const r = run('importAssets', { folder: p.folder });
      if (!r.ok) return discard(projectId, p, r.code, `the model's textures could not be imported: ${r.message}`);
      const added = (r.change as { added?: { assetId: string }[] }).added ?? [];
      p.report.created = added.map((a) => a.assetId);
    }
    const now = contentOf(projectId);
    if (!now.ok) return now;
    const idOfPath = new Map<string, string>();
    for (const a of now.content?.assets ?? []) {
      if (a.kind !== 'texture') continue;
      const v = a.versions.find((x) => x.version === a.currentVersion);
      const path = v?.convertedFrom?.sourcePath ?? v?.sourcePath;
      if (path !== undefined) idOfPath.set(path.toLowerCase(), a.assetId);
    }
    const textures: Record<string, string> = {};
    for (const [image, path] of Object.entries(p.imagePaths)) {
      const id = idOfPath.get(path.toLowerCase());
      if (id === undefined) return { ok: false, code: 'asset_reference_missing', message: `the texture extracted from image ${image} (${path}) is not an asset of the project` };
      textures[image] = id;
    }
    return { ok: true, textures };
  }

  /** The publish of a model that Blender made of an FBX, with the levels it wants generated in that GLB (the import cache holds it). */
  async function withLevels(projectId: string, { args, levels = null }: ModelPublish): Promise<{ ok: true; args: Record<string, unknown>; report: TextureExtractionReport | null }> {
    const { convertedFrom: from, sourceDigest: digest, sourceByteLength: holds } = args;
    if (levels === null || typeof digest !== 'string' || typeof holds !== 'number' || !isPlainObject(from) || from['format'] !== 'fbx' || from['lods'] !== undefined) return { ok: true, args, report: null };
    const made = await imports.run(projectId, 'keepConverted', { from: from as unknown as ModelConvertedFrom, glb: { digest }, lods: levels }, { holds });
    // A GLB that is not there, or args that make no sense, are the command's to refuse.
    const lods = made.ok ? made.lods : { error: made.message };
    return { ok: true, args: made.ok ? convertedArgs(args, made.model) : args, report: lods === undefined ? null : { images: [], created: [], lods } };
  }

  /**
   * The step every publish of an asset goes through, whoever publishes it
   * (the command route, the file check, packs): a model's images extracted
   * and its levels generated as its settings say, the new textures brought
   * in through `run` (one `importAssets`), and the publish's args with the
   * model's facts and `textures`. Null: nothing to change (the publish runs
   * as sent).
   */
  async function extractForPublish(
    projectId: string,
    args: Record<string, unknown>,
    run: (op: string, args: Record<string, unknown>) => ExtractionCommandResult,
  ): Promise<{ ok: true; args: Record<string, unknown>; report: TextureExtractionReport | null } | Refusal | null> {
    const now = contentOf(projectId);
    if (!now.ok) return null;
    const publish = modelPublish(now.content, args, (digest) => service.readHeldBytes(projectId, digest));
    if (publish === null) return null;
    if (publish.input === null) return withLevels(projectId, publish);
    const [made] = await (await extraction.begin(projectId, [publish.input])).finish();
    // A file that is not there, or no longer holds what the publish says, is the command's to refuse.
    if (!made!.ok) return made!.code === 'path_rejected' || made!.code === 'asset_source_changed' ? null : made!;
    const p = made!.plan;
    if (p.model === null) return { ok: true, args: publish.args, report: p.report };
    const committed = commit(projectId, p, run);
    if (!committed.ok) return committed;
    // A model imported again: its graph materials take the new file's images.
    const record = now.content?.assets?.find((a) => a.assetId === args['assetId']);
    if (record?.materials !== undefined && Object.keys(committed.textures).length > 0) {
      const asks = await imports.modelAsks(projectId, publish.input.source, publish.input.digest);
      const followed = asks === null ? null : followImages(service, projectId, record, asks.graphs, committed.textures, run);
      if (followed?.ok === false) return followed;
    }
    return { ok: true, args: { ...convertedArgs(publish.args, p.model), ...(Object.keys(committed.textures).length > 0 ? { textures: committed.textures } : {}) }, report: p.report };
  }

  /** What the file of a model published for the first time asks for (null: nothing, or not such a publish). */
  async function newModelAsks(projectId: string, args: Record<string, unknown>): Promise<ModelAsks | null> {
    const digest = args['sourceDigest'];
    if (args['mode'] !== 'create' || (args['kind'] ?? 'model') !== 'model' || args['convertedFrom'] !== undefined || typeof digest !== 'string') return null;
    if (typeof args['sourcePath'] === 'string') return imports.modelAsks(projectId, { path: args['sourcePath'] }, digest);
    const bytes = service.readHeldBytes(projectId, digest);
    return bytes === null ? null : imports.modelAsks(projectId, { bytes }, digest);
  }

  /**
   * The command route's step before a `publishAsset`: the shared step, its
   * textures brought in at the revision the publish was sent for (their own
   * request id derived from the publish's), and the publish prepared to run
   * with the model's facts and `textures` at the following revision, a new
   * model with the import settings its own file brings (`GlbImportSettings`). The
   * publish request itself runs as sent, so a retry of it is the same request
   * (the workspace answers it from its record). Null: nothing to prepare.
   */
  async function beforePublish(
    projectId: string,
    envelope: Record<string, unknown>,
    run: (request: Record<string, unknown>) => ExtractionCommandResult,
  ): Promise<{ ok: true; report: TextureExtractionReport | null; graphs?: GraphBinding[] } | Refusal | null> {
    const args = envelope['args'];
    const requestId = envelope['requestId'];
    const expectedRevision = envelope['expectedRevision'];
    if (typeof args !== 'object' || args === null || Array.isArray(args) || typeof requestId !== 'string' || typeof expectedRevision !== 'number') return null;
    const sent = args as Record<string, unknown>;
    let expected = expectedRevision;
    const ahead = (op: string, a: Record<string, unknown>): ExtractionCommandResult => {
      const r = run({ ...envelope, op, args: a, requestId: besideRequestId(requestId, op, a), expectedRevision: expected });
      if (r.ok) expected = r.revision;
      return r;
    };
    const prepared = await extractForPublish(projectId, sent, ahead);
    if (prepared !== null && !prepared.ok) return prepared;
    const own = await newModelAsks(projectId, sent);
    if (prepared === null && own === null) return null;
    if (own !== null) {
      const made = makeFoliageMaterials(service, projectId, [own.settings], ahead);
      if (made !== null) return made;
    }
    // What the request itself says goes before what the file asks for.
    service.preparePublish(projectId, requestId, { args: { ...(own !== null ? recordFieldsOf(own.settings) : {}), ...(prepared?.args ?? sent) }, expectedRevision: expected });
    const report = prepared?.report ?? null;
    if (own === null || (own.settings.ignored.length === 0 && own.graphs.length === 0)) return { ok: true, report };
    // Its graph materials are bound after the publish (`bindGraphMaterials`), which adds what it could not do.
    return { ok: true, report: { ...(report ?? { images: [], created: [] }), ...(own.settings.ignored.length > 0 ? { settingsIgnored: [...own.settings.ignored] } : {}) }, graphs: own.graphs };
  }

  return { extractForPublish, beforePublish };
}

export type TextureExtraction = ReturnType<typeof createTextureExtraction>;
