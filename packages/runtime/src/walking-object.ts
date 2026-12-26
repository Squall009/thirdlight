/**
 * One object of the running game that walks by itself (`walker`): its feet
 * find the way (`Walker` of `@thirdlight/nav`), and here they take the object
 * along, turned to where it goes and up and down with the floor.
 *
 * It goes on from wherever something else put it: a push, a throw, a script, a
 * lift it stands on. Staggering it walks the slower, in the air not at all.
 * Where no floor is known (over the ground of a world that is still loading,
 * on a moving deck) it goes straight on, and the physics world holds it.
 */
import { characterBodyOf, type WalkerSettings } from '@thirdlight/project-model';
import { NARROWEST, REACH, Walker, type Errand, type Floors, type Manner, type Neighbour, type Passages, type Point, type Surroundings } from '@thirdlight/nav';
import { quatMultiply } from '@thirdlight/shared';

import type { BumpBody } from './bump-body';
import type { Steering } from './character-moves';
import { rotateInto } from './geometry3';
import type { PlanShape } from './plan-shapes';
import { PlanStance, type StanceWorld } from './plan-stance';
import { hashSeed } from './random';
import type { TransformState } from './types-simulation';

/** m/s: how quickly its feet take a step up or down; and m up or down for each m along, so that a steep slope is no step. */
const CLIMB = 3;
const STEEP = 1.5;
/** m: put no further than this from the floor it stands on it. One further up (something that flies, an object whose origin is not at its feet) keeps its height over it. */
const STANDS = 0.3;
/** m/s: staggering this fast it has nothing of its own pace left. */
const STAGGERS = 1.2;
/** m/s: falling faster than this it has no ground under its feet. */
const FALLS = 1;
/** m: nearer than this it is where it was (the rounding of a position some kilometres out). */
const SAME = 1e-6;
/** m: put further off than this it does not walk on, it starts anew. */
const ELSEWHERE = 1;
/** m: the floors are read for somebody between these heights. */
const LOW = 0.3;
const HIGH = 8;

/** What those who walk ask of the running game. */
export interface WalkingWorld extends StanceWorld {
  /** The floors for a walker of a size, and the ways over them. */
  floors(radius: number, height: number): Floors;
  ask: (floors: Floors, ...way: Parameters<Surroundings['ask']>) => number;
  forget(id: number): void;
  /** The body of somebody who takes no part in what people do to each other (no player is near) stands where its object is. */
  shows(id: string): void;
  /** From now on it takes part. */
  joins(id: string): void;
  /** Those within so many metres of one of them (the answer is reused). */
  others(of: WalkingObject, within: number): readonly Neighbour[];
  /** Who goes first where there is no room for two. */
  readonly passages: Passages;
  /** Whether there is a physics world, which holds whoever is on no known floor. */
  readonly solid: boolean;
  /** m/s: how fast an object falls by itself (null: it does not). */
  fallSpeed(id: string): number | null;
  /** The models that turn to where an object goes face this way (rad about +Y; false: there are none). */
  lead(id: string, yaw: number): boolean;
}

const vec: number[] = [0, 0, 0];
const by: [number, number, number, number] = [0, 0, 0, 1];
const within = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));

export class WalkingObject {
  readonly stance: PlanStance;
  /** Null until something is asked of it. */
  walker: Walker | null = null;
  /** The floor has it at its height in this step. */
  onFloor = false;
  /** It has gone somewhere, or turned, by itself in this run. */
  moved = false;
  /** Where its patrol sent it last (null: it goes where a script sent it, or nowhere). */
  point: readonly number[] | null = null;
  /** m: how high over the floor its feet are (null: not known yet). */
  private height: number | null = null;
  /** Its feet are not on the height of the floor yet. */
  private climbs = false;
  private avoid: Errand['avoid'];
  private street: Surroundings | null = null;

  constructor(readonly id: string, readonly settings: WalkerSettings, readonly body: BumpBody | null) {
    // One who is no body stands on its origin, as big as an adult.
    const adult = characterBodyOf({});
    this.stance = body?.stance ?? new PlanStance(id, { ...adult, offset: [0, adult.height / 2, 0] });
  }

  get shape(): PlanShape {
    return this.stance.shape;
  }

  /** A run starts, or a save is loaded: nobody has sent it anywhere. */
  reset(): void {
    this.walker = this.point = this.height = null;
    this.moved = this.climbs = this.onFloor = false;
    this.avoid = undefined;
  }

  // ---- what it is told ----------------------------------------------------------------------

