/**
 * The loose bodies of the running game (objects with a `physicsBody`): what
 * passes between the physics port, which moves them, and the game, which
 * shows, hears and pushes them.
 *
 * - **Each step.** Before its sweep a player character meets the bodies round
 *   it (`meet`), and before the world's step the bodies are told who else is
 *   among them and what fluid is round each (`beforePhysics`). After it every
 *   body that moved is written to its object's transform, what the bodies did
 *   to people and animals is passed on, and what knocked a body becomes an
 *   `impact` event, for the body and for what it met (a wall has no body to
 *   say so itself).
 * - **Under a parent.** A body moves in the world, never with its parent. Its
 *   object's transform is local, so it is worked out anew from where the body
 *   is whenever the parent moved (`settle`).
 * - **Over ground that is not loaded** a body stands still with the motion it
 *   had, like every body the engine moves (`body-suspension.ts`); a body
 *   lying across a border waits for the ground under all of it.
 * - **Far from everybody who plays** a body that moves goes on for a while
 *   (`GOES_ON`). Then it lies where it is, still in the world, until somebody
 *   comes near, and goes on as it was; what touches it moves it all the same.
 * - **A level may have thousands** over kilometres. In a step only those that
 *   move are looked at. Whether ground came or went under the others, and
 *   whether somebody came near them, is asked some times a second (`LOOKS`),
 *   of all of them in the same step: one crate let go before those under it
 *   would bring the heap down. Whether the water rose or fell round one that
 *   lies still is asked near somebody only.
 * - **A run starts** with each body where its object is, at rest.
 * - **A save** keeps the bodies physics has moved: where each is, how it lies
 *   and how it moves. Loading one puts the others back where they started; a
 *   body whose object is not in the game yet (its scene loads, a copy is
 *   spawned) takes its place once it is.
 *
 * Which bodies are loose at a time is the collider system's to say
 * (`ColliderSystem.loose`): one a script or a timeline moves is not.
 */
import { isPlainObject, quatMultiply } from '@thirdlight/shared';

import { finiteVec, xyz, xyzw, type V3 } from './geometry3';
import type { NearPlayers } from './near-players';
import { ParentFrame, through } from './parent-frame';
import type { PhysicsPort3D, PhysicsQuat, PhysicsVec3 } from './ports';
import type { BodyMeeting3D, Bystander3D, BystanderShove3D, CharacterPush3D, FluidAt3D, LedCharacter3D, LooseBodies3D, LooseBodyState3D } from './ports-bodies';
import type { ImpactEventRecord } from './types-behavior';
import type { TransformState } from './types-simulation';
import { worldTransformOf } from './world-transform';

/** The ground that is loaded round those who play (`voxel-ground.ts`). */
export interface LoadedGround {
  /** Whether any is loaded as they go: the rest of a level is there from the start. */
  readonly active: boolean;
  /** m: how far from them it is worth asking for. */
  readonly collisionReach: number;
  loadedAt(x: number, z: number, y?: number): boolean;
  /** Whether fine ground replaced a coarse floor anywhere in this step, and where that puts a body with its lowest point there (null: it stays). */
  readonly handsOver: boolean;
  riseAt(x: number, y: number, z: number): number | null;
}

