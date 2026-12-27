/**
 * The people and animals of the running game that can be bumped into (objects
 * with a `characterBody`), and what a step does with them.
 *
 * - **A player moves** (`meet`, before its sweep): it pushes aside whoever is
 *   in its way, and what they do not make room for is taken from its move. The
 *   physics world does not hold it at them: their colliders yield
 *   (`StaticColliderSpec3D.yields`).
 * - **What moves them writes their place** without knowing of any push. A
 *   patrol and a mover hand it in (`place`), a script's and a server's is
 *   found out from what they wrote (`noteWrites`); the push stays on top
 *   (`standing.ts`). A path waits for one who was pushed off it (`waits`).
 *   While a timeline moves somebody, nothing else does.
 * - **Loose bodies** (crates, barrels) meet them in the physics world's step,
 *   which is told who is there (`bystanders`) and says what was done to them
 *   (`shoved`; `loose-contacts.ts`).
 * - **The step ends** (`settle`): pushes carry on and fade, people make room,
 *   walk back, and are kept apart from the players and from each other. Each
 *   is moved once, as far as the world lets it.
 * - **What is drawn** leans with the push (`leaning`); the simulation stays
 *   upright. Their animators are told how they move (`feeds`).
 * - **A bump** is an `impact` event for both sides.
 *
 * Only who is near a player or a view takes part, or whom a push still has
 * going (`near-players.ts`): somebody far away goes their own way through
 * everybody else, and costs a look now and then. What is asked of them (how
 * they go, where they stand) is worked out for whoever asks. Near a player
 * somebody nothing happens to costs a look at their transform.
 *
 * Everything goes by id or along x, never by chance, so a run repeats itself.
 */
import { characterBodyOf, impactSoundOf, type ImpactSound } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import type { BodyFeeds } from './animator-system';
import type { SuspensionCandidates } from './body-suspension';
import { BumpBody, type BumpWorld } from './bump-body';
import { BumpContacts, type Bumper } from './bump-contacts';
import { goingOf } from './bump-going';
import type { BumpTold } from './bump-told';
import { Footing } from './footing';
import { finiteVec } from './geometry3';
import { LooseContacts, type LooseBodiesAsked } from './loose-contacts';
import { ONLY_SEEN, type Going } from './motion-path';
import { NearList, type NearPlayers } from './near-players';
import { isUnder } from './parent-frame';
import { planReach, planShape } from './plan-shapes';
import type { PhysicsPlane, PhysicsPort3D, PhysicsVec3 } from './ports';
import type { Bystander3D, BystanderShove3D } from './ports-bodies';
import type { ImpactEventRecord } from './types-behavior';
import type { TransformState } from './types-simulation';
import { worldTransformOf } from './world-transform';

/** A player character as it is now: what it pushes with (kg), its capsule from its object's position (m), and how fast it went in the last step (m/s). */
export interface PlayerBody {
  readonly weight: number;
  readonly strength: number;
  readonly radius: number;
  readonly x: number;
  readonly z: number;
  readonly bottom: number;
  readonly top: number;
  readonly speedX: number;
  readonly speedZ: number;
}

