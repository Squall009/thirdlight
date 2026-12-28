/**
 * The engine's Basic Kit pack over HTTP: `POST …/packs/basic-kit` adds it to
 * a project as ordinary items (the assets published and inspected, the
 * cover's and the large plants' materials and the dressings, the fluids'
 * splash, wake and mist effects; nothing of a
 * retired format, so no command is skipped) as one undo (and redo) step, the
 * dressings' models are the project's assets wearing the cover's materials,
 * and a second add is refused. An old pack's commands that make a retired
 * format are still left out and listed; a voxel world op is refused outside
 * a template's setup. The Flocks pack (`packs/flocks`, birds and fish) is
 * added the same way. A pack's scripts are published and trusted before its
 * commands, so those put them on objects and hand them each other; the
 * library they share is there before them, and a pack brings sounds too.
 * The tags and input actions it needs come beside the project's own.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { DressingDef, EffectDef, InputAction, InputConfig, MaterialDef } from '@thirdlight/project-model';
import { defaultInputFor } from '@thirdlight/project-model/input';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runCommandNow } from './asset-files';
import { createAssetInspector } from './asset-inspector';
import { createPackInstaller, loadPack, type Pack } from './packs';
import { api, startBackend, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const loaded = loadPack(REPO, 'basic-kit');
if (!loaded.ok) throw new Error(loaded.message);
const PACK: Pack = loaded.pack;
const FILES = loaded.files;
/** Commands of an older pack that make a retired format (a block type, a level kit, an architecture preset): left out when it is added. */
const RETIRED_PACK_COMMANDS: Pack['commands'] = [
  { op: 'setBlockType', args: { block: { blockId: 'old-ground', name: 'Ground', variants: [{ color: '#ffffff' }], shape: 'full' } } },
  { op: 'setKit', args: { kit: { kitId: 'old-kit', name: 'Old kit', blockTypes: ['old-ground'] } } },
  { op: 'setGraph', args: { graph: { graphId: 'old-room', kind: 'architecture-preset', name: 'Room', graph: { nodes: [], edges: [] } } } },
];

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
    // Every asset published, every command run (the kit holds nothing of a retired format: none skipped), and a material mapping a model.
    expect(r.json['skipped']).toBeUndefined();
    expect(PACK.commands.map((c) => c.op).filter((op) => op !== 'setMaterial' && op !== 'setDressing' && op !== 'setEffect')).toEqual([]);
    expect(r.json['added'].length).toBe(PACK.assets.length + PACK.assets.filter((a) => a.materials !== undefined).length + PACK.commands.length);
    const q = await post(`/api/v1/projects/${P}/commands`, { op: 'queryProject', projectId: P, args: {} });
    const content = await api(`${tb.authUrl}/api/v1/projects/${P}/content/assets`, { method: 'GET', token: tb.authToken, origin: null });
    const assets = (content.json as { assets?: { assetId: string; materials?: Record<string, string> }[]; entries?: { assetId: string }[] });
    const ids = (assets.assets ?? assets.entries ?? []).map((a) => a.assetId);
    for (const a of PACK.assets) expect(ids, a.assetId).toContain(a.assetId);
    expect(Number(q.json['revision'])).toBe(r.json['revision']);
    const captured = tb.backend._test.service.readCapturedV3(P);
    if (!captured.ok) throw new Error('no project');
    const c = captured.read.content as unknown as Record<string, any>;
    // Nothing of a retired format: no level kit, block type, architecture preset or trim sheet.
    expect(c['kits']).toBeUndefined();
    expect(c['blockTypes']).toBeUndefined();
    expect(c['graphs'] ?? []).toEqual([]);
    expect(c['materials'].filter((m: MaterialDef) => m.shader === 'trim')).toEqual([]);
    // The door wears the grey material its own file carries.
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-door').materials).toBeUndefined();
    expect(c['assets'].map((a: { assetId: string }) => a.assetId)).not.toContain('basic-window');
    // The starter cover: the dressings as the pack holds them, their models the project's own assets wearing the cover's materials.
    expect(c['dressings'].map((d: { dressingId: string }) => d.dressingId)).toEqual(['basic-gravel', 'basic-meadow', 'basic-shore', 'basic-woodland']);
    for (const d of c['dressings'] as DressingDef[]) for (const model of d.species.map((x) => x.model)) expect(c['assets'].find((a: { assetId: string }) => a.assetId === model)?.kind, model).toBe('model');
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-grass').materials).toEqual({ cover: 'basic-cover' });
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-pebbles').materials).toEqual({ stone: 'basic-cover-stone' });
    expect(c['materials'].filter((m: MaterialDef) => m.materialId.startsWith('basic-cover')).map((m: MaterialDef) => m.textures['map'])).toEqual(['basic-cover-albedo', 'basic-cover-albedo']);
    // The fluids' engine effects (splash, wake, mist), the project's own copies as the pack holds them (the kit's
    // definitions against project-model's: tests/fluid-effect-assets.test.ts).
    expect(c['effects'].map((e: { effectId: string }) => e.effectId).sort()).toEqual(['basic-mist', 'basic-splash', 'basic-wake']);
    for (const cmd of PACK.commands.filter((x) => x.op === 'setEffect')) {
      const e = cmd.args['effect'] as EffectDef;
      expect(c['effects'].find((x: { effectId: string }) => x.effectId === e.effectId)).toEqual(e);
    }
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

  it('adds Flocks, the birds and fish: models painted by their vertices and the effects as the pack holds them, in one undo step', async () => {
    const pack = loadPack(REPO, 'flocks');
    if (!pack.ok) throw new Error(pack.message);
    const added = (): { assets: { assetId: string; kind: string; vertexColors?: string }[]; effects: EffectDef[] } => {
      const read = tb.backend._test.service.readCapturedV3(P);
      if (!read.ok) throw new Error('no project');
      const c = read.read.content as unknown as { assets?: { assetId: string; kind: string }[]; effects?: EffectDef[] };
      return { assets: (c.assets ?? []).filter((a) => a.assetId.startsWith('flocks-')), effects: (c.effects ?? []).filter((e) => e.effectId.startsWith('flocks-')) };
    };
    const r = await post(`/api/v1/projects/${P}/packs/flocks`, { origin: { kind: 'mcp', clientId: 'packs-test' } });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    expect(r.json['skipped']).toBeUndefined();
    expect(added().assets.map((a) => [a.assetId, a.kind, a.vertexColors])).toEqual([['flocks-bird', 'model', 'tint'], ['flocks-bird-far', 'model', 'tint'], ['flocks-fish', 'model', 'tint']]);
    const shipped = pack.pack.commands.filter((x) => x.op === 'setEffect').map((x) => x.args['effect'] as EffectDef);
    expect(shipped.length).toBe(4);
    for (const e of shipped) expect(added().effects.find((x) => x.effectId === e.effectId), e.effectId).toEqual(e);
    const u = await post(`/api/v1/projects/${P}/commands`, { op: 'undo', projectId: P, expectedRevision: r.json['revision'], requestId: `req-${'8'.repeat(32)}`, args: {} });
    expect(u.status, JSON.stringify(u.json).slice(0, 300)).toBe(200);
    expect(added()).toEqual({ assets: [], effects: [] });
  });

  it('adds Townspeople: its scripts, the library they share and prefabs that carry them, made in the start scene, where nothing of them stays; one undo takes it out', async () => {
    const pack = loadPack(REPO, 'townspeople');
    if (!pack.ok) throw new Error(pack.message);
    const now = (): { content: Record<string, Record<string, any>[] | undefined>; objects: string[] } => {
      const read = tb.backend._test.service.readCapturedV3(P);
      if (!read.ok) throw new Error('no project');
      return { content: read.read.content as never, objects: (read.read.scene as unknown as { entities: { id: string }[] }).entities.map((e) => e.id) };
    };
    const ofTown = (list: string, key: string): string[] => (now().content[list] ?? []).map((r) => String(r[key])).filter((id) => id.startsWith('town')).sort();
    const before = now().objects;
    const r = await post(`/api/v1/projects/${P}/packs/townspeople`, { origin: { kind: 'mcp', clientId: 'packs-test' } });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    expect(r.json['skipped']).toBeUndefined();
    expect(now().objects).toEqual(before);
    expect(ofTown('behaviors', 'behaviorId')).toEqual(['town-day', 'town-door', 'town-lamp', 'town-person', 'town-place']);
    expect(ofTown('scriptLibraries', 'libraryId')).toEqual(['town']);
    expect([ofTown('animators', 'controllerId'), ofTown('uiDocuments', 'uiDocumentId')]).toEqual([['town-person'], ['town']]);
    // Each prefab's own object carries its script, so that a level (or a template's setup) sets it up without knowing its parts.
    const prefabs = (now().content['prefabs'] ?? []) as unknown as { prefabId: string; rootLocalId: string; entities: { localId: string; components: Record<string, any> }[] }[];
    const rootOf = (id: string): Record<string, any> => prefabs.find((p) => p.prefabId === id)!.entities.find((e, _i, all) => e.localId === (prefabs.find((p) => p.prefabId === id)!.rootLocalId ?? all[0]!.localId))!.components;
    expect(Object.fromEntries(ofTown('prefabs', 'prefabId').map((id) => [id, rootOf(id)['behavior'].behaviorId]))).toEqual({
      'town-bench': 'town-place', 'town-day': 'town-day', 'town-door': 'town-door', 'town-lamp': 'town-lamp', 'town-lamplighter': 'town-person', 'town-meeting': 'town-place', 'town-person': 'town-person', 'town-stroll': 'town-place', 'town-sweeper': 'town-person',
    });
    // The script moves them, and puts them where they belong when time jumps: nothing else may.
    expect(Object.keys(rootOf('town-person')).sort()).toEqual(['animator', 'behavior', 'characterBody', 'model', 'senses', 'transform', 'walker']);
    const u = await post(`/api/v1/projects/${P}/commands`, { op: 'undo', projectId: P, expectedRevision: r.json['revision'], requestId: `req-${'9'.repeat(32)}`, args: {} });
    expect(u.status, JSON.stringify(u.json).slice(0, 300)).toBe(200);
    expect([ofTown('assets', 'assetId'), ofTown('prefabs', 'prefabId'), ofTown('behaviors', 'behaviorId'), now().objects]).toEqual([[], [], [], before]);
  });

  it('adds Guards: people with rifles who are complete in themselves, the tags and buttons they need beside those that are there, and nothing in the scene; one undo takes it out', async () => {
    const now = (): { content: Record<string, any>; objects: string[] } => {
      const read = tb.backend._test.service.readCapturedV3(P);
      if (!read.ok) throw new Error('no project');
      return { content: read.read.content as never, objects: (read.read.scene as unknown as { entities: { id: string }[] }).entities.map((e) => e.id) };
    };
    const ofGuards = (list: string, key: string): string[] => ((now().content[list] ?? []) as Record<string, any>[]).map((r) => String(r[key])).filter((id) => id.startsWith('guard')).sort();
    const tags = (): string[] => ((now().content['tags'] ?? []) as { name: string }[]).map((t) => t.name);
    const buttons = (): string[] => ((now().content['input']?.actions ?? []) as { name: string }[]).map((a) => a.name);
    const before = { objects: now().objects, tags: tags(), buttons: buttons() };
    const r = await post(`/api/v1/projects/${P}/packs/guards`, { origin: { kind: 'mcp', clientId: 'packs-test' } });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    expect(r.json['skipped']).toBeUndefined();
    expect(now().objects).toEqual(before.objects);
    expect(ofGuards('behaviors', 'behaviorId')).toEqual(['guard', 'guard-gun']);
    expect([ofGuards('scriptLibraries', 'libraryId'), ofGuards('animators', 'controllerId'), ofGuards('uiDocuments', 'uiDocumentId')]).toEqual([['guards'], ['guard-figure'], ['guard-gun', 'guards']]);
    expect(ofGuards('prefabs', 'prefabId')).toEqual(['guard', 'guard-ally', 'guard-gun', 'guard-hole']);
    expect(tags()).toEqual([...before.tags, 'foe', 'ally']);
    // A project that has said nothing of its input keeps what it had by that: walking, jumping.
    expect(buttons()).toEqual(expect.arrayContaining(['move', 'jump', 'fire', 'reload']));
    // The script moves nobody by itself: a guard's legs are its walker, so a patrol sends it round and a push is a push.
    const guard = (now().content['prefabs'] as { prefabId: string; rootLocalId?: string; entities: { localId: string; components: Record<string, any> }[] }[]).find((p) => p.prefabId === 'guard')!;
    const own = guard.entities.find((e) => e.localId === (guard.rootLocalId ?? guard.entities[0]!.localId))!.components;
    expect(Object.keys(own).sort()).toEqual(['animator', 'behavior', 'characterBody', 'collider', 'health', 'model', 'senses', 'transform', 'walker']);
    expect(guard.entities.length).toBe(5);
    const u = await post(`/api/v1/projects/${P}/commands`, { op: 'undo', projectId: P, expectedRevision: r.json['revision'], requestId: `req-${'ab'.repeat(16)}`, args: {} });
    expect(u.status, JSON.stringify(u.json).slice(0, 300)).toBe(200);
    expect([ofGuards('assets', 'assetId'), ofGuards('prefabs', 'prefabId'), ofGuards('behaviors', 'behaviorId')]).toEqual([[], [], []]);
    expect({ objects: now().objects, tags: tags(), buttons: buttons() }).toEqual(before);
  });

  it('adds Breakable Concrete: a wall whose looks, inside and rubble are the voxel materials it brings, each with an id of its own; one undo takes it out', async () => {
    interface Voxel { id: number; use: string; damage?: { looks: { material: string; from: number }[]; edge: string; inside: string; rubble: { material: string } } }
    const materials = (): { materialId: string; voxel?: Voxel }[] => {
      const read = tb.backend._test.service.readCapturedV3(P);
      if (!read.ok) throw new Error('no project');
      return ((read.read.content as unknown as { materials?: { materialId: string; voxel?: Voxel }[] }).materials ?? []);
    };
    const ours = (): { materialId: string; voxel?: Voxel }[] => materials().filter((m) => m.materialId.startsWith('breakable-concrete'));
    const r = await post(`/api/v1/projects/${P}/packs/breakable-concrete`, { origin: { kind: 'mcp', clientId: 'packs-test' } });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    expect(r.json['skipped']).toBeUndefined();
    expect(Object.fromEntries(ours().map((m) => [m.materialId, m.voxel?.use]))).toEqual({
      'breakable-concrete': 'construction', 'breakable-concrete-broken': 'construction', 'breakable-concrete-shattered': 'construction', 'breakable-concrete-inside': 'construction', 'breakable-concrete-rubble': 'terrain',
    });
    const damage = ours().find((m) => m.materialId === 'breakable-concrete')!.voxel!.damage!;
    expect(damage.looks.map((l) => l.material)).toEqual(['breakable-concrete-broken', 'breakable-concrete-shattered']);
    expect([damage.edge, damage.inside]).toEqual(['rebar', 'breakable-concrete-inside']);
    expect(damage.rubble.material).toBe('breakable-concrete-rubble');
    const ids = materials().flatMap((m) => (m.voxel !== undefined ? [m.voxel.id] : []));
    expect(new Set(ids).size).toBe(ids.length);
    const u = await post(`/api/v1/projects/${P}/commands`, { op: 'undo', projectId: P, expectedRevision: r.json['revision'], requestId: `req-${'cd'.repeat(16)}`, args: {} });
    expect(u.status, JSON.stringify(u.json).slice(0, 300)).toBe(200);
    expect(ours()).toEqual([]);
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
    const installer = createPackInstaller({ service, engineRoot: REPO, now: () => Date.now(), onApplied: (_p, r) => applied.push(r.requestId) });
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
    expect(applied.length).toBe(2 * (PACK.assets.length + PACK.commands.length));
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
    const own = runCommandNow(service, R, 'setMaterial', { material: { materialId: 'basic-bark', name: 'My bark', shader: 'standard', params: {}, textures: {} } }, origin);
    expect(own.ok, own.ok ? '' : own.message).toBe(true);
    const clash = await installer.install(R, PACK, FILES, origin);
    expect(clash.ok ? null : clash.code).toBe('pack_present');
    expect(clash.ok ? '' : clash.message).toMatch(/basic-bark \(materials\).*Rename those items/);
    // An older pack whose commands make a retired format: added without them, each listed as skipped.
    const S = 'pack-0004';
    service.createProject(S, 'Four');
    const old: Pack = { ...PACK, commands: [...RETIRED_PACK_COMMANDS, ...PACK.commands] };
    const withOld = await installer.install(S, old, FILES, origin);
    expect(withOld.ok, withOld.ok ? '' : withOld.message).toBe(true);
    if (!withOld.ok) return;
    expect(withOld.skipped).toEqual([{ op: 'setBlockType', id: 'old-ground' }, { op: 'setKit', id: 'old-kit' }, { op: 'setGraph', id: 'old-room' }]);
    expect(contentOf(S)['kits']).toBeUndefined();
    expect(ids(S, 'dressings', 'dressingId')).toEqual(['basic-gravel', 'basic-meadow', 'basic-shore', 'basic-woodland']);
    // A voxel world op runs only in a new project's template setup: a pack added to a project is refused it before anything runs.
    const T = 'pack-0005';
    service.createProject(T, 'Five');
    const world: Pack = { ...PACK, commands: [...PACK.commands, { op: 'createVoxelWorld', args: { world: 'w' } }] };
    const refused = await installer.install(T, world, FILES, origin);
    expect(refused.ok ? null : [refused.code, refused.message]).toEqual(['pack_invalid', expect.stringContaining('createVoxelWorld')]);
    expect(ids(T, 'assets', 'assetId')).toEqual([]);
  });
});

