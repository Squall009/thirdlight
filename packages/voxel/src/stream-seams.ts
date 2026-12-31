/**
 * Seams between the levels the streamer draws (lod-seam.ts): which node
 * faces need one, built in workers (`seam` jobs), and kept current in the
 * same swap as whatever changed what they read.
 *
 * - **Selection.** A {@link LevelSelection} says which node of which level
 *   is drawn (the level choice, stream-lod.ts, sets it); a face of a drawn
 *   node of level L whose neighbours across it are drawn at L − 1 needs a
 *   seam, owned by that node.
 * - **Inputs.** A face's seam reads its node's derived result, the results
 *   of its same-level neighbours beside the face (they close the node's rim)
 *   and the finer level's results against the face and beside it: nodes of
 *   level ≥ 1, or at level 0 the drawn derive sections of the chunks there.
 *   It is built once every one of the node's own and the four finer inputs
 *   against the face has a result.
 * - **Swaps.** A seam is part of the swap of what changed its inputs, and
 *   the old one stays until then: a mip node's new result is held until the
 *   seams reading it are rebuilt from it ({@link StreamSeams.holdNode}), an
 *   edit swaps its chunks and the drawn nodes it changed only once the seams
 *   reading any of them are rebuilt from their held results
 *   ({@link StreamSeams.holdEdit}), and a
 *   change of the selection builds every seam it adds and drops every seam
 *   it removes in one `seams` event ({@link StreamSeams.selectionChanged}).
 *   Inputs that change outside those (a chunk or a node landing while
 *   streaming in) rebuild the seams reading them as their jobs come back.
 */
import { chunkInWorld, chunkKeyOrNone, type ChunkGrid } from './coords';
import type { DerivedData } from './derived-data';
import type { SurfaceBuffer } from './derived-mesh';
import type { DirtyTracker } from './dirty-tracker';
import { seamBytes, type FaceSeam, type NodeFace, type SeamFaceInput, type SeamSurface } from './lod-seam';
import type { JobLane } from './stream-job';
import { SampleRing, type JobOutcome, type WorkerPool } from './worker-pool';

/** Which node of which level is drawn (level 0: a chunk). */
export interface LevelSelection {
  /** Whether node (level, nx, ny, nz) is drawn: not split into finer nodes, and not inside a coarser drawn node. */
  drawn(level: number, nx: number, ny: number, nz: number): boolean;
}

/** A face of a node of a level. */
export interface SeamKey {
  readonly level: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly face: NodeFace;
}

/** Seams were built and dropped together (one swap): draw the built ones, stop drawing the removed ones. */
export interface SeamEvent {
  readonly type: 'seams';
  readonly built: readonly SeamKey[];
  readonly removed: readonly SeamKey[];
}

/**
 * Whether the four nodes of the level below `level` that lie against face `f` of a node, across it, are all drawn. (The
 * faces are asked of every drawn node as the ground streams in, so nothing here makes an array.)
 */
function finerDrawn(sel: LevelSelection, level: number, nx: number, ny: number, nz: number, f: number): boolean {
  const axis = f >> 1;
  const across = f & 1 ? 2 : -1;
  for (let i = 0; i < 4; i++) {
    const u = i >> 1;
    const w = i & 1;
    if (!sel.drawn(level - 1, 2 * nx + (axis === 0 ? across : u), 2 * ny + (axis === 1 ? across : axis === 0 ? u : w), 2 * nz + (axis === 2 ? across : w))) return false;
  }
  return true;
}

/**
 * The level drawn across face `f` of a drawn node: its own level, one
 * coarser, one finer (every node against the face at that level), or −1
 * (nothing drawn there one level apart: outside the world, or a selection
 * more than a level apart).
 */
export function faceLevel(sel: LevelSelection, maxLevel: number, level: number, nx: number, ny: number, nz: number, f: number): number {
  const axis = f >> 1;
  const d = f & 1 ? 1 : -1;
  const x = axis === 0 ? nx + d : nx;
  const y = axis === 1 ? ny + d : ny;
  const z = axis === 2 ? nz + d : nz;
  if (sel.drawn(level, x, y, z)) return level;
  if (level < maxLevel && sel.drawn(level + 1, x >> 1, y >> 1, z >> 1)) return level + 1;
  return level > 0 && finerDrawn(sel, level, nx, ny, nz, f) ? level - 1 : -1;
}

