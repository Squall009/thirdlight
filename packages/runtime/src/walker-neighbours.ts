/**
 * Who is near whom, for those who walk by themselves: the players, the people
 * and animals that can be bumped into, and the walkers that nobody bumps
 * into. All of them are gathered once in a step, along x, and only the near
 * ones are looked at for each who asks.
 */
import type { Neighbour } from '@thirdlight/nav';

import type { CharacterBodySystem } from './character-bodies';
import { isUnder } from './parent-frame';
import { planReach, planShape, sameHeight, type PlanShape } from './plan-shapes';
import type { WalkingObject } from './walking-object';

export interface NeighbourHost {
  readonly people: Pick<CharacterBodySystem, 'all' | 'of' | 'playersNow'>;
  /** Those who walk by themselves, by id. */
  walkers(): ReadonlyMap<string, WalkingObject>;
  inactive(): ReadonlySet<string>;
  suspended(id: string): boolean;
  parentOf(id: string): string | null | undefined;
}

interface Someone {
  readonly id: string;
  readonly shape: PlanShape;
  /** m/s. */
  vx: number;
  vz: number;
  /** They look out for others too, and behave so at a door. */
  minds: boolean;
  door: Neighbour['door'];
  /** The round of gathering they were seen in last. */
  seen: number;
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

const heads = { x: 0, y: 0, z: 0 };

export class Neighbours {
  private readonly known = new Map<string, Someone>();
  /** Along x. */
  private readonly byX: Someone[] = [];
  private round = 0;
  /** m: how far the longest of them reaches from its middle. */
  private reach = 0;
  private gathered = false;
  /** The last answer, and what the next ones are written into. */
  private readonly near: Neighbour[] = [];
  private readonly pool: Writable<Neighbour>[] = [];

  constructor(private readonly host: NeighbourHost) {}

  /** A new step: everybody may be somewhere else. */
  next(): void {
    this.gathered = false;
  }

  reset(): void {
    this.known.clear();
    this.byX.length = 0;
    this.gathered = false;
  }

  /** Those within so many metres of a walker, who are as high up as it is and do not belong to it (the answer is reused). */
  of(me: WalkingObject, within: number): readonly Neighbour[] {
    if (!this.gathered) this.gather();
    const { near, byX, pool } = this;
    near.length = 0;
    const { x, z } = me.shape;
    const parentOf = (id: string): string | null | undefined => this.host.parentOf(id);
    for (let i = this.from(x - within - this.reach); i < byX.length; i += 1) {
      const o = byX[i]!;
      const s = o.shape;
      if (s.x > x + within + this.reach) break;
      if (Math.abs(s.z - z) > within + this.reach || o.id === me.id || !sameHeight(me.shape, s)) continue;
      // Of something long, the nearest part of its back.
      const along = s.half === 0 ? 0 : Math.max(-s.half, Math.min(s.half, (x - s.x) * s.ax + (z - s.z) * s.az));
      const [ox, oz] = [s.x + along * s.ax, s.z + along * s.az];
      if (Math.hypot(ox - x, oz - z) - s.radius > within || isUnder(o.id, me.id, parentOf) || isUnder(me.id, o.id, parentOf)) continue;
      const out = (pool[near.length] ??= { x: 0, z: 0, vx: 0, vz: 0, radius: 0, minds: false, door: undefined });
      out.x = ox;
      out.z = oz;
      out.vx = o.vx;
      out.vz = o.vz;
      out.radius = s.radius;
      out.minds = o.minds;
      out.door = o.door;
      near.push(out);
    }
    return near;
  }

  /** The first of them that is not left of x. */
  private from(x: number): number {
    let [low, high] = [0, this.byX.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.byX[mid]!.shape.x < x) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  private gather(): void {
    const { host, known, byX } = this;
    const { people } = host;
    this.gathered = true;
    this.round += 1;
    this.reach = 0;
    const walkers = host.walkers();
    for (const p of people.playersNow()) this.note(p.id, p.shape, p.speedX, p.speedZ);
    for (const b of people.all()) {
      // Nobody bumps into one who is off, so nobody minds them.
      if (b.off || host.suspended(b.id)) continue;
      b.heads(heads);
      this.note(b.id, b.shape, heads.x, heads.z, walkers.get(b.id));
    }
    const off = host.inactive();
    for (const w of walkers.values()) {
      if (w.body === null && w.walker !== null && !off.has(w.id) && !host.suspended(w.id)) this.note(w.id, w.shape, w.walker.vx, w.walker.vz, w);
    }
    let here = 0;
    for (const o of byX) {
      if (o.seen === this.round) byX[here++] = o;
      else known.delete(o.id);
    }
    byX.length = here;
    // Hardly anybody passes another in a step: nearly in order already.
    for (let i = 1; i < byX.length; i += 1) {
      const o = byX[i]!;
      let j = i - 1;
      for (; j >= 0 && byX[j]!.shape.x > o.shape.x; j -= 1) byX[j + 1] = byX[j]!;
      byX[j + 1] = o;
    }
  }

  private note(id: string, shape: PlanShape, vx: number, vz: number, walks?: WalkingObject): void {
    let o = this.known.get(id);
    if (o === undefined) {
      o = { id, shape: planShape(), vx: 0, vz: 0, minds: false, door: undefined, seen: 0 };
      this.known.set(id, o);
      this.byX.push(o);
    }
    Object.assign(o.shape, shape);
    o.vx = vx;
    o.vz = vz;
    o.minds = walks?.minds === true;
    o.door = walks?.walker?.door;
    o.seen = this.round;
    this.reach = Math.max(this.reach, planReach(shape));
  }
}
