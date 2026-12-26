/**
 * The game page: one composition of a build's runtime content into a running
 * game, shared by the editor's Play page and an exported game's page.
 *
 * The caller reads the manifest and opens the catalog (`openRuntimeContent`),
 * and gives the scene the game starts with (Play: the snapshot the editor
 * sends; an export: `scene.json`, checked against the manifest). From there
 * both pages do the same thing:
 *
 *   1. the runtime snapshot: the authored scene with what the manifest and the
 *      catalog's facts carry (prefabs, rigs, block types, the material
 *      catalog, UI documents, dialogue, modes, timelines, bounds, durations…);
 *   2. the scene catalog (start scenes read once; the others on demand, read
 *      ahead and prepared before the simulation gets them);
 *   3. the verified asset reader: every declared file read once and checked
 *      against its catalog row; the start scenes' assets before the game
 *      composes (at most 8 at a time), the rest when asked for;
 *   4. the simulation in a worker unless the page, the project or the browser
 *      says otherwise, else in the page with its physics port;
 *   5. `createGameHost` with the scene adapter (models, materials, effects,
 *      lighting, the environment), input, audio and the project UI;
 *   6. the models settle: awaited (Play reports ready only after it, and a
 *      hard failure fails the start) or watched in the background (an export
 *      plays on without the failed model).
 *
 * What differs between Play and an export is injected: where files are read
 * from, the script, worker, physics and decoder URLs, the module specs, the
 * input exercise relay, the start options, the save namespace and whether
 * the debug console is on. Nothing here talks to a backend.
 *
 * Browser-only (DOM, WebGL/WebGPU, Web Audio, Web Crypto).
 */
import { pageFlagOn, sha256HexAsync, type SystemFamilies } from '@thirdlight/shared';
import { audioSpatialOf, dependencyTables, isStampedModelRow, isStoredVertexColors, depthBufferOf, instanceChunkSizeOf, lodTuningOf, type ModelLodSettings, materialTextureRefs, PHYSICS_3D_MODULE_ID, scanDependencies, spriteTimings, textureBudgetBoundOf, textureBudgetBytesOf, voxelPieceSeedOf, type MaterialDef, type PadStyle, type PlayersConfig, type ModelColliderTable, type SaveSchema, type SpriteSheet, type GraphDocument, type QualityLevelConfig, type VoxelMaterialMapRow, type VoxelTextureMap, voxelMaterialMapIndex, voxelMaterialMapKey } from '@thirdlight/project-model';
import { assetVersionKey, createResourceManager, fixedStepHzOf, voxelCoverTable, type VoxelCoverTable, ownRenderSettingsOf, EMBEDDED_TEXTURES_LISTED, embeddedTextureBytes, qualityLevelOf, qualityLevelsOf, renderSettingsOf, seeThroughSettingsOfProject, type ResourceManager, type ResourceObservation, type NetLinkConditions } from '@thirdlight/runtime';
import { attachBrowserInput, DEFAULT_INPUT_CONFIG, DEFAULT_INPUT_CONFIG_3D, focusGameSurface, type InputConfigLike } from '@thirdlight/input';
import { BATCHING_URL_PARAM, DECALS_URL_PARAM, seeThroughCutFromUrl, seeThroughFromUrl, occlusionFromUrl, occlusionPyramidFromUrl, lateCopiesFromUrl, rowMergeFromUrl, poseSkipFromUrl, PAINT_URL_PARAM, createBrowserMeshWorker, createModelFileReader, type ModelFileReader, SCATTER_URL_PARAM, SPLINES_URL_PARAM, SPRINGS_URL_PARAM, createSceneAdapter, createTextureStreamer, decodeTexture, effectsOptionFrom, environmentHasLook, MERGING_URL_PARAM, pageSearch, qualityFromUrl, resolveRendererPreference, setKtx2DecoderBase, renderSettingsFromUrl, SHADOW_CACHE_URL_PARAM, staticShiftFromUrl, SKIN_BATCHING_URL_PARAM, SHARE_ROWS_URL_PARAM, SET_SHADOWS_URL_PARAM, slowFramesFromUrl, upscaleFilterFromUrl, wholeFileSource, type StreamSource, MAP_FILE_UNLISTED, type VoxelMapFile } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { coverTintOffFromUrl, CoverTintsHeld, type CoverTint, type CoverTintHost, drawnLevelsOf, farSolidAt, fineBricksFromUrl, propCellsFromUrl, textureUnitGuardOf, VOXEL_LIGHT_STORES, VoxelFocusRooms, VoxelKitMeshes, voxelKitImageRefs, voxelKitMeshRefs, VoxelWorldDraws, walkBenchRays, type GlbLoaderPort, type WalkBenchKind, type WalkGpuRay, type VoxelKitTextures, type VoxelGridRenderer, type VoxelKitMaterialLike, type VoxelKitRecordLike, type VoxelLightStore, type VoxelLookRecord } from '@thirdlight/three-adapter';

import { voxelWorkersArriving, type ShippedVoxelWorld } from './voxel-shipped';
import { pagePlants, type PagePlantsRead, type PlantTilesRead } from './voxel-plants-page';
import type { FollowedVoxelPorts, PlayVoxelChange, VoxelStreamsReport } from './voxel-play';
import { voxelMeter } from './voxel-meter';
import { withNearLight } from './frame-stats';
import { startAudioUnlock, type AudioUnlockTarget, type AutoplayPolicy } from './audio-unlock';
import type { EffectDefLike, EnvironmentLike, FrameDrawnInfo, RendererInfo, TextureStreamer, LightingBakeLike, MaterialDefLike, MaterialFunctionLike, SceneAdapter, SceneAdapterModels, SceneAdapterOptions, WindLike } from '@thirdlight/three-adapter';
import {
  modesForRuntime,
  audioDurationsFromAssetRows,
  uiDocumentsForRuntime,
  withDialogueUiDocument,
  materialCatalogOf,
  effectParametersOf,
  modelBoundsFromAssetRows,
  physics3DConfigOf,
  resolveSnapshotHierarchy,
  type GameMode,
  type ModelBounds,
  type GameplaySettings,
  type PhysicsPort3D,
  type RuntimeDialogueData,
  type RuntimeEventCue,
  type RuntimeSnapshot,
  type SimulationModuleSpec,
  type TimelineAsset,
  type UiDocument,
  type UiTheme,
  type PhysicsInitConfig3D,
  type FramePacingStats,
  type VoxelMaterialSources,
  type VoxelWorldPorts,
  frameRateCapFromUrl,
} from '@thirdlight/runtime';
import {
  AssetReadError,
  browserContextFactory,
  browserMediaElementFactory,
  browserProjectSaveBackend,
  browserDeviceStorage,
  unavailableProjectSaveBackend,
  browserSaveStorage,
  browserWorkerAvailable,
  bufferResolver,
  createBrowserSimWorker,
  createGameAudioOwner,
  createGameHost,
  type AudioReport,
  createLocalSimAccess,
  gridPlacementsFromUrl,
  gridStampFromUrl,
  presentVoxelWorlds,
  voxelDetailHeldFromUrl,
  createScenePreloader,
  createVerifiedAssetReader,
  linkBehaviorModules,
  loadPhysics3D,
  pageScenePreparation,
  prepareSceneCatalog,
  readProjectSettings,
  RelayActionSource,
  resolveThreadingMode,
  resolveTransport,
  startRemoteSimulation,
  startSceneAssets,
  threadingLogLine,
  type GameHost,
  type SceneLookLike,
  type GameHostConfig,
  type GameStartOptions,
  type HostDomNode,
  type ManifestBehaviorRow,
  type ManifestBufferRow,
  type ManifestContentFileRowLike,
  type ManifestSceneRow,
  type RelayEffect,
  RelayUiEdges,
  type RemoteSimulation,
  type SimPipelineStats,
  type RuntimeCatalog,
  type RuntimeContent,
  partRigsOf,
  type ShellConfigLike,
  type SimAccess,
  type SimWorkerHandle,
  type StartTimings,
  type VerifiedAssetReader,
} from './index';
import type { HostDom } from './dom';
import { pageAudio } from './page-audio';
import { mipPartsOf, modelBricksOf, type StartAssetSources } from './asset-reader';
import { composeOverlay } from './overlay-capture';
import { createRunNotice, type RunNotice } from './run-notice';
import { statsOverlayModeOf } from './stats-overlay';
import { pageProfile } from './page-profile';
import { PageSplineBlobs } from './spline-blobs';
import { NetHost, type NetHostConfig } from './net-host';
import { linkTransport } from './net-link';
import { socketTransport } from './net-socket';

/** The runtime-content manifest as a game page reads it (the catalog's blocks already folded in by `openRuntimeContent`). */
// An exported game's start checks WebGPU before it loads anything (the bundle reaches three-adapter only through here).
export { exportWebGpuCheck } from '@thirdlight/three-adapter';
export { showStartFailed } from './run-notice';

export interface GamePageManifest {
  manifestVersion: number;
  type: string;
  projectId: string;
  revision: number;
  snapshotId: string;
  capturedAt: string;
  sceneDigest: string;
  contentDigest: string;
  settingsDigest: string;
  mediaDigest: string;
  settings: GameplaySettings;
  tags?: { bit: number; name: string }[];
  /** Project materials and the environment (bound by the buildId). */
  materials?: MaterialDefLike[];
  /** The material functions graph materials call. */
  materialFunctions?: MaterialFunctionLike[];
  /** The visual effects (particle system graphs). */
  effects?: EffectDefLike[];
  /** The project UI documents and themes (the game host draws them). */
  uiDocuments?: UiDocument[];
  uiThemes?: UiTheme[];
  /** The dialogue runner's data (conversations, speakers, settings). */
  dialogue?: RuntimeDialogueData;
  /** The game modes (the runtime switches them; the first is the start mode). */
  modes?: GameMode[];
  /** The players the game is for (absent: one, on every device). */
  players?: PlayersConfig;
  environment?: EnvironmentLike & { wind?: WindLike };
  /** The scenes' bakes. */
  lighting?: Record<string, LightingBakeLike>;
  /** The animator controllers. */
  animators?: unknown[];
  /** The sprite sheets the game's sprites show. */
  spriteSheets?: SpriteSheet[];
  /** Model rigs (sockets are resolved on them). */
  rigs?: Record<string, unknown>;
  /** The models' `_COL` parts (colliders `{type: 'model'}` are made of them). */
  modelColliders?: ModelColliderTable;
  /** The prefab definitions scripts spawn. */
  prefabs?: unknown[];
  /** The block types and cell fields block layers use. */
  blockTypes?: unknown[];
  cellFields?: unknown[];
  /** The input actions. */
  input?: InputConfigLike;
  /** The named collision layers. */
  collisionLayers?: readonly string[];
  saveSchema?: SaveSchema;
  /** The timelines. */
  timelines?: TimelineAsset[];
  /** The event → cue table. */
  eventCues?: RuntimeEventCue[];
  /** The game shell (menus and HUD documents, the scene list). */
  shell?: ShellConfigLike;
  /** Every scene of a v4 project and the instance-set buffers. */
  scenes?: ManifestSceneRow[];
  buffers?: ManifestBufferRow[];
  /** The content files the document lists (materials, UI documents, dialogue and buffers above come from them). */
  contentFiles?: ManifestContentFileRowLike[];
  /** The asset rows the start needs (a v5 catalog; a v4 build lists them all). */
  assets: Array<{ assetId: string; version: number; path: string; kind: string; sourceDigest: string; sourceByteLength: number }>;
  /** The resolved media identity: cue slots and one `modelAnimation` row per entity. */
  media: { cues: Record<string, unknown>; animation: Array<{ entityId: string; assetId: string; version: number; profileDigest: string; roles: Record<string, unknown> }> };
  buildId: string;
}

/** A failed start: the load phase it failed in and the accepted code. */
export class GamePageError extends Error {
  readonly code: string;
  readonly phase: string;
  constructor(code: string, phase: string, message: string) {
    super(message);
    this.code = code;
    this.phase = phase;
  }
}

