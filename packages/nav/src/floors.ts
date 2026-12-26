/**
 * The floors of a level for one kind of walker, tile by tile, and what is
 * asked of them: the floor beside a floor, the room round a place, the
 * height there, the nearest place to stand, a straight way.
 *
 * A tile that has not been read is asked for by asking about it; until it is
 * there the answer is "not known".
 */
import type { Point } from './solids';
import { CELL } from './columns';
import { ROOMS, SIDE, SPOTS, STOPS, TILE, type Gait, type Tile } from './tile';

/** No floor there, and no way to know yet. */
export const NONE = -1;
export const UNKNOWN = -2;

/**
 * A walker narrower than this goes by the middle of the columns, a wider one
 * by the place with the most room in each: two such places on both sides of
 * a thin wall can be this far from it, never further.
 */
const BY_MIDDLE = 0.27;
/** The narrowest walker (m): of two neighbouring columns with a wall between them, one is always nearer to it than this. */
export const NARROWEST = 0.15;
/** Metres between two places looked at along a straight way. */
const PACE = CELL / 2;
/** A place is looked for from this far over a point down to so far under it (m): a floor for somebody in a jump, or whose middle is given for its feet. */
const OVER = 0.6;
const UNDER = 2.2;

const DX = [1, 0, -1, 0] as const;
const DZ = [0, 1, 0, -1] as const;

/** A tile's place in a map of tiles. */
export const tileKey = (tx: number, tz: number): number => (tx + 0x100000) * 0x200000 + (tz + 0x100000);

/** A place to stand: where, and on which floor. */
export interface Place extends Point {
  readonly tile: Tile;
  readonly floor: number;
}

export class Floors {
  /** The tile the last floor asked for is on. */
  there: Tile | null = null;
  private readonly tiles = new Map<number, Tile>();
  private readonly step: number;

  /** `ask` is told of each tile that is wanted and has not been read. */
  constructor(readonly gait: Gait, private readonly ask: (tx: number, tz: number) => Tile | null) {
    this.step = gait.step + 0.002;
  }

  put(tile: Tile): void {
    this.tiles.set(tileKey(tile.tx, tile.tz), tile);
  }
  drop(tx: number, tz: number): void {
    this.tiles.delete(tileKey(tx, tz));
  }
  has(tx: number, tz: number): boolean {
    return this.tiles.has(tileKey(tx, tz));
  }
  get size(): number {
    return this.tiles.size;
  }

  /** A tile (null: it has not been read, and is wanted from now on). */
  tile(tx: number, tz: number): Tile | null {
    const tile = this.tiles.get(tileKey(tx, tz));
    if (tile === undefined) return this.ask(tx, tz);
    tile.used = true;
    return tile;
  }

  /** Whether a walker of this radius stands on a floor. */
  fits(t: Tile, f: number, radius: number): boolean {
    if (radius >= BY_MIDDLE) return t.room[f]! >= radius * ROOMS - 1;
    const x = t.stopX[f]!;
    const z = t.stopZ[f]!;
    const near = Math.max(radius, NARROWEST) * STOPS;
    return x === -128 || x * x + z * z >= near * near;
  }

  /** Where on its column's square a walker of this radius stands. */
  x(t: Tile, f: number, radius: number): number {
    return (t.tx * SIDE + (t.column[f]! % SIDE) + 0.5) * CELL + (radius >= BY_MIDDLE ? t.atX[f]! / SPOTS : 0);
  }
  z(t: Tile, f: number, radius: number): number {
    return (t.tz * SIDE + Math.floor(t.column[f]! / SIDE) + 0.5) * CELL + (radius >= BY_MIDDLE ? t.atZ[f]! / SPOTS : 0);
  }

