/**
 * Far bricks' shading baked per sample: the colour a sample's look word
 * gives (from a palette of far colours by word) and the ambient occlusion
 * the field gives there, so the draw reads both with one filtered read of
 * a colour texture instead of eight look words, eight table and eight
 * array reads and two more field reads a pixel.
 *
 * Why it may move off the pixel: the fine shading blends the eight samples
 * round a hit by the hit's trilinear weights, which is what a filtered read
 * of per-sample colours does; its occlusion is a smooth function of the
 * field, so its value at the samples, filtered the same way, stays within a
 * few percent of its value at the hit (`far-bricks-shade.test.ts`).
 *
 * {@link farBrickFineShade} is the fine shading on the CPU as the draw had
 * it, kept to measure the bake against.
 */
import { DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, distanceOfSample } from './distance-brick-format';
import { FAR_BRICK_SKIRT_SLOPE, farBrickCount, type FarBricks } from './far-bricks';
import { MATERIAL_BITS } from './record';

/** The gradient (cells a cell) below which a hit's normal is not the field's (samples clamped to the band). */
export const FAR_BRICK_GRADIENT_MIN = 0.05;

/**
 * Half the span (cells) of the central differences a hit's normal is taken over. A cell either side, not half a
 * cell: the field between samples is their trilinear blend, whose slope changes from cell to cell where the surface
 * is not a plane, and a gentle slope's normal then swung by a few degrees a cell, which the low sun and the grazing
 * view turn into fine light and dark lines along the slope; over two cells it varies about half as much (and costs
 * the same six reads).
 */
export const FAR_BRICK_NORMAL_SPAN_CELLS = 1;

/** How dark a fully occluded hit gets under the fine shading's ambient occlusion (its colour times this). */
export const FAR_BRICK_AO_FLOOR = 0.5;

/** Bytes a baked sample takes: linear red, green, blue and the occlusion (0 shut … 255 open). */
export const FAR_BRICK_BAKED_BYTES = 4;

/**
 * Bytes a baked sample's glow takes ({@link farGlowShare}), in a store of its own beside the baked colours: the colour's
 * four bytes are all used, and a fifth channel is not a texture format.
 */
export const FAR_BRICK_GLOW_BYTES = 1;

/** GPU bytes a sample of a drawn brick takes: its distance (a byte), its baked colour and occlusion, and its glow. */
export const FAR_BRICK_SAMPLE_BYTES = 1 + FAR_BRICK_BAKED_BYTES + FAR_BRICK_GLOW_BYTES;

/** GPU bytes a drawn brick holds: its samples in the three regions the far view's atlas keeps a brick in. */
export const FAR_BRICK_GPU_BYTES = DISTANCE_BRICK_SAMPLES * FAR_BRICK_SAMPLE_BYTES;

/** GPU bytes an entry of a drawn node's brick table holds (its region and its bounds, a 4-byte texel each). */
export const FAR_BRICK_TABLE_GPU_BYTES = 8;

/** GPU bytes a node's bricks hold where they are drawn: its stored bricks and its brick table (none: no brick stored). */
export function farBricksGpuBytes(b: FarBricks): number {
  const n = farBrickCount(b);
  return n === 0 ? 0 : n * FAR_BRICK_GPU_BYTES + b.bricks.length * FAR_BRICK_TABLE_GPU_BYTES;
}

/** Far colours by look word (material | wetness << 12): linear RGBA bytes, the alpha unused. */
export type FarPalette = Uint8Array;

/** Look words a far palette holds (every material and wetness the word can carry). */
export const FAR_PALETTE_WORDS = 1 << 16;

/**
 * Far glows by material id (a look word's low {@link MATERIAL_BITS}): linear radiance, three floats a material, the
 * light volume's rule (its glow colour × strength × the mean of what its glow draws); 0 where it does not glow. One
 * value a material, as the volume's: a wet cell glows as a dry one.
 */
export type FarGlowPalette = Float32Array;

/** Materials a far glow palette holds. */
export const FAR_GLOW_MATERIALS = 1 << MATERIAL_BITS;

/**
 * The most glow a coarse sample carries over its colour (a brighter one is drawn this bright): a lamp's strength of a
 * few to ten times its colour fits with room.
 */
