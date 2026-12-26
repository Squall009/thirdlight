/**
 * Runtime types of the simulation: the instantiate config, simulation state,
 * modules and their phases, and the step context a module runs with.
 */

import type { EntityV3, Quat, Vec3 } from '@thirdlight/project-model';
import type { ActionFrame, ActionSource } from './actions';
import type { BehaviorIntent, BehaviorLogLevel, IntentSet } from './intents';
import type { ErrorCode } from './errors';
import type { CharacterClearanceResult3D, PhysicsPort3D, PhysicsStepClient, PhysicsVec3, RaycastHit3D, Vec2 } from './ports';
import { type BehaviorSceneControl, type GameplaySettings, type RuntimeSnapshot } from './types-scene';
import { type AnimatorEventRecord, type BehaviorAnimatorControl, type BehaviorApp, type BehaviorCamera, type BehaviorCharacter, type BehaviorCollectible, type BehaviorBody, type BehaviorDialogue, type BehaviorEnvironment, type BehaviorGameState, type BehaviorHealth, type BehaviorHitbox, type BehaviorLifecycle, type BehaviorLook, type BehaviorModes, type BehaviorPatrol, type BehaviorSignals, type BehaviorSockets, type BehaviorTagQuery, type BehaviorTimeline, type BehaviorUi, type BehaviorStats, type BehaviorDisplay, type BehaviorLighting } from './types-behavior-world';
import { type BehaviorAudio, type BehaviorDecals, type BehaviorEffects, type BehaviorMessageControl, type BehaviorSave, type BehaviorSpawnControl, type DebugCommandArgs, type DebugCommandOptions, type PrimitiveEventRecord, type TriggerEventRecord } from './types-behavior';

/** Config accepted by `instantiateRuntime` (strict shape). */
export interface InstantiateConfig {
  snapshot: RuntimeSnapshot;
  registry: SimulationRegistry;
  /** Module IDs present in `registry`. Default: none. */
  modules?: readonly string[];
  /** The injected per-step input port. Default: neutral frames. */
  actions?: ActionSource;
  /** An already-initialized physics port. Required by port-requiring sets. */
  physics?: PhysicsPort3D;
  /** How the scenes' voxel worlds are opened (their chunk sources and workers). Absent: voxel worlds stream nothing and read null. */
  voxels?: import('./voxel-world-host').VoxelWorldPorts;
  /** The host's network port: it holds the sockets of `ctx.net`'s connections (absent: no network). */
  net?: import('./net').NetPort;
  /** Gameplay settings input, resolved + deep-frozen at instantiate. Default: registry defaults. */
  settings?: unknown;
  /** Monotonic seconds. Default `performance.now() / 1000`. */
  clock?: () => number;
  /** `"raf"` requires `requestAnimationFrame`; `"manual"` = host calls `tick`. */
  driver?: { kind: 'raf' } | { kind: 'manual' };
  /** Integer 1 ≤ v ≤ 1000. Default 120. */
  fixedStepHz?: number;
  /** Called once per frame after the step update. */
  onFrame?: () => void;
  /**
   * Values the scripts see in `ctx.save` from step 0 (a test or
   * debug start: "Play from…", `tl_play_start` variables). Same rules as
   * `ctx.save.set` (≤ 64 keys, each ≤ 4 KB as JSON); a value that breaks
   * them is `config_invalid`.
   */
  variables?: Readonly<Record<string, unknown>>;
  /**
   * The game mode runs start in (a Play start option: "Play
   * from…", `tl_play_start` mode) instead of the first one. A mode the
   * snapshot does not have is `config_invalid`; ignored without modes.
   */
  startMode?: string;
  /** The stored project settings document (values that do not fit the save schema's fields fall back to the defaults). */
  projectSettings?: Readonly<Record<string, unknown>>;
  /**
   * The player's browser and system families (`ctx.system`): a start argument the page classified once, outside the
   * step digest. Absent: `other` for both (every Play and headless run).
   */
  system?: import('@thirdlight/shared').SystemFamilies;
  /** Whether this build can quit itself (`ctx.app.canQuit`): a start argument, true only on the desktop shell's origin outside Play. */
  canQuit?: boolean;
  /**
   * Who is in the game when it starts (join entries, and drives after them).
   * Absent: the players at this machine the project's player settings start
   * with (one without settings); `[]` for a machine nobody plays at.
   */
  roster?: readonly import('@thirdlight/project-model').RosterEntry[];
  /**
   * What a game that can be played online gets from its host: the sockets of
   * its sessions and, on a machine that runs the game for others, the
   * server's rules. The project needs player settings. Absent: it is played
   * on this machine only.
   */
  online?: import('./online/setup').OnlineSetup;
}

