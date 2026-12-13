/**
 * Parts in a build, over HTTP against a real backend (in Node), real GLB
 * files made in code:
 *
 * - An export ships every part of its rig (the one a scene names in a slot
 *   and the ones no scene names, which a script may set), each row naming
 *   its rig; the simulation's rigs (a socket uses them) hold the body and no
 *   part. The export's scan passes as before (the export is taken).
 * - A part whose binds no one transform fits is a warning of the export and
 *   a Problem of Play, naming the bone; the build still goes.
 * - Served statically with the backend stopped: a page's catalog and reader
 *   over the build's files, 150 characters set to wear a part no scene
 *   names, read that part's file once (requests counted at the server).
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, normalize, resolve } from 'node:path';
import * as THREE from 'three';

import { testTempBase } from '@thirdlight/backend/testing';
import { sha256Hex } from '@thirdlight/shared';
import { createVerifiedAssetReader, openRuntimeContent, type CatalogRow } from '@thirdlight/game-host';
import { createResourceManager } from '@thirdlight/runtime';
import { createModelsRealization, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FakeEditor } from '../../../packages/backend/src/test-editor';
import { api, establish, exportContentOf, mkSessionId, startBackend, upgrade, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, type CommandRoute } from '../../support/commands';
import { publishModel } from '../../support/publish-model';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const JOINTS = 12;
const NAMES = Array.from({ length: JOINTS }, (_, j) => `joint${j}`);
const CHARACTERS = 150;

let tb: TestBackend | null = null;
let route: CommandRoute;
let exportRoot = '';
let outDir = '';

describe('parts in a build', () => {
  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-parts-export-'));
    tb = await startBackend({ projectId: PID, exportRoot, engineRoot: REPO });
    const t = tb;
    route = { projectId: PID, command: async (body) => (await api(`${t.authUrl}/api/v1/projects/${PID}/commands`, { body, token: t.adminToken, origin: null })).json as Record<string, unknown> };
    await publishModel(tb, route, 'body', skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 0, to: 6 }), NAMES);
    await publishModel(tb, route, 'chest', skinnedFigureGlb({ seed: 2, jointCount: JOINTS, from: 6, to: 9, clip: false, materialName: 'chest' }), NAMES);
    await publishModel(tb, route, 'boots', skinnedFigureGlb({ seed: 3, jointCount: JOINTS, from: 0, to: 2, clip: false, materialName: 'boots' }), NAMES);
    // Its elbow bound 20 cm away from the body's: no one transform fits.
    await publishModel(tb, route, 'crooked', skinnedFigureGlb({ seed: 4, jointCount: JOINTS, from: 4, to: 8, clip: false, bindOffset: { joint: 5, by: [0.2, 0, 0] } }), NAMES);
    await publishModel(tb, route, 'crate', skinnedFigureGlb({ seed: 5, jointCount: 2, clip: false }), ['joint0', 'joint1']);
    for (const assetId of ['chest', 'boots', 'crooked']) await mustCommand(route, 'setAssetOptions', { assetId, partFor: 'body' });
    const hero = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Hero', model: { asset: { assetId: 'body' } }, transform: { position: [0, 0, 0] } }))['createdId']);
    await mustCommand(route, 'setComponent', { entityId: hero, component: 'parts', value: { slots: { chest: { asset: 'chest' } } } });
    // A socket on the hero: the build ships the simulation's rigs.
    const gem = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'box', name: 'Gem', transform: { position: [0, 1, 0] } }))['createdId']);
    await mustCommand(route, 'setComponent', { entityId: gem, component: 'socketAttach', value: { target: hero, node: 'joint5' } });
  }, 120_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('an export ships every part of its rig, no rig rows for parts, and warns of a part whose binds do not fit', async () => {
    const r = await api(`${tb!.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb!.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    outDir = join(exportRoot, String((r.json as { outputDir: string }).outputDir));
    const warnings = ((r.json as { warnings?: { code: string; message: string }[] }).warnings ?? []).filter((w) => w.code.startsWith('part_'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.code).toBe('part_bind_mismatch');
    expect(warnings[0]!.message).toContain('part crooked on body');
    expect(warnings[0]!.message).toContain("'joint5'");

    const content = exportContentOf(outDir) as unknown as { entries?: Array<Record<string, unknown>>; rigs?: Record<string, unknown> };
    const models = new Map((content.entries ?? []).filter((e) => e['kind'] === 'model').map((e) => [String(e['assetId']), e]));
    expect([...models.keys()].sort()).toEqual(['body', 'boots', 'chest', 'crooked']);
    for (const id of ['boots', 'chest', 'crooked']) expect(models.get(id)!['partFor']).toBe('body');
    expect(Object.keys(content.rigs ?? {})).toEqual(['body']);
  }, 120_000);

  it('Play lists the part whose binds do not fit in Problems', async () => {
    const sid = mkSessionId();
    const est = await establish(tb!, sid);
    const ws = await upgrade(tb!, sid, est.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    const editor = new FakeEditor(ws);
    const started = await api(`${tb!.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb!.authToken });
    expect(started.status, JSON.stringify(started.json).slice(0, 400)).toBe(200);
    const problems = ((await api(`${tb!.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb!.adminToken, origin: null })).json as { problems: { source: string; code: string; message: string }[] }).problems;
    // The export's warning is listed too (its own source).
    const parts = problems.filter((p) => p.source === 'play' && p.code.startsWith('part_'));
    expect(parts.map((p) => p.code)).toEqual(['part_bind_mismatch']);
    expect(parts[0]!.message).toContain("'joint5'");
    editor.close();
  }, 60_000);

  it('served statically with the backend stopped, 150 characters wearing a part no scene names read its file once', async () => {
    expect(outDir).not.toBe('');
    await tb!.teardown();
    tb = null;
    const requests = new Map<string, number>();
    const server: Server = createServer((req, res) => {
      const path = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/^\/+/, '');
      requests.set(path, (requests.get(path) ?? 0) + 1);
      const file = normalize(join(outDir, path));
      if (!file.startsWith(outDir) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const io = {
        read: async (path: string): Promise<ArrayBuffer> => {
          const res = await fetch(`${origin}/${path}`);
          if (!res.ok) throw new Error(`${path}: ${res.status}`);
          return res.arrayBuffer();
        },
        sha256Hex: async (b: Uint8Array): Promise<string> => sha256Hex(b),
      };
      const doc = (await (await fetch(`${origin}/manifest.json`)).json()) as Record<string, unknown>;
      const content = await openRuntimeContent(doc, io);
      const reader = createVerifiedAssetReader([], io, { catalog: content.catalog });
      const rowOf = (r: CatalogRow | undefined): SceneAdapterModelAsset | undefined => {
        const x = r as (CatalogRow & { kind?: string; sourceDigest?: string; partFor?: string }) | undefined;
        return x === undefined || x.kind !== 'model' ? undefined : { assetId: x.assetId, version: x.version, sourceDigest: String(x.sourceDigest), ...(x.partFor !== undefined ? { partFor: x.partFor } : {}) };
      };
      const ids = Array.from({ length: CHARACTERS }, (_, i) => `npc-${i}`);
      const made = createModelsRealization({
        schemaVersion: 4,
        models: { assets: [], animation: [], rowOf: (id) => rowOf(content.catalog.row(id)), findRow: async (id) => rowOf(await content.catalog.lookup(id)), resolveBytes: (id, version) => reader.bytes(id, version) },
        loader: createGltfLoaderPort(),
        modelEntities: new Map(ids.map((id) => [id, 'body'])),
        modelAnimationEntities: new Map(),
        modelShared: new Set(ids),
        modelParts: new Map(ids.map((id) => [id, {}])),
        resources: createResourceManager(),
        holderFor: () => new THREE.Group(),
        viewFor: () => null,
      });
      if (!made.ok) throw new Error(made.error.message);
      const r = made.realization;
      expect(await r.settled()).toMatchObject({ ok: true });
      // What ctx.parts.setMany hands the page: every character wears the boots.
      for (const id of ids) r.setParts(id, { feet: { asset: 'boots' } });
      for (let i = 0; i < 200 && r.partsCounters().worn < CHARACTERS; i++) await new Promise((res) => setTimeout(res, 10));
      expect(r.partsCounters()).toMatchObject({ characters: CHARACTERS, worn: CHARACTERS, loading: 0, failed: 0 });
      const boots = content.catalog.row('boots') as (CatalogRow & { path: string }) | undefined;
      expect(boots).toBeDefined();
      expect(requests.get(boots!.path)).toBe(1);
      const body = content.catalog.row('body') as CatalogRow & { path: string };
      expect(requests.get(body.path)).toBe(1);
      r.dispose();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 120_000);
});
