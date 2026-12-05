/**
 * Manifest v5 — a small runtime manifest and the catalog it points at.
 *
 * A v4 manifest held every asset row, prefab and rig inline, so its size grew
 * with the project (9 MB for a full-size game) and a page read all of it
 * before anything started. A v5 build splits the same content the way
 * Addressables' catalog and Godot's dependency lists do:
 *
 * - `manifest.json` keeps the build's identity, the resolved settings, the
 *   start scene ids and the location of the catalog root (`catalog`: path,
 *   digest, byte length). Its size does not depend on how many assets,
 *   resources or scenes the project has.
 * - The catalog root (a content file, like every file below) lists the
 *   project-wide blocks' files by key, every scene (its file and its
 *   dependency file) and the entry shards.
 * - A block that grows with the project (prefabs, materials, UI documents,
 *   dialogue, behaviors, …) is its own file, split into parts past
 *   `CATALOG_PART_BYTES` (a list's parts concatenate, a map's merge).
 * - Every shipped asset has one catalog entry (the v4 asset row plus its
 *   address, labels and the assets it depends on), in shards sorted by id;
 *   the root names each shard's first and last id, so a lookup reads one
 *   shard. Shard boundaries follow each id's hash, so adding an asset
 *   changes one shard, not every shard after it.
 * - Each scene's dependency file holds the entries its objects need
 *   (directly, through materials, prefabs, models' material maps and its
 *   bake), so loading a scene reads its own file and nothing else; the
 *   `dependencies` block does the same for the project-wide blocks.
 * - `facts` is what the simulation must know of every asset from its first
 *   step (model bounds and material maps, audio durations; texture ids when
 *   graph materials have parameters): a few fields per asset, not its row.
 *
 * Every file is `content/sha256/<digest>` (its compact JSON bytes), listed
 * with its digest and length by the file above it, so the manifest's
 * `buildId` covers the whole catalog. Pure: no I/O, no clock; the caller
 * supplies `capturedAt` and may supply a faster SHA-256.
 */
import { sha256Hex } from '@thirdlight/shared';
import { isPlaneLock } from './plane-lock';
import { MANIFEST_CONTENT_FILE_MAX_BYTES, RUNTIME_CONTENT_MANIFEST_MAX_BYTES, RUNTIME_CONTENT_TYPE, type ManifestBehaviorInput } from './manifest';
import {
  blockDigest,
  canonicalManifestBlocks,
  contentFileBlockProblem,
  libraryRowsProblem,
  manifestBlocksProblem,
  manifestLibraryRows,
  manifestModuleRows,
  manifestToolchain,
  M3_ENGINE_PINS,
  M3_OPTIONAL_SETTINGS_KEYS,
  M3_RECIPE_VERSIONS,
  M3_SETTINGS_KEYS,
  MANIFEST_CONTENT_FILE_KEYS,
  RUNTIME_CONTENT_MANIFEST_VERSION_4,
  manifestAssetRow,
  sortedBehaviorRows,
  validateManifestV2,
  type ExpandedRuntimeContentManifest,
  type CaptureManifestV2Input,
  type ManifestAssetInputV2,
  type ManifestContentFileKey,
  type ManifestErrorV2,
  type ManifestLibraryRow,
  type ManifestSceneRow,
  type MediaBlock,
  type MediaAnimationRow,
  type RuntimeContentManifestV2,
} from './manifest-v2';
import { compact, deepFreeze, listFile, listParts, listText, mapParts, shardEntries, type MadeFile, type Part } from './catalog-files';
import { ID_RE, isPlainObject } from './validate';
import { canonicalVoxelMaterialMaps, voxelMaterialMapsProblem, type VoxelMaterialMapRow } from './voxel-material-maps';
import { isAddress, loadableRowsProblem, type LoadableRow } from './loadable';
import { isAssetLabel } from './content-assets';
import type { GameplaySettings } from './types-v2';
import { isDigest } from './content-helpers';
import { canonicalShippedVoxelWorld, shippedVoxelWorldsProblem, type ShippedVoxelWorld } from '@thirdlight/voxel';
import { canonicalDressings, validateDressings, type DressingDef } from './dressing';
import { canonicalVoxelKits, validateVoxelKits, type VoxelKit } from './voxel-kit';
import { VOXEL_TEXTURE_MAPS, type VoxelTextureMap } from './voxel-materials';
import type { ModelErrorV2 } from './errors';

export const RUNTIME_CONTENT_MANIFEST_VERSION_5 = 5 as const;

export { CATALOG_PART_BYTES, CATALOG_SHARD_ENTRIES } from './catalog-files';

/** One file of a build, listed by digest (`content/sha256/<digest>`). */
export interface CatalogFileRef {
  path: string;
  digest: string;
  byteLength: number;
}

/** A file with its bytes (what a build writes or serves). */
export interface CatalogFile extends CatalogFileRef {
  bytes: Uint8Array;
}

/** The v5 manifest keys in their canonical order (`buildId` last). */
export const MANIFEST_KEYS_V5 = [
  'manifestVersion',
  'type',
  'projectId',
  'revision',
  'snapshotId',
  'capturedAt',
  'sceneDigest',
  'contentDigest',
  'settingsDigest',
  'mediaDigest',
  'settings',
  // The scenes the game starts with.
  'start',
  // The catalog root's file.
  'catalog',
  'modules',
  'enginePins',
  'recipes',
  'toolchain',
  'buildOptionsDigest',
  'buildId',
] as const;

