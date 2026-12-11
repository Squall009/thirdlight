/**
 * Prediction and correction of the networked object the local player drives
 * (`netTransform.predict`).
 *
 * The game gives a predicted move (`ctx.net.objects.predict`): a velocity
 * (keys held) or points to walk to at a speed (a click). The object moves by
 * it from the step it is given, without waiting for its server. Each step's
 * predicted position is kept with the server time the server will apply it at
 * (the server's clock now plus half the round trip), so what the server says
 * later is compared with where the prediction was at that time:
 *
 * - **A snapshot** (`snapshots`): the error is its position less the predicted
 *   one at its time. The prediction is moved by it (and the positions kept
 *   after that time, so the next snapshot is not counted twice); the drawn
 *   object is not: the difference is drawn as an offset that shrinks to nothing
 *   over `correctTime`. Past `correctDistance` the object is put there at once.
 * - **A path** (`paths`): the server's word on where it goes; the object
 *   follows it from then on (until the next predicted move), its difference
 *   from the prediction corrected as above.
 *
 * A path move walks its points with the one waypoint follower (movers,
 * patrols and networked paths use it); a correction starts it again from the
 * corrected position toward the points not yet reached.
 *
 * No I/O, no three.js.
 */
import { groundAt, netPath, yawRotation, type GroundCache, type NetMotionTuning, type NetPath, type SurfaceRead } from './net-motion';
import { advancePath } from './path-follower';
import type { TransformState } from './types';

type Vec3 = [number, number, number];

/** Predicted positions kept (with the server time of each): a second at 120 steps a second, a round trip of up to a second. */
export const NET_PREDICT_HISTORY = 128;
/** A correction smaller than this (metres) is applied without a correction event (a snapshot's rounding, not a disagreement). */
export const NET_CORRECTION_EVENT_M = 0.01;

/** A predicted move: a velocity, or points to walk through at a speed. */
export interface NetPredictMove {
  /** Metres a second, x y z (with the transform's `ground`, y is the surface's). `[0, 0, 0]` stops it. */
  readonly velocity?: ArrayLike<number>;
  /** Points to walk through from where it stands, x y z in turn (1–64 points). */
  readonly points?: ArrayLike<number>;
  /** The walk's speed (m/s), with `points`. */
  readonly speed?: number;
  /** A set yaw (radians about +Y, 0 facing +Z); absent: it faces its travel. */
  readonly facing?: number;
}

/** A correction applied: how far the server's word was from the prediction, and whether it was put there at once. */
export interface NetCorrection {
  readonly error: number;
  readonly snapped: boolean;
}

export class NetPrediction {
  /** The predicted position (without the drawn offset). */
  private readonly pos: Vec3 = [0, 0, 0];
  private started = false;
  private velocity: Vec3 | null = null;
  private walk: NetPath | null = null;
  /** A walk given before the first step (it starts where the object stands then). */
  private pendingWalk: { points: Vec3[]; speed: number } | null = null;
  private facing: number | null = null;
  /** The drawn offset and the milliseconds it has left to shrink. */
  private readonly offset: Vec3 = [0, 0, 0];
  private offsetLeft = 0;
  /** (server time, x, y, z) of each step's prediction, oldest first. */
  private readonly hist = new Float64Array(NET_PREDICT_HISTORY * 4);
  private n = 0;
  /** The newest snapshot not yet compared (time, x, y, z), or null. */
  private snap: [number, number, number, number] | null = null;
  /** A server path arrived and has not been compared yet. */
  private pathFresh = false;
  readonly ground: GroundCache = { groundY: null, groundCol: NaN, groundRow: NaN };

