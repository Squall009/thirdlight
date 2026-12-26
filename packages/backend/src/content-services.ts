/**
 * The content side of the backend: imports (FBX conversion, KTX2 encoding,
 * extracted model textures, folder imports), the game folder's file check,
 * texture slot arrays and decal pages, engine packs, and the content
 * transport (bounded uploads, jobs, content queries, the authenticated
 * asset-byte read). Every write and read goes through the workspace service;
 * the transport does no filesystem work itself.
 */
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import type { BehaviorCompiler } from '@thirdlight/behavior-build';
import type { SessionError } from '@thirdlight/protocol';
import type { WorkspaceService } from '@thirdlight/workspace';

import { createAssetFileCheck, reimportProblemLines } from './asset-files';
import { createAssetImport } from './asset-import';
import { createAssetUpdate } from './asset-update';
import { createAssetWorkers } from './asset-workers';
import type { BackendConfig } from './config';
import { ContentRoutes } from './content';
import { createDecalPageAssembler } from './decal-page-assembly';
import { createFbxConverter } from './fbx';
import { createFileCommands } from './file-commands';
import { createFileProgress } from './file-progress';
import { createFolderImport } from './folder-import';
import { createHeightAlphaChecks } from './height-alpha';
import { sendError, sendJson } from './http';
import { createModelBrickImports } from './model-bricks';
import { createModelExtraction } from './model-extraction';
import { createTextureExtraction } from './model-textures';
import { createPackInstaller } from './packs';
import type { RecordProblem } from './problems';
import { createInlineTextureEncoder, createWorkerTextureEncoder } from './texture-encode';
import { createTextureSlotAssembler, type TextureSlotAssembler } from './texture-slots';
import { createVoxelMapFiles } from './voxel-map-files';
import { createStudio } from './studio';
import { createThumbnailCache } from './thumbnails';
import type { OriginDoc } from './util';

/** A worker script beside the deployment bundle; null when this runs from source (the work is done in this thread). */
function bundledWorker(name: string): URL | null {
  const url = new URL(name, import.meta.url);
  return url.protocol === 'file:' && existsSync(decodeURIComponent(url.pathname)) ? url : null;
}

export interface ContentServicesDeps {
  readonly config: BackendConfig;
  readonly service: WorkspaceService;
  readonly nowMs: () => number;
  readonly behaviorCompiler: Pick<BehaviorCompiler, 'pinnedModules'>;
  readonly logStartup: (message: string) => void;
  readonly recordProblem: RecordProblem;
  /** Send a frame to the project's connected editors. */
  readonly sendToProject: (projectId: string, frame: Record<string, unknown>) => void;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  /** A command the content side ran was applied (the file check's, a pack's). */
  readonly onApplied: (projectId: string, requestId: string, revision: number, origin: OriginDoc | null, change: unknown, sceneId?: string) => void;
  /** A full file check of the project finished. */
  readonly onChecked: (projectId: string) => void;
}

export function createContentServices(deps: ContentServicesDeps) {
  const { config, service, nowMs, logStartup, recordProblem } = deps;
  const fbx = createFbxConverter({ blender: config.blenderPath ?? 'blender', workRoot: join(config.dataRoot, '.convert') });
  // KTX2 encoding, and the import's file work (reading, hashing, inspecting, models converted), on threads of their own.
  const ktx2Worker = bundledWorker('./ktx2-worker.mjs');
  const textureEncoder = ktx2Worker !== null ? createWorkerTextureEncoder(ktx2Worker) : createInlineTextureEncoder();
  const assetWorkers = createAssetWorkers(bundledWorker('./asset-worker.mjs'));
  const imports = createAssetImport({ service, workers: assetWorkers, fbx, textureEncoder });
  // Imported models get their lighting shape and stamp made right after the import.
  const modelBricks = createModelBrickImports({ service, workers: assetWorkers, log: logStartup });
  // Per-layer texture slots' arrays (Play, the export and the editor's views), cached in the import cache.
  // Decal pages ride on the same port: the builds that assemble slot arrays make the pages too.
  const decalPages = createDecalPageAssembler({ service, encoder: textureEncoder, now: nowMs });
  // Height in alpha: the albedos layered surfaces blend by height are checked, and an array gives a layer without one a brightness height.
  const heightChecks = createHeightAlphaChecks({ service, encoder: textureEncoder });
  // The voxel materials' map files ride on it too: each texture of a voxel set shipped as stored (KTX2 only, never encoded).
  const voxelMaps = createVoxelMapFiles({ service });
  const textureSlots: TextureSlotAssembler = { ...createTextureSlotAssembler({ service, encoder: textureEncoder, now: nowMs, heights: heightChecks, refused: (projectId, code, message) => recordProblem(projectId, 'import', code, message) }), decalPages: decalPages.assemble, voxelMap: voxelMaps.file, voxelMapStats: voxelMaps.stats };
  // A model's "extract textures" import setting: its images become texture assets.
  const extraction = createModelExtraction({ service, imports, now: nowMs });
  const textures = createTextureExtraction({ service, imports, extraction });
  const progress = createFileProgress({ sendToProject: deps.sendToProject, nowMs });
  // The game folder is the truth for assets: moved and changed files, the import cache.
  const assetFiles = createAssetFileCheck({
    service,
    imports,
    updates: createAssetUpdate({ service, imports, extraction, progress, now: nowMs }),
    onApplied: (projectId, r) => deps.onApplied(projectId, r.requestId, r.revision, { kind: 'admin', clientId: 'file-check' }, r.change, (r as { sceneId?: string }).sceneId),
    onChecked: (projectId) => {
      studio.checked(projectId);
      deps.onChecked(projectId);
    },
    onReimported: (projectId, reimported) => {
      for (const line of reimportProblemLines(reimported)) recordProblem(projectId, 'import', 'asset_reimported', line);
    },
  });
  // Engine content packs (the Basic Kit) added to a project as ordinary items, one command at a time.
  const packs = createPackInstaller({ service, engineRoot: config.engineRoot, now: nowMs, textures, scriptModules: deps.behaviorCompiler.pinnedModules.map((m) => m.id), onApplied: (projectId, r, origin) => deps.onApplied(projectId, r.requestId, r.revision, origin, r.change, (r as { sceneId?: string }).sceneId) });
  // The commands that take files in: a folder's, inspected before its importAssets, and assets' files imported again.
  const folderImport = createFolderImport({ service, imports, assetFiles, extraction, progress, now: nowMs });
  const fileCommands = createFileCommands({ service, folderImport, assetFiles });
  // What Thirdlight Studio delivered into the projects, and what of it is out of date (nothing, without one).
  const studio = createStudio({ service, imports, assetFiles, folderImport, dataRoot: config.dataRoot, sendToProject: deps.sendToProject, nowMs, ...(config.studioUrl !== undefined ? { url: config.studioUrl } : {}) });
  const contentRoutes = new ContentRoutes({
    service,
    modelBricks,
    now: nowMs,
    sendJson,
    sendError,
    requireAuth: deps.requireAuth,
    log: logStartup,
    onJobFailed: (projectId, kind, code, message) => recordProblem(projectId, 'import', code, `Import ${kind} failed: ${message}`),
    fbx,
    textureEncoder,
    textureSlots,
    assetFiles,
    thumbnails: createThumbnailCache((projectId) => service.importCacheDir(projectId)),
  });
  return { textureEncoder, assetWorkers, modelBricks, decalPages, heightChecks, textureSlots, textures, assetFiles, packs, fileCommands, studio, contentRoutes };
}
