/**
 * Who and what is near somebody who plays.
 *
 * What people, animals and loose objects do to each other matters where
 * somebody sees it. A game may have thousands of them over kilometres; it pays
 * for those within a range of a player, or of what a view looks from.
 *
 * Finding out who that is must not cost a look at everybody in each step
 * either (`NearList`): a few are looked at in a step, and everybody has had
 * their turn after `ROUND` seconds. A fast player makes the turns come sooner
 * (`NearPlayers.share`): everybody has had theirs by the time a player has
 * gone a quarter of the range, and one who is put somewhere else finds
 * everybody there looked at at once. So nobody within half the range is taken
 * for far away, however fast a player comes. What goes on far away, but not
 * in every step, does so when its turn comes (`NearListHost.passes`).
 *
 * Distances are along the ground: a tower and a cave are near where they stand.
 */

/** s: how long it takes until everybody has had their turn, while no player is fast. */
export const ROUND = 0.25;
/** The share of the range a player may go meanwhile. */
const LEAD = 0.25;
/** Who takes part does so until they are this many times the range away. */
const LEAVES = 1.1;
/** m: how far somebody may have gone since their last turn. */
const STRAYS = 5;

/** Names one place somebody plays at (m, world). */
export type AddPlace = (x: number, z: number) => void;

/** x and z of places in turn, `count` numbers of them: what a later step names is written over them. */
interface Places {
  readonly xz: number[];
  count: number;
}

/** Where everybody who plays is, in this step and in the last one. */
class Players {
  now: Places = { xz: [], count: 0 };
  /** m: how far the one went who went farthest since the last step (Infinity: nobody was anywhere). */
  went = Infinity;
  /** How often everything has begun anew. */
  runs = 0;
  private before: Places = { xz: [], count: 0 };
  private anew = true;

  constructor(private readonly name: (add: AddPlace) => void) {}

  step(): void {
    const last = this.before;
    this.before = this.now;
    this.now = last;
    this.now.count = 0;
    this.name(this.add);
    this.went = this.anew ? Infinity : 0;
    for (let i = 0; i < this.now.count; i += 2) this.went = Math.max(this.went, nearest(this.before, this.now.xz[i]!, this.now.xz[i + 1]!));
    this.anew = false;
  }

  again(): void {
    this.anew = true;
    this.runs += 1;
  }

  private readonly add: AddPlace = (x, z) => {
    const { now } = this;
    now.xz[now.count] = x;
    now.xz[now.count + 1] = z;
    now.count += 2;
  };
}

/** Everybody who plays, and a range round them. */
export class NearPlayers {
  private readonly players: Players;

  /** `range`: m along the ground (Infinity: everybody is near); `places` names where the players and the views are. */
  constructor(
    readonly range: number,
    private readonly hz: number,
    places: ((add: AddPlace) => void) | Players,
  ) {
    this.players = places instanceof Players ? places : new Players(places);
  }

  /** Another range round the same players: a step of one is a step of both. */
  withRange(range: number): NearPlayers {
    return new NearPlayers(range, this.hz, this.players);
  }

  /** A step begins. */
  step(): void {
    this.players.step();
  }

  /** Everybody is looked at in the next step: a run starts, or a save put them where they are. */
  again(): void {
    this.players.again();
  }

  /** Another number for each run, and after each save that was loaded. */
  get run(): number {
    return this.players.runs;
  }

  /** How many of all there are to look at in this step (0–1). */
  get share(): number {
    const { went } = this.players;
    return went === Infinity ? 1 : Math.min(1, Math.max(1 / (ROUND * this.hz), went / (LEAD * this.range)));
  }

  /** Whether a place is within the range of somebody who plays, or no further than `more` metres outside of it. */
  has(x: number, z: number, more = 0): boolean {
    return this.within(x, z, this.range + more);
  }

