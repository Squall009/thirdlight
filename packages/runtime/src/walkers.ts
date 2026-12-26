/**
 * The objects of the running game that walk by themselves (`walker`), and
 * what a step does with them.
 *
 * - **Who sends them.** A script (`ctx.walker`), or the patrol on the same
 *   object, waypoint by waypoint. The last one who did counts: a script that
 *   sends somebody takes them off their patrol.
 * - **When they walk.** After the scripts and the servers have written where
 *   their objects are (what moved a walker meanwhile is part of its way) and
 *   before anything falls, turns or is tested for contacts. A timeline has
 *   whom it moves to itself.
 * - **What it costs.** One who rests costs nothing. Each looks round ten
 *   times a second, not all of them in the same step; the ways are found so
 *   much a step (`nav-system.ts`).
 *
 * Everything goes by id, so a run repeats itself.
 */
import { DEFAULT_CHARACTER_3D, WALKER_LIMITS, walkerOf } from '@thirdlight/project-model';
import { Floors, Passages, type Way } from '@thirdlight/nav';
import { isPlainObject, threadProfiler } from '@thirdlight/shared';

import type { SuspensionCandidates } from './body-suspension';
import type { CharacterBodySystem } from './character-bodies';
import type { Steering } from './character-moves';
import { finiteVec } from './geometry3';
import type { ModelFacers } from './model-facers';
import type { NavAvoid } from './nav-api';
import { roundsOf, type NavSystem } from './nav-system';
import { STEP_SPAN } from './step-spans';
import type { TransformState } from './types-simulation';
import type { BehaviorWalker, WalkEventRecord, WalkerState, WalkStatus } from './walker-api';
import { Neighbours } from './walker-neighbours';
import { WalkingObject, type WalkingWorld } from './walking-object';

/** m: this near to where a script sends somebody is near enough, unless it says otherwise. */
const NEAR = 0.1;
/** m: a waypoint somebody only comes by is reached from this near. */
const BY = 0.5;

export interface WalkerHost {
  readonly hz: number;
  readonly nav: Pick<NavSystem, 'walker' | 'way' | 'forget'>;
  readonly people: CharacterBodySystem;
  /** Whether there is a physics world. */
  solid(): boolean;
  /** The live transforms (the runtime may swap the map). */
  curr(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
  inactive(): ReadonlySet<string>;
  suspended(id: string): boolean;
  /** Another machine of an online game decides the object: it walks there. */
  elsewhere(id: string): boolean;
  stepIndex(): number;
  /** The models that turn to where their objects go (null: there are none yet). */
  facers(): ModelFacers | null;
  /** How fast an object falls by itself (null: it does not). */
  fallSpeed(id: string): number | null;
  /** m/s: how fast an object went over the ground in the last step. */
  speedOf(id: string): number;
  /** The patrol of an object stops. */
  endPatrol(id: string): void;
  tell(e: WalkEventRecord): void;
}

/** A walker in a save: where it stood (in its parent's frame), the way it faced (rad about +Y), and where a script had sent it. */
export interface SavedWalker {
  readonly at: readonly number[];
  readonly yaw: number;
  readonly to?: readonly number[];
  readonly speed?: number;
  readonly within?: number;
}
export type WalkersSave = Readonly<Record<string, SavedWalker>>;

/** What a walker does and where it was sent last, for the machines of an online game that only show it. */
export type WalkerTold = readonly [status: WalkStatus, to: readonly [number, number, number] | null];
const RESTS: WalkerTold = Object.freeze(['idle', null] as const);

interface Start {
  readonly position: readonly number[];
  readonly rotation: readonly number[];
}

export class WalkerSystem {
  readonly api: BehaviorWalker;
  private readonly all = new Map<string, WalkingObject>();
  /** Where each was put. */
  private readonly starts = new Map<string, Start>();
  /** Those switched on, by id (null: to be listed again). */
  private here: readonly WalkingObject[] | null = null;
  /** What those do whom another machine decides. */
  private readonly told = new Map<string, WalkerTold>();
  /** Those a timeline has moved since they walked last. */
  private readonly held = new Set<string>();
  private readonly neighbours: Neighbours;
  /** Who goes first where there is no room for two. */
  private readonly passages = new Passages();
  private readonly world: WalkingWorld;
  /** Without a physics world nothing is in anybody's way: ways that lead straight on, for the next step. */
  private readonly open = new Floors({ height: 1, step: DEFAULT_CHARACTER_3D.stepHeight, slope: 0 }, () => null);
  private readonly straight = new Map<number, readonly [Way, (way: Way) => void]>();
  private asked = 0;
  /** A loaded save's walkers who are not in the game yet. */
  private awaited = new Map<string, SavedWalker>();

