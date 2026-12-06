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
 * settle, while a near texture still streaming holds it.
 */
import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import * as THREE from 'three';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { VoxelMaterialFaces } from '@thirdlight/project-model';
import { createInlineTextureEncoder, type PackLayer } from '../packages/backend/src/texture-encode';
import { wholeKtx2Source } from '../packages/three-adapter/src/texture-streaming';
import { VoxelMaterialPool } from '../packages/three-adapter/src/voxel-material-pool';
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

/** A worker thread transcoding KTX2s to BC7 with three's Basis transcoder (the page's KTX2 loader does this in its workers). */
const WORKER = `
const { parentPort, workerData, threadId } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = workerData.dir;
const factory = new Function('require', '__filename', '__dirname', readFileSync(join(dir, 'basis_transcoder.js'), 'utf8') + '\\n;return BASIS;');
const ready = factory(require, join(dir, 'basis_transcoder.js'), dir)({ wasmBinary: new Uint8Array(readFileSync(join(dir, 'basis_transcoder.wasm'))) }).then((m) => (m.initializeBasis(), m));
parentPort.on('message', async ({ id, ktx2 }) => {
  const basis = await ready;
  const f = new basis.KTX2File(ktx2);
  const levels = [];
  if (f.startTranscoding()) {
    for (let l = 0; l < f.getLevels(); l++) {
      const data = new Uint8Array(f.getImageTranscodedSizeInBytes(l, 0, 0, 6));
      if (!f.transcodeImage(data, l, 0, 0, 6, 0, -1, -1)) break;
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
  const decode = (ktx2: Uint8Array): Promise<DecodedLevels> => {
    decodes++;
    const id = next++;
    return new Promise((resolve) => {
      waiting.set(id, (mipmaps) => resolve({ mipmaps, format: THREE.RGBA_BPTC_Format, type: THREE.UnsignedByteType, dispose: () => undefined }));
      worker.postMessage({ id, ktx2: ktx2.slice() });
    });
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
    const pool = new VoxelMaterialPool({ file: (map, t) => (asked.push(`${map}:${t}`), Promise.resolve(files[t] === undefined ? null : source(t, reads))), decode }, { slotEdge: 128, slots: 8, nearMetres: 64, inFlight: 8 });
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
    // One read a (map, texture): the shared tile asked once.
    expect(asked.filter((a) => a === 'albedo:tile')).toHaveLength(1);
    expect(asked).toHaveLength(5);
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
    const pool = new VoxelMaterialPool({ file: (_map, t) => Promise.resolve(source(t.split('#')[0]!, {})), decode }, { slotEdge: 128, slots: 6, nearMetres: 64, inFlight: 8 });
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
});
