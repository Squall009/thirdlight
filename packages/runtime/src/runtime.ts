/**
 * Runtime core: lifecycle, mutable simulation state, fixed steps with
 * bounded catch-up, interpolation and frame ordering, diagnostics, module
 * phases, ports, transform ownership and the fail-stop lifecycle.
 *
 * The runtime owns the single frame driver (rAF or manual). Every public
 * call returns a result object and never throws on protocol misuse. The
 * runtime core is three-free (project-model only) and
 * carries no hidden globals (every instance is an explicit object).
 *
 * Two module-set modes share the same constructor:
 *
 * - **M1 mode** (no selected spec declares phases): a module throw is a
 *   no-op step (the `curr`
 *   copy is restored) and `failed` is unreachable.
 * - **M2 mode** (at least one selected spec declares phases): the canonical
 *   phase order `intent → controller → physics → transform`, the write
 *   guard, transform-ownership validation, the settle pre-roll, per-step
 *   action sampling and fail-stop with no rollback.
 */
import { threadProfiler as P } from '@thirdlight/shared';
import { runtimeVoxels } from './runtime-voxels';
import { RuntimeNet } from './net';
import type { VoxelWorldObservation } from './voxel-observe';
import type { RuntimeArgs } from './runtime-args';
import { RuntimeSplines } from './splines';
import { fail } from './runtime-config';
import { RuntimeMaterials, type MaterialRenderChange } from './material-params';
import { RuntimeAssetHandles, type AssetHandleAnswer, type AssetHandleRequest } from './asset-handles';
import { PresentationRequests } from './presentation-requests';
import { saveSectionsPort } from './save-sections';
import { RuntimeSaves, type SaveEvent, type SaveRequest, type SaveSectionsPort } from './project-saves';
import { AppControl, type AppRequest } from './app-control';
import { animationRangeOf, HIDDEN_STEP_HZ_MIN, hiddenStepHzOf, projectFrameRateCap, seeThroughSettingsOfProject } from '@thirdlight/project-model';

import { type InputBindingRequest } from './input-status';
import type { PadRequest } from './pad-output';
import {
  type EntityV3,
} from '@thirdlight/project-model';
import {
  neutralFrame,
  InputFrameError,
  type ActionFrame,
  type ActionSource,
  type DebugCommandCall,
  } from './actions';

import { type RuntimeError } from './errors';
import { RuntimeSim, cloneCurr, messageOf } from './runtime-sim';
import { RuntimeFaults, behaviorDebugOf, behaviorPropertiesOf } from './runtime-faults';
import { RuntimeScenes } from './runtime-scenes';
import { RuntimeEntities } from './runtime-entities';
import type { ArrivalTarget } from './character-placement';
import { RuntimeCharacters } from './runtime-characters';
import { FrameDriver } from './runtime-frame';
import { playEventCues, timelineHostOf } from './runtime-bindings';
import { RuntimeInput, type HeldPointer } from './runtime-input';
import { RuntimeOnline } from './runtime-online';
import { onlineApi } from './online/api';
import { RuntimePhases } from './runtime-phases';
import { ScriptContext } from './script-context';
import { blockControls, savedValues, setStartVariables, socketControlOf, timelineControlOf } from './script-controls';
import { GameUi } from './player-ui';
import type { UiEventRecord, UiOutput, UiStateView } from './ui';
import { EngineStatsHolder } from './engine-stats';
import type { FramePacingStats } from './frame-pacing';
import type { GpuNeeds } from './steady-rate';
import { drawnSecondsAt } from './frame-clock';
import { FrameLoop } from './frame-loop';
import { hiddenCatchUpSeconds } from './hidden-floor';
import { ModeState, type ModeView } from './modes';
import type { BehaviorDebugView, BehaviorPropertyView } from './behavior';
import type { BehaviorLogLevel } from './intents';


import { type AnimatorPose } from './animator';
import { AnimatorSystem } from './animator-system';
import { modelSizes } from './model-size';
import { randomSeedOf } from './random';
import { AudioMixer, type AudioCommand } from './audio-mixer';
import { RuntimeSound } from './runtime-sound';
import { createScriptAudio } from './script-audio';
import { DialogueRunner, type DialogueInputRecord } from './dialogue';
import { cameraBlendOf, type CameraViewInfo, type DrawnLens } from './camera-brain';
import { cameraPhysics } from './camera-physics';
import { isUndrawnBody } from './voxel-bodies';
import { RuntimeViews } from './views';
import { KeptObjects } from './kept';
import { EnvironmentDirector } from './environment-director';
import { type EnvironmentBlendView } from './environment-blend';
import { SocketSystem } from './sockets';
import { TimelineSystem, type TimelineView } from './timeline';
import { blocksCharacterOf, GameplayBlocks } from './blocks';
import { voxelClimbOf } from './climb-marks';
import { createGameControl } from './game-control';
import { createShellControl } from './scene-list';
import { loadOp } from './scene-control';
import { EntityAccess, type LightOverride, type WrittenVisuals } from './entity-access';
import { entityAccessHostOf } from './entity-access-host';
import { StepReads, type DrawnSteps } from './step-reads';
import { arbiterFollows, STEP_SPAN as S } from './step-spans';
import type { PlayerControllers } from './player-controllers';
import { playersHostOf } from './players-host';
import { RuntimePlayers } from './runtime-players';
import type { Vec2 } from './ports';
import {
  type CameraInfo,
  type SceneLoadOptions,
  type SceneLoadRequest,
  type SceneSetView,
  type EffectRequest,
  type DecalRequest,
  type InterpolatedState,
  type InterpolatedVisitor,
  type StepPairVisitor,
  type Runtime,
  type RuntimeDiagnostics,
  type RuntimeDiagnosticsHead,
  type SimState,
  type SimulationModule,
  type SimulationPhaseModule,
  type TransformState,
  type DebugCommandState,
} from './types';

export type { HeldPointer } from './runtime-input';

export { PHYSICS_QUERY_LIMIT } from './physics-query-args';

export { EFFECT_MAX_QUEUED_REQUESTS } from './presentation-requests';
export { catchUpSteps, MAX_CATCHUP_SECONDS } from './frame-clock';
export * from './runtime-args';

const NO_LOOKS: ReadonlyMap<string, import('./primitives').EntityLook> = new Map();
const NO_HEALTHS: import('./primitives').HealthsView = Object.freeze({});

export class RuntimeInstance implements Runtime {
  /** The simulation state the parts share (the module set, the entities and their transforms, the step). */
  private readonly sim: RuntimeSim;
  /** Errors, Problems lines and the fail-stop. */
  private readonly faults: RuntimeFaults;
  /** The loaded scene set, scene requests, transitions and the scene list. */
  private readonly scenes: RuntimeScenes;
  /** How objects come into the simulation and leave it; spawned copies. */
  private readonly entities: RuntimeEntities;
  /** The step's transforms (integration tests that follow a run step by step read them off the instance). */
  get curr(): ReadonlyMap<string, TransformState> {
    return this.sim.curr;
  }
  /** Which snapshot, revision and modules run, and on which clock (the diagnostics' head). */
  private readonly ident: { readonly snapshotId: string; readonly revision: number; readonly clockLabel: 'performance' | 'injected'; readonly modules: readonly string[] };
  /** Whether a step runs a whole game (physics, scripts and all) or transforms alone, and for how many steps a character drops through a platform. */
  private readonly stepping: { readonly m2: boolean; readonly dropThroughSteps: number };
  private readonly actions: ActionSource;
  /** Where the active camera's yaw comes from (the camera framework sets it; null: world axes). */
  private cameraYawSource: (() => number | undefined) | null = null;
  /** The player controllers (the first is what a call naming none means). */
  private readonly controllers: PlayerControllers;
  /** Who plays: everybody's input, and the character each drives (the host names who joins and leaves). */
  readonly players: RuntimePlayers;
  /** The scripts' saved values (ctx.save; kept across restarts). */
  private readonly saved = savedValues();
  /** The controls scripts reach the gameplay blocks through (signals, messages, the primitives, the climb volume, looks). */
  private readonly blockCtl = blockControls(() => this.blocks, () => this.sim.stepIndex);
  /** The module phases and the intents they commit. */
  private readonly phases: RuntimePhases;
  /** The step contexts' engine members and which behaviors tick. */
  private readonly script: ScriptContext;
  /** The physics bridge: colliders, player controllers, placements, queries and `ctx.lifecycle`. */
  private readonly chars: RuntimeCharacters;
  /** The frame update: steps owed, the settle pre-roll, pause and the debugger's hold. */
  private readonly frame: FrameDriver;
  /** The sampled input frame, what the host queues onto it, the pointer and the cursor. */
  private readonly input: RuntimeInput;
  /**
   * The run: a restart waiting for the next step boundary (ctx.lifecycle.restart, a restart UI event), its
   * start waiting for this boundary (the first run's, and a restart's after its module resets), the step
   * count when it began (0; a restart's boundary) and the last spawned copy's number then, and the restarts
   * applied in this play (a tool tells the restarted run from the one it asked to restart); the start's
   * injected script variables, applied again at every restart.
   */
  private readonly run = { restartDue: false, startDue: true, startStep: 0, spawnBase: 0, number: 0, variables: undefined as Readonly<Record<string, unknown>> | undefined, driverKind: 'manual' as 'raf' | 'manual', onFrame: undefined as (() => void) | undefined, app: new AppControl(false) };
  // ---- Animators ----
  private readonly animators: AnimatorSystem;
  // ---- The views (each owned by a camera brain) ----
  private readonly views: RuntimeViews;
  /** Sockets (entities riding on model nodes) and the script API over them. */
  private readonly sockets: SocketSystem;
  // ---- The project UI (view model, shown documents, UI events) ----
  private readonly ui: GameUi;
  /** The dialogue runner (inert without conversations) and dialogue inputs waiting for the next sampled step. */
  private readonly dialogue: DialogueRunner;
  private readonly engineStats = new EngineStatsHolder(() => this.sim.stepIndex);
  /** The rAF driver's loop, paced by the game's frame-rate cap, and `ctx.display` over it. */
  private readonly loop: FrameLoop;
  // ---- Game modes and the run lifecycle ----
  private readonly modes: ModeState;
  /** The event → cue table (empty: no event sounds). */
  private readonly eventCues: readonly import('./types').RuntimeEventCue[];
  // ---- The sequencer (inert without timelines) ----
  private readonly timelines: TimelineSystem;
  // ---- Gameplay building blocks ----
  private blocks: GameplayBlocks | null = null;
  /** The splines (what they make collides; `ctx.splines`). */
  private readonly splines: RuntimeSplines;
  /** Graph-material parameters scripts set per object (`ctx.materials`). */
  private readonly materials: RuntimeMaterials;
  /** `ctx.entity(ref).get/set` — the written fields, the switched-off objects and the end-of-step writes. */
  private readonly entityAccess: EntityAccess;
  /** Project saves (`ctx.saves`). */
  private readonly saves: RuntimeSaves;
  /** The environment preset blend (`ctx.environment`; inert until a script uses it). */
  private readonly environment: EnvironmentDirector;
  /** The audio intent log (handles, fades, music, duck; the host plays its commands), and what the world does to what is played. */
  readonly sound: RuntimeSound;
  /** Scripts' asset handles (`ctx.assets`) and the host's answers waiting for the next sampled step. */
  /** Scripts' network connections (`ctx.net`); the host's port holds the sockets, tools read its message ring. */
  readonly net: RuntimeNet;
  private readonly assetHandles = new RuntimeAssetHandles((message) => this.faults.log('thirdlight.runtime:assets', 'warn', message));
  /** Effect and decal requests for the renderer (presentation only, never part of the simulation). */
  private readonly presentation = new PresentationRequests({ stepIndex: () => this.sim.stepIndex, prefab: (id) => this.entities.prefabs.get(id), problem: (code, message) => this.faults.problem(code, message) });

