/**
 * The file work of an import, a job per file or model: read and hash a file
 * and inspect it, list a model's pictures, write them as files, take them out
 * of the model and make its levels, keep an encoded picture, make a model's
 * lighting shape and its stamp. Each result goes into the import cache where
 * the project looks for it.
 *
 * A job is plain data in and out and touches only the files it names
 * (`@thirdlight/workspace/import-files`), so any number of them run side by
 * side on threads (`asset-worker.ts`, `asset-workers.ts`). What the project
 * holds, which picture is which texture and what every file is called stays
 * with the callers (`folder-import.ts`, `asset-files.ts`,
 * `model-textures.ts`), which decide it in one place, in order.
 */
import { randomBytes } from 'node:crypto';

import { AUDIO_TOOLCHAIN, FONT_TOOLCHAIN, IMAGE_TOOLCHAIN, M2_GLTF_TOOLCHAIN, imageDimensions, loadMeshSimplifier, type ImportJobPort } from '@thirdlight/asset-pipeline';
import { MAX_CONVERTED_SOURCE_BYTES, MAX_IMPORT_BYTES } from '@thirdlight/project-model/limits';
import { heldFile, holdsImported, importedFile, importKeyOfConverted, keepHeader, keepImported, keptHeader, keptImported, modelBricksBlob, modelBricksKey, propStampBlob, propStampKey, readGameFolderFile, readWholeFile, replaceGameFolderFile, sha256HexNative, writeNewGameFile, type HashedFile, type ImportKey, type ImportPlace, type ReadFile, type StampImageDecode } from '@thirdlight/workspace/import-files';

import { createAssetInspector } from './asset-inspector';
import { modelAsksOf, type ModelAsks } from './glb-graph-materials';
import { readGlbImages, stripGlbImages, type GlbImage } from './glb-images';
import { findReceipts, folderFiles, heldFiles, holdFetched, holdFiles, modelNames, piecesOfModel, placeFiles, readDelivery } from './studio-jobs';
import { generateGlbLods, hasBones, lodShares, type GlbLodOutcome, type LodsWanted } from './glb-lods';
import { decodeTextureRgba, KTX2_IMAGE_PIXELS_MAX, type Ktx2Mode } from './texture-encode';

export type AssetKind = 'model' | 'audio' | 'texture' | 'font';

/** What a publish records of inspected bytes; `skin`: the joint names of a model's skins (absent: none). */
export type Facts = { sourceDigest: string; sourceByteLength: number; importRecipe: unknown; metrics: unknown; skin?: unknown[] };

export interface Refused {
  ok: false;
  code: string;
  message: string;
}
const refused = (code: string, message: string): Refused => ({ ok: false, code, message });
const kept = (files: readonly (HashedFile | null)[]): HashedFile[] => files.filter((f): f is HashedFile => f !== null);

/** The extraction's converter record (a new version when the file it writes changes: the stripped one, or its generated levels). */
export const TEXTURE_EXTRACT = { name: 'texture-extract', version: '1.2' } as const;

// ---- inspecting ----------------------------------------------------------------

const TOOLCHAINS: Readonly<Record<AssetKind, Readonly<Record<string, string>>>> = { model: M2_GLTF_TOOLCHAIN, audio: AUDIO_TOOLCHAIN, texture: IMAGE_TOOLCHAIN, font: FONT_TOOLCHAIN };

/** The inspector's toolchain per kind, as an import-cache version tag. */
function toolchainTag(kind: AssetKind): string {
  return Object.entries(TOOLCHAINS[kind])
    .map(([k, v]) => `${k}-${v}`)
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .slice(0, 64);
}

const inspector = createAssetInspector();
/** The importer's job port for bytes in hand: no stage, no cancel. */
function jobPort(): ImportJobPort {
  return {
    now: () => Date.now(),
    isCancelled: () => false,
    proposalId: () => `p-${randomBytes(16).toString('hex')}`,
    stageId: () => 'import',
    expiresAt: () => new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    digest: sha256HexNative,
  };
}

/** Inspect bytes: the facts a publish records, or why the importer refuses them. */
export function factsOfBytes(bytes: Uint8Array, kind: AssetKind): Facts | Refused {
  const p = inspector(bytes, jobPort(), { kind }) as unknown as { status: string; diagnostics?: { message?: string }[] } & Facts;
  if (p.status !== 'ok') return refused('import_rejected', p.diagnostics?.[0]?.message ?? 'the imported data was not accepted');
  return { sourceDigest: p.sourceDigest, sourceByteLength: p.sourceByteLength, importRecipe: p.importRecipe, metrics: p.metrics, ...(p.skin !== undefined ? { skin: p.skin } : {}) };
}

