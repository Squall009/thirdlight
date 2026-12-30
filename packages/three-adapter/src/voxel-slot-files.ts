/**
 * A voxel material's map file (one KTX2 a texture, as stored: the engine
 * never encodes one) read for a slot of the material pool: its head opened,
 * its shape checked against the slot, and its levels decoded a part at a
 * time, smallest first, so a slot sharpens as its larger levels arrive.
 *
 * A file is laid in a slot of `edge` texels at the slot level of its own
 * size: a file the slot's size starts at level 0, a larger one gives the
 * slot its levels from the slot's size down (its finer parts are never
 * read), a smaller one starts at a coarser level of the slot and reads
 * finer than its own level 0 nowhere (the slot's detail limit stops there).
 * Of what the slot takes, only the levels asked for are read ({@link SlotLevels}).
 * A file that is not square, not a power of two a side, or whose chain does
 * not reach a level a block wide, takes no slot.
 */
import * as THREE from 'three';
import { giveBack } from '@thirdlight/shared';
import { buildKtx2Subset, ktx2HasAlpha, readKtx2Layout, type Ktx2Layout, type Ktx2Range } from '@thirdlight/project-model';

import type { TexelBlock } from './region-texture';
import type { MipPartRef, StreamSource } from './texture-streaming';

/** A decoded texture as the transcoder hands it: its levels' GPU data, largest first. */
export interface DecodedLevels {
  readonly mipmaps: readonly { readonly data: ArrayBufferView; readonly width: number; readonly height: number }[];
  readonly format: number;
  readonly type: number;
  dispose(): void;
}

