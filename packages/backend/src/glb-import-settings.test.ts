/**
 * A model file's own import settings (`extras.thirdlight.import`) over HTTP, on a project in the data root:
 *
 * - `importAssets` gives a new model's record the file's LOD settings and binds its materials to a shared foliage
 *   material, made once for every file that asks for the same wind distance; undo takes the models back;
 * - a `publishAsset` create does the same, and what the request says itself goes first;
 * - a re-import leaves the record's settings as they are;
 * - settings that are not valid are left out and reported, and the file still comes in.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { glbBytes, readGlb } from '@thirdlight/shared';

import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const GLB = new Uint8Array(readFileSync(join(resolve(import.meta.dirname, '..', '..', '..'), 'fixtures', 'm2', 'assets', 'tiny-v1.glb')));
const PID = 'demo-0001';

type Row = { assetId: string; lod?: unknown; materials?: Record<string, string>; currentVersion: number };

/** The fixture with a named material and these import settings (`mark`: other bytes, the same model). */
function model(settings: unknown, mark = ''): Uint8Array {
  const parts = readGlb(GLB);
  if (typeof parts === 'string') throw new Error(parts);
  const materials = (parts.json['materials'] as Record<string, unknown>[] | undefined) ?? [{}];
  const json = {
    ...parts.json,
    materials: materials.map((m, i) => ({ ...m, name: i === 0 ? 'leaves' : `m${i}` })),
    extras: { mark, ...(settings === undefined ? {} : { thirdlight: { import: settings } }) },
  };
  return glbBytes(JSON.stringify(json), parts.bin);
}

const TREE = { version: 1, lod: { screenSizes: [0.5, 0.25], cullSize: 0.01 }, materials: { leaves: { shader: 'foliage', windDistance: 40 } } };

describe('import settings a model file brings', () => {
  let tb: TestBackend;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const put = (rel: string, bytes: Uint8Array): void => {
    mkdirSync(join(dir(), ...rel.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(dir(), ...rel.split('/')), bytes);
  };
  const read = () => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read as unknown as { revision: number; content: { assets: Row[]; materials?: { materialId: string; shader: string; params: Record<string, unknown> }[] } };
  };
  const row = (id: string): Row | undefined => read().content.assets.find((a) => a.assetId === id);
  const foliage = () => (read().content.materials ?? []).filter((m) => m.shader === 'foliage');
  const command = (op: string, args: Record<string, unknown>) =>
    api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: read().revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'settings-test' }, args }, token: tb.adminToken, origin: null });

  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('gives a folder import its LOD settings and one shared foliage material', async () => {
    put('assets/trees/oak.glb', model(TREE, 'oak'));
    put('assets/trees/elm.glb', model(TREE, 'elm'));
    put('assets/trees/plain.glb', model(undefined, 'plain'));
    const r = await command('importAssets', { folder: 'assets/trees' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(foliage()).toMatchObject([{ materialId: 'foliage-wind-40', params: { windDistance: 40 } }]);
    for (const id of ['oak', 'elm']) expect(row(id)).toMatchObject({ lod: TREE.lod, materials: { leaves: 'foliage-wind-40' } });
    expect(row('plain')).not.toHaveProperty('lod');
    expect(row('plain')).not.toHaveProperty('materials');
    expect((r.json as { revision: number }).revision).toBe(read().revision);

    expect((await command('undo', {})).status).toBe(200);
    expect(row('oak')).toBeUndefined();
    expect(foliage()).toHaveLength(1);
    // The material is there already: it is used as it is.
    expect((await command('importAssets', { folder: 'assets/trees' })).status).toBe(200);
    expect(foliage()).toHaveLength(1);
    expect(row('oak')).toMatchObject({ materials: { leaves: 'foliage-wind-40' } });
  });

  it('leaves the record as it is when a changed file comes in again', async () => {
    expect((await command('setAssetOptions', { assetId: 'oak', lod: { screenSizes: [0.3] }, materials: null })).status).toBe(200);
    put('assets/trees/oak.glb', model(TREE, 'oak, changed'));
    const again = await command('importAssets', { folder: 'assets/trees' });
    expect(JSON.stringify(again.json)).toContain('"reimported"');
    expect(row('oak')).toMatchObject({ currentVersion: 2, lod: { screenSizes: [0.3] } });
    expect(row('oak')).not.toHaveProperty('materials');
  });

  it('reads them on a single publish too, after what the request says', async () => {
    const bytes = model({ ...TREE, materials: { leaves: { shader: 'foliage', windDistance: 25 } } }, 'fern');
    put('assets/plants/fern.glb', bytes);
    const seen = tb.backend._test.service.inspectProjectFile(PID, 'assets/plants/fern.glb', { kind: 'model' });
    if (!seen.ok) throw new Error(seen.error.code);
    const p = seen.proposal as unknown as { importRecipe: unknown; metrics: unknown };
    const args = {
      mode: 'create', kind: 'model', sourcePath: 'assets/plants/fern.glb', sourceDigest: createHash('sha256').update(bytes).digest('hex'), sourceByteLength: bytes.length,
      importRecipe: p.importRecipe, metrics: p.metrics, importedAt: '2026-01-01T00:00:00Z',
    };
    const r = await command('publishAsset', { ...args, assetId: 'fern', lod: { screenSizes: [0.2] } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(row('fern')).toMatchObject({ lod: { screenSizes: [0.2] }, materials: { leaves: 'foliage-wind-25' } });
    // Only a new model takes them from a request.
    const again = await command('publishAsset', { ...args, mode: 'reimport', assetId: 'fern', lod: { screenSizes: [0.1] } });
    expect(again.status).toBe(400);
  });

  it('leaves out what is not valid, says so, and still imports the file', async () => {
    put('assets/odd/a.glb', model({ version: 1, lod: { screenSizes: [0.1, 0.5] }, materials: { nothing: { shader: 'foliage', windDistance: 40 }, leaves: { shader: 'foliage', windDistance: -1 } } }, 'a'));
    put('assets/odd/b.glb', model({ version: 99 }, 'b'));
    const r = await command('importAssets', { folder: 'assets/odd' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const said = (r.json as { folderImport: { settingsIgnored: { path: string; settings: string[] }[] } }).folderImport.settingsIgnored;
    expect(said.map((s) => [s.path, s.settings.length])).toEqual([['assets/odd/a.glb', 3], ['assets/odd/b.glb', 1]]);
    expect(row('a')).not.toHaveProperty('lod');
    expect(row('a')).not.toHaveProperty('materials');
  });
});
