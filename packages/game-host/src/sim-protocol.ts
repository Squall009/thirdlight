/**
 * The messages between the page and the simulation worker.
 *
 * The worker owns the deterministic simulation (runtime, physics, gameplay
 * blocks, animators, timers, spawns, scripts); the page owns input, audio, the
 * DOM (project UI, the game shell) and rendering. Everything crosses as structured-clone
 * data; per-frame transforms go as a transferred `Float64Array` (a full array
 * or the changed entities only), or through a `SharedArrayBuffer` when the page
 * is cross-origin isolated. Environment-agnostic: a browser Worker and a Node
 * worker_threads Worker carry the same messages (`SimEndpoint`).
 */
import type {
  EngineStatsReport,
  ActionFrame,
  AudioCommand,
  AnimatorPose,
  ArrivalTarget,
  GameView,
  DebugCommandCall,
  DebugCommandState,
  DecalRequest,
  EffectRequest,
  LoadedSceneBatch,
  PointerSample,
  GameplaySettings,
  RuntimeDiagnostics,
  RuntimeSnapshot,
  UiEventRecord,
  UiOutput,
  ModeView,
  OnlineView,
  PlayerView,
  RosterEntry,
} from '@thirdlight/runtime';
import type { PadStyle } from '@thirdlight/project-model';
import type { PackedProfile, ResidentReading } from '@thirdlight/shared';
import type { FarSeenWire, PoolQueues } from '@thirdlight/voxel';
import type { ManifestBehaviorRow } from './host';
import type { HostingAsk, OnlineAsk, OnlineInit } from './online-wire';
import type { RelayEffect, RelayTestFrame } from './relay-input';
import type { ViewFrame } from './sim-views';
import type { UiHitTarget } from './ui-hit';

/** A scene's resolved entities (as the runtime loads them). */
export type SceneEntities = LoadedSceneBatch['entities'];

/** One side of the worker channel (browser `Worker`/`self`, Node `Worker`/`parentPort`). */
export interface SimEndpoint {
  post(message: unknown, transfer?: readonly unknown[]): void;
  listen(onMessage: (message: unknown) => void): void;
}

/** The page's end also owns the worker's lifetime. */
export interface SimWorkerHandle extends SimEndpoint {
  terminate(): void;
  /** The worker could not load or crashed (a script error, a blocked URL). */
  onError?(handler: (message: string) => void): void;
}

/** Floats per transform: position 3, rotation 4, scale 3. */
export const TRANSFORM_STRIDE = 10;
/**
 * Floats per entity in the frame's transform arrays: its last two finished
 * steps, the transform before the last step then after it. The page blends
 * them by its own clock while the worker computes the next frame.
 */
export const STEP_PAIR_STRIDE = 2 * TRANSFORM_STRIDE;
/** Floats per camera pose: position 3, rotation 4, fovY, near, far, letterbox. */
export const CAMERA_POSE_FLOATS = 11;

/** The physics memory cap (an entry of the memory budget table). */
export { PHYSICS_MEMORY_CAP_BYTES } from '@thirdlight/runtime';

