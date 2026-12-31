/**
 * Which level of the chunk tree is drawn where: level 0 (chunks) near the
 * world's foci, coarser nodes (voxel-mips.ts) further out, chosen per node
 * by its horizontal box distance from the nearest focus.
 *
 * - **Rings.** A node of level L ≥ 1 is split into its eight children while
 *   its distance is under `radii[L − 1]`; once split it stays split until
 *   it is `hysteresis` past that, so a focus moving back and forth across a
 *   ring does not flip the node every frame. The top level is never inside
 *   a coarser node.
 * - **Only what can be drawn.** A node is drawn only when it is ready (it
 *   has a derived result; a chunk: every derive section has one). Where the
 *   wanted level is not ready, what is ready stands in: a node wanted split
 *   whose children are not all ready stays whole (the old level stays drawn
 *   until the new one is there), and a node wanted whole that is not ready
 *   is drawn as its children. A finer level stands in only up to one node
 *   of the next level past its own ring (a stand-in drawn stays to the
 *   hysteresis past that), so the far edge, where coarse nodes are never
 *   complete, is not drawn at full detail.
 * - **2 : 1.** Nodes drawn next to each other across a face are at most one
 *   level apart (the seams join only neighbouring levels): a coarse node
 *   with a face against nodes two or more levels finer is split while its
 *   children are ready.
 *
 * Pure: the caller says what is ready and which nodes to cover.
 */
import { chunkKeyOrNone, type ChunkGrid } from './coords';
import type { ChunkBox } from './grid-place';
import type { Focus } from './stream-ring';
import type { LevelSelection } from './stream-seams';

/** A node of a level (level 0: a chunk). */
export interface LevelNode {
  readonly level: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

/** Distance rings of the levels drawn (cells, horizontal box distance from the nearest focus). */
export interface LevelRings {
  /** `radii[L]`: level L is drawn within it (L = 0 … the top level − 1); past the last, the top level. */
  readonly radii: readonly number[];
  /** Cells past its ring a split node stays split. */
  readonly hysteresis: number;
}

/** Throws unless the radii are finite, ≥ 0 and do not shrink outward, and the hysteresis is finite and ≥ 0. */
export function checkLevelRings(r: LevelRings): void {
  if (r.radii.length === 0) throw new RangeError('level rings need a radius');
  r.radii.forEach((v, i) => {
    if (!(v >= 0) || !Number.isFinite(v)) throw new RangeError(`level ${i} radius ${v}`);
    if (i > 0 && v < r.radii[i - 1]!) throw new RangeError(`level ${i} radius ${v} inside level ${i - 1}'s ${r.radii[i - 1]}`);
  });
  if (!(r.hysteresis >= 0) || !Number.isFinite(r.hysteresis)) throw new RangeError(`level hysteresis ${r.hysteresis}`);
}

/** A set of drawn nodes (a {@link LevelSelection}), with the splits its rings chose (the next choice's hysteresis). */
export class DrawnLevels implements LevelSelection {
  private readonly byLevel: Array<Map<number, LevelNode>> = [];
  private readonly splitByLevel: Array<Set<number>> = [];

  constructor(
    readonly grid: ChunkGrid,
    readonly maxLevel: number,
  ) {
    for (let l = 0; l <= maxLevel; l++) {
      this.byLevel.push(new Map());
      this.splitByLevel.push(new Set());
    }
  }

  drawn(level: number, nx: number, ny: number, nz: number): boolean {
    const k = this.key(level, nx, ny, nz);
    return k >= 0 && this.byLevel[level]!.has(k);
  }

  /** The drawn node itself (undefined: not drawn). */
  node(level: number, nx: number, ny: number, nz: number): LevelNode | undefined {
    const k = this.key(level, nx, ny, nz);
    return k < 0 ? undefined : this.byLevel[level]!.get(k);
  }

  /** Whether the rings wanted this node split (whatever was drawn). */
  wasSplit(level: number, nx: number, ny: number, nz: number): boolean {
    const k = this.key(level, nx, ny, nz);
    return k >= 0 && this.splitByLevel[level]!.has(k);
  }

  get size(): number {
    let n = 0;
    for (const m of this.byLevel) n += m.size;
    return n;
  }

