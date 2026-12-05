/**
 * A voxel map's texture array made on the page from the build's per-material
 * map files: a layer a texture of the map's slot list, each read from its own
 * KTX2 (as the backend made it once), transcoded on its own, and its levels
 * laid side by side into one compressed array texture.
 *
 * Every host draws voxel sets through this one helper (Play reads the files
 * through the catalog's mip parts, the editor's views through the backend's
 * map route), so the arrays are the same everywhere and nothing joins files
 * on a server.
 *
 * Sizes may differ between files: the array's edge is the smallest layer's
 * edge at the level the texel density keeps, and a larger file starts at its
 * level of that size, so only the parts holding the levels kept are read.
 * Every layer of the array is resident (the slot pool that streams layers by
 * distance replaces this).
 *
 * A layer that cannot be read draws a neutral constant (the map's absent
 * value, white with a mid height for the albedo: the material's flat colour);
 * a constant layer of the slot list (`#rrggbbaa`) is one solid block repeated.
 * Every file must transcode to the same GPU format (the transcoder picks one
 * format a kind of file on a GPU); a file that does not is drawn as its
 * constant and counted. A GPU format with no solid block known here cannot
 * hold a constant layer: the map is then not made and its surfaces draw their
 * flat colours.
 */
import * as THREE from 'three';
import { buildKtx2Subset, FLAT_NORMAL_TEXEL, parseFillLayer, readKtx2Layout, voxelArrayTopLevel, VOXEL_ORM_ABSENT, type Ktx2Layout, type Ktx2Range, type TextureSlotSet, type VoxelTextureMap } from '@thirdlight/project-model';

import { decodeKtx2 } from './ktx2';
import type { TexelBlock } from './region-texture';
import type { MipPartRef, StreamSource } from './texture-streaming';

/** What a pending albedo layer draws: white (the material's own colour) with a mid height. */
const ALBEDO_PENDING = [1, 1, 1, 0.5] as const;

/** What a layer of `map` draws while its file is not there (RGBA 0–1). */
const PENDING: Readonly<Record<VoxelTextureMap, readonly number[]>> = { albedo: ALBEDO_PENDING, normal: FLAT_NORMAL_TEXEL, orm: VOXEL_ORM_ABSENT };

/** A decoded texture as the transcoder hands it: its levels' GPU data, largest first. */
export interface DecodedLevels {
  readonly mipmaps: readonly { readonly data: ArrayBufferView; readonly width: number; readonly height: number }[];
  readonly format: number;
  readonly type: number;
  dispose(): void;
}

export interface VoxelMapArrayInput {
  readonly map: VoxelTextureMap;
  /** The map's slot list (texture asset ids and constant layers). */
  readonly set: TextureSlotSet;
  /** A texture's map file (null: not made or not shipped; its layer draws the map's constant). */
  file(texture: string): Promise<StreamSource | null>;
  /** The quality level's texel density on a construction tile (Infinity: every level). */
  readonly texelsPerMetre: number;
  /** The transcoder (the page's KTX2 decoder when absent). */
  decode?(ktx2: Uint8Array): Promise<DecodedLevels>;
}

/** The array made, and the layers drawn as their constant because a file was missing or of another format. */
export interface VoxelMapArray {
  readonly texture: THREE.CompressedArrayTexture;
  readonly pending: number;
  readonly mismatched: number;
}

/** A layer's file opened: its head read, its layout known. */
interface OpenFile {
  readonly source: StreamSource;
  readonly layout: Ktx2Layout;
  readonly head: Uint8Array;
}

/** A source over a whole KTX2 in memory (one part holding every level): what a host that fetched a file whole hands over. */
export function wholeFileSource(bytes: Uint8Array): StreamSource | null {
  const r = readKtx2Layout(bytes);
  if (!r.ok) return null;
  const part: MipPartRef = { offset: 0, byteLength: bytes.length, levels: r.layout.levels.map((_, i) => i) };
  return { parts: [part], read: () => Promise.resolve(bytes) };
}

