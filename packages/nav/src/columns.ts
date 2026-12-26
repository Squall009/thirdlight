/**
 * What is solid along upright lines a quarter of a metre apart: for each
 * line the stretches from low to high that something fills, and whether the
 * top of one is a floor.
 */
import { grownArray } from '@thirdlight/shared';
import type { ConvexPiece, FieldPiece, Piece, TrianglePiece } from './solids';
import { STRETCH } from './work';

/** Metres from one column to the next. */
export const CELL = 0.25;

/** Tops and undersides nearer to each other than this are one. */
const TOUCH = 0.012;
/** A surface with nothing behind it (one side of a sheet) is taken to be this thick. */
const SKIN = 0.05;
/**
 * Sides are taken to stand this much further out: a crack between two floors
 * put down side by side is walked over, not seen as a ditch. It is no round
 * number, so an edge put down on one never runs through a column.
 */
const GRACE = 0.043;

/** What a triangle is where a column meets it: it looks up (a sheet with two sides does, either way), and it is a floor. */
const UP = 1;
const FLOOR = 2;

export class Columns {
  /** The lowest stretch of each column (−1: none), and of each stretch the next one up. */
  readonly first: Int32Array;
  next = new Int32Array(4096);
  low = new Float64Array(4096);
  high = new Float64Array(4096);
  /** Whether what is on top of a stretch is a floor. */
  floor = new Uint8Array(4096);
  /** Where the first column stands. */
  x0 = 0;
  z0 = 0;
  private size = 0;
  /** Where the columns meet the triangles of a mesh, the highest first: the first of each column, the next one down, how high, and what it is (UP, FLOOR). */
  private readonly metFirst: Int32Array;
  private metNext = new Int32Array(1024);
  private metY = new Float64Array(1024);
  private metAs = new Uint8Array(1024);
  private metSize = 0;

  /** `side` columns a side: column `k · side + i` stands i steps along x and k along z from the first. */
  constructor(readonly side: number) {
    this.first = new Int32Array(side * side).fill(-1);
    this.metFirst = new Int32Array(side * side).fill(-1);
  }

  clear(x0: number, z0: number): void {
    this.first.fill(-1);
    this.size = 0;
    this.x0 = x0;
    this.z0 = z0;
  }

  /** Something fills a column from low to high: stretches that touch become one, and the highest top counts. */
  add(column: number, low: number, high: number, floor: boolean): void {
    let below = -1;
    let at = this.first[column]!;
    while (at !== -1 && this.high[at]! < low - TOUCH) {
      below = at;
      at = this.next[at]!;
    }
    if (at === -1 || this.low[at]! > high + TOUCH) {
      if (this.size === this.next.length) this.grow();
      const s = this.size++;
      this.low[s] = low;
      this.high[s] = high;
      this.floor[s] = floor ? 1 : 0;
      this.next[s] = at;
      if (below === -1) this.first[column] = s;
      else this.next[below] = s;
      return;
    }
    if (low < this.low[at]!) this.low[at] = low;
    this.top(at, high, floor ? 1 : 0);
    let up = this.next[at]!;
    while (up !== -1 && this.low[up]! <= this.high[at]! + TOUCH) {
      this.top(at, this.high[up]!, this.floor[up]!);
      up = this.next[up]!;
      this.next[at] = up;
    }
  }

  private top(at: number, high: number, floor: number): void {
    const now = this.high[at]!;
    if (high > now + TOUCH) this.floor[at] = floor;
    else if (high > now - TOUCH) this.floor[at]! |= floor;
    if (high > now) this.high[at] = high;
  }

  private grow(): void {
    this.next = grownArray(this.next, this.size * 2);
    this.low = grownArray(this.low, this.size * 2);
    this.high = grownArray(this.high, this.size * 2);
    this.floor = grownArray(this.floor, this.size * 2);
  }

