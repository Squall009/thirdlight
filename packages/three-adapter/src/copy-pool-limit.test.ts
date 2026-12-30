/**
 * The instance pools stay within the device's storage binding limit: a pool asked past a (fake) limit refuses the
 * places instead of growing, and the refused set is named once (diagnostics and a Problem) and not drawn, while
 * the others keep theirs. Counts only; no GPU.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { StorageBufferAttribute } from 'three/webgpu';

import { CopyRowsTable, type CopyRowsHost, type CopyRowsSource } from './copy-rows';
import { COPY_LEVELS_LIMIT_PROBLEM, COPY_STATE_LEVELS } from './copy-rows-rule';
import { LodTuning } from './lod-switch';
import { COPY_ROWS_LAYOUT as LAYOUT } from './occlusion-dispatches';
import { InstanceOcclusion } from './occlusion-instances';
import { COPY_BYTES, COPY_FLOATS, LARGE_SCENE_COPIES, largeScenePools, PLACE_BYTES, poolCopiesLimit } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { wgslRenderer } from './test-wgsl';

/** A cover set of `count` places with one level (its places: the copies and one list). */
function cover(name: string, count: number): CopyRowsSource {
  return {
    name,
    count,
    groups: [{ distances: [0], culls: false }],
    meshes: [{ mesh: new THREE.Mesh(new THREE.BoxGeometry()), group: 0, level: 0, near: false, staticAll: false }],
    copiesVersion: 1,
    writeCopies: () => null,
    cover: { reach: 50, steps: [] } as never,
    world: new THREE.Matrix4(),
    modelReach: 1,
    modelCentre: [0, 0, 0],
    density: null,
    nearReach: null,
    blockLevels: () => null,
    tuning: new LodTuning(),
    vertexReach: () => 0,
    shown: () => true,
    released: () => undefined,
  };
}

