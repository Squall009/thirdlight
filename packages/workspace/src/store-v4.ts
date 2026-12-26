/**
 * Storage version 4 — a project is several files.
 *
 *   project.json            manifest schemaVersion 8 (id, name, engine, createdAt,
 *                           the one-time upgrades it has had;
 *                           a 6 or a 7 is upgraded on open, older ones are refused)
 *   content.json            { storageVersion: 5, type: "project-content", projectId,
 *                             revision, content (the project-wide settings), retry }
 *   <game folder>/…/<name>.<kind>.json   one project resource each (prefab,
 *                             material, behavior, …, environment preset;
 *                             resource-files.ts)
 *   <game folder>/…/<file>.tlasset       each asset's sidecar, holding its record
 *   scenes/<sceneId>.json   { storageVersion: 4, type: "scene", projectId,
 *                             scene (schemaVersion 4), retry }; a scene the
 *                             user placed elsewhere is <game folder>/…/<name>.scene.json
 *                             (the same format, found by its scene id)
 *   .thirdlight/journal.json   only while a multi-file transaction is in flight
 *
 * - The project revision is the highest `revision` of its files; every write
 *   stamps the files it writes with the new project revision.
 * - A transaction writes the files that changed: one scene, or the content
 *   file, or both (and creates/removes a scene file when the scene index
 *   changes), and the resource files whose records changed (a command that
 *   writes resources and no scene writes content.json too: it carries the
 *   revision and the retry record; resource files carry neither). One file is written with the atomic procedure `W` directly;
 *   several go through a redo journal: the journal (every new file's full
 *   bytes, or a removal) is made durable first — that is the commit point —
 *   then the files are written and the journal removed. A journal left by a
 *   crash is completed (rolled forward) before the project is read.
 * - Retry records live in the files a transaction wrote; the project's
 *   record map is the union over its files. The retry block names its record
 *   format (`recordVersion` 2: a record also stores the acked `sceneId`); a block without the key (version 1) is still read.
 * - External changes to the project folder's own files are detected per file
 *   (a changed or missing file): the foreign bytes are snapshotted and writes
 *   pause. The game folder's files (resources, sidecars, scenes placed there)
 *   are the file check's: it follows moves, adopts new files and reloads
 *   changed resources as commands (`resource-check.ts`).
 *
 * Validation is the model's (`validateProjectV4`); nothing here repairs data.
 * A schemaVersion 6 or 7 project is upgraded by the model's pure
 * `upgradeSceneModel` (a 6) and `upgradeToSchema8` before it is validated
 * (the open writes the result back); an older one is refused untouched
 * (`refusedProjectSchemaMessage`).
 */

import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

import {
  migrateProjectV3ToV4,
  PROJECT_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION_SCENE_CAMERA,
  isUpgradedProjectSchemaVersion,
  upgradeToSchema8,
  pendingSchema8Steps,
  withRecordedSteps,
  SCHEMA_8_STEPS,
  type Schema8Step,
  isRefusedProjectSchemaVersion,
  refusedProjectSchemaMessage,
  upgradeSceneModel,
  upgradeAudioAssets,
  upgradeBuiltInGrime,
  upgradeVertexLocalLights,
  canonicalLoadable,
  type LoadableEntry,
  parseDocumentBytes,
  serializeCanonical,
  validateContentV3,
  validateProjectV4,
  validateSceneV3,
  type ContentCatalogV3,
  type ContentCatalogV4,
  type Manifest,
  type ProjectManifestV2,
  type SceneV3,
  type SceneEnvironment,
  type SceneV4,
  type BlockChunk,
  type BlockLayerData,
  ID_RE,
  NEW_PROJECT_ENVIRONMENT,
  NEW_PROJECT_SETTINGS,
} from '@thirdlight/project-model';

import { clearMissingTextures, type ClearedTexture } from './dangling-textures';
import { sha256HexNative } from './digest';
import { readsBack, RETRY_RECORD_VERSION, RETRY_RETENTION, validateRetryBlock, type DroppedRetryRecord, type RetryRecord } from './envelope';
import { snapshotForeignBytes } from './recovery';
import { pointerSegment, type LoadDetail, type UnavailableReason } from './errors';
import { writeAtomic, type WriteOps } from './write';
import { CHUNK_FILE_OPTIONAL_KEYS, CHUNK_REL_RE, CHUNK_TEMP_RE, chunkRel, readBinaryChunkFile, SCENE_CHUNK_FORMAT_KEY, sceneChunkFormat, type ChunkFileFormat } from './chunk-files';
import { flushPending, journalInFlight, nextJournalName, scheduleFlush } from './journal-flush';
import { layoutProjectJson } from './project-json';
import { fileOfRecord, parseSidecar, PROJECT_OWN_ENTRIES, SIDECAR_FORMAT_PRE_ADDRESS, sidecarBytes, sidecarOf, sidecarPath, type RecordLike } from './asset-files';
import { ENV_PRESETS, gamePathOf, gameRel, isResourcePath, SIDECAR_SUFFIX, parseResourceFile, recordsOfKind, RESOURCE_KINDS, RESOURCE_LISTS, resourceFileBytes, resourceStem, scanResourceFiles, defaultResourcePath, type ResourceLoading } from './resource-files';

export const CONTENT_REL = 'content.json';
export const MANIFEST_REL_V4 = 'project.json';
/** The journal an older build wrote (one at a time); journals are numbered now (`journal-<n>.json`). */
export const JOURNAL_NAME = 'journal.json';
const JOURNAL_FILE_RE = /^journal(?:-(\d{1,15}))?\.json$/;
export const sceneRel = (sceneId: string): string => `scenes/${sceneId}.json`;

const CONTENT_FILE_KEYS = ['storageVersion', 'type', 'projectId', 'revision', 'content', 'retry'] as const;
const SCENE_FILE_KEYS = ['storageVersion', 'type', 'projectId', 'scene', 'retry'] as const;
/** A scene file lists its block chunk files and names their form (only when it has some; chunk-files.ts). */
const SCENE_FILE_OPTIONAL_KEYS = ['blockChunks', SCENE_CHUNK_FORMAT_KEY] as const;
const CHUNK_FILE_KEYS = ['storageVersion', 'type', 'projectId', 'sceneId', 'entityId', 'cx', 'cz', 'palette', 'columns'] as const;

/*
 * One block-layer chunk per file (chunk-files.ts). The scene file lists
 * the chunk files it owns (`blockChunks`, the index) and carries the
 * revision and the retry records: every change to a scene's cells rewrites
 * its scene file and the chunk files that changed, in one transaction.
 */
export { chunkDirRel, chunkFileBytes, chunkRel, isChunkRel, sceneChunkFiles, type ChunkFileFormat } from './chunk-files';

/** A file as this backend last wrote or loaded it. */
export interface KnownFile {
  bytes: Uint8Array;
  hash: string;
}

/** The whole v4 project as the session holds it. */
export interface V4State {
  manifest: ProjectManifestV2;
  content: ContentCatalogV4;
  /** By scene id, in index order. */
  scenes: Map<string, SceneV4>;
  /** The project revision (the highest file revision). */
  revision: number;
  /** The last known bytes of every project file (relative path → bytes, hash). */
  files: Map<string, KnownFile>;
  /** The retry records each file carries. */
  fileRecords: Map<string, RetryRecord[]>;
  /** Where each resource file is in the game folder: content list → record id → path. */
  resourcePaths: ResourcePaths;
  /** Each scene's file key: `scenes/<id>.json` in the project folder, or `@game/…` (a scene placed in the game folder). */
  scenePaths: ReadonlyMap<string, string>;
  /**
   * Where a resource or scene a command removed was (`formerKey`): the undo
   * of the removal, or the redo of a create, writes it back there.
   */
  formerPaths?: ReadonlyMap<string, string>;
}

/** Content list → record id → the resource file's path in the game folder. */
export type ResourcePaths = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** The key of a resource (by its content list) or a scene (`scene`) in `formerPaths` and placements. */
export function formerKey(list: string, id: string): string {
  return `${list}\u0000${id}`;
}

/** A scene's file key (its own file wherever it is, else the project folder's default). */
export function sceneRelOf(state: Pick<V4State, 'scenePaths'>, sceneId: string): string {
  return state.scenePaths.get(sceneId) ?? sceneRel(sceneId);
}

/** A file key as a person reads it: a game-folder path, or the project folder's own path. */
export function displayPathOf(rel: string): string {
  return gamePathOf(rel) ?? rel;
}

/** What the game-folder walk leaves out: a data-root project's own entries, or a folder project's project subfolder. */
export function projectOwnSkip(dir: string, gameRoot: string): (abs: string, rel: string) => boolean {
  return gameRoot === dir ? (_abs: string, rel: string): boolean => !rel.includes('/') && PROJECT_OWN_ENTRIES.has(rel) : (abs: string): boolean => abs === dir;
}

/** The `content.json` format that keeps the project-wide settings only (the resources are files). */
export const CONTENT_STORAGE_VERSION = 5;

/**
 * The content block without what is stored in files of its own (what
 * `content.json` holds): the resource lists, and each asset record that has
 * a file (its sidecar holds it). An asset whose bytes are stored, not a file,
 * stays in `content.json`.
 */
export function projectWidePart(content: ContentCatalogV4): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(content)) {
    // The resource lists, and the resources' addresses and labels, are the resource files.
    if (RESOURCE_LISTS.has(key) || key === LOADABLE_KEY) continue;
    out[key] = key === 'assets' ? storedAssets(content.assets) : key === 'environment' ? environmentPart(content.environment) : value;
  }
  return out;
}

/** The environment as `content.json` keeps it: each preset is its own file, the list keeps their order (their ids). */
const environmentCache = new WeakMap<object, unknown>();
function environmentPart(env: ContentCatalogV4['environment']): unknown {
  if (env === undefined || env.presets === undefined) return env;
  let out = environmentCache.get(env);
  if (out === undefined) {
    out = { ...env, presets: env.presets.map((p) => p.presetId) };
    environmentCache.set(env, out);
  }
  return out;
}

