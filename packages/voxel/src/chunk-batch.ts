/**
 * A voxel world's draws handed from where the world runs to where it is
 * drawn. In a game the world runs with the simulation (its worker, or the
 * page in single-thread mode): the store, the overlay of the game's edits,
 * the streamer, its derive workers and the collision bodies. The page only
 * draws; it gets each chunk's joined sections as plain buffers.
 *
 * Everything one task of the streamer brings goes out as one batch: the
 * streamer emits every `chunk` event of a swap in one task just before the
 * swap, so a swap's chunks reach the page in one message and are replaced
 * between the same two frames (the edit stays atomic for draws, as it is
 * for bodies, which the simulation replaces in that same task). The
 * buffers are made by the join for the batch, so a worker hands them over
 * without a copy (the transfer list).
 *
 * A chunk whose draw was sent and whose shader data alone changed gets its
 * grid only; one whose liquid part alone changed, its liquid faces only. The page answers with each drawn chunk's GPU bytes, counted as
 * the chunk's `mesh` part of the stream budget where the world runs.
 *
 * With mip levels (the streamer's `mips`), only what the level choice draws
 * goes out: a chunk drawn at level 0, a node of a coarser level (one draw
 * a node, its grid in its own cells), and the seams between levels. A
 * change of the levels drawn comes as a `seams` event and a `levels` event
 * in one task, so the new nodes, the old ones' removal and their seams
 * leave in one batch and the page swaps them between the same two frames:
 * the old level is drawn until the new one is complete. A node's new result
 * and the seams rebuilt from it come in one task too, and the nodes an edit
 * changes on screen come in its swap's task, with its chunks.
 *
 * A page that lost its graphics device lost with it all it kept only there
 * (the shader grids, the far bricks, the light): it lets go of every draw and
 * asks for them again ({@link ChunkDrawBatcher.again}). What is drawn then is
 * sent anew, a slice a task, and the world itself never notices.
 */
import { crc32, frameSliceMs, threadProfiler, wallClock } from '@thirdlight/shared';
import { SEE_THROUGH_FOCUS_STRIDE, seeThroughCells, seeThroughFocusAt, seeThroughReadBox, type SeeThroughCut } from './see-through-cells';
import { chunkKey, chunkOfKey, type ChunkGrid } from './coords';
import type { FarEvent, FarNodeDraw } from './far-field';
import type { FarSeenWire } from './far-seen';
import { farSeaWire, type FarSeaSource, type FarSeaWire } from './far-sea';
import type { MipNode } from './voxel-mips';
import type { JoinedDraw, JoinTimes } from './chunk-join';
import type { DerivedData } from './derived-data';
import type { InstanceList, SurfaceBuffer } from './derived-mesh';
import { reliefBytes, type ReliefSurface } from './relief-mesh';
import { RELIEF_DRAW_PART } from './relief-ring';
import { shaderGridEntries, shaderGridSide, shaderMaterials, shaderSolidEntry } from './derived-shader';
import type { GasPart } from './derived-gas';
import { liquidBuffers, ownLiquid, type LiquidPart } from './derived-liquid';
import { ALL_DERIVED_PARTS, DERIVED_PART } from './record';
import type { FaceSeam, NodeFace } from './lod-seam';
import type { SwapReport } from './stream-sections';
import type { StreamEvent } from './voxel-streamer';
import type { WalkSource } from './occupancy-walk';
import { WalkBlockFeed, type WalkBlockWire } from './walk-pages';
import type { OpenRegionInfo, OpenRegionStitch } from './open-region-stitch';
import type { SkyColumnWire } from './sky-columns';
import type { GridPlaceWire } from './grid-place';
import type { ChunkCoverWire } from './cover-stream';

/** Packing the walk's blocks a batch carries, as a span of the thread the world runs on. */
const WALK_PACK_SPAN = threadProfiler.span('walk blocks packed', 'voxelStream');

/** A surface as drawn: a relief mesh's carries a crease weight a vertex (relief-mesh.ts; 0 fixed, 255 free). */
export type DrawSurface = SurfaceBuffer & { readonly crease?: Uint8Array };

/** One chunk's (or, with `level`, one mip node's) change in a batch. */
export interface ChunkDrawWire {
  /** The chunk-tree level (absent: 0, a storage chunk); cx, cy, cz are then the node's coordinates at that level. */
  readonly level?: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /**
   * `draw`: its draw is replaced (nothing to draw removes it); `shader`: only its shader data; `liquid`: only its
   * liquid part (`liquid`, absent: no liquid face any more); `gas`: only its gas part (`gas`, absent: no gas any
   * more); `remove`: no longer drawn.
   */
  readonly kind: 'draw' | 'shader' | 'liquid' | 'gas' | 'remove';
  readonly ground?: DrawSurface;
  readonly base?: DrawSurface;
  /**
   * With a relief draw: the chunk's plain surfaces (what collides), for a
   * view that casts shadows to draw into its shadow maps in place of the
   * relief meshes (the relief only ever recesses the plain surface, so the
   * plain solid holds it).
   */
  readonly caster?: { readonly ground: SurfaceBuffer; readonly base: SurfaceBuffer };
  readonly instances?: InstanceList;
  /** The grid's one solid entry (0: all air), or −1: its side³ entries are in `cells`. */
  readonly solid?: number;
  readonly cells?: Uint16Array;
  /** The material ids its grid holds (a `draw` or `shader` entry; ascending): what the page's material pool asks for. */
  readonly materials?: Uint16Array;
  /** Its liquid faces (a `draw` or a `liquid` entry of a level-0 chunk; absent: none). */
  readonly liquid?: LiquidPart;
  /** Its gas: runs and cell densities (a `draw` or a `gas` entry of a level-0 chunk; absent: none). */
  readonly gas?: GasPart;
}

/** One seam piece: positions in the finer level's steps from `origin` (cells of the finer level). */
export interface SeamPieceWire {
  readonly origin: readonly [number, number, number];
  readonly ground: SurfaceBuffer;
  readonly base: SurfaceBuffer;
}

/** A seam between levels in a batch: the coarse node's (level ≥ 1) face, its pieces drawn, or removed. */
export interface SeamDrawWire {
  readonly level: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly face: NodeFace;
  readonly kind: 'draw' | 'remove';
  readonly pieces?: readonly SeamPieceWire[];
}

/** What a swap in a batch did (its measures, for edit-to-screen timings). */
export interface ChunkSwapWire {
  readonly groups: readonly number[];
  readonly sections: number;
  readonly chunks: number;
  /** ms from the edit to the swap where the world runs. */
  readonly ms: number;
  /** Main-thread ms there building the swap's derive jobs. */
  readonly mainMs: number;
}

/**
 * The relief ring as the draws displace by it (cells): lattice steps a cell (0: none), where the displacement ends
 * now and the ring's centres, one a view of the world; the vertex stage fades over the last metres before `radius`
 * from the centre nearest to who looks.
 */
export interface ChunkReliefWire {
  readonly n: number;
  readonly radius: number;
  readonly foci: readonly (readonly [number, number, number])[];
}

/** A {@link NearCoverWire} chunk the far field is hidden in. */
export const NEAR_COVER_HIDDEN = 2;

