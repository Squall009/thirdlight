/**
 * 16-bit RGBA PNGs as data files: the samples are half-float bit patterns,
 * kept exactly (an 8-bit image cannot hold the range of sunlit and dark
 * places). Baked probes and saved lighting are stored so, as texture assets.
 *
 * The engine writes them without row filters and without interlacing. Such a
 * file inflates natively where the platform has `DecompressionStream`, its
 * rows are copied whole and only each sample's two bytes change places; any
 * other PNG goes through the general decoder.
 *
 * This module imports no three.js: the view's worker reads with it too.
 */
import { decodePngRgba, MAX_TEXTURE_EDGE } from '@thirdlight/project-model';
import { isPng, pngBytes } from '@thirdlight/shared';

/** Bytes of a pixel. */
const PIXEL_BYTES = 8;

/** An image's size and its samples (four a pixel, row by row). */
export interface Png16 {
  readonly width: number;
  readonly height: number;
  /** All of their buffer: little-endian, the image's bytes. */
  readonly samples: Uint16Array<ArrayBuffer>;
}

export type Png16Read = ({ readonly ok: true } & Png16) | { readonly ok: false; readonly message: string };

async function zlib(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A 16-bit RGBA PNG of these samples (big-endian, as PNG stores them; no row filter). */
export async function encodePng16(width: number, height: number, samples: Uint16Array): Promise<Uint8Array> {
  const stride = width * PIXEL_BYTES + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let i = 0; i < width * 4; i++) {
      const v = samples[y * width * 4 + i]!;
      raw[row + 1 + i * 2] = v >>> 8;
      raw[row + 2 + i * 2] = v & 0xff;
    }
  }
  const idat = await zlib(raw);
  return pngBytes({ width, height, bitDepth: 16, colorType: 6, idat });
}

/** The 16-bit RGBA PNG's header and its compressed image data, or null for any other PNG (the general decoder reads those). */
function parts16(bytes: Uint8Array): { width: number; height: number; idat: Uint8Array } | null {
  if (!isPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  let header: { width: number; height: number } | null = null;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (body.length !== length) return null;
    if (type === 'IHDR') {
      // 16 bits, RGBA, no interlace.
      if (length < 13 || body[8] !== 16 || body[9] !== 6 || body[12] !== 0) return null;
      header = { width: view.getUint32(at + 8), height: view.getUint32(at + 12) };
    } else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (header === null || parts.length === 0) return null;
  const idat = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of parts) {
    idat.set(b, o);
    o += b.length;
  }
  return { ...header, idat };
}

/** Inflate a zlib stream natively, refusing more than `max` bytes. */
async function inflateNative(z: Uint8Array, max: number): Promise<Uint8Array | null> {
  const reader = new Blob([z as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const out = new Uint8Array(max);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > max) {
      await reader.cancel();
      return null;
    }
    out.set(value, n);
    n += value.length;
  }
  return n === max ? out : null;
}

/** Undo one row's filter where it lies (`above`: the row before it, not there for the first). */
function unfilterRow(filter: number, out: Uint8Array, row: number, stride: number): void {
  const above = row >= stride;
  for (let i = 0; i < stride; i++) {
    const a = i >= PIXEL_BYTES ? out[row + i - PIXEL_BYTES]! : 0;
    const b = above ? out[row + i - stride]! : 0;
    let add: number;
    if (filter === 1) add = a;
    else if (filter === 2) add = b;
    else if (filter === 3) add = (a + b) >> 1;
    else {
      const c = above && i >= PIXEL_BYTES ? out[row + i - stride - PIXEL_BYTES]! : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    out[row + i] = (out[row + i]! + add) & 0xff;
  }
}

/** The samples of 16-bit RGBA rows, each with its filter's number before it (null: not one of PNG's filters). */
function samplesOfRows(raw: Uint8Array, width: number, height: number): Uint16Array<ArrayBuffer> | null {
  const stride = width * PIXEL_BYTES;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const filter = raw[at]!;
    if (filter > 4) return null;
    out.set(raw.subarray(at + 1, at + 1 + stride), y * stride);
    if (filter !== 0) unfilterRow(filter, out, y * stride, stride);
  }
  // PNG has a sample's high byte first: change places, two samples at a time.
  const pairs = new Uint32Array(out.buffer);
  for (let i = 0; i < pairs.length; i++) {
    const v = pairs[i]!;
    pairs[i] = ((v & 0x00ff00ff) << 8) | ((v >>> 8) & 0x00ff00ff);
  }
  return new Uint16Array(out.buffer);
}

/** Any 16-bit RGBA PNG's size and samples (no larger than a texture may be). */
export async function decodePng16(bytes: Uint8Array): Promise<Png16Read> {
  const parts = typeof DecompressionStream === 'function' ? parts16(bytes) : null;
  if (parts !== null) {
    const { width, height } = parts;
    if (width * height > MAX_TEXTURE_EDGE * MAX_TEXTURE_EDGE) return { ok: false, message: 'the image is larger than a texture may be' };
    const raw = await inflateNative(parts.idat, (width * PIXEL_BYTES + 1) * height).catch(() => null);
    const samples = raw === null ? null : samplesOfRows(raw, width, height);
    return samples === null ? { ok: false, message: 'the file does not inflate to its image' } : { ok: true, width, height, samples };
  }
  const decoded = decodePngRgba(bytes, { keep16: true, maxPixels: MAX_TEXTURE_EDGE * MAX_TEXTURE_EDGE });
  if (!decoded.ok) return decoded;
  const { width, height, rgba16 } = decoded.png;
  return rgba16 === undefined ? { ok: false, message: 'the file is not a 16-bit RGBA image' } : { ok: true, width, height, samples: rgba16 as Uint16Array<ArrayBuffer> };
}
