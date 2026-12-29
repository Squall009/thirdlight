/**
 * The trusted behavior host.
 *
 * This module is the runtime's ONLY behavior-execution surface. It implements
 * the contract's `BehaviorSpec` lifecycle (`prepare → instantiate → step →
 * dispose`) for one **already-compiled artifact** supplied by the host, feeds
 * the declaration-materialized property values and the action/state views to
 * the behavior, and enforces the per-instance parts of the intent/log bounds.
 * The runtime owns the per-step `IntentSet`, cross-module writer conflicts and
 * the fail-stop; this host owns instance identity, the prepared object, the
 * per-instance log ring, and switching off an instance whose own code threw
 * (`behavior-hooks.ts`), so a script error never stops the run.
 *
 * Trust boundary (no UI string or document may claim otherwise):
 *
 * 1. **No hard runtime timeout exists.** Trusted behavior code runs on the
 *    same thread as the renderer and the fixed-step loop. A same-thread
 *    infinite loop cannot be preempted by a watchdog, an iframe removal, a
 *    Stop button or `dispose()`.
 * 2. **No hostile-code sandbox exists.** A behavior reaches every global of
 *    its game origin. The compiler checks are defense in depth, not a sandbox.
 * 3. Scripts observe their origin's globals; the preview exposes no
 *    credentials.
 *
 * This module never evaluates, imports, requires or `eval`s source: it only
 * reads the artifact namespace the host provides (the host is responsible for
 * loading the compiled bytes in its own bounded way). No Node builtin, no
 * three.js, no authoring/backend edge.
 */
import { ID_RE } from '@thirdlight/project-model';
import type { BehaviorSplines } from './splines';
import type { BehaviorNav } from './nav-api';
import type { BehaviorSenses, HeardEventRecord, NoticeEventRecord } from './sense-api';
import type { BehaviorWalker, WalkEventRecord } from './walker-api';
import type { BehaviorVoxels } from './voxel-api';
import type { BehaviorWater } from './water-api';
import type { BehaviorEntityHandle } from './entity-access';
import type { BehaviorMaterials } from './material-params';
import type { BehaviorParts } from './parts';
import type { BehaviorSaves } from './project-saves';
import type { BehaviorAssets } from './asset-handles';
import type { BehaviorNet } from './net';
import type { BehaviorPlayers } from './types-players';
import type { BehaviorOnline } from './types-online';
import type {
  DeclaredProperty,
  PropertyDeclaration,
  PropertyType,
  PropertyValue,
} from '@thirdlight/project-model';
import type { ActionFrame, InputPress, PointerSample } from './actions';
import { checkRebindOptions, glyphOfAction, isActionName, isBindingProfile, type InputActionStatus, type InputDeviceKind, type InputDeviceStatus, type InputGlyph, type InputRebindEvent, type InputRebindOptions, type InputRebindTarget, type InputStatusView } from './input-status';
import type { PhysicsStepClient } from './ports';
import { clipMessage } from './errors';
import { gamepadOf, type BehaviorGamepad } from './pad-output';
import { BehaviorHostError, BehaviorHostIntentLimit, compiledFramesOf, FrozenPreparedError, messageOf, withFrames } from './behavior-errors';
import { createHookRunner, OWNED_CALLBACKS, type BehaviorInstance } from './behavior-hooks';
import { createCtxGuard, CTX_LATER_FIX } from './ctx-guard';
import { InstanceRandom, randomSeedOf } from './random';
import { DebugCallError } from './debug-commands';
import { LiveTagIndex } from './scene-set';
import { worldTransformOf } from './world-transform';
import { InstanceTimers } from './timers';
import {
  BEHAVIOR_LOG_CODE,
  BEHAVIOR_LOG_LEVELS,
  BehaviorIntentError,
  INTENT_LIMITS,
  validateIntentPhase,
  validateIntentShape,
  validateIntentValue,
  type BehaviorIntent,
  type BehaviorLogLevel,
  type IntentSet,
} from './intents';
import type { UiEventRecord } from './ui';
import { physicsOfCaller } from './physics-queries';
import type {
  WorldTransformOptions,
  AnimatorEventRecord,
  BehaviorAnimatorHandle,
  BehaviorMessage,
  ContactEventRecord,
  ImpactEventRecord,
  BehaviorAudio,
  BehaviorCamera,
  BehaviorEnvironment,
  BehaviorSockets,
  BehaviorSpriteHandle,
  BehaviorDebug,
  BehaviorUi,
  BehaviorStats,
  BehaviorDisplay,
  BehaviorApp,
  BehaviorLighting,
  BehaviorDialogue,
  BehaviorModes,
  BehaviorLifecycle,
  BehaviorTimeline,
  BehaviorDecals,
  BehaviorEffects,
  BehaviorGameState,
  BehaviorCollectible,
  BehaviorBody,
  BehaviorCharacter,
  BehaviorLook,
  BehaviorHealth,
  BehaviorHitbox,
  BehaviorPatrol,
  PrimitiveEventRecord,
  BehaviorMessages,
  BehaviorRandom,
  BehaviorSave,
  BehaviorSceneControl,
  BehaviorShell,
  BehaviorSignals,
  BehaviorSpawnControl,
  BehaviorTagQuery,
  BehaviorTimers,
  BehaviorWorldView,
  GameplaySettings,
  ModuleConfig,
  RuntimeSnapshot,
  SimEntityData,
  SimulationModuleSpec,
  SimulationPhase,
  SimulationPhaseModule,
  StepContext,
  TriggerEventRecord,
  DebugCommandArgs,
  DebugCommandOptions,
} from './types';
import { NO_QUIT_APP } from './app-control';
import { isPlainObject, SYSTEM_UNKNOWN, type SystemFamilies } from '@thirdlight/shared';

/**
 * `ctx.debug` over the runtime's per-phase control, made once per behavior
 * module and control. A declaration the runtime refuses (bad options, a name
 * declared otherwise, the game's command limit) answers no calls and goes to
 * `refused` (a log line), instead of failing the run.
 */
function debugViewOf(control: NonNullable<StepContext['debug']>, refused: RefusalLog): BehaviorDebug {
  return Object.freeze({
    command(name: string, options?: DebugCommandOptions, handler?: (args: DebugCommandArgs) => void): readonly DebugCommandArgs[] {
      let calls: readonly DebugCommandArgs[];
      try {
        if (handler !== undefined && typeof handler !== 'function') throw new DebugCallError('behavior_debug_invalid', `debug command "${String(name)}": the handler must be a function`);
        calls = control.command(name, options);
      } catch (e) {
        if (!(e instanceof DebugCallError)) throw e;
        refused('ctx.debug.command', e);
        return NO_DEBUG_CALLS;
      }
      if (handler !== undefined) for (const args of calls) handler(args);
      return calls;
    },
  });
}
const NO_DEBUG_CALLS: readonly DebugCommandArgs[] = Object.freeze([]);

/** Takes a call the runtime refused, and what it threw. */
type RefusalLog = (call: string, e: unknown) => void;

/**
 * The log of a behavior's refused calls: one line per distinct refusal (a
 * script that repeats it every step logs it once), and the run goes on.
 */
function refusalLogOf(behaviorId: string, cfg: Pick<ModuleConfig, 'behaviorLog'>): RefusalLog {
  const seen = new Set<string>();
  return (call, e) => {
    const why = [(e as { reason?: unknown }).reason, (e as { detail?: unknown }).detail].filter((x) => typeof x === 'string').join(', ');
    const text = `behavior "${behaviorId}": ${call} refused${why !== '' ? ` (${why})` : ''}: ${messageOf(e)}`;
    if (seen.has(text)) return;
    seen.add(text);
    cfg.behaviorLog?.('warn', text, compiledFramesOf(new Error(), 1)[0]);
  };
}

/**
 * `ctx.spawn` / `ctx.destroy` as scripts get them, made once per control: a
 * request the runtime refuses (an unknown prefab, bad options, an authored
 * object to destroy) answers `null` or `false` and goes to `refused`; the
 * script runs on.
 */
function spawnViewsOf(refused: RefusalLog): (control: BehaviorSpawnControl) => BehaviorSpawnControl {
  const views = new WeakMap<BehaviorSpawnControl, BehaviorSpawnControl>();
  const answer = <T>(call: string, make: () => T, otherwise: T): T => {
    try {
      return make();
    } catch (e) {
      if (!(e instanceof BehaviorHostError)) throw e;
      refused(call, e);
      return otherwise;
    }
  };
  return (control) => {
    let view = views.get(control);
    if (view === undefined) {
      view = Object.freeze({
        spawn: (prefabId: string, options: Parameters<BehaviorSpawnControl['spawn']>[1]) => answer<string | null>('ctx.spawn', () => control.spawn(prefabId, options), null),
        destroy: (entityId: string) => answer('ctx.destroy', () => control.destroy(entityId), false),
      });
      views.set(control, view);
    }
    return view;
  };
}

/** The declared-property value map fed to one behavior instance. */
export type BehaviorProperties = Readonly<Record<string, PropertyValue>>;

// The public behavior API. The host builds exactly this object
// each step (`stepBehavior` below is typed by it); the script editor's typings
// (tools/gen-behavior-api.mjs → editor `behavior-api.generated.ts`) are
// generated from these declarations, so their doc comments are what a script
// author reads in completion — keep them author-facing.