/** A {@link NearCoverWire} chunk of the near field's edge ring: the far field draws there, behind the near field. */
export const NEAR_COVER_EDGE = 1;

/** A {@link NearCoverWire.levels} chunk the near field draws at no level (the far field draws it, or nothing). */
export const NEAR_LEVEL_NONE = 255;

/**
 * Where the near field draws, for the far field to leave to it: a box of
 * storage chunks (`min`, `size` in chunks) and one byte a chunk (index
 * `x + size[0] * (y + size[1] * z)`): {@link NEAR_COVER_HIDDEN} where the
 * near field draws that chunk and every chunk round it (the far field is
 * not drawn there), {@link NEAR_COVER_EDGE} in the ring of drawn chunks
 * just inside its edge, 0 elsewhere. In the edge ring the far field
 * overlaps the near field by one chunk and closes any gap between the two
 * levels' surfaces, but its depth goes back to where the pixel's ray leaves
 * the chunks drawn near, so the near field wins wherever it has geometry,
 * even where the coarser far surface lies above it, and what stands past the
 * near field stays behind both.
 */
export interface NearCoverWire {
  readonly min: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly cells: Uint8Array;
  /**
   * The level the near field draws each chunk at (0, 1, 2, …; {@link NEAR_LEVEL_NONE} where it draws none), as `cells`
   * is laid out, not eroded: the one mask of where each level is. Level 0 is where the liquid draws, so the far liquid
   * surface leaves it there and draws over the coarser rings' ground, which draw no liquid; a stamped object's model
   * draws where its chunk's level leaves its cells open, and its cells draw everywhere else.
   */
  readonly levels: Uint8Array;
}

/** The far field's change in a batch (far-field.ts): nodes drawn (or drawn again) and nodes no longer drawn. */
export interface FarDrawWire {
  readonly added: readonly FarNodeDraw[];
  readonly removed: readonly MipNode[];
  /** The last far event in it ({@link FarEvent.seq}): what the draws name in their visibility feedback. */
  readonly seq?: number;
  /** The last far event's fine fade ({@link FarEvent.fineFade}; absent: fine nodes off). */
  readonly fineFade?: readonly [number, number];
  /** The world's sea past the far nodes changed (far-sea.ts; null: none from now on; absent: as before). */
  readonly sea?: FarSeaWire | null;
}

export interface ChunkDrawBatch {
  readonly world: string;
  /** The storage chunks' edge (cells). */
  readonly edge: number;
  /** The world closed (its scene unloaded): every draw of it goes. */
  readonly closed?: true;
  /** A structure grid's draws (`world` its draw name): where they stand, in every batch (absent: the world grid's, at the world's origin). */
  readonly place?: GridPlaceWire;
  readonly chunks: readonly ChunkDrawWire[];
  /** Seams drawn or removed (applied after `chunks`). */
  readonly seams?: readonly SeamDrawWire[];
  readonly swaps: readonly ChunkSwapWire[];
  /** The relief ring changed (a centre moved, its steps or radius): what the draws displace by from now on. */
  readonly relief?: ChunkReliefWire;
  /** The far field's draws changed (applied after `chunks` and `seams`). */
  readonly far?: FarDrawWire;
  /** The occupancy walk's blocks packed or gone (walk-pages.ts), for the page's GPU walk. */
  readonly walk?: readonly WalkBlockWire[];
  /** The page's feed the walk blocks were packed for ({@link ChunkDrawBatcher.setWalkFeed}): the page drops those of another. */
  readonly walkFeed?: number;
  /** Chunk columns' sky heights changed or gone (sky-columns.ts), for lighting on the page. */
  readonly sky?: readonly SkyColumnWire[];
  /** Where the near field draws changed (with the last of its draws, where they come in more than one batch). */
  readonly nearCover?: NearCoverWire;
  /** The rooms the page's focus points stand in, when they changed ({@link ChunkDrawBatcher.setFocus}). */
  readonly rooms?: FocusRoomsWire;
  /** A structure grid's shut openings that stop light, the whole set, when it changed ({@link ChunkDrawBatcher.setShut}). */
  readonly shut?: readonly ShutOpeningWire[];
  /**
   * Chunk columns' ground cover made, changed or gone (cover-stream.ts), applied after `chunks`: a column's cover
   * comes after its chunks' draws and goes in the batch that removes the last of them.
   */
  readonly cover?: readonly ChunkCoverWire[];
  /** Wall-clock ms (`performance.timeOrigin + performance.now()`) when the batch left. */
  readonly sentAt: number;
  /** ms the batch's joins took where the world runs. */
  readonly joinMs: number;
}

/** The room a focus point stands in: an enclosed open region, its parts' boxes of cells (world, inclusive: six numbers a box). */
export interface FocusRoomWire {
  readonly id: number;
  readonly boxes: readonly number[];
}

/**
 * An opening of a structure grid whose prop is shut and stops light (a door leaf, a shutter; never glass): its cells
 * (the grid's own, x y z each). The page casts the sun's shadow over exactly these cells, whatever the prop's
 * thickness: a leaf thinner than a shadow texel and its bias would let a strip of sun through.
 */
export interface ShutOpeningWire {
  /** The prop's object id. */
  readonly id: string;
  readonly cells: readonly number[];
}

/**
 * A focus point's see-through cells (see-through-cells.ts): the box's corner (world cells) and the cells thinned (and the
 * open cells on their faces) in it (indices in the box, ascending), cut-away's columns over its room, and the reads it
 * took (`truncated`: the thinned cells stopped at the read bound).
 */
export interface FocusCellsWire {
  readonly origin: readonly [number, number, number];
  readonly see: Uint32Array;
  readonly faces: Uint32Array;
  readonly cut: SeeThroughCut | null;
  /** The regions its cut read (see-through-cells.ts). */
  readonly regions: readonly number[];
  readonly reads: number;
  readonly cutReads: number;
  readonly truncated: boolean;
}

/** The rooms of the page's focus points ({@link ChunkDrawBatcher.setFocus}): one a point, in its order (null: in no room). */
export interface FocusRoomsWire {
  /** The focus the page sent (its number): the answer is for those points. */
  readonly focus: number;
  readonly rooms: readonly (FocusRoomWire | null)[];
  /** Each point's see-through cells, in the same order. */
  readonly cells: readonly FocusCellsWire[];
}

/** What the batcher reads of a streamer's mip levels (`VoxelStreamer.mips`). */
export interface ChunkDrawLevels {
  /** The level choice: what is drawn now. */
  readonly lod: { readonly drawn: { drawn(level: number, nx: number, ny: number, nz: number): boolean; nodes?(): Iterable<{ readonly level: number; readonly nx: number; readonly ny: number; readonly nz: number }> } };
  derivedOf(level: number, nx: number, ny: number, nz: number): DerivedData | null;
  readonly seams: { seamOf(level: number, nx: number, ny: number, nz: number, face: NodeFace): FaceSeam | null };
  /** The page's GPU bytes of every node and seam it draws, counted in the mip share of the budget. */
  gpuBytes: number;
}