export const FAR_GLOW_RATIO_MAX = 16;

/**
 * The least a far colour's channel sum (linear) counts as when a coarse sample's glow is coded over it and drawn
 * back: a black or near-black glowing material (an ember, a dark lamp housing) would otherwise carry a ratio over
 * nothing and draw no glow at all. A colour below it is drawn with grey added up to it ({@link farGlowColour}), so the
 * glow's strength is kept exactly up to {@link FAR_GLOW_RATIO_MAX} times it; a colour at or above it is untouched (a
 * per-channel floor would lift a saturated colour's dark channels, times the ratio, and turn its glow grey).
 */
export const FAR_GLOW_COLOUR_FLOOR = 3 / 32;

/** The colour a coarse glow is drawn over: `rgb` (linear), with grey added where its sum is under {@link FAR_GLOW_COLOUR_FLOOR}. */
export function farGlowColour(rgb: readonly number[]): [number, number, number] {
  const lift = Math.max(0, FAR_GLOW_COLOUR_FLOOR - (rgb[0]! + rgb[1]! + rgb[2]!)) / 3;
  return [rgb[0]! + lift, rgb[1]! + lift, rgb[2]! + lift];
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const u32Views = new WeakMap<Uint8Array, Uint32Array>();

function asUint32(bytes: Uint8Array): Uint32Array | null {
  if (!IS_LITTLE_ENDIAN || (bytes.byteOffset & 3) !== 0 || (bytes.byteLength & 3) !== 0) return null;
  let view = u32Views.get(bytes);
  if (view === undefined) {
    view = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >>> 2);
    u32Views.set(bytes, view);
  }
  return view;
}

/** True when any material in `glow` carries positive radiance. */
export function hasAnyFarGlow(glow: FarGlowPalette): boolean {
  for (let i = 0; i < glow.length; i++) if (glow[i]! > 0) return true;
  return false;
}

/** A look word's glow (linear rgb) from a glow palette. */
export function farGlowOf(glow: FarGlowPalette, word: number): [number, number, number] {
  const i = (word & (FAR_GLOW_MATERIALS - 1)) * 3;
  return [glow[i]!, glow[i + 1]!, glow[i + 2]!];
}

/**
 * A coarse sample's glow byte for a look word: its glow over its far colour (the sums of their channels, the colour's
 * at least {@link FAR_GLOW_COLOUR_FLOOR}), as the
 * square root of its share of {@link FAR_GLOW_RATIO_MAX} (dim glows keep their steps); 0 where the word does not glow.
 * A coarse brick holds no look words, so its glow is drawn as its baked colour times this ratio: the glow's strength
 * exactly, its hue the surface colour's (a glow colour unlike its surface's reads in the surface's hue there).
 */
export function farGlowShare(palette: FarPalette, glow: FarGlowPalette, word: number): number {
  const gi = (word & (FAR_GLOW_MATERIALS - 1)) * 3;
  const sum = glow[gi]! + glow[gi + 1]! + glow[gi + 2]!;
  if (!(sum > 0)) return 0;
  const w = word * 4;
  const colour = Math.max(FAR_GLOW_COLOUR_FLOOR, (palette[w]! + palette[w + 1]! + palette[w + 2]!) / 255);
  const ratio = Math.min(FAR_GLOW_RATIO_MAX, sum / colour);
  return Math.max(1, Math.round(255 * Math.sqrt(ratio / FAR_GLOW_RATIO_MAX)));
}

/** A glow byte's read (0–1, filtered as the draw reads it) back to its glow over colour (the draw's decode). */
export function farGlowRatio(read: number): number {
  return read * read * FAR_GLOW_RATIO_MAX;
}

/**
 * Writes a block's glow bytes (`DISTANCE_BRICK_SAMPLES`, sample order) into `out` and reports whether any sample
 * wrote a non-zero glow byte.
 */
