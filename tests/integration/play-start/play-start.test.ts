/**
 * A Play start does not wait for texture arrays to be encoded, and says where it is while it is under way (a real
 * backend over HTTP, a fake editor on its socket, textures imported from PNG files on disk, the backend's own encoder).
 *
 * A voxel material's surface sets ship as one map file a texture (made once by the backend, never joined). A Play never
 * waits for one to be encoded: a file still to be made is left out (its layers draw flat), the answer counts the maps
 * with one missing (`textureStandIns`), the files go on being made, and a later Play ships them. An export always waits
 * for them.
 */
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readKtx2Layout, type MaterialVoxel } from '@thirdlight/project-model';

import { FakeEditor } from '../../../packages/backend/src/test-editor';
import { mustCommand } from '../../support/commands';
import { api, establish, mkRequestId, mkSessionId, playContentOf, startBackend, upgrade, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { playStartStage, PLAY_START_STAGES } from '../../../packages/backend/src/play-start-progress';
import { placeholderPng, placeholderSet } from '../../../tools/voxel-bench/texture-sets';

const PID = 'demo-0001';
/** The generated sets' side. */
const SIDE = 512;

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
  const mapFiles = async (start: { playSessionId: string; playContent: { path: string } }): Promise<Record<string, { id: string; width: number }>> => {
    const content = playContentOf(tb, start.playSessionId) as unknown as { voxelMaterialMaps?: Array<{ map: string; texture: string; id: string; width: number }>; dependencies?: Array<{ assetId: string; path: string; mipParts?: Array<{ path: string }> }> };
    const out: Record<string, { id: string; width: number }> = {};
    for (const r of content.voxelMaterialMaps ?? []) {
      const row = (content.dependencies ?? []).find((e) => e.assetId === r.id);
      expect(row, r.id).toBeDefined();
      // The file as served from the play's content, parts joined: one image of the listed width.
      const paths = row!.mipParts !== undefined ? row!.mipParts.map((p) => p.path) : [row!.path];
      const bytes = Buffer.concat(await Promise.all(paths.map(async (p) => Buffer.from(await (await fetch(`${tb.prevUrl}${start.playContent.path}${p}`)).arrayBuffer()))));
      const layout = readKtx2Layout(new Uint8Array(bytes));
      expect(layout.ok && [layout.layout.width, layout.layout.layers], r.id).toEqual([r.width, 0]);
      out[`${r.map}:${r.texture}`] = { id: r.id, width: r.width };
    }
    return out;
  };

  it('names the stage being prepared from the stages ended so far, the closure\'s inside its own', () => {
    expect(playStartStage({}, {})).toBe('session');
    expect(playStartStage({ session: 1, request: 0 }, {})).toBe('check');
    const toClosure = Object.fromEntries(PLAY_START_STAGES.slice(0, PLAY_START_STAGES.indexOf('closure')).map((s) => [s, 1]));
    expect(playStartStage(toClosure, {})).toBe('closure.view');
    expect(playStartStage(toClosure, { view: 3, behaviors: 2 })).toBe('closure.assets');
    expect(playStartStage({ ...toClosure, closure: 9 }, { view: 3 })).toBe('publish');
    expect(playStartStage(Object.fromEntries(PLAY_START_STAGES.map((s) => [s, 1])), {})).toBe('answer');
  });

  it('a Play waits for no map encode: the files left out and counted, made meanwhile, shipped by the next Play; swapped sets ship the same files; progress reads the start under way', async () => {
    const dir = join(tb.root, 'data', 'projects', PID, 'assets', 'voxel-textures');
    mkdirSync(dir, { recursive: true });
    for (const set of ['stone', 'timber'] as const) {
      const maps = placeholderSet(set, SIDE);
      for (const map of ['albedo', 'normal'] as const) {
        const file = join(dir, `${set}-${map}.png`);
        writeFileSync(file, placeholderPng(maps[map], SIDE));
        utimesSync(file, (Date.now() - 60_000) / 1000, (Date.now() - 60_000) / 1000);
      }
    }
    await mustCommand(route, 'importAssets', { folder: 'assets/voxel-textures' });
    const assets = (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'queryAssets', projectId: PID, args: { limit: 100 } }, token: tb.adminToken, origin: null })).json as { assets: Array<{ assetId: string; sourcePath?: string }> };
    const tex = (name: string): string => assets.assets.find((a) => a.sourcePath === `assets/voxel-textures/${name}.png`)!.assetId;
    const voxel: MaterialVoxel = { id: 14, use: 'terrain', surfaces: { wall: { albedo: tex('stone-albedo'), normal: tex('stone-normal') }, floor: { albedo: tex('timber-albedo'), normal: tex('timber-normal') } } };
    // The encodes a binding starts in the background held back until the first Play answered: that Play finds no file made.
    // (The import's own check, which names no set, has run first: a check due then would see the binding.)
    await vi.waitFor(() => expect(tb.backend._test.voxelMapPrefetch.stats.checks).toBeGreaterThan(0));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mustCommand(route, 'setMaterial', { material: { materialId: 'clay', name: 'Clay', shader: 'standard', params: { color: '#a0603a' }, textures: {}, voxel } });
    // A voxel world in the scene: its materials' surfaces are what the build assembles arrays for.
    const made = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'createVoxelWorld', projectId: PID, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'play-start-test' }, args: { world: 'ground' } }, token: tb.adminToken, origin: null });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    groundId = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'group', parentId: null, name: 'Ground', components: { voxelWorld: { world: 'ground' } } }))['createdId']);

    expect(await progress()).toEqual({ ok: true, starting: false });
    const sid = mkSessionId();
    const est = await establish(tb, sid);
    const ws = await upgrade(tb, sid, est.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    editor = new FakeEditor(ws);

    // Progress read while the first start is under way: every reading a known stage, in the start's order.
    const order = [...PLAY_START_STAGES.flatMap((s) => (s === 'closure' ? ['closure.view', 'closure.behaviors', 'closure.assets', 'closure.scenes', 'closure.rigs', 'closure.manifest', 'closure'] : [s])), 'answer'];
    const seen: string[] = [];
    let answered = false;
    const first = api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken }).finally(() => (answered = true));
    while (!answered) {
      const p = await progress();
      if (p['starting'] === true) {
        expect(order, String(p['stage'])).toContain(p['stage']);
        expect(typeof p['what']).toBe('string');
        seen.push(String(p['stage']));
      }
    }
    // A route that never answered a start under way would skip every check above.
    expect(seen.length, 'no progress reading named a stage while the start ran').toBeGreaterThan(0);
    for (let i = 1; i < seen.length; i++) expect(order.indexOf(seen[i]!), seen.join(' → ')).toBeGreaterThanOrEqual(order.indexOf(seen[i - 1]!));
    const one = await first;
    vi.advanceTimersByTime(25);
    vi.useRealTimers();
    expect(one.status, JSON.stringify(one.json)).toBe(200);
    const a = one.json as { playSessionId: string; textureStandIns?: number; playContent: { path: string } };
    // Both maps' files were still to be encoded: the Play did not wait, it lists none and counts the two maps.
    expect(a.textureStandIns).toBe(2);
    expect(await mapFiles(a)).toEqual({});
    expect(await progress()).toEqual({ ok: true, starting: false });

    // The files themselves, made meanwhile: the route answers each (waiting for the one being made).
    const textures = ['stone-albedo', 'timber-albedo', 'stone-normal', 'timber-normal'].map((n) => [n.endsWith('albedo') ? 'albedo' : 'normal', tex(n)] as const);
    for (const [map, texture] of textures) {
      const r = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/textures/voxel-map`, { method: 'POST', headers: { authorization: `Bearer ${tb.authToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ texture, map }) });
      expect(r.status, texture).toBe(200);
      expect(JSON.parse(r.headers.get('x-thirdlight-map') ?? '{}'), texture).toMatchObject({ width: SIDE, height: SIDE });
      await r.arrayBuffer();
    }
    const stop = await api(`${tb.authUrl}/api/v1/projects/${PID}/play/${a.playSessionId}/stop`, { body: {}, token: tb.authToken });
    expect(stop.status, JSON.stringify(stop.json)).toBe(200);
    await editor.waitUntil(() => tb.backend._test.plays.activeFor(PID) === undefined);

    const two = await api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken });
    expect(two.status, JSON.stringify(two.json)).toBe(200);
    const b = two.json as { playSessionId: string; textureStandIns?: number; playContent: { path: string } };
    expect(b.textureStandIns).toBeUndefined();
    const files = await mapFiles(b);
    expect(Object.keys(files).sort()).toEqual(textures.map(([map, texture]) => `${map}:${texture}`).sort());
    expect(Object.values(files).every((f) => f.width === SIDE)).toBe(true);
    const stopTwo = await api(`${tb.authUrl}/api/v1/projects/${PID}/play/${b.playSessionId}/stop`, { body: {}, token: tb.authToken });
    expect(stopTwo.status, JSON.stringify(stopTwo.json)).toBe(200);
    await editor.waitUntil(() => tb.backend._test.plays.activeFor(PID) === undefined);

    // The floor's and the wall's sets swapped: the same textures, so the same files ship and nothing is encoded.
    const encoded = tb.backend._test.textureSlots.voxelMapStats!.encoded;
    const swapped: MaterialVoxel = { ...voxel, surfaces: { wall: voxel.surfaces!.floor!, floor: voxel.surfaces!.wall! } };
    await mustCommand(route, 'setMaterial', { material: { materialId: 'clay', name: 'Clay', shader: 'standard', params: { color: '#a0603a' }, textures: {}, voxel: swapped } });
    const three = await api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken });
    expect(three.status, JSON.stringify(three.json)).toBe(200);
    const c = three.json as { playSessionId: string; textureStandIns?: number; playContent: { path: string } };
    expect(c.textureStandIns).toBeUndefined();
    expect(await mapFiles(c)).toEqual(files);
    expect(tb.backend._test.textureSlots.voxelMapStats!.encoded).toBe(encoded);
    const stopThree = await api(`${tb.authUrl}/api/v1/projects/${PID}/play/${c.playSessionId}/stop`, { body: {}, token: tb.authToken });
    expect(stopThree.status, JSON.stringify(stopThree.json)).toBe(200);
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
