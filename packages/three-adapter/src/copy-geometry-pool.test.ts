import * as THREE from 'three';
import { StorageBufferAttribute } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';

import {
  COPY_POOL_CHUNK_INDICES,
  COPY_POOL_CHUNK_KEY,
  COPY_POOL_CHUNK_VERTICES,
  CopyGeometryPools,
  describeGeometryLayout,
  geometryLayoutKey,
  type CopyGeometryPoolLease,
  type CopyGeometryUploadRange,
} from './copy-geometry-pool';
import { CopyRowsTable, type CopyRowsHost } from './copy-rows';
import { COPY_ROWS_ATTRIBUTE } from './copy-rows-draw';
import { trackRenderer } from './dispose';
import { COPY_ROWS_LAYOUT as LAYOUT } from './occlusion-dispatches';
import { RangeAllocator } from './range-allocator';
import { WIND_STILL_ATTRIBUTE } from './wind-reach';

function makeIndexedGeo(
  vertices: number,
  indices: number,
  opts: {
    withUv?: boolean;
    uint32?: boolean;
    normalizedNormal?: boolean;
    seed?: number;
    aliasAttr?: string;
  } = {},
): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const seed = opts.seed ?? 1;
  const pos = new Float32Array(vertices * 3);
  for (let i = 0; i < pos.length; i += 1) pos[i] = seed + i * 0.25;
  const posAttr = new THREE.BufferAttribute(pos, 3);
  g.setAttribute('position', posAttr);

  const norm = new Float32Array(vertices * 3);
  for (let i = 0; i < vertices; i += 1) {
    norm[i * 3] = 0;
    norm[i * 3 + 1] = 1;
    norm[i * 3 + 2] = 0;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(norm, 3, opts.normalizedNormal ?? false));

  if (opts.withUv === true) {
    const uv = new Float32Array(vertices * 2);
    for (let i = 0; i < uv.length; i += 1) uv[i] = (i % 7) / 7;
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }

  if (opts.aliasAttr !== undefined) {
    g.setAttribute(opts.aliasAttr, posAttr);
  }

  const idx = opts.uint32 === true ? new Uint32Array(indices) : new Uint16Array(indices);
  for (let i = 0; i < indices; i += 1) idx[i] = i % vertices;
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

function makeHost(): CopyRowsHost {
  const alloc = new RangeAllocator(256);
  const copies = new RangeAllocator(256);
  const rows = new RangeAllocator(64);
  const u32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Uint32Array(n), 1);
  return {
    alloc: (n) => alloc.alloc(n),
    release: (b, n) => alloc.release(b, n),
    allocCopies: (n) => copies.alloc(n),
    releaseCopies: (b, n) => copies.release(b, n),
    takeRows: (n) => rows.alloc(n),
    giveRows: (at, n) => rows.release(at, n),
    matrices: new StorageBufferAttribute(new Float32Array(256 * 16), 4),
    spheres: new StorageBufferAttribute(new Float32Array(256 * 4), 4),
    visible: u32(256),
    slots: u32(256),
    lists: u32(1 + 256 * 2),
    dirtyMatrices: () => undefined,
    zeroVisible: () => undefined,
  };
}

