/**
 * Somebody who walks by themselves: sent to a place, they ask for the way,
 * go along it round corners and among others, face where they go or what they
 * are told to look at, and look for another way when theirs is shut.
 *
 * It says where a step takes their feet; who they are in the game, and what
 * else moves them, is the caller's. The same steps in the same surroundings
 * lead the same way.
 */
import { among, type Other } from './crowd';
import { Doorway, type Neighbour } from './doorway';
import { Feet } from './feet';
import type { Floors } from './floors';
import { Follow, type Heading } from './follow';
import type { Passages } from './passages';
import type { Avoid } from './patch-graph';
import { between, flat } from './plan';
import type { Point } from './solids';
import type { Way, WayRequest } from './ways';

/** s: they look round this often: at those near them, and at the floor ahead; and every so many looks, whether something stands across their way by now. */
const LOOKS = 0.1;
const SHUTS = 3;
/** m: others further off do not matter yet; and so far ahead they see that their way is shut. */
const NEAR = 4;
/** s: they ask for a way no sooner than this after the last one. */
const AGAIN = 0.25;
/** What they are sent to may be this far from where their way leads before they ask for another (m, and a share of what is still to go); this much further, the old way is of no use. */
const SHIFTS = 0.3;
const SHIFTS_SHARE = 0.12;
const ELSEWHERE = 4;
/** What they are sent to moves when it goes so far (m) in so long (s): they go along with it then, and are not there before it stands. */
const MOVED = 0.1;
const MOVES = 0.25;
/** m: nobody has to get nearer to a place than this; and they stop so far inside what is near enough, not on the edge of it. */
const THERE = 0.03;
/** m/s: the end of a way is reached no slower than this. */
const CREEPS = 0.1;
/** s: sent somewhere else while they walk, they go on as they went for so long at most, until they know the way. */
const GOES_ON = 0.3;
/** m: what is nearer than this is no direction to look in. */
const UNDER_FOOT = 0.1;
/** m/s: nobody goes anywhere at less than this. */
const STILL = 1e-6;
/** s: so long they put up with getting no nearer before they look for a way round those who stand before them; and m: what counts as nearer. */
const STUCK = 0.8;
const NEARER = 0.15;
/** They look for one at once when others who stand leave them no more than this share of their pace; and no sooner than so many seconds after the last way. */
const LEAVES = 0.7;
const ROUND_AGAIN = 1;
/** When that did not help so often they are held up, and try again after so many seconds, twice as many each time up to the second value. */
const TRIES = 3;
const WAITS = 1;
const WAITS_MOST = 8;
/** s: after this long without getting anywhere they start to care less and less about brushing against others, and after so much longer not at all. */
const PATIENCE = 1;
const PUSHES = 2.5;
/** Those who stand in the way are gone round with so much between (m), and rather with so much, which is worth so many metres more for each metre beside them; no more of them than ROUNDS. */
const PASSES = 0.04;
const ROUND = 0.4;
const DETOUR = 2;
const ROUNDS = 8;
/** m: so near behind somebody one stands behind them. */
const BEHIND = 0.5;
/** m/s: slower than this, somebody stands. m: no further than this from a place where others stand already they may be as near as it gets. */
const STANDS = 0.3;
const CROWDED = 3;
/** m/s: at no more than this they step aside for who comes out of a door. */
const ASIDE = 0.9;
/** Who still has to turn to where they go starts at this share of their pace. */
const TURNING = 0.15;

/** Where somebody is sent, and how. */
export interface Errand {
  readonly to: Point;
  /** m/s. */
  readonly fast: number;
  /** m: this near is near enough. */
  readonly within: number;
  /** They go on from there: they do not slow down for it. */
  readonly on?: boolean;
  /** Ground they rather go round. */
  readonly avoid?: readonly Avoid[];
}

