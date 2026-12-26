/**
 * Somebody goes along a way: which of its corners they head for, where they
 * look to cut it a little, and how fast they may be there. They slow down for
 * a sharp corner and for the end, as somebody does who cannot stop at once.
 */
import type { Feet } from './feet';
import { NONE, type Place } from './floors';
import type { Narrow } from './passages';
import { between, flat } from './plan';
import type { Point } from './solids';

/** They head for what is this far on along the way: so many seconds of their pace, within these bounds (m). */
const AHEAD = 0.35;
const AHEAD_LEAST = 0.3;
const AHEAD_MOST = 1.2;
/** From this near a corner (m) the one after it is looked for: who was pushed aside may go straight there. */
const LOOKS = 6;
/** A corner may be cut or run wide by this much (m): the room a way keeps to walls. */
const WIDE = 0.25;
/** This near a corner (m) one is at it. */
const AT = 0.05;

/** Where to go on: a unit vector, how fast at most (m/s), and how far it still is along the way (m). */
export interface Heading {
  x: number;
  z: number;
  fast: number;
  left: number;
}

/** On the last of two corners nothing is left. */
const END: readonly number[] = [0, 0];

/**
 * m/s: how fast one gets round a corner without running wide, who gains
 * `gains` m/s a second to any side. `straight`: the cosine of how much the way
 * turns there. The arc that touches both of its sides and leaves the corner by
 * `WIDE` is run at the pace that keeps one on it.
 */
export function roundAt(straight: number, gains: number): number {
  const half = Math.sqrt(Math.max(1e-6, (1 + straight) / 2));
  return Math.sqrt((gains * WIDE * half) / Math.max(1e-6, 1 - half));
}

export class Follow {
  private points: readonly Point[] = [];
  /** What is left of a way whose end moves. */
  private readonly ends: Point[] = [];
  private next = 0;
  /** From each corner to the end (m). */
  private rest: readonly number[] = [];
  /** They look round this corner already (null: they head straight for it). */
  private readonly round = { x: 0, z: 0, on: false };
  private cuts = true;

  /**
   * The way from now on (its first point is where they stand, or the place
   * nearest to it). `cuts`: they leave a corner out once they see the one
   * after it; not so on a way that goes round something the floors know
   * nothing of, which would lead straight back into it.
   */
  start(points: readonly Point[], cuts = true): void {
    this.cuts = cuts;
    const rest = new Array<number>(points.length).fill(0);
    for (let i = points.length - 2; i >= 0; i -= 1) rest[i] = rest[i + 1]! + between(points[i]!, points[i + 1]!);
    this.points = points;
    this.rest = rest;
    // Who does not stand at its beginning goes there first.
    this.next = 0;
    this.round.on = false;
  }

  /** Whether they are on the last stretch. */
  get last(): boolean {
    return this.next === this.points.length - 1;
  }

  /** The last stretch leads there from now on: where they want to be has moved, and they have it straight before them. */
  bends(to: Point): void {
    const { points, ends } = this;
    if (points !== ends) ends[0] = points[this.next - 1] ?? points[this.next]!;
    ends[1] = to;
    this.points = ends;
    this.rest = END;
    this.next = 1;
  }

  /** The first place within `range` metres ahead with less than `wide` metres to either side of it together (null: none). */
  narrow(feet: Feet, range: number, wide: number): Narrow | null {
    const { floors } = feet;
    let from: Place = feet;
    for (let i = this.next; i < this.points.length && range > 0; i += 1) {
      const c = this.points[i]!;
      const far = between(from, c);
      if (far < AT) continue;
      const [dx, dz] = [(c.x - from.x) / far, (c.z - from.z) / far];
      const reach = Math.min(range, far);
      const at = floors.pinch(from, from.x + dx * reach, from.z + dz * reach, wide);
      if (floors.floor === NONE) return null;
      const [tile, floor] = [floors.there!, floors.floor];
      const y = tile.y[floor]!;
      if (at !== Infinity) return { x: from.x + dx * at, y, z: from.z + dz * at, dx, dz };
      from = { x: c.x, y, z: c.z, tile, floor };
      range -= far;
    }
    return null;
  }

  /** The corner they head for (null: there is no way). */
  get corner(): Point | null {
    return this.points[this.next] ?? null;
  }
  get end(): Point | null {
    return this.points[this.points.length - 1] ?? null;
  }

  /**
   * Where to go on from where the feet are, for somebody at `speed` m/s who
   * wants to be at `fast` and gains or loses `gains` m/s a second. `look`:
   * they look round again (once in a while: the floors ahead are gone over).
   * False: there is no way.
   */
  head(feet: Feet, speed: number, fast: number, gains: number, look: boolean, out: Heading): boolean {
    const { points, rest, round } = this;
    const last = points.length - 1;
    if (last < 0) return false;
    while (this.next < last && this.passed(feet)) this.on();
    // Where the way began they have been already.
    if (look && (this.cuts || this.next === 0) && this.next < last && between(feet, points[this.next]!) < LOOKS && feet.sees(points[this.next + 1]!)) this.on();
    const c = points[this.next]!;
    const d = between(feet, c);
    out.left = d + rest[this.next]!;
    out.fast = fast;
    let [x, z] = [c.x, c.z];
    if (this.next < last) {
      const n = points[this.next + 1]!;
      const far = between(c, n);
      const straight = d > AT && far > 0 ? ((c.x - feet.x) * (n.x - c.x) + (c.z - feet.z) * (n.z - c.z)) / (d * far) : 1;
      const v = roundAt(Math.max(-1, Math.min(1, straight)), gains);
      out.fast = Math.min(fast, Math.sqrt(v * v + 2 * gains * d));
      // A pace or two before the corner they already look round it.
      const more = Math.max(AHEAD_LEAST, Math.min(AHEAD_MOST, speed * AHEAD)) - d;
      if (more > 0 && far > 0) {
        const s = Math.min(1, more / far);
        const [ax, az] = [c.x + (n.x - c.x) * s, c.z + (n.z - c.z) * s];
        if (look || !round.on) round.on = feet.sees({ x: ax, y: c.y + (n.y - c.y) * s, z: az });
        if (round.on) [x, z] = [ax, az];
      } else round.on = false;
    }
    const to = flat(x - feet.x, z - feet.z);
    out.x = to > 0 ? (x - feet.x) / to : 0;
    out.z = to > 0 ? (z - feet.z) / to : 0;
    return true;
  }

  private on(): void {
    this.next += 1;
    this.round.on = false;
  }

  /** Whether they are at the corner they head for, or past it. */
  private passed(feet: Feet): boolean {
    const c = this.points[this.next]!;
    if (between(feet, c) < AT) return true;
    const b = this.points[this.next - 1];
    return b !== undefined && (feet.x - c.x) * (c.x - b.x) + (feet.z - c.z) * (c.z - b.z) >= 0;
  }
}
