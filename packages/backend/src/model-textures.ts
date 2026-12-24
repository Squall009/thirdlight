/**
 * "Extract textures": a model's import setting that takes the images out of
 * its GLB and makes them texture assets the model draws with (Godot's glTF
 * importer extracts by default; Unity's model importer has "Extract
 * Textures"). The textures are then like any texture asset: counted in the
 * texture budget, streamed by mip when they are KTX2 with a chain, shared by
 * every model whose file carries the same image.
 *
 * An extraction:
 *
 * 1. reads the GLB's images (`glb-images.ts`) and, for each, finds the
 *    texture asset already made from the same bytes with the same encoding
 *    (another model's, or this model's before a re-import), or writes the
 *    image as a file of the game folder (`<model folder>/<model>_textures/`)
 *    and prepares its import: a PNG, JPEG or WebP is encoded to KTX2 with
 *    mips (colour, normal map or data, from what the materials sample it as;
 *    one image at a time on the encoder worker, so the backend holds at most
 *    one encode's pixels), a KTX2 file and an image over the largest the
 *    encoder takes (`KTX2_IMAGE_PIXELS_MAX`) come in as they are. A JPEG or WebP whose lossless original sits
 *    beside the model (a PNG of the image's name and size, in the model's
 *    folder or its `textures/`) is encoded from that PNG instead, so a lossy
 *    image is not compressed a second time;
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
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { DEFAULT_ASSET_FOLDER, assetNameOfFile, fileStem, importKeyOfConverted, readGlbImportSettings, recordFieldsOf, type GlbImportSettings, type PreparedImportFile, type StageInspector, type WorkspaceService } from '@thirdlight/workspace';
import { imageDimensions, loadMeshSimplifier, type ImportJobPort } from '@thirdlight/asset-pipeline';
import { MESH_LOD_RATIOS_DEFAULT, extractTexturesEverywhere } from '@thirdlight/project-model/limits';

import { readGlbImages, stripGlbImages, type GlbImage } from './glb-images';
import { followImages, graphBindings, type GraphBinding } from './glb-graph-materials';
import { makeFoliageMaterials } from './glb-import-settings';
import { generateGlbLods, type GlbLodReport } from './glb-lods';
import { KTX2_ENCODER, type Ktx2Mode, type TextureEncoder } from './texture-encode';

/**
 * Whether a new model's import extracts its images when the request does not
 * say (an existing model keeps its own setting until a re-import changes it).
 */
export const EXTRACT_TEXTURES_ON_NEW_IMPORT = true;

/** The extraction's converter record (a new version when the stripped file it writes changes). */
export const TEXTURE_EXTRACT = { name: 'texture-extract', version: '1.0' } as const;

/** One image of an extraction: the texture it became, or why it stayed inside the file. */
export interface ExtractedImage {
  image: number;
  name: string | null;
  /** The texture's file in the game folder (absent: kept inside the model). */
  file?: string;
  /** An existing texture asset made from the same bytes was used. */
  reused?: boolean;
  /** The KTX2 encoding the image got (absent: imported as it is). */
  encoding?: Ktx2Mode;
  /** The lossless PNG beside the model the texture was encoded from, in place of the file's lossy image. */
  from?: string;
  /** Why it stayed inside the file, or came in without a KTX2 encode. */
  note?: string;
}

/** What an extraction did, next to the publish's result. */
export interface TextureExtractionReport {
  images: ExtractedImage[];
  /** Texture assets this import created. */
  created: string[];
  /** The levels of detail generated (the "generate LODs" setting), or why none were. */
  lods?: GlbLodReport | { error: string };
  /** Settings the new model's own file asks for that were not taken, and why (`GlbImportSettings`). */
  settingsIgnored?: string[];
}

/** The facts the model's publish records. */
export interface ExtractedModelFacts {
  sourceDigest: string;
  sourceByteLength: number;
  importRecipe: unknown;
  metrics: unknown;
  /** The joint names of the model's skins (absent: none). */
  skin?: unknown[];
  convertedFrom: { format: 'glb'; sourceDigest: string; sourceByteLength: number; sourcePath?: string; converter: { name: string; version: string }; lods?: number[] };
}