/** What a behavior's `step(state, ctx)` receives each fixed step (once per phase it runs in). */
export interface BehaviorContext {
  /**
   * The behavior's id.
   * @graphNode Script id
   */
  readonly behaviorId: string;
  /**
   * The entity carrying this script instance.
   * @graphNode This object
   */
  readonly entityId: string;
  /** The fixed step counter of the run. */
  readonly stepIndex: number;
  /** The phase being stepped: `'intent'`, then `'transform'` (only with owned transforms). */
  readonly phase: SimulationPhase;
  /** The instance's property values (declaration defaults with the object's overrides). */
  readonly properties: BehaviorProperties;
  /** The step's sampled input frame (the same for every phase of the step; the input in it is the player's `input` reads). */
  readonly action: ActionFrame;
  /** The intents committed so far in this step. */
  readonly intents: IntentSet;
  /** The game's gameplay settings. */
  readonly settings: Readonly<GameplaySettings>;
  /** Physics queries for this step. */
  readonly physics: PhysicsStepClient;
  /** Find entities by tag. */
  readonly tags: BehaviorTagQuery;
  /** Read-only positions of the loaded entities. */
  readonly world: BehaviorWorldView;
  /** Load, unload and reload scenes, the way a game changes levels; `setActive` picks whose look shows (projects with a scene catalog). */
  readonly scenes?: BehaviorSceneControl;
  /** The step's input actions by name; on a player's character (or anything under it) that player's, else the first player's at this machine. */
  readonly input: BehaviorInputView;
  /** An entity's animator (`ctx.animator(id)?.set('speed', 1)`), or null when it has none. */
  readonly animator?: (entityId: string) => BehaviorAnimatorHandle | null;
  /** An entity's sprite (`ctx.sprite(id)?.play('walk')`), or null when it has none. */
  readonly sprite?: (entityId: string) => BehaviorSpriteHandle | null;
  /**
   * Last step's clip events, the enter/exit events of the triggers this instance owns, and
   * the health, collect, patrol and contact events of the objects it owns (its own, those below it, and
   * those its object properties name).
   * @graphNode skip the event nodes (On trigger, On animator event) read them one by one
   */
  readonly events?: readonly (AnimatorEventRecord | TriggerEventRecord | PrimitiveEventRecord)[];
  /** Named timers of this instance, counted in fixed steps. */
  readonly timers: BehaviorTimers;
  /**
   * Seeded random numbers of this instance (replay-safe; the project's
   * `random_seed` setting with this script and object), with named sub-streams.
   */
  readonly random: BehaviorRandom;
  /** Signals (seen one step after they are emitted). */
  readonly signals?: BehaviorSignals;
  /** Messages to other scripts, with a value (seen one step after they are sent). */
  readonly messages?: BehaviorMessages;
  /** The run's counters, the player's health and object visibility. */
  readonly game?: BehaviorGameState;
  /** Any object's health — read, damage and heal it; its events arrive in `ctx.events`. */
  readonly health?: BehaviorHealth;
  /** Patrollers — which way they walk, stop them, turn them around. */
  readonly patrol?: BehaviorPatrol;
  /** Hitboxes — switch them off and on, what they touch. */
  readonly hitbox?: BehaviorHitbox;
  /** Collectibles — collected or not, bring one back. */
  readonly collectible?: BehaviorCollectible;
  /** The objects with a physics body — push, throw and place them, how they move; what they hit arrives in `ctx.events`. */
  readonly body?: BehaviorBody;
  /** The player characters — push, place, walk, turn and switch them off and on. */
  readonly character?: BehaviorCharacter;
  /** Per-object look overrides — a glow or a tint, set and cleared. */
  readonly look?: BehaviorLook;
  /** Play sounds (presentation only, never part of the simulation). */
  readonly audio?: BehaviorAudio;
  /** Play visual effects (presentation only, never part of the simulation). */
  readonly effects?: BehaviorEffects;
  /** Leave decals on surfaces: bullet holes, footprints, scorch marks (presentation only, never part of the simulation). */
  readonly decals?: BehaviorDecals;
  /** Values kept in the player's save. */
  readonly save?: BehaviorSave;
  /** Project debug commands (run by tools and the in-game console, recorded with the input). */
  readonly debug?: BehaviorDebug;
  /** The splines of the loaded scenes — a place and cross-section along one, its length, the nearest place on it. */
  readonly splines?: BehaviorSplines;
  /**
   * The voxel worlds of the loaded scenes — read a voxel at a world position (null where the world is not loaded), set, dig and paint
   * regions (read at once; meshes and colliders follow in one swap), wait for a region to load, and the changes swapped in.
   * Always there in Play and in an exported game, also without voxel worlds (reads then give null and edits are
   * refused); optional, like `grid` and `surface`, because contexts made outside the runtime (tools, tests) may leave it out.
   */
  readonly voxels?: BehaviorVoxels;
  /**
   * Ways over what is solid in the loaded scenes — the way a walker of a size goes from one place to another, the nearest
   * place to stand, whether one can walk straight. Optional like `voxels`.
   */
  readonly nav?: BehaviorNav;
  /** Objects that walk to places by themselves (the `walker` component): sending them, and what they do. */
  readonly walker?: BehaviorWalker;
  /** Objects that notice others by themselves (the `senses` component): whom they see, hear and remember. */
  readonly senses?: BehaviorSenses;
  /**
   * The fluids of the loaded voxel worlds — the fluid at a point (depth, surface height with its waves, flow), the first
   * surface a ray crosses, and the objects that went in or came out. Optional like `voxels`.
   */
  readonly water?: BehaviorWater;
  /**
   * Copy a project prefab into the running game; returns the new root id (or null when it is refused; the Console says why).
   * @graphNode Spawn prefab
   * @graphLabel prefabId prefab
   */
  readonly spawn?: (
    prefabId: string,
    options: {
      /** Where the copy's root goes: [x, y] (keeping the root's authored z) or [x, y, z]. */
      position: readonly number[];
      /**
       * The root's rotation as a quaternion [x, y, z, w].
       * @graphType list
       */
      rotation?: readonly number[];
      /** The root's scale: one number or [x, y, z]. */
      scale?: number | readonly number[];
      /** This copy's own values for the script on the prefab's root (property key → value), over the prefab's. */
      properties?: Readonly<Record<string, unknown>>;
    },
  ) => string | null;
  /**
   * Remove a spawned entity at the next step boundary.
   * @graphNode Destroy spawned
   */
  readonly destroy?: (entityId: string) => boolean;
  /**
   * Commit one intent (a transform/pose of an owned entity, or a gameplay intent).
   * Returns false when the runtime refuses it (a bad shape or value, the wrong
   * phase, an entity this script does not own, a second write of the same
   * channel in the step, the per-step limit): nothing is committed and the
   * refusal is logged once; the run goes on.
   */
  emit(intent: BehaviorIntent): boolean;
  /**
   * Write to the play log (`'info' | 'warn' | 'error'`).
   * @graphNode skip the Log node (debug.log) writes any value as text
   */
  log(level: BehaviorLogLevel, message: string): void;
  /** The virtual cameras — activate, priorities, rig values, shake, screen↔world. */
  readonly camera?: BehaviorCamera;
  /** Objects riding on named nodes of other objects' models — attach, detach, node poses. */
  readonly sockets?: BehaviorSockets;
  /**
   * Graph-material parameters per object — set a value (number, vector, colour,
   * texture) or write the cells of a data parameter on one object; others wearing the material keep theirs.
   */
  readonly materials?: BehaviorMaterials;
  /**
   * The parts characters wear (a chest, boots, a weapon on the model's rig): set, clear and read a slot, or dress a
   * crowd in one call. A new part shows once loaded (load it ahead with ctx.assets); the animation never restarts.
   */
  readonly parts?: BehaviorParts;
  /**
   * The project's save document and numbered slots (save, load, delete, the slot list
   * with title/chapter/location/play time/picture) and the project settings document.
   */
  readonly saves?: BehaviorSaves;
  /**
   * Load assets by id, address or label and release them: a handle's state says when they are ready
   * (the game never waits for a load); release every handle you load.
   */
  readonly assets?: BehaviorAssets;
  /**
   * Connections to the project's network endpoints (Project Settings → Network), opened by id: send binary
   * messages, read this step's events (open, message, close, error) in the order they arrived. The engine holds
   * the socket; the events arrive as input, so a recording replays them.
   */
  readonly net?: BehaviorNet;
  /**
   * Who plays: everybody in the game, the character each drives and their input, who joined and left since the last
   * step; let players join, leave and drive something else (Project Settings → Players).
   */
  readonly players?: BehaviorPlayers;
  /** Playing with others over a network: join, host and leave a game, its options, and whose screen a call is for. */
  readonly online?: BehaviorOnline;
  /** The project UI — publish view-model values, show and hide UI documents, read the step's UI events. */
  readonly ui?: BehaviorUi;
  /**
   * How the game runs on this device (read-only): fps, frame, CPU and GPU times (average and worst over the
   * last window; GPU null where not measured), draw calls, triangles, resident texture bytes against the budget,
   * geometry bytes, objects, the quality level. Measured by the page, not simulation state.
   */
  readonly stats?: BehaviorStats;
  /**
   * The frame-rate cap: the most frames per second the page draws (30, 60, 120 or none) — read it and set it.
   * Presentation: game time keeps its fixed step.
   */
  readonly display?: BehaviorDisplay;
  /**
   * The player's browser and operating system, by family name only (read-only, frozen): `browser` is `'Chrome'`,
   * `'Firefox'`, `'Safari'`, `'Edge'`, `'desktop'` (the desktop build) or `'other'`; `os` is `'Windows'`, `'macOS'`,
   * `'Linux'`, `'Android'`, `'iOS'` or `'other'`. Read once when the game starts, the same every step; every Play and
   * headless run reads `'other'` for both, an exported game the player's own. A replay reads what its recording ran on.
   */
  readonly system: SystemFamilies;
  /**
   * Whether this build can quit itself (`canQuit`: true only in a desktop build outside Play) and `quit()` to
   * request closing after this step finishes and pending saves settle.
   */
  readonly app: BehaviorApp;
  /**
   * The lighting on this device: the quality level's lighting tier, whether it runs live, whether it has
   * settled, and `justSettled` in the step after it settled. Measured by the page, not simulation state.
   */
  readonly lighting?: BehaviorLighting;
  /**
   * Conversations — start a dialogue, advance, choose, skip seen lines, auto-advance,
   * dialogue variables, the backlog and the events of lines, choices and signals.
   */
  readonly dialogue?: BehaviorDialogue;
  /** The game modes — the current mode, switching (input maps, camera, UI, ticking groups together), enter/exit events. */
  readonly modes?: BehaviorModes;
  /** The run lifecycle — respawn the character at a spawn, restart the run. */
  readonly lifecycle?: BehaviorLifecycle;
  /** Timelines — play, pause, skip, seek and stop project timelines; their events and markers. */
  readonly timeline?: BehaviorTimeline;
  /** The environment presets — switch or blend sky, fog, lights, exposure and grading at run time. */
  readonly environment?: BehaviorEnvironment;
  /**
   * One loaded object by id (an object property's value, a spawned copy's id, `ctx.entityId`) —
   * read any component (`get`: the step-start state of its script-readable fields) and write the fields
   * marked writable (`set`: applied at the end of the step). Null for no id or an object that is not loaded.
   * @graphLabel entityId object
   */
  readonly entity?: (entityId: string | null) => BehaviorEntityHandle | null;
  /**
   * Deprecated: the game shell's scene list — move to the next entry (the shell's nextScene action).
   * @deprecated Change levels with `ctx.scenes.load` / `unload`; `ctx.scenes.setActive` picks the look.
   */
  readonly shell?: BehaviorShell;
}

/** What `prepare(cfg)` receives (once per run, before any instance). */
export interface BehaviorPrepareConfig {
  readonly behaviorId: string;
  readonly sourceDigest: string;
  readonly declaration: PropertyDeclaration;
  readonly enginePins: readonly BehaviorEnginePin[];
}

/** What `instantiate(prepared, inst)` receives (once per entity carrying the behavior). */
export interface BehaviorInstanceInfo {
  readonly entityId: string;
  readonly properties: BehaviorProperties;
  readonly tags: BehaviorTagQuery;
}

/**
 * A behavior module's `export default`: `step` and/or any of the callbacks;
 * every one must be synchronous and return nothing (an `async` one is
 * switched off). `ctx` works only during the call: a call on it after an
 * `await`, in a promise callback or a timer is refused. State is
 * per entity (from `instantiate`).
 *
 * Callbacks run inside the step's intent phase, before the instance's `step`,
 * in a fixed order: `onEnable`/`onDisable`, then `onTriggerEnter`/`onTriggerExit`,
 * `onContact`, `onImpact`, `onWalk`, `onNotice`, `onHear`, `onMessage`, `onUiEvent`, `onAnimatorEvent` (each in
 * the order the events happened); the scripts of objects that left the game get
 * `onDisable` and `onDestroy` first. They report the same events `ctx.events`,
 * `ctx.messages` and `ctx.ui` list (those lists stay), so a replay runs them alike.
 */
