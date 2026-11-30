/**
 * Archived with the block layers' retirement: this case of
 * tests/integration/m39c-linked-prefabs/prefab-commands.test.ts wrote block
 * footprints, which a project can no longer make (block layers and
 * footprints are a retired format, kept as stored; footprints write no cells
 * any more). Kept as it was, with the file's harness.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { testTempBase } from '@thirdlight/backend/testing';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prefabPartId, prefabStageId } from '@thirdlight/project-model';
import { RESULT_ASSEMBLED_MAX } from '@thirdlight/protocol';

import { pasteValuesOf, type SelectionRead } from '../../../../../packages/editor/src/session/copy-values';
import { Projection } from '../../../../../packages/editor/src/session/projection';
import { api, connectWs, mkRequestId, mkSessionId, startBackend, type TestBackend, type TestWs } from '../../../../../packages/backend/src/test-helpers';
import type { Any } from '../../../../../tests/integration/3d/character-kit';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';

describe('linked-copy commands at the backend: block footprints', () => {
  let tb: TestBackend;
  let exportRoot: string;
  let ws: TestWs;
  let projection: Projection;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const readJson = (path: string): Any => JSON.parse(readFileSync(path, 'utf8'));
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const post = async (op: string, args: Record<string, unknown>, requestId = mkRequestId()): Promise<Any> =>
    api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId, origin: { kind: 'mcp', clientId: 'prefab-commands' }, args }, token: tb.adminToken, origin: null });
  /** A fresh read of what the editor shows: every object, assembled. */
  const fresh = async (): Promise<Any[]> => ((await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'queryEntities', projectId: PID, args: { limit: 16_384 } }, token: tb.adminToken, origin: null })).json as Any).entities;
  const shape = (es: readonly Any[]): Record<string, unknown> => Object.fromEntries(es.map((e) => [e.id, { parentId: e.parentId ?? null, name: e.name ?? null, components: e.components }]));
  /** One command, its frame applied to the projection, the projection checked against a fresh read. */
  const send = async (op: string, args: Record<string, unknown>): Promise<Any> => {
    const requestId = mkRequestId();
    const r = await post(op, args, requestId);
    expect(r.status, `${op} ${JSON.stringify(r.json).slice(0, 600)}`).toBe(200);
    const frame = (await ws.waitFor((x) => (x as Any).type === 'mutation.applied' && (x as Any).requestId === requestId, 30_000)) as Any;
    expect(projection.applyMutationApplied(frame)).toEqual({ deduped: false, gap: false, applied: true });
    expect(shape(projection.listEntities()), `${op}: the projection is a fresh read`).toEqual(shape(await fresh()));
    return r.json;
  };
  const refused = async (op: string, args: Record<string, unknown>): Promise<Any> => {
    const r = await post(op, args);
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).not.toBe(200);
    return (r.json as Any).error;
  };
  const prefab = (prefabId: string): Any => {
    const folder = join(dir(), 'assets', 'prefabs');
    const f = readdirSync(folder).find((n) => readJson(join(folder, n)).id === prefabId);
    if (f === undefined) throw new Error(`no prefab file for ${prefabId}`);
    return readJson(join(folder, f)).data;
  };
  const stored = (id: string): Any => (readJson(join(dir(), 'scenes', 'scene-main.json')).scene.entities as Any[]).find((e) => e.id === id);
  const view = async (id: string): Promise<Any> => (await fresh()).find((e) => e.id === id);

  let doorRoot = '';
  let panel = '';
  let handleRoot = '';

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-prefab-commands-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
    const make = async (prefabId: string, name: string, child?: string): Promise<string[]> => {
      const root = (await post('createEntity', { kind: 'box', name, sceneId: 'scene-main' })).json.createdId as string;
      if (child !== undefined) await post('createEntity', { kind: 'box', name: child, parentId: root, transform: { position: [0.4, 0, 0] } });
      expect((await post('createPrefab', { prefabId, displayName: name, sourceEntityId: root })).status).toBe(200);
      await post('deleteEntity', { entityId: root });
      return (prefab(prefabId).entities as Any[]).map((e) => e.localId as string);
    };
    [doorRoot, panel] = (await make('door', 'Door', 'Panel')) as [string, string];
    [handleRoot] = (await make('handle', 'Handle')) as [string];
    const sessionId = mkSessionId();
    const est = await api(`${tb.authUrl}/api/v1/sessions`, { body: { projectId: PID, sessionId, clientInfo: { kind: 'browser', label: 'prefab-commands' } }, token: tb.authToken });
    expect(est.status, JSON.stringify(est.json).slice(0, 400)).toBe(200);
    const full = est.json as Any;
    projection = new Projection();
    projection.hydrate({ revision: full.revision, entities: full.scene.entities, entitySceneIds: full.scene.entitySceneIds, scenes: full.scene.scenes, startScenes: full.scene.startScenes });
    ws = await connectWs(`${tb.authUrl.replace(/^http/, 'ws')}/api/v1/ws?${new URLSearchParams({ sessionId, wsToken: full.wsToken }).toString()}`, { Origin: 'http://127.0.0.1:8501' });
    await ws.waitFor((m) => (m as Any).type === 'attached', 30_000);
  }, 120_000);
  afterAll(async () => {
    ws?.close();
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  let a = '';
  let b = '';
  const panelOf = (copy: string): string => prefabPartId(copy, panel);

  it('a prefab edit writes the block footprints of its copies in every scene, not only the scene the command ran in', async () => {
    await send('setCellFields', { fields: [{ key: 'marked', type: 'bool' }] });
    await send('setBlockType', { block: { blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' } });
    await send('createScene', { sceneId: 'scene-two', name: 'Second' });
    const layers: string[] = [];
    for (const sceneId of ['scene-main', 'scene-two']) {
      const layer = (await send('createEntity', { kind: 'group', name: 'Ground', sceneId, transform: { position: [0, -1, 0] } })).createdId as string;
      await send('setComponent', { entityId: layer, component: 'blockLayer', value: { cellSize: [1, 0.5, 1], bounds: { min: [0, 0, 0], max: [8, 4, 8] } } });
      await send('editBlocks', { entityId: layer, edits: [{ kind: 'fill', box: [0, 0, 0, 8, 2, 8], cell: { block: 'stone' } }] });
      layers.push(layer);
    }
    const root = (await send('createEntity', { kind: 'box', name: 'Mat', sceneId: 'scene-main', components: { blockFootprint: { size: [1, 1], set: { marked: true } } } })).createdId as string;
    await send('createPrefab', { prefabId: 'mat', displayName: 'Mat', sourceEntityId: root });
    await send('deleteEntity', { entityId: root });
    const copies: string[] = [];
    for (const sceneId of ['scene-main', 'scene-two']) copies.push((await send('instantiatePrefab', { sceneId, prefabId: 'mat', transform: { position: [3, 0, 3] } })).change.rootId as string);
    /** A layer's cells (blocks and fields), as the editor reads them. */
    const cells = async (entityId: string): Promise<Any> => {
      const r = (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'queryBlocks', projectId: PID, args: { entityId, box: [0, 0, 0, 8, 4, 8] } }, token: tb.adminToken, origin: null })).json as Any;
      expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
      const { revision: _r, sceneId: _s, entityId: _e, ...rest } = r;
      return rest;
    };
    const placed = await cells(layers[0]!);
    expect(await cells(layers[1]!)).toEqual(placed);
    // The copy in the first scene grows its footprint, applied to the prefab: the copy in the second scene follows.
    await send('setComponent', { entityId: copies[0], component: 'blockFootprint', value: { size: [3, 3], set: { marked: true } } });
    const applied = await send('applyPrefabOverrides', { entityId: copies[0], all: true });
    expect((applied.change.footprints as Any[]).map((f) => f.entityId)).toContain(layers[1]);
    const grown = await cells(layers[0]!);
    expect(grown).not.toEqual(placed);
    expect(await cells(layers[1]!)).toEqual(grown);
    // Undone, the prefab's footprint and both scenes' cells are as before.
    await send('undo', {});
    await send('undo', {});
    expect(await cells(layers[0]!)).toEqual(placed);
    expect(await cells(layers[1]!)).toEqual(placed);
  }, 120_000);
});
