/**
 * A structure grid of a voxel world while the world is open: its own
 * streamer (its cells read from its own region files, derived and meshed in
 * the world's pool, under the world's job ids), where it stands (a
 * {@link GridFrame}: a place and a yaw), and its static bodies in the
 * physics port.
 *
 * Everything the grid streams and derives is in its own frame: the foci the
 * world's host is given (world metres) are moved into the grid's frame
 * before they reach the streamer, its collision ring and its level choice,
 * so distances, rings and reads are the grid's own while what it holds stays
 * the cells as its files hold them. Its streamer reads only round the chunks
 * the grid holds (their box from its files' tables, a margin of air round
 * them), not the whole load ring of an empty frame.
 *
 * A town holds many such grids, so a grid costs nothing while it has nothing to do: a step moves its streamer only
 * when the focus has moved past what its last plan holds (the least gap from its chunks and the nodes over them to a
 * ring they are compared with: `VoxelStreamer.quietReach`; a share of its gap to the grid where that cannot be said),
 * something landed or changed in it since its last update
 * (the streamer's `counters.activity`), or that update left work (`idle(true)`); a grid whose box (its chunks and their margin) lies
 * past the load ring's unload bounds is not stepped at all once it has let go of what it held; the collision foci it
 * is given are only those whose keep bounds reach its box. What it holds counts against its world's one budget (the
 * world's host sets each grid's share every step).
 *
 * Collision is one thing to a game, whatever part of the grid is met, and a
 * body a derive section in the port (voxel-bodies.ts), each at the grid's
 * position and turned by its yaw: a hole in a wall makes that piece of the
 * wall again, not the house. The collision ring keeps them chunk by chunk
 * and they change with the chunks' draws. A body standing in the grid's
 * chunk columns waits for the grid's collision there as for its world's
 * ({@link collisionReadyAt}).
 *
 * Light, sun heights and rooms: the grid is stamped into its world grid
 * (structure-stamp.ts) from its resident cells where it stands, read again
 * whenever a chunk of its own arrives or leaves ({@link stamp}).
 *
 * Paths: the grid keeps a walk graph of its own, in its own frame, from its
 * own derived navigation (exact floors, stairs and doors), made as its
 * chunks arrive, change and leave; its world links it to the world's graph
 * (walk-graph-links.ts).
 *
 * `ctx.voxels`: reads, rays, changes and saves reach the grid a point lies
 * in (voxel-grid-access.ts): the world's host reads and changes its cells
 * through its streamer (its overlay, saved with the world's).
 *
 * Not done in a structure grid (the world grid's alone): its own open
 * regions, the props' lighting channel, the coarse floor and the far field.
 */
import type { ResolvedVoxelWorld } from '@thirdlight/project-model';
import {
  applyWorldRings,
  chunkKey,
  collisionLeadPoints,
  CollisionRing,
  collisionRingBounds,
  DERIVED_PART,
  GRID_EXTENT_MARGIN_CHUNKS,
  GridFrame,
  gridWalkOf,
  grownChunkBox,
  streamerWalkSource,
  structureLitStamp,
  VOXEL_SIZE_M,
  WalkGraph,
  worldStreamer,
  type ChunkBox,
  type ChunkGrid,
  type ChunkSource,
  type CollisionRingBounds,
  type CollisionRingFeed,
  type DirtyTracker,
  type Focus,
  type GridPlacement,
  type PlacedGrid,
  type GridWalk,
  type KeptRound,
  type LitStamp,
  type PieceTable,
  type SectionCollision,
  type StreamEvent,
  type StructureStampRule,
  type VoxelStreamer,
  type WorkerPool,
} from '@thirdlight/voxel';
import { residentBytes } from '@thirdlight/shared';

import type { PhysicsPort3D } from './ports';
import { bodiesFollow, gridBodyId, SectionBodies, type VoxelBodyStats } from './voxel-bodies';
import type { VoxelFoci } from './voxel-world-host';

/** A structure grid as the host opens it with its world: where it stands (with its structure's box), its chunk source and the chunks it holds. */
export interface VoxelGridConnection {
  readonly place: PlacedGrid;
  readonly source: ChunkSource;
  /** The chunks its files hold (null: none; the grid streams nothing). */
  readonly extent: ChunkBox | null;
}