  /** Kept objects (`keepLoaded`): they survive their scene's unload, reload and a save's scene changes. */
  private readonly kept = new KeptObjects();
  /** This machine's part in an online game (null: the host gave it none). */
  readonly online: RuntimeOnline | null = null;

  constructor(args: RuntimeArgs) {
    this.sim = new RuntimeSim({ hz: args.hz, settings: args.settings, physics3d: args.physics3d, entries: args.entries, order: args.order, entities: args.entities, prev: args.prev, curr: args.curr });
    this.faults = new RuntimeFaults(this.sim, () => {
      this.loop.cancel();
      this.frame.needsPreroll = false;
      this.sim.stateName = 'failed';
      this.frame.clock.alpha = 0;
    });
    // A step isolates the scripts' errors itself. One the engine throws round them (or while the game is paused) would
    // leave every later tick the same way, the game standing still with nothing said: it fails the run too, with its reason.
    const guarded = (boundary: () => boolean): boolean => {
      this.sim.currentPhase = undefined;
      this.sim.currentModuleId = undefined;
      try {
        return boundary();
      } catch (e) {
        this.faults.failStopFromError(e, this.sim.stepIndex);
        return false;
      }
    };
    const oneStep = (step: () => boolean): boolean => {
      P.begin(S.step);
      try {
        return guarded(step);
      } finally {
        P.end(S.step);
      }
    };
    this.frame = new FrameDriver(this.sim, {
      step: () => oneStep(() => (this.stepping.m2 ? this.stepOnceM2() : this.stepOnce())),
      prerollStep: () => oneStep(() => this.stepOnceM2(neutralFrame(this.sim.stepIndex))),
      pausedBoundary: () => guarded(() => {
        if (!this.scenes.applyOps(false)) return false;
        P.begin(S.voxels);
        this.entities.voxels.stream();
        P.end(S.voxels);
        return true;
      }),
      timeScale: () => (!this.modes.active ? null : this.online?.goesOn === true ? 1 : this.modes.timeScale()),
      goesOn: () => this.online?.goesOn === true,
      frameDone: () => this.run.onFrame?.(),
      latched: () => this.run.app.quitRequested,
    }, args.isM2, args.timing.settleSteps);
    this.ident = { snapshotId: args.snapshotId, revision: args.revision, clockLabel: args.clockLabel, modules: [...args.modules] };
    this.run.app = new AppControl(args.canQuit);
    this.net = new RuntimeNet(args.net, (message) => this.faults.log('thirdlight.runtime:net', 'warn', message), (code, message) => this.faults.problem(code, message), args.actions.recorded === true, this.sim.hz, {
      transform: (id) => this.sim.curr.get(id),
      surfaceHeight: (x, y, z) => this.entities.voxels.api.surfaceAt(x, y, z)?.height ?? null,
    });
    this.run.driverKind = args.driverKind;
    this.run.onFrame = args.onFrame;
    this.stepping = { m2: args.isM2, dropThroughSteps: args.timing.dropThroughSteps };
    this.actions = args.actions;
    // Injected variables are the scripts' saved values from step 0.
    // And again at every restart (a replay, a shell's new game), so every start begins with them.
    this.run.variables = args.variables;
    setStartVariables(this.saved.control, this.run.variables);
    const rt = this;
    const loopHost = { running: () => this.sim.stateName === 'running', clock: () => args.clock(), runFrame: (t: number, catchUp?: number) => this.frame.run(t, catchUp), visibility: (hidden: boolean) => this.input.queueHidden(hidden) };
    this.loop = new FrameLoop(projectFrameRateCap(args.settings), loopHost, hiddenStepHzOf(args.settings));
    this.chars = new RuntimeCharacters(this.sim, this.faults, {
      get blocks() { return rt.blocks; },
      get audio() { return rt.sound.mixer; },
      get splines() { return rt.splines; },
      get views() { return rt.views; },
      kept: this.kept,
      get scenes() { return rt.scenes; },
      get phases() { return rt.phases; },
      get entityAccess() { return rt.entityAccess; },
      get netObjects() { return rt.net.objects; },
      get input() { return rt.input; },
      queryTags: args.queryTags,
      requestRestart: () => rt.requestRestart(false),
      yawSource: () => rt.cameraYawSource,
      get players() { return rt.players; },
      get online() { return rt.online; },
      get voxels() { return rt.entities.voxels; },
    }, { controllerEntityIds: args.controllerEntityIds, allFurther: args.players !== null, initialEntities: args.initialEntities, ...(args.modelColliders !== undefined ? { modelColliders: args.modelColliders } : {}) });
    this.controllers = this.chars.controllers;
    this.players = new RuntimePlayers(args.players, args.roster, args.actions.recorded === true, playersHostOf({
      sim: this.sim,
      faults: this.faults,
      chars: this.chars,
      get scenes() { return rt.scenes; },
      get entities() { return rt.entities; },
      get entityAccess() { return rt.entityAccess; },
      get blocks() { return rt.blocks; },
      get input() { return rt.input; },
      get views() { return rt.views; },
      get ui() { return rt.ui; },
      get online() { return rt.online; },
    }));
    this.phases = new RuntimePhases(this.sim, {
      controllers: this.controllers,
      players: this.players,
      placement: this.chars.placement,
      director: this.chars.director,
      lifecycle: this.chars.lifecycle,
      physicsQueries: this.chars.queries.client,
      contextFields: (phase) => rt.online?.calls.around(rt.script.fields(phase)) ?? rt.script.fields(phase),
      away: () => rt.online?.away ?? null,
    });
    args.logSink.handler = (moduleId: string, level: BehaviorLogLevel, message: string, at?: { file: string; line: number; column: number }): void =>
      this.faults.log(moduleId, level, message, at);
    args.logSink.stopped = (moduleId, stop) => this.faults.scriptStopped(moduleId, stop);
    this.kept.add(args.initialEntities);
    this.scenes = new RuntimeScenes(this.sim, this.faults, {
      kept: this.kept,
      get colliders() { return rt.chars.colliders; },
      get splines() { return rt.splines; },
      get controllers() { return rt.controllers; },
      get placement() { return rt.chars.placement; },
      get environment() { return rt.environment; },
      sceneSoundsGone: (sceneId) => rt.sound.mixer.sceneGone(sceneId),
      spawned: () => rt.entities.spawned,
      attach: (frozen) => rt.entities.attach(frozen),
      detach: (ids, colliderIds, what, how) => rt.entities.detach(ids, colliderIds, what, how),
      playersArrive: (frozen, placeReturning) => rt.entities.playersArrive(frozen, placeReturning),
      notifyLoaded: (frozen) => rt.entities.notifyLoaded(frozen),
      worldsReady: (ids, once) => rt.entities.voxels.readyFor(ids, rt.engineStats.nearLight, once),
      worldsWaiting: (ids, once) => rt.entities.voxels.waitsFor(ids, rt.engineStats.nearLight, once),
      removeSpawned: (ids) => rt.entities.removeSpawnedIds(ids),
      copiesOf: (sceneId) => rt.entities.copiesOf(sceneId),
      arrived: (sceneId, document) => rt.online?.sceneArrived(sceneId, document),
      elsewhere: (request) => rt.online?.scenesElsewhere(request) === true,
    }, args.sceneRows, args.startBatches, args.sceneList ?? []);
    this.input = new RuntimeInput(this.sim, this.faults, args.actions, {
      get saves() { return rt.saves; },
      get assetHandles() { return rt.assetHandles; },
      get net() { return rt.net; },
      get ui() { return rt.ui; },
      get dialogue() { return rt.dialogue; },
      get modes() { return rt.modes; },
      scenes: this.scenes,
      get blocks() { return rt.blocks; },
      players: this.players,
      get online() { return rt.online; },
      requestRestart: () => rt.requestRestart(true),
    });
    this.entities = new RuntimeEntities(this.sim, this.faults, {
      kept: this.kept,
      get colliders() { return rt.chars.colliders; },
      get bodies() { return rt.chars.bodies; },
      get people() { return rt.chars.people; },
      get walkers() { return rt.chars.walkers; },
      get senses() { return rt.chars.senses; },
      get planes() { return rt.chars.planes; },
      get splines() { return rt.splines; },
      get controllers() { return rt.controllers; },
      get placement() { return rt.chars.placement; },
      get materials() { return rt.materials; },
      get animators() { return rt.animators; },
      get blocks() { return rt.blocks; },
      get netObjects() { return rt.net.objects; },
      get views() { return rt.views; },
      get sockets() { return rt.sockets; },
      get entityAccess() { return rt.entityAccess; },
      get audio() { return rt.sound.mixer; },
      liveTags: args.liveTags,
      players: this.players,
      get online() { return rt.online; },
      intentAxes: () => rt.phases.intents.axes,
      sceneOf: (id) => rt.scenes.sceneOf(id),
      documentOf: (id) => rt.scenes.entityDocument(id),
      sceneSetChanged: () => rt.scenes.changed(),
    }, args.prefabs, runtimeVoxels(args, {
      get views() { return rt.views; },
      get sim() { return rt.sim; },
      get controllers() { return rt.controllers; },
      players: this.players,
      get online() { return rt.online; },
      get chars() { return rt.chars; },
      get entityAccess() { return rt.entityAccess; },
      get faults() { return rt.faults; },
      get environment() { return rt.environment; },
    }));
    // The start scenes' splines; what they make collides.
    this.splines = new RuntimeSplines(args.physics3d !== undefined, args.modelColliders);
    this.splines.add(args.initialEntities);
    this.splines.flush(args.physics3d);
    // The start scenes' voxel worlds.
    this.entities.voxels.add(args.initialEntities);
    // The start scenes' networked objects.
    this.net.objects.add(args.initialEntities);
    // The start set's graph materials (the values scripts set per object).
    this.materials = new RuntimeMaterials(args.materialCatalog);
    this.presentation.setEffectParameters(args.effectParameters);
    // `ctx.entity`: what the generic component access reads and writes in this runtime.
    this.entityAccess = new EntityAccess(entityAccessHostOf({
      sim: this.sim,
      faults: this.faults,
      kept: this.kept,
      chars: this.chars,
      players: this.players,
      phases: this.phases,
      scenes: this.scenes,
      entities: this.entities,
      materials: this.materials,
      get blocks() { return rt.blocks; },
      get script() { return rt.script; },
      get entityAccess() { return rt.entityAccess; },
    }, args));
    this.materials.addEntities(args.initialEntities);
    // The environment preset blend (before the saves, whose sections read it).
    // The first start scene is the active one (its look is the base look).
    this.environment = new EnvironmentDirector(this.sim.hz, args.environmentPresets, (message) => this.faults.log('thirdlight.runtime:environment', 'warn', message), args.sceneRows !== null ? (args.startBatches[0]?.sceneId ?? null) : null);
    // Project saves (the document, slots, settings; inert without a save schema).
    this.saves = new RuntimeSaves(args.saveSchema, this.sim.hz, this.buildSaveSections(), args.projectSettings, (message) => this.faults.log('thirdlight.runtime:saves', 'warn', message), (code, message) => this.faults.problem(code, message));
    this.animators = new AnimatorSystem(args.animatorControllers, {
      hz: this.sim.hz,
      seed: randomSeedOf(this.sim.settings),
      characterIds: () => this.controllers.ids,
      stanceOf: (id) => this.controllers.stance(id),
      parkourOf: (id) => this.controllers.parkour(id),
      transformOf: (id) => this.sim.curr.get(id),
      grounded: (id) => this.controllers.grounded(id),
      rideOf: (id) => this.controllers.ride(id),
      facing: (id) => this.blocks?.facers.facingOf(id) ?? null,
      going: this.chars.going,
      inactive: () => this.entityAccess.inactive(),
      led: () => this.online?.away,
      netFeeds: () => this.net.objects.feeds(),
      bodyFeeds: () => this.chars.people.feeds(),
      nearby: this.chars.nearby.withRange(animationRangeOf(this.sim.settings)),
      sizeOf: modelSizes(this.sim, args.modelBounds),
      stepIndex: () => this.sim.stepIndex,
      // The look-at reads the models' rigs and world matrices the sockets keep.
      rigOf: (id) => this.sockets.rigOf(id),
      worldMatrix: (id, out) => this.sockets.worldMatrix(id, out),
      warn: (message) => this.faults.log('thirdlight.runtime:animator', 'warn', message),
    }, args.spriteSheets);
    this.animators.add(args.initialEntities);
    // The audio intent log (clip lengths from the snapshot's recorded durations).
    this.sound = new RuntimeSound(new AudioMixer(this.sim.hz, args.audioDurations, () => this.sim.stepIndex), args.settings, { sim: this.sim, players: this.players, drawn: this, voxels: () => this.entities.voxels.api, colliderOf: (id) => this.chars.colliders.colliderOf(id), soundColliderOf: (id) => this.chars.colliders.soundColliderOf(id) });
    // The views and the start set's shots.
    this.views = new RuntimeViews(this.sim.hz, args.viewLens, {
      worldOf: (id, position, rotation) => this.sim.worldTransformOf(id, position, rotation),
      // The camera looks through what nothing draws (a voxel world's barrier) and, pulling in, past what comes and goes before it; everything else still meets it.
      ...cameraPhysics(() => this.sim.physics3d, { undrawn: isUndrawnBody, past: (id) => this.chars.colliders.lookedPast(id) }),
      // A first person camera looks through a character's eyes: how tall it is now, and where it was put and turned.
      capsuleOf: (id) => this.controllers.capsuleNow(id),
      moved: (id) => this.chars.placement.of(id)?.moved ?? null,
      ridersOf: (id) => this.sockets.ridersOf(id),
      placeInWorld: (id, world) => this.sockets.placeInWorld(id, world),
      worldMatrix: (id, out) => this.sockets.worldMatrix(id, out),
      heldPlaces: () => this.entityAccess.heldPlaces(), look: () => this.saves.look(),
      warn: (message) => this.faults.log('thirdlight.runtime:camera', 'warn', message),
    }, seeThroughSettingsOfProject(args.settings), this.players.sight);
    this.views.add(args.initialEntities);
    // The project UI (inert until a script or a frame uses it).
    this.ui = new GameUi(args.uiDocuments, args.players === null ? null : this.players);
    // Conversations (the view model under `dialogue.`, voice through the audio intent log).
    const ui = this.ui;
    const durations = args.audioDurations;
    this.dialogue = new DialogueRunner(
      args.dialogue ?? null,
      { set: (p, v) => ui.set(p, v), clear: (p) => ui.clear(p), show: (d) => ui.show(d), hide: (d) => ui.hide(d), isShown: (d) => ui.isShown(d), focus: (d, w) => ui.command('focus', d, w, undefined) },
      this.sound.mixer,
      this.sim.hz,
      (id) => {
        const ms = durations[id];
        return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms / 1000 : null;
      },
      () => rt.players.here()[0] ?? 1,
    );
    // The game modes (inert without modes) — the first run begins in the start mode.
    this.modes = new ModeState(args.modes, this.sim.hz, {
      showUi: (doc) => void this.ui.show(doc),
      hideUi: (doc) => void this.ui.hide(doc),
      isShown: (doc) => this.ui.isShown(doc),
      setCamera: (id, blend) => this.views.every((b) => b.setOverride(id, blend)),
      warn: (message) => this.faults.log('thirdlight.runtime:modes', 'warn', message),
    });
    this.modes.setStartMode(args.startMode);
    this.modes.beginRun(1);
    this.frame.clock.scale = this.modes.active ? this.modes.timeScale() : 1;
    this.entities.noteBehaviorGroups(args.initialEntities);
    this.eventCues = args.eventCues ?? [];
    // Movers, triggers, switches, one-way colliders and the generic primitives
    // (the characters are the player controllers' objects).
    this.blocks = new GameplayBlocks(
      {
        hz: this.sim.hz,
        curr: this.sim.curr,
        characters: args.initialEntities.filter((e) => this.controllers.has(e.id)).map((e) => blocksCharacterOf(e)),
        meantCharacter: () => rt.controllers.meant,
        // Gravity bodies fall under the project's gravity, capped at its fall speed.
        gravityY: this.sim.settings.gravity_y,
        maxFallSpeed: this.sim.settings.max_fall_speed,
        groundEntityId: (id) => rt.controllers.groundEntityId(id),
        heldEntityId: (id) => rt.controllers.heldEntityId(id),
        looseMotion: (id, at) => rt.chars.bodies.motionAt(id, at, 1 / rt.sim.hz),
        voxels: voxelClimbOf(this.entities.voxels),
        characterPlane: (id) => rt.controllers.planeOf(id),
        // The physics world (movers posed on it, walkers' probes).
        ...(args.physics3d !== undefined ? { physics3d: args.physics3d, scriptColliders3D: () => rt.chars.colliders.poses() } : {}),
        // A trigger's scene transition.
        sceneTransition: (triggerId, t) => rt.scenes.beginTransition(triggerId, t),
        suspended: (id) => rt.chars.suspension.has(id),
        pushed: this.chars.people,
        walkers: this.chars.walkers,
        get online() { return rt.online; },
        effect: (r) => void rt.presentation.pushEffect({ op: r.op, effectId: r.effectId, entityId: r.entityId, position: r.position, params: null, source: r.source }),
      },
      args.initialEntities,
    );
    // Sockets — the start set's authored ones attach now and sit on their nodes from the first frame.
    this.sockets = new SocketSystem(args.rigs, {
      get curr() {
        return rt.sim.curr;
      },
      drawn: (id: string) => rt.chars.people.leaning(rt.sim.curr, false).get(id),
      parentOf: (id: string) => rt.sim.entities.get(id)?.parentId ?? (rt.sim.entities.has(id) ? null : undefined),
      componentsOf: (id: string) => rt.sim.entities.get(id)?.componentKinds ?? (rt.sim.entities.has(id) ? [] : undefined),
      poseOf: (id: string) => rt.animators.poseOf(id),
      poseAge: (pose) => rt.animators.poseAge(pose),
      warn: (message: string) => rt.faults.log('thirdlight.runtime:sockets', 'warn', message),
    });
    this.sockets.add(args.initialEntities);
    this.settleSockets();
    // The timelines (inert while the project has none).
    this.timelines = new TimelineSystem(args.timelines ?? [], this.sim.hz, timelineHostOf({
      sim: this.sim,
      faults: this.faults,
      chars: this.chars,
      views: this.views,
      animators: this.animators,
      audio: this.sound.mixer,
      presentation: this.presentation,
      blocks: () => this.blocks,
      signals: this.blockCtl.signals,
      materials: this.materials,
      entityAccess: this.entityAccess,
      modes: this.modes,
      environment: this.environment,
      dialogue: this.dialogue,
      online: () => rt.online,
    }));
    // The event → cue table listens to the blocks' signals and events.
    if (this.eventCues.length > 0) this.blocks?.enableCueLog();
    const alone = onlineApi(null);
    this.script = new ScriptContext({
      scenes: this.scenes.rows !== null ? this.scenes.control : null,
      animators: this.animators,
      blockControls: this.blockCtl,
      game: createGameControl({ blocks: () => this.blocks, has: (id) => this.sim.curr.has(id), warn: (message) => this.faults.log('thirdlight.runtime:counters', 'warn', message) }),
      director: this.chars.director,
      capsules: this.controllers.capsules,
      body: this.chars.bodyControl,
      audioControl: createScriptAudio(this.sound.mixer, (id) => this.scenes.sceneOf(id)),
      presentation: this.presentation,
      save: this.saved.control,
      spawnControl: this.entities.spawnControl,
      spawnerOwned: this.entities.spawnerOwned,
      views: this.views,
      players: this.players,
      online: () => rt.online?.api ?? alone,
      sockets: socketControlOf(this.sockets),
      cursor: this.input.cursorControl,
      inputStatus: this.input.status,
      debugCommands: this.input.debugCommands,
      splines: this.splines,
      materials: this.materials,
      entityAccess: this.entityAccess,
      idleWith: (off) => rt.online?.idleWith(off) ?? off,
      shell: createShellControl({ listedIndex: () => rt.scenes.listedIndex(), count: () => rt.scenes.list.length, goTo: (i) => rt.scenes.requestListed(i), problem: (code, message) => rt.faults.problem(code, message) }),
      saves: this.saves,
      assetHandles: this.assetHandles,
      net: this.net,
      ui: this.ui,
      engineStats: this.engineStats,
      loop: this.loop,
      dialogue: this.dialogue,
      modes: this.modes,
      lifecycle: this.chars.lifecycle,
      timeline: timelineControlOf(this.timelines),
      environment: this.environment,
      blocks: this.blocks,
      behaviorGroupOf: this.entities.behaviorGroupOf,
      stepIndex: () => this.sim.stepIndex,
      cameraYaw: this.sim.physics3d !== undefined ? () => this.chars.cameraYaw3D() : null,
      viewFacing: (id) => this.views.facing(id),
      voxels: this.entities.voxels,
      nav: this.chars.nav,
      walkers: this.chars.walkers,
      senses: this.chars.senses,
      system: args.system,
      app: this.run.app.api,
    });
    // Who waits for their player is not there from the first picture on.
    this.players.begin(args.initialEntities);
    if (args.online !== undefined) {
      const { sim, faults, kept, chars, scenes, entities, players, environment, sockets, views, script, entityAccess, materials, animators, dialogue, ui, saved: { store: saveStore } } = this;
      const awayChanged = (): void => {
        script.ticks.invalidate();
        chars.colliders.markDirty();
      };
      this.online = new RuntimeOnline(args.online, args.actions.recorded === true, { sim, faults, kept, chars, scenes, entities, players, environment, sockets, views, entityAccess, materials, animators, dialogue, ui, saveStore, pads: this.input.pads, blocks: () => rt.blocks, fields: () => script.fields('intent'), startObjects: args.initialEntities, startRoster: args.roster, runNumber: () => rt.run.number, restart: () => void (rt.run.restartDue = true), awayChanged });
    }
  }

