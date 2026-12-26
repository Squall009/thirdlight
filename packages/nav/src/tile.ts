/**
 * The floors of one square of a level: for every column the heights a walker
 * of one kind stands at, and for each of them the nearest place that stops
 * it (a wall, a beam at the height of its head, the end of the floor). From
 * those places one set of floors tells walkers of any width where they fit.
 *
 * A square is read in small pieces of work, so it is spread over steps.
 */
import { grownArray } from '@thirdlight/shared';
import { CELL, Columns, fill } from './columns';
import { nearestOn, nearestPoint, outlineOf, type ConvexPiece, type FieldPiece, type Piece, type TrianglePiece } from './solids';
import { STRETCH } from './work';

/** Columns a side of a tile, and metres. */
export const SIDE = 64;
export const TILE = SIDE * CELL;
/** Something that stops a walker is known of from this far off (m): half the width of the widest walker. */
export const REACH = 1.5;
/** Columns read round a tile, so what stands beside it counts in it. */
const RING = Math.ceil(REACH / CELL);
const ALL = SIDE + 2 * RING;
/**
 * The shapes themselves are asked this far round a column (m): the wall
 * between a column and the next is met by one of the two. Further out the
 * nearest places are handed on from floor to floor.
 */
const LOOK = 0.28;
/**
 * From the last column of a floor to what stands for its end (m). The floor
 * goes on past that column by up to one more, so somebody 0.3 m wide each
 * way walks along the brink with a foot on it, and a beam one column wide is
 * walked over.
 */
const BRINK = 0.325;
/** Two heights this near are one. */
const LEVEL = 0.001;

/** What stands in `stopX`, `stopZ` and in `room` for a metre. */
export const STOPS = 80;
export const ROOMS = 160;
/** ... and in `atX`, `atZ`. */
export const SPOTS = 1000;

/** The kind of walker floors are found for. */
export interface Gait {
  /** The room it needs over the floor (m). */
  readonly height: number;
  /** What it steps up or down (m). */
  readonly step: number;
  /** The steepest floor it walks on (radians). */
  readonly slope: number;
}

/** A piece of the level as it counts for a gait. */
export interface Standing {
  readonly piece: Piece;
  /** How much of its way a floor's normal points up at least, on this body. */
  readonly up: number;
  readonly oneWay: boolean;
}

export interface Tile {
  readonly tx: number;
  readonly tz: number;
  /** Somebody asked about it (whoever keeps the tiles says since when). */
  used: boolean;
  /** Column c (z · SIDE + x) has the floors from `start[c]` up to, not with, `start[c + 1]`, the lowest first. */
  readonly start: Uint16Array;
  readonly column: Uint16Array;
  readonly y: Float32Array;
  /** The place in its column's square with the most room, from the middle. */
  readonly atX: Int8Array;
  readonly atZ: Int8Array;
  /** The room round that place (255: more than REACH). */
  readonly room: Uint8Array;
  /** The nearest place that stops a walker, from the column's middle (nothing within REACH: both −128). */
  readonly stopX: Int8Array;
  readonly stopZ: Int8Array;
  /** A bit for each side (+x, +z, −x, −z) whose floor is more than a step away and is walked to all the same: a stair or a slope lies between. */
  readonly steep: Uint8Array;
}

/** Floors whose two sides are a stretch of work. */
const HALF = STRETCH / 2;

const DX = [1, 0, -1, 0] as const;
const DZ = [0, 1, 0, -1] as const;

/** What a convex piece looks like from above between two heights. */
function cut(p: ConvexPiece, low: number, high: number): Float64Array {
  if (low <= p.minY && high >= p.maxY) return p.outline;
  const { corners, edges } = p;
  const seen: number[] = [];
  for (let i = 0; i < corners.length; i += 3) if (corners[i + 1]! >= low && corners[i + 1]! <= high) seen.push(corners[i]!, corners[i + 2]!);
  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e]! * 3;
    const b = edges[e + 1]! * 3;
    const ay = corners[a + 1]!;
    const by = corners[b + 1]!;
    for (const y of [low, high]) {
      if (ay < y === by < y) continue;
      const t = (y - ay) / (by - ay);
      seen.push(corners[a]! + (corners[b]! - corners[a]!) * t, corners[a + 2]! + (corners[b + 2]! - corners[a + 2]!) * t);
    }
  }
  return outlineOf(seen);
}