  /** The floor walked to on one side (0–3: +x, +z, −x, −z) of a floor, or NONE, or UNKNOWN; its tile is in `there`. */
  beside(t: Tile, f: number, side: number): number {
    const c = t.column[f]!;
    let i = (c % SIDE) + DX[side]!;
    let k = Math.floor(c / SIDE) + DZ[side]!;
    let o: Tile | null = t;
    if (i < 0 || k < 0 || i === SIDE || k === SIDE) {
      o = this.tile(t.tx + (i < 0 ? -1 : i === SIDE ? 1 : 0), t.tz + (k < 0 ? -1 : k === SIDE ? 1 : 0));
      if (o === null) return UNKNOWN;
      i = (i + SIDE) % SIDE;
      k = (k + SIDE) % SIDE;
    }
    this.there = o;
    const from = o.start[k * SIDE + i]!;
    const to = o.start[k * SIDE + i + 1]!;
    const y = t.y[f]!;
    let gap = (t.steep[f]! >> side) & 1 ? this.step * 2 : this.step;
    let best = NONE;
    for (let g = from; g < to; g += 1) {
      const dy = Math.abs(o.y[g]! - y);
      if (dy > gap) continue;
      gap = dy;
      best = g;
    }
    return best;
  }

  /** The floor walked to across a corner: over either side. */
  private across(t: Tile, f: number, a: number, b: number): number {
    const first = this.beside(t, f, a);
    if (first === UNKNOWN) return UNKNOWN;
    if (first !== NONE) {
      const g = this.beside(this.there!, first, b);
      if (g !== NONE) return g;
    }
    const second = this.beside(t, f, b);
    return second < 0 ? second : this.beside(this.there!, second, a);
  }

  /** How far something that stops a walker is from a place on a floor's square (m), as far as `enough` matters. */
  roomAt(t: Tile, f: number, x: number, z: number, enough: number): number {
    const c = t.column[f]!;
    const dx = x - (t.tx * SIDE + (c % SIDE) + 0.5) * CELL;
    const dz = z - (t.tz * SIDE + Math.floor(c / SIDE) + 0.5) * CELL;
    let room = Infinity;
    const stops = (o: Tile, g: number, cx: number, cz: number): void => {
      if (o.stopX[g] !== -128) room = Math.min(room, Math.hypot(o.stopX[g]! / STOPS + cx - dx, o.stopZ[g]! / STOPS + cz - dz));
    };
    if (t.stopX[f] !== -128) {
      const sx = t.stopX[f]! / STOPS;
      const sz = t.stopZ[f]! / STOPS;
      // Nothing is nearer to the middle than what is nearest to it, so from here it is at least that far less the way to the middle.
      const least = Math.sqrt(sx * sx + sz * sz) - Math.sqrt(dx * dx + dz * dz);
      if (least >= enough) return least;
      stops(t, f, 0, 0);
    } else return Infinity;
    const a = dx >= 0 ? 0 : 2;
    const b = dz >= 0 ? 1 : 3;
    const ox = dx >= 0 ? CELL : -CELL;
    const oz = dz >= 0 ? CELL : -CELL;
    let g = this.beside(t, f, a);
    if (g >= 0) stops(this.there!, g, ox, 0);
    g = this.beside(t, f, b);
    if (g >= 0) stops(this.there!, g, 0, oz);
    g = this.across(t, f, a, b);
    if (g >= 0) stops(this.there!, g, ox, oz);
    return room;
  }

  /** The height somebody walks at on a floor's square: from one floor to the next in one go, so a stair is climbed evenly. */
  heightAt(t: Tile, f: number, x: number, z: number): number {
    const c = t.column[f]!;
    const u = x / CELL - (t.tx * SIDE + (c % SIDE) + 0.5);
    const v = z / CELL - (t.tz * SIDE + Math.floor(c / SIDE) + 0.5);
    const y = t.y[f]!;
    const a = u >= 0 ? 0 : 2;
    const b = v >= 0 ? 1 : 3;
    const height = (g: number): number => (g >= 0 ? this.there!.y[g]! : y);
    const h10 = height(this.beside(t, f, a));
    const h01 = height(this.beside(t, f, b));
    const g = this.across(t, f, a, b);
    const h11 = g >= 0 ? this.there!.y[g]! : h10 + h01 - y;
    const p = Math.min(1, Math.abs(u));
    const q = Math.min(1, Math.abs(v));
    return y * (1 - p) * (1 - q) + h10 * p * (1 - q) + h01 * (1 - p) * q + h11 * p * q;
  }

