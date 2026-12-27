/**
 * The gameplay building blocks, run by the runtime every fixed
 * step (deterministic; a replay plays the same):
 *
 * - movers (and doors: movers that start on a signal) follow their waypoints;
 *   a mover with a collider is a kinematic platform, and the player standing
 *   on it moves with it;
 * - triggers and switches emit signals (seen by movers and scripts in the
 *   next step);
 * - the generic primitives (health, collectibles, patrols, hitboxes) run in
 *   `primitives.ts`.
 *
 * The blocks test the player characters (the controllers' objects; several
 * in local co-op, each with its own capsule).
 *
 * Boxes (triggers, switches) are centred on their entity.
 *
 * A trigger may be a circle (centred on its entity, tested
 * against the player's capsule itself), may emit its signal every step while
 * the player is inside (`mode: "stay"`), and records `enter`/`exit` events
 * that the scripts owning it read in the next step (`ctx.events`).
 *
 * Movers are posed on the physics port (their full position and their
 * entity's rotation) and carry and push the player; colliders scripts drive
 * are posed with them; triggers are volumes — a box (turned with its entity),
 * a sphere or a capsule standing along its entity's Y — tested exactly
 * against the character's capsule, and a switch's box the same way. A flat
 * trigger reads as its solid form: a circle is the sphere of its radius, a
 * box without a depth is as deep as it is wide (on a plane through them, the
 * same areas).
 */
import type { ActionFrame } from './actions';
import type { KinematicPose3D, PhysicsPlane, PhysicsPort3D } from './ports';
import { BLOCK_DEFAULTS, SWITCH_DEFAULT_ACTION, type EntityV3 } from '@thirdlight/project-model';
import type { BehaviorMessage, PlayerCapsule, PrimitiveEventRecord, TransformState, TriggerEventRecord } from './types';
import { colliderShape3DOf, shapeAabb3, solidShapeOf } from './collider-specs';
import { GameCounters } from './counters';
import { playerCapsuleOf } from './scene-set';
import { ClimbMarks, type VoxelClimb } from './climb-marks';
import { boxSpecOf, capsuleBoxOf, MoverCarry, type CharacterBoxSpec, type PosedBody } from './mover-carry';
import { controllerCapsuleOffsetZ, controllerTuningOf } from '@thirdlight/project-model';
import { rotate3, segmentBoxDistance2, segmentPointDistance2, segmentSegmentDistance2, sub3, type V3 } from './geometry3';
import { ModelFacers } from './model-facers';
import { advancePath, pathLengths, reversePath, type PathState } from './path-follower';
import { Primitives, type PushedHook, type WalkersHook } from './primitives';

/**
 * Script messages per step (`ctx.messages.send`): far above what
 * game logic sends in one step, small enough to bound the per-step lists.
 */
export const MAX_MESSAGES_PER_STEP = 256;
/** The longest signal name (`ctx.signals.emit` ignores longer ones). */
export const MAX_SIGNAL_NAME = 64;

/**
 * The mover's tuning is its data; `BLOCK_DEFAULTS` are the values
 * used when a field is absent (the constants every project played with before).
 */
const D = BLOCK_DEFAULTS;

type Vec3 = [number, number, number];

/** The path fields (points, lengths, speed, mode, wait, easing and the position along it) are shared with the waypoint patrol. */
interface Mover extends PathState {
  id: string;
  startOn: string | null;
  /** The signals that hold it, toggle it, turn it around and send a once-mover back to its start (null: none). */
  stopOn: string | null;
  toggleOn: string | null;
  reverseOn: string | null;
  returnOn: string | null;
  /** The authored speed and moving flag (a new run restores them; scripts write `speed` and `active`). */
  authoredSpeed: number;
  authoredActive: boolean;
  // state
  started: boolean;
  /** False — it holds where it is (still posed and solid). */
  active: boolean;
  /** The most it pushes a player per step (its `maxPush` m/s over the step rate). */
  pushStep: number;
  /** The entity's rotation (a mover translates, it does not turn), and its collider's box around its position (null: no collider). */
  rotation: [number, number, number, number];
  aabb: { min: Vec3; max: Vec3 } | null;
}

interface Trigger {
  id: string;
  signal: string;
  exitSignal: string | null;
  once: boolean;
  /** Emit the signal every step while inside. */
  stay: boolean;
  inside: boolean;
  /** The player characters inside now (`inside`: any is). */
  by: Set<string>;
  spent: boolean;
  /** The volume — a box's half extents with depth, a sphere, or a capsule (its centre-segment half length). */
  volume: { kind: 'box'; half: Vec3 } | { kind: 'sphere'; radius: number } | { kind: 'capsule'; radius: number; halfSegment: number };
  /** The scene transition an entry starts (null: none). */
  transition: SceneTransitionRequest | null;
}

/** A trigger's scene transition, as the runtime carries it out. */
export interface SceneTransitionRequest {
  readonly scene: string;
  readonly spawn: string | null;
  readonly unload: readonly string[];
  /** Seconds the view fades out before the swap and back in after it (0: none), and its colour. */
  readonly fade?: number;
  readonly fadeColor?: string;
}

function transitionOf(v: unknown): SceneTransitionRequest | null {
  if (typeof v !== 'object' || v === null) return null;
  const t = v as { scene?: unknown; spawn?: unknown; unload?: unknown; fade?: unknown; fadeColor?: unknown };
  if (typeof t.scene !== 'string') return null;
  return Object.freeze({
    scene: t.scene,
    spawn: typeof t.spawn === 'string' ? t.spawn : null,
    unload: Object.freeze(Array.isArray(t.unload) ? t.unload.filter((x): x is string => typeof x === 'string') : []),
    ...(typeof t.fade === 'number' && Number.isFinite(t.fade) && t.fade > 0 ? { fade: Math.min(5, t.fade) } : {}),
    ...(typeof t.fadeColor === 'string' ? { fadeColor: t.fadeColor } : {}),
  });
}

interface Switch {
  id: string;
  /** Its box's half extents with depth (absent depth: the width), turned with its entity. */
  half3: Vec3;
  signal: string;
  mode: 'interact' | 'stand';
  /** The input action an interact switch reads. */
  action: string;
  once: boolean;
  inside: boolean;
  spent: boolean;
}

/** A player character's capsule: its centre segment's ends and its radius. */
interface Capsule3 {
  id: string;
  a: Vec3;
  b: Vec3;
  r: number;
}