/** {@link faceLevel} of each face of a drawn node (index: the face). */
export function faceLevels(sel: LevelSelection, maxLevel: number, level: number, nx: number, ny: number, nz: number): number[] {
  const out: number[] = [];
  for (let f = 0; f < 6; f++) out.push(faceLevel(sel, maxLevel, level, nx, ny, nz, f));
  return out;
}

/** What the seams need from the streamer and its mip levels. */
export interface SeamHost {
  readonly grid: ChunkGrid;
  readonly gridId: number;
  readonly pool: WorkerPool;
  readonly tracker: DirtyTracker;
  readonly maxLevel: number;
  /** A node's current result (level ≥ 1): undefined when it has none yet, null when it has nothing to draw. */
  nodeResult(level: number, nx: number, ny: number, nz: number): DerivedData | null | undefined;
  /** Tells every kept node of level ≥ 1 (the candidates for drawing). */
  eachNode(tell: (n: { readonly level: number; readonly nx: number; readonly ny: number; readonly nz: number }) => void): void;
  /** Whether a node of level ≥ 1 is kept. */
  hasNode(level: number, nx: number, ny: number, nz: number): boolean;
  /** A level-0 chunk's drawn section surfaces within a cell of a plane (axis, cells); undefined while one of them has no result. */
  chunkSurfaces(cx: number, cy: number, cz: number, axis: number, plane: number): SeamSurface[] | undefined;
  emit(e: SeamEvent): void;
  poke(): void;
}

/** A pending rebuild of seams, held by what caused it: `commit` puts them in (in the caller's swap), `cancel` drops them. */
export interface SeamHold {
  readonly done: boolean;
  commit(): void;
  cancel(): void;
}

/** A node's result going in with a hold (level ≥ 1). */
export interface HeldNode {
  readonly level: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly result: DerivedData | null;
}

/**
 * What an edit's level-0 group waits for before it swaps: the drawn mip
 * nodes the edit changed and the seams reading them or its chunks. `nodes`
 * names the nodes (level, nx, ny, nz) its `commit` put in, in that swap.
 */
export interface EditHold extends SeamHold {
  readonly nodes: ReadonlyArray<readonly [number, number, number, number]>;
}

/** Inputs replaced while a hold is built: nodes' new results (by node key), and chunks' held section surfaces. */
interface Override {
  readonly nodes?: ReadonlyMap<string, DerivedData | null>;
  readonly chunks?: (cx: number, cy: number, cz: number, axis: number, plane: number) => SeamSurface[] | undefined;
}

const nodeKeyOf = (level: number, nx: number, ny: number, nz: number): string => `${level}:${nx},${ny},${nz}`;

interface Entry {
  readonly id: number;
  readonly key: SeamKey;
  /** The look at every face that last wanted it. */
  look: number;
  seam: FaceSeam | null;
  bytes: number;
  /** The newest launch (only its result goes in). */
  seq: number;
  /** No longer wanted: removed with the batch that dropped it. */
  leaving: boolean;
}

const EMPTY_SURFACE: SurfaceBuffer = Object.freeze({ vertexCount: 0, vertices: new Uint8Array(0), indices: new Uint16Array(0) });

/** ms a seam build the pool's full queue refused waits before it is sent again. */
const SEAM_REQUEUE_MS = 20;
/** The lane of the seams a level swap waits on (`refresh`). */
const SWAP_SEAM_LANE: JobLane = 'near';

/** More levels than any world keeps (a face's number holds its level below this). */
const LEVELS = 16;
/** A face's number (−1: its node is outside the world). */
const keyOf = (grid: ChunkGrid, level: number, nx: number, ny: number, nz: number, face: number): number => {
  const k = chunkKeyOrNone(grid, nx, ny, nz);
  return k < 0 ? -1 : (k * 6 + face) * LEVELS + level;
};

