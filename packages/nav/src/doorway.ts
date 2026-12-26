/**
 * How somebody who walks by themselves behaves where there is no room for two:
 * at a door, between two crates.
 *
 * Whose turn it is `Passages` says. Who has it goes; of several who go the same
 * way the one who would be there first goes first, and the others make room for
 * them, so nobody gets stuck beside anybody. Who has it not lets those out who come,
 * beside their way and not right before the door; and who stands behind them is
 * as patient as they are.
 */
import type { Other } from './crowd';
import type { Feet } from './feet';
import type { Follow } from './follow';
import { NARROW, type Goer, type Narrow, type Passages } from './passages';
import { flat } from './plan';

/** m: what is too narrow is seen from so far off, and is behind them once they are so far through. */
const RANGE = 2.2;
const PAST = 0.6;
/** m: they look for it again after so far, or once they turn (cosine). */
const FURTHER = 0.5;
const TURNS = 0.9;
/** m: this near the middle of it they are in it. */
const WITHIN = 0.45;
/** m: who lets others out stands so far before it at least, and so far beside the middle of their way. */
const BEFORE = 1.1;
const LANE = 0.8;
/** m/s: slower than this nobody comes at anybody. */
const COMES = 0.3;
/** s: for so long they put up with waiting; then they go as well as they can. */
const POLITE = 10;
/** m: so near behind somebody one stands in line; and that many in one, for two who stand behind each other are none. */
const BEHIND = 0.5;
const LINE = 12;

/** Somebody else near them; `door`: how they behave at one, when they walk by themselves. */
export interface Neighbour extends Other {
  readonly door?: Doorway | undefined;
}

export class Doorway implements Goer {
  turn = 0;
  /** What is too narrow for two before them, or round them (null: nothing they know of). */
  narrow: Narrow | null = null;
  /** The same as everybody knows it who goes through that way with them (null: they do not go). */
  private at: Narrow | null = null;
  /** They let others through there first. */
  waits = false;
  /** How far back they stand in a line of those who wait (0: in none, 1: at the front). */
  line = 0;
  /** s: how long they have waited. */
  private polite = 0;
  /** Where they found nothing too narrow last, and the way they went. */
  private readonly free = { x: Infinity, z: 0, hx: 0, hz: 0 };

  /** Nothing they know of is before them. */
  reset(): void {
    this.narrow = this.at = null;
    this.waits = false;
    this.line = 0;
    this.polite = 0;
    this.free.x = Infinity;
  }

  /** They look round again, `dt` s after the last time, on the way along the unit vector (hx, hz). */
  look(dt: number, feet: Feet, follow: Follow, near: readonly Neighbour[], passages: Passages, hx: number, hz: number): void {
    const { x, z } = feet;
    if (this.narrow !== null && !this.stillThere(this.narrow, x, z)) this.narrow = null;
    if (this.narrow === null && feet.stands && this.further(x, z, hx, hz)) {
      this.narrow = follow.narrow(feet, RANGE, 2 * feet.radius + NARROW);
      Object.assign(this.free, { x: this.narrow === null ? x : Infinity, z, hx, hz });
    }
    this.waits = false;
    this.at = null;
    this.line = 0;
    const n = this.narrow;
    if (n === null) {
      this.polite = 0;
      for (const { door, x: ox, z: oz, radius } of near) {
        const line = door?.line ?? 0;
        if (line === 0 || line >= LINE || (this.line > 0 && line >= this.line)) continue;
        if ((ox - x) * hx + (oz - z) * hz > 0 && flat(ox - x, oz - z) < radius + feet.radius + BEHIND) this.line = line + 1;
      }
      return;
    }
    const far = flat(n.x - x, n.z - z);
    const within = far < WITHIN;
    // Who minds nobody comes through as they like: the player, an animal that is driven.
    const at = passages.goes(this, n, far, within);
    if (at !== null && (within || !near.some((o) => !o.minds && flat(o.x - n.x, o.z - n.z) < BEFORE && o.vx * n.dx + o.vz * n.dz < -COMES))) {
      this.at = at;
      this.polite = 0;
      return;
    }
    this.polite += dt;
    this.waits = this.polite < POLITE;
    this.line = this.waits ? 1 : 0;
  }

  /** Whether they are far enough on from where they found nothing, or go another way. */
  private further(x: number, z: number, hx: number, hz: number): boolean {
    const { free } = this;
    return !(flat(x - free.x, z - free.z) < FURTHER && hx * free.hx + hz * free.hz > TURNS);
  }

  private stillThere(n: Narrow, x: number, z: number): boolean {
    return flat(n.x - x, n.z - z) < RANGE + PAST && ahead(n, x, z) > -PAST;
  }

  /** Whether they go through before another one who goes the same way (1), or after them (−1); 0: they have nothing to do with each other there. */
  first({ door }: Neighbour): 1 | 0 | -1 {
    if (this.at === null || door?.at !== this.at) return 0;
    return this.turn < door.turn ? 1 : -1;
  }

  /** Where they go to let others out (into `out`: a unit vector; nothing where they may stay). */
  aside(x: number, z: number, out: { x: number; z: number }): void {
    const n = this.narrow!;
    const far = ahead(n, x, z);
    const by = right(n, x, z);
    const back = far < BEFORE ? 1 : 0;
    const side = Math.abs(by) < LANE ? (by < -0.05 ? -1 : 1) : 0;
    const long = Math.max(1, flat(back, side));
    out.x = (-n.dx * back - n.dz * side) / long;
    out.z = (-n.dz * back + n.dx * side) / long;
  }
}

/** m: how far a narrow place still is ahead of (x, z), along the way through it, and how far that is to the right of this way. */
const ahead = (n: Narrow, x: number, z: number): number => (n.x - x) * n.dx + (n.z - z) * n.dz;
const right = (n: Narrow, x: number, z: number): number => (n.x - x) * n.dz - (n.z - z) * n.dx;
