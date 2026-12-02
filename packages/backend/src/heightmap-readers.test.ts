/**
 * The heightmap readers on real files: one neutral field written in every
 * format the readers read (heightmap-fixtures.ts, each by its own encoder or
 * by hand from the format's layout), each read back to the same samples
 * within its format's precision, rows in the file's top-to-bottom order
 * (BMP and PFM store theirs bottom first, three's EXR decoder hands them so),
 * row windows equal to the whole, the GeoTIFF's no-data tag read, and a file
 * the readers cannot read refused with an answer naming it. An image read
 * whole that is over the pixel cap is refused from its header alone.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HeightmapUnreadable, type HeightSource } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bmpOf, exrOf, jpegOf, neutralField, pfmOf, pgmOf, pngOf, r16Of, tiffOf, webpOf } from './heightmap-fixtures';
import { HEIGHTMAP_WHOLE_PIXELS_MAX, openHeightmap } from './heightmap-readers';
import { testTempBase } from './testing';

const W = 40;
const H = 30;
const field = neutralField(W, H);
let dir = '';

beforeAll(() => {
  dir = mkdtempSync(join(testTempBase(), 'tl-heightmap-readers-'));
  mkdirSync(join(dir, 'maps'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const put = (name: string, bytes: Uint8Array): string => {
  writeFileSync(join(dir, 'maps', name), bytes);
  return `maps/${name}`;
};

/** Every sample of a source, as 0 … 1 of its range. */
async function readAll(s: HeightSource): Promise<number[]> {
  const rows = await s.rows(0, s.height);
  return Array.from(rows, (v) => v / s.unitMax);
}

/** Each format: its file, the format the reader names, whether it reads windows, and its precision (of 0 … 1). */
const CASES: ReadonlyArray<{ name: string; file: () => Promise<Uint8Array> | Uint8Array; format: string; windowed: boolean; within: number; size?: [number, number] }> = [
  { name: 'f8.png', file: () => pngOf(field, 8), format: 'png', windowed: false, within: 0.5 / 255 },
  { name: 'f16.png', file: () => pngOf(field, 16), format: 'png', windowed: false, within: 0.5 / 65535 },
  { name: 'f16.tif', file: () => tiffOf(field, 'uint16'), format: 'tiff', windowed: true, within: 0.5 / 65535 },
  { name: 'f32.tif', file: () => tiffOf(field, 'float32', -9999), format: 'tiff', windowed: true, within: 1e-6 },
  // Lossy even at quality 100: within a few levels of 255.
  { name: 'f.jpg', file: () => jpegOf(field), format: 'jpeg', windowed: false, within: 3 / 255 },
  { name: 'f.webp', file: () => webpOf(field), format: 'webp', windowed: false, within: 0.5 / 255 },
  { name: 'f8.bmp', file: () => bmpOf(field, 8), format: 'bmp', windowed: true, within: 0.5 / 255 },
  { name: 'f24.bmp', file: () => bmpOf(field, 24), format: 'bmp', windowed: true, within: 0.5 / 255 },
  { name: 'f16.pgm', file: () => pgmOf(field, 'binary16'), format: 'pgm', windowed: true, within: 0.5 / 65535 },
  { name: 'f8a.pgm', file: () => pgmOf(field, 'ascii8'), format: 'pgm', windowed: false, within: 0.5 / 255 },
  { name: 'f.pfm', file: () => pfmOf(field), format: 'pfm', windowed: true, within: 1e-6 },
  { name: 'f.exr', file: () => exrOf(field), format: 'exr', windowed: false, within: 1e-6 },
  { name: 'f.r16', file: () => r16Of(field), format: 'raw16', windowed: true, within: 0.5 / 65535, size: [W, H] },
];

