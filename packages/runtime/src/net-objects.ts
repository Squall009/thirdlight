/**
 * Networked objects — `ctx.net.objects`.
 *
 * An object with a `netObject` component has a network id inside a space; the
 * engine keeps one table (space, network id → object) of those objects and of
 * no other: an object without the component costs nothing here, not even an
 * entry. Two loaded objects with one id in a space: the second is refused
 * (said in the play log, kept out of the table).
 *
 * An object that also has `netTransform` is moved by the engine in the
 * transform phase, from what the game's script feeds it in batches of typed
 * arrays: snapshots (`snapshots`) or paths (`paths`), timed on the server's
 * clock of the space's endpoint (`ctx.net.serverTime(space)`; a space that is
 * no endpoint, or before the endpoint's first clock sample, has no clock: its
 * objects stand at their newest snapshot or a path's start). Its transform is
 * written directly, not through a script's transform intents, so it takes no
 * owned-transform slot. The newest batch of either kind replaces the other.
 *
 * The engine's waypoint and arrival events of a step are read in the next
 * one (`events`), as the primitives' events are.
 *
 * No I/O, no three.js.
 */
import type { EntityV3 } from '@thirdlight/project-model';
import { NET_TRANSFORM_DEFAULTS, NET_TRANSFORM_LIMITS } from '@thirdlight/project-model';

import type { NetAnimatorFeed } from './animator-system';
import { groundAt, netPath, SnapshotBuffer, stepPath, yawRotation, type NetMotionTuning, type NetPath } from './net-motion';
import { NET_CORRECTION_EVENT_M, NetPrediction, type NetCorrection, type NetPredictMove } from './net-predict';
import type { NetSpawnBatch, NetSpawns } from './net-spawns';
import { PATH_POINTS_PER_ADVANCE } from './path-follower';
import type { TransformState } from './types';

/** Objects one batch may carry (a crowd's worth; the next batch carries more). */
export const NET_OBJECT_BATCH_MAX = 4096;
/** Points one path may have (the follower crosses them all in one advance). */
export const NET_PATH_MAX_POINTS = PATH_POINTS_PER_ADVANCE;
/** Ground speed (m/s) above which a networked object's animator is told it moves (a drift of a centimetre a second is standing). */
export const NET_MOVING_SPEED = 0.05;

/**
 * Snapshots for `ctx.net.objects.snapshots`, as typed arrays (any array of numbers is taken): `n` objects.
 *
 * - `ids` — n network ids (e.g. a `Uint32Array`);
 * - `times` — n server times (ms on the server's clock; a `Float64Array`);
 * - `positions` — 3n numbers, x, y, z per object (metres; a `Float32Array` or `Float64Array`; with the transform's
 *   `ground`, y only seeds where the surface is looked for);
 * - `rotations` — optional, 4n numbers, a quaternion x, y, z, w per object;
 * - `yaws` — optional instead of `rotations`, n yaws (radians about +Y, 0 facing +Z).
 *
 * Without either, the object keeps its rotation.
 */
export interface NetSnapshotBatch {
  readonly ids: ArrayLike<number>;
  readonly times: ArrayLike<number>;
  readonly positions: ArrayLike<number>;
  readonly rotations?: ArrayLike<number>;
  readonly yaws?: ArrayLike<number>;
}

/**
 * Paths for `ctx.net.objects.paths`, as typed arrays (any array of numbers is taken): `n` objects.
 *
 * - `ids` — n network ids;
 * - `starts` — n server times (ms) at which each leaves its first point;
 * - `speeds` — n speeds (m/s);
 * - `counts` — n point counts (1–64 each);
 * - `points` — 3 × (the counts' sum) numbers, x, y, z per point, each path's points in turn (world metres; with the
 *   transform's `ground`, y only seeds where the surface is looked for);
 * - `facings` — optional, n yaws (radians about +Y, 0 facing +Z); NaN (or absent): it faces along its travel.
 */
export interface NetPathBatch {
  readonly ids: ArrayLike<number>;
  readonly starts: ArrayLike<number>;
  readonly speeds: ArrayLike<number>;
  readonly counts: ArrayLike<number>;
  readonly points: ArrayLike<number>;
  readonly facings?: ArrayLike<number>;
}

/**
 * A waypoint reached or a path's end arrived at, in the step the server's time reached it; or a predicted object
 * corrected by its server.
 */
