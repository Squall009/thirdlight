/**
 * An image encoded to KTX2 on upload keeps only its KTX2 in the game folder,
 * over the REAL transports (the MCP server bundle against the backend bundle):
 * tl_content_upload {ktx2} then publishAsset with the returned convertedFrom
 * files the encoded KTX2 (from the import cache) as the asset's own file, and
 * the version is that KTX2 as if it were imported as it is: no PNG beside it,
 * no encode setting in its sidecar, no original in its record.
 *
 * Its readers work without the PNG: the integrity query and the file check
 * (with the import cache cleared: nothing to rebuild), the stored bytes, and a
 * re-import of a new encoded upload over the same file. A PNG already in the
 * game folder imported with an encoding stays its source, as before.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ADMIN_TOKEN, AUTH_TOKEN, V3_PROJECT, base64, cleanupBundles, createMcp, makeRoot, spawnBackend, stopBackend, type BackendProcess, type DisposableRoot, type McpHarness } from '../m3-content/harness';

/** A solid RGBA PNG. */
function png(size: number, rgba: [number, number, number, number]): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(new Array(size).fill(rgba).flat())]);
  const raw = Buffer.concat(new Array(size).fill(row));
  return new Uint8Array(Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', new Uint8Array(0))]));
}
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** Every file under a folder (relative, forward slashes). */
function filesUnder(dir: string, rel = ''): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`]));
}

let root: DisposableRoot;
let bp: BackendProcess;
let mcp: McpHarness;

async function revision(): Promise<number> {
  return Number((await mcp.call('tl_inspect', { target: 'project' })).body.revision);
}
async function command(op: string, args: Record<string, unknown>): Promise<{ isError: boolean; body: Record<string, unknown> }> {
  return mcp.call('tl_command', { op, args, expectedRevision: await revision() });
}
/** Upload an image with an encoding and publish it with the returned convertedFrom. */
async function publishEncoded(mode: 'create' | 'reimport', assetId: string, bytes: Uint8Array): Promise<{ isError: boolean; body: Record<string, unknown> }> {
  const up = await mcp.call('tl_content_upload', { dataBase64: base64(bytes), kind: 'texture', ktx2: 'color', displayName: 'Bark' });
  expect(up.isError, JSON.stringify(up.body).slice(0, 400)).toBe(false);
  const p = up.body.proposal as { sourceDigest: string; sourceByteLength: number; importRecipe: unknown; metrics: unknown };
  expect(up.body.convertedFrom).toMatchObject({ format: 'png', sourceDigest: sha(bytes), encoding: 'color' });
  return command('publishAsset', { mode, assetId, kind: 'texture', displayName: 'Bark', sourceDigest: p.sourceDigest, sourceByteLength: p.sourceByteLength, convertedFrom: up.body.convertedFrom, importRecipe: p.importRecipe, metrics: p.metrics, importedAt: '2026-12-12T00:00:00Z' });
}
type AssetRow = { assetId: string; image?: { format: string }; convertedFrom?: unknown; versions?: { version: number; sourceDigest: string }[] };
async function asset(assetId: string): Promise<AssetRow> {
  const listed = await mcp.call('tl_content_query', { target: 'assets', ids: [assetId], includeVersions: true, limit: 8, offset: 0 });
  return (listed.body.assets as AssetRow[]).find((a) => a.assetId === assetId)!;
}

beforeAll(async () => {
  root = makeRoot('ktx2-only');
  bp = await spawnBackend(root, [
    { token: AUTH_TOKEN, scope: `authoring:${V3_PROJECT}` },
    { token: ADMIN_TOKEN, scope: 'admin' },
  ]);
  mcp = await createMcp(bp.origin);
}, 120_000);

afterAll(async () => {
  cleanupBundles();
  await mcp?.close();
  if (bp) await stopBackend(bp);
  if (root) rmSync(root.root, { recursive: true, force: true });
}, 60_000);

describe('an encoded upload keeps only its KTX2', () => {
  it('files the KTX2 as the asset\'s file, no PNG beside it; its readers work without the PNG; a PNG in the folder stays a source', async () => {
    // A pair as before: a PNG already in the game folder, imported with an encoding, stays its source.
    const pairPng = png(16, [20, 200, 40, 255]);
    mkdirSync(join(root.v3Dir, 'assets', 'pair'), { recursive: true });
    writeFileSync(join(root.v3Dir, 'assets', 'pair', 'moss.png'), pairPng);
    const inFolder = await mcp.call('tl_content_upload', { projectPath: 'assets/pair/moss.png', kind: 'texture', ktx2: 'color' });
    expect(inFolder.isError, JSON.stringify(inFolder.body).slice(0, 400)).toBe(false);
    expect(inFolder.body.convertedFrom).toMatchObject({ format: 'png', sourcePath: 'assets/pair/moss.png' });
    const fp = inFolder.body.proposal as { sourceDigest: string; sourceByteLength: number; importRecipe: unknown; metrics: unknown };
    const pair = await command('publishAsset', { mode: 'create', assetId: 'moss', kind: 'texture', sourceDigest: fp.sourceDigest, sourceByteLength: fp.sourceByteLength, convertedFrom: inFolder.body.convertedFrom, importRecipe: fp.importRecipe, metrics: fp.metrics, importedAt: '2026-12-12T00:00:00Z' });
    expect(pair.isError, JSON.stringify(pair.body)).toBe(false);

    const before = new Set(filesUnder(root.v3Dir));
    const first = png(16, [200, 40, 20, 255]);
    const made = await publishEncoded('create', 'bark', first);
    expect(made.isError, JSON.stringify(made.body)).toBe(false);
    const added = filesUnder(root.v3Dir).filter((f) => !before.has(f) && !f.startsWith('cache/') && !f.startsWith('.thirdlight/'));
    // The KTX2 and its sidecar, nothing else: the PNG was not copied in.
    expect(added.filter((f) => !f.endsWith('.tlasset')).length).toBe(1);
    const file = added.find((f) => f.endsWith('.ktx2'))!;
    expect(file).toBe('assets/Bark.ktx2');
    expect(added).toEqual(expect.arrayContaining([file, `${file}.tlasset`]));
    expect(added.some((f) => /\.png$/i.test(f))).toBe(false);
    const ktx = new Uint8Array(readFileSync(join(root.v3Dir, ...file.split('/'))));
    expect(Array.from(ktx.subarray(1, 5))).toEqual([0x4b, 0x54, 0x58, 0x20]); // «KTX 
    // The version is the KTX2 file itself: no original recorded, no encode setting in the sidecar.
    const a = await asset('bark');
    expect(a.image?.format).toBe('ktx2');
    expect(a.convertedFrom).toBeUndefined();
    expect(a.versions?.map((v) => [v.version, v.sourceDigest])).toEqual([[1, sha(ktx)]]);
    const sidecar = JSON.parse(readFileSync(join(root.v3Dir, ...`${file}.tlasset`.split('/')), 'utf8')) as { id: string; importSettings?: Record<string, unknown> };
    expect(sidecar).toMatchObject({ id: 'bark', importSettings: {} });
    expect(JSON.stringify(sidecar)).not.toContain('convertedFrom');

    // Readers without the PNG: integrity, the file check with the import cache cleared, the stored bytes.
    rmSync(join(root.v3Dir, 'cache'), { recursive: true, force: true });
    const checked = await mcp.call('tl_content_query', { target: 'integrity', check: true });
    expect(checked.isError, JSON.stringify(checked.body).slice(0, 400)).toBe(false);
    const check = checked.body.check as { failed: unknown[]; reimported: unknown[]; rebuilt: { assetId: string }[] };
    expect(check.failed).toEqual([]);
    expect(check.reimported).toEqual([]);
    expect(check.rebuilt.map((r) => r.assetId)).not.toContain('bark');
    const rows = checked.body.entries as { assetId: string; status: string; sourcePath?: string }[];
    expect(rows.find((e) => e.assetId === 'bark')).toMatchObject({ status: 'ok', sourcePath: file });
    // The pair is untouched: still its PNG, its KTX2 made again from it into the cache.
    expect(readFileSync(join(root.v3Dir, 'assets', 'pair', 'moss.png')).equals(Buffer.from(pairPng))).toBe(true);
    expect(check.rebuilt.map((r) => r.assetId)).toContain('moss');
    expect((await asset('moss')).convertedFrom).toMatchObject({ format: 'png', sourcePath: 'assets/pair/moss.png', encoding: 'color' });

    // A re-import of a new encoded upload goes over the same KTX2 file.
    const second = png(16, [10, 10, 220, 255]);
    const again = await publishEncoded('reimport', 'bark', second);
    expect(again.isError, JSON.stringify(again.body)).toBe(false);
    const ktx2 = new Uint8Array(readFileSync(join(root.v3Dir, ...file.split('/'))));
    expect(sha(ktx2)).not.toBe(sha(ktx));
    expect((await asset('bark')).versions?.map((v) => [v.version, v.sourceDigest])).toContainEqual([2, sha(ktx2)]);
    const after = await mcp.call('tl_content_query', { target: 'integrity' });
    expect((after.body.entries as { assetId: string; version: number; status: string; sourcePath?: string }[]).find((e) => e.assetId === 'bark')).toMatchObject({ version: 2, status: 'ok', sourcePath: file });
    expect(filesUnder(join(root.v3Dir, 'assets')).filter((f) => /\.png$/i.test(f))).toEqual(['pair/moss.png']);
  }, 120_000);
});