/** Main → worker: compose the simulation. */
export interface SimInitMessage {
  readonly t: 'init';
  readonly snapshot: RuntimeSnapshot;
  readonly settings: GameplaySettings;
  /** The physics init config (plain data; the worker creates the port). Null: no physics (scene mode). */
  readonly physics: unknown;
  readonly modules?: readonly string[];
  /** The compiled behaviors: the manifest rows and, per row path, the URL the worker imports. */
  readonly behaviors: { readonly rows: readonly ManifestBehaviorRow[]; readonly urls: Readonly<Record<string, string>>; readonly enginePins: readonly { id: string; version: string; apiVersion: number }[] };
  /** A recorded input (per step): the simulation replays it exactly; no live input. */
  readonly replay?: readonly ActionFrame[];
  /** Report a digest of every executed step's committed state (determinism checks). */
  readonly digestSteps?: boolean;
  /** Transforms through shared memory (only when the page is cross-origin isolated). */
  readonly shared?: boolean;
  readonly memoryCapBytes?: number;
  /** Script variables injected at the start (ctx.save from step 0). */
  readonly variables?: Readonly<Record<string, unknown>>;
  /** The game mode runs start in (a Play start option). */
  readonly startMode?: string;
  /** Who is in the game when it starts (absent: as many at this machine as the project's player settings say). */
  readonly roster?: readonly RosterEntry[];
  /** The stored project settings document. */
  readonly projectSettings?: Readonly<Record<string, unknown>>;
  /**
   * The player's browser and system families (`ctx.system`): the page's own in an export, a replay's recorded ones;
   * absent: `other` for both. The user-agent string never crosses.
   */
  readonly system?: import('@thirdlight/shared').SystemFamilies;
  /** Whether this build can quit itself (`ctx.app.canQuit`): true only on the desktop shell's origin outside Play. */
  readonly canQuit?: boolean;
  /** The network endpoints' addresses where the game runs, by id, and the player-chosen ones: the worker opens `ctx.net`'s sockets itself. */
  readonly net?: import('./net-host').NetHostConfig & { readonly link?: import('@thirdlight/runtime').NetLinkConditions };
  /** The game can be played online (absent: on one machine only): the worker opens the sockets of its sessions. */
  readonly online?: OnlineInit;
  /**
   * Where the play's voxel worlds are read from (the worker entry's voxel
   * ports open them there) and, in an export, the worlds its build ships;
   * `kits`, the build's voxel kits their derives choose pieces from (the
   * page draws them from the same kits); absent: they stream nothing.
   * `walkFeed`: the page's walk feed when it starts (a reader of its GPU
   * walk from the start: the light volume in the page's query).
   */
  readonly voxels?: { readonly root: string; readonly worlds?: readonly import('@thirdlight/voxel').ShippedVoxelWorld[]; readonly kits?: readonly import('@thirdlight/voxel').PieceKitSource[]; readonly pieceSeed?: number; readonly qualityLevels?: readonly import('@thirdlight/runtime').QualityLevelConfig[]; readonly materials?: import('@thirdlight/runtime').VoxelMaterialSources; readonly cover?: import('@thirdlight/runtime').VoxelCoverTable; readonly fineBricks?: boolean; readonly walkFeed?: number; readonly grids?: readonly { readonly world: string; readonly places: readonly import('@thirdlight/voxel').GridPlacement[] }[]; readonly gridStamp?: import('@thirdlight/voxel').StructureStampRule | null; readonly stampedModels?: readonly string[]; readonly winds?: SceneWinds; readonly detailHeld?: boolean; readonly propCellsLevel?: number };
}

/**
 * The scenes' own winds as the page draws them (each scene's look's, else the project's), what the fluids' waves on
 * the simulation thread read while a scene is active: those the page has read at the start; a scene read later brings
 * its own with its entities (`wind` on the `scene` message).
 */
export interface SceneWinds {
  /** The project environment's wind (null: the engine's default breeze). */
  readonly project: unknown;
  /** A scene's look's wind by scene id (absent: the project's). */
  readonly scenes: Readonly<Record<string, unknown>>;
}

/** Main → worker: one frame (the page's clock and its one input sample). */
export interface SimTickMessage {
  readonly t: 'tick';
  readonly seq: number;
  readonly now: number;
  readonly frame: ActionFrame | null;
  /** A transform buffer the page has finished with (reused by the worker). */
  readonly give?: ArrayBuffer;
  /** Debugging and tests only: the worker busies itself this long before the frame (a slow simulation). */
  readonly delayMs?: number;
  /** The page's UI hit targets when they changed while an input exercise runs. */
  readonly uiTargets?: readonly UiHitTarget[];
}

