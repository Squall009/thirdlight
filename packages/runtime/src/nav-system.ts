/**
 * Where one can walk in the running game, and the ways scripts and walkers
 * ask for: the floors of `@thirdlight/nav`, read from what is solid in the
 * physics world and kept up with it.
 *
 * - **Nothing before the first question.** A game that never asks pays
 *   nothing: no listener on the physics world, no floors.
 * - **The physics world is what is solid.** Every body of it counts, whoever
 *   made it (colliders, blocks, voxel worlds, splines), but for those
 *   somebody walks through. A mover or a crate counts while it stays where
 *   it is.
 * - **So much a step, counted.** The work is given in units, not in
 *   milliseconds: the same input gives the same ways at the same step on any
 *   machine, and no step does all of it.
 */
import { DEFAULT_CHARACTER_3D, DEFAULT_CONTROLLER_CAPSULE } from '@thirdlight/project-model';
import { NARROWEST, Pace, planBoxOf, REACH, roundOf, WalkMap, type Floors, type PlacesRequest, type Point, type Solid, type SolidShape, type Turn, type Way } from '@thirdlight/nav';

import type { BehaviorNav, NavPathAnswer, NavPathOptions, NavPlacesAnswer, NavPlacesOptions } from './nav-api';
import type { SolidBodies3D, StaticColliderSpec3D } from './ports';
import type { Sight } from './sight';

/**
 * Work a step (a place a search looks at is 30 of them, a column of a tile about 20): some two tenths of a millisecond;
 * and so much more for each way that is waited for, up to three times that.
 */
const WORK = 12_000;
const WORK_WAITING = 2_000;
const WORK_MOST = 36_000;
/** A body that moves is looked at this often (s). */
const LOOKS = 0.05;
/** It has left its place when any of it is so far from where it was (m), and is put down again exactly when it comes to rest further off than the second value. */
const STAYS = 0.15;
const EXACT = 0.02;
/** One that moved counts again once it has been still so long (s). One that keeps moving off again waits twice as long each time, up to the second value. */
const STILL = 0.25;
const STILL_MOST = 8;
/** One that has moved for so long (s) without leaving its place counts as what it sweeps. */
const SPINS = 2;
/** Ways waiting at once: past it a question is turned away. */
const WAITING = 512;
const AVOIDED = 8;
/** What taking a body out, or a look at one, counts for. */
const TAKE_WORK = 100;
const LOOK_WORK = 20;
const HEIGHT_MIN = 0.3;
const HEIGHT_MAX = 8;
/** Steeper than this no floor is read (radians). */
const STEEPEST = (60 * Math.PI) / 180;
const NEAR_MAX = 5;
/** Places: how far one goes for one (m), how many are asked for and how far apart they are, unless the question says so; and the most of each. */
const WITHIN = 15;
const WITHIN_MOST = 50;
const PLACES_MOST = 16;
const GAP = 1.5;
/** Points to hide from or to see, and rounds to keep out of. */
const POINTS = 8;
const APART = 16;
/** Eyes are so high up a body (share of its height). */
const EYES = 0.93;
const NO_ANSWERS: readonly NavPathAnswer[] = Object.freeze([]);
const NO_PLACES: readonly NavPlacesAnswer[] = Object.freeze([]);

export interface NavHost {
  /** What is solid in the physics world (undefined: none, or a port that does not tell). */
  solids(): SolidBodies3D | undefined;
  readonly hz: number;
  /** The steepest slope the project's characters walk up (degrees). */
  readonly slopeDeg: number;
  /** What is seen from where. */
  readonly sight: Pick<Sight, 'clear'>;
}

/** A walker's size, as the floors are asked for. */
export interface NavWalker {
  readonly floors: Floors;
  readonly radius: number;
}

type P3 = readonly [number, number, number];
const isPoint = (p: unknown): p is P3 => Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === 'number' && Number.isFinite(n));
const inRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && v >= min && v <= max;
const point = (p: P3): Point => ({ x: p[0], y: p[1], z: p[2] });
const frozenPoint = (p: Point): P3 => Object.freeze([p.x, p.y, p.z] as const);

