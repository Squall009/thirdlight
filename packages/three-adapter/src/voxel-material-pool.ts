/**
 * The voxel material pool: what the voxel surfaces draw their texture sets
 * from, streamed by distance. Four arrays (voxel-map-pool.ts): the albedo
 * (with height), normal and ORM at the level's slot size, and the albedo
 * again at a quarter of that edge. Two slot classes for the albedo
 * (voxel-material-levels.ts): every texture holding any slot holds a
 * quarter one (the base: what the far shade, and the near surface past the
 * near distance, read), and the nearest that fit are promoted to a full slot
 * of each map; how many of each from the tier's memory, at most the
 * device's array layers; never from how many materials the project has.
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
 * Each frame the materials the drawn chunks hold are read (with nothing on
 * its way into the arrays, a few times a second), their albedo
 * textures ranked by distance from the eye's path ahead (travel fetches what
 * lies ahead first, voxel-material-residency.ts), and the class plan made over
 * that ranking; then one residency an array says which textures go into which
 * slots: the quarter class's planned textures, the full albedo's, and the
 * normal and ORM textures of the sides whose albedo is full. A slot whose
 * texture the plan no longer gives that class is freed at once (a demotion:
 * the table drops to the quarter slot, nothing copied). A full slot is filled
 * as far as the quarter one it stands for, and its finer levels are read as
 * the eye comes near enough for a picture to show them
 * (voxel-material-sight.ts), nearest first: they are fifteen sixteenths of
 * its bytes, and most of what is drawn is never seen from so close. What a
 * slot holds it keeps. A texture is read
 * from its file (voxel-slot-files.ts: the KTX2 as stored, transcoded by the
 * page's decoder in its workers), a part at a time from its smallest levels
 * (at once, and many beside each other, while a scene comes in that nobody sees yet),
 * and written by the write queue (voxel-material-writes.ts: every set's tail
 * before any larger level, the quarter slots before the full ones, nearest
 * first, in row bands within the frame's upload bytes).
 * The material table points at a slot with the slot's detail limit (the
 * finest level written): a quarter slot sharpens as its levels arrive; a full
 * albedo slot is pointed at once its first load is in (a promotion never
 * draws blurrier than the quarter it replaces). A texture with no slot points
 * at nothing: the albedo then draws the material's colour times the
 * texture's mean colour (voxel-material-means.ts: known for every texture
 * named from its file's smallest levels, without a slot), the normal flat and
 * the ORM its side's mean ORM.
 *
 * A pool too small for the near field (its quarter slots past the memory or
 * the device's layers) draws the rest from their means: a count in the stats
 * (`overflow`), never a failure. A file that cannot take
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
import { VOXEL_TEXTURE_MAPS, voxelArrayLayers } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';

import { decodeKtx2, decodeKtx2Rgba } from './ktx2';
import type { VolumeBounceMeans } from './voxel-light-volume-colours';
import { MEAN_UNKNOWN, VoxelMaterialMeans, type MeansPair } from './voxel-material-means';
import type { LevelCopyRenderer } from './region-texture';
import { VoxelMapPool } from './voxel-map-pool';
import { MaterialWrites, VOXEL_TAIL_EDGE, type BandResult, type MaterialWrite } from './voxel-material-writes';
import { fullClassReach, MaterialClasses, secondsAhead, slotBytesAt, VOXEL_POOL_MAX_LAYERS, VOXEL_QUARTER_LEVELS, type ClassRoom } from './voxel-material-levels';
import { materialDistances, MaterialResidency, MaterialsDrawn, RESIDENCY_DEFAULTS, type ResidencyOptions, type ResidencyStats, type ResidencyUse } from './voxel-material-residency';
import { MaterialTiles, type PictureSight, type SightView } from './voxel-material-sight';
import { MAP_FILE_UNLISTED, openFile, readAtOnce, slotFileEdge, slotFilePlan, subsetOf, type DecodedLevels, type OpenFile, type SlotFilePlan, type SlotFileRefusal, type SlotLevels, type VoxelMapFile } from './voxel-slot-files';
import { VOXEL_LAYER_NO_HEIGHT, VOXEL_SLOT_STRIDE, type VoxelArrayId } from './voxel-surface-sets';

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
  /**
   * Bytes the four arrays may hold (absent: `slotsAt` sets at the slots' edge, each a full and a quarter slot's bytes).
   * The class plan spends it.
   */
  readonly budgetBytes?: number;
  /** The device's array layers: the most slots either class holds (absent: {@link VOXEL_POOL_MAX_LAYERS}). */
  readonly maxLayers?: number;
  /** The device refused an array's memory (made or grown): the page stops its memory scale (the pool keeps what it holds). */
  readonly outOfMemory?: () => void;
}

/**
 * Ms a slot's load may go without progress (its file read, a part decoded), nor any before it, before it is let go and
 * asked again after a back-off.
 */
export const VOXEL_LOAD_STALL_MS = 30_000;

/**
 * Loads at once, an array, while a scene comes in unseen. The start waits for its near textures, and each step of a
 * load (its file read, its levels decoded, then written) waits for the page to be between two frames: with a few at a
 * time the transcoders stand idle through most of every frame. Enough that they have work through a long one.
 */
export const UNSEEN_LOADS = 32;

/** Slots sharpened at once, an array, beside its loads, while someone looks on: a finest level is as many bytes as eight pictures send. */
const SEEN_SHARPENS = 1;
/** Maximum metres ahead of fast movement (freefall) to pre-sharpen voxel materials when per-box frustum sight is active. */
const SHARPEN_AHEAD_MAX_M = 24;

/** A map's counts. */
export interface VoxelMapPoolStats extends ResidencyStats {
  /** Textures refused a slot, by why. */
  readonly refused: Readonly<Partial<Record<SlotFileRefusal, number>>>;
  /** Bytes the map's array holds on the GPU. */
  readonly bytes: number;
}

