/**
 * One person or animal of the running game that can be bumped into: where it
 * stands and how it moves, step by step.
 *
 * Three things move it, each kept by itself: its own way (what a patrol, a
 * mover, a script or a server does with it), what a push or a throw left it
 * with (it catches itself after a step or two), and its way back to where it
 * belongs. Who pushes whom is worked out round it (`bump-contacts.ts`) and
 * asked for with `push` and `step`; the world has the last word on how far it
 * gets (`footing.ts`).
 *
 * Speeds and places are the world's; what is written to its object is taken
 * into its parent's frame.
 */
import type { CharacterBodySettings } from '@thirdlight/project-model';

import { BumpTold } from './bump-told';
import { Sway } from './character-sway';
import type { Footing, Holds, Went } from './footing';
import { Legs } from './legs';
import type { Nearby } from './near-players';
import { Pinned } from './pinned';
import { planReach, type PlanShape } from './plan-shapes';
import { PlanStance, type StanceWorld } from './plan-stance';
import type { PhysicsPlane, PhysicsVec3 } from './ports';
import { Standing } from './standing';
import type { TransformState } from './types-simulation';
import { WayBack } from './way-back';

/** m/s²: how quickly somebody on their feet comes to rest after a push. */
export const CATCHES_ITSELF = 4.5;
/** m/s: the fastest a push or a throw sends somebody along, or up. */
const FASTEST = 15;
/** m/s: slower than this, somebody pushed has come to rest; and a crate that changes their speed by less than this only leans on them. */
export const AT_REST = 0.05;
const SHOVED = 0.1;
/** m/s: how quickly they take a step up or down. */
const CLIMB = 3;
/** m: a way back longer than this they walk facing it, until they are this near. */
const FACES_FROM = 0.7;
const FACES_UNTIL = 0.25;
/**
 * m: whose own way leads on waits for itself when it was pushed further off
 * than this (nearer it walks on beside its way and joins it again), until it
 * is this near; when it cannot get back there its way goes on for so far.
 */
const WAITS_FROM = 1.5;
const WAITS_UNTIL = 0.3;
const GOES_ON = 1.5;

/** What the bodies need to know of the running game (read when used). */
export interface BumpWorld extends StanceWorld {
  /** m/s², along Y (negative). */
  readonly gravityY: number;
  readonly footing: Footing;
  /** m/s: how fast an object falls by itself (0: it stands on something; null: it does not, and a push may change its height). */
  fallSpeed(id: string): number | null;
  /** The plane it is held on (null: it is free): no push takes it off. */
  planeOf(id: string): PhysicsPlane | null;
}

const went: Went = { x: 0, y: 0, z: 0 };
const vec: number[] = [0, 0, 0];
const next = { x: 0, z: 0 };

export class BumpBody implements Nearby {
  /** It takes part in the steps (`near-players.ts`). */
  near = false;
  readonly at = new Standing();
  readonly stance: PlanStance;
  readonly shape: PlanShape;
  /** m/s, world: how what it rides on (the objects it is a child of) moves it in this step. */
  readonly ride: { readonly x: number; readonly y: number; readonly z: number };
  /** Its own way and its way back, as its legs carry it. */
  readonly legs = new Legs();
  readonly sway: Sway;
  readonly told = new BumpTold();
  readonly pinned = new Pinned();
  private readonly back: WayBack;
  /** m/s, world: its own way, what a push or a throw left it with, its way back, and how the last two and those who pushed it moved it in the last step. */
  ownX = 0;
  ownZ = 0;
  leftX = 0;
  leftZ = 0;
  backX = 0;
  backZ = 0;
  wentX = 0;
  wentZ = 0;
  /** m, m/s: how high it was thrown over the ground, and how fast it rises. */
  air = 0;
  rises = 0;
  /** m, world: how far it still is to go in this step, and how far it is from where it belongs. */
  wantX = 0;
  wantZ = 0;
  offX = 0;
  offZ = 0;
  /** m/s: what brushes past it (`Sway.step`). */
  past = 0;
  /** Others pushed it in this step, it went out of the way of one, or round one who was in its way. */
  pushed = false;
  private aside = false;
  private round = false;
  /** Nothing moves it: its settings say so, or a timeline has it. */
  firm = false;
  /** Nobody bumps into it for now (a script says so: it lies there, somebody carries it). */
  off = false;
  /** Its own way waits until it is back on it. */
  waits = false;
  /** m, world: how far the pushes and its way back took it in this step. */
  private movedX = 0;
  private movedZ = 0;
  /** A throw has it, not a push it could resist at an edge. */
  private thrown = false;
  /** Its height over the ground where it belongs (null: it stands in the air there), and its object's own height there. */
  private gap: number | null = null;
  private height = 0;
  /** m/s: how fast it falls by itself (null: it does not). */
  private fallSpeed: number | null = null;
  /** The world let it go less far than it wanted. */
  private held = false;
  /** m: how far its own way still goes on without waiting for it. */
  private goesOn = 0;
  /** rad to the left of the way it stands: where it turns to face its way back. */
  face = 0;

