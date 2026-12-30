/**
 * The loaded objects' animators — one `AnimatorMachine` per entity with an
 * `animator` component — and the script API over them (`ctx.animators`).
 *
 * Stepped once per fixed step by the runtime; those far from everybody who
 * plays run only a few times a second, and whoever draws them plays their
 * clips on in between (`animator-turns.ts`). A player character's
 * animators (a controller's object and its children; each player its own)
 * get `speed` (horizontal, m/s), `grounded`, `velocityX`, `velocityY` and
 * `velocityZ` (m/s to its right, up and forward), `stance`, what it does with
 * its hands (`parkour` and its progress and speeds) and the `landed` trigger
 * from that character's committed motion when their controller has those
 * parameters. The animators of somebody who can be bumped into
 * (`characterBody`) get the same, and the bumps. A networked object's
 * animators (its own and its children's) get the speed and moving parameters
 * its networked transform names, from the motion the engine gave it this
 * step. An animator's start time is its component's `startTime`, or with
 * `randomStart` a number drawn from the game's seed and the object's id, so a
 * replay, a reload and an export start every copy at the same place.
 *
 * A look-at constraint (`lookAt` on the component) steps after its machine:
 * the target's world position is brought into the model's space and
 * compared with the head bone as the clips pose it (the model's rig, read
 * from its file into the build), and the head chain turns toward it at the
 * turn speed (`look-at.ts`). Its turn is part of the pose, so the renderer
 * and the sockets apply it after the clips.
 *
 * A controller with matching states moves a body (`matched-body.ts`): what steers
 * a player character and what it stands on reach it before the machine
 * steps, and the bones it puts in their place are part of the pose. The look-at
 * and the sockets see them there.
 *
 * The objects' sprites (`sprite-system.ts`) live and step with the animators:
 * they load, leave and start over with the same objects, and what their
 * animations send reaches scripts and sounds as the clips' events do. An
 * animator whose states name a sprite's animations plays them on the sprite of
 * its object, which moves on right after the machines.
 *
 * A save keeps the animators that stand elsewhere than a fresh start brings
 * them: parameters, states and crossfades under way, and what scripts set.
 *
 * Pure and deterministic (no clock, no `Math.random`).
 */
import { animatorFamily, animatorMatches, ANIMATION_RANGE_SIZE, PARKOUR_MOVES, type EntityV3, type SpriteTiming } from '@thirdlight/project-model';

import { AnimatorMachine, animatorSaveProblem, type AnimatorControllerLike, type AnimatorEventFired, type AnimatorMachineSave, type AnimatorMatchLike, type AnimatorPose, type AnimatorTold } from './animator';
import { AnimatorTurns, type Turning } from './animator-turns';
import { MatchedBody } from './matched-body';
import { MotionFrames } from './motion-frames';
import { ONLY_SEEN, type Going } from './motion-path';
import { NearPlayers } from './near-players';
import { poseAfter, poseAhead } from './pose-ahead';
import { SpriteSystem, type SpritesSave } from './sprite-system';
import { LookAtState, anglesToward, lookAtSaveProblem, transformPoint, type LookAtLike, type LookAtSave } from './look-at';
import { seededUnit } from './random';
import { invertMat4, mat4, type Mat4 } from '@thirdlight/shared';
import type { CharacterParkourState } from './ports';
import type { RigPoser } from './rig-pose';
import type { TransformState } from './types';
import type { AnimatorEventRecord, BehaviorAnimatorControl, BehaviorAnimatorHandle } from './types-behavior-world';

/** A script's layer argument: none means the base layer (0, as `state()` reads); one that is not a layer index refuses the play. */
const layerArg = (layer: unknown): number => (layer === undefined ? 0 : typeof layer === 'number' && Number.isInteger(layer) && layer >= 0 ? layer : -1);