export interface BehaviorSpec<State = unknown, Prepared = unknown> {
  prepare?(cfg: BehaviorPrepareConfig): Prepared;
  instantiate?(prepared: Prepared, inst: BehaviorInstanceInfo): State;
  /** Every fixed step, once per phase the behavior runs in (optional when the script has callbacks). */
  step?(state: State, ctx: BehaviorContext): void;
  dispose?(prepared: Prepared, state: State): void;
  /**
   * The object is in the game and switched on — its first step (a run's start, a scene load,
   * a spawned copy) and each time it is switched on again (`set('object', { active: true })`).
   */
  onEnable?(state: State, ctx: BehaviorContext): void;
  /** The object was switched off (itself or an object above it), or it is leaving the game. */
  onDisable?(state: State, ctx: BehaviorContext): void;
  /**
   * The object left the game (destroyed, its scene unloaded, or a placed character's player left) — in the step it
   * left, after `onDisable`; the object is already gone (`ctx.entity(ctx.entityId)` is null), but for a placed
   * character, which waits for its next player and begins anew with them. Not called when a run restarts.
   */
  onDestroy?(state: State, ctx: BehaviorContext): void;
  /** The player entered a trigger this script owns (on its object, below it, or named by one of its object properties) in the last step. */
  onTriggerEnter?(state: State, event: TriggerEventRecord, ctx: BehaviorContext): void;
  /** The player left a trigger this script owns in the last step. */
  onTriggerExit?(state: State, event: TriggerEventRecord, ctx: BehaviorContext): void;
  /** A hitbox this script owns began (`type: 'contact'`) or stopped (`'separate'`) touching something in the last step. */
  onContact?(state: State, event: ContactEventRecord, ctx: BehaviorContext): void;
  /** An object this script owns (its object, one below it, or one named by its object properties) hit something, or was hit, in the last step: a physics body harder than its `impactSpeed`, or anything such a body ran into. */
  onImpact?(state: State, event: ImpactEventRecord, ctx: BehaviorContext): void;
  /** A walker this script owns got where it was sent (`type: 'arrived'`), or finds no way there (`'blocked'`), in the last step. */
  onWalk?(state: State, event: WalkEventRecord, ctx: BehaviorContext): void;
  /** Somebody this script owns, with senses, noticed somebody (`type: 'noticed'`), lost sight of them (`'lost'`) or forgot them (`'forgotten'`) in the last step. */
  onNotice?(state: State, event: NoticeEventRecord, ctx: BehaviorContext): void;
  /** Somebody this script owns, with senses, heard a noise in the last step. */
  onHear?(state: State, event: HeardEventRecord, ctx: BehaviorContext): void;
  /** A message sent in the last step to every script or to this object (`ctx.messages.send`). */
  onMessage?(state: State, message: BehaviorMessage, ctx: BehaviorContext): void;
  /** A UI event of this step (a button, a submitted input, a document shown or hidden). */
  onUiEvent?(state: State, event: UiEventRecord, ctx: BehaviorContext): void;
  /** A clip event an animator this script owns passed in the last step. */
  onAnimatorEvent?(state: State, event: AnimatorEventRecord, ctx: BehaviorContext): void;
  /**
   * What a debugger may read of an instance's state (Play's
   * visual-script debugger: the trace of the step, wire values, variables).
   * Never called during a step; its result is read-only. Optional.
   */
  debug?(state: State): unknown;
}

/** One running instance's `debug(state)` answer (Play debugging). */
export interface BehaviorDebugView {
  behaviorId: string;
  entityId: string;
  debug: unknown;
}

/**
 * The property values one running behavior instance reads
 * (public and private, declaration order) — the Play debug view's data.
 */
export interface BehaviorPropertyView {
  behaviorId: string;
  properties: { key: string; label: string; type: PropertyType; visibility: 'public' | 'private'; value: PropertyValue }[];
}

/** One compiled engine pin the manifest carries (read-only here). */
export interface BehaviorEnginePin {
  id: string;
  version: string;
  apiVersion: number;
}

/**
 * The host-loaded compiled artifact. `namespace` is the evaluated ESM
 * namespace (or `{ default: spec }`); the runtime never loads or evaluates it.
 * Every other field is a fact the manifest published, copied by the host.
 */
export interface BehaviorArtifact {
  behaviorId: string;
  /** sha256 of the canonical container bytes (64 lowercase hex). */
  sourceDigest: string;
  manifestDigest: string;
  outputDigest: string;
  /** Entities this behavior's source declares. */
  ownedTransforms: readonly string[];
  /** Type-only engine module IDs the source named. */
  requiredModules: readonly string[];
  /** The engine pins the manifest was compiled against. */
  enginePins: readonly BehaviorEnginePin[];
  /** The evaluated compiled artifact (a `default` export). */
  namespace: unknown;
}

/** The host input for one behavior module. */
export interface BehaviorHostInput {
  declaration: PropertyDeclaration;
  artifact: BehaviorArtifact;
}

/** The behavior module ID prefix. */
export const BEHAVIOR_MODULE_PREFIX = 'thirdlight.behavior:';

/** The module ID of one published behavior. */
/**
 * The `ownedTransforms` entry meaning "the entity carrying this
 * behavior": each instance may move (transform/pose intents) its own entity —
 * an authored one or a spawned copy, whose runtime id is only known at spawn.
 */
export const BEHAVIOR_SELF_OWNER = '@self';

export function behaviorModuleId(behaviorId: string): string {
  return `${BEHAVIOR_MODULE_PREFIX}${behaviorId}`;
}

const PROPERTY_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const PROPERTY_TYPES: readonly PropertyType[] = [
  'number',
  'boolean',
  'string',
  'enum',
  'vec3',
  'entityRef',
  'assetRef',
];
/** Every behavior id the project model accepts (its ID syntax allows `_`) forms a module name. */
const MODULE_BEHAVIOR_ID_RE = /^[a-z0-9_-]+$/;

/** `ctx.log` message clipping (256 chars, ellipsis). */
export function clipLogMessage(message: string): string {
  const limit = INTENT_LIMITS.logMessageLength;
  if (typeof message !== 'string') return String(message).slice(0, limit);
  if (message.length <= limit) return message;
  return `${message.slice(0, limit - 1)}…`;
}

/**
 * A read-only deep view of the `prepare` result. Plain objects and arrays are
 * frozen and wrapped so any write throws `FrozenPreparedError`, which the host
 * maps to `behavior_state_shared`. Non-plain values (functions,
 * class instances, Maps) are returned as-is.
 */
function readonlyPrepared(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (value === null || typeof value !== 'object') return value;
  const existing = seen.get(value as object);
  if (existing !== undefined) return existing;
  if (!isPlainObject(value) && !Array.isArray(value)) return value;
  // Copy-then-freeze (never mutate the author's object): the runtime-owned
  // view is a frozen snapshot of the prepare() result.
  const source = value as Record<string, unknown>;
  const target: Record<string, unknown> | unknown[] = Array.isArray(value)
    ? (value as unknown[]).map((v) => readonlyPrepared(v, seen))
    : {};
  if (!Array.isArray(value)) {
    for (const key of Object.keys(source)) {
      (target as Record<string, unknown>)[key] = readonlyPrepared(source[key], seen);
    }
  }
  Object.freeze(target);
  const proxy = new Proxy(target, {
    get(t, key, receiver): unknown {
      return Reflect.get(t, key, receiver);
    },
    set(): boolean {
      throw new FrozenPreparedError('the prepare() result is read-only (private state belongs to instantiate/step)');
    },
    defineProperty(): boolean {
      throw new FrozenPreparedError('the prepare() result is read-only (private state belongs to instantiate/step)');
    },
    deleteProperty(): boolean {
      throw new FrozenPreparedError('the prepare() result is read-only (private state belongs to instantiate/step)');
    },
  });
  seen.set(value as object, proxy);
  return proxy;
}

function propertyError(key: string, message: string, detail: string): BehaviorHostError {
  return new BehaviorHostError('config_invalid', 'behavior_property_invalid', message, `${key}:${detail}`);
}

/** Validate one stored value against its declaration. */
function checkValue(prop: DeclaredProperty, value: unknown): string | null {
  switch (prop.type) {
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'type';
      if (prop.min !== undefined && value < prop.min) return 'value';
      if (prop.max !== undefined && value > prop.max) return 'value';
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : 'type';
    case 'string': {
      if (typeof value !== 'string') return 'type';
      const maxLength = prop.maxLength ?? 256;
      if (value.length > maxLength) return 'value';
      if (/[\u0000-\u001f\u007f]/.test(value)) return 'value';
      return null;
    }
    case 'enum': {
      if (typeof value !== 'string') return 'type';
      return (prop.values ?? []).includes(value) ? null : 'value';
    }
    case 'vec3': {
      if (!Array.isArray(value) || value.length !== 3 || value.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
        return 'type';
      }
      if (prop.bounds) {
        for (let i = 0; i < 3; i += 1) {
          if ((value[i] as number) < prop.bounds.min[i]! || (value[i] as number) > prop.bounds.max[i]!) return 'value';
        }
      }
      return null;
    }
    case 'entityRef':
    case 'assetRef':
      if (value === null) return null;
      return typeof value === 'string' && ID_RE.test(value) ? null : 'type';
  }
}

/**
 * Materialize one entity's whole values map from its stored values and the
 * declaration (defaults filled for absent keys and for private properties,
 * declaration order preserved). An undeclared stored key is never dropped.
 */
export function materializeBehaviorValues(
  declaration: PropertyDeclaration,
  stored: Readonly<Record<string, unknown>>,
): { ok: true; values: Record<string, PropertyValue> } | { ok: false; error: BehaviorHostError } {
  const out: Record<string, PropertyValue> = {};
  for (const prop of declaration.properties) {
    // A private property always reads its declared default (a
    // stored value left from when it was public is inert).
    const has = prop.visibility !== 'private' && Object.prototype.hasOwnProperty.call(stored, prop.key);
    const raw = has ? stored[prop.key] : prop.default;
    const detail = checkValue(prop, raw);
    if (detail !== null) {
      return {
        ok: false,
        error: propertyError(
          prop.key,
          `stored value for "${prop.key}" does not satisfy its declared ${prop.type} constraints (${detail})`,
          detail,
        ),
      };
    }
    out[prop.key] = Array.isArray(raw) ? ([raw[0], raw[1], raw[2]] as [number, number, number]) : (raw as PropertyValue);
  }
  for (const key of Object.keys(stored)) {
    if (!declaration.properties.some((p) => p.key === key)) {
      return {
        ok: false,
        error: propertyError(key, `stored key "${key}" is not declared by this behavior`, 'unknown'),
      };
    }
  }
  return { ok: true, values: out };
}

