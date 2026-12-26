/**
 * Where one can walk in a level, kept up as the level changes: the bodies
 * that are solid, the floors read from them for each kind of walker, and the
 * ways asked for.
 *
 * Nothing is read before somebody asks for it, and what is asked for is done
 * in counted pieces of work, so many a step: the same steps give the same
 * answers on a fast machine and on a slow one.
 */
import { Floors, NARROWEST, tileKey, tileOf, UNKNOWN, type Place } from './floors';
import type { KnownPatches } from './patch-graph';
import { PlaceFinder, type Places, type PlacesRequest } from './places';
import { piecesOf, planBoxOf, type Piece, type PlanBox, type Point, type Solid, type SolidForm } from './solids';
import { REACH, SIDE, TILE, TileReader, type Gait, type Standing, type Tile } from './tile';
import { WayFinder, type Way, type WayRequest } from './ways';

/** What of the shapes round a tile counts in it (m). */
const AROUND = REACH + 0.5;
/** Putting a body down is as much work as so many places looked at (and more by its points). */
const PUT_WORK = 200;
/** A body over more tiles than this is looked for by its box, not listed at each of them. */
const WIDE = 64;
/** A tile whose bodies keep moving is read again this many steps after the last time at the soonest. */
const AGAIN = 30;
/** Tiles kept a kind of walker (some 60 kB each): past that, one nobody asked about for long goes, and is read again when it is asked for. */
const KEPT = 400;
/** Numbers kept of the pieces tiles are read from (8 bytes each): past that, those not needed for longest are made again when they are. */
const PIECES_KEPT = 1_000_000;

interface Body {
  readonly box: PlanBox;
  readonly maxSlope: number | undefined;
  readonly oneWay: boolean;
  /** The body once more, each time its pieces are made. */
  readonly again: () => Solid | null;
  gone: boolean;
  pieces: readonly Piece[] | null;
  /** How many numbers the pieces are made of. */
  numbers: number;
}

/** What is known of one tile of one kind of walker's floors. */
interface Known {
  readonly tx: number;
  readonly tz: number;
  readonly floors: Floors;
  tile: Tile | null;
  /** It is to be read, for the first time or again; `again`: something in it changed since the last time. */
  asked: boolean;
  again: boolean;
  readAt: number;
}

/** Somebody asked for something: `find` looks for it and tells them. */
interface Request {
  readonly id: number;
  readonly find: () => Generator<number, void>;
}

const EMPTY = { used: false, start: new Uint16Array(SIDE * SIDE + 1), column: new Uint16Array(0), y: new Float32Array(0), atX: new Int8Array(0), atZ: new Int8Array(0), room: new Uint8Array(0), stopX: new Int8Array(0), stopZ: new Int8Array(0), steep: new Uint8Array(0) };

export class WalkMap {
  private readonly bodies = new Map<string, Body>();
  private readonly at = new Map<number, Set<Body>>();
  private readonly wide = new Set<Body>();
  /** The bodies whose pieces are there, the one needed last at the end, and how many numbers those are. */
  private readonly made = new Set<Body>();
  private numbers = 0;
  private readonly kinds = new Map<string, { readonly floors: Floors; readonly known: Map<number, Known> }>();
  /** Tiles to read: those somebody waits for before those that changed. */
  private readonly wanted: Known[] = [];
  private readonly changed: Known[] = [];
  private readonly reader = new TileReader();
  private reading: { readonly known: Known; readonly work: Generator<number, Tile> } | null = null;
  private readonly patches: KnownPatches = new WeakMap();
  private readonly ways = new WayFinder(this.patches);
  private readonly places = new PlaceFinder(this.patches);
  private readonly requests: Request[] = [];
  private finding: { readonly id: number; readonly work: Generator<number, void> } | null = null;
  private lastId = 0;
  private step = 0;
  /** Everything that stands in the level has been put. Until then nothing is known of any floor: where nothing stands yet, something may still come. */
  complete = true;

  // ---- what is solid -----------------------------------------------------------------------