/** What the loose bodies read from the runtime and tell it. */
export interface LooseBodyHost {
  readonly hz: number;
  readonly physics3d: PhysicsPort3D | undefined;
  readonly nearby: NearPlayers;
  readonly ground: LoadedGround;
  /** A body waits for its ground from now on, or no longer does. */
  waits(id: string, waits: boolean): void;
  /** The live transforms (the runtime may swap the map), and those the step began with. */
  curr(): ReadonlyMap<string, TransformState>;
  prev(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
  /** The bodies nothing but physics moves now, by id. */
  loose(): readonly string[];
  /** The bodies another machine moves. */
  led(): readonly string[];
  /** How far a body reaches from its position (m), and the box round it lying as `rotation` says. */
  reachOf(id: string): number;
  boxOf(id: string, rotation: readonly number[]): { readonly min: readonly number[]; readonly max: readonly number[] } | null;
  /** Whether a body lies as it was placed until something touches it. */
  startsAsleep(id: string): boolean;
  /** The first player's object: the port's character without a name. */
  firstPlayer(): string | undefined;
  /** The people and animals among the bodies in the coming step. */
  bystanders(): readonly Bystander3D[];
  /** What the bodies did to one of them: the impact it was (null: none). */
  shoved(id: string, shove: BystanderShove3D): ImpactEventRecord | null;
  /** The fluids round the bodies in the coming step (null: there are none); `speedOf`: how fast a body goes up or down (m/s). */
  fluids(speedOf: (id: string) => number): FluidAt3D | null;
  /** An object is no loose body any more: it left the game, or something else moves it now. */
  dropped(id: string): void;
  /** An impact with a body of `weight` kg, as what the body met tells it (somebody feels it by their own weight; null: they do not tell it). */
  struck(e: ImpactEventRecord, weight: number): ImpactEventRecord | null;
  stepIndex(): number;
  /** The impacts of a step, in the order the bodies stand in. */
  impacts(list: readonly ImpactEventRecord[]): void;
}

/** A body as a save keeps it (world; the motion absent: it lies still). */
export interface SavedBody {
  readonly position: readonly number[];
  readonly rotation: readonly number[];
  readonly velocity?: readonly number[];
  readonly spin?: readonly number[];
}
export type BodiesSave = Readonly<Record<string, SavedBody>>;

/** m: how thick a line up from the ground is, to a query. */
const LINE = 0.02;
/** 1/s: how often those that lie still are asked about (at 100 m/s a player goes 7 m meanwhile, and the ground behind stays loaded for 8). */
const LOOKS = 15;
/** s: how long a body in motion goes on where nobody is near: what was thrown lands, what rolls down a hill comes to rest. */
const GOES_ON = 20;
/** 1/s: how often one that lies still near somebody looks whether the water round it rose or fell. */
const DIPS = 4;

/** The bodies under one parent, and where it was when their transforms were worked out last. */
interface Group {
  readonly parent: string;
  readonly frame: ParentFrame;
  readonly bodies: Set<Loose>;
}

/** What is kept of a body between steps. */
interface Loose {
  readonly id: string;
  /** Where it is, and how far it reaches from there (m, world). */
  x: number;
  y: number;
  z: number;
  reach: number;
  /** Its ground is not loaded: it is out of the world for as long. */
  waits: boolean;
  /** It lies where nobody is near, and goes on like this once somebody is (null: it goes its way). */
  later: Pick<LooseBodyState3D, 'velocity' | 'spin'> | null;
  /** The step it moved in last, and the one up to which it goes on where nobody is near. */
  movedAt: number;
  until: number;
  group: Group | null;
}

export class LooseBodySystem {
  /** The bodies, and the list of the collider system they are the bodies of. */
  private readonly all = new Map<string, Loose>();
  private listed: readonly string[] | null = null;
  /** Those that moved in the last step, and those that came since. */
  private readonly going: Loose[] = [];
  /** Those that lie still near somebody where a fluid may be, and those of them whose turn it is in the step. */
  private readonly still: string[] = [];
  private readonly turn: string[] = [];
  private readonly groups = new Map<string, Group>();
  private steps = 0;
  /** Whether ground was loaded as the players went in the last step. */
  private loads = false;
  /** The bodies physics has moved since the run began, and where each was before (what a save keeps, and what loading one puts back). */
  private readonly starts = new Map<string, LooseBodyState3D>();
  /** A loaded save's bodies that are not in the game yet. */
  private readonly awaited = new Map<string, SavedBody>();
  private readonly parentOf = (id: string): string | null | undefined => this.host.parentOf(id);

  constructor(private readonly host: LooseBodyHost) {}

