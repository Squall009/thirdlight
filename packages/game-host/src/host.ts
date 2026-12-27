/**
 * The game host.
 *
 * The LOCAL (in-page) composition: one runtime instance per mounted host,
 * the injected input owner (the browser gameplay + menu channels), the
 * injected audio owner, the injected render adapter (the
 * three-adapter, types-only), and the host-owned overlays (project UI, the
 * game shell, letterbox, fade, debug console). The exported page
 * composes the SAME entry behind the relay channel; nothing
 * here imports the relay, the backend, the MCP, or the model service.
 *
 * Wiring rules this module enforces:
 *  - the runtime is the single frame driver (the host never adds a loop;
 *    its per-frame work runs as the runtime's `onFrame` — step → host →
 *    adapter render);
 *  - the menu/control channel is serviced BETWEEN frames, never on a tick
 *    (a restart or a UI event rides on the next step's
 *    input frame);
 *  - the host reads the runtime's published views (interpolated state,
 *    UI, audio, camera) and never touches runtime internals or the
 *    adapter's scene graph (one scene-mutation path);
 *  - overlays write `textContent` only — project strings are never HTML.
 *
 * Additive over the binding host surface (the binding members are
 * unchanged):
 *  - `GameHostConfig.buildId` — the verified manifest buildId the wrapper
 *    passed (the `GameHostObservation.buildId` field is unsatisfiable
 *    from the binding config, which carries no build identity);
 *  - `GameHostConfig.assetPaths` — assetId → manifest-declared relative
 *    path (the manifest is wrapper-owned; the host resolves cue bytes
 *    through the injected `readArtifact` and stays fetch-free);
 *  - `GameHostConfig.adapter` is the FACTORY `(runtime) => adapter | null`
 *    (the three-adapter instance requires the runtime it renders, which
 *    the host creates inside `mount()` — a pre-made instance cannot be
 *    injected);
 *  - `GameHost.runtime` — the additive read-only runtime seam (manual
 *    driver / Node compositions need a frame-advance handle; the binding
 *    surface exposes none).
 */
import {
  ENGINE_STATS_NONE,
  MODULE_IDS,
  PORT_MODULE_IDS,
  character3DSpec,
  behaviorModuleId,
  createBehaviorModuleSpec,
  createSimulationRegistry,
  instantiateRuntime,
  pacedFrameRateCap,
  pacedIntervalMs,
  registerSimulationModule,
  type ActionSource,
  type CameraViewInfo,
  type FramePacingStats,
  type SimulationModuleSpec,
  type GameplaySettings,
  type PhysicsPort3D,
  type RosterEntry,
  type RuntimeError,
  type Runtime,
  type RuntimeSnapshot,
  type ModeView,
} from '@thirdlight/runtime';
import type { ScenePreloader } from './scene-preload';
import type { NetPort, RuntimeDiagnostics, SceneLoadingView, SettingsVolumeBinding, VoxelWorldPorts } from '@thirdlight/runtime';
import { createHostAssets, type HostAssets } from './host-assets';
import { createHostAudio, type HostAudio, type HostAudioConfig } from './host-audio';
import type { MenuSample } from '@thirdlight/input';
import type { AudioObservation, GameAudioOwner } from './audio';
import type { HostDom, HostDomNode } from './dom';
import type { InputConfigLike } from './bindings';
import { dialogueObservation, socketsObservation } from './host-observations';
import { HostMaps } from './host-maps';
import { createHostOnline, opensOnline } from './host-online';
import { HostOverlays } from './host-overlays';
import { createHostPlayers, playersObservation } from './host-players';
import { asPointed, pointedAt, pointerAreaOf, viewsObservation, type PointerArea } from './host-seats';
import { createHostUi, HostPrompts, padKeyboardInput, type HostUi } from './host-ui';
import type { OnlineMenu } from './online-menu';
import { createInputBindings, createPadStyleHolder, type InputBindingsController } from './rebind';
import { createSettingsStore } from './storage';
import { startWhere } from './start-where';
import { readProjectSettings, type ProjectSaveService } from './project-saves';
import { savesObservation as savesObservationOf, shellSaves, startHostSaves, type ProjectSavesObservation } from './host-saves';
import { createDebugConsole, type DebugConsole } from './debug-console';
import { soundStateOf } from './audio-unlock';
import { createHostStats, entityCountOf } from './frame-stats';
import { HOST_SPAN as HS, pageProfile } from './page-profile';
import { FrameWatchdog } from './frame-watchdog';
import { hostProfileViews, type HostProfileViews } from './profile-host';
import { threadProfiler as P } from '@thirdlight/shared';
import { overlayNetOf, type StatsOverlay } from './stats-overlay';
import { pageUiView, type UiLayerDeps } from './ui-layer';
import { hitUiTargets, type UiHitTarget } from './ui-hit';
import { createPausePanel, type PausePanel } from './pause-panel';
import { createShellController, type ShellController } from './shell';
import { createReadAhead } from './scene-read-ahead';
import { isPlainObject } from '@thirdlight/shared';
import type {
  DialogueObservation,
  GameControlAction,
  GameControlError,
  GameControlResult,
  GameHost,
  GameHostConfig,
  GameHostEnvironmentObservation,
  GameHostInputObservation,
  GameHostObservation,
  GameHostSound,
  GameStartOptions,
  GameStartOutcome,
  HostInputOwner,
  HostRenderAdapter,
  PlayFailure,
  PlayState,
  SocketObservation,
} from './host-types';
export { GAME_CONTROL_ACTIONS, GAME_HOST_API_VERSION, GAME_HOST_MESSAGES, QUIT_SAVE_WAIT_MS } from './host-types';
import { QUIT_SAVE_WAIT_MS } from './host-types';
import { createQuitController } from './quit-controller';
export type {
  DialogueObservation, GameControlAction, GameControlError, GameControlResult, GameHost, GameHostConfig,
  GameHostEnvironmentObservation, GameHostInputObservation, GameHostObservation, GameHostSound, GameStartOptions,
  GameStartOutcome, HostInputOwner, HostRenderAdapter, PlayFailure, PlayState, SocketObservation,
} from './host-types';

export type { ProjectSavesObservation } from './host-saves';
// --- the sound-status mapping (`sound.status`) ---------------------------

export function mapSoundStatus(owner: GameAudioOwner): GameHostSound {
  const st = owner.status();
  if (st.state === 'ready') {
    const played = owner.soundsPlayed?.();
    return {
      status: st.muted ? 'muted' : 'ready',
      unlocked: st.unlocked,
      voices: owner.liveVoices(),
      muted: st.muted,
      gesture: st.unlocked ? 'local' : 'none',
      ...(played !== undefined ? { played } : {}),
    };
  }
  const status = st.state === 'blocked' ? 'blocked' : 'unavailable';
  return { status, unlocked: false, voices: 0, muted: false, gesture: 'none' };
}

// --- config validation ------------------------------------------------------

function validateConfig(config: GameHostConfig): string | null {
  if (!isPlainObject(config)) return 'config must be a plain object';
  if (!isPlainObject(config.snapshot)) return 'config.snapshot must be the runtime snapshot document';
  if (typeof config.settings !== 'object' || config.settings === null) return 'config.settings must be the resolved gameplay settings';
  if (config.physics !== undefined && !isPlainObject(config.physics)) return 'config.physics must be the injected physics port';
  if (config.behaviorModules !== undefined && !Array.isArray(config.behaviorModules)) return 'config.behaviorModules must be an array of behavior module specs';
  if (config.modules !== undefined && (!Array.isArray(config.modules) || !config.modules.every((m) => typeof m === 'string'))) return 'config.modules must be an array of module ids';
  if (typeof config.adapter !== 'function') return 'config.adapter must be the render-adapter factory (CC-55-2)';
  if (!isPlainObject(config.input)) return 'config.input must be the injected browser input owner';
  if (typeof config.input.sample !== 'function') return 'config.input.sample must be a function (ActionSource.sample)';
  if (typeof config.input.sampleMenu !== 'function') return 'config.input.sampleMenu must be a function (the menu channel)';
  if (typeof config.input.markConfirmConsumed !== 'function') return 'config.input.markConfirmConsumed must be a function';
  if (typeof config.input.dispose !== 'function') return 'config.input.dispose must be a function';
  if (!isPlainObject(config.audio)) return 'config.audio must be the injected audio owner';
  for (const member of ['registerCue', 'submit', 'unlock', 'setMuted', 'setHidden', 'status', 'dispose', 'liveVoices'] as const) {
    if (typeof config.audio[member] !== 'function') return `config.audio.${member} must be a function`;
  }
  if (typeof config.readArtifact !== 'function') return 'config.readArtifact must be the injected artifact reader';
  if (!isPlainObject(config.container)) return 'config.container must be the overlay root element';
  if (typeof config.container.appendChild !== 'function' || typeof config.container.remove !== 'function') {
    return 'config.container must expose appendChild/remove (the structural HostDomNode surface)';
  }
  if (typeof config.buildId !== 'string' || config.buildId.length === 0) {
    return 'config.buildId must be the non-empty verified manifest buildId (CC-55-1)';
  }
  if (config.assetPaths !== undefined && !isPlainObject(config.assetPaths)) {
    return 'config.assetPaths must map assetId → manifest-declared relative path (CC-55-1)';
  }
  if (config.document !== undefined && typeof config.document.createElement !== 'function') {
    return 'config.document must expose createElement (the structural HostDom surface)';
  }
  return null;
}