  // ---- Sockets ---------------------------------------------------------

  /**
   * Pose the attached entities now and make `prev` (and the committed copy)
   * agree, so the next frame draws them on their nodes without a streak from
   * where they were (the start of a game or a run).
   */
  private settleSockets(): void {
    if (!this.sockets.active) return;
    this.sockets.resolve(this.sim.committed);
    for (const a of this.sockets.list()) {
      const c = this.sim.curr.get(a.entityId);
      const p = this.sim.prev.get(a.entityId);
      if (c === undefined || p === undefined || p === c) continue;
      for (let k = 0; k < 3; k += 1) p.position[k] = c.position[k]!;
      for (let k = 0; k < 4; k += 1) p.rotation[k] = c.rotation[k]!;
      for (let k = 0; k < 3; k += 1) p.scale[k] = c.scale[k]!;
    }
  }

  socketAttachments(): readonly { readonly entityId: string; readonly target: string; readonly node: string }[] {
    return this.sockets.list();
  }

  /**
   * The effect requests since the last call (scripts'
   * `ctx.effects`, effect components' signals, gameplay hooks), in the order
   * they were made; the adapter plays them. Taking them changes nothing the
   * simulation computes.
   */
  takeEffectRequests(): EffectRequest[] {
    return this.presentation.takeEffects();
  }

