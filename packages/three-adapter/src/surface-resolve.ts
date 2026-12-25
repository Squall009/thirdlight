/**
 * Where a traced hit's light is, on the GPU: the surface cache's addressing
 * (`SurfaceScene.resolve`, `SurfaceCache.texelOf`) packed into one word
 * table the resolve pass (`surface-resolve-wgsl.ts`) reads beside the
 * tracer's hits, so probe and reflection rays find their texel without a
 * read-back. `resolveHitCpu` walks the same words the same way (the
 * reference the GPU pass is held to, and what a caller without a device
 * resolves with).
 *
 * A resolved texel is two words: the first `RESOLVE_PAGE << 30 | page`, or
 * `RESOLVE_RING << 30 | terrain << 3 | ring` (terrain: its index in
 * the table's terrains), or 0 (a miss, an unfinished ray, not resident);
 * the second `x | y << 16`.
 *
 * Table layout (word offsets):
 *
 * - header (`RESOLVE_HEADER_WORDS`): 0 layers, 1 their records, 2 terrains,
 *   3 their records, 4 architecture objects, 5 their records, 6 boxes in
 *   all, 7 each box's object, 8 each box's unit-box → world map (12), 9
 *   triangles in all, 10 each triangle's object, 11 their corners (9), 12
 *   model pieces, 13 their records;
 * - a chart (`CHART_WORDS`): 0 page, 1 the interior's corner x | y << 16, 2
 *   texels w | h << 16 (an area chart's interior), or w | h << 12 | 1 << 31
 *   (surfels: its rectangle), 3–4 the area's metres (f32);
 * - a layer (`LAYER_R_WORDS`): 0–2 its cells' min, 3–5 cells per axis, 6–8
 *   cell size (f32), 9–10 the first chunk column (x, z), 11–12 columns per
 *   axis, 13 the column table (a word per column: its tile, 0 none); a
 *   block tile: 0 face keys, 1 their pairs (key, chart << 16 | u | v << 8),
 *   2 its charts;
 * - a terrain (`TERRAIN_R_WORDS`): 0 cells along x, 1–2 the first cell (x,
 *   z), 3 spacing, 4–6 and 7–9 the local → world map's x and z rows (x, z
 *   and the offset), 10 rings, 11 its cache rings' terrain (the index its
 *   texels' words carry: a terrain traced in several rings has a record per
 *   ring, all naming the same one), then per ring its centre (x, z), half
 *   side and texel (m);
 * - an architecture object (`ARCH_R_WORDS`): 0 its first box, 1 boxes, 2
 *   first triangle, 3 triangles, 4 each piece's component (i32, −1: none),
 *   5 its components (`COMP_WORDS`: origin, u and v axes, u0, v0, nu, nv,
 *   first chart), 6 its charts (0: not resident);
 * - a model piece (`MODEL_R_WORDS`): 0 its chart (0: not resident), 1–3 the
 *   field's min, 4–6 its size (m), 7–15 world normal → root (row-major),
 *   16 the surfel cell (m), 17 the surfel hash, 18 its capacity (a power of
 *   two), 19 positions, 20 UV1 (0: none), 21–25 its chart; a hash slot
 *   (`HASH_WORDS`): cell x, y, z (i32), facing | surfel << 3 (`EMPTY_SLOT`: empty).
 *
 * Pure (no three.js, no device).
 */
import { grownCapacity } from '@thirdlight/shared';
import { DISTANCE_BRICK_CELLS, surfelFacing, type SurfelSet } from '@thirdlight/project-model';

import { BlockTable, PageWords, RecordBlock, SharedBlocks, type PackedTable, type WordSink } from './block-table';
import { FACE_PLANE_AXES, SURFACE_CHART_BORDER, SURFACE_CHART_METRES, areaTexels, surfelLevelFor } from './surface-cache-atlas';
import type { SurfaceCache, SurfaceTexel } from './surface-cache';
import type { ModelTile, SurfaceScene } from './surface-cache-scene';
import { WorkInHand, type Steps } from './steps';
import { HIT_WORDS, TRACE_ARCH, TRACE_BLOCKS, TRACE_BRICKS, TRACE_TERRAIN } from './tracer-scene';
import { invertAffine } from './tracer-words';

