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
 *
 * How sharp a set is seen goes by metres, where which set goes first goes by tens
 * of them: what lies close is measured to its surfaces in the chunk.
 */
import { SURFACE_BOX_BYTES, VOXEL_SIZE_M } from '@thirdlight/voxel';

import { boxSightAt, type SightPixels, type SightView } from './voxel-material-sight';

/** A drawn chunk or node: its centre and bounding radius (metres) and the material ids its grid holds. */
export interface ResidencyUse {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly materials: ArrayLike<number>;
  /** Where in the chunk their surfaces lie: boxes of its cells (`surfaceBoxes`; absent: anywhere within the radius). */
  readonly boxes?: Uint8Array | undefined;
  /** Metres from which on it is drawn (absent: 0). Nearer it only stands in, until what is finer has come. */
  readonly from?: number | undefined;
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
  /** Each material's shortest distance to the path asked for close by ({@link CloseBy}), of those that lie within its metres. */
  readonly close: ReadonlyMap<number, number>;
  /** Per-material peak screen pixels per metre across close-by views (present when {@link CloseBy.views} is non-empty). */
  readonly closePx?: ReadonlyMap<number, { first: number; whole: number }>;
}

/** What is measured to its surfaces: all within `metres` of the eye's path over `seconds`. */
export interface CloseBy {
  readonly metres: number;
  readonly seconds: number;
  readonly views?: readonly SightView[] | null;
}

/** Halvings that find where along a path its place nearest to a box lies: to a sixtieth of it. */
const HALVINGS = 6;

/** The path an eye takes in so many seconds, from where it is along its velocity. */
class EyePath {
  private readonly ex: number;
  private readonly ey: number;
  private readonly ez: number;
  private readonly sx: number;
  private readonly sy: number;
  private readonly sz: number;
  private readonly len2: number;

  constructor(eye: readonly number[], velocity: readonly number[], seconds: number) {
    this.ex = eye[0]!;
    this.ey = eye[1]!;
    this.ez = eye[2]!;
    this.sx = (velocity[0] ?? 0) * seconds;
    this.sy = (velocity[1] ?? 0) * seconds;
    this.sz = (velocity[2] ?? 0) * seconds;
    this.len2 = this.sx * this.sx + this.sy * this.sy + this.sz * this.sz;
  }

  /** Metres from it to a ball (0: it meets it). */
  toBall(x: number, y: number, z: number, radius: number): number {
    let dx = x - this.ex;
    let dy = y - this.ey;
    let dz = z - this.ez;
    if (this.len2 !== 0) {
      const t = Math.max(0, Math.min(1, (dx * this.sx + dy * this.sy + dz * this.sz) / this.len2));
      dx -= this.sx * t;
      dy -= this.sy * t;
      dz -= this.sz * t;
    }
    return Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - radius);
  }

  /** Metres from it to an upright box (0: it meets it): its middle, and half of it along each axis. */
  toBox(x: number, y: number, z: number, hx: number, hy: number, hz: number): number {
    const rx = x - this.ex;
    const ry = y - this.ey;
    const rz = z - this.ez;
    if (this.len2 === 0 || !this.nears(rx, ry, rz, hx, hy, hz, 0)) return this.awayAt(rx, ry, rz, hx, hy, hz, 0);
    if (this.nears(rx, ry, rz, hx, hy, hz, 1)) return this.awayAt(rx, ry, rz, hx, hy, hz, 1);
    // It comes nearer up to `from`, and at `to` no more.
    let from = 0;
    let to = 1;
    for (let i = 0; i < HALVINGS; i++) {
      const at = (from + to) / 2;
      if (this.nears(rx, ry, rz, hx, hy, hz, at)) from = at;
      else to = at;
    }
    return Math.min(this.awayAt(rx, ry, rz, hx, hy, hz, from), this.awayAt(rx, ry, rz, hx, hy, hz, to));
  }

  /** Metres from the path at `t` of it to the box (its middle `rx`, `ry`, `rz` from the path's begin). */
  private awayAt(rx: number, ry: number, rz: number, hx: number, hy: number, hz: number, t: number): number {
    const dx = past(rx - this.sx * t, hx);
    const dy = past(ry - this.sy * t, hy);
    const dz = past(rz - this.sz * t, hz);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  /** Step vector along the path (for evaluating sight at the look-ahead endpoint). */
  aheadX(): number {
    return this.sx;
  }

  aheadY(): number {
    return this.sy;
  }

  aheadZ(): number {
    return this.sz;
  }

  hasAhead(): boolean {
    return this.len2 !== 0;
  }

  /** Whether the path still comes nearer to the box at `t` of it. */
  private nears(rx: number, ry: number, rz: number, hx: number, hy: number, hz: number, t: number): boolean {
    return past(rx - this.sx * t, hx) * this.sx + past(ry - this.sy * t, hy) * this.sy + past(rz - this.sz * t, hz) * this.sz > 0;
  }
}