/** Whether a capsule (segment a–b, radius r) reaches into a box (half extents about `at`, turned by `q`): closer than its radius. */
function capsuleInBox(a: Vec3, b: Vec3, r: number, at: Vec3, q: readonly number[], half: Vec3): boolean {
  return segmentBoxDistance2(rotate3(q, sub3(a, at), true), rotate3(q, sub3(b, at), true), half) < r * r;
}

/** Each player character's capsule (those in the game), in controller order. */
function capsulesOf(chars: readonly CharacterBoxSpec[], curr: ReadonlyMap<string, TransformState>): Capsule3[] {
  const caps: Capsule3[] = [];
  for (const ch of chars) {
    const t = curr.get(ch.id);
    if (t === undefined) continue;
    const p = t.position;
    const seg = Math.max(0, ch.hh - ch.hw);
    const c: Vec3 = [p[0] + ch.ox, p[1] + ch.oy, p[2] + ch.oz];
    caps.push({ id: ch.id, a: [c[0], c[1] - seg, c[2]], b: [c[0], c[1] + seg, c[2]], r: ch.hw });
  }
  return caps;
}

/**
 * Whether a switch sends its signal this step: a
 * stand switch as a player character arrives on it, an interact switch while
 * one is on it and its action (absent: interact) is pressed; `once` spends it.
 */
function switchFires(s: Switch, inside: boolean, pressed: boolean): boolean {
  const fire = s.mode === 'stand' ? inside && !s.inside : pressed;
  s.inside = inside;
  if (!fire || s.spent) return false;
  if (s.once) s.spent = true;
  return true;
}

/** A climb volume the character is in: its object and its world up and across axes (unit vectors). */
export interface ClimbVolumeView {
  readonly id: string;
  readonly up: readonly [number, number, number];
  readonly across: readonly [number, number, number];
}

/** A request to the renderer's effect player (presentation only). */
export interface BlocksEffectRequest {
  op: 'play' | 'stop';
  effectId: string;
  entityId: string | null;
  position: Vec3;
  source: 'component';
}

/** A player character the blocks test (a player controller's object). */
export interface BlocksCharacter {
  readonly id: string;
  /**
   * Its capsule. The blocks test its bounding box: half width `radius`,
   * half height `halfHeight + radius`, centred at its position plus `offset`.
   */
  readonly capsule: PlayerCapsule;
  /** The gap its controller keeps from the world (its `skin`; a pushing mover keeps it). */
  readonly skin: number;
  /** Its capsule centre offset along Z. */
  readonly offsetZ: number;
}

/** A player controller's object as the blocks test it: its own capsule (its controller's, else the default), skin and capsule depth offset. */
export function blocksCharacterOf(entity: EntityV3): BlocksCharacter {
  const controller = (entity.components as { controller?: unknown }).controller;
  return { id: entity.id, capsule: playerCapsuleOf(controller), skin: controllerTuningOf(controller).skin, offsetZ: controllerCapsuleOffsetZ(controller) };
}

export interface BlocksHost {
  readonly hz: number;
  readonly curr: Map<string, TransformState>;
  /** The player characters the blocks test, in controller order (none: a game without a player). */
  readonly characters: readonly BlocksCharacter[];
  /** The player character a call that names none means (absent: the first of them). */
  meantCharacter?(): string | undefined;
  /** The collider entity a player character stands on, or null. */
  groundEntityId(characterId: string): string | null;
  /** The object a player character holds on to with its hands (absent or null: none): it is carried by it instead of by its ground. */
  heldEntityId?(characterId: string): string | null;
  /** How far a body physics moves goes in this step at a place of the world (m), or null: the object is none (absent: a game without them). */
  looseMotion?(entityId: string, at: readonly [number, number, number]): readonly [number, number, number] | null;
  /** The voxel worlds, for what a character may hold of their materials (absent: a game without one). */
  readonly voxels?: VoxelClimb;
  /** The plane a player character is locked to now (absent or null: free); a mover's push keeps to it. */
  characterPlane?(characterId: string): PhysicsPlane | null;
  /** Play or stop a visual effect (presentation only; the simulation never reads it back). */
  effect?(request: BlocksEffectRequest): void;
  /** The physics port movers are posed on and walkers probe (absent: a game without physics). */
  readonly physics3d?: PhysicsPort3D;
  /** The project's gravity (m/s² along Y) and fall speed cap (m/s) for gravity bodies (absent: −19.62, −30). */
  readonly gravityY?: number;
  readonly maxFallSpeed?: number;
  /**
   * The colliders that follow a moving object (a script's, a timeline's,
   * a mover's child), where they are now — posed as kinematic bodies with the
   * movers, pushing the player out of their box (relative to `position`) as a mover does.
   */
  scriptColliders3D?(): readonly { entityId: string; position: Vec3; rotation: readonly number[]; aabb?: { min: Vec3; max: Vec3 } | null }[];
  /** The character entered a trigger with a scene transition (the runtime loads, unloads and moves it). */
  sceneTransition?(triggerId: string, transition: SceneTransitionRequest): void;
  /** Whether a body is outside the loaded collision this step (it stands still; absent: none is). */
  suspended?(id: string): boolean;
  /** Those who can be bumped into (absent: nobody is). */
  readonly pushed?: BlocksPushedHook;
  /** Those who walk by themselves (absent: nobody does). */
  readonly walkers?: BlocksWalkersHook;
  /** The machines of an online game (absent: this one is alone). */
  readonly online?: BlocksOnlineHook | null;
}

/** What the blocks ask about those who walk by themselves, besides what a patrol does. */
export interface BlocksWalkersHook extends WalkersHook {
  /** Everybody who is on their way takes a step. */
  step(): void;
}

/** What the blocks ask about the machines of an online game, and tell them. */
export interface BlocksOnlineHook {
  /** The objects another machine decides: where they are is told, and nothing here moves them or tests for them. */
  readonly away: ReadonlySet<string>;
  /** The switched-off objects (`off`) with those. */
  idleWith(off: ReadonlySet<string>): ReadonlySet<string>;
  /** An object sent a signal. */
  signaled(signal: string, from: string): void;
  /** Something happened to an object (not a contact: every machine sees those by itself). */
  noted(e: PrimitiveEventRecord): void;
  /** A hitbox hit an object with health. False: that is this machine's to count. */
  hitElsewhere(id: string, amount: number, source: string): boolean;
}