/**
 * What a chunk's bodies are made of: its collision-only result while that is of the chunk as it is now
 * (stream-collision.ts: the same surfaces its full sections have), else its full sections once all have results, else
 * the collision-only result it has, else the full sections it has.
 */
export function streamerCollisionFeed(streamer: VoxelStreamer): CollisionRingFeed<SectionCollision> {
  return {
    isResident: (cx, cy, cz) => streamer.isResident(cx, cy, cz),
    setPart: (cx, cy, cz, part, bytes) => streamer.setPart(cx, cy, cz, part, bytes),
    collisionOf: (cx, cy, cz) => {
      const alone = streamer.collision?.source(cx, cy, cz) ?? null;
      if (alone !== null && (streamer.collision!.fresh(cx, cy, cz) || !streamer.chunkReady(cx, cy, cz))) return alone;
      return streamer.sectionResults(cx, cy, cz);
    },
  };
}

/** The grids' stats summed for the diagnostics (bytes a grid: the least and the most). */
export function gridStats(list: readonly ReturnType<VoxelGridHost['stats']>[]): { count: number; resident: number; reading: number; decoding: number; deriving: number; bytes: number; bodies: number; shapes: number; bodyBuilds: number; bodyBuildMs: number; updates: number; skipped: number; waits: Record<string, number>; bytesPerGrid: { min: number; max: number }; nearest: ReturnType<VoxelGridHost['stats']> | null } {
  const sum = (f: (g: ReturnType<VoxelGridHost['stats']>) => number): number => list.reduce((n, g) => n + f(g), 0);
  return {
    count: list.length,
    resident: sum((g) => g.resident),
    reading: sum((g) => g.reading),
    decoding: sum((g) => g.decoding),
    deriving: sum((g) => g.deriving),
    bytes: sum((g) => g.bytes),
    bodies: sum((g) => g.body?.bodies ?? 0),
    shapes: sum((g) => g.body?.shapes ?? 0),
    bodyBuilds: sum((g) => g.body?.builds ?? 0),
    bodyBuildMs: Math.round(sum((g) => g.body?.buildMs ?? 0) * 100) / 100,
    updates: sum((g) => g.updates),
    skipped: sum((g) => g.skipped),
    waits: list.reduce<Record<string, number>>((o, g) => ({ ...o, [g.waits]: (o[g.waits] ?? 0) + 1 }), {}),
    bytesPerGrid: { min: Math.min(...list.map((g) => g.bytes)), max: Math.max(...list.map((g) => g.bytes)) },
    // The grid nearest the stream focus, as its streamer sees it (diagnostics: its frame, level choice, held detail).
    nearest: [...list].sort((a, b) => Math.hypot(...a.focusM) - Math.hypot(...b.focusM))[0] ?? null,
  };
}

/** What stays loaded round those of `bodies` that `keep` names, however far the camera is: what they touch, with the chunks that is built from. */
export function keptRound(bodies: readonly Focus[], keep: readonly boolean[] | undefined, b: CollisionRingBounds, edge: number): KeptRound | undefined {
  return keep?.includes(true) === true ? { points: bodies.filter((_, i) => keep[i] === true), radius: b.keepRadius + 2 * edge, height: b.keepHeight + 2 * edge } : undefined;
}

const toCells = (p: readonly number[]): Focus => ({ x: p[0]! / VOXEL_SIZE_M, y: p[1]! / VOXEL_SIZE_M, z: p[2]! / VOXEL_SIZE_M });

/**
 * How far a view moves, as a share of its gap to a grid's box, before that grid's streamer is told: a cell
 * at least, and at most half its level rings' hysteresis, inside which a choice made from the focus a little back is
 * one the hysteresis could have made anyway. A grid 100 m off then plans every 4 m of travel, not every 0.5 m.
 */
const GRID_REFOCUS_SHARE = 1 / 8;

/** A view as a grid sees it. */
interface GridView {
  /** Its name (`GameView.id`). */
  readonly view: string;
  /** Where it is in the world, and in the grid's frame (metres; cells). */
  readonly world: readonly [number, number, number];
  readonly at: readonly [number, number, number];
  readonly cells: Focus;
  /** Its gaps to the grid's box, across and up (metres; 0 inside). */
  readonly gaps: readonly [number, number];
  /** How far past the grid's reach it is (metres; below 0: some of the grid's chunks could be inside the unload bounds round it). */
  readonly out: number;
}