  /** A predicted move from where the object stands (its server's path, if it followed one, is left). Returns false for a bad move. */
  issue(move: NetPredictMove): boolean {
    if (move === null || typeof move !== 'object') return false;
    const f = move.facing;
    if (f !== undefined && !(typeof f === 'number' && Number.isFinite(f))) return false;
    if (move.velocity !== undefined) {
      const v = move.velocity;
      if (move.points !== undefined || v === null || v.length !== 3 || ![0, 1, 2].every((i) => Number.isFinite(v[i]))) return false;
      this.velocity = [v[0]!, v[1]!, v[2]!];
      this.walk = null;
      this.pendingWalk = null;
    } else {
      const p = move.points;
      const speed = move.speed;
      if (p === undefined || p === null || p.length < 3 || p.length % 3 !== 0 || p.length / 3 > 64 || typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0) return false;
      const pts: Vec3[] = [];
      for (let i = 0; i < p.length; i += 3) {
        if (![0, 1, 2].every((k) => Number.isFinite(p[i + k]))) return false;
        pts.push([p[i]!, p[i + 1]!, p[i + 2]!]);
      }
      this.pendingWalk = { points: pts, speed };
      this.walk = null;
      this.velocity = null;
    }
    this.facing = f ?? null;
    return true;
  }

  /** A snapshot from the server (the newest by time is kept for the next step). */
  authoritySnapshot(t: number, x: number, y: number, z: number): void {
    if (this.snap === null || t >= this.snap[0]) this.snap = [t, x, y, z];
  }

  /** A server path was given: compared with the prediction at the next step, then followed. */
  authorityPath(): void {
    this.pathFresh = true;
  }

  /** Whether a server path is read this step: one just given (to compare), or one followed (no move of its own). */
  get followsServer(): boolean {
    return this.pathFresh || (this.velocity === null && this.walk === null && this.pendingWalk === null);
  }

  /** A new run: no move, no history, nothing to correct. */
  reset(): void {
    this.started = false;
    this.velocity = null;
    this.walk = null;
    this.pendingWalk = null;
    this.snap = null;
    this.pathFresh = false;
    this.offsetLeft = 0;
    this.offset.fill(0);
    this.n = 0;
    this.ground.groundY = null;
  }

  /**
   * One step: advance the prediction `dt` seconds, compare what the server
   * said, keep the position at `stamp` (the server time it applies at; null:
   * no clock) and draw it with its offset. `server`: the pose the object's
   * server path puts it at now (null: none). Returns the step's correction,
   * or null.
   */
  step(dt: number, stamp: number | null, tune: NetMotionTuning, surface: SurfaceRead, server: TransformState | null, out: TransformState): NetCorrection | null {
    const p = this.pos;
    if (!this.started) {
      this.started = true;
      p[0] = out.position[0];
      p[1] = out.position[1];
      p[2] = out.position[2];
    }
    if (this.pendingWalk !== null) {
      this.walk = this.walkFrom(this.pendingWalk.points, this.pendingWalk.speed);
      this.pendingWalk = null;
    }
    let travel: number | null = null;
    if (this.velocity !== null) {
      const v = this.velocity;
      for (let i = 0; i < 3; i++) p[i] = p[i]! + v[i]! * dt;
      if (Math.hypot(v[0], v[2]) > 1e-9) travel = Math.atan2(v[0], v[2]);
    } else if (this.walk !== null) {
      const s = this.walk.state;
      const before = s.pos;
      advancePath(s, dt);
      if (Math.hypot(s.pos[0] - before[0], s.pos[2] - before[2]) > 1e-9) travel = Math.atan2(s.pos[0] - before[0], s.pos[2] - before[2]);
      p[0] = s.pos[0];
      p[1] = s.pos[1];
      p[2] = s.pos[2];
      if (s.done) this.walk = null;
    }
    if (tune.ground) p[1] = groundAt(this.ground, p, surface);
    let fix: NetCorrection | null = null;
    if (server !== null) {
      // The prediction moved this step as before; the server's path is compared with it, then followed.
      if (this.pathFresh) {
        this.velocity = null;
        this.walk = null;
        this.pendingWalk = null;
        fix = this.correct([server.position[0] - p[0], server.position[1] - p[1], server.position[2] - p[2]], null, tune);
      }
      this.pathFresh = false;
      p[0] = server.position[0];
      p[1] = server.position[1];
      p[2] = server.position[2];
    }
    const sn = this.snap;
    if (sn !== null) {
      this.snap = null;
      const at = this.at(sn[0]);
      if (at !== null) fix = this.correct([sn[1] - at[0], sn[2] - at[1], sn[3] - at[2]], sn[0], tune) ?? fix;
    }
    if (stamp !== null) this.keep(stamp);
    this.shrink(dt * 1000);
    for (let i = 0; i < 3; i++) out.position[i] = p[i]! + this.offset[i]!;
    if (server !== null) {
      for (let i = 0; i < 4; i++) out.rotation[i] = server.rotation[i]!;
    } else if (this.facing !== null) yawRotation(this.facing, out.rotation);
    else if (travel !== null) yawRotation(travel, out.rotation);
    return fix;
  }