/** A read file's facts: the inspection kept for the same bytes, else made and kept now. */
function inspected(place: ImportPlace, path: string, kind: AssetKind, file: ReadFile): Facts | Refused {
  const tag = toolchainTag(kind);
  const h = keptHeader(place, file.digest, kind, tag);
  // A model's header written before skins were recorded has no `skin` list: the file is inspected again.
  if (h !== null && (kind !== 'model' || Array.isArray(h.skin))) return { sourceDigest: h.sourceDigest, sourceByteLength: h.sourceByteLength, importRecipe: h.importRecipe, metrics: h.metrics, ...(h.skin !== undefined && h.skin.length > 0 ? { skin: [...h.skin] } : {}) };
  if (file.bytes.length === 0) return refused('path_rejected', `${path} is empty`);
  const f = factsOfBytes(file.bytes, kind);
  if ('code' in f) return f;
  keepHeader(place, { kind, sourceDigest: f.sourceDigest, sourceByteLength: f.sourceByteLength, importRecipe: f.importRecipe, metrics: f.metrics, ...(kind === 'model' ? { skin: f.skin ?? [] } : {}) }, tag);
  return f;
}

/** Read, hash and inspect a file of the game folder that is imported as it is. */
export function inspectFile(job: { place: ImportPlace; path: string; kind: AssetKind }): { ok: true; facts: Facts; files: HashedFile[] } | Refused {
  const r = readGameFolderFile(job.place, job.path, MAX_IMPORT_BYTES);
  if (!r.ok) return refused(r.error.code, r.error.message ?? r.error.code);
  const facts = inspected(job.place, job.path, job.kind, r);
  return 'code' in facts ? facts : { ok: true, facts, files: kept([r.hashed]) };
}

/** Read and hash a file a converter takes (nothing is inspected: a converter's output is). */
export function readSource(job: { place: ImportPlace; path: string }): { ok: true; digest: string; byteLength: number; real: string | null; files: HashedFile[] } | Refused {
  const r = readGameFolderFile(job.place, job.path, MAX_CONVERTED_SOURCE_BYTES);
  if (!r.ok) return refused(r.error.code, r.error.message ?? r.error.code);
  return { ok: true, digest: r.digest, byteLength: r.bytes.length, real: r.hashed?.real ?? null, files: kept([r.hashed]) };
}

/** Hash files by their real paths (a file check's changed files); one that cannot be read is left out. */
export function hashFiles(job: { reals: readonly string[] }): { ok: true; files: HashedFile[] } | Refused {
  return { ok: true, files: kept(job.reals.map((real) => readWholeFile(real)?.hashed ?? null)) };
}

// ---- models --------------------------------------------------------------------

/** A model's bytes: a file of the game folder, or bytes the backend holds (an upload). */
export type ModelSource = { path: string } | { bytes: Uint8Array };

function readModelSource(place: ImportPlace, source: ModelSource): ({ ok: true } & ReadFile) | Refused {
  if ('bytes' in source) return { ok: true, bytes: source.bytes, digest: sha256HexNative(source.bytes), hashed: null };
  const r = readGameFolderFile(place, source.path, MAX_CONVERTED_SOURCE_BYTES);
  return r.ok ? r : refused(r.error.code, r.error.message ?? r.error.code);
}

/** One picture inside a model, as the callers place it (its bytes stay in the file). */
export interface ModelPicture {
  readonly index: number;
  readonly name: string | null;
  readonly mime: GlbImage['mime'];
  /** The KTX2 encoding its use asks for (null: it is KTX2 already). */
  readonly mode: Ktx2Mode | null;
  /** The bytes the texture is made from: the picture's, or its lossless original's. */
  readonly digest: string;
  readonly byteLength: number;
  /** The lossless original beside the model (a PNG of the picture's name and size): the texture is made from it. */
  readonly lossless: string | null;
}

/** A picture of a model file as an import knows it again when the next version of the file comes in. */
export interface KnownPicture {
  readonly index: number;
  readonly name: string | null;
  readonly mime: GlbImage['mime'];
  readonly mode: Ktx2Mode | null;
  /** The picture's own bytes. */
  readonly digest: string;
}