/** Validate the declaration shape the host was given. */
function validateDeclaration(declaration: unknown): PropertyDeclaration {
  if (!isPlainObject(declaration) || !Array.isArray(declaration['properties'])) {
    throw new BehaviorHostError('config_invalid', 'behavior_declaration_invalid', 'a declaration must be { properties: [] }');
  }
  const properties = declaration['properties'] as unknown[];
  // Any number (none included): the publication bounded the declaration's bytes.
  const seen = new Set<string>();
  for (const raw of properties) {
    if (!isPlainObject(raw)) {
      throw new BehaviorHostError('config_invalid', 'behavior_declaration_invalid', 'every property must be an object');
    }
    const key = raw['key'];
    if (typeof key !== 'string' || !PROPERTY_KEY_RE.test(key)) {
      throw new BehaviorHostError('config_invalid', 'behavior_declaration_invalid', `invalid property key ${JSON.stringify(String(key))}`);
    }
    if (seen.has(key)) {
      throw new BehaviorHostError('config_invalid', 'behavior_declaration_invalid', `duplicate property key "${key}"`);
    }
    seen.add(key);
    if (typeof raw['type'] !== 'string' || !PROPERTY_TYPES.includes(raw['type'] as PropertyType)) {
      throw new BehaviorHostError('config_invalid', 'behavior_declaration_invalid', `unknown property type for "${key}"`);
    }
  }
  return declaration as unknown as PropertyDeclaration;
}

/**
 * Build the `SimulationModuleSpec` for one compiled artifact. Register it with
 * `registerSimulationModule` and select its ID in `instantiateRuntime.modules`
 * exactly like any other M2 module; the runtime's phase pipeline, write guard,
 * ownership validation and fail-stop apply unchanged.
 */
