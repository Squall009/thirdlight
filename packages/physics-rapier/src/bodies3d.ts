/**
 * The loose bodies of the 3D world: dynamic Rapier bodies (they fall, roll,
 * stack and are pushed), and what they and the characters do to each other.
 *
 * A character is a capsule with no body, moved by its own sweep before the
 * world steps. To the solver it is a wall, and to the sweep a loose body is
 * one. What passes between them is worked out here, before the sweep
 * (`meet`), as the collision of two things of a certain weight:
 *
 * - A body in the character's way gets what the character's momentum gives
 *   it, plus what its strength adds in a step while it stands on the ground.
 *   When that is enough it is as fast as the character before the sweep
 *   reaches it, so a light box never slows a runner down; when it is not,
 *   the sweep stops at it, and the character shoves it along at the speed
 *   its strength allows, or leans on it in vain. What is low enough to step
 *   onto is not shoved: the sweep lifts the character onto it.
 * - A body that runs into the character moves it on by the same law, and the
 *   character makes that move in the same step: the solver then finds the
 *   capsule already gone from in front of a heavy body, and still there in
 *   front of one that pins it to a wall.
 * - The body a character stands on carries its weight at the foot and moves
 *   it along (a seesaw, a raft, a crate on a slope). To that one it is no wall:
 *   a raft that comes up out of a wave lifts who stands on it.
 *
 * After the world's step, each body that moved is read back, and a change of
 * speed no gravity explains is a knock (`BodyKnock3D`), with the hardest
 * contact of that body as the other side.
 *
 * A level may hold thousands that lie still: a step costs what moves in it.
 */
import type { BodyKnock3D, BodyMeeting3D, Bystander3D, BystanderShoved3D, CharacterPush3D, FluidAt3D, LedCharacter3D, LooseBodies3D, LooseBodyMoved, LooseBodySpec3D, LooseBodyState3D, LooseBodyTurn, PhysicsPlane, PhysicsQuat, PhysicsVec3, StaticColliderSpec3D } from '@thirdlight/runtime';
import * as RAPIER from '@dimforge/rapier3d-compat';

import { Bystanders3D } from './bystanders3d';
import { BODY_LOST_Y, BODY_SPEED_MAX, BODY_SPIN_MAX, ELBOW_ROOM, ELBOW_SIDE, ELBOW_SPEED, FLUID_LEVEL_CHANGED, KNOCK_LOUDER, KNOCK_QUIET_SECONDS, LEVEL_FRICTION, MEET_GRIP_MAX, MEET_LEAN_SPEED, MEET_LIGHT_SHARE, MEET_LOW, MEET_REACH_MAX, MEET_SHOVE_MIN, STAND_LIFT, STAND_LOAD_SHARE, STAND_LOAD_STEP, STAND_SLACK, STILL_SPEED } from './constants';
import { Fluids3D, type FluidBody } from './fluids3d';
import type { CollisionGroups } from './groups3d';
import { holdOnPlane, inPlane, lockBody, onPlane, planePose } from './plane3d';

/** A character as the loose bodies see it. */
export interface MeetingCharacter {
  readonly shape: { readonly radius: number; readonly halfHeight: number; readonly offset: PhysicsVec3 };
  readonly tuning: { readonly offsetSkin: number; readonly maxSlopeClimbRad: number };
  readonly position: PhysicsVec3;
  readonly plane: PhysicsPlane | null;
  readonly last: { readonly applied: PhysicsVec3; readonly grounded: boolean; readonly groundEntityId?: string | null } | undefined;
}

/** What the loose bodies reach in the port (each read when used: a rebuilt world replaces them). */
export interface LooseBodiesParts {
  world(): RAPIER.World;
  readonly specs: Map<string, StaticColliderSpec3D>;
  readonly bodies: ReadonlyMap<string, RAPIER.RigidBody>;
  readonly collidersOf: ReadonlyMap<string, readonly RAPIER.Collider[]>;
  /** The entity a collider answers for (undefined: a character's capsule). */
  entityOf(handle: number): string | undefined;
  /** The character a capsule is (`id` undefined: the port's first), or null. */
  characterOf(handle: number): { readonly id: string | undefined } | null;
  character(id: string | undefined): MeetingCharacter;
  /** Whether a character steps onto what it meets after `gap` metres in the direction `toward` (unit) (or is just stepping up). */
  stepsUp(id: string | undefined, toward: PhysicsVec3, gap: number): boolean;
  readonly groups: CollisionGroups;
  /** Stand-ins of bystanders came or went (`standIns`). */
  standInsChanged(): void;
  /** A body is somewhere else, or no longer in the world, or back in it. */
  moved(id: string): void;
  readonly solver: { readonly hz: number; readonly gravityY: number };
}

/** One loose body and what is kept of it between steps (`free`: its last speed, and what pushed it since). */
interface Loose extends FluidBody {
  readonly id: string;
  /** Its place among all of them, by id. */
  place: number;
  /** What touching other things did to its speed in the last step (the ground's grip on a box that slides). */
  readonly met: PhysicsVec3;
  /** m/s the characters round it gave it since: what holds it (the wall behind it, the ground under a load) takes that back without a knock. */
  readonly pushed: PhysicsVec3;
  awake: boolean;
  /** It was seen awake in the step being read. */
  active: boolean;
  /** It is out of the world: suspended, or fallen below it. */
  off: boolean;
  /** Where the foot that stands on it was when its load last counted as a new one, and the step it stood there last. */
  foot: PhysicsVec3 | null;
  stoodAt: number;
  /** Its last reported knock: the step and how hard. */
  knockedAt: number;
  knockSpeed: number;
  /** The height of the surface at it when it was last looked for (null: no fluid there; undefined: not yet). */
  surface: number | null | undefined;
}

