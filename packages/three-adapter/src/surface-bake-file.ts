/**
 * The saved result of the live lighting ("Bake lighting") as files.
 *
 * One saved file per scene, little-endian:
 *
 * - "TLSL", u32 version (`SURFACE_BAKE_VERSION`), u32 the file's length,
 *   u32 the header's length, the header (JSON, UTF-8), zero padding to 8;
 * - the cache's pages: `pages` × `SURFACE_PAGE_TEXELS`² RGBA half floats
 *   (the atlas as the light pass wrote it: irradiance in rgb, the lit mark
 *   and the sun's share in alpha);
 * - per probe tile in header order: its probes' validity (f32 each), then
 *   its packed GPU layout (`probe-pack.ts`: RGBA half floats), each padded
 *   to 8 bytes;
 * - per terrain in header order, its rings finest first: each a
 *   `TERRAIN_RING_TEXELS`² layer of RGBA half floats as the light pass
 *   wrote it (absent in files made before terrain was saved).
 *
 * The header names the cache level, the page count, each tile's key, chart
 * digest, level and atlas blocks (page, x, y, side), each probe tile's
 * key, box, resolution and whether it is a brick, the lights the bake
 * kept as they were (absent in files made before it was saved), and each
 * terrain's rings: its key, the finest ring's level and each ring's
 * centre (x, z).
 *
 * The bytes travel as 16-bit RGBA PNGs (texture assets, like probe files):
 * `SURFACE_BAKE_FILE_WIDTH` texels a row (8 bytes a texel, two bytes a
 * sample), at most `MAX_TEXTURE_EDGE` rows a file; the files' samples,
 * concatenated, are the saved file (its own length says where it ends).
 *
 * This module imports no three.js: the view's worker reads these files too
 * (`saved-light-worker.ts`).
 */
import { MAX_TEXTURE_EDGE } from '@thirdlight/project-model';

import { decodePng16, encodePng16 } from './png16';
import { packedProbeHalves } from './probe-pack-size';
import { SURFACE_PAGE_TEXELS, TERRAIN_RING_TEXELS, type AtlasBlock } from './surface-cache-atlas';
import type { CacheLight } from './surface-changes';

export const SURFACE_BAKE_VERSION = 1;
/** Texels a row of a saved lighting PNG. */
export const SURFACE_BAKE_FILE_WIDTH = 1024;
const MAGIC = [0x54, 0x4c, 0x53, 0x4c];
const ROW_BYTES = SURFACE_BAKE_FILE_WIDTH * 8;
/** Halves of one saved page. */
const PAGE_HALVES = SURFACE_PAGE_TEXELS * SURFACE_PAGE_TEXELS * 4;
/** Halves of one saved terrain ring. */
export const RING_HALVES = TERRAIN_RING_TEXELS * TERRAIN_RING_TEXELS * 4;

/** A cache tile as saved: its key, its charts' digest, its level, its blocks and its box (absent in older files). */
export interface SavedTileRecord {
  readonly key: string;
  readonly digest: string;
  readonly level: number;
  readonly blocks: readonly AtlasBlock[];
  readonly min?: readonly number[];
  readonly max?: readonly number[];
}

/** A probe tile as saved: a room's grid or a brick, in the probe lighting's GPU layout. */
export interface SavedProbeTile {
  readonly key: string;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly resolution: readonly [number, number, number];
  readonly brick: boolean;
  readonly validity: Float32Array;
  /** `PackedProbeTile.data`. */
  readonly data: Uint16Array;
}

/** A terrain's rings as saved: the finest one's level, each one's centre (x, z) and its texels (a layer each, finest first). */
export interface SavedRingsRecord {
  readonly terrain: string;
  readonly first: number;
  readonly centres: readonly (readonly [number, number])[];
  /** `centres.length` layers of `RING_HALVES`. */
  readonly texels: Uint16Array;
}

export interface SavedSurfaceLight {
  /** The cache level the tiles were lit at. */
  readonly level: number;
  readonly pages: number;
  /** `pages` pages of RGBA half floats. */
  readonly texels: Uint16Array;
  readonly tiles: readonly SavedTileRecord[];
  readonly probes: readonly SavedProbeTile[];
  /** The lights whose light it keeps (baked and mixed) as they were (absent: not known): a live start marks what changed since. */
  readonly lights?: readonly CacheLight[];
  /** The terrains' rings (absent: none saved). */
  readonly rings?: readonly SavedRingsRecord[];
}

interface Header {
  level: number;
  pages: number;
  /** Key, digest, level, blocks (page, x, y, side each) and the box (min then max; absent in older files). */
  tiles: [string, string, number, number[], number[]?][];
  probes: [string, number[], number[], number[], number][];
  lights?: CacheLight[];
  /** Terrain key, the finest ring's level, the rings' centres (x, z each). */
  rings?: [string, number, number[]][];
}

const pad8 = (n: number): number => (n + 7) & ~7;