describe('the instance pools within the device binding limit', () => {
  it('the limit is the storage binding (or buffer) size over a copy’s matrix bytes', () => {
    expect(poolCopiesLimit({ maxStorageBufferBindingSize: 134_217_728, maxBufferSize: 268_435_456 })).toBe(134_217_728 / (COPY_FLOATS * 4));
    expect(poolCopiesLimit({ maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 1 << 28 })).toBe((1 << 28) / (COPY_FLOATS * 4));
    expect(poolCopiesLimit(null)).toBe(Number.POSITIVE_INFINITY);
  });

  it('a range that fits only past the limit is refused and the pool does not grow; one that fits grows it up to the limit', () => {
    const a = new RangeAllocator(4096);
    a.limit = 10_000;
    expect(a.alloc(5000)).toBe(0);
    expect(a.size).toBe(8192);
    expect(a.alloc(3000)).toBe(5000);
    expect(a.alloc(3000)).toBe(-1);
    expect(a.size).toBe(8192);
    // A smaller one still fits: the pool grows, but only to the limit (not to the doubling).
    expect(a.alloc(1800)).toBe(8000);
    expect(a.size).toBe(10_000);
    expect(a.alloc(1)).toBe(9800);
    expect(a.alloc(201)).toBe(-1);
  });

  it('room reserved at once grows the pool one time, and leaves the ranges in use where they are', () => {
    const a = new RangeAllocator(4096);
    expect(a.alloc(4000)).toBe(0);
    a.reserve(50);
    expect(a.size).toBe(4096);
    a.reserve(100_000);
    const { size } = a;
    expect(size).toBeGreaterThanOrEqual(104_000);
    const at = Array.from({ length: 100 }, () => a.alloc(1000));
    expect(a.size).toBe(size);
    expect(new Set(at).size).toBe(100);
    expect(Math.min(...at)).toBeGreaterThanOrEqual(4000);
    a.limit = size;
    a.reserve(1_000_000);
    expect(a.size).toBe(size);
  });

  it('a copy set asked past the limit is refused (not listed, its places given back, the host told once); the others are listed', () => {
    const alloc = new RangeAllocator(4096);
    alloc.limit = 20_000;
    const copies = new RangeAllocator(4096);
    copies.limit = 20_000;
    const table_ = new RangeAllocator(64);
    const told: string[] = [];
    const u32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Uint32Array(n), 1);
    const host: CopyRowsHost = {
      alloc: (n) => alloc.alloc(n),
      refused: (src, places) => void told.push(`${src.name}:${places}`),
      release: (b, n) => alloc.release(b, n),
      allocCopies: (n) => copies.alloc(n),
      releaseCopies: (b, n) => copies.release(b, n),
      takeRows: (n) => table_.alloc(n),
      giveRows: (at, n) => table_.release(at, n),
      matrices: new StorageBufferAttribute(new Float32Array(16), 4),
      spheres: new StorageBufferAttribute(new Float32Array(4), 4),
      visible: u32(1),
      slots: u32(1),
      lists: u32(3),
      dirtyMatrices: () => undefined,
      zeroVisible: () => undefined,
    };
    const table = new CopyRowsTable({ compute: () => undefined } as never, host, LAYOUT);
    const small = cover('dressing:grass', 4096);
    const big = cover('dressing:fern', 8192);
    table.adopt(small);
    table.adopt(big);
    for (let frame = 0; frame < 3; frame += 1) {
      const rows: unknown[] = [];
      table.list(rows, () => true);
      // The small set: its copies and its list (2 × 4096 places); the big one would need 2 × 8192 more.
      expect(rows).toHaveLength(1);
      expect(alloc.size).toBeLessThanOrEqual(20_000);
    }
    expect(told).toEqual(['dressing:fern:16384']);
    expect(table.refusedSets()).toEqual(['dressing:fern']);
    // Room made (the small set gone): the big one fits and is listed.
    table.forget(small);
    const rows: unknown[] = [];
    table.list(rows, () => true);
    expect(rows).toHaveLength(1);
    expect(table.refusedSets()).toEqual([]);
  });

  it('the culled table reads the device’s limit and names a refused cover once, as a Problem and in its diagnostics', () => {
    const renderer = wgslRenderer();
    // The fake device: a binding limit of 16,384 copies (1 MiB of matrices).
    (renderer as unknown as { backend: { device: unknown } }).backend.device = { limits: { maxStorageBufferBindingSize: 16_384 * COPY_FLOATS * 4, maxBufferSize: 1 << 30 } };
    const problems: string[] = [];
    const occ = new InstanceOcclusion(renderer, { drawing: 0, firstPass: () => true }, undefined, (code, message) => problems.push(`${code}|${message}`));
    expect(occ.diagnostics().poolLimit).toBe(16_384);
    expect(occ.adoptCopies(cover('village:nettles', 4096))).toBe(true);
    expect(occ.adoptCopies(cover('village:thistle', 13_000))).toBe(true);
    for (let frame = 0; frame < 3; frame += 1) occ.update([], null);
    const d = occ.diagnostics();
    expect(d.poolCopies).toBeLessThanOrEqual(16_384);
    expect(d.poolRefused).toEqual(['ground cover "village:thistle"']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^copy_pool_limit\|ground cover "village:thistle" was refused 26000 places .* of the 16384 copies the GPU's storage binding limit allows/);
    occ.dispose();
  });

  it('makes room once for every set that waits, keeps what was written as it grows, and builds no pass again', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const inner = occ as unknown as { pools: { copies: number; places: number; matrices: StorageBufferAttribute; lists: StorageBufferAttribute }; generation: number };
    let writes = 0;
    const set = (name: string, count: number): CopyRowsSource => ({
      ...cover(name, count),
      writeCopies: (target, at) => {
        writes += 1;
        target.fill(count, at * COPY_FLOATS, (at + count) * COPY_FLOATS);
        return null;
      },
    });
    const first = set('first', 1000);
    occ.adoptCopies(first);
    occ.update([], null);
    const before = inner.pools;
    const generation = inner.generation;
    expect(writes).toBe(1);
    // Many sets at once, well past several doublings of the pools: grown one time.
    for (let i = 0; i < 40; i += 1) occ.adoptCopies(set(`set ${i}`, 3000 + i));
    occ.update([], null);
    expect(inner.generation).toBe(generation + 1);
    expect(inner.pools.copies).toBeGreaterThanOrEqual(121_000);
    expect(inner.pools.matrices).not.toBe(before.matrices);
    // The first set's copies came along as they were: only the new ones were written.
    expect(writes).toBe(41);
    const at = occ.copySets.rowOf(first, first.meshes[0]!.mesh)!.copies;
    expect(Array.from((inner.pools.matrices.array as Float32Array).subarray(at * COPY_FLOATS, at * COPY_FLOATS + 3))).toEqual([1000, 1000, 1000]);
    // Nothing more to place: nothing grows.
    occ.update([], null);
    expect(inner.generation).toBe(generation + 1);
    occ.dispose();
  });

  it('a large scene gets a share of what its graphics card has, and no more than a scene can need', () => {
    const GIB = 1024 ** 3;
    const bytes = (gib: number): number => {
      const { copies, places } = largeScenePools(gib * GIB);
      expect(places).toBe(2 * copies);
      return copies * COPY_BYTES + places * PLACE_BYTES;
    };
    expect(bytes(6) / (6 * GIB)).toBeCloseTo(1 / 48, 5);
    expect(bytes(3)).toBeLessThan(bytes(6));
    // Twice as much, or a hundred times: the most they get.
    expect(bytes(24)).toBe(bytes(2400));
    expect(bytes(24)).toBeLessThanOrEqual(256 * 1024 ** 2);
  });

  it('makes a large scene’s room in one step, once; a small scene, and one on a machine nothing is known of, grow as they fill', () => {
    const filled = (copies: number, gameBytes: number | null, limit?: number) => {
      let asks = 0;
      const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true }, undefined, undefined, limit, true, () => ((asks += 1), gameBytes));
      const inner = occ as unknown as { generation: number; copyRows: CopyRowsTable };
      const { drawTable } = inner.copyRows;
      occ.adoptCopies(cover('meadow', copies));
      occ.update([], null);
      const { poolCopies: before } = occ.diagnostics();
      const { generation } = inner;
      occ.update([], null);
      const { poolCopies, poolPlaces } = occ.diagnostics();
      const grew = inner.generation - generation;
      const buffers = (): number => inner.generation + drawTable.version + drawTable.rangeVersion + drawTable.staticVersion;
      const made = buffers();
      // More of it, within the room, in many sets: no buffer is made again.
      if (grew > 0) for (let i = 0; i < 200; i += 1) occ.adoptCopies(cover(`wood ${i}`, copies / 100));
      occ.update([], null);
      occ.update([], null);
      const after = { grewAgain: buffers() - made };
      occ.dispose();
      return { before, poolCopies, poolPlaces, grew, asks, ...after };
    };
    const card = 24 * 1024 ** 3;
    const room = largeScenePools(card);
    const large = LARGE_SCENE_COPIES / 2 + 1;
    expect(filled(large, card)).toMatchObject({ poolCopies: room.copies, poolPlaces: room.places, grew: 2, grewAgain: 0, asks: 1 });
    const small = filled(1000, card);
    expect(small).toMatchObject({ poolCopies: small.before, grew: 0 });
    const unknown = filled(large, null);
    expect(unknown).toMatchObject({ poolCopies: unknown.before, grew: 0 });
    // Not past what the device binds.
    expect(filled(large, card, 200_000)).toMatchObject({ poolCopies: 200_000, poolPlaces: 200_000 });
  });

  it('keeps the copies a set has once however many lists it is in', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const levels = 6;
    const many = {
      ...cover('leaves', 30_000),
      groups: [{ distances: Array.from({ length: levels }, (_, l) => l * 10), culls: false }],
      meshes: Array.from({ length: levels }, (_, l) => ({ mesh: new THREE.Mesh(new THREE.BoxGeometry()), group: 0, level: l, near: false, staticAll: false })),
    };
    occ.adoptCopies(many);
    occ.update([], null);
    const d = occ.diagnostics();
    // Once, and the room the pool keeps ahead of its growth: not once a list.
    expect(d.poolCopies).toBeLessThanOrEqual(2 * 30_000);
    expect(d.poolPlaces).toBeGreaterThanOrEqual((levels + 1) * 30_000);
    occ.dispose();
  });

  it('names a copy set whose level chain is longer than a copy\'s state holds once, as a Problem, and still draws it', () => {
    const problems: string[] = [];
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true }, undefined, (code, message) => problems.push(`${code}|${message}`));
    const levels = COPY_STATE_LEVELS + 1;
    const meshes = Array.from({ length: levels }, (_, l) => ({ mesh: new THREE.Mesh(new THREE.BoxGeometry()), group: 0, level: l, near: false, staticAll: false }));
    // Stored copies, not ground cover (no cover's places).
    const base = cover('tower', 64);
    delete (base as { cover?: unknown }).cover;
    const chain = { ...base, groups: [{ distances: Array.from({ length: levels }, (_, l) => l * 10), culls: false }], meshes };
    expect(occ.adoptCopies(chain)).toBe(true);
    for (let frame = 0; frame < 2; frame += 1) occ.update([], null);
    expect(problems).toEqual([`${COPY_LEVELS_LIMIT_PROBLEM}|copy set "tower" has ${levels} levels of detail; copies draw at most ${COPY_STATE_LEVELS}, so its first ${COPY_STATE_LEVELS} are drawn and the last of them stands in for the rest (fewer \`_LOD<n>\` levels in its model)`]);
    expect(occ.diagnostics().poolRefused).toEqual([]);
    occ.dispose();
  });
});
