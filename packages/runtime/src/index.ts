/**
 * @thirdlight/runtime — public surface: `instantiateRuntime`,
 * `createSimulationRegistry`, `registerSimulationModule`,
 * types (snapshot, diagnostics, module interfaces), `ERROR_CODES`,
 * `ActionFrame`, `JumpPhase`, `ActionSource`, `createRecordedActionSource`,
 * `SimulationPhase`, `StepContext`, `GameplaySettings`, `PhysicsPort3D`,
 * `PhysicsStepClient`; `ModuleResetContext` and
 * `SIMULATION_PHASE_ORDER`.
 *
 * The play/runtime core (docs/contracts/runtime.md) with the module-set
 * lifecycle:
 *
 * - the runtime snapshot input (strict, re-validated, deep-frozen; v3 and
 *   v4 scenes);
 * - the instantiate/start/stop/dispose lifecycle with a single frame-driver
 *   owner, the `failed` state and fail-stop (no rollback, fresh restart only);
 * - the separate mutable simulation state and the phase-scoped write guard;
 * - fixed-step scheduling with bounded catch-up (120 Hz, MAX_CATCHUP_SECONDS
 *   0.1 of game time per frame, drop-and-resync) and the 12-step settle pre-roll of phase-declaring sets;
 * - the canonical phase order `intent → controller → physics → transform`,
 *   module phase registration, transform-ownership validation, injected
 *   action/physics ports and one action sample per executed step;
 * - the read-only render interpolation policy;
 * - structured diagnostics.
 *
 * Pure core: imports `@thirdlight/project-model`
 * only — no three.js, no physics library, no Node built-ins, no I/O. Runs
 * unmodified in the play-preview bundle, the export bundle, and the Node
 * test harness.
 */
