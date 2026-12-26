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
 * Somebody nothing happens to costs a look at their transform. Everything
 * goes by id or along x, never by chance, so a run repeats itself.
 */
import { characterBodyOf, impactSoundOf, type ImpactSound } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import type { SuspensionCandidates } from './body-suspension';
import { BumpBody, type BumpWorld } from './bump-body';
import { BumpContacts, type Bumper } from './bump-contacts';
import { goingOf } from './bump-going';
import type { BumpTold } from './bump-told';
import { Footing } from './footing';
import { finiteVec } from './geometry3';
import { LooseContacts, type LooseBodiesAsked } from './loose-contacts';
import { ONLY_SEEN, type Going } from './motion-path';
import { planReach, planShape } from './plan-shapes';
import type { PhysicsPlane, PhysicsPort3D, PhysicsVec3 } from './ports';
import type { Bystander3D, BystanderShove3D } from './ports-bodies';
import type { ImpactEventRecord } from './types-behavior';
import type { TransformState } from './types-simulation';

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
  /** The live transforms (the runtime may swap the map). */
  curr(): ReadonlyMap<string, TransformState>;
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
  stepIndex(): number;
  /** The impacts of a step, in the order they happened. */
  impacts(list: readonly ImpactEventRecord[]): void;
}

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
  private readonly animated = new Map<string, BumpTold>();
  private readonly sounds = new Map<string, ImpactSound>();
  private readonly contacts = new BumpContacts();
  private readonly loose: LooseContacts;
  private readonly footing: Footing;
  private readonly world: BumpWorld;
  private readonly players = new Map<string, Player>();
  /** Those in the game and switched on, by id (null: to be listed again), and as they stand along x. */
  private here: BumpBody[] | null = null;
  private byX: BumpBody[] = [];
  /** Those a timeline moved in this step. */
  private readonly held = new Set<string>();
  /** The step everybody was looked at in, before the first player moved. */
  private looked = -1;
  /** A loaded save's people who are not in the game yet. */
  private awaited = new Map<string, PushedBody>();
  private swaying = 0;
  private readonly met = { x: 0, z: 0 };
  private readonly leans: readonly [Leaning, Leaning] = [new Leaning(this.bodies, false), new Leaning(this.bodies, true)];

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
  }

  // ---- who is here -------------------------------------------------------------------------

  /** Objects came into the game. */
  track(entities: readonly { id: string; components?: unknown }[]): void {
    for (const e of entities) {
      const c = (e.components as { characterBody?: unknown } | undefined)?.characterBody;
      if (c === undefined) continue;
      const b = new BumpBody(e.id, characterBodyOf(c));
      this.bodies.set(e.id, b);
      if (b.settings.animate) this.animated.set(e.id, b.told);
      const sound = impactSoundOf(c);
      if (sound !== null) this.sounds.set(e.id, sound);
      this.begin(b);
      this.here = null;
    }
  }

  /** Objects left the game. */
  forget(ids: Iterable<string>): void {
    for (const id of ids) {
      if (this.bodies.delete(id)) this.here = null;
      for (const kept of [this.animated, this.sounds, this.players]) kept.delete(id);
    }
  }

  /** Objects were switched off or on: who comes back stands where its object is. */
  activeChanged(on: readonly string[]): void {
    this.here = null;
    for (const id of on) this.bodies.get(id)?.start(this.world);
  }

  /** A run starts: each stands where its object is. */
  startRun(): void {
    this.contacts.reset();
    this.loose.reset();
    this.players.clear();
    this.held.clear();
    this.awaited.clear();
    this.looked = -1;
    this.here = null;
    for (const b of this.bodies.values()) this.begin(b);
  }

  private begin(b: BumpBody): void {
    b.firm = !b.settings.givesWay;
    b.off = false;
    b.start(this.world);
    const saved = this.awaited.get(b.id);
    if (saved === undefined) return;
    this.awaited.delete(b.id);
    this.wasLeft(b, saved);
  }

  /** One of these as a save left it. */
  private wasLeft(b: BumpBody, saved: PushedBody): void {
    b.restore(this.world, saved.at ?? NOWHERE);
    b.off = saved.off === true;
  }

  /** Those who take part in this step. */
  private present(): readonly BumpBody[] {
    if (this.here === null) {
      const off = this.host.inactive();
      this.here = [...this.bodies.values()].filter((b) => !off.has(b.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
      this.byX = [...this.here];
    }
    return this.here;
  }

  /** The ground each needs who is on the way (one who stands where it belongs needs none). */
  suspensionPoints(test: Parameters<SuspensionCandidates>[0]): void {
    for (const b of this.present()) if (b.away > 0 || b.leftX !== 0 || b.leftZ !== 0) test(b.id, b.shape.x, b.shape.z, b.shape.low);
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
    const at = this.bodies.get(id)?.at;
    return at === undefined ? null : { x: at.walkedX, z: at.walkedZ };
  }

  /** A timeline moved an object: it is there, and nothing else moves it in this step. */
  timelineMove(id: string): void {
    if (this.bodies.has(id)) this.held.add(id);
  }

  /** The scripts and the servers have written where their objects are: the pushes go on top. */
  noteWrites(): void {
    for (const b of this.present()) this.look(b);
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
    const here = this.present();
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
    return this.loose.among(this.loadedOf(this.present()), this.world.dt);
  }

  /** The loose bodies did something to one of them in that step: the impact it was (null: none). */
  shoved(id: string, shove: BystanderShove3D): ImpactEventRecord | null {
    const b = this.bodies.get(id);
    return b === undefined ? null : this.loose.shoved(b, shove, this.world.dt, this.host.stepIndex());
  }

  /** What a loose body of `weight` kg ran into tells of it, as far as it is one of these and feels it (null: it does not). */
  struck(e: ImpactEventRecord, weight: number): ImpactEventRecord | null {
    const b = this.bodies.get(e.entity);
    return b === undefined ? e : this.loose.struck(b, e, weight);
  }

  // ---- the step's end ------------------------------------------------------------------------

  /** Everything has moved: what the pushes and the people do by themselves, and everybody apart from everybody else (`held`: the game stands still in this step, and so do they). */
  settle(held: boolean): void {
    if (this.present().length === 0) return;
    for (const b of this.bodies.values()) b.told.next(this.world.dt);
    const w = this.world;
    if (held) {
      for (const b of this.present()) {
        this.look(b);
        b.hold();
      }
      this.held.clear();
      return;
    }
    const here = this.loadedOf(this.present());
    const players = this.host.players().map((id) => this.playerNow(id)).filter((p): p is Player => p !== null);
    let lively = false;
    for (const b of here) {
      this.look(b);
      b.firm = this.held.has(b.id) || !b.settings.givesWay;
      if (b.stirs) b.plan(w);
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
    const under = (id: string, of: string): boolean => {
      let up = this.host.parentOf(id);
      for (let depth = 0; up !== null && up !== undefined && depth < 64; depth += 1) {
        if (up === of) return true;
        up = this.host.parentOf(up);
      }
      return false;
    };
    return under(a, b) || under(b, a);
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
  feeds(): ReadonlyMap<string, BumpTold> {
    return this.animated;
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

  /** How one of these moves (undefined: it is none, or takes no part). */
  motionOf(id: string): BumpBody | undefined {
    const b = this.bodies.get(id);
    return b === undefined || this.host.inactive().has(id) ? undefined : b;
  }

  /** Those in the game now, by id. */
  all(): readonly BumpBody[] {
    return this.present();
  }

  /** Throw one of these by (x, y, z) m/s (false: it is none, gives way to nobody, or its ground is not loaded). */
  throw(id: string, x: number, y: number, z: number): boolean {
    const b = this.motionOf(id);
    if (b === undefined || !b.settings.givesWay || this.host.suspended(id)) return false;
    b.throw(x, z, y);
    b.told.feels(x, z);
    return true;
  }

  /** Whether anybody bumps into one of these from now on (false: it is none). */
  setActive(id: string, on: boolean): boolean {
    const b = this.bodies.get(id);
    if (b !== undefined) b.off = !on;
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
    this.awaited = new Map(Object.entries(saved ?? {}));
    for (const b of this.bodies.values()) {
      this.wasLeft(b, this.awaited.get(b.id) ?? {});
      this.awaited.delete(b.id);
    }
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
    return t === undefined ? undefined : (this.bodies.get(id)?.drawn(t, this.before) ?? t);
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
