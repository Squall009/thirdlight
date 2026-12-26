/** Somebody walking about in a small level, for the tests of this package. */
import type { Neighbour } from './doorway';
import type { Floors } from './floors';
import { GROWN, Level } from './test-helpers';
import type { Solid } from './solids';
import { Passages } from './passages';
import { Walker, type Manner, type Surroundings } from './walker';
import type { Way, WayRequest } from './ways';

export const ADULT: Manner = { radius: 0.3, gains: 5, turns: 2 * Math.PI, minds: true };

/** Those in a level who walk, and those who only stand or are moved by somebody else. */
export class Town implements Surroundings {
  readonly level: Level;
  readonly floors: Floors;
  readonly walkers: Walker[] = [];
  readonly passages = new Passages();
  readonly others: (self: Walker, within: number) => readonly Neighbour[];
  readonly people: { x: number; z: number; vx: number; vz: number; radius: number }[] = [];
  private readonly waiting = new Map<number, (way: Way) => void>();
  /** What happened, in order. */
  readonly news: string[] = [];
  steps = 0;
  asks = 0;

  constructor(solids: readonly Solid[], readonly hz = 60) {
    this.level = new Level(solids);
    this.floors = this.level.map.floors(GROWN);
    this.others = (self, within) => [
      ...this.walkers.filter((w) => w !== self).map((w) => ({ x: w.feet.x, z: w.feet.z, vx: w.vx, vz: w.vz, radius: w.manner.radius, minds: w.walks && w.manner.minds, door: w.door })),
      ...this.people.map((p) => ({ ...p, minds: false })),
    ].filter((o) => Math.hypot(o.x - self.feet.x, o.z - self.feet.z) < within);
  }

  ask(request: WayRequest, done: (way: Way) => void): number {
    this.asks += 1;
    const id = this.level.map.ask(this.floors, request);
    this.waiting.set(id, done);
    return id;
  }
  forget(id: number): void {
    this.level.map.forget(id);
    this.waiting.delete(id);
  }

  add(x: number, z: number, more: Partial<Manner> = {}): Walker {
    const w = new Walker({ ...ADULT, ...more }, this.floors, (this.walkers.length * 0.618) % 1);
    w.feet.put(x, 0, z);
    this.walkers.push(w);
    return w;
  }

  step(): void {
    this.steps += 1;
    this.passages.step(1 / this.hz);
    this.level.map.update(20_000);
    for (const [id, way] of this.level.ways) {
      this.waiting.get(id)?.(way);
      this.waiting.delete(id);
    }
    this.level.ways.clear();
    this.walkers.forEach((w, i) => {
      if (!w.feet.stands) w.feet.put(w.feet.x, w.feet.y, w.feet.z);
      const news = w.step(1 / this.hz, this);
      if (news !== null) this.news.push(`${i} ${news ? 'arrived' : 'blocked'}`);
    });
  }

  /** So many seconds pass; `each` looks at every step. */
  pass(seconds: number, each: () => void = () => undefined): void {
    for (let i = 0; i < seconds * this.hz; i += 1) {
      this.step();
      each();
    }
  }
}
