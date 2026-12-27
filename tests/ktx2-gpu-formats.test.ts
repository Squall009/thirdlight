/**
 * The GPU format the page's KTX2 decoder gives a picture: one for every picture where the GPU has BC7, and plain pixels
 * for those whose sides end inside a compressed block (4 × 4 texels) where it refuses them compressed. three's own
 * loader and transcoder run here, on the formats and the adapter each test gives the page.
 */
import { resolveObjectURL } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import * as THREE from 'three';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { encodeKtx2, type Ktx2Mode } from '../packages/backend/src/texture-encode';
import { buildKtx2Subset, readKtx2Layout } from '../packages/project-model/src/ktx2-levels';
import { formatBlock } from '../packages/three-adapter/src/voxel-slot-files';

const BASIS = join(process.cwd(), 'node_modules', 'three', 'examples', 'jsm', 'libs', 'basis');
const COLOUR = [200, 60, 40];

/** A picture of one colour, with an alpha where one is given, as an import of `mode` stores it. */
async function picture(width: number, height: number, mode: Ktx2Mode = 'color', alpha: readonly number[] = []): Promise<Uint8Array> {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, alpha.length > 0 ? 6 : 2], 8);
  const row = Buffer.from([0, ...Array.from({ length: width }, () => [...COLOUR, ...alpha]).flat()]);
  const png = Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), pngChunk('IEND', new Uint8Array(0))]);
  const made = await encodeKtx2(new Uint8Array(png), mode);
  if (!made.ok) throw new Error(made.message);
  return new Uint8Array(made.ktx2);
}

/** Levels `first` to `last` of a file, as a file. */
function levels(file: Uint8Array, first: number, last: number): Uint8Array {
  const r = readKtx2Layout(file);
  if (!r.ok) throw new Error(r.message);
  return buildKtx2Subset(r.layout, first, last, (range) => file.subarray(range.offset, range.offset + range.length));
}

/** The loader's worker, run in this thread. */
class PageWorker {
  private readonly listeners: ((e: { data: unknown }) => void)[] = [];
  private readonly script: Promise<(data: unknown) => void>;
  constructor(url: string) {
    this.script = resolveObjectURL(url)!
      .text()
      .then((body) => {
        let hear: (e: { data: unknown }) => void = () => undefined;
        const self = { addEventListener: (_type: string, l: typeof hear) => (hear = l), postMessage: (data: unknown) => this.listeners.forEach((l) => l({ data })) };
        new Function('self', 'require', '__filename', '__dirname', body)(self, createRequire(import.meta.url), join(BASIS, 'basis_transcoder.js'), BASIS);
        return (data) => hear({ data });
      });
  }
  postMessage(data: unknown): void {
    void this.script.then((hear) => hear(data));
  }
  addEventListener(type: string, listener: (e: { data: unknown }) => void): void {
    if (type === 'message') this.listeners.push(listener);
  }
  terminate(): void {}
}

/** What WebGL 2 says of the compressed formats of a desktop GPU, of an Apple chip in a Mac, and of a phone's. */
const DESKTOP = ['EXT_texture_compression_bptc', 'WEBGL_compressed_texture_s3tc'];
const PHONE = ['WEBGL_compressed_texture_astc', 'WEBGL_compressed_texture_etc'];
const MAC = [...DESKTOP, ...PHONE];

/** A page of its own on a GPU of `formats`, whose WebGPU adapter has `features` (null: a page without WebGPU). */
async function page(features: readonly string[] | null, formats: readonly string[] = DESKTOP) {
  vi.resetModules();
  vi.stubGlobal('Worker', PageWorker);
  vi.stubGlobal('navigator', features === null ? {} : { gpu: { requestAdapter: () => Promise.resolve({ features: new Set(features) }) } });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ getExtension: (name: string) => (formats.includes(name) ? { getSupportedProfiles: () => ['ldr'] } : null) }) }) });
  vi.stubGlobal('fetch', (request: Request) => {
    const bytes = readFileSync(join(BASIS, new URL(request.url).pathname.split('/').pop()!));
    return Promise.resolve({ status: 200, headers: new Headers(), text: () => Promise.resolve(bytes.toString('utf8')), arrayBuffer: () => Promise.resolve(new Uint8Array(bytes).buffer) });
  });
  const ktx2 = await import('../packages/three-adapter/src/ktx2');
  ktx2.setKtx2DecoderBase('http://page.test/decoders/');
  return { ...ktx2, gpu: await import('../packages/three-adapter/src/page-gpu'), streaming: await import('../packages/three-adapter/src/texture-streaming') };
}

/** What a texture is for the GPU: its format, its size, and each level's size and bytes. */
const made = (t: THREE.Texture): unknown => ({ plain: (t as THREE.DataTexture).isDataTexture === true, format: t.format, size: [(t.image as { width: number }).width, (t.image as { height: number }).height], levels: (t.mipmaps as unknown as { width: number; height: number; data: Uint8Array }[]).map((m) => [m.width, m.height, m.data.byteLength]) });