/** Reads tiles, one at a time: what it works on is kept from one to the next. */
export class TileReader {
  private readonly columns = new Columns(ALL);
  private readonly held = new Columns(ALL);
  private x0 = 0;
  private z0 = 0;
  private height = 0;
  private step = 0;
  /** What stands no higher than this over a floor is stepped onto or over. */
  private kerb = 0;

  private count = 0;
  private readonly start = new Int32Array(ALL * ALL + 1);
  private y = new Float64Array(0);
  private column = new Int32Array(0);
  /** The floor walked to on each side (−1: none). */
  private links = new Int32Array(0);
  private steep = new Uint8Array(0);
  /** The nearest place that stops a walker, from the column's middle, and how far it is, squared. */
  private stopX = new Float64Array(0);
  private stopZ = new Float64Array(0);
  private near = new Float64Array(0);
  /** The nearest one on the other side of the column, seen from the shapes. */
  private backX = new Float64Array(0);
  private backZ = new Float64Array(0);
  private back = new Float64Array(0);
  /** Floors whose nearest place is still to be handed on. */
  private queue = new Int32Array(0);
  private queued = new Uint8Array(0);
  /** A triangle's part between two heights, from above. */
  private readonly part = new Float64Array(16);
  /** The work the last triangle was. */
  private done = 0;

  /** Reads one tile; every value it yields is the work done since the last. */
  *read(tx: number, tz: number, pieces: readonly Standing[], gait: Gait): Generator<number, Tile> {
    this.x0 = (tx * SIDE - RING + 0.5) * CELL;
    this.z0 = (tz * SIDE - RING + 0.5) * CELL;
    this.height = gait.height;
    this.step = gait.step + LEVEL;
    this.kerb = Math.max(gait.step, LOOK * Math.tan(gait.slope)) + 0.01;
    this.columns.clear(this.x0, this.z0);
    this.held.clear(this.x0, this.z0);
    for (const s of pieces) yield* fill(s.oneWay ? this.held : this.columns, s.piece, s.up);
    yield* this.findFloors();
    if (this.count === 0) return yield* this.tile(tx, tz);
    const far = yield* this.linkFloors();
    if (far.length > 0) yield* this.linkOverStairs(far, pieces);
    yield* this.stopAtBrinks();
    for (const s of pieces) if (!s.oneWay) yield* this.stopAt(s);
    yield* this.handOn();
    return yield* this.tile(tx, tz);
  }

  // ---- floors ------------------------------------------------------------------------------

  private *findFloors(): Generator<number, void> {
    const { columns: c, held } = this;
    this.count = 0;
    for (let col = 0; col < ALL * ALL; col += 1) {
      if (col % STRETCH === STRETCH - 1) yield STRETCH;
      this.start[col] = this.count;
      for (let s = c.first[col]!; s !== -1; s = c.next[s]!) {
        const up = c.next[s]!;
        if (c.floor[s] === 1 && (up === -1 || c.low[up]! - c.high[s]! >= this.height)) this.floorAt(col, c.high[s]!);
      }
      for (let s = held.first[col]!; s !== -1; s = held.next[s]!) if (held.floor[s] === 1) this.heldFloor(col, held.high[s]!);
    }
    this.start[ALL * ALL] = this.count;
  }

  private floorAt(col: number, y: number): void {
    if (this.count === this.y.length) this.grow();
    this.y[this.count] = y;
    this.column[this.count] = col;
    this.count += 1;
  }

  /** The top of a one-way body is a floor where nothing solid is in the room over it; it goes in by its height. */
  private heldFloor(col: number, y: number): void {
    const c = this.columns;
    for (let s = c.first[col]!; s !== -1; s = c.next[s]!) if (c.high[s]! > y - LEVEL && c.low[s]! < y + this.height) return;
    this.floorAt(col, y);
    for (let f = this.count - 1; f > this.start[col]! && this.y[f - 1]! > y; f -= 1) {
      this.y[f] = this.y[f - 1]!;
      this.y[f - 1] = y;
    }
  }

