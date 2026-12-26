/**
 * Ways over the floors of a level: from where somebody stands to a point,
 * round what is in between, with room to spare where there is some, and
 * straight across open ground.
 *
 * A way is looked for over the patches of the level first, which also tells
 * soon when there is none; then from place to place along the patches it
 * goes through; then its corners are cut. One at a time, in small pieces of
 * work.
 */
import { grownArray, PathSearch, type SearchGraph } from '@thirdlight/shared';

import { CELL } from './columns';
import { NONE, UNKNOWN, type Floors, type Place } from './floors';
import { patchesOf, type Patches } from './patches';
import { away, flat } from './plan';
import type { Point } from './solids';
import { ROOMS, SIDE, type Tile } from './tile';
import { STRETCH } from './work';

/** Ground a way rather goes round: a metre in its middle counts `cost` metres more, less toward its rim. */
export interface Avoid {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly cost: number;
  /** m: nearer to its middle than this there is no getting by (somebody stands there): a way leads through it only when there is hardly another one. */
  readonly core?: number;
}

/** What a metre through the core of such ground counts more (m): some twenty metres round are shorter than past one who stands in a door. */
const CORE = 15;

export interface WayRequest {
  readonly from: Point;
  readonly to: Point;
  /** Half the width of who walks (m). */
  readonly radius: number;
  readonly avoid?: readonly Avoid[];
}

/**
 * `found`: the way leads to the point, or to the nearest place to it where
 * the walker fits. `partial`: it leads as near as one gets. `unreachable`:
 * there is no floor to start from, or none nearer than where it stands.
 */
export type WayStatus = 'found' | 'partial' | 'unreachable';

export interface Way {
  readonly status: WayStatus;
  /** What there was no floor for: where the walker stands (`from`), or the point (`to`: the way leads as near as one gets). */
  readonly reason?: 'from' | 'to';
  /** Where it turns, from the place stood at to its end. */
  readonly points: readonly Point[];
  readonly length: number;
}

/** A point stands for the nearest place to it, this far away at most (m). */
const NEAR = 2;
/** Who has this much room beside it walks at ease (m): less makes a metre count for more, up to so much. */
const EASE = 0.4;
const TIGHT = 0.6;
/** A straight stretch keeps this much more room than the walker needs, where there is that much (m). */
const BERTH = 0.25;
/** After so many patches the other end is looked at too: that it is shut in is found out sooner from there. */
const DOUBT = 60;
const PROBE = 1000;
/** Shut out, one comes as near as one gets: once so many more patches are no nearer, that is it. */
const NEARER = 400;
/** A way is given up after so many patches (each two metres of floor a side). */
const MOST = 20000;
/** So often it is looked for again when the floors change meanwhile. */
const AGAIN = 3;
/** Along the patches of a way, one heads for the middle of the patch so many further on. */
const AHEAD = 2;
/** What is still to go counts for so much more than it is: fewer places are looked at, and the way is hardly longer. */
const HURRY = 1.1;
/** The work of looking at a place, at a patch and at what is beside a floor, as the reading of tiles counts it. */
const PLACE_WORK = 30;
const PATCH_WORK = 90;
const BESIDE_WORK = 5;
const DIAGONAL = CELL * Math.SQRT2;

/** Numbers for what a search meets: each is one of the things (a floor, a patch) of an owner (its tile). */
class Met<T extends object> {
  private readonly slots = new Map<T, Int32Array>();
  private readonly spare: Int32Array[] = [];
  private lastOwner: T | null = null;
  private last: Int32Array = new Int32Array(0);
  private owners: T[] = [];
  private indices = new Int32Array(256);
  private size = 0;

  clear(): void {
    for (const s of this.slots.values()) this.spare.push(s);
    this.slots.clear();
    this.lastOwner = null;
    this.owners = [];
    this.size = 0;
  }

