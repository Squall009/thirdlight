/**
 * @thirdlight/project-model — public surface: types, parse*, validate*,
 * normalize*, serializeCanonical, ERROR_CODES, KNOWN_VERSIONS.
 *
 * Only storage v4 projects load (`validateProjectV4`); a v3 project is read
 * (`validateEnvelopeV3`/`validateProjectV3`) and upgraded on open
 * (`migrateProjectV3ToV4`). Shared component rules live in `components.ts`.
 * Strict byte parsing with duplicate-key rejection, total value validation,
 * normalization to the canonical form and canonical byte serialization.
 *
 * Pure data and logic: no I/O, no three.js, no Node built-ins — the leaf
 * unit of the node-side graph. All entry points are
 * pure and total: same input → same result; malformed data yields error
 * results, never thrown exceptions.
 */

export {
  ERROR_CODES,
  KNOWN_VERSIONS,
  SCHEMA_VERSIONS_BY_DOCUMENT,
  type EnvelopeV3Error,
  type EnvelopeV3ErrorCode,
  type ErrorCode,
  type LimitName,
  type ModelError,
  type ModelErrorV2,
  type ModelErrorV3,
  type ModelResult,
  type ModelResultV2,
  type ModelResultV3,
  type SerializeResult,
  MESSAGE_LIMIT,
  clipMessage,
} from './errors';

export type {
  BoxComponent,
  BoxMaterial,
  CameraComponent,
  Manifest,
  Quat,
  SceneRef,
  TransformComponent,
  Vec3,
} from './types';

export type {
  AssetMetrics,
  AssetRecord,
  AssetVersion,
  ConvertedFrom,
  PackedChannel,
  PackedFrom,
  BehaviorComponent,
  BehaviorRecord,
  BehaviorSourceRecord,
  BehaviorTrust,
  CapturedAsset,
  CapturedContent,
  ColliderBoxShape,
  ColliderCameraMode,
  ColliderSightMode,
  ColliderComponent,
  ColliderPolygonShape,
  ColliderSphereShape,
  ColliderCapsuleShape,
  ColliderConvexShape,
  ColliderMeshShape,
  ColliderShape,
  ColliderShapePose,
  ColliderPrimitiveShape,
  ColliderCompoundShape,
  ColliderModelShape,
  ContentCatalog,
  ControllerCapsule,
  ControllerComponent,
  DeclaredProperty,
  EntityComponentsV2,
  GameplaySettings,
  ImportRecipe,
  ModelAssetRef,
  ModelComponent,
  PrefabComponentsV2,
  PrefabDefinition,
  PrefabEntity,
  PrefabProvenanceComponent,
  PrefabComponentsV4Extra,
  PropertyBounds,
  PropertyDeclaration,
  PropertyType,
  PropertyValue,
  PropertyVisibility,
  SettingsMap,
  SettingsValue,
  TrustEntry,
} from './types-v2';

// The character capsule (default, limits, resolved form).
export { canonicalModelCapsule, capsuleOfModels, modelCapsuleProblems, type ModelCapsule } from './model-capsule';
export { CAPSULE_LIMITS, COLLIDER_3D_LIMITS, COLLIDER_3D_SHAPES, CONTROLLER_FIELDS, CONTROLLER_TUNING_FIELDS, CONTROLLER_TUNING_LIMITS, DEFAULT_CONTROLLER_CAPSULE, DEFAULT_CONTROLLER_TUNING, controllerCapsuleOf, controllerCapsuleOffsetZ, controllerTuningOf, CHARACTER_3D_LIMITS, CONTROLLER_3D_FIELDS, DEFAULT_CHARACTER_3D, character3DSettingsOf, CHARACTER_MOVE_FRAMES, type CharacterMoveFrame, CONTROLLER_PROFILES, type ControllerProfile, CONTROLLER_ACTION_FIELDS, CONTROLLER_ACTION_DEFAULTS, controllerActionsOf, type Character3DSettings, CONTROLLER_MOVEMENT_FIELDS, CONTROLLER_MOVEMENT_LIMITS, DEFAULT_CONTROLLER_MOVEMENT, controllerMovementOf, type ControllerMovementSettings, CONTROLLER_SWIM_FIELDS, CONTROLLER_SWIM_LIMITS, DEFAULT_CONTROLLER_SWIM, controllerSwimOf, type ControllerSwimSettings } from './components';
export { CONTROLLER_STANCES, CONTROLLER_STANCE_FIELDS, CONTROLLER_STANCE_LIMITS, DEFAULT_CONTROLLER_STANCE, controllerStancesOf, type ControllerStance, type ControllerLowStance, type ControllerStanceSettings } from './components';
// Collision layers.
export { DEFAULT_COLLISION_LAYER, GROUND_NORMAL_TOLERANCE, MAX_COLLISION_LAYERS, PLANE_ROTATION_TOLERANCE, validateCollisionLayers } from './components';
export { parseDocumentBytes, type ByteParse } from './parse-bytes';
export { parseEnvelopeV3, parseManifest, parseSceneV3 } from './parse-api';

export { validateManifest, normalizeManifest, boundedFound, withFound, ID_RE } from './validate';
export { DIGEST_RE, isDigest } from './content-helpers';
export { REQUEST_ID_RE } from './request-id';
export * from './limits';
export { lightLayerMaskOf, validateLightLayerMask, validateLightLayerNames } from './light-layers';
export { NET_LINK_BANDWIDTH_MIN, NET_LINK_DEFAULT_SEED, NET_LINK_DELAY_MAX_MS, NET_LINK_DISCONNECT_MAX_S, netLinkConditionsOf, type NetLinkConditions } from './net-link';
export { NET_SOURCE_RECORDING_MAX_BYTES, netSourcesOf, type NetEndpointSource } from './net-sources';
export { recordingFileParts, type RecordingStart } from './recording-file';
export { NET_ADDRESS_PLAYER, NET_DEPLOY_FILE, NET_ENDPOINT_ID_RE, NET_URL_MAX_LENGTH, canonicalNetEndpoints, isLocalNetHost, isLoopbackNetHost, netDeployFileText, netPlayerEndpointIds, netPlayerUrlProblem, netUrlProblem, parseNetDeployFile, validateNetEndpoints, type NetEndpoint, type NetUrlProblem, type NetUrlRule } from './net-endpoints';
export { localLightModeOf, upgradeVertexLocalLights, validateLocalLightMode, type LocalLightMode, type MaterialLocalLightMode } from './local-lights';
export type { AreaLightShape } from './area-lights';
export { graphWithoutGrime, upgradeBuiltInGrime } from './grime-upgrade';

export {
  M2_SETTINGS_KEYS,
  NEW_PROJECT_ENVIRONMENT,
  NEW_PROJECT_SETTINGS,
  RENDERING_SETTINGS_GROUP,
  fixedStepHzOf,
  DEFAULT_HIDDEN_STEP_HZ,
  HIDDEN_STEP_HZ_MAX,
  HIDDEN_STEP_HZ_MIN,
  hiddenStepHzOf,
  AUDIO_VOICE_CAP,
  audioSpatialOf,
  depthBufferOf,
  instanceChunkSizeOf,
  MAX_SOURCE_PATH_LENGTH,
  MAX_ASSET_BYTES,
  MAX_CONVERTED_SOURCE_BYTES,
  M2_GLTF_EXTENSION_ALLOWLIST,
  isValidSourcePath,
  normalizeContentV3,
  resolveGameplaySettings,
  validateContentV3,
  validateGameConfig,
  validateTagRegistry,
  type SettingsKeySpec,
} from './content';
export { TAG_NAME_RE } from './tag-name';

// The explicit v3 model surface: the versioned scene/content entry points,
// the v3 registry/limits/preset constants, the v3 types and the
// component-level validators.
export {
  AUDIO_DECODE_ON_LOAD_BELOW_MS,
  AUDIO_FORMATS,
  AUDIO_LOAD_TYPES,
  AUDIO_PIPELINE_NAME,
  AUDIO_PIPELINE_VERSION,
  AUDIO_STREAM_ABOVE_MS,
  audioLoadOf,
  audioPlaybackGaps,
  audioSummaryOf,
  defaultAudioLoadType,
  upgradeAudioAssets,
  upgradeAudioRecord,
  type AudioFormat,
  type AudioLoadSettings,
  type AudioLoadType,
  type AudioMetrics,
  type AudioRecipe,
  type AudioSummary,
} from './audio-assets';
export {
  TEXTURE_BUDGET_DEFAULT_MB,
  TEXTURE_BUDGET_MAX_MB,
  TEXTURE_BUDGET_MIN_MB,
  TEXTURE_STREAMING_DEFAULT_ABOVE_PX,
  TEXTURE_STREAM_TAIL_PX,
  textureBudgetBoundOf, textureBudgetBytesOf,
  textureHasStreamableChain,
  textureStreamingOf,
} from './texture-streaming';
export {
  canonicalModelLod,
  INSTANCE_DENSITY_END_DEFAULT,
  INSTANCE_DENSITY_MIN_DEFAULT,
  INSTANCE_DENSITY_MIN_NEW,
  INSTANCE_DENSITY_START_DEFAULT,
  instanceDensityOf,
  INSTANCE_CHUNK_METERS,
  LOD_BIAS_DEFAULT,
  LOD_BIAS_MAX,
  LOD_BIAS_MIN,
  LOD_CULL_SIZE_DEFAULT,
  LOD_ERROR_EXTRA,
  LOD_ERROR_SCREEN,
  LOD_HYSTERESIS_DEFAULT,
  LOD_HYSTERESIS_MAX,
  LOD_REFERENCE_FOV_DEG,
  LOD_SCREEN_SIZES_DEFAULT,
  LOD_SCREEN_SIZES_MAX,
  lodCullSizeOf,
  lodDistanceForSize,
  lodErrorOf,
  lodScreenSizesFor,
  lodTuningOf,
  modelLodProblems,
  type InstanceDensity,
  type LodTuningSettings,
  type ModelLodSettings,
} from './model-lod';
export {
  buildKtx2Subset,
  KTX2_SUPERCOMPRESSION_BASISLZ,
  ktx2IndexBytes,
  ktx2LevelSize,
  planKtx2Parts,
  ktx2HasAlpha,
  readKtx2Layout,
  type Ktx2Layout,
  type Ktx2LayoutResult,
  type Ktx2Level,
  type Ktx2Part,
  type Ktx2Range,
} from './ktx2-levels';
export {
  MIN_DIRECTION_NORM,
  normalizeSceneV3,
  validateLightComponent,
  validateModelAnimationComponent,
  validatePlayerSpawnComponent,
  validateSceneV3,
  validateSurfaceComponent,
} from './scene-v3';
export {
  SCENE_LIMITS_V3,
  SURFACE_PRESETS,
  SURFACE_PRESET_NAMES,
  type SurfacePresetName,
  ANIMATION_ROLE_KEYS,
  type AnimationRoleKey,
  V3_REGISTRY,
  isFolderEntity,
  MAX_TAGS,
  LIGHT_TYPES,
  type TagDefinition,
  type EntityFlagsV3,
  type FolderComponent,
  type FolderEntityV3,
  type ResolvedSceneV3,
  type SceneEntityV3,
  type AnimationRoleBinding,
  type AssetKind,
  type AssetMetricsV3,
  type AssetRecordV3,
  type AssetVersionV3,
  type AuthoringEnvelopeV3,
  type ComponentV3,
  type ContentCatalogV3,
  type EntityComponentsV3,
  type EntityV3,
  type GltfGlbRecipeV3,
  type ImportRecipeV3,
  type LightComponent,
  type ModelAnimationComponent,
  type PlayerSpawnComponent,
  type SceneV3,
  type SurfaceComponent,
} from './types-v3';
export {
  effectiveEntityFlags,
  nearestObjectAncestor,
  resolveSceneHierarchy,
  type EffectiveEntityFlags,
} from './hierarchy-v3';
export {
  normalizeEnvelopeV3,
  validateEnvelopeV3,
  validateProjectV3,
  composeContentChecks,
  type EnvelopeV3Load,
} from './project-v3';

