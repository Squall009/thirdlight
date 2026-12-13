/**
 * Two fluid side files of a world's far cache: a far node's liquid channel
 * and the world's sea mask. Both are derived from the voxels (built again,
 * never edited) and ship with the cache.
 *
 * **The liquid channel** of a far node: over the node's columns (its edge ×
 * edge columns at its level's cell size; 2 m at the far tree's lowest
 * level), the liquid surface where a liquid is the column's top, two bytes a
 * column: the surface's height in eighths of the node's cell (0 … 255 over a
 * 32-cell node) and the liquid's place in the node's own palette (0: no
 * liquid on top). The palette names the liquids' voxel material ids, so a
 * node with one lake costs one entry. Each liquid column also keeps how deep
 * it is: from its surface down to its bed (the first far-body cell under the
 * liquid), a byte in quarter metres, so far water can blend from the fluid's
 * shallow colour to its deep one as near water does. Blob: version (u8),
 * palette length n (u8, ≤ 255), n material ids (u16 LE), then the columns
 * row by row (z, then x), each a u16 LE: low byte height, high byte palette
 * index; then the columns' depth bytes in the same order
 * ({@link FAR_LIQUID_DEPTH_STEP_M}; {@link FAR_LIQUID_DEPTH_NONE}: no bed in
 * reach, and every column without liquid). A blob of another version is not
 * read: a cache holding one is stale and built again.
 *
 * **The sea mask** of a world (`voxelWorld.sea`): a bit a 2 m column, set
 * where the sea reaches the column (the open water connected to the world's
 * edge below the sea level); the cells of a column read it by the column
 * rule the fluid derive applies. File: magic `TLSM`, version (u16 LE), the
 * world revision it was built at (u32 LE low, u32 LE high: a mask of another
 * revision is stale), the box of columns it covers (x0, z0 as i32 LE in 2 m
 * columns, width and depth as u32 LE), then the bits row by row (z, then x),
 * the lowest bit of each byte first; a column outside the box is not sea.
 *
 * Pure bytes: no I/O.
 */
import { MATERIAL_ID_MAX } from './record';

/** The liquid channel blob's version. */
export const FAR_LIQUID_CHANNEL_VERSION = 2;

/** A node's liquid channel: per column (z-major, `edge` × `edge`) the surface height in eighths of a cell, the liquid's voxel material id (0: no liquid on top) and its depth. */
export interface FarLiquidChannel {
  readonly edge: number;
  /** Eighths of the node's cell above its bottom (0 … 255). */
  readonly height: Uint8Array;
  /** Voxel material ids (0: none). */
  readonly material: Uint16Array;
  /** From the surface down to the bed in {@link FAR_LIQUID_DEPTH_STEP_M} steps (0 … {@link FAR_LIQUID_DEPTH_MAX}; {@link FAR_LIQUID_DEPTH_NONE}: no bed in reach). */
  readonly depth: Uint8Array;
}

/** Metres a liquid column's depth byte counts in: fine enough for a beach's shelf, a byte reaches past where any fluid's colour still changes. */
export const FAR_LIQUID_DEPTH_STEP_M = 0.25;

/** The deepest depth a column holds (63.5 m): a bed this deep or deeper. */
export const FAR_LIQUID_DEPTH_MAX = 254;

/** A column's depth with no bed in reach (and every column without liquid): drawn as deep as the byte reaches. */
export const FAR_LIQUID_DEPTH_NONE = 255;

/** A depth in metres as a channel's byte (≥ 0; Infinity: no bed). */
export function farLiquidDepthByte(metres: number): number {
  if (!Number.isFinite(metres)) return FAR_LIQUID_DEPTH_NONE;
  return Math.min(FAR_LIQUID_DEPTH_MAX, Math.max(0, Math.round(metres / FAR_LIQUID_DEPTH_STEP_M)));
}

/** The mean of depth bytes, those with no bed left out unless every one has none ({@link FAR_LIQUID_DEPTH_NONE} for none given). */
export function farLiquidDepthMean(depths: Iterable<number>): number {
  let sum = 0;
  let n = 0;
  for (const d of depths) {
    if (d === FAR_LIQUID_DEPTH_NONE) continue;
    sum += d;
    n++;
  }
  return n === 0 ? FAR_LIQUID_DEPTH_NONE : Math.round(sum / n);
}

/** Eighths of a cell a channel's height counts in: 32 rows of a node × 8 fills a byte. */
export const FAR_LIQUID_HEIGHT_STEPS = 8;

/** The highest step a far side channel's column height holds (a byte): the liquid's and the gas channel's. */
export const FAR_CHANNEL_HEIGHT_MAX = 255;

/** A channel's bytes (throws when it names more than 255 liquids, a height past a byte or an id out of range). */
export function encodeFarLiquidChannel(c: FarLiquidChannel): Uint8Array {
  const n = c.edge * c.edge;
  if (c.height.length !== n || c.material.length !== n || c.depth.length !== n) throw new RangeError(`a liquid channel of edge ${c.edge} has ${n} columns`);
  const palette: number[] = [];
  const index = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const m = c.material[i]!;
    if (m === 0 || index.has(m)) continue;
    if (m > MATERIAL_ID_MAX) throw new RangeError(`voxel material ${m} is past ${MATERIAL_ID_MAX}`);
    if (palette.length === 255) throw new RangeError('a node holds more than 255 liquids');
    index.set(m, palette.length + 1);
    palette.push(m);
  }
  const out = new Uint8Array(2 + palette.length * 2 + n * 3);
  const view = new DataView(out.buffer);
  out[0] = FAR_LIQUID_CHANNEL_VERSION;
  out[1] = palette.length;
  palette.forEach((m, i) => view.setUint16(2 + i * 2, m, true));
  const at = 2 + palette.length * 2;
  for (let i = 0; i < n; i++) {
    const m = c.material[i]!;
    out[at + i * 2] = m === 0 ? 0 : c.height[i]!;
    out[at + i * 2 + 1] = m === 0 ? 0 : index.get(m)!;
    out[at + n * 2 + i] = m === 0 ? FAR_LIQUID_DEPTH_NONE : c.depth[i]!;
  }
  return out;
}