export interface NetObjectEvent {
  readonly space: string;
  readonly netId: number;
  /** The object. */
  readonly entity: string;
  /**
   * 'waypoint': it reached the path's point `index`; 'arrived': it reached the path's last point; 'corrected': its
   * server put a predicted object elsewhere (`error` metres; `snapped`: at once, past its correction distance).
   */
  readonly kind: 'waypoint' | 'arrived' | 'corrected';
  /** The point's index in the path (the last one's for an arrival; -1 for a correction). */
  readonly index: number;
  /** A correction's distance (m). */
  readonly error?: number;
  /** A correction put it there at once. */
  readonly snapped?: boolean;
}

/** `ctx.net.objects` — the objects with a network identity, and what moves the ones with a networked transform. */
export interface BehaviorNetObjects {
  /**
   * The object with this network id in the space, or null.
   * @graphNode skip networked objects are fed from code
   */
  find(space: string, netId: number): string | null;
  /**
   * Feed snapshots (see `NetSnapshotBatch`) to the space's objects with a networked transform; each is drawn its
   * delay behind the server's clock. Returns how many were taken (an unknown id, an object without a networked
   * transform or numbers that are not finite are skipped; said in the play log).
   * @graphNode skip networked objects are fed from code
   */
  snapshots(space: string, batch: NetSnapshotBatch): number;
  /**
   * Give the space's objects paths (see `NetPathBatch`): each follows its points at its speed from its start time
   * on the server's clock, standing on the ground with its transform's `ground`. Returns how many were taken.
   * @graphNode skip networked objects are fed from code
   */
  paths(space: string, batch: NetPathBatch): number;
  /**
   * Move the object the local player drives (a networked transform with `predict`) at once, before its server
   * answers (see `NetPredictMove`): a velocity, or points to walk through at a speed. What its server says later
   * (`snapshots`, `paths`) corrects it. Returns false (said in the play log) for an unknown id, an object that does
   * not predict, or a bad move.
   * @graphNode skip networked objects are fed from code
   */
  predict(space: string, netId: number, move: NetPredictMove): boolean;
  /**
   * Queue copies of a networked prefab (see `NetSpawnBatch`): each comes in with its network id in the space, at its
   * start position and facing, with its own property values, as the step's spawn budget allows (a crowd takes a few
   * steps; `find` names each once it is in). Returns how many were queued (a taken id, a bad entry: skipped, said in
   * the play log).
   * @graphNode skip networked objects are fed from code
   */
  spawn(space: string, batch: NetSpawnBatch): number;
  /**
   * The copies with these network ids leave (at the next step boundary; `find` no longer names them now): a copy
   * without a script waits in its prefab's pool for a later spawn, one with a script is destroyed. No ids: every copy
   * of the space, its pools and its queue go (a map change). Returns how many copies (queued ones included).
   * @graphNode skip networked objects are fed from code
   */
  despawn(space: string, netIds?: ArrayLike<number>): number;
  /**
   * The waypoints reached, arrivals and corrections of the engine's last move (the step before), of one space or of
   * all.
   * @graphNode skip networked objects are fed from code
   */
  events(space?: string): readonly NetObjectEvent[];
}

/** What the objects reach of the runtime. */
export interface NetObjectsHost {
  /** An object's transform this step (written in place). */
  transform(id: string): TransformState | undefined;
  /** The world's surface height under a point (metres), or null where none is known. */
  surfaceHeight(x: number, y: number, z: number): number | null;
  /** The server time of a space's endpoint (ms), or null: no clock. */
  serverTime(space: string): number | null;
  /** The round trip of a space's endpoint (ms), or null: none measured. */
  rtt(space: string): number | null;
  /** Fixed steps a second. */
  readonly hz: number;
  log(message: string): void;
  problem(code: string, message: string): void;
}

interface Motion {
  readonly tune: NetMotionTuning;
  snaps: SnapshotBuffer | null;
  path: NetPath | null;
  /** With `predict`: the local player's moves and their corrections. */
  readonly pred: NetPrediction | null;
  /** What its animators are told (speed this step, moving). */
  readonly feed: { readonly speedParam: string; readonly movingParam: string; speed: number; moving: boolean };
}

interface Row {
  readonly id: string;
  readonly space: string;
  readonly netId: number;
  /** With a networked transform: how it moves (null: it has none). */
  readonly motion: Motion | null;
}

const NO_EVENTS: readonly NetObjectEvent[] = Object.freeze([]);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clampTo = (v: unknown, lim: { min: number; max: number }, d: number): number => (finite(v) ? Math.min(lim.max, Math.max(lim.min, v)) : d);

