/**
 * Where a drawn pixel's light is in the surface cache: the cache's addressing
 * packed for the materials' lookup (`surface-cache-read.ts`), which finds a
 * static surface's texel from the pixel's world position and normal — for
 * the engine's own geometry with no per-object data, so merged, batched and
 * shared geometry need nothing of their own — and samples it filtered, as a
 * lightmap is.
 *
 * - Block layers: the pixel's cell (its point a little behind the face it
 *   faces) and face; the face's chart from the layer's one hash of its
 *   resident faces, keyed by chunk column and face key (`blockFaceKey`), so
 *   a pixel's first read is its slot (no column table between). Any
 *   geometry a block draws (cubes, slopes, a variant's model) reads the
 *   light of its cell's face on its facing.
 * - Terrain: the finest ring whose window holds the point (one texel in
 *   from its edge, so the filter stays inside), at the point's world x, z.
 * - Generated architecture: the charts are cut from planes (an object's
 *   touching coplanar pieces, `surface-cache-arch.ts`); a hash of world
 *   cells (`ARCH_CELL` metres) and facings (a normal's major axis and sign)
 *   lists the planes' rectangles crossing each cell that a point of that
 *   facing may lie on. A vertex takes the first whose plane it lies on
 *   (within `ARCH_PLANE_METRES`, facing its way) inside its rectangle, and
 *   its triangle's pixels read that rectangle's chart under them, with no
 *   walk of their own. Trims and mouldings off the planes find none.
 * - Static models: a drawn copy carries its object's slot (`SurfaceModelSlots`:
 *   an instance column, a merged cell's vertex attribute, or the object's
 *   own); the slot's record holds the placement (world → model root) and its
 *   pieces. A UV1 piece is read at the pixel's UV1 in its square; a piece on
 *   surfels at the surfel of the pixel's cell (the set's grid at the level
 *   the cache holds it at) and facing, found in the set's hash.
 *
 * The words are read four at a time (an RGBA32UI texture, `LOOKUP_WIDTH`
 * texels a row); addresses count texels. `lookupSurfaceCpu` walks the same
 * words the same way (the reference the shaders are held to).
 *
 * Layout:
 *
 * - header: texel 0 (layers, their records, terrains, their records),
 *   texel 1 (the architecture hash's slots, its first slot, model slots,
 *   their table); the shaders take it as uniforms (`lookupHeader`), so no
 *   pixel waits on reading it, and the first terrain's rings too;
 * - a layer (`LAYER_TEXELS`): origin (f32 ×3) and its hash's first texel;
 *   cell size (f32 ×3) and its lowest row (i32); the first chunk column
 *   (cx, cz, i32), columns along x and along z; the row past its highest
 *   (i32), the hash's slots (a power of two; 0: none) and the longest probe
 *   any face took (a pixel reads at most that many slots past its home).
 *   The first `BLOCK_LAYERS_HELD` layers' records also go to the shaders as
 *   uniforms (`blockLayerUniforms`). A hash slot is a texel: the face key
 *   (`EMPTY` when free); page | interior corner x << 12 | y << 20 | its
 *   column's index (z × columns along x + x) >> 16 << 28; the chart's
 *   texels w | h << 8 | the face's cell offset u << 16 | v << 24; and the
 *   chart's cells w | h << 8 | the column's index & 0xffff << 16 (the
 *   face's place along the chart, without a chart record to read). A layer
 *   holds at most `BLOCK_COLUMNS_MAX` chunk columns (20 bits of index: 16 km
 *   a side at 1 m cells); a larger one is not read;
 * - a terrain (`TERRAIN_TEXELS`): rings, the first texture layer, then per
 *   ring its window's centre (x, z), half side and texel (m, f32);
 * - an architecture slot: cell x, y (i32), z × 8 + facing (i32) and its
 *   list's texel (0: free); a list: its count, then the rectangles' record
 *   texels; a rectangle's record (`RECT_TEXELS`, then a texel per chart):
 *   corner (f32 ×3) and width, u axis and height, v axis and its charts
 *   across | down << 16, then per chart (row by row, `SURFACE_CHART_METRES`
 *   a side, the last ones shorter) its page, the interior's corner (x | y
 *   << 16), its texels (w | h << 16);
 * - model slots (`SLOT_TEXELS` each, at slot × that): the world → root
 *   map's rows (f32 ×4, three texels), the root → world map's columns (f32
 *   ×3, three texels: a world normal's root direction; the first's w 1 when
 *   the slot holds a piece), then its piece (`PIECE_TEXELS`): its surfel
 *   cell (m, f32), hash, buckets and 1 for a UV1 piece; page, corner (x | y
 *   << 16) and texels (w | h << 16: a UV1 square's interior, or the
 *   surfels' rectangle, a row `w` long); the cells' origin (i32 ×3). A
 *   hash bucket is a texel of two slots: a cell key (`surfelKey`) and
 *   facing | surfel << 3 (`EMPTY` when free); a cell is in one of its two
 *   buckets (`surfelBuckets`), so a look-up reads two texels and no loop.
 *
 * Pure (no three.js, no device).
 */