/** What the batcher needs of a streamer. */
export interface ChunkDrawFeed {
  readonly grid: ChunkGrid;
  /** The mip levels (null or absent: none, every derived chunk is drawn). */
  readonly mips?: ChunkDrawLevels | null;
  on(listener: (e: StreamEvent) => void): void;
  joinedChunk(cx: number, cy: number, cz: number, times: JoinTimes | undefined, cells: Uint16Array): JoinedDraw | null;
  setPart(cx: number, cy: number, cz: number, part: string, bytes: number): boolean;
  /** The kit pieces (`VoxelStreamer.pieces`): the page's GPU bytes of the kit meshes and textures they draw from, counted in the budget. */
  readonly pieces?: { gpuBytes: number };
  /** The far field (`VoxelStreamer.far`; null or absent: none). */
  readonly far?: { on(listener: (e: FarEvent) => void): void; gpuBytes: number; feedback?(fb: FarSeenWire): void; sea?(): FarSeaSource | null; again?(): void } | null;
}

export interface ChunkDrawBatcherOptions {
  /** When a batch is sent (default: at the end of the task, a microtask). */
  readonly schedule?: (flush: () => void) => void;
  /**
   * Told of every chunk's join on its `chunk` event, drawn or not (`drawn`:
   * at level 0), for what else is built per chunk from the same join (a
   * page's collision bodies; `bodiesStand`: only shader data or relief
   * meshes changed, what collides is as it was). With it every chunk event
   * is joined.
   */
  readonly onJoined?: (cx: number, cy: number, cz: number, joined: JoinedDraw | null, bodiesStand: boolean, drawn: boolean) => void;
  /**
   * The batches are applied where the world runs and never transferred
   * (default false): buffers the streamer keeps (node results, seams) are
   * then sent as they are, not copied.
   */
  readonly inPlace?: boolean;
  /**
   * The world as the occupancy walk reads it where it runs (walk-sources.ts) and the blocks it knows now (a chunk at
   * level 0, a node at its level): with it, while the page's walk feed is on ({@link ChunkDrawBatcher.setWalkFeed}),
   * the batches carry the walk blocks the changes touched, packed (walk-pages.ts), for the page's GPU walk.
   */
  readonly walk?: { readonly source: WalkSource; blocks(): Iterable<readonly [number, number, number, number]> };
  /** The page's walk feed to start with (0, the default: off; see {@link ChunkDrawBatcher.setWalkFeed}). */
  readonly walkFeed?: number;
  /** The world's open regions where it runs (open-region-stitch.ts): with them the batches carry the sky heights that changed. */
  readonly sky?: Pick<OpenRegionStitch, 'onSky' | 'takeSky' | 'skyAgain'>;
  /** The same regions read for the rooms of the page's focus points ({@link ChunkDrawBatcher.setFocus}; absent: none answered). */
  readonly rooms?: Pick<OpenRegionStitch, 'regionAt' | 'boxesOf' | 'changes' | 'onUpdate' | 'solidAt' | 'regionIdAt' | 'region' | 'changedIn'>;
  /** A structure grid's batcher: where its draws stand, sent with every batch (absent: the world grid's). */
  readonly place?: GridPlaceWire;
  /**
   * What grows ground cover on the chunks drawn (cover-stream.ts): told of every level-0 chunk whose draw is sent
   * or changes (`parts`: the derived parts that changed) and of every one no longer drawn; it answers through
   * {@link ChunkDrawBatcher.cover}.
   */
  readonly cover?: { drawn(cx: number, cy: number, cz: number, parts: number): void; removed(cx: number, cy: number, cz: number): void };
}

/** The buffers a batch can hand over (each once). */
export function chunkDrawBatchTransfer(b: ChunkDrawBatch): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  const add = (a: ArrayBufferView | undefined): void => {
    if (a !== undefined && a.buffer instanceof ArrayBuffer) out.add(a.buffer);
  };
  for (const c of b.chunks) {
    add(c.ground?.vertices);
    add(c.ground?.indices);
    add(c.base?.vertices);
    add(c.base?.indices);
    add(c.ground?.crease);
    add(c.base?.crease);
    add(c.caster?.ground.vertices);
    add(c.caster?.ground.indices);
    add(c.caster?.base.vertices);
    add(c.caster?.base.indices);
    add(c.instances?.data);
    add(c.cells);
    for (const b of liquidBuffers(c.liquid)) add(b);
    add(c.gas?.runs);
    add(c.gas?.densities);
  }
  for (const s of b.seams ?? []) for (const p of s.pieces ?? []) {
    add(p.ground.vertices);
    add(p.ground.indices);
    add(p.base.vertices);
    add(p.base.indices);
  }
  for (const a of b.far?.added ?? []) {
    add(a.mesh?.vertices);
    add(a.mesh?.indices);
    add(a.bricks?.bricks);
    add(a.bricks?.samples);
    add(a.bricks?.looks);
    add(a.bricks?.blocks);
    add(a.fine?.cells);
    add(a.fine?.words);
  }
  add(b.nearCover?.cells);
  add(b.nearCover?.levels);
  for (const w of b.walk ?? []) {
    add(w.packed?.page ?? undefined);
    add(w.packed?.cover ?? undefined);
  }
  for (const w of b.sky ?? []) add(w.heights);
  for (const c of b.cover ?? []) for (const set of c.sets ?? []) add(set.points.data);
  return [...out];
}

/** The budget part a chunk's draw (its GPU buffers and shader grid) is counted as. */
export const MESH_PART = 'mesh';

/**
 * Collects a streamer's chunk draws task by task and sends each task's as
 * one batch (at the end of the task: a microtask). `sectionEdge`: the
 * world's derive section edge; a join of whole-chunk sections hands out
 * the sections' own buffers, which are copied before they leave.
 */
