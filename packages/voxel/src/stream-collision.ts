/**
 * Collision on its own path: bodies need a surface, not meshes, pieces,
 * navigation, light or shader data, so a chunk round a moving body that has
 * no derived result yet gets a collision-only derive (derived-data.ts
 * `deriveCollision`: the same evaluation and code as the full derive, its
 * `collision` and `ground` byte for byte, section by section) ahead of the
 * drawing work, round the bodies and along their way, not round the camera.
 *
 * - **What is asked for.** The host names the collision foci each update
 *   (the bodies that move and points ahead of them along their velocity,
 *   and the camera only where level 0 is drawn round it); the chunks within
 *   the collision ring's add bounds of one, resident, whose sections have
 *   never all had their full result, are asked for, nearest to their focus
 *   first, in the pool's edit lane (an edit's rebuild and a body's ground are
 *   what a player waits for).
 * - **By which job.** A full derive costs hardly more than one of the
 *   collision alone and gives the same surfaces, so where full derives go
 *   out a chunk is never derived twice: one within {@link GROUND_FIRST_CELLS}
 *   of a focus has its full derive sent first, one farther off waits for it
 *   in the usual order. The collision-only job is for the chunks no full
 *   derive is coming for now: round a view at speed, and past where level 0
 *   is drawn.
 * - **Staleness.** A job snapshots its chunk's section stamps (the section
 *   derives' own: they move with any change within reach); a result whose
 *   stamps moved meanwhile is kept for the body it stands for (a full
 *   result's stale copy is kept the same way while it is rebuilt) and asked
 *   for again.
 * - **Hand-over.** Once every section of the chunk has its full result of
 *   its inputs as they are now, the collision-only result goes: the full
 *   sections collide as it did, so the bodies made of it stand and nothing
 *   on them moves. Until then a current collision-only result is preferred
 *   to a full one being rebuilt ({@link CollisionDerives.fresh}).
 * - **Budget.** A result is counted as its chunk's {@link COLLISION_ALONE_PART}
 *   and goes with the chunk.
 */
import { apronTransfer, buildApron } from './apron';
import { rulesRef, type AssemblyRuleSet } from './assembly';
import { payloadTransfer } from './chunk-wire';
import { chunkInWorld, chunkKey, type ChunkGrid, type SectionEdge } from './coords';
import type { SectionCollision } from './derived-collision';
import { collisionPartBytes, type CollisionPart } from './derived-data';
import type { DirtyTracker } from './dirty-tracker';
import type { ChunkBox } from './grid-place';
import type { PieceTable } from './piece-table';
import { DERIVED_PART } from './record';
import type { DeriveInput, DeriveOutput } from './stream-job';
import type { DeriveView } from './stream-sections';
import type { Focus } from './stream-ring';
import type { CollisionRingBounds } from './collision-ring';
import type { WorkerPool } from './worker-pool';

/** The budget part a chunk's collision-only result is counted as. */
export const COLLISION_ALONE_PART = 'collision-alone';

/** How near (cells: 32 m, along the ground and up or down) to a focus a chunk's full derive goes before the streaming work. */
const GROUND_FIRST_CELLS = 64;

/** A chunk's collision-only result arrived (its body is to be made again from {@link CollisionDerives.source}). */
export interface CollisionEvent {
  readonly type: 'collision';
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
}

