/**
 * What a character can hold from where it is: where its body hangs from an
 * edge or on a wall and whether it has room there, whether what it holds is
 * still there, and the next hold round a corner, above or to its side.
 */
import { rightOf, type Allows, type ClimbProbe, type Ledge, type WallHold } from './climb-probe';
import { isFree, roundCorner, type ParkourBody } from './parkour-routes';

import type { GroundDir } from './climb-marks';
import type { PhysicsVec3 } from './ports';
import type { Character3DQueries } from './types-simulation';

/** How much farther out than straight under its hands its body may hang (m), where the wall under the edge comes forward, and the steps it is tried in. */
const HANG_OUT_M = 0.5;
const HANG_OUT_STEP_M = 0.1;
/** How far the edge it holds may be up or down from one step to the next (m): a sloping edge, an uneven one. */
const FOLLOW_BAND_M = 0.15;
/** How far to its side the leading hand is (m): the hold has to reach that far for it to move on. */
const HAND_AHEAD_M = 0.25;
/** The next side of a corner is met with this much of it under the hands (m), and an edge there may be this much higher or lower. */
const AFTER_CORNER_M = 0.28;
const CORNER_BAND_M = 0.25;
/** How far inside a side's face the next side round its corner is looked for (m): a square corner first, then a rounded one. */
const CORNER_INSETS_M = [0.06, 0.2] as const;
/** The least a next side turns away from the first (the part of its way out along the way taken). */
const CORNER_TURN_MIN = 0.3;
/** The nearest hold a leap goes to (m), how high or low beside it one may be, and how far apart they are looked for. */
const LEAP_MIN_M = 0.3;
const LEAP_BAND_M = 0.6;
const LEAP_STEP_M = 0.15;

/** A hold round a corner and the way there. */
export interface Round<T> {
  readonly to: T;
  readonly route: readonly PhysicsVec3[];
  /** An inner corner: it only turns to the wall across its way. */
  readonly inner: boolean;
}

/** What comes next along a hold: it goes `on`, it is at its `end` (or something it cannot hold is in the way), or it goes round a corner. */
export type Along<T> = 'on' | 'end' | Round<T>;

export class ParkourHolds {
  constructor(
    readonly probe: ClimbProbe,
    readonly queries: Character3DQueries,
    readonly body: ParkourBody,
    private readonly ledgeAllowed: Allows,
    private readonly wallAllowed: Allows,
  ) {}

  /** Over the ground, where the capsule's centre is with the origin at `o`. */
  centre(o: PhysicsVec3): { x: number; z: number } {
    return { x: o.x + this.body.offset.x, z: o.z + this.body.offset.z };
  }

  /** The origin of a body that holds an edge, `by` metres farther out than straight under it. */
  under(e: Ledge, by = 0): PhysicsVec3 {
    const b = this.body;
    return { x: e.at.x + e.out.x * (b.gap + by) - b.offset.x, y: e.at.y - b.handsAbove, z: e.at.z + e.out.z * (b.gap + by) - b.offset.z };
  }

  /** Where a body hangs from an edge with nothing in its way, or null. */
  hang(e: Ledge): PhysicsVec3 | null {
    for (let by = 0; by <= HANG_OUT_M + 1e-6; by += HANG_OUT_STEP_M) {
      const o = this.under(e, by);
      if (this.free(o)) return o;
    }
    return null;
  }

  free(o: PhysicsVec3): boolean {
    const room = this.queries.clearance(o, this.body.id);
    return room !== null && (room.ok || room.reason !== 'blocked');
  }

  /** The edge nearest in height to `y` in a column that faces `dir`, at most `band` off, or null. */
  ledgeAt(c: { readonly x: number; readonly z: number }, dir: GroundDir, y: number, band: number): Ledge | null {
    let best: Ledge | null = null;
    for (const e of this.probe.ledges({ ...c, dir, top: y + band, bottom: y - band, reach: this.body.gap + HANG_OUT_M }, this.ledgeAllowed)) {
      if (best === null || Math.abs(e.at.y - y) < Math.abs(best.at.y - y)) best = e;
    }
    return best;
  }

  /** The edge it holds as it is before a body at `c` now, or null: it is gone, or ends there. */
  still(c: { readonly x: number; readonly z: number }, e: Ledge): Ledge | null {
    return this.ledgeAt(c, { x: -e.out.x, z: -e.out.z }, e.at.y, FOLLOW_BAND_M);
  }

  /** A side to climb before a body, at a height of the world. */
  wallAt(c: { readonly x: number; readonly z: number }, dir: GroundDir, y: number): WallHold | null {
    return this.probe.wall({ x: c.x, y, z: c.z }, dir, this.body.gap + HANG_OUT_M, this.wallAllowed);
  }

  /** The origin of a body at height `y` that holds a side. */
  beside(w: WallHold, y: number): PhysicsVec3 {
    const b = this.body;
    return { x: w.at.x + w.out.x * b.gap - b.offset.x, y, z: w.at.z + w.out.z * b.gap - b.offset.z };
  }

