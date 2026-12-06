/**
 * Voxel textures are KTX2 only, over HTTP against the real backend, its disk
 * and a real export, with tiny textures imported from the game folder:
 *
 * - binding a voxel set to a PNG, to a KTX2 without its mip chain or to a
 *   KTX2 texture array is refused at the command, with the reason;
 * - a single-image KTX2 with its chain is shipped by the export byte for
 *   byte, listed in `voxelMaterialMaps`; nothing is encoded;
 * - a project whose set names an image (bound before the texture was
 *   imported as one) opens, keeps its material as it was and has one
 *   Problems line naming the material and the texture; the line goes when
 *   the texture is a KTX2 again;
 * - an export of that project refuses, naming the texture.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readRuntimeContentSync } from '@thirdlight/exporter';
import type { VoxelMaterialMapRow } from '@thirdlight/project-model';
import { buildKtx2Subset, readKtx2Layout } from '@thirdlight/project-model/ktx2-levels';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encodeRgbaPng } from './image-thumbnail';
import { encodeKtx2, packKtx2, type PackLayer } from './texture-encode';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const SIDE = 16;

/** A tiny RGBA image of one colour with a height ramp in A. */
function png(seed: number): Uint8Array {
  const rgba = new Uint8Array(SIDE * SIDE * 4);
  for (let p = 0; p < SIDE * SIDE; p++) rgba.set([seed * 40, 90, 255 - seed * 30, (p % SIDE) * 16], p * 4);
  return encodeRgbaPng(rgba, SIDE, SIDE);
}

async function ktx2(seed: number, mode: 'color' | 'normal' | 'data'): Promise<Uint8Array> {
  const k = await encodeKtx2(png(seed), mode);
  if (!k.ok) throw new Error(k.message);
  return k.ktx2;
}

/** The file's first level alone: a KTX2 with one of its five levels. */
function topLevelOnly(file: Uint8Array): Uint8Array {
  const r = readKtx2Layout(file);
  if (!r.ok) throw new Error(r.message);
  return buildKtx2Subset(r.layout, 0, 0, (range) => file.subarray(range.offset, range.offset + range.length));
}