/** The `scenes` observation block (absent without a scene catalog). */
function scenesObservation(rt: Runtime, preload: ScenePreloader | undefined): { scenes?: NonNullable<GameHostObservation['scenes']> } {
  const set = rt.sceneSet?.();
  if (set === undefined || Object.keys(set.status).length === 0) return {};
  const loading = Object.entries(set.status).filter(([, st]) => st === 'loading').map(([id]) => id);
  const transition = rt.sceneLoadingView?.().transition ?? null;
  const ahead = preload?.view();
  return {
    scenes: {
      loaded: set.batches.map((b) => b.sceneId),
      loading,
      ...(transition !== null ? { transition } : {}),
      ...(ahead !== undefined && ahead.preloading.length > 0 ? { preloading: ahead.preloading } : {}),
      ...(ahead !== undefined && ahead.preloaded.length > 0 ? { preloaded: ahead.preloaded } : {}),
    },
  };
}

/** The cap the page's frames are drawn under and the time between them, of its pacing now (null: no runtime yet). */
function pacingSources(pacing: () => FramePacingStats | null): { frameRateCap: () => number | null; pacedMs: () => number | null } {
  const of = <T>(read: (s: FramePacingStats) => T) => (): T | null => {
    const s = pacing();
    return s === null ? null : read(s);
  };
  return { frameRateCap: of(pacedFrameRateCap), pacedMs: of(pacedIntervalMs) };
}

/**
 * The frame's picture (a hidden page's frames draw nothing); one that could not be drawn is told to the page. That
 * there is no renderer to draw it with is not: the renderer's own state says so.
 */
function drawPicture(adapter: HostRenderAdapter | null, failed: GameHostConfig['onPictureFailed']): void {
  if (adapter === null || globalThis.document?.hidden === true) return;
  const drawn = adapter.renderFrame();
  const e = drawn.ok ? null : (drawn.error as { code?: string; message?: string } | null);
  if (e?.code === 'render_failed') failed?.(e.message ?? '');
}

/** `$flow.scenes` — whether a scene is loading, which, and the transition waiting (a loading screen binds these). */
function sceneFlowValues(rt: Runtime): { loading: boolean; scenes: readonly string[]; transition: { scene: string; phase: string; fade: number } | null } {
  const v = rt.sceneLoadingView!();
  const t = v.transition;
  return { loading: v.loading.length > 0, scenes: v.loading, transition: t === null ? null : { scene: t.scene, phase: t.phase, fade: t.fade } };
}

/**
 * The scenes a game is likely to load next — the targets of the
 * scene transitions in its loaded scenes (in load order) and the shell's next
 * listed scene — that are not loaded.
 */
function toControlError(error: RuntimeError): GameControlError {
  const out: GameControlError = { code: error.code, message: error.message };
  if (error.reason !== undefined) out.reason = error.reason;
  if (error.command !== undefined) out.command = error.command;
  if (error.state !== undefined) out.state = error.state;
  return out;
}

// --- the host ---------------------------------------------------------------

/**
 * Create the game host. The host owns its runtime
 * instance and overlays; the input owner, audio owner, and canvas are
 * wrapper-owned and injected (a new host on the same snapshot reuses them).
 */
/**
 * The runtime's own simulation modules a manifest can name (the 3D
 * character controller). Every other simulation module comes from the
 * composition's injected spec table (`moduleSpecs`).
 */
const RUNTIME_SIMULATION_SPECS: readonly SimulationModuleSpec[] = [character3DSpec];

/**
 * Select the simulation modules from the manifest's module list (the build's
 * derived set) out of the runtime's built-ins and the injected spec table.
 * No list, no modules — the host has no default set. The
 * selected specs register in table order (built-ins first, then the
 * injected table's dependency order).
 */
function selectModules(
  modulesIn: readonly string[] | undefined,
  table: readonly SimulationModuleSpec[],
  hasPhysics: boolean,
  entities: readonly { readonly components?: unknown }[],
): { ok: true; specs: SimulationModuleSpec[] } | { ok: false; error: GameControlError } {
  if (modulesIn === undefined) return { ok: true, specs: [] };
  const byId = new Map<string, SimulationModuleSpec>();
  for (const spec of table) if (!byId.has(spec.id)) byId.set(spec.id, spec);
  const picked = new Set<SimulationModuleSpec>();
  const ports: string[] = [];
  for (const id of modulesIn) {
    const spec = byId.get(id);
    if (spec !== undefined) {
      picked.add(spec);
      continue;
    }
    // The port modules the delivery wrapper injects (checked, not registered).
    if (PORT_MODULE_IDS.has(id)) {
      ports.push(id);
      continue;
    }
    return { ok: false, error: { code: 'host_module_unresolved', message: `module ${id} is required but this engine does not provide it` } };
  }
  // A module's entity requirement is its own declaration.
  for (const spec of picked) {
    for (const component of spec.requiresEntityWith ?? []) {
      if (!entities.some((e) => ((e.components ?? {}) as Record<string, unknown>)[component] !== undefined)) {
        return { ok: false, error: { code: 'host_config_invalid', reason: component, message: `module ${spec.id} needs an entity with a ${component} component; the scene has none` } };
      }
    }
  }
  for (const id of ports) {
    if (id === MODULE_IDS.physics3d && !hasPhysics) {
      return { ok: false, error: { code: 'host_module_unresolved', message: `module ${id} is required but no physics port was injected` } };
    }
  }
  return { ok: true, specs: [...byId.values()].filter((spec) => picked.has(spec)) };
}

/**
 * What the simulation needs to run — the single place the game's
 * runtime is composed (module selection, the registry, `instantiateRuntime`,
 * `start`). The in-page host calls it in `mount()`; the simulation worker
 * calls it with the same inputs, so both run the same deterministic steps.
 */
export interface GameRuntimeArgs {
  readonly snapshot: RuntimeSnapshot;
  readonly settings: GameplaySettings;
  readonly physics?: PhysicsPort3D;
  readonly behaviorModules?: readonly SimulationModuleSpec[];
  readonly modules?: readonly string[];
  /** The injected simulation module specs (see `GameHostConfig.moduleSpecs`). */
  readonly moduleSpecs?: readonly SimulationModuleSpec[];
  readonly actions: ActionSource;
  readonly onFrame?: () => void;
  /** The frame driver (absent: rAF where the environment has it, else manual). A worker passes manual: the main thread drives it. */
  readonly driver?: { readonly kind: 'raf' | 'manual' };
  /** Script variables injected at the start (ctx.save from step 0). */
  readonly variables?: Readonly<Record<string, unknown>>;
  /** The game mode runs start in (a start option). */
  readonly startMode?: string;
  /** Who is in the game when it starts (absent: as many at this machine as the project's player settings say). */
  readonly roster?: readonly RosterEntry[];
  /** The stored project settings document. */
  readonly projectSettings?: Readonly<Record<string, unknown>>;
  /** How the scenes' voxel worlds are opened (absent: they stream nothing). */
  readonly voxels?: VoxelWorldPorts;
  /** The network port of `ctx.net` (a `NetHost`; absent: no network). */
  readonly net?: NetPort;
  /** The player's browser and system families (`ctx.system`; absent: `other` for both). */
  readonly system?: import('@thirdlight/shared').SystemFamilies;
  /** Whether this build can quit itself (`ctx.app.canQuit`; absent: false). */
  readonly canQuit?: boolean;
  /** The sockets of the game's online sessions, and a server's rules (absent: it is played on this machine only). */
  readonly online?: import('@thirdlight/runtime').OnlineSetup;
}