  /** The surfaces of the water that moved since the last call; presentation only. */
  takeWaterSurfaces(): Float32Array<ArrayBuffer>[] {
    return this.entities.voxels.hosts().flatMap((h) => h.takeWaterSurfaces());
  }

  /** The decal requests since the last call (scripts' `ctx.decals`, a restart's clear); presentation only, like the effects'. */
  takeDecalRequests(): DecalRequest[] {
    return this.presentation.takeDecals();
  }

  /** Splines' made data decoded on the page (by digest): their colliders are built now (between steps). */
  addSplineData(items: readonly import('./splines').SplineSimData[]): void {
    if (items.length > 0) this.splines.addMade(items);
    this.splines.flush(this.sim.physics3d);
  }

  /**
   * The material parameters scripts changed since the last call
   * (the latest value of each, a cleared one, a data parameter's grid) — the
   * renderer applies them per object. Taking them changes nothing the simulation computes.
   */
  takeMaterialChanges(): MaterialRenderChange[] {
    return this.materials.takeRenderChanges();
  }

  /** The values scripts set, as digest text (null while none is set). */
  materialState(): string | null {
    return this.materials.digestText();
  }

  /**
   * The environment preset weights interpolated like the
   * transforms (the renderer blends the look from them), or null until a
   * script changed the environment. Reading changes nothing the simulation computes.
   */
  readEnvironmentBlend(): EnvironmentBlendView | null {
    if (this.sim.stateName === 'disposed') return null;
    return this.environment.view(this.sim.stateName === 'failed' ? 1 : this.frame.clock.alpha);
  }

  /** The committed environment blend as digest text (null until a script changed it). */
  environmentState(): string | null {
    return this.environment.digestText();
  }

  /** The player's save from the game shell, made now (between steps) and handed to the host with the next requests. */
  requestSave(slot: number, meta?: import('./project-saves').SaveMeta): { ok: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    if (this.saves.schema === null) return { ok: false, error: fail('game_command_invalid', 'this game has no project save schema', { reason: 'saves' }) };
    const problem = this.saves.saveNow(slot, meta ?? {});
    return problem === null ? { ok: true } : { ok: false, error: fail('game_command_invalid', problem, { reason: 'saves' }) };
  }

  /** Every object's health now (the HUD's bindings). */
  healthsView(): import('./primitives').HealthsView {
    return this.blocks?.primitives.healthsView() ?? NO_HEALTHS;
  }

  /** The save/load/delete/settings requests since the last call; the host (the storage owner) carries them out. */
  takeSaveRequests(): SaveRequest[] {
    return this.saves.takeRequests();
  }

  /** What scripts asked of the page since the last call: to quit (no later step runs), to compile the game's shaders. */
  takeAppRequest(): AppRequest | null {
    return this.run.app.takeRequest();
  }

  /** The project saves state as digest text (null without a save schema or before any save activity). */
  savesState(): string | null {
    return this.saves.digestText();
  }

  /** The scripts' asset loads and releases since the last call; the host (the resource owner) carries them out. */
  takeAssetRequests(): AssetHandleRequest[] {
    return this.assetHandles.takeRequests();
  }

  /** The scripts' asset handles as digest text (null before any was used). */
  assetHandlesState(): string | null {
    return this.assetHandles.digestText();
  }

  /** The project settings document now (empty without a save schema). */
  projectSettings(): Readonly<Record<string, boolean | number | string>> {
    return this.saves.settingsNow();
  }

  /** The run starts over at the next step's boundary (`asked`: the player asked for it, not a script), unless it is an online game's server that says when. */
  private requestRestart(asked: boolean): void {
    if (this.online?.restartElsewhere(asked) !== true) this.run.restartDue = true;
  }

  /** The engine state a save document's sections capture and restore (read when a save is made: the parts exist by then). */
  private buildSaveSections(): SaveSectionsPort {
    const rt = this;
    return saveSectionsPort({
      get materials() { return rt.materials; },
      get saveStore() { return rt.saved.store; },
      get dialogue() { return rt.dialogue; },
      get environment() { return rt.environment; },
      sceneLoaded: (sceneId) => rt.scenes.isLoaded(sceneId),
      get entityAccess() { return rt.entityAccess; },
      get animators() { return rt.animators; },
      get bodies() { return rt.chars.bodies; },
      get people() { return rt.chars.people; },
      get walkers() { return rt.chars.walkers; },
      get senses() { return rt.chars.senses; },
      blocks: () => rt.blocks,
      spawnedCopies: () => rt.entities.spawnRequests.savedCopies(),
      spawnedCopiesProblem: (value) => rt.entities.spawnRequests.savedCopiesProblem(value),
      restoreSpawnedCopies: (copies) => rt.entities.spawnRequests.restore(copies),
      // Where the play stands: the loaded scenes, the active spawn, the scene list entry and the characters with their velocity (m/s).
      captureWorld: () => {
        const at = rt.scenes.capture();
        return { scenes: at.scenes, activeSpawn: rt.chars.activeSpawn, listedScene: at.listedScene, ...rt.chars.placement.capture() };
      },
      worldProblem: (world) => rt.scenes.worldProblem(world),
      // The saved scenes and spawn; the character is placed once the scenes are in and gets its saved velocity back.
      applyWorld: (world) => {
        rt.scenes.restore(world);
        rt.chars.activeSpawn = world.activeSpawn;
        rt.chars.placement.restoreFrom(world);
        rt.chars.director.saveLoaded();
      },
    });
  }



  /**
   * The sounds scripts played since the last call; the host plays
   * them. The audio intent log's commands (plays with handles,
   * stops, fades, music, duck, bus mix, reset), in the order they were made.
   * Taking them changes nothing the simulation computes.
   */
  takeAudioRequests(): AudioCommand[] {
    return this.sound.take();
  }

  /** The audio intent log's deterministic state (null while scripts never used audio). */
  audioState(): Record<string, unknown> | null {
    return this.sound.mixer.state();
  }

  /** Pause or resume the simulation (frames still render and reach onFrame). */
  setPaused(paused: boolean): void {
    this.frame.paused = paused === true;
  }

  get isPaused(): boolean {
    return this.frame.paused;
  }

  /** The last frame's interpolation alpha (what `getInterpolatedState().state.alpha` reports), without building the state. */
  get interpolationAlpha(): number {
    return this.sim.stateName === 'failed' ? 0 : this.frame.clock.alpha;
  }

  /**
   * Play debugging: hold the simulation at the next step
   * boundary (true) or let it run on (false). Frames still render and reach
   * onFrame; the clock resumes from where it was released (no catch-up).
   * Holding changes nothing the simulation computes: the same steps run
   * with the same inputs, only later.
   */
  setDebugHold(hold: boolean): void {
    this.frame.setDebugHold(hold);
  }

  /** Held at a step boundary by the debugger. */
  get debugHeld(): boolean {
    return this.frame.debugHold;
  }

  /** While held, run exactly one more step on the next frame (then stay held). */
  debugStep(): void {
    this.frame.debugStep();
  }

  /**
   * A check after every executed step (settle steps excluded):
   * returning true holds the simulation right there — the rest of that
   * frame's steps do not run (a breakpoint pauses at a step boundary, the
   * same one whatever the frame rate). null removes it.
   */
  setStepWatcher(watcher: ((stepIndex: number) => boolean) | null): void {
    this.frame.stepWatcher = watcher;
  }

  /** An observer told after every executed step (settle steps excluded) with the step count; null removes it. */
  setStepObserver(observer: ((stepIndex: number) => void) | null): void {
    this.frame.stepObserver = observer;
  }

  /**
   * Where this run began — the step count (0, or the boundary
   * of the last restart) and the number of the last spawned copy then (a
   * run's copies are numbered after it: ids are never reused in a play).
   */
  runStart(): { readonly step: number; readonly spawnBase: number; readonly run: number } {
    return { step: this.run.startStep, spawnBase: this.run.spawnBase, run: this.run.number };
  }