export function createBehaviorModuleSpec(input: BehaviorHostInput): SimulationModuleSpec {
  const artifact = input.artifact;
  const behaviorId = artifact.behaviorId;
  if (typeof behaviorId !== 'string' || !MODULE_BEHAVIOR_ID_RE.test(behaviorId)) {
    throw new BehaviorHostError(
      'config_invalid',
      'behavior_module_id',
      `behaviorId ${JSON.stringify(String(behaviorId))} cannot form a behavior module ID`,
    );
  }
  const declaration = validateDeclaration(input.declaration);
  const declaredOwned = [...new Set(artifact.ownedTransforms ?? [])].sort();
  // "@self" — each instance owns its own entity's transform.
  const selfOwned = declaredOwned.includes(BEHAVIOR_SELF_OWNER);
  const ownedTransforms = declaredOwned.filter((id) => id !== BEHAVIOR_SELF_OWNER);
  const spec = behaviorSpecOf(artifact.namespace);
  // Which callbacks the script has (a script without any steps exactly as before).
  const has = (name: BehaviorCallbackName): boolean => typeof spec[name] === 'function';
  const lifecycleCallbacks = has('onEnable') || has('onDisable') || has('onDestroy');
  const leaveCallbacks = has('onDisable') || has('onDestroy');
  const triggerCallbacks = has('onTriggerEnter') || has('onTriggerExit');
  const eventCallbacks = triggerCallbacks || OWNED_CALLBACKS.some(has) || has('onMessage') || has('onUiEvent') || has('onAnimatorEvent');
  const hasStep = typeof spec.step === 'function';
  const prepareConfig = Object.freeze({
    behaviorId,
    sourceDigest: artifact.sourceDigest,
    declaration: Object.freeze({ properties: declaration.properties.map((p) => Object.freeze({ ...p })) }),
    enginePins: Object.freeze((artifact.enginePins ?? []).map((p) => Object.freeze({ ...p }))),
  });
  return {
    id: behaviorModuleId(behaviorId),
    phases: declaredOwned.length > 0 ? ['intent', 'transform'] : ['intent'],
    create(snapshot: RuntimeSnapshot, cfg: ModuleConfig): SimulationPhaseModule {
      // The tag query — the runtime's live index (it follows
      // scene loads), else one built from the snapshot.
      const tags = cfg.tags ?? createTagQuery(snapshot);
      // With a scene catalog an owner may live in a scene that
      // is not loaded yet; it is checked when its scene loads.
      const deferOwners = snapshot.scenes !== undefined;
      // An owner must exist, carry THIS behavior's component, and not be a physics-bearing entity.
      const entityIds = new Set<string>();
      const physicsIds = new Set<string>();
      const components = new Map<string, { behaviorId?: string; values?: Record<string, unknown> }>();
      // The hierarchy of the loaded entities (a script owns the triggers below its entity).
      const parentOf = new Map<string, string>();
      for (const e of snapshot.scene.entities) if (e.parentId !== undefined) parentOf.set(e.id, e.parentId);
      // A collider no mover moves is script-drivable (the runtime poses it as a kinematic
      // body from the transform intents); the controller and movers stay off limits.
      const physicsBody = (c: { collider?: unknown; controller?: unknown; mover?: unknown }): boolean =>
        c.controller !== undefined || (c.collider !== undefined && c.mover !== undefined);
      for (const e of snapshot.scene.entities) {
        const c = (e.components as { collider?: unknown; controller?: unknown; mover?: unknown; behavior?: { behaviorId?: string; values?: Record<string, unknown> } });
        if (physicsBody(c)) physicsIds.add(e.id);
        if (c.behavior?.behaviorId === behaviorId) {
          entityIds.add(e.id);
          components.set(e.id, { behaviorId, values: c.behavior.values ?? {} });
        }
      }
      const checkOwner = (owner: string): void => {
        if (physicsIds.has(owner)) {
          throw new BehaviorHostError('transform_owner_forbidden', 'behavior_ownership_forbidden', `behavior "${behaviorId}" claims physics entity "${owner}"`, 'physics_entity');
        }
        if (!entityIds.has(owner)) {
          throw new BehaviorHostError('transform_owner_forbidden', 'behavior_ownership_forbidden', `behavior "${behaviorId}" claims entity "${owner}" which does not carry this behavior`, 'not_behavior_entity');
        }
      };
      /** A carrier that owns itself ("@self") is not a physics body. */
      const checkSelf = (id: string): void => {
        if (physicsIds.has(id)) throw new BehaviorHostError('transform_owner_forbidden', 'behavior_ownership_forbidden', `behavior "${behaviorId}" (@self) is on physics entity "${id}"`, 'physics_entity');
      };
      /** The current owners: the listed entities, plus every carrier when "@self" (the runtime re-reads it after loads). */
      let owners: readonly string[] = Object.freeze([...ownedTransforms]);
      const refreshOwners = (): void => {
        if (!selfOwned) return;
        owners = Object.freeze([...new Set([...ownedTransforms, ...[...entityIds].sort()])]);
      };
      if (selfOwned) for (const id of entityIds) checkSelf(id);
      refreshOwners();
      const presentIds = new Set(snapshot.scene.entities.map((e) => e.id));
      for (const owner of ownedTransforms) {
        if (deferOwners && !presentIds.has(owner)) continue;
        checkOwner(owner);
      }

      // prepare: once per runtime instance, before any instance.
      let prepared: unknown;
      try {
        prepared = spec.prepare === undefined ? undefined : spec.prepare(prepareConfig);
      } catch (e) {
        throw withFrames(new BehaviorHostError('config_invalid', 'behavior_prepare_failed', `behavior "${behaviorId}" prepare() threw: ${messageOf(e)}`), e);
      }
      const readonlyResult = readonlyPrepared(prepared, new WeakMap());

      // instantiate: once per carrying entity, in snapshot document order.
      const instances: BehaviorInstance[] = [];
      const disposeInstances = (): void => {
        for (const instance of instances) {
          try {
            spec.dispose?.(readonlyResult, instance.state);
          } catch {
            /* a failing dispose must not mask the instantiate failure */
          }
        }
      };
      const instantiateError = (entityId: string, e: unknown): BehaviorHostError =>
        withFrames(new BehaviorHostError('config_invalid', 'behavior_instantiate_failed', `behavior "${behaviorId}" instantiate("${entityId}") threw: ${messageOf(e)}`), e);
      /** Make one instance; `late` (an object that arrived after the run's start): a throwing instantiate leaves it switched off. */
      const instantiateFor = (entityId: string, stored: Record<string, unknown>, late = false): BehaviorInstance => {
        const materialized = materializeBehaviorValues(declaration, stored);
        if (!materialized.ok) throw materialized.error;
        const properties = Object.freeze({ ...materialized.values });
        let state: unknown;
        let failure: BehaviorHostError | null = null;
        try {
          state = spec.instantiate?.(readonlyResult, Object.freeze({ entityId, properties, tags }));
        } catch (e) {
          failure = instantiateError(entityId, e);
          if (!late) throw failure;
        }
        const instance: BehaviorInstance = { entityId, properties, state, logs: [], counterStep: -1, stepLogs: 0, stepIntents: 0, committed: new Map(), committedKinds: new Map(), timers: new InstanceTimers(cfg.fixedStepHz), events: null, eventsStep: -1, contexts: new Map(), log: null, messages: null, random: null, entity: null, enabled: false, off: false, disposed: false };
        if (failure !== null) instantiateFailed(instance, failure);
        return instance;
      };
      for (const entityId of [...entityIds].sort((a, b) => orderOf(snapshot, a) - orderOf(snapshot, b))) {
        try {
          instances.push(instantiateFor(entityId, components.get(entityId)?.values ?? {}));
        } catch (e) {
          disposeInstances();
          throw e;
        }
      }

      // The run seed of ctx.random (the project's random_seed, else the default).
      const randomSeed = randomSeedOf(cfg.settings);
      const randomOf = (instance: BehaviorInstance): BehaviorRandom => {
        if (instance.random === null) instance.random = new InstanceRandom(randomSeed, behaviorId, instance.entityId);
        return instance.random.api;
      };

      let disposed = false;
      let logCount = 0;
      let logDropped = 0;

      /** Reset the per-instance per-step counters when the step advances. */
      const beginInstanceStep = (instance: BehaviorInstance, stepIndex: number): void => {
        if (instance.counterStep !== stepIndex) {
          instance.counterStep = stepIndex;
          instance.stepLogs = 0;
          instance.stepIntents = 0;
        }
        // The timers due in this step fire (once per step, whatever the phases).
        instance.timers.begin(stepIndex);
      };

      /**
       * The triggers an instance owns — one on its own entity, on
       * a descendant of it, or named by one of its entityRef properties.
       */
      const entityRefKeys = declaration.properties.filter((p) => p.type === 'entityRef').map((p) => p.key);
      const ownsTrigger = (instance: BehaviorInstance, triggerId: string): boolean => {
        let cur: string | undefined = triggerId;
        for (let depth = 0; cur !== undefined && depth < 64; depth++) {
          if (cur === instance.entityId) return true;
          cur = parentOf.get(cur);
        }
        return entityRefKeys.some((k) => instance.properties[k] === triggerId);
      };
      /** `ctx.events`: last step's clip events, then the enter/exit events of the owned triggers, then the owned objects' primitive events. */
      const eventsFor = (instance: BehaviorInstance, ctx: StepContext): readonly (AnimatorEventRecord | TriggerEventRecord | PrimitiveEventRecord)[] => {
        if (instance.events !== null && instance.eventsStep === ctx.stepIndex) return instance.events;
        const clips = ctx.animatorEvents ?? NO_EVENTS;
        const triggers = ctx.triggerEvents;
        const owned = triggers === undefined || triggers.length === 0 ? NO_EVENTS : triggers.filter((t: TriggerEventRecord) => ownsTrigger(instance, t.trigger));
        const prims = ctx.primitiveEvents;
        const ownedPrims = prims === undefined || prims.length === 0 ? NO_EVENTS : prims.filter((e: PrimitiveEventRecord) => ownsTrigger(instance, e.entity));
        const list = owned.length === 0 && ownedPrims.length === 0 ? clips : Object.freeze([...clips, ...owned, ...ownedPrims]);
        instance.events = list;
        instance.eventsStep = ctx.stepIndex;
        return list;
      };

      /** A listed entity, or (with "@self") the instance's own entity. */
      const owns = (instance: BehaviorInstance, entityId: string): boolean => ownedTransforms.includes(entityId) || (selfOwned && entityId === instance.entityId);
      const refused = refusalLogOf(behaviorId, cfg);
      const spawnViewFor = spawnViewsOf(refused);
      // ctx works only during a hook: a call from code that outlived it (after an await, in a timer) is refused.
      let lateLogged = false;
      const ctxGuard = createCtxGuard((path) => {
        const text = `behavior "${behaviorId}": ${path} was called after its hook returned (after an await, in a promise or a timer): hooks must be synchronous, so the call is refused. ${CTX_LATER_FIX}`;
        if (!lateLogged) cfg.behaviorLog?.('warn', text);
        lateLogged = true;
        return new BehaviorHostError('module_error', 'behavior_ctx_late', text);
      });
      const emitFor = (instance: BehaviorInstance, ctx: StepContext, phase: SimulationPhase) => (raw: unknown): boolean => {
        try {
          commitChecked(instance, ctx, phase, raw);
          return true;
        } catch (e) {
          if (!(e instanceof BehaviorIntentError || e instanceof BehaviorHostIntentLimit)) throw e;
          refused('ctx.emit', e);
          return false;
        }
      };
      const commitChecked = (instance: BehaviorInstance, ctx: StepContext, phase: SimulationPhase, raw: unknown): void => {
        // The validation order, per instance: shape → phase → value →
        // ownership → duplicate → caps. The runtime repeats 1–4 and owns the
        // cross-module duplicate and per-step cap before it commits.
        const shape = validateIntentShape(raw);
        if (!shape.ok) throw shape.error;
        const intent = shape.intent;
        const phaseError = validateIntentPhase(intent, phase);
        if (phaseError !== null) throw phaseError;
        const valueError = validateIntentValue(intent);
        if (valueError !== null) throw valueError;
        // The channels this intent writes, as bits (no per-intent strings or sets).
        const tag = (instance.counterStep + 1) * 64;
        let bits = 0;
        let key: string;
        let map: Map<string, number>;
        if (intent.kind === 'transform' || intent.kind === 'pose') {
          if (!owns(instance, intent.entityId)) {
            throw new BehaviorIntentError('behavior_transform_forbidden', 'not_owner', `entity "${intent.entityId}" is not in this behavior's ownedTransforms`);
          }
          // A quaternion or a facing (transform or pose) writes the rotation too.
          if (intent.quaternion !== undefined || intent.facing !== undefined) bits |= 8;
          if (intent.kind === 'transform') {
            for (const axis in intent.position) bits |= axis === 'x' ? 1 : axis === 'y' ? 2 : 4;
          } else {
            if (intent.rotation !== undefined) bits |= 8;
            if (intent.scale !== undefined) bits |= 16;
          }
          key = intent.entityId;
          map = instance.committed;
        } else {
          bits = 1;
          key = intent.kind;
          map = instance.committedKinds;
        }
        const stored = map.get(key);
        const have = stored !== undefined && stored >= tag && stored < tag + 64 ? stored - tag : 0;
        if ((have & bits) !== 0) {
          throw new BehaviorIntentError('behavior_intent_conflict', 'duplicate_intent', `behavior instance "${instance.entityId}" already committed ${channelName(intent, have & bits)} in this step`);
        }
        instance.stepIntents += 1;
        if (instance.stepIntents > INTENT_LIMITS.perInstancePerStep) {
          throw new BehaviorHostIntentLimit(instance.entityId);
        }
        ctx.emit(intent);
        map.set(key, tag + (have | bits));
      };

      const logFor = (instance: BehaviorInstance) => (level: BehaviorLogLevel, message: string): void => {
        if (level !== 'info' && level !== 'warn' && level !== 'error') {
          throw new BehaviorHostError('module_error', 'behavior_log_invalid', `ctx.log level must be one of ${BEHAVIOR_LOG_LEVELS.join(' | ')}`);
        }
        instance.stepLogs += 1;
        if (instance.stepLogs > INTENT_LIMITS.logsPerStepPerInstance) {
          logDropped += 1;
          return;
        }
        logCount += 1;
        const clipped = clipLogMessage(typeof message === 'string' ? message : String(message));
        instance.logs.push({ level, message: clipped });
        if (instance.logs.length > INTENT_LIMITS.logsRetainedPerInstance) instance.logs.shift();
        // Where the script called ctx.log (the first project frame of the call's stack).
        if (cfg.behaviorLog !== undefined) cfg.behaviorLog(level, clipped, compiledFramesOf(new Error(), 1)[0]);
      };

      /** `ctx.messages` of one instance (it sends as, and receives for, its entity). */
      const messagesFor = (instance: BehaviorInstance, ctx: StepContext): BehaviorMessages => {
        const control = ctx.messages!;
        return Object.freeze({
          send: (name: string, value?: number | string | boolean, target?: string): boolean => control.send(instance.entityId, name, value, target),
          received: (name: string) => control.received(instance.entityId, name),
        });
      };

      const inputOf = createInputViews();
      /** `ctx.debug` per runtime debug control (made once). */
      const debugViews = new WeakMap<NonNullable<StepContext['debug']>, BehaviorDebug>();
      const debugOf = (control: NonNullable<StepContext['debug']>): BehaviorDebug => {
        let view = debugViews.get(control);
        if (view === undefined) debugViews.set(control, (view = debugViewOf(control, refused)));
        return view;
      };
      /** `ctx.world` per runtime step context (it reads `state.curr` live). */
      const worlds = new WeakMap<StepContext, BehaviorWorldView>();
      const worldFor = (ctx: StepContext): BehaviorWorldView => {
        let w = worlds.get(ctx);
        if (w === undefined) {
          w = worldView(ctx);
          worlds.set(ctx, w);
        }
        return w;
      };

      /**
       * The frozen `ctx` of one instance in one phase. Made once per runtime
       * step context (the runtime reuses one per module and phase); the values
       * that change from step to step are getters reading `src`, so a script
       * sees exactly what a context made for this call would hold.
       */
      const contextFor = (instance: BehaviorInstance, phase: SimulationPhase, src: StepContext): BehaviorContext => {
        // No closures in this function: V8 would allocate their scope at every call, cache hits included.
        const cached = instance.contexts.get(phase);
        if (cached !== undefined && cached.src === src) return cached.ctx;
        return buildContext(instance, phase, src);
      };
      const buildContext = (instance: BehaviorInstance, phase: SimulationPhase, src: StepContext): BehaviorContext => {
        const fields: PropertyDescriptorMap = {
          behaviorId: { value: behaviorId, enumerable: true },
          entityId: { value: instance.entityId, enumerable: true },
          stepIndex: { get: () => src.stepIndex, enumerable: true },
          phase: { value: phase, enumerable: true },
          properties: { value: instance.properties, enumerable: true },
          action: { get: () => src.actionFor?.(instance.entityId) ?? src.action, enumerable: true },
          intents: { get: () => src.intents, enumerable: true },
          settings: { value: src.settings, enumerable: true },
          physics: { value: physicsOfCaller(src.physics, instance.entityId), enumerable: true },
          tags: { value: tags, enumerable: true },
          world: { value: worldFor(src), enumerable: true },
        };
        if (src.scenes !== undefined) fields['scenes'] = { value: src.scenes, enumerable: true };
        // The step's input actions by name (its player's, on a player's character).
        fields['input'] = { get: () => src.inputFor?.(instance.entityId) ?? inputOf(src), enumerable: true };
        // Animators and sprites (`ctx.animator(id)?.set(...)`); last step's events of both and the owned triggers' enter/exit events.
        if (src.animators !== undefined) Object.assign(fields, { animator: { value: src.animators.of, enumerable: true }, sprite: { value: src.animators.sprite, enumerable: true } });
        if (src.animators !== undefined || src.triggerEvents !== undefined || src.primitiveEvents !== undefined) fields['events'] = { get: () => eventsFor(instance, src), enumerable: true };
        // Named step-counted timers of this instance.
        fields['timers'] = { value: instance.timers.api, enumerable: true };
        // Seeded random numbers (made on first use).
        fields['random'] = { get: () => randomOf(instance), enumerable: true };
        // Signals and the run's counters.
        if (src.signals !== undefined) fields['signals'] = { value: src.signals, enumerable: true };
        // Messages between scripts (this instance sends and receives as its entity).
        if (src.messages !== undefined) fields['messages'] = { value: messagesOf(instance, src), enumerable: true };
        if (src.game !== undefined) fields['game'] = { value: src.game, enumerable: true };
        // The generic primitives (any object's health, patrols, hitboxes, collectibles) and the objects physics moves.
        for (const k of ['health', 'patrol', 'hitbox', 'collectible', 'body'] as const) if (src[k] !== undefined) fields[k] = { value: src[k], enumerable: true };
        // The character's impulse and the look overrides.
        if (src.character !== undefined) fields['character'] = { value: src.character, enumerable: true };
        if (src.look !== undefined) fields['look'] = { value: src.look, enumerable: true };
        // Sounds (played by the host; the simulation never waits on them), owned by this instance's object.
        if (src.audio !== undefined) fields['audio'] = { value: src.audioOwned?.(instance.entityId) ?? src.audio, enumerable: true };
        // Visual effects (played by the renderer; the simulation never reads them back).
        if (src.effects !== undefined) fields['effects'] = { value: src.effects, enumerable: true };
        if (src.decals !== undefined) fields['decals'] = { value: src.decals, enumerable: true };
        // Values kept in the player's save.
        if (src.save !== undefined) fields['save'] = { value: src.save, enumerable: true };
        // The virtual cameras (resolved by the camera brain at the end of the step).
        if (src.camera !== undefined) fields['camera'] = { value: src.camera, enumerable: true };
        // Sockets (resolved by the runtime at the end of the step, after the animators).
        if (src.sockets !== undefined) fields['sockets'] = { value: src.sockets, enumerable: true };
        // Debug commands (the handler, when given, runs once per call of this step).
        if (src.debug !== undefined) fields['debug'] = { value: debugOf(src.debug), enumerable: true };
        // The splines, the voxel worlds, the ways, the network, the parts characters wear, who plays and with whom.
        for (const k of ['splines', 'voxels', 'nav', 'walker', 'senses', 'water', 'net', 'parts', 'players', 'online'] as const) if (src[k] !== undefined) fields[k] = { value: src[k], enumerable: true };
        // Graph-material parameters per object.
        if (src.materials !== undefined) fields['materials'] = { value: src.materials, enumerable: true };
        // Project saves.
        if (src.saves !== undefined) fields['saves'] = { value: src.saves, enumerable: true };
        // Asset handles (the host loads; the answers arrive as input).
        if (src.assets !== undefined) fields['assets'] = { value: src.assets, enumerable: true };
        // The project UI (the view model and shown documents are simulation state).
        if (src.ui !== undefined) fields['ui'] = { value: src.ui, enumerable: true };
        if ('stats' in src) fields['stats'] = { get: () => src.stats, enumerable: true };
        if (src.display !== undefined) fields['display'] = { value: src.display, enumerable: true }; // the frame-rate cap (presentation: the page paces its frames by it)
        fields['system'] = { value: src.system ?? SYSTEM_UNKNOWN, enumerable: true }; fields['app'] = { value: src.app ?? NO_QUIT_APP, enumerable: true }; // start arguments (default: unknown / no quit)
        // The lighting drawn (presentation, as the stats).
        if (src.lighting !== undefined) fields['lighting'] = { value: src.lighting, enumerable: true };
        // Conversations (run by the engine at the end of the step).
        if (src.dialogue !== undefined) fields['dialogue'] = { value: src.dialogue, enumerable: true };
        // The game modes and the run lifecycle.
        if (src.modes !== undefined) fields['modes'] = { value: src.modes, enumerable: true };
        if (src.lifecycle !== undefined) fields['lifecycle'] = { value: src.lifecycle, enumerable: true };
        // Timelines (an engine system in the step; scripts read its events next step).
        if (src.timeline !== undefined) fields['timeline'] = { value: src.timeline, enumerable: true };
        // The environment presets.
        if (src.environment !== undefined) fields['environment'] = { value: src.environment, enumerable: true };
        // Generic component access (writes named after this script on its object) and the shell's scene list.
        if (src.entities !== undefined) fields['entity'] = { value: entityOf(instance, src), enumerable: true };
        if (src.shell !== undefined) fields['shell'] = { value: src.shell, enumerable: true };
        // Prefab copies in the running game.
        if (src.spawner !== undefined) {
          const spawner = spawnViewFor(src.spawnerOwned?.(instance.entityId) ?? src.spawner);
          fields['spawn'] = { value: spawner.spawn, enumerable: true };
          fields['destroy'] = { value: spawner.destroy, enumerable: true };
        }
        fields['emit'] = { value: emitFor(instance, src, phase), enumerable: true };
        if (instance.log === null) instance.log = logFor(instance);
        fields['log'] = { value: instance.log, enumerable: true };
        for (const key of Object.keys(fields)) {
          const d = fields[key]!;
          if (d.get !== undefined) d.get = ctxGuard.live(d.get, `ctx.${key}`);
          else d.value = ctxGuard.guard(d.value, `ctx.${key}`);
        }
        const ctx = Object.freeze(Object.defineProperties({}, fields)) as BehaviorContext;
        instance.contexts.set(phase, { src, ctx });
        return ctx;
      };
      const entityOf = (instance: BehaviorInstance, src: StepContext): ((ref: string | null) => BehaviorEntityHandle | null) => {
        if (instance.entity === null || instance.entity.src !== src) {
          const control = src.entities!;
          const writer = `script "${behaviorId}" on "${instance.entityId}"`;
          instance.entity = { src, fn: (ref: string | null) => control.handle(writer, ref) };
        }
        return instance.entity.fn;
      };
      const messagesOf = (instance: BehaviorInstance, src: StepContext): BehaviorMessages => {
        if (instance.messages === null || instance.messages.src !== src) instance.messages = { src, view: messagesFor(instance, src) };
        return instance.messages.view;
      };

      const { stepBehavior, callback, lifecycle, dispatchEvents, disposeInstance, instantiateFailed } = createHookRunner({ behaviorId, spec, prepared: readonlyResult, triggerCallbacks, beginInstanceStep, contextFor, ownsTrigger, cfg });
      /** The instances whose objects left the game since the last intent phase (onDisable, onDestroy, then dispose). */
      const leaving: BehaviorInstance[] = [];


      const module: SimulationPhaseModule & {
        behaviorDiagnostics(): { logCount: number; logDropped: number; instanceCount: number };
        behaviorEntityRefKeys(): readonly string[];
        behaviorValuesProblem(values: Readonly<Record<string, unknown>>): string | null;
        behaviorProperties(entityId: string): BehaviorPropertyView | null;
        behaviorDebug(filter: { behaviorId?: string; entityId?: string }): BehaviorDebugView[];
      } = {
        get transformOwners(): readonly string[] {
          return owners;
        },
        /**
         * A new run (start, replay) clears every instance's timers.
         * And starts every instance with fresh state (dispose, then
         * `instantiate` again with the same properties), so a run — a replay
         * included — begins exactly like the first one and code that runs "on
         * the first step" runs again at the start of each run.
         */
        reset(rctx): void {
          if (rctx.reason !== 'replay') return;
          // Objects that left with the previous run get no callbacks; every instance hears onEnable again.
          for (const instance of leaving.splice(0)) disposeInstance(instance);
          for (const instance of instances) {
            instance.enabled = false;
            instance.timers.clear();
            // Every random stream starts over with the run.
            instance.random?.reset();
            instance.events = null;
            instance.eventsStep = -1;
            disposeInstance(instance);
            // A new run: an instance a script error switched off runs again (unless instantiate throws again).
            instance.off = false;
            instance.disposed = false;
            try {
              instance.state = spec.instantiate?.(readonlyResult, Object.freeze({ entityId: instance.entityId, properties: instance.properties, tags }));
            } catch (e) {
              instance.state = undefined;
              instantiateFailed(instance, instantiateError(instance.entityId, e));
            }
          }
        },
        step(phase: SimulationPhase, ctx: StepContext): void {
          if (disposed) {
            throw new BehaviorHostError('module_error', 'behavior_step_failed', `behavior "${behaviorId}" was stepped after dispose`);
          }
          // The scripts of objects that left the game hear it first. A script's throw only switches its
          // instance off; an engine failure ends the run, and the ones not reached yet are disposed with the module.
          if (phase === 'intent') {
            while (leaving.length > 0) {
              const instance = leaving[0]!;
              if (instance.enabled) {
                instance.enabled = false;
                callback(instance, 'onDisable', ctx);
              }
              if (ctx.leftElsewhere?.(instance.entityId) !== true) callback(instance, 'onDestroy', ctx);
              leaving.shift();
              disposeInstance(instance);
            }
          }
          if (instances.length === 0) return;
          // A behavior whose group the game mode pauses does not run this step.
          const ticks = ctx.behaviorTicks;
          if (phase === 'intent' && (lifecycleCallbacks || eventCallbacks)) {
            // Per instance, the lifecycle callbacks (whatever the game mode ticks), then the
            // event callbacks and the step of a ticking one.
            for (let i = 0; i < instances.length; i += 1) {
              const instance = instances[i]!;
              if (lifecycleCallbacks) lifecycle(instance, ctx);
              if (ticks !== undefined && !ticks(instance.entityId)) continue;
              if (eventCallbacks) dispatchEvents(instance, ctx);
              stepBehavior(instance, phase, ctx);
            }
            return;
          }
          if (ticks === undefined) {
            for (let i = 0; i < instances.length; i += 1) stepBehavior(instances[i]!, phase, ctx);
          } else {
            for (let i = 0; i < instances.length; i += 1) if (ticks(instances[i]!.entityId)) stepBehavior(instances[i]!, phase, ctx);
          }
        },
        sceneLoaded(entities): void {
          // New carriers get their instance (document order of
          // the loaded scene); owners that just appeared are checked.
          const added = new Set<string>();
          for (const e of entities) if (e.parentId !== undefined) parentOf.set(e.id, e.parentId);
          for (const e of entities) {
            const c = e.components as { collider?: unknown; controller?: unknown; mover?: unknown; behavior?: { behaviorId?: string; values?: Record<string, unknown> } };
            if (physicsBody(c)) physicsIds.add(e.id);
            if (c.behavior?.behaviorId === behaviorId) {
              entityIds.add(e.id);
              added.add(e.id);
            }
          }
          for (const e of entities) if (ownedTransforms.includes(e.id)) checkOwner(e.id);
          if (selfOwned) {
            for (const id of added) checkSelf(id);
            refreshOwners();
          }
          for (const e of entities) {
            if (!added.has(e.id)) continue;
            const values = (e.components as { behavior?: { values?: Record<string, unknown> } }).behavior?.values ?? {};
            instances.push(instantiateFor(e.id, values, true));
          }
        },
        sceneUnloaded(ids, how): void {
          const left: BehaviorInstance[] = [];
          for (let i = instances.length - 1; i >= 0; i -= 1) {
            const instance = instances[i]!;
            if (!ids.has(instance.entityId)) continue;
            instances.splice(i, 1);
            // A script with onDisable/onDestroy hears it in the next intent phase (then it is disposed);
            // a reloaded object's script starts over as at a run restart (disposed, made again, no leave callbacks).
            if (leaveCallbacks && how !== 'reload') left.push(instance);
            else disposeInstance(instance);
          }
          // In instance order (the loop above ran backwards).
          for (let i = left.length - 1; i >= 0; i -= 1) leaving.push(left[i]!);
          for (const id of ids) {
            entityIds.delete(id);
            physicsIds.delete(id);
            parentOf.delete(id);
          }
          refreshOwners();
        },
        dispose(): void {
          if (disposed) return;
          disposed = true;
          for (const instance of leaving.splice(0)) disposeInstance(instance);
          for (const instance of instances) disposeInstance(instance);
          instances.length = 0;
        },
        behaviorDiagnostics(): { logCount: number; logDropped: number; instanceCount: number } {
          return { logCount, logDropped, instanceCount: instances.length };
        },
        /** The declaration's object (entityRef) property keys (a spawned copy's prefab-local references are remapped by them). */
        behaviorEntityRefKeys(): readonly string[] {
          return entityRefKeys;
        },
        /** Why these values cannot be a copy's own (an undeclared or private key, a value its declaration refuses), or null. */
        behaviorValuesProblem(values: Readonly<Record<string, unknown>>): string | null {
          for (const [key, value] of Object.entries(values)) {
            const prop = declaration.properties.find((p) => p.key === key);
            if (prop === undefined) return `"${key}" is not a property of "${behaviorId}"`;
            if (prop.visibility === 'private') return `"${key}" is a private property of "${behaviorId}"`;
            const detail = checkValue(prop, value);
            if (detail !== null) return `"${key}" does not satisfy its declared ${prop.type} constraints (${detail})`;
          }
          return null;
        },
        behaviorDebug(filter: { behaviorId?: string; entityId?: string }): BehaviorDebugView[] {
          // Only modules that answer (a Play debug build of a visual script).
          if (typeof spec.debug !== 'function' || (filter.behaviorId !== undefined && filter.behaviorId !== behaviorId)) return [];
          const out: BehaviorDebugView[] = [];
          for (const instance of instances) {
            if (filter.entityId !== undefined && instance.entityId !== filter.entityId) continue;
            let debug: unknown = null;
            try {
              debug = spec.debug(instance.state);
            } catch {
              debug = null; // a debugger read never breaks the game
            }
            out.push({ behaviorId, entityId: instance.entityId, debug });
          }
          return out;
        },
        behaviorProperties(entityId: string): BehaviorPropertyView | null {
          const instance = instances.find((i) => i.entityId === entityId);
          if (instance === undefined) return null;
          return {
            behaviorId,
            properties: declaration.properties.map((p) => ({
              key: p.key,
              label: p.label,
              type: p.type,
              visibility: p.visibility === 'private' ? 'private' : 'public',
              value: instance.properties[p.key] ?? null,
            })),
          };
        },
      };
      return module;
    },
  };
}

