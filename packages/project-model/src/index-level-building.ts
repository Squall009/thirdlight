/**
 * The public names of heightfield terrain, its splines and scatter, and generated architecture (and a retired
 * block layer's stored chunks):
 * one part of the package's index, kept apart so the index has room.
 */
// The paint brush (any paint target).
export { BRUSH_FALLOFFS, BRUSH_HARDNESS_DEFAULT, BRUSH_MASK_LIMITS, BRUSH_STROKE_KEYS, PAINT_BRUSH_LIMITS, StrokeCoverage, brushFalloff, brushHalfRadius, brushMask, brushStrokeError, brushStrokeOptions, paintBrushError, paintPoint, strokeAmount, strokeCoverage, type BrushFalloff, type BrushMask, type BrushStrokeOptions, type DabStroke, type PaintBrush, type PaintLayout } from './paint-brush';
// Trim sheets: the trim material's row table, strip coordinates, mip bounds, padding checks.
export {
  TRIM_DATA_GLTF_ATTRIBUTE,
  TRIM_DATA_OCCLUSION,
  TRIM_DATA_WETNESS,
  TRIM_DENSITY_MAX,
  TRIM_DENSITY_MIN,
  TRIM_PADDING_MAX,
  TRIM_SHEET_DEFAULTS,
  TRIM_SHEET_SIZE_MAX,
  TRIM_HEIGHT_TOLERANCE,
  TRIM_STARTER_LAYOUT,
  TRIM_STARTER_ROWS,
  canonicalTrimSheet,
  defaultTrimSheet,
  equalTrimRows,
  trimLayoutMissing,
  trimMaxFootprint,
  trimPaddingProblems,
  trimRowDensity,
  trimRowMetres,
  trimRowOf,
  trimRowV,
  trimRunMapping,
  trimSafeMipLevel,
  trimSheetErrors,
  trimSheetFromLayout,
  trimSheetMipLevels,
  trimSheetProblems,
  trimSheetSafeMipLevel,
  trimCellMetres,
  trimCellOf,
  trimU,
  trimV,
  writeTrimStripUvs,
  writeTrimVertexColour,
  type TrimCell,
  type TrimLayoutImport,
  type TrimPaddingProblem,
  type TrimRow,
  type TrimRunMapping,
  type TrimSheet,
  type TrimSheetError,
  type TrimSheetProblem,
} from './trim-sheet';
export { SEE_THROUGH_DEFAULTS, SEE_THROUGH_FIELDS, SEE_THROUGH_LIMITS, SEE_THROUGH_NUMBER_FIELDS, SEE_THROUGH_OCCLUDERS, SEE_THROUGH_SUBJECTS, SEE_THROUGH_SETTING_KEYS, seeThroughSettingsOf, seeThroughSettingsOfProject, type SeeThroughSettings } from './see-through';
export { CUTAWAY_FADE_RANGE, CUTAWAY_FADE_SECONDS } from './cutaway-layer';
// A retired block layer's stored chunks, as the store reads and writes its chunk files (kept, not read).
export { BLOCK_CHUNK_COMPRESSION, BLOCK_CHUNK_DATA_KEY, BLOCK_CHUNK_HEADER_BYTES, decodeBlockChunks, encodeBlockChunks, readBlockChunkData, wrapBlockChunkData, type BlockChunkCompression, type BlockCell, type BlockChunk, type BlockEdge, type BlockLayerData, type BlockRegion, type CellMetaValue } from './block-chunk-binary';
export { BINARY_COMPRESSION, BINARY_HEADER_BYTES, hasBinaryMagic, readBinaryBlob, wrapBinaryBlob, type BinaryCompression } from './binary-container';
export {
  TERRAIN_FIELDS,
  TERRAIN_HEIGHT_LIMIT,
  TERRAIN_HEIGHT_STEPS,
  TERRAIN_LOD_DISTANCE_LIMITS,
  TERRAIN_MACRO_DISTANCE_LIMITS,
  TERRAIN_SPACING_LIMITS,
  TERRAIN_TILE_COORD_MAX,
  TERRAIN_TILE_SAMPLES,
  TERRAIN_TILE_SAMPLES_DEFAULT,
  canonicalTerrain,
  terrainFlatStep,
  terrainHeightOf,
  terrainStepOf,
  terrainTileKey,
  terrainTileSize,
  validateTerrainComponent,
  type TerrainComponent,
  type TerrainTileRef,
} from './terrain';
// Splines: one curve component (roads, rivers, rails) and its curve in the world.
export {
  SPLINE_FALLOFF_DEFAULT,
  SPLINE_FIELDS,
  SPLINE_LIMITS,
  SPLINE_MATERIAL_SLOT,
  SPLINE_MESH_KINDS,
  SPLINE_MESH_STEP_DEFAULT,
  SPLINE_RIVER_DEPTH_DEFAULT,
  SPLINE_SCATTER_MARGIN_DEFAULT,
  SPLINE_SURFACE_OFFSET_DEFAULT,
  SPLINE_TERRAIN_SHAPES,
  SPLINE_WATER_FLOW_DEFAULT,
  SPLINE_WATER_FOAM_DEFAULT,
  SPLINE_WIDTH_DEFAULT,
  canonicalSpline,
  splineMakesData,
  splinePieceAssets,
  validateSplineComponent,
  type SplineComponent,
  type SplineMeshKind,
  type SplineMeshSettings,
  type SplinePieceSettings,
  type SplinePoint,
  type SplineScatterSettings,
  type SplineTerrainSettings,
  type SplineTerrainShape,
  type SplineVoxelSettings,
} from './spline';
export { SPLINE_VOXEL_STEP, sceneVoxelSplines, splineVoxelDefinition, splineVoxelWorld, type SceneVoxelSpline } from './spline-voxels';
export { SPLINE_TABLE_STEP, SplineCurve, newSplineFrame, type SplineFrame, type SplineNearest } from './spline-curve';
export { SPLINE_MADE_LAYOUT, SPLINE_MADE_MAGIC, SPLINE_MESH_PIECE_METRES, decodeSplineMade, encodeSplineMade, isSplineMadeBlob, makeSpline, splinePieceCopies, sweepSplineMesh, type SplineMade, type SplineMeshLevel, type SplineMeshPiece } from './spline-mesh';
export { SplineScatterBands, TERRAIN_SPLINE_STEP, TerrainSplineLayer, rasterizeSpline, splineScatterReach, splineScatterRect, terrainSplineInputs, terrainSplineReach, terrainSplineRect, type SplineRaster, type TerrainSplineInput, type TerrainSplinePaint } from './terrain-splines';
export { MATERIAL_LAYER_MAX } from './material-layers';
export {
  TERRAIN_PAINT_BYTES,
  TERRAIN_SAMPLE_LAYERS,
  TERRAIN_TILE_HEADER_BYTES,
  TERRAIN_TILE_MAGIC,
  TERRAIN_WEIGHT_BYTES,
  cloneTerrainTile,
  decodeTerrainTile,
  encodeTerrainTile,
  flatTerrainTile,
  isTerrainTileBlob,
  readTerrainTileBlob,
  setTerrainHole,
  terrainBakedLayers,
  terrainHoleAt,
  terrainLayersAt,
  terrainTileBlobBytes,
  terrainTileBytes,
  wrapTerrainTile,
  type TerrainTile,
} from './terrain-tile';
// A streamed terrain's overview: every tile at its coarsest level, one blob a build ships.
export {
  TERRAIN_OVERVIEW_SAMPLES,
  decodeTerrainOverview,
  encodeTerrainOverview,
  isTerrainOverviewBlob,
  readTerrainOverviewBlob,
  terrainOverviewTile,
  wrapTerrainOverview,
  type TerrainOverviewTile,
} from './terrain-overview';
export { STREAMING_RADIUS_LIMITS } from './streaming-limits';
// World streaming: rings around the camera within which terrain tiles and block chunks are loaded, a memory budget.
export {
  STREAMING_BUDGET_DEFAULT_MB,
  STREAMING_BUDGET_MAX_MB,
  STREAMING_BUDGET_MIN_MB,
  STREAMING_HYSTERESIS_SHARE,
  inStreamRing,
  nearestSquareDistance,
  resolveStreamingRings,
  squareDistance,
  streamingBudgetBytesOf,
  validateStreamingRings,
  type ResolvedStreamingRings,
  type StreamingRings,
  type StreamRing,
} from './world-streaming';
export {
  TERRAIN_BRUSH_LIMITS,
  TERRAIN_NOISE_HASH,
  TERRAIN_SCULPT_KINDS,
  TerrainSamples,
  holeTerrain,
  paintTerrain,
  paintTerrainSample,
  rampTerrain,
  sculptTerrain,
  terrainDabSamples,
  terrainNoise,
  type TerrainHoleDab,
  type TerrainPaintDab,
  type TerrainRamp,
  type TerrainSculptDab,
  type TerrainSculptKind,
} from './terrain-edit';
export { HEIGHTMAP_FORMATS, HEIGHTMAP_MAX_SAMPLES, TERRAIN_ADD_TILES_MAX, decodeHeightmap, extendTerrainTiles, importHeightmap, type Heightmap, type HeightmapFormat, type HeightmapOptions } from './terrain-import';
export { TerrainField, terrainCellStep, type TerrainSample } from './terrain-field';
// Edit layers: stamps, erosion and the splines combined over the hand-made ground into the drawn heights.
export {
  TERRAIN_LAYER_KINDS,
  TERRAIN_SPLINES_LAYER_ID,
  TERRAIN_STAMP_FALLOFF_DEFAULT,
  TERRAIN_STAMP_MODES,
  TERRAIN_STAMP_SIZE_LIMITS,
  TerrainLayerStack,
  canonicalTerrainLayers,
  decodeTerrainDelta,
  encodeTerrainDelta,
  terrainLayerChangeRects,
  terrainLayerOrder,
  terrainLayerTileDigests,
  terrainStampRect,
  validateTerrainLayers,
  type TerrainErosionLayer,
  type TerrainLayer,
  type TerrainLayerKind,
  type TerrainLayerSources,
  type TerrainLayerTileRef,
  type TerrainSplinesLayer,
  type TerrainStamp,
  type TerrainStampMode,
  type TerrainStampsLayer,
} from './terrain-layers';
export {
  EROSION_FADE_SAMPLES,
  EROSION_LIMITS,
  EROSION_MARGIN_SAMPLES,
  EROSION_MAX_SAMPLES,
  HYDRAULIC_DEFAULTS,
  THERMAL_DEFAULTS,
  erodeGrid,
  validateErosionSettings,
  type ErosionGrid,
  type ErosionSettings,
  type HydraulicErosion,
  type ThermalErosion,
} from './terrain-erosion';
// Material rules: one rule list paints terrain (baked into tiles by its edits) and block layers (at meshing).
export {
  SURFACE_RULE_BLOCK_LAYERS,
  SURFACE_RULE_CAVITY_RADIUS,
  SURFACE_RULE_FIELDS,
  SURFACE_RULE_LIMITS,
  SurfaceRuleSet,
  canonicalSurfaceRules,
  ruleConditionsAt,
  ruleNoise,
  ruleRangeAt,
  validateSurfaceRules,
  type RuleRange,
  type SurfacePoint,
  type SurfaceRule,
} from './surface-rules';
export { bakeTerrainRules, terrainBakeMargin, terrainBakeRect, type TerrainBakeOver, type TerrainSampleRect } from './terrain-rules';
// Rule scatter: models placed by rules on terrain (copies baked per tile) and block layers (per chunk).
export {
  FOLIAGE_NEAR_METRES,
  SCATTER_BAKE_MAX_CANDIDATES,
  SCATTER_BLOB_DISTANCE,
  SCATTER_MIN_NORMAL_Y,
  SCATTER_BLOB_MAGIC,
  SCATTER_CHUNK_METERS_DEFAULT,
  SCATTER_COVER_DISTANCE_DEFAULT,
  SCATTER_LIMITS,
  SCATTER_RULE_FIELDS,
  bakeScatterCell,
  canonicalScatterRules,
  chunkScatterError,
  coverScatterRules,
  decodeChunkScatter,
  decodeScatterCell,
  encodeChunkScatter,
  encodeScatterCell,
  sameScatterCell,
  scatterCellBytes,
  scatterCellCopies,
  scatterReach,
  scatterRuleAssets,
  scatterRuleSeed,
  scatterStrokeRect,
  storedScatterRules,
  strokeScatterEdits,
  validateScatterRules,
  withScatterEdits,
  type ScatterBakeResult,
  type ScatterCell,
  type ScatterCopies,
  type ScatterGround,
  type ScatterLayerCondition,
  type ScatterRect,
  type ScatterRule,
  type ScatterStroke,
  type ScatterSurface,
} from './scatter';
export { COVER_POINT_FLOATS, COVER_POINT_STEPS, bakeCoverPoints, coverPointAt, coverPointCopy, coverPointNormal, coverPointsBelow, type CoverPoint, type CoverPointSet } from './cover-points';
export { terrainScatterSurface } from './scatter-surfaces';
export { MESH_COVER_CHUNK_METRES, meshCoverChunkRect, meshCoverChunks, meshScatterSurface, validateMeshCoverRules } from './mesh-scatter';
export { surfaceAt, type SurfaceAt, type SurfaceSource, type SurfaceTerrainSource } from './surface-query';
export { bakeTerrainScatter, isScatterBlob, scatterBlobOf, scatterCellOfBlob, terrainChangedSamples, terrainTileRect } from './terrain-scatter';
export { architectureShipsMeshesOf, blockChunkStorageOf, maxSlopeClimbOf } from './content-settings';
// Generated architecture: parameters in the scene, geometry made at load (sweeps, repeats and fills on a trim sheet).
export {
  ARCHITECTURE_AO_DEFAULTS,
  ARCHITECTURE_CHUNK_DEFAULT,
  ARCHITECTURE_ELEMENT_KINDS,
  ARCHITECTURE_FIELDS,
  ARCHITECTURE_FILL_SHAPES,
  ARCHITECTURE_LIMITS,
  ARCHITECTURE_LOD_DISTANCE_DEFAULT,
  ARCHITECTURE_MATERIAL_SLOT,
  ARCHITECTURE_PANE_MATERIAL_SLOT,
  ARCHITECTURE_STAIR_RISER,
  ARCHITECTURE_STEP_DEFAULT,
  ARCHITECTURE_DOOR_SILL_MAX,
  ARCHITECTURE_DOOR_SPAWN_DISTANCE,
  ARCHITECTURE_ROOF_OVERHANG_DEFAULT,
  ARCHITECTURE_ROOF_SHAPES,
  ARCHITECTURE_ROOF_SLOT_DEFAULT,
  architectureMaterialSlots,
  architectureModelAssets,
  canonicalArchitecture,
  validateArchitectureComponent,
  type ArchitectureComponent,
  type ArchitectureElement,
  type ArchitectureFill,
  type ArchitectureFillShape,
  type ArchitectureFloorHole,
  type ArchitectureModelRef,
  type ArchitectureStair,
  type ArchitectureOpening,
  type ArchitectureMask,
  type ArchitectureOutline,
  type ArchitectureOverride,
  type ArchitecturePath,
  type ArchitectureProfile,
  type ArchitectureRepeat,
  type ArchitectureSweep,
  type ArchitectureBuilding,
  type ArchitectureBuildingInterior,
  type ArchitectureInteriorOf,
  type ArchitectureRoof,
  type ArchitectureRoofShape,
  type ArchitecturePin,
} from './architecture';
// Buildings whose interiors are scenes of their own: the interior made there, the doors' links.
export { architectureDoorLinks, buildingInteriorEntity, buildingInteriorId, isBuildingDoor, withBuildingInteriors, type ArchitectureDoorLink, type ArchitectureDoorSide, type BuildingSourceEntity } from './arch-buildings';
export { largestRectangles } from './arch-roof';
export {
  ARCHITECTURE_GENERATOR_VERSION,
  ARCHITECTURE_SWEEP_CELL,
  architectureChunkInput,
  architectureSheets,
  architectureChunkKeys,
  architectureChunks,
  architectureColliders,
  architectureLightBlockers,
  architectureCopies,
  architectureFloorTriangles,
  generateArchitecture,
  generateArchitectureChunk,
  joinArchitectureChunkParts,
  sheetFor,
  trimSheetOfMaterial,
  type ArchitectureChunk,
  type ArchitectureChunkKey,
  type ArchitectureChunkPart,
  type ArchitectureChunkMesh,
  type ArchitectureCollider,
  type ArchitectureCopySet,
  type ArchitectureMeshBounds,
  type ArchitectureSheets,
} from './arch-generate';
export { ARCHITECTURE_BLOB_LAYOUT, ARCHITECTURE_BLOB_MAGIC, decodeArchitectureChunks, encodeArchitectureChunks, isArchitectureBlob } from './arch-blob';
export type { ArchMeshArrays } from './arch-mesh';
// Architecture styles (graphs of the generator's operators) and presets (a style plus values, deriving from presets).
export { ARCHITECTURE_GRAPH_NODES, ARCHITECTURE_MASK_SOURCES, ARCHITECTURE_PRESET_GRAPH_KIND, ARCHITECTURE_PRESET_KIND, ARCHITECTURE_STYLE_GRAPH_KIND, ARCHITECTURE_STYLE_KIND } from './arch-style-kinds';
export { ARCHITECTURE_STARTER_GRAPHS, architectureGraphTemplate, type ArchitectureStarterGraph } from './arch-style-starters';
export {
  ARCHITECTURE_GRAPH_KINDS,
  architectureGraphsOf,
  architectureStylesOf,
  maskWeight,
  paintedMaskAt,
  resolveArchitecturePreset,
  validateArchitectureGraphs,
  type ArchitectureExpansion,
  type ArchitectureGraphLike,
  type ArchitectureMaskBinding,
  type ArchitecturePresetDef,
  type ArchitecturePreview,
  type ArchitectureRoomOpening,
  type ArchitectureRoomPlan,
  type ArchitectureStyleDef,
  type ArchitectureStyleParam,
  type ArchitectureStyles,
  type ResolvedArchitecturePreset,
} from './arch-style';
export { architectureRowMismatches, architectureRowTies, architectureTiedRow, fitsTrimRow, formatRowMetres, type ArchitectureRowMismatch, type ArchitectureRowTie } from './arch-style-rows';
// Rooms and runs (closed and open outlines): shared walls, storeys, stairs; what a block layer reads of them.
export { ARCHITECTURE_FLOOR_ON_CELLS, ARCHITECTURE_STAIR_SLOTS, ARCHITECTURE_STOREY_HEIGHT_FALLBACK, expandArchitecture, reversedPath, type ArchitectureExpandOptions } from './arch-rooms';
// Distances along an outline as the generator measures them (arcs, chamfers and offsets in): where an opening's `at` falls.
export { samplePath as sampleArchitecturePath, type PathSamples as ArchitecturePathSamples } from './arch-path';
// Floor plans and furnishing: room programs and furnishing sets (games' graphs), the splitter and the placer.
export {
  FLOOR_PLAN_GRAPH_NODES,
  FURNISHING_SET_GRAPH_KIND,
  FURNISHING_SET_KIND,
  PROP_PLACES,
  ROOM_PROGRAM_GRAPH_KIND,
  ROOM_PROGRAM_KIND,
  ROOM_STOREYS,
  floorPlanGraphTemplate,
  furnishingSetDef,
  roomProgramDef,
  type FurnishingLightDef,
  type FurnishingPropDef,
  type FurnishingSetDef,
  type PropPlace,
  type RoomProgramDef,
  type RoomStoreys,
  type RoomTypeDef,
} from './arch-plan-kinds';
export { FLOOR_PLAN_TRIES, footprintZones, splitFloorPlan, type FloorPlan, type FloorPlanDoor, type FloorPlanInput, type FloorPlanRoom, type FloorPlanStair, type PlanRect } from './arch-floor-plan';
export { FURNISH_CELL, furnishLights, furnishRoom, facingDir, facingOf, type FurnishedLight, type FurnishedProp, type FurnishOpening, type FurnishPin, type FurnishRoom } from './arch-furnish';
export { buildingFloorPlan, buildingFrontDoors, floorPlanOutlines, propElement, standInElement, ARCHITECTURE_STAND_IN_SLOT } from './arch-building-plan';
export { furnishingLightEntity, furnishingLightId, furnishingLightsOf, withFurnishingLights, type LightSourceEntity } from './arch-lights';
export { buildRoomGraph, portalDistance, portalRect, RoomGraph, roomVisibility, ROOM_OUTSIDE, walkRooms, type GraphPortal, type GraphPortalKind, type GraphRoom, type RoomGraphObject, type RoomVisibility, type ViewProjection } from './arch-portals';