/** What the collision-only derives need of the streamer and its section derives. */
export interface CollisionDeriveHost {
  readonly store: DeriveView;
  readonly grid: ChunkGrid;
  readonly gridId: number;
  readonly pool: WorkerPool;
  readonly tracker: DirtyTracker;
  readonly radius: number;
  readonly rules: AssemblyRuleSet;
  readonly sectionEdge: SectionEdge;
  /** The only chunks the streamer reads (a structure grid's; absent or null: any): the foci ask within them alone. */
  readonly extent?: ChunkBox | null;
  pieceTable(): PieceTable | null;
  /** The passing boxes that reach chunk (cx, cy, cz) (collision-pass.ts; absent, or undefined: none). */
  passNear?(cx: number, cy: number, cz: number): Float32Array | undefined;
  isResident(cx: number, cy: number, cz: number): boolean;
  /** Whether every section of the chunk has had its full result (or is stranded at the load ring's edge). */
  fullReady(cx: number, cy: number, cz: number): boolean;
  /** Whether every section of the chunk has had its full result (stranded ones not counted): it stays so while the chunk is there. */
  fullDerived(cx: number, cy: number, cz: number): boolean;
  /** Whether full derives go out now for the chunk; and for every chunk within `radius` cells of a point. */
  fullComing(cx: number, cy: number, cz: number): boolean;
  fullComingRound(at: Focus, radius: number): boolean;
  /** The chunk's full derive goes before the streaming work, by `distance` among its like; false: the pool has no room. */
  fullFirst(cx: number, cy: number, cz: number, distance: number): boolean;
  /** Whether every section's full result is of its inputs as they are now (none being rebuilt). */
  fullCurrent(cx: number, cy: number, cz: number): boolean;
  /** The chunk's section input stamps by section id (null: the chunk has no sections). */
  stamps(cx: number, cy: number, cz: number): readonly number[] | null;
  /** Whether every section of the chunk can derive now (its chunk and every chunk its sections reach are resident). */
  derivable(cx: number, cy: number, cz: number): boolean;
  setPart(cx: number, cy: number, cz: number, part: string, bytes: number): boolean;
  emit(e: CollisionEvent): void;
  poke(): void;
  readonly counters: { collisionDerives: number; collisionAir: number; collisionRefused: number };
}

interface Entry {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /** The newest result (null: none yet). */
  source: SectionCollision | null;
  /** The section stamps the newest result was derived from. */
  stamps: readonly number[] | null;
  /** Live job (0: none). */
  job: number;
}

const sameStamps = (a: readonly number[] | null, b: readonly number[] | null): boolean => a !== null && b !== null && a.length === b.length && a.every((v, i) => v === b[i]);

/** A chunk the foci want ground of now. */
interface Wanted {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  d2: number;
  /** By its full derive (else by a collision-only one). */
  readonly full: boolean;
}

export class CollisionDerives {
  private readonly entries = new Map<number, Entry>();
  /** Chunks whose full derive was sent first already, and those that have had it, while they are there. */
  private readonly asked = new Set<number>();
  private readonly derived = new Set<number>();
  private foci: readonly Focus[] = [];
  /** The collision ring's add bounds (cells) the foci ask within. */
  bounds: Pick<CollisionRingBounds, 'radius' | 'height'> = { radius: 0, height: 0 };

  constructor(private readonly host: CollisionDeriveHost) {}

  /** Where bodies need ground (cells): the moving bodies, points ahead of them, the camera where level 0 is drawn. */
  setFoci(foci: readonly Focus[]): void {
    this.foci = foci.map((f) => ({ x: f.x, y: f.y, z: f.z }));
  }