  /** What comes next along an edge on the side `s` (1: right). */
  ledgeAlong(o: PhysicsVec3, e: Ledge, s: 1 | -1): Along<Ledge> {
    return this.round(o, e, s, (c, dir) => this.ledgeAt(c, dir, e.at.y, CORNER_BAND_M), (to) => this.hang(to));
  }

  /** What comes next along a wall on the side `s`. */
  wallAlong(o: PhysicsVec3, w: WallHold, s: 1 | -1): Along<WallHold> {
    return this.round(o, w, s, (c, dir) => this.wallAt(c, dir, w.at.y), (to) => {
      const at = this.beside(to, o.y);
      return this.free(at) ? at : null;
    });
  }

  /**
   * What comes next along what it holds. A wall across its way is an inner
   * corner: it turns to it where it is. Where its hold ends, the side round
   * the end is looked for from beyond it.
   */
  private round<T extends Ledge | WallHold>(o: PhysicsVec3, from: Ledge | WallHold, s: 1 | -1, find: (c: { x: number; z: number }, dir: GroundDir) => T | null, place: (to: T) => PhysicsVec3 | null): Along<T> {
    const b = this.body;
    const right = rightOf(from.out);
    const way = { x: right.x * s, z: right.z * s };
    const c = this.centre(o);
    const y = from.at.y - 0.05;
    const any: Allows = () => true;
    const across = this.probe.wall({ x: c.x, y, z: c.z }, way, b.gap + 0.05, any);
    if (across !== null) {
      const to = find(c, { x: -across.out.x, z: -across.out.z });
      const at = to === null ? null : place(to);
      return to === null || at === null ? 'end' : { to, route: [o, at], inner: true };
    }
    if (this.reaches(c, from, way)) return 'on';
    const beyond = HAND_AHEAD_M + b.gap + HAND_AHEAD_M;
    for (const inset of CORNER_INSETS_M) {
      const eye = { x: from.at.x + way.x * beyond - from.out.x * inset, y, z: from.at.z + way.z * beyond - from.out.z * inset };
      const next = this.probe.wall(eye, { x: -way.x, z: -way.z }, beyond + 0.1, any);
      const turn = next === null ? 0 : next.out.x * way.x + next.out.z * way.z;
      if (next === null || turn < CORNER_TURN_MIN) continue;
      // Where the two faces meet.
      const t = ((next.at.x - from.at.x) * next.out.x + (next.at.z - from.at.z) * next.out.z) / turn;
      const corner = { x: from.at.x + way.x * t, z: from.at.z + way.z * t };
      const onRight = rightOf(next.out);
      const to = find(
        { x: corner.x + onRight.x * s * AFTER_CORNER_M + next.out.x * b.gap, z: corner.z + onRight.z * s * AFTER_CORNER_M + next.out.z * b.gap },
        { x: -next.out.x, z: -next.out.z },
      );
      const at = to === null ? null : place(to);
      const route = to === null || at === null ? null : roundCorner(b, o, corner, from.out, to.out, at);
      if (to !== null && route !== null && isFree(this.queries, b.id, route)) return { to, route, inner: false };
    }
    return 'end';
  }

  /** Whether what it holds goes on under its leading hand. */
  private reaches(c: { readonly x: number; readonly z: number }, from: Ledge | WallHold, way: GroundDir): boolean {
    const ahead = { x: c.x + way.x * HAND_AHEAD_M, z: c.z + way.z * HAND_AHEAD_M };
    return 'along' in from ? this.still(ahead, from) !== null : this.wallAt(ahead, { x: -from.out.x, z: -from.out.z }, from.at.y) !== null;
  }

  /** The edges over the one it holds that a leap of `far` metres reaches, nearest first. */
  above(o: PhysicsVec3, e: Ledge | WallHold, far: number): Ledge[] {
    const dir = { x: -e.out.x, z: -e.out.z };
    const from = o.y + this.body.handsAbove;
    return this.probe.ledges({ ...this.centre(o), dir, top: from + far, bottom: from + LEAP_MIN_M, reach: this.body.gap + HANG_OUT_M }, this.ledgeAllowed).reverse();
  }

  /** The nearest edge beyond a gap on the side `s` that a leap of `far` metres reaches, or null. */
  across(o: PhysicsVec3, e: Ledge | WallHold, s: 1 | -1, far: number): Ledge | null {
    const dir = { x: -e.out.x, z: -e.out.z };
    const right = rightOf(e.out);
    const c = this.centre(o);
    const at = (d: number): Ledge | null => this.ledgeAt({ x: c.x + right.x * s * d, z: c.z + right.z * s * d }, dir, o.y + this.body.handsAbove, LEAP_BAND_M);
    let gap = !('along' in e);
    for (let d = LEAP_MIN_M; d <= far + 1e-6; d += LEAP_STEP_M) {
      const to = at(d);
      if (to === null) gap = true;
      // With its hands on it, not on its end, where it is long enough.
      else if (gap) return at(d + HAND_AHEAD_M) ?? to;
    }
    return null;
  }
}