  private grow(): void {
    const n = Math.max(8192, this.y.length * 2);
    this.y = grownArray(this.y, n);
    this.column = grownArray(this.column, n);
    this.links = new Int32Array(n * 4);
    this.steep = new Uint8Array(n);
    this.stopX = new Float64Array(n);
    this.stopZ = new Float64Array(n);
    this.near = new Float64Array(n);
    this.backX = new Float64Array(n);
    this.backZ = new Float64Array(n);
    this.back = new Float64Array(n);
    this.queue = new Int32Array(n);
    this.queued = new Uint8Array(n);
  }

  // ---- from floor to floor -----------------------------------------------------------------

  /** Links each floor with those one step away beside it; gives the pairs that are up to two steps apart (a floor, a side, the other floor). */
  private *linkFloors(): Generator<number, number[]> {
    const { start, y, links, column } = this;
    links.fill(-1, 0, this.count * 4);
    this.steep.fill(0, 0, this.count);
    const far: number[] = [];
    for (let f = 0; f < this.count; f += 1) {
      if (f % HALF === HALF - 1) yield STRETCH;
      const col = column[f]!;
      const i = col % ALL;
      for (let d = 0; d < 2; d += 1) {
        if (d === 0 ? i === ALL - 1 : col >= ALL * (ALL - 1)) continue;
        const beside = d === 0 ? col + 1 : col + ALL;
        let best = -1;
        let gap = this.step * 2;
        for (let g = start[beside]!; g < start[beside + 1]!; g += 1) {
          const dy = Math.abs(y[g]! - y[f]!);
          if (dy > gap) continue;
          gap = dy;
          best = g;
        }
        if (best === -1) continue;
        if (gap <= this.step) this.join(f, d, best);
        else far.push(f, d, best);
      }
    }
    return far;
  }

  private join(f: number, side: number, g: number): void {
    this.links[f * 4 + side] = g;
    this.links[g * 4 + side + 2] = f;
  }

  /**
   * Two columns on a stair with narrow treads, or on a steep slope, are more
   * than one step apart. They are joined when half way between them there is
   * a floor a step from both: beside a crate there is none.
   */
  private *linkOverStairs(far: readonly number[], pieces: readonly Standing[]): Generator<number, void> {
    const between = this.columns;
    for (const side of [0, 1]) {
      const box = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
      for (let n = 0; n < far.length; n += 3) {
        if (far[n + 1] !== side) continue;
        const col = this.column[far[n]!]!;
        const x = this.x0 + (col % ALL) * CELL;
        const z = this.z0 + Math.floor(col / ALL) * CELL;
        box.minX = Math.min(box.minX, x);
        box.maxX = Math.max(box.maxX, x + CELL);
        box.minZ = Math.min(box.minZ, z);
        box.maxZ = Math.max(box.maxZ, z + CELL);
      }
      if (box.minX === Infinity) continue;
      between.clear(this.x0 + (side === 0 ? CELL / 2 : 0), this.z0 + (side === 1 ? CELL / 2 : 0));
      for (const { piece: p, up } of pieces) if (p.minX <= box.maxX && p.maxX >= box.minX && p.minZ <= box.maxZ && p.maxZ >= box.minZ) yield* fill(between, p, up);
      for (let n = 0; n < far.length; n += 3) {
        if (far[n + 1] !== side) continue;
        const f = far[n]!;
        const g = far[n + 2]!;
        const low = Math.max(this.y[f]!, this.y[g]!) - this.step;
        const high = Math.min(this.y[f]!, this.y[g]!) + this.step;
        for (let s = between.first[this.column[f]!]!; s !== -1; s = between.next[s]!) {
          if (between.floor[s] === 0 || between.high[s]! < low || between.high[s]! > high) continue;
          this.join(f, side, g);
          this.steep[f]! |= 1 << side;
          this.steep[g]! |= 4 << side;
          break;
        }
      }
      yield far.length;
    }
  }