  /**
   * Entities hidden (collected collectibles, ctx.game.setVisible; the renderer hides them).
   * With the objects scripts switched off (and their children) and those held in a view that is not on screen, which
   * are not drawn either; `view`: in that view's picture, where what is held in another one is not to be seen.
   */
  hiddenEntities(view?: string): ReadonlySet<string> {
    const off = this.entityAccess.inactive();
    return this.views.hiddenWith(this.blocks?.hiddenWith(off) ?? off, view);
  }

  /** The objects scripts switched off, with their children (not drawn, no collision, no triggers, no ticking; audio sources silent). */
  inactiveEntities(): ReadonlySet<string> {
    return this.entityAccess.inactive();
  }

  /** The material swaps made (`ctx.entity(id).set('materials', …)`, timeline keys), by object; the renderer puts them on once loaded. */
  materialSwaps(): ReadonlyMap<string, Readonly<Record<string, string>>> {
    return this.entityAccess.materialSwaps();
  }

  /** The light values scripts wrote (`ctx.entity(id).set('light', …)`), by object; the renderer applies them. */
  lightOverrides(): ReadonlyMap<string, LightOverride> {
    return this.entityAccess.lightOverrides();
  }

  /** The fog volume, interactor and sprite values scripts wrote (`ctx.entity(id).set('fogVolume' | 'interactor' | 'sprite', …)`), by object, and what each sprite shows; only the renderer reads them. */
  writtenVisuals(): WrittenVisuals {
    return { ...this.entityAccess.visuals, pictures: this.animators.sprites.pictures };
  }

  /** The fields scripts wrote, as digest text (null while none: every other digest is unchanged). */
  entityFieldsState(): string | null {
    return this.entityAccess.digestText();
  }



  /** The voxel worlds' rooms, portals and newest path answers, rooms nearest the first player first (a game observation). */
  voxelObservation(): readonly VoxelWorldObservation[] {
    const first = this.controllers.first !== undefined ? this.sim.entities.get(this.controllers.first) : undefined;
    return this.entities.voxels.observe(first === undefined ? null : first.transform.position);
  }

  /** The run's named counters and the character's health. */
  gameCounters(): { counters: Record<string, number>; health: { current: number; max: number } | null } {
    return { counters: this.blocks?.counters.view() ?? {}, health: this.blocks?.healthView() ?? null };
  }

  /** Every loaded animator's pose (the renderer plays these). */
  animatorPoses(): ReadonlyMap<string, AnimatorPose> {
    return this.animators.poses();
  }