export const RESOLVE_HEADER_WORDS = 16;
export const CHART_WORDS = 5;
export const LAYER_R_WORDS = 14;
export const TERRAIN_R_WORDS = 12 + 4 * 8;
export const ARCH_R_WORDS = 7;
export const COMP_WORDS = 14;
/** Where a model piece's record holds its chart. */
const MODEL_CHART_AT = 21;
export const MODEL_R_WORDS = MODEL_CHART_AT + CHART_WORDS;
export const HASH_WORDS = 4;
export const EMPTY_SLOT = 0xffffffff;
export const RESOLVE_PAGE = 1;
export const RESOLVE_RING = 2;
/** Words per resolved texel. */
export const TEXEL_WORDS = 2;
const SURFELS_FLAG = 0x80000000;
/** Words the table, and model pieces its records, have room for at first. */
const FIRST_WORDS = 16384;
const FIRST_MODELS = 256;

/** A surfel cell's slot in a hash of `cap` slots (the WGSL pass hashes alike, in u32). */
export function surfelHash(x: number, y: number, z: number, facing: number, cap: number): number {
  const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(facing, 0x9e3779b1)) >>> 0;
  return h & (cap - 1);
}

type Resident = NonNullable<ReturnType<SurfaceCache['residentOf']>>;

/** A resident tile's one chart, as its record holds it. */
function putChart(u: Uint32Array, f: Float32Array, at: number, { level, blocks, packing, charts }: Resident): void {
  const c = charts[0]!;
  const place = packing.places[0]!;
  const b = blocks[place.block]!;
  u[at] = b.page;
  if (c.kind === 'area') {
    u[at + 1] = (b.x + place.x + SURFACE_CHART_BORDER) | ((b.y + place.y + SURFACE_CHART_BORDER) << 16);
    u[at + 2] = areaTexels(c.w, level) | (areaTexels(c.h, level) << 16);
    f[at + 3] = c.w;
    f[at + 4] = c.h;
  } else {
    u[at + 1] = (b.x + place.x) | ((b.y + place.y) << 16);
    u[at + 2] = (place.w | (place.h << 12) | SURFELS_FLAG) >>> 0;
  }
}

/** A set's surfels of one level as the table holds them: `words`' parts by where each starts in it. */
interface PackedSurfels {
  readonly set: SurfelSet;
  /** How many of the set's are of the level. */
  readonly n: number;
  readonly cell: number;
  /** The hash's slots; it starts the words. */
  readonly cap: number;
  readonly pos: number;
  /** Where the UV1 starts (0: none). */
  readonly uv: number;
  readonly length: number;
}

/** Each set's packed surfels by level × 2 + UV1: the key its words are kept by. */
const packedSurfels = new WeakMap<SurfelSet, Map<number, PackedSurfels>>();

/** A set's surfels of level `k`: hashed by cell and facing, their positions and (`uv1`) their UV1. */
function surfelsOf(s: SurfelSet, k: number, uv1: boolean): PackedSurfels {
  let byLevel = packedSurfels.get(s);
  if (byLevel === undefined) packedSurfels.set(s, (byLevel = new Map()));
  const key = k * 2 + (uv1 ? 1 : 0);
  const had = byLevel.get(key);
  if (had !== undefined) return had;
  const cell = s.spacing * 2 ** k;
  const n = s.levels[k] ?? 0;
  const cap = grownCapacity(1, n * 2);
  const pos = cap * HASH_WORDS;
  const uv = uv1 && s.uv1 !== null ? pos + n * 3 : 0;
  const made: PackedSurfels = { set: s, n, cell, cap, pos, uv, length: pos + n * 3 + (uv > 0 ? n * 2 : 0) };
  byLevel.set(key, made);
  return made;
}