/**
 * The independent mutable simulation state. `prev`/`curr`
 * hold the transforms at the end of step n−1 / step n; every simulation
 * mutation writes only here, never to the (deep-frozen) snapshot.
 */
export interface TransformState {
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
}

/** Per-entity simulation data (the `entities` map values). */
export interface SimEntityData {
  id: string;
  parentId: string | null;
  name?: string;
  transform: TransformState;
  box?: { size: Vec3; material: { color: string } };
  /** v2 marker: the entity carries `components.collider`. */
  hasCollider?: true;
  /** v2 marker: the entity carries `components.controller`. */
  hasController?: true;
  /** The kinds of the entity's components, as stored (`ctx.world.withComponent`). */
  componentKinds?: readonly string[];
}

export interface SimState {
  /** Entity IDs in snapshot document order. */
  order: readonly string[];
  entities: ReadonlyMap<string, SimEntityData>;
  stepIndex: number;
  /** Always `stepIndex / fixedStepHz` (single division, no accumulation). */
  simTime: number;
  /** Transforms at the end of step n−1. */
  prev: Map<string, TransformState>;
  /** Transforms at the end of step n (modules mutate this in place). */
  curr: Map<string, TransformState>;
}

/** Module config passed to `SimulationModuleSpec.create`. */
export interface ModuleConfig {
  fixedStepHz: number;
  /** The resolved, deep-frozen gameplay settings (M2 sets). */
  settings: Readonly<GameplaySettings>;
  /** The snapshot's `schemaVersion` (3, or 4 for the merged start scenes). */
  sceneVersion: 3 | 4;
  /**
   * The runtime's bounded diagnostics sink for behavior `ctx.log` calls
   * (an M2 host seam): the runtime owns
   * the 32-entry ring, the module owns its per-instance ring and counters.
   */
  /** `at` is where in the project's compiled script the log was called (when found). */
  behaviorLog?: (level: BehaviorLogLevel, message: string, at?: { file: string; line: number; column: number }) => void;
  /** A script instance its own error switched off (the runtime lists it; the run goes on without that instance). */
  scriptStopped?: (stop: ScriptStop) => void;
  /** The runtime's live tag index (follows scene loads/unloads). */
  tags?: BehaviorTagQuery;
  /**
   * Read-only queries of the 3D world for the
   * character controller module (a ray; the clearance of the character's
   * capsule at an origin) — not part of the scripts' context.
   */
  character3D?: Character3DQueries;
}

/** One script instance switched off because a hook of it threw (or returned a value or a promise). */
export interface ScriptStop {
  behaviorId: string;
  /** The object the instance runs on. */
  entityId: string;
  /** The hook that failed: `step` or a callback name. */
  hook: string;
  /** Absent for `instantiate` (it runs outside the phases). */
  phase?: SimulationPhase;
  /** Absent when the hook ran outside a step (the runtime's current step then). */
  stepIndex?: number;
  code: ErrorCode;
  /** The contract reason (`behavior_step_failed`, `behavior_step_async`, `behavior_state_shared`, …). */
  reason: string;
  message: string;
  detail?: string;
  /** The visual-script node that was running. */
  nodeId?: string;
  /** Where in the compiled script it was thrown, innermost first. */
  frames?: { file: string; line: number; column: number }[];
}

/** The 3D world queries the character controllers use to find what they can hold and room for their body there. */
export interface Character3DQueries {
  /** The nearest surface along a ray that holds a character (nobody who is pushed aside does); with `passes`, the nearest a hand could lie on: the colliders it names and cells drawn nowhere are passed over. */
  raycast(origin: PhysicsVec3, direction: PhysicsVec3, maxDistance: number, passes?: (entityId: string) => boolean): RaycastHit3D | null;
  /** The clearance of a character's capsule if its origin were at `origin` (absent id: the first character's; null: the port cannot tell). */
  clearance(origin: PhysicsVec3, characterId?: string): CharacterClearanceResult3D | null;
  /** The share (0–1) of `delta` a character's capsule moves from `origin` before it meets something (1 too where the port cannot tell). */
  sweep(origin: PhysicsVec3, delta: PhysicsVec3, characterId?: string): number;
}

