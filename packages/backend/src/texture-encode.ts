/**
 * KTX2 encoding on import.
 *
 * A PNG, JPEG or WebP texture imported with `ktx2: "color"` or `"normal"` is
 * encoded to a Basis Universal KTX2 with a full mip chain, and the KTX2 is
 * the asset version's stored bytes (the source is recorded as its original,
 * `convertedFrom`, like an FBX converted to GLB):
 *
 * - `color` (albedo, emissive, UI-free colour art): ETC1S, sRGB transfer
 *   function, perceptual, mipmaps filtered in sRGB — small files;
 * - `normal` (tangent-space normal maps): UASTC LDR 4×4 with Zstandard
 *   supercompression, linear, the encoder's normal-map preset (mipmaps
 *   renormalized) — keeps the precision normals need;
 * - `data` (masks, heights, roughness / occlusion / metalness
 *   packed per channel): UASTC LDR 4×4 with Zstandard, linear, mipmaps
 *   filtered in linear space, channels kept apart (ETC1S would mix them).
 *
 * Packing — a KTX2 texture (a texture array with several
 * layers) made from texture assets' images channel by channel: each
 * layer's R, G, B and A come from a channel of a source image or a constant.
 * When every layer is a whole UASTC KTX2 of one size, mip count and colour
 * space (what a game's KTX2-only textures are), the layers are joined without
 * re-encoding (`ktx2-container.ts`). Otherwise every source is decoded — a
 * KTX2 is transcoded to RGBA, or its lossless original (a PNG the backend
 * found) read in its place — and the layers are encoded once; a layer read
 * from transcoded texels is reported re-encoded (a second lossy generation).
 * All sources are the same size; the encoder takes at most 12 Mpix across the
 * layers (4 layers of 1024², 2 of 2048²). One image larger than that (an
 * authored 4096² tile, up to `KTX2_IMAGE_PIXELS_MAX`) is encoded in UASTC in
 * stripes and assembled (`ktx2-striped.ts`), whatever its mode: ETC1S's
 * codebook spans the image, so only UASTC can be made in parts.
 *
 * The encoder is `ktx2-encoder` (pinned; its bundled Basis Universal WASM
 * build, non-threaded), run off the backend's event loop on a small pool of
 * worker threads (`ktx2-worker.ts`) in the deployment, in-process in tests. A WebP source
 * is decoded with libwebp (`image-decode.ts`), so a lossy WebP is encoded from
 * the pixels a browser would draw.
 */