  // ---- what stops a walker -----------------------------------------------------------------

  /** Where no floor goes on, the floor ends. */
  private *stopAtBrinks(): Generator<number, void> {
    const { links } = this;
    this.near.fill(Infinity, 0, this.count);
    this.back.fill(Infinity, 0, this.count);
    for (let f = 0; f < this.count; f += 1) {
      if (f % STRETCH === STRETCH - 1) yield STRETCH;
      for (let d = 0; d < 4; d += 1) if (links[f * 4 + d] === -1) this.stop(f, DX[d]! * BRINK, DZ[d]! * BRINK, BRINK * BRINK);
    }
  }

  private *stopAt(s: Standing): Generator<number, void> {
    const p = s.piece;
    if (p.kind === 'convex') yield* this.stopAtConvex(p);
    else if (p.kind === 'triangles') yield* this.stopAtTriangles(p, s.up);
    else yield* this.stopAtField(p, s.up);
  }

  private *stopAtConvex(p: ConvexPiece): Generator<number, void> {
    const { start, y, back } = this;
    const i0 = this.columns.from(p.minX - LOOK, this.x0);
    const i1 = this.columns.to(p.maxX + LOOK, this.x0);
    const k0 = this.columns.from(p.minZ - LOOK, this.z0);
    const k1 = this.columns.to(p.maxZ + LOOK, this.z0);
    const cuts = new Map<number, Float64Array>();
    /** Its part above a floor, from above; floors two centimetres apart share one. */
    const above = (floor: number): Float64Array => {
      if (p.straight) return p.outline;
      const key = Math.round(floor * 50);
      let c = cuts.get(key);
      if (c === undefined) {
        c = cut(p, floor + this.kerb, floor + this.height);
        cuts.set(key, c);
        work += 200;
      }
      return c;
    };
    let work = 10;
    for (let k = k0; k <= k1; k += 1) {
      const z = this.z0 + k * CELL;
      for (let i = i0; i <= i1; i += 1) {
        const x = this.x0 + i * CELL;
        const col = k * ALL + i;
        for (let f = start[col]!; f < start[col + 1]!; f += 1) {
          const floor = y[f]!;
          work += 1;
          if (p.maxY <= floor + this.kerb || p.minY >= floor + this.height) continue;
          work += 4;
          if (!p.straight && this.clearOf(p, x, z, floor)) continue;
          let part = above(floor);
          let d = nearestOn(part, part.length >> 1, x, z);
          work += part.length >> 1;
          if (d >= LOOK * LOOK || d >= back[f]!) continue;
          // What stands on the next tread of a stair is measured from that tread.
          const ahead = this.floorToward(f, nearestPoint.x - x, nearestPoint.z - z);
          if (ahead > floor + LEVEL) {
            if (p.maxY <= ahead + this.kerb) continue;
            if (!p.straight) {
              part = above(ahead);
              d = nearestOn(part, part.length >> 1, x, z);
              if (d >= LOOK * LOOK) continue;
            }
          }
          this.stop(f, nearestPoint.x - x, nearestPoint.z - z, d);
        }
      }
      if (work < STRETCH) continue;
      yield work;
      work = 0;
    }
    yield work;
  }

  /** Something stops a walker at a floor, so far (squared) from its column's middle: the nearest is kept, and the nearest on the side away from it. */
  private stop(f: number, dx: number, dz: number, d: number): void {
    const { stopX, stopZ, near, backX, backZ, back } = this;
    if (d < near[f]!) {
      if (near[f] !== Infinity && stopX[f]! * dx + stopZ[f]! * dz < 0) {
        back[f] = near[f]!;
        backX[f] = stopX[f]!;
        backZ[f] = stopZ[f]!;
      } else if (back[f] !== Infinity && backX[f]! * dx + backZ[f]! * dz >= 0) back[f] = Infinity;
      near[f] = d;
      stopX[f] = dx;
      stopZ[f] = dz;
    } else if (d < back[f]! && stopX[f]! * dx + stopZ[f]! * dz < 0) {
      back[f] = d;
      backX[f] = dx;
      backZ[f] = dz;
    }
  }