  constructor(readonly id: string, readonly settings: CharacterBodySettings) {
    const { height, radius, length, sway } = settings;
    this.stance = new PlanStance(id, settings);
    this.shape = this.stance.shape;
    this.ride = this.stance.ride;
    // Something long stands on more than two feet: it hardly tips.
    this.sway = new Sway(height, (sway * 2 * radius) / length);
    this.back = new WayBack(settings.returnDelay, settings.returnSpeed);
  }

  /** Whether something others did to it goes on: a push, a throw, its way back, or that it stands where they left it. */
  get busy(): boolean {
    return this.pushed || this.told.felt || this.wantX !== 0 || this.wantZ !== 0 || this.leftX !== 0 || this.leftZ !== 0 || this.air > 0 || this.rises > 0 || this.wentX !== 0 || this.wentZ !== 0 || this.legs.held || !this.at.atHome || !this.sway.still;
  }

  /** Whether anything about it is going on. */
  get awake(): boolean {
    return this.ownX !== 0 || this.ownZ !== 0 || this.busy;
  }

  /** m/s, world: how it moved in the last step, whatever moved it. */
  get velocity(): readonly [number, number, number] {
    return [this.ownX + this.ride.x + this.wentX, this.told.velocityY + this.ride.y, this.ownZ + this.ride.z + this.wentZ];
  }

  /** Whether it is on its way back. */
  get returning(): boolean {
    return this.back.speed > 0;
  }

  /** m: how far it is from where it belongs, along the ground. */
  get away(): number {
    return Math.hypot(this.offX, this.offZ);
  }

  /** Whether it goes round nothing any more on its way back: it is as good as there, or what is before it is right in its place (`taken`). */
  settles(taken: () => boolean): boolean {
    return this.returning && (this.away < this.shape.radius || taken());
  }

  /** m: how far it reaches from its middle. */
  get reach(): number {
    return planReach(this.shape);
  }

  // ---- where it is -------------------------------------------------------------------------

  /** A run starts, or it was put somewhere: it stands where its object is. */
  start(w: BumpWorld): void {
    this.told.reset();
    this.stands(w);
  }

  /** It stands where its object is, and nobody did anything to it. */
  private stands(w: BumpWorld): void {
    const t = w.curr().get(this.id);
    if (t === undefined) return;
    this.at.start(t.position);
    this.leftX = this.leftZ = this.ownX = this.ownZ = this.wentX = this.wentZ = this.air = this.rises = 0;
    this.legs.reset();
    this.pinned.reset();
    this.thrown = this.waits = false;
    this.face = this.goesOn = 0;
    this.back.reset();
    this.sway.reset();
    this.clear();
    this.see(w, t, true);
  }

  /** It stands `off` from where it belongs (in its parent's frame), at rest: a save has it there. */
  restore(w: BumpWorld, off: readonly number[]): void {
    const t = w.curr().get(this.id);
    if (t === undefined) return;
    // What the save put somewhere else belongs there; everybody else belongs where they did.
    this.at.note(t.position as number[], true);
    this.at.back(t.position as number[]);
    this.start(w);
    this.at.shift(t.position as number[], off[0]!, off[1]!, off[2]!);
    this.see(w, t, true);
  }

  /** What was written to its object since it was looked at last (`path`: by something that knows where it belongs), and where it is now. */
  look(w: BumpWorld, path: boolean): void {
    const t = w.curr().get(this.id);
    if (t === undefined) return;
    if (this.at.note(t.position as number[], path)) this.start(w);
    else this.see(w, t);
  }

  /** A timeline has it where it put its object, whatever pushed it before. */
  lead(w: BumpWorld): void {
    const t = w.curr().get(this.id);
    if (t === undefined) return;
    this.leftX = this.leftZ = this.air = this.rises = this.offX = this.offZ = 0;
    this.thrown = this.waits = false;
    this.back.reset();
    if (this.at.note(t.position as number[], true)) this.start(w);
    else if (!this.at.atHome) this.at.back(t.position as number[]);
    this.see(w, t);
  }