/** Along a face's axis: the node one level up whose face `f` a node at `a` lies against, across it (null: none, it lies inside one). */
const coarserAgainst = (a: number, f: number): number | null => (f & 1 ? (a % 2 === 0 ? a / 2 - 1 : null) : a % 2 !== 0 ? (a + 1) / 2 : null);
/** Along one of a face's other axes: the first of the two nodes one level up that read a node at `x` (node m reads 2m − 1 … 2m + 2). */
const besideOf = (x: number): number => Math.ceil(x / 2) - 1;

export class StreamSeams {
  readonly counters = { built: 0, holds: 0, superseded: 0, failed: 0, requeued: 0 };
  /** Seam builds waiting to be asked again (the pool's queue was full). */
  private requeued = 0;
  /** Worker µs a face. */
  readonly seamUs = new SampleRing();
  private selection: LevelSelection;
  private readonly entries = new Map<number, Entry>();
  /** Faces whose inputs changed outside a hold: rebuilt as streaming work. */
  private readonly dirty = new Set<number>();
  private readonly jobs = new Set<number>();
  private total = 0;
  private seq = 0;
  /** The wanted faces of every node are to be worked out again; `batch`: the selection changed (one swap). */
  private stale = true;
  private batch = false;
  /** Nodes whose own faces are to be looked at again (level, x, y, z of each): one of them, or one against them, came or left. */
  private readonly around: number[] = [];
  /** The faces {@link readers} found last. */
  private readonly found: Entry[] = [];
  /** Looks at every face so far. */
  private looks = 0;
  /** Called when the selection's swap is in. */
  private swapped: (() => void) | null = null;

  constructor(
    private readonly host: SeamHost,
    selection: LevelSelection,
  ) {
    this.selection = selection;
  }

  /** Bytes the kept seams hold. */
  get bytes(): number {
    return this.total;
  }

  get running(): number {
    return this.jobs.size;
  }

  /** The seam of a face (null: none needed, or not built yet). */
  seamOf(level: number, nx: number, ny: number, nz: number, face: NodeFace): FaceSeam | null {
    return this.entries.get(keyOf(this.host.grid, level, nx, ny, nz, face))?.seam ?? null;
  }

  /** Every face that needs a seam now, with the seam drawn there (null: not built yet). */
  *seams(): IterableIterator<{ readonly key: SeamKey; readonly seam: FaceSeam | null }> {
    for (const e of this.entries.values()) if (!e.leaving) yield { key: e.key, seam: e.seam };
  }

  /**
   * Replaces the level selection; its change is one swap: `swapped` is
   * called in the task of its `seams` event (or, when no seam changes, of
   * the next refresh), once every face it adds is built.
   */
  setSelection(sel: LevelSelection, swapped?: () => void): void {
    this.selection = sel;
    this.swapped = swapped ?? null;
    this.selectionChanged();
  }

  /** The selection's answer changed (its focus moved): the faces it adds are built and those it removes dropped, in one swap. */
  selectionChanged(): void {
    this.stale = true;
    this.batch = true;
  }

  /** A node was added, removed or derived outside a hold: the faces it can change are looked at again, and those reading it rebuilt. */
  nodeChanged(level: number, nx: number, ny: number, nz: number): void {
    this.lookAround(level, nx, ny, nz);
    for (const e of this.readers(level, nx, ny, nz)) this.dirty.add(e.id);
  }

  /** A drawn node left the selection outside a swap: the faces it can change are looked at again. */
  nodeLost(level: number, nx: number, ny: number, nz: number): void {
    this.lookAround(level, nx, ny, nz);
  }

  /** A level-0 chunk's drawn surfaces changed outside a hold: the seams reading it are rebuilt. */
  chunkChanged(cx: number, cy: number, cz: number): void {
    for (const e of this.readers(0, cx, cy, cz)) this.dirty.add(e.id);
  }

  /** Whether a kept seam reads node (level ≥ 1) (as its node, a neighbour beside its face, or its finer side). */
  reads(level: number, nx: number, ny: number, nz: number): boolean {
    return this.readers(level, nx, ny, nz).length > 0;
  }

  /** Whether seam work can go on now (for the streamer's idle check). */
  pending(out = true): boolean {
    if ((out && this.jobs.size > 0) || this.requeued > 0 || this.stale || this.around.length > 0) return true;
    for (const id of this.dirty) {
      const e = this.entries.get(id);
      if (e !== undefined && !e.leaving && this.input(e.key) !== null) return true;
    }
    return false;
  }