  private get bodies(): LooseBodies3D | undefined {
    return this.host.physics3d?.bodies;
  }

  // ---- which there are --------------------------------------------------------------------

  /** A run starts (before the physics world is made anew): each body where its object is, at rest. */
  startRun(): void {
    this.gone(this.all.keys());
    this.starts.clear();
    this.awaited.clear();
    const bodies = this.bodies;
    if (bodies === undefined) return;
    for (const id of this.host.loose()) {
      const w = worldTransformOf(id, this.host.curr(), this.parentOf);
      if (w !== undefined) bodies.startAt(id, xyz(w.position), xyzw(w.rotation));
    }
  }

  /** Objects left the game. */
  forget(ids: Iterable<string>): void {
    const those = [...ids];
    this.gone(those);
    for (const id of those) {
      this.starts.delete(id);
      this.host.dropped(id);
    }
  }

  /** The bodies of these objects left the world: one that comes back is another, at rest where its object is then. */
  gone(ids: Iterable<string>): void {
    for (const id of ids) {
      const one = this.all.get(id);
      if (one === undefined) continue;
      this.drop(one);
      this.listed = null;
    }
  }

  /** Bodies were made anew (their parts changed, a timeline let one go). */
  remade(): void {
    this.list();
  }

  /** Those there are now. */
  private list(): void {
    const { bodies, host } = this;
    const now = host.loose();
    if (bodies === undefined || now === this.listed) return;
    this.listed = now;
    const here = new Set(now);
    for (const one of this.all.values()) if (!here.has(one.id)) this.drop(one);
    for (const id of now) {
      const one = this.all.get(id);
      if (one === undefined) {
        this.take(bodies, id);
        continue;
      }
      one.reach = host.reachOf(id);
      // One made anew is in the world: if it waited for its ground, it still does.
      if (one.waits) bodies.suspend(id, true);
    }
  }

  private take(bodies: LooseBodies3D, id: string): void {
    const at = bodies.state(id)?.position;
    if (at === undefined) return;
    const one: Loose = { id, x: at.x, y: at.y, z: at.z, reach: this.host.reachOf(id), waits: false, later: null, movedAt: this.steps, until: this.steps + this.goesOnFor, group: null };
    // Where its parent is before anything moves it.
    one.group = this.groupOf(one);
    this.all.set(id, one);
    this.going.push(one);
  }

  private drop(one: Loose): void {
    if (one.waits) this.host.waits(one.id, false);
    this.host.dropped(one.id);
    one.group?.bodies.delete(one);
    if (one.group?.bodies.size === 0) this.groups.delete(one.group.parent);
    this.all.delete(one.id);
  }

  /** Those under one's parent, with it among them (null: it has none, or one that is not loaded). */
  private groupOf(one: Loose): Group | null {
    const parent = this.parentOf(one.id);
    if (parent === null || parent === undefined) return null;
    let group = this.groups.get(parent);
    if (group === undefined) {
      const frame = ParentFrame.of(one.id, this.host.curr(), this.parentOf);
      if (frame === null) return null;
      group = { parent, frame, bodies: new Set() };
      this.groups.set(parent, group);
    }
    group.bodies.add(one);
    return group;
  }

  private of(id: string): Loose | undefined {
    if (!this.all.has(id)) this.list();
    return this.all.get(id);
  }

  // ---- the step ---------------------------------------------------------------------------

  private get goesOnFor(): number {
    return GOES_ON * this.host.hz;
  }

