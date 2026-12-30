/**
 * The derive side of the voxel streamer: what is built from the resident
 * voxels (meshes, collision, navigation, light, shader data) is built per
 * **section**, a cube of 8, 16 or 32 cells inside a 32³ storage chunk, so
 * an edit re-derives only the sections within the rules' reach of the
 * cells it changed, not the whole chunks around them.
 *
 * - **Jobs.** Wanted sections are sent per chunk: the chunk's payload and
 *   its apron (R deep, as for a whole-chunk derive) with the section ids;
 *   the worker fills the chunk's neighbourhood once and derives each
 *   section from it. An edit touching fewer chunks than there are workers
 *   splits each chunk's sections over the pool; otherwise, and for loads,
 *   one job a chunk.
 * - **Staleness.** Every section has its own input stamp, moved by any
 *   change within R of it (an edit, a neighbour landing, a refreshed
 *   chunk). A result is kept only while the stamps of its sections are the
 *   ones its job was sent with, so a change elsewhere in the same chunk
 *   does not throw away a result it cannot have changed.
 * - **Atomic swaps.** Every section one edit makes stale joins the edit's
 *   group. Results for a group are held, and the old results (and so the
 *   meshes and colliders drawn from them) stay until every section of the
 *   group has its new one and every chunk a refresh is reading again has
 *   landed; then all are swapped in one go and a `swap` event reports the
 *   group. A change that makes a section of a group still open stale merges
 *   its group into that one: no frame shows half a change. (An edit is held
 *   back until such a group has swapped, stream-edits.ts: a merged group
 *   waits for all of its results anew.) The voxels themselves change at
 *   once: reads see an edit as soon as it is applied. The coarser levels'
 *   drawn nodes an edit changes swap with it
 *   too (stream-mips.ts), and the seams between levels that read the
 *   group's chunks or those nodes are rebuilt from the held results before
 *   it swaps, and go in with it (stream-seams.ts).
 */
import type { FlowField } from './water/flow';
import { apronBytes, apronTransfer, buildApron, dependentChunks, type Apron } from './apron';
import { rulesRef, type AssemblyRuleSet } from './assembly';
import { joinSections, joinSectionsForDraw, type JoinedChunk, type JoinedDraw, type JoinTimes } from './chunk-join';
import { payloadTransfer, type ChunkPayload } from './chunk-wire';
import { chunkInWorld, chunkKey, chunkKeyOrNone, sectionGrid, type CellGrid, type ChunkGrid, type SectionEdge } from './coords';
import { partsApronRadius, SURFACE_KEEPING_PARTS, type SectionResult } from './derive-assembly';
import { cutByCost, sectionCostUnits } from './derive-cost';
import { changedParts, drawnOtherwise, MESH_CHANGED } from './derived-changes';
import { derivedBytes, hashDerived, type DerivedData } from './derived-data';
import { EDGE_REACH } from './edge-cases';
import type { DirtyTracker } from './dirty-tracker';
import { ALL_DERIVED_PARTS, DERIVED_PART } from './record';
import type { VoxelStoreCandidate } from './store';
import type { ChunkBox } from './grid-place';
import { airThrough, OneValueResults, sectionValues } from './one-value';
import { chunkCells, emptyBox, growBox, type CellBox } from './stroke';
import type { DeriveInput, DeriveOutput, JobLane } from './stream-job';
import type { SeamSurface } from './lod-seam';
import type { PieceTable } from './piece-table';
import type { EditHold } from './stream-seams';
import { SampleRing, type WorkerPool } from './worker-pool';

/** What one edit's atomic swap cost, from the edit to the swap. */
export interface SwapReport {
  /** The edit groups swapped together (edits asked for together that share a section, and what was rebuilt with them, are one group). */
  readonly groups: readonly number[];
  /** Sections whose new results were swapped in. */
  readonly sections: number;
  /** Derive jobs sent for them. */
  readonly jobs: number;
  /** Worker µs of those jobs: summed, and the longest one. */
  readonly workerUs: { readonly sum: number; readonly max: number };
  /** Main-thread ms building their aprons and payloads. */
  readonly mainMs: number;
  /** Per section: µs of its mesh producers (the surfaces and pieces), and of its whole derive. */
  readonly meshUs: readonly number[];
  readonly deriveUs: readonly number[];
  /** ms from the edit (or the refresh) to the swap. */
  readonly ms: number;
  /** The coarser levels' nodes (level, nx, ny, nz) whose new results went in with the swap (drawn nodes the edit changed). */
  readonly nodes: ReadonlyArray<readonly [number, number, number, number]>;
  /** The storage chunks whose draws the swap replaces (their `chunk` events came just before it), in key order. */
  readonly chunks: ReadonlyArray<readonly [number, number, number]>;
  /**
   * The surfaces, collision, navigation, light and occupancy of every section of the swap stand: it brought only
   * shader data or the media's parts. What the chunks took from streaming since the last swap does not count.
   */
  readonly shaderOnly: boolean;
}

/** A chunk's derive results and events, as the streamer reports them (derive units are sections). */
export type SectionEvent =
  | { readonly type: 'derived' | 'shader' | 'liquid' | 'gas'; readonly cx: number; readonly cy: number; readonly cz: number }
  /**
   * A storage chunk's sections have new results (all that one task brings:
   * an edit group's swap, or one job's answer): its joined draw
   * ({@link SectionDerives.joinedChunk}) is to be replaced. `parts`: what
   * changed (DERIVED_PART bits; every part when a section derived whole).
   * `shaderOnly`: the surfaces, collision, navigation, light and occupancy
   * stand: only the shader data or the liquid part (or both) changed, as
   * `parts` says. `reliefOnly`: only the
   * relief patches came (relief was turned on): the surfaces, collision,
   * navigation, light and occupancy are byte for byte
   * what they were, so bodies stand. `last`: the last of those told of
   * together (a swap's, a job's: what goes with all of them can go now).
   *
   * `parts` is what was derived again, most of which may have come out as it was: `changed` is what did not
   * (DERIVED_PART bits, with {@link MESH_CHANGED}'s for the mesh; every part of a first result), `within` the box of
   * cells everything that changed lies in, and `surfaces` the sections (by id) whose ground or base is another one, by
   * those bits.
   */
  | {
      readonly type: 'chunk';
      readonly cx: number;
      readonly cy: number;
      readonly cz: number;
      readonly shaderOnly: boolean;
      readonly reliefOnly: boolean;
      readonly parts: number;
      readonly changed: number;
      readonly within: CellBox;
      readonly surfaces: ReadonlyMap<number, number>;
      readonly last?: true;
    }
  | { readonly type: 'swap'; readonly report: SwapReport };

/**
 * The voxels a derive reads: the resident world as the game sees it (the
 * base chunks with the runtime overlay laid over them).
 */
export interface DeriveView extends Pick<VoxelStoreCandidate, 'grid' | 'voxelAt' | 'chunkReader'> {
  chunkForm(cx: number, cy: number, cz: number): 'absent' | 'uniform' | 'stored';
  /** A chunk's content for a job (its own arrays: they move to the worker). */
  chunkPayload(cx: number, cy: number, cz: number): ChunkPayload;
  /** The one value of a chunk or of each of its bricks (store.ts; absent: none is told, and every section is derived). */
  chunkBricks?(cx: number, cy: number, cz: number): number | ((brick: number) => number);
}

/** What the section derives need from the streamer that owns the chunks. */
export interface SectionHost {
  readonly store: DeriveView;
  readonly grid: ChunkGrid;
  readonly gridId: number;
  readonly pool: WorkerPool;
  readonly tracker: DirtyTracker;
  /** The dependency radius R (the rules' job radius). */
  readonly radius: number;
  readonly rules: AssemblyRuleSet | undefined;
  /** The world's kit piece table the derives choose pieces from (null: none, the default pieces). */
  pieceTable(): PieceTable | null;
  /** The passing boxes that reach chunk (cx, cy, cz) (collision-pass.ts; absent, or undefined: none). */
  passNear?(cx: number, cy: number, cz: number): Float32Array | undefined;
  /** The world's flow records a derive of chunk (cx, cy, cz) hands its liquid (absent, or null: none reach it; stream-flow.ts). */
  flowNear?(cx: number, cy: number, cz: number): FlowField | null;
  /** Whether level-0 sections derive their relief patches beside their surfaces (absent: never). */
  relief?(): boolean;
  readonly counters: { derives: number; shaderDerives: number; liquidDerives: number; gasDerives: number; staleRefused: number; deriveChecks: number; swaps: number; airDerives: number; oneValueDerives: number; cancelledDerives: number; cutDerives: number; cutJobs: number };
  readonly rings: { readonly apronMs: SampleRing; readonly apronBytes: SampleRing; readonly deriveUs: SampleRing; readonly joinUs: SampleRing };
  isResident(cx: number, cy: number, cz: number): boolean;
  /** The only chunks that can ever be resident (a structure grid's read box; absent or null: any). */
  readonly extent?: ChunkBox | null;
  /** Whether a chunk that is not resident is on its way (being read or decoded, or inside the load ring and not held back by the budget). */
  coming(cx: number, cy: number, cz: number): boolean;
  /** Lane and distance² for a chunk's work outside an edit. */
  lane(cx: number, cy: number, cz: number): JobLane;
  distance2(cx: number, cy: number, cz: number): number;
  /**
   * A number that is another one whenever the order of the streaming chunks may have changed enough to be worked out
   * again ({@link OrderStamp}). `dry`: nothing of the last order is left, so any change counts, however small.
   */
  restOrderStamp?(dry: boolean): number;
  setPart(cx: number, cy: number, cz: number, part: string, bytes: number): boolean;
  emit(e: SectionEvent): void;
  poke(): void;
  /** Wanted sections are about to be sent: what else their jobs would show joins them first (edits waiting to be asked for, stream-edits.ts). */
  sending?(): void;
  /**
   * Whether a chunk's streaming derives go out now (absent: always). One that
   * may not keeps its sections wanted, sent once it may (an edit's always go).
   */
  deriveNow?(cx: number, cy: number, cz: number): boolean;
  /**
   * What a group (its ids) waits for besides its sections: the drawn mip
   * nodes its edits changed, and the seams reading them or its chunks,
   * rebuilt from `surfaces` (the group's results as they will be drawn);
   * `ready` when they are. Null: nothing to wait for.
   */
  seamHold?(groups: readonly number[], chunks: ReadonlyArray<readonly [number, number, number]>, surfaces: (cx: number, cy: number, cz: number, axis: number, plane: number) => SeamSurface[] | undefined, ready: () => void): EditHold | null;
}