import { BlockTable, PageWords, RecordBlock, SharedBlocks, type PackedTable } from './block-table';
import { FACE_PLANE_AXES, SURFACE_CHART_BORDER, SURFACE_CHART_METRES, areaTexels } from './surface-cache-atlas';
import type { SurfaceCache } from './surface-cache';
import { surfelLevelFor } from './surface-cache-atlas';
import type { ModelTile, SurfaceScene } from './surface-cache-scene';
import type { SurfelSet } from '@thirdlight/project-model';
import { WorkInHand, type Steps } from './steps';
import { TRACE_CHUNK } from './tracer-scene';
import { invertAffine } from './tracer-words';
import { TERRAIN_RINGS_MAX } from './surface-cache-atlas';

/** Texels a row of the lookup texture. */
export const LOOKUP_WIDTH = 2048;
export const LAYER_TEXELS = 4;
/** Block layers whose records the shaders hold as uniforms (more are read from the table). */
export const BLOCK_LAYERS_HELD = 1;
/** Chunk columns a block layer's hash can key (its column index has 20 bits). */
export const BLOCK_COLUMNS_MAX = 1 << 20;
export const TERRAIN_TEXELS = 1 + TERRAIN_RINGS_MAX;
/** An architecture rectangle's record before its charts' places. */
export const RECT_TEXELS = 3;
export const PIECE_TEXELS = 3;
/** A model slot's record: its placement (six texels) and its piece, read by a pixel together with no table in between. */
export const SLOT_TEXELS = 6 + PIECE_TEXELS;
/** Bits of a surfel cell's coordinate in its key, from the set's lowest cell (a set spans at most ~130 cells along an axis: `distanceBrickVoxel`). */
export const SURFEL_KEY_BITS = 10;

/** A surfel cell's key: its place from the set's lowest cell (null: outside the key's range: no surfel there). */
export function surfelKey(x: number, y: number, z: number): number | null {
  const lim = 1 << SURFEL_KEY_BITS;
  if (x < 0 || y < 0 || z < 0 || x >= lim || y >= lim || z >= lim) return null;
  return (x | (y << SURFEL_KEY_BITS) | (z << (2 * SURFEL_KEY_BITS))) >>> 0;
}

/** What both buckets of a cell key and facing come from (u32). */
function bucketHash(key: number, facing: number): number {
  let h = (Math.imul(key, 0x9e3779b1) ^ Math.imul(facing + 1, 0x85ebca6b)) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  return (h ^ (h >>> 15)) >>> 0;
}
const firstBucket = (h: number, buckets: number): number => (h & (buckets - 1)) >>> 0;
/** From the product's high half: its low bits alone follow the first's. */
function secondBucket(h: number, buckets: number): number {
  const g = Math.imul(h, 0x85ebca6b) >>> 0;
  return ((g ^ (g >>> 16)) & (buckets - 1)) >>> 0;
}

/**
 * The two buckets a cell key and facing may be in, among `buckets` (a power of two; the shaders hash alike, in u32).
 * They are independent of each other, so a full bucket's cells can be moved to their other one: a hash is then no
 * larger than its surfels, where a home bucket and its neighbour needed about eight times the room before none ran over.
 */
export function surfelBuckets(key: number, facing: number, buckets: number): readonly [number, number] {
  const h = bucketHash(key, facing);
  return [firstBucket(h, buckets), secondBucket(h, buckets)];
}
/** A free slot's key. */
export const EMPTY = 0xffffffff;
/** The architecture hash's cells (m). */
export const ARCH_CELL = 2;
/** Cells of an architecture hash that holds none (the shaders mask by its size less one). */
const ARCH_EMPTY_CELLS = 2;
/** How far (m) off a chart's plane a pixel may lie and still read it (a render surface against its collider's face). */
export const ARCH_PLANE_METRES = 0.05;
/** How far (as a cosine) a pixel's normal may turn from its chart's and still read it. */
export const ARCH_FACING = 0.5;
/** How far (cells) behind its face a block pixel's point is taken, so it falls in its own cell. */
export const BLOCK_INSET = 0.001;