interface Pose {
  readonly position: Point;
  readonly rotation: Turn;
}

/** A body that moves now and then. */
interface Mover {
  /** Where it last was when it had left its place, and since when it has not left it again. */
  place: Pose;
  since: number;
  /** How far it reaches from where it stands (m): so far its rim goes with each radian it turns. */
  reach: number;
  /** How long it must be still to count (s), and when it last came to count. */
  still: number;
  putAt: number;
  /** It counts as the round it sweeps. */
  round: boolean;
}

/** How far (m) what is `reach` from a body's middle can be from where it was in another pose. */
function between(a: Pose, b: Pose, reach: number): number {
  const [p, q] = [a.position, b.position];
  const [r, s] = [a.rotation, b.rotation];
  const angle = 2 * Math.acos(Math.min(1, Math.abs(r.x * s.x + r.y * s.y + r.z * s.z + r.w * s.w)));
  return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) + angle * reach;
}

const paces = (): { readonly take: Pace; readonly read: Pace; readonly find: Pace } => ({ take: new Pace(), read: new Pace(), find: new Pace() });

export class NavSystem {
  readonly api: BehaviorNav;
  private map: WalkMap | null = null;
  private bodies: SolidBodies3D | null = null;
  /** The bodies something happened to that is not taken in yet, and the step it happened in. */
  private readonly stirred = new Map<string, number>();
  private readonly movers = new Map<string, Mover>();
  private answers: readonly NavPathAnswer[] = NO_ANSWERS;
  private found: readonly NavPlacesAnswer[] = NO_PLACES;
  /** Answers for the scripts of the next step. */
  private ready: NavPathAnswer[] = [];
  private readyPlaces: NavPlacesAnswer[] = [];
  private pace = paces();
  private allIn = false;
  private lastPath = 0;
  private lastSearch = 0;
  private now = 0;

  constructor(private readonly host: NavHost) {
    const answers = (): readonly NavPathAnswer[] => this.answers;
    const found = (): readonly NavPlacesAnswer[] => this.found;
    this.api = Object.freeze({
      findPath: (from: P3, to: P3, options?: NavPathOptions) => this.findPath(from, to, options),
      get paths() {
        return answers();
      },
      findPlaces: (from: P3, options?: NavPlacesOptions) => this.findPlaces(from, options),
      get places() {
        return found();
      },
      nearest: (p: P3, within?: number, radius?: number, height?: number) => {
        const w = this.walker(radius, height);
        if (w === null || !isPoint(p) || (within !== undefined && !inRange(within, 0, NEAR_MAX))) return null;
        const at = this.map!.nearest(w.floors, point(p), w.radius, within);
        return at === null || at === undefined ? null : frozenPoint(at);
      },
      straight: (from: P3, to: P3, radius?: number, height?: number) => {
        const w = this.walker(radius, height);
        return w !== null && isPoint(from) && isPoint(to) && this.map!.straight(w.floors, point(from), point(to), w.radius);
      },
    });
  }

  /** The floors for a walker of a size (null: a malformed size, or no world to walk in). The first call starts the map. */
  walker(radius: number = DEFAULT_CONTROLLER_CAPSULE.radius, height: number = DEFAULT_CONTROLLER_CAPSULE.height): NavWalker | null {
    if (!inRange(radius, NARROWEST, REACH) || !inRange(height, HEIGHT_MIN, HEIGHT_MAX) || !this.start()) return null;
    const slope = Math.min(STEEPEST, (this.host.slopeDeg * Math.PI) / 180);
    return { floors: this.map!.floors({ height: Math.ceil(height * 10 - 1e-6) / 10, step: DEFAULT_CHARACTER_3D.stepHeight, slope }), radius };
  }

  /** Asks for a way; `done` is told during a later step's `step`. */
  way(w: NavWalker, from: Point, to: Point, avoid: readonly { x: number; z: number; radius: number; cost: number }[], done: (way: Way) => void): number {
    return this.map!.ask(w.floors, { from, to, radius: w.radius, ...(avoid.length > 0 ? { avoid } : {}) }, done);
  }

