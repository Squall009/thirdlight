/**
 * Column grid `TLVC` v1: a 2D layer's source (or its mask) over one region
 * column, tiled like a region file. A tile is one chunk column's samples
 * (side × side, row-major with x fastest); the tile is the evaluator's unit,
 * the undo's column tile and the dirty box's unit, so a dab rewrites a tile,
 * not the file's whole payload.
 *
 * Bytes (little-endian):
 *
 *   0  4  magic 'T' 'L' 'V' 'C'
 *   4  1  version = 1
 *   5  1  chunk edge in cells (16 or 32): a tile's side in cells
 *   6  1  cells a sample covers on a side (1, 2 or 4)
 *   7  1  compressor of stored tiles: 0 none, 1 zstd
 *   8  1  side: tiles along each side of the region
 *   9  1  channel count n (1 … 4)
 *  10  4  channel types, one byte each (1 u8, 2 u16, 3 i16, 4 i32; 0 past n)
 *  14  2  reserved, 0
 *  16 16  world id
 *  32  4  layer id (u32)
 *  36  4  rx (i32)
 *  40  4  rz (i32)
 *  44 16  channel defaults, i32 each (0 past n): what an absent tile holds
 *  60  1  distinct values of channel 0 listed (0 … 64), or 255: more than 64
 *  61  3  reserved, 0
 *  64  4  entry count
 *  68  4  data bytes
 *  72  4  CRC-32 of the distinct list and the table
 *  76  4  CRC-32 of bytes 0–75
 *  80     the distinct values of channel 0 (i32 each, ascending), absent tiles counting as their default
 *   …     the table, 20 bytes an entry, sorted by tile (tz · side + tx):
 *           u16 tile, u8 kind (1 uniform, 2 stored, 3 stored raw), u8 0,
 *           uniform: the n channel values (i32 each, 0 past n);
 *           stored: u32 length, u32 CRC-32 of the stored bytes, 8 zero bytes
 *   …     data: stored tiles in table order, each its own compressed frame
 *           (raw only when compressing does not make it smaller) of the
 *           tile's channels one after another, each side × side samples
 *
 * Canonical: a tile all of one value is a uniform entry, one that equals the
 * defaults is absent, entries sorted, no gap or trailing byte, reserved bytes
 * zero, no time. Equal content gives equal bytes in any write order. A file
 * with no entry is never written (the layer passes there, as with no file).
 *
 * The distinct list lets a reader find which regions hold a value (a biome
 * id) from headers alone.
 */
import { crc32 } from '@thirdlight/shared';
import { WORLD_ID_BYTES } from '../region-file';
import { COLUMN_CHANNEL_TYPES, type ColumnChannel, type ColumnChannelType, type ColumnGridForm } from './layer-format';

/** The column grid format this build writes and reads. */
export const COLUMN_GRID_VERSION = 1;

const MAGIC = [0x54, 0x4c, 0x56, 0x43] as const;
/** Bytes of a column grid's fixed header. */
export const COLUMN_GRID_HEADER_BYTES = 80;
/** Bytes of one table entry. */
export const COLUMN_GRID_ENTRY_BYTES = 20;
/** The most distinct values of channel 0 a header lists; past it the header says "many". */
export const COLUMN_GRID_DISTINCT_MAX = 64;
const MANY = 255;
const CHANNELS_MAX = 4;

/** A channel's samples. */
export type ColumnData = Uint8Array | Uint16Array | Int16Array | Int32Array;

/** One tile: every sample of each channel one value, or the samples (side × side a channel, x fastest). */
export type ColumnTile = { readonly kind: 'uniform'; readonly values: readonly number[] } | { readonly kind: 'samples'; readonly channels: readonly ColumnData[] };

/** A tile at its place in the region (0 … side − 1 on each axis). */
export interface PlacedColumnTile {
  readonly tx: number;
  readonly tz: number;
  readonly tile: ColumnTile;
}

/** Which grid a file is and where it lies. */
export interface ColumnGridTile {
  readonly worldId: Uint8Array;
  readonly layerId: number;
  readonly rx: number;
  readonly rz: number;
  /** The world's chunk edge (a tile's side in cells). */
  readonly edge: number;
  /** Cells a region side (the world's footprint). */
  readonly footprint: number;
  readonly form: ColumnGridForm;
}