  /** Whether one side of a piece alone keeps it off the room of a walker at a column (the slope under its feet, the slant over its head). */
  private clearOf(p: ConvexPiece, x: number, z: number, floor: number): boolean {
    const { planes } = p;
    for (let s = 0; s < planes.length; s += 4) {
      const nx = planes[s]!;
      const ny = planes[s + 1]!;
      const nz = planes[s + 2]!;
      const y = floor + (ny > 0 ? this.kerb : this.height);
      if (nx * x + ny * y + nz * z - planes[s + 3]! >= LOOK * Math.sqrt(nx * nx + nz * nz)) return true;
    }
    return false;
  }

  /** How high the floor is where a place beside a floor's column stands, as it is walked to from there (at least this floor's own height). */
  private floorToward(f: number, dx: number, dz: number): number {
    const { links, y } = this;
    const a = dx > CELL / 2 ? 0 : dx < -CELL / 2 ? 2 : -1;
    const b = dz > CELL / 2 ? 1 : dz < -CELL / 2 ? 3 : -1;
    let g = f;
    if (a !== -1 && b !== -1) {
      const first = links[f * 4 + a]!;
      const second = links[f * 4 + b]!;
      g = first !== -1 ? links[first * 4 + b]! : -1;
      if (g === -1 && second !== -1) g = links[second * 4 + a]!;
    } else if (a !== -1 || b !== -1) g = links[f * 4 + (a !== -1 ? a : b)]!;
    return g === -1 ? y[f]! : Math.max(y[f]!, y[g]!);
  }

  private *stopAtTriangles(p: TrianglePiece, up: number): Generator<number, void> {
    const c = p.corners;
    let work = 10;
    for (let t = 0; t < c.length; t += 9) {
      for (let row = 0; row !== -1; ) {
        row = this.stopAtTriangle(c[t]!, c[t + 1]!, c[t + 2]!, c[t + 3]!, c[t + 4]!, c[t + 5]!, c[t + 6]!, c[t + 7]!, c[t + 8]!, p.oriented ? up : Infinity, row);
        work += this.done;
        if (work < STRETCH) continue;
        yield work;
        work = 0;
      }
    }
    yield work;
  }

  /** The steep parts of a ground: what is walked on stops nobody. */
  private *stopAtField(p: FieldPiece, up: number): Generator<number, void> {
    const { heights: h, cellX, cellZ } = p;
    const deep = p.cellsZ + 1;
    const far = (ALL - 1) * CELL + LOOK;
    const i0 = Math.max(0, Math.floor((this.x0 - LOOK - p.x) / cellX));
    const i1 = Math.min(p.cellsX - 1, Math.floor((this.x0 + far - p.x) / cellX));
    const k0 = Math.max(0, Math.floor((this.z0 - LOOK - p.z) / cellZ));
    const k1 = Math.min(p.cellsZ - 1, Math.floor((this.z0 + far - p.z) / cellZ));
    let work = 10;
    for (let i = i0; i <= i1; i += 1) {
      const x = p.x + i * cellX;
      for (let k = k0; k <= k1; k += 1) {
        const z = p.z + k * cellZ;
        const n = i * deep + k;
        const a = p.y + h[n]!;
        const b = p.y + h[n + deep]!;
        const c = p.y + h[n + 1]!;
        const d = p.y + h[n + deep + 1]!;
        for (let row = 0; row !== -1; work += this.done) row = this.stopAtTriangle(x, a, z, x, c, z + cellZ, x + cellX, b, z, up, row);
        for (let row = 0; row !== -1; work += this.done) row = this.stopAtTriangle(x + cellX, b, z, x, c, z + cellZ, x + cellX, d, z + cellZ, up, row);
        if (work < STRETCH) continue;
        yield work;
        work = 0;
      }
    }
    yield work;
  }