export interface ExtractionPlan {
  /** The model's facts without the extracted images (null: nothing was extracted; the file is published as it is). */
  model: ExtractedModelFacts | null;
  /** The folder the texture files are in (the `importAssets` of the new ones). */
  folder: string;
  /** The new texture files' prepared imports. */
  files: PreparedImportFile[];
  /** Each extracted image's texture file (a new one, or an existing asset's). */
  imagePaths: Record<string, string>;
  /** Files written for this extraction (taken back when the import does not happen). */
  written: { path: string; digest: string }[];
  report: TextureExtractionReport;
}

export interface TextureExtractionDeps {
  service: WorkspaceService;
  inspector: StageInspector;
  textureEncoder?: TextureEncoder;
  now: () => number;
}

/** What `run` returns for a command the extraction sends. */
export type ExtractionCommandResult = { ok: true; revision: number; change: unknown } | { ok: false; code: string; message: string };

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

function utcSecond(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const EXT_OF: Readonly<Record<GlbImage['mime'], string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/ktx2': 'ktx2' };

/** A file name from an image's name (letters, digits, `-`, `_`, `.`), else `image-<index>`. */
function imageStem(image: GlbImage): string {
  const raw = (image.name ?? '').replace(/\.(png|jpe?g|webp|ktx2)$/i, '');
  const s = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64);
  return s.length > 0 ? s : `image-${image.index}`;
}

/** Where a lossy image's lossless original may sit, relative to the model's folder (Blender's and most exporters' layouts). */
const LOSSLESS_DIRS = ['', 'textures/'] as const;

/** The KTX2 encoding of an image from what the materials sample it as (several: the most exact). */
function encodingOf(image: GlbImage): Ktx2Mode {
  if (image.roles.has('data') || (image.roles.has('normal') && image.roles.has('color'))) return 'data';
  if (image.roles.has('normal')) return 'normal';
  return 'color';
}

interface TextureRecordLike {
  assetId: string;
  kind?: string;
  currentVersion: number;
  versions: { version: number; sourceDigest: string; sourcePath?: string; convertedFrom?: { format?: string; sourceDigest: string; sourcePath?: string; encoding?: string; lods?: number[] } }[];
}

/** Every texture asset by the bytes of its file and how it was encoded (`<digest>|<encoding or "plain">`), with its file. */
function texturesByFile(assets: readonly TextureRecordLike[]): Map<string, { assetId: string; path: string }> {
  const out = new Map<string, { assetId: string; path: string }>();
  for (const a of assets) {
    if (a.kind !== 'texture') continue;
    const v = a.versions.find((x) => x.version === a.currentVersion);
    if (v === undefined) continue;
    const c = v.convertedFrom;
    if (c !== undefined && c.sourcePath !== undefined) out.set(`${c.sourceDigest}|${c.encoding ?? 'plain'}`, { assetId: a.assetId, path: c.sourcePath });
    else if (c === undefined && v.sourcePath !== undefined) out.set(`${v.sourceDigest}|plain`, { assetId: a.assetId, path: v.sourcePath });
  }
  return out;
}

/** The import settings in the file of a model published for the first time (null: none, or not such a publish). */
function fileSettings(
  service: WorkspaceService,
  readModelFile: (projectId: string, path: string, digest: string) => Uint8Array | null,
  projectId: string,
  args: Record<string, unknown>,
): { settings: GlbImportSettings; graphs: GraphBinding[] } | null {
  if (args['mode'] !== 'create' || (args['kind'] ?? 'model') !== 'model' || args['convertedFrom'] !== undefined) return null;
  const digest = args['sourceDigest'];
  if (typeof digest !== 'string') return null;
  const glb = typeof args['sourcePath'] === 'string' ? readModelFile(projectId, args['sourcePath'], digest) : service.readHeldBytes(projectId, digest);
  const settings = glb === null ? null : readGlbImportSettings(glb);
  return settings === null ? null : { settings, graphs: graphBindings(glb!, settings) };
}