export type SimCommand =
  | { readonly op: 'setPaused'; readonly paused: boolean }
  | { readonly op: 'requestScene'; readonly sceneOp: 'load' | 'unload'; readonly sceneId: string }
  | { readonly op: 'requestArrival'; readonly sceneId: string; readonly to: ArrivalTarget }
  /** The viewport the view is drawn in (screen↔world projection's aspect). */
  | { readonly op: 'setCameraViewport'; readonly width: number; readonly height: number; readonly view?: string }
  /** The view the UI is drawn over (`ctx.ui.view()`), or one player's part of it. */
  | { readonly op: 'setUiView'; readonly width: number; readonly height: number; readonly pixelRatio: number; readonly player?: number }
  /**
   * The page's frame statistics (`ctx.stats`), once per stats window, with the far field's GPU bytes the page holds to
   * on its machine beside the quality id (absent: the tier's floor; never the machine's figure itself).
   */
  | { readonly op: 'setStats'; readonly stats: EngineStatsReport }
  /** The game's frame-rate cap set on the page (a player's setting, the UI): what `ctx.display` reads. */
  | { readonly op: 'setFrameRateCap'; readonly fps: number | null }
  // A debug command call, queued in the worker's runtime for its next step.
  | { readonly op: 'debugCommand'; readonly call: DebugCommandCall }
  // A storage answer (slot list, outcome, loaded save), queued in the worker's runtime for its next step.
  | { readonly op: 'saveEvent'; readonly event: import('@thirdlight/runtime').SaveEvent }
  // The page's answer to a script's asset load, queued in the worker's runtime for its next step.
  | { readonly op: 'assetAnswer'; readonly answer: import('@thirdlight/runtime').AssetHandleAnswer }
  // The player's save from the game shell (made in the worker now, between steps).
  | { readonly op: 'requestSave'; readonly slot: number; readonly meta?: import('@thirdlight/runtime').SaveMeta }
  /** Splines' made data decoded on the page, by digest: the worker's runtime builds their colliders between steps. */
  | { readonly op: 'splineData'; readonly items: readonly import('@thirdlight/runtime').SplineSimData[] }
  /** A UI event, queued in the worker's runtime for its next sampled frame. */
  | { readonly op: 'uiEvent'; readonly event: UiEventRecord }
  /** A dialogue input, queued in the worker's runtime for its next sampled frame. */
  | { readonly op: 'dialogueInput'; readonly input: import('@thirdlight/runtime').DialogueInputRecord }
  /** Somebody joins, leaves or drives something, queued in the worker's runtime for its next sampled frame. */
  | { readonly op: 'playerEntry'; readonly entry: RosterEntry }
  /** Somebody sits down at this machine (the worker's runtime gives them a number). */
  | { readonly op: 'playerJoin'; readonly name?: string }
  /** Joining, leaving and hosting an online game. */
  | { readonly op: 'online'; readonly what: OnlineAsk }
  | { readonly op: 'stop' };

export type SimQuery =
  | { readonly op: 'raycast'; readonly rays: readonly import('./sim-access').SimRay[] }
  | { readonly op: 'overlap'; readonly shape: import('@thirdlight/runtime').OverlapShape3D; readonly at: import('@thirdlight/runtime').PhysicsVec3 }
  /** What the world does to the sounds the page plays. */
  | { readonly op: 'hear'; readonly ask: import('@thirdlight/runtime').HearAsk }
  | { readonly op: 'behaviorProperties'; readonly entityId: string }
  | { readonly op: 'diagnostics' }
  | { readonly op: 'debug.request'; readonly request: unknown }
  | { readonly op: 'debug.control'; readonly command: 'debugPause' | 'debugResume' | 'debugStep' }
  | { readonly op: 'debug.observation' }
  | { readonly op: 'voxels.observe' }
  | { readonly op: 'net.messages'; readonly limit?: number }
  /** A tool's recording of the steps' frames (see play-recording.ts). */
  | { readonly op: 'recording'; readonly command: 'start' | 'stop'; readonly atRestart?: boolean }
  /** The run digest now and after the last exercise. */
  | { readonly op: 'runDigests' }
  /** Which run the simulation is in, and its step. */
  | { readonly op: 'runNow' };

