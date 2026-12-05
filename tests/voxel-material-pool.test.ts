/**
 * The voxel material pool streaming real files: KTX2s made by the backend's
 * encoder (the call its voxel map files make), transcoded to BC7 by three's
 * Basis transcoder in a real worker thread, and written into the pool's
 * arrays a mip level and a slot at a time through a recording GPU queue.
 * A set is drawn from its slot only once every level of its maps is written;
 * a file smaller than the slot repeats in it with its scale bias in the
 * table; a file not made yet is asked again and picked up once it exists.
 */
import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import * as THREE from 'three';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createInlineTextureEncoder, type PackLayer } from '../packages/backend/src/texture-encode';
import { wholeKtx2Source } from '../packages/three-adapter/src/texture-streaming';
import { wholeFileSource, type DecodedLevels } from '../packages/three-adapter/src/voxel-map-arrays';
import { VOXEL_LAYER_BIAS_STRIDE, VOXEL_LAYER_NOT_RESIDENT } from '@thirdlight/project-model';
import { VoxelMaterialPool } from '../packages/three-adapter/src/voxel-material-pool';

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
const { parentPort, workerData } = require('node:worker_threads');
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
  parentPort.postMessage({ id, levels, threadId: require('node:worker_threads').threadId }, levels.map((l) => l.data.buffer));
});
`;

/** The GPU queue's writes as the pool makes them (WebGPU's writeTexture), on a recording renderer. */
interface Written {
  readonly texture: string;
  readonly level: number;
  readonly layer: number;
  readonly bytes: Uint8Array;
  readonly bytesPerRow: number;
  readonly size: { width: number; height: number; depthOrArrayLayers: number };
}

function recordingRenderer(written: Written[]): Parameters<VoxelMaterialPool['frame']>[0] {
  const gpu = new Map<object, { texture: string }>();
  return {
    backend: {
      device: {
        queue: {
          writeTexture: (dst: { texture: { texture: string }; mipLevel: number; origin: { z: number } }, data: Uint8Array, layout: { bytesPerRow: number }, size: Written['size']) =>
            written.push({ texture: dst.texture.texture, level: dst.mipLevel, layer: dst.origin.z, bytes: data.slice(), bytesPerRow: layout.bytesPerRow, size }),
        },
      },
      get: (t: object) => ({ texture: gpu.get(t) }),
      copyTextureToTexture: () => undefined,
    },
    initTexture: (t: THREE.Texture) => {
      if (!gpu.has(t)) gpu.set(t, { texture: t.name });
    },
  } as unknown as Parameters<VoxelMaterialPool['frame']>[0];
}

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

  beforeAll(async () => {
    worker = new Worker(WORKER, { eval: true, workerData: { dir: join(process.cwd(), 'node_modules', 'three', 'examples', 'jsm', 'libs', 'basis') } });
    worker.on('message', (m: { id: number; levels: DecodedLevels['mipmaps']; threadId: number }) => {
      threads.add(m.threadId);
      waiting.get(m.id)?.(m.levels);
      waiting.delete(m.id);
    });
    for (const [id, size, mode, px] of [
      ['stone', 512, 'color', (x: number, y: number) => [x & 255, y & 255, 90, 200]],
      ['brick', 128, 'color', (x: number) => [180, 60 + (x & 63), 40, 255]],
      ['moss', 256, 'data', (x: number, y: number) => [40, (x * y) & 255, 30, 255]],
      ['late', 256, 'color', (x: number, y: number) => [(x ^ y) & 255, 120, 20, 255]],
    ] as const) {
      const r = await encoder.pack([rgbaPng(size, px as (x: number, y: number) => [number, number, number, number])], [all], mode, [null], 'assembled');
      expect(r.ok).toBe(true);
      if (r.ok) files[id] = r.ktx2;
    }
  }, 120_000);

  afterAll(async () => {
    await worker.terminate();
  });

  it('writes each set a level at a time and points the table at its slot once all are written; smaller files repeat with their bias; a late file is picked up', async () => {
    // Set 0: stone 512² albedo, moss normal, no ORM. Set 1: brick 128². Set 2: a file made only later.
    const layers = [
      { albedo: 'stone', normal: 'moss', orm: null },
      { albedo: 'brick', normal: null, orm: '#80ff00ff' },
      { albedo: 'late', normal: null, orm: null },
    ];
    let lateMade = false;
    const reads: number[] = [];
    const pool = new VoxelMaterialPool(
      {
        layers: (set) => layers[set] ?? null,
        file: (_map, t) => {
          if (t === 'late' && !lateMade) return Promise.resolve(null);
          // A small file is one part (it does not stream); a larger one its mip parts, as a build cuts them.
          const s = (wholeKtx2Source(files[t]!) ?? wholeFileSource(files[t]!))!;
          return Promise.resolve({ parts: s.parts, read: (i: number) => (t === 'stone' && reads.push(i), s.read(i)) });
        },
        decode,
      },
      { slotEdge: 256, slots: 4, nearMetres: 64, retryMs: 100, retryMaxMs: 400, inFlight: 4 },
    );
    const written: Written[] = [];
    const renderer = recordingRenderer(written);
    const uses = [
      { x: 0, y: 0, z: 0, radius: 8, materials: [1] },
      { x: 20, y: 0, z: 0, radius: 8, materials: [2] },
      { x: 40, y: 0, z: 0, radius: 8, materials: [3] },
    ];
    const setsOf = (m: number) => [m - 1];
    let now = 0;
    const frame = (budget: number): void => {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, setsOf, now, budget);
      now += 33;
    };
    // Until no transcode has been waiting for three looks in a row (file reads and decodes chain on promises).
    const settle = async (): Promise<void> => {
      for (let idle = 0, i = 0; idle < 3 && i < 200; i++) {
        await new Promise((r) => setTimeout(r, 10));
        idle = waiting.size === 0 ? idle + 1 : 0;
      }
    };
    frame(0);
    expect([0, 1, 2].map((s) => pool.layerValue(s))).toEqual([VOXEL_LAYER_NOT_RESIDENT, VOXEL_LAYER_NOT_RESIDENT, VOXEL_LAYER_NOT_RESIDENT]);
    await settle();
    expect(pool.stats.failures).toBe(1);
    // A small budget: one write a frame (a level of one map); the table still says not resident until the last.
    const perSet = 3 * 9;
    for (let i = 0; i < perSet - 1; i++) frame(1);
    expect(written).toHaveLength(perSet - 1);
    expect(pool.layerValue(0)).toBe(VOXEL_LAYER_NOT_RESIDENT);
    for (let i = 0; i < perSet + 5; i++) frame(1);
    // The two sets whose files are there (the late one is not made yet).
    expect(written).toHaveLength(2 * perSet);
    // Every write one level of one slot, the level's own size (a level under a block written as one whole block).
    for (const w of written) {
      const edge = Math.max(1, 256 >> w.level);
      expect(w.size.depthOrArrayLayers).toBe(1);
      expect(w.size.width).toBe(Math.max(4, edge));
      expect(w.bytes.byteLength).toBe(Math.ceil(edge / 4) ** 2 * 16);
    }
    const slotOf = (s: number): number => pool.layerValue(s) % VOXEL_LAYER_BIAS_STRIDE;
    // The stone (512²) sits at bias 0 from its level 1; the brick (128²) repeats 2 × 2 at bias 1.
    expect(pool.layerValue(0)).toBe(slotOf(0));
    expect(pool.layerValue(1)).toBe(slotOf(1) + VOXEL_LAYER_BIAS_STRIDE);
    expect(pool.layerValue(2)).toBe(VOXEL_LAYER_NOT_RESIDENT);
    // The stone's level-0 part was never read (the slot keeps 256² and below).
    const level0 = wholeKtx2Source(files['stone']!)!.parts.findIndex((p) => p.levels.includes(0));
    expect(reads).not.toContain(level0);
    // Byte for byte: the slot's level 0 of the stone is the file's level 1 as the worker transcodes it; the brick's is
    // its own level 0 repeated block by block.
    const stone = await decode(files['stone']!);
    const albedoAt = (slot: number, level: number) => written.find((w) => w.texture === 'voxel material pool albedo' && w.layer === slot && w.level === level)!.bytes;
    expect(Buffer.from(albedoAt(slotOf(0), 0)).equals(Buffer.from(stone.mipmaps[1]!.data as Uint8Array))).toBe(true);
    const brick = (await decode(files['brick']!)).mipmaps[0]!.data as Uint8Array;
    const b0 = albedoAt(slotOf(1), 0);
    const row = 256 / 4;
    for (const [x, y] of [[0, 0], [5, 7], [31, 31]]) {
      const src = brick.subarray((y * 32 + x) * 16, (y * 32 + x) * 16 + 16);
      for (const [dx, dy] of [[0, 0], [32, 0], [0, 32], [32, 32]]) expect(Buffer.from(b0.subarray(((y + dy) * row + x + dx) * 16, ((y + dy) * row + x + dx) * 16 + 16)).equals(Buffer.from(src))).toBe(true);
    }
    // Arrays made from the first set's formats: BC7, the albedo sRGB, 4 slots of 256² with 9 levels.
    const albedo = pool.textures.albedo!;
    expect([albedo.format, albedo.colorSpace, albedo.image.depth, albedo.mipmaps.length, albedo.source.dataReady]).toEqual([THREE.RGBA_BPTC_Format, THREE.SRGBColorSpace, 4, 9, false]);
    // The late file: asked again on its back-off while missing, then made and picked up through the same requests.
    const failures = pool.stats.failures;
    expect(failures).toBeGreaterThanOrEqual(1);
    lateMade = true;
    for (let i = 0; i < 40 && pool.layerValue(2) === VOXEL_LAYER_NOT_RESIDENT; i++) {
      frame(1 << 20);
      await settle();
    }
    expect(pool.layerValue(2) % VOXEL_LAYER_BIAS_STRIDE).toBe(slotOf(2));
    frame(0);
    const s = pool.stats;
    expect([s.resident, s.wanted, s.misses, s.slots]).toEqual([3, 3, 0, 4]);
    expect(s.uploads).toBe(3 * perSet);
    // The transcodes ran in the worker thread, not on this one.
    expect(threads.size).toBe(1);
    expect([...threads][0]).not.toBe(0);
    expect(decodes).toBeGreaterThanOrEqual(5);
  }, 60_000);
});
