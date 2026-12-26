/**
 * Who goes first where there is no room for two: through a door, or between
 * two crates.
 *
 * Whoever comes up to such a place says which way they want through. The first
 * has it, and with them everybody who goes the same way right behind; who
 * comes from the other side lets them out first. When somebody has waited for
 * a while nobody joins in any more, so that they are next. Nothing is kept of
 * who stopped asking.
 */
import { flat } from './plan';

/** A place too narrow for two on somebody's way: its middle, and which way they go through it (a unit vector). */
export interface Narrow {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly dx: number;
  readonly dz: number;
}

/** Somebody who wants through. */
export interface Goer {
  /** When it is their turn among those who go the same way: about when they are in the middle of it (s). */
  turn: number;
}

/** m/s: so fast one comes up to it, more or less; and s: being held up for less than this costs nobody their turn, or two side by side would take it from each other again and again. */
const PACE = 1.4;
const SLACK = 0.15;
/** m: what is narrower than twice a walker and this much more has no room for them and another one, least of all with somebody behind each of them. */
export const NARROW = 1.2;

/** m: two places as near as this are one and the same, come upon from either side; and as far over each other they are not. */
const SAME = 0.7;
const OVER = 1;
/** s: who has not said so again for so long does not want through any more. */
const KEPT = 0.25;
/** s: when somebody has waited so long it is their turn next. */
const TURN = 4;

interface Passage extends Narrow {
  /** Those who go through, until when that holds (s), and whether they are in it. */
  readonly through: Map<Goer, { until: number; within: boolean }>;
  /** Since when somebody waits on the other side, and when they said so last (s). */
  since: number;
  said: number;
}

export class Passages {
  private now = 0;
  private all: Passage[] = [];

  /** `dt` s pass. */
  step(dt: number): void {
    this.now += dt;
    if (this.all.length === 0) return;
    for (const p of this.all) {
      for (const [who, h] of p.through) if (h.until < this.now) p.through.delete(who);
      if (p.said + KEPT < this.now) p.since = Infinity;
    }
    this.all = this.all.filter((p) => p.through.size > 0 || p.since < Infinity);
  }

  reset(): void {
    this.now = 0;
    this.all = [];
  }

  /**
   * The place as everybody knows it who goes through that way now, when
   * somebody may who is `far` metres from it (null: they wait). `within`: they
   * are in it already. Asked again and again as long as they want to, and
   * until they are out.
   */
  goes(who: Goer, n: Narrow, far: number, within: boolean): Narrow | null {
    const { now } = this;
    const i = this.all.findIndex((p) => flat(p.x - n.x, p.z - n.z) < SAME && Math.abs(p.y - n.y) < OVER);
    const p = this.all[i];
    if (p === undefined) return this.takes(this.all.length, who, n, far, within);
    if (p.dx * n.dx + p.dz * n.dz > 0) {
      if (!p.through.has(who) && !within && now - p.since > TURN) return null;
      this.joins(p, who, far, within);
      return p;
    }
    // Nobody goes through just now, or they are in it and nobody else is.
    if (p.through.size === 0 || (within && ![...p.through.values()].some((h) => h.within))) return this.takes(i, who, n, far, within);
    p.since = Math.min(p.since, now);
    p.said = now;
    return null;
  }

  private takes(i: number, who: Goer, n: Narrow, far: number, within: boolean): Narrow {
    const { x, y, z, dx, dz } = n;
    const p: Passage = { x, y, z, dx, dz, through: new Map(), since: Infinity, said: -Infinity };
    this.joins(p, who, far, within);
    this.all[i] = p;
    return p;
  }

  private joins(p: Passage, who: Goer, far: number, within: boolean): void {
    if (!p.through.has(who)) who.turn = Infinity;
    p.through.set(who, { until: this.now + KEPT, within });
    const due = this.now + far / PACE;
    if (Math.abs(due - who.turn) > SLACK) who.turn = due;
  }
}