  /**
   * A node's new result is to go in: the seams reading it are rebuilt from
   * it first. Returns null when none does (put it in now); else a hold
   * whose `ready` is called once they are built: commit the node, then the
   * hold, in one task.
   */
  holdNode(level: number, nx: number, ny: number, nz: number, result: DerivedData | null, ready: () => void): SeamHold | null {
    // A node's first result may add faces (a pending change of the selection adds its own in one swap).
    if (!this.batch) this.refreshed();
    return this.hold(this.readers(level, nx, ny, nz), { nodes: new Map([[nodeKeyOf(level, nx, ny, nz), result]]) }, 'mip', ready);
  }

  /**
   * An edit's chunks and nodes are to swap together: the seams reading any
   * of them are rebuilt from `surfaces` (the chunks' held results) and the
   * nodes' new results first, in the edit lane; null when none does.
   */
  holdEdit(nodes: readonly HeldNode[], chunks: ReadonlyArray<readonly [number, number, number]>, surfaces: Override['chunks'], ready: () => void): SeamHold | null {
    const faces = new Set<Entry>();
    for (const [cx, cy, cz] of chunks) for (const e of this.readers(0, cx, cy, cz)) faces.add(e);
    for (const n of nodes) for (const e of this.readers(n.level, n.nx, n.ny, n.nz)) faces.add(e);
    const results = new Map(nodes.map((n) => [nodeKeyOf(n.level, n.nx, n.ny, n.nz), n.result]));
    return this.hold([...faces], { nodes: results, chunks: surfaces }, 'edit', ready);
  }

  /** Works out the wanted faces when stale, and sends rebuilds of dirty faces, as far as the pool has room. */
  request(): void {
    this.refreshed();
    let room = this.host.pool.room();
    for (const id of this.dirty) {
      if (room <= 0) return;
      const e = this.entries.get(id);
      if (e === undefined || e.leaving) {
        this.dirty.delete(id);
        continue;
      }
      const input = this.input(e.key);
      if (input === null) continue;
      this.dirty.delete(id);
      const seq = ++this.seq;
      e.seq = seq;
      room--;
      void this.send(input, 'mip').then((seam) => {
        if (seam === undefined) return;
        this.put([[e, seq, seam]], []);
      });
    }
  }

  /**
   * The faces that can change with a node: its own, and one of each node a level up that it lies against (that face
   * needs a seam only while all four nodes against it are drawn). Between two selections nothing else can: so a node
   * landing as the ground streams in costs a look at a handful of faces, not at those of every node kept.
   */
  private lookAround(level: number, nx: number, ny: number, nz: number): void {
    if (this.stale) return;
    const out = this.around;
    if (level >= 1) out.push(level, nx, ny, nz);
    if (level >= this.host.maxLevel) return;
    for (let f = 0; f < 6; f++) {
      const axis = f >> 1;
      const m = coarserAgainst(axis === 0 ? nx : axis === 1 ? ny : nz, f);
      if (m !== null) out.push(level + 1, axis === 0 ? m : nx >> 1, axis === 1 ? m : ny >> 1, axis === 2 ? m : nz >> 1);
    }
  }

  /** The wanted faces brought up to date: all of them after a change of the selection, else those {@link lookAround} noted. */
  private refreshed(): void {
    if (this.stale) this.refresh(this.batch);
    else if (this.around.length > 0) this.refreshAround();
  }

  /** Whether face `f` of a node needs a seam: the node is kept and drawn, and one level finer is drawn across it. */
  private wanted(level: number, nx: number, ny: number, nz: number, f: number): boolean {
    return faceLevel(this.selection, this.host.maxLevel, level, nx, ny, nz, f) === level - 1;
  }

  private entered(id: number, level: number, nx: number, ny: number, nz: number, f: number): Entry {
    const e: Entry = { id, key: { level, nx, ny, nz, face: f as NodeFace }, look: this.looks, seam: null, bytes: 0, seq: 0, leaving: false };
    this.entries.set(id, e);
    return e;
  }