function tuningOf(c: Readonly<Record<string, unknown>>): NetMotionTuning {
  const D = NET_TRANSFORM_DEFAULTS;
  const L = NET_TRANSFORM_LIMITS;
  return Object.freeze({
    delayMs: clampTo(c['delay'], L.delay, D.delay) * 1000,
    extrapolateMs: clampTo(c['extrapolate'], L.extrapolate, D.extrapolate) * 1000,
    snap: clampTo(c['snap'], L.snap, D.snap),
    ground: typeof c['ground'] === 'boolean' ? c['ground'] : D.ground,
    speedParam: typeof c['speedParam'] === 'string' ? c['speedParam'] : D.speedParam,
    movingParam: typeof c['movingParam'] === 'string' ? c['movingParam'] : D.movingParam,
    predict: c['predict'] === true,
    correctDistance: clampTo(c['correctDistance'], L.correctDistance, D.correctDistance),
    correctTimeMs: clampTo(c['correctTime'], L.correctTime, D.correctTime) * 1000,
  });
}

/** The networked objects as tools read them (diagnostics' `netObjects`, the stats overlay). */
export interface NetObjectsSummary {
  /** Objects in the table (every space). */
  readonly count: number;
  /** Of them, those with a networked transform. */
  readonly moving: number;
  /** Corrections of predicted objects over the last whole second of game time (each one a `corrected` event). */
  readonly correctionsPerSecond: number;
  /** Copies a server asked for that wait for the spawn budget, and copies waiting in pools. */
  readonly spawnQueued: number;
  readonly pooled: number;
}

/** The runtime's table of networked objects and their motion. */
export class NetObjects {
  readonly api: BehaviorNetObjects;
  /** space → network id → row. */
  private readonly table = new Map<string, Map<number, Row>>();
  /** object → row (only objects in the table). */
  private readonly rows = new Map<string, Row>();
  /** Rows with a networked transform, in arrival order. */
  private readonly moving = new Map<string, Row>();
  /** The animator feeds of rows whose transform names a parameter. */
  private readonly feedOf = new Map<string, NetAnimatorFeed>();
  private readonly serverPose: TransformState = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  private eventsNow: NetObjectEvent[] = [];
  private eventsPrev: readonly NetObjectEvent[] = NO_EVENTS;
  private wasHidden = false;
  /** Corrections this second of game time so far, the last whole second's, and the steps into this second. */
  private correctionsNow = 0;
  private correctionsLast = 0;
  private stepOfSecond = 0;
  /** The queue and pools of the copies a server asks for (bound by the entity set, which adds them). */
  private spawner: NetSpawns | null = null;

  constructor(private readonly host: NetObjectsHost) {
    this.api = Object.freeze({
      find: (space: string, netId: number): string | null => this.table.get(space)?.get(netId)?.id ?? null,
      snapshots: (space: string, batch: NetSnapshotBatch): number => this.feedSnapshots(space, batch),
      paths: (space: string, batch: NetPathBatch): number => this.feedPaths(space, batch),
      predict: (space: string, netId: number, move: NetPredictMove): boolean => this.predict(space, netId, move),
      spawn: (space: string, batch: NetSpawnBatch): number => this.spawner?.spawn(space, batch, NET_OBJECT_BATCH_MAX) ?? 0,
      despawn: (space: string, netIds?: ArrayLike<number>): number => this.spawner?.despawn(space, netIds) ?? 0,
      events: (space?: string): readonly NetObjectEvent[] => (space === undefined ? this.eventsPrev : this.eventsPrev.filter((e) => e.space === space)),
    });
  }

  /** The animator feeds of the networked objects (their speed and moving this step). */
  feeds(): ReadonlyMap<string, NetAnimatorFeed> {
    return this.feedOf;
  }

  /** Whether an object's server says where it is (it has a networked transform). */
  follows(id: string): boolean {
    return this.rows.get(id)?.motion != null;
  }

  /** The queue and pools of spawned copies (the entity set's). */
  bindSpawner(spawner: NetSpawns): void {
    this.spawner = spawner;
  }

  /** Rows in the table, objects with motion state (only objects with the components have either), copies queued and pooled. */
  counts(): { readonly rows: number; readonly moving: number; readonly queued: number; readonly pooled: number } {
    const s = this.spawner?.counts();
    return { rows: this.rows.size, moving: this.moving.size, queued: s?.queued ?? 0, pooled: s?.pooled ?? 0 };
  }