export interface GamePageOptions {
  /** The opened runtime content (its buildId already verified). */
  readonly content: RuntimeContent<GamePageManifest>;
  /** The authored start: the scene with the capture's snapshotId, projectId, revision and tags. */
  readonly snapshot: RuntimeSnapshot;
  /** Read a declared artifact by its manifest path (every read is checked against its row by the caller's reader users). */
  readonly read: (path: string) => Promise<ArrayBuffer>;
  /** The absolute URL a compiled script is imported from. */
  readonly scriptUrl: (path: string) => string;
  /** The same-origin URL of a declared artifact (a streamed audio file is played from it); absent: streams are read whole. */
  readonly assetUrl?: (path: string) => string;
  /** The simulation worker's script and the 3D physics backend's script. */
  readonly workerUrl: string;
  readonly physics3dUrl: string;
  /**
   * Reads the simulation worker's script, asked again while the network gives no answer. A worker that does not start
   * does not say why: it is started once more when its script could be read.
   */
  readonly readWorker: () => Promise<unknown>;
  /** The block mesh worker's script (absent: block chunks mesh on the page). */
  readonly meshWorkerUrl?: string;
  /** The absolute address of the folder the build's content files are in: that worker reads them from it (absent: the page reads them). */
  readonly filesRoot?: string;
  /** Where three's Draco and Basis decoders are served (ends in `/`). */
  readonly decoderBase: string;
  /** The simulation module specs this page links. */
  readonly moduleSpecs: readonly SimulationModuleSpec[];
  readonly canvas: HTMLCanvasElement;
  /** The HUD root the host owns. */
  readonly container: HostDomNode;
  /** Where this game's saves live in the player's browser (Play and exported games keep separate ones). */
  readonly saveNamespace: string;
  readonly debugConsole: boolean;
  /** Measure the GPU's frame time (timestamp queries, where the device has them) — Play; an export only with the stats overlay. */
  readonly measureGpu?: boolean;
  /**
   * The input exercise's relay (Play: tools drive the game through it and
   * read the simulation through `access`); absent, the physical input only.
   */
  readonly relay?: boolean;
  /**
   * Debugging and tests only (editor Play's `?simDelayMs=`): the simulation
   * worker busies itself this long per frame, a slow simulation. An exported
   * game never sets it, whatever its page's address says.
   */
  readonly simDelayMs?: number;
  /**
   * The network endpoints' addresses where the game runs, by id (Play: the project's Play addresses; an export:
   * its deploy file). The simulation's thread opens `ctx.net`'s sockets to them. Absent: no endpoint opens.
   * `player`: the endpoint ids whose address the player chooses (a script opens them with the address);
   * `inPlay`: Play's address rules for those (a typed ws:// to localhost or 127.0.0.1), else an export's.
   * `link`: Play's test conditions for those links (delay, jitter, bandwidth, a forced disconnect).
   */
  readonly net?: NetHostConfig & { readonly link?: NetLinkConditions };
  /**
   * The player's browser and system families scripts read as `ctx.system`: an exported page classifies its own once
   * at its start (`classifySystem`); Play passes none, so every Play reads `other` for both.
   */
  readonly system?: SystemFamilies;
  /** Whether this build can quit itself (`ctx.app.canQuit`, the `quit` UI action). True only on the desktop shell's origin outside Play. */
  readonly canQuit?: boolean;
  /** A test or debug start: host options, script variables, the thread mode. */
  readonly start?: { readonly options?: GameStartOptions; readonly variables?: Record<string, unknown>; readonly threads?: 'worker' | 'single' };
  /** Resolve only after the models settle, and fail the start on a hard failure; else watched in the background. */
  readonly waitForModels?: boolean;
  /** A background model settle failed (the game plays on without the failed model). */
  readonly onModelsFailed?: (code: string) => void;
  /** Starts the game anew once its run ended on an error or its picture is gone (the player's notice has a button for it); absent in Play, where the editor starts it. */
  readonly restart?: () => void;
  /** Truthful load progress. */
  readonly onProgress?: (phase: string, loadedBytes: number, totalBytes: number) => void;
  /** A problem the game reports for its author, once per kind (Play: a Problems line; the export has no one to tell). */
  readonly onProblem?: (code: string, message: string) => void;
  /** The page's start timings. */
  readonly timings?: StartTimings;
  /**
   * The play's voxel worlds: `root`, the absolute URL the simulation
   * worker's entry opens them under (its `voxelPorts`); `ports`, how the
   * page's own simulation opens them (single-thread mode); `worlds`, an
   * export's shipped worlds, handed to the worker's entry with the root;
   * `plants`, how the page reads a world's large plants (Play: the backend's
   * route by tile; an export: its world rows whole; absent: none drawn);
   * `streams`, told the worlds the play's ports stream (Play hands the
   * changes of those, and only those, to {@link GamePageHandle.voxelsChanged}).
   * Absent: voxel worlds stream nothing.
   */
  readonly voxels?: { readonly root: string; readonly worlds?: readonly ShippedVoxelWorld[]; ports(streams: VoxelStreamsReport): FollowedVoxelPorts; plants?: { readonly tiles: PlantTilesRead } | { readonly whole: PagePlantsRead }; streams?: VoxelStreamsReport };
}

export interface GamePageHandle {
  readonly host: GameHost;
  /** The simulation's async surface with the relay (null without `relay`). */
  readonly access: SimAccess | null;
  /** Where the simulation runs; `pipeline`: how the page's frames met the worker's (null on a single thread). */
  readonly threading: { readonly mode: 'worker' | 'single'; readonly reason: string; readonly transport: 'shared' | 'message' | null; readonly isolated: boolean; readonly pipeline: SimPipelineStats | null };
  /** How the animation frames were paced under the frame-rate cap (drawn, skipped, the cap and a pinned one). */
  framePacing(): FramePacingStats | null;
  readonly adapter: SceneAdapter | null;
  /** The verified identity: the snapshot's id and revision, the build and its content digest, the step after the settle. */
  readonly identity: { snapshotId: string; revision: number; buildId: string; contentDigest: string; stepIndex: number };
  readonly stepHz: number;
  /** The input bindings in effect (a player's rebinding changes them). */
  readonly inputConfig: () => InputConfigLike;
  /** The asset reads so far and their verified bytes. */
  assetReads(): { reads: number; bytes: number };
  /** Catalog files read so far (the root and blocks at the start, then dependency files and entry shards as asked). */
  catalogReads(): { files: number; bytes: number };
  /** What is loaded from assets now (resident per kind, loads, frees, script handles alive). */
  resources(): ResourceObservation;
  /** The sound: unlock state, what plays, what did not play and why (Play diagnostics' audio block). */
  audio(): AudioReport | null;
  /** A captured frame (PNG data URL) with the page's UI and overlays drawn over it, as the player sees it. */
  withOverlay(frame: { readonly dataUrl: string; readonly width: number; readonly height: number }): Promise<string>;
  dispose(): void;
  /**
   * Dispose, then resolve once the simulation worker is gone: it answered its dispose (its own voxel workers ended
   * with it) or its wait ran out, and was terminated (single thread: at once). A page about to be removed waits for
   * it: a worker still streaming when its page goes can outlive the page in the browser and keep it in memory.
   */
  disposeAndWait(): Promise<void>;
  /** A voxel world changed while the game runs (Play: the editor's feed): its streams and its plants read what it names. */
  voxelsChanged(c: PlayVoxelChange): void;
}

const sha256Hex = sha256HexAsync;

/** The start scenes' bytes, read before the game composes. */
const START_HOLDER = 'start';
/** How long the start's bytes wait for the renderer to start drawing (a device that never does must not keep them). */
const START_HOLD_MAX_MS = 30_000;

/**
 * Let go of the start's bytes once the adapter's renderer has started (its
 * environment and lightmaps took their textures then) and the models settled.
 */
function releaseStartWhenDrawn(adapter: SceneAdapter | null, hasModels: boolean, reader: VerifiedAssetReader): void {
  const t0 = Date.now();
  const settled = hasModels && adapter?.modelsSettled !== undefined ? adapter.modelsSettled().then(() => undefined) : Promise.resolve();
  void settled.then(() => {
    const check = (): void => {
      if (adapter === null || adapter.rendererStarting() !== true || Date.now() - t0 > START_HOLD_MAX_MS) {
        reader.release(START_HOLDER);
        return;
      }
      setTimeout(check, 100);
    };
    check();
  });
}

/** The assetIds the scene references through a `model` component. */
function referencedModelAssetIds(snapshot: RuntimeSnapshot): Set<string> {
  const out = new Set<string>();
  for (const entity of snapshot.scene.entities) {
    const model = ((entity.components ?? {}) as unknown as Record<string, unknown>)['model'] as { asset?: { assetId?: string } } | undefined;
    if (model !== undefined && typeof model.asset?.assetId === 'string') out.add(model.asset.assetId);
  }
  return out;
}

/** The adapter's row of one model (id, version, digest; tint, material map, clips' rig; whether its static objects are stamped). */
function modelRowOf(r: { assetId: string; version: number; sourceDigest: string }): SceneAdapterModels['assets'][number] {
  const x = r as { vertexColors?: unknown; materials?: unknown; clipsFor?: unknown; partFor?: unknown; textures?: unknown; lod?: unknown; occluder?: unknown; voxelStamp?: unknown };
  return { assetId: r.assetId, version: r.version, sourceDigest: r.sourceDigest, ...(isStoredVertexColors(x.vertexColors) ? { vertexColors: x.vertexColors } : {}), ...(x.materials !== undefined ? { materials: x.materials as Record<string, string> } : {}), ...(typeof x.clipsFor === 'string' ? { clipsFor: x.clipsFor } : {}), ...(typeof x.partFor === 'string' ? { partFor: x.partFor } : {}), ...(x.textures !== undefined ? { textures: x.textures as Record<string, string> } : {}), ...(typeof x.lod === 'object' && x.lod !== null ? { lod: x.lod as ModelLodSettings } : {}), ...(x.occluder === 'occ' || x.occluder === 'none' ? { occluder: x.occluder } : {}), ...(modelBricksOf(r as Parameters<typeof modelBricksOf>[0]) !== null ? { bricks: true } : {}), ...(isStampedModelRow({ kind: 'model', voxelStamp: x.voxelStamp }) ? { stamped: true } : {}), ...boundsRowOf(r) };
}

/** A model row's import box as the adapter reads it (none when the row has no usable one). */
function boundsRowOf(r: { assetId: string }): { bounds?: ModelBounds } {
  const b = modelBoundsFromAssetRows([{ ...r, kind: 'model' }])?.[r.assetId];
  return b === undefined ? {} : { bounds: b };
}

/**
 * The `models` block, or null when nothing uses a model (the adapter then
 * stays loader-free). Scenes loaded later may use any model of the build: a
 * v4 manifest lists them all; a v5 catalog lists what the start needs, and the
 * adapter finds the others' rows as their scenes are read (or reads their shard).
 */
function buildModelsBlock(manifest: GamePageManifest, snapshot: RuntimeSnapshot, reader: VerifiedAssetReader, read: (path: string) => Promise<ArrayBuffer>, content: { readonly catalog: RuntimeCatalog; readonly facts: readonly Readonly<Record<string, unknown>>[] }): SceneAdapterModels | null {
  const referenced = manifest.scenes !== undefined ? new Set(manifest.assets.filter((a) => a.kind === 'model').map((a) => a.assetId)) : referencedModelAssetIds(snapshot);
  const lazy = content.catalog.version === 5 && content.facts.some((f) => f['kind'] === 'model');
  if (referenced.size === 0 && !lazy) return null;
  const modelRows = manifest.assets.filter((a) => a.kind === 'model' && referenced.has(a.assetId));
  // A scene naming a model the build does not declare is a captured-state integrity failure.
  if (modelRows.length !== referenced.size) {
    const missing = [...referenced].filter((id) => !modelRows.some((r) => r.assetId === id));
    throw new GamePageError('models_asset_unresolved', 'assets', `the scene references model asset(s) absent from the manifest: ${missing.join(', ')}`);
  }
  for (const row of manifest.media.animation) {
    if (typeof row.entityId !== 'string' || typeof row.assetId !== 'string' || typeof row.version !== 'number' || typeof row.profileDigest !== 'string' || typeof row.roles !== 'object' || row.roles === null) {
      throw new GamePageError('models_config_invalid', 'assets', 'the manifest media.animation row shape is invalid');
    }
  }
  // The adapter asks for the row of every stamped object each frame: a catalog row never changes, so its answer is made once.
  const madeRows = new WeakMap<object, SceneAdapterModels['assets'][number]>();
  return {
    assets: modelRows.map(modelRowOf),
    ...(lazy
      ? {
          rowOf: (assetId: string) => {
            const r = content.catalog.row(assetId);
            if (r === undefined || r.kind !== 'model') return undefined;
            let made = madeRows.get(r);
            if (made === undefined) madeRows.set(r, (made = modelRowOf(r)));
            return made;
          },
          findRow: (assetId: string) => content.catalog.lookup(assetId).then((r) => (r !== undefined && r.kind === 'model' ? modelRowOf(r) : undefined)),
        }
      : {}),
    animation: manifest.media.animation.map((r) => ({ entityId: r.entityId, roles: r.roles as never, version: r.version })),
    // The project's idle/run/airborne blend time.
    ...(manifest.settings.animation_crossfade_s !== undefined ? { crossfadeSeconds: manifest.settings.animation_crossfade_s } : {}),
    // The project's instance-set chunk size.
    ...(instanceChunkSizeOf(manifest.settings) !== undefined ? { instanceChunkSize: instanceChunkSizeOf(manifest.settings) } : {}),
    // Read (once, checked) when the model is first needed — at start for the start scenes' models.
    resolveBytes: (assetId: string, version: number): Promise<ArrayBuffer> => reader.bytes(assetId, version),
    ...(manifest.buffers !== undefined ? { resolveBuffer: bufferResolver(manifest.buffers, { read, sha256Hex }) } : {}),
    // A static model's distance-field file (bricks and surfels), checked like its bytes.
    resolveBricks: (assetId: string, version: number): Promise<Uint8Array> => {
      const row = manifest.assets.find((a) => a.assetId === assetId && a.version === version) ?? content.catalog.row(assetId);
      return row === undefined ? Promise.reject(new Error(`${assetId} is not a model of this build`)) : reader.bricks(row as Parameters<typeof reader.bricks>[0]);
    },
  };
}

/** What a script may load by name: an entry of the build's loadable index. */
interface LoadableEntryLike {
  readonly kind: string;
  readonly id: string;
  readonly address?: string;
  readonly labels?: readonly string[];
}

/**
 * The page's side of `ctx.assets.load(key)`: the key resolved (an address
 * first, then an asset or resource id, then a label: every entry carrying
 * it), what those name found (a resource's models, materials and textures by
 * the same scan as the build's dependency lists), models parsed and textures
 * decoded by the adapter, any other file's verified bytes read, and all of it
 * held for `holder` in the page's resource manager until the handle is
 * released. Rejects (holding nothing) when the key names nothing in this
 * build or a file could not be loaded.
 */