export type MainToWorker =
  | SimInitMessage
  | SimTickMessage
  | { readonly t: 'cmd'; readonly command: SimCommand }
  | { readonly t: 'scene'; readonly sceneId: string; readonly result: { ok: true; entities: SceneEntities } | { ok: false; message: string }; readonly wind?: unknown }
  | { readonly t: 'relay'; readonly frames: readonly RelayTestFrame[]; readonly uiTargets?: readonly UiHitTarget[]; readonly restart?: boolean; readonly hold?: boolean }
  /** A page frame in which the game is paused while an exercise runs. */
  | { readonly t: 'relay.idle' }
  /** A pad keyboard opened (true) or closed (false) on the page: the exercise's virtual pad types, held out of the frames. */
  | { readonly t: 'relay.hold'; readonly on: boolean }
  /** The player's pad button style: the exercise's virtual pad reports that family. */
  | { readonly t: 'relay.padStyle'; readonly style: PadStyle }
  | { readonly t: 'query'; readonly id: number; readonly query: SimQuery }
  /** The page's GPU bytes of a voxel world's drawn chunks (`[cx, cy, cz, bytes]` repeated) and of its nodes and seams summed, for the world's budget. */
  | { readonly t: 'voxels.drawn'; readonly world: string; readonly bytes: readonly number[]; readonly coarse: number; readonly kits: number }
  /** A round of a voxel world's far field visibility feedback (what the far draws were seen at), for its selection. */
  | { readonly t: 'voxels.farSeen'; readonly world: string; readonly seen: FarSeenWire }
  /** Fine far bricks on or off for every voxel world (off: the page cannot build them, WebGL 2). */
  | { readonly t: 'voxels.fine'; readonly on: boolean }
  /** The page's walk feed for every voxel world (0: nothing reads the page's GPU walk; VoxelPresentation.setWalkFeed). */
  | { readonly t: 'voxels.walk'; readonly feed: number }
  /** The page showed its first picture: the voxel workers take their full count (VoxelWorkerBudget.setArriving). */
  | { readonly t: 'voxels.presented' }
  /** Where the page's see-through subjects stand (world cells, x y z each; its number), for the rooms they are in (VoxelPresentation.setFocus). */
  | { readonly t: 'voxels.focus'; readonly n: number; readonly cells: readonly number[] }
  /** The page's graphics device was lost and another draws now: every voxel world's draws are sent again (VoxelPresentation.again), after an answer with the same number `n`. */
  | { readonly t: 'voxels.again'; readonly n: number }
  /** A voxel world changed while the play runs (the editor's feed): the world's connections read what it names (VoxelPresentation.changed). */
  | { readonly t: 'voxels.changed'; readonly change: import('./voxel-play').PlayVoxelChange }
  /** The page was hidden or shown (`now`: the page's clock, seconds): hidden, the worker drives its own frames at the hidden rate. */
  | { readonly t: 'visibility'; readonly hidden: boolean; readonly now: number }
  | { readonly t: 'dispose' };

/** The loaded scenes as the page mirrors them (entities only for a batch the page does not have yet). */
export interface SceneSetWire {
  readonly revision: number;
  readonly status: Readonly<Record<string, string>>;
  /** Per loaded batch: `pinned` — it holds the camera, player or start spawn, so an unload is refused. */
  readonly batches: readonly { sceneId: string; start: boolean; pinned?: string; entities?: SceneEntities }[];
  /**
   * The live spawned entities in order, each by a token that stays the same
   * while it is the same runtime object (renderers compare the objects); the
   * entity itself only the first time.
   */
  readonly spawned: readonly { readonly k: number; readonly e?: SceneEntities[number] }[];
}

/** What scripts asked of their host in a frame, and how many of it were dropped over the limit. */
export interface Requests<T> {
  readonly requests: readonly T[];
  readonly dropped: number;
}

/** What changed of the transform arrays' rows (`ObjectRows`): some are empty now, and from one on they hold what `ids` says. */
export interface RowsNews {
  /** The rows whose entity went. */
  readonly gone: readonly number[];
  /** From this row on the rows are `ids` and no more: what came, or with it the last ones numbered anew. */
  readonly from: number;
  readonly ids: readonly string[];
}