beforeAll(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
afterEach(() => void vi.unstubAllGlobals());

describe('pictures as an import stores them, with and without an alpha, as colour and as data', () => {
  let files: Uint8Array[];
  beforeAll(async () => {
    files = [await picture(64, 64), await picture(64, 64, 'color', [90]), await picture(64, 64, 'data')];
  });
  const formats = async (gpu: readonly string[]): Promise<number[]> => {
    const p = await page([], gpu);
    return Promise.all(files.map(async (f) => (await p.decodeKtx2(f)).format));
  };

  it('come in one format where the GPU has BC7, whatever else it has: they can share an array', async () => {
    const bc7 = files.map(() => THREE.RGBA_BPTC_Format);
    expect(await formats(DESKTOP)).toEqual(bc7);
    expect(await formats(MAC)).toEqual(bc7);
  });

  it('come in formats written by blocks on a phone\'s', async () => {
    const got = await formats(PHONE);
    expect(got).toEqual([THREE.RGB_ETC2_Format, THREE.RGBA_ETC2_EAC_Format, THREE.RGBA_ASTC_4x4_Format]);
    expect(got.map(formatBlock)).toEqual([8, 16, 16].map((bytes) => ({ width: 4, height: 4, bytes })));
  });
});

describe('a picture whose sides end inside a compressed block', () => {
  let odd: Uint8Array;
  let even: Uint8Array;
  beforeAll(async () => {
    [odd, even] = [await picture(60, 34), await picture(64, 32)];
  });

  it('is drawn from plain pixels where the GPU takes whole blocks only; every other picture stays compressed', async () => {
    const p = await page(['texture-compression-bc']);
    const t = await p.decodeKtx2(odd);
    expect(made(t)).toEqual({ plain: true, format: THREE.RGBAFormat, size: [60, 34], levels: [[60, 34], [30, 17], [15, 8], [7, 4], [3, 2], [1, 1]].map(([w, h]) => [w, h, w! * h! * 4]) });
    const texel = [...((t.mipmaps[1] as unknown as { data: Uint8Array }).data.subarray(0, 4))];
    for (const [i, c] of [...COLOUR, 255].entries()) expect(Math.abs(texel[i]! - c)).toBeLessThan(8);
    expect(made(await p.decodeKtx2(even))).toMatchObject({ plain: false, format: THREE.RGBA_BPTC_Format, size: [64, 32] });
  });

  it('stays compressed where the GPU takes it so', async () => {
    const p = await page(['texture-compression-bc', 'texture-compression-unaligned']);
    expect(made(await p.decodeKtx2(odd))).toMatchObject({ plain: false, format: THREE.RGBA_BPTC_Format, size: [60, 34] });
  });

  it('is plain with WebGL 2, whatever adapter the page has', async () => {
    const p = await page(['texture-compression-unaligned']);
    p.gpu.drawsWithWebGl2();
    expect(made(await p.decodeKtx2(odd))).toMatchObject({ plain: true, size: [60, 34] });
    expect(made(await (await page(null)).decodeKtx2(odd))).toMatchObject({ plain: true, size: [60, 34] });
  });

  it('keeps its size with a single level', async () => {
    const p = await page([]);
    expect(made(await p.decodeKtx2(levels(odd, 0, 0)))).toEqual({ plain: true, format: THREE.RGBAFormat, size: [60, 34], levels: [[60, 34, 60 * 34 * 4]] });
  });

  it('inside a model is decoded the same way', async () => {
    const p = await page([]);
    const t = await new Promise<THREE.Texture>((resolve, reject) => void p.sharedKtx2Loader('http://page.test/decoders/').parse(odd.slice().buffer, resolve as never, reject));
    expect(made(t)).toMatchObject({ plain: true, size: [60, 34] });
  });

  it('goes compressed into textures of the caller\'s, whose sides are whole blocks', async () => {
    const p = await page([]);
    expect(made(await p.decodeKtx2(levels(even, 4, 6), { sizes: [] }))).toMatchObject({ plain: false, format: THREE.RGBA_BPTC_Format, levels: [[4, 2, 16], [2, 1, 16], [1, 1, 16]] });
  });

  it('has one format and its own size at every level it streams, plain where one of them ends inside a block', async () => {
    // 600 × 344 is whole blocks, and so is its half; the levels its tail begins with are not. 598 × 342 is not itself.
    for (const [features, plain, width, height] of [[[], true, 600, 344], [['texture-compression-unaligned'], false, 600, 344], [['texture-compression-unaligned'], false, 598, 342]] as const) {
      const file = await picture(width, height);
      const p = await page(features);
      let clock = 0;
      const streamer = p.streaming.createTextureStreamer({ budgetBytes: 1 << 30, now: () => clock });
      const map = await streamer.open('t', p.streaming.wholeKtx2Source(file)!);
      expect(made(map)).toMatchObject({ plain, size: [width >> 3, height >> 3] });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map }));
      mesh.position.z = -0.2;
      const scene = new THREE.Scene().add(mesh);
      await vi.waitFor(() => {
        clock += 200;
        streamer.update(scene, [{ camera: new THREE.PerspectiveCamera(60, 1, 0.1, 100), lines: 720 }]);
        expect(made(map)).toMatchObject({ plain, size: [width, height] });
      });
      streamer.dispose();
    }
  });
});