  /**
   * `up`: a triangle that looks up at least this much is a floor and stops
   * nobody. Only so many rows of columns are looked at, from `row` on: gives
   * the one to go on with (−1: none), and the work it was in `done`.
   */
  private stopAtTriangle(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, up: number, row: number): number {
    this.done = 2;
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (ny > 0 && ny >= up * Math.sqrt(nx * nx + ny * ny + nz * nz)) return -1;
    const low = Math.min(ay, by, cy);
    const high = Math.max(ay, by, cy);
    const { start, y, back, part } = this;
    const i0 = this.columns.from(Math.min(ax, bx, cx) - LOOK, this.x0);
    const i1 = this.columns.to(Math.max(ax, bx, cx) + LOOK, this.x0);
    const k0 = Math.max(row, this.columns.from(Math.min(az, bz, cz) - LOOK, this.z0));
    const k1 = this.columns.to(Math.max(az, bz, cz) + LOOK, this.z0);
    let work = 2;
    for (let k = k0; k <= k1; k += 1) {
      if (work >= STRETCH) {
        this.done = work;
        return k;
      }
      const z = this.z0 + k * CELL;
      for (let i = i0; i <= i1; i += 1) {
        const x = this.x0 + i * CELL;
        const col = k * ALL + i;
        for (let f = start[col]!; f < start[col + 1]!; f += 1) {
          const floor = y[f]!;
          work += 1;
          if (high <= floor + this.kerb || low >= floor + this.height) continue;
          work += 8;
          let n = this.partBetween(ax, ay, az, bx, by, bz, cx, cy, cz, floor + this.kerb, floor + this.height);
          let d = nearestOn(part, n, x, z);
          if (d >= LOOK * LOOK || d >= back[f]!) continue;
          const ahead = this.floorToward(f, nearestPoint.x - x, nearestPoint.z - z);
          if (ahead > floor + LEVEL) {
            n = this.partBetween(ax, ay, az, bx, by, bz, cx, cy, cz, ahead + this.kerb, ahead + this.height);
            d = nearestOn(part, n, x, z);
            if (d >= LOOK * LOOK) continue;
          }
          this.stop(f, nearestPoint.x - x, nearestPoint.z - z, d);
        }
      }
    }
    this.done = work;
    return -1;
  }

  /** The corners, from above, of what lies between two heights of a triangle: into `part`, how many is given. */
  private partBetween(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, low: number, high: number): number {
    const { part } = this;
    let n = 0;
    const put = (x: number, z: number): void => {
      part[n * 2] = x;
      part[n * 2 + 1] = z;
      n += 1;
    };
    const side = (px: number, py: number, pz: number, qx: number, qy: number, qz: number): void => {
      if (py >= low && py <= high) put(px, pz);
      // Going up, the lower height is crossed first; going down, the upper one.
      const first = py < qy ? low : high;
      const second = py < qy ? high : low;
      if (py < first !== qy < first) put(px + ((qx - px) * (first - py)) / (qy - py), pz + ((qz - pz) * (first - py)) / (qy - py));
      if (py < second !== qy < second) put(px + ((qx - px) * (second - py)) / (qy - py), pz + ((qz - pz) * (second - py)) / (qy - py));
    };
    side(ax, ay, az, bx, by, bz);
    side(bx, by, bz, cx, cy, cz);
    side(cx, cy, cz, ax, ay, az);
    return n;
  }

  /** Each floor hands its nearest place on to the floors beside it, for as long as one of them had none nearer. */
  private *handOn(): Generator<number, void> {
    const { near, stopX, stopZ, links, queue, queued } = this;
    const size = queue.length;
    let head = 0;
    let waiting = 0;
    for (let f = 0; f < this.count; f += 1) {
      if (f % STRETCH === STRETCH - 1) yield STRETCH;
      queued[f] = near[f] !== Infinity ? 1 : 0;
      if (queued[f] === 1) queue[waiting++] = f;
    }
    let tail = waiting % size;
    let work = 0;
    while (waiting > 0) {
      const f = queue[head]!;
      head = head + 1 === size ? 0 : head + 1;
      waiting -= 1;
      queued[f] = 0;
      const px = stopX[f]!;
      const pz = stopZ[f]!;
      for (let d = 0; d < 4; d += 1) {
        const g = links[f * 4 + d]!;
        if (g === -1) continue;
        const x = px - DX[d]! * CELL;
        const z = pz - DZ[d]! * CELL;
        const far = x * x + z * z;
        if (far >= near[g]! - 1e-6 || far > REACH * REACH) continue;
        near[g] = far;
        stopX[g] = x;
        stopZ[g] = z;
        if (queued[g] === 1) continue;
        queued[g] = 1;
        queue[tail] = g;
        tail = tail + 1 === size ? 0 : tail + 1;
        waiting += 1;
      }
      work += 4;
      if (work < STRETCH) continue;
      yield work;
      work = 0;
    }
    yield work;
  }