  /** The point of the world its feet are at when its object is at `to` (as its transform `t` is given), turned as it is. */
  placeOf(w: WalkingWorld, t: TransformState, to: readonly number[]): Point {
    this.seen(w, true);
    const { x, z, low } = this.shape;
    this.stance.outward(vec, to[0]! - t.position[0]!, to[1]! - t.position[1]!, to[2]! - t.position[2]!);
    return { x: x + vec[0]!, y: low + vec[1]!, z: z + vec[2]! };
  }

  /** The way it faces now (rad about +Y). */
  facing(w: WalkingWorld): number {
    this.seen(w, false);
    return w.facing(this.id) ?? Math.atan2(this.shape.ax, this.shape.az);
  }

  /** It is turned (or the models that turn to where it goes are) to face a way (rad about +Y). */
  faces(w: WalkingWorld, yaw: number): void {
    const t = w.curr().get(this.id);
    if (t === undefined || w.lead(this.id, yaw)) return;
    this.look(w, true);
    this.turn(t, yaw - Math.atan2(this.shape.ax, this.shape.az));
  }

  /** It goes to a point of the world, at `fast` m/s. */
  send(w: WalkingWorld, to: Point, fast: number, near: number, on = false): void {
    const walker = this.up(w);
    walker.send({ to, fast, within: near, ...(on ? { on } : {}), ...(this.avoid !== undefined ? { avoid: this.avoid } : {}) }, this.street!);
  }

  stop(): void {
    this.point = null;
    this.walker?.stop(this.street!);
  }

  face(w: WalkingWorld, at: { readonly x: number; readonly z: number } | null): void {
    if (at !== null || this.walker !== null) this.up(w).facing = at;
  }

  /** Ground it goes round from its next way on. */
  goesRound(avoid: NonNullable<Errand['avoid']>): void {
    this.avoid = avoid.length > 0 ? avoid : undefined;
    const errand = this.walker?.errand;
    if (errand != null) this.walker!.errand = { to: errand.to, fast: errand.fast, within: errand.within, ...(errand.on === true ? { on: true } : {}), ...(this.avoid !== undefined ? { avoid: this.avoid } : {}) };
  }

  /** Something is asked of it for the first time in this run. */
  private up(w: WalkingWorld): Walker {
    if (this.walker !== null) return this.walker;
    this.seen(w, true);
    const { radius, half, low, high } = this.shape;
    const { acceleration, turnSpeed, avoids } = this.settings;
    // Something long turns within a round as wide as half of it is long.
    const wide = within(Math.hypot(radius, half / 2), NARROWEST, REACH);
    const manner: Manner = { radius: wide, gains: acceleration, turns: (turnSpeed * Math.PI) / 180, minds: avoids };
    const floors = w.floors(wide, within(high - low, LOW, HIGH));
    this.street = { ask: (request, done) => w.ask(floors, request, done), forget: (id) => w.forget(id), others: (_, near) => w.others(this, near), passages: w.passages };
    // Not everybody looks round in the same step; who does when is the same in every run.
    this.walker = new Walker(manner, floors, hashSeed(this.id)[0] / 2 ** 32);
    return this.walker;
  }

  // ---- a step --------------------------------------------------------------------------------

  /** Whether nothing goes on with it. */
  get rests(): boolean {
    return this.walker === null || (this.walker.rests && !this.climbs);
  }

  /** It does not walk in this step: something else has it. */
  holds(): void {
    this.onFloor = false;
    if (this.walker !== null) this.walker.vx = this.walker.vz = 0;
  }

  /** A step. True: it has just arrived; false: it is held up from now on; null: neither. */
  step(w: WalkingWorld): boolean | null {
    const { walker } = this;
    const t = w.curr().get(this.id);
    if (walker === null || t === undefined) return null;
    if (this.inAir(w)) {
      this.holds();
      return null;
    }
    this.onFloor = false;
    const faced = this.facing(w);
    this.stand(w, walker);
    walker.yaw = faced;
    const news = walker.step(w.dt, this.street!, this.steady());
    if (this.goes(walker)) this.go(w, t, walker);
    if (walker.yaw !== faced) this.moved = true;
    if (!w.lead(this.id, walker.yaw) && walker.yaw !== faced) this.turn(t, walker.yaw - faced);
    return news;
  }

  /** Whether its feet carry it, or may: who has arrived only turns, and goes back there when pushed away. */
  private goes(walker: Walker): boolean {
    return walker.speed > 0 || this.climbs || (walker.errand !== null && walker.status !== 'arrived');
  }

