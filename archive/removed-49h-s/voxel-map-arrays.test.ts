/**
 * A voxel map's array made on the page from per-material map files: real
 * KTX2s made by the backend's encoder (the call its voxel map files make),
 * cut into mip parts as a build cuts them, and transcoded with three's own
 * Basis transcoder in Node (BC7, what a desktop GPU gets). The array's
 * layers are the files' own transcoded levels from the level the texel
 * density keeps, only the parts holding kept levels are read; one size a
 * map (the size most files have), and constant, missing, other-size and
 * odd-format layers draw solid blocks, listed with why.
 */
import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import * as THREE from 'three';

import { beforeAll, describe, expect, it } from 'vitest';

import { createInlineTextureEncoder, encodeKtx2, type PackLayer } from '../packages/backend/src/texture-encode';
import { ktx2HasAlpha, readKtx2Layout } from '../packages/project-model/src/ktx2-levels';
import { VOXEL_LAYER_NO_HEIGHT } from '../packages/three-adapter/src/voxel-surface-sets';
import { wholeKtx2Source, type StreamSource } from '../packages/three-adapter/src/texture-streaming';
import { assembleVoxelMapArray, bc7Solid, voxelFlatLayersOf, voxelFlatLine, voxelLayersWithHeights, voxelMapTextures, type DecodedLevels } from '../packages/three-adapter/src/voxel-map-arrays';

function rgbaPng(size: number, px: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const r = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) r.set(px(x, y), 1 + x * 4);
    rows.push(r);
  }
  return new Uint8Array(Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(Buffer.concat(rows))), pngChunk('IEND', new Uint8Array(0))]));
}

/** An RGB PNG (no alpha channel at all). */
function rgbPng(size: number, px: (x: number, y: number) => [number, number, number]): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const r = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) r.set(px(x, y), 1 + x * 3);
    rows.push(r);
  }
  return new Uint8Array(Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(Buffer.concat(rows))), pngChunk('IEND', new Uint8Array(0))]));
}

type BasisFile = { getLevels(): number; startTranscoding(): boolean; getImageTranscodedSizeInBytes(l: number, layer: number, f: number, fmt: number): number; getImageLevelInfo?(l: number, layer: number, f: number): { origWidth: number; origHeight: number }; transcodeImage(dst: Uint8Array, l: number, layer: number, f: number, fmt: number, a: number, b: number, c: number): boolean; getWidth(): number; getHeight(): number; close(): void; delete(): void };
let basis: { KTX2File: new (b: Uint8Array) => BasisFile };

/** Basis transcoder formats: BC7 RGBA, RGBA32. */
const BC7 = 6;
const RGBA32 = 13;

/** A KTX2's levels transcoded as the page's loader hands them (BC7, or RGBA for `rgba`). */
function transcode(ktx2: Uint8Array, rgba = false): DecodedLevels {
  const f = new basis.KTX2File(ktx2);
  try {
    expect(Boolean(f.startTranscoding())).toBe(true);
    const fmt = rgba ? RGBA32 : BC7;
    const mipmaps = [];
    for (let l = 0; l < f.getLevels(); l++) {
      const data = new Uint8Array(f.getImageTranscodedSizeInBytes(l, 0, 0, fmt));
      expect(Boolean(f.transcodeImage(data, l, 0, 0, fmt, 0, -1, -1))).toBe(true);
      mipmaps.push({ data, width: Math.max(1, f.getWidth() >> l), height: Math.max(1, f.getHeight() >> l) });
    }
    return { mipmaps, format: rgba ? THREE.RGBAFormat : THREE.RGBA_BPTC_Format, type: THREE.UnsignedByteType, dispose: () => undefined };
  } finally {
    f.close();
    f.delete();
  }
}

/** A KTX2's supercompression scheme (1: BasisLZ, ETC1S; UASTC files: none or Zstandard). */
const supercompression = (ktx2: Uint8Array): number => new DataView(ktx2.buffer, ktx2.byteOffset).getUint32(44, true);

/** A file's source as a build cuts it, counting the parts read. */
function counted(bytes: Uint8Array, reads: number[]): StreamSource {
  const s = wholeKtx2Source(bytes)!;
  expect(s).not.toBeNull();
  return { parts: s.parts, read: (i) => (reads.push(i), s.read(i)) };
}

