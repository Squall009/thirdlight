/**
 * @thirdlight/three-adapter — public surface (the dependencies.md rows:
 * `createSceneAdapter(canvas, opts) → SceneAdapter { renderFrame,
 * captureScreenshot(maxWidth), diagnostics, dispose }`, `ERROR_CODES`, and
 * "the GLB realization/resource-owner helpers + an injected byte
 * resolver: the adapter accepts **bytes or a resolver function**, never a
 * token/URL/fetch; GLTFLoader/AnimationClip preview helpers").
 *
 * The root subpath stays loader-free: the real `three/examples/jsm` GLTFLoader
 * binding is on the `./gltf-loader` subpath so the export/preview bundle
 * graphs keep their recorded `export.md` counts.
 *
 * Thirdlight three.js scene adapter + shared GLB realization
 * path. Node-side dependencies:
 * @thirdlight/runtime, three.
 */
export { createSceneAdapter, type SceneAdapter, type SceneAdapterDiagnostics, type SceneAdapterOptions, type ScreenshotResult, type FrameDrawnInfo } from './adapter';
export type { FurtherPicture } from './adapter-pictures';
export type { PictureRuntime } from './scene-picture';
// A sprite drawn on its own (the editor's previews), and what a view draws sprites from.
export { SpriteStand, spriteSheetBox } from './sprite-stand';
// On a sprite's mesh: its row puts its corners in place, so where it is drawn is its box, not its points.
export { SPRITE_ROW_KEY } from './sprite-rows';
export type { SpritesOption } from './sprite-sheets';
export type { SceneRuntime } from './adapter-types';
export { ERROR_CODES, RENDER_NOT_READY, type AdapterError, type AdapterErrorCode } from './errors';
// The one renderer factory (Play/export, the Scene view, previews).
export {
  createRenderer,
  decideBackend,
  DEFAULT_RENDERER_PREFERENCE,
  exportWebGpuCheck,
  NEEDS_WEBGPU,
  isNodeRenderer,
  MAX_RENDERER_RECOVERIES,
  pageSearch,
  probeWebGpu,
  RENDER_BACKEND_SETTING_VALUES,
  RENDERER_PREFERENCES,
  RENDERER_URL_PARAM,
  rendererMemory,
  type RendererMemoryCounts,
  rendererPreferenceFromSetting,
  rendererPreferenceFromUrl,
  resolveRendererPreference,
  type AnyRenderer,
  type CreateRendererOptions,
  type RendererBackend,
  type RendererFactoryDeps,
  type RendererHandle,
  type RendererInfo,
  type RendererPreference,
  type RendererPreferenceSource,
  type RendererState,
  type WebGpuProbe,
} from './renderer-factory';
// The delivered-rendering `models` block on `createSceneAdapter` options
// (presentation.md): the resolved model-asset map, the per-`modelAnimation`-entity
// committed mappings and the injected byte resolver; the adapter realizes
// `model` entities as attached `ModelInstance`s under the entity holders
// and drives one role controller per animated entity from the single
// `renderFrame` loop (delivery.md). All on the root subpath.
export {
  createModelsRealization,
  validateModelsBlock,
  type ModelAnimationRoles,
  type ModelsRealization,
  type ModelsRealizationContext,
  type ModelsSettledResult,
  type SceneAdapterModelAsset,
  type SceneAdapterModels,
  type SceneAdapterModelsDiagnostics,
} from './models';
// A capture of what a host drew itself (a split screen's pictures, on one sheet).
export { createFrameCapture } from './capture';
// The light/shadow/surface realization surface (presentation.md
// "shadow/light realization options on the accepted
// `createSceneAdapter` options"; the pure math is exported so the browser
// checklist and the tests compare realized values against the frozen
// rows and the promoted fixture).
export {
  decideShadows,
  deriveShadowCamera,
  planSceneLights,
  DIRECTIONAL_SHADOW_DEFAULTS,
  directionalShadowSettings,
  SHADOW_PROFILE,
  SURFACE_PRESETS,
  type AuthoredLight,
  type AuthoredSurface,
  type ShadowRegion,
  type ShadowOutcome,
  type ShadowPlan,
  type ShadowReason,
} from './lighting';
// Which lights of the loaded scenes are on (lights-shadows.ts switches them; exported for tests and tools).
// Clustered light lists: the CPU build and the data textures the light loop reads.
export {
  areaHitsBox,
  CLUSTER_LINE,
  CLUSTER_POINT,
  CLUSTER_RECT,
  CLUSTER_SLICE_NEAR,
  CLUSTER_SLICES,
  CLUSTER_SPOT,
  CLUSTER_TILES_X,
  CLUSTER_TWO_SIDED,
  ClusterBuilder,
  clusterIndex,
  ClusterLights,
  clusterSliceOf,
  clusterTilesY,
  sphereHitsBox,
  spotHitsBox,
  type ClusterBuild,
  type ClusterCamera,
  type ClusterGrid,
  type ClusterLightKind,
  type ClusterLightValue,
} from './cluster-build';
export {
  CLUSTER_INDEX_MIB,
  CLUSTER_INDEX_WORDS,
  CLUSTER_LIGHT_TEXELS,
  CLUSTER_LONG_LIST,
  CLUSTER_TEXTURE_WIDTH,
  ClusterTextures,
  decodeClusterCell,
  decodeClusterLight,
  decodeClusterList,
  type ClusterPackResult,
  type DecodedClusterLight,
} from './cluster-pack';
export { ClusterGpu, type ClusterUploadRenderer } from './cluster-gpu';
// The point and spot lights the clusters draw: one light whose node loops over a pixel's cell (cluster-lights.ts).
export { ClusteredLights, drawsClustered } from './cluster-lights';
export { selectSceneLights, type SceneLightEntry, type SceneLightKind, type SceneLightSelection } from './scene-lights';
// The runtime role selector and the bounded crossfade
// (root subpath):
// `createAnimationRoleController`/`AnimationRoleController` + the
// profile/state types; the pure selection/weight/validation helpers are
// exported so the browser checklist and the tests compare realized values
// against the contract constants and the promoted fixture rows.
export {
  ANIMATION_CROSSFADE_SECONDS,
  ANIMATION_MAX_DELTA_SECONDS,
  ANIMATION_ROLES,
  RUN_SPEED_EPS,
  crossfadeIncomingWeight,
  createAnimationRoleController,
  selectAnimationRole,
  validateAnimationRoles,
  type AnimationRoleBindingInput,
  type AnimationRoleController,
  type AnimationRoleMotion,
  type AnimationRoleName,
  type AnimationRoleState,
  type AnimationRoleValidationFailure,
  type AnimationRoleView,
  type AnimationRolesInput,
} from './animation';
export type { OwnershipCounts, OwnershipKind, ResourceOwnership } from './ownership';
export {
  createVisualResourceStore,
  injectedResolver,
  prepareVisualResource,
  suppliedBytes,
  VISUAL_SOURCE_BYTES_MAX,
  visualLoadFailure,
  type AssetByteSource,
  type AssetPreviewController,
  type AssetVersionDescriptor,
  type GlbLoaderPort,
  type ExtractedImages,
  type LoadedGlb,
  type ModelInstance,
  type PrepareVisualOptions,
  type PrepareVisualResult,
  type PreparedVisualResource,
  type PreviewMaterialMode,
  type PreviewResult,
  type PreviewState,
  type VisualClipInfo,
  type VisualLoadFailure,
  type VisualLoadFailureReason,
  type VisualResourceDiagnostics,
  type VisualResourceHandle,
  type VisualResourceState,
  type VisualResourceStore,
  type VisualResourceStoreOptions,
} from './visual';
export { buildInstanceSet, chunkCopies, INSTANCE_CHUNK_COPIES, INSTANCE_CHUNK_METERS, INSTANCE_MAX_CHUNKS, INSTANCE_MAX_SPATIAL_CHUNKS, type BuiltInstanceSet } from './instancing';
// Multi-piece GLBs (pieces, LOD groups, `_COL` colliders) and
// vertex colours as shader data.
export {
  applyLodGroups,
  applyVertexColorMode,
  convexHull,
  LOD_SCREEN_FRACTIONS,
  lodDistanceForSize,
  lodSwitchDistance,
  modelPieces,
  pieceBaseName,
  pieceBounds,
  pieceCollider3D,
  pieceCollisionParts,
  COLLIDER_3D_FROM_MODEL,
  type ModelCollider3D,
  type ModelPiece,
  type VertexColorMode,
} from './pieces';
export type { CreateInstanceOptions } from './visual';
// One bone palette per character, and parts bound to it.
export {
  preparePart,
  rigSkeletonOf,
  shareRigSkeleton,
  wearPart,
  type PartPrepareResult,
  type PreparedPart,
  type RigPalette,
  type RigSkeleton,
} from './model-parts';
export { CHARACTER_PART_KEY, type CharacterPartsCounters } from './character-parts';
export type { PooledCharacterCounts } from './pooled-characters';
export { CHARACTER_SPHERE_MARGIN } from './skinned-spheres';
export { groupBindOf, noteGroupBind, paletteMatricesLimit, SKIN_POOL_KEY, SkinPalettes, type SkinPaletteCounts } from './skin-palettes';
export { paletteMatrix, SKIN_DRAW_KEY, skinnedFromPool, type SkinDraw, type SkinPaletteNodes } from './skin-draw';
export { PartWritesSync, partsOnlyChange, type PartWritesLike, type PartWritesTarget } from './part-writes';
export { partsDiagnostics } from './adapter-diagnostics';
export { CHARACTER_LOD_NAME } from './character-lod';
// KTX2 texture assets (the page names where the Basis transcoder is served).
export { setKtx2DecoderBase } from './ktx2';
export { SAMPLED_TEXTURES_KEY } from './material-textures';
export type { ReachedLevels } from './texture-reached';
export { createTextureStreamer, isStreamedTexture, StreamedArrayTexture, StreamedDataTexture, StreamedTexture, wholeKtx2Source, type AnyStreamed, type MipPartRef, type StreamSource, type TextureStreamer, type TextureStreamerOptions, type TextureStreamingObservation } from './texture-streaming';
export { WORLD_MAPPED_TEXTURES_KEY, type WorldMappedTextures } from './texture-needs';
export { planMipLevels, residentBytes, type MipCandidate, type MipPlan } from './texture-budget';
// Project materials (shader types, global wind) at runtime.
export {
  createMaterialLibrary,
  decodeTexture,
  DEFAULT_WIND_LIKE,
  resolveMaterialInstancesLike,
  type MaterialDefLike,
  type MaterialLibrary,
  type MaterialLibraryOptions,
  type MaterialOverridesLike,
  type MaterialShaderName,
  type WindLike,
} from './material-library';
// The wind at a world point as a node any shader or compute pass may read (`MaterialLibrary.windSample`); what presses into foliage round the camera.
export type { WindSample } from './wind-field';
export type { InteractionField } from './interaction-field';
// Material graphs compiled to TSL (the library uses it; tests and the editor's problem list too).
export {
  compileMaterialGraph,
  digestOf,
  materialGraphCanonical,
  materialGraphProblems,
  resolveMaterialGraphPorts,
  COMPILER_NODES,
  COMPILER_FIELD_DEFAULTS,
  LIGHTING_TYPES,
  type CompiledMaterialGraph,
  type GraphProblem,
  type MaterialFunctionLike,
  type MaterialGraphLike,
  type MaterialParameterLike,
  // Run-time values per object (the keys on a mesh) and data textures.
  makeDataTexture,
  MATERIAL_IDS_KEY,
  RUNTIME_VALUES_KEY,
  type RuntimeValuesLike,
} from './material-graph';
// The Custom-lit surface (a graph's own shading from the gathered lights).
export { mainLightIndex, MeshCustomLitNodeMaterial } from './custom-lit';
// The simulation's material parameter changes on the objects.
export { RuntimeMaterialView, type MaterialRenderChangeLike, type RuntimeMaterialsDiagnostics } from './runtime-materials';
// Node-material (TSL) helpers and the per-mesh looks (selection tint, ctx.look).
export {
  cloneMaterial,
  isNodeMaterial,
  SELECTION_HIGHLIGHT_EMISSIVE,
  SHARED_MATERIAL_KEY,
  setEntityLook,
  setSelectionHighlight,
  toNodeMaterial,
  withoutAmbientLight,
} from './node-materials';
// Automatic instancing of repeated objects (Play, export, the Scene view).
export {
  BATCH_KEY,
  BATCHED_LAYER,
  BATCHING_URL_PARAM,
  batchKey,
  batchKeyParts,
  batchRefusal,
  createAutoBatcher,
  instanceCapacity,
  MIN_INSTANCE_CAPACITY,
  markBatchable,
  MERGING_URL_PARAM,
  SKIN_BATCHING_URL_PARAM,
  unitBoxGeometry,
  type AutoBatcher,
  type AutoBatcherDiagnostics,
  type AutoBatcherOptions,
  type BatchHint,
} from './batching';
// Instance sets of one model drawn through the model's shared draws.
export { SHARE_ROWS_URL_PARAM } from './copy-share';
export { SET_SHADOWS_URL_PARAM } from './copies-gpu';
// An editor's edit mode drawing only the objects it edits.
export { drawOwner, VIEW_OWNER_KEY, type IsolationDiagnostics } from './isolation-view';
export { isStaticCaster, SHADOW_CACHE_URL_PARAM, STATIC_CASTER_KEY } from './shadow-casters';
export { diffShadowDepths, planStaticShift, SHADOW_SHIFT_TOLERANCE_M, STATIC_SHIFT_URL_PARAM, staticShiftFromUrl, type LightBox, type StaticShiftMode, type StaticShiftPlan, type TexelRect } from './cached-shadow-shift';
export { SCATTER_GROUP_METRES, SCATTER_URL_PARAM, type StoredScatter, type StoredScatterDiagnostics } from './stored-scatter';
export { plantSpeciesRules, plantTileCopies, VOXEL_PLANTS_SOURCE, VoxelPlants, type PlantCellSink, type PlantLevelMask, type VoxelPlantsCounts } from './voxel-plants-draw';
export { cutBeyondReach, modelDrawnAt, PROP_CELLS_URL_PARAM, propCellsFromUrl, stampedDrawReach, StampedDrawCut, type VoxelDrawnLevels } from './stamped-draw-cut';
export { SPLINES_URL_PARAM, type SplineViewDiagnostics } from './spline-view';
export { staticShadowSize, STATIC_SHADOW_STEP, type CachedShadowCounts } from './cached-shadow';
export { snapToLightGrid, type StaticRedrawCauses } from './cached-shadow-schedule';
// Static batching: static objects' meshes merged per material and world cell.
export { markStatic, MERGE_QUIET_MS, mergeRefusal, OBJECT_FRAME_KEY, STATIC_KEY, type StaticMergeDiagnostics } from './static-merge';
// Height fog (its defaults: what the Environment window shows for an absent field).
export { HEIGHT_FOG_DEFAULTS } from '@thirdlight/project-model';
// Sky, fog, fog volumes, tone mapping and the post stack.
export {
  createEnvironmentRenderer,
  environmentHasLook,
  layerEnvironment,
  MAX_RENDER_PIXEL_RATIO,
  renderPixelRatio,
  type EnvironmentBlendLike,
  type EnvironmentLayerLike,
  type EnvironmentLike,
  type EnvironmentRenderer,
  type EnvironmentRendererOptions,
  type FogLike,
  type FogVolumeLike,
  type PostLike,
  type QualityLevel,
  RENDER_OPTIONS_DEFAULT,
  type RenderOptions,
  type SkyLike,
} from './environment';
export { alignedSkyRotation, azimuthDeg, cubePixelDirection, equirectPixelDirection, findSkySun, skyRotationRadians, skyTurnDegrees, wrapDegrees, type SkyPixels, type SkySun } from './sky-rotation';
// Ambient occlusion on the indirect light, render scale with FSR 1 upscaling, dynamic resolution.
export { AO_RESOLUTION_SCALE } from './post-ao';
export { FSR_SHARPNESS, UPSCALE_URL_PARAM, upscaleFilterFromUrl, type UpscaleFilter } from './post-upscale';
export { TAAU_URL_PARAM, taauFlag, type TaauFlag } from './post-taau';
export { DynamicResolution, SLOW_FRAMES_URL_PARAM, slowFramesFromUrl, type DynamicResolutionFrame, type DynamicResolutionState } from './dynamic-resolution';
export { createRenderControl, RENDER_URL_PARAMS, renderSettingsFromUrl, type RenderControl, type RenderControlDiagnostics, type RenderControlOptions, type RenderSettingsLike } from './render-control';
export { createQualityControl, QUALITY_URL_PARAM, qualityFromUrl, type QualityControl, type QualityDiagnostics, type QualityProjectLike } from './quality-control';
// Lightmaps (runtime application; the editor's baker uses the same UV1 layout).
export {
  addBoxLightmapUv,
  applyLightmap,
  boxLightmapSize,
  createLightmapSet,
  lightmappedMaterial,
  lightmapTexture,
  refreshLightmappedMaterial,
  type LightingBakeLike,
  type LightmapSet,
} from './lightmaps';
// Decoded textures held in a resource manager by who draws with them (the editor's Scene view holds its cookies, sky and lightmaps so).
export { textureHolds, type TextureHolds } from './texture-holds';
// Probe grids: the tile files of the earlier bakes and their loaded tiles (Play, export, the Scene view); the saved lighting's files.
export { atlasFromSamples, decodeProbeArtifact, packProbeTexels } from './probe-artifact';
export { encodePng16 } from './png16';
export { decodeSavedSurface, encodeSavedSurface, savedSurfaceFiles, savedSurfaceFromFiles, SURFACE_BAKE_VERSION, type SavedProbeTile, type SavedSurfaceLight, type SavedTileRecord } from './surface-bake-file';
export { SURFACE_TEXEL_METRES } from './surface-cache-atlas';
export { BAKE_TIMEOUT_MS, type SurfaceBakeOptions, type SurfaceBakeOutcome } from './adapter-surface-bake';
export { LIGHTING_VIEW_OFF, type LightingReport, type LightingViewCounts, type LightingViewState } from './adapter-lighting-views';
export { createProbeGridSet, createProbeLightingHost, type LoadedProbeTile, type ProbeBakeLike, type ProbeGridSet, type ProbeGridsObservation, type ProbeLightingHost, type ProbeTileEntry } from './probe-grids';
export { PROBE_ATLAS_SLACK, PROBE_RESIDENT_BYTES } from './probe-residency';
export { fragmentTexturesOf, TEXTURE_UNIT_PROBLEM_KEY, textureUnitGuardOf, type GuardedProgram, type TextureUnitGuard } from './texture-unit-guard';
export { PROBE_PACK_MAX_EDGE } from './probe-atlas';
// Poses a model from an animator pose (the Animator window's live preview).
export { createAnimatorPlayer, type AnimatorPlayer, type AnimatorPlayerOptions, type AnimatorPoseLike, type RenderedNodePose } from './animator-player';
// Visual effects — the player (Play, exports, the Scene view's edit-mode preview) and its executors.
export {
  createEffectsPlayer,
  effectsOptionFrom,
  EFFECT_CAPS,
  EFFECTS_CPU_KEY,
  POOL_PER_EFFECT,
  type EffectAssetRowLike,
  type EffectCaps,
  type EffectComponentLike,
  type EffectDefLike,
  type EffectRequestLike,
  type EffectsDiagnostics,
  type EffectsPlayer,
  type EffectsPlayerOptions,
  type EffectSystemExecutor,
} from './effects-player';
export { cpuSystemReason, cpuSystemReasons, cpuSystemsOf, GPU_SORT_LIMIT, gpuUnsupportedReason } from './effects-gpu';
export { GPU_STATE_FIELDS, GPU_STATE_STRIDE } from './effects-gpu-particle';
export { GPU_BATCH_PARTICLES, GPU_BATCH_SLOTS, GpuEffectBatches, GpuEffectExecutor } from './effects-gpu-batch';
// One effect on a controllable timeline (the Effect tab's preview; same executors as Play).
export { EFFECT_TIMELINE_STEP, EffectTimeline, type EffectSystemCounter, type EffectTimelineOptions } from './effects-timeline';
export { createStageClusters, type StageClusters } from './cluster-stage';