/**
 * Simulation module shape:
 * `step` mutates `curr` consistently or throws; `dispose?` is called by
 * `runtime.dispose()`. The shape of a module that declares no
 * phases (it runs in the implicit transform phase).
 */
export interface SimulationModule {
  step(state: SimState, stepIndex: number): void;
  dispose?(): void;
}

/**
 * The canonical simulation phase order.
 */
export type SimulationPhase = 'intent' | 'controller' | 'transform';

export const SIMULATION_PHASE_ORDER: readonly SimulationPhase[] = [
  'intent',
  'controller',
  'transform',
];

/**
 * The player's collision capsule as the systems use it —
 * `radius`, the centre-line `halfHeight` (the total height is
 * `2 × (halfHeight + radius)`) and the centre's `offset` from the entity
 * origin. Positions the runtime reports (the player's transform, motion
 * segments) are the entity origin; the capsule centre is origin + offset.
 */
export interface PlayerCapsule {
  readonly radius: number;
  readonly halfHeight: number;
  readonly offset: Vec2;
}

/**
 * The runtime-called reset context: the character was placed (a restart
 * `replay`, a scene arrival or respawn `transfer`). `state.curr` is writable
 * only for the module's declared owners.
 */
export interface ModuleResetContext {
  readonly reason: 'replay' | 'transfer';
  /** The upcoming step index. */
  readonly stepIndex: number;
  /** The reset character centre (the placed controller's; at a restart, the first controller's). */
  readonly playerCenter: Readonly<Vec2>;
  /**
   * The player controller that was placed (a transfer: a respawn, an
   * arrival, a script's placement). Absent: a run restart, which resets
   * every controller (each from where it starts, `state.curr`).
   */
  readonly characterId?: string;
  readonly state: SimState;
}

/**
 * The M2 phase-declaring module shape. `transformOwners`
 * is declared once, at `create`; the runtime validates it before any step.
 * `SimulationModule` stays the name of the M1 shape.
 */
export interface SimulationPhaseModule {
  readonly transformOwners: readonly string[];
  step(phase: SimulationPhase, ctx: StepContext): void;
  /** The runtime-called reset hook (the character was placed: a restart, an arrival, a respawn). */
  reset?(ctx: ModuleResetContext): void;
  /**
   * A scene was loaded at a step boundary — `entities` are its
   * resolved entities. A module that keeps per-entity state (the behavior
   * host) attaches to them; it may throw to refuse (the load fails the run).
   */
  sceneLoaded?(entities: readonly EntityV3[]): void;
  /**
   * These entities were unloaded; release what belongs to them. `reload`:
   * their scene is reloaded and they come straight back as authored (a
   * script host starts them over as at a run restart, without leave callbacks).
   */
  sceneUnloaded?(entityIds: ReadonlySet<string>, how?: 'unload' | 'reload'): void;
  dispose?(): void;
}

/**
 * The frozen per-phase context. The phase-scoped `state.curr` write target
 * is `ctx.state`.
 */