/**
 * The surfaces' colours (what their light bounces as) are kept beside the
 * cache's light, coarser: one packed rgba8 word per `ALBEDO_PAGE_STEP`² page
 * texels, and per `ALBEDO_RING_STEP`² ring texels, after the pages
 * (`ALBEDO_CELLS` words a page or ring layer). Alpha 0: no material drew
 * there yet.
 */
export const ALBEDO_PAGE_STEP = 2;
export const ALBEDO_RING_STEP = 4;
export const ALBEDO_CELLS = 128 * 128;

/** The words the surfaces' colours take for `pages` atlas pages and `ringLayers` ring layers. */
export function albedoWords(pages: number, ringLayers: number): number {
  return (pages + ringLayers) * ALBEDO_CELLS;
}

/** The kinds of static surface a material reads the cache for (a drawn mesh's `SURFACE_READ_KEY`). */
export const SURFACE_READ = { blocks: 1, terrain: 2, arch: 3, model: 4 } as const;
export type SurfaceReadKind = (typeof SURFACE_READ)[keyof typeof SURFACE_READ];

/** A block face's home slot in its layer's hash of `cap` slots: its chunk column's index `j` and face key (the shaders hash alike, in u32). */
export function faceHash(j: number, key: number, cap: number): number {
  const h = Math.imul((key ^ Math.imul(j, 0x85ebca6b)) >>> 0, 0x9e3779b1) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) & (cap - 1);
}

/** A world cell's slot in a hash of `cap` slots (`zf`: the cell's z × 8 + the facing listed). */
export function cellHash(x: number, y: number, zf: number, cap: number): number {
  return ((Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(zf, 83492791)) >>> 0) & (cap - 1);
}

function pow2AtLeast(n: number): number {
  let c = 2;
  while (c < n) c *= 2;
  return c;
}

type Resident = NonNullable<ReturnType<SurfaceCache['residentOf']>>;

/** A chart's place at word `at`: page, corner (x | y << 16), texels (w | h << 16): an area chart's interior, or a surfel chart's rectangle. */
function putChart(u: Uint32Array, at: number, r: Resident, c: number): void {
  const chart = r.charts[c]!;
  const place = r.packing.places[c]!;
  const b = r.blocks[place.block]!;
  u[at] = b.page;
  if (chart.kind === 'area') {
    u[at + 1] = (b.x + place.x + SURFACE_CHART_BORDER) | ((b.y + place.y + SURFACE_CHART_BORDER) << 16);
    u[at + 2] = areaTexels(chart.w, r.level) | (areaTexels(chart.h, r.level) << 16);
  } else {
    u[at + 1] = (b.x + place.x) | ((b.y + place.y) << 16);
    u[at + 2] = place.w | (place.h << 16);
  }
}

/** A surfel hash: its buckets (four words each) and the cells' origin. */
interface SurfelHash {
  readonly buckets: number;
  readonly words: Uint32Array;
  readonly origin: readonly number[];
}

/** A set's surfels of one level in buckets by cell and facing (null: not made yet), kept with the set: placed copies share it. */
interface HashedSurfels {
  hash: SurfelHash | null;
}

const surfelHashes = new WeakMap<SurfelSet, Map<number, HashedSurfels>>();

function hashedSurfels(s: SurfelSet, k: number): HashedSurfels {
  let byLevel = surfelHashes.get(s);
  if (byLevel === undefined) surfelHashes.set(s, (byLevel = new Map()));
  let h = byLevel.get(k);
  if (h === undefined) byLevel.set(k, (h = { hash: null }));
  return h;
}

/** Surfels, and buckets, handled in one step: a model has thousands, a large one tens of thousands. */
const HASH_STEP = 1024;
const BUCKET_STEP = 8192;

/** The hash of a set's surfels of level `k`, made in steps. */
export function* surfelHashSteps(s: SurfelSet, k: number): Steps<SurfelHash> {
  const cell = s.spacing * 2 ** k;
  const n = s.levels[k] ?? 0;
  const { positions, normals } = s;
  yield;
  // Each surfel's cell, x y z a surfel in one array.
  const cells = new Int32Array(n * 3);
  const origin = [Infinity, Infinity, Infinity];
  for (let i = 0; i < n; i += HASH_STEP) {
    putCells(positions, cell, cells, origin, i, Math.min(n, i + HASH_STEP));
    yield;
  }
  // Twice the buckets until every cell has a slot in one of its two (two slots each).
  for (let buckets = pow2AtLeast(Math.max(1, n)); ; buckets *= 2) {
    const words = new Uint32Array(buckets * 4);
    for (let i = 0; i < buckets; i += BUCKET_STEP) {
      emptyBuckets(words, i, Math.min(buckets, i + BUCKET_STEP));
      yield;
    }
    let fits = true;
    for (let i = 0; i < n && fits; i += HASH_STEP) {
      fits = putSurfels(words, buckets, cells, normals, origin, i, Math.min(n, i + HASH_STEP));
      yield;
    }
    if (fits) return { buckets, words, origin };
  }
}