  start(): { ok: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') {
      return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    }
    if (this.sim.stateName === 'failed') {
      return { ok: false, error: fail('runtime_failed', 'runtime is failed (dispose and instantiate fresh; a failed instance cannot resume)') };
    }
    if (this.sim.stateName === 'running') {
      return { ok: false, error: fail('runtime_already_started', 'runtime is already running') };
    }
    // Settle pre-roll (M2 module sets): initialization on the first frame
    // after start, cancellable by stop()/dispose() before that frame.
    this.frame.started();
    this.sim.stateName = 'running';
    // Exactly one driver at any time (normative): one rAF loop, installed here, cancelled on stop/dispose.
    if (this.run.driverKind === 'raf') this.loop.start();
    // Manual driver: no auto-loop; the host calls tick(), and the first
    // tick installs the anchor.
    return { ok: true };
  }

  stop(): { ok: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    if (this.sim.stateName === 'failed') {
      // stop() from `failed` returns { ok: true } (no driver).
      return { ok: true };
    }
    if (this.sim.stateName !== 'running') {
      return { ok: false, error: fail('runtime_not_running', 'runtime is not running (stop requires running)') };
    }
    // Cancel the driver (the owned listener is removed); the mutable
    // state is RETAINED — a restart continues (simTime/stepIndex keep
    // counting; M1 defines no reset).
    this.loop.cancel();
    // A stop before the pre-roll frame cancels the pending initialization.
    this.frame.needsPreroll = false;
    this.sim.stateName = 'stopped';
    return { ok: true };
  }

  tick(nowSeconds: number, catchUpSeconds?: number): { ok: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    if (this.run.driverKind === 'raf') {
      return {
        ok: false,
        error: fail('tick_not_allowed', 'tick() is manual-driver only (a second loop source would double-step the simulation)'),
      };
    }
    if (this.sim.stateName === 'failed') {
      return { ok: false, error: fail('runtime_failed', 'runtime is failed (a failed instance is never ticked again)') };
    }
    if (this.sim.stateName !== 'running') {
      return { ok: false, error: fail('runtime_not_running', 'runtime is not running (tick requires running)') };
    }
    if (typeof nowSeconds !== 'number' || !Number.isFinite(nowSeconds)) {
      return { ok: false, error: fail('config_invalid', 'tick requires a finite number of seconds') };
    }
    if (catchUpSeconds !== undefined && (typeof catchUpSeconds !== 'number' || !Number.isFinite(catchUpSeconds) || catchUpSeconds <= 0)) {
      return { ok: false, error: fail('config_invalid', 'tick\'s catch-up bound must be a positive number of seconds') };
    }
    // A tick is one frame of the host: the steps it runs share the frame's budgets (the worlds' path finding).
    this.entities.voxels.beginFrame();
    this.frame.run(nowSeconds, catchUpSeconds === undefined ? undefined : Math.min(catchUpSeconds, hiddenCatchUpSeconds(HIDDEN_STEP_HZ_MIN)));
    return { ok: true };
  }

  getDiagnostics(): { ok: true; diagnostics: RuntimeDiagnostics } | { ok: false; error: RuntimeError } {
    // Works in every state, including disposed.
    const sim = this.sim;
    const base: RuntimeDiagnostics = {
      state: sim.stateName,
      snapshotId: this.ident.snapshotId,
      revision: this.ident.revision,
      simTime: sim.simTime,
      stepIndex: sim.stepIndex,
      fixedStepHz: sim.hz,
      droppedSteps: this.frame.clock.droppedSteps,
      frameCount: this.frame.clock.frameCount,
      entityCount: sim.entityCount,
      modules: [...this.ident.modules],
      clock: this.ident.clockLabel,
      clockWarningCount: this.frame.clock.clockWarningCount,
      ...this.faults.base(),
    };
    if (!this.stepping.m2) return { ok: true, diagnostics: base };
    const m2: RuntimeDiagnostics = {
      ...base,
      ...this.faults.phasedFields(this.actions, this.controllers.first, { inputSamples: this.input.samples, droppedInputSteps: this.frame.clock.droppedInputSteps, settleSteps: this.frame.settleSteps, physicsSteps: this.chars.physicsSteps, intentCommitCount: this.phases.commitCount }),
    };
    // Generic component writes (only once a script used them: every other diagnostics frame keeps its shape).
    const ea = this.entityAccess;
    if (ea.applied + ea.refused + ea.conflicts > 0) m2.entityWrites = { applied: ea.applied, refused: ea.refused, conflicts: ea.conflicts, inactive: ea.inactive().size };
    // Script messages refused at the per-step limit (only once one was: the warning).
    const queue = this.blocks?.messageQueueView() ?? null;
    if (queue !== null) m2.messageQueue = queue;
    const splines = this.splines.diagnostics();
    if (splines !== null) m2.splines = splines;
    const voxelWorlds = this.entities.voxels.stats();
    if (voxelWorlds.length > 0) m2.voxelWorlds = voxelWorlds;
    const net = this.net.stats();
    if (net.length > 0) m2.net = net;
    const netObjects = this.net.objects.summary();
    if (netObjects.count + netObjects.spawnQueued + netObjects.pooled > 0) m2.netObjects = netObjects;
    return { ok: true, diagnostics: Object.assign(m2, this.faults.failure()) };
  }

  diagnosticsHead(): RuntimeDiagnosticsHead {
    const sim = this.sim;
    return { state: sim.stateName, stepIndex: sim.stepIndex, simTime: sim.simTime, frameCount: this.frame.clock.frameCount, errorCount: this.faults.errorCount, clockAhead: this.online?.clockAhead };
  }

  /** The two steps a draw reads now (a failed runtime draws its last committed step). */
  private drawnSteps(): DrawnSteps {
    const { order, prev, curr, last, stateName } = this.sim;
    const { people } = this.chars;
    return {
      order,
      prev: last === curr ? people.leaning(prev, true) : last,
      curr: last === curr ? people.leaning(curr, false) : last,
      alpha: stateName === 'failed' ? 0 : this.frame.clock.alpha,
    };
  }

  getInterpolatedState(): { ok: true; state: InterpolatedState } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    const s = this.drawnSteps();
    return { ok: true, state: { stepIndex: this.sim.stepIndex, simTime: this.sim.simTime, alpha: s.alpha, transforms: this.stepReads.transforms(s) } };
  }

  /**
   * The interpolated transform of every entity (draw order), the
   * values `getInterpolatedState` would return, handed to `visit` in three
   * arrays the runtime reuses (copy them; they change at the next entity) —
   * no objects per frame. False when the runtime is disposed.
   */
  forEachInterpolated(visit: InterpolatedVisitor): boolean {
    if (this.sim.stateName === 'disposed') return false;
    this.stepReads.forEach(this.drawnSteps(), visit);
    return true;
  }

  /** Every entity's committed transform (the last step's state; no interpolation). */
  forEachCommitted(visit: InterpolatedVisitor): boolean {
    if (this.sim.stateName === 'disposed') return false;
    const curr = this.sim.last;
    // alpha 0 reads the committed transform as it is.
    this.stepReads.forEach({ order: this.sim.order, prev: curr, curr, alpha: 0 }, visit);
    return true;
  }

  /**
   * Every entity's last two finished steps (draw order): the transform
   * before the last step and after it, the pair `forEachInterpolated` blends
   * by the frame's alpha. A presenter that draws later than the frame that
   * stepped (the page, a frame behind the simulation worker) blends them by
   * its own clock.
   */
  forEachStepPair(visit: StepPairVisitor): boolean {
    if (this.sim.stateName === 'disposed') return false;
    this.stepReads.forEachPair(this.drawnSteps(), visit);
    return true;
  }

  /**
   * Sim seconds the drawn state advances per wall second from the last
   * frame on (the game mode's time scale; 0 while paused, held, stopped or
   * failed): with `interpolationAlpha`, where a later draw falls between the
   * last two steps.
   */
  get interpolationRate(): number {
    return this.frame.interpolationRate();
  }

  /** The simulation's clock at the moment the last frame draws (what the page draws the fluids' waves at, and plays the clips of characters far away by). */
  get drawnSeconds(): number {
    return drawnSecondsAt(this.sim.stepIndex, this.interpolationAlpha, 1 / this.sim.hz) + (this.online?.clockAhead ?? 0);
  }

  /**
   * One entity's interpolated transform into the caller's arrays
   * (no allocation). False when the runtime is disposed or has no such entity.
   */
  readInterpolated(id: string, position: number[], rotation: number[], scale: number[]): boolean {
    if (this.sim.stateName === 'disposed') return false;
    return this.stepReads.read(this.drawnSteps(), id, position, rotation, scale);
  }

  private readonly stepReads = new StepReads();

  // ---- The resolved view (views.ts) ------------------------

  /**
   * A view's pose as its camera brain resolved it, interpolated like the
   * transforms (`position`, `rotation` written; its lens returned; the base
   * pose before the brain's first step), or null for an unknown view.
   */
  readCameraView(position: number[], rotation: number[], view?: string): DrawnLens | null {
    if (this.sim.stateName === 'disposed') return null;
    return this.views.readInterpolated(this.sim.stateName === 'failed' ? 1 : cameraBlendOf(this.frame.clock.alpha), position, rotation, view);
  }

  /** `readCameraView` at a given alpha between the last two steps (0 the step before, 1 the last; a failed runtime reads its last step). */
  readCameraViewAt(alpha: number, position: number[], rotation: number[], view?: string): DrawnLens | null {
    if (this.sim.stateName === 'disposed') return null;
    return this.views.readInterpolated(this.sim.stateName === 'failed' ? 1 : alpha, position, rotation, view);
  }

  /** A view's committed state (the live camera, a blend in progress, the pose and lens), or null before its first step. */
  cameraView(view?: string): CameraViewInfo | null {
    if (this.sim.stateName === 'disposed') return null;
    return this.views.view(view);
  }

  /** The viewport a view is drawn in (the renderer reports it): screen↔world projection (`ctx.camera`) uses its aspect (16:9 until reported). */
  setCameraViewport(width: number, height: number, view?: string): boolean {
    if (this.sim.stateName === 'disposed') return false;
    return this.views.setViewport(width, height, view);
  }

  getCamera(): { ok: true; camera: CameraInfo } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') {
      return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    }
    // Stable for the session: the main view's key and the project's lens; aspect is a viewport property.
    return { ok: true, camera: this.views.info() };
  }

  // ---- Scene set ---------------------------------------------------------

  sceneSet(): SceneSetView {
    return this.scenes.view();
  }

  takeSceneRequests(): SceneLoadRequest[] {
    return this.scenes.takeRequests();
  }

  provideScene(
    sceneId: string,
    result: { ok: true; entities: readonly EntityV3[] } | { ok: false; message: string },
  ): { ok: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    this.scenes.provide(sceneId, result);
    return { ok: true };
  }

  requestScene(op: 'load' | 'unload', sceneId: string, options?: SceneLoadOptions): { ok: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    const problem = this.scenes.opProblem(op, sceneId, options);
    if (problem !== null) return { ok: false, error: fail('scene_invalid', problem, { reason: op }) };
    this.scenes.request(op === 'load' ? loadOp(sceneId, options) : { op, sceneId });
    return { ok: true };
  }

  /** Why `requestScene(op, sceneId)` would be refused now (null: it would be accepted); changes nothing. */
  sceneRequestProblem(op: 'load' | 'unload', sceneId: string): string | null {
    if (this.sim.stateName === 'disposed') return 'runtime is disposed';
    return this.scenes.opProblem(op, sceneId);
  }

  /** The scenes being loaded, the transition waiting and the last swap (unchanged views are the same object). */
  sceneLoadingView(): import('./types').SceneLoadingView {
    return this.scenes.loadingView();
  }

  /** The shell's scene list entry the run is at (-1: none). */
  listedSceneIndex(): number {
    return this.scenes.listedIndex();
  }

  /**
   * Where a test or debug start puts the character (Play from a scene or
   * from a place, `tl_play_start`): at a spawn, as a scene transition's
   * arrival (the spawn becomes the active one), or standing at a place,
   * once `sceneId` is loaded.
   */
  requestArrival(sceneId: string, to: ArrivalTarget): { ok: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') return { ok: false, error: fail('runtime_disposed', 'runtime is disposed') };
    if (!this.scenes.known(sceneId)) return { ok: false, error: fail('scene_invalid', `unknown scene ${JSON.stringify(String(sceneId).slice(0, 64))}`, { reason: 'transfer' }) };
    this.chars.placement.startAt(to, sceneId);
    return { ok: true };
  }

  dispose(): { ok: true; alreadyDisposed?: true } | { ok: false; error: RuntimeError } {
    if (this.sim.stateName === 'disposed') {
      return { ok: true, alreadyDisposed: true };
    }
    this.loop.cancel();
    this.sim.stateName = 'disposed';
    // Capture the behavior log totals before the instances are released so
    // `logCount`/`logDropped` stay observable after disposal.
    this.faults.behaviorLogTotals();
    // Release the module instances and all references held by the
    // runtime so the heap is reclaimable: dispose is
    // called exactly once on every module instance (including a failed one)
    // and on the port.
    for (const entry of this.sim.entries) {
      const d = entry.instance.dispose;
      if (typeof d === 'function') {
        try {
          d.call(entry.instance);
        } catch {
          /* a failing module dispose must not break runtime disposal */
        }
      }
    }
    this.sim.entries = [];
    this.entities.voxels.dispose();
    this.net.dispose();
    this.chars.nav.dispose();
    this.online?.dispose();
    if (this.sim.physics3d) {
      try {
        this.sim.physics3d.dispose();
      } catch {
        /* a failing port dispose must not break runtime disposal */
      }
    }
    this.sim.prev = new Map();
    this.sim.curr = new Map();
    this.sim.committed = null;
    this.sim.entities = new Map();
    this.sim.order = [];
    this.controllers.clearStaged();
    this.run.onFrame = undefined;
    this.frame.clock.clear();
    return { ok: true };
  }

  /** One fixed M1 step (with module isolation). */
  private stepOnce(): boolean {
    // Scene loads/unloads requested by the host apply here too.
    P.begin(S.scenes);
    const applied = this.scenes.applyOps();
    P.end(S.scenes);
    if (!applied) return true;
    // A scene transition's arrival once its scene is loaded, a loaded save's placement once its scenes are in.
    this.chars.placement.atBoundary();
    // Who joined and left, and everybody's character.
    if (!this.players.boundary()) return false;
    this.views.seat();
    // A restart asked for, then the game mode's step start.
    if (this.run.restartDue && !this.restartRun(this.sim.stepIndex + 1)) return false;
    if (this.run.startDue && !this.startRun()) return false;
    this.scenes.goToListed();
    this.modes.beginStep(this.sim.stepIndex + 1);
    P.begin(S.voxels);
    this.entities.voxels.beginStep(this.sim.stepIndex + 1, this.sim.hz, this.online?.clockAhead);
    P.end(S.voxels);
    this.chars.suspendBodies();
    this.materials.beginStep(this.sim.stepIndex + 1);
    // Nothing in a plain step reads actions, but the input source is sampled all the same: what the host
    // queued for the UI rides on the frame (the pause panel's restart, a relayed replay), and a relayed
    // input exercise counts its frames by the steps that sample it (without it a game without scripts
    // never answered one).
    try {
      this.input.sample(this.sim.stepIndex);
    } catch (e) {
      this.faults.record({ code: 'module_error', message: `input frame refused: ${messageOf(e)}`, stepIndex: this.sim.stepIndex + 1 });
    }
    // Copy curr before the step; restore it if any module throws
    // (no partial module application). Into the reused step
    // buffer `prev` does not hold (as the M2 step does) — a 3D scene plays on
    // this path, and a fresh copy per step would be ~0.5 KiB of garbage per
    // entity per step.
    const backupMirror = this.sim.spareMirror();
    backupMirror.copyFrom(this.sim.curr, this.sim.currShape);
    const backup = backupMirror.map;
    let failed = false;
    // The module receives the 1-based ordinal of the step being executed:
    // the step completes the stepIndex it is called with
    // ("curr := step(curr, stepIndex); stepIndex++") — the demo's exact
    // points (x0+A at stepIndex 119 under its `(stepIndex + 1)` offset) pin
    // this ordinal semantics. The SimState view still carries completed
    // steps (stepIndex = completed steps at call time;
    // simTime = stepIndex / fixedStepHz).
    const stepOrdinal = this.sim.stepIndex + 1;
    const view: SimState = {
      order: this.sim.order,
      entities: this.sim.entities,
      stepIndex: this.sim.stepIndex,
      simTime: this.sim.simTime,
      prev: this.sim.prev,
      curr: this.sim.curr,
    };
    P.begin(S.scripts);
    for (const entry of this.sim.entries) {
      // Registration order (each module in registration order).
      try {
        (entry.instance as SimulationModule).step(view, stepOrdinal);
      } catch (e) {
        failed = true;
        this.faults.record({ code: 'module_error', message: `module step threw: ${messageOf(e)}`, stepIndex: stepOrdinal });
        break;
      }
    }
    P.end(S.scripts);
    if (failed) {
      // The step is a no-op: curr restored, stepIndex and simTime do not
      // advance; a module_error diagnostic is recorded. The failed module
      // instance is not re-created; the step keeps no-opping on every
      // subsequent step until disposed.
      this.sim.curr = cloneCurr(backup);
      return true;
    }
    // Signals, events and messages turn over every step (a step with physics turns them over in beforeStep below);
    // a plain step without a physics world runs the movers and the generic primitives (patrols walk; no world for their probes).
    const held = this.modes.physicsHeld;
    // Those on patrol who find their own way need the floors in a game without scripts too.
    this.chars.lookAbout();
    if (this.sim.physics3d === undefined || held) this.blocks?.turnover(stepOrdinal);
    if (this.sim.physics3d === undefined && !held) this.blocks?.stepWithoutPhysics();
    // A respawn places the character (a plain step has no intent phase).
    try {
      this.chars.placement.beginStep();
      this.chars.placement.respawn3DNow();
    } catch (e) {
      this.sim.curr = cloneCurr(backup);
      this.faults.failStopFromError(e, stepOrdinal);
      return false;
    }
    if (this.sim.physics3d !== undefined && !held) {
      // A game with physics steps it in a plain (scene-mode) step
      // too — its character falls and rests under the runtime's physics
      // phase even without a controller module.
      // Movers advance and are posed (script-driven colliders too), then after physics
      // the triggers test the player (a scene has no run state: always "playing").
      if (this.chars.colliders.needsSync && !this.chars.syncColliders()) {
        this.sim.curr = cloneCurr(backup);
        return false;
      }
      try {
        this.chars.queries.beginStep();
        this.blocks?.beforeStep(stepOrdinal);
        P.begin(S.physics);
        this.controllers.runPhysics3D(this.sim.physics3d);
        P.end(S.physics);
        const frame = neutralFrame(stepOrdinal - 1);
        this.blocks?.afterPhysics(() => frame);
        // What went into or came out of a fluid this step (scripts see it next step), and the splashes, wakes and mist it makes.
        this.entities.voxels.afterPhysics(stepOrdinal, backup, this.sim.hz, (r) => this.presentation.pushEffect(r), this.sound.mixer);
      } catch (e) {
        this.sim.curr = cloneCurr(backup);
        this.faults.failStopFromError(e, stepOrdinal);
        return false;
      }
    }
    // The timelines (no input frame in a plain step: a wait key needs its timeout).
    if (this.timelines.active) this.timelines.step(stepOrdinal, null);
    // A loose body stays where it is when what it hangs under moved; who was bumped into goes on, or back.
    this.chars.bodies.settle();
    this.chars.people.settle(held);
    // The camera brains resolve the views on the step's transforms.
    P.begin(S.camera);
    this.views.step(null);
    P.end(S.camera);
    // Conversations advance (before the audio: a voice started now plays from this step).
    this.dialogue.endStep();
    // The environment blend advances with the step.
    this.environment.step();
    // The event → cue table plays the sounds of this step's signals and events.
    if (this.eventCues.length > 0) playEventCues(this.eventCues, this.blocks, this.animators, this.sound.mixer);
    // Fades and clips advance; finished sounds are seen next step.
    this.sound.mixer.endStep();
    // The step's network requests leave (its sends never wait for a socket); the recording gets the step's frame and sends.
    this.input.endStep(this.net.flush());
    this.sim.prev = backup; // prev := curr at the end of step n−1
    this.sim.stepIndex += 1;
    this.sim.simTime = this.sim.stepIndex / this.sim.hz; // single division
    P.begin(S.animation);
    this.animators.step();
    // Attached entities follow their nodes (posed by the animators just stepped).
    if (this.sockets.active) this.sockets.resolve(null);
    this.views.carry();
    P.end(S.animation);
    // What changed after the physics phase collides from the next step.
    this.splines.flush(this.sim.physics3d);
    return true;
  }

  /**
   * One fixed M2 step. Returns `false` after a fail-stop, so the
   * caller stops the frame loop immediately.
   */
  private stepOnceM2(actionOverride?: ActionFrame): boolean {
    const stepIndex = this.sim.stepIndex;
    const ordinal = stepIndex + 1; // the 1-based executed-step index (fixtures)
    // Scene unloads/loads take effect at the step boundary,
    // before the arrivals (a spawn may be in a scene that just loaded).
    P.begin(S.scenes);
    const applied = this.scenes.applyOps();
    P.end(S.scenes);
    if (!applied) return false;
    // A scene transition's arrival once its scene is loaded, a loaded save's placement once its scenes are in.
    this.chars.placement.atBoundary();
    // The spawns and destroys the last step requested, in order.
    if (!this.entities.applySpawnOps()) return false;
    this.entities.spawnRequests.stepBoundary();
    // The copies servers asked for, as the step's spawn slice pays for them; despawned ones parked or destroyed.
    if (!this.entities.netSpawns.boundary()) return false;
    // Who joined and left last step, and everybody's character: the objects it depends on are all in or gone now.
    if (!this.players.boundary()) return false;
    this.views.seat();
    // A restart asked for last step, then the game mode's step start
    // (last step's events end; a script's switch applies now).
    if (this.run.restartDue && !this.restartRun(ordinal)) return false;
    if (this.run.startDue && !this.startRun()) return false;
    this.scenes.goToListed();
    // Everything of this step is in or gone: an online game's machines agree on it, and on who decides what.
    this.online?.boundary();
    // The plane locks scripts asked for last step: bodies and characters snap onto their planes or go free.
    if (!this.chars.applyPlanes()) return false;
    this.modes.beginStep(ordinal);
    this.scenes.beginStep();
    P.begin(S.voxels);
    this.entities.voxels.beginStep(ordinal, this.sim.hz, this.online?.clockAhead);
    P.end(S.voxels);
    // Bodies outside the rings' collision stand still this step.
    this.chars.suspendBodies();
    this.materials.beginStep(ordinal);
    this.saves.beginStep();
    let action: ActionFrame;
    if (actionOverride !== undefined) {
      action = actionOverride;
      this.input.skipDelivery();
    } else {
      try {
        action = this.input.sample(stepIndex);
      } catch (e) {
        if (e instanceof InputFrameError) {
          this.faults.failStop('module_error', 'input_frame_invalid', messageOf(e), stepIndex);
        } else {
          this.faults.failStop('module_error', 'input_source_threw', messageOf(e), stepIndex);
        }
        return false;
      }
      // What the other machines of an online game told is applied before anything of this step runs.
      if (this.online !== null) action = this.online.receive(action);
      if (this.sim.stateName === 'failed') return false;
    }
    // The actions of input maps the game mode does not activate read as released
    // (the sampled frame stays the recorded input).
    if (this.modes.active) action = this.modes.mask(action, this.controllers.actionNames);
    this.players.sampled(action);
    // Movers advance (and are posed for physics), a pending bounce
    // reaches the controller; down + jump on a one-way platform drops through.
    this.chars.queries.beginStep();
    // The colliders scripts drive become kinematic bodies before they are first posed.
    if (this.sim.physics3d !== undefined && this.chars.colliders.needsSync && !this.chars.syncColliders()) return false;
    // A game mode may hold physics (the controller, physics, movers and triggers stand still);
    // signals, trigger events and script messages turn over all the same.
    const held = this.modes.physicsHeld;
    P.begin(S.blocks);
    if (held) this.blocks?.turnover(ordinal);
    else this.blocks?.beforeStep(ordinal);
    P.end(S.blocks);
    this.chars.placement.beginStep();
    action = this.players.dropThrough(this.stepping.dropThroughSteps);
    // This step's scripts read the answers.
    this.chars.lookAbout();
    // The pre-step copy goes into the reused buffer `prev` does not hold.
    const backupMirror = this.sim.spareMirror();
    backupMirror.copyFrom(this.sim.curr, this.sim.currShape);
    const backup = backupMirror.map;
    this.online?.before(backup);
    // `ctx.entity(id).get('transform')` reads the step-start transforms; the hidden set's step-start copy starts over.
    this.sim.stepStart = backup;
    this.blocks?.beginScriptStep();
    this.controllers.clearStaged();
    this.sim.currentPhase = undefined;
    this.sim.currentModuleId = undefined;
    // The intent set is cleared at the start of every fixed step.
    // Reset in place (the committed writes are frozen copies, never handed out mutable).
    this.phases.beginStep(stepIndex);
    try {
      P.begin(S.scripts);
      this.phases.run('intent', action);
      // The director's walks, holds and placements, then a respawn or a script's character_place, before the controller runs.
      this.chars.director.afterIntentPhase(held, this.players.controllerFrame);
      this.chars.placement.afterIntentPhase();
      if (!held) {
        this.phases.run('controller', action);
        // The impulses reached the controllers (a held step keeps them for the next one).
        if (this.controllers.clearImpulses()) this.phases.changed();
        P.end(S.scripts);
        P.begin(S.physics);
        this.controllers.runPhysics();
        P.end(S.physics);
        P.begin(S.scripts);
      }
      this.phases.run('transform', action);
      P.end(S.scripts);
      // Networked objects stand where their server's snapshots or paths put them (no transform intents).
      this.net.objects.move(this.input.status.view.hidden());
      // After the transform phase the blocks test the character (triggers,
      // switches, the primitives; not while a game mode holds physics).
      P.begin(S.blocks);
      if (!held) this.blocks?.afterPhysics(this.players.controllerFrame);
      if (!held) this.entities.voxels.afterPhysics(ordinal, backup, this.sim.hz, (r) => this.presentation.pushEffect(r), this.sound.mixer);
      P.end(S.blocks);
    } catch (e) {
      this.faults.failStopFromError(e, stepIndex);
      return false;
    }
    // What throws from here on is no script's.
    this.sim.currentPhase = undefined;
    this.sim.currentModuleId = undefined;
    // The component writes scripts queued in this step, in script order.
    this.entityAccess.applyQueued();
    if (this.sim.stateName === 'failed') return false;
    // The timelines, after every script phase and before the camera brain (anybody at this machine may press on or skip).
    if (this.timelines.active) {
      try {
        P.begin(S.timelines);
        this.timelines.step(ordinal, this.players.pressedHere);
        P.end(S.timelines);
      } catch (e) {
        this.faults.failStopFromError(e, stepIndex);
        return false;
      }
    }
    // A loose body stays where it is when what it hangs under moved; who was bumped into goes on, or back.
    this.chars.bodies.settle();
    this.chars.people.settle(held);
    // The camera brain, after every phase (the camera phase included):
    // the view is resolved in the step, so replays and the worker resolve it alike.
    P.begin(S.camera);
    this.views.step(action);
    P.end(S.camera);
    // Conversations advance: the frame's dialogue inputs and the scripts' calls apply, the view model follows.
    this.dialogue.endStep();
    // The environment blend advances with the step.
    this.environment.step();
    // Saves asked for this step are assembled, loaded ones restored (a step boundary).
    this.saves.endStep();
    // The event → cue table plays the sounds of this step's signals and events.
    if (this.eventCues.length > 0) playEventCues(this.eventCues, this.blocks, this.animators, this.sound.mixer);
    // Fades and clips advance; finished sounds are seen next step.
    P.begin(S.audio);
    this.sound.mixer.endStep();
    P.end(S.audio);
    // What changed is told the other machines of an online game (a settle step belongs to nobody's time).
    if (actionOverride === undefined) this.online?.send();
    // The step's network requests leave (its sends never wait for a socket); the recording gets the step's frame and sends.
    this.input.endStep(this.net.flush());
    // The step-end promotion (`state.prev` during step n holds the state at
    // the end of step n−2): `prev := backup`
    // below, where `backup` is the pre-step `curr` — the post-reset `curr`
    // when a reset wrote at this step's boundary (the no-streak mechanism).
    this.sim.prev = backup;
    this.sim.stepIndex += 1;
    this.sim.simTime = this.sim.stepIndex / this.sim.hz;
    // What changed after the physics phase collides from the next step.
    this.splines.flush(this.sim.physics3d);
    this.sim.committedMirror.copyFrom(this.sim.curr, this.sim.currShape);
    this.sim.committed = this.sim.committedMirror.map;
    P.begin(S.animation);
    this.animators.step();
    // Attached entities follow their nodes (posed by the animators just stepped); the committed copy too.
    if (this.sockets.active) {
      this.sockets.resolve(this.sim.committed);
      this.chars.bodies.settle(this.sim.committed);
    }
    this.views.carry();
    P.end(S.animation);
    // The step's scene requests commit with it.
    this.scenes.commitStep();
    return true;
  }

  /** The view the host draws the UI over (`ctx.ui.view()`; false: not a view), or one player's part of it. */
  setUiView(width: number, height: number, pixelRatio: number, player?: number): boolean {
    return this.sim.stateName !== 'disposed' && this.ui.setScreenView(width, height, pixelRatio, player);
  }

  /** The page's frame statistics (`ctx.stats`; false: not stats). */
  setStats(stats: unknown): boolean {
    if (this.sim.stateName === 'disposed' || !this.engineStats.set(stats)) return false;
    // The simulation's time slices follow the frame rate and the tier the page draws at.
    arbiterFollows(this.engineStats.now().frameRateCap, this.engineStats.now().lighting.tier);
    // The voxel worlds' distances and budgets follow the quality level the page draws at with the player's own choices over it, their budgets the page's on its machine.
    this.entities.voxels.setQuality(this.engineStats.now().quality, this.engineStats.worldBudgets(), this.engineStats.graphics());
    return true;
  }

  /** The game's frame-rate cap (`ctx.display.frameRateCap`). */
  frameRateCap(): number | null {
    return this.loop.pacer.frameRateCap;
  }

  /** Set the game's frame-rate cap, or the quality level's (`level`: the frames follow the lower one); false: not a cap. */
  setFrameRateCap(fps: unknown, source: 'game' | 'level' = 'game'): boolean {
    return this.sim.stateName !== 'disposed' && (source === 'level' ? this.loop.pacer.setLevelCap(fps) : this.loop.pacer.setCap(fps));
  }

  /** Pace at this cap whatever the game sets (undefined: the game's again). */
  pinFrameRateCap(fps: unknown): boolean {
    return this.sim.stateName !== 'disposed' && this.loop.pacer.pinCap(fps);
  }

  framePacing(gpu?: GpuNeeds): FramePacingStats {
    if (gpu !== undefined) this.loop.pacer.gpuNeeds(gpu);
    return this.loop.pacer.stats();
  }

  /** The dialogue runner's state as digest text (null while nothing used dialogue). */
  dialogueState(): string | null {
    return this.dialogue.digestText();
  }

  /** The conversation now, for observers (null while nothing used dialogue). */
  dialogueView(): Record<string, unknown> | null {
    return this.dialogue.observe();
  }

  /** The UI changes since the host last took them. */
  takeUiOutput(): UiOutput | null {
    return this.ui.takeOutput();
  }

  /** The committed view model and shown documents. */
  uiView(): UiStateView {
    return this.ui.view();
  }

  // ---- Game modes and the run lifecycle -------------------------------

  /** The game modes as of the last step (null without modes). */
  modeView(): ModeView | null {
    return this.modes.active ? this.modes.view() : null;
  }

  /**
   * Restart the run, at a step boundary: the start scenes (later loads unloaded, spawned copies
   * gone), every object at its authored transform, the scripts started over (their reset hook, as a
   * replay), cameras, animators, sockets, blocks, cells, material values, timelines, conversations,
   * the UI and the start mode as at the start, the character placed where it started (from rest).
   * `ctx.save` values stay (as across a replay), except that the start's variables are set again.
   * Returns false after a fail-stop.
   */
  private restartRun(ordinal: number): boolean {
    this.run.restartDue = false;
    setStartVariables(this.saved.control, this.run.variables);
    // A new run — its steps count from here (tools compare a run with its replay by run step).
    this.run.startStep = ordinal - 1;
    this.run.number += 1;
    this.scenes.newRun();
    // A save's placement, scripts' impulses and a spawn facing do not outlive the run.
    this.chars.placement.restartRun();
    this.chars.director.reset();
    this.controllers.clearImpulses();
    this.entities.clearSpawned();
    this.run.spawnBase = this.entities.spawnRequests.serial;
    // Every sound scripts started stops, every decal they spawned goes: the new run's scripts hold no handle to them.
    this.sound.mixer.reset();
    this.presentation.restartRun();
    // The scripts start over knowing no handle: those still open are released (and reported).
    this.assetHandles.endRun();
    if (!this.scenes.restoreStartSet(this.online?.startScenes() ?? null)) return false;
    for (const [id, data] of this.sim.entities) {
      const t = this.sim.curr.get(id);
      if (t === undefined) continue;
      for (let k = 0; k < 3; k += 1) t.position[k] = data.transform.position[k]!;
      for (let k = 0; k < 4; k += 1) t.rotation[k] = data.transform.rotation[k]!;
      for (let k = 0; k < 3; k += 1) t.scale[k] = data.transform.scale[k]!;
    }
    this.views.reset();
    this.timelines.reset();
    // The look starts over too: the first start scene's, no preset (a replay sees what the first run saw).
    this.environment.reset();
    this.input.newRun();
    this.animators.reset();
    this.sockets.reset();
    this.settleSockets();
    this.blocks?.resetRun();
    this.net.objects.resetRun();
    // Every field scripts wrote back as authored (switched-off objects come back, colliders included).
    this.entityAccess.reset();
    this.splines.flush(this.sim.physics3d);
    this.entities.voxels.reset();
    this.materials.reset();
    // No conversation, no save document and no play time yet, as at the first start.
    this.dialogue.resetRun();
    this.faults.scriptErrorLines.clear();
    this.saves.reset();
    this.ui.resetRun();
    this.modes.beginRun(ordinal);
    this.chars.activeSpawn = null;
    // The players stay; who waits for theirs is switched off again, and copies are made anew.
    if (!this.players.restarted()) return false;
    // Every module's run reset brings the controllers back in the state they were created in (not a placement's,
    // which starts a character from rest mid-run); right after, the run starts as the first did (`startRun`).
    this.run.startDue = true;
    const first = this.controllers.first !== undefined ? this.sim.entities.get(this.controllers.first) : undefined;
    const start: Vec2 = first === undefined ? { x: 0, y: 0 } : { x: first.transform.position[0], y: first.transform.position[1] };
    for (const entry of this.sim.entries) {
      if (!entry.phased) continue;
      const instance = entry.instance as SimulationPhaseModule;
      if (typeof instance.reset !== 'function') continue;
      this.sim.currentModuleId = entry.id;
      try {
        instance.reset(this.chars.resetContext('replay', ordinal, start, new Set(entry.owners)));
      } catch (e) {
        this.faults.failStopFromError(e, this.sim.stepIndex);
        return false;
      }
    }
    // No render streak: prev := curr for the restarted state.
    const prevMirror = this.sim.stepMirrors[this.sim.stepMirrors[1].map === this.sim.prev ? 1 : 0];
    prevMirror.copyFrom(this.sim.curr, this.sim.currShape);
    this.sim.prev = prevMirror.map;
    return true;
  }

  /** The look overrides now (object → emissive/tint), for the renderer. */
  entityLooks(): ReadonlyMap<string, import('./primitives').EntityLook> {
    return this.blocks?.primitives.looksView() ?? NO_LOOKS;
  }

  /** The timelines' screen overlay, plays and last events (null until a timeline played). */
  timelineView(): TimelineView | null {
    return this.timelines.view();
  }

  /** The timelines' state for the step digest (null until a timeline played). */
  timelineState(): string | null {
    return this.timelines.digestState();
  }

  // ---- Input and what the host queues for the next sampled step ---------------

  /** The pointer state as of the last step (null before the first sample; observers, the host). */
  readPointer(): Readonly<HeldPointer> | null {
    return this.input.pointer();
  }

  /**
   * The cursor a script asked for (`ctx.input.setCursor`): 'free',
   * 'locked', or null — the active input map decides. Simulation state: a new
   * run starts with none.
   */
  cursorRequest(): 'free' | 'locked' | null {
    return this.input.cursor();
  }

  /** The binding requests scripts made since the last call (see `Runtime.takeBindingRequests`). */
  takeBindingRequests(): { readonly requests: readonly InputBindingRequest[]; readonly dropped: number } {
    return this.input.takeBindingRequests();
  }

  /** What scripts asked of the gamepads since the last call (see `Runtime.takePadRequests`). */
  takePadRequests(): { readonly requests: readonly PadRequest[]; readonly dropped: number } {
    return this.input.takePadRequests();
  }

  /** The declared debug commands (the engine's `signal` first) and the calls run (newest last). */
  debugCommandState(): DebugCommandState {
    return this.input.debugCommandState();
  }

  /** Queue a debug command call for the next sampled step (see `Runtime.queueDebugCommand`). */
  queueDebugCommand(call: DebugCommandCall): { ok: true } | { ok: false; error: RuntimeError } {
    return this.input.queueDebugCommand(call);
  }

  /** Queue a UI event for the next sampled step (see `Runtime.queueUiEvent`). */
  queueUiEvent(event: UiEventRecord): { ok: true } | { ok: false; error: RuntimeError } {
    return this.input.queueUiEvent(event);
  }

  /**
   * Queue a dialogue input (advance, choose, skip, auto,
   * backlog — the dialogue UI's buttons) for the next sampled step; it rides
   * on that step's input frame (`ActionFrame.dialogue`), so a recording
   * replays it and the worker applies it at the same step.
   */
  queueDialogueInput(input: DialogueInputRecord): { ok: true } | { ok: false; error: RuntimeError } {
    return this.input.queueDialogueInput(input);
  }

  /**
   * Queue one storage answer (the slot list, a save/delete
   * outcome, a loaded document) for the next sampled step — it rides on that
   * step's input frame, so a recording replays it and the worker applies it
   * at the same step. Refused for a project without a save schema, a bad
   * entry, or when 64 are already waiting.
   */
  queueSaveEvent(event: SaveEvent): { ok: true } | { ok: false; error: RuntimeError } {
    return this.input.queueSaveEvent(event);
  }

  /** Queue the host's answer to one asset load for the next sampled step (it rides on that step's input frame). */
  queueAssetAnswer(answer: AssetHandleAnswer): { ok: true } | { ok: false; error: RuntimeError } {
    return this.input.queueAssetAnswer(answer);
  }

  /** A run's start at a step boundary, the first run's and every restart's alike (the physics world, the bodies); false after a fail-stop. */
  private startRun(): boolean {
    this.run.startDue = false;
    return this.chars.startRun();
  }


  /** The problems since the last call (the host relays them). */
  takeProblems(): { code: string; message: string }[] {
    return this.faults.takeProblems();
  }

  /** Play debugging: what the running behavior instances expose for a debugger (`behaviorDebugOf`). */
  behaviorDebug(filter: { behaviorId?: string; entityId?: string } = {}): BehaviorDebugView[] {
    return behaviorDebugOf(this.sim.entries, filter);
  }

  /** The property values every behavior instance on `entityId` reads (public and private), read-only, for the Play debug view. */
  behaviorProperties(entityId: string): BehaviorPropertyView[] {
    return behaviorPropertiesOf(this.sim.entries, entityId);
  }
}