/** What the solver has to move when a body moves: itself, and the fluid that goes with it (kg). */
const heft = (l: Loose): number => l.mass + l.added;
const byPlace = (a: Loose, b: Loose): number => a.place - b.place;

/** A character among the loose bodies, for one step. */
interface Meeting {
  readonly push: CharacterPush3D;
  /** The share of its strength it has not used yet. */
  strength: number;
  /** m/s: where it is about to go. */
  readonly want: PhysicsVec3;
  /** m/s: the speed it brings, less what it gave to the bodies it met so far; and whether it gave any. */
  readonly brings: PhysicsVec3;
  gave: boolean;
  readonly centre: PhysicsVec3;
  /** Half its height, and the gap its sweep keeps (m). */
  readonly half: number;
  readonly skin: number;
  readonly climbCos: number;
  readonly radius: number;
  /** Whether it steps onto what is in its way (found out when something low is). */
  stepsUp: boolean | null;
  readonly plane: PhysicsPlane | null;
  readonly id: string | undefined;
  /** m: what is as close ahead of it is pushed as if it touched it (`LedCharacter3D`). */
  readonly leans: number;
}

/** The nearest contact of a character's capsule with one loose body. */
interface Near {
  readonly loose: Loose;
  readonly distance: number;
  readonly point: PhysicsVec3;
  /** From the character toward the body. */
  readonly n: PhysicsVec3;
}

const ZERO: Readonly<PhysicsVec3> = Object.freeze({ x: 0, y: 0, z: 0 });
const NO_MEETING: BodyMeeting3D = Object.freeze({ move: ZERO, ride: ZERO, shove: ZERO });
const NO_KNOCKS: readonly BodyKnock3D[] = Object.freeze([]);
const NOBODY: readonly string[] = Object.freeze([]);
const IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };
/** A contact this much overhead (the up part of its direction) is something the character jumps into, not something in its way. */
const OVERHEAD = 0.7;

const len = (v: Readonly<PhysicsVec3>): number => Math.hypot(v.x, v.y, v.z);
const dot = (a: Readonly<PhysicsVec3>, b: Readonly<PhysicsVec3>): number => a.x * b.x + a.y * b.y + a.z * b.z;
const vec = (v: Readonly<PhysicsVec3>): PhysicsVec3 => ({ x: v.x, y: v.y, z: v.z });
/** Whether a direction points past a character's side as it goes: it brushes along what is there. */
const atSide = (n: Readonly<PhysicsVec3>, want: Readonly<PhysicsVec3>): boolean => Math.abs(n.x * want.x + n.z * want.z) < ELBOW_SIDE * Math.hypot(n.x, n.z) * Math.hypot(want.x, want.z);
const finite3 = (v: Readonly<PhysicsVec3>): boolean => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

/** A pipeline update (broad phase, contacts, scene queries) in which no time passes: nothing integrates. */
export function refreshWithoutTime(world: RAPIER.World): void {
  const dt = world.timestep;
  world.timestep = 0;
  try {
    world.step();
  } finally {
    world.timestep = dt;
  }
}

/** A loose body's problem in a collider spec, or null. */
export function looseProblem3D(d: unknown): string | null {
  if (typeof d !== 'object' || d === null) return 'dynamic must be an object or absent';
  const s = d as Record<string, unknown>;
  const within = (k: string, lo: number, hi: number): boolean => typeof s[k] === 'number' && Number.isFinite(s[k]) && (s[k] as number) >= lo && (s[k] as number) <= hi;
  if (s['mass'] !== null && !(within('mass', 0, 1e9) && (s['mass'] as number) > 0)) return 'dynamic.mass must be null or a finite number of kilograms above 0';
  if (!within('density', 1e-3, 1e6)) return 'dynamic.density must be a finite number of kg/m³ above 0';
  if (!within('friction', 0, LEVEL_FRICTION)) return `dynamic.friction must be a finite number in [0, ${LEVEL_FRICTION}]`;
  if (!within('bounce', 0, 1)) return 'dynamic.bounce must be a finite number in [0, 1]';
  if (!within('drag', 0, 1e3) || !within('spinDrag', 0, 1e3)) return 'dynamic.drag and dynamic.spinDrag must be finite numbers, 0 or more';
  if (!within('gravityScale', -100, 100)) return 'dynamic.gravityScale must be a finite number';
  if (s['turn'] !== 'free' && s['turn'] !== 'upright' && s['turn'] !== 'fixed') return "dynamic.turn must be 'free', 'upright' or 'fixed'";
  if (typeof s['asleep'] !== 'boolean') return 'dynamic.asleep must be true or false';
  if (!within('impactSpeed', 0, 1e6)) return 'dynamic.impactSpeed must be a finite number of m/s, 0 or more';
  if (!within('buoyancy', 0, 1e3) || !within('fluidDrag', 0, 1e3)) return 'dynamic.buoyancy and dynamic.fluidDrag must be finite numbers, 0 or more';
  return null;
}

/** The body a loose collider is made on. A fast one is swept along its way in the step, so it never passes the thin floor of a voxel world. */
export function looseBodyDesc(d: LooseBodySpec3D): RAPIER.RigidBodyDesc {
  return RAPIER.RigidBodyDesc.dynamic().setLinearDamping(d.drag).setAngularDamping(d.spinDrag).setGravityScale(d.gravityScale).setCcdEnabled(true).setSleeping(d.asleep);
}

