/**
 * The page side of additive scenes, shared by the editor's Play
 * page and the exported game. A v4 build ships every scene as
 * `scenes/<sceneId>.json` (listed in `manifest.scenes` with its digest) and
 * every instance-set buffer as `content/sha256/<digest>` (`manifest.buffers`).
 *
 * - `prepareSceneCatalog` reads the start scenes once (their entity ids become
 *   the snapshot's scene membership) and returns the loader the host calls
 *   when the game asks for another scene; each scene's look (sky, fog, post,
 *   wind) is handed on as its document is read;
 * - `bufferResolver` reads and verifies instance-set buffers and block chunk
 *   data on demand (a loaded scene's layers read their cells through it).
 *
 * Every read is re-hashed against the manifest before it is used. The page
 * owns the fetch (`read`); nothing here reaches the network by itself.
 */
import { sceneEntitiesFromDocument, type LoadedSceneBatch, type RuntimeSceneRow } from '@thirdlight/runtime';


/** One `manifest.scenes` row. */
export interface ManifestSceneRow {
  readonly sceneId: string;
  readonly path: string;
  readonly digest: string;
  readonly byteLength: number;
  readonly start: boolean;
  /** The scene's default plane (absent: none). */
  readonly plane?: { readonly axis: 'x' | 'z'; readonly origin: number };
}

/** One `manifest.buffers` row. */
export interface ManifestBufferRow {
  readonly digest: string;
  readonly byteLength: number;
}

export interface SceneCatalogIo {
  /** Read one manifest-declared relative path. */
  readonly read: (path: string) => Promise<ArrayBuffer>;
  readonly sha256Hex: (bytes: Uint8Array) => Promise<string>;
}

async function readVerified(io: SceneCatalogIo, path: string, digest: string, byteLength: number): Promise<ArrayBuffer> {
  const buf = await io.read(path);
  if (buf.byteLength !== byteLength) throw new Error(`${path}: ${buf.byteLength} bytes, the manifest says ${byteLength}`);
  if ((await io.sha256Hex(new Uint8Array(buf))) !== digest) throw new Error(`${path}: the digest does not match the manifest`);
  return buf;
}

/**
 * The snapshot's scene rows (start scenes with their members) and the
 * scene loader for `GameHostConfig.loadScene`.
 */
export async function prepareSceneCatalog(
  rows: readonly ManifestSceneRow[],
  io: SceneCatalogIo,
  /** A v5 build's catalog: a scene's load reads its dependency file with it. */
  catalog?: { sceneEntries(sceneId: string): Promise<unknown> | null },
  /** Each scene's look as its document is read (a start scene's at once, another's when it loads). */
  onLook?: (sceneId: string, look: SceneLookLike | null) => void,
): Promise<{ rows: RuntimeSceneRow[]; loadScene: (sceneId: string) => Promise<LoadedSceneBatch['entities']> }> {
  const out: RuntimeSceneRow[] = [];
  for (const row of rows) {
    const plane = row.plane !== undefined ? { plane: row.plane } : {};
    if (!row.start) {
      out.push({ sceneId: row.sceneId, start: false, ...plane });
      continue;
    }
    const doc = JSON.parse(new TextDecoder().decode(await readVerified(io, row.path, row.digest, row.byteLength))) as { entities?: { id?: unknown }[]; environment?: unknown };
    const entityIds = (doc.entities ?? []).map((e) => e.id).filter((id): id is string => typeof id === 'string');
    out.push({ sceneId: row.sceneId, start: true, entityIds, ...plane });
    onLook?.(row.sceneId, lookOf(doc));
  }
  const bySceneId = new Map(rows.map((r) => [r.sceneId, r]));
  const loadScene = async (sceneId: string): Promise<LoadedSceneBatch['entities']> => {
    const row = bySceneId.get(sceneId);
    if (row === undefined) throw new Error(`scene "${sceneId}" is not part of this build`);
    // The scene and the entries it needs, read together (the entries are known before its objects arrive).
    const [bytes] = await Promise.all([readVerified(io, row.path, row.digest, row.byteLength), catalog?.sceneEntries(sceneId) ?? null]);
    const doc: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const res = sceneEntitiesFromDocument(doc, sceneId);
    if (!res.ok) throw new Error(res.message);
    onLook?.(sceneId, lookOf(doc));
    return res.entities;
  };
  return { rows: out, loadScene };
}

/**
 * A build's scenes and its start document for a game that starts in another
 * scene than the project's own start (a server's): that scene, and with it
 * the start scenes that hold a player's character when neither it nor the
 * project (`players`: its settings give a player without one a character)
 * has any.
 */