  /** The number of one of the `count` things of an owner. */
  node(owner: T, index: number, count: number): number {
    if (owner !== this.lastOwner) {
      let s = this.slots.get(owner);
      if (s === undefined) {
        const old = this.spare.pop();
        s = old !== undefined && old.length >= count ? old.fill(0) : new Int32Array(Math.max(1024, count));
        this.slots.set(owner, s);
      }
      this.last = s;
      this.lastOwner = owner;
    }
    const known = this.last[index]!;
    if (known !== 0) return known - 1;
    const n = this.size++;
    if (n === this.indices.length) this.indices = grownArray(this.indices, n * 2);
    this.owners[n] = owner;
    this.indices[n] = index;
    this.last[index] = n + 1;
    return n;
  }

  owner(node: number): T {
    return this.owners[node]!;
  }
  index(node: number): number {
    return this.indices[node]!;
  }
}

/** What a stretch of ground counts for more, for those who avoid some of it. */
function dearer(avoid: readonly Avoid[], x: number, z: number): number {
  let more = 0;
  for (const a of avoid) {
    const d = flat(x - a.x, z - a.z);
    if (d < a.radius) more += a.cost * (1 - d / a.radius);
    if (a.core !== undefined && d < a.core) more += CORE;
  }
  return more;
}

/** The patches of a level as a graph. */
class PatchGraph implements SearchGraph {
  readonly met = new Met<Patches>();
  /** The tile whose patches are to be found next: somebody asked about them. */
  private missing: Tile | null = null;
  private floors: Floors | null = null;
  private radius = 0;
  private avoid: readonly Avoid[] = [];

  constructor(private readonly known: WeakMap<Tile, Map<number, Patches>>) {}

  begin(floors: Floors, radius: number, avoid: readonly Avoid[]): void {
    this.met.clear();
    this.missing = null;
    this.floors = floors;
    this.radius = radius;
    this.avoid = avoid;
  }

  /** The patches of a tile (null: they are missing, for `find`). */
  patches(tile: Tile): Patches | null {
    const p = this.known.get(tile)?.get(this.radius);
    if (p !== undefined) return p;
    this.missing = tile;
    return null;
  }

  /** Finds the patches somebody asked about in vain. */
  *find(): Generator<number, void> {
    const tile = this.missing;
    if (tile === null) return;
    this.missing = null;
    const p = yield* patchesOf(this.floors!, tile, this.radius);
    let by = this.known.get(tile);
    if (by === undefined) this.known.set(tile, (by = new Map()));
    by.set(this.radius, p);
  }

  /** Goes on with a search over the patches; what it yields is the work that was, 0: a tile has to be read first. */
  *goOn(search: PathSearch): Generator<number, void> {
    const before = search.expanded;
    search.run(STRETCH / PATCH_WORK);
    const work = (search.expanded - before) * PATCH_WORK;
    if (work > 0 || this.missing === null) yield search.status === 'open' ? work : work + 1;
    yield* this.find();
  }

  node(p: Patches, i: number): number {
    return this.met.node(p, i, p.count);
  }
  *nodeAt(at: Place): Generator<number, number> {
    if (this.patches(at.tile) === null) yield* this.find();
    const p = this.patches(at.tile)!;
    return this.node(p, p.of[at.floor]!);
  }

  /** At least this far (m) from the middle of a patch to a point. */
  distance(node: number, to: Point): number {
    const p = this.met.owner(node);
    const i = this.met.index(node);
    return away(p.x[i]! - to.x, p.y[i]! - to.y, p.z[i]! - to.z);
  }

  /** The floors at a patch's rim: what `beside` looks at. */
  rim(p: Patches, i: number): number {
    return p.rimFrom[i + 1]! - p.rimFrom[i]!;
  }