  /** The step boundary, once the ground was loaded further and it is known where everybody who plays is. */
  beginStep(): void {
    const { bodies, all } = this;
    if (bodies === undefined) return;
    this.list();
    if (this.awaited.size > 0) this.takePlaces();
    this.steps += 1;
    const { ground, nearby, hz } = this.host;
    const { active } = ground;
    if (all.size > 0) {
      // Somebody is somewhere else at once: so are the ground and what is near.
      const every = this.steps % Math.max(1, Math.round(hz / LOOKS)) === 0 || nearby.share === 1 || active !== this.loads;
      const reach = active ? ground.collisionReach : Infinity;
      if (every) this.still.length = 0;
      for (const one of every ? all.values() : this.going) {
        // One that waits far from everybody has no ground yet.
        if ((active || one.waits) && (!one.waits || nearby.within(one.x, one.z, reach + one.reach))) this.waits(bodies, one, active && !this.grounded(one));
        if (!every || one.waits) continue;
        this.goesOrLies(bodies, one);
        if (active && one.movedAt < this.steps - 1 && nearby.has(one.x, one.z, one.reach)) this.still.push(one.id);
      }
      if (active && ground.handsOver) for (const one of all.values()) if (!one.waits) this.rise(bodies, one);
    }
    this.loads = active;
    this.going.length = 0;
  }

  /** Whether the ground under a body is loaded: under its middle and, for one across a border, under the corners round it. */
  private grounded(one: Loose): boolean {
    const { ground } = this.host;
    const { x, y, z, reach } = one;
    return ground.loadedAt(x, z, y) && CORNERS.every(([dx, dz]) => ground.loadedAt(x + dx * reach, z + dz * reach, y));
  }

  /** A body is held where it is for as long as its ground is not loaded. */
  private waits(bodies: LooseBodies3D, one: Loose, waits: boolean): void {
    if (waits === one.waits) return;
    one.waits = waits;
    bodies.suspend(one.id, waits);
    this.host.waits(one.id, waits);
  }

  /** Where nobody is near, a body goes on for a while only. */
  private goesOrLies(bodies: LooseBodies3D, one: Loose): void {
    const { nearby } = this.host;
    if (one.later !== null) {
      if (nearby.has(one.x, one.z, one.reach)) this.goesOn(one);
      return;
    }
    if (nearby.keeps(one.x, one.z, one.reach)) one.until = this.steps + this.goesOnFor;
    else if (one.movedAt === this.steps - 1 && one.until <= this.steps) {
      const { velocity, spin } = bodies.state(one.id)!;
      one.later = { velocity, spin };
      bodies.rest(one.id);
    }
  }

  /** A body goes on as it was, for a while at least. */
  private goesOn(one: Loose | undefined): void {
    if (one === undefined) return;
    one.until = this.steps + this.goesOnFor;
    const { later } = one;
    one.later = null;
    if (later !== null) this.bodies?.setVelocity(one.id, later.velocity, later.spin);
  }

  /** Where the fine ground replaced a coarse floor under a body, the body is put on it. */
  private rise(bodies: LooseBodies3D, one: Loose): void {
    const s = bodies.state(one.id);
    const low = s === undefined ? undefined : this.host.boxOf(one.id, [s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w])?.min[1];
    if (s === undefined || low === undefined) return;
    const top = this.host.ground.riseAt(s.position.x, s.position.y + low, s.position.z);
    if (top !== null) this.restore(one.id, { ...s, position: { x: s.position.x, y: top - low, z: s.position.z }, asleep: false });
  }

  /** A character is about to make `move`: what the bodies round it do to it (null: the game has none; `led`: how it went, where another machine moves it). */
  meet(move: Readonly<PhysicsVec3>, push: CharacterPush3D, portId: string | undefined, led?: LedCharacter3D): BodyMeeting3D | null {
    const bodies = this.bodies;
    return bodies === undefined || bodies.count === 0 ? null : bodies.meet(move, push, portId, led);
  }

  /** The physics world is about to step: who is among the bodies, and what they float in. */
  beforePhysics(): void {
    const bodies = this.bodies;
    const led = this.host.led();
    const none = bodies === undefined || bodies.count === 0;
    if (none && led.length === 0) return;
    const fluids = this.host.fluids(this.climbs);
    if (fluids !== null) for (const id of led) if (this.went(id).some((m) => m !== 0)) this.wades(id, fluids);
    if (none) return;
    bodies.among(this.host.bystanders());
    // Of those that lie still a few in each step.
    const { still, turn } = this;
    const turns = Math.max(1, Math.round(this.host.hz / DIPS));
    turn.length = 0;
    for (let i = this.steps % turns; i < still.length; i += turns) turn.push(still[i]!);
    bodies.afloat(fluids, turn);
  }