/** How far `d` lies past `half` on its side of 0 (0: within it). */
function past(d: number, half: number): number {
  return d > half ? d - half : d < -half ? d + half : 0;
}

function lower(to: Map<number, number>, material: number, metres: number): void {
  const was = to.get(material);
  if (was === undefined || metres < was) to.set(material, metres);
}

const _boxPx: SightPixels = { first: 0, whole: 0 };

function raisePx(to: Map<number, { first: number; whole: number }>, material: number, first: number, whole: number): void {
  if (!(first > 0) && !(whole > 0)) return;
  const was = to.get(material);
  if (was === undefined) {
    to.set(material, { first, whole });
  } else {
    if (first > was.first) was.first = first;
    if (whole > was.whole) was.whole = whole;
  }
}

function evalViews(views: readonly SightView[], path: EyePath, cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, from: number): void {
  _boxPx.first = 0;
  _boxPx.whole = 0;
  const hasAhead = path.hasAhead();
  const sx = path.aheadX();
  const sy = path.aheadY();
  const sz = path.aheadZ();
  for (let i = 0; i < views.length; i += 1) {
    const v = views[i]!;
    boxSightAt(v, v.ex, v.ey, v.ez, cx, cy, cz, hx, hy, hz, from, _boxPx);
    if (hasAhead) boxSightAt(v, v.ex + sx, v.ey + sy, v.ez + sz, cx, cy, cz, hx, hy, hz, from, _boxPx);
  }
}

/** The materials of a use, `ball` metres from `path` at least, into `close`: each as near as the nearest of its surfaces. */
function measureClose(path: EyePath, ball: number, u: ResidencyUse, close: Map<number, number>, views: readonly SightView[] | null, closePx: Map<number, { first: number; whole: number }> | null): void {
  const { materials, boxes } = u;
  if (boxes === undefined) {
    // (All of its ball, for it may be turned.)
    const from = u.from ?? 0;
    const d = Math.max(ball, from);
    if (views !== null && closePx !== null) {
      evalViews(views, path, u.x, u.y, u.z, u.radius, u.radius, u.radius, from);
      for (let i = 0; i < materials.length; i++) {
        const m = materials[i]!;
        lower(close, m, d);
        raisePx(closePx, m, _boxPx.first, _boxPx.whole);
      }
    } else {
      for (let i = 0; i < materials.length; i++) lower(close, materials[i]!, d);
    }
    return;
  }
  const half = u.radius / Math.sqrt(3);
  const x = u.x - half;
  const y = u.y - half;
  const z = u.z - half;
  const step = VOXEL_SIZE_M / 2;
  for (let b = 0; b < boxes.length; b += SURFACE_BOX_BYTES) {
    const m = materials[boxes[b]! + (boxes[b + 1]! << 8)]!;
    const was = close.get(m);
    // (Nothing in the ball is nearer than it.)
    if (views === null && was !== undefined && was <= ball) continue;
    const x0 = boxes[b + 2]!;
    const y0 = boxes[b + 3]!;
    const z0 = boxes[b + 4]!;
    const x1 = boxes[b + 5]!;
    const y1 = boxes[b + 6]!;
    const z1 = boxes[b + 7]!;
    const cx = x + (x0 + x1) * step;
    const cy = y + (y0 + y1) * step;
    const cz = z + (z0 + z1) * step;
    const hx = (x1 - x0) * step;
    const hy = (y1 - y0) * step;
    const hz = (z1 - z0) * step;
    if (was === undefined || was > ball) lower(close, m, path.toBox(cx, cy, cz, hx, hy, hz));
    if (views !== null && closePx !== null) {
      evalViews(views, path, cx, cy, cz, hx, hy, hz, 0);
      raisePx(closePx, m, _boxPx.first, _boxPx.whole);
    }
  }
}

/**
 * Computes each unique material's shortest distance (metres) from the eye's path along `velocity` over
 * `lookAheadSeconds` in one pass, so multiple map residencies over the same uses do not re-walk every chunk; and of
 * what lies `closeBy` its distance to its surfaces (absent: of nothing).
 */