export function bakeFarBrickGlowInto(b: FarBricks, block: number, palette: FarPalette, glow: FarGlowPalette, out: Uint8Array): boolean {
  const o = block * DISTANCE_BRICK_SAMPLES;
  const looks = b.looks;
  const mask = FAR_GLOW_MATERIALS - 1;
  let any = false;
  for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) {
    const word = looks[o + i]!;
    const gi = (word & mask) * 3;
    const sum = glow[gi]! + glow[gi + 1]! + glow[gi + 2]!;
    if (!(sum > 0)) {
      out[i] = 0;
      continue;
    }
    any = true;
    const w = word * 4;
    const colour = Math.max(FAR_GLOW_COLOUR_FLOOR, (palette[w]! + palette[w + 1]! + palette[w + 2]!) / 255);
    const ratio = Math.min(FAR_GLOW_RATIO_MAX, sum / colour);
    out[i] = Math.max(1, Math.round(255 * Math.sqrt(ratio / FAR_GLOW_RATIO_MAX)));
  }
  return any;
}

/** A block's glow bytes (`DISTANCE_BRICK_SAMPLES`, sample order) into `out`: each sample's {@link farGlowShare}. */
export function bakeFarBrickGlow(b: FarBricks, block: number, palette: FarPalette, glow: FarGlowPalette, out: Uint8Array): Uint8Array {
  bakeFarBrickGlowInto(b, block, palette, glow, out);
  return out;
}

const C = DISTANCE_BRICK_CELLS;
const S = DISTANCE_BRICK_SIDE;

/** The block's distance (cells) at a point inside it (cells 0–8 an axis, clamped), trilinear as the GPU's filtered read. */
function sampleAt(samples: Uint8Array, o: number, x: number, y: number, z: number): number {
  x = x < 0 ? 0 : x > C ? C : x;
  y = y < 0 ? 0 : y > C ? C : y;
  z = z < 0 ? 0 : z > C ? C : z;
  if (x === (x | 0) && y === (y | 0) && z === (z | 0)) {
    return distanceOfSample(samples[o + (z * S + y) * S + x]!, DISTANCE_BRICK_BAND_VOXELS);
  }
  const ix = x >= C ? C - 1 : Math.floor(x);
  const iy = y >= C ? C - 1 : Math.floor(y);
  const iz = z >= C ? C - 1 : Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const i = o + (iz * S + iy) * S + ix;
  const a = samples[i]! + (samples[i + 1]! - samples[i]!) * fx;
  const b = samples[i + S]! + (samples[i + S + 1]! - samples[i + S]!) * fx;
  const c = samples[i + S * S]! + (samples[i + S * S + 1]! - samples[i + S * S]!) * fx;
  const d = samples[i + S * S + S]! + (samples[i + S * S + S + 1]! - samples[i + S * S + S]!) * fx;
  const ab = a + (b - a) * fy;
  const cd = c + (d - c) * fy;
  return distanceOfSample(ab + (cd - ab) * fz, DISTANCE_BRICK_BAND_VOXELS);
}

/** The draw's field at a point (cells): the block's distance, and past the brick its skirt's. */
function fieldAt(samples: Uint8Array, o: number, x: number, y: number, z: number): number {
  const qx = x < 0 ? 0 : x > C ? C : x;
  const qy = y < 0 ? 0 : y > C ? C : y;
  const qz = z < 0 ? 0 : z > C ? C : z;
  return sampleAt(samples, o, qx, qy, qz) + FAR_BRICK_SKIRT_SLOPE * Math.hypot(x - qx, y - qy, z - qz);
}

/** The samples' gradient at a point, read inside the brick only (as the draw's normal), into `out`. */
export function farBrickGradient(samples: Uint8Array, block: number, p: readonly number[], out: number[] = [0, 0, 0]): number[] {
  const o = block * DISTANCE_BRICK_SAMPLES;
  const px = p[0]!;
  const py = p[1]!;
  const pz = p[2]!;
  const cx = px < 0 ? 0 : px > C ? C : px;
  const cy = py < 0 ? 0 : py > C ? C : py;
  const cz = pz < 0 ? 0 : pz > C ? C : pz;
  const xp = Math.min(C, Math.max(0, px + FAR_BRICK_NORMAL_SPAN_CELLS));
  const xm = Math.min(C, Math.max(0, px - FAR_BRICK_NORMAL_SPAN_CELLS));
  const yp = Math.min(C, Math.max(0, py + FAR_BRICK_NORMAL_SPAN_CELLS));
  const ym = Math.min(C, Math.max(0, py - FAR_BRICK_NORMAL_SPAN_CELLS));
  const zp = Math.min(C, Math.max(0, pz + FAR_BRICK_NORMAL_SPAN_CELLS));
  const zm = Math.min(C, Math.max(0, pz - FAR_BRICK_NORMAL_SPAN_CELLS));
  out[0] = (sampleAt(samples, o, xp, cy, cz) - sampleAt(samples, o, xm, cy, cz)) / Math.max(xp - xm, 1e-3);
  out[1] = (sampleAt(samples, o, cx, yp, cz) - sampleAt(samples, o, cx, ym, cz)) / Math.max(yp - ym, 1e-3);
  out[2] = (sampleAt(samples, o, cx, cy, zp) - sampleAt(samples, o, cx, cy, zm)) / Math.max(zp - zm, 1e-3);
  return out;
}