  /** A body another machine moves is in a fluid or not: it floats there, here it splashes and leaves its wake. */
  private wades(id: string, fluids: FluidAt3D): void {
    const w = worldTransformOf(id, this.host.curr(), this.parentOf);
    const box = w === undefined ? null : this.host.boxOf(id, w.rotation);
    if (w === undefined || box === null) return;
    const [x, y, z] = [0, 1, 2].map((k) => w.position[k]! + (box.min[k]! + box.max[k]!) / 2) as [number, number, number];
    fluids(id, { x, y, z }, w.position[1]! + box.min[1]!, this.host.reachOf(id));
  }

  /** m a body another machine moves came along in the step. */
  private went(id: string): readonly number[] {
    const was = this.host.prev().get(id)?.position;
    return this.host.curr().get(id)?.position.map((v, k) => v - (was?.[k] ?? v)) ?? [0, 0, 0];
  }

  /** m/s a body goes up (below 0: down). */
  private readonly climbs = (id: string): number => this.state(id)?.velocity.y ?? this.went(id)[1]! * this.host.hz;

  /** The physics world stepped: the bodies that moved are written to their objects, what they did to people is passed on, their knocks are told. */
  afterPhysics(): void {
    const bodies = this.bodies;
    if (bodies === undefined || bodies.count === 0) return;
    const list: ImpactEventRecord[] = [];
    const knocks = bodies.afterStep(this.moved, (id, shove) => {
      const impact = this.host.shoved(id, shove);
      if (impact !== null) list.push(impact);
    });
    if (knocks.length === 0 && list.length === 0) return;
    const stepIndex = this.host.stepIndex();
    for (const k of knocks) {
      const other = k.other ?? (k.character ? (this.host.firstPlayer() ?? '') : '');
      const n = k.normal;
      const e = { type: 'impact' as const, speed: k.speed, point: Object.freeze([k.point.x, k.point.y, k.point.z] as const), stepIndex };
      list.push({ ...e, entity: k.entityId, other, normal: Object.freeze([n.x, n.y, n.z] as const) });
      // Another body tells of its own knock; anything else hears of this one.
      if (!this.host.curr().has(other) || bodies.mass(other) !== undefined) continue;
      const theirs = this.host.struck({ ...e, entity: other, other: k.entityId, normal: Object.freeze([-n.x, -n.y, -n.z] as const) }, bodies.mass(k.entityId)!);
      if (theirs !== null) list.push(theirs);
    }
    this.host.impacts(list);
  }

  private readonly moved = (id: string, position: Readonly<PhysicsVec3>, rotation: Readonly<PhysicsQuat>): void => {
    const one = this.of(id);
    if (one === undefined) return;
    if (one.later !== null) {
      // It lies where it was laid down, or something touched it there.
      if (this.bodies?.state(id)?.asleep === true) return;
      one.later = null;
    }
    if (!this.starts.has(id)) {
      // Its object still is where it started.
      const w = worldTransformOf(id, this.host.curr(), this.parentOf);
      if (w !== undefined) this.starts.set(id, { position: xyz(w.position), rotation: xyzw(w.rotation), velocity: xyz(ZERO), spin: xyz(ZERO), asleep: this.host.startsAsleep(id) });
    }
    if (one.movedAt < this.steps - 1) one.until = this.steps + this.goesOnFor;
    if (one.movedAt < this.steps) this.going.push(one);
    one.movedAt = this.steps;
    one.x = position.x;
    one.y = position.y;
    one.z = position.z;
    this.write(one, position, rotation);
  };

