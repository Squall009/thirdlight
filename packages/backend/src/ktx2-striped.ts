/**
 * A UASTC KTX2 of an image larger than one encode takes, made from several
 * encodes and assembled here.
 *
 * The pinned encoder (Basis Universal 2.5) refuses more than
 * `KTX2_SOURCE_PIXELS_MAX` pixels a job, and an authored 4 × 4 m
 * construction tile at 1024 px/m is 4096² (16.8 Mpix). UASTC LDR 4×4 blocks
 * are encoded each on its own (no codebook across the image, unlike ETC1S),
 * and a level's blocks are stored row by row, so:
 *
 * - **the top level** is encoded in stripes of the image's whole width (a
 *   height a multiple of four, so no block straddles two stripes), each
 *   without mips, and the stripes' blocks are laid one after another: the
 *   level the encoder would have made of the whole image, block for block;
 * - **the levels below** are the image halved here (a 2×2 box: colour
 *   averaged in linear light, a normal map's vectors renormalized, data as
 *   stored) and encoded the same way again, until one encode takes the rest
 *   with its own mip chain;
 * - the container is the smaller encode's (its data format descriptor and
 *   key/value data) with the full size and every level, the top levels
 *   compressed again with Zstandard at the encoder's own level.
 *
 * No texel is encoded twice and the encoder version stays the pinned one.
 * The levels the encoder made itself are filtered by its own mip filter,
 * the levels halved here by the box above, so a chain's filter changes once
 * where the encodes meet (a 4096² image: level 1 by box, 2 and below by the
 * encoder).
 */
import { constants as zlibConstants, zstdCompressSync } from 'node:zlib';

import { KTX2_ZSTD_LEVEL, ktx2LevelData, readKtx2, writeKtx2, type Ktx2Container } from './ktx2-container';

/** One encode the stripes are made with: RGBA pixels in, a UASTC KTX2 (with its mip chain when `mips`) out. */
export type UastcEncode = (rgba: Uint8Array, width: number, height: number, mips: boolean) => Promise<{ ok: true; ktx2: Uint8Array } | { ok: false; message: string }>;

/** How the levels below the top are filtered: colour in linear light, normals renormalized, data as stored. */
export type HalveMode = 'color' | 'normal' | 'data';

/** UASTC's DFD channel id of RGBA (an opaque encode says RGB: its blocks still decode alpha 255). */
const UASTC_CHANNEL_RGBA = 3;
/** Where the first sample's channel id sits in the DFD (bytes from its start; low nibble). */
const DFD_CHANNEL_BYTE = 31;
/** `supercompressionScheme` Zstandard. */
const SUPERCOMPRESSION_ZSTD = 2;

/** The rows a stripe of `width` holds within `pixelsMax` (a multiple of four, at least four). */
export function stripeRows(width: number, pixelsMax: number): number {
  return Math.max(4, Math.floor(pixelsMax / Math.max(1, width) / 4) * 4);
}

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const linearToSrgb = (v: number): number => {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
};

/**
 * The image's next mip level (sides halved, rounded down, at least 1): a 2×2 box (one texel at an odd edge). Colour
 * averages R, G, B in linear light (alpha as stored); a normal map averages its vectors and renormalizes them (alpha
 * as stored: a height); data averages each channel as stored.
 */
