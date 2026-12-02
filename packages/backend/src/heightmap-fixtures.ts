/**
 * Heightmap images written by the tests and the benchmark, one writer a
 * format the readers read: each writes the same field (samples 0 … 1, top
 * row first) in its format, by its own encoder where the format has one in
 * reach (PNG's container, geotiff.js, jpeg-js, libwebp) and by hand where the
 * format is a header and rows (BMP, PGM, PFM, EXR, raw). Test data only.
 */
import { deflateSync } from 'node:zlib';
import { pngBytes } from '@thirdlight/shared';
import { writeArrayBuffer } from 'geotiff';
import jpeg from 'jpeg-js';
import { webp } from './test-helpers';

/** A field of samples 0 … 1, `width` × `height`, top row first. */
export interface HeightField {
  readonly width: number;
  readonly height: number;
  readonly samples: Float64Array;
}

/** A smooth neutral field: two crossed waves, 0.05 … 0.95. */
export function neutralField(width: number, height: number): HeightField {
  const samples = new Float64Array(width * height);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) samples[j * width + i] = 0.5 + 0.25 * Math.sin(i * 0.3) + 0.2 * Math.cos(j * 0.23);
  return { width, height, samples };
}

const q = (v: number, max: number): number => Math.round(Math.min(1, Math.max(0, v)) * max);

/** A grey PNG of 8 or 16 bits. */
export function pngOf(f: HeightField, depth: 8 | 16): Uint8Array {
  const bpp = depth / 8;
  const raw = new Uint8Array(f.height * (1 + f.width * bpp));
  for (let j = 0; j < f.height; j++) {
    const at = j * (1 + f.width * bpp);
    for (let i = 0; i < f.width; i++) {
      const v = q(f.samples[j * f.width + i]!, depth === 8 ? 255 : 65535);
      if (depth === 8) raw[at + 1 + i] = v;
      else {
        raw[at + 1 + i * 2] = v >> 8;
        raw[at + 2 + i * 2] = v & 0xff;
      }
    }
  }
  return pngBytes({ width: f.width, height: f.height, bitDepth: depth, colorType: 0, idat: new Uint8Array(deflateSync(raw)) });
}

/** A 16-bit PNG of whole units (metres × `perMetre` from the field's own values in metres). */
export function png16Units(width: number, height: number, units: ArrayLike<number>): Uint8Array {
  const raw = new Uint8Array(height * (1 + width * 2));
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const v = units[j * width + i]!;
      raw[j * (1 + width * 2) + 1 + i * 2] = v >> 8;
      raw[j * (1 + width * 2) + 2 + i * 2] = v & 0xff;
    }
  return pngBytes({ width, height, bitDepth: 16, colorType: 0, idat: new Uint8Array(deflateSync(raw)) });
}

/** A TIFF of unsigned 16-bit samples, or a GeoTIFF of float samples (`values` as they are, a no-data value tagged). */
export function tiffOf(f: HeightField, kind: 'uint16' | 'float32', noData?: number): Uint8Array {
  const values = kind === 'uint16' ? Uint16Array.from(f.samples, (v) => q(v, 65535)) : Float32Array.from(f.samples);
  return tiffValues(f.width, f.height, values, noData);
}

/** A TIFF of the given samples (16-bit unsigned or 32-bit float), GeoTIFF tags when a no-data value is given. */
export function tiffValues(width: number, height: number, values: Uint16Array | Float32Array, noData?: number): Uint8Array {
  const float = values instanceof Float32Array;
  return new Uint8Array(writeArrayBuffer(values, { width, height, BitsPerSample: [float ? 32 : 16], SampleFormat: [float ? 3 : 1], ModelPixelScale: [1, 1, 0], ...(noData !== undefined ? { GDAL_NODATA: String(noData) } : {}) }));
}

/** A JPEG at quality 100 (grey in every channel). */
export function jpegOf(f: HeightField): Uint8Array {
  const data = new Uint8Array(f.width * f.height * 4);
  for (let i = 0; i < f.width * f.height; i++) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = q(f.samples[i]!, 255);
  return new Uint8Array(jpeg.encode({ data, width: f.width, height: f.height }, 100).data);
}

/** A lossless WebP (grey in every channel). */
export function webpOf(f: HeightField): Promise<Uint8Array> {
  const data = new Uint8Array(f.width * f.height * 4);
  for (let i = 0; i < f.width * f.height; i++) {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = q(f.samples[i]!, 255);
    data[i * 4 + 3] = 255;
  }
  return webp(data, f.width, f.height, { lossless: true });
}

