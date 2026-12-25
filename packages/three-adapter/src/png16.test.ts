/** 16-bit data images: the engine's own files and other writers' (row filters, split data, other kinds), against the general decoder. */
import { decodePngRgba } from '@thirdlight/project-model';
import { mulberry32, pngBytes, pngChunk } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { decodePng16, encodePng16 } from './png16';

const WIDTH = 7;
const HEIGHT = 11;
const STRIDE = WIDTH * 8;

/** Samples with every byte in use, neighbours alike and not. */
function samples(seed = 1): Uint16Array {
  const r = mulberry32(seed);
  return Uint16Array.from({ length: WIDTH * HEIGHT * 4 }, (_, i) => (i % 9 < 4 ? 0x3c00 + (i % 5) : Math.floor(r() * 0x10000)));
}

/** The image's rows as a PNG has them, row `y` with filter `filterOf(y)`. */
function filtered(of: Uint16Array, filterOf: (y: number) => number): Uint8Array<ArrayBuffer> {
  const plain = new Uint8Array(STRIDE * HEIGHT);
  of.forEach((v, i) => plain.set([v >>> 8, v & 255], i * 2));
  const at = (y: number, i: number): number => (y < 0 || i < 0 ? 0 : plain[y * STRIDE + i]!);
  const out: number[] = [];
  for (let y = 0; y < HEIGHT; y += 1) {
    const f = filterOf(y);
    out.push(f);
    for (let i = 0; i < STRIDE; i += 1) {
      const [left, up, corner] = [at(y, i - 8), at(y - 1, i), i < 8 ? 0 : at(y - 1, i - 8)];
      const near = left + up - corner;
      const paeth = [left, up, corner].reduce((best, v) => (Math.abs(near - v) < Math.abs(near - best) ? v : best));
      out.push((at(y, i) - [0, left, up, (left + up) >> 1, paeth][f % 5]!) & 255);
    }
  }
  return Uint8Array.from(out);
}

const deflated = async (raw: Uint8Array<ArrayBuffer>): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
const png = async (raw: Uint8Array<ArrayBuffer>, more: Partial<Parameters<typeof pngBytes>[0]> = {}): Promise<Uint8Array> => pngBytes({ width: WIDTH, height: HEIGHT, bitDepth: 16, colorType: 6, idat: await deflated(raw), ...more });

describe('16-bit data images', () => {
  it('come back as they were written, their samples being all of one buffer', async () => {
    const written = samples();
    const file = await encodePng16(WIDTH, HEIGHT, written);
    // Read where it lies in a larger buffer, too.
    const apart = new Uint8Array(file.length + 3);
    apart.set(file, 3);
    for (const bytes of [file, apart.subarray(3)]) {
      const read = await decodePng16(bytes);
      expect(read).toEqual({ ok: true, width: WIDTH, height: HEIGHT, samples: written });
      if (read.ok) expect(new Uint8Array(read.samples.buffer)).toEqual(new Uint8Array(written.buffer));
    }
  });

  it("are read whichever way another writer filtered their rows, as the general decoder reads them", async () => {
    const written = samples(2);
    const ways: ((y: number) => number)[] = [...[0, 1, 2, 3, 4].map((f) => () => f), (y) => y % 5, (y) => 4 - (y % 5), (y) => (y % 3 === 0 ? 0 : 2)];
    for (const way of ways) {
      const file = await png(filtered(written, way));
      const general = decodePngRgba(file, { keep16: true });
      expect(general.ok && general.png.rgba16).toEqual(written);
      expect(await decodePng16(file)).toEqual({ ok: true, width: WIDTH, height: HEIGHT, samples: written });
    }
  });

  it('are read from data in several parts, and interlaced ones by the general decoder', async () => {
    const written = samples(3);
    const idat = await deflated(filtered(written, () => 1));
    const whole = await png(filtered(written, () => 1));
    // The file's one part of data written as three.
    const cut = [0, 5, 40, idat.length];
    const parts = cut.slice(1).map((to, i) => pngChunk('IDAT', idat.subarray(cut[i]!, to)));
    const from = whole.length - 12 - (idat.length + 12);
    const several = new Uint8Array([...whole.subarray(0, from), ...parts.flatMap((p) => [...p]), ...whole.subarray(whole.length - 12)]);
    expect(await decodePng16(several)).toEqual({ ok: true, width: WIDTH, height: HEIGHT, samples: written });
    // Interlaced: seven images of the image's pixels, each finer than the one before.
    const [across, down] = [5, 6];
    const small = written.subarray(0, across * down * 4);
    const rows: number[] = [];
    for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const) {
      for (let y = y0; y < down && x0 < across; y += dy) {
        rows.push(0);
        for (let x = x0; x < across; x += dx) for (const v of small.subarray((y * across + x) * 4, (y * across + x + 1) * 4)) rows.push(v >>> 8, v & 255);
      }
    }
    expect(await decodePng16(await png(Uint8Array.from(rows), { width: across, height: down, interlace: 1 }))).toEqual({ ok: true, width: across, height: down, samples: small });
  });

  it('are refused with why when they are not whole, not of this kind or larger than a texture', async () => {
    const file = await encodePng16(WIDTH, HEIGHT, samples(4));
    const refused = async (bytes: Uint8Array | Promise<Uint8Array>): Promise<string> => {
      const r = await decodePng16(await bytes);
      return r.ok ? 'read' : r.message;
    };
    expect(await refused(file.subarray(0, file.length - 30))).toMatch(/\w/);
    const raw = filtered(samples(4), () => 0);
    // Rows missing, rows too many, a filter PNG does not have.
    expect(await refused(png(raw.subarray(0, raw.length - STRIDE)))).toMatch(/does not inflate/);
    expect(await refused(png(new Uint8Array([...raw, 1])))).toMatch(/does not inflate/);
    expect(await refused(png(filtered(samples(4), (y) => (y === 6 ? 5 : 0))))).toMatch(/does not inflate/);
    // 8 bits a channel: an image to look at.
    expect(await refused(png(new Uint8Array(HEIGHT * (WIDTH * 4 + 1)), { bitDepth: 8 }))).toMatch(/not a 16-bit/);
    expect(await refused(png(raw, { width: 65536, height: 65536 }))).toMatch(/larger/);
    expect(await refused(new Uint8Array(64))).toMatch(/\w/);
  });
});
