/**
 * The engine's Basic Kit pack, as files and over HTTP:
 *
 * - the pack resolves: `pack.json` reads, every file matches its digest;
 * - its trim sheet passes the trim sheet spec's checklist as the kit editor
 *   runs it (project-model `trimSpecChecks`: size, density, gutters, the
 *   standard slots at their bounds, safe mip level, gutters repeating their
 *   rows within the compression's tolerance, no seams, height in A), with
 *   KTX2 maps of the sheet's size (albedo sRGB, normal and ORM linear);
 * - the door and window pass the kit's piece checks (`kitPieceChecks`:
 *   origin at the bottom centre, transforms applied, whole cells, `_COL`,
 *   LOD0..2, trim UVs inside one row, no vertex colours), within their
 *   triangle budgets;
 * - the starter cover plants are game-ready cover: three levels each inside
 *   their triangle budgets (the Blender script's own, kept with the pack),
 *   the pivot on the ground, no collision node, foliage data in COLOR_0 on
 *   the plants and none on the stones, one small sRGB atlas (the starter
 *   dressings' own rules: tools/voxel-bench/starter-cover.test.ts);
 * - `POST …/packs/basic-kit` adds it to a project as ordinary items (the
 *   assets published and inspected, the material, presets, block types and
 *   the kit, the cover's materials and the dressings) as one undo (and redo)
 *   step, the kit's references all resolve, the dressings' models are the
 *   project's assets wearing the cover's materials,
 *   a second add is refused, and the kit check (`GET …/kits/basic-kit/check`)
 *   finds its pieces and sheet to the spec.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { DressingDef, MaterialDef } from '@thirdlight/project-model';
import { kitProblems } from '@thirdlight/project-model/kits';
import { kitPieceChecks, pieceFacts, trimSpecChecks, type KitCheckReport } from '@thirdlight/project-model/kit-checks';
import { TRIM_STARTER_ROWS, type TrimSheet } from '@thirdlight/project-model/trim-sheet';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { KTX2_TRANSFER_SRGB, readKtx2 } from './ktx2-container';
import { TRIM_CHECK_TOLERANCE_TRANSCODED } from './trim-check';
import { runCommandNow } from './asset-files';
import { createAssetInspector } from './content';
import { createPackInstaller, listPacks, loadPack, type Pack } from './packs';
import { api, startBackend, type TestBackend } from './test-helpers';
import { decodeTextureRgba } from './texture-encode';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const loaded = loadPack(REPO, 'basic-kit');
if (!loaded.ok) throw new Error(loaded.message);
const PACK: Pack = loaded.pack;
const FILES = loaded.files;
const fileOf = (assetId: string): Uint8Array => FILES.get(PACK.assets.find((a) => a.assetId === assetId)!.file)!;
const MATERIAL = (PACK.commands.find((c) => c.op === 'setMaterial')!.args['material'] as MaterialDef);
const SHEET = MATERIAL.trim as TrimSheet;

describe('the Basic Kit pack', () => {
  it('resolves: listed, every file present with its digest, inside the download target', () => {
    expect(listPacks(REPO).map((p) => p.packId)).toContain('basic-kit');
    const total = PACK.assets.reduce((n, a) => n + a.bytes, 0);
    // The kit's sheet and pieces download in at most 4 MB.
    expect(total).toBeLessThanOrEqual(4_000_000);
    expect(PACK.commands.map((c) => c.op)).toEqual(['setMaterial', ...Array(6).fill('setGraph'), ...Array(7).fill('setBlockType'), 'setKit', 'setMaterial', 'setMaterial', ...Array(3).fill('setDressing'), ...Array(3).fill('setMaterial'), 'setDressing']);
  });

  describe('the starter cover', () => {
    const SOURCE = JSON.parse(readFileSync(join(REPO, 'packs', 'basic-kit', 'source', 'cover-plants.json'), 'utf8')) as { models: Record<string, { triangles: number[]; budget: number[]; bytes: number; digest: string; material: string }>; texture: { size: number[] } };
    const PLANTS = ['basic-grass', 'basic-flower', 'basic-reed', 'basic-pebbles'] as const;
    const COVER_MATERIALS = PACK.commands.filter((c) => c.op === 'setMaterial').map((c) => c.args['material'] as MaterialDef).filter((m) => m.materialId.startsWith('basic-cover'));

    it.each(PLANTS)('%s is a game-ready cover model: three levels inside its budget, on the ground, no collider, the file the script made', (assetId) => {
      const asset = PACK.assets.find((a) => a.assetId === assetId)!;
      const made = SOURCE.models[assetId]!;
      // The file in the pack is the one the Blender script wrote and reported.
      expect([asset.bytes, asset.sha256]).toEqual([made.bytes, made.digest]);
      const facts = pieceFacts(fileOf(assetId), assetId);
      expect(facts.unreadable).toBeNull();
      expect(facts.pieces).toEqual([assetId]);
      expect(facts.lods).toEqual([0, 1, 2]);
      expect(facts.triangles).toEqual(made.triangles);
      facts.triangles.forEach((n, lod) => expect(n, `LOD${lod}`).toBeLessThanOrEqual(made.budget[lod]!));
      // Each level well under the one before: a clump far off costs a handful of triangles.
      expect(facts.triangles[0]).toBeLessThanOrEqual(48);
      expect(facts.triangles[1]! * 2).toBeLessThan(facts.triangles[0]!);
      expect(facts.triangles[2]).toBeLessThanOrEqual(7);
      // Ground cover never collides; its nodes are not moved, turned or scaled.
      expect(facts.collider).toBe(false);
      expect(facts.moved).toEqual([]);
      // The pivot on the ground in the clump's middle: nothing under it, the model round it, under 1.5 m tall.
      const b = facts.bounds!;
      expect(b.min[1]).toBeGreaterThanOrEqual(-0.001);
      expect(b.min[1]).toBeLessThan(0.01);
      expect(b.max[1]).toBeLessThan(1.5);
      for (const axis of [0, 2]) {
        expect(b.min[axis]!).toBeLessThan(0);
        expect(b.max[axis]!).toBeGreaterThan(0);
        expect(Math.max(-b.min[axis]!, b.max[axis]!)).toBeLessThan(0.35);
      }
      // One material a model, mapped to the kit's; UVs on every level; foliage data on the plants only.
      const stone = assetId === 'basic-pebbles';
      expect(facts.surfaces.map((x) => [x.material, x.uvMissing, x.colour])).toEqual([[stone ? 'stone' : 'cover', false, !stone]]);
      expect(asset.materials).toEqual(stone ? { stone: 'basic-cover-stone' } : { cover: 'basic-cover' });
      // No image in the file: the kit's material brings the one atlas.
      expect(new TextDecoder().decode(fileOf(assetId).subarray(0, 4096))).not.toContain('"images"');
    });

    it('has one small colour atlas, compressed, read by both of its materials', () => {
      const k = readKtx2(fileOf('basic-cover-albedo'))!;
      expect([k.width, k.height]).toEqual(SOURCE.texture.size);
      expect([k.width, k.height]).toEqual([128, 128]);
      expect(k.levels.length).toBe(8);
      expect(k.transfer).toBe(KTX2_TRANSFER_SRGB);
      expect(PACK.assets.find((a) => a.assetId === 'basic-cover-albedo')!.bytes).toBeLessThan(16_000);
      expect(COVER_MATERIALS.map((m) => [m.materialId, m.shader, m.textures])).toEqual([['basic-cover', 'foliage', { map: 'basic-cover-albedo' }], ['basic-cover-stone', 'standard', { map: 'basic-cover-albedo' }]]);
      // The four models together are a few kilobytes.
      expect(PLANTS.reduce((n, id) => n + PACK.assets.find((a) => a.assetId === id)!.bytes, 0)).toBeLessThan(40_000);
    });
  });

  describe('the starter large plants', () => {
    const SOURCE = JSON.parse(readFileSync(join(REPO, 'packs', 'basic-kit', 'source', 'large-plants.json'), 'utf8')) as { models: Record<string, { triangles: number[]; budget: number[]; bytes: number; digest: string; materials: string[]; collisionTriangles: number }>; textures: Record<string, { size: number[]; ktx2: { file: string; bytes: number } }> };
    const LARGE = [
      ['basic-tree', { bark: 'basic-bark', leaves: 'basic-leaves' }, 7],
      ['basic-bush', { bark: 'basic-bark', leaves: 'basic-leaves' }, 1.6],
      ['basic-rock', { rock: 'basic-rock-stone' }, 1.2],
    ] as const;

    it.each(LARGE)('%s is a game-ready model: three levels inside its budget, a _COL collision mesh, on the ground, the file the script made', (assetId, materials, tallest) => {
      const asset = PACK.assets.find((a) => a.assetId === assetId)!;
      const made = SOURCE.models[assetId]!;
      expect([asset.bytes, asset.sha256]).toEqual([made.bytes, made.digest]);
      const facts = pieceFacts(fileOf(assetId), assetId);
      expect(facts.unreadable).toBeNull();
      expect(facts.pieces).toEqual([assetId]);
      expect(facts.lods).toEqual([0, 1, 2]);
      expect(facts.triangles).toEqual(made.triangles);
      facts.triangles.forEach((n, lod) => expect(n, `LOD${lod}`).toBeLessThanOrEqual(made.budget[lod]!));
      expect(facts.triangles[1]! * 2).toBeLessThan(facts.triangles[0]!);
      expect(facts.triangles[2]! * 2).toBeLessThan(facts.triangles[1]!);
      // Its collision mesh is what the stamp's whole cells come from: a trunk, the stems, the rock.
      expect(facts.collider).toBe(true);
      expect(made.collisionTriangles).toBeGreaterThan(0);
      expect(facts.moved).toEqual([]);
      const b = facts.bounds!;
      expect(b.min[1]).toBeGreaterThanOrEqual(-0.001);
      expect(b.min[1]).toBeLessThan(0.01);
      expect(b.max[1]).toBeLessThan(tallest);
      expect(asset.materials).toEqual(materials);
      expect(facts.surfaces.map((x) => x.material).sort()).toEqual([...made.materials].sort());
      expect(new TextDecoder().decode(fileOf(assetId).subarray(0, 4096))).not.toContain('"images"');
    });

    it('has its maps compressed: colour in sRGB, normals in linear UASTC, the rock baked at 512', () => {
      const want: Record<string, [string, number, boolean]> = { 'basic-plants-albedo': ['plants_albedo', 256, true], 'basic-plants-normal': ['plants_normal', 256, false], 'basic-rock-albedo': ['rock_albedo', 512, true], 'basic-rock-normal': ['rock_normal', 512, false] };
      for (const [id, [key, size, srgb]] of Object.entries(want)) {
        const k = readKtx2(fileOf(id))!;
        expect([k.width, k.height], id).toEqual([size, size]);
        expect(SOURCE.textures[key]!.size, id).toEqual([size, size]);
        expect(k.levels.length, id).toBe(Math.log2(size) + 1);
        expect(k.transfer === KTX2_TRANSFER_SRGB, id).toBe(srgb);
        expect(PACK.assets.find((a) => a.assetId === id)!.bytes, id).toBe(SOURCE.textures[key]!.ktx2.bytes);
      }
      const mats = PACK.commands.filter((c) => c.op === 'setMaterial').map((c) => c.args['material'] as MaterialDef).filter((m) => ['basic-bark', 'basic-leaves', 'basic-rock-stone'].includes(m.materialId));
      expect(mats.map((m) => [m.materialId, m.shader, m.textures])).toEqual([
        ['basic-bark', 'standard', { map: 'basic-plants-albedo', normalMap: 'basic-plants-normal' }],
        ['basic-leaves', 'foliage', { map: 'basic-plants-albedo' }],
        ['basic-rock-stone', 'standard', { map: 'basic-rock-albedo', normalMap: 'basic-rock-normal' }],
      ]);
    });
  });

  it('has a trim sheet made to the spec', async () => {
    expect(SHEET.realHeight).toBe(true);
    // The engine's starter rows are the spec's table.
    for (const r of TRIM_STARTER_ROWS) expect(SHEET.rows.find((x) => x.slot === r.slot), r.slot).toEqual(r);
    for (const id of [MATERIAL.textures['map']!, MATERIAL.textures['normalMap']!, MATERIAL.textures['ormMap']!]) {
      const k = readKtx2(fileOf(id))!;
      expect([k.width, k.height], id).toEqual([2048, 2048]);
      expect(k.levels.length, id).toBe(12);
      expect(k.transfer === KTX2_TRANSFER_SRGB, id).toBe(id === MATERIAL.textures['map']);
    }
    const albedo = await decodeTextureRgba(fileOf(MATERIAL.textures['map']!), 2048 * 2048);
    if (!albedo.ok) throw new Error(albedo.message);
    // The spec's checklist, as the kit editor runs it: gutters within what ETC1S moves.
    const report = trimSpecChecks(SHEET, { rgba: albedo.data, width: albedo.width, height: albedo.height, tolerance: TRIM_CHECK_TOLERANCE_TRANSCODED });
    expect(report.checks.filter((c) => c.state !== 'ok')).toEqual([]);
    expect(report.rows.every((r) => r.state === 'ok')).toBe(true);
  });

  for (const [assetId, piece, budget] of [['basic-door', 'door', 500], ['basic-window', 'window', 400]] as const) {
    it(`${piece}: passes the kit's piece checks within its triangle budget`, () => {
      const facts = pieceFacts(fileOf(assetId), piece);
      const asset = PACK.assets.find((a) => a.assetId === assetId)!;
      const checks = kitPieceChecks(facts, { slot: piece, sheet: { materialId: MATERIAL.materialId, trim: SHEET }, materials: asset.materials! });
      expect(checks.filter((c) => c.state !== 'ok')).toEqual([]);
      expect(checks.map((c) => c.id)).toEqual(['origin', 'transform', 'size', 'collision', 'lods', 'uvs', 'colour']);
      expect(facts.lods).toEqual([0, 1, 2]);
      expect(facts.triangles[0]).toBeLessThanOrEqual(budget);
      expect(facts.triangles[1]).toBeLessThan(facts.triangles[0]!);
      expect(facts.triangles[2]).toBeLessThanOrEqual(facts.triangles[1]!);
    });
  }
});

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
    // Every asset published, every command run, and a material mapping a model.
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
    expect(c['kits'].map((k: { kitId: string }) => k.kitId)).toEqual(['basic-kit']);
    expect(c['blockTypes'].length).toBe(7);
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-door').materials).toEqual({ trim: 'basic-trim' });
    expect(kitProblems(c as never)).toEqual([]);
    // The starter cover: the dressings as the pack holds them, their models the project's own assets wearing the cover's materials.
    expect(c['dressings'].map((d: { dressingId: string }) => d.dressingId)).toEqual(['basic-gravel', 'basic-meadow', 'basic-shore', 'basic-woodland']);
    for (const d of c['dressings'] as DressingDef[]) for (const model of d.species.map((x) => x.model)) expect(c['assets'].find((a: { assetId: string }) => a.assetId === model)?.kind, model).toBe('model');
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-grass').materials).toEqual({ cover: 'basic-cover' });
    expect(c['assets'].find((a: { assetId: string }) => a.assetId === 'basic-pebbles').materials).toEqual({ stone: 'basic-cover-stone' });
    expect(c['materials'].filter((m: MaterialDef) => m.materialId.startsWith('basic-cover')).map((m: MaterialDef) => m.textures['map'])).toEqual(['basic-cover-albedo', 'basic-cover-albedo']);
    // The kit brings no voxel material: a project's voxel ids are its own.
    expect(c['materials'].filter((m: MaterialDef) => m.voxel !== undefined)).toEqual([]);
    // The whole pack is one undo step, and one redo.
    const kitsNow = (): string[] => {
      const read = tb.backend._test.service.readCapturedV3(P);
      return read.ok ? ((read.read.content as unknown as { kits?: { kitId: string }[] }).kits ?? []).map((k) => k.kitId) : [];
    };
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
    expect(kitsNow()).toEqual([]);
    expect(assetsNow().filter((id) => id.startsWith('basic-'))).toEqual([]);
    expect(dressingsNow()).toEqual([]);
    await step('redo', undone, 'b');
    expect(kitsNow()).toEqual(['basic-kit']);
    expect(assetsNow()).toContain('basic-door');
    expect(dressingsNow()).toEqual(['basic-gravel', 'basic-meadow', 'basic-shore', 'basic-woodland']);
    const again = await post(`/api/v1/projects/${P}/packs/basic-kit`);
    expect(again.status).toBe(409);
    expect(again.json['error'].code).toBe('pack_present');
    // The kit editor's check of it: both pieces and the sheet (its pixels read) meet the spec.
    const check = await api(`${tb.authUrl}/api/v1/projects/${P}/kits/basic-kit/check?image=1`, { method: 'GET', token: tb.authToken, origin: null });
    expect(check.status, JSON.stringify(check.json).slice(0, 300)).toBe(200);
    const report = check.json as KitCheckReport;
    expect(report.pieces.map((p) => [p.slot, p.piece, p.checks.filter((c) => c.state !== 'ok').map((c) => c.id)])).toEqual([['door', 'door', []], ['window', 'window', []]]);
    expect(report.sheet?.imageRead).toBe(true);
    expect(report.sheet?.report.checks.filter((c) => c.state !== 'ok')).toEqual([]);
    expect((await api(`${tb.authUrl}/api/v1/projects/${P}/kits/nope/check`, { method: 'GET', token: tb.authToken, origin: null })).status).toBe(404);
    // Each piece's size, which an opening sized to the piece takes: the door 1 × 2 m, the window 1 × 1 m.
    expect(report.pieces.map((p) => p.size?.slice(0, 2))).toEqual([[1, 2], [1, 1]]);
  });

  it("makes the commands of one editor action one undo step: only when nothing ran between them, only the caller's own, and an undo that stops part way says so", async () => {
    const graph = (graphId: string): Record<string, unknown> => ({ graph: { graphId, kind: 'architecture-preset', name: graphId, graph: { nodes: [{ id: 'preset', type: 'preset', position: [0, 0], data: { style: '', base: 'starter-room', sheet: '' } }], edges: [] } } });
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
    // The last of its commands is refused: the files, material, presets, block types and kit that ran are taken back.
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
    expect(ids(Q, 'kits', 'kitId')).toEqual(['basic-kit']);
    expect(kitProblems(contentOf(Q) as never)).toEqual([]);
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