  /** The patches walked to from one (false: what is beside it is not known yet). */
  beside(p: Patches, i: number, visit: (q: Patches, j: number) => void): boolean {
    for (let n = p.from[i]!; n < p.from[i + 1]!; n += 1) visit(p, p.to[n]!);
    const floors = this.floors!;
    let last: Patches | null = null;
    let lastIndex = -1;
    for (let n = p.rimFrom[i]!; n < p.rimFrom[i + 1]!; n += 1) {
      const g = floors.beside(p.tile, p.rim[n]! >> 2, p.rim[n]! & 3);
      if (g === UNKNOWN) return false;
      if (g === NONE) continue;
      const q: Patches | null = last !== null && last.tile === floors.there ? last : this.patches(floors.there!);
      if (q === null) return false;
      const j = q.of[g]!;
      if (j === -1 || (q === last && j === lastIndex)) continue;
      last = q;
      lastIndex = j;
      visit(q, j);
    }
    return true;
  }

  steps(node: number, step: (to: number, cost: number) => void): void | 'later' {
    const p = this.met.owner(node);
    const i = this.met.index(node);
    const known = this.beside(p, i, (q, j) => {
      const far = away(q.x[j]! - p.x[i]!, q.y[j]! - p.y[i]!, q.z[j]! - p.z[i]!);
      step(this.node(q, j), this.avoid.length === 0 ? far : far * (1 + dearer(this.avoid, q.x[j]!, q.z[j]!)));
    });
    return known ? undefined : 'later';
  }
}

/** For each patch along a way: what to head for from there, and how far it is from that to the end (−1: the way does not go there). */
interface Course {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly rest: Float64Array;
}

/** The places of the patches a way goes through, as a graph. */
class FloorGraph implements SearchGraph {
  readonly met = new Met<Tile>();
  private floors: Floors | null = null;
  private radius = 0;
  private avoid: readonly Avoid[] = [];
  private readonly courses = new Map<Tile, { readonly of: Int16Array; readonly course: Course }>();
  private readonly sideFloor = [0, 0, 0, 0];
  private readonly sideTile: (Tile | null)[] = [null, null, null, null];

  begin(floors: Floors, radius: number, avoid: readonly Avoid[]): void {
    this.met.clear();
    this.courses.clear();
    this.floors = floors;
    this.radius = radius;
    this.avoid = avoid;
  }

  /** The way goes through a patch: from there one heads for (x, z), which is `rest` from the end. `over`: also where that was said before. */
  through(p: Patches, i: number, x: number, z: number, rest: number, over: boolean): void {
    let c = this.courses.get(p.tile);
    if (c === undefined) this.courses.set(p.tile, (c = { of: p.of, course: { x: new Float64Array(p.count), z: new Float64Array(p.count), rest: new Float64Array(p.count).fill(-1) } }));
    if (c.course.rest[i]! >= 0 && !over) return;
    c.course.x[i] = x;
    c.course.z[i] = z;
    c.course.rest[i] = rest;
  }

  node(tile: Tile, floor: number): number {
    return this.met.node(tile, floor, tile.y.length);
  }
  place(node: number): Place {
    const tile = this.met.owner(node);
    const floor = this.met.index(node);
    return { x: this.floors!.x(tile, floor, this.radius), y: tile.y[floor]!, z: this.floors!.z(tile, floor, this.radius), tile, floor };
  }

  /** About how far it is from a place to the end of the way. */
  toGo(node: number): number {
    const t = this.met.owner(node);
    const f = this.met.index(node);
    const { of, course } = this.courses.get(t)!;
    const p = of[f]!;
    const c = t.column[f]!;
    const dx = Math.abs((t.tx * SIDE + (c % SIDE) + 0.5) * CELL - course.x[p]!);
    const dz = Math.abs((t.tz * SIDE + Math.floor(c / SIDE) + 0.5) * CELL - course.z[p]!);
    return course.rest[p]! + Math.max(dx, dz) + Math.min(dx, dz) * (Math.SQRT2 - 1);
  }