/** Where a view was when a grid last looked (world metres), and how far (metres) it may move before the grid looks again. */
interface GridSkip {
  readonly view: string;
  readonly at: readonly [number, number, number];
  readonly m: number;
}

export class VoxelGridHost {
  readonly frame: GridFrame;
  readonly streamer: VoxelStreamer;
  /** Its walk graph, in its own frame (cells of its own grid). */
  readonly walk: WalkGraph;
  private readonly ring: CollisionRing<SectionCollision> | null = null;
  private readonly bodies: SectionBodies | null = null;
  private readonly unresident: () => void;
  private disposed = false;
  /** The view nearest the grid as last moved into its frame (metres). */
  private focusM: readonly [number, number, number] = [0, 0, 0];
  /** The chunks the grid's files hold (null: none). */
  readonly extent: ChunkBox | null;
  /** The box of its cells that are not open (its own cells: low corner and size), as last read for its stamp (null: none read). */
  solidCells: { readonly lo: readonly [number, number, number]; readonly size: readonly [number, number, number] } | null = null;
  /** The walk through its cells in its own frame (made when a ray first asks). */
  private walkCache: GridWalk | null = null;
  /** The box its streamer reads (the extent and its margin), metres in its frame. */
  private readonly box: { readonly min: readonly number[]; readonly max: readonly number[] } | null;
  /** The views and collision foci (cells) its streamer was last updated with, and its activity then. */
  private steppedViews: readonly GridView[] = [];
  private steppedFoci: readonly Focus[] = [];
  private steppedActivity = -1;
  /** What each view may do before the grid looks again (in their order; none: it looks at the next step). */
  private skips: readonly GridSkip[] = [];
  /** The collision ring's bounds for the settings last stepped with (made again when they change). */
  private boundsOf: ResolvedVoxelWorld | null = null;
  private bounds: ReturnType<typeof collisionRingBounds> | null = null;
  /** The box's bounding sphere in the world (metres). */
  private readonly sphere: { readonly x: number; readonly y: number; readonly z: number; readonly r: number } | null;
  /** Its last update left nothing to do (`VoxelStreamer.idle(true)`); and whether the box was in reach then. */
  private quiet = false;
  private inReach = false;
  /** How far (cells) each view may move from where the grid last planned before that plan could change (0 or none: unknown). */
  private planHolds: readonly number[] = [];
  /** Updates run and steps that skipped one (diagnostics). */
  updates = 0;
  skipped = 0;
  /** A chunk of its own arrived or left since its stamp was read ({@link stamp}). */
  stampDirty = true;
  /**
   * Chunks whose ground has been whole since they loaded (every section's result in, or its collision-only result):
   * kept until the chunk leaves, since a section that waited for nothing can later read as waiting again (a chunk it
   * reaches comes into the plan, not yet read) while the body made of its ground stands as it was.
   */
  private readonly grounded = new Set<number>();