function pageAssetLoader(o: {
  readonly manifest: GamePageManifest;
  readonly catalog: RuntimeCatalog;
  readonly reader: VerifiedAssetReader;
  readonly resources: ResourceManager;
  readonly adapter: () => SceneAdapter | null;
}): (key: string, holder: string) => Promise<readonly string[]> {
  const m = o.manifest as GamePageManifest & { loadable?: readonly LoadableEntryLike[]; animators?: readonly { controllerId: string }[]; prefabs?: readonly { prefabId: string }[] };
  const resourcesById = new Map<string, unknown>();
  for (const p of m.prefabs ?? []) resourcesById.set(p.prefabId, p);
  for (const x of m.materials ?? []) resourcesById.set(x.materialId, x);
  for (const x of m.materialFunctions ?? []) resourcesById.set((x as { graphId: string }).graphId, x);
  for (const x of m.effects ?? []) resourcesById.set((x as { effectId: string }).effectId, x);
  for (const x of m.animators ?? []) resourcesById.set(x.controllerId, x);
  for (const x of m.spriteSheets ?? []) resourcesById.set(x.sheetId, x);
  const loadable = async (): Promise<readonly LoadableEntryLike[]> => (o.catalog.version === 4 ? (m.loadable ?? []) : o.catalog.loadable());
  /** The ids a key names (sorted): its address, else an asset or a resource with that id, else every entry with that label. */
  const resolve = async (key: string): Promise<string[]> => {
    const entries = await loadable();
    const addressed = entries.find((e) => e.address === key);
    if (addressed !== undefined) return [addressed.id];
    if ((await o.catalog.lookup(key)) !== undefined || resourcesById.has(key)) return [key];
    return [...new Set(entries.filter((e) => e.labels?.includes(key) === true).map((e) => e.id))].sort();
  };
  return async (key, holder) => {
    const ids = await resolve(key);
    if (ids.length === 0) throw new Error(`nothing in this build is named "${key.slice(0, 64)}" (an asset id, an address or a label)`);
    // Every asset the named assets and resources need: the rows read so far know every asset a
    // project-wide resource names (the build's shared dependency list); a named asset is looked up.
    const named = await Promise.all(ids.map((id) => o.catalog.lookup(id)));
    const tables = dependencyTables({ assets: o.catalog.known(), ...(m.spriteSheets !== undefined ? { spriteSheets: m.spriteSheets } : {}), ...(m.materials !== undefined ? { materials: m.materials as { materialId: string }[] } : {}), ...(m.materialFunctions !== undefined ? { functions: m.materialFunctions as { graphId: string }[] } : {}), ...(m.effects !== undefined ? { effects: m.effects as { effectId: string }[] } : {}), ...(m.animators !== undefined ? { animators: m.animators } : {}), ...(m.prefabs !== undefined ? { prefabs: m.prefabs } : {}) });
    const roots = ids.map((id, i) => (named[i] !== undefined ? id : resourcesById.get(id)));
    const needed = scanDependencies(tables, roots);
    const rows = (await Promise.all(needed.map((id) => o.catalog.lookup(id)))).filter((r): r is NonNullable<typeof r> => r !== undefined);
    const adapter = o.adapter();
    const canDecode = adapter?.holdAssets !== undefined;
    const models = canDecode ? rows.filter((r) => r.kind === 'model') : [];
    const textures = canDecode ? rows.filter((r) => r.kind === 'texture') : [];
    const decoded = new Set([...models, ...textures]);
    const files = rows.filter((r) => !decoded.has(r));
    const reading = `${holder}/read`;
    const hold = adapter?.holdAssets?.(models.map((r) => r.assetId), textures.map((r) => r.assetId)) ?? null;
    try {
      await Promise.all([o.reader.preload(files, undefined, reading), hold?.ready]);
      // The handle takes its own holds, then the loads' holds go: the handle is what keeps them.
      const missing: string[] = [];
      for (const r of models) {
        const k = assetVersionKey(r.assetId, r.version);
        if (!o.resources.hold('model', k, holder) && !o.resources.hold('clip', k, holder)) missing.push(r.assetId);
      }
      // A project without materials has no texture decoder: its textures are held as their verified bytes.
      const undecoded = textures.filter((r) => !o.resources.hold('texture', r.assetId, holder));
      if (undecoded.length > 0) await o.reader.preload(undecoded, undefined, reading);
      for (const r of [...files, ...undecoded]) o.resources.hold('bytes', assetVersionKey(r.assetId, r.version), holder);
      if (missing.length > 0) throw new Error(`${missing.length} of ${rows.length} files could not be loaded: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ', …' : ''}`);
      return ids;
    } catch (e) {
      o.resources.releaseHolder(holder);
      throw e;
    } finally {
      hold?.release();
      o.reader.release(reading);
    }
  };
}

/**
 * A texture asset, decoded from the verified bytes: read (once, checked) when
 * a material, a model's extracted image, a bake, the sky or a spot cookie first
 * needs it (its row from the catalog); a streamed texture reads its head (the
 * mip tail) and streams larger levels as it is drawn.
 */
function pageTextureLoader(reader: VerifiedAssetReader, catalog: RuntimeCatalog, streamer: TextureStreamer): NonNullable<SceneAdapterOptions['materials']>['loadTexture'] {
  return (assetId) =>
    catalog.lookup(assetId).then(
      (row) => {
        if (row === undefined || row.kind !== 'texture') return null;
        const parts = mipPartsOf(row);
        if (parts !== null) return streamer.open(row.assetId, { parts, read: (index) => reader.part(row, index) }).catch(() => null);
        return reader.take(row.assetId, row.version).then((buf) => decodeTexture(buf, true), () => null);
      },
      () => null,
    );
}

/**
 * The voxel material pool's map files: the build's per-material map files (its `voxelMaterialMaps` block), each read
 * through its catalog row by its mip parts (the head with the smallest levels first, finer parts as a slot asks), and
 * their edges from the block's rows (the pool's slots are sized from them before anything is read). A texture the
 * block does not list (Play left it out: not a KTX2 the engine ships; named by the start's `voxel_map_flat`) is
 * unlisted: it draws its material's flat colour, settled at once and never fetched; one the pool cannot slot draws
 * its mean colour and is named by the pool (`voxel_map_refused`).
 */
function voxelTexturesOf(manifest: GamePageManifest, reader: VerifiedAssetReader, catalog: RuntimeCatalog): { file(map: VoxelTextureMap, texture: string): Promise<VoxelMapFile>; edge(map: VoxelTextureMap, texture: string): number | null } {
  const rows = voxelMaterialMapIndex((manifest as { voxelMaterialMaps?: readonly VoxelMaterialMapRow[] }).voxelMaterialMaps ?? []);
  const edge = (map: VoxelTextureMap, texture: string): number | null => {
    const r = rows.get(voxelMaterialMapKey(map, texture));
    return r === undefined ? null : Math.max(r.width, r.height);
  };
  const file = async (map: VoxelTextureMap, texture: string): Promise<VoxelMapFile> => {
    const shipped = rows.get(voxelMaterialMapKey(map, texture));
    const row = shipped === undefined ? undefined : await catalog.lookup(shipped.id);
    if (row === undefined || row.kind !== 'texture') return MAP_FILE_UNLISTED;
    return textureFileOf(row, reader);
  };
  return { file, edge };
}

/** A texture row's file as a stream source: by its mip parts (the head with the smallest levels first), else whole. */
async function textureFileOf(row: Parameters<VerifiedAssetReader['part']>[0], reader: VerifiedAssetReader): Promise<StreamSource | null> {
  const parts = mipPartsOf(row);
  if (parts !== null) return { parts, read: (index) => reader.part(row, index) };
  return wholeFileSource(new Uint8Array(await reader.bytes(row.assetId, row.version)));
}

/**
 * The ground's colour where its cover ends: read from the cover species' models once the page has them (none until
 * then; none at all with `?coverTint=off`). The tints now, for the drawn levels to hand the surfaces.
 */
function pageCoverTints(manifest: GamePageManifest, reader: VerifiedAssetReader, catalog: RuntimeCatalog): () => ReadonlyMap<number, CoverTint> | undefined {
  const held = new CoverTintsHeld();
  if (!coverTintOffFromUrl(pageSearch())) void held.load(voxelCoverOf(manifest), pageCoverTintHost(manifest, reader, catalog));
  return held.now;
}

/** What the ground cover tints read of the build: the cover species' models and their textures, by their catalog rows. */
function pageCoverTintHost(manifest: GamePageManifest, reader: VerifiedAssetReader, catalog: RuntimeCatalog): CoverTintHost {
  return {
    model: async (assetId) => {
      const row = await catalog.lookup(assetId);
      if (row === undefined || row.kind !== 'model') return null;
      const { materials, textures } = row as { materials?: Record<string, string>; textures?: Record<string, string> };
      return { bytes: new Uint8Array(await reader.bytes(row.assetId, row.version)), ...(materials !== undefined ? { materials } : {}), ...(textures !== undefined ? { textures } : {}) };
    },
    texture: async (assetId) => {
      const row = await catalog.lookup(assetId);
      return row === undefined || row.kind !== 'texture' ? null : textureFileOf(row, reader);
    },
    materials: (manifest.materials ?? []) as readonly MaterialDef[],
  };
}

/** The build's voxel kits (none: every world draws plain voxel edges). */
/** The build's voxel materials (those with a voxel part): what the worlds' tables and `ctx.voxels.materialOf` read. */
function voxelMaterialsOf(manifest: GamePageManifest): VoxelMaterialSources {
  return ((manifest.materials ?? []) as unknown as VoxelMaterialSources).filter((m) => m.voxel !== undefined);
}

/** The stamped objects' models the page's adapter drew and cut at its last frame (null: none, or no adapter). */
function stampedModelsOf(a: SceneAdapter | null): { readonly drawn: number; readonly cut: number; readonly levels?: Readonly<Record<string, number>> } | null {
  const d = a?.diagnostics();
  return d?.ok === true ? (d.diagnostics.stampedModels ?? null) : null;
}

/** The page's static batching at its last frame: merged cells, those whose view draw holds triangles, members (null: off, or no adapter). */
function mergingOf(a: SceneAdapter | null): unknown {
  const d = a?.diagnostics();
  return d?.ok === true ? (d.diagnostics.batching?.merging ?? null) : null;
}

/** The build's models whose static objects its voxel worlds hold as prop cells: their asset facts name stamp materials. */
function voxelStampedModelsOf(facts: readonly Readonly<Record<string, unknown>>[]): string[] {
  return facts.filter((f) => isStampedModelRow(f) && typeof f['assetId'] === 'string').map((f) => f['assetId'] as string);
}

/**
 * The visual effects (textures and models from the verified bytes), their assets found as every reader of the page
 * finds one: a row the start's assets lack is the catalog's (a v5 build lists only what the start needs).
 */
function pageEffectsOption(manifest: GamePageManifest, wind: Parameters<typeof effectsOptionFrom>[0]['wind'], catalog: RuntimeCatalog, reader: VerifiedAssetReader, loader: () => GlbLoaderPort, onProblem: ((code: string, message: string) => void) | undefined): Pick<SceneAdapterOptions, 'effects'> {
  if (manifest.effects === undefined || manifest.effects.length === 0) return {};
  return {
    effects: effectsOptionFrom({
      defs: manifest.effects,
      wind,
      assets: manifest.assets,
      findRow: (assetId: string) => catalog.lookup(assetId),
      bytes: (assetId: string, version: number) => reader.bytes(assetId, version).catch(() => undefined),
      ...(JSON.stringify(manifest.effects).includes('"model"') ? { loader: loader() } : {}),
      ...(onProblem !== undefined ? { onProblem } : {}),
    }),
  };
}

/**
 * What grows on the build's voxel ground: its dressings (the catalog's `dressings` block) and the voxel materials that
 * name them; with the catalog's model facts (`facts`: their stamp materials), where the large species stand in the cells.
 */
function voxelCoverOf(manifest: GamePageManifest, facts: readonly Readonly<Record<string, unknown>>[] = []): VoxelCoverTable {
  return voxelCoverTable({ ...(manifest as unknown as Parameters<typeof voxelCoverTable>[0]), assets: facts });
}

function voxelKitsOf(manifest: GamePageManifest): VoxelKitRecordLike[] {
  return (manifest as { voxelKits?: VoxelKitRecordLike[] }).voxelKits ?? [];
}

/**
 * The build's voxel kits with their models' verified bytes (a kit mesh's model row, read as any model's, with the
 * texture assets its images were extracted into), the page's GLB loader and its texture loader (a kit sheet streams
 * like a model's texture).
 */
function pageVoxelKitsOf(manifest: GamePageManifest, reader: VerifiedAssetReader, catalog: RuntimeCatalog, loader: PageVoxelKits['loader'], texture: VoxelKitTextures): PageVoxelKits {
  return {
    records: voxelKitsOf(manifest),
    seed: voxelPieceSeedOf(manifest.settings),
    bytes: async (assetId) => {
      const row = await catalog.lookup(assetId);
      if (row === undefined || row.kind !== 'model') return null;
      const textures = row['textures'] as Record<string, string> | undefined;
      return { bytes: new Uint8Array(await reader.bytes(row.assetId, row.version)), version: row.version, ...(textures !== undefined ? { textures } : {}) };
    },
    loader,
    texture,
    materials: (manifest.materials ?? []) as readonly VoxelKitMaterialLike[],
  };
}

/** A texture asset's verified bytes as stored (a probe tile's file is data: never decoded as an image). */
function pageAssetBytes(reader: VerifiedAssetReader, catalog: RuntimeCatalog): (assetId: string) => Promise<Uint8Array> {
  return async (assetId) => {
    const row = await catalog.lookup(assetId);
    if (row === undefined || row.kind !== 'texture') throw new Error(`${assetId} is not a texture asset of this build`);
    return new Uint8Array(await reader.bytes(row.assetId, row.version));
  };
}