export function materialDistances(eye: readonly number[], velocity: readonly number[], lookAheadSeconds: number, uses: Iterable<ResidencyUse>, closeBy: CloseBy | null = null): MaterialDistances {
  const path = new EyePath(eye, velocity, lookAheadSeconds);
  const ahead = closeBy === null ? null : new EyePath(eye, velocity, closeBy.seconds);
  const views = closeBy?.views !== undefined && closeBy.views !== null && closeBy.views.length > 0 ? closeBy.views : null;
  const close = new Map<number, number>();
  const closePx = views !== null ? new Map<number, { first: number; whole: number }>() : null;
  const near = shortest;
  near.begin();
  const measure = (u: ResidencyUse): void => {
    const { x, y, z, radius, materials: mats } = u;
    const d = path.toBall(x, y, z, radius);
    for (let i = 0; i < mats.length; i++) near.lower(mats[i]!, d, u);
    if (ahead === null) return;
    const ball = ahead.toBall(x, y, z, radius);
    if (ball < closeBy!.metres) measureClose(ahead, ball, u, close, views, closePx);
  };
  // (An index over the drawn surfaces' list, thousands of them every time: no iterator.)
  if (Array.isArray(uses)) for (let j = 0; j < uses.length; j++) measure(uses[j] as ResidencyUse);
  else for (const u of uses) measure(u);
  return closePx !== null ? { ...near.end(), close, closePx } : { ...near.end(), close };
}

/**
 * Each material's shortest distance and the use it is of, while a list of them is gone through: by the material's own
 * number, side by side. (Thousands of surfaces of several materials each, several times a second: asked of a map one by
 * one they took a tenth of a frame.)
 */
class Shortest {
  private metres = new Float64Array(1024);
  /** The pass each was met in last. */
  private met = new Uint32Array(1024);
  private readonly of: (ResidencyUse | undefined)[] = [];
  /** Those of this pass, in the order they were met. */
  private readonly order: number[] = [];
  private pass = 0;

  begin(): void {
    this.pass += 1;
    this.order.length = 0;
  }

  lower(material: number, metres: number, use: ResidencyUse): void {
    if (material >= this.met.length) this.grow(material);
    if (this.met[material] !== this.pass) {
      this.met[material] = this.pass;
      this.order.push(material);
    } else if (!(metres < this.metres[material]!)) return;
    this.metres[material] = metres;
    this.of[material] = use;
  }

  /** What the pass came to; nothing of it is held on to. */
  end(): Pick<MaterialDistances, 'distances' | 'uses'> {
    const distances = new Map<number, number>();
    const uses = new Map<number, ResidencyUse>();
    for (const m of this.order) {
      distances.set(m, this.metres[m]!);
      uses.set(m, this.of[m]!);
      this.of[m] = undefined;
    }
    return { distances, uses };
  }

  private grow(material: number): void {
    const size = Math.max(material + 1, this.met.length * 2);
    const metres = new Float64Array(size);
    metres.set(this.metres);
    const met = new Uint32Array(size);
    met.set(this.met);
    this.metres = metres;
    this.met = met;
  }
}

const shortest = new Shortest();

/** From this distance on (metres) a material is not drawn any more: past every one that is. */
export const DRAWN_NO_MORE_METRES = 1e6;
/** As far away (metres) is one that is asked for ahead of being drawn: past every one that is as well. */
const AHEAD_METRES = DRAWN_NO_MORE_METRES / 2;

/**
 * The materials of everything drawn so far. An eye that rises over a city, looks away or drives round a corner is told
 * of none of the materials it will land among or come back to, and a texture's slot goes once nothing asks for it. So
 * each stays asked for after all that is drawn, the farther the longer ago that was: its textures keep their slots
 * while nothing drawn needs the room, and are not read, transcoded and sent again.
 */
export class MaterialsDrawn {
  /** The look each was last drawn at (0: never, and asked for ahead). */
  private readonly last = new Map<number, number>();
  private looks = 0;

  /** What is drawn now, and after it what was before. `ahead` (null: none): these are to come as well, drawn before or never; from then on they count as drawn before. */
  after(now: MaterialDistances, ahead: Iterable<number> | null = null): MaterialDistances {
    this.looks += 1;
    for (const m of now.distances.keys()) this.last.set(m, this.looks);
    for (const m of ahead ?? []) if (!this.last.has(m)) this.last.set(m, 0);
    if (this.last.size === now.distances.size) return now;
    const distances = new Map(now.distances);
    for (const [m, look] of this.last) {
      const ago = this.looks - look;
      if (ago > 0) distances.set(m, ahead === null ? DRAWN_NO_MORE_METRES + ago : AHEAD_METRES + ago / this.looks);
    }
    return { ...now, distances };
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
