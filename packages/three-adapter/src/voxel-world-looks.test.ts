/**
 * The page's voxel looks ask the host for each map's array at the quality
 * level's texel density read at the next frame (never as the draws are made), and an array made at one density (not streamed)
 * is made again when the level's density changes; the one it replaces is
 * released. The same records at the same density ask for nothing.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { QualityLevelConfig, TextureSlotSet, VoxelTextureMap } from '@thirdlight/project-model';

import { WorldLooks } from './voxel-world-looks';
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
});