export class ChunkDrawBatcher {
  private readonly grid: ChunkGrid;
  private readonly scratch: Uint16Array;
  private readonly copy: boolean;
  /** Chunks whose draw was sent and not removed since. */
  private readonly sent = new Set<number>();
  /**
   * Chunks drawn anew (sent with no draw of theirs on the page before) that the page has not yet said it drew: what a
   * scene's readiness waits for, since a draw sent is still to be made and shown there.
   */
  private readonly unseen = new Set<number>();
  /**
   * Chunks of {@link sent} whose draw held nothing (no surface, instance, liquid or gas: air): the page keeps no draw
   * for such a chunk, so a part arriving there later (a fog body's top over flat ground) goes as a whole draw, never
   * as a part's change it has no draw to give to.
   */
  private readonly bare = new Set<number>();
  /** Bytes of the relief meshes in each chunk's draw sent (only chunks drawn with relief). */
  private readonly reliefSent = new Map<number, number>();
  /** Mip nodes and seams whose draw was sent and not removed since ("level,nx,ny,nz", "…,face"). */
  private readonly nodesSent = new Set<string>();
  private readonly seamsSent = new Set<string>();
  /** The chunks, nodes and seams {@link again} has still to send. */
  private readonly owed = { chunks: new Set<number>(), nodes: new Set<string>(), seams: new Set<string>() };
  private readonly opts: ChunkDrawBatcherOptions;
  private chunks: ChunkDrawWire[] = [];
  /** Chunk columns' cover due with the next batch, the newest a column. */
  private covers = new Map<string, ChunkCoverWire>();
  private seams: SeamDrawWire[] = [];
  private swaps: ChunkSwapWire[] = [];
  private relief: ChunkReliefWire | null = null;
  /** The relief ring as last told (null: not yet). */
  private reliefNow: ChunkReliefWire | null = null;
  private farAdded: FarNodeDraw[] = [];
  private farRemoved: MipNode[] = [];
  private farSeq = 0;
  /** The last far event's fine fade (null: fine nodes off). */
  private farFade: readonly [number, number] | null = null;
  /** The sea source the last wire was made from, and the wire still to send (undefined: none due; null: the sea went). */
  private seaFrom: FarSeaSource | null = null;
  private seaDue: FarSeaWire | null | undefined = undefined;
  /** The near field's draws changed since the cover last went (with a far field). */
  private coverDirty = false;
  private coverSent = '';
  private joinMs = 0;
  private queued = false;
  private closed = false;
  /** Batches sent (with or without swaps). */
  batches = 0;
  /** The walk blocks touched since the last batch (null: the batches carry none). */
  private readonly walkFeed: WalkBlockFeed | null;
  /** The page's walk feed (0: off, nothing is packed). */
  private walkOn = 0;
  /** The page's focus points (cells, x y z each) and its number; the rooms last sent for them, and the regions' change read at. */
  private focus: { readonly n: number; readonly cells: readonly number[] } | null = null;
  private roomsSent = '';
  private roomsAt = -1;
  private roomsDue: FocusRoomsWire | null = null;
  /** The regions' change count at the last read, and each focus point's last answer with what it was read from. */
  private roomsReadAt = -1;
  private chosen: ({ readonly focus: string; readonly room: string; readonly regions: string; readonly lo: readonly number[]; readonly hi: readonly number[]; readonly wire: FocusRoomWire | null; readonly cells: FocusCellsWire } | null)[] = [];
  /** Focus points whose see-through cells were chosen (a count: what the region updates cost). */
  subjectsChosen = 0;
  /** The shut openings last sent, and the set due with the next batch (null: none due). */
  private shutSent = '[]';
  private shutDue: ShutOpeningWire[] | null = null;
  /** A structure grid's place and box as its batches carry them (undefined: the world grid's batcher), and whether a batch is due for them alone. */
  private place: GridPlaceWire | undefined;
  private placeDue = false;

  constructor(
    private readonly world: string,
    private readonly feed: ChunkDrawFeed,
    sectionEdge: number,
    private readonly send: (b: ChunkDrawBatch) => void,
    opts: ChunkDrawBatcherOptions | ((flush: () => void) => void) = {},
  ) {
    this.opts = typeof opts === 'function' ? { schedule: opts } : opts;
    this.grid = feed.grid;
    this.place = this.opts.place;
    this.copy = sectionEdge === feed.grid.edge && this.opts.inPlace !== true;
    this.walkFeed = this.opts.walk !== undefined ? new WalkBlockFeed(this.opts.walk.source, feed.grid.edge) : null;
    const side = shaderGridSide(feed.grid.edge);
    this.scratch = new Uint16Array(side * side * side);
    feed.on((e) => this.onStream(e));
    this.setWalkFeed(this.opts.walkFeed ?? 0);
    this.announce();
    this.opts.sky?.onSky(() => {
      if (!this.closed) this.queue();
    });
    // The regions changed (an edit, chunks arriving): the focus points' rooms are read again with the next batch.
    this.opts.rooms?.onUpdate(() => {
      if (!this.closed && this.focus !== null) this.queue();
    });
    feed.far?.on((e) => {
      if (this.closed) return;
      // The sea past the far nodes goes with the far change that finds it changed (its mask is read with the index).
      const sea = feed.far?.sea?.() ?? null;
      if (sea !== this.seaFrom) {
        this.seaFrom = sea;
        this.seaDue = sea === null ? null : farSeaWire(sea);
      }
      this.farAdded.push(...e.added);
      this.farRemoved.push(...e.removed);
      this.farSeq = e.seq;
      this.farFade = e.fineFade ?? null;
      this.queue();
    });
  }

  /**
   * Sends a structure grid's place and box with the next batch, a batch of no chunks if nothing else is due: what the
   * page knows of the grid (where world fog gives way to its own) from its first batch, before or with its first
   * chunks, and again when either changed.
   */
  private announce(): void {
    if (this.place === undefined || this.closed) return;
    this.placeDue = true;
    this.queue();
  }

  /** A structure grid's place or box changed (a regenerate that changed its box): sent at once, and with every batch after. */
  setPlace(p: GridPlaceWire): void {
    const was = this.place;
    if (was === undefined) throw new Error('a world grid batcher has no place');
    const box = (b: GridPlaceWire['box']): string => `${b.minX},${b.minY},${b.minZ},${b.maxX},${b.maxY},${b.maxZ}`;
    if (was.yawRad === p.yawRad && was.position.every((v, a) => v === p.position[a]) && box(was.box) === box(p.box)) return;
    this.place = p;
    this.announce();
  }

  private onStream(e: StreamEvent): void {
    if (this.closed) return;
    const walk = this.walkOn > 0 ? this.walkFeed : null;
    if (walk !== null) {
      // What the walk knows changes with each chunk's derived occupancy and light (not its shader data or relief) and each node's.
      if ((e.type === 'chunk' && !e.shaderOnly && !e.reliefOnly) || e.type === 'unloaded') walk.touch(0, e.cx, e.cy, e.cz);
      else if (e.type === 'node') walk.touch(e.level, e.nx, e.ny, e.nz);
      if (walk.pending) this.queue();
    }
    // What the near field draws changes with the levels drawn (and, without mip levels, with each chunk drawn or gone):
    // the far field and the stamped objects' cut both read it, so it is sent with or without a far field.
    if (e.type === 'unloaded' || e.type === 'levels' || (e.type === 'chunk' && this.feed.mips == null)) {
      this.coverDirty = true;
      this.queue();
    }
    if (e.type === 'unloaded') {
      const key = chunkKey(this.grid, e.cx, e.cy, e.cz);
      this.reliefSent.delete(key);
      this.bare.delete(key);
      if (this.sent.delete(key)) {
        this.push({ cx: e.cx, cy: e.cy, cz: e.cz, kind: 'remove' });
        this.opts.cover?.removed(e.cx, e.cy, e.cz);
      }
    } else if (e.type === 'chunk') this.chunk(e.cx, e.cy, e.cz, e.shaderOnly, e.reliefOnly, e.parts);
    else if (e.type === 'swap') this.swap(e.report);
    else if (e.type === 'relief') {
      this.relief = this.reliefNow = { n: e.n, radius: e.radius, foci: e.foci };
      this.queue();
    }
    else if (e.type === 'levels') {
      // Removed first: a chunk drawn again in the same swap (a level change and back) ends drawn.
      for (const n of e.removed) {
        if (n.level === 0) this.undraw(n.nx, n.ny, n.nz);
        else if (this.nodesSent.delete(`${n.level},${n.nx},${n.ny},${n.nz}`)) this.push({ level: n.level, cx: n.nx, cy: n.ny, cz: n.nz, kind: 'remove' });
      }
      for (const n of e.added) {
        if (n.level === 0) this.chunk(n.nx, n.ny, n.nz, false, false, ALL_DERIVED_PARTS);
        else this.node(n.level, n.nx, n.ny, n.nz);
      }
    } else if (e.type === 'node') {
      const levels = this.feed.mips;
      if (levels != null && levels.lod.drawn.drawn(e.level, e.nx, e.ny, e.nz)) this.node(e.level, e.nx, e.ny, e.nz);
    } else if (e.type === 'seams') {
      for (const k of e.removed) {
        if (this.seamsSent.delete(`${k.level},${k.nx},${k.ny},${k.nz},${k.face}`)) this.pushSeam({ level: k.level, nx: k.nx, ny: k.ny, nz: k.nz, face: k.face, kind: 'remove' });
      }
      for (const k of e.built) this.seam(k.level, k.nx, k.ny, k.nz, k.face);
    }
  }

