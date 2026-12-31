/**
 * @thirdlight/exporter — public surface (dependencies.md row:
 * `.` — `exportProject(ctx) → result`, `ERROR_CODES`).
 *
 * The `.` subpath is the export operation invoked by the backend
 * (`POST /api/v1/admin/projects/:projectId/export`, admin scope). It is not
 * a browser command.
 *
 * The browser export bundle entry (`src/export-bootstrap.ts`) is NOT a
 * public export: it is reached by file path at build time (the bundle graph
 * allows "that file only"); the `exports` map does not expose it.
 *
 * Node-side code of this package imports no Node builtins (dependencies.md
 * `node: []`): the workspace service AND the IO facade are injected
 * (types-only `@thirdlight/workspace` edge; `ExportFs` supplied by the
 * backend). The only external runtime dependency is `esbuild`, used
 * with `write: false` so the built bytes stay in memory.
 */

export { exportProject, type ExportContext, type ExportFs } from './export';
export { exportProjectM3, EXPORT_FILES_OUTSIDE_DIGEST } from './export-m3';
export { buildM3Bundle, buildSimWorkerBundle, type M2BundleFailure, type M2BundleResult } from './export-bundle';
// An export folder's digest over its files, the one the export records (a desktop build checks the folder against it).
export { digestEmittedClosure } from '@thirdlight/project-model';
// Play and the export build without the formats the voxel world retired.
export { contentWithoutRetired, sceneWithoutRetired } from './closure-retired';
// The shared closure builder + the export/play runtime composition
// (dependencies.md `exporter` row: "the shared manifest/closure builder").
export {
  buildContentClosureM3,
  CLOSURE_STAGES,
  closureCacheStats,
  type ClosureStage,
  type ClosureArtifact,
  type ClosureLibraryModule,
  type ClosureSourceMap,
  type ClosureBehavior,
  type ContentClosureCompilerPort,
  type ContentClosureError,
  type ContentClosureM3,
  type ContentClosureM3Input,
} from './content-closure';
export { SLOT_ARRAY_ID_PREFIX, type ClosureSlotLayer, type ClosureTextureSlots } from './closure-texture-slots';
export { closureVoxelMaps, voxelMapUses, type ClosureMapSource, type ClosureVoxelMapFile, type ClosureVoxelMaps } from './closure-voxel-maps';
export { staticModelUses, type ModelBricksRow } from './model-bricks';
// What a build ships and how it plans its decal pages, without making the build (the editor's decal atlas).
export { shippedMaterialsOfCapture } from './closure-materials';
export { closureDecalPages, decalPageInput, decalPageReportOf, DECAL_PAGE_ID_PREFIX, type AssetRecordLike, type ClosureDecalPageArray, type ClosureDecalPageArrays, type ClosureDecalPages } from './closure-decal-pages';
export { type GzipPort } from './export-types';
export { referencedVoxelWorlds, shipVoxelWorlds, type ExportVoxelFile, type ExportVoxelWorldAnswer, type ExportVoxelWorlds } from './closure-voxel-worlds';
// A build read whole from its catalog (a tool or a test reads what the closure wrote; a game page reads it lazily, game-host).
export { readRuntimeContentSync, type ExpandedRuntimeContent } from '@thirdlight/project-model';
export { checkBundleGraphM3 } from './graph';
// The frozen engine exports bundle from (`npm run build` writes it; the backend points exports at it).
export { EXPORT_BOOTSTRAP, EXPORT_ENGINE_DIR, exportEnginePackages } from './export-engine';
export { decodersNeeded } from './decoders';
export {
  assertRelativeClosure,
  scanAssetContainer,
  scanFontContainer,
  scanGlbContainer,
  scanImageContainer,
  scanAudioContainer,
  scanWasmContainer,
  textPatternCounts,
  socketNameProblem,
  SOCKET_TRANSPORT_FORM,
  type ContainerResult,
  type M2ScanCounts,
} from './export-content-scan';
export {
  ERROR_CODES,
  clip,
  type ExportError,
  type ExportErrorClass,
  type ExportErrorCode,
  type ExportResult,
} from './errors';
// The declared-dependency module resolver, re-exported for the
// backend (whose project-model edge is types-only): templates resolve their
// declared modules at creation through the same function the closure uses.
export { resolveRequiredModules, type ResolveModulesResult, type UnresolvedModule } from '@thirdlight/project-model';
/** What an export's warnings say of a voxel world whose far cache was still being built. */
export { VOXEL_FAR_CACHE_BUILDING_PROBLEM } from '@thirdlight/project-model';