  /** A column meets a triangle of the mesh being put in. */
  meet(column: number, y: number, as: number): void {
    const { metFirst } = this;
    let above = -1;
    let at = metFirst[column]!;
    while (at !== -1 && this.metY[at]! > y) {
      above = at;
      at = this.metNext[at]!;
    }
    // On an edge two triangles share it is met twice.
    for (const m of [above, at]) if (m !== -1 && Math.abs(this.metY[m]! - y) < 1e-4 && (this.metAs[m]! & UP) === (as & UP)) return;
    if (this.metSize === this.metY.length) {
      this.metNext = grownArray(this.metNext, this.metSize * 2);
      this.metY = grownArray(this.metY, this.metSize * 2);
      this.metAs = grownArray(this.metAs, this.metSize * 2);
    }
    const m = this.metSize++;
    this.metY[m] = y;
    this.metAs[m] = as;
    this.metNext[m] = at;
    if (above === -1) metFirst[column] = m;
    else this.metNext[above] = m;
  }

  /** What is solid in a column between the places where it goes into the mesh and comes out of it. */
  settle(column: number, oriented: boolean): void {
    const { metFirst, metNext, metY, metAs } = this;
    let depth = 0;
    for (let m = metFirst[column]!; m !== -1; m = metNext[m]!) depth += (metAs[m]! & UP) !== 0 ? 1 : -1;
    const whole = oriented && depth === 0;
    let top = -1;
    for (let m = metFirst[column]!; m !== -1; m = metNext[m]!) {
      const up = (metAs[m]! & UP) !== 0;
      const floor = (metAs[m]! & FLOOR) !== 0;
      if (!whole) this.add(column, up ? metY[m]! - SKIN : metY[m]!, up ? metY[m]! : metY[m]! + SKIN, floor);
      else {
        if (depth === 0) top = m;
        depth += up ? 1 : -1;
        if (depth === 0) this.add(column, metY[m]!, metY[top]!, (metAs[top]! & FLOOR) !== 0);
      }
    }
    metFirst[column] = -1;
  }

  /** Every column has been settled. */
  settled(): void {
    this.metSize = 0;
  }

  /** The first and the last column (along one side) between two places. */
  from(min: number, zero: number): number {
    return Math.max(0, Math.ceil((min - zero) / CELL));
  }
  to(max: number, zero: number): number {
    return Math.min(this.side - 1, Math.floor((max - zero) / CELL));
  }
}

/** Puts a piece into the columns, and says after each stretch of work how much it was. `up`: how much of its way a floor's normal points up at least. */
export function* fill(columns: Columns, piece: Piece, up: number): Generator<number, void> {
  if (piece.kind === 'convex') yield* fillConvex(columns, piece, up);
  else if (piece.kind === 'field') yield* fillField(columns, piece, up);
  else yield* fillTriangles(columns, piece, up);
}

function* fillConvex(columns: Columns, p: ConvexPiece, up: number): Generator<number, void> {
  const { planes } = p;
  const i0 = columns.from(p.minX - GRACE, columns.x0);
  const i1 = columns.to(p.maxX + GRACE, columns.x0);
  const k0 = columns.from(p.minZ - GRACE, columns.z0);
  const k1 = columns.to(p.maxZ + GRACE, columns.z0);
  let work = 10;
  for (let k = k0; k <= k1; k += 1) {
    const z = columns.z0 + k * CELL;
    for (let i = i0; i <= i1; i += 1) {
      const x = columns.x0 + i * CELL;
      let low = -Infinity;
      let high = Infinity;
      let slope = 0;
      for (let s = 0; s < planes.length; s += 4) {
        const ny = planes[s + 1]!;
        const side = ny < 0.5 && ny > -0.5;
        const rest = planes[s + 3]! - planes[s]! * x - planes[s + 2]! * z + (side ? GRACE : 0);
        if (ny > 1e-6) {
          const h = rest / ny;
          if (h < high) {
            high = h;
            slope = ny;
          }
        } else if (ny < -1e-6) {
          const h = rest / ny;
          if (h > low) low = h;
        } else if (rest < 0) {
          high = -Infinity;
          break;
        }
      }
      if (high > low) columns.add(k * columns.side + i, low, high, p.floor && slope >= up);
    }
    work += Math.max(0, i1 - i0 + 1) * (planes.length >> 3);
    if (work < STRETCH) continue;
    yield work;
    work = 0;
  }
  yield work;
}

