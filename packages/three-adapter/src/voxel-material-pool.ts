/**
 * The voxel material pool: what the near voxel surfaces draw their texture
 * sets from, streamed by distance. Three arrays (albedo with height, normal,
 * ORM: voxel-map-pool.ts), each of a fixed number of slots from the tier's
 * texture budget at the level's slot size, at most the device's array
 * layers; never from how many materials the project has.
 *
 * A slot holds one texture of one map, keyed by (map, texture), not by
 * material: materials and variants naming the same file share its slot, and
 * a material's wall, floor and ceiling sets each find their three maps in
 * their own slots.
 *
 * The slots' edge is the largest edge among the files named, at most the
 * level's: small files sit in small slots, and the slot count follows from
 * the tier's memory at that edge. Where the host knows the files' edges
 * before reading them (Play: the build's map rows) the slots are sized from
 * those when the records come, before anything is written, and never made
 * again once a level is written: a larger file found later is laid in from
 * its level of the slots' size, as one larger than the level's is. Where it
 * does not (the editor's views), the edge follows the files opened, and a
 * larger one makes the arrays again at its edge (the slots refill, smallest
 * levels first).
 *
 * Each frame one residency a map (voxel-material-residency.ts) reads the
 * materials the drawn chunks hold, ranks their textures by distance from the
 * eye's path ahead (travel fetches what lies ahead first), and says which go
 * into which slots and which leave (the least recently near). A texture is
 * read from its file (voxel-slot-files.ts: the KTX2 as stored, transcoded by
 * the page's decoder in its workers), a part at a time from its smallest
 * levels down to the level its distance asks for (voxel-material-levels.ts:
 * its file's finest within the near distance, a quarter of its edge beyond;
 * the load parks with its slot and reads on when the set comes near), and
 * written by the write queue (voxel-material-writes.ts: every
 * set's tail before any larger level, nearest first, in row bands within the
 * frame's upload bytes).
 * The material table points at a slot with the slot's detail limit (the
 * finest level written: it sharpens as the levels arrive), or, for a texture
 * not resident, at nothing: the albedo then draws the material's colour times
 * the texture's mean colour (voxel-material-means.ts: known for every texture
 * named from its file's smallest levels, without a slot), the normal flat and
 * the ORM neutral.
 *
 * A pool too small for the near field draws the rest from their means: a
 * count in the stats (`overflow`), never a failure. A file that cannot take
 * a slot (unreadable, not square, another GPU format) is refused once and
 * named with why; one the host never lists (Play left it out) is refused at
 * once and draws flat (its mean white); a file not there yet, or a read that
 * stalls, is asked again after a back-off.
 *
 * The table is rewritten for the materials whose values changed alone (a
 * level written, a texture come or gone, a mean read): {@link
 * VoxelMaterialPool.takeDirty} lists them.
 */
import type { VoxelMaterialFaces, VoxelTextureMap } from '@thirdlight/project-model';
import { VOXEL_TEXTURE_MAPS } from '@thirdlight/project-model';

import { decodeKtx2, decodeKtx2Rgba } from './ktx2';
import type { VolumeBounceMeans } from './voxel-light-volume-colours';
import { MEAN_UNKNOWN, VoxelMaterialMeans, type MeansPair } from './voxel-material-means';
import type { LevelCopyRenderer } from './region-texture';
import { VoxelMapPool } from './voxel-map-pool';
import { MaterialWrites, VOXEL_TAIL_EDGE, type BandResult, type MaterialWrite } from './voxel-material-writes';
import { MaterialLevels, type LevelSet } from './voxel-material-levels';
import { MaterialResidency, RESIDENCY_DEFAULTS, type ResidencyOptions, type ResidencyStats, type ResidencyUse } from './voxel-material-residency';
import { MAP_FILE_UNLISTED, openFile, slotFileEdge, slotFilePlan, subsetOf, type DecodedLevels, type OpenFile, type SlotFilePlan, type SlotFileRefusal, type VoxelMapFile } from './voxel-slot-files';
import { VOXEL_LAYER_NO_HEIGHT, VOXEL_SLOT_STRIDE } from './voxel-surface-sets';

/** What the pool reads of the page. */
export interface VoxelMaterialPoolSource {
  /** A texture's map file (null: not there yet: asked again after a back-off; unlisted: never: it draws flat). */
  file(map: VoxelTextureMap, texture: string): Promise<VoxelMapFile>;
  /** The transcoder (the page's KTX2 decoder when absent). */
  decode?(ktx2: Uint8Array): Promise<DecodedLevels>;
  /** The transcoder to plain RGBA the means read (the page's when absent). */
  decodeRgba?(ktx2: Uint8Array): Promise<DecodedLevels>;
}

