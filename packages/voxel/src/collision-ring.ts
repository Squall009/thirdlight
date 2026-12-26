/**
 * The collision ring: which resident chunks have physics bodies. Bodies
 * cost far more than draws (a ground trimesh takes ~140 bytes of the
 * physics engine's heap a triangle, several times the geometry handed
 * over) and only what can touch them needs them: characters and scripts
 * act near the world's foci, while the stream ring around them is mostly
 * only drawn. So a chunk gets a body only while any part of it lies within
 * the collision radius (horizontal) and height (vertical) of a focus, and
 * keeps it until it is past those bounds plus a hysteresis for every
 * focus, so a focus moving back and forth across a chunk edge does not add
 * and remove the same bodies.
 *
 * The distance is to the chunk's box, not its centre: everything nearer
 * than the radius to a focus is solid, whatever the chunk edge.
 *
 * Inside the ring, a chunk's body follows its draw: the `chunk` event that
 * replaces its draw replaces its body in the same task (the atomic swap of
 * an edit holds for bodies and draws alike), once the last of the chunks
 * told of together is in: a swap over several is one change of the physics
 * engine's world ({@link CollisionRing.flush}). Chunks entering the ring as
 * the foci move get their bodies on {@link CollisionRing.update}, nearest
 * first and within a main-thread time slice (at least one body a call);
 * chunks leaving lose theirs at once, farthest first. Each body's bytes are
 * registered as the chunk's `collision` part in the stream budget, so
 * physics memory is counted with the voxels and derived data it comes
 * from, and an evicted or unloaded chunk takes its body with it.
 *
 * What a chunk collides with is the feed's to say and the bodies' to read
 * (`S`): its sections joined, for one body a chunk, or apart, for one each
 * (derived-collision.ts `SectionCollision`).
 */
import { frameSliceMs } from '@thirdlight/shared';

import { chunkInWorld, chunkKey, type ChunkGrid } from './coords';
import type { CollisionSource } from './derived-collision';
import { DEFAULT_COLLISION_RING, type Focus } from './stream-ring';

/** Collision ring bounds in cells: a body is added within radius/height and kept until past keepRadius/keepHeight. */
export interface CollisionRingBounds {
  readonly radius: number;
  readonly height: number;
  readonly keepRadius: number;
  readonly keepHeight: number;
}

/**
 * Cells past the collision bounds a chunk keeps its body (8 m): enough
 * that walking along a chunk edge never re-adds a body, small against the
 * radius so the ring stays the size asked for.
 */
export const COLLISION_RING_HYSTERESIS_CELLS = 16;

/** How far over a body (or a coarse floor's top) its column's collision is asked for (cells: 4 m): a character's height and a jump. */
export const COLUMN_BODY_REACH_CELLS = 8;

/**
 * How far under a body (or a coarse floor's lowest corner) its column's collision is asked for (cells: 4 m): the coarse
 * ground's error under its floor, and what a body put on the fine ground at a hand-over may be set down by. Deeper
 * ground is asked as a falling body reaches it.
 */
export const COLUMN_GROUND_DEPTH_CELLS = 8;

/**
 * How far to the side of a body a stranded section of its chunk (ground not known: one at the load ring's edge) holds
 * it (cells: 4 m): what it can step onto before its next test. A stranded section farther off is the world's edge, as
 * drawn, until the body nears it; counted from the body anywhere in its chunk, one 32-cell chunk at the ring's edge
 * would hold a body standing well inside the loaded ground for good.
 */
export const COLUMN_BODY_SIDE_CELLS = 8;

/** The budget part a chunk's body is counted as. */
export const COLLISION_PART = 'collision';

/**
 * Seconds of a moving body's travel its collision is asked for ahead of it: a collision-only derive and its body
 * take a few frames, so a body at speed finds its ground made before it gets there.
 */
export const COLLISION_LEAD_SECONDS = 0.5;

/** Bodies slower than this (cells a second: 2 m/s) get no points ahead: a walk stays inside the ring's hysteresis. */
export const COLLISION_LEAD_MIN_SPEED = 4;