/** The KTX2 encoding an image's use asks for (null: it is KTX2 already; only that is GPU-compressed). */
const modeOf = (image: GlbImage): Ktx2Mode | null => (image.mime === 'image/ktx2' ? null : encodingOf(image));

/** Where the import cache keeps the list of a model file's pictures. */
const knownPicturesKey = (digest: string): ImportKey => ({ sourceDigest: digest, importer: 'model-pictures', importerVersion: '1', settings: {} });

const knownOf = (images: readonly GlbImage[]): KnownPicture[] => images.map((i) => ({ index: i.index, name: i.name, mime: i.mime, mode: modeOf(i), digest: sha256HexNative(i.bytes) }));

/** Keep the list of a model file's pictures: once the file has changed, only it says which texture is still as the file made it. */
function keepKnownPictures(place: ImportPlace, digest: string, images: readonly GlbImage[]): void {
  const key = knownPicturesKey(digest);
  // A list that cannot be kept only costs the next version's pictures new names.
  if (images.length > 0 && !holdsImported(place, key)) keepImported(place, key, new TextEncoder().encode(JSON.stringify(knownOf(images))));
}

/** The pictures of a model file this project imported before, from its list or from the file itself where that is still held (null: neither is there). */
export function knownPictures(job: { place: ImportPlace; digest: string }): { ok: true; pictures: KnownPicture[] | null } | Refused {
  const list = keptImported(job.place, knownPicturesKey(job.digest));
  if (list !== null) return { ok: true, pictures: JSON.parse(new TextDecoder().decode(list.bytes)) as KnownPicture[] };
  const file = heldFile(job.place, job.digest);
  const read = file === null ? null : readGlbImages(file);
  return { ok: true, pictures: read?.ok === true ? knownOf(read.images) : null };
}

/** Where a lossy image's lossless original may sit, relative to the model's folder (Blender's and most exporters' layouts). */
const LOSSLESS_DIRS = ['', 'textures/'] as const;

/** The KTX2 encoding of an image from what the materials sample it as (several: the most exact). */
function encodingOf(image: GlbImage): Ktx2Mode {
  if (image.roles.has('data') || (image.roles.has('normal') && image.roles.has('color'))) return 'data';
  if (image.roles.has('normal')) return 'normal';
  return 'color';
}

const withoutImageExtension = (name: string): string => name.replace(/\.(png|jpe?g|webp|ktx2)$/i, '');

/** A file name from an image's name (letters, digits, `-`, `_`, `.`), else `image-<index>`. */
export function imageStem(image: { index: number; name: string | null }): string {
  const s = withoutImageExtension(image.name ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64);
  return s.length > 0 ? s : `image-${image.index}`;
}

/**
 * The lossless original of a lossy image: a PNG named as the image (its
 * name as written, or the file name the extraction would give it) in the
 * model's folder or its `textures/`, of the same size. Null: none there.
 */
function losslessBeside(place: ImportPlace, modelFolder: string, image: GlbImage): { path: string; file: ReadFile } | null {
  const dims = imageDimensions(image.bytes, image.mime);
  if (dims === null) return null;
  const names = [...new Set([withoutImageExtension(image.name ?? ''), imageStem(image)])].filter((n) => n.length > 0 && !n.includes('/') && !n.includes('\\'));
  for (const dir of LOSSLESS_DIRS) {
    for (const name of names) {
      const path = `${modelFolder}/${dir}${name}.png`;
      const r = readGameFolderFile(place, path, MAX_CONVERTED_SOURCE_BYTES);
      if (!r.ok) continue;
      const own = imageDimensions(r.bytes, 'image/png');
      if (own !== null && own.width === dims.width && own.height === dims.height) return { path, file: r };
    }
  }
  return null;
}

export interface ReadModel {
  ok: true;
  digest: string;
  byteLength: number;
  /** The model's pictures (empty: none, or they were not asked for). */
  pictures: ModelPicture[];
  /** Bones move it (false: they do not, or it was not asked). */
  bones: boolean;
  files: HashedFile[];
}

/**
 * Read a model and list its pictures (`pictures` false: they stay inside), each with the bytes its texture is made from,
 * and see whether bones move it (`bones`).
 */