/** Each shipped material's texture assets (what a material swap loads before it shows). */
function materialTexturesOf(manifest: GamePageManifest): (materialId: string) => readonly string[] {
  const byId = new Map((manifest.materials ?? []).map((m) => [m.materialId, m]));
  const memo = new Map<string, readonly string[]>();
  return (materialId) => {
    let refs = memo.get(materialId);
    if (refs === undefined) {
      const def = byId.get(materialId);
      refs = def === undefined ? [] : materialTextureRefs(def as unknown as MaterialDef);
      memo.set(materialId, refs);
    }
    return refs;
  };
}

/** The build's files, and its records that name some (what a scene's own files are found with). */
function assetSourcesOf(m: GamePageManifest): Omit<StartAssetSources, 'entities' | 'startSceneIds' | 'environment'> {
  return {
    assets: m.assets,
    ...(m.materials !== undefined ? { materials: m.materials } : {}),
    ...(m.materialFunctions !== undefined ? { materialFunctions: m.materialFunctions } : {}),
    ...(m.effects !== undefined ? { effects: m.effects } : {}),
    ...(m.spriteSheets !== undefined ? { spriteSheets: m.spriteSheets } : {}),
    ...(m.lighting !== undefined ? { lighting: m.lighting } : {}),
  };
}

/** The project's sprite sheets and their images (none: the build ships no sheet). */
function spritesOptionOf(manifest: GamePageManifest, loadTexture: NonNullable<SceneAdapterOptions['sprites']>['loadTexture'], onProblem?: (code: string, message: string) => void): Pick<SceneAdapterOptions, 'sprites'> {
  if (manifest.spriteSheets === undefined || manifest.spriteSheets.length === 0) return {};
  const byId = new Map(manifest.spriteSheets.map((s) => [s.sheetId, s]));
  return { sprites: { sheet: (id) => byId.get(id), loadTexture, ...(onProblem !== undefined ? { onProblem } : {}) } };
}

/** The adapter's materials, sprites, environment, lighting and light options (textures from the verified bytes). */
function materialsOptionOf(manifest: GamePageManifest, env: GamePageManifest['environment'], scenes: { start: string | null; look(sceneId: string): SceneLookLike | null } | null, loadTexture: NonNullable<SceneAdapterOptions['materials']>['loadTexture'], streamer: TextureStreamer, loadBytes: (assetId: string) => Promise<Uint8Array>, onProblem?: (code: string, message: string) => void): Pick<SceneAdapterOptions, 'materials' | 'sprites' | 'environment' | 'lighting' | 'lights'> {
  // A sky, a cookie or a lightmap is not a mesh's surface whose size on screen says what it needs: a streamed texture they draw is kept at full size.
  const loadWhole: typeof loadTexture = (assetId) =>
    loadTexture(assetId).then((t) => {
      if (t !== null) streamer.pin(t);
      return t;
    });
  const plain = { lights: { loadTexture: loadWhole }, ...spritesOptionOf(manifest, loadTexture, onProblem) };
  if (manifest.materials === undefined && env === undefined && manifest.lighting === undefined && scenes === null) return plain;
  return {
    ...plain,
    // The scenes' looks: the active scene's is drawn (the adapter draws nothing until there is a look, presets or a blend).
    ...(scenes !== null
      ? { environment: { value: manifest.environment ?? {}, loadTexture: loadWhole, scenes: scenes as NonNullable<NonNullable<SceneAdapterOptions['environment']>['scenes']> } }
      : // Environment presets need the environment renderer too (scripts blend the look).
        environmentHasLook(env) || (env?.presets?.length ?? 0) > 0
        ? { environment: { value: env ?? {}, loadTexture: loadWhole } }
        : {}),
    // The baked probes light the scene unless the page says ?probes=off (a diagnostic comparison).
    ...(manifest.lighting !== undefined ? { lighting: { bakes: manifest.lighting, loadTexture: loadWhole, loadBytes, ...(onProblem !== undefined ? { onProblem } : {}) } } : {}),
    materials: { defs: manifest.materials ?? [], functions: manifest.materialFunctions ?? [], wind: env?.wind ?? null, loadTexture, textureRefs: materialTexturesOf(manifest) },
  };
}

/** A scene's own wind as the page draws it (its look's, else the project's): what the simulation's waves read while it is active. */
function sceneWindOf(looks: ReadonlyMap<string, SceneLookLike | null>, manifest: GamePageManifest, sceneId: string): unknown {
  return looks.get(sceneId)?.wind ?? manifest.environment?.wind ?? null;
}

/** The default plane of the first scene the game starts in (null: none, or a build without scene rows). */
const startPlaneOf = (rows: readonly { start: boolean; plane?: unknown }[] | undefined): unknown => rows?.find((r) => r.start)?.plane ?? null;

/** The actions a game without its own input gets: the side-view set (a 1D move) when it starts on a scene's plane, else the 3D set. */
const defaultInputOf = (startPlane: unknown): InputConfigLike => (startPlane !== null ? DEFAULT_INPUT_CONFIG : DEFAULT_INPUT_CONFIG_3D);

/** The runtime snapshot: the authored start with what the verified manifest and the catalog's facts carry. */
function runtimeSnapshotOf(authored: RuntimeSnapshot, content: RuntimeContent<GamePageManifest>, sceneRows: RuntimeSnapshot['scenes'] | null): { snapshot: RuntimeSnapshot; modeRows: ReturnType<typeof modesForRuntime>; uiDocs: ReturnType<typeof withDialogueUiDocument> } {
  const manifest = content.manifest;
  const facts = content.facts;
  const modelBounds = modelBoundsFromAssetRows(facts as readonly { assetId: string; kind?: string; bounds?: unknown }[]);
  const audioDurations = audioDurationsFromAssetRows(facts as readonly { assetId: string; kind?: string; durationMs?: unknown }[]);
  const materialCatalog = materialCatalogOf(manifest.materials as Parameters<typeof materialCatalogOf>[0], facts as Parameters<typeof materialCatalogOf>[1]);
  // The engine's dialogue document joins the project's when the game has conversations.
  const uiDocs = withDialogueUiDocument(manifest.uiDocuments, manifest.dialogue ?? null);
  const uiRows = uiDocumentsForRuntime(uiDocs);
  const modeRows = modesForRuntime(manifest.modes, manifest.input ?? defaultInputOf(startPlaneOf(manifest.scenes)));
  const presetIds = (manifest.environment?.presets ?? []).map((p) => p.presetId);
  const snapshot = resolveSnapshotHierarchy({
    ...authored,
    ...(manifest.animators !== undefined ? { animators: manifest.animators } : {}),
    // How long each picture of the sprite sheets shows (where a picture is cut from its image is the renderer's).
    ...(manifest.spriteSheets !== undefined ? { sprites: spriteTimings(manifest.spriteSheets) } : {}),
    // The prefabs scripts spawn.
    ...(manifest.prefabs !== undefined ? { prefabs: manifest.prefabs } : {}),
    ...(manifest.blockTypes !== undefined ? { blockTypes: manifest.blockTypes } : {}),
    ...(manifest.cellFields !== undefined ? { cellFields: manifest.cellFields } : {}),
    // A pickup without a size collects over its model's recorded bounds.
    ...(modelBounds !== undefined ? { modelBounds } : {}),
    // The model rigs sockets are resolved on.
    ...(manifest.rigs !== undefined ? { rigs: manifest.rigs } : {}),
    // The models' collision parts colliders `{type: 'model'}` are made of.
    ...(manifest.modelColliders !== undefined ? { modelColliders: manifest.modelColliders } : {}),
    // The graph materials' parameters scripts set per object (ctx.materials).
    ...(materialCatalog !== undefined ? { materialCatalog } : {}),
    // The effects' public parameters scripts change on a running play (ctx.effects.setParams).
    ...(manifest.effects !== undefined && manifest.effects.length > 0 ? { effectParameters: effectParametersOf(manifest.effects as Parameters<typeof effectParametersOf>[0]) } : {}),
    // The materials a swap may name (every material the game ships).
    ...(manifest.materials !== undefined ? { materialIds: manifest.materials.map((m) => m.materialId) } : {}),
    // The parts a script may put on a character, with the rig each is made for.
    ...((partRigs) => (partRigs !== undefined ? { partRigs } : {}))(partRigsOf(content)),
    ...(manifest.saveSchema !== undefined ? { saveSchema: manifest.saveSchema } : {}),
    ...(uiRows !== undefined ? { uiDocuments: uiRows } : {}),
    ...(manifest.dialogue !== undefined ? { dialogue: manifest.dialogue } : {}),
    ...(manifest.timelines !== undefined && manifest.timelines.length > 0 ? { timelines: manifest.timelines } : {}),
    ...(manifest.eventCues !== undefined && manifest.eventCues.length > 0 ? { eventCues: manifest.eventCues } : {}),
    // The shell's scene list (the `scene` UI event walks it).
    ...(manifest.shell?.scenes !== undefined ? { sceneList: manifest.shell.scenes } : {}),
    // Script sounds' finished events are computed from the recorded durations.
    ...(audioDurations !== undefined ? { audioDurations } : {}),
    ...(modeRows !== undefined ? { modes: modeRows } : {}),
    ...(manifest.players !== undefined ? { players: manifest.players } : {}),
    // The environment preset ids scripts switch and blend to (ctx.environment).
    ...(presetIds.length > 0 ? { environmentPresets: presetIds } : {}),
    ...(sceneRows !== null ? { scenes: sceneRows } : {}),
  } as unknown as RuntimeSnapshot);
  return { snapshot, modeRows, uiDocs };
}

/**
 * Start a game from opened runtime content. A failed read, verification,
 * mount or (with `waitForModels`) model prepare throws a `GamePageError`
 * (or the underlying error) after releasing everything it attached.
 */
type BrowserInput = ReturnType<typeof attachBrowserInput>;

/**
 * The input exercise's input: its frames replace the physical input step by
 * step, its UI edges and clicks are applied at the next host frames (the
 * menu channel is read every frame); everything else is the browser's.
 */
function relayedInput(relay: RelayActionSource, browserInput: BrowserInput, r: { readonly acts: RelayPageAct[]; readonly edges: RelayUiEdges; readonly host: { current: GameHost | null }; readonly access: { current: SimAccess | null }; readonly problem: ((code: string, message: string) => void) | undefined; configured(c: InputConfigLike): void }): GameHostConfig['input'] {
  return {
    sample: (stepIndex: number) => relay.sample(stepIndex),
    record: (frame) => relay.record(frame),
    sampleMenu: () => {
      for (const act of r.acts.splice(0)) {
        if ('click' in act) r.host.current?.clickUi?.(act.click);
        else if ('pointer' in act) r.host.current?.pointerUi?.(act.pointer, act.x, act.y);
        // Typing with no text input focused types nothing; the play says so (never the text).
        else if (r.host.current?.typeUi?.(act.text) !== true) r.problem?.('relay_text_unfocused', `an input exercise typed ${act.text.length} characters with no UI text input focused: nothing was typed`);
      }
      // A frame of a paused game takes one step's place in a running exercise (its menu can be driven and resumed).
      if (r.access.current?.inputTestActive === true && r.host.current?.playState?.() === 'paused') r.access.current.relayIdle();
      return browserInput.sampleMenu();
    },
    markConfirmConsumed: () => browserInput.markConfirmConsumed(),
    // A pad keyboard holds the pad that types out of the frames: a real pad here, an exercise's virtual pad in its relay.
    holdPad: (on: boolean) => {
      browserInput.holdPad(on);
      r.access.current?.relayHoldPad(on);
    },
    // The page's relay keeps the style for a simulation that starts later (the worker's hears it then).
    setPadStyle: (style: PadStyle) => {
      relay.setPadStyle(style);
      r.access.current?.relayPadStyle(style);
    },
    dispose: () => browserInput.dispose(),
    sampleUi: (drop?: boolean) => r.edges.sample(browserInput.sampleUi(drop), drop === true),
    captureKey: (cb: (code: string | null) => void) => browserInput.captureKey(cb),
    capturePadButton: (cb: (button: number | null) => void) => browserInput.capturePadButton(cb),
    configure: (c: InputConfigLike) => {
      r.configured(c);
      browserInput.configure(c);
    },
    setUiHitTest: (hit: ((x: number, y: number) => boolean) | null) => browserInput.setUiHitTest(hit),
    setActiveMaps: (maps: readonly string[] | null) => browserInput.setActiveMaps(maps),
    applyCursor: (mode: 'free' | 'locked') => browserInput.applyCursor(mode),
    cursorState: () => browserInput.cursorState(),
    captureInput: (c: Parameters<BrowserInput['captureInput']>[0], cb: Parameters<BrowserInput['captureInput']>[1]) => browserInput.captureInput(c, cb),
    activeDevice: () => browserInput.activeDevice(),
    activeDeviceInfo: () => browserInput.activeDeviceInfo(),
    setFrameInput: (f: Parameters<BrowserInput['setFrameInput']>[0]) => browserInput.setFrameInput(f),
  };
}

/** A relayed click, typed text or a pointer's press, move or release for the page's UI, applied in order at the next host frame. */
type RelayPageAct = { readonly click: string } | { readonly text: string } | { readonly pointer: 'down' | 'move' | 'up'; readonly x: number; readonly y: number };

