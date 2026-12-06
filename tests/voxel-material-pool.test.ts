/**
 * The voxel material pool streaming real files: KTX2s made by the backend's
 * encoder, cut into mip parts as a build cuts them, transcoded to BC7 by
 * three's Basis transcoder in a real worker thread, and written into the
 * pool's arrays a mip level and a slot at a time through a recording GPU
 * queue. A slot fills smallest level first and the table's value carries its
 * detail limit as it sharpens; a file larger than the slot never has its
 * finer part read, a smaller one stops at its own size; materials naming one
 * file share its slot; a file that cannot take a slot is refused with why; a
 * full pool draws the rest from their means and still lets the ready flag
 * settle, while a near texture still streaming holds it. The slots are as
 * large as the largest file opened (at most the level's), made again when a
 * larger one comes; a texture whose mean is not read yet draws a neutral
 * grey, and the means are read nearest first.
 */
import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import * as THREE from 'three';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { voxelPoolSlots, type VoxelMaterialFaces } from '@thirdlight/project-model';
import { MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';
import { createInlineTextureEncoder, type PackLayer } from '../packages/backend/src/texture-encode';
import { wholeKtx2Source } from '../packages/three-adapter/src/texture-streaming';
import { volumeLookBounce } from '../packages/three-adapter/src/voxel-light-volume-colours';
import { MEAN_UNKNOWN, MEANS_IN_FLIGHT } from '../packages/three-adapter/src/voxel-material-means';
import { VoxelMaterialPool } from '../packages/three-adapter/src/voxel-material-pool';
import { createVoxelSurface } from '../packages/three-adapter/src/voxel-surface';
import { WorldLooks } from '../packages/three-adapter/src/voxel-world-looks';
import type { VoxelLookRecord } from '../packages/three-adapter/src/voxel-material-looks';
import { wholeFileSource, type DecodedLevels } from '../packages/three-adapter/src/voxel-slot-files';
import { VOXEL_SLOT_STRIDE } from '../packages/three-adapter/src/voxel-surface-sets';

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

/** A worker thread transcoding KTX2s to BC7 (6) or plain RGBA (13) with three's Basis transcoder (the page's KTX2 loaders do this in their workers). */
const WORKER = `
const { parentPort, workerData, threadId } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = workerData.dir;
const factory = new Function('require', '__filename', '__dirname', readFileSync(join(dir, 'basis_transcoder.js'), 'utf8') + '\\n;return BASIS;');
const ready = factory(require, join(dir, 'basis_transcoder.js'), dir)({ wasmBinary: new Uint8Array(readFileSync(join(dir, 'basis_transcoder.wasm'))) }).then((m) => (m.initializeBasis(), m));
parentPort.on('message', async ({ id, ktx2, fmt }) => {
  const basis = await ready;
  const f = new basis.KTX2File(ktx2);
  const levels = [];
  if (f.startTranscoding()) {
    for (let l = 0; l < f.getLevels(); l++) {
      const data = new Uint8Array(f.getImageTranscodedSizeInBytes(l, 0, 0, fmt));
      if (!f.transcodeImage(data, l, 0, 0, fmt, 0, -1, -1)) break;
      levels.push({ data, width: Math.max(1, f.getWidth() >> l), height: Math.max(1, f.getHeight() >> l) });
    }
  }
  f.close();
  f.delete();
  parentPort.postMessage({ id, levels, threadId }, levels.map((l) => l.data.buffer));
});
`;

/** The GPU queue's writes and copies as the pool makes them (WebGPU's writeTexture, three's copy), on a recording renderer. */
interface Written {
  readonly texture: string;
  readonly level: number;
  readonly layer: number;
  readonly bytes: Uint8Array;
  readonly size: { width: number; height: number; depthOrArrayLayers: number };
}

function recordingRenderer(written: Written[], copies: { levels: number[]; layers: number }[]): Parameters<VoxelMaterialPool['frame']>[0] {
  const gpu = new Map<object, { texture: string }>();
  return {
    backend: {
      device: {
        queue: {
          writeTexture: (dst: { texture: { texture: string }; mipLevel: number; origin: { z: number } }, data: Uint8Array, _layout: unknown, size: Written['size']) =>
            written.push({ texture: dst.texture.texture, level: dst.mipLevel, layer: dst.origin.z, bytes: data.slice(), size }),
        },
      },
      get: (t: object) => ({ texture: gpu.get(t) }),
      copyTextureToTexture: () => undefined,
    },
    initTexture: (t: THREE.Texture) => {
      if (!gpu.has(t)) gpu.set(t, { texture: t.name });
    },
    copyTextureToTexture: (_from: THREE.Texture, _to: THREE.Texture, region: THREE.Box3, _at: THREE.Vector3, srcLevel: number) => {
      const last = copies[copies.length - 1];
      if (last !== undefined && srcLevel > 0) last.levels.push(srcLevel);
      else copies.push({ levels: [srcLevel], layers: region.max.z });
    },
  } as unknown as Parameters<VoxelMaterialPool['frame']>[0];
}

/** A face set of the given textures (the wall's alone: the floor and ceiling none). */
const wall = (albedo: string, normal?: string): VoxelMaterialFaces => [{ albedo, ...(normal !== undefined ? { normal } : {}) }, null, null];

describe('the voxel material pool with real files in a worker', () => {
  const files: Record<string, Uint8Array> = {};
  const encoder = createInlineTextureEncoder();
  const all = [0, 1, 2, 3].map((channel) => ({ source: 0, channel })) as unknown as PackLayer;
  let worker: Worker;
  const threads = new Set<number>();
  let decodes = 0;
  let next = 0;
  const waiting = new Map<number, (levels: DecodedLevels['mipmaps']) => void>();
  const transcode = (ktx2: Uint8Array, fmt: number, format: number): Promise<DecodedLevels> => {
    const id = next++;
    return new Promise((resolve) => {
      waiting.set(id, (mipmaps) => resolve({ mipmaps, format, type: THREE.UnsignedByteType, dispose: () => undefined }));
      worker.postMessage({ id, ktx2: ktx2.slice(), fmt });
    });
  };
  const decode = (ktx2: Uint8Array): Promise<DecodedLevels> => {
    decodes++;
    return transcode(ktx2, 6, THREE.RGBA_BPTC_Format);
  };
  const rgbaBytes: number[] = [];
  const decodeRgba = (ktx2: Uint8Array): Promise<DecodedLevels> => {
    rgbaBytes.push(ktx2.byteLength);
    return transcode(ktx2, 13, THREE.RGBAFormat);
  };
  /** Until no transcode has been waiting for three looks in a row (reads and decodes chain on promises). */
  const settle = async (): Promise<void> => {
    for (let idle = 0, i = 0; idle < 3 && i < 300; i++) {
      await new Promise((r) => setTimeout(r, 5));
      idle = waiting.size === 0 ? idle + 1 : 0;
    }
  };

  beforeAll(async () => {
    worker = new Worker(WORKER, { eval: true, workerData: { dir: join(process.cwd(), 'node_modules', 'three', 'examples', 'jsm', 'libs', 'basis') } });
    worker.on('message', (m: { id: number; levels: DecodedLevels['mipmaps']; threadId: number }) => {
      threads.add(m.threadId);
      waiting.get(m.id)?.(m.levels);
      waiting.delete(m.id);
    });
    for (const [id, size, mode, px] of [
      ['stone', 256, 'color', (x: number, y: number) => [x & 255, y & 255, 90, 200]],
      ['brick', 64, 'color', (x: number) => [180, 60 + (x & 63), 40, 255]],
      ['moss', 128, 'data', (x: number, y: number) => [40, (x * y) & 255, 30, 255]],
      ['tile', 128, 'color', (x: number, y: number) => [(x ^ y) & 255, 120, 20, 255]],
      ['odd', 96, 'color', () => [10, 20, 30, 255]],
      ['flat', 64, 'color', () => [200, 100, 50, 255]],
      ['mask', 128, 'data', (x: number) => [255, 128, 0, x < 64 ? 0 : 255]],
    ] as const) {
      const r = await encoder.pack([rgbaPng(size, px as (x: number, y: number) => [number, number, number, number])], [all], mode, [null], 'assembled');
      expect(r.ok).toBe(true);
      if (r.ok) files[id] = r.ktx2;
    }
  }, 120_000);

  afterAll(async () => {
    await worker.terminate();
  });

  /** A file as a build cuts it (mip parts where it streams, else one part), its part reads counted. */
  const source = (t: string, reads: Record<string, number[]>) => {
    const s = (wholeKtx2Source(files[t]!) ?? wholeFileSource(files[t]!))!;
    return { parts: s.parts, read: (i: number) => ((reads[t] ??= []).push(i), s.read(i)) };
  };

  it('fills a slot smallest level first, the table value sharpening with it; a larger file reads no finer part, a smaller stops at its size; one file a slot for every material naming it', async () => {
    const reads: Record<string, number[]> = {};
    const asked: string[] = [];
    const pool = new VoxelMaterialPool({ file: (map, t) => (asked.push(`${map}:${t}`), Promise.resolve(files[t] === undefined ? null : source(t, reads))), decode, decodeRgba }, { slotEdge: 128, slotsAt: () => 8, nearMetres: 64, inFlight: 8 });
    // Materials 1 and 2 name the same albedo (a variant): one slot. 3 is smaller than the slot, 4 larger, 5 not square-power-of-two.
    pool.setFaces(new Map([[1, wall('tile', 'moss')], [2, wall('tile')], [3, wall('brick')], [4, wall('stone')], [5, wall('odd')]]));
    const written: Written[] = [];
    const copies: { levels: number[]; layers: number }[] = [];
    const renderer = recordingRenderer(written, copies);
    const uses = [{ x: 0, y: 0, z: 0, radius: 8, materials: [1, 2, 3, 4, 5] }];
    let now = 0;
    const frame = (budget: number): void => {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, budget);
      now += 33;
    };
    frame(0);
    // The near textures are wanted and none is whole yet: not ready.
    expect(pool.ready()).toBe(false);
    await settle();
    // One slot read a (map, texture): the shared tile asked once for its slot, once for its mean (the albedos' means are read apart).
    expect(asked.filter((a) => a === 'albedo:tile')).toHaveLength(2);
    expect(asked.filter((a) => a.startsWith('normal:'))).toHaveLength(1);
    expect(asked).toHaveLength(9);
    expect(pool.refused()).toEqual([{ map: 'albedo', texture: 'odd', reason: 'shape' }]);
    // One write a frame: the tile's slot gets its levels smallest first, its table value's limit falling to 0.
    const limits: number[] = [];
    const tileSlot = (): number => pool.values(1)!.layers.albedo[0];
    for (let i = 0; i < 400 && written.length < 200; i++) {
      frame(1);
      await settle();
      const v = tileSlot();
      if (v >= 0) limits.push(Math.floor(v / VOXEL_SLOT_STRIDE));
      if (!pool.ready()) expect(pool.stats.misses + pool.stats.overflow).toBeGreaterThan(0);
      if (pool.stats.misses === 0 && pool.ready() && i > 2) break;
    }
    // Sharpened level by level from the 1×1 (level 7 of 128²) to 0, never coarser again.
    expect(limits[0]).toBe(7);
    expect(limits[limits.length - 1]).toBe(0);
    for (let i = 1; i < limits.length; i++) expect(limits[i]).toBeLessThanOrEqual(limits[i - 1]!);
    expect(new Set(limits).size).toBe(8);
    // Materials 1 and 2 read the same slot; 2 has no normal map (−1).
    expect(pool.values(2)!.layers.albedo[0]).toBe(pool.values(1)!.layers.albedo[0]);
    expect(pool.values(1)!.layers.normal[0]).toBeGreaterThanOrEqual(0);
    expect(pool.values(2)!.layers.normal[0]).toBe(-1);
    // The brick (64²) stops at slot level 1; the stone (256²) fills from its level 1, its level-0 part never read.
    expect(Math.floor(pool.values(3)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(1);
    expect(Math.floor(pool.values(4)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(0);
    const stoneLevel0 = wholeKtx2Source(files['stone']!)!.parts.findIndex((p) => p.levels.includes(0));
    expect(reads['stone']).not.toContain(stoneLevel0);
    // The refused file draws from no slot; the side with no set none either.
    expect(pool.values(5)!.layers.albedo).toEqual([-1, -1, -1]);
    expect(pool.values(1)!.layers.albedo.slice(1)).toEqual([-1, -1]);
    // Byte for byte: the stone's slot level 0 is the file's own level 1 as the worker transcodes it; the brick's slot
    // level 1 its level 0.
    const slotOf = (m: number): number => Math.floor(pool.values(m)!.layers.albedo[0]) % VOXEL_SLOT_STRIDE;
    const at = (map: string, slot: number, level: number): Uint8Array => written.find((w) => w.texture === `voxel material pool ${map}` && w.layer === slot && w.level === level)!.bytes;
    const stone = await decode(files['stone']!);
    expect(Buffer.from(at('albedo', slotOf(4), 0)).equals(Buffer.from(stone.mipmaps[1]!.data as Uint8Array))).toBe(true);
    const brick = await decode(files['brick']!);
    expect(Buffer.from(at('albedo', slotOf(3), 1)).equals(Buffer.from(brick.mipmaps[0]!.data as Uint8Array))).toBe(true);
    expect(written.some((w) => w.layer === slotOf(3) && w.texture.endsWith('albedo') && w.level === 0)).toBe(false);
    // Every write one level of one slot at its size (a level under a block as one whole block).
    for (const w of written) {
      const edge = Math.max(1, 128 >> w.level);
      expect([w.size.width, w.size.depthOrArrayLayers]).toEqual([Math.max(4, edge), 1]);
      expect(w.bytes.byteLength).toBe(Math.ceil(edge / 4) ** 2 * 16);
    }
    // The albedo array: BC7, sRGB, made with no image, as many layers as its first grow (4: three albedos in use).
    const albedo = pool.textures.albedo!;
    expect([albedo.format, albedo.colorSpace, albedo.image.depth, albedo.mipmaps.length, albedo.source.dataReady]).toEqual([THREE.RGBA_BPTC_Format, THREE.SRGBColorSpace, 4, 8, false]);
    expect(pool.ready()).toBe(true);
    const s = pool.stats;
    expect([s.maps.albedo.resident, s.maps.normal.resident, s.maps.albedo.refused.shape, s.misses]).toEqual([3, 1, 1, 0]);
    // The transcodes ran in the worker thread.
    expect(threads.size).toBe(1);
    expect([...threads][0]).not.toBe(0);
    expect(decodes).toBeGreaterThanOrEqual(4);
  }, 60_000);

  it('grows its arrays by copy as slots fill; a full pool draws the rest from their means and is ready; a near texture streaming holds the flag', async () => {
    const pool = new VoxelMaterialPool({ file: (_map, t) => Promise.resolve(source(t.split('#')[0]!, {})), decode, decodeRgba }, { slotEdge: 128, slotsAt: () => 6, nearMetres: 64, inFlight: 8 });
    // Eight distinct albedo names over one file (each its own key): more than the six slots, all near.
    const faces = new Map<number, VoxelMaterialFaces>();
    for (let m = 1; m <= 8; m++) faces.set(m, wall(`tile#${m}`));
    pool.setFaces(faces);
    const written: Written[] = [];
    const copies: { levels: number[]; layers: number }[] = [];
    const renderer = recordingRenderer(written, copies);
    const uses = [1, 2, 3, 4, 5, 6, 7, 8].map((m) => ({ x: m * 4, y: 0, z: 0, radius: 2, materials: [m] }));
    let now = 0;
    pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 1 << 20);
    // Near textures are wanted and none is whole yet: not ready.
    expect(pool.ready()).toBe(false);
    for (let i = 0; i < 60 && !(pool.ready() && pool.stats.misses === 0); i++) {
      await settle();
      now += 33;
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 1 << 20);
    }
    const s = pool.stats;
    // Six resident, two past the slots (the farthest), counted; the flag settles on their fallback.
    expect([s.maps.albedo.resident, s.maps.albedo.overflow, s.maps.albedo.wanted, s.misses]).toEqual([6, 2, 6, 0]);
    expect(pool.ready()).toBe(true);
    expect(pool.values(8)!.layers.albedo[0]).toBe(-1);
    expect(pool.values(7)!.layers.albedo[0]).toBe(-1);
    expect(pool.values(1)!.layers.albedo[0]).toBeGreaterThanOrEqual(0);
    // Grown from 4 layers to the six slots: the first array's four layers copied, every level.
    expect(pool.textures.albedo!.image.depth).toBe(6);
    expect(copies).toEqual([{ levels: [0, 1, 2, 3, 4, 5, 6, 7], layers: 4 }]);
  }, 60_000);

  it('knows every named texture\'s mean from its file\'s smallest levels without a slot (never white), and bounces the same means', async () => {
    const reads: Record<string, number[]> = {};
    const pool = new VoxelMaterialPool({ file: (_map, t) => Promise.resolve(source(t, reads)), decode, decodeRgba }, { slotEdge: 128, slotsAt: () => 4, nearMetres: 64 });
    // Nothing drawn: no texture is ever wanted or slotted; the means are asked for every set the records name.
    pool.setFaces(
      new Map<number, VoxelMaterialFaces>([
        [1, wall('tile')],
        [2, wall('flat')],
        [3, [{ albedo: 'tile', orm: 'mask' }, { albedo: 'stone' }, null]],
      ]),
    );
    for (let i = 0; i < 20 && pool.means.waiting > 0; i++) {
      await settle();
      pool.frame(null, [0, 0, 0], [0, 0, 0], [], i * 33, 1 << 20);
    }
    expect(pool.stats.resident).toBe(0);
    expect(pool.stats.means).toMatchObject({ known: 4, waiting: 0 });
    const lin = (b: number): number => (b / 255 <= 0.04045 ? b / 255 / 12.92 : ((b / 255 + 0.055) / 1.055) ** 2.4);
    // The file's own level of 16² (transcoded whole, apart from the pool) averaged linear: the table's mean.
    const level16 = async (t: string): Promise<number[]> => {
      const whole = await decodeRgba(files[t]!);
      const m = whole.mipmaps.find((l) => l.width <= 16)!;
      const d = m.data as Uint8Array;
      const sum = [0, 0, 0];
      for (let i = 0; i < m.width * m.height; i++) for (let k = 0; k < 3; k++) sum[k]! += lin(d[i * 4 + k]!);
      return sum.map((v) => v / (m.width * m.height));
    };
    const tile = pool.values(1)!.means[0]!;
    const expected = await level16('tile');
    for (let k = 0; k < 3; k++) expect(tile[k]).toBeCloseTo(expected[k]!, 6);
    expect(tile).not.toEqual([1, 1, 1]);
    // A flat file's mean is its colour (within the encoder's rounding).
    const flat = pool.values(2)!.means[0]!;
    [200, 100, 50].forEach((b, k) => expect(Math.abs(flat[k]! - lin(b))).toBeLessThan(0.02));
    // Material 3: its floor (the stone, 256²) read from its head part alone; its sides' means as the table holds them.
    expect(new Set(reads['stone'])).toEqual(new Set([0]));
    expect(pool.values(3)!.means[0]).toEqual(tile);
    const stone = await level16('stone');
    for (let k = 0; k < 3; k++) expect(pool.values(3)!.means[1]![k]).toBeCloseTo(stone[k]!, 6);
    // The light volume bounces the same means: a white look its texture's mean, a tinted one tint × mean.
    const bounce = pool.bounceMeans();
    expect(bounce.get(1)![0]!.slice(0, 3)).toEqual(tile);
    expect(bounce.get(3)![1]!.slice(0, 3)).toEqual(pool.values(3)!.means[1]);
    expect(bounce.get(3)![2]).toBeNull();
    expect(volumeLookBounce({ colour: 0xffffff } as never, bounce.get(1)!, 0)).toEqual(tile.slice(0, 3));
    const grey = new THREE.Color().setHex(0x808080);
    volumeLookBounce({ colour: 0x808080 } as never, bounce.get(2)!, 0).forEach((v, k) => expect(v).toBeCloseTo(grey.r * flat[k]!, 9));
    // With the ORM's glow mask (half the texels 0): what the glow draws is less than the colour, about half; without a mask the same.
    const glow = bounce.get(3)![0]!;
    for (let k = 0; k < 3; k++) {
      expect(glow[3 + k]! / glow[k]!).toBeGreaterThan(0.4);
      expect(glow[3 + k]! / glow[k]!).toBeLessThan(0.6);
    }
    expect(bounce.get(1)![0]!.slice(3, 6)).toEqual(bounce.get(1)![0]!.slice(0, 3));
  }, 60_000);

  it('a page\'s looks: not ready over flat near materials, ready on a full pool once the rest draw their means (the flag a scene\'s ready reads)', async () => {
    const records = [1, 2, 3, 4].map((i) => ({ materialId: `m${i}`, shader: 'standard', params: {}, voxel: { id: i, use: 'construction', surfaces: { wall: { albedo: `tile#${i}` } } } })) as unknown as VoxelLookRecord[];
    const written: Written[] = [];
    const renderer = recordingRenderer(written, []);
    const level = { id: 'low', lighting: 'low' } as never;
    const looks = new WorldLooks({
      opts: { mapFile: (_map, t) => Promise.resolve(source(t.split('#')[0]!, {})), decode, decodeRgba, residency: { level: () => level } },
      surfaces: () => [],
      renderer: () => renderer,
      // A device of two array layers: two slots for four near textures.
      maxLayers: () => 2,
      uses: () => ({ eye: [0, 0, 0], uses: [1, 2, 3, 4].map((m) => ({ x: m * 4, y: 0, z: 0, radius: 2, materials: [m] })) }),
      meansGiven: () => undefined,
      applied: () => undefined,
    });
    looks.load(records);
    // Records with sets and no pool yet: the near materials draw flat: not ready.
    expect(looks.ready()).toBe(false);
    looks.frame(0);
    expect(looks.ready()).toBe(false);
    let now = 0;
    for (let i = 0; i < 80 && !looks.ready(); i++) {
      await settle();
      now += 33;
      looks.frame(now);
    }
    expect(looks.ready()).toBe(true);
    // The counts of the next frame (a frame's misses are counted before its writes).
    looks.frame(now + 33);
    expect(looks.ready()).toBe(true);
    const s = looks.stats()!;
    expect([s.slots, s.maps.albedo.resident, s.maps.albedo.overflow, s.misses]).toEqual([2, 2, 2, 0]);
    // The two past the slots draw their means (known), never white.
    const fallback = [1, 2, 3, 4].map((m) => looks.pool!.values(m)!).filter((v) => v.layers.albedo[0] < 0);
    expect(fallback).toHaveLength(2);
    for (const v of fallback) expect(v.means[0]).not.toBeNull();
  }, 60_000);

  it('sizes its slots by the largest file opened (at most the level\'s), its slot count from the memory at that size; a larger file makes the arrays again and the slots refill', async () => {
    // A budget of eight 64² sets: two at 128².
    const budget = 3 * Math.floor((64 * 64 * 4) / 3) * 8;
    const slotsAt = (e: number): number => voxelPoolSlots(budget, e, 1, 256);
    const written: Written[] = [];
    const renderer = recordingRenderer(written, []);
    const pool = new VoxelMaterialPool({ file: (_map, t) => Promise.resolve(source(t, {})), decode, decodeRgba }, { slotEdge: 128, slotsAt, nearMetres: 64, inFlight: 8 });
    let now = 0;
    const run = async (uses: { x: number; y: number; z: number; radius: number; materials: number[] }[]): Promise<void> => {
      for (let i = 0; i < 80; i++) {
        pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 1 << 20);
        now += 33;
        if (i > 2 && pool.ready() && pool.stats.misses === 0 && pool.means.waiting === 0) break;
        await settle();
      }
    };
    // Before any file is opened: the level's edge counts the slots (the fewest).
    expect([pool.stats.slotEdge, pool.stats.slots]).toEqual([0, slotsAt(128)]);
    pool.setFaces(new Map([[1, wall('brick')]]));
    await run([{ x: 0, y: 0, z: 0, radius: 4, materials: [1] }]);
    // The 64² brick alone: 64² slots, eight of them; it fills its slot to level 0.
    const chain = (e: number): number => {
      let n = 0;
      for (let k = 0; (e >> k) >= 1; k++) n += Math.ceil(Math.max(1, e >> k) / 4) ** 2 * 16;
      return n;
    };
    let s = pool.stats;
    expect([s.slotEdge, s.slots, s.remakes, pool.textures.albedo!.image.width]).toEqual([64, 8, 0, 64]);
    expect(Math.floor(pool.values(1)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(0);
    expect(s.maps.albedo.bytes / pool.textures.albedo!.image.depth).toBe(chain(64));
    // A 128² tile bound and drawn, a 256² stone bound and not drawn: the arrays made again at 128² (the level's edge
    // bounds the stone), two slots; the brick refilled from its smallest level, now at slot level 1.
    const before = written.length;
    pool.setFaces(new Map([[1, wall('brick')], [2, wall('tile')], [3, wall('stone')]]));
    await run([{ x: 0, y: 0, z: 0, radius: 4, materials: [1, 2] }]);
    s = pool.stats;
    expect([s.slotEdge, s.slots, s.remakes, pool.textures.albedo!.image.width]).toEqual([128, 2, 1, 128]);
    expect(s.maps.albedo.bytes / pool.textures.albedo!.image.depth).toBe(chain(128));
    expect(Math.floor(pool.values(1)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(1);
    expect(Math.floor(pool.values(2)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(0);
    const brickSlot = Math.floor(pool.values(1)!.layers.albedo[0]) % VOXEL_SLOT_STRIDE;
    const refill = written.slice(before).filter((w) => w.texture.endsWith('albedo') && w.layer === brickSlot).map((w) => w.level);
    expect(refill).toEqual([7, 6, 5, 4, 3, 2, 1]);
    // The stone's mean was read (its file opened at 256²): still one remake.
    expect(pool.means.widest).toBe(256);
    expect(pool.stats.remakes).toBe(1);
  }, 60_000);

  it('draws a neutral grey for a texture whose mean is not read yet (never white), and reads the means nearest first', async () => {
    // A transcoder to RGBA that holds every read until let go: the order asked is the order read.
    const held: { ktx2: Uint8Array; go: () => void }[] = [];
    const holding = (ktx2: Uint8Array): Promise<DecodedLevels> => new Promise((resolve) => held.push({ ktx2, go: () => void decodeRgba(ktx2).then(resolve) }));
    const order: string[] = [];
    const n = MEANS_IN_FLIGHT + 8;
    const names = Array.from({ length: n }, (_, i) => `tile#${i + 1}`);
    const pool = new VoxelMaterialPool(
      { file: (map, t) => (map === 'albedo' && !order.includes(t) && order.push(t), Promise.resolve(source(t.split('#')[0]!, {}))), decode, decodeRgba: holding },
      { slotEdge: 128, slotsAt: () => 2, nearMetres: 1000 },
    );
    // Asked in id order (1 first) when the records come, before anything is drawn.
    const faces = new Map<number, VoxelMaterialFaces>(names.map((t, i) => [i + 1, wall(t)]));
    pool.setFaces(faces);
    await settle();
    // The first reads went out in the order asked; drawn now with the eye beside the last ids: the rest nearest first.
    const uses = names.map((_, i) => ({ x: (n - i) * 10, y: 0, z: 0, radius: 1, materials: [i + 1] }));
    pool.frame(null, [0, 0, 0], [0, 0, 0], uses, 0, 0);
    expect(order.slice(0, MEANS_IN_FLIGHT)).toEqual(names.slice(0, MEANS_IN_FLIGHT));
    // Nothing read yet: every side with a set draws the neutral grey, the side with none white (the look's colour).
    const v = pool.values(1)!;
    expect(v.means[0]).toEqual(MEAN_UNKNOWN);
    expect(v.means[1]).toBeNull();
    expect(MEAN_UNKNOWN.every((c) => c > 0.1 && c < 0.5)).toBe(true);
    const surface = createVoxelSurface(
      { cellMetres: VOXEL_SIZE_M, side: shaderGridSide(32), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS },
      { look: () => ({ colour: 0xffffff, pattern: 0 }), blendMetres: 0.5 },
    );
    surface.setTextures({ albedo: new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4 * 2), 4, 4, 2) }, (m) => pool.values(m));
    const entry = surface.tableEntry(1);
    expect(entry.layers[0]).toBe(-1);
    expect(entry.means[0]).toEqual(MEAN_UNKNOWN.map((c) => Math.fround(c)));
    expect(entry.means[0]).not.toEqual([1, 1, 1]);
    expect(entry.means[1]).toEqual([1, 1, 1]);
    // Let the reads go one at a time: after the first ones, the waiting are read nearest first (the highest ids).
    for (let i = 0; i < 200 && pool.means.waiting > 0; i++) {
      held.shift()?.go();
      await settle();
      pool.frame(null, [0, 0, 0], [0, 0, 0], uses, i * 33, 0);
    }
    expect(pool.means.waiting).toBe(0);
    expect(order.slice(MEANS_IN_FLIGHT)).toEqual(names.slice(MEANS_IN_FLIGHT).reverse());
    // Read: its own mean, no longer the grey.
    expect(pool.values(1)!.means[0]).not.toEqual(MEAN_UNKNOWN);
  }, 60_000);
});
