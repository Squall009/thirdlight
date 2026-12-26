/**
 * The floors of a tile in patches: what hangs together inside each square of
 * two metres for a walker of one width. A level has some sixty times fewer
 * patches than places to stand, so a long way is looked for over them first,
 * and from place to place only along what that gives.
 */
import { CELL } from './columns';
import { NONE, type Floors } from './floors';
import { SIDE, type Tile } from './tile';
import { STRETCH } from './work';

/** Columns a side of the square a patch is in. */
const BLOCK = 8;

export interface Patches {
  readonly tile: Tile;
  readonly count: number;
  /** The patch each floor is in (−1: the walker does not fit there). */
  readonly of: Int16Array;
  /** The middle of each. */
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly z: Float32Array;
  /** Patch p is walked from to the patches `to[from[p]]` up to, not with, `to[from[p + 1]]` of the same tile. */
  readonly from: Uint16Array;
  readonly to: Uint16Array;
  /** ... and has these floors at the tile's rim: the floor's number times four, and the side. */
  readonly rimFrom: Uint16Array;
  readonly rim: Uint32Array;
}

const DX = [1, 0, -1, 0] as const;
const DZ = [0, 1, 0, -1] as const;

/** Finds the patches of a tile, and says after each stretch of work how much it was. */
export function* patchesOf(floors: Floors, tile: Tile, radius: number): Generator<number, Patches> {
  const n = tile.y.length;
  const of = new Int16Array(n).fill(-1);
  const queue = new Uint16Array(n);
  const sums: number[] = [];
  const rims: number[][] = [];
  let count = 0;
  let work = 0;
  for (let first = 0; first < n; first += 1) {
    work += 1;
    if (of[first] !== -1 || !floors.fits(tile, first, radius)) continue;
    const rim: number[] = [];
    let [sx, sy, sz] = [0, 0, 0];
    let size = 0;
    of[first] = count;
    queue[size++] = first;
    for (let q = 0; q < size; q += 1) {
      const f = queue[q]!;
      const c = tile.column[f]!;
      const i = c % SIDE;
      const k = (c - i) / SIDE;
      sx += i;
      sy += tile.y[f]!;
      sz += k;
      for (let side = 0; side < 4; side += 1) {
        const ni = i + DX[side]!;
        const nk = k + DZ[side]!;
        if (ni < 0 || nk < 0 || ni === SIDE || nk === SIDE) {
          rim.push(f * 4 + side);
          continue;
        }
        if (Math.floor(ni / BLOCK) !== Math.floor(i / BLOCK) || Math.floor(nk / BLOCK) !== Math.floor(k / BLOCK)) continue;
        const g = floors.beside(tile, f, side);
        if (g === NONE || of[g] !== -1 || !floors.fits(tile, g, radius)) continue;
        of[g] = count;
        queue[size++] = g;
      }
    }
    sums.push((tile.tx * SIDE + sx / size + 0.5) * CELL, sy / size, (tile.tz * SIDE + sz / size + 0.5) * CELL);
    rims.push(rim);
    count += 1;
    work += size * 4;
    if (work < STRETCH) continue;
    yield work;
    work = 0;
  }
  const beside: Set<number>[] = Array.from({ length: count }, () => new Set());
  for (let f = 0; f < n; f += 1) {
    if (f % STRETCH === STRETCH - 1) yield STRETCH;
    const p = of[f]!;
    if (p === -1) continue;
    const c = tile.column[f]!;
    // Only over the lines between two squares.
    for (const side of [0, 1]) {
      const along = side === 0 ? c % SIDE : Math.floor(c / SIDE);
      if (along % BLOCK !== BLOCK - 1 || along === SIDE - 1) continue;
      const g = floors.beside(tile, f, side);
      if (g === NONE || of[g] === -1) continue;
      beside[p]!.add(of[g]!);
      beside[of[g]!]!.add(p);
    }
  }
  const lists = <T extends Uint16Array | Uint32Array>(all: readonly (readonly number[])[], Kind: new (n: number) => T): { from: Uint16Array; to: T } => {
    const from = new Uint16Array(count + 1);
    const to = new Kind(all.reduce((s, l) => s + l.length, 0));
    let at = 0;
    all.forEach((l, p) => {
      from[p] = at;
      to.set(l, at);
      at += l.length;
    });
    from[count] = at;
    return { from, to };
  };
  const inside = lists(beside.map((s) => [...s]), Uint16Array);
  const outside = lists(rims, Uint32Array);
  yield work + count;
  const middle = (axis: number): Float32Array => Float32Array.from({ length: count }, (_, p) => sums[p * 3 + axis]!);
  return { tile, count, of, x: middle(0), y: middle(1), z: middle(2), from: inside.from, to: inside.to, rimFrom: outside.from, rim: outside.to };
}