  /**
   * Move the prediction by `e` (the server's position less the predicted
   * one); the drawn object keeps its place and the offset shrinks over the
   * correction time, or past the correction distance the object is put there
   * at once. `since`: the server time the error was measured at (the kept
   * positions after it move with the prediction).
   */
  private correct(e: Vec3, since: number | null, tune: NetMotionTuning): NetCorrection | null {
    if (tune.ground) e[1] = 0;
    const error = Math.hypot(e[0], e[1], e[2]);
    if (!(error > 1e-9)) return null;
    const p = this.pos;
    for (let i = 0; i < 3; i++) p[i] = p[i]! + e[i]!;
    const snapped = error > tune.correctDistance;
    if (snapped || tune.correctTimeMs <= 0) {
      this.offset.fill(0);
      this.offsetLeft = 0;
    } else {
      for (let i = 0; i < 3; i++) this.offset[i] = this.offset[i]! - e[i]!;
      this.offsetLeft = tune.correctTimeMs;
    }
    if (since !== null) {
      const h = this.hist;
      for (let k = 0; k < this.n; k++) if (h[k * 4]! >= since) for (let i = 1; i <= 3; i++) h[k * 4 + i] = h[k * 4 + i]! + e[i - 1]!;
    }
    // A walk carries on from the corrected position toward the points it has not reached.
    const w = this.walk;
    if (w !== null) this.walk = this.walkFrom(w.state.points.slice(w.state.segment + 1), w.state.speed);
    return { error, snapped };
  }

  /** A walk from the prediction's position through `points`. */
  private walkFrom(points: Vec3[], speed: number): NetPath | null {
    return points.length === 0 ? null : netPath([[this.pos[0], this.pos[1], this.pos[2]], ...points], speed, 0, null);
  }

  /** The predicted position at server time `t`, between the kept ones (the newest past them; none before them: too old to compare). */
  private at(t: number): Vec3 | null {
    const h = this.hist;
    const n = this.n;
    if (n === 0) return [this.pos[0], this.pos[1], this.pos[2]];
    if (t < h[0]!) return null;
    for (let k = 1; k < n; k++) {
      const t1 = h[k * 4]!;
      if (t1 < t) continue;
      const t0 = h[(k - 1) * 4]!;
      const u = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
      const a = (k - 1) * 4;
      const b = k * 4;
      return [h[a + 1]! + (h[b + 1]! - h[a + 1]!) * u, h[a + 2]! + (h[b + 2]! - h[a + 2]!) * u, h[a + 3]! + (h[b + 3]! - h[a + 3]!) * u];
    }
    const z = (n - 1) * 4;
    return [h[z + 1]!, h[z + 2]!, h[z + 3]!];
  }

  private keep(stamp: number): void {
    const h = this.hist;
    // A clock estimate that moved back drops the positions kept after it.
    while (this.n > 0 && h[(this.n - 1) * 4]! > stamp) this.n -= 1;
    if (this.n === NET_PREDICT_HISTORY) {
      h.copyWithin(0, 4, this.n * 4);
      this.n -= 1;
    }
    const o = this.n * 4;
    h[o] = stamp;
    h[o + 1] = this.pos[0];
    h[o + 2] = this.pos[1];
    h[o + 3] = this.pos[2];
    this.n += 1;
  }

  private shrink(ms: number): void {
    if (this.offsetLeft <= 0) return;
    const k = Math.max(0, this.offsetLeft - ms) / this.offsetLeft;
    for (let i = 0; i < 3; i++) this.offset[i] = this.offset[i]! * k;
    this.offsetLeft = Math.max(0, this.offsetLeft - ms);
  }
}