export interface VoxelMaterialPoolOptions extends Partial<Omit<ResidencyOptions, 'slots' | 'nearMetres'>> {
  /** The largest slot edge (texels, a power of two: the level's texel density over one construction tile). */
  readonly slotEdge: number;
  /** Slots of each map's array at a slot edge (the tier's memory over a set's bytes at it, at most the device's layers). */
  slotsAt(edge: number): number;
  /** Metres within which a texture's use is near (the ready flag waits for these; past the slots they overflow). */
  readonly nearMetres: number;
  /** A file's edge known before it is read (texels; null: not known): the slots are sized from the named files' when the records come. */
  edgeOf?(map: VoxelTextureMap, texture: string): number | null;
  /** Whether a larger file found after a level was written makes the arrays again (default true; false: it is laid in at the slots' size). */
  readonly remakeAfterWrite?: boolean;
}

/** Ms a slot's load may go without progress (its file read, a part decoded) before it is let go and asked again after a back-off. */
export const VOXEL_LOAD_STALL_MS = 30_000;

/** A map's counts. */
export interface VoxelMapPoolStats extends ResidencyStats {
  /** Textures refused a slot, by why. */
  readonly refused: Readonly<Partial<Record<SlotFileRefusal, number>>>;
  /** Bytes the map's array holds on the GPU. */
  readonly bytes: number;
}

/** The pool's counts for diagnostics. */
export interface VoxelMaterialPoolStats {
  /** Slots a map, and their edge now (0: no file opened yet); the arrays made again at a larger edge since the pool was made. */
  readonly slots: number;
  readonly slotEdge: number;
  readonly remakes: number;
  /** Summed over the three maps: textures resident, used by the drawn chunks, wanted, wanted and not whole, near past the slots. */
  readonly resident: number;
  readonly used: number;
  readonly wanted: number;
  readonly misses: number;
  readonly overflow: number;
  /** Level writes in the last second, and since the pool was made, with their bytes. */
  readonly uploadsPerSecond: number;
  readonly uploads: number;
  readonly uploadBytes: number;
  /** Row bands written since the pool was made (a level written whole in one frame is one band). */
  readonly bands: number;
  /** Frames a map's array spent copying its old layers into a larger one, summed over the maps (0: never grown). */
  readonly growSteps: number;
  /** Loads parked at a far set's level taken up again for its finer levels as it came near, summed over the maps. */
  readonly levelRaises: number;
  /** Bytes of the three arrays on the GPU. */
  readonly bytes: number;
  /** Loads let go after {@link VOXEL_LOAD_STALL_MS} without progress. */
  readonly stalls: number;
  /** Ms with any wanted texture not resident whole, and with any near albedo drawn from its mean alone. */
  readonly missMs: number;
  readonly meanColourMs: number;
  /** Albedo means known, waiting, and ms from the first ask until none waited. */
  readonly means: { readonly known: number; readonly waiting: number; readonly ms: number };
  /** Whether every near texture is resident at its finest level, or settled on its fallback (see {@link VoxelMaterialPool.ready}). */
  readonly ready: boolean;
  readonly maps: Readonly<Record<VoxelTextureMap, VoxelMapPoolStats>>;
}

/** A material's table values: by map its wall, floor and ceiling layer values; its sides' albedo means (linear rgb; null: unknown or none). */
export interface VoxelSlotValues {
  readonly layers: Readonly<Record<VoxelTextureMap, readonly [number, number, number]>>;
  readonly means: readonly [readonly number[] | null, readonly number[] | null, readonly number[] | null];
}

/** A texture refused a slot, and why. */
export interface VoxelRefusedTexture {
  readonly map: VoxelTextureMap;
  readonly texture: string;
  readonly reason: SlotFileRefusal;
}

/**
 * A slot's load: its file once opened, the next part to read, whether a read is under way, its levels queued and not
 * yet written, and when it last made progress (the page's clock). A load that read down to its set's planned level
 * stays parked with its slot (its file kept) until the set comes near and its finer parts are read.
 */
interface Load {
  readonly key: number;
  readonly ask: number;
  open: { readonly f: OpenFile; readonly plan: SlotFilePlan } | null;
  next: number;
  reading: boolean;
  writesLeft: number;
  progressAt: number;
}

/** Whether a load is reading or writing (not parked at its set's level, nor done). */
const busy = (l: Load): boolean => l.reading || l.writesLeft > 0;

/** Whether a load's next part holds levels its set's planned level asks for (the first part, with the tail, always). */
const nextWanted = (l: Load, level: number): boolean => {
  if (l.open === null) return false;
  const g = l.open.plan.groups[l.next];
  return g !== undefined && (l.next === 0 || g[0]! + l.open.plan.offset >= level);
};

/** One map's pool, residency, texture keys and loads. */
class MapState {
  readonly keys = new Map<string, number>();
  readonly ids: string[] = [];
  readonly plans = new Map<number, SlotFilePlan>();
  readonly refused = new Map<number, SlotFileRefusal>();
  /** By texture key, the voxel ids naming it for this map (whose table values follow its slot). */
  readonly users = new Map<number, number[]>();
  readonly loads = new Map<number, Load>();
  residency: MaterialResidency;
  pool: VoxelMapPool;
  /** Each ranked set's level (voxel-material-levels.ts). */
  levels = new MaterialLevels();