/** The v5 manifest document (key order = `MANIFEST_KEYS_V5`). */
export interface RuntimeContentManifestV5 {
  manifestVersion: 5;
  type: string;
  projectId: string;
  revision: number;
  snapshotId: string;
  capturedAt: string;
  sceneDigest: string;
  contentDigest: string;
  settingsDigest: string;
  mediaDigest: string;
  settings: GameplaySettings;
  start: string[];
  catalog: CatalogFileRef;
  modules: ReadonlyArray<Record<string, unknown>>;
  enginePins: ReadonlyArray<Record<string, unknown>>;
  recipes: Record<string, number>;
  toolchain: Record<string, unknown>;
  buildOptionsDigest: string;
  buildId: string;
}

/**
 * The catalog's blocks, in their file order. The v4 manifest's inline blocks
 * and content files, plus: `media` (the animation rows), `behaviors` (the
 * compiled behavior rows), `loadable` (what scripts may load by address or
 * label), `facts` (what the simulation needs of each asset) and
 * `dependencies` (the entries the project-wide blocks need).
 */
export const CATALOG_BLOCK_KEYS = [
  'tags',
  'effects',
  'environment',
  'lighting',
  'animators',
  'rigs',
  'modelColliders',
  'prefabs',
  'input',
  'collisionLayers',
  'saveSchema',
  'uiThemes',
  'modes',
  'timelines',
  'eventCues',
  'shell',
  'materials',
  'materialFunctions',
  'uiDocuments',
  'dialogue',
  'buffers',
  'media',
  'behaviors',
  'loadable',
  'facts',
  'dependencies',
  // The voxel worlds an export ships (each world's region files as content files); Play reads its worlds from the backend.
  'voxelWorlds',
  // The voxel kits (each its record as authored, game data untouched): the world draws its cases with them.
  'voxelKits',
  // The dressings the shipped voxel materials name (each its record as authored): the worlds' cover grows by them.
  'dressings',
  // The voxel surfaces' texture arrays (a map's assembled array id each): the worlds draw the materials' texture sets from them.
  'voxelTextures',
  // The voxel materials' map files, one KTX2 a (map, texture) as made once, each shipped with its mip parts: H1, add-only.
  'voxelMaterialMaps',
] as const;
export type CatalogBlockKey = (typeof CATALOG_BLOCK_KEYS)[number];

/** The blocks that are maps (their parts merge); the other split blocks are lists (their parts concatenate). */
const MAP_BLOCKS: ReadonlySet<string> = new Set(['rigs', 'modelColliders', 'lighting']);

/** One block file of the root (a block in several parts has one row per part, in order). */
export interface CatalogBlockRow extends CatalogFileRef {
  key: CatalogBlockKey;
}

/** One scene of the root: its file and the file of the entries it needs. */
export interface CatalogSceneRow extends ManifestSceneRow {
  dependencies: CatalogFileRef;
}

/** One entry shard: the entries whose ids run from `first` to `last`. */
export interface CatalogShardRow extends CatalogFileRef {
  first: string;
  last: string;
  count: number;
}

/** The catalog root document. */
export interface CatalogRootV5 {
  files: CatalogBlockRow[];
  scenes?: CatalogSceneRow[];
  entries: CatalogShardRow[];
  libraries?: ManifestLibraryRow[];
}

/** One catalog entry: a v4 asset row, with its names and what it needs. */
export type CatalogEntry = Record<string, unknown> & {
  assetId: string;
  kind: string;
  version: number;
  sourceDigest: string;
  sourceByteLength: number;
  path: string;
  address?: string;
  labels?: string[];
  /** The assets this one needs to draw or play (a model's textures through its material map). */
  dependencies?: string[];
};

/** A captured asset with its names and dependencies. */
export interface ManifestAssetInputV5 extends ManifestAssetInputV2 {
  address?: string;
  labels?: readonly string[];
  dependencies?: readonly string[];
}

/** One scene of a v5 capture: its row and the asset ids it needs. */
export interface CaptureSceneV5 extends ManifestSceneRow {
  dependencies: readonly string[];
}

/**
 * The v5 capture's input: the v4 capture's (the same project-wide blocks, in
 * the same form), with the start scene ids, each scene's and each asset's
 * dependencies and what the project-wide blocks need.
 */
export type CaptureManifestV5Input = Omit<CaptureManifestV2Input, 'assets' | 'scenes' | 'scene' | 'sceneDigest' | 'contentDigest' | 'loadable'> & {
  sceneDigest: string;
  contentDigest: string;
  /** The start scene ids, in start order. */
  start: readonly string[];
  /** Every scene, with the asset ids each needs. */
  scenes?: readonly CaptureSceneV5[];
  /** Every shipped asset. */
  assets: readonly ManifestAssetInputV5[];
  /** The asset ids the project-wide blocks need (environment, effects, UI, shell, timelines, event cues, block types, animators, glyphs). */
  dependencies?: readonly string[];
  /** What scripts may load by address or label (only what the build holds). */
  loadable?: readonly LoadableRow[];
  /** The voxel worlds the build ships with their region files (an export; absent: none, as in Play). */
  voxelWorlds?: readonly ShippedVoxelWorld[];
  /** The project's voxel kits (absent or empty: none). */
  voxelKits?: readonly VoxelKit[];
  /** The dressings the shipped voxel materials name (absent or empty: none). */
  dressings?: readonly DressingDef[];
  /** The voxel surfaces' texture arrays by map (`albedo`, `normal`, `orm`: shipped texture ids; absent or empty: none). */
  voxelTextures?: Readonly<Partial<Record<VoxelTextureMap, string>>>;
  /** The voxel materials' map files (absent or empty: none; the page draws flat colours for the sets). */
  voxelMaterialMaps?: readonly VoxelMaterialMapRow[];
  /** SHA-256 (lowercase hex) of the files' bytes (default: project-model's portable one). */
  sha256?: (bytes: Uint8Array) => string;
};