/** What the animators read from the runtime. */
export interface AnimatorSystemHost {
  /** Fixed steps per second. */
  readonly hz: number;
  /** The run seed (the project's `random_seed`). */
  readonly seed: number;
  /** The player characters the locomotion parameters describe (the controllers' objects). */
  characterIds(): readonly string[];
  /** A player character's stance as its place in the list of stances (0 standing, 1 crouched, 2 lying down; absent: they stand). */
  stanceOf?(id: string): number;
  /** What a player character does with its hands: the ledge, wall or obstacle it holds or passes (null or absent: nothing). */
  parkourOf?(id: string): CharacterParkourState | null;
  /** An entity's committed transform now. */
  transformOf(id: string): TransformState | undefined;
  /** Whether a player character stands on the ground (its controller's last move). */
  grounded(id: string): boolean;
  /** m: how far what a player character stands on or holds on to took it along in the last step (absent: nothing moves under them). */
  rideOf?(id: string): readonly [number, number, number];
  /** The way the model of a player character faces that turns by itself (rad about +Y; null or absent: it faces as its object does). */
  facing?(id: string): number | null;
  /** Those whose way is known by what moves them: what their matching states choose their clips by (absent, or an object that is none of them: it is only watched). */
  readonly going?: { has(id: string): boolean; of(id: string): Going };
  /** Switched-off objects (their animators hold their pose). */
  inactive(): ReadonlySet<string>;
  /** The objects whose animators go where another machine's go (absent, undefined: none). */
  led?(): ReadonlySet<string> | undefined;
  /** The networked objects moved this step, with the parameters they feed (none: no networked transform). */
  netFeeds?(): ReadonlyMap<string, NetAnimatorFeed>;
  /** Those who can be bumped into and drive their animators, as they moved in this step (absent: nobody). */
  bodyFeeds?(): BodyFeeds;
  /** Who is near somebody who plays (absent: everybody). */
  readonly nearby?: NearPlayers;
  /** m: how large an object is that has an animator (0: nobody knows). */
  sizeOf?(entity: EntityV3): number;
  /** How many steps have run, the one the animators end counted. */
  stepIndex(): number;
  /** The rig of an entity's model (null: no model, or its rig was not read). */
  rigOf(entityId: string): RigPoser | null;
  /** An entity's world matrix (its transform composed up its parents); false when it is not loaded. */
  worldMatrix(entityId: string, out: Mat4): boolean;
  warn(message: string): void;
}

/** What a networked object's motion gives its animators: a ground speed and whether it moves, under the names its transform gives. */
export interface NetAnimatorFeed {
  /** The float parameter the speed goes in ("": none). */
  readonly speedParam: string;
  /** The bool parameter `moving` goes in ("": none). */
  readonly movingParam: string;
  /** Ground speed (m/s) this step. */
  readonly speed: number;
  readonly moving: boolean;
}

/** What the animators of somebody who can be bumped into are told. */
export interface BodyAnimatorFeed {
  /** Ground speed (m/s): its own way, the pushes and the way back. */
  readonly pace: number;
  readonly grounded: boolean;
  /** m/s from its own point of view: to its right, up, and forward. */
  readonly velocityX: number;
  readonly velocityY: number;
  readonly velocityZ: number;
  /** It came down in this step. */
  readonly landed: boolean;
  /** Somebody bumped into it in this step, and the way that sends it from its own point of view (a unit vector: 1 is right, 1 is forward). */
  readonly bumped: boolean;
  readonly bumpX: number;
  readonly bumpZ: number;
}

/** What each of those is told (asked for once in a step by each animator that runs). */
export interface BodyFeeds extends Pick<ReadonlyMap<string, BodyAnimatorFeed>, 'size' | 'has' | 'get'> {
  /** Whether others bump into it now. */
  takesPart?(id: string): boolean;
  /** Those others bump into since this was asked last. */
  take?(): readonly string[];
}

interface AnimatorComponentLike {
  controller: string;
  parameters?: Record<string, number | boolean>;
  startTime?: number;
  randomStart?: boolean;
  lookAt?: LookAtLike;
}

interface Animated extends Turning {
  machine: AnimatorMachine;
  entity: EntityV3;
  /** The look-at constraint's state (when the component has one). */
  look: LookAtState | null;
  /** What its matching states move (when its controller has some). */
  body: MatchedBody | null;
  /** m: how much farther away it is still near, for its size. */
  readonly reach: number;
  /** Its pose is played on until it runs again (`pose-ahead.ts`): it is far from everybody who plays. */
  playsOn: boolean;
  /** What scripts hold of it (made when one first asks). */
  handle: BehaviorAnimatorHandle | null;
}

/** What the animators that run in a step are told of it. */
interface StepNow {
  readonly fired: AnimatorEventRecord[];
  readonly index: number;
  /** The player characters, and how each moved. */
  readonly motions: ReadonlyMap<string, ReturnType<AnimatorSystem['characterMotion']>>;
  readonly net: ReadonlyMap<string, NetAnimatorFeed>;
  readonly bodies: BodyFeeds;
  readonly off: ReadonlySet<string>;
  readonly led: ReadonlySet<string>;
}

