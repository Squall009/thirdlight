/**
 * Voxel world storage: coordinates, the chunk store contract and its
 * candidates. Runtime-safe (no three.js, no Node built-ins) so module
 * workers, exported games and the backend share one implementation.
 *
 * The voxel record and the dense store are measurement tools while the
 * storage format is chosen: the record is PROVISIONAL (see record.ts) and
 * the dense store is the correctness oracle and naive baseline.
 */
export {
  CHUNK_EDGES,
  DEFAULT_REGION_FOOTPRINT,
  VOXEL_SIZE_M,
  WORLD_CELL_MAX_XZ,
  WORLD_CELL_MAX_Y,
  WORLD_CELL_MIN_XZ,
  WORLD_CELL_MIN_Y,
  cellInWorld,
  chunkGrid,
  chunkInWorld,
  chunkKey,
  chunkKeyOrNone,
  chunkOf,
  chunkOfKey,
  chunkOrigin,
  chunksPerRegionSide,
  columnKey,
  isRegionFootprint,
  localIndex,
  REGION_FOOTPRINTS,
  localOf,
  mipCellMetres,
  regionKey,
  regionOfCell,
  regionOfChunk,
  regionOfKey,
  DEFAULT_SECTION_EDGE,
  SECTION_EDGES,
  sectionGrid,
  type CellGrid,
  type ChunkCoord,
  type ChunkEdge,
  type ChunkGrid,
  type RegionFootprint,
  type SectionEdge,
} from './coords';
export {
  AIR,
  ALL_DERIVED_PARTS,
  ALL_PLANES,
  changedFields,
  checkRecordValue,
  checkValueForm,
  checkVoxel,
  DEFAULT_SAVED_FIELDS,
  DENSITY_FULL,
  DERIVED_PART,
  COVER_FEEDS,
  FIELD_FEEDS,
  changeFeeds,
  fieldsFeed,
  materialSwap,
  swapFrom,
  swapTo,
  isAir,
  MATERIAL_AIR,
  MATERIAL_BITS,
  MATERIAL_ID_MAX,
  PLANE_BIT,
  PLANE_BYTES,
  planeMask,
  readValue,
  RECORD_VALUE_FORM,
  recordValue,
  RESERVED_BITS,
  ROLE_BITS,
  sameVoxel,
  savedValue,
  SHAPE_BITS,
  SHAPE_EMPTY,
  SHAPE_FULL,
  shapeDensity,
  CONSTRUCTION_ROLES,
  fillLevel,
  heldWetness,
  isConstructionRole,
  valueDensity,
  valueMaterial,
  valueOf,
  damagedIntegrity,
  valueRole,
  valueShape,
  valueWetness,
  voxel,
  VOXEL_PLANES,
  VOXEL_ROLE,
  VOXEL_ROLE_COUNT,
  WETNESS_BITS,
  WETNESS_MAX,
  type VoxelPlane,
  type VoxelRecord,
} from './record';
export * from './role-traits';
export { checkPropOverlayValue, composePropValue, isPropOverlayValue, strongerProp } from './prop-overlay';
export { composedChunkCodec, ComposedChunkSource, composePropCells, type ComposedChunkSourceOptions } from './prop-source';
export { composeSeaCells, composeSeaColumn, floodSeaMask, SEA_COMPOSE_JOB, seaComposeJob, seaMaskOfChunkColumn, type SeaColumnInput, markSeaOpen, markSeaOpenAir, SEA_COLUMN_CELLS, seaColumnOf, seaComposedCodec, SeaChunkSource, seaOpenStart, seaOpenThrough, seaReaches, seaRows, seaSurfaceRow, seaTopChunk, type SeaSpec } from './sea';
export {
  clearDenseChunk,
  copyDenseChunk,
  createDenseChunk,
  denseChunkBytes,
  isAirChunk,
  isUniformChunk,
  maskDenseChunk,
  readCell,
  sameDenseChunk,
  writeCell,
  type DenseChunk,
} from './dense-chunk';
export { applyStrokeCells, checkStroke, strokeBounds, strokeCovers, type BoxStroke, type Cell, type CellBox, type CellWriter, type SphereStroke, type VoxelStroke } from './stroke';
export type { VoxelStoreCandidate, VoxelStoreFactory } from './store';
export { ChunkIndex } from './chunk-index';
export { DenseReferenceStore, checkChunk, storeChunkCoords } from './dense-store';
export { ColumnRuns, PackedIndices, type CellLayout, type LayoutKind } from './cell-layout';
export { MAX_PALETTE, packedWidth } from './packed-width';
export { BRICK_CELLS, BRICK_EDGE, BrickLayout, brickOrder, bricksPerChunk, brickUniform } from './brick-layout';
export { createPlaneImage, PalettePlane, type PlaneImage } from './palette-plane';
export { createChunkImage, imageIsUniform, imageToCells, planesImageFromCells, recordImageFromCells, uniformImageValue, type ChunkImage, type PaletteKind } from './palette-image';
export { CHUNK_CODEC_UPGRADES, decodePaletteImage, encodePaletteImage, liftChunkBytes, PALETTE_CODEC_VERSION, paletteMaterials, readPaletteHeader, type PaletteCodecHeader } from './palette-codec';
export { decodeMeasuredImage, encodeMeasuredImage, readMeasuredHeader } from './palette-codec-measure';
export { liftVersion, type UpgradeStep } from './format-upgrade';
export { PlanesChunk, RecordChunk, type PaletteChunk } from './palette-chunk';
export { PaletteStore, type PaletteStoreOptions } from './palette-store';
export {
  checkRegionTile,
  damagedRegionChunks,
  liftRegionIndex,
  openRegion,
  parseRegionFileName,
  REGION_UPGRADES,
  regionIndexEnd,
  packRegionChunk,
  readRegionChunks,
  REGION_READ_GAP_BYTES,
  readRegionHeader,
  regionChunkCodecBytes,
  regionFileName,
  regionFilesColumns,
  type WorldColumns,
  RegionChunkError,
  RegionFileError,
  RegionIndex,
  REGION_ENTRY_BYTES,
  REGION_FORMAT_VERSION,
  REGION_HEADER_BYTES,
  REGION_OPEN_PREFETCH,
  WORLD_GRID_ID,
  VOXEL_GRID_ID_MAX,
  VOXEL_WORLD_NAME_RE,
  WORLD_ID_BYTES,
  writeRegion,
  type RegionByteSource,
  type RegionChunkRead,
  type RegionCompressor,
  type RegionEntry,
  type RegionExpect,
  type RegionHeader,
  type RegionReadOptions,
  type RegionUpgradeStep,
  type RegionLayout,
  type RegionFilePrefix,
  type RegionRange,
  type RegionTile,
} from './region-file';
export { canonicalEditCommand, runtimeEditCommand, BRUSH_MODES, BRUSH_SHAPES, EDIT_MODES, EditCommandError, SURFACE_MODES, VOXEL_EDIT_VERSION, VOXEL_EDIT_VERSIONS, type BrushEdit, type BrushMode, type BrushShape, type CopyEdit, type CopyTurn, type DigEdit, type EditMode, type EditVersion, type EditVoxel, type FillEdit, type FloodEdit, type FloodValue, type SurfaceMode, type SetEdit, type SetVoxel, type StampEdit, type VoxelEditCommand } from './edit-command';
export { canonicalFillMask, FillMaskError, maskColumns, maskCount, maskRows, rowHolds, type FillMask } from './edit-mask';
export { copyBoxes, copySourceOffset, type CopyBoxes } from './edit-copy';
export { CellDelta, chunkScratch, decodeDenseChunk, DELTA_CELL_BYTES, denseValue, diffDense, encodeDenseChunk, exportOrAir, writeDenseValue } from './cell-delta';
export { checkStampShape, STAMP_SIDE_MAX, stampShapeHash, type StampResolver, type StampShape } from './stamp-shape';
export { applyEdit, applyUndo, chunkWorstUndoBytes, editBounds, editBoxes, editChunks, EditRefused, UNDO_CHUNK_HEADER_BYTES, UNDO_IMAGE_CHECK_BYTES, UNDO_MEMORY_BUDGET_BYTES, undoRecordBytes, type ChunkBefore, type ChunkUndo, type EditedChunk, type EditGrids, type EditOptions, type EditOutcome, type EditRefusal } from './edit-apply';
export { chunkUndos, decodeUndoRecord, encodeUndoRecord, isTileUndo, undoEntryBytes, UNDO_RECORD_VERSION, UndoStore, type TileUndo, type UndoEntry, type UndoSpill } from './undo-store';
export {
  applySave,
  applySaveChunk,
  BASE_FORM_CODEC_VERSION,
  BASE_HASH_BYTES,
  baseChunkHash,
  baseContentHash,
  changedMaskBytes,
  persistedCells,
  playerCells,
  readSave,
  readSaveVersion,
  SAVE_ENTRY_HEADER_BYTES,
  SAVE_FIRST_VERSION,
  SAVE_FORMAT_VERSION,
  SAVE_HEADER_BYTES,
  SAVE_UPGRADES,
  saveChunkOf,
  saveContentFromPayload,
  saveContentOf,
  savePayloadOf,
  SaveFileError,
  sameHash,
  writeSave,
  type BaseMismatch,
  type MismatchChoice,
  type SaveApplied,
  type SaveChunk,
  type SaveContent,
  type SaveContentKind,
  type SaveFile,
  type SaveUpgradeStep,
} from './save-file';
export { chunkOverridesOf, decodeOverrides, encodeOverrides, OVERRIDE_CELL_BYTES, OVERRIDE_FIRST_VERSION, OVERRIDE_FORMAT_VERSION, OVERRIDE_UPGRADES, overridesOf, reapplyOverrides, type ChunkOverrides, type OverrideUpgradeStep, type OverrideMisfit, type OverrideReport, type StructureOverrides } from './structure-overrides';
export { repairChunks, type RepairOutcome, type RepairSource } from './chunk-repair';
export { DirtyTracker, type ChunkJob, type DirtyChunk, type JobRefusal, type SaveJob } from './dirty-tracker';
export { checkPayloadEdge, payloadBytes, payloadHolds, payloadTransfer, type ChunkPayload } from './chunk-wire';
export type { RecordChunkWire } from './palette-chunk';
export type { PlaneWire } from './palette-plane';
export type { BrickWire } from './brick-layout';
export type { PackedWire } from './cell-layout';
export { createWorldStore, WORLD_STORE_OPTIONS } from './palette-store';
export { apronBytes, apronCellCount, apronTransfer, apronVoxelAt, APRON_STRIPS, buildApron, checkApron, checkRadius, dependentChunks, type Apron } from './apron';
export {
  JOB_LANES,
  STREAM_JOB_VERSION,
  type ApplySaveInput,
  type ApplySaveOutput,
  type ChunkRef,
  type DeriveInput,
  type DeriveOutput,
  type EditInput,
  type EditOutput,
  type JobErrorCode,
  type JobLane,
  type JobReply,
  type JobRequest,
  type LoadInput,
  type LoadOutput,
  type MipInput,
  type MipOutput,
  type SaveContentWire,
  type StoredChunk,
  type StreamJobInputs,
  type StreamJobKind,
  type StreamJobOutputs,
} from './stream-job';
export { serveJobs, type JobEndpoint, type JobHandler, type JobHandlers, type JobResult } from './job-worker';
export { deriveNow, streamJobHandlers, surfaceFieldsNow, type StreamHandlerOptions } from './stream-handlers';
export { JobQueue } from './job-queue';
export { pageThreads, pageVoxelWorkers, VOXEL_WORKERS_ARRIVING_THREADS, VOXEL_WORKERS_CAP, VOXEL_WORKERS_KEPT_CORES, VOXEL_WORKERS_KEPT_THREADS, VOXEL_WORKERS_UNKNOWN, VoxelWorkerBudget, voxelWorkerCount, voxelWorkersAtPlay, workerShares } from './worker-budget';
export { eventTargetWorker, livePoolQueues, LONGEST_JOBS_SHOWN, longestJobs, POOL_END_GRACE_MS, poolCounters, poolWorkersEnded, SampleRing, STREAM_POOL_SETTINGS, WORKER_START_TRIES, WorkerPool, type JobOutcome, type LongestJob, type PoolCounters, type PoolJob, type PoolQueues, type PoolStats, type PoolWorker, type WorkerPoolOptions } from './worker-pool';
export { RegionChunkSource, type ChunkSource, type RegionChunkSourceOptions } from './region-source';
export { chunkBoxCells, GRID_EXTENT_MARGIN_CHUNKS, GridFrame, gridBoxInWorld, gridBoxProblem, gridChunkExtent, gridDrawName, gridPlacementProblem, placedGridProblem, type PlacedGrid, gridPlacementsText, grownChunkBox, latticeAt, type LatticeGrid, parseGridPlacements, VOXEL_GRIDS_URL_PARAM, type ChunkBox, type GridPlacement, type GridPlaceWire } from './grid-place';
export { StreamDetail } from './stream-detail';
export { FAR_GROUND_CACHE_BYTES, FAR_GROUND_LEVEL, FarGround, farGroundFields, farGroundTops, type FarGroundField, type FarGroundFieldsInput, type FarGroundHost, type FarGroundInput, type FarGroundOutput } from './far-ground';
export {
  gatherSurfaceCells,
  SURFACE_DISTANCE_CAP_M,
  SURFACE_FIELD_NAMES,
  SURFACE_FIELDS_FED_BY,
  SURFACE_NO_ROW,
  SURFACE_PAD_CELLS,
  SURFACE_SHEET_RISE,
  SURFACE_SLOPE_ROWS,
  SURFACE_SNAP_CELLS,
  SURFACE_UNKNOWN,
  SURFACE_WALL_M,
  surfaceCellsSource,
  surfaceDistanceCells,
  surfaceFields,
  surfaceFieldsFed,
  surfaceFieldsOf,
  surfaceFieldsTransfer,
  surfaceNormal,
  surfacePoint,
  surfacePointOut,
  surfaceRows,
  surfaceRowUnder,
  surfaceTopDown,
  surfaceTable,
  surfaceTop,
  surfaceWallRows,
  streamerSurfaceSource,
  type SurfaceStreamerView,
  type SurfaceCells,
  type SurfaceFieldColumns,
  type SurfaceFieldName,
  type SurfaceFootprint,
  type SurfacePoint,
  type SurfaceSource,
  type SurfaceTable,
} from './surface-fields';
export { composeSurface, surfaceAnswerFields, type SurfaceAnswerFields, type SurfaceHit, type SurfaceLattice } from './surface-compose';
export { clearedByProp, DRESSING_ANSWERED_BELOW_TAIL, DRESSING_AREA_SIDES, DRESSING_CLEAR_FLOATS, DRESSING_CLEAR_UNDER_M, DRESSING_CONDITIONS, DRESSING_CONDITIONS_ABOVE_TAIL, DRESSING_ROLE_NAMES, dressingConditionAt, dressingNoise, dressingRule, dressingShare, dressingWhyNot, propClearances, type DressingAreaBox, type DressingAreaSide, type DressingConditionName, type DressingConditions, type DressingNoise, type DressingRule, type DressingWhyNot } from './dressing-rules';
export { decodeStoredChunk, surfaceFieldsCells, surfaceFieldsInputOf, surfaceFieldsOfColumn, surfaceFieldsPad, type SurfaceFieldsChunk, type SurfaceFieldsInput } from './surface-fields-job';
export { COLLISION_ALONE_PART, CollisionDerives, type CollisionDeriveHost, type CollisionEvent } from './stream-collision';
export { DEFAULT_STREAM_READS, FocusMotion, motionDistance2, readOrder, STREAM_PREFETCH_SECONDS, STREAM_STOPPED_MS, STREAM_WIDEN_AFTER_MS, VOXEL_DETAIL_URL_PARAM, type KeptRound, type ViewPlace, type WantedChunk } from './stream-reads';
export { inViewPart, type ViewPart } from './view-parts';
export { checkRing, chunkDistance2, readRing, DEFAULT_COLLISION_RING, DEFAULT_LEVEL_RINGS, DEFAULT_MIP_LEVELS, PROP_CELLS_LEVEL_BY_TIER, DEFAULT_MIP_RINGS, DEFAULT_STREAM_RING, inLoadRing, inNearRing, MIP_RING_HYSTERESIS_CELLS, mipRingsFor, pastUnloadRing, RESIDENT_CHUNK_OVERHEAD_BYTES, ringChunks, speedRing, STREAM_DETAIL_SPEED, STREAM_FULL_RING_SPEED, STREAM_MIN_SPEED_RADIUS, VOXEL_REACH_SCALES, VOXEL_RING_SCALES, VOXEL_STREAM_BUDGET_BYTES, type Focus, type MipRing, type StreamRing, type StreamTier } from './stream-ring';
export { StreamMips, type MipEvent, type MipHost } from './stream-mips';
export { checkLevelRings, chooseLevels, DrawnLevels, levelNodeDistance, type LevelChoice, type LevelChoiceStats, type LevelNode, type LevelRings } from './lod-select';
export { detailReadReachCells, StreamLod, type LevelEvent, type LodHost } from './stream-lod';
export { faceLevels, StreamSeams, type LevelSelection, type SeamEvent, type SeamHold, type SeamHost, type SeamKey } from './stream-seams';
export { chunkNearFoci, COLLISION_LEAD_MAX_SPEED, COLLISION_LEAD_MIN_SPEED, COLLISION_LEAD_SECONDS, collisionLeadPoints, COLLISION_PART, COLLISION_RING_HYSTERESIS_CELLS, CollisionRing, collisionRingBounds, COLUMN_BODY_REACH_CELLS, COLUMN_BODY_SIDE_CELLS, COLUMN_GROUND_DEPTH_CELLS, type CollisionBodies, type CollisionRingBounds, type CollisionRingFeed, type CollisionRingOptions, type CollisionRingUpdate } from './collision-ring';
export { sectionsOfChunk, type SwapReport } from './stream-sections';
export { joinChangedSurfaces, joinCollision, joinInstances, joinSections, joinSectionsForDraw, joinShader, joinShaderCells, joinSurfaces, SECTION_COUNTS, type JoinedChunk, type JoinedDraw, type JoinTimes, type SectionSurface } from './chunk-join';
export { binClearBoxes, ChunkCoverStream, clearBoxColumns, clearBoxesInFrame, COVER_FED_BY, COVER_NEAR_M, COVER_POINT_BYTES, COVER_RETRY_MS, VOXEL_COVER_JOB, type ChunkCoverFeed, type CoverClearBoxes, type ChunkCoverSetWire, type ChunkCoverStats, type ChunkCoverStreamOptions, type ChunkCoverWire } from './cover-stream';
export { ChunkDrawBatcher, chunkDrawBatchTransfer, MESH_PART, type ChunkDrawBatch, type FocusCellsWire, type ChunkDrawBatcherOptions, type ChunkDrawFeed, type ChunkDrawLevels, type ChunkDrawWire, type ChunkSwapWire, type FarDrawWire, type FocusRoomsWire, type FocusRoomWire, type SeamDrawWire, type SeamPieceWire, type ShutOpeningWire, type ViewPartWire } from './chunk-batch';
export { NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE, type NearCoverWire } from './near-cover';
export { STREAM_DERIVE_RESERVE_SHARE } from './stream-source';
export { fineLevelsChanged, nearFieldDraws, setFineBricks, setNearOnly, VoxelStreamer, type DerivedChunk, type RefreshFollow, type StreamCounters, type StreamEvent, type StreamMetrics, type VoxelStreamerOptions } from './voxel-streamer';
export { StreamPieces, type PiecesHost } from './stream-pieces';
export { applyWorldRings, worldLevelRings, worldBudgetBytes, worldPieceTable, worldRelief, worldStreamer, worldStreamRing, type WorldLevelsMetres, type WorldRingMetres, type WorldRingSettings } from './world-streamer';
export { DEFAULT_REBASE_DISTANCE_M, FloatingOrigin, type FloatingOriginOptions, type RebaseEvent } from './floating-origin';
export {
  ASSEMBLY_CLASS,
  CLASS_MASK,
  CONSUMER_REACH,
  createNeighbourhood,
  evaluateAssembly,
  fillNeighbourhood,
  jobRadius,
  PLACEHOLDER_RULES,
  rulesRef,
  RUN_X,
  RUN_Z,
  type AssemblyRuleSet,
  type AssemblyRulesRef,
  type Neighbourhood,
} from './assembly';
export { assemblyRules, registerAssemblyRules, registeredAssemblyRules, WORLD_RULES } from './rule-registry';
export { TERRAIN_FEATURE, TERRAIN_FEATURE_SHIFT, TERRAIN_RULES, TERRAIN_RULES_RADIUS, TERRAIN_THRESHOLDS, terrainFeatureOf, withTerrainFeatures } from './terrain-rules';
export { LATTICE_WINDOW, TERRAIN_MESHER_REACH, terrainSurface } from './terrain-mesher';
export { SOFT_REACH } from './terrain-soft';
export { RELIEF_CORNER, RELIEF_EDGE, RELIEF_PATCH_BITS, RELIEF_PATCH_WORDS, reliefPatches, type ReliefPart, type ReliefPieces } from './relief-patches';
export { checkReliefSettings, DEFAULT_RELIEF_RADIUS_CELLS, NO_RELIEF, RELIEF_FADE_CELLS, RELIEF_RING_SCALES, RELIEF_STEP_PIXELS, RELIEF_STEPS, RELIEF_STEPS_BY_TIER, reliefFade, VOXEL_RELIEF_URL_PARAM, type ReliefSettings } from './relief-settings';
export { StreamRelief, type ReliefEvent } from './stream-relief';
export { appendSurface, roofSurface } from './roof-mesher';
export { classifyRoofs, isRoofCellValue, isRoofGapCell, isRoofPlaneCell, isRoofRole, ROOF_DIR, ROOF_EDGE_CASE_IDS, ROOF_MESHER_REACH, ROOF_PLANE_REACH, ROOF_WORD, roofEdgesOf, roofReading, roofTopAt, type RoofEdge, type RoofEdgeCase, type RoofProbe } from './roof-words';
export {
  cellBit,
  collisionPartBytes,
  collisionPartTransfer,
  COLLISION_STEPS_PER_CELL,
  DERIVED_FORMAT_VERSION,
  deriveChunk,
  deriveCollision,
  derivedBytes,
  derivedPartBytes,
  derivedTransfer,
  encodeDerived,
  NAV_CLEARANCE_CELLS,
  NAV_CLEARANCE_CONTINUES,
  OCCUPANCY,
  type CollisionOut,
  type CollisionPart,
  type DerivedData,
  type DerivedCounts,
  type DerivePieces,
  type DeriveTimes,
  type LightOut,
  type NavOut,
  type OccupancyOut,
} from './derived-data';
export { MESH_CHANGED } from './derived-changes';
export { dressingWord, INSTANCE_BYTES, INSTANCE_DRESSING_OFFSET, instanceDressingCell, instanceFlushFaces, instanceScatter, INSTANCE_FLAG, INSTANCE_PLACE, INSTANCE_PLACE_SHIFT, instancePlaceOf, levelDrawsPieces, POSITION_STEPS_PER_CELL, snorm8, SURFACE_BAR, surfaceCrackOf, SURFACE_INSIDE, SURFACE_ISO, SURFACE_OWNER_STEPS_PER_CELL, surfaceOwnerOf, SURFACE_VERTEX_BYTES, writeSurfaceExtras, unpackSurface, type SurfaceArrays, type CellPiece, type InstanceList, type SurfaceBuffer } from './derived-mesh';
export { applyCubeRotation, CUBE_ROTATION_COUNT, CUBE_ROTATION_X90, CUBE_ROTATION_ZM90, CUBE_ROTATIONS, cubeRotationIndex, mirrorAxisOf, type CubeRotation } from './cube-rotations';
export { caseFlushFaces, cutFlush, DAMAGE_SCATTER_REACH, damageScatter, isDamagePieceCase, meshRunAxis, PIECE_FLUSH_INSET, PIECE_JITTER_DEFAULT, PIECE_JITTER_MAX, PIECE_STAGGER, PIECE_STAGGER_FRAMES, pieceHalfRun, pieceRunAxis, pieceStagger, roofPitch, type Affine34, type PieceStaggerFrame } from './piece-placement';
export {
  brokenLookOf,
  buildPieceTable,
  cellDamageStages,
  brokenCell,
  crackStrengthOf,
  cutOf,
  damageLookOf,
  damageStageOf,
  kitPieceList,
  NO_KIT,
  NO_PIECE,
  PIECE_TABLE_FORMAT,
  PIECE_VARIANT_MASK,
  PIECE_VARIANT_MIRROR,
  pieceTableBindsKits,
  pieceTableKitChanges,
  pieceTableChanges,
  pieceVariant,
  readPieceTable,
  tablePiece,
  type KitPiece,
  type PieceKitSource,
  type PieceSlotMeshSource,
  type PieceTable,
  type PieceTableKit,
} from './piece-table';
export { cropNeighbourhood, type ChunkFlow, type ChunkPieces, deriveFromStore, deriveSectionCollisionsWithApron, deriveSectionFromStore, deriveSectionPartsWithApron, deriveSectionsWithApron, deriveWithApron, sectionIdOf, sectionLocalOrigin, type SectionResult } from './derive-assembly';
export { cutByCost, JOB_COST_UNITS, KIT_COST_FACTOR, sectionCostUnits } from './derive-cost';
export { checkGasDensities, GAS_DENSITY_FULL, GAS_REACH_CELLS, GAS_RUN_BYTES, gasBytes, gasCellCount, gasCellDensity, gasOfNeighbourhood, gasRun, gasRunAt, joinGas, type GasPart, type GasRun } from './derived-gas';
export { fillGasWindowBox, GAS_WINDOW_SLOTS, GAS_WINDOW_TEXEL_BYTES, gasBoxMeet, gasChunkBox, gasWindowBoxTexels, GasWindowScratch, type GasWindowBox, type GasWindowChunk } from './gas-window';
export { gridGasCells, gridWindowBox, overlayGridGas, type GasWindowGrid, type GridGasCells } from './gas-window-grid';
export { closesMedium, joinMediumQuads, MEDIUM_FACE, MEDIUM_FACE_NORMALS, MEDIUM_QUAD_BYTES, MEDIUM_RUN_BYTES, mediumQuad, MediumQuadWriter, mediumRun, mergeLayerRects, type MediumQuads } from './derived-medium';
export { LIQUID_BANK, LIQUID_BANK_RINGS } from './derived-liquid-bank';
export { LIQUID_JOIN, LIQUID_JOIN_STEPS } from './derived-liquid-smooth';
export { joinLiquid, LIQUID_DEPTH_CAP, LIQUID_FACE, LIQUID_FACE_NORMALS, LIQUID_QUAD_BYTES, LIQUID_REACH_CELLS, LIQUID_SHORE_CAP, LIQUID_SHORE_STEPS_PER_CELL, LIQUID_STEPS_PER_CELL, LIQUID_VERTEX_BYTES, liquidBuffers, liquidBytes, liquidEyeAt, liquidOfNeighbourhood, liquidQuad, liquidVertex, ownLiquid, type LiquidEye, type LiquidPart, type LiquidVertex, type UnitFlow } from './derived-liquid';
export { LIQUID_EYE_JOIN_STEPS, LIQUID_EYE_REACH_CELLS, liquidEyeIn, liquidSurfaceOver, type LiquidEyeAnswer, type LiquidEyeGrid } from './liquid-eye';
export { CONSTRUCTION_TILE_METRES, encodeShader, SHADER_BORDER_CELLS, SHADER_CONSTRUCTION_BIT, SHADER_READ_DEPTH_CELLS, TERRAIN_TILE_METRES, shaderBytes, shaderEntry, shaderEntryAt, shaderEntryWetness, shaderGridEntries, shaderGridSide, shaderMaterials, shaderOfNeighbourhood, shaderSolidEntry, type ShaderOut } from './derived-shader';
export {
  applyFold,
  CASE_BASES,
  CASE_INDEX_LIMIT,
  CASE_REACH,
  CASE_ROLES,
  CASE_SHAPES,
  CASE_SYMBOL,
  CASE_WINDOW,
  CASE_WINDOW_CELLS,
  CaseCatalogue,
  caseFoldOf,
  caseFormProblem,
  catalogueReadsMaterial,
  caseIndexOf,
  caseSymbol,
  caseWindowAt,
  caseWindowIndex,
  CELL,
  composeFolds,
  FOLD_TRANSFORMS,
  foldTransform,
  foldWindow,
  NO_CASE,
  notCell,
  type CaseBase,
  type CaseCatalogueDef,
  type CaseDef,
  type CaseMatch,
  type CaseRule,
  type CaseRuleCell,
  type CaseShape,
} from './kit-cases';
export { EDGE_CASE_CATALOGUE } from './kit-case-catalogue';
export { CASE_FINDERS, tableFinders, type CaseFinder, type CaseFinderInputs, type PutPiece, type TableFinders } from './case-finders';
export { forEachSeam, SEAM_CASE_IDS, SEAM_KIND, SEAM_YAWS, seamFaceOpen, seamSides, type SeamCaseId, type SeamPlace } from './seam-cases';
export { CRACK_STRENGTH_MAX, DAMAGE_CRACKS_DEFAULT, DAMAGE_EDGES, DAMAGE_LOOKS_MAX, DAMAGE_PIECE_SLOTS, DAMAGE_PIECES_MAX, DAMAGE_STAGE, DAMAGE_STAGES, DAMAGE_STAGES_DEFAULT, damageEdgeOf, damageLooksProblems, integrityCoverage, resolveDamageLooks, resolveDamageStages, type DamageCut, type DamageEdge, type DamageLook, type DamageLooksSource, type DamageStages, type DamageStageSpan, type DamageStagesSource } from './damage-stages';
export {
  CORNER_SLOTS,
  createEdgeMasks,
  EDGE_CASE_IDS,
  EDGE_REACH,
  EDGE_SLOTS,
  edgeCaseOf,
  edgePiecesOf,
  edgeYawOf,
  extractEdges,
  DRESSING_FLUSH_SHIFT,
  MIXED_CORNER,
  PIECE_ROLE_ORDER,
  SELF_BLOCK,
  slotDressing,
  PIECE_SLOT_TABLE,
  PIECE_SLOTS,
  type EdgeCaseId,
  type EdgeMasks,
  type EdgePiece,
} from './edge-cases';
export { caseFormTable, classForm, evaluateForms, FORM_BASE, FORM_BASE_UNDRAWN, FORM_BODY, FORM_CUT, FORM_CUT_WHOLE, FORM_HOLE, FORM_NONE, FORM_PROP_WHOLE, isHoleCell, propForm, rulesDrawDamage, FORM_SHAPE, FORM_SHAPE_BOX, FORM_STEPS, formBaseOf, formBox, formCoverage, formFoldOf, formFullFaces, formShapeOf, formSupports, LIGHT_COVERAGE, packForm } from './case-forms';
export { EDGE_RULES, evaluateCases, evaluateEdges, levelHasCases, withCases, withEdges } from './kit-rules';
export { KIT_TEST_SAMPLER_PITCH, KIT_TEST_SCENE_PITCH, kitTestExhibits, kitTestScene, voxelRoleName, type KitTestExhibit, type KitTestLabel, type KitTestScene, type KitTestSceneOptions } from './kit-test-scene';
export { RULE_CONFORMANCE_EXTRA_PAD, ruleRadiusMismatches, type RuleRadiusMismatch } from './rule-conformance';
export { cellOutputs, resolvedClassAt, type CellOutputs, type CellPieceOutput } from './derived-cell';
export { collisionBodyParts, collisionGeometry, collisionStamp, heightfieldPart, type CollisionBodyPart, type CollisionBodySet, type CollisionGeometry, type CollisionHeightfield, type CollisionMesh, type CollisionMeshLimits, type CollisionSource, type HeightfieldUse, type SectionCollision } from './derived-collision';
export { groundHeightfield, groundHeightfieldPatches, GROUND_HEIGHTFIELD_TOLERANCE_M, MIN_HEIGHTFIELD_PATCH_CELLS, type GroundHeightfield, type GroundHeightfieldPatches, type HeightfieldPatchOptions, type HeightfieldRefusal } from './ground-heightfield';
export { ChunkTreeFlags, downsampleMip, farDrawnFill, farDrawnValue, isRelaidRole, MIP_FAR_HOLD_SHAPE, MIP_FAR_ROLES, MIP_MEDIUM_ROLES, MIP_OPEN_ROLES, MIP_OPENING_KEEP_CELLS, MIP_ROLE_PRIORITY, MIP_SHEET_CELLS, MIP_SHEET_NEIGHBOURS, mipChildren, mipNodeKey, mipNodeOf, MipStaleSet, type MipNode } from './voxel-mips';
export {
  buildFarNode,
  collapseUniform,
  downsampleCells,
  FAR_BUDGET_BYTES,
  FAR_CACHE_FORMAT,
  FAR_CACHE_FORMATS_READ,
  FAR_ERROR_PIXELS,
  FAR_HYSTERESIS,
  FAR_MIN_LEVEL,
  FAR_MAX_LEVEL,
  farAncestors,
  farCellPixels,
  farNodeDistance,
  farCellsDense,
  FarNodeIndex,
  farNodeBox,
  FarSelection,
  farSelectionDiff,
  farTopLevel,
  isUniformKeepable,
  uniformCells,
  type FarBox,
  type FarCells,
  type FarDrawn,
  type FarSelected,
  type FarSelectIndex,
  type FarSource,
  type FarView,
} from './far-tree';
export { decodeFarLiquidChannel, decodeSeaMask, encodeFarLiquidChannel, encodeSeaMask, FAR_LIQUID_CHANNEL_VERSION, FAR_LIQUID_DEPTH_MAX, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_HEIGHT_STEPS, farLiquidDepthByte, farLiquidDepthMean, SEA_MASK_COLUMN_M, SEA_MASK_FILE, SEA_MASK_VERSION, seaMaskAt, type FarLiquidChannel, type SeaMask } from './far-liquid';
export { decodeFarGasChannel, emptyFarGasChannel, encodeFarGasChannel, FAR_GAS_CHANNEL_VERSION, FAR_GAS_COLUMN_BYTES, FAR_GAS_HEIGHT_STEPS, type FarGasChannel } from './far-gas';
export { FAR_GAS_BOX_FIELDS, farGasBoxes, farGasLevels, farGasParent, FarGasTops, type FarGasNodeChannel } from './far-gas-build';
export { farSeaSource, farSeaWire, type FarSeaSource, type FarSeaWire } from './far-sea';
export { FAR_LIQUID_DEPTH_BANDS, FAR_LIQUID_RECT_FIELDS, farLiquidBankRects, farLiquidCornerDepth, farLiquidDepthBand, farLiquidLevels, farLiquidParent, farLiquidRectDepths, farLiquidRects, FarLiquidTops, type FarLiquidNodeChannel } from './far-liquid-build';
export { FAR_POSITION_ORIGIN_CELLS, FAR_SKIRT_CELLS, FAR_VERTEX_BYTES, farMeshBytes, farMeshOf, farNeighbourIndex, farVertexLook, meshFarNode, withFarNeighbourhood, type FarMesh, type FarMeshInput } from './far-mesh';
export { FAR_BRICK_BLOCK_BYTES, FAR_BRICK_BOUNDS_BYTES, FAR_BRICK_BUILD, FAR_DEEP_CELLS, FAR_FINE_DEEP_CELLS, FAR_INSIDE_LOOK_M, FAR_BRICK_LIP_CELLS, FAR_BRICK_SKIRT_SLOPE, FAR_BRICK_STEPS, farBrickCount, farBrickField, farBrickSample, farBricksBytes, farBricksInside, farBricksTransfer, marchBrickBox, squaredDistances, type FarBrickBuild, type FarBricks, type FarMarchStart } from './far-bricks';
export { decodeFarLight, encodeFarLight, encodeFarLightTile, FAR_LIGHT_BYTES, FAR_LIGHT_FILE_RE, FAR_LIGHT_FOLDER, FAR_LIGHT_MANIFEST, FAR_LIGHT_TILE_NODES, FAR_LIGHT_VERSION, farLightCode, farLightFileName, farLightFiles, farLightKey, farLightManifestProblem, farLightPlace, farLightOf, farLightTile, readFarLightTile, spreadFarLight, type FarLightBake, type FarLightEntry, type FarLightManifest, type FarLightNode, type FarLightSource } from './far-light';
export { FAR_LIGHT_QUALITY, NEAR_LIGHT_QUALITY, FAR_LIGHT_REACH_CELLS, farLightMax, farLightPoints, FarLightTracer, LIGHT_HEIGHT_CELLS, LIGHT_LAMP_WORDS, LightCells, NO_TOP, type FarLightLook, type FarLightQuality, type LightHeights } from './far-light-trace';
export { SURFACE_BOX_BYTES } from './surface-boxes';
export { encodeNearLightTile, NEAR_LIGHT_EDGE, NEAR_LIGHT_FILE_RE, NEAR_LIGHT_TILE_CHUNKS, NEAR_LIGHT_VERSION, nearLightBricks, nearLightFileName, nearLightGridKey, nearLightKey, packNearLight, NEAR_LAMP_WORDS, NEAR_LIGHT_HOLDS, NearLightChunkReader, nearLightLamps, readNearLightTile, type NearBrick, type NearLightChunk, type NearLitBrick, type NearSolid } from './near-light';
export { traceNearLight } from './near-light-bake';
export { bakedFarBricks, decodeFarBricks, encodeFarBricks, FAR_BRICKS_BLOB_MAGIC, FAR_BRICKS_BLOB_VERSION, farBrickDirty, farBrickJobCells, farFineOf } from './far-bricks-baked';
export { FAR_ROOF_COLUMN, FAR_ROOF_COS_SHALLOW, FAR_ROOF_COS_STEEP, farRoofDistance, farRoofReach, farRoofThickness, type FarRoofColumns } from './far-bricks-roofs';
export { brickFarNodeBy, FAR_BRICK_SCALE_MAX, farBricksFromBlock, farBricksFromFaces, farCellApron, gatherFarCells, spanDistances, type ChunkCells, type FarCellBlock } from './far-bricks-faces';
export { FarFineNodes, type FarFineNodesHost } from './far-fine-nodes';
export { bakeFarFineNode, DEFAULT_FAR_BAKE_LEVEL_M, FAR_BAKE_LEVELS_M, FAR_FINE_BAKE_BUILD, farBakeLevelOf, farFineBakedLevels, finerFarBakeLevel, isFarBakeLevelM, type FarBakeLevelM } from './far-fine-bake';
export { FAR_FINE_COMMIT_BYTES, FAR_FINE_FADE_START_SHARE, FAR_FINE_GPU_FORESEEN_BYTES, FAR_FINE_HOLD_M_BY_TIER, FAR_FINE_RESELECT_MS, FAR_FINE_TOP_LEVEL, farBrickOctant, farFineBytes, farFineFade, farFineChunks, farFineDirty, FarFineIndex, farFineOctants, farFineScale, isFarFine, packFarFine, unpackFarFine, type FarFineBaked, type FarFineCells, type FarFineHost, type FarFineSources, type FarFineRefused } from './far-fine';
export { farBrickMarchedBox, farNodeMarchedBox, farNodeRayStartsInside, marchFarNode, marchFarNodeFrom, rayBox, type FarCellBox } from './far-bricks-node';
export { bakeFarBrick, bakeFarBrickGlow, bakeFarBrickGlowInto, bakeFineFarBrick, FAR_BRICK_AO_FLOOR, FAR_BRICK_BAKED_BYTES, FAR_BRICK_GLOW_BYTES, FAR_BRICK_SAMPLE_BYTES, FAR_BRICK_GPU_BYTES, farBakedGlowAt, FAR_GLOW_COLOUR_FLOOR, farGlowColour, FAR_GLOW_MATERIALS, FAR_GLOW_RATIO_MAX, farGlowOf, farGlowRatio, farGlowShare, hasAnyFarGlow, type FarGlowPalette, FAR_BRICK_GRADIENT_MIN, FAR_BRICK_TABLE_GPU_BYTES, farBricksGpuBytes, FAR_BRICK_NORMAL_SPAN_CELLS, FAR_PALETTE_WORDS, farBakedAt, farBrickFineShade, farBrickGradient, farBrickOcclusion, farBrickOcclusionAt, type FarPalette } from './far-bricks-shade';
export { FAR_BRICK_AO_OPEN, FAR_BRICK_SOFT_COS_FULL, FAR_BRICK_SOFT_COS_NONE, FAR_BRICK_SOFT_SPAN_CELLS, farOpenOcclusion, farSoftGradient, farSoftNormal, farSoftTap } from './far-bricks-soft';
export { FAR_BAKED_LEVELS, FAR_ENTRY_CACHE_BYTES, FAR_GAS_LEVELS, FAR_LIQUID_LEVELS, FAR_FOLLOW_BATCH_COLUMNS, FAR_FOLLOW_BATCH_MS, FAR_FOLLOW_HELD_COLUMNS, FAR_FOLLOW_SETTLE_MS, FAR_LATER_CODES, FAR_REREAD_SLICE, FAR_ERROR_PIXELS_BY_TIER, FAR_ERROR_PIXELS_RANGE, FAR_FIELD_BY_TIER, FAR_FIELD_MODES, FAR_GPU_BUDGET_BYTES_BY_TIER, FAR_JOBS_IN_FLIGHT, FAR_RESELECT_CELLS, FAR_VIEW_PIXELS_PER_RADIAN, FarField, farEventBytes, farViewOf, regionFarSource, type FarCacheLevelFiles, type FarDrawKind, type FarEvent, type FarFieldHost, type FarFieldMode, type FarFieldOptions, type FarNearRing, type FarNodeDraw, type FarNodeSource, type FarSettle, type FarStandIns, type RegionFarSourceOptions } from './far-field';
export { deriveMipNode, MipTree, type MipLevelView, type MipSource } from './mip-derive';
export { buildFaceSeam, seamBytes, SEAM_PIECE_PAD_CELLS, SEAM_RIM_CELLS, SEAM_WALK_STEPS, type FaceSeam, type NodeFace, type SeamCounts, type SeamFaceInput, type SeamPiece, type SeamSurface } from './lod-seam';
export { combineCoverage, lightCoverage, lightCoverageAt, PROP_SAMPLES_PER_AXIS, propBounds, propCellBox, propCoverageChunk, propCoverageLocal, type PropLocalCoverage, type PropShape } from './prop-coverage';
// After prop-coverage: the stamp reads its sample count, and the package's import cycle must reach prop-coverage first.
export { checkPropStamp, decodePropStamp, encodePropStamp, PROP_STAMP_CELL_M, PROP_STAMP_CELLS_MAX, PROP_STAMP_COVER_MASK, PROP_STAMP_PART, PROP_STAMP_SOLID, PROP_STAMP_VERSION, propStampBox, propStampCell, resamplePropStampInto, type PropPlace, type PropStamp, type PropStampMaterials } from './prop-stamp';
export { PROP_COVERAGE_PART, PropLightChannel, type LitShape, type LitStamp, type PropChannelHost } from './prop-channel';
export { GRID_STAMP_URL_PARAM, gridStampBounds, gridStampCells, gridStampCellsOfChunks, gridStampId, STAMP_CLASS, STRUCTURE_STAMP_DEFAULT, STAMP_QUARTER_SAMPLES, GridStampSampler, stampCellOfValue, stampClassOfValue, STAMP_COVER_BASE, stampGrid, STRUCTURE_STAMP_RULES, structureLitStamp, type GridStampCells, type GridStampStream, type StructureStampLocal, type StructureStampRule } from './structure-stamp';
export { GRID_WALK_TILE_M, GridWalkIndex, gridWalkOf, walkWithGrids, type GridWalk, type GridWalkCounts, type GridWalkHit } from './grid-walk';
export { VoxelOverlay } from './voxel-overlay';
export { canonicalShippedVoxelWorld, OPEN_REGION_FILES, shippedChunkSource, shippedFarFile, shippedFarSource, shippedLightSource, shippedSeaMask, shippedVoxelWorldsProblem, wholeFileByteSource, type ShippedFarCache, type ShippedVoxelFile, type ShippedPlant, type ShippedVoxelGrid, type ShippedVoxelWorld } from './shipped-world';
export { BRICK_HIT_VOXELS, BRICK_MIN_STEP_VOXELS, DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_INSIDE, DISTANCE_BRICK_OUTSIDE, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, distanceOfSample, sampleOfDistance } from './distance-brick-format';
export { FAR_GPU_PER_STORED_BYTE, FarGpuLedger } from './far-gpu-ledger';
export { FAR_SEEN_RELEASE_SHARE, FAR_SEEN_RESELECT_MS, FAR_SEEN_STRIDE, FAR_SEEN_TURN_MS, FAR_UNSEEN_ERROR_SCALE, FarSeenLog, type FarSeenWire } from './far-seen';
export { countGround, emptyCoverage, groundAt, type GroundCoverage, type GroundGap, type GroundQuery } from './stream-coverage';
export { walkBeforeSteps, walkCrossSteps, walkFaceRel, walkFirstSteps, walkRay, WALK_INV_NONE, type WalkRay } from './walk-steps';
export { LIGHT_STOP_COVERAGE, WALK_COVER_STEPS, WALK_MAX_STEPS, WALK_SPENT, WALK_STOPS, walkCoverPass, walkCoverStep, walkVoxels, type WalkBlockView, type WalkPartial, type WalkEnd, type WalkFarNode, type WalkHit, type WalkOptions, type WalkResult, type WalkSource, type WalkStop } from './occupancy-walk';
export { derivedWalkView, FarWalkNodes, lightStops, maskStopView, propStopView, walkPartialOf, streamerWalkBlocks, streamerWalkSource, WALK_EMPTY_VIEW, WALK_SOLID_VIEW, type WalkBlocksView, type WalkPropCoverage, type WalkStreamerView } from './walk-sources';
export { applyWalkWires, coverPartial, packWalkBlock, pageWalkView, WALK_BLOCK_SHIFT, WALK_BRICK_WORDS, WALK_CELL_WORDS, WALK_COVER_PAGES, WALK_COVER_WORDS, WALK_EMPTY_KEY, WALK_ENTRY_WORDS, WALK_MAX_PROBES, WALK_PAGE_WORDS, WALK_SEGMENT_PAGES, WalkBlockFeed, walkHash, walkKey, walkPageOffsets, WalkTable, type WalkBlockWire, type WalkPacked, type WalkWords } from './walk-pages';
export { WALK_BENCH_KINDS, walkBenchRandom, walkBenchRays, type WalkBatchRay, type WalkBenchKind } from './walk-bench';
export { airRegions, ALL_FACE_PAIRS, ALL_REGION_FACES, facePairBit, openRegionsArrays, openRegionsBytes, openRegionsOf, REGION_FACE, REGION_PORTAL, regionLabelAt, regionSkyAt, solidRegions, stampedRegions, type OpenRegionsOut } from './open-regions';
export { followStamps, followStream } from './stream-followers';
export { OpenRegionStitch, type OpenPortalInfo, type OpenRegionBox, type OpenRegionInfo, type OpenRegionStats, type RegionStamps, type RegionStreamerView } from './open-region-stitch';
export { packSeeThroughFocus, SEE_THROUGH_CELL_READS, SEE_THROUGH_FOCUS_STRIDE, SEE_THROUGH_LEVEL_FLOOR, SEE_THROUGH_MASK_EDGE, seeThroughCells, seeThroughPastSubject, seeThroughCutReads, seeThroughFocusAt, seeThroughMaskOrigin, type SeeThroughCellReader, type SeeThroughCells, type SeeThroughCut, type SeeThroughFocus } from './see-through-cells';
export { SKY_NONE, SkyColumns, type SkyColumnWire } from './sky-columns';
export { farBrickTops, FarSunTops, SUN_FAR_CELL_M, SUN_HEIGHT_NO_TOP, SUN_HEIGHT_NONE, SUN_HEIGHT_UNKNOWN, SUN_MARCH_FIRST_M, SUN_MARCH_REACH_M, SUN_COVER_OFFSET, SUN_MIN_RISE, SUN_NORMAL_OFFSET, SUN_TILE_TEXELS, SUN_WINDOW_TEXELS, SunHeightWindow, sunTileOffset, composeSkyTile, sunCovered, sunCoveredStandIn, sunLit, sunTopKnown, sunMarchT, sunShadeAt, sunShadeOf, type FarTopsPlace, type SunColumn } from './sun-heights';
export { buildWalkChunk, clearOf, DEFAULT_WALK_AGENT, DEFAULT_WALK_AGENT_THROUGH_SHUT, emptyWalkChunk, NO_WALK_PIECE, sameWalkChunk, standableIn, stepFits, walkCellOf, walkChunkBytes, walkSpanOf, walkSpanOffset, WALK_CLEARANCE_MAX, WALK_SPAN_MAX, WALK_STEP_CELLS, WalkStepper, type ChunkNavReader, type SectionNav, type WalkAgent, type WalkChunk, type WalkChunkLookup, type WalkPieceBase, type WalkStepSink } from './walk-graph-cells';
export { type WalkStamps } from './walk-graph-stamp';
export { denseRecordAt, GRID_RESAMPLE_SAMPLES, gridWorldCellBox, resampleGridInto, type GridCellBox, type GridRecordAt } from './grid-resample';
export { WALK_LINK_REACH_CELLS, WalkGraphLinks, type LinkedGrid, type WalkLink, type WalkLinkStats } from './walk-graph-links';
export { LINKED_DOOR_APART_M, LINKED_PATH_DOORS, LinkedWalkQueries, type LinkedPathAnswer } from './walk-graph-linked';
export { LINKED_REACH_PASSES, type LinkedReachAnswer } from './walk-graph-linked-reach';
export { WALK_GRAPH_NEIGHBOURS, WalkGraph, type WalkExit, type WalkGraphStats, type WalkGraphView } from './walk-graph';
export { WALK_QUERY_WAIT_SERVES, WalkQueries, type WalkPathAnswer, type WalkReachSeed, type WalkQueryCost, type WalkQueryOptions, type WalkReachAnswer, type WalkStatus } from './walk-graph-queries';
export { parseStructureDefinition, ROOF_AXES, ROOF_SHAPES, STAIR_FACINGS, STAIR_WIDTH_CELLS, STRUCTURE_DEFAULTS, StructureDefinitionError, translateDefinition, type FootprintPolygon, type RoofAxis, type RoofShape, type StairFacing, type StructureDefinition, type StructureMaterials, type StructureOpening, type StructureRoof, type StructureStair } from './structures/definition';
export { boxChunkKeys, boxChunks, type GeneratedDefinition, type StructureGenerator } from './structures/generator';
export { anchoredDefinition, BUILDING_GENERATOR, BUILDING_GENERATOR_VERSION, buildingChunk, buildingPlan, canonicalStructureDefinition } from './structures/building';
export { cityStairs, type CityStairColumn, type CityStairsBuilding } from './structures/city-stairs';
export { NO_ROOF, type BuildingPlan } from './structures/building-plan';
export { followOpening, OPENING_PROP_FIT_TOLERANCE_M, OPENING_SIZES, openingCells, openingFrame, propFitsOpening, yawQuaternion, type OpeningCells, type OpeningFrame, type OpeningSize } from './structures/openings';
export { captureOverrides, chunkRecordOf, regenerateAll, regenerateStructure, type RegenerateAllReport, type RegenerateReport, type StructureMisfit, type StructureToRegenerate } from './structures/regenerate';
export { emptyWorldRecord, groundOf, rewriteInWorld, sameWorldRecord, stillWritten, worldRecordCells, worldRecordChunks, writeRecordOf, type GroundReader, type LeftAlone, type WorldRecord, type WorldRewriteReport, type WorldWriter } from './structures/world-writer';
export { RIVER_BANK_REACH_M, RIVER_BANK_SLOPE, RIVER_SINK_M, SPLINE_VOXEL_KINDS, SPLINE_WRITER, SPLINE_WRITER_VERSION, type SplineBodyMeet, type SplineVoxelDefinition, type SplineVoxelKind } from './structures/spline-writer';
export { CellQueue, CellSet } from './water/cell-set';
export { cornerFlow, FALL_GRAVITY_MS2, FALL_LIP_MS, FALL_SEARCH_CELLS, fallFlow, fallPointsIn, fallSpeed, FLOW_GUIDE_DEPTH_M, FLOW_SLOPE_MS, FLOW_SURFACE_SEARCH_CELLS, flowCellsOf, flowFieldKey, flowFieldNear, flowGuide, flowGuideBox, flowScaleOf, flowSteps, liquidColumnAt, liquidFlowAt, LIQUID_PROBE_CELLS, liquidTopOf, NO_FLOW_GUIDES, type FallPoint, type FlowCells, type FlowField, type FlowGuide, type LiquidColumnAnswer, type LiquidFlowAnswer } from './water/flow';
export { AMBIENT_FLOWING_MS, surfaceSoundsIn, type SurfaceSoundPoint } from './water/ambient';
export { FLOW_ARROW_STILL_MS, flowArrowsIn } from './water/flow-arrows';
export { COURSE_BUCKET_M, COURSE_SEGMENT_FLOATS, courseIndex, courseNearest, courseSegments, type CourseIndex, type CourseNear, type CourseSegments } from './structures/course';
export { LIQUID_CLOSED, LIQUID_FLOW_STEPS_PER_MS, LIQUID_GROUND, LIQUID_OPEN, liquidCellKind, liquidKindOfValue } from './liquid-kind';
export { residentFlowCells, StreamFlow, type ResidentCells } from './stream-flow';
export { FILL_BREACH, FILL_OUTSIDE, fillOpen, fillPasses, fillRole, fillShape, fillShapeAt, fillStartRow, fillTopRow, fillValue, isLiquidOf, levelFill, liquidValue, walkFill, withinReach, type FillWalk, type FillWorld, type LevelFillResult, type LevelFillSpec, type LevelFillStatus } from './water/level-fill';
export { bodyCells, bodyStart, clearBody, fillLeaks, followBody, FOLLOW_CUT_MARGIN_CELLS, LEAK_GROUP_CELLS, regenerateBody, type BodyFollow, type BodyRegenerate, type CellWrites, type FillLeak, type FollowWholeWhy } from './water/body';
export { writeCells, type CellsWritten } from './water/write-cells';
export { FluidSettle, NO_SETTLE_SOURCES, SETTLE_SPANS_PER_TICK, SETTLE_READS_PER_TICK, SETTLE_CHUNK_WRITES_PER_TICK, SETTLE_NEAR_M, SETTLE_REACH_M, SETTLE_STEP_UNITS, SETTLE_SURFACE_FLOATS, SETTLE_TILE_CELLS, SettleNear, SETTLE_RIVER_DEPTH_M, SETTLE_TICK_HZ, type HeldSurface, type SettleBody, type SettleLevel, type SettleRiver, type SettleSources, type SettleStats, type SettleWorld } from './water/settle';
export { BANK_WET_HEIGHT_M, bankWetness, bankWrites, bodyBank, wetsAsBank, withWetness, type Bank } from './water/bank';
export { boxMeet, FOG_PATCH_SEED, fogBodySpec, fogCellBox, fogCellValue, fogChunks, fogChunkWrites, fogDensityAt, fogOwnsCell, fogRegions, type FogBodySpec, type FogPatches } from './fog/body';
export { floodBox, floodFill, floodSpec, gasSmoothWrites, SMOOTH_READ_MARGIN_CELLS, surfaceWrites, type EachCovered, type ReadCell } from './edit-surface';
export { forEachPlantTileWithin, PLANT_TILE_M, PLANT_TILE_MARGIN_M, PlantTileReader, plantTileDistance, plantTileDistanceSq, plantTileKey, plantTileKeyInt, plantTileOf, plantTilesWithin, tileHeld, tileHoldReach, type PlantTileDraw, type PlantTileSink, type PlantTilesRead } from './plant-tiles';
export { collisionForms, collisionPassBox, CollisionPasses, PASS_BOX_FLOATS, passBoxCells } from './collision-pass';
export { BASE_LAYER_ID, BIOME_GRID, checkDugValue, HEIGHTMAP_GRID, HEIGHTMAP_NO_LEVEL, HEIGHTMAP_STEP_M, heightmapLevelCells, COLUMN_CHANNEL_TYPES, columnGridFileName, editLayerOf, HEIGHT_GRID, isLayerKind, isManualLayerKind, LAYER_CACHE_BUDGET_BYTES, LAYER_DUG_VALUE, LAYER_EVALUATOR_VERSION, LAYER_HEIGHT_STEP_M, LAYER_HEIGHT_STEPS, LAYER_ID_MAX, LAYER_KIND_FORMS, LAYER_KINDS, LAYER_STAMPS_FILE, MASK_GRID, PAINT_GRID, parseColumnGridFileName, type ColumnChannel, type ColumnChannelType, type ColumnGridForm, type LayerFiles, type LayerKind, type LayerKindForm } from './layers/layer-format';
export { canonicalColumnTile, channelIndex, checkColumnTileBytes, COLUMN_GRID_DISTINCT_MAX, COLUMN_GRID_ENTRY_BYTES, COLUMN_GRID_HEADER_BYTES, COLUMN_GRID_VERSION, ColumnGrid, columnGridDistinct, ColumnGridError, columnData, columnTileSamples, columnTileSide, decodeColumnTile, encodeColumnGrid, encodeColumnTile, fitsChannel, type ColumnData, type ColumnGridHeader, type ColumnGridTile, type ColumnTile, type PlacedColumnTile } from './layers/column-grid';
export { checkDugStore, checkSculptStores } from './layers/sculpt-stores';
export { layerContentKey, layerKeysBytes, LAYER_KEYS_FORMAT, parseLayerKeys, type KeyedInput, type KeyedLayer, type KeyedSource, type LayerKeyInput } from './layers/layer-key';
export { BIOME_ID_MAX, canonicalEditLayer, EDIT_LAYER_OP_TARGET, EDIT_LAYER_OPS, EDIT_LAYER_STEP_MAX, EDIT_LAYER_VERSION, type EditLayerCommand, type EditLayerOp } from './layers/edit-layer';
export { layerColumnHash, layerColumnThreshold, layerWorldSeed } from './layers/column-hash';
export { columnHeight, columnTop, foldBox, groundColumn, moveColumnTop, paintColumnTop, type FoldBox } from './layers/column-writer';
export { columnReader, foldChunkColumn, foldLayers, foldRing, type ColumnReader, type FoldContext, type FoldCounts, type FoldLayer } from './layers/fold';
export { canonicalGroupSeed, canonicalMaterialGroups, foldMaterialGroups, MATERIAL_GROUP_DEPTH_CELLS, MATERIAL_GROUP_LIMITS, MaterialGroupError, materialPicker, type MaterialGroup, type MaterialGroupMember, type MaterialGroups, type MaterialPicker } from './layers/material-groups';
export { BIOME_BLEND_DEFAULTS, BIOME_SAMPLE_M, biomeProbeAt, blendedBiomeIds, foldBiome, type BiomeBlend, type BiomeFoldEntry, type BiomeProbe, type BiomeRuleProbe, type BiomeRuleWhyNot } from './layers/biome-fold';
export { flattenSample, raiseSample, sampleHeight, type HeightSample } from './layers/height-dabs';
export { applyColumnOp, BIOME_PAINT_COVER, dabCoverage, EDIT_LAYER_SMOOTH_COLUMNS, editLayerForm, type ColumnOpReads, type TileCoverage } from './layers/column-dabs';
export { dirtyReach, LAYER_KIND_TABLE, type LayerDirties, type LayerKindRow, type LayerReach } from './layers/kinds';
