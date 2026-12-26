/**
 * Public types — the workspace service surface
 * (`openWorkspaceService(config) → WorkspaceService`, types, `runCommand`,
 * `query`, the operator operations, `ERROR_CODES`).
 *
 * Result shapes:
 * - mutations: `MutationResult` (from the commands
 *   package — the sole mutation path);
 * - queries: the last-acknowledged state (the
 *   `workspace` block carries the pause state while an external change is
 *   pending);
 * - operator operations: their result shapes
 *   (`createProject`, `releaseWorkspace`, `takeoverWorkspace`,
 *   `acceptExternalState`, `discardExternalState`).
 */

import type { FolderImportScan, PreparedImportFile, PreparedUpdateFiles } from './folder-import';
import type {
  CommandError,
  HistoryDepths,
  MutationResult,
  MutationSuccess,
  Origin,
} from '@thirdlight/commands';
import type { EntityV3, Leftovers, Manifest, RemovedLeftovers } from '@thirdlight/project-model';
import type { LoadDetail } from './errors';

import type { UnavailableReason } from './errors';
import type {
  BlobPublishRequest,
  BlobPublishResult,
  BlobReadRequest,
  BlobReadResult,
  SourceBlobReadRequest,
  SourceBlobReadResult,
  CapturedV3ReadResult,
  ContentIntegrityResult,
  ConversionSourceResult,
  IntegrityPage,
  InspectProjectFileResult,
  InspectStageOptions,
  InspectStageResult,
  ProjectFileListResult,
  StageDiscardResult,
  StageInspector,
  StageRequest,
  StageResult,
} from './content-store';
import type { AssetFilesResult } from './asset-walk';
import type { BlobFile, LocateBlobResult, OpenBlobResult } from './blob-files';
import type { ImportHeader, ImportKey } from './asset-files';
import type { ImportPlace } from './import-files';
import type { HashedFile } from './file-stamps';
import type {
  PrepareBehaviorSourceRequest,
  PrepareBehaviorSourceResult,
  PrepareLibraryDependentsResult,
  ScriptLibraryDraftCheckResult,
} from './behavior';

// ---- configuration -----------------------------------------------------------

export interface WorkspaceServiceConfig {
  /**
   * The configured data root: projects live at
   * `<root>/projects/<projectId>`. All client-facing addressing is by
   * project ID inside this root — arbitrary absolute paths are never
   * accepted.
   */
  root: string;
  /**
   * The backend's stable per-process identity: `tb-` + 32 hex.
   * Generated (CSPRNG) when absent — one per backend process.
   */
  backendId?: string;
  /**
   * Liveness process marker: a `/proc/<pid>/cmdline`
   * argv[0] containing this string ⇒ the owner process is live.
   * Default: `thirdlight`.
   */
  processMarker?: string;
  /**
   * Root of the liveness proc filesystem. Default
   * `/proc`; tests may point it at a controlled tree.
   */
  procRoot?: string;
  /**
   * UTC-stamp function for recovery snapshot names
   * (`scene-<UTCstamp>-<sha8>.json`). Default: the real UTC clock; tests
   * may pin the fixture stamp.
   */
  stamp?: () => string;
  /**
   * The backend's process identity for ownership records (workspace.md
   * The owner process's PID). Default: `process.pid`.
   */
  pid?: number;
  /**
   * Canonical-seconds UTC now (`YYYY-MM-DDTHH:MM:SSZ`) for ownership
   * `openedAt` and manifest `createdAt`. Default: the real clock.
   */
  utcNow?: () => string;
  /**
   * The write-operation seam (for fault classification).
   * Defaults to the real filesystem; tests inject controlled faults
   * (EACCES/EIO at specific steps) while the rest of the sequence still
   * runs on the real filesystem.
   */
  ops?: import('./write').WriteOps;
  /** Device free space that must remain after a blob write (default
   * 67 108 864 = 64 MiB). */
  deviceSpaceReserveBytes?: number;
  /**
   * Watch each open project's folders so file checks look only at changed
   * files (default on where the platform can watch; `false`: every
   * check walks every asset's file). `maxEventsPerTurn` overrides the event
   * count that counts as a possible overflow of the kernel's queue.
   */
  fileWatch?: false | { maxEventsPerTurn?: number };
  /** Device free-space probe for the disk a path is on (default `statfs`; the data root's when no path is given). */
  freeSpaceBytes?: (path?: string) => number;
  /** Millisecond clock for the stage TTL and abandoned-stage retention
   * (default `Date.now`; tests pin it for deterministic TTL cases). */
  now?: () => number;
  /**
   * The injected GLB inspector (`backend`
   * constructs the `asset-pipeline` inspector and injects it). The workspace
   * holds only its type and supplies the job port.
   */
  assetInspector?: StageInspector;
  /** The bounded inspection budget (default 30 000 ms). */
  inspectTimeoutMs?: number;
  /**
   * The injected behavior-source compiler (`backend` constructs the `behavior-build` compiler and injects it). The
   * workspace holds only its type.
   */
  behaviorCompiler?: import('@thirdlight/behavior-build').BehaviorCompiler;
  /**
   * The injected mesh simplifier (`backend` loads `asset-pipeline`'s and fills it in before it serves): the
   * levels of detail of the meshes made along splines. Empty (or absent): made with their finest level only.
   */
  meshSimplifier?: { current: import('@thirdlight/asset-pipeline').MeshSimplifier | null };
}