  /** Nodes drawn at a level. */
  countAt(level: number): number {
    return this.byLevel[level]?.size ?? 0;
  }

  *nodes(): IterableIterator<LevelNode> {
    for (const m of this.byLevel) yield* m.values();
  }

  /** Tells every node drawn, in the order of {@link nodes} (thousands, several times a second: a generator makes an object for each). */
  eachNode(tell: (n: LevelNode) => void): void {
    for (let l = 0; l < this.byLevel.length; l++) this.byLevel[l]!.forEach(tell);
  }

  /** Nodes drawn here and not in `other`. */
  minus(other: DrawnLevels): LevelNode[] {
    const out: LevelNode[] = [];
    this.eachNode((n) => {
      if (!other.drawn(n.level, n.nx, n.ny, n.nz)) out.push(n);
    });
    return out;
  }

  add(n: LevelNode): void {
    this.byLevel[n.level]!.set(this.key(n.level, n.nx, n.ny, n.nz), n);
  }

  remove(n: LevelNode): boolean {
    const k = this.key(n.level, n.nx, n.ny, n.nz);
    return k >= 0 && this.byLevel[n.level]!.delete(k);
  }

  markSplit(n: LevelNode): void {
    this.splitByLevel[n.level]!.add(this.key(n.level, n.nx, n.ny, n.nz));
  }

  markSplitAt(level: number, nx: number, ny: number, nz: number): void {
    this.splitByLevel[level]!.add(this.key(level, nx, ny, nz));
  }