export interface StepContext {
  readonly stepIndex: number;
  readonly phase: SimulationPhase;
  /** The sampled frame — identical for every phase of this step. */
  readonly action: ActionFrame;
  readonly settings: Readonly<GameplaySettings>;
  readonly physics: PhysicsStepClient;
  /** The phase-scoped mutable state view (`curr` writable only for owned entities). */
  readonly state: SimState;
  /**
   * The intents committed so far in this step: in the
   * `intent` phase a module sees only what earlier modules committed, in later
   * phases the full set. Frozen.
   */
  readonly intents: IntentSet;
  /**
   * Commit one validated intent (in the contract's exhaustive order). Throws
   * a `BehaviorIntentError` on any rejection; the runtime turns it into the
   * contract's fail-stop.
   */
  emit(intent: BehaviorIntent): void;
  /** The scene API (v4 snapshots with a scene catalog). */
  readonly scenes?: BehaviorSceneControl;
  /** The animators of the loaded entities (`ctx.animator(id)` in scripts). */
  readonly animators?: BehaviorAnimatorControl;
  /** The clip events of the previous step (`ctx.events` in scripts). */
  readonly animatorEvents?: readonly AnimatorEventRecord[];
  /** Signals (seen one step after they are emitted). */
  readonly signals?: BehaviorSignals;
  /** The run's counters and the character's health. */
  readonly game?: BehaviorGameState;
  /** Play a sound (an audio asset) — presentation only, never part of the simulation. */
  readonly audio?: BehaviorAudio;
  /** `ctx.audio` for a script on an object: the sounds it starts belong to that object (or its scene; the play's `owner`). */
  readonly audioOwned?: (entityId: string) => BehaviorAudio;
  /** Play visual effects — presentation only, never part of the simulation. */
  readonly effects?: BehaviorEffects;
  /** Leave decals on surfaces — presentation only, never part of the simulation. */
  readonly decals?: BehaviorDecals;
  /** Values kept in the player's save. */
  readonly save?: BehaviorSave;
  /** Spawn prefab copies into the running game and destroy them. */
  readonly spawner?: BehaviorSpawnControl;
  /** One script object's own `ctx.spawn` (its copies are spawned in its scene; a scene reload removes them). */
  readonly spawnerOwned?: (entityId: string) => BehaviorSpawnControl;
  /**
   * The triggers the player entered or left in the previous step
   * (every trigger; the behavior host gives each script those it owns, in
   * `ctx.events`).
   */
  readonly triggerEvents?: readonly TriggerEventRecord[];
  /**
   * The primitives' events of the previous step (health changes,
   * collections, patrol turns, hitbox contacts — every object's; the behavior
   * host gives each script those of the objects it owns, in `ctx.events`).
   */
  readonly primitiveEvents?: readonly PrimitiveEventRecord[];
  /** Any object's health (`ctx.health`). */
  readonly health?: BehaviorHealth;
  /** Patrollers (`ctx.patrol`). */
  readonly patrol?: BehaviorPatrol;
  /** Hitboxes (`ctx.hitbox`). */
  readonly hitbox?: BehaviorHitbox;
  /** Collectibles (`ctx.collectible`). */
  readonly collectible?: BehaviorCollectible;
  /** The objects physics moves (`ctx.body`). */
  readonly body?: BehaviorBody;
  /** The character (`ctx.character`). */
  readonly character?: BehaviorCharacter;
  /** Per-object look overrides (`ctx.look`). */
  readonly look?: BehaviorLook;
  /** Messages between scripts (the behavior host gives each script its own `ctx.messages`). */
  readonly messages?: BehaviorMessageControl;
  /**
   * The objects switched off now (by a script, with their children) — the behavior host
   * sends `onEnable`/`onDisable` when an instance's object changes side.
   */
  readonly inactiveEntities?: ReadonlySet<string>;
  /**
   * The active camera's yaw this step — radians
   * about +Y, 0 looking along −Z (three.js' default camera) — when a camera
   * rig provides one; the 3D character reads its move input relative to it.
   * Absent: world axes (the input's y pushes along −Z, its x along +X).
   */
  readonly cameraYaw?: number;
  /**
   * The way an object faces to look where the view does (radians about +Y, 0
   * facing +Z), while the live camera's target is that object; undefined
   * otherwise. A controller that faces the view reads it.
   */
  readonly viewFacing?: (entityId: string) => number | undefined;
  /** The virtual cameras (`ctx.camera`; a scene without one answers false/null). */
  readonly camera?: BehaviorCamera;
  /** Sockets (`ctx.sockets`). */
  readonly sockets?: BehaviorSockets;
  /** The cursor a script asks for (`ctx.input.setCursor`; simulation state the host applies after the step). */
  readonly cursor?: { readonly request: (mode: 'free' | 'locked' | 'auto') => void };
  /** The host's input status (device, bindings, rebind events) and the binding-request queue (`ctx.input`). */
  readonly inputStatus?: import('./input-status').InputStatusView;
  /** The project's debug commands (declared and received per phase; the behavior host adds the handler). */
  readonly debug?: { command(name: string, options?: DebugCommandOptions): readonly DebugCommandArgs[] };
  /** The loaded splines (`ctx.splines`). */
  readonly splines?: import('./splines').BehaviorSplines;
  /** The voxel worlds of the loaded scenes (`ctx.voxels`). */
  readonly voxels?: import('./voxel-api').BehaviorVoxels;
  /** The ways over what is solid (`ctx.nav`). */
  readonly nav?: import('./nav-api').BehaviorNav;
  /** Objects that walk to places by themselves (`ctx.walker`). */
  readonly walker?: import('./walker-api').BehaviorWalker;
  /** Objects that notice others by themselves (`ctx.senses`). */
  readonly senses?: import('./sense-api').BehaviorSenses;
  /** The voxel worlds' fluids (`ctx.water`; the character controllers read it). */
  readonly water?: import('./water-api').BehaviorWater;
  /** The parts characters wear (`ctx.parts`). */
  readonly parts?: import('./parts').BehaviorParts;
  /** Graph-material parameters per object (`ctx.materials`). */
  readonly materials?: import('./material-params').BehaviorMaterials;
  /** Project saves (`ctx.saves`). */
  readonly saves?: import('./project-saves').BehaviorSaves;
  /** Asset handles (`ctx.assets`). */
  readonly assets?: import('./asset-handles').BehaviorAssets;
  /** Network connections (`ctx.net`). */
  readonly net?: import('./net').BehaviorNet;
  /** The project UI (`ctx.ui`: the view model, shown documents, UI events). */
  readonly ui?: BehaviorUi;
  /** The page's frame statistics (`ctx.stats`). */
  readonly stats?: BehaviorStats;
  /** The frame-rate cap (`ctx.display`). */
  readonly display?: BehaviorDisplay;
  /** The player's browser and system families (`ctx.system`). */
  readonly system?: import('@thirdlight/shared').SystemFamilies;
  /** Whether this build can quit itself and the quit request (`ctx.app`). */
  readonly app?: BehaviorApp;
  /** The lighting drawn (`ctx.lighting`). */
  readonly lighting?: BehaviorLighting;
  /** Conversations (`ctx.dialogue`). */
  readonly dialogue?: BehaviorDialogue;
  /** The game modes (`ctx.modes`; present while the project has modes). */
  readonly modes?: BehaviorModes;
  /** The run lifecycle (`ctx.lifecycle`). */
  readonly lifecycle?: BehaviorLifecycle;
  /**
   * Whether the behavior on this entity runs this step (its
   * behavior group ticks in the current game mode). Absent: every behavior
   * runs (no modes, or the mode ticks every group).
   */
  readonly behaviorTicks?: (entityId: string) => boolean;
  /** Timelines (`ctx.timeline`). */
  readonly timeline?: BehaviorTimeline;
  /** Environment presets (`ctx.environment`). */
  readonly environment?: BehaviorEnvironment;
  /** Generic component access (`ctx.entity(ref)`; the behavior host names the writing script). */
  readonly entities?: import('./entity-access').BehaviorEntityControl;
  /** The shell's scene list (`ctx.shell`). */
  readonly shell?: BehaviorShell;
  /** The climb volume the character is in (the character controllers; not the scripts' context). */
  readonly climb?: ClimbQuery;
  /** How tall a character's capsule is (the character controllers; not the scripts' context). */
  readonly capsule?: CapsuleControl;
  /** Who plays the game (`ctx.players`). */
  readonly players?: import('./types-players').BehaviorPlayers;
  /** Playing with others over a network (`ctx.online`). */
  readonly online?: import('./types-online').BehaviorOnline;
  /** This step's frame with the input of the player an object belongs to in place of its own (absent: everybody reads `action`). */
  readonly actionFor?: (entityId: string) => ActionFrame;
  /** That player's input as scripts read it, with their own device (null: the object's is the step's own, `action`). */
  readonly inputFor?: (entityId: string) => import('./behavior').BehaviorInputView | null;
  /** Told which object's script hook runs, and null after it: a call that names no player means the character that script is on or under (absent: the first player's, whatever calls). */
  readonly callerIs?: (entityId: string | null) => void;
  /** An object that left the game was another machine's in an online game: what its script does on leaving is done there (absent: none was). */
  readonly leftElsewhere?: (entityId: string) => boolean;
  /**
   * This context as one player controller reads it: its own player's input
   * and view in place of the first local player's; null for a controller
   * another machine moves, which is not stepped here (absent: every
   * controller reads this one).
   */
  readonly forController?: (entityId: string) => StepContext | null;
}