export interface CharacterBodyHost {
  readonly hz: number;
  /** m/s², along Y. */
  readonly gravityY: number;
  readonly physics3d: PhysicsPort3D | undefined;
  readonly looseBodies: LooseBodiesAsked;
  /** Where the players are, who takes part round them. */
  readonly nearby: NearPlayers;
  /** The live transforms (the runtime may swap the map), and those of a step ago. */
  curr(): ReadonlyMap<string, TransformState>;
  prev(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
  inactive(): ReadonlySet<string>;
  suspended(id: string): boolean;
  /** How fast an object falls by itself, the way its model faces when it turns to where it goes, and the plane it is held on (`BumpWorld`). */
  fallSpeed(id: string): number | null;
  facing(id: string): number | null;
  planeOf(id: string): PhysicsPlane | null;
  /** Whether an object's server says where it is. */
  followsServer(id: string): boolean;
  /** The player characters in the game now, and one of them (null: it stands still outside the loaded world). */
  players(): readonly string[];
  player(id: string): PlayerBody | null;
  /** Add to a player character's velocity (m/s) at its next move. */
  throwPlayer(id: string, velocity: readonly [number, number, number]): void;
  /** Somebody lies or is carried now (nobody bumps into them), or stands again: their colliders go with it. */
  lies(id: string, down: boolean): void;
  stepIndex(): number;
  /** The impacts of a step, in the order they happened. */
  impacts(list: readonly ImpactEventRecord[]): void;
}

/** How one of these moves (m/s, world), what it is, and whether anything goes on with it. */
export type BodyGoing = Pick<BumpBody, 'velocity' | 'settings' | 'awake'>;

/** Transforms to draw, by object (an answer may be reused for the next object). */
export type DrawnTransforms = Pick<ReadonlyMap<string, TransformState>, 'get'>;

/** One of these in a save: how far it was pushed, when it does not come back (m, in its parent's frame), and whether nobody bumps into it for now. */
export interface PushedBody {
  readonly at?: readonly number[];
  readonly off?: true;
}
export type PushedSave = Readonly<Record<string, PushedBody>>;

interface Player extends Bumper {
  weight: number;
  strength: number;
}

export class CharacterBodySystem {
  private readonly bodies = new Map<string, BumpBody>();
  /** Those whose animators are told how they move, and what they sound like when they are bumped into. */
  private readonly animated = new Map<string, BumpBody>();
  private readonly sounds = new Map<string, ImpactSound>();
  private readonly contacts = new BumpContacts();
  private readonly loose: LooseContacts;
  private readonly footing: Footing;
  private readonly world: BumpWorld;
  private readonly players = new Map<string, Player>();
  /** Those in the game and switched on, and who of them takes part; and those who came since the last step. */
  private readonly list: NearList<BumpBody>;
  private arrived: BumpBody[] = [];
  /** Those who take part, as they stand along x. */
  private readonly byX: BumpBody[] = [];
  /** Those a timeline moved in this step. */
  private readonly held = new Set<string>();
  /** The step everybody was looked at in, before the first player moved. */
  private looked = -1;
  /** A loaded save's people who are not in the game yet. */
  private awaited = new Map<string, PushedBody>();
  private swaying = 0;
  private readonly met = { x: 0, z: 0 };
  private readonly leans: readonly [Leaning, Leaning] = [new Leaning(this.bodies, false), new Leaning(this.bodies, true)];
  private readonly told: Feeds;

  constructor(private readonly host: CharacterBodyHost) {
    this.footing = new Footing(() => host.physics3d);
    this.loose = new LooseContacts(host.looseBodies);
    this.world = {
      dt: 1 / host.hz,
      gravityY: host.gravityY,
      footing: this.footing,
      step: () => host.stepIndex(),
      curr: () => host.curr(),
      parentOf: (id) => host.parentOf(id),
      fallSpeed: (id) => host.fallSpeed(id),
      facing: (id) => host.facing(id),
      planeOf: (id) => host.planeOf(id),
    };
    this.list = new NearList<BumpBody>(host.nearby, {
      see: (b, at) => this.seen(b, at),
      reach: (b) => b.reach,
      busy: (b) => b.busy,
      comes: (b) => {
        this.byX.push(b);
        if (b.settings.animate) this.told.came.add(b.id);
        if (!b.busy) b.rests(this.world);
      },
      goes: (b) => {
        this.byX.splice(this.byX.indexOf(b), 1);
        if (!b.busy) b.rests(this.world);
      },
    });
    this.told = new Feeds(this.animated, (b) => {
      const now = host.curr().get(b.id)?.position;
      if (now !== undefined) b.told.alone(host.stepIndex(), 1 / host.hz, host.prev().get(b.id)?.position ?? now, now, host.fallSpeed(b.id) ?? 0);
    });
  }