  /**
   * A body stands there from now on (one of the same name: instead of it).
   * `again` gives it once more whenever the floors round it are read: whoever
   * holds its points and triangles anyway says so, and they are not kept here
   * too. Gives the work that was done.
   */
  put(solid: Solid, again: () => Solid | null = () => solid): number {
    this.take(solid.id);
    const work = PUT_WORK + pointsOf(solid);
    const body: Body = { box: planBoxOf(solid), maxSlope: solid.maxSlope, oneWay: solid.oneWay === true, again, gone: false, pieces: null, numbers: 0 };
    if (!(body.box.maxX >= body.box.minX)) return work;
    this.bodies.set(solid.id, body);
    const { x0, x1, z0, z1, many } = span(body.box);
    if (many) this.wide.add(body);
    else {
      for (let tx = x0; tx <= x1; tx += 1) {
        for (let tz = z0; tz <= z1; tz += 1) {
          const key = tileKey(tx, tz);
          const here = this.at.get(key);
          if (here === undefined) this.at.set(key, new Set([body]));
          else here.add(body);
        }
      }
    }
    this.touch(body.box);
    return work;
  }

  /** A body is gone. */
  take(id: string): void {
    const body = this.bodies.get(id);
    if (body === undefined) return;
    this.bodies.delete(id);
    this.unmake(body);
    body.gone = true;
    if (!this.wide.delete(body)) {
      const { x0, x1, z0, z1 } = span(body.box);
      for (let tx = x0; tx <= x1; tx += 1) {
        for (let tz = z0; tz <= z1; tz += 1) {
          const key = tileKey(tx, tz);
          const here = this.at.get(key);
          here?.delete(body);
          if (here?.size === 0) this.at.delete(key);
        }
      }
    }
    this.touch(body.box);
  }

  has(id: string): boolean {
    return this.bodies.has(id);
  }

  /** Everything is gone. */
  clear(): void {
    for (const id of [...this.bodies.keys()]) this.take(id);
  }

  /** The tiles read round a box are read again. */
  private touch(box: PlanBox): void {
    if (this.kinds.size === 0) return;
    const { x0, x1, z0, z1, many } = span(box);
    for (const { known } of this.kinds.values()) {
      if (many) {
        for (const k of known.values()) if (k.tx >= x0 && k.tx <= x1 && k.tz >= z0 && k.tz <= z1) this.changedAt(k);
      } else for (let tx = x0; tx <= x1; tx += 1) for (let tz = z0; tz <= z1; tz += 1) this.changedAt(known.get(tileKey(tx, tz)));
    }
  }

  private changedAt(k: Known | undefined): void {
    if (k === undefined || k.again) return;
    k.again = true;
    if (!k.asked) {
      k.asked = true;
      this.changed.push(k);
    }
  }

  // ---- floors ------------------------------------------------------------------------------

  /** The floors for a kind of walker. */
  floors(gait: Gait): Floors {
    const name = `${gait.height}|${gait.step}|${gait.slope}`;
    let kind = this.kinds.get(name);
    if (kind === undefined) {
      const known = new Map<number, Known>();
      const floors: Floors = new Floors(gait, (tx, tz) => this.want(floors, known, tx, tz));
      kind = { floors, known };
      this.kinds.set(name, kind);
    }
    return kind.floors;
  }

  /** A tile somebody asks about: at once where nothing stands, else once it has been read. */
  private want(floors: Floors, known: Map<number, Known>, tx: number, tz: number): Tile | null {
    const key = tileKey(tx, tz);
    let k = known.get(key);
    if (k === undefined) {
      k = { tx, tz, floors, tile: null, asked: true, again: false, readAt: 0 };
      known.set(key, k);
      this.wanted.push(k);
      if (this.complete && this.standing(tx, tz, false).length === 0) {
        k.tile = { tx, tz, ...EMPTY };
        k.asked = false;
        this.wanted.pop();
        floors.put(k.tile);
        return k.tile;
      }
      if (known.size > KEPT) this.forgetOldest(known);
    }
    return null;
  }