/** Every part of a result, as {@link changedParts} names them. */
const EVERY_CHANGE = ALL_DERIVED_PARTS | MESH_CHANGED.ground | MESH_CHANGED.base | MESH_CHANGED.pieces;

/** What a section's result `now` changed of the one before it ({@link changedParts}; every part where one of them is air, or it is the first). */
function changedBy(was: DeriveOutput | null, now: DeriveOutput): number {
  if (was === null) return EVERY_CHANGE;
  if (was.assembly === null || now.assembly === null) return was.assembly === now.assembly ? 0 : EVERY_CHANGE;
  return was.assembly === now.assembly ? 0 : changedParts(was.assembly, now.assembly);
}

/** The sections a change would make stale ({@link SectionDerives.reach}). */
export interface SectionReach {
  /** By section key. */
  readonly sections: readonly number[];
  /** An open group still waits for the new result of one that is not due (a cut load's does not count: it is no change, and is taken along). */
  readonly busy: boolean;
  /** One is wanted: it goes out with the next jobs. */
  readonly due: boolean;
}

interface Section {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly key: number;
  /** Its id in its chunk (sectionIdOf). */
  readonly id: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly chunk: number;
  derive: 'no' | 'yes' | 'edit';
  /** The derived parts the pending derive must rebuild (DERIVED_PART bits). */
  parts: number;
  /** Live job (0: none). */
  job: number;
  /** Input stamp: moves with every change within R. */
  stamp: number;
  derived: DeriveOutput | null;
  group: EditGroup | null;
  /** A new result waiting for its group to swap. */
  held: DeriveOutput | null;
  heldTimes: SectionResult['times'] | null;
  /** The pending derive is wanted only for its relief patches (its other outputs cannot change). */
  reliefOnly: boolean;
  /** Where the voxels it reads changed since its last result went in (null: nowhere, or it has had none; 'all': it is wanted for more than cells). */
  moved: CellBox | 'all' | null;
  /** It reaches a chunk past the streamer's extent, which is never resident (worked out when first asked). */
  pastExtent?: boolean;
}

/** What the sections of a chunk that took new results in one task changed (the `chunk` event's fields). */
interface TouchedChunk {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  shaderOnly: boolean;
  reliefOnly: boolean;
  parts: number;
  changed: number;
  readonly within: CellBox;
  readonly surfaces: Map<number, number>;
}

/** A derive job on its way, as its answer is read. */
interface SentJob {
  readonly id: number;
  /** The sections it derives, then those that go in with them on a result another gave (`given`). */
  readonly part: readonly Section[];
  /** Each section's input stamp when it was sent. */
  readonly stamps: readonly number[];
  readonly given: readonly DeriveOutput[];
  /** By derived section: the one value it is through and round about (one-value.ts), or -1. */
  readonly values: readonly number[];
  readonly pieces: PieceTable | null;
}

interface EditGroup {
  readonly ids: number[];
  readonly members: Set<Section>;
  readonly waiting: Set<Section>;
  /** Chunks a refresh is reading again: the group swaps only after each has landed. */
  readonly chunks: Set<number>;
  startedAt: number;
  open: boolean;
  jobs: number;
  workerUs: number;
  workerUsMax: number;
  mainMs: number;
  /** The drawn nodes and seams swapping with the group: being rebuilt, or none needed ('none'); null: not asked yet. */
  seams: EditHold | 'none' | null;
  /**
   * A chunk's streaming derive cut into several jobs (no edit): its sections go in together once all are back, with
   * no seams of their own to hold and no `swap` reported (nothing was edited).
   */
  readonly load: boolean;
}

const EMPTY_OUTPUT: DeriveOutput = Object.freeze({ solid: 0, exposed: 0, mask: null, hash: 0, assembly: null, shader: null });

/**
 * A flag an invalidation may carry beside its DERIVED_PART bits: the
 * sections holding the change's cells derive whole, though the change
 * itself feeds only the shader data. A paint that moves cells to another
 * kit's pieces needs it: a cell's piece reads its own material only, so
 * nothing past those sections changes geometry. Its bit lies well above
 * the parts', so a part added later never lands on it.
 */
export const PIECES_AT_CELLS = 1 << 16;
if ((PIECES_AT_CELLS & Object.values(DERIVED_PART).reduce((m, bit) => m | bit, 0)) !== 0) throw new RangeError('the pieces flag is a derived part\'s bit');

export { SURFACE_KEEPING_PARTS };

/** Whether parts (DERIVED_PART bits) include any output the assembly evaluation builds (anything but the shader data and the media's parts). */
export function geometryParts(parts: number): boolean {
  return (parts & ALL_DERIVED_PARTS & ~SURFACE_KEEPING_PARTS) !== 0;
}

/** The sections of a chunk, as section-grid coordinates. */
export function sectionsOfChunk(grid: ChunkGrid, sections: CellGrid, cx: number, cy: number, cz: number): Array<{ sx: number; sy: number; sz: number }> {
  const n = grid.edge / sections.edge;
  const out: Array<{ sx: number; sy: number; sz: number }> = [];
  for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) out.push({ sx: cx * n + x, sy: cy * n + y, sz: cz * n + z });
  return out;
}

function cloneApron(a: Apron): Apron {
  return { edge: a.edge, radius: a.radius, dense: a.dense.slice(), uniform: a.uniform.slice(), offsets: a.offsets.slice(), values: a.values.slice() };
}

/**
 * A number that changes whenever what it is told does: what is ordered by that is ordered again only then. Places may
 * drift up to `slack` (on each axis) from where they were when it last changed: every soldier of a crowd is a place,
 * and one of them always moves.
 */
export class OrderStamp {
  private stamp = 0;
  private was: readonly number[] = [];
  private stood: readonly number[] = [];

  of(now: readonly number[], places: readonly number[] = [], slack = 0): number {
    const same =
      now.length === this.was.length &&
      places.length === this.stood.length &&
      now.every((v, i) => Object.is(v, this.was[i])) &&
      places.every((v, i) => Math.abs(v - this.stood[i]!) <= slack);
    if (same) return this.stamp;
    this.was = now;
    this.stood = places;
    return ++this.stamp;
  }

  /** A new number whatever the last one was told. */
  next(): number {
    return ++this.stamp;
  }
}

interface RestEntry {
  readonly ck: number;
  readonly d2: number;
}

interface WantedState {
  readonly byChunk: Map<number, Section[]>;
  readonly edits: Set<number>;
  readonly nearHeap: RestEntry[];
  readonly farHeap: RestEntry[];
  readonly added: number[];
  stamp: number;
  built: boolean;
}

function restLess(a: RestEntry, b: RestEntry): boolean {
  return a.d2 < b.d2 || (a.d2 === b.d2 && a.ck < b.ck);
}

function restSiftDown(heap: RestEntry[], i: number): void {
  const n = heap.length;
  const item = heap[i]!;
  while (true) {
    const l = (i << 1) + 1;
    if (l >= n) break;
    const r = l + 1;
    const child = r < n && restLess(heap[r]!, heap[l]!) ? r : l;
    if (!restLess(heap[child]!, item)) break;
    heap[i] = heap[child]!;
    i = child;
  }
  heap[i] = item;
}

function restHeapify(heap: RestEntry[]): void {
  for (let i = (heap.length >> 1) - 1; i >= 0; i--) restSiftDown(heap, i);
}

function restHeapPush(heap: RestEntry[], entry: RestEntry): void {
  let i = heap.length;
  heap.push(entry);
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (!restLess(entry, heap[p]!)) break;
    heap[i] = heap[p]!;
    i = p;
  }
  heap[i] = entry;
}

function restHeapPop(heap: RestEntry[]): RestEntry {
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    restSiftDown(heap, 0);
  }
  return top;
}

function addWanted(wanted: Set<Section>, st: WantedState, s: Section): void {
  if (!wanted.has(s)) {
    wanted.add(s);
    let list = st.byChunk.get(s.chunk);
    if (list === undefined) {
      st.byChunk.set(s.chunk, [s]);
      if (st.built && s.derive !== 'edit') st.added.push(s.chunk);
    } else list.push(s);
  }
  if (s.derive === 'edit') st.edits.add(s.chunk);
}