  private refreshAround(): void {
    const grid = this.host.grid;
    const at = this.around;
    let removed: SeamKey[] | null = null;
    for (let i = 0; i < at.length; i += 4) {
      const level = at[i]!;
      const nx = at[i + 1]!;
      const ny = at[i + 2]!;
      const nz = at[i + 3]!;
      const drawn = this.host.hasNode(level, nx, ny, nz) && this.selection.drawn(level, nx, ny, nz);
      for (let f = 0; f < 6; f++) {
        const id = keyOf(grid, level, nx, ny, nz, f);
        const e = this.entries.get(id);
        if (drawn && this.wanted(level, nx, ny, nz, f)) {
          if (e !== undefined) e.leaving = false;
          else this.dirty.add(this.entered(id, level, nx, ny, nz, f).id);
        } else if (e !== undefined && !e.leaving) {
          this.drop(e);
          (removed ??= []).push(e.key);
        }
      }
    }
    at.length = 0;
    if (removed !== null) this.host.emit({ type: 'seams', built: [], removed });
  }

  /** The faces the selection wants now; with `batch`, the ones it adds are built and the ones it drops removed in one swap. */
  private refresh(batch: boolean): void {
    this.stale = false;
    this.batch = false;
    this.around.length = 0;
    const grid = this.host.grid;
    const look = ++this.looks;
    const added: Entry[] = [];
    this.host.eachNode((n) => {
      if (n.level < 1 || !this.selection.drawn(n.level, n.nx, n.ny, n.nz)) return;
      for (let f = 0; f < 6; f++) {
        if (!this.wanted(n.level, n.nx, n.ny, n.nz, f)) continue;
        const id = keyOf(grid, n.level, n.nx, n.ny, n.nz, f);
        const e = this.entries.get(id);
        if (e !== undefined) {
          e.look = look;
          e.leaving = false;
        } else added.push(this.entered(id, n.level, n.nx, n.ny, n.nz, f));
      }
    });
    const removed: Entry[] = [];
    for (const e of this.entries.values()) if (e.look !== look && !e.leaving) removed.push(e);
    if (!batch) {
      for (const e of added) this.dirty.add(e.id);
      for (const e of removed) this.drop(e);
      if (removed.length > 0) this.host.emit({ type: 'seams', built: [], removed: removed.map((e) => e.key) });
      return;
    }
    // One swap: the old seams stay drawn until every new one that can be built now is back. Nothing new is drawn
    // until then (at a start, the level-0 ring round the focus), so its faces go in the near lane, ahead of the ring's
    // outer loads and derives and of the mip work: in the mip lane they waited for the whole ring.
    const swapped = this.swapped;
    this.swapped = null;
    for (const e of removed) e.leaving = true;
    const hold = this.hold(added, {}, SWAP_SEAM_LANE, () => {
      hold?.commit();
      swapped?.();
    }, removed);
    if (hold === null) {
      if (removed.length > 0) {
        for (const e of removed) this.drop(e);
        this.host.emit({ type: 'seams', built: [], removed: removed.map((e) => e.key) });
      }
      swapped?.();
    }
  }

  /** Builds `faces` (those whose inputs are there) with `ov`, calling `ready` when all are back. */
  private hold(faces: readonly Entry[], ov: Override, lane: JobLane, ready: () => void, removing: readonly Entry[] = []): SeamHold | null {
    const launches: Array<[Entry, number, SeamFaceInput]> = [];
    for (const e of faces) {
      if (e.leaving) continue;
      const input = this.input(e.key, ov);
      if (input === null) {
        this.dirty.add(e.id);
        continue;
      }
      launches.push([e, ++this.seq, input]);
    }
    if (launches.length === 0 && removing.length === 0) return null;
    this.counters.holds++;
    const results: Array<[Entry, number, FaceSeam]> = [];
    let left = launches.length;
    let cancelled = false;
    let committed = false;
    const hold: SeamHold & { done: boolean } = {
      done: left === 0,
      commit: () => {
        if (cancelled || committed) return;
        committed = true;
        for (const [e, seq] of launches) {
          // The face's inputs changed while it was built here: it is rebuilt from the newer ones.
          if (!results.some((r) => r[0] === e)) this.dirty.add(e.id);
          if (e.seq !== seq) this.dirty.add(e.id);
        }
        this.put(results, removing, true);
      },
      cancel: () => {
        if (committed) return;
        cancelled = true;
        for (const [e] of launches) this.dirty.add(e.id);
      },
    };
    for (const [e, seq] of launches) {
      e.seq = seq;
      this.dirty.delete(e.id);
    }
    if (left === 0) {
      // Nothing to build, only seams to drop: in at once.
      queueMicrotask(() => ready());
      return hold;
    }
    for (const [e, seq, input] of launches) {
      void this.send(input, lane).then((seam) => {
        if (seam !== undefined) results.push([e, seq, seam]);
        left--;
        if (left === 0 && !cancelled) {
          hold.done = true;
          ready();
        }
      });
    }
    return hold;
  }