/** The cells of surfels [from, to), and the lowest of each axis so far, less one, into `origin`. */
function putCells(positions: Float32Array, cell: number, cells: Int32Array, origin: number[], from: number, to: number): void {
  for (let a = 0; a < 3; a += 1) {
    let least = origin[a]!;
    for (let i = from * 3 + a; i < to * 3; i += 3) {
      const c = Math.floor(positions[i]! / cell);
      cells[i] = c;
      if (c - 1 < least) least = c - 1;
    }
    origin[a] = least;
  }
}

function emptyBuckets(words: Uint32Array, from: number, to: number): void {
  for (let i = from; i < to; i += 1) words[i * 4 + 1] = words[i * 4 + 3] = EMPTY;
}

/** Surfels [from, to) into their buckets; false: one has no room. */
function putSurfels(words: Uint32Array, buckets: number, cells: Int32Array, normals: Float32Array, origin: readonly number[], from: number, to: number): boolean {
  const ox = origin[0]!;
  const oy = origin[1]!;
  const oz = origin[2]!;
  for (let i = from; i < to; i += 1) {
    const at = i * 3;
    const key = surfelKey(cells[at]! - ox, cells[at + 1]! - oy, cells[at + 2]! - oz);
    if (key === null) continue;
    if (!putSurfel(words, buckets, key, (facingOfXyz(normals[at]!, normals[at + 1]!, normals[at + 2]!) | (i << 3)) >>> 0)) return false;
  }
  return true;
}

/** Cells moved to their other bucket for one new cell before the hash counts as full. */
const SURFEL_MOVES = 64;

/** Put a surfel (`value`: facing | surfel << 3) in one of its two buckets, moving others to theirs; false: no room (the words are then spoiled). */
function putSurfel(words: Uint32Array, buckets: number, key: number, value: number): boolean {
  let h = bucketHash(key, value & 7);
  let a = firstBucket(h, buckets) * 4;
  let b = secondBucket(h, buckets) * 4;
  // One surfel a cell and facing at each level; a later one of the same takes its slot.
  for (let s = 0; s < 4; s += 1) {
    const w = (s < 2 ? a : b) + (s & 1) * 2;
    if (words[w] !== key || words[w + 1] === EMPTY || ((words[w + 1]! ^ value) & 7) !== 0) continue;
    words[w + 1] = value;
    return true;
  }
  // The bucket the next one gives way in: at first the first, then the one it was not in.
  let give = a;
  for (let move = 0; ; move += 1) {
    const free = words[a + 1] === EMPTY ? a : words[a + 3] === EMPTY ? a + 2 : words[b + 1] === EMPTY ? b : words[b + 3] === EMPTY ? b + 2 : -1;
    const w = free >= 0 ? free : give + (move & 1) * 2;
    const k = words[w]!;
    const v = words[w + 1]!;
    words[w] = key;
    words[w + 1] = value;
    if (free >= 0) return true;
    if (move === SURFEL_MOVES) return false;
    key = k;
    value = v;
    h = bucketHash(key, value & 7);
    a = firstBucket(h, buckets) * 4;
    b = secondBucket(h, buckets) * 4;
    give = a === w || a + 2 === w ? b : a;
  }
}

/** The surfel level a resident piece is read at (a UV1 piece's surfels are never thinned). */
function surfelLevelOf(tile: ModelTile, r: Resident): number {
  return tile.chart!.kind === 'surfels' ? surfelLevelFor(tile.chart!, r.level) : 0;
}

/** Words of a model slot's record. */
const SLOT_WORDS = SLOT_TEXELS * 4;
/** Model slots there is room for at first. */
const FIRST_SLOTS = 256;
/** Texels before the blocks: the two of the header, and the empty architecture hash. */
const FRONT_TEXELS = 2 + ARCH_EMPTY_CELLS;

/** What a slot's record was written for. */
interface HeldSlot {
  readonly tile: ModelTile;
  readonly resident: Resident;
  readonly hash: SurfelHash;
}

/**
 * The lookup's words kept between packings: a slot's record is written when its piece or its light's place changed, a
 * surfel hash once while a resident piece reads it.
 */
