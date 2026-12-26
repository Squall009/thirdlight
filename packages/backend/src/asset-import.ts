/**
 * Importing files where they are in the game folder: each inspected as it is,
 * converted from FBX, or encoded to KTX2, with the facts its publish records.
 * The work runs on the import threads and the encoder's, so a caller hands
 * over as many files as it has and waits for them together.
 *
 * What a conversion made is kept in the import cache by the file's bytes, the
 * converter and its settings, and looked for there first: the same picture in
 * twenty models, an import undone and made again, or a file moved away and
 * back is encoded once.
 *
 * One server's projects import side by side: every job says whose it is, and
 * whatever they share (the threads, the pictures read ahead of them, the
 * Blenders) goes next to the project with the fewest running.
 */
import { MAX_CONVERTED_SOURCE_BYTES } from '@thirdlight/project-model/limits';
import { taskLimiter } from '@thirdlight/shared';
import { importKeyOfConverted, type HashedFile, type ImportPlace, type WorkspaceService } from '@thirdlight/workspace';
import { readGameFolderFile } from '@thirdlight/workspace/import-files';

import type { AssetJobInput, AssetJobName, AssetJobResult, AssetKind, Facts, ModelConvertedFrom, ModelSource, Refused } from './asset-jobs';
import type { AssetWorkers } from './asset-workers';
import type { FbxConverter } from './fbx';
import type { ModelAsks } from './glb-graph-materials';
import type { GlbLodOutcome, LodsWanted } from './glb-lods';
import { sourceFormat } from './image-decode';
import { KTX2_ENCODER, projectEncoder, type Ktx2Mode, type TextureEncoder } from './texture-encode';

/** A version made from a file by a converter: how, and from which bytes. */
export interface ConvertedFrom {
  format: string;
  sourceDigest: string;
  sourceByteLength: number;
  sourcePath: string;
  converter: { name: string; version: string };
  encoding?: Ktx2Mode;
}

export interface Converted {
  ok: true;
  convertedFrom: ConvertedFrom | ModelConvertedFrom;
  facts: Facts;
  /** What came of a model's levels of detail (absent: it was to have none). */
  lods?: GlbLodOutcome;
}

/** What an import gives a model it converts from another format. */
export interface ModelWanted {
  readonly lods: LodsWanted;
  /** With these levels or not at all: the model is made again as its version records it. */
  readonly exact?: boolean;
}

/** A file imported: what its publish records, and what came of the levels of a model converted from another format. */
export type ImportedFile = { ok: true; args: Record<string, unknown>; facts: Facts; lods?: GlbLodOutcome } | Refused;

export interface AssetImportDeps {
  readonly service: WorkspaceService;
  readonly workers: AssetWorkers;
  readonly fbx?: FbxConverter;
  readonly textureEncoder?: TextureEncoder;
}

const refused = (code: string, message: string): Refused => ({ ok: false, code, message });

/** The publish args of inspected facts. */
export function factsArgs(f: Facts): Record<string, unknown> {
  return { sourceDigest: f.sourceDigest, sourceByteLength: f.sourceByteLength, importRecipe: f.importRecipe, metrics: f.metrics, ...(f.skin !== undefined ? { skin: f.skin } : {}) };
}