/** What the blocks ask about them, besides what a patrol does. */
export interface BlocksPushedHook extends PushedHook {
  /** The scripts and the servers have written where their objects are. */
  noteWrites(): void;
  /** How far an object went by itself, pushes left out (null: nobody pushes it): somebody pushed does not turn to where they are pushed. */
  walked(id: string): { readonly x: number; readonly z: number } | null;
}

// ---- 3D geometry (in geometry3.ts) ---------------------

export { segmentBoxDistance2, segmentPointDistance2, segmentSegmentDistance2 } from './geometry3';

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** The shared frozen empties of a quiet step. */
const NO_TRIGGER_EVENTS: readonly TriggerEventRecord[] = Object.freeze([]);
const NO_QUEUED_MESSAGES: readonly { message: BehaviorMessage; to: string | null }[] = Object.freeze([]);
const NO_MESSAGES: readonly BehaviorMessage[] = Object.freeze([]);

export class GameplayBlocks {
  private readonly movers = new Map<string, Mover>();
  private readonly triggers = new Map<string, Trigger>();
  private readonly switches = new Map<string, Switch>();
  private readonly oneWay = new Set<string>();
  /** Climb volumes (half extents of their box, in their object's frame). */
  private readonly climbVolumes = new Map<string, { half: Vec3 }>();
  private readonly parents = new Map<string, string>();
  private readonly hidden = new Set<string>();
  /** Goes up on every change to `hidden`: a swap (one hidden, one shown) keeps its size, so the joined set compares this. */
  private hiddenVersion = 0;
  /** The hidden set joined with the switched-off set, as last asked for. */
  private hiddenUnion: { off: ReadonlySet<string>; version: number; set: ReadonlySet<string> } | null = null;
  /** Loaded objects authored hidden (`visible: false`): every run starts with them hidden. */
  private readonly startHidden = new Set<string>();
  /** The hidden set as it stood at the start of the step, kept once something changed it in the step (null: unchanged). */
  private hiddenStart: Set<string> | null = null;
  /** Objects a script switched off (with their children): no mover, trigger, switch, primitive or facing steps. */
  private inactive: ReadonlySet<string> = new Set();
  /** Models that turn to where they go. */
  readonly facers: ModelFacers;
  /** The run's named counters (`ctx.game`). */
  readonly counters = new GameCounters();
  /** Entities whose `effect` component (re)starts or stops on a signal. */
  private readonly effectTriggers = new Map<string, { effectId: string; signal: string | null; stop: string | null }>();
  private signalsNow = new Set<string>();
  private signalsPrev = new Set<string>();
  /** Triggers entered/left in this step, and in the previous one (what scripts see). */
  private triggerEventsNow: TriggerEventRecord[] = [];
  private triggerEventsPrev: readonly TriggerEventRecord[] = Object.freeze([]);
  /** Script messages sent in this step, and in the previous one (what scripts see); `to` null = every script. */
  private messagesNow: { message: BehaviorMessage; to: string | null }[] = [];
  private messagesPrev: readonly { message: BehaviorMessage; to: string | null }[] = Object.freeze([]);
  /** Sends refused at the per-step limit over the whole play (a run's restart keeps them: they are diagnostics). */
  private refused: { count: number; firstStep: number; lastStep: number } | null = null;
  /** Each player character's carried platform motion (and pushes) this step, and where each script-driven collider was posed last. */
  private step = 0;
  /** Each player character's capsule box (its own capsule and skin), in controller order. */
  private readonly chars: CharacterBoxSpec[];
  /** A character left the game since the triggers and switches were last tested. */
  private someoneLeft = false;
  /** The generic primitives (health on any object, collectibles, patrols, hitbox contacts). */
  readonly primitives: Primitives;
  /** What a character may hold: the objects marked for it, the placed ledges, the voxel materials. */
  readonly climbMarks: ClimbMarks;
  /** What the movers and the colliders that follow a moving object do to the characters in this step. */
  readonly carry: MoverCarry;

  constructor(
    private readonly host: BlocksHost,
    entities: readonly EntityV3[],
  ) {
    this.chars = host.characters.map((c) => boxSpecOf(c));
    const blocks = this;
    this.climbMarks = new ClimbMarks({
      curr: host.curr,
      parentOf: (id) => blocks.parents.get(id),
      inactive: () => blocks.inactive,
      ...(host.voxels !== undefined ? { voxels: host.voxels } : {}),
    });
    this.facers = new ModelFacers({
      curr: () => host.curr,
      parentOf: (id) => blocks.parents.get(id),
      worldOf: (id) => blocks.worldOf(id),
      walked: (id) => host.pushed?.walked(id) ?? null,
    });
    this.carry = new MoverCarry({
      curr: host.curr,
      parentOf: (id) => blocks.parents.get(id),
      groundEntityId: (id) => host.groundEntityId(id),
      heldEntityId: (id) => host.heldEntityId?.(id) ?? null,
      looseMotion: (id, at) => host.looseMotion?.(id, at) ?? null,
      characterPlane: (id) => host.characterPlane?.(id) ?? null,
    });
    this.primitives = new Primitives({
      hz: host.hz,
      get curr() {
        return host.curr;
      },
      physics3d: host.physics3d,
      characters: () => blocks.characterBoxes(),
      worldOf: (id) => blocks.worldOf(id),
      parentOf: (id) => blocks.parents.get(id),
      setHidden: (id, hidden) => blocks.setVisible(id, !hidden),
      addCounter: (name, delta) => blocks.counters.add(name, delta),
      emit: (signal, from) => blocks.emit(signal, from),
      note: (e) => {
        blocks.cueLog?.events.push({ name: e.type, entity: e.entity });
        if (e.type !== 'contact' && e.type !== 'separate') host.online?.noted(e);
      },
      hitElsewhere: (id, amount, source) => host.online?.hitElsewhere(id, amount, source) === true,
      idleWith: (off) => host.online?.idleWith(off) ?? off,
      ...(host.suspended !== undefined ? { suspended: (id: string) => host.suspended!(id) } : {}),
      ...(host.pushed !== undefined ? { pushed: host.pushed } : {}),
      ...(host.walkers !== undefined ? { walkers: host.walkers } : {}),
      ...(host.gravityY !== undefined ? { gravityY: host.gravityY } : {}),
      ...(host.maxFallSpeed !== undefined ? { maxFallSpeed: host.maxFallSpeed } : {}),
    });
    this.add(entities);
  }