  constructor(private readonly host: WalkerHost) {
    const { nav } = host;
    this.neighbours = new Neighbours({
      people: host.people,
      walkers: () => this.all,
      inactive: () => host.inactive(),
      suspended: (id) => host.suspended(id),
      parentOf: (id) => host.parentOf(id),
    });
    this.world = {
      dt: 1 / host.hz,
      step: () => host.stepIndex(),
      curr: () => host.curr(),
      parentOf: (id) => host.parentOf(id),
      shows: (id) => void host.people.of(id),
      joins: (id) => host.people.joins(id),
      facing: (id) => host.facers()?.facingOf(id) ?? null,
      lead: (id, yaw) => host.facers()?.lead(id, yaw) ?? false,
      floors: (radius, height) => nav.walker(radius, height)?.floors ?? this.open,
      ask: (floors, { from, to, radius, avoid }, done) => {
        if (floors !== this.open) return nav.way({ floors, radius }, from, to, avoid ?? [], done);
        const id = --this.asked;
        this.straight.set(id, [{ status: 'found', points: [from, to], length: Math.hypot(to.x - from.x, to.z - from.z) }, done]);
        return id;
      },
      forget: (id) => {
        if (!this.straight.delete(id)) nav.forget(id);
      },
      others: (of, within) => this.neighbours.of(of, within),
      passages: this.passages,
      get solid() {
        return host.solid();
      },
      fallSpeed: (id) => host.fallSpeed(id),
    };
    this.api = this.control();
  }

  // ---- who is here -------------------------------------------------------------------------

  /** Objects came into the game (their bodies first: `CharacterBodySystem.track`). */
  track(entities: readonly { readonly id: string; readonly components?: unknown }[]): void {
    for (const e of entities) {
      const c = (e.components as { walker?: unknown } | undefined)?.walker;
      const t = this.host.curr().get(e.id);
      if (c === undefined || t === undefined) continue;
      this.all.set(e.id, new WalkingObject(e.id, walkerOf(c), this.host.people.bodyOf(e.id) ?? null));
      this.starts.set(e.id, { position: [...t.position], rotation: [...t.rotation] });
      this.here = null;
      const saved = this.awaited.get(e.id);
      if (saved !== undefined) this.wasLeft(e.id, saved);
    }
  }

  forget(ids: Iterable<string>): void {
    for (const id of ids) {
      this.all.get(id)?.stop();
      if (this.all.delete(id)) this.here = null;
      this.told.delete(id);
      this.starts.delete(id);
      this.held.delete(id);
    }
  }

  /** Objects were switched off or on. */
  activeChanged(): void {
    this.here = null;
  }

  /** A run starts: everybody stands where they were put, and nobody has sent them anywhere. */
  startRun(): void {
    for (const o of this.all.values()) o.reset();
    this.told.clear();
    this.straight.clear();
    this.held.clear();
    this.awaited.clear();
    this.neighbours.next();
    this.passages.reset();
    this.asked = 0;
    this.here = null;
  }

