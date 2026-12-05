/**
 * The page's voxel looks ask the host for each map's array at the quality
 * level's texel density read at the next frame (never as the draws are made), and an array made at one density (not streamed)
 * is made again when the level's density changes; the one it replaces is
 * released. The same records at the same density ask for nothing. An
 * editor view's first arrays come from the smallest levels first, the
 * level's replacing them.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { QualityLevelConfig, TextureSlotSet, VoxelTextureMap } from '@thirdlight/project-model';

import { VOXEL_QUICK_TEXEL_DENSITY, WorldLooks } from './voxel-world-looks';
import type { VoxelLookRecord } from './voxel-material-looks';

const RECORDS = [{ materialId: 'brick', shader: 'standard', params: {}, voxel: { id: 15, use: 'construction', surfaces: { wall: { albedo: 'brick-a', normal: 'brick-n' } } } }] as unknown as VoxelLookRecord[];

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('WorldLooks arrays at the level density', () => {
  it('asks at the level density and makes the arrays again when it changes', async () => {
    const asked: [VoxelTextureMap, number][] = [];
    const released: THREE.Texture[] = [];
    let level: QualityLevelConfig = { id: 'low', lighting: 'low', voxelTexelDensity: 128 } as unknown as QualityLevelConfig;
    const looks = new WorldLooks({
      opts: {
        textures: (map: VoxelTextureMap, _set: TextureSlotSet, density: number) => {
          asked.push([map, density]);
          return Promise.resolve(new THREE.CompressedArrayTexture([], 4, 4, 2, THREE.RGBA_BPTC_Format));
        },
        release: (t) => void released.push(t),
        residency: { level: () => level, limit: () => undefined },
      },
      surfaces: () => [],
      disposed: () => false,
      arraysGiven: () => undefined,
      applied: () => undefined,
    });
    looks.load(RECORDS);
    expect(asked).toEqual([]);
    // The first frame reads the level and loads.
    looks.cap();
    await settle();
    expect(asked).toEqual([
      ['albedo', 128],
      ['normal', 128],
    ]);
    looks.load(RECORDS);
    looks.cap();
    await settle();
    expect(asked).toHaveLength(2);
    level = { ...level, voxelTexelDensity: 256 } as QualityLevelConfig;
    looks.cap();
    await settle();
    expect(asked.slice(2)).toEqual([
      ['albedo', 256],
      ['normal', 256],
    ]);
    expect(released).toHaveLength(2);
    expect(looks.arrays?.textures.albedo).not.toBe(released[0]);
  });

  it('an editor view draws its first arrays from the smallest levels, the level\'s following and replacing them', async () => {
    const asked: number[] = [];
    const held: Record<number, () => void> = {};
    const released: THREE.Texture[] = [];
    const made = new Map<number, THREE.Texture[]>();
    const looks = new WorldLooks({
      opts: {
        textures: (_map: VoxelTextureMap, _set: TextureSlotSet, density: number) => {
          asked.push(density);
          const t = new THREE.CompressedArrayTexture([], 4, 4, 2, THREE.RGBA_BPTC_Format);
          made.set(density, [...(made.get(density) ?? []), t]);
          // The level's arrays wait until the test lets them through; the quick ones come at once.
          return density === VOXEL_QUICK_TEXEL_DENSITY ? Promise.resolve(t) : new Promise((r) => (held[asked.length] = () => r(t)));
        },
        release: (t) => void released.push(t),
        texturesQuickFirst: true,
        residency: { level: () => ({ id: 'low', lighting: 'low', voxelTexelDensity: 256 }) as unknown as QualityLevelConfig, limit: () => undefined },
      },
      surfaces: () => [],
      disposed: () => false,
      arraysGiven: () => undefined,
      applied: () => undefined,
    });
    looks.load(RECORDS);
    looks.cap();
    await settle();
    expect([...new Set(asked)].sort((a, b) => a - b)).toEqual([VOXEL_QUICK_TEXEL_DENSITY, 256]);
    expect([looks.quickDraws, looks.arrays?.textures.albedo]).toEqual([1, made.get(VOXEL_QUICK_TEXEL_DENSITY)![0]]);
    for (const go of Object.values(held)) go();
    await settle();
    expect(looks.arrays?.textures.albedo).toBe(made.get(256)![0]);
    expect(released).toEqual(made.get(VOXEL_QUICK_TEXEL_DENSITY));
    // Later sets are not drawn quick first: the view has arrays to keep drawing meanwhile.
    looks.load([{ ...RECORDS[0]!, voxel: { id: 15, use: 'construction', surfaces: { wall: { albedo: 'stone-a' } } } } as unknown as VoxelLookRecord]);
    looks.cap();
    await settle();
    expect(looks.quickDraws).toBe(1);
  });
});