/** An animator's record in a save. */
export interface AnimatorSave extends AnimatorMachineSave {
  readonly look?: LookAtSave;
}

/** What a save keeps of the animators and the sprites. No `animators` at all: it was made before saves kept them. */
export interface AnimationSave {
  readonly animators?: Readonly<Record<string, AnimatorSave>>;
  readonly sprites?: SpritesSave;
}

const NO_FEEDS: ReadonlyMap<string, never> = new Map<string, never>();
const NOBODY: ReadonlySet<string> = new Set();
const NO_RIDE = [0, 0, 0] as const;
/** Stands for a pose until somebody asks for it. */
const NOT_POSED: AnimatorPose = Object.freeze({ state: '', clips: [] });

/** A pose with where its animator's object looks. */
function withLook(pose: AnimatorPose, { look }: Animated): AnimatorPose {
  const turned = look?.pose() ?? null;
  return turned === null ? pose : { ...pose, look: turned };
}

/** Tell an animator how the networked object it belongs to moves. */
function feedNet(machine: AnimatorMachine, f: NetAnimatorFeed): void {
  if (f.speedParam !== '') machine.feed(f.speedParam, f.speed);
  if (f.movingParam !== '') machine.feed(f.movingParam, f.moving);
}

/** Tell an animator how the body it belongs to moves. */
function feedBody(machine: AnimatorMachine, f: BodyAnimatorFeed): void {
  machine.feed('speed', f.pace);
  machine.feed('grounded', f.grounded);
  machine.feed('velocityX', f.velocityX);
  machine.feed('velocityY', f.velocityY);
  machine.feed('velocityZ', f.velocityZ);
  if (f.landed) machine.trigger('landed');
  if (!f.bumped) return;
  machine.feed('bumpX', f.bumpX);
  machine.feed('bumpZ', f.bumpZ);
  machine.trigger('bumped');
}

export class AnimatorSystem {
  private readonly controllers = new Map<string, AnimatorControllerLike>();
  private readonly machines = new Map<string, Animated>();
  /** Whose turn it is to run. */
  private readonly turns: AnimatorTurns<Animated, Omit<AnimatorEventRecord, 'stepIndex'>>;
  /** Every animator's pose, and those whose pose is to be made anew when somebody asks. */
  private readonly shown = new Map<string, AnimatorPose>();
  private readonly moved = new Set<Animated>();
  /** s: the end of the last step, by the clock of the simulation. */
  private second = 0;
  /** Records of a restored save whose objects are not loaded yet. */
  private readonly waiting = new Map<string, AnimatorSave>();
  /** Parent ids of the loaded entities (the player's model may be a child of the player). */
  private readonly parentOf = new Map<string, string>();
  /** The animators of each body people bump into, its own and those of what is under it (null: to be found when one is asked for). */
  private ofBodies: Map<string, Animated[]> | null = null;
  private fired: readonly AnimatorEventRecord[] = Object.freeze([]);
  /** The frames of the matching states by rig, or why there are none. */
  private readonly frames = new Map<RigPoser, Map<AnimatorMatchLike, MotionFrames | string>>();
  /** Each player character's grounding and position a step ago (none after a reset). */
  private readonly motion = new Map<string, { wasGrounded: boolean; lastPos: [number, number, number] | null }>();
  /** `ctx.animators`. */
  readonly control: BehaviorAnimatorControl;
  readonly sprites: SpriteSystem;

  constructor(
    controllers: readonly AnimatorControllerLike[],
    private readonly host: AnimatorSystemHost,
    sheets: readonly SpriteTiming[] = [],
  ) {
    for (const c of controllers) this.controllers.set(c.controllerId, c);
    this.sprites = new SpriteSystem(sheets, host);
    this.turns = new AnimatorTurns(host.nearby ?? new NearPlayers(Infinity, host.hz, () => undefined), {
      see: (rec, at) => this.see(rec, at),
      reach: (rec) => rec.reach,
      // Bumps are told as they happen.
      busy: (rec) => {
        if (host.nearby === undefined) return true;
        const bodies = host.bodyFeeds?.();
        const body = bodies?.takesPart === undefined ? null : this.characterOf(rec.id, bodies);
        return body !== null && bodies!.takesPart!(body);
      },
    });
    this.control = Object.freeze({
      sprite: (entityId: string) => this.sprites.handle(String(entityId)),
      of: (entityId: string): BehaviorAnimatorHandle | null => {
        const rec = this.machines.get(String(entityId));
        return rec === undefined ? null : (rec.handle ??= this.handleOf(rec));
      },
    });
  }

