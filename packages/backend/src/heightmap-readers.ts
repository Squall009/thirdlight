/**
 * The heightmap readers: an image of a project opened as a {@link HeightSource}
 * (rows of samples on request) for a voxel world's heightmap import. The
 * format is told by the file's first bytes (a raw image, which has none, by
 * its `.r16` / `.raw` name and the size the import gives), never by a guess:
 * anything else is refused, naming what it is when it can be told.
 *
 * Read a window of rows at a time from the file (the import holds only the
 * rows a region tile row needs): TIFF and GeoTIFF (geotiff.js: strips or
 * tiles, any integer or float sample, the GDAL no-data tag), binary PGM, PFM,
 * uncompressed BMP and raw 16-bit. Read whole by their decoder first (none of
 * them reads part of a file): PNG (the model's one PNG decoder, 1 to 16 bits),
 * JPEG (jpeg-js), WebP (libwebp's decoder), ASCII PGM and EXR (three's
 * decoder); those are held as one sample a pixel, up to
 * {@link HEIGHTMAP_WHOLE_PIXELS_MAX}, a cap checked on the size the header
 * gives before the file is read whole or decoded.
 *
 * A sample is the pixel's first channel as stored (grey; red of a colour
 * image). Its range: 0 … 2^bits − 1 for an integer format (255 for 8-bit
 * formats, a PGM's own maximum), 1 for a float one.
 *
 * A colour map (a biome map: `colour` asked) is read as colours instead:
 * each sample is the pixel's 8-bit red, green and blue packed as
 * 0xRRGGBB. Its formats are those that hold colour as 8-bit channels (PNG,
 * JPEG, WebP, 24- or 32-bit BMP), read whole under the same cap.
 */
import { promises as fsp } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { inflateSync } from 'node:zlib';
import { decodePngRgba } from '@thirdlight/project-model/png';
import { imageDimensions } from '@thirdlight/asset-pipeline';
import { decodeExrChannel } from '@thirdlight/three-adapter/exr-decode';
import { HeightmapUnreadable, type HeightmapOpen, type HeightSource } from '@thirdlight/workspace';
import { fromFile } from 'geotiff';
import { decodeImage } from './image-decode';

const { open, readFile, stat } = fsp;
type FileHandle = fsp.FileHandle;

/** The most pixels an image read whole may hold (8192²: a 16-bit sample a pixel is 128 MB); a larger one is read as TIFF, PGM, PFM, BMP or raw. */
export const HEIGHTMAP_WHOLE_PIXELS_MAX = 8192 * 8192;

/** The formats the readers read, as an answer names them. */
export const HEIGHTMAP_FORMATS = 'PNG (8 or 16 bit), TIFF and GeoTIFF (integer or float), JPEG, WebP, BMP, PGM, PFM, EXR, raw 16-bit .r16/.raw with its size';

/** Formats told by their first bytes that the readers do not read. */
const NOT_READ: ReadonlyArray<[string, (b: Uint8Array) => boolean]> = [
  ['GIF', (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38],
  ['KTX2', (b) => b[0] === 0xab && b[1] === 0x4b && b[2] === 0x54 && b[3] === 0x58],
  ['DDS', (b) => b[0] === 0x44 && b[1] === 0x44 && b[2] === 0x53 && b[3] === 0x20],
  ['Radiance HDR', (b) => String.fromCharCode(...b.subarray(0, 10)).startsWith('#?RADIANCE') || String.fromCharCode(...b.subarray(0, 6)) === '#?RGBE'],
  ['Photoshop PSD', (b) => b[0] === 0x38 && b[1] === 0x42 && b[2] === 0x50 && b[3] === 0x53],
  ['JPEG 2000', (b) => b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x00 && b[3] === 0x0c && b[4] === 0x6a && b[5] === 0x50],
  ['QOI', (b) => String.fromCharCode(...b.subarray(0, 4)) === 'qoif'],
  ['AVIF or HEIF', (b) => String.fromCharCode(...b.subarray(4, 8)) === 'ftyp'],
  ['an ASCII PBM or PPM (P1, P3)', (b) => b[0] === 0x50 && (b[1] === 0x31 || b[1] === 0x33)],
  ['a binary PBM (P4)', (b) => b[0] === 0x50 && b[1] === 0x34],
];

const refused = (why: string): never => {
  throw new HeightmapUnreadable(why);
};

/**
 * Refuses an image read whole that is over the cap. Called with the size its header gives, before the file is read or
 * decoded: a decoder holds several copies of the pixels, so an over-cap image refused only after it would already have
 * taken the memory the cap is there to keep.
 */
function capWhole(format: string, width: number, height: number): void {
  if (width * height > HEIGHTMAP_WHOLE_PIXELS_MAX) refused(`the ${format} image is ${width} × ${height} pixels, over the ${HEIGHTMAP_WHOLE_PIXELS_MAX} a ${format} is read whole up to: save it as TIFF, PGM, PFM or raw 16-bit, which are read a strip at a time`);
}

/** A source held whole: the rows are views of one array. */
function wholeSource(format: string, width: number, height: number, unitMax: number, samples: ArrayLike<number>): HeightSource {
  capWhole(format, width, height);
  return {
    format,
    width,
    height,
    unitMax,
    noData: null,
    windowed: false,
    rows: (y0, count) => {
      const out = new Float64Array(count * width);
      for (let i = 0; i < out.length; i++) out[i] = samples[y0 * width + i]!;
      return Promise.resolve(out);
    },
    close: () => Promise.resolve(),
  };
}

/**
 * A source read from the file a row band at a time: `rowAt(y)` is the byte offset of stored row y (bottom-up
 * formats count from the end), `decode` turns one row's bytes into samples.
 */
function fileSource(fh: FileHandle, format: string, width: number, height: number, unitMax: number, rowBytes: number, rowAt: (y: number) => number, decode: (row: Uint8Array, out: Float64Array, at: number) => void): HeightSource {
  return {
    format,
    width,
    height,
    unitMax,
    noData: null,
    windowed: true,
    rows: async (y0, count) => {
      const out = new Float64Array(count * width);
      const buf = new Uint8Array(rowBytes);
      for (let r = 0; r < count; r++) {
        const { bytesRead } = await fh.read(buf, 0, rowBytes, rowAt(y0 + r));
        if (bytesRead < rowBytes) refused(`the ${format} file ends before row ${y0 + r} of ${height}`);
        decode(buf, out, r * width);
      }
      return out;
    },
    close: () => fh.close(),
  };
}

/** The ASCII header fields of a PGM or PFM (magic, then numbers), and where the samples start (after one whitespace). */
function netpbmHeader(b: Uint8Array, fields: number): { values: string[]; dataAt: number } {
  const values: string[] = [];
  let i = 0;
  while (values.length < fields && i < b.length) {
    while (i < b.length && /\s/.test(String.fromCharCode(b[i]!))) i++;
    if (b[i] === 0x23) {
      while (i < b.length && b[i] !== 0x0a) i++;
      continue;
    }
    let tok = '';
    while (i < b.length && !/\s/.test(String.fromCharCode(b[i]!))) tok += String.fromCharCode(b[i++]!);
    values.push(tok);
  }
  if (values.length < fields) refused('the PGM or PFM header is cut short');
  return { values, dataAt: i + 1 };
}

/** Opens `image` of the game folder `gameDir` for reading. */
export const openHeightmap: HeightmapOpen = async (gameDir, spec) => {
  const root = resolve(gameDir);
  const path = resolve(join(root, spec.image));
  if (!path.startsWith(root + sep)) refused(`${spec.image} is not inside the game folder`);
  let size: number;
  try {
    const s = await stat(path);
    if (!s.isFile()) refused(`${spec.image} is not a file`);
    size = s.size;
  } catch (e) {
    if (e instanceof HeightmapUnreadable) throw e;
    return refused(`${spec.image} is not in the game folder`);
  }
  const fh = await open(path, 'r');
  let kept = false;
  try {
    // The first bytes: every format's signature, and a PGM's or PFM's whole header.
    const head = new Uint8Array(Math.min(1024, size));
    await fh.read(head, 0, head.length, 0);
    if (spec.colour === true) return await colourSource(path, spec.image, head);
    const lower = spec.image.toLowerCase();
    const raw = lower.endsWith('.r16') || lower.endsWith('.raw');
    if (spec.size !== undefined && !raw) refused('size is only for a raw image (.r16 or .raw): this image says its own size');
    if (raw) {
      if (spec.size === undefined) refused(`${spec.image} is a raw image: give its size ([width, height] pixels) to read it`);
      const [w, h] = spec.size!;
      if (w * h * 2 !== size) refused(`${spec.image} holds ${size} bytes, not the ${w * h * 2} of ${w} × ${h} 16-bit samples`);
      kept = true;
      return fileSource(fh, 'raw16', w, h, 65535, w * 2, (y) => y * w * 2, (row, out, at) => {
        for (let i = 0; i < w; i++) out[at + i] = row[i * 2]! | (row[i * 2 + 1]! << 8);
      });
    }
    // TIFF (little or big endian, and BigTIFF).
    if ((head[0] === 0x49 && head[1] === 0x49 && (head[2] === 0x2a || head[2] === 0x2b) && head[3] === 0) || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && (head[3] === 0x2a || head[3] === 0x2b))) {
      await fh.close();
      kept = true;
      return await tiffSource(path);
    }
    if (head[0] === 0x50 && (head[1] === 0x35 || head[1] === 0x32)) {
      const { values, dataAt } = netpbmHeader(head, 4);
      const [w, h, max] = [Number(values[1]), Number(values[2]), Number(values[3])];
      if (!(w > 0 && h > 0 && max > 0 && max < 65536)) refused('the PGM header holds no valid size and maximum');
      if (head[1] === 0x32) {
        capWhole('pgm', w, h);
        const text = (await readFile(path)).toString('latin1').replace(/#[^\n]*/g, ' ');
        const nums = text.trim().split(/\s+/).slice(4).map(Number);
        if (nums.length < w * h) refused(`the ASCII PGM holds ${nums.length} samples, not ${w * h}`);
        return wholeSource('pgm', w, h, max, nums);
      }
      const bpp = max < 256 ? 1 : 2;
      if (dataAt + w * h * bpp > size) refused('the PGM file is shorter than its samples');
      kept = true;
      return fileSource(fh, 'pgm', w, h, max, w * bpp, (y) => dataAt + y * w * bpp, (row, out, at) => {
        for (let i = 0; i < w; i++) out[at + i] = bpp === 1 ? row[i]! : (row[i * 2]! << 8) | row[i * 2 + 1]!;
      });
    }
    if (head[0] === 0x50 && (head[1] === 0x66 || head[1] === 0x46)) {
      const { values, dataAt } = netpbmHeader(head, 4);
      const channels = head[1] === 0x66 ? 1 : 3;
      const [w, h, scale] = [Number(values[1]), Number(values[2]), Number(values[3])];
      if (!(w > 0 && h > 0 && Number.isFinite(scale) && scale !== 0)) refused('the PFM header holds no valid size and scale');
      const little = scale < 0;
      if (dataAt + w * h * channels * 4 > size) refused('the PFM file is shorter than its samples');
      kept = true;
      // A PFM stores its rows bottom first.
      return fileSource(fh, 'pfm', w, h, 1, w * channels * 4, (y) => dataAt + (h - 1 - y) * w * channels * 4, (row, out, at) => {
        const view = new DataView(row.buffer, row.byteOffset, row.byteLength);
        for (let i = 0; i < w; i++) out[at + i] = view.getFloat32(i * channels * 4, little);
      });
    }
    if (head[0] === 0x42 && head[1] === 0x4d) return await bmpSource(fh, head, size).then((s) => ((kept = true), s));
    const whole = async (): Promise<Uint8Array> => new Uint8Array(await readFile(path));
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      const dims = imageDimensions(head, 'image/png');
      if (dims === null) return refused('the PNG header could not be read');
      capWhole('png', dims.width, dims.height);
      const bytes = await whole();
      const depth = bytes[24]!;
      const png = decodePngRgba(bytes, { maxPixels: HEIGHTMAP_WHOLE_PIXELS_MAX, inflate: (d, maxOut) => inflateSync(d, { maxOutputLength: maxOut }), channel16: true });
      if (!png.ok) return refused(`the PNG could not be read: ${png.message}`);
      const s = png.png.channel16!;
      // An 8-bit (or palette) image's samples were scaled up by 257: its own 0 … 255 again.
      return depth === 16 ? wholeSource('png', png.png.width, png.png.height, 65535, s) : wholeSource('png', png.png.width, png.png.height, 255, Uint16Array.from(s, (v) => v / 257));
    }
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      const dims = await jpegSize(fh, size);
      if (dims === null) return refused('the JPEG holds no frame header');
      capWhole('jpeg', dims.width, dims.height);
      return firstChannel('jpeg', await decodeImage(await whole(), 'jpeg', HEIGHTMAP_WHOLE_PIXELS_MAX).catch((e: unknown) => refused(`the JPEG could not be read: ${e instanceof Error ? e.message : String(e)}`)));
    }
    if (String.fromCharCode(...head.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...head.subarray(8, 12)) === 'WEBP') {
      const dims = imageDimensions(head, 'image/webp');
      if (dims === null) return refused('the WebP header could not be read');
      capWhole('webp', dims.width, dims.height);
      return firstChannel('webp', await decodeImage(await whole(), 'webp', HEIGHTMAP_WHOLE_PIXELS_MAX).catch((e: unknown) => refused(`the WebP could not be read: ${e instanceof Error ? e.message : String(e)}`)));
    }
    if (head[0] === 0x76 && head[1] === 0x2f && head[2] === 0x31 && head[3] === 0x01) {
      const dims = await exrSize(fh, size);
      capWhole('exr', dims.width, dims.height);
      let exr: ReturnType<typeof decodeExrChannel>;
      try {
        exr = decodeExrChannel(await whole());
      } catch (e) {
        return refused(`the EXR could not be read: ${e instanceof Error ? e.message : String(e)}`);
      }
      return wholeSource('exr', exr.width, exr.height, 1, exr.samples);
    }
    const known = NOT_READ.find(([, test]) => test(head));
    const first = [...head.subarray(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    return refused(`${spec.image} is ${known !== undefined ? `a ${known[0]} image` : `of a format the readers do not know (it starts ${first})`}: the heightmap readers read ${HEIGHTMAP_FORMATS}`);
  } finally {
    if (!kept) await fh.close().catch(() => undefined);
  }
};

/** A JPEG's size from its frame header, its segments walked through the file (an EXIF or XMP block can put it far in). */
async function jpegSize(fh: FileHandle, size: number): Promise<{ width: number; height: number } | null> {
  const seg = new Uint8Array(9);
  let at = 2;
  while (at + 4 <= size) {
    await fh.read(seg, 0, 9, at);
    if (seg[0] !== 0xff) return null;
    const marker = seg[1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = (seg[2]! << 8) | seg[3]!;
    if (length < 2) return null;
    // Every SOF marker but the DHT (c4), JPG (c8) and DAC (cc) segments that share its range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (seg[5]! << 8) | seg[6]!;
      const width = (seg[7]! << 8) | seg[8]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    at += 2 + length;
  }
  return null;
}

/** The longest EXR header read for its data window (its attributes come first; a usual header is well under a KB). */
const EXR_HEADER_BYTES_MAX = 64 * 1024;

/** An EXR's size from its header's `dataWindow` (box2i: x and y min, x and y max, inclusive), read before any pixel. */
async function exrSize(fh: FileHandle, size: number): Promise<{ width: number; height: number }> {
  const b = new Uint8Array(Math.min(size, EXR_HEADER_BYTES_MAX));
  await fh.read(b, 0, b.length, 0);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const cstr = (from: number): [string, number] => {
    let end = from;
    while (end < b.length && b[end] !== 0) end++;
    if (end >= b.length) refused('the EXR header is cut short or too long to read');
    return [String.fromCharCode(...b.subarray(from, end)), end + 1];
  };
  let at = 8;
  for (;;) {
    const [name, afterName] = cstr(at);
    if (name === '') break;
    const [type, afterType] = cstr(afterName);
    if (afterType + 4 > b.length) refused('the EXR header is cut short or too long to read');
    const length = v.getInt32(afterType, true);
    const body = afterType + 4;
    if (length < 0 || body + length > b.length) refused('the EXR header is cut short or too long to read');
    if (name === 'dataWindow' && type === 'box2i' && length === 16) {
      const width = v.getInt32(body + 8, true) - v.getInt32(body, true) + 1;
      const height = v.getInt32(body + 12, true) - v.getInt32(body + 4, true) + 1;
      if (!(width > 0 && height > 0)) refused('the EXR data window is empty');
      return { width, height };
    }
    at = body + length;
  }
  return refused('the EXR header names no data window');
}

function firstChannel(format: string, img: { width: number; height: number; data: Uint8Array }): HeightSource {
  const s = new Uint8Array(img.width * img.height);
  for (let i = 0; i < s.length; i++) s[i] = img.data[i * 4]!;
  return wholeSource(format, img.width, img.height, 255, s);
}

/** A TIFF or GeoTIFF read through geotiff.js a window of rows at a time (its strips or tiles). */
async function tiffSource(path: string): Promise<HeightSource> {
  let tiff: Awaited<ReturnType<typeof fromFile>>;
  let image: Awaited<ReturnType<Awaited<ReturnType<typeof fromFile>>['getImage']>>;
  try {
    tiff = await fromFile(path);
    image = await tiff.getImage();
  } catch (e) {
    return refused(`the TIFF could not be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  const width = image.getWidth();
  const height = image.getHeight();
  const bits = image.getBitsPerSample(0);
  const format = image.getSampleFormat(0) ?? 1;
  if (format !== 1 && format !== 2 && format !== 3) refused(`the TIFF's samples are of format ${format}, not unsigned, signed or float`);
  const unitMax = format === 3 ? 1 : format === 2 ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
  const noData = image.getGDALNoData();
  const close = (): Promise<void> => (tiff as unknown as { close?: () => Promise<void> | void }).close?.() as Promise<void> ?? Promise.resolve();
  return {
    format: 'tiff',
    width,
    height,
    unitMax,
    noData,
    windowed: true,
    rows: async (y0, count) => {
      let r: ArrayLike<number>;
      try {
        r = (await image.readRasters({ window: [0, y0, width, y0 + count], samples: [0], interleave: true })) as unknown as ArrayLike<number>;
      } catch (e) {
        return refused(`the TIFF's rows ${y0} … ${y0 + count - 1} could not be read: ${e instanceof Error ? e.message : String(e)}`);
      }
      return Float64Array.from(r);
    },
    close: async () => {
      await close();
    },
  };
}

/** An uncompressed BMP (8-bit palette or grey, 16, 24 or 32 bits a pixel), read a row at a time; its first channel is red. */
async function bmpSource(fh: FileHandle, head: Uint8Array, size: number): Promise<HeightSource> {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const dataAt = v.getUint32(10, true);
  const infoSize = v.getUint32(14, true);
  if (infoSize < 40) refused('the BMP has an OS/2 header the readers do not read');
  const width = v.getInt32(18, true);
  const rawHeight = v.getInt32(22, true);
  const bpp = v.getUint16(28, true);
  const compression = v.getUint32(30, true);
  if (compression !== 0 && compression !== 3) refused(`the BMP is compressed (method ${compression}): save it uncompressed`);
  if (![8, 16, 24, 32].includes(bpp)) refused(`the BMP has ${bpp} bits a pixel: the readers read 8, 16, 24 or 32`);
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const rowBytes = Math.ceil((width * bpp) / 32) * 4;
  if (dataAt + rowBytes * height > size) refused('the BMP file is shorter than its pixels');
  let palette: Uint8Array | null = null;
  if (bpp === 8) {
    const colours = v.getUint32(46, true) || 256;
    palette = new Uint8Array(colours * 4);
    await fh.read(palette, 0, palette.length, 14 + infoSize);
  }
  // 16 and 32 bits: the red channel's mask (bit fields, else the default 5-5-5 or 8-8-8-8).
  let mask = bpp === 16 ? 0x7c00 : 0x00ff0000;
  if (compression === 3) {
    const m = new Uint8Array(4);
    await fh.read(m, 0, 4, infoSize >= 52 ? 54 : 14 + infoSize);
    mask = new DataView(m.buffer).getUint32(0, true);
  }
  const shift = mask === 0 ? 0 : 31 - Math.clz32(mask & -mask);
  const maskMax = mask === 0 ? 1 : mask >>> shift;
  const unitMax = bpp === 8 || bpp === 24 ? 255 : maskMax;
  return fileSource(fh, 'bmp', width, height, unitMax, rowBytes, (y) => dataAt + (topDown ? y : height - 1 - y) * rowBytes, (row, out, at) => {
    const view = new DataView(row.buffer, row.byteOffset, row.byteLength);
    for (let i = 0; i < width; i++) {
      if (bpp === 8) out[at + i] = palette![row[i]! * 4 + 2]!;
      else if (bpp === 24) out[at + i] = row[i * 3 + 2]!;
      else if (bpp === 16) out[at + i] = (view.getUint16(i * 2, true) & mask) >>> shift;
      else out[at + i] = (view.getUint32(i * 4, true) & mask) >>> shift;
    }
  });
}

/** The formats a colour map is read from, as an answer names them. */
export const COLOUR_MAP_FORMATS = 'PNG, JPEG, WebP or 24/32-bit BMP';

/** A colour map read whole: each pixel's red, green and blue packed as 0xRRGGBB. */
async function colourSource(path: string, image: string, head: Uint8Array): Promise<HeightSource> {
  const packed = (format: string, width: number, height: number, rgba: Uint8Array): HeightSource => {
    const s = new Uint32Array(width * height);
    for (let i = 0; i < s.length; i++) s[i] = (rgba[i * 4]! << 16) | (rgba[i * 4 + 1]! << 8) | rgba[i * 4 + 2]!;
    return wholeSource(format, width, height, 0xffffff, s);
  };
  const whole = async (): Promise<Uint8Array> => new Uint8Array(await readFile(path));
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
    const dims = imageDimensions(head, 'image/png');
    if (dims === null) return refused('the PNG header could not be read');
    capWhole('png', dims.width, dims.height);
    const png = decodePngRgba(await whole(), { maxPixels: HEIGHTMAP_WHOLE_PIXELS_MAX, inflate: (d, maxOut) => inflateSync(d, { maxOutputLength: maxOut }) });
    if (!png.ok) return refused(`the PNG could not be read: ${png.message}`);
    return packed('png', png.png.width, png.png.height, png.png.rgba);
  }
  const decoded = async (format: 'jpeg' | 'webp'): Promise<HeightSource> => {
    const img = await decodeImage(await whole(), format, HEIGHTMAP_WHOLE_PIXELS_MAX).catch((e: unknown) => refused(`the ${format === 'jpeg' ? 'JPEG' : 'WebP'} could not be read: ${e instanceof Error ? e.message : String(e)}`));
    return packed(format, img.width, img.height, img.data);
  };
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return decoded('jpeg');
  if (String.fromCharCode(...head.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...head.subarray(8, 12)) === 'WEBP') return decoded('webp');
  if (head[0] === 0x42 && head[1] === 0x4d) {
    const b = await whole();
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const dataAt = v.getUint32(10, true);
    const width = v.getInt32(18, true);
    const rawHeight = v.getInt32(22, true);
    const bpp = v.getUint16(28, true);
    const compression = v.getUint32(30, true);
    if ((bpp !== 24 && bpp !== 32) || (compression !== 0 && compression !== 3)) refused(`the BMP is ${bpp} bits a pixel${compression !== 0 ? `, compressed (method ${compression})` : ''}: a colour map is an uncompressed 24- or 32-bit BMP`);
    const height = Math.abs(rawHeight);
    capWhole('bmp', width, height);
    const rowBytes = Math.ceil((width * bpp) / 32) * 4;
    if (dataAt + rowBytes * height > b.length) refused('the BMP file is shorter than its pixels');
    const rgba = new Uint8Array(width * height * 4);
    const step = bpp / 8;
    for (let y = 0; y < height; y++) {
      const row = dataAt + (rawHeight < 0 ? y : height - 1 - y) * rowBytes;
      for (let i = 0; i < width; i++) {
        // Stored blue, green, red.
        rgba[(y * width + i) * 4] = b[row + i * step + 2]!;
        rgba[(y * width + i) * 4 + 1] = b[row + i * step + 1]!;
        rgba[(y * width + i) * 4 + 2] = b[row + i * step]!;
      }
    }
    return packed('bmp', width, height, rgba);
  }
  return refused(`${image} is not a colour image the readers read: a colour map is ${COLOUR_MAP_FORMATS}`);
}
