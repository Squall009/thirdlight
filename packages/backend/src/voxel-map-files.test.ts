/**
 * The voxel materials' map files over HTTP against the real backend, its disk
 * and a real export: 512 voxel materials, each its own set of tiny generated
 * maps (albedo and ORM as PNGs, the normal maps as KTX2 shared by groups),
 * imported from the game folder and bound through the commands.
 *
 * - The export ships one file a (map, texture) and lists each in the
 *   catalog's `voxelMaterialMaps` block with its size, levels and encoding:
 *   no array is joined, each PNG is encoded once, a KTX2 ships as stored.
 * - A second export encodes nothing; a changed texture encodes itself alone.
 * - A build cut mid-way (its encoder gone after some jobs) resumes: a new
 *   start encodes only the files not finished before.
 * - A file the disk refuses is named in Problems as the disk being full.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readRuntimeContentSync } from '@thirdlight/exporter';
import type { VoxelMaterialMapRow } from '@thirdlight/project-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHeightAlphaChecks } from './height-alpha';
import { encodeRgbaPng } from './image-thumbnail';
import { readKtx2 } from './ktx2-container';
import { createInlineTextureEncoder, encodeKtx2, type TextureEncoder } from './texture-encode';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';
import { slotArrayKey } from './texture-slots';
import { createVoxelMapFiles, voxelMapRefusalLine, type VoxelMapSource } from './voxel-map-files';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const MATERIALS = 512;
/** Normal maps shared by groups of materials (KTX2 as stored: never encoded by the backend). */
const NORMALS = 4;
const SIDE = 16;
const name = (i: number): string => `m${String(i + 1).padStart(3, '0')}`;

/** A tiny map of material `i`: its own colour, a height ramp in A for every other albedo (the rest get a brightness height). */
function png(i: number, map: 'albedo' | 'orm'): Uint8Array {
  const rgba = new Uint8Array(SIDE * SIDE * 4);
  for (let p = 0; p < SIDE * SIDE; p++) {
    // Distinct for every i below 256 × 6 (equal bytes would share one file, as two materials on one texture do).
    rgba[p * 4] = i & 255;
    rgba[p * 4 + 1] = (i >> 8) * 40 + (map === 'albedo' ? 7 : 3);
    rgba[p * 4 + 2] = (i * 37) % 256;
    rgba[p * 4 + 3] = map === 'albedo' && i % 2 === 0 ? (p % SIDE) * 16 : 255;
  }
  return encodeRgbaPng(rgba, SIDE, SIDE);
}