export type CaptureManifestV5Result =
  | { ok: true; manifest: RuntimeContentManifestV5; bytes: Uint8Array; buildId: string; root: CatalogRootV5; files: CatalogFile[] }
  | { ok: false; error: ManifestErrorV2 };

function v5Error(code: string, message: string, reason?: string, found?: unknown): ManifestErrorV2 {
  return { code, cls: code === 'internal' ? 'internal' : 'validation', message: message.slice(0, 256), ...(reason !== undefined ? { reason } : {}), ...(found !== undefined ? { found } : {}) };
}

/** The manifest's canonical bytes (`JSON.stringify(value, null, 2) + "\n"`, as every manifest before). */
function fileBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * A catalog file's canonical bytes: `JSON.stringify(value) + "\n"`, compact
 * (these files are read by machines, and at full size are half the bytes to
 * send, hash and parse of the indented form).
 */
function catalogBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

/** The catalog entry of one captured asset (the v4 row, then its names and dependencies). */
function entryOf(row: Record<string, unknown>, a: ManifestAssetInputV5): CatalogEntry {
  return {
    ...(row as CatalogEntry),
    ...(a.address !== undefined ? { address: a.address } : {}),
    ...(a.labels !== undefined && a.labels.length > 0 ? { labels: [...a.labels] } : {}),
    ...(a.dependencies !== undefined && a.dependencies.length > 0 ? { dependencies: [...new Set(a.dependencies)].sort() } : {}),
  };
}

/** Whether a materials block has a graph material with parameters (the simulation then checks texture ids). */
function hasGraphParameters(materials: unknown): boolean {
  return Array.isArray(materials) && materials.some((m) => (m as { graph?: unknown } | null)?.graph !== undefined && ((m as { parameters?: unknown[] }).parameters ?? []).length > 0);
}

/**
 * The `facts` rows: what the simulation reads of every shipped asset from its
 * first step (every model with its bounds, material map and stamp materials, the
 * last telling the voxel worlds which static objects their prop cells stand for; an audio file's
 * duration; a texture's id when graph materials have parameters). Ascending
 * by id.
 */
function factRows(entries: readonly CatalogEntry[], textures: boolean): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const e of entries) {
    const row = factRowOf(e, textures);
    if (row !== null) out.push(row);
  }
  return out;
}

/** Each entry's fact row, once per frozen entry (with and without texture rows). */
const factRowsOf = [new WeakMap<object, Record<string, unknown> | null>(), new WeakMap<object, Record<string, unknown> | null>()] as const;
function factRowOf(e: CatalogEntry, textures: boolean): Record<string, unknown> | null {
  const memo = factRowsOf[textures ? 1 : 0];
  const known = memo.get(e);
  if (known !== undefined) return known;
  let row: Record<string, unknown> | null = null;
  // Every model (a page knows from these whether the build draws models at all).
  if (e.kind === 'model') row = { assetId: e.assetId, kind: 'model', ...(e['bounds'] !== undefined ? { bounds: e['bounds'] } : {}), ...(e['materials'] !== undefined ? { materials: e['materials'] } : {}), ...(e['textures'] !== undefined ? { textures: e['textures'] } : {}), ...(e['voxelStamp'] !== undefined ? { voxelStamp: e['voxelStamp'] } : {}) };
  else if (e.kind === 'audio' && e['durationMs'] !== undefined) row = { assetId: e.assetId, kind: 'audio', durationMs: e['durationMs'] };
  else if (e.kind === 'texture' && textures) row = { assetId: e.assetId, kind: 'texture' };
  if (Object.isFrozen(e)) memo.set(e, row === null ? null : deepFreeze(row));
  return row;
}

/** Each frozen captured asset's catalog entry, made once (frozen: its text is remembered too). */
const catalogEntries = new WeakMap<object, CatalogEntry>();
function entryFor(a: ManifestAssetInputV5): CatalogEntry {
  if (!Object.isFrozen(a)) return entryOf(manifestAssetRow(a), a);
  let e = catalogEntries.get(a);
  if (e === undefined) {
    e = deepFreeze(entryOf(manifestAssetRow(a), a));
    catalogEntries.set(a, e);
  }
  return e;
}

/**
 * `captureManifestV5(input)` — the v5 manifest and its catalog files from one
 * captured state (the same inputs as the v4 capture, plus each scene's and
 * each asset's dependencies). Byte-identical for the same input.
 */