// Releasing objects that leave the scene for good (render objects, node-made buffers, shadow maps).
export { disposeObjectTree, disposeSharingGeometry, liveRenderers, releaseNodeAttributes, trackRenderer, type DisposeTreeOptions } from './dispose';
// Block layers — merged chunk meshes (the Play/export adapter and the editor's Scene view share it).
export { createModelFileReader, type DigestedFile, type ModelFileReader } from './model-file-worker';
export { createBrowserMeshWorker, type MeshWorkerFactory, type MeshWorkerPort } from './worker-port';
// The strip UVs block faces wear under a trim sheet (the kit preview's sample wall wears the same).
// Probe lighting: the probe light every lit material samples, and the editor's probe debug view.
export { isProbeLighting, PROBES_URL_PARAM, ProbeLighting } from './probe-lighting';
export { packProbeTile, PROBE_WEIGHT_FILLED, PROBE_WEIGHT_MOVED, PROBE_WEIGHT_VALID, probeWeight, type PackedProbeTile } from './probe-pack';
export { createProbeDebugView, type ProbeDebugView } from './probe-debug';
// Projected decals: blended into every lit material under them (`?decals=off` leaves them out).
export { IMPOSTOR_COMPRESS_URL_PARAM } from './impostor-compress';
export { DECALS_URL_PARAM } from './projected-decals';
// See-through: what stands between the camera and a subject dithers away round it (`?seethrough=on|off` over the project's setting).
export { applyObjectSeeThrough, objectSeeThrough, SEE_THROUGH_KEY, SEE_THROUGH_URL_PARAM, SEE_THROUGH_CELL_BIT, SEE_THROUGH_CUT_CELL_BIT, SEE_THROUGH_ROOM_DRAW_KEY, seeThroughCutFromUrl, seeThroughFromUrl, SeeThroughView, type SeeThroughControl, type SeeThroughDiagnostics, type SeeThroughPatch, type SeeThroughRoom, type SeeThroughRooms } from './see-through';
export { PAINT_URL_PARAM } from './vertex-paint-draw';
export type { MeshPaintPreview, PaintPreviewMesh, PaintPreviewTarget, PathPaintPreview, VertexPaintPreview } from './vertex-paint-preview';
export { paintOnlyChange } from './vertex-paint-update';
export { isDecalMark } from './clipped-decals';
export type { DecalProjectorsObservation } from './decal-projectors';
// Local lights per object: an object's or material's mode (per pixel or none).
export { applyObjectLightLayers } from './light-layers';
export { LOCAL_LIGHTS_KEY, localLightVariantCount } from './local-lights';
export { BUILD_KEEP_URL_PARAM, buildKeepFromUrl, RELEASED_BUILD_KEEP_MS } from './node-builds';
// The occlusion oracle a measurement runs from the scene (what the view draws that no pixel shows).
export { OCCLUSION_ORACLE_KEY, type OracleResult } from './occlusion-oracle';
export { hiddenFractions, ORACLE_KINDS, type OracleKind, type OracleShare } from './occlusion-oracle-count';
// Occlusion culling: the page flag, the scene's switch tools read and pin, and the draws it may leave out.
export { OCCLUSION_SWITCH_KEY, OCCLUSION_URL_PARAM, occlusionFromUrl, occlusionPyramidFromUrl, type OcclusionDiagnostics, type OcclusionSwitch } from './occlusion';
export { LATE_COPIES_URL_PARAM, lateCopiesFromUrl, ROW_MERGE_URL_PARAM, rowMergeFromUrl, selectCopyMergedPath, type CopyMergedPath, type LateCopies } from './occlusion-instances-rule';
export { assertArgInstanceCount, assertArgsWithinCap, COPY_DRAW_STRIDE, CopyDrawTable, NO_COPY_ROW, STATIC_ARGS_STRIDE, type CopyDrawEntry, type CopyDrawWrite, type StaticIndirectArgs } from './copy-draw-table';
export { SPRINGS_URL_PARAM, SpringBones, parseSprings, type SpringAir, type SpringAmounts, type SpringSet } from './spring-bones';
export type { HangingCounts } from './hanging-cloth';
export { POSE_SKIP_URL_PARAM, poseSkipFromUrl, PoseSeen, seenBy, SeenBy, type PoseCounts, type PoseViews } from './pose-seen';
// A page that draws its scene itself (the voxel world page) culls through the same culler.
export { createOcclusionFrame, type OcclusionFrame, type OcclusionFrameOptions } from './occlusion-frame';
// The depth pyramid's layout and rule (what a read-back is checked against).
export { pyramidBreaks, pyramidLayout, type PyramidLayout } from './occlusion-pyramid-rule';
export type { PyramidReadback } from './occlusion-pyramid';
// Occluders: `_OCC` stand-ins (depth only, the view only) and the marks of what does not count.
export { applyModelOccluders, isOccluderStandin, OCCLUDER_EARLY_RENDER_ORDER, OCCLUDER_STANDIN_RENDER_ORDER, occluderRoleOfDraw, type ModelOccluders } from './occluders';
export { markHostDrawing, markOccludee, OCCLUDEE_KIND_KEY, occludeeFactsOf, occludeeKindOf, OccludeeRegistry, occludeeWorldBounds, type Occludee } from './occludees';
// Voxel surfaces: the shader that blends materials from the shader data, and the grids' GPU home.
export { CRACK_TEXELS, crackTexelsFromPixels, engineCrackTexels, browserCrackDecoder, type CrackImageDecoder } from './voxel-crack-texture';
export { STORE_COPY_BYTES, VOXEL_GRID_MAX_EDGE, VoxelShaderGrids, type VoxelGridRenderer } from './voxel-grid-store';
export { VOXEL_CRACK_ATTRIBUTE } from './voxel-surface-damage';
export { createVoxelSurface, VOXEL_OWNER_ATTRIBUTE, VOXEL_PATTERNS, VOXEL_SURFACE_KEY, type VoxelMaterialLook, type VoxelSurface, type VoxelSurfaceLayout, type VoxelSurfaceObject, type VoxelSurfaceOptions, type VoxelSurfaceTextureArrays } from './voxel-surface';
export { voxelSurfaceGeometry } from './voxel-surface-geometry';
export { SURFACE_READ_URL_PARAM } from './adapter-surface-light';
export { VOLUME_SETTINGS_URL_PARAM } from './voxel-light-volume-settings';
export { FLUID_LOOK_URL_PARAM } from './fluid-shader';
export { FLUID_UNDERWATER_URL_PARAM } from './fluid-underwater';
export { FOG_INTERACTIVE_URL_PARAM } from './fog-presence';
export { VOXEL_GAS_URL_PARAM, VOXEL_LIGHT_STORES, VOXEL_LIGHT_URL_PARAM, VOXEL_LIQUID_URL_PARAM, VOXEL_PATHS_URL_PARAM, VOXEL_SHADOWS_URL_PARAM, VOXEL_SUN_URL_PARAM, voxelLightStoreFor, voxelLightStoreFromUrl, type VoxelLightStore } from './voxel-surface-path';
export { FAR_FEEDBACK_URL_PARAM } from './voxel-far-feedback';
export { FINE_BRICKS_URL_PARAM, FINE_BUILD_CELLS_PER_FRAME, FINE_BUILD_SLOTS, FineBrickBuilder, fineBricksFromUrl, type FineBrickCheck, type FineBrickResult } from './voxel-fine-bricks';
export { VoxelWalkGpu, walkBenchRays, type WalkBenchKind, type WalkBenchSpec, type WalkGpuCheck, type WalkGpuHit, type WalkGpuRay } from './voxel-walk-gpu';
export { voxelWalkWgsl, walkStepsWgsl, WALK_GPU_MAX_STEPS, type VoxelWalkBindings } from './voxel-walk-wgsl';
export { FAR_PASS_URL_PARAM } from './voxel-far-visibility';
export { COPY_FADE_URL_PARAM } from './copy-rows-passes';
export { MODEL_FADE_URL_PARAM } from './level-fades';
export { VOXEL_FADE_URL_PARAM } from './voxel-near-fades';
export { FAR_LIGHT_URL_PARAM } from './voxel-far-light-look';
export { FAR_FINE_CELL_M_BELOW, FarFineShade, FINE_TEXTURE_URL_PARAM, fineTextureFromUrl, type FarFineTexture } from './voxel-far-fine-shade';
export { RELIEF_TEST_LAYERS, RELIEF_TEST_MAX_DEPTH_M, RELIEF_TEST_SIZE, reliefTestHeights, voxelTestRelief, type VoxelReliefLook } from './voxel-relief';
export { shadowSeesCutaways } from './cutaway-layer';
export { VOXEL_FAR_LOOK_ATTRIBUTE, VoxelFarView, type VoxelFarViewOptions } from './voxel-far-mesh';
export { FAR_PALETTE_STALE_FRAMES, settleFarPalette, type FarPaletteState } from './voxel-far-recolour';
export type { FarLooks } from './voxel-far-palette';
export { applyChunkDrawBatch, VoxelBatchStage, voxelBatchFrameMs } from './voxel-batch-stage';
export { VoxelChunkView, voxelStandInLook, type VoxelBatchApplied, type VoxelChunkDraw, type VoxelChunkViewOptions, type VoxelSeamPiece } from './voxel-chunk-view';
export { enteredSlabs, FOG_WINDOW_STEP_TEXELS, FogDensityWindow, fogWindowTexel, type FogWindowGrid, type FogWindowRenderer, type FogWindowShape, type FogWindowSource, type FogWindowStats } from './fog-density-window';
export { TRIM_DEBUG_TEXTURE_SCALE, trimDebugTexture } from './voxel-trim-debug-texture';
export { kitLookMaterial, kitLookOf, kitLookOfMaterial, kitLookTextures, kitMaterialKey, type VoxelKitLook, type VoxelKitMaterialLike } from './voxel-kit-look';
export { TRIM_RUN_ATTRIBUTE, trimUPerMetre } from './voxel-trim-u';
export { PIECE_SOURCE_KEY, VoxelPieceBatches, type PieceKind, type PieceRun } from './voxel-piece-batches';
export { isPieceDraw, pieceCopyData, pieceCopyMatrix, pieceDrawCopies } from './voxel-piece-draw';
export { KIT_DEBUG_TEXTURE_SIDE, voxelKitDebugTexture, voxelKitImageRefs, voxelKitMeshRefs, VoxelKitMeshes, VoxelKitSet, type VoxelKitTextures, type VoxelKitBytes, type VoxelKitDraw, type VoxelKitImageRef, type VoxelKitMeshRef, type VoxelKitRecordLike } from './voxel-kit-pieces';
export { phaseTileMetres, voxelLooksKey, voxelRecordFaces, voxelRecordLooks, type VoxelLookRecord } from './voxel-material-looks';
export { VoxelFocusRooms } from './voxel-focus-rooms';
export { VOXEL_COVER_SOURCE, VoxelCover, type PointCoverPath, type VoxelCoverStats } from './voxel-cover';
export { VOXEL_LEVEL_HYSTERESIS, VOXEL_POOL_MAX_LAYERS, VOXEL_POOL_NEAR_METRES, VOXEL_QUARTER_LEVELS } from './voxel-material-levels';
export { placedUse, VOXEL_POOL_UPLOAD_BYTES, VOXEL_POOL_UPLOAD_BYTES_PER_MS, voxelPoolUploadBytes, WorldLooks, type LooksUses, type VoxelTextureResidency, type WorldLooksHost, type WorldLooksStats } from './voxel-world-looks';
export { VoxelMaterialPool, type VoxelMaterialPoolSource, type VoxelMaterialPoolStats, type VoxelRefusedTexture, type VoxelSlotValues } from './voxel-material-pool';
export { MaterialResidency, type ResidencyUse } from './voxel-material-residency';
export { MAP_FILE_UNLISTED, SLOT_FILE_WORDS, wholeFileSource, type DecodedLevels, type SlotFileRefusal, type VoxelMapFile } from './voxel-slot-files';
export { COVER_TINT_URL_PARAM, coverTintOffFromUrl, coverTintsOf, CoverTintsHeld, type CoverTintHost } from './voxel-cover-tint-reads';
export type { CoverTint } from './voxel-cover-tint';
export { voxelQualityLevelAt, voxelTexelDensityAt, VoxelWorldDraws, drawnLevelsOf, farSolidAt, type VoxelEditToScreen, type VoxelWorldDrawStats, type VoxelWorldDrawsOptions } from './voxel-world-draws';
// GPU time per frame from timestamp queries (where the renderer records them).
export { createGpuTiming, measuresGpuTime, type GpuTiming } from './gpu-timing';
export { BALLAST_MAX, BALLAST_SIZE, BALLAST_STEPS, GpuLoad, HEADROOM_LAYER, type GpuLoadClock, type GpuLoadSettings, type GpuLoadState } from './gpu-headroom';
export { gpuPassHides, GpuPassHides, type GpuPassHide, type GpuPassKey } from './gpu-pass-hides';
export type { GpuMeasureTargetLike } from './gpu-measure-target';
export {
  COPY_POOL_CHUNK_INDICES,
  COPY_POOL_CHUNK_KEY,
  COPY_POOL_CHUNK_VERTICES,
  CopyGeometryChunk,
  CopyGeometryPool,
  CopyGeometryPools,
  describeGeometryLayout,
  geometryLayoutKey,
  type CopyGeometryAttrSpec,
  type CopyGeometryLayout,
  type CopyGeometryPoolLease,
  type CopyGeometryPoolOptions,
  type CopyGeometryPoolPlacement,
  type CopyGeometryPoolStats,
  type CopyGeometryUploadRange,
  type PoolIndexFormat,
} from './copy-geometry-pool';
export {
  COPY_MERGED_GROUP_KEY,
  CopyMergedDraws,
  CopyMergedGroup,
  SHARED_ORIGIN_WORLD_KEY,
  copyMergedGroupKeyOf,
  copyRowOcclusionRole,
  copyRowShadowClass,
  copyRowWorldKey,
  isCopyRowMergeEligible,
  type CopyMergedArgsLayout,
  type CopyMergedCollectOptions,
  type CopyMergedGroupKey,
  type CopyMergedPass,
  type CopyMergedPassContext,
  type CopyOcclusionRole,
  type CopyShadowClass,
} from './copy-merged-draws';
export type { LevelCopyRenderer } from './region-texture';
export { mergeProgramLists, programListOf, type ListedProgram, type ProgramListDoc, type ProgramListPort, type ProgramListProgress } from './program-list';