  /** The game stands still in this step, and so does it. */
  hold(): void {
    this.at.endStep();
    this.sway.hold();
  }

  /** What moves it by itself has it at `at` (in its parent's frame): the push stays on top. */
  place(w: BumpWorld, at: readonly number[]): void {
    const t = w.curr().get(this.id);
    if (t !== undefined) this.at.place(t.position as number[], at);
  }

  /** It walks by itself (`walking-object.ts`) and goes on from where it stands by (x, y, z) in the world: whatever pushed it there, it belongs there now. */
  stride(t: TransformState, x: number, y: number, z: number): void {
    this.stance.inward(vec, x, y, z);
    this.at.stride(t.position as number[], vec[0]!, vec[1]!, vec[2]!);
    this.stance.move(x, y, z);
    this.offX = this.offZ = 0;
    this.back.reset();
  }

  // ---- while it takes no part ----------------------------------------------------------------

  /** It takes part from now on, or no longer does, and nobody did anything to it: it stands where its object is, and its animators go on as they were. */
  rests(w: BumpWorld): void {
    this.shows(w);
    this.stands(w);
  }

  /** Its shape stands where its object is, for somebody who asks where it is. */
  shows(w: BumpWorld): void {
    const t = w.curr().get(this.id);
    if (t === undefined) return;
    this.at.strolls(t.position as number[]);
    this.see(w, t, true);
  }

  /** Where its object is now (`put`: it was put there). */
  private see(w: BumpWorld, t: TransformState, put = false): void {
    this.fallSpeed = w.fallSpeed(this.id);
    if (!this.stance.look(w, t, put)) return;
    const [x, y, z] = this.at.off;
    this.stance.outward(vec, x, y, z);
    this.offX = vec[0]!;
    this.offZ = vec[2]!;
  }

  // ---- what moves it -----------------------------------------------------------------------

  /** Another one pushes it `far` metres along the unit vector (x, z), at `speed` m/s: that fast it goes on when they let go. */
  push(x: number, z: number, far: number, speed: number): void {
    this.step(x * far, z * far);
    const lacks = speed - this.leftX * x - this.leftZ * z;
    if (lacks > 0) this.leaves(x * lacks, z * lacks);
    this.pushed = true;
  }

  /** It makes a step of (x, z) metres. */
  step(x: number, z: number): void {
    this.wantX += x;
    this.wantZ += z;
  }

  /** It goes (x, z) metres out of somebody's way, and stays there for a while; `needs`: how far it is to go in all. */
  sidestep(x: number, z: number, needs = this.shape.radius): void {
    this.step(x, z);
    this.aside = true;
    this.told.room = needs;
  }

  /** Its way led it against somebody or something, and it goes (x, z) metres round them. */
  goRound(x: number, z: number): void {
    this.step(x, z);
    this.round = true;
  }

  /** It is thrown: (x, z) m/s along the ground and `up` m/s. */
  throw(x: number, z: number, up = 0): void {
    this.leaves(x, z);
    if (up > 0) this.rises = Math.min(FASTEST, Math.max(0, this.rises) + up);
    this.pushed = this.thrown = true;
  }

  /** Loose bodies change its speed by (x, z) m/s: what its legs do not take of that it has to catch. */
  slowed(x: number, z: number): void {
    this.pinned.press(x, z);
    const gained = Math.hypot(x, z);
    if (gained === 0) return;
    const [nx, nz] = [x / gained, z / gained];
    const rest = gained - this.legs.takes(nx, nz, gained);
    this.leaves(nx * rest, nz * rest);
    if (rest > SHOVED) this.pushed = true;
  }

  /** The same, too hard to keep its feet: whatever speed that leaves it with it has to catch, and its legs start again. */
  tumbles(x: number, z: number): void {
    this.pinned.press(x, z);
    const { legs } = this;
    this.throw(x + legs.x - legs.lessX, z + legs.z - legs.lessZ);
    legs.trip();
  }

  /** `out` := how fast it goes on from where it is (m/s, world). Against a wall it holds still. */
  heads(out: PhysicsVec3): void {
    const { ride, legs, pinned } = this;
    out.x = pinned.before ? ride.x : ride.x + legs.x - legs.lessX + this.leftX;
    out.y = ride.y;
    out.z = pinned.before ? ride.z : ride.z + legs.z - legs.lessZ + this.leftZ;
  }