  /** A player character's capsule box (centre and half extents), or null when it is not in the game. */
  private characterBox(c: CharacterBoxSpec): { id: string; centre: Vec3; half: Vec3 } | null {
    const t = this.host.curr.get(c.id);
    if (t === undefined) return null;
    return { id: c.id, centre: [t.position[0] + c.ox, t.position[1] + c.oy, t.position[2] + c.oz], half: [c.hw, c.hh, c.hw] };
  }

  /** A player character that arrived while the game runs (the blocks test it from now on, after the others). */
  addCharacter(c: BlocksCharacter): void {
    this.chars.push(boxSpecOf(c));
  }

  /** A player character's capsule changed (it crouches, lies down, gets up): the blocks test it as it is now. */
  setCapsule(id: string, capsule: PlayerCapsule): void {
    const i = this.chars.findIndex((c) => c.id === id);
    if (i >= 0) this.chars[i] = { ...this.chars[i]!, ...capsuleBoxOf(capsule) };
  }

  /** Every player character's capsule box (those in the game, in controller order). */
  private characterBoxes(): { id: string; centre: Vec3; half: Vec3 }[] {
    const out: { id: string; centre: Vec3; half: Vec3 }[] = [];
    for (const c of this.chars) {
      const b = this.characterBox(c);
      if (b !== null) out.push(b);
    }
    return out;
  }

  /** A player character's box spec (absent id: the one such a call means). */
  private charSpec(id: string | undefined): CharacterBoxSpec | undefined {
    const named = id === undefined || id === '' ? this.host.meantCharacter?.() : id;
    return named === undefined ? this.chars[0] : this.chars.find((c) => c.id === named);
  }

  /** Entities of a loaded scene. */
  add(entities: readonly EntityV3[]): void {
    for (const e of entities) {
      if (e.parentId !== undefined) this.parents.set(e.id, e.parentId);
      if (e.visible === false) {
        this.startHidden.add(e.id);
        this.hidden.add(e.id);
        this.hiddenVersion += 1;
      }
      this.climbMarks.add(e);
      const c = e.components as unknown as Record<string, Record<string, unknown> | undefined>;
      const p = e.components.transform.position;
      const col = c['collider'];
      if (col !== undefined && col['oneWay'] === true) this.oneWay.add(e.id);
      this.facers.add(e);
      const m = c['mover'];
      if (m !== undefined) {
        const base: Vec3 = [p[0], p[1], p[2]];
        const points: Vec3[] = [base, ...(m['waypoints'] as number[][]).map((w) => [base[0] + (w[0] ?? 0), base[1] + (w[1] ?? 0), base[2] + (w[2] ?? 0)] as Vec3)];
        const mode = m['mode'] as Mover['mode'];
        const lengths = pathLengths(points, mode === 'loop');
        this.movers.set(e.id, {
          id: e.id,
          points,
          lengths,
          speed: num(m['speed'], 1),
          authoredSpeed: num(m['speed'], 1),
          authoredActive: m['active'] !== false,
          active: m['active'] !== false,
          mode,
          wait: num(m['wait'], 0),
          easing: m['easing'] === 'smooth' || m['easing'] === 'gravity' ? m['easing'] : 'linear',
          startOn: typeof m['startOn'] === 'string' ? (m['startOn'] as string) : null,
          stopOn: typeof m['stopOn'] === 'string' ? (m['stopOn'] as string) : null,
          toggleOn: typeof m['toggleOn'] === 'string' ? (m['toggleOn'] as string) : null,
          reverseOn: typeof m['reverseOn'] === 'string' ? (m['reverseOn'] as string) : null,
          returnOn: mode === 'once' && typeof m['returnOn'] === 'string' ? (m['returnOn'] as string) : null,
          started: typeof m['startOn'] !== 'string',
          segment: 0,
          along: 0,
          dir: 1,
          waiting: 0,
          done: false,
          pos: [...base],
          pushStep: num(m['maxPush'], D.maxPush) / this.host.hz,
          ...this.mover3(e, col),
        });
      }
      const t = c['trigger'];
      if (t !== undefined) {
        const size = (t['size'] as number[] | undefined) ?? [1, 1];
        // The volume (a box without a depth is as deep as it is wide, a capsule takes its height).
        const r3 = num(t['radius'], 0.5);
        const volume: Trigger['volume'] =
          t['shape'] === 'sphere' || t['shape'] === 'circle'
            ? { kind: 'sphere', radius: r3 }
            : t['shape'] === 'capsule'
              ? { kind: 'capsule', radius: r3, halfSegment: Math.max(0, num(t['height'], 2 * r3) / 2 - r3) }
              : { kind: 'box', half: [size[0]! / 2, size[1]! / 2, (size[2] ?? size[0]!) / 2] };
        this.triggers.set(e.id, {
          volume,
          id: e.id,
          stay: t['mode'] === 'stay',
          signal: String(t['signal']),
          exitSignal: typeof t['exitSignal'] === 'string' ? (t['exitSignal'] as string) : null,
          once: t['once'] === true,
          inside: false,
          by: new Set(),
          spent: false,
          transition: transitionOf(t['sceneTransition']),
        });
      }
      const s = c['switch'];
      if (s !== undefined) {
        const size = s['size'] as number[];
        this.switches.set(e.id, { id: e.id, half3: [size[0]! / 2, size[1]! / 2, (size[2] ?? size[0]!) / 2], signal: String(s['signal']), mode: s['mode'] as Switch['mode'], action: typeof s['action'] === 'string' ? (s['action'] as string) : SWITCH_DEFAULT_ACTION, once: s['once'] === true, inside: false, spent: false });
      }
      const h = c['health'];
      // An effect component that a signal starts or stops.
      const fx = c['effect'];
      if (fx !== undefined && (typeof fx['signal'] === 'string' || typeof fx['stopSignal'] === 'string')) {
        this.effectTriggers.set(e.id, { effectId: String(fx['effectId']), signal: typeof fx['signal'] === 'string' ? (fx['signal'] as string) : null, stop: typeof fx['stopSignal'] === 'string' ? (fx['stopSignal'] as string) : null });
      }
      // Health on any object, collectibles, patrols, hitboxes.
      if (h !== undefined || c['collectible'] !== undefined || c['patrol'] !== undefined || c['hitbox'] !== undefined || c['gravity'] !== undefined) this.primitives.add(e.id, c, p, e.components.transform.scale);
      // A volume the character climbs in.
      const climb = c['climbVolume'];
      if (climb !== undefined) {
        const size = Array.isArray(climb['size']) ? (climb['size'] as number[]) : [1, 4];
        const w = num(size[0], 1);
        this.climbVolumes.set(e.id, { half: [w / 2, num(size[1], w) / 2, num(size[2], w) / 2] });
      }
    }
  }

