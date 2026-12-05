/**
 * A voxel map's texture array made on the page from the build's per-material
 * map files: a layer a texture of the map's slot list, each read from its own
 * KTX2 (as stored: the engine never encodes one), transcoded on its own, and its levels
 * laid side by side into one compressed array texture.
 *
 * Every host draws voxel sets through this one helper (Play reads the files
 * through the catalog's mip parts, the editor's views through the backend's
 * map route), so the arrays are the same everywhere and nothing joins files
 * on a server.
 *
 * One size a map: until the slot pool lays each set in a slot of its own,
 * the files of a map share one array, so they share one size (the manual's
 * one-size rule). The array takes the size most of its files have
 * (`voxelMapSize`, the rule the backend's Problems name by), kept at the level the texel density keeps, so only the parts
 * holding the levels kept are read. Every layer of the array is resident
 * (the slot pool that streams layers by distance replaces this).
 *
 * A layer that cannot be drawn is flat: it draws a neutral constant (the
 * map's absent value, white with a mid height for the albedo: the
 * material's flat colour), and is listed with why (no file, a file of
 * another size, one that does not read or transcode, or transcodes to
 * another GPU format than the rest), for the page's diagnostics and
 * Problems. A constant layer of the slot list (`#rrggbbaa`) is one solid
 * block repeated. A GPU format with no solid block known here cannot hold a
 * constant layer: the map is then not made and its surfaces draw their flat
 * colours.
 */
import * as THREE from 'three';
import { buildKtx2Subset, FLAT_NORMAL_TEXEL, ktx2HasAlpha, parseFillLayer, readKtx2Layout, voxelArrayTopLevel, voxelMapSize, VOXEL_ORM_ABSENT, type Ktx2Layout, type Ktx2Range, type TextureSlotSet, type VoxelTextureMap } from '@thirdlight/project-model';

import { decodeKtx2 } from './ktx2';
import { VOXEL_LAYER_NO_HEIGHT } from './voxel-surface-sets';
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

/** Why a layer draws flat. */
export type VoxelFlatReason = 'missing' | 'size' | 'unreadable' | 'format';

/** A texture whose layer draws flat, and why. */
export interface VoxelFlatLayer {
  readonly texture: string;
  readonly reason: VoxelFlatReason;
}

/** The array made, and the layers drawn as their constant (a file missing, of another size, unreadable, or of another format). */
export interface VoxelMapArray {
  readonly texture: THREE.CompressedArrayTexture;
  readonly flat: readonly VoxelFlatLayer[];
  /** An albedo map's drawn textures whose file holds no alpha, so no height (their layers read mid height). */
  readonly noHeight: readonly string[];
}

/** The plain words of a reason (Problems lines). */
export const VOXEL_FLAT_WORDS: Readonly<Record<VoxelFlatReason, string>> = {
  missing: 'its file is not in the build',
  size: 'its size is not the size of the map\'s other textures (one size a map)',
  unreadable: 'its file does not read or transcode',
  format: 'it transcodes to another GPU format than the map\'s other textures',
};

/**
 * The reasons a Play's Problems already name before the page draws: a texture the build left out (the backend's voxel
 * set check or the start's `voxel_map_flat`) and one of another size (the set check, by the same one-size rule).
 */
const VOXEL_FLAT_NAMED_BY_BACKEND: readonly VoxelFlatReason[] = ['missing', 'size'];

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

/**
 * The array of a map's slot list from its layers' files (null: no layer has a file, or a constant layer is needed
 * in a GPU format with no solid block here: the surfaces draw their flat colours).
 */
export async function assembleVoxelMapArray(input: VoxelMapArrayInput): Promise<VoxelMapArray | null> {
  const decode = input.decode ?? (decodeKtx2 as unknown as (b: Uint8Array) => Promise<DecodedLevels>);
  const textures = [...new Set(input.set.layers.filter((id) => parseFillLayer(id) === null))];
  const opened = new Map<string, OpenFile>();
  const flat = new Map<string, VoxelFlatReason>();
  await Promise.all(
    textures.map(async (id) => {
      const s = await input.file(id).catch(() => null);
      const f = s === null ? null : await openFile(s).catch(() => null);
      if (f !== null) opened.set(id, f);
      else flat.set(id, s === null ? 'missing' : 'unreadable');
    }),
  );
  if (opened.size === 0) return null;
  const [fw, fh] = voxelMapSize(textures.flatMap((id) => (opened.has(id) ? [[opened.get(id)!.layout.width, opened.get(id)!.layout.height || 1] as const] : [])))!;
  // The array's size: that size at the level the density keeps.
  const top = Math.min(Math.floor(Math.log2(Math.max(fw, fh))), Number.isFinite(input.texelsPerMetre) ? voxelArrayTopLevel(fw, input.texelsPerMetre) : 0);
  const w = Math.max(1, fw >>> top);
  const h = Math.max(1, fh >>> top);
  // Each file of that size starts at the level kept; the levels every one has from there.
  const firstOf = new Map<string, number>();
  for (const [id, f] of opened) {
    if (f.layout.width !== fw || (f.layout.height || 1) !== fh) flat.set(id, 'size');
    else if (top < f.layout.levels.length) firstOf.set(id, top);
    else flat.set(id, 'unreadable');
  }
  if (firstOf.size === 0) return null;
  const count = Math.min(...[...firstOf].map(([id, first]) => opened.get(id)!.layout.levels.length - first));
  const decoded = new Map<string, DecodedLevels>();
  await Promise.all(
    [...firstOf].map(async ([id, first]) => {
      const t = await decode(await subsetOf(opened.get(id)!, first, first + count - 1)).catch(() => null);
      if (t !== null && t.mipmaps.length >= count) decoded.set(id, t);
      else {
        t?.dispose();
        flat.set(id, 'unreadable');
      }
    }),
  );
  // An albedo whose file has no alpha holds no height: its layer reads mid height, not the opaque A's top.
  const noHeight = input.map !== 'albedo' ? [] : [...decoded.keys()].filter((id) => ktx2HasAlpha(opened.get(id)!.layout, opened.get(id)!.head) === false);
  try {
    const out = made(input, decoded, w, h, count, flat);
    return out === null ? null : { ...out, noHeight: noHeight.filter((id) => !flat.has(id)) };
  } finally {
    for (const t of decoded.values()) t.dispose();
  }
}