/** Faster than this (cells a second: 600 m/s) a body's step is a placement, not travel: no points ahead. */
export const COLLISION_LEAD_MAX_SPEED = 1200;

/**
 * The points ahead of a body (cells) its collision is asked for: along its velocity (cells a second) over
 * {@link COLLISION_LEAD_SECONDS}, spaced no farther apart than the ring's radius so the ring's discs join into a
 * corridor; none for a body slower than {@link COLLISION_LEAD_MIN_SPEED} or faster than {@link COLLISION_LEAD_MAX_SPEED}.
 */
export function collisionLeadPoints(at: Focus, velocity: Focus, radius: number): Focus[] {
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  if (!(speed >= COLLISION_LEAD_MIN_SPEED) || speed > COLLISION_LEAD_MAX_SPEED || !(radius > 0)) return [];
  const reach = speed * COLLISION_LEAD_SECONDS;
  const n = Math.ceil(reach / radius);
  const out: Focus[] = [];
  for (let i = 1; i <= n; i++) {
    const t = (COLLISION_LEAD_SECONDS * i) / n;
    out.push({ x: at.x + velocity.x * t, y: at.y + velocity.y * t, z: at.z + velocity.z * t });
  }
  return out;
}

/** The bounds for a collision radius and height (cells; default {@link DEFAULT_COLLISION_RING}) with the hysteresis. */
export function collisionRingBounds(r: Readonly<{ radius: number; height: number }> = DEFAULT_COLLISION_RING, hysteresis = COLLISION_RING_HYSTERESIS_CELLS): CollisionRingBounds {
  for (const v of [r.radius, r.height, hysteresis]) if (!(v >= 0) || !Number.isFinite(v)) throw new RangeError('collision ring bounds must be finite and ≥ 0');
  return Object.freeze({ radius: r.radius, height: r.height, keepRadius: r.radius + hysteresis, keepHeight: r.height + hysteresis });
}

/** The physics side: builds and drops a chunk's body (or its bodies: here one thing). */
export interface CollisionBodies<S = CollisionSource> {
  /** Replaces the chunk's body with one built from `source`; returns the bytes it costs (0: nothing to collide, no body). */
  set(key: number, cx: number, cy: number, cz: number, source: S): number;
  /** Drops the chunk's body, if any. */
  remove(key: number): void;
  /** Hands everything set and removed since the last call to the physics engine, as one change of its world (absent: each went at once). */
  flush?(): void;
}

/** The streaming side. */
export interface CollisionRingFeed<S = CollisionSource> {
  isResident(cx: number, cy: number, cz: number): boolean;
  /** What the chunk collides with as it is derived now (null: nothing derived). */
  collisionOf(cx: number, cy: number, cz: number): S | null;
  setPart(cx: number, cy: number, cz: number, part: string, bytes: number): boolean;
}

export interface CollisionRingOptions<S = CollisionSource> {
  readonly grid: ChunkGrid;
  readonly bodies: CollisionBodies<S>;
  readonly feed: CollisionRingFeed<S>;
  /** Default: {@link collisionRingBounds}(). */
  readonly bounds?: CollisionRingBounds;
  /**
   * Main-thread milliseconds an update may spend adding the bodies of chunks that entered the ring (at least one body
   * a call): a flight past many chunks spreads its adds over frames instead of stalling one. Default: the frame
   * arbiter's `voxelCollisionAdd` slice, asked each update.
   */
  readonly addMsPerUpdate?: number;
}

interface Member {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /** Bytes its body is counted at (0: inside the ring, no body: air, or not derived yet). */
  bytes: number;
}

/** What one {@link CollisionRing.update} did. */
export interface CollisionRingUpdate {
  readonly added: number;
  readonly removed: number;
  /** Chunks inside the ring left without a body for a later update (the time slice ran out). */
  readonly waiting: number;
}

/** Distance (cells) from `p` to the span [lo, lo + edge) along one axis. */
function axisGap(p: number, lo: number, edge: number): number {
  return p < lo ? lo - p : p > lo + edge ? p - lo - edge : 0;
}