export { captureContent, collectAssetRefsV3 } from './capture';

// The runtime-content manifest's shared pieces
// plus the canonical/digest helpers the export closure needs. Additive public
// surface recorded as contract-change request C36-2 (docs/handoffs/36.md).
export {
  BUILD_OPTIONS_RECORD,
  ENGINE_VERSION,
  TOOLCHAIN_PINS,
  M2_ENGINE_PINS,
  M2_MODULE_PACKAGES,
  RUNTIME_CONTENT_MANIFEST_MAX_BYTES,
  RUNTIME_CONTENT_TYPE,
  buildOptionsRecordBytes,
  digestBytes,
  digestEmittedClosure,
  recipeDigestOf,
  type EmittedArtifactDigest,
  type ManifestBehaviorInput,
} from './manifest';

// The pure manifest v2 derivation — the immutable runtime-content identity,
// the captured v3 content view, the media identity and the strict v2 reader
// + version-compat rule.
export {
  blockDigest,
  captureContentViewV3,
  captureManifestV2,
  M3_ENGINE_PINS,
  M3_KNOWN_MODULE_IDS,
  M3_MODULE_PACKAGES,
  M3_RECIPE_VERSIONS,
  M3_SETTINGS_KEYS,
  MANIFEST_KEYS_V2,
  type ManifestSceneRow,
  type ManifestLibraryRow,
  manifestBuildIdInputV2,
  manifestVersionCompat,
  mediaProfileDigest,
  resolveMediaIdentityV3,
  RUNTIME_CONTENT_MANIFEST_VERSION_4,
  // The manifest's content files.
  MANIFEST_CONTENT_FILE_KEYS,
  MANIFEST_CONTENT_FILE_MAX_BYTES,
  type ManifestContentFileKey,
  type ManifestContentFileRow,
  type ManifestContentFile,
  type ExpandedRuntimeContentManifest,
  validateManifestV2,
  type CapturedAssetV3,
  type CapturedContentViewV3,
  type CaptureManifestV2Input,
  type CaptureManifestV2Result,
  type ManifestAssetInputV2,
  type ManifestMipPart,
  type ManifestErrorV2,
  type MediaAnimationRow,
  type MediaBlock,
  type RuntimeContentManifestV2,
  type ValidateManifestV2Options,
  type ValidateManifestV2Result,
} from './manifest-v2';
// What scenes, models and the project-wide blocks need of the shipped assets (the catalog's dependency lists).
export { dependencyTables, scanDependencies, type DependencyScanTables } from './catalog-dependencies';
export { assetUsers, projectWideRoots, startDrawSet, type MissingAssetFile, type MissingFileUser, type MissingPlayFile } from './missing-files';
export type { LeftoverCount, LeftoverPicture, Leftovers, RemovedLeftovers } from './leftovers';
// The v5 manifest (identity, start, the catalog's location) and its catalog files.
export {
  captureManifestV5,
  catalogBlockProblem,
  catalogEntriesProblem,
  catalogRootProblem,
  CATALOG_BLOCK_KEYS,
  CATALOG_PART_BYTES,
  CATALOG_SHARD_ENTRIES,
  joinCatalogParts,
  manifestBuildIdInputV5,
  restampManifestV5,
  MANIFEST_KEYS_V5,
  readRuntimeContentSync,
  RUNTIME_CONTENT_MANIFEST_VERSION_5,
  validateManifestV5,
  type CatalogBlockKey,
  type CatalogBlockRow,
  type CatalogEntry,
  type CatalogFile,
  type CatalogFileRef,
  type CatalogRootV5,
  type CatalogSceneRow,
  type CatalogShardRow,
  type CaptureManifestV5Input,
  type CaptureManifestV5Result,
  type CaptureSceneV5,
  type ExpandedRuntimeContent,
  type ManifestAssetInputV5,
  type RuntimeContentManifestV5,
} from './manifest-v5';

export { serializeCanonical } from './normalize';

// The engine module registry + the declared-dependency resolver.
export {
  BEHAVIOR_PACKAGE_MODULES,
  ENGINE_MODULES,
  ENGINE_MODULE_IDS,
  MODULE_IDS,
  PHYSICS_3D_MODULE_ID,
  PORT_MODULE_IDS,
  type EngineModuleId,
  resolveRequiredModules,
  type EngineModule,
  type ResolveModulesInput,
  type ResolveModulesResult,
  type UnresolvedModule,
} from './modules';