  /** A way asked for is no longer wanted. */
  forget(id: number): void {
    this.map?.forget(id);
  }

  /** The step's work, before the scripts run: what changed in the world is taken in, then floors are read and ways found. */
  step(): void {
    this.now += 1;
    if (this.map !== null) {
      const { take, read, find } = this.pace;
      const work = Math.min(WORK_MOST, WORK + WORK_WAITING * this.map.waiting);
      const taken = this.takeIn(take.most(work));
      take.did(taken);
      // A way over floors some of whose walls are still missing would be wrong: first everything is in.
      if (this.allIn) {
        const did = this.map.update(work - taken, read.most(work), find.most(work));
        read.did(did.read);
        find.did(did.find);
      }
    }
    if (this.ready.length === 0) this.answers = NO_ANSWERS;
    else {
      this.answers = Object.freeze(this.ready);
      this.ready = [];
    }
    if (this.readyPlaces.length === 0) this.found = NO_PLACES;
    else {
      this.found = Object.freeze(this.readyPlaces);
      this.readyPlaces = [];
    }
  }

  /** A run starts: nothing is known and nobody has asked, in every run as in the first. */
  startRun(): void {
    this.dispose();
    this.stirred.clear();
    this.movers.clear();
    this.answers = NO_ANSWERS;
    this.ready = [];
    this.found = NO_PLACES;
    this.readyPlaces = [];
    this.pace = paces();
    this.lastPath = this.lastSearch = 0;
    this.now = 0;
  }

  dispose(): void {
    this.bodies?.watch(null);
    this.bodies = null;
    this.map = null;
  }

  // ---- what is solid -----------------------------------------------------------------------

  private start(): boolean {
    const bodies = this.host.solids();
    if (bodies === undefined) return false;
    if (this.bodies !== null) return true;
    this.bodies = bodies;
    this.map = new WalkMap();
    this.map.complete = false;
    // What is there already lies still, as far as anybody knows. In one order, whatever came and went before.
    for (const id of [...bodies.ids()].sort()) this.stirred.set(id, -Infinity);
    bodies.watch((id) => void this.stirred.set(id, this.now));
    return true;
  }

  /** Takes in what happened to the bodies, so much a step, and gives how much it was (`allIn`: none is still to come). */
  private takeIn(work: number): number {
    const bodies = this.bodies!;
    const looks = this.now % Math.max(1, Math.round(LOOKS * this.host.hz)) === 0;
    let done = 0;
    this.allIn = false;
    for (const [id, at] of this.stirred) {
      if (done >= work) return done;
      const mover = this.movers.get(id);
      if (mover !== undefined) {
        if (looks) done += this.follow(id, mover, at);
        continue;
      }
      const spec = bodies.of(id);
      if (spec === null) {
        this.map!.take(id);
        this.stirred.delete(id);
        done += TAKE_WORK;
      } else if (spec.kinematic !== true && spec.dynamic === undefined) {
        this.stirred.delete(id);
        done += this.put(spec);
      } else {
        const mover: Mover = { place: { position: spec.position, rotation: spec.rotation }, since: this.now, reach: 0, still: STILL, putAt: this.now, round: false };
        this.movers.set(id, mover);
        // What was there before anybody asked lies still, as far as one knows.
        done += at === -Infinity ? this.settle(id, mover, false) : TAKE_WORK;
      }
    }
    this.allIn = this.map!.complete = true;
    return done;
  }