/** The fine shading's occlusion at a point of a block (0 shut … 1 open): the field one and two cells out along the normal; `up` where there is no gradient. */
export function farBrickOcclusionAt(samples: Uint8Array, block: number, p: readonly number[], g: number[] = [0, 0, 0]): number {
  farBrickGradient(samples, block, p, g);
  const gx = g[0]!;
  const gy = g[1]!;
  const gz = g[2]!;
  const len = Math.hypot(gx, gy, gz);
  const nx = len > FAR_BRICK_GRADIENT_MIN ? gx / len : 0;
  const ny = len > FAR_BRICK_GRADIENT_MIN ? gy / len : 1;
  const nz = len > FAR_BRICK_GRADIENT_MIN ? gz / len : 0;
  const px = p[0]!;
  const py = p[1]!;
  const pz = p[2]!;
  const o = block * DISTANCE_BRICK_SAMPLES;
  const a1 = Math.min(1, Math.max(0, fieldAt(samples, o, px + nx, py + ny, pz + nz)));
  const a2 = Math.min(1, Math.max(0, fieldAt(samples, o, px + 2 * nx, py + 2 * ny, pz + 2 * nz) / 2));
  return (a1 + a2) / 2;
}

/** Every sample's occlusion of a node's bricks, a byte a sample (as {@link FarBricks.samples}): the bake's share made in the job. */
export function farBrickOcclusion(b: FarBricks): Uint8Array {
  const n = farBrickCount(b);
  const out = new Uint8Array(n * DISTANCE_BRICK_SAMPLES);
  const g = [0, 0, 0];
  const p = [0, 0, 0];
  for (let k = 0; k < n; k++) for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    p[0] = x;
    p[1] = y;
    p[2] = z;
    out[k * DISTANCE_BRICK_SAMPLES + (z * S + y) * S + x] = Math.round(farBrickOcclusionAt(b.samples, k, p, g) * 255);
  }
  return out;
}

/**
 * A block's baked samples (`DISTANCE_BRICK_SAMPLES` × {@link FAR_BRICK_BAKED_BYTES}, sample order) into `out`: each
 * sample's far colour by its look word from `palette`, and its occlusion (the job's bake; open where it has none).
 */
export function bakeFarBrick(b: FarBricks, block: number, palette: FarPalette, out: Uint8Array): Uint8Array {
  const o = block * DISTANCE_BRICK_SAMPLES;
  const looks = b.looks;
  const ao = b.occlusion;
  const p32 = asUint32(palette);
  const o32 = asUint32(out);
  if (p32 !== null && o32 !== null) {
    if (ao === undefined) {
      for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) o32[i] = (p32[looks[o + i]!]! & 0x00ffffff) | 0xff000000;
    } else {
      for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) o32[i] = (p32[looks[o + i]!]! & 0x00ffffff) | (ao[o + i]! << 24);
    }
    return out;
  }
  for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) {
    const w = looks[o + i]! * 4;
    const t = i * FAR_BRICK_BAKED_BYTES;
    out[t] = palette[w]!;
    out[t + 1] = palette[w + 1]!;
    out[t + 2] = palette[w + 2]!;
    out[t + 3] = ao === undefined ? 255 : ao[o + i]!;
  }
  return out;
}

/**
 * A fine brick's samples as the atlas holds them (the GPU build's layout, three-adapter voxel-fine-bricks-wgsl.ts): each
 * sample's look word itself, its low byte in red and its high byte in green, blue 0, its occlusion in alpha; the shade
 * reads the words' far colours and textures from the live material table. A fine node read baked from the far cache
 * is uploaded this way, so it draws as one built on the GPU.
 */
