/**
 * The `retired_format` rule holds for prefabs (format entry H1: no command
 * creates or edits a retired format), over HTTP against a real backend, on a
 * copy of tests/fixtures/retired-systems/ given one prefab file
 * written by hand before it opens, as the engine wrote prefabs before the
 * voxel world: a box part with a block footprint and a child part with
 * generated architecture. The fixture itself is not changed.
 *
 * A prefab made from an object holding a retired component, a copy placed
 * from the stored prefab, a paste carrying one and a pack's command making
 * one are refused; the stored prefab is kept as stored, listed in Problems
 * (source `retired-systems`) like a scene's objects, can still be renamed or
 * deleted, and an export ships none of its retired parts.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testTempBase } from '@thirdlight/backend/testing';
import { createAssetInspector } from '../../../packages/backend/src/asset-inspector';
import { createPackInstaller, type Pack } from '../../../packages/backend/src/packs';
import { api, exportContentOf, mkSessionId, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { sendCommand, type CommandRoute } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const FIXTURE = join(REPO, 'tests', 'fixtures', 'retired-systems');
const PID = 'retired-0001';
type Json = Record<string, any>;

/** A prefab as the engine stored one before the voxel world: a hut with its footprint, and walls generated on it. */
const OLD_PREFAB: Json = {
  prefabId: 'old-hut',
  displayName: 'Old hut',
  createdRevision: 1,
  entityCount: 2,
  depth: 2,
  entities: [
    { localId: 'box-0001', name: 'Hut', components: { transform: { position: [0, 0.5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, box: { size: [1, 1, 1], material: { color: '#b0b0b0' } }, blockFootprint: { set: { marked: true } } } },
    {
      localId: 'group-0002',
      name: 'Walls',
      parentLocalId: 'box-0001',
      components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, architecture: { elements: [{ id: 'wall', kind: 'sweep', path: { points: [[0, 0, 0], [6, 0, 0]] }, profile: 'wall' }], profiles: { wall: { points: [[0, 0], [0, 3]], slots: ['lower_wall'] } } } },
    },
  ],
};

describe('prefabs and the retired formats (real backend, a copy of the fixture with a stored prefab)', () => {
  let tb: TestBackend;
  let exportRoot: string;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const content = (): Json => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.content as unknown as Json;
  };
  const route: CommandRoute = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Json };
  const send = (op: string, args: Json): Promise<Json> => sendCommand(route, op, args, { clientId: 'retired-prefabs' }) as Promise<Json>;
  const prefab = (id: string): Json | undefined => ((content()['prefabs'] ?? []) as Json[]).find((p) => p['prefabId'] === id);
  const retiredLines = async (): Promise<string[]> =>
    ((await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: { source: string; code: string; message: string }[] }).problems
      .filter((p) => p.code === 'retired_systems' && p.source === 'retired-systems')
      .map((p) => p.message);

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-retired-prefab-export-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
    cpSync(FIXTURE, dir(), { recursive: true });
    // A prefab is its own resource file in the game folder.
    mkdirSync(join(dir(), 'assets', 'prefabs'), { recursive: true });
    writeFileSync(join(dir(), 'assets', 'prefabs', 'old-hut.prefab.json'), `${JSON.stringify({ tlresource: 1, kind: 'prefab', id: 'old-hut', data: OLD_PREFAB }, null, 2)}\n`);
    const r = await api(`${tb.authUrl}/api/v1/sessions`, { body: { projectId: PID, sessionId: mkSessionId(), clientInfo: { kind: 'browser', label: 'retired-prefabs' } }, token: tb.adminToken });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  }, 60_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('keeps a stored prefab holding retired parts as stored and lists it in Problems', async () => {
    const kept = prefab('old-hut')!;
    expect(kept['entities'][0]['components']['blockFootprint']).toEqual({ set: { marked: true } });
    expect(kept['entities'][1]['components']['architecture']).toEqual(OLD_PREFAB['entities'][1]['components']['architecture']);
    const lines = await retiredLines();
    expect(lines.find((l) => l.includes('prefab "old-hut"') && l.startsWith('Block footprints'))).toMatch(/\(prefab "old-hut", 1 part\).*box-0001$/);
    expect(lines.find((l) => l.includes('prefab "old-hut"') && l.startsWith('Generated architecture'))).toMatch(/\(prefab "old-hut", 1 part\).*group-0002$/);
  });

  it('refuses a prefab made from an object holding a retired component, a copy placed from one, a paste and an update carrying one', async () => {
    const scene = JSON.parse(readFileSync(join(dir(), 'scenes', 'scene-main.json'), 'utf8')) as Json;
    const byName = (name: string): Json => (scene['scene']['entities'] as Json[]).find((e) => e['name'] === name)!;
    const hut = byName('Hut');
    const walls = byName('Walls');
    const refused: [string, Json][] = [
      ['createPrefab', { prefabId: 'new-hut', displayName: 'Hut', sourceEntityId: hut['id'] }],
      ['createPrefab', { prefabId: 'new-walls', displayName: 'Walls', sourceEntityId: walls['id'] }],
      ['instantiatePrefab', { prefabId: 'old-hut', sceneId: 'scene-main' }],
      ['createPrefabVariant', { prefabId: 'hut-variant', basePrefabId: 'old-hut', displayName: 'Variant' }],
      ['pasteEntities', { sceneId: 'scene-main', entities: [{ id: 'box-0901', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, box: { size: [1, 1, 1], material: { color: '#ffffff' } }, blockFootprint: { set: { marked: true } } } }] }],
    ];
    for (const [op, args] of refused) {
      const r = await send(op, args);
      expect(r['ok'], `${op}: ${JSON.stringify(r).slice(0, 400)}`).toBe(false);
      expect(r['error']['code'], `${op}: ${JSON.stringify(r['error']).slice(0, 300)}`).toBe('retired_format');
      expect(r['error']['message']).toContain('features/voxel/index');
    }
    expect(prefab('new-hut')).toBeUndefined();
    expect(prefab('new-walls')).toBeUndefined();
    // A prefab of a plain box is made; re-capturing it from the hut would put the footprint in it: refused.
    expect((await send('createEntity', { sceneId: 'scene-main', kind: 'box', name: 'Plain box' }))['ok']).toBe(true);
    const plainId = ((tb.backend._test.service.readCapturedV3(PID) as unknown as { read: Json }).read['scenes'] as Json[]).find((s) => s['sceneId'] === 'scene-main')!['entities'].find((e: Json) => e['name'] === 'Plain box')['id'];
    const plain = await send('createPrefab', { prefabId: 'plain-box', displayName: 'Plain', sourceEntityId: plainId });
    expect(plain['ok'], JSON.stringify(plain).slice(0, 400)).toBe(true);
    const u = await send('updatePrefab', { prefabId: 'plain-box', fromEntity: hut['id'] });
    expect(u['ok'] === false ? u['error']['code'] : 'ok').toBe('retired_format');
    expect(JSON.stringify(prefab('plain-box'))).not.toContain('blockFootprint');
    // The stored one can still be renamed (its retired parts unchanged) and is kept as it was.
    const renamed = await send('updatePrefab', { prefabId: 'old-hut', displayName: 'Old hut renamed' });
    expect(renamed['ok'], JSON.stringify(renamed).slice(0, 400)).toBe(true);
    expect(prefab('old-hut')!['entities'][0]['components']['blockFootprint']).toEqual({ set: { marked: true } });
  });

  it("a pack's command that would make a prefab holding one is left out and listed", async () => {
    const service = tb.backend._test.service;
    const scene = JSON.parse(readFileSync(join(dir(), 'scenes', 'scene-main.json'), 'utf8')) as Json;
    const hut = (scene['scene']['entities'] as Json[]).find((e) => e['name'] === 'Hut')!;
    const installer = createPackInstaller({ service, inspector: createAssetInspector(), engineRoot: REPO, now: () => Date.now() });
    const pack: Pack = { format: 1, packId: 'old-prefabs', name: 'Old prefabs', description: 'A prefab made from a prop with its footprint', folder: 'old-prefabs', assets: [], commands: [{ op: 'createPrefab', args: { prefabId: 'pack-hut', displayName: 'Hut', sourceEntityId: hut['id'] } }] };
    const r = await installer.install(PID, pack, new Map(), { kind: 'admin', clientId: 'retired-prefabs' });
    expect(r.ok, r.ok ? '' : r.message).toBe(true);
    if (!r.ok) return;
    expect(r.skipped).toEqual([{ op: 'createPrefab', id: 'createPrefab' }]);
    expect(prefab('pack-hut')).toBeUndefined();
  });

  it('an export ships the stored prefab without its retired parts', async () => {
    const r = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const out = join(exportRoot, String((r.json as Json)['outputDir']));
    const shipped = ((exportContentOf(out) as unknown as Json)['prefabs'] as Json[]).find((p) => p['prefabId'] === 'old-hut')!;
    expect(shipped['entities'].map((e: Json) => e['localId'])).toEqual(['box-0001', 'group-0002']);
    const text = JSON.stringify(shipped);
    for (const word of ['blockFootprint', 'architecture', 'lower_wall']) expect(text.includes(word), word).toBe(false);
    // The project keeps it as stored.
    expect(prefab('old-hut')!['entities'][1]['components']['architecture']).toEqual(OLD_PREFAB['entities'][1]['components']['architecture']);
  }, 120_000);
});