  /** The table's counts and the corrections a second, for tools. */
  summary(): NetObjectsSummary {
    const c = this.counts();
    return { count: c.rows, moving: c.moving, correctionsPerSecond: this.correctionsLast, spawnQueued: c.queued, pooled: c.pooled };
  }

  /** Objects that came in (a loaded scene, a spawned copy): those with `netObject` take their place in the table. */
  add(entities: readonly EntityV3[]): void {
    for (const e of entities) {
      const no = (e.components as unknown as Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>)['netObject'];
      if (no === undefined) continue;
      const space = no['space'];
      const netId = no['netId'];
      if (typeof space !== 'string' || !Number.isInteger(netId)) continue;
      this.addAs(e, space, netId as number);
    }
  }

  /** An object takes its row under this space and id (a pooled copy comes back under a new one); a taken id is refused. */
  addAs(e: EntityV3, space: string, netId: number): void {
    const c = e.components as unknown as Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;
    let ids = this.table.get(space);
    const taken = ids?.get(netId);
    if (taken !== undefined) {
      this.host.problem('net_id_taken', `object "${e.id}": network id ${String(netId)} in space "${space}" is already "${taken.id}"'s; it is not a networked object while that one is loaded`);
      return;
    }
    const nt = c['netTransform'];
    let motion: Motion | null = null;
    if (nt !== undefined) {
      const tune = tuningOf(nt);
      motion = { tune, snaps: null, path: null, pred: tune.predict ? new NetPrediction() : null, feed: { speedParam: tune.speedParam, movingParam: tune.movingParam, speed: 0, moving: false } };
    }
    const row: Row = { id: e.id, space, netId, motion };
    if (ids === undefined) this.table.set(space, (ids = new Map()));
    ids.set(row.netId, row);
    this.rows.set(e.id, row);
    if (motion !== null) {
      this.moving.set(e.id, row);
      if (motion.feed.speedParam !== '' || motion.feed.movingParam !== '') this.feedOf.set(e.id, motion.feed);
    }
  }

  /** Objects that left. */
  remove(ids: ReadonlySet<string>): void {
    if (this.rows.size === 0) return;
    for (const id of ids) {
      const row = this.rows.get(id);
      if (row === undefined) continue;
      this.rows.delete(id);
      this.moving.delete(id);
      this.feedOf.delete(id);
      const space = this.table.get(row.space);
      space?.delete(row.netId);
      if (space?.size === 0) this.table.delete(row.space);
    }
  }

  /** A new run: the objects stand where they are with nothing to follow. */
  resetRun(): void {
    this.spawner?.reset();
    for (const r of this.moving.values()) {
      const m = r.motion!;
      m.snaps = null;
      m.path = null;
      m.pred?.reset();
      m.feed.speed = 0;
      m.feed.moving = false;
    }
    this.eventsNow = [];
    this.eventsPrev = NO_EVENTS;
  }

  /**
   * The transform phase: each object with a networked transform stands where its snapshots or path put it at the
   * server's time now. `hidden`: the page is hidden this step (on its return, snapshot objects hold at their newest).
   */
  move(hidden: boolean): void {
    const shown = this.wasHidden && !hidden;
    this.wasHidden = hidden;
    if (++this.stepOfSecond >= this.host.hz) {
      this.stepOfSecond = 0;
      this.correctionsLast = this.correctionsNow;
      this.correctionsNow = 0;
    }
    if (this.moving.size === 0) return;
    this.eventsNow = [];
    const times = new Map<string, number | null>();
    const timeOf = (space: string): number | null => {
      let t = times.get(space);
      if (t === undefined) times.set(space, (t = this.host.serverTime(space)));
      return t;
    };
    const hz = this.host.hz;
    for (const row of this.moving.values()) {
      const m = row.motion!;
      const out = this.host.transform(row.id);
      if (out === undefined) continue;
      const x0 = out.position[0];
      const z0 = out.position[2];
      const along0 = m.path?.travelled ?? 0;
      if (m.pred !== null) this.movePredicted(row, m, timeOf(row.space), out);
      else if (m.snaps !== null) {
        if (shown) m.snaps.hold();
        const t = timeOf(row.space);
        m.snaps.pose(t === null ? null : t - m.tune.delayMs, m.tune, out);
        if (m.tune.ground && m.snaps.count > 0) out.position[1] = groundAt(m.snaps, out.position, this.host.surfaceHeight);
      } else if (m.path !== null) this.stepServerPath(row, m.path, timeOf(row.space), m.tune, out);
      // Ground speed: along a server's path its own (corners are not cut); else as drawn, a jump read as standing.
      const moved = Math.hypot(out.position[0] - x0, out.position[2] - z0);
      const speed = m.path !== null && m.pred === null ? (m.path.travelled - along0) * hz : moved > m.tune.snap ? 0 : moved * hz;
      m.feed.speed = speed;
      m.feed.moving = speed > NET_MOVING_SPEED;
    }
    // Read by the next step's scripts.
    this.eventsPrev = this.eventsNow.length === 0 ? NO_EVENTS : Object.freeze(this.eventsNow);
  }