  constructor(
    world: string,
    grid: ChunkGrid,
    g: VoxelGridConnection,
    settings: ResolvedVoxelWorld,
    shared: { readonly pool: WorkerPool; readonly tracker: DirtyTracker; readonly pieces?: PieceTable | null; readonly budgetBytes?: number },
    physics: PhysicsPort3D | undefined,
  ) {
    this.frame = new GridFrame(g.place);
    this.extent = g.extent;
    const m = grid.edge * VOXEL_SIZE_M;
    const read = g.extent === null ? null : grownChunkBox(g.extent, GRID_EXTENT_MARGIN_CHUNKS);
    this.box = read === null ? null : { min: read.min.map((v) => v * m), max: read.max.map((v) => (v + 1) * m) };
    const b = this.box;
    if (b === null) this.sphere = null;
    else {
      const c = this.frame.toWorld((b.min[0]! + b.max[0]!) / 2, (b.min[1]! + b.max[1]!) / 2, (b.min[2]! + b.max[2]!) / 2);
      this.sphere = { x: c[0], y: c[1], z: c[2], r: Math.hypot(b.max[0]! - b.min[0]!, b.max[1]! - b.min[1]!, b.max[2]! - b.min[2]!) / 2 };
    }
    // No far cache and no fine bricks: a structure grid's far field is not built yet (its world's far cache holds the world grid alone).
    this.streamer = worldStreamer({ grid, source: g.source, pool: shared.pool, gridId: g.place.gridId, tracker: shared.tracker, extent: read, ...(shared.budgetBytes !== undefined ? { budgetBytes: shared.budgetBytes } : {}), ...(shared.pieces !== undefined ? { pieces: shared.pieces } : {}), fineBricks: false }, settings);
    const streamer = this.streamer;
    this.unresident = residentBytes.register('voxelStream', () => streamer.held.total);
    if (physics !== undefined && typeof physics.addStaticColliders === 'function' && typeof physics.removeStaticColliders === 'function') {
      this.bodies = SectionBodies.ofStructure(physics, grid, this.frame, gridBodyId(world, g.place.gridId));
      this.ring = new CollisionRing({ grid, bodies: this.bodies, feed: streamerCollisionFeed(streamer), bounds: this.collisionBounds(settings) });
    }
    if (streamer.collision !== null) streamer.collision.bounds = this.collisionBounds(settings);
    this.walk = new WalkGraph(streamer, VOXEL_SIZE_M);
    streamer.on((e) => this.onStream(e));
  }

  private collisionBounds(s: ResolvedVoxelWorld): ReturnType<typeof collisionRingBounds> {
    const cells = (m: number): number => m / VOXEL_SIZE_M;
    return collisionRingBounds({ radius: Math.min(cells(s.collision.radius), cells(s.ring.loadRadius)), height: Math.min(cells(s.collision.height), cells(s.ring.loadHeight)) });
  }

  private onStream(e: StreamEvent): void {
    if (this.disposed) return;
    if ((e.type === 'loaded' || e.type === 'unloaded') && this.holds(e.cx, e.cy, e.cz)) this.stampDirty = true;
    if (e.type === 'loaded') this.ring?.loaded(e.cx, e.cy, e.cz);
    else if (e.type === 'unloaded') {
      this.grounded.delete(chunkKey(this.streamer.grid, e.cx, e.cy, e.cz));
      this.ring?.unloaded(e.cx, e.cy, e.cz);
      this.walk.touch(e.cx, e.cy, e.cz);
    } else if (e.type === 'collision') this.ring?.changed(e.cx, e.cy, e.cz);
    else if (e.type === 'chunk') {
      if ((e.changed & DERIVED_PART.collision) !== 0) this.ring?.changed(e.cx, e.cy, e.cz);
      if ((e.changed & DERIVED_PART.nav) !== 0) this.walk.touch(e.cx, e.cy, e.cz);
    }
    if (bodiesFollow(e)) this.ring?.flush();
  }

  private holds(cx: number, cy: number, cz: number): boolean {
    const e = this.extent;
    return e !== null && cx >= e.min[0] && cx <= e.max[0] && cy >= e.min[1] && cy <= e.max[1] && cz >= e.min[2] && cz <= e.max[2];
  }

  /**
   * The grid's stamp into its world grid by `rule` from its resident cells now (null: none resident), as the world's
   * prop channel places it (structure-stamp.ts `structureLitStamp`; `timed` hears each sampling step's µs). Clears
   * {@link stampDirty}.
   */
  stamp(rule: StructureStampRule, cellM: number, timed?: (us: number) => void): LitStamp | null {
    this.stampDirty = false;
    const made = this.extent === null ? null : structureLitStamp(this.streamer, this.extent, this.frame, rule, cellM, timed);
    this.solidCells = made === null ? null : made.cells;
    return made?.stamp ?? null;
  }

  /** The grid as a ray walks it: its frame, its cells (its own derived occupancy), the box of the chunks it holds (null: none). */
  walkView(): GridWalk | null {
    if (this.extent === null) return null;
    return (this.walkCache ??= gridWalkOf(this.frame, streamerWalkSource(this.streamer, null), this.extent, this.streamer.grid.edge, VOXEL_SIZE_M));
  }