export { ERROR_CODES, SCRIPT_ERROR_PROBLEM, clipMessage, type ErrorCode, type RuntimeError } from './errors';
export {
  JUMP_PHASES,
  MOVE_QUANTUM,
  NEUTRAL_ACTION_SOURCE,
  InputFrameError,
  createRecordedActionSource,
  neutralFrame,
  upgradeActionFrameV1,
  actionAxis,
  actionPhase,
  ACTION_FRAME_VERSION,
  controllerActionsOf,
  quantizeMove,
  validateActionFrame,
  type ActionFrame,
  type ActionValue,
  MAX_FRAME_ACTIONS,
  type ActionSource,
  type ActionSourceDiagnostics,
  type JumpPhase,
  // Pointer samples in the frame.
  POINTER_BUTTON_BITS,
  validatePointerSample,
  validateInputPress,
  type InputPress,
  type PointerSample,
  type TouchSample,
  MAX_TOUCHES,
  // Debug commands on input frames.
  validateDebugCommands,
  validateDebugCommandCall,
  DEBUG_COMMAND_NAME_RE,
  MAX_FRAME_COMMANDS,
  MAX_COMMAND_ARGS,
  MAX_COMMAND_TEXT,
  type DebugCommandArg,
  type DebugCommandCall,
} from './actions';
// Several players: their input in the frame, who is in the game (roster entries, the list they make), one player's own frame.
export { validatePlayerInputs, type PlayerInput } from './player-input';
export { localJoin, localPlayerId, playerNameProblem, validateRoster, validateRosterEntry, MAX_PLAYER_NAME, MAX_ROSTER_ENTRIES, PLAYER_ID_RE, type RosterDriveEntry, type RosterEntry, type RosterJoinEntry, type RosterLeaveEntry } from '@thirdlight/project-model';
export { controllersAtStart, startingPlayers, ONE_PLAYER, PlayerRoster, type PlayerSeat, type RosterLimits } from './player-roster';
export { frameWithInput, mapActions, PlayerFrames } from './player-frames';
export type { PlayersControl, PlayerView } from './runtime-players';
export type { BehaviorPlayer, BehaviorPlayers, BehaviorPlayerUi, PlayerJoinOptions } from './types-players';
// Online play: what a host gives the runtime (sockets, a server's rules) and asks of it.
export { ONLINE_ALONE, type HostingPort, type JoinOptions, type OnlineControl, type OnlineSetup, type OnlineState, type OnlineView } from './online/setup';
export { onlineApi } from './online/api';
export { nobodyAnswers, SESSION_CONNECT_MS, SESSION_NOT_TRIED, type OnlineSeat, type ServerRules, type SessionPort } from './online/session';
export { ONLINE_PATH, type Refusal, type RefusalCode } from './online/messages';
export { ONLINE_ADDRESS_MAX } from './online/entries';
export type { BehaviorOnline, OnlineGameFound, OnlineHosted, OnlineHostOptions, OnlineJoinOptions, OnlineOptionValue } from './types-online';
// The player's bindings, the device in use and rebinding (the frame's input entry, scripts' requests).
export {
  checkRebindOptions,
  glyphOfAction,
  mergeInputStatus,
  validateInputStatus,
  MAX_BINDING_REQUESTS,
  MAX_FRAME_INPUT_EVENTS,
  type GamepadFamily,
  type InputActionStatus,
  type InputBindingConflict,
  type InputBindingDevice,
  type InputBindingPart,
  type InputBindingRequest,
  type InputBindingStatus,
  type InputDeviceKind,
  type InputDeviceStatus,
  type InputGlyph,
  type InputGlyphPart,
  type InputRebindEvent,
  type InputRebindOptions,
  type InputRebindTarget,
  type InputStatusEntry,
  type PlayerDeviceStatus,
  type RebindConflictPolicy,
} from './input-status';
export { PAD_FLAGS } from './input-status';
// The player's gamepad past its buttons and sticks: what scripts have it do, the fingers on its touchpad.
export { padOutputs, padRequestOf, PAD_REQUESTS_MAX, RUMBLE_SECONDS_MAX, TRIGGER_FREQUENCY_MAX, type BehaviorGamepad, type BehaviorTouch, type PadOutput, type PadRequest, type PadTriggerEffect, type PadTriggerSide } from './pad-output';
export {
  type CharacterMoveResultFailure,
  type PhysicsBoundOverrun,
  type PhysicsDiagnostics,
  type PhysicsStepClient,
  // The {x, y} forms of the queries on the caller's plane.
  type RaycastHit,
  type Vec2,
  // The physics port.
  validateCharacterMoveResult3D,
  type CharacterMoveResult3D,
  type PhysicsInitConfig3D,
  type PhysicsPort3D,
  type PhysicsQuat,
  type PhysicsPlane,
  type BodyPlaneChange,
  type RaycastHit3D,
  type SphereHit3D,
  type CharacterState3D,
  type CharacterParkourState,
  type ParkourMove,
  type StaticColliderSpec3D,
  type PhysicsVec3,
  // 3D shapes, kinematic poses, overlap queries and clearance.
  type CharacterClearanceResult3D,
  type ColliderShape3D,
  type KinematicPose3D,
  type OverlapShape3D,
  // 3D queries for scripts (filters by tag and collision layer).
  type PhysicsHit,
  type PhysicsQueryFilter,
  type PhysicsQueryFilter3D,
  // A player character added while the world runs.
  type AddedCharacter3D,
  type CharacterControllerTuning,
  // Loose bodies (they fall, roll and are pushed) and what they do to characters.
  type BodyKnock3D,
  type BodyMeeting3D,
  type Bystander3D,
  type BystanderShove3D,
  type BystanderShoved3D,
  type FluidAt3D,
  type FluidRound3D,
  type CharacterPush3D,
  type LedCharacter3D,
  type LooseBodies3D,
  type LooseBodyMoved,
  type LooseBodySpec3D,
  type LooseBodyState3D,
  type LooseBodyTurn,
  type SolidBodies3D,
} from './ports';
export { DuplicateMoveError, PhaseViolationError } from './guard';
export {
  type CameraInfo,
  type DiagnosticErrorEntry,
  type PlayerCapsule,
  type BehaviorTagQuery,
  type BehaviorSceneControl,
  type BehaviorWorldView,
  type WorldTransformOptions,
  type LoadedSceneBatch,
  type RuntimeSceneRow,
  type SceneLoadOptions,
  type SceneActivateOptions,
  type SceneLoadRequest,
  type SceneLoadingView,
  type ListedScene,
  type SceneTransitionView,
  type SceneSetView,
  type SceneStatus,
  type GameplaySettings,
  type InstantiateConfig,
  type InterpolatedState,
  type InterpolatedTransform,
  type InterpolatedVisitor,
  type StepPairVisitor,
  type ModuleConfig,
  type Character3DQueries,
  type ModuleResetContext,
  type Runtime,
  type RuntimeDiagnostics,
  type RuntimeDiagnosticsHead,
  type RuntimeScene,
  type RuntimeSnapshot,
  type RuntimeSnapshotEntity,
  type RuntimeStateName,
  type SimEntityData,
  type SimState,
  type SimulationModule,
  type SimulationModuleSpec,
  type SimulationPhase,
  type SimulationPhaseModule,
  type SimulationRegistry,
  type StepContext,
  type TransformState,
  SIMULATION_PHASE_ORDER,
} from './types';
export {
  createSimulationRegistry,
  registerSimulationModule,
  validatePhaseList,
} from './registry';
export { interpolateTransformInto } from './interp';
export { cameraBlendOf, interpolateCameraPose, type CameraPoseLike, type DrawnLens } from './camera-brain';
export type { GameView } from './views';
export { DECAL_SPAWN_LIMITS, EFFECT_LIVE_HANDLES, PRESENTATION_MAX_REQUESTS_PER_STEP, effectParametersOf, effectParametersProblem, prefabDecal, type RuntimeEffectParameter, type RuntimeEffectParameters } from './presentation-requests';
export { catchUpSteps, DROP_THROUGH_STEPS, EFFECT_MAX_QUEUED_REQUESTS, MAX_CATCHUP_SECONDS, SETTLE_PREROLL_STEPS, engineTimingSteps } from './runtime';
export { instantiateRuntime } from './runtime-instantiate';
// The per-step budget of 3D script queries; the pointer state the runtime keeps.
export { PHYSICS_QUERY_LIMIT, type HeldPointer } from './runtime';
export {
  BEHAVIOR_MODULE_PREFIX,
  BEHAVIOR_CALLBACKS,
  BEHAVIOR_SELF_OWNER,
  BehaviorHostError,
  BehaviorHostIntentLimit,
  behaviorModuleId,
  clipLogMessage,
  createBehaviorModuleSpec,
  materializeBehaviorValues,
  type BehaviorArtifact,
  type BehaviorContext,
  type BehaviorInstanceInfo,
  type BehaviorPrepareConfig,
  type BehaviorSpec,
  type BehaviorCallbackName,
  type BehaviorEnginePin,
  type BehaviorHostInput,
  type BehaviorLogEntry,
  type BehaviorProperties,
  type BehaviorPropertyView,
  type BehaviorDebugView,
} from './behavior';
export {
  BEHAVIOR_LOG_CODE,
  BEHAVIOR_LOG_LEVELS,
  BehaviorIntentError,
  INTENT_LIMITS,
  emptyIntentSet,
  facingQuaternion,
  normalizedQuaternion,
  validateIntentPhase,
  validateIntentShape,
  validateIntentValue,
  type BehaviorIntent,
  type BehaviorLogLevel,
  type ControlJumpIntent,
  type ControlMoveIntent,
  type CharacterMoveIntent,
  type CharacterPlaceIntent,
  type CharacterEnableIntent,
  type IntentKind,
  type IntentSet,
  type ControllerIntents,
  controllerIntents,
  type IntentTransformWrite,
  type SimulationPhaseName,
  type TransformIntent,
} from './intents';
// Folders and inherited flags (the runtime resolves them at scene
// load; the editor uses the same rules for its viewport and inspector).
export { resolveSnapshotHierarchy } from './snapshot';
export { effectiveEntityFlags, type EffectiveEntityFlags } from '@thirdlight/project-model';
// The content digest format (the game host checks content paths against it).
export { isDigest } from '@thirdlight/project-model';
// The engine's module ids (the game host selects and checks modules by them).
export { MODULE_IDS, PORT_MODULE_IDS, type EngineModuleId } from '@thirdlight/project-model';
// The character capsule's default and ranges, and the body of who can be bumped into (the editor draws and edits them).
export { CAPSULE_LIMITS, characterBodyOf, controllerCapsuleOf } from '@thirdlight/project-model';
// The frame budget per tier (the game host's profile compares each category's use with it).
export { FRAME_BUDGET_BY_TIER, frameBudgetMs, GPU_PASS_BUDGET, GPU_PASS_CATEGORIES, type GpuPassCategory, GPU_PASS_RING_CATEGORY, GPU_PASS_RINGS, type GpuPassRing, GPU_PASS_POST_STAGES, type GpuPassPostStage, MEMORY_BUDGET_BY_TIER, PHYSICS_MEMORY_CAP_BYTES, type FrameBudget, type MemoryBudget, type MemoryBudgetEntry } from '@thirdlight/project-model';
export { createTagQuery } from './behavior';
export { audioDurationsFromAssetRows, capsuleHalfTotal, colliderSpecs3D, modelBoundsFromAssetRows, physics3DConfigOf, playerCapsuleOf, playerPhysicsOf, sceneEntitiesFromDocument, staticColliderOf3D, colliderShape3DOf, worldTransformsOf, type ColliderContext } from './scene-set';
export type { ModelBounds } from './types';
// Animators and ctx.input.
export { AnimatorMachine, ANIMATOR_SPEED_LIMITS, MAX_SCRIPT_MORPHS, type AnimatorControllerLike, type AnimatorLayerLike, type AnimatorPose, type AnimatorPoseLayer } from './animator';
export { poseAhead } from './pose-ahead';
// The animators and sprites of a game's objects, and one sprite's playback: the editor's previews and its Scene view play them as the game does.
export { AnimatorSystem, type AnimatorSystemHost } from './animator-system';
export { AnimatorOnTheSpot } from './animator-on-the-spot';
export { SpritePlayer, type SpritePlayState } from './sprite-player';
export type { SpritePicture, SpriteSave, SpritesSave } from './sprite-system';
// Sockets and the rig poser (model nodes posed by an animator pose, as three.js poses them).
export { MAX_SOCKET_ATTACHMENTS, SocketSystem, type SocketAttachment, type SocketHost } from './sockets';
// What is held in the view, as the renderer places it.
export { authoredPlaceOf, heldPlaceOf, type HeldObject } from './held-view';
export { RigPoser, sampleChannel } from './rig-pose';
// Every realized entity's world matrix in flat arrays (the renderer places its drawables from them).
export { WorldMatrices } from './world-matrices';
export type { BehaviorSockets } from './types';
// The rig reader (hosts and the editor read the node names the game resolves sockets on).
export { glbHasSkins, readModelRig, rigNodeNames } from '@thirdlight/project-model';
// Vertex paint as the renderer draws it: meshes named and checked as the backend stored them, copy slots, path paint sampled onto generated vertices;
// and the brush the editor previews a stroke with (the backend applies the same dabs).
export {
  VERTEX_PAINT_BRUSH_LIMITS,
  newPathPlace,
  paintPathDabs,
  paintVertexDabs,
  pathSideOf,
  strokeCoverage,
  type DabStroke,
  type PaintVec3,
  type VertexPaintBrush,
  pathPaintFrame,
  pathPaintPoint,
  type PathGrid,
} from '@thirdlight/project-model';
// A build's block chunk data, decoded on the game page before a scene reaches the runtime (pure byte decoding).
export { BLOCK_CHUNK_DATA_KEY, decodeBlockChunks, readBlockChunkData } from '@thirdlight/project-model';
// The most material layers a surface may blend (the editor's layer pickers offer that many).
export { MATERIAL_LAYER_MAX } from '@thirdlight/project-model';
export { BodySuspension, type SuspensionDiagnostics } from './body-suspension';
// The wind field: the global wind and the zones the renderer bakes into its map round the view.
export { WIND_DEFAULTS, WIND_LIMITS } from '@thirdlight/project-model';
export { INTERACTOR_DEFAULTS, INTERACTOR_LIMITS } from '@thirdlight/project-model';
export { FOLIAGE_NEAR_METRES, SCATTER_CHUNK_METERS_DEFAULT, INSTANCE_FLOATS, SCATTER_COVER_DISTANCE_DEFAULT, SCATTER_LIMITS, storedScatterRules, type ScatterCell, type ScatterRule } from '@thirdlight/project-model';
export type { BehaviorVoxels, BehaviorVoxelWorld, VoxelBox, VoxelChange, VoxelChangeKind, VoxelDamageResult, VoxelEditResult, VoxelField, VoxelHit, VoxelMaterialInfo, VoxelMismatch, VoxelMismatchChoice, VoxelPaint, VoxelRayHit, VoxelRayOptions, VoxelRefusal, VoxelRefused, VoxelRegion, VoxelPortalInfo, VoxelRegionInfo, VoxelRegionKind, VoxelRestoreResult, VoxelRingChange, VoxelRings, VoxelRingsResult, VoxelSaveAnswer, VoxelValue, VoxelSurface, VoxelSurfaceGas, VoxelSurfaceOptions, VoxelSurfaceWater, VoxelWaitAnswer, VoxelWrite } from './voxel-api';
export { OBSERVE_PATH_POINTS_MAX, OBSERVE_PATHS_MAX, OBSERVE_ROOMS_MAX, type ObservedPath, type VoxelWorldObservation } from './voxel-observe';
export type { BehaviorNav, NavAvoid, NavPathAnswer, NavPathOptions, NavPathStatus, NavPlace, NavPlacesAnswer, NavPlacesOptions } from './nav-api';
export type { BehaviorWalker, WalkerState, WalkEventRecord, WalkStatus } from './walker-api';
export type { BehaviorSenses, HeardEventRecord, NoticeEventRecord, SensedOther } from './sense-api';
export type { BehaviorWater, FluidEventRecord, WaterAt, WaterHit } from './water-api';
export { FLUID_EVENT_BAND_M, RuntimeWater, WATER_FOOT_LIFT_M, WATER_RAY_MAX_M } from './runtime-water';
export { FluidEffects, MIST_HEIGHT_M, MIST_MAX_PLAYS, MIST_MIN_DROP_M, MIST_RADIUS_M, SPLASH_FULL_SPEED_MS, SPLASH_MIN_SPEED_MS, WAKE_INTERVAL_S, WAKE_MIN_SPEED_MS, type FluidEffectRequest, type FluidEffectsSource } from './fluid-effects';
export { AMBIENT_FADE_S, AMBIENT_HEIGHT_M, AMBIENT_MAX_EMITTERS, AMBIENT_MIN_DROP_M, AMBIENT_POOL_M, AMBIENT_RADIUS_M, AMBIENT_SPATIAL, AMBIENT_STRIDE_CELLS, FluidAmbience, poolAmbient, type AmbientEmitter, type AmbientKind, type AmbientSounds, type FluidAmbienceSink, type FluidAmbienceSource } from './fluid-ambience';
export { VoxelWorldHost, type VoxelFoci, type VoxelHostEvents, type VoxelWorldConnection, type VoxelMaterialSources, type VoxelWorldOpenOptions, type VoxelWorldPorts } from './voxel-world-host';
export { nearDrawnAround, SCENE_READY_NEAR_M, worldReadyAround } from './voxel-ready';
export { gridStats, streamerCollisionFeed, VoxelGridHost, type VoxelGridConnection } from './voxel-grid-host';
export type { VoxelBodyStats } from './voxel-bodies';
export { coverKeepsClearOf, RuntimeVoxels, type VoxelWorldsView } from './voxel-worlds';
// What grows on a build's voxel ground, as the hosts hand it to the worlds' ports (they link the runtime, not the model).
export { voxelCoverTable, type VoxelCoverTable } from '@thirdlight/project-model';
export { RuntimeSplines, type BehaviorSplines, type SplineCollisionDiagnostics, type SplineNearestInfo, type SplinePose, type SplineSimData } from './splines';
// Splines' curves and their bands (the renderer's ground cover keeps clear of them; spline meshes are drawn along them).
export { SPLINE_WIDTH_DEFAULT, SplineCurve, decodeSplineMade, type SplineComponent, type SplineMade, type SplinePoint } from '@thirdlight/project-model';
// Gunzip with the platform's DecompressionStream (a build's binary data ships gzip: block chunks, terrain tiles).
export { gunzip } from './gunzip';
// The project's lens (its camera settings) for the editor's camera previews.
export { VIEW_LENS_DEFAULTS, viewLensOf } from '@thirdlight/project-model';
export { inputView, type BehaviorInputView } from './behavior';
// ctx.spawn / ctx.destroy (prefab copies in the running game).
export { MAX_LIVE_SPAWNED, MAX_SPAWNS_PER_STEP, SPAWN_COST_MS, SPAWN_ID_PREFIX, expandPrefab, parseSpawnOptions, type SpawnOptions, type SpawnPlacement } from './spawn';
export type { BehaviorSpawnControl } from './types';
// ctx.timers and the trigger events in ctx.events.
export { MAX_TIMERS_PER_INSTANCE, MAX_TIMER_SECONDS } from './timers';
export type { BehaviorMessage, BehaviorMessageControl, BehaviorMessages, BehaviorTimers, TriggerEventRecord } from './types';
// The generic primitives' script APIs and events.
export type { BehaviorCharacter, CharacterWalkOptions, BehaviorLook, BehaviorLookValue, RuntimeEventCue } from './types';
export type { EntityLook } from './primitives';
export { CHARACTER_IMPULSE_MAX, type ArrivalTarget, type StandingPlace } from './character-placement';
export { LOOK_MAX_EMISSIVE_INTENSITY, MAX_LOOK_OVERRIDES } from './primitives';
export type { BehaviorBody, BehaviorCollectible, BehaviorHealth, BehaviorHitbox, BehaviorPatrol, BodyMotion, CollectEventRecord, ContactEventRecord, HealthEventRecord, ImpactEventRecord, PatrolEventRecord, PrimitiveEventRecord } from './types';
// ctx.random (seeded, replay-safe) and ctx.world queries.
export { DEFAULT_RANDOM_SEED, MAX_RANDOM_STREAMS, randomSeedOf } from './random';
export type { BehaviorRandom, BehaviorRandomStream } from './types';
export { MAX_MESSAGES_PER_STEP } from './blocks';
export type { AnimatorEventRecord, AudioFinishedEvent, AudioMusicOptions, AudioMusicState, AudioPlayOptions, AudioStingerOptions, BehaviorAnimatorControl, BehaviorAnimatorHandle, BehaviorSpriteHandle, BehaviorAudio, BehaviorDecals, BehaviorEffects, BehaviorSave, EffectParamsRefusal, EffectParamsResult, DecalRequest, EffectRequest } from './types';
// The 3D kinematic character controller module.
export { CHARACTER_3D_MODULE_ID, RUN_ACTION, character3DSpec, createCharacter3DModule, type Character3DStatus } from './character3d';
export { character3DPhysicsOf } from './scene-set';
// The camera framework — the script API, the brain and its pure rig maths (the editor's frustum previews use it).
export type { BehaviorCamera, BehaviorCameraState, CameraBlendOptions } from './types';
export type { CameraFocus } from './camera-focus';
export { MAX_SHAKE_IMPULSES, MAX_VIEW_KICKS } from './camera-impulses';
export { CameraBrain, type CameraPathData, type CameraViewInfo, type CameraWorld, type VirtualCameraData, type VirtualCameraState } from './camera-brain';
// Auto-exposure: the look a view carries (the brain blends it) and the adaptation the renderer runs.
export { adaptExposure, blendExposureLook, cameraExposureLook, exposureRange, meteredLogLuminance, meterWeight, targetExposure, EXPOSURE_KEY, METER_MIN_LUMINANCE, type ExposureLook } from './auto-exposure';
// Environment presets — the blend state (simulation) and the blended look (renderer, editor preview).
export type { BehaviorEnvironment, EnvironmentChangeOptions } from './types';
export { EnvironmentDirector, MAX_ENVIRONMENT_BLEND_SECONDS, type EnvironmentSaveState } from './environment-director';
export {
  ENVIRONMENT_EASINGS,
  FOG_DEFAULTS,
  SKY_DEFAULTS,
  blendEnvironment,
  blendEnvironmentOver,
  blendLight,
  blendTouchesLights,
  colorToLinear,
  easeEnvironment,
  lightValuesFor,
  linearToColor,
  mixColors,
  resolveEnvironmentKey,
  type BlendedEnvironment,
  type EnvironmentBaseLook,
  type EnvironmentBlendView,
  type EnvironmentEasing,
  type EnvironmentLightIdentity,
  type EnvironmentLightValues,
  type EnvironmentOverride,
} from './environment-blend';
// The global wind scripts set (`ctx.environment.setWind`) and the one wind a blend of them is.
export { blendWinds, windPatchError, WindBlend, type WindBlendView, type WindPatch, type WindSaveState } from './wind-blend';
export { lookAtQuat, orbitOffset, pointOnPath, quatFromYawPitch, samplePath, screenToRay, worldToScreen, yawPitchOf, type CameraPose, type SampledPath, type ScreenPoint } from './camera-rig';
export { debugCallProblem, debugCallRefusal, ENGINE_DEBUG_COMMANDS, SIGNAL_DEBUG_COMMAND } from './debug-commands';
// Scripts' asset handles (ctx.assets).
export { ASSET_KEY_MAX_LENGTH, MAX_FRAME_ASSET_ANSWERS, RuntimeAssetHandles, validateAssetAnswers, type AssetHandleAnswer, type AssetHandleRequest, type AssetHandleState, type BehaviorAssets } from './asset-handles';
export { MAX_FRAME_NET_EVENTS, MAX_FRAME_NET_SENDS, NET_MESSAGE_MAX_BYTES, NET_REASON_MAX_LENGTH, NET_SEND_BUFFER_BYTES, NET_STEP_EVENT_BYTES, RuntimeNet, validateNetEvents, validateNetSent, type BehaviorNet, type BehaviorNetTime, type NetConnection, type NetConnectionState, type NetEvent, type NetEventKind, type NetEventRecord, type NetPort, type NetRequest, type NetSentRecord } from './net';
export { NET_CLOCK_SAMPLES } from './net-clock';
export type { NetLinkStats } from './net-stats';
export { NET_MESSAGE_HEAD_BYTES, NET_MESSAGE_LOG_SIZE, NET_MESSAGE_NAME_MAX, type NetMessageDecoder, type NetMessageDirection, type NetMessageEntry, type NetMessageLogView } from './net-log';
export type { NetObjectsSummary } from './net-objects';
export { parseRecording, parseRecordingText, recordingText } from './input-recording';
export { HiddenFloor, hiddenCatchUpSeconds, threadTimers, type FloorTimers } from './hidden-floor';
// Project save documents (ctx.saves).
export { MAX_FRAME_SAVE_EVENTS, PROJECT_SAVE_FORMAT, PROJECT_SAVE_FORMAT_VERSION, SAVE_REQUESTS_PER_STEP, SAVE_STORAGE_CODES, SAVE_WORLD_DEPRECATED, type SaveStorageCode, type SaveStorageInfo, projectSaveFileProblem, worldSaveProblem, validateSaveEvents, type BehaviorSaves, type ProjectSaveFile, type WorldSave, type SaveEvent, type SaveMeta, type SaveRequest, type SaveResult, type SaveSlotInfo } from './project-saves';
// (the save schema's limits and settings rules, for hosts that do not depend on project-model)
export { SAVE_LIMITS, SAVE_THUMBNAIL_DEFAULT, SETTINGS_PAD_BINDINGS, SETTINGS_VOLUME_BINDINGS, isPadBinding, isVolumeBinding, padStrengthOf, saveSlotMetaProblem, settingsDocumentOf, type SaveSchema, type SettingsEngineBinding, type SettingsFieldValue, type SettingsPadBinding, type SettingsVolumeBinding } from '@thirdlight/project-model';
// The runtime content a game page reads: the manifest's versions and buildId inputs, the catalog's shape and parts (v5).
export {
  catalogRootProblem,
  joinCatalogParts,
  manifestBuildIdInputV2,
  manifestBuildIdInputV5,
  RUNTIME_CONTENT_MANIFEST_VERSION_4,
  RUNTIME_CONTENT_MANIFEST_VERSION_5,
  validateManifestV5,
  type CatalogEntry,
  type CatalogFileRef,
  type CatalogRootV5,
  type CatalogSceneRow,
  type CatalogShardRow,
} from '@thirdlight/project-model';
// The model's limits the hosts and the renderer re-check (defined once, in project-model).
export {
  AUDIO_MAX_LATE_MS_DEFAULT,
  AUDIO_VOICE_CAP,
  AUDIO_VOICES_DEFAULT,
  BINDING_FITS,
  MAX_INPUT_BINDINGS,
  PAD_BINDING_KINDS,
  POINTER_UNITS,
  SWIPE_DIRECTIONS,
  UNIT_BINDING_KINDS,
  DECAL_LIMITS,
  decalNormalFade,
  decalEdgeFade,
  DECAL_LAYERS_ALL,
  DECAL_MODES,
  DECAL_CHANNELS,
  DECAL_LAYER_COUNT,
  DECAL_BLENDS,
  trimCellMetres,
  trimCellOf,
  DECAL_FADE_GLTF_ATTRIBUTE,
  decalClipGlb,
} from '@thirdlight/project-model';
export type { BehaviorDebug, DebugCommandArgs, DebugCommandArgSpec, DebugCommandArgType, DebugCommandOptions, DebugCommandSpec, DebugCommandState } from './types';
// The level besides its voxel worlds: splines, and the terrains, scatter, architecture and streaming kept as read.
// The instance brush's places and surface drop (the editor finds the surface under the same places the backend plans).
export { INSTANCE_BRUSH_DEFAULTS, INSTANCE_BRUSH_LIMITS, StrokeCandidates, candidateDrop, instanceStrokeError } from '@thirdlight/project-model';
// The paint brush (the editor's Paint mode).
export { BRUSH_FALLOFFS, BRUSH_HARDNESS_DEFAULT, BRUSH_MASK_LIMITS, PAINT_BRUSH_LIMITS, brushFalloff, brushHalfRadius, brushMask, type BrushMask, type BrushFalloff } from '@thirdlight/project-model';
// Material rules (the editor edits them).
export { SURFACE_RULE_BLOCK_LAYERS, SURFACE_RULE_CAVITY_RADIUS, SurfaceRuleSet, type RuleRange, type SurfaceRule } from '@thirdlight/project-model';
// The layers past a vec4 a per-layer material setting holds values for (the editor's layer table).
export { MATERIAL_EXTRA_LAYERS_MAX } from '@thirdlight/project-model';
// World places over a scene's hierarchy (the editor snaps props with the backend's geometry).
export { placeInWorld, pointInParent } from '@thirdlight/project-model';
export { SEE_THROUGH_DEFAULTS, seeThroughSettingsOfProject, type SeeThroughSettings } from '@thirdlight/project-model';
// The audio intent log (script sound handles, music, duck) and the positional maths the host shares.
export { AUDIO_BUS_NAMES, AUDIO_MIX_BUS_NAMES, AUDIO_MAX_HANDLES, AUDIO_MAX_QUEUED_COMMANDS, AUDIO_MAX_PLAYS_PER_STEP, AUDIO_PITCH_MAX, AUDIO_PITCH_MIN, AUDIO_SPATIAL_DEFAULTS, AudioMixer, STINGER_DEFAULTS, distanceGain, lateBoundOf, listenerPlace, listenerRelative, ownerModeOf, spatialOf, type AudioOwner, type AudioOwnerMode, type AudioBusName, type AudioMixBusName, type AudioCommand, type AudioDistanceModel, type AudioSpatial } from './audio-mixer';
// Graph-material parameters per object — ctx.materials, the catalogue and the renderer's changes.
export { MATERIAL_WRITES_PER_STEP, RuntimeMaterials, materialCatalogOf, materialCatalogProblem, materialChangeKey, type BehaviorMaterials, type MaterialSaveEntry, type MaterialParamValue, type MaterialRenderChange, type RuntimeMaterialCatalog, type RuntimeMaterialParameter, type RuntimeMaterialParameterType } from './material-params';
// The project UI — ctx.ui, the UI events of an input frame, the view-model diff the host draws from.
export type { BehaviorUi, BehaviorUiEvent, BehaviorUiView, BehaviorStats, BehaviorStatsAudio, BehaviorStatsOcclusion, BehaviorStatsPrepared, BehaviorStatsTime, BehaviorStatsLighting, BehaviorLighting, BehaviorDisplay, AppQuitResult, BehaviorApp } from './types';
export { FRAME_RATE_CAP_URL_PARAM, FramePacer, frameRateCapFromUrl, frameTargetMs, pacedFrameRateCap, pacedIntervalMs, UNCAPPED_TARGET_FPS, SIM_DELAY_URL_PARAM, simDelayFromUrl, type FramePacingStats } from './frame-pacing';
export type { GpuNeeds } from './steady-rate';
// The frame-rate cap's values (project-model owns them), for the page's pacing and the shell.
export { FRAME_RATE_CAPS, frameRateCapOf, projectFrameRateCap } from '@thirdlight/project-model';
// The render settings (ambient occlusion, render scale, dynamic resolution, occlusion culling) the renderer and the game page read.
export { AMBIENT_OCCLUSION_DEFAULT, ambientOcclusionOf, renderScaleOf, ownRenderSettingsOf, renderSettingsOf, type OcclusionCulling } from '@thirdlight/project-model';
// Occlusion culling's paths and which draws are worth testing (thresholds defined there once).
export { OCCLUDEE_KINDS, occludeeClassOf, occludeeScreenShare, OCCLUDER_ROLES, occluderRoleOf, OCCLUSION_MAX_SCREEN_SHARE, OCCLUSION_MIN_TRIANGLES, OCCLUSION_PATHS, occlusionPathAvailable, occlusionPathFrom, occlusionPathOf, type OccludeeClass, type OccludeeFacts, type OccludeeKind, type OccluderFacts, type OccluderRole, type OcclusionPath, type OcclusionPathChoice, type OcclusionRenderer } from './occlusion';
export { LIGHTING_TIER_SETTINGS, levelLighting } from '@thirdlight/project-model';
export { DEFAULT_QUALITY_LEVELS, QUALITY_AUTOMATIC, qualityLevelOf, qualityLevelsOf, type DrawnQualityLevel, type QualityLevelConfig } from '@thirdlight/project-model';
// The graphics settings a player may change over a quality level, and the engine's in-game menu of them.
export {
  chosenGraphicsValue,
  GRAPHICS_GROUPS,
  GRAPHICS_SETTING_KEYS,
  GRAPHICS_SETTINGS,
  graphicsBaseOf,
  graphicsChoicesOf,
  graphicsSetting,
  graphicsStep,
  graphicsText,
  graphicsValueName,
  graphicsValueOf,
  isGraphicsSetting,
  isGraphicsSwitch,
  NO_GRAPHICS_CHOICES,
  sameGraphicsValue,
  type GraphicsBase,
  type GraphicsChoices,
  type GraphicsGroup,
  type GraphicsMenuConfig,
  type GraphicsNeed,
  type GraphicsSetting,
  type GraphicsSettingKey,
  type GraphicsValue,
} from '@thirdlight/project-model';
// The simulation's step rate when a project sets none (project-model's).
export { DEFAULT_FIXED_STEP_HZ, fixedStepHzOf, hiddenStepHzOf, NET_LINK_DEFAULT_SEED, netLinkConditionsOf, type NetLinkConditions } from '@thirdlight/project-model';
export { clampAlpha, drawnSecondsAt, previewFrameSeconds } from './frame-clock';
export { BEHAVIOR_STATS_AUDIO, ENGINE_STATS_NONE, PROGRAMS_STATES, STATS_WINDOW_MS, engineStatsOf, engineStatsReportOf, farGpuBytesOfReport, graphicsOfReport, programsStateOfReport, type EngineStatsReport, type ProgramsState } from './engine-stats';
export {
  MAX_FRAME_UI_EVENTS,
  UI_SECRET_MAX_CHARS,
  UI_EVENT_KINDS,
  UI_DEFAULT_VIEW,
  UI_MAX_COMMANDS,
  UI_MAX_SHOWN,
  UI_MODEL_MAX_BYTES,
  UiState,
  applyUiOutput,
  applyUiOutputToModel,
  mergeUiOutput,
  readUiPath,
  uiPathSegments,
  uiViewOf,
  validateUiEvent,
  validateUiEvents,
  type UiCommand,
  type UiDragSource,
  type UiEventKind,
  type UiEventRecord,
  type HeardUiEvent,
  type UiOutput,
  type UiShownDocument,
  type PlayerUiOutput,
  type UiStateView,
  type UiView,
} from './ui';
export { readUiOver } from './player-ui';
// The document types the game host draws (project-model's; the host reads them through the runtime).
export { UI_LIMITS, uiDocumentPerPlayer, uiDocumentsForRuntime, uiImageRectProblem, type UiImageRect } from '@thirdlight/project-model';
export type { UiAction, UiDocument, UiScaleMode, UiStyle, UiStyleValues, UiTheme, UiTween, UiWidget } from '@thirdlight/project-model';
// Dialogue — ctx.dialogue, the runner, the dialogue inputs of an input frame, and the data/UI helpers hosts share.
export { DIALOGUE_INPUT_KINDS, DialogueRunner, validateDialogueInput, validateDialogueInputs, type DialogueAudioPort, type DialogueInputKind, type DialogueInputRecord, type DialogueSaveState, type DialogueUiPort } from './dialogue';
export type { BehaviorDialogue, BehaviorDialogueEvent, BehaviorDialogueHistoryEntry, BehaviorDialogueState, DialogueVariableValue } from './types';
export { dialogueForRuntime, withDialogueUiDocument, parseRichText, richTextVisibleLength, uiValueText } from '@thirdlight/project-model';
export type { DialogueDocument, DialogueSettings, DialogueSpeaker, RuntimeDialogueData, RichStyle, RichToken } from '@thirdlight/project-model';
// Game modes (ctx.modes), the run lifecycle (ctx.lifecycle) and the mode view the host reads.
export type { BehaviorLifecycle, BehaviorModeEvent, BehaviorModes, BehaviorModeTransition } from './types';
// Generic component access (ctx.entity) and the shell's scene list (ctx.shell).
export { MAX_ENTITY_WRITES_PER_STEP, type BehaviorEntityControl, type BehaviorEntityHandle, type EntityFieldsSave, type EntityWriteCode, type EntityWriteResult, type LightOverride, type WrittenVisuals } from './entity-access';
export { RuntimeParts, type BehaviorParts, type PartWriteCode, type PartWrites } from './parts';
export type { FogVolumeOverride, InteractorOverride } from '@thirdlight/project-model';
export type { BehaviorShell } from './types';
// Where the character may climb (read by the character controller modules).
export type { CapsuleControl, ClimbQuery } from './types';
export type { ClimbVolumeView } from './blocks';
export { ModeState, type ModeEffects, type ModeEventRecord, type ModeTransitionSpec, type ModeView } from './modes';
export { modesForRuntime } from '@thirdlight/project-model';
export type { GameMode } from '@thirdlight/project-model';
// The sequencer (timelines in the simulation step; the evaluation the editor's scrub preview shares).
export {
  TimelineSystem,
  TIMELINE_MAX_PLAYING,
  cueAnimator,
  evaluateTimelineAt,
  timelineBindings,
  timelineEase,
  transformTrackAt,
  valueTrackAt,
  cameraKeyAt,
  cameraProgressAt,
  fadeColorAt,
  curveAt,
  type TimelineHost,
  type TimelineDialoguePort,
  type TimelineEnvironmentPort,
  type TimelineEvent,
  type TimelineView,
  type TimelinePreview,
  type TimelinePlayState,
  type TimelineTransformPose,
} from './timeline';
export type { BehaviorTimeline, BehaviorTimelineEvent } from './types';
export type { TimelineAsset } from '@thirdlight/project-model';
// The editor may take project-model values only through the runtime.
export { TIMELINE_EASINGS, TIMELINE_TARGET_TRACKS, TIMELINE_TRACK_TYPES } from '@thirdlight/project-model';
// The resource manager a game page and the editor's Scene view hold what they load from assets in.
export {
  createResourceManager,
  assetVersionKey,
  RESOURCE_KINDS,
  RESOURCE_HANDLE_PREFIX,
  EMBEDDED_TEXTURES_LISTED,
  embeddedTextureBytes,
  type EmbeddedTextures,
  type EmbeddedTexturesObservation,
  type LoadedResource,
  type ResidentCount,
  type ResourceKind,
  type ResourceManager,
  type ResourceManagerOptions,
  type ResourceObservation,
} from './resources';
export { DIALOGUE_VOICE_LOOKAHEAD_LINES, dialogueVoicesAhead, type DialogueVoiceAhead } from './dialogue-ahead';
// Collider shapes made from geometry (the editor's model colliders and the build's `_COL` parts make the same).
export { convexHull2 } from '@thirdlight/project-model';
export { SCENE_READY_WAIT_S } from './runtime-scenes';