/** Where the input exercise's effects go on the page: clicks, typed text, drags and UI edges to the next host frames, a virtual pad's use to the input owner. */
function relayEffectSink(acts: RelayPageAct[], edges: RelayUiEdges, browserInput: BrowserInput): (e: RelayEffect) => void {
  return (e) => {
    if (e.kind === 'click') acts.push({ click: e.key });
    else if (e.kind === 'pointer') acts.push({ pointer: e.phase, x: e.x, y: e.y });
    else if (e.kind === 'text') acts.push({ text: e.text });
    else if (e.kind === 'virtualPad') browserInput.useVirtualPad();
    else edges.push(e.edges);
  };
}

/**
 * The page's GPU occupancy walk for measuring runs and tests (`__tlVoxelPlay.walk`): its blocks, a check of the GPU's
 * hits against the CPU walk over the same blocks (rays of the bench's kinds round an eye, `@thirdlight/voxel`
 * walk-bench.ts, every other one stopped by solid instead of light), and the bench pass that walks a batch every frame
 * (null kind: stop).
 */
function walkHooks(draws: VoxelWorldDraws) {
  let reading: (() => void) | null = null;
  return {
    /** A bench's or a check's read of the GPU walk on or off (the batches carry walk blocks only while something reads them). */
    read: (on: boolean) => {
      if (on) reading ??= draws.readWalk();
      else {
        reading?.();
        reading = null;
      }
    },
    stats: (world: string) => {
      const g = draws.walk(world);
      return g === null ? null : { blocks: g.table.size, pages: g.table.pagesUsed, maxLevel: g.table.maxLevel, bytes: g.table.bytes, gpuBytes: g.gpuBytes, ...g.counters };
    },
    check: async (world: string, kinds: readonly WalkBenchKind[], n: number, eye: readonly [number, number, number]) => {
      const g = draws.walk(world);
      if (g === null) return null;
      const all = kinds.flatMap((k, i) => walkBenchRays(k, n, eye, 2, i + 1)).map((r, i): WalkGpuRay => (i % 2 === 1 ? { ...r, stop: 'solid' } : r));
      return g.check(all);
    },
    bench: (world: string, kind: WalkBenchKind | null, n: number, eye: readonly [number, number, number]) => {
      const g = draws.walk(world);
      if (g === null) return 0;
      if (kind === null) {
        g.setBench(null);
        return 0;
      }
      const list = walkBenchRays(kind, n, eye);
      g.setBench({ rays: list });
      return list.length;
    },
  };
}

/** The key light's cached static map draws so far (null: no cached shadow drawn): a bench times an edit's shadow by it. */
function staticShadowDraws(adapter: SceneAdapter | null): number | null {
  const d = adapter?.diagnostics();
  return d?.ok === true ? (d.diagnostics.shadowMaps?.staticTotal ?? null) : null;
}

/** The lighting store's hooks: which store, the light volume's state and cells, and the texture-unit guard's record. */
function voxelLightHooks(draws: VoxelWorldDraws, adapter: () => SceneAdapter | null, shipped: readonly VoxelLookRecord[]) {
  let records = shipped;
  return {
    /** The voxel material records the worlds draw from now (the build's, or the last set). */
    materials: () => records,
    /**
     * Other records from now on, as a record edit reaches the editor's views (a check of what it does in Play: the
     * worlds' tables rewritten and the light volume's cells beside a changed material; a build's records never change).
     * The ms the volume's look took (null: no volume), and whether anything changed.
     */
    setMaterials: (next: readonly VoxelLookRecord[]) => {
      records = next;
      const changed = draws.setMaterials(next);
      return { changed, volume: draws.lightVolume()?.diagnostics()['looksChanged'] ?? null };
    },
    store: () => draws.lightStore.current,
    /**
     * The texture-unit guard's record from now on: the device's limit, the programs refused, and each program seen
     * (material, its sampled fragment textures by name, admitted or not). Null: no guard on this renderer.
     */
    textureUnits: () => {
      const r = adapter()?.currentRenderer?.() ?? null;
      const g = r === null ? null : textureUnitGuardOf(r as object);
      if (g === null) return null;
      g.recording = true;
      return { limit: g.limit(), over: g.over, programs: [...g.programs.values()] };
    },
    /** Another store from now on (`off` or `volume`; anything else is `off`). */
    setStore: (store: string) => draws.setLightStore((VOXEL_LIGHT_STORES as readonly string[]).includes(store) ? (store as VoxelLightStore) : 'off'),
    /** How far the volume's light has caught up (cell faces written, bricks stale, blocks waiting; null: the store is not the volume): cheap, read every frame by a bench. */
    progress: () => draws.lightVolume()?.progress() ?? null,
    /** Every brick of the volume stale at once (a bench keeps it relighting while it measures the GPU). */
    relightAll: () => draws.lightVolume()?.relightAll(),
    /** The light volume's light in the scene's lights (true, as made) or out of them (a measurement of what its node costs the lit programs). */
    volumeLightShown: (on: boolean) => draws.lightVolume()?.setLightShown(on) ?? null,
    /** What the light volume holds (null: the store is not the volume). */
    volume: () => draws.lightVolume()?.diagnostics() ?? null,
    /** Cells of the light volume read back from the GPU at world points (metres; or a level's cells, `{ points, level }`), the CPU's rule beside each. */
    volumeCells: (at: number[][] | { points: number[][]; level: number }) => (Array.isArray(at) ? draws.lightVolume()?.cells(at) : draws.lightVolume()?.cells(at.points, at.level)) ?? Promise.resolve(null),
    /** The CPU path-traced reference beside the light volume's cells read back (a check: seconds of page time; see `VoxelLightVolume.reference`). */
    volumeReference: (o: Parameters<NonNullable<ReturnType<VoxelWorldDraws['lightVolume']>>['reference']>[0]) => draws.lightVolume()?.reference(o) ?? Promise.resolve(null),
    /** The lamp lists of the light volume's bricks (level 0, or `{ points, level }`) holding world points (metres) read back from the GPU, the CPU's rule beside each. */
    volumeLamps: (at: number[][] | { points: number[][]; level: number }) => (Array.isArray(at) ? draws.lightVolume()?.lampLists(at) : draws.lightVolume()?.lampLists(at.points, at.level)) ?? Promise.resolve(null),
  };
}

/** The test hook on a game page with voxel worlds: what is drawn, the ground cover as the cover path holds it, each edit's way to the screen, the kit meshes' states, relief drawn flat or moved, the far field shown or hidden, the GPU headroom meter's knobs (voxel-meter.ts), and the renderer a bench counts passes on with its own wrappers. */
const VOXEL_PLAY_HOOK = '__tlVoxelPlay';

/** The build's voxel kits (the catalog's `voxelKits` block) and where their GLBs' verified bytes come from. */
export interface PageVoxelKits {
  readonly records: readonly VoxelKitRecordLike[];
  /** The project's piece seed (its settings): which of a slot's meshes each piece draws. */
  readonly seed: number;
  /** A kit mesh's model, at the version the build ships (the one its digest names). */
  bytes(assetId: string): Promise<{ bytes: Uint8Array; version: number; textures?: Readonly<Record<string, string>> } | null>;
  loader(): GlbLoaderPort;
  /** A texture asset of the build, decoded (a kit sheet's extracted image, a kit material's map). */
  readonly texture: VoxelKitTextures;
  /** The build's materials (shipped resolved): a kit naming one draws its texture set. */
  readonly materials: readonly VoxelKitMaterialLike[];
}

/**
 * A page's voxel worlds: their draws (fed by the simulation's batches) and
 * the two ways the batches come: from the simulation worker's messages, or
 * straight from the page's own simulation. Kit pieces draw from the build's
 * kits through the piece table the simulation derives with; their GLBs are
 * read from the build's content and parsed as the page's models are, and a
 * chunk drawn before its kit's meshes are there builds those pieces when
 * they arrive.
 */
export function pageVoxelWorlds(voxels: NonNullable<GamePageOptions['voxels']>, adapter: () => SceneAdapter | null, kits: PageVoxelKits, qualityLevels: readonly QualityLevelConfig[], materials: VoxelMaterialSources, cover: VoxelCoverTable, stampedModels: readonly string[], textures: ReturnType<typeof voxelTexturesOf>, streamer: TextureStreamer, startLevel: string | undefined, onProblem: ((code: string, message: string) => void) | undefined) {
  let report: (world: string, bytes: number[], coarse: number, kits: number) => void = () => undefined;
  let farSeen: NonNullable<ConstructorParameters<typeof VoxelWorldDraws>[0]['farSeen']> = () => undefined;
  // Fine far bricks asked for on a page that cannot build them (WebGL 2): the simulation turns them off once.
  let fineOff: () => void = () => undefined;
  let fineOffSent = false;
  // The page's walk feed goes to where the worlds run (the worker's start message carries the one it has then).
  let walkFeed: (feed: number) => void = () => undefined;
  // Its first picture too: the voxel workers leave the page more threads until then.
  let presented: () => void = () => undefined;
  // The worlds asked for again once another graphics device draws in place of a lost one.
  let again: (n: number) => void = () => undefined;
  // Where the see-through subjects stand goes there too: the worlds answer the rooms they are in.
  let focus: (n: number, cells: readonly number[]) => void = () => undefined;
  const rooms = new VoxelFocusRooms((n, cells) => focus(n, cells));
  // A world's large plants are read once its draws arrive, and drawn by the adapter's plants.
  const plants = pagePlants(voxels.plants, () => adapter()?.plants?.() ?? null, cover);
  // A change made while the game runs goes where the worlds run (the worker's start sets it, or the page's own ports).
  let follow: (c: PlayVoxelChange) => void = () => undefined;
  // The worker starts while the page still reads its assets, and its batches arrive before the scene adapter exists:
  // the plants and the draws ask the adapter for the scene, the renderer and the warmer. Those batches wait here, in
  // order, and are applied when the adapter is made (`adapterReady`), before any later one.
  const early: Parameters<VoxelWorldDraws['receive']>[0][] = [];
  const apply = (b: Parameters<VoxelWorldDraws['receive']>[0]): void => {
    plants.seen(b.world, b.closed === true);
    draws.receive(b);
  };
  const applyEarly = (): void => {
    for (const b of early.splice(0)) apply(b);
  };
  const receive = (b: Parameters<VoxelWorldDraws['receive']>[0]): void => {
    if (adapter() === null) {
      early.push(b);
      return;
    }
    applyEarly();
    apply(b);
  };
  const kitMeshes = new VoxelKitMeshes();
  if (voxelKitMeshRefs(kits.records).length + voxelKitImageRefs(kits.records).length > 0) void kitMeshes.load(kits.records, (ref) => kits.bytes(ref.assetId), kits.loader(), undefined, (assetId) => kits.texture(assetId), kits.materials);
  const draws = new VoxelWorldDraws({
    // Play and exports draw voxel worlds with shadows: cast and received as static casters of the scene's cached maps.
    shadows: true,
    // Their near surfaces are lit by the page's lighting store (the level's tier's; `?voxelLight=off|volume` overrides).
    lighting: true,
    kits: kitMeshes.world(kits.records, kits.seed),
    // The worlds' material tables from the build's material records.
    materials: materials as readonly VoxelLookRecord[],
    // The voxel material pool streams the build's per-material map files by distance, sized by the level drawn.
    mapFile: textures.file,
    mapEdge: textures.edge,
    ...(onProblem !== undefined ? { onProblem } : {}),
    eye: () => adapter()?.cameraEye?.() ?? null,
    residency: { level: () => adapter()?.qualityLevelSettings?.() ?? qualityLevelOf(qualityLevels, startLevel), memory: () => adapter()?.pageMemory?.() ?? null },
    scene: () => adapter()?.threeScene?.() ?? null,
    // Ground cover arrives with the draws and is drawn by the scene's point-set cover path.
    cover: () => adapter()?.cover?.()?.voxels ?? null,
    // What the worlds will draw has its programs built ahead by the scene adapter (a scene's ready waits for them).
    warm: (d) => adapter()?.warm?.(d),
    // The grids upload through the renderer once it can draw.
    renderer: () => (adapter()?.rendererStarting() === false ? ((adapter()?.currentRenderer?.() ?? null) as VoxelGridRenderer | null) : null),
    report: (world, bytes, coarse, kitBytes) => report(world, bytes, coarse, kitBytes),
    farSeen: (world, seen) => farSeen(world, seen),
    fineUnavailable: () => {
      if (fineOffSent) return;
      fineOffSent = true;
      fineOff();
    },
    walkFeed: (feed) => walkFeed(feed),
    again: (n) => again(n),
    rooms,
    // The liquid draws with the scene's material library (its clock, the waves' wind, the tier's terms, graphs).
    fluid: () => adapter()?.materialLibrary?.()?.fluid ?? null,
    // The light volume's lamps: the clustered lights' record of them.
    lamps: () => adapter()?.localLights?.() ?? null,
  });
  // The profile's voxel counters (what is drawn and waiting) and its GPU room: this page has the headroom meter.
  pageProfile.attach({
    voxels: () => {
      const s = draws.stats();
      let chunks = 0;
      let instances = 0;
      let triangles = 0;
      let farGpuBytes = 0;
      for (const w of Object.values(s.worlds)) {
        chunks += w.chunks;
        instances += w.instances;
        triangles += w.triangles + w.far.triangles;
        farGpuBytes += w.far.gpuBytes;
      }
      return { chunks, instances, triangles, farGpuBytes, batchesWaiting: s.waiting };
    },
    meter: () => true,
  });
  (globalThis as Record<string, unknown>)[VOXEL_PLAY_HOOK] = { stats: () => draws.stats(), edits: () => [...draws.edits], kits: () => kitMeshes.states(), setRelief: (s: { displace: boolean }) => draws.setRelief(s), showFar: (on: boolean) => draws.showFar(on), checkFarFeedback: () => draws.fars().forEach((f) => f.checkFeedback()), farSolidAt: (world: string, x: number, y: number, z: number) => farSolidAt(draws, world, x, y, z), meter: voxelMeter(draws, adapter), walk: walkHooks(draws), skyHeight: (world: string, x: number, z: number) => draws.sky(world)?.heightAt(x, z) ?? null, skyColumns: (world: string) => draws.sky(world)?.count ?? 0, shadowDraws: () => staticShadowDraws(adapter()), sun: () => draws.sunStats(), setSunOff: (off: boolean) => draws.setSunOff(off), sunProbe: (p: number[], eye?: number[]) => draws.sunProbe(p, eye), growGrids: () => draws.growGrids(), rooms: () => rooms.state(), light: voxelLightHooks(draws, adapter, materials as readonly VoxelLookRecord[]), cover: () => adapter()?.cover?.()?.diagnostics() ?? null, stampedModels: () => stampedModelsOf(adapter()), merging: () => mergingOf(adapter()), plants: () => adapter()?.plants?.()?.stats() ?? null, adapterDiagnostics: () => ((d) => (d?.ok === true ? d.diagnostics : null))(adapter()?.diagnostics()), gpuPasses: () => adapter()?.gpuPasses?.() ?? null, renderer: () => adapter()?.currentRenderer?.() ?? null, interaction: () => ((d) => (d?.ok === true ? (d.diagnostics.interaction ?? null) : null))(adapter()?.diagnostics()) };
  return {
    draws,
    kitMeshes,
    /** The scene adapter was made: its voxel worlds' lights join it with the objects naming them, and the batches that came before it are applied now, in the order they came. */
    adapterReady(): void {
      draws.lights.link();
      applyEarly();
    },
    /** The page showed a picture, or goes (heard once). */
    presented(): void {
      const first = presented;
      presented = () => undefined;
      first();
    },
    /** The page's renderer changed: the worlds' draws go with a lost graphics device and are sent again for the next. */
    renderer(state: RendererInfo['state']): void {
      if (state === 'ready') draws.restored();
      else if (state !== 'initialising') draws.lost();
    },
    /** Batches waiting for the scene adapter (a check reads it). */
    waitingForAdapter: (): number => early.length,
    /** The rooms the see-through subjects stand in (the adapter's see-through reads them). */
    rooms,
    /** A world changed while the game runs: where it streams reads the named chunks again, the page its plant tiles. */
    changed(c: PlayVoxelChange): void {
      follow(c);
      if (c.whole === true || c.reread === 'box') plants.changed(c.world, null);
      else if (c.plantTiles !== undefined && c.plantTiles.length > 0) plants.changed(c.world, c.plantTiles);
    },
    /** The worker's batches go to the draws; the drawn bytes go back to it. */
    worker(h: SimWorkerHandle | null): SimWorkerHandle | null {
      if (h === null) return null;
      follow = (change) => h.post({ t: 'voxels.changed', change });
      report = (world, bytes, coarse, kitBytes) => h.post({ t: 'voxels.drawn', world, bytes, coarse, kits: kitBytes });
      farSeen = (world, seen) => h.post({ t: 'voxels.farSeen', world, seen });
      fineOff = () => h.post({ t: 'voxels.fine', on: false });
      walkFeed = (feed) => h.post({ t: 'voxels.walk', feed });
      presented = () => h.post({ t: 'voxels.presented' });
      focus = (n, cells) => h.post({ t: 'voxels.focus', n, cells });
      again = (n) => h.post({ t: 'voxels.again', n });
      return {
        ...h,
        listen: (onMessage) =>
          h.listen((m) => {
            const t = typeof m === 'object' && m !== null ? (m as { t?: unknown }).t : undefined;
            if (t === 'voxels') receive((m as { batch: Parameters<VoxelWorldDraws['receive']>[0] }).batch);
            else if (t === 'voxels.again') draws.anew((m as { n: number }).n);
            else if (t === 'voxels.streams') voxels.streams?.((m as { worlds: readonly string[] }).worlds);
            else onMessage(m);
          }),
      };
    },
    /** The page's own simulation opens its worlds through these ports. */
    single(): VoxelWorldPorts {
      const p = presentVoxelWorlds(voxels.ports((worlds) => voxels.streams?.(worlds)), (b) => receive(b), kits.records, kits.seed, qualityLevels, materials, fineBricksFromUrl(pageSearch()), draws.walkFeed, gridPlacementsFromUrl(pageSearch()), gridStampFromUrl(pageSearch()), cover, stampedModels, voxelDetailHeldFromUrl(pageSearch()), propCellsFromUrl(pageSearch()) ?? undefined);
      report = (world, bytes, coarse, kitBytes) => p.drawn(world, bytes, coarse, kitBytes);
      farSeen = (world, seen) => p.farSeen(world, seen);
      fineOff = () => p.setFine(false);
      walkFeed = (feed) => p.setWalkFeed(feed);
      voxelWorkersArriving(true);
      presented = () => voxelWorkersArriving(false);
      focus = (n, cells) => p.setFocus(n, cells);
      again = (n) => (draws.anew(n), p.again());
      follow = (c) => p.changed(c);
      return p.ports;
    },
  };
}