// v4 projects — several scenes, one file each.
export {
  composeV4,
  composeSceneV4,
  migrateProjectV3ToV4,
  validateManifestV2Project,
  validateProjectV4,
  MIGRATED_SCENE_NAME,
  type MigrationV4Result,
  type ProjectManifestV2,
  type ProjectV4,
} from './project-v4';
// What objects name that no rule checks (a prefab's objects, what copies change): a delete asks it.
export { uncheckedReferenceErrors } from './unchecked-references';
// The project.json schemaVersion this build writes, upgrades (6, 7) and refuses (older).
export {
  PROJECT_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION_PLAIN_PREFAB_COPIES,
  PROJECT_SCHEMA_VERSION_SCENE_CAMERA,
  LAST_ENGINE_UPGRADING_OLD_PROJECTS,
  isUpgradedProjectSchemaVersion,
  isRefusedProjectSchemaVersion,
  refusedProjectSchemaMessage,
} from './project-schema';
// Game data the engine no longer has (refused with a text naming it).
export { REMOVED_FROM_ENGINE, REMOVED_COMPONENTS, removedComponentMessage, isRemovedComponent } from './removed-game-data';
export { upgradeSceneModel, sceneCameraAsShot, sceneCamerasAsShots, type UpgradeSceneModelResult } from './upgrade-scene-model';
export { upgradeToSchema8, pendingSchema8Steps, RECORDED_SCHEMA_8_STEPS, SCHEMA_8_STEPS, withRecordedSteps, type Schema8Step, type UpgradeToSchema8Result } from './upgrade-schema-8';
export { MIGRATED_2D_TEXT, RETIRED_DIMENSION_SETTING, UPGRADED_2D_PLANE, migrated2DProblemLines, upgradeToPlanes } from './upgrade-planes';
// The formats the voxel world retired: kept as stored, not read, and reported.
export { REMOVED_CTX_MEMBERS, REMOVED_QUERY_OPS, REMOVED_QUERY_TARGETS, RETIRED_COMPONENTS, RETIRED_CONTENT_ENTRY_ID, RETIRED_CONTENT_KEYS, RETIRED_EDIT_OPS, RETIRED_FORMAT_CODE, RETIRED_GRAPH_KINDS, RETIRED_NODE_PREFIXES, RETIRED_REMOVE_OPS, RETIRED_SCENE_KEY, RETIRED_SETTINGS, RETIRED_SPLINE_SECTIONS, RETIRED_SYSTEM_NAMES, VOXEL_CHAPTER_TOPIC, isRetiredComponent, isRetiredGraphKind, isRetiredNodeType, jsonValueProblem, retiredCopy, validateRetiredValue, type RetiredComponent, type RetiredContentKey, type RetiredObject } from './retired-formats';
export { RETIRED_SYSTEMS_PROBLEM, retiredSystemsProblemLines } from './retired-problems';
export { MIGRATED_2D_KINDS, MIGRATED_2D_PROBLEM, canonicalMigrated2DMarks, migratedComponentOf, validateMigrated2DMarks, withMigrationMarksCleared, type Migrated2DKind, type Migrated2DMarks } from './migrated-2d';
export { linkPrefabCopies, namedList, type LinkPrefabCopiesResult } from './upgrade-linked-copies';
// The materials a game uses (the manifest leaves the others out).
export { materialsInUse, type MaterialUseInput } from './material-use';
// The assigned entity ids (at least six digits; four-digit ids still load).
export { ENTITY_ID_DIGITS, ENTITY_ID_MAX, entityIdAt, nextFreeEntityIdOf } from './entity-ids';
export { SCENE_CAMERA_GONE, validateSceneV4, validateMergedSceneV4, validateInstancesComponent, GLOW_MODE_DEFAULT, LIGHT_MODES, type LightMode, DIRECTIONAL_SHADOW_DEFAULTS, DIRECTIONAL_SHADOW_LIMITS, ENTITY_FLAGS, V4_REGISTRY } from './scene-v3';
export { SCENE_OBJECT_BUDGET_BYTES, sceneDocumentBytes, sceneObjectBytes } from './scene-memory';
export { validateContentV4, isNormalizedContent, ENGINE_TIMING_DEFAULTS } from './content';
// Texture arrays and packed textures.
export { arrayTextureIds, TEXTURE_ARRAY_KIND, MAX_TEXTURE_LAYERS, KTX2_ENCODINGS, canonicalLabels, isAssetLabel, isStoredVertexColors, type Ktx2Encoding } from './content';
// Addresses and labels: what a script may load by name (assets on their records, resources beside theirs).
export { canonicalLoadable, ENV_PRESETS_LIST, isAddress, isLoadable, liveLoadable, loadableAssetIds, loadableResourceIds, loadableRows, loadableRowsProblem, RESOURCE_KIND_TABLE, resourceKindDef, resourceRecordsOf, type LoadableEntry, type LoadableRow, type ResourceKindDef } from './loadable';
// Prefabs spawned into a running game (the snapshot/manifest carry them).
export { PREFAB_EXCLUDED_COMPONENTS, PREFAB_V4_COMPONENTS, canonicalPrefabs, validatePrefabDefinitions } from './content';
// Linked copies: the override format, part paths and ids, nesting cycles, and assembly into plain objects.
export { isPartKey, isPrefabLink, keptPartIds, nestedPrefabIds, partIdStart, partPathKey, partPathOf, prefabNestingCycles, prefabPartId, prefabStageId, prefabStageRootOf, startOfPartId, validatePrefabLink, PART_PATH_SEPARATOR, PREFAB_STAGE_ID_PREFIX, type PrefabFieldOverride, type PrefabFieldRemoval, type PrefabLinkComponent, type PrefabOverride, type PrefabPartRemoval } from './prefab-links';
export { relinkCopy, type RelinkResult } from './prefab-relink';
export { applyPartField, assembleSceneEntities, createPrefabAssembler, sceneObjectsAssembled, flatPrefabEntities, isPrivateProperty, type AssemblyEntity, type AssemblyPrefab, type AssemblyPrefabEntity, type PrefabAssembler, type PrefabAssemblerOptions, type PrefabAssemblyProblem, type PrefabAssemblyProblemCode } from './prefab-assembly';
export { COMPONENT_ENTITY_REFS, componentRefsNaming, mapComponentRefs, mapOverrideRefs, valueAtPath, setValueAtPath } from './prefab-entity-refs';
export { behaviorStartAssets, declarationBytes } from './content-behaviors';
export {
  INSTANCE_FLOATS,
  MAX_INSTANCES,
  type ContentCatalogV4,
  type SceneIndexEntry,
  type StoredVertexColors,
  type InstancesComponent,
  type SceneV4,
} from './types-v3';
// Gameplay building blocks.
export {
  BLOCK_COMPONENT_NAMES,
  BLOCK_COMPONENTS,
  // The blocks' tuning defaults and ranges.
  BLOCK_DEFAULTS,
  BLOCK_TUNING_LIMITS,
  MOVER_MODES,
  SWITCH_MODES,
  // Trigger shapes and modes.
  TRIGGER_MODES,
  TRIGGER_RADIUS,
  TRIGGER_SHAPES,
  TRIGGER_HEIGHT,
  // The generic primitives.
  PATROL_MODES,
  HITBOX_SHAPES,
  PRIMITIVE_DEFAULTS,
  PRIMITIVE_LIMITS,
  type CollectibleComponent,
  // Scene transitions, switch actions, face-velocity models.
  FACE_MOVEMENT_MODES,
  MAX_TRANSITION_UNLOADS,
  MAX_TRANSITION_FADE,
  SWITCH_DEFAULT_ACTION,
  type SceneTransitionAction,
  type PatrolComponent,
  type HitboxComponent,
  // Climb volumes and gravity bodies.
  GRAVITY_SCALE,
  type ClimbVolumeComponent,
  type GravityComponent,
  // Networked objects.
  NET_ID_MAX,
  NET_OBJECT_FIELDS,
  NET_TRANSFORM_FIELDS,
  NET_TRANSFORM_DEFAULTS,
  NET_TRANSFORM_LIMITS,
  type NetObjectComponent,
  type NetTransformComponent,
  type BlockComponentName,
  type AudioSourceComponent,
  type FaceMovementComponent,
  type HealthComponent,
  type MoverComponent,
  type SwitchComponent,
  type TriggerComponent,
} from './blocks';
// What of a scene a character may hold and jump over, and what its controller does with it.
export { CLIMB_EDGE_MAX_Y, CLIMB_MARK_DEFAULTS, CLIMB_MARK_FIELDS, CLIMB_SIDE_MAX_Y, CLIMB_TOP_MIN_Y, LEDGE_FIELDS, LEDGE_LENGTH, climbMarkOf, type ClimbMark, type LedgeComponent } from './climb-marks';
export { CONTROLLER_PARKOUR_FIELDS, CONTROLLER_PARKOUR_LIMITS, DEFAULT_CONTROLLER_PARKOUR, PARKOUR_MOVES, PARKOUR_TAKES, controllerParkourOf, type ControllerParkourSettings, type ParkourMove, type ParkourTake } from './controller-parkour';
// The one counter-name rule (scripts, collectibles and the save loader).
export { COUNTER_NAME_RE, COUNTER_NAME_RULE, isCounterName } from './counter-names';
// The generic node-graph model and the registered graph kinds.
export {
  applyGraphOps,
  canonicalGraphData,
  canonicalGraphDocuments,
  findCycle,
  GRAPH_AUTO_TYPE,
  GRAPH_ITEM_ID_RE,
  graphAssetRefs,
  graphDocumentsContext,
  graphInterface,
  resolveGraphPorts,
  repeatedPorts,
  repeatItems,
  staticNodePorts,
  GRAPH_LIMITS,
  GRAPH_CURVE_LIMITS,
  curveValueError,
  gradientValueError,
  GRAPH_OP_NAMES,
  nodeDef,
  nodeFieldValue,
  nodePorts,
  portCompatibility,
  validateGraphData,
  validateGraphDocument,
  validateGraphDocuments,
  validateGraphOps,
  wouldCycle,
  type GraphComment,
  type GraphContext,
  type GraphConversion,
  type GraphInterfaceDef,
  type GraphNodePorts,
  type GraphPortTypeRule,
  type GraphPortRepeat,
  type GraphData,
  type GraphDocument,
  type GraphEdge,
  type GraphFieldDef,
  type GraphGroup,
  type GraphKindDef,
  type GraphNode,
  type GraphNodeDef,
  type GraphOp,
  type GraphOpsResult,
  type GraphPoint,
  type GraphPortDef,
  type GraphPortRef,
  type GraphPortType,
  type GraphValue,
} from './graph';
export { ANIMATOR_BLEND_GRAPH_KIND, ANIMATOR_GRAPH_KIND, ANIMATOR_LAYER_GRAPH_KIND, ANIMATOR_SPRITE_GRAPH_KIND, GRAPH_KINDS, TEST_GRAPH_KIND } from './graph-kinds';
// Visual scripts (the `behavior` graph kinds, their node catalogue and compile checks).
export {
  BEHAVIOR_API_NODES,
  CALLBACK_EVENT_NODES,
  BEHAVIOR_DATA_TYPES,
  BEHAVIOR_FUNCTION_GRAPH_KIND,
  BEHAVIOR_FUNCTION_ID_RE,
  BEHAVIOR_FUNCTION_KIND,
  BEHAVIOR_GRAPH_KIND,
  BEHAVIOR_GRAPH_LIMITS,
  BEHAVIOR_LIBRARY_GRAPH_KIND,
  BEHAVIOR_LIBRARY_KIND,
  BEHAVIOR_VALUE_TYPES,
  BEHAVIOR_VARIABLE_KINDS,
  BEHAVIOR_VARIABLE_NAME_RE,
  DATA_TYPE_DEFAULT,
  REQUIRED_CORE_FIELDS,
  VARIABLE_PORT_TYPE,
  VARIABLE_PROPERTY_TYPE,
  axesOptions,
  behaviorApiSpec,
  behaviorFunctionInterface,
  behaviorGraphContext,
  behaviorGraphDeclaration,
  behaviorNodePhases,
  behaviorOwnedTransforms,
  behaviorScriptGraphs,
  calleeScope,
  checkBehaviorGraph,
  enumOptions,
  eventPhase,
  isVariableAccess,
  parseVariableValue,
  scopedNodeId,
  variableLabel,
  variableNodesOf,
  variableProperty,
  variableTypeOf,
  variableVisibility,
  type BehaviorFunctionRecord,
  type BehaviorGraphProblem,
  type BehaviorScriptEnv,
  type BehaviorScriptGraph,
  type BehaviorValueType,
  type BehaviorVariableKind,
} from './behavior-graph';
export { BEHAVIOR_API_SKIPPED } from './behavior-api.generated';
export type { BehaviorApiArg, BehaviorApiNodeSpec, BehaviorApiOutput, BehaviorApiStep, BehaviorApiValue, BehaviorDataType } from './behavior-api';
// Shared script libraries (content.scriptLibraries) and behavior library pins.
export {
  SCRIPT_LIBRARY_ENTRY,
  SCRIPT_LIBRARY_IMPORT_PREFIX,
  SCRIPT_LIBRARY_LIMITS,
  applyScriptLibraryPatch,
  canonicalScriptLibraries,
  canonicalScriptLibrary,
  scriptLibraryContainerText,
  scriptLibraryDependents,
  scriptLibraryDigest,
  scriptLibraryPathProblem,
  scriptLibrarySetKey,
  validateLibraryPins,
  validateScriptLibraries,
  validateScriptLibrary,
} from './script-libraries';
export type { BehaviorLibraryPin, ScriptLibrary, ScriptLibraryFile, ScriptLibraryPatch } from './script-libraries';
// Project UI documents and themes (content.uiDocuments / uiThemes, shell.screens).
export {
  UI_EASINGS,
  UI_ENGINE_ACTIONS,
  UI_DEPRECATED_ENGINE_ACTIONS,
  UI_GENERIC_FONTS,
  UI_LIMITS,
  UI_SAVE_SLOTS,
  UI_INPUT_KEY_CODES,
  UI_INPUT_MAX_CHARS,
  UI_INPUT_MAX_KEYS,
  UI_SCALE_MODES,
  UI_SOUND_EVENTS,
  UI_TWEEN_KINDS,
  UI_WIDGET_TYPES,
  canonicalUiDocument,
  canonicalUiDocuments,
  canonicalUiTheme,
  canonicalUiThemes,
  uiAssetRefs,
  uiBindPathProblem,
  uiDocumentPerPlayer,
  uiDocumentsForRuntime,
  uiItemKeyProblem,
  uiTextPlaceholders,
  uiImageRectProblem,
  validateUiDocument,
  validateUiDocuments,
  validateUiReferences,
  validateUiStyle,
  validateUiTheme,
  validateUiThemes,
} from './ui-documents';
export type { RuntimeUiDocumentRow, UiAction, UiBindable, UiBinding, UiColor, UiDocument, UiDocumentRefs, UiEasing, UiEngineAction, UiIcon, UiImageRect, UiScalar, UiScaleMode, UiSounds, UiStyle, UiStyleValues, UiTheme, UiTween, UiTweenKind, UiWidget, UiWidgetType, UiWorldAnchor } from './ui-documents';
export { UI_DESCRIPTORS, type UiDescriptors } from './ui-descriptors';
// Visual effects (content.effects, the effect component) and the effect graph kind.
export {
  EFFECT_ATTRIBUTES,
  EFFECT_ATTRIBUTE_TYPES,
  EFFECT_BLEND_MODES,
  EFFECT_CONTEXTS,
  EFFECT_CONTEXT_FLOWS,
  EFFECT_CONTEXT_LAYOUT,
  EFFECT_EVENTS,
  EFFECT_GRAPH_KIND,
  EFFECT_GRAPH_LIMITS,
  EFFECT_MAX_PARTICLES,
  EFFECT_SHADING,
  EFFECT_VALUE_TYPES,
  effectFieldDefault,
  newEffectSystemGraph,
  type EffectContext,
  type EffectValueType,
} from './effect-graph-kinds';
export {
  EFFECT_DEFAULTS,
  EFFECT_LIMITS,
  EFFECT_PARAMETER_TYPES,
  canonicalEffect,
  canonicalEffectComponent,
  canonicalEffects,
  effectAssetRefs,
  effectComponentErrors,
  effectMaterialRefs,
  effectsForRuntime,
  effectGraphContext,
  effectParameterPortType,
  effectParameterValueError,
  effectSystemOwnerId,
  parseEffectSystemOwnerId,
  validateEffect,
  validateEffectComponent,
  validateEffectParameters,
  validateEffects,
  type EffectComponent,
  type EffectDef,
  type EffectParameter,
  type EffectParameterType,
  type EffectSystem,
} from './effects';
// Kits (content.kits): a trim sheet, presets, block types and piece slots as one editor-side item.
// Dressings (content.dressings): what grows on the voxel materials that name them (voxel.dressing), as ordered species entries.
export { canonicalDressing, canonicalDressings, DRESSING_CLASSES, DRESSING_COVER_FIELDS, DRESSING_COVER_PLACEMENT_FIELDS, DRESSING_DRAWING_FIELDS, DRESSING_FORMAT, DRESSING_LARGE_FIELDS, DRESSING_LAST_LEVEL_TRIANGLES_ADVISED, DRESSING_LIMITS, dressingModels, dressingSpeciesRule, namedDressings, PLANT_BRUSH_LIMITS, validateDressing, validateDressings, type DressingAreaBox, type DressingClass, type DressingConditions, type DressingDef, type DressingNoise, type DressingSpecies } from './dressing';
export { BIOME_FORMAT, BIOME_LIMITS, BIOME_REFUSED_CONDITIONS, biomeGroundIds, biomeMissingMaterials, canonicalBiome, canonicalBiomes, validateBiome, validateBiomes, type BiomeDef, type BiomeMissingMaterial, type BiomeRule } from './biome';
// Sprite sheets (content.spriteSheets): images cut into frames and the animations of a flat figure; edits as patches; what Problems says of them.
export {
  canonicalSpriteSheet, canonicalSpriteSheets, SPRITE_DIRECTION_SETS, SPRITE_DIRECTIONS, SPRITE_LIMITS, SPRITE_PAGE_MAPS, SPRITE_SHEET_FORMAT, spriteDirectionFrames, spriteFrame, spriteSheetTextures, validateSpriteSheet, validateSpriteSheets,
  type SpriteAnimation, type SpriteDirection, type SpriteDirectionFrames, type SpriteFrame, type SpriteFrameRow, type SpritePage, type SpriteSheet, type SpriteStepRow,
} from './sprite-sheet';
export { applySpriteSheetPatch, SPRITE_PATCH_FIELDS, spriteGridFrames, spriteSheetDiff, type SpriteGrid, type SpriteSheetPatch } from './sprite-sheet-edit';
export { closeSpriteFrames, COMPRESSED_BLOCK_PX, spriteSheetProblems, spriteUseProblems, type SpriteSheetProblem } from './sprite-sheet-check';
export { entitySpriteSheet, shippedSpriteSheets } from './sprite-sheet-use';
export { spriteTimings, spriteTimingsProblem, type SpriteAnimationTiming, type SpriteTiming } from './sprite-timing';
export {
  canonicalSprite,
  SPRITE_COMPONENT_LIMITS,
  SPRITE_DEFAULTS,
  SPRITE_FACINGS,
  SPRITE_FIELDS,
  SPRITE_LOOK_FIELDS,
  SPRITE_TURNS,
  validateSpriteComponent,
  type SpriteComponent,
  type SpriteFacing,
  type SpriteLookOverride,
  type SpriteTurn,
} from './sprite';
// The voxel source of the rule scatter core: a chunk's cover points from its cells and its materials' dressings.
export { bakedSpeciesRule, VOXEL_COVER_JOB, VOXEL_COVER_REACH_M, voxelCoverJobHandlers, voxelCoverOfCells, voxelCoverPoints, voxelCoverTable, voxelCoverTransfer, voxelPointScatterSurface, voxelScatterSurface, voxelSurfaceReader, type PointSurfaceSource, type VoxelCoverDressing, type VoxelCoverInput, type VoxelCoverOutput, type VoxelCoverSet, type VoxelCoverTable, type VoxelSpeciesSurface, type VoxelSurfaceReader } from './voxel-dressing-source';
export { coverGroundTint, coverSpeciesCoverage, coverSpeciesReachM, modelDrawnAlbedo, modelFootprintM2, voxelCoverTints, type CoverGroundTint, type CoverModelRead, type CoverTexels, type CoverSpeciesPart, type CoverTintReads } from './voxel-cover-tint-source';
// The large-plant set: the dressings' large species placed by their rules on a voxel world's ground, tile by tile, with overrides.
export { brushPlantsOf, canonicalPlantOverrides, changedLargeAreaBoxes, changedLargeMaterials, changedPlantTiles, decodePlantOverrides, decodePlantTile, effectivePlants, encodePlantOverrides, encodePlantTile, largePlantsOfTile, largePlantTable, NO_PLANT_OVERRIDES, parsePlantKey, PLANT_TILE_M, plantBrushError, plantKey, plantPoseError, plantReachM, plantsByTile, plantsWithin, plantTileKey, plantTileOf, plantTilesOfRect, PLANTS_FORMAT, shippedPlantOf, tableHasPlants, type AddedPlant, type LargePlant, type PlacedPlant, type PlantOverrides, type PlantPose, type PlantTileList } from './large-plants';
// Voxel kits (content.voxelKits): a material type's detail pieces as slots (one a case), shipped whole.
export { canonicalVoxelKit, canonicalVoxelKits, validateVoxelKit, validateVoxelKits, voxelKitFormatOf, voxelKitImages, voxelKitMeshes, KIT_LIMITS, KIT_MATERIAL_TEXTURE_SLOTS, VOXEL_KIT_FORMAT, VOXEL_KIT_LIMITS, type VoxelKit, type VoxelKitDamage, type VoxelKitImage, type VoxelKitJson, type VoxelKitMesh, type VoxelKitSlot, type VoxelKitSlotMesh } from './voxel-kit';
export { GAME_DATA_DEPTH_MAX, isGameData, validateGameData, type GameDataJson } from './game-data';
export { canonicalMaterialPhysical, canonicalMaterialProfile, canonicalMaterialProfiles, ENGINE_MATERIAL_PROFILES, materialProfilesOf, mergeGameData, PHYSICAL_DEFAULTS, PHYSICAL_LIMITS, resolveMaterialPhysical, validateMaterialPhysical, validateMaterialProfile, validateMaterialProfiles, withProfileGameData, withResolvedPhysics, type MaterialGameData, type MaterialPhysical, type MaterialProfile, type PhysicalValues, type ResolvedPhysical } from './material-profiles';
export { ACOUSTICS_FIELDS, acousticsOf, colliderEchoOf, colliderMuffleOf, OBJECT_ACOUSTICS, SMALL_OBJECT_MUFFLE, soundStrengthOf, type Acoustics, type ColliderAcousticContext } from './acoustics';
export { boundVoxelKits, canonicalMaterialVoxel, freeVoxelId, newMaterialId, resolvedVoxelParts, isVoxelBlendMetres, isVoxelMaterial, MATERIAL_BADGES, materialBadges, MATERIAL_FAMILIES, materialFamilyOf, voxelMaterialInfos, type MaterialBadge, type VoxelMaterialInfo, mergeMaterialVoxel, namedVoxelIds, validateMaterialVoxel, validateVoxelMaterialRules, VOXEL_MATERIAL_LIMITS, VOXEL_MATERIAL_USES, VOXEL_SURFACES, VOXEL_TEXTURE_MAPS, voxelGasLook, type VoxelGasLookResolved, voxelSurfaceSet, voxelSoundRefs, voxelTextureRefs, voxelTileMetresDefault, voxelUseTakesKit, voxelDamageInfos, voxelDamageLooks, voxelDressingIds, type VoxelGasLook, type BindableKit, type BindableMaterial, type MaterialFamily, type MaterialVoxel, type VoxelMaterialUse, type VoxelSurface, type VoxelTextureMap, type VoxelTextureSet } from './voxel-materials';
export { canonicalVoxelDamage, DAMAGE_EDGES, damageLooksOf, validateVoxelDamage, VOXEL_DAMAGE_FIELDS, VOXEL_DAMAGE_LIMITS, voxelBreakInsides, voxelDamageInfo, voxelDamageProblems, voxelDamageRefs, type DamageEdge, type VoxelDamage, type VoxelDamageInfo, type VoxelDamageLook, type VoxelRubble } from './voxel-damage';
export { canonicalVoxelFluid, FLUID_DEFAULTS, FLUID_FIELDS, FLUID_GROUPS, FLUID_PRESET_MAX_LENGTH, mergeVoxelFluid, resolveVoxelFluid, validateVoxelFluid, voxelFluidRefs, waterParamsAsFluid, type FluidGroup, type ResolvedVoxelFluid, type VoxelFluid } from './voxel-fluid';
export { FLUID_PRESET_NAMES, FLUID_PRESETS, fluidPreset, liquidPresetMaterial, presetIsFull, type FluidPreset, type FluidPresetName } from './fluid-presets';
export { flowFieldOf, flowScales, fluidSettleRates, fluidSoundsById, fluidWavesById, riverCourse, sceneFlowGuides, sourceWaterBodies, splineFlowGuide, type FlowMaterial, type SettleMaterial, type SourceBodyMetres } from './fluid-flow';
export { hasVoxelSurfaceTextures, VOXEL_AUTHORED_TEXEL_DENSITY, VOXEL_NO_LAYER, VOXEL_ORM_ABSENT, VOXEL_ARRAY_MAX_BYTES, VOXEL_POOL_MAX_LAYERS, voxelArrayLayers, voxelPoolSetBytes, voxelPoolSlotEdge, voxelPoolSlots, voxelMapAbsentLayer, voxelMaterialFaces, voxelSurfaceTextures, type VoxelMaterialFaces, type VoxelSurfaceTextures, type VoxelTexturedMaterial } from './voxel-surface-textures';
export { canonicalVoxelMaterialMaps, VOXEL_MAP_ENCODINGS, VOXEL_MAP_ID_PREFIX, voxelMaterialMapIndex, voxelMaterialMapKey, voxelMaterialMapsProblem, type VoxelMapEncoding, type VoxelMaterialMapRow } from './voxel-material-maps';
export { ktx2FullChainLevels, VOXEL_SET_KTX2_HOW, voxelSetFileProblemLine, voxelSetFileProblems, voxelSetShapeProblemLine, voxelSetShapeProblems, voxelSetTextureRefusal, voxelSetTextureShape, voxelSetTextures, type VoxelSetFileProblem, type VoxelSetTextureRecord } from './voxel-set-files';
export { seamOverlapPairs, type SeamOverlapPair, type SeamPairKit } from './voxel-seam-pairs';
export { VOXEL_KIT_ENVELOPE, voxelKitCheck, voxelKitCheckState, worldVoxelKitCheck, voxelKitMeshFacts, voxelKitMeshKey, type VoxelKitAssets, type KitCheckState, type VoxelKitCheckReport, type VoxelKitCheckRow, type VoxelKitMeshFacts, type VoxelKitPieceReport } from './voxel-kit-check';
export { DRAFT_TRIM_LAYOUT, kitTrimLayout, TRIM_LAYOUTS, trimRegionAt, type TrimLayout, type TrimRegion, type VoxelKitSheetLayout } from './voxel-trim-layout';
// The camera framework's data (virtual cameras and camera paths).
export {
  CAMERA_BLENDS,
  CAMERA_PATH_FIELDS,
  CAMERA_PATH_LIMITS,
  CAMERA_RAIL_MODES,
  FIRST_PERSON_PITCH_DEFAULTS,
  VIRTUAL_CAMERA_DEFAULTS,
  VIEW_LENS_DEFAULTS,
  DEFAULT_VIEW_POSE,
  DEFAULT_VIEW_ID,
  GROUND_FORWARD_MIN,
  viewLensOf,
  VIRTUAL_CAMERA_FIELDS,
  VIRTUAL_CAMERA_LIMITS,
  VIRTUAL_CAMERA_RIGS,
  canonicalCameraPath,
  canonicalVirtualCamera,
  CAMERA_OCCLUSION_MODES,
  virtualCameraOcclusion,
  CAMERA_EXPOSURE_METERING,
  type CameraExposureMetering,
  type CameraOcclusion,
  validateCameraPathComponent,
  validateVirtualCameraComponent,
  CAMERA_REGION_DEFAULTS,
  CAMERA_REGION_FIELDS,
  CAMERA_REGION_LIMITS,
  canonicalCameraRegion,
  validateCameraRegionComponent,
  type CameraRegionComponent,
  type CameraBlendStyle,
  type CameraPathComponent,
  type CameraRailMode,
  type VirtualCameraComponent,
  type VirtualCameraRig,
} from './cameras';
// Sockets (an entity on a node of another entity's model) and model rigs as simulation data.
export {
  SOCKET_ATTACH_CONFLICTS,
  SOCKET_ATTACH_FIELDS,
  SOCKET_ATTACH_LIMITS,
  canonicalSocketAttach,
  validateSocketAttachComponent,
  type SocketAttachComponent,
} from './sockets';
export {
  VIEW_ATTACH_CONFLICTS,
  VIEW_ATTACH_FIELDS,
  VIEW_ATTACH_LIMITS,
  canonicalViewAttach,
  validateViewAttachComponent,
  type ViewAttachComponent,
  type ViewAttachOverride,
} from './view-attach';
export {
  MODEL_SKELETON_MODES,
  PART_BONES_LISTED,
  PART_SLOT_RE,
  PARTS_FIELDS,
  canonicalParts,
  canonicalSkinJoints,
  missingPartBones,
  skinJointNames,
  validateModelSkeleton,
  validatePartsComponent,
  validateSkinJoints,
  type ModelSkeletonMode,
  type ModelSkinJoints,
  type PartSlot,
  type PartsComponent,
} from './parts';
export { SPRING_WIND_MAX, validateModelSprings, type ModelSprings } from './springs';
export { PART_BIND_TOLERANCE, bindError, partBindMismatchMessage, partBindPaletteOf, partBindProblem, partBonesMissingMessage, solvePartBind, type PartBindFit, type PartBindPalette, type PartBindProblem, type PartSkinBinds } from './part-binds';
export {
  MODEL_RIG_LIMITS,
  glbHasSkins,
  packRigChannels,
  readModelRig,
  rigClipChannels,
  readModelSkins,
  rigNodeNames,
  sanitizeRigNodeName,
  validateModelRig,
  type ModelRig,
  type ModelRigChannel,
  type ModelRigClip,
  type ModelRigNode,
  type ModelSkinBones,
  type RigInterpolation,
  type RigPath,
} from './model-rig';
export { findFeet, findHands } from './body-bones';
// The material node catalogue (material graphs and material functions).
export { FLAT_NORMAL_TEXEL, TEXTURE_ABSENT_VALUES, type TextureAbsent } from './material-graph-kinds';
export { MATERIAL_BUILTIN_SOURCES, MATERIAL_DATA_MAX, MATERIAL_FUNCTION_GRAPH_KIND, MATERIAL_GRAPH_KIND, MATERIAL_PARAMETER_TYPES, MATERIAL_VALUE_TYPES, type MaterialParameterType } from './material-graph-kinds';
// An animator controller's layers and blend trees as graphs (owner kind `animator`).
export { ANIMATOR_ANY, ANIMATOR_ENTRY, ANIMATOR_ENTRY_WIRE, ANIMATOR_OUT, animatorBlendStateOf, animatorGraphOf, animatorLayerOf, animatorOwnerId, animatorTransitionPairs, applyAnimatorGraph, parseAnimatorOwnerId, type AnimatorGraphWrite, type AnimatorOwnerTarget } from './animator-graph';
// Input actions.
export {
  canonicalInput,
  DEFAULT_INPUT,
  DEFAULT_INPUT_3D,
  defaultInputFor,
  INPUT_ACTION_TYPES,
  INPUT_MAPS,
  VIRTUAL_PAD_ID,
  INPUT_ACTIONS_BOUND,
  INPUT_SETTINGS_MAX_BYTES,
  MOVE_QUANTUM,
  quantizeMove,
  validateInput,
  type InputAction,
  type InputActionType,
  type InputBinding,
  type InputConfig,
  // Pointer bindings and the cursor per map.
  CURSOR_MODES,
  POINTER_AXES,
  POINTER_UNITS,
  POINTER_BUTTONS,
  type CursorMode,
  type PointerAxisName,
  type PointerUnit,
  type PointerButtonName,
  // The project's own input maps.
  projectInputMaps,
  type InputMapName,
  // The hold modifier and the project's glyph images.
  GAMEPAD_FAMILIES,
  type GamepadFamily,
  PAD_STYLES,
  padStyleOf,
  type PadStyle,
  GLYPH_KEY_RE,
  HOLD_BINDING_KINDS,
  PAD_BINDING_KINDS,
  PAD_BUTTON_NAMES,
  TOUCHPAD_BINDING_KINDS,
  UNIT_BINDING_KINDS,
  BINDING_FITS,
  SWIPE_DIRECTIONS,
  type SwipeDirection,
  MAX_ACTION_VALUE,
  MAX_PIXEL_AMOUNT,
  INPUT_PAD_SLOTS,
  INPUT_HOLD_MAX,
  INPUT_HOLD_MIN,
} from './input';
// Game modes (content.modes), behavior groups and the behaviorGroup component.
export {
  MODE_BLENDS,
  MODE_DEFAULTS,
  MODE_LIMITS,
  MODE_NAME_RE,
  MODE_PHYSICS,
  MODE_UNGROUPED,
  behaviorGroupErrors,
  canonicalBehaviorGroup,
  canonicalMode,
  canonicalModes,
  modesForRuntime,
  validateBehaviorGroupComponent,
  validateBehaviorGroups,
  validateMode,
  validateModeReferences,
  validateModes,
  validateModeTransition,
} from './modes';
export type { BehaviorGroupComponent, GameMode, ModeBlend, ModePhysics, ModeTransition, ModeUngrouped, RuntimeModes } from './modes';
// The event → cue table.
export { ENGINE_EVENT_TYPES, EVENT_CUE_BUSES, EVENT_CUE_FIELDS, EVENT_CUE_LIMITS, EVENT_CUE_SOURCES, canonicalEventCue, canonicalEventCues, validateEventCue, validateEventCueReferences, validateEventCues, type EventCue } from './event-cues';
// The players of a game.
export { completeRosterEntry, localJoin, localPlayerId, MAX_PLAYER_NAME, MAX_ROSTER_ENTRIES, playerNameProblem, PLAYER_ID_RE, startingRoster, validateRoster, validateRosterEntry, type RosterDriveEntry, type RosterEntry, type RosterJoinEntry, type RosterLeaveEntry } from './roster';
export { MAX_LOCAL_PLAYERS, MAX_PLAYERS, PLAYERS_FIELDS, PLAYER_ARRIVE_PLACES, PLAYER_JOIN_WAYS, PLAYER_UNPLAYED_WAYS, canonicalPlayers, controllerPlayerOf, isPlayerSlot, resolvePlayers, validatePlayers, validatePlayersReferences, type PlayerArrivePlace, type PlayerJoinWay, type PlayerUnplayed, type PlayersConfig, type ResolvedPlayers } from './players';
export { PLAYER_SCREEN_DEFAULTS, PLAYER_SCREEN_MODES, resolvePlayerScreen, screenPartPx, screenPartsOf, validatePlayerScreen, type PlayerScreen, type PlayerScreenMode, type ResolvedPlayerScreen, type ScreenPart } from './player-screens';
export { aimShare, dynamicParts, type DynamicPart, type OutlinePoint, type ScreenAim } from './screen-aim';
// Online play: how a game is hosted and what whoever runs a server may choose; what is the same for everybody.
export { SERVER_SETTINGS_FILE, defaultServerSettings, hostedServerSettings, readServerSettings, serverGameOf, serverSettingsText, type HostedSettings, type ServerGame, type ServerManifest, type ServerSettings, type ServerSettingsResult } from './server-settings';
export { GAME_OPTION_FIELDS, GAME_OPTION_TYPES, ONLINE_DEFAULTS, ONLINE_FIELDS, ONLINE_LIMITS, canonicalOnline, gameOptionProblem, gameOptionValues, resolveOnline, validateOnline, validateOnlineReferences, type GameOption, type GameOptionType, type GameOptionValue, type OnlineConfig, type ResolvedOnline } from './online';
export { SHARED_KINDS, SHARING_FIELDS, SHARING_WAYS, canonicalSharing, sharedObjects, sharingOf, validateSharingComponent, type SharedObject, type SharingComponent, type SharingObject, type SharingWay } from './sharing';
export { SHELL_FIELDS, SHELL_SCREENS, SHELL_SIMULATE, canonicalShell, validateShell, validateShellReferences, type GameShell, type ShellOwnScreen, type ShellScene, type ShellScreen, type ShellSimulate } from './shell';
export { CHARACTER_FEEDS, type AnimatorFed, type AnimatorFeed } from './animator-feeds';
// The old modelAnimation profile becomes an animator controller on open.
export { glbClipDurations, LEGACY_CROSSFADE_SECONDS, LEGACY_RUN_SPEED_EPS, migrateModelAnimations, type ClipDurationOf, type ModelAnimationMigration } from './animator-migrate';
// Animator controllers.
export {
  ANIMATOR_CONDITION_OPS,
  ANIMATOR_PARAMETER_TYPES,
  ANIMATOR_RESERVED_GRAPH_ID_RE,
  animatorAssetIds,
  animatorFamily,
  animatorMatches,
  animatorsForRuntime,
  animatorStates,
  canonicalAnimatorController,
  canonicalAnimators,
  MAX_ANIMATOR_LAYERS,
  LOOK_AT_LIMITS,
  MATCH_BLEND,
  MATCH_USE_LABELS,
  MATCH_USES,
  MAX_BLEND_GROUND_SPEED,
  MAX_LAYER_MASK,
  MAX_MATCH_CLIPS,
  motionClips,
  validateAnimatorComponent,
  validateAnimatorController,
  validateAnimators,
  type AnimatorBlendChild,
  type AnimatorClipRef,
  type AnimatorComponent,
  type AnimatorCondition,
  type AnimatorConditionOp,
  type AnimatorController,
  type AnimatorEvent,
  type AnimatorFamily,
  type AnimatorLayer,
  type AnimatorLayout,
  type AnimatorLookAt,
  type AnimatorLookAtBone,
  type AnimatorMatchClip,
  type AnimatorMatchMotion,
  type AnimatorMotion,
  type AnimatorParameter,
  type AnimatorParameterType,
  type AnimatorState,
  type AnimatorTransition,
  type MatchUse,
} from './animator';
// Baked lighting.
export {
  canonicalLighting,
  canonicalSurfaceBake,
  lightingBakeIsOld,
  LIGHTMAP_SOURCES,
  MAX_SURFACE_BAKE_FILES,
  SURFACE_BAKE_LEVELS,
  MAX_LIGHTMAP_ATLASES,
  MAX_LIGHTMAP_ENTRIES,
  MAX_BAKED_LIGHTS,
  validateLighting,
  validateLightingBake,
  validateSurfaceBake,
  type LightingBake,
  type LightingEntry,
  type SurfaceBake,
  type LightingMap,
} from './lighting';
// Probe grids (baked indirect light).
export * from './probe-grids';
// Wind: the scene's global wind, wind zones and the field they make.
export * from './wind';
// The wind's gust pattern: its bytes, its scroll and how they are read (the renderer's and the simulation's one rule).
export * from './wind-gust';
// The fluid's waves: one function for the simulation and the fluid shader.
export { flatWave, NUMBER_MATH, WAVE_SET, waveAt, waveFraction, waveFractions, waveHeightAt, waveHeightScale, waveSum, type FluidWaves, type WaveAnswer, type WaveInputs, type WaveLine, type WaveMath, type WaveRow, type WaveSum, type WaveWind } from './fluid-waves';
export { effectGraphOfChains, type EffectBlock, type EffectChains } from './effect-chains';
export { FLUID_EFFECT_IDS, FLUID_EFFECT_SPRITE, FLUID_EFFECTS, type FluidEffectKind } from './fluid-effects';
export * from './interactor';
// Physics bodies, the bodies of people and animals, what a knock on either is, and the weight and strength a player pushes them with.
export * from './physics-body';
export * from './character-body';
export * from './walker';
export * from './senses';
export * from './bump-range';
export * from './animation-range';
export * from './impact-fields';
export * from './controller-push';
// A scene's voxel world: which world streams and its settings over the voxel format's defaults.
export * from './voxel-world';
export * from './voxel-draw';
// A building's definition on a scene object: the voxel package's structure record and the grid it owns.
export * from './voxel-structure';
export * from './voxel-portal';
export * from './water-body';
export * from './fog-body';
export * from './scene-objects';
// The voxel worlds a build ships (the catalog's `voxelWorlds` block; the format is the voxel package's).
export type { ShippedPlant, ShippedVoxelFile, ShippedVoxelWorld } from '@thirdlight/voxel';
// Decals: the component, decal layers and decal materials' trim sheet cells.
export * from './decals';
// Vertex paint: the component, instance sets' paint, strokes and paint in path space.
export * from './vertex-paint';
export { canonicalInstanceBounds, instanceBoundsOf, instanceBoundsOfBytes, sameInstanceBounds, validateInstanceBounds, type InstanceBounds } from './instance-bounds';
export * from './vertex-paint-stroke';
export * from './vertex-paint-paths';
// A small seeded generator (the editor's decal stamps draw their turns and sizes from it, as the generators do).
// Decal pages: where a build's decal images sit on texture arrays (rectangles, gutters, mip caps).
export * from './decal-pages';
export * from './decal-page-report';
// The decal clipper: a clipped decal's mesh cut from its receivers' triangles inside its box.
export * from './decal-clip';
// What a clipped decal's mesh is kept by: the key of its inputs and the mesh as bytes.
export * from './decal-clip-cache';
// A clipped decal's mesh as a GLB ("Bake to model").
export * from './decal-clip-glb';
// Materials, material mappings and the environment (a scene's look, the project's quality and presets).
export {
  canonicalEnvironment,
  canonicalMaterialMapping,
  canonicalMaterials,
  DEFAULT_WIND,
  MATERIAL_PARAMS,
  MATERIAL_SHADERS,
  MATERIAL_SLOT_ALL,
  MATERIAL_TEXTURE_SLOTS,
  materialParamError,
  // Graph materials (exposed parameters, the graph, the runtime view).
  canonicalMaterialParameters,
  MATERIAL_PARAMETER_KEY_RE,
  materialGraphContext,
  materialParameterPortType,
  materialParameterValueError,
  materialsForRuntime,
  materialFunctionsForRuntime,
  materialTextureRefs,
  graphForRuntime,
  MAX_MATERIAL_PARAMETERS,
  MATERIAL_EXTRA_LAYERS_MAX,
  validateMaterialGraph,
  validateMaterialParameters,
  canonicalMaterialParams,
  materialOverrideErrors,
  validateMaterialParamsComponent,
  type MaterialParamsComponent,
  type MaterialParameter,
  type MaterialParameterValue,
  type MaterialValue,
  MAX_MATERIAL_SLOTS,
  MATERIAL_LAYER_NAME_MAX,
  validateEnvironment,
  validateQualityLevels,
  validateMaterialMapping,
  validateMaterials,
  // Material instances.
  MAX_MATERIAL_INSTANCE_DEPTH,
  resolveMaterial,
  resolveMaterialInstances,
  validateMaterialInstances,
  validateFogVolumeComponent,
  MAX_FOG_VOLUMES,
  canonicalSceneEnvironment,
  environmentTextureRefs,
  SCENE_ENVIRONMENT_FIELDS,
  SKY_CLOUD_DEFAULTS,
  SKY_CLOUD_TIME_MAX,
  SKY_ROTATION_MAX,
  sceneEnvironmentIsEmpty,
  validateSceneEnvironment,
  type SceneEnvironment,
  type EnvironmentConfig,
  type FogConfig,
  type HeightFogConfig,
  BLOOM_DEFAULTS,
  BLOOM_LIMITS,
  HEIGHT_FOG_DEFAULTS,
  HEIGHT_FOG_LIMITS,
  validateHeightFog,
  type FogVolumeComponent,
  type FogVolumeOverride,
  type PostConfig,
  type SkyConfig,
  type MaterialDef,
  type MaterialParamType,
  type MaterialParamValue,
  type MaterialShader,
  type WindConfig,
  WET_ALBEDO_SCALE,
  WET_ROUGHNESS,
  // What each shader type is called on screen, and what it reads and writes.
  MATERIAL_SHADER_LABELS,
  MATERIAL_DECLARATION_KEYS,
  MATERIAL_DECLARATIONS,
  type MaterialDeclaration,
  type MaterialDeclarationKey,
  type MaterialDeclarationWhen,
} from './materials';
export { MATERIAL_ALPHA_CUTOFF_DEFAULT, projectMaterialAlpha, type ProjectMaterialAlpha } from './material-alpha';
// What a material reads and writes: a shader's from the table, a graph's inferred from its nodes.
export { graphDeclaration, heightAlphaParams, materialDeclaration, materialReads, shaderDeclaration, type MaterialReadsContext } from './material-reads';
// Per-layer texture slots of graph materials (Play and the export assemble arrays from them).
export { fillLayerId, parseFillLayer, textureSlotFill } from './texture-slots';
export { hasTextureSlots, heightAlphaTextures, heightSlotKeys, isTextureSlots, layeredForDraw, materialSlotTextureRefs, materialTextureSlotSets, parseTextureSlotSetKey, textureSlotLayers, textureSlotMode, textureSlotSetKey, textureSlotsError, TRIM_GROUP_KEY, withAssembledSlots, type TextureSlotSet } from './texture-slots';
export { BIPLANAR_DISTANCE, LAYER_NOT_READ, LAYER_READS, LAYER_SETTINGS, LAYERED_TEXTURES, layeredMaterial, layerSheetMismatches, layerSheetRows, TEMPLATE_LAYERS, trimSurfaceMaterial, UV_SOURCES, withLayerSheetRows, WORLD_UV_PERIOD_METRES } from './layered-surface';