export async function startingIn(sceneId: string, build: { readonly revision: number; readonly rows: readonly ManifestSceneRow[]; readonly players: boolean }, io: SceneCatalogIo): Promise<{ readonly rows: readonly ManifestSceneRow[]; readonly scene: unknown }> {
  const { rows } = build;
  const chosen = rows.find((r) => r.sceneId === sceneId);
  if (chosen === undefined) throw new Error(`this build has no scene "${sceneId}"`);
  const { loadScene } = await prepareSceneCatalog(rows.map((r) => ({ ...r, start: false })), io);
  const plays = (entities: LoadedSceneBatch['entities']): boolean => entities.some((e) => (e.components as { readonly controller?: unknown }).controller !== undefined);
  const starts = new Map([[sceneId, await loadScene(sceneId)]]);
  if (!build.players && !plays(starts.get(sceneId)!)) {
    for (const r of rows) {
      if (!r.start || starts.has(r.sceneId)) continue;
      const entities = await loadScene(r.sceneId);
      if (plays(entities)) starts.set(r.sceneId, entities);
    }
  }
  // The scene the game is about comes first: its look is the one shown.
  return {
    rows: [chosen, ...rows.filter((r) => r !== chosen)].map((r) => ({ ...r, start: starts.has(r.sceneId) })),
    scene: { schemaVersion: 4, sceneId, revision: build.revision, entities: [...starts.values()].flat() },
  };
}

/** A scene's look as its document carries it (sky, fog, post, wind; project-model `SceneEnvironment`). */
export interface SceneLookLike {
  readonly sky?: unknown;
  readonly fog?: unknown;
  readonly post?: unknown;
  readonly wind?: unknown;
}

/** The look a scene document carries (null: none, the engine defaults). */
function lookOf(doc: unknown): SceneLookLike | null {
  const env = (doc as { environment?: unknown } | null)?.environment;
  return typeof env === 'object' && env !== null && !Array.isArray(env) ? (env as SceneLookLike) : null;
}

/** The buffer resolver (instance sets: the adapter's `models.resolveBuffer`; block layers' chunk data). */
export function bufferResolver(rows: readonly ManifestBufferRow[], io: SceneCatalogIo): (digest: string) => Promise<ArrayBuffer> {
  const byDigest = new Map(rows.map((r) => [r.digest, r]));
  return (digest: string) => {
    const row = byDigest.get(digest);
    if (row === undefined) return Promise.reject(new Error(`buffer ${digest.slice(0, 12)}… is not part of this build`));
    return readVerified(io, `content/sha256/${digest}`, digest, row.byteLength);
  };
}

/** One `manifest.contentFiles` row (project-model `ManifestContentFileRow`). */
export interface ManifestContentFileRowLike {
  readonly key: string;
  readonly path: string;
  readonly digest: string;
  readonly byteLength: number;
}

/** The content file blocks a reader knows (project-model `MANIFEST_CONTENT_FILE_KEYS`). */
const CONTENT_FILE_KEYS: ReadonlySet<string> = new Set(['materials', 'materialFunctions', 'uiDocuments', 'dialogue', 'buffers']);

/**
 * Read a verified manifest's content files (materials, material
 * functions, UI documents, dialogue, the instance buffer table: the blocks
 * that grow with a project's content) and put each block back under its key.
 * Each file is read once, in parallel, and checked against its row (length
 * and SHA-256; the rows are bound by the manifest's buildId) before it is
 * parsed. A missing, changed or unknown file throws, naming it. The manifest
 * itself is not changed; the result is a new object.
 */
export async function expandManifestContentFiles<M extends { readonly contentFiles?: readonly ManifestContentFileRowLike[] }>(manifest: M, io: SceneCatalogIo): Promise<M> {
  const rows = manifest.contentFiles ?? [];
  const blocks = await Promise.all(
    rows.map(async (row) => {
      if (!CONTENT_FILE_KEYS.has(row.key)) throw new Error(`content file ${row.path}: unknown block "${row.key}"`);
      if (Object.prototype.hasOwnProperty.call(manifest, row.key)) throw new Error(`content file ${row.path}: the manifest already has "${row.key}"`);
      const buf = await readVerified(io, row.path, row.digest, row.byteLength);
      return [row.key, JSON.parse(new TextDecoder().decode(buf)) as unknown] as const;
    }),
  );
  const out: Record<string, unknown> = { ...manifest };
  for (const [key, value] of blocks) out[key] = value;
  return out as M;
}