/**
 * The simulation's worker once it runs (null: the browser starts none). One that did not start does not say why, and a
 * file of its start may have been lost to the network: it is started once more when its script could be read.
 */
function startedWorker(start: () => Promise<RemoteSimulation> | null, read: () => Promise<unknown>, timings: StartTimings | undefined, ready: () => void): Promise<RemoteSimulation> | null {
  const first = start();
  if (first === null) return null;
  timings?.begin('worker');
  const started = first.catch(async (e: unknown) => (await read(), start() ?? Promise.reject(e)));
  started.then(() => (timings?.end('worker'), ready()), () => timings?.end('worker', 'failed'));
  return started;
}

/** The page's pacing flag: `?frameRateCap=` pins the pacing whatever the game sets (measurements run uncapped). */
function pacePageFlags(runtime: { pinFrameRateCap?(fps: unknown): boolean } | null | undefined, search: string): void {
  const pinnedCap = frameRateCapFromUrl(search);
  if (pinnedCap !== undefined) runtime?.pinFrameRateCap?.(pinnedCap);
}
/** The scene preloader over a catalog's reads, each load timed in the page's start timings (when it keeps them). */
function timedScenePreloader(read: Parameters<typeof createScenePreloader>[0]['read'], timings: StartTimings | undefined): ReturnType<typeof createScenePreloader> {
  return createScenePreloader({
    read,
    ...(timings !== undefined
      ? {
          hooks: {
            requested: (sceneId: string, preloaded: boolean) => timings.sceneRequested(sceneId, preloaded),
            read: (sceneId: string, n: number) => timings.sceneRead(sceneId, n),
            prepared: (sceneId: string, n: number) => timings.scenePrepared(sceneId, n),
            failed: (sceneId: string, message: string) => timings.sceneFailed(sceneId, message),
          },
        }
      : {}),
  });
}

/** The page's one file reader: the assets' files read and digested, and model files (the kits', the scene's and the effects') read, off the frame where the view's worker runs. */
function pageModelLoader(o: GamePageOptions): { readonly files: ModelFileReader; loader(): GlbLoaderPort } {
  const files = createModelFileReader(o.meshWorkerUrl !== undefined ? () => createBrowserMeshWorker(o.meshWorkerUrl!, 'thirdlight-models') : undefined, o.filesRoot);
  return { files, loader: () => createGltfLoaderPort({ decoderBase: o.decoderBase, files }) };
}

/** The player's notice over this page's game (`host`: none until it is made). */
function pageNotice(o: GamePageOptions, host: { readonly current: GameHost | null }, voxels: Pick<VoxelWorldDraws, 'whole'> | undefined, releases: (() => void)[]): RunNotice {
  const failure = (): string | null => {
    if (host.current?.playState?.() !== 'failed') return null;
    const r = host.current.observe();
    const e = r.ok ? r.observation.error : undefined;
    return e !== undefined ? `${e.code}: ${e.message}` : '';
  };
  const notice = createRunNotice({ dom: document as unknown as HostDom, container: o.container, failure, ...(voxels !== undefined ? { whole: () => voxels.whole() } : {}), ...(o.restart !== undefined ? { restart: o.restart } : {}) });
  releases.push(() => notice.dispose());
  return notice;
}