describe('voxel map arrays from per-material files', () => {
  const files: Record<string, Uint8Array> = {};
  const encoder = createInlineTextureEncoder();
  const all = [0, 1, 2, 3].map((channel) => ({ source: 0, channel })) as unknown as PackLayer;

  beforeAll(async () => {
    const dir = join(process.cwd(), 'node_modules', 'three', 'examples', 'jsm', 'libs', 'basis');
    const factory = new Function('require', '__filename', '__dirname', `${readFileSync(join(dir, 'basis_transcoder.js'), 'utf8')}\n;return BASIS;`) as (r: NodeJS.Require, f: string, d: string) => (m: { wasmBinary: Uint8Array }) => Promise<{ initializeBasis(): void; KTX2File: new (b: Uint8Array) => BasisFile }>;
    const mod = await factory(createRequire(import.meta.url), join(dir, 'basis_transcoder.js'), dir)({ wasmBinary: new Uint8Array(readFileSync(join(dir, 'basis_transcoder.wasm'))) });
    mod.initializeBasis();
    basis = mod;
    // The calls the backend's voxel map files make: a colour map (ETC1S) at two sizes, a data map (UASTC).
    for (const [id, size, mode, px] of [
      ['stone', 512, 'color', (x: number, y: number) => [x & 255, y & 255, 90, 200]],
      ['slate', 512, 'color', (x: number, y: number) => [60, x & 255, y & 255, 150]],
      ['brick', 256, 'color', (x: number) => [180, 60 + (x & 63), 40, 255]],
      ['moss', 256, 'data', (x: number, y: number) => [40, (x * y) & 255, 30, 255]],
    ] as const) {
      const r = await encoder.pack([rgbaPng(size, px as (x: number, y: number) => [number, number, number, number])], [all], mode, [null], 'assembled');
      expect(r.ok).toBe(true);
      if (r.ok) files[id] = r.ktx2;
    }
    expect(supercompression(files['stone']!)).toBe(1);
    expect(supercompression(files['moss']!)).not.toBe(1);
  }, 120_000);

  it('lays each file of the map\'s size side by side from the level kept, reading only its parts; another size, a missing file draw flat', async () => {
    const reads: Record<string, number[]> = { stone: [], slate: [], brick: [] };
    const decodes: Uint8Array[] = [];
    const made = await assembleVoxelMapArray({
      map: 'albedo',
      // Two 512² files and one 256²: the map is 512² (one size a map), the brick draws flat.
      set: { layers: ['stone', 'slate', '#ff000080', 'gone', 'brick'], mode: 'color', height: true },
      // 64 texels a metre on a 4 m tile: 256² kept, so the 512² files start at their level 1.
      texelsPerMetre: 64,
      file: (t) => Promise.resolve(files[t] === undefined ? null : counted(files[t]!, reads[t]!)),
      decode: (k) => (decodes.push(k), Promise.resolve(transcode(k))),
    });
    expect(made).not.toBeNull();
    const { texture, flat } = made!;
    expect([texture.image.width, texture.image.height, texture.image.depth]).toEqual([256, 256, 5]);
    expect(texture.format).toBe(THREE.RGBA_BPTC_Format);
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
    expect([...flat].sort((a, b) => (a.texture < b.texture ? -1 : 1))).toEqual([{ texture: 'brick', reason: 'size' }, { texture: 'gone', reason: 'missing' }]);
    // One transcode a file; 256² down to 1² is nine levels.
    expect(decodes).toHaveLength(2);
    expect(texture.mipmaps).toHaveLength(9);
    // The 512² files' level 0 (its own part) was never read; the other-size brick's file was never read past its head.
    for (const id of ['stone', 'slate']) {
      const level0 = wholeKtx2Source(files[id]!)!.parts.findIndex((p) => p.levels.includes(0));
      expect(level0).toBeGreaterThan(0);
      expect(reads[id]).not.toContain(level0);
    }
    expect(reads['brick']).toEqual([0]);
    // Each layer is its file's own transcoded level: the stone's and the slate's level 1, and so on down.
    const stone = transcode(files['stone']!);
    const slate = transcode(files['slate']!);
    for (let k = 0; k < 9; k++) {
      const m = texture.mipmaps[k] as unknown as { data: Uint8Array; width: number };
      const size = stone.mipmaps[k + 1]!.data.byteLength;
      expect(m.width).toBe(Math.max(1, 256 >> k));
      expect(m.data.byteLength).toBe(size * 5);
      expect(Buffer.from(m.data.subarray(0, size)).equals(Buffer.from(stone.mipmaps[k + 1]!.data as Uint8Array))).toBe(true);
      expect(Buffer.from(m.data.subarray(size, 2 * size)).equals(Buffer.from(slate.mipmaps[k + 1]!.data as Uint8Array))).toBe(true);
    }
    // The constant layer, the missing file's and the other-size file's layers are solid BC7 blocks: red half-height,
    // then white mid height (the material's flat colour).
    const top = texture.mipmaps[0] as unknown as { data: Uint8Array };
    const block = (layer: number): Uint8Array => top.data.subarray(layer * (top.data.length / 5), layer * (top.data.length / 5) + 16);
    expect(Buffer.from(block(2)).equals(Buffer.from(bc7Solid([255, 0, 0, 128])))).toBe(true);
    expect(Buffer.from(block(3)).equals(Buffer.from(bc7Solid([255, 255, 255, 128])))).toBe(true);
    expect(Buffer.from(block(4)).equals(Buffer.from(bc7Solid([255, 255, 255, 128])))).toBe(true);
  });

  it('a lower density makes a smaller array from the files\' heads alone', async () => {
    const reads: Record<string, number[]> = { stone: [], slate: [] };
    const made = await assembleVoxelMapArray({
      map: 'albedo',
      set: { layers: ['stone', 'slate'], mode: 'color', height: true },
      // 16 texels a metre: 64² kept, within each file's mip tail (its head part).
      texelsPerMetre: 16,
      file: (t) => Promise.resolve(counted(files[t]!, reads[t]!)),
      decode: (k) => Promise.resolve(transcode(k)),
    });
    expect([made!.texture.image.width, made!.texture.mipmaps.length]).toEqual([64, 7]);
    expect(reads).toEqual({ stone: [0], slate: [0] });
  });

  it('a file transcoding to another format draws its constant, counted; no file at all makes no array', async () => {
    const made = await assembleVoxelMapArray({
      map: 'orm',
      set: { layers: ['brick', 'moss'], mode: 'data' },
      texelsPerMetre: Infinity,
      file: (t) => Promise.resolve(wholeKtx2Source(files[t]!)),
      // The UASTC file transcodes to RGBA here (a GPU with no format for it), the ETC1S one to BC7.
      decode: (k) => Promise.resolve(transcode(k, supercompression(k) !== 1)),
    });
    expect(made).not.toBeNull();
    expect([made!.flat, made!.texture.colorSpace]).toEqual([[{ texture: 'moss', reason: 'format' }], THREE.NoColorSpace]);
    const top = made!.texture.mipmaps[0] as unknown as { data: Uint8Array };
    const half = top.data.length / 2;
    // The ORM constant (AO 1, roughness 0.8, no metal, A 1) in the moss's layer.
    expect(Buffer.from(top.data.subarray(half, half + 16)).equals(Buffer.from(bc7Solid([255, 204, 0, 255])))).toBe(true);
    expect(await assembleVoxelMapArray({ map: 'normal', set: { layers: ['gone', '#8080ffff'], mode: 'normal' }, texelsPerMetre: 64, file: () => Promise.resolve(null), decode: (k) => Promise.resolve(transcode(k)) })).toBeNull();
  });

  it('an albedo file with no alpha holds no height: listed by the array, its material\'s layer marked so the shader reads mid height', async () => {
    // An RGB image, and the moss (RGBA, every A 255): the encoder writes neither with an alpha channel.
    const opaque = await encodeKtx2(rgbPng(512, (x, y) => [x & 255, 120, y & 255]), 'color');
    if (!opaque.ok) throw new Error(opaque.message);
    const layout = (k: Uint8Array) => {
      const r = readKtx2Layout(k);
      if (!r.ok) throw new Error(r.message);
      return r.layout;
    };
    expect([ktx2HasAlpha(layout(opaque.ktx2), opaque.ktx2), ktx2HasAlpha(layout(files['stone']!), files['stone']!), ktx2HasAlpha(layout(files['moss']!), files['moss']!)]).toEqual([false, true, false]);
    const all: Record<string, Uint8Array> = { ...files, opaque: opaque.ktx2 };
    const arrays = voxelMapTextures((_map, t) => Promise.resolve(all[t] === undefined ? null : wholeKtx2Source(all[t]!)), { decode: (k) => Promise.resolve(transcode(k)) });
    const ids = ['stone', 'opaque', 'slate'];
    const albedo = await arrays('albedo', { layers: ids, mode: 'color', height: true }, 64);
    expect(albedo!.userData['voxelNoHeight']).toEqual(['opaque']);
    // Another map's arrays never mark a height.
    expect((await arrays('normal', { layers: ['opaque'], mode: 'normal' }, 64))!.userData['voxelNoHeight']).toEqual([]);
    // Material 3 draws the opaque albedo on its wall and the stone on its floor: only the wall's layer is marked.
    const layers = voxelLayersWithHeights((m) => (m === 3 ? [1, 0, -1] : null), ids, albedo!);
    expect(layers(3)!.layers.albedo).toEqual([1 + VOXEL_LAYER_NO_HEIGHT, 0, -1]);
    expect(layers(3)!.layers.normal).toEqual([1, 0, -1]);
    expect(layers(4)).toBeNull();
  });

  it('a host\'s arrays carry their flat layers and tell them once a map and list', async () => {
    const told: string[] = [];
    const asked: string[] = [];
    const arrays = voxelMapTextures((_map, t) => (asked.push(t), Promise.resolve(files[t] === undefined ? null : wholeKtx2Source(files[t]!))), { decode: (k) => Promise.resolve(transcode(k)), onFlat: (map, flat) => told.push(`${map}:${flat.map((f) => f.texture).join(',')}`) });
    const set = { layers: ['stone', 'gone'], mode: 'color' as const, height: true };
    const a = await arrays('albedo', set, 64);
    // An array asks each of its files once (a view's first draw is the level's array alone: each file fetched once).
    expect(asked).toEqual(['stone', 'gone']);
    const b = await arrays('albedo', set, 32);
    expect(voxelFlatLayersOf(a!)).toEqual([{ texture: 'gone', reason: 'missing' }]);
    expect(voxelFlatLayersOf(b!)).toEqual([{ texture: 'gone', reason: 'missing' }]);
    expect(told).toEqual(['albedo:gone']);
    // Its Problems line names only what the backend cannot see: a file left out of the build or of another size is
    // named there already (one line a material and texture).
    expect(voxelFlatLine('albedo', voxelFlatLayersOf(a!))).toBeNull();
    expect(voxelFlatLine('albedo', [{ texture: 'gone', reason: 'missing' }, { texture: 'big', reason: 'size' }, { texture: 'bad', reason: 'unreadable' }])).toBe('1 voxel albedo texture draws flat: "bad" (its file does not read or transcode)');
  });

  it('a BC7 solid block decodes to its colour within a step', () => {
    for (const c of [
      [255, 0, 0, 128],
      [17, 200, 33, 255],
      [0, 0, 0, 0],
    ]) {
      const b = bc7Solid(c);
      let bit = 0;
      const take = (n: number): number => {
        let v = 0;
        for (let i = 0; i < n; i++, bit++) v |= ((b[bit >> 3]! >> (bit & 7)) & 1) << i;
        return v;
      };
      expect(take(7)).toBe(64);
      const ends = [0, 1, 2, 3].map(() => [take(7), take(7)]);
      const p = [take(1), take(1)];
      ends.forEach(([e0], ch) => expect(Math.abs(((e0! << 1) | p[0]!) - c[ch]!)).toBeLessThanOrEqual(1));
      expect([take(16), take(16), take(16), take(15)]).toEqual([0, 0, 0, 0]);
    }
  });
});
