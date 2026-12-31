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

  it('serve every picture: a texture near any of their eyes is asked for', () => {
    const wall = (i: number): VoxelLookRecord => ({ materialId: `m${i}`, shader: 'standard', params: {}, voxel: { id: i, use: 'construction', surfaces: { wall: { albedo: `t${i}` } } } }) as unknown as VoxelLookRecord;
    const level = { id: 'low', lighting: 'low' } as unknown as QualityLevelConfig;
    // Materials 1 to 4 stand 100 m apart, and the pool's arrays hold two of them.
    const uses = [1, 2, 3, 4].map((m) => ({ x: m * 100, y: 0, z: 0, radius: 2, materials: [m] }));
    const asked: string[] = [];
    let beside: number[][] = [];
    const looks = new WorldLooks({ ...host(() => level, true, asked), maxLayers: () => 2, uses: () => ({ eye: [100, 0, 0], beside, uses }) });
    looks.load([1, 2, 3, 4].map(wall));
    // Those that had a slot so far. (Each texture is read once for its mean, whatever is near.)
    const slotted = (): number[] => [1, 2, 3, 4].filter((m) => asked.filter((k) => k === `albedo:t${m}`).length > 1);
    looks.frame(33);
    expect(slotted()).toEqual([1, 2]);
    beside = [[400, 0, 0]];
    looks.frame(66);
    expect(slotted()).toEqual([1, 2, 4]);
    expect(looks.pools).toBe(1);
  });

  it('tell the pool how sharp the pictures show what is drawn, where in a chunk each material lies, and the largest tile it is laid in', () => {
    const level = { id: 'low', lighting: 'low' } as unknown as QualityLevelConfig;
    const sight = { first: 1000, whole: 2000 };
    const BOX = Uint8Array.of(0, 0, 1, 2, 3, 4, 5, 6);
    let beside: number[][] = [];
    const looks = new WorldLooks({ ...host(() => level, true, []), uses: () => ({ eye: [0, 0, 0], beside, uses: [{ x: 9, y: 0, z: 0, radius: 8, materials: [15], boxes: BOX, from: 4 }], sight }) });
    looks.load(RECORDS);
    looks.frame(0);
    const pool = looks.pool!;
    const told: unknown[] = [];
    pool.frame = (_r, _eye, _v, uses, _now, _bytes, s) => void told.push([uses.map((u) => [u.boxes, u.from]), s]);
    looks.frame(16);
    beside = [[4, 0, 0]];
    looks.frame(33);
    expect(told).toEqual([[[[BOX, 4]], sight], [[[BOX, 4]], sight]]);
    const tiles: number[] = [];
    pool.setFaces = (_faces, tile) => void tiles.push(tile!(15));
    looks.load(RECORDS);
    const laid = RECORDS.map((r) => ({ ...r, voxel: { ...r.voxel, tileMetres: 2 } })) as VoxelLookRecord[];
    looks.setLooks(laid);
    looks.load(laid);
    // (A record that names none is laid in 4 m as built and in 2 m as ground.)
    expect(tiles).toEqual([4, 2]);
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
    const u = placedUse({ x: 10, y: 1, z: 0, radius: 3, materials, boxes: Uint8Array.of(0, 0, 1, 2, 3, 4, 5, 6), from: 8 }, root);
    // A quarter turn about up takes +x to −z.
    expect([u.x, u.y, u.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([100, 6, -30]);
    expect(u.radius).toBe(3);
    expect(u.materials).toBe(materials);
    // Turned, its boxes are not upright any more.
    expect([u.boxes, u.from]).toEqual([undefined, 8]);
  });

  it('reports aheadIn true without map files or faces, and follows the pool once loaded', () => {
    const level = { id: 'low', lighting: 'low' } as unknown as QualityLevelConfig;
    const noFiles = new WorldLooks({
      ...host(() => level, false, []),
      opts: { residency: { level: () => level } },
      maxLayers: () => 4,
      uses: () => null,
      problem: () => undefined,
    });
    expect(noFiles.aheadIn()).toBe(true);

    const looks = new WorldLooks({
      ...host(() => level, false, []),
      opts: { mapFile: () => Promise.resolve(null), residency: { level: () => level } },
      maxLayers: () => 4,
      uses: () => null,
      problem: () => undefined,
    });
    expect(looks.aheadIn()).toBe(true);
    looks.load(RECORDS);
    expect(looks.aheadIn()).toBe(false);
    looks.frame(0);
    expect(looks.aheadIn()).toBe(looks.pool!.aheadIn());
  });
});