/** The asset records whose bytes are stored (no file, so no sidecar), kept once per list. */
const storedCache = new WeakMap<object, readonly unknown[]>();
function storedAssets(assets: ContentCatalogV4['assets']): readonly unknown[] {
  let out = storedCache.get(assets);
  if (out === undefined) {
    out = (assets as unknown as RecordLike[]).filter((a) => fileOfRecord(a) === null);
    storedCache.set(assets, out);
  }
  return out;
}

/** An asset record's sidecar write (null: its bytes are stored, it has no file). */
export function sidecarWrite(record: RecordLike): FileWrite | null {
  const file = fileOfRecord(record);
  if (file === null) return null;
  return { rel: gameRel(sidecarPath(file)), bytes: sidecarBytes(sidecarOf(record)) };
}

/**
 * The pre-write baseline with the sidecars a transaction writes but the
 * project does not track yet (an older sidecar without its record, one that
 * came with a file imported from elsewhere): what is on disk may be
 * replaced, since the record the transaction writes is the truth.
 */
export function withUntrackedSidecars(ops: WriteOps, dir: string, gameRoot: string, known: ReadonlyMap<string, KnownFile>, writes: readonly FileWrite[]): ReadonlyMap<string, KnownFile> {
  let out: Map<string, KnownFile> | null = null;
  for (const w of writes) {
    if (known.has(w.rel) || !isSidecarRel(w.rel)) continue;
    try {
      const bytes = ops.readFile(absOf(dir, gameRoot, w.rel));
      out ??= new Map(known);
      out.set(w.rel, { bytes, hash: sha256HexNative(bytes) });
    } catch {
      // absent: a new sidecar
    }
  }
  return out ?? known;
}

/** Whether a file key is an asset's sidecar in the game folder. */
export function isSidecarRel(rel: string): boolean {
  return rel.endsWith(SIDECAR_SUFFIX) && gamePathOf(rel) !== null;
}

/** Where a file key is on disk: a project file under the project folder, a resource under the game folder. */
export function absOf(dir: string, gameRoot: string, rel: string): string {
  const game = gamePathOf(rel);
  return game === null ? join(dir, rel) : join(gameRoot, ...game.split('/'));
}

/** The content block key of the resources' addresses and labels (their files hold them). */
export const LOADABLE_KEY = 'loadable';

/** Each resource's address and labels by `kind:id` (the content block's `loadable` entries). */
export function loadingByKey(content: unknown): ReadonlyMap<string, ResourceLoading> {
  const list = (content as { loadable?: LoadableEntry[] } | null)?.loadable ?? [];
  // Once per list (a list is replaced, never changed in place): every command indexes against it.
  const known = loadingOf.get(list);
  if (known !== undefined) return known;
  const out = new Map<string, ResourceLoading>();
  for (const e of list) out.set(`${e.kind}:${e.id}`, { ...(e.address !== undefined ? { address: e.address } : {}), ...(e.labels !== undefined ? { labels: e.labels } : {}) });
  if (Object.isFrozen(list)) loadingOf.set(list, out);
  return out;
}
const loadingOf = new WeakMap<object, ReadonlyMap<string, ResourceLoading>>();

/** The resource files of a content block (the records of every resource list, and each asset's sidecar), at their known paths or new default ones. */
export function resourceFilesOf(content: ContentCatalogV4, paths: ResourcePaths): { writes: FileWrite[]; paths: Map<string, Map<string, string>> } {
  const writes: FileWrite[] = [];
  for (const a of content.assets as unknown as RecordLike[]) {
    const w = sidecarWrite(a);
    if (w !== null) writes.push(w);
  }
  const out = new Map<string, Map<string, string>>();
  const loading = loadingByKey(content);
  for (const k of RESOURCE_KINDS) {
    const list = recordsOfKind(content, k);
    const byId = new Map<string, string>();
    out.set(k.list, byId);
    if (list === undefined) continue;
    for (const record of list) {
      const id = String(record[k.idKey]);
      const path = paths.get(k.list)?.get(id) ?? defaultResourcePath(k, id);
      byId.set(id, path);
      writes.push({ rel: gameRel(path), bytes: resourceFileBytes(k, id, record, loading.get(`${k.kind}:${id}`)) });
    }
  }
  return { writes, paths: out };
}

// ---- bytes ---------------------------------------------------------------------