  // ---- who is here -------------------------------------------------------------------------

  /** Objects came into the game. */
  track(entities: readonly { id: string; components?: unknown }[]): void {
    for (const e of entities) {
      const c = (e.components as { characterBody?: unknown } | undefined)?.characterBody;
      if (c === undefined) continue;
      const b = new BumpBody(e.id, characterBodyOf(c));
      this.bodies.set(e.id, b);
      if (b.settings.animate) this.animated.set(e.id, b);
      const sound = impactSoundOf(c);
      if (sound !== null) this.sounds.set(e.id, sound);
      this.begin(b);
      this.arrived.push(b);
    }
  }

  /** Objects left the game. */
  forget(ids: Iterable<string>): void {
    for (const id of ids) {
      const b = this.bodies.get(id);
      if (b !== undefined) this.list.remove(b);
      for (const kept of [this.bodies, this.animated, this.sounds, this.players]) kept.delete(id);
    }
  }

  /** Objects were switched off or on: who comes back stands where its object is. */
  activeChanged(off: readonly string[], on: readonly string[]): void {
    for (const id of off) {
      const b = this.bodies.get(id);
      if (b !== undefined) this.list.remove(b);
    }
    for (const id of on) {
      const b = this.bodies.get(id);
      if (b === undefined) continue;
      b.start(this.world);
      this.list.add(b);
    }
  }

  /** A run starts: each stands where its object is. */
  startRun(): void {
    this.contacts.reset();
    this.loose.reset();
    this.players.clear();
    this.held.clear();
    this.awaited.clear();
    this.looked = -1;
    this.host.nearby.again();
    for (const b of this.bodies.values()) this.begin(b);
  }

  private begin(b: BumpBody): void {
    b.firm = !b.settings.givesWay;
    this.lies(b, false);
    b.start(this.world);
    const saved = this.awaited.get(b.id);
    if (saved === undefined) return;
    this.awaited.delete(b.id);
    this.wasLeft(b, saved);
  }

  /** One of these as a save left it. */
  private wasLeft(b: BumpBody, saved: PushedBody): void {
    b.restore(this.world, saved.at ?? NOWHERE);
    this.lies(b, saved.off === true);
  }

  private lies(b: BumpBody, down: boolean): void {
    if (b.off === down) return;
    b.off = down;
    this.host.lies(b.id, down);
  }

  /** A step begins, and where the players are is known: who takes part in it is found out. */
  beginStep(): void {
    if (this.arrived.length > 0) {
      const off = this.host.inactive();
      for (const b of this.arrived) if (this.bodies.get(b.id) === b && !off.has(b.id)) this.list.add(b);
      this.arrived = [];
    }
    this.list.follow();
    this.list.step();
  }

  /** Where one is now, into `at` (false: its object is not in the game). */
  private seen(b: BumpBody, at: { x: number; z: number }): boolean {
    if (b.near) {
      at.x = b.shape.x;
      at.z = b.shape.z;
      return true;
    }
    const curr = this.host.curr();
    const rooted = (this.host.parentOf(b.id) ?? null) === null;
    const p = rooted ? curr.get(b.id)?.position : worldTransformOf(b.id, curr, (id) => this.host.parentOf(id))?.position;
    if (p === undefined) return false;
    at.x = p[0]!;
    at.z = p[2]!;
    return true;
  }

  /** The ground each needs who is on the way (one who stands where it belongs needs none). */
  suspensionPoints(test: Parameters<SuspensionCandidates>[0]): void {
    for (const b of this.near()) if (b.away > 0 || b.leftX !== 0 || b.leftZ !== 0) test(b.id, b.shape.x, b.shape.z, b.shape.low);
  }

  // ---- what moves them by itself -------------------------------------------------------------

