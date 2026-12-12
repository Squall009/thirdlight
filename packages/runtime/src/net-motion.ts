/**
 * How a networked object moves from what its server says (`netTransform`):
 * snapshot interpolation, and a path followed at a speed from a start time.
 * Times are milliseconds on the server's clock (the space's endpoint's
 * estimate, `ctx.net.serverTime`).
 *
 * - **Snapshots.** A small buffer of (server time, position, rotation), in
 *   time order. The object is drawn `delay` behind the server's clock: between
 *   the two snapshots around that time it is interpolated (position lerped,
 *   rotation slerped); past the newest it carries on at the velocity of the
 *   last two for at most `extrapolate`, then stops; before the oldest it
 *   stands at it. Two snapshots more than `snap` metres apart are a jump: it
 *   stands at the first until the second's time, then at the second.
 * - **Holding.** After the page was hidden the object stands at its newest
 *   snapshot (whatever arrives meanwhile, the newest of it) until a snapshot
 *   reaches its draw time: a backlog that arrives late is never played out.
 * - **Paths.** Waypoints, a speed and a start time: the distance along the
 *   path is the speed times the server time since the start, walked by the
 *   one waypoint follower (path-follower.ts).
 * - **Ground.** With `ground`, a snapshot object's and a path's position
 *   stands on the world's surface under it (one read, `groundAt`).
 *
 * No I/O, no three.js.
 */
import { slerpQuatInto } from './interp';
import { pathLengths, seekPath, type PathState } from './path-follower';
import type { TransformState } from './types';

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

/** Snapshots an object keeps (the newest; an older one past them is dropped). */
export const NET_SNAPSHOT_SLOTS = 32;
/** Numbers a snapshot takes in the buffer: time, position (3), rotation (4). */
const SLOT = 8;

/** A networked transform's tuning, in the units the motion runs in (ms, metres). */
export interface NetMotionTuning {
  readonly delayMs: number;
  readonly extrapolateMs: number;
  readonly snap: number;
  readonly ground: boolean;
  /** The animator parameters its motion feeds ("": none). */
  readonly speedParam: string;
  readonly movingParam: string;
  /** Predicted by the local player's moves, corrected by its server. */
  readonly predict: boolean;
  readonly correctDistance: number;
  readonly correctTimeMs: number;
}

/** A path an object follows. */
export interface NetPath {
  readonly state: PathState;
  /** Server time (ms) it leaves the first point. */
  readonly start: number;
  /** The path's whole length (m). */
  readonly total: number;
  /** The distance it stands at along it (m). */
  travelled: number;
  /** A set yaw (radians about +Y, 0 facing +Z), or null: it faces along its travel. */
  readonly facing: number | null;
  /** Arrived (its arrival was reported). */
  arrived: boolean;
  /** The surface height under it, the column it was read in (a new read only when it moves to another column). */
  groundY: number | null;
  groundCol: number;
  groundRow: number;
}

/** What one step of a path did: the waypoints it reached (indices) and whether it arrived. */
export interface NetPathStep {
  readonly reached: readonly number[];
  readonly arrived: boolean;
}

const NO_REACHED: readonly number[] = Object.freeze([]);
const STILL: NetPathStep = Object.freeze({ reached: NO_REACHED, arrived: false });

/** A yaw about +Y as a rotation (0 facing +Z). */
export function yawRotation(yaw: number, out: number[]): void {
  out[0] = 0;
  out[1] = Math.sin(yaw / 2);
  out[2] = 0;
  out[3] = Math.cos(yaw / 2);
}

/** An object's snapshots, oldest first. */
export class SnapshotBuffer {
  private readonly data = new Float64Array(NET_SNAPSHOT_SLOTS * SLOT);
  private n = 0;
  /** Standing at the newest until a snapshot reaches the draw time (after a hidden page). */
  holding = false;
  /** With `ground`: the surface height last read under it and its column (see `groundAt`). */
  groundY: number | null = null;
  groundCol = NaN;
  groundRow = NaN;

  get count(): number {
    return this.n;
  }

  /** The newest snapshot's time (ms), or -Infinity when empty. */
  get newest(): number {
    return this.n === 0 ? -Infinity : this.data[(this.n - 1) * SLOT]!;
  }