/** The pool's counts for diagnostics. */
export interface VoxelMaterialPoolStats {
  /** Full slots a map at most, and their edge now (0: no file opened yet); the arrays made again at a larger edge since the pool was made. */
  readonly slots: number;
  readonly slotEdge: number;
  readonly remakes: number;
  /** Textures the plan gives a quarter slot (the full ones among them), and a full set of slots. */
  readonly quarterPlanned: number;
  readonly fullPlanned: number;
  /** Summed over the three full maps: textures resident, used by the drawn chunks, wanted. */
  readonly resident: number;
  readonly used: number;
  readonly wanted: number;
  /** Textures wanted and not whole, summed over the four arrays (a quarter slot still filling is one). */
  readonly misses: number;
  /** Albedo textures used within the near distance that hold no slot (past the quarter class's memory or layers): drawn from their means. */
  readonly overflow: number;
  /** Level writes in the last second, and since the pool was made, with their bytes. */
  readonly uploadsPerSecond: number;
  readonly uploads: number;
  readonly uploadBytes: number;
  /** Row bands written since the pool was made (a level written whole in one frame is one band). */
  readonly bands: number;
  /** Frames a map's array spent copying its old layers into a larger one, summed over the maps (0: never grown). */
  readonly growSteps: number;
  /** Textures promoted to the full class (their full albedo load begun) and demoted from it (its slots freed), since the pool was made. */
  readonly promotions: number;
  readonly demotions: number;
  /** Loads that brought a filled slot finer levels, since the pool was made; and the full slots filled, by the finest level each holds. */
  readonly sharpened: number;
  readonly levels: readonly number[];
  /** Bytes of the four arrays on the GPU. */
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
  /** The full class's maps, and the quarter albedo's. */
  readonly maps: Readonly<Record<VoxelTextureMap, VoxelMapPoolStats>>;
  readonly quarter: VoxelMapPoolStats;
}

/**
 * A material's table values: by map its wall, floor and ceiling full-class layer values, and the quarter albedo's; its
 * sides' albedo means (linear rgb) and ORM means (AO, roughness, metalness, glow mask; null: unknown or none).
 */
export interface VoxelSlotValues {
  readonly layers: Readonly<Record<VoxelTextureMap, readonly [number, number, number]>>;
  readonly quarter: readonly [number, number, number];
  readonly means: readonly [readonly number[] | null, readonly number[] | null, readonly number[] | null];
  readonly ormMeans: readonly [readonly number[] | null, readonly number[] | null, readonly number[] | null];
}

/** A texture refused a slot, and why. */
export interface VoxelRefusedTexture {
  readonly map: VoxelTextureMap;
  readonly texture: string;
  readonly reason: SlotFileRefusal;
}

/**
 * A slot's load: whether it brings finer levels to a slot that is drawn from, whether its file is still being read
 * (opened, its parts decoded), its levels queued and not yet written, and when it last made progress (the page's clock).
 */
interface Load {
  readonly key: number;
  readonly ask: number;
  readonly sharpens: boolean;
  reading: boolean;
  writesLeft: number;
  progressAt: number;
}

/** How near a texture of an array lies, and the finest levels of its slot the pictures show of it from there: what it is filled to first, and in the end. */
interface Seen {
  metres: number;
  first: number;
  whole: number;
}

/** A filled slot that is to hold more: its texture, how near that lies, and the levels to bring. */
interface Blurred {
  readonly key: number;
  readonly metres: number;
  readonly levels: SlotLevels;
}

/** One array's pool, residency, texture keys and loads: a map's full slots, or the albedo's quarter ones. */
class MapState {
  readonly keys = new Map<string, number>();
  readonly ids: string[] = [];
  readonly plans = new Map<number, SlotFilePlan>();
  readonly refused = new Map<number, SlotFileRefusal>();
  /** By texture key, the voxel ids naming it for this map (whose table values follow its slot). */
  readonly users = new Map<number, number[]>();
  /** By voxel id, its non-refused texture keys for this map (rebuilt in {@link index}, updated in {@link excludeKey}). */
  private readonly keysByMaterial = new Map<number, number[]>();
  readonly loads = new Map<number, Load>();
  /** By texture key, what is seen of it; the level every slot is filled to whatever is; and the levels the table skips at the top. */
  private readonly seen: Seen[] = [];
  private base = 0;
  private skips = 0;
  /** Textures whose finer levels did not come: when those are asked for again (the page's clock, ms). */
  readonly later = new Map<number, number>();
  residency: MaterialResidency;
  pool: VoxelMapPool;

  constructor(
    /** The array: a map's full slots, or `quarter` (the albedo's). */
    readonly id: VoxelArrayId,
    /** The map its textures are files of. */
    readonly map: VoxelTextureMap,
    /** Levels its slots sit below the pool's slot edge (0, or {@link VOXEL_QUARTER_LEVELS}). */
    private readonly shift: number,
    edge: number,
    opts: ResidencyOptions,
    /** Whether the textures' edges are known before they are read (Play, exports): the array is made once at the count named, never grown ahead. */
    private readonly known: boolean,
    /** The device could not allocate one of its arrays (a WebGPU out-of-memory error). */
    private readonly outOfMemory?: () => void,
  ) {
    this.pool = this.made(edge, opts.slots);
    this.residency = new MaterialResidency(opts);
  }

  private made(edge: number, slots: number): VoxelMapPool {
    return new VoxelMapPool(this.id, this.edgeAt(edge), slots, { growAhead: !this.known, ...(this.outOfMemory !== undefined ? { refused: this.outOfMemory } : {}) });
  }

  /** Its slots' edge at the pool's slot edge `edge`. */
  private edgeAt(edge: number): number {
    return Math.max(1, Math.max(1, edge) >>> this.shift);
  }

  /** Levels the table may skip at the top of its slots under a cap of `cap` levels of the pool's slot edge. */
  capOf(cap: number): number {
    return Math.max(0, cap - this.shift);
  }

  /**
   * The slots' edge first known (no load has opened its file, nothing is written): the array made at it, the slots
   * grown to its count, every slot and load kept.
   */
  first(edge: number, slots: number): void {
    this.pool = this.made(edge, slots);
    this.residency.grow(slots);
  }

  /** Where the names are known, the array not made yet is made at the count of textures named for this map (at most the slots). */
  sizeFirst(): void {
    if (this.known && this.pool.texture === null) this.pool.firstLayers = Math.max(1, Math.min(this.pool.slots, this.users.size));
  }