/** Lock a loose body to a plane (null: free), and let it turn only the way it does. */
export function lockLoose(body: RAPIER.RigidBody, turn: LooseBodyTurn, plane: PhysicsPlane | null): void {
  lockBody(body, plane);
  if (turn === 'free') return;
  // Upright: about Y only, which a plane never lets it do.
  const about = turn === 'upright' && plane === null;
  body.setEnabledRotations(false, about, false, true);
}

/** Whether a loose body lies still: asleep, or so slow that only the solver's own rounding moves it. What stands on it stays where it is, or neither would ever come to rest. */
export function liesStill(body: RAPIER.RigidBody): boolean {
  return body.isSleeping() || (len(body.linvel()) < STILL_SPEED && len(body.angvel()) < STILL_SPEED);
}

/** Give a made body its weight (over all its shapes), its grip and its bounce. */
export function finishLoose(body: RAPIER.RigidBody, colliders: readonly RAPIER.Collider[], d: LooseBodySpec3D, plane: PhysicsPlane | null): void {
  let volume = 0;
  for (const c of colliders) volume += c.volume();
  const density = d.mass !== null && volume > 0 ? d.mass / volume : d.density;
  for (const c of colliders) {
    c.setDensity(density);
    c.setFriction(d.friction);
    c.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min);
    c.setRestitution(d.bounce);
    c.setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max);
  }
  body.recomputeMassPropertiesFromColliders();
  if (plane !== null || d.turn !== 'free') lockLoose(body, d.turn, plane);
  if (d.asleep) body.sleep();
}

export class LooseBodies implements LooseBodies3D {
  /** By id: every pass over some of them, and so every step, goes in one order. */
  private list: Loose[] = [];
  /** Those that may move in the step to come (`awake`), and those a character stood on in the last one. */
  private readonly moving = new Set<Loose>();
  private readonly stood = new Set<Loose>();
  /** Those a fluid was round when they were last asked for. */
  private readonly afloatOn = new Set<Loose>();
  private readonly byId = new Map<string, Loose>();
  private readonly byBody = new Map<number, Loose>();
  private knocks: BodyKnock3D[] = [];
  /** m/s: the fastest body after the last step (how far ahead a character looks for one that comes at it). */
  private fastest = 0;
  private steps = 0;
  private readonly dt: number;
  /** The speed a character had left after what it gave to the bodies in its way (its sweep stops at them at once, its weight does not), and the step of it. */
  private readonly left = new Map<string | undefined, { speed: PhysicsVec3; at: number }>();
  /** kg: each character's weight, as it met the bodies last. */
  private readonly weights = new WeakMap<MeetingCharacter, number>();
  /** The world the list is of. */
  private listed: RAPIER.World | null = null;
  private readonly query = new RAPIER.Capsule(1, 1);
  private readonly capsule = new RAPIER.Capsule(1, 1);
  private readonly v: PhysicsVec3 = { x: 0, y: 0, z: 0 };
  private readonly t: PhysicsVec3 = { x: 0, y: 0, z: 0 };
  private readonly w: PhysicsVec3 = { x: 0, y: 0, z: 0 };
  private readonly q: PhysicsQuat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly bystanders: Bystanders3D;
  private readonly fluids: Fluids3D;

  constructor(private readonly d: LooseBodiesParts) {
    this.dt = 1 / d.solver.hz;
    this.fluids = new Fluids3D(d.solver);
    this.bystanders = new Bystanders3D({
      world: () => d.world(),
      hz: d.solver.hz,
      groups: d.groups,
      entityOf: (handle) => d.entityOf(handle),
      changed: () => d.standInsChanged(),
      kicks: (id, weight, radius) => this.light(this.byId.get(id)!, weight, radius),
    });
  }

  get count(): number {
    return this.list.length;
  }