  /** The end of a step: a body whose parent moved stays where it is in the world. */
  settle(mirror?: ReadonlyMap<string, TransformState> | null): void {
    for (const { frame, bodies } of this.groups.values()) {
      if (!frame.follow(this.host.curr(), this.parentOf)) continue;
      for (const one of bodies) {
        const s = this.bodies?.state(one.id);
        if (s === undefined) continue;
        this.write(one, s.position, s.rotation);
        const own = this.host.curr().get(one.id);
        const kept = mirror?.get(one.id);
        if (own === undefined || kept === undefined) continue;
        for (let k = 0; k < 3; k += 1) kept.position[k] = own.position[k]!;
        for (let k = 0; k < 4; k += 1) kept.rotation[k] = own.rotation[k]!;
      }
    }
  }

  // ---- transforms --------------------------------------------------------------------------

  /** Where a body is, as its object's transform. */
  private write(one: Loose, p: Readonly<PhysicsVec3>, q: Readonly<PhysicsQuat>): void {
    const t = this.host.curr().get(one.id);
    if (t === undefined) return;
    const f = (one.group ??= this.groupOf(one))?.frame;
    if (f === undefined) {
      t.position[0] = p.x;
      t.position[1] = p.y;
      t.position[2] = p.z;
      t.rotation[0] = q.x;
      t.rotation[1] = q.y;
      t.rotation[2] = q.z;
      t.rotation[3] = q.w;
      return;
    }
    through(t.position as number[], f.inverse, p.x, p.y, p.z, 1);
    const r = quatMultiply([-f.rotation[0]!, -f.rotation[1]!, -f.rotation[2]!, f.rotation[3]!], [q.x, q.y, q.z, q.w]);
    for (let k = 0; k < 4; k += 1) t.rotation[k] = r[k]!;
  }

  // ---- what scripts and saves do with a body --------------------------------------------------

  /** Where a body is and how it moves, or will once it goes on (undefined: no loose body). */
  state(id: string): LooseBodyState3D | undefined {
    const s = this.bodies?.state(id);
    const later = this.all.get(id)?.later ?? null;
    return s === undefined || later === null ? s : { ...s, ...later, asleep: false };
  }

  /** The bodies that may reach to within `radius` metres of a place, by id. */
  within(at: readonly number[], radius: number): string[] {
    const [x, y, z] = [at[0]!, at[1]!, at[2]!];
    const out: string[] = [];
    for (const one of this.all.values()) if (Math.hypot(one.x - x, one.y - y, one.z - z) <= radius + one.reach) out.push(one.id);
    return out.sort();
  }

  /** How far a body goes in `seconds` at a place of the world, moving and turning as it does now (null: no loose body). */
  motionAt(id: string, at: V3, seconds: number): V3 | null {
    const s = this.state(id);
    if (s === undefined) return null;
    const [x, y, z] = [at[0] - s.position.x, at[1] - s.position.y, at[2] - s.position.z];
    const { velocity: v, spin: w } = s;
    return [(v.x + w.y * z - w.z * y) * seconds, (v.y + w.z * x - w.x * z) * seconds, (v.z + w.x * y - w.y * x) * seconds];
  }

  /** Whether physics alone moves an object now. */
  has(id: string): boolean {
    return this.weightOf(id) !== undefined;
  }

  /** kg (undefined: no loose body). */
  weightOf(id: string): number | undefined {
    return this.bodies?.mass(id);
  }

  /** Whether a body stands over the point (x, z) of the ground, anywhere from `low` to `high`. */
  covers(id: string, x: number, z: number, low: number, high: number): boolean {
    const half = (high - low) / 2;
    const there = this.host.physics3d?.overlap?.({ type: 'cylinder', radius: LINE, halfHeight: half }, { x, y: low + half, z }, undefined, { accept: (e) => e === id });
    return there !== undefined && there.length > 0;
  }

