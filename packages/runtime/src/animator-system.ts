/**
 * The loaded objects' animators — one `AnimatorMachine` per entity with an
 * `animator` component — and the script API over them (`ctx.animators`).
 *
 * Stepped once per fixed step by the runtime. A player character's
 * animators (a controller's object and its children; each player its own)
 * get `speed` (horizontal, m/s), `grounded`, `velocityY`, `stance`, what it
 * does with its hands (`parkour` and its progress and speeds) and the `landed`
 * trigger from that character's committed motion when their controller has
 * those parameters. The animators of somebody who can be bumped into
 * (`characterBody`) get the same, and the bumps. A networked object's
 * animators (its own and its children's) get the speed and moving parameters
 * its networked transform names, from the motion the engine gave it this
 * step. An animator's start time is
 * its component's `startTime`, or with `randomStart` a number drawn from the
 * game's seed and the object's id, so a replay, a reload and an export start
 * every copy at the same place.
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
import { animatorFamily, animatorMatches, type EntityV3, type SpriteTiming } from '@thirdlight/project-model';

import { AnimatorMachine, animatorSaveProblem, type AnimatorControllerLike, type AnimatorMachineSave, type AnimatorMatchLike, type AnimatorPose, type AnimatorTold } from './animator';
import type { Steering } from './character-moves';
import { MatchedBody } from './matched-body';
import { MotionFrames } from './motion-frames';
import { SpriteSystem, type SpritesSave } from './sprite-system';
import { LookAtState, anglesToward, lookAtSaveProblem, transformPoint, type LookAtLike, type LookAtSave } from './look-at';
import { seededUnit } from './random';
import { invertMat4, mat4, type Mat4 } from '@thirdlight/shared';
import type { CharacterParkourState, ParkourMove } from './ports';
import type { RigPoser } from './rig-pose';
import type { TransformState } from './types';
import type { AnimatorEventRecord, BehaviorAnimatorControl, BehaviorAnimatorHandle } from './types-behavior-world';

/** A script's layer argument: none means the base layer (0, as `state()` reads); one that is not a layer index refuses the play. */
const layerArg = (layer: unknown): number => (layer === undefined ? 0 : typeof layer === 'number' && Number.isInteger(layer) && layer >= 0 ? layer : -1);

/** The number an animator gets for what a player character does with its hands (0: nothing). */
const PARKOUR_NUMBERS: Readonly<Record<ParkourMove, number>> = Object.freeze({ grab: 1, hang: 2, corner: 3, climbUp: 4, jumpUp: 5, leap: 6, wall: 7, vault: 8 });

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
  /** Where a player character's controller is taking it (null: nowhere by its input; absent: nothing steers any). */
  steering?(id: string): Steering | null;
  /** How far what a player character stands on moved it this step (absent: nothing moves). */
  carry?(id: string): readonly [number, number, number];
  /** Switched-off objects (their animators hold their pose). */
  inactive(): ReadonlySet<string>;
  /** The objects whose animators go where another machine's go (absent, undefined: none). */
  led?(): ReadonlySet<string> | undefined;
  /** The networked objects moved this step, with the parameters they feed (none: no networked transform). */
  netFeeds?(): ReadonlyMap<string, NetAnimatorFeed>;
  /** Those who can be bumped into and drive their animators, as they moved in this step (absent: nobody). */
  bodyFeeds?(): BodyFeeds;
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
  /** m/s. */
  readonly velocityY: number;
  /** It came down in this step. */
  readonly landed: boolean;
  /** Somebody bumped into it in this step, and the way that sends it from its own point of view (a unit vector: 1 is right, 1 is forward). */
  readonly bumped: boolean;
  readonly bumpX: number;
  readonly bumpZ: number;
}

/** What each of those is told (asked for once in a step by each animator that steps). */
export type BodyFeeds = Pick<ReadonlyMap<string, BodyAnimatorFeed>, 'size' | 'has' | 'get'>;

interface AnimatorComponentLike {
  controller: string;
  parameters?: Record<string, number | boolean>;
  startTime?: number;
  randomStart?: boolean;
  lookAt?: LookAtLike;
}