  private open(t: Tile, f: number): boolean {
    if (!this.floors!.fits(t, f, this.radius)) return false;
    const c = this.courses.get(t);
    return c !== undefined && c.course.rest[c.of[f]!]! >= 0;
  }

  steps(node: number, step: (to: number, cost: number) => void): void {
    const { sideFloor, sideTile } = this;
    const floors = this.floors!;
    const t = this.met.owner(node);
    const f = this.met.index(node);
    for (let a = 0; a < 4; a += 1) {
      const g = floors.beside(t, f, a);
      const o = floors.there;
      const open = g >= 0 && this.open(o!, g);
      sideTile[a] = o;
      sideFloor[a] = open ? g : NONE;
      if (open) this.to(t.y[f]!, o!, g, CELL, step);
    }
    // Across a corner only where both sides are open: nobody slips between two things that touch.
    for (let a = 0; a < 4; a += 1) {
      const b = (a + 1) & 3;
      if (sideFloor[a] === NONE || sideFloor[b] === NONE) continue;
      const g = floors.beside(sideTile[a]!, sideFloor[a]!, b);
      if (g >= 0 && this.open(floors.there!, g)) this.to(t.y[f]!, floors.there!, g, DIAGONAL, step);
    }
  }

  private to(y: number, o: Tile, g: number, far: number, step: (to: number, cost: number) => void): void {
    const spare = o.room[g]! / ROOMS - this.radius;
    let dear = spare < EASE ? 1 + TIGHT * (1 - Math.max(0, spare) / EASE) : 1;
    if (this.avoid.length > 0) dear += dearer(this.avoid, this.floors!.x(o, g, this.radius), this.floors!.z(o, g, this.radius));
    step(this.node(o, g), far * dear + Math.abs(o.y[g]! - y) * 0.5);
  }
}

const nowhere = (reason?: 'from' | 'to'): Way => ({ status: 'unreachable', ...(reason !== undefined ? { reason } : {}), points: [], length: 0 });

/** Finds ways, one at a time. */
export class WayFinder {
  private readonly known = new WeakMap<Tile, Map<number, Patches>>();
  private readonly patches = new PatchGraph(this.known);
  private readonly search = new PathSearch();
  private readonly back = new PatchGraph(this.known);
  private readonly probe = new PathSearch();
  private readonly graph = new FloorGraph();
  private readonly walk = new PathSearch();

  /**
   * Looks for one way. Every value it yields is the work done since the
   * last; 0: a tile it needs has not been read yet, it is of no use to go on
   * before that.
   */
  *find(floors: Floors, request: WayRequest): Generator<number, Way> {
    for (let more = AGAIN; ; more -= 1) {
      const { anew } = floors;
      const way = yield* this.look(floors, request, more === 0);
      // Some of the floors were read anew meanwhile (a door has shut): what was put together from two readings of them may not hang together.
      if (way !== null && (way.status === 'found' || floors.anew === anew || more === 0)) return way;
    }
  }

  /** The way as the floors are now (null: one of its ends was read anew meanwhile; `anyhow`: then it is as good as it gets). */
  private *look(floors: Floors, request: WayRequest, anyhow: boolean): Generator<number, Way | null> {
    const { radius } = request;
    const avoid = request.avoid ?? [];
    const from = yield* this.place(floors, request.from, radius);
    if (from === null) return nowhere('from');
    const to = yield* this.place(floors, request.to, radius);
    const reason = to === null ? 'to' : undefined;
    if (to !== null && avoid.length === 0 && floors.straight(from, to.x, to.z, radius + BERTH) === Infinity && floors.there === to.tile && floors.floor === to.floor) return wayOver('found', [from, to]);
    try {
      this.patches.begin(floors, radius, avoid);
      const found = yield* this.overPatches(floors, from, to, request.to, radius, anyhow);
      if (found === null) return null;
      const end = found && to !== null ? to : this.nearestIn(floors, found ? this.search.target : this.search.closest, request.to, radius);
      if (end.tile === from.tile && end.floor === from.floor && !found) return nowhere(reason);
      this.graph.begin(floors, radius, avoid);
      yield* this.course(this.search.path(found ? this.search.target : this.search.closest), end);
      const { graph, walk } = this;
      walk.start(graph, { from: graph.node(from.tile, from.floor), target: graph.node(end.tile, end.floor), estimate: (n) => HURRY * graph.toGo(n), once: true });
      for (let before = 0; walk.run(STRETCH / PLACE_WORK) === 'open'; before = walk.expanded) yield (walk.expanded - before) * PLACE_WORK;
      if (walk.status !== 'found') return nowhere(reason);
      const points = yield* this.straighten(floors, from, walk.path(), end, radius, avoid);
      return { ...wayOver(found ? 'found' : 'partial', points), ...(reason !== undefined ? { reason } : {}) };
    } finally {
      this.patches.met.clear();
      this.back.met.clear();
      this.graph.met.clear();
    }
  }