export function bakeFineFarBrick(b: FarBricks, block: number, out: Uint8Array): Uint8Array {
  const o = block * DISTANCE_BRICK_SAMPLES;
  const looks = b.looks;
  const ao = b.occlusion;
  const o32 = asUint32(out);
  if (o32 !== null) {
    if (ao === undefined) {
      for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) o32[i] = looks[o + i]! | 0xff000000;
    } else {
      for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) o32[i] = looks[o + i]! | (ao[o + i]! << 24);
    }
    return out;
  }
  for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) {
    const w = looks[o + i]!;
    const t = i * FAR_BRICK_BAKED_BYTES;
    out[t] = w & 255;
    out[t + 1] = w >> 8;
    out[t + 2] = 0;
    out[t + 3] = ao === undefined ? 255 : ao[o + i]!;
  }
  return out;
}

/** A baked block read at a point (cells 0–8 an axis) as the draw's filtered read does: linear colour (0–1) and occlusion. */
export function farBakedAt(baked: Uint8Array, p: readonly number[]): { colour: [number, number, number]; occlusion: number } {
  const q = [0, 1, 2].map((a) => Math.min(C, Math.max(0, p[a]!)));
  const i = q.map((c) => Math.min(C - 1, Math.floor(c)));
  const f = q.map((c, a) => c - i[a]!);
  const sum = [0, 0, 0, 0];
  for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    const w = (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!);
    const t = (((i[2]! + dz) * S + i[1]! + dy) * S + i[0]! + dx) * FAR_BRICK_BAKED_BYTES;
    for (let c = 0; c < 4; c++) sum[c]! += (w * baked[t + c]!) / 255;
  }
  return { colour: [sum[0]!, sum[1]!, sum[2]!], occlusion: sum[3]! };
}

/**
 * A baked block's glow at a point (cells 0–8 an axis) as the shade draws it: the filtered colour (unoccluded: a glow
 * casts no occlusion on itself) times the filtered glow byte's ratio.
 */
export function farBakedGlowAt(baked: Uint8Array, glows: Uint8Array, p: readonly number[]): [number, number, number] {
  const q = [0, 1, 2].map((a) => Math.min(C, Math.max(0, p[a]!)));
  const i = q.map((c) => Math.min(C - 1, Math.floor(c)));
  const f = q.map((c, a) => c - i[a]!);
  const sum = [0, 0, 0];
  let g = 0;
  for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    const w = (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!);
    const s = ((i[2]! + dz) * S + i[1]! + dy) * S + i[0]! + dx;
    for (let c = 0; c < 3; c++) sum[c]! += (w * baked[s * FAR_BRICK_BAKED_BYTES + c]!) / 255;
    g += (w * glows[s]!) / 255;
  }
  const ratio = farGlowRatio(g);
  const c = farGlowColour(sum);
  return [c[0] * ratio, c[1] * ratio, c[2] * ratio];
}

/**
 * The fine shading's colour at a point of a block as the draw made it per pixel: the eight samples round it,
 * each its look word's far colour (`colourOf`, linear 0–1), blended by the point's trilinear weights, times the
 * occlusion at the point.
 */
export function farBrickFineShade(b: FarBricks, block: number, p: readonly number[], colourOf: (word: number) => readonly [number, number, number]): [number, number, number] {
  const o = block * DISTANCE_BRICK_SAMPLES;
  const q = [0, 1, 2].map((a) => Math.min(C, Math.max(0, p[a]!)));
  const i = q.map((c) => Math.min(C - 1, Math.floor(c)));
  const f = q.map((c, a) => c - i[a]!);
  const sum = [0, 0, 0];
  for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    const w = (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!);
    const c = colourOf(b.looks[o + ((i[2]! + dz) * S + i[1]! + dy) * S + i[0]! + dx]!);
    for (let k = 0; k < 3; k++) sum[k]! += w * c[k]!;
  }
  const ao = FAR_BRICK_AO_FLOOR + (1 - FAR_BRICK_AO_FLOOR) * farBrickOcclusionAt(b.samples, block, p);
  return [sum[0]! * ao, sum[1]! * ao, sum[2]! * ao];
}