/** Surfels, and slots of their hash, handled in one step: a model has thousands, a large one tens of thousands. */
const HASH_STEP = 1024;
const SLOT_STEP = 8192;

/** Their words for a table that does not hold them yet, made in steps. */
function* surfelWordSteps(p: PackedSurfels): Steps<Uint32Array> {
  const { set, n, cap } = p;
  const { positions } = set;
  yield;
  const u = new Uint32Array(p.length);
  for (let i = 0; i < cap; i += SLOT_STEP) {
    emptySlots(u, i, Math.min(cap, i + SLOT_STEP));
    yield;
  }
  for (let i = 0; i < n; i += HASH_STEP) {
    putSurfels(u, p, i, Math.min(n, i + HASH_STEP));
    yield;
  }
  const f = new Float32Array(u.buffer);
  f.set(positions.subarray(0, n * 3), p.pos);
  if (p.uv > 0) f.set(set.uv1!.subarray(0, n * 2), p.uv);
  return u;
}

function emptySlots(u: Uint32Array, from: number, to: number): void {
  for (let i = from; i < to; i += 1) u[i * HASH_WORDS + 3] = EMPTY_SLOT;
}

/** Surfels [from, to) into the hash. */
function putSurfels(u: Uint32Array, { set, cell, cap }: PackedSurfels, from: number, to: number): void {
  const { positions, normals } = set;
  const normal = [0, 0, 0];
  for (let i = from; i < to; i += 1) {
    const x = Math.floor(positions[i * 3]! / cell);
    const y = Math.floor(positions[i * 3 + 1]! / cell);
    const z = Math.floor(positions[i * 3 + 2]! / cell);
    for (let a = 0; a < 3; a += 1) normal[a] = normals[i * 3 + a]!;
    const facing = surfelFacing(normal);
    // Open addressing; a later surfel of the same cell and facing takes the slot, as the CPU lookup's map does.
    for (let h = surfelHash(x, y, z, facing, cap); ; h = (h + 1) & (cap - 1)) {
      const sa = h * HASH_WORDS;
      const tag = u[sa + 3]!;
      if (tag === EMPTY_SLOT || ((tag & 7) === facing && u[sa] === x >>> 0 && u[sa + 1] === y >>> 0 && u[sa + 2] === z >>> 0)) {
        u[sa] = x;
        u[sa + 1] = y;
        u[sa + 2] = z;
        u[sa + 3] = facing | (i << 3);
        break;
      }
    }
  }
}

/** What a model piece's record was written for. */
interface HeldPiece {
  readonly tile: ModelTile;
  readonly resident: Resident;
  readonly surfels: PackedSurfels;
}

/**
 * The resolve table kept between packings: a piece's record is written when the piece or its light's place changed, a
 * set's surfels of a level once while a piece reads them.
 */
export class SurfaceResolveTable {
  private readonly table: BlockTable;
  private readonly surfels: SharedBlocks<PackedSurfels>;
  private readonly records: RecordBlock;
  private readonly front = new Uint32Array(RESOLVE_HEADER_WORDS);
  /** By the piece's index in the traced scene. */
  private readonly held: (HeldPiece | undefined)[] = [];
  /** By index: the last packing that found the piece resident. */
  private readonly seen: number[] = [];
  private packing = 0;
  /** The words being made of surfels the table does not hold yet. */
  private readonly making = new WorkInHand<PackedSurfels, Uint32Array>();
  /** Pieces the last packing had no time for: a hit on one finds no light until a later one wrote it. */
  waiting = 0;

  constructor(sink: WordSink, limit = Number.POSITIVE_INFINITY) {
    this.table = new BlockTable(sink, RESOLVE_HEADER_WORDS);
    this.table.limit = limit;
    this.surfels = new SharedBlocks(this.table);
    this.records = new RecordBlock(this.table, MODEL_R_WORDS, FIRST_MODELS);
  }