  /** What a script holds of an animator: one for as long as it is in the game, since scripts ask for it at every step. */
  private handleOf(rec: Animated): BehaviorAnimatorHandle {
    const m = rec.machine;
    const num = (v: unknown, d: number): number => (typeof v === 'number' ? v : d);
    const look = rec.look;
    /** What a script did shows in the pose before the animator runs again (far from everybody who plays when it does). */
    const shows = <R>(r: R): R => {
      if (!rec.playsOn) this.moved.add(rec);
      return r;
    };
    return Object.freeze({
      setLookTarget: (entityId: string | null) => {
        if (look === null || (entityId !== null && (typeof entityId !== 'string' || entityId.length === 0))) return false;
        if (look.target !== entityId) m.version += 1;
        look.target = entityId;
        return true;
      },
      setLookPoint: (point: readonly [number, number, number]) => {
        if (look === null || !Array.isArray(point) || point.length !== 3 || !point.every((x) => typeof x === 'number' && Number.isFinite(x))) return false;
        look.target = [point[0], point[1], point[2]] as const;
        m.version += 1;
        return true;
      },
      setLookWeight: (weight: number) => {
        if (look === null || typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1) return false;
        if (look.weight !== weight) m.version += 1;
        look.weight = weight;
        return true;
      },
      set: (name: string, value: number | boolean) => (m.get(String(name)) === value ? true : shows(m.set(String(name), value))),
      trigger: (name: string) => m.trigger(String(name)),
      get: (name: string) => m.get(String(name)),
      state: (layer?: number) => m.stateName(typeof layer === 'number' && Number.isInteger(layer) && layer >= 0 ? layer : 0),
      play: (state: string, fade?: number, layer?: number, time?: number) => shows(m.play(String(state), num(fade, 0), layerArg(layer), num(time, 0))),
      // Per-instance playback speed and morph weights.
      setSpeed: (speed: number) => shows(m.setSpeed(speed)),
      speed: () => m.speed(),
      setMorph: (name: string, weight: number) => shows(m.setMorph(String(name), weight)),
      morph: (name: string) => m.morph(String(name)),
    });
  }

  /** The events of the last step, the clips' and the sprites' (scripts see them this step). */
  get events(): readonly AnimatorEventRecord[] {
    return this.fired;
  }

  get size(): number {
    return this.machines.size;
  }

  /** An entity's machine (timeline keys drive it), or undefined. */
  machine(id: string): AnimatorMachine | undefined {
    return this.machines.get(id)?.machine;
  }

  /** An entity's pose, or null without an animator: the same object for as long as nothing changes in it. */
  poseOf(id: string): AnimatorPose | null {
    const rec = this.machines.get(id);
    return rec === undefined ? null : this.poseNow(rec);
  }

  /** s: how long ago a pose was made that is played on (`pose-ahead.ts`; 0: this one is not). */
  poseAge(pose: AnimatorPose): number {
    return pose.since === undefined ? 0 : this.second - pose.since;
  }

  /** Every loaded animator's pose (the renderer plays these): one map, kept up to date, with a new pose where one has changed. */
  poses(): ReadonlyMap<string, AnimatorPose> {
    for (const rec of this.moved) this.poseNow(rec);
    return this.shown;
  }

  private poseNow(rec: Animated): AnimatorPose {
    if (this.moved.size > 0 && this.moved.delete(rec)) this.shown.set(rec.id, this.poseOfRec(rec));
    return this.shown.get(rec.id)!;
  }

  private poseOfRec(rec: Animated): AnimatorPose {
    return withLook(this.posed(rec), rec);
  }

  /** The pose before the look-at. */
  private posed({ machine, body }: Animated): AnimatorPose {
    const pose = machine.pose();
    return body === null ? pose : body.posed(pose, machine.matches());
  }

  /** What somebody far from everybody who plays goes on to from `last`: whoever reads it plays it on until their next turn. */
  private poseAfter(last: AnimatorPose, rec: Animated): AnimatorPose {
    const { machine, body } = rec;
    const age = this.poseAge(last);
    const next = withLook({ ...machine.pose(true), since: this.second }, rec);
    return poseAfter(last, age, body === null ? next : body.carried(next, poseAhead(last, age), machine.matches(true)));
  }