  /** The colliders of the world changed (those of `ids` came or went; absent: any may have, or it was rebuilt): the loose ones among them are listed again. */
  relist(ids?: Iterable<string>): void {
    const world = this.d.world();
    let changed = world !== this.listed;
    if (changed) {
      // The world was made anew (a run starts over): nothing is left of what happened in the one before.
      this.listed = world;
      this.byId.clear();
      this.moving.clear();
      this.stood.clear();
      this.afloatOn.clear();
      this.left.clear();
      this.bystanders.forget();
      this.knocks = [];
      this.fastest = 0;
      this.steps = 0;
    }
    for (const id of ids ?? new Set([...this.byId.keys(), ...this.d.specs.keys()])) {
      const l = this.byId.get(id);
      const body = this.d.bodies.get(id);
      const spec = this.d.specs.get(id)?.dynamic;
      if (l !== undefined) {
        if (l.body === body && spec !== undefined) continue;
        this.byId.delete(id);
        this.moving.delete(l);
        this.stood.delete(l);
        this.afloatOn.delete(l);
        changed = true;
      }
      if (spec === undefined || body === undefined) continue;
      const made: Loose = { id, place: 0, body, spec, colliders: this.d.collidersOf.get(id) ?? [], mass: body.mass(), free: { x: 0, y: 0, z: 0 }, met: { x: 0, y: 0, z: 0 }, pushed: { x: 0, y: 0, z: 0 }, awake: false, active: false, off: false, foot: null, stoodAt: -1, knockedAt: -Infinity, knockSpeed: 0, added: 0, wet: null, placed: true, pressed: false, planned: null, surface: undefined };
      if (!body.isSleeping()) this.wakes(made);
      this.byId.set(id, made);
      changed = true;
    }
    if (!changed) return;
    this.list = [...this.byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.byBody.clear();
    this.list.forEach((l, place) => {
      l.place = place;
      this.byBody.set(l.body.handle, l);
    });
    if (this.list.length === 0) this.bystanders.clear();
  }

  /** One may move in the step to come. */
  private wakes(l: Loose): void {
    l.awake = true;
    this.moving.add(l);
  }

  /** The world's queries brought up to date with no time passing: a body in motion keeps the motion it has (the solver, given no time, would leave it another). */
  refresh(): void {
    const kept = [...this.moving].filter((l) => !l.off).map((l) => ({ body: l.body, v: vec(l.body.linvel()), w: vec(l.body.angvel()) }));
    refreshWithoutTime(this.d.world());
    for (const k of kept) {
      k.body.setLinvel(k.v, false);
      k.body.setAngvel(k.w, false);
    }
  }

  // ---- people and animals among them -----------------------------------------------------

  among(people: readonly Bystander3D[]): void {
    this.bystanders.among(people, this.list, this.moving);
  }

  /** The colliders that stand in the world for bystanders. */
  standIns(): Iterable<number> {
    return this.bystanders.handles();
  }

  // ---- the fluids they are in ------------------------------------------------------------

  afloat(fluid: FluidAt3D | null, resting: readonly string[] = NOBODY): void {
    if (fluid === null) {
      // There is none left: what lay on it falls.
      for (const l of this.afloatOn) {
        this.fluids.leave(l);
        l.surface = null;
        if (!l.off && l.body.isSleeping()) l.body.wakeUp();
      }
      this.afloatOn.clear();
      return;
    }
    for (const l of [...this.moving].sort(byPlace)) if (!l.off) this.soak(l, fluid, l.body.isSleeping());
    for (const id of resting) {
      const l = this.byId.get(id);
      if (l !== undefined && !l.off && !l.awake) this.soak(l, fluid, true);
    }
  }

  /** The fluid round one body in this step. */
  private soak(l: Loose, fluid: FluidAt3D, rests: boolean): void {
    const middle = l.body.worldCom(this.t);
    const { reach } = this.fluids.shapeOf(l);
    const f = fluid(l.id, middle, this.fluids.lowest(l), reach);
    // How high the surface is as far as the body can tell: to one that is wholly under it is all the same.
    const surface = f === null ? null : Math.min(f.surfaceY, middle.y + reach);
    const was = l.surface;
    // It came to rest with the surface where it was: another one, one that is gone or a new one moves it on.
    if (rests && (was === null ? surface === null : was !== undefined && surface !== null && Math.abs(surface - was) <= FLUID_LEVEL_CHANGED)) return;
    l.surface = surface;
    if (f === null) this.afloatOn.delete(l);
    else this.afloatOn.add(l);
    // One that was laid down at rest has not been asked for yet.
    if (rests && was === undefined) return;
    if (rests) {
      l.body.wakeUp();
      this.wakes(l);
    }
    if (f === null) this.fluids.leave(l);
    else this.fluids.act(l, f);
  }

  // ---- what a character and the bodies round it do to each other -------------------------

  /** Whether a collider is a loose body no heavier than a character: it gets up under one, its head lifting it. */
  lifts(handle: number, characterId: string | undefined): boolean {
    const l = this.byId.get(this.d.entityOf(handle) ?? '');
    return l !== undefined && l.mass <= (this.weights.get(this.d.character(characterId)) ?? 0);
  }

  /** Whether a collider is a loose body so small and light that a character's feet kick it on. */
  kicks(handle: number, b: MeetingCharacter): boolean {
    const l = this.byId.get(this.d.entityOf(handle) ?? '');
    return l !== undefined && this.light(l, this.weights.get(b) ?? 0, b.shape.radius);
  }

  meet(move: Readonly<PhysicsVec3>, push: CharacterPush3D, characterId?: string, led?: LedCharacter3D): BodyMeeting3D {
    if (this.list.length === 0) return NO_MEETING;
    const b = this.d.character(characterId);
    const last = led ?? b.last;
    this.weights.set(b, push.weight);
    const { radius, halfHeight, offset } = b.shape;
    const hz = this.d.solver.hz;
    const centre = { x: b.position.x + offset.x, y: b.position.y + offset.y, z: b.position.z + offset.z };
    // Its way as asked, and the speed it brings: how it really moved last (a runner a wall stopped brings none), or what
    // a body in its way had left it of that. Where it leans it is told to go on as before: it brings its speed once.
    const leans = led?.leans ?? 0;
    const asked = { x: move.x * hz, y: move.y * hz, z: move.z * hz };
    const want = b.plane !== null ? inPlane(asked, b.plane) : asked;
    const had = last === undefined ? vec(ZERO) : { x: last.applied.x * hz, y: last.applied.y * hz, z: last.applied.z * hz };
    const left = this.left.get(characterId);
    const brings = last !== undefined && left?.at === this.steps - 1 && (leans > 0 || dot(left.speed, want) > dot(had, want)) ? left.speed : had;
    const grounded = last?.grounded === true;
    const under = grounded && typeof last?.groundEntityId === 'string' ? (this.byId.get(last.groundEntityId) ?? null) : null;
    const out = { move: vec(ZERO), ride: vec(ZERO), shove: vec(ZERO) };
    const reach = Math.max(leans + b.tuning.offsetSkin, Math.min(MEET_REACH_MAX, b.tuning.offsetSkin + 0.05 + (len(want) + this.fastest) * 1.5 * this.dt));
    const all = this.around(centre, radius, halfHeight, reach);
    if (under !== null && !under.off) {
      const foot = { x: centre.x, y: centre.y - halfHeight - radius, z: centre.z };
      const on = all.find((k) => k.loose === under && k.n.y < 0);
      this.stand(under, foot, push.weight, on === undefined ? 0 : b.tuning.offsetSkin - on.distance, out);
    }
    // Its strength is there once a step, however many bodies are in the way, and only from the ground.
    const who: Meeting = { push, strength: grounded ? 1 : 0, want, brings: vec(brings), gave: false, centre, half: halfHeight + radius, skin: b.tuning.offsetSkin, climbCos: Math.cos(b.tuning.maxSlopeClimbRad), radius, stepsUp: grounded ? null : false, plane: b.plane, id: characterId, leans };
    // What is in its way first: what is at its sides gets of its strength what is left.
    const near = all.filter((k) => k.loose !== under);
    for (const beside of [false, true]) for (const k of near) if (atSide(k.n, want) === beside) this.touch(k, who, out);
    if (who.gave || leans > 0) this.left.set(characterId, { speed: who.brings, at: this.steps });
    if (b.plane !== null) return { move: inPlane(out.move, b.plane), ride: inPlane(out.ride, b.plane), shove: inPlane(out.shove, b.plane) };
    return out;
  }

  /** The loose bodies within `reach` of a capsule, each by its nearest part, the nearest first. */
  private around(centre: PhysicsVec3, radius: number, halfHeight: number, reach: number): Near[] {
    this.query.halfHeight = halfHeight;
    this.query.radius = radius + reach;
    this.capsule.halfHeight = halfHeight;
    this.capsule.radius = radius;
    const found = new Map<Loose, Near>();
    this.d.world().intersectionsWithShape(centre, IDENTITY_Q, this.query, (collider) => {
      const loose = this.byId.get(this.d.entityOf(collider.handle) ?? '');
      const k = loose === undefined ? null : collider.contactShape(this.capsule, centre, IDENTITY_Q, reach);
      if (loose === undefined || k === null) return true;
      const size = len(k.normal1);
      const best = found.get(loose);
      if (size > 0 && (best === undefined || k.distance < best.distance)) found.set(loose, { loose, distance: k.distance, point: vec(k.point1), n: { x: -k.normal1.x / size, y: -k.normal1.y / size, z: -k.normal1.z / size } });
      return true;
    }, RAPIER.QueryFilterFlags.ONLY_DYNAMIC);
    return [...found.values()].sort((a, b) => a.distance - b.distance || (a.loose.id < b.loose.id ? -1 : 1));
  }

  /**
   * A character stands on the body from now on, or no longer. The solver knows the capsule as a wall, which would hold down
   * what comes up under a foot (and hold it back by its grip): it lets the capsule through what carries it.
   */
  private carries(l: Loose, on: boolean): void {
    if (on) this.stood.add(l);
    else this.stood.delete(l);
    for (const c of l.colliders) this.d.groups.carries(c, on);
  }

  /** The body a character stands on moves it along, and carries its weight where the foot is (`into`: m the foot is nearer than its skin allows). */
  private stand(l: Loose, foot: PhysicsVec3, weight: number, into: number, { move, ride }: { move: PhysicsVec3; ride: PhysicsVec3 }): void {
    if (!liesStill(l.body)) {
      const v = l.body.velocityAtPoint(foot, this.v);
      ride.x = v.x * this.dt;
      ride.y = v.y * this.dt;
      ride.z = v.z * this.dt;
      move.x += ride.x;
      move.z += ride.z;
      // Going down, the character's own fall and its ground snap keep it on.
      if (ride.y > 0) move.y += ride.y;
    }
    // The body came up faster than it went with it.
    if (into > STAND_SLACK) move.y += Math.min(into, STAND_LIFT * this.dt);
    // A foot that stays where it is lets the body come to rest under it, and a body at rest carries it without being asked again.
    const fresh = l.foot === null || l.stoodAt < this.steps - 1 || Math.hypot(foot.x - l.foot.x, foot.y - l.foot.y, foot.z - l.foot.z) > STAND_LOAD_STEP;
    if (fresh) l.foot = foot;
    l.stoodAt = this.steps;
    if (!this.stood.has(l)) this.carries(l, true);
    if (!fresh && l.body.isSleeping()) return;
    // As a force the solver spreads over the step, as it does gravity: the whole of it at once would make a light body shake.
    const load = Math.min(weight, STAND_LOAD_SHARE * heft(l)) * this.d.solver.gravityY;
    l.body.addForceAtPoint({ x: 0, y: load, z: 0 }, foot, fresh);
    l.pushed.y += (load * this.dt) / heft(l);
  }

  /** One body near a character: what each does to the other in this step. */
  private touch(k: Near, who: Meeting, out: { move: PhysicsVec3; shove: PhysicsVec3 }): void {
    const l = k.loose;
    const weight = who.push.weight;
    const n = who.plane !== null ? inPlane(k.n, who.plane) : k.n;
    const flat = Math.hypot(n.x, n.z);
    // Small light things at its feet are kicked on; everything else as low is stepped onto.
    const ahead = flat > 0.15 && who.want.x * n.x + who.want.z * n.z > MEET_LEAN_SPEED * flat;
    const kicked = ahead && n.y > -0.95 && this.light(l, weight, who.radius);
    if (ahead && !kicked && n.y < -MEET_LOW && (who.stepsUp ??= this.d.stepsUp(who.id, n, Math.max(0, k.distance - who.skin)))) return;
    const below = -n.y >= who.climbCos && !kicked;
    const above = n.y > OVERHEAD;
    if (!below && !above && !(flat > 1e-3)) return;
    const d = below ? { x: 0, y: -1, z: 0 } : above ? { x: 0, y: 1, z: 0 } : { x: n.x / flat, y: 0, z: n.z / flat };
    // Pushed at the height of its middle, as far as the capsule reaches there: it slides, and what grips its foot tips it over.
    const com = l.body.worldCom(this.t);
    const at = below || above ? k.point : { x: k.point.x, y: Math.min(who.centre.y + who.half, Math.max(who.centre.y - who.half, com.y)), z: k.point.z };
    const m = this.massAt(l, at, com, d);
    if (m === null) return;
    const speed = l.body.isSleeping() ? 0 : dot(l.body.velocityAtPoint(at, this.v), d);
    const toward = dot(who.want, d);
    // What falls on a character's head meets its capsule in the solver; only its own jump pushes up.
    if (above && !(toward > 0)) return;
    const gap = k.distance - who.skin;
    const leaned = ahead && gap < who.leans;
    // Coming at it, it hits with the speed it brings; going away, it goes as it is about to.
    const closing = Math.max(0, (toward > 0 ? Math.min(toward, dot(who.brings, d)) : toward) - speed);
    const arrives = leaned || gap <= closing * this.dt;
    const bounced = closing > MEET_LEAN_SPEED ? l.spec.bounce : 0;
    const hit = ((weight * m) / (weight + m)) * closing * (1 + bounced);
    let j = arrives ? hit : 0;
    const room = d.y === 0 && atSide(n, who.want) ? Math.min(ELBOW_SPEED, (ELBOW_ROOM - gap) / this.dt) : 0;
    if (toward > 0 || room > 0) {
      // How fast it must go for the next sweep to have its way free, over what the ground takes back from it in the step.
      const way = leaned ? toward * (1 - Math.max(0, gap) / (2 * who.leans)) : Math.min(toward, 2 * toward - gap / this.dt);
      const clear = toward > 0 ? way + Math.min(MEET_GRIP_MAX, Math.max(0, -dot(l.met, d))) : 0;
      const need = Math.max(clear, room) - speed;
      if (!(need > 0)) return;
      // Its strength, on top of its momentum: the faster the thing already goes, the less its legs can add.
      const push = d.y === 0 ? who.push.force * this.dt * Math.max(0, 1 - Math.max(0, speed) / who.push.speed) : 0;
      j = Math.min(m * (need + bounced * closing), hit + push * who.strength);
      if (push > 0) who.strength -= Math.max(0, j - hit) / push;
      const gave = Math.min(j, hit) / weight;
      who.brings.x -= d.x * gave;
      who.brings.y -= d.y * gave;
      who.brings.z -= d.z * gave;
      who.gave ||= gave > 0;
    }
    if (!(j > 0)) return;
    this.impulse(l, { x: d.x * j, y: d.y * j, z: d.z * j }, at, l.pushed);
    this.knock(l, hit / heft(l), who.id ?? null, true, k.point, d);
    // A body that came by itself moves the character on with its share of the blow (its legs answer for its own), and keeps
    // it moving for as long as it comes: a boulder stopped by a capsule that stands still would be a boulder on a wall.
    const own = Math.max(0, -speed);
    const dv = own > MEET_LEAN_SPEED && arrives && d.y === 0 ? (hit * Math.min(1, own / closing)) / weight : 0;
    if (dv < MEET_SHOVE_MIN) return;
    out.shove.x -= d.x * dv;
    out.shove.z -= d.z * dv;
    out.move.x -= d.x * dv * this.dt;
    out.move.z -= d.z * dv * this.dt;
  }

  private light(l: Loose, weight: number, radius: number): boolean {
    return l.mass < MEET_LIGHT_SHARE * weight && this.spread(l) < radius;
  }

  /** How far a body's mass lies from the upright line through its middle (m): small for what a foot kicks (a ball, a can), large for what it stands on (a plank). */
  private spread(l: Loose): number {
    const turns = l.body.effectiveWorldInvInertia().m22;
    return turns > 0 ? Math.sqrt(1 / (turns * heft(l))) : 0;
  }

  /** How heavy a body is to a push along `d` at a point (one off its middle turns it instead of moving it); null: nothing moves it that way. */
  private massAt(l: Loose, at: PhysicsVec3, com: PhysicsVec3, d: PhysicsVec3): number | null {
    const rx = at.x - com.x;
    const ry = at.y - com.y;
    const rz = at.z - com.z;
    const c = { x: ry * d.z - rz * d.y, y: rz * d.x - rx * d.z, z: rx * d.y - ry * d.x };
    const I = l.body.effectiveWorldInvInertia();
    const turn = c.x * (I.m11 * c.x + I.m12 * c.y + I.m13 * c.z) + c.y * (I.m12 * c.x + I.m22 * c.y + I.m23 * c.z) + c.z * (I.m13 * c.x + I.m23 * c.y + I.m33 * c.z);
    const im = l.body.effectiveInvMass(this.v);
    const inverse = im.x * d.x * d.x + im.y * d.y * d.y + im.z * d.z * d.z + turn;
    return inverse > 1e-12 ? 1 / inverse : null;
  }

  /** An impulse on a body, the speed it gives it added to `gave`. */
  private impulse(l: Loose, j: PhysicsVec3, at: PhysicsVec3 | undefined, gave: PhysicsVec3): void {
    if (at !== undefined) l.body.applyImpulseAtPoint(j, at, true);
    else l.body.applyImpulse(j, true);
    const im = l.body.effectiveInvMass(this.v);
    gave.x += j.x * im.x;
    gave.y += j.y * im.y;
    gave.z += j.z * im.z;
    this.wakes(l);
  }

  private knock(l: Loose, speed: number, other: string | null, character: boolean, point: PhysicsVec3, normal: PhysicsVec3): void {
    if (!(speed >= l.spec.impactSpeed) || speed === 0) return;
    if (this.steps - l.knockedAt < KNOCK_QUIET_SECONDS * this.d.solver.hz && speed < l.knockSpeed * KNOCK_LOUDER) return;
    l.knockedAt = this.steps;
    l.knockSpeed = speed;
    this.knocks.push({ entityId: l.id, other, character, speed, point: vec(point), normal: vec(normal) });
  }

  // ---- after the world's step ------------------------------------------------------------

  afterStep(moved: LooseBodyMoved, shoved?: BystanderShoved3D): readonly BodyKnock3D[] {
    if (this.list.length === 0) return NO_KNOCKS;
    if (shoved !== undefined) this.bystanders.read(shoved);
    const moves = [...this.moving];
    this.d.world().forEachActiveRigidBody((body) => {
      const l = this.byBody.get(body.handle);
      if (l === undefined) return;
      l.active = true;
      if (!l.awake) moves.push(l);
    });
    for (const l of this.stood) {
      // The load of this step is over.
      l.body.resetForces(false);
      l.body.resetTorques(false);
      if (l.foot !== null && l.stoodAt === this.steps) continue;
      this.carries(l, false);
      // Nobody stands on it any more: a body that came to rest under a load moves on without it.
      if (l.foot !== null && !l.active && !l.off) l.body.wakeUp();
      l.foot = null;
    }
    this.fastest = 0;
    this.moving.clear();
    for (const l of moves.sort(byPlace)) {
      if (l.pressed) {
        // What the fluid did in this step is over too.
        l.pressed = false;
        l.body.resetForces(false);
        l.body.resetTorques(false);
      }
      if (!l.off) this.read(l, moved);
      l.awake = false;
      if (l.active) this.wakes(l);
      l.active = false;
    }
    this.steps += 1;
    if (this.knocks.length === 0) return NO_KNOCKS;
    const out = this.knocks;
    this.knocks = [];
    return out;
  }

  /** One body after the step: put back on its plane, held to the speed limits, its knocks found, its pose handed on. */
  private read(l: Loose, moved: LooseBodyMoved): void {
    const plane = this.d.specs.get(l.id)?.plane;
    if (plane !== undefined) holdOnPlane(l.body, plane);
    const v = l.body.linvel(this.v);
    const at = l.body.translation(this.t);
    if (!finite3(v) || !finite3(at)) throw new Error(`the loose body "${l.id}" left the numbers the physics engine can hold`);
    // What it would have done touching nothing; what a character gave it counts only when it gave way to it.
    const keep = 1 / (1 + l.spec.drag * this.dt);
    const x = v.x - l.free.x * keep;
    const z = v.z - l.free.z * keep;
    const y = v.y - (l.free.y + this.d.solver.gravityY * l.spec.gravityScale * this.dt) * keep;
    const g = l.pushed;
    const speed = Math.min(Math.hypot(x, y, z), Math.hypot(x - g.x * keep, y - g.y * keep, z - g.z * keep));
    Object.assign(l.met, { x: x - g.x * keep, y: y - g.y * keep, z: z - g.z * keep });
    if (speed >= l.spec.impactSpeed && speed > 0) this.hitSomething(l, speed);
    const w = l.body.angvel(this.w);
    const spin = len(w);
    if (spin > BODY_SPIN_MAX) l.body.setAngvel({ x: (w.x / spin) * BODY_SPIN_MAX, y: (w.y / spin) * BODY_SPIN_MAX, z: (w.z / spin) * BODY_SPIN_MAX }, false);
    const fast = len(v);
    if (fast > BODY_SPEED_MAX) {
      v.x *= BODY_SPEED_MAX / fast;
      v.y *= BODY_SPEED_MAX / fast;
      v.z *= BODY_SPEED_MAX / fast;
      l.body.setLinvel(v, false);
    }
    this.fastest = Math.max(this.fastest, Math.min(fast, BODY_SPEED_MAX));
    l.free.x = v.x;
    l.free.y = v.y;
    l.free.z = v.z;
    Object.assign(l.pushed, ZERO);
    moved(l.id, at, l.body.rotation(this.q));
    this.d.moved(l.id);
    if (at.y < BODY_LOST_Y) this.suspend(l.id, true);
  }

  /** The knock a body took in the step, by the contact that pushed it hardest (none left: it met something it already bounced off). */
  private hitSomething(l: Loose, speed: number): void {
    const world = this.d.world();
    let best = 0;
    let other: RAPIER.Collider | null = null;
    const point = { x: 0, y: 0, z: 0 };
    const normal = { x: 0, y: 1, z: 0 };
    for (const c of l.colliders) {
      const touching: RAPIER.Collider[] = [];
      world.contactPairsWith(c, (o) => void touching.push(o));
      for (const o of touching) {
        world.contactPair(c, o, (manifold, flipped) => {
          let sum = 0;
          let hardest = 0;
          let where = 0;
          for (let i = 0; i < manifold.numContacts(); i += 1) {
            const j = manifold.contactImpulse(i);
            sum += j;
            if (j > hardest) [hardest, where] = [j, i];
          }
          if (!(sum > best)) return;
          best = sum;
          other = o;
          const p = where < manifold.numSolverContacts() ? manifold.solverContactPoint(where) : null;
          Object.assign(point, p === null ? vec(l.body.translation()) : vec(p));
          const out = manifold.normal();
          const s = flipped ? 1 : -1;
          Object.assign(normal, { x: out.x * s, y: out.y * s, z: out.z * s });
        });
      }
    }
    if (other === null) {
      this.knock(l, speed, null, false, l.body.translation(), normal);
      return;
    }
    const handle = (other as RAPIER.Collider).handle;
    const who = this.d.characterOf(handle);
    this.knock(l, speed, who !== null ? (who.id ?? null) : (this.d.entityOf(handle) ?? this.bystanders.entityOf(handle) ?? null), who !== null, point, normal);
  }

  // ---- what scripts, saves and the streaming do with a body -------------------------------

  push(entityId: string, impulse: Readonly<PhysicsVec3>, at?: Readonly<PhysicsVec3>): boolean {
    const l = this.byId.get(entityId);
    if (l === undefined || l.off || !finite3(impulse) || (at !== undefined && !finite3(at))) return false;
    this.impulse(l, vec(impulse), at === undefined ? undefined : vec(at), l.free);
    return true;
  }

  setVelocity(entityId: string, velocity: Readonly<PhysicsVec3>, spin?: Readonly<PhysicsVec3>): boolean {
    const l = this.byId.get(entityId);
    if (l === undefined || l.off || !finite3(velocity) || (spin !== undefined && !finite3(spin))) return false;
    const plane = this.d.specs.get(entityId)?.plane;
    const v = plane !== undefined ? inPlane(velocity, plane) : vec(velocity);
    l.body.setLinvel(v, true);
    if (spin !== undefined) {
      // A direction it cannot turn in keeps no spin (the solver would carry it along unseen).
      const I = l.body.effectiveWorldInvInertia();
      l.body.setAngvel({ x: I.m11 > 0 ? spin.x : 0, y: I.m22 > 0 ? spin.y : 0, z: I.m33 > 0 ? spin.z : 0 }, true);
    }
    Object.assign(l.free, v);
    Object.assign(l.pushed, ZERO);
    this.wakes(l);
    return true;
  }

  place(entityId: string, position: Readonly<PhysicsVec3>, rotation?: Readonly<PhysicsQuat>): boolean {
    const l = this.byId.get(entityId);
    if (l === undefined) return false;
    return this.restore(entityId, { position: vec(position), rotation: rotation ?? { ...l.body.rotation() }, velocity: vec(ZERO), spin: vec(ZERO), asleep: false });
  }

  state(entityId: string): LooseBodyState3D | undefined {
    const l = this.byId.get(entityId);
    if (l === undefined) return undefined;
    const r = l.body.rotation();
    return { position: vec(l.body.translation()), rotation: { x: r.x, y: r.y, z: r.z, w: r.w }, velocity: vec(l.body.linvel()), spin: vec(l.body.angvel()), asleep: l.body.isSleeping() };
  }

  restore(entityId: string, s: LooseBodyState3D): boolean {
    const l = this.byId.get(entityId);
    const turn = Math.hypot(s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w);
    if (l === undefined || !finite3(s.position) || !finite3(s.velocity) || !finite3(s.spin) || !(Math.abs(turn - 1) <= 1e-3)) return false;
    // Out of the world because it fell: it is back where it is put.
    if (l.off) this.suspend(entityId, false);
    const plane = this.d.specs.get(entityId)?.plane;
    const pose = plane !== undefined ? planePose(s.position, s.rotation, plane) : { position: s.position, rotation: s.rotation };
    l.body.setTranslation(pose.position, true);
    l.body.setRotation(pose.rotation, true);
    this.setVelocity(entityId, s.velocity, s.spin);
    l.foot = null;
    l.placed = true;
    l.planned = null;
    l.surface = undefined;
    if (s.asleep) l.body.sleep();
    this.d.moved(entityId);
    return true;
  }

  mass(entityId: string): number | undefined {
    return this.byId.get(entityId)?.mass;
  }

  rest(entityId: string): void {
    const l = this.byId.get(entityId);
    if (l === undefined || l.off) return;
    l.body.sleep();
    l.awake = false;
    this.moving.delete(l);
    Object.assign(l.free, ZERO);
    Object.assign(l.pushed, ZERO);
  }

  suspend(entityId: string, suspended: boolean): void {
    const l = this.byId.get(entityId);
    if (l === undefined || l.off === suspended) return;
    l.off = suspended;
    l.body.setEnabled(!suspended);
    if (!suspended) this.wakes(l);
    this.d.moved(entityId);
  }

  startAt(entityId: string, position: Readonly<PhysicsVec3>, rotation: Readonly<PhysicsQuat>): void {
    const spec = this.d.specs.get(entityId);
    if (spec?.dynamic === undefined) return;
    this.d.specs.set(entityId, { ...spec, position: vec(spec.plane !== undefined ? onPlane(position, spec.plane) : position), rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w } });
  }
}
