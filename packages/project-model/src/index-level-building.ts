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
export { MATERIAL_LAYER_MAX } from './material-layers';
// A streamed terrain's overview: every tile at its coarsest level, one blob a build ships.
export { STREAMING_RADIUS_LIMITS } from './streaming-limits';
// World streaming: rings around the camera within which terrain tiles and block chunks are loaded, a memory budget.
// Edit layers: stamps, erosion and the splines combined over the hand-made ground into the drawn heights.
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
// Rule scatter: models placed by rules on terrain (copies baked per tile) and block layers (per chunk).
export {
  FOLIAGE_NEAR_METRES,
  SCATTER_BAKE_MAX_CANDIDATES,
  SCATTER_BLOB_DISTANCE,
  SCATTER_MIN_NORMAL_Y,
  SCATTER_BLOB_MAGIC,
  SCATTER_CHUNK_METERS_DEFAULT,
  SCATTER_COVER_DISTANCE_DEFAULT,
  COVER_FADE_START,
  SCATTER_LIMITS,
  SCATTER_RULE_FIELDS,
  HANG_AXES,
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
  type HangAxis,
  type ScatterStroke,
  type ScatterSurface,
} from './scatter';
export { COVER_POINT_FLOATS, COVER_POINT_STEPS, bakeCoverPoints, coverPointAt, coverPointCopy, coverPointNormal, coverTurnDeg, HANG_AXIS_ANGLE, HANG_MIN_ACROSS, coverPointsBelow, CoverCopyReader, type CoverPoint, type CoverPointSet } from './cover-points';
export { MESH_COVER_CHUNK_METRES, meshCoverChunkRect, meshCoverChunks, meshScatterSurface, validateMeshCoverRules } from './mesh-scatter';
export { blockChunkStorageOf, maxSlopeClimbOf } from './content-settings';
// Generated architecture: parameters in the scene, geometry made at load (sweeps, repeats and fills on a trim sheet).
// Buildings whose interiors are scenes of their own: the interior made there, the doors' links.
// Architecture styles (graphs of the generator's operators) and presets (a style plus values, deriving from presets).
// Rooms and runs (closed and open outlines): shared walls, storeys, stairs; what a block layer reads of them.
// Distances along an outline as the generator measures them (arcs, chamfers and offsets in): where an opening's `at` falls.
// Floor plans and furnishing: room programs and furnishing sets (games' graphs), the splitter and the placer.