/** The saved file's bytes. */
export function encodeSavedSurface(s: SavedSurfaceLight): Uint8Array {
  const header: Header = {
    level: s.level,
    pages: s.pages,
    tiles: s.tiles.map((t): Header['tiles'][number] => {
      const blocks = t.blocks.flatMap((b) => [b.page, b.x, b.y, b.side]);
      return t.min !== undefined && t.max !== undefined ? [t.key, t.digest, t.level, blocks, [...t.min, ...t.max]] : [t.key, t.digest, t.level, blocks];
    }),
    probes: s.probes.map((p) => [p.key, [...p.min], [...p.max], [...p.resolution], p.brick ? 1 : 0]),
    ...(s.lights !== undefined ? { lights: [...s.lights] } : {}),
    ...(s.rings !== undefined && s.rings.length > 0 ? { rings: s.rings.map((r): [string, number, number[]] => [r.terrain, r.first, r.centres.flat()]) } : {}),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const headAt = 16;
  let size = pad8(headAt + json.length);
  const texelsAt = size;
  size += s.pages * PAGE_HALVES * 2;
  const probeAt: [number, number][] = [];
  for (const p of s.probes) {
    const v = size;
    size = pad8(size + p.validity.length * 4);
    probeAt.push([v, size]);
    size = pad8(size + p.data.length * 2);
  }
  const ringAt: number[] = [];
  for (const r of s.rings ?? []) {
    ringAt.push(size);
    size = pad8(size + r.centres.length * RING_HALVES * 2);
  }
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint32(4, SURFACE_BAKE_VERSION, true);
  view.setUint32(8, size, true);
  view.setUint32(12, json.length, true);
  out.set(json, headAt);
  out.set(new Uint8Array(s.texels.buffer, s.texels.byteOffset, s.pages * PAGE_HALVES * 2), texelsAt);
  s.probes.forEach((p, i) => {
    const [v, d] = probeAt[i]!;
    out.set(new Uint8Array(p.validity.buffer, p.validity.byteOffset, p.validity.byteLength), v);
    out.set(new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength), d);
  });
  (s.rings ?? []).forEach((r, i) => out.set(new Uint8Array(r.texels.buffer, r.texels.byteOffset, r.centres.length * RING_HALVES * 2), ringAt[i]!));
  return out;
}

/** A probe tile as the file has it: where its arrays start in place of their numbers. */
export interface PlacedProbeTile extends Omit<SavedProbeTile, 'validity' | 'data'> {
  readonly validityAt: number;
  readonly dataAt: number;
}

/** A terrain's rings as the file has them: where their texels start. */
export interface PlacedRings extends Omit<SavedRingsRecord, 'texels'> {
  readonly texelsAt: number;
}

/** What the header says, and where in the file each array starts (bytes from its beginning). */
export interface SavedSurfaceLayout extends Omit<SavedSurfaceLight, 'texels' | 'probes' | 'rings'> {
  readonly texelsAt: number;
  readonly probes: readonly PlacedProbeTile[];
  readonly rings: readonly PlacedRings[];
}

type Refused = { readonly ok: false; readonly message: string };
/** A bake's files read, or why they cannot be. */
export type SavedSurfaceRead = { readonly ok: true; readonly saved: SavedSurfaceLight } | Refused;

const fail = (message: string): Refused => ({ ok: false, message: `the saved lighting file ${message} (bake the scene again)` });

/** A saved file's header read and checked against the file's length. */
export function savedSurfaceLayout(bytes: Uint8Array): { ok: true; layout: SavedSurfaceLayout } | Refused {
  if (bytes.length < 16 || MAGIC.some((m, i) => bytes[i] !== m)) return fail('is not one');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== SURFACE_BAKE_VERSION) return fail('is of another version');
  const size = view.getUint32(8, true);
  const jsonLength = view.getUint32(12, true);
  if (size > bytes.length || 16 + jsonLength > size) return fail('is cut short');
  let header: Header;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(16, 16 + jsonLength))) as Header;
  } catch {
    return fail('has no readable header');
  }
  if (!Number.isInteger(header.pages) || header.pages < 0 || !Array.isArray(header.tiles) || !Array.isArray(header.probes)) return fail('has a malformed header');
  let end = pad8(16 + jsonLength);
  /** Where the next array starts, of so many bytes (past the file's end: nowhere, and so all after it). */
  const place = (length: number): number => {
    const at = end;
    end = at + length <= size ? pad8(at + length) : Infinity;
    return at;
  };
  const texelsAt = place(header.pages * PAGE_HALVES * 2);
  const probes = header.probes.map(([key, min, max, resolution, brick]): PlacedProbeTile => {
    const validityAt = place(resolution[0]! * resolution[1]! * resolution[2]! * 4);
    const dataAt = place(packedProbeHalves(resolution) * 2);
    return { key, min: min as [number, number, number], max: max as [number, number, number], resolution: resolution as [number, number, number], brick: brick === 1, validityAt, dataAt };
  });
  const rings = (Array.isArray(header.rings) ? header.rings : []).map(([terrain, first, c]): PlacedRings => {
    const centres: [number, number][] = [];
    for (let i = 0; i + 1 < c.length; i += 2) centres.push([c[i]!, c[i + 1]!]);
    return { terrain, first, centres, texelsAt: place(centres.length * RING_HALVES * 2) };
  });
  if (end === Infinity) return fail('is cut short');
  const tiles = header.tiles.map(([key, digest, level, b, box]): SavedTileRecord => {
    const blocks: AtlasBlock[] = [];
    for (let i = 0; i + 3 < b.length; i += 4) blocks.push({ page: b[i]!, x: b[i + 1]!, y: b[i + 2]!, side: b[i + 3]! });
    return { key, digest, level, blocks, ...(Array.isArray(box) && box.length === 6 ? { min: box.slice(0, 3), max: box.slice(3) } : {}) };
  });
  return { ok: true, layout: { level: header.level, pages: header.pages, texelsAt, tiles, probes, rings, ...(Array.isArray(header.lights) ? { lights: header.lights } : {}) } };
}