export function readModel(job: { place: ImportPlace; source: ModelSource; folder: string; pictures: boolean; bones: boolean }): ReadModel | Refused {
  const r = readModelSource(job.place, job.source);
  if (!r.ok) return r;
  const bones = job.bones && hasBones(r.bytes);
  if (!job.pictures) return { ok: true, digest: r.digest, byteLength: r.bytes.length, pictures: [], bones, files: kept([r.hashed]) };
  const read = readGlbImages(r.bytes);
  if (!read.ok) return refused('import_rejected', `the model's images could not be read: ${read.message}`);
  keepKnownPictures(job.place, r.digest, read.images);
  const files = [r.hashed];
  const pictures = read.images.map((image): ModelPicture => {
    const mode = modeOf(image);
    const lossless = mode !== null && image.mime !== 'image/png' ? losslessBeside(job.place, job.folder, image) : null;
    if (lossless !== null) files.push(lossless.file.hashed);
    return { index: image.index, name: image.name, mime: image.mime, mode, digest: lossless?.file.digest ?? sha256HexNative(image.bytes), byteLength: lossless?.file.bytes.length ?? image.bytes.length, lossless: lossless?.path ?? null };
  });
  return { ok: true, digest: r.digest, byteLength: r.bytes.length, pictures, bones, files: kept(files) };
}

/** The import settings a model's file brings (`asks` null: none), with the pictures its graph materials draw. */
export function readAsks(job: { place: ImportPlace; source: ModelSource }): { ok: true; digest: string; asks: ModelAsks | null; files: HashedFile[] } | Refused {
  const r = readModelSource(job.place, job.source);
  return r.ok ? { ok: true, digest: r.digest, asks: modelAsksOf(r.bytes), files: kept([r.hashed]) } : r;
}

/** Why a job stops when the model is no longer the file that was read. */
const changedMeanwhile = (source: ModelSource): Refused => refused('asset_source_changed', `${'path' in source ? source.path : 'the model'} changed while it was imported; import it again`);

/**
 * Write pictures of a model as files of the game folder: new ones (never over another file), or in the place of the file
 * that holds `over` (its bytes are held). `why`: one that could not be written.
 */
export function writePictures(job: { place: ImportPlace; source: ModelSource; digest: string; pictures: readonly { index: number; path: string; over?: string }[] }): { ok: true; pictures: { index: number; written: boolean; why?: string }[]; files: HashedFile[] } | Refused {
  const r = readModelSource(job.place, job.source);
  if (!r.ok) return r;
  if (r.digest !== job.digest) return changedMeanwhile(job.source);
  const read = readGlbImages(r.bytes);
  if (!read.ok) return refused('import_rejected', read.message);
  const byIndex = new Map(read.images.map((i) => [i.index, i]));
  const files: (HashedFile | null)[] = [];
  const pictures = job.pictures.map((p) => {
    const { bytes } = byIndex.get(p.index)!;
    const w = p.over === undefined ? writeNewGameFile(job.place, p.path, bytes) : replaceGameFolderFile(job.place, p.path, bytes, p.over);
    if (!w.ok) return { index: p.index, written: false, why: w.error.message ?? w.error.code };
    files.push(w.file);
    return { index: p.index, written: w.written };
  });
  return { ok: true, pictures, files: kept(files) };
}

/** The file a model was converted from, and by what (`lods`: the shares its levels were generated at; absent: it has none of them). */
export interface ModelConvertedFrom {
  format: 'glb' | 'fbx';
  sourceDigest: string;
  sourceByteLength: number;
  sourcePath?: string;
  converter: { name: string; version: string };
  lods?: number[];
}

/** The facts a converted model's publish records. */
export interface ConvertedModelFacts extends Facts {
  convertedFrom: ModelConvertedFrom;
}

/** A converted model kept (null: it was to be kept with levels alone and got none), and what came of its levels (absent: none were asked for). */
type KeptModel = { ok: true; model: ConvertedModelFacts | null; lods?: GlbLodOutcome; file: HashedFile | null } | Refused;

/**
 * Keep a converted model (`glb`, made from the file `from` names) in the import cache, inspected, with its levels
 * generated at the shares `lods`. One none can be made of, or that the importer refuses with them (over its triangle
 * limit), is kept `without` them, unless `exact`: it is made again as it was recorded, or not at all.
 */