  private present(): readonly WalkingObject[] {
    if (this.here === null) {
      const off = this.host.inactive();
      this.here = [...this.all.values()].filter((o) => !off.has(o.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
    }
    return this.here;
  }

  /** The ground those need who are on their way. */
  suspensionPoints(test: Parameters<SuspensionCandidates>[0]): void {
    for (const o of this.present()) if (!o.rests) test(o.id, o.shape.x, o.shape.z, o.shape.low);
  }

  // ---- the step ----------------------------------------------------------------------------

  /** A timeline moved an object: it does not walk until that is over. */
  timelineMove(id: string): void {
    if (this.all.has(id)) this.held.add(id);
  }

  /** Everybody who is on their way takes a step. */
  step(): void {
    if (this.all.size === 0) return;
    threadProfiler.begin(STEP_SPAN.walking);
    if (this.straight.size > 0) {
      const answers = [...this.straight.values()];
      this.straight.clear();
      for (const [way, done] of answers) done(way);
    }
    this.neighbours.next();
    this.passages.step(this.world.dt);
    for (const o of this.present()) {
      o.onFloor = false;
      if (o.rests) continue;
      if (this.held.has(o.id) || this.host.suspended(o.id) || this.host.elsewhere(o.id)) {
        o.holds();
        continue;
      }
      const news = o.step(this.world);
      // Where a patrol comes by is no news.
      if (news !== null && o.point === null) this.host.tell({ type: news ? 'arrived' : 'blocked', entity: o.id, stepIndex: this.host.stepIndex() });
    }
    this.held.clear();
    threadProfiler.end(STEP_SPAN.walking);
  }

  // ---- what the patrols ask ------------------------------------------------------------------

  has(id: string): boolean {
    return this.all.has(id);
  }

  /** Whether the floor has somebody at their height in this step: they do not fall. */
  onFloor(id: string): boolean {
    return this.all.get(id)?.onFloor === true;
  }

  /**
   * A patrol sends its object to `to` (as its transform is given) at `speed`
   * m/s; `on`: it goes on from there at once. True when it is there, or finds
   * that it does not get there.
   */
  patrols(id: string, to: readonly number[], speed: number, on: boolean): boolean {
    const o = this.all.get(id)!;
    const t = this.host.curr().get(id);
    if (t === undefined) return false;
    if (o.point === to && o.walker !== null) return o.walker.status === 'arrived' || o.walker.status === 'blocked';
    if (o.walker?.status === 'blocked') o.stop();
    const at = o.placeOf(this.world, t, to);
    o.send(this.world, at, speed, on ? BY : NEAR, on);
    o.point = to;
    return false;
  }

  /** The patrol of an object stops, or has it back. */
  patrolEnds(id: string): void {
    const o = this.all.get(id);
    if (o !== undefined && o.point !== null) o.stop();
  }

  // ---- what scripts ask ----------------------------------------------------------------------

  private control(): BehaviorWalker {
    const { world } = this;
    const of = (id: unknown): WalkingObject | null => (typeof id === 'string' ? (this.all.get(id) ?? null) : null);
    return Object.freeze({
      go: (id: string, to: readonly [number, number, number], speed?: number, within = NEAR) => {
        const o = of(id);
        const { min, max } = WALKER_LIMITS.speed;
        if (o === null || !finiteVec(to, 3) || !finiteVec([speed ?? min, within], 2) || (speed ?? min) < min || within < 0) return false;
        this.host.endPatrol(id);
        o.point = null;
        o.send(world, { x: to[0]!, y: to[1]!, z: to[2]! }, Math.min(max, speed ?? o.settings.speed), within);
        return true;
      },
      stop: (id: string) => {
        const o = of(id);
        if (o === null) return false;
        this.host.endPatrol(id);
        o.stop();
        return true;
      },
      face: (id: string, at?: readonly [number, number, number] | null) => {
        const o = of(id);
        if (o === null || (at != null && !finiteVec(at, 3))) return false;
        o.face(world, at == null ? null : { x: at[0]!, z: at[2]! });
        return true;
      },
      avoid: (id: string, rounds: readonly NavAvoid[]) => {
        const o = of(id);
        const avoid = roundsOf(rounds);
        if (o === null || avoid === null) return false;
        o.goesRound(avoid);
        return true;
      },
      get: (id: string): WalkerState | null => {
        const o = of(id);
        if (o === null) return null;
        // One that walks elsewhere: how fast its object goes here, and nobody knows its way.
        const elsewhere = this.host.elsewhere(id);
        const w = elsewhere ? null : o.walker;
        const [status, to] = this.tells(id);
        return Object.freeze({ status, speed: elsewhere ? this.host.speedOf(id) : (w?.speed ?? 0), left: w === null || !Number.isFinite(w.left) ? null : w.left, to: to === null ? null : Object.freeze([...to] as [number, number, number]) });
      },
    });
  }

  /** What a walker does and where it was sent last, whoever decides it. */
  tells(id: string): WalkerTold {
    if (this.host.elsewhere(id)) return this.told.get(id) ?? RESTS;
    const w = this.all.get(id)?.walker ?? null;
    const to = w?.errand?.to;
    return w === null || (w.status === 'idle' && to === undefined) ? RESTS : [w.status, to === undefined ? null : [to.x, to.y, to.z]];
  }

  /** The machine that decides a walker says what it does. */
  follow(id: string, told: WalkerTold): void {
    if (this.all.has(id)) this.told.set(id, told);
  }

  /** Where an object is taking itself (null: it is none of these, or something else moves it). */
  steering(id: string): Steering | null {
    return this.all.get(id)?.steering() ?? null;
  }

  // ---- saves -----------------------------------------------------------------------------------

  /** Everybody who has gone somewhere by themselves (null: nobody). */
  saveState(): WalkersSave | null {
    const out: Record<string, SavedWalker> = Object.fromEntries(this.awaited);
    for (const o of this.all.values()) {
      const t = this.host.curr().get(o.id);
      if (!o.moved || t === undefined) continue;
      const errand = o.point === null && o.walker?.status !== 'arrived' ? o.walker?.errand : null;
      out[o.id] = {
        at: [...(o.body?.at.home ?? t.position)],
        yaw: o.facing(this.world),
        ...(errand != null ? { to: [errand.to.x, errand.to.y, errand.to.z], speed: errand.fast, within: errand.within } : {}),
      };
    }
    const ids = Object.keys(out).sort();
    return ids.length > 0 ? Object.fromEntries(ids.map((id) => [id, out[id]!])) : null;
  }

  /** A save's walkers stand where they stood and go on from there (checked with `walkersSaveProblem`), everybody else where they were put. */
  restoreState(saved: WalkersSave | undefined): void {
    this.awaited = new Map(Object.entries(saved ?? {}));
    this.passages.reset();
    for (const o of this.all.values()) {
      const was = this.awaited.get(o.id);
      if (was !== undefined) this.wasLeft(o.id, was);
      else if (o.moved) {
        this.put(o, this.starts.get(o.id)!.position);
      }
    }
  }

  /** Somebody stands there, turned as they were put into the game. */
  private put(o: WalkingObject, position: readonly number[]): void {
    const t = this.host.curr().get(o.id);
    if (t === undefined) return;
    const { rotation } = this.starts.get(o.id)!;
    for (let k = 0; k < 3; k += 1) (t.position as number[])[k] = position[k]!;
    for (let k = 0; k < 4; k += 1) (t.rotation as number[])[k] = rotation[k]!;
    this.host.people.put(o.id);
    o.reset();
  }

  /** Somebody as a save left them. */
  private wasLeft(id: string, saved: SavedWalker): void {
    const o = this.all.get(id)!;
    this.awaited.delete(id);
    this.put(o, saved.at);
    o.faces(this.world, saved.yaw);
    // It stands there as it is turned now.
    this.host.people.put(id);
    o.moved = true;
    const { to } = saved;
    if (to !== undefined) o.send(this.world, { x: to[0]!, y: to[1]!, z: to[2]! }, saved.speed ?? o.settings.speed, saved.within ?? NEAR);
  }
}

/** Why a save's walkers cannot be read (null: they can). */
export function walkersSaveProblem(v: unknown): string | null {
  if (!isPlainObject(v)) return 'the walkers of a save map objects to where they are';
  for (const [id, w] of Object.entries(v)) {
    const at = `the walker "${id.slice(0, 64)}"`;
    if (!isPlainObject(w) || !finiteVec(w['at'], 3) || !finiteVec([w['yaw']], 1)) return `${at} is { at: [x, y, z], yaw, to?, speed?, within? }`;
    if (w['to'] !== undefined && !finiteVec(w['to'], 3)) return `${at}: to is [x, y, z]`;
    for (const k of ['speed', 'within']) if (w[k] !== undefined && (!finiteVec([w[k]], 1) || (w[k] as number) < 0)) return `${at}: ${k} is a number from 0 on`;
  }
  return null;
}
