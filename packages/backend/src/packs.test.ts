/**
 * The engine's Basic Kit pack over HTTP: `POST …/packs/basic-kit` adds it to
 * a project as ordinary items (the assets published and inspected, the
 * material, the cover's materials and the dressings; the commands that make
 * a retired format left out) as one undo (and redo) step, the dressings'
 * models are the project's assets wearing the cover's materials, and a
 * second add is refused.
 */
import { resolve } from 'node:path';

import type { DressingDef, MaterialDef } from '@thirdlight/project-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCommandNow } from './asset-files';
import { createAssetInspector } from './content';
import { createPackInstaller, loadPack, type Pack } from './packs';
import { api, startBackend, type TestBackend } from './test-helpers';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const loaded = loadPack(REPO, 'basic-kit');
if (!loaded.ok) throw new Error(loaded.message);
const PACK: Pack = loaded.pack;
const FILES = loaded.files;
/** The pack's commands that make a retired format (block types, the level kit, architecture presets): left out when it is added. */
const RETIRED_PACK_COMMANDS = PACK.commands.filter((c) => c.op === 'setBlockType' || c.op === 'setKit' || (c.op === 'setGraph' && (c.args['graph'] as { kind?: string }).kind === 'architecture-preset'));

describe('adding the Basic Kit to a project over HTTP', () => {
  let tb: TestBackend;
  const P = 'demo-0001';
  beforeAll(async () => {
    tb = await startBackend({ engineRoot: REPO });
  });
  afterAll(async () => {
    await tb.teardown();
  });
  const post = async (path: string, body: unknown = {}): Promise<{ status: number; json: Record<string, any> }> => {
    const r = await api(`${tb.authUrl}${path}`, { body, token: tb.authToken, origin: null });
    return { status: r.status, json: r.json as Record<string, any> };
  };

  it('adds every item once, the kit resolving; a second add is refused', async () => {
    const listed = await api(`${tb.authUrl}/api/v1/packs`, { method: 'GET', token: tb.authToken, origin: null });
    expect((listed.json as { packs: { packId: string }[] }).packs.map((p) => p.packId)).toContain('basic-kit');
    const r = await post(`/api/v1/projects/${P}/packs/basic-kit`, { origin: { kind: 'mcp', clientId: 'packs-test' } });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    // Every asset published, every command run but those making a retired format (left out, listed), and a material mapping a model.
    expect(r.json['skipped'].map((x: { op: string }) => x.op).sort()).toEqual(RETIRED_PACK_COMMANDS.map((c) => c.op).sort());
    expect(r.json['added'].length).toBe(PACK.assets.length + PACK.assets.filter((a) => a.materials !== undefined).length + PACK.commands.length - RETIRED_PACK_COMMANDS.length);
    const q = await post(`/api/v1/projects/${P}/commands`, { op: 'queryProject', projectId: P, args: {} });
    const content = await api(`${tb.authUrl}/api/v1/projects/${P}/content/assets`, { method: 'GET', token: tb.authToken, origin: null });
    const assets = (content.json as { assets?: { assetId: string; materials?: Record<string, string> }[]; entries?: { assetId: string }[] });
    const ids = (assets.assets ?? assets.entries ?? []).map((a) => a.assetId);
    for (const a of PACK.assets) expect(ids, a.assetId).toContain(a.assetId);
    expect(Number(q.json['revision'])).toBe(r.json['revision']);
    const captured = tb.backend._test.service.readCapturedV3(P);
    if (!captured.ok) throw new Error('no project');
    const c = captured.read.content as unknown as Record<string, any>;
    // Level kits, block types and architecture presets are retired formats: none is made.
    expect(c['kits']).toBeUndefined();
    expect(c['blockTypes']).toBeUndefined();
    expect((c['graphs'] ?? []).filter((g: { kind: string }) => g.kind === 'architecture-preset')).toEqual([]);
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-door').materials).toEqual({ trim: 'basic-trim' });
    // The starter cover: the dressings as the pack holds them, their models the project's own assets wearing the cover's materials.
    expect(c['dressings'].map((d: { dressingId: string }) => d.dressingId)).toEqual(['basic-gravel', 'basic-meadow', 'basic-shore', 'basic-woodland']);
    for (const d of c['dressings'] as DressingDef[]) for (const model of d.species.map((x) => x.model)) expect(c['assets'].find((a: { assetId: string }) => a.assetId === model)?.kind, model).toBe('model');
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-grass').materials).toEqual({ cover: 'basic-cover' });
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-pebbles').materials).toEqual({ stone: 'basic-cover-stone' });
    expect(c['materials'].filter((m: MaterialDef) => m.materialId.startsWith('basic-cover')).map((m: MaterialDef) => m.textures['map'])).toEqual(['basic-cover-albedo', 'basic-cover-albedo']);
    // The kit brings no voxel material: a project's voxel ids are its own.
    expect(c['materials'].filter((m: MaterialDef) => m.voxel !== undefined)).toEqual([]);
    // The whole pack is one undo step, and one redo.
    const dressingsNow = (): string[] => {
      const read = tb.backend._test.service.readCapturedV3(P);
      return read.ok ? ((read.read.content as unknown as { dressings?: { dressingId: string }[] }).dressings ?? []).map((d) => d.dressingId) : [];
    };
    const assetsNow = (): string[] => {
      const read = tb.backend._test.service.readCapturedV3(P);
      return read.ok ? ((read.read.content as unknown as { assets?: { assetId: string }[] }).assets ?? []).map((a) => a.assetId) : [];
    };
    const step = async (op: 'undo' | 'redo', expectedRevision: number, n: string): Promise<number> => {
      const u = await post(`/api/v1/projects/${P}/commands`, { op, projectId: P, expectedRevision, requestId: `req-${n.repeat(32)}`, args: {} });
      expect(u.status, JSON.stringify(u.json).slice(0, 300)).toBe(200);
      return Number(u.json['revision']);
    };
    const undone = await step('undo', r.json['revision'], 'a');
    expect(undone).toBe(r.json['revision'] + r.json['added'].length);
    expect(assetsNow().filter((id) => id.startsWith('basic-'))).toEqual([]);
    expect(dressingsNow()).toEqual([]);
    await step('redo', undone, 'b');
    expect(assetsNow()).toContain('basic-door');
    expect(dressingsNow()).toEqual(['basic-gravel', 'basic-meadow', 'basic-shore', 'basic-woodland']);
    const again = await post(`/api/v1/projects/${P}/packs/basic-kit`);
    expect(again.status).toBe(409);
    expect(again.json['error'].code).toBe('pack_present');
    // No level kit is made, so the kit editor's check has none to read.
    expect((await api(`${tb.authUrl}/api/v1/projects/${P}/kits/basic-kit/check?image=1`, { method: 'GET', token: tb.authToken, origin: null })).status).toBe(404);
  });

  it("makes the commands of one editor action one undo step: only when nothing ran between them, only the caller's own, and an undo that stops part way says so", async () => {
    const graph = (graphId: string): Record<string, unknown> => ({ graph: { graphId, kind: 'material-function', name: graphId, graph: { nodes: [], edges: [] } } });
    const graphsNow = (): string[] => {
      const read = tb.backend._test.service.readCapturedV3(P);
      return read.ok ? ((read.read.content as unknown as { graphs?: { graphId: string }[] }).graphs ?? []).map((g) => g.graphId).filter((id) => id.startsWith('grp-')) : [];
    };
    const me = { kind: 'admin', clientId: 'tab-me' };
    const agent = { kind: 'mcp', clientId: 'agent' };
    let rev = Number((await post(`/api/v1/projects/${P}/commands`, { op: 'queryProject', projectId: P, args: {} })).json['revision']);
    const run = async (id: string, n: string, origin: Record<string, string> = me): Promise<string> => {
      const requestId = `req-${n.repeat(32)}`;
      const r = await post(`/api/v1/projects/${P}/commands`, { op: 'setGraph', projectId: P, expectedRevision: rev, requestId, origin, args: graph(id) });
      expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
      rev = Number(r.json['revision']);
      return requestId;
    };
    const group = (requestIds: unknown, origin: unknown = me) => post(`/api/v1/projects/${P}/history/group`, { requestIds, origin });
    const ids = [await run('grp-a', 'c'), await run('grp-b', 'd')];
    // Out of order, or not the last entries: refused, nothing grouped; without the caller's origin, or with another's: refused.
    expect((await group([ids[1], ids[0]])).status).toBe(409);
    expect((await group(['x'])).status).toBe(400);
    expect((await post(`/api/v1/projects/${P}/history/group`, { requestIds: ids })).status).toBe(400);
    const notMine = await group(ids, agent);
    expect(notMine.status).toBe(403);
    expect(notMine.json['error'].code).toBe('not_own_commands');
    expect((await group(ids)).status).toBe(200);
    const undo = await post(`/api/v1/projects/${P}/commands`, { op: 'undo', projectId: P, expectedRevision: rev, requestId: `req-${'e'.repeat(32)}`, args: {} });
    expect(undo.status).toBe(200);
    expect(undo.json['groupIncomplete']).toBeUndefined();
    expect(graphsNow()).toEqual([]);
    rev = Number(undo.json['revision']);
    // A command of someone else between two: they stay apart.
    const c = await run('grp-c', 'f');
    await run('other', '1', agent);
    const d = await run('grp-d', '2');
    expect((await group([c, d])).status).toBe(409);
    // An agent's command right after the caller's is not the caller's to group either.
    const e = await run('grp-e', '3');
    const f = await run('grp-f', '4', agent);
    expect((await group([e, f])).status).toBe(403);
    // A grouped step whose undo is refused part way: what ran stays applied (200) and the answer says it stopped.
    const g = await run('grp-g', '5');
    const h = await run('grp-h', '6');
    expect((await group([g, h])).status).toBe(200);
    const service = tb.backend._test.service;
    const real = service.runCommand;
    let undos = 0;
    service.runCommand = (request: unknown) => {
      const r = request as { op?: string; projectId?: string };
      if (r.op === 'undo' && ++undos === 2) return { ok: false, error: { code: 'invalid_args', cls: 'validation', message: 'refused for the test' } } as ReturnType<typeof real>;
      return real(request);
    };
    try {
      const partial = await post(`/api/v1/projects/${P}/commands`, { op: 'undo', projectId: P, expectedRevision: rev, requestId: `req-${'7'.repeat(32)}`, origin: me, args: {} });
      expect(partial.status).toBe(200);
      expect(partial.json['groupIncomplete']).toMatchObject({ code: 'invalid_args' });
      expect(partial.json['groupIncomplete'].message).toMatch(/stopped part way/);
    } finally {
      service.runCommand = real;
    }
    expect(graphsNow()).toContain('grp-g');
    expect(graphsNow()).not.toContain('grp-h');
  });

  it('adds a pack whole or not at all: a command refused partway takes back what ran, a bad ref or a taken id runs nothing', async () => {
    const service = tb.backend._test.service;
    const applied: string[] = [];
    const installer = createPackInstaller({ service, inspector: createAssetInspector(), engineRoot: REPO, now: () => Date.now(), onApplied: (_p, r) => applied.push(r.requestId) });
    const origin = { kind: 'admin' as const, clientId: 'packs-test' };
    const contentOf = (id: string): Record<string, any> => {
      const read = service.readCapturedV3(id);
      if (!read.ok) throw new Error('no project');
      return read.read.content as unknown as Record<string, any>;
    };
    const ids = (id: string, list: string, key: string): string[] => ((contentOf(id)[list] ?? []) as Record<string, string>[]).map((r) => r[key]!);
    const Q = 'pack-0002';
    service.createProject(Q, 'Two');
    const revision = (): number => {
      const read = service.readCapturedV3(Q);
      return read.ok ? read.read.revision : -1;
    };
    const before = revision();
    // The last of its commands is refused: the files, materials and dressings that ran are taken back.
    const broken: Pack = { ...PACK, commands: [...PACK.commands, { op: 'setGraph', args: { graph: { graphId: 'Not An Id' } } }] };
    const r = await installer.install(Q, broken, FILES, origin);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain('setGraph');
    expect(r.message).toContain('nothing of');
    expect(r.added).toEqual([]);
    expect(ids(Q, 'assets', 'assetId')).toEqual([]);
    expect(ids(Q, 'materials', 'materialId').filter((m) => m.startsWith('basic-'))).toEqual([]);
    expect(ids(Q, 'kits', 'kitId')).toEqual([]);
    expect(ids(Q, 'blockTypes', 'blockId')).toEqual([]);
    // Each command and each undo went out on the change feed.
    expect(applied.length).toBe(2 * (PACK.assets.length + PACK.commands.length - RETIRED_PACK_COMMANDS.length));
    expect(revision()).toBe(before + applied.length);
    // A ref no earlier command makes: refused before anything runs.
    const dangling: Pack = { ...PACK, commands: [...PACK.commands.slice(0, 1), { op: 'setKit', args: { kit: { kitId: 'x', name: 'x', trimMaterial: '$ref:nowhere' } } }] };
    const d = await installer.install(Q, dangling, FILES, origin);
    expect(d.ok ? null : [d.code, d.message]).toEqual(['pack_invalid', expect.stringContaining('$ref:nowhere')]);
    expect(revision()).toBe(before + applied.length);
    // The same pack added again afterwards: all of it.
    const again = await installer.install(Q, PACK, FILES, origin);
    expect(again.ok, again.ok ? '' : again.message).toBe(true);
    expect(ids(Q, 'dressings', 'dressingId')).toEqual(['basic-gravel', 'basic-meadow', 'basic-shore', 'basic-woodland']);
    // A project whose own item has one of the pack's ids: refused, naming it and what to do.
    const R = 'pack-0003';
    service.createProject(R, 'Three');
    const own = runCommandNow(service, R, 'setMaterial', { material: { materialId: 'basic-trim', name: 'My trim', shader: 'standard', params: {}, textures: {} } }, origin);
    expect(own.ok, own.ok ? '' : own.message).toBe(true);
    const clash = await installer.install(R, PACK, FILES, origin);
    expect(clash.ok ? null : clash.code).toBe('pack_present');
    expect(clash.ok ? '' : clash.message).toMatch(/basic-trim \(materials\).*Rename those items/);
  });
});