async function openFile(source: StreamSource): Promise<OpenFile | null> {
  const last = source.parts[source.parts.length - 1];
  if (last === undefined) return null;
  const head = await source.read(0);
  const r = readKtx2Layout(head, last.offset + last.byteLength);
  return r.ok ? { source, layout: r.layout, head } : null;
}

/** Levels `first..last` of a file as one KTX2, reading only the parts that hold them. */
async function subsetOf(f: OpenFile, first: number, last: number): Promise<Uint8Array> {
  const read = new Map<number, Uint8Array>([[0, f.head]]);
  for (let i = 1; i < f.source.parts.length; i++) {
    const p = f.source.parts[i]!;
    if (p.levels.some((l) => l >= first && l <= last)) read.set(i, await f.source.read(i));
  }
  const at = (range: Ktx2Range): Uint8Array => {
    for (const [i, bytes] of read) {
      const p = f.source.parts[i]!;
      if (range.offset >= p.offset && range.offset + range.length <= p.offset + bytes.length) return bytes.subarray(range.offset - p.offset, range.offset - p.offset + range.length);
    }
    throw new RangeError(`bytes ${range.offset}+${range.length} are in no part read`);
  };
  return buildKtx2Subset(f.layout, first, last, at);
}

/** Bytes of one 4×4 block of a GPU format (texels for an uncompressed one), and a solid block of a colour (RGBA 0–255). */
const SOLID: ReadonlyMap<number, (c: readonly number[]) => Uint8Array> = new Map([
  [THREE.RGBAFormat as number, (c: readonly number[]) => Uint8Array.from(c)],
  [THREE.RGBA_BPTC_Format as number, bc7Solid],
  [THREE.RGB_S3TC_DXT1_Format as number, bc1Solid],
  [THREE.RGBA_S3TC_DXT1_Format as number, bc1Solid],
  [THREE.RGBA_S3TC_DXT5_Format as number, (c: readonly number[]) => Uint8Array.from([c[3]!, c[3]!, 0, 0, 0, 0, 0, 0, ...bc1Solid(c)])],
  [THREE.RGBA_ASTC_4x4_Format as number, astcSolid],
]);

/** A level of `w`×`h` filled with one solid block (texel for an uncompressed format). */
function solidLevel(block: Uint8Array, format: number, w: number, h: number): Uint8Array {
  const units = format === (THREE.RGBAFormat as number) ? w * h : Math.ceil(w / 4) * Math.ceil(h / 4);
  const out = new Uint8Array(units * block.length);
  for (let i = 0; i < units; i++) out.set(block, i * block.length);
  return out;
}

/** BC1: both endpoints the colour (RGB 5:6:5), every index 0. */
export function bc1Solid(c: readonly number[]): Uint8Array {
  const v = (Math.round((c[0]! * 31) / 255) << 11) | (Math.round((c[1]! * 63) / 255) << 5) | Math.round((c[2]! * 31) / 255);
  return Uint8Array.from([v & 0xff, v >> 8, v & 0xff, v >> 8, 0, 0, 0, 0]);
}

/** BC7 mode 6: both endpoints the colour (7 bits and a shared low bit), every index 0. */
export function bc7Solid(c: readonly number[]): Uint8Array {
  const out = new Uint8Array(16);
  let bit = 0;
  const put = (value: number, bits: number): void => {
    for (let i = 0; i < bits; i++, bit++) if ((value >> i) & 1) out[bit >> 3]! |= 1 << (bit & 7);
  };
  put(1 << 6, 7);
  const odd = c.filter((v) => (v & 1) === 1).length >= 2 ? 1 : 0;
  for (let ch = 0; ch < 4; ch++) {
    const seven = Math.min(127, (c[ch]! - odd + 1) >> 1);
    put(seven, 7);
    put(seven, 7);
  }
  put(odd, 1);
  put(odd, 1);
  return out;
}

/** ASTC 4×4: a void-extent block of the colour (UNORM16 a channel). */
export function astcSolid(c: readonly number[]): Uint8Array {
  const out = Uint8Array.from([0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]);
  for (let ch = 0; ch < 4; ch++) {
    const v = c[ch]! * 257;
    out[8 + ch * 2] = v & 0xff;
    out[9 + ch * 2] = v >> 8;
  }
  return out;
}