export function captureManifestV5(input: CaptureManifestV5Input): CaptureManifestV5Result {
  const hash = input.sha256 ?? sha256Hex;
  for (const [name, value] of [
    ['sceneDigest', input.sceneDigest],
    ['contentDigest', input.contentDigest],
  ] as const) {
    if (!isDigest(value)) return { ok: false, error: v5Error('field_value', `${name} must be 64 lowercase hex`) };
  }
  const files = new Map<string, CatalogFile>();
  let tooLarge: string | null = null;
  const add = (made: MadeFile, what: string): CatalogFileRef => {
    if (made.bytes.length > MANIFEST_CONTENT_FILE_MAX_BYTES && tooLarge === null) tooLarge = what;
    const ref = { path: `content/sha256/${made.digest}`, digest: made.digest, byteLength: made.bytes.length };
    if (!files.has(made.digest)) files.set(made.digest, { ...ref, bytes: made.bytes });
    return ref;
  };
  const made = (bytes: Uint8Array): MadeFile => ({ bytes, digest: hash(bytes) });
  const file = (value: unknown, what: string): CatalogFileRef => add(made(catalogBytes(value)), what);

  // The entries (every shipped asset, ascending id then version), their shards and the facts the simulation needs.
  const entries = [...input.assets].sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : a.version - b.version)).map(entryFor);
  const entriesById = new Map<string, CatalogEntry[]>();
  for (const e of entries) {
    const list = entriesById.get(e.assetId);
    if (list === undefined) entriesById.set(e.assetId, [e]);
    else list.push(e);
  }
  const entriesOf = (ids: readonly string[]): CatalogEntry[] => [...new Set(ids)].sort().flatMap((id) => entriesById.get(id) ?? []);
  const shardRows: CatalogShardRow[] = shardEntries(entries).map((shard) => ({ first: shard[0]!.assetId, last: shard[shard.length - 1]!.assetId, count: shard.length, ...add(listFile(shard, 'shard', () => listText(shard), hash), 'an entry shard') }));

  // The blocks, each in its file or parts, in the catalog's key order.
  const { inline, files: contentBlocks } = canonicalManifestBlocks(input);
  const blocks: Partial<Record<CatalogBlockKey, unknown>> = {
    ...inline,
    ...contentBlocks,
    ...(input.media.animation.length > 0 ? { media: input.media.animation } : {}),
    ...(input.behaviors.length > 0 ? { behaviors: sortedBehaviorRows(input.behaviors) } : {}),
    ...(input.loadable !== undefined && input.loadable.length > 0 ? { loadable: input.loadable.map((r) => ({ kind: r.kind, id: r.id, ...(r.address !== undefined ? { address: r.address } : {}), ...(r.labels !== undefined ? { labels: [...r.labels] } : {}) })) } : {}),
  };
  const facts = factRows(entries, hasGraphParameters(contentBlocks.materials));
  if (facts.length > 0) blocks.facts = facts;
  const shared = entriesOf(input.dependencies ?? []);
  if (shared.length > 0) blocks.dependencies = shared;
  if (input.voxelKits !== undefined && input.voxelKits.length > 0) blocks.voxelKits = canonicalVoxelKits(input.voxelKits);
  if (input.dressings !== undefined && input.dressings.length > 0) blocks.dressings = canonicalDressings(input.dressings);
  const voxelTextures = Object.fromEntries(VOXEL_TEXTURE_MAPS.flatMap((m) => (input.voxelTextures?.[m] !== undefined ? [[m, input.voxelTextures[m]]] : [])));
  if (Object.keys(voxelTextures).length > 0) blocks.voxelTextures = voxelTextures;
  if (input.voxelMaterialMaps !== undefined && input.voxelMaterialMaps.length > 0) blocks.voxelMaterialMaps = canonicalVoxelMaterialMaps(input.voxelMaterialMaps);
  if (input.voxelWorlds !== undefined && input.voxelWorlds.length > 0) blocks.voxelWorlds = [...input.voxelWorlds].sort((a, b) => (a.world < b.world ? -1 : a.world > b.world ? 1 : 0)).map(canonicalShippedVoxelWorld);
  const fileRows: CatalogBlockRow[] = [];
  for (const key of CATALOG_BLOCK_KEYS) {
    const value = blocks[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    const parts: Part[] = Array.isArray(value) ? listParts(value) : MAP_BLOCKS.has(key) && isPlainObject(value) ? mapParts(value as Record<string, unknown>) : [{ value, items: null, text: () => compact(value) }];
    if (parts.length === 0) continue;
    for (const part of parts) {
      const bytes = (): MadeFile => made(new TextEncoder().encode(`${part.text()}\n`));
      fileRows.push({ key, ...add(part.items !== null ? listFile(part.items, `block:${key}`, part.text, hash) : bytes(), `the ${key} file`) });
    }
  }

  // Every scene with the file of the entries it needs.
  const sceneRows: CatalogSceneRow[] | undefined = input.scenes?.map((sc) => {
    const needed = entriesOf(sc.dependencies);
    return { sceneId: sc.sceneId, path: sc.path, digest: sc.digest, byteLength: sc.byteLength, start: sc.start, ...(sc.plane !== undefined ? { plane: { ...sc.plane } } : {}), dependencies: add(listFile(needed, `scene:${sc.sceneId}`, () => listText(needed), hash), `the ${sc.sceneId} dependency file`) };
  });

  const root: CatalogRootV5 = {
    files: fileRows,
    ...(sceneRows !== undefined ? { scenes: sceneRows } : {}),
    entries: shardRows,
    ...(input.libraries !== undefined && input.libraries.length > 0 ? { libraries: manifestLibraryRows(input.libraries) } : {}),
  };
  const catalog = file(root, 'the catalog root');
  if (tooLarge !== null) return { ok: false, error: v5Error('limits_exceeded', `${tooLarge} exceeds ${MANIFEST_CONTENT_FILE_MAX_BYTES} bytes`) };

  const { toolchain, buildOptionsDigest } = manifestToolchain();
  const withoutBuildId: Record<string, unknown> = {
    manifestVersion: RUNTIME_CONTENT_MANIFEST_VERSION_5,
    type: RUNTIME_CONTENT_TYPE,
    projectId: input.projectId,
    revision: input.revision,
    snapshotId: `${input.projectId}@r${input.revision}`,
    capturedAt: input.capturedAt,
    sceneDigest: input.sceneDigest,
    contentDigest: input.contentDigest,
    settingsDigest: blockDigest(input.settings),
    mediaDigest: blockDigest(input.media),
    settings: input.settings,
    start: [...input.start],
    catalog,
    modules: manifestModuleRows(input.moduleIds),
    enginePins: (input.enginePins ?? M3_ENGINE_PINS).map((p) => ({ id: p.id, version: p.version, apiVersion: p.apiVersion })),
    recipes: { ...(input.recipes ?? M3_RECIPE_VERSIONS) },
    toolchain,
    buildOptionsDigest,
  };
  const buildId = hash(manifestBuildIdInputV5(withoutBuildId)!);
  const manifest = { ...withoutBuildId, buildId } as unknown as RuntimeContentManifestV5;
  const bytes = fileBytes(manifest);
  if (bytes.length > RUNTIME_CONTENT_MANIFEST_MAX_BYTES) return { ok: false, error: v5Error('limits_exceeded', `the manifest exceeds ${RUNTIME_CONTENT_MANIFEST_MAX_BYTES} bytes`) };
  return { ok: true, manifest, bytes, buildId, root, files: [...files.values()] };
}

