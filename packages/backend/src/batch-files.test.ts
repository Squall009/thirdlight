/**
 * Many files at once over HTTP, on a project in the data root (its own folder
 * is its game folder):
 *
 * - a folder of assets is deleted in one command (one revision, one undo)
 *   with its files and sidecars, except what a scene still uses, which stays
 *   with its reason; nothing deleted is reported as a missing file; undo
 *   brings every byte back;
 * - a command may name more items than the bound of other requests holds;
 * - a file saved while its folder is imported is reported and left for the
 *   next import, and every other file comes in;
 * - files changed and moved outside come in with one command, but for the one
 *   that is no picture any more, and so does an import setting for many
 *   assets, but for the picture an interface draws.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pngBytes } from '@thirdlight/shared';

import type { AssetFileCheckReport, AssetUpdateReport } from './asset-files';
import { createAssetImport } from './asset-import';
import { createAssetWorkers } from './asset-workers';
import { createFolderImport } from './folder-import';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const GLB = readFileSync(join(REPO, 'fixtures', 'm2', 'assets', 'tiny-v1.glb'));
const PID = 'demo-0001';
const COUNT = 200;

/** A 4 px picture of one colour (each number another file). */
function png(n: number): Uint8Array {
  const rows = new Uint8Array((1 + 4 * 3) * 4).map((_, i) => (i % 13 === 0 ? 0 : (n >> (((i % 13) - 1) % 3) * 4) & 255));
  return pngBytes({ width: 4, height: 4, bitDepth: 8, colorType: 2, idat: new Uint8Array(deflateSync(rows)) });
}