const bytesOf = (rgba: readonly number[]): number[] => [0, 1, 2, 3].map((i) => Math.max(0, Math.min(255, Math.round((rgba[i] ?? 1) * 255))));

/** A GPU format's unit: a 4×4 block (its bytes), or one texel of an uncompressed RGBA (null: a format not known here). */
export function formatBlock(format: number): TexelBlock | null {
  if (format === (THREE.RGBAFormat as number)) return { width: 1, height: 1, bytes: 4 };
  if (format === (THREE.RGB_S3TC_DXT1_Format as number) || format === (THREE.RGBA_S3TC_DXT1_Format as number)) return { width: 4, height: 4, bytes: 8 };
  return SOLID.has(format) ? { width: 4, height: 4, bytes: 16 } : null;
}

/**
 * A square level of `dstEdge` from a square level of `srcEdge` (each a power of two, the source no larger): the same
 * bytes when the sizes match, else the source repeated block by block (no texel is encoded again), so a file smaller
 * than its slot fills it as copies of itself and is read at its own scale (the table's scale bias).
 */
export function tiledLevel(src: Uint8Array, srcEdge: number, dstEdge: number, block: TexelBlock): Uint8Array {
  const sb = Math.max(1, Math.ceil(srcEdge / block.width));
  const db = Math.max(1, Math.ceil(dstEdge / block.width));
  if (sb === db) return src.subarray(0, db * db * block.bytes);
  const out = new Uint8Array(db * db * block.bytes);
  for (let y = 0; y < db; y++) {
    for (let x = 0; x < db; x++) {
      const from = ((y % sb) * sb + (x % sb)) * block.bytes;
      out.set(src.subarray(from, from + block.bytes), (y * db + x) * block.bytes);
    }
  }
  return out;
}

/** One map of a set laid out for a slot: its GPU format and type, and every level of the slot (largest first). */
export interface SlotMap {
  readonly format: number;
  readonly type: number;
  readonly levels: readonly Uint8Array[];
  /** Drawn as the map's constant (a constant layer, no map, a file of another format or shape). */
  readonly constant: boolean;
}

/** A texture set laid out for a slot of `slotEdge`: each map's levels, and the scale bias its reads take. */
export interface SlotSet {
  /** log2 of the slot's edge over the set's: a set authored smaller repeats 2^bias times a side and is read at uv / 2^bias. */
  readonly bias: number;
  readonly maps: Readonly<Partial<Record<VoxelTextureMap, SlotMap>>>;
  /** Maps drawn as their constant because their file was of another GPU format or not a square power of two. */
  readonly mismatched: number;
}

export interface SlotSetInput {
  /** Each map's layer of the set: a texture id, a constant (`#rrggbbaa`), or null (no map: its absent constant). */
  readonly layers: Readonly<Record<VoxelTextureMap, string | null>>;
  /** A texture's map file (null: not made or not shipped yet: the set is not laid out, and is asked again later). */
  file(map: VoxelTextureMap, texture: string): Promise<StreamSource | null>;
  /** The slot's edge (texels, a power of two). */
  readonly slotEdge: number;
  /** The pool's GPU format of each map made so far (a file decoding to another draws its constant). */
  readonly formats: Readonly<Partial<Record<VoxelTextureMap, number>>>;
  decode?(ktx2: Uint8Array): Promise<DecodedLevels>;
}

const isPow2 = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

/**
 * A set's maps laid out for a slot (null: a file is not there yet, or no format is known for a set of constants: asked
 * again later). The set's edge is the smallest of its files' and the slot's; a larger file starts at its level of that
 * edge (only the parts holding those levels are read); a set smaller than the slot repeats in it.
 */