export class ColumnGridError extends Error {
  override readonly name = 'ColumnGridError';
}

/** Samples along a tile's side. */
export function columnTileSide(edge: number, form: ColumnGridForm): number {
  return edge / form.sampleCells;
}

const TYPE_BYTES: Readonly<Record<ColumnChannelType, number>> = { u8: 1, u16: 2, i16: 2, i32: 4 };

/** An empty channel array of a type. */
export function columnData(type: ColumnChannelType, n: number): ColumnData {
  return type === 'u8' ? new Uint8Array(n) : type === 'u16' ? new Uint16Array(n) : type === 'i16' ? new Int16Array(n) : new Int32Array(n);
}

/** Whether a value fits a channel's type. */
export function fitsChannel(type: ColumnChannelType, v: number): boolean {
  if (!Number.isInteger(v)) return false;
  return type === 'u8' ? v >= 0 && v <= 0xff : type === 'u16' ? v >= 0 && v <= 0xffff : type === 'i16' ? v >= -0x8000 && v <= 0x7fff : v >= -0x80000000 && v <= 0x7fffffff;
}

/** A tile in its canonical form (null: absent, every sample its default). */
export function canonicalColumnTile(form: ColumnGridForm, side: number, tile: ColumnTile | null): ColumnTile | null {
  if (tile === null) return null;
  const n = form.channels.length;
  if (tile.kind === 'uniform') {
    if (tile.values.length !== n) throw new RangeError(`a column tile of ${n} channels holds ${tile.values.length} values`);
    tile.values.forEach((v, c) => {
      if (!fitsChannel(form.channels[c]!.type, v)) throw new RangeError(`channel ${form.channels[c]!.name}: ${v} is not a ${form.channels[c]!.type}`);
    });
    return tile.values.every((v, c) => v === form.channels[c]!.fallback) ? null : { kind: 'uniform', values: [...tile.values] };
  }
  if (tile.channels.length !== n) throw new RangeError(`a column tile of ${n} channels holds ${tile.channels.length}`);
  const values: number[] = [];
  let uniform = true;
  tile.channels.forEach((d, c) => {
    const want = columnData(form.channels[c]!.type, 0);
    if (d.length !== side * side || d.constructor !== want.constructor) throw new RangeError(`channel ${form.channels[c]!.name}: ${side * side} samples of ${form.channels[c]!.type} expected`);
    values.push(d[0]!);
    for (let i = 1; i < d.length && uniform; i++) if (d[i] !== d[0]) uniform = false;
  });
  return uniform ? canonicalColumnTile(form, side, { kind: 'uniform', values }) : tile;
}

/** A tile's samples (a uniform or absent tile spread out), for a reader that indexes them. */
export function columnTileSamples(form: ColumnGridForm, side: number, tile: ColumnTile | null): ColumnData[] {
  if (tile !== null && tile.kind === 'samples') return [...tile.channels];
  return form.channels.map((ch, c) => {
    const d = columnData(ch.type, side * side);
    d.fill(tile === null ? ch.fallback : tile.values[c]!);
    return d;
  });
}

/** A tile's channels as stored bytes, one channel after another. */
function tileBytes(form: ColumnGridForm, side: number, channels: readonly ColumnData[]): Uint8Array {
  const per = side * side;
  let n = 0;
  for (const ch of form.channels) n += per * TYPE_BYTES[ch.type];
  const out = new Uint8Array(n);
  const view = new DataView(out.buffer);
  let at = 0;
  form.channels.forEach((ch, c) => {
    const d = channels[c]!;
    for (let i = 0; i < per; i++) {
      if (ch.type === 'u8') out[at] = d[i]!;
      else if (ch.type === 'u16') view.setUint16(at, d[i]!, true);
      else if (ch.type === 'i16') view.setInt16(at, d[i]!, true);
      else view.setInt32(at, d[i]!, true);
      at += TYPE_BYTES[ch.type];
    }
  });
  return out;
}