  /** A patrol or a mover has an object at `at` (its own transform): true when it is one of these, and was put there with its push on top. */
  place(id: string, at: readonly number[]): boolean {
    const b = this.bodies.get(id);
    b?.place(this.world, at);
    return b !== undefined;
  }

  /** Whether an object's own way waits until it is back on it. */
  waits(id: string): boolean {
    return this.bodies.get(id)?.waits === true;
  }

  /** Whether an object is on its way up from a throw (it does not fall meanwhile). */
  rising(id: string): boolean {
    return (this.bodies.get(id)?.rises ?? 0) > 0;
  }

  /** How far an object went by itself since it came, pushes left out (null: it is none of these): what a model that turns to where it goes looks at. */
  walked(id: string): { readonly x: number; readonly z: number } | null {
    const b = this.bodies.get(id);
    const t = this.host.curr().get(id);
    if (b === undefined || t === undefined) return null;
    if (!b.near) b.at.strolls(t.position as number[]);
    return { x: b.at.walkedX, z: b.at.walkedZ };
  }

  /** A timeline moved an object: it is there, and nothing else moves it in this step. */
  timelineMove(id: string): void {
    if (this.bodies.get(id)?.near === true) this.held.add(id);
  }

  /** The scripts and the servers have written where their objects are: the pushes go on top. */
  noteWrites(): void {
    for (const b of this.near()) this.look(b);
  }

  /** Where one is after what was written to its object. */
  private look(b: BumpBody): void {
    if (this.held.has(b.id)) b.lead(this.world);
    else b.look(this.world, this.host.followsServer(b.id));
  }

  // ---- a player moves ------------------------------------------------------------------------

  /**
   * A player character is about to make `move`: it pushes aside who is in its
   * way, and `move` keeps what they leave it. Answers the speed (m/s) a hard
   * bump leaves it with (null: none).
   */
  meet(id: string, move: PhysicsVec3): Readonly<PhysicsVec3> | null {
    const here = this.near();
    if (here.length === 0) return null;
    const p = this.playerNow(id);
    if (p === null) return null;
    if (this.looked !== this.host.stepIndex()) {
      this.looked = this.host.stepIndex();
      for (const b of here) this.look(b);
    }
    if (!this.contacts.meet(p, this.loadedOf(here), this.world, move.x, move.z, this.met)) return null;
    move.x = this.met.x;
    move.z = this.met.z;
    const { x, z } = this.contacts.shove;
    return x === 0 && z === 0 ? null : { x, y: 0, z };
  }

  /** Those whose ground is loaded. */
  private loadedOf(here: readonly BumpBody[]): readonly BumpBody[] {
    return here.some((b) => this.host.suspended(b.id)) ? here.filter((b) => !this.host.suspended(b.id)) : here;
  }

  /** The player characters in the game, where they are now. */
  playersNow(): readonly Player[] {
    return this.host.players().map((id) => this.playerNow(id)).filter((p): p is Player => p !== null);
  }

  /** A player character where it is now (null: it takes no part). */
  private playerNow(id: string): Player | null {
    const now = this.host.player(id);
    const t = this.host.curr().get(id);
    if (now === null || t === undefined) return null;
    let p = this.players.get(id);
    if (p === undefined) {
      p = { id, weight: 0, strength: 0, shape: planShape(), speedX: 0, speedZ: 0 };
      this.players.set(id, p);
    }
    p.weight = now.weight;
    p.strength = now.strength;
    p.speedX = now.speedX;
    p.speedZ = now.speedZ;
    const s = p.shape;
    s.x = t.position[0]! + now.x;
    s.z = t.position[2]! + now.z;
    s.radius = now.radius;
    s.low = t.position[1]! + now.bottom;
    s.high = t.position[1]! + now.top;
    return p;
  }

  // ---- loose bodies ----------------------------------------------------------------------------