describe('copy geometry pools', () => {
  it('places 12 unique mesh levels once across 60 rows over 2 materials and 2 layouts (2 pools)', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 256, chunkIndices: 512 });
    const matA = new THREE.MeshStandardMaterial();
    const matB = new THREE.MeshStandardMaterial();
    const mats = [matA, matB];

    // 4 models × 3 levels = 12 unique geometries:
    // models 0,1 use matA (model 0 layout 0, model 1 layout 1)
    // models 2,3 use matB (model 2 layout 0, model 3 layout 1)
    const entries: Array<{ mat: THREE.Material; geo: THREE.BufferGeometry }> = [];
    for (let m = 0; m < 4; m += 1) {
      const mat = mats[m < 2 ? 0 : 1]!;
      const withUv = m % 2 === 1;
      for (let l = 0; l < 3; l += 1) {
        entries.push({ mat, geo: makeIndexedGeo(4 + l, 6 + l * 3, { withUv, seed: m * 10 + l }) });
      }
    }

    // 5 sets × 12 mesh levels = 60 row leases; layout-only pooling shares chunks across materials.
    const leases: CopyGeometryPoolLease[] = [];
    for (let set = 0; set < 5; set += 1) {
      for (const e of entries) leases.push(pools.acquire(e.geo));
    }

    const stats = pools.stats();
    expect(stats.pools).toBe(2);
    expect(stats.poolChunks).toBe(2);
    expect(stats.poolTotalPlacements).toBe(12);
    expect(stats.poolLivePlacements).toBe(12);
    expect(stats.poolLiveRefs).toBe(60);

    // Every unique level has refCount 5, and all 5 leases for it share exact offsets.
    for (let i = 0; i < 12; i += 1) {
      const first = leases[i]!;
      expect(first.placement.refCount).toBe(5);
      for (let set = 1; set < 5; set += 1) {
        const other = leases[set * 12 + i]!;
        expect(other.placement).toBe(first.placement);
        expect(other.firstIndex).toBe(first.firstIndex);
        expect(other.baseVertex).toBe(first.baseVertex);
      }
    }

    // Releasing one set keeps all 12 placements alive (refCount 4 each).
    for (let i = 0; i < 12; i += 1) leases[i]!.release();
    // Second release on the same lease is a no-op.
    leases[0]!.release();
    expect(pools.stats().poolLiveRefs).toBe(48);
    expect(pools.stats().poolLivePlacements).toBe(12);

    // Releasing remaining sets disposes every empty chunk and empties all pools.
    for (let i = 12; i < leases.length; i += 1) leases[i]!.release();
    const after = pools.stats();
    expect(after.pools).toBe(0);
    expect(after.poolChunks).toBe(0);
    expect(after.poolBytes).toBe(0);
    expect(after.poolFree).toBe(0);
    expect(after.poolLivePlacements).toBe(0);
    expect(after.poolLiveRefs).toBe(0);
    expect(after.poolTotalPlacements).toBe(12);
  });

  it('reuses freed ranges when the last user drops and coalesces adjacent free blocks', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 16, chunkIndices: 36 });
    const geoA = makeIndexedGeo(4, 6, { seed: 1 });
    const geoB = makeIndexedGeo(4, 6, { seed: 2 });
    const geoC = makeIndexedGeo(4, 6, { seed: 3 });

    const leaseA = pools.acquire(geoA);
    const leaseB = pools.acquire(geoB);
    const leaseC = pools.acquire(geoC);
    const freeFull = pools.stats().poolFree;
    expect(pools.stats().poolChunks).toBe(1);

    // Release A and B (adjacent [0,4) and [4,8)); chunk stays alive because C is live.
    leaseA.release();
    leaseB.release();
    expect(pools.stats().poolChunks).toBe(1);
    expect(pools.stats().poolFree).toBeGreaterThan(freeFull);

    // New mesh of 8 vertices and 12 indices must coalesce into [0,8) without allocating a second chunk.
    const geoBig = makeIndexedGeo(8, 12, { seed: 9 });
    const leaseBig = pools.acquire(geoBig);
    expect(pools.stats().poolChunks).toBe(1);
    expect(leaseBig.baseVertex).toBe(0);
    expect(leaseBig.firstIndex).toBe(0);
    expect(pools.stats().poolFree).toBe(freeFull);

    // Verify copied position data matches geoBig at offset 0.
    const chunkPos = leaseBig.chunk.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(Array.from((chunkPos.array as Float32Array).subarray(0, 8 * 3))).toEqual(
      Array.from(geoBig.getAttribute('position').array as Float32Array),
    );

    // Release both -> empty chunk disposed.
    leaseBig.release();
    leaseC.release();
    expect(pools.stats().poolChunks).toBe(0);
  });

  it('frees an emptied chunk\'s buffers on every renderer: the draws that shared them never do', () => {
    const freed: unknown[] = [];
    const untrack = trackRenderer({ _attributes: { delete: (a: unknown) => void freed.push(a) } });
    const pools = new CopyGeometryPools({ chunkVertices: 16, chunkIndices: 24 });
    const one = pools.acquire(makeIndexedGeo(4, 6, { withUv: true, seed: 1 }));
    const two = pools.acquire(makeIndexedGeo(4, 6, { withUv: true, seed: 2 }));
    const { geometry } = one.chunk;
    const buffers = [...Object.values(geometry.attributes), geometry.index];
    one.release();
    expect(freed).toEqual([]);
    two.release();
    untrack();
    expect(freed.length).toBe(4);
    expect(new Set(freed)).toEqual(new Set(buffers));
  });

  it('adds a new chunk on growth and uploads only the new mesh range', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 8, chunkIndices: 12 });
    const geo1 = makeIndexedGeo(6, 9, { seed: 1 });
    const geo2 = makeIndexedGeo(5, 6, { seed: 2 });

    const lease1 = pools.acquire(geo1);
    const chunk1 = lease1.chunk;
    const chunk1UploadsAfterFirst = chunk1.uploadCount;
    const flushed1: Array<{ chunk: unknown; range: CopyGeometryUploadRange }> = [];
    pools.flushUploads((chunk, range) => flushed1.push({ chunk, range }));
    expect(flushed1.length).toBe(3); // position, normal, index
    expect(flushed1.every((f) => f.chunk === chunk1)).toBe(true);

    // Second mesh does not fit in chunk1 (6 + 5 > 8 vertices) -> grows by adding chunk2.
    const lease2 = pools.acquire(geo2);
    const chunk2 = lease2.chunk;
    expect(chunk2).not.toBe(chunk1);
    expect(pools.stats().poolChunks).toBe(2);
    expect(chunk1.uploadCount).toBe(chunk1UploadsAfterFirst);
    expect(chunk1.pendingUploadCount).toBe(0);

    const flushed2: Array<{ chunk: unknown; range: CopyGeometryUploadRange }> = [];
    pools.flushUploads((chunk, range) => flushed2.push({ chunk, range }));
    expect(flushed2.length).toBe(3); // only geo2's position, normal, index
    expect(flushed2.every((f) => f.chunk === chunk2)).toBe(true);

    const byName = new Map(flushed2.map((f) => [f.range.name, f.range]));
    expect(byName.get('position')).toMatchObject({
      offset: 0,
      count: 5 * 3,
      byteOffset: 0,
      byteLength: 5 * 3 * 4,
    });
    expect(byName.get('normal')).toMatchObject({
      offset: 0,
      count: 5 * 3,
      byteOffset: 0,
      byteLength: 5 * 3 * 4,
    });
    expect(byName.get('index')).toMatchObject({
      offset: 0,
      count: 6,
      byteOffset: 0,
      byteLength: 6 * 2,
    });

    // Verify releasing chunk1's only mesh disposes chunk1 while keeping chunk2 live.
    const disposeSpy1 = vi.spyOn(chunk1.geometry, 'dispose');
    lease1.release();
    expect(disposeSpy1).toHaveBeenCalledTimes(1);
    expect(chunk1.disposed).toBe(true);
    expect(chunk1.geometry.userData[COPY_POOL_CHUNK_KEY]).toBeUndefined();
    expect(pools.stats().poolChunks).toBe(1);
    expect(chunk2.disposed).toBe(false);

    pools.dispose();
  });

  it('has the GPU make a chunk\'s room and sends the meshes in it; a chunk that is one mesh is sent whole', () => {
    /** The bytes of each buffer the GPU makes empty. */
    const made: number[] = [];
    const known = new Map<object, { version?: number; buffer?: object }>();
    const get = (a: object): { version?: number; buffer?: object } => known.get(a) ?? (known.set(a, {}), known.get(a)!);
    const renderer = {
      _attributes: { has: (a: object) => known.has(a), get, update: (a: { version: number }) => void (get(a).version ??= a.version) },
      backend: { isWebGPUBackend: true, has: (a: object) => known.has(a), get, device: { createBuffer: (d: { size: number }) => (made.push(d.size), {}) } },
    };
    const pools = new CopyGeometryPools({ chunkVertices: 100, chunkIndices: 300 });
    const first = pools.acquire(makeIndexedGeo(60, 90, { seed: 1 }));
    pools.sendBy(renderer);
    // Positions, normals and indices, a hundred vertices and three hundred small indices.
    expect(made).toEqual([1200, 1200, 600]);
    const waiting = (l: typeof first): number[][] => Object.values(l.chunk.geometry.attributes).map((a) => (a as THREE.BufferAttribute).updateRanges.map((u) => u.count));
    expect(waiting(first)).toEqual([[180], [180]]);
    // One more in it makes no buffer, one that finds no room in it does; what is written waits in the ranges, for the draws.
    pools.acquire(makeIndexedGeo(20, 30, { seed: 2 }));
    pools.sendBy(renderer);
    expect([made.length, waiting(first)]).toEqual([3, [[180, 60], [180, 60]]]);
    pools.acquire(makeIndexedGeo(50, 60, { seed: 3 }));
    pools.sendBy(renderer);
    expect(made.length).toBe(6);
    const whole = pools.acquire(makeIndexedGeo(400, 600, { seed: 4 }));
    pools.sendBy(renderer);
    expect([whole.chunk.dedicated, made.length]).toEqual([true, 6]);
    pools.dispose();
  });

  it('keeps one empty chunk where it is asked for a spare: a large mesh made again finds the last one\'s place', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 8, chunkIndices: 12, spare: true });
    let lease = pools.acquire(makeIndexedGeo(8, 12, { seed: 1 }));
    const chunks = new Set([lease.chunk]);
    // The new one comes before the old one goes.
    for (let seed = 2; seed < 8; seed += 1) {
      const next = pools.acquire(makeIndexedGeo(8, 12, { seed }));
      lease.release();
      lease = next;
      chunks.add(lease.chunk);
    }
    expect(chunks.size).toBe(2);
    expect([...chunks].map((c) => c.disposed)).toEqual([false, false]);
    // One spare is enough: the next that falls empty goes.
    const more = pools.acquire(makeIndexedGeo(8, 12, { seed: 9 }));
    lease.release();
    more.release();
    expect(pools.stats().poolChunks).toBe(1);
    pools.dispose();
    expect([...chunks].every((c) => c.disposed)).toBe(true);
  });

  it('grows in ever larger chunks where it may: as large as all it has, up to so many times the standard one', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 8, chunkIndices: 12, grows: 4 });
    const fill = (from: number, n: number): number[] => {
      const seen = new Set<number>();
      const sizes: number[] = [];
      for (let seed = from; seed < from + n; seed += 1) {
        const { chunk } = pools.acquire(makeIndexedGeo(8, 12, { seed }));
        if (seen.has(chunk.id)) continue;
        seen.add(chunk.id);
        sizes.push(chunk.vertexCapacity / 8);
        expect(chunk.indexCapacity / 12).toBe(sizes.at(-1));
      }
      return sizes;
    };
    expect(fill(1, 12)).toEqual([1, 1, 2, 4, 4]);
    // One of its own size is no measure of the others'.
    pools.acquire(makeIndexedGeo(80, 12, { seed: 50 }));
    expect(fill(51, 1)).toEqual([4]);
    pools.dispose();
  });

  it('places an oversized mesh in a dedicated chunk of its own and disposes it when released', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 8, chunkIndices: 12 });
    const small = makeIndexedGeo(4, 6, { seed: 1 });
    const huge = makeIndexedGeo(20, 30, { seed: 2 });

    const smallLease = pools.acquire(small);
    const hugeLease = pools.acquire(huge);
    expect(hugeLease.chunk).not.toBe(smallLease.chunk);
    expect(hugeLease.chunk.dedicated).toBe(true);
    expect(hugeLease.chunk.vertexCapacity).toBe(20);
    expect(hugeLease.chunk.indexCapacity).toBe(30);
    expect(pools.stats().poolChunks).toBe(2);

    // Another small mesh fits in the standard chunk, not the dedicated one.
    const small2 = makeIndexedGeo(4, 6, { seed: 3 });
    const small2Lease = pools.acquire(small2);
    expect(small2Lease.chunk).toBe(smallLease.chunk);
    expect(small2Lease.baseVertex).toBe(4);
    expect(small2Lease.firstIndex).toBe(6);

    const disposeHuge = vi.spyOn(hugeLease.chunk.geometry, 'dispose');
    hugeLease.release();
    expect(disposeHuge).toHaveBeenCalledTimes(1);
    expect(pools.stats().poolChunks).toBe(1);

    pools.dispose();
  });

  it('separates Uint16, Uint32, non-indexed, normalized, and wind-marked layouts, and shares aliased buffers', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 32, chunkIndices: 64 });
    const g16 = makeIndexedGeo(4, 6);
    const g32 = makeIndexedGeo(4, 6, { uint32: true });
    const gNorm = makeIndexedGeo(4, 6, { normalizedNormal: true });
    const gNonIdx = new THREE.BufferGeometry();
    gNonIdx.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    const gWind = makeIndexedGeo(4, 6, { aliasAttr: WIND_STILL_ATTRIBUTE });
    const gCopy = makeIndexedGeo(4, 6, { aliasAttr: COPY_ROWS_ATTRIBUTE });

    expect(geometryLayoutKey(g16)).not.toBe(geometryLayoutKey(g32));
    expect(geometryLayoutKey(g16)).not.toBe(geometryLayoutKey(gNorm));
    expect(geometryLayoutKey(g16)).not.toBe(geometryLayoutKey(gNonIdx));
    expect(geometryLayoutKey(g16)).not.toBe(geometryLayoutKey(gWind));
    expect(geometryLayoutKey(gWind)).not.toBe(geometryLayoutKey(gCopy));

    // Aliased marker attributes share the position buffer (no duplicate vertex bytes).
    const baseLayout = describeGeometryLayout(g16);
    const windLayout = describeGeometryLayout(gWind);
    expect(windLayout.vertexBytes).toBe(baseLayout.vertexBytes);
    expect(windLayout.attributes.find((a) => a.name === WIND_STILL_ATTRIBUTE)?.aliasOf).toBe('position');

    const leases = [g16, g32, gNorm, gNonIdx, gWind, gCopy].map((g) => pools.acquire(g));
    expect(pools.stats().pools).toBe(6);

    // Uint16 and Uint32 keep their exact index array types in their chunk geometries.
    expect(leases[0]!.chunk.geometry.index?.array).toBeInstanceOf(Uint16Array);
    expect(leases[1]!.chunk.geometry.index?.array).toBeInstanceOf(Uint32Array);
    expect(leases[3]!.chunk.geometry.index).toBeNull();
    expect(leases[3]!.indexed).toBe(false);
    expect(leases[4]!.chunk.geometry.getAttribute(WIND_STILL_ATTRIBUTE)).toBe(leases[4]!.chunk.geometry.getAttribute('position'));

    for (const l of leases) l.release();
    expect(pools.stats().pools).toBe(0);
  });

  it('respects geometry drawRange and copies interleaved attributes', () => {
    const pools = new CopyGeometryPools({ chunkVertices: 16, chunkIndices: 32 });

    const buf = new THREE.InterleavedBuffer(
      new Float32Array([
        1, 2, 3, 10, 20,
        4, 5, 6, 30, 40,
        7, 8, 9, 50, 60,
      ]),
      5,
    );
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.InterleavedBufferAttribute(buf, 3, 0));
    geo.setAttribute('uv', new THREE.InterleavedBufferAttribute(buf, 2, 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 0]), 1));
    geo.setDrawRange(3, 3);

    const lease = pools.acquire(geo);
    expect(lease.firstIndex).toBe(3);
    expect(lease.indexCount).toBe(3);
    expect(lease.baseVertex).toBe(0);
    expect(lease.vertexCount).toBe(3);

    const dstPos = lease.chunk.geometry.getAttribute('position') as THREE.BufferAttribute;
    const dstUv = lease.chunk.geometry.getAttribute('uv') as THREE.BufferAttribute;
    expect(Array.from((dstPos.array as Float32Array).subarray(0, 9))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(Array.from((dstUv.array as Float32Array).subarray(0, 6))).toEqual([10, 20, 30, 40, 50, 60]);

    pools.dispose();
  });

  it('exposes poolBytes, poolFree, and poolChunks in CopyRowsTable diagnostics and disposes cleanly', () => {
    const renderer = { compute: () => undefined, getArrayBufferAsync: () => new Promise(() => undefined) } as never;
    const table = new CopyRowsTable(renderer, makeHost(), LAYOUT);
    const empty = table.diagnostics();
    expect(empty.poolBytes).toBe(0);
    expect(empty.poolFree).toBe(0);
    expect(empty.poolChunks).toBe(0);

    const geo = makeIndexedGeo(4, 6);
    const lease = table.geometryPools.acquire(geo);
    const live = table.diagnostics();
    const expectedBytes = COPY_POOL_CHUNK_VERTICES * (3 * 4 + 3 * 4) + COPY_POOL_CHUNK_INDICES * 2;
    const usedBytes = 4 * (3 * 4 + 3 * 4) + 6 * 2;
    expect(live.poolChunks).toBe(1);
    expect(live.poolBytes).toBe(expectedBytes);
    expect(live.poolFree).toBe(expectedBytes - usedBytes);

    const disposeSpy = vi.spyOn(lease.chunk.geometry, 'dispose');
    table.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(table.diagnostics()).toMatchObject({ poolBytes: 0, poolFree: 0, poolChunks: 0 });
  });
});