/** A tile's channels from stored bytes; throws when the length is not the form's. */
function tileChannels(form: ColumnGridForm, side: number, bytes: Uint8Array, what: string): ColumnData[] {
  const per = side * side;
  let n = 0;
  for (const ch of form.channels) n += per * TYPE_BYTES[ch.type];
  if (bytes.length !== n) throw new ColumnGridError(`${what}: ${bytes.length} bytes, ${n} expected`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  return form.channels.map((ch) => {
    const d = columnData(ch.type, per);
    for (let i = 0; i < per; i++) {
      d[i] = ch.type === 'u8' ? bytes[at]! : ch.type === 'u16' ? view.getUint16(at, true) : ch.type === 'i16' ? view.getInt16(at, true) : view.getInt32(at, true);
      at += TYPE_BYTES[ch.type];
    }
    return d;
  });
}

function checkForm(form: ColumnGridForm): void {
  const n = form.channels.length;
  if (n < 1 || n > CHANNELS_MAX) throw new RangeError(`a column grid has 1 … ${CHANNELS_MAX} channels`);
  for (const ch of form.channels) if (!fitsChannel(ch.type, ch.fallback)) throw new RangeError(`channel ${ch.name}: default ${ch.fallback} is not a ${ch.type}`);
}

function checkPlace(t: ColumnGridTile): number {
  checkForm(t.form);
  if (t.worldId.length !== WORLD_ID_BYTES) throw new RangeError(`a world id is ${WORLD_ID_BYTES} bytes`);
  if (!Number.isInteger(t.layerId) || t.layerId < 0 || t.layerId > 0xffffffff) throw new RangeError('a layer id is a u32');
  if (t.edge !== 16 && t.edge !== 32) throw new RangeError(`chunk edge ${t.edge}`);
  if (t.edge % t.form.sampleCells !== 0) throw new RangeError('a sample does not divide the chunk edge');
  const side = t.footprint / t.edge;
  if (!Number.isInteger(side) || side < 1 || side > 64) throw new RangeError(`a footprint of ${t.footprint} cells is not a whole number of chunks (at most 64)`);
  return side;
}

/** The distinct values of channel 0 over the region (sorted), or null past {@link COLUMN_GRID_DISTINCT_MAX}. */
function distinctOf(form: ColumnGridForm, tiles: readonly PlacedColumnTile[], sideTiles: number): number[] | null {
  const seen = new Set<number>();
  if (tiles.length < sideTiles * sideTiles) seen.add(form.channels[0]!.fallback);
  for (const p of tiles) {
    const t = p.tile;
    if (t.kind === 'uniform') seen.add(t.values[0]!);
    else for (const v of t.channels[0]!) if (!seen.has(v) && seen.add(v).size > COLUMN_GRID_DISTINCT_MAX) return null;
    if (seen.size > COLUMN_GRID_DISTINCT_MAX) return null;
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * A column grid's bytes in canonical form, or null when every tile is
 * absent (no file: the layer passes there). `compress`: the stored tiles'
 * compressor (absent: stored raw, compressor byte 0).
 */
export function encodeColumnGrid(place: ColumnGridTile, tiles: Iterable<PlacedColumnTile>, compress?: (b: Uint8Array) => Uint8Array): Uint8Array | null {
  const sideTiles = checkPlace(place);
  const side = columnTileSide(place.edge, place.form);
  const byIndex = new Map<number, PlacedColumnTile>();
  for (const p of tiles) {
    if (!Number.isInteger(p.tx) || !Number.isInteger(p.tz) || p.tx < 0 || p.tz < 0 || p.tx >= sideTiles || p.tz >= sideTiles) throw new RangeError(`tile ${p.tx},${p.tz} outside a region of ${sideTiles} tiles a side`);
    const i = p.tz * sideTiles + p.tx;
    if (byIndex.has(i)) throw new RangeError(`tile ${p.tx},${p.tz} given twice`);
    const tile = canonicalColumnTile(place.form, side, p.tile);
    if (tile !== null) byIndex.set(i, { tx: p.tx, tz: p.tz, tile });
  }
  if (byIndex.size === 0) return null;
  const order = [...byIndex.keys()].sort((a, b) => a - b);
  const placed = order.map((i) => byIndex.get(i)!);
  const distinct = distinctOf(place.form, placed, sideTiles);
  const stored = placed.map((p) => {
    if (p.tile.kind !== 'samples') return null;
    const raw = tileBytes(place.form, side, p.tile.channels);
    if (compress === undefined) return { bytes: raw, raw: true };
    const packed = compress(raw);
    return packed.length < raw.length ? { bytes: packed, raw: false } : { bytes: raw, raw: true };
  });
  const dataBytes = stored.reduce((n, s) => n + (s?.bytes.length ?? 0), 0);
  const listBytes = (distinct?.length ?? 0) * 4;
  const tableAt = COLUMN_GRID_HEADER_BYTES + listBytes;
  const dataAt = tableAt + placed.length * COLUMN_GRID_ENTRY_BYTES;
  const out = new Uint8Array(dataAt + dataBytes);
  const view = new DataView(out.buffer);
  MAGIC.forEach((b, i) => (out[i] = b));
  out[4] = COLUMN_GRID_VERSION;
  out[5] = place.edge;
  out[6] = place.form.sampleCells;
  out[7] = compress === undefined ? 0 : 1;
  out[8] = sideTiles;
  out[9] = place.form.channels.length;
  place.form.channels.forEach((ch, c) => {
    out[10 + c] = COLUMN_CHANNEL_TYPES.indexOf(ch.type) + 1;
    view.setInt32(44 + c * 4, ch.fallback, true);
  });
  out.set(place.worldId, 16);
  view.setUint32(32, place.layerId, true);
  view.setInt32(36, place.rx, true);
  view.setInt32(40, place.rz, true);
  out[60] = distinct === null ? MANY : distinct.length;
  view.setUint32(64, placed.length, true);
  view.setUint32(68, dataBytes, true);
  (distinct ?? []).forEach((v, k) => view.setInt32(COLUMN_GRID_HEADER_BYTES + k * 4, v, true));
  let data = dataAt;
  placed.forEach((p, k) => {
    const e = tableAt + k * COLUMN_GRID_ENTRY_BYTES;
    view.setUint16(e, p.tz * sideTiles + p.tx, true);
    const s = stored[k];
    if (s === null || s === undefined) {
      out[e + 2] = 1;
      (p.tile as Extract<ColumnTile, { kind: 'uniform' }>).values.forEach((v, c) => view.setInt32(e + 4 + c * 4, v, true));
      return;
    }
    out[e + 2] = s.raw && compress !== undefined ? 3 : 2;
    view.setUint32(e + 4, s.bytes.length, true);
    view.setUint32(e + 8, crc32(s.bytes), true);
    out.set(s.bytes, data);
    data += s.bytes.length;
  });
  view.setUint32(72, crc32(out.subarray(COLUMN_GRID_HEADER_BYTES, dataAt)), true);
  view.setUint32(76, crc32(out.subarray(0, 76)), true);
  return out;
}

/** A column grid's header as read. */
export interface ColumnGridHeader extends Omit<ColumnGridTile, 'footprint'> {
  readonly compressed: boolean;
  readonly sideTiles: number;
  /** Channel 0's distinct values over the region (null: more than {@link COLUMN_GRID_DISTINCT_MAX}). */
  readonly distinct: readonly number[] | null;
}

interface GridEntry {
  readonly kind: 1 | 2 | 3;
  readonly values: readonly number[];
  readonly offset: number;
  readonly length: number;
  readonly crc: number;
}

/** A column grid's header and table, checked against the tile its reader expects. */
/**
 * Channel 0's distinct values a column grid's header lists (null: more than {@link COLUMN_GRID_DISTINCT_MAX}), read
 * from the header alone: which regions hold a value, without decoding a tile. The header is checked as
 * {@link ColumnGrid.parse} checks it (magic, version, checksums); the place is not.
 */
export function columnGridDistinct(bytes: Uint8Array): readonly number[] | null {
  if (bytes.length < COLUMN_GRID_HEADER_BYTES || !MAGIC.every((b, i) => bytes[i] === b)) throw new ColumnGridError('column grid: bad magic');
  if (bytes[4] !== COLUMN_GRID_VERSION) throw new ColumnGridError(`column grid: unknown version ${bytes[4]}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (crc32(bytes.subarray(0, 76)) !== view.getUint32(76, true)) throw new ColumnGridError('column grid: header checksum mismatch');
  const listed = bytes[60]!;
  if (listed === MANY) return null;
  if (listed > COLUMN_GRID_DISTINCT_MAX || bytes.length < COLUMN_GRID_HEADER_BYTES + listed * 4) throw new ColumnGridError(`column grid: ${listed} distinct values`);
  const out: number[] = [];
  for (let k = 0; k < listed; k++) out.push(view.getInt32(COLUMN_GRID_HEADER_BYTES + k * 4, true));
  return out;
}

export class ColumnGrid {
  private constructor(
    readonly header: ColumnGridHeader,
    private readonly entries: ReadonlyMap<number, GridEntry>,
    private readonly bytes: Uint8Array,
  ) {}

  /**
   * Reads a file's header and table; throws {@link ColumnGridError} on bad
   * magic, another version, damage, a non-canonical table, or a file of
   * another world, layer, region, edge or channel layout than `expect`.
   */
  static parse(bytes: Uint8Array, expect: ColumnGridTile): ColumnGrid {
    const sideTiles = checkPlace(expect);
    if (bytes.length < COLUMN_GRID_HEADER_BYTES || !MAGIC.every((b, i) => bytes[i] === b)) throw new ColumnGridError('column grid: bad magic');
    if (bytes[4] !== COLUMN_GRID_VERSION) throw new ColumnGridError(`column grid: unknown version ${bytes[4]}`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (crc32(bytes.subarray(0, 76)) !== view.getUint32(76, true)) throw new ColumnGridError('column grid: header checksum mismatch');
    const form = expect.form;
    const n = form.channels.length;
    const mismatch = (field: string, held: unknown, want: unknown): never => {
      throw new ColumnGridError(`column grid: ${field} ${String(held)}, expected ${String(want)}`);
    };
    if (bytes[5] !== expect.edge) mismatch('chunk edge', bytes[5], expect.edge);
    if (bytes[6] !== form.sampleCells) mismatch('sample cells', bytes[6], form.sampleCells);
    if (bytes[7]! > 1) throw new ColumnGridError(`column grid: unknown compressor ${bytes[7]}`);
    if (bytes[8] !== sideTiles) mismatch('tiles a side', bytes[8], sideTiles);
    if (bytes[9] !== n) mismatch('channel count', bytes[9], n);
    for (let c = 0; c < CHANNELS_MAX; c++) {
      const type = c < n ? COLUMN_CHANNEL_TYPES.indexOf(form.channels[c]!.type) + 1 : 0;
      if (bytes[10 + c] !== type) mismatch(`channel ${c}'s type`, bytes[10 + c], type);
      const fallback = c < n ? form.channels[c]!.fallback : 0;
      if (view.getInt32(44 + c * 4, true) !== fallback) mismatch(`channel ${c}'s default`, view.getInt32(44 + c * 4, true), fallback);
    }
    if (bytes[14] !== 0 || bytes[15] !== 0 || bytes[61] !== 0 || bytes[62] !== 0 || bytes[63] !== 0) throw new ColumnGridError('column grid: reserved bytes set');
    if (!expect.worldId.every((b, i) => bytes[16 + i] === b)) throw new ColumnGridError('column grid: another world id');
    if (view.getUint32(32, true) !== expect.layerId) mismatch('layer id', view.getUint32(32, true), expect.layerId);
    if (view.getInt32(36, true) !== expect.rx || view.getInt32(40, true) !== expect.rz) mismatch('region', `${view.getInt32(36, true)},${view.getInt32(40, true)}`, `${expect.rx},${expect.rz}`);
    const listed = bytes[60]!;
    if (listed > COLUMN_GRID_DISTINCT_MAX && listed !== MANY) throw new ColumnGridError(`column grid: ${listed} distinct values`);
    const count = view.getUint32(64, true);
    const dataBytes = view.getUint32(68, true);
    const listBytes = listed === MANY ? 0 : listed * 4;
    const tableAt = COLUMN_GRID_HEADER_BYTES + listBytes;
    const dataAt = tableAt + count * COLUMN_GRID_ENTRY_BYTES;
    if (count === 0 || count > sideTiles * sideTiles) throw new ColumnGridError(`column grid: ${count} entries`);
    if (bytes.length !== dataAt + dataBytes) throw new ColumnGridError('column grid: lengths do not add up');
    if (crc32(bytes.subarray(COLUMN_GRID_HEADER_BYTES, dataAt)) !== view.getUint32(72, true)) throw new ColumnGridError('column grid: table checksum mismatch');
    const distinct: number[] = [];
    for (let k = 0; k < (listed === MANY ? 0 : listed); k++) {
      const v = view.getInt32(COLUMN_GRID_HEADER_BYTES + k * 4, true);
      if (k > 0 && v <= distinct[k - 1]!) throw new ColumnGridError('column grid: distinct values out of order');
      distinct.push(v);
    }
    const entries = new Map<number, GridEntry>();
    let prev = -1;
    let offset = dataAt;
    for (let k = 0; k < count; k++) {
      const e = tableAt + k * COLUMN_GRID_ENTRY_BYTES;
      const index = view.getUint16(e, true);
      const kind = bytes[e + 2]!;
      if (index <= prev || index >= sideTiles * sideTiles) throw new ColumnGridError('column grid: entries out of order or outside the region');
      if (bytes[e + 3] !== 0) throw new ColumnGridError('column grid: reserved bytes set');
      prev = index;
      if (kind === 1) {
        const values: number[] = [];
        for (let c = 0; c < CHANNELS_MAX; c++) {
          const v = view.getInt32(e + 4 + c * 4, true);
          if (c >= n) {
            if (v !== 0) throw new ColumnGridError('column grid: reserved bytes set');
            continue;
          }
          if (!fitsChannel(form.channels[c]!.type, v)) throw new ColumnGridError(`column grid: uniform value ${v} is not a ${form.channels[c]!.type}`);
          values.push(v);
        }
        if (values.every((v, c) => v === form.channels[c]!.fallback)) throw new ColumnGridError('column grid: a tile of the defaults is listed');
        entries.set(index, { kind: 1, values, offset: 0, length: 0, crc: 0 });
      } else if (kind === 2 || kind === 3) {
        if (kind === 3 && bytes[7] === 0) throw new ColumnGridError('column grid: a raw tile in a file without a compressor');
        const length = view.getUint32(e + 4, true);
        for (let b = 12; b < 20; b++) if (bytes[e + b] !== 0) throw new ColumnGridError('column grid: reserved bytes set');
        entries.set(index, { kind, values: [], offset, length, crc: view.getUint32(e + 8, true) });
        offset += length;
      } else throw new ColumnGridError(`column grid: tile kind ${kind}`);
    }
    if (offset !== bytes.length) throw new ColumnGridError('column grid: lengths do not add up');
    const header: ColumnGridHeader = { worldId: expect.worldId, layerId: expect.layerId, rx: expect.rx, rz: expect.rz, edge: expect.edge, form, compressed: bytes[7] === 1, sideTiles, distinct: listed === MANY ? null : distinct };
    return new ColumnGrid(header, entries, bytes);
  }

  /** Tiles the file holds (absent ones are not listed), in table order. */
  tiles(): { tx: number; tz: number }[] {
    const s = this.header.sideTiles;
    return [...this.entries.keys()].map((i) => ({ tx: i % s, tz: Math.floor(i / s) }));
  }

  /**
   * One tile (null: absent, the defaults). A stored tile whose checksum
   * fails, or that does not decode to the layout, throws
   * {@link ColumnGridError}: a damaged tile is never read as the defaults.
   */
  tile(tx: number, tz: number, decompress?: (b: Uint8Array) => Uint8Array): ColumnTile | null {
    const s = this.header.sideTiles;
    if (tx < 0 || tz < 0 || tx >= s || tz >= s) throw new RangeError(`tile ${tx},${tz} outside the region`);
    const e = this.entries.get(tz * s + tx);
    if (e === undefined) return null;
    if (e.kind === 1) return { kind: 'uniform', values: e.values };
    const stored = this.bytes.subarray(e.offset, e.offset + e.length);
    const what = `column grid ${this.header.rx},${this.header.rz} tile ${tx},${tz}`;
    if (crc32(stored) !== e.crc) throw new ColumnGridError(`${what}: checksum mismatch`);
    let raw = stored;
    if (e.kind === 2 && this.header.compressed) {
      if (decompress === undefined) throw new RangeError(`${what}: a compressed tile needs a decompressor`);
      raw = decompress(stored);
    }
    const side = columnTileSide(this.header.edge, this.header.form);
    const channels = tileChannels(this.header.form, side, raw, what);
    const t = canonicalColumnTile(this.header.form, side, { kind: 'samples', channels });
    if (t === null || t.kind !== 'samples') throw new ColumnGridError(`${what}: a uniform tile stored as samples`);
    return t;
  }
}

/**
 * A tile on its own (an undo record's column tile): u8 form (1 uniform, 2
 * samples), u8 channel count n, 4 channel type bytes (as the file's), u8
 * samples a side, u8 0, then the n values (i32 each) or the channels'
 * samples as a file stores them. An absent tile has no bytes.
 */
export function encodeColumnTile(form: ColumnGridForm, side: number, tile: ColumnTile | null): Uint8Array {
  checkForm(form);
  const t = canonicalColumnTile(form, side, tile);
  if (t === null) return new Uint8Array(0);
  const body = t.kind === 'uniform' ? new Uint8Array(form.channels.length * 4) : tileBytes(form, side, t.channels);
  if (t.kind === 'uniform') t.values.forEach((v, c) => new DataView(body.buffer).setInt32(c * 4, v, true));
  const out = new Uint8Array(8 + body.length);
  out[0] = t.kind === 'uniform' ? 1 : 2;
  out[1] = form.channels.length;
  form.channels.forEach((ch, c) => (out[2 + c] = COLUMN_CHANNEL_TYPES.indexOf(ch.type) + 1));
  out[6] = side;
  out.set(body, 8);
  return out;
}

/** Reads {@link encodeColumnTile}'s bytes for a grid of `form`; throws on another layout or damage. */
export function decodeColumnTile(form: ColumnGridForm, bytes: Uint8Array): ColumnTile | null {
  if (bytes.length === 0) return null;
  const n = form.channels.length;
  if (bytes.length < 8 || bytes[1] !== n || bytes[7] !== 0) throw new ColumnGridError('column tile: another layout');
  for (let c = 0; c < CHANNELS_MAX; c++) if (bytes[2 + c] !== (c < n ? COLUMN_CHANNEL_TYPES.indexOf(form.channels[c]!.type) + 1 : 0)) throw new ColumnGridError('column tile: another channel type');
  const side = bytes[6]!;
  const body = bytes.subarray(8);
  if (bytes[0] === 1) {
    if (body.length !== n * 4) throw new ColumnGridError('column tile: a uniform tile of another length');
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const values = form.channels.map((_, c) => view.getInt32(c * 4, true));
    const t = canonicalColumnTile(form, side, { kind: 'uniform', values });
    if (t === null) throw new ColumnGridError('column tile: the defaults stored');
    return t;
  }
  if (bytes[0] !== 2) throw new ColumnGridError(`column tile: form ${bytes[0]}`);
  const t = canonicalColumnTile(form, side, { kind: 'samples', channels: tileChannels(form, side, body, 'column tile') });
  if (t === null || t.kind !== 'samples') throw new ColumnGridError('column tile: a uniform tile stored as samples');
  return t;
}

/**
 * Throws unless bytes are a tile as {@link encodeColumnTile} writes it, read
 * from its own header alone (an undo record carries a tile without its
 * layer's layout).
 */
export function checkColumnTileBytes(bytes: Uint8Array): void {
  if (bytes.length === 0) return;
  if (bytes.length < 8 || bytes[7] !== 0) throw new ColumnGridError('column tile: truncated');
  const n = bytes[1]!;
  if (n < 1 || n > CHANNELS_MAX) throw new ColumnGridError(`column tile: ${n} channels`);
  let sample = 0;
  for (let c = 0; c < CHANNELS_MAX; c++) {
    const t = bytes[2 + c]!;
    if (c >= n ? t !== 0 : t < 1 || t > COLUMN_CHANNEL_TYPES.length) throw new ColumnGridError('column tile: channel types');
    if (c < n) sample += TYPE_BYTES[COLUMN_CHANNEL_TYPES[t - 1]!];
  }
  const side = bytes[6]!;
  const want = bytes[0] === 1 ? n * 4 : bytes[0] === 2 ? side * side * sample : -1;
  if (want < 0 || side === 0 || bytes.length !== 8 + want) throw new ColumnGridError('column tile: form or length');
}

/** The channel a name gives in a form (throws when it has none). */
export function channelIndex(form: ColumnGridForm, name: string): number {
  const i = form.channels.findIndex((c: ColumnChannel) => c.name === name);
  if (i < 0) throw new RangeError(`no channel ${name}`);
  return i;
}