/** Worker → main: the simulation's state after one frame (unchanged parts omitted). */
export interface FrameState {
  readonly seq: number;
  readonly stepIndex: number;
  readonly simTime: number;
  /** `RuntimeDiagnosticsHead.clockAhead` (absent: 0). */
  readonly ahead?: number;
  /** Where the tick's clock fell between the last two steps (the runtime's interpolation alpha). */
  readonly alpha: number;
  /** Sim seconds per wall second from that tick on (0 while paused, held or stopped): a later draw's alpha. */
  readonly rate: number;
  readonly frameCount: number;
  readonly state: RuntimeDiagnostics['state'];
  readonly paused: boolean;
  readonly debugHeld: boolean;
  /** Which entity is in which row of the transform arrays, where that changed. */
  readonly rows?: RowsNews;
  /** Every row's last two finished steps (`STEP_PAIR_STRIDE` floats each; an empty row's mean nothing). */
  readonly xf?: Float64Array;
  /** Only the rows that moved or came: their indices and values. */
  readonly xfIdx?: Uint32Array;
  readonly xfVal?: Float64Array;
  /** Shared memory: the slot the transforms are in (and the buffer when it was (re)allocated). */
  readonly xfShared?: { readonly slot: number; readonly count: number; readonly slotFloats: number; readonly buffer?: SharedArrayBuffer };
  /**
   * With every transform (`xf` or `xfShared`): the rows whose transform
   * changed since the last frame, those that came among them. Absent there:
   * every one is new (`rows` from the first on). `xfIdx` is its own list.
   */
  readonly xfMoved?: Uint32Array;
  readonly hidden?: readonly string[];
  /** The objects scripts switched off (with their children) when that changed. */
  readonly inactive?: readonly string[];
  /** The light values scripts wrote when they changed (the whole list; [] when cleared). */
  readonly lights?: readonly (readonly [string, import('@thirdlight/runtime').LightOverride])[];
  /** The fog volume values scripts wrote when they changed (the whole list; [] when cleared). */
  readonly fogVolumes?: readonly (readonly [string, import('@thirdlight/runtime').FogVolumeOverride])[];
  /** The interactor values scripts wrote when they changed (the whole list; [] when cleared). */
  readonly interactors?: readonly (readonly [string, import('@thirdlight/runtime').InteractorOverride])[];
  /** How scripts made sprites look when that changed (the whole list; [] when cleared). */
  readonly sprites?: readonly (readonly [string, import('@thirdlight/project-model').SpriteLookOverride])[];
  /** What sprites show, for those that changed: the whole picture, its step alone when only that did, or null for a sprite that is gone. */
  readonly pictures?: readonly (readonly [string, import('@thirdlight/runtime').SpritePicture | number | null])[];
  /** The parts scripts wrote on characters when they changed (the whole list; [] when cleared). */
  readonly parts?: readonly (readonly [string, Readonly<Record<string, import('@thirdlight/project-model').PartSlot>>])[];
  /** The objects' material swaps when they changed (the whole list). */
  readonly swaps?: { readonly entities: readonly (readonly [string, Readonly<Record<string, string>>])[] };
  /** The look overrides when they changed (the whole list; [] when the last one was cleared). */
  readonly looks?: readonly (readonly [string, { readonly emissive?: string; readonly emissiveIntensity?: number; readonly tint?: string }])[];
  /** The animators' poses, for those that changed (null: the object has none any more). */
  readonly poses?: readonly (readonly [string, AnimatorPose | null])[];
  readonly counters?: { counters: Record<string, number>; health: { current: number; max: number } | null };
  /** Every object's health (when it changed; the HUD's `$flow.health`). */
  readonly healths?: Readonly<Record<string, { readonly current: number; readonly max: number }>>;
  /** The shell's scene list entry the run is at (when it changed). */
  readonly listed?: number;
  /** The game's frame-rate cap (when it changed: a script set it; null: none): the page paces its frames by it. */
  readonly frameRateCap?: number | null;
  readonly sceneSet?: SceneSetWire;
  /** The audio intent log's commands (script sound requests). */
  readonly audio?: readonly AudioCommand[];
  readonly effects?: readonly EffectRequest[];
  /** Scripts' decal requests since the last frame (presentation only). */
  readonly decals?: readonly DecalRequest[];
  /** The surfaces of the water that moved since the last frame (`FluidSettle.takeSurfaces`; their buffers are transferred). */
  readonly water?: readonly Float32Array<ArrayBuffer>[];
  /**
   * The resolved camera (virtual cameras), every frame while the game has one:
   * the view at the two steps the transforms are between (`CAMERA_POSE_FLOATS` each:
   * [px, py, pz, qx, qy, qz, qw, fovY, near, far, letterbox], before then after the
   * last step) and the committed view (null: no virtual camera).
   */
  readonly cam?: ViewFrame | null;
  /** Who looks through which view, the main one first, when somebody at this machine came or went. */
  readonly seats?: readonly GameView[];
  /** The further players' views in that order, as `cam` is the first's, every frame while there are any. */
  readonly views?: readonly (ViewFrame | null)[];
  /** Material parameters scripts changed (one change per object, material and parameter). */
  readonly mat?: readonly import('@thirdlight/runtime').MaterialRenderChange[];
  /** The environment preset blend, interpolated with the frame's alpha (when it changed; absent until a script used it). */
  readonly env?: import('@thirdlight/runtime').EnvironmentBlendView | null;
  /** The project UI's changes since the last frame (view-model writes, shown documents, tween/focus commands). */
  readonly ui?: UiOutput;
  /** The game modes (when they changed; null: the project has none). */
  readonly mode?: ModeView | null;
  /** Who plays and what each drives (when that changed). */
  readonly players?: readonly PlayerView[];
  /** With them: who plays at this machine, who has been there longest first. */
  readonly here?: readonly number[];
  /** Where the game stands online (when that changed). */
  readonly online?: OnlineView;
  /** The cursor a script asked for (when it changed; null: the input map decides). */
  readonly cursor?: 'free' | 'locked' | null;
  /** The pointer as of the last step (when it changed; observers). */
  readonly pointer?: PointerSample | null;
  /** The binding requests scripts made in this frame (and how many were dropped over the limit). */
  readonly rb?: Requests<import('@thirdlight/runtime').InputBindingRequest>;
  /** What scripts asked of the players' gamepads in this frame. */
  readonly pads?: Requests<import('@thirdlight/runtime').PadRequest>;
  readonly diag?: RuntimeDiagnostics;
  readonly digests?: readonly string[];
  /** Why the tick was refused; `ended`: the simulation stopped with it, and no step runs any more. */
  readonly tickError?: { readonly code: string; readonly message: string; readonly ended?: true };
  readonly memoryBytes?: number;
  /** The debug commands (registered, applied) when they changed. */
  readonly debugCommands?: DebugCommandState;
  /** The objects riding on sockets (entity, target, node) when that changed. */
  readonly sockets?: readonly { readonly entityId: string; readonly target: string; readonly node: string }[];
  /** The timelines' view (screen fade/letterbox, plays, last events) when it changed. */
  readonly tl?: import('@thirdlight/runtime').TimelineView | null;
  /** Scene loading (the scenes loading, a transition waiting, the last swap) when it changed. */
  readonly sl?: import('@thirdlight/runtime').SceneLoadingView;
  /** The save/load/delete/settings requests scripts made (the page owns storage). */
  readonly saveReq?: readonly import('@thirdlight/runtime').SaveRequest[];
  /** What scripts asked of the page in this frame's steps (`ctx.app`: to quit, to compile the game's shaders). */
  readonly appReq?: import('@thirdlight/runtime').AppRequest;
  /** The asset loads and releases scripts asked for (the page holds the assets). */
  readonly assetReq?: readonly import('@thirdlight/runtime').AssetHandleRequest[];
  /** Problems the simulation raised for the author (one per kind). */
  readonly problems?: readonly { readonly code: string; readonly message: string }[];
}