/** A player character's capsule made lower and as tall again (it crouches, lies down, gets up). */
export interface CapsuleControl {
  /**
   * Make a player controller's capsule `height` metres tall (both end caps
   * included), its feet where they are: lower always, taller only where it
   * then fits (false: something is in the way, and nothing changed). `probe`
   * only says whether it would. Controller phase only.
   */
  resize(entityId: string, height: number, probe?: boolean): boolean;
}

/** Where a player character may climb. */
export interface ClimbQuery {
  /** The climb volume a player controller's capsule centre is in now (its object, world up and across axes), or null; absent id: the first. */
  volume(entityId?: string): import('./blocks').ClimbVolumeView | null;
  /** What is marked as climbable in the running game (absent: nothing). */
  readonly marks?: import('./climb-marks').ClimbMarks | undefined;
  /** How far what carries an object has moved in this step (m; its colliders come after it at the step's end). */
  motionOf?(entityId: string): readonly [number, number, number];
  /** How far what holds on to an object at a place of the world is taken along in this step (m): by what carries it, or by the body physics moves that it is. */
  holdMotion?(entityId: string, at: readonly [number, number, number]): readonly [number, number, number];
}

/**
 * `ctx.shell` — the game shell's scene list (`content.shell`) from scripts. Deprecated: a game changes levels with
 * `ctx.scenes.load` / `unload` and picks the look with `ctx.scenes.setActive`; every call writes one Problems line
 * per Play.
 */