  /** A mover's rotation and its collider's box (what it pushes the player out of). */
  private mover3(e: EntityV3, col: Record<string, unknown> | undefined): Pick<Mover, 'rotation' | 'aabb'> {
    const q = e.components.transform.rotation;
    const rotation: [number, number, number, number] = [q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1];
    // Somebody who can be bumped into gives way instead of pushing (character-bodies.ts).
    if (col === undefined || (e.components as { characterBody?: unknown }).characterBody !== undefined) return { rotation, aabb: null };
    const shape = colliderShape3DOf(solidShapeOf(col), e.components.transform.scale);
    return { rotation, aabb: shape === null ? null : shapeAabb3(shape, rotation) };
  }

  /** Entities of an unloaded scene. */
  remove(ids: ReadonlySet<string>, forGood = false): void {
    // Objects that never come back (destroyed spawned copies) take their player characters along; an unloaded scene's come back with it.
    if (forGood) for (const id of ids) this.leaves(id);
    for (const id of ids) {
      this.carry.forget(id);
      this.movers.delete(id);
      this.triggers.delete(id);
      this.switches.delete(id);
      this.climbVolumes.delete(id);
      this.climbMarks.remove(id);
      this.oneWay.delete(id);
      if (this.hidden.delete(id)) this.hiddenVersion += 1;
      this.startHidden.delete(id);
      this.parents.delete(id);
      this.facers.remove(id);
      this.effectTriggers.delete(id);
    }
    this.primitives.remove(ids);
  }

  /** A player character leaves the game while its object stays (its player went). */
  removeCharacter(id: string): void {
    this.leaves(id);
    this.carry.forget(id);
  }

  private leaves(id: string): void {
    const i = this.chars.findIndex((c) => c.id === id);
    if (i < 0) return;
    this.chars.splice(i, 1);
    this.someoneLeft = true;
  }

  /** A new run (start/replay): everything back as authored. */
  resetRun(): void {
    for (const m of this.movers.values()) {
      Object.assign(m, { started: m.startOn === null, segment: 0, along: 0, dir: 1, waiting: 0, done: false, pos: [...m.points[0]!], speed: m.authoredSpeed, active: m.authoredActive });
      this.writeTransform(m.id, m.pos);
    }
    for (const t of this.triggers.values()) {
      Object.assign(t, { inside: false, spent: false });
      t.by.clear();
    }
    for (const s of this.switches.values()) Object.assign(s, { inside: false, spent: false });
    this.hidden.clear();
    for (const id of this.startHidden) this.hidden.add(id);
    this.hiddenVersion += 1;
    this.hiddenStart = null;
    this.counters.clear();
    this.signalsNow.clear();
    this.signalsPrev.clear();
    this.triggerEventsNow = [];
    this.triggerEventsPrev = Object.freeze([]);
    this.messagesNow = [];
    this.messagesPrev = Object.freeze([]);
    this.carry.reset();
    this.facers.resetRun();
    // Health back to its start, collectibles back, patrols at their start.
    this.primitives.resetRun();
  }

  /**
   * The character was placed (a spawn, a respawn, a teleport) —
   * the face-movement models under `rootId` forget their last position, so
   * the placement is not read as motion (they keep their yaw).
   */
  placed(rootId: string): void {
    this.facers.placed(rootId);
  }

  /**
   * A spawn's facing — the face-movement models under
   * `rootId` (the character's) turn at once to `yaw` (radians about +Y) plus
   * their offset, as if the character had just moved that way.
   */
  faceSpawn(rootId: string, yaw: number): void {
    this.facers.face(rootId, yaw);
  }

  // ---- queries ------------------------------------------------------------------

  /**
   * The climb volume a player character's capsule centre is in now
   * (absent id: the first; the first volume in load order; null: none, or no
   * such character): its object, and its up and across axes in the world
   * (its object's +Y and +X, turned with the object's rotation).
   */
  climbVolume(characterId?: string): ClimbVolumeView | null {
    if (this.climbVolumes.size === 0) return null;
    const spec = this.charSpec(characterId);
    const ch = spec !== undefined ? this.characterBox(spec) : null;
    if (ch === null) return null;
    for (const [id, v] of this.climbVolumes) {
      if (this.inactive.has(id)) continue;
      const at = this.worldOf(id);
      const t = this.host.curr.get(id);
      if (at === null || t === undefined) continue;
      const r = t.rotation;
      const q: [number, number, number, number] = [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1];
      const inv: [number, number, number, number] = [-q[0], -q[1], -q[2], q[3]];
      const local = rotate3(inv, sub3(ch.centre, at));
      if (Math.abs(local[0]) > v.half[0] || Math.abs(local[1]) > v.half[1] || Math.abs(local[2]) > v.half[2]) continue;
      return { id, up: rotate3(q, [0, 1, 0]) as Vec3, across: rotate3(q, [1, 0, 0]) as Vec3 };
    }
    return null;
  }

  /** A script shows or hides an entity (a new run starts every object as authored). */
  setVisible(entityId: string, visible: boolean): void {
    if (visible === !this.hidden.has(entityId)) return;
    if (this.hiddenStart === null) this.hiddenStart = new Set(this.hidden);
    if (visible) this.hidden.delete(entityId);
    else this.hidden.add(entityId);
    this.hiddenVersion += 1;
  }

  /** Whether an object itself is hidden, and whether that is how it came into the game. */
  isHidden(entityId: string): boolean {
    return this.hidden.has(entityId);
  }

  shownAsAuthored(entityId: string): boolean {
    return this.hidden.has(entityId) === this.startHidden.has(entityId);
  }

  /** Whether an object was hidden at the start of this step (`ctx.entity(id).get('object').visible`). */
  hiddenAtStepStart(entityId: string): boolean {
    return (this.hiddenStart ?? this.hidden).has(entityId);
  }

  /** A step begins (the hidden set's step-start copy is dropped). */
  beginScriptStep(): void {
    this.hiddenStart = null;
  }