  /** One step of a server path: the pose, and the waypoints and arrival it reached. */
  private stepServerPath(row: Row, path: NetPath, t: number | null, tune: NetMotionTuning, out: TransformState): void {
    const step = stepPath(path, t, tune, this.host.surfaceHeight, out);
    for (const index of step.reached) this.eventsNow.push(Object.freeze({ space: row.space, netId: row.netId, entity: row.id, kind: 'waypoint' as const, index }));
    if (step.arrived) this.eventsNow.push(Object.freeze({ space: row.space, netId: row.netId, entity: row.id, kind: 'arrived' as const, index: path.state.points.length - 1 }));
  }

  /** One step of a predicted object: its prediction, what its server said, drawn with the correction's offset. */
  private movePredicted(row: Row, m: Motion, t: number | null, out: TransformState): void {
    // The predicted object stands at the server time the server applies a move given now: its clock plus half the
    // round trip, at the end of this step (the step's move is done by then). Its positions are kept at that time, and
    // a server path is read at it.
    const dt = 1 / this.host.hz;
    const stamp = t === null ? null : t + (this.host.rtt(row.space) ?? 0) / 2 + dt * 1000;
    let server: TransformState | null = null;
    if (m.path !== null && m.pred!.followsServer) {
      server = this.serverPose;
      for (let i = 0; i < 3; i++) server.position[i] = out.position[i]!;
      for (let i = 0; i < 4; i++) server.rotation[i] = out.rotation[i]!;
      this.stepServerPath(row, m.path, stamp, m.tune, server);
    }
    const fix: NetCorrection | null = m.pred!.step(dt, stamp, m.tune, this.host.surfaceHeight, server, out);
    if (fix !== null && fix.error >= NET_CORRECTION_EVENT_M) this.correctionsNow += 1;
    if (fix !== null && fix.error >= NET_CORRECTION_EVENT_M) this.eventsNow.push(Object.freeze({ space: row.space, netId: row.netId, entity: row.id, kind: 'corrected' as const, index: -1, error: fix.error, snapped: fix.snapped }));
  }

  private predict(space: string, netId: number, move: NetPredictMove): boolean {
    const row = typeof space === 'string' && Number.isInteger(netId) ? this.table.get(space)?.get(netId) : undefined;
    const pred = row?.motion?.pred ?? null;
    if (pred === null) {
      this.host.log(`ctx.net.objects.predict("${String(space).slice(0, 40)}", ${String(netId)}): no loaded object with a predicting networked transform (netTransform.predict) has that id`);
      return false;
    }
    if (!pred.issue(move)) {
      this.host.log('ctx.net.objects.predict: a move is { velocity: [x, y, z] } or { points: [x, y, z, …] (1–64 points), speed }, with facing? (a yaw)');
      return false;
    }
    // The prediction leads from now; a server path it followed is left.
    row!.motion!.path = null;
    return true;
  }

  /** The row a batch entry names, or null (said in the play log once a batch). */
  private target(space: string, netId: unknown, what: string, said: { done: boolean }): Row | null {
    const row = Number.isInteger(netId) ? this.table.get(space)?.get(netId as number) : undefined;
    if (row !== undefined && row.motion !== null) return row;
    if (!said.done) {
      said.done = true;
      this.host.log(`ctx.net.objects.${what}("${space.slice(0, 40)}"): network id ${String(netId)} is no loaded object with a networked transform in that space (skipped)`);
    }
    return null;
  }

  private batchSize(space: unknown, ids: unknown, what: string): number {
    if (typeof space !== 'string' || ids === null || typeof ids !== 'object' || !Number.isInteger((ids as ArrayLike<number>).length)) {
      this.host.log(`ctx.net.objects.${what}: takes a space and a batch whose ids are an array of numbers`);
      return -1;
    }
    const n = (ids as ArrayLike<number>).length;
    if (n > NET_OBJECT_BATCH_MAX) {
      this.host.log(`ctx.net.objects.${what}: a batch carries at most ${NET_OBJECT_BATCH_MAX} objects (${n} given)`);
      return -1;
    }
    return n;
  }