export function createTextureExtraction(deps: TextureExtractionDeps) {
  const { service } = deps;

  const job = (): ImportJobPort => {
    const expires = utcSecond(deps.now() + 3_600_000);
    return { now: () => deps.now(), isCancelled: () => false, proposalId: () => `p-${randomBytes(16).toString('hex')}`, stageId: () => 'extract', expiresAt: () => expires };
  };
  const inspect = (bytes: Uint8Array, kind: 'model' | 'texture'): { sourceDigest: string; sourceByteLength: number; importRecipe: unknown; metrics: unknown; skin?: unknown[] } | { message: string } => {
    const p = deps.inspector(bytes, job(), { kind }) as unknown as { status: string; sourceDigest: string; sourceByteLength: number; importRecipe?: unknown; metrics?: unknown; skin?: unknown[]; diagnostics?: { message?: string }[] };
    if (p.status !== 'ok') return { message: p.diagnostics?.[0]?.message ?? 'the importer did not accept it' };
    return { sourceDigest: p.sourceDigest, sourceByteLength: p.sourceByteLength, importRecipe: p.importRecipe, metrics: p.metrics, ...(p.skin !== undefined ? { skin: p.skin } : {}) };
  };

  /**
   * Write a texture file at the first free `<folder>/<stem>[-n].<ext>` (the same
   * bytes already there are that file). Null: the folder takes no files.
   */
  const place = (projectId: string, folder: string, stem: string, ext: string, bytes: Uint8Array, taken: ReadonlySet<string>): { path: string; written: boolean } | null => {
    for (let n = 1; n < 1000; n += 1) {
      const path = `${folder}/${n === 1 ? stem : `${stem}-${n}`}.${ext}`;
      if (taken.has(path.toLowerCase())) continue;
      const w = service.writeUploadedFile(projectId, path, bytes);
      if (w.ok) return { path, written: w.written };
      if (w.error.code !== 'path_rejected' || !/already holds another file|cannot be replaced/.test(w.error.message ?? '')) return null;
    }
    return null;
  };

  /**
   * The lossless original of a lossy image: a PNG named as the image (its
   * name as written, or the file name the extraction would give it) in the
   * model's folder or its `textures/`, of the same size. Null: none there.
   */
  const losslessBeside = (projectId: string, modelFolder: string, image: GlbImage): { path: string; bytes: Uint8Array } | null => {
    const dims = imageDimensions(image.bytes, image.mime);
    if (dims === null) return null;
    const raw = (image.name ?? '').replace(/\.(png|jpe?g|webp|ktx2)$/i, '');
    const names = [...new Set([raw, imageStem(image)])].filter((n) => n.length > 0 && !n.includes('/') && !n.includes('\\'));
    for (const dir of LOSSLESS_DIRS) {
      for (const name of names) {
        const path = `${modelFolder}/${dir}${name}.png`;
        const src = service.conversionSource(projectId, path);
        if (!src.ok) continue;
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(readFileSync(src.real));
        } catch {
          continue;
        }
        if (sha256(bytes) !== src.digest) continue;
        const own = imageDimensions(bytes, 'image/png');
        if (own !== null && own.width === dims.width && own.height === dims.height) return { path, bytes };
      }
    }
    return null;
  };

  /**
   * Plan the extraction of `glb` (the model file's bytes): texture files
   * written, encoded and inspected, the stripped GLB in the import cache.
   * Nothing is imported yet.
   */
  async function plan(
    projectId: string,
    input: {
      glb: Uint8Array;
      original: { sourceDigest: string; sourceByteLength: number; sourcePath?: string };
      folder: string;
      stem: string;
      /** Take the images out (absent: yes). */
      extract?: boolean;
      /** Generate levels of detail at these triangle shares (absent or null: none). */
      lods?: readonly number[] | null;
      /** A swappable part's file: its skinned meshes get levels too. */
      skinned?: boolean;
    },
  ): Promise<{ ok: true; plan: ExtractionPlan } | { ok: false; code: string; message: string }> {
    const read = readGlbImages(input.glb);
    if (!read.ok) return { ok: false, code: 'import_rejected', message: `the model's images could not be read: ${read.message}` };
    const folder = `${input.folder}/${input.stem}_textures`;
    const report: TextureExtractionReport = { images: [], created: [] };
    const empty: ExtractionPlan = { model: null, folder, files: [], imagePaths: {}, written: [], report };
    const lods = input.lods ?? null;
    /**
     * The model file converted: the extracted images taken out, then the levels generated; stored in the import
     * cache and inspected. Null model: nothing to convert (the file is published as it is).
     */
    const convert = async (extracted: ReadonlySet<number>, made: Omit<ExtractionPlan, 'model' | 'report' | 'folder'>, abandon: (message: string) => { ok: true; plan: ExtractionPlan }): Promise<{ ok: true; plan: ExtractionPlan }> => {
      const stripped = extracted.size > 0 ? stripGlbImages(input.glb, read.images, extracted) : input.glb;
      if (stripped === null) return abandon('the file\'s binary layout shares an image\'s bytes with other data: the images stay inside');
      // With levels first; a model the importer refuses with them (over its triangle limit) comes in without.
      const tries: { bytes: Uint8Array; lods: readonly number[] | null }[] = [];
      if (lods !== null) {
        const generated = generateGlbLods(stripped, await loadMeshSimplifier(), lods, { skinned: input.skinned === true });
        report.lods = generated.report;
        if (generated.glb !== null) tries.push({ bytes: generated.glb, lods });
      }
      if (extracted.size > 0) tries.push({ bytes: stripped, lods: null });
      for (const t of tries) {
        const convertedFrom: ExtractedModelFacts['convertedFrom'] = {
          format: 'glb',
          sourceDigest: input.original.sourceDigest,
          sourceByteLength: input.original.sourceByteLength,
          ...(input.original.sourcePath !== undefined ? { sourcePath: input.original.sourcePath } : {}),
          converter: { name: TEXTURE_EXTRACT.name, version: TEXTURE_EXTRACT.version },
          ...(t.lods !== null ? { lods: [...t.lods] } : {}),
        };
        const facts = inspect(t.bytes, 'model');
        if (!('sourceDigest' in facts)) {
          if (t.lods !== null) {
            report.lods = { error: `the model with its generated levels was not accepted: ${facts.message}` };
            continue;
          }
          return abandon(`the model without its images was not accepted: ${facts.message}`);
        }
        const stored = service.writeImportedArtifact(projectId, importKeyOfConverted(convertedFrom), t.bytes);
        if (!stored.ok) return abandon(`the converted model could not be stored: ${stored.error.message ?? stored.error.code}`);
        return { ok: true, plan: { model: { ...facts, convertedFrom }, folder, ...made, report } };
      }
      return { ok: true, plan: { ...empty, report } };
    };
    if (input.extract === false || read.images.length === 0) {
      if (lods === null) return { ok: true, plan: empty };
      return convert(new Set(), { files: [], imagePaths: {}, written: [] }, (message) => {
        report.lods = { error: message };
        return { ok: true, plan: { ...empty, report } };
      });
    }
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok) return { ok: false, code: captured.error.code, message: captured.error.message ?? captured.error.code };
    const assets = ((captured.read as unknown as { content?: { assets?: TextureRecordLike[] } }).content?.assets ?? []) as TextureRecordLike[];
    const byFile = texturesByFile(assets);
    const taken = new Set<string>();
    for (const a of assets) for (const v of a.versions) for (const p of [v.sourcePath, v.convertedFrom?.sourcePath]) if (p !== undefined) taken.add(p.toLowerCase());
    const importedAt = utcSecond(deps.now());
    const files: PreparedImportFile[] = [];
    const imagePaths: Record<string, string> = {};
    const written: { path: string; digest: string }[] = [];
    /** An image whose bytes and encoding were seen earlier in this file: the same texture. */
    const madeHere = new Map<string, string>();
    for (const image of read.images) {
      const entry: ExtractedImage = { image: image.index, name: image.name };
      report.images.push(entry);
      // Only a KTX2 is already GPU-compressed; every other image is encoded.
      let mode: Ktx2Mode | null = image.mime === 'image/ktx2' ? null : encodingOf(image);
      const lossless = mode !== null && image.mime !== 'image/png' ? losslessBeside(projectId, input.folder, image) : null;
      const source = lossless?.bytes ?? image.bytes;
      const digest = sha256(source);
      if (lossless !== null) entry.from = lossless.path;
      const known = madeHere.get(`${digest}|${mode ?? 'plain'}`) ?? byFile.get(`${digest}|${mode ?? 'plain'}`)?.path;
      if (known !== undefined) {
        imagePaths[String(image.index)] = known;
        entry.file = known;
        entry.reused = true;
        if (mode !== null) entry.encoding = mode;
        continue;
      }
      // The PNG beside the model is the texture's file; else the image is written out of the model.
      const placed = lossless !== null ? { path: lossless.path, written: false } : place(projectId, folder, imageStem(image), EXT_OF[image.mime], image.bytes, taken);
      if (placed === null) {
        entry.note = `the file could not be written into ${folder}`;
        continue;
      }
      const takeBack = (): void => {
        if (placed.written) service.removeWrittenFile(projectId, placed.path, digest);
      };
      if (placed.written) written.push({ path: placed.path, digest });
      // The file may already be another texture asset's (written by an earlier extraction and imported).
      const existing = assets.find((a) => a.kind === 'texture' && a.versions.some((v) => (v.convertedFrom?.sourcePath ?? v.sourcePath)?.toLowerCase() === placed.path.toLowerCase()));
      if (existing !== undefined) {
        imagePaths[String(image.index)] = placed.path;
        entry.file = placed.path;
        entry.reused = true;
        continue;
      }
      let args: Record<string, unknown> | null = null;
      if (mode !== null) {
        const encoder = deps.textureEncoder;
        const encoded = encoder === undefined ? null : await encoder.encode(source, mode);
        if (encoded !== null && encoded.ok) {
          const convertedFrom = { format: encoded.source.format, sourceDigest: digest, sourceByteLength: source.length, sourcePath: placed.path, converter: { name: KTX2_ENCODER.name, version: KTX2_ENCODER.version }, encoding: mode };
          const stored = service.writeImportedArtifact(projectId, importKeyOfConverted(convertedFrom), encoded.ktx2);
          const facts = stored.ok ? inspect(encoded.ktx2, 'texture') : { message: stored.error.message ?? stored.error.code };
          if ('sourceDigest' in facts) args = { convertedFrom, ...facts };
          else entry.note = `the KTX2 was not accepted: ${facts.message}`;
        } else {
          // Over the largest image the encoder takes (or no encoder here): the image comes in as it is, without a mip chain to stream.
          entry.note = encoded === null ? 'no KTX2 encoder on this server: imported as it is' : `not encoded to KTX2 (${encoded.message}): imported as it is`;
          mode = null;
        }
      }
      if (args === null && mode === null) {
        const facts = inspect(source, 'texture');
        if ('sourceDigest' in facts) args = { sourcePath: placed.path, ...facts };
        else entry.note = `the image was not accepted as a texture: ${facts.message}`;
      }
      if (args === null) {
        takeBack();
        if (placed.written) written.pop();
        continue;
      }
      taken.add(placed.path.toLowerCase());
      madeHere.set(`${digest}|${mode ?? 'plain'}`, placed.path);
      files.push({ path: placed.path, idHint: null, labels: [], item: { kind: 'texture', displayName: assetNameOfFile(placed.path), importedAt, ...args } as PreparedImportFile['item'] });
      imagePaths[String(image.index)] = placed.path;
      entry.file = placed.path;
      if (mode !== null) entry.encoding = mode;
    }
    const extracted = new Set(Object.keys(imagePaths).map(Number));
    const abandon = (message: string): { ok: true; plan: ExtractionPlan } => {
      for (const w of written) service.removeWrittenFile(projectId, w.path, w.digest);
      for (const e of report.images) {
        delete e.file;
        delete e.reused;
        delete e.encoding;
        e.note = message;
      }
      return { ok: true, plan: empty };
    };
    return convert(extracted, { files, imagePaths, written }, abandon);
  }

  /**
   * Bring the plan's new texture files in (one `importAssets` through `run`)
   * and answer the model's `textures`. A refused import takes its files back.
   */
  function commit(projectId: string, p: ExtractionPlan, run: (op: string, args: Record<string, unknown>) => ExtractionCommandResult): { ok: true; textures: Record<string, string> } | { ok: false; code: string; message: string } {
    if (p.files.length > 0) {
      const prepared = service.prepareAssetImport(projectId, p.folder, p.files);
      if (!prepared.ok) return discard(projectId, p, prepared.error.code, prepared.error.message ?? prepared.error.code);
      const r = run('importAssets', { folder: p.folder });
      if (!r.ok) return discard(projectId, p, r.code, `the model's textures could not be imported: ${r.message}`);
      const added = (r.change as { added?: { assetId: string }[] }).added ?? [];
      p.report.created = added.map((a) => a.assetId);
    }
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok) return { ok: false, code: captured.error.code, message: captured.error.message ?? captured.error.code };
    const assets = ((captured.read as unknown as { content?: { assets?: TextureRecordLike[] } }).content?.assets ?? []) as TextureRecordLike[];
    const idOfPath = new Map<string, string>();
    for (const a of assets) {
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

  function discard(projectId: string, p: ExtractionPlan, code: string, message: string): { ok: false; code: string; message: string } {
    for (const w of p.written) service.removeWrittenFile(projectId, w.path, w.digest);
    return { ok: false, code, message };
  }

  /** The bytes of a model file in the game folder, checked against its digest (null: missing or changed). */
  function readModelFile(projectId: string, path: string, digest: string): Uint8Array | null {
    const src = service.conversionSource(projectId, path);
    if (!src.ok || src.digest !== digest) return null;
    const bytes = new Uint8Array(readFileSync(src.real));
    return sha256(bytes) === digest ? bytes : null;
  }

  /**
   * A `publishAsset` of a model whose "extract textures" setting is on (the
   * args say so; a new model by default; a re-import as its record says):
   * the plan, and the publish's args with the model's facts without the
   * extracted images (its `textures` come with the commit). Null: not a
   * model publish to extract (the command runs as sent).
   */
  async function preparePublish(projectId: string, args: Record<string, unknown>): Promise<{ ok: true; plan: ExtractionPlan | null; args: Record<string, unknown>; graphs?: GraphBinding[] } | { ok: false; code: string; message: string } | null> {
    const assetId = args['assetId'];
    if (typeof assetId !== 'string' || args['textures'] !== undefined) return null;
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok) return null;
    const content = captured.read.content as { assets?: (TextureRecordLike & { displayName?: string; extractTextures?: true })[]; settings?: unknown } | null;
    const assets = content?.assets ?? [];
    const record = assets.find((a) => a.assetId === assetId);
    const create = args['mode'] === 'create';
    const isModel = create ? (args['kind'] ?? 'model') === 'model' && record === undefined : record?.kind === 'model';
    if (!isModel) return null;
    const current = record?.versions.find((v) => v.version === record.currentVersion);
    // An older model keeps its images on a re-import unless the project extracts every model's.
    const on = typeof args['extractTextures'] === 'boolean' ? args['extractTextures'] : create ? EXTRACT_TEXTURES_ON_NEW_IMPORT : record?.extractTextures === true || extractTexturesEverywhere(content?.settings);
    // Generated levels: as the args say (at the engine's shares), else a re-import makes them again at the shares its
    // current version has them; a new model has none unless asked (an absent setting keeps the model as authored).
    const asked = args['generateLods'];
    const lods = typeof asked === 'boolean' ? (asked ? MESH_LOD_RATIOS_DEFAULT : null) : create ? null : (current?.convertedFrom?.lods ?? null);
    // The command layer never sees the setting: what it asks for is in the facts sent on.
    const { generateLods: _lods, ...sent } = args;
    if (!on && lods === null) return asked === undefined ? null : { ok: true, plan: null, args: sent };
    // A model converted from another format (an FBX) keeps its images and gets no levels: its stored GLB is the converter's.
    if (args['convertedFrom'] !== undefined) {
      const { extractTextures: _setting, ...rest } = sent;
      return { ok: true, plan: null, args: rest };
    }
    const sourcePath = typeof args['sourcePath'] === 'string' ? args['sourcePath'] : undefined;
    const digest = args['sourceDigest'];
    const length = args['sourceByteLength'];
    if (typeof digest !== 'string' || typeof length !== 'number') return null;
    const glb = sourcePath !== undefined ? readModelFile(projectId, sourcePath, digest) : service.readHeldBytes(projectId, digest);
    // Bytes that are not there are the command's to refuse.
    if (glb === null) return null;
    const existingFile = current?.convertedFrom?.sourcePath ?? current?.sourcePath;
    const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('/')));
    const folder = sourcePath !== undefined ? dirOf(sourcePath) : typeof args['folder'] === 'string' ? args['folder'] : existingFile !== undefined ? dirOf(existingFile) : DEFAULT_ASSET_FOLDER;
    const name = sourcePath !== undefined ? sourcePath.slice(sourcePath.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '') : typeof args['displayName'] === 'string' ? args['displayName'] : (record?.displayName ?? assetId);
    const planned = await plan(projectId, { glb, original: { sourceDigest: digest, sourceByteLength: length, ...(sourcePath !== undefined ? { sourcePath } : {}) }, folder: folder === '' ? DEFAULT_ASSET_FOLDER : folder, stem: fileStem(name, assetId), extract: on, lods, skinned: (record as { partFor?: string } | undefined)?.partFor !== undefined });
    if (!planned.ok) return planned;
    const p = planned.plan;
    const setting = on ? { extractTextures: true } : {};
    if (p.model === null) return { ok: true, plan: p, args: { ...sent, ...setting } };
    const { sourcePath: _path, ...rest } = sent;
    const own = create ? null : readGlbImportSettings(glb);
    return {
      ok: true,
      plan: p,
      ...(own !== null ? { graphs: graphBindings(glb, own) } : {}),
      args: { ...rest, sourceDigest: p.model.sourceDigest, sourceByteLength: p.model.sourceByteLength, importRecipe: p.model.importRecipe, metrics: p.model.metrics, ...(p.model.skin !== undefined ? { skin: p.model.skin } : {}), convertedFrom: p.model.convertedFrom, ...setting },
    };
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
  ): Promise<{ ok: true; args: Record<string, unknown>; report: TextureExtractionReport | null } | { ok: false; code: string; message: string } | null> {
    const prep = await preparePublish(projectId, args);
    if (prep === null || !prep.ok) return prep;
    const p = prep.plan;
    if (p === null || p.model === null) return { ok: true, args: prep.args, report: p?.report ?? null };
    const committed = commit(projectId, p, run);
    if (!committed.ok) return committed;
    if (prep.graphs !== undefined) {
      const followed = followImages(service, projectId, String(args['assetId']), prep.graphs, committed.textures, (op, a) => run(op, a));
      if (followed?.ok === false) return followed;
    }
    return { ok: true, args: { ...prep.args, ...(Object.keys(committed.textures).length > 0 ? { textures: committed.textures } : {}) }, report: p.report };
  }

  /**
   * The command route's step before a `publishAsset`: the shared step, its
   * textures brought in at the revision the publish was sent for (their own
   * request id derived from the publish's), and the publish prepared to run
   * with the model's facts and `textures` at the following revision. The
   * publish request itself runs as sent, so a retry of it is the same request
   * (the workspace answers it from its record). Null: nothing to prepare.
   */
  async function beforePublish(
    projectId: string,
    envelope: Record<string, unknown>,
    run: (request: Record<string, unknown>) => ExtractionCommandResult,
  ): Promise<{ ok: true; report: TextureExtractionReport | null; graphs?: GraphBinding[] } | { ok: false; code: string; message: string } | null> {
    const args = envelope['args'];
    const requestId = envelope['requestId'];
    const expectedRevision = envelope['expectedRevision'];
    if (typeof args !== 'object' || args === null || Array.isArray(args) || typeof requestId !== 'string' || typeof expectedRevision !== 'number') return null;
    let expected = expectedRevision;
    const prepared = await extractForPublish(projectId, args as Record<string, unknown>, (op, a) => {
      const what = op === 'importAssets' ? 'textures' : `${op}:${JSON.stringify(a)}`;
      const r = run({ ...envelope, op, args: a, requestId: `req-${sha256(new TextEncoder().encode(`${requestId}:${what}`)).slice(0, 32)}`, expectedRevision: expected });
      if (r.ok) expected = r.revision;
      return r;
    });
    if (prepared !== null && !prepared.ok) return prepared;
    const own = fileSettings(service, readModelFile, projectId, args as Record<string, unknown>);
    const settings = own?.settings ?? null;
    if (prepared === null && settings === null) return null;
    if (settings !== null) {
      const made = makeFoliageMaterials(service, projectId, envelope, [settings], expected, run);
      if (!made.ok) return made;
      expected = made.expectedRevision;
    }
    // What the request itself says goes before what the file asks for.
    service.preparePublish(projectId, requestId, { args: { ...(settings !== null ? recordFieldsOf(settings) : {}), ...(prepared?.args ?? (args as Record<string, unknown>)) }, expectedRevision: expected });
    const report = prepared?.report ?? null;
    if (settings === null || (settings.ignored.length === 0 && own!.graphs.length === 0)) return { ok: true, report };
    // Its graph materials are bound after the publish (`bindGraphMaterials`), which adds what it could not do.
    return { ok: true, report: { ...(report ?? { images: [], created: [] }), ...(settings.ignored.length > 0 ? { settingsIgnored: settings.ignored } : {}) }, graphs: own!.graphs };
  }

  return { plan, readModelFile, extractForPublish, beforePublish };
}

export type TextureExtraction = ReturnType<typeof createTextureExtraction>;