  /**
   * The table of `models` with what `cache` holds resident now (packed again when residency or the traced scene
   * changed); `indexOf`: a piece's index in the traced scene (what its hits name; undefined: it is not traced);
   * `more`: whether there is time to go on making the words of a set's surfels.
   */
  pack(models: readonly ModelTile[], cache: SurfaceCache, indexOf: (tile: ModelTile) => number | undefined, more: () => boolean = () => true): void {
    this.packing += 1;
    this.waiting = 0;
    const { held, seen, packing, making } = this;
    making.goOn(more);
    for (const tile of models) {
      const s = tile.set.surfels;
      if (tile.chart === null || s === null) continue;
      const resident = cache.residentOf(tile.key);
      if (resident === null) continue;
      const i = indexOf(tile);
      if (i === undefined) continue;
      seen[i] = packing;
      const was = held[i];
      if (was !== undefined && was.tile === tile && was.resident === resident) continue;
      const k = tile.chart.kind === 'surfels' ? surfelLevelFor(tile.chart, resident.level) : 0;
      // Placed copies of one model share its set: its surfels' hash, positions and UV1 are packed once per level.
      const surfels = surfelsOf(s, k, tile.chart.kind === 'area' && s.uv1 !== null);
      const there = this.surfels.has(surfels);
      const words = there ? null : making.take(surfels, () => surfelWordSteps(surfels), more);
      if (!there && words === null) {
        this.waiting += 1;
        this.clear(i);
      } else this.put(i, tile, resident, surfels, words);
    }
    making.dropMade();
    for (let i = 0; i < held.length; i += 1) if (held[i] !== undefined && seen[i] !== packing) this.clear(i);
    this.records.flush();
    this.putFront();
  }

  /** A model piece's record: the field's box, the normal map, its chart, and the surfels of the level the cache holds it at (`words`: theirs, where the table does not hold them yet). */
  private put(i: number, tile: ModelTile, resident: Resident, surfels: PackedSurfels, words: Uint32Array | null): void {
    const was = this.held[i];
    if (this.records.reserve(i + 1)) this.chartsMoved();
    const first = i < this.records.capacity ? this.surfels.use(surfels, surfels.length, () => words!) : -1;
    if (first < 0) {
      this.clear(i);
      return;
    }
    if (was !== undefined) this.surfels.drop(was.surfels);
    this.held[i] = { tile, resident, surfels };
    const { u, f } = this.records;
    const at = i * MODEL_R_WORDS;
    u[at] = this.chartAt(i);
    const size = tile.set.voxel * DISTANCE_BRICK_CELLS;
    for (let k = 0; k < 3; k += 1) {
      f[at + 1 + k] = tile.set.min[k]!;
      f[at + 4 + k] = tile.set.dims[k]! * size;
    }
    // localNormal's map: the root → world map's linear part, transposed.
    const m = invertAffine(tile.worldToLocal);
    for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) f[at + 7 + r * 3 + c] = m[c * 4 + r]!;
    f[at + 16] = surfels.cell;
    u[at + 17] = first;
    u[at + 18] = surfels.cap;
    u[at + 19] = first + surfels.pos;
    u[at + 20] = surfels.uv === 0 ? 0 : first + surfels.uv;
    putChart(u, f, at + MODEL_CHART_AT, resident);
    this.records.touch(i);
  }

  private chartAt(i: number): number {
    return this.records.at + i * MODEL_R_WORDS + MODEL_CHART_AT;
  }

  /** The records lie elsewhere now, and the charts in them. */
  private chartsMoved(): void {
    this.held.forEach((h, i) => {
      if (h !== undefined) this.records.u[i * MODEL_R_WORDS] = this.chartAt(i);
    });
  }

  /** A piece without light: its hits find none. */
  private clear(i: number): void {
    const was = this.held[i];
    if (was === undefined) return;
    this.surfels.drop(was.surfels);
    this.held[i] = undefined;
    this.records.u[i * MODEL_R_WORDS] = 0;
    this.records.touch(i);
  }

  /** The header, where it changed. Block layers, terrains and architecture are fed by no scene kind any more: their counts stay in it, so the format and its readers are unchanged. */
  private putFront(): void {
    const { front, records } = this;
    const at = Math.max(0, records.at);
    if (front[12] === records.capacity && front[13] === at) return;
    front[12] = records.capacity;
    front[13] = at;
    this.table.write(0, front);
  }
}