/** Compose and start the game's runtime (see `GameRuntimeArgs`). */
export function composeGameRuntime(args: GameRuntimeArgs): { ok: true; runtime: Runtime } | { ok: false; error: GameControlError } {
  const snapshot = args.snapshot;
  const scene = snapshot.scene;
  if (scene.schemaVersion !== 3 && scene.schemaVersion !== 4) {
    return { ok: false, error: { code: 'host_config_invalid', reason: 'snapshot', message: 'the game host requires a v3 or v4 snapshot' } };
  }

  const registry = createSimulationRegistry();
  // The modules are the ones the manifest names (resolved through the runtime's
  // specs and the injected table), plus the project's compiled behaviors.
  // (the typed `EntityComponents` union is per-schema; component presence is read structurally.)
  const selected = selectModules(args.modules, [...RUNTIME_SIMULATION_SPECS, ...(args.moduleSpecs ?? [])], args.physics !== undefined, scene.entities as readonly { readonly components?: unknown }[]);
  if (!selected.ok) return selected;
  const modules: string[] = [];
  for (const spec of selected.specs) {
    const r = registerSimulationModule(registry, spec.id, spec);
    if (r.ok === false) {
      return { ok: false, error: { code: 'host_module_registration_failed', message: `registering ${spec.id} failed: ${r.error.message}` } };
    }
    modules.push(spec.id);
  }
  for (const spec of args.behaviorModules ?? []) {
    const r = registerSimulationModule(registry, spec.id, spec);
    if (r.ok === false) {
      return { ok: false, error: { code: 'host_module_registration_failed', message: `registering ${spec.id} failed: ${r.error.message}` } };
    }
    modules.push(spec.id);
  }

  const res = instantiateRuntime({
    snapshot,
    registry,
    modules,
    actions: args.actions,
    ...(args.physics !== undefined ? { physics: args.physics } : {}),
    settings: args.settings,
    // The project's step rate (absent: the runtime's 120 Hz).
    ...(args.settings.fixed_step_hz !== undefined ? { fixedStepHz: args.settings.fixed_step_hz } : {}),
    ...(args.onFrame !== undefined ? { onFrame: args.onFrame } : {}),
    ...(args.driver !== undefined ? { driver: { kind: args.driver.kind } } : {}),
    ...(args.variables !== undefined ? { variables: args.variables } : {}),
    ...(args.startMode !== undefined ? { startMode: args.startMode } : {}),
    ...(args.roster !== undefined ? { roster: args.roster } : {}),
    ...(args.projectSettings !== undefined ? { projectSettings: args.projectSettings } : {}),
    ...(args.voxels !== undefined ? { voxels: args.voxels } : {}),
    ...(args.net !== undefined ? { net: args.net } : {}),
    ...(args.system !== undefined ? { system: args.system } : {}),
    ...(args.canQuit === true ? { canQuit: true } : {}),
    ...(args.online !== undefined ? { online: args.online } : {}),
  });
  if (res.ok === false) {
    return { ok: false, error: toControlError(res.error) };
  }
  const started = res.runtime.start();
  if (started.ok === false) {
    res.runtime.dispose();
    return { ok: false, error: toControlError(started.error) };
  }
  return { ok: true, runtime: res.runtime };
}

/** A restart of the game, named by the action that asked: an input-frame entry (so recordings replay it). */
/** A project UI document's engine action in a game without a shell (with modes: pause, resume; scene ops; quit; deprecated restarts). */
function runSceneEngineAction(
  a: { readonly action: string; readonly scene?: string },
  deps: { setPaused: (on: boolean) => void; restart: (cause: string) => void; sceneOp: (op: 'reload' | 'load' | 'unload', sceneId: string | undefined) => void; quit: () => void },
): void {
  switch (a.action) {
    case 'resume': case 'back': deps.setPaused(false); break;
    case 'pause': deps.setPaused(true); break;
    case 'restartLevel': case 'newGame': case 'quitToTitle': deps.restart(a.action); break;
    case 'reloadScene': deps.sceneOp('reload', a.scene); break;
    case 'loadScene': deps.sceneOp('load', a.scene); break;
    case 'unloadScene': deps.sceneOp('unload', a.scene); break;
    case 'quit': deps.quit(); break;
    default: break;
  }
}

function queueRestart(rt: Runtime | null, cause: string): void {
  const r = rt?.queueUiEvent?.({ kind: 'restart', doc: '', widget: '', name: cause });
  if (r !== undefined && r.ok === false) console.warn('[game-host] restart refused:', r.error.message);
}

/**
 * The error that stopped a failed run: its fail-stop entry (the step it
 * failed at; the last such, as nothing runs after it), else the last error
 * that is not a log line (a simulation worker's own failure).
 */
const failureOf = (d: RuntimeDiagnostics): PlayFailure | undefined => {
  if (d.state !== 'failed') return undefined;
  const errors = d.errors.filter((e) => e.code !== 'behavior_log' && e.code !== 'entity_write');
  const atFail = d.failedStepIndex !== undefined ? errors.filter((e) => e.stepIndex === d.failedStepIndex) : [];
  const e = atFail.at(-1) ?? errors.at(-1);
  if (e === undefined) return { code: 'failed', message: 'the run stopped on an error (see the diagnostics)' };
  return { code: e.code, message: e.message, ...(e.stepIndex !== undefined ? { stepIndex: e.stepIndex } : {}), ...(e.moduleId !== undefined ? { moduleId: e.moduleId } : {}) };
};

/** The runtime's current step (0 when its diagnostics are unavailable). */
const stepNow = (rt: Runtime): number => {
  const d = rt.getDiagnostics();
  return d.ok ? d.diagnostics.stepIndex : 0;
};

/** A scene engine action — reload (absent: the active scene), load, unload: an input-frame entry, so recordings replay it. */
function queueSceneOp(rt: Runtime | null, op: 'reload' | 'load' | 'unload', sceneId: string | undefined): void {
  const r = rt?.queueUiEvent?.({ kind: op, doc: '', widget: '', name: '', ...(sceneId !== undefined ? { value: sceneId } : {}) });
  if (r !== undefined && r.ok === false) console.warn(`[game-host] scene ${op} refused:`, r.error.message);
}

function environmentObservation(rt: Runtime): { environment?: GameHostEnvironmentObservation } {
  const v = rt.readEnvironmentBlend?.() ?? null;
  if (v === null) return {};
  const weights: Record<string, number> = {};
  for (const [k, w] of v.weights) weights[k] = w;
  return { environment: { target: v.target, progress: v.progress, weights, ...(v.scene !== undefined ? { scene: { ...v.scene } } : {}) } };
}

/** The resolved camera, while the game has virtual cameras. */
function cameraObservation(rt: Runtime): { camera?: CameraViewInfo } {
  const c = rt.cameraView?.() ?? null;
  return c === null ? {} : { camera: c };
}

function countersAndHealth(rt: Runtime): Pick<GameHostObservation, 'counters' | 'health'> {
  const c = Object.entries(rt.gameCounters?.().counters ?? {}).slice(0, 32);
  const hp = Object.entries(rt.healthsView?.() ?? {}).slice(0, 64);
  return {
    ...(c.length > 0 ? { counters: Object.fromEntries(c) } : {}),
    ...(hp.length > 0 ? { health: Object.fromEntries(hp.map(([id, x]) => [id, { current: x.current, max: x.max }])) } : {}),
  };
}