async function keepModel(place: ImportPlace, from: ModelConvertedFrom, glb: Uint8Array, how: { lods: readonly number[] | null; without: boolean; exact?: boolean }): Promise<KeptModel> {
  let came: { lods?: GlbLodOutcome } = {};
  const keep = (bytes: Uint8Array, facts: Facts, lods: readonly number[] | null): KeptModel => {
    const convertedFrom = { ...from, ...(lods !== null ? { lods: [...lods] } : {}) };
    const w = keepImported(place, importKeyOfConverted(convertedFrom), bytes);
    return w.ok ? { ok: true, model: { ...facts, convertedFrom }, ...came, file: w.file } : refused(w.error.code, `the converted model could not be stored: ${w.error.message ?? w.error.code}`);
  };
  const notAccepted = (r: Refused): Refused => refused(r.code, `the converted model was not accepted: ${r.message}`);
  if (how.lods !== null) {
    const { glb: leveled, report } = generateGlbLods(glb, await loadMeshSimplifier(), how.lods);
    came = { lods: report };
    if (leveled !== null) {
      const facts = factsOfBytes(leveled, 'model');
      if (!('code' in facts)) return keep(leveled, facts, how.lods);
      if (how.exact === true) return notAccepted(facts);
      came = { lods: { error: `the model with its generated levels was not accepted: ${facts.message}` } };
    } else if (how.exact === true) return refused('conversion_failed', `its levels of detail could not be made again${'error' in report ? ` (${report.error})` : ''}`);
  }
  if (!how.without) return { ok: true, model: null, ...came, file: null };
  const facts = factsOfBytes(glb, 'model');
  return 'code' in facts ? notAccepted(facts) : keep(glb, facts, null);
}

/**
 * The model file converted: the pictures in `taken` replaced by one-pixel
 * stand-ins, then its levels generated, kept in the import cache and
 * inspected. `model` null: nothing to convert (the file is published as it
 * is; `lods` says why no level was made). A model the importer refuses with
 * its levels comes in without them, unless `exact` (it is made again as it
 * was recorded).
 */
export async function convertModel(job: {
  place: ImportPlace;
  source: ModelSource;
  digest: string;
  taken: readonly number[];
  lods: readonly number[] | null;
  exact?: boolean;
  converter?: { name: string; version: string };
}): Promise<{ ok: true; model: ConvertedModelFacts | null; lods?: GlbLodOutcome; files: HashedFile[] } | Refused> {
  const r = readModelSource(job.place, job.source);
  if (!r.ok) return r;
  if (r.digest !== job.digest) return changedMeanwhile(job.source);
  const read = readGlbImages(r.bytes);
  if (!read.ok) return refused('conversion_failed', read.message);
  const taken = new Set(job.taken);
  if (taken.size > 0) keepKnownPictures(job.place, r.digest, read.images);
  const stripped = taken.size > 0 ? stripGlbImages(r.bytes, read.images, taken) : r.bytes;
  if (stripped === null) return refused('conversion_failed', "the file's binary layout shares an image's bytes with other data: the images stay inside");
  const from: ModelConvertedFrom = {
    format: 'glb',
    sourceDigest: r.digest,
    sourceByteLength: r.bytes.length,
    ...('path' in job.source ? { sourcePath: job.source.path } : {}),
    converter: { ...(job.converter ?? TEXTURE_EXTRACT) },
  };
  const made = await keepModel(job.place, from, stripped, { lods: job.lods, without: taken.size > 0, exact: job.exact });
  if (!made.ok) return made;
  const { file, ...rest } = made;
  return { ...rest, files: kept([r.hashed, file]) };
}

/**
 * The GLB a converter made of another format's file (Blender's of an FBX) kept in the import cache, inspected, with
 * the levels its import wants. `glb`: its bytes, or the digest of those the cache holds already, without levels.
 */
export async function keepConverted(job: { place: ImportPlace; from: ModelConvertedFrom; glb: { bytes: Uint8Array } | { digest: string }; lods: LodsWanted; exact?: boolean }): Promise<{ ok: true; model: ConvertedModelFacts; lods?: GlbLodOutcome; files: HashedFile[] } | Refused> {
  const glb = 'bytes' in job.glb ? job.glb.bytes : importedFile(job.place, importKeyOfConverted(job.from), job.glb.digest)?.bytes;
  if (glb === undefined) return refused('asset_source_missing', 'the import cache does not hold the converted model');
  const made = await keepModel(job.place, job.from, glb, { lods: lodShares(job.lods, () => hasBones(glb)), without: true, exact: job.exact });
  if (!made.ok) return made;
  const { file, model, ...rest } = made;
  return { ...rest, model: model!, files: kept([file]) };
}

// ---- what an encoder made ------------------------------------------------------

