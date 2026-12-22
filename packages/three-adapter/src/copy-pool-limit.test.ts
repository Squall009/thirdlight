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
import { InstanceOcclusion } from './occlusion-instances';
import { COPY_FLOATS, poolCopiesLimit } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { wgslRenderer } from './test-wgsl';

const LAYOUT = { stride: 12, argsStride: 15, argsOther: 10, flagSelected: 32, flagNonIndexed: 256, outputField: 7, baseVertexField: 9, firstInstanceField: 10 };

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

  it('a copy set asked past the limit is refused (not listed, its places given back, the host told once); the others are listed', () => {
    const alloc = new RangeAllocator(4096);
    alloc.limit = 20_000;
    const told: string[] = [];
    const u32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Uint32Array(n), 1);
    const host: CopyRowsHost = {
      alloc: (n) => alloc.alloc(n),
      refused: (src, places) => void told.push(`${src.name}:${places}`),
      release: (b, n) => alloc.release(b, n),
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
    expect(occ.adoptCopies(cover('village:thistle', 8192))).toBe(true);
    for (let frame = 0; frame < 3; frame += 1) occ.update([], null);
    const d = occ.diagnostics();
    expect(d.poolCopies).toBeLessThanOrEqual(16_384);
    expect(d.poolRefused).toEqual(['ground cover "village:thistle"']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^copy_pool_limit\|ground cover "village:thistle" was refused 16384 places .* of the 16384 copies the GPU's storage binding limit allows/);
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
