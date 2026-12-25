/**
 * Which brick of probes a place reads, kept up as bricks come and go: the map `buildBrickMap` makes of a whole set
 * (`probe-bricks.ts`), of which only what a brick changes is written again.
 *
 * The coarsest bricks' cells stand in a grid; each has a table naming the finest brick at every place in it, as fine
 * as the finest brick it ever held. A brick that comes takes its places but those a finer one holds, and one that goes
 * leaves them to the next coarser one there: some tens of places, where the whole map of a large scene is megabytes
 * and was made and sent at every change.
 *
 * Pure (no three.js, no device).
 */
import type { BlockTable } from './block-table';
import { brickSide, latticeKey, NO_BRICK, PROBE_BRICK_LEVELS } from './probe-bricks';

/** A brick as the map takes it: a cube on its level's lattice. */
export interface BrickBox {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/** Numbers of a texel in the tables. */
const TEXEL = 4;

/** One of the coarsest bricks' cells. */
interface Cell {
  readonly at: readonly [number, number, number];
  /** Places along a side of its table, and the brick each reads. */
  side: number;
  rows: Int32Array;
  /** By how many of its size stand along the cell: the bricks here, by their place. */
  readonly own: Map<number, Int32Array>;
  bricks: number;
  /** Where its table is (-1: not written yet), and which of its places changed since. */
  block: number;
  from: number;
  to: number;
}

/** The grid of cells the shader finds a point's in. */
export interface CellGrid {
  readonly origin: readonly [number, number, number];
  /** A cell's side (m). */
  readonly top: number;
  readonly dims: readonly [number, number, number];
  /** Where it starts in the tables (words). */
  readonly at: number;
}

export class BrickCells {
  private readonly cells = new Map<number, Cell>();
  /** Cells to be written, and whether one came or went since the grid was. */
  private readonly touched = new Set<Cell>();
  private reach = false;
  private room = 0;
  /** What the shader reads the map by (no cell in any direction: there is none). */
  grid: CellGrid;

  /** `top`: the side (m) of the coarsest bricks. */
  constructor(
    private readonly table: BlockTable,
    readonly top: number,
  ) {
    this.grid = { origin: [0, 0, 0], top, dims: [0, 0, 0], at: 0 };
  }

  /** The cell `b` stands in (made where `make`), how many of its size stand along that, and its place among them. */
  private find(b: BrickBox, make: boolean): { cell: Cell; along: number; at: number } | null {
    const { top } = this;
    const side = b.max[0]! - b.min[0]!;
    const along = Math.round(top / side);
    const c = [0, 1, 2].map((a) => Math.floor((b.min[a]! + side / 2) / top)) as [number, number, number];
    const key = latticeKey(c[0], c[1], c[2]);
    let cell = this.cells.get(key);
    if (cell === undefined) {
      if (!make) return null;
      cell = { at: c, side: along, rows: new Int32Array(along ** 3).fill(NO_BRICK), own: new Map(), bricks: 0, block: -1, from: Infinity, to: 0 };
      this.cells.set(key, cell);
      this.reach = true;
    }
    const p = c.map((v, a) => Math.round((b.min[a]! - v * top) / side));
    return { cell, along, at: p[0]! + along * (p[1]! + along * p[2]!) };
  }

  /** Brick `b`, whose record is `row`, is read from now on. */
  put(b: BrickBox, row: number): void {
    const { cell, along, at } = this.find(b, true)!;
    let own = cell.own.get(along);
    if (own === undefined) cell.own.set(along, (own = new Int32Array(along ** 3).fill(NO_BRICK)));
    if (own[at] === NO_BRICK) cell.bricks += 1;
    own[at] = row;
    if (along > cell.side) this.refine(cell, along);
    this.settle(cell, along, at);
  }

  /** Brick `b` is read no longer. */
  take(b: BrickBox): void {
    const found = this.find(b, false);
    const own = found?.cell.own.get(found.along);
    if (found === null || own === undefined || own[found.at] === NO_BRICK) return;
    const { cell, along, at } = found;
    own[at] = NO_BRICK;
    cell.bricks -= 1;
    if (cell.bricks > 0) {
      this.settle(cell, along, at);
      return;
    }
    this.cells.delete(latticeKey(...cell.at));
    this.touched.delete(cell);
    if (cell.block >= 0) this.table.release(cell.block, cell.side ** 3 * TEXEL);
    this.reach = true;
  }

  /** Every brick goes, and what the map took of the tables with them. */
  clear(): void {
    for (const cell of this.cells.values()) if (cell.block >= 0) this.table.release(cell.block, cell.side ** 3 * TEXEL);
    this.cells.clear();
    this.touched.clear();
    this.reframe();
  }

