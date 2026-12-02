/**
 * A Play start does not wait for texture arrays to be encoded, and says where it is while it is under way (a real
 * backend over HTTP, a fake editor on its socket, textures imported from PNG files on disk, the backend's own encoder).
 *
 * A voxel material's surface sets make the build assemble one texture array a map. The first Play after the textures
 * arrive ships each array that still has to be encoded as its preview (`SLOT_PREVIEW_SIDE` wide) and answers how many
 * (`textureStandIns`); the arrays themselves go on being made, and the next Play ships them whole. An export always
 * waits for them (the voxel-world test's export reads the arrays at their full size).
 */
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readKtx2Layout, voxelSurfaceTextures, type MaterialVoxel } from '@thirdlight/project-model';

import { FakeEditor } from '../../../packages/backend/src/test-editor';
import { api, establish, mkRequestId, mkSessionId, playContentOf, startBackend, upgrade, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { playStartStage, PLAY_START_STAGES } from '../../../packages/backend/src/play-start-progress';
import { placeholderPng, placeholderSet } from '../../../tools/voxel-bench/texture-sets';

const PID = 'demo-0001';
/** Wider than the preview's side, so a preview and the array itself differ in width. */
const SIDE = 512;

describe('Play start: texture arrays and progress', () => {
  let tb: TestBackend;
  beforeAll(async () => {
    tb = await startBackend({ timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 300 } });
  });
  afterAll(async () => {
    await tb.teardown();
  });
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'play-start-test' }, args }, token: tb.adminToken, origin: null });
    expect(r.status, `${op}: ${JSON.stringify(r.json)}`).toBe(200);
    return r.json as Record<string, unknown>;
  };
  const progress = async (): Promise<Record<string, unknown>> => {
    const r = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/play/progress`, { headers: { authorization: `Bearer ${tb.authToken}` } });
    expect(r.status).toBe(200);
    return (await r.json()) as Record<string, unknown>;
  };
  /** The widths of the arrays the play's content names for its voxel surfaces, by map (read from the preview origin, parts joined). */
  const arrayWidths = async (start: { playSessionId: string; playContent: { path: string } }): Promise<Record<string, number>> => {
    const content = playContentOf(tb, start.playSessionId) as unknown as { voxelTextures?: Record<string, string>; dependencies?: Array<{ assetId: string; path: string; mipParts?: Array<{ path: string }> }> };
    const out: Record<string, number> = {};
    for (const [map, id] of Object.entries(content.voxelTextures ?? {})) {
      const row = (content.dependencies ?? []).find((r) => r.assetId === id);
      expect(row, map).toBeDefined();
      const paths = row!.mipParts !== undefined ? row!.mipParts.map((p) => p.path) : [row!.path];
      const bytes = Buffer.concat(await Promise.all(paths.map(async (p) => Buffer.from(await (await fetch(`${tb.prevUrl}${start.playContent.path}${p}`)).arrayBuffer()))));
      const layout = readKtx2Layout(new Uint8Array(bytes));
      out[map] = layout.ok ? layout.layout.width : 0;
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

  it('the first Play draws previews of arrays still being made and answers how many; the next Play has the arrays; progress reads the start under way', async () => {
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
    await command('importAssets', { folder: 'assets/voxel-textures' });
    const assets = (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'queryAssets', projectId: PID, args: { limit: 100 } }, token: tb.adminToken, origin: null })).json as { assets: Array<{ assetId: string; sourcePath?: string }> };
    const tex = (name: string): string => assets.assets.find((a) => a.sourcePath === `assets/voxel-textures/${name}.png`)!.assetId;
    const voxel: MaterialVoxel = { id: 14, use: 'terrain', surfaces: { wall: { albedo: tex('stone-albedo'), normal: tex('stone-normal') }, floor: { albedo: tex('timber-albedo'), normal: tex('timber-normal') } } };
    await command('setMaterial', { material: { materialId: 'clay', name: 'Clay', shader: 'standard', params: { color: '#a0603a' }, textures: {}, voxel } });
    // A voxel world in the scene: its materials' surfaces are what the build assembles arrays for.
    const made = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'createVoxelWorld', projectId: PID, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'play-start-test' }, args: { world: 'ground' } }, token: tb.adminToken, origin: null });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    await command('createEntity', { sceneId: 'scene-main', kind: 'group', parentId: null, name: 'Ground', components: { voxelWorld: { world: 'ground' } } });

    expect(await progress()).toEqual({ ok: true, starting: false });
    const sid = mkSessionId();
    const est = await establish(tb, sid);
    const ws = await upgrade(tb, sid, est.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    const editor = new FakeEditor(ws);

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
    for (let i = 1; i < seen.length; i++) expect(order.indexOf(seen[i]!), seen.join(' → ')).toBeGreaterThanOrEqual(order.indexOf(seen[i - 1]!));
    const one = await first;
    expect(one.status, JSON.stringify(one.json)).toBe(200);
    const a = one.json as { playSessionId: string; textureStandIns?: number; playContent: { path: string } };
    // Both maps' arrays were still to be encoded: both ship as previews.
    expect(a.textureStandIns).toBe(2);
    expect(await arrayWidths(a)).toEqual({ albedo: 256, normal: 256 });
    expect(await progress()).toEqual({ ok: true, starting: false });

    // The arrays themselves, made meanwhile: the slots route answers each whole (waiting for the one being made).
    const sets = voxelSurfaceTextures([{ shader: 'standard', voxel }])!;
    for (const map of ['albedo', 'normal'] as const) {
      const set = sets.sets[map]!;
      const r = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/textures/slots`, { method: 'POST', headers: { authorization: `Bearer ${tb.authToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ layers: set.layers, mode: set.mode, ...(set.height === true ? { height: true } : {}) }) });
      expect(r.status, map).toBe(200);
      await r.arrayBuffer();
    }
    const stop = await api(`${tb.authUrl}/api/v1/projects/${PID}/play/${a.playSessionId}/stop`, { body: {}, token: tb.authToken });
    expect(stop.status, JSON.stringify(stop.json)).toBe(200);
    await editor.waitUntil(() => tb.backend._test.plays.activeFor(PID) === undefined);

    const two = await api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken });
    expect(two.status, JSON.stringify(two.json)).toBe(200);
    const b = two.json as { playSessionId: string; textureStandIns?: number; playContent: { path: string } };
    expect(b.textureStandIns).toBeUndefined();
    expect(await arrayWidths(b)).toEqual({ albedo: SIDE, normal: SIDE });
  }, 120_000);
});
