/**
 * Who is near whom, for those who walk by themselves: the players, the people
 * and animals that can be bumped into, and the walkers that nobody bumps
 * into. The people about the one who asks are found by where they stand, so
 * what it costs does not grow with how many there are elsewhere.
 */
import type { Neighbour } from '@thirdlight/nav';

import type { CharacterBodySystem } from './character-bodies';
import { isUnder } from './parent-frame';
import { sameHeight, type PlanShape } from './plan-shapes';
import type { WalkingObject } from './walking-object';

export interface NeighbourHost {
  readonly people: Pick<CharacterBodySystem, 'within' | 'motionOf' | 'playersNow'>;
  /** Those who walk by themselves, by id. */
  walkers(): ReadonlyMap<string, WalkingObject>;
  inactive(): ReadonlySet<string>;
  suspended(id: string): boolean;
  parentOf(id: string): string | null | undefined;
}

/** Somebody in a step, and how fast they go (m/s). */
interface Someone {
  readonly id: string;
  readonly shape: PlanShape;
  readonly vx: number;
  readonly vz: number;
  readonly walks?: WalkingObject | undefined;
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

const heads = { x: 0, y: 0, z: 0 };

export class Neighbours {
  /** The players, and the walkers who are no bodies, in this step (null: nobody has asked yet). */
  private others: readonly Someone[] | null = null;
  /** The last answer, and what the next ones are written into. */
  private readonly near: Neighbour[] = [];
  private readonly pool: Writable<Neighbour>[] = [];

  constructor(private readonly host: NeighbourHost) {}

  /** A new step: everybody may be somewhere else. */
  next(): void {
    this.others = null;
  }

  /** Those within so many metres of a walker, who are as high up as it is and do not belong to it (the answer is reused). */
  of(me: WalkingObject, within: number): readonly Neighbour[] {
    const { host } = this;
    const { people } = host;
    this.near.length = 0;
    for (const o of (this.others ??= this.withoutBodies())) this.meets(me, within, o);
    const walkers = host.walkers();
    for (const b of people.within(me.shape.x, me.shape.z, within)) {
      // Nobody bumps into one who is off, so nobody minds them.
      if (b.off || host.suspended(b.id)) continue;
      if (b.near) b.heads(heads);
      else [heads.x, heads.y, heads.z] = people.motionOf(b.id)?.velocity ?? [0, 0, 0];
      this.meets(me, within, { id: b.id, shape: b.shape, vx: heads.x, vz: heads.z, walks: walkers.get(b.id) });
    }
    return this.near;
  }

  private meets(me: WalkingObject, within: number, { id, shape: s, vx, vz, walks }: Someone): void {
    const { x, z } = me.shape;
    if (id === me.id || !sameHeight(me.shape, s)) return;
    // Of something long, the nearest part of its back.
    const along = s.half === 0 ? 0 : Math.max(-s.half, Math.min(s.half, (x - s.x) * s.ax + (z - s.z) * s.az));
    const [ox, oz] = [s.x + along * s.ax, s.z + along * s.az];
    if (Math.hypot(ox - x, oz - z) - s.radius > within) return;
    const parentOf = (of: string): string | null | undefined => this.host.parentOf(of);
    if (isUnder(id, me.id, parentOf) || isUnder(me.id, id, parentOf)) return;
    const { near, pool } = this;
    const out = (pool[near.length] ??= { x: 0, z: 0, vx: 0, vz: 0, radius: 0, minds: false, door: undefined });
    out.x = ox;
    out.z = oz;
    out.vx = vx;
    out.vz = vz;
    out.radius = s.radius;
    out.minds = walks?.minds === true;
    out.door = walks?.walker?.door;
    near.push(out);
  }

  private withoutBodies(): Someone[] {
    const { host } = this;
    const out: Someone[] = host.people.playersNow().map((p) => ({ id: p.id, shape: p.shape, vx: p.speedX, vz: p.speedZ }));
    const off = host.inactive();
    for (const w of host.walkers().values()) {
      if (w.body === null && w.walker !== null && !off.has(w.id) && !host.suspended(w.id)) out.push({ id: w.id, shape: w.shape, vx: w.walker.vx, vz: w.walker.vz, walks: w });
    }
    return out;
  }
}