  /** New distances (a quality level or a script's rings): as the world grid's. */
  setRings(settings: ResolvedVoxelWorld): void {
    if (this.disposed) return;
    this.quiet = false;
    this.skips = [];
    this.planHolds = [];
    applyWorldRings(this.streamer, settings);
    const b = this.collisionBounds(settings);
    this.ring?.setBounds(b);
    if (this.streamer.collision !== null) this.streamer.collision.bounds = b;
  }

  /**
   * Whether the grid's collision under a world point (metres; `y`: a body's height, when known) is in place for a
   * body there: true where the grid's files hold nothing in the point's chunk column (or, at a height, nothing within
   * its collision ring's height of it) and without a physics port; else each of its chunks in that column within the
   * ring's add bounds is in the ring and has had its whole ground since it loaded ({@link grounded}). So a body spawned
   * in a house waits for the house's floor, not only for the world's ground under it.
   */
  collisionReadyAt(x: number, z: number, y?: number): boolean {
    const ring = this.ring;
    const e = this.extent;
    if (this.disposed || ring === null || e === null) return true;
    const s = this.streamer;
    const sh = s.grid.shift;
    const p = this.frame.toGrid(x, y ?? 0, z);
    const cx = Math.floor(p[0] / VOXEL_SIZE_M) >> sh;
    const cz = Math.floor(p[2] / VOXEL_SIZE_M) >> sh;
    if (cx < e.min[0] || cx > e.max[0] || cz < e.min[2] || cz > e.max[2]) return true;
    if (y !== undefined) {
      const m = s.grid.edge * VOXEL_SIZE_M;
      const h = ring.bounds.height * VOXEL_SIZE_M;
      if (p[1] <= e.min[1] * m - h || p[1] >= (e.max[1] + 1) * m + h) return true;
    }
    const ready = (x0: number, y0: number, z0: number): boolean => {
      const key = chunkKey(s.grid, x0, y0, z0);
      if (this.grounded.has(key)) return true;
      if (!s.chunkReady(x0, y0, z0) && s.collision?.source(x0, y0, z0) == null) return false;
      this.grounded.add(key);
      return true;
    };
    return ring.columnSettled(cx, cz, ready, (_x, y0) => y0 >= e.min[1] && y0 <= e.max[1]);
  }

  /** Horizontal and vertical gaps (metres) from a grid point to its box (0 inside). */
  private gaps(p: readonly number[]): [number, number] {
    const b = this.box!;
    const gap = (a: number): number => Math.max(0, b.min[a]! - p[a]!, p[a]! - b.max[a]!);
    return [Math.hypot(gap(0), gap(2)), gap(1)];
  }

  /** A view in the grid's frame; `slack`: one chunk's diagonal (metres). */
  private viewOf(view: string, world: readonly [number, number, number], slack: number): GridView {
    const at = this.frame.toGrid(world[0], world[1], world[2]);
    const gaps = this.gaps(at);
    const { unloadRadius, unloadHeight } = this.streamer.ring;
    return { view, world, at, cells: toCells(at), gaps, out: Math.max(gaps[0] - (unloadRadius * VOXEL_SIZE_M + slack), gaps[1] - (unloadHeight * VOXEL_SIZE_M + slack)) };
  }