  private *place(floors: Floors, p: Point, radius: number): Generator<number, Place | null> {
    for (;;) {
      const at = floors.nearest(p, radius, NEAR);
      if (at !== UNKNOWN) {
        yield PLACE_WORK * 10;
        return at;
      }
      yield 0;
    }
  }

  /** Looks for a way over the patches: whether the end is reached (null: one of its ends was read anew meanwhile). */
  private *overPatches(floors: Floors, from: Place, to: Place | null, end: Point, radius: number, anyhow: boolean): Generator<number, boolean | null> {
    const { patches, search, back, probe } = this;
    const start = yield* patches.nodeAt(from);
    const target = to !== null ? yield* patches.nodeAt(to) : undefined;
    search.start(patches, { from: start, ...(target !== undefined ? { target } : {}), estimate: (n) => patches.distance(n, to ?? end) });
    let shut = to === null;
    let probing = false;
    let nearest = Infinity;
    let since = 0;
    for (;;) {
      yield* patches.goOn(search);
      if (search.status === 'found') return true;
      if (!anyhow && !(floors.holds(from.tile) && (to === null || floors.holds(to.tile)))) return null;
      if (search.status !== 'open') return false;
      if (search.expanded > MOST) return false;
      if (shut) {
        const near = patches.distance(search.closest, to ?? end);
        if (near < nearest - CELL) {
          nearest = near;
          since = search.expanded;
        } else if (search.expanded - since > NEARER) return false;
        continue;
      }
      if (search.expanded < DOUBT || (probing && (probe.status !== 'open' || probe.expanded > PROBE))) continue;
      if (!probing) {
        probing = true;
        back.begin(floors, radius, []);
        const there = yield* back.nodeAt(to!);
        const here = yield* back.nodeAt(from);
        probe.start(back, { from: there, target: here });
      }
      yield* back.goOn(probe);
      shut = probe.status === 'done';
    }
  }

  /** The place in a patch nearest to a point. */
  private nearestIn(floors: Floors, node: number, p: Point, radius: number): Place {
    const { tile, of } = this.patches.met.owner(node);
    const patch = this.patches.met.index(node);
    let best = of.indexOf(patch);
    let least = Infinity;
    for (let f = best; f < of.length; f += 1) {
      if (of[f] !== patch) continue;
      const far = (floors.x(tile, f, radius) - p.x) ** 2 + (floors.z(tile, f, radius) - p.z) ** 2;
      if (far >= least) continue;
      least = far;
      best = f;
    }
    return { x: floors.x(tile, best, radius), y: tile.y[best]!, z: floors.z(tile, best, radius), tile, floor: best };
  }