  /** −1 outside the world or the levels. */
  private key(level: number, nx: number, ny: number, nz: number): number {
    if ((level | 0) !== level || level < 0 || level > this.maxLevel) return -1;
    return chunkKeyOrNone(this.grid, nx, ny, nz);
  }
}

/** A point the levels are chosen round (cells). */
export interface LevelFocus extends Focus {
  /** Level 0 is held back round it (a view at speed): its level-0 ring counts as nothing. */
  readonly held?: boolean;
}

export interface LevelChoice {
  readonly grid: ChunkGrid;
  readonly maxLevel: number;
  readonly rings: LevelRings;
  /** Focus points (cells); a node's distance is to the nearest. */
  readonly foci: readonly LevelFocus[];
  /** The nodes of the top level to cover (those over loaded chunks). */
  readonly roots: Iterable<LevelNode>;
  /** Whether a node can be drawn now. */
  ready(level: number, nx: number, ny: number, nz: number): boolean;
  /** The previous choice (its splits give the hysteresis); null: none. */
  readonly previous: DrawnLevels | null;
  /**
   * Whether a finer level stands in where a coarser node is not ready (default true). False: nothing is drawn there
   * (another field draws past the rings, and a stand-in would draw the finer level farther than its ring).
   */
  readonly standIns?: boolean;
  /**
   * The only chunks that can be ready (a structure grid's read box; absent or null: any). A node over none of them is
   * not covered and is not looked into: nothing under it is ready, so covering it would answer "not covered" after
   * asking each of its chunks (a level-2 node over a house's corner is 64 of them).
   */
  readonly extent?: ChunkBox | null;
}

export interface LevelChoiceStats {
  /** Faces left more than a level apart because the nodes that would mend them are not ready. */
  readonly unbalanced: number;
}

/** Whether a node lies in the world (its first chunk does: the world's bounds are whole nodes). */
const inWorldAt = (grid: ChunkGrid, level: number, nx: number, ny: number, nz: number): boolean => {
  const s = 1 << level;
  return chunkKeyOrNone(grid, nx * s, ny * s, nz * s) >= 0;
};

const child = (n: LevelNode, o: number): LevelNode => ({ level: n.level - 1, nx: 2 * n.nx + (o & 1), ny: 2 * n.ny + ((o >> 1) & 1), nz: 2 * n.nz + ((o >> 2) & 1) });

/** Squared horizontal box distance (cells²) from a point to a node whose sides are `size` cells. */
function boxDistance2(f: Focus, size: number, nx: number, nz: number): number {
  const x0 = nx * size;
  const z0 = nz * size;
  const dx = f.x < x0 ? x0 - f.x : f.x > x0 + size ? f.x - x0 - size : 0;
  const dz = f.z < z0 ? z0 - f.z : f.z > z0 + size ? f.z - z0 - size : 0;
  return dx * dx + dz * dz;
}

/**
 * Whether a node lies less than `r` cells from a focus, one with level 0 held back counted `held` further off. (Asked of
 * every node in reach at each choice: the answer is yes or no, so that no distance has to be handed back.)
 */
function within(grid: ChunkGrid, foci: readonly LevelFocus[], level: number, nx: number, nz: number, held: number, r: number): boolean {
  const size = grid.edge << level;
  for (let i = 0; i < foci.length; i++) {
    const f = foci[i]!;
    const reach = held > 0 && f.held === true ? r - held : r;
    if (reach > 0 && boxDistance2(f, size, nx, nz) < reach * reach) return true;
  }
  return false;
}

/** Horizontal box distance (cells) from the nearest focus to a node. */
export function levelNodeDistance(grid: ChunkGrid, foci: readonly Focus[], n: LevelNode): number {
  let best = Infinity;
  for (const f of foci) best = Math.min(best, boxDistance2(f, grid.edge << n.level, n.nx, n.nz));
  return Math.sqrt(best);
}

/** The drawn nodes for `c` (see the file comment), and what could not be balanced. */
export function chooseLevels(c: LevelChoice): { readonly drawn: DrawnLevels; readonly stats: LevelChoiceStats } {
  if (c.rings.radii.length < c.maxLevel) throw new RangeError(`${c.rings.radii.length} level radii for ${c.maxLevel} levels`);
  const g = c.grid;
  const out = new DrawnLevels(g, c.maxLevel);
  // Within `r` cells, held against level `ring`'s radius: what holds level 0 back is as far off as if its level-0 ring were nothing.
  const near = (level: number, nx: number, nz: number, ring: number, r: number): boolean => within(g, c.foci, level, nx, nz, ring === 0 ? c.rings.radii[0]! : 0, r);
  const ready = (n: LevelNode): boolean => c.ready(n.level, n.nx, n.ny, n.nz);
  const e = c.extent ?? null;
  const outside = (level: number, nx: number, ny: number, nz: number): boolean => {
    if (e === null) return false;
    return nx < e.min[0] >> level || nx > e.max[0] >> level || ny < e.min[1] >> level || ny > e.max[1] >> level || nz < e.min[2] >> level || nz > e.max[2] >> level;
  };
  const standIn = (level: number, nx: number, ny: number, nz: number): boolean => {
    if (level >= c.maxLevel) return true;
    const kept = c.previous?.drawn(level, nx, ny, nz) === true ? c.rings.hysteresis : 0;
    return near(level, nx, nz, level, c.rings.radii[level]! + (g.edge << (level + 1)) + kept);
  };

  // Most of what is chosen was drawn before: a walk through a world chooses thousands of nodes several times a second,
  // each choice kept until the next.
  const node = (level: number, nx: number, ny: number, nz: number): LevelNode => c.previous?.node(level, nx, ny, nz) ?? { level, nx, ny, nz };

  /** Covers node (level, nx, ny, nz) into `list`; true when every part of it is covered. */
  const cover = (level: number, nx: number, ny: number, nz: number, list: LevelNode[], asStandIn: boolean): boolean => {
    if (!inWorldAt(g, level, nx, ny, nz) || outside(level, nx, ny, nz) || (asStandIn && (c.standIns === false || !standIn(level, nx, ny, nz)))) return false;
    if (level === 0) {
      if (!c.ready(0, nx, ny, nz)) return false;
      list.push(node(0, nx, ny, nz));
      return true;
    }
    const r = c.rings.radii[level - 1]! + (c.previous?.wasSplit(level, nx, ny, nz) === true ? c.rings.hysteresis : 0);
    const split = near(level, nx, nz, level - 1, r);
    if (split) out.markSplitAt(level, nx, ny, nz);
    const mark = list.length;
    let all = true;
    let isReady: boolean | undefined;
    if (split || !(isReady = c.ready(level, nx, ny, nz))) {
      const nl = level - 1;
      const bx = nx * 2;
      const by = ny * 2;
      const bz = nz * 2;
      for (let o = 0; o < 8; o++) {
        const kx = bx + (o & 1);
        const ky = by + ((o >> 1) & 1);
        const kz = bz + ((o >> 2) & 1);
        if (inWorldAt(g, nl, kx, ky, kz) && !cover(nl, kx, ky, kz, list, asStandIn || !split)) all = false;
      }
    }
    if (split && all) return true;
    if (isReady ?? c.ready(level, nx, ny, nz)) {
      list.length = mark;
      list.push(node(level, nx, ny, nz));
      return true;
    }
    return all;
  };

  const list: LevelNode[] = [];
  for (const root of c.roots) cover(root.level, root.nx, root.ny, root.nz, list, false);
  for (let i = 0; i < list.length; i++) out.add(list[i]!);
  return { drawn: out, stats: { unbalanced: balance(out, c, ready) } };
}

/** The 26 directions to a node's face, edge and corner neighbours. */
const NEIGHBOURS: ReadonlyArray<readonly [number, number, number]> = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z] as const))).filter(([x, y, z]) => x !== 0 || y !== 0 || z !== 0);