  /** Start an animator for every entity of these that has one (and whose controller exists), and the sprites. */
  add(entities: readonly EntityV3[]): void {
    this.sprites.add(entities);
    this.addMachines(entities);
    this.resume(entities.map((e) => e.id));
  }

  private addMachines(entities: readonly EntityV3[]): void {
    for (const e of entities) {
      if (e.parentId !== undefined) this.parentOf.set(e.id, e.parentId);
      const a = (e.components as { animator?: AnimatorComponentLike }).animator;
      if (a === undefined) continue;
      const controller = this.controllers.get(a.controller);
      if (controller === undefined) continue;
      // A random start comes from the game's seed and the object's id: a replay (or a reload) starts it alike.
      const start = a.randomStart === true ? seededUnit(this.host.seed, 'animator-start', e.id) : (a.startTime ?? 0);
      const stage = animatorFamily(controller) === 'sprite' ? this.sprites.stage(e.id) : null;
      const body = animatorMatches(controller) ? this.bodyOf(e.id) : null;
      this.leaves(e.id);
      const { nearby } = this.host;
      const reach = nearby === undefined ? 0 : nearby.range * Math.max(0, (this.host.sizeOf?.(e) ?? 0) / ANIMATION_RANGE_SIZE - 1);
      const rec: Animated = { id: e.id, near: false, ran: 0, playsOn: false, reach, machine: new AnimatorMachine(controller, a.parameters ?? {}, start, stage, body), entity: e, look: a.lookAt !== undefined ? new LookAtState(a.lookAt) : null, body, handle: null };
      this.machines.set(e.id, rec);
      this.turns.add(rec);
      // The poses are in the order the objects came in, whoever's is asked for first.
      this.shown.set(e.id, NOT_POSED);
      this.moved.add(rec);
    }
    this.ofBodies = null;
  }

  private leaves(id: string): void {
    const rec = this.machines.get(id);
    if (rec === undefined) return;
    this.turns.remove(rec);
    this.moved.delete(rec);
    this.shown.delete(id);
    this.machines.delete(id);
    this.ofBodies = null;
  }

  /** Where an animator's object is on the ground (false: it is not in the game). */
  private see({ id }: Animated, at: { x: number; z: number }): boolean {
    const p = this.parentOf.has(id) ? null : this.host.transformOf(id)?.position;
    if (p !== undefined && p !== null) {
      at.x = p[0];
      at.z = p[2];
      return true;
    }
    if (!this.host.worldMatrix(id, this.mWorld)) return false;
    at.x = this.mWorld[12]!;
    at.z = this.mWorld[14]!;
    return true;
  }

  /** The body of an object's matching states. */
  private bodyOf(id: string): MatchedBody {
    return new MatchedBody({
      rig: () => {
        const rig = this.host.rigOf(id);
        if (rig === null) this.warnOnce(`match:${id}`, `animator on "${id}": its model's rig is not in the build; its matching states show their first clip`);
        return rig;
      },
      framesOf: (rig, motion) => {
        const of = this.frames.get(rig) ?? new Map<AnimatorMatchLike, MotionFrames | string>();
        this.frames.set(rig, of);
        const frames = of.get(motion) ?? MotionFrames.of(rig, motion);
        of.set(motion, frames);
        if (typeof frames !== 'string') return frames;
        this.warnOnce(`match:${id}`, `animator on "${id}": a matching state shows its first clip only: ${frames}`);
        return null;
      },
      worldMatrix: (out) => this.host.worldMatrix(id, out),
      phase: seededUnit(this.host.seed, 'animator-match', id),
    });
  }

  remove(ids: ReadonlySet<string>): void {
    this.sprites.remove(ids);
    for (const id of ids) {
      this.leaves(id);
      this.parentOf.delete(id);
    }
  }

  /** Back to the entry states (a replay or a new run). */
  reset(): void {
    this.waiting.clear();
    this.sprites.reset();
    this.startOver();
    this.fired = Object.freeze([]);
    this.motion.clear();
  }

  private startOver(): void {
    this.turns.forget();
    this.addMachines([...this.machines.values()].map((r) => r.entity));
  }

  // ---- another machine's -------------------------------------------------------

  /** Another number whenever `told` may say something else (undefined: the object has no animator). */
  changesOn(id: string): number | undefined {
    return this.machines.get(id)?.machine.version;
  }