  constructor(
    readonly map: VoxelTextureMap,
    edge: number,
    opts: ResidencyOptions,
    /** Whether the textures' edges are known before they are read (Play, exports): the array is made once at the count named, never grown ahead. */
    private readonly known: boolean,
  ) {
    this.pool = new VoxelMapPool(map, Math.max(1, edge), opts.slots, { growAhead: !known });
    this.residency = new MaterialResidency(opts);
  }

  /**
   * The slots' edge first known (no load has opened its file, nothing is written): the array made at it, the slots
   * grown to its count, every slot and load kept.
   */
  first(edge: number, slots: number): void {
    this.pool = new VoxelMapPool(this.map, edge, slots, { growAhead: !this.known });
    this.residency.grow(slots);
  }

  /** Where the names are known, the array not made yet is made at the count of textures named for this map (at most the slots). */
  sizeFirst(): void {
    if (this.known && this.pool.texture === null) this.pool.firstLayers = Math.max(1, Math.min(this.pool.slots, this.users.size));
  }

  /** The array let go and made again at a larger edge and its slot count: every slot empty, every load and plan dropped (refusals kept). */
  remake(edge: number, opts: ResidencyOptions): void {
    this.pool.dispose();
    this.pool = new VoxelMapPool(this.map, edge, opts.slots, { growAhead: !this.known });
    this.residency = new MaterialResidency(opts);
    this.levels = new MaterialLevels();
    this.loads.clear();
    this.plans.clear();
  }

  /** The ranked sets' levels for this frame, under the map's slots. */
  planLevels(nearMetres: number): void {
    const sets: LevelSet[] = [];
    for (const k of this.residency.order()) {
      const slot = this.residency.slotFor(k);
      sets.push({ key: k, distance: this.residency.distanceOf(k) ?? Infinity, finest: this.plans.get(k)?.finest ?? 0, written: slot === null ? this.pool.levels : this.pool.limitOf(slot) });
    }
    this.levels.plan(sets, this.pool.levels, this.pool.slotBytes, this.pool.slots, nearMetres);
  }

  /** The finest slot level a set's load reads now. */
  levelOf(k: number): number {
    return this.levels.levelOf(k, this.pool.levels);
  }

  key(texture: string): number {
    let k = this.keys.get(texture);
    if (k === undefined) {
      k = this.ids.length;
      this.ids.push(texture);
      this.keys.set(texture, k);
    }
    return k;
  }

  /**
   * A texture's table value: its slot and detail limit, a quarter for an albedo with no height; −1: not drawn from a
   * slot. `cap` is the finest level the table may point at (a quality level of smaller slots drawing from larger ones).
   */
  value(texture: string | undefined, cap = 0): number {
    if (texture === undefined) return -1;
    const k = this.keys.get(texture);
    if (k === undefined || this.refused.has(k)) return -1;
    const slot = this.residency.slotFor(k);
    if (slot === null) return -1;
    const limit = this.pool.limitOf(slot);
    if (limit >= this.pool.levels) return -1;
    return slot + VOXEL_SLOT_STRIDE * Math.max(limit, Math.min(cap, this.pool.levels - 1)) + (this.plans.get(k)?.noHeight === true ? VOXEL_LAYER_NO_HEIGHT : 0);
  }

  /** The voxel ids naming each texture for this map, from the records' sets. */
  index(faces: ReadonlyMap<number, VoxelMaterialFaces>): void {
    this.users.clear();
    for (const [m, f] of faces) {
      for (const set of f) {
        const t = set?.[this.map];
        if (t === undefined) continue;
        const k = this.key(t);
        const list = this.users.get(k);
        if (list === undefined) this.users.set(k, [m]);
        else if (!list.includes(m)) list.push(m);
      }
    }
  }

  /**
   * Whether every wanted texture has its tail in its slot (the levels of {@link VOXEL_TAIL_EDGE} texels and less, or
   * its file's finest where that is coarser): refused and waiting ones count as in.
   */
  tailsIn(): boolean {
    const tail = Math.max(0, this.pool.levels - 1 - Math.log2(VOXEL_TAIL_EDGE));
    for (const k of this.residency.order()) {
      if (!this.residency.wanted(k) || this.refused.has(k) || this.residency.waiting(k)) continue;
      const slot = this.residency.slotFor(k);
      const plan = this.plans.get(k);
      if (slot === null || plan === undefined || this.pool.limitOf(slot) > Math.max(tail, plan.finest)) return false;
    }
    return true;
  }

  /**
   * Whether a key is settled for the ready flag: whole down to its planned level (its file's finest within the near
   * distance), refused, waiting to retry, or not wanted (the pool is full).
   */
  settled(k: number): boolean {
    if (this.refused.has(k) || this.residency.waiting(k) || !this.residency.wanted(k)) return true;
    const slot = this.residency.slotFor(k);
    const plan = this.plans.get(k);
    if (slot === null || plan === undefined) return false;
    const load = this.loads.get(slot);
    return (load === undefined || !busy(load)) && this.pool.limitOf(slot) <= Math.max(plan.finest, this.levelOf(k));
  }
}

/** Ms of the recent-uploads window (uploads a second). */
const UPLOAD_WINDOW_MS = 1000;