  /** A mover's speed and moving flag now (null: no mover). */
  moverState(entityId: string): { speed: number; active: boolean } | null {
    const m = this.movers.get(entityId);
    return m === undefined ? null : { speed: m.speed, active: m.active };
  }

  /** A script's mover write (speed in m/s, moving or held), from the next step on. */
  setMover(entityId: string, patch: { speed?: number; active?: boolean }): void {
    const m = this.movers.get(entityId);
    if (m === undefined) return;
    if (patch.speed !== undefined) m.speed = patch.speed;
    if (patch.active !== undefined) m.active = patch.active;
  }

  /**
   * The objects switched off (a script's `active: false`, with
   * their children). Their movers, triggers, switches, primitives and facing
   * models do not step; a trigger or switch switched off forgets that the
   * character was inside (switched on again, an entry is an entry).
   */
  setInactive(ids: ReadonlySet<string>): void {
    this.inactive = ids;
    for (const id of ids) {
      const t = this.triggers.get(id);
      if (t !== undefined) {
        t.inside = false;
        t.by.clear();
      }
      const sw = this.switches.get(id);
      if (sw !== undefined) sw.inside = false;
    }
    this.primitives.setInactive(ids);
  }

  /** What does nothing by itself here: the switched-off objects, and those another machine decides. */
  private get idle(): ReadonlySet<string> {
    return this.host.online?.idleWith(this.inactive) ?? this.inactive;
  }

  /**
   * The hidden objects with those in `off`: what the renderer leaves out. A new set after every change and never one
   * that still changes, because the renderer tells a change by it (one object hidden and another shown in the same
   * step leave the size as it was).
   */
  hiddenWith(off: ReadonlySet<string>): ReadonlySet<string> {
    if (this.hidden.size === 0) return off;
    const u = this.hiddenUnion;
    if (u !== null && u.off === off && u.version === this.hiddenVersion) return u.set;
    const set = new Set([...this.hidden, ...off]);
    this.hiddenUnion = { off, version: this.hiddenVersion, set };
    return set;
  }

  /** A player character's health (ctx.game.health; absent id: the first), or null when it has none. */
  healthView(characterId?: string): { current: number; max: number } | null {
    const spec = this.charSpec(characterId);
    return spec !== undefined ? this.primitives.healthOf(spec.id) : null;
  }

  /** A signal emitted in the previous step (what consumers see this step). */
  signaled(name: string): boolean {
    return this.signalsPrev.has(name);
  }

  /** Send a signal (`from`: the object that does). */
  emit(name: string, from?: string): void {
    this.signalsNow.add(name);
    this.cueLog?.signals.push(name);
    if (from !== undefined) this.host.online?.signaled(name, from);
  }

  // ---- What the event → cue table listens to ----------------------------

  /** This step's signals and events, in the order they happened (null: the project has no event sounds). */
  private cueLog: { signals: string[]; events: { name: string; entity: string }[] } | null = null;

  /** Start noting signals and events for the event → cue table (a project with event sounds). */
  enableCueLog(): void {
    if (this.cueLog === null) this.cueLog = { signals: [], events: [] };
  }

  /** The signals and events noted since the last call (then forgotten). */
  takeCueLog(): { signals: readonly string[]; events: readonly { name: string; entity: string }[] } | null {
    const log = this.cueLog;
    if (log === null || (log.signals.length === 0 && log.events.length === 0)) return null;
    this.cueLog = { signals: [], events: [] };
    return log;
  }

  /** The triggers the player entered or left in the previous step (in trigger order). */
  triggerEvents(): readonly TriggerEventRecord[] {
    return this.triggerEventsPrev;
  }

  /** Queue a script message for the next step; false at the step's limit. */
  sendMessage(message: BehaviorMessage, to: string | null): boolean {
    if (this.messagesNow.length >= MAX_MESSAGES_PER_STEP) {
      const r = this.refused;
      if (r === null) this.refused = { count: 1, firstStep: message.stepIndex, lastStep: message.stepIndex };
      else {
        r.count += 1;
        r.lastStep = message.stepIndex;
      }
      return false;
    }
    this.messagesNow.push({ message: Object.freeze({ ...message }), to });
    return true;
  }

  /**
   * The message queue's refused sends (null while none was refused): a full
   * queue means scripts send more in one step than the limit, the warning a
   * runaway sender (or a queue nothing turns over) shows in Play diagnostics.
   */
  messageQueueView(): { refused: number; firstRefusedStep: number; lastRefusedStep: number; perStepLimit: number; warning: string } | null {
    const r = this.refused;
    if (r === null) return null;
    return {
      refused: r.count,
      firstRefusedStep: r.firstStep,
      lastRefusedStep: r.lastStep,
      perStepLimit: MAX_MESSAGES_PER_STEP,
      warning: `ctx.messages.send refused ${r.count} message(s): more than ${MAX_MESSAGES_PER_STEP} sent in one step (first at step ${r.firstStep}, last at step ${r.lastStep}); the refused ones never arrive`,
    };
  }

  /** The messages of `name` sent in the previous step to every script or to `to`, in send order. */
  messagesFor(to: string, name: string): readonly BehaviorMessage[] {
    // No messages last step (the usual case) answers with one shared empty list.
    if (this.messagesPrev.length === 0) return NO_MESSAGES;
    const out: BehaviorMessage[] = [];
    for (const m of this.messagesPrev) if (m.message.name === name && (m.to === null || m.to === to)) out.push(m.message);
    return Object.freeze(out);
  }

  /** Every message sent in the previous step to every script or to `to`, in send order. */
  messagesTo(to: string): readonly BehaviorMessage[] {
    if (this.messagesPrev.length === 0) return NO_MESSAGES;
    const out: BehaviorMessage[] = [];
    for (const m of this.messagesPrev) if (m.to === null || m.to === to) out.push(m.message);
    return out.length === 0 ? NO_MESSAGES : Object.freeze(out);
  }

  isOneWay(entityId: string | null): boolean {
    return entityId !== null && this.oneWay.has(entityId);
  }

  // ---- the step --------------------------------------------------------------------