  /** Those among the loose bodies in the coming step of the physics world. */
  bystanders(): readonly Bystander3D[] {
    return this.loose.among(this.loadedOf(this.near()), this.world.dt);
  }

  /** The loose bodies did something to one of them in that step: the impact it was (null: none). */
  shoved(id: string, shove: BystanderShove3D): ImpactEventRecord | null {
    const b = this.bodies.get(id);
    return b === undefined ? null : this.loose.shoved(b, shove, this.world.dt, this.host.stepIndex());
  }

  /** What a loose body of `weight` kg ran into tells of it, as far as it is one of these and feels it (null: it does not). */
  struck(e: ImpactEventRecord, weight: number): ImpactEventRecord | null {
    const b = this.bodies.get(e.entity);
    if (b === undefined) return e;
    this.list.joins(b);
    return this.loose.struck(b, e, weight);
  }

  // ---- the step's end ------------------------------------------------------------------------

  /** Everything has moved: what the pushes and the people do by themselves, and everybody apart from everybody else (`held`: the game stands still in this step, and so do they). */
  settle(held: boolean): void {
    if (this.bodies.size === 0) return;
    const w = this.world;
    for (const b of this.near()) b.told.next(w.dt);
    if (held) {
      for (const b of this.near()) {
        this.look(b);
        b.hold();
      }
      this.held.clear();
      return;
    }
    const here = this.loadedOf(this.near());
    const players = this.playersNow();
    let lively = false;
    for (const b of here) {
      this.look(b);
      b.firm = this.held.has(b.id) || !b.settings.givesWay;
      b.plan(w);
      for (const p of players) this.contacts.makeRoom(p, b, w);
      if (!b.awake) continue;
      lively = true;
      b.shape.x += b.wantX;
      b.shape.z += b.wantZ;
    }
    this.held.clear();
    this.swaying = 0;
    if (lively) {
      for (const p of players) this.contacts.around(p, here, w, (x, z) => this.host.throwPlayer(p.id, [x, 0, z]));
      this.keepApart(w);
      for (const b of here) {
        if (!b.awake) continue;
        b.shape.x -= b.wantX;
        b.shape.z -= b.wantZ;
        b.go(w);
        b.end(w);
        if (!b.sway.still) this.swaying += 1;
      }
    }
    for (const b of here) b.tells();
    this.tell();
    this.contacts.endStep(w.dt);
  }

  /** Everybody apart from who stands beside them: along x only the near ones are looked at. */
  private keepApart(w: BumpWorld): void {
    const { byX } = this;
    // Hardly anybody passes another in a step: nearly in order already.
    for (let i = 1; i < byX.length; i += 1) {
      const b = byX[i]!;
      const left = b.shape.x - b.reach;
      let j = i - 1;
      for (; j >= 0 && byX[j]!.shape.x - byX[j]!.reach > left; j -= 1) byX[j + 1] = byX[j]!;
      byX[j + 1] = b;
    }
    for (let i = 0; i < byX.length; i += 1) {
      const a = byX[i]!;
      const right = a.shape.x + a.reach;
      for (let j = i + 1; j < byX.length; j += 1) {
        const b = byX[j]!;
        if (b.shape.x - b.reach >= right) break;
        if (Math.abs(b.shape.z - a.shape.z) >= planReach(a.shape) + planReach(b.shape)) continue;
        if ((a.awake || b.awake) && !this.belongTogether(a.id, b.id) && !this.host.suspended(a.id) && !this.host.suspended(b.id)) this.contacts.apart(a, b, w);
      }
    }
  }

  /** One is under the other (a rider on a horse). */
  private belongTogether(a: string, b: string): boolean {
    const parentOf = (id: string): string | null | undefined => this.host.parentOf(id);
    return isUnder(a, b, parentOf) || isUnder(b, a, parentOf);
  }