/**
 * The same captured manifest at another capture time: what a build of an
 * unchanged project (the same revision, the same catalog files) answers
 * without making the catalog again. Only `capturedAt`, and so `buildId`,
 * differ; the bytes are what `captureManifestV5` makes for that time.
 */
export function restampManifestV5(manifest: RuntimeContentManifestV5, capturedAt: string, sha256?: (bytes: Uint8Array) => string): { manifest: RuntimeContentManifestV5; bytes: Uint8Array; buildId: string } {
  const hash = sha256 ?? sha256Hex;
  const withoutBuildId: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(manifest)) if (k !== 'buildId') withoutBuildId[k] = k === 'capturedAt' ? capturedAt : v;
  const buildId = hash(manifestBuildIdInputV5(withoutBuildId)!);
  const next = { ...withoutBuildId, buildId } as unknown as RuntimeContentManifestV5;
  return { manifest: next, bytes: fileBytes(next), buildId };
}

/**
 * The exact bytes `buildId` covers for a v5 manifest: the document without
 * `buildId`, keys in `MANIFEST_KEYS_V5` order. Null when a key is missing.
 */
export function manifestBuildIdInputV5(manifest: Readonly<Record<string, unknown>>): Uint8Array | null {
  const without: Record<string, unknown> = {};
  for (const key of MANIFEST_KEYS_V5) {
    if (key === 'buildId') continue;
    if (!(key in manifest)) return null;
    without[key] = manifest[key];
  }
  return fileBytes(without);
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function fileRefProblem(v: unknown, what: string): string | null {
  if (!isPlainObject(v)) return `${what} is not a file row`;
  const r = v as Record<string, unknown>;
  if (!isDigest(r['digest']) || r['path'] !== `content/sha256/${String(r['digest'])}`) return `${what}: path is content/sha256/<digest>`;
  const n = r['byteLength'];
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MANIFEST_CONTENT_FILE_MAX_BYTES) return `${what}: byteLength is 1..${MANIFEST_CONTENT_FILE_MAX_BYTES}`;
  return null;
}

/** The settings block rule (the six registry keys in order, then the optional ones set, in order; numbers). */
function settingsProblem(settings: unknown): string | null {
  if (!isPlainObject(settings)) return 'settings must be an object';
  const keys = Object.keys(settings);
  const extra = keys.slice(M3_SETTINGS_KEYS.length).map((k) => (M3_OPTIONAL_SETTINGS_KEYS as readonly string[]).indexOf(k));
  if (keys.length < M3_SETTINGS_KEYS.length || !M3_SETTINGS_KEYS.every((k, i) => keys[i] === k) || extra.some((i, n) => i < 0 || (n > 0 && i <= extra[n - 1]!))) {
    return 'settings must carry the six registry keys in registry order, then only the optional engine settings the project sets, in registry order';
  }
  for (const k of keys) if (typeof (settings as Record<string, unknown>)[k] !== 'number') return `settings.${k} must be a number`;
  return null;
}

/**
 * `validateManifestV5(doc)` — the strict v5 reader of `manifest.json`: the
 * exact key set in order, the identity fields, the settings rule and digest,
 * the start ids, the catalog row and the `buildId` over the document.
 * The media digest is checked against the media file when it is read.
 */