function jsonBytes(doc: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`);
}

export { layoutProjectJson };

function fileJsonBytes(doc: unknown): Uint8Array {
  return new TextEncoder().encode(`${layoutProjectJson(doc)}\n`);
}

/**
 * The largest command result a file's retry block holds. A file is written
 * whole with every edit to it, and a batch command's result names every item
 * it touched (megabytes for thousands of files): one that large answers its
 * retry from memory while the project is open. After a restart that retry is
 * refused as made on an older revision; it never runs a second time.
 */
export const RETRY_RESULT_FILE_BYTES_MAX = 64 * 1024;

/** Whether each record goes into its file (asked at every write of the file, worked out once). */
const stored = new WeakMap<RetryRecord, boolean>();

/** The retry block of a file, without the results too large for it and those the loader would not read back (`readsBack`). */
function retryBlockOf(projectId: string, records: readonly RetryRecord[]): { recordVersion: number; retention: number; records: readonly RetryRecord[] } {
  const goes = (r: RetryRecord): boolean => {
    let goesIn = stored.get(r);
    if (goesIn === undefined) {
      const text = JSON.stringify(r);
      goesIn = text.length <= RETRY_RESULT_FILE_BYTES_MAX && readsBack(JSON.parse(text), r.appliedRevision, projectId);
      stored.set(r, goesIn);
    }
    return goesIn;
  };
  return { recordVersion: RETRY_RECORD_VERSION, retention: RETRY_RETENTION, records: records.filter(goes) };
}

export function contentFileBytes(projectId: string, revision: number, content: ContentCatalogV4, records: readonly RetryRecord[]): Uint8Array {
  return fileJsonBytes({
    storageVersion: CONTENT_STORAGE_VERSION,
    type: 'project-content',
    projectId,
    revision,
    content: projectWidePart(content),
    retry: retryBlockOf(projectId, records),
  });
}

/** A scene file's bytes; `chunkFormat` is the form its chunk files are written in (named only when binary). */
export function sceneFileBytes(projectId: string, scene: SceneV4, records: readonly RetryRecord[], chunkFormat: ChunkFileFormat = 'json'): Uint8Array {
  const split = splitSceneBlocks(scene);
  return fileJsonBytes({
    storageVersion: 4,
    type: 'scene',
    projectId,
    scene: split.scene,
    ...(split.index.length > 0 ? { blockChunks: split.index, ...(chunkFormat === 'binary' ? { [SCENE_CHUNK_FORMAT_KEY]: 'binary' } : {}) } : {}),
    retry: retryBlockOf(projectId, records),
  });
}

/**
 * A scene as its file stores it (each layer entry without its chunks, every
 * other key kept as it is: the entries are a retired format, kept as read)
 * plus the chunk index.
 */
function splitSceneBlocks(scene: SceneV4): { scene: SceneV4; index: { entityId: string; cx: number; cz: number }[] } {
  if (scene.blocks === undefined || scene.blocks.length === 0) return { scene, index: [] };
  const index: { entityId: string; cx: number; cz: number }[] = [];
  const entries: BlockLayerData[] = [];
  for (const b of scene.blocks) {
    for (const c of b.chunks ?? []) index.push({ entityId: b.entityId, cx: c.cx, cz: c.cz });
    const { chunks: _chunks, ...rest } = b;
    entries.push(rest);
  }
  return { scene: { ...scene, blocks: entries }, index };
}

export function manifestV2Bytes(manifest: ProjectManifestV2): Uint8Array {
  const s = serializeCanonical(manifest as unknown as Parameters<typeof serializeCanonical>[0]);
  return s.ok ? s.bytes : jsonBytes(manifest);
}

// ---- reading -----------------------------------------------------------------

export type LoadV4Outcome =
  /**
   * `upgraded`: an older project read through the pure upgrades (not yet
   * written back; its notes); `resourceFiles`: its resources are still inside `content.json`
   * (a layout change only: `documents` says the documents changed too).
   */
  | {
      kind: 'loaded';
      state: V4State;
      upgraded?: { notes: string[]; documents?: true; resourceFiles?: true; manifest?: true };
      skipped?: { path: string; message: string }[];
      /** Retry records left out because their historical entities fail today's scene rules. */
      droppedRecords?: DroppedRetryRecord[];
      /** The assets read from sidecars written before the record held the address (id → the address beside it, or null). */
      preAddressSidecars?: Map<string, string | null>;
      /** Texture references to assets the project does not have, left out of their materials (`missingTextures`). */
      clearedTextures?: ClearedTexture[];
    }
  | { kind: 'blocked'; reason: UnavailableReason; errors: readonly LoadDetail[]; count: number };

function blocked(reason: UnavailableReason, errors: LoadDetail[]): LoadV4Outcome {
  return { kind: 'blocked', reason, errors: errors.slice(0, 10), count: errors.length };
}

/** One project file as a JSON object; what is wrong with it is told under its `name` (its path from the project's or the game's folder). */
function readJson(ops: WriteOps, path: string, name: string): { ok: true; value: Record<string, unknown>; bytes: Uint8Array } | { ok: false; missing: boolean; error: LoadDetail } {
  let bytes: Uint8Array;
  try {
    bytes = ops.readFile(path);
  } catch (e) {
    const missing = (e as { code?: string }).code === 'ENOENT' || !ops.fileExists(path);
    return { ok: false, missing, error: { code: 'envelope_invalid', path: '', message: `${name} is ${missing ? 'missing' : 'unreadable'}`, expected: 'a readable project file' } };
  }
  const parsed = parseDocumentBytes(bytes);
  if (!parsed.ok) return { ok: false, missing: false, error: { ...(parsed.error as LoadDetail), message: `${name}: ${parsed.error.message}` } };
  if (typeof parsed.value !== 'object' || parsed.value === null || Array.isArray(parsed.value)) {
    return { ok: false, missing: false, error: { code: 'envelope_invalid', path: '', message: `${name} is not a JSON object`, expected: 'object' } };
  }
  return { ok: true, value: parsed.value as Record<string, unknown>, bytes };
}

function checkFileKeys(doc: Record<string, unknown>, keys: readonly string[], type: string, projectId: string, label: string, optional: readonly string[] = []): LoadDetail | null {
  for (const k of keys) if (!(k in doc)) return { code: 'envelope_invalid', path: `/${pointerSegment(k)}`, message: `${label}: required key '${k}' is missing`, expected: keys.join(', ') };
  for (const k of Object.keys(doc)) if (!keys.includes(k) && !optional.includes(k)) return { code: 'envelope_invalid', path: `/${pointerSegment(k)}`, message: `${label}: unknown key '${k}'`, expected: [...keys, ...optional].join(', ') };
  const versions = type === 'project-content' ? [4, CONTENT_STORAGE_VERSION] : [4];
  const version = doc['storageVersion'];
  if (!versions.includes(version as number)) {
    const newest = Math.max(...versions);
    const message = typeof version === 'number' && version > newest ? `${label}: storage format ${version} is newer than this engine reads (${newest})` : `${label}: storageVersion must be ${versions.join(' or ')}`;
    return { code: 'storage_version_unsupported', path: '/storageVersion', message, expected: versions.join(' or ') };
  }
  if (doc['type'] !== type) return { code: 'envelope_invalid', path: '/type', message: `${label}: type must be "${type}"`, expected: type };
  if (doc['projectId'] !== projectId) return { code: 'envelope_invalid', path: '/projectId', message: `${label}: projectId must equal the project directory name`, expected: projectId };
  return null;
}

/** A raw manifest's `upgrades` list (absent or malformed: none; the validation reports a malformed one). */
const manifestUpgrades = (doc: Record<string, unknown>): string[] | undefined => (Array.isArray(doc['upgrades']) ? doc['upgrades'].filter((x): x is string => typeof x === 'string') : undefined);

/**
 * Read and validate a v4 project directory (the journal, if any, must have
 * been rolled forward first). Read-only. `missingTextures: 'clear'`: a
 * material naming a texture no asset has is read without it
 * (dangling-textures.ts) instead of blocking the load.
 */
export function loadV4(ops: WriteOps, dir: string, projectId: string, gameRoot: string, options: { missingTextures?: 'block' | 'clear' } = {}): LoadV4Outcome {
  const man = readJson(ops, join(dir, MANIFEST_REL_V4), MANIFEST_REL_V4);
  if (!man.ok) return blocked('manifest_invalid', [man.error]);
  const fromVersion = man.value['schemaVersion'];
  if (isRefusedProjectSchemaVersion(fromVersion)) {
    return blocked('storage_version_unsupported', [{ code: 'storage_version_unsupported', path: '/schemaVersion', document: 'manifest', message: refusedProjectSchemaMessage(fromVersion), expected: `${PROJECT_SCHEMA_VERSION_SCENE_CAMERA} to ${PROJECT_SCHEMA_VERSION}` }]);
  }
  const content = readJson(ops, join(dir, CONTENT_REL), CONTENT_REL);
  if (!content.ok) return blocked('envelope_invalid', [content.error]);
  const ce = checkFileKeys(content.value, CONTENT_FILE_KEYS, 'project-content', projectId, CONTENT_REL);
  if (ce !== null) return blocked(ce.code as UnavailableReason, [ce]);
  const contentRevision = content.value['revision'];
  if (typeof contentRevision !== 'number' || !Number.isSafeInteger(contentRevision) || contentRevision < 0) {
    return blocked('envelope_invalid', [{ code: 'revision_invalid', path: '/revision', message: `${CONTENT_REL}: revision must be a non-negative integer`, expected: 'integer >= 0' }]);
  }
  const index = (content.value['content'] as { scenes?: unknown } | null)?.scenes;
  const sceneIds = Array.isArray(index) ? index.map((e) => (e as { sceneId?: unknown })?.sceneId).filter((x): x is string => typeof x === 'string') : [];
  const files = new Map<string, KnownFile>();
  files.set(MANIFEST_REL_V4, { bytes: man.bytes, hash: sha256HexNative(man.bytes) });
  files.set(CONTENT_REL, { bytes: content.bytes, hash: sha256HexNative(content.bytes) });
  const sceneDocs: unknown[] = [];
  const sceneRetry: { rel: string; retry: unknown; revision: number }[] = [];
  let revision = contentRevision;
  // The game folder's resource, scene and sidecar files (this layout keeps the resources there).
  const scan = content.value['storageVersion'] === CONTENT_STORAGE_VERSION ? scanResourceFiles(gameRoot, projectOwnSkip(dir, gameRoot)) : null;
  const gameScenes = scan === null ? new Map<string, GameSceneFile>() : readGameScenes(ops, gameRoot, scan.scenes).chosen;
  const scenePaths = new Map<string, string>();
  for (const id of sceneIds) {
    // The project folder's scenes/<id>.json, else a scene file in the game folder that holds this scene.
    const own = sceneRel(id);
    const game = ops.fileExists(join(dir, own)) ? undefined : gameScenes.get(id);
    const rel = game === undefined ? own : gameRel(game.path);
    const label = displayPathOf(rel);
    const f = game === undefined ? readJson(ops, join(dir, rel), label) : ({ ok: true, value: game.value, bytes: game.bytes } as const);
    if (!f.ok) return blocked('envelope_invalid', [{ ...f.error, path: `/${label}`, ...(f.missing ? { message: `scene "${id}" has no file: neither ${own} nor a .scene.json in the game folder holds it` } : {}) }]);
    const se = checkFileKeys(f.value, SCENE_FILE_KEYS, 'scene', projectId, label, SCENE_FILE_OPTIONAL_KEYS);
    if (se !== null) return blocked(se.code as UnavailableReason, [se]);
    const scene = f.value['scene'] as { revision?: unknown; sceneId?: unknown } | null;
    if (scene?.sceneId !== id) {
      return blocked('manifest_scene_mismatch', [{ code: 'manifest_scene_mismatch', path: `/${label}`, message: `${label} holds scene "${String(scene?.sceneId)}" (the file name is the scene id)`, expected: id }]);
    }
    files.set(rel, { bytes: f.bytes, hash: sha256HexNative(f.bytes) });
    scenePaths.set(id, rel);
    // The scene's block chunks, one file each (listed by the scene file).
    const joined = joinChunkFiles(ops, dir, projectId, id, f.value['scene'], f.value['blockChunks'], files, sceneChunkFormat(f.value));
    if (!joined.ok) return blocked('envelope_invalid', [joined.error]);
    sceneDocs.push(joined.scene);
    const r = typeof scene.revision === 'number' ? scene.revision : 0;
    sceneRetry.push({ rel, retry: f.value['retry'], revision: r });
    if (r > revision) revision = r;
  }
  // A schemaVersion 6 or 7 project is upgraded before it is validated.
  let manifestDoc: unknown = man.value;
  let contentDoc: unknown = content.value['content'];
  let docs: unknown[] = sceneDocs;
  let upgraded: { notes: string[]; documents?: true; resourceFiles?: true; manifest?: true } | undefined;
  // The resources: their own files in the game folder, or (an older content.json) still inside it.
  const resourcePaths = new Map<string, Map<string, string>>();
  const skipped: { path: string; message: string }[] = [];
  let preAddressSidecars: Map<string, string | null> | undefined;
  if (scan !== null) {
    const joined = joinResourceFiles(ops, gameRoot, scan, contentDoc, files, resourcePaths);
    if (!joined.ok) return blocked(joined.error.code as UnavailableReason, [joined.error]);
    contentDoc = joined.content;
    skipped.push(...joined.skipped);
    if (joined.preAddress.size > 0) preAddressSidecars = joined.preAddress;
  }
  // One audio kind: a `music` record (and a record of the fixed short-sound profile) becomes `audio`, its id kept.
  const audio = upgradeAudioAssets(contentDoc);
  if (audio.upgraded.length > 0) {
    contentDoc = audio.content;
    const note = `${audio.upgraded.length} audio asset record${audio.upgraded.length === 1 ? '' : 's'} took the one audio kind (ids kept): ${audio.upgraded.slice(0, 8).join(', ')}${audio.upgraded.length > 8 ? ', …' : ''}`;
    upgraded = { ...(upgraded ?? { notes: [] }), documents: true };
    upgraded.notes = [...upgraded.notes, note];
  }
  // Local lights per vertex are gone: what was shaded so is shaded per pixel (one note, the count).
  const vertexLights = upgradeVertexLocalLights(contentDoc, docs);
  if (vertexLights.changed) {
    contentDoc = vertexLights.content;
    docs = vertexLights.scenes;
    upgraded = { ...(upgraded ?? { notes: [] }), documents: true };
    if (vertexLights.upgraded > 0) {
      upgraded.notes = [...upgraded.notes, `${vertexLights.upgraded} local-light setting${vertexLights.upgraded === 1 ? '' : 's'} (objects, materials, lights) shaded per vertex now shade per pixel: per-vertex local lighting was removed (it was not cheaper)`];
    }
  }
  // The built-in grime is gone (dirt is a painted layer): its params and graph nodes go; the materials whose grime was set are named.
  const grime = upgradeBuiltInGrime(contentDoc, docs);
  if (grime.changed) {
    contentDoc = grime.content;
    docs = grime.scenes;
    upgraded = { ...(upgraded ?? { notes: [] }), documents: true };
    if (grime.named.length > 0) {
      upgraded.notes = [...upgraded.notes, `built-in grime was removed (dirt is a layer of a layered surface, painted like any other): ${grime.named.length} material${grime.named.length === 1 ? '' : 's'} had grime set and draw${grime.named.length === 1 ? 's' : ''} without it now — ${grime.named.slice(0, 8).join(', ')}${grime.named.length > 8 ? ', …' : ''}`];
    }
  }
  if (isUpgradedProjectSchemaVersion(fromVersion)) {
    let documents = false;
    const notes: string[] = [];
    // A 6: the engine owns the view (each scene camera becomes a shot) and what was never unloaded keeps loaded.
    if (fromVersion === PROJECT_SCHEMA_VERSION_SCENE_CAMERA) {
      const u = upgradeSceneModel(contentDoc, docs);
      contentDoc = u.content;
      docs = u.scenes;
      documents = u.notes.length > 0;
      notes.push(...u.notes);
    }
    // To 8: prefab copies become linked (and whatever later steps of the version change).
    // A recorded step the manifest names already ran (once, whatever the version said then).
    const u8 = upgradeToSchema8(contentDoc, docs, SCHEMA_8_STEPS.filter((st) => st.recorded !== true || manifestUpgrades(man.value)?.includes(st.name) !== true));
    contentDoc = u8.content;
    docs = u8.scenes;
    documents ||= u8.changed;
    notes.push(...u8.notes);
    manifestDoc = { ...man.value, schemaVersion: PROJECT_SCHEMA_VERSION, upgrades: withRecordedSteps(manifestUpgrades(man.value)) };
    // A project with nothing to change keeps its documents (and its revision): only project.json says 8.
    upgraded = { ...(upgraded ?? {}), ...(documents ? { documents: true as const } : {}), manifest: true, notes: [...(upgraded?.notes ?? []), `project schemaVersion ${String(fromVersion)} → ${PROJECT_SCHEMA_VERSION}`, ...notes] };
  } else {
    // An 8 written before a later step of the version: that step runs once, recorded in project.json.
    const pending = pendingSchema8Steps(manifestUpgrades(man.value));
    if (pending.length > 0) {
      const u8 = upgradeToSchema8(contentDoc, docs, pending);
      contentDoc = u8.content;
      docs = u8.scenes;
      manifestDoc = { ...man.value, upgrades: withRecordedSteps(manifestUpgrades(man.value)) };
      upgraded = { ...(upgraded ?? {}), ...(u8.changed ? { documents: true as const } : {}), manifest: true, notes: [...(upgraded?.notes ?? []), ...u8.notes] };
    }
  }
  // An older content.json holds the resources itself: the open writes each to its own file.
  if (content.value['storageVersion'] !== CONTENT_STORAGE_VERSION) {
    upgraded = { ...(upgraded ?? { notes: [] }), resourceFiles: true };
    upgraded.notes = [...upgraded.notes, 'each prefab, material, behavior, script library, graph, UI document and theme, dialogue, timeline, effect and animator became its own file in the game folder (assets/<kind>/); content.json keeps the project-wide settings'];
  }
  let v = validateProjectV4(manifestDoc, contentDoc, docs, revision);
  let clearedTextures: ClearedTexture[] | undefined;
  if (!v.ok && options.missingTextures === 'clear') {
    const assets = (contentDoc as { assets?: unknown } | null)?.assets;
    const ids = new Set(Array.isArray(assets) ? assets.map((a) => (a as { assetId?: unknown } | null)?.assetId).filter((x): x is string => typeof x === 'string') : []);
    const c = clearMissingTextures(contentDoc, v.errors as unknown as LoadDetail[], ids);
    if (c !== null) {
      const again = validateProjectV4(manifestDoc, c.content, docs, revision);
      if (again.ok) [v, clearedTextures] = [again, c.cleared];
    }
  }
  if (!v.ok) {
    // A document that fails its own validation blocks with that document's
    // reason (as the v1–v3 load does); a cross-document rule reports its code.
    const first = v.errors[0] as { code?: string; document?: string } | undefined;
    // A resource file the open could not read may be what the broken reference named: it comes first.
    const unread = skipped.map((f) => ({ code: 'envelope_invalid', path: `/${f.path}`, message: f.message, expected: 'a valid resource file' }));
    const reason =
      first?.document === 'manifest'
        ? 'manifest_invalid'
        : first?.document === 'content'
          ? 'content_invalid'
          : first?.document === 'scene'
            ? 'scene_invalid'
            : (first?.code ?? 'scene_invalid');
    return blocked(reason as UnavailableReason, [...unread, ...(v.errors as unknown as LoadDetail[])]);
  }
  if (v.normalized.manifest.id !== projectId) {
    return blocked('manifest_scene_mismatch', [{ code: 'manifest_scene_mismatch', path: '/id', document: 'manifest', message: 'manifest.id must equal the project directory name', expected: projectId }]);
  }
  const fileRecords = new Map<string, RetryRecord[]>();
  // A record gone stale under a later model is left out and named (the Problems log), never a block.
  const droppedRecords: DroppedRetryRecord[] = [];
  const retryOf = (rel: string, retry: unknown, r: number): ReturnType<typeof validateRetryBlock> => {
    const dropped: DroppedRetryRecord[] = [];
    const res = validateRetryBlock(retry, r, projectId, 4, dropped);
    droppedRecords.push(...dropped.map((d) => ({ ...d, path: `/${rel}${d.path}` })));
    return res;
  };
  const cr = retryOf(CONTENT_REL, content.value['retry'], contentRevision);
  if (!cr.ok) return blocked('retry_records_invalid', [{ ...cr.error, path: `/${CONTENT_REL}${cr.error.path}` }]);
  fileRecords.set(CONTENT_REL, cr.records);
  for (const { rel, retry, revision: r } of sceneRetry) {
    const res = retryOf(rel, retry, r);
    if (!res.ok) return blocked('retry_records_invalid', [{ ...res.error, path: `/${rel}${res.error.path}` }]);
    fileRecords.set(rel, res.records);
  }
  const scenes = new Map<string, SceneV4>();
  for (const e of v.normalized.content.scenes) {
    const s = v.normalized.scenes.find((x) => x.sceneId === e.sceneId);
    if (s !== undefined) scenes.set(e.sceneId, s);
  }
  return {
    kind: 'loaded',
    state: { manifest: v.normalized.manifest, content: v.normalized.content, scenes, revision, files, fileRecords, resourcePaths, scenePaths },
    ...(upgraded !== undefined ? { upgraded } : {}),
    ...(skipped.length > 0 ? { skipped } : {}),
    ...(droppedRecords.length > 0 ? { droppedRecords } : {}),
    ...(preAddressSidecars !== undefined ? { preAddressSidecars } : {}),
    ...(clearedTextures !== undefined ? { clearedTextures } : {}),
  };
}

/** A scene file of the game folder, read. */
export interface GameSceneFile {
  path: string;
  value: Record<string, unknown>;
  bytes: Uint8Array;
}

/**
 * The scene files of the game folder by the scene id they hold. Of two files
 * holding one id, the one named after it (`<id>.scene.json`) is the scene,
 * else the first by path; the others are copies (`copies`), which the file
 * check gives new ids. A file that is not a scene file is `unreadable`.
 */
export function readGameScenes(ops: WriteOps, gameRoot: string, paths: readonly string[]): { chosen: Map<string, GameSceneFile>; copies: GameSceneFile[]; unreadable: { path: string; message: string }[] } {
  const chosen = new Map<string, GameSceneFile>();
  const copies: GameSceneFile[] = [];
  const unreadable: { path: string; message: string }[] = [];
  for (const path of paths) {
    const f = readJson(ops, join(gameRoot, ...path.split('/')), path);
    if (!f.ok) {
      unreadable.push({ path, message: f.error.message });
      continue;
    }
    const id = (f.value['scene'] as { sceneId?: unknown } | null)?.sceneId;
    if (f.value['type'] !== 'scene' || typeof id !== 'string') {
      unreadable.push({ path, message: `${path} is not a scene file (type "scene" with a scene that has a sceneId)` });
      continue;
    }
    const file = { path, value: f.value, bytes: f.bytes };
    const first = chosen.get(id);
    if (first === undefined) chosen.set(id, file);
    else if (resourceStem(path) === id && resourceStem(first.path) !== id) {
      chosen.set(id, file);
      copies.push(first);
    } else copies.push(file);
  }
  return { chosen, copies, unreadable };
}

/**
 * Read every resource file of the game folder into the content block's lists
 * (each list in id order). A file that is not a valid resource file is left
 * out and named (`skipped`): the open goes on, the Problems log says why, and
 * if something used what it held the broken reference names it first. Of two files holding one id, the one named after it
 * (`<id>.<kind>.json`) is the resource, else the first by path; the other is
 * a copy the open leaves out and the file check gives a new id (Unity gives a
 * copied `.meta`'s duplicate GUID a new one).
 */
function joinResourceFiles(
  ops: WriteOps,
  gameRoot: string,
  scan: { resources: readonly string[]; sidecars: readonly string[] },
  contentDoc: unknown,
  files: Map<string, KnownFile>,
  paths: Map<string, Map<string, string>>,
): { ok: true; content: unknown; skipped: { path: string; message: string }[]; preAddress: Map<string, string | null> } | { ok: false; error: LoadDetail } {
  const skipped: { path: string; message: string }[] = [];
  const preAddress = new Map<string, string | null>();
  if (typeof contentDoc !== 'object' || contentDoc === null || Array.isArray(contentDoc)) return { ok: true, content: contentDoc, skipped, preAddress };
  const doc = { ...(contentDoc as Record<string, unknown>) };
  const bad = (path: string, message: string, code = 'envelope_invalid'): { ok: false; error: LoadDetail } => ({ ok: false, error: { code, path, message, expected: 'one valid resource file per project resource' } });
  for (const key of Object.keys(doc)) if (RESOURCE_LISTS.has(key) || key === LOADABLE_KEY) return bad(`/${CONTENT_REL}/content/${key}`, `${CONTENT_REL} holds ${key}: in this layout each resource's is its own file in the game folder`);
  const loadable: LoadableEntry[] = [];
  const stored = Array.isArray(doc['assets']) ? (doc['assets'] as RecordLike[]) : [];
  for (const [i, a] of stored.entries()) if (typeof a === 'object' && a !== null && Array.isArray(a.versions) && fileOfRecord(a) !== null) return bad(`/${CONTENT_REL}/content/assets/${i}`, `${CONTENT_REL} holds asset ${String(a.assetId)}, which has a file: its sidecar holds it`);
  const lists = new Map<string, Map<string, Record<string, unknown>>>();
  // The assets: each sidecar holds its record. A second sidecar naming the
  // same id is a copy (a file copied with its sidecar): the asset is the one
  // whose record names the file the sidecar stands next to.
  const assets = new Map<string, { path: string; record: Record<string, unknown>; bytes: Uint8Array; home: boolean; preAddress?: string | null }>();
  for (const path of scan.sidecars) {
    let bytes: Uint8Array;
    try {
      bytes = ops.readFile(join(gameRoot, ...path.split('/')));
    } catch {
      return bad(`/${path}`, `${path} is unreadable`);
    }
    const doc2 = parseSidecar(bytes);
    // A sidecar this build does not read, or one without a record (an older one), holds no asset of this layout.
    if (doc2 === null || doc2.record === undefined) continue;
    const record = doc2.record;
    if (record['assetId'] !== doc2.id) return bad(`/${path}`, `${path}: the record's assetId must equal the sidecar's id "${doc2.id}"`);
    const home = fileOfRecord(record as unknown as RecordLike) === path.slice(0, -'.tlasset'.length);
    const first = assets.get(doc2.id);
    if (first !== undefined) {
      if (first.home && home) return bad(`/${path}`, `${path} and ${first.path} both hold asset "${doc2.id}" for the same file`, 'id_duplicate');
      if (first.home || !home) continue;
    }
    assets.set(doc2.id, { path, record, bytes, home, ...(doc2.tlasset === SIDECAR_FORMAT_PRE_ADDRESS ? { preAddress: doc2.address } : {}) });
  }
  for (const [id, a] of assets) {
    stored.push(a.record as unknown as RecordLike);
    if (a.preAddress !== undefined) preAddress.set(id, a.preAddress);
    files.set(gameRel(a.path), { bytes: a.bytes, hash: sha256HexNative(a.bytes) });
  }
  doc['assets'] = stored;
  for (const path of scan.resources) {
    let bytes: Uint8Array;
    try {
      bytes = ops.readFile(join(gameRoot, ...path.split('/')));
    } catch {
      return bad(`/${path}`, `${path} is unreadable`);
    }
    const r = parseResourceFile(path, bytes);
    if (!r.ok) {
      skipped.push({ path, message: r.message });
      continue;
    }
    let byId = paths.get(r.kind.list);
    if (byId === undefined) {
      byId = new Map();
      paths.set(r.kind.list, byId);
    }
    const first = byId.get(r.id);
    // A copy (the same id in a second file): the file named after the id wins, else the first by path.
    if (first !== undefined && !(resourceStem(path) === r.id && resourceStem(first) !== r.id)) continue;
    if (first !== undefined) files.delete(gameRel(first));
    byId.set(r.id, path);
    files.set(gameRel(path), { bytes, hash: sha256HexNative(bytes) });
    let list = lists.get(r.kind.list);
    if (list === undefined) {
      list = new Map();
      lists.set(r.kind.list, list);
    }
    list.set(r.id, r.data);
    // A copy that lost to this file leaves its entry behind: this file's (or none) is the resource's.
    const at = loadable.findIndex((e) => e.kind === r.kind.kind && e.id === r.id);
    if (at >= 0) loadable.splice(at, 1);
    if (r.loading !== undefined) loadable.push({ kind: r.kind.kind, id: r.id, ...r.loading });
  }
  if (loadable.length > 0) doc[LOADABLE_KEY] = canonicalLoadable(loadable);
  for (const k of RESOURCE_KINDS) {
    if (k.list === ENV_PRESETS) continue;
    const list = lists.get(k.list);
    if (list !== undefined) doc[k.list] = [...list.values()].sort((a, b) => (String(a[k.idKey]) < String(b[k.idKey]) ? -1 : 1));
    else if (k.list === 'prefabs' || k.list === 'behaviors') doc[k.list] = [];
  }
  // The environment presets, in the order content.json keeps (a preset file it does not list comes last, by id).
  const presets = [...(lists.get(ENV_PRESETS)?.values() ?? [])];
  const env = doc['environment'];
  const order = typeof env === 'object' && env !== null && Array.isArray((env as { presets?: unknown }).presets) ? ((env as { presets: unknown[] }).presets) : [];
  if (order.some((x) => typeof x !== 'string')) return bad(`/${CONTENT_REL}/content/environment/presets`, `${CONTENT_REL} holds the environment presets: in this layout each is its own file (content.json lists their ids)`);
  if (presets.length > 0 || order.length > 0) {
    const byId = new Map(presets.map((p) => [String(p['presetId']), p]));
    const listed: Record<string, unknown>[] = [];
    for (const id of order as string[]) {
      const p = byId.get(id);
      if (p === undefined) return bad(`/${CONTENT_REL}/content/environment/presets`, `${CONTENT_REL} lists the environment preset "${id}", but no .envpreset.json file holds it`);
      listed.push(p);
      byId.delete(id);
    }
    const rest = [...byId.values()].sort((a, b) => (String(a['presetId']) < String(b['presetId']) ? -1 : 1));
    doc['environment'] = { ...(typeof env === 'object' && env !== null ? (env as Record<string, unknown>) : {}), presets: [...listed, ...rest] };
  }
  return { ok: true, content: doc, skipped, preAddress };
}