/** A channel read from its bytes (`edge`: the node's), or an error naming what is wrong. */
export function decodeFarLiquidChannel(bytes: Uint8Array, edge: number): FarLiquidChannel {
  if (bytes.length < 2 || bytes[0] !== FAR_LIQUID_CHANNEL_VERSION) throw new Error(`liquid channel version ${String(bytes[0])}, expected ${FAR_LIQUID_CHANNEL_VERSION}`);
  const k = bytes[1]!;
  const n = edge * edge;
  if (bytes.length !== 2 + k * 2 + n * 3) throw new Error(`a liquid channel of edge ${edge} with ${k} liquids is ${2 + k * 2 + n * 3} bytes, not ${bytes.length}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const palette = Array.from({ length: k }, (_, i) => view.getUint16(2 + i * 2, true));
  const height = new Uint8Array(n);
  const material = new Uint16Array(n);
  const depth = new Uint8Array(n).fill(FAR_LIQUID_DEPTH_NONE);
  const at = 2 + k * 2;
  for (let i = 0; i < n; i++) {
    const p = bytes[at + i * 2 + 1]!;
    if (p === 0) continue;
    if (p > k) throw new Error(`column ${i} names liquid ${p} of a palette of ${k}`);
    height[i] = bytes[at + i * 2]!;
    material[i] = palette[p - 1]!;
    depth[i] = bytes[at + n * 2 + i]!;
  }
  return { edge, height, material, depth };
}

/** The sea mask file's version. */
export const SEA_MASK_VERSION = 1;

/** The sea mask's file in a world's far cache folder. */
export const SEA_MASK_FILE = 'sea.bin';

/** Metres a sea mask column spans: the far tree's lowest level's cell (2 m). */
export const SEA_MASK_COLUMN_M = 2;

/** A world's sea mask: the columns its box covers, a bit each, and the world revision it was built at. */
export interface SeaMask {
  readonly revision: number;
  /** The box's first column (2 m columns, world x and z). */
  readonly x0: number;
  readonly z0: number;
  readonly width: number;
  readonly depth: number;
  /** One bit a column, z-major, lowest bit first. */
  readonly bits: Uint8Array;
}

const SEA_MAGIC = [0x54, 0x4c, 0x53, 0x4d]; // "TLSM"
const SEA_HEADER_BYTES = 4 + 2 + 8 + 16;

/** Whether column (x, z) of a mask is sea. */
export function seaMaskAt(m: SeaMask, x: number, z: number): boolean {
  const i = x - m.x0;
  const k = z - m.z0;
  if (i < 0 || k < 0 || i >= m.width || k >= m.depth) return false;
  const b = k * m.width + i;
  return ((m.bits[b >> 3]! >> (b & 7)) & 1) === 1;
}

/** A mask's bytes. */
export function encodeSeaMask(m: SeaMask): Uint8Array {
  const n = Math.ceil((m.width * m.depth) / 8);
  if (m.bits.length !== n) throw new RangeError(`a ${m.width} × ${m.depth} sea mask holds ${n} bytes of bits`);
  if (!Number.isSafeInteger(m.revision) || m.revision < 0) throw new RangeError('a sea mask is built at a whole revision ≥ 0');
  const out = new Uint8Array(SEA_HEADER_BYTES + n);
  const v = new DataView(out.buffer);
  out.set(SEA_MAGIC, 0);
  v.setUint16(4, SEA_MASK_VERSION, true);
  v.setUint32(6, m.revision % 2 ** 32, true);
  v.setUint32(10, Math.floor(m.revision / 2 ** 32), true);
  v.setInt32(14, m.x0, true);
  v.setInt32(18, m.z0, true);
  v.setUint32(22, m.width, true);
  v.setUint32(26, m.depth, true);
  out.set(m.bits, SEA_HEADER_BYTES);
  return out;
}

/** A mask read from its bytes, or an error naming what is wrong. */
export function decodeSeaMask(bytes: Uint8Array): SeaMask {
  if (bytes.length < SEA_HEADER_BYTES || SEA_MAGIC.some((b, i) => bytes[i] !== b)) throw new Error('not a sea mask (TLSM)');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = v.getUint16(4, true);
  if (version !== SEA_MASK_VERSION) throw new Error(`sea mask version ${version}, expected ${SEA_MASK_VERSION}`);
  const width = v.getUint32(22, true);
  const depth = v.getUint32(26, true);
  const n = Math.ceil((width * depth) / 8);
  if (bytes.length !== SEA_HEADER_BYTES + n) throw new Error(`a ${width} × ${depth} sea mask is ${SEA_HEADER_BYTES + n} bytes, not ${bytes.length}`);
  return { revision: v.getUint32(6, true) + v.getUint32(10, true) * 2 ** 32, x0: v.getInt32(14, true), z0: v.getInt32(18, true), width, depth, bits: bytes.slice(SEA_HEADER_BYTES) };
}