/**
 * Whether a node of level `below` or finer is drawn against node n in
 * direction d (a face, edge or corner: the layer of its same-size neighbour
 * that touches n). Edges and corners count too: a seam's rim reads its
 * edge and corner neighbours, and two levels apart there leave a gap.
 */
function finerAcross(drawn: DrawnLevels, n: LevelNode, d: readonly [number, number, number], below: number): boolean {
  const mx = n.nx + d[0];
  const my = n.ny + d[1];
  const mz = n.nz + d[2];
  for (let l = 0; l <= below; l++) {
    const s = 1 << (n.level - l);
    const x0 = d[0] === 1 ? mx * s : d[0] === -1 ? mx * s + s - 1 : mx * s;
    const x1 = d[0] === 0 ? mx * s + s - 1 : x0;
    const y0 = d[1] === 1 ? my * s : d[1] === -1 ? my * s + s - 1 : my * s;
    const y1 = d[1] === 0 ? my * s + s - 1 : y0;
    const z0 = d[2] === 1 ? mz * s : d[2] === -1 ? mz * s + s - 1 : mz * s;
    const z1 = d[2] === 0 ? mz * s + s - 1 : z0;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      if (drawn.drawn(l, x, y, z)) return true;
    }
  }
  return false;
}

/** Splits drawn nodes that touch nodes two or more levels finer while their children are ready; returns the nodes left so. */
function balance(drawn: DrawnLevels, c: LevelChoice, ready: (n: LevelNode) => boolean): number {
  let unbalanced = 0;
  const queue: LevelNode[] = [];
  drawn.eachNode((n) => {
    if (n.level >= 2) queue.push(n);
  });
  queue.sort((a, b) => b.level - a.level);
  let head = 0;
  while (head < queue.length) {
    const n = queue[head++]!;
    if (!drawn.drawn(n.level, n.nx, n.ny, n.nz)) continue;
    let bad = false;
    for (let i = 0; i < NEIGHBOURS.length && !bad; i++) bad = finerAcross(drawn, n, NEIGHBOURS[i]!, n.level - 2);
    if (!bad) continue;
    const kids: LevelNode[] = [];
    for (let o = 0; o < 8; o++) {
      const k = child(n, o);
      if (inWorldAt(c.grid, k.level, k.nx, k.ny, k.nz)) kids.push(k);
    }
    if (!kids.every(ready)) {
      unbalanced++;
      continue;
    }
    drawn.remove(n);
    for (const k of kids) {
      drawn.add(k);
      if (k.level >= 2) queue.push(k);
    }
    // Its coarser neighbours (across faces, edges and corners) may now touch nodes two levels finer.
    for (const d of NEIGHBOURS) {
      const up = { level: n.level + 1, nx: (n.nx + d[0]) >> 1, ny: (n.ny + d[1]) >> 1, nz: (n.nz + d[2]) >> 1 };
      if (up.level <= c.maxLevel && drawn.drawn(up.level, up.nx, up.ny, up.nz)) queue.push(up);
    }
  }
  return unbalanced;
}