export class SurfaceLookup {
  private readonly words = new PageWords(LOOKUP_WIDTH * 4);
  private readonly table = new BlockTable(this.words, FRONT_TEXELS * 4);
  private readonly hashes = new SharedBlocks<SurfelHash>(this.table);
  private readonly records = new RecordBlock(this.table, SLOT_WORDS, FIRST_SLOTS);
  private readonly front = new Uint32Array(FRONT_TEXELS * 4);
  private readonly held: (HeldSlot | undefined)[] = [];
  /** By slot: the last packing that found its piece resident. */
  private readonly seen: number[] = [];
  private packing = 0;
  /** The surfel hash being made. */
  private readonly making = new WorkInHand<HashedSurfels, SurfelHash>();
  /** Pieces the last packing had no time for: read once a later one wrote them. */
  waiting = 0;

  /** The most bytes the device binds as one buffer (absent: not known, no bound). */
  bound(bytes: number | undefined): void {
    this.table.limit = bytes === undefined ? Number.POSITIVE_INFINITY : Math.floor(bytes / 16) * 4;
  }

  /**
   * The lookup's words for `models` with what `cache` holds resident now
   * (packed again when residency changes); `slotOf`: the slot a placed
   * model piece's drawn copies carry, by its tile key (`ModelTile.key`; none: the piece is not read);
   * `more`: whether there is time to go on making surfel hashes (a piece whose hash is not made yet is not read until then).
   */
  pack(models: readonly ModelTile[], cache: SurfaceCache, slotOf: (key: string) => number | undefined, more: () => boolean = () => true): PackedTable {
    this.packing += 1;
    this.waiting = 0;
    const { held, seen, packing, making } = this;
    making.goOn(more);
    for (const tile of models) {
      if (tile.chart === null || tile.set.surfels === null) continue;
      const resident = cache.residentOf(tile.key);
      if (resident === null) continue;
      const slot = slotOf(tile.key);
      if (slot === undefined || slot <= 0) continue;
      seen[slot] = packing;
      const was = held[slot];
      if (was !== undefined && was.tile === tile && was.resident === resident) continue;
      const hash = this.hashOf(tile.set.surfels, surfelLevelOf(tile, resident), more);
      if (hash === null) {
        this.waiting += 1;
        this.clear(slot);
      } else this.put(slot, tile, resident, hash);
    }
    making.dropMade();
    for (let slot = 1; slot < held.length; slot += 1) if (held[slot] !== undefined && seen[slot] !== packing) this.clear(slot);
    // One record at least: a draw whose slot is past them reads the first, and drops it.
    this.records.reserve(1);
    this.records.flush();
    this.putFront();
    return this.words.take();
  }

  /** The hash of a set's surfels of level `k` (null: not made yet). */
  private hashOf(s: SurfelSet, k: number, more: () => boolean): SurfelHash | null {
    const of = hashedSurfels(s, k);
    return (of.hash ??= this.making.take(of, () => surfelHashSteps(s, k), more));
  }

  /** A slot's record: its placement and its piece's surfels or UV1 chart. */
  private put(slot: number, tile: ModelTile, resident: Resident, hash: SurfelHash): void {
    const was = this.held[slot];
    this.records.reserve(slot + 1);
    const block = slot < this.records.capacity ? this.hashes.use(hash, hash.words.length, () => hash.words) : -1;
    // No room within what the device binds: its pixels keep their own lights, where a larger table would have every draw that reads it refused.
    if (block < 0) {
      this.clear(slot);
      return;
    }
    if (was !== undefined) this.hashes.drop(was.hash);
    this.held[slot] = { tile, resident, hash };
    const { u, f } = this.records;
    const at = slot * SLOT_WORDS;
    const w = tile.worldToLocal;
    for (let i = 0; i < 12; i += 1) f[at + i] = w[i]!;
    // A world normal's direction in the root: the root → world map's linear part, transposed (its columns as rows).
    const m = invertAffine(w);
    for (let c = 0; c < 3; c += 1) for (let r = 0; r < 3; r += 1) f[at + 12 + c * 4 + r] = m[r * 4 + c]!;
    u[at + 15] = 1;
    f[at + 24] = tile.set.surfels!.spacing * 2 ** surfelLevelOf(tile, resident);
    u[at + 25] = block / 4;
    u[at + 26] = hash.buckets;
    u[at + 27] = tile.chart!.kind === 'area' ? 1 : 0;
    putChart(u, at + 28, resident, 0);
    for (let a = 0; a < 3; a += 1) u[at + 32 + a] = hash.origin[a]! | 0;
    this.records.touch(slot);
  }

  /** A slot holds no piece: what draws with it keeps its own lights. */
  private clear(slot: number): void {
    const was = this.held[slot];
    if (was === undefined) return;
    this.hashes.drop(was.hash);
    this.held[slot] = undefined;
    this.records.u.fill(0, slot * SLOT_WORDS, (slot + 1) * SLOT_WORDS);
    this.records.touch(slot);
  }