const NO_EVENTS: readonly never[] = Object.freeze([]);

/** The first committed channel among `bits` of an intent, as the duplicate message names it. */
function channelName(intent: BehaviorIntent, bits: number): string {
  if (intent.kind === 'transform') {
    for (const axis in intent.position) {
      const bit = axis === 'x' ? 1 : axis === 'y' ? 2 : 4;
      if ((bits & bit) !== 0) return `t:${intent.entityId}:${axis}`;
    }
  }
  if (intent.kind === 'pose' || (intent.kind === 'transform' && (bits & 8) !== 0)) return `p:${intent.entityId}:${(bits & 8) !== 0 ? 'rotation' : 'scale'}`;
  return intent.kind;
}

/**
 * `ctx.world` — read-only transforms of loaded entities, as
 * they stand at this point of the step.
 */
function worldView(ctx: StepContext): BehaviorWorldView {
  const state = ctx.state;
  const curr = state.curr;
  // name/component queries, cached per entity list (the runtime
  // replaces `order` whenever entities come or go, never edits it in place).
  let cachedOrder: readonly string[] | null = null;
  const byName = new Map<string, readonly string[]>();
  const byKind = new Map<string, readonly string[]>();
  const listFor = (cache: Map<string, readonly string[]>, key: unknown, what: string, match: (e: SimEntityData) => boolean): readonly string[] => {
    if (typeof key !== 'string') throw new BehaviorHostError('module_error', 'behavior_query_invalid', `ctx.world.${what} needs a text`);
    const order = state.order;
    if (order !== cachedOrder) {
      cachedOrder = order;
      byName.clear();
      byKind.clear();
    }
    let hit = cache.get(key);
    if (hit === undefined) {
      const entities = state.entities;
      const out: string[] = [];
      for (const id of order) {
        const e = entities.get(id);
        if (e !== undefined && match(e)) out.push(id);
      }
      hit = Object.freeze(out);
      // A bound on remembered queries (a script asking for ever new names).
      if (cache.size >= WORLD_QUERY_CACHE) cache.clear();
      cache.set(key, hit);
    }
    return hit;
  };
  const named = (name: unknown, what: string): readonly string[] => listFor(byName, name, what, (e) => e.name === name);
  const parentOf = (id: string): string | null | undefined => state.entities.get(id)?.parentId;
  return Object.freeze({
    transform(entityId: string, options?: WorldTransformOptions) {
      if (options !== undefined) {
        const space = (options as { space?: unknown } | null)?.space;
        if (space !== undefined && space !== 'local' && space !== 'world') throw new BehaviorHostError('module_error', 'behavior_query_invalid', `ctx.world.transform: space is 'local' or 'world' (got ${JSON.stringify(String(space)).slice(0, 40)})`);
        if (space === 'world') return worldTransformOf(entityId, curr, parentOf);
      }
      const t = curr.get(entityId);
      if (t === undefined) return undefined;
      return Object.freeze({
        position: Object.freeze([t.position[0], t.position[1], t.position[2]] as const),
        rotation: Object.freeze([t.rotation[0], t.rotation[1], t.rotation[2], t.rotation[3]] as const),
        scale: Object.freeze([t.scale[0], t.scale[1], t.scale[2]] as const),
      });
    },
    worldTransform(entityId: string) {
      return worldTransformOf(entityId, curr, parentOf);
    },
    find(name: string): string | undefined {
      return named(name, 'find')[0];
    },
    findAll(name: string): readonly string[] {
      return named(name, 'findAll');
    },
    withComponent(kind: string): readonly string[] {
      return listFor(byKind, kind, 'withComponent', (e) => e.componentKinds?.includes(kind) === true);
    },
  });
}