/** The table of `scene` packed once, for who keeps none ({@link SurfaceResolveTable}); `indexOf`: what a hit names each piece by (absent: their order). */
export function packResolveTable(scene: SurfaceScene, cache: SurfaceCache, indexOf?: (tile: ModelTile) => number | undefined): PackedTable {
  const words = new PageWords(FIRST_WORDS);
  const { models } = scene.resolveView();
  const order = new Map(models.map((m, i) => [m, i]));
  new SurfaceResolveTable(words).pack(models, cache, indexOf ?? ((tile) => order.get(tile)));
  return words.take();
}

/** A texel as the resolve pass writes it (two words; [0, 0]: none). */
export function texelWords(t: SurfaceTexel | null): [number, number] {
  if (t === null) return [0, 0];
  return [((RESOLVE_PAGE << 30) | t.page) >>> 0, (t.x | (t.y << 16)) >>> 0];
}

/** An area chart's texel at (u, v) metres, or a surfel chart's texel `index` (two words; [0, 0]: none). */
function chartTexel(u: Uint32Array, f: Float32Array, at: number, uu: number, vv: number, index: number): [number, number] {
  const page = u[at]!;
  const x0 = u[at + 1]! & 0xffff;
  const y0 = u[at + 1]! >>> 16;
  const dims = u[at + 2]!;
  let x: number;
  let y: number;
  if ((dims & SURFELS_FLAG) !== 0) {
    const pw = dims & 0xfff;
    const ph = (dims >>> 12) & 0xfff;
    if (index < 0 || index >= pw * ph) return [0, 0];
    x = x0 + (index % pw);
    y = y0 + Math.floor(index / pw);
  } else {
    if (index >= 0) return [0, 0];
    const iw = dims & 0xffff;
    const ih = dims >>> 16;
    x = x0 + Math.min(iw - 1, Math.max(0, Math.floor((uu / f[at + 3]!) * iw)));
    y = y0 + Math.min(ih - 1, Math.max(0, Math.floor((vv / f[at + 4]!) * ih)));
  }
  return [((RESOLVE_PAGE << 30) | page) >>> 0, (x | (y << 16)) >>> 0];
}

const NONE: [number, number] = [0, 0];

