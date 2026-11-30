/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of packs.test.ts, where they
 * tested generated architecture or level kits only. Kept as record; not run.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DressingDef, MaterialDef } from '@thirdlight/project-model';
import { kitProblems } from '@thirdlight/project-model/kits';
import { kitPieceChecks, pieceFacts, trimSpecChecks } from '@thirdlight/project-model/kit-checks';
import { TRIM_STARTER_ROWS, type TrimSheet } from '@thirdlight/project-model/trim-sheet';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KTX2_TRANSFER_SRGB, readKtx2 } from './ktx2-container';
import { TRIM_CHECK_TOLERANCE_TRANSCODED } from './trim-check';
import { runCommandNow } from './asset-files';
import { createAssetInspector } from './content';
import { createPackInstaller, listPacks, loadPack, type Pack } from './packs';
import { api, startBackend, type TestBackend } from './test-helpers';
import { decodeTextureRgba } from './texture-encode';

describe('packs.test.ts: heightfield terrain (retired)', () => {
  it('resolves: listed, every file present with its digest, inside the download target', () => {
    expect(listPacks(REPO).map((p) => p.packId)).toContain('basic-kit');
    const total = PACK.assets.reduce((n, a) => n + a.bytes, 0);
    // The kit's sheet and pieces download in at most 4 MB.
    expect(total).toBeLessThanOrEqual(4_000_000);
    expect(PACK.commands.map((c) => c.op)).toEqual(['setMaterial', ...Array(6).fill('setGraph'), ...Array(7).fill('setBlockType'), 'setKit', 'setMaterial', 'setMaterial', ...Array(3).fill('setDressing'), ...Array(3).fill('setMaterial'), 'setDressing']);
  });
    it('has one small colour atlas, compressed, read by both of its materials', () => {
      const k = readKtx2(fileOf('basic-cover-albedo'))!;
      expect([k.width, k.height]).toEqual(SOURCE.texture.size);
      expect([k.width, k.height]).toEqual([128, 128]);
      expect(k.levels.length).toBe(8);
      expect(k.transfer).toBe(KTX2_TRANSFER_SRGB);
      expect(PACK.assets.find((a) => a.assetId === 'basic-cover-albedo')!.bytes).toBeLessThan(16_000);
      expect(COVER_MATERIALS.map((m) => [m.materialId, m.shader, m.textures])).toEqual([['basic-cover', 'foliage', { map: 'basic-cover-albedo' }], ['basic-cover-stone', 'standard', { map: 'basic-cover-albedo' }]]);
      // The four models together are a few kilobytes.
      expect(PLANTS.reduce((n, id) => n + PACK.assets.find((a) => a.assetId === id)!.bytes, 0)).toBeLessThan(40_000);
    });
  it('has a trim sheet made to the spec', async () => {
    expect(SHEET.realHeight).toBe(true);
    // The engine's starter rows are the spec's table.
    for (const r of TRIM_STARTER_ROWS) expect(SHEET.rows.find((x) => x.slot === r.slot), r.slot).toEqual(r);
    for (const id of [MATERIAL.textures['map']!, MATERIAL.textures['normalMap']!, MATERIAL.textures['ormMap']!]) {
      const k = readKtx2(fileOf(id))!;
      expect([k.width, k.height], id).toEqual([2048, 2048]);
      expect(k.levels.length, id).toBe(12);
      expect(k.transfer === KTX2_TRANSFER_SRGB, id).toBe(id === MATERIAL.textures['map']);
    }
    const albedo = await decodeTextureRgba(fileOf(MATERIAL.textures['map']!), 2048 * 2048);
    if (!albedo.ok) throw new Error(albedo.message);
    // The spec's checklist, as the kit editor runs it: gutters within what ETC1S moves.
    const report = trimSpecChecks(SHEET, { rgba: albedo.data, width: albedo.width, height: albedo.height, tolerance: TRIM_CHECK_TOLERANCE_TRANSCODED });
    expect(report.checks.filter((c) => c.state !== 'ok')).toEqual([]);
    expect(report.rows.every((r) => r.state === 'ok')).toBe(true);
  });
    it(`${piece}: passes the kit's piece checks within its triangle budget`, () => {
      const facts = pieceFacts(fileOf(assetId), piece);
      const asset = PACK.assets.find((a) => a.assetId === assetId)!;
      const checks = kitPieceChecks(facts, { slot: piece, sheet: { materialId: MATERIAL.materialId, trim: SHEET }, materials: asset.materials! });
      expect(checks.filter((c) => c.state !== 'ok')).toEqual([]);
      expect(checks.map((c) => c.id)).toEqual(['origin', 'transform', 'size', 'collision', 'lods', 'uvs', 'colour']);
      expect(facts.lods).toEqual([0, 1, 2]);
      expect(facts.triangles[0]).toBeLessThanOrEqual(budget);
      expect(facts.triangles[1]).toBeLessThan(facts.triangles[0]!);
      expect(facts.triangles[2]).toBeLessThanOrEqual(facts.triangles[1]!);
    });
});