export class VoxelMaterialPool {
  private readonly maps: Record<VoxelTextureMap, MapState>;
  /** The decoded levels waiting to be written, every map. */
  private readonly writes = new MaterialWrites();
  private residencyOpts: ResidencyOptions;
  /** The slots' edge now (0: no file opened yet) and their count a map. */
  private edge = 0;
  private slots: number;
  private remakes = 0;
  private faces: ReadonlyMap<number, VoxelMaterialFaces> = new Map();
  /** Every named albedo's mean colour, read once from its file's smallest levels. */
  readonly means: VoxelMaterialMeans;
  private bounce: VolumeBounceMeans | null = null;
  private ask = 0;
  private uploads = 0;
  private uploadBytes = 0;
  private growSteps = 0;
  private levelRaises = 0;
  private readonly recent: number[] = [];
  private missMs = 0;
  private meanColourMs = 0;
  private lastNow: number | null = null;
  private now = 0;
  /** The eye at the last frame (where a write whose texture no use ranks is placed). */
  private eye: readonly number[] = [0, 0, 0];
  private readyNow = false;
  private stalls = 0;
  /** Set when the table must be written again (a slot's limit changed, a texture came or left, a mean was read). */
  changed = false;
  /** The voxel ids whose values changed since {@link takeDirty} (all: every id with a set). */
  private dirtyAll = true;
  private readonly dirty = new Set<number>();
  /** Set when a mean was read (the light volume's bounce colours follow). */
  meansChanged = false;
  /** The largest edge among the files the host names (0: none known). */
  private namedWidest = 0;
  /** The largest slot edge the table may draw (null: the slots' own): see {@link capTo}. */
  private capEdge: number | null = null;
  /** Held: no residency update, load or write (see {@link hold}). */
  private held = false;
  /** Whether a frame has ranked the uses with a renderer (the tails can be judged). */
  private looked = false;

  constructor(
    private readonly source: VoxelMaterialPoolSource,
    /** Replaced in place by {@link retarget} (a quality change that leaves the arrays' edge alone). */
    public opts: VoxelMaterialPoolOptions,
    /** The means to read (absent: the pool's own); a page keeps one for the session across pools. */
    means?: VoxelMaterialMeans,
  ) {
    // Until a file is opened the slots are counted at the largest edge (the fewest): a pool never holds more than its memory.
    this.slots = opts.slotsAt(opts.slotEdge);
    this.residencyOpts = { ...RESIDENCY_DEFAULTS, ...opts, slots: this.slots, nearMetres: opts.nearMetres };
    this.means = means ?? new VoxelMaterialMeans({ file: (map, t) => source.file(map, t), decodeRgba: source.decodeRgba ?? (decodeKtx2Rgba as unknown as (b: Uint8Array) => Promise<DecodedLevels>) });
    this.maps = Object.fromEntries(VOXEL_TEXTURE_MAPS.map((map) => [map, new MapState(map, opts.slotEdge, this.residencyOpts, opts.edgeOf !== undefined)])) as Record<VoxelTextureMap, MapState>;
  }

  /**
   * The slots fit a file of `fileEdge` texels: the first file sets their edge (at most the level's); a larger one later
   * makes every map's array again at its edge with the slot count the memory gives there, and the slots refill from
   * the next frame, smallest levels first. True when the arrays were made again (every load dropped).
   */
  private fit(fileEdge: number, known = false): boolean {
    // A held pool's arrays are the ones drawn: never made again under them (a larger file is laid in at their size).
    if (fileEdge <= 0 || this.held) return false;
    const edge = Math.min(this.opts.slotEdge, 2 ** Math.ceil(Math.log2(fileEdge)));
    if (edge <= this.edge) return false;
    // Where the edges are known, they alone size the slots (a file opened sizes them only while none is known).
    if (!known && this.opts.edgeOf !== undefined && this.edge > 0) return false;
    if (this.uploads > 0 && this.opts.remakeAfterWrite === false) return false;
    const first = this.edge === 0;
    this.edge = edge;
    // At the first edge the slots only grow (the count began at the largest edge's): what is assigned stays.
    this.slots = first ? Math.max(this.slots, this.opts.slotsAt(edge)) : this.opts.slotsAt(edge);
    this.residencyOpts = { ...this.residencyOpts, slots: this.slots };
    for (const map of VOXEL_TEXTURE_MAPS) {
      if (first) this.maps[map].first(edge, this.slots);
      else {
        this.maps[map].remake(edge, this.residencyOpts);
        this.writes.clear(map);
      }
    }
    this.markAll();
    if (first) return false;
    this.remakes++;
    return true;
  }

  /** The slots' edge now (0: no file opened yet). */
  get slotEdge(): number {
    return this.edge;
  }

  /** Whether any level was written (the arrays exist and are drawn from). */
  get written(): boolean {
    return this.uploads > 0;
  }

  /** Bytes the three arrays hold on the GPU (a grow's old and new both). */
  get bytes(): number {
    return VOXEL_TEXTURE_MAPS.reduce((n, m) => n + this.maps[m].pool.bytes, 0);
  }