export function validateManifestV5(doc: unknown, opts: { sha256?: (bytes: Uint8Array) => string; /** false: the caller checks the buildId (a page hashes with WebCrypto). */ buildId?: boolean } = {}): { ok: true; manifest: RuntimeContentManifestV5 } | { ok: false; error: ManifestErrorV2 } {
  const bad = (message: string, reason = 'field_value', found?: unknown): { ok: false; error: ManifestErrorV2 } => ({ ok: false, error: v5Error('manifest_invalid', message, reason, found) });
  if (!isPlainObject(doc)) return bad('the manifest is not an object');
  const d = doc as Record<string, unknown>;
  if (d['manifestVersion'] !== RUNTIME_CONTENT_MANIFEST_VERSION_5) return bad('manifestVersion is not 5', 'manifest_version', d['manifestVersion']);
  const keys = Object.keys(d);
  if (keys.join(',') !== MANIFEST_KEYS_V5.join(',')) {
    const unknown = keys.find((k) => !(MANIFEST_KEYS_V5 as readonly string[]).includes(k));
    if (unknown !== undefined) return bad(`unknown manifest key "${unknown}"`, 'unknown_key', unknown);
    const missing = MANIFEST_KEYS_V5.find((k) => !(k in d));
    if (missing !== undefined) return bad(`missing manifest key "${missing}"`, 'missing_key');
    return bad('the manifest keys are not in their canonical order', 'key_order');
  }
  if (d['type'] !== RUNTIME_CONTENT_TYPE) return bad('type is not the runtime-content discriminator', 'field_value', d['type']);
  const projectId = d['projectId'];
  const revision = d['revision'];
  if (typeof projectId !== 'string' || typeof revision !== 'number' || !Number.isInteger(revision)) return bad('projectId/revision must be a string/integer');
  if (d['snapshotId'] !== `${projectId}@r${revision}`) return bad('snapshotId does not match <projectId>@r<revision>', 'field_value', d['snapshotId']);
  for (const key of ['sceneDigest', 'contentDigest', 'settingsDigest', 'mediaDigest', 'buildOptionsDigest', 'buildId'] as const) {
    if (!isDigest(d[key])) return bad(`${key} must be 64 lowercase hex`, 'field_value', d[key]);
  }
  const settingsWhy = settingsProblem(d['settings']);
  if (settingsWhy !== null) return bad(settingsWhy);
  if (blockDigest(d['settings']) !== d['settingsDigest']) return bad('settingsDigest does not match the settings block', 'digest_mismatch');
  const start = d['start'];
  if (!Array.isArray(start) || start.some((s) => typeof s !== 'string' || !ID_RE.test(s)) || new Set(start).size !== start.length) return bad('start is a list of distinct scene ids');
  const catalogWhy = fileRefProblem(d['catalog'], 'catalog');
  if (catalogWhy !== null) return bad(catalogWhy);
  for (const key of ['modules', 'enginePins'] as const) if (!Array.isArray(d[key])) return bad(`${key} must be a list`);
  if (!isPlainObject(d['recipes']) || !isPlainObject(d['toolchain'])) return bad('recipes and toolchain must be objects');
  const preimage = manifestBuildIdInputV5(d);
  if (preimage === null || (opts.buildId !== false && (opts.sha256 ?? sha256Hex)(preimage) !== d['buildId'])) return bad('buildId does not match the manifest document', 'digest_mismatch', d['buildId']);
  return { ok: true, manifest: doc as unknown as RuntimeContentManifestV5 };
}

/** Why a catalog root does not have its shape (null: it does). */
export function catalogRootProblem(doc: unknown): string | null {
  if (!isPlainObject(doc)) return 'the catalog root is not an object';
  const d = doc as Record<string, unknown>;
  for (const k of Object.keys(d)) if (!['files', 'scenes', 'entries', 'libraries'].includes(k)) return `the catalog root has an unknown key "${k}"`;
  if (!Array.isArray(d['files']) || !Array.isArray(d['entries'])) return 'the catalog root lists its files and entry shards';
  let lastAt = -1;
  let lastKey = '';
  for (const [i, raw] of (d['files'] as unknown[]).entries()) {
    const why = fileRefProblem(raw, `files[${i}]`);
    if (why !== null) return why;
    const key = (raw as Record<string, unknown>)['key'];
    const at = (CATALOG_BLOCK_KEYS as readonly unknown[]).indexOf(key);
    if (at < 0) return `files[${i}] names no catalog block`;
    if (at < lastAt) return 'the block files are not in the catalog key order';
    // Only a list or a map is in several parts.
    if (at === lastAt && !MAP_BLOCKS.has(lastKey) && !LIST_BLOCKS.has(lastKey)) return `the ${lastKey} block is one file`;
    lastAt = at;
    lastKey = String(key);
    if (Object.keys(raw as object).join(',') !== 'key,path,digest,byteLength') return `files[${i}] has the keys key, path, digest, byteLength`;
  }
  if (d['scenes'] !== undefined) {
    if (!Array.isArray(d['scenes'])) return 'scenes is a list';
    const seen = new Set<string>();
    for (const [i, raw] of (d['scenes'] as unknown[]).entries()) {
      if (!isPlainObject(raw)) return `scenes[${i}] is not an object`;
      const r = raw as Record<string, unknown>;
      const keys = Object.keys(r).join(',');
      if (keys !== 'sceneId,path,digest,byteLength,start,dependencies' && keys !== 'sceneId,path,digest,byteLength,start,plane,dependencies') return `scenes[${i}] has the keys sceneId, path, digest, byteLength, start, plane (optional), dependencies`;
      if (r['plane'] !== undefined && !isPlaneLock(r['plane'])) return `scenes[${i}].plane is not a plane`;
      if (typeof r['sceneId'] !== 'string' || !ID_RE.test(r['sceneId']) || seen.has(r['sceneId'])) return `scenes[${i}] has no distinct scene id`;
      seen.add(r['sceneId']);
      if (r['path'] !== `scenes/${r['sceneId']}.json` || !isDigest(r['digest']) || typeof r['byteLength'] !== 'number' || typeof r['start'] !== 'boolean') return `scenes[${i}] is not a scene file row`;
      const why = fileRefProblem(r['dependencies'], `scenes[${i}].dependencies`);
      if (why !== null) return why;
    }
  }
  let last = '';
  for (const [i, raw] of (d['entries'] as unknown[]).entries()) {
    const why = fileRefProblem(raw, `entries[${i}]`);
    if (why !== null) return why;
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).join(',') !== 'first,last,count,path,digest,byteLength') return `entries[${i}] has the keys first, last, count, path, digest, byteLength`;
    if (typeof r['first'] !== 'string' || typeof r['last'] !== 'string' || !(r['first'] <= r['last']) || (i > 0 && !(last < r['first']))) return 'the entry shards are not in ascending, non-overlapping id order';
    if (typeof r['count'] !== 'number' || !Number.isInteger(r['count']) || r['count'] < 1) return `entries[${i}].count is a positive integer`;
    last = r['last'];
  }
  if (d['libraries'] !== undefined) {
    const why = libraryRowsProblem(d['libraries']);
    if (why !== null) return `libraries: ${why}`;
  }
  return null;
}