export function halveRgba(src: Uint8Array, width: number, height: number, mode: HalveMode): { data: Uint8Array; width: number; height: number } {
  const w = Math.max(1, width >> 1);
  const h = Math.max(1, height >> 1);
  const out = new Uint8Array(w * h * 4);
  const fx = width > 1 ? 2 : 1;
  const fy = height > 1 ? 2 : 1;
  const n = fx * fy;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < fy; dy++) {
        for (let dx = 0; dx < fx; dx++) {
          const o = ((y * fy + dy) * width + x * fx + dx) * 4;
          if (mode === 'color') {
            r += SRGB_TO_LINEAR[src[o]!]!;
            g += SRGB_TO_LINEAR[src[o + 1]!]!;
            b += SRGB_TO_LINEAR[src[o + 2]!]!;
          } else if (mode === 'normal') {
            r += src[o]! / 127.5 - 1;
            g += src[o + 1]! / 127.5 - 1;
            b += src[o + 2]! / 127.5 - 1;
          } else {
            r += src[o]!;
            g += src[o + 1]!;
            b += src[o + 2]!;
          }
          a += src[o + 3]!;
        }
      }
      const t = (y * w + x) * 4;
      if (mode === 'color') {
        out[t] = linearToSrgb(r / n);
        out[t + 1] = linearToSrgb(g / n);
        out[t + 2] = linearToSrgb(b / n);
      } else if (mode === 'normal') {
        const len = Math.hypot(r, g, b);
        // Opposed vectors cancel: the flat normal stands in.
        const [nx, ny, nz] = len > 1e-6 ? [r / len, g / len, b / len] : [0, 0, 1];
        out[t] = Math.round((nx + 1) * 127.5);
        out[t + 1] = Math.round((ny + 1) * 127.5);
        out[t + 2] = Math.round((nz + 1) * 127.5);
      } else {
        out[t] = Math.round(r / n);
        out[t + 1] = Math.round(g / n);
        out[t + 2] = Math.round(b / n);
      }
      out[t + 3] = Math.round(a / n);
    }
  }
  return { data: out, width: w, height: h };
}

/** One encode of a striped image: RGBA pixels, with the encoder's own mip chain when `mips` (only the last one). */
export interface UastcStripeJob {
  rgba: Uint8Array;
  width: number;
  height: number;
  mips: boolean;
}

/**
 * The encodes a striped image is made of, in order: each top level's stripes, the largest level first, then the
 * rest as one encode with its mip chain (the last job). `topStripes` is how many jobs each top level took.
 */
export interface UastcStripePlan {
  width: number;
  height: number;
  jobs: UastcStripeJob[];
  topStripes: number[];
}

/**
 * The encodes of an image past `pixelsMax` (none needed: one job, the whole image with mips). Stripes hold at most
 * `stripePixels` (at most `pixelsMax`): smaller stripes let several encoders share a level; the blocks are the same.
 * Each job's pixels are its own copy, so a job can be moved to another thread.
 */
export function planUastcStripes(rgba: Uint8Array, width: number, height: number, mode: HalveMode, pixelsMax: number, stripePixels = pixelsMax): UastcStripePlan {
  if (width * height <= pixelsMax) return { width, height, jobs: [{ rgba, width, height, mips: true }], topStripes: [] };
  const jobs: UastcStripeJob[] = [];
  const topStripes: number[] = [];
  let img = { data: rgba, width, height };
  while (img.width * img.height > pixelsMax) {
    const rows = stripeRows(img.width, Math.min(stripePixels, pixelsMax));
    let n = 0;
    for (let y0 = 0; y0 < img.height; y0 += rows) {
      const h = Math.min(rows, img.height - y0);
      jobs.push({ rgba: img.data.slice(y0 * img.width * 4, (y0 + h) * img.width * 4), width: img.width, height: h, mips: false });
      n++;
    }
    topStripes.push(n);
    img = halveRgba(img.data, img.width, img.height, mode);
  }
  jobs.push({ rgba: img.data, width: img.width, height: img.height, mips: true });
  return { width, height, jobs, topStripes };
}

/**
 * The KTX2 of a plan from its jobs' encodes (`ktx2s`, in the plan's order): the stripes' blocks laid one after
 * another per top level, the last encode's container and levels below them.
 */
