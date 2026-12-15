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

export class MaterialResidency {
  private readonly slots: (SlotState | null)[];
  /** The slot of each set given one (loading or resident). */
  private readonly slotOf = new Map<number, number>();
  /** The update each set was last wanted at (eviction takes the oldest). */
  private readonly lastWanted = new Map<number, number>();
  /** Sets that failed: when they may be asked again (ms) and the back-off they wait next. */
  private readonly retry = new Map<number, { at: number; wait: number }>();
  private updates = 0;
  private last: ResidencyStats;
  /** The sets used within the near distance at the last update, and the sets wanted then. */
  private nearNow: readonly number[] = [];
  private orderNow: readonly number[] = [];
  private wantedNow: ReadonlySet<number> = new Set();
  /** Each set's nearest use's centre at the last update (where its writes rank by need), and its rank (metres). */
  private placesNow = new Map<number, readonly number[]>();
  private distancesNow: ReadonlyMap<number, number> = new Map();
  private loads = 0;
  private loadedCount = 0;
  private failures = 0;
  private evictions = 0;

  constructor(readonly opts: ResidencyOptions) {
    if (!(opts.slots >= 1)) throw new RangeError(`material residency: ${opts.slots} slots`);
    this.slots = new Array<SlotState | null>(opts.slots).fill(null);
    this.last = this.made(0, 0, 0, 0);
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
    return this.placesNow.get(set) ?? null;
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
   * and a load is never given a slot past them; those sets are among the evicted.
   */
  update(eye: readonly number[], velocity: readonly number[], uses: Iterable<ResidencyUse>, setsOf: (material: number) => readonly number[], now: number, limit = Infinity, release = false): ResidencyPlan {
    this.updates++;
    const o = this.opts;
    const rank = this.ranking(eye, velocity, uses, setsOf);
    this.distancesNow = rank;
    const order = [...rank].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const wanted = order.slice(0, Math.min(this.slots.length, limit)).map(([set]) => set);
    const nearUsed = order.filter(([, d]) => d <= o.nearMetres).length;
    for (const set of wanted) this.lastWanted.set(set, this.updates);
    const wantedNow = new Set(wanted);
    this.wantedNow = wantedNow;
    this.orderNow = order.map(([set]) => set);
    this.nearNow = this.orderNow.slice(0, nearUsed);
    const load: ResidencySlot[] = [];
    const evicted: ResidencySlot[] = release ? this.releaseUnwanted() : [];
    let flying = this.slots.filter((s) => s !== null && !s.ready).length;
    for (const set of wanted) {
      if (flying >= o.inFlight) break;
      if (this.slotOf.has(set)) continue;
      const r = this.retry.get(set);
      if (r !== undefined && now < r.at) continue;
      const slot = this.freeSlot(wantedNow, evicted);
      if (slot === null) break;
      this.slots[slot] = { set, ready: false };
      this.slotOf.set(set, slot);
      load.push({ set, slot });
      this.loads++;
      flying++;
    }
    let misses = 0;
    for (const set of wanted) if (this.residentSlot(set) === null) misses++;
    this.last = this.made(rank.size, wanted.length, misses, Math.max(0, nearUsed - this.slots.length));
    return { load, evicted };
  }

  /** Every slot whose set is not wanted now let go, loading or resident: the sets that left. */
  private releaseUnwanted(): ResidencySlot[] {
    const out: ResidencySlot[] = [];
    for (const [set, slot] of this.slotOf) {
      if (this.wantedNow.has(set)) continue;
      this.slots[slot] = null;
      out.push({ set, slot });
    }
    for (const r of out) this.slotOf.delete(r.set);
    this.evictions += out.length;
    return out;
  }

  /** A load finished: the set draws from its slot from now (false: the slot went to another meanwhile). */
  loaded(set: number, slot: number): boolean {
    const s = this.slots[slot];
    if (s == null || s.set !== set || s.ready) return false;
    s.ready = true;
    this.retry.delete(set);
    this.loadedCount++;
    return true;
  }

  /** A load failed (the file not made yet, a read refused): the slot is free, the set asked again after its back-off. */
  failed(set: number, slot: number, now: number): void {
    const s = this.slots[slot];
    if (s == null || s.set !== set) return;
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
  }

  /** The counts as of the last update (resident as of now). */
  get stats(): ResidencyStats {
    return { ...this.last, resident: this.resident().size, loaded: this.loadedCount, failures: this.failures };
  }

  private made(used: number, wanted: number, misses: number, overflow: number): ResidencyStats {
    return Object.freeze({ resident: this.resident().size, used, wanted, misses, overflow, loads: this.loads, loaded: this.loadedCount, failures: this.failures, evictions: this.evictions });
  }

  /**
   * Each set's rank (the uses' sets through `setsOf`): its nearest use's distance from the eye's path along `velocity`
   * over the look-ahead. Where the sets' writes rank by need is kept with it.
   */
  ranking(eye: readonly number[], velocity: readonly number[], uses: Iterable<ResidencyUse>, setsOf: (material: number) => readonly number[]): Map<number, number> {
    const ahead = [0, 1, 2].map((i) => eye[i]! + (velocity[i] ?? 0) * this.opts.lookAheadSeconds);
    const rank = new Map<number, number>();
    const places = new Map<number, readonly number[]>();
    // The distance from the path the eye travels in the look-ahead (the segment from the eye to where it will be).
    const seg = [ahead[0]! - eye[0]!, ahead[1]! - eye[1]!, ahead[2]! - eye[2]!];
    const len2 = seg[0]! * seg[0]! + seg[1]! * seg[1]! + seg[2]! * seg[2]!;
    for (const u of uses) {
      const rel = [u.x - eye[0]!, u.y - eye[1]!, u.z - eye[2]!];
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (rel[0]! * seg[0]! + rel[1]! * seg[1]! + rel[2]! * seg[2]!) / len2));
      const d = Math.max(0, Math.hypot(rel[0]! - seg[0]! * t, rel[1]! - seg[1]! * t, rel[2]! - seg[2]! * t) - u.radius);
      for (let i = 0; i < u.materials.length; i++) {
        for (const set of setsOf(u.materials[i]!)) {
          if (set < 0) continue;
          const was = rank.get(set);
          if (was === undefined || d < was) {
            rank.set(set, d);
            places.set(set, [u.x, u.y, u.z]);
          }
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
    this.slots.forEach((s, i) => {
      if (s === null || !s.ready || wantedNow.has(s.set)) return;
      const at = this.lastWanted.get(s.set) ?? 0;
      if (at < bestAt) {
        bestAt = at;
        best = i;
      }
    });
    if (best < 0) return null;
    const set = this.slots[best]!.set;
    this.slotOf.delete(set);
    this.slots[best] = null;
    evicted.push({ set, slot: best });
    this.evictions++;
    return best;
  }
}