  /** A cell's table is made `side` places a side: a finer brick came. */
  private refine(cell: Cell, side: number): void {
    if (cell.block >= 0) this.table.release(cell.block, cell.side ** 3 * TEXEL);
    cell.block = -1;
    cell.side = side;
    cell.rows = new Int32Array(side ** 3);
    for (let e = 0; e < cell.rows.length; e += 1) cell.rows[e] = this.finest(cell, e % side, Math.floor(e / side) % side, Math.floor(e / (side * side)));
    cell.from = 0;
    cell.to = cell.rows.length;
  }

  /** The finest brick at a place of a cell's table. */
  private finest(cell: Cell, x: number, y: number, z: number): number {
    let best = NO_BRICK;
    let bestAlong = 0;
    for (const [along, rows] of cell.own) {
      if (along <= bestAlong) continue;
      const span = cell.side / along;
      const row = rows[Math.floor(x / span) + along * (Math.floor(y / span) + along * Math.floor(z / span))]!;
      if (row === NO_BRICK) continue;
      best = row;
      bestAlong = along;
    }
    return best;
  }

  /** The places of the brick at `at` (of `along` along the cell) read what is finest there now. */
  private settle(cell: Cell, along: number, at: number): void {
    const n = cell.side;
    const span = n / along;
    const [x0, y0, z0] = [(at % along) * span, (Math.floor(at / along) % along) * span, Math.floor(at / (along * along)) * span];
    for (let z = z0; z < z0 + span; z += 1) {
      for (let y = y0; y < y0 + span; y += 1) {
        for (let x = x0; x < x0 + span; x += 1) {
          const e = x + n * (y + n * z);
          const row = this.finest(cell, x, y, z);
          if (cell.rows[e] === row) continue;
          cell.rows[e] = row;
          cell.from = Math.min(cell.from, e);
          cell.to = Math.max(cell.to, e + 1);
        }
      }
    }
    if (cell.to > cell.from || cell.block < 0) this.touched.add(cell);
  }

  /** What changed goes into the tables. */
  flush(): void {
    if (this.reach) this.reframe();
    for (const cell of this.touched) {
      const words = cell.side ** 3 * TEXEL;
      if (cell.block < 0) {
        cell.block = this.table.alloc(words);
        cell.from = 0;
        cell.to = cell.rows.length;
        this.writeCell(cell);
      }
      const n = cell.to - cell.from;
      if (n > 0) {
        const f = new Float32Array(n * TEXEL);
        for (let k = 0; k < n; k += 1) f[k * TEXEL] = cell.rows[cell.from + k]!;
        this.table.write(cell.block + cell.from * TEXEL, new Uint32Array(f.buffer));
      }
      cell.from = Infinity;
      cell.to = 0;
    }
    this.touched.clear();
  }

  /** A cell's place in the grid says where its table is. */
  private writeCell(cell: Cell): void {
    const { origin, dims, at, top } = this.grid;
    const c = [0, 1, 2].map((a) => cell.at[a]! - Math.round(origin[a]! / top));
    const f = new Float32Array([cell.block / TEXEL, cell.side, 0, 0]);
    this.table.write(at + (c[0]! + dims[0] * (c[1]! + dims[1] * c[2]!)) * TEXEL, new Uint32Array(f.buffer));
  }

  /** The grid spans the cells there are: a point just past it reads the nearest one's light, fading out. */
  private reframe(): void {
    this.reach = false;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const { at } of this.cells.values()) {
      for (let a = 0; a < 3; a += 1) {
        lo[a] = Math.min(lo[a]!, at[a]!);
        hi[a] = Math.max(hi[a]!, at[a]!);
      }
    }
    const none = this.cells.size === 0;
    const { top } = this;
    const dims = [0, 1, 2].map((a) => (none ? 0 : hi[a]! - lo[a]! + 1)) as [number, number, number];
    const words = dims[0] * dims[1] * dims[2] * TEXEL;
    let at = this.grid.at;
    if (words > this.room || none) {
      if (this.room > 0) this.table.release(at, this.room);
      this.room = words;
      at = words > 0 ? this.table.alloc(words) : 0;
    }
    this.grid = { origin: none ? [0, 0, 0] : [lo[0]! * top, lo[1]! * top, lo[2]! * top], top, dims, at };
    const f = new Float32Array(words);
    for (const { at: c, block, side } of this.cells.values()) {
      if (block < 0) continue;
      const k = (c[0] - lo[0]! + dims[0] * (c[1] - lo[1]! + dims[1] * (c[2] - lo[2]!))) * TEXEL;
      f[k] = block / TEXEL;
      f[k + 1] = side;
    }
    if (words > 0) this.table.write(at, new Uint32Array(f.buffer));
  }
}

/** The side (m) of the coarsest bricks of probes `spacing` apart. */
export function coarsestSide(spacing: number): number {
  return brickSide(spacing, PROBE_BRICK_LEVELS - 1);
}