  /** (x, z) m/s more are left to it. */
  private leaves(x: number, z: number): void {
    this.leftX += x;
    this.leftZ += z;
    const speed = Math.hypot(this.leftX, this.leftZ);
    if (speed <= FASTEST) return;
    this.leftX *= FASTEST / speed;
    this.leftZ *= FASTEST / speed;
  }

  // ---- the step ----------------------------------------------------------------------------

  /** Everything that moves it by itself has: how fast that was, and what else it does in this step (a push carries it on, it walks back). While nothing goes on with it, it stands as it stood. */
  plan(w: BumpWorld): void {
    const { at, settings } = this;
    if (at.stepX === 0 && at.stepZ === 0 && !this.awake) return;
    this.stance.outward(vec, at.stepX, 0, at.stepZ);
    this.ownX = vec[0]! / w.dt;
    this.ownZ = vec[2]! / w.dt;
    this.goesOn = Math.max(0, this.goesOn - Math.hypot(at.stepX, at.stepZ));
    this.step(this.leftX * w.dt, this.leftZ * w.dt);
    this.slow(w.dt);
    const free = this.back.rested(w.dt) && settings.returns && !this.firm && !this.off && this.leftX === 0 && this.leftZ === 0 && this.air === 0;
    if (free && this.away > 0) this.goBack(w);
    else this.back.stands();
    this.legs.carry(this.ownX + this.backX, this.ownZ + this.backZ);
    this.step(-this.legs.lessX * w.dt, -this.legs.lessZ * w.dt);
  }

  /** On its feet it catches itself; in the air nothing slows it. */
  private slow(dt: number): void {
    const speed = Math.hypot(this.leftX, this.leftZ);
    if (speed === 0) return;
    const kept = this.air > 0 || this.rises > 0 ? speed : speed - CATCHES_ITSELF * dt;
    const share = kept > AT_REST ? kept / speed : 0;
    this.leftX *= share;
    this.leftZ *= share;
    if (share === 0) this.thrown = false;
  }

  /** The next piece of its way back. */
  private goBack(w: BumpWorld): void {
    const { home, off } = this.at;
    const sees = (dx: number, dz: number): boolean => {
      this.stance.outward(vec, dx, 0, dz);
      return w.footing.clear(this.shape, vec[0]!, vec[2]!);
    };
    this.back.step(w.dt, home[0] + off[0], home[2] + off[2], home[0], home[2], sees, next);
    this.stance.outward(vec, next.x, 0, next.z);
    this.step(vec[0]!, vec[2]!);
    this.backX = vec[0]! / w.dt;
    this.backZ = vec[2]! / w.dt;
  }

  /** It goes where it is to go, as far as the world lets it: how far it got (world; the answer is reused). `early`: what it rides on has moved, but not in the physics world yet. */
  go(w: BumpWorld, early = false): Readonly<Went> {
    went.x = went.y = went.z = 0;
    const t = w.curr().get(this.id);
    const axis = w.planeOf(this.id)?.axis;
    const x = axis === 'x' ? 0 : this.wantX;
    const z = axis === 'z' ? 0 : this.wantZ;
    this.wantX = this.wantZ = 0;
    if (t === undefined || (x === 0 && z === 0)) return went;
    const { shape: s, stance } = this;
    const ahead = early ? stance.rode * w.dt : 0;
    stance.carried(-ahead);
    if (this.at.atHome) {
      this.back.reset();
      this.gap = w.footing.gapUnder(s);
      this.height = t.position[1]!;
    }
    const holds: Holds = this.back.lost ? 'nothing' : this.fallSpeed !== null && this.thrown ? 'walls' : 'all';
    // The ground is looked for under where it stands, not under where it flies.
    s.low -= this.air;
    w.footing.go(s, this.gap, holds, x, z, went);
    s.low += this.air;
    stance.carried(ahead);
    // A step up or down is taken in stride; one that falls by itself has its height from there.
    const climb = Math.max(CLIMB * w.dt, 1.2 * Math.hypot(went.x, went.z));
    went.y = this.fallSpeed !== null ? 0 : Math.max(-climb, Math.min(climb, went.y));
    // A wall takes from what a push left it with what it takes from its way.
    if (holds !== 'nothing') {
      const got = Math.min(1, Math.max(0, (went.x * x + went.z * z) / (x * x + z * z)));
      if (got < 0.99) {
        this.leftX *= got;
        this.leftZ *= got;
        this.held = true;
      }
      this.pinned.met(w.footing);
    }
    this.move(t, went.x, went.y, went.z);
    return went;
  }