export async function slotSet(input: SlotSetInput): Promise<SlotSet | null> {
  const decode = input.decode ?? (decodeKtx2 as unknown as (b: Uint8Array) => Promise<DecodedLevels>);
  const maps = Object.keys(input.layers) as VoxelTextureMap[];
  const opened = new Map<VoxelTextureMap, OpenFile>();
  let mismatched = 0;
  for (const map of maps) {
    const id = input.layers[map];
    if (id === null || parseFillLayer(id) !== null) continue;
    const s = await input.file(map, id).catch(() => null);
    const f = s === null ? null : await openFile(s).catch(() => null);
    if (f === null) return null;
    if (f.layout.width !== (f.layout.height || 1) || !isPow2(f.layout.width)) mismatched++;
    else opened.set(map, f);
  }
  const setEdge = Math.min(input.slotEdge, ...[...opened.values()].map((f) => f.layout.width));
  const bias = Math.round(Math.log2(input.slotEdge / setEdge));
  const decoded = new Map<VoxelTextureMap, DecodedLevels>();
  try {
    await Promise.all(
      [...opened].map(async ([map, f]) => {
        const first = Math.round(Math.log2(f.layout.width / setEdge));
        const t = await decode(await subsetOf(f, first, f.layout.levels.length - 1)).catch(() => null);
        if (t === null) return;
        const want = input.formats[map];
        if ((want !== undefined && t.format !== want) || formatBlock(t.format) === null) {
          mismatched++;
          t.dispose();
        } else decoded.set(map, t);
      }),
    );
    const any = decoded.values().next().value;
    const out: Partial<Record<VoxelTextureMap, SlotMap>> = {};
    const count = Math.round(Math.log2(input.slotEdge)) + 1;
    for (const map of maps) {
      const t = decoded.get(map);
      const format = t?.format ?? input.formats[map] ?? any?.format;
      if (format === undefined) return null;
      const block = formatBlock(format)!;
      const levels: Uint8Array[] = [];
      if (t !== undefined) {
        // The source level a slot level repeats: its own, or below a block's width the level a block wide.
        const blockLevel = Math.max(0, Math.min(t.mipmaps.length - 1, Math.round(Math.log2(setEdge / block.width))));
        for (let k = 0; k < count; k++) {
          const dst = Math.max(1, input.slotEdge >>> k);
          const j = Math.min(k, t.mipmaps.length - 1);
          const src = (setEdge >>> j) >= block.width || dst === Math.max(1, setEdge >>> j) ? j : blockLevel;
          const m = t.mipmaps[src]!;
          levels.push(tiledLevel(new Uint8Array(m.data.buffer, m.data.byteOffset, m.data.byteLength), Math.max(1, setEdge >>> src), dst, block));
        }
        out[map] = { format, type: t.type, levels, constant: false };
        continue;
      }
      const id = input.layers[map];
      const solid = SOLID.get(format)!((id === null ? null : parseFillLayer(id)) ?? bytesOf(PENDING[map]));
      for (let k = 0; k < count; k++) {
        const dst = Math.max(1, input.slotEdge >>> k);
        levels.push(solidLevel(solid, format, dst, dst));
      }
      out[map] = { format, type: any?.type ?? (THREE.UnsignedByteType as number), levels, constant: true };
    }
    return { bias, maps: out, mismatched };
  } finally {
    for (const t of decoded.values()) t.dispose();
  }
}

/**
 * The array of a map's slot list from its layers' files (null: no layer has a file, or a constant layer is needed
 * in a GPU format with no solid block here: the surfaces draw their flat colours).
 */