  /** The header, where it changed. Block layers, terrains and architecture are fed by no scene kind any more: their counts stay in it, so the format and its readers are unchanged. */
  private putFront(): void {
    const now = [0, FRONT_TEXELS, 0, FRONT_TEXELS, ARCH_EMPTY_CELLS, 2, this.records.capacity, Math.max(0, this.records.at) / 4];
    if (now.every((v, i) => v === this.front[i])) return;
    this.front.set(now);
    this.table.write(0, this.front);
  }
}

/** The lookup's words packed once, for who keeps none ({@link SurfaceLookup}). */
export function packSurfaceLookup(scene: SurfaceScene, cache: SurfaceCache, slotOf: (key: string) => number | undefined = () => undefined): Uint32Array {
  return new SurfaceLookup().pack(scene.resolveView().models, cache, slotOf).words;
}

/** A looked-up place: an atlas page or a ring texture layer, and continuous texel coordinates (the texel is their floor). */
export interface LookedUp {
  readonly texture: 'atlas' | 'rings';
  readonly layer: number;
  readonly x: number;
  readonly y: number;
}

const i32 = (v: number): number => v | 0;

/** A chart's place (`putChart`, at texel `at`) for metres (uu, vv) along its `wm` × `hm`, held a half texel inside its interior (the filter never reads its border). */
function chartPlace(u: Uint32Array, at: number, uu: number, vv: number, wm: number, hm: number): LookedUp {
  const w = at * 4;
  const x0 = u[w + 1]! & 0xffff;
  const y0 = u[w + 1]! >>> 16;
  const iw = u[w + 2]! & 0xffff;
  const ih = u[w + 2]! >>> 16;
  const x = x0 + Math.min(iw - 0.5, Math.max(0.5, (uu / wm) * iw));
  const y = y0 + Math.min(ih - 0.5, Math.max(0.5, (vv / hm) * ih));
  return { texture: 'atlas', layer: u[w]!, x, y };
}

/** The facing of a normal: its major axis × 2, + 1 when it points along −axis. */
function facingOfXyz(x: number, y: number, z: number): number {
  const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
  if (ax >= ay && ax >= az) return x < 0 ? 1 : 0;
  return ay >= az ? (y < 0 ? 3 : 2) : z < 0 ? 5 : 4;
}
const facingOf = (n: readonly number[]): number => facingOfXyz(n[0]!, n[1]!, n[2]!);

/**
 * Where a pixel of `kind` at world point `p` with normal `n` reads its light
 * (null: nowhere: it keeps its own lights); a model's pixel names its copy's
 * slot and, on a UV1 model, its UV1; an architecture pixel may name the
 * vertex its triangle found its rectangle at (absent: the pixel's own point).
 */