  /**
   * The edge a pool whose largest slot edge is `slotEdge` would size its slots to, from the files known so far (named
   * by the host, opened, or the slots' own): 0 when none is known.
   */
  edgeFor(slotEdge: number): number {
    const widest = Math.max(this.edge, this.namedWidest, this.means.widest);
    return widest <= 0 ? 0 : Math.min(slotEdge, 2 ** Math.ceil(Math.log2(widest)));
  }

  /**
   * Another largest slot edge and memory taken in place, the arrays kept: for a quality level whose slots are no larger
   * than these (a larger one is a new pool filled beside this one). More slots at the same edge are added (the arrays
   * grow to them as they fill); fewer are not taken away here: arrays held past the new memory are replaced in the
   * background by a pool made at it.
   */
  retarget(slotEdge: number, slotsAt: (edge: number) => number): void {
    this.opts = { ...this.opts, slotEdge, slotsAt };
    if (this.edge === 0) return;
    const slots = slotsAt(this.edge);
    if (slots <= this.slots) return;
    this.slots = slots;
    this.residencyOpts = { ...this.residencyOpts, slots };
    for (const map of VOXEL_TEXTURE_MAPS) {
      this.maps[map].residency.grow(slots);
      this.maps[map].pool.raiseSlots(slots);
    }
  }

  /**
   * The table draws no level larger than `edge` texels (null: every level): a quality level of smaller slots drawing
   * from these arrays, kept, instead of arrays made again. The slots keep their levels; the levels finer than the cap
   * stay written (a switch back up draws them at once).
   */
  capTo(edge: number | null): void {
    if (edge === this.capEdge) return;
    this.capEdge = edge;
    this.markAll();
  }

  /** The levels the table skips at the top of each slot's chain (see {@link capTo}). */
  private get cap(): number {
    return this.capEdge === null || this.edge <= this.capEdge ? 0 : Math.round(Math.log2(this.edge / this.capEdge));
  }

  /**
   * Held: the pool draws what it holds as it is (its table, its arrays) and starts no load, evicts nothing and writes
   * nothing, while a pool for another quality level fills beside it with the frame's upload bytes.
   */
  hold(on: boolean): void {
    this.held = on;
  }

  /** Whether every wanted texture of every map has its tail written (a pool filling beside another may be drawn). */
  tailsIn(): boolean {
    return this.looked && VOXEL_TEXTURE_MAPS.every((m) => this.maps[m].tailsIn());
  }

  /** Each map's array (absent until its first file's format is known). */
  get textures(): Partial<Record<VoxelTextureMap, NonNullable<VoxelMapPool['texture']>>> {
    const out: Partial<Record<VoxelTextureMap, NonNullable<VoxelMapPool['texture']>>> = {};
    for (const map of VOXEL_TEXTURE_MAPS) {
      const t = this.maps[map].pool.texture;
      if (t !== null) out[map] = t;
    }
    return out;
  }

  /** The voxel ids' sets drawn from now (the records changed). Slots stay with their textures: a record edit flushes nothing. */
  setFaces(faces: ReadonlyMap<number, VoxelMaterialFaces>): void {
    this.faces = faces;
    this.bounce = null;
    for (const map of VOXEL_TEXTURE_MAPS) this.maps[map].index(faces);
    this.markAll();
    // The named files' edges where the host knows them: the slots sized before any is read.
    const edgeOf = this.opts.edgeOf;
    if (edgeOf !== undefined) {
      let widest = 0;
      for (const map of VOXEL_TEXTURE_MAPS) for (const t of this.maps[map].ids) if (this.maps[map].users.has(this.maps[map].keys.get(t)!)) widest = Math.max(widest, edgeOf(map, t) ?? 0);
      this.namedWidest = widest;
      this.fit(widest, true);
      for (const map of VOXEL_TEXTURE_MAPS) this.maps[map].sizeFirst();
    }
    this.means.ask(this.pairsOf(faces.keys()), this.now);
  }

  /** Every id's values to be written again. */
  private markAll(): void {
    this.dirtyAll = true;
    this.dirty.clear();
    this.changed = true;
  }

  /** The ids naming a texture of a map to be written again. */
  private mark(s: MapState, key: number): void {
    this.changed = true;
    if (this.dirtyAll) return;
    for (const m of s.users.get(key) ?? []) this.dirty.add(m);
  }

  /** The voxel ids whose table values changed since the last take (null: every id), the list then emptied. */
  takeDirty(): readonly number[] | null {
    if (this.dirtyAll) {
      this.dirtyAll = false;
      this.dirty.clear();
      return null;
    }
    const out = [...this.dirty];
    this.dirty.clear();
    return out;
  }

  /** The (albedo, ORM) pairs the materials' sides name. */
  private *pairsOf(materials: Iterable<number>): Iterable<MeansPair> {
    for (const m of materials) {
      for (const set of this.faces.get(m) ?? []) {
        if (set?.albedo === undefined) continue;
        yield set.orm === undefined ? { albedo: set.albedo } : { albedo: set.albedo, orm: set.orm };
      }
    }
  }