// ---- pending external change -------------------------------

export interface PendingChangeInfo {
  /**
   * The recovery snapshot's durable state — "ok" (durable),
   * "snapshot_failed" (the bytes were read and validated but no snapshot
   * is durable), "unreadable" (step 1 failed with a non-ENOENT error: the
   * bytes were never read).
   */
  snapshotState: 'ok' | 'snapshot_failed' | 'unreadable';
  /** SHA-256 (lowercase hex) of the foreign on-disk bytes; null while unreadable. */
  externalHash: string | null;
  /** Whether the foreign bytes pass the full load validation pipeline; null while unreadable. */
  externalValid: boolean | null;
  /** The true total number of validation errors; null while unreadable. */
  externalErrorCount: number | null;
  /** The error objects (≤ 10 reported; none while unreadable). */
  externalErrors: readonly LoadDetail[];
}

// ---- queries ------------------------------------------------

export type WorkspaceQueryInfo =
  | { writePaused: false }
  | {
      writePaused: true;
      pauseReason: 'external_change';
      pendingChange: PendingChangeInfo;
    };

export interface QueryProjectResult {
  ok: true;
  projectId: string;
  revision: number;
  /** The full normalized manifest (bounded by construction). */
  manifest: Manifest;
  scene: { sceneId: string; schemaVersion: number; entityCount: number; cameraId?: string };
  history: HistoryDepths;
  workspace: WorkspaceQueryInfo;
  /** The project tag registry (ascending bit; empty when none). */
  tags?: { bit: number; name: string }[];
}

export interface QueryEntityResult {
  ok: true;
  projectId: string;
  revision: number;
  /** The full entity value. */
  entity: EntityV3;
  /** Ancestor IDs root-first, excluding the entity itself. */
  parentChain: readonly string[];
  /** Direct children in document order. */
  childIds: readonly string[];
  /** The entity's tags by name, own and effective (own + folders above). */
  tagNames: { own: string[]; effective: string[] };
  /** Present only when `includeSubtree` is true. */
  subtree?: { count: number; entities: readonly EntityV3[] };
}

export interface QueryEntitiesResult {
  ok: true;
  projectId: string;
  revision: number;
  total: number;
  offset: number;
  limit: number;
  /** The page in document order (full entity values). */
  entities: readonly EntityV3[];
}