export function lookupSurfaceCpu(words: Uint32Array, kind: SurfaceReadKind, p: readonly number[], n: readonly number[], at?: { readonly slot?: number; readonly uv1?: readonly number[]; readonly vertex?: readonly number[] }): LookedUp | null {
  const u = words;
  const f = new Float32Array(u.buffer, u.byteOffset, u.length);
  if (kind === SURFACE_READ.blocks) {
    const face = facingOf(n);
    const axis = face >> 1;
    const sgn = face & 1 ? -1 : 1;
    for (let li = 0; li < u[0]!; li += 1) {
      const at = (u[1]! + li * LAYER_TEXELS) * 4;
      const q = [0, 1, 2].map((k) => (p[k]! - f[at + k]!) / f[at + 4 + k]!);
      q[axis]! -= sgn * BLOCK_INSET;
      const cell = q.map(Math.floor);
      const y0 = i32(u[at + 7]!);
      if (cell[1]! < y0 || cell[1]! >= i32(u[at + 12]!)) continue;
      const cx = Math.floor(cell[0]! / TRACE_CHUNK);
      const cz = Math.floor(cell[2]! / TRACE_CHUNK);
      const jx = cx - i32(u[at + 8]!);
      const jz = cz - i32(u[at + 9]!);
      const ncx = u[at + 10]!;
      if (jx < 0 || jz < 0 || jx >= ncx || jz >= u[at + 11]!) continue;
      const hash = u[at + 3]!;
      const cap = u[at + 13]!;
      if (cap === 0) continue;
      const j = jz * ncx + jx;
      const key = (((cell[1]! - y0) * TRACE_CHUNK + (cell[2]! - cz * TRACE_CHUNK)) * TRACE_CHUNK + (cell[0]! - cx * TRACE_CHUNK)) * 6 + face;
      for (let s = faceHash(j, key, cap), tries = 0; tries <= u[at + 14]!; s = (s + 1) & (cap - 1), tries += 1) {
        const w = (hash + s) * 4;
        if (u[w] === EMPTY) break;
        const a = u[w + 1]!;
        const c = u[w + 3]!;
        if (u[w] !== key || (((a >>> 28) << 16) | (c >>> 16)) !== j) continue;
        // A resident face whose chart has no page: not found.
        if ((c & 0xffff) === 0) return null;
        const [pu, pv] = FACE_PLANE_AXES[axis]!;
        const fu = Math.min(1, Math.max(0, q[pu]! - cell[pu]!));
        const fv = Math.min(1, Math.max(0, q[pv]! - cell[pv]!));
        const b = u[w + 2]!;
        const iw = b & 255;
        const ih = (b >>> 8) & 255;
        const x = ((a >>> 12) & 255) + Math.min(iw - 0.5, Math.max(0.5, ((((b >>> 16) & 255) + fu) / (c & 255)) * iw));
        const y = ((a >>> 20) & 255) + Math.min(ih - 0.5, Math.max(0.5, (((b >>> 24) + fv) / ((c >>> 8) & 255)) * ih));
        return { texture: 'atlas', layer: a & 0xfff, x, y };
      }
    }
    return null;
  }
  if (kind === SURFACE_READ.terrain) {
    for (let ti = 0; ti < u[2]!; ti += 1) {
      const at = (u[3]! + ti * TERRAIN_TEXELS) * 4;
      for (let k = 0; k < u[at]!; k += 1) {
        const r = at + 4 + k * 4;
        const t = f[r + 3]!;
        const half = f[r + 2]! - t;
        if (Math.abs(p[0]! - f[r]!) > half || Math.abs(p[2]! - f[r + 1]!) > half) continue;
        return { texture: 'rings', layer: u[at + 1]! + k, x: p[0]! / t, y: p[2]! / t };
      }
    }
    return null;
  }
  if (kind === SURFACE_READ.model) return at?.slot === undefined ? null : lookupModelCpu(u, f, p, n, at.slot, at.uv1);
  const rect = archRectAt(u, f, at?.vertex ?? p, n);
  return rect === null ? null : archPlace(u, f, rect, p, n);
}

/** Where point `p` with normal `n` lies on the rectangle whose record is at texel `at` (metres along it from its corner; null: off its plane, turned from it or outside it). */
function onArchRect(u: Uint32Array, f: Float32Array, at: number, p: readonly number[], n: readonly number[]): { uu: number; vv: number } | null {
  const fa = at * 4;
  const d = [p[0]! - f[fa]!, p[1]! - f[fa + 1]!, p[2]! - f[fa + 2]!];
  const uax = [f[fa + 4]!, f[fa + 5]!, f[fa + 6]!];
  const vax = [f[fa + 8]!, f[fa + 9]!, f[fa + 10]!];
  const nn = [uax[1]! * vax[2]! - uax[2]! * vax[1]!, uax[2]! * vax[0]! - uax[0]! * vax[2]!, uax[0]! * vax[1]! - uax[1]! * vax[0]!];
  const dist = d[0]! * nn[0]! + d[1]! * nn[1]! + d[2]! * nn[2]!;
  if (Math.abs(dist) > ARCH_PLANE_METRES || n[0]! * nn[0]! + n[1]! * nn[1]! + n[2]! * nn[2]! < ARCH_FACING) return null;
  const uu = d[0]! * uax[0]! + d[1]! * uax[1]! + d[2]! * uax[2]!;
  const vv = d[0]! * vax[0]! + d[1]! * vax[1]! + d[2]! * vax[2]!;
  if (uu < -ARCH_PLANE_METRES || vv < -ARCH_PLANE_METRES || uu > f[fa + 3]! + ARCH_PLANE_METRES || vv > f[fa + 7]! + ARCH_PLANE_METRES) return null;
  return { uu, vv };
}

/** The record (texel) of the first listed rectangle holding point `p` of normal `n` (a vertex's: its triangle's pixels read that one; null: none). */
export function archRectAt(u: Uint32Array, f: Float32Array, p: readonly number[], n: readonly number[]): number | null {
  const cap = u[4]!;
  const slots = u[5]!;
  const c = p.map((v) => Math.floor(v / ARCH_CELL));
  const zf = c[2]! * 8 + facingOf(n);
  for (let s = cellHash(c[0]!, c[1]!, zf, cap), tries = 0; tries < cap; s = (s + 1) & (cap - 1), tries += 1) {
    const w = (slots + s) * 4;
    if (u[w + 3] === 0) break;
    if (i32(u[w]!) !== c[0] || i32(u[w + 1]!) !== c[1] || i32(u[w + 2]!) !== zf) continue;
    const la = u[w + 3]! * 4;
    for (let i = 0; i < u[la]!; i += 1) if (onArchRect(u, f, u[la + 1 + i]!, p, n) !== null) return u[la + 1 + i]!;
    return null;
  }
  return null;
}

