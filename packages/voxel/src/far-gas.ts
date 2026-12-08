/**
 * A far node's gas channel: the fog of a world seen past the density window
 * (the far cache's side file beside the liquid channel, far-liquid.ts).
 * Derived from the voxels (built again, never edited) and shipped with the
 * cache.
 *
 * Over the node's columns (its edge × edge columns at its level's cell size;
 * 2 m at the far tree's lowest level), one run of gas a column, four bytes:
 * its bottom and its top in eighths of the node's cell above the node's
 * bottom (0 … 255; a top on the node's top face reads 255), the mean of its
 * cells' densities as a share of the gas's full density × 255, and the gas's
 * place in the node's own palette (0: no gas in the column, the other three
 * bytes then 0). The palette names the gases' voxel material ids. Blob:
 * version (u8), palette length n (u8, ≤ 255), n material ids (u16 LE), then
 * the columns row by row (z, then x), each bottom, top, density, palette
 * index (u8 each).
 *
 * Pure bytes: no I/O.
 */
import { MATERIAL_ID_MAX } from './record';

/** The gas channel blob's version. */
export const FAR_GAS_CHANNEL_VERSION = 1;

/** Bytes a column of the gas channel holds. */
export const FAR_GAS_COLUMN_BYTES = 4;

/** Eighths of a cell a channel's bottom and top count in: 32 rows of a node × 8 fills a byte. */
export const FAR_GAS_HEIGHT_STEPS = 8;

/** A node's gas channel: per column (z-major, `edge` × `edge`) its run's bottom and top (eighths of the node's cell), mean density (÷ 255 of full) and gas (0: none). */
export interface FarGasChannel {
  readonly edge: number;
  readonly bottom: Uint8Array;
  readonly top: Uint8Array;
  /** The run's cells' mean density as a share of the gas's full density, × 255. */
  readonly density: Uint8Array;
  /** Voxel material ids (0: no gas in the column). */
  readonly material: Uint16Array;
}

/** An empty channel of a node's edge. */
export function emptyFarGasChannel(edge: number): FarGasChannel {
  const n = edge * edge;
  return { edge, bottom: new Uint8Array(n), top: new Uint8Array(n), density: new Uint8Array(n), material: new Uint16Array(n) };
}

/** A channel's bytes (throws when it names more than 255 gases, a length off its edge or an id out of range). */
export function encodeFarGasChannel(c: FarGasChannel): Uint8Array {
  const n = c.edge * c.edge;
  if (c.bottom.length !== n || c.top.length !== n || c.density.length !== n || c.material.length !== n) throw new RangeError(`a gas channel of edge ${c.edge} has ${n} columns`);
  const palette: number[] = [];
  const index = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const m = c.material[i]!;
    if (m === 0 || index.has(m)) continue;
    if (m > MATERIAL_ID_MAX) throw new RangeError(`voxel material ${m} is past ${MATERIAL_ID_MAX}`);
    if (palette.length === 255) throw new RangeError('a node holds more than 255 gases');
    index.set(m, palette.length + 1);
    palette.push(m);
  }
  const out = new Uint8Array(2 + palette.length * 2 + n * FAR_GAS_COLUMN_BYTES);
  const view = new DataView(out.buffer);
  out[0] = FAR_GAS_CHANNEL_VERSION;
  out[1] = palette.length;
  palette.forEach((m, i) => view.setUint16(2 + i * 2, m, true));
  const at = 2 + palette.length * 2;
  for (let i = 0; i < n; i++) {
    const m = c.material[i]!;
    if (m === 0) continue;
    const o = at + i * FAR_GAS_COLUMN_BYTES;
    out[o] = c.bottom[i]!;
    out[o + 1] = c.top[i]!;
    out[o + 2] = c.density[i]!;
    out[o + 3] = index.get(m)!;
  }
  return out;
}

/** A channel read from its bytes (`edge`: the node's), or an error naming what is wrong. */
export function decodeFarGasChannel(bytes: Uint8Array, edge: number): FarGasChannel {
  if (bytes.length < 2 || bytes[0] !== FAR_GAS_CHANNEL_VERSION) throw new Error(`gas channel version ${String(bytes[0])}, expected ${FAR_GAS_CHANNEL_VERSION}`);
  const k = bytes[1]!;
  const n = edge * edge;
  const want = 2 + k * 2 + n * FAR_GAS_COLUMN_BYTES;
  if (bytes.length !== want) throw new Error(`a gas channel of edge ${edge} with ${k} gases is ${want} bytes, not ${bytes.length}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const palette = Array.from({ length: k }, (_, i) => view.getUint16(2 + i * 2, true));
  const c = emptyFarGasChannel(edge);
  const at = 2 + k * 2;
  for (let i = 0; i < n; i++) {
    const o = at + i * FAR_GAS_COLUMN_BYTES;
    const p = bytes[o + 3]!;
    if (p === 0) continue;
    if (p > k) throw new Error(`column ${i} names gas ${p} of a palette of ${k}`);
    c.bottom[i] = bytes[o]!;
    c.top[i] = bytes[o + 1]!;
    c.density[i] = bytes[o + 2]!;
    c.material[i] = palette[p - 1]!;
  }
  return c;
}