/**
 * Whether any focus is nearer than `radius` (horizontally) and `height` (vertically) to a chunk's box (cells;
 * strictly: a box only touching the bound is out, as cells are half-open): the collision ring's test.
 */
export function chunkNearFoci(grid: ChunkGrid, foci: readonly Focus[], cx: number, cy: number, cz: number, radius: number, height: number): boolean {
  const e = grid.edge;
  for (const f of foci) {
    const gx = axisGap(f.x, cx * e, e);
    const gz = axisGap(f.z, cz * e, e);
    if (gx * gx + gz * gz < radius * radius && axisGap(f.y, cy * e, e) < height) return true;
  }
  return false;
}

export class CollisionRing<S = CollisionSource> {
  private current: CollisionRingBounds;
  private readonly grid: ChunkGrid;
  private readonly bodies: CollisionBodies<S>;
  private readonly feed: CollisionRingFeed<S>;
  private readonly addMs: number | undefined;
  private foci: readonly Focus[] = [];
  private readonly members = new Map<number, Member>();
  /** Bodies added and removed since the ring was made (one made again counts in both). */
  adds = 0;
  removes = 0;
  /** Bytes of every body in the ring (what its parts add to the budget). */
  bytes = 0;

  constructor(opts: CollisionRingOptions<S>) {
    this.grid = opts.grid;
    this.bodies = opts.bodies;
    this.feed = opts.feed;
    this.current = opts.bounds ?? collisionRingBounds();
    this.addMs = opts.addMsPerUpdate;
  }

  /** Where bodies are added and kept (cells). */
  get bounds(): CollisionRingBounds {
    return this.current;
  }

  /** New bounds, applied by the next {@link update}: bodies past the new keep bounds go, chunks inside the new add bounds get theirs. */
  setBounds(bounds: CollisionRingBounds): void {
    this.current = bounds;
  }

  /** The points bodies are kept around (cells): the camera, characters, anything that collides. */
  setFoci(foci: readonly Focus[]): void {
    this.foci = foci.map((f) => ({ x: f.x, y: f.y, z: f.z }));
  }

  /** Chunks with a body. */
  get count(): number {
    let n = 0;
    for (const m of this.members.values()) if (m.bytes > 0) n++;
    return n;
  }

  /** Whether the chunk has a body. */
  has(cx: number, cy: number, cz: number): boolean {
    return (this.members.get(chunkKey(this.grid, cx, cy, cz))?.bytes ?? 0) > 0;
  }

  /** Squared horizontal gap and vertical gap (cells) from the nearest focus to a chunk's box; [Infinity, Infinity] without foci. */
  private gaps(cx: number, cy: number, cz: number): [number, number] {
    const e = this.grid.edge;
    let best2 = Infinity;
    let bestY = Infinity;
    for (const f of this.foci) {
      const gx = axisGap(f.x, cx * e, e);
      const gz = axisGap(f.z, cz * e, e);
      const gy = axisGap(f.y, cy * e, e);
      const h2 = gx * gx + gz * gz;
      // Nearest by horizontal gap, then vertical: the order bodies are added and removed in.
      if (h2 < best2 || (h2 === best2 && gy < bestY)) {
        best2 = h2;
        bestY = gy;
      }
    }
    return [best2, bestY];
  }

  private within(cx: number, cy: number, cz: number, radius: number, height: number): boolean {
    return chunkNearFoci(this.grid, this.foci, cx, cy, cz, radius, height);
  }