export function createGameHost(config: GameHostConfig): GameHost {
  const invalid = validateConfig(config);
  const configError: GameControlError = invalid !== null
    ? { code: 'host_config_invalid', reason: 'config', message: invalid }
    : { code: 'host_config_invalid', reason: 'config', message: 'invalid game host config' };

  let disposed = false;
  let mounted = false;
  let runtime: Runtime | null = null;
  const quitCtl = createQuitController({ canQuit: config.canQuit === true, ...(config.closeWindow !== undefined ? { closeWindow: config.closeWindow } : {}), getRuntime: () => runtime, clearRuntime: (rt) => { if (runtime === rt) runtime = null; }, getSaves: () => projectSaves, ...(config.onProblem !== undefined ? { onProblem: config.onProblem } : {}), playState: () => playState(), stepNow, isDisposed: () => disposed, stopWatchdog: () => { mounted = false; watchdog.stop(); } });
  /**
   * The bindings the game runs with — the project's actions with
   * the player's saved rebinding and any rebinding made while playing. The
   * input prompts name these.
   */
  let promptInput: InputConfigLike = config.inputConfig ?? { actions: [] };
  /** The game shell (a game with `content.shell`). */
  let shellCtl: ShellController | null = null;
  /** The player's bindings (created at mount when the game has an input config). */
  let bindings: InputBindingsController | null = null;
  const padStyle = createPadStyleHolder(config.input);
  const servicePlayers = createHostPlayers(config.snapshot, config.input);
  /** The input maps in effect (a focused document's, else the game mode's) and the cursor that goes with them. */
  const maps = new HostMaps({
    input: config.input,
    config: config.inputConfig as InputConfigLike | undefined,
    // A session goes on under a menu: what is pressed there is not for the game.
    held: () => onlineMenu !== null && (onlineMenu.open || (scenePaused && onlineMenu.playing)),
    first: () => runtime?.players?.view().find((p) => p.local)?.slot ?? null,
  });
  const prompts = new HostPrompts({ config: () => promptInput, bindings: () => bindings, input: config.input, maps });
  /** What the host loads from assets (glyph images, sounds) and the resource manager it is held in. */
  const assets: HostAssets = createHostAssets(config, () => !disposed && mounted);
  const hostAudio: HostAudio = createHostAudio({
    audio: config.audio,
    snapshot: config.snapshot as unknown as HostAudioConfig['snapshot'],
    panner: config.audioSpatial === 'panner',
    ...(config.sceneAudio !== undefined ? { sceneAudio: config.sceneAudio } : {}), ...(config.projectAudio !== undefined ? { projectAudio: config.projectAudio } : {}),
    listenerMuffle: () => ((e) => (e?.inside === true ? e.muffle : null))(adapter?.underwaterEye?.()),
    readTransform: (rt, id, out) => readTransform(rt, id, out),
    live: () => !disposed && mounted,
  });
  let adapter: HostRenderAdapter | null = null;
  /** The debug console (config.debugConsole) and what became of config.start. */
  let debugConsole: DebugConsole | null = null;
  /** The frame statistics (ctx.stats, $flow.stats, Play diagnostics), the stats overlay a project opts into and the windowed captures a page asks for. */
  let profileViews: HostProfileViews | null = null;
  // Frames that take seconds or stop coming, named with the phase they were in (diagnostics and Problems).
  const watchdog = new FrameWatchdog(P, config.onProblem);
  const hostStats = createHostStats({
    adapter: () => adapter,
    entities: () => entityCountOf(runtime?.getDiagnostics()),
    ...(config.textureStreaming !== undefined ? { textureStreaming: config.textureStreaming } : {}),
    ...(config.resources !== undefined ? { resources: config.resources } : {}),
    worker: config.runtimeFactory !== undefined,
    ...pacingSources(() => runtime?.framePacing?.() ?? null),
    audio: () => soundStateOf(config.audio.status()), // `ctx.stats.audio`: a title says "press any key" while locked
    published: (s) => {
      runtime?.setStats?.(s);
      profileViews?.overlay?.update(s, overlayNetOf(runtime?.getDiagnostics()));
    },
  });
  let startOutcome: GameStartOutcome | null = null;
  /** Project saves (a project with a save schema). */
  const saveSchema = config.snapshot.saveSchema;
  const saveNamespace = config.saveNamespace ?? `thirdlight:${String((config.snapshot as { projectId?: string }).projectId ?? 'game')}`;
  let projectSaves: ProjectSaveService | null = null;
  const savesObservation = (): { saves?: ProjectSavesObservation } => savesObservationOf(projectSaves, saveSchema, runtime?.projectSettings?.());
  /** The project's UI on this page (made at mount), and its layer (null without UI documents). */
  let ui: HostUi | null = null;
  let uiLayer: HostUi['layer'] = null;
  /**
   * The engine pause of a game with game modes and no shell (the
   * mode allows it) and the engine's pause panel (a mode without a pause
   * screen of its own).
   */
  let scenePaused = false;
  /** A shell screen whose scripts run holds the game (told to the simulation once per change). */
  let screenHeld = false;
  let pausePanel: PausePanel | null = null;
  /** The engine's own screens for playing online (null: none), and whether a button of the project opens them. */
  let onlineMenu: OnlineMenu | null = null;
  let onlineButton = false;
  /** The current mode (null: the game has none); its input maps become the input's active maps. */
  const serviceModes = (rt: Runtime): ModeView | null => {
    const mv = rt.modeView?.() ?? null;
    maps.setMode(mv === null ? null : mv.inputMaps);
    return mv;
  };
  /** The game stands still: a menu of its own is open, or one of the online screens. */
  const applyPause = (): void => {
    runtime?.setPaused?.(scenePaused || onlineMenu?.open === true);
    if (onlineMenu === null) return;
    maps.apply();
    pausePanel?.cover(onlineMenu.open);
  };
  /** A restart of the game; back to the title of a game that is a server's now is out of it. */
  const restartGame = (cause: string): void => {
    if (cause === 'quitToTitle' && onlineMenu?.playing === true) runtime?.online?.leave();
    else queueRestart(runtime, cause);
  };
  const sceneRestart = (cause: string): void => {
    restartGame(cause);
    setScenePause(false);
  };
  /** The engine's pause panel over this game, made when it is first asked for (null: no page to draw it on). */
  const enginePause = (resume: () => void): PausePanel | null => {
    if (hostDom === null) return null;
    const online = onlineMenu === null ? {} : { online: { label: () => onlineMenu?.label ?? '', open: () => onlineMenu?.show(), playing: () => onlineMenu?.playing === true } };
    return (pausePanel ??= createPausePanel(hostDom, config.container, { resume, ...online }));
  };
  const setScenePause = (on: boolean): void => {
    const rt = runtime;
    if (rt === null || on === scenePaused) return;
    const mv = rt.modeView?.() ?? null;
    if (on && (mv === null || !mv.pause)) return;
    scenePaused = on;
    applyPause();
    if (on) {
      if (mv!.pauseScreen !== undefined && uiLayer !== null) uiLayer.showScreen(mv!.pauseScreen);
      else enginePause(() => setScenePause(false))?.show();
    } else {
      uiLayer?.showScreen(null);
      pausePanel?.hide();
    }
  };
  /** The game shell over this runtime (its seams: the engine pause, UI events, project saves, the UI layer). */
  const makeShell = (rt: Runtime): ShellController =>
    createShellController({
      shell: config.shell!,
      showScreen: (docId) => uiLayer?.showScreen(docId),
      setHud: (ids) => uiLayer?.setHud(ids),
      setPaused: (on) => {
        scenePaused = on;
        applyPause();
      },
      setHold: (on) => {
        if (on === screenHeld) return;
        screenHeld = on;
        const r = rt.queueUiEvent?.({ kind: 'hold', doc: '', widget: '', name: '', value: on });
        if (r !== undefined && r.ok === false) console.warn('[game-host] screen hold refused:', r.error.message);
      },
      restart: restartGame,
      sceneOp: (op, sceneId) => queueSceneOp(rt, op, sceneId),
      startScenes: (config.snapshot.scenes ?? []).filter((r) => r.start).map((r) => r.sceneId),
      goToScene: (index, cause) => {
        const r = rt.queueUiEvent?.({ kind: 'scene', doc: '', widget: '', name: cause, value: index });
        if (r !== undefined && r.ok === false) console.warn('[game-host] scene move refused:', r.error.message);
      },
      listedScene: () => rt.listedSceneIndex?.() ?? -1,
      saves: shellSaves(() => projectSaves, saveSchema, rt),
      pauseAllowed: () => {
        const mv = rt.modeView?.() ?? null;
        return mv === null || mv.pause;
      },
      modePauseScreen: () => rt.modeView?.()?.pauseScreen,
      pausePanel: () => enginePause(() => shellCtl?.engine({ do: 'engine', action: 'resume' })),
      setVolume: (bus, value) => config.audio.setVolume?.(bus, value),
      setQuality: (q) => void config.setQuality?.(q),
      ...(config.qualityLevels !== undefined ? { qualityLevels: config.qualityLevels } : {}),
      frameRateCap: () => rt.frameRateCap?.() ?? null,
      setFrameRateCap: (fps) => void rt.setFrameRateCap?.(fps),
      padStyle,
      ...(config.saveStorage !== undefined ? { storage: config.saveStorage } : {}),
      namespace: saveNamespace,
      prompts: () => prompts.text(),
      ...(hostDom !== null ? { dom: hostDom } : {}),
      container: config.container,
      canQuit: quitCtl.canQuit, quit: () => void quitCtl.request(), onQuitRefused: () => quitCtl.refuse(),
      log: (message) => console.warn(`[game-host] ${message}`),
    });

  /** A project UI document's engine action in a game without a shell. */
  const sceneEngineAction = (a: { readonly action: string; readonly scene?: string }): void =>
    runSceneEngineAction(a, { setPaused: setScenePause, restart: sceneRestart, sceneOp: (op, sceneId) => queueSceneOp(runtime, op, sceneId), quit: () => void quitCtl.request() });
  /** A project UI document's engine action. */
  const uiEngineAction: UiLayerDeps['engineAction'] = (a) => {
    // Rebinding from project UI (the same bindings API as scripts and the settings screen).
    if (a.action === 'rebind' || a.action === 'cancelRebind' || a.action === 'resetBindings') {
      if (bindings === null) return;
      const ex = a as { input?: string; device?: 'keyboardMouse' | 'gamepad'; index?: number; part?: 'negative'; policy?: 'swap' };
      if (a.action === 'cancelRebind') bindings.cancel();
      else if (a.action === 'resetBindings') bindings.reset(ex.input);
      else if (ex.input !== undefined) bindings.listen(ex.input, { ...(ex.device !== undefined ? { device: ex.device } : {}), ...(ex.index !== undefined ? { index: ex.index } : {}), ...(ex.part !== undefined ? { part: ex.part } : {}), ...(ex.policy !== undefined ? { policy: ex.policy } : {}) });
    } else if (a.action === 'mute' || a.action === 'unmute') void control(a.action);
    else if (a.action === 'online') {
      if (onlineMenu !== null) onlineMenu.show();
      else console.warn('[game-host] the online action has nothing to open here: the game is not played online, or not from this page');
    }
    // A game without a shell has the engine pause (with modes) and the restart.
    else if (shellCtl !== null) shellCtl.engine(a);
    else sceneEngineAction(a);
  };
  /** Hand the game's scene requests to the wrapper's loader. */
  const sceneLoader = config.scenes !== undefined ? config.scenes.load : config.loadScene;
  const serviceSceneRequests = (rt: Runtime): void => {
    const requests = rt.takeSceneRequests?.() ?? [];
    for (const req of requests) {
      if (sceneLoader === undefined) {
        rt.provideScene?.(req.sceneId, { ok: false, message: 'this game page cannot load scenes' });
        continue;
      }
      void sceneLoader(req.sceneId).then(
        (entities) => {
          if (!disposed && runtime === rt) rt.provideScene?.(req.sceneId, { ok: true, entities });
        },
        (error: unknown) => {
          if (!disposed && runtime === rt) rt.provideScene?.(req.sceneId, { ok: false, message: error instanceof Error ? error.message : String(error) });
        },
      );
    }
  };

  /** Name the scenes to read ahead whenever the scene set, the listed scene or the doors near the camera change. */
  const readAhead = createReadAhead(config.scenes, config.shell?.scenes);
  const serviceReadAhead = (rt: Runtime): void => readAhead.service(rt);

  /** One entity's interpolated transform into `out` (the allocation-free read when the runtime has it). */
  const playerAt = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const sourceAt = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const readTransform = (rt: Runtime, id: string, out: { position: number[]; rotation: number[]; scale: number[] }): boolean => {
    if (rt.readInterpolated !== undefined) return rt.readInterpolated(id, out.position, out.rotation, out.scale);
    const st = rt.getInterpolatedState();
    const t = st.ok ? st.state.transforms.find((x) => x.id === id) : undefined;
    if (t === undefined) return false;
    for (let k = 0; k < 3; k += 1) out.position[k] = t.position[k]!;
    for (let k = 0; k < 4; k += 1) out.rotation[k] = t.rotation[k]!;
    for (let k = 0; k < 3; k += 1) out.scale[k] = t.scale[k]!;
    return true;
  };

  let hostDom: HostDom | null = null;
  /** The letterbox bars and the fade over the picture. */
  const overlays = new HostOverlays({ dom: () => hostDom, container: config.container, adapter: () => adapter });
  /** The pointer and cursor as an observer sees them, and the objects scripts hid. */
  const inputObservation = (rt: Runtime): GameHostInputObservation => {
    const p = rt.readPointer?.() ?? null;
    const cursor = config.input.cursorState?.();
    const hidden = rt.hiddenEntities?.();
    return {
      ...(p !== null ? { pointer: { x: p.x, y: p.y, buttons: p.buttons ?? 0, over: p.over !== false, locked: p.locked === true, ...(p.overUi === true ? { overUi: true } : {}) } } : {}),
      ...(cursor !== undefined ? { cursor: { mode: cursor.mode, locked: cursor.locked, hidden: cursor.hidden } } : {}),
      ...(hidden !== undefined && hidden.size > 0 ? { hidden: [...hidden].sort().slice(0, 64) } : {}),
      ...(bindings !== null ? { inputBindings: bindings.observe() } : {}),
    };
  };

  /** The rebind timeout, the device used last and the scripts' binding requests (after each frame). */
  const serviceBindings = (rt: Runtime): void => {
    const taken = rt.takeBindingRequests?.();
    if (bindings === null) return;
    bindings.tick();
    if (taken === undefined) return;
    if (taken.requests.length > 0) bindings.handle(taken.requests);
    if (taken.dropped > 0) console.warn(`[game-host] ${taken.dropped} binding request(s) dropped: at most 8 a step`);
  };

  /** The timelines as observers see them (once one played). */
  const timelineObservation = (rt: Runtime): { timeline?: import('@thirdlight/runtime').TimelineView } => {
    const v = rt.timelineView?.() ?? null;
    return v === null ? {} : { timeline: v };
  };

  const hostFrame = (): void => {
    if (disposed || !mounted || runtime === null) return;
    hostStats.begin();
    // The quality level drawn may cap the frames (a player's or the game's choice of level changes it any frame).
    runtime.setFrameRateCap?.(adapter?.qualityFrameRateCap?.() ?? null, 'level');
    P.lap(HS.scenes);
    serviceSceneRequests(runtime);
    serviceReadAhead(runtime);
    P.lap(HS.input);
    debugConsole?.frame();
    servicePlayers(runtime);
    serviceBindings(runtime);
    ui?.frame();
    // (1) The menu/control channel — serviced BETWEEN frames, never on a tick. What it asks for (a restart, a UI
    // event) rides on the next step's input frame.
    const menu: MenuSample = config.input.sampleMenu();
    // A focused project UI document takes the ui edges it uses (navigation, submit, its cancel) first.
    const uiFocus = uiLayer !== null && uiLayer.hasFocus();
    // The game modes (their input maps); a game with modes has the engine pause.
    const modeView = serviceModes(runtime);
    // Read every frame, dropped when nothing takes menu edges: a press belongs to what had the focus when it went down.
    const pressed = config.input.sampleUi?.(shellCtl === null && modeView === null && !uiFocus && onlineMenu === null) ?? { up: false, down: false, left: false, right: false, submit: menu.confirm, cancel: false, pause: false };
    // The online screens over everything take them first; a direction the project's document has no use for leads to their button.
    const edges = onlineMenu?.first(pressed) ?? pressed;
    const left = uiFocus ? uiLayer!.handleEdges(edges) : edges;
    const rest = onlineMenu?.last(left) ?? left;
    // The game shell, or the engine pause of a game with modes, takes what the document left (pause, cancel, the pause panel's navigation).
    if (shellCtl !== null) shellCtl.handleEdges(rest);
    else if (modeView !== null && rest.pause) setScenePause(!scenePaused);
    else if (modeView !== null && pausePanel?.shown === true) pausePanel.handleEdges(rest);
    // A game with no menu of its own has this one.
    else if (modeView === null && rest.pause) onlineMenu?.show();
    onlineMenu?.frame(!onlineButton && pausePanel?.shown !== true && (shellCtl !== null ? shellCtl.screen === 'title' || shellCtl.screen === 'pause' : scenePaused));
    if (menu.mute) {
      const st = config.audio.status();
      void control(st.state === 'ready' && st.muted ? 'unmute' : 'mute');
    }
    P.lap(HS.overlays);
    // (2) The overlays, sounds and the adapter — read from the runtime's
    // published views; no runtime internals, no scene-graph mutation.
    // The live cameras' letterbox, and the fade over the view.
    overlays.frame(runtime);
    // The cursor (free/locked per input map, a script's request; hidden while a gamepad drives).
    maps.cursor(runtime);
    P.lap(HS.host);
    // The simulation's save requests (a thumbnail is drawn now, in this frame; held ones go once it can be).
    if (projectSaves !== null) projectSaves.handle(runtime.takeSaveRequests?.() ?? []);
    // The simulation's problems for the author (Play's Problems; an export has none to show).
    for (const p of runtime.takeProblems?.() ?? []) config.onProblem?.(p.code, p.message);
    // A script quit runs after this step's saves are handed to the save service.
    if (runtime.takeQuitRequest?.() === true) { void quitCtl.request(); return; }
    // Scripts' asset loads and releases; each answer is the next step's input.
    assets.serviceHandles(runtime.takeAssetRequests?.() ?? [], (answer) => {
      const r = disposed || runtime === null ? undefined : runtime.queueAssetAnswer?.(answer);
      if (r !== undefined && !r.ok) console.warn('[game-host] asset answer refused:', r.error.message);
    });
    // The sounds of scripts, event cues, dialogue and timelines (the runtime's audio intent log), the audio
    // sources' loops, and the files the scenes and the running conversation have loaded ahead.
    P.lap(HS.audio);
    hostAudio.frame(runtime);
    P.lap(HS.render);
    drawPicture(adapter, config.onPictureFailed);
    P.lapEnd();
    hostStats.end();
    P.lap(HS.anchors);
    ui?.anchors();
    P.lapEnd();
    // The frame drew the step's scene changes: what lost its last holder in them is freed now
    // (a model unloaded and loaded again in one transition was taken again before this).
    assets.frameDone();
    const counts = adapter?.lastFrame?.();
    pageProfile.frameEnd(counts?.drawCalls ?? 0, counts?.triangles ?? 0);
    watchdog.frameEnded();
  };

  /** The generic play state (the engine pause, a menu or the debugger hold the simulation; a fail-stop ends the run). */
  const playState = (): PlayState => {
    if (disposed) return 'stopped';
    const d = runtime?.getDiagnostics();
    if (d?.ok === true && d.diagnostics.state === 'failed') return 'failed';
    return (runtime?.isPaused === true || scenePaused) && onlineMenu?.playing !== true ? 'paused' : 'running';
  };

  const control = (action: GameControlAction): GameControlResult => {
    if (disposed) return { ok: false, error: { code: 'host_disposed', message: 'the host is disposed' } };
    if (!mounted || runtime === null) {
      return { ok: false, error: { code: 'host_not_mounted', message: 'the host is not mounted' } };
    }
    switch (action) {
      case 'replay': {
        // Replay restarts the game (the pause panel's restart: an input-frame entry, so a recording replays it).
        if (runtime.queueUiEvent === undefined) return { ok: false, error: { code: 'game_command_invalid', reason: 'replay', message: 'this runtime cannot restart' } };
        const q = runtime.queueUiEvent({ kind: 'restart', doc: '', widget: '', name: '' });
        if (q.ok === false) return { ok: false, error: toControlError(q.error) };
        break;
      }
      case 'clearSave':
        if (config.saveStorage !== undefined && config.saveNamespace !== undefined) createSettingsStore(config.saveStorage, config.saveNamespace).clear();
        // And the project save slots.
        void projectSaves?.clear();
        break;
      case 'mute':
        config.audio.setMuted(true);
        break;
      case 'unmute':
        config.audio.setMuted(false);
        break;
    }
    return { ok: true, state: playState(), acceptedAtStep: stepNow(runtime) };
  };

  /**
   * Apply the start options — the start scenes plus the chosen
   * one (loaded) and the spawn or the place the character starts at, a
   * project save, a game mode.
   */
  const applyStart = (rt: Runtime, start: GameStartOptions): GameStartOutcome => {
    const where = startWhere(rt, start);
    if (!where.ok) return where;
    const applied = [...where.applied];
    // A project save document or slot (loaded at the first step).
    if (start.projectSave !== undefined || start.projectSaveSlot !== undefined) {
      if (projectSaves === null) return { ok: false, reason: 'a project save needs a project save schema' };
      if (start.projectSave !== undefined) {
        projectSaves.loadDocument(start.projectSave);
        applied.push('project save');
      } else {
        void projectSaves.loadSlot(start.projectSaveSlot!);
        applied.push(`project save slot ${start.projectSaveSlot!}`);
      }
    }
    // The run started in this mode (the runtime was composed with it).
    if (start.mode !== undefined) {
      const mv = rt.modeView?.() ?? null;
      if (mv === null) applied.push(`mode ${start.mode} (ignored: the game has no modes)`);
      else if (!mv.modes.includes(start.mode)) return { ok: false, reason: `the game has no mode "${start.mode}"` };
      else applied.push(`mode ${start.mode}`);
    }
    if (start.roster !== undefined) applied.push(`${start.roster.length} players`);
    return { ok: true, applied };
  };

  /** Queue one debug command call into the next step's input. */
  const debugCommand = (name: string, args: Readonly<Record<string, number | string | boolean>> = {}): GameControlResult => {
    if (disposed) return { ok: false, error: { code: 'host_disposed', message: 'the host is disposed' } };
    if (!mounted || runtime === null) return { ok: false, error: { code: 'host_not_mounted', message: 'the host is not mounted' } };
    if (typeof runtime.queueDebugCommand !== 'function') return { ok: false, error: { code: 'game_command_invalid', reason: 'debug_command', message: 'this game has no debug commands' } };
    const r = runtime.queueDebugCommand({ name, args });
    if (!r.ok) return { ok: false, error: toControlError(r.error) };
    return { ok: true, state: playState(), acceptedAtStep: stepNow(runtime) };
  };

  const mount = (): { ok: true } | { ok: false; error: GameControlError } => {
    if (disposed) return { ok: false, error: { code: 'host_disposed', message: 'the host is disposed' } };
    if (mounted) return { ok: false, error: { code: 'host_already_mounted', message: 'the host is already mounted (dispose before remounting)' } };
    if (configError.reason === 'config' && configError.message !== 'invalid game host config') {
      return { ok: false, error: configError };
    }
    const snapshot = config.snapshot;
    // The simulation runs where the wrapper chose — composed here
    // in this page, or in a worker (the factory hands over its mirror runtime,
    // composed by the worker with the same `composeGameRuntime`).
    let composed: { ok: true; runtime: Runtime } | { ok: false; error: GameControlError };
    if (config.runtimeFactory !== undefined) {
      composed = config.runtimeFactory(hostFrame);
    } else {
      composed = composeGameRuntime({
        snapshot,
        settings: config.settings,
        ...(config.physics !== undefined ? { physics: config.physics } : {}),
        ...(config.behaviorModules !== undefined ? { behaviorModules: config.behaviorModules } : {}),
        ...(config.modules !== undefined ? { modules: config.modules } : {}),
        ...(config.moduleSpecs !== undefined ? { moduleSpecs: config.moduleSpecs } : {}),
        actions: config.input,
        onFrame: hostFrame,
        ...(config.variables !== undefined ? { variables: config.variables } : {}), ...(config.voxels !== undefined ? { voxels: config.voxels } : {}), ...(config.net !== undefined ? { net: config.net } : {}), ...(config.online?.setup !== undefined ? { online: config.online.setup } : {}),
        ...(saveSchema !== undefined ? { projectSettings: readProjectSettings(saveSchema, config.saveStorage, saveNamespace) } : {}),
        ...(config.start?.mode !== undefined ? { startMode: config.start.mode } : {}), ...(config.start?.roster !== undefined ? { roster: config.start.roster } : {}), ...(config.system !== undefined ? { system: config.system } : {}), ...(quitCtl.canQuit ? { canQuit: true } : {}),
      });
    }
    if (!composed.ok) return composed;
    const res = { runtime: composed.runtime };
    runtime = res.runtime;

    adapter = config.adapter(res.runtime);
    if (adapter !== null && (typeof adapter.renderFrame !== 'function' || typeof adapter.dispose !== 'function')) {
      adapter = null; // a malformed factory result degrades to headless (the game keeps playing)
    }

    // The page's profile reads this host's stats and adapter.
    pageProfile.attach({ stats: () => hostStats.snapshot(), diagnostics: () => adapter?.diagnostics?.(), gpuPasses: () => adapter?.gpuPasses?.() ?? null, gpuMeasure: () => adapter?.gpuMeasure?.() ?? null });
    // The document the overlays (letterbox bars, fade, UI documents) are made in.
    hostDom = config.document ?? (globalThis as { document?: HostDom }).document ?? null;
    const dom: HostDom = hostDom ?? { createElement: () => { throw new Error('no document available for the overlays'); } };
    profileViews = hostDom !== null ? hostProfileViews({ dom: hostDom, container: config.container, settings: config.settings, buildId: config.buildId, adapter: () => adapter, pacing: () => runtime?.framePacing?.() ?? null }) : null;
    if (config.debugConsole === true) {
      const rt0 = res.runtime;
      debugConsole = createDebugConsole({
        dom,
        container: config.container,
        state: () => rt0.debugCommandState?.() ?? null,
        run: (name, args) => {
          const r = debugCommand(name, args);
          return r.ok ? { ok: true } : { ok: false, message: r.error.message };
        },
        ...(config.focusGame !== undefined ? { focusGame: config.focusGame } : {}),
      });
    }

    // Project saves — the page owns the slots; the simulation gets the list and answers as input.
    if (saveSchema !== undefined) {
      projectSaves = startHostSaves({
        schema: saveSchema,
        runtime: res.runtime,
        namespace: saveNamespace,
        ...(config.projectSaveBackend !== undefined ? { backend: config.projectSaveBackend } : {}),
        ...(config.deviceStorage !== undefined ? { device: config.deviceStorage } : {}),
        ...(config.saveStorage !== undefined ? { settingsStorage: config.saveStorage } : {}),
        captureThumbnail: (w, h, type, q) => adapter?.captureThumbnail?.(w, h, type, q) ?? null,
        pictureWaits: () => adapter?.rendererStarting?.() === true,
        ...(config.setQuality !== undefined ? { setQuality: config.setQuality } : {}),
        ...(config.audio.setVolume !== undefined ? { setVolume: (bus: SettingsVolumeBinding, v: number) => config.audio.setVolume?.(bus, v) } : {}),
        setFrameRateCap: (fps) => void res.runtime.setFrameRateCap?.(fps),
        setRenderSettings: (s) => adapter?.setRenderSettings?.(s), setTextureMemory: (scale) => adapter?.setTextureMemory?.(scale),
        setPadStyle: padStyle.set,
        disposed: () => disposed,
      });
    }
    // The player's bindings (saved per profile).
    if (config.inputConfig !== undefined) {
      bindings = createInputBindings({
        defaults: config.inputConfig,
        input: config.input,
        ...(config.saveStorage !== undefined && config.saveNamespace !== undefined ? { store: createSettingsStore(config.saveStorage, config.saveNamespace) } : {}),
        onChange: (c) => {
          promptInput = c as InputConfigLike;
        },
        imageUrl: (assetId: string) => assets.glyphImageUrl(assetId),
      });
      padStyle.attach(bindings);
    }

    // What a UI layer draws with: the project's own, and the engine's online screens'.
    const drawn = {
      ...(config.ui?.themes !== undefined ? { themes: config.ui.themes } : {}),
      ...(config.assetPaths !== undefined ? { assetPaths: config.assetPaths } : {}),
      ...(config.lookupAsset !== undefined ? { lookupPath: (assetId: string) => config.lookupAsset!(assetId).then((r) => r?.path) } : {}),
      readArtifact: config.readArtifact,
      resources: assets.resources,
      ...padKeyboardInput(config.input, config.focusGame, padStyle),
      ...(config.onProblem !== undefined ? { problem: config.onProblem } : {}),
      // Widgets' click, hover and focus sounds, on the menu-sound bus (the player's UI volume).
      playSound: (assetId: string) => void config.audio.playSound?.(assetId, 1, 'ui'),
    };
    // The project UI.
    ui = createHostUi({
      config,
      dom: hostDom,
      runtime: res.runtime,
      adapter: () => adapter,
      bindings,
      maps,
      prompts,
      drawn,
      saves: () => projectSaves,
      engineAction: uiEngineAction,
      flow: () => {
        const rtNow = runtime;
        return {
          ...(shellCtl !== null ? { shell: shellCtl.values() } : {}),
          counters: rtNow?.gameCounters?.().counters ?? {},
          // Scene loading for a loading screen (`$flow.scenes.loading`, `.transition`).
          ...(rtNow?.sceneLoadingView !== undefined ? { scenes: sceneFlowValues(rtNow) } : {}),
          health: rtNow?.healthsView?.() ?? {},
          // The engine's frame statistics (once per stats window).
          stats: hostStats.snapshot() ?? ENGINE_STATS_NONE,
        };
      },
    });
    uiLayer = ui.layer;
    ui.tellViews();
    // The game shell (a title, pause, settings, controls, save/load screens and the HUD as UI documents).
    if (config.shell !== undefined) shellCtl = makeShell(res.runtime);
    if (res.runtime.online != null) config.online?.started?.(res.runtime.online);
    onlineButton = opensOnline(config.ui?.documents ?? []);
    if (hostDom !== null) {
      onlineMenu = createHostOnline(config.online, {
        dom: hostDom,
        container: config.container,
        drawn,
        runtime: () => runtime,
        turned: applyPause,
        entered: () => {
          if (shellCtl !== null) shellCtl.engine({ do: 'engine', action: 'resume' });
          else setScenePause(false);
          applyPause();
        },
        over: () => {
          if (shellCtl !== null) shellCtl.start();
          else setScenePause(false);
          applyPause();
        },
      });
      if (onlineMenu !== null) applyPause();
    }
    mounted = true;
    watchdog.start();
    // The project's preloaded sounds are read now, after the mount (the scenes' as they load).
    hostAudio.start();
    if (config.start !== undefined) startOutcome = applyStart(res.runtime, config.start);
    // A start given by a test or the debugger begins in play (no title).
    shellCtl?.start(config.start !== undefined);
    return { ok: true };
  };

  /** The game modes, the engine pause and its panel (a project with modes). */
  const modeObservation = (rt: Runtime): { mode?: ModeView; paused?: boolean; pausePanel?: { focus: PausePanel['focus'] } } => {
    const mv = rt.modeView?.() ?? null;
    if (mv === null) return {};
    return { mode: mv, paused: scenePaused, ...(pausePanel?.shown === true ? { pausePanel: { focus: pausePanel.focus } } : {}) };
  };

  /** The environment blend, once a script changed it or the active scene changed (weights by key: '' the base look, a preset id, a patched preset's key). */


  const observe = ():
    | { ok: true; observation: GameHostObservation }
    | { ok: false; error: GameControlError } => {
    if (disposed) return { ok: false, error: { code: 'host_disposed', message: 'the host is disposed' } };
    if (!mounted || runtime === null) return { ok: false, error: { code: 'host_not_mounted', message: 'the host is not mounted' } };
    const snap = config.snapshot;
    const d = runtime.getDiagnostics();
    const failure = d.ok ? failureOf(d.diagnostics) : undefined;
    return {
      ok: true,
      observation: {
        snapshotId: snap.snapshotId,
        buildId: config.buildId,
        stepIndex: d.ok ? d.diagnostics.stepIndex : 0,
        simTime: d.ok ? d.diagnostics.simTime : 0,
        state: playState(),
        ...(failure !== undefined ? { error: failure } : {}),
        sound: mapSoundStatus(config.audio),
        inputMode: 'physical',
        ...playersObservation(snap, runtime),
        ...scenesObservation(runtime, config.scenes),
        ...(hostAudio.hasLoops() && config.audio.loops !== undefined ? { loops: config.audio.loops() } : {}),
        ...cameraObservation(runtime),
        ...viewsObservation(runtime, adapter?.pictureParts?.() ?? null, pageUiView()),
        ...environmentObservation(runtime),
        ...audioObservation(),
        ...socketsObservation(runtime, config.snapshot.scene.entities as readonly { id: string; parentId?: string }[]),
        ...savesObservation(),
        ...(uiLayer !== null ? { ui: uiLayer.observe() } : {}),
        ...dialogueObservation(runtime),
        ...inputObservation(runtime),
        ...modeObservation(runtime),
        ...timelineObservation(runtime),
        ...(shellCtl !== null ? { shell: shellCtl.observe(), paused: scenePaused } : {}),
        ...countersAndHealth(runtime),
        resources: assets.observe(),
      },
    };
  };

  /** The named counters and every object's health (bounded; absent while empty). */

  /** The Web Audio graph, once scripts used audio or a positional loop plays. */
  const audioObservation = (): { audio?: AudioObservation } => {
    const a = config.audio.observeAudio?.() ?? null;
    return a === null ? {} : { audio: a };
  };

  const scene = (op: 'load' | 'unload', sceneId: string): { ok: true } | { ok: false; error: GameControlError } => {
    if (disposed) return { ok: false, error: { code: 'host_disposed', message: 'the host is disposed' } };
    if (!mounted || runtime === null) return { ok: false, error: { code: 'host_not_mounted', message: 'the host is not mounted' } };
    if (typeof runtime.requestScene !== 'function') return { ok: false, error: { code: 'scene_invalid', message: 'this runtime has no scene set' } };
    const res = runtime.requestScene(op, sceneId);
    if (res.ok === false) return { ok: false, error: toControlError(res.error) };
    return { ok: true };
  };

  const dispose = (): void => {
    if (disposed) return; // idempotent (`dispose(): void`)
    disposed = true;
    mounted = false;
    watchdog.stop();
    // The runtime owns the frame driver: stop (cancels it) then dispose.
    // Both are no-ops/errors (never throws) when the driver is already
    // cancelled or the runtime failed.
    if (!quitCtl.quitting && runtime !== null) {
      const rt = runtime;
      // The last steps' save requests and problems are carried out, not dropped: those the host has not
      // taken yet now, and a simulation worker's last frame (it can land after the stop) when it lands
      // (its saves then go without a picture: the view is gone).
      const saves = projectSaves;
      const finish = (): void => {
        saves?.handle(rt.takeSaveRequests?.() ?? []);
        for (const p of rt.takeProblems?.() ?? []) config.onProblem?.(p.code, p.message);
      };
      try {
        rt.stop();
        finish();
        void rt.settled?.().then(finish, () => undefined);
        rt.dispose();
      } catch {
        // The runtime is fail-stopped either way; the host drops its seam.
      }
      runtime = null;
    }
    // What this host started on the wrapper-owned audio owner stops with it (loops, script sounds, holds).
    hostAudio.dispose();
    debugConsole?.dispose();
    debugConsole = null;
    profileViews?.dispose();
    profileViews = null;
    bindings?.dispose();
    // Scripts' handles still open when the play ends are let go and reported.
    const open = assets.dispose();
    if (open.length > 0) console.warn(`[game-host] ${open.length} asset handle(s) were not released when the play ended: ${open.slice(0, 8).map((h) => `${h.handle} "${h.key}"`).join(', ')}`);
    uiLayer?.dispose();
    [ui, uiLayer] = [null, null];
    onlineMenu?.dispose();
    onlineMenu = null;
    shellCtl?.dispose();
    shellCtl = null;
    pausePanel?.dispose();
    pausePanel = null;
    maps.dispose();
    overlays.dispose();
    if (adapter !== null) {
      try {
        adapter.dispose(); // the host-CREATED adapter (the wrapper's canvas survives)
      } catch {
        // A failed adapter dispose is bounded: the renderer is gone with
        // the runtime anyway.
      }
      adapter = null;
    }
    // The injected input owner and audio owner are WRAPPER-owned: the host
    // does not dispose them (a new host on the same snapshot reuses them).
    // Its loops and music were stopped above; residual cues end on their own; the wrapper's final dispose closes the context.
  };

  const pointerArea = (): PointerArea => pointerAreaOf(adapter?.pictureParts?.() ?? null, pageUiView());
  /** The engine pause panel's targets (keys `pause:<which>`), then the project UI's, as the pointer is measured. */
  const uiHitTargets = (): readonly UiHitTarget[] => {
    const vp = pageUiView();
    const panel = pausePanel?.shown === true ? pausePanel.hitTargets(vp).map((t) => ({ key: `pause:${t.key}`, rect: t.rect })) : [];
    const layer = uiLayer?.hitTargets() ?? [];
    const online = onlineMenu?.hitTargets() ?? [];
    return asPointed(panel.length + online.length === 0 ? layer : [...online, ...panel, ...layer], pointerArea());
  };
  const clickUi = (key: string): boolean => {
    if (quitCtl.quitting) return false;
    if (key.startsWith('pause:')) return pausePanel?.click(key.slice('pause:'.length)) ?? false;
    return onlineMenu?.click(key) ?? uiLayer?.click(key) ?? false;
  };
  config.input.setUiHitTest?.((x, y) => hitUiTargets(uiHitTargets(), x, y) !== null);

  return {
    mount,
    control,
    observe,
    dispose,
    scene,
    debugCommand,
    setQuality: (level: string): GameControlResult => {
      if (disposed) return { ok: false, error: { code: 'host_disposed', message: 'the host is disposed' } };
      if (!mounted || runtime === null) return { ok: false, error: { code: 'host_not_mounted', message: 'the host is not mounted' } };
      if (config.setQuality?.(level) !== true) return { ok: false, error: { code: 'game_command_invalid', reason: 'quality_level', message: `the project has no quality level "${level}"${config.qualityLevels !== undefined ? ` (its levels: ${config.qualityLevels.ids.join(', ')})` : ''}` } };
      return { ok: true, state: playState(), acceptedAtStep: stepNow(runtime) };
    },
    uiHitTargets,
    clickUi,
    typeUi: (text: string) => (quitCtl.quitting ? false : (uiLayer?.typeText(text) ?? false)),
    pointerUi: (phase: 'down' | 'move' | 'up', x: number, y: number) => (quitCtl.quitting ? undefined : uiLayer?.pointer(phase, ...pointedAt(x, y, pointerArea()))),
    playState,
    uiElements: (max?: number) => uiLayer?.elements(max) ?? [],
    uiFontRules: () => uiLayer?.fontRules() ?? Promise.resolve(''),
    frameStats: () => hostStats.snapshot(),
    watchdog: () => watchdog.diagnostics(),
    quit: () => quitCtl.request(),
    app: () => quitCtl.stats(),
    profile: (after) => pageProfile.read(after), measureGpu: (o) => pageProfile.measureGpu(o), gpuMeasureState: () => pageProfile.gpuState(), cancelGpuMeasure: () => pageProfile.cancelGpu(),
    get statsOverlay(): StatsOverlay | null {
      return profileViews?.overlay ?? null;
    },
    get debugConsole(): DebugConsole | null {
      return debugConsole;
    },
    get projectSaves(): ProjectSaveService | null {
      return projectSaves;
    },
    get bindings(): InputBindingsController | null {
      return bindings;
    },
    get startOutcome(): GameStartOutcome | null {
      return startOutcome;
    },
    get runtime(): Runtime {
      if (runtime === null) {
        throw new Error('the host has no runtime (mount first; after dispose the seam is gone)');
      }
      return runtime;
    },
  };
}