  /**
   * Signals, trigger events, script messages and the primitives' events turn
   * over: what was sent or happened last step is what scripts see now. Every
   * step does this, whatever holds physics (a game mode's hold, a plain step
   * without a physics world): messages and signals are script-to-script and
   * have nothing to do with the bodies, movers and triggers a hold stops.
   */
  turnover(stepIndex: number): void {
    this.step = stepIndex;
    // The primitives' events turn over with the trigger events.
    this.primitives.turnover(stepIndex);
    // The two signal sets swap (the new current one is cleared only
    // when it holds something), and an empty step's events and messages are one
    // shared frozen empty list — a quiet step makes no collections.
    const signals = this.signalsPrev;
    this.signalsPrev = this.signalsNow;
    if (signals.size > 0) signals.clear();
    this.signalsNow = signals;
    if (this.triggerEventsNow.length === 0) this.triggerEventsPrev = NO_TRIGGER_EVENTS;
    else {
      this.triggerEventsPrev = Object.freeze(this.triggerEventsNow);
      this.triggerEventsNow = [];
    }
    if (this.messagesNow.length === 0) this.messagesPrev = NO_QUEUED_MESSAGES;
    else {
      this.messagesPrev = Object.freeze(this.messagesNow);
      this.messagesNow = [];
    }
    // Effect components started or stopped by last step's signals (entity order: deterministic).
    if (this.effectTriggers.size > 0 && this.signalsPrev.size > 0) {
      for (const [id, t] of this.effectTriggers) {
        if (this.inactive.has(id)) continue;
        if (t.stop !== null && this.signalsPrev.has(t.stop)) this.host.effect?.({ op: 'stop', effectId: '', entityId: id, position: [0, 0, 0], source: 'component' });
        if (t.signal !== null && this.signalsPrev.has(t.signal)) this.host.effect?.({ op: 'play', effectId: t.effectId, entityId: id, position: [0, 0, 0], source: 'component' });
      }
    }
  }

  /** Start of a step that runs physics: the turnover, then movers advance (their colliders are posed for physics). */
  beforeStep(stepIndex: number): void {
    this.turnover(stepIndex);
    this.moversStep(this.host.physics3d);
  }

  /**
   * The mover step. Movers advance and are posed on the port with their
   * entity's rotation (a mover translates, it does not turn), together with
   * the colliders scripts drive (where the last step's transform phase left
   * them). The player moves with what it stands on; a mover moving into the
   * player pushes it out along the axis of least overlap (a mover moving
   * mostly upward pushes a player beside or under it sideways, never up).
   * Without a port the movers still move (nothing is posed).
   */
  private moversStep(port: PhysicsPort3D | undefined): void {
    let extras = this.host.scriptColliders3D?.() ?? [];
    if (this.movers.size === 0 && extras.length === 0) {
      this.carry.still();
      return;
    }
    const dt = 1 / this.host.hz;
    const poses: KinematicPose3D[] = [];
    const posed: PosedBody[] = [];
    const away = this.host.online?.away;
    for (const m of this.movers.values()) {
      if (this.inactive.has(m.id)) continue;
      const before: Vec3 = [...m.pos];
      let at: readonly number[] = m.pos;
      if (away?.has(m.id) === true) {
        // It is where its own machine has it, and takes along and pushes who is here as its own movement would.
        const told = this.host.curr.get(m.id)?.position;
        if (told !== undefined) for (let i = 0; i < 3; i += 1) m.pos[i] = told[i]!;
      } else {
        this.moverSignals(m);
        const pushed = this.host.pushed;
        if (m.started && m.active && !m.done && pushed?.waits(m.id) !== true) this.advance(m, dt);
        at = m.pos;
        if (pushed?.place(m.id, m.pos) === true) at = this.host.curr.get(m.id)?.position ?? m.pos;
        else this.writeTransform(m.id, m.pos);
      }
      poses.push({ entityId: m.id, position: { x: at[0]!, y: at[1]!, z: at[2]! }, rotation: { x: m.rotation[0], y: m.rotation[1], z: m.rotation[2], w: m.rotation[3] } });
      posed.push({ pos: m.pos, before, id: m.id, aabb: m.aabb, pushStep: m.pushStep });
    }
    // Read again after the movers moved: a collider on a mover's child is where the mover took it.
    if (this.movers.size > 0) extras = this.host.scriptColliders3D?.() ?? [];
    // A collider that follows a moving object pushes the player as a mover at its default push speed does.
    const extraPush = D.maxPush / this.host.hz;
    for (const x of extras) {
      const q = x.rotation;
      poses.push({ entityId: x.entityId, position: { x: x.position[0], y: x.position[1], z: x.position[2] }, rotation: { x: q[0] ?? 0, y: q[1] ?? 0, z: q[2] ?? 0, w: q[3] ?? 1 } });
      const pos: Vec3 = [x.position[0], x.position[1], x.position[2]];
      const before = this.carry.follow(x.entityId, pos);
      if (before !== undefined) posed.push({ pos, before, id: x.entityId, aabb: x.aabb ?? null, pushStep: extraPush });
    }
    this.carry.step(this.chars, posed);
    if (poses.length > 0) port?.setKinematicPoses?.(poses);
  }

  private advance(m: Mover, dt: number): void {
    advancePath(m, dt);
  }

  /**
   * A mover reads last step's signals, in a fixed order: its
   * start signal starts it (and moves a held one: `active`), its stop signal
   * holds it, its toggle signal moves a held one and holds a moving one, its
   * return signal sends a once-mover back to its start (from then on its start
   * signal sends it out again, and wins over a return in the same step), and
   * its reverse signal turns it around (a finished once-mover travels back).
   * `stopOn`/`toggleOn` hold and move through the same `active` flag a
   * script writes, so `get('mover').active` shows it.
   */
  private moverSignals(m: Mover): void {
    const sig = this.signalsPrev;
    if (sig.size === 0) return;
    if (m.startOn !== null && sig.has(m.startOn)) {
      if (!m.started) m.started = true;
      m.active = true;
    }
    if (m.stopOn !== null && sig.has(m.stopOn)) m.active = false;
    if (m.toggleOn !== null && sig.has(m.toggleOn)) {
      if (m.started && m.active) m.active = false;
      else {
        m.started = true;
        m.active = true;
      }
    }
    if (m.returnOn !== null && m.started) {
      const out = m.startOn !== null && sig.has(m.startOn);
      if (out ? m.dir === -1 : sig.has(m.returnOn) && m.dir === 1 && (m.segment > 0 || m.along > 0)) {
        reversePath(m);
        m.active = true;
      }
    }
    if (m.reverseOn !== null && sig.has(m.reverseOn)) reversePath(m);
  }