  /** Live collision-only jobs. */
  get deriving(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.job !== 0) n++;
    return n;
  }

  /** Chunks holding a collision-only result. */
  get count(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.source !== null) n++;
    return n;
  }

  /** A chunk's collision-only result by section, current or not (null: none, or its full result took over). */
  source(cx: number, cy: number, cz: number): SectionCollision | null {
    if (!chunkInWorld(this.host.grid, cx, cy, cz)) return null;
    return this.entries.get(chunkKey(this.host.grid, cx, cy, cz))?.source ?? null;
  }

  /** Whether every section of a chunk has its full result of its inputs as they are now (the hand-over's test). */
  fullCurrent(cx: number, cy: number, cz: number): boolean {
    return this.host.fullCurrent(cx, cy, cz);
  }

  /** Whether a chunk's collision-only result is of its sections as they are now (none: false). */
  fresh(cx: number, cy: number, cz: number): boolean {
    if (!chunkInWorld(this.host.grid, cx, cy, cz)) return false;
    const e = this.entries.get(chunkKey(this.host.grid, cx, cy, cz));
    return e !== undefined && e.source !== null && sameStamps(e.stamps, this.host.stamps(cx, cy, cz));
  }

  /** The chunk left the stream: its result and job go (its parts went with the chunk). */
  dropped(cx: number, cy: number, cz: number): void {
    const key = chunkKey(this.host.grid, cx, cy, cz);
    this.asked.delete(key);
    this.derived.delete(key);
    const e = this.entries.get(key);
    if (e === undefined) return;
    if (e.job !== 0) this.host.pool.cancel(e.job);
    this.entries.delete(key);
  }

  /** Whether bodies' ground was waiting at the last {@link look} (the streamer's loads leave the pool room for it then). */
  waiting = false;
  /** What that look found to send. */
  private found: readonly Wanted[] = [];

  /** Looks what ground is wanted now ({@link waiting}), for the {@link request} of the same update. */
  look(): void {
    this.found = this.wantedNow();
    this.waiting = this.found.length > 0 || this.deriving > 0;
  }

  /** Whether any job is out or could be sent (the streamer's idle check). */
  pending(out = true): boolean {
    return (out && this.deriving > 0) || this.wantedNow().length > 0;
  }

  /**
   * Lets go of results whose chunk has its full result now, then sends jobs for the chunks the foci wanted at the last
   * {@link look}, nearest to their focus first, as far as the pool has room and `msPerUpdate` of main-thread time lasts
   * (one at least).
   */
  request(msPerUpdate: number): void {
    const h = this.host;
    for (const [key, e] of this.entries) {
      if (e.job !== 0 || !h.fullCurrent(e.cx, e.cy, e.cz)) continue;
      this.entries.delete(key);
      h.setPart(e.cx, e.cy, e.cz, COLLISION_ALONE_PART, 0);
    }
    const t0 = performance.now();
    let sent = 0;
    for (const { cx, cy, cz, d2, full } of this.found) {
      if (h.pool.room() <= 0 || (sent > 0 && performance.now() - t0 > msPerUpdate)) break;
      if (!full) this.send(cx, cy, cz, d2);
      else if (h.fullFirst(cx, cy, cz, d2)) this.asked.add(chunkKey(h.grid, cx, cy, cz));
      sent++;
    }
    this.found = [];
  }

  /** Chunks the foci want ground of now that is not on its way as they need it, nearest to their focus first. */
  private wantedNow(): readonly Wanted[] {
    const h = this.host;
    const g = h.grid;
    const e = g.edge;
    const out = new Map<number, Wanted>();
    if (this.bounds.radius <= 0) return [];
    // A structure grid holds a few chunks: its foci's rings are cut to them, not scanned round each focus.
    const b = h.extent ?? null;
    const lo = (v: number, a: number): number => (b === null ? v : Math.max(v, b.min[a]!));
    const hi = (v: number, a: number): number => (b === null ? v : Math.min(v, b.max[a]!));
    for (const f of this.foci) {
      // Where every chunk's full derive is coming, only those near enough to go first are looked at.
      const all = !h.fullComingRound(f, this.bounds.radius);
      const radius = all ? this.bounds.radius : Math.min(this.bounds.radius, GROUND_FIRST_CELLS);
      const height = all ? this.bounds.height : Math.min(this.bounds.height, GROUND_FIRST_CELLS);
      const x0 = lo(Math.floor((f.x - radius) / e), 0);
      const x1 = hi(Math.floor((f.x + radius) / e), 0);
      const z0 = lo(Math.floor((f.z - radius) / e), 2);
      const z1 = hi(Math.floor((f.z + radius) / e), 2);
      const y0 = lo(Math.floor((f.y - height) / e), 1);
      const y1 = hi(Math.floor((f.y + height) / e), 1);
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
        const gx = f.x < cx * e ? cx * e - f.x : f.x > cx * e + e ? f.x - cx * e - e : 0;
        const gz = f.z < cz * e ? cz * e - f.z : f.z > cz * e + e ? f.z - cz * e - e : 0;
        const h2 = gx * gx + gz * gz;
        if (h2 >= radius * radius) continue;
        for (let cy = y0; cy <= y1; cy++) {
          const gy = f.y < cy * e ? cy * e - f.y : f.y > cy * e + e ? f.y - cy * e - e : 0;
          if (gy >= height || !chunkInWorld(g, cx, cy, cz)) continue;
          const key = chunkKey(g, cx, cy, cz);
          if (this.derived.has(key)) continue;
          // The column under a body before the air over it: the ground it stands on is lower than it.
          const d2 = h2 + (f.y >= cy * e ? 0 : gy * gy);
          const was = out.get(key);
          if (was !== undefined) {
            was.d2 = Math.min(was.d2, d2);
            continue;
          }
          if (!h.isResident(cx, cy, cz)) continue;
          const full = h.fullComing(cx, cy, cz);
          // One whose full derive is held back goes first again when it comes back.
          if (!full) this.asked.delete(key);
          else if (this.asked.has(key) || h2 >= GROUND_FIRST_CELLS ** 2 || gy >= GROUND_FIRST_CELLS) continue;
          const en = this.entries.get(key);
          if (en !== undefined && (en.job !== 0 || sameStamps(en.stamps, h.stamps(cx, cy, cz)))) continue;
          if (h.fullReady(cx, cy, cz)) {
            if (h.fullDerived(cx, cy, cz)) this.derived.add(key);
            continue;
          }
          if (h.derivable(cx, cy, cz)) out.set(key, { cx, cy, cz, d2, full });
        }
      }
    }
    return [...out.values()].sort((a, b) => a.d2 - b.d2);
  }

  private send(cx: number, cy: number, cz: number, d2: number): void {
    const h = this.host;
    const g = h.grid;
    const key = chunkKey(g, cx, cy, cz);
    let en = this.entries.get(key);
    if (en === undefined) this.entries.set(key, (en = { cx, cy, cz, source: null, stamps: null, job: 0 }));
    const stamps = h.stamps(cx, cy, cz);
    const n = (g.edge / h.sectionEdge) ** 3;
    const ids = Array.from({ length: n }, (_, i) => i);
    const apron = buildApron(h.store, cx, cy, cz, h.radius);
    if (h.store.chunkForm(cx, cy, cz) === 'absent' && apron.dense.every((d, k) => d === 0 && apron.uniform[k] === 0)) {
      // Air with air all round collides with nothing: answered here, as the full derive answers it.
      this.landed(en, ids.map(() => null), stamps);
      h.counters.collisionAir++;
      return;
    }
    const payload = h.store.chunkPayload(cx, cy, cz);
    const pieces = h.pieceTable();
    const pass = h.passNear?.(cx, cy, cz);
    const id = h.tracker.beginJob({ grid: h.gridId, key }).id;
    h.tracker.expireJob(id);
    en.job = id;
    const input: DeriveInput = {
      edge: g.edge,
      chunk: { grid: h.gridId, cx, cy, cz },
      payload,
      radius: h.radius,
      apron,
      rules: rulesRef(h.rules),
      parts: DERIVED_PART.collision,
      ...(pieces === null ? {} : { pieces: pieces.bytes }),
      ...(pass === undefined ? {} : { pass }),
      sections: { edge: h.sectionEdge, ids },
    };
    void h.pool.submit<DeriveOutput>({ id, kind: 'derive', lane: 'edit', distance: d2, input, transfer: payloadTransfer(payload, apronTransfer(apron)) }).then((o) => {
      h.poke();
      const e = this.entries.get(key);
      if (e === undefined || e.job !== id) return;
      e.job = 0;
      if (o.status !== 'done') {
        // Refused or failed: the same input fails again, so it is not asked for again until the chunk changes.
        if (o.status === 'refused' || o.status === 'failed') {
          e.stamps = stamps;
          h.counters.collisionRefused++;
        }
        return;
      }
      const out = o.output as DeriveOutput;
      const parts: Array<CollisionPart | null> = new Array<CollisionPart | null>(n).fill(null);
      for (const r of out.sections ?? []) parts[r.id] = r.collision ?? null;
      h.counters.collisionDerives++;
      this.landed(e, parts, stamps);
    });
  }

  /** A chunk's collision-only result is in: kept and announced, unless its full result landed meanwhile (the same surface, newer). */
  private landed(e: Entry, parts: readonly (CollisionPart | null)[], stamps: readonly number[] | null): void {
    const h = this.host;
    const { cx, cy, cz } = e;
    if (h.fullCurrent(cx, cy, cz)) {
      this.entries.delete(chunkKey(h.grid, cx, cy, cz));
      h.setPart(cx, cy, cz, COLLISION_ALONE_PART, 0);
      return;
    }
    e.source = parts;
    e.stamps = stamps;
    h.setPart(cx, cy, cz, COLLISION_ALONE_PART, parts.reduce((n, p) => n + (p === null ? 0 : collisionPartBytes(p)), 0));
    h.emit({ type: 'collision', cx, cy, cz });
  }
}
