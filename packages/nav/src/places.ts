/**
 * Places to go to: where somebody can stand, no further away than so many
 * metres to walk, who then is out of sight of some points, or sees others.
 *
 * It goes out over the patches of the level from where whoever asks stands,
 * so what is found is walked to, and how far it is counts by the way, not
 * through a wall. What is looked at on the patches it comes to: places
 * beside something that stands there when one has to hide, a place in each
 * square metre otherwise. They are tried out one after another, the nearest
 * by the way first, until there are as many as were asked for.
 *
 * Who asks says what can be seen from where: here one only knows what is
 * walked on.
 */
import { PathSearch } from '@thirdlight/shared';

import { CELL } from './columns';
import type { Floors, Place } from './floors';
import { PatchGraph, type Avoid, type KnownPatches } from './patch-graph';
import type { Patches } from './patches';
import { flat } from './plan';
import type { Point } from './solids';
import { ROOMS, SIDE } from './tile';
import { placeAt } from './ways';
import { STRETCH } from './work';

export interface PlacesRequest {
  /** Where whoever goes there stands. */
  readonly from: Point;
  /** Half the width of who goes there (m). */
  readonly radius: number;
  /** m: no way to a place is longer. */
  readonly within: number;
  /** So many places at most ... */
  readonly count: number;
  /** ... and so far from each other at least (m). */
  readonly gap: number;
  /** Ground the ways there rather go round. */
  readonly avoid?: readonly Avoid[];
  /** No place is in one of these rounds. */
  readonly apart?: readonly { readonly x: number; readonly z: number; readonly radius: number }[];
  /** Only places in this part of what is round (x, z): from there toward (dx, dz), which is one metre long, `cos` being that of half its width. */
  readonly side?: { readonly x: number; readonly z: number; readonly dx: number; readonly dz: number; readonly cos: number };
  /** Nobody `low` metres tall is seen there from these points. */
  readonly hiddenFrom?: readonly Point[];
  readonly low?: number;
  /** All of these are seen by somebody there whose eyes are `eyes` metres up when they stand upright, or who takes a step aside. */
  readonly sees?: readonly Point[];
  readonly eyes?: number;
  /** Any of the places, as they are drawn by lot with this number; absent: the nearest first. */
  readonly lot?: number;
  /** Whether nothing is in between two points. */
  readonly clear?: (a: Point, b: Point) => boolean;
}

export interface FoundPlace {
  readonly at: Point;
  /** m: about how long the way there is. */
  readonly way: number;
  /** Where one stands to see what `sees` names: upright at the place, or a step beside it (null: nothing had to be seen). */
  readonly look: Point | null;
}

export interface Places {
  /** Whether whoever asked stands on a floor at all. */
  readonly stands: boolean;
  /** The nearest first. */
  readonly places: readonly FoundPlace[];
}

/** A place to hide is so near to what one hides behind at least: the body's side is this far off it (m). */
const BESIDE = 0.35;
/** Places looked at on a patch: a side of the square, in columns, of which one is taken (half a metre, one metre). */
const CLOSE = 2;
const OPEN = 4;
/** Columns a side of a patch. */
const BLOCK = 8;
/** Steps to the side to look out from behind something (m). */
const STEPS = [0.45, 0.7, 0.95] as const;
/** What of a body has to be hidden: shares of its height, and of its half width to both sides. */
const HEAD = 0.93;
const SHOULDERS = 0.65;
const LEGS = 0.25;
const SIDES = 0.85;
/** Looks from point to point one search takes at most, and what each counts for. */
const LOOKS = 700;
const LOOK_WORK = 250;
/** What a floor and a place taken in count for. */
const FLOOR_WORK = 2;
const TAKE_WORK = 20;
/** ... and a metre straight on. */
const METRE_WORK = 15;
/** The places are put in order by half metres of the way there, or by lot into as many heaps. */
const HEAP = 0.5;
const LOTS = 64;

/**
 * The way over the patches goes from middle to middle, along two sides where one would go across: it is longer than the
 * way one walks by up to `CORNERS`, and by about so much that `ACROSS` of it is what one walks.
 */
const CORNERS = Math.SQRT2;
const ACROSS = 0.8;

/** A place that is tried out. */
interface Spot {
  readonly p: Patches;
  readonly floor: number;
  /** m: how long the way there is if it goes straight, and if it does not. */
  readonly straight: number;
  readonly round: number;
  /** It is a good one, only not as near as it looked: where one looks out from there. */
  look: Point | null;
}