function* fillField(columns: Columns, p: FieldPiece, up: number): Generator<number, void> {
  const i0 = columns.from(p.minX, columns.x0);
  const i1 = columns.to(p.maxX, columns.x0);
  const k0 = columns.from(p.minZ, columns.z0);
  const k1 = columns.to(p.maxZ, columns.z0);
  const deep = p.cellsZ + 1;
  const h = p.heights;
  let work = 10;
  for (let k = k0; k <= k1; k += 1) {
    const v = (columns.z0 + k * CELL - p.z) / p.cellZ;
    const row = Math.min(p.cellsZ - 1, Math.max(0, Math.floor(v)));
    for (let i = i0; i <= i1; i += 1) {
      const u = (columns.x0 + i * CELL - p.x) / p.cellX;
      const col = Math.min(p.cellsX - 1, Math.max(0, Math.floor(u)));
      const near = col * deep + row;
      const b = h[near + deep]!;
      const c = h[near + 1]!;
      let y: number;
      let gx: number;
      let gz: number;
      if (u - col + (v - row) <= 1) {
        const a = h[near]!;
        gx = b - a;
        gz = c - a;
        y = a + gx * (u - col) + gz * (v - row);
      } else {
        const d = h[near + deep + 1]!;
        gx = d - c;
        gz = d - b;
        y = d - gx * (1 - u + col) - gz * (1 - v + row);
      }
      gx /= p.cellX;
      gz /= p.cellZ;
      // The ground goes on below: nothing is under it.
      columns.add(k * columns.side + i, p.minY - 1, p.y + y, 1 >= up * Math.sqrt(1 + gx * gx + gz * gz));
    }
    work += Math.max(0, i1 - i0 + 1) * 4;
    if (work < STRETCH) continue;
    yield work;
    work = 0;
  }
  yield work;
}

function* fillTriangles(columns: Columns, p: TrianglePiece, up: number): Generator<number, void> {
  const c = p.corners;
  let work = 10;
  for (let t = 0; t < c.length; t += 9) {
    const ax = c[t]!;
    const ay = c[t + 1]!;
    const az = c[t + 2]!;
    const ux = c[t + 3]! - ax;
    const uy = c[t + 4]! - ay;
    const uz = c[t + 5]! - az;
    const vx = c[t + 6]! - ax;
    const vy = c[t + 7]! - ay;
    const vz = c[t + 8]! - az;
    // Twice its area seen from above: more than 0 when it looks up.
    const ny = uz * vx - ux * vz;
    const nx = uy * vz - uz * vy;
    const nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    work += 2;
    if (!(Math.abs(ny) > len * 1e-4)) continue;
    const i0 = columns.from(ax + Math.min(0, ux, vx), columns.x0);
    const i1 = columns.to(ax + Math.max(0, ux, vx), columns.x0);
    const k0 = columns.from(az + Math.min(0, uz, vz), columns.z0);
    const k1 = columns.to(az + Math.max(0, uz, vz), columns.z0);
    const looksUp = ny > 0 || !p.oriented;
    const as = (looksUp ? UP : 0) | (looksUp && Math.abs(ny) >= up * len ? FLOOR : 0);
    for (let k = k0; k <= k1; k += 1) {
      const z = columns.z0 + k * CELL - az;
      for (let i = i0; i <= i1; i += 1) {
        const x = columns.x0 + i * CELL - ax;
        const v = (uz * x - ux * z) / ny;
        const u = (vx * z - vz * x) / ny;
        // An edge two triangles share belongs to both: a column on it is never lost between them.
        if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) columns.meet(k * columns.side + i, ay + uy * u + vy * v, as);
      }
      work += Math.max(0, i1 - i0 + 1);
      if (work < STRETCH) continue;
      yield work;
      work = 0;
    }
    if (work < STRETCH) continue;
    yield work;
    work = 0;
  }
  const i0 = columns.from(p.minX, columns.x0);
  const i1 = columns.to(p.maxX, columns.x0);
  for (let k = columns.from(p.minZ, columns.z0); k <= columns.to(p.maxZ, columns.z0); k += 1) {
    for (let i = i0; i <= i1; i += 1) columns.settle(k * columns.side + i, p.oriented);
    work += (i1 - i0 + 1) * 3;
    if (work < STRETCH) continue;
    yield work;
    work = 0;
  }
  columns.settled();
  yield work;
}