  /**
   * A step: the world's views and foci (world metres) moved into the grid's frame, streaming and its bodies planned
   * there, when there is anything to do (see the file's note). Else nothing but a distance test: while its streamer is
   * quiet and nothing landed, each view may move its own way ({@link skips}) before the grid looks again, and a body is
   * looked at only once it comes within the grid's sphere and its collision's keep bounds.
   */
  step({ stream, views: names, collide, collideVelocity: velocity, collideKeep }: VoxelFoci, settings: ResolvedVoxelWorld): void {
    if (this.disposed || this.box === null) return;
    const s = this.streamer;
    const nameOf = (i: number): string => names?.[i] ?? `${i}`;
    if (this.boundsOf !== settings) {
      this.boundsOf = settings;
      this.bounds = this.collisionBounds(settings);
    }
    const cb = this.bounds!;
    const slack = s.grid.edge * VOXEL_SIZE_M * Math.SQRT2;
    if (this.quiet && s.counters.activity === this.steppedActivity && this.skips.length === stream.length && this.steppedFoci.length === 0) {
      const c = this.sphere!;
      const touch = (c.r + Math.max(cb.keepRadius, cb.keepHeight) * VOXEL_SIZE_M + slack) ** 2;
      const held = this.skips.every(({ view, at, m }, i) => view === nameOf(i) && (stream[i]![0] - at[0]) ** 2 + (stream[i]![1] - at[1]) ** 2 + (stream[i]![2] - at[2]) ** 2 < m * m);
      if (held && collide.every((p) => (p[0]! - c.x) ** 2 + (p[1]! - c.y) ** 2 + (p[2]! - c.z) ** 2 >= touch)) {
        this.skipped++;
        return;
      }
    }
    const views = stream.map((p, i) => this.viewOf(nameOf(i), p, slack));
    this.focusM = views.reduce((a, b) => (Math.hypot(...b.gaps) < Math.hypot(...a.gaps) ? b : a)).at;
    // In reach while any chunk it reads could be inside the unload bounds of a view.
    const inReach = views.some((w) => w.out < 0);
    // How far past the bounds a body's collision could reach its box from (the keep bounds, metres); a view's own ground likewise.
    const past = ([across, up]: readonly [number, number]): number => Math.max(across - (cb.keepRadius * VOXEL_SIZE_M + slack), up - (cb.keepHeight * VOXEL_SIZE_M + slack));
    const nearIndex: number[] = [];
    const bodies: Focus[] = [];
    collide.forEach((p, i) => {
      const q = this.frame.toGrid(p[0]!, p[1]!, p[2]!);
      if (past(this.gaps(q)) >= 0) return;
      nearIndex.push(i);
      bodies.push(toCells(q));
    });
    if (this.quiet && !inReach && !this.inReach && bodies.length === 0 && this.steppedFoci.length === 0) {
      // Out of reach and holding nothing: looked at again once a view may have come within reach.
      this.skips = views.map((w) => ({ view: w.view, at: w.world, m: Math.max(VOXEL_SIZE_M, w.out) }));
      this.skipped++;
      return;
    }
    const within = (a: Focus, b: Focus, d: number): boolean => Math.abs(a.x - b.x) < d && Math.abs(a.y - b.y) < d && Math.abs(a.z - b.z) < d;
    // Bodies are told every cell they move (what they touch); a view by its share of the gap, or as far as its last
    // plan holds, whichever is more.
    const most = (s.mips?.lod.levelRings.hysteresis ?? 2) / 2;
    const refocus = views.map((w, i) => Math.max(this.planHolds[i] ?? 0, Math.min(most, Math.max(1, (Math.hypot(...w.gaps) / VOXEL_SIZE_M) * GRID_REFOCUS_SHARE))));
    const last = this.steppedViews;
    const viewsStill = last.length === views.length && views.every(({ view, cells: a }, i) => view === last[i]!.view && Math.hypot(a.x - last[i]!.cells.x, a.y - last[i]!.cells.y, a.z - last[i]!.cells.z) < refocus[i]!);
    const still = viewsStill && bodies.length === this.steppedFoci.length && bodies.every((b, i) => within(b, this.steppedFoci[i]!, 1));
    if (this.quiet && still && s.counters.activity === this.steppedActivity && inReach === this.inReach) {
      // Measured from where it was last told.
      this.skips = last.map((w, i) => ({ view: w.view, at: w.world, m: refocus[i]! * VOXEL_SIZE_M }));
      this.skipped++;
      return;
    }
    s.setViews(views.map((w) => ({ ...w.cells, view: w.view })), keptRound(bodies, collideKeep === undefined ? undefined : nearIndex.map((i) => collideKeep[i] === true), cb, s.grid.edge));
    s.mips?.lod.setFoci(bodies);
    const ahead = bodies.flatMap((b, k) => {
      const vel = velocity?.[nearIndex[k]!];
      return vel === undefined ? [] : collisionLeadPoints(b, toCells(this.frame.directionToGrid(vel[0]!, vel[1]!, vel[2]!)), cb.radius);
    });
    const grounded = views.map((w, i) => !s.detail.fastAt(i) && past(w.gaps) < 0);
    const foci = [...views.flatMap((w, i) => (grounded[i]! ? [w.cells] : [])), ...bodies, ...ahead];
    s.collision?.setFoci(foci);
    s.update();
    if (this.ring !== null) {
      this.ring.setFoci(foci);
      this.ring.update();
    }
    this.updates++;
    this.steppedViews = views;
    this.steppedFoci = bodies;
    this.inReach = inReach;
    this.quiet = s.idle(true);
    this.steppedActivity = s.counters.activity;
    // With no body near and the views' own ground not asked for, the plan holds until a view crosses a ring the grid's
    // chunks are compared with (its streamer's reach), comes within the bodies' keep bounds, or crosses the reach test
    // above: a house well inside a ring is not planned again as the camera moves about.
    const alone = this.quiet && bodies.length === 0 && this.extent !== null;
    this.planHolds = views.map((w, i) => Math.min(alone ? s.quietReach(this.extent!, grounded[i]! ? cb : undefined, i) : 0, Math.min(Math.abs(past(w.gaps)), Math.abs(w.out)) / VOXEL_SIZE_M));
    this.skips = views.map((w, i) => ({ view: w.view, at: w.world, m: Math.max(refocus[i]!, this.planHolds[i]!) * VOXEL_SIZE_M }));
  }