export type WorkerToMain =
  | { readonly t: 'ready'; readonly state: FrameState; readonly camera: { id: string; fovY: number; near: number; far: number } | null; readonly hasScenes: boolean }
  /** The simulation did not start, or it ended on its own: no step runs any more, and why. */
  | { readonly t: 'failed'; readonly error: { readonly code: string; readonly message: string } }
  /**
   * A tick's frame, with the profiler's frames the worker closed since the last (the tick's own, its steps' and the
   * job workers' spans; the buffer is transferred) and its voxel pools' queues.
   */
  | { readonly t: 'frame'; readonly state: FrameState; readonly profile?: PackedProfile; readonly queues?: PoolQueues; readonly resident?: ResidentReading }
  | { readonly t: 'scene.request'; readonly sceneId: string }
  /** What the game asks of the page's machine as a host of others. */
  | { readonly t: 'online.hosting'; readonly what: HostingAsk }
  | { readonly t: 'relay.done'; readonly from: number; readonly to: number }
  /** A relay step's UI edges or click for the page. */
  | { readonly t: 'relay.effect'; readonly effect: RelayEffect }
  | { readonly t: 'input.reset'; readonly reason?: string }
  | { readonly t: 'query.result'; readonly id: number; readonly result: unknown }
  | { readonly t: 'cmd.error'; readonly op: string; readonly error: { code: string; message: string } }
  | { readonly t: 'log'; readonly level: 'info' | 'warn' | 'error'; readonly message: string }
  /** A voxel world's chunk draws of one streamer task (its buffers transferred): the page replaces them at once. */
  | { readonly t: 'voxels'; readonly batch: import('@thirdlight/voxel').ChunkDrawBatch }
  /** The page's asking `n` is answered: the batches from here on hold every voxel world's draws from the start. */
  | { readonly t: 'voxels.again'; readonly n: number }
  /** The voxel worlds the simulation's ports stream now (opened or opening): the only ones whose changes are sent. */
  | { readonly t: 'voxels.streams'; readonly worlds: readonly string[] }
  | { readonly t: 'disposed' };
