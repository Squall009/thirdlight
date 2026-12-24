/**
 * Many files at once over HTTP, on a project in the data root (its own folder
 * is its game folder):
 *
 * - a folder of assets is deleted in one command (one revision, one undo)
 *   with its files and sidecars, except what a scene still uses, which stays
 *   with its reason; nothing deleted is reported as a missing file; undo
 *   brings every byte back;
 * - a command may name more items than the bound of other requests holds.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pngBytes } from '@thirdlight/shared';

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
    return { status: r.status, json: r.json as { ok: boolean; revision: number; change: Record<string, unknown>; error?: { code: string; message: string } } };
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
});
