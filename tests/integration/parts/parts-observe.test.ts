/**
 * Parts over MCP against a real backend (in Node): the MCP tools' own
 * handler over the real HTTP client, real GLB files made in code.
 *
 * - `tl_docs` answers `component.parts` and `ctx.parts` from the generated
 *   reference.
 * - Slots set with `tl_command`, then Play started with `tl_play_start`: the
 *   page's part (here: the build's model rows and files, fetched from the
 *   play's content as a page reads them, realized by the real models
 *   realization) answers `tl_game_observe` with its parts block, and the
 *   counts are the slots set: characters, parts worn and drawn by level,
 *   loading, failed, one skeleton update a character, the skinned draws.
 */
import { resolve } from 'node:path';
import * as THREE from 'three';
import { createResourceManager } from '@thirdlight/runtime';
import { createModelsRealization, partsDiagnostics, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import type { PartSlot } from '@thirdlight/project-model';
import { readGlb } from '@thirdlight/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FakeEditor } from '../../../packages/backend/src/test-editor';
import { api, establish, mkSessionId, playContentOf, startBackend, upgrade, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { BackendClient } from '../../../packages/mcp-adapter/src/backend-client';
import { handleToolCall } from '../../../packages/mcp-adapter/src/tools';
import { type CommandRoute } from '../../support/commands';
import { publishModel } from '../../support/publish-model';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const PID = 'demo-0001';
const REPO = resolve(import.meta.dirname, '..', '..', '..');
const JOINTS = 12;
const NAMES = Array.from({ length: JOINTS }, (_, j) => `joint${j}`);

let tb: TestBackend;
let route: CommandRoute;
let editor: FakeEditor;
let mcp: Parameters<typeof handleToolCall>[0];

type Body = Record<string, unknown>;
async function tool(name: string, args: Body): Promise<{ ok: boolean; body: Body; text: string }> {
  const r = await handleToolCall(mcp, name, args);
  const text = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? '').join('\n');
  let body: Body = {};
  try {
    body = JSON.parse(text) as Body;
  } catch {
    body = {};
  }
  return { ok: r.isError !== true, body, text };
}

async function command(op: string, args: Body): Promise<Body> {
  const revision = Number((await tool('tl_inspect', { target: 'project' })).body['revision']);
  const r = await tool('tl_command', { op, args, expectedRevision: revision });
  expect(r.ok, r.text.slice(0, 400)).toBe(true);
  return r.body;
}

describe('parts over MCP', () => {
  beforeAll(async () => {
    tb = await startBackend({ projectId: PID, engineRoot: REPO });
    route = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Body };
    mcp = { client: new BackendClient({ authoringOrigin: tb.authUrl, token: tb.authToken }), projectId: PID, clientId: 'parts-observe' };
    await publishModel(tb, route, 'body', skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 0, to: 6 }), NAMES);
    await publishModel(tb, route, 'chest', skinnedFigureGlb({ seed: 2, jointCount: JOINTS, from: 6, to: 9, clip: false, radius: 0.22, materialName: 'chest' }), NAMES);
    await publishModel(tb, route, 'boots', skinnedFigureGlb({ seed: 3, jointCount: JOINTS, from: 0, to: 2, clip: false, radius: 0.24, materialName: 'boots' }), NAMES);
    const sid = mkSessionId();
    const est = await establish(tb, sid);
    const ws = await upgrade(tb, sid, est.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    editor = new FakeEditor(ws);
  }, 120_000);
  afterAll(async () => {
    editor?.close();
    await tb.teardown();
  });

  it('tl_docs answers component.parts and ctx.parts from the generated reference', async () => {
    const component = await tool('tl_docs', { topic: 'component.parts' });
    expect(component.ok, component.text.slice(0, 300)).toBe(true);
    expect(component.text).toContain('castShadow');
    expect(component.text).toContain('ctx.parts');
    const api = await tool('tl_docs', { topic: 'ctx.parts' });
    expect(api.ok, api.text.slice(0, 300)).toBe(true);
    expect(api.text).toContain('set, clear and read a slot');
    expect(api.text).toContain('ctx.assets');
  });

  it('slots set by tl_command are observed in Play with the counts matching', async () => {
    for (const assetId of ['chest', 'boots']) await command('setAssetOptions', { assetId, partFor: 'body' });
    const slots: Record<string, Record<string, PartSlot>> = {};
    const plan: Array<Record<string, PartSlot>> = [
      { chest: { asset: 'chest' }, feet: { asset: 'boots', castShadow: false } },
      { chest: { asset: 'chest' } },
      { chest: { asset: null } },
    ];
    for (const [i, value] of plan.entries()) {
      const made = await command('createEntity', { sceneId: 'scene-main', kind: 'model', name: `Hero ${i}`, model: { asset: { assetId: 'body' } }, transform: { position: [i * 2, 0, 0] } });
      const id = String(made['createdId']);
      await command('setComponent', { entityId: id, component: 'parts', value: { slots: value } });
      slots[id] = value;
    }

    const started = await tool('tl_play_start', {});
    expect(started.ok, started.text.slice(0, 400)).toBe(true);
    const playSessionId = String(started.body['playSessionId']);
    const contentPath = String((started.body['playContent'] as { path: string }).path);
    await editor.waitForEvent('play.started');

    // The page: the build's model rows and files (fetched from the play's content), the scene's objects.
    const content = playContentOf(tb, playSessionId) as unknown as { entries?: Array<Body> };
    const rows = (content.entries ?? []).filter((r) => r['kind'] === 'model');
    const byId = new Map(rows.map((r) => [String(r['assetId']), r]));
    expect([...byId.keys()].sort()).toEqual(['body', 'boots', 'chest']);
    expect(byId.get('chest')!['partFor']).toBe('body');
    const files = new Map<string, ArrayBuffer>();
    for (const [id, r] of byId) files.set(id, await (await fetch(`${tb.prevUrl}${contentPath}${String(r['path'])}`)).arrayBuffer());
    const assets: SceneAdapterModelAsset[] = [...byId.values()].map((r) => ({ assetId: String(r['assetId']), version: Number(r['version'] ?? 1), sourceDigest: String(r['digest'] ?? r['sourceDigest'] ?? 'ab'.repeat(32)), ...(typeof r['partFor'] === 'string' ? { partFor: r['partFor'] } : {}) }));
    const scene = new THREE.Scene();
    const made = createModelsRealization({
      schemaVersion: 4,
      models: { assets, animation: [], resolveBytes: (id) => Promise.resolve(files.get(id)!.slice(0)) },
      loader: createGltfLoaderPort(),
      modelEntities: new Map(Object.keys(slots).map((id) => [id, 'body'])),
      modelAnimationEntities: new Map(),
      modelParts: new Map(Object.entries(slots)),
      resources: createResourceManager(),
      holderFor: (id) => {
        const g = new THREE.Group();
        g.name = id;
        scene.add(g);
        return g;
      },
      viewFor: () => null,
    });
    if (!made.ok) throw new Error(made.error.message);
    const r = made.realization;
    expect(await r.settled()).toMatchObject({ ok: true });
    for (let i = 0; i < 50 && r.partsCounters().loading > 0; i++) await new Promise((res) => setTimeout(res, 20));
    const snapshotId = String(started.body['snapshotId']);
    const buildId = String((started.body['playContent'] as { buildId: string }).buildId);
    // The header every observation carries, then the page's parts block.
    editor.observeReply = () => ({ ok: true, playSessionId, snapshotId, buildId, runId: `${snapshotId}#0`, revision: Number(started.body['revision'] ?? 0), observedAt: new Date().toISOString(), state: 'running', stepIndex: 1, simTime: 1 / 60, inputMode: 'physical', sound: { status: 'blocked', unlocked: false, voices: 0, muted: false, gesture: 'none' }, ...(partsDiagnostics(r) !== undefined ? { parts: partsDiagnostics(r) } : {}) });

    const observed = await tool('tl_game_observe', { playSessionId, sections: ['parts'], timeoutMs: 4000 });
    expect(observed.ok, observed.text.slice(0, 400)).toBe(true);
    const parts = observed.body['parts'] as Body;
    // Three characters; three parts worn (the empty slot wears none), all drawn at level 0; one skeleton each.
    expect(parts).toMatchObject({ characters: 3, worn: 3, loading: 0, failed: 0, culled: 0, drawnByLevel: [3], skeletonUpdates: 3, failures: [] });
    // Skinned draws a pass: each body's own mesh, and its parts.
    expect(parts['draws']).toBe(3 + 3);
    // Each part worn has a mesh at every level of its character: those the body's import made.
    const levels = (readGlb(new Uint8Array(files.get('body')!)) as { json: { nodes: { name?: string }[] } }).json.nodes.filter((n) => /_LOD\d$/.test(n.name ?? '')).length;
    expect(levels).toBeGreaterThan(1);
    expect(parts['meshes']).toBe(3 * levels);
    r.dispose();
    await tool('tl_play_stop', { playSessionId });
  });
});