  /** A chunk no longer drawn at level 0 (it stays resident): its draw goes, and its parts with it. */
  private undraw(cx: number, cy: number, cz: number): void {
    const key = chunkKey(this.grid, cx, cy, cz);
    this.unseen.delete(key);
    this.bare.delete(key);
    if (!this.sent.delete(key)) return;
    this.push({ cx, cy, cz, kind: 'remove' });
    this.dropParts(cx, cy, cz, key);
    this.opts.cover?.removed(cx, cy, cz);
  }

  private dropParts(cx: number, cy: number, cz: number, key: number): void {
    this.feed.setPart(cx, cy, cz, MESH_PART, 0);
    if (this.reliefSent.delete(key)) this.feed.setPart(cx, cy, cz, RELIEF_DRAW_PART, 0);
  }

  /** A chunk's draw from its sections' results now: `shaderOnly` when its surfaces stand and only `parts` (the shader data, the liquid part) changed. */
  private chunk(cx: number, cy: number, cz: number, shaderOnly: boolean, reliefOnly: boolean, parts: number): void {
    const key = chunkKey(this.grid, cx, cy, cz);
    const levels = this.feed.mips;
    const drawn = levels == null || levels.lod.drawn.drawn(0, cx, cy, cz);
    const onJoined = this.opts.onJoined;
    if (!drawn && onJoined === undefined) return this.undraw(cx, cy, cz);
    const t0 = performance.now();
    const d = this.feed.joinedChunk(cx, cy, cz, undefined, this.scratch);
    this.joinMs += performance.now() - t0;
    onJoined?.(cx, cy, cz, d, shaderOnly || reliefOnly, drawn);
    if (!drawn) return this.undraw(cx, cy, cz);
    if (d === null) {
      this.unseen.delete(key);
      this.bare.delete(key);
      if (this.sent.delete(key)) {
        this.push({ cx, cy, cz, kind: 'remove' });
        // The chunk stays resident with no draw: the page reports no bytes for a removed draw, so its parts go here.
        this.dropParts(cx, cy, cz, key);
        this.opts.cover?.removed(cx, cy, cz);
      }
      return;
    }
    const cells = d.solid < 0 ? this.scratch.slice() : undefined;
    const grid = { solid: d.solid, ...(cells !== undefined ? { cells } : {}), ...(d.materials !== undefined ? { materials: d.materials } : {}) };
    const own = <T extends Uint8Array | Uint16Array | Uint32Array>(a: T): T => (this.copy ? (a.slice() as T) : a);
    const liquid = d.liquid === null ? {} : { liquid: ownLiquid(d.liquid, own) };
    const gas = d.gas === null ? {} : { gas: { runCount: d.gas.runCount, runs: own(d.gas.runs), densities: own(d.gas.densities) } };
    if (shaderOnly && this.sent.has(key) && !this.bare.has(key)) {
      if ((parts & DERIVED_PART.shader) !== 0) this.push({ cx, cy, cz, kind: 'shader', ...grid });
      if ((parts & DERIVED_PART.liquid) !== 0) this.push({ cx, cy, cz, kind: 'liquid', ...liquid });
      if ((parts & DERIVED_PART.gas) !== 0) this.push({ cx, cy, cz, kind: 'gas', ...gas });
      this.opts.cover?.drawn(cx, cy, cz, parts);
      return;
    }
    // A draw sent again with the same cells (the relief ring moved) changes nothing that grows on it.
    this.opts.cover?.drawn(cx, cy, cz, reliefOnly && this.sent.has(key) ? 0 : parts);
    // A draw sent again over one the page shows (an edit, the relief ring) leaves the chunk drawn meanwhile.
    if (!this.sent.has(key)) this.unseen.add(key);
    this.sent.add(key);
    if (d.ground.indices.length === 0 && d.base.indices.length === 0 && d.relief === undefined && d.instances.count === 0 && d.liquid === null && d.gas === null) this.bare.add(key);
    else this.bare.delete(key);
    const surface = (s: SurfaceBuffer): SurfaceBuffer => ({ vertexCount: s.vertexCount, vertices: own(s.vertices), indices: own(s.indices) });
    if (d.relief !== undefined) {
      // The relief mesh is drawn in place of the surfaces (the plain ones still collide, and cast where shadows are
      // drawn), its crease weights with it.
      const relief = (r: ReliefSurface): DrawSurface => ({ ...surface(r), crease: own(r.crease) });
      // What of the chunk's draw is relief (its GPU copy): the relief share's, not the base world's; a plain caster the
      // view builds is the chunk's mesh part, as the same surfaces drawn plain would be.
      this.reliefSent.set(key, reliefBytes({ n: 0, ...d.relief }));
      const caster = { ground: surface(d.ground), base: surface(d.base) };
      this.push({ cx, cy, cz, kind: 'draw', ground: relief(d.relief.ground), base: relief(d.relief.base), caster, instances: { count: d.instances.count, data: own(d.instances.data) }, ...grid, ...liquid, ...gas });
      return;
    }
    if (this.reliefSent.delete(key)) this.feed.setPart(cx, cy, cz, RELIEF_DRAW_PART, 0);
    this.push({ cx, cy, cz, kind: 'draw', ground: surface(d.ground), base: surface(d.base), instances: { count: d.instances.count, data: own(d.instances.data) }, ...grid, ...liquid, ...gas });
  }

  /** A drawn mip node's draw from its current result (nothing to draw: removed). */
  private node(level: number, nx: number, ny: number, nz: number): void {
    const id = `${level},${nx},${ny},${nz}`;
    const d = this.feed.mips?.derivedOf(level, nx, ny, nz) ?? null;
    if (d === null || (d.ground.indices.length === 0 && d.base.indices.length === 0 && d.instances.count === 0)) {
      if (this.nodesSent.delete(id)) this.push({ level, cx: nx, cy: ny, cz: nz, kind: 'remove' });
      return;
    }
    this.nodesSent.add(id);
    const solid = shaderSolidEntry(d.shader);
    const cells = solid < 0 ? shaderGridEntries(d.shader, new Uint16Array(this.scratch.length)) : undefined;
    // The streamer keeps the node's result (seams read it): a batch that leaves the thread takes copies.
    const own = <T extends Uint8Array | Uint16Array | Uint32Array>(a: T): T => (this.opts.inPlace === true ? a : (a.slice() as T));
    const surface = (s: SurfaceBuffer): SurfaceBuffer => ({ vertexCount: s.vertexCount, vertices: own(s.vertices), indices: own(s.indices) });
    this.push({ level, cx: nx, cy: ny, cz: nz, kind: 'draw', ground: surface(d.ground), base: surface(d.base), instances: { count: d.instances.count, data: own(d.instances.data) }, solid, materials: shaderMaterials([d.shader.palette]), ...(cells !== undefined ? { cells } : {}) });
  }

