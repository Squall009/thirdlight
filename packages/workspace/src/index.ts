/**
 * @thirdlight/workspace — public surface.
 *
 * The only entry point. Everything the editor backend, the MCP tool and
 * (via their shared commands layer) future harness flows use goes through
 * this module: the durable write, ownership, the command pipeline execution,
 * recovery and the external-change protocol live inside the package.
 */

export * from './types';
export { openWorkspaceService } from './service';
export { propStampBlob, type StampImageDecode } from './prop-stamps';
// One way a Problems line names its objects ("a, b and 3 more"), shared with the upgrade's lines.
export { MIGRATED_2D_PROBLEM, migrated2DProblemLines, namedList } from '@thirdlight/project-model';
export { RETIRED_FORMAT_CODE, RETIRED_SYSTEMS_PROBLEM, retiredSystemsProblemLines } from '@thirdlight/project-model';
export { ERROR_CODES } from './errors';
// Re-exported command/model surface so a consumer never reaches into
// another package's internals (strict-boundary rule):
// commands' MutationResult/CommandError and the model's document types.
// (commands' own `QueryResult` is intentionally NOT re-exported — the
// workspace's own `QueryResult` owns that name on this surface.)
export type { CommandError, MutationResult, MutationSuccess, UpdateAssetsChange } from '@thirdlight/commands';
// The bone check of a part against its rig, for the backend's folder import (it imports no command code itself).
export { partBonesRefusal } from '@thirdlight/commands';
// The args of an `updateAssets`: the backend imports the files they name before the command runs.
export { validateUpdateAssetsArgs } from '@thirdlight/commands';
export type { WriteOps } from './write';
export { defaultOps as defaultWriteOps, writeAtomic, type WriteAtomicOptions, type WriteOutcome } from './write';
export type { EntityV3, SceneV4, Manifest, ModelError } from '@thirdlight/project-model';
// Content storage: the public result/request
// types of the stage/blob/integrity/capture operations. The operations
// themselves are methods on `WorkspaceService`.
export type {
  BlobPublishRequest,
  BlobPublishResult,
  BlobReadRequest,
  BlobReadResult,
  BlobSource,
  PreparedMediaFacts,
  SourceBlobReadRequest,
  SourceBlobReadResult,
  CapturedV3Read,
  CapturedV3ReadResult,
  ContentIntegrityEntry,
  ContentIntegrityResult,
  ContentIntegritySummary,
  IntegrityPage,
  ImportedProposal,
  ConversionSourceResult,
  InspectProjectFileResult,
  InspectStageOptions,
  InspectStageResult,
  InspectorRequest,
  ProjectFileEntry,
  ProjectFileListResult,
  StageDiscardResult,
  StageInspector,
  StageRequest,
  StageResult,
} from './content-store';
export type {
  PrepareBehaviorSourceOk,
  PrepareBehaviorSourceRequest,
  PrepareBehaviorSourceResult,
  PrepareLibraryDependentsOk,
  PrepareLibraryDependentsResult,
  LibraryStageResult,
  LibraryStageSummary,
  PrepareLibraryStageResult,
  StagedLibraryPatch,
  ScriptLibraryDraftCheckResult,
} from './behavior';
export type { AssetRecord, AssetVersion, ContentCatalog, ImportRecipe } from '@thirdlight/project-model';
// The injected inspector's proposal type is asset-pipeline's
// (the workspace's edge is types-only).
export type { ImportProposal, AudioImportProposal, ImportJobPort } from '@thirdlight/asset-pipeline';
// The injected behavior-source compiler is `behavior-build`'s
// (the workspace's edge is types-only).
export type { BehaviorCompiler, PreparedBehaviorSource } from '@thirdlight/behavior-build';