  /** Whether one that has just been started comes to where an object's animator is by itself. */
  asStarted(id: string): boolean {
    const rec = this.machines.get(id);
    return rec === undefined || (rec.machine.asStarted() && rec.look?.kept() !== true);
  }

  /** Where an object's animator stands, for the one of another machine. */
  told(id: string): AnimatorTold {
    const rec = this.machines.get(id)!;
    const { machine, look } = rec;
    return { ...machine.told(this.host.hz, this.turns.ago(rec)), ...(look?.target !== undefined ? { t: look.target } : {}), ...(look?.weight !== undefined ? { w: look.weight } : {}) };
  }

  /** Go where another machine's animator of an object is; it said so `late` steps ago. */
  follow(id: string, v: AnimatorTold, late: number): void {
    const rec = this.machines.get(id);
    if (rec === undefined) return;
    // (One that is far away has the steps since its last turn still to go.)
    rec.machine.follow(v, late - this.turns.ago(rec), 1 / this.host.hz);
    if (!rec.playsOn) this.moved.add(rec);
    if (rec.look === null) return;
    rec.look.target = v.t;
    rec.look.weight = v.w;
  }

  // ---- saves -------------------------------------------------------------------

  saveState(): AnimationSave {
    const rows: Record<string, AnimatorSave> = Object.fromEntries(this.waiting);
    for (const [id, { machine, look }] of this.machines) {
      if (machine.kept() || look?.kept() === true) rows[id] = { ...machine.save(), ...(look !== null ? { look: look.save() } : {}) };
    }
    const sprites = this.sprites.saveState(new Set(Object.keys(rows)));
    return {
      ...(this.controllers.size > 0 ? { animators: Object.fromEntries(Object.entries(rows).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) } : {}),
      ...(Object.keys(sprites).length > 0 ? { sprites } : {}),
    };
  }

  /** Why saved animators and sprites cannot be restored (null: they can). */
  checkState(v: { readonly animators?: unknown; readonly sprites?: unknown }): string | null {
    const rows = v.animators;
    if (rows !== undefined && (typeof rows !== 'object' || rows === null || Array.isArray(rows))) return "the components section's animators map objects to where their animators stood";
    for (const [id, row] of Object.entries((rows ?? {}) as Record<string, unknown>)) {
      const problem = animatorSaveProblem(row) ?? lookAtSaveProblem((row as AnimatorSave).look);
      if (problem !== null) return `the animator of "${id.slice(0, 64)}" ${problem}`;
    }
    return v.sprites === undefined ? null : this.sprites.checkState(v.sprites);
  }

  /** Every animator and sprite where the save left it; one it does not name starts over. A save made before animators were kept leaves them as they are. */
  restoreState(v: AnimationSave): void {
    this.sprites.restoreState(v.sprites);
    if (v.animators !== undefined) {
      this.waiting.clear();
      for (const [id, row] of Object.entries(v.animators)) this.waiting.set(id, row);
      this.startOver();
    }
    this.resume([...this.machines.keys(), ...this.sprites.pictures.keys()]);
  }

  /** The loaded ones of `ids` where the restored save left them: the animators first, then the sprites they play. */
  private resume(ids: readonly string[]): void {
    for (const id of this.waiting.size > 0 ? ids : []) {
      const rec = this.machines.get(id);
      const row = this.waiting.get(id);
      if (rec === undefined || row === undefined) continue;
      this.waiting.delete(id);
      rec.machine.restore(row);
      if (row.look !== undefined) rec.look?.restore(row.look);
    }
    this.sprites.resume(ids);
  }

  /** The object of `owners` (player characters, networked objects) an object is or is under, or null. */
  private characterOf(id: string, owners: { readonly size?: number; has(id: string): boolean }): string | null {
    if (owners.size === 0) return null;
    let cur: string | undefined = id;
    for (let depth = 0; cur !== undefined && depth < 64; depth++) {
      if (owners.has(cur)) return cur;
      cur = this.parentOf.get(cur);
    }
    return null;
  }