  /** The array let go and made again at a larger edge and its slot count: every slot empty, every load and plan dropped (refusals kept). */
  remake(edge: number, opts: ResidencyOptions): void {
    this.pool.dispose();
    this.pool = this.made(edge, opts.slots);
    this.residency = new MaterialResidency(opts);
    this.loads.clear();
    this.plans.clear();
    this.later.clear();
  }

  /**
   * What is seen of its textures is told anew ({@link sees}): of each as much as every slot is filled to (`base`), as
   * from `metres` away, until something says more. The table skips the finest `skips` levels: none of those is read.
   */
  look(base: number, metres: number, skips: number): void {
    this.base = base;
    this.skips = skips;
    for (let k = 0; k < this.ids.length; k++) {
      const s = (this.seen[k] ??= { metres: 0, first: 0, whole: 0 });
      s.metres = metres;
      s.first = s.whole = base;
    }
  }

  /** A material drawn so near that the pictures show these levels of its textures: at first, and in the end. */
  sees(material: number, metres: number, first: number, whole: number): void {
    for (const k of this.keysFor(material)) {
      const s = this.seen[k]!;
      s.metres = Math.min(s.metres, metres);
      s.first = Math.min(s.first, first);
      s.whole = Math.min(s.whole, whole);
    }
  }

  /** The finest level that is read for as much as is seen of a texture. */
  private finest(k: number, seen: 'first' | 'whole'): number {
    return Math.min(Math.max(this.seen[k]?.[seen] ?? 0, this.skips), this.pool.levels - 1);
  }

  /** What an empty slot's load brings: all that is seen of its texture, or `slowly` no more than every slot holds, for it is drawn from once that is in. */
  filling(k: number, slowly: boolean): SlotLevels {
    return { finest: Math.max(this.finest(k, 'first'), slowly ? Math.min(this.base, this.pool.levels - 1) : 0), held: Infinity };
  }

  /** The nearest texture whose filled slot holds less than is seen of it (null: none; one on its way, or put off, is none). */
  blurred(seen: 'first' | 'whole', now: number): Blurred | null {
    let best: Blurred | null = null;
    for (let k = 0; k < this.seen.length; k++) {
      const { metres } = this.seen[k]!;
      if (metres >= (best?.metres ?? Infinity)) continue;
      const slot = this.residency.residentSlot(k);
      const plan = this.plans.get(k);
      if (slot === null || plan === undefined || this.loads.has(slot) || now < (this.later.get(k) ?? 0)) continue;
      const held = this.pool.limitOf(slot);
      const finest = this.finest(k, seen);
      if (held > Math.max(finest, plan.finest)) best = { key: k, metres, levels: { finest, held } };
    }
    return best;
  }

  /** Its loads that sharpen a filled slot. */
  get sharpens(): number {
    let n = 0;
    for (const l of this.loads.values()) if (l.sharpens) n += 1;
    return n;
  }

  /** Bytes one of its slots reserves (its whole chain), estimated at one byte a texel until its format is known. */
  get slotBytes(): number {
    return this.pool.slotBytes || slotBytesAt(this.pool.edge);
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
   * slot. `cap` is the finest level the table may point at (a quality level of smaller slots drawing from larger ones);
   * `whole`: only once its slot's load is done (a promotion's full albedo).
   */
  value(texture: string | undefined, cap = 0, whole = false): number {
    if (texture === undefined) return -1;
    const k = this.keys.get(texture);
    if (k === undefined || this.refused.has(k)) return -1;
    const slot = whole ? this.residency.residentSlot(k) : this.residency.slotFor(k);
    if (slot === null) return -1;
    const limit = this.pool.limitOf(slot);
    if (limit >= this.pool.levels) return -1;
    return slot + VOXEL_SLOT_STRIDE * Math.max(limit, Math.min(cap, this.pool.levels - 1)) + (this.plans.get(k)?.noHeight === true ? VOXEL_LAYER_NO_HEIGHT : 0);
  }

  /** The voxel ids naming each texture for this map, from the records' sets. */
  index(faces: ReadonlyMap<number, VoxelMaterialFaces>): void {
    this.users.clear();
    this.keysByMaterial.clear();
    for (const [m, f] of faces) {
      let keys: number[] | undefined;
      for (const set of f) {
        const t = set?.[this.map];
        if (t === undefined) continue;
        const k = this.key(t);
        const list = this.users.get(k);
        if (list === undefined) this.users.set(k, [m]);
        else if (!list.includes(m)) list.push(m);
        if (this.refused.has(k)) continue;
        if (keys === undefined) {
          keys = [k];
          this.keysByMaterial.set(m, keys);
        } else if (!keys.includes(k)) keys.push(k);
      }
    }
  }

  /** Cached non-refused texture keys for a material on this map. */
  keysFor(material: number): readonly number[] {
    return this.keysByMaterial.get(material) ?? EMPTY_KEYS;
  }