  /**
   * Whether a chunk column's collision is in place for something standing
   * in it: the column lies within the add bounds of a focus, and each of its
   * chunks asked for within those bounds is in the ring and `ready` (its
   * derive arrived, so its body is the chunk's ground and not a placeholder
   * for results still on their way). False for a column no focus reaches.
   * `counts` leaves chunks out that can hold nothing (a structure grid's
   * chunks past the box its files hold, never streamed): false where it
   * leaves none.
   *
   * The chunks asked for are those a body in the column can touch: with
   * `spans` (cells, each a low and a high height: a coarse floor's band, a
   * body's height), the rows holding each span's low less
   * {@link COLUMN_GROUND_DEPTH_CELLS} (the ground under it) to its high plus
   * {@link COLUMN_BODY_REACH_CELLS}, and `ready` is told the heights a body
   * stands or walks in (the span's low less the depth to its high: a chunk's
   * part outside them, deep under the ground or over the body, where only a
   * ceiling would be unknown, does not hold it back); without, every row
   * within the ring's height of every focus. A focus high
   * over the ground (the camera) asks rows nothing stands in, at the load
   * ring's edge, whose results never come, so its column would never settle.
   */
  columnSettled(cx: number, cz: number, ready: (cx: number, cy: number, cz: number, lo?: number, hi?: number) => boolean, counts?: (cx: number, cy: number, cz: number) => boolean, spans?: readonly (readonly [number, number])[]): boolean {
    const b = this.bounds;
    const e = this.grid.edge;
    let any = false;
    const row = (cy: number, lo?: number, hi?: number): boolean => {
      if (!chunkInWorld(this.grid, cx, cy, cz) || !this.within(cx, cy, cz, b.radius, b.height) || counts?.(cx, cy, cz) === false) return true;
      if (!this.members.has(chunkKey(this.grid, cx, cy, cz)) || !ready(cx, cy, cz, lo, hi)) return false;
      any = true;
      return true;
    };
    if (spans !== undefined) {
      for (const [y0, y1] of spans) {
        const lo = y0 - COLUMN_GROUND_DEPTH_CELLS;
        for (let cy = Math.floor(lo / e); cy <= Math.floor((y1 + COLUMN_BODY_REACH_CELLS) / e); cy++) if (!row(cy, lo, y1)) return false;
      }
      return any;
    }
    const asked = new Set<number>();
    for (const f of this.foci) {
      for (let cy = Math.floor((f.y - b.height) / e); cy <= Math.floor((f.y + b.height) / e); cy++) {
        if (asked.has(cy)) continue;
        asked.add(cy);
        if (!row(cy)) return false;
      }
    }
    return any;
  }

  /** Whether the chunk belongs in the ring: within the add bounds, or a member within the keep bounds. */
  wants(cx: number, cy: number, cz: number): boolean {
    const b = this.bounds;
    if (this.within(cx, cy, cz, b.radius, b.height)) return true;
    return this.members.has(chunkKey(this.grid, cx, cy, cz)) && this.within(cx, cy, cz, b.keepRadius, b.keepHeight);
  }

  /**
   * A chunk's sections took new results (the streamer's `chunk` event, not
   * shader-only): inside the ring its body is replaced now, from `source`
   * when the caller has what it collides with (the draw's join), else from
   * the feed's. Returns whether the chunk is in the ring (its body replaced
   * or, with nothing to collide, dropped). After the last of the chunks
   * told of together, {@link flush}.
   */
  changed(cx: number, cy: number, cz: number, source?: S | null): boolean {
    if (!this.wants(cx, cy, cz) || !this.feed.isResident(cx, cy, cz)) return false;
    this.place(cx, cy, cz, source === undefined ? this.feed.collisionOf(cx, cy, cz) : source);
    return true;
  }

  /** The chunks that changed together are all in: their bodies go to the physics engine as one change. */
  flush(): void {
    this.bodies.flush?.();
  }

  /**
   * The chunk left the stream (unloaded or evicted): its body goes with it.
   * Its budget parts went with the chunk, so none is cleared here (the
   * streamer announces the unload before it forgets the chunk, and a
   * second subtraction would undercount the budget).
   */
  unloaded(cx: number, cy: number, cz: number): void {
    const key = chunkKey(this.grid, cx, cy, cz);
    const m = this.members.get(key);
    if (m === undefined) return;
    if (m.bytes > 0) this.drop(key, m, false);
    this.members.delete(key);
  }

