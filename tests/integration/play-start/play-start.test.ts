/**
 * A Play start with voxel texture sets, and what it says while it is under way (a real backend over HTTP, a fake
 * editor on its socket, textures imported from files on disk).
 *
 * A voxel material's surface sets ship as stored, one file a texture (KTX2 only, never encoded). A set whose texture
 * is not a single-image KTX2 with its chain (an image a project bound before) does not stop a Play: it is left out (its
 * layers draw flat) and named once in Problems (the backend's voxel set check); an export refuses it (voxel-map-files.test.ts).
 */
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readKtx2Layout, type MaterialVoxel } from '@thirdlight/project-model';

import { FakeEditor } from '../../../packages/backend/src/test-editor';
import { mustCommand } from '../../support/commands';
import { api, establish, mkRequestId, mkSessionId, playContentOf, startBackend, upgrade, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { playStartStage, PLAY_START_STAGES, startProgressOf } from '../../../packages/backend/src/play-start-progress';
import { encodeKtx2 } from '../../../packages/backend/src/texture-encode';
import { placeholderPng, placeholderSet } from '../../../tools/voxel-bench/texture-sets';

const PID = 'demo-0001';
/** The generated sets' side. */
const SIDE = 128;

describe('Play start: voxel map files and progress', () => {
  let tb: TestBackend;
  /** The editor on the socket (made by the first Play test, kept for the next). */
  let editor: FakeEditor;
  /** The object naming the voxel world `ground`. */
  let groundId = '';
  beforeAll(async () => {
    tb = await startBackend({ timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 300 } });
  });
  afterAll(async () => {
    await tb.teardown();
  });
  /** The command route as the support helpers send through it (the admin token, no origin header). */
  const route = { projectId: PID, command: async (body: Record<string, unknown>) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
  const progress = async (): Promise<Record<string, unknown>> => {
    const r = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/play/progress`, { headers: { authorization: `Bearer ${tb.authToken}` } });
    expect(r.status).toBe(200);
    return (await r.json()) as Record<string, unknown>;
  };
  /** The map files the play's content lists for its voxel materials (the catalog's `voxelMaterialMaps`): id and width by map and texture. */
  const mapFiles = async (start: { playSessionId: string; playContent: { path: string } }): Promise<Record<string, { id: string; width: number; bytes: Buffer }>> => {
    const content = playContentOf(tb, start.playSessionId) as unknown as { voxelMaterialMaps?: Array<{ map: string; texture: string; id: string; width: number }>; dependencies?: Array<{ assetId: string; path: string; mipParts?: Array<{ path: string }> }> };
    const out: Record<string, { id: string; width: number; bytes: Buffer }> = {};
    for (const r of content.voxelMaterialMaps ?? []) {
      const row = (content.dependencies ?? []).find((e) => e.assetId === r.id);
      expect(row, r.id).toBeDefined();
      // The file as served from the play's content, parts joined: one image of the listed width.
      const paths = row!.mipParts !== undefined ? row!.mipParts.map((p) => p.path) : [row!.path];
      const bytes = Buffer.concat(await Promise.all(paths.map(async (p) => Buffer.from(await (await fetch(`${tb.prevUrl}${start.playContent.path}${p}`)).arrayBuffer()))));
      const layout = readKtx2Layout(new Uint8Array(bytes));
      expect(layout.ok && [layout.layout.width, layout.layout.layers], r.id).toEqual([r.width, 0]);
      out[`${r.map}:${r.texture}`] = { id: r.id, width: r.width, bytes };
    }
    return out;
  };

  it('names the stage being prepared from the stages ended so far, the closure\'s inside its own', () => {
    expect(playStartStage({}, {})).toBe('session');
    expect(playStartStage({ session: 1, request: 0 }, {})).toBe('check');
    const toClosure = Object.fromEntries(PLAY_START_STAGES.slice(0, PLAY_START_STAGES.indexOf('closure')).map((s) => [s, 1]));
    expect(playStartStage(toClosure, {})).toBe('closure.view');
    expect(playStartStage(toClosure, { view: 3, behaviors: 2 })).toBe('closure.assets');
    expect(playStartStage({ ...toClosure, closure: 9 }, { view: 3 })).toBe('layers');
    expect(playStartStage({ ...toClosure, closure: 9, layers: 2 }, {})).toBe('publish');
    // A layered world's compile round the start: the words carry the regions still compiling.
    expect(startProgressOf({ startedAt: 0, done: { ...toClosure, closure: 9 }, closure: {}, notes: { layers: 'compiling layers: 3 regions' } }, 100)).toMatchObject({ stage: 'layers', what: 'compiling layers: 3 regions' });
    expect(startProgressOf({ startedAt: 0, done: { ...toClosure, closure: 9 }, closure: {} }, 100)).toMatchObject({ stage: 'layers', what: "compiling the layers round the start (the Scene view's camera)" });
    expect(playStartStage(Object.fromEntries(PLAY_START_STAGES.map((s) => [s, 1])), {})).toBe('answer');
  });

  it('a Play ships the KTX2 sets as stored and draws a set naming an image flat, naming it in Problems; progress reads the start under way', async () => {
    const dir = join(tb.root, 'data', 'projects', PID, 'assets', 'voxel-textures');
    mkdirSync(dir, { recursive: true });
    const stored = new Map<string, Uint8Array>();
    for (const set of ['stone', 'timber'] as const) {
      const maps = placeholderSet(set, SIDE);
      for (const map of ['albedo', 'normal'] as const) {
        const k = await encodeKtx2(placeholderPng(maps[map], SIDE), map === 'albedo' ? 'color' : 'normal');
        if (!k.ok) throw new Error(k.message);
        const file = join(dir, `${set}-${map}.ktx2`);
        writeFileSync(file, k.ktx2);
        stored.set(`${set}-${map}`, k.ktx2);
        utimesSync(file, (Date.now() - 60_000) / 1000, (Date.now() - 60_000) / 1000);
      }
    }
    await mustCommand(route, 'importAssets', { folder: 'assets/voxel-textures' });
    const assets = (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'queryAssets', projectId: PID, args: { limit: 100 } }, token: tb.adminToken, origin: null })).json as { assets: Array<{ assetId: string; sourcePath?: string }> };
    const tex = (name: string): string => assets.assets.find((a) => a.sourcePath === `assets/voxel-textures/${name}.ktx2`)!.assetId;
    const voxel: MaterialVoxel = { id: 14, use: 'terrain', surfaces: { wall: { albedo: tex('stone-albedo'), normal: tex('stone-normal') }, floor: { albedo: tex('timber-albedo'), normal: tex('timber-normal') } } };
    await mustCommand(route, 'setMaterial', { material: { materialId: 'clay', name: 'Clay', shader: 'standard', params: { color: '#a0603a' }, textures: {}, voxel } });
    // A second material whose albedo becomes an image after it was bound (a project bound to images before).
    const oldFile = join(dir, 'old-albedo.ktx2');
    writeFileSync(oldFile, stored.get('stone-albedo')!.slice());
    await mustCommand(route, 'importAssets', { folder: 'assets/voxel-textures' });
    const after = (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'queryAssets', projectId: PID, args: { limit: 100 } }, token: tb.adminToken, origin: null })).json as { assets: Array<{ assetId: string; sourcePath?: string }> };
    const oldId = after.assets.find((a) => a.sourcePath === 'assets/voxel-textures/old-albedo.ktx2')!.assetId;
    await mustCommand(route, 'setMaterial', { material: { materialId: 'old', name: 'Old', shader: 'standard', params: {}, textures: {}, voxel: { id: 15, use: 'construction', surfaces: { wall: { albedo: oldId } } } } });
    writeFileSync(oldFile, placeholderPng(placeholderSet('plaster', SIDE).albedo, SIDE));
    const checked = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/files/check`, { body: {}, token: tb.adminToken, origin: null });
    expect(checked.status, JSON.stringify(checked.json).slice(0, 400)).toBe(200);
    // A voxel world in the scene: its materials' surfaces are what the build ships files for.
    const made = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'createVoxelWorld', projectId: PID, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'play-start-test' }, args: { world: 'ground' } }, token: tb.adminToken, origin: null });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    groundId = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'group', parentId: null, name: 'Ground', components: { voxelWorld: { world: 'ground' } } }))['createdId']);

    expect(await progress()).toEqual({ ok: true, starting: false });
    const sid = mkSessionId();
    const est = await establish(tb, sid);
    const ws = await upgrade(tb, sid, est.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    editor = new FakeEditor(ws);

    // Progress read while the start is under way: every reading a known stage, in the start's order.
    const order = [...PLAY_START_STAGES.flatMap((s) => (s === 'closure' ? ['closure.view', 'closure.behaviors', 'closure.assets', 'closure.scenes', 'closure.rigs', 'closure.manifest', 'closure'] : [s])), 'answer'];
    const seen: string[] = [];
    let answered = false;
    // The build's map files held until a reading saw the start under way (a start with nothing to encode is quick).
    const port = tb.backend._test.textureSlots as { voxelMap?: (...args: never[]) => Promise<unknown> };
    const real = port.voxelMap!;
    let release = (): void => undefined;
    const held = new Promise<void>((r) => (release = r));
    port.voxelMap = async (...args: never[]) => {
      await held;
      return real(...args);
    };
    const first = api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken }).finally(() => (answered = true));
    while (!answered) {
      const p = await progress();
      if (p['starting'] === true) {
        expect(order, String(p['stage'])).toContain(p['stage']);
        expect(typeof p['what']).toBe('string');
        seen.push(String(p['stage']));
        release();
      }
    }
    port.voxelMap = real;
    // A route that never answered a start under way would skip every check above.
    expect(seen.length, 'no progress reading named a stage while the start ran').toBeGreaterThan(0);
    for (let i = 1; i < seen.length; i++) expect(order.indexOf(seen[i]!), seen.join(' → ')).toBeGreaterThanOrEqual(order.indexOf(seen[i - 1]!));
    const one = await first;
    expect(one.status, JSON.stringify(one.json)).toBe(200);
    const a = one.json as { playSessionId: string; playContent: { path: string } };
    expect(await progress()).toEqual({ ok: true, starting: false });
    // The KTX2 files ship byte for byte; the image is left out (its layer draws flat).
    const files = await mapFiles(a);
    const textures = ['stone-albedo', 'timber-albedo', 'stone-normal', 'timber-normal'].map((n) => [n.endsWith('albedo') ? 'albedo' : 'normal', n] as const);
    expect(Object.keys(files).sort()).toEqual(textures.map(([map, n]) => `${map}:${tex(n)}`).sort());
    for (const [map, n] of textures) expect(files[`${map}:${tex(n)}`]!.bytes.equals(Buffer.from(stored.get(n)!)), n).toBe(true);
    const problems = (await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: { code: string; message: string }[] };
    // One line for the image (the backend's voxel set check, by material and texture); the start adds none of its own.
    const naming = problems.problems.filter((p) => p.message.includes(`"${oldId}"`));
    expect(naming.map((p) => p.code)).toEqual(['voxel_texture_not_ktx2']);
    expect(naming[0]!.message).toContain('is a PNG image, not a KTX2');
    expect(problems.problems.filter((p) => p.code === 'voxel_map_flat')).toEqual([]);
    const stop = await api(`${tb.authUrl}/api/v1/projects/${PID}/play/${a.playSessionId}/stop`, { body: {}, token: tb.authToken });
    expect(stop.status, JSON.stringify(stop.json)).toBe(200);
    await editor.waitUntil(() => tb.backend._test.plays.activeFor(PID) === undefined);
  }, 120_000);

  it('a voxel world a running Play reads is neither renamed nor deleted until the Play stops', async () => {
    const voxelOp = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
      const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'play-start-test' }, args }, token: tb.adminToken, origin: null });
      return { status: r.status, json: r.json as Record<string, unknown> };
    };
    const code = (r: { json: Record<string, unknown> }): string | undefined => (r.json['error'] as { code?: string } | undefined)?.code;
    const worldDir = (world: string): string => join(tb.root, 'data', 'projects', PID, 'voxels', world);
    const started = await api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken });
    expect(started.status, JSON.stringify(started.json)).toBe(200);
    const play = (started.json as { playSessionId: string }).playSessionId;

    const renamed = await voxelOp('renameVoxelWorld', { world: 'ground', to: 'meadow' });
    expect([renamed.status, code(renamed)], JSON.stringify(renamed.json)).toEqual([409, 'world_in_play']);
    expect((renamed.json['error'] as { message: string }).message).toContain(play);
    expect([existsSync(worldDir('ground')), existsSync(worldDir('meadow'))]).toEqual([true, false]);
    // No object names it any more, but the Play started with it: still the Play's.
    await mustCommand(route, 'deleteEntity', { entityId: groundId });
    const deleted = await voxelOp('deleteVoxelWorld', { world: 'ground' });
    expect([deleted.status, code(deleted)], JSON.stringify(deleted.json)).toEqual([409, 'world_in_play']);
    expect(existsSync(worldDir('ground'))).toBe(true);

    const stop = await api(`${tb.authUrl}/api/v1/projects/${PID}/play/${play}/stop`, { body: {}, token: tb.authToken });
    expect(stop.status, JSON.stringify(stop.json)).toBe(200);
    await editor.waitUntil(() => tb.backend._test.plays.activeFor(PID) === undefined);
    const after = await voxelOp('renameVoxelWorld', { world: 'ground', to: 'meadow' });
    expect(after.status, JSON.stringify(after.json)).toBe(200);
    expect([existsSync(worldDir('ground')), existsSync(worldDir('meadow'))]).toEqual([false, true]);
  }, 60_000);
});