/** A layer's file opened: its head read, its layout known. */
export interface OpenFile {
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

/** The levels of a slot a load brings: from `finest` on, up to the one it holds already. */
export interface SlotLevels {
  readonly finest: number;
  readonly held: number;
}

/** A slot filled with all it takes. */
export const ALL_LEVELS: SlotLevels = Object.freeze({ finest: 0, held: Infinity });

/**
 * `source` with every part that holds some of the `levels` a slot of `edge` texels takes being read from now on, all of
 * them at once. Read one after the other each part waits for the page to be between two of its frames, and so does its
 * decoding: worth it only where someone sees the slot sharpen. (Each is handed out once: asked for again, it is read again.)
 */
export function readAtOnce(source: StreamSource, edge: number, levels: SlotLevels = ALL_LEVELS): StreamSource {
  // A whole chain ends in a level of one texel: a level's number says how large it is.
  const last = Math.max(0, ...source.parts.flatMap((p) => p.levels));
  const taken = (l: number): boolean => {
    const slot = Math.log2(edge) - (last - l);
    return slot >= levels.finest && slot < levels.held;
  };
  const reads = source.parts.map((p, i) => (i === 0 || p.levels.some(taken) ? source.read(i) : null));
  // One nobody waits for any more (its slot went to another texture) fails unheard.
  for (const r of reads) r?.catch(() => undefined);
  const read = (i: number): Promise<Uint8Array> => {
    const r = reads[i] ?? null;
    reads[i] = null;
    return r ?? source.read(i);
  };
  return { parts: source.parts, own: source.own === true, read };
}

/** A file's head read and its layout parsed (null: no parts, or not a KTX2). */
export async function openFile(source: StreamSource): Promise<OpenFile | null> {
  const last = source.parts[source.parts.length - 1];
  if (last === undefined) return null;
  const head = await source.read(0);
  const r = readKtx2Layout(head, last.offset + last.byteLength);
  return r.ok ? { source, layout: r.layout, head } : null;
}

/** Levels `first..last` of a file as one KTX2, reading only the parts that hold them. */
export async function subsetOf(f: OpenFile, first: number, last: number): Promise<Uint8Array> {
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
  const subset = buildKtx2Subset(f.layout, first, last, at);
  // (The head stays: the file's other levels are found by it, and may lie in it.)
  if (f.source.own === true) for (const [i, bytes] of read) if (i > 0) giveBack(bytes);
  return subset;
}

/** The formats a KTX2 is transcoded to, by the bytes of a block. */
const BLOCKS_OF_8: readonly number[] = [THREE.RGB_S3TC_DXT1_Format, THREE.RGBA_S3TC_DXT1_Format, THREE.RGB_ETC2_Format];
const BLOCKS_OF_16: readonly number[] = [THREE.RGBA_BPTC_Format, THREE.RGBA_S3TC_DXT5_Format, THREE.RGBA_ASTC_4x4_Format, THREE.RGBA_ETC2_EAC_Format];

/** A GPU format's unit: a 4×4 block (its bytes), or one texel of an uncompressed RGBA (null: a format not known here). */
export function formatBlock(format: number): TexelBlock | null {
  if (format === (THREE.RGBAFormat as number)) return { width: 1, height: 1, bytes: 4 };
  if (BLOCKS_OF_8.includes(format)) return { width: 4, height: 4, bytes: 8 };
  return BLOCKS_OF_16.includes(format) ? { width: 4, height: 4, bytes: 16 } : null;
}

/**
 * What a host answers for a texture's map file it will never have (the build does not list it: Play left it out, or the
 * backend refuses it as a voxel map): the texture draws flat, settled at once and never asked again.
 */
export const MAP_FILE_UNLISTED = 'unlisted';

/** A texture's map file as a host hands it: the file, null (not there yet: asked again after a back-off), or {@link MAP_FILE_UNLISTED}. */
export type VoxelMapFile = StreamSource | null | typeof MAP_FILE_UNLISTED;

/** Why a file takes no slot. */
export type SlotFileRefusal = 'missing' | 'unreadable' | 'shape' | 'format';

/** The plain words of a refusal (Problems lines). */
export const SLOT_FILE_WORDS: Readonly<Record<SlotFileRefusal, string>> = {
  missing: 'no file is listed for it (it draws flat)',
  unreadable: 'its file does not read or transcode',
  shape: 'it is not square with a power-of-two side and a whole mip chain',
  format: 'it transcodes to another GPU format than the map\'s other textures',
};

/** How a file is laid in a slot. */
export interface SlotFilePlan {
  /** The slot level of the file's level 0 (negative: the file is larger; its levels before `-offset` are never read). */
  readonly offset: number;
  /** The file's levels asked for, read and decoded a group after the other, smallest first (each group's levels largest first): one a part, or one of them all. */
  readonly groups: readonly (readonly number[])[];
  /** The finest slot level the file fills (the slot's detail limit once all it takes is written). */
  readonly finest: number;
  /** An albedo whose file holds no alpha: no height (its reads take mid height). */
  readonly noHeight: boolean;
}

const isPow2 = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

/** A file's edge as a slot takes it (texels; null: not square with a power-of-two side and a whole chain: it takes no slot). */
export function slotFileEdge(layout: Ktx2Layout): number | null {
  const w = layout.width;
  const h = layout.height || 1;
  return w === h && isPow2(w) && layout.levels.length === Math.round(Math.log2(w)) + 1 ? w : null;
}

/** A file's plan for the `levels` of a slot of `edge` texels (a power of two), a part at a time or `atOnce`, or why it takes none. */
export function slotFilePlan(f: OpenFile, edge: number, albedo: boolean, atOnce = false, levels: SlotLevels = ALL_LEVELS): SlotFilePlan | 'shape' {
  const w = slotFileEdge(f.layout);
  if (w === null) return 'shape';
  const offset = Math.round(Math.log2(edge / w));
  const first = Math.max(0, -offset);
  // The parts as stored hold the levels (the head the tail together, then one a level); a whole file is one part.
  const groups: number[][] = [];
  for (const p of f.source.parts) {
    const kept = p.levels.filter((l) => l >= first && l + offset >= levels.finest && l + offset < levels.held).sort((a, b) => a - b);
    if (kept.length > 0) groups.push(kept);
  }
  groups.sort((a, b) => b[0]! - a[0]!);
  if (atOnce && groups.length > 1) groups.splice(0, groups.length, groups.flat().sort((a, b) => a - b));
  return { offset, groups, finest: first + offset, noHeight: albedo && ktx2HasAlpha(f.layout, f.head) === false };
}