describe('many files in one command over HTTP', () => {
  let tb: TestBackend;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = async (op: string, args: Record<string, unknown>) => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'batch-files-test' }, args }, token: tb.adminToken, origin: null });
    return { status: r.status, json: r.json as { ok: boolean; revision: number; change: Record<string, unknown>; assetUpdate?: AssetUpdateReport; error?: { code: string; message: string } } };
  };
  const checkFiles = async (): Promise<AssetFileCheckReport> => ((await api(`${tb.authUrl}/api/v1/projects/${PID}/content/files/check`, { body: {}, token: tb.adminToken, origin: null })).json as { check: AssetFileCheckReport }).check;
  type AssetRecordLike = { assetId: string; currentVersion: number; versions: { sourceDigest: string; sourcePath?: string; convertedFrom?: { sourcePath: string; encoding: string } }[] };
  const records = (): Map<string, AssetRecordLike> => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    return new Map((r.ok ? (r.read.content as unknown as { assets: AssetRecordLike[] }).assets : []).map((a) => [a.assetId, a]));
  };
  /** Every file of the pile by name, with its bytes as text. */
  const pile = (): Map<string, string> => new Map((existsSync(join(dir(), 'assets', 'pile')) ? readdirSync(join(dir(), 'assets', 'pile')) : []).map((f) => [f, readFileSync(join(dir(), 'assets', 'pile', f), 'base64')]));
  const problems = async (): Promise<{ code: string; message: string }[]> => ((await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: { code: string; message: string }[] }).problems;

  beforeAll(async () => {
    tb = await startBackend();
    mkdirSync(join(dir(), 'assets', 'pile'), { recursive: true });
    for (let i = 0; i < COUNT; i++) writeFileSync(join(dir(), 'assets', 'pile', `t-${i}.png`), png(i));
    writeFileSync(join(dir(), 'assets', 'pile', 'crate.glb'), GLB);
    const imported = await command('importAssets', { folder: 'assets/pile', extractTextures: false });
    expect(imported.json.error).toBeUndefined();
  });
  afterAll(() => tb.teardown());

  it('a folder of files goes in one command but for what a scene uses; one undo brings every byte back', async () => {
    const placed = await command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Crate', model: { asset: { assetId: 'crate' } } });
    expect(placed.json.error).toBeUndefined();
    const before = pile();
    expect(before.size).toBe((COUNT + 1) * 2);
    const at = revision();

    const gone = await command('deleteResources', { folders: ['assets/pile'] });
    expect(gone.json.error).toBeUndefined();
    expect(gone.json.revision).toBe(at + 1);
    const change = gone.json.change as { removed: { kind: string; ids: string[] }[]; kept: { kind: string; id: string; why: string }[] };
    expect(change.removed).toHaveLength(1);
    expect(change.removed[0]!.ids).toHaveLength(COUNT);
    expect(change.kept.map((k) => `${k.kind} ${k.id}`).sort()).toEqual(['asset crate', 'folder assets/pile']);
    expect([...pile().keys()].sort()).toEqual(['crate.glb', 'crate.glb.tlasset']);
    expect((await problems()).filter((p) => p.message.includes('assets/pile'))).toEqual([]);

    const undone = await command('undo', {});
    expect(undone.json.error).toBeUndefined();
    expect(pile()).toEqual(before);
    const redone = await command('redo', {});
    expect(redone.json.error).toBeUndefined();
    expect(pile().size).toBe(2);
    expect((await command('undo', {})).json.error).toBeUndefined();
  });

  it('a command naming more items than the bound of other requests holds is taken', async () => {
    // The same few items named over and over: more than 1 MiB of JSON.
    const items = Array.from({ length: 40_000 }, (_, i) => ({ kind: 'texture', id: `t-${i % COUNT}` }));
    expect(JSON.stringify(items).length).toBeGreaterThan(1024 * 1024);
    const gone = await command('deleteResources', { items });
    expect(gone.json.error).toBeUndefined();
    expect((gone.json.change as { removed: { ids: string[] }[] }).removed[0]!.ids).toHaveLength(COUNT);
    expect((await command('undo', {})).json.error).toBeUndefined();
  });

  it('a file saved while its folder is imported is reported, and every other file comes in', async () => {
    const { service } = tb.backend._test;
    mkdirSync(join(dir(), 'assets', 'late'), { recursive: true });
    for (const n of [1, 2, 3]) writeFileSync(join(dir(), 'assets', 'late', `l-${n}.png`), png(1000 + n));
    const imports = createAssetImport({ service, workers: createAssetWorkers(null) });
    const folderImport = createFolderImport({
      service,
      assetFiles: { reimportChanged: () => Promise.reject(new Error('not used')) },
      now: Date.now,
      // The picture program saves the second file just after it was read.
      imports: {
        ...imports,
        importFile: async (...args) => {
          const r = await imports.importFile(...args);
          if (args[1].endsWith('l-2.png')) writeFileSync(join(dir(), ...args[1].split('/')), png(2000));
          return r;
        },
      },
    });
    const prepared = await folderImport.prepare(PID, { folder: 'assets/late' });
    expect(prepared.ok && prepared.report.prepared).toBe(2);
    expect(prepared.ok && prepared.report.rejected.map((r) => [r.path, r.code])).toEqual([['assets/late/l-2.png', 'asset_source_changed']]);
    const run = service.runCommand({ op: 'importAssets', projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'batch-files-test' }, args: { folder: 'assets/late' } });
    expect(run.ok && (run.change as unknown as { added: { assetId: string }[] }).added.map((a) => a.assetId)).toEqual(['l-1', 'l-3']);
    // The next import of the folder takes the saved file.
    const next = await command('importAssets', { folder: 'assets/late' });
    expect((next.json.change as { added: { assetId: string }[] }).added.map((a) => a.assetId)).toEqual(['l-2']);
  });

  it('files changed and moved outside come in with one command, one bad file aside; one undo puts every record back', async () => {
    const at = (name: string): string => join(dir(), 'assets', 'pile', name);
    await checkFiles();
    const [before, start] = [records(), revision()];
    // Thirty pictures drawn again, ten moved with their sidecars (one of them drawn again too), one no picture any more.
    for (let i = 0; i < 30; i++) writeFileSync(at(`t-${i}.png`), png(3000 + i));
    mkdirSync(join(dir(), 'assets', 'moved'));
    for (let i = 30; i < 40; i++) for (const name of [`t-${i}.png`, `t-${i}.png.tlasset`]) renameSync(at(name), join(dir(), 'assets', 'moved', name));
    writeFileSync(join(dir(), 'assets', 'moved', 't-39.png'), png(3039));
    writeFileSync(at('t-50.png'), 'a note, not a picture');
    const report = await checkFiles();
    expect(revision()).toBe(start + 1);
    const names = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, i) => `t-${from + i}`).sort();
    expect(report.reimported.map((r) => r.assetId).sort()).toEqual([...names(0, 30), 't-39'].sort());
    expect(report.relocated.map((r) => r.assetId).sort()).toEqual(names(30, 40));
    expect(report.failed.map((f) => [f.assetId, f.code])).toEqual([['t-50', 'import_rejected']]);
    const after = records();
    expect([after.get('t-7')!.currentVersion, after.get('t-39')!.currentVersion, after.get('t-39')!.versions[0]!.sourcePath]).toEqual([2, 2, 'assets/moved/t-39.png']);
    expect([after.get('t-31')!.currentVersion, after.get('t-31')!.versions[0]!.sourcePath]).toEqual([1, 'assets/moved/t-31.png']);
    expect(after.get('t-50')).toEqual(before.get('t-50'));

    expect((await command('undo', {})).json.error).toBeUndefined();
    expect(records()).toEqual(before);
    expect((await command('redo', {})).json.error).toBeUndefined();
    expect(records()).toEqual(after);
    // Nothing is left to take in but the bad file.
    const again = await checkFiles();
    expect([again.reimported, again.relocated, again.failed.map((f) => f.assetId)]).toEqual([[], [], ['t-50']]);
    writeFileSync(at('t-50.png'), png(50));
  });

  it('an import setting for many assets is one command; what it does not suit stays as it was and is named', async () => {
    expect((await command('setUiDocument', { document: { uiDocumentId: 'hud', name: 'HUD', root: { type: 'image', image: 't-60' } } })).json.error).toBeUndefined();
    const start = revision();
    const r = await command('updateAssets', { assetIds: ['t-60', 't-61', 't-62', 'crate', 'nobody'], ktx2: 'color' });
    expect(r.json.error).toBeUndefined();
    expect(r.json.revision).toBe(start + 1);
    const report = r.json.assetUpdate!;
    expect(report.reimported.map((x) => [x.assetId, x.reason, x.version])).toEqual([['t-61', 'settings_changed', 2], ['t-62', 'settings_changed', 2]]);
    expect(report.failed.map((f) => [f.assetId, f.code])).toEqual([['t-60', 'field_value'], ['nobody', 'asset_not_found']]);
    // A model has no picture encoding of its own.
    expect(report.unchanged).toBe(1);
    expect(records().get('t-61')!.versions[0]!.convertedFrom).toMatchObject({ sourcePath: 'assets/pile/t-61.png', encoding: 'color' });
    // Asked again, nothing is left to do; back to the pictures as they are, the undo of the one brings the other back.
    const none = await command('updateAssets', { assetIds: ['t-61', 't-62'], ktx2: 'color' });
    expect([none.status, none.json.error?.code, none.json.assetUpdate?.unchanged]).toEqual([400, 'no_change', 2]);
    const plain = await command('updateAssets', { assetIds: ['t-61', 't-62'], ktx2: 'none' });
    expect((plain.json.change as { updated: AssetRecordLike[] }).updated.map((a) => [a.assetId, a.versions[0]!.convertedFrom])).toEqual([['t-61', undefined], ['t-62', undefined]]);
    expect((await command('undo', {})).json.error).toBeUndefined();
    expect(records().get('t-62')!.versions[0]!.convertedFrom?.encoding).toBe('color');
    // A setting without assets is never the whole project's.
    expect((await command('updateAssets', { ktx2: 'color' })).json.error?.code).toBe('field_missing');
  });

  it('a folder named instead of its assets is every asset in it, at any depth', async () => {
    const inside = [...records().values()].filter((a) => a.versions[0]!.sourcePath?.startsWith('assets/moved/')).map((a) => a.assetId).sort();
    expect(inside).toHaveLength(10);
    const r = await command('updateAssets', { folders: ['assets/moved'], assetIds: ['t-31', 't-70'], ktx2: 'data' });
    expect(r.json.error).toBeUndefined();
    expect(r.json.assetUpdate!.reimported.map((x) => x.assetId).sort()).toEqual([...inside, 't-70'].sort());
    expect((await command('undo', {})).json.error).toBeUndefined();
    expect(records().get('t-31')!.versions[0]!.convertedFrom).toBeUndefined();
    // A folder without assets, and one that is not there, leave nothing to do.
    expect((await command('updateAssets', { folders: ['assets/nowhere'], ktx2: 'data' })).json.error?.code).toBe('no_change');
  });
});