/** Remembered name/component queries per kind before the cache starts over. */
const WORLD_QUERY_CACHE = 256;

/** The evaluated `default` export of a compiled artifact namespace. */
/**
 * `ctx.tags` over the loaded (resolved) scene. The entities
 * already carry their effective masks; the registry maps names to bits.
 */
export function createTagQuery(snapshot: RuntimeSnapshot): BehaviorTagQuery & LiveTagIndex {
  return new LiveTagIndex(
    snapshot.tags ?? [],
    snapshot.scene.entities as readonly { id: string; tags?: number }[],
    (reason, message) => new BehaviorHostError('module_error', reason, message),
  );
}

function behaviorSpecOf(namespace: unknown): LoadedBehaviorSpec {
  const ns = namespace as { default?: unknown } | null;
  const candidate = isPlainObject(ns) && 'default' in ns ? ns.default : ns;
  const callbacks = isPlainObject(candidate) ? BEHAVIOR_CALLBACKS.filter((k) => candidate[k] !== undefined) : [];
  if (!isPlainObject(candidate) || (typeof candidate['step'] !== 'function' && callbacks.length === 0) || (candidate['step'] !== undefined && typeof candidate['step'] !== 'function')) {
    throw new BehaviorHostError(
      'config_invalid',
      'behavior_artifact_invalid',
      'the compiled artifact namespace must export a spec with a step() function or callbacks',
    );
  }
  // A callback key holds a function.
  const bad = callbacks.find((k) => typeof candidate[k] !== 'function');
  if (bad !== undefined) throw new BehaviorHostError('config_invalid', 'behavior_artifact_invalid', `the spec's ${bad} must be a function`);
  return candidate as unknown as LoadedBehaviorSpec;
}

/** The callbacks a behavior spec may have (their dispatch order in a step is described on `BehaviorSpec`). */
export const BEHAVIOR_CALLBACKS = ['onEnable', 'onDisable', 'onDestroy', 'onTriggerEnter', 'onTriggerExit', 'onContact', 'onImpact', 'onWalk', 'onNotice', 'onHear', 'onMessage', 'onUiEvent', 'onAnimatorEvent'] as const;
export type BehaviorCallbackName = (typeof BEHAVIOR_CALLBACKS)[number];

/** The authored `export default` program as loaded (unchecked). */
export interface LoadedBehaviorSpec extends Partial<Record<BehaviorCallbackName, (...args: unknown[]) => unknown>> {
  prepare?(cfg: unknown): unknown;
  instantiate?(prepared: unknown, inst: unknown): unknown;
  step?(state: unknown, ctx: unknown): unknown;
  dispose?(prepared: unknown, state: unknown): void;
  debug?(state: unknown): unknown;
}

