/**
 * The page's voxel looks make the material pool at the quality level's slot
 * size and memory, read at the frame (never as the draws are made), and make
 * it again when the level's density or budget changes; a page with no map
 * files, or no record with a set, makes none. Counts: no GPU, no clock.
 */
import { describe, expect, it } from 'vitest';
import { memoryBudgetBytes, voxelPoolSlotEdge, voxelPoolSlots, type QualityLevelConfig } from '@thirdlight/project-model';

import * as THREE from 'three';

import { placedUse, VOXEL_POOL_UPLOAD_BYTES, voxelPoolUploadBytes, WorldLooks, type WorldLooksHost } from './voxel-world-looks';
import { VOXEL_POOL_MAX_LAYERS } from './voxel-material-levels';
import type { VoxelLookRecord } from './voxel-material-looks';
import type { VoxelSurface } from './voxel-surface';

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
    // No file opened yet: the slots counted at the level's edge (the fewest).
    expect(looks.pool!.stats.slots).toBe(voxelPoolSlots(memoryBudgetBytes(level, 'voxelMaterials'), edge, 1, VOXEL_POOL_MAX_LAYERS));
    // The near material's albedo asked for its quarter and full slots, its normal for its slot (it has no ORM), the
    // albedo once more for its mean.
    expect(asked.sort()).toEqual(['albedo:brick-a', 'albedo:brick-a', 'albedo:brick-a', 'normal:brick-n']);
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

  it('serve the draws of every picture: a texture near any of their eyes is asked for, every surface is given it', () => {
    const wall = (i: number): VoxelLookRecord => ({ materialId: `m${i}`, shader: 'standard', params: {}, voxel: { id: i, use: 'construction', surfaces: { wall: { albedo: `t${i}` } } } }) as unknown as VoxelLookRecord;
    const level = { id: 'low', lighting: 'low' } as unknown as QualityLevelConfig;
    // Materials 1 to 4 stand 100 m apart, and the pool's arrays hold two of them.
    const uses = [1, 2, 3, 4].map((m) => ({ x: m * 100, y: 0, z: 0, radius: 2, materials: [m] }));
    const given: string[] = [];
    const surface = (name: string): VoxelSurface => ({ setTextures: () => void given.push(name), setLooks: () => undefined }) as unknown as VoxelSurface;
    const asked: string[] = [];
    const looks = new WorldLooks({ ...host(() => level, true, asked), maxLayers: () => 2, surfaces: () => [surface('first')], uses: () => ({ eye: [100, 0, 0], uses }) });
    looks.load([1, 2, 3, 4].map(wall));
    // Those that had a slot so far. (Each texture is read once for its mean, whatever is near.)
    const slotted = (): number[] => [1, 2, 3, 4].filter((m) => asked.filter((k) => k === `albedo:t${m}`).length > 1);
    looks.frame(33);
    expect(slotted()).toEqual([1, 2]);
    const beside = looks.beside({ surfaces: () => [surface('second')], uses: () => ({ eye: [400, 0, 0], uses }), meansGiven: () => undefined, applied: () => undefined });
    looks.frame(66);
    expect(slotted()).toEqual([1, 2, 4]);
    // Its draws are given what the first's are, by the one pool, which only its owner makes, streams and counts.
    given.length = 0;
    looks.load([1, 2, 3, 4].map(wall));
    looks.frame(100);
    expect(new Set(given)).toEqual(new Set(['first', 'second']));
    expect([beside.stats(), beside.setLooks([wall(9)]), beside.look === looks.look, beside.ready()]).toEqual([null, false, true, looks.ready()]);
    beside.dispose();
    given.length = 0;
    looks.load([1, 2, 3].map(wall));
    looks.frame(133);
    expect(new Set(given)).toEqual(new Set(['first']));
    expect(looks.pools).toBe(1);
  });

  it('names a refused texture once and a full pool once, with its count, in Problems', async () => {
    const records = [1, 2, 3, 4].map((i) => ({ materialId: `m${i}`, shader: 'standard', params: {}, voxel: { id: i, use: 'construction', surfaces: { wall: { albedo: `t${i}` } } } })) as unknown as VoxelLookRecord[];
    const problems: [string, string][] = [];
    const level = { id: 'low', lighting: 'low' } as unknown as QualityLevelConfig;
    const bad = new Uint8Array([1, 2, 3, 4]);
    const looks = new WorldLooks({
      ...host(() => level, false, []),
      // Every file reads, and none is a KTX2: each refused as unreadable once its slot asks.
      opts: { mapFile: () => Promise.resolve({ parts: [{ offset: 0, byteLength: 4, levels: [0] }], read: () => Promise.resolve(bad) }), residency: { level: () => level } },
      maxLayers: () => 2,
      uses: () => ({ eye: [0, 0, 0], uses: [1, 2, 3, 4].map((m) => ({ x: m * 4, y: 0, z: 0, radius: 2, materials: [m] })) }),
      problem: (code, message) => problems.push([code, message]),
    });
    looks.load(records);
    for (let i = 0; i < 10; i++) {
      looks.frame(i * 33);
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(looks.pool!.stats.slots).toBe(2);
    const full = problems.filter(([c]) => c === 'voxel_pool_full');
    expect(full).toHaveLength(1);
    expect(full[0]![1]).toMatch(/full: 2 near textures past its 2 quarter slots/);
    const refused = problems.filter(([c]) => c === 'voxel_map_refused').map(([, m]) => m);
    expect(refused.length).toBeGreaterThan(0);
    expect(new Set(refused).size).toBe(refused.length);
    expect(refused[0]).toMatch(/voxel albedo texture "t\d" draws its mean colour: its file does not read or transcode/);
  });

  it('gives the pool its bytes a frame from the voxelMaterialUpload slice and the tier\'s bytes a millisecond', () => {
    // Low at its 30 Hz cap: the 4 MiB a frame the pool wrote before the slice; an unknown interval is the slowest cap's.
    expect(voxelPoolUploadBytes('low', 1000 / 30)).toBe(VOXEL_POOL_UPLOAD_BYTES);
    expect(voxelPoolUploadBytes('low', null)).toBe(VOXEL_POOL_UPLOAD_BYTES);
    // A faster cap gives a shorter slice; a faster tier more bytes a millisecond.
    expect(voxelPoolUploadBytes('low', 1000 / 60)).toBe(VOXEL_POOL_UPLOAD_BYTES / 2);
    expect(voxelPoolUploadBytes('high', 1000 / 60)).toBe(VOXEL_POOL_UPLOAD_BYTES);
  });

  it('places a structure grid\'s drawn surfaces where its world draws them (its root\'s yaw and place)', () => {
    const root = new THREE.Object3D();
    root.position.set(100, 5, -20);
    root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const materials = new Uint16Array([7, 9]);
    const u = placedUse({ x: 10, y: 1, z: 0, radius: 3, materials }, root);
    // A quarter turn about up takes +x to −z.
    expect([u.x, u.y, u.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([100, 6, -30]);
    expect(u.radius).toBe(3);
    expect(u.materials).toBe(materials);
  });
});