  /** Add one snapshot in time order (one at the time of another replaces it; one older than a full buffer's oldest is dropped). */
  add(t: number, x: number, y: number, z: number, q: ArrayLike<number> | null, qi: number): void {
    const d = this.data;
    let i = this.n;
    while (i > 0 && d[(i - 1) * SLOT]! > t) i -= 1;
    if (i > 0 && d[(i - 1) * SLOT] === t) i -= 1;
    else {
      if (this.n === NET_SNAPSHOT_SLOTS) {
        if (i === 0) return;
        // The oldest goes to make room.
        d.copyWithin(0, SLOT, this.n * SLOT);
        this.n -= 1;
        i -= 1;
      }
      d.copyWithin((i + 1) * SLOT, i * SLOT, this.n * SLOT);
      this.n += 1;
    }
    const o = i * SLOT;
    const prev = i > 0 ? (i - 1) * SLOT : -1;
    d[o] = t;
    d[o + 1] = x;
    d[o + 2] = y;
    d[o + 3] = z;
    if (q !== null) {
      d[o + 4] = q[qi]!;
      d[o + 5] = q[qi + 1]!;
      d[o + 6] = q[qi + 2]!;
      d[o + 7] = q[qi + 3]!;
    } else if (prev >= 0) d.copyWithin(o + 4, prev + 4, prev + 8);
    else d.set([NaN, NaN, NaN, NaN], o + 4);
  }

  /** Only the newest is kept, and the object stands at it until a snapshot reaches the draw time. */
  hold(): void {
    if (this.n > 1) {
      this.data.copyWithin(0, (this.n - 1) * SLOT, this.n * SLOT);
      this.n = 1;
    }
    this.holding = this.n > 0;
  }

  /**
   * Pose the transform at draw time `r` (ms on the server's clock; null: no
   * clock yet, so it stands at the newest). Snapshots no longer needed (two
   * older than the draw time) are dropped.
   */
  pose(r: number | null, tune: NetMotionTuning, out: TransformState): void {
    const d = this.data;
    if (this.n === 0) return;
    if (this.holding && r !== null && this.newest >= r) this.holding = false;
    if (r === null || this.holding) return this.write(this.n - 1, out);
    // Snapshots wholly behind the draw time go (the one just before it stays, and the last two always do).
    let drop = 0;
    while (drop + 2 < this.n && d[(drop + 1) * SLOT]! <= r) drop += 1;
    if (drop > 0) {
      d.copyWithin(0, drop * SLOT, this.n * SLOT);
      this.n -= drop;
    }
    const t0 = d[0]!;
    if (r <= t0 || this.n === 1) return this.write(0, out);
    if (r < d[SLOT]!) {
      // Between the first two.
      if (this.apart(0, 1) > tune.snap) return this.write(0, out);
      const u = (r - t0) / (d[SLOT]! - t0);
      return this.blend(0, 1, u, out);
    }
    // Past the newest: carry on at the last velocity for at most the bound, then stop.
    const last = this.n - 1;
    this.write(last, out);
    if (last < 1 || this.apart(last - 1, last) > tune.snap) return;
    const a = (last - 1) * SLOT;
    const b = last * SLOT;
    const span = d[b]! - d[a]!;
    if (span <= 0) return;
    const ahead = Math.min(r - d[b]!, tune.extrapolateMs);
    const k = ahead / span;
    for (let i = 0; i < 3; i++) out.position[i] = d[b + 1 + i]! + (d[b + 1 + i]! - d[a + 1 + i]!) * k;
  }

  private apart(i: number, j: number): number {
    const d = this.data;
    const a = i * SLOT;
    const b = j * SLOT;
    return Math.hypot(d[b + 1]! - d[a + 1]!, d[b + 2]! - d[a + 2]!, d[b + 3]! - d[a + 3]!);
  }

  private write(i: number, out: TransformState): void {
    const o = i * SLOT;
    const d = this.data;
    out.position[0] = d[o + 1]!;
    out.position[1] = d[o + 2]!;
    out.position[2] = d[o + 3]!;
    if (!Number.isNaN(d[o + 4]!)) {
      out.rotation[0] = d[o + 4]!;
      out.rotation[1] = d[o + 5]!;
      out.rotation[2] = d[o + 6]!;
      out.rotation[3] = d[o + 7]!;
    }
  }

  private blend(i: number, j: number, u: number, out: TransformState): void {
    const d = this.data;
    const a = i * SLOT;
    const b = j * SLOT;
    for (let k = 1; k <= 3; k++) out.position[k - 1] = d[a + k]! + (d[b + k]! - d[a + k]!) * u;
    // A snapshot without a rotation keeps the object's own.
    if (Number.isNaN(d[a + 4]!) || Number.isNaN(d[b + 4]!)) return;
    const qa: Quat = [d[a + 4]!, d[a + 5]!, d[a + 6]!, d[a + 7]!];
    const qb: Quat = [d[b + 4]!, d[b + 5]!, d[b + 6]!, d[b + 7]!];
    slerpQuatInto(out.rotation, qa, qb, u);
  }
}