interface Animated {
  machine: AnimatorMachine;
  entity: EntityV3;
  /** The look-at constraint's state (when the component has one). */
  look: LookAtState | null;
  /** What its matching states move (when its controller has some). */
  body: MatchedBody | null;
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
const NO_CARRY: readonly [number, number, number] = Object.freeze([0, 0, 0] as const);

/** Tell an animator how the body it belongs to moves. */
function feedBody(machine: AnimatorMachine, f: BodyAnimatorFeed): void {
  machine.feed('speed', f.pace);
  machine.feed('grounded', f.grounded);
  machine.feed('velocityY', f.velocityY);
  if (f.landed) machine.trigger('landed');
  if (!f.bumped) return;
  machine.feed('bumpX', f.bumpX);
  machine.feed('bumpZ', f.bumpZ);
  machine.trigger('bumped');
}

export class AnimatorSystem {
  private readonly controllers = new Map<string, AnimatorControllerLike>();
  private readonly machines = new Map<string, Animated>();
  /** Records of a restored save whose objects are not loaded yet. */
  private readonly waiting = new Map<string, AnimatorSave>();
  /** Parent ids of the loaded entities (the player's model may be a child of the player). */
  private readonly parentOf = new Map<string, string>();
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
    this.control = Object.freeze({
      sprite: (entityId: string) => this.sprites.handle(String(entityId)),
      of: (entityId: string): BehaviorAnimatorHandle | null => {
        const rec = this.machines.get(String(entityId));
        if (rec === undefined) return null;
        const m = rec.machine;
        const num = (v: unknown, d: number): number => (typeof v === 'number' ? v : d);
        const look = rec.look;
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
          set: (name: string, value: number | boolean) => m.set(String(name), value),
          trigger: (name: string) => m.trigger(String(name)),
          get: (name: string) => m.get(String(name)),
          state: (layer?: number) => m.stateName(typeof layer === 'number' && Number.isInteger(layer) && layer >= 0 ? layer : 0),
          play: (state: string, fade?: number, layer?: number, time?: number) => m.play(String(state), num(fade, 0), layerArg(layer), num(time, 0)),
          // Per-instance playback speed and morph weights.
          setSpeed: (speed: number) => m.setSpeed(speed),
          speed: () => m.speed(),
          setMorph: (name: string, weight: number) => m.setMorph(String(name), weight),
          morph: (name: string) => m.morph(String(name)),
        });
      },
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

  /** An entity's pose now, or null without an animator. */
  poseOf(id: string): AnimatorPose | null {
    const rec = this.machines.get(id);
    return rec === undefined ? null : this.poseOfRec(rec);
  }

  /** Every loaded animator's pose (the renderer plays these). */
  poses(): ReadonlyMap<string, AnimatorPose> {
    const out = new Map<string, AnimatorPose>();
    for (const [id, rec] of this.machines) out.set(id, this.poseOfRec(rec));
    return out;
  }

  private poseOfRec(rec: Animated): AnimatorPose {
    const pose = this.posed(rec);
    const look = rec.look?.pose() ?? null;
    return look === null ? pose : { ...pose, look };
  }

  /** The pose before the look-at. */
  private posed({ machine, body }: Animated): AnimatorPose {
    const pose = machine.pose();
    return body === null ? pose : body.posed(pose, machine.matches());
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
      this.machines.set(e.id, { machine: new AnimatorMachine(controller, a.parameters ?? {}, start, stage, body), entity: e, look: a.lookAt !== undefined ? new LookAtState(a.lookAt) : null, body });
    }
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
      this.machines.delete(id);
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
    const { machine, look } = this.machines.get(id)!;
    return { ...machine.told(), ...(look?.target !== undefined ? { t: look.target } : {}), ...(look?.weight !== undefined ? { w: look.weight } : {}) };
  }