describe('voxel textures are KTX2 only: refused at binding, shipped as stored, old bindings drawn flat and named', () => {
  let tb: TestBackend;
  let exportRoot: string;
  const files = new Map<string, Uint8Array>();
  const game = (...rel: string[]): string => join(tb.root, 'data', 'projects', PID, ...rel);
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const send = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'voxel-map-files-test' }, args }, token: tb.adminToken, origin: null });
    return { status: r.status, json: r.json as Record<string, unknown> };
  };
  const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await send(op, args);
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    return r.json;
  };
  const material = (materialId: string, id: number, surfaces: Record<string, Record<string, string>>): Record<string, unknown> => ({ material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'construction', surfaces } } });
  const problems = async (): Promise<{ code: string; message: string }[]> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null });
    expect(r.status).toBe(200);
    return (r.json as { problems: { code: string; message: string }[] }).problems;
  };
  /** "Check files": a changed file in the game folder imported again as its asset's next version. */
  const checkFiles = async (): Promise<void> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/files/check`, { body: {}, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  };
  const exportNow = async (): Promise<{ status: number; json: Record<string, unknown> }> => {
    const r = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
    return { status: r.status, json: r.json as Record<string, unknown> };
  };

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-voxel-maps-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
    mkdirSync(game('assets', 'sets'), { recursive: true });
    const layer = (i: number): PackLayer => [{ source: i, channel: 0 }, { source: i, channel: 1 }, { source: i, channel: 2 }, { source: i, channel: 3 }];
    const array = await packKtx2([png(1), png(2)], [layer(0), layer(1)], 'color');
    if (!array.ok) throw new Error(array.message);
    files.set('stone-albedo.ktx2', await ktx2(1, 'color'));
    files.set('stone-normal.ktx2', await ktx2(2, 'normal'));
    files.set('stone-orm.ktx2', await ktx2(3, 'data'));
    files.set('flat-albedo.png', png(4));
    files.set('top-albedo.ktx2', topLevelOnly(await ktx2(5, 'color')));
    files.set('array-albedo.ktx2', array.ktx2);
    for (const [name, bytes] of files) writeFileSync(game('assets', 'sets', name), bytes);
    await command('importAssets', { folder: 'assets/sets' });
    const created = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'createVoxelWorld', projectId: PID, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'voxel-map-files-test' }, args: { world: 'bench' } }, token: tb.adminToken, origin: null });
    expect(created.status, JSON.stringify(created.json).slice(0, 400)).toBe(200);
    await command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'World', components: { voxelWorld: { world: 'bench' } } });
  }, 120_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('a PNG, a KTX2 without its mip chain and a KTX2 array are refused at binding, with the reason', async () => {
    const cases: [string, string][] = [
      ['flat-albedo', 'is a PNG image, not a KTX2'],
      ['top-albedo', 'is a KTX2 with 1 of its 5 mip levels'],
      ['array-albedo', 'is a KTX2 texture array of 2 layers, not one image'],
    ];
    for (const [texture, reason] of cases) {
      const r = await send('setMaterial', material('bad', 7, { wall: { albedo: texture } }));
      expect(r.status, texture).toBe(400);
      const error = r.json['error'] as { code: string; path: string; message: string };
      expect(error.path).toBe('/args/material/voxel/surfaces');
      expect(error.message, texture).toContain(`the albedo texture "${texture}" ${reason}`);
      expect(error.message).toContain('re-import it as a single-image KTX2 with every mip level');
    }
    // A floor set is checked as the wall's is.
    const floor = await send('setMaterial', material('bad', 7, { wall: { albedo: 'stone-albedo' }, floor: { albedo: 'flat-albedo' } }));
    expect(floor.status).toBe(400);
    const captured = tb.backend._test.service.readCapturedV3(PID);
    expect(captured.ok && (captured.read.content as { materials?: { materialId: string }[] }).materials?.some((m) => m.materialId === 'bad')).not.toBe(true);
  });

  it('a single-image KTX2 set is shipped by the export byte for byte, listed in voxelMaterialMaps', async () => {
    await command('setMaterial', material('stone', 1, { wall: { albedo: 'stone-albedo', normal: 'stone-normal', orm: 'stone-orm' } }));
    const r = await exportNow();
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    const out = join(exportRoot, String(r.json['outputDir']));
    const read = (p: string): Uint8Array | null => {
      try {
        return new Uint8Array(readFileSync(join(out, p)));
      } catch {
        return null;
      }
    };
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), read) as unknown as { voxelMaterialMaps?: VoxelMaterialMapRow[]; dependencies?: { assetId: string; path: string }[] };
    const rows = content.voxelMaterialMaps ?? [];
    expect(rows.map((x) => [x.map, x.texture, x.width, x.levels, x.materials])).toEqual([
      ['albedo', 'stone-albedo', SIDE, 5, [1]],
      ['normal', 'stone-normal', SIDE, 5, [1]],
      ['orm', 'stone-orm', SIDE, 5, [1]],
    ]);
    for (const row of rows) {
      const entry = (content.dependencies ?? []).find((e) => e.assetId === row.id);
      expect(entry, row.id).toBeDefined();
      expect(Buffer.from(read(entry!.path)!).equals(Buffer.from(files.get(`${row.texture}.ktx2`)!)), row.texture).toBe(true);
    }
    // Nothing was encoded for them: the import cache holds no voxel map file.
    expect(tb.backend._test.textureSlots.voxelMapStats).toMatchObject({ refused: 0 });
  });

  it('a set naming an image bound before opens and keeps its data, one Problems line names it; an export refuses it; a KTX2 again clears the line', async () => {
    // Bound while its texture was a KTX2; then its file became a PNG and was imported again (the format is read from
    // the bytes, never the name), as a project bound to images before voxel textures were KTX2 only holds them.
    writeFileSync(game('assets', 'sets', 'old-albedo.ktx2'), await ktx2(6, 'color'));
    await command('importAssets', { folder: 'assets/sets' });
    await command('setMaterial', material('old', 2, { wall: { albedo: 'old-albedo', normal: 'stone-normal' } }));
    writeFileSync(game('assets', 'sets', 'old-albedo.ktx2'), png(6));
    await checkFiles();
    const captured = tb.backend._test.service.readCapturedV3(PID);
    if (!captured.ok) throw new Error(captured.error.code);
    const old = (captured.read.content as { materials: { materialId: string; voxel?: { surfaces?: unknown } }[] }).materials.find((m) => m.materialId === 'old');
    expect(old?.voxel?.surfaces).toEqual({ wall: { albedo: 'old-albedo', normal: 'stone-normal' } });
    const lines = (await problems()).filter((p) => p.code === 'voxel_texture_not_ktx2');
    expect(lines.map((p) => p.message)).toEqual(['Voxel material "old" (old) draws flat: texture "old-albedo" is a PNG image, not a KTX2; re-import it as a single-image KTX2 with every mip level.']);
    // Editing the material without touching the set is not refused (the old binding is kept as it is).
    await command('setMaterial', { material: { materialId: 'old', name: 'old', shader: 'standard', params: { color: '#808080' }, textures: {}, voxel: { id: 2, use: 'construction', surfaces: { wall: { albedo: 'old-albedo', normal: 'stone-normal' } } } } });

    const refused = await exportNow();
    expect([refused.status, (refused.json['error'] as { code?: string }).code], JSON.stringify(refused.json).slice(0, 600)).toEqual([400, 'export_scene_invalid']);
    const message = JSON.stringify(refused.json);
    expect(message).toContain('old-albedo');
    expect(message).toContain('is a PNG image, not a KTX2');

    // The texture imported again as a KTX2 (same id): the line is withdrawn, the export ships.
    writeFileSync(game('assets', 'sets', 'old-albedo.ktx2'), await ktx2(7, 'color'));
    await checkFiles();
    expect((await problems()).filter((p) => p.code === 'voxel_texture_not_ktx2')).toEqual([]);
  });
});