/** One manifest behavior row (runtime-content manifest v2 `behaviors[]`). */
export interface ManifestBehaviorRow {
  readonly behaviorId: string;
  readonly sourceDigest: string;
  readonly manifestDigest: string;
  readonly outputDigest: string;
  readonly declaration: unknown;
  readonly ownedTransforms?: readonly string[];
  readonly requiredModules?: readonly string[];
  readonly path: string;
}

/**
 * Link a manifest's compiled behaviors as runtime modules. `load` imports one
 * behavior module by its manifest path (the caller owns the fetch/import, so
 * the host stays fetch-free).
 */
export async function linkBehaviorModules(
  rows: readonly ManifestBehaviorRow[],
  enginePins: readonly { id: string; version: string; apiVersion: number }[],
  load: (path: string) => Promise<unknown>,
): Promise<SimulationModuleSpec[]> {
  const specs: SimulationModuleSpec[] = [];
  for (const row of rows) {
    const namespace = await load(row.path);
    const spec = createBehaviorModuleSpec({
      declaration: row.declaration as never,
      artifact: {
        behaviorId: row.behaviorId,
        sourceDigest: row.sourceDigest,
        manifestDigest: row.manifestDigest,
        outputDigest: row.outputDigest,
        ownedTransforms: row.ownedTransforms ?? [],
        requiredModules: row.requiredModules ?? [],
        enginePins,
        namespace: namespace as never,
      },
    });
    if (spec.id !== behaviorModuleId(row.behaviorId)) throw new Error(`behavior ${row.behaviorId} produced module ${spec.id}`);
    specs.push(spec);
  }
  return specs;
}

