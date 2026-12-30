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
 * An edit derives every section within the rules' reach again, and much of
 * what comes out is what the page has: nothing is sent of a chunk none of
 * whose results are others, its grid only where that alone is, its liquid
 * faces or its gas only where they are, and of its surfaces those of the
 * sections that came out otherwise: rubble that settles at the foot of a
 * house moves a few dozen vertices of a chunk that has tens of thousands,
 * several times a second. What is sent says where the draw differs
 * ({@link ChunkDrawWire.within}), so what the page keeps of a place (the
 * shadows cast there) stands everywhere else. The page answers
 * with each drawn chunk's GPU bytes, counted as the chunk's `mesh` part of
 * the stream budget where the world runs.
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
 * Where several views look at the world (a split screen), every picture is sent the same batches, and they say what of
 * the near field is whose ({@link ViewPartWire}).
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
import { joinChangedSurfaces, type JoinedDraw, type JoinTimes, type SectionSurface } from './chunk-join';
import { MESH_CHANGED } from './derived-changes';
import type { DerivedData } from './derived-data';
import type { InstanceList, SurfaceBuffer } from './derived-mesh';
import type { ReliefPart } from './relief-patches';
import type { ReliefSettings } from './relief-settings';
import { shaderGridEntries, shaderGridSide, shaderMaterials, shaderSolidEntry } from './derived-shader';
import type { GasPart } from './derived-gas';
import { liquidBuffers, ownLiquid, type LiquidPart } from './derived-liquid';
import { ALL_DERIVED_PARTS, DERIVED_PART } from './record';
import type { FaceSeam, NodeFace } from './lod-seam';
import { geometryParts, type SwapReport } from './stream-sections';
import type { CellBox } from './stroke';
import type { StreamEvent } from './voxel-streamer';
import type { WalkSource } from './occupancy-walk';
import { WalkBlockFeed, type WalkBlockWire } from './walk-pages';
import type { OpenRegionInfo, OpenRegionStitch } from './open-region-stitch';
import type { SkyColumnWire } from './sky-columns';
import type { GridPlaceWire } from './grid-place';
import { nearCoverOf, type NearCoverWire, type NearNode } from './near-cover';
import { inViewPart, type ViewPart } from './view-parts';
import type { ChunkCoverWire } from './cover-stream';

/** What a chunk's sections changed since its draw last went (the streamer's `chunk` event). */
type ChunkNews = Pick<Extract<StreamEvent, { type: 'chunk' }>, 'shaderOnly' | 'reliefOnly' | 'changed' | 'within' | 'surfaces'>;

/** The derived parts a chunk's draw on the page is made of. */
const DRAWN_PARTS = DERIVED_PART.mesh | DERIVED_PART.shader | DERIVED_PART.liquid | DERIVED_PART.gas;

/**
 * What of a chunk's draw that was sent matters to what may be sent next. `bare`: it held nothing (no surface, instance,
 * liquid or gas: air); the page keeps no draw for such a chunk, so a part arriving there later (a fog body's top over
 * flat ground) goes as a whole draw, never as a part's change it has no draw to give to. `sectioned`: it holds triangles
 * and came with its sections told apart, so one of those can be sent alone. `repainted`: its shader data was sent alone
 * since it was last derived, so its pieces are still of the kits its materials named before.
 */
const SENT = Object.freeze({ bare: 1, sectioned: 2, repainted: 4 });

/** Packing the walk's blocks a batch carries, as a span of the thread the world runs on. */
const WALK_PACK_SPAN = threadProfiler.span('walk blocks packed', 'voxelStream');

