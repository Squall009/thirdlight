/**
 * What a voxel set's texture must be, from the texture records' recorded
 * facts: one Problems entry a material and texture that draws flat (not a
 * KTX2, an array, its chain short, or another size than the map's other
 * textures), none for a project of single-image KTX2s of one size a map.
 */
import { describe, expect, it } from 'vitest';

import { ktx2FullChainLevels, voxelMapSize, voxelSetFileProblemLine, voxelSetFileProblems, voxelSetTextureRefusal, type VoxelSetTextureRecord } from './voxel-set-files';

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

  it('names each material and texture that draws flat, a size other than its map\'s among them; none when all fit', () => {
    const assets = [ktx('s1', 512), ktx('s2', 512), ktx('big', 1024), tex('png', { format: 'png', width: 512, height: 512 }), ktx('n1', 256), ktx('n2', 512)];
    const problems = voxelSetFileProblems({ materials: [mat('a', 's1', 'n1'), mat('b', 's2', 'n1'), mat('c', 'big', 'n2'), mat('d', 'png'), { materialId: 'mesh' }], assets });
    expect(problems.map((p) => [p.materialId, p.texture, p.reason])).toEqual([
      // The albedo map is 512² (two of three); the normal map 256² (two uses of one texture against one of n2: the
      // texture counts once, so a tie, and the larger wins).
      ['a', 'n1', 'is 256 × 256, not the 512 × 512 of the map\'s other textures (one size a map)'],
      ['b', 'n1', 'is 256 × 256, not the 512 × 512 of the map\'s other textures (one size a map)'],
      ['c', 'big', 'is 1024 × 1024, not the 512 × 512 of the map\'s other textures (one size a map)'],
      ['d', 'png', 'is a PNG image, not a KTX2'],
    ]);
    expect(voxelSetFileProblemLine(problems[3]!)).toBe('Voxel material "D" (d) draws flat: texture "png" is a PNG image, not a KTX2; re-import it as a single-image KTX2 with every mip level.');
    expect(voxelSetFileProblems({ materials: [mat('a', 's1', 'n2'), mat('b', 's2', 'n2')], assets })).toEqual([]);
  });

  it('one size a map: most files, a tie the larger area, then the larger width, then height, whatever the order', () => {
    expect(voxelMapSize([])).toBeNull();
    expect(voxelMapSize([[256, 256], [512, 512], [256, 256]])).toEqual([256, 256]);
    expect(voxelMapSize([[256, 256], [512, 512]])).toEqual([512, 512]);
    // Same area, same count: the wider wins, in either order.
    expect(voxelMapSize([[512, 256], [256, 512]])).toEqual([512, 256]);
    expect(voxelMapSize([[256, 512], [512, 256]])).toEqual([512, 256]);
    // The backend's Problems name by the same pick: of a 512 × 256 and a 256 × 512 albedo, the second draws flat.
    const wide = tex('wide', { format: 'ktx2', width: 512, height: 256, levels: ktx2FullChainLevels(512, 256), codec: 'uastc' });
    const tall = tex('tall', { format: 'ktx2', width: 256, height: 512, levels: ktx2FullChainLevels(256, 512), codec: 'uastc' });
    for (const order of [[tall, wide], [wide, tall]]) {
      const problems = voxelSetFileProblems({ materials: [mat('t', 'tall'), mat('w', 'wide')], assets: order });
      expect(problems.map((p) => p.texture)).toEqual(['tall']);
    }
  });
});
