/**
 * Which voxel texture sets hold a slot of the material pool: the policy alone,
 * with no GPU and no clock of its own, so it is proven in Node by counts.
 *
 * The pool has a fixed number of slots (from the tier's texture budget and the
 * device's layers, never from the project's material count). Each update reads
 * the materials the drawn chunks and nodes hold (the derive's material lists),
 * ranks each texture set by how near its nearest use lies to the path the eye
 * travels in the look-ahead (the eye to where its velocity takes it: so travel
 * fetches what lies ahead first), and wants the nearest sets that fit. A wanted
 * set not resident takes a free slot, else the slot of the resident set least
 * recently wanted; a set wanted now is never evicted for another. A set whose
 * file could not be read is asked again after a back-off that doubles.
 *
 * What does not fit draws its not-resident look; when the sets used within the
 * near distance alone pass the slots, the pool is full (`overflow`), which the
 * page reports in diagnostics and Problems instead of failing.
 */

/** A drawn chunk or node: its centre and bounding radius (metres) and the material ids its grid holds. */
export interface ResidencyUse {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly materials: ArrayLike<number>;
}

export interface ResidencyOptions {
  /** Slots of the pool. */
  readonly slots: number;
  /** Metres within which a set's use counts as near (sets used nearer than this that do not fit make the pool full). */
  readonly nearMetres: number;
  /** Seconds of travel the eye is looked ahead by (its velocity times this). */
  readonly lookAheadSeconds: number;
  /** Loads in flight at most (the streamer's pace). */
  readonly inFlight: number;
  /** The first back-off after a failed load (ms), doubled each failure up to `retryMaxMs`. */
  readonly retryMs: number;
  readonly retryMaxMs: number;
}

/** A set to load into a slot, or a set that left its slot. */
export interface ResidencySlot {
  readonly set: number;
  readonly slot: number;
}

export interface ResidencyPlan {
  /** Loads to start now (each slot reserved until `loaded` or `failed`). */
  readonly load: readonly ResidencySlot[];
  /** Sets that lost their slot this update (their materials draw not resident from now). */
  readonly evicted: readonly ResidencySlot[];
}

export interface ResidencyStats {
  /** Sets resident (loaded into a slot). */
  readonly resident: number;
  /** Sets the drawn chunks and nodes use, and of them the ones wanted (the nearest that fit). */
  readonly used: number;
  readonly wanted: number;
  /** Wanted sets not resident now (streaming in or waiting to retry). */
  readonly misses: number;
  /** Sets used within the near distance past the slots (0: the near field fits). */
  readonly overflow: number;
  /** Loads started, finished, failed, and sets evicted since the pool was made. */
  readonly loads: number;
  readonly loaded: number;
  readonly failures: number;
  readonly evictions: number;
}

/** What the page's pool takes unless told otherwise: a pace of loads and the retry's back-off. */
export const RESIDENCY_DEFAULTS: Omit<ResidencyOptions, 'slots' | 'nearMetres'> = Object.freeze({ lookAheadSeconds: 1, inFlight: 4, retryMs: 1000, retryMaxMs: 30_000 });

interface SlotState {
  set: number;
  /** Loading (reserved) or holding its set. */
  ready: boolean;
}

/** Each unique material's shortest distance to the eye's look-ahead path, and the use that gave it. */
export interface MaterialDistances {
  readonly distances: ReadonlyMap<number, number>;
  readonly uses: ReadonlyMap<number, ResidencyUse>;
}

/**
 * Computes each unique material's shortest distance (metres) from the eye's path along `velocity` over
 * `lookAheadSeconds` in one pass, so multiple map residencies over the same uses do not re-walk every chunk.
 */
export function materialDistances(eye: readonly number[], velocity: readonly number[], lookAheadSeconds: number, uses: Iterable<ResidencyUse>): MaterialDistances {
  const ex = eye[0]!;
  const ey = eye[1]!;
  const ez = eye[2]!;
  const sx = (velocity[0] ?? 0) * lookAheadSeconds;
  const sy = (velocity[1] ?? 0) * lookAheadSeconds;
  const sz = (velocity[2] ?? 0) * lookAheadSeconds;
  const len2 = sx * sx + sy * sy + sz * sz;
  const distances = new Map<number, number>();
  const nearest = new Map<number, ResidencyUse>();
  if (Array.isArray(uses)) {
    for (let j = 0; j < uses.length; j++) {
      const u = uses[j]!;
      const rx = u.x - ex;
      const ry = u.y - ey;
      const rz = u.z - ez;
      let dx = rx;
      let dy = ry;
      let dz = rz;
      if (len2 !== 0) {
        const t = Math.max(0, Math.min(1, (rx * sx + ry * sy + rz * sz) / len2));
        dx -= sx * t;
        dy -= sy * t;
        dz -= sz * t;
      }
      const d = Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - u.radius);
      const mats = u.materials;
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i]!;
        const was = distances.get(m);
        if (was === undefined || d < was) {
          distances.set(m, d);
          nearest.set(m, u);
        }
      }
    }
  } else {
    for (const u of uses) {
      const rx = u.x - ex;
      const ry = u.y - ey;
      const rz = u.z - ez;
      let dx = rx;
      let dy = ry;
      let dz = rz;
      if (len2 !== 0) {
        const t = Math.max(0, Math.min(1, (rx * sx + ry * sy + rz * sz) / len2));
        dx -= sx * t;
        dy -= sy * t;
        dz -= sz * t;
      }
      const d = Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - u.radius);
      const mats = u.materials;
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i]!;
        const was = distances.get(m);
        if (was === undefined || d < was) {
          distances.set(m, d);
          nearest.set(m, u);
        }
      }
    }
  }
  return { distances, uses: nearest };
}

