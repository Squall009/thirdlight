/**
 * Two asset ids folded onto one texture file, at the HTTP boundary (a
 * project in the data root, files changed outside the editor the way a
 * re-bake script did): a second texture's bytes written over the first's
 * file and its own file removed.
 *
 * - the file check imports the first again and lists the second as missing;
 *   Problems says the missing one's bytes are the other's file (two ids on
 *   one file), and both ids stay while the project is open;
 * - with the second's sidecar gone too and the project opened again, the
 *   open is not refused over the material that names it: the material is
 *   read without that texture, and Problems names the material, the slot,
 *   the id and the asset that has its bytes.
 */
import { readFileSync, unlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encodeRgbaPng } from './image-thumbnail';
import { encodeKtx2 } from './texture-encode';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const PID = 'demo-0001';

async function ktx2(rgba: [number, number, number, number]): Promise<Uint8Array> {
  const r = await encodeKtx2(encodeRgbaPng(new Uint8Array(16 * 16 * 4).map((_, i) => rgba[i % 4]!), 16, 16), 'color');
  if (!r.ok) throw new Error(r.message);
  return r.ktx2;
}

describe('two ids folded onto one texture file', () => {
  let tb: TestBackend;
  const game = (...rel: string[]): string => join(tb.root, 'data', 'projects', PID, ...rel);
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'folded-ids-test' }, args }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    return r.json as Record<string, unknown>;
  };
  const problems = async (): Promise<{ code: string; message: string }[]> =>
    ((await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: { code: string; message: string }[] }).problems;
  const assets = (): { assetId: string; displayName: string }[] =>
    (tb.backend._test.service.query({ op: 'queryAssets', projectId: PID, args: { limit: 50, offset: 0 } }) as unknown as { assets: { assetId: string; displayName: string }[] }).assets;

  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb?.teardown();
  });

  it('is reported by the file check, and an open over the dangling texture opens with a Problems row', async () => {
    mkdirSync(game('assets', 'tex'), { recursive: true });
    const red = await ktx2([220, 40, 40, 255]);
    const blue = await ktx2([40, 60, 220, 255]);
    writeFileSync(game('assets', 'tex', 'rug.ktx2'), red);
    writeFileSync(game('assets', 'tex', 'rug-2.ktx2'), blue);
    await command('importAssets', { folder: 'assets/tex' });
    const ids = Object.fromEntries(assets().map((a) => [a.displayName, a.assetId]));
    const [rug, rug2] = [ids['rug']!, ids['rug-2']!];
    expect(rug).toBeDefined();
    expect(rug2).toBeDefined();
    await command('setMaterial', { material: { materialId: 'mat-rug', name: 'Rug', shader: 'standard', params: {}, textures: { map: rug2 } } });
    const box = await command('createEntity', { sceneId: 'scene-main', kind: 'box', name: 'Rug' });
    await command('setComponent', { entityId: box['createdId'], component: 'materials', value: { '*': 'mat-rug' } });

    // Outside the editor: the second texture's bytes over the first's file, its own file removed.
    writeFileSync(game('assets', 'tex', 'rug.ktx2'), blue);
    unlinkSync(game('assets', 'tex', 'rug-2.ktx2'));
    const check = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/files/check`, { body: {}, token: tb.adminToken, origin: null });
    expect(check.status, JSON.stringify(check.json)).toBe(200);
    expect((check.json as { check: { reimported: { assetId: string }[] } }).check.reimported.map((r) => r.assetId)).toEqual([rug]);
    const missing = ((await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { missingFiles: { files: { assetId: string; sameBytesAs?: { assetId: string; path: string } }[] } }).missingFiles.files;
    expect(missing).toEqual([expect.objectContaining({ assetId: rug2, sameBytesAs: { assetId: rug, path: 'assets/tex/rug.ktx2' } })]);
    const folded = (await problems()).filter((p) => p.code === 'asset_ids_share_file');
    expect(folded.map((p) => p.message)).toEqual([expect.stringContaining(`"${rug2}" (assets/tex/rug-2.ktx2, used by scene scene-main, material mat-rug) is "${rug}" (assets/tex/rug.ktx2)`)]);
    // Both ids are still the project's while it is open.
    expect(assets().map((a) => a.assetId).sort()).toEqual([rug, rug2].sort());

    // Released, the second's sidecar removed too: the next open finds the material naming an id no asset has.
    expect(tb.backend._test.service.releaseWorkspace(PID).ok).toBe(true);
    unlinkSync(game('assets', 'tex', 'rug-2.ktx2.tlasset'));
    const materialFile = readFileSync(game('assets', 'materials', 'mat-rug.material.json'), 'utf8');
    const again = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'createEntity', projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'folded-ids-test' }, args: { sceneId: 'scene-main', kind: 'box', name: 'After' } }, token: tb.adminToken, origin: null });
    expect(again.status, JSON.stringify(again.json).slice(0, 600)).toBe(200);
    expect(assets().map((a) => a.assetId)).toEqual([rug]);
    const read = tb.backend._test.service.readCapturedV3(PID);
    if (!read.ok) throw new Error(read.error.code);
    const mat = (read.read.content as { materials: { materialId: string; textures: Record<string, string> }[] }).materials.find((m) => m.materialId === 'mat-rug');
    expect(mat?.textures).toEqual({});
    const rows = (await problems()).filter((p) => p.code === 'material_texture_missing');
    expect(rows.map((p) => p.message)).toEqual([expect.stringContaining(`material "mat-rug" draws without a texture: textures/map names "${rug2}", which no asset has (its bytes are asset "${rug}"'s file assets/tex/rug.ktx2 now`)]);
    // The material's file still names the id (nothing was written over it).
    expect(readFileSync(game('assets', 'materials', 'mat-rug.material.json'), 'utf8')).toBe(materialFile);
  }, 120_000);
});