  private feedSnapshots(space: string, b: NetSnapshotBatch): number {
    const n = this.batchSize(space, b?.ids, 'snapshots');
    if (n < 0) return 0;
    const short = (a: ArrayLike<number> | undefined, per: number): boolean => a === undefined || a === null || a.length < n * per;
    if (short(b.times, 1) || short(b.positions, 3) || (b.rotations !== undefined && short(b.rotations, 4)) || (b.yaws !== undefined && short(b.yaws, 1))) {
      this.host.log('ctx.net.objects.snapshots: a batch of n is { ids (n), times (n), positions (3n), rotations? (4n) or yaws? (n) }');
      return 0;
    }
    const said = { done: false };
    const q = [0, 0, 0, 1];
    let taken = 0;
    for (let i = 0; i < n; i++) {
      const row = this.target(space, b.ids[i], 'snapshots', said);
      if (row === null) continue;
      const t = b.times[i]!;
      const x = b.positions[3 * i]!;
      const y = b.positions[3 * i + 1]!;
      const z = b.positions[3 * i + 2]!;
      if (!finite(t) || !finite(x) || !finite(y) || !finite(z)) continue;
      let rot: ArrayLike<number> | null = null;
      let qi = 0;
      if (b.rotations !== undefined) {
        rot = b.rotations;
        qi = 4 * i;
        if (![0, 1, 2, 3].every((k) => finite(rot![qi + k])) || Math.hypot(rot[qi]!, rot[qi + 1]!, rot[qi + 2]!, rot[qi + 3]!) < 1e-6) continue;
      } else if (b.yaws !== undefined) {
        if (!finite(b.yaws[i])) continue;
        yawRotation(b.yaws[i]!, q);
        rot = q;
      }
      const m = row.motion!;
      m.path = null;
      if (m.pred !== null) m.pred.authoritySnapshot(t, x, y, z);
      else (m.snaps ??= new SnapshotBuffer()).add(t, x, y, z, rot, qi);
      taken += 1;
    }
    return taken;
  }

  private feedPaths(space: string, b: NetPathBatch): number {
    const n = this.batchSize(space, b?.ids, 'paths');
    if (n < 0) return 0;
    const short = (a: ArrayLike<number> | undefined): boolean => a === undefined || a === null || a.length < n;
    if (short(b.starts) || short(b.speeds) || short(b.counts) || b.points === undefined || b.points === null || (b.facings !== undefined && short(b.facings))) {
      this.host.log('ctx.net.objects.paths: a batch of n is { ids (n), starts (n), speeds (n), counts (n), points (3 × the counts\' sum), facings? (n) }');
      return 0;
    }
    let need = 0;
    for (let i = 0; i < n; i++) {
      const c = b.counts[i]!;
      if (!Number.isInteger(c) || c < 1 || c > NET_PATH_MAX_POINTS) {
        this.host.log(`ctx.net.objects.paths: each path has 1–${NET_PATH_MAX_POINTS} points (counts[${i}] is ${String(c)})`);
        return 0;
      }
      need += c * 3;
    }
    if (b.points.length < need) {
      this.host.log(`ctx.net.objects.paths: points holds ${b.points.length} numbers; the counts need ${need}`);
      return 0;
    }
    const said = { done: false };
    let taken = 0;
    let at = 0;
    for (let i = 0; i < n; i++) {
      const count = b.counts[i]!;
      const from = at;
      at += count * 3;
      const row = this.target(space, b.ids[i], 'paths', said);
      if (row === null) continue;
      const start = b.starts[i]!;
      const speed = b.speeds[i]!;
      if (!finite(start) || !finite(speed) || speed < 0) continue;
      const points: [number, number, number][] = [];
      for (let k = 0; k < count; k++) points.push([b.points[from + 3 * k]!, b.points[from + 3 * k + 1]!, b.points[from + 3 * k + 2]!]);
      if (!points.every((p) => finite(p[0]) && finite(p[1]) && finite(p[2]))) continue;
      const f = b.facings?.[i];
      const m = row.motion!;
      m.snaps = null;
      m.path = netPath(points, speed, start, finite(f) ? f : null);
      m.pred?.authorityPath();
      taken += 1;
    }
    return taken;
  }
}
