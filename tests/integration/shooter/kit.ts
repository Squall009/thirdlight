/**
 * The shooter starter's game without a screen: a project made from the
 * template as a user makes it, built as Play builds it, and played by a
 * player that sees where it is and presses what a person would.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createBehaviorCompiler } from '@thirdlight/behavior-build';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import { buildContentClosureM3 } from '@thirdlight/exporter';
import { openRuntimeContent, prepareSceneCatalog } from '@thirdlight/game-host';
import { audioDurationsFromAssetRows, effectParametersOf, physics3DConfigOf, resolveSnapshotHierarchy, uiDocumentsForRuntime } from '@thirdlight/runtime';
import { sha256Hex } from '@thirdlight/shared';

import { writeClosure } from '../../support/game-folder';
import type { ContentRoute } from '../../support/publish-script';

export type Any = any;

const TOKEN = 'shooter-test-token';
const ORIGINS = { authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502' };

export interface Game {
  /** What a harness starts it with. */
  readonly config: Any;
  /** The objects of its scene as the game has them. */
  readonly objects: readonly Any[];
  /** Its files, as an export has them. */
  write(dir: string): void;
  dispose(): void;
}

/** A project made from the template, with what `edit` does to it as an editor would, and built. */
export async function madeGame(template: string, edit?: (be: ContentRoute) => Promise<void>): Promise<Game> {
  const { backend, teardown } = await createTestBackend({ tokens: [{ token: TOKEN, scope: 'admin' }], authoringOrigins: [ORIGINS.authoringOrigin], ...ORIGINS, engineRoot: resolve(import.meta.dirname, '..', '..', '..') });
  const origin = `http://127.0.0.1:${backend.portAuthoring}`;
  const post = (path: string, body: Any): Promise<Response> =>
    fetch(`${origin}/api/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const made = await post('admin/projects', { projectId: 'game', name: 'Game', template });
    if (made.status !== 201) throw new Error((await made.text()).slice(0, 2000));
    await edit?.({ origin, token: TOKEN, projectId: 'game', command: async (body) => (await post('projects/game/commands', body)).json() as Any });
    const { service, textureSlots } = backend._test;
    const captured = service.readCapturedV3('game');
    if (!captured.ok) throw new Error('no project');
    const { scene, content, scenes, startScenes } = captured.read as Any;
    // No clock: this backend makes the parts of its models on the same thread, and a script would wait for them.
    const compiler = createBehaviorCompiler({}) as never;
    const built = await buildContentClosureM3({ service, compiler, textureSlots, projectId: 'game', revision: scene.revision, capturedAt: '2026-01-01T00:00:00Z', scene, content, scenes, startScenes });
    if (!built.ok) throw new Error(JSON.stringify(built.error).slice(0, 2000));
    return await opened(built.closure);
  } finally {
    await teardown();
  }
}

/** A build as a page opens it: the start snapshot with what its content files hold, and its scripts in a folder they are run from. */
async function opened(c: Any): Promise<Game> {
  const files = new Map<string, Uint8Array>([...c.contentFileArtifacts, ...c.sceneArtifacts].map((f: Any) => [f.path, f.bytes]));
  const io = {
    read: async (path: string): Promise<ArrayBuffer> => {
      const bytes = files.get(path);
      if (bytes === undefined) throw new Error(`the build has no "${path}"`);
      return bytes.slice().buffer as ArrayBuffer;
    },
    sha256Hex: async (bytes: Uint8Array): Promise<string> => sha256Hex(bytes),
  };
  const open = await openRuntimeContent<Any>(c.manifest, io);
  const m = open.manifest;
  const catalog = await prepareSceneCatalog(m.scenes, io, open.catalog);
  // The scripts import the code they share by where the files lie.
  const dir = mkdtempSync(join(testTempBase(), 'tl-shooter-'));
  for (const a of [...c.behaviorArtifacts, ...c.libraryArtifacts]) {
    mkdirSync(dirname(join(dir, a.path)), { recursive: true });
    writeFileSync(join(dir, a.path), a.bytes);
  }
  const snapshot = resolveSnapshotHierarchy({
    snapshotId: m.snapshotId,
    projectId: m.projectId,
    revision: m.revision,
    scene: JSON.parse(new TextDecoder().decode(c.sceneBytes)),
    scenes: catalog.rows,
    tags: m.tags,
    animators: m.animators,
    prefabs: m.prefabs,
    materialIds: m.materials.map((x: Any) => x.materialId),
    effectParameters: effectParametersOf(m.effects),
    environmentPresets: (m.environment?.presets ?? []).map((x: Any) => x.presetId),
    uiDocuments: uiDocumentsForRuntime(m.uiDocuments, m.players),
    audioDurations: audioDurationsFromAssetRows(open.facts as never),
    ...(m.rigs !== undefined ? { rigs: m.rigs } : {}),
    ...(m.players !== undefined ? { players: m.players } : {}),
  } as never) as Any;
  return {
    config: {
      snapshot,
      settings: m.settings,
      physics: physics3DConfigOf(snapshot.scene.entities, m.settings, { layers: m.collisionLayers ?? [], required: true, ...(m.players !== undefined ? { players: m.players } : {}) }),
      modules: m.modules.map((x: Any) => x.id),
      behaviors: m.behaviors.map((row: Any) => ({ row, url: pathToFileURL(join(dir, row.path)).href })),
      enginePins: m.enginePins,
      loadScene: catalog.loadScene,
    },
    objects: snapshot.scene.entities,
    write: (to) => writeClosure(to, c),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}
