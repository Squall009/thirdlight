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
 * grey, and the means are read nearest first. Through the page's looks: the
 * means reach the table with no array (a world of refused files draws them,
 * ready only once known); a texture with no file listed is refused at once,
 * drawn flat and never fetched again; a Play's slots are sized from the known
 * edges before the first write and never made again; only the materials whose
 * textures changed are rewritten; a load that never settles is let go. A
 * quality change keeps the arrays (capped on the way down) or fills larger
 * ones beside them, the surfaces never without arrays; arrays kept past a
 * smaller level's memory are replaced in the background. The albedo has two slot classes: every planned set a quarter
 * slot (sharpening level by level), the nearest under the memory a full one too (drawn only once whole); each array
 * grows to its class's planned count; each side's ORM mean reaches the table.
 */
import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import * as THREE from 'three';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { voxelPoolSlots, type QualityLevelConfig, type VoxelMaterialFaces } from '@thirdlight/project-model';
import { MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';
import { createInlineTextureEncoder, type PackLayer } from '../packages/backend/src/texture-encode';
import { wholeKtx2Source } from '../packages/three-adapter/src/texture-streaming';
import { volumeLookBounce } from '../packages/three-adapter/src/voxel-light-volume-colours';
import { MEAN_UNKNOWN, MEANS_IN_FLIGHT } from '../packages/three-adapter/src/voxel-material-means';
import { VOXEL_LOAD_STALL_MS, VoxelMaterialPool, type VoxelSlotValues } from '../packages/three-adapter/src/voxel-material-pool';
import { createVoxelSurface, type VoxelSurface } from '../packages/three-adapter/src/voxel-surface';
import { MaterialPoolSwitch, poolSlotsAt, type PoolTarget } from '../packages/three-adapter/src/voxel-material-switch';
import { WorldLooks } from '../packages/three-adapter/src/voxel-world-looks';
import type { VoxelLookRecord } from '../packages/three-adapter/src/voxel-material-looks';
import { MAP_FILE_UNLISTED, wholeFileSource, type DecodedLevels } from '../packages/three-adapter/src/voxel-slot-files';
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
            written.push({ texture: dst.texture.texture, level: dst.mipLevel, layer: dst.origin.z, bytes: data.slice(), size: { ...size } }),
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
      // A metal's ORM: occlusion 1, roughness half, metalness 1, glow mask 1.
      ['metal', 64, 'data', () => [255, 128, 255, 255]],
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
    // One slot read a (map, texture, class): the shared tile asked once for its quarter slot, once for its full slot,
    // once for its mean (the albedos' means are read apart).
    expect(asked.filter((a) => a === 'albedo:tile')).toHaveLength(3);
    expect(asked.filter((a) => a.startsWith('normal:'))).toHaveLength(1);
    // Each of the four albedos asked once more for its quarter slot.
    expect(asked).toHaveLength(13);
    expect(pool.refused()).toEqual([{ map: 'albedo', texture: 'odd', reason: 'shape' }]);
    // One write a frame: the tile's quarter slot gets its levels smallest first, its table value's limit falling to 0;
    // its full slot is drawn only once whole (limit 0 from its first value).
    const limits: number[] = [];
    const fullLimits = new Set<number>();
    const tileSlot = (): number => pool.values(1)!.quarter[0];
    for (let i = 0; i < 800 && written.length < 2000; i++) {
      frame(1);
      await settle();
      const v = tileSlot();
      if (v >= 0) limits.push(Math.floor(v / VOXEL_SLOT_STRIDE));
      const full = pool.values(1)!.layers.albedo[0];
      if (full >= 0) fullLimits.add(Math.floor(full / VOXEL_SLOT_STRIDE));
      if (!pool.ready()) expect(pool.stats.misses + pool.stats.overflow).toBeGreaterThan(0);
      if (pool.stats.misses === 0 && pool.ready() && i > 2) break;
    }
    // Sharpened level by level from the 1×1 (level 5 of the 32² quarter slot) to 0, never coarser again.
    expect(limits[0]).toBe(5);
    expect(limits[limits.length - 1]).toBe(0);
    for (let i = 1; i < limits.length; i++) expect(limits[i]).toBeLessThanOrEqual(limits[i - 1]!);
    expect(new Set(limits).size).toBe(6);
    expect([...fullLimits]).toEqual([0]);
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
    // A level larger than the frame's bytes is written in row bands: joined in order.
    const at = (map: string, slot: number, level: number): Uint8Array => Buffer.concat(written.filter((w) => w.texture === `voxel material pool ${map}` && w.layer === slot && w.level === level).map((w) => w.bytes));
    const stone = await decode(files['stone']!);
    expect(Buffer.from(at('albedo', slotOf(4), 0)).equals(Buffer.from(stone.mipmaps[1]!.data as Uint8Array))).toBe(true);
    const brick = await decode(files['brick']!);
    expect(Buffer.from(at('albedo', slotOf(3), 1)).equals(Buffer.from(brick.mipmaps[0]!.data as Uint8Array))).toBe(true);
    expect(written.some((w) => w.layer === slotOf(3) && w.texture.endsWith('albedo') && w.level === 0)).toBe(false);
    // Every write whole block rows of one level of one slot at its width (a level under a block as one whole block).
    for (const w of written) {
      const edge = Math.max(1, (w.texture.endsWith('quarter') ? 32 : 128) >> w.level);
      expect([w.size.width, w.size.depthOrArrayLayers]).toEqual([Math.max(4, edge), 1]);
      expect(w.bytes.byteLength).toBe((Math.ceil(edge / 4) * 16 * Math.max(4, w.size.height)) / 4);
    }
    // The albedo arrays: BC7, sRGB, made with no image, no deeper than the class plan's three albedos (it grows ahead
    // only up to the sets planned), the quarter's at the quarter edge.
    const albedo = pool.textures.albedo!;
    expect([albedo.format, albedo.colorSpace, albedo.image.depth, albedo.mipmaps.length, albedo.source.dataReady]).toEqual([THREE.RGBA_BPTC_Format, THREE.SRGBColorSpace, 3, 8, false]);
    const quarter = pool.textures.quarter!;
    expect([quarter.format, quarter.colorSpace, quarter.image.width, quarter.image.depth, quarter.mipmaps.length]).toEqual([THREE.RGBA_BPTC_Format, THREE.SRGBColorSpace, 32, 3, 6]);
    expect(pool.ready()).toBe(true);
    const s = pool.stats;
    expect([s.maps.albedo.resident, s.maps.normal.resident, s.maps.albedo.refused.shape, s.misses]).toEqual([3, 1, 1, 0]);
    // The transcodes ran in the worker thread.
    expect(threads.size).toBe(1);
    expect([...threads][0]).not.toBe(0);
    expect(decodes).toBeGreaterThanOrEqual(4);
  }, 60_000);

  it('grows its arrays by copy as slots fill, each to its class\'s planned count; past the full class\'s memory the farthest draw their quarter slots and the pool is ready; a near texture streaming holds the flag', async () => {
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
    // The memory of six full sets: every one of the eight holds a quarter slot, the five nearest the full class too
    // (five full sets beside eight quarter slots fit; six would not). None near draws its mean; the flag settles.
    expect([s.quarterPlanned, s.fullPlanned, s.quarter.resident, s.maps.albedo.resident, s.overflow, s.misses]).toEqual([8, 5, 8, 5, 0, 0]);
    expect(pool.ready()).toBe(true);
    for (let m = 1; m <= 8; m++) expect(pool.values(m)!.quarter[0]).toBeGreaterThanOrEqual(0);
    expect([6, 7, 8].map((m) => pool.values(m)!.layers.albedo[0])).toEqual([-1, -1, -1]);
    expect(pool.values(5)!.layers.albedo[0]).toBeGreaterThanOrEqual(0);
    // Each grown from 4 layers to its class's count by copy (every level), never past it.
    expect([pool.textures.albedo!.image.depth, pool.textures.quarter!.image.depth]).toEqual([5, 8]);
    expect(copies).toEqual([
      { levels: [0, 1, 2, 3, 4, 5, 6, 7], layers: 4 },
      { levels: [0, 1, 2, 3, 4, 5], layers: 4 },
    ]);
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

  it('reads each side\'s ORM mean beside its albedo\'s and hands it to the table: a metal drawn without its full slots stays a metal', async () => {
    const pool = new VoxelMaterialPool({ file: (_map, t) => Promise.resolve(source(t, {})), decode, decodeRgba }, { slotEdge: 128, slotsAt: () => 4, nearMetres: 64 });
    pool.setFaces(new Map<number, VoxelMaterialFaces>([[1, [{ albedo: 'tile', orm: 'metal' }, { albedo: 'brick' }, null]]]));
    for (let i = 0; i < 20 && pool.means.waiting > 0; i++) {
      await settle();
      pool.frame(null, [0, 0, 0], [0, 0, 0], [], i * 33, 1 << 20);
    }
    expect(pool.means.waiting).toBe(0);
    const v = pool.values(1)!;
    // Read from the file's small levels (no slot): R, G, B, A over 255; a side with no ORM has none.
    expect(v.ormMeans[0]![0]).toBeCloseTo(1, 2);
    expect(v.ormMeans[0]![1]).toBeCloseTo(128 / 255, 1);
    expect(v.ormMeans[0]![2]).toBeCloseTo(1, 2);
    expect(v.ormMeans[1]).toBeNull();
    const surface = whiteSurface();
    surface.setTextures({}, (m) => pool.values(m));
    const e = surface.tableEntry(1);
    expect(e.ormMeans[0]![2]).toBeCloseTo(1, 2);
    expect(e.ormMeans[0]![1]).toBeCloseTo(128 / 255, 1);
    surface.dispose();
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
    // Two layers a class: two quarter slots, the same two full; the two past them near, on their means.
    expect([s.slots, s.quarter.resident, s.maps.albedo.resident, s.overflow, s.misses]).toEqual([2, 2, 2, 2, 0]);
    // The two past the slots draw their means (known), never white.
    const fallback = [1, 2, 3, 4].map((m) => looks.pool!.values(m)!).filter((v) => v.quarter[0] < 0);
    expect(fallback).toHaveLength(2);
    for (const v of fallback) expect(v.layers.albedo[0]).toBe(-1);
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

  /** A voxel surface of the shader grids' layout drawing white looks (a textured material's usual tint). */
  const whiteSurface = () =>
    createVoxelSurface(
      { cellMetres: VOXEL_SIZE_M, side: shaderGridSide(32), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS },
      { look: () => ({ colour: 0xffffff, pattern: 0 }), blendMetres: 0.5 },
    );
  /** Records of voxel ids with their wall albedo. */
  const recordsOf = (albedos: Record<number, string>): VoxelLookRecord[] =>
    Object.entries(albedos).map(([id, a]) => ({ materialId: `m${id}`, shader: 'standard', params: {}, voxel: { id: Number(id), use: 'construction', surfaces: { wall: { albedo: a } } } })) as unknown as VoxelLookRecord[];
  const LOW = { id: 'low', lighting: 'low' } as never;

  it('writes the means into the table with no array (through the looks\' give): the grey from the first frame, then the mean; a world whose every file is refused still draws means, and is ready only once they are known', async () => {
    const held: { go: () => void }[] = [];
    const holding = (ktx2: Uint8Array): Promise<DecodedLevels> => new Promise((resolve) => held.push({ go: () => void decodeRgba(ktx2).then(resolve) }));
    const surface = whiteSurface();
    const written: Written[] = [];
    // Every named file is refused a slot (96², not a power of two): no array is ever made.
    const looks = new WorldLooks({
      opts: { mapFile: () => Promise.resolve(source('odd', {})), decode, decodeRgba: holding, residency: { level: () => LOW } },
      surfaces: () => [surface],
      renderer: () => recordingRenderer(written, []),
      uses: () => ({ eye: [0, 0, 0], uses: [{ x: 0, y: 0, z: 0, radius: 2, materials: [1, 2] }] }),
      meansGiven: () => undefined,
      applied: () => undefined,
    });
    looks.load(recordsOf({ 1: 'odd#1', 2: 'odd#2' }));
    looks.frame(0);
    // The first frame: no array, the textured materials draw the neutral grey, never white.
    expect(looks.pool!.textures).toEqual({});
    expect(surface.tableEntry(1).means[0]).toEqual(MEAN_UNKNOWN.map((c) => Math.fround(c)));
    let now = 0;
    for (let i = 0; i < 20; i++) {
      await settle();
      looks.frame((now += 33));
    }
    // Both refused for their shape; the means still held: not ready over the grey.
    expect(looks.pool!.refused().map((r) => r.reason)).toEqual(['shape', 'shape']);
    expect(looks.ready()).toBe(false);
    for (let i = 0; i < 40 && !looks.ready(); i++) {
      held.shift()?.go();
      await settle();
      looks.frame((now += 33));
    }
    expect(looks.ready()).toBe(true);
    expect(written).toEqual([]);
    const lin = (b: number): number => (b / 255 <= 0.04045 ? b / 255 / 12.92 : ((b / 255 + 0.055) / 1.055) ** 2.4);
    // The odd file is one colour (10, 20, 30): each refused material draws it as its mean.
    for (const m of [1, 2]) {
      const e = surface.tableEntry(m);
      expect(e.layers).toEqual([-1, -1, -1]);
      [10, 20, 30].forEach((b, k) => expect(Math.abs(e.means[0]![k]! - lin(b))).toBeLessThan(0.01));
    }
  }, 60_000);

  it('refuses a texture with no file listed at once: settled for the ready flag, never fetched again, drawn flat (its mean white), not named by the pool', async () => {
    const asked: string[] = [];
    const surface = whiteSurface();
    const problems: string[] = [];
    const looks = new WorldLooks({
      opts: { mapFile: (map, t) => (asked.push(`${map}:${t}`), Promise.resolve(t === 'gone' ? MAP_FILE_UNLISTED : source(t, {}))), decode, decodeRgba, residency: { level: () => LOW } },
      surfaces: () => [surface],
      renderer: () => recordingRenderer([], []),
      uses: () => ({ eye: [0, 0, 0], uses: [{ x: 0, y: 0, z: 0, radius: 2, materials: [1, 2] }] }),
      meansGiven: () => undefined,
      problem: (code) => problems.push(code),
      applied: () => undefined,
    });
    looks.load([...recordsOf({ 1: 'gone', 2: 'brick' })]);
    let now = 0;
    for (let i = 0; i < 40 && !looks.ready(); i++) {
      await settle();
      looks.frame((now += 33));
    }
    expect(looks.ready()).toBe(true);
    // A minute of the page's clock: the slot's back-off (1 s doubling) and the means' (5 s) would have asked again.
    for (let i = 0; i < 60; i++) {
      looks.frame((now += 1000));
      await settle();
    }
    // Asked for its quarter slot, its full slot (both in the first frame) and its mean: never again.
    expect(asked.filter((a) => a === 'albedo:gone')).toHaveLength(3);
    expect(looks.pool!.refused()).toEqual([{ map: 'albedo', texture: 'gone', reason: 'missing' }]);
    expect(looks.ready()).toBe(true);
    // Flat: no layer, its mean white (the material's colour × its tint); the brick beside it textured.
    expect(surface.tableEntry(1).layers).toEqual([-1, -1, -1]);
    expect(surface.tableEntry(1).means[0]).toEqual([1, 1, 1]);
    expect(surface.tableEntry(2).layers[0]).toBeGreaterThanOrEqual(0);
    // Named where it was left out (Play's start, the backend's set check), not by the pool.
    expect(problems).toEqual([]);
  }, 60_000);

  it('sizes a Play\'s slots from the files\' known edges before the first write, a large file far away included, and never makes them again after one', async () => {
    const written: Written[] = [];
    const renderer = recordingRenderer(written, []);
    // Known edges as the build's map rows give them: the brick (64²) near, the tile (128²) far and never drawn; the
    // stone (256²) is not known (its row's edge is not asked: it comes into view after the first writes).
    const edges: Record<string, number> = { brick: 64, tile: 128 };
    let materials = [1];
    const looks = new WorldLooks({
      opts: { mapFile: (_map, t) => Promise.resolve(source(t, {})), mapEdge: (_map, t) => edges[t] ?? null, decode, decodeRgba, residency: { level: () => LOW } },
      surfaces: () => [],
      renderer: () => renderer,
      uses: () => ({ eye: [0, 0, 0], uses: [{ x: 0, y: 0, z: 0, radius: 2, materials }, { x: 5000, y: 0, z: 0, radius: 2, materials: [] }] }),
      meansGiven: () => undefined,
      applied: () => undefined,
    });
    looks.load(recordsOf({ 1: 'brick', 2: 'tile', 3: 'stone' }));
    looks.frame(0);
    // Sized at the first frame, before any file is read: the largest known edge.
    expect([looks.stats()!.slotEdge, looks.stats()!.uploads]).toEqual([128, 0]);
    let now = 0;
    const run = async (): Promise<void> => {
      for (let i = 0; i < 80; i++) {
        await settle();
        looks.frame((now += 33));
        if (i > 2 && looks.ready() && looks.stats()!.misses === 0 && looks.pool!.means.waiting === 0) break;
      }
    };
    await run();
    expect(looks.stats()!.uploads).toBeGreaterThan(0);
    // The brick in its 128² slot from slot level 1; the stone's mean read (its file opened at 256²): no remake.
    expect(Math.floor(looks.pool!.values(1)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(1);
    expect(looks.pool!.means.widest).toBe(256);
    // The stone drawn now: laid in at the slots' size (its level 1 at slot level 0), the arrays kept.
    materials = [1, 3];
    await run();
    const s = looks.stats()!;
    expect([s.slotEdge, s.remakes]).toEqual([128, 0]);
    expect(looks.pool!.values(3)!.layers.albedo[0]).toBeGreaterThanOrEqual(0);
    expect(Math.floor(looks.pool!.values(3)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(0);
    expect(written.every((w) => w.size.width <= 128)).toBe(true);
  }, 60_000);

  it('rewrites only the materials whose textures changed and sends only their ranges, one give a frame', async () => {
    const surface = whiteSurface();
    const written: Written[] = [];
    // Fifty materials with sets; 40 and 41 share the tile and are the only ones drawn (once the means are read).
    const albedos: Record<number, string> = {};
    for (let m = 1; m <= 50; m++) albedos[m] = m === 40 || m === 41 ? 'tile' : `brick#${m}`;
    let drawn: number[] = [];
    const looks = new WorldLooks({
      opts: { mapFile: (_map, t) => Promise.resolve(source(t.split('#')[0]!, {})), mapEdge: () => 128, decode, decodeRgba, residency: { level: () => LOW } },
      surfaces: () => [surface],
      renderer: () => recordingRenderer(written, []),
      uses: () => ({ eye: [0, 0, 0], uses: [{ x: 0, y: 0, z: 0, radius: 2, materials: drawn }] }),
      meansGiven: () => undefined,
      applied: () => undefined,
    });
    looks.load(recordsOf(albedos));
    // The first give writes every id.
    looks.frame(0);
    expect(surface.slotWrites.materials).toBe(4095);
    let now = 0;
    const gives: { materials: number; entries: number; writes: number }[] = [];
    for (let i = 0; i < 80 && looks.pool!.means.waiting > 0; i++) {
      await settle();
      const uploads = surface.tableUploads;
      looks.frame((now += 33));
      if (surface.tableUploads > uploads) gives.push({ ...surface.slotWrites, writes: 0 });
    }
    expect(looks.pool!.means.waiting).toBe(0);
    drawn = [40, 41];
    for (let i = 0; i < 120; i++) {
      await settle();
      const uploads = surface.tableUploads;
      const before = written.length;
      looks.frame((now += 33));
      if (surface.tableUploads > uploads) gives.push({ ...surface.slotWrites, writes: written.length - before });
      else expect(written.length).toBe(before);
      if (i > 2 && looks.ready() && looks.stats()!.misses === 0 && looks.pool!.means.waiting === 0) break;
    }
    // Each frame with level writes gave once: the two materials of the tile alone, their ten ranges of two entries (the
    // three maps' layers, the quarter layer, the means, the height depths and the three sides' ORM means).
    const levelFrames = gives.filter((g) => g.writes > 0);
    expect(levelFrames.length).toBeGreaterThan(0);
    expect(levelFrames.reduce((n, g) => n + g.writes, 0)).toBe(written.length);
    for (const g of levelFrames) expect([g.materials, g.entries]).toEqual([2, 20]);
    // Frames with means alone rewrote the materials naming them, never the whole table.
    expect(gives.length).toBeGreaterThan(levelFrames.length);
    for (const g of gives) expect(g.materials).toBeLessThanOrEqual(50);
    expect(surface.tableEntry(40).layers[0]).toBeGreaterThanOrEqual(0);
    expect(surface.tableEntry(40).layers[0]).toBe(surface.tableEntry(41).layers[0]);
    // A frame with nothing changed sends nothing.
    const uploads = surface.tableUploads;
    looks.frame((now += 33));
    expect(surface.tableUploads).toBe(uploads);
  }, 60_000);

  it('lets a load whose read never settles go after the stall time: its slot and in-flight place freed, asked again after a back-off', async () => {
    const asked: string[] = [];
    const never = new Promise<never>(() => undefined);
    const pool = new VoxelMaterialPool({ file: (map, t) => (asked.push(`${map}:${t}`), t === 'stuck' ? never : Promise.resolve(source(t, {}))), decode, decodeRgba }, { slotEdge: 128, slotsAt: () => 4, nearMetres: 64, inFlight: 1 });
    pool.setFaces(new Map([[1, wall('stuck')], [2, wall('brick')]]));
    const renderer = recordingRenderer([], []);
    // The stuck texture is nearer: it takes the one load in flight.
    const uses = [{ x: 0, y: 0, z: 0, radius: 1, materials: [1] }, { x: 10, y: 0, z: 0, radius: 1, materials: [2] }];
    pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, 0, 1 << 20);
    for (let now = 1000; now < VOXEL_LOAD_STALL_MS; now += 1000) {
      await settle();
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 1 << 20);
    }
    // Held the whole time: the brick never started, nothing let go.
    expect([pool.stats.stalls, asked.filter((a) => a === 'albedo:brick').length]).toEqual([0, 1]);
    pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, VOXEL_LOAD_STALL_MS + 1, 1 << 20);
    await settle();
    pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, VOXEL_LOAD_STALL_MS + 34, 1 << 20);
    // Let go in both its classes' arrays (one load in flight each): the brick's loads took the freed places (its
    // quarter and full slot reads beside its mean's).
    expect(pool.stats.stalls).toBe(2);
    expect([pool.stats.maps.albedo.failures, pool.stats.quarter.failures]).toEqual([1, 1]);
    expect(asked.filter((a) => a === 'albedo:brick')).toHaveLength(3);
    // Asked again after its back-off.
    const stuckAsks = asked.filter((a) => a === 'albedo:stuck').length;
    for (let now = VOXEL_LOAD_STALL_MS + 100; now < VOXEL_LOAD_STALL_MS + 5000; now += 500) {
      await settle();
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 1 << 20);
    }
    expect(asked.filter((a) => a === 'albedo:stuck').length).toBeGreaterThan(stuckAsks);
  }, 60_000);
  /** Each array the renderer made: its map, edge and layers. */
  const countingRenderer = (made: { map: string; edge: number; layers: number }[]): Parameters<VoxelMaterialPool['frame']>[0] => {
    const r = recordingRenderer([], []) as unknown as { initTexture: (t: THREE.Texture) => void };
    const init = r.initTexture;
    const seen = new Set<THREE.Texture>();
    r.initTexture = (t: THREE.Texture) => {
      if (!seen.has(t)) made.push({ map: t.name.split(' ').pop()!, edge: t.image.width as number, layers: t.image.depth as number });
      seen.add(t);
      init(t);
    };
    return r as unknown as Parameters<VoxelMaterialPool['frame']>[0];
  };

  it('keeps its arrays across quality levels: low → high fills the larger arrays beside the drawn ones, high → low caps them; arrays made once each size, never a frame without, resident textures stay resident', async () => {
    // Slots of 64² at low, 128² at high (texel density over the 4 m tile); the files 128², their edges known (Play).
    let level = { id: 'low', lighting: 'low', voxelTexelDensity: 16 } as unknown as QualityLevelConfig;
    const made: { map: string; edge: number; layers: number }[] = [];
    const renderer = countingRenderer(made);
    let bound: Partial<Record<string, THREE.Texture>> | null = null;
    let drawn: (m: number) => VoxelSlotValues | null = () => null;
    const disposed = new Set<THREE.Texture>();
    const surface = {
      setTextures: (arrays: Partial<Record<string, THREE.Texture>> | null, values: (m: number) => VoxelSlotValues | null) => {
        bound = arrays;
        drawn = values;
        for (const t of Object.values(arrays ?? {})) t!.addEventListener('dispose', () => disposed.add(t!));
      },
    };
    const looks = new WorldLooks({
      opts: { mapFile: (_map, t) => Promise.resolve(source(t, {})), mapEdge: () => 128, decode, decodeRgba, residency: { level: () => level } },
      surfaces: () => [surface as unknown as VoxelSurface],
      renderer: () => renderer,
      uses: () => ({ eye: [0, 0, 0], uses: [{ x: 0, y: 0, z: 0, radius: 2, materials: [1, 2] }] }),
      meansGiven: () => undefined,
      applied: () => undefined,
    });
    looks.load(recordsOf({ 1: 'tile', 2: 'moss' }));
    let now = 0;
    const settled = (): boolean => looks.ready() && looks.stats()!.misses === 0 && looks.pool!.means.waiting === 0;
    /** Frames until settled; from `checked` on, each frame draws arrays not let go and both textures from their slots. */
    const run = async (checked: boolean, each: () => void = () => undefined): Promise<number> => {
      let frames = 0;
      for (let i = 0; i < 120; i++, frames++) {
        await settle();
        looks.frame((now += 33));
        each();
        if (checked) {
          expect(bound).not.toBeNull();
          expect(Object.keys(bound!)).toEqual(['albedo', 'quarter']);
          expect(disposed.has(bound!.albedo!)).toBe(false);
          expect(disposed.has(bound!.quarter!)).toBe(false);
          for (const m of [1, 2]) expect(drawn(m)!.layers.albedo[0]).toBeGreaterThanOrEqual(0);
        }
        if (i > 2 && settled() && !looks.filling) break;
      }
      return frames;
    };
    await run(false);
    expect([looks.stats()!.slotEdge, bound!.albedo!.image.width]).toEqual([64, 64]);
    const lowArray = bound!.albedo!;
    // Up: a pool at 128² fills beside the drawn one, its bytes counted with it (the frames it spans: the next test),
    // and takes over once the tails are in.
    level = { id: 'high', lighting: 'high', voxelTexelDensity: 32 } as unknown as QualityLevelConfig;
    await run(true, () => {
      const s = looks.stats()!;
      expect(s.bytes).toBe(looks.pool!.bytes + s.transientBytes);
    });
    expect(disposed.has(lowArray)).toBe(true);
    let s = looks.stats()!;
    expect([s.slotEdge, s.transientBytes, s.fills, s.shrinks, bound!.albedo!.image.width]).toEqual([128, 0, 1, 0, 128]);
    for (const m of [1, 2]) expect(Math.floor(drawn(m)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(0);
    const highArray = bound!.albedo!;
    const pools = looks.pools;
    // Down: the 128² arrays kept (within low's memory), the table capped at 64² (slot level 1); nothing made, no remake.
    level = { id: 'low', lighting: 'low', voxelTexelDensity: 16 } as unknown as QualityLevelConfig;
    await run(true);
    s = looks.stats()!;
    expect([s.remakes, s.fills, s.shrinks, looks.pools, bound!.albedo]).toEqual([0, 1, 0, pools, highArray]);
    for (const m of [1, 2]) expect(Math.floor(drawn(m)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(1);
    // Each size made once, the full albedo and its quarter: the first arrays at the two textures named, the larger likewise.
    expect([...made].sort((a, b) => a.edge - b.edge)).toEqual([
      { map: 'quarter', edge: 16, layers: 2 },
      { map: 'quarter', edge: 32, layers: 2 },
      { map: 'albedo', edge: 64, layers: 2 },
      { map: 'albedo', edge: 128, layers: 2 },
    ]);
    // Up again: the cap lifted, the levels still written drawn at once.
    level = { id: 'high', lighting: 'high', voxelTexelDensity: 32 } as unknown as QualityLevelConfig;
    looks.frame((now += 33));
    for (const m of [1, 2]) expect(Math.floor(drawn(m)!.layers.albedo[0] / VOXEL_SLOT_STRIDE)).toBe(0);
    expect(made).toHaveLength(4);
    looks.dispose();
  }, 60_000);

  it('replaces arrays kept past a smaller level\'s memory in the background: the old drawn until the new pool\'s tails are in, both counted meanwhile', async () => {
    const made: { map: string; edge: number; layers: number }[] = [];
    const renderer = countingRenderer(made);
    const faces = new Map([[1, wall('tile')], [2, wall('moss')], [3, wall('mask')]]);
    const sw = new MaterialPoolSwitch((t) => {
      const p = new VoxelMaterialPool({ file: (_map, x) => Promise.resolve(source(x, {})), decode, decodeRgba }, { slotEdge: t.slotEdge, slotsAt: poolSlotsAt(t), nearMetres: 64, inFlight: 8 });
      p.setFaces(faces);
      return p;
    });
    const uses = [{ x: 0, y: 0, z: 0, radius: 2, materials: [1, 2, 3] }];
    let now = 0;
    let bytes = 1 << 20;
    const frames = async (n: number, each: () => void = () => undefined): Promise<void> => {
      for (let i = 0; i < n; i++) {
        await settle();
        sw.frame(renderer, [0, 0, 0], [0, 0, 0], uses, (now += 33), bytes);
        each();
      }
    };
    const high: PoolTarget = { slotEdge: 128, budget: 1 << 26, layers: 256 };
    sw.aim(high);
    await frames(30);
    expect([sw.pool!.slotEdge, sw.pool!.stats.resident, sw.fills]).toEqual([128, 3, 0]);
    // Two 64² sets of memory: the three 128² slots held are past it.
    const low: PoolTarget = { slotEdge: 64, budget: 3 * Math.floor((64 * 64 * 4) / 3) * 2, layers: 256 };
    const old = sw.pool!;
    const oldBytes = old.bytes;
    const before = made.length;
    expect(oldBytes).toBeGreaterThan(low.budget);
    sw.aim(low);
    // A few block rows a frame: the fill spans frames.
    bytes = 512;
    let transient = 0;
    let swapped = -1;
    await frames(40, () => {
      // Arrays drawn every frame; the old ones until the new pool takes over.
      expect(Object.keys(sw.pool!.textures)).toEqual(['albedo', 'quarter']);
      if (sw.fill !== null) {
        expect(sw.pool).toBe(old);
        expect(sw.bytes).toBe(oldBytes + sw.fill.bytes);
        transient = Math.max(transient, sw.transientBytes);
      } else if (swapped < 0) swapped = now;
    });
    expect([sw.shrinks, sw.fills, swapped > 0, transient > 0]).toEqual([1, 1, true, true]);
    expect(sw.pool).not.toBe(old);
    expect([sw.pool!.slotEdge, sw.pool!.stats.slots, sw.transientBytes]).toEqual([64, 2, 0]);
    expect(sw.bytes).toBeLessThanOrEqual(low.budget);
    // One array of each albedo class made for the shrink, at the smaller level's edge.
    expect(made.slice(before).map((m) => [m.map, m.edge]).sort()).toEqual([['albedo', 64], ['quarter', 16]]);
    // Within its own memory: no second shrink.
    await frames(5);
    expect(sw.shrinks).toBe(1);
    sw.dispose();
  }, 60_000);
});