/** A WAV of `ms` of silence (16-bit mono). */
function silence(ms: number): Uint8Array {
  const rate = 8_000;
  const data = Math.round((rate * ms) / 1000) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(data, 40);
  return b;
}

describe('a pack that brings scripts', () => {
  const P = 'demo-0001';
  const FOLLOW: Record<string, string> = {
    'src/index.ts': [
      "import type { BehaviorContext } from '@thirdlight/runtime';",
      "import { eased } from '@lib/easing';",
      "import { NEAR } from './names';",
      '',
      "export const properties = { target: property.entityRef(null), pace: property.number(2, { min: 0 }) };",
      '',
      'export default {',
      '  step(_state: unknown, ctx: BehaviorContext): void {',
      "    const to = ctx.entity(ctx.props['target'] as string);",
      '    if (to === null) return;',
      "    ctx.ui.set(NEAR, eased(ctx.props['pace'] as number));",
      '  },',
      '};',
      '',
    ].join('\n'),
    'src/names.ts': "export const NEAR = 'near';\n",
  };
  const EASING: Record<string, string> = { 'src/index.ts': 'export const eased = (t: number): number => t * t * (3 - 2 * t);\n' };
  const WATCH: Record<string, string> = { 'src/index.ts': 'export default { step(): void {} };\n' };
  const STEP = silence(120);
  const PACK_WITH_SCRIPTS: Pack = {
    format: 1,
    packId: 'followers',
    name: 'Followers',
    description: 'Two scripts, the library one of them imports, a sound, the objects that wear them and a copy of one.',
    folder: 'assets/followers',
    assets: [{ assetId: 'step', kind: 'audio', displayName: 'Step', file: 'step.wav', sha256: createHash('sha256').update(STEP).digest('hex'), bytes: STEP.byteLength }],
    libraries: [{ libraryId: 'easing', name: 'Easing', files: Object.keys(EASING) }],
    scripts: [
      { behaviorId: 'follow', displayName: 'Follow', files: Object.keys(FOLLOW) },
      { behaviorId: 'watch', displayName: 'Watch', files: Object.keys(WATCH) },
    ],
    commands: [
      { op: 'createEntity', args: { sceneId: 'scene-main', kind: 'group', name: 'Leader', transform: { position: [0, 0, 0] } }, ref: 'leader' },
      // Two at once, one in the other: each has a name for what comes later.
      { op: 'createEntities', args: { sceneId: 'scene-main', entities: [{ kind: 'group', name: 'Yard', ref: 'yard', transform: { position: [2, 0, 0] } }, { kind: 'group', name: 'Follower', parentId: 'yard', ref: 'follower' }] } },
      { op: 'setBehaviorProperties', args: { entityId: '$ref:follower', behaviorId: 'follow', values: { target: '$ref:leader', pace: 3 } } },
      { op: 'setBehaviorProperties', args: { entityId: '$ref:leader', behaviorId: 'watch', values: {} } },
      { op: 'createPrefab', args: { prefabId: 'leader', displayName: 'Leader', sourceEntityId: '$ref:leader' } },
      { op: 'instantiatePrefab', args: { prefabId: 'leader', sceneId: 'scene-main', transform: { position: [4, 0, 0] } }, ref: 'second' },
      { op: 'updateEntity', args: { entityId: '$ref:second', name: 'Second' } },
      { op: 'updateEntity', args: { entityId: '$ref:yard', locked: true } },
    ],
  };
  let root = '';
  let tb: TestBackend;
  /** Writes `pack` with its sound, its library and its scripts' files as an engine's pack folder has them. */
  const write = (pack: Pack, sources: Record<string, Record<string, string>>, library = EASING): void => {
    const dir = join(root, 'packs', pack.packId);
    rmSync(dir, { recursive: true, force: true });
    const put = (path: string, bytes: string | Uint8Array): void => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), bytes);
    };
    for (const [behaviorId, files] of Object.entries(sources)) for (const [path, text] of Object.entries(files)) put(`scripts/${behaviorId}/${path}`, text);
    for (const [path, text] of Object.entries(library)) put(`libraries/easing/${path}`, text);
    put('assets/step.wav', STEP);
    put('pack.json', JSON.stringify(pack));
  };
  beforeAll(async () => {
    root = mkdtempSync(join(testTempBase(), 'tl-pack-scripts-'));
    tb = await startBackend({ projectId: P, engineRoot: root });
  });
  afterAll(async () => {
    await tb.teardown();
    rmSync(root, { recursive: true, force: true });
  });
  const add = async (packId: string): Promise<{ status: number; json: Record<string, any> }> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${P}/packs/${packId}`, { body: {}, token: tb.authToken, origin: null });
    return { status: r.status, json: r.json as Record<string, any> };
  };
  const project = (): { revision: number; behaviors: Record<string, any>[]; libraries: Record<string, any>[]; sounds: Record<string, any>[]; named: (name: string) => { id: string; components: Record<string, any> } | undefined } => {
    const read = tb.backend._test.service.readCapturedV3(P);
    if (!read.ok) throw new Error('no project');
    const entities = (read.read.scene as unknown as { entities: { id: string; name?: string; components: Record<string, any> }[] }).entities;
    const content = read.read.content as unknown as Record<string, Record<string, any>[] | undefined>;
    return { revision: read.read.revision, behaviors: content['behaviors'] ?? [], libraries: content['scriptLibraries'] ?? [], sounds: (content['assets'] ?? []).filter((a) => a['kind'] === 'audio'), named: (name) => entities.find((e) => e.name === name) };
  };

  it('adds the tags and input actions it needs to those of the project, which stay as they are, and takes them out again with it', async () => {
    const service = tb.backend._test.service;
    const installer = createPackInstaller({ service, engineRoot: root, now: () => Date.now(), onApplied: () => undefined });
    const origin = { kind: 'admin' as const, clientId: 'packs-test' };
    const fire: InputAction = { name: 'fire', type: 'button', map: 'gameplay', bindings: [{ kind: 'pointerButton', button: 'left' }] };
    const reload: InputAction = { name: 'reload', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyR' }] };
    const pack: Pack = { ...PACK_WITH_SCRIPTS, needs: { tags: ['foe', 'ally'], actions: [fire, reload] }, assets: [], libraries: [], scripts: [], commands: [{ op: 'createEntity', args: { sceneId: '$ref:scene', kind: 'group', name: 'Guard', transform: { position: [0, 0, 0] } } }] };
    const wide = (id: string): { tags: string[]; input: InputConfig | undefined } => {
      const read = service.readCapturedV3(id);
      if (!read.ok) throw new Error('no project');
      const { tags, input } = read.read.content as unknown as { tags?: { name: string }[]; input?: InputConfig };
      return { tags: (tags ?? []).map((t) => t.name), input };
    };
    const run = (id: string, op: string, args: Record<string, unknown>): void => {
      const r = runCommandNow(service, id, op, args, origin);
      expect(r.ok, r.ok ? '' : r.message).toBe(true);
    };
    const install = async (id: string): Promise<void> => {
      const r = await installer.install(id, pack, new Map(), origin);
      expect(r.ok, r.ok ? '' : r.message).toBe(true);
    };
    const undo = async (id: string, n: string): Promise<void> => {
      const read = service.readCapturedV3(id);
      const r = await api(`${tb.authUrl}/api/v1/projects/${id}/commands`, { body: { op: 'undo', projectId: id, expectedRevision: read.ok ? read.read.revision : -1, requestId: `req-${n.repeat(32)}`, args: {} }, token: tb.adminToken, origin: null });
      expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    };
    // A project of its own mind: a tag written another way, a button that fires already.
    service.createProject('needs-0001', 'Its own');
    const own: InputConfig = { actions: [{ ...fire, bindings: [{ kind: 'key', code: 'KeyF' }] }] };
    run('needs-0001', 'setTags', { tags: [{ name: 'Player' }, { name: 'Foe' }] });
    run('needs-0001', 'setInput', { input: own });
    await install('needs-0001');
    expect(wide('needs-0001')).toEqual({ tags: ['Player', 'Foe', 'ally'], input: { actions: [...own.actions, reload] } });
    await undo('needs-0001', 'b');
    expect(wide('needs-0001')).toEqual({ tags: ['Player', 'Foe'], input: own });
    // A project that says nothing plays by the engine's defaults: those stay, in a side view its own.
    for (const plane of [null, { axis: 'z', origin: 0 }]) {
      const id = plane === null ? 'needs-0002' : 'needs-0003';
      service.createProject(id, 'Nothing said');
      if (plane !== null) run(id, 'setScenePlane', { sceneId: 'scene-main', plane });
      await install(id);
      expect(wide(id)).toEqual({ tags: ['foe', 'ally'], input: { actions: [...defaultInputFor(plane !== null).actions, fire, reload] } });
      await undo(id, plane === null ? 'c' : 'd');
      expect(wide(id)).toEqual({ tags: [], input: undefined });
    }
  });

  it('is refused before anything runs when a file of a script or a library is missing, and taken back whole when a script does not compile', async () => {
    const before = project().revision;
    write(PACK_WITH_SCRIPTS, { follow: { 'src/index.ts': FOLLOW['src/index.ts']! }, watch: WATCH });
    const missing = await add('followers');
    expect(missing.status, JSON.stringify(missing.json)).toBe(404);
    expect(missing.json['error'].message).toContain("the script follow's src/names.ts is missing");
    write(PACK_WITH_SCRIPTS, { follow: FOLLOW, watch: WATCH }, {});
    const without = await add('followers');
    expect(without.status, JSON.stringify(without.json)).toBe(404);
    expect(without.json['error'].message).toContain("the library easing's src/index.ts is missing");
    expect(project().revision).toBe(before);
    // The sound, the library and the first script are there by then: they go again with the rest.
    write(PACK_WITH_SCRIPTS, { follow: FOLLOW, watch: { 'src/index.ts': "import { nothing } from './nowhere';\nexport default { step(): void { nothing(); } };\n" } });
    const broken = await add('followers');
    expect(broken.status, JSON.stringify(broken.json)).toBe(400);
    expect(broken.json['error'].message).toMatch(/^script watch: .*nothing of Followers was added/s);
    expect([project().behaviors, project().libraries, project().sounds]).toEqual([[], [], []]);
    expect(project().named('Follower')).toBeUndefined();
  });

  it('says which command was refused and why', async () => {
    // A character stands upright: its object cannot be turned in the scene.
    const turned = { op: 'createEntity', args: { sceneId: 'scene-main', kind: 'group', name: 'Turned', transform: { position: [0, 1, 0], rotation: [0, 1, 0, 0] }, components: { controller: {} } } };
    write({ ...PACK_WITH_SCRIPTS, commands: [...PACK_WITH_SCRIPTS.commands, turned] }, { follow: FOLLOW, watch: WATCH });
    const refused = await add('followers');
    expect(refused.status, JSON.stringify(refused.json)).toBe(400);
    expect(refused.json['error'].message).toMatch(/^createEntity Turned: .*rotation/s);
    expect(project().named('Follower')).toBeUndefined();
  });

  it('publishes them after the library they share and before its commands, which put them on objects, point them at each other and name the copy of a prefab they place; one undo takes it all out', async () => {
    // Something of the user's own before it: the undo of the pack leaves it.
    const own = runCommandNow(tb.backend._test.service, P, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Mine', transform: { position: [0, 0, 0] } }, { kind: 'admin', clientId: 'packs-test' });
    expect(own.ok, own.ok ? '' : own.message).toBe(true);
    write(PACK_WITH_SCRIPTS, { follow: FOLLOW, watch: WATCH });
    const r = await add('followers');
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    const { behaviors, libraries, sounds, named } = project();
    expect(sounds.map((a) => [a['assetId'], a['displayName'], a['versions'][0].metrics.durationMs])).toEqual([['step', 'Step', 120]]);
    expect(libraries).toEqual([{ libraryId: 'easing', name: 'Easing', files: [{ path: 'src/index.ts', text: EASING['src/index.ts'] }] }]);
    expect((behaviors[0]!['source'] as { libraries: { libraryId: string }[] }).libraries.map((l) => l.libraryId)).toEqual(['easing']);
    expect(behaviors.map((b) => [b['behaviorId'], b['displayName'], b['source'] !== null])).toEqual([['follow', 'Follow', true], ['watch', 'Watch', true]]);
    // What the code declares is the script's declaration.
    expect((behaviors[0]!['declaration'] as { properties: { key: string }[] }).properties.map((p) => p.key).sort()).toEqual(['pace', 'target']);
    expect(named('Yard')).toMatchObject({ locked: true });
    expect(named('Follower')).toMatchObject({ parentId: named('Yard')!.id, components: { behavior: { behaviorId: 'follow', values: { target: named('Leader')!.id, pace: 3 } } } });
    expect(named('Leader')!.components['behavior']).toMatchObject({ behaviorId: 'watch' });
    expect(named('Second')!.components['transform']).toMatchObject({ position: [4, 0, 0] });
    // A second add never replaces them.
    expect((await add('followers')).status).toBe(409);
    const undone = await api(`${tb.authUrl}/api/v1/projects/${P}/commands`, { body: { op: 'undo', projectId: P, expectedRevision: project().revision, requestId: `req-${'a'.repeat(32)}`, args: {} }, token: tb.authToken, origin: null });
    expect(undone.status, JSON.stringify(undone.json).slice(0, 300)).toBe(200);
    const after = project();
    expect([after.behaviors, after.libraries, after.sounds, after.named('Leader'), after.named('Follower'), after.named('Second')]).toEqual([[], [], [], undefined, undefined, undefined]);
    expect(after.named('Mine')).toBeDefined();
  });
});