/** A probe tile with its numbers, as they lie in the file (`file`: its bytes alone, from the first on). */
export function probeTileIn(file: ArrayBuffer, p: PlacedProbeTile): SavedProbeTile {
  const { key, min, max, resolution, brick } = p;
  return { key, min, max, resolution, brick, validity: new Float32Array(file, p.validityAt, resolution[0] * resolution[1] * resolution[2]), data: new Uint16Array(file, p.dataAt, packedProbeHalves(resolution)) };
}

/** The saved light in a file: its arrays are views of the file's bytes, `probes` its probe tiles with theirs. */
export function savedSurfaceIn(file: ArrayBuffer, { level, pages, texelsAt, tiles, rings, lights }: Omit<SavedSurfaceLayout, 'probes'>, probes: readonly SavedProbeTile[]): SavedSurfaceLight {
  return {
    level,
    pages,
    texels: new Uint16Array(file, texelsAt, pages * PAGE_HALVES),
    tiles,
    probes,
    ...(lights !== undefined ? { lights } : {}),
    ...(rings.length > 0 ? { rings: rings.map(({ terrain, first, centres, texelsAt: at }) => ({ terrain, first, centres, texels: new Uint16Array(file, at, centres.length * RING_HALVES) })) } : {}),
  };
}

/** A saved file read back (`file`: its bytes alone). */
export function decodeSavedSurface(file: ArrayBuffer): SavedSurfaceRead {
  const r = savedSurfaceLayout(new Uint8Array(file));
  return r.ok ? { ok: true, saved: savedSurfaceIn(file, r.layout, r.layout.probes.map((p) => probeTileIn(file, p))) } : r;
}

/** The saved file as 16-bit RGBA PNGs (each at most `MAX_TEXTURE_EDGE` rows). */
export async function savedSurfaceFiles(bytes: Uint8Array): Promise<Uint8Array[]> {
  const rows = Math.max(1, Math.ceil(bytes.length / ROW_BYTES));
  const out: Uint8Array[] = [];
  for (let r0 = 0; r0 < rows; r0 += MAX_TEXTURE_EDGE) {
    const h = Math.min(MAX_TEXTURE_EDGE, rows - r0);
    const part = new Uint8Array(h * ROW_BYTES);
    part.set(bytes.subarray(r0 * ROW_BYTES, Math.min(bytes.length, (r0 + h) * ROW_BYTES)));
    const samples = new Uint16Array(part.length / 2);
    for (let i = 0; i < samples.length; i += 1) samples[i] = part[i * 2]! | (part[i * 2 + 1]! << 8);
    out.push(await encodePng16(SURFACE_BAKE_FILE_WIDTH, h, samples));
  }
  return out;
}

/** The saved file's bytes from its PNGs, in order. */
export async function savedSurfaceBytes(files: readonly Uint8Array[]): Promise<{ ok: true; file: ArrayBuffer } | Refused> {
  const parts: Uint16Array<ArrayBuffer>[] = [];
  for (const f of files) {
    const d = await decodePng16(f);
    if (!d.ok) return fail(`could not be read: ${d.message}`);
    if (d.width !== SURFACE_BAKE_FILE_WIDTH) return fail('has rows of another width');
    parts.push(d.samples);
  }
  if (parts.length === 1) return { ok: true, file: parts[0]!.buffer };
  const all = new Uint16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return { ok: true, file: all.buffer };
}

/** The saved light from its PNGs, in order. */
export async function savedSurfaceFromFiles(files: readonly Uint8Array[]): Promise<SavedSurfaceRead> {
  const r = await savedSurfaceBytes(files);
  return r.ok ? decodeSavedSurface(r.file) : r;
}