  /** The step's end: how fast it was, what carries on, whether it is back, and how it leans. */
  end(w: BumpWorld): void {
    const { at } = this;
    const t = w.curr().get(this.id);
    if (t === undefined) return;
    this.fly(w, t);
    this.wentX = this.movedX / w.dt;
    this.wentZ = this.movedZ / w.dt;
    this.told.goes(this.ownX + this.wentX, this.ownZ + this.wentZ, this.shape.ax, this.shape.az);
    if (this.pushed || this.aside) this.back.disturbed();
    else if (this.round) {
      // Whose own way leads on turns back once they are past; who is on their way back walks on.
      if (this.ownX !== 0 || this.ownZ !== 0) this.back.stands();
      else this.back.rounds();
    }
    if (!at.atHome) this.back.note(at.home[0] + at.off[0], at.home[2] + at.off[2], at.home[0], at.home[2]);
    if (this.returning) this.progress(w, t);
    this.waits = this.settings.returns && this.goesOn === 0 && this.away > (this.waits ? WAITS_UNTIL : WAITS_FROM);
    // One who lies there does not balance.
    if (this.off) this.sway.step(w.dt, 0, 0, 0, 0);
    else this.sway.step(w.dt, this.leftX, this.leftZ, this.past, this.facesBack(w.dt));
    this.told.bumps(this.shape.ax, this.shape.az);
    if (!this.aside) this.told.room = 0;
    this.pinned.endStep();
    this.legs.recover(w.dt, w.gravityY);
    this.clear();
    at.endStep();
  }

  /** Everything has moved: what its animators are told of its height. */
  tells(): void {
    this.told.height(this.air, this.rises, this.fallSpeed ?? 0);
  }

  /** Thrown up it rises and comes down again; one that falls by itself is only lifted here. */
  private fly(w: BumpWorld, t: TransformState): void {
    if (this.rises === 0 && this.air === 0) return;
    const up = this.rises * w.dt;
    this.rises += w.gravityY * w.dt;
    if (this.fallSpeed !== null) {
      if (up > 0) {
        // Where it belongs rises too, as it falls when it falls.
        this.stance.inward(vec, 0, up, 0);
        t.position[1] = t.position[1]! + vec[1]!;
        this.at.note(t.position as number[], false);
        this.stance.move(0, up, 0);
      }
      this.rises = Math.max(0, this.rises);
      return;
    }
    const air = Math.max(0, this.air + up);
    this.move(t, 0, air - this.air, 0);
    this.air = air;
    if (air === 0) this.rises = 0;
  }

  /** Whether the way back gets on, and whether it is done. */
  private progress(w: BumpWorld, t: TransformState): void {
    const { home, off } = this.at;
    const got = this.back.made(w.dt, home[0] + off[0], home[2] + off[2], home[0], home[2], this.held);
    if (got === 'blocked') this.goesOn = GOES_ON;
    if (got !== 'back') return;
    const fell = this.back.lost && this.fallSpeed !== null;
    this.back.reset();
    this.at.back(t.position as number[]);
    this.offX = this.offZ = 0;
    // It fell from there and found no way up: it stands where it stood.
    if (fell) {
      t.position[1] = this.height;
      this.at.start(t.position);
    }
    this.see(w, t);
  }

  /** rad to the left of the way it stands: a longer way back is walked facing it. */
  private facesBack(dt: number): number {
    const facing = this.face !== 0;
    if (!this.returning || this.away < (facing ? FACES_UNTIL : FACES_FROM)) return (this.face = 0);
    const { ax, az } = this.shape;
    const { movedX: x, movedZ: z } = this;
    // Held up it keeps facing the way it wants to go.
    if (Math.hypot(x, z) < 0.5 * this.back.speed * dt) return this.face;
    const to = Math.atan2(x * az - z * ax, x * ax + z * az);
    // The nearer way round from how it faces now.
    this.face = to + 2 * Math.PI * Math.round((this.face - to) / (2 * Math.PI));
    return this.face;
  }

  /** It and its object go on by (x, y, z) in the world. */
  private move(t: TransformState, x: number, y: number, z: number): void {
    if (x === 0 && y === 0 && z === 0) return;
    this.stance.move(x, y, z);
    this.offX += x;
    this.offZ += z;
    this.movedX += x;
    this.movedZ += z;
    this.stance.inward(vec, x, y, z);
    this.at.shift(t.position as number[], vec[0]!, vec[1]!, vec[2]!);
  }

  private clear(): void {
    this.wantX = this.wantZ = this.movedX = this.movedZ = this.past = 0;
    this.backX = this.backZ = 0;
    this.pushed = this.aside = this.round = this.held = false;
  }
}
