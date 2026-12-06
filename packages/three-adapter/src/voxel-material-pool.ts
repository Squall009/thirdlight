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
 * The slots' edge is the largest edge among the files the pool has opened
 * (the means read every named albedo's head first), at most the level's:
 * small files sit in small slots, and the slot count follows from the
 * tier's memory at that edge. A larger file found later makes the arrays
 * again at its edge and the slots refill, smallest levels first.
 *
 * Each frame one residency a map (voxel-material-residency.ts) reads the
 * materials the drawn chunks hold, ranks their textures by distance from the
 * eye's path ahead (travel fetches what lies ahead first), and says which go
 * into which slots and which leave (the least recently near). A texture is
 * read from its file (voxel-slot-files.ts: the KTX2 as stored, transcoded by
 * the page's decoder in its workers), a part at a time from its smallest
 * levels, and written a mip level at a time within the frame's upload bytes.
 * The material table points at a slot with the slot's detail limit (the
 * finest level written: it sharpens as the levels arrive), or, for a texture
 * not resident, at nothing: the albedo then draws the material's colour times
 * the texture's mean colour (voxel-material-means.ts: known for every texture
 * named from its file's smallest levels, without a slot), the normal flat and
 * the ORM neutral.
 *
 * A pool too small for the near field draws the rest from their means: a
 * count in the stats (`overflow`), never a failure. A file that cannot take
 * a slot (missing, unreadable, not square, another GPU format) is refused
 * once and named with why; a file not there yet is asked again after a
 * back-off.
 */
import type { VoxelMaterialFaces, VoxelTextureMap } from '@thirdlight/project-model';
import { VOXEL_TEXTURE_MAPS } from '@thirdlight/project-model';

import { decodeKtx2, decodeKtx2Rgba } from './ktx2';
import type { VolumeBounceMeans } from './voxel-light-volume-colours';
import { MEAN_UNKNOWN, VoxelMaterialMeans, type MeansPair } from './voxel-material-means';
import type { LevelCopyRenderer } from './region-texture';
import type { StreamSource } from './texture-streaming';
import { VoxelMapPool } from './voxel-map-pool';
import { MaterialResidency, RESIDENCY_DEFAULTS, type ResidencyOptions, type ResidencyStats, type ResidencyUse } from './voxel-material-residency';
import { openFile, slotFileEdge, slotFilePlan, subsetOf, type DecodedLevels, type SlotFilePlan, type SlotFileRefusal } from './voxel-slot-files';
import { VOXEL_LAYER_NO_HEIGHT, VOXEL_SLOT_STRIDE } from './voxel-surface-sets';

/** What the pool reads of the page. */
export interface VoxelMaterialPoolSource {
  /** A texture's map file (null: not there yet: asked again after a back-off). */
  file(map: VoxelTextureMap, texture: string): Promise<StreamSource | null>;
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
}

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
  /** Bytes of the three arrays on the GPU. */
  readonly bytes: number;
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

/** A level waiting to be written into a slot. */
interface Write {
  readonly key: number;
  readonly slot: number;
  readonly ask: number;
  readonly level: number;
  readonly data: Uint8Array;
}

/** A slot's load in flight. */
interface Load {
  readonly key: number;
  readonly ask: number;
  groupsLeft: number;
  writesLeft: number;
}

/** One map's pool, residency, texture keys and loads. */
class MapState {
  readonly keys = new Map<string, number>();
  readonly ids: string[] = [];
  readonly plans = new Map<number, SlotFilePlan>();
  readonly refused = new Map<number, SlotFileRefusal>();
  readonly loads = new Map<number, Load>();
  writes: Write[] = [];
  residency: MaterialResidency;
  pool: VoxelMapPool;

  constructor(
    readonly map: VoxelTextureMap,
    edge: number,
    opts: ResidencyOptions,
  ) {
    this.pool = new VoxelMapPool(map, Math.max(1, edge), opts.slots);
    this.residency = new MaterialResidency(opts);
  }

  /**
   * The slots' edge first known (no load has opened its file, nothing is written): the array made at it, the slots
   * grown to its count, every slot and load kept.
   */
  first(edge: number, slots: number): void {
    this.pool = new VoxelMapPool(this.map, edge, slots);
    this.residency.grow(slots);
  }

  /** The array let go and made again at a larger edge and its slot count: every slot empty, every load and plan dropped (refusals kept). */
  remake(edge: number, opts: ResidencyOptions): void {
    this.pool.dispose();
    this.pool = new VoxelMapPool(this.map, edge, opts.slots);
    this.residency = new MaterialResidency(opts);
    this.loads.clear();
    this.writes = [];
    this.plans.clear();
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

  /** A texture's table value: its slot and detail limit, a quarter for an albedo with no height; −1: not drawn from a slot. */
  value(texture: string | undefined): number {
    if (texture === undefined) return -1;
    const k = this.keys.get(texture);
    if (k === undefined || this.refused.has(k)) return -1;
    const slot = this.residency.slotFor(k);
    if (slot === null) return -1;
    const limit = this.pool.limitOf(slot);
    if (limit >= this.pool.levels) return -1;
    return slot + VOXEL_SLOT_STRIDE * limit + (this.plans.get(k)?.noHeight === true ? VOXEL_LAYER_NO_HEIGHT : 0);
  }

  /** Whether a key is settled for the ready flag: whole at its finest level, refused, waiting to retry, or not wanted (the pool is full). */
  settled(k: number): boolean {
    if (this.refused.has(k) || this.residency.waiting(k) || !this.residency.wanted(k)) return true;
    const slot = this.residency.slotFor(k);
    const plan = this.plans.get(k);
    return slot !== null && plan !== undefined && this.loads.get(slot) === undefined && this.pool.limitOf(slot) <= plan.finest;
  }
}

/** Ms of the recent-uploads window (uploads a second). */
const UPLOAD_WINDOW_MS = 1000;

export class VoxelMaterialPool {
  private readonly maps: Record<VoxelTextureMap, MapState>;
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
  private readonly recent: number[] = [];
  private missMs = 0;
  private meanColourMs = 0;
  private lastNow: number | null = null;
  private now = 0;
  private readyNow = false;
  /** Set when the table must be written again (a slot's limit changed, a texture came or left, a mean was read). */
  changed = false;
  /** Set when a mean was read (the light volume's bounce colours follow). */
  meansChanged = false;

  constructor(
    private readonly source: VoxelMaterialPoolSource,
    readonly opts: VoxelMaterialPoolOptions,
    /** The means to read (absent: the pool's own); a page keeps one for the session across pools. */
    means?: VoxelMaterialMeans,
  ) {
    // Until a file is opened the slots are counted at the largest edge (the fewest): a pool never holds more than its memory.
    this.slots = opts.slotsAt(opts.slotEdge);
    this.residencyOpts = { ...RESIDENCY_DEFAULTS, ...opts, slots: this.slots, nearMetres: opts.nearMetres };
    this.means = means ?? new VoxelMaterialMeans({ file: (map, t) => source.file(map, t), decodeRgba: source.decodeRgba ?? (decodeKtx2Rgba as unknown as (b: Uint8Array) => Promise<DecodedLevels>) });
    this.maps = Object.fromEntries(VOXEL_TEXTURE_MAPS.map((map) => [map, new MapState(map, opts.slotEdge, this.residencyOpts)])) as Record<VoxelTextureMap, MapState>;
  }

  /**
   * The slots fit a file of `fileEdge` texels: the first file sets their edge (at most the level's); a larger one later
   * makes every map's array again at its edge with the slot count the memory gives there, and the slots refill from
   * the next frame, smallest levels first. True when the arrays were made again (every load dropped).
   */
  private fit(fileEdge: number): boolean {
    if (fileEdge <= 0) return false;
    const edge = Math.min(this.opts.slotEdge, 2 ** Math.ceil(Math.log2(fileEdge)));
    if (edge <= this.edge) return false;
    const first = this.edge === 0;
    this.edge = edge;
    // At the first edge the slots only grow (the count began at the largest edge's): what is assigned stays.
    this.slots = first ? Math.max(this.slots, this.opts.slotsAt(edge)) : this.opts.slotsAt(edge);
    this.residencyOpts = { ...this.residencyOpts, slots: this.slots };
    for (const map of VOXEL_TEXTURE_MAPS) {
      if (first) this.maps[map].first(edge, this.slots);
      else this.maps[map].remake(edge, this.residencyOpts);
    }
    this.changed = true;
    if (first) return false;
    this.remakes++;
    return true;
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
    this.changed = true;
    this.means.ask(this.pairsOf(faces.keys()), this.now);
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
    const side = (map: VoxelTextureMap): [number, number, number] => [0, 1, 2].map((i) => this.maps[map].value(f[i]?.[map])) as [number, number, number];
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
   * and up to `uploadBytes` of levels written (at least one write). `now` is the page's clock (ms).
   */
  frame(renderer: LevelCopyRenderer | null, eye: readonly number[], velocity: readonly number[], uses: readonly ResidencyUse[], now: number, uploadBytes: number): void {
    const dt = this.lastNow === null ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.now = now;
    if (VOXEL_TEXTURE_MAPS.some((m) => this.maps[m].residency.stats.misses > 0)) this.missMs += dt;
    // A file opened by the means larger than the slots: the arrays are made at its edge before anything more is written.
    this.fit(this.means.widest);
    if (this.means.changed) {
      this.means.changed = false;
      this.bounce = null;
      this.changed = true;
      this.meansChanged = true;
    }
    const albedo = this.maps.albedo;
    if (albedo.residency.near().some((k) => this.maps.albedo.value(albedo.ids[k]) < 0)) this.meanColourMs += dt;
    for (const map of VOXEL_TEXTURE_MAPS) {
      const s = this.maps[map];
      const plan = s.residency.update(eye, velocity, uses, (m) => this.keysOf(s, m), now);
      for (const e of plan.evicted) this.drop(s, e.slot);
      if (plan.evicted.length > 0) this.changed = true;
      for (const l of plan.load) this.start(s, l.set, l.slot);
    }
    // The means the drawn materials name are read before every other waiting, nearest first (the albedos' ranking).
    if (this.means.waiting > 0) {
      this.means.ask(this.pairsOf(new Set(uses.flatMap((u) => Array.from(u.materials)))), now);
      this.means.rank(albedo.residency.order().map((k) => albedo.ids[k]!), now);
    }
    if (renderer !== null) this.upload(renderer, uploadBytes, now);
    // A near albedo past the slots of a full pool settles once its mean is known: never ready over a white fallback.
    this.readyNow = VOXEL_TEXTURE_MAPS.every((map) => {
      const s = this.maps[map];
      return s.residency.near().every((k) => s.settled(k) && (map !== 'albedo' || s.residency.wanted(k) || s.refused.has(k) || this.means.settled(s.ids[k]!)));
    });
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
      resident: sum('resident'),
      used: sum('used'),
      wanted: sum('wanted'),
      misses: sum('misses'),
      overflow: sum('overflow'),
      uploadsPerSecond: this.recent.length,
      uploads: this.uploads,
      uploadBytes: this.uploadBytes,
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
    s.writes = s.writes.filter((w) => w.slot !== slot);
    s.pool.clear(slot);
  }

  private refuse(s: MapState, key: number, slot: number, reason: SlotFileRefusal): void {
    if (s.loads.get(slot)?.key !== key) return;
    this.drop(s, slot);
    s.refused.set(key, reason);
    s.residency.failed(key, slot, this.now);
    this.changed = true;
  }

  private fail(s: MapState, key: number, slot: number): void {
    if (s.loads.get(slot)?.key !== key) return;
    this.drop(s, slot);
    s.residency.failed(key, slot, this.now);
    this.changed = true;
  }

  /** A texture's file read into its slot: its parts decoded smallest first, each level queued for writing. */
  private start(s: MapState, key: number, slot: number): void {
    const ask = ++this.ask;
    const load: Load = { key, ask, groupsLeft: 1, writesLeft: 0 };
    s.loads.set(slot, load);
    const live = (): boolean => s.loads.get(slot) === load;
    const decode = this.source.decode ?? (decodeKtx2 as unknown as (b: Uint8Array) => Promise<DecodedLevels>);
    void (async () => {
      const src = await this.source.file(s.map, s.ids[key]!).catch(() => null);
      if (!live()) return;
      if (src === null) return this.fail(s, key, slot);
      const f = await openFile(src).catch(() => null);
      if (!live()) return;
      if (f === null) return this.refuse(s, key, slot, 'unreadable');
      // A file larger than the slots makes the arrays again (this load with them: it starts again at the new edge).
      if (this.fit(slotFileEdge(f.layout) ?? 0)) return;
      const plan = slotFilePlan(f, this.edge, s.map === 'albedo');
      if (plan === 'shape') return this.refuse(s, key, slot, 'shape');
      s.plans.set(key, plan);
      load.groupsLeft = plan.groups.length;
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
        for (let i = g.length - 1; i >= 0; i--) {
          const m = t.mipmaps[i]!;
          s.writes.push({ key, slot, ask, level: g[i]! + plan.offset, data: new Uint8Array(m.data.buffer, m.data.byteOffset, m.data.byteLength).slice() });
          load.writesLeft++;
        }
        t.dispose();
        load.groupsLeft--;
      }
    })().catch(() => this.fail(s, key, slot));
  }

  /** Queued levels written within the frame's bytes (at least one), the maps taken in turn. */
  private upload(renderer: LevelCopyRenderer, budget: number, now: number): void {
    let spent = 0;
    for (let any = true; any && (spent === 0 || spent < budget); ) {
      any = false;
      for (const map of VOXEL_TEXTURE_MAPS) {
        const s = this.maps[map];
        const w = s.writes[0];
        if (w === undefined || (spent > 0 && spent + w.data.byteLength > budget)) continue;
        s.writes.shift();
        any = true;
        const load = s.loads.get(w.slot);
        if (load === undefined || load.ask !== w.ask) continue;
        spent += s.pool.write(renderer, w.slot, w.level, w.data);
        this.uploads++;
        this.recent.push(now);
        this.changed = true;
        load.writesLeft--;
        if (load.groupsLeft === 0 && load.writesLeft === 0) {
          s.loads.delete(w.slot);
          s.residency.loaded(w.key, w.slot);
        }
      }
    }
    this.uploadBytes += spent;
  }

  /** The arrays let go (the page's draws went, or the slot size changed). */
  dispose(): void {
    for (const map of VOXEL_TEXTURE_MAPS) {
      const s = this.maps[map];
      s.pool.dispose();
      s.residency.clear();
      s.loads.clear();
      s.writes = [];
    }
  }
}