  private seam(level: number, nx: number, ny: number, nz: number, face: NodeFace): void {
    const id = `${level},${nx},${ny},${nz},${face}`;
    const s = this.feed.mips?.seams.seamOf(level, nx, ny, nz, face) ?? null;
    if (s === null || s.pieces.length === 0) {
      if (this.seamsSent.delete(id)) this.pushSeam({ level, nx, ny, nz, face, kind: 'remove' });
      return;
    }
    this.seamsSent.add(id);
    const own = <T extends Uint8Array | Uint16Array | Uint32Array>(a: T): T => (this.opts.inPlace === true ? a : (a.slice() as T));
    const surface = (b: SurfaceBuffer): SurfaceBuffer => ({ vertexCount: b.vertexCount, vertices: own(b.vertices), indices: own(b.indices) });
    this.pushSeam({ level, nx, ny, nz, face, kind: 'draw', pieces: s.pieces.map((p) => ({ origin: [p.origin[0], p.origin[1], p.origin[2]], ground: surface(p.ground), base: surface(p.base) })) });
  }

  private pushSeam(w: SeamDrawWire): void {
    this.seams.push(w);
    this.queue();
  }

  private swap(r: SwapReport): void {
    this.swaps.push({ groups: r.groups, sections: r.sections, chunks: r.chunks.length, ms: r.ms, mainMs: r.mainMs });
    this.queue();
  }

  private push(c: ChunkDrawWire): void {
    this.chunks.push(c);
    this.queue();
  }

  private queue(): void {
    if (this.queued) return;
    this.queued = true;
    const flush = (): void => this.flush();
    if (this.opts.schedule !== undefined) this.opts.schedule(flush);
    else queueMicrotask(flush);
  }

  /** A batch in a later task (a microtask would run in this one): what a slice left waits for the thread's other work. */
  private queueLater(): void {
    if (this.queued) return;
    this.queued = true;
    const flush = (): void => this.flush();
    if (this.opts.schedule !== undefined) this.opts.schedule(flush);
    else setTimeout(flush, 0);
  }

  /**
   * A chunk column's ground cover for where the world is drawn (cover-stream.ts): it leaves with the next batch,
   * after that batch's chunks; the newest answer a column is the one sent.
   */
  cover(w: ChunkCoverWire): void {
    if (this.closed) return;
    this.covers.set(`${w.cx},${w.cz}`, w);
    this.queue();
  }

  /**
   * The page's walk feed from now on: 0, nothing of the walk is packed or sent (no reader of the page's GPU walk);
   * any other number, the page's feed of that number, which first gets every block known now (packed a slice a task),
   * then the blocks the changes touch. A new number starts again: the page let the blocks of the last one go.
   */
  setWalkFeed(feed: number): void {
    const w = this.walkFeed;
    if (w === null || feed === this.walkOn || this.closed) return;
    this.walkOn = feed;
    w.reset();
    if (feed === 0) return;
    for (const [level, x, y, z] of this.opts.walk!.blocks()) w.touch(level, x, y, z);
    if (w.pending) this.queue();
  }

  /**
   * What the walk reads of a chunk (level 0) or node changed other than through the stream's events (a lit prop's
   * coverage): its block is packed again for the page while the feed is on.
   */
  walkChanged(level: number, x: number, y: number, z: number): void {
    const w = this.walkOn > 0 && !this.closed ? this.walkFeed : null;
    if (w === null) return;
    w.touch(level, x, y, z);
    this.queue();
  }

  /**
   * The page's focus points (see-through's subjects as `packSeeThroughFocus` packs them, `n`: the page's number for
   * them): the batches answer the room each stands in (an enclosed region and its parts' boxes, read from the regions as
   * kept) and its see-through cells (`seeThroughCells`, a bounded count of reads a point) whenever either answer
   * changes, again after each update of the regions. The page sends them again as the eye or a subject moves.
   */
  setFocus(n: number, cells: readonly number[]): void {
    if (this.closed || this.opts.rooms === undefined) return;
    this.focus = { n, cells: [...cells] };
    this.roomsAt = -1;
    if (this.readRooms()) this.queue();
  }

  /** The rooms of the focus points again when the regions changed since: true when they differ from what was sent. */
  private readRooms(): boolean {
    const r = this.opts.rooms;
    const f = this.focus;
    if (r === undefined || f === null || r.changes === this.roomsAt) return this.roomsDue !== null;
    this.roomsAt = r.changes;
    const since = this.roomsReadAt;
    this.roomsReadAt = r.changes;
    const rooms: (FocusRoomWire | null)[] = [];
    const cells: FocusCellsWire[] = [];
    const sh = this.grid.shift;
    let cellKey = '';
    // The room a point stands in and the regions its cut read, as they stand now.
    // A region not enclosed is read for that alone (the street's size changes with every chunk streamed in).
    const sig = (g: OpenRegionInfo): string => (g.enclosed ? `${g.id}:${g.min.join(',')}:${g.max.join(',')}:${g.cells}` : 'open');
    const regions = (ids: readonly number[]): string => ids.map((id) => {
      const g = r.region(id);
      return g === null ? `${id}-` : sig(g);
    }).join('|');
    for (let k = 0; (k + 1) * SEE_THROUGH_FOCUS_STRIDE <= f.cells.length; k++) {
      const i = k * SEE_THROUGH_FOCUS_STRIDE;
      const info = r.regionAt(f.cells[i]!, f.cells[i + 1]!, f.cells[i + 2]!);
      const focus = f.cells.slice(i, i + SEE_THROUGH_FOCUS_STRIDE).join(',');
      const room = info === null ? '-' : sig(info);
      // A point that has not moved, with its room and the regions its cut read as they were and no cell changed where
      // its cells are read: its answer stands.
      const was = this.chosen[k] ?? null;
      let c: FocusCellsWire;
      if (was !== null && since >= 0 && was.focus === focus && was.room === room && was.regions === regions(was.cells.regions) && !r.changedIn(was.lo, was.hi, since)) {
        rooms.push(was.wire);
        c = was.cells;
      } else {
        const wire = info === null || !info.enclosed ? null : { id: info.id, boxes: r.boxesOf(info.id).flat() };
        rooms.push(wire);
        const p = seeThroughFocusAt(f.cells, k)!;
        c = seeThroughCells(p, r);
        this.subjectsChosen++;
        // The room's whole box too (its parts' boxes go out with the answer), whether or not this point cuts.
        const box = seeThroughReadBox({ ...p, cut: true }, info !== null && info.enclosed ? info : null);
        this.chosen[k] = { focus, room, regions: regions(c.regions), lo: box.lo.map((v) => v >> sh), hi: box.hi.map((v) => v >> sh), wire, cells: c };
      }
      cells.push(c);
      // No cells is no cells wherever the box stands.
      const cut = c.cut === null ? '-' : `${c.cut.x},${c.cut.z},${c.cut.width},${c.cut.depth},${c.cut.head}:${crc32(c.cut.columns)}`;
      cellKey += c.see.length === 0 && c.cut === null ? `|-${c.truncated ? 't' : ''}` : `|${c.origin.join(',')}:${c.see.length}:${crc32(new Uint8Array(c.see.buffer))}:${crc32(new Uint8Array(c.faces.buffer))}:${cut}:${c.truncated ? 't' : ''}`;
    }
    this.chosen.length = cells.length;
    const key = JSON.stringify(rooms) + cellKey;
    if (key !== this.roomsSent) {
      this.roomsSent = key;
      this.roomsDue = { focus: f.n, rooms, cells };
    }
    return this.roomsDue !== null;
  }