function orderOf(snapshot: RuntimeSnapshot, entityId: string): number {
  const i = snapshot.scene.entities.findIndex((e) => e.id === entityId);
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/** One recorded behavior log entry as the runtime ring stores it. */
export interface BehaviorLogEntry {
  code: typeof BEHAVIOR_LOG_CODE;
  reason: BehaviorLogLevel;
  moduleId: string;
  message: string;
}

export type { BehaviorIntent, IntentSet };
export { BehaviorHostError, BehaviorHostIntentLimit, compiledFramesOf, graphNodeIdOf, type CompiledFrame } from './behavior-errors';

/**
 * `ctx.input` — the step's input actions by name. Without named
 * actions in the frame, `move` and `jump` still answer from the frame.
 */
export interface BehaviorInputView extends BehaviorGamepad {
  /**
   * A button 0/1, a 1D axis −1..1, a 2D axis's length; 0 for an unknown name.
   * @graphPure
   * @graphNode Input value
   * @graphLabel name action
   */
  value(name: string): number;
  /**
   * A 2D axis as [x, y] ([value, 0] for others).
   * @graphPure
   * @graphNode Input vector
   * @graphLabel name action
   */
  vector(name: string): [number, number];
  /**
   * Pressed in this step.
   * @graphPure
   * @graphNode Input pressed
   * @graphLabel name action
   */
  pressed(name: string): boolean;
  /**
   * Released in this step.
   * @graphPure
   * @graphNode Input released
   * @graphLabel name action
   */
  released(name: string): boolean;
  /**
   * Down this step (pressed or held).
   * @graphPure
   * @graphNode Input held
   * @graphLabel name action
   */
  held(name: string): boolean;
  /**
   * The pointer this step — where it is in the view (x, y 0–1 from the top left), how far it moved since the last step, the wheel, whether it is over the view (and entered or left it this step), whether the cursor is locked and whether it is over a UI element (`overUi`: a click there went to the UI); null before the pointer is first seen.
   * @graphPure
   * @graphNode Pointer
   */
  pointer(): BehaviorPointer | null;
  /**
   * A pointer button (default left) went down this step — a click.
   * @graphPure
   * @graphNode Pointer pressed
   */
  pointerPressed(button?: 'left' | 'right' | 'middle'): boolean;
  /**
   * A pointer button (default left) went up this step.
   * @graphPure
   * @graphNode Pointer released
   */
  pointerReleased(button?: 'left' | 'right' | 'middle'): boolean;
  /**
   * A pointer button (default left) is down this step.
   * @graphPure
   * @graphNode Pointer held
   */
  pointerHeld(button?: 'left' | 'right' | 'middle'): boolean;
  /**
   * Any key, mouse or pad button that went down this step, bound to an action or not — its device (keyboard, mouse, gamepad) and code (a key's code such as `KeyK` or `Space`, `left`/`right`/`middle`, `button0`…), or null. A key or pad button before a mouse button when several went down.
   * @graphPure
   * @graphNode Any button pressed
   */
  anyPressed(): InputPress | null;
  /**
   * Ask for a free or a locked cursor (locked: hidden and held in the view — its movement still counts); 'auto' goes back to the active input map's setting. Takes effect after the step (the player may have to click the view once before the browser locks it).
   * @graphNode Set cursor
   */
  setCursor(mode: 'free' | 'locked' | 'auto'): void;
  /**
   * The device the player used last — `keyboardMouse` or `gamepad` (then with the pad's id and the family its labels show: xbox, playstation, switch or generic;
   * the player's pad style when one is chosen, and then `detectedFamily` is the one detected from the id).
   * @graphNode skip use Using gamepad (the id and family are for glyph choices a script makes)
   */
  device(): InputDeviceStatus;
  /**
   * The player used a gamepad last (else the keyboard or mouse).
   * @graphPure
   * @graphNode Using gamepad
   */
  usingGamepad(): boolean;
  /**
   * The game's page is hidden (another tab, the window minimised): the game keeps stepping at the project's hidden
   * step rate and draws nothing. The change arrives as input, at the step it happened (a replay sees it there too).
   * @graphPure
   * @graphNode Page hidden
   */
  pageHidden(): boolean;
  /**
   * Every project action with the player's current bindings — per binding its device (keyboard, mouse, gamepad), kind, label and icon (and a composite's parts). A binding's position is the index `rebind` takes.
   * @graphNode skip a list of records; a graph reads Action glyph label / icon
   */
  bindings(): readonly InputActionStatus[];
  /**
   * What to show for an action on a device (default: the device used last) — its first binding from that device as a label, an icon id of the engine's glyph set and the project's own image; null when it has none.
   * @graphNode skip an object with parts; a graph reads Action glyph label / icon
   */
  glyph(action: string, device?: InputDeviceKind): InputGlyph | null;
  /**
   * An action's glyph label for the device used last ('' when it has no binding there) — e.g. "Space", "A", "Cross".
   * @graphPure
   * @graphNode Action glyph label
   */
  glyphLabel(action: string): string;
  /**
   * An action's glyph icon id for the device used last ('' when it has no binding there) — e.g. key, pad-south, mouse-left.
   * @graphPure
   * @graphNode Action glyph icon
   */
  glyphIcon(action: string): string;
  /**
   * What became of binding requests this step (started, rebound, cancelled, timeout, refused, reset, profile).
   * @graphNode skip a list of records; a graph reads Rebinding
   */
  rebindEvents(): readonly InputRebindEvent[];
  /**
   * The rebind listening for input now (action, binding index, part), or null.
   * @graphPure
   * @graphNode Rebinding
   */
  rebinding(): InputRebindTarget | null;
  /**
   * Listen for the next key, button or axis and bind it to an action (a binding index and part, the device, the conflict policy swap/refuse/allow, the cancel key and a timeout in seconds). The host listens after the step; the outcome arrives in `rebindEvents()`.
   * @graphNode skip its options would all be set by a node (part, device); scripts call it
   */
  rebind(action: string, options?: InputRebindOptions): void;
  /**
   * Stop listening for a rebind.
   * @graphNode Cancel rebind
   */
  cancelRebind(): void;
  /**
   * Reset one action's bindings (or all, without a name) to the project's defaults.
   * @graphNode Reset bindings
   */
  resetBindings(action?: string): void;
  /**
   * Use another player profile's saved bindings (a name of 1–32 letters, digits, _ or -; 'default' first).
   * @graphNode Use binding profile
   */
  useBindingProfile(profile: string): void;
  /**
   * The player profile whose bindings are in effect.
   * @graphPure
   * @graphNode Binding profile
   */
  bindingProfile(): string;
}

/** The pointer as a script reads it (`ctx.input.pointer()`). */
export interface BehaviorPointer {
  /** 0 (left) – 1 (right) of the view; the centre while the cursor is locked. */
  readonly x: number;
  /** 0 (top) – 1 (bottom) of the view. */
  readonly y: number;
  /** Movement since the last step as fractions of the view's width / height (y down). */
  readonly dx: number;
  readonly dy: number;
  /** Wheel notches since the last step (positive towards the user). */
  readonly wheel: number;
  /** Over the game view. */
  readonly over: boolean;
  /** It came over the view / left it this step. */
  readonly entered: boolean;
  readonly left: boolean;
  /** The cursor is locked (hidden, held in the view). */
  readonly locked: boolean;
  /**
   * Over a UI element that takes the pointer (a project UI
   * button, input or modal backdrop, the engine pause panel) — a click there
   * went to the UI, so a game ignores world clicks while it is true.
   */
  readonly overUi: boolean;
}

const POINTER_BIT: Readonly<Record<string, number>> = Object.freeze({ left: 1, right: 2, middle: 4 });
const NO_CURSOR_CONTROL = (): void => {
  /* a host without the cursor channel (tests, engine modules) ignores the request */
};
/** A host without the input-status channel: the keyboard, no bindings, requests ignored. */
const NO_INPUT_STATUS: InputStatusView = Object.freeze({
  device: (): InputDeviceStatus => Object.freeze({ kind: 'keyboardMouse' as const }),
  actions: (): readonly InputActionStatus[] => [],
  events: (): readonly InputRebindEvent[] => [],
  rebinding: (): InputRebindTarget | null => null,
  profile: (): string => 'default',
  hidden: (): boolean => false,
  request: (): void => undefined,
  pad: (): void => undefined,
});

/** `ctx.input` of the step's own frame: one view per frame object, shared by every instance and phase of the step. */
function createInputViews(): (src: StepContext) => BehaviorInputView {
  let frame: ActionFrame | null = null;
  let view: BehaviorInputView | null = null;
  return (src) => {
    if (frame === src.action && view !== null) return view;
    frame = src.action;
    // `setCursor` goes to the runtime's cursor channel (one per runtime).
    return (view = inputView(frame, src.cursor?.request, src.inputStatus));
  };
}

/** (`used`: told which action a script found in use, '' for any key.) */
export function inputView(frame: ActionFrame, setCursor: (mode: 'free' | 'locked' | 'auto') => void = NO_CURSOR_CONTROL, status: InputStatusView = NO_INPUT_STATUS, used?: (action: string) => void): BehaviorInputView {
  const deviceKind = (d: unknown): InputDeviceKind => {
    if (d === undefined) return status.device().kind;
    if (d !== 'keyboardMouse' && d !== 'gamepad') throw new Error(`a device is 'keyboardMouse' or 'gamepad' (got ${JSON.stringify(String(d)).slice(0, 40)})`);
    return d;
  };
  // Every action is a named action of the frame (version 2 has no move/jump channels).
  const get = (name: string): { v: number; x?: number; y?: number; p: string } | undefined => {
    const a = frame.actions?.[name];
    if (used !== undefined && a !== undefined && (a.v !== 0 || a.p !== 'none' || (a.x ?? 0) !== 0 || (a.y ?? 0) !== 0)) used(name);
    return a;
  };
  return Object.freeze({
    value: (name: string) => get(String(name))?.v ?? 0,
    vector: (name: string): [number, number] => {
      const a = get(String(name));
      return a === undefined ? [0, 0] : [a.x ?? a.v, a.y ?? 0];
    },
    pressed: (name: string) => get(String(name))?.p === 'pressed',
    released: (name: string) => get(String(name))?.p === 'released',
    held: (name: string) => {
      const p = get(String(name))?.p;
      return p === 'pressed' || p === 'held';
    },
    pointer: (): BehaviorPointer | null => pointerOf(frame),
    pointerPressed: (button?: string) => ((frame.pointer?.pressed ?? 0) & bitOf(button)) !== 0,
    pointerReleased: (button?: string) => ((frame.pointer?.released ?? 0) & bitOf(button)) !== 0,
    pointerHeld: (button?: string) => ((frame.pointer?.buttons ?? 0) & bitOf(button)) !== 0,
    anyPressed: (): InputPress | null => {
      if (frame.press !== undefined) used?.('');
      return frame.press ?? mousePressOf(frame.pointer?.pressed ?? 0);
    },
    setCursor: (mode: 'free' | 'locked' | 'auto'): void => {
      if (mode !== 'free' && mode !== 'locked' && mode !== 'auto') throw new Error(`setCursor takes 'free', 'locked' or 'auto' (got ${JSON.stringify(String(mode)).slice(0, 40)})`);
      setCursor(mode);
    },
    // Bindings, the device in use and rebinding.
    device: (): InputDeviceStatus => status.device(),
    usingGamepad: (): boolean => status.device().kind === 'gamepad',
    pageHidden: (): boolean => status.hidden(),
    bindings: (): readonly InputActionStatus[] => status.actions(),
    glyph: (action: string, device?: InputDeviceKind): InputGlyph | null => glyphOfAction(status.actions(), String(action), deviceKind(device)),
    glyphLabel: (action: string): string => glyphOfAction(status.actions(), String(action), status.device().kind)?.label ?? '',
    glyphIcon: (action: string): string => glyphOfAction(status.actions(), String(action), status.device().kind)?.icon ?? '',
    rebindEvents: (): readonly InputRebindEvent[] => status.events(),
    rebinding: (): InputRebindTarget | null => status.rebinding(),
    rebind: (action: string, options?: InputRebindOptions): void => status.request({ op: 'rebind', action, options: checkRebindOptions(action, options) }),
    cancelRebind: (): void => status.request({ op: 'cancel' }),
    resetBindings: (action?: string): void => {
      if (action !== undefined && !isActionName(action)) throw new Error(`resetBindings takes an action name or nothing (got ${JSON.stringify(String(action)).slice(0, 40)})`);
      status.request(action === undefined ? { op: 'reset' } : { op: 'reset', action });
    },
    useBindingProfile: (profile: string): void => {
      if (!isBindingProfile(profile)) throw new Error(`a binding profile is 1–32 letters, digits, _ or - (got ${JSON.stringify(String(profile)).slice(0, 40)})`);
      status.request({ op: 'profile', profile });
    },
    bindingProfile: (): string => status.profile(),
    // The gamepad past its buttons and sticks.
    ...gamepadOf(frame, status.pad),
  });
}

const MOUSE_PRESSES: readonly InputPress[] = Object.freeze(['left', 'right', 'middle'].map((code) => Object.freeze({ device: 'mouse' as const, code })));
/** The first mouse button among the pressed bits (left, right, middle), or null. */
function mousePressOf(bits: number): InputPress | null {
  if ((bits & 1) !== 0) return MOUSE_PRESSES[0]!;
  if ((bits & 2) !== 0) return MOUSE_PRESSES[1]!;
  if ((bits & 4) !== 0) return MOUSE_PRESSES[2]!;
  return null;
}

function bitOf(button: unknown): number {
  return button === undefined ? 1 : (POINTER_BIT[String(button)] ?? 0);
}

/** The frame's pointer as a script reads it (the runtime completes the frame's sample with the held state). */
const pointerViews = new WeakMap<object, BehaviorPointer>();
function pointerOf(frame: ActionFrame): BehaviorPointer | null {
  const p = frame.pointer;
  if (p === undefined) return null;
  let v = pointerViews.get(p);
  if (v === undefined) {
    const e = p as PointerSample & { entered?: boolean; left?: boolean };
    v = Object.freeze({ x: p.x, y: p.y, dx: p.dx ?? 0, dy: p.dy ?? 0, wheel: p.wheel ?? 0, over: p.over !== false, entered: e.entered === true, left: e.left === true, locked: p.locked === true, overUi: p.overUi === true });
    pointerViews.set(p, v);
  }
  return v;
}