  push(id: string, impulse: Readonly<PhysicsVec3>, at?: Readonly<PhysicsVec3>): boolean {
    this.goesOn(this.of(id));
    return this.bodies?.push(id, impulse, at) === true;
  }

  setVelocity(id: string, velocity: Readonly<PhysicsVec3>, spin?: Readonly<PhysicsVec3>): boolean {
    this.goesOn(this.of(id));
    return this.bodies?.setVelocity(id, velocity, spin) === true;
  }

  /** A body put into a state: its object is there at once. */
  restore(id: string, state: LooseBodyState3D): boolean {
    const one = this.of(id);
    if (one === undefined || this.bodies?.restore(id, state) !== true) return false;
    one.later = null;
    one.until = this.steps + this.goesOnFor;
    // It is back in the world: whether it waits for its ground is found out at the next boundary.
    if (one.waits) this.host.waits(id, false);
    one.waits = false;
    // As the port has it (a body on a plane is put on it).
    const now = this.bodies.state(id)!;
    this.moved(id, now.position, now.rotation);
    return true;
  }

  /** The bodies physics has moved, for a save (null: none; those a loaded save named that are still to come included). */
  saveState(): BodiesSave | null {
    this.list();
    const out: Record<string, SavedBody> = {};
    for (const id of [...new Set([...this.starts.keys(), ...this.awaited.keys()])].sort()) {
      const s = this.all.has(id) ? this.state(id) : undefined;
      if (s === undefined) {
        if (this.awaited.has(id)) out[id] = this.awaited.get(id)!;
        continue;
      }
      const { position: p, rotation: r, velocity: v, spin: w } = s;
      out[id] = { position: [p.x, p.y, p.z], rotation: [r.x, r.y, r.z, r.w], ...(s.asleep ? {} : { velocity: [v.x, v.y, v.z], spin: [w.x, w.y, w.z] }) };
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  /** A save's bodies take their places (checked with `bodiesSaveProblem`), every other one goes back to where it started. */
  restoreState(saved: BodiesSave | undefined): void {
    this.list();
    this.awaited.clear();
    for (const [id, s] of Object.entries(saved ?? {})) this.awaited.set(id, s);
    for (const [id, start] of [...this.starts]) if (!this.awaited.has(id)) this.restore(id, start);
    this.takePlaces();
  }

  private takePlaces(): void {
    for (const [id, s] of this.awaited) {
      if (!this.all.has(id)) continue;
      this.awaited.delete(id);
      const still = s.velocity === undefined;
      this.restore(id, { position: xyz(s.position), rotation: xyzw(s.rotation), velocity: xyz(s.velocity ?? ZERO), spin: xyz(s.spin ?? ZERO), asleep: still });
    }
  }
}

/** Why a save's bodies cannot be read (null: they can). */
export function bodiesSaveProblem(v: unknown): string | null {
  if (!isPlainObject(v)) return 'the bodies of a save map objects to where they are';
  for (const [id, b] of Object.entries(v)) {
    const at = `the body of "${id.slice(0, 64)}"`;
    if (!isPlainObject(b)) return `${at} is not an object`;
    if (!finiteVec(b['position'], 3)) return `${at}: position is [x, y, z]`;
    if (!finiteVec(b['rotation'], 4) || Math.abs(Math.hypot(...b['rotation']) - 1) > 1e-3) return `${at}: rotation is a quaternion [x, y, z, w]`;
    if (b['velocity'] !== undefined && !finiteVec(b['velocity'], 3)) return `${at}: velocity is [x, y, z]`;
    if (b['spin'] !== undefined && !finiteVec(b['spin'], 3)) return `${at}: spin is [x, y, z]`;
  }
  return null;
}

/** The corners round a body (each a unit of its reach away). */
const CORNERS: readonly (readonly [number, number])[] = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, z]) => [x! * Math.SQRT1_2, z! * Math.SQRT1_2] as const);

const ZERO: readonly number[] = Object.freeze([0, 0, 0]);