/** A pixel's place on rectangle `at`: its chart under the pixel (null: the pixel is off the rectangle). */
function archPlace(u: Uint32Array, f: Float32Array, at: number, p: readonly number[], n: readonly number[]): LookedUp | null {
  const on = onArchRect(u, f, at, p, n);
  if (on === null) return null;
  const nu = u[(at + 2) * 4 + 3]! & 0xffff;
  const nv = u[(at + 2) * 4 + 3]! >>> 16;
  const w = f[at * 4 + 3]!;
  const h = f[at * 4 + 7]!;
  const i = Math.min(nu - 1, Math.max(0, Math.floor(on.uu / SURFACE_CHART_METRES)));
  const j = Math.min(nv - 1, Math.max(0, Math.floor(on.vv / SURFACE_CHART_METRES)));
  const wm = Math.min(SURFACE_CHART_METRES, w - i * SURFACE_CHART_METRES);
  const hm = Math.min(SURFACE_CHART_METRES, h - j * SURFACE_CHART_METRES);
  return chartPlace(u, at + RECT_TEXELS + j * nu + i, on.uu - i * SURFACE_CHART_METRES, on.vv - j * SURFACE_CHART_METRES, wm, hm);
}

/** The surfel of cell `c` (from the cells' origin) and `facing` in a set's buckets (−1: none). */
export function surfelAt(u: Uint32Array, hash: number, buckets: number, c: readonly number[], facing: number): number {
  const key = surfelKey(c[0]!, c[1]!, c[2]!);
  if (key === null) return -1;
  for (const b of surfelBuckets(key, facing, buckets)) {
    for (let w = (hash + b) * 4, j = 0; j < 2; j += 1, w += 2) if (u[w + 1] !== EMPTY && u[w] === key && (u[w + 1]! & 7) === facing) return u[w + 1]! >>> 3;
  }
  return -1;
}

/** A model pixel's place: its slot's placement takes the point and normal into the root; a UV1 piece reads its UV1, a piece on surfels the surfel of the point's cell and facing (or of the cell across the nearer boundary along its normal). */
function lookupModelCpu(u: Uint32Array, f: Float32Array, p: readonly number[], n: readonly number[], slot: number, uv1: readonly number[] | undefined): LookedUp | null {
  if (slot <= 0 || slot >= u[6]!) return null;
  const rec = u[7]! + slot * SLOT_TEXELS;
  const r = rec * 4;
  if (u[r + 15] !== 1) return null;
  const pa = (rec + 6) * 4;
  const ca = pa + 4;
  const x0 = u[ca + 1]! & 0xffff;
  const y0 = u[ca + 1]! >>> 16;
  const w = u[ca + 2]! & 0xffff;
  const h = u[ca + 2]! >>> 16;
  if (u[pa + 3] === 1) {
    if (uv1 === undefined) return null;
    return { texture: 'atlas', layer: u[ca]!, x: x0 + Math.min(w - 0.5, Math.max(0.5, uv1[0]! * w)), y: y0 + Math.min(h - 0.5, Math.max(0.5, uv1[1]! * h)) };
  }
  const lp = [0, 1, 2].map((k) => f[r + k * 4]! * p[0]! + f[r + k * 4 + 1]! * p[1]! + f[r + k * 4 + 2]! * p[2]! + f[r + k * 4 + 3]!);
  const ln = [0, 1, 2].map((k) => f[r + 12 + k * 4]! * n[0]! + f[r + 12 + k * 4 + 1]! * n[1]! + f[r + 12 + k * 4 + 2]! * n[2]!);
  const facing = facingOf(ln);
  const cell = f[pa]!;
  const q = lp.map((v) => v / cell);
  const c = q.map((v, a) => Math.floor(v) - i32(u[pa + 8 + a]!));
  let index = surfelAt(u, u[pa + 1]!, u[pa + 2]!, c, facing);
  // A face on a cell boundary has its surfels on either side of it (their points round either way): the cell across the nearer boundary along its normal.
  if (index < 0) {
    const axis = facing >> 1;
    c[axis]! += q[axis]! - Math.floor(q[axis]!) < 0.5 ? -1 : 1;
    index = surfelAt(u, u[pa + 1]!, u[pa + 2]!, c, facing);
  }
  if (index < 0) return null;
  // A surfel's own texel, at its centre (its light is not filtered with its neighbours': they lie anywhere on the model).
  return { texture: 'atlas', layer: u[ca]!, x: x0 + (index % w) + 0.5, y: y0 + Math.floor(index / w) + 0.5 };
}