  /** The first tile goes that nobody asked about since it was looked at here last. */
  private forgetOldest(known: Map<number, Known>): void {
    for (const [key, k] of known) {
      if (k.asked) continue;
      known.delete(key);
      if (k.tile?.used !== true) {
        k.floors.drop(k.tx, k.tz);
        return;
      }
      // To the end of the row, where it comes up again.
      k.tile.used = false;
      known.set(key, k);
    }
  }

  /** The bodies in and round a tile. */
  private standing(tx: number, tz: number, all: boolean): Body[] {
    const out = [...(this.at.get(tileKey(tx, tz)) ?? [])];
    if (out.length > 0 && !all) return out;
    const [minX, minZ] = [tx * TILE - AROUND, tz * TILE - AROUND];
    const [maxX, maxZ] = [(tx + 1) * TILE + AROUND, (tz + 1) * TILE + AROUND];
    for (const b of this.wide) if (b.box.minX <= maxX && b.box.maxX >= minX && b.box.minZ <= maxZ && b.box.maxZ >= minZ) out.push(b);
    return out;
  }

  private *read(k: Known): Generator<number, Tile> {
    const { gait } = k.floors;
    const [minX, minZ] = [k.tx * TILE - AROUND, k.tz * TILE - AROUND];
    const [maxX, maxZ] = [(k.tx + 1) * TILE + AROUND, (k.tz + 1) * TILE + AROUND];
    const pieces: Standing[] = [];
    for (const body of this.standing(k.tx, k.tz, true)) {
      let made = body.pieces;
      if (made === null) made = yield* this.make(body);
      else {
        this.made.delete(body);
        this.made.add(body);
      }
      const up = Math.cos(body.maxSlope === undefined ? gait.slope : Math.min(body.maxSlope, gait.slope)) - 1e-6;
      for (const piece of made) if (piece.minX <= maxX && piece.maxX >= minX && piece.minZ <= maxZ && piece.maxZ >= minZ) pieces.push({ piece, up, oneWay: body.oneWay });
    }
    for (const body of this.made) {
      if (this.numbers <= PIECES_KEPT) break;
      this.unmake(body);
    }
    return yield* this.reader.read(k.tx, k.tz, pieces, gait);
  }

  private *make(body: Body): Generator<number, readonly Piece[]> {
    const solid = body.again();
    const pieces = solid === null ? [] : yield* piecesOf(solid);
    // It may have been taken away meanwhile: then nothing is kept of it.
    if (body.gone) return pieces;
    body.pieces = pieces;
    body.numbers = pieces.reduce((n, p) => n + (p.kind === 'field' ? p.heights.length : p.kind === 'triangles' ? p.corners.length : p.corners.length + p.planes.length + p.outline.length), 0);
    this.numbers += body.numbers;
    this.made.add(body);
    return pieces;
  }

  private unmake(body: Body): void {
    if (!this.made.delete(body)) return;
    this.numbers -= body.numbers;
    body.pieces = null;
    body.numbers = 0;
  }

  // ---- ways and places -----------------------------------------------------------------------

  /** Asks for a way, which `done` is told during a later `update`. Gives the question's number. */
  ask(floors: Floors, request: WayRequest, done: (way: Way) => void): number {
    const { ways } = this;
    return this.queue(function* () {
      done(yield* ways.find(floors, request));
    });
  }

  /** Asks for places to go to, which `done` is told during a later `update`. Gives the question's number. */
  askPlaces(floors: Floors, request: PlacesRequest, done: (found: Places) => void): number {
    const { places } = this;
    return this.queue(function* () {
      done(yield* places.find(floors, request));
    });
  }

  private queue(find: Request['find']): number {
    const id = ++this.lastId;
    this.requests.push({ id, find });
    return id;
  }

  /** An answer is no longer wanted. */
  forget(id: number): void {
    if (this.finding?.id === id) this.finding = null;
    else {
      const i = this.requests.findIndex((r) => r.id === id);
      if (i !== -1) this.requests.splice(i, 1);
    }
  }