  /**
   * By voxel id, its wall, floor and ceiling sides' means as the light volume bounces them (null: no set there, or its
   * mean not known yet): the mean colour, then the mean of colour × glow mask.
   */
  bounceMeans(): VolumeBounceMeans {
    if (this.bounce !== null) return this.bounce;
    const out = new Map<number, [readonly number[] | null, readonly number[] | null, readonly number[] | null]>();
    for (const [m, f] of this.faces) {
      const side = (i: number): readonly number[] | null => {
        const set = f[i];
        return set?.albedo === undefined ? null : this.means.pair(set.orm === undefined ? { albedo: set.albedo } : { albedo: set.albedo, orm: set.orm });
      };
      out.set(m, [side(0), side(1), side(2)]);
    }
    this.bounce = out;
    return out;
  }

  /** Whether a voxel id draws from texture sets at all (the table's values are then the pool's). */
  hasFaces(material: number): boolean {
    return this.faces.has(material);
  }

  /** A voxel id's table values (null: it has no set: its flat look). */
  values(material: number): VoxelSlotValues | null {
    const f = this.faces.get(material);
    if (f === undefined) return null;
    const cap = this.cap;
    const side = (map: VoxelTextureMap): [number, number, number] => [0, 1, 2].map((i) => this.maps[map].value(f[i]?.[map], cap)) as [number, number, number];
    const layers = { albedo: side('albedo'), normal: side('normal'), orm: side('orm') };
    const means = [0, 1, 2].map((i) => {
      const t = f[i]?.albedo;
      return t === undefined ? null : (this.means.colour(t) ?? MEAN_UNKNOWN);
    }) as unknown as VoxelSlotValues['means'];
    return { layers, means };
  }

  /** Textures refused a slot (the page names them in Problems). */
  refused(): VoxelRefusedTexture[] {
    const out: VoxelRefusedTexture[] = [];
    for (const map of VOXEL_TEXTURE_MAPS) for (const [k, reason] of this.maps[map].refused) out.push({ map, texture: this.maps[map].ids[k]!, reason });
    return out;
  }

  /**
   * Whether every texture used within the near distance at the last frame is resident at its finest level, or settled
   * on its fallback: refused (named), waiting after a failed read, or past the slots of a full pool (counted). Never
   * true while a near texture that fits is still streaming, so a near material is never reported ready drawn flat.
   */
  ready(): boolean {
    return this.readyNow;
  }

  /**
   * One frame: each map's residency updated from the drawn uses (eye and velocity in the uses' metres), loads started,
   * and up to `uploadBytes` of levels written (at least one band). `now` is the page's clock (ms).
   */
  frame(renderer: LevelCopyRenderer | null, eye: readonly number[], velocity: readonly number[], uses: readonly ResidencyUse[], now: number, uploadBytes: number): void {
    const dt = this.lastNow === null ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.now = now;
    this.eye = eye;
    if (VOXEL_TEXTURE_MAPS.some((m) => this.maps[m].residency.stats.misses > 0)) this.missMs += dt;
    // A file opened by the means larger than the slots: the arrays are made at its edge before anything more is written.
    this.fit(this.means.widest);
    if (this.means.changed) {
      for (const t of this.means.takeFresh()) {
        const k = this.maps.albedo.keys.get(t);
        if (k !== undefined) this.mark(this.maps.albedo, k);
      }
      this.bounce = null;
      this.meansChanged = true;
    }
    // Held, the pool keeps drawing what it holds: its means marked as they arrive, nothing loaded, evicted or written.
    if (this.held) return;
    const albedo = this.maps.albedo;
    if (albedo.residency.near().some((k) => this.maps.albedo.value(albedo.ids[k]) < 0)) this.meanColourMs += dt;
    for (const map of VOXEL_TEXTURE_MAPS) {
      const s = this.maps[map];
      this.letStalled(s, now);
      const plan = s.residency.update(eye, velocity, uses, (m) => this.keysOf(s, m), now);
      for (const e of plan.evicted) {
        this.drop(s, e.slot);
        this.mark(s, e.set);
      }
      for (const l of plan.load) this.start(s, l.set, l.slot);
      s.planLevels(this.opts.nearMetres);
      this.raise(s);
    }
    // The means the drawn materials name are read before every other waiting, nearest first (the albedos' ranking).
    if (this.means.waiting > 0) {
      this.means.ask(this.pairsOf(new Set(uses.flatMap((u) => Array.from(u.materials)))), now);
      this.means.rank(albedo.residency.order().map((k) => albedo.ids[k]!), now);
    }
    if (renderer !== null) {
      this.looked = true;
      for (const map of VOXEL_TEXTURE_MAPS) {
        const s = this.maps[map];
        const step = s.pool.step(renderer, s.residency.highestSlot());
        if (step !== 'idle') this.growSteps++;
        // The grown array is drawn from now: every surface given it.
        if (step === 'swapped') this.changed = true;
      }
      this.writes.focus(eye);
      this.upload(renderer, uploadBytes, now);
    }
    // A near albedo not drawn from its slot (past the slots of a full pool, waiting to retry, refused) settles once its
    // mean is known: never ready over a fallback drawn without its mean.
    this.readyNow =
      VOXEL_TEXTURE_MAPS.every((map) => {
        const s = this.maps[map];
        return s.residency.near().every((k) => s.settled(k) && (map !== 'albedo' || s.value(s.ids[k]) >= 0 || this.means.settled(s.ids[k]!)));
      }) && this.refusedNearSettled(eye, uses);
  }