  /**
   * Puts built seams in and drops the removed ones; one event. A streaming
   * rebuild goes in only if no newer build of its face was sent since (or
   * the face has none yet); a hold's always goes in, being part of the swap
   * committing it, and a build still on its way is refused (the face is
   * built again from the inputs as they are then).
   */
  private put(results: ReadonlyArray<readonly [Entry, number, FaceSeam]>, removed: readonly Entry[], held = false): void {
    const built: SeamKey[] = [];
    for (const [e, seq, seam] of results) {
      if (this.entries.get(e.id) !== e || e.leaving) continue;
      const newer = e.seq !== seq;
      if (newer) {
        this.counters.superseded++;
        if (!held && e.seam !== null) continue;
        if (held) {
          e.seq = ++this.seq;
          this.dirty.add(e.id);
        }
      }
      this.total += seamBytes(seam) - e.bytes;
      e.bytes = seamBytes(seam);
      e.seam = seam;
      if (!newer) this.dirty.delete(e.id);
      this.counters.built++;
      built.push(e.key);
    }
    const gone: SeamKey[] = [];
    for (const e of removed) {
      if (!e.leaving || this.entries.get(e.id) !== e) continue;
      this.drop(e);
      gone.push(e.key);
    }
    if (built.length > 0 || gone.length > 0) this.host.emit({ type: 'seams', built, removed: gone });
  }

  private drop(e: Entry): void {
    this.entries.delete(e.id);
    this.dirty.delete(e.id);
    this.total -= e.bytes;
  }

  private send(input: SeamFaceInput, lane: JobLane): Promise<FaceSeam | undefined> {
    const host = this.host;
    const k = input;
    const id = host.tracker.beginJob({ grid: host.gridId, key: 0 }).id;
    host.tracker.expireJob(id);
    this.jobs.add(id);
    return host.pool.submit<FaceSeam>({ id, kind: 'seam', lane, distance: 0, input: k, transfer: [] }).then((o: JobOutcome<FaceSeam>) => {
      this.jobs.delete(id);
      host.poke();
      // A full queue (a fast flight's loads fill it) or a refused id is asked again a little later, with a fresh id: a swap built without the seam
      // would draw its faces toward the finer level open.
      if (o.status === 'queue_full' || o.status === 'duplicate_id') {
        this.counters.requeued++;
        this.requeued++;
        return new Promise<FaceSeam | undefined>((ok) =>
          setTimeout(() => {
            this.requeued--;
            ok(this.send(input, lane));
          }, SEAM_REQUEUE_MS),
        );
      }
      if (o.status !== 'done') {
        if (o.status !== 'cancelled') this.counters.failed++;
        return undefined;
      }
      this.seamUs.add(o.workerUs);
      return o.output;
    });
  }

  /**
   * The kept faces whose seam reads node (level, nx, ny, nz) (level 0: a chunk): as the node, its neighbour beside the
   * face, or the finer side. The list is the same one every time: good until the next call.
   */
  private readers(level: number, nx: number, ny: number, nz: number): readonly Entry[] {
    const out = this.found;
    out.length = 0;
    for (let f = 0; f < 6; f++) {
      const axis = f >> 1;
      if (level >= 1) {
        // As the node, or as a neighbour beside the face of a node of its level.
        for (let du = -1; du <= 1; du++) for (let dw = -1; dw <= 1; dw++) {
          this.find(level, axis === 0 ? nx : nx + du, axis === 1 ? ny : ny + (axis === 0 ? du : dw), axis === 2 ? nz : nz + dw, f);
        }
      }
      // As the finer side of a node one level up: its layer against face f, within a node beside the face.
      const across = coarserAgainst(axis === 0 ? nx : axis === 1 ? ny : nz, f);
      if (across === null) continue;
      for (let i = 0; i < 4; i++) {
        const u = i >> 1;
        const w = i & 1;
        this.find(level + 1, axis === 0 ? across : besideOf(nx) + u, axis === 1 ? across : besideOf(ny) + (axis === 0 ? u : w), axis === 2 ? across : besideOf(nz) + w, f);
      }
    }
    return out;
  }