  /** Drops a newly refused key from every material's cached list so hot ranking stays allocation-free. */
  excludeKey(key: number): void {
    for (const m of this.users.get(key) ?? EMPTY_KEYS) {
      const keys = this.keysByMaterial.get(m);
      if (keys === undefined) continue;
      const i = keys.indexOf(key);
      if (i >= 0) keys.splice(i, 1);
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

  /** Whether a key is settled for the ready flag: as sharp as it is seen at first, refused, waiting to retry, or not wanted (its class past the memory). */
  settled(k: number, now: number): boolean {
    if (this.refused.has(k) || this.residency.waiting(k) || !this.residency.wanted(k)) return true;
    const slot = this.residency.residentSlot(k);
    const plan = this.plans.get(k);
    return slot !== null && plan !== undefined && (now < (this.later.get(k) ?? 0) || this.pool.limitOf(slot) <= Math.max(plan.finest, this.finest(k, 'first')));
  }
}

/** Ms of the recent-uploads window (uploads a second). */
const UPLOAD_WINDOW_MS = 1000;
/**
 * With nothing new in the arrays, what goes where stays as it is for so long (ms): it follows from the place of every
 * surface drawn, and a runner goes less than half a metre meanwhile. An eye further away than that (m) is at another camera.
 */
const REST_MS = 60;
const REST_M = 1;
const EMPTY_KEYS: readonly number[] = [];

/** What goes where in the arrays, as it was last worked out: when, seen from where, and whether no load has come to its end since. */
class WorkedOut {
  /** (False from whatever changes what would come out.) */
  still = false;
  /** A near texture had neither a slot nor a mean. */
  meanMissing = false;
  private ms = -Infinity;
  private eye: readonly number[] = [0, 0, 0];

  now(eye: readonly number[], ms: number, still: boolean): void {
    this.ms = ms;
    this.eye = [...eye];
    this.still = still;
  }

  /** Whether it holds at `ms` for a frame seen from `eye`. */
  holds(eye: readonly number[], ms: number): boolean {
    if (!this.still || frameArbiter.unseen || !(ms >= this.ms && ms - this.ms < REST_MS)) return false;
    return Math.hypot(...eye.map((v, a) => v - this.eye[a]!)) < REST_M;
  }
}

export class VoxelMaterialPool {
  /** The full class's arrays, a map each, and the quarter albedo's; all four in {@link states}. */
  private readonly maps: Record<VoxelTextureMap, MapState>;
  private readonly quarter: MapState;
  private readonly states: readonly MapState[];
  /** Each ranked albedo texture's slot class (keyed by the quarter array's keys). */
  private readonly classes = new MaterialClasses();
  private readonly drawn = new MaterialsDrawn();
  /** Reused scratch containers for per-frame ranking, class planning, and residency updates. */
  private readonly frameScratch = {
    orderKeys: [] as number[],
    classSetPool: [] as { key: number; distance: number; filled: boolean }[],
    classSets: [] as { key: number; distance: number; filled: boolean }[],
    meanRank: [] as string[],
    planned: [] as number[],
    room: { budgetBytes: 0, quarterBytes: 0, fullBytes: 0, maxLayers: 0, fullMaxLayers: 0, reachMetres: 0, quarterLayers: 0, fullLayers: 0 },
  };
  private overflow = 0;
  /** The decoded levels waiting to be written, every map. */
  private readonly writes = new MaterialWrites();
  private residencyOpts: ResidencyOptions;
  /** The slots' edge now (0: no file opened yet) and their count a map. */
  private edge = 0;
  private slots: number;
  private faces: ReadonlyMap<number, VoxelMaterialFaces> = new Map();
  private readonly tiles = new MaterialTiles();
  /** Every named albedo's mean colour, read once from its file's smallest levels. */
  readonly means: VoxelMaterialMeans;
  private bounce: VolumeBounceMeans | null = null;
  private ask = 0;
  /** The load that came on last, and when (the page's clock): what was asked after it waits its turn behind it. */
  private moved = { ask: 0, at: -Infinity };
  /** What it did since it was made ({@link VoxelMaterialPoolStats}). */
  private readonly counts = { remakes: 0, stalls: 0, uploads: 0, uploadBytes: 0, growSteps: 0, promotions: 0, demotions: 0, sharpened: 0, missMs: 0, meanColourMs: 0 };
  private readonly recent: number[] = [];
  private lastNow: number | null = null;
  private now = 0;
  /** The eye at the last frame (where a write whose texture no use ranks is placed). */
  private eye: readonly number[] = [0, 0, 0];
  private readyNow = false;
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
  private readonly worked = new WorkedOut();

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
    const known = opts.edgeOf !== undefined;
    const refused = opts.outOfMemory;
    this.maps = Object.fromEntries(VOXEL_TEXTURE_MAPS.map((map) => [map, new MapState(map, map, 0, opts.slotEdge, this.residencyOpts, known, refused)])) as Record<VoxelTextureMap, MapState>;
    this.quarter = new MapState('quarter', 'albedo', VOXEL_QUARTER_LEVELS, opts.slotEdge, this.quarterOpts, known, refused);
    this.states = [...VOXEL_TEXTURE_MAPS.map((m) => this.maps[m]), this.quarter];
  }

  /** The quarter class's residency: as many slots as the device's layers (the plan says how many are wanted). */
  private get quarterOpts(): ResidencyOptions {
    return { ...this.residencyOpts, slots: this.maxLayers };
  }

  private get maxLayers(): number {
    return Math.max(2, this.opts.maxLayers ?? VOXEL_POOL_MAX_LAYERS);
  }

  /** The memory the four arrays may hold (see {@link VoxelMaterialPoolOptions.budgetBytes}). */
  private get budget(): number {
    if (this.opts.budgetBytes !== undefined) return this.opts.budgetBytes;
    const edge = this.edge > 0 ? this.edge : this.opts.slotEdge;
    return this.opts.slotsAt(edge) * (VOXEL_TEXTURE_MAPS.length * slotBytesAt(edge) + slotBytesAt(Math.max(1, edge >>> VOXEL_QUARTER_LEVELS)));
  }

  /** An array's state by its id. */
  private stateOf(id: VoxelArrayId): MapState {
    return id === 'quarter' ? this.quarter : this.maps[id];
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
    if (this.written && this.opts.remakeAfterWrite === false) return false;
    const first = this.edge === 0;
    this.edge = edge;
    this.worked.still = false;
    // At the first edge the slots only grow (the count began at the largest edge's): what is assigned stays.
    this.slots = first ? Math.max(this.slots, this.opts.slotsAt(edge)) : this.opts.slotsAt(edge);
    this.residencyOpts = { ...this.residencyOpts, slots: this.slots };
    for (const s of this.states) {
      const opts = s === this.quarter ? this.quarterOpts : this.residencyOpts;
      if (first) s.first(edge, opts.slots);
      else {
        s.remake(edge, opts);
        this.writes.clear(s.id);
      }
    }
    this.markAll();
    if (first) return false;
    this.counts.remakes++;
    return true;
  }

  /** The slots' edge now (0: no file opened yet). */
  get slotEdge(): number {
    return this.edge;
  }

  /** Whether any level was written (the arrays exist and are drawn from). */
  get written(): boolean {
    return this.counts.uploads > 0;
  }

  /** Bytes the four arrays hold on the GPU (a grow's old and new both). */
  get bytes(): number {
    return this.states.reduce((n, s) => n + s.pool.bytes, 0);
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
  retarget(slotEdge: number, slotsAt: (edge: number) => number, budgetBytes?: number, maxLayers?: number): void {
    this.opts = { ...this.opts, slotEdge, slotsAt, ...(budgetBytes !== undefined ? { budgetBytes } : {}), ...(maxLayers !== undefined ? { maxLayers } : {}) };
    if (this.edge === 0) return;
    this.quarter.residency.grow(this.maxLayers);
    const slots = slotsAt(this.edge);
    if (slots <= this.slots) return;
    this.slots = slots;
    this.worked.still = false;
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
    this.worked.still = false;
  }

  /** Whether every wanted texture of every array has its tail written (a pool filling beside another may be drawn). */
  tailsIn(): boolean {
    return this.looked && this.states.every((s) => s.tailsIn());
  }

  /** Each array: a map's full slots, and `quarter` the albedo's (absent until its first file's format is known). */
  get textures(): Partial<Record<VoxelArrayId, NonNullable<VoxelMapPool['texture']>>> {
    const out: Partial<Record<VoxelArrayId, NonNullable<VoxelMapPool['texture']>>> = {};
    for (const s of this.states) {
      const t = s.pool.texture;
      if (t !== null) out[s.id] = t;
    }
    return out;
  }

  /**
   * The voxel ids' sets drawn from now (the records changed), and the largest tile each is laid in (metres; absent: not
   * known, so nothing says how sharp one is seen). Slots stay with their textures: a record edit flushes nothing.
   */
  setFaces(faces: ReadonlyMap<number, VoxelMaterialFaces>, tiles?: (material: number) => number): void {
    this.faces = faces;
    this.tiles.lay(faces.keys(), tiles ?? null);
    this.worked.still = false;
    this.bounce = null;
    for (const s of this.states) s.index(faces);
    this.markAll();
    // The named files' edges where the host knows them: the slots sized before any is read.
    const edgeOf = this.opts.edgeOf;
    if (edgeOf !== undefined) {
      let widest = 0;
      for (const map of VOXEL_TEXTURE_MAPS) for (const t of this.maps[map].ids) if (this.maps[map].users.has(this.maps[map].keys.get(t)!)) widest = Math.max(widest, edgeOf(map, t) ?? 0);
      this.namedWidest = widest;
      this.fit(widest, true);
      for (const s of this.states) s.sizeFirst();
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

  /**
   * A voxel id's table values (null: it has no set: its flat look). A full albedo slot is given once whole (the table
   * switches to it at its last band); the normal and ORM as they sharpen (read only beside a full albedo).
   */
  values(material: number): VoxelSlotValues | null {
    const f = this.faces.get(material);
    if (f === undefined) return null;
    const cap = this.cap;
    const side = (s: MapState): [number, number, number] => [0, 1, 2].map((i) => s.value(f[i]?.[s.map], s.capOf(cap), s === this.maps.albedo)) as [number, number, number];
    const layers = { albedo: side(this.maps.albedo), normal: side(this.maps.normal), orm: side(this.maps.orm) };
    const means = [0, 1, 2].map((i) => {
      const t = f[i]?.albedo;
      return t === undefined ? null : (this.means.colour(t) ?? MEAN_UNKNOWN);
    }) as unknown as VoxelSlotValues['means'];
    const ormMeans = [0, 1, 2].map((i) => {
      const set = f[i];
      return set?.albedo === undefined || set.orm === undefined ? null : this.means.orm({ albedo: set.albedo, orm: set.orm });
    }) as unknown as VoxelSlotValues['ormMeans'];
    return { layers, quarter: side(this.quarter), means, ormMeans };
  }

  /** Textures refused a slot (the page names them in Problems), each once (the albedo's two classes read one file). */
  refused(): VoxelRefusedTexture[] {
    const out = new Map<string, VoxelRefusedTexture>();
    for (const s of this.states) for (const [k, reason] of s.refused) out.set(`${s.map}\u0000${s.ids[k]!}`, { map: s.map, texture: s.ids[k]!, reason });
    return [...out.values()];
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
   * and up to `uploadBytes` of levels written (at least one band). `now` is the page's clock (ms); `sight`: what the
   * pictures drawn show (null: nothing says, and every slot is filled whole).
   */
  frame(renderer: LevelCopyRenderer | null, eye: readonly number[], velocity: readonly number[], uses: readonly ResidencyUse[], now: number, uploadBytes: number, sight: PictureSight | null = null, views: readonly SightView[] | null = null): void {
    const dt = this.lastNow === null ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.now = now;
    this.eye = eye;
    if (this.states.some((s) => s.residency.misses > 0)) this.counts.missMs += dt;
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
    const planned = this.means.waiting > 0 || !this.worked.holds(eye, now);
    if (planned) {
      this.plan(eye, velocity, uses, now, sight, views);
      this.worked.now(eye, now, renderer !== null && this.means.waiting === 0);
    }
    if (this.worked.meanMissing) this.counts.meanColourMs += dt;
    if (renderer !== null) {
      this.looked = true;
      for (const s of this.states) {
        const step = s.pool.step(renderer, s.residency.highestSlot());
        if (step !== 'idle') this.counts.growSteps++;
        // The grown array is drawn from now: every surface given it.
        if (step === 'swapped') this.changed = true;
      }
      this.writes.focus(eye);
      this.upload(renderer, uploadBytes, now);
    }
    if (planned || !this.worked.still) this.readyNow = this.nearSettled(now) && this.refusedNearSettled(eye, uses);
  }

  /** What goes where from now on: the classes over the ranked uses, each array's slots given and taken, their loads begun, and those that are to be sharper. */
  private plan(eye: readonly number[], velocity: readonly number[], uses: readonly ResidencyUse[], now: number, sight: PictureSight | null, views: readonly SightView[] | null): void {
    const q = this.quarter;
    const full = this.maps.albedo;
    const near = this.opts.nearMetres;
    const { unseen } = frameArbiter;
    // Behind a loading screen, once what it waits for is in, what lies farther comes as well, and what is not drawn yet
    // (its slots as every slot is filled: of a game's whole ground and walls a few pictures' worth of bytes): later it
    // would come while someone looks on, all of it at once where a match lands in the middle of a city.
    const ahead = unseen && this.readyNow;
    const speed = Math.hypot(velocity[0] ?? 0, velocity[1] ?? 0, velocity[2] ?? 0);
    const edge = this.edge > 0 ? this.edge : this.opts.slotEdge;
    const within = this.tiles.finerWithin(VOXEL_QUARTER_LEVELS, edge, sight);
    const aheadS = secondsAhead(speed);
    const sharpenS = views !== null && views.length > 0 && speed > 0 ? Math.min(aheadS, SHARPEN_AHEAD_MAX_M / speed) : aheadS;
    // Each unique material's distance to the eye's path, computed once and shared across all four map residencies.
    const drawn = materialDistances(eye, velocity, q.residency.opts.lookAheadSeconds, uses, within === null ? null : { metres: within, seconds: sharpenS, views });
    const mats = this.drawn.after(drawn, ahead && within !== null ? this.faces.keys() : null);
    // What is seen of each texture: of the drawn surface that wears it nearest to them. With nothing to go by, all there is.
    for (const s of this.states) s.look(within === null || s === q ? 0 : VOXEL_QUARTER_LEVELS, within === null ? 0 : Infinity, s.capOf(this.cap));
    if (mats.closePx !== undefined) {
      for (const [m, px] of mats.closePx) {
        const metres = mats.close.get(m) ?? Infinity;
        const levels = this.tiles.seenPx(m, edge, px.first, px.whole);
        const first = Number.isFinite(levels.first) ? levels.first : VOXEL_QUARTER_LEVELS;
        const whole = Number.isFinite(levels.whole) ? levels.whole : VOXEL_QUARTER_LEVELS;
        for (const map of VOXEL_TEXTURE_MAPS) this.maps[map].sees(m, metres, first, whole);
      }
    } else {
      for (const [m, metres] of mats.close) {
        const { first, whole } = this.tiles.seen(m, edge, metres, sight!);
        for (const map of VOXEL_TEXTURE_MAPS) this.maps[map].sees(m, metres, first, whole);
      }
    }
    const rank = q.residency.rankFromMaterials(mats, (m) => q.keysFor(m));
    const orderKeys = this.frameScratch.orderKeys;
    orderKeys.length = 0;
    for (const k of rank.keys()) orderKeys.push(k);
    orderKeys.sort((a, b) => rank.get(a)! - rank.get(b)! || a - b);
    const classSets = this.frameScratch.classSets;
    classSets.length = orderKeys.length;
    for (let i = 0; i < orderKeys.length; i++) {
      const key = orderKeys[i]!;
      let entry = this.frameScratch.classSetPool[i];
      if (entry === undefined) {
        entry = { key, distance: 0, filled: false };
        this.frameScratch.classSetPool[i] = entry;
      }
      entry.key = key;
      entry.distance = rank.get(key)!;
      const whole = full.keys.get(q.ids[key]!);
      entry.filled = whole !== undefined && full.residency.residentSlot(whole) !== null;
      classSets[i] = entry;
    }
    const reach = ahead ? Infinity : fullClassReach(speed);
    this.classes.plan(classSets, this.room(reach));
    let overflow = 0;
    let meanMissing = false;
    for (let i = 0; i < classSets.length; i++) {
      const entry = classSets[i]!;
      if (entry.distance > near) break;
      if (this.classes.classOf(entry.key) === 'mean') overflow++;
      if (!meanMissing && q.value(q.ids[entry.key]) < 0) meanMissing = true;
    }
    this.overflow = overflow;
    this.worked.meanMissing = meanMissing;
    const inFlight = Math.max(q.residency.opts.inFlight, unseen ? UNSEEN_LOADS : 0);
    for (let i = 0; i < this.states.length; i++) {
      const s = this.states[i]!;
      this.letStalled(s, now);
      const count = s === q ? this.classes.quarterCount : this.classes.fullCount;
      let plan;
      if (s === q) {
        for (let j = 0; j < orderKeys.length; j++) {
          const k = orderKeys[j]!;
          if (this.classes.classOf(k) === 'mean') rank.delete(k);
        }
        plan = s.residency.updateRanked(rank, now, count, true, inFlight);
      } else {
        plan = s.residency.updateFromMaterials(mats, (m) => this.planned(s, m), now, count, true, inFlight);
      }
      // Each array may hold its class's planned slots (never fewer than its layers): the classes' memory together. A
      // slot held past that count (a lower one freed by a refusal or a demotion) still gets its layer: an array made
      // or grown now never leaves a held slot outside it.
      s.pool.setCeiling(Math.max(count, s.residency.highestSlot() + 1));
      const dropped = plan.evicted;
      for (let j = 0; j < dropped.length; j++) {
        const e = dropped[j]!;
        this.drop(s, e.slot);
        this.mark(s, e.set);
      }
      for (let j = 0; j < plan.load.length; j++) {
        const l = plan.load[j]!;
        this.start(s, l.set, l.slot, s.filling(l.set, !unseen));
      }
      if (s === this.maps.albedo) {
        this.counts.promotions += plan.load.length;
        this.counts.demotions += dropped.length;
      }
    }
    this.sharpen(unseen ? UNSEEN_LOADS : SEEN_SHARPENS, now);
    // The means the drawn materials name are read before every other waiting, nearest first (the albedos' ranking).
    if (this.means.waiting > 0) {
      this.means.ask(this.pairsOf(mats.distances.keys()), now);
      const meanRank = this.frameScratch.meanRank;
      meanRank.length = orderKeys.length;
      for (let i = 0; i < orderKeys.length; i++) meanRank[i] = q.ids[orderKeys[i]!]!;
      this.means.rank(meanRank, now);
    }
  }

  /**
   * Filled slots that hold less than is seen of their textures given their finer levels, the nearest first and `most` at
   * once an array; and with nothing on its way any more, one after the other, those seen sharper still in the pictures' corners.
   */
  private sharpen(most: number, now: number): void {
    const maps = VOXEL_TEXTURE_MAPS.map((map) => this.maps[map]);
    const bring = (s: MapState, b: Blurred): void => this.start(s, b.key, s.residency.residentSlot(b.key)!, b.levels, true);
    for (const s of maps) {
      for (let n = s.sharpens; n < most; n++) {
        const b = s.blurred('first', now);
        if (b === null) break;
        bring(s, b);
      }
    }
    if (this.states.some((s) => s.loads.size > 0)) return;
    const [next] = maps.flatMap((s) => {
      const b = s.blurred('whole', now);
      return b === null ? [] : [{ s, b }];
    }).sort((a, b) => a.b.metres - b.b.metres);
    if (next !== undefined) bring(next.s, next.b);
  }

  /**
   * Each near texture settled at its planned class. A near albedo not drawn from a quarter slot (past the class's
   * memory or layers, waiting to retry, refused) settles once its mean is known: never ready over a fallback drawn
   * without its mean.
   */
  private nearSettled(now: number): boolean {
    for (const s of this.states) for (const k of s.residency.near()) if (!s.settled(k, now)) return false;
    const q = this.quarter;
    for (const entry of this.frameScratch.classSets) {
      if (entry.distance > this.opts.nearMetres) break;
      const id = q.ids[entry.key]!;
      if (q.value(id) < 0 && !this.means.settled(id)) return false;
    }
    return true;
  }

  /**
   * What the class plan is given: the memory, a slot of each class, the device's layers (no more than an array the
   * device refused to grow holds, nor than one array's bytes allow), the arrays' layers held, and how near a full set is asked for.
   */
  private room(reach: number): ClassRoom {
    let fullBytes = 0;
    let maxLayers = Math.min(this.maxLayers, voxelArrayLayers(this.quarter.slotBytes));
    let fullMaxLayers = maxLayers;
    let fullLayers = 0;
    for (let i = 0; i < VOXEL_TEXTURE_MAPS.length; i++) {
      const s = this.maps[VOXEL_TEXTURE_MAPS[i]!];
      fullBytes += s.slotBytes;
      fullMaxLayers = Math.min(fullMaxLayers, voxelArrayLayers(s.slotBytes));
      const lim = s.pool.layerLimit;
      if (lim !== null && lim < maxLayers) maxLayers = lim;
      if (s.pool.reserved > fullLayers) fullLayers = s.pool.reserved;
    }
    const qLim = this.quarter.pool.layerLimit;
    if (qLim !== null && qLim < maxLayers) maxLayers = qLim;
    const r = this.frameScratch.room;
    r.budgetBytes = this.budget;
    r.quarterBytes = this.quarter.slotBytes;
    r.fullBytes = fullBytes;
    r.maxLayers = maxLayers;
    r.fullMaxLayers = fullMaxLayers;
    r.reachMetres = reach;
    r.quarterLayers = this.quarter.pool.reserved;
    r.fullLayers = fullLayers;
    return r;
  }

  /** Whether every refused albedo a near use names has its mean known (the residency never ranks a refused texture). */
  private refusedNearSettled(eye: readonly number[], uses: readonly ResidencyUse[]): boolean {
    const s = this.quarter;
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

  /**
   * Loads gone {@link VOXEL_LOAD_STALL_MS} without progress (a read that never settles) let go: their slots free, asked
   * again after a back-off. Files are read and decoded in the order asked: one behind a load that came on waits its turn.
   */
  private letStalled(s: MapState, now: number): void {
    for (const [slot, load] of s.loads) {
      const since = Math.max(load.progressAt, this.moved.ask < load.ask ? this.moved.at : -Infinity);
      if (!load.reading || now - since < VOXEL_LOAD_STALL_MS) continue;
      this.counts.stalls++;
      this.fail(s, load.key, slot);
    }
  }

  /** How many full slots hold each level as their finest. */
  private filledTo(): number[] {
    const out: number[] = [];
    for (const map of VOXEL_TEXTURE_MAPS) {
      const { residency, pool } = this.maps[map];
      for (const slot of residency.resident().values()) {
        const level = pool.limitOf(slot);
        while (out.length <= level) out.push(0);
        out[level]! += 1;
      }
    }
    return out;
  }

  get stats(): VoxelMaterialPoolStats {
    while (this.recent.length > 0 && this.recent[0]! < this.now - UPLOAD_WINDOW_MS) this.recent.shift();
    const of = (s: MapState): VoxelMapPoolStats => {
      const refused: Partial<Record<SlotFileRefusal, number>> = {};
      for (const r of s.refused.values()) refused[r] = (refused[r] ?? 0) + 1;
      return { ...s.residency.stats, refused, bytes: s.pool.bytes };
    };
    const maps = Object.fromEntries(VOXEL_TEXTURE_MAPS.map((map) => [map, of(this.maps[map])])) as Record<VoxelTextureMap, VoxelMapPoolStats>;
    const sum = (k: 'resident' | 'used' | 'wanted' | 'misses'): number => VOXEL_TEXTURE_MAPS.reduce((n, m) => n + maps[m][k], 0);
    return {
      slots: this.slots,
      slotEdge: this.edge,
      quarterPlanned: this.classes.quarterCount,
      fullPlanned: this.classes.fullCount,
      resident: sum('resident'),
      used: sum('used'),
      wanted: sum('wanted'),
      misses: sum('misses') + this.quarter.residency.stats.misses,
      overflow: this.overflow,
      uploadsPerSecond: this.recent.length,
      ...this.counts,
      levels: this.filledTo(),
      bands: this.writes.bands,
      bytes: this.bytes,
      means: { known: this.means.read, waiting: this.means.waiting, ms: this.means.doneMs },
      ready: this.readyNow,
      maps,
      quarter: of(this.quarter),
    };
  }

  /**
   * The keys of a material's textures an array holds by the class plan: the quarter array its albedos planned any
   * class, a full array the textures of the sides whose albedo is planned the full class (a side with no albedo draws
   * its colour: none of its maps is read).
   */
  private planned(s: MapState, material: number): readonly number[] {
    const f = this.faces.get(material);
    if (f === undefined) return EMPTY_KEYS;
    const q = this.quarter;
    const out = this.frameScratch.planned;
    out.length = 0;
    for (let i = 0; i < f.length; i++) {
      const set = f[i];
      const t = set?.[s.map];
      const albedo = set?.albedo;
      if (t === undefined || albedo === undefined) continue;
      const a = q.keys.get(albedo);
      const c = a === undefined ? 'mean' : this.classes.classOf(a);
      if (c === 'mean' || (s !== q && c !== 'full')) continue;
      const k = s.key(t);
      if (!s.refused.has(k) && !out.includes(k)) out.push(k);
    }
    return out;
  }

  /** A slot let go: its load and pending writes dropped (a late result for it is ignored), nothing drawn from it. */
  private drop(s: MapState, slot: number): void {
    s.loads.delete(slot);
    this.writes.dropSlot(s.id, slot);
    s.pool.clear(slot);
  }

  private refuse(s: MapState, key: number, slot: number, reason: SlotFileRefusal): void {
    if (s.loads.get(slot)?.key !== key || this.putOff(s, key, slot)) return;
    this.drop(s, slot);
    s.refused.set(key, reason);
    s.excludeKey(key);
    s.residency.failed(key, slot, this.now);
    this.mark(s, key);
  }

  /** Whether a load that comes to nothing was to sharpen a filled slot: that stays as it is drawn, and its finer levels are asked for again much later. */
  private putOff(s: MapState, key: number, slot: number): boolean {
    this.worked.still = false;
    if (s.loads.get(slot)?.sharpens !== true) return false;
    s.loads.delete(slot);
    this.writes.dropSlot(s.id, slot);
    s.later.set(key, this.now + s.residency.opts.retryMaxMs);
    return true;
  }

  private fail(s: MapState, key: number, slot: number): void {
    if (s.loads.get(slot)?.key !== key || this.putOff(s, key, slot)) return;
    this.drop(s, slot);
    s.residency.failed(key, slot, this.now);
    this.mark(s, key);
  }

  /** A step of a load is done. */
  private came(load: Load): void {
    load.progressAt = this.now;
    this.moved.ask = load.ask;
    this.moved.at = this.now;
  }

  /** A texture's file opened for its slot, then its parts that hold `levels` read (see {@link readParts}): all at once where nobody sees the slot fill. */
  private start(s: MapState, key: number, slot: number, levels: SlotLevels, sharpens = false): void {
    const ask = ++this.ask;
    const load: Load = { key, ask, sharpens, reading: true, writesLeft: 0, progressAt: this.now };
    s.loads.set(slot, load);
    const live = (): boolean => s.loads.get(slot) === load;
    const unseen = frameArbiter.unseen;
    void (async () => {
      const src = await this.source.file(s.map, s.ids[key]!).catch(() => null);
      if (!live()) return;
      if (src === null) return this.fail(s, key, slot);
      // A file the host never lists draws flat (its mean white), never asked again.
      if (src === MAP_FILE_UNLISTED) return this.refuse(s, key, slot, 'missing');
      this.came(load);
      const f = await openFile(unseen ? readAtOnce(src, s.pool.edge, levels) : src).catch(() => null);
      if (!live()) return;
      if (f === null) return this.refuse(s, key, slot, 'unreadable');
      // A file larger than the slots makes the arrays again (this load with them: it starts again at the new edge).
      if (this.fit(slotFileEdge(f.layout) ?? 0)) return;
      const plan = slotFilePlan(f, s.pool.edge, s.map === 'albedo', unseen, levels);
      if (plan === 'shape') return this.refuse(s, key, slot, 'shape');
      s.plans.set(key, plan);
      await this.readParts(s, slot, load, f, plan);
    })().catch(() => this.fail(s, key, slot));
  }

  /** A load's file read a group of its plan at a time, smallest first, each decoded and its levels queued for writing. */
  private async readParts(s: MapState, slot: number, load: Load, f: OpenFile, plan: SlotFilePlan): Promise<void> {
    const key = load.key;
    const live = (): boolean => s.loads.get(slot) === load;
    // The levels go into this pool's arrays, whose sides are whole blocks at every level written. The bytes are made for it: given away.
    const decode = this.source.decode ?? ((b: Uint8Array) => decodeKtx2(b, { sizes: [], give: true }) as unknown as Promise<DecodedLevels>);
    for (const g of plan.groups) {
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
        const data = new Uint8Array(m.data.buffer, m.data.byteOffset, m.data.byteLength);
        this.writes.push({ map: s.id, key, slot, ask: load.ask, level, edge: Math.max(1, s.pool.edge >>> level), ...s.pool.levelRows(level), data, place });
        load.writesLeft++;
      }
      t.dispose();
      this.came(load);
    }
    load.reading = false;
    this.settleLoad(s, slot, load);
  }

  /** A load with its file read and every level written ends: its set draws from the slot, and what is to come next is worked out. */
  private settleLoad(s: MapState, slot: number, load: Load): void {
    if (load.reading || load.writesLeft > 0) return;
    s.loads.delete(slot);
    if (load.sharpens) this.counts.sharpened++;
    else s.residency.loaded(load.key, slot);
    this.worked.still = false;
  }

  /** Queued levels written within the frame's bytes, in bands (see {@link MaterialWrites.drain}). */
  private upload(renderer: LevelCopyRenderer, budget: number, now: number): void {
    this.counts.uploadBytes += this.writes.drain(budget, (w, row, rows) => this.write(renderer, w, row, rows, now));
  }

  /**
   * Rows of one queued level written into its slot (stale: its load was let go); the level counts as written with its
   * last band (the slot's limit moves then), the slot loaded once its last level is in.
   */
  private write(renderer: LevelCopyRenderer, w: MaterialWrite, row: number, rows: number, now: number): BandResult {
    const s = this.stateOf(w.map);
    const load = s.loads.get(w.slot);
    if (load === undefined || load.ask !== w.ask) return 'stale';
    // A slot past the array waits for its grow's swap.
    if (!s.pool.writable(w.slot)) return 'blocked';
    const bytes = s.pool.writeRows(renderer, w.slot, w.level, w.data, row, rows);
    if (row + rows < w.rows) return bytes;
    this.counts.uploads++;
    this.recent.push(now);
    this.mark(s, w.key);
    load.writesLeft--;
    this.settleLoad(s, w.slot, load);
    return bytes;
  }

  /** The arrays let go (the page's draws went, or the slot size changed). */
  dispose(): void {
    for (const s of this.states) {
      s.pool.dispose();
      s.residency.clear();
      s.loads.clear();
      this.writes.clear(s.id);
    }
  }
}