function deleteWanted(wanted: Set<Section>, st: WantedState, s: Section): void {
  if (!wanted.delete(s)) return;
  const list = st.byChunk.get(s.chunk);
  if (list === undefined) return;
  const idx = list.indexOf(s);
  if (idx >= 0) list.splice(idx, 1);
  if (list.length === 0) {
    st.byChunk.delete(s.chunk);
    st.edits.delete(s.chunk);
  } else if (st.edits.has(s.chunk) && !list.some((x) => x.derive === 'edit')) {
    st.edits.delete(s.chunk);
    if (st.built) st.added.push(s.chunk);
  }
}

function takeWantedChunk(wanted: Set<Section>, st: WantedState, ck: number): Section[] | undefined {
  const list = st.byChunk.get(ck);
  if (list === undefined) return undefined;
  st.byChunk.delete(ck);
  st.edits.delete(ck);
  for (let i = 0; i < list.length; i++) wanted.delete(list[i]!);
  return list;
}

function chunkKeyIfInt(g: CellGrid, x: number, y: number, z: number): number {
  if ((x | 0) !== x || (y | 0) !== y || (z | 0) !== z) return -1;
  return chunkKeyOrNone(g, x, y, z);
}

export class SectionDerives {
  readonly sections: CellGrid;
  /** Sections a chunk edge. */
  readonly perAxis: number;
  private readonly bySection = new Map<number, Section>();
  private readonly byChunk = new Map<number, Section[]>();
  /** Chunks found to have a result of every section ({@link chunkReady} is asked for thousands of them many times a second). */
  private readonly whole = new Set<number>();
  private readonly wanted = new Set<Section>();
  private readonly wantedState: WantedState = { byChunk: new Map(), edits: new Set(), nearHeap: [], farHeap: [], added: [], stamp: -1, built: false };
  /** Live jobs: their sections, in the order sent. */
  private readonly jobs = new Map<number, Section[]>();
  /** What sections of one voxel through and round about gave (one-value.ts): the others like them get it without a job. */
  private readonly alike = new OneValueResults<DeriveOutput>();
  /** Chunks a refresh is reading again → the group waiting on them. */
  private readonly chunkGroups = new Map<number, EditGroup>();
  /** Sections waiting for their chunk's neighbours, by chunk key: a neighbour's landing wants them again. */
  private readonly blocked = new Map<number, Set<Section>>();
  /**
   * Blocked sections kept in their edit group because the neighbours they
   * wait for are coming: the edit swaps (and is reported) only once they
   * derive, so its whole change lands in one swap. One whose neighbours
   * stop coming leaves its group at the next request.
   */
  private readonly heldBlocked = new Set<Section>();
  /** Open groups by every id they answer to (a merged group keeps the ids of those merged into it). */
  private readonly groups = new Map<number, EditGroup>();
  private stampSeq = 0;
  private groupSeq = 0;
  /** Chunks whose sections took new results in this task, not yet announced: chunk key → what changed (DERIVED_PART bits), whether only those the surfaces keep. */
  private readonly touched = new Map<number, TouchedChunk>();
  /**
   * Worker µs a section spent evaluating the rules (classes and every pass
   * the set has: cases, runs, forms), over all sections and over those whose
   * result draws pieces: what the case pass costs where the world runs.
   */
  readonly evaluateUs = { all: new SampleRing(), pieces: new SampleRing() };
  /** Worker µs a level-0 section building its relief patches (when the streamer asks for them). */
  readonly reliefUs = new SampleRing();
  /** Per level-0 section derived (worker µs): its open regions, its mesh producers, and its whole derive. */
  readonly regionsUs = { regions: new SampleRing(), mesh: new SampleRing(), derive: new SampleRing() };

  constructor(
    private readonly host: SectionHost,
    edge: SectionEdge,
    /** Main-thread ms an update (or an edit) may spend building an edit's jobs, asked each time. */
    private readonly editMsPerUpdate: () => number,
  ) {
    const e = host.grid.edge;
    if (edge > e || e % edge !== 0) throw new RangeError(`section edge ${edge} for chunks of ${e}`);
    if (edge < e && host.rules === undefined) throw new RangeError('sections smaller than a chunk need assembly rules');
    if (host.radius > edge) throw new RangeError(`dependency radius ${host.radius} past a section of ${edge}`);
    this.sections = sectionGrid(edge);
    this.perAxis = e / edge;
  }

  /** Live derive jobs. */
  get deriving(): number {
    return this.jobs.size;
  }

  /** A section's current result (null: none yet, or a rebuild pending); `drawn`: its newest committed result even while a rebuild is pending. */
  derivedOf(sx: number, sy: number, sz: number, drawn = false): DeriveOutput | null {
    const k = chunkKeyIfInt(this.sections, sx, sy, sz);
    if (k < 0) return null;
    const s = this.bySection.get(k);
    return s === undefined || (s.derive !== 'no' && !drawn) ? null : s.derived;
  }

  *derived(): IterableIterator<{ cx: number; cy: number; cz: number; result: DeriveOutput }> {
    for (const s of this.bySection.values()) if (s.derive === 'no' && s.derived !== null) yield { cx: s.sx, cy: s.sy, cz: s.sz, result: s.derived };
  }

  /**
   * A storage chunk's sections joined into one draw (chunk-join.ts): each
   * section's newest committed result, so a section waiting for its group's
   * swap still gives the result drawn before it. Null when no section of the
   * chunk has an assembly result (not resident, air, or derived without
   * rules).
   */
  joinedChunk(cx: number, cy: number, cz: number, times?: JoinTimes): JoinedChunk | null {
    const results = this.sectionResults(cx, cy, cz);
    if (results === null) return null;
    const t0 = performance.now();
    const out = joinSections(this.host.grid.edge, this.sections.edge, results, times);
    this.host.rings.joinUs.add((performance.now() - t0) * 1000);
    return out;
  }

  /** {@link joinedChunk} as a renderer uploads it: the shader grid's entries written into `cells`, `parts` of it joined (chunk-join.ts `joinSectionsForDraw`). */
  joinedDraw(cx: number, cy: number, cz: number, cells: Uint16Array, times?: JoinTimes, parts?: number): JoinedDraw | null {
    const results = this.sectionResults(cx, cy, cz);
    if (results === null) return null;
    const t0 = performance.now();
    const out = joinSectionsForDraw(this.host.grid.edge, this.sections.edge, results, cells, times, parts);
    this.host.rings.joinUs.add((performance.now() - t0) * 1000);
    return out;
  }

  /** A chunk's sections' newest committed assembly results by section id (null: none of them has one): what {@link joinedChunk} joins, apart. */
  sectionResults(cx: number, cy: number, cz: number): Array<DerivedData | null> | null {
    const k = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    if (k < 0) return null;
    const list = this.byChunk.get(k);
    if (list === undefined) return null;
    const results = new Array<DerivedData | null>(list.length).fill(null);
    let any = false;
    for (const s of list) {
      const a = s.derived?.assembly ?? null;
      results[s.id] = a;
      any ||= a !== null;
    }
    return any ? results : null;
  }

