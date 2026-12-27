/**
 * An exported game's folder as the server reads one, made in a test without
 * the backend and without the page's bundles: the real content closure of a
 * scene (the one Play and exports are built from) written to disk, with
 * scripts given as plain ES module text.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { buildContentClosureM3 } from '@thirdlight/exporter';
import { sha256Hex } from '@thirdlight/shared';

type Any = any;
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

export interface GameFolderSource {
  readonly projectId?: string;
  /** The scenes, the first one the start scene (one scene: `entities`). */
  readonly entities?: readonly Any[];
  readonly scenes?: readonly { readonly sceneId: string; readonly start?: boolean; readonly entities: readonly Any[]; readonly [field: string]: unknown }[];
  /** Scripts by behavior id: the module's text, its declared properties and the transforms it moves (its own object's, unless it says so). */
  readonly scripts?: Readonly<Record<string, { readonly text: string; readonly properties?: readonly Any[]; readonly owns?: readonly string[] }>>;
  /** More of the project's content (prefabs, modes, save schema, …). */
  readonly content?: Readonly<Record<string, unknown>>;
  readonly settings?: Readonly<Record<string, unknown>>;
}

/** Write the build of `src` into `dir`; returns its build id. */
export async function writeGameFolder(dir: string, src: GameFolderSource): Promise<string> {
  const scripts = Object.entries(src.scripts ?? {}).map(([behaviorId, s]) => ({ behaviorId, bytes: utf8(s.text), owns: s.owns ?? ['@self'], declaration: { properties: s.properties ?? [] } }));
  const rows = scripts.map((s) => ({
    behaviorId: s.behaviorId,
    displayName: s.behaviorId,
    declaration: s.declaration,
    source: { sourceDigest: sha256Hex(s.bytes), sourceByteLength: s.bytes.length, entryPath: 'src/index.ts', fileCount: 1, manifestDigest: sha256Hex(utf8(s.behaviorId)), outputDigest: sha256Hex(s.bytes), outputByteLength: s.bytes.length, requiredModules: ['@thirdlight/runtime'], ...(s.owns.length > 0 ? { ownedTransforms: s.owns } : {}), publishedRevision: 1 },
    publishedRevision: 1,
  }));
  const byDigest = new Map(scripts.map((s) => [sha256Hex(s.bytes), s.bytes]));
  const scenes = (src.scenes ?? [{ sceneId: 'scene-main', start: true, entities: src.entities ?? [] }]).map(({ start: _start, ...scene }) => ({ schemaVersion: 4, revision: 1, ...scene }));
  const startScenes = (src.scenes ?? [{ sceneId: 'scene-main', start: true }]).filter((s, i) => s.start === true || i === 0).map((s) => s.sceneId);
  // The start document is that of every start scene together.
  const start = { ...scenes[0], entities: scenes.filter((s) => startScenes.includes(s.sceneId as string)).flatMap((s) => (s as Any).entities) };
  const content = { assets: [], prefabs: [], behaviors: rows, settings: { ...(src.settings ?? {}) }, behaviorTrust: { entries: [] }, scenes: scenes.map((s) => ({ sceneId: s.sceneId, name: s.sceneId })), startScenes, ...(src.content ?? {}) };
  const service: Any = {
    query: (q: Any) => (q.op === 'queryBehaviors' ? { ok: true, behaviors: rows, total: rows.length, offset: 0, limit: 128 } : { ok: true, manifest: { revision: 1 }, revision: 1 }),
    readSourceBlob: (_id: string, { digest }: { digest: string }) => ({ ok: true, bytes: byDigest.get(digest)! }),
    locateBlobs: () => ({ ok: true, results: [] }),
    locateImportedArtifact: () => null,
  };
  // The scripts are ES modules already: what is compiled is what was written.
  const compiler: Any = { pinnedModules: {}, compile: async (input: { containerBytes: Uint8Array }) => ({ ok: true, outputBytes: input.containerBytes, outputDigest: sha256Hex(input.containerBytes) }) };
  const built = await buildContentClosureM3({ service, compiler, projectId: src.projectId ?? 'game-0001', revision: 1, capturedAt: '2026-01-01T00:00:00Z', scene: start, content, scenes, startScenes });
  if (!built.ok) throw new Error(`the game folder did not build: ${JSON.stringify(built.error).slice(0, 2000)}`);
  writeBuild(dir, built.closure);
  return built.closure.buildId;
}

/** Write a build into `dir`: what a server reads of an exported game. (The files of block worlds are not in it.) */
export function writeBuild(dir: string, c: Any): void {
  const files: [string, Uint8Array][] = [['manifest.json', c.manifestBytes], ['scene.json', c.sceneBytes]];
  for (const a of [...c.assetArtifacts, ...c.behaviorArtifacts, ...c.sceneArtifacts, ...c.bufferArtifacts, ...c.contentFileArtifacts, ...c.libraryArtifacts]) files.push([a.path, a.bytes]);
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
}