/** m: how far a place is as far as one knows. */
const way = (s: Spot): number => (s.look === null ? s.straight : s.round);

/** Shares out numbers by lot: the same ones for the same number. */
function drawn(lot: number, n: number): number {
  let h = Math.imul(lot ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(n + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x27d4eb2f);
  return (h ^ (h >>> 13)) >>> 0;
}

/** Finds places, for one question at a time. */
export class PlaceFinder {
  private readonly patches: PatchGraph;
  private readonly search = new PathSearch();

  constructor(known: KnownPatches) {
    this.patches = new PatchGraph(known);
  }

  /** Every value it yields is the work done since the last; 0: a tile it needs has not been read yet. */
  *find(floors: Floors, request: PlacesRequest): Generator<number, Places> {
    const from = yield* placeAt(floors, request.from, request.radius);
    if (from === null) return { stands: false, places: [] };
    const { patches, search } = this;
    try {
      patches.begin(floors, request.radius, request.avoid ?? []);
      search.start(patches, { from: yield* patches.nodeAt(from), maxCost: request.within * CORNERS });
      do yield* patches.goOn(search);
      while (search.status === 'open');
      const heaps = yield* this.spots(floors, from, request);
      return { stands: true, places: yield* this.tryOut(floors, from, heaps, request) };
    } finally {
      patches.met.clear();
    }
  }

  /** What is worth trying out, in heaps: those to try first in the first. */
  private *spots(floors: Floors, from: Place, request: PlacesRequest): Generator<number, readonly Spot[][]> {
    const { patches, search } = this;
    const { radius, within, lot } = request;
    const hides = (request.hiddenFrom?.length ?? 0) > 0;
    const square = hides ? CLOSE : OPEN;
    const across = BLOCK / square;
    const near = (radius + BESIDE) * ROOMS;
    // The ways to the patches, tile by tile.
    const ways = new Map<Patches, Float64Array>();
    search.forEachSettled((node, cost) => {
      const p = patches.met.owner(node);
      let of = ways.get(p);
      if (of === undefined) ways.set(p, (of = new Float64Array(p.count).fill(Infinity)));
      of[patches.met.index(node)] = cost;
    });
    const heaps: Spot[][] = Array.from({ length: lot === undefined ? Math.ceil(within / HEAP) + 1 : LOTS }, () => []);
    let work = search.settledCount * 2;
    for (const [p, costs] of ways) {
      const { tile } = p;
      const best = new Int32Array(p.count * across * across).fill(-1);
      for (let f = 0; f < p.of.length; f += 1) {
        work += FLOOR_WORK;
        if (work >= STRETCH) {
          yield work;
          work = 0;
        }
        const patch = p.of[f]!;
        if (patch === -1 || costs[patch] === Infinity) continue;
        const room = tile.room[f]!;
        // One hides close to what is there, and stands in the open with room round one.
        if (hides && room > near) continue;
        const c = tile.column[f]!;
        const i = patch * across * across + Math.floor((Math.floor(c / SIDE) % BLOCK) / square) * across + Math.floor(((c % SIDE) % BLOCK) / square);
        const other = best[i]!;
        if (other === -1 || (hides ? room < tile.room[other]! : room > tile.room[other]!)) best[i] = f;
      }
      for (const f of best) {
        if (f === -1) continue;
        work += TAKE_WORK;
        const patch = p.of[f]!;
        const x = floors.x(tile, f, radius);
        const z = floors.z(tile, f, radius);
        const straight = flat(x - from.x, z - from.z);
        if (straight > within || !lies(request, x, z)) continue;
        const heap = lot === undefined ? Math.floor(straight / HEAP) : drawn(lot, Math.floor(x / CELL) * 7919 + Math.floor(z / CELL)) % LOTS;
        heaps[heap]!.push({ p, floor: f, straight, round: Math.max(straight, costs[patch]! * ACROSS), look: null });
      }
    }
    yield work;
    return heaps;
  }

  private *tryOut(floors: Floors, from: Place, heaps: readonly Spot[][], request: PlacesRequest): Generator<number, FoundPlace[]> {
    const { radius, count, gap, within, lot } = request;
    const straight = (request.avoid?.length ?? 0) === 0;
    const out: FoundPlace[] = [];
    const see = new Looks(request);
    let work = 0;
    for (const heap of heaps) {
      if (lot === undefined) heap.sort((a, b) => way(a) - way(b));
      // What turns out to be further away joins a later heap, or this one at its end.
      for (const spot of heap) {
        if (work >= STRETCH) {
          yield work;
          work = 0;
        }
        const { tile } = spot.p;
        const { floor } = spot;
        const place: Place = { x: floors.x(tile, floor, radius), y: tile.y[floor]!, z: floors.z(tile, floor, radius), tile, floor };
        work += TAKE_WORK;
        if (!out.every((o) => flat(o.at.x - place.x, o.at.z - place.z) >= gap)) continue;
        let far = spot.round;
        if (spot.look === null) {
          const before = see.taken;
          const look = see.hidden(place, radius) ? see.from(floors, place, radius) : null;
          work += (see.taken - before) * LOOK_WORK;
          if (see.taken >= LOOKS) return this.inOrder(out);
          if (look === null) continue;
          spot.look = look;
          if (straight) {
            work += Math.ceil(spot.straight) * METRE_WORK;
            if (floors.straight(from, place.x, place.z, radius) === Infinity && floors.there === tile && floors.floor === floor) far = spot.straight;
          }
          if (far > within) continue;
          if (lot === undefined && far > spot.straight + HEAP) {
            heaps[Math.floor(far / HEAP)]!.push(spot);
            continue;
          }
        }
        out.push({ at: { x: place.x, y: place.y, z: place.z }, way: far, look: request.sees === undefined || request.sees.length === 0 ? null : spot.look });
        if (out.length === count) return this.inOrder(out);
      }
    }
    yield work;
    return this.inOrder(out);
  }

  private inOrder(found: FoundPlace[]): FoundPlace[] {
    return found.sort((a, b) => a.way - b.way);
  }
}

/** Whether a place is where one may look for it: in no round to keep out of, and on the right side. */
function lies({ apart, side }: PlacesRequest, x: number, z: number): boolean {
  if (side !== undefined) {
    const far = flat(x - side.x, z - side.z);
    if ((x - side.x) * side.dx + (z - side.z) * side.dz < side.cos * far) return false;
  }
  return apart === undefined || apart.every((a) => flat(x - a.x, z - a.z) >= a.radius);
}

/** What is seen from a place, and from where it is seen. */
class Looks {
  taken = 0;
  private readonly hiddenFrom: readonly Point[];
  private readonly sees: readonly Point[];
  private readonly low: number;
  private readonly eyes: number;

  constructor(private readonly request: PlacesRequest) {
    this.hiddenFrom = request.hiddenFrom ?? [];
    this.sees = request.sees ?? [];
    this.low = request.low ?? 0;
    this.eyes = request.eyes ?? 0;
  }

  private clear(a: Point, b: Point): boolean {
    this.taken += 1;
    return this.request.clear?.(a, b) ?? true;
  }

  /** Whether none of those one hides from sees anything of a body there. */
  hidden(at: Point, radius: number): boolean {
    const { low } = this;
    for (const eye of this.hiddenFrom) {
      const far = Math.max(1e-6, flat(at.x - eye.x, at.z - eye.z));
      const sx = (-(at.z - eye.z) / far) * radius * SIDES;
      const sz = ((at.x - eye.x) / far) * radius * SIDES;
      if (this.clear(eye, { x: at.x, y: at.y + low * HEAD, z: at.z })) return false;
      for (const s of [1, -1]) if (this.clear(eye, { x: at.x + sx * s, y: at.y + low * SHOULDERS, z: at.z + sz * s })) return false;
      if (this.clear(eye, { x: at.x, y: at.y + low * LEGS, z: at.z })) return false;
    }
    return true;
  }

  /** Where one stands to see all there is to see: upright there, or a step aside when one hides (null: one does not see it). */
  from(floors: Floors, at: Place, radius: number): Point | null {
    const { sees } = this;
    const all = (x: number, y: number, z: number): boolean => sees.every((p) => this.clear({ x, y: y + this.eyes, z }, p));
    if (all(at.x, at.y, at.z)) return { x: at.x, y: at.y, z: at.z };
    if (this.hiddenFrom.length === 0) return null;
    const to = sees[0]!;
    const far = Math.max(1e-6, flat(to.x - at.x, to.z - at.z));
    const sx = -(to.z - at.z) / far;
    const sz = (to.x - at.x) / far;
    for (const step of STEPS) {
      for (const s of [step, -step]) {
        const x = at.x + sx * s;
        const z = at.z + sz * s;
        if (floors.straight(at, x, z, radius) !== Infinity) continue;
        const y = floors.there!.y[floors.floor]!;
        if (all(x, y, z)) return { x, y, z };
      }
    }
    return null;
  }
}