  private find(level: number, nx: number, ny: number, nz: number, f: number): void {
    const e = this.entries.get(keyOf(this.host.grid, level, nx, ny, nz, f));
    if (e !== undefined) this.found.push(e);
  }

  /** A face's inputs (with `ov` in place of what it replaces), or null while its node or the four finer inputs against it have no result. */
  private input(key: SeamKey, ov?: Override): SeamFaceInput | null {
    const host = this.host;
    const E = host.grid.edge;
    const { level, face } = key;
    const n = [key.nx, key.ny, key.nz];
    const axis = face >> 1;
    const inPlane = [0, 1, 2].filter((a) => a !== axis);
    const nodeOf = (l: number, x: number, y: number, z: number): DerivedData | null | undefined => {
      const k = ov?.nodes === undefined || ov.nodes.size === 0 ? undefined : nodeKeyOf(l, x, y, z);
      if (k !== undefined && ov!.nodes!.has(k)) return ov!.nodes!.get(k)!;
      return host.nodeResult(l, x, y, z);
    };
    const surface = (x: number, y: number, z: number, d: DerivedData | null): SeamSurface => ({ x0: x * E, y0: y * E, z0: z * E, ground: d?.ground ?? EMPTY_SURFACE, base: d?.base ?? EMPTY_SURFACE });
    const own = nodeOf(level, key.nx, key.ny, key.nz);
    if (own === undefined) return null;
    const coarseAround: SeamSurface[] = [];
    for (let du = -1; du <= 1; du++) for (let dw = -1; dw <= 1; dw++) {
      if (du === 0 && dw === 0) continue;
      const m = [...n];
      m[inPlane[0]!]! += du;
      m[inPlane[1]!]! += dw;
      const d = nodeOf(level, m[0]!, m[1]!, m[2]!);
      if (d != null) coarseAround.push(surface(m[0]!, m[1]!, m[2]!, d));
    }
    // The finer layer against the face: the four against it (needed) and the twelve beside them (read when there).
    const fine: SeamSurface[] = [];
    const planeCells = (n[axis]! + (face & 1)) * 2 * E;
    const f = level - 1;
    for (let i = -1; i <= 2; i++) for (let j = -1; j <= 2; j++) {
      const c = [0, 0, 0];
      c[axis] = face & 1 ? 2 * (n[axis]! + 1) : 2 * n[axis]! - 1;
      c[inPlane[0]!] = 2 * n[inPlane[0]!]! + i;
      c[inPlane[1]!] = 2 * n[inPlane[1]!]! + j;
      const needed = i >= 0 && i <= 1 && j >= 0 && j <= 1;
      if (!chunkInWorld(host.grid, c[0]! * 2 ** f, c[1]! * 2 ** f, c[2]! * 2 ** f)) continue;
      if (f === 0) {
        const s = ov?.chunks !== undefined ? ov.chunks(c[0]!, c[1]!, c[2]!, axis, planeCells) : host.chunkSurfaces(c[0]!, c[1]!, c[2]!, axis, planeCells);
        if (s === undefined) {
          if (needed) return null;
          continue;
        }
        fine.push(...s);
      } else {
        const d = nodeOf(f, c[0]!, c[1]!, c[2]!);
        if (d === undefined) {
          if (needed) return null;
          continue;
        }
        if (d !== null) fine.push(surface(c[0]!, c[1]!, c[2]!, d));
      }
    }
    return { edge: E, level, nx: key.nx, ny: key.ny, nz: key.nz, face, coarse: surface(key.nx, key.ny, key.nz, own), coarseAround, fine };
  }
}