/** A path through `points` (world metres) at `speed` m/s from server time `start`, facing along travel or a set yaw. */
export function netPath(points: Vec3[], speed: number, start: number, facing: number | null): NetPath {
  const state: PathState = { points, lengths: pathLengths(points, false), speed, mode: 'once', wait: 0, easing: 'linear', segment: 0, along: 0, dir: 1, waiting: 0, done: points.length < 2, pos: [...points[0]!] };
  let total = 0;
  for (const l of state.lengths) total += l;
  return { state, start, total, travelled: 0, facing, arrived: false, groundY: null, groundCol: NaN, groundRow: NaN };
}

/**
 * Stand a path's object where server time `t` (ms; null: no clock yet, at
 * its start) puts it, write its pose, and say which waypoints it reached and
 * whether it arrived on this step. `surface` reads the world's surface height
 * under a point (null: none known there).
 */
export function stepPath(p: NetPath, t: number | null, tune: Pick<NetMotionTuning, 'ground'>, surface: SurfaceRead, out: TransformState): NetPathStep {
  const s = p.state;
  const before = s.segment;
  const want = t === null || s.speed <= 0 ? 0 : Math.min(p.total, Math.max(0, ((t - p.start) / 1000) * s.speed));
  p.travelled = seekPath(s, p.travelled, want);
  const pos = s.pos;
  out.position[0] = pos[0];
  out.position[2] = pos[2];
  out.position[1] = tune.ground ? groundAt(p, pos, surface) : pos[1];
  if (p.facing !== null) yawRotation(p.facing, out.rotation);
  else if (s.lengths.length > 0) {
    const a = s.points[s.segment]!;
    const b = s.points[Math.min(s.segment + 1, s.points.length - 1)]!;
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    if (Math.hypot(dx, dz) > 1e-6) yawRotation(Math.atan2(dx, dz), out.rotation);
  }
  // The arrival time is the server's: the step whose time first reaches start + length / speed.
  const arrivedNow = !p.arrived && t !== null && (s.points.length < 2 ? t >= p.start : s.done && p.travelled >= p.total);
  if (s.segment === before && !arrivedNow) return STILL;
  const reached: number[] = [];
  const last = arrivedNow ? s.points.length - 1 : s.segment;
  // Reached points past the one it stood after (the end is the arrival, not a waypoint).
  for (let i = before + 1; i <= Math.min(last, s.points.length - 2); i++) reached.push(i);
  if (arrivedNow) p.arrived = true;
  return { reached: reached.length > 0 ? reached : NO_REACHED, arrived: arrivedNow };
}

/** The surface height under a point (metres), or null where none is known. */
export type SurfaceRead = (x: number, y: number, z: number) => number | null;
/** Where a moving object's ground was last read: the height and its half-metre column. */
export type GroundCache = Pick<NetPath, 'groundY' | 'groundCol' | 'groundRow'>;

/**
 * How far above and below a path point's height the ground under it is looked
 * for (metres): a server that knows no heights sends a flat path, and the
 * ground may stand well above or below it.
 */
export const NET_GROUND_REACH_M = 64;
/**
 * The spacing of the reads that look for it (metres): one read finds a surface
 * within two metres of its point (four cells up out of a body, four down
 * through open space), so reads four metres apart miss none.
 */
const GROUND_PROBE_STEP_M = 4;

/**
 * The surface height under a moving object's position: read again only in a
 * new column (half-metre cells), from its last height first (the ground a
 * walker follows changes little from one column to the next); else looked for
 * outward from the point's own height, nearest first.
 */
export function groundAt(g: GroundCache, pos: readonly number[], surface: SurfaceRead): number {
  const col = Math.floor(pos[0]! * 2);
  const row = Math.floor(pos[2]! * 2);
  if (g.groundY !== null && col === g.groundCol && row === g.groundRow) return g.groundY;
  let h = g.groundY !== null ? surface(pos[0]!, g.groundY + 0.25, pos[2]!) : null;
  const from = g.groundY ?? pos[1]!;
  for (let k = 0; h === null && k <= (2 * NET_GROUND_REACH_M) / GROUND_PROBE_STEP_M; k++) {
    const dy = (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * GROUND_PROBE_STEP_M;
    h = surface(pos[0]!, from + dy, pos[2]!);
  }
  if (h === null) return g.groundY ?? pos[1]!;
  g.groundY = h;
  g.groundCol = col;
  g.groundRow = row;
  return h;
}