  /** The step's bumps as events, one for each side. */
  private tell(): void {
    const { bumps } = this.contacts;
    if (bumps.length === 0) return;
    const stepIndex = this.host.stepIndex();
    this.host.impacts(bumps.flatMap(({ a, b, speed, point, nx, nz }) => {
      const e = { type: 'impact' as const, speed, point: Object.freeze(point), stepIndex };
      return [
        { ...e, entity: b, other: a, normal: Object.freeze([nx, 0, nz] as const) },
        { ...e, entity: a, other: b, normal: Object.freeze([-nx, 0, -nz] as const) },
      ];
    }));
  }

  // ---- what is drawn and told ----------------------------------------------------------------

  /** A step's transforms as they are drawn (`before`: those of the step before the last): who leans is drawn leaning. */
  leaning(step: DrawnTransforms, before: boolean): DrawnTransforms {
    return this.swaying === 0 ? step : this.leans[before ? 1 : 0].of(step);
  }

  /** How each of those moves whose animators are told. */
  feeds(): BodyFeeds {
    return this.told;
  }

  /** Whether an object is one of these. */
  has(id: string): boolean {
    return this.bodies.has(id);
  }

  /** How one of these goes about, for the clips of its animators. */
  going(id: string): Going {
    const b = this.bodies.get(id);
    return b === undefined ? ONLY_SEEN : goingOf(b, this.world.dt);
  }

  /** What one of these sounds like when it is bumped into (null: nothing, or it is none). */
  soundOf(id: string): ImpactSound | null {
    return this.sounds.get(id) ?? null;
  }

  /** Those who take part in this step, by id. */
  near(): readonly BumpBody[] {
    return this.list.here;
  }

  /** One of these as it stands now, wherever it is (undefined: it is none, or switched off). */
  of(id: string): BumpBody | undefined {
    const b = this.bodies.get(id);
    if (b === undefined || this.host.inactive().has(id)) return undefined;
    if (!b.near) b.shows(this.world);
    return b;
  }

  /** Those who stand within `radius` metres of a place of the ground, as they stand now, wherever that is. */
  within(x: number, z: number, radius: number): readonly BumpBody[] {
    return this.list
      .about(x, z, radius)
      .filter((b) => {
        if (!b.near) b.shows(this.world);
        return Math.hypot(b.shape.x - x, b.shape.z - z) < radius + b.reach;
      })
      .sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** How one of these moves (undefined: it is none, or switched off). */
  motionOf(id: string): BodyGoing | undefined {
    const b = this.bodies.get(id);
    if (b === undefined || this.host.inactive().has(id)) return undefined;
    return b.near ? b : this.goingAlone(b);
  }

  /** How somebody moves who takes no part: as their object did in the last step. */
  private goingAlone(b: BumpBody): BodyGoing {
    const parentOf = (id: string): string | null | undefined => this.host.parentOf(id);
    const now = worldTransformOf(b.id, this.host.curr(), parentOf)?.position;
    const before = worldTransformOf(b.id, this.host.prev(), parentOf)?.position;
    const velocity = [0, 1, 2].map((k) => (now === undefined || before === undefined ? 0 : (now[k]! - before[k]!) * this.host.hz)) as [number, number, number];
    return { velocity, settings: b.settings, awake: velocity.some((v) => v !== 0) };
  }

  /** The body of an object that walks by itself, switched off or not (undefined: it has none). */
  bodyOf(id: string): BumpBody | undefined {
    return this.bodies.get(id);
  }

  /** An object was put somewhere: if it is one of these it stands there now. */
  put(id: string): void {
    this.bodies.get(id)?.start(this.world);
  }

  /** An object is to be held by the world in this step, wherever it is: it takes part. */
  joins(id: string): void {
    const b = this.bodies.get(id);
    if (b !== undefined) this.list.joins(b);
  }

  /** Throw one of these by (x, y, z) m/s (false: it is none, gives way to nobody, or its ground is not loaded). */
  throw(id: string, x: number, y: number, z: number): boolean {
    const b = this.bodies.get(id);
    if (b === undefined || this.host.inactive().has(id) || !b.settings.givesWay || this.host.suspended(id)) return false;
    this.list.joins(b);
    b.throw(x, z, y);
    b.told.feels(x, z);
    return true;
  }

  /** Whether anybody bumps into one of these from now on (false: it is none). */
  setActive(id: string, on: boolean): boolean {
    const b = this.bodies.get(id);
    if (b !== undefined) this.lies(b, !on);
    return b !== undefined;
  }

  // ---- saves -----------------------------------------------------------------------------------

  /** Who was pushed away for good, and who nobody bumps into for now (null: none). */
  saveState(): PushedSave | null {
    const out: Record<string, PushedBody> = Object.fromEntries(this.awaited);
    for (const b of this.bodies.values()) {
      const away = !b.settings.returns && !b.at.atHome;
      if (away || b.off) out[b.id] = { ...(away ? { at: [...b.at.off] } : {}), ...(b.off ? { off: true } : {}) };
    }
    const ids = Object.keys(out).sort();
    return ids.length > 0 ? Object.fromEntries(ids.map((id) => [id, out[id]!])) : null;
  }

  /** A save's people stand where they were pushed to (checked with `pushedSaveProblem`), everybody else where they belong. */
  restoreState(saved: PushedSave | undefined): void {
    this.host.nearby.again();
    this.awaited = new Map(Object.entries(saved ?? {}));
    for (const b of this.bodies.values()) {
      this.wasLeft(b, this.awaited.get(b.id) ?? {});
      this.awaited.delete(b.id);
      if (b.busy) this.list.joins(b);
    }
  }
}

const NOBODY: readonly string[] = Object.freeze([]);

/** What the animators are told: somebody who takes no part is looked at when theirs ask. */
class Feeds implements BodyFeeds {
  /** Who takes part since the animators ran last. */
  readonly came = new Set<string>();