// The rest of the describe these cases were in (read through the retired kit checks' GLB facts):
describe('the Basic Kit pack', () => {

  describe('the starter cover', () => {
    const SOURCE = JSON.parse(readFileSync(join(REPO, 'packs', 'basic-kit', 'source', 'cover-plants.json'), 'utf8')) as { models: Record<string, { triangles: number[]; budget: number[]; bytes: number; digest: string; material: string }>; texture: { size: number[] } };
    const PLANTS = ['basic-grass', 'basic-flower', 'basic-reed', 'basic-pebbles'] as const;
    const COVER_MATERIALS = PACK.commands.filter((c) => c.op === 'setMaterial').map((c) => c.args['material'] as MaterialDef).filter((m) => m.materialId.startsWith('basic-cover'));

    it.each(PLANTS)('%s is a game-ready cover model: three levels inside its budget, on the ground, no collider, the file the script made', (assetId) => {
      const asset = PACK.assets.find((a) => a.assetId === assetId)!;
      const made = SOURCE.models[assetId]!;
      // The file in the pack is the one the Blender script wrote and reported.
      expect([asset.bytes, asset.sha256]).toEqual([made.bytes, made.digest]);
      const facts = pieceFacts(fileOf(assetId), assetId);
      expect(facts.unreadable).toBeNull();
      expect(facts.pieces).toEqual([assetId]);
      expect(facts.lods).toEqual([0, 1, 2]);
      expect(facts.triangles).toEqual(made.triangles);
      facts.triangles.forEach((n, lod) => expect(n, `LOD${lod}`).toBeLessThanOrEqual(made.budget[lod]!));
      // Each level well under the one before: a clump far off costs a handful of triangles.
      expect(facts.triangles[0]).toBeLessThanOrEqual(48);
      expect(facts.triangles[1]! * 2).toBeLessThan(facts.triangles[0]!);
      expect(facts.triangles[2]).toBeLessThanOrEqual(7);
      // Ground cover never collides; its nodes are not moved, turned or scaled.
      expect(facts.collider).toBe(false);
      expect(facts.moved).toEqual([]);
      // The pivot on the ground in the clump's middle: nothing under it, the model round it, under 1.5 m tall.
      const b = facts.bounds!;
      expect(b.min[1]).toBeGreaterThanOrEqual(-0.001);
      expect(b.min[1]).toBeLessThan(0.01);
      expect(b.max[1]).toBeLessThan(1.5);
      for (const axis of [0, 2]) {
        expect(b.min[axis]!).toBeLessThan(0);
        expect(b.max[axis]!).toBeGreaterThan(0);
        expect(Math.max(-b.min[axis]!, b.max[axis]!)).toBeLessThan(0.35);
      }
      // One material a model, mapped to the kit's; UVs on every level; foliage data on the plants only.
      const stone = assetId === 'basic-pebbles';
      expect(facts.surfaces.map((x) => [x.material, x.uvMissing, x.colour])).toEqual([[stone ? 'stone' : 'cover', false, !stone]]);
      expect(asset.materials).toEqual(stone ? { stone: 'basic-cover-stone' } : { cover: 'basic-cover' });
      // No image in the file: the kit's material brings the one atlas.
      expect(new TextDecoder().decode(fileOf(assetId).subarray(0, 4096))).not.toContain('"images"');
    });

  });

  describe('the starter large plants', () => {
    const SOURCE = JSON.parse(readFileSync(join(REPO, 'packs', 'basic-kit', 'source', 'large-plants.json'), 'utf8')) as { models: Record<string, { triangles: number[]; budget: number[]; bytes: number; digest: string; materials: string[]; collisionTriangles: number }>; textures: Record<string, { size: number[]; ktx2: { file: string; bytes: number } }> };
    const LARGE = [
      ['basic-tree', { bark: 'basic-bark', leaves: 'basic-leaves' }, 7],
      ['basic-bush', { bark: 'basic-bark', leaves: 'basic-leaves' }, 1.6],
      ['basic-rock', { rock: 'basic-rock-stone' }, 1.2],
    ] as const;

    it.each(LARGE)('%s is a game-ready model: three levels inside its budget, a _COL collision mesh, on the ground, the file the script made', (assetId, materials, tallest) => {
      const asset = PACK.assets.find((a) => a.assetId === assetId)!;
      const made = SOURCE.models[assetId]!;
      expect([asset.bytes, asset.sha256]).toEqual([made.bytes, made.digest]);
      const facts = pieceFacts(fileOf(assetId), assetId);
      expect(facts.unreadable).toBeNull();
      expect(facts.pieces).toEqual([assetId]);
      expect(facts.lods).toEqual([0, 1, 2]);
      expect(facts.triangles).toEqual(made.triangles);
      facts.triangles.forEach((n, lod) => expect(n, `LOD${lod}`).toBeLessThanOrEqual(made.budget[lod]!));
      expect(facts.triangles[1]! * 2).toBeLessThan(facts.triangles[0]!);
      expect(facts.triangles[2]! * 2).toBeLessThan(facts.triangles[1]!);
      // Its collision mesh is what the stamp's whole cells come from: a trunk, the stems, the rock.
      expect(facts.collider).toBe(true);
      expect(made.collisionTriangles).toBeGreaterThan(0);
      expect(facts.moved).toEqual([]);
      const b = facts.bounds!;
      expect(b.min[1]).toBeGreaterThanOrEqual(-0.001);
      expect(b.min[1]).toBeLessThan(0.01);
      expect(b.max[1]).toBeLessThan(tallest);
      expect(asset.materials).toEqual(materials);
      expect(facts.surfaces.map((x) => x.material).sort()).toEqual([...made.materials].sort());
      expect(new TextDecoder().decode(fileOf(assetId).subarray(0, 4096))).not.toContain('"images"');
    });

    it('has its maps compressed: colour in sRGB, normals in linear UASTC, the rock baked at 512', () => {
      const want: Record<string, [string, number, boolean]> = { 'basic-plants-albedo': ['plants_albedo', 256, true], 'basic-plants-normal': ['plants_normal', 256, false], 'basic-rock-albedo': ['rock_albedo', 512, true], 'basic-rock-normal': ['rock_normal', 512, false] };
      for (const [id, [key, size, srgb]] of Object.entries(want)) {
        const k = readKtx2(fileOf(id))!;
        expect([k.width, k.height], id).toEqual([size, size]);
        expect(SOURCE.textures[key]!.size, id).toEqual([size, size]);
        expect(k.levels.length, id).toBe(Math.log2(size) + 1);
        expect(k.transfer === KTX2_TRANSFER_SRGB, id).toBe(srgb);
        expect(PACK.assets.find((a) => a.assetId === id)!.bytes, id).toBe(SOURCE.textures[key]!.ktx2.bytes);
      }
      const mats = PACK.commands.filter((c) => c.op === 'setMaterial').map((c) => c.args['material'] as MaterialDef).filter((m) => ['basic-bark', 'basic-leaves', 'basic-rock-stone'].includes(m.materialId));
      expect(mats.map((m) => [m.materialId, m.shader, m.textures])).toEqual([
        ['basic-bark', 'standard', { map: 'basic-plants-albedo', normalMap: 'basic-plants-normal' }],
        ['basic-leaves', 'foliage', { map: 'basic-plants-albedo' }],
        ['basic-rock-stone', 'standard', { map: 'basic-rock-albedo', normalMap: 'basic-rock-normal' }],
      ]);
    });
  });

  for (const [assetId, piece, budget] of [['basic-door', 'door', 500], ['basic-window', 'window', 400]] as const) {
  }
});