/** The blocks that are lists (their parts concatenate). */
const LIST_BLOCKS: ReadonlySet<string> = new Set(['tags', 'effects', 'animators', 'prefabs', 'collisionLayers', 'uiThemes', 'modes', 'timelines', 'eventCues', 'materials', 'materialFunctions', 'uiDocuments', 'buffers', 'media', 'behaviors', 'loadable', 'facts', 'dependencies', 'voxelWorlds', 'voxelKits', 'dressings', 'voxelMaterialMaps']);

/** Why a list of catalog entries is not one (null: it is): shape, ascending ids. */
export function catalogEntriesProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return 'the entries are a list';
  let last = '';
  for (const [i, raw] of v.entries()) {
    if (!isPlainObject(raw)) return `entry ${i} is not an object`;
    const e = raw as Record<string, unknown>;
    if (typeof e['assetId'] !== 'string' || !ID_RE.test(e['assetId'])) return `entry ${i} has no asset id`;
    if (!['model', 'audio', 'texture', 'font'].includes(e['kind'] as string)) return `entry ${e['assetId']}: kind must be "model", "audio", "texture" or "font"`;
    if (typeof e['version'] !== 'number' || !Number.isInteger(e['version']) || e['version'] < 1) return `entry ${e['assetId']}: version is a positive integer`;
    if (!isDigest(e['sourceDigest']) || e['path'] !== `content/sha256/${e['sourceDigest']}`) return `entry ${e['assetId']}: path does not match its sourceDigest`;
    if (typeof e['sourceByteLength'] !== 'number' || !Number.isInteger(e['sourceByteLength']) || e['sourceByteLength'] < 0) return `entry ${e['assetId']}: sourceByteLength is a byte count`;
    if (e['address'] !== undefined && !isAddress(e['address'])) return `entry ${e['assetId']}: address is not an address`;
    if (e['labels'] !== undefined && (!Array.isArray(e['labels']) || !e['labels'].every(isAssetLabel))) return `entry ${e['assetId']}: labels are not labels`;
    if (e['dependencies'] !== undefined && (!Array.isArray(e['dependencies']) || e['dependencies'].some((x) => typeof x !== 'string' || !ID_RE.test(x)))) return `entry ${e['assetId']}: dependencies are asset ids`;
    if (i > 0 && e['assetId'] < last) return 'the entries are not in ascending asset id order';
    last = e['assetId'];
  }
  return null;
}

/**
 * Why a whole catalog block (its parts put together) does not validate (null:
 * it does). `context` carries the other blocks a block is checked with (the
 * material functions for the materials, the input for the UI documents).
 */
export function catalogBlockProblem(key: CatalogBlockKey, value: unknown, context: { readonly materialFunctions?: unknown; readonly input?: unknown } = {}): string | null {
  if ((MANIFEST_CONTENT_FILE_KEYS as readonly string[]).includes(key)) return contentFileBlockProblem(key as ManifestContentFileKey, value, context);
  switch (key) {
    case 'media':
      if (!Array.isArray(value) || value.some((r) => !isPlainObject(r) || typeof (r as Record<string, unknown>)['entityId'] !== 'string' || typeof (r as Record<string, unknown>)['assetId'] !== 'string')) return 'media is a list of animation rows';
      return null;
    case 'behaviors':
      if (!Array.isArray(value) || value.some((r) => !isPlainObject(r) || typeof (r as Record<string, unknown>)['behaviorId'] !== 'string' || (r as Record<string, unknown>)['path'] !== `behaviors/${String((r as Record<string, unknown>)['outputDigest'])}.js`)) return 'behaviors is a list of behavior rows';
      return null;
    case 'loadable':
      return loadableRowsProblem(value);
    case 'facts':
      if (!Array.isArray(value) || value.some((r) => !isPlainObject(r) || typeof (r as Record<string, unknown>)['assetId'] !== 'string' || !['model', 'audio', 'texture'].includes((r as Record<string, unknown>)['kind'] as string))) return 'facts is a list of asset facts';
      return null;
    case 'dependencies':
      return catalogEntriesProblem(value);
    case 'voxelWorlds':
      return shippedVoxelWorldsProblem(value);
    case 'voxelTextures':
      return voxelTexturesProblem(value);
    case 'voxelMaterialMaps':
      return voxelMaterialMapsProblem(value);
    case 'dressings': {
      const errors: ModelErrorV2[] = [];
      validateDressings(value, '/dressings', errors);
      return errors.length === 0 ? null : `dressings: ${errors[0]!.message} (${errors[0]!.path ?? ''})`;
    }
    case 'voxelKits': {
      const errors: ModelErrorV2[] = [];
      validateVoxelKits(value, '/voxelKits', errors);
      return errors.length === 0 ? null : `voxelKits: ${errors[0]!.message} (${errors[0]!.path ?? ''})`;
    }
    default: {
      const e = manifestBlocksProblem({ [key]: value });
      return e === null ? null : `${key}: ${e.message}`;
    }
  }
}

/** Why a `voxelTextures` block is not one (null: it is): an object of texture ids by map, at least one. */
function voxelTexturesProblem(v: unknown): string | null {
  if (!isPlainObject(v)) return 'voxelTextures is an object of texture ids by map';
  const keys = Object.keys(v);
  if (keys.length === 0) return 'voxelTextures names at least one map';
  for (const k of keys) {
    if (!(VOXEL_TEXTURE_MAPS as readonly string[]).includes(k)) return `voxelTextures: "${k}" is not a map (${VOXEL_TEXTURE_MAPS.join(', ')})`;
    const id = (v as Record<string, unknown>)[k];
    if (typeof id !== 'string' || !ID_RE.test(id)) return `voxelTextures.${k} is a texture id`;
  }
  return null;
}