  /** Go where another machine's animator of an object is; it said so `late` steps ago. */
  follow(id: string, v: AnimatorTold, late: number): void {
    const rec = this.machines.get(id);
    if (rec === undefined) return;
    rec.machine.follow(v, late, 1 / this.host.hz);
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
  private characterOf(id: string, owners: { readonly size: number; has(id: string): boolean }): string | null {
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
   * z), vertical velocity, its controller's grounding and whether it landed.
   */
  private characterMotion(id: string): { speed: number; vy: number; grounded: boolean; landed: boolean } {
    let m = this.motion.get(id);
    if (m === undefined) {
      m = { wasGrounded: true, lastPos: null };
      this.motion.set(id, m);
    }
    const t = this.host.transformOf(id);
    const grounded = this.host.grounded(id);
    const landed = grounded && !m.wasGrounded;
    m.wasGrounded = grounded;
    if (t === undefined) return { speed: 0, vy: 0, grounded, landed };
    const p = t.position;
    const last = m.lastPos;
    m.lastPos = [p[0], p[1], p[2]];
    if (last === null) return { speed: 0, vy: 0, grounded, landed };
    const hz = this.host.hz;
    return { speed: Math.hypot(p[0] - last[0], p[2] - last[2]) * hz, vy: (p[1] - last[1]) * hz, grounded, landed };
  }

  /** Advance every animator and every sprite by one fixed step. */
  step(): void {
    const fired: AnimatorEventRecord[] = [];
    if (this.machines.size > 0) this.stepMachines(fired);
    if (this.sprites.size > 0) this.sprites.step(fired);
    if (fired.length > 0 || this.fired.length > 0) this.fired = Object.freeze(fired);
  }

  private stepMachines(fired: AnimatorEventRecord[]): void {
    // Every player character's motion once a step (whether or not one of its animators steps).
    const ids = this.host.characterIds();
    const motions = new Map(ids.map((id) => [id, this.characterMotion(id)]));
    const characters = new Set(ids);
    const feeds: ReadonlyMap<string, NetAnimatorFeed> = this.host.netFeeds?.() ?? NO_FEEDS;
    const bodies: BodyFeeds = this.host.bodyFeeds?.() ?? NO_FEEDS;
    const dt = 1 / this.host.hz;
    const off = this.host.inactive();
    const led = this.host.led?.() ?? NOBODY;
    const stepIndex = this.host.stepIndex();
    for (const [id, rec] of this.machines) {
      const machine = rec.machine;
      // A switched-off object's animator holds its pose.
      if (off.size > 0 && off.has(id)) continue;
      const character = this.characterOf(id, characters);
      if (character !== null) {
        const { speed, vy, grounded, landed } = motions.get(character)!;
        machine.feed('speed', speed);
        machine.feed('grounded', grounded);
        machine.feed('velocityY', vy);
        machine.feed('stance', this.host.stanceOf?.(character) ?? 0);
        const hands = this.host.parkourOf?.(character) ?? null;
        machine.feed('parkour', hands === null ? 0 : PARKOUR_NUMBERS[hands.move]);
        machine.feed('parkourProgress', hands?.progress ?? 1);
        machine.feed('parkourAlong', hands?.along ?? 0);
        machine.feed('parkourUp', hands?.up ?? 0);
        if (landed) machine.trigger('landed');
      }
      const body = this.characterOf(id, bodies);
      if (body !== null) feedBody(machine, bodies.get(body)!);
      const net = this.characterOf(id, feeds);
      if (net !== null) {
        const f = feeds.get(net)!;
        if (f.speedParam !== '') machine.feed(f.speedParam, f.speed);
        if (f.movingParam !== '') machine.feed(f.movingParam, f.moving);
      }
      if (rec.body !== null) {
        const steering = character === null ? null : (this.host.steering?.(character) ?? null);
        rec.body.move(machine.matches(), steering, character === null ? NO_CARRY : (this.host.carry?.(character) ?? NO_CARRY), dt);
      }
      for (const e of machine.step(dt, led.has(id))) fired.push(Object.freeze({ entityId: id, name: e.name, clip: e.clip, stepIndex }));
      rec.body?.place(machine.pose(), machine.matches(), dt);
      if (rec.look !== null) this.stepLook(id, rec, rec.look, dt);
    }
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