/** `queryGameConfig`: the project's tag registry and descriptors. */
export interface QueryGameConfigResult {
  ok: true;
  projectId: string;
  revision: number;
}

export interface QueryFailure {
  ok: false;
  /** Echoed when present (first 32 chars), same convention as mutations. */
  op?: string;
  /** Echoed when a string. */
  projectId?: string;
  error: CommandError;
}

export type QueryResult =
  | QueryProjectResult
  | QueryEntityResult
  | QueryEntitiesResult
  | QueryGameConfigResult
  | QueryFailure;

// ---- operator operations ------------------------------------

/** A template to create a project from (see `createProjectFrom`), in the current storage and schema versions. */
export interface ProjectSource {
  /** The project's own files by path in the project folder: `project.json`, `content.json`, `scenes/<sceneId>.json`. */
  project: ReadonlyMap<string, Uint8Array>;
  /** The game-folder files they name (assets, their sidecars, resource files), by path in the game folder. */
  game: ReadonlyMap<string, Uint8Array>;
}

/** `createProject(projectId, name)`. */
export type CreateProjectResult =
  | { ok: true; created: true; revision: 0 }
  | { ok: true; created: false; revision: number }
  | { ok: false; error: CommandError };

/** `releaseWorkspace(projectId)`. */
export type ReleaseResult =
  | { ok: true; revision: number; retryCleared: true }
  | { ok: false; error: CommandError };

/** `takeoverWorkspace(projectId)` (explicit, never automatic). */
export type TakeoverResult =
  | { ok: true; lockEpoch: number; backendId: string; pid: number }
  | { ok: false; error: CommandError };

/** `acceptExternalState(projectId)`. */
export type AcceptResult =
  | { ok: true; revision: number; historyReset: true; retryCleared: true }
  | { ok: false; error: CommandError };

/** `discardExternalState(projectId)`. */
export type DiscardResult =
  | { ok: true; revision: number; historyReset: true }
  | { ok: false; error: CommandError };

// ---- durable retry records ---------------

export interface RetryRecord {
  requestId: string;
  /** SHA-256 (lowercase hex) of the canonical request bytes. */
  digest: string;
  /** The revision this command produced (per-record history metadata). */
  appliedRevision: number;
  /** The full success payload as originally acked, `duplicated: false`. */
  result: MutationSuccess;
}

// ---- startup scan -------------------------------------------

export interface ScanEntry {
  projectId: string;
  /**
   * - `project`: a loadable (or load-failed) project;
   * - `orphan`: no loadable manifest (reported, retained).
   */
  kind: 'project' | 'orphan';
  /** Projects only: whether the load pipeline succeeded. */
  loadable?: boolean;
  /** The load-failure code (a workspace code) when not loadable. */
  code?: UnavailableReason | 'manifest_invalid' | 'migration_resume_required' | 'folder_unavailable';
  /** Registered projects: the folder holding the `thirdlight.json` marker. */
  folder?: string;
  /**
   * Interrupted creation (valid manifest, no envelope): `completed` = the
   * deterministic creation completion wrote the initial envelope; `kept` = the
   * completion could not be written (the state is retained for the operator).
   */
  completion?: 'completed' | 'kept';
  /** A migration marker (`.thirdlight/migration.json`) with no project files:
   * the interrupted destination of a migration copy made by an earlier
   * version. Reported, never
   * auto-completed; delete the directory. */
  migration?: 'resume_required';
  /** A stale (dead-pid) ownership record was reported (no action taken). */
  staleOwnership?: boolean;
  /** Leftover temps of the project files (NOT cleaned by the scan). */
  leftoverTemps?: number;
  /** Bounded human note (safe for logs). */
  note?: string;
  /** A project that does not load: the first problem alone, which names the file (`note` says it among what the scan did). */
  problem?: string;
  /** What that problem says this version does not know (a name in quotes, or a format): most likely a newer version saved the project. */
  unknown?: string;
  /** Projects with a valid manifest: the display name and creation time. */
  name?: string;
  createdAt?: string;
}