  /** The grid's share of its world's budget from now on (bytes; its streamer evicts down to it at its next update). */
  setBudget(bytes: number): void {
    this.streamer.budgetBytes = Math.max(1, bytes);
  }

  /** A new run: the game's changes dropped (the grid reads as its files again; its stamp is read again). */
  reset(): void {
    this.streamer.clearOverlay();
    this.stampDirty = true;
    this.quiet = false;
    this.planHolds = [];
    this.skips = [];
  }

  /** The world unloads: the bodies out of the port (the pool is the world's, closed with it). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.bodies?.clear();
    this.walk.clear();
    this.unresident();
  }

  /** What keeps its streamer from being quiet now (diagnostics): `none`, or the first of reads, derives, levels, collision, time, wanted. */
  private waits(m: ReturnType<VoxelStreamer['metrics']>): string {
    const s = this.streamer;
    if (s.idle(true)) return 'none';
    if (m.reading + m.decoding > 0) return 'reads';
    if (m.deriving > 0) return 'derives';
    if (s.mips?.pending() === true) return s.mips.lod.pending() ? 'levels: choice' : 'levels: nodes';
    if (s.collision?.pending() === true) return 'collision';
    return s.idle() ? 'time' : 'wanted';
  }

  /** What the grid holds (diagnostics): its id, resident chunks and bytes, its bodies. */
  stats(): { readonly grid: number; readonly resident: number; readonly reading: number; readonly decoding: number; readonly deriving: number; readonly bytes: number; readonly body: VoxelBodyStats | null; readonly focusM: readonly number[]; readonly detailHeld: boolean; readonly lod: Readonly<Record<string, number>> | null; readonly drawnAt: readonly number[]; readonly updates: number; readonly skipped: number; readonly waits: string } {
    const m = this.streamer.metrics();
    // Of the chunks the grid holds, those drawn at level 0, and the level-1 nodes over them drawn.
    const drawnAt = [0, 0];
    const lod = this.streamer.mips?.lod.drawn;
    const e = this.extent;
    if (lod !== undefined && e !== null) for (let x = e.min[0]; x <= e.max[0]; x++) for (let y = e.min[1]; y <= e.max[1]; y++) for (let z = e.min[2]; z <= e.max[2]; z++) {
      if (lod.drawn(0, x, y, z)) drawnAt[0]!++;
      if (lod.drawn(1, x >> 1, y >> 1, z >> 1)) drawnAt[1]!++;
    }
    return { grid: this.frame.gridId, resident: m.resident, reading: m.reading, decoding: m.decoding, deriving: m.deriving, bytes: m.bytes.total, body: this.bodies?.stats() ?? null, focusM: this.focusM.map((v) => Math.round(v * 100) / 100), detailHeld: this.streamer.detail.held, lod: this.streamer.mips?.lod.counters ?? null, drawnAt, updates: this.updates, skipped: this.skipped, waits: this.waits(m) };
  }
}