  constructor(private readonly bodies: ReadonlyMap<string, BumpBody>, private readonly look: (b: BumpBody) => void) {}

  get size(): number {
    return this.bodies.size;
  }

  has(id: string): boolean {
    return this.bodies.has(id);
  }

  get(id: string): BumpTold | undefined {
    const b = this.bodies.get(id);
    if (b !== undefined && !b.near) this.look(b);
    return b?.told;
  }

  takesPart(id: string): boolean {
    return this.bodies.get(id)?.near === true;
  }

  take(): readonly string[] {
    if (this.came.size === 0) return NOBODY;
    const ids = [...this.came];
    this.came.clear();
    return ids;
  }
}

/** The transforms of a step with everybody who leans drawn leaning. */
class Leaning implements DrawnTransforms {
  private step: DrawnTransforms = new Map<string, TransformState>();

  constructor(private readonly bodies: ReadonlyMap<string, BumpBody>, private readonly before: boolean) {}

  of(step: DrawnTransforms): this {
    this.step = step;
    return this;
  }

  get(id: string): TransformState | undefined {
    const t = this.step.get(id);
    const b = t === undefined ? undefined : this.bodies.get(id);
    return b === undefined ? t : b.sway.drawn(t!, this.before, b.stance.feet, b.stance.upright);
  }
}

/** Why a save's pushed people cannot be read (null: they can). */
export function pushedSaveProblem(v: unknown): string | null {
  if (!isPlainObject(v)) return 'the people of a save map objects to how far they were pushed';
  for (const [id, b] of Object.entries(v)) {
    if (!isPlainObject(b) || (b['at'] !== undefined && !finiteVec(b['at'], 3)) || (b['off'] !== undefined && b['off'] !== true)) return `where "${id.slice(0, 64)}" was pushed to is { at?: [x, y, z], off?: true }`;
  }
  return null;
}

const NOWHERE: readonly number[] = Object.freeze([0, 0, 0]);