export async function startGamePage(o: GamePageOptions): Promise<GamePageHandle> {
  const { content, timings } = o;
  const manifest = content.manifest;
  const onProgress = o.onProgress ?? (() => undefined);
  const settings = manifest.settings;
  // The project's render settings; the page's flags pin theirs over a quality level and a player's fields.
  const renderSettings = renderSettingsOf(settings);
  const pinnedRender = renderSettingsFromUrl(pageSearch());
  const qualityLevels = qualityLevelsOf(manifest.environment);
  const pinnedQuality = qualityFromUrl(pageSearch());
  // KTX2 textures (and GLBs with KHR_texture_basisu) transcode with three's Basis files there.
  setKtx2DecoderBase(o.decoderBase);
  const io = { read: o.read, sha256Hex };

  // The scene catalog: start scenes read once for their members, the others on demand.
  timings?.begin('startScenes');
  // Each scene's look as its document is read (the active scene's draws: the first start scene's at first).
  const sceneLooks = new Map<string, SceneLookLike | null>();
  // Stored buffers (terrain tiles, scatter blobs, instance buffers) by digest.
  const readBuffer = manifest.buffers !== undefined ? bufferResolver(manifest.buffers, io) : undefined;
  const catalog0 = manifest.scenes !== undefined ? await prepareSceneCatalog(manifest.scenes, io, content.catalog, (sceneId, look) => sceneLooks.set(sceneId, look)) : null;
  const startScene = o.snapshot.scene;
  const firstStart = manifest.scenes?.find((r) => r.start)?.sceneId;
  const startLook = firstStart !== undefined ? (sceneLooks.get(firstStart) ?? null) : null;
  // The environment the page starts with: the project's quality and presets with the start scene's look (its textures are read with the start's).
  const environment = startLook === null ? manifest.environment : ({ ...(manifest.environment ?? {}), ...startLook } as GamePageManifest['environment']);
  timings?.end('startScenes');
  // Scene loads go through the preloader (read, then prepared on the render side before the
  // simulation gets them; the scenes a game is likely to load next are read ahead). Each is timed.
  const scenes = catalog0 === null ? null : timedScenePreloader(catalog0.loadScene, timings);
  const catalog = catalog0 === null || scenes === null ? null : { rows: catalog0.rows, loadScene: scenes.load };
  // The scene as the game loads it (folders and inactive entities resolved away): physics, the renderer and the runtime all use this one.
  const { snapshot, modeRows, uiDocs } = runtimeSnapshotOf(startScene === o.snapshot.scene ? o.snapshot : { ...o.snapshot, scene: startScene }, content, catalog?.rows ?? null);

  // Everything this page loads from assets is held in one resource manager (the host settles it after
  // each frame): the reader's bytes, the adapter's models and textures, the decoded sounds, the UI's images.
  const resources = createResourceManager();
  const { files: modelFiles, loader } = pageModelLoader(o);
  // Every declared asset is read through this reader, checked against its catalog row.
  const assetReader = createVerifiedAssetReader(manifest.assets, { ...io, readDigested: (path) => modelFiles.file(path), digestFile: (bytes) => modelFiles.digest(bytes) }, { catalog: content.catalog, resources });
  // Streamed textures load the mips their size on screen needs, inside the project's texture budget
  // (the manager's texture entries follow their resident size). The images model files carry inside
  // them are textures on the GPU like any other: the budget counts them, so they press on the streamed ones.
  const textureStreamer = createTextureStreamer({
    budgetBytes: textureBudgetBytesOf(settings as unknown as Readonly<Record<string, unknown>>), boundBytes: textureBudgetBoundOf(settings as unknown as Readonly<Record<string, unknown>>),
    textureBytes: () => {
      const o = resources.observe();
      return (o.resident.texture?.bytes ?? 0) + embeddedTextureBytes(o);
    },
    onResize: (id, texture, bytes) => resources.resize('texture', id, texture, bytes),
  });
  // The manifest's modules come from every scene of the project, not only the start scene.
  const moduleIds = (manifest as unknown as { modules?: Array<{ id: string }> }).modules?.map((m) => m.id) ?? [];
  // A plain scene (no player controller) plays without physics unless another scene, a prefab or a
  // script needs the backend (the world then starts without a player).
  const physicsConfig: PhysicsInitConfig3D | null = physics3DConfigOf(snapshot.scene.entities as never, settings, { layers: manifest.collisionLayers ?? [], required: moduleIds.includes(PHYSICS_3D_MODULE_ID), ...(snapshot.modelColliders !== undefined ? { modelColliders: snapshot.modelColliders } : {}), ...(snapshot.players !== undefined ? { players: snapshot.players } : {}), ...(o.start?.options?.roster !== undefined ? { roster: o.start.options.roster } : {}) });
  // The bindings in effect (a player's rebinding changes them): the project's actions, else the defaults.
  let inputConfigNow: InputConfigLike = manifest.input ?? defaultInputOf(startPlaneOf(manifest.scenes));
  const browserInput = attachBrowserInput(o.canvas, { inputConfig: inputConfigNow });
  // What this composition attaches to the page is released with it and on every failure path
  // (a new start composes again on the same canvas).
  const releases: (() => void)[] = [() => resources.dispose(), () => modelFiles.dispose(), () => textureStreamer.dispose(), () => browserInput.dispose(), focusGameSurface(o.canvas), ...(scenes !== null ? [() => scenes.dispose()] : [])];
  const releaseAll = (): void => {
    for (const r of releases.splice(0).reverse()) {
      try {
        r();
      } catch {
        /* released as far as possible */
      }
    }
  };
  let remoteStart: Promise<RemoteSimulation> | null = null;
  try {
    const behaviorRows = (manifest as unknown as { behaviors?: ManifestBehaviorRow[] }).behaviors ?? [];
    const enginePins = (manifest as unknown as { enginePins?: { id: string; version: string; apiVersion: number }[] }).enginePins ?? [];
    const startVariables = o.start?.variables;

    // The simulation runs in a worker unless the page (?threads=off), the project (sim_thread)
    // or the browser says otherwise; a test start may ask for a mode (the URL flag still wins).
    const threading = resolveThreadingMode({ url: pageSearch(), setting: settings.sim_thread, workerAvailable: browserWorkerAvailable(), ...(o.start?.threads !== undefined ? { start: o.start.threads } : {}) });
    let threadMode = threading.mode;
    let threadReason = threading.reason;
    const isolated = (globalThis as { crossOriginIsolated?: unknown }).crossOriginIsolated === true;
    // The adapter the factory creates in `mount()`; declared before the voxel worlds, whose first batches ask for it.
    const adapterRef: { current: SceneAdapter | null } = { current: null };
    // The voxel worlds run with the simulation; the page draws the chunks each swap sends.
    const voxels = o.voxels !== undefined ? pageVoxelWorlds(o.voxels, () => adapterRef.current, pageVoxelKitsOf(manifest, assetReader, content.catalog, loader, pageTextureLoader(assetReader, content.catalog, textureStreamer)), qualityLevels, voxelMaterialsOf(manifest), voxelCoverOf(manifest, content.facts), voxelStampedModelsOf(content.facts), voxelTexturesOf(manifest, assetReader, content.catalog), textureStreamer, pinnedQuality ?? manifest.environment?.quality, o.onProblem) : null;
    if (voxels !== null) releases.push(() => (voxels.presented(), voxels.draws.dispose(), voxels.kitMeshes.dispose()));
    const startWorker = (): Promise<RemoteSimulation> | null => {
      const worker = voxels === null ? createBrowserSimWorker(o.workerUrl) : voxels.worker(createBrowserSimWorker(o.workerUrl));
      return worker === null ? null : startRemoteSimulation({
        worker,
        init: {
          snapshot,
          settings,
          physics: physicsConfig,
          modules: moduleIds,
          behaviors: { rows: behaviorRows, enginePins, urls: Object.fromEntries(behaviorRows.map((r) => [r.path, o.scriptUrl(r.path)])) },
          shared: resolveTransport(globalThis as never) === 'shared',
          // Injected script variables (ctx.save from step 0), the game mode the run starts in, the player's browser and system families (an export's own; Play passes none: `other`).
          ...(startVariables !== undefined ? { variables: startVariables } : {}), ...(o.system !== undefined ? { system: o.system } : {}), ...(o.canQuit === true ? { canQuit: true } : {}),
          ...(o.start?.options?.mode !== undefined && modeRows !== undefined ? { startMode: o.start.options.mode } : {}), ...(o.start?.options?.roster !== undefined ? { roster: o.start.options.roster } : {}),
          // The stored project settings document (the runtime starts with it).
          ...(snapshot.saveSchema !== undefined ? { projectSettings: readProjectSettings(snapshot.saveSchema, browserSaveStorage() ?? undefined, o.saveNamespace) } : {}), ...(o.net !== undefined ? { net: o.net } : {}),
          ...(o.voxels !== undefined ? { voxels: { root: o.voxels.root, ...(o.voxels.worlds !== undefined ? { worlds: o.voxels.worlds } : {}), kits: voxelKitsOf(manifest), pieceSeed: voxelPieceSeedOf(manifest.settings), qualityLevels, materials: voxelMaterialsOf(manifest), cover: voxelCoverOf(manifest, content.facts), stampedModels: voxelStampedModelsOf(content.facts), winds: { project: manifest.environment?.wind ?? null, scenes: Object.fromEntries([...sceneLooks.keys()].map((id) => [id, sceneWindOf(sceneLooks, manifest, id)])) }, ...(fineBricksFromUrl(pageSearch()) ? { fineBricks: true } : {}), ...(voxelDetailHeldFromUrl(pageSearch()) ? { detailHeld: true } : {}), ...((c) => (c !== null ? { propCellsLevel: c } : {}))(propCellsFromUrl(pageSearch())), ...(voxels !== null && voxels.draws.walkFeed > 0 ? { walkFeed: voxels.draws.walkFeed } : {}), ...((g) => (g.size > 0 ? { grids: [...g].map(([world, places]) => ({ world, places })) } : {}))(gridPlacementsFromUrl(pageSearch())), ...((r) => (r !== undefined ? { gridStamp: r } : {}))(gridStampFromUrl(pageSearch())) } } : {}),
        },
        input: { sample: (stepIndex) => browserInput.sample(stepIndex), reset: (reason) => browserInput.reset?.(reason) },
        ...(catalog !== null ? { loadScene: catalog.loadScene, sceneWind: (id: string) => sceneWindOf(sceneLooks, manifest, id) } : {}),
        driver: 'raf',
        // A slowed simulation for debugging and tests (editor Play only).
        ...(o.simDelayMs !== undefined && o.simDelayMs > 0 ? { workerDelayMs: o.simDelayMs } : {}),
      });
    };
    if (threadMode === 'worker') {
      // The worker composes the simulation while the page reads the assets (below).
      remoteStart = startedWorker(startWorker, o.readWorker, timings, () => onProgress('behaviors', 0, 0));
      if (remoteStart === null) {
        threadMode = 'single';
        threadReason = 'the browser refused to start the worker: single thread';
      }
    }

    // The start scenes' assets, read at most 8 at a time and re-hashed to their rows before the
    // game composes (the adapter never receives unverified bytes); the others when they are asked for.
    try {
      const startRows = startSceneAssets({
        ...assetSourcesOf(manifest),
        entities: snapshot.scene.entities,
        ...(manifest.scenes !== undefined ? { startSceneIds: manifest.scenes.filter((r) => r.start).map((r) => r.sceneId) } : {}),
        ...(environment !== undefined ? { environment } : {}),
      });
      timings?.begin('assets');
      // Held until the start scenes' models, textures and sounds took what they need (below).
      await assetReader.preload(startRows, (loaded, total) => onProgress('assets', loaded, total), START_HOLDER);
      timings?.end('assets', `${startRows.length} of ${manifest.assets.length}`);
      timings?.count('startAssetReads', startRows.length);
      timings?.count('startAssetBytes', startRows.reduce((n, r) => n + r.sourceByteLength, 0));
    } catch (e) {
      void remoteStart?.then((r) => r.dispose(), () => undefined);
      remoteStart = null;
      throw e instanceof AssetReadError ? new GamePageError('asset_source_invalid', 'assets', e.message) : e;
    }
    // The splines' made data for the simulation (their meshes' and pieces' colliders), read before it starts.
    const splineBlobs = new PageSplineBlobs(readBuffer ?? null);
    await splineBlobs.preload(snapshot.scene.entities);
    const models = buildModelsBlock(manifest, snapshot, assetReader, o.read, content);

    let remote: RemoteSimulation | null = null;
    if (remoteStart !== null) {
      try {
        remote = await remoteStart;
      } catch (e) {
        threadMode = 'single';
        threadReason = `the worker could not start (${e instanceof Error ? e.message : String(e)}): single thread`;
      }
    }
    console.info(threadingLogLine(threadMode, threadReason, remote?.transport ?? null, isolated));
    const started = remote;
    // Until the host owns it (its runtime is the mirror, disposed with the host): released on failure.
    if (started !== null) releases.push(() => void started.dispose());

    // The physics port in single-thread mode (in worker mode the worker has its own).
    let physics: PhysicsPort3D | undefined;
    if (remote === null && physicsConfig !== null) {
      timings?.begin('physics');
      // The backend is a separate script, loaded only for a game with physics.
      const backend = await loadPhysics3D(o.physics3dUrl);
      const init = await backend.createPhysicsPort3D(physicsConfig as never);
      if (!init.ok) throw new GamePageError('play_content_not_ready', 'manifest', `physics init failed: ${init.error.code}`);
      const p = init.port as PhysicsPort3D;
      physics = p;
      releases.push(() => p.dispose());
    }
    if (physics !== undefined) timings?.end('physics');

    // The input exercise's relay: frames replace the physical input step by step; its UI edges and clicks are applied at the next host frames.
    const relay = o.relay === true ? new RelayActionSource(browserInput) : null;
    const relayEdges = new RelayUiEdges();
    const relayActs: RelayPageAct[] = [];
    const hostRef: { current: GameHost | null } = { current: null };
    const notice = pageNotice(o, hostRef, voxels?.draws, releases);
    const accessRef: { current: SimAccess | null } = { current: null };
    const input: GameHostConfig['input'] = relay === null ? browserInput : relayedInput(relay, browserInput, { acts: relayActs, edges: relayEdges, host: hostRef, access: accessRef, problem: o.onProblem, configured: (c) => (inputConfigNow = c) });
    // The project's sound voice count (absent: 8).
    // Each audio file is read by its load type when something needs it (see audio-loading.ts).
    const audioFiles = pageAudio({ catalog: content.catalog, bytes: (assetId, version) => assetReader.bytes(assetId, version), ...(o.assetUrl !== undefined ? { assetUrl: o.assetUrl } : {}) });
    const mediaElements = browserMediaElementFactory();
    const audio = createGameAudioOwner({
      contextFactory: browserContextFactory() ?? undefined,
      resources,
      source: (assetId) => audioFiles.source(assetId),
      ...(mediaElements !== null ? { createMediaElement: mediaElements } : {}),
      ...(settings.audio_voices !== undefined ? { maxVoices: settings.audio_voices } : {}),
      ...(o.onProblem !== undefined ? { onProblem: o.onProblem } : {}),
    });
    releases.push(() => void audio.dispose());
    const assetPathsById: Record<string, string> = Object.fromEntries(manifest.assets.map((asset) => [asset.assetId, asset.path]));

    // The project's compiled behaviors; in worker mode the worker links them.
    if (remote === null && behaviorRows.length > 0) timings?.begin('behaviors');
    const behaviorModules = remote !== null ? [] : await linkBehaviorModules(behaviorRows, enginePins, (path) => import(/* @vite-ignore */ o.scriptUrl(path)));
    if (remote === null && behaviorRows.length > 0) timings?.end('behaviors');
    const pageTextures = pageTextureLoader(assetReader, content.catalog, textureStreamer);
    const config: GameHostConfig = {
      snapshot,
      settings,
      behaviorModules,
      modules: moduleIds,
      moduleSpecs: o.moduleSpecs,
      ...(physics !== undefined ? { physics } : {}),
      ...(remote !== null ? { runtimeFactory: remote.runtimeFactory } : voxels !== null ? { voxels: voxels.single() } : {}), ...(remote === null && o.net !== undefined ? { net: new NetHost(o.net, linkTransport(socketTransport(), o.net.link)) } : {}), ...(o.system !== undefined ? { system: o.system } : {}), ...(o.canQuit === true ? { canQuit: true } : {}),
      adapter: (runtime) => {
        const a = createSceneAdapter(o.canvas, {
          runtime,
          snapshot,
          ...(o.meshWorkerUrl !== undefined ? { meshWorkerUrl: o.meshWorkerUrl } : {}),
          resources,
          // The page's ?renderer= flag, else the project's render_backend setting.
          // GPU timestamps for the perf harness, the stats overlay and dynamic resolution (a project's, or a player's field that may turn it on).
          renderer: { ...resolveRendererPreference({ url: pageSearch(), setting: settings.render_backend }), onChange: (info) => (notice.renderer(info), voxels?.renderer(info.state)), depthBuffer: depthBufferOf(settings), trackTimestamp: o.measureGpu === true || statsOverlayModeOf(settings) !== 'off' || renderSettings.dynamicResolution || pinnedRender.dynamicResolution === true || qualityLevels.some((l) => l.dynamicResolution === true) || manifest.saveSchema?.settings?.some((f) => f.engine === 'dynamicResolution') === true },
          // The project's AO kind, render scale, dynamic resolution and sharp pixels (the quality level's, then a player's
          // settings fields apply over them), the page's ?ao=, ?renderScale=, ?dynamicResolution=, ?sharpPixels= (over all of them),
          // ?upscale=bilinear and ?slowFrames= diagnostics, and the pacing both ways: the frame budget from the cap the
          // frames are paced by (a page pin included, never under the display's refresh), what the GPU needs back to it.
          render: { ...ownRenderSettingsOf(settings), pinned: pinnedRender, upscale: upscaleFilterFromUrl(pageSearch()), slowFramesMs: slowFramesFromUrl(pageSearch()), pacing: (gpu) => host.runtime?.framePacing?.(gpu) },
          // The page's ?quality= pins a level (a diagnostic comparison).
          qualityPinned: pinnedQuality,
          // Repeated objects, characters' parts from the palette pool and instance sets of one model drawn shared, sets in the static shadow map, unless the page says ?batching=off, ?skinBatching=off, ?shareRows=off or ?setShadows=dynamic (diagnostic comparisons).
          batching: pageFlagOn(pageSearch(), BATCHING_URL_PARAM), skinBatching: pageFlagOn(pageSearch(), SKIN_BATCHING_URL_PARAM), shareRows: pageFlagOn(pageSearch(), SHARE_ROWS_URL_PARAM), staticSets: new URLSearchParams(pageSearch()).get(SET_SHADOWS_URL_PARAM) !== 'dynamic',
          // The scatter rules' copies drawn unless the page says ?scatter=off (a diagnostic comparison).
          scatter: pageFlagOn(pageSearch(), SCATTER_URL_PARAM),
          splines: pageFlagOn(pageSearch(), SPLINES_URL_PARAM),
          // Occlusion culling on the setting's path unless the page pins one (?occlusion=off|hiz|pyramid, a diagnostic comparison).
          occlusion: occlusionFromUrl(pageSearch()),
          occlusionPyramid: occlusionPyramidFromUrl(pageSearch()), lateCopies: lateCopiesFromUrl(pageSearch()), rowMerge: rowMergeFromUrl(pageSearch()), poseSkip: poseSkipFromUrl(pageSearch()), springs: pageFlagOn(pageSearch(), SPRINGS_URL_PARAM),
          ...(o.onProblem !== undefined ? { occlusionProblem: o.onProblem, textureUnitProblem: o.onProblem, gpuErrorProblem: o.onProblem, impostorProblem: o.onProblem, partProblem: o.onProblem } : {}),
          ...(readBuffer !== undefined ? { resolveBuffer: readBuffer } : {}),
          // The project's LOD bias and hysteresis.
          lod: lodTuningOf(settings),
          // Static objects merged at load unless the page says ?merging=off (a diagnostic comparison); a scene that joins or leaves the loaded ones does so over frames.
          merging: pageFlagOn(pageSearch(), MERGING_URL_PARAM) ? 'load' : 'off', slicedScenes: true,
          // The sun's static casters cached in their own shadow map unless the page says ?shadowcache=off (a diagnostic comparison).
          shadowCache: pageFlagOn(pageSearch(), SHADOW_CACHE_URL_PARAM), staticShift: staticShiftFromUrl(pageSearch()),
          // Projected decals drawn unless the page says ?decals=off (a diagnostic comparison).
          projectedDecals: pageFlagOn(pageSearch(), DECALS_URL_PARAM) && (o.onProblem !== undefined ? { onProblem: o.onProblem } : true),
          // Clipped decals too.
          clippedDecals: pageFlagOn(pageSearch(), DECALS_URL_PARAM),
          // Vertex paint drawn unless the page says ?paint=off (a diagnostic comparison).
          vertexPaint: pageFlagOn(pageSearch(), PAINT_URL_PARAM) && (o.onProblem !== undefined ? { onProblem: o.onProblem } : true),
          // See-through as the project sets it (scripts change it through the view); ?seethrough=on|off pins it (a look and cost comparison).
          // With the setting on the mask is built at load (a script turning it off and on rebuilds nothing); off, nothing is built
          // and a script that turns it on anyway rebuilds every program then (reported).
          seeThrough: ((on, cut, st) => ({ settings: st, prebuild: st.enabled, ...(on !== null ? { pinned: on } : {}), ...(cut !== null ? { pinnedCut: cut } : {}), ...(voxels !== null ? { rooms: voxels.rooms } : {}), ...(o.onProblem !== undefined ? { onProblem: o.onProblem } : {}) }))(seeThroughFromUrl(pageSearch()), seeThroughCutFromUrl(pageSearch()), seeThroughSettingsOfProject(settings)), ...(voxels !== null ? { voxelLevels: drawnLevelsOf(voxels.draws, pageCoverTints(manifest, assetReader, content.catalog)) } : {}),
          // The first frame, slow frames and scene attaches for the start timings; the first ends the voxel workers' wait.
          onFrameDrawn: (f: FrameDrawnInfo) => (notice.drawn(), voxels?.presented(), timings?.frame(f)),
          // A model's extracted images draw from their texture assets, streamed like a material's.
          ...(models !== null ? { models: { ...models, loadTexture: pageTextures }, modelsLoader: loader() } : {}),
          ...materialsOptionOf(manifest, environment, catalog0 !== null ? { start: firstStart ?? null, look: (sceneId) => sceneLooks.get(sceneId) ?? null } : null, pageTextures, textureStreamer, pageAssetBytes(assetReader, content.catalog), o.onProblem),
          textureStreamer,
          // The visual effects (textures and models from the verified bytes).
          ...pageEffectsOption(manifest, environment?.wind ?? null, content.catalog, assetReader, loader, o.onProblem),
        });
        adapterRef.current = withNearLight(a, voxels?.draws ?? null);
        return (voxels?.adapterReady(), adapterRef.current);
      },
      input,
      audio,
      // A declared asset (a sound, a glyph, a UI image) through the checked reader; other paths as they are.
      readArtifact: (path) => assetReader.bytesAt(path) ?? o.read(path),
      ...(catalog !== null ? { loadScene: catalog.loadScene } : {}),
      ...(scenes !== null ? { scenes } : {}),
      container: o.container,
      buildId: manifest.buildId,
      resources,
      // Scripts' loads by id, address or label (`ctx.assets`).
      textureStreaming: () => ({ ...textureStreamer.observe(), embedded: resources.embeddedTextures(EMBEDDED_TEXTURES_LISTED) }),
      loadAssets: pageAssetLoader({ manifest, catalog: content.catalog, reader: assetReader, resources, adapter: () => adapterRef.current }),
      assetPaths: assetPathsById,
      ...(manifest.shell !== undefined ? { shell: manifest.shell } : {}),
      inputConfig: structuredClone(manifest.input ?? defaultInputOf(startPlaneOf(manifest.scenes))) as unknown as NonNullable<GameHostConfig['inputConfig']>,
      setQuality: (level) => adapterRef.current?.setQuality?.(level) ?? false,
      // The game shell's quality setting steps through the project's levels.
      qualityLevels: { ids: qualityLevels.map((l) => l.id), start: qualityLevelOf(qualityLevels, pinnedQuality ?? manifest.environment?.quality).id, now: () => adapterRef.current?.qualityLevel?.() ?? qualityLevelOf(qualityLevels, pinnedQuality ?? manifest.environment?.quality).id },
      // The player's settings in this browser's localStorage, and project save slots in its IndexedDB.
      ...(browserSaveStorage() !== null ? { saveStorage: browserSaveStorage()!, saveNamespace: o.saveNamespace } : {}),
      // Without IndexedDB every save is refused as storage_unavailable (the game can say so) rather than kept for the page's life.
      projectSaveBackend: browserProjectSaveBackend() ?? unavailableProjectSaveBackend('this browser gives the page no IndexedDB'),
      ...(browserDeviceStorage() !== undefined ? { deviceStorage: browserDeviceStorage()! } : {}),
      assetKinds: Object.fromEntries(manifest.assets.map((r) => [r.assetId, r.kind])),
      // An asset the rows above do not name (a portrait, say): its catalog shard, read when it is asked for.
      lookupAsset: (assetId) => content.catalog.lookup(assetId).then((r) => (r === undefined ? undefined : { path: r.path, kind: r.kind })),
      // The audio files each scene and the project-wide blocks name, read ahead by their preload setting.
      sceneAudio: (sceneId) => audioFiles.sceneAudio(sceneId),
      projectAudio: () => audioFiles.projectAudio(),
      // How audio sources are heard (the audio_spatial setting; unset: by the side-view distance when the game starts on a scene's plane, else panned).
      audioSpatial: audioSpatialOf(settings, startPlaneOf(manifest.scenes)),
      ...(o.debugConsole ? { debugConsole: true } : {}), focusGame: () => o.canvas.focus(), onPictureFailed: (reason) => notice.failed(reason),
      ...(o.onProblem !== undefined ? { onProblem: o.onProblem } : {}),
      ...(startVariables !== undefined ? { variables: startVariables } : {}),
      ...(o.start?.options !== undefined ? { start: o.start.options } : {}),
      // The project UI documents and themes (the host draws them).
      ...(uiDocs !== undefined && uiDocs.length > 0 ? { ui: { documents: uiDocs, ...(manifest.uiThemes !== undefined ? { themes: manifest.uiThemes } : {}) } } : {}),
    };
    const host = (hostRef.current = createGameHost(config));
    // Sound starts at the game's start where the browser allows it (the editor's Play click), else on the player's
    // first click, tap or key that it accepts.
    const autoplay = (globalThis.navigator as { getAutoplayPolicy?: (kind: 'audiocontext') => AutoplayPolicy } | undefined)?.getAutoplayPolicy;
    releases.push(startAudioUnlock(audio, globalThis.addEventListener !== undefined ? (globalThis as unknown as AudioUnlockTarget) : undefined, autoplay !== undefined ? () => autoplay.call(globalThis.navigator, 'audiocontext') : undefined));
    releases.push(() => host.dispose());
    timings?.begin('mount');
    const mount = host.mount();
    timings?.end('mount');
    onProgress('runtime', 0, 0);
    if (!mount.ok) throw new GamePageError('play_content_not_ready', 'manifest', `host mount failed: ${JSON.stringify(mount.error)}`);
    // The simulation's spline colliders: the made data decoded so far, then each as it arrives (a scene loaded later).
    const simulation = host.runtime;
    if (simulation?.addSplineData !== undefined) releases.push(splineBlobs.feed((b) => simulation.addSplineData!(b)));
    pacePageFlags(host.runtime, pageSearch());
    // A scene is prepared (assets read, models parsed, textures decoded) before the simulation gets it.
    scenes?.setPrepare(
      pageScenePreparation({
        adapter: () => adapterRef.current,
        // Its splines' made data before the simulation gets it (their colliders on its first step there).
        splines: (entities) => splineBlobs.preload(entities),
        reader: assetReader,
        catalog: content.catalog,
        resources,
        sources: assetSourcesOf(manifest),
      }),
    );
    // A project save slot's picture (a data URL) for the page — a game's load screen, tests.
    (globalThis as { __thirdlightSaveThumbnail?: (slot: number) => Promise<string | null> }).__thirdlightSaveThumbnail = (slot: number) => host.projectSaves?.thumbnail(slot) ?? Promise.resolve(null);

    // The models settle.
    const adapterNow = adapterRef.current as SceneAdapter | null;
    if (models !== null && adapterNow !== null && o.waitForModels === true) {
      timings?.begin('models');
      // Every model prepared is progress (a project with many large models keeps its start alive).
      let prepared = -1;
      const watch = setInterval(() => {
        const m = adapterNow.diagnostics();
        const c = m.ok ? m.diagnostics.models : undefined;
        if (c === undefined) return;
        const done = c.assets - c.pending;
        if (done !== prepared) {
          prepared = done;
          onProgress('runtime', 0, 0);
        }
      }, 250);
      const settle = await adapterNow.modelsSettled?.().finally(() => clearInterval(watch));
      timings?.end('models');
      if (settle === undefined || settle.ok === false) {
        const code = settle?.code ?? 'models_config_invalid';
        throw new GamePageError(code, 'assets', `the model prepare hard-failed (${code}): ${settle?.message ?? 'no settle result'}`);
      }
    } else if (models !== null && adapterNow !== null) {
      // The prepares run while the game plays and never block it.
      void adapterNow
        .modelsSettled?.()
        .then((settle) => {
          if (settle !== undefined && !settle.ok) o.onModelsFailed?.(settle.code ?? 'models_config_invalid');
        })
        .catch(() => undefined);
    }

    // The start's bytes are let go once the renderer draws and the models settled: what the
    // start scenes use has taken its own holds by then (a decoder that did not is read again).
    releaseStartWhenDrawn(adapterNow, models !== null, assetReader);
    const obs = host.observe();
    const identity = {
      snapshotId: String((snapshot as unknown as { snapshotId?: string }).snapshotId ?? ''),
      revision: Number((snapshot as unknown as { revision?: number }).revision ?? 0),
      buildId: manifest.buildId,
      contentDigest: manifest.contentDigest,
      stepIndex: obs.ok ? obs.observation.stepIndex : 0,
    };
    const stepHz = fixedStepHzOf(settings);
    let access: SimAccess | null = null;
    if (relay !== null) {
      access = remote !== null ? remote.access : createLocalSimAccess({ runtime: host.runtime, relay, ...(physics !== undefined ? { physics: physics as never } : {}), stepHz });
      accessRef.current = access;
      access.relayPadStyle(relay.padStyle);
      // The input exercise's page side: the UI hit targets and where its UI edges and clicks go.
      access.setRelayPage({
        targets: () => host.uiHitTargets?.() ?? [],
        effect: relayEffectSink(relayActs, relayEdges, browserInput),
      });
    }
    return {
      host,
      access,
      inputConfig: () => inputConfigNow,
      threading: {
        mode: threadMode,
        reason: threadReason,
        transport: remote?.transport ?? null,
        isolated,
        get pipeline() {
          return remote?.pipeline() ?? null;
        },
      },
      framePacing: () => host.runtime?.framePacing?.() ?? null,
      adapter: adapterRef.current,
      identity,
      stepHz,
      assetReads: () => assetReader.stats(),
      catalogReads: () => content.catalog.stats(),
      resources: () => {
        // The host's view adds the scripts' handles (open, and those a run ended without releasing).
        const o = host.observe();
        return o.ok && o.observation.resources !== undefined ? o.observation.resources : resources.observe();
      },
      audio: () => audio.report?.() ?? null,
      withOverlay: (frame) => composeOverlay({ container: o.container as unknown as HTMLElement, canvas: o.canvas, frame, fontCss: () => host.uiFontRules?.() ?? Promise.resolve('') }),
      // The host disposes its runtime (in worker mode the mirror, which ends the worker);
      // then the physics port, the audio owner, the input and the page listeners; the resources last.
      dispose: () => releaseAll(),
      disposeAndWait: () => (releaseAll(), remote?.dispose() ?? Promise.resolve()),
      voxelsChanged: (c) => voxels?.changed(c),
    };
  } catch (e) {
    releaseAll();
    void remoteStart?.then((r) => r.dispose(), () => undefined);
    throw e;
  }
}