/** What they are like. */
export interface Manner {
  /** m: half their width. */
  readonly radius: number;
  /** m/s they gain or lose in a second. */
  readonly gains: number;
  /** rad/s they turn at most. */
  readonly turns: number;
  /** Whether they look out for others. */
  readonly minds: boolean;
}

/** What they ask of the level they walk in. */
export interface Surroundings {
  /** A way: `done` is told the answer later. */
  ask(request: WayRequest, done: (way: Way) => void): number;
  forget(id: number): void;
  /** Those within so many metres of them (an answer may be reused for the next one who asks). */
  others(of: Walker, within: number): readonly Neighbour[];
  /** Who goes first where there is no room for two. */
  readonly passages: Passages;
}

/**
 * `idle`: nobody sent them. `walking`: on their way, or waiting for one.
 * `arrived`: they are where they were sent. `blocked`: they do not get there,
 * and try again now and then.
 */
export type WalkerStatus = 'idle' | 'walking' | 'arrived' | 'blocked';

const heading: Heading = { x: 0, z: 0, fast: 0, left: 0 };
/** Those they go round (written over and over). */
type Writable<T> = { -readonly [K in keyof T]: T[K] };
const round: Other[] = [];
const pool: Writable<Other>[] = [];
const course = { x: 0, z: 0 };
const wrapped = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class Walker {
  status: WalkerStatus = 'idle';
  readonly feet: Feet;
  /** Where they were sent last (null: nowhere, or they were told to stop). */
  errand: Errand | null = null;
  /** m/s: how they go, and how they are about to. */
  vx = 0;
  vz = 0;
  toX = 0;
  toZ = 0;
  /** rad about +Y, 0 toward +Z: the way they face, and how far they still turn. */
  yaw = 0;
  turn = 0;
  /** What they face, walking or standing (null: where they go). */
  facing: { readonly x: number; readonly z: number } | null = null;
  /** m: how far it still is along the way (Infinity: that is not known yet). */
  left = Infinity;
  private readonly follow = new Follow();
  /** The way they are on: where it was asked to, and whether it leads only as near as one gets (null: they have none). */
  private way: { to: Point; short: boolean } | null = null;
  /** They see where they are sent to, and go straight there wherever it moves. */
  private sees = false;
  private asked: { readonly id: number; readonly to: Point } | null = null;
  /** The answer was that there is none. */
  private none = false;
  /** s: until they look round (each at a time of their own), and whether they do so at once. */
  private looks: number;
  private looked = 0;
  private soon = false;
  /** s: since they asked for a way. */
  private since = Infinity;
  /** Where what they are sent to was when it had moved, and how long it still counts as moving (s). */
  private was: Point | null = null;
  private moves = 0;
  /** How near they came on this way, for how long they have come no nearer (s), and how often they looked for another way since. */
  private nearest = Infinity;
  private slow = 0;
  private tries = 0;
  /** Held up, they try again in so many seconds, and in so many after that. */
  private wait = 0;
  private waits = WAITS;
  /** How they go round others: turned so far from their way (cosine and sine), at so much of their pace. */
  private bendX = 1;
  private bendZ = 0;
  private pace = 1;
  /** How they behave where there is no room for two, and how they step aside there (m/s). */
  readonly door = new Doorway();
  private readonly aside = { x: 0, z: 0 };

  /** `phase` (0 to 1): when in the time between two looks they look round, so that not everybody does at once. */
  constructor(readonly manner: Manner, floors: Floors, phase = 0) {
    this.feet = new Feet(floors, manner.radius);
    this.looks = phase * LOOKS;
  }

  /** m/s. */
  get speed(): number {
    return flat(this.vx, this.vz);
  }
  /** Whether they are on their way. */
  get walks(): boolean {
    return this.status === 'walking';
  }
  /** Whether nothing goes on with them. */
  get rests(): boolean {
    return (this.errand === null || this.status === 'arrived') && this.facing === null && this.turn === 0 && this.vx === 0 && this.vz === 0;
  }

  /** m: how far they still go before they stand where they were sent (Infinity: they go on from there, or that is not known yet). */
  get stopsIn(): number {
    const { errand } = this;
    return errand === null || errand.on === true || this.way === null ? Infinity : Math.max(0, this.left - this.near(errand) + THERE);
  }

  // ---- what they are told ------------------------------------------------------------------

  /** They go there from now on. Told so again and again, of a place that moves, they keep to their way as long as it leads about there. */
  send(errand: Errand, street: Surroundings): void {
    const before = this.errand;
    const { to } = errand;
    this.errand = errand;
    if (before === null || this.was === null) this.was = to;
    else if (between(this.was, to) > MOVED) {
      this.was = to;
      this.moves = MOVES;
    }
    if (this.status === 'arrived' && between(this.feet, to) <= errand.within * 1.25 + SHIFTS) return;
    if (before !== null && this.status !== 'arrived' && between(before.to, to) <= ELSEWHERE) {
      if (this.status === 'blocked' && between(before.to, to) > SHIFTS) this.wait = 0;
      return;
    }
    this.lose(street);
    this.status = 'walking';
    this.waits = WAITS;
    this.slow = this.tries = 0;
    this.soon = true;
  }

  /** They stay where they are. */
  stop(street: Surroundings): void {
    this.lose(street);
    this.errand = null;
    this.status = 'idle';
  }

  /** Somebody put them somewhere else: from there the way they were on is none. */
  displaced(street: Surroundings): void {
    this.vx = this.vz = 0;
    if (this.walks) this.lose(street);
  }

  private lose(street: Surroundings): void {
    if (this.asked !== null) street.forget(this.asked.id);
    this.asked = this.way = null;
    this.none = this.sees = false;
    this.left = Infinity;
    this.since = Infinity;
    this.door.reset();
    this.straightOn();
  }

  // ---- a step ------------------------------------------------------------------------------

  /**
   * A step of `dt` s from where their feet are (whoever moved them otherwise
   * has put the feet there). `steady` (0 to 1): how much of their pace is
   * their own just now; somebody who staggers has less of it, and none in the
   * air. True: they have just arrived; false: they are held up from now on;
   * null: neither.
   */
  step(dt: number, street: Surroundings, steady = 1): boolean | null {
    const { errand } = this;
    let news: boolean | null = null;
    this.toX = this.toZ = 0;
    if (errand !== null && this.status !== 'arrived') {
      this.since += dt;
      this.moves -= dt;
      this.looks -= dt;
      const look = this.looks <= 0 || this.soon;
      if (this.looks <= 0) this.looks = Math.max(0, this.looks + LOOKS);
      this.soon = false;
      if (look) news = this.lookRound(errand, street);
      if (this.sees) this.trail(errand.to);
      if (this.way !== null && this.follow.head(this.feet, this.speed, errand.fast, this.manner.gains, look, heading)) {
        // What they are sent to may have moved on since they asked for the way there.
        this.left = this.way.short ? heading.left : Math.max(heading.left, between(this.feet, errand.to));
        if (this.isThere(errand, street)) {
          news = this.arrive(this.way.short);
          if (errand.on === true) this.goesOn(steady);
        } else if (this.head(errand, street, look, steady) > Math.min(STANDS, errand.fast / 2)) this.progress(dt * steady);
      } else if (this.status === 'walking' && this.since < GOES_ON) this.goesOn(steady);
    }
    this.face(dt);
    this.go(dt);
    return news;
  }

  /** As they went, for the moment. */
  private goesOn(steady: number): void {
    this.toX = this.vx * steady;
    this.toZ = this.vz * steady;
  }

  /** The end of their way goes where the place they are sent to has gone. That is not nearer or further by anything they did. */
  private trail(to: Point): void {
    const { way, feet } = this;
    if (way === null || way.to === to) return;
    this.nearest += between(feet, to) - between(feet, way.to);
    this.follow.bends(to);
    way.to = to;
    way.short = false;
  }

  /** Whether they need a way, or another one. */
  private lookRound(errand: Errand, street: Surroundings): boolean | null {
    if (this.none) {
      this.none = false;
      return this.heldUp();
    }
    if (this.asked !== null) return null;
    if (this.status === 'blocked') {
      this.wait -= LOOKS;
      if (this.wait <= 0) this.ask(errand, street, true);
      return null;
    }
    const { way, feet } = this;
    if (way === null) {
      if (between(feet, errand.to) <= errand.within && Math.abs(feet.y - errand.to.y) < feet.floors.gait.height / 2) return this.arrive(false);
      this.ask(errand, street, false);
      return null;
    }
    this.sees = this.follow.last && between(way.to, errand.to) > 0 && feet.reaches(errand.to);
    if (this.slow > STUCK * (this.tries + 1) || (this.pace < LEAVES && this.tries === 0 && this.since >= ROUND_AGAIN && this.inTheWay(street))) {
      this.tries += 1;
      if (this.tries > TRIES) return this.heldUp();
      this.ask(errand, street, true);
    } else {
      this.looked += 1;
      if (!this.sees && this.since >= AGAIN && (this.off(errand) || (this.looked % SHUTS === 0 && this.shut()))) this.ask(errand, street, false);
    }
    return null;
  }

  /** Whether their way leads too far from where they are sent by now. */
  private off(errand: Errand): boolean {
    const by = between(this.way!.to, errand.to);
    return by > Math.max(SHIFTS, SHIFTS_SHARE * this.left) || (by > 0 && between(this.feet, this.follow.end!) <= this.near(errand));
  }

  /** Whether something stands across their way that was not there when it was found. */
  private shut(): boolean {
    const c = this.follow.corner;
    const { feet } = this;
    if (c === null || !feet.stands) return false;
    const d = between(feet, c);
    return d > 0 && !feet.clear(((c.x - feet.x) * Math.min(d, NEAR)) / d, ((c.z - feet.z) * Math.min(d, NEAR)) / d);
  }

  /** `round`: a way that goes round those who stand near them. */
  private ask(errand: Errand, street: Surroundings, round: boolean): void {
    const { x, y, z } = this.feet;
    const avoid = [...(errand.avoid ?? []), ...(round ? this.standing(street) : [])].slice(0, ROUNDS);
    const { to } = errand;
    this.since = 0;
    this.asked = { id: street.ask({ from: { x, y, z }, to, radius: this.manner.radius, ...(avoid.length > 0 ? { avoid } : {}) }, (way) => this.answer(way, to, avoid.length === 0)), to };
  }

  /** Those near them who stand. */
  private stand(street: Surroundings, within: number): Neighbour[] {
    return street.others(this, within).filter((o) => flat(o.vx, o.vz) < STANDS);
  }

  /** Whether somebody stands about between them and where they go: not at the very place, and not one who only waits to get on. */
  private inTheWay(street: Surroundings): boolean {
    const stand = this.stand(street, NEAR);
    return stand.some((o) => !o.minds) && !this.taken(stand);
  }

  /** Whether somebody stands where their way ends. */
  private taken(stand: readonly Neighbour[]): boolean {
    return stand.some((o) => between(o, this.follow.end!) < o.radius + this.manner.radius);
  }

  /** Ground to go round where somebody stands: they do not get by there. Who only waits to get on will be gone. */
  private standing(street: Surroundings): Avoid[] {
    const { feet, manner } = this;
    return this.stand(street, NEAR)
      .sort((a, b) => between(a, feet) - between(b, feet))
      .map(({ x, z, radius, minds }) => ({ x, z, radius: radius + manner.radius + ROUND, cost: DETOUR, ...(minds ? {} : { core: radius + manner.radius + PASSES }) }));
  }

  private answer(way: Way, to: Point, cuts: boolean): void {
    this.asked = null;
    this.soon = true;
    this.none = way.status === 'unreachable';
    if (this.none) return;
    this.follow.start(way.points, cuts);
    this.sees = false;
    this.door.reset();
    this.way = { to, short: way.status === 'partial' };
    this.nearest = Infinity;
    if (this.status === 'blocked' && !this.way.short) this.status = 'walking';
  }

  private heldUp(): boolean | null {
    const news = this.status === 'blocked' ? null : false;
    this.status = 'blocked';
    this.way = null;
    this.left = Infinity;
    this.wait = this.waits;
    this.waits = Math.min(WAITS_MOST, 2 * this.waits);
    this.slow = this.tries = 0;
    this.straightOn();
    return news;
  }

  private isThere(errand: Errand, street: Surroundings): boolean {
    const near = this.near(errand);
    if (this.left <= near) return this.moves <= 0 || errand.on === true || this.way!.short;
    if (errand.on === true || this.slow < STUCK / 2 || this.left > near + CROWDED) return false;
    // Somebody stands where they want to be, and nobody is nearer to it, or somebody right before them is: this is as near as it gets.
    const { feet, manner } = this;
    const end = this.follow.end!;
    const stand = this.stand(street, CROWDED + manner.radius);
    if (!this.taken(stand)) return false;
    const nearer = stand.filter((o) => between(o, end) < between(feet, end));
    return nearer.length === 0 || nearer.some((o) => between(o, feet) < o.radius + manner.radius + BEHIND);
  }

  /** m: this near the end of their way they are there; a way that does not lead there they go to its end. */
  private near(errand: Errand): number {
    return Math.max(THERE, this.way!.short ? 0 : errand.within);
  }

  private arrive(short: boolean): boolean | null {
    if (short) return this.heldUp();
    this.status = 'arrived';
    this.way = null;
    this.left = 0;
    this.straightOn();
    return true;
  }

  /** They get nearer, or they do not. */
  private progress(dt: number): void {
    if (this.nearest === Infinity) this.nearest = this.left;
    if (this.left < this.nearest - NEARER) {
      this.nearest = this.left;
      this.slow = this.tries = 0;
      this.waits = WAITS;
    } else this.slow += dt;
  }

  // ---- how they go -------------------------------------------------------------------------

  /** Along their way, round others, slower for a corner and for the end: m/s they would go with nobody else about. */
  private head(errand: Errand, street: Surroundings, look: boolean, steady: number): number {
    const { manner } = this;
    let { fast } = heading;
    if (errand.on !== true) fast = Math.min(fast, Math.max(this.moves > 0 ? 0 : CREEPS, Math.sqrt(2 * manner.gains * this.stopsIn)));
    const alone = fast;
    if (look) this.mind(errand, street, fast);
    if (this.door.waits) {
      this.toX = this.aside.x * steady;
      this.toZ = this.aside.z * steady;
      return 0;
    }
    const x = heading.x * this.bendX - heading.z * this.bendZ;
    const z = heading.x * this.bendZ + heading.z * this.bendX;
    if (this.facing === null) fast *= Math.max(TURNING, x * Math.sin(this.yaw) + z * Math.cos(this.yaw));
    this.toX = x * fast * this.pace * steady;
    this.toZ = z * fast * this.pace * steady;
    // Nobody is held up who waits for others.
    return this.door.line > 0 ? 0 : alone;
  }

  private mind({ to, within }: Errand, street: Surroundings, fast: number): void {
    const { feet, manner, door } = this;
    const near = manner.minds && fast > 0 ? street.others(this, NEAR) : [];
    if (near.length === 0) {
      door.reset();
      return this.straightOn();
    }
    door.look(LOOKS, feet, this.follow, near, street.passages, heading.x, heading.z);
    round.length = 0;
    for (const o of near) {
      // Who stands where they go is who they go to: they stop before them, however those move.
      if (between(o, to) < o.radius && within >= o.radius + manner.radius) continue;
      const first = door.first(o);
      // Who goes through a door before others leaves it to them to make room.
      if (first > 0) continue;
      const { x, z, vx, vz, radius } = o;
      round.push(Object.assign((pool[round.length] ??= { ...o }), { x, z, vx, vz, radius, minds: o.minds && first === 0 }));
    }
    if (door.waits) return this.stepAside(fast);
    if (round.length === 0) return this.straightOn();
    const care = 1 - Math.min(1, Math.max(0, this.slow - PATIENCE) / PUSHES);
    const { corner } = this.follow;
    this.among(heading.x, heading.z, fast, care, corner === null ? Infinity : between(feet, corner));
    const speed = flat(course.x, course.z);
    this.pace = speed / fast;
    if (speed === 0) return;
    this.bendX = (course.x * heading.x + course.z * heading.z) / speed;
    this.bendZ = (course.z * heading.x - course.x * heading.z) / speed;
  }

  private straightOn(): void {
    this.bendX = this.pace = 1;
    this.bendZ = 0;
  }

  /** They make room for those who come out of a door. */
  private stepAside(fast: number): void {
    const { aside, feet } = this;
    this.door.aside(feet.x, feet.z, aside);
    if (aside.x === 0 && aside.z === 0) return;
    this.among(aside.x, aside.z, Math.min(fast, ASIDE), 1);
    aside.x = course.x;
    aside.z = course.z;
  }

  /**
   * `course` := how they go on along the unit vector (x, z), at `fast` m/s if they can, minding the others so much. A
   * wall further off than `far` metres, where they turn or stop, is in nobody's way.
   */
  private among(x: number, z: number, fast: number, care: number, far = Infinity): void {
    const { feet, manner } = this;
    const free = (dx: number, dz: number): boolean => {
      const share = Math.min(1, far / Math.max(1e-6, flat(dx, dz)));
      return !feet.stands || feet.clear(dx * share, dz * share);
    };
    among({ x: feet.x, z: feet.z, vx: this.vx, vz: this.vz, radius: manner.radius }, round, x, z, fast, care, free, course);
  }

  private face(dt: number): void {
    const { feet, facing } = this;
    const n = this.door.waits ? this.door.narrow : null;
    // Who waits before a door looks at it.
    const [x, z] = facing !== null ? [facing.x - feet.x, facing.z - feet.z] : n !== null ? [n.x + n.dx - feet.x, n.z + n.dz - feet.z] : [this.toX, this.toZ];
    if (flat(x, z) < (facing !== null ? UNDER_FOOT : STILL)) {
      this.turn = 0;
      return;
    }
    const left = wrapped(Math.atan2(x, z) - this.yaw);
    const most = this.manner.turns * dt;
    this.yaw = wrapped(Math.abs(left) <= most ? this.yaw + left : this.yaw + Math.sign(left) * most);
    this.turn = Math.abs(left) <= most ? 0 : left - Math.sign(left) * most;
  }

  private go(dt: number): void {
    const { feet } = this;
    const most = this.manner.gains * dt;
    const [dx, dz] = [this.toX - this.vx, this.toZ - this.vz];
    const by = flat(dx, dz);
    const share = by > most ? most / by : 1;
    this.vx += dx * share;
    this.vz += dz * share;
    if (this.vx === 0 && this.vz === 0) return;
    const [x, z, before] = [feet.x, feet.z, this.speed];
    if (!feet.stands) {
      // Off the floors, as far as they are known: straight there.
      feet.x += this.vx * dt;
      feet.z += this.vz * dt;
      return;
    }
    feet.go(this.vx * dt, this.vz * dt);
    // What a wall takes of a step it takes of their pace; where it only turns them aside they are not the faster for it.
    const after = flat(feet.x - x, feet.z - z) / dt;
    const kept = after > before ? before / after : 1;
    this.vx = ((feet.x - x) / dt) * kept;
    this.vz = ((feet.z - z) / dt) * kept;
  }
}
