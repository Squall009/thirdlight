/**
 * The walk graph of a world where it runs: each storage chunk's part
 * (walk-graph-cells.ts: its standable cells and their pieces) made from its
 * results' navigation, and the chunks' parts joined across their faces, kept
 * up to date as chunks arrive, change and leave. Never stored.
 *
 * - **Two levels.** The cells and their steps (the path's level), and over
 *   them the pieces: a chunk's cells joined inside it. Where steps cross
 *   from one chunk's piece into another's, they are grouped into **exits**:
 *   runs of crossing steps side by side between the same two pieces, an exit
 *   at a short run's middle, at both ends and the middle of a long one (more
 *   than six cells). An exit goes one way (each crossing makes a pair). A
 *   long path is searched over exits first (walk-graph-queries.ts), then over the
 *   cells of the pieces on that route.
 * - **Rebuilt where it changed.** A chunk whose results changed is made
 *   again; one that comes out the same (a neighbour landing, a change that
 *   moved no standable cell) stands, and nothing round it is touched. A
 *   chunk made again, arrived or gone has its crossings with the chunks its
 *   steps reach recomputed; the chunk below it is made again when its
 *   clearance read into it. So a one-cell edit makes again the chunk it is in
 *   (and the one beside or below it where it changes their cells).
 * - **Unknown is not unreachable.** A chunk without results (not resident,
 *   or not derived yet) is not known: a piece whose steps may go into one is
 *   on the **frontier**, and a search that runs out of graph there answers
 *   "unknown beyond here", never "unreachable". A resident chunk whose
 *   results are still coming is stale (a query reading it waits for it).
 * - **Every resident chunk is walked.** A section stranded at the load ring's
 *   edge (a chunk it reaches is not coming, as the world's edge is drawn and
 *   collided) is read as not known, and the chunk is made from the sections
 *   that have results: a house whose top sections reach past the ring's
 *   height is walked on its floor. Its stranded cells stand nobody until the
 *   chunk it waits for lands and the chunk is made again; a step into them is
 *   on the frontier, as a step into a chunk not known is (a chunk at the
 *   ring's side keeps a path past the ring unknown, never unreachable).
 * - **In slices.** Making chunks and their crossings counts against the
 *   caller's slice a chunk at a time; what is left carries over.
 */
import { chunkInWorld, chunkKeyOrNone, chunkOfKey, localIndex, type CellGrid, type ChunkGrid } from './coords';
import { OCCUPANCY } from './derived-data';
import { DEFAULT_WALK_AGENT_THROUGH_SHUT, NO_WALK_PIECE, buildWalkChunk, sameWalkChunk, walkChunkBytes, WalkStepper, type ChunkNavReader, type WalkChunk, type WalkChunkLookup } from './walk-graph-cells';
import type { DeriveOutput } from './stream-job';
import { stampedNav, type WalkStampsUse } from './walk-graph-stamp';

/** What the walk graph reads of a streamer (the open regions' view). */
export interface WalkGraphView {
  readonly grid: ChunkGrid;
  readonly sections: CellGrid;
  derivedOf(sx: number, sy: number, sz: number, drawn?: boolean): DeriveOutput | null;
  /** Whether a section has no result and none is coming while the world stays as loaded (absent: never). */
  sectionStranded?(sx: number, sy: number, sz: number): boolean;
  /** Whether a resident chunk's results are still to come (absent: never): a query reading it waits. */
  resultsComing?(cx: number, cy: number, cz: number): boolean;
}

/** A run of crossing steps from one chunk's piece into another's, as one way across. */
export interface WalkExit {
  /** Its id in the graph (stable until it goes; reused only once no search can hold it). */
  readonly id: number;
  readonly from: WalkChunk;
  readonly fromPiece: number;
  /** The cell it leaves from (in `from`) and the one it lands on (in `to`). */
  readonly a: number;
  readonly to: WalkChunk;
  readonly toPiece: number;
  readonly b: number;
  /** The step's cost (metres). */
  readonly cost: number;
  /** It lands in a shut door's piece: taken only by a walker through shut doors (a door's edge in the levels). */
  readonly shut: boolean;
  alive: boolean;
  /** Its landing piece's costs from `b` to each of that piece's exits (in {@link WalkGraph.exitsOf}'s order), once worked out. */
  dists: Float64Array | null;
  /** The landing chunk's links version the costs were worked out at. */
  distsAt: number;
}

/** The chunks a step can reach from a chunk: the four beside it, above and below, and those beside it one up or down. */
export const WALK_GRAPH_NEIGHBOURS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0],
  [1, 1, 0], [-1, -1, 0], [-1, 1, 0], [1, -1, 0], [0, 1, 1], [0, -1, -1], [0, 1, -1], [0, -1, 1],
];
/** Each neighbour's opposite (pairs side by side in the list). */
const opposite = (d: number): number => d ^ 1;

/** The hashes of a chunk not known (it reads as free). */
const NO_SIGS: readonly [number, number] = Object.freeze([0, 0]) as readonly [number, number];