/** Keep what a converter made (an encoder's KTX2) in the import cache, inspected. */
export function keepMade(job: { place: ImportPlace; key: ImportKey; bytes: Uint8Array; kind: AssetKind }): { ok: true; facts: Facts; files: HashedFile[] } | Refused {
  const facts = factsOfBytes(job.bytes, job.kind);
  if ('code' in facts) return facts;
  const w = keepImported(job.place, job.key, job.bytes);
  return w.ok ? { ok: true, facts, files: kept([w.file]) } : refused(w.error.code, w.error.message ?? w.error.code);
}

/** What the import cache holds of an earlier conversion of the same bytes with the same settings, inspected (`facts` null: nothing). */
export function keptMade(job: { place: ImportPlace; key: ImportKey; kind: AssetKind }): { ok: true; facts: Facts | null; files: HashedFile[] } | Refused {
  const found = keptImported(job.place, job.key);
  if (found === null) return { ok: true, facts: null, files: [] };
  const facts = factsOfBytes(found.bytes, job.kind);
  return { ok: true, facts: 'code' in facts ? null : facts, files: kept([found.hashed]) };
}

// ---- what a model's import also makes ------------------------------------------

/** A model file as it is played, located by the session: the game folder's, or the import cache's when it was converted. */
interface LocatedModel {
  place: ImportPlace;
  real: string;
  digest: string;
}

/** A model's texture texels for its stamp's alphas (the importer's caps bound its images). */
export const stampImageDecode: StampImageDecode = (bytes) => decodeTextureRgba(bytes, KTX2_IMAGE_PIXELS_MAX);

/** Keep what `make` makes of a model file in the import cache, unless it is there; `made` false: the model has nothing to make it of. */
async function productOf<R extends { ok: true; bytes: Uint8Array | null; notes?: string[] }>(job: LocatedModel, key: ImportKey, make: (glb: Uint8Array) => R | { ok: false; message: string } | Promise<R | { ok: false; message: string }>): Promise<{ ok: true; made: boolean; notes: string[]; files: HashedFile[] } | Refused> {
  if (holdsImported(job.place, key)) return { ok: true, made: true, notes: [], files: [] };
  const file = readWholeFile(job.real);
  if (file === null) return refused('asset_source_missing', 'the model file could not be read');
  if (file.digest !== job.digest) return refused('asset_source_changed', 'the model file changed meanwhile');
  const made = await make(file.bytes);
  if (!made.ok) return refused('conversion_failed', made.message);
  const notes = made.notes ?? [];
  if (made.bytes === null) return { ok: true, made: false, notes, files: [] };
  const w = keepImported(job.place, key, made.bytes);
  return w.ok ? { ok: true, made: true, notes, files: kept([w.file]) } : refused(w.error.code, w.error.message ?? w.error.code);
}

/** A model file's distance-field bricks, the lighting tracer's shape of it. */
export const modelBricks = (job: LocatedModel) => productOf(job, modelBricksKey(job.digest), modelBricksBlob);
/** A model file's prop stamp, the cells its static objects write into a voxel world. */
export const modelStamp = (job: LocatedModel) => productOf(job, propStampKey(job.digest), (glb) => propStampBlob(glb, stampImageDecode));

/** What a job answers. `files` are the ones of the project's folders it read or wrote, and the project is told of them: nothing else goes by that name. */
type JobAnswer = Refused | { readonly ok: true; readonly files?: readonly HashedFile[] };

/** Every job a thread runs, by name. */
export const ASSET_JOBS = { inspectFile, readSource, hashFiles, readModel, knownPictures, readAsks, writePictures, convertModel, keepConverted, keepMade, keptMade, modelBricks, modelStamp, findReceipts, heldFiles, holdFetched, holdFiles, placeFiles, folderFiles, modelNames, piecesOfModel, readDelivery } as const satisfies Readonly<Record<string, (job: never) => JobAnswer | Promise<JobAnswer>>>;
export type AssetJobs = typeof ASSET_JOBS;
export type AssetJobName = keyof AssetJobs;
export type AssetJobInput<K extends AssetJobName> = Parameters<AssetJobs[K]>[0];
export type AssetJobResult<K extends AssetJobName> = Awaited<ReturnType<AssetJobs[K]>>;

/** Run a job by name; one that throws answers a refusal, so one unreadable file never stops the others. */
export async function runAssetJob<K extends AssetJobName>(job: K, input: AssetJobInput<K>): Promise<AssetJobResult<K> | Refused> {
  try {
    return (await ASSET_JOBS[job](input as never)) as AssetJobResult<K>;
  } catch (e) {
    return refused('import_failed', e instanceof Error ? e.message : String(e));
  }
}