export function createAssetImport(deps: AssetImportDeps) {
  const { service, workers } = deps;
  const encoder = deps.textureEncoder;
  // A picture's bytes are read when an encoder thread is about to be free, not all at once.
  const encodeSlot = taskLimiter((encoder?.parallelism ?? 1) + 1);
  /** The encodes running now, by project, bytes and encoding. */
  const encoding = new Map<string, Promise<{ ok: true; format: string; byteLength: number; facts: Facts } | Refused>>();

  /** Run a job in the project's folders; the files it read or wrote are known to the project from then on. */
  async function run<K extends AssetJobName>(projectId: string, job: K, input: Omit<AssetJobInput<K>, 'place'>, options: { holds?: number; transfer?: ArrayBuffer[] } = {}): Promise<AssetJobResult<K> | Refused> {
    const place = service.importPlace(projectId);
    if (place === null) return refused('project_unavailable', 'the project cannot be opened');
    const r = await workers.run(projectId, job, { place, ...input } as unknown as AssetJobInput<K>, options);
    const files = (r as { ok: boolean; files?: readonly HashedFile[] }).files;
    if (r.ok && files !== undefined && files.length > 0) service.rememberHashedFiles(projectId, files);
    return r;
  }

  async function encodeNow(projectId: string, place: ImportPlace, path: string, digest: string | undefined, mode: Ktx2Mode): Promise<{ ok: true; format: string; byteLength: number; facts: Facts } | Refused> {
    const read = readGameFolderFile(place, path, MAX_CONVERTED_SOURCE_BYTES);
    if (!read.ok) return refused(read.error.code, read.error.message ?? read.error.code);
    if (digest !== undefined && read.digest !== digest) return refused('asset_source_changed', `${path} changed while it was imported; import it again`);
    if (read.hashed !== null) service.rememberHashedFiles(projectId, [read.hashed]);
    const source = { byteLength: read.bytes.length };
    const key = importKeyOfConverted({ format: 'png', sourceDigest: read.digest, sourceByteLength: read.bytes.length, converter: { ...KTX2_ENCODER }, encoding: mode });
    const format = sourceFormat(read.bytes);
    if (format !== null && format !== 'ktx2') {
      const had = await run(projectId, 'keptMade', { key, kind: 'texture' });
      if (had.ok && had.facts !== null) return { ok: true, format, ...source, facts: had.facts };
    }
    const encoded = await projectEncoder(encoder!, projectId).encode(read.bytes, mode);
    if (!encoded.ok) return refused('conversion_failed', encoded.message);
    const made = await run(projectId, 'keepMade', { key, bytes: encoded.ktx2, kind: 'texture' }, { holds: encoded.ktx2.length, transfer: [encoded.ktx2.buffer as ArrayBuffer] });
    return made.ok ? { ok: true, format: encoded.source.format, ...source, facts: made.facts } : made;
  }

  /** Encode a picture of the game folder to KTX2 (`digest`: the bytes it must still hold); the same bytes asked for twice are encoded once. */
  async function encodePicture(projectId: string, path: string, mode: Ktx2Mode, digest?: string): Promise<Converted | Refused> {
    if (encoder === undefined) return refused('converter_unavailable', 'KTX2 encoding is not available on this server');
    const place = service.importPlace(projectId);
    if (place === null) return refused('project_unavailable', 'the project cannot be opened');
    let now = digest;
    if (now === undefined) {
      const src = await run(projectId, 'readSource', { path });
      if (!src.ok) return src;
      now = src.digest;
    }
    const id = `${projectId}|${now}|${mode}`;
    let made = encoding.get(id);
    if (made === undefined) {
      made = encodeSlot(() => encodeNow(projectId, place, path, now, mode), projectId);
      encoding.set(id, made);
      void made.finally(() => encoding.delete(id)).catch(() => undefined);
    }
    const r = await made;
    if (!r.ok) return r;
    return { ok: true, convertedFrom: { format: r.format, sourceDigest: now, sourceByteLength: r.byteLength, sourcePath: path, converter: { ...KTX2_ENCODER }, encoding: mode }, facts: r.facts };
  }

  async function convertFbx(projectId: string, path: string, wanted: ModelWanted): Promise<Converted | Refused> {
    const fbx = deps.fbx;
    if (fbx === undefined) return refused('converter_unavailable', 'FBX import needs Blender on the server (THIRDLIGHT_BLENDER)');
    const src = await run(projectId, 'readSource', { path });
    if (!src.ok) return src;
    if (src.real === null) return refused('asset_source_changed', `${path} changed while it was read; import it again`);
    const converted = await fbx.convert(projectId, { path: src.real });
    if (!converted.ok) return refused(converted.code, converted.message);
    if (service.gameFileDigest(projectId, path) !== src.digest) return refused('asset_source_changed', `${path} changed while it was converted; the next check imports it`);
    const from: ModelConvertedFrom = { format: 'fbx', sourceDigest: src.digest, sourceByteLength: src.byteLength, sourcePath: path, converter: { name: 'blender', version: converted.blenderVersion } };
    const made = await run(projectId, 'keepConverted', { from, glb: { bytes: converted.glb }, ...wanted }, { holds: converted.glb.length });
    if (!made.ok) return made;
    const { convertedFrom, ...facts } = made.model;
    return { ok: true, convertedFrom, facts, ...(made.lods !== undefined ? { lods: made.lods } : {}) };
  }

  /** The publish args of a file inspected as it is. */
  async function inspectFile(projectId: string, path: string, kind: AssetKind, byteLength?: number): Promise<ImportedFile> {
    const r = await run(projectId, 'inspectFile', { path, kind }, { ...(byteLength !== undefined ? { holds: byteLength } : {}) });
    return r.ok ? { ok: true, args: { sourcePath: path, ...factsArgs(r.facts) }, facts: r.facts } : r;
  }

  /**
   * Import a file where it is: the args a `publishAsset` (or a folder import)
   * records. An FBX is converted to GLB (with the levels of detail `model`
   * wants), a PNG, JPEG or WebP with a KTX2 setting encoded, anything else
   * inspected as it is.
   */
  async function importFile(projectId: string, path: string, kind: AssetKind, options: { ktx2?: Ktx2Mode; byteLength?: number; model?: ModelWanted } = {}): Promise<ImportedFile> {
    const converted = kind === 'model' && /\.fbx$/i.test(path) ? await convertFbx(projectId, path, options.model ?? { lods: null }) : kind === 'texture' && options.ktx2 !== undefined && /\.(png|jpe?g|webp)$/i.test(path) ? await encodePicture(projectId, path, options.ktx2) : null;
    if (converted === null) return inspectFile(projectId, path, kind, options.byteLength);
    return converted.ok ? { ok: true, args: { convertedFrom: converted.convertedFrom, ...factsArgs(converted.facts) }, facts: converted.facts, ...(converted.lods !== undefined ? { lods: converted.lods } : {}) } : converted;
  }

  /** The import settings a model's file brings (null: none, no readable GLB, or no longer the bytes `digest` names). */
  async function modelAsks(projectId: string, source: ModelSource, digest?: string): Promise<ModelAsks | null> {
    const r = await run(projectId, 'readAsks', { source });
    return r.ok && (digest === undefined || r.digest === digest) ? r.asks : null;
  }

  return { run, modelAsks, encodes: encoder !== undefined, encodePicture, importFile };
}

export type AssetImport = ReturnType<typeof createAssetImport>;