  /** Whether every refused albedo a near use names has its mean known (the residency never ranks a refused texture). */
  private refusedNearSettled(eye: readonly number[], uses: readonly ResidencyUse[]): boolean {
    const s = this.maps.albedo;
    if (s.refused.size === 0) return true;
    for (const u of uses) {
      if (Math.hypot(u.x - eye[0]!, u.y - eye[1]!, u.z - eye[2]!) - u.radius > this.opts.nearMetres) continue;
      for (let i = 0; i < u.materials.length; i++) {
        for (const set of this.faces.get(u.materials[i]!) ?? []) {
          const t = set?.albedo;
          if (t === undefined) continue;
          const k = s.keys.get(t);
          if (k !== undefined && s.refused.has(k) && !this.means.settled(t)) return false;
        }
      }
    }
    return true;
  }

  /** Parked loads whose set now asks for finer levels (it came near) read on from their next part. */
  private raise(s: MapState): void {
    for (const [slot, load] of s.loads) {
      if (load.reading || !nextWanted(load, s.levelOf(load.key))) continue;
      this.levelRaises++;
      void this.readParts(s, slot, load).catch(() => this.fail(s, load.key, slot));
    }
  }

  /** Loads gone {@link VOXEL_LOAD_STALL_MS} without progress (a read that never settles) let go: their slots free, asked again after a back-off. */
  private letStalled(s: MapState, now: number): void {
    for (const [slot, load] of s.loads) {
      if (!load.reading || now - load.progressAt < VOXEL_LOAD_STALL_MS) continue;
      this.stalls++;
      this.fail(s, load.key, slot);
    }
  }

  get stats(): VoxelMaterialPoolStats {
    while (this.recent.length > 0 && this.recent[0]! < this.now - UPLOAD_WINDOW_MS) this.recent.shift();
    const maps = Object.fromEntries(
      VOXEL_TEXTURE_MAPS.map((map) => {
        const s = this.maps[map];
        const refused: Partial<Record<SlotFileRefusal, number>> = {};
        for (const r of s.refused.values()) refused[r] = (refused[r] ?? 0) + 1;
        return [map, { ...s.residency.stats, refused, bytes: s.pool.bytes }];
      }),
    ) as Record<VoxelTextureMap, VoxelMapPoolStats>;
    const sum = (k: 'resident' | 'used' | 'wanted' | 'misses' | 'overflow' | 'bytes'): number => VOXEL_TEXTURE_MAPS.reduce((n, m) => n + maps[m][k], 0);
    return {
      slots: this.slots,
      slotEdge: this.edge,
      remakes: this.remakes,
      stalls: this.stalls,
      resident: sum('resident'),
      used: sum('used'),
      wanted: sum('wanted'),
      misses: sum('misses'),
      overflow: sum('overflow'),
      uploadsPerSecond: this.recent.length,
      uploads: this.uploads,
      uploadBytes: this.uploadBytes,
      bands: this.writes.bands,
      growSteps: this.growSteps,
      levelRaises: this.levelRaises,
      bytes: sum('bytes'),
      missMs: this.missMs,
      meanColourMs: this.meanColourMs,
      means: { known: this.means.read, waiting: this.means.waiting, ms: this.means.doneMs },
      ready: this.readyNow,
      maps,
    };
  }

  /** The keys of a material's textures of one map (refused ones left out: they never ask for a slot again). */
  private keysOf(s: MapState, material: number): readonly number[] {
    const f = this.faces.get(material);
    if (f === undefined) return [];
    const out: number[] = [];
    for (const set of f) {
      const t = set?.[s.map];
      if (t === undefined) continue;
      const k = s.key(t);
      if (!s.refused.has(k) && !out.includes(k)) out.push(k);
    }
    return out;
  }

  /** A slot let go: its load and pending writes dropped (a late result for it is ignored), nothing drawn from it. */
  private drop(s: MapState, slot: number): void {
    s.loads.delete(slot);
    this.writes.dropSlot(s.map, slot);
    s.pool.clear(slot);
  }

  private refuse(s: MapState, key: number, slot: number, reason: SlotFileRefusal): void {
    if (s.loads.get(slot)?.key !== key) return;
    this.drop(s, slot);
    s.refused.set(key, reason);
    s.residency.failed(key, slot, this.now);
    this.mark(s, key);
  }

  private fail(s: MapState, key: number, slot: number): void {
    if (s.loads.get(slot)?.key !== key) return;
    this.drop(s, slot);
    s.residency.failed(key, slot, this.now);
    this.mark(s, key);
  }

