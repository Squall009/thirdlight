/**
 * The patches of a level as a graph: which are walked to from which, and how
 * far that is. Ways are looked for over them first, and places to go to are
 * found by going out over them.
 */
import { grownArray, type PathSearch, type SearchGraph } from '@thirdlight/shared';

import { NONE, UNKNOWN, type Floors, type Place } from './floors';
import { patchesOf, type Patches } from './patches';
import { away, flat } from './plan';
import type { Point } from './solids';
import type { Tile } from './tile';
import { STRETCH } from './work';

/** The patches of each tile, by the walker's radius. */
export type KnownPatches = WeakMap<Tile, Map<number, Patches>>;

/** The work of looking at a patch, as the reading of tiles counts it. */
const PATCH_WORK = 90;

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

/** Numbers for what a search meets: each is one of the things (a floor, a patch) of an owner (its tile). */
export class Met<T extends object> {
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
export function dearer(avoid: readonly Avoid[], x: number, z: number): number {
  let more = 0;
  for (const a of avoid) {
    const d = flat(x - a.x, z - a.z);
    if (d < a.radius) more += a.cost * (1 - d / a.radius);
    if (a.core !== undefined && d < a.core) more += CORE;
  }
  return more;
}

/** The patches of a level as a graph. */
export class PatchGraph implements SearchGraph {
  readonly met = new Met<Patches>();
  /** The tile whose patches are to be found next: somebody asked about them. */
  private missing: Tile | null = null;
  private floors: Floors | null = null;
  private radius = 0;
  private avoid: readonly Avoid[] = [];

  constructor(private readonly known: KnownPatches) {}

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