  /**
   * A player character's motion over the last step: horizontal speed (x and
   * z) and vertical velocity, both as seen from what it stands on or holds
   * on to (who stands still on a raft that drifts does not walk), its
   * controller's grounding and whether it landed.
   */
  private characterMotion(id: string): { speed: number; vx: number; vy: number; vz: number; grounded: boolean; landed: boolean } {
    let m = this.motion.get(id);
    if (m === undefined) {
      m = { wasGrounded: true, lastPos: null };
      this.motion.set(id, m);
    }
    const t = this.host.transformOf(id);
    const grounded = this.host.grounded(id);
    const landed = grounded && !m.wasGrounded;
    m.wasGrounded = grounded;
    const still = { speed: 0, vx: 0, vy: 0, vz: 0, grounded, landed };
    if (t === undefined) return still;
    const p = t.position;
    const last = m.lastPos;
    m.lastPos = [p[0], p[1], p[2]];
    if (last === null) return still;
    const { hz } = this.host;
    const [rx, ry, rz] = this.host.rideOf?.(id) ?? NO_RIDE;
    const [x, y, z] = [(p[0] - last[0] - rx) * hz, (p[1] - last[1] - ry) * hz, (p[2] - last[2] - rz) * hz];
    const yaw = this.host.facing?.(id) ?? 2 * Math.atan2(t.rotation[1], t.rotation[3]);
    const [ax, az] = [Math.sin(yaw), Math.cos(yaw)];
    return { speed: Math.hypot(x, z), vx: z * ax - x * az, vy: y, vz: x * ax + z * az, grounded, landed };
  }

  /** Advance every animator and every sprite by one fixed step. */
  step(): void {
    const fired: AnimatorEventRecord[] = [];
    if (this.machines.size > 0) this.stepMachines(fired);
    if (this.sprites.size > 0) this.sprites.step(fired);
    if (fired.length > 0 || this.fired.length > 0) this.fired = Object.freeze(fired);
  }

  private stepMachines(fired: AnimatorEventRecord[]): void {
    this.second = this.host.stepIndex() / this.host.hz;
    // Every player character's motion once a step (whether or not one of its animators steps).
    const now: StepNow = {
      fired,
      index: this.host.stepIndex(),
      motions: new Map(this.host.characterIds().map((id) => [id, this.characterMotion(id)])),
      net: this.host.netFeeds?.() ?? NO_FEEDS,
      bodies: this.host.bodyFeeds?.() ?? NO_FEEDS,
      off: this.host.inactive(),
      led: this.host.led?.() ?? NOBODY,
    };
    // A bump is felt when it happens, also by who was far from everybody until then.
    for (const id of now.bodies.take?.() ?? []) for (const rec of this.animatorsOf(id, now.bodies)) this.turns.joins(rec);
    this.turns.step((rec, steps) => this.run(rec, steps, now));
    for (const e of this.turns.told()) if (this.machines.has(e.entityId)) fired.push(Object.freeze({ ...e, stepIndex: now.index }));
  }

  private animatorsOf(body: string, bodies: BodyFeeds): readonly Animated[] {
    if (this.ofBodies === null) {
      this.ofBodies = new Map();
      for (const rec of this.machines.values()) {
        const id = this.characterOf(rec.id, bodies);
        if (id === null) continue;
        const those = this.ofBodies.get(id);
        if (those === undefined) this.ofBodies.set(id, [rec]);
        else those.push(rec);
      }
    }
    return this.ofBodies.get(body) ?? [];
  }

  /** An animator goes on by `steps` steps. */
  private run(rec: Animated, steps: number, now: StepNow): void {
    const { machine, entity: { id } } = rec;
    if (now.off.size > 0 && now.off.has(id)) {
      this.holds(rec);
      return;
    }
    const last = rec.near ? null : this.poseNow(rec);
    const { hz } = this.host;
    // Who has come near went on as they did until this step: what they are told now begins in it.
    const before = rec.near ? steps - 1 : 0;
    const led = now.led.has(id);
    if (before > 0) this.tells(rec, machine.step(before / hz, led), steps, now);
    const character = this.characterOf(id, now.motions);
    if (character !== null) this.feedCharacter(machine, character, now.motions.get(character)!);
    const body = this.characterOf(id, now.bodies);
    if (body !== null) feedBody(machine, now.bodies.get(body)!);
    const net = this.characterOf(id, now.net);
    if (net !== null) feedNet(machine, now.net.get(net)!);
    const dt = steps / hz;
    if (rec.body !== null) {
      const { going } = this.host;
      const of = going === undefined ? null : this.characterOf(id, going);
      rec.body.move(machine.matches(), of === null ? ONLY_SEEN : going!.of(of), dt);
    }
    this.tells(rec, machine.step((steps - before) / hz, led), steps, now);
    if (rec.near) rec.body?.place(machine.pose(), machine.matches(), dt);
    if (rec.look !== null) this.stepLook(id, rec, rec.look, dt);
    rec.playsOn = last !== null;
    if (last === null) this.moved.add(rec);
    // Made now, whoever reads it and when: what one shows comes from what it showed last.
    else this.shown.set(id, this.poseAfter(last, rec));
  }