  /**
   * Looks after a mover there was word of. It no longer counts once it has
   * left its place, and counts again where it comes to rest. One that never
   * rests but stays where it is (a fan, something that looks about) counts as
   * the round it sweeps.
   */
  private follow(id: string, m: Mover, at: number): number {
    const map = this.map!;
    const { hz } = this.host;
    const pose = this.bodies!.at(id);
    if (pose === null) {
      map.take(id);
      this.movers.delete(id);
      this.stirred.delete(id);
      return TAKE_WORK;
    }
    const rests = this.now - at >= m.still * hz;
    if (map.has(id)) {
      const off = between(pose, m.place, m.round ? 0 : m.reach);
      if (off > STAYS) {
        map.take(id);
        m.still = this.now - m.putAt < STILL_MOST * hz ? Math.min(STILL_MOST, m.still * 2) : STILL;
        m.place = pose;
        m.since = this.now;
        return TAKE_WORK;
      }
      if (!rests) return LOOK_WORK;
      if (m.round || off > EXACT) return this.settle(id, m, false);
      this.stirred.delete(id);
      return LOOK_WORK;
    }
    if (between(pose, m.place, 0) > STAYS) {
      m.place = pose;
      m.since = this.now;
    }
    if (rests) return this.settle(id, m, false);
    return this.now - m.since >= SPINS * hz ? this.settle(id, m, true) : LOOK_WORK;
  }

  /** A mover counts from now on where it is: as it lies there, or (`round`) as what it sweeps. */
  private settle(id: string, m: Mover, round: boolean): number {
    if (!round) this.stirred.delete(id);
    const spec = this.bodies!.of(id);
    if (spec === null) return TAKE_WORK;
    m.place = { position: spec.position, rotation: spec.rotation };
    m.putAt = this.now;
    m.round = round;
    const box = planBoxOf(solidOf(spec));
    const { x, z } = spec.position;
    m.reach = Math.hypot(Math.max(x - box.minX, box.maxX - x), Math.max(z - box.minZ, box.maxZ - z));
    return this.put(spec, round);
  }

  private put(spec: StaticColliderSpec3D, round = false): number {
    if (round) return this.map!.put(roundOf(solidOf(spec)));
    const bodies = this.bodies!;
    return this.map!.put(solidOf(spec), () => {
      const now = bodies.of(spec.entityId);
      return now === null ? null : solidOf(now);
    });
  }

  // ---- ways for scripts --------------------------------------------------------------------

  private findPath(from: P3, to: P3, options: NavPathOptions | undefined): number {
    const path = ++this.lastPath;
    const refuse = (reason: NonNullable<NavPathAnswer['reason']>): number => {
      this.ready.push(Object.freeze({ path, status: 'unreachable', reason, points: Object.freeze([]), length: 0 }));
      return path;
    };
    const avoid = options !== undefined && (typeof options !== 'object' || options === null) ? null : roundsOf(options?.avoid);
    if (!isPoint(from) || !isPoint(to) || avoid === null) return refuse('invalid');
    if (this.host.solids() === undefined) return refuse('no_physics');
    const w = this.walker(options?.radius, options?.height);
    if (w === null) return refuse('invalid');
    if (this.map!.waiting >= WAITING) return refuse('busy');
    this.way(w, point(from), point(to), avoid, (way) => {
      const points = Object.freeze(way.points.map(frozenPoint));
      this.ready.push(Object.freeze({ path, status: way.status, ...(way.reason !== undefined ? { reason: way.reason } : {}), points, length: way.length }));
    });
    return path;
  }

  private findPlaces(from: P3, options: NavPlacesOptions = {}): number {
    const search = ++this.lastSearch;
    const refuse = (reason: NonNullable<NavPlacesAnswer['reason']>): number => {
      this.readyPlaces.push(Object.freeze({ search, places: Object.freeze([]), reason }));
      return search;
    };
    if (!isPoint(from) || typeof options !== 'object' || options === null) return refuse('invalid');
    if (this.host.solids() === undefined) return refuse('no_physics');
    const w = this.walker(options.radius, options.height);
    const wanted = w === null ? null : wantedOf(from, w, options, search);
    if (w === null || wanted === null) return refuse('invalid');
    if (this.map!.waiting >= WAITING) return refuse('busy');
    this.map!.askPlaces(w.floors, { ...wanted, clear: (a, b) => this.host.sight.clear(a, b) }, ({ stands, places }) => {
      const found = Object.freeze(places.map((p) => Object.freeze({ at: frozenPoint(p.at), way: p.way, look: p.look === null ? null : frozenPoint(p.look) })));
      this.readyPlaces.push(Object.freeze({ search, places: found, ...(stands ? {} : { reason: 'from' as const }) }));
    });
    return search;
  }
}