describe('the heightmap readers', () => {
  for (const c of CASES) {
    it(`${c.name}: read to the field's samples within its precision, a window of rows equal to the whole`, async () => {
      const path = put(c.name, await c.file());
      const s = await openHeightmap(dir, { image: path, ...(c.size !== undefined ? { size: c.size } : {}) });
      try {
        expect([s.format, s.width, s.height, s.windowed]).toEqual([c.format, W, H, c.windowed]);
        const got = await readAll(s);
        let worst = 0;
        for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i]! - field.samples[i]!));
        expect(worst, `${c.name}: worst difference`).toBeLessThanOrEqual(c.within + 1e-9);
        // Rows 7 … 11 alone are the same rows of the whole (the order and the offsets of a window).
        const part = await s.rows(7, 5);
        expect(Array.from(part, (v) => v / s.unitMax)).toEqual(got.slice(7 * W, 12 * W));
      } finally {
        await s.close();
      }
    });
  }

  it("a GeoTIFF's no-data tag is the source's no-data value", async () => {
    const s = await openHeightmap(dir, { image: put('nd.tif', tiffOf(field, 'float32', -9999)) });
    expect(s.noData).toBe(-9999);
    await s.close();
  });

  it('a format the readers do not read is refused, naming it; an unknown one by its first bytes; a raw image needs its size', async () => {
    const gif = put('f.gif', new TextEncoder().encode('GIF89a\u0001\u0000\u0001\u0000'));
    await expect(openHeightmap(dir, { image: gif })).rejects.toThrow(/a GIF image: the heightmap readers read PNG/);
    const odd = put('f.dat', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    await expect(openHeightmap(dir, { image: odd })).rejects.toThrow(/a format the readers do not know \(it starts 01 02 03 04\)/);
    const raw = put('g.raw', r16Of(field));
    await expect(openHeightmap(dir, { image: raw })).rejects.toThrow(HeightmapUnreadable);
    await expect(openHeightmap(dir, { image: raw, size: [W, H + 1] })).rejects.toThrow(/not the 2480 of 40 × 31/);
    await expect(openHeightmap(dir, { image: 'maps/none.png' })).rejects.toThrow(/not in the project folder/);
  });

  it('an image read whole is refused over the pixel cap from its header, before any decoder runs', async () => {
    // Each file is a header claiming 9000 × 9000 pixels with no pixel data after it (a truncated or patched small
    // image): a decoder handed one fails with its own reason (or allocates the claimed pixels first), so the cap's
    // answer is proof the refusal came from the header before the file was decoded.
    const side = 9000;
    expect(side * side).toBeGreaterThan(HEIGHTMAP_WHOLE_PIXELS_MAX);
    const be32 = (b: Uint8Array, at: number, n: number): void => new DataView(b.buffer, b.byteOffset).setUint32(at, n, false);
    const png = pngOf(field, 16).slice(0, 33);
    be32(png, 16, side);
    be32(png, 20, side);
    const jpg = jpegOf(field);
    let sof = 2;
    while (!(jpg[sof] === 0xff && jpg[sof + 1] === 0xc0)) sof++;
    const jpgHead = jpg.slice(0, sof + 19);
    new DataView(jpgHead.buffer).setUint16(sof + 5, side, false);
    new DataView(jpgHead.buffer).setUint16(sof + 7, side, false);
    const exr = exrOf(field);
    const dw = new TextDecoder('latin1').decode(exr).indexOf('dataWindow\0box2i\0') + 'dataWindow\0box2i\0'.length + 4;
    new DataView(exr.buffer).setInt32(dw + 8, side - 1, true);
    new DataView(exr.buffer).setInt32(dw + 12, side - 1, true);
    const exrHead = exr.slice(0, dw + 16 + 200);
    const pgm = new TextEncoder().encode(`P2\n${side} ${side}\n255\n0 1 2 3\n`);
    for (const [name, bytes, format] of [['big.png', png, 'png'], ['big.jpg', jpgHead, 'jpeg'], ['big.exr', exrHead, 'exr'], ['bigA.pgm', pgm, 'pgm']] as const) {
      await expect(openHeightmap(dir, { image: put(name, bytes) })).rejects.toThrow(`the ${format} image is ${side} × ${side} pixels, over the ${HEIGHTMAP_WHOLE_PIXELS_MAX}`);
    }
  });
});