/**
 * Calls `f` for each of a chunk's cells in a piece that can step into its neighbour `d`: the columns on the face the
 * neighbour lies across (every column for the chunk above or below), and of them the top or bottom layer for a
 * neighbour above or below.
 */
function faceCells(c: WalkChunk, d: number, f: (i: number) => void): void {
  const [dx, dy, dz] = WALK_GRAPH_NEIGHBOURS[d]!;
  const e = c.edge;
  const ly0 = dy > 0 ? e - 1 : 0;
  const cols: number[] = [];
  if (dx !== 0 && dz === 0) for (let z = 0; z < e; z++) cols.push((dx > 0 ? e - 1 : 0) * e + z);
  else if (dz !== 0 && dx === 0) for (let x = 0; x < e; x++) cols.push(x * e + (dz > 0 ? e - 1 : 0));
  else for (let k = 0; k < e * e; k++) cols.push(k);
  for (const col of cols) {
    const end = c.colStart[col + 1]!;
    for (let i = c.colStart[col]!; i < end; i++) if (c.piece[i] !== NO_WALK_PIECE && (dy === 0 || c.ys[i] === ly0)) f(i);
  }
}

/** A chunk's links to the chunks round it. */
interface Links {
  /** Exits toward each neighbour ({@link WALK_GRAPH_NEIGHBOURS} order). */
  readonly out: WalkExit[][];
  /** Exits between its own pieces: into and out of a shut door's pieces (the doors' edges). */
  inner: WalkExit[];
  /** Cells whose steps may go into each neighbour not known yet, or into its sections not known. */
  readonly frontier: number[][];
  /** Cells whose steps may go into the chunk's own sections not known. */
  innerFrontier: number[];
  /** Bumped whenever its exits or frontier change. */
  version: number;
  /** Per piece: its exits (every neighbour's), read at `piecesAt`. */
  pieceExits: WalkExit[][] | null;
  pieceFrontier: number[][] | null;
  piecesAt: number;
}

/** Counts over the graph (what the measurements report). */
export interface WalkGraphStats {
  readonly chunks: number;
  readonly cells: number;
  readonly pieces: number;
  readonly exits: number;
  readonly frontierPieces: number;
  /** Chunks made that changed the graph, made and found the same, crossings recomputed (a chunk's), since the start. */
  readonly built: number;
  readonly kept: number;
  readonly paired: number;
  /** Milliseconds spent making chunks, and on crossings. */
  readonly buildMs: number;
  readonly pairMs: number;
}

/** Most crossing steps one exit stands for before a run is given exits at its ends (cells). */
const EXIT_RUN = 6;

/** The world's walk graph over a streamer's level-0 results (the module comment). */
export class WalkGraph {
  private readonly chunks = new Map<number, WalkChunk>();
  private readonly links = new Map<WalkChunk, Links>();
  private readonly dirty = new Map<number, readonly [number, number, number]>();
  private readonly dirtyPairs = new Set<WalkChunk>();
  /** Per chunk key: the face and lower-half hashes its navigation was last read with (a chunk not known: none, 0). */
  private readonly sigs = new Map<number, readonly [number, number]>();
  /** Resident chunks a query found with their results still coming (by key), until they are made or leave ({@link stale}). */
  private readonly coming = new Map<number, readonly [number, number, number]>();
  /** Chunks an edit was sent for, by edit group, until its swap (what a query waits for: {@link stale}). */
  private readonly editing = new Map<number, number[]>();
  private readonly editCount = new Map<number, number>();
  private readonly exitById: (WalkExit | null)[] = [];
  private readonly freeIds: number[] = [];
  /** Ids of exits gone while a search may still hold them: free once no search runs ({@link releaseIds}). */
  private readonly retiredIds: number[] = [];
  /** Query queues with a search that may hold exit ids ({@link holdIds}). */
  private idHolds = 0;
  private readonly stepper: WalkStepper;
  private exitCount = 0;
  private cellCount = 0;
  private pieceCount = 0;
  private partBytes = 0;
  private built = 0;
  private kept = 0;
  private paired = 0;
  private buildMs = 0;
  private pairMs = 0;
  private turn = 0;
  private readonly per: number;
  /** Bumped by every change of a part or an exit. */
  private changes = 0;
  /** Chunk-key reads as the stepper asks (known part, null: nothing stands / outside the world, undefined: not known). */
  readonly lookup: WalkChunkLookup;

  constructor(
    private readonly view: WalkGraphView,
    /** Metres a cell. */
    readonly cellM: number,
    /** Structure grids stamped into the world grid (prop-channel.ts `rooms`): their stops block the world's walker (walk-graph-stamp.ts). */
    private readonly stamps: WalkStampsUse | null = null,
  ) {
    this.per = view.grid.edge / view.sections.edge;
    this.stepper = new WalkStepper(cellM);
    const g = view.grid;
    this.lookup = (cx, cy, cz) => {
      const k = chunkKeyOrNone(g, cx, cy, cz);
      return k < 0 ? null : this.chunks.get(k);
    };
  }