  /** Whether a place is within `radius` metres of somebody who plays. */
  within(x: number, z: number, radius: number): boolean {
    return radius === Infinity || nearest(this.players.now, x, z) <= radius;
  }

  /** Whether one who took part still does: somewhat farther away than who begins to, so that nobody comes and goes at the edge of the range. */
  keeps(x: number, z: number, more = 0): boolean {
    return this.has(x, z, more + (LEAVES - 1) * this.range);
  }
}

/** m: how far (x, z) is from the nearest of the places (none: Infinity). */
function nearest({ xz, count }: Places, x: number, z: number): number {
  let least = Infinity;
  for (let i = 0; i < count; i += 2) {
    const dx = xz[i]! - x;
    const dz = xz[i + 1]! - z;
    least = Math.min(least, dx * dx + dz * dz);
  }
  return Math.sqrt(least);
}

/** One of many. */
export interface Nearby {
  readonly id: string;
  /** It takes part: a player is near, or something goes on with it. The list says so. */
  near: boolean;
}

/** What the list asks of whoever keeps it, and tells them. */
export interface NearListHost<T extends Nearby> {
  /** Where one is now (m, world) into `at` (false: it is nowhere). */
  see(one: T, at: { x: number; z: number }): boolean;
  /** m: how far it reaches from there. */
  reach(one: T): number;
  /** Something goes on with it: it takes part wherever it is. */
  busy(one: T): boolean;
  /** It takes part from now on, or no longer does. */
  comes?(one: T): void;
  goes?(one: T): void;
  /** Its turn came, and it takes no part: a few times a second, and in the first step after it came. */
  passes?(one: T): void;
}

/** One of them in the list: its place in the order of turns, and where it was when it was looked at last. */
interface Slot<T> {
  readonly one: T;
  turn: number;
  x: number;
  z: number;
  square: number;
}

/** m: the side of the squares the ground is divided into, by which those about a place are found. */
const SQUARE = 16;
/** The square of a place (far enough away the numbers come round again: two squares are one then). */
const squareAt = (i: number, k: number): number => (i << 16) ^ (k & 0xffff);

/** Many of one kind: those of them who take part, and those about a place. */
export class NearList<T extends Nearby> {
  /** Those who take part, by id. */
  readonly here: readonly T[];
  private readonly near: T[] = [];
  private readonly slots = new Map<T, Slot<T>>();
  /** All of them in the order of turns, and whose turn was last. */
  private readonly order: Slot<T>[] = [];
  private turn = 0;
  /** The run they are the turns of. */
  private run = -1;
  /** Those who came since the last step: they do not wait for their turn. */
  private readonly fresh = new Set<Slot<T>>();
  private readonly squares = new Map<number, Slot<T>[]>();
  /** m: how far the one reaches who reaches farthest. */
  private widest = 0;
  private readonly at = { x: 0, z: 0 };

  constructor(
    private readonly players: NearPlayers,
    private readonly host: NearListHost<T>,
  ) {
    this.here = this.near;
  }

  add(one: T): void {
    if (this.slots.has(one)) return;
    const slot: Slot<T> = { one, turn: this.order.length, x: 0, z: 0, square: squareAt(0, 0) };
    this.slots.set(one, slot);
    this.order.push(slot);
    this.enter(slot);
    this.fresh.add(slot);
    this.widest = Math.max(this.widest, this.host.reach(one));
  }

  remove(one: T): void {
    const slot = this.slots.get(one);
    if (slot === undefined) return;
    // The last one gets its turn.
    const last = this.order.pop()!;
    if (last !== slot) {
      this.order[slot.turn] = last;
      last.turn = slot.turn;
    }
    this.slots.delete(one);
    this.leave(slot);
    this.fresh.delete(slot);
    this.takes(one, false);
  }

  /** Where those who take part are now is found out, for who asks who is `about` a place in this step. */
  follow(): void {
    for (const one of this.near) this.find(this.slots.get(one)!);
  }