/** Put a block's parts together (a list's parts concatenate, a map's merge; a single part is itself). */
export function joinCatalogParts(key: string, parts: readonly unknown[]): unknown {
  if (parts.length === 1 && !LIST_BLOCKS.has(key)) return parts[0];
  if (MAP_BLOCKS.has(key)) return Object.assign({}, ...(parts as Record<string, unknown>[]));
  return (parts as unknown[][]).flat();
}

// ---------------------------------------------------------------------------
// Reading a whole build (tools, tests, and a v4 manifest's upgrade)
// ---------------------------------------------------------------------------

/**
 * A build read whole, in the v4 shape: every block under its key, every
 * catalog entry as `assets`, the scenes' rows. What a tool or a test reads
 * (a game page reads the catalog lazily, `game-host`).
 */
export type ExpandedRuntimeContent = ExpandedRuntimeContentManifest & {
  /** The start scene ids. */
  start?: string[];
  /** v5: every catalog entry (the `assets` rows with their names). */
  entries?: CatalogEntry[];
  /** v5: the facts the simulation reads, and what the project-wide blocks need. */
  facts?: Record<string, unknown>[];
  dependencies?: CatalogEntry[];
  /** v5: each scene's dependency entries. */
  sceneDependencies?: Record<string, CatalogEntry[]>;
};

/**
 * Read one build whole: a v5 manifest with every file of its catalog (each
 * checked against its row), or a v4 manifest with its content files. `read`
 * returns a declared path's bytes (null: missing). Throws naming the first
 * problem.
 */
export function readRuntimeContentSync(doc: unknown, read: (path: string) => Uint8Array | null, opts: { sha256?: (bytes: Uint8Array) => string } = {}): ExpandedRuntimeContent {
  const hash = opts.sha256 ?? sha256Hex;
  const readFile = (ref: CatalogFileRef, what: string): unknown => {
    const bytes = read(ref.path);
    if (bytes === null) throw new Error(`${what} (${ref.path}) is missing`);
    if (bytes.length !== ref.byteLength || hash(bytes) !== ref.digest) throw new Error(`${what} (${ref.path}) does not match its digest`);
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  };
  const version = (doc as { manifestVersion?: unknown } | null)?.manifestVersion;
  if (version === RUNTIME_CONTENT_MANIFEST_VERSION_4) {
    const v = validateManifestV2(doc);
    if (!v.ok) throw new Error(v.error.message);
    const m = doc as RuntimeContentManifestV2;
    const out: Record<string, unknown> = { ...m };
    for (const row of m.contentFiles ?? []) out[row.key] = readFile(row, `content file ${row.key}`);
    return { ...(out as unknown as ExpandedRuntimeContent), ...(m.scenes !== undefined ? { start: m.scenes.filter((s) => s.start).map((s) => s.sceneId) } : {}) };
  }
  const v = validateManifestV5(doc, opts);
  if (!v.ok) throw new Error(v.error.message);
  const m = v.manifest;
  const root = readFile(m.catalog, 'the catalog root') as CatalogRootV5;
  const why = catalogRootProblem(root);
  if (why !== null) throw new Error(why);
  const parts = new Map<string, unknown[]>();
  for (const row of root.files) {
    const list = parts.get(row.key) ?? [];
    list.push(readFile(row, `the ${row.key} file`));
    parts.set(row.key, list);
  }
  const blocks: Record<string, unknown> = {};
  for (const [key, list] of parts) blocks[key] = joinCatalogParts(key, list);
  for (const key of CATALOG_BLOCK_KEYS) {
    if (!(key in blocks)) continue;
    const problem = catalogBlockProblem(key, blocks[key], { materialFunctions: blocks['materialFunctions'], input: blocks['input'] });
    if (problem !== null) throw new Error(problem);
  }
  const media: MediaBlock = { animation: (blocks['media'] as MediaAnimationRow[] | undefined) ?? [] };
  if (blockDigest(media) !== m.mediaDigest) throw new Error('mediaDigest does not match the media file');
  const entries: CatalogEntry[] = [];
  for (const shard of root.entries) {
    const list = readFile(shard, 'an entry shard');
    const problem = catalogEntriesProblem(list);
    if (problem !== null) throw new Error(problem);
    entries.push(...(list as CatalogEntry[]));
  }
  const sceneDependencies: Record<string, CatalogEntry[]> = {};
  for (const sc of root.scenes ?? []) sceneDependencies[sc.sceneId] = readFile(sc.dependencies, `the ${sc.sceneId} dependency file`) as CatalogEntry[];
  const { media: _rows, behaviors, loadable, facts, dependencies, ...rest } = blocks;
  return {
    ...(m as unknown as RuntimeContentManifestV2),
    ...(rest as Partial<ExpandedRuntimeContentManifest>),
    ...(root.scenes !== undefined ? { scenes: root.scenes.map((s) => ({ sceneId: s.sceneId, path: s.path, digest: s.digest, byteLength: s.byteLength, start: s.start, ...(s.plane !== undefined ? { plane: s.plane } : {}) })) } : {}),
    assets: entries.map(({ address: _a, labels: _l, dependencies: _d, ...row }) => row),
    ...(loadable !== undefined ? { loadable: loadable as LoadableRow[] } : {}),
    media,
    behaviors: (behaviors as Record<string, unknown>[] | undefined) ?? [],
    ...(root.libraries !== undefined ? { libraries: root.libraries } : {}),
    start: [...m.start],
    entries,
    ...(facts !== undefined ? { facts: facts as Record<string, unknown>[] } : {}),
    ...(dependencies !== undefined ? { dependencies: dependencies as CatalogEntry[] } : {}),
    sceneDependencies,
  } as ExpandedRuntimeContent;
}