  /** The events of an animator's clips in the `steps` steps it went on by: what somebody far away did since their last turn is told as long after it. */
  private tells({ near, entity: { id } }: Animated, events: readonly AnimatorEventFired[], steps: number, now: StepNow): void {
    for (const { name, clip, ago } of events) {
      const later = near ? 0 : Math.max(0, steps - 1 - Math.floor(ago * this.host.hz + 1e-6));
      if (later > 0) this.turns.tell({ entityId: id, name, clip }, later);
      else now.fired.push(Object.freeze({ entityId: id, name, clip, stepIndex: now.index }));
    }
  }

  /** A switched-off object's animator holds its pose. */
  private holds(rec: Animated): void {
    if (!rec.playsOn) return;
    rec.playsOn = false;
    this.moved.add(rec);
  }

  private feedCharacter(machine: AnimatorMachine, id: string, { speed, vx, vy, vz, grounded, landed }: ReturnType<AnimatorSystem['characterMotion']>): void {
    machine.feed('speed', speed);
    machine.feed('grounded', grounded);
    machine.feed('velocityX', vx);
    machine.feed('velocityY', vy);
    machine.feed('velocityZ', vz);
    machine.feed('stance', this.host.stanceOf?.(id) ?? 0);
    const hands = this.host.parkourOf?.(id) ?? null;
    machine.feed('parkour', hands === null ? 0 : PARKOUR_MOVES.indexOf(hands.move) + 1);
    machine.feed('parkourProgress', hands?.progress ?? 1);
    machine.feed('parkourAlong', hands?.along ?? 0);
    machine.feed('parkourUp', hands?.up ?? 0);
    if (landed) machine.trigger('landed');
  }

  private readonly mWorld = mat4();
  private readonly mInv = mat4();
  private readonly mNode = mat4();
  private readonly warned = new Set<string>();

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key) || this.warned.size > 256) return;
    this.warned.add(key);
    this.host.warn(message);
  }

  /** One look-at step: the angles toward the target from the head as the clips pose it. */
  private stepLook(id: string, rec: Animated, look: LookAtState, dt: number): void {
    const { machine } = rec;
    const c = look.config;
    let weight = look.weight ?? c.weight ?? 1;
    if (c.weightParameter !== undefined) {
      const v = machine.get(c.weightParameter);
      if (v === undefined) this.warnOnce(`param:${id}`, `animator look-at on "${id}": the controller has no parameter "${c.weightParameter}" (its weight reads 0)`);
      weight *= typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
    }
    const target = look.target !== undefined ? look.target : (c.target ?? (c.point !== undefined ? ([c.point[0]!, c.point[1]!, c.point[2]!] as const) : null));
    let wanted: { yaw: number; pitch: number } | null = null;
    let world: readonly number[] | null = null;
    if (typeof target === 'string') {
      // A target that is not loaded (yet, or any more) reads as no target: the head turns back.
      if (this.host.worldMatrix(target, this.mWorld)) world = [this.mWorld[12]!, this.mWorld[13]!, this.mWorld[14]!];
    } else if (target !== null) world = target;
    if (world !== null && weight > 0) {
      const rig = this.host.rigOf(id);
      const head = rig?.nodeIndex(c.head.bone) ?? -1;
      if (rig === null || rig === undefined) this.warnOnce(`rig:${id}`, `animator look-at on "${id}": its model's rig is not in the build; the head does not turn`);
      else if (head < 0) this.warnOnce(`bone:${id}`, `animator look-at on "${id}": its model has no bone "${c.head.bone}"; the head does not turn`);
      else if (this.host.worldMatrix(id, this.mWorld)) {
        rig.nodeMatrix(head, this.posed(rec), this.mNode);
        invertMat4(this.mInv, this.mWorld);
        wanted = anglesToward([this.mNode[12]!, this.mNode[13]!, this.mNode[14]!], transformPoint(this.mInv, world));
      }
    }
    look.step(wanted, weight, dt);
  }
}