  /**
   * A structure grid's shut openings that stop light, the whole set (by prop id): sent with the next batch when it
   * differs from what was sent last.
   */
  setShut(openings: readonly ShutOpeningWire[]): void {
    if (this.closed) return;
    const list = [...openings].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((o) => ({ id: o.id, cells: [...o.cells] }));
    const key = JSON.stringify(list);
    if (key === this.shutSent) return;
    this.shutSent = key;
    this.shutDue = list;
    this.queue();
  }

  /** Walk blocks packed (or found gone) for the page so far, and sent and not removed since. */
  get walkCounts(): { readonly packed: number; readonly held: number } {
    return { packed: this.walkFeed?.packed ?? 0, held: this.walkFeed?.held ?? 0 };
  }

  private flush(): void {
    // Still queued meanwhile: what is sent again leaves with this batch, the rest in a later task.
    this.resend();
    this.queued = false;
    const owing = this.owing;
    if (owing) this.queueLater();
    // The near field's cover waits for the last of its draws sent again: until then the far field draws there too.
    const cover = this.coverDirty && !owing ? this.nearCover() : null;
    if (!owing) this.coverDirty = false;
    const sea = this.seaDue;
    this.seaDue = undefined;
    const far = this.farAdded.length > 0 || this.farRemoved.length > 0 || sea !== undefined ? { added: this.farAdded, removed: this.farRemoved, seq: this.farSeq, ...(this.farFade !== null ? { fineFade: this.farFade } : {}), ...(sea !== undefined ? { sea } : {}) } : null;
    let walk: WalkBlockWire[] = [];
    if (this.walkOn > 0 && this.walkFeed?.pending === true && !this.closed) {
      // In the derive's slice, as streaming work of the same kind: what is left goes in a later task.
      threadProfiler.begin(WALK_PACK_SPAN);
      const t0 = performance.now();
      const ms = frameSliceMs('voxelDerive');
      walk = this.walkFeed.take(() => performance.now() - t0 < ms);
      threadProfiler.end(WALK_PACK_SPAN);
      if (this.walkFeed.pending) this.queueLater();
    }
    const sky = this.closed ? [] : (this.opts.sky?.takeSky() ?? []);
    const rooms = !this.closed && this.readRooms() ? this.roomsDue : null;
    this.roomsDue = null;
    const shut = this.closed ? null : this.shutDue;
    this.shutDue = null;
    const covers = this.covers.size > 0 && !this.closed ? [...this.covers.values()] : null;
    this.covers.clear();
    const placeDue = this.placeDue;
    this.placeDue = false;
    if (this.closed || (!placeDue && covers === null && this.chunks.length === 0 && this.seams.length === 0 && this.swaps.length === 0 && this.relief === null && far === null && cover === null && walk.length === 0 && sky.length === 0 && rooms === null && shut === null)) return;
    const b: ChunkDrawBatch = { world: this.world, edge: this.grid.edge, ...(this.place !== undefined ? { place: this.place } : {}), chunks: this.chunks, ...(this.seams.length > 0 ? { seams: this.seams } : {}), swaps: this.swaps, ...(this.relief !== null ? { relief: this.relief } : {}), ...(far !== null ? { far } : {}), ...(cover !== null ? { nearCover: cover } : {}), ...(walk.length > 0 ? { walk, walkFeed: this.walkOn } : {}), ...(sky.length > 0 ? { sky } : {}), ...(rooms !== null ? { rooms } : {}), ...(shut !== null ? { shut } : {}), ...(covers !== null ? { cover: covers } : {}), sentAt: wallClock(), joinMs: this.joinMs };
    this.farAdded = [];
    this.farRemoved = [];
    this.relief = null;
    this.chunks = [];
    this.seams = [];
    this.swaps = [];
    this.joinMs = 0;
    this.batches++;
    this.send(b);
  }

