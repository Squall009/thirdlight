/**
 * The voxel material pool's writes land on frames by class and need, in row
 * bands within the frame's bytes: every set's tail before any larger level,
 * the nearest first, a 4K level spread over frames, and the table never
 * pointing at a level with a band missing. A counting renderer stands for the
 * GPU (the writes and copies it is asked for, counted); no clock.
 */
import { describe, expect, it } from 'vitest';
import { planKtx2Parts, readKtx2Layout, type VoxelMaterialFaces } from '@thirdlight/project-model';

import * as THREE from 'three';

import type { LevelCopyRenderer } from './region-texture';
import { VoxelMaterialPool, type VoxelMaterialPoolOptions, type VoxelMaterialPoolSource } from './voxel-material-pool';
import { VOXEL_TAIL_EDGE } from './voxel-material-writes';
import type { DecodedLevels, VoxelMapFile } from './voxel-slot-files';
import { VOXEL_SLOT_STRIDE } from './voxel-surface-sets';

const MIB = 1024 * 1024;
/** BC7: 4 × 4 texels a block, 16 bytes. */
const BC7_BYTES = (edge: number): number => Math.ceil(edge / 4) ** 2 * 16;

/** A KTX2 of a square `edge` with its whole chain, each level's stored bytes a token (the decoder below makes the real size). */
function testKtx2(edge: number): Uint8Array {
  const levels = Math.round(Math.log2(edge)) + 1;
  const indexEnd = 80 + levels * 24;
  const out = new Uint8Array(indexEnd + levels * 16);
  out.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(out.buffer);
  v.setUint32(12, 145, true);
  v.setUint32(16, 1, true);
  v.setUint32(20, edge, true);
  v.setUint32(24, edge, true);
  v.setUint32(36, 1, true);
  v.setUint32(40, levels, true);
  // Smallest first after the index, 16 bytes a level.
  for (let k = 0; k < levels; k++) {
    const at = indexEnd + (levels - 1 - k) * 16;
    v.setUint32(80 + k * 24, at, true);
    v.setUint32(80 + k * 24 + 8, 16, true);
    v.setUint32(80 + k * 24 + 16, 16, true);
  }
  return out;
}

/** The file as stored: a head with the tail, then a part a larger level. */
function testSource(edge: number): VoxelMapFile {
  const bytes = testKtx2(edge);
  const r = readKtx2Layout(bytes);
  if (!r.ok) throw new Error(r.message);
  const parts = planKtx2Parts(r.layout, bytes.length, VOXEL_TAIL_EDGE)!;
  return { parts: parts.map((p) => ({ offset: p.offset, byteLength: p.length, levels: p.levels })), read: (i) => Promise.resolve(bytes.subarray(parts[i]!.offset, parts[i]!.offset + parts[i]!.length)) };
}

/** A transcoder standing for the page's: each level of the subset as BC7 blocks of its size. */
function testDecode(ktx2: Uint8Array): Promise<DecodedLevels> {
  const r = readKtx2Layout(ktx2);
  if (!r.ok) return Promise.reject(new Error(r.message));
  const w = r.layout.width;
  const mipmaps = r.layout.levels.map((_, k) => {
    const e = Math.max(1, w >>> k);
    return { data: new Uint8Array(BC7_BYTES(e)), width: e, height: e };
  });
  return Promise.resolve({ mipmaps, format: THREE.RGBA_BPTC_Format, type: THREE.UnsignedByteType, dispose: () => undefined });
}

const rgba = (): Promise<DecodedLevels> => Promise.resolve({ mipmaps: [{ data: new Uint8Array([128, 128, 128, 255]), width: 1, height: 1 }], format: THREE.RGBAFormat, type: THREE.UnsignedByteType, dispose: () => undefined });

interface CountedWrite {
  readonly texture: unknown;
  readonly level: number;
  readonly z: number;
  readonly y: number;
  readonly height: number;
  readonly bytes: number;
}

interface CountedCopy {
  readonly from: THREE.Texture;
  readonly to: THREE.Texture;
  readonly level: number;
  readonly z0: number;
  readonly z1: number;
}

/** A renderer that counts what it is asked to write and copy (the GPU textures are stand-ins keyed by three's texture). */
function countingRenderer(): { renderer: LevelCopyRenderer; writes: CountedWrite[]; copies: CountedCopy[]; gpu: (t: THREE.Texture) => object } {
  const writes: CountedWrite[] = [];
  const copies: CountedCopy[] = [];
  const made = new Map<object, object>();
  const gpu = (t: object): object => {
    let g = made.get(t);
    if (g === undefined) made.set(t, (g = { of: t }));
    return g;
  };
  const queue = {
    writeTexture: (dst: { texture: unknown; mipLevel?: number; origin: { x: number; y: number; z: number } }, data: ArrayBufferView, _l: unknown, size: { height: number }) => writes.push({ texture: dst.texture, level: dst.mipLevel ?? 0, z: dst.origin.z, y: dst.origin.y, height: size.height, bytes: data.byteLength }),
  };
  const renderer: LevelCopyRenderer = {
    backend: { device: { queue }, get: (o: object) => ({ texture: gpu(o) }), copyTextureToTexture: () => undefined },
    initTexture: (t: THREE.Texture) => void gpu(t),
    copyTextureToTexture: (from: THREE.Texture, to: THREE.Texture, box: THREE.Box3 | null, _at: THREE.Vector3 | null, level = 0) => copies.push({ from, to, level, z0: box?.min.z ?? 0, z1: box?.max.z ?? 0 }),
  };
  return { renderer, writes, copies, gpu };
}

/** A pool over test files of `edgeOf(texture)` texels, BC7, albedo only. */
function testPool(edgeOf: (texture: string) => number, opts: Partial<VoxelMaterialPoolOptions> & Pick<VoxelMaterialPoolOptions, 'slotEdge'>): VoxelMaterialPool {
  const source: VoxelMaterialPoolSource = { file: (_map, t) => Promise.resolve(testSource(edgeOf(t))), decode: testDecode, decodeRgba: rgba };
  return new VoxelMaterialPool(source, { slotsAt: () => 64, nearMetres: 64, inFlight: 64, ...opts });
}

const albedoFaces = (ids: readonly number[]): Map<number, VoxelMaterialFaces> => new Map(ids.map((m) => [m, [{ albedo: `t${m}` }, null, null] as VoxelMaterialFaces]));

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** The slot and detail limit the table holds for a material's wall albedo (null: none). */
function tableSlot(pool: VoxelMaterialPool, m: number): { slot: number; limit: number } | null {
  const v = pool.values(m)!.layers.albedo[0];
  if (v < 0) return null;
  const whole = Math.floor(v);
  return { slot: whole % VOXEL_SLOT_STRIDE, limit: Math.floor(whole / VOXEL_SLOT_STRIDE) };
}

describe('the material pool writes by class and need, in row bands', () => {
  it('writes every level of 128² or less of all 10 sets before any larger level, the nearest set first among the larger', async () => {
    const pool = testPool(() => 512, { slotEdge: 512 });
    const ids = Array.from({ length: 10 }, (_, i) => i + 1);
    pool.setFaces(albedoFaces(ids));
    // Nearest last in the list: the order of the uses is not the order of need.
    const uses = ids.map((m) => ({ x: (11 - m) * 10, y: 0, z: 0, radius: 1, materials: [m] }));
    for (let i = 0; i < 6; i++) {
      pool.frame(null, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
    }
    const { renderer, writes } = countingRenderer();
    for (let i = 6; i < 40 && pool.stats.resident < 10; i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
    }
    expect(pool.stats.resident).toBe(10);
    const edgeOf = (w: CountedWrite): number => Math.max(1, 512 >>> w.level);
    const tail = writes.filter((w) => edgeOf(w) <= 128);
    const larger = writes.filter((w) => edgeOf(w) > 128);
    // 512² has 10 levels: 8 of 128² or less, 2 larger; each level here fits a frame whole (one band).
    expect(tail).toHaveLength(80);
    expect(larger).toHaveLength(20);
    expect(writes.indexOf(tail[tail.length - 1]!)).toBeLessThan(writes.indexOf(larger[0]!));
    // Material 10 is used nearest: its 256² level is the first larger write, its 512² the next.
    const nearest = tableSlot(pool, 10)!.slot;
    expect(larger.slice(0, 2).map((w) => [w.z, edgeOf(w)])).toEqual([
      [nearest, 256],
      [nearest, 512],
    ]);
  });

  it('writes a 4096² level as 4 bands or more at a 4 MiB frame, and the table never points at a level with a band missing', async () => {
    const pool = testPool(() => 4096, { slotEdge: 4096, slotsAt: () => 2 });
    pool.setFaces(albedoFaces([1]));
    const uses = [{ x: 0, y: 0, z: 0, radius: 4, materials: [1] }];
    const { renderer, writes } = countingRenderer();
    // Rows written by (slot, level).
    const rows = new Map<string, number>();
    let counted = 0;
    let limits = 0;
    for (let i = 0; i < 60 && !(pool.stats.resident === 1 && pool.stats.uploads === 13); i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
      for (; counted < writes.length; counted++) {
        const w = writes[counted]!;
        const k = `${w.z}:${w.level}`;
        rows.set(k, (rows.get(k) ?? 0) + Math.ceil(w.height / 4));
      }
      const t = tableSlot(pool, 1);
      if (t === null) continue;
      limits++;
      for (let level = t.limit; level <= 12; level++) expect(rows.get(`${t.slot}:${level}`), `level ${level} whole once the table points at ${t.limit}`).toBe(Math.ceil(Math.max(1, 4096 >>> level) / 4));
    }
    expect(pool.stats.uploads).toBe(13);
    expect(tableSlot(pool, 1)!.limit).toBe(0);
    expect(limits).toBeGreaterThan(4);
    const top = writes.filter((w) => w.level === 0);
    expect(top.length).toBeGreaterThanOrEqual(4);
    for (const w of top) expect(w.bytes).toBeLessThanOrEqual(4 * MIB);
    expect(top.reduce((n, w) => n + w.bytes, 0)).toBe(BC7_BYTES(4096));
    // No frame wrote more than its bytes (a band never passes what is left of the frame).
    expect(Math.max(...writes.map((w) => w.bytes))).toBeLessThanOrEqual(4 * MIB);
    expect(pool.stats.bands).toBe(writes.length);
    expect(pool.stats.bands).toBeGreaterThanOrEqual(13 + 3);
  });
});