/** The array from the decoded files (one format, the first decoded's) and constant blocks for every other layer. */
function made(input: VoxelMapArrayInput, decoded: ReadonlyMap<string, DecodedLevels>, w: number, h: number, count: number, flat: Map<string, VoxelFlatReason>): Omit<VoxelMapArray, 'noHeight'> | null {
  const first = decoded.values().next().value;
  if (first === undefined) return null;
  const format = first.format;
  const same = new Map([...decoded].filter(([, t]) => t.format === format));
  for (const id of decoded.keys()) if (!same.has(id)) flat.set(id, 'format');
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
  return { texture, flat: [...flat].map(([texture, reason]) => ({ texture, reason })) };
}

/** The flat layers an array was made with (the looks count them in the page's diagnostics). */
export const VOXEL_FLAT_LAYERS_KEY = 'voxelFlatLayers';
/** An albedo array's textures with no height (their layers read mid height). */
export const VOXEL_NO_HEIGHT_KEY = 'voxelNoHeight';

/**
 * The material table's layers for a surface: each material's albedo layer whose texture holds no height marked with
 * {@link VOXEL_LAYER_NO_HEIGHT} (the shader reads mid height for it; the layer read is the same).
 */
export function voxelLayersWithHeights(layers: (material: number) => readonly [number, number, number] | null, albedoIds: readonly string[], albedo: THREE.Texture | undefined): (material: number) => readonly [number, number, number] | null {
  const none = new Set((albedo?.userData[VOXEL_NO_HEIGHT_KEY] as readonly string[] | undefined) ?? []);
  if (none.size === 0) return layers;
  const mark = (l: number): number => (l >= 0 && none.has(albedoIds[l] ?? '') ? l + VOXEL_LAYER_NO_HEIGHT : l);
  return (m) => {
    const l = layers(m);
    return l === null ? null : [mark(l[0]), mark(l[1]), mark(l[2])];
  };
}

/** The flat layers of a texture a host made with {@link voxelMapTextures} (none: every layer drawn). */
export function voxelFlatLayersOf(texture: THREE.Texture): readonly VoxelFlatLayer[] {
  return (texture.userData[VOXEL_FLAT_LAYERS_KEY] as readonly VoxelFlatLayer[] | undefined) ?? [];
}

/** The Problems line of a map's flat layers (null: none). */
export function voxelFlatLine(map: VoxelTextureMap, all: readonly VoxelFlatLayer[]): string | null {
  // A texture missing from the build (left out) or of another size is named by the backend's voxel set check already.
  const flat = all.filter((f) => !VOXEL_FLAT_NAMED_BY_BACKEND.includes(f.reason));
  if (flat.length === 0) return null;
  const named = flat.slice(0, 4).map((f) => `"${f.texture}" (${VOXEL_FLAT_WORDS[f.reason]})`).join(', ');
  return `${flat.length} voxel ${map} texture${flat.length === 1 ? '' : 's'} draw${flat.length === 1 ? 's' : ''} flat: ${named}${flat.length > 4 ? ', …' : ''}`;
}

/**
 * A host's voxel map arrays: each map's array from its layers' files (`file`), at the density asked. Its flat layers
 * ride on the texture (`voxelFlatLayersOf`) and go to `onFlat` (the host's Problems), once a map and list.
 */
export function voxelMapTextures(file: (map: VoxelTextureMap, texture: string) => Promise<StreamSource | null>, opts: { readonly decode?: VoxelMapArrayInput['decode']; readonly onFlat?: (map: VoxelTextureMap, flat: readonly VoxelFlatLayer[]) => void } = {}): (map: VoxelTextureMap, set: TextureSlotSet, texelsPerMetre: number) => Promise<THREE.Texture | null> {
  const told = new Set<string>();
  return async (map, set, texelsPerMetre) => {
    const made = await assembleVoxelMapArray({ map, set, texelsPerMetre, file: (t) => file(map, t), ...(opts.decode !== undefined ? { decode: opts.decode } : {}) });
    if (made === null) return null;
    made.texture.userData[VOXEL_FLAT_LAYERS_KEY] = made.flat;
    made.texture.userData[VOXEL_NO_HEIGHT_KEY] = made.noHeight;
    const key = `${map}\u0000${made.flat.map((f) => `${f.texture}:${f.reason}`).join('|')}`;
    if (made.flat.length > 0 && !told.has(key)) {
      told.add(key);
      opts.onFlat?.(map, made.flat);
    }
    return made.texture;
  };
}