// Environment presets (named looks scripts switch or blend to).
export {
  ENVIRONMENT_LIGHT_TYPES,
  ENVIRONMENT_PRESET_LIMITS,
  canonicalEnvironmentPresets,
  environmentPresetTextureRefs,
  validateEnvironmentPatch,
  validateEnvironmentPresets,
  type EnvironmentLightType,
  type EnvironmentLookParts,
  type EnvironmentPreset,
  type EnvironmentPresetLight,
  type EnvironmentPresetLightmap,
} from './environment-presets';

// The component and content descriptor registry (pure data).
export {
  ASSET_KINDS,
  IMPORT_EXTENSIONS,
  importKindOf,
  COMPONENT_ICONS,
  DESCRIPTORS,
  HANDLE_KINDS,
  HANDLE_ROLES,
  type AssetRefFieldDescriptor,
  type BoolFieldDescriptor,
  type ColorFieldDescriptor,
  type ComponentAdd,
  type ComponentDescriptor,
  type ComponentIcon,
  type IconCondition,
  type IconCount,
  type IconVariant,
  type CreateEntryDescriptor,
  type ComponentRelation,
  type ComponentsFieldDescriptor,
  type ContentBlockDescriptor,
  type DescriptorAssetKind,
  type DescriptorJson,
  type DescriptorRefTarget,
  type DescriptorRegistry,
  type DescriptorScalar,
  type DescriptorStringFormat,
  type DescriptorUnit,
  type EntityRefFieldDescriptor,
  type EnumFieldDescriptor,
  type EnumOption,
  type FieldCondition,
  type FieldDescriptor,
  type FieldType,
  type HandleDescriptor,
  type HandleKind,
  type IntFieldDescriptor,
  type JsonFieldDescriptor,
  type ListFieldDescriptor,
  type MapFieldDescriptor,
  type NumberFieldDescriptor,
  type ObjectFieldDescriptor,
  type QuatFieldDescriptor,
  type RefFieldDescriptor,
  type SceneRefFieldDescriptor,
  type SignalFieldDescriptor,
  type StringFieldDescriptor,
  type VecFieldDescriptor,
} from './descriptors';