  /** A step begins (after the players' own): those whose turn it is are looked at. */
  step(): void {
    if (this.run !== this.players.run) this.startsOver();
    if (this.players.share < 1) for (const slot of this.fresh) this.look(slot);
    this.fresh.clear();
    const { order } = this;
    for (let left = Math.ceil(order.length * this.players.share); left > 0; left -= 1) {
      this.turn = this.turn + 1 < order.length ? this.turn + 1 : 0;
      this.look(order[this.turn]!);
    }
  }

  /** The turns begin with the run: a replay of it has the same ones, whoever came and went before. */
  private startsOver(): void {
    this.run = this.players.run;
    this.order.sort((a, b) => (a.one.id < b.one.id ? -1 : 1));
    this.order.forEach((slot, i) => {
      slot.turn = i;
    });
    this.turn = 0;
  }

  /** Something begins to go on with one: it takes part at once. */
  joins(one: T): void {
    if (this.slots.has(one)) this.takes(one, true);
  }

  /** Those who may stand within `radius` metres of a place: who takes no part may have gone some metres since their last turn. */
  about(x: number, z: number, radius: number): T[] {
    const out: T[] = [];
    const far = radius + this.widest + STRAYS;
    const add = (slot: Slot<T>): void => {
      if (Math.hypot(slot.x - x, slot.z - z) <= far) out.push(slot.one);
    };
    const [i0, i1, k0, k1] = [x - far, x + far, z - far, z + far].map((m) => Math.floor(m / SQUARE)) as [number, number, number, number];
    if ((i1 - i0 + 1) * (k1 - k0 + 1) > this.order.length) {
      // More squares than there are of them (a script asks for a kilometre): each is looked at instead.
      this.order.forEach(add);
      return out;
    }
    for (let i = i0; i <= i1; i += 1) {
      for (let k = k0; k <= k1; k += 1) this.squares.get(squareAt(i, k))?.forEach(add);
    }
    return out;
  }

  /** Whether one takes part is found out. */
  private look(slot: Slot<T>): void {
    const { one } = slot;
    const { players } = this;
    const reach = this.host.reach(one);
    this.takes(one, (this.find(slot) && (one.near ? players.keeps(slot.x, slot.z, reach) : players.has(slot.x, slot.z, reach))) || this.host.busy(one));
    if (!one.near) this.host.passes?.(one);
  }

  /** Where one is now is found out (false: it is nowhere). */
  private find(slot: Slot<T>): boolean {
    const { at } = this;
    if (!this.host.see(slot.one, at)) return false;
    slot.x = at.x;
    slot.z = at.z;
    const square = squareAt(Math.floor(at.x / SQUARE), Math.floor(at.z / SQUARE));
    if (square === slot.square) return true;
    this.leave(slot);
    slot.square = square;
    this.enter(slot);
    return true;
  }

  private enter(slot: Slot<T>): void {
    const those = this.squares.get(slot.square);
    if (those === undefined) this.squares.set(slot.square, [slot]);
    else those.push(slot);
  }

  private leave(slot: Slot<T>): void {
    const those = this.squares.get(slot.square)!;
    those.splice(those.indexOf(slot), 1);
    if (those.length === 0) this.squares.delete(slot.square);
  }

  private takes(one: T, part: boolean): void {
    if (one.near === part) return;
    one.near = part;
    const i = this.placeOf(one.id);
    if (part) {
      this.near.splice(i, 0, one);
      this.host.comes?.(one);
    } else {
      this.near.splice(i, 1);
      this.host.goes?.(one);
    }
  }

  /** Where `id` is among those who take part, or would be. */
  private placeOf(id: string): number {
    let from = 0;
    let to = this.near.length;
    while (from < to) {
      const mid = (from + to) >> 1;
      if (this.near[mid]!.id < id) from = mid + 1;
      else to = mid;
    }
    return from;
  }
}