  private look(w: WalkingWorld, put: boolean): void {
    const t = w.curr().get(this.id);
    if (t !== undefined) this.stance.look(w, t, put);
  }

  /** Its shape is where its object is. A body that takes part in what people do to each other is looked after there. */
  private seen(w: WalkingWorld, put: boolean): void {
    if (this.body === null) this.look(w, put);
    else if (!this.body.near) w.shows(this.id);
  }

  private inAir(w: WalkingWorld): boolean {
    const { body } = this;
    return (body !== null && (body.air > 0 || body.rises > 0)) || (w.fallSpeed(this.id) ?? 0) > FALLS;
  }

  /** How much of its pace is its own (0 to 1). */
  private steady(): number {
    return this.body === null ? 1 : Math.max(0, 1 - Math.hypot(this.body.leftX, this.body.leftZ) / STAGGERS);
  }

  /** Its feet are where it is. */
  private stand(w: WalkingWorld, walker: Walker): void {
    const { feet } = walker;
    const { x, z, low } = this.shape;
    if (!this.goes(walker)) {
      // Who only turns needs no floor.
      feet.x = x;
      feet.z = z;
      return;
    }
    const off = Math.hypot(feet.x - x, feet.z - z);
    if (off < SAME && feet.stands) return;
    if (off > ELSEWHERE) walker.displaced(this.street!);
    const falls = w.fallSpeed(this.id) !== null;
    this.height ??= falls ? 0 : this.over(walker);
    // From over the floor it comes down on it. Who falls by themselves does that alone, and may rest on what is no floor: on a deck that moves.
    feet.put(x, low - (this.height ?? 0), z, falls ? STANDS : Infinity);
  }

  private over(walker: Walker): number | null {
    const { x, z, low } = this.shape;
    const floor = walker.feet.floorAt(x, low, z);
    if (floor === null) return null;
    return Math.abs(low - floor) <= STANDS ? 0 : low - floor;
  }

  /** The object goes where its feet are. */
  private go(w: WalkingWorld, t: TransformState, walker: Walker): void {
    const { feet } = walker;
    const { shape: s, body } = this;
    const [dx, dz] = [feet.x - s.x, feet.z - s.z];
    let dy = 0;
    this.climbs = false;
    if (feet.stands) {
      const up = feet.y + (this.height ?? 0) - s.low;
      const most = Math.max(CLIMB * w.dt, STEEP * Math.hypot(dx, dz));
      dy = within(up, -most, most);
      this.climbs = Math.abs(up - dy) > SAME;
      this.onFloor = true;
    }
    if (dx !== 0 || dz !== 0) this.moved = true;
    if (body === null) {
      this.stance.inward(vec, dx, dy, dz);
      for (let k = 0; k < 3; k += 1) t.position[k]! += vec[k]!;
    } else if (feet.stands || !w.solid) body.stride(t, dx, dy, dz);
    else {
      // On no known floor the world has to hold it, as somebody who is pushed.
      w.joins(this.id);
      body.stride(t, 0, 0, 0);
      body.step(dx, dz);
    }
  }

  /** The object itself turns, by an angle about the upright of the world. */
  private turn(t: TransformState, angle: number): void {
    const up = this.stance.upright;
    if (up === null) [vec[0], vec[1], vec[2]] = [0, 1, 0];
    else rotateInto(vec, -up[0]!, -up[1]!, -up[2]!, up[3]!, 0, 1, 0);
    const s = Math.sin(angle / 2);
    for (let k = 0; k < 3; k += 1) by[k] = vec[k]! * s;
    by[3] = Math.cos(angle / 2);
    const q = t.rotation as [number, number, number, number];
    quatMultiply(by, q, q);
    const long = Math.hypot(q[0], q[1], q[2], q[3]);
    for (let k = 0; k < 4; k += 1) q[k]! /= long;
  }

  // ---- what others ask -------------------------------------------------------------------------

  /** Whether it is on its way and looks out for others. */
  get minds(): boolean {
    return this.settings.avoids && this.walker?.walks === true;
  }

  /** Where it is taking itself (null: it is not). */
  steering(): Steering | null {
    const { walker } = this;
    if (walker === null || walker.rests) return null;
    const { gains, turns } = walker.manner;
    return { vx: walker.vx, vz: walker.vz, toX: walker.toX, toZ: walker.toZ, acceleration: gains, deceleration: gains, turn: walker.turn, turnSpeed: turns, stopsIn: walker.stopsIn };
  }
}