/** Points of the world (null: malformed, or too many). */
function pointsOf(v: readonly P3[] | undefined): readonly Point[] | null {
  if (v === undefined) return [];
  return Array.isArray(v) && v.length <= POINTS && v.every(isPoint) ? v.map(point) : null;
}

/** What a place is to be like, as places are looked for (null: something in it is malformed). `lot` is what those by chance are drawn with. */
function wantedOf(from: P3, w: NavWalker, o: NavPlacesOptions, lot: number): Omit<PlacesRequest, 'clear'> | null {
  const height = o.height ?? DEFAULT_CONTROLLER_CAPSULE.height;
  const { within = WITHIN, count = 1, gap = GAP, low = height, eyes = EYES * height, apart = [], side, order = 'near' } = o;
  const hiddenFrom = pointsOf(o.hiddenFrom);
  const sees = pointsOf(o.sees);
  const avoid = roundsOf(o.avoid);
  if (!inRange(within, 0, WITHIN_MOST) || !inRange(count, 1, PLACES_MOST) || !inRange(gap, 0, WITHIN_MOST) || !inRange(low, 0, HEIGHT_MAX) || !inRange(eyes, 0, HEIGHT_MAX)) return null;
  if (hiddenFrom === null || sees === null || avoid === null || (order !== 'near' && order !== 'any')) return null;
  if (!Array.isArray(apart) || apart.length > APART || !apart.every((a) => typeof a === 'object' && a !== null && isPoint(a.at) && inRange(a.radius, 0, 1e4))) return null;
  let toward: PlacesRequest['side'];
  if (side !== undefined) {
    if (typeof side !== 'object' || side === null || !isPoint(side.of) || !isPoint(side.toward) || !inRange(side.degrees, 1, 360)) return null;
    const [dx, dz] = [side.toward[0] - side.of[0], side.toward[2] - side.of[2]];
    const far = Math.hypot(dx, dz);
    if (far === 0) return null;
    toward = { x: side.of[0], z: side.of[2], dx: dx / far, dz: dz / far, cos: Math.cos((side.degrees * Math.PI) / 360) };
  }
  return {
    from: point(from), radius: w.radius, within, count: Math.floor(count), gap, low, eyes, hiddenFrom, sees,
    ...(avoid.length > 0 ? { avoid } : {}),
    ...(apart.length > 0 ? { apart: apart.map((a) => ({ x: a.at[0], z: a.at[2], radius: a.radius })) } : {}),
    ...(toward !== undefined ? { side: toward } : {}),
    ...(order === 'any' ? { lot } : {}),
  };
}

/** Ground to rather go round, as the ways are asked for (null: it is malformed). */
export function roundsOf(v: NavPathOptions['avoid']): { x: number; z: number; radius: number; cost: number }[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > AVOIDED) return null;
  const out: { x: number; z: number; radius: number; cost: number }[] = [];
  for (const a of v as readonly unknown[]) {
    const o = a as { at?: unknown; radius?: unknown; cost?: unknown } | null;
    if (typeof o !== 'object' || o === null || !isPoint(o.at) || !inRange(o.radius, 0, 1e4) || !inRange(o.cost, 0, 1e4)) return null;
    out.push({ x: o.at[0], z: o.at[2], radius: o.radius, cost: o.cost });
  }
  return out;
}

/** A body of the physics world as the floors are read from it: the shapes are the same. */
function solidOf(spec: StaticColliderSpec3D): Solid {
  return { id: spec.entityId, shape: spec.shape as SolidShape, position: spec.position, rotation: spec.rotation, ...(spec.maxSlope !== undefined ? { maxSlope: spec.maxSlope } : {}), ...(spec.oneWay === true ? { oneWay: true } : {}) };
}