/**
 * Read the chunk files a scene file lists (in the form it names) and put the
 * chunks back into the scene's layer entries (the model validates the result).
 */
export function joinChunkFiles(
  ops: WriteOps,
  dir: string,
  projectId: string,
  sceneId: string,
  scene: unknown,
  index: unknown,
  files: Map<string, KnownFile>,
  format: ChunkFileFormat = 'json',
): { ok: true; scene: unknown } | { ok: false; error: LoadDetail } {
  if (index === undefined) return { ok: true, scene };
  const bad = (path: string, message: string): { ok: false; error: LoadDetail } => ({ ok: false, error: { code: 'envelope_invalid', path, message, expected: 'a valid block chunk index and chunk files' } });
  const rel0 = sceneRel(sceneId);
  if (!Array.isArray(index)) return bad(`/${rel0}/blockChunks`, `${rel0}: blockChunks is a list of {entityId, cx, cz}`);
  if (typeof scene !== 'object' || scene === null) return { ok: true, scene };
  const blocks = new Map<string, Record<string, unknown>>();
  const listed = (scene as { blocks?: unknown }).blocks;
  if (Array.isArray(listed)) for (const b of listed) if (typeof b === 'object' && b !== null && typeof (b as { entityId?: unknown }).entityId === 'string') blocks.set((b as { entityId: string }).entityId, { ...(b as Record<string, unknown>) });
  for (let i = 0; i < index.length; i++) {
    const e = index[i] as { entityId?: unknown; cx?: unknown; cz?: unknown } | null;
    if (e === null || typeof e !== 'object' || typeof e.entityId !== 'string' || !Number.isSafeInteger(e.cx) || !Number.isSafeInteger(e.cz)) return bad(`/${rel0}/blockChunks/${i}`, `${rel0}: a chunk index entry is {entityId, cx, cz}`);
    const rel = chunkRel(sceneId, e.entityId, e.cx as number, e.cz as number, format);
    if (!CHUNK_REL_RE.test(rel)) return bad(`/${rel0}/blockChunks/${i}`, `${rel0}: a chunk index entry names no valid chunk file`);
    let chunk: { cx: unknown; cz: unknown; palette: unknown; columns: unknown; paint?: unknown };
    let bytes: Uint8Array;
    if (format === 'binary') {
      try {
        bytes = ops.readFile(join(dir, rel));
      } catch {
        return { ok: false, error: { code: 'envelope_invalid', path: `/${rel}`, message: `${rel} is ${ops.fileExists(join(dir, rel)) ? 'unreadable' : 'missing'}`, expected: 'a readable project file' } };
      }
      try {
        chunk = readBinaryChunkFile(bytes);
      } catch (err) {
        return bad(`/${rel}`, `${rel}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (chunk.cx !== e.cx || chunk.cz !== e.cz) return bad(`/${rel}`, `${rel} holds a different chunk than its name and the index say`);
    } else {
      const f = readJson(ops, join(dir, rel), rel);
      if (!f.ok) return { ok: false, error: { ...f.error, path: `/${rel}` } };
      const ce = checkFileKeys(f.value, CHUNK_FILE_KEYS, 'block-chunk', projectId, rel, CHUNK_FILE_OPTIONAL_KEYS);
      if (ce !== null) return { ok: false, error: ce };
      if (f.value['sceneId'] !== sceneId || f.value['entityId'] !== e.entityId || f.value['cx'] !== e.cx || f.value['cz'] !== e.cz) return bad(`/${rel}`, `${rel} holds a different chunk than its name and the index say`);
      chunk = {
        cx: f.value['cx'],
        cz: f.value['cz'],
        palette: f.value['palette'],
        columns: f.value['columns'],
        ...Object.fromEntries(CHUNK_FILE_OPTIONAL_KEYS.filter((k) => k in f.value).map((k) => [k, f.value[k]])),
      };
      bytes = f.bytes;
    }
    files.set(rel, { bytes, hash: sha256HexNative(bytes) });
    let entry = blocks.get(e.entityId);
    if (entry === undefined) {
      entry = { entityId: e.entityId };
      blocks.set(e.entityId, entry);
    }
    const chunks = (entry['chunks'] as unknown[] | undefined) ?? [];
    chunks.push(chunk);
    entry['chunks'] = chunks;
  }
  return { ok: true, scene: { ...(scene as Record<string, unknown>), blocks: [...blocks.values()] } };
}

/** Whether a project directory uses the v4 layout (a `content.json`). */
export function isV4Layout(ops: WriteOps, dir: string): boolean {
  return ops.fileExists(join(dir, CONTENT_REL));
}

/** A `W` temp of a v4 project file: `.<target>.tmp-<pid>-<nonce>` (write.ts). */
const V4_TEMP_IN_PROJECT = /^\.(content|project)\.json\.tmp-/;
const V4_TEMP_IN_SCENES = /^\.[a-z0-9][a-z0-9_-]{0,63}\.json\.tmp-/;
const V4_TEMP_IN_THIRDLIGHT = /^\.journal(?:-\d{1,15})?\.json\.tmp-/;
const V4_TEMP_IN_CHUNKS = CHUNK_TEMP_RE;

/**
 * Leftover `W` temps of the v4 project files: of
 * `content.json` / `project.json`, of every scene file, and of the journal.
 * Relative to the project directory, sorted.
 */
export function listLeftoverTempsV4(ops: WriteOps, dir: string, sceneDir: string, thirdlightDir: string): string[] {
  const out: string[] = [];
  for (const n of ops.listDir(dir)) if (V4_TEMP_IN_PROJECT.test(n)) out.push(n);
  for (const n of ops.listDir(sceneDir)) {
    if (V4_TEMP_IN_SCENES.test(n)) out.push(`scenes/${n}`);
    // Temps of chunk files in a scene's `.blocks` directory.
    else if (/^[a-z0-9][a-z0-9_-]{0,63}\.blocks$/.test(n)) for (const m of ops.listDir(join(sceneDir, n))) if (V4_TEMP_IN_CHUNKS.test(m)) out.push(`scenes/${n}/${m}`);
  }
  for (const n of ops.listDir(thirdlightDir)) if (V4_TEMP_IN_THIRDLIGHT.test(n)) out.push(`.thirdlight/${n}`);
  return out.sort();
}

/** The owner deletes every leftover v4 temp at open (before any command). */
export function cleanLeftoverTempsV4(ops: WriteOps, dir: string, sceneDir: string, thirdlightDir: string): number {
  let n = 0;
  for (const rel of listLeftoverTempsV4(ops, dir, sceneDir, thirdlightDir)) {
    const [head, ...rest] = rel.split('/');
    const path = rest.length === 0 ? join(dir, rel) : join(head === 'scenes' ? sceneDir : thirdlightDir, rest.join('/'));
    try {
      ops.removeFile(path);
      n += 1;
    } catch {
      // best effort: a temp never affects what loads (the target is renamed or not)
    }
  }
  return n;
}

/** The union of the files' retry records, ascending appliedRevision. */
export function mergedRecords(state: V4State): RetryRecord[] {
  const byId = new Map<string, RetryRecord>();
  for (const list of state.fileRecords.values()) for (const r of list) byId.set(r.requestId, r);
  return [...byId.values()].sort((a, b) => a.appliedRevision - b.appliedRevision);
}

// ---- the journal ----------------------------------------------------------------

/** One file a transaction writes (`bytes`) or removes (`bytes: null`). */
export interface FileWrite {
  rel: string;
  bytes: Uint8Array | null;
}

interface JournalDoc {
  journalVersion: 1;
  projectId: string;
  writes: { rel: string; bytes: string | null; sha256: string | null }[];
}

function toBase64(b: Uint8Array): string {
  return Buffer.from(b).toString('base64');
}

function fromBase64(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, 'base64'));
}

function relSafe(rel: string): boolean {
  const game = gamePathOf(rel);
  if (game !== null) return isResourcePath(game);
  return rel === CONTENT_REL || rel === MANIFEST_REL_V4 || /^scenes\/[a-z0-9][a-z0-9_-]{0,63}\.json$/.test(rel) || CHUNK_REL_RE.test(rel);
}

/**
 * Whether the game-folder files of a transaction land inside the game folder:
 * no folder on a file's way is a link leading out of it (or into a folder
 * project's own folder), and no file is itself a link. A person's link
 * `assets/materials -> /elsewhere` would otherwise carry the editor's writes
 * out of the game folder. Returns the first file key that does not.
 */
function linkLeadingOut(dir: string, gameRoot: string, rels: readonly string[]): string | null {
  const game = rels.map((rel) => [rel, gamePathOf(rel)] as const).filter((x): x is readonly [string, string] => x[1] !== null);
  if (game.length === 0) return null;
  let realRoot: string;
  let realProject: string | null;
  try {
    realRoot = realpathSync(gameRoot);
    realProject = gameRoot === dir ? null : realpathSync(dir);
  } catch {
    return game[0]![0];
  }
  const inside = (parent: string, child: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
  const vetted = new Set<string>();
  for (const [rel, path] of game) {
    const segs = path.split('/');
    let cur = gameRoot;
    for (const seg of segs.slice(0, -1)) {
      cur = join(cur, seg);
      if (vetted.has(cur)) continue;
      let link: boolean;
      try {
        link = lstatSync(cur).isSymbolicLink();
      } catch {
        break; // absent: made inside the last folder that exists
      }
      if (link) {
        try {
          const real = realpathSync(cur);
          if (!inside(realRoot, real) || (realProject !== null && inside(realProject, real))) return rel;
        } catch {
          return rel;
        }
      }
      vetted.add(cur);
    }
    try {
      if (lstatSync(join(gameRoot, ...segs)).isSymbolicLink()) return rel;
    } catch {
      // absent: fine
    }
  }
  return null;
}

function applyWrite(ops: WriteOps, dir: string, gameRoot: string, w: FileWrite, touched?: Set<string>): { ok: true } | { ok: false; errno?: string } {
  const target = absOf(dir, gameRoot, w.rel);
  if (w.bytes === null) {
    try {
      ops.removeFile(target);
      ops.fsyncDir(dirname(target));
      touched?.add(dirname(target));
      return { ok: true };
    } catch (e) {
      // Gone already (a sidecar moved with its file outside the editor): the removal is done.
      if ((e as { code?: string }).code === 'ENOENT' || !ops.fileExists(target)) return { ok: true };
      return { ok: false, errno: (e as { code?: string }).code };
    }
  }
  const made = ensureParentDir(ops, dir, gameRoot, w.rel);
  if (made !== null) touched?.add(made);
  const res = writeAtomic({ dir: dirname(target), target, bytes: w.bytes, allowedPreHashes: [], previousHash: null, ops });
  // Any outcome but a verified write leaves the file short of the journal's bytes.
  if (!res.ok) return { ok: false, ...(res.failed?.errno !== undefined ? { errno: res.failed.errno } : {}) };
  touched?.add(dirname(target));
  return { ok: true };
}

/**
 * A chunk file's directory (`scenes/<sceneId>.blocks`) and a resource file's
 * folders are made on first write. Returns the directory that now names the
 * new one (null: nothing made).
 */
function ensureParentDir(ops: WriteOps, dir: string, gameRoot: string, rel: string): string | null {
  if (!CHUNK_REL_RE.test(rel) && gamePathOf(rel) === null) return null;
  const d = dirname(absOf(dir, gameRoot, rel));
  if (ops.dirExists(d)) return null;
  try {
    mkdirSync(d, { recursive: true, mode: 0o755 });
    ops.fsyncDir(dirname(d));
    return dirname(d);
  } catch {
    // the atomic write below reports a real failure
    return null;
  }
}

/** The transaction journals in `.thirdlight/`, oldest first (the older build's single journal, then by number). */
function journalsOnDisk(ops: WriteOps, thirdlightDir: string): string[] {
  const order = (name: string): number => Number(JOURNAL_FILE_RE.exec(name)?.[1] ?? 0);
  return ops.listDir(thirdlightDir).filter((n) => JOURNAL_FILE_RE.test(n)).sort((a, b) => order(a) - order(b));
}

/**
 * Complete the journals left by interrupted transactions, oldest first (a
 * journal is its transaction's commit point: its writes are redone, flushed,
 * then it is removed). Journals whose transaction is still being flushed by
 * this process are left to it. A journal that does not verify is left in
 * place and reported — never half-applied.
 */
export function rollForwardJournal(ops: WriteOps, dir: string, thirdlightDir: string, projectId: string, gameRoot: string): { ok: true; applied: number } | { ok: false; error: LoadDetail } {
  let applied = 0;
  for (const name of journalsOnDisk(ops, thirdlightDir)) {
    if (journalInFlight(thirdlightDir, name)) continue;
    const r = rollForwardOne(ops, dir, thirdlightDir, projectId, gameRoot, name);
    if (!r.ok) return r;
    applied += r.applied;
  }
  return { ok: true, applied };
}

function rollForwardOne(ops: WriteOps, dir: string, thirdlightDir: string, projectId: string, gameRoot: string, name: string): { ok: true; applied: number } | { ok: false; error: LoadDetail } {
  const path = join(thirdlightDir, name);
  const at = `/.thirdlight/${name}`;
  const read = readJson(ops, path, name);
  if (!read.ok) return { ok: false, error: { code: 'envelope_invalid', path: at, message: 'an interrupted transaction journal is unreadable', expected: 'a readable journal (restore from backup, or remove it to drop the transaction)' } };
  const doc = read.value as unknown as JournalDoc;
  const bad = (message: string): { ok: false; error: LoadDetail } => ({ ok: false, error: { code: 'envelope_invalid', path: at, message, expected: 'a valid transaction journal' } });
  if (doc.journalVersion !== 1 || doc.projectId !== projectId || !Array.isArray(doc.writes)) return bad('the transaction journal is not a journal of this project');
  const writes: FileWrite[] = [];
  for (const w of doc.writes) {
    if (typeof w?.rel !== 'string' || !relSafe(w.rel)) return bad('the transaction journal names a file outside the project layout');
    if (w.bytes === null) writes.push({ rel: w.rel, bytes: null });
    else {
      const bytes = fromBase64(w.bytes);
      if (sha256HexNative(bytes) !== w.sha256) return bad(`the transaction journal entry for ${w.rel} does not match its digest`);
      writes.push({ rel: w.rel, bytes });
    }
  }
  const out = linkLeadingOut(dir, gameRoot, writes.map((w) => w.rel));
  if (out !== null) return bad(`the transaction journal writes ${displayPathOf(out)} through a link leading out of the game folder`);
  for (const w of writes) {
    const r = applyWrite(ops, dir, gameRoot, w);
    if (!r.ok) return bad(`could not complete the interrupted transaction (${w.rel}: ${r.errno ?? 'I/O error'})`);
  }
  ops.removeFile(path);
  try {
    ops.fsyncDir(thirdlightDir);
  } catch {
    // best effort: the journal is removed; a re-run is idempotent
  }
  return { ok: true, applied: writes.length };
}

// ---- writing ----------------------------------------------------------------------

export type TransactionOutcome =
  | { ok: true }
  /** A file is not what this backend last wrote: the external-change protocol. */
  | { ok: false; external: { rel: string; bytes: Uint8Array; hash: string } }
  | { ok: false; unreadable: { rel: string; errno?: string } }
  /** `previous`: nothing changed on disk. `new-undurable`: committed (journal or rename), durability unproven. */
  | { ok: false; failed: { onDiskState: 'previous' | 'new-undurable'; errno?: string } };

const EMPTY_HASH = sha256HexNative(new Uint8Array(0));

/** The pre-write check of one file against what this backend last knew. */
function preCheck(ops: WriteOps, dir: string, gameRoot: string, rel: string, known: KnownFile | undefined): TransactionOutcome | null {
  const target = absOf(dir, gameRoot, rel);
  let bytes: Uint8Array;
  try {
    bytes = ops.readFile(target);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'ENOENT' || !ops.fileExists(target)) {
      if (known === undefined) return null; // a new file: absence is expected
      return { ok: false, external: { rel, bytes: new Uint8Array(0), hash: EMPTY_HASH } };
    }
    return { ok: false, unreadable: { rel, ...(code !== undefined ? { errno: code } : {}) } };
  }
  const hash = sha256HexNative(bytes);
  if (known !== undefined && hash === known.hash) return null;
  return { ok: false, external: { rel, bytes, hash } };
}

/**
 * Write one transaction's files. The caller passes the files that changed
 * (`bytes: null` removes one); `known` is what this backend last wrote.
 */
export function writeTransaction(
  ops: WriteOps,
  dir: string,
  thirdlightDir: string,
  projectId: string,
  known: Pick<ReadonlyMap<string, KnownFile>, 'get'>,
  writes: readonly FileWrite[],
  gameRoot: string,
): TransactionOutcome {
  const res = writeFiles(ops, dir, thirdlightDir, projectId, known, writes, gameRoot);
  if (res.ok) mirrorSidecarRecords(ops, dir, writes, known);
  return res;
}

function writeFiles(
  ops: WriteOps,
  dir: string,
  thirdlightDir: string,
  projectId: string,
  known: Pick<ReadonlyMap<string, KnownFile>, 'get'>,
  writes: readonly FileWrite[],
  gameRoot: string,
): TransactionOutcome {
  // A journal still pending from an earlier failed apply is completed first.
  const pending = rollForwardJournal(ops, dir, thirdlightDir, projectId, gameRoot);
  if (!pending.ok) return { ok: false, failed: { onDiskState: 'previous' } };
  for (const w of writes) {
    const pc = preCheck(ops, dir, gameRoot, w.rel, known.get(w.rel));
    // A sidecar the transaction removes may be gone already: it moved with its file outside the editor.
    if (pc !== null && w.bytes === null && isSidecarRel(w.rel) && 'external' in pc && pc.external.bytes.length === 0) continue;
    if (pc !== null) return pc;
  }
  if (linkLeadingOut(dir, gameRoot, writes.map((w) => w.rel)) !== null) return { ok: false, failed: { onDiskState: 'previous', errno: 'ELOOP' } };
  // One file is written in place, unless an earlier transaction's journal still
  // waits for its flush: journals replay in order after a crash, so this write
  // must be one too, or an older journal would replay over it.
  if (writes.length === 1 && !flushPending(thirdlightDir)) {
    const w = writes[0] as FileWrite;
    const target = absOf(dir, gameRoot, w.rel);
    if (w.bytes !== null) ensureParentDir(ops, dir, gameRoot, w.rel);
    if (w.bytes === null) {
      const r = applyWrite(ops, dir, gameRoot, w);
      return r.ok ? { ok: true } : { ok: false, failed: { onDiskState: 'previous', ...(r.errno !== undefined ? { errno: r.errno } : {}) } };
    }
    const k = known.get(w.rel);
    const res = writeAtomic({
      dir: dirname(target),
      target,
      bytes: w.bytes,
      allowedPreHashes: k === undefined ? null : [k.hash],
      previousHash: k?.hash ?? null,
      ops,
    });
    if (res.unreadable) return { ok: false, unreadable: { rel: w.rel, ...(res.unreadable.errno !== undefined ? { errno: res.unreadable.errno } : {}) } };
    if (res.external) return { ok: false, external: { rel: w.rel, ...res.external } };
    if (res.failed) return { ok: false, failed: { onDiskState: res.failed.onDiskState === 'previous' ? 'previous' : 'new-undurable', ...(res.failed.errno !== undefined ? { errno: res.failed.errno } : {}) } };
    return { ok: true };
  }
  // Several files: the journal is the commit point.
  const name = nextJournalName(thirdlightDir);
  const journal: JournalDoc = {
    journalVersion: 1,
    projectId,
    writes: writes.map((w) => ({ rel: w.rel, bytes: w.bytes === null ? null : toBase64(w.bytes), sha256: w.bytes === null ? null : sha256HexNative(w.bytes) })),
  };
  if (!ops.dirExists(thirdlightDir)) {
    return { ok: false, failed: { onDiskState: 'previous', errno: 'ENOENT' } };
  }
  const jres = writeAtomic({ dir: thirdlightDir, target: join(thirdlightDir, name), bytes: jsonBytes(journal), allowedPreHashes: [], previousHash: null, ops });
  if (jres.failed) {
    // The journal is not durable: nothing is committed (a torn journal fails
    // its digest check and is reported at the next open, never applied).
    ops.removeFile(join(thirdlightDir, name));
    return { ok: false, failed: { onDiskState: 'previous', ...(jres.failed.errno !== undefined ? { errno: jres.failed.errno } : {}) } };
  }
  // Committed. Every file is renamed into place now, so readers see the new
  // bytes; flushing them to the disk (each file, each directory once) is left
  // to the background, and the journal stays until that is done.
  const inPlace: WriteOps = { ...ops, fsyncFile: () => undefined, fsyncDir: () => undefined };
  const files: string[] = [];
  const dirs = new Set<string>();
  for (const w of writes) {
    const r = applyWrite(inPlace, dir, gameRoot, w, dirs);
    // The journal stays on disk, not in flight: the next transaction or open completes it.
    if (!r.ok) return { ok: false, failed: { onDiskState: 'new-undurable', ...(r.errno !== undefined ? { errno: r.errno } : {}) } };
    if (w.bytes !== null) files.push(absOf(dir, gameRoot, w.rel));
  }
  scheduleFlush(ops, thirdlightDir, name, files, dirs);
  return { ok: true };
}

// ---- external changes --------------------------------------------------------------

/** One project file compared with what this backend last wrote (null: unchanged). */
export function changedFile(ops: WriteOps, dir: string, gameRoot: string, rel: string, known: KnownFile | undefined): { rel: string; bytes: Uint8Array; hash: string } | { rel: string; unreadable: true } | null {
  const pc = preCheck(ops, dir, gameRoot, rel, known);
  if (pc === null) return null;
  if ('external' in pc) return pc.external;
  if ('unreadable' in pc) return { rel, unreadable: true };
  return null;
}

/**
 * The first file of the project folder that differs from what this backend
 * last wrote (or null). The game folder's files are left to the file check:
 * a file moved outside the editor takes its sidecar along and the check
 * follows it, a new resource file is adopted and a changed one reloaded (a
 * file changed by hand is also found when a command writes it). Nor are
 * thousands of resource files read on every poll.
 */
export function firstChangedFile(ops: WriteOps, dir: string, gameRoot: string, state: V4State): { rel: string; bytes: Uint8Array; hash: string } | { rel: string; unreadable: true } | null {
  for (const [rel, known] of state.files) {
    if (gamePathOf(rel) !== null) continue;
    const c = changedFile(ops, dir, gameRoot, rel, known);
    if (c !== null) return c;
  }
  return null;
}

// ---- the record cache ----------------------------------------------------------------

/**
 * A copy of each asset's sidecar in the import cache (`cache/records/<id>.tlasset`,
 * git-ignored, rebuildable): when a sidecar is lost while the project is
 * closed (deleted by hand, dropped by a merge), the open puts it back from
 * here instead of losing the asset's id, settings and labels.
 */
export const RECORD_CACHE_SEGMENTS = ['cache', 'records'] as const;

/** Where an asset's cached sidecar is (null for an id that is not an id: a sidecar's `id` is read from disk and may name a path). */
export function recordCachePath(dir: string, assetId: string): string | null {
  return ID_RE.test(assetId) ? join(dir, ...RECORD_CACHE_SEGMENTS, `${assetId}${SIDECAR_SUFFIX}`) : null;
}

/**
 * Keep the record cache in step with the sidecars a transaction wrote (best
 * effort, not flushed: it is a cache). A sidecar the editor removed (an asset
 * deleted or forgotten) leaves the cache too, so the open does not put it
 * back; one it moved stays in it, written over.
 */
function mirrorSidecarRecords(ops: WriteOps, dir: string, writes: readonly FileWrite[], known: Pick<ReadonlyMap<string, KnownFile>, 'get'>): void {
  const sidecars = writes.filter((w) => isSidecarRel(w.rel));
  const kept = mirrorSidecars(ops, dir, sidecars.flatMap((w) => (w.bytes === null ? [] : [w.bytes])));
  for (const w of sidecars) {
    if (w.bytes !== null) continue;
    const before = known.get(w.rel);
    const doc = before === undefined ? null : parseSidecar(before.bytes);
    const cached = doc === null || kept.has(doc.id) ? null : recordCachePath(dir, doc.id);
    if (cached === null) continue;
    try {
      ops.removeFile(cached);
    } catch {
      // not cached
    }
  }
}

/** Sidecars' bytes into the record cache (one that holds no record is skipped); the ids it holds now. */
export function mirrorSidecars(ops: WriteOps, dir: string, sidecars: readonly Uint8Array[]): Set<string> {
  const kept = new Set<string>();
  const folder = join(dir, ...RECORD_CACHE_SEGMENTS);
  const unflushed: WriteOps = { ...ops, fsyncFile: () => undefined, fsyncDir: () => undefined };
  let folderMade = false;
  for (const bytes of sidecars) {
    const doc = parseSidecar(bytes);
    const target = doc === null || doc.record === undefined ? null : recordCachePath(dir, doc.id);
    if (target === null) continue;
    try {
      if (!folderMade) mkdirSync(folder, { recursive: true, mode: 0o755 });
      folderMade = true;
      writeAtomic({ dir: folder, target, bytes, allowedPreHashes: [], previousHash: null, ops: unflushed });
      kept.add(doc!.id);
    } catch {
      // a cache: the next write or open fills it
    }
  }
  return kept;
}

/** A cached sidecar of an asset (null: none, or not one this build reads). */
export function cachedSidecar(ops: WriteOps, dir: string, assetId: string): { bytes: Uint8Array; record: Record<string, unknown> } | null {
  const cached = recordCachePath(dir, assetId);
  if (cached === null) return null;
  try {
    const bytes = ops.readFile(cached);
    const doc = parseSidecar(bytes);
    return doc === null || doc.record === undefined || doc.id !== assetId ? null : { bytes, record: doc.record };
  } catch {
    return null;
  }
}

/** Snapshot foreign bytes of one file into `.thirdlight/recovery/` (name or null). */
export function snapshotForeignFile(thirdlightDir: string, bytes: Uint8Array, ops: WriteOps, stamp?: () => string): string | null {
  return snapshotForeignBytes(thirdlightDir, bytes, ops, stamp);
}

// ---- a project's files from v3 values (the upgrade and new projects) ---------------

/** The files of a whole project at the scene's revision, retry records empty. */
export interface ProjectFilesV4 {
  project: { manifest: ProjectManifestV2; content: ContentCatalogV4; scene: SceneV4 };
  manifest: FileWrite;
  scene: FileWrite;
  content: FileWrite;
  /** Each resource its own file in the game folder (`@game/…` keys). */
  resources: FileWrite[];
  notes: string[];
}

/**
 * The v4 files of a project given as v3 values (manifest v1, one v3 scene,
 * the v3 content block): converted by the model (`migrateProjectV3ToV4`),
 * validated and normalized by `validateProjectV4`. The automatic v3 → v4
 * upgrade and a new empty project both build a project this one way, so a
 * new project is byte for byte what the upgrade of the same v3 project gives.
 */
export function projectFilesFromV3(
  projectId: string,
  manifest: Manifest,
  scene: SceneV3,
  content: ContentCatalogV3,
  /** A new project's look, given to its first scene when that scene has none of its own. */
  environment?: Readonly<SceneEnvironment>,
  /** The schema 8 steps it takes (absent: all; an empty new project is 3D and needs no 2D conversion). */
  steps?: readonly Schema8Step[],
): { ok: true; files: ProjectFilesV4 } | { ok: false; message: string } {
  const { project, notes } = migrateProjectV3ToV4(manifest, scene, content, steps);
  const scenes = environment === undefined ? project.scenes : project.scenes.map((sc, i) => (i === 0 && (sc as SceneV4).environment === undefined ? { ...sc, environment } : sc));
  const v = validateProjectV4(project.manifest, project.content, scenes);
  if (!v.ok) return { ok: false, message: v.errors[0]?.message ?? 'unknown' };
  const sceneV4 = v.normalized.scenes[0] as SceneV4;
  return {
    ok: true,
    files: {
      project: { manifest: v.normalized.manifest, content: v.normalized.content, scene: sceneV4 },
      manifest: { rel: MANIFEST_REL_V4, bytes: manifestV2Bytes(v.normalized.manifest) },
      scene: { rel: sceneRel(sceneV4.sceneId), bytes: sceneFileBytes(projectId, sceneV4, []) },
      content: { rel: CONTENT_REL, bytes: contentFileBytes(projectId, sceneV4.revision, v.normalized.content, []) },
      resources: resourceFilesOf(v.normalized.content, new Map()).writes,
      notes,
    },
  };
}

/** The id of a new project's scene (its manifest v1 view names it too). */
export const DEFAULT_SCENE_ID = 'scene-main';

/**
 * The files of a NEW project (revision 0): one scene "Main" holding the
 * camera and the two starter lights (the runtime renders lit materials, so a
 * scene without lights plays black; they are ordinary entities the user can
 * edit) and an empty content catalog. Built as a v3 project and converted
 * like the automatic upgrade (`projectFilesFromV3`), so a new project and an
 * upgraded one take the same shape.
 *
 * Why these values: the camera 0.5 m up and 4 m out at 60° frames a 1 m box
 * resting at the origin (where the editor's first box lands) with room around
 * it; the sun is a white key from above-front at 1.2 casting shadows, the
 * ambient a cool fill at 0.6 so shadowed sides stay readable. The GameObject
 * menu's directional and ambient lights are these same values (descriptors).
 */
export function defaultProjectFilesV4(
  projectId: string,
  name: string,
  createdAt: string,
  engineVersion: string,
): { ok: true; files: ProjectFilesV4 } | { ok: false; message: string } {
  const identity = { rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const scene = validateSceneV3({
    schemaVersion: 3,
    sceneId: DEFAULT_SCENE_ID,
    revision: 0,
    entities: [
      {
        id: 'cam-main',
        name: 'Main Camera',
        components: {
          transform: { position: [0, 0.5, 4], ...identity },
          camera: { type: 'perspective', fovY: 60, near: 0.1, far: 100 },
        },
      },
      {
        id: 'light-0001',
        name: 'Sun',
        components: {
          transform: { position: [0, 10, 0], ...identity },
          light: { type: 'directional', color: '#ffffff', intensity: 1.2, direction: [0.4, -1, -0.3], castShadow: true },
        },
      },
      {
        id: 'light-0002',
        name: 'Ambient',
        components: {
          transform: { position: [0, 0, 0], ...identity },
          light: { type: 'ambient', color: '#8090a8', intensity: 0.6 },
        },
      },
    ],
  });
  if (!scene.ok) return { ok: false, message: `the default scene failed v3 validation: ${scene.errors[0]?.message ?? 'unknown'}` };
  // The settings whose engine default changed are written out at their new value (NEW_PROJECT_SETTINGS).
  const content = validateContentV3({ assets: [], prefabs: [], behaviors: [], settings: { ...NEW_PROJECT_SETTINGS }, behaviorTrust: { entries: [] }, game: null });
  if (!content.ok) return { ok: false, message: `the empty content block failed v3 validation: ${content.errors[0]?.message ?? 'unknown'}` };
  const manifest: Manifest = {
    schemaVersion: 1,
    engineVersion,
    id: projectId,
    name,
    createdAt,
    scenes: [{ id: DEFAULT_SCENE_ID, path: 'scenes/main.json' }],
  };
  // A new project is 3D (no scene plane): the 2D conversion is for projects that were 2D.
  return projectFilesFromV3(projectId, manifest, scene.normalized, content.normalized, NEW_PROJECT_ENVIRONMENT, SCHEMA_8_STEPS.filter((st) => st.recorded !== true));
}

// ---- migration v3 → v4 on disk -----------------------------------------------------

/**
 * Upgrade a v3 project directory in place (automatic): the v3
 * envelope is copied to `.thirdlight/migrated-v3/main.json` (git-ignored
 * process state — a safety copy), then one journaled transaction writes
 * `project.json` (v2), `content.json`, `scenes/<sceneId>.json` and removes
 * `scenes/main.json`. The migration notes are returned for the problems log.
 */
export function migrateDirV3ToV4(
  ops: WriteOps,
  dir: string,
  thirdlightDir: string,
  projectId: string,
  manifest: Manifest,
  scene: SceneV3,
  content: ContentCatalogV3,
  envelopeBytes: Uint8Array,
  gameRoot: string,
): { ok: true; notes: string[] } | { ok: false; error: LoadDetail } {
  const built = projectFilesFromV3(projectId, manifest, scene, content);
  if (!built.ok) {
    return { ok: false, error: { code: 'envelope_invalid', path: '', message: `the automatic v3 → v4 upgrade does not validate: ${built.message}`, expected: 'a valid v4 project' } };
  }
  const { files: pf } = built;
  const notes = pf.notes;
  const backupDir = join(thirdlightDir, 'migrated-v3');
  try {
    if (!ops.dirExists(thirdlightDir)) return { ok: false, error: { code: 'envelope_invalid', path: '', message: 'the project has no .thirdlight directory', expected: '.thirdlight/' } };
    if (!ops.dirExists(backupDir)) mkdirSync(backupDir, { mode: 0o755 });
  } catch {
    // mkdir raced or failed: the atomic write below reports a real failure
  }
  const copy = writeAtomic({ dir: backupDir, target: join(backupDir, 'main.json'), bytes: envelopeBytes, allowedPreHashes: [], previousHash: null, ops });
  if (copy.failed) return { ok: false, error: { code: 'envelope_invalid', path: '', message: 'could not keep a copy of the v3 envelope before upgrading', expected: 'a writable .thirdlight/' } };
  const writes: FileWrite[] = [...pf.resources, pf.content, pf.scene, pf.manifest];
  if (pf.scene.rel !== 'scenes/main.json') writes.push({ rel: 'scenes/main.json', bytes: null });
  const known = new Map<string, KnownFile>();
  for (const rel of [MANIFEST_REL_V4, 'scenes/main.json']) {
    try {
      const b = ops.readFile(join(dir, rel));
      known.set(rel, { bytes: b, hash: sha256HexNative(b) });
    } catch {
      // absent: the transaction's pre-check treats it as new
    }
  }
  const res = writeTransaction(ops, dir, thirdlightDir, projectId, known, writes, gameRoot);
  if (!res.ok) {
    const why = 'external' in res ? `${res.external.rel} changed during the upgrade` : 'unreadable' in res ? `${res.unreadable.rel} is unreadable` : `write failed (${res.failed.errno ?? res.failed.onDiskState})`;
    return { ok: false, error: { code: 'envelope_invalid', path: '', message: `the automatic v3 → v4 upgrade could not be written: ${why}`, expected: 'a writable project directory' } };
  }
  return { ok: true, notes: ['upgraded from storage v3 to v4 (one file per scene)', ...notes] };
}