  get grid(): ChunkGrid {
    return this.view.grid;
  }

  /** A chunk whose level-0 results changed (not shader- or relief-only), arrived or left. */
  touch(cx: number, cy: number, cz: number): void {
    const k = chunkKeyOrNone(this.view.grid, cx, cy, cz);
    if (k >= 0) this.dirty.set(k, [cx, cy, cz]);
  }

  /**
   * A chunk's structure classes changed: it is made again, and the chunk over it (a floor stamped in this one's top
   * layer supports the cells over it there). The chunk under it follows when its clearance read into this one.
   */
  touchStamp(cx: number, cy: number, cz: number): void {
    this.touch(cx, cy, cz);
    if (this.chunks.has(chunkKeyOrNone(this.view.grid, cx, cy + 1, cz))) this.touch(cx, cy + 1, cz);
  }

  /** Shut doors' cells (graph cells) by door, and by chunk key the local cells of every shut door in it. */
  private readonly shutDoors = new Map<string, readonly (readonly [number, number, number])[]>();
  private readonly shutByChunk = new Map<number, Set<number>>();

  /**
   * A door's cells (cells of this graph's grid where a walker stands in its opening) shut to walkers, or open again
   * (null): only the chunks they lie in are made again, so their pieces and exits change where the door is and
   * nowhere else.
   */
  setShut(door: string, cells: readonly (readonly [number, number, number])[] | null): void {
    const g = this.view.grid;
    const was = this.shutDoors.get(door) ?? [];
    if (cells === null || cells.length === 0) this.shutDoors.delete(door);
    else this.shutDoors.set(door, cells.map((c) => [c[0], c[1], c[2]] as const));
    const touched = new Map<number, readonly [number, number, number]>();
    for (const c of [...was, ...(cells ?? [])]) touched.set(chunkKeyOrNone(g, c[0] >> g.shift, c[1] >> g.shift, c[2] >> g.shift), [c[0] >> g.shift, c[1] >> g.shift, c[2] >> g.shift]);
    for (const [k, [cx, cy, cz]] of touched) {
      if (k < 0) continue;
      const set = new Set<number>();
      for (const list of this.shutDoors.values()) for (const c of list) if (c[0] >> g.shift === cx && c[1] >> g.shift === cy && c[2] >> g.shift === cz) set.add(localIndex(g, c[0] & g.mask, c[1] & g.mask, c[2] & g.mask));
      if (set.size === 0) this.shutByChunk.delete(k);
      else this.shutByChunk.set(k, set);
      this.touch(cx, cy, cz);
    }
  }

  /**
   * An edit was sent for cells of these chunks (its edit group): their parts read as stale ({@link stale}) until the
   * group's swap, whose results then touch them, so a query asked between the edit and its swap waits for the new truth.
   */
  editSent(group: number, chunks: readonly (readonly [number, number, number])[]): void {
    const keys: number[] = [];
    for (const [cx, cy, cz] of chunks) {
      const k = chunkKeyOrNone(this.view.grid, cx, cy, cz);
      if (k < 0) continue;
      keys.push(k);
      this.editCount.set(k, (this.editCount.get(k) ?? 0) + 1);
    }
    const was = this.editing.get(group);
    this.editing.set(group, was === undefined ? keys : [...was, ...keys]);
  }

  /** Edit groups swapped in (their chunks' results came first): their chunks no longer wait on them. */
  editSwapped(groups: readonly number[]): void {
    for (const gr of groups) {
      const keys = this.editing.get(gr);
      if (keys === undefined) continue;
      this.editing.delete(gr);
      for (const k of keys) {
        const n = (this.editCount.get(k) ?? 1) - 1;
        if (n <= 0) this.editCount.delete(k);
        else this.editCount.set(k, n);
      }
    }
  }

  /**
   * Whether a chunk's part is not current: an edit was sent for it and has not swapped in, its results arrived,
   * changed or left and it is not made again yet, or it is resident with no part and its results are still coming. A
   * chunk not loaded is not stale (nothing is coming for it).
   */
  stale(cx: number, cy: number, cz: number): boolean {
    const k = chunkKeyOrNone(this.view.grid, cx, cy, cz);
    return k >= 0 && (this.dirty.has(k) || this.editCount.has(k) || this.stillComing(k, cx, cy, cz));
  }

  /** Whether a chunk (by key) is stale ({@link stale}). */
  staleKey(k: number): boolean {
    if (this.dirty.has(k) || this.editCount.has(k)) return true;
    if (this.chunks.has(k) || this.view.resultsComing === undefined) return false;
    const c = chunkOfKey(this.view.grid, k);
    return this.stillComing(k, c.cx, c.cy, c.cz);
  }

  /** Whether any chunk is stale ({@link stale}; of the resident chunks whose results are coming, those a query read). */
  get anyStale(): boolean {
    if (this.dirty.size > 0 || this.editCount.size > 0) return true;
    for (const [k, [cx, cy, cz]] of this.coming) this.stillComing(k, cx, cy, cz);
    return this.coming.size > 0;
  }

  /** A chunk with no part whose results are still coming (noted, so {@link anyStale} keeps waiting for it). */
  private stillComing(k: number, cx: number, cy: number, cz: number): boolean {
    const yes = !this.chunks.has(k) && this.view.resultsComing?.(cx, cy, cz) === true;
    if (yes) this.coming.set(k, [cx, cy, cz]);
    else this.coming.delete(k);
    return yes;
  }

  /** Chunks to make or crossings to recompute wait. */
  get pending(): boolean {
    return this.dirty.size > 0 || this.dirtyPairs.size > 0;
  }

  /** Bumped by every change a search could have read (a part or an exit made or gone). */
  get version(): number {
    return this.changes;
  }

  /**
   * Makes the chunks touched and recomputes the crossings of those that changed, within `ms`: the clock is read
   * before each unit after a call's first (one chunk made, or one chunk's crossings), so a call passes the slice by at
   * most one unit; the rest waits. The first unit goes to each stage in turn. Returns the units done.
   */
  update(ms = Infinity): number {
    if (!this.pending) return 0;
    const t0 = performance.now();
    let units = 0;
    const go = (): boolean => units === 0 || performance.now() - t0 < ms;
    const start = this.turn;
    this.turn ^= 1;
    for (let k = 0; this.pending && (k < 2 || go()); k++) {
      if (((start + k) & 1) === 0) {
        for (const [key, [cx, cy, cz]] of this.dirty) {
          if (!go()) break;
          this.dirty.delete(key);
          const t = performance.now();
          this.remake(key, cx, cy, cz);
          this.buildMs += performance.now() - t;
          units++;
        }
      } else {
        for (const c of this.dirtyPairs) {
          if (!go()) break;
          this.dirtyPairs.delete(c);
          if (!c.alive) continue;
          const t = performance.now();
          // A neighbour whose own crossings are still to recompute makes this pair when its turn comes.
          for (let d = 0; d < WALK_GRAPH_NEIGHBOURS.length; d++) if (!this.pairWaits(c, d)) this.pairEither(c, d);
          this.pairMs += performance.now() - t;
          this.paired++;
          units++;
        }
      }
    }
    return units;
  }

  private pairWaits(c: WalkChunk, d: number): boolean {
    const [dx, dy, dz] = WALK_GRAPH_NEIGHBOURS[d]!;
    const n = this.chunks.get(chunkKeyOrNone(this.view.grid, c.cx + dx, c.cy + dy, c.cz + dz));
    return n !== undefined && this.dirtyPairs.has(n);
  }

  /** A chunk's part made again from its results (or dropped when it has none), its neighbours told. */
  private remake(key: number, cx: number, cy: number, cz: number): void {
    const old = this.chunks.get(key);
    const next = this.make(key, cx, cy, cz);
    const g = this.view.grid;
    // The chunks whose footprints or clearance read this one's navigation: made again when what they read changed.
    const was = this.sigs.get(key) ?? NO_SIGS;
    const now: readonly [number, number] = next === null ? NO_SIGS : [next.bandSig, next.bottomSig];
    if (now === NO_SIGS) this.sigs.delete(key);
    else this.sigs.set(key, now);
    if (was[0] !== now[0]) {
      for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dz === 0) continue;
        const n = this.chunks.get(chunkKeyOrNone(g, cx + dx, cy + dy, cz + dz));
        if (n !== undefined && n.ys.length > 0) this.dirty.set(n.key, [n.cx, n.cy, n.cz]);
      }
    }
    if (was[1] !== now[1]) {
      const below = this.chunks.get(chunkKeyOrNone(g, cx, cy - 1, cz));
      if (below !== undefined && below.ys.length > 0) this.dirty.set(below.key, [cx, cy - 1, cz]);
    }
    if (old !== undefined && next !== null && sameWalkChunk(old, next)) {
      this.kept++;
      return;
    }
    if (old !== undefined) this.drop(old);
    this.onPart?.(cx, cy, cz);
    if (next !== null) {
      this.chunks.set(key, next);
      const l: Links = { out: WALK_GRAPH_NEIGHBOURS.map(() => []), inner: [], frontier: WALK_GRAPH_NEIGHBOURS.map(() => []), innerFrontier: [], version: 0, pieceExits: null, pieceFrontier: null, piecesAt: -1 };
      this.links.set(next, l);
      this.cellCount += next.ys.length;
      this.pieceCount += next.pieces.length;
      this.partBytes += walkChunkBytes(next);
      this.built++;
      this.changes++;
      this.dirtyPairs.add(next);
      l.inner = this.doorExits(next);
      l.innerFrontier = this.innerFrontier(next);
    }
    // Its neighbours' crossings into it (or their frontier toward it, once gone).
    for (const [dx, dy, dz] of WALK_GRAPH_NEIGHBOURS) {
      const n = this.chunks.get(chunkKeyOrNone(g, cx + dx, cy + dy, cz + dz));
      if (n !== undefined) this.dirtyPairs.add(n);
    }
    // The chunk below read its clearance into this one.
    const below = this.chunks.get(chunkKeyOrNone(g, cx, cy - 1, cz));
    if (below !== undefined && (below.dependsAbove || !below.aboveKnown)) this.dirty.set(below.key, [cx, cy - 1, cz]);
  }

  /** A chunk's cells whose steps may go into its own sections not known (none without such a section). */
  private innerFrontier(c: WalkChunk): number[] {
    if (c.unknownSections == null) return [];
    const only: WalkChunkLookup = () => null;
    const none = (): void => undefined;
    const cells: number[] = [];
    for (let i = 0; i < c.ys.length; i++) {
      if (c.piece[i] === NO_WALK_PIECE) continue;
      this.stepper.steps(only, c, i, DEFAULT_WALK_AGENT_THROUGH_SHUT, none);
      if (this.stepper.unknown) cells.push(i);
    }
    return cells;
  }

  /** The steps between a chunk's own pieces into and out of its shut doors' pieces, as exits (none without a shut door). */
  private doorExits(c: WalkChunk): WalkExit[] {
    if (c.shut == null || !c.pieces.some((p) => p.shut)) return [];
    const from: number[] = [];
    const to: number[] = [];
    const cost: number[] = [];
    let at = 0;
    const only: WalkChunkLookup = () => null;
    const sink = (t: WalkChunk, j: number, k: number): void => {
      const pj = t.piece[j]!;
      if (t !== c || pj === NO_WALK_PIECE || pj === c.piece[at]) return;
      from.push(at);
      to.push(j);
      cost.push(k);
    };
    for (let i = 0; i < c.ys.length; i++) {
      // From a door's cells out, then their pairs make the way in: each crossing gives both ways.
      if (c.shut[i] !== 1 || c.piece[i] === NO_WALK_PIECE) continue;
      at = i;
      this.stepper.steps(only, c, i, DEFAULT_WALK_AGENT_THROUGH_SHUT, sink);
    }
    if (from.length === 0) return [];
    const [outs, backs] = this.exitsOfCrossings(c, c, from, to, cost);
    return [...outs, ...backs];
  }

  /**
   * A chunk's part from its sections' drawn results (null: not known: a section has none and one is coming, or none
   * has a result). A stranded section is read as not known (the module comment).
   */
  private make(key: number, cx: number, cy: number, cz: number): WalkChunk | null {
    const g = this.view.grid;
    if (!chunkInWorld(g, cx, cy, cz)) return null;
    const per = this.per;
    const se = this.view.sections.edge;
    let any = false;
    for (let sx = 0; sx < per; sx++) for (let sz = 0; sz < per; sz++) for (let sy = 0; sy < per; sy++) {
      const [x, y, z] = [cx * per + sx, cy * per + sy, cz * per + sz];
      if (this.view.derivedOf(x, y, z, true) !== null) any = true;
      else if (this.view.sectionStranded?.(x, y, z) !== true) return null;
    }
    if (!any) return null;
    const use = this.stamps;
    const stamps = use?.stamps ?? null;
    const supports = use?.supports === true;
    // Sections by offset from the chunk's first: its own, the chunk above's lowest, and those beside it (−1, per).
    const nav: ChunkNavReader = (sx, sy, sz) => {
      const qx = cx + Math.floor(sx / per);
      const qy = cy + Math.floor(sy / per);
      const qz = cz + Math.floor(sz / per);
      const r = this.view.derivedOf(cx * per + sx, cy * per + sy, cz * per + sz, true);
      if (r === null) return chunkInWorld(g, qx, qy, qz) ? undefined : null;
      const own = r.assembly === null ? null : r.assembly.nav;
      if (stamps === null) return own;
      const lx = sx - (qx - cx) * per;
      const ly = sy - (qy - cy) * per;
      const lz = sz - (qz - cz) * per;
      return stampedNav(own, stamps.rooms(qx, qy, qz), supports && ly === 0 ? stamps.rooms(qx, qy - 1, qz) : null, lx * se, ly * se, lz * se, g.shift, se, supports);
    };
    const t = performance.now();
    const shut = this.shutByChunk.get(key);
    const part = buildWalkChunk(cx, cy, cz, key, g.edge, se, nav, shut === undefined ? null : (x, y, z) => shut.has(localIndex(g, x, y, z)));
    this.lastBuildMs = performance.now() - t;
    return part;
  }

  /** The last chunk made's own time (ms; the bench reads it a chunk at a time). */
  lastBuildMs = 0;

  /** Hears of every chunk whose part was made anew or dropped (a part that came out the same is not told): the links' cue. */
  onPart: ((cx: number, cy: number, cz: number) => void) | null = null;

  private drop(c: WalkChunk): void {
    c.alive = false;
    this.changes++;
    this.chunks.delete(c.key);
    const l = this.links.get(c)!;
    this.kill(l.inner);
    for (let d = 0; d < WALK_GRAPH_NEIGHBOURS.length; d++) {
      this.kill(l.out[d]!);
      const [dx, dy, dz] = WALK_GRAPH_NEIGHBOURS[d]!;
      const n = this.chunks.get(chunkKeyOrNone(this.view.grid, c.cx + dx, c.cy + dy, c.cz + dz));
      if (n === undefined) continue;
      const nl = this.links.get(n)!;
      this.kill(nl.out[opposite(d)]!);
      nl.out[opposite(d)] = [];
      nl.version++;
    }
    this.links.delete(c);
    this.dirtyPairs.delete(c);
    this.cellCount -= c.ys.length;
    this.pieceCount -= c.pieces.length;
    this.partBytes -= walkChunkBytes(c);
  }

  private kill(exits: readonly WalkExit[]): void {
    // Free at once while nothing searches: in a game that asks no path no search ever ends to free them, and a ring
    // streaming for hours would number every crossing it ever made.
    const gone = this.idHolds > 0 ? this.retiredIds : this.freeIds;
    for (const e of exits) {
      if (!e.alive) continue;
      e.alive = false;
      this.exitById[e.id] = null;
      gone.push(e.id);
      this.exitCount--;
    }
    if (exits.length > 0) this.changes++;
  }

  /** A queue's searches begin: exit ids that go from here on are not given to other exits until {@link releaseIds}. */
  holdIds(): void {
    this.idHolds++;
  }

  /** A queue's last search ended ({@link holdIds}): with no other running, the exit ids gone meanwhile are free again. */
  releaseIds(): void {
    this.idHolds--;
    if (this.idHolds > 0 || this.retiredIds.length === 0) return;
    // One at a time: a ring streaming while queries wait retires tens of thousands, past what a spread's arguments hold.
    for (const id of this.retiredIds) this.freeIds.push(id);
    this.retiredIds.length = 0;
  }

  /**
   * A pair's crossings made from the side of the chunk with the smaller key (its runs grouped by its cells), so the
   * exits are the same whichever of the two changed and in whatever order they arrived.
   */
  private pairEither(c: WalkChunk, d: number): void {
    const [dx, dy, dz] = WALK_GRAPH_NEIGHBOURS[d]!;
    const n = this.chunks.get(chunkKeyOrNone(this.view.grid, c.cx + dx, c.cy + dy, c.cz + dz));
    if (n !== undefined && n.key < c.key && n.ys.length > 0) this.pair(n, opposite(d));
    else this.pair(c, d);
  }

  /**
   * The crossings between a chunk and its neighbour `d`: its exits into it and the neighbour's back, made again from
   * the chunk's border cells' steps; with the neighbour not known, the chunk's cells whose steps may go there; and
   * each side's cells whose steps go into the other's sections not known (its frontier toward it).
   */
  private pair(c: WalkChunk, d: number): void {
    const l = this.links.get(c)!;
    const [dx, dy, dz] = WALK_GRAPH_NEIGHBOURS[d]!;
    const g = this.view.grid;
    const nk = chunkKeyOrNone(g, c.cx + dx, c.cy + dy, c.cz + dz);
    const n = nk < 0 ? null : this.chunks.get(nk);
    this.kill(l.out[d]!);
    l.out[d] = [];
    l.frontier[d] = [];
    l.version++;
    if (c.ys.length === 0) return;
    const nl = n != null ? this.links.get(n)! : null;
    if (nl !== null) {
      this.kill(nl.out[opposite(d)]!);
      nl.out[opposite(d)] = [];
      nl.frontier[opposite(d)] = [];
      nl.version++;
    }
    // Outside the world, or a known chunk where nothing stands and nothing is unknown: no step lands there.
    if (n === null || (n !== undefined && n.ys.length === 0 && n.unknownSections == null)) return;
    const each = (f: (i: number) => void): void => faceCells(c, d, f);
    if (n === undefined) {
      // Not known: the cells that may step there.
      const look: WalkChunkLookup = (x, y, z) => (x === c.cx + dx && y === c.cy + dy && z === c.cz + dz ? undefined : null);
      const cells: number[] = [];
      const none = (): void => undefined;
      each((i) => {
        this.stepper.steps(look, c, i, DEFAULT_WALK_AGENT_THROUGH_SHUT, none);
        if (this.stepper.unknown) cells.push(i);
      });
      l.frontier[d] = cells;
      return;
    }
    const look: WalkChunkLookup = (x, y, z) => (x === n.cx && y === n.cy && z === n.cz ? n : null);
    const from: number[] = [];
    const to: number[] = [];
    const cost: number[] = [];
    let at = 0;
    const sink = (t: WalkChunk, j: number, k: number): void => {
      if (t !== n) return;
      from.push(at);
      to.push(j);
      cost.push(k);
    };
    // Steps into the neighbour's sections not known are its frontier toward it; and the neighbour's into this one's.
    const unknownCells: number[] = [];
    each((i) => {
      at = i;
      this.stepper.steps(look, c, i, DEFAULT_WALK_AGENT_THROUGH_SHUT, sink);
      if (this.stepper.unknown) unknownCells.push(i);
    });
    l.frontier[d] = unknownCells;
    if (c.unknownSections != null && n.ys.length > 0) {
      const back: WalkChunkLookup = (x, y, z) => (x === c.cx && y === c.cy && z === c.cz ? c : null);
      const cells: number[] = [];
      const none = (): void => undefined;
      faceCells(n, opposite(d), (i) => {
        this.stepper.steps(back, n, i, DEFAULT_WALK_AGENT_THROUGH_SHUT, none);
        if (this.stepper.unknown) cells.push(i);
      });
      nl!.frontier[opposite(d)] = cells;
    }
    if (from.length === 0) return;
    const [outs, backs] = this.exitsOfCrossings(c, n, from, to, cost);
    l.out[d] = outs;
    nl!.out[opposite(d)] = backs;
  }

  /** Crossing steps grouped by the pieces they join and into runs of cells side by side, each run's exits both ways. */
  private exitsOfCrossings(c: WalkChunk, n: WalkChunk, from: number[], to: number[], cost: number[]): [WalkExit[], WalkExit[]] {
    const groups = new Map<number, number[]>();
    for (let k = 0; k < from.length; k++) {
      const key = c.piece[from[k]!]! * 65536 + n.piece[to[k]!]!;
      let list = groups.get(key);
      if (list === undefined) groups.set(key, (list = []));
      list.push(k);
    }
    const outs: WalkExit[] = [];
    const backs: WalkExit[] = [];
    const e = c.edge;
    for (const list of groups.values()) {
      // Runs: crossings whose starting cells touch (by a face, an edge or a corner) are one run.
      const at = new Map<number, number>();
      const pos = list.map((k) => {
        const i = from[k]!;
        const colI = c.col[i]!;
        return [(colI / e) | 0, c.ys[i]!, colI % e] as const;
      });
      pos.forEach((p, m) => at.set((p[0] * e + p[2]) * e + p[1], m));
      const parent = list.map((_, m) => m);
      const find = (m: number): number => {
        while (parent[m] !== m) m = parent[m] = parent[parent[m]!]!;
        return m;
      };
      pos.forEach(([x, y, z], m) => {
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
          if (x + ox < 0 || x + ox >= e || y + oy < 0 || y + oy >= e || z + oz < 0 || z + oz >= e) continue;
          const o = at.get(((x + ox) * e + z + oz) * e + y + oy);
          if (o !== undefined) parent[find(o)] = find(m);
        }
      });
      const runs = new Map<number, number[]>();
      for (let m = 0; m < list.length; m++) {
        const r = find(m);
        let run = runs.get(r);
        if (run === undefined) runs.set(r, (run = []));
        run.push(m);
      }
      for (const run of runs.values()) {
        for (const m of repsOfRun(run, pos)) {
          const k = list[m]!;
          outs.push(this.newExit(c, from[k]!, n, to[k]!, cost[k]!));
          backs.push(this.newExit(n, to[k]!, c, from[k]!, cost[k]!));
        }
      }
    }
    return [outs, backs];
  }

  private newExit(from: WalkChunk, a: number, to: WalkChunk, b: number, cost: number): WalkExit {
    const id = this.freeIds.pop() ?? this.exitById.length;
    const x: WalkExit = { id, from, fromPiece: from.piece[a]!, a, to, toPiece: to.piece[b]!, b, cost, shut: to.pieces[to.piece[b]!]!.shut, alive: true, dists: null, distsAt: -1 };
    this.exitById[id] = x;
    this.exitCount++;
    this.changes++;
    return x;
  }

  /** Whether a cell (its grid's cells) blocks a walker by its derived navigation, as the parts are made (undefined: not known). */
  blocks(x: number, y: number, z: number): boolean | undefined {
    const se = this.view.sections;
    const e = se.edge;
    const r = this.view.derivedOf(Math.floor(x / e), Math.floor(y / e), Math.floor(z / e), true);
    if (r === null) return undefined;
    const nav = r.assembly?.nav ?? null;
    if (nav === null || nav.blocking === OCCUPANCY.empty) return false;
    if (nav.blocking === OCCUPANCY.solid) return true;
    const lx = x - Math.floor(x / e) * e;
    const ly = y - Math.floor(y / e) * e;
    const lz = z - Math.floor(z / e) * e;
    const i = (lx * e + lz) * e + ly;
    return ((nav.blocks![i >>> 5]! >>> (i & 31)) & 1) === 1;
  }

  /** A known chunk's part (null: not known). */
  chunkAt(cx: number, cy: number, cz: number): WalkChunk | null {
    return this.chunks.get(chunkKeyOrNone(this.view.grid, cx, cy, cz)) ?? null;
  }

  /** Whether a chunk is known (its part made), or outside the world. */
  known(cx: number, cy: number, cz: number): boolean {
    return !chunkInWorld(this.view.grid, cx, cy, cz) || this.chunks.has(chunkKeyOrNone(this.view.grid, cx, cy, cz));
  }

  /** An exit by id (null: gone). */
  exit(id: number): WalkExit | null {
    return this.exitById[id] ?? null;
  }

  /** One more than the largest exit id given out. */
  get exitIds(): number {
    return this.exitById.length;
  }

  /** A piece's exits into every neighbour, in a stable order while its chunk's links do not change. */
  exitsOf(c: WalkChunk, piece: number): readonly WalkExit[] {
    return this.pieceLists(c)?.[0][piece] ?? [];
  }

  /** A piece's cells whose steps may go where nothing is known (the frontier). */
  frontierOf(c: WalkChunk, piece: number): readonly number[] {
    return this.pieceLists(c)?.[1][piece] ?? [];
  }

  /** A chunk's links version (bumped when its exits or frontier change). */
  linksVersion(c: WalkChunk): number {
    return this.links.get(c)?.version ?? -1;
  }

  private pieceLists(c: WalkChunk): [WalkExit[][], number[][]] | null {
    const l = this.links.get(c);
    if (l === undefined) return null;
    if (l.piecesAt !== l.version || l.pieceExits === null || l.pieceFrontier === null) {
      const ex: WalkExit[][] = c.pieces.map(() => []);
      const fr: number[][] = c.pieces.map(() => []);
      for (const list of l.out) for (const x of list) ex[x.fromPiece]!.push(x);
      for (const x of l.inner) ex[x.fromPiece]!.push(x);
      for (const list of l.frontier) for (const i of list) fr[c.piece[i]!]!.push(i);
      for (const i of l.innerFrontier) fr[c.piece[i]!]!.push(i);
      l.pieceExits = ex;
      l.pieceFrontier = fr;
      l.piecesAt = l.version;
    }
    return [l.pieceExits, l.pieceFrontier];
  }

  /** Every known chunk's part. */
  parts(): IterableIterator<WalkChunk> {
    return this.chunks.values();
  }

  /** The graph's sizes and times without walking its links (what a summary over many graphs reads each frame). */
  counts(): Omit<WalkGraphStats, 'frontierPieces'> {
    return { chunks: this.chunks.size, cells: this.cellCount, pieces: this.pieceCount, exits: this.exitCount, built: this.built, kept: this.kept, paired: this.paired, buildMs: this.buildMs, pairMs: this.pairMs };
  }

  stats(): WalkGraphStats {
    let frontierPieces = 0;
    for (const c of this.chunks.values()) {
      const fr = this.pieceLists(c)?.[1];
      if (fr !== undefined) for (const f of fr) if (f.length > 0) frontierPieces++;
    }
    return { chunks: this.chunks.size, cells: this.cellCount, pieces: this.pieceCount, exits: this.exitCount, frontierPieces, built: this.built, kept: this.kept, paired: this.paired, buildMs: this.buildMs, pairMs: this.pairMs };
  }

  /** Bytes held: the parts' arrays, the exits (about 120 bytes each with their worked-out costs) and the links. */
  get bytes(): number {
    let dists = 0;
    for (const x of this.exitById) if (x !== null && x.dists !== null) dists += x.dists.byteLength;
    return this.partBytes + this.exitCount * 120 + dists + this.links.size * (WALK_GRAPH_NEIGHBOURS.length * 2 * 16 + 64) + this.exitById.length * 8;
  }

  clear(): void {
    for (const c of this.chunks.values()) {
      c.alive = false;
      this.onPart?.(c.cx, c.cy, c.cz);
    }
    this.chunks.clear();
    this.links.clear();
    this.sigs.clear();
    this.editing.clear();
    this.editCount.clear();
    this.coming.clear();
    this.dirty.clear();
    this.dirtyPairs.clear();
    this.exitById.length = 0;
    this.freeIds.length = 0;
    this.retiredIds.length = 0;
    this.exitCount = 0;
    this.cellCount = 0;
    this.pieceCount = 0;
    this.partBytes = 0;
    this.changes++;
  }
}

/** The exits a run of crossings gets: its middle one; with more than {@link EXIT_RUN}, its two ends as well. */
function repsOfRun(run: readonly number[], pos: readonly (readonly [number, number, number])[]): number[] {
  const mean = [0, 0, 0];
  for (const m of run) for (let a = 0; a < 3; a++) mean[a]! += pos[m]![a]! / run.length;
  const d2 = (m: number, p: readonly number[]): number => (pos[m]![0] - p[0]!) ** 2 + (pos[m]![1] - p[1]!) ** 2 + (pos[m]![2] - p[2]!) ** 2;
  const nearest = (p: readonly number[]): number => run.reduce((b, m) => (d2(m, p) < d2(b, p) ? m : b), run[0]!);
  const farthest = (p: readonly number[]): number => run.reduce((b, m) => (d2(m, p) > d2(b, p) ? m : b), run[0]!);
  const mid = nearest(mean);
  if (run.length <= EXIT_RUN) return [mid];
  const end1 = farthest(mean);
  const end2 = farthest(pos[end1]!);
  return [...new Set([end1, mid, end2])];
}