// Generic component access for scripts (ctx.entity): the table and the write check.
export {
  SCRIPT_ACCESS_SCHEMA_VERSION,
  SCRIPT_OBJECT_COMPONENT,
  checkScriptPatch,
  scriptAccessTable,
  scriptComponentAccess,
  scriptSnapshot,
  type ScriptAccessTable,
  type ScriptComponentAccess,
  type ScriptPatchResult,
  type ScriptWriteCode,
  type ScriptWriteProblem,
} from './script-fields';

// Block layers, terrain, splines, scatter and generated architecture.
export * from './index-level-building';
// The instance brush (paint and erase copies of an instance set on a surface).
export {
  INSTANCE_BRUSH_DEFAULTS,
  INSTANCE_BRUSH_LIMITS,
  INSTANCE_BRUSH_REACH,
  StrokeCandidates,
  applyInstanceStroke,
  candidateDrop,
  copyRotation,
  instanceStrokeError,
  strokeCandidates,
  type BrushVec3,
  type InstanceBrush,
  type InstanceSetSpace,
  type InstanceStroke,
  type InstanceStrokeMode,
  type InstanceStrokeResult,
  type StrokeCandidate,
  type StrokeSurfaceDrop,
  type StrokeSurfaceSample,
} from './instance-brush';
// World matrices over a scene's hierarchy (the command layer and the editor read world places alike).
export { compose, decompose, IDENTITY, invert, multiply, placeInWorld, pointInParent, worldMatrix, type HierarchyNode, type Mat4 } from './world-matrix';
export { PNG_DECODE_MAX_PIXELS, decodeBase64, decodePngRgba, encodeBase64, inflateZlib, type DecodedPng, type PngDecodeOptions } from './png-decode';
// The project save schema (save document, slots, sections, settings document).
export {
  SAVE_LIMITS,
  SAVE_META_KEY_RE,
  saveSlotMetaProblem,
  SAVE_SECTIONS,
  saveWorldMode,
  SAVE_THUMBNAIL_DEFAULT,
  SETTINGS_ENGINE_BINDINGS,
  SETTINGS_LOOK_BINDINGS,
  SETTINGS_PAD_BINDINGS,
  SETTINGS_VOLUME_BINDINGS,
  isLookBinding,
  isLookSwitch,
  isPadBinding,
  LOOK_SPEED_RANGE,
  lookSettingsOf,
  isVolumeBinding,
  padStrengthOf,
  PROJECT_SAVE_FORMAT,
  PROJECT_SAVE_FORMAT_VERSION,
  canonicalSaveSchema,
  effectiveField,
  settingsDocumentOf,
  settingsValueFits,
  validateSaveSchema,
  type LookSettings,
  type SaveMigration,
  type SettingsLookBinding,
  type SaveSchema,
  type SaveSection,
  type SaveThumbnail,
  type SettingsEngineBinding,
  type SettingsPadBinding,
  type SettingsVolumeBinding,
  type SettingsField,
  type SettingsFieldValue,
} from './save-schema';
// The frame-rate cap a game sets (project setting, settings field, UI action, scripts).
export { FRAME_RATE_CAPS, frameRateCapOf, projectFrameRateCap, type FrameRateCap } from './frame-rate-cap';
export {
  AMBIENT_OCCLUSION_DEFAULT,
  AMBIENT_OCCLUSION_KINDS,
  AMBIENT_OCCLUSION_NEW_PROJECT,
  ambientOcclusionSettingValue,
  AMBIENT_OCCLUSION_SETTING_VALUES,
  ambientOcclusionOf,
  ANTIALIAS_KINDS,
  type AntialiasKind,
  OCCLUSION_CULLING_DEFAULT,
  OCCLUSION_CULLING_MODES,
  OCCLUSION_CULLING_SETTING_VALUES,
  occlusionCullingOf,
  occlusionCullingSettingValue,
  RENDER_SCALE_DEFAULT,
  RENDER_SCALE_MAX,
  RENDER_SCALE_MIN,
  RENDER_SETTINGS_DEFAULT,
  renderScaleOf,
  ownRenderSettingsOf,
  renderSettingsOf,
  type AmbientOcclusionKind,
  type OcclusionCulling,
  type RenderSettings,
} from './render-settings';
// Quality levels (the project's or the engine's low/medium/high) and how a level changes a scene's post.
export {
  DEFAULT_QUALITY_LEVELS,
  levelLeastScaleShare,
  levelScalingIsEngineDefault,
  levelVoxels,
  VOXEL_TEXEL_DENSITIES,
  VOXEL_TEXEL_DENSITY_BY_TIER,
  VOXEL_RING_SCALE_MAX,
  VOXEL_RING_SCALE_MIN,
  voxelReachScale,
  DEFAULT_SURFACE_CACHE_MIB,
  levelPost,
  MSAA_SAMPLE_COUNTS,
  PIXEL_RATIO_CAP_MAX,
  PIXEL_RATIO_CAP_MIN,
  QUALITY_AUTOMATIC,
  QUALITY_LEVEL_ID_RE,
  QUALITY_POST_EFFECTS,
  qualityLevelOf,
  qualityLevelsOf,
  SHADOW_ATLAS_SIZES,
  DEFAULT_SHADOW_ATLAS,
  DEFAULT_STATIC_SHADOW_TURN_DEG,
  SHADOW_MAP_SIZES,
  SURFACE_CACHE_MIB_MAX,
  SAVED_SURFACE_CACHE_MIB,
  SURFACE_CACHE_MIB_MIN,
  DEFAULT_SURFACE_LIGHT_MS,
  DEFAULT_CONTACT_SHADOWS,
  DEFAULT_REFLECTIONS,
  REFLECTION_QUALITIES,
  VOXEL_LIGHT_MODES,
  VOXEL_BAKED_LIGHT_MODES,
  DEFAULT_VOXEL_BAKED_LIGHT,
  type VoxelBakedLightMode,
  SURFACE_LIGHT_MS_MAX,
  SURFACE_LIGHT_MS_MIN,
  type MsaaSamples,
  type ReflectionQuality,
  type VoxelLightMode,
  type QualityLevelConfig,
  type QualityLevelPost,
  type DrawnQualityLevel,
  type LevelVoxels,
  DEFAULT_LIGHTING_TIER,
  LIGHTING_TIERS,
  LIGHTING_TIER_SETTINGS,
  levelLighting,
  voxelLightVolumeSettingsProblems,
  lightingTierRank,
  lightingTierValues,
  HELD_FRAME_RATE,
  LOW_FRAME_RATE_CAP,
  LOW_MEMORY_BUDGET_MIB,
  UPSCALED_RENDER_SCALE,
  FRAME_BUDGET_BY_TIER,
  MEMORY_BUDGET_BY_TIER,
  LIGHT_VOLUME_BUDGET_BYTES_BY_TIER,
  SUN_FIELD_BUDGET_BYTES,
  memoryBudgetBytes,
  memoryBudgetOn,
  memoryScale,
  playerMayRaise,
  gpuTarget,
  largestTransientBytes,
  MEMORY_SCALED_IDS,
  MEMORY_SCALE_MAX,
  SYSTEM_MEMORY_SCALE_MAX,
  systemMemoryScale,
  textureRoomBytes,
  voxelWorldBudgets,
  type VoxelWorldBudgets,
  PLAYER_MEMORY_SCALE_MAX,
  SHARED_MEMORY_SCALE_MAX,
  DISCRETE_ASSUMED_GIB,
  type MachineMemory,
  type MemoryScaledId,
  VOXEL_COVER_BUDGET_BYTES_BY_TIER,
  IMPOSTOR_BUDGET_BYTES_BY_TIER,
  VOXEL_MATERIAL_POOL_BYTES_BY_TIER,
  VOXEL_COVER_POINT_BYTES,
  VOXEL_WALK_GPU_BUDGET_BYTES,
  REGION_STITCH_BUDGET_BYTES,
  WALK_GRAPH_BUDGET_BYTES,
  PHYSICS_MEMORY_CAP_BYTES,
  PROBE_RESIDENT_BYTES,
  type MemoryBudget,
  type MemoryBudgetEntry,
  frameBudgetMs,
  GPU_PASS_BUDGET,
  GPU_PASS_CATEGORIES,
  GPU_PASS_RING_CATEGORY,
  GPU_PASS_RINGS,
  GPU_PASS_POST_STAGES,
  type GpuPassPostStage,
  gpuPassBudgetMs,
  gpuPassIdleBudgetMs,
  type GpuPassCategory,
  type GpuPassRing,
  levelFrameBudget,
  type FrameBudget,
  type FrameBudgetShares,
  type LightingTier,
  type LightingTierSettings,
  type FluidTierSettings,
  type FogTierSettings,
  FOG_WINDOW_BUDGET_BYTES_BY_TIER,
  FOG_WINDOW_TEXEL_BYTES,
  FOG_PRESENCE_BUDGET_BYTES_BY_TIER,
  FOG_PRESENCE_BYTES,
  FLUID_RIPPLE_BUDGET_BYTES_BY_TIER,
  FLUID_RIPPLE_TEXEL_BYTES,
  MOVING_WATER_BYTES,
  MOVING_WATER_TEXELS,
  SCENE_COLOUR_BUDGET_BYTES_BY_TIER,
  type VoxelLightVolumeSettings,
} from './quality-levels';
// The graphics settings a player changes one by one over a level, and the project's say over the engine's menu of them.
export {
  chosenGraphicsValue,
  drawnQualityLevel,
  GRAPHICS_GROUPS,
  GRAPHICS_SETTING_KEYS,
  GRAPHICS_SETTINGS,
  graphicsBaseOf,
  graphicsChoicesOf,
  NO_GRAPHICS_CHOICES,
  graphicsSetting,
  graphicsStep,
  graphicsText,
  graphicsValue,
  graphicsValueName,
  graphicsValueOf,
  isGraphicsSetting,
  isGraphicsSwitch,
  levelSetsGraphics,
  playerRenderSettings,
  sameGraphicsValue,
  withLevelGraphics,
  type GraphicsBase,
  type GraphicsChoice,
  type GraphicsChoices,
  type GraphicsGroup,
  type GraphicsNeed,
  type GraphicsSetting,
  type GraphicsSettingKey,
  type GraphicsValue,
} from './graphics-settings';
export { type GraphicsMenuConfig } from './graphics-menu';
// The quality level a device starts at (its lighting tier from its renderer and GPU).
export { graphicsCardMemory, graphicsCardVendor, type GraphicsCardMemory } from './graphics-cards';
export { deviceGpuClassOf, deviceLightingTier, deviceQualityLevel, type DeviceGpuClass, type DeviceGpuInfo, type DeviceLightingTier } from './quality-device';
// Dialogue (content.dialogues / speakers / dialogueSettings), its graph kind, expressions and the runtime form.
export {
  DIALOGUE_DEFAULTS,
  DIALOGUE_DOCUMENT_ID,
  DIALOGUE_GRAPH_KIND,
  DIALOGUE_LIMITS,
  applyDialogueEffect,
  canonicalDialogue,
  canonicalDialogueSettings,
  canonicalDialogues,
  canonicalSpeaker,
  canonicalSpeakers,
  compileDialogue,
  dialogueAssetRefs,
  dialogueForRuntime,
  dialogueLineText,
  dialogueNodeProblems,
  dialogueTruthy,
  dialogueUiDocument,
  dialogueValueText,
  evalDialogueExpr,
  newDialogueGraph,
  parseDialogueCondition,
  parseDialogueEffects,
  runtimeDialogueDataProblem,
  validateDialogue,
  validateDialogueReferences,
  validateDialogues,
  validateDialogueSettings,
  validateSpeaker,
  validateSpeakers,
  withDialogueUiDocument,
  type DialogueDocument,
  type DialogueEffect,
  type DialogueEnv,
  type DialogueExpr,
  type DialogueLineText,
  type DialogueSettings,
  type DialogueSpeaker,
  type DialogueValue,
  type RuntimeDialogue,
  type RuntimeDialogueData,
  type RuntimeDialogueNode,
  type RuntimeDialogueOption,
} from './dialogue';
export { codePointLength, parseRichText, richTextVisibleLength, uiValueText, type RichStyle, type RichToken } from './rich-text';
export { UI_DIALOGUE_INPUTS, type UiDialogueInput } from './ui-documents';
// Timelines (sequencer assets).
export {
  TIMELINE_LIMITS,
  TIMELINE_TRACK_TYPES,
  TIMELINE_CHARACTER_MODES,
  TIMELINE_EASINGS,
  TIMELINE_TARGET_TRACKS,
  validateTimeline,
  validateTimelines,
  validateTimelineReferences,
  timelineRefs,
  canonicalTimeline,
  canonicalTimelines,
} from './timelines';
export type { TimelineAsset, TimelineTrack, TimelineKey, TimelineSlot, TimelineMarker, TimelineTrackType, TimelineEasing, TimelineValue } from './timelines';
export { SIGNAL_DEBUG_COMMAND_NAME, type SignalDebugCommandName } from './debug-command-names';
// The scene rules checked before Play and the export (not per command).
export { playChecks, type PlayCheck } from './play-checks';
export { COLLIDER_CAMERA_MODES, COLLIDER_OPTIONAL_FIELDS, COLLIDER_SIGHT_MODES, colliderCameraOf, colliderSeenThrough, isColliderOptionalField } from './collider-fields';
export { COLLIDER_PRIMITIVE_TYPES, COLLIDER_SHAPE_TYPES, canonicalShape, colliderShapeParts, colliderShapePoints, spansVolume } from './collider-shapes';
// Collider shapes made from geometry, and a model's collision parts read from its file.
export { boxFromBounds, colliderFromTriangles, convexFromPoints, convexHull2, hullPoints, polygonFromPoints, roundMm, type GeometryCollider } from './collider-geometry';
export { isModelHelperNode, modelCollisionPrimitives, MODEL_COLLIDER_KINDS, MODEL_COL_RE, MODEL_LOD_RE, MODEL_OCC_RE, MODEL_READ_LIMITS, modelNodeMatrix, modelPieceName, modelPieceNames, modelRenderPrimitives, modelNodeSegments, modelNodePaths, sceneColliderPoints, validateModelColliderTable, modelColliderShape, modelCollisionParts, readModelGeometry, type ModelColliderKind, type ModelColliderTable, type ModelCollisionPart, type ModelGeometry, type ModelGeometryPrimitive } from './model-collision';
export { modelLevelFacts, modelLevelSwitchDistances, type ModelLevelFacts } from './model-levels';
export { planModelDrop, type DropCollider, type ModelDropInput, type PieceFacts } from './model-drop';
// Occluder stand-ins (`_OCC` nodes) and a model's occluder import setting.
export { MODEL_OCCLUDER_MODES, modelOccluderChecks, modelOccluderModeOf, modelOccluderProblem, modelOccluderReport, modelOccluderUse, OCCLUDER_COVERAGE_TEXELS, OCCLUDER_INSIDE_TOLERANCE_M, occluderCoverageBreaks, occluderPointsOutside, validateModelOccluderField, type ModelOccluderCheck, type ModelOccluderMode, type OccluderBounds, type OccluderCoverageBreaks } from './model-occluders';
// Diagnostics rows folded with a count (the runtime's error ring and the Play answers' bound).
export { BEHAVIOR_LOG_CODE, isErrorRow, mergeRepeatedRow, mergeRepeatedRows, REPEATED_ROW_ENTITY_IDS_MAX, repeatedRowKey, type RepeatedRowFields } from './repeated-rows';
export { BLOCK_3D_CHANGE_KINDS, blocks2DTo3D, type Block3DChange, type Block3DChangeKind } from './block-2d-3d';
export { PLANE_AXES, canonicalPlaneField, effectivePlaneOf, isPlaneLock, planeCoords, planeLockOf, planePoint, planeTwist, planeVector, validatePlaneLock, withScenePlane, type PlaneAxis, type PlaneLock, type PlaneQuat } from './plane-lock';
export { DEFAULT_COLLIDER_DEPTH, MAX_COLLIDER_DEPTH, colliderDepthOf, convexPieces, hasTwoDShape, shape2DTo3D, type ColliderCircleShape2D, type Shape3DChange, type Shape3DOptions } from './shape-2d-3d';
export { DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_INSIDE, DISTANCE_BRICK_OUTSIDE, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, DISTANCE_BRICKS_VERSION, decodeDistanceBricks, distanceBrickVoxel, distanceOfSample, encodeDistanceBricks, isDistanceBricksBlob, type DistanceBrickSet, type DistanceBricks } from './distance-bricks';
export { buildDistanceBrickSet, buildDistanceBricks, modelBricksBlob, modelBricksKey } from './distance-bricks-build';
export { buildPropStamp, materialMeanAlbedo, materialMeanAlpha, modelAlphaSources, modelColourSources, modelStampAlbedo, pngAlphaTexels, stampColourPicks, type ModelAlphaSource, type ModelColourSource, type PropStampBuild, type StampColourPick, type StampMaterialLike, type TexelAlpha } from './prop-stamp-build';
export * from './model-stamp';
export { buildSurfelSet, surfelCellKey, surfelCoverage, surfelFacing, type SurfelSet, type SurfelSource } from './surfels';
export { MAY_BE_MOVED_COMPONENTS, movesByItself, SELF_MOVING_COMPONENTS, standsAsPlaced, unclassifiedComponentKinds } from './self-moving';