describe('voxel material map files: 512 materials built with no join and no second encode', () => {
  let tb: TestBackend;
  let exportRoot: string;
  const game = (...rel: string[]): string => join(tb.root, 'data', 'projects', PID, ...rel);
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'voxel-map-files-test' }, args }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    return r.json as Record<string, unknown>;
  };
  const exportNow = async (): Promise<{ out: string; maps: VoxelMaterialMapRow[]; assets: { assetId: string; mipParts?: unknown[] }[] }> => {
    const r = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    const out = join(exportRoot, String((r.json as { outputDir: string }).outputDir));
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), (p) => {
      try {
        return new Uint8Array(readFileSync(join(out, p)));
      } catch {
        return null;
      }
    }) as unknown as { voxelMaterialMaps?: VoxelMaterialMapRow[]; assets: { assetId: string; mipParts?: unknown[] }[] };
    return { out, maps: content.voxelMaterialMaps ?? [], assets: content.assets };
  };
  /** The import cache's folders by importer name. */
  const cached = (importer: string): string[] => {
    const root = game('cache', 'imported');
    const out: string[] = [];
    for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory()) for (const e of readdirSync(join(root, d.name))) if (e.startsWith(`${importer}-`)) out.push(`${d.name}/${e}`);
    return out;
  };
  const stats = (): { encoded: number; cached: number; asGiven: number } => ({ ...tb.backend._test.textureSlots.voxelMapStats! });
  /** A folder import names each asset after its file. */
  const assetIdOf = { get: (file: string): string => file };
  const source = (file: string): VoxelMapSource => {
    const id = file;
    const captured = tb.backend._test.service.readCapturedV3(PID);
    if (!captured.ok) throw new Error(captured.error.code);
    const a = (captured.read as unknown as { content: { assets: { assetId: string; currentVersion: number; versions: { version: number; sourceDigest: string }[] }[] } }).content.assets.find((x) => x.assetId === id)!;
    return { assetId: id, version: a.currentVersion, sourceDigest: a.versions.find((v) => v.version === a.currentVersion)!.sourceDigest };
  };

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-voxel-maps-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
    mkdirSync(game('assets', 'sets'), { recursive: true });
    for (let i = 0; i < MATERIALS; i++) {
      writeFileSync(game('assets', 'sets', `${name(i)}-albedo.png`), png(i, 'albedo'));
      writeFileSync(game('assets', 'sets', `${name(i)}-orm.png`), png(i, 'orm'));
    }
    for (let n = 0; n < NORMALS; n++) {
      const k = await encodeKtx2(encodeRgbaPng(new Uint8Array(SIDE * SIDE * 4).map((_, p) => [128 + n * 20, 128, 255, 255][p % 4]!), SIDE, SIDE), 'normal');
      if (!k.ok) throw new Error(k.message);
      writeFileSync(game('assets', 'sets', `normal-${n}.ktx2`), k.ktx2);
    }
    await command('importAssets', { folder: 'assets/sets' });
    for (let i = 0; i < MATERIALS; i++) {
      const surfaces = { wall: { albedo: assetIdOf.get(`${name(i)}-albedo`), normal: assetIdOf.get(`normal-${i % NORMALS}`), orm: assetIdOf.get(`${name(i)}-orm`) } };
      await command('setMaterial', { material: { materialId: name(i), name: name(i), shader: 'standard', params: {}, textures: {}, voxel: { id: i + 1, use: 'construction', surfaces } } });
    }
    // A scene object drawing a voxel world: every voxel material ships (any id may be painted at run time).
    const world = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'createVoxelWorld', projectId: PID, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'voxel-map-files-test' }, args: { world: 'bench' } }, token: tb.adminToken, origin: null });
    expect(world.status, JSON.stringify(world.json).slice(0, 400)).toBe(200);
    await command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'World', components: { voxelWorld: { world: 'bench' } } });
  }, 300_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('the export ships one file a map of each texture, listed with size, levels and encoding; no array joined, each PNG encoded once; old arrays leave the cache', async () => {
    // A voxel array the backend joined before (as a project built earlier holds one): the export removes it.
    const old = await encodeKtx2(png(1, 'albedo'), 'color');
    if (!old.ok) throw new Error(old.message);
    const stale = tb.backend._test.service.writeImportedArtifact(PID, slotArrayKey([{ assetId: 'm001-albedo', version: 1, sourceDigest: 'a'.repeat(64) }], 'color', [null]), old.ktx2);
    expect(stale.ok).toBe(true);
    expect(cached('texture-slots')).toHaveLength(1);
    const before = stats();
    const joined = tb.backend._test.textureSlots.stats.assembled;
    const { out, maps, assets } = await exportNow();
    // 512 albedos and 512 ORMs (one each), 4 normals shared by 128 materials each.
    expect(maps.filter((r) => r.map === 'albedo')).toHaveLength(MATERIALS);
    expect(maps.filter((r) => r.map === 'orm')).toHaveLength(MATERIALS);
    const normals = maps.filter((r) => r.map === 'normal');
    expect(normals).toHaveLength(NORMALS);
    expect(normals.every((r) => r.materials.length === MATERIALS / NORMALS)).toBe(true);
    expect(maps.find((r) => r.texture === assetIdOf.get('m007-albedo'))!.materials).toEqual([7]);
    // The encoder ran once a PNG since the backend started (the bindings started the encodes, the export joined or
    // found them); the KTX2 normals ship as stored; nothing joined, no array in the cache.
    const after = stats();
    expect(after.encoded).toBe(2 * MATERIALS);
    expect(after.asGiven - before.asGiven).toBe(NORMALS);
    expect(tb.backend._test.textureSlots.stats.assembled).toBe(joined);
    expect(cached('texture-slots')).toHaveLength(0);
    expect(cached('voxel-map')).toHaveLength(2 * MATERIALS);
    // Each row's file is in the export, one image of the row's size and levels, and listed as a texture of its own.
    for (const r of maps) {
      expect(assets.some((a) => a.assetId === r.id)).toBe(true);
      const k = readKtx2(new Uint8Array(readFileSync(join(out, 'content', 'sha256', (assets.find((a) => a.assetId === r.id) as unknown as { sourceDigest: string }).sourceDigest))))!;
      expect([k.width, k.height, k.levels.length, k.layerCount]).toEqual([r.width, r.height, r.levels, 0]);
      expect(r.byteLength).toBeGreaterThan(0);
    }
    expect(maps.find((r) => r.map === 'albedo')!.encoding).toBe('etc1s');
    expect(normals[0]!.encoding).toBe('uastc');
    // The normal maps' own files: the same bytes as the game folder's KTX2.
    const n0 = normals.find((r) => r.texture === assetIdOf.get('normal-0'))!;
    const shipped = assets.find((a) => a.assetId === n0.id) as unknown as { sourceDigest: string };
    expect(new Uint8Array(readFileSync(join(out, 'content', 'sha256', shipped.sourceDigest)))).toEqual(new Uint8Array(readFileSync(game('assets', 'sets', 'normal-0.ktx2'))));
  }, 300_000);

  it('a second export encodes nothing; a changed texture encodes itself alone', async () => {
    const first = stats();
    const again = await exportNow();
    expect(stats().encoded).toBe(first.encoded);
    // One material's albedo painted over: its file alone is made, every other row is as it was.
    writeFileSync(game('assets', 'sets', `${name(41)}-albedo.png`), png(9999, 'albedo'));
    const check = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/files/check`, { body: {}, token: tb.adminToken, origin: null });
    expect(check.status, JSON.stringify(check.json).slice(0, 400)).toBe(200);
    const changed = await exportNow();
    expect(stats().encoded - first.encoded).toBe(1);
    const moved = changed.maps.filter((r) => !again.maps.some((o) => o.map === r.map && o.texture === r.texture && o.id === r.id));
    expect(moved.map((r) => [r.map, r.materials])).toEqual([['albedo', [42]]]);
  }, 300_000);

  it('a build cut mid-way resumes: a new start encodes only the files not finished before', async () => {
    const service = tb.backend._test.service;
    const inline = createInlineTextureEncoder();
    // Fresh textures (a new folder) so nothing is cached; the first encoder is lost after 20 jobs, as a restart loses it.
    mkdirSync(game('assets', 'fresh'), { recursive: true });
    const files: string[] = [];
    for (let i = 0; i < 48; i++) {
      writeFileSync(game('assets', 'fresh', `f${i}-albedo.png`), png(600 + i, 'albedo'));
      files.push(`f${i}-albedo`);
    }
    await command('importAssets', { folder: 'assets/fresh' });
    let jobs = 0;
    const cut: TextureEncoder = { ...inline, pack: (...a) => (++jobs > 20 ? Promise.reject(new Error('the backend stopped')) : inline.pack(...a)) };
    const heights = createHeightAlphaChecks({ service, encoder: inline });
    const before = createVoxelMapFiles({ service, encoder: cut, heights });
    const firstRun = await Promise.allSettled(files.map((f) => before.file(PID, source(f), 'albedo')));
    expect(firstRun.filter((r) => r.status === 'fulfilled' && r.value.ok).length).toBe(20);
    const after = createVoxelMapFiles({ service, encoder: inline, heights });
    const second = await Promise.all(files.map((f) => after.file(PID, source(f), 'albedo')));
    expect(second.every((r) => r.ok && r.file !== null)).toBe(true);
    expect(after.stats.encoded).toBe(28);
    expect(after.stats.cached).toBe(20);
  }, 300_000);

  it('a file the disk refuses is named in Problems as the disk being full, once', async () => {
    const service = tb.backend._test.service;
    const told: string[] = [];
    const full = { ...service, writeImportedArtifact: () => ({ ok: false as const, error: { code: 'content_publish_failed', errno: 'ENOSPC', message: 'a content publication phase failed (write)' } as never }) };
    mkdirSync(game('assets', 'full'), { recursive: true });
    writeFileSync(game('assets', 'full', 'full-albedo.png'), png(777, 'albedo'));
    await command('importAssets', { folder: 'assets/full' });
    const files = createVoxelMapFiles({ service: full, encoder: createInlineTextureEncoder(), refused: (_p, code, message) => told.push(`${code}: ${message}`) });
    for (let k = 0; k < 2; k++) expect((await files.file(PID, source('full-albedo'), 'albedo')).ok).toBe(false);
    expect(told).toEqual([`voxel_map_unwritten: ${voxelMapRefusalLine(assetIdOf.get('full-albedo')!, 'albedo', 'ENOSPC', '')}`]);
    expect(told[0]).toMatch(/the disk is full/);
  }, 120_000);
});