export async function assembleVoxelMapArray(input: VoxelMapArrayInput): Promise<VoxelMapArray | null> {
  const decode = input.decode ?? (decodeKtx2 as unknown as (b: Uint8Array) => Promise<DecodedLevels>);
  const textures = [...new Set(input.set.layers.filter((id) => parseFillLayer(id) === null))];
  const opened = new Map<string, OpenFile>();
  await Promise.all(
    textures.map(async (id) => {
      const s = await input.file(id).catch(() => null);
      const f = s === null ? null : await openFile(s).catch(() => null);
      if (f !== null) opened.set(id, f);
    }),
  );
  if (opened.size === 0) return null;
  // The array's size: the smallest file's size at the level the density keeps.
  const keptOf = (l: Ktx2Layout): [number, number] => {
    const top = Math.min(l.levels.length - 1, Number.isFinite(input.texelsPerMetre) ? voxelArrayTopLevel(l.width, input.texelsPerMetre) : 0);
    return [Math.max(1, l.width >>> top), Math.max(1, (l.height || 1) >>> top)];
  };
  const [w, h] = [...opened.values()].map((f) => keptOf(f.layout)).reduce((a, b) => (b[0] * b[1] < a[0] * a[1] ? b : a));
  // Each file's level of that size, and the levels every file has from there.
  const firstOf = new Map<string, number>();
  for (const [id, f] of opened) {
    const first = f.layout.levels.findIndex((_, i) => Math.max(1, f.layout.width >>> i) === w && Math.max(1, (f.layout.height || 1) >>> i) === h);
    if (first >= 0) firstOf.set(id, first);
  }
  if (firstOf.size === 0) return null;
  const count = Math.min(...[...firstOf].map(([id, first]) => opened.get(id)!.layout.levels.length - first));
  const decoded = new Map<string, DecodedLevels>();
  await Promise.all(
    [...firstOf].map(async ([id, first]) => {
      const t = await decode(await subsetOf(opened.get(id)!, first, first + count - 1)).catch(() => null);
      if (t !== null && t.mipmaps.length >= count) decoded.set(id, t);
      else t?.dispose();
    }),
  );
  try {
    return made(input, decoded, w, h, count, textures.length);
  } finally {
    for (const t of decoded.values()) t.dispose();
  }
}

/** The array from the decoded files (one format, the first decoded's) and constant blocks for every other layer. */
function made(input: VoxelMapArrayInput, decoded: ReadonlyMap<string, DecodedLevels>, w: number, h: number, count: number, textures: number): VoxelMapArray | null {
  const first = decoded.values().next().value;
  if (first === undefined) return null;
  const format = first.format;
  const same = new Map([...decoded].filter(([, t]) => t.format === format));
  const solid = SOLID.get(format);
  const layers = input.set.layers;
  const constant = (id: string): Uint8Array | null => {
    const fill = parseFillLayer(id);
    return solid === undefined ? null : solid(fill ?? bytesOf(PENDING[input.map]));
  };
  if (solid === undefined && layers.some((id) => !same.has(id))) return null;
  const mipmaps: { data: Uint8Array; width: number; height: number }[] = [];
  for (let k = 0; k < count; k++) {
    const lw = Math.max(1, w >>> k);
    const lh = Math.max(1, h >>> k);
    const size = first.mipmaps[k]!.data.byteLength;
    const data = new Uint8Array(size * layers.length);
    layers.forEach((id, i) => {
      const t = same.get(id);
      const m = t?.mipmaps[k];
      if (m !== undefined && m.data.byteLength === size) data.set(new Uint8Array(m.data.buffer, m.data.byteOffset, m.data.byteLength), i * size);
      else data.set(solidLevel(constant(id)!, format, lw, lh).subarray(0, size), i * size);
    });
    mipmaps.push({ data, width: lw, height: lh });
  }
  const texture = new THREE.CompressedArrayTexture(mipmaps as unknown as THREE.CompressedTexture['mipmaps'], w, h, layers.length, format as THREE.CompressedPixelFormat, first.type as THREE.TextureDataType);
  texture.colorSpace = input.set.mode === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.minFilter = count > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  const pending = textures - decoded.size;
  return { texture, pending, mismatched: decoded.size - same.size };
}

/** A host's voxel map arrays: each map's array from its layers' files (`file`), at the density asked. */
export function voxelMapTextures(file: (map: VoxelTextureMap, texture: string) => Promise<StreamSource | null>, decode?: VoxelMapArrayInput['decode']): (map: VoxelTextureMap, set: TextureSlotSet, texelsPerMetre: number) => Promise<THREE.Texture | null> {
  return async (map, set, texelsPerMetre) => (await assembleVoxelMapArray({ map, set, texelsPerMetre, file: (t) => file(map, t), ...(decode !== undefined ? { decode } : {}) }))?.texture ?? null;
}