  /** Questions not answered yet. */
  get waiting(): number {
    return this.requests.length + (this.finding === null ? 0 : 1);
  }

  /** The nearest place to a point where a walker of this radius stands (null: none; undefined: that is not known yet). */
  nearest(floors: Floors, p: Point, radius: number, within = 2): Place | null | undefined {
    const at = floors.nearest(p, Math.max(radius, NARROWEST), within);
    return at === UNKNOWN ? undefined : at;
  }

  /** Whether a walker of this radius gets from one point to another going straight (false as long as that is not known). */
  straight(floors: Floors, from: Point, to: Point, radius: number): boolean {
    const r = Math.max(radius, NARROWEST);
    const a = floors.nearest(from, r, r);
    const b = floors.nearest(to, r, r);
    if (a === null || a === UNKNOWN || b === null || b === UNKNOWN) return false;
    return floors.straight(a, b.x, b.z, r) === Infinity && floors.there === b.tile && floors.floor === b.floor;
  }

  // ---- the work of a step ------------------------------------------------------------------

  /**
   * One step's work: about so much in all, no more than `read` of it on
   * tiles and than `find` of it on ways and places. Gives how much of each was done.
   */
  update(work: number, read = work, find = work): { readonly read: number; readonly find: number } {
    this.step += 1;
    const did = { read: 0, find: 0 };
    for (;;) {
      const found = this.findOn(Math.min(work - did.read, find) - did.find);
      did.find += found;
      const done = this.readOn(Math.min(work - did.find, read) - did.read);
      did.read += done;
      if (found === 0 && done === 0) return did;
    }
  }

  /** Looks for what was asked for, until so much was done or a tile is missing. */
  private findOn(work: number): number {
    let done = 0;
    while (done < work) {
      if (this.finding === null) {
        const request = this.requests.shift();
        if (request === undefined) return done;
        this.finding = { id: request.id, work: request.find() };
      }
      const { finding } = this;
      const next = finding.work.next();
      if (next.done === true) {
        done += 1;
        // Whoever was told may have asked for something else already.
        if (this.finding === finding) this.finding = null;
      } else if (next.value === 0) return done;
      else done += next.value;
    }
    return done;
  }

  /** Reads tiles, until so much was done, one is ready or none is wanted. */
  private readOn(work: number): number {
    let done = 0;
    while (done < work) {
      if (this.reading === null) {
        const known = this.wanted.shift() ?? this.nextChanged();
        if (known === undefined) return done;
        known.again = false;
        this.reading = { known, work: this.read(known) };
      }
      const { known, work: tile } = this.reading;
      const next = tile.next();
      if (next.done !== true) {
        done += next.value;
        continue;
      }
      this.reading = null;
      known.tile = next.value;
      known.asked = known.again;
      known.readAt = this.step;
      if (known.again) this.changed.push(known);
      known.floors.put(next.value);
      return done + 1;
    }
    return done;
  }

  private nextChanged(): Known | undefined {
    const i = this.changed.findIndex((k) => this.step - k.readAt >= AGAIN);
    return i === -1 ? undefined : this.changed.splice(i, 1)[0];
  }
}

/** Points a body's box is taken over. */
function pointsOf({ shape }: Solid): number {
  const of = (s: SolidForm): number => (s.type === 'mesh' ? s.vertices.length / 3 : s.type === 'convex' ? s.points.length / 3 : s.type === 'heightfield' ? s.heights.length : 1);
  return shape.type === 'compound' ? shape.parts.reduce((n, p) => n + of(p.shape), 0) : of(shape);
}

/** The tiles a box counts in. */
function span(box: PlanBox): { x0: number; x1: number; z0: number; z1: number; many: boolean } {
  const x0 = tileOf(box.minX - AROUND);
  const x1 = tileOf(box.maxX + AROUND);
  const z0 = tileOf(box.minZ - AROUND);
  const z1 = tileOf(box.maxZ + AROUND);
  return { x0, x1, z0, z1, many: (x1 - x0 + 1) * (z1 - z0 + 1) > WIDE };
}