  /**
   * Whether a chunk has sections and each has had a result (what it draws is known; air included), or waits for a
   * chunk that is not coming (past the load ring: drawn as the world's edge until that chunk lands; those do not count
   * without `orStranded`).
   */
  chunkReady(cx: number, cy: number, cz: number, orStranded = true): boolean {
    const k = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    if (k < 0) return false;
    if (this.whole.has(k)) return true;
    const list = this.byChunk.get(k);
    if (list === undefined) return false;
    let whole = true;
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      if (s.derived !== null) continue;
      if (!orStranded || !this.stranded(s)) return false;
      whole = false;
    }
    // A section keeps a result from its first on, as long as its chunk is there.
    if (whole) this.whole.add(k);
    return true;
  }

  /**
   * Whether a section of a chunk is stranded (no result and none coming while the world stays as loaded); with `lo` and
   * `hi` (cells), only a section reaching those heights counts; with `near` (cells: x, z and a reach), only one whose
   * side lies within the reach of that point.
   */
  chunkStranded(cx: number, cy: number, cz: number, lo = -Infinity, hi = Infinity, near?: readonly [number, number, number]): boolean {
    const k = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    if (k < 0) return false;
    const list = this.byChunk.get(k);
    if (list === undefined) return false;
    const e = this.sections.edge;
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      if (s.sy * e > hi || (s.sy + 1) * e <= lo) continue;
      if (near !== undefined && (s.sx * e - near[2] > near[0] || (s.sx + 1) * e + near[2] <= near[0] || s.sz * e - near[2] > near[1] || (s.sz + 1) * e + near[2] <= near[1])) continue;
      if (this.stranded(s)) return true;
    }
    return false;
  }

  /** A chunk's section input stamps by section id (null: it has no sections): what a result derived from it is checked against. */
  stampsOf(cx: number, cy: number, cz: number): number[] | null {
    const k = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    if (k < 0) return null;
    const list = this.byChunk.get(k);
    if (list === undefined) return null;
    const out = new Array<number>(list.length).fill(0);
    for (const s of list) out[s.id] = s.stamp;
    return out;
  }

  /** Whether every section of a chunk has its result of its inputs as they are now (none being rebuilt). */
  chunkCurrent(cx: number, cy: number, cz: number): boolean {
    const k = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    if (k < 0) return false;
    const list = this.byChunk.get(k);
    return list !== undefined && list.every((s) => s.derive === 'no' && (s.derived !== null || this.stranded(s)));
  }

  /** Whether every section of a chunk can derive now: the chunk and every chunk its sections reach are resident. */
  chunkDerivable(cx: number, cy: number, cz: number): boolean {
    const k = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    if (k < 0) return false;
    const list = this.byChunk.get(k);
    return list !== undefined && list.every((s) => this.canDerive(s));
  }

  /** Whether a section of a chunk without a result yet waits for a neighbour chunk that is not resident (the coverage bench's reason). */
  chunkBlocked(cx: number, cy: number, cz: number): boolean {
    const list = this.byChunk.get(chunkKey(this.host.grid, cx, cy, cz));
    return list !== undefined && list.some((s) => s.derived === null && s.job === 0 && !this.canDerive(s));
  }

  /**
   * Whether a section has no result and none is coming while the world stays as loaded (a chunk it reaches is past the
   * load ring, or past a structure grid's read box): drawn and collided as the world's edge, walked as not known.
   */
  sectionStranded(sx: number, sy: number, sz: number): boolean {
    const k = chunkKeyIfInt(this.sections, sx, sy, sz);
    if (k < 0) return false;
    const s = this.bySection.get(k);
    return s !== undefined && this.stranded(s);
  }

  /** A section that has never had a result and cannot have one while the world stays as loaded: a chunk it reaches is neither resident nor coming. */
  private stranded(s: Section): boolean {
    if (s.derived !== null || s.job !== 0) return false;
    // A structure grid's margin sections reach past its read box for good: asked on every level choice, so kept.
    s.pastExtent ??= this.reachesPastExtent(s);
    return s.pastExtent || !this.neighboursComing(s);
  }

  private anyReachedNeighbour(s: Section, predicate: (x: number, y: number, z: number) => boolean): boolean {
    const r = this.host.radius;
    if (r === 0) return false;
    const g = this.host.grid;
    const e = this.sections.edge;
    const sh = g.shift;
    const minXZ = g.chunkMinXZ;
    const maxXZ = minXZ + g.chunkSpanXZ - 1;
    const minY = g.chunkMinY;
    const maxY = minY + g.chunkSpanY - 1;
    const x0 = Math.max(minXZ, (s.sx * e - r) >> sh);
    const x1 = Math.min(maxXZ, (s.sx * e + e - 1 + r) >> sh);
    const y0 = Math.max(minY, (s.sy * e - r) >> sh);
    const y1 = Math.min(maxY, (s.sy * e + e - 1 + r) >> sh);
    const z0 = Math.max(minXZ, (s.sz * e - r) >> sh);
    const z1 = Math.min(maxXZ, (s.sz * e + e - 1 + r) >> sh);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) {
      if (x === s.cx && y === s.cy && z === s.cz) continue;
      if (predicate(x, y, z)) return true;
    }
    return false;
  }

  private reachesPastExtent(s: Section): boolean {
    const b = this.host.extent ?? null;
    if (b === null) return false;
    return this.anyReachedNeighbour(s, (x, y, z) => x < b.min[0] || x > b.max[0] || y < b.min[1] || y > b.max[1] || z < b.min[2] || z > b.max[2]);
  }

  /**
   * A chunk's derive sections within a cell of a plane (`axis`, cells) as a
   * seam reads them: each section's drawn result (with `held`, the one
   * waiting for its group's swap first; a stranded one draws nothing). Undefined while one of them has
   * never had a result and may get one, or the chunk has no sections.
   */
  seamSurfaces(cx: number, cy: number, cz: number, axis: number, plane: number, held = false): SeamSurface[] | undefined {
    const k = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    if (k < 0) return undefined;
    const list = this.byChunk.get(k);
    if (list === undefined) return undefined;
    const e = this.sections.edge;
    const out: SeamSurface[] = [];
    for (const s of list) {
      const lo = [s.sx * e, s.sy * e, s.sz * e];
      if (plane < lo[axis]! - 1 || plane > lo[axis]! + e + 1) continue;
      const r = (held ? (s.held ?? s.derived) : s.derived) ?? null;
      if (r === null && this.stranded(s)) continue;
      if (r === null) return undefined;
      const a = r.assembly;
      if (a !== null && (a.ground.vertexCount > 0 || a.base.vertexCount > 0)) out.push({ x0: lo[0]!, y0: lo[1]!, z0: lo[2]!, ground: a.ground, base: a.base });
    }
    return out;
  }

  /** Registers what a section's derived representation costs, against its chunk's budget entry. */
  setPart(sx: number, sy: number, sz: number, part: string, bytes: number): boolean {
    const k = chunkKeyIfInt(this.sections, sx, sy, sz);
    if (k < 0) return false;
    const s = this.bySection.get(k);
    return s !== undefined && this.host.setPart(s.cx, s.cy, s.cz, `${part}#${s.id}`, bytes);
  }

  /** A chunk's content landed (first load): its sections exist now, and everything within R of it is derived again. */
  chunkLanded(cx: number, cy: number, cz: number): void {
    const ck = chunkKey(this.host.grid, cx, cy, cz);
    if (!this.byChunk.has(ck)) {
      const list: Section[] = [];
      const n = this.perAxis;
      for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) {
        const sx = cx * n + x;
        const sy = cy * n + y;
        const sz = cz * n + z;
        const s: Section = { sx, sy, sz, key: chunkKey(this.sections, sx, sy, sz), id: (x * n + z) * n + y, cx, cy, cz, chunk: ck, derive: 'no', parts: 0, job: 0, stamp: 0, derived: null, group: null, held: null, heldTimes: null, reliefOnly: false, moved: null };
        list.push(s);
        this.bySection.set(s.key, s);
      }
      this.byChunk.set(ck, list);
    }
    this.invalidate(chunkCells(this.host.grid, cx, cy, cz), 'yes', ALL_DERIVED_PARTS, null);
    // A section's job carries its chunk's whole apron, so a section blocked on an unknown neighbour chunk may lie
    // farther than R from this one: every blocked section of the chunks around it is looked at again.
    const g = this.host.grid;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) {
      if (!chunkInWorld(g, cx + dx, cy + dy, cz + dz)) continue;
      const nk = chunkKey(g, cx + dx, cy + dy, cz + dz);
      const waiting = this.blocked.get(nk);
      if (waiting === undefined) continue;
      this.blocked.delete(nk);
      for (const s of waiting) if (this.bySection.get(s.key) === s && s.derive !== 'no') addWanted(this.wanted, this.wantedState, s);
    }
  }

  /** A chunk left: its sections, their jobs, and their places in any group go. */
  chunkDropped(cx: number, cy: number, cz: number): void {
    const ck = chunkKey(this.host.grid, cx, cy, cz);
    const list = this.byChunk.get(ck);
    this.byChunk.delete(ck);
    this.whole.delete(ck);
    this.blocked.delete(ck);
    this.touched.delete(ck);
    const touched = new Set<EditGroup>();
    for (const s of list ?? []) {
      if (s.job !== 0) {
        if (this.host.pool.cancel(s.job)) this.host.counters.cancelledDerives++;
        this.jobs.delete(s.job);
        s.job = 0;
      }
      if (s.group !== null) touched.add(s.group);
      this.heldBlocked.delete(s);
      this.leave(s, false);
      deleteWanted(this.wanted, this.wantedState, s);
      this.bySection.delete(s.key);
    }
    const g = this.chunkGroups.get(ck);
    if (g !== undefined) {
      this.chunkGroups.delete(ck);
      g.chunks.delete(ck);
      touched.add(g);
    }
    for (const t of touched) this.maybeSwap(t);
  }

  /** A new edit group (one edit, or one refresh): its id names it in the `swap` report. */
  newGroup(): number {
    return this.open().ids[0]!;
  }

  private open(load = false): EditGroup {
    const g: EditGroup = { ids: [++this.groupSeq], members: new Set(), waiting: new Set(), chunks: new Set(), startedAt: performance.now(), open: true, jobs: 0, workerUs: 0, workerUsMax: 0, mainMs: 0, seams: load ? 'none' : null, load };
    this.groups.set(g.ids[0]!, g);
    return g;
  }

  private group(id: number | null): EditGroup | null {
    if (id === null) return null;
    const g = this.groups.get(id);
    return g !== undefined && g.open ? g : null;
  }

  /** A refresh will read this chunk again: the group swaps only once its new content has landed (or the refresh is dropped). */
  awaitChunk(groupId: number, cx: number, cy: number, cz: number): void {
    let g = this.group(groupId);
    if (g === null) return;
    const ck = chunkKey(this.host.grid, cx, cy, cz);
    const before = this.chunkGroups.get(ck);
    if (before !== undefined && before !== g && before.open) g = this.merge(before, g);
    g.chunks.add(ck);
    this.chunkGroups.set(ck, g);
  }

  /** The open group a refresh of this chunk swaps in (null: none waits on it). */
  refreshGroup(cx: number, cy: number, cz: number): number | null {
    const g = this.chunkGroups.get(chunkKey(this.host.grid, cx, cy, cz));
    return g !== undefined && g.open ? g.ids[0]! : null;
  }

  /** A refreshed chunk's new content landed: everything within reach of each change's box is derived again (its parts) in the group waiting on it. */
  contentLanded(cx: number, cy: number, cz: number, edits: ReadonlyArray<{ readonly box: CellBox; readonly parts: number }>): void {
    const ck = chunkKey(this.host.grid, cx, cy, cz);
    const g = this.chunkGroups.get(ck) ?? null;
    this.chunkGroups.delete(ck);
    for (const e of edits) this.invalidate(e.box, 'edit', e.parts, g);
    if (g !== null) {
      g.chunks.delete(ck);
      this.maybeSwap(g);
    }
  }

  /** A refresh of the chunk was dropped (damaged, superseded, edited here): the group no longer waits on it. */
  contentDropped(cx: number, cy: number, cz: number): void {
    const ck = chunkKey(this.host.grid, cx, cy, cz);
    const g = this.chunkGroups.get(ck);
    if (g === undefined) return;
    this.chunkGroups.delete(ck);
    g.chunks.delete(ck);
    this.maybeSwap(g);
  }

  /** Ends a group's setup: it swaps now if nothing in it needs a new result. */
  settleGroup(groupId: number): void {
    const g = this.group(groupId);
    if (g !== null) this.maybeSwap(g);
  }

  /**
   * Every resident section within reach of `box` is stale: its stamp moves
   * (results already on their way are refused) and it is derived again. A
   * change that feeds only the shader data or the liquid part reaches no
   * further than the border they read (one cell) and rebuilds only those;
   * with {@link PIECES_AT_CELLS} the
   * sections within the edge pass's reach of `box` derive whole besides (a
   * piece takes its kit from a cell beside its own where roles meet). With a group, the sections
   * join it and swap with it.
   */
  invalidate(box: CellBox, why: 'yes' | 'edit', parts: number, groupOrId: EditGroup | number | null): void {
    let g = typeof groupOrId === 'number' ? this.group(groupOrId) : groupOrId;
    for (const [s, own] of this.reached(box, parts)) g = this.stale(s, why, own, g, false, box);
  }

  /** The resident sections a change feeding `parts` in `box` makes stale, each with the parts it derives again (one that comes twice: with both). */
  private *reached(box: CellBox, parts: number): IterableIterator<readonly [Section, number]> {
    const own = parts & ALL_DERIVED_PARTS;
    if (own === 0 && (parts & PIECES_AT_CELLS) === 0) return;
    const geometry = geometryParts(own);
    for (const d of dependentChunks(this.sections, box, geometry ? this.host.radius : partsApronRadius(own))) {
      const s = this.bySection.get(chunkKey(this.sections, d.cx, d.cy, d.cz));
      if (s !== undefined) yield [s, geometry ? ALL_DERIVED_PARTS : own];
    }
    if (geometry || (parts & PIECES_AT_CELLS) === 0) return;
    for (const d of dependentChunks(this.sections, box, EDGE_REACH)) {
      const s = this.bySection.get(chunkKey(this.sections, d.cx, d.cy, d.cz));
      if (s !== undefined) yield [s, ALL_DERIVED_PARTS];
    }
  }

  /** What {@link invalidate} would make stale. */
  reach(box: CellBox, parts: number): SectionReach {
    const sections: number[] = [];
    let busy = false;
    let due = false;
    for (const [s] of this.reached(box, parts)) {
      sections.push(s.key);
      if (this.wanted.has(s)) due = true;
      else if (s.group !== null && s.group.open && !s.group.load) busy = true;
    }
    return { sections, busy, due };
  }

  /**
   * Every resident section of storage chunk (cx, cy, cz), and no other, is
   * derived again in `groupId`'s swap: what a change of a kit's pieces for
   * the chunk's materials needs ({@link rederiveBeside} for the pieces its
   * neighbours take from it); `parts` only those (the liquid part alone, for
   * a change of the world's flow).
   */
  rederiveChunk(cx: number, cy: number, cz: number, groupId: number, parts = ALL_DERIVED_PARTS): void {
    let g = this.group(groupId);
    for (const s of this.byChunk.get(chunkKey(this.host.grid, cx, cy, cz)) ?? []) g = this.stale(s, 'edit', parts, g);
  }

  /**
   * The resident sections of other storage chunks within the edge pass's
   * reach of chunk (cx, cy, cz) are derived again in `groupId`'s swap, of
   * the chunks `take` accepts: a piece there may take its kit from a cell
   * of this chunk (where roles meet, the dressing cell is one beside the
   * piece's own).
   */
  rederiveBeside(cx: number, cy: number, cz: number, groupId: number, take: (cx: number, cy: number, cz: number) => boolean): void {
    let g = this.group(groupId);
    const e = this.host.grid.edge;
    const shift = e / this.sections.edge;
    const box = { minX: cx * e, minY: cy * e, minZ: cz * e, maxX: cx * e + e - 1, maxY: cy * e + e - 1, maxZ: cz * e + e - 1 };
    for (const d of dependentChunks(this.sections, box, EDGE_REACH)) {
      const [ox, oy, oz] = [Math.floor(d.cx / shift), Math.floor(d.cy / shift), Math.floor(d.cz / shift)];
      if ((ox === cx && oy === cy && oz === cz) || !take(ox, oy, oz)) continue;
      const s = this.bySection.get(chunkKey(this.sections, d.cx, d.cy, d.cz));
      if (s !== undefined) g = this.stale(s, 'edit', ALL_DERIVED_PARTS, g);
    }
  }

  /** Relief was turned on: every section drawing a modular surface without its patches is derived again for them (each goes in as it lands: a chunk is carved once all of its have come). */
  rederiveRelief(): void {
    for (const s of this.bySection.values()) {
      const a = (s.held ?? s.derived)?.assembly;
      if (a != null && a.relief === undefined && a.base.indices.length > 0) this.stale(s, 'yes', ALL_DERIVED_PARTS, null, true);
    }
  }

  /**
   * A section's inputs changed: its stamp moves (results on their way are refused), it is wanted again, in group `g`
   * when given; `relief`: only its patches are missing; `box`: where they changed (none: not only in cells).
   */
  private stale(s: Section, why: 'yes' | 'edit', parts: number, g: EditGroup | null, relief = false, box?: CellBox): EditGroup | null {
    s.stamp = ++this.stampSeq;
    if (box === undefined || s.moved === 'all') s.moved = 'all';
    else {
      s.moved ??= emptyBox();
      growBox(s.moved, box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ);
    }
    // Only a section with nothing else pending keeps its other outputs as they are.
    s.reliefOnly = relief && (s.derive === 'no' || s.reliefOnly);
    this.want(s, why, parts);
    if (g !== null) return this.join(g, s);
    if (s.group !== null) {
      s.held = null;
      s.group.waiting.add(s);
      this.unready(s.group);
    }
    return g;
  }

  private want(s: Section, why: 'yes' | 'edit', parts: number): void {
    s.parts = (s.derive === 'no' ? 0 : s.parts) | parts;
    if (s.derive !== 'edit') s.derive = why;
    addWanted(this.wanted, this.wantedState, s);
  }

  /** Adds a section to a group (merging the group it is already in); returns the group it is in now. */
  private join(g: EditGroup, s: Section): EditGroup {
    if (s.group !== null && s.group !== g) g = this.merge(s.group, g);
    s.group = g;
    g.members.add(s);
    g.waiting.add(s);
    s.held = null;
    s.heldTimes = null;
    this.unready(g);
    return g;
  }

  /** A group's results changed after its seams were asked for: they are asked for again once all are back. */
  private unready(g: EditGroup): void {
    if (g.seams !== null && g.seams !== 'none') g.seams.cancel();
    g.seams = null;
  }

  /** Merges group `a` into `b` (both swap together, as one). */
  private merge(a: EditGroup, b: EditGroup): EditGroup {
    if (a === b) return b;
    for (const m of a.members) {
      m.group = b;
      b.members.add(m);
    }
    for (const w of a.waiting) b.waiting.add(w);
    for (const c of a.chunks) {
      b.chunks.add(c);
      this.chunkGroups.set(c, b);
    }
    b.ids.push(...a.ids);
    b.startedAt = Math.min(a.startedAt, b.startedAt);
    b.jobs += a.jobs;
    b.workerUs += a.workerUs;
    b.workerUsMax = Math.max(a.workerUsMax, b.workerUsMax);
    b.mainMs += a.mainMs;
    this.unready(a);
    this.unready(b);
    a.open = false;
    for (const id of a.ids) this.groups.set(id, b);
    return b;
  }

  /** Takes a section out of its group (it cannot be derived now, or its chunk left); `swap`: let the group swap without it. */
  private leave(s: Section, swap = true): void {
    const g = s.group;
    if (g === null) return;
    s.group = null;
    s.held = null;
    s.heldTimes = null;
    g.members.delete(s);
    g.waiting.delete(s);
    this.unready(g);
    if (swap) this.maybeSwap(g);
  }

  private maybeSwap(g: EditGroup): void {
    if (!g.open || g.waiting.size > 0 || g.chunks.size > 0) return;
    const members = [...g.members].sort((a, b) => a.key - b.key);
    if (g.seams === null && !g.load) {
      const chunks = [...new Map(members.map((m) => [m.chunk, [m.cx, m.cy, m.cz] as const])).values()];
      g.seams = this.host.seamHold?.(g.ids.slice(), chunks, (cx, cy, cz, axis, plane) => this.seamSurfaces(cx, cy, cz, axis, plane, true), () => this.maybeSwap(g)) ?? 'none';
    }
    if (g.seams !== null && g.seams !== 'none' && !g.seams.done) return;
    g.open = false;
    let shaderOnly = true;
    const meshUs: number[] = [];
    const deriveUs: number[] = [];
    for (const m of members) {
      m.group = null;
      const out = m.held;
      const times = m.heldTimes;
      m.held = null;
      m.heldTimes = null;
      if (times !== null) {
        meshUs.push(Number(times.meshUs.toFixed(1)));
        deriveUs.push(Number((times.evaluateUs + times.meshUs + times.consumersUs).toFixed(1)));
      }
      if (out !== null && geometryParts(this.commit(m, out))) shaderOnly = false;
    }
    for (const id of g.ids) this.groups.delete(id);
    const chunks = [...new Map(members.map((m) => [m.chunk, [m.cx, m.cy, m.cz] as const])).entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    this.flushChunks();
    // A cut load's sections are in; nothing was edited, so no swap is reported.
    if (g.load || g.seams === null) return;
    if (g.seams !== 'none') g.seams.commit();
    const nodes = g.seams === 'none' ? [] : g.seams.nodes.slice();
    this.host.counters.swaps++;
    this.host.emit({ type: 'swap', report: { groups: g.ids.slice(), sections: members.length, jobs: g.jobs, workerUs: { sum: Math.round(g.workerUs), max: Math.round(g.workerUsMax) }, mainMs: Number(g.mainMs.toFixed(3)), meshUs, deriveUs, ms: Number((performance.now() - g.startedAt).toFixed(2)), chunks, nodes, shaderOnly } });
  }

  /** A section's new result: held for its group, or in at once. */
  private deliver(s: Section, out: DeriveOutput, times: SectionResult['times'] | null): void {
    const g = s.group;
    if (g !== null && g.open) {
      s.held = out;
      s.heldTimes = times;
      g.waiting.delete(s);
      this.maybeSwap(g);
      return;
    }
    this.commit(s, out);
  }

  /** Puts a section's new result in; answers the parts it replaced (DERIVED_PART bits). */
  private commit(s: Section, out: DeriveOutput): number {
    const pending = s.parts;
    s.derive = 'no';
    s.parts = 0;
    const reliefOnly = s.reliefOnly;
    s.reliefOnly = false;
    const within = this.changedCells(s, pending);
    // Wanted for more than cells, it was made from other tables: what is drawn from the same bytes may be others' pieces.
    const remade = s.moved === 'all' && !reliefOnly;
    s.moved = null;
    const was = s.derived;
    const counters = this.host.counters;
    if (out.assembly === null && (out.shader !== null || out.liquid !== undefined || out.gas !== undefined) && s.derived?.assembly != null) {
      // Only surface-keeping parts were rebuilt: each replaces that part of the full result (its relief patches stay:
      // heights are shader data; the media's parts lie outside the canonical bytes).
      let assembly: DerivedData = s.derived.assembly;
      let hash = s.derived.hash;
      let parts = 0;
      if (out.shader !== null) {
        assembly = { ...assembly, shader: out.shader };
        hash = hashDerived(assembly);
        counters.shaderDerives++;
        parts |= DERIVED_PART.shader;
        this.host.emit({ type: 'shader', cx: s.sx, cy: s.sy, cz: s.sz });
      }
      if (out.liquid !== undefined) {
        assembly = { ...assembly, liquid: out.liquid };
        counters.liquidDerives++;
        parts |= DERIVED_PART.liquid;
        this.host.emit({ type: 'liquid', cx: s.sx, cy: s.sy, cz: s.sz });
      }
      if (out.gas !== undefined) {
        assembly = { ...assembly, gas: out.gas };
        counters.gasDerives++;
        parts |= DERIVED_PART.gas;
        this.host.emit({ type: 'gas', cx: s.sx, cy: s.sy, cz: s.sz });
      }
      this.touch(s, parts, false, changedParts(s.derived.assembly, assembly), within);
      s.derived = { ...s.derived, assembly, hash };
      this.setParts(s, assembly);
      return parts;
    }
    // Patches alone leave the canonical bytes as they were (the relief part lies outside them): bodies and the rest stand.
    this.touch(s, ALL_DERIVED_PARTS, reliefOnly && was?.assembly != null && out.assembly !== null && was.hash === out.hash, remade ? EVERY_CHANGE : changedBy(was, out), within);
    s.derived = out;
    counters.derives++;
    if (out.assembly !== null) this.setParts(s, out.assembly);
    else this.host.setPart(s.cx, s.cy, s.cz, `derive#${s.id}`, out.mask?.byteLength ?? 0);
    this.host.emit({ type: 'derived', cx: s.sx, cy: s.sy, cz: s.sz });
    return ALL_DERIVED_PARTS;
  }

  /** A section's budget part: its derived data. */
  private setParts(s: Section, a: DerivedData): void {
    this.host.setPart(s.cx, s.cy, s.cz, `derive#${s.id}`, derivedBytes(a));
  }

  /** The cells in which a section's new result can draw otherwise than its last: anywhere in it for its first, and where it was wanted for more than cells. */
  private changedCells(s: Section, parts: number): CellBox {
    const own = chunkCells(this.sections, s.sx, s.sy, s.sz);
    const { moved } = s;
    if (moved === null || moved === 'all' || s.derived === null) return drawnOtherwise(own, own, 1);
    return drawnOtherwise(own, moved, parts === 0 || geometryParts(parts) ? this.host.radius : partsApronRadius(parts));
  }

  /** A section of a chunk took a new result replacing `parts` (every part for a whole derive), of which `changed` is another than it was, `within` these cells. */
  private touch(s: Section, parts: number, reliefOnly: boolean, changed: number, within: CellBox): void {
    const shaderOnly = !geometryParts(parts);
    let t = this.touched.get(s.chunk);
    if (t === undefined) this.touched.set(s.chunk, (t = { cx: s.cx, cy: s.cy, cz: s.cz, shaderOnly, reliefOnly, parts, changed, within: emptyBox(), surfaces: new Map() }));
    else {
      t.shaderOnly &&= shaderOnly;
      t.reliefOnly &&= reliefOnly;
      t.parts |= parts;
      t.changed |= changed;
    }
    if (changed === 0) return;
    growBox(t.within, within.minX, within.minY, within.minZ, within.maxX, within.maxY, within.maxZ);
    const surfaces = changed & (MESH_CHANGED.ground | MESH_CHANGED.base);
    if (surfaces !== 0) t.surfaces.set(s.id, (t.surfaces.get(s.id) ?? 0) | surfaces);
  }

  /** Announces every chunk whose sections took new results since the last flush (one `chunk` event each, key order). */
  private flushChunks(): void {
    if (this.touched.size === 0) return;
    const list = [...this.touched.entries()].sort((a, b) => a[0] - b[0]);
    this.touched.clear();
    list.forEach(([, t], i) => this.host.emit({ type: 'chunk', ...t, ...(i === list.length - 1 ? { last: true as const } : {}) }));
  }

  /**
   * Whether a section's apron is known: its chunk is resident and so is every chunk it reaches. Per section, not per
   * chunk: a section away from a corner derives though the chunk across that corner lies outside the load ring (in a
   * small ring round a chunk corner every chunk has such a neighbour, and nothing would derive at all).
   */
  private canDerive(s: Section): boolean {
    if (!this.host.isResident(s.cx, s.cy, s.cz)) return false;
    return !this.anyReachedNeighbour(s, (x, y, z) => !this.host.isResident(x, y, z));
  }

  /** Whether a section's pending derive rebuilds only its shader data or its liquid part (it has a full result to keep). */
  private keepsSurfaces(s: Section): boolean {
    return s.parts !== 0 && !geometryParts(s.parts) && s.derived?.assembly != null;
  }

  /** Whether anything wanted can be sent now (for the streamer's idle check). */
  /** Whether a job is out (`out`; false: not counted) or a wanted section could be sent now. */
  pending(out = true): boolean {
    if (out && this.jobs.size > 0) return true;
    const now = this.host.deriveNow;
    for (const s of this.wanted) if ((s.derive === 'edit' || now === undefined || now(s.cx, s.cy, s.cz)) && (this.keepsSurfaces(s) || this.canDerive(s))) return true;
    return false;
  }

  /**
   * Sends the wanted sections' jobs: an edit's first (within
   * `editMsPerUpdate` of main-thread time), then the rest (within
   * `msPerUpdate`), as far as the pool has room. `editSpentMs`: what the
   * same update spent on edits' jobs already. A section whose chunk's
   * neighbours are not all known waits outside the set: a neighbour's
   * landing wants it again.
   */
  request(msPerUpdate: number, editsOnly = false, farRoomFloor = 0, editSpentMs = 0): void {
    this.releaseBlocked();
    if (this.wanted.size === 0) return;
    this.host.sending?.();
    let room = this.host.pool.room();
    if (room <= 0) return;
    const st = this.wantedState;
    const t0 = performance.now();
    if (st.edits.size > 0) {
      const edits = [...st.edits];
      const budget = this.editMsPerUpdate() - editSpentMs;
      // An edit's work spreads over the pool: a chunk's sections are split only while there are fewer chunks than
      // workers (each job fills its chunk's neighbourhood once, so more jobs than workers only repeat that).
      const split = Math.max(1, Math.ceil(this.host.pool.size / edits.length));
      for (let i = 0; i < edits.length; i++) {
        if (room <= 0 || performance.now() - t0 > budget) break;
        const list = takeWantedChunk(this.wanted, st, edits[i]!);
        if (list === undefined) continue;
        this.host.counters.deriveChecks++;
        room = this.dispatchChunk(list, split, Infinity, room);
      }
    }
    if (editsOnly || room <= 0 || st.byChunk.size === 0) return;
    // Streaming derives nearest the pool's key first (the focus, or the way ahead of a moving one): keep separate
    // near and far min-heaps ordered by distance and rebuild only when the focus, lead, detail mode or mip state moves.
    const now = this.host.deriveNow;
    const stamp = this.host.restOrderStamp?.(st.nearHeap.length === 0 && st.farHeap.length === 0 && st.added.length === 0) ?? -1;
    if (!st.built || stamp < 0 || stamp !== st.stamp) {
      st.nearHeap.length = 0;
      st.farHeap.length = 0;
      st.added.length = 0;
      for (const [ck, list] of st.byChunk) {
        if (st.edits.has(ck)) continue;
        const s0 = list[0]!;
        if (now !== undefined && !now(s0.cx, s0.cy, s0.cz)) continue;
        const entry: RestEntry = { ck, d2: this.host.distance2(s0.cx, s0.cy, s0.cz) };
        (this.host.lane(s0.cx, s0.cy, s0.cz) === 'near' ? st.nearHeap : st.farHeap).push(entry);
      }
      restHeapify(st.nearHeap);
      restHeapify(st.farHeap);
      st.built = true;
      st.stamp = stamp;
    } else if (st.added.length > 0) {
      for (let i = 0; i < st.added.length; i++) {
        const ck = st.added[i]!;
        if (st.edits.has(ck)) continue;
        const list = st.byChunk.get(ck);
        if (list === undefined) continue;
        const s0 = list[0]!;
        if (now !== undefined && !now(s0.cx, s0.cy, s0.cz)) continue;
        const entry: RestEntry = { ck, d2: this.host.distance2(s0.cx, s0.cy, s0.cz) };
        restHeapPush(this.host.lane(s0.cx, s0.cy, s0.cz) === 'near' ? st.nearHeap : st.farHeap, entry);
      }
      st.added.length = 0;
    }
    // One is looked at whatever the edits and the order took of the update: a world whose order alone costs more than an
    // update has would otherwise never be built.
    let any = false;
    const send = (heap: RestEntry[], floor: number): void => {
      while (heap.length > 0 && room > floor && !(any && performance.now() - t0 > msPerUpdate)) {
        const ck = restHeapPop(heap).ck;
        if (st.edits.has(ck)) continue;
        const list = takeWantedChunk(this.wanted, st, ck);
        if (list === undefined) continue;
        any = true;
        this.host.counters.deriveChecks++;
        // A streaming derive whose estimate passes the line is cut into the fewest jobs that fit, as far as the pool has room.
        room = this.dispatchChunk(list, 1, room, room);
      }
    };
    send(st.nearHeap, 0);
    send(st.farHeap, farRoomFloor);
  }

  /**
   * Sends the edit sections still wanted within R of `box` now, whatever an update's time (it ran out before them), as
   * far as the pool has room: the cells there are about to change for another edit.
   */
  requestNear(box: CellBox): void {
    const st = this.wantedState;
    if (st.edits.size === 0) return;
    const e = this.sections.edge;
    const r = this.host.radius;
    const meets = (at: number, min: number, max: number): boolean => at * e <= max + r && (at + 1) * e > min - r;
    let room = this.host.pool.room();
    for (const ck of [...st.edits]) {
      if (room <= 0) return;
      const near = st.byChunk.get(ck)?.some((s) => s.derive === 'edit' && meets(s.sx, box.minX, box.maxX) && meets(s.sy, box.minY, box.maxY) && meets(s.sz, box.minZ, box.maxZ));
      if (near !== true) continue;
      this.host.counters.deriveChecks++;
      room = this.dispatchChunk(takeWantedChunk(this.wanted, st, ck)!, 1, Infinity, room);
    }
  }

  /**
   * A body waits for a chunk's ground: what of the chunk is still to be derived goes with the edits' jobs, before the
   * streaming work, by `distance` among those of its like. Its jobs that wait in the pool move there and its wanted
   * sections are sent now, as far as the pool has room; false where it had none.
   */
  first(cx: number, cy: number, cz: number, distance: number): boolean {
    const ck = chunkKeyIfInt(this.host.grid, cx, cy, cz);
    const sections = ck < 0 ? undefined : this.byChunk.get(ck);
    if (sections === undefined) return true;
    let last = 0;
    for (const s of sections) {
      if (s.job === 0 || s.job === last) continue;
      last = s.job;
      this.host.pool.reprioritize(s.job, 'edit', distance);
    }
    const st = this.wantedState;
    if (!st.byChunk.has(ck) || st.edits.has(ck)) return true;
    const room = this.host.pool.room();
    if (room <= 0) return false;
    this.host.sending?.();
    const list = takeWantedChunk(this.wanted, st, ck);
    if (list === undefined) return true;
    this.host.counters.deriveChecks++;
    this.dispatchChunk(list, 1, room, room, distance);
    return true;
  }

  private dispatchChunk(list: Section[], split: number, roomLimit: number, room: number, ahead?: number): number {
    let hasPartial = false;
    for (let i = 0; i < list.length; i++) {
      if (this.keepsSurfaces(list[i]!)) {
        hasPartial = true;
        break;
      }
    }
    if (!hasPartial) return room - this.send(list, false, split, roomLimit, ahead);
    const partial: Section[] = [];
    const full: Section[] = [];
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      (this.keepsSurfaces(s) ? partial : full).push(s);
    }
    if (partial.length > 0) room -= this.send(partial, true, split);
    if (full.length > 0) room -= this.send(full, false, split, roomLimit, ahead);
    return room;
  }

  /**
   * Cancels the streaming derive jobs still waiting in the pool for chunks `keep` no longer wants derived now (the
   * focus left them): their sections stay wanted, sent again once they are wanted now, instead of being built for
   * nothing while the work the focus needs waits behind them. An edit's jobs are never cancelled. Returns the jobs
   * cancelled.
   */
  cancelQueued(keep: (cx: number, cy: number, cz: number) => boolean): number {
    let n = 0;
    for (const [id, part] of [...this.jobs]) {
      const s0 = part[0]!;
      if (part.some((s) => s.derive === 'edit' || (s.group !== null && !s.group.load)) || keep(s0.cx, s0.cy, s0.cz)) continue;
      if (!this.host.pool.cancelQueued(id)) continue;
      this.jobs.delete(id);
      for (const s of part) {
        if (s.job !== id) continue;
        s.job = 0;
        if (this.bySection.get(s.key) === s) addWanted(this.wanted, this.wantedState, s);
      }
      n++;
    }
    this.host.counters.cancelledDerives += n;
    return n;
  }

  /** Lets go of held blocked sections whose group closed, whose chunk left, or whose neighbours stopped coming (the group may swap without them). */
  private releaseBlocked(): void {
    for (const s of this.heldBlocked) {
      if (this.wanted.has(s)) continue;
      const g = s.group;
      if (g !== null && g.open && this.bySection.get(s.key) === s && this.neighboursComing(s)) continue;
      this.heldBlocked.delete(s);
      this.leave(s);
    }
  }

  /** Whether every chunk a section reaches that is not resident is on its way (so the section, blocked on them, will derive). */
  private neighboursComing(s: Section): boolean {
    return !this.anyReachedNeighbour(s, (x, y, z) => !this.host.isResident(x, y, z) && !this.host.coming(x, y, z));
  }

  /**
   * Sends one chunk's sections (all keeping their surfaces: only their shader data or liquid part; or all full) in up
   * to `split` jobs, or, for a streaming derive, in the fewest jobs whose estimate fits the line (derive-cost.ts), at most
   * `room` of them (the rest stay wanted); returns the jobs sent. `ahead`: a body waits for them ({@link first}).
   */
  private send(list: Section[], keeping: boolean, split: number, room = Infinity, ahead?: number): number {
    // A job of the parts its sections want: what one wants and another not is built again equal.
    const partial = keeping ? list.reduce((m, s) => m | s.parts, 0) & SURFACE_KEEPING_PARTS : 0;
    const host = this.host;
    const { cx, cy, cz } = list[0]!;
    for (const s of list) this.heldBlocked.delete(s);
    if (!keeping) {
      const blocked = list.filter((s) => !this.canDerive(s));
      if (blocked.length > 0) {
        let waiting = this.blocked.get(list[0]!.chunk);
        if (waiting === undefined) this.blocked.set(list[0]!.chunk, (waiting = new Set()));
        // An edit's section waits in its group for neighbours on their way (the edit lands whole, in one swap);
        // otherwise the group swaps without it and it derives as streaming once its neighbours are known.
        for (const s of blocked) {
          if (s.group !== null && s.group.open && this.neighboursComing(s)) this.heldBlocked.add(s);
          else this.leave(s);
          waiting.add(s);
        }
        list = list.filter((s) => !blocked.includes(s));
        if (list.length === 0) return 0;
        split = Math.min(split, list.length);
      }
    }
    const store = host.store;
    const rules = host.rules;
    if (!keeping && (rules === undefined ? store.chunkForm(cx, cy, cz) === 'absent' : airThrough(host.grid, (x, y, z) => store.chunkForm(x, y, z), cx, cy, cz))) {
      // Air with air all round: nothing stands, nothing is drawn (without rules an air chunk has nothing to derive, whatever lies beside it).
      host.counters.airDerives += list.length;
      for (const s of list) this.deliver(s, EMPTY_OUTPUT, null);
      this.flushChunks();
      return 0;
    }
    const isEdit = list.some((s) => s.derive === 'edit');
    const pieces = host.pieceTable();
    const pass = host.passNear?.(cx, cy, cz);
    // Of the sections that are one voxel through and round about only the first of a kind is derived. A passing box
    // opens cells by where they stand; an edit's few sections are never worth the look.
    const valueOf = keeping || isEdit || rules === undefined || pass !== undefined ? null : sectionValues(store, this.sections.edge, host.radius, cx, cy, cz);
    const alike: Section[] = [];
    const given: DeriveOutput[] = [];
    if (valueOf !== null) {
      const others: Section[] = [];
      for (const s of list) {
        const out = this.alike.of(pieces, valueOf(s.id));
        if (out === undefined) others.push(s);
        else {
          alike.push(s);
          given.push(out);
        }
      }
      host.counters.oneValueDerives += alike.length;
      if (others.length === 0) {
        alike.forEach((s, i) => this.deliver(s, given[i]!, null));
        this.flushChunks();
        return 0;
      }
      list = others;
    }
    const radius = keeping ? partsApronRadius(partial) : host.radius;
    const t0 = performance.now();
    const apron = buildApron(store, cx, cy, cz, radius);
    const apronMs = performance.now() - t0;
    host.rings.apronMs.add(apronMs);
    host.rings.apronBytes.add(apronBytes(apron));
    const lane: JobLane = isEdit || ahead !== undefined ? 'edit' : host.lane(cx, cy, cz);
    const distance = isEdit ? 0 : (ahead ?? host.distance2(cx, cy, cz));
    let first: ChunkPayload | null = null;
    let parts: Section[][];
    if (!keeping && !isEdit && rules !== undefined && this.perAxis > 1) {
      // The estimate reads the payload the first job carries: no second copy.
      first = store.chunkPayload(cx, cy, cz);
      const costs = sectionCostUnits(first, host.grid.edge, this.sections.edge, pieces);
      parts = cutByCost(list.map((s) => costs[s.id]!)).map((ids) => ids.map((i) => list[i]!));
      if (parts.length > 1) this.holdCut([...list, ...alike]);
      if (parts.length > room) {
        for (const p of parts.slice(room)) for (const s of p) addWanted(this.wanted, this.wantedState, s);
        parts = parts.slice(0, room);
      }
      if (list[0]!.group?.load === true) host.counters.cutJobs += parts.length;
    } else {
      const k = Math.min(list.length, split);
      parts = Array.from({ length: k }, (_, j) => list.filter((_, i) => i % k === j));
    }
    const k = parts.length;
    const ref = { grid: host.gridId, key: list[0]!.chunk };
    const flow = keeping && (partial & DERIVED_PART.liquid) === 0 ? null : (host.flowNear?.(cx, cy, cz) ?? null);
    const relief = !keeping && rules !== undefined && host.relief?.() === true;
    for (let j = 0; j < k; j++) {
      const derived = parts[j]!;
      // The sections given another's result go in with the first job's: a chunk is never shown with a section missing.
      const part = j === 0 ? [...derived, ...alike] : derived;
      const t1 = performance.now();
      const payload = j === 0 && first !== null ? first : store.chunkPayload(cx, cy, cz);
      // The apron's buffers move with the last job; the others take copies.
      const a = j === k - 1 ? apron : cloneApron(apron);
      const buildMs = performance.now() - t1 + (j === 0 ? apronMs : 0);
      // Staleness is the sections' own stamps: the tracker's id only routes the reply.
      const id = host.tracker.beginJob(ref).id;
      host.tracker.expireJob(id);
      const stamps = part.map((s) => s.stamp);
      for (const s of part) s.job = id;
      this.jobs.set(id, part);
      for (const g of new Set(part.map((s) => s.group))) {
        if (g === null || !g.open) continue;
        g.jobs++;
        g.mainMs += buildMs;
      }
      const sections = keeping || rules !== undefined ? { edge: this.sections.edge as SectionEdge, ids: derived.map((s) => s.id) } : undefined;
      const job: SentJob = { id, part, stamps, given: j === 0 ? given : [], values: derived.map((s) => valueOf?.(s.id) ?? -1), pieces };
      const input: DeriveInput = {
        edge: host.grid.edge,
        chunk: { grid: host.gridId, cx, cy, cz },
        payload,
        radius,
        apron: a,
        ...(keeping ? { parts: partial } : rules === undefined ? {} : { rules: rulesRef(rules) }),
        ...(pieces === null || (keeping ? (partial & DERIVED_PART.shader) === 0 || pieces.damaged.size === 0 : rules === undefined) ? {} : { pieces: pieces.bytes }),
        ...(keeping || rules === undefined || pass === undefined ? {} : { pass }),
        ...(relief ? { relief } : {}),
        ...(flow === null ? {} : { flow }),
        ...(sections === undefined ? {} : { sections }),
      };
      void host.pool.submit<DeriveOutput>({ id, kind: 'derive', lane, distance, input, transfer: payloadTransfer(payload, apronTransfer(a)) }).then((o) => this.answered(job, o));
    }
    return k;
  }

  /**
   * A streaming derive cut into several jobs: its sections go in as one (a group of their own, or the open group one
   * of them is already in), so no draw shows the chunk with a section missing or half its sections new.
   */
  private holdCut(list: readonly Section[]): void {
    let g = list.find((s) => s.group !== null && s.group.open)?.group ?? null;
    if (g === null) {
      g = this.open(true);
      this.host.counters.cutDerives++;
    }
    for (const s of list) if (s.group !== g) g = this.join(g, s);
  }

  private answered(job: SentJob, o: Awaited<ReturnType<WorkerPool['submit']>>): void {
    const { id, part, stamps, given, values, pieces } = job;
    const derived = part.length - given.length;
    this.host.poke();
    this.jobs.delete(id);
    if (o.status === 'cancelled') return;
    if (o.status !== 'done') {
      part.forEach((s, i) => {
        if (s.job !== id) return;
        s.job = 0;
        if (this.bySection.get(s.key) !== s) return;
        // Refused or failed: the same input fails again, so the section is not retried (and its group swaps without it).
        if (o.status !== 'refused' && o.status !== 'failed') this.want(s, s.derive === 'edit' ? 'edit' : 'yes', s.parts || ALL_DERIVED_PARTS);
        else if (i < derived || s.stamp !== stamps[i]) this.leave(s);
        else this.deliver(s, given[i - derived]!, null);
      });
      this.flushChunks();
      return;
    }
    this.host.rings.deriveUs.add(o.workerUs);
    for (const g of new Set(part.map((s) => s.group))) {
      if (g === null || !g.open) continue;
      g.workerUs += o.workerUs;
      g.workerUsMax = Math.max(g.workerUsMax, o.workerUs);
    }
    const out = o.output as DeriveOutput;
    part.forEach((s, i) => {
      if (s.job === id) s.job = 0;
      if (this.bySection.get(s.key) !== s || s.stamp !== stamps[i] || this.wanted.has(s)) {
        this.host.counters.staleRefused++;
        return;
      }
      if (i >= derived) {
        this.deliver(s, given[i - derived]!, null);
        return;
      }
      const r = out.sections?.[i];
      if (r === undefined) {
        this.deliver(s, out, null);
        return;
      }
      if (r.id !== s.id) throw new Error(`derive job ${id}: section ${r.id} answered for ${s.id}`);
      if (r.assembly !== null) {
        this.evaluateUs.all.add(r.times.evaluateUs);
        if (r.assembly.instances.count > 0) this.evaluateUs.pieces.add(r.times.evaluateUs);
        if (r.times.reliefUs !== undefined) this.reliefUs.add(r.times.reliefUs);
        if (r.times.regionsUs !== undefined) {
          const t = r.times;
          this.regionsUs.regions.add(t.regionsUs!);
          this.regionsUs.mesh.add(t.meshUs);
          this.regionsUs.derive.add(t.evaluateUs + t.meshUs + t.consumersUs + t.regionsUs!);
        }
      }
      const result: DeriveOutput = { solid: 0, exposed: 0, mask: null, hash: r.hash, assembly: r.assembly, shader: r.shader, ...(r.liquid === undefined ? {} : { liquid: r.liquid }), ...(r.gas === undefined ? {} : { gas: r.gas }) };
      if (values[i]! >= 0 && r.assembly?.uniform === true && pieces === this.host.pieceTable()) this.alike.keep(pieces, values[i]!, result);
      this.deliver(s, result, r.times);
    });
    this.flushChunks();
  }
}