/** One chunk's (or, with `level`, one mip node's) change in a batch. */
export interface ChunkDrawWire {
  /** The chunk-tree level (absent: 0, a storage chunk); cx, cy, cz are then the node's coordinates at that level. */
  readonly level?: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /**
   * `draw`: its draw is replaced (nothing to draw removes it); `surface`: it was derived again, and of its draw the
   * surfaces of some sections are others (`surfaces`, maybe none; of a draw that came with its `sections`), or its
   * shader data (where there is a `solid`; its pieces are of the kits that names now); `shader`: only its shader data,
   * which leaves the pieces' kits; `liquid`: only its liquid part (`liquid`, absent: no liquid face any more); `gas`:
   * only its gas part (`gas`, absent: no gas any more); `remove`: no longer drawn.
   */
  readonly kind: 'draw' | 'surface' | 'shader' | 'liquid' | 'gas' | 'remove';
  /** A `surface`, or a `draw` in place of one the page shows: the world's cells everything lies in that it draws otherwise (absent: anywhere in the chunk). */
  readonly within?: CellBox;
  readonly ground?: SurfaceBuffer;
  readonly base?: SurfaceBuffer;
  /** How much of `ground` and `base` each section brought ({@link JoinedDraw.sections}; absent: no section's come alone later). */
  readonly sections?: Uint32Array;
  readonly surfaces?: readonly SectionSurface[];
  /** The bodies of `base` (its last `bodyIndices` indices) as relief patches (absent: the world draws no relief, or not all of the chunk's have come). */
  readonly relief?: ReliefPart;
  readonly instances?: InstanceList;
  /** The grid's one solid entry (0: all air), or −1: its side³ entries are in `cells`. */
  readonly solid?: number;
  readonly cells?: Uint16Array;
  /** Which cells its grid has an entry for (with a grid; {@link JoinedDraw.solidKey}): what a baked near light was made for. */
  readonly solidKey?: number;
  /** The material ids its grid holds (with a grid; ascending): what the page's material pool asks for. */
  readonly materials?: Uint16Array;
  /** Where in the chunk the surfaces of those lie ({@link JoinedDraw.boxes}). */
  readonly boxes?: Uint8Array;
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
 * One picture's part of the near field, in a batch of a world several views look at (view-parts.ts): from this batch on
 * the picture shows the chunks, nodes and seams in it, and the far field where it ends.
 */
export interface ViewPartWire extends ViewPart {
  /** Where the part's near field draws, when that changed (as {@link ChunkDrawBatch.nearCover}). */
  readonly nearCover?: NearCoverWire;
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
  /** The world's relief changed: how the draws carve near surfaces from now on. */
  readonly relief?: ReliefSettings;
  /** The far field's draws changed (applied after `chunks` and `seams`). */
  readonly far?: FarDrawWire;
  /** The occupancy walk's blocks packed or gone (walk-pages.ts), for the page's GPU walk. */
  readonly walk?: readonly WalkBlockWire[];
  /** The page's feed the walk blocks were packed for ({@link ChunkDrawBatcher.setWalkFeed}): the page drops those of another. */
  readonly walkFeed?: number;
  /** Chunk columns' sky heights changed or gone (sky-columns.ts), for lighting on the page. */
  readonly sky?: readonly SkyColumnWire[];
  /** Where the near field draws changed (with the last of its draws, where they come in more than one batch); with {@link parts} each has its own. */
  readonly nearCover?: NearCoverWire;
  /** The pictures' parts of the near field, all of them, when one changed. Until the first are told every picture shows all of it. */
  readonly parts?: readonly ViewPartWire[];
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
  /** `parts`: only these of it are used (absent: all). */
  joinedChunk(cx: number, cy: number, cz: number, times: JoinTimes | undefined, cells: Uint16Array, parts?: number): JoinedDraw | null;
  /** What that joins, by section id: a changed section's surfaces are taken from it (absent, or null: the chunk's draw is sent whole). */
  sectionResults?(cx: number, cy: number, cz: number): ReadonlyArray<DerivedData | null> | null;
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
   * page's collision bodies; `bodiesStand`: only shader data changed or
   * relief patches came, what collides is as it was). With it every chunk event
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
    for (const s of c.surfaces ?? []) for (const b of [s.ground, s.base]) {
      add(b?.vertices);
      add(b?.indices);
    }
    add(c.relief?.patches);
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
  for (const { nearCover } of [b, ...(b.parts ?? [])]) {
    add(nearCover?.cells);
    add(nearCover?.levels);
  }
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
  /** Chunks whose draw was sent and not removed since, and what matters of it to what may be sent next ({@link SENT}). */
  private readonly sent = new Map<number, number>();
  /**
   * Chunks drawn anew (sent with no draw of theirs on the page before) that the page has not yet said it drew: what a
   * scene's readiness waits for, since a draw sent is still to be made and shown there.
   */
  private readonly unseen = new Set<number>();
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
  private relief: ReliefSettings | null = null;
  /** The world's relief as last told (null: not yet). */
  private reliefNow: ReliefSettings | null = null;
  private farAdded: FarNodeDraw[] = [];
  private farRemoved: MipNode[] = [];
  private farSeq = 0;
  /** The last far event's fine fade (null: fine nodes off). */
  private farFade: readonly [number, number] | null = null;
  /** The sea source the last wire was made from, and the wire still to send (undefined: none due; null: the sea went). */
  private seaFrom: FarSeaSource | null = null;
  private seaDue: FarSeaWire | null | undefined = undefined;
  /** The near field's draws or the views' parts changed since the cover last went. */
  private coverDirty = false;
  /** The covers last sent, a part's by its view (all of the near field's by none). */
  private readonly coversSent = new Map<string, string>();
  /** What each view draws (view-parts.ts; none until several look: the one picture draws all there is), and whether the page is to be told. */
  private parts: readonly ViewPart[] = [];
  private partsDue = false;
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
      if ((e.type === 'chunk' && (e.changed & DERIVED_PART.light) !== 0) || e.type === 'unloaded') walk.touch(0, e.cx, e.cy, e.cz);
      else if (e.type === 'node') walk.touch(e.level, e.nx, e.ny, e.nz);
      if (walk.pending) this.queue();
    }
    // What the near field draws changes with the levels drawn (and, without mip levels, with each chunk drawn or gone):
    // the far field and the stamped objects' cut both read it, so it is sent with or without a far field.
    if (e.type === 'unloaded' || e.type === 'levels' || (e.type === 'chunk' && this.feed.mips == null)) {
      this.coverDirty = true;
      this.queue();
    }
    if (e.type === 'parts') {
      this.parts = e.parts;
      this.partsDue = true;
      // (A view that comes back has a new picture, which was told nothing.)
      for (const view of this.coversSent.keys()) if (!e.parts.some((p) => p.view === view)) this.coversSent.delete(view);
      this.coverDirty = true;
      this.queue();
    } else if (e.type === 'unloaded') {
      const key = chunkKey(this.grid, e.cx, e.cy, e.cz);
      if (this.sent.delete(key)) {
        this.push({ cx: e.cx, cy: e.cy, cz: e.cz, kind: 'remove' });
        this.opts.cover?.removed(e.cx, e.cy, e.cz);
      }
    } else if (e.type === 'chunk') this.chunk(e.cx, e.cy, e.cz, e);
    else if (e.type === 'swap') this.swap(e.report);
    else if (e.type === 'relief') {
      this.relief = this.reliefNow = { n: e.n, radius: e.radius };
      this.queue();
    } else if (e.type === 'levels') {
      // Removed first: a chunk drawn again in the same swap (a level change and back) ends drawn.
      for (const n of e.removed) {
        if (n.level === 0) this.undraw(n.nx, n.ny, n.nz);
        else if (this.nodesSent.delete(`${n.level},${n.nx},${n.ny},${n.nz}`)) this.push({ level: n.level, cx: n.nx, cy: n.ny, cz: n.nz, kind: 'remove' });
      }
      for (const n of e.added) {
        if (n.level === 0) this.chunk(n.nx, n.ny, n.nz);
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
    if (!this.sent.delete(key)) return;
    this.push({ cx, cy, cz, kind: 'remove' });
    this.feed.setPart(cx, cy, cz, MESH_PART, 0);
    this.opts.cover?.removed(cx, cy, cz);
  }

  /** A chunk's draw from its sections' results now: what `news` says is another than the page has (absent: it is to be drawn anew, whole). */
  private chunk(cx: number, cy: number, cz: number, news?: ChunkNews): void {
    const key = chunkKey(this.grid, cx, cy, cz);
    const levels = this.feed.mips;
    const drawn = levels == null || levels.lod.drawn.drawn(0, cx, cy, cz);
    const onJoined = this.opts.onJoined;
    if (!drawn && onJoined === undefined) return this.undraw(cx, cy, cz);
    const changed = news?.changed ?? ALL_DERIVED_PARTS;
    // The page has a draw of it to give a part to, or to leave as it is.
    const has = this.sent.get(key) ?? SENT.bare;
    const shown = news !== undefined && drawn && (has & SENT.bare) === 0;
    const derived = news?.shaderOnly !== true;
    // Pieces are of the kits the materials name when their chunk is derived: a repaint before that did not reach them.
    const shader = (changed & DERIVED_PART.shader) !== 0 || (derived && (has & SENT.repainted) !== 0);
    if (shown && onJoined === undefined && !shader && (changed & DRAWN_PARTS) === 0) return this.tellCover(cx, cy, cz, key, news);
    const t0 = performance.now();
    const mesh = (changed & DERIVED_PART.mesh) !== 0;
    const results = shown && mesh && (changed & MESH_CHANGED.pieces) === 0 && (has & SENT.sectioned) !== 0 ? (this.feed.sectionResults?.(cx, cy, cz) ?? null) : null;
    const surfaces = results === null ? null : joinChangedSurfaces(results, news!.surfaces);
    const whole = !shown || (mesh && surfaces === null);
    const parts = (changed & DRAWN_PARTS & ~DERIVED_PART.mesh) | (shader ? DERIVED_PART.shader : 0);
    const d = this.feed.joinedChunk(cx, cy, cz, undefined, this.scratch, onJoined !== undefined ? ALL_DERIVED_PARTS : whole ? DRAWN_PARTS : parts);
    this.joinMs += performance.now() - t0;
    onJoined?.(cx, cy, cz, d, (changed & DERIVED_PART.collision) === 0, drawn);
    if (!drawn) return this.undraw(cx, cy, cz);
    if (d === null) {
      this.unseen.delete(key);
      if (this.sent.delete(key)) {
        this.push({ cx, cy, cz, kind: 'remove' });
        // The chunk stays resident with no draw: the page reports no bytes for a removed draw, so its parts go here.
        this.feed.setPart(cx, cy, cz, MESH_PART, 0);
        this.opts.cover?.removed(cx, cy, cz);
      }
      return;
    }
    const cells = d.solid < 0 ? this.scratch.slice() : undefined;
    const grid = { solid: d.solid, ...(d.solidKey !== undefined ? { solidKey: d.solidKey } : {}), ...(cells !== undefined ? { cells } : {}), ...(d.materials !== undefined ? { materials: d.materials } : {}), ...(d.boxes !== undefined ? { boxes: d.boxes } : {}) };
    const own = <T extends Uint8Array | Uint16Array | Uint32Array>(a: T): T => (this.copy ? (a.slice() as T) : a);
    const liquid = d.liquid === null ? {} : { liquid: ownLiquid(d.liquid, own) };
    const gas = d.gas === null ? {} : { gas: { runCount: d.gas.runCount, runs: own(d.gas.runs), densities: own(d.gas.densities) } };
    if (!whole) {
      if (surfaces !== null || (shader && derived)) this.push({ cx, cy, cz, kind: 'surface', within: news!.within, surfaces: surfaces ?? [], ...(shader ? grid : {}) });
      else if (shader) this.push({ cx, cy, cz, kind: 'shader', ...grid });
      if (shader) this.sent.set(key, derived ? has & ~SENT.repainted : has | SENT.repainted);
      if ((changed & DERIVED_PART.liquid) !== 0) this.push({ cx, cy, cz, kind: 'liquid', ...liquid });
      if ((changed & DERIVED_PART.gas) !== 0) this.push({ cx, cy, cz, kind: 'gas', ...gas });
      return this.tellCover(cx, cy, cz, key, news);
    }
    this.tellCover(cx, cy, cz, key, news);
    const within = shown ? { within: news.within } : {};
    // A draw sent again over one the page shows (an edit, its patches) leaves the chunk drawn meanwhile.
    if (!this.sent.has(key)) this.unseen.add(key);
    const triangles = d.ground.indices.length + d.base.indices.length > 0;
    this.sent.set(key, (triangles || d.instances.count > 0 || d.liquid !== null || d.gas !== null ? 0 : SENT.bare) | (triangles && d.sections !== undefined ? SENT.sectioned : 0));
    const surface = (s: SurfaceBuffer): SurfaceBuffer => ({ vertexCount: s.vertexCount, vertices: own(s.vertices), indices: own(s.indices) });
    const relief = d.relief === undefined ? {} : { relief: { patches: own(d.relief.patches), bodyIndices: d.relief.bodyIndices } };
    this.push({ cx, cy, cz, kind: 'draw', ...within, ground: surface(d.ground), base: surface(d.base), ...(d.sections !== undefined ? { sections: d.sections } : {}), ...relief, instances: { count: d.instances.count, data: own(d.instances.data) }, ...grid, ...liquid, ...gas });
  }

  /**
   * What grows on a chunk drawn hears what changed there: a cell's shape by whichever output of it differs, and nothing
   * where only relief patches came, which stand on the same cells.
   */
  private tellCover(cx: number, cy: number, cz: number, key: number, news: ChunkNews | undefined): void {
    const { cover } = this.opts;
    if (cover === undefined) return;
    const changed = news?.changed ?? ALL_DERIVED_PARTS;
    cover.drawn(cx, cy, cz, news?.reliefOnly === true && this.sent.has(key) ? 0 : geometryParts(changed) ? changed | DERIVED_PART.mesh : changed);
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
    const near = this.nearField(this.coverDirty && !owing);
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
    if (this.closed || (!placeDue && covers === null && this.chunks.length === 0 && this.seams.length === 0 && this.swaps.length === 0 && this.relief === null && far === null && near.nearCover === undefined && near.parts === undefined && walk.length === 0 && sky.length === 0 && rooms === null && shut === null)) return;
    const b: ChunkDrawBatch = { world: this.world, edge: this.grid.edge, ...(this.place !== undefined ? { place: this.place } : {}), chunks: this.chunks, ...(this.seams.length > 0 ? { seams: this.seams } : {}), swaps: this.swaps, ...(this.relief !== null ? { relief: this.relief } : {}), ...(far !== null ? { far } : {}), ...near, ...(walk.length > 0 ? { walk, walkFeed: this.walkOn } : {}), ...(sky.length > 0 ? { sky } : {}), ...(rooms !== null ? { rooms } : {}), ...(shut !== null ? { shut } : {}), ...(covers !== null ? { cover: covers } : {}), sentAt: wallClock(), joinMs: this.joinMs };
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

  /** What a batch says of where the near field draws, and in which picture ({@link ViewPartWire}): nothing when that is as it was sent. `covers`: read where. */
  private nearField(covers: boolean): Pick<ChunkDrawBatch, 'nearCover' | 'parts'> {
    if (this.parts.length === 0) {
      const nearCover = covers ? this.nearCover(null, '') : null;
      return nearCover === null ? {} : { nearCover };
    }
    const due = this.partsDue;
    this.partsDue = false;
    const parts = this.parts.map((p): ViewPartWire => {
      const nearCover = covers ? this.nearCover(p, p.view) : null;
      return nearCover === null ? p : { ...p, nearCover };
    });
    return due || parts.some((p) => p.nearCover !== undefined) ? { parts } : {};
  }

  /**
   * Where the near field draws now in a view's part (null: everywhere), or null when it is what was sent last as
   * `of`'s: the drawn levels' nodes (empty chunks included: the near field is what shows there), else the chunks
   * whose draws were sent.
   */
  private nearCover(part: ViewPart | null, of: string): NearCoverWire | null {
    const nodes: NearNode[] = [];
    const { edge } = this.grid;
    const add = (x: number, y: number, z: number, level: number): void => {
      const side = 1 << level;
      if (inViewPart(part, x * side * edge, z * side * edge, side * edge)) nodes.push([x * side, y * side, z * side, side, level]);
    };
    const drawn = this.feed.mips?.lod.drawn.nodes?.();
    if (drawn !== undefined) for (const n of drawn) add(n.nx, n.ny, n.nz, n.level);
    else {
      const c = { cx: 0, cy: 0, cz: 0 };
      for (const key of this.sent.keys()) {
        chunkOfKey(this.grid, key, c);
        add(c.cx, c.cy, c.cz, 0);
      }
    }
    const wire = nearCoverOf(nodes);
    const sig = `${wire.min.join(',')}/${wire.size.join(',')}/${wire.cells.length}:${crc32(wire.cells)}:${crc32(wire.levels)}`;
    if (sig === this.coversSent.get(of)) return null;
    this.coversSent.set(of, sig);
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
      this.feed.setPart(cx, cy, cz, MESH_PART, bytes[i + 3]!);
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
    for (const key of this.sent.keys()) chunks.add(key);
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
    this.coversSent.clear();
    this.partsDue = this.parts.length > 0;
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
      this.chunk(c.cx, c.cy, c.cz);
      // No longer drawn: the page holds nothing of it.
      if (!this.sent.has(key)) this.feed.setPart(c.cx, c.cy, c.cz, MESH_PART, 0);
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
    this.send({ world: this.world, edge: this.grid.edge, ...(this.place !== undefined ? { place: this.place } : {}), closed: true, chunks: [], swaps: [], sentAt: wallClock(), joinMs: 0 });
  }
}