export interface BehaviorShell {
  /**
   * Deprecated (one Problems line per Play): moves to the next entry of the shell's scene list at the next step
   * boundary, as the shell's `nextScene` UI action (the previous listed scene unloads unless it is a start scene,
   * the entry's scene loads, the character arrives at its spawn). False when the list has no next entry; a second
   * call in the same step asks for the same move.
   * @deprecated Use `ctx.scenes.load(next, {unload: [current]})` and `ctx.scenes.setActive(next)`.
   * @graphNode Next scene (deprecated)
   */
  nextScene(): boolean;
  /**
   * Deprecated (one Problems line per Play): the scene list entry the run is at (-1: none); only the list's own
   * moves change it.
   * @deprecated Keep the game's own level order; `ctx.scenes.loaded()` and `ctx.scenes.active()` say where it is.
   * @graphPure
   * @graphNode Scene list entry (deprecated)
   */
  sceneIndex(): number;
  /**
   * Deprecated (one Problems line per Play): how many entries the shell's scene list has (0: none).
   * @deprecated Keep the game's own level order.
   * @graphPure
   * @graphNode Scene list length (deprecated)
   */
  sceneCount(): number;
}

export interface SimulationModuleSpec {
  id: string;
  /**
   * The declared phases: non-empty, unique, canonical
   * order. Absent ⇒ an M1 module that runs in an implicit `transform`
   * phase.
   */
  phases?: readonly SimulationPhase[];
  /** Module IDs this spec cannot coexist with. */
  excludes?: readonly string[];
  /**
   * The spec needs an injected physics port (without one: `config_invalid`,
   * reason `physics_port`).
   */
  requiresPhysicsPort?: boolean;
  /**
   * Components the module needs on at least one scene entity (a
   * composition refuses to start the module without one, naming the
   * component). The module declares it; no host assumes it.
   */
  requiresEntityWith?: readonly string[];
  create(snapshot: RuntimeSnapshot, cfg: ModuleConfig): SimulationModule | SimulationPhaseModule;
}

/**
 * Branded simulation-module registry. Create with
 * `createSimulationRegistry()`; register engine modules with
 * `registerSimulationModule`.
 */
export interface SimulationRegistry {
  [registryBrand]: Map<string, SimulationModuleSpec>;
}
export const registryBrand: unique symbol = Symbol('thirdlight.simulation-registry');