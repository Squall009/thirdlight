/**
 * The levels the streamer draws (lod-select.ts), kept current as the foci
 * move and nodes become ready or leave, and changed only in whole swaps.
 *
 * - **A swap.** When the choice differs from what is drawn, it becomes the
 *   seams' selection and the faces it adds are built (stream-seams.ts); only
 *   once every one is back are the new nodes drawn and the old ones dropped,
 *   with the seams, in one task: a `seams` event, then a `levels` event
 *   naming every node added and removed. The old level is drawn until then.
 *   One swap is built at a time; a choice made meanwhile waits for it.
 * - **Lost nodes.** A drawn node that can no longer be drawn (its chunk
 *   left, its result dropped) leaves at once in a `levels` event of its own:
 *   there is nothing to keep drawing, and what stands in comes with the next
 *   swap.
 * - **When to choose.** Again after a focus moved a cell or more, a node
 *   became ready or left, or the rings changed, but no more often than
 *   every {@link CHOICE_REST_MS}: among two dozen foci one crosses a cell at
 *   nearly every step, and a level a few steps late is not seen. What comes
 *   in fast is not kept waiting ({@link READY_AT_ONCE}, {@link RUN_CELLS}):
 *   a swap is drawn as a whole, so a large one makes one long picture. A
 *   view that came or went is followed at once. Otherwise the drawn choice
 *   stands (it is cheap when nothing changed).
 * - **Several views.** A split screen's stream has a view a picture: the
 *   levels are chosen by the distance from the nearest of them, over what is
 *   loaded round each.
 * - **Detail held back.** While the streamer holds level 0 back for a
 *   view's speed ({@link StreamLod.setDetail}), the choice is made with no
 *   level-0 ring round that view: level 1 is drawn where level 0 would be
 *   (level 0 still stands in only for a level-1 node not ready next to a
 *   focus, so nothing near goes missing). When the speed falls, level 0
 *   comes back by swaps as its chunks are derived, nearest the view first.
 */
import type { ChunkGrid } from './coords';
import type { ChunkBox } from './grid-place';
import { checkLevelRings, chooseLevels, DrawnLevels, type LevelFocus, type LevelNode, type LevelRings } from './lod-select';
import type { Focus, StreamRing } from './stream-ring';
import type { StreamSeams } from './stream-seams';
import { SampleRing } from './worker-pool';

/** Nodes drawn and no longer drawn together (`swap`: a change of the choice, built whole; `lost`: nodes that can no longer be drawn). */
/**
 * Cells round the stream focus a world baked to 0.5 m reads chunks to: the level-0 ring `r0` and its `hysteresis`, one
 * chunk of `edge` cells more (a node at the edge is ready before the ring reaches it), and the 3.5 chunks from a level-1
 * node's nearest point to the far side of its chunks and their derive's neighbours ({@link StreamLod.detailReadReach}).
 */
export function detailReadReachCells(r0: number, hysteresis: number, edge: number): number {
  return r0 + hysteresis + edge + Math.ceil(3.5 * edge);
}

export interface LevelEvent {
  readonly type: 'levels';
  readonly reason: 'swap' | 'lost';
  readonly added: readonly LevelNode[];
  readonly removed: readonly LevelNode[];
  /** A swap's: the foci its choice was made for (the camera has moved on while it was built). */
  readonly foci?: readonly Focus[];
}

/** One of the views the levels are chosen round. */
export interface LevelView {
  readonly at: Focus;
  readonly ring: StreamRing;
}

/** What the level choice needs from the streamer and its mip levels. */
export interface LodHost {
  readonly grid: ChunkGrid;
  readonly maxLevel: number;
  /** The only chunks the streamer reads (a structure grid's; absent or null: any): the choice covers no node past them. */
  readonly extent?: ChunkBox | null;
  readonly seams: StreamSeams;
  /** The stream's views, its own first, each with its load ring (whose unload bounds hold what is resident round it). */
  views(): readonly LevelView[];
  /** Whether a node (level 0: a chunk) has what it is drawn from. */
  ready(level: number, nx: number, ny: number, nz: number): boolean;
  emit(e: LevelEvent): void;
}

/** Cells a focus moves before the levels are chosen again. */
const REFOCUS_CELLS = 1;

/**
 * ms from one choice of the levels to the next for a few chunks and nodes that became ready since, or foci that went on
 * a little: a choice asks for every chunk in reach, and with many characters about one of them has gone a cell in
 * nearly every update.
 */
const CHOICE_REST_MS = 100;
/** So many chunks and nodes that became ready since the last choice are drawn at once, and so are what a view that went so many cells sees: more of them would come into the picture in one step. */
const READY_AT_ONCE = 8;
const RUN_CELLS = 2;

export class StreamLod {
  readonly counters = { choices: 0, swaps: 0, levelChanges: 0, lost: 0, unbalanced: 0 };
  /** Milliseconds from a choice to its swap. */
  readonly swapMs = new SampleRing();
  private rings: LevelRings;
  private current: DrawnLevels;
  /** The last choice (its splits are the next one's hysteresis). */
  private chosen: DrawnLevels | null = null;
  private building: DrawnLevels | null = null;
  private dirty = true;
  /** How many chunks and nodes became ready since the last choice, and when that was made. */
  private readied = 0;
  private chosenAt = -Infinity;
  private extra: readonly Focus[] = [];
  /** Whether level 0 is drawn round each view (false: held back at its speed, the choice made without its ring there; none for a view: drawn). */
  private detail: readonly boolean[] = [];
  /** Only the level-0 ring drawn ({@link setNearOnly}). */
  private nearOnly = false;
  private used: readonly Focus[] = [];
  /** How many of them are the stream's views (the first ones). */
  private usedViews = 0;

  constructor(
    private readonly host: LodHost,
    rings: LevelRings,
  ) {
    this.rings = this.checked(rings);
    this.current = new DrawnLevels(host.grid, host.maxLevel);
  }

  /** What is drawn now (a selection: the seams' while no swap is being built). */
  get drawn(): DrawnLevels {
    return this.current;
  }

  /** The rings in use. */
  get levelRings(): LevelRings {
    return this.rings;
  }

  /** A swap is being built. */
  get swapping(): boolean {
    return this.building !== null;
  }

  /** New rings: the levels are chosen again (the change is one swap). */
  setRings(rings: LevelRings): void {
    this.rings = this.checked(rings);
    this.dirty = true;
  }

  /** Focus points besides the stream's views (the collision ring's: characters), each drawn at level 0 round it like a view. */
  setFoci(foci: readonly Focus[]): void {
    this.extra = foci.map((f) => ({ x: f.x, y: f.y, z: f.z }));
  }

  /** The focus points besides the stream's views ({@link setFoci}). */
  get extraFoci(): readonly Focus[] {
    return this.extra;
  }

  /**
   * Draws level 0 round each view, in their order (true, the default), or holds it back there (false: the levels are
   * chosen with no level-0 ring round it, nor round any of {@link setFoci}'s points); the change is one swap.
   */
  setDetail(...on: readonly boolean[]): void {
    if (on.length === this.detail.length && on.every((v, i) => v === this.detail[i])) return;
    this.detail = on;
    this.dirty = true;
  }

  /**
   * Draws only the level-0 ring (true: fine far bricks draw past it, so no level 1 or 2 is chosen there and nothing
   * stands in for them: level 0 covers what it covers with every ring) or every ring (false, the default); one swap.
   */
  setNearOnly(on: boolean): void {
    if (on === this.nearOnly) return;
    this.nearOnly = on;
    this.dirty = true;
  }

  /** Whether a chunk column lies within the level-0 draw ring (including hysteresis and seam margin) of a point. */
  level0Round(f: Focus, cx: number, cz: number): boolean {
    const edge = this.host.grid.edge;
    const lim = this.rings.radii[0]! + this.rings.hysteresis + edge;
    const size = edge << 1;
    const x0 = (cx >> 1) * size;
    const x1 = x0 + size;
    const z0 = (cz >> 1) * size;
    const z1 = z0 + size;
    const dx = f.x < x0 ? x0 - f.x : f.x > x1 ? f.x - x1 : 0;
    const dz = f.z < z0 ? z0 - f.z : f.z > z1 ? f.z - z1 : 0;
    return dx * dx + dz * dz < lim * lim;
  }

  /** Whether a chunk lies within {@link level0Round} of any view or focus. */
  inLevel0Reach(cx: number, cy: number, cz: number): boolean {
    for (const v of this.host.views()) if (this.level0Round(v.at, cx, cz)) return true;
    for (const f of this.extra) if (this.level0Round(f, cx, cz)) return true;
    return false;
  }

  /**
   * Whether a chunk lies where level 0 may be drawn: near only, under a level-1 node within level 0's ring, its
   * hysteresis and one chunk more of any focus (a node at the edge is ready before the ring reaches it); with every
   * ring drawn, anywhere (level 1 is downsampled from the chunks and a chunk stands in wherever a node is not ready).
   */
  inDetailReach(cx: number, cy: number, cz: number): boolean {
    return !this.nearOnly || this.inLevel0Reach(cx, cy, cz);
  }

  /** Whether every chunk within `radius` (cells) of a point lies where level 0 may be drawn ({@link inDetailReach}). */
  detailReachHolds(at: Focus, radius: number): boolean {
    if (!this.nearOnly) return true;
    const spare = this.rings.radii[0]! + this.rings.hysteresis + this.host.grid.edge - radius;
    const holds = (p: Focus): boolean => Math.hypot(p.x - at.x, p.z - at.z) <= spare;
    return spare >= 0 && (this.host.views().some((v) => holds(v.at)) || this.extra.some(holds));
  }

  /**
   * Cells round a view whose chunks the level-0 ring needs read (a chunk's centre within it): a chunk is
   * drawn at level 0 under a level-1 node within the ring, its hysteresis and a chunk ({@link inDetailReach}); a chunk
   * of that node lies at most 1.5 chunks √2 past the node's nearest point, and a chunk's derive reads its neighbours,
   * one chunk (√2 across a corner) more: 4.5 chunks in all. The collision ring lies inside the level-0 ring
   * (world-streamer.ts `worldLevelRings`).
   */
  detailReadReach(): number {
    return detailReadReachCells(this.rings.radii[0]!, this.rings.hysteresis, this.host.grid.edge);
  }

  /** Whether level 0 is drawn round the view nearest a place ({@link setDetail}). */
  detailRound(at: Focus): boolean {
    let best = Infinity;
    let drawn = true;
    this.host.views().forEach((v, i) => {
      const d2 = (v.at.x - at.x) ** 2 + (v.at.y - at.y) ** 2 + (v.at.z - at.z) ** 2;
      if (d2 >= best) return;
      best = d2;
      drawn = this.detail[i] !== false;
    });
    return drawn;
  }

  /** Something a choice reads changed (a node or chunk became ready): the levels are chosen again within {@link CHOICE_REST_MS}, sooner with several of them. */
  changed(): void {
    this.readied += 1;
  }

  /** A node can no longer be drawn: it leaves now, if drawn. */
  lost(level: number, nx: number, ny: number, nz: number): void {
    this.dirty = true;
    const n = { level, nx, ny, nz };
    if (!this.current.drawn(level, nx, ny, nz) || !this.current.remove(n)) return;
    this.counters.lost++;
    if (level === 0) this.host.seams.nodeChanged(0, nx, ny, nz);
    else this.host.seams.nodeLost(level, nx, ny, nz);
    this.host.emit({ type: 'levels', reason: 'lost', added: [], removed: [n] });
  }

  /** Whether a choice is to be made or a swap is being built (for the streamer's idle check). */
  pending(out = true): boolean {
    return (out && this.building !== null) || this.dirty || this.readied > 0 || this.moved(REFOCUS_CELLS);
  }

  /** Chooses the levels when something changed, and starts the swap to the choice when it differs from what is drawn. */
  update(): void {
    if (this.building !== null) return;
    const now = performance.now();
    if (!this.dirty && this.readied < READY_AT_ONCE && !this.moved(RUN_CELLS, true) && (now - this.chosenAt < CHOICE_REST_MS || !this.pending())) return;
    this.dirty = false;
    this.readied = 0;
    this.chosenAt = now;
    const foci = this.foci();
    this.used = foci;
    this.usedViews = this.host.views().length;
    const host = this.host;
    // Near only, no coarser node is drawn and nothing stands in for one: level 0 is drawn over every level-1 node its
    // ring splits, exactly where it is drawn with every ring (a stand-in would reach a level-1 node farther). Held back
    // at speed, what is derived next to the focus still stands in, as with every ring.
    const nearOnly = this.nearOnly;
    const { drawn, stats } = chooseLevels({ grid: host.grid, maxLevel: host.maxLevel, rings: this.rings, foci, roots: this.roots(), ready: (l, x, y, z) => (nearOnly && l > 0 ? false : host.ready(l, x, y, z)), previous: this.chosen, standIns: !nearOnly || !this.detail, extent: host.extent ?? null });
    this.counters.choices++;
    this.counters.unbalanced = stats.unbalanced;
    this.chosen = drawn;
    if (drawn.size === this.current.size && drawn.minus(this.current).length === 0) return;
    this.building = drawn;
    const t0 = performance.now();
    host.seams.setSelection(drawn, () => this.swap(drawn, t0));
  }

  private swap(next: DrawnLevels, t0: number): void {
    this.building = null;
    const host = this.host;
    // A node that left while the swap was built is not drawn; the seams facing it follow.
    let dropped = false;
    for (const n of [...next.nodes()]) {
      if (host.ready(n.level, n.nx, n.ny, n.nz)) continue;
      next.remove(n);
      host.seams.nodeChanged(n.level, n.nx, n.ny, n.nz);
      dropped = true;
    }
    if (dropped) this.dirty = true;
    const added = next.minus(this.current);
    const removed = this.current.minus(next);
    this.current = next;
    if (added.length === 0 && removed.length === 0) return;
    this.counters.swaps++;
    if (removed.some((r) => added.some((a) => a.level !== r.level && overlaps(a, r)))) this.counters.levelChanges++;
    this.swapMs.add(performance.now() - t0);
    host.emit({ type: 'levels', reason: 'swap', added, removed, foci: this.used });
  }

  private checked(rings: LevelRings): LevelRings {
    checkLevelRings(rings);
    if (rings.radii.length < this.host.maxLevel) throw new RangeError(`${rings.radii.length} level radii for ${this.host.maxLevel} levels`);
    return { radii: [...rings.radii], hysteresis: rings.hysteresis };
  }

  private foci(): LevelFocus[] {
    const held = this.detail.includes(false);
    return [...this.host.views().map(({ at }, i) => ({ x: at.x, y: at.y, z: at.z, held: this.detail[i] === false })), ...(held ? this.extra.map((f) => ({ ...f, held })) : this.extra)];
  }

  /** Whether a focus (`viewsOnly`: a view) moved `cells` or more since the last choice, or any came or went. */
  private moved(cells: number, viewsOnly = false): boolean {
    const views = this.host.views();
    if (views.length !== this.usedViews || (!viewsOnly && views.length + this.extra.length !== this.used.length)) return true;
    for (let i = 0; i < views.length; i++) if (went(views[i]!.at, this.used[i]!, cells)) return true;
    if (!viewsOnly) for (let i = 0; i < this.extra.length; i++) if (went(this.extra[i]!, this.used[views.length + i]!, cells)) return true;
    return false;
  }

  /**
   * The top level's nodes over the unload bounds round each view (they hold every chunk resident for a view), and over
   * the streamer's extent where it has one: a small grid's choice covers its own few nodes, not the ring's.
   */
  private *roots(): IterableIterator<LevelNode> {
    const level = this.host.maxLevel;
    const size = this.host.grid.edge * 2 ** level;
    const e = this.host.extent ?? null;
    const span = (v: number, d: number, a: number): readonly [number, number] => [Math.max(Math.floor((v - d) / size), e === null ? -Infinity : e.min[a]! >> level), Math.min(Math.floor((v + d) / size), e === null ? Infinity : e.max[a]! >> level)];
    const boxes = this.host.views().map(({ at, ring }) => [span(at.x, ring.unloadRadius, 0), span(at.y, ring.unloadHeight, 1), span(at.z, ring.unloadRadius, 2)] as const);
    const holds = (b: (typeof boxes)[number], nx: number, ny: number, nz: number): boolean => nx >= b[0][0] && nx <= b[0][1] && ny >= b[1][0] && ny <= b[1][1] && nz >= b[2][0] && nz <= b[2][1];
    for (let i = 0; i < boxes.length; i++) {
      const [x, y, z] = boxes[i]!;
      const before = boxes.slice(0, i);
      for (let nx = x[0]; nx <= x[1]; nx++) for (let nz = z[0]; nz <= z[1]; nz++) for (let ny = y[0]; ny <= y[1]; ny++) {
        if (!before.some((b) => holds(b, nx, ny, nz))) yield { level, nx, ny, nz };
      }
    }
  }
}

/** Whether a point lies `cells` or more from where it was along an axis. */
const went = (f: Focus, was: Focus, cells: number): boolean => Math.abs(f.x - was.x) >= cells || Math.abs(f.y - was.y) >= cells || Math.abs(f.z - was.z) >= cells;

/** Whether two nodes (any levels) share space. */
function overlaps(a: LevelNode, b: LevelNode): boolean {
  const lo = a.level >= b.level ? a : b;
  const hi = lo === a ? b : a;
  const s = lo.level - hi.level;
  return hi.nx >> s === lo.nx && hi.ny >> s === lo.ny && hi.nz >> s === lo.nz;
}