  /**
   * After the transform phase: the generic primitives
   * (patrols walk; collectibles and hitbox contacts test the character),
   * face-movement models turn, and the triggers and switches test the
   * character. One path with or without a
   * game mode; the deleted session's game components and damage are gone.
   */
  afterPhysics(actionOf: (characterId: string) => ActionFrame): void {
    this.host.pushed?.noteWrites();
    this.host.walkers?.step();
    const { idle } = this;
    this.primitives.afterPhysics(true);
    if (this.facers.size > 0) this.facers.step(1 / this.host.hz, idle);
    const caps = capsulesOf(this.chars, this.host.curr);
    // (Also when nobody is left: whoever went was in some of them.)
    if (caps.length === 0 && !this.someoneLeft) return;
    this.someoneLeft = false;
    this.testTriggers(caps, idle);
    // A player character's capsule in a switch's box (turned with its entity; the trigger box's test) is on it.
    for (const s of this.switches.values()) {
      if (idle.has(s.id)) continue;
      const at = this.worldOf(s.id);
      const q = this.host.curr.get(s.id)?.rotation ?? [0, 0, 0, 1];
      let inside = false;
      let pressed = false;
      if (at !== null) for (const { id, a, b, r } of caps) {
        if (!capsuleInBox(a, b, r, at, q, s.half3)) continue;
        inside = true;
        pressed ||= actionOf(id).actions?.[s.action]?.p === 'pressed';
      }
      if (switchFires(s, inside, pressed)) this.emit(s.signal, s.id);
    }
  }

  /** A plain step without a physics world (no simulation modules), after its turnover: movers move and the primitives step. */
  stepWithoutPhysics(): void {
    this.moversStep(undefined);
    this.host.pushed?.noteWrites();
    this.host.walkers?.step();
    if (!this.primitives.active && this.facers.size === 0) return;
    this.primitives.afterPhysics(true);
    if (this.facers.size > 0) this.facers.step(1 / this.host.hz, this.idle);
  }

  /** The primitives' events of the previous step (every object's; the behavior host gives each script those it owns). */
  primitiveEvents(): readonly PrimitiveEventRecord[] {
    return this.primitives.events();
  }

  /**
   * A trigger's signals and events for this step's inside test (`now`: the
   * player characters inside). The
   * signals, the scene transition and the cue follow the trigger as a whole —
   * the first character in enters it, the last one out leaves it — and each
   * character's own entry and exit is an event naming it.
   */
  private updateTrigger(t: Trigger, now: ReadonlySet<string>): void {
    const inside = now.size > 0;
    // An entry starts the trigger's scene transition (as its signal, only once with `once`).
    if (inside && !t.inside && t.transition !== null && !t.spent) this.host.sceneTransition?.(t.id, t.transition);
    if (inside && (!t.inside || t.stay) && !t.spent) {
      this.emit(t.signal, t.id);
      if (t.once) t.spent = true;
    }
    if (!inside && t.inside && t.exitSignal !== null) this.emit(t.exitSignal, t.id);
    // Every real entry and exit (whatever `once` says about the signal), in controller order.
    // `stepIndex` counts as scripts' `ctx.stepIndex` does (this.step is the 1-based ordinal).
    const tell = (type: 'enter' | 'exit', by: string): void => void this.triggerEventsNow.push(Object.freeze({ type, trigger: t.id, by, stepIndex: this.step - 1 }));
    for (const { id } of this.chars) {
      const was = t.by.delete(id);
      if (now.has(id) !== was) tell(was ? 'exit' : 'enter', id);
    }
    // Who is left of those inside left the game there.
    for (const id of t.by) tell('exit', id);
    if (inside !== t.inside) this.cueLog?.events.push({ name: inside ? 'enter' : 'exit', entity: t.id });
    t.by.clear();
    for (const id of now) t.by.add(id);
    t.inside = inside;
  }

  /**
   * The triggers after physics. The player is its capsule —
   * a segment of half length `halfHeight` along Y through its centre, swept
   * by its radius — tested exactly against each volume at its entity's world
   * position (the parents' offsets summed): a sphere by the
   * segment's distance to its centre, a capsule by segment-to-segment
   * distance (standing along the trigger's own Y, turned with it), a box by
   * the segment's distance to it in the box's own frame. Inside is strictly
   * closer than the radii (a touch is outside).
   */
  private testTriggers(caps: readonly Capsule3[], idle: ReadonlySet<string>): void {
    for (const t of this.triggers.values()) {
      if (idle.has(t.id)) continue;
      const at = this.worldOf(t.id);
      if (at === null) continue;
      const q = this.host.curr.get(t.id)?.rotation ?? [0, 0, 0, 1];
      const v = t.volume;
      const now = new Set<string>();
      for (const { id, a, b, r } of caps) {
        let inside: boolean;
        if (v.kind === 'sphere') inside = segmentPointDistance2(a, b, at) < (v.radius + r) * (v.radius + r);
        else if (v.kind === 'capsule') {
          const e = rotate3(q, [0, v.halfSegment, 0]);
          inside = segmentSegmentDistance2(a, b, [at[0] - e[0], at[1] - e[1], at[2] - e[2]], [at[0] + e[0], at[1] + e[1], at[2] + e[2]]) < (v.radius + r) * (v.radius + r);
        } else inside = capsuleInBox(a, b, r, at, q, v.half);
        if (inside) now.add(id);
      }
      this.updateTrigger(t, now);
    }
  }

  private writeTransform(id: string, pos: readonly number[]): void {
    const t = this.host.curr.get(id);
    if (t === undefined) return;
    t.position[0] = pos[0]!;
    t.position[1] = pos[1]!;
    t.position[2] = pos[2]!;
  }

  /** World position by summing the parent chain (the runtime's hierarchy has no rotation here). */
  private worldOf(id: string): Vec3 | null {
    const t = this.host.curr.get(id);
    if (t === undefined) return null;
    const out: Vec3 = [t.position[0], t.position[1], t.position[2]];
    let parent = this.parents.get(id);
    for (let guard = 0; parent !== undefined && guard < 64; guard++) {
      const pt = this.host.curr.get(parent);
      if (pt === undefined) break;
      out[0] += pt.position[0];
      out[1] += pt.position[1];
      out[2] += pt.position[2];
      parent = this.parents.get(parent);
    }
    return out;
  }
}