export { MARKER_FILE, DEFAULT_PROJECT_SUBDIR, REGISTRY_FILE, readMarker, type EnginePin, type ProjectMarker } from './registry';
// The asset database on disk: sidecars, the import cache's keys, the file check's entries.
export { DEFAULT_ASSET_FOLDER, SIDECAR_FORMAT, SIDECAR_SUFFIX, fileStem, importKeyOfConverted, parseSidecar, pictureFolderOf, type ImportHeader, type ImportKey, type SidecarDoc } from './asset-files';
/** The voxel undo's scratch folder under a project (emptied when a world opens). */
export { traceVoxelQueues, UNDO_SPILL_SEGMENTS, type VoxelQueueTrace } from './voxel-world-open';
export type { AssetFileEntry, AssetFilesResult } from './asset-walk';
// Files a worker thread read or wrote, and where a project's files are for it (the functions: `@thirdlight/workspace/import-files`).
export type { HashedFile } from './file-stamps';
export type { ImportPlace } from './import-files';
export type { WatchedAssetsStats } from './watched-assets';
export { BlobChangedError, type BlobFile, type LocateBlobResult, type OpenBlobResult, type OpenedBlob } from './blob-files';
export { MIP_PARTS_IMPORTER, MIP_PARTS_VERSION, type MipPartFile } from './mip-parts';
export { DECAL_PAGE_IMPORTER, SLOT_ARRAY_IMPORTER } from './leftovers';
export { assetNameOfFile, importKindOf, type FolderImportFile, type FolderImportScan, type ImportKind, type PreparedImportFile, type PreparedUpdateFile, type PreparedUpdateFiles } from './folder-import';
export { foliageMaterialOf, recordFieldsOf, type FoliageMaterial, type GlbImportSettings, type GraphMaterialAsk } from './glb-import-settings';
// Project resources as files (prefabs, materials, … one file each in the game folder) and the content file's format.
export { RESOURCE_FORMAT, RESOURCE_KINDS, defaultResourcePath, resourceFileBytes, resourceKindOfName, SCENE_SUFFIX, type ResourceKind } from './resource-files';
export { CONTENT_STORAGE_VERSION } from './store-v4';
export type { IndexEntry } from './project-index';
export type { ResourceCheckReport } from './resource-check';
// The ids scripts name in string literals (the delete guard, the loadability Problem, the upgrade).
export { literalsIn, scriptNamedItems, scriptsNaming, type ScriptNamedItem } from './script-names';
export { SCRIPT_NAMED_LABEL, UPGRADE_REPORT_FILE } from './upgrade-loadable';
// A block layer's level checks (the backend's Problems after block edits).
export { paintMismatches, type PaintMeshCache, type PaintMismatchRow } from './paint-checks';
// Linked prefab copies as Play, export and the editor see them (assembled; what assembly could not do).
export { assembledChange, PrefabViews, type AssembledChange, type PrefabView, type ScenePrefabProblem } from './prefab-view';
// A project's voxel worlds: region files on disk, edited by commands, served by range.
export {
  addressName,
  addressOf,
  DiskUndoSpill,
  importRead,
  listRegionFiles,
  pickStore,
  REGION_FILE_NAME_RE,
  REGION_WORLD_RESIDENT_BYTES,
  REGION_ZSTD_LEVEL,
  RegionWorld,
  regionOf,
  replaceFile,
  ShippedWorld,
  storeEntry,
  updateSave,
  zstdCompress,
  zstdDecompress,
  type DamagedChunk,
  type PreparedSave,
  type RegionAddress,
  type WorldDirOptions,
} from './voxel-world-files';
export { checkPropOverlayStore, listedPropRegions, openPropOverlay, writePropOverlay } from './voxel-world-props';
export { LAYER_NAME_MAX, LAYERS_FOLDER, layerFolder, layerJson, parseVoxelLayers, strokeLayerTarget, handEditsLayers, HAND_EDITS_NAME, HAND_PAINT_NAME, PAINT_LAYER_DEPTH_M, type BiomeLayerSettings, type HeightmapLayerSettings, type PaintLayerSettings, type VoxelLayer, type VoxelLayerMask } from './voxel-world-layers';
export { COMPILED_KEYS_FILE, columnGridForm, LAYER_CACHE_KEYS_FILE, LAYER_CACHE_SEGMENTS, layerCacheDir, layerOf, openSculptLayer, readColumnGridFile, readCompiledKeys, readLayerCacheKeys, writeColumnGridFile, writeCompiledKeys, writeLayerCacheKeys, writeSculptLayer, type SculptStores } from './voxel-layer-files';
export { propChunkWrites, propPlacements, stampMaterialsOf, type PropGrid, type PropModel, type PropPlacement, type PropRecords, type PropWritePlan } from './voxel-props';
export { PROP_WRITE_PARTS, type PropChunkWrite } from './voxel-props-store';
export { PropRecordSource, projectRecords, type ProjectRecords } from './prop-commands';
export { inThreadPlantTiles, parsePlantTilesQuery, plantCellSource, plantTileFile, plantTileJob, PLANT_OVERRIDES_FILE, PLANTS_FOLDER, plantTilesAnswer, plantListReads, plantWorldDir, readPlantLists, readPlantOverrides, worldPlants, worldPlantTiles, type PlantTilesAnswer, type PlantTileResult, type PlantTileTask } from './voxel-plants';
export { PlantFollow, type PlantBoxes, type PlantGuard, type PlantReport, type PlantStep } from './plant-commands';
export { PLANT_RUN_BATCH_COLUMNS, type PlantFollowState } from './plant-follow-ups';
export { heldMaterialIds, plantMaterialReads, tilesOfMaterials } from './plant-materials';
export { PLANT_OPS, isPlantOp, type PlantOp } from './voxel-plant-ops';
export {
  gridFolder,
  liftManifest,
  openShippedWorld,
  parseVoxelWorldManifest,
  propsFolder,
  readVoxelWorldManifest,
  VOXEL_WORLD_FORMAT,
  VOXEL_WORLD_MANIFEST,
  VOXEL_WORLDS_FOLDER,
  VoxelWorlds,
  writeVoxelWorld,
  writeVoxelWorldManifest,
  manifestBytes,
  farLater,
  type RegionFileAnswer,
  type VoxelCommandApplied,
  type VoxelCommandResult,
  type FarRebuilt,
  type VoxelFarFollow,
  type VoxelWorldError,
  type VoxelPropOverlay,
  type VoxelWorldGrid,
  type VoxelWorldInfo,
  type VoxelWorldManifest,
  type VoxelWorldOpArgs,
  type UnreadableVoxelFile,
  type VoxelWorldsOptions,
  type VoxelStepDirection,
  STRUCTURE_WRITE_OP,
  PROPS_WRITE_OP,
  NO_STROKE,
  LAYER_COMPILE_OP,
  WATER_WRITE_OP,
  FOG_WRITE_OP,
  type StructureGridReport,
  type StructureMisfitAt,
  type VoxelWaterAnswer,
} from './voxel-worlds';
export { type WaterBodyReport } from './voxel-water';
export { COLUMN_NO_CELL } from './voxel-world-columns';
export { QUERY_COLUMNS_MAX, QUERY_POINTS_MAX, VoxelQueries, VOXEL_QUERY_OP, type VoxelQueryCell, type VoxelQueryDeps, type VoxelQueryResult, type VoxelQuerySurface, type VoxelWorldSummary } from './voxel-world-query';
export { UndoTimeline, type AttachedStroke, type SkippedStep, type TimelineEntry, type TimelineStep } from './undo-timeline';
export { HEIGHTMAP_PASS_ROWS, HeightmapUnreadable, parseHeightmapSpec, RowCount, type HeightMapping, type HeightmapOpen, type HeightmapSpec, type HeightSource } from './heightmap-source';
export { decodeVoxelBoxes, encodeVoxelBoxes, VOXEL_BOXES_MAGIC, VOXEL_BOXES_VERSION, type VoxelBoxes } from './voxel-boxes';
export { buildHeightmapTile, HEIGHTMAP_CHUNKS_BELOW, heightmapBox, newWriteCounts, writeHeightmapTiles, type HeightmapTileResult, type HeightmapTileTask, type HeightmapTileThreads, type HeightmapWriteCounts } from './heightmap-write';
export { landscapeJobsHere, runLandscapeJob, type LandscapeJobInput, type LandscapeJobName, type LandscapeJobResult, type LandscapeJobs } from './landscape-jobs';
export { StructureCommands, type StructureCommandOutcome } from './structure-commands';
export { STRUCTURE_OVERRIDES_FILE, type StructureChange, type StructureChangeReport } from './voxel-structure-writes';
export { bakeFarLight, clearFarLight, farLightDir, FAR_LIGHT_SEGMENTS, readFarLightManifest, runFarLightTask, type FarLightAsk, type FarLightTask, type FarLightTaskResult } from './voxel-far-light';
export type { FarLightManifest } from '@thirdlight/voxel';
export {
  FAR_CACHE_MANIFEST,
  FAR_CACHE_SEGMENTS,
  farCacheDir,
  farCacheFiles,
  FarCacheReader,
  farCacheStale,
  farColumnNodes,
  farLevelFolder,
  farGasFolder,
  farLiquidFolder,
  FarWorldSource,
  farSeaKey,
  type FarSea,
  readFarCacheManifest,
  readSeaMask,
  writeFarGasChannels,
  writeFarLiquidChannels,
  writeSeaMask,
  type FarCacheGas,
  type FarCacheLiquid,
  rebuildFarCache,
  runFarBakeFromCache,
  type FarCacheBricks,
  farCacheBuildDir,
  FAR_EXPORT_WAIT_MS,
  swapFarCache,
  type FarCacheLevel,
  type FarCacheManifest,
  type FarColumnResult,
  type FarRebuildReport,
  type FarCacheFine,
  type FarCacheFineLevel,
} from './voxel-far-cache';
export { buildFarCache, buildFarCacheInto, decodeFarColumn, encodeFarColumn, FAR_COLUMN_FILE_VERSION, FAR_COLUMNS_FOLDER, farColumnFileName, farColumnKeys, farColumnsWritten, forgetFarColumns, inThreadFarColumns, yieldingFarRunner, type FarBuildOptions, type FarBuildReport, type FarColumnFile, type FarColumnRunner } from './voxel-far-build';
export { farBuildStop, FarBuildStopped, farBuildStopped, farGoOn, stopFarBuild } from './voxel-far-stop';
export { farBuildSummary, inProcessFarJobs, rebuildFarWorldCache, runLayerTaskHere, type FarBuildControl, type FarBuildSummary, type FarCacheJobs, type FarLightJob } from './voxel-far-jobs';
export { farLightAsksProblem, VoxelLightBakes, type VoxelLightInfo, type VoxelLightJob } from './voxel-light-bakes';
export { foldLayerCache, foldLayerColumn, LayerKindNotBuilt, probeLayerBiome, runLayerTask, type LayerCacheResult, type LayerCacheTask, type LayerColumnResult, type LayerColumnTask, type LayerProbeResult, type LayerProbeTask, type LayerResult, type LayerTask, type LayerWorldInfo } from './voxel-layer-column';
export { LAYER_COMPILE_BATCH_COLUMNS, LAYER_COMPILE_BATCH_MS, LAYER_COMPILE_IN_COMMAND_COLUMNS, LAYER_COMPILE_RING, LayerCompiler, type LayerCompiled, type LayerRunnerHost, type LayerRunnerStats } from './voxel-layer-runner';
export { compiledLayers, layerDirtyColumns, regionColumnKey, SourceDigests } from './voxel-layer-keys';
export { adoptWorld, type LayerAdopted, type LayerBaseMisfit, type WorldMedia } from './voxel-layer-adopt';
export { VoxelWorldLayers, type LayerChange, type LayerCompileAnswer } from './voxel-world-layer-ops';
export { rebuildFarLiquid, type FarChannelRebuild } from './voxel-far-liquid-build';
export { rebuildFarGas } from './voxel-far-gas-build';
export type { FarChannelChunks, FarChannelsOnly } from './voxel-far-follow';
export { worldSeaMask } from './voxel-sea';
export { SeamOverlapIndex, seamPairsOf, type SeamOverlapPlace, type SeamPair } from './voxel-seam-scan';
export { bakeFarFineColumn, farFineColumnKey, farFineColumns, farFineComplete, farFineContentKey, farFinePending, farFineProgress, farFineStored, inThreadFarFine, rebakeFarFine, startFarFine, writeFarFineColumn, type FarFineResult, type FarFineRunner, type FarFineTask } from './voxel-far-fine';
export { bakeFarBricks, farBrickContentKey, farBricksFolder, FAR_REBUILT_FOLDER, FAR_REBUILT_STORE_BYTES, FarRebuiltStore, type FarBakeResult, type FarBakeRunner, type FarBakeTask, type FarBricksRebuild } from './voxel-far-bake';
export { DRESSING_MODEL_MISSING, DRESSING_MODEL_ONE_LEVEL, DRESSING_MODEL_TRIANGLES, dressingModelRows, type DressingModelLevels, type DressingModelRow } from './dressing-models';
export { missingPieceLines, MODEL_PIECE_MISSING, type ModelPieceNames } from './missing-pieces';
export { kitSteps, SETUP_SUFFIX, type KitContext, type KitSteps } from './kit-setup';
export { lostNameLine, lostNames, piecesInUse, type LostName, type ModelNames } from './model-names';
export { takenBack, type PlacedFile } from './placed-files';
export { compressedPictures, studioSetup, type SetupContext, type StudioSetup } from './studio-setup';
export { isReceiptFileName, receiptFilePath, RECEIPT_FORMAT, RECEIPT_SUFFIX, writeReceipt, type FoundReceipt, type StudioReceipt } from './studio-receipts';