import { availableParallelism, totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';

import { MAX_TEXTURE_LAYERS } from '@thirdlight/project-model/limits';
import * as ktx2Encoder from 'ktx2-encoder';

import { composePageRgba, scaleComposeLayer, type ComposeLayer } from './decal-page-compose';
import { brightnessHeight } from './height-pixels';
import { decodeImage, sourceFormat, type DecodedImage } from './image-decode';
import { makeImageThumbnail } from './image-thumbnail';
import { joinUastcLayers, KTX2_TRANSFER_LINEAR, KTX2_TRANSFER_SRGB, readKtx2 } from './ktx2-container';
import { assembleUastcStripes, encodeUastcStriped, planUastcStripes, type UastcEncode, type UastcStripeJob, type UastcStripePlan } from './ktx2-striped';

export type Ktx2Mode = 'color' | 'normal' | 'data';
export const KTX2_MODES: readonly Ktx2Mode[] = ['color', 'normal', 'data'];
/** The encoder package and its pinned version (recorded with every encoded version). */
export const KTX2_ENCODER = { name: 'ktx2-encoder', version: '0.6.0' } as const;
/**
 * The encoder's source limit (Basis Universal 2.5: 12 Mpix across the
 * slices). Kept: a known limit of the pinned encoder, not of the engine; a
 * larger texture is imported as PNG/JPEG or encoded outside the editor.
 */
export const KTX2_SOURCE_PIXELS_MAX = 12 * 1024 * 1024;
/**
 * The largest single image the backend encodes to KTX2 (decoded, then
 * encoded in stripes of at most `KTX2_SOURCE_PIXELS_MAX`): two 4096² tiles'
 * worth, e.g. 4096 × 8192. Bounded by an encoder worker's memory
 * (`KTX2_WORKER_MEMORY_BYTES`): the pixels and their working copies, about
 * three times 128 MiB, beside the encoder's own memory at a full stripe.
 */
export const KTX2_IMAGE_PIXELS_MAX = 2 * 4096 * 4096;
/**
 * The stripe size the worker pool encodes a large image in: a 4096² top level in eight stripes, so the pool's
 * workers share it beside the one encode of the levels below (2048² with its mips, the longest job). On one
 * thread a 4096² normal map took 155 s, about four times a 2048² one; the blocks are the same at any stripe size.
 */
export const KTX2_STRIPE_PIXELS = 2 * 1024 * 1024;

export type Ktx2EncodeResult =
  | { ok: true; ktx2: Uint8Array; source: { format: 'png' | 'jpeg' | 'webp'; width: number; height: number } }
  | { ok: false; code: 'texture_encode_unsupported' | 'texture_encode_failed'; message: string };

/**
 * One channel of a packed layer: a channel of source image `source`, a
 * height made from its brightness (`brightnessHeight`: the stand-in for an
 * albedo without height in A), or a constant 0–255.
 */
export type PackSource = { source: number; channel: 0 | 1 | 2 | 3 } | { source: number; height: true } | { value: number };
/** A packed layer's R, G, B and A sources. */
export type PackLayer = readonly [PackSource, PackSource, PackSource, PackSource];

/**
 * A packed texture. `reencoded[i]`: layer i was made from texels transcoded
 * out of a lossy KTX2 and encoded again; false where the layer was joined
 * as stored or encoded from a lossless image. `joined`: the UASTC layers were
 * joined without re-encoding.
 */
export type Ktx2PackResult =
  | { ok: true; ktx2: Uint8Array; width: number; height: number; layers: number; reencoded: boolean[]; joined: boolean }
  | { ok: false; code: 'texture_encode_unsupported' | 'texture_encode_failed'; message: string };

export interface TextureEncoder {
  /** How many jobs it runs at once (a caller with many independent jobs keeps this many in flight). */
  readonly parallelism?: number;
  encode(bytes: Uint8Array, mode: Ktx2Mode): Promise<Ktx2EncodeResult>;
  /** An image (PNG, JPEG, WebP or KTX2) as a PNG no larger than `edge` pixels (absent: a tile's thumbnail; Infinity: texel for texel); null when it cannot be read. */
  thumbnail(bytes: Uint8Array, edge?: number): Promise<Uint8Array | null>;
  /**
   * Pack the layers' channels from the source images (PNG/JPEG/WebP/KTX2 bytes) into one KTX2 (an
   * array with several layers). `lossless[i]`: source i's lossless original (a PNG), read in place of
   * a KTX2 source when the layers have to be encoded. `effort`: 'assembled' for what a view waits on
   * (`ASSEMBLED_UASTC_LEVEL`, `ASSEMBLED_ETC1S_LEVEL`); absent: the encoder's defaults, as imports and
   * the pack route use. `uastc`: a colour pack in UASTC instead of ETC1S (a colour array too large for
   * one job is encoded a layer at a time and joined, which only UASTC allows).
   */
  pack(sources: readonly Uint8Array[], layers: readonly PackLayer[], mode: Ktx2Mode, lossless?: readonly (Uint8Array | null)[], effort?: EncodeEffort, uastc?: boolean): Promise<Ktx2PackResult>;
  /** A decal page of side `size` composed of rectangles of the sources, one UASTC layer (`composeKtx2`; 'preview': smaller, sooner). */
  compose(sources: readonly Uint8Array[], layer: ComposeLayer, size: number, mode: Ktx2Mode, lossless?: readonly (Uint8Array | null)[], effort?: EncodeEffort): Promise<Ktx2ComposeResult>;
  /** An image's pixels (PNG, JPEG, WebP, or a single-image KTX2 transcoded: its top level) as 8-bit RGBA, at most `maxPixels`. */
  decode(bytes: Uint8Array, maxPixels: number): Promise<TextureDecodeResult>;
  dispose?(): void;
}

export type TextureDecodeResult = { ok: true; width: number; height: number; data: Uint8Array; transcoded: boolean } | { ok: false; message: string };

/** Decode in this thread (the worker runs this too). */
export async function decodeTextureRgba(bytes: Uint8Array, maxPixels: number): Promise<TextureDecodeResult> {
  const format = sourceFormat(bytes);
  if (format === null) return { ok: false, message: 'not a PNG, JPEG, WebP or KTX2 image' };
  try {
    const img = format === 'ktx2' ? await transcodeKtx2Rgba(bytes, maxPixels) : await decodeImage(bytes, format, maxPixels);
    return { ok: true, width: img.width, height: img.height, data: img.data, transcoded: format === 'ktx2' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** A source decoded and checked for encoding, or why it cannot be. */
async function readKtx2Source(bytes: Uint8Array): Promise<{ ok: true; format: 'png' | 'jpeg' | 'webp'; img: DecodedImage } | Extract<Ktx2EncodeResult, { ok: false }>> {
  const format = sourceFormat(bytes);
  if (format === 'ktx2') return { ok: false, code: 'texture_encode_unsupported', message: 'the texture is already KTX2 (import it without ktx2 encoding)' };
  if (format === null) return { ok: false, code: 'texture_encode_unsupported', message: 'not a PNG, JPEG or WebP image' };
  let img: DecodedImage;
  try {
    img = await decodeImage(bytes, format, KTX2_IMAGE_PIXELS_MAX);
  } catch (e) {
    return { ok: false, code: 'texture_encode_failed', message: `the ${format.toUpperCase()} could not be decoded: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (img.width * img.height > KTX2_IMAGE_PIXELS_MAX) {
    return { ok: false, code: 'texture_encode_unsupported', message: `KTX2 encoding takes at most ${KTX2_IMAGE_PIXELS_MAX} pixels (${img.width}×${img.height} is larger; 4096×8192 fits)` };
  }
  return { ok: true, format, img };
}

/** A striped image's encodes, for a caller that runs them on several threads (`assembleUastcStripes` joins them). */
export interface Ktx2StripedPlan {
  planned: UastcStripePlan & { source: { format: 'png' | 'jpeg' | 'webp'; width: number; height: number } };
}

/**
 * Encode one PNG, JPEG or WebP to KTX2 in this thread, or, for an image past `pixelsMax` (UASTC in stripes), its
 * plan: the encodes it takes, each its own pixels, with stripes of at most `stripePixels`.
 */
export async function planKtx2(bytes: Uint8Array, mode: Ktx2Mode, pixelsMax = KTX2_SOURCE_PIXELS_MAX, stripePixels = KTX2_STRIPE_PIXELS): Promise<Ktx2EncodeResult | Ktx2StripedPlan> {
  const read = await readKtx2Source(bytes);
  if (!read.ok) return read;
  const { format, img } = read;
  if (img.width * img.height <= pixelsMax) return encodeWhole(bytes, mode, format, img);
  return { planned: { ...planUastcStripes(img.data, img.width, img.height, mode, pixelsMax, stripePixels), source: { format, width: img.width, height: img.height } } };
}

/** Encode one PNG, JPEG or WebP to KTX2 in this thread (the worker runs this too). */
export async function encodeKtx2(bytes: Uint8Array, mode: Ktx2Mode): Promise<Ktx2EncodeResult> {
  const read = await readKtx2Source(bytes);
  if (!read.ok) return read;
  const { format, img } = read;
  // Past one encode: UASTC in stripes (the mode's colour space and normal preset), assembled.
  if (img.width * img.height > KTX2_SOURCE_PIXELS_MAX) {
    const striped = await encodeStriped(img.data, img.width, img.height, mode);
    return striped.ok ? { ok: true, ktx2: striped.ktx2, source: { format, width: img.width, height: img.height } } : striped;
  }
  return encodeWhole(bytes, mode, format, img);
}

/** One encode of a whole image with its mip chain (the mode's format: ETC1S colour, UASTC normal and data). */
async function encodeWhole(bytes: Uint8Array, mode: Ktx2Mode, format: 'png' | 'jpeg' | 'webp', img: DecodedImage): Promise<Ktx2EncodeResult> {
  try {
    const colour = mode === 'color';
    const ktx2 = await ktx2Encoder.encodeToKTX2(bytes, {
      imageDecoder: async () => ({ width: img.width, height: img.height, data: img.data }),
      isUASTC: !colour,
      generateMipmap: true,
      isKTX2File: true,
      isNormalMap: mode === 'normal',
      isPerceptual: colour,
      isSetKTX2SRGBTransferFunc: colour,
      // ETC1S: the encoder's quality scale (1-255); UASTC: Zstandard supercompression.
      ...(colour ? { qualityLevel: 128 } : { needSupercompression: true }),
      enableDebug: false,
    });
    return { ok: true, ktx2, source: { format, width: img.width, height: img.height } };
  } catch (e) {
    return { ok: false, code: 'texture_encode_failed', message: `KTX2 encoding failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** The Basis Universal module of the packer (the pinned wrapper's own build, loaded once per thread). */
interface BasisEncoderLike {
  setCreateKTX2File(v: boolean): void;
  setUASTC(v: boolean): void;
  setMipGen(v: boolean): void;
  setYFlip(v: boolean): void;
  setPerceptual(v: boolean): void;
  setKTX2AndBasisSRGBTransferFunc?(v: boolean): void;
  setKTX2SRGBTransferFunc(v: boolean): void;
  setNormalMapPreset?(): void;
  setNormalMap(): void;
  setQualityLevel(level: number): void;
  setETC1SCompressionLevel?(level: number): void;
  setCompressionLevel?(level: number): void;
  setKTX2UASTCSupercompression(v: boolean): void;
  setPackUASTCFlags?(flags: number): void;
  setDebug(v: boolean): void;
  setTexType(t: number): void;
  setSliceSourceImage(slice: number, data: Uint8Array, width: number, height: number, type: number): boolean | void;
  encode(out: Uint8Array): number;
  delete(): void;
}
/** The transcoder side of the same module (a KTX2 read back to RGBA). */
interface Ktx2FileLike {
  isValid(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLayers(): number;
  getFaces(): number;
  isHDR(): boolean;
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
  transcodeImage(dst: Uint8Array, level: number, layer: number, face: number, format: number, getAlphaForOpaqueFormats: number, channel0: number, channel1: number): number;
  close(): void;
  delete(): void;
}
interface BasisModuleLike {
  BasisEncoder: new () => BasisEncoderLike;
  KTX2File: new (bytes: Uint8Array) => Ktx2FileLike;
  transcoder_texture_format: { cTFRGBA32: { value: number } };
}
let packModule: Promise<BasisModuleLike> | null = null;

/** The pinned wrapper's Basis Universal module (encoder and transcoder), loaded once per thread. */
async function basisModule(): Promise<BasisModuleLike | null> {
  if (packModule === null) {
    // The wrapper's Node entry exports its module loader (its typings name the browser entry's exports).
    const Loader = (ktx2Encoder as unknown as { NodeBasisEncoder?: new () => { init(): Promise<unknown> } }).NodeBasisEncoder;
    if (Loader === undefined) return null;
    packModule = new Loader().init() as Promise<BasisModuleLike>;
  }
  return packModule;
}

/**
 * A single-image KTX2's top mip level as RGBA bytes (the stored values: an
 * sRGB texture's bytes stay sRGB-encoded, as a PNG's would be). Throws with
 * the reason when it is not one LDR 2D image or exceeds `maxPixels`.
 */
async function transcodeKtx2Rgba(bytes: Uint8Array, maxPixels: number): Promise<DecodedImage> {
  // The container is checked first: the transcoder takes a truncated header for a valid file.
  if (readKtx2(bytes) === null) throw new Error('not a readable Basis Universal KTX2');
  const mod = await basisModule();
  if (mod === null) throw new Error('the KTX2 transcoder is not loaded');
  const f = new mod.KTX2File(bytes);
  try {
    if (!f.isValid()) throw new Error('not a readable Basis Universal KTX2');
    if (f.getLayers() > 1 || f.getFaces() !== 1) throw new Error('a texture array or cube map cannot be a pack source (pack single textures)');
    if (f.isHDR()) throw new Error('an HDR KTX2 cannot be packed');
    const width = f.getWidth();
    const height = f.getHeight();
    if (width * height > maxPixels) throw new Error(`${width}×${height} is more than the ${maxPixels} pixels a source may have here`);
    if (!f.startTranscoding()) throw new Error('the transcoder refused it');
    const format = mod.transcoder_texture_format.cTFRGBA32.value;
    const data = new Uint8Array(f.getImageTranscodedSizeInBytes(0, 0, 0, format));
    if (data.length !== width * height * 4 || !f.transcodeImage(data, 0, 0, 0, format, 0, -1, -1)) throw new Error('the transcoder could not decode it');
    return { width, height, data };
  } finally {
    f.close();
    f.delete();
  }
}
/** Basis Universal's texture types (`basis_texture_type`): one 2D image, a 2D array. */
const BASIS_TEX_2D = 0;
const BASIS_TEX_2D_ARRAY = 1;
/** `setSliceSourceImage`: raw RGBA pixels. */
const SOURCE_RAW = 0;

/**
 * The source each layer takes whole (its four channels in order) when every
 * layer is one KTX2 source's whole RGBA, else null: such layers are joined as
 * stored, not encoded (when they are UASTC alike), so there is nothing to
 * preview — the array itself is as quick.
 */
export function wholeKtx2Layers(sources: readonly Uint8Array[], layers: readonly PackLayer[]): number[] | null {
  const whole = layers.map((l) => {
    const s = l[0];
    return s !== undefined && 'source' in s && l.every((c, k) => 'channel' in c && c.source === s.source && c.channel === k) ? s.source : -1;
  });
  return whole.every((i) => i >= 0 && sources[i] !== undefined && sourceFormat(sources[i]!) === 'ktx2') ? whole : null;
}

/**
 * Pack and encode in this thread. Every source is decoded
 * (PNG/JPEG/WebP), all must share one size; each layer's four channels are read
 * from them (or set to a constant), and the layers are encoded together as a
 * 2D array (one image: a plain 2D texture) with the mode's settings — the
 * same as `encodeKtx2`'s for colour and normal maps; `effort` 'assembled'
 * the faster efforts of what a view waits on (absent: the encoder's defaults);
 * `uastc` colour in UASTC (sRGB, perceptual) instead of ETC1S.
 */
export async function packKtx2(sources: readonly Uint8Array[], layers: readonly PackLayer[], mode: Ktx2Mode, lossless: readonly (Uint8Array | null)[] = [], effort?: EncodeEffort, uastc = false): Promise<Ktx2PackResult> {
  if (layers.length < 1 || layers.length > MAX_TEXTURE_LAYERS) return { ok: false, code: 'texture_encode_unsupported', message: `a packed texture has 1-${MAX_TEXTURE_LAYERS} layers` };
  const used = new Set<number>();
  for (const l of layers) for (const c of l) if ('source' in c) used.add(c.source);
  // Layers of constants only take their size from the first source (a constant layer of an array encoded a layer at a time).
  if (used.size === 0 && sources.length > 0) used.add(0);
  if (used.size === 0) return { ok: false, code: 'texture_encode_unsupported', message: 'a packed texture needs at least one source image (its size)' };
  // Every layer the whole RGBA of one KTX2: join them as stored when they are UASTC alike.
  const whole = wholeKtx2Layers(sources, layers);
  if (whole !== null) {
    const joined = joinUastcLayers(whole.map((i) => sources[i]!), mode === 'color' ? KTX2_TRANSFER_SRGB : KTX2_TRANSFER_LINEAR);
    if (joined.ok) {
      const head = readKtx2(joined.ktx2)!;
      return { ok: true, ktx2: joined.ktx2, width: head.width, height: head.height, layers: layers.length, reencoded: layers.map(() => false), joined: true };
    }
  }
  // Only the sources a channel reads are decoded; the first fixes the size and
  // bounds the rest, so the decoded pixels never exceed the layers' budget.
  const images = new Map<number, DecodedImage>();
  // The sources whose texels were transcoded out of a KTX2 (no lossless original given).
  const transcoded = new Set<number>();
  let width = 0;
  let height = 0;
  for (const i of used) {
    const given = sources[i];
    if (given === undefined) return { ok: false, code: 'texture_encode_unsupported', message: `a channel names source ${i + 1}, which is not given` };
    const original = lossless[i] ?? null;
    const bytes = original !== null && sourceFormat(given) === 'ktx2' ? original : given;
    const format = sourceFormat(bytes);
    if (format === null) return { ok: false, code: 'texture_encode_unsupported', message: `source ${i + 1} is not a PNG, JPEG, WebP or KTX2 image` };
    let img: DecodedImage;
    try {
      const max = images.size === 0 ? KTX2_IMAGE_PIXELS_MAX : width * height;
      if (format === 'ktx2') {
        img = await transcodeKtx2Rgba(bytes, max);
        transcoded.add(i);
      } else img = await decodeImage(bytes, format, max);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      return { ok: false, code: 'texture_encode_failed', message: `source ${i + 1} could not be decoded: ${reason}${images.size > 0 ? ` (every source of a packed texture has one size, ${width}×${height})` : ''}` };
    }
    if (images.size === 0) {
      width = img.width;
      height = img.height;
      // A preview's layers are encoded at the preview size: only that counts against the encoder's limit.
      const [ew, eh] = effort === 'preview' ? shrunkSize(width, height, SLOT_PREVIEW_SIDE) : [width, height];
      // One layer past one encode is made in stripes (below); several are packed a layer at a time by the caller.
      if (ew * eh * layers.length > KTX2_SOURCE_PIXELS_MAX && !(layers.length === 1 && ew * eh <= KTX2_IMAGE_PIXELS_MAX)) {
        return { ok: false, code: 'texture_encode_unsupported', message: `KTX2 encoding takes at most ${KTX2_SOURCE_PIXELS_MAX} pixels across the layers (${layers.length} × ${width}×${height} is more; e.g. 4 layers of 1024×1024 fit)` };
      }
    } else if (img.width !== width || img.height !== height) {
      return { ok: false, code: 'texture_encode_unsupported', message: `every source of a packed texture has one size: source ${i + 1} is ${img.width}×${img.height}, another ${width}×${height}` };
    }
    images.set(i, effort === 'preview' ? shrinkRgba(img, SLOT_PREVIEW_SIDE) : img);
  }
  if (effort === 'preview') {
    const first = images.values().next().value!;
    width = first.width;
    height = first.height;
  }
  const n = width * height;
  // A source's brightness height, made once however many layers read it.
  const heights = new Map<number, Uint8Array>();
  const heightOf = (source: number): Uint8Array => {
    let h = heights.get(source);
    if (h === undefined) heights.set(source, (h = brightnessHeight(images.get(source)!.data)));
    return h;
  };
  const slices = layers.map((l) => {
    const out = new Uint8Array(n * 4);
    for (let c = 0; c < 4; c++) {
      const src = l[c]!;
      if ('value' in src) {
        const v = Math.max(0, Math.min(255, Math.round(src.value)));
        for (let i = 0; i < n; i++) out[i * 4 + c] = v;
      } else if ('height' in src) {
        const h = heightOf(src.source);
        for (let i = 0; i < n; i++) out[i * 4 + c] = h[i]!;
      } else {
        const d = images.get(src.source)!.data;
        for (let i = 0; i < n; i++) out[i * 4 + c] = d[i * 4 + src.channel]!;
      }
    }
    return out;
  });
  const reencoded = layers.map((l) => l.some((c) => 'source' in c && transcoded.has(c.source)));
  const encoded = slices.length === 1 && n > KTX2_SOURCE_PIXELS_MAX ? await encodeStriped(slices[0]!, width, height, mode, effort) : await encodeSlices(slices, width, height, mode, mode !== 'color' || uastc, effort);
  return encoded.ok ? { ok: true, ktx2: encoded.ktx2, width, height, layers: slices.length, reencoded, joined: false } : encoded;
}

/**
 * Encode RGBA slices (one: a 2D texture; more: an array) with the mode's
 * settings: colour sRGB and perceptual, a normal map with the encoder's
 * normal preset, data linear; `uastc` UASTC with Zstandard, else ETC1S (a
 * colour import's quality); `effort` 'assembled' the faster efforts of what
 * a view waits on (absent: the encoder's defaults, as imports use).
 */
async function encodeSlices(slices: readonly Uint8Array[], width: number, height: number, mode: Ktx2Mode, uastc: boolean, effort?: EncodeEffort, mipGen = true): Promise<{ ok: true; ktx2: Uint8Array } | { ok: false; code: 'texture_encode_failed'; message: string }> {
  const n = width * height;
  try {
    const mod = await basisModule();
    if (mod === null) return { ok: false, code: 'texture_encode_failed', message: 'the KTX2 encoder\'s Node entry is not loaded' };
    // The wrapper's module prints its progress unless this is off (encodeToKTX2 sets it per call).
    (globalThis as { __KTX2_DEBUG__?: boolean }).__KTX2_DEBUG__ = false;
    const enc = new mod.BasisEncoder();
    try {
      const colour = mode === 'color';
      enc.setDebug(false);
      enc.setCreateKTX2File(true);
      enc.setUASTC(uastc);
      enc.setMipGen(mipGen);
      enc.setYFlip(false);
      if (enc.setKTX2AndBasisSRGBTransferFunc !== undefined) enc.setKTX2AndBasisSRGBTransferFunc(colour);
      else enc.setKTX2SRGBTransferFunc(colour);
      if (mode === 'normal') {
        if (enc.setNormalMapPreset !== undefined) enc.setNormalMapPreset();
        else enc.setNormalMap();
      }
      // ETC1S: the same quality as a colour import; UASTC: Zstandard supercompression.
      if (!uastc) enc.setQualityLevel(128);
      else enc.setKTX2UASTCSupercompression(true);
      if (effort !== undefined) {
        const level = uastc ? (effort === 'preview' ? PREVIEW_UASTC_LEVEL : ASSEMBLED_UASTC_LEVEL) : effort === 'preview' ? PREVIEW_ETC1S_LEVEL : ASSEMBLED_ETC1S_LEVEL;
        if (uastc) enc.setPackUASTCFlags?.(level);
        else if (enc.setETC1SCompressionLevel !== undefined) enc.setETC1SCompressionLevel(level);
        else enc.setCompressionLevel?.(level);
      }
      enc.setPerceptual(colour);
      enc.setTexType(slices.length > 1 ? BASIS_TEX_2D_ARRAY : BASIS_TEX_2D);
      for (let i = 0; i < slices.length; i++) {
        if (enc.setSliceSourceImage(i, slices[i]!, width, height, SOURCE_RAW) === false) return { ok: false, code: 'texture_encode_failed', message: `the encoder refused layer ${i + 1}` };
      }
      // The output: at most the raw size with mips, plus headers; one retry with twice the room.
      let capacity = Math.ceil(n * slices.length * 4 * (4 / 3)) + 64 * 1024;
      for (let attempt = 0; attempt < 2; attempt++) {
        const out = new Uint8Array(capacity);
        const length = enc.encode(out);
        if (length > 0) return { ok: true, ktx2: out.slice(0, length) };
        capacity *= 2;
      }
      return { ok: false, code: 'texture_encode_failed', message: 'KTX2 encoding failed (the encoder produced nothing)' };
    } finally {
      enc.delete();
    }
  } catch (e) {
    return { ok: false, code: 'texture_encode_failed', message: `KTX2 encoding failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** One UASTC encode of one image with the mode's settings and `effort`, with or without its mip chain (a stripe has none). */
export function uastcEncodeOf(mode: Ktx2Mode, effort?: EncodeEffort): UastcEncode {
  return async (data, w, h, mips) => {
    const one = await encodeSlices([data], w, h, mode, true, effort, mips);
    return one.ok ? one : { ok: false, message: one.message };
  };
}

/** One stripe job of a plan, encoded in this thread (the worker's `stripe` message). */
export async function encodeStripeJob(job: UastcStripeJob, mode: Ktx2Mode): Promise<{ ok: true; ktx2: Uint8Array } | { ok: false; code: 'texture_encode_failed'; message: string }> {
  const r = await uastcEncodeOf(mode)(job.rgba, job.width, job.height, job.mips);
  return r.ok ? r : { ok: false, code: 'texture_encode_failed', message: r.message };
}

/** A plan's encodes joined in this thread (the worker's `assemble` message: the top levels are compressed here). */
export function assembleStripeJobs(plan: Pick<UastcStripePlan, 'width' | 'height' | 'topStripes'>, ktx2s: readonly Uint8Array[]): { ok: true; ktx2: Uint8Array } | { ok: false; code: 'texture_encode_failed'; message: string } {
  const r = assembleUastcStripes(plan, ktx2s);
  return r.ok ? { ok: true, ktx2: r.ktx2 } : { ok: false, code: 'texture_encode_failed', message: r.message };
}

/**
 * One image past the encoder's limit as a UASTC KTX2 with its full mip
 * chain (`encodeUastcStriped`): each stripe and the lower levels encoded
 * with the mode's settings (colour sRGB and perceptual, the normal preset,
 * data linear) and `effort`.
 */
async function encodeStriped(rgba: Uint8Array, width: number, height: number, mode: Ktx2Mode, effort?: EncodeEffort): Promise<{ ok: true; ktx2: Uint8Array } | { ok: false; code: 'texture_encode_failed'; message: string }> {
  const r = await encodeUastcStriped(rgba, width, height, mode, KTX2_SOURCE_PIXELS_MAX, uastcEncodeOf(mode, effort));
  return r.ok ? { ok: true, ktx2: r.ktx2 } : { ok: false, code: 'texture_encode_failed', message: `KTX2 encoding in stripes failed: ${r.message}` };
}

/**
 * The UASTC effort of what the backend assembles on request — a composed
 * decal page, a material's slot array (Basis Universal's "faster" pack
 * level; imports keep the encoder's default). Measured on a noisy 1024²
 * image: 2.4 s at 31.57 dB PSNR against 8.2 s at 31.63 dB by default (the
 * fastest level: 0.7 s at 24.0 dB); four 512² normal maps as an array:
 * 2.3 s against 8.3 s. A view waits for these while a user picks textures;
 * each is made once, then cached.
 */
export const ASSEMBLED_UASTC_LEVEL = 1;
/**
 * The ETC1S effort of the same (a colour slot array): Basis Universal's
 * compression level 1 against its default 2. Measured on two of a game's
 * 1024² albedos as an array at the colour quality: 1.7 s at 38.42 dB PSNR
 * against 3.1 s at 38.51 dB (level 0: 1.2 s at 37.59 dB).
 */
export const ASSEMBLED_ETC1S_LEVEL = 1;
/**
 * A preview's efforts: Basis Universal's fastest levels. A preview is drawn
 * for the seconds its final encode takes and never stored, so its quality
 * matters less than its time.
 */
export const PREVIEW_UASTC_LEVEL = 0;
export const PREVIEW_ETC1S_LEVEL = 0;
/**
 * The longest side of a slot array's preview (`effort` 'preview'). Its encode
 * costs about (side / source side)² of the final's: 2 × 2048² ETC1S takes
 * ~27 s, 2 × 256² well under a second, which is how soon a layer's texture
 * shows after it is picked.
 */
export const SLOT_PREVIEW_SIDE = 256;
/**
 * How much smaller a decal page's preview is than the page (a side divided
 * by this). A cold atlas of a hundred 512² pages composes in seconds at this
 * size; the final pages follow in the background.
 */
export const DECAL_PREVIEW_DIVISOR = 4;
/**
 * 'assembled': the efforts above, for what the backend assembles on request;
 * 'preview': the fastest efforts at a reduced size (`SLOT_PREVIEW_SIDE`,
 * `DECAL_PREVIEW_DIVISOR`), shown until the assembled one arrives.
 */
export type EncodeEffort = 'assembled' | 'preview';

/** A decal page's preview side (`DECAL_PREVIEW_DIVISOR`; at least 4, a compressed block). */
export const decalPreviewSide = (size: number): number => Math.max(4, Math.floor(size / DECAL_PREVIEW_DIVISOR));

/** The whole factor `shrinkRgba` divides an image's sides by (1: it fits). */
const shrinkFactor = (width: number, height: number, maxSide: number): number => Math.max(1, Math.ceil(Math.max(width, height) / Math.max(1, maxSide)));
/** An image's size once shrunk to fit `maxSide`. */
export function shrunkSize(width: number, height: number, maxSide: number): [number, number] {
  const f = shrinkFactor(width, height, maxSide);
  return [Math.max(1, Math.floor(width / f)), Math.max(1, Math.floor(height / f))];
}

/**
 * An image shrunk by a whole factor (a box filter) so its longest side is at
 * most `maxSide`; as it is when it already fits.
 */
export function shrinkRgba(img: DecodedImage, maxSide: number): DecodedImage {
  const f = shrinkFactor(img.width, img.height, maxSide);
  if (f <= 1) return img;
  const [w, h] = shrunkSize(img.width, img.height, maxSide);
  const out = new Uint8Array(w * h * 4);
  const src = img.data;
  const sw = img.width;
  const fx = Math.min(f, img.width);
  const fy = Math.min(f, img.height);
  const area = fx * fy;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < fy; dy++) {
        let o = ((y * fy + dy) * sw + x * fx) * 4;
        for (let dx = 0; dx < fx; dx++, o += 4) {
          r += src[o]!;
          g += src[o + 1]!;
          b += src[o + 2]!;
          a += src[o + 3]!;
        }
      }
      const t = (y * w + x) * 4;
      out[t] = Math.round(r / area);
      out[t + 1] = Math.round(g / area);
      out[t + 2] = Math.round(b / area);
      out[t + 3] = Math.round(a / area);
    }
  }
  return { width: w, height: h, data: out };
}

/** A composed decal page: the KTX2 of one layer, and whether a source's texels were transcoded out of a lossy KTX2. */
export type Ktx2ComposeResult = { ok: true; ktx2: Uint8Array; reencoded: boolean } | { ok: false; code: 'texture_encode_unsupported' | 'texture_encode_failed'; message: string };

/**
 * A decal page composed of rectangles of the sources (`decal-page-compose.ts`),
 * encoded as one UASTC layer (in every mode, so the pages of a set join into
 * one array without re-encoding) of side `size`. A KTX2 source is
 * transcoded, or its lossless original (`lossless[i]`) read instead.
 */
export async function composeKtx2(sources: readonly Uint8Array[], layer: ComposeLayer, size: number, mode: Ktx2Mode, lossless: readonly (Uint8Array | null)[] = [], effort: EncodeEffort = 'assembled'): Promise<Ktx2ComposeResult> {
  if (!Number.isInteger(size) || size < 1 || size * size > KTX2_SOURCE_PIXELS_MAX) return { ok: false, code: 'texture_encode_unsupported', message: `a composed decal page is at most ${KTX2_SOURCE_PIXELS_MAX} pixels (${size}² asked)` };
  const used = new Set<number>();
  for (const p of layer.place) for (const c of p.channels) if ('source' in c) used.add(c.source);
  const images: (DecodedImage | undefined)[] = [];
  let reencoded = false;
  for (const i of used) {
    const given = sources[i];
    if (given === undefined) return { ok: false, code: 'texture_encode_unsupported', message: `a rectangle reads source ${i + 1}, which is not given` };
    const original = lossless[i] ?? null;
    const bytes = original !== null && sourceFormat(given) === 'ktx2' ? original : given;
    const format = sourceFormat(bytes);
    if (format === null) return { ok: false, code: 'texture_encode_unsupported', message: `source ${i + 1} is not a PNG, JPEG, WebP or KTX2 image` };
    try {
      if (format === 'ktx2') {
        images[i] = await transcodeKtx2Rgba(bytes, KTX2_SOURCE_PIXELS_MAX);
        reencoded = true;
      } else images[i] = await decodeImage(bytes, format, KTX2_SOURCE_PIXELS_MAX);
    } catch (e) {
      return { ok: false, code: 'texture_encode_failed', message: `source ${i + 1} could not be decoded: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  // A preview page is composed at its own smaller size (its rectangles scaled), not shrunk from a full one.
  const side = effort === 'preview' ? decalPreviewSide(size) : size;
  let pixels: Uint8Array;
  try {
    pixels = composePageRgba(side, side === size ? layer : scaleComposeLayer(layer, side / size), images);
  } catch (e) {
    return { ok: false, code: 'texture_encode_unsupported', message: e instanceof Error ? e.message : String(e) };
  }
  const encoded = await encodeSlices([pixels], side, side, mode, true, effort);
  return encoded.ok ? { ok: true, ktx2: encoded.ktx2, reencoded } : encoded;
}

/** The encoder worker's heap and stack limits (MB). */
export const KTX2_WORKER_LIMITS = { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 } as const;

/** In this thread (tests; a busy encode holds the event loop). */
export function createInlineTextureEncoder(): TextureEncoder {
  return { parallelism: 1, encode: encodeKtx2, pack: (sources, layers, mode, lossless, effort, uastc) => packKtx2(sources, layers, mode, lossless, effort, uastc), compose: (sources, layer, size, mode, lossless, effort) => composeKtx2(sources, layer, size, mode, lossless, effort), thumbnail: makeImageThumbnail, decode: decodeTextureRgba };
}

/**
 * How long an encoder worker is kept after its last job. The encoder's WASM
 * memory only grows (WebAssembly memory cannot shrink), so a worker kept for
 * the backend's life holds the peak of its largest encode; ending it once
 * idle gives that back, and the next encode starts a fresh one (a few tens of
 * milliseconds, small beside an encode).
 */
export const KTX2_WORKER_IDLE_MS = 10_000;

/**
 * The encoder threads the backend runs at most at once. The encoder is
 * single-threaded WASM, so a decal atlas's pages or an array's layers only
 * go faster on several workers; each holds its own WASM memory, so the pool
 * stays small whatever the core count.
 */
export const KTX2_ENCODER_THREADS_MAX = 4;
/** Cores left to the backend's event loop, the browser and the rest of the host. */
const KTX2_ENCODER_CORES_SPARE = 2;
/**
 * What one worker may hold at the encoder's source limit (its WASM memory,
 * which never shrinks while the worker runs, the decoded pixels, the job's
 * copies). Measured: an ETC1S array of 3 × 2048² (the limit) grew the
 * process by 1,105 MiB, 2 × 2048² by 800 MiB, a UASTC one of 12 × 1024² by
 * 644 MiB. The pool takes at most a quarter of the host's memory at that.
 */
export const KTX2_WORKER_MEMORY_BYTES = 1280 * 1024 * 1024;

/**
 * The memory this process may use: the host's, or less where a control group
 * caps it (a memory-capped service or test run: several backends under one
 * cap must not each size their pool for the whole host).
 */
function memoryForPool(): number {
  const capped = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
  return capped > 0 ? Math.min(totalmem(), capped) : totalmem();
}

/** The pool size for this host: the spare cores, at most a quarter of memory at a worker's peak, 1–`KTX2_ENCODER_THREADS_MAX`. */
export function ktx2EncoderThreads(cores = availableParallelism(), memory = memoryForPool()): number {
  const byMemory = Math.floor(memory / 4 / KTX2_WORKER_MEMORY_BYTES);
  return Math.max(1, Math.min(KTX2_ENCODER_THREADS_MAX, cores - KTX2_ENCODER_CORES_SPARE, byMemory));
}

type WorkerAnswer = Ktx2EncodeResult | Ktx2StripedPlan | Ktx2PackResult | Ktx2ComposeResult | TextureDecodeResult | { thumbnail: Uint8Array | null };
interface WorkerJob {
  readonly id: number;
  readonly message: unknown;
  readonly transfer: ArrayBuffer[];
  readonly done: (r: WorkerAnswer) => void;
  readonly urgent: boolean;
}
interface PoolWorker {
  readonly worker: Worker;
  job: WorkerJob | null;
  idle: ReturnType<typeof setTimeout> | null;
}

/**
 * The deployment's encoder: a small pool of worker threads (the script built
 * next to the backend bundle), `threads` at most (`ktx2EncoderThreads`).
 * Jobs wait in one queue in order; each worker takes one at a time, so
 * independent jobs (a decal atlas's pages, an array's layers, two arrays)
 * run side by side. A worker is started when a job finds none free and
 * ended once idle; a crashed worker fails its job, and the next job starts
 * a fresh one. An image past the encoder's limit is planned in a worker
 * and its stripes encoded as separate jobs, so the pool shares one large
 * texture too (`stripes`: the limit and stripe size; tests make them small).
 */
export function createWorkerTextureEncoder(workerUrl: URL, options: { idleMs?: number; threads?: number; stripes?: { pixelsMax: number; stripePixels: number } } = {}): TextureEncoder & { readonly workerRunning: boolean; readonly workersRunning: number } {
  const idleMs = options.idleMs ?? KTX2_WORKER_IDLE_MS;
  const threads = Math.max(1, Math.min(KTX2_ENCODER_THREADS_MAX, Math.floor(options.threads ?? ktx2EncoderThreads())));
  const stripes = options.stripes ?? { pixelsMax: KTX2_SOURCE_PIXELS_MAX, stripePixels: KTX2_STRIPE_PIXELS };
  const pool: PoolWorker[] = [];
  const queue: WorkerJob[] = [];
  let next = 1;
  const failed = (message: string): WorkerAnswer => ({ ok: false, code: 'texture_encode_failed', message });
  const end = (p: PoolWorker): void => {
    if (p.idle !== null) clearTimeout(p.idle);
    p.idle = null;
    const i = pool.indexOf(p);
    if (i >= 0) pool.splice(i, 1);
    void p.worker.terminate();
  };
  const pump = (): void => {
    while (queue.length > 0) {
      let p = pool.find((x) => x.job === null);
      if (p === undefined) {
        if (pool.length >= threads) return;
        p = start();
      }
      const job = queue.shift()!;
      if (p.idle !== null) clearTimeout(p.idle);
      p.idle = null;
      p.job = job;
      p.worker.postMessage(job.message, job.transfer);
    }
  };
  const start = (): PoolWorker => {
    // A bound on the worker's JS heap: a runaway decode or encode ends the
    // worker (its job fails, the next starts a fresh one), not the backend.
    // Pixel buffers and the encoder's WASM memory are bounded by the source
    // pixel limit, not by these.
    const w = new Worker(workerUrl, { resourceLimits: KTX2_WORKER_LIMITS });
    w.unref();
    const p: PoolWorker = { worker: w, job: null, idle: null };
    w.on('message', (m: { id: number; result: WorkerAnswer }) => {
      const job = p.job;
      p.job = null;
      if (job !== null && job.id === m.id) job.done(m.result);
      if (!pool.includes(p)) return;
      pump();
      if (p.job === null) {
        p.idle = setTimeout(() => end(p), idleMs);
        p.idle.unref();
      }
    });
    // Only a worker still in the pool fails its job: one ended for idleness
    // has none, and may exit after a successor took new jobs.
    const lost = (message: string): void => {
      if (!pool.includes(p)) return;
      const job = p.job;
      p.job = null;
      end(p);
      job?.done(failed(message));
      pump();
    };
    w.on('error', (e) => lost(`the KTX2 encoder stopped: ${e.message}`));
    w.on('exit', () => lost('the KTX2 encoder stopped'));
    pool.push(p);
    return p;
  };
  /** `urgent`: ahead of every job not urgent (a preview or a decode a view waits on), behind the urgent ones already waiting. */
  const run = (message: Record<string, unknown>, transfer: ArrayBuffer[], urgent = false): Promise<WorkerAnswer> =>
    new Promise((done) => {
      const id = next++;
      const job: WorkerJob = { id, message: { id, ...message }, transfer, done, urgent };
      if (!urgent) queue.push(job);
      else {
        const at = queue.findIndex((j) => !j.urgent);
        queue.splice(at < 0 ? queue.length : at, 0, job);
      }
      pump();
    });
  /** Copies of the job's bytes, moved to the worker (the caller keeps its own). */
  const copied = (list: readonly (Uint8Array | null)[]): { copies: (Uint8Array | null)[]; moved: ArrayBuffer[] } => {
    const copies = list.map((b) => (b === null ? null : b.slice()));
    return { copies, moved: copies.flatMap((c) => (c === null ? [] : [c.buffer as ArrayBuffer])) };
  };
  return {
    parallelism: threads,
    get workerRunning() {
      return pool.length > 0;
    },
    get workersRunning() {
      return pool.length;
    },
    async encode(bytes, mode) {
      const { copies, moved } = copied([bytes]);
      const first = (await run({ plan: { bytes: copies[0], pixelsMax: stripes.pixelsMax, stripePixels: stripes.stripePixels }, mode }, moved)) as Ktx2EncodeResult | Ktx2StripedPlan;
      if (!('planned' in first)) return first;
      const { planned } = first;
      const fail = (message: string): Ktx2EncodeResult => ({ ok: false, code: 'texture_encode_failed', message: `KTX2 encoding in stripes failed: ${message}` });
      // The last job (the levels below, with their mips) is the longest: it is queued first.
      const last = planned.jobs.length - 1;
      const order = [last, ...planned.jobs.keys()].slice(0, planned.jobs.length);
      const answers = new Array<Ktx2EncodeResult>(planned.jobs.length);
      await Promise.all(order.map(async (i) => {
        const job = planned.jobs[i]!;
        answers[i] = (await run({ stripe: job, mode }, [job.rgba.buffer as ArrayBuffer])) as Ktx2EncodeResult;
      }));
      const ktx2s: Uint8Array[] = [];
      for (const [i, a] of answers.entries()) {
        if (!a.ok) return fail(planned.jobs[i]!.mips ? a.message : `a ${planned.jobs[i]!.width}×${planned.jobs[i]!.height} stripe: ${a.message}`);
        ktx2s.push(a.ktx2);
      }
      const plan = { width: planned.width, height: planned.height, topStripes: planned.topStripes };
      const joined = (await run({ assemble: { plan, ktx2s }, mode }, ktx2s.map((k) => k.buffer as ArrayBuffer))) as Ktx2EncodeResult;
      return joined.ok ? { ok: true, ktx2: joined.ktx2, source: planned.source } : fail(joined.message);
    },
    async pack(sources, layers, mode, lossless = [], effort, uastc) {
      const s = copied(sources);
      const l = copied(lossless);
      return (await run({ pack: { sources: s.copies, layers, lossless: l.copies, ...(effort !== undefined ? { effort } : {}), ...(uastc === true ? { uastc } : {}) }, mode }, [...s.moved, ...l.moved], effort === 'preview')) as Ktx2PackResult;
    },
    async compose(sources, layer, size, mode, lossless = [], effort) {
      const s = copied(sources);
      const l = copied(lossless);
      return (await run({ compose: { sources: s.copies, layer, size, lossless: l.copies, ...(effort !== undefined ? { effort } : {}) }, mode }, [...s.moved, ...l.moved], effort === 'preview')) as Ktx2ComposeResult;
    },
    async thumbnail(bytes, edge) {
      const { copies, moved } = copied([bytes]);
      const r = await run({ thumbnail: { bytes: copies[0], edge } }, moved);
      return 'thumbnail' in r ? r.thumbnail : null;
    },
    async decode(bytes, maxPixels) {
      const { copies, moved } = copied([bytes]);
      // A decode is what a view's stand-in (a texture's mean colour) and every slot array's height check wait on.
      const r = await run({ decode: { bytes: copies[0], maxPixels } }, moved, true);
      // A stopped worker answers the encoder's failure shape: its message is the reason.
      return 'width' in r || ('ok' in r && r.ok === false) ? (r as TextureDecodeResult) : { ok: false, message: 'the decoder answered something else' };
    },
    dispose() {
      const waiting = queue.splice(0);
      const running = pool.flatMap((p) => (p.job !== null ? [p.job] : []));
      for (const p of [...pool]) {
        p.job = null;
        end(p);
      }
      for (const job of [...running, ...waiting]) job.done(failed('the KTX2 encoder stopped'));
    },
  };
}