/** From this distance on (metres) a material is not drawn any more: past every one that is. */
export const DRAWN_NO_MORE_METRES = 1e6;

/**
 * The materials of everything drawn so far. An eye that rises over a city, looks away or drives round a corner is told
 * of none of the materials it will land among or come back to, and a texture's slot goes once nothing asks for it. So
 * each stays asked for after all that is drawn, the farther the longer ago that was: its textures keep their slots
 * while nothing drawn needs the room, and are not read, transcoded and sent again.
 */
export class MaterialsDrawn {
  /** The look each was last drawn at. */
  private readonly last = new Map<number, number>();
  private looks = 0;

  /** What is drawn now, and after it what was before. */
  after(now: MaterialDistances): MaterialDistances {
    this.looks += 1;
    for (const m of now.distances.keys()) this.last.set(m, this.looks);
    if (this.last.size === now.distances.size) return now;
    const distances = new Map(now.distances);
    for (const [m, look] of this.last) if (look !== this.looks) distances.set(m, DRAWN_NO_MORE_METRES + this.looks - look);
    return { distances, uses: now.uses };
  }
}

const EMPTY_PLAN: ResidencyPlan = Object.freeze({ load: Object.freeze([]), evicted: Object.freeze([]) });

export class MaterialResidency {
  private readonly slots: (SlotState | null)[];
  /** The slot of each set given one (loading or resident). */
  private readonly slotOf = new Map<number, number>();
  /** The update each set was last wanted at (eviction takes the oldest). */
  private readonly lastWanted = new Map<number, number>();
  /** Sets that failed: when they may be asked again (ms) and the back-off they wait next. */
  private readonly retry = new Map<number, { at: number; wait: number }>();
  private updates = 0;
  private residentCount = 0;
  private lastUsed = 0;
  private lastWantedCount = 0;
  private lastMisses = 0;
  private lastOverflow = 0;
  /** The sets used within the near distance at the last update, and the sets wanted then. */
  private nearNow: readonly number[] = [];
  private orderNow: readonly number[] = [];
  private wantedNow: ReadonlySet<number> = new Set();
  /** Each set's nearest use at the last update (where its writes rank by need), and its rank (metres). */
  private placesNow = new Map<number, ResidencyUse>();
  private distancesNow: ReadonlyMap<number, number> = new Map();
  private readonly orderScratch: number[] = [];
  private readonly nearScratch: number[] = [];
  private loads = 0;
  private loadedCount = 0;
  private failures = 0;
  private evictions = 0;

  constructor(readonly opts: ResidencyOptions) {
    if (!(opts.slots >= 1)) throw new RangeError(`material residency: ${opts.slots} slots`);
    this.slots = new Array<SlotState | null>(opts.slots).fill(null);
  }

  /** The slot a set draws from (null: not resident: it draws its not-resident look). */
  residentSlot(set: number): number | null {
    const s = this.slotOf.get(set);
    return s !== undefined && this.slots[s]!.ready ? s : null;
  }

  /** The slot a set holds or is loading into (null: none). */
  slotFor(set: number): number | null {
    return this.slotOf.get(set) ?? null;
  }

  /** The sets used within the near distance at the last update (nearest first). */
  near(): readonly number[] {
    return this.nearNow;
  }

  /** Every set the uses held at the last update, nearest first. */
  order(): readonly number[] {
    return this.orderNow;
  }

  /** The centre (metres) of the use that ranked a set at the last update (null: no use held it). */
  placeOf(set: number): readonly number[] | null {
    const u = this.placesNow.get(set);
    return u === undefined ? null : [u.x, u.y, u.z];
  }

  /** Metres from the eye's path to a set's nearest use at the last update (null: no use held it). */
  distanceOf(set: number): number | null {
    return this.distancesNow.get(set) ?? null;
  }