  /** Lays the course over a row of patches and those beside it, from its end back. */
  private *course(nodes: readonly number[], end: Place): Generator<number, void> {
    const { patches, graph } = this;
    let work = nodes.length * 10;
    const row = nodes.map((n) => ({ p: patches.met.owner(n), i: patches.met.index(n) }));
    const last = row.length - 1;
    const rest = new Float64Array(row.length);
    const middle = (n: number): { x: number; z: number } => (n >= last ? end : { x: row[n]!.p.x[row[n]!.i]!, z: row[n]!.p.z[row[n]!.i]! });
    for (let n = last - 1; n >= 0; n -= 1) rest[n] = rest[n + 1]! + flat(middle(n).x - middle(n + 1).x, middle(n).z - middle(n + 1).z);
    for (let n = last; n >= 0; n -= 1) {
      const aim = Math.min(last, n + AHEAD);
      const { x, z } = middle(aim);
      graph.through(row[n]!.p, row[n]!.i, x, z, rest[aim]!, true);
      patches.beside(row[n]!.p, row[n]!.i, (q, j) => graph.through(q, j, x, z, rest[aim]!, false));
      work += patches.rim(row[n]!.p, row[n]!.i) * BESIDE_WORK;
      if (work < STRETCH) continue;
      yield work;
      work = 0;
    }
    yield work;
  }

  /** The corners of a way over places that follow each other: straight for as long as there is room beside. */
  private *straighten(floors: Floors, from: Place, nodes: readonly number[], end: Place, radius: number, avoid: readonly Avoid[]): Generator<number, Point[]> {
    const { graph } = this;
    const last = nodes.length - 1;
    const at = (i: number): Place => (i === last ? end : graph.place(nodes[i]!));
    const out: Point[] = [from];
    let here = from;
    let i = 0;
    let work = 0;
    /** Whether going straight leads further into ground to avoid than both its ends are: the way round was there for a reason. */
    const intoAvoided = (p: Place): boolean =>
      avoid.some((a) => {
        const [dx, dz] = [p.x - here.x, p.z - here.z];
        const along = Math.min(1, Math.max(0, ((a.x - here.x) * dx + (a.z - here.z) * dz) / Math.max(1e-9, dx * dx + dz * dz)));
        const least = Math.min(a.radius, flat(here.x - a.x, here.z - a.z), flat(p.x - a.x, p.z - a.z));
        return flat(here.x + dx * along - a.x, here.z + dz * along - a.z) < least - CELL;
      });
    const clear = (j: number, room: number): boolean => {
      const p = at(j);
      if (intoAvoided(p)) return false;
      const far = floors.straight(here, p.x, p.z, room);
      work += PLACE_WORK * (2 + Math.floor(Math.min(far, 40) / 2));
      return far === Infinity && floors.there === p.tile && floors.floor === p.floor;
    };
    /** The furthest place that is walked to straight, up to `most`. */
    function* furthest(room: number, most: number): Generator<number, number> {
      let good = i;
      /** The nearest place that is known not to be (beyond `most`: none is). */
      let bad = most + 1;
      for (let hop = 1; good < most && bad - good > 1; hop *= 2) {
        const next = bad > most ? Math.min(most, i + hop) : (good + bad) >> 1;
        if (clear(next, room)) good = next;
        else bad = next;
        if (work < STRETCH) continue;
        yield work;
        work = 0;
      }
      return good;
    }
    while (i < last) {
      let next = yield* furthest(radius + BERTH, last);
      if (next <= i + 1) {
        // A tight place: on through it, to where there is room again.
        let open = i + 1;
        while (open < last && graph.met.owner(nodes[open]!).room[graph.met.index(nodes[open]!)]! / ROOMS < radius + BERTH) open += 1;
        next = Math.max(i + 1, yield* furthest(radius, open));
      }
      here = at(next);
      out.push(here);
      i = next;
    }
    yield work;
    if (last === 0) out.push(end);
    return out;
  }
}

function wayOver(status: WayStatus, places: readonly Point[]): Way {
  const points = places.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  let length = 0;
  for (let i = 1; i < points.length; i += 1) length += away(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y, points[i]!.z - points[i - 1]!.z);
  return { status, points, length };
}