  /** The floor of a column nearest to a height, from OVER it to UNDER it (NONE; UNKNOWN); its tile is in `there`. */
  floorNear(x: number, y: number, z: number): number {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    const t = this.tile(Math.floor(cx / SIDE), Math.floor(cz / SIDE));
    if (t === null) return UNKNOWN;
    this.there = t;
    const c = (cz - t.tz * SIDE) * SIDE + cx - t.tx * SIDE;
    let best = NONE;
    let gap = Infinity;
    for (let f = t.start[c]!; f < t.start[c + 1]!; f += 1) {
      const dy = t.y[f]! - y;
      if (dy > OVER || dy < -UNDER || Math.abs(dy) >= gap) continue;
      gap = Math.abs(dy);
      best = f;
    }
    return best;
  }

  /** The nearest place to a point where a walker of this radius stands, within so many metres (null: none; UNKNOWN: not all of it has been read). */
  nearest(p: Point, radius: number, within: number): Place | null | typeof UNKNOWN {
    const cx = Math.floor(p.x / CELL);
    const cz = Math.floor(p.z / CELL);
    let best: Place | null = null;
    let least = within * within;
    let unknown = false;
    const look = (i: number, k: number): void => {
      const t = this.tile(Math.floor(i / SIDE), Math.floor(k / SIDE));
      if (t === null) {
        unknown = true;
        return;
      }
      const c = (k - t.tz * SIDE) * SIDE + i - t.tx * SIDE;
      for (let f = t.start[c]!; f < t.start[c + 1]!; f += 1) {
        const dy = t.y[f]! - p.y;
        if (dy > OVER || dy < -UNDER || !this.fits(t, f, radius)) continue;
        let x = this.x(t, f, radius);
        let z = this.z(t, f, radius);
        if (i === cx && k === cz && this.roomAt(t, f, p.x, p.z, radius) >= radius) {
          x = p.x;
          z = p.z;
        }
        const far = (x - p.x) ** 2 + (z - p.z) ** 2 + dy * dy;
        if (far >= least) continue;
        least = far;
        best = { x, y: this.heightAt(t, f, x, z), z, tile: t, floor: f };
      }
    };
    for (let r = 0; r * CELL - CELL < Math.sqrt(least); r += 1) {
      for (let i = -r; i <= r; i += 1) {
        look(cx + i, cz - r);
        if (r > 0) look(cx + i, cz + r);
      }
      for (let k = -r + 1; k < r; k += 1) {
        look(cx - r, cz + k);
        look(cx + r, cz + k);
      }
    }
    return best ?? (unknown ? UNKNOWN : null);
  }

  /**
   * Walks straight from a place toward (x, z) for as long as there is this
   * much room, and says how far that is (m; the whole way: Infinity). The
   * floor it ends on is `floor` of `there`.
   */
  straight(from: Place, x: number, z: number, room: number): number {
    const dx = x - from.x;
    const dz = z - from.z;
    const far = Math.hypot(dx, dz);
    const paces = Math.ceil(far / PACE);
    let t = from.tile;
    let f = from.floor;
    let cx = t.tx * SIDE + (t.column[f]! % SIDE);
    let cz = t.tz * SIDE + Math.floor(t.column[f]! / SIDE);
    for (let n = 0; n <= paces; n += 1) {
      const px = from.x + (dx * n) / Math.max(1, paces);
      const pz = from.z + (dz * n) / Math.max(1, paces);
      const nx = Math.floor(px / CELL);
      const nz = Math.floor(pz / CELL);
      if (nx !== cx || nz !== cz) {
        const a = nx > cx ? 0 : 2;
        const b = nz > cz ? 1 : 3;
        const g = nx === cx ? this.beside(t, f, b) : nz === cz ? this.beside(t, f, a) : this.across(t, f, a, b);
        if (g < 0) return (far * Math.max(0, n - 1)) / Math.max(1, paces);
        t = this.there!;
        f = g;
        cx = nx;
        cz = nz;
      }
      if (this.roomAt(t, f, px, pz, room) < room) return (far * Math.max(0, n - 1)) / Math.max(1, paces);
      this.there = t;
      this.floor = f;
    }
    return Infinity;
  }
  /** The floor a straight way ended on. */
  floor = NONE;
}

/** The tile a place is in, along one side. */
export const tileOf = (v: number): number => Math.floor(v / TILE);