  /** The highest slot held or loading (−1: none): how many layers the pool's array must hold. */
  highestSlot(): number {
    let top = -1;
    for (const slot of this.slotOf.values()) top = Math.max(top, slot);
    return top;
  }

  /** Whether a set was wanted (among the nearest that fit) at the last update. */
  wanted(set: number): boolean {
    return this.wantedNow.has(set);
  }

  /** Whether a set's last load failed and it waits for its back-off (its materials draw their fallback meanwhile). */
  waiting(set: number): boolean {
    return this.retry.has(set) && !this.slotOf.has(set);
  }

  /** The sets resident, by slot. */
  resident(): ReadonlyMap<number, number> {
    const out = new Map<number, number>();
    for (const [set, slot] of this.slotOf) if (this.slots[slot]!.ready) out.set(set, slot);
    return out;
  }

  /**
   * One update: the sets the uses want (through `setsOf`, each material's set ids; none: it draws flat), ranked by
   * their distance from the eye's path along `velocity` (metres a second) over the look-ahead; loads to start and sets evicted.
   * `limit`: at most this many of the nearest are wanted (a class's planned count; the slots at most). `release`: every
   * slot whose set is not wanted is let go first, loading or resident (a class the plan took from a set frees its
   * slots at once, rather than keeping them for the next set that needs one), so the slots held never pass `limit`
   * and a load is never given a slot past them; those sets are among the evicted. `inFlight`: how many may load at once
   * from now.
   */
  update(eye: readonly number[], velocity: readonly number[], uses: Iterable<ResidencyUse>, setsOf: (material: number) => readonly number[], now: number, limit = Infinity, release = false, inFlight = this.opts.inFlight): ResidencyPlan {
    return this.updateFromMaterials(materialDistances(eye, velocity, this.opts.lookAheadSeconds, uses), setsOf, now, limit, release, inFlight);
  }

  /** One update from precomputed per-material distances (see {@link materialDistances}). */
  updateFromMaterials(mats: MaterialDistances, setsOf: (material: number) => readonly number[], now: number, limit = Infinity, release = false, inFlight = this.opts.inFlight): ResidencyPlan {
    return this.updateRanked(this.rankFromMaterials(mats, setsOf), now, limit, release, inFlight);
  }