  /**
   * Where the near field draws now, eroded by one chunk, and its edge ring ({@link NearCoverWire}),
   * or null when it is what was sent last: the drawn levels' nodes (empty
   * chunks included: the near field is what shows there), else the chunks
   * whose draws were sent.
   */
  private nearCover(): NearCoverWire | null {
    // Each box: its corner and side in chunks, and its level (a node of level L is 2^L chunks a side).
    const boxes: Array<readonly [number, number, number, number, number]> = [];
    const drawnNodes = this.feed.mips?.lod.drawn.nodes?.();
    if (drawnNodes !== undefined) {
      for (const n of drawnNodes) boxes.push([n.nx << n.level, n.ny << n.level, n.nz << n.level, 1 << n.level, n.level]);
    } else {
      const c = { cx: 0, cy: 0, cz: 0 };
      for (const key of this.sent) {
        chunkOfKey(this.grid, key, c);
        boxes.push([c.cx, c.cy, c.cz, 1, 0]);
      }
    }
    let wire: NearCoverWire;
    if (boxes.length === 0) wire = { min: [0, 0, 0], size: [1, 1, 1], cells: new Uint8Array(1), levels: new Uint8Array([NEAR_LEVEL_NONE]) };
    else {
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const [x, y, z, s] of boxes) {
        lo[0] = Math.min(lo[0]!, x);
        lo[1] = Math.min(lo[1]!, y);
        lo[2] = Math.min(lo[2]!, z);
        hi[0] = Math.max(hi[0]!, x + s - 1);
        hi[1] = Math.max(hi[1]!, y + s - 1);
        hi[2] = Math.max(hi[2]!, z + s - 1);
      }
      const size: [number, number, number] = [hi[0]! - lo[0]! + 1, hi[1]! - lo[1]! + 1, hi[2]! - lo[2]! + 1];
      const [sx, sy, sz] = size;
      let cells = new Uint8Array(sx * sy * sz);
      const levels = new Uint8Array(sx * sy * sz).fill(NEAR_LEVEL_NONE);
      for (const [x, y, z, s, level] of boxes) {
        for (let dz = 0; dz < s; dz++) for (let dy = 0; dy < s; dy++) {
          const row = x - lo[0]! + sx * (y + dy - lo[1]! + sy * (z + dz - lo[2]!));
          cells.fill(1, row, row + s);
          levels.fill(level, row, row + s);
        }
      }
      // Eroded by one chunk (a chunk counts when it and every chunk round it is drawn): a minimum over three
      // along each axis in turn is the minimum over the 27. What erosion takes off is the edge ring.
      const drawn = cells;
      const strides = [1, sx, sx * sy];
      for (let a = 0; a < 3; a++) {
        const out = new Uint8Array(cells.length);
        const st = strides[a]!;
        const n = size[a]!;
        for (let i = 0; i < cells.length; i++) {
          const k = Math.floor(i / st) % n;
          out[i] = k > 0 && k < n - 1 && cells[i]! !== 0 && cells[i - st]! !== 0 && cells[i + st]! !== 0 ? 1 : 0;
        }
        cells = out;
      }
      for (let i = 0; i < cells.length; i++) cells[i] = cells[i] !== 0 ? NEAR_COVER_HIDDEN : drawn[i] !== 0 ? NEAR_COVER_EDGE : 0;
      wire = { min: [lo[0]!, lo[1]!, lo[2]!], size, cells, levels };
    }
    const sig = `${wire.min.join(',')}/${wire.size.join(',')}/${wire.cells.length}:${crc32(wire.cells)}:${crc32(wire.levels)}`;
    if (sig === this.coverSent) return null;
    this.coverSent = sig;
    return wire;
  }

  /** The page's GPU bytes of drawn chunks (`[cx, cy, cz, bytes]` repeated): each chunk's `mesh` part; `coarse`: every node's and seam's, summed; `kits`: the kit meshes and textures. */
  drawn(bytes: readonly number[], coarse: number, kits = 0, far = 0): void {
    if (this.closed) return;
    if (this.feed.far != null) this.feed.far.gpuBytes = far;
    // Nothing draws nodes or seams without mip levels.
    if (this.feed.mips != null) this.feed.mips.gpuBytes = coarse;
    if (this.feed.pieces != null) this.feed.pieces.gpuBytes = kits;
    for (let i = 0; i + 3 < bytes.length; i += 4) {
      const cx = bytes[i]!;
      const cy = bytes[i + 1]!;
      const cz = bytes[i + 2]!;
      const key = chunkKey(this.grid, cx, cy, cz);
      // A chunk unloaded since it was drawn keeps no part (its draw went with it).
      if (!this.sent.has(key)) continue;
      this.unseen.delete(key);
      const relief = Math.min(this.reliefSent.get(key) ?? 0, bytes[i + 3]!);
      this.feed.setPart(cx, cy, cz, MESH_PART, bytes[i + 3]! - relief);
      if (this.reliefSent.has(key)) this.feed.setPart(cx, cy, cz, RELIEF_DRAW_PART, relief);
    }
  }

  /**
   * Whether the page shows a level-0 chunk as the near field draws it: true when its draw sent was reported drawn
   * ({@link drawn}), or when it has nothing to draw (empty, or not drawn at level 0: the level choice says what is).
   */
  pageDrew(cx: number, cy: number, cz: number): boolean {
    return !this.unseen.has(chunkKey(this.grid, cx, cy, cz));
  }

  /** A round of the far field's visibility feedback from the page (far-seen.ts): handed to the far field. */
  farSeen(fb: FarSeenWire): void {
    if (this.closed) return;
    this.feed.far?.feedback?.(fb);
  }

  /** What was not sent is dropped, and nothing counts as drawn on the page any more. */
  private forget(): void {
    this.relief = null;
    this.chunks = [];
    this.covers.clear();
    this.seams = [];
    this.swaps = [];
    this.farAdded = [];
    this.farRemoved = [];
    this.sent.clear();
    this.bare.clear();
    this.unseen.clear();
    this.nodesSent.clear();
    this.seamsSent.clear();
  }

  /**
   * The page let go of every draw (its graphics device was lost): all that is drawn now is sent again, the chunks,
   * nodes and seams a slice a task, the far field as its nodes are made again. The walk's blocks go with the page's
   * next walk feed ({@link setWalkFeed}).
   */
  again(): void {
    if (this.closed) return;
    const { chunks, nodes, seams } = this.owed;
    for (const key of this.sent) chunks.add(key);
    for (const id of this.nodesSent) nodes.add(id);
    for (const id of this.seamsSent) seams.add(id);
    this.forget();
    const cover = this.opts.cover;
    if (cover !== undefined) {
      const c = { cx: 0, cy: 0, cz: 0 };
      for (const key of chunks) {
        chunkOfKey(this.grid, key, c);
        cover.removed(c.cx, c.cy, c.cz);
      }
    }
    this.relief = this.reliefNow;
    this.placeDue = this.place !== undefined;
    this.shutDue = this.shutSent === '[]' ? null : (JSON.parse(this.shutSent) as ShutOpeningWire[]);
    this.coverSent = '';
    this.coverDirty = true;
    this.roomsSent = '';
    this.roomsAt = -1;
    this.roomsDue = null;
    this.opts.sky?.skyAgain();
    const far = this.feed.far;
    if (far != null) {
      this.seaFrom = far.sea?.() ?? null;
      this.seaDue = this.seaFrom === null ? undefined : farSeaWire(this.seaFrom);
      far.again?.();
    }
    this.queue();
  }

  private get owing(): boolean {
    return this.owed.chunks.size + this.owed.nodes.size + this.owed.seams.size > 0;
  }

  /** A slice of what {@link again} owes: each draw as it is now, none sent since for a reason of its own. */
  private resend(): void {
    if (!this.owing || this.closed) return;
    const { chunks, nodes, seams } = this.owed;
    const t0 = performance.now();
    const ms = frameSliceMs('voxelDerive');
    const over = (): boolean => performance.now() - t0 >= ms;
    const c = { cx: 0, cy: 0, cz: 0 };
    for (const key of chunks) {
      chunks.delete(key);
      if (this.sent.has(key)) continue;
      chunkOfKey(this.grid, key, c);
      this.chunk(c.cx, c.cy, c.cz, false, false, ALL_DERIVED_PARTS);
      // No longer drawn: the page holds nothing of it.
      if (!this.sent.has(key)) this.dropParts(c.cx, c.cy, c.cz, key);
      if (over()) return;
    }
    for (const id of nodes) {
      nodes.delete(id);
      const [level, nx, ny, nz] = id.split(',').map(Number) as [number, number, number, number];
      if (!this.nodesSent.has(id) && this.feed.mips?.lod.drawn.drawn(level, nx, ny, nz) === true) this.node(level, nx, ny, nz);
      if (over()) return;
    }
    for (const id of seams) {
      seams.delete(id);
      const [level, nx, ny, nz, face] = id.split(',').map(Number) as [number, number, number, number, NodeFace];
      if (!this.seamsSent.has(id)) this.seam(level, nx, ny, nz, face);
      if (over()) return;
    }
  }

  /** The world closed: what was not sent is dropped and the page lets go of every draw. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.forget();
    this.reliefSent.clear();
    this.send({ world: this.world, edge: this.grid.edge, ...(this.place !== undefined ? { place: this.place } : {}), closed: true, chunks: [], swaps: [], sentAt: wallClock(), joinMs: 0 });
  }
}