/** An uncompressed BMP: 8-bit with a grey palette, or 24-bit; bottom row first, as BMPs store them. */
export function bmpOf(f: HeightField, bpp: 8 | 24): Uint8Array {
  const rowBytes = Math.ceil((f.width * bpp) / 32) * 4;
  const paletteBytes = bpp === 8 ? 1024 : 0;
  const dataAt = 54 + paletteBytes;
  const out = new Uint8Array(dataAt + rowBytes * f.height);
  const v = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  v.setUint32(2, out.length, true);
  v.setUint32(10, dataAt, true);
  v.setUint32(14, 40, true);
  v.setInt32(18, f.width, true);
  v.setInt32(22, f.height, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, bpp, true);
  v.setUint32(34, rowBytes * f.height, true);
  if (bpp === 8) for (let c = 0; c < 256; c++) out[54 + c * 4] = out[55 + c * 4] = out[56 + c * 4] = c;
  for (let j = 0; j < f.height; j++) {
    const at = dataAt + (f.height - 1 - j) * rowBytes;
    for (let i = 0; i < f.width; i++) {
      const s = q(f.samples[j * f.width + i]!, 255);
      if (bpp === 8) out[at + i] = s;
      else out[at + i * 3] = out[at + i * 3 + 1] = out[at + i * 3 + 2] = s;
    }
  }
  return out;
}

/** A PGM: binary (P5) of 16 bits, or ASCII (P2) of 8 bits. */
export function pgmOf(f: HeightField, kind: 'binary16' | 'ascii8'): Uint8Array {
  if (kind === 'ascii8') {
    const lines = [`P2\n# a neutral field\n${f.width} ${f.height}\n255`];
    for (let j = 0; j < f.height; j++) lines.push(Array.from({ length: f.width }, (_, i) => q(f.samples[j * f.width + i]!, 255)).join(' '));
    return new TextEncoder().encode(lines.join('\n') + '\n');
  }
  const head = new TextEncoder().encode(`P5\n${f.width} ${f.height}\n65535\n`);
  const out = new Uint8Array(head.length + f.width * f.height * 2);
  out.set(head);
  for (let i = 0; i < f.width * f.height; i++) {
    const s = q(f.samples[i]!, 65535);
    out[head.length + i * 2] = s >> 8;
    out[head.length + i * 2 + 1] = s & 0xff;
  }
  return out;
}

/** A grey PFM, little-endian (scale −1), bottom row first as PFMs store them. */
export function pfmOf(f: HeightField): Uint8Array {
  const head = new TextEncoder().encode(`Pf\n${f.width} ${f.height}\n-1.0\n`);
  const out = new Uint8Array(head.length + f.width * f.height * 4);
  out.set(head);
  const v = new DataView(out.buffer);
  for (let j = 0; j < f.height; j++) for (let i = 0; i < f.width; i++) v.setFloat32(head.length + ((f.height - 1 - j) * f.width + i) * 4, f.samples[j * f.width + i]!, true);
  return out;
}

/** Raw 16-bit little-endian samples (`.r16`), no header. */
export function r16Of(f: HeightField): Uint8Array {
  const out = new Uint8Array(f.width * f.height * 2);
  for (let i = 0; i < f.width * f.height; i++) {
    const s = q(f.samples[i]!, 65535);
    out[i * 2] = s & 0xff;
    out[i * 2 + 1] = s >> 8;
  }
  return out;
}

/** An OpenEXR scan-line image of one float channel `Y`, uncompressed, top row first (written by hand from the file layout). */
export function exrOf(f: HeightField): Uint8Array {
  const parts: number[] = [];
  const bytes = (...b: number[]): void => void parts.push(...b);
  const str = (s: string): void => bytes(...new TextEncoder().encode(s), 0);
  const i32 = (n: number): void => bytes(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff);
  const f32 = (n: number): void => bytes(...new Uint8Array(new Float32Array([n]).buffer));
  const attr = (name: string, type: string, size: number, body: () => void): void => {
    str(name);
    str(type);
    i32(size);
    body();
  };
  bytes(0x76, 0x2f, 0x31, 0x01);
  i32(2);
  attr('channels', 'chlist', 18 + 1, () => {
    str('Y');
    i32(2);
    bytes(0, 0, 0, 0);
    i32(1);
    i32(1);
    bytes(0);
  });
  attr('compression', 'compression', 1, () => bytes(0));
  attr('dataWindow', 'box2i', 16, () => [0, 0, f.width - 1, f.height - 1].forEach(i32));
  attr('displayWindow', 'box2i', 16, () => [0, 0, f.width - 1, f.height - 1].forEach(i32));
  attr('lineOrder', 'lineOrder', 1, () => bytes(0));
  attr('pixelAspectRatio', 'float', 4, () => f32(1));
  attr('screenWindowCenter', 'v2f', 8, () => (f32(0), f32(0)));
  attr('screenWindowWidth', 'float', 4, () => f32(1));
  bytes(0);
  const tableAt = parts.length;
  const lineBytes = 8 + f.width * 4;
  for (let j = 0; j < f.height; j++) {
    const at = tableAt + f.height * 8 + j * lineBytes;
    i32(at);
    i32(0);
  }
  for (let j = 0; j < f.height; j++) {
    i32(j);
    i32(f.width * 4);
    for (let i = 0; i < f.width; i++) f32(f.samples[j * f.width + i]!);
  }
  return new Uint8Array(parts);
}