  // ---- the tile ----------------------------------------------------------------------------

  private *tile(tx: number, tz: number): Generator<number, Tile> {
    let count = 0;
    for (let k = RING; k < RING + SIDE; k += 1) count += this.start[k * ALL + RING + SIDE]! - this.start[k * ALL + RING]!;
    const t: Tile = {
      tx, tz,
      used: false,
      start: new Uint16Array(SIDE * SIDE + 1), column: new Uint16Array(count), y: new Float32Array(count),
      atX: new Int8Array(count), atZ: new Int8Array(count), room: new Uint8Array(count),
      stopX: new Int8Array(count), stopZ: new Int8Array(count), steep: new Uint8Array(count),
    };
    const at = { x: 0, z: 0, room: 0 };
    let n = 0;
    let work = 0;
    for (let c = 0; c < SIDE * SIDE; c += 1) {
      if (work >= STRETCH) {
        yield work;
        work = 0;
      }
      work += 1;
      const col = (Math.floor(c / SIDE) + RING) * ALL + RING + (c % SIDE);
      t.start[c] = n;
      for (let f = this.start[col]!; f < this.start[col + 1]!; f += 1) {
        t.column[n] = c;
        t.y[n] = this.y[f]!;
        t.steep[n] = this.steep[f]!;
        if (this.near[f] === Infinity) {
          t.room[n] = 255;
          t.stopX[n] = -128;
          t.stopZ[n] = -128;
        } else {
          this.roomiest(f, at);
          work += 15;
          t.atX[n] = Math.trunc(at.x * SPOTS);
          t.atZ[n] = Math.trunc(at.z * SPOTS);
          t.room[n] = Math.min(254, Math.floor(at.room * ROOMS));
          t.stopX[n] = Math.round(this.stopX[f]! * STOPS);
          t.stopZ[n] = Math.round(this.stopZ[f]! * STOPS);
        }
        n += 1;
      }
    }
    t.start[SIDE * SIDE] = n;
    yield work;
    return t;
  }

  /**
   * The place in a column's square with the most room: straight away from
   * what is nearest, until something else is as near. In a doorway that is
   * its middle, wherever the columns happen to stand.
   */
  private roomiest(f: number, out: { x: number; z: number; room: number }): void {
    const { links, near, stopX, stopZ } = this;
    const a = Math.sqrt(near[f]!);
    out.x = 0;
    out.z = 0;
    out.room = a;
    if (a < LEVEL) return;
    const ux = -stopX[f]! / a;
    const uz = -stopZ[f]! / a;
    let most = (CELL / 2 - LEVEL) / Math.max(Math.abs(ux), Math.abs(uz));
    const meets = (x: number, z: number): void => {
      const toward = a + ux * x + uz * z;
      if (toward > LEVEL) most = Math.min(most, (x * x + z * z - a * a) / (2 * toward));
    };
    const beside = (g: number, dx: number, dz: number): void => {
      if (g !== -1 && near[g] !== Infinity) meets(stopX[g]! + dx * CELL, stopZ[g]! + dz * CELL);
    };
    if (this.back[f] !== Infinity) meets(this.backX[f]!, this.backZ[f]!);
    for (let d = 0; d < 4; d += 1) {
      const g = links[f * 4 + d]!;
      if (g === -1) continue;
      const e = (d + 1) & 3;
      beside(g, DX[d]!, DZ[d]!);
      beside(links[g * 4 + e]!, DX[d]! + DX[e]!, DZ[d]! + DZ[e]!);
    }
    if (most <= 0) return;
    out.x = ux * most;
    out.z = uz * most;
    out.room = a + most;
  }
}