  private place(cx: number, cy: number, cz: number, source: S | null): void {
    const key = chunkKey(this.grid, cx, cy, cz);
    let m = this.members.get(key);
    if (m === undefined) {
      m = { cx, cy, cz, bytes: 0 };
      this.members.set(key, m);
    }
    const had = m.bytes > 0;
    if (had) {
      // The body it has stands until the bodies put the new one in its place (they may keep what did not change).
      this.bytes -= m.bytes;
      m.bytes = 0;
      this.removes++;
    }
    const bytes = source === null ? 0 : this.bodies.set(key, cx, cy, cz, source);
    if (bytes <= 0) {
      if (!had) return;
      if (source === null) this.bodies.remove(key);
      this.feed.setPart(cx, cy, cz, COLLISION_PART, 0);
      return;
    }
    // Only a resident chunk carries parts: a body the budget cannot count is not kept.
    if (!this.feed.setPart(cx, cy, cz, COLLISION_PART, bytes)) {
      this.bodies.remove(key);
      return;
    }
    m.bytes = bytes;
    this.bytes += bytes;
    this.adds++;
  }

  /** Drops a member's body; `clearPart`: take its bytes off the chunk's budget parts too. */
  private drop(key: number, m: Member, clearPart: boolean): void {
    this.bodies.remove(key);
    this.bytes -= m.bytes;
    m.bytes = 0;
    this.removes++;
    if (clearPart) this.feed.setPart(m.cx, m.cy, m.cz, COLLISION_PART, 0);
  }

  /**
   * After the foci moved: bodies of chunks past the keep bounds of every
   * focus are removed (farthest first), then resident chunks within the
   * add bounds that are not in the ring get theirs (nearest first) until
   * the time slice is spent. Each goes to the physics engine before the
   * next is made, so the slice counts what it cost there.
   */
  update(): CollisionRingUpdate {
    const b = this.bounds;
    const leaving: Array<{ key: number; m: Member; h2: number; y: number }> = [];
    for (const [key, m] of this.members) {
      if (this.within(m.cx, m.cy, m.cz, b.keepRadius, b.keepHeight)) continue;
      const [h2, y] = this.gaps(m.cx, m.cy, m.cz);
      leaving.push({ key, m, h2, y });
    }
    leaving.sort((p, q) => q.h2 - p.h2 || q.y - p.y);
    let removed = 0;
    for (const l of leaving) {
      if (l.m.bytes > 0) {
        this.drop(l.key, l.m, true);
        removed++;
      }
      this.members.delete(l.key);
    }
    const entering = this.entering();
    const t0 = performance.now();
    const addMs = this.addMs ?? frameSliceMs('voxelCollisionAdd');
    let added = 0;
    let done = 0;
    for (const c of entering) {
      // At least one body a call, so a slice too short for one still makes progress (chunks with nothing to collide are cheap).
      if (added > 0 && performance.now() - t0 >= addMs) break;
      done++;
      const before = this.adds;
      this.place(c.cx, c.cy, c.cz, this.feed.collisionOf(c.cx, c.cy, c.cz));
      this.flush();
      added += this.adds - before;
    }
    this.flush();
    return { added, removed, waiting: entering.length - done };
  }

  /** Resident chunks within the add bounds of a focus and not in the ring, nearest first. */
  private entering(): Array<{ cx: number; cy: number; cz: number; h2: number; y: number }> {
    const b = this.bounds;
    const e = this.grid.edge;
    const seen = new Set<number>();
    const out: Array<{ cx: number; cy: number; cz: number; h2: number; y: number }> = [];
    for (const f of this.foci) {
      const x0 = Math.floor((f.x - b.radius) / e);
      const x1 = Math.floor((f.x + b.radius) / e);
      const z0 = Math.floor((f.z - b.radius) / e);
      const z1 = Math.floor((f.z + b.radius) / e);
      const y0 = Math.floor((f.y - b.height) / e);
      const y1 = Math.floor((f.y + b.height) / e);
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) {
        if (!chunkInWorld(this.grid, cx, cy, cz)) continue;
        const key = chunkKey(this.grid, cx, cy, cz);
        if (seen.has(key) || this.members.has(key)) continue;
        seen.add(key);
        if (!this.within(cx, cy, cz, b.radius, b.height) || !this.feed.isResident(cx, cy, cz)) continue;
        const [h2, y] = this.gaps(cx, cy, cz);
        out.push({ cx, cy, cz, h2, y });
      }
    }
    return out.sort((p, q) => p.h2 - q.h2 || p.y - q.y);
  }
}