export interface ScanReport {
  /** At most 100 entries (the bounded log), then a count. */
  entries: readonly ScanEntry[];
  /** The total number of project entries found. */
  total: number;
  truncated: boolean;
}

// ---- the service ----------------------------------------------------------------

export interface WorkspaceService {
  /** The backend process identity. */
  readonly backendId: string;

  /**
   * The full command pipeline for one mutation request — the sole
   * command executor: project resolution,
   * deduplication, pause check, `applyMutation` (steps 4–6), durability
   * write, publish, acknowledge. Synchronous by construction: the
   * per-project mutation lock is the entire synchronous pipeline (one
   * mutation at a time, FIFO arrival order).
   */
  runCommand(request: unknown): MutationResult;
  /**
   * The answer a request has without running it (a retry's recorded result, a
   * paused project, a stale revision, bad arguments), or null: it is to be
   * run. Asked before the host starts minutes of work for a request.
   */
  answerNow(request: unknown): MutationResult | null;
  /**
   * `runCommand` for a request `answerNow` let through before the host worked
   * for it: it runs at the revision the project has now, so an edit made
   * meanwhile does not refuse it. The request is recorded as sent.
   */
  runPreparedCommand(request: unknown): MutationResult;
  /**
   * The arguments of a `pasteEntities` naming objects (`entityIds`) as those
   * of the paste of their values, the scene named: for a host that changes
   * what is pasted. Any other arguments are given back as they are.
   */
  pasteByValues(projectId: string, args: Record<string, unknown>): { ok: true; args: Record<string, unknown> } | { ok: false; error: CommandError };

  /** Make the last `count` history entries one undo/redo step (see service.ts). */
  groupHistory(projectId: string, count: number): boolean;
  /** Start the project's undo history afresh (a project just made from a template); false when it is not open. */
  forgetHistory(projectId: string): boolean;

  /**
   * Make the commands `requestIds` (in the order they ran) one undo/redo step,
   * when they are the last entries applied and all `origin`'s (see service.ts).
   */
  groupRequests(projectId: string, requestIds: readonly string[], origin: Origin): 'grouped' | 'not_last' | 'not_own';

  /** The history groups of the entries undo and redo would take next. */
  historyGroups(projectId: string): { undo: number | null; redo: number | null };

  /** The open project's history entries' request ids, in order, its cursor and revision (null: not open). */
  undoHistory(projectId: string): { revision: number; requestIds: readonly string[]; cursor: number } | null;
  /** Drops the project history's redo tail (an edit of another kind came after the undos). */
  dropRedoTail(projectId: string): void;

  /**
   * Bounded queries — no mutation lock; served from
   * the last acknowledged in-memory state (never a partial state; while
   * paused, the last known good projection with the `workspace` block).
   */
  query(request: unknown): QueryResult;

  /** Operator operation: create a project. */
  createProject(projectId: string, name: string): CreateProjectResult;
  /** Operator operation: release for maintenance. */
  releaseWorkspace(projectId: string): ReleaseResult;
  /** Operator operation: explicit stale-owner takeover. */
  takeoverWorkspace(projectId: string): TakeoverResult;
  /** Operator operation: accept the external bytes. */
  acceptExternalState(projectId: string): AcceptResult;
  /** Operator operation: discard the external bytes. */
  discardExternalState(projectId: string): DiscardResult;

  // ---- content storage ---------------------

