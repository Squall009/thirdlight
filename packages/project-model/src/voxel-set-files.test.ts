/**
 * What a voxel set's texture must be, from the texture records' recorded
 * facts: one Problems entry a material and texture that draws flat (not a
 * KTX2, an array, or its chain short), none for a project of single-image
 * KTX2s, whatever their sizes (a map's files may differ in size).
 */
import { describe, expect, it } from 'vitest';

import { ktx2FullChainLevels, voxelSetFileProblemLine, voxelSetFileProblems, voxelSetTextureRefusal, type VoxelSetTextureRecord } from './voxel-set-files';

const tex = (assetId: string, metrics: Record<string, unknown>): VoxelSetTextureRecord => ({ assetId, kind: 'texture', currentVersion: 2, versions: [{ version: 1, metrics: { format: 'png' } }, { version: 2, metrics }] });
const ktx = (assetId: string, size: number, over: Record<string, unknown> = {}): VoxelSetTextureRecord => tex(assetId, { format: 'ktx2', width: size, height: size, levels: ktx2FullChainLevels(size, size), codec: 'uastc', ...over });
const mat = (materialId: string, albedo: string, normal?: string) => ({ materialId, name: materialId.toUpperCase(), voxel: { id: 1, use: 'construction' as const, surfaces: { wall: { albedo, ...(normal !== undefined ? { normal } : {}) } } } });

describe('voxel set files', () => {
  it('a whole chain is every level down to 1 × 1', () => {
    expect([ktx2FullChainLevels(1, 1), ktx2FullChainLevels(16, 16), ktx2FullChainLevels(2048, 512), ktx2FullChainLevels(1000, 1000)]).toEqual([1, 5, 12, 10]);
  });

  it('refuses an image, an array and a short chain, by the current version\'s facts', () => {
    expect(voxelSetTextureRefusal(ktx('a', 512))).toBeNull();
    expect(voxelSetTextureRefusal(tex('b', { format: 'webp', width: 4, height: 4 }))).toBe('is a WEBP image, not a KTX2');
    expect(voxelSetTextureRefusal(ktx('c', 512, { layers: 4 }))).toBe('is a KTX2 texture array of 4 layers, not one image');
    expect(voxelSetTextureRefusal(ktx('d', 512, { levels: 1 }))).toBe('is a KTX2 with 1 of its 10 mip levels (512 × 512 down to 1 × 1)');
    expect(voxelSetTextureRefusal({ assetId: 'e', kind: 'model', currentVersion: 1, versions: [] })).toBe('is not a texture asset');
  });

  it('names each material and texture that draws flat; none for single-image KTX2s of different sizes', () => {
    const assets = [ktx('s1', 512), ktx('s2', 512), ktx('big', 1024), tex('png', { format: 'png', width: 512, height: 512 }), ktx('n1', 256), ktx('n2', 512)];
    const problems = voxelSetFileProblems({ materials: [mat('a', 's1', 'n1'), mat('b', 's2', 'n1'), mat('c', 'big', 'n2'), mat('d', 'png'), { materialId: 'mesh' }], assets });
    expect(problems.map((p) => [p.materialId, p.texture, p.reason])).toEqual([['d', 'png', 'is a PNG image, not a KTX2']]);
    expect(voxelSetFileProblemLine(problems[0]!)).toBe('Voxel material "D" (d) draws flat: texture "png" is a PNG image, not a KTX2; re-import it as a single-image KTX2 with every mip level.');
    // A wide and a tall file, a 256² and a 1,024² beside 512²s: every size is drawn (the pool lays each by its own).
    const wide = tex('wide', { format: 'ktx2', width: 512, height: 256, levels: ktx2FullChainLevels(512, 256), codec: 'uastc' });
    expect(voxelSetFileProblems({ materials: [mat('a', 's1', 'n1'), mat('c', 'big', 'n2'), mat('w', 'wide')], assets: [...assets, wide] })).toEqual([]);
  });
});