export function assembleUastcStripes(plan: Pick<UastcStripePlan, 'width' | 'height' | 'topStripes'>, ktx2s: readonly Uint8Array[]): { ok: true; ktx2: Uint8Array; encodes: number } | { ok: false; message: string } {
  const { width, height } = plan;
  const expectedJobs = plan.topStripes.reduce((a, b) => a + b, 0) + 1;
  if (ktx2s.length !== expectedJobs) return { ok: false, message: `${ktx2s.length} encodes for a plan of ${expectedJobs}` };
  if (plan.topStripes.length === 0) return { ok: true, ktx2: ktx2s[0]!, encodes: 1 };
  const tops: { blocks: Uint8Array; heads: Ktx2Container[] }[] = [];
  let at = 0;
  let w = width;
  let h = height;
  for (const n of plan.topStripes) {
    const parts: Uint8Array[] = [];
    const heads: Ktx2Container[] = [];
    for (let i = 0; i < n; i++, at++) {
      const head = readKtx2(ktx2s[at]!);
      if (head === null) return { ok: false, message: `stripe ${i} of the ${w}×${h} level: the encoder wrote no readable KTX2` };
      parts.push(ktx2LevelData(head, 0));
      heads.push(head);
    }
    const total = parts.reduce((t, p) => t + p.length, 0);
    const expected = Math.ceil(w / 4) * Math.ceil(h / 4) * 16;
    if (total !== expected) return { ok: false, message: `the stripes hold ${total} bytes of blocks, not the ${expected} of ${w}×${h}` };
    const blocks = new Uint8Array(total);
    let o = 0;
    for (const p of parts) {
      blocks.set(p, o);
      o += p.length;
    }
    tops.push({ blocks, heads });
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  const tail = readKtx2(ktx2s[at]!);
  if (tail === null) return { ok: false, message: 'the encoder wrote no readable KTX2 for the lower levels' };
  if (tops.some((t) => t.heads.some((hd) => hd.supercompression !== tail.supercompression))) return { ok: false, message: 'the encodes stored their levels with different supercompression' };
  const full = Math.floor(Math.log2(Math.max(width, height))) + 1;
  if (tops.length + tail.levels.length !== full) return { ok: false, message: `the encodes made ${tops.length + tail.levels.length} mip levels, not the ${full} of ${width}×${height}` };
  // Any part holding alpha makes the whole RGBA (an opaque part's blocks decode alpha 255 either way).
  const alpha = tops.some((t) => t.heads.some((hd) => hd.channelId === UASTC_CHANNEL_RGBA));
  let dfd = tail.dfd;
  if (alpha && tail.channelId !== UASTC_CHANNEL_RGBA) {
    dfd = new Uint8Array(tail.dfd);
    dfd[DFD_CHANNEL_BYTE] = (dfd[DFD_CHANNEL_BYTE]! & 0xf0) | UASTC_CHANNEL_RGBA;
  }
  // The top levels stored as the encoder stores the rest (Zstandard, or plain when it wrote them plain).
  const zstd = tail.supercompression === SUPERCOMPRESSION_ZSTD;
  const levels = [
    ...tops.map((t) => ({ data: zstd ? new Uint8Array(zstdCompressSync(t.blocks, { params: { [zlibConstants.ZSTD_c_compressionLevel]: KTX2_ZSTD_LEVEL } })) : t.blocks, uncompressed: t.blocks.length })),
    ...tail.levels.map((l) => ({ data: l.stored, uncompressed: l.uncompressedByteLength })),
  ];
  return { ok: true, ktx2: writeKtx2({ ...tail, dfd, width, height }, levels), encodes: expectedJobs };
}

/**
 * A UASTC KTX2 with a full mip chain of an image of any size: one encode when it fits `pixelsMax`, else its top
 * levels striped and the rest one encode (above), one encode after another. Every encode is `encode`'s (the
 * caller's settings: colour space, normal preset, effort, Zstandard); `mode` only decides how the levels halved here
 * are filtered.
 */
export async function encodeUastcStriped(rgba: Uint8Array, width: number, height: number, mode: HalveMode, pixelsMax: number, encode: UastcEncode): Promise<{ ok: true; ktx2: Uint8Array; encodes: number } | { ok: false; message: string }> {
  const plan = planUastcStripes(rgba, width, height, mode, pixelsMax);
  const ktx2s: Uint8Array[] = [];
  for (const job of plan.jobs) {
    const enc = await encode(job.rgba, job.width, job.height, job.mips);
    if (!enc.ok) return { ok: false, message: job.mips ? enc.message : `a ${job.width}×${job.height} stripe: ${enc.message}` };
    ktx2s.push(enc.ktx2);
  }
  return assembleUastcStripes(plan, ktx2s);
}