  /** `stageContent` — non-authoritative staged input. */
  stageContent(projectId: string, request: StageRequest): StageResult;
  /** `discardStage` — non-authoritative cleanup. */
  discardStage(projectId: string, stageId: string): StageDiscardResult;
  /**
   * `markStagePublished` — a publication made from the stage is committed:
   * the stage stays for a retry of that publication but gives way to new
   * uploads instead of holding an open-stage slot; `sourceDigest` lets a
   * retry of that publication find its bytes after the stage gave way.
   * Non-authoritative.
   */
  markStagePublished(projectId: string, stageId: string, sourceDigest?: string): StageDiscardResult;
  /**
   * `inspectStage` — the injected bounded GLB inspector over the staged bytes:
   * non-authoritative proposal only, never an
   * authoring mutation; a rejected profile is `import_rejected`.
   */
  inspectStage(projectId: string, stageId: string, options?: InspectStageOptions): InspectStageResult;
  /** `publishBlob` — immutable blob publication (no lock). */
  publishBlob(projectId: string, request: BlobPublishRequest): BlobPublishResult;
  /**
   * `readBlob` — the only public verified byte read. A
   * version with a `sourcePath` is read from the game folder and verified
   * against its digest (`asset_source_missing` / `asset_source_changed`).
   */
  readBlob(projectId: string, request: BlobReadRequest): BlobReadResult;
  /** One folder of a folder project's game folder: subfolders and `.glb`/`.wav` files. */
  listProjectFiles(projectId: string, dir: string): ProjectFileListResult;
  /**
   * Inspect a file in the game folder in place ("import from project folder").
   * Nothing is copied; `publishAsset` with the returned `sourcePath` records it.
   */
  inspectProjectFile(projectId: string, sourcePath: string, options?: InspectStageOptions): InspectProjectFileResult;
  /**
   * The input of an FBX conversion: a contained game-folder file's real path
   * and current digest. Backend-internal (a host path); never sent to clients.
   */
  conversionSource(projectId: string, sourcePath: string): ConversionSourceResult;
  /** The bytes of an open stage (an uploaded file the backend converts before inspecting). */
  readStage(projectId: string, stageId: string): { ok: true; bytes: Uint8Array } | { ok: false; error: CommandError };
  /**
   * `readSourceBlob` — a digest-addressed verified read of one immutable
   * `sources/sha256/<digest>` blob (behavior source containers are not
   * catalog assets, so `readBlob` cannot address them).
   */
  readSourceBlob(projectId: string, request: SourceBlobReadRequest): SourceBlobReadResult;
  /**
   * Where these asset versions' verified bytes are on disk, checked by each
   * file's stamp (a file unchanged since it was hashed is not read again).
   * One result per request, in order; the same errors as `readBlob`.
   */
  locateBlobs(projectId: string, requests: readonly BlobReadRequest[]): { ok: true; results: LocateBlobResult[] } | { ok: false; error: CommandError };
  /**
   * A streamed texture's parts (its KTX2 cut by mip level into the import
   * cache the first time; `parts: null`: nothing to stream, it ships whole).
   */
  locateMipParts(projectId: string, whole: BlobFile): { ok: true; parts: import('./mip-parts').MipPartFile[] | null } | { ok: false; error: CommandError };
  /** Where a stored blob is (instance buffers), checked by its stamp. */
  locateSourceBlob(projectId: string, digest: string): { ok: true; file: BlobFile } | { ok: false; error: CommandError };
  /**
   * Open a located file to send it: refused (`changed: true`) when it no
   * longer has its digest; the chunks are verified while they are read.
   */
  openBlobFile(projectId: string, file: BlobFile): OpenBlobResult;
  /**
   * `contentIntegrity` — the integrity report: every entry, or a page of
   * them (`problems`: only the entries that are not `ok`).
   */
  contentIntegrity(projectId: string, page?: IntegrityPage): ContentIntegrityResult;
  /** How many files the project's file stamps know, and how many were hashed since the project opened. */
  fileStampStats(projectId: string): { files: number; hashes: number; watch: import('./watched-assets').WatchedAssetsStats | null } | null;
  /**
   * Every asset's file in the game folder against the catalog (moved,
   * changed, missing, what the import cache holds), writing the `.tlasset`
   * sidecars that are missing or stale. The backend's file check acts on it.
   */
  assetFiles(projectId: string): AssetFilesResult;
  /** `assetFiles`, giving the event loop back between slices of the walk (the file check's). */
  assetFilesYielding(projectId: string, options?: { changedOnly?: boolean; assetIds?: readonly string[]; read?: (reals: readonly string[]) => Promise<void> }): Promise<AssetFilesResult>;
  /** The assets whose file is not in the game folder, with what uses each (sorted by path; one stat per file). */
  missingAssetFiles(projectId: string): { ok: true; files: import('@thirdlight/project-model').MissingAssetFile[] } | { ok: false; error: CommandError };
  /** Where these assets' files are now, found by their sidecars (a move made outside the editor). */
  findMovedAssets(projectId: string, assetIds: readonly string[]): { ok: true; found: Record<string, string> } | { ok: false; error: CommandError };
  /**
   * Hold uploaded bytes by digest until the `publishAsset` that files them
   * into the game folder (`assets/<name>.<ext>` unless the command names a path).
   */
  holdAssetBytes(projectId: string, bytes: Uint8Array): { ok: true; digest: string; byteLength: number } | { ok: false; error: CommandError };
  /** Put what an importer made from a file (a converted GLB, a KTX2 encode) into the import cache. */
  writeImportedArtifact(projectId: string, key: ImportKey, bytes: Uint8Array): { ok: true; digest: string } | { ok: false; error: CommandError };
  /** The one artifact the import cache keeps under a key (one derived from several files), found by the key alone; null: none. */
  locateImportedArtifact(projectId: string, key: ImportKey): BlobFile | null;
  /** The cached inspection of a file's bytes, or null. */
  readImportHeader(projectId: string, sourceDigest: string, kind: string, toolchain: string): ImportHeader | null;
  writeImportHeader(projectId: string, header: ImportHeader, toolchain: string): void;
  /** Where the project's files are, for the import work a thread does without the session (null: it cannot be opened). */
  importPlace(projectId: string): ImportPlace | null;
  /** Keep what threads read or wrote: the command that follows, and the file checks after it, do not read these files again. */
  rememberHashedFiles(projectId: string, files: readonly HashedFile[]): void;
  /** What a game-folder file holds now (null: no file there, or one that cannot be read). */
  gameFileDigest(projectId: string, path: string): string | null;
  /** The real paths of these game-folder files whose bytes are not known from an earlier read (a thread reads them first). */
  unreadGameFiles(projectId: string, paths: readonly string[]): string[];
  /** What each of these game-folder files holds now, and its size (null: no file there). */
  gameFileFacts(projectId: string, paths: readonly string[]): ({ digest: string; byteLength: number } | null)[];
  /** Put held bytes in the places of game-folder files, all of them or none (`placed-files.ts`). */
  placeGameFiles(projectId: string, files: readonly import('./placed-files').PlacedFile[]): { ok: true } | { ok: false; error: CommandError };
  /** The project's import cache folder (null when the project cannot be opened). */
  importCacheDir(projectId: string): string | null;
  /** The project's folder (its voxel worlds' region files live there; null when the project cannot be opened). */
  projectDir(projectId: string): string | null;
  /** The project's game folder (where asset paths point and uploads write; a data-root project's own folder; null when it cannot be opened). */
  gameDir(projectId: string): string | null;
  /** Every file of a folder of the game folder, recursively: what a folder import would bring in, skip or report. */
  scanAssetFolder(projectId: string, folder: string): { ok: true; scan: FolderImportScan } | { ok: false; error: CommandError };
  /** Keep a folder's inspected files for the next `importAssets` of that folder (the command reads only these). */
  prepareAssetImport(projectId: string, folder: string, files: readonly PreparedImportFile[]): { ok: true } | { ok: false; error: CommandError };
  /** Keep assets' prepared changed and moved files for the next `updateAssets` (the command reads only these). */
  prepareAssetUpdate(projectId: string, files: PreparedUpdateFiles): { ok: true } | { ok: false; error: CommandError };
  /** Write one uploaded file into a folder of the game folder (never over another file). */
  writeUploadedFile(projectId: string, path: string, bytes: Uint8Array): { ok: true; written: boolean } | { ok: false; error: CommandError };
  /**
   * The args and revision the `publishAsset` (or `importAssets`) with this request id runs with
   * (the request stays as sent, so a retry is the same request); null
   * forgets them.
   */
  preparePublish(projectId: string, requestId: string, prepared: { args: Record<string, unknown>; expectedRevision: number } | null): void;
  /** Bytes held for a coming `publishAsset` (an upload), verified by their digest; null when not held. */
  readHeldBytes(projectId: string, digest: string): Uint8Array | null;
  /** Take back a file this backend wrote for an import that did not happen (only while it still has `digest`). */
  removeWrittenFile(projectId: string, path: string, digest: string): void;
  /** Take back a file's replacement (`replaceGameFolderFile`) for an import that did not happen: what it `had` in its place again, only while it still holds what was `written`. */
  putBackReplacedFile(projectId: string, path: string, written: string, had: string): void;
  /** The texture assets a model's import made of its pictures, as a delete of the model takes them along (`import-made.ts`). */
  picturesMadeFor(projectId: string, assetId: string): string[];
  /** Whether files may be written into this folder of the game folder. */
  checkAssetFolder(projectId: string, folder: string): { ok: true } | { ok: false; error: CommandError };
  /**
   * The game folder's resource and scene files against the open project:
   * moves followed, what cannot be taken in paused on, the rest prepared for
   * the next `importResources` command (`prepared`).
   */
  checkResourceFiles(projectId: string): { ok: true; report: import('./resource-check').ResourceCheckReport; prepared: boolean } | { ok: false; error: CommandError };
  /** What the project keeps on disk that nothing uses any more, counted (nothing is changed; leftovers.ts). */
  leftovers(projectId: string): Promise<{ ok: true; leftovers: Leftovers } | { ok: false; error: CommandError }>;
  /**
   * Delete the stored and the converted copies nothing uses any more, not even
   * undo. Somebody agreed to that by asking for it: from now on the project
   * does it by itself at every open.
   */
  removeLeftovers(projectId: string): Promise<{ ok: true; removed: RemovedLeftovers } | { ok: false; error: CommandError }>;
  /** The same by itself, for the first file check after an open (null: nobody agreed to it, or it ran since the open). */
  removeLeftoversAtOpen(projectId: string): Promise<{ ok: true; removed: RemovedLeftovers } | { ok: false; error: CommandError } | null>;
  /** What the open's format upgrade did (each line once: the caller reports it). */
  takeUpgradeNotes(projectId: string): string[];
  /** What the open put back of lost sidecars, or could not (each once, with its Problems code). */
  takeOpenProblems(projectId: string): { code: string; message: string }[];
  /** Write files into a new `assets/<stem>/` folder of the game folder (an asset tool's zip export); returns the folder. */
  writeAssetFolder(projectId: string, stem: string, files: readonly { path: string; bytes: Uint8Array }[]): { ok: true; folder: string } | { ok: false; error: CommandError };
  /** `readCapturedV3` — the single acknowledged project read (the merged
   *  start scene, every scene and the content block) for the shared closure
   *  builder.
   */
  readCapturedV3(projectId: string): CapturedV3ReadResult;
  /**
   * `prepareBehaviorSource` — the behavior-source preparation layer: resolve the stage / accept
   * bytes, apply the trust gate, run the INJECTED compiler, publish the
   * immutable container blob and store the digest-bound prepared record as a
   * derived cache. No lock, repeatable, changes no authoritative state.
   */
  prepareBehaviorSource(projectId: string, request: PrepareBehaviorSourceRequest): Promise<PrepareBehaviorSourceResult>;
  /**
   * Compile every published behavior that imports a script
   * library against the library set a `setScriptLibrary` patch will commit
   * and file the prepared facts the command reads (no authoritative change).
   */
  prepareScriptLibraryDependents(projectId: string, patch: import('@thirdlight/project-model').ScriptLibraryPatch): Promise<PrepareLibraryDependentsResult>;
  /** Compile one script library draft on its own (nothing is written). */
  checkScriptLibraryDraft(projectId: string, draft: { libraryId: string; files: { path: string; text: string }[] }): Promise<ScriptLibraryDraftCheckResult>;
  /** The compiler inputs of the project's script libraries as stored now. */
  scriptLibraryInputs(projectId: string): import('@thirdlight/behavior-build').ScriptLibraryInput[];
  /**
   * Add one `setScriptLibrary`-shaped patch to a staged edit set
   * (a new stage without stageId). Nothing authoritative changes until
   * `commitScriptLibraryStage` commits the stage as one change.
   */
  stageScriptLibraryPatch(projectId: string, request: { stageId?: string; patch: import('./behavior').StagedLibraryPatch }): import('./behavior').LibraryStageResult;
  /** Drop a staged edit set. */
  discardScriptLibraryStage(projectId: string, stageId: string): { ok: true } | { ok: false; error: CommandError };
  /** Compile a stage's dependents once against the committed set (before `commitScriptLibraryStage`). */
  prepareScriptLibraryStage(projectId: string, stageId: string): Promise<import('./behavior').PrepareLibraryStageResult>;
  /**
   * The startup scan — re-runs it. The initial scan ran
   * at `openWorkspaceService` (the report is also in `lastScan`).
   */
  scan(): ScanReport;
  /**
   * Discard all in-memory state without writing (process-exit semantics):
   * the durable state is untouched; the ownership record persists and is
   * reclaimed automatically once this process is dead.
   */
  dispose(): void;
  /** Graceful shutdown: release every held project, then discard in-memory state. */
  close(): void;
  /**
   * Resolves once every answered command's files are flushed to the disk. A
   * command of several files is durable when answered (its journal is), and
   * its files are flushed in the background; tests and benches wait here.
   */
  flushed(): Promise<void>;
  /** Create a new project from a template: scene + content + referenced blob bytes. */
  createProjectFrom(projectId: string, name: string, source: ProjectSource): CreateProjectResult;
  /** Register an existing project folder (holding `thirdlight.json`); idempotent for the same folder. */
  registerProject(folder: unknown): { ok: true; projectId: string; name: string; created: boolean } | { ok: false; error: CommandError };
  /** Create a project in a folder (marker + `thirdlight/` subfolder) and register it. */
  createProjectInFolder(
    folder: unknown,
    projectId: string,
    name: string,
    opts?: { engine?: import('./registry').EnginePin; source?: ProjectSource },
  ): CreateProjectResult;
  /** Forget a registered project; never deletes files. */
  unregisterProject(projectId: string): { ok: true; folder: string } | { ok: false; error: CommandError };
  /** The registered project a server path belongs to (walks up to `thirdlight.json`). */
  resolveFolder(path: unknown):
    | { ok: true; projectId: string; folder: string }
    | { ok: false; reason: 'invalid' | 'no_marker' | 'not_registered'; message: string; markerProjectId?: string; folder?: string };
  /** The registered (out-of-tree) projects. */
  registeredProjects(): Array<{ projectId: string; folder: string; projectDir: string; unavailable?: string }>;
  /** Detect an external edit of an open project's envelope now (pauses writes). */
  checkExternal(projectId: string): { ok: true; pending: boolean } | { ok: false };

  /** The most recent scan report (initial or explicit `scan()`). */
  readonly lastScan: ScanReport;
}