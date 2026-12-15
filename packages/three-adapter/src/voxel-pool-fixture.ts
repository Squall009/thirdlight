/**
 * Test-only (not exported): KTX2 map files of a square edge with their whole chain, a transcoder standing for the
 * page's (BC7 blocks of each level's size), and a renderer that counts the writes and copies the voxel material pool
 * asks for, for the pool's tests.
 */
import { planKtx2Parts, readKtx2Layout } from '@thirdlight/project-model';

import * as THREE from 'three';

import type { LevelCopyRenderer } from './region-texture';
import { VOXEL_TAIL_EDGE } from './voxel-material-writes';
import type { DecodedLevels, VoxelMapFile } from './voxel-slot-files';

/** BC7: 4 × 4 texels a block, 16 bytes. */
export const BC7_BYTES = (edge: number): number => Math.ceil(edge / 4) ** 2 * 16;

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
export function testSource(edge: number): VoxelMapFile {
  const bytes = testKtx2(edge);
  const r = readKtx2Layout(bytes);
  if (!r.ok) throw new Error(r.message);
  const parts = planKtx2Parts(r.layout, bytes.length, VOXEL_TAIL_EDGE)!;
  return { parts: parts.map((p) => ({ offset: p.offset, byteLength: p.length, levels: p.levels })), read: (i) => Promise.resolve(bytes.subarray(parts[i]!.offset, parts[i]!.offset + parts[i]!.length)) };
}

/** A transcoder standing for the page's: each level of the subset as BC7 blocks of its size. */
export function testDecode(ktx2: Uint8Array): Promise<DecodedLevels> {
  const r = readKtx2Layout(ktx2);
  if (!r.ok) return Promise.reject(new Error(r.message));
  const w = r.layout.width;
  const mipmaps = r.layout.levels.map((_, k) => {
    const e = Math.max(1, w >>> k);
    return { data: new Uint8Array(BC7_BYTES(e)), width: e, height: e };
  });
  return Promise.resolve({ mipmaps, format: THREE.RGBA_BPTC_Format, type: THREE.UnsignedByteType, dispose: () => undefined });
}

export const rgba = (): Promise<DecodedLevels> => Promise.resolve({ mipmaps: [{ data: new Uint8Array([128, 128, 128, 255]), width: 1, height: 1 }], format: THREE.RGBAFormat, type: THREE.UnsignedByteType, dispose: () => undefined });

export interface CountedWrite {
  readonly texture: unknown;
  readonly level: number;
  readonly z: number;
  readonly y: number;
  readonly height: number;
  readonly bytes: number;
}

export interface CountedCopy {
  readonly from: THREE.Texture;
  readonly to: THREE.Texture;
  readonly level: number;
  readonly z0: number;
  readonly z1: number;
}

/**
 * A renderer that counts what it is asked to write and copy (the GPU textures are stand-ins keyed by three's texture).
 * With `refuse`, its device has WebGPU error scopes: a texture made inside an `out-of-memory` scope for which `refuse`
 * says true pops an out-of-memory error (counted in `scopes`).
 */
export function countingRenderer(refuse?: (t: THREE.Texture) => boolean): { renderer: LevelCopyRenderer; writes: CountedWrite[]; copies: CountedCopy[]; gpu: (t: THREE.Texture) => object; scopes: string[] } {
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
  const scopes: string[] = [];
  const open: { filter: string; refused: boolean }[] = [];
  const device = refuse === undefined ? { queue } : {
    queue,
    pushErrorScope: (filter: string) => void open.push({ filter, refused: false }),
    popErrorScope: () => {
      const s = open.pop()!;
      scopes.push(`${s.filter}:${s.refused ? 'error' : 'none'}`);
      return Promise.resolve(s.refused ? { message: 'out of memory' } : null);
    },
  };
  const renderer: LevelCopyRenderer = {
    backend: { device, get: (o: object) => ({ texture: gpu(o) }), copyTextureToTexture: () => undefined },
    initTexture: (t: THREE.Texture) => {
      const s = open[open.length - 1];
      if (s !== undefined && s.filter === 'out-of-memory' && refuse?.(t) === true) s.refused = true;
      void gpu(t);
    },
    copyTextureToTexture: (from: THREE.Texture, to: THREE.Texture, box: THREE.Box3 | null, _at: THREE.Vector3 | null, level = 0) => copies.push({ from, to, level, z0: box?.min.z ?? 0, z1: box?.max.z ?? 0 }),
  };
  return { renderer, writes, copies, gpu, scopes };
}