  /** One update applying a rank map produced by {@link ranking} or {@link rankFromMaterials} on this residency. */
  updateRanked(rank: ReadonlyMap<number, number>, now: number, limit = Infinity, release = false, inFlight = this.opts.inFlight): ResidencyPlan {
    this.updates++;
    const o = this.opts;
    this.distancesNow = rank;
    const order = this.orderScratch;
    order.length = 0;
    for (const set of rank.keys()) order.push(set);
    order.sort((a, b) => rank.get(a)! - rank.get(b)! || a - b);
    const maxWanted = Math.min(this.slots.length, limit, order.length);
    const nearDist = o.nearMetres;
    const near = this.nearScratch;
    near.length = 0;
    const wantedNow = new Set<number>();
    let used = 0;
    for (let i = 0; i < order.length; i++) {
      const set = order[i]!;
      if (rank.get(set)! < DRAWN_NO_MORE_METRES) used++;
      if (i < maxWanted) {
        wantedNow.add(set);
        this.lastWanted.set(set, this.updates);
      }
      if (rank.get(set)! <= nearDist) near.push(set);
    }
    this.wantedNow = wantedNow;
    this.orderNow = order;
    this.nearNow = near;
    let load: ResidencySlot[] | null = null;
    let evicted: ResidencySlot[] | null = null;
    if (release) {
      evicted = this.releaseUnwantedOrNull();
    }
    let flying = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s != null && !s.ready) flying++;
    }
    for (let i = 0; i < maxWanted; i++) {
      if (flying >= inFlight) break;
      const set = order[i]!;
      if (this.slotOf.has(set)) continue;
      const r = this.retry.get(set);
      if (r !== undefined && now < r.at) continue;
      if (evicted === null) evicted = [];
      const slot = this.freeSlot(wantedNow, evicted);
      if (slot === null) break;
      this.slots[slot] = { set, ready: false };
      this.slotOf.set(set, slot);
      if (load === null) load = [];
      load.push({ set, slot });
      this.loads++;
      flying++;
    }
    let misses = 0;
    for (let i = 0; i < maxWanted; i++) {
      if (this.residentSlot(order[i]!) === null) misses++;
    }
    this.lastUsed = used;
    this.lastWantedCount = maxWanted;
    this.lastMisses = misses;
    this.lastOverflow = Math.max(0, near.length - this.slots.length);
    const hasLoad = load !== null && load.length > 0;
    const hasEvicted = evicted !== null && evicted.length > 0;
    if (!hasLoad && !hasEvicted) return EMPTY_PLAN;
    return { load: load ?? EMPTY_PLAN.load, evicted: evicted ?? EMPTY_PLAN.evicted };
  }

  /** Every slot whose set is not wanted now let go, loading or resident: the sets that left (null when none). */
  private releaseUnwantedOrNull(): ResidencySlot[] | null {
    let out: ResidencySlot[] | null = null;
    for (const [set, slot] of this.slotOf) {
      if (this.wantedNow.has(set)) continue;
      const prev = this.slots[slot];
      if (prev != null && prev.ready) this.residentCount--;
      this.slots[slot] = null;
      if (out === null) out = [];
      out.push({ set, slot });
    }
    if (out === null) return null;
    for (let i = 0; i < out.length; i++) this.slotOf.delete(out[i]!.set);
    this.evictions += out.length;
    return out;
  }

  /** A load finished: the set draws from its slot from now (false: the slot went to another meanwhile). */
  loaded(set: number, slot: number): boolean {
    const s = this.slots[slot];
    if (s == null || s.set !== set || s.ready) return false;
    s.ready = true;
    this.residentCount++;
    this.retry.delete(set);
    this.loadedCount++;
    return true;
  }

  /** A load failed (the file not made yet, a read refused): the slot is free, the set asked again after its back-off. */
  failed(set: number, slot: number, now: number): void {
    const s = this.slots[slot];
    if (s == null || s.set !== set) return;
    if (s.ready) this.residentCount--;
    this.slots[slot] = null;
    this.slotOf.delete(set);
    const wait = this.retry.get(set)?.wait ?? this.opts.retryMs;
    this.retry.set(set, { at: now + wait, wait: Math.min(this.opts.retryMaxMs, wait * 2) });
    this.failures++;
  }

  /** More slots (the pool's arrays made at a smaller slot size before anything was written): every slot kept. */
  grow(slots: number): void {
    while (this.slots.length < slots) this.slots.push(null);
  }

  /** Every slot let go (the pool made again: another slot size or format). */
  clear(): void {
    this.slots.fill(null);
    this.slotOf.clear();
    this.retry.clear();
    this.residentCount = 0;
  }

  /** Wanted sets not resident as of the last update. */
  get misses(): number {
    return this.lastMisses;
  }

  /** The counts as of the last update (resident as of now). */
  get stats(): ResidencyStats {
    return this.made(this.lastUsed, this.lastWantedCount, this.lastMisses, this.lastOverflow);
  }

  private made(used: number, wanted: number, misses: number, overflow: number): ResidencyStats {
    return Object.freeze({ resident: this.residentCount, used, wanted, misses, overflow, loads: this.loads, loaded: this.loadedCount, failures: this.failures, evictions: this.evictions });
  }

  /**
   * Each set's rank (the uses' sets through `setsOf`): its nearest use's distance from the eye's path along `velocity`
   * over the look-ahead. Where the sets' writes rank by need is kept with it.
   */
  ranking(eye: readonly number[], velocity: readonly number[], uses: Iterable<ResidencyUse>, setsOf: (material: number) => readonly number[]): Map<number, number> {
    return this.rankFromMaterials(materialDistances(eye, velocity, this.opts.lookAheadSeconds, uses), setsOf);
  }

  /** Each set's rank from precomputed per-material distances (see {@link materialDistances}). */
  rankFromMaterials(mats: MaterialDistances, setsOf: (material: number) => readonly number[]): Map<number, number> {
    const rank = new Map<number, number>();
    const places = new Map<number, ResidencyUse>();
    for (const [m, d] of mats.distances) {
      const sets = setsOf(m);
      if (sets.length === 0) continue;
      const u = mats.uses.get(m);
      for (let i = 0; i < sets.length; i++) {
        const set = sets[i]!;
        if (set < 0) continue;
        const was = rank.get(set);
        if (was === undefined || d < was) {
          rank.set(set, d);
          if (u !== undefined) places.set(set, u);
        }
      }
    }
    this.placesNow = places;
    return rank;
  }

  /** A free slot, else the slot of the resident set least recently wanted (never one wanted now, nor one loading). */
  private freeSlot(wantedNow: ReadonlySet<number>, evicted: ResidencySlot[]): number | null {
    const free = this.slots.indexOf(null);
    if (free >= 0) return free;
    let best = -1;
    let bestAt = Infinity;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s == null || !s.ready || wantedNow.has(s.set)) continue;
      const at = this.lastWanted.get(s.set) ?? 0;
      if (at < bestAt) {
        bestAt = at;
        best = i;
      }
    }
    if (best < 0) return null;
    const prev = this.slots[best]!;
    if (prev.ready) this.residentCount--;
    const set = prev.set;
    this.slotOf.delete(set);
    this.slots[best] = null;
    evicted.push({ set, slot: best });
    this.evictions++;
    return best;
  }
}