/** The texel hit `i` of `hits` (`HIT_WORDS` each, as the tracer writes them) keeps its light in, as the resolve pass finds it. */
export function resolveHitCpu(table: Uint32Array, hits: Uint32Array, i: number): [number, number] {
  const u = table;
  const f = new Float32Array(u.buffer, u.byteOffset, u.length);
  const hf = new Float32Array(hits.buffer, hits.byteOffset, hits.length);
  const h = i * HIT_WORDS;
  const kind = hits[h + 4]! & 255;
  const face = (hits[h + 4]! >>> 8) & 255;
  const obj = hits[h + 5]!;
  const a0 = hits[h + 6]!;
  const a1 = hits[h + 7]!;
  const fu = (a1 & 0xffff) / 65535;
  const fv = (a1 >>> 16) / 65535;
  const i32 = (v: number): number => v | 0;
  if (kind === TRACE_BLOCKS) {
    if (obj >= u[0]!) return NONE;
    const at = u[1]! + obj * LAYER_R_WORDS;
    const min = [i32(u[at]!), i32(u[at + 1]!), i32(u[at + 2]!)];
    const dx = u[at + 3]!;
    const dz = u[at + 5]!;
    const cell = [(a0 % dx) + min[0]!, Math.floor(a0 / (dx * dz)) + min[1]!, (Math.floor(a0 / dx) % dz) + min[2]!];
    const cx = Math.floor(cell[0]! / 16);
    const cz = Math.floor(cell[2]! / 16);
    const col = [cx - i32(u[at + 9]!), cz - i32(u[at + 10]!)];
    if (col[0]! < 0 || col[1]! < 0 || col[0]! >= u[at + 11]! || col[1]! >= u[at + 12]!) return NONE;
    const rec = u[u[at + 13]! + col[1]! * u[at + 11]! + col[0]!]!;
    if (rec === 0) return NONE;
    // `blockFaceKey`: the cell's index in its chunk column (from the grid's lowest row) × 6 + the face.
    const key = (((cell[1]! - min[1]!) * 16 + (cell[2]! - cz * 16)) * 16 + (cell[0]! - cx * 16)) * 6 + face;
    let lo = 0;
    let hi = u[rec]! - 1;
    const keys = u[rec + 1]!;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const k = u[keys + mid * 2]!;
      if (k === key) {
        const e = u[keys + mid * 2 + 1]!;
        const [pu, pv] = FACE_PLANE_AXES[face >> 1]!;
        const uu = ((e & 255) + fu) * f[at + 6 + pu]!;
        const vv = (((e >>> 8) & 255) + fv) * f[at + 6 + pv]!;
        return chartTexel(u, f, u[rec + 2]! + (e >>> 16) * CHART_WORDS, uu, vv, -1);
      }
      if (k < key) lo = mid + 1;
      else hi = mid - 1;
    }
    return NONE;
  }
  if (kind === TRACE_TERRAIN) {
    if (obj >= u[2]!) return NONE;
    const at = u[3]! + obj * TERRAIN_R_WORDS;
    const nx = u[at]!;
    const s = f[at + 3]!;
    const lx = (i32(u[at + 1]!) + (a0 % nx) + fu) * s;
    const lz = (i32(u[at + 2]!) + Math.floor(a0 / nx) + fv) * s;
    const x = f[at + 4]! * lx + f[at + 5]! * lz + f[at + 6]!;
    const z = f[at + 7]! * lx + f[at + 8]! * lz + f[at + 9]!;
    for (let k = 0; k < u[at + 10]!; k += 1) {
      const r = at + 12 + k * 4;
      if (Math.abs(x - f[r]!) > f[r + 2]! || Math.abs(z - f[r + 1]!) > f[r + 2]!) continue;
      const t = f[r + 3]!;
      const wrap = (v: number): number => ((Math.floor(v / t) % 512) + 512) % 512;
      return [((RESOLVE_RING << 30) | (u[at + 11]! << 3) | k) >>> 0, (wrap(x) | (wrap(z) << 16)) >>> 0];
    }
    return NONE;
  }
  if (kind === TRACE_ARCH) {
    let o: number;
    let piece: number;
    let p: number[];
    if (obj < u[6]!) {
      o = u[u[7]! + obj]!;
      const m = u[8]! + obj * 12;
      const axis = face >> 1;
      const [pu, pv] = FACE_PLANE_AXES[axis]!;
      const q = [0, 0, 0];
      q[axis] = face & 1 ? -1 : 1;
      q[pu] = fu * 2 - 1;
      q[pv] = fv * 2 - 1;
      p = [0, 1, 2].map((r) => f[m + r * 4]! * q[0]! + f[m + r * 4 + 1]! * q[1]! + f[m + r * 4 + 2]! * q[2]! + f[m + r * 4 + 3]!);
      piece = (obj - u[u[5]! + o * ARCH_R_WORDS]!) * 6 + face;
    } else {
      const tri = obj - u[6]!;
      if (tri >= u[9]!) return NONE;
      o = u[u[10]! + tri]!;
      const c = u[11]! + tri * 9;
      p = [0, 1, 2].map((k) => f[c + k]! + (f[c + 3 + k]! - f[c + k]!) * fu + (f[c + 6 + k]! - f[c + k]!) * fv);
      const rec = u[5]! + o * ARCH_R_WORDS;
      piece = u[rec + 1]! * 6 + (tri - u[rec + 2]!);
    }
    const rec = u[5]! + o * ARCH_R_WORDS;
    const charts = u[rec + 6]!;
    if (charts === 0) return NONE;
    const ci = i32(u[u[rec + 4]! + piece]!);
    if (ci < 0) return NONE;
    const c = u[rec + 5]! + ci * COMP_WORDS;
    const d = [p[0]! - f[c]!, p[1]! - f[c + 1]!, p[2]! - f[c + 2]!];
    const uu = d[0]! * f[c + 3]! + d[1]! * f[c + 4]! + d[2]! * f[c + 5]! - f[c + 9]!;
    const vv = d[0]! * f[c + 6]! + d[1]! * f[c + 7]! + d[2]! * f[c + 8]! - f[c + 10]!;
    const nu = u[c + 11]!;
    const nv = u[c + 12]!;
    const ii = Math.min(nu - 1, Math.max(0, Math.floor(uu / SURFACE_CHART_METRES)));
    const jj = Math.min(nv - 1, Math.max(0, Math.floor(vv / SURFACE_CHART_METRES)));
    return chartTexel(u, f, charts + (u[c + 13]! + jj * nu + ii) * CHART_WORDS, Math.max(0, uu - ii * SURFACE_CHART_METRES), Math.max(0, vv - jj * SURFACE_CHART_METRES), -1);
  }
  if (kind === TRACE_BRICKS) {
    if (obj >= u[12]!) return NONE;
    const at = u[13]! + obj * MODEL_R_WORDS;
    const chart = u[at]!;
    if (chart === 0) return NONE;
    const q = [a0 & 2047, (a0 >>> 11) & 2047, (a0 >>> 22) & 1023];
    const bits = [2048, 2048, 1024];
    const p = [0, 1, 2].map((k) => f[at + 1 + k]! + ((q[k]! + 0.5) / bits[k]!) * f[at + 4 + k]!);
    const n = [hf[h + 1]!, hf[h + 2]!, hf[h + 3]!];
    const ln = [0, 1, 2].map((r) => f[at + 7 + r * 3]! * n[0]! + f[at + 7 + r * 3 + 1]! * n[1]! + f[at + 7 + r * 3 + 2]! * n[2]!);
    const len = Math.hypot(ln[0]!, ln[1]!, ln[2]!) || 1;
    const facing = surfelFacing([ln[0]! / len, ln[1]! / len, ln[2]! / len]);
    const cell = f[at + 16]!;
    const hash = u[at + 17]!;
    const cap = u[at + 18]!;
    const pos = u[at + 19]!;
    let best = -1;
    let bestD = Infinity;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const c = [Math.floor((p[0]! + dx * cell) / cell), Math.floor((p[1]! + dy * cell) / cell), Math.floor((p[2]! + dz * cell) / cell)];
      for (let s = surfelHash(c[0]!, c[1]!, c[2]!, facing, cap); ; s = (s + 1) & (cap - 1)) {
        const sa = hash + s * HASH_WORDS;
        const tag = u[sa + 3]!;
        if (tag === EMPTY_SLOT) break;
        if ((tag & 7) !== facing || u[sa]! !== c[0]! >>> 0 || u[sa + 1]! !== c[1]! >>> 0 || u[sa + 2]! !== c[2]! >>> 0) continue;
        const idx = tag >>> 3;
        const dd = (f[pos + idx * 3]! - p[0]!) ** 2 + (f[pos + idx * 3 + 1]! - p[1]!) ** 2 + (f[pos + idx * 3 + 2]! - p[2]!) ** 2;
        if (dd < bestD) {
          bestD = dd;
          best = idx;
        }
        break;
      }
    }
    if (best < 0) return NONE;
    const uv = u[at + 20]!;
    if (uv === 0) return chartTexel(u, f, chart, 0, 0, best);
    return chartTexel(u, f, chart, f[uv + best * 2]! * f[chart + 3]!, f[uv + best * 2 + 1]! * f[chart + 4]!, -1);
  }
  return NONE;
}