  /** A texture's file opened for its slot, then its parts read (see {@link readParts}). */
  private start(s: MapState, key: number, slot: number): void {
    const ask = ++this.ask;
    const load: Load = { key, ask, open: null, next: 0, reading: true, writesLeft: 0, progressAt: this.now };
    s.loads.set(slot, load);
    const live = (): boolean => s.loads.get(slot) === load;
    void (async () => {
      const src = await this.source.file(s.map, s.ids[key]!).catch(() => null);
      if (!live()) return;
      if (src === null) return this.fail(s, key, slot);
      // A file the host never lists draws flat (its mean white), never asked again.
      if (src === MAP_FILE_UNLISTED) return this.refuse(s, key, slot, 'missing');
      load.progressAt = this.now;
      const f = await openFile(src).catch(() => null);
      if (!live()) return;
      if (f === null) return this.refuse(s, key, slot, 'unreadable');
      // A file larger than the slots makes the arrays again (this load with them: it starts again at the new edge).
      if (this.fit(slotFileEdge(f.layout) ?? 0)) return;
      const plan = slotFilePlan(f, this.edge, s.map === 'albedo');
      if (plan === 'shape') return this.refuse(s, key, slot, 'shape');
      s.plans.set(key, plan);
      load.open = { f, plan };
      await this.readParts(s, slot, load);
    })().catch(() => this.fail(s, key, slot));
  }

  /**
   * A load's parts read from its next one, smallest first, down to its set's planned level (read again each part: a
   * set walking near reads on), each part decoded and its levels queued for writing; then the load parks or ends.
   */
  private async readParts(s: MapState, slot: number, load: Load): Promise<void> {
    const { f, plan } = load.open!;
    const key = load.key;
    const live = (): boolean => s.loads.get(slot) === load;
    const decode = this.source.decode ?? (decodeKtx2 as unknown as (b: Uint8Array) => Promise<DecodedLevels>);
    load.reading = true;
    load.progressAt = this.now;
    while (nextWanted(load, s.levelOf(key))) {
      const g = plan.groups[load.next]!;
      const t = await subsetOf(f, g[0]!, g[g.length - 1]!)
        .then((b) => decode(b))
        .catch(() => null);
      if (!live()) {
        t?.dispose();
        return;
      }
      if (t === null || t.mipmaps.length < g.length) {
        t?.dispose();
        return this.refuse(s, key, slot, 'unreadable');
      }
      if (!s.pool.accepts(t.format, t.type)) {
        t.dispose();
        return this.refuse(s, key, slot, 'format');
      }
      // The decoded levels are largest first: queued smallest first, so the slot's levels stay whole from its limit down.
      const place = s.residency.placeOf(key) ?? this.eye;
      for (let i = g.length - 1; i >= 0; i--) {
        const m = t.mipmaps[i]!;
        const level = g[i]! + plan.offset;
        const data = new Uint8Array(m.data.buffer, m.data.byteOffset, m.data.byteLength).slice();
        this.writes.push({ map: s.map, key, slot, ask: load.ask, level, edge: Math.max(1, s.pool.edge >>> level), ...s.pool.levelRows(level), data, place });
        load.writesLeft++;
      }
      t.dispose();
      load.next++;
      load.progressAt = this.now;
    }
    load.reading = false;
    this.settleLoad(s, slot, load);
  }

  /**
   * A load with nothing read or queued: the slot drawn from (its set loaded); the load ends when its file is read
   * whole, else it parks with its file until the set asks for finer levels.
   */
  private settleLoad(s: MapState, slot: number, load: Load): void {
    if (busy(load)) return;
    if (load.open !== null && load.next >= load.open.plan.groups.length) s.loads.delete(slot);
    s.residency.loaded(load.key, slot);
  }

  /** Queued levels written within the frame's bytes, in bands (see {@link MaterialWrites.drain}). */
  private upload(renderer: LevelCopyRenderer, budget: number, now: number): void {
    this.uploadBytes += this.writes.drain(budget, (w, row, rows) => this.write(renderer, w, row, rows, now));
  }

  /**
   * Rows of one queued level written into its slot (stale: its load was let go); the level counts as written with its
   * last band (the slot's limit moves then), the slot loaded once its last level is in.
   */
  private write(renderer: LevelCopyRenderer, w: MaterialWrite, row: number, rows: number, now: number): BandResult {
    const s = this.maps[w.map];
    const load = s.loads.get(w.slot);
    if (load === undefined || load.ask !== w.ask) return 'stale';
    // A slot past the array waits for its grow's swap.
    if (!s.pool.writable(w.slot)) return 'blocked';
    const bytes = s.pool.writeRows(renderer, w.slot, w.level, w.data, row, rows);
    if (row + rows < w.rows) return bytes;
    this.uploads++;
    this.recent.push(now);
    this.mark(s, w.key);
    load.writesLeft--;
    this.settleLoad(s, w.slot, load);
    return bytes;
  }

  /** The arrays let go (the page's draws went, or the slot size changed). */
  dispose(): void {
    for (const map of VOXEL_TEXTURE_MAPS) {
      const s = this.maps[map];
      s.pool.dispose();
      s.residency.clear();
      s.loads.clear();
      this.writes.clear(map);
    }
  }
}
