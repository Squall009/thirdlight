/**
 * The page's voxel looks make the material pool at the quality level's slot
 * size and memory, read at the frame (never as the draws are made), and make
 * it again when the level's density or budget changes; a page with no map
 * files, or no record with a set, makes none. Counts: no GPU, no clock.
 */
import { describe, expect, it } from 'vitest';
import { memoryBudgetBytes, voxelPoolSlotEdge, voxelPoolSlots, type QualityLevelConfig } from '@thirdlight/project-model';

import { VOXEL_POOL_MAX_LAYERS, WorldLooks, type WorldLooksHost } from './voxel-world-looks';
import type { VoxelLookRecord } from './voxel-material-looks';

const RECORDS = [{ materialId: 'brick', shader: 'standard', params: {}, voxel: { id: 15, use: 'construction', surfaces: { wall: { albedo: 'brick-a', normal: 'brick-n' } } } }] as unknown as VoxelLookRecord[];

function host(level: () => QualityLevelConfig, files: boolean, asked: string[]): WorldLooksHost {
  return {
    opts: {
      ...(files
        ? {
            mapFile: (map: string, texture: string) => {
              asked.push(`${map}:${texture}`);
              return Promise.resolve(null);
            },
          }
        : {}),
      residency: { level },
    },
    surfaces: () => [],
    renderer: () => null,
    uses: () => ({ eye: [0, 0, 0], uses: [{ x: 0, y: 0, z: 0, radius: 8, materials: [15] }] }),
    meansGiven: () => undefined,
    applied: () => undefined,
  };
}

describe('WorldLooks and the material pool', () => {
  it('makes the pool at the level\'s slot size and memory, again when the density changes, and asks each texture of the near materials', () => {
    let level = { id: 'low', lighting: 'low', voxelTexelDensity: 128 } as unknown as QualityLevelConfig;
    const asked: string[] = [];
    const looks = new WorldLooks(host(() => level, true, asked));
    looks.frame(0);
    // No records yet: nothing made.
    expect(looks.pool).toBeNull();
    looks.load(RECORDS);
    looks.frame(16);
    expect(looks.pools).toBe(1);
    const edge = voxelPoolSlotEdge(128);
    expect(looks.pool!.opts.slotEdge).toBe(edge);
    expect(looks.pool!.opts.slots).toBe(voxelPoolSlots(memoryBudgetBytes(level, 'voxelMaterials'), edge, 1, VOXEL_POOL_MAX_LAYERS));
    // The near material's albedo and normal asked for their slots (it has no ORM), the albedo once more for its mean.
    expect(asked.sort()).toEqual(['albedo:brick-a', 'albedo:brick-a', 'normal:brick-n']);
    looks.frame(33);
    expect(looks.pools).toBe(1);
    level = { ...level, voxelTexelDensity: 256 } as QualityLevelConfig;
    looks.frame(50);
    expect(looks.pools).toBe(2);
    expect(looks.pool!.opts.slotEdge).toBe(voxelPoolSlotEdge(256));
  });

  it('makes no pool on a page with no map files', () => {
    const looks = new WorldLooks(host(() => ({ id: 'low', lighting: 'low' }) as unknown as QualityLevelConfig, false, []));
    looks.load(RECORDS);
    looks.frame(0);
    expect(looks.pool).toBeNull();
    expect(looks.stats()).toBeNull();
  });
});
