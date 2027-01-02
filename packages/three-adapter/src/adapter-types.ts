/**
 * The scene adapter's public shapes: its options, its diagnostics block and
 * the adapter surface itself (`createSceneAdapter` in adapter.ts builds it).
 */
import type { SurfaceLightDiagnostics } from './adapter-surface-light';
import type { DecalPagesObservation } from './decal-pages';
import type { DecalProjectorsObservation } from './decal-projectors';
import type * as THREE from 'three';
import type { Runtime, RuntimeSnapshot, EnvironmentBlendView, ResourceManager, ProgramsState } from '@thirdlight/runtime';
import type { ProgramWarmerStats, WarmDraw } from './program-warmer';
import type { ProgramsAfterReadyReading } from './programs-after-ready';
import type { DrawnQualityLevel, GraphicsChoices, LightingTier } from '@thirdlight/project-model';
import type { MaterialFunctionLike } from './material-graph';
import type { MaterialDefLike, MaterialLibrary, WindLike } from './material-library';
import type { LightingBakeLike } from './lightmaps';
import type { EnvironmentLayerLike, EnvironmentLike, QualityLevel } from './environment';
import type { BuiltInstanceSet, InstanceSetStats } from './instancing';
import type { ViewCullDiagnostics } from './view-cull';
import type { RuntimeMaterialsDiagnostics } from './runtime-materials';
import type { RenderControlDiagnostics, RenderControlOptions, RenderSettingsLike } from './render-control';
import type { QualityDiagnostics } from './quality-control';
import type { AdapterError } from './errors';
import type { ScreenshotResult } from './capture';
import type { RenderedNodePose } from './animator-player';
import type { ModelsSettledResult, SceneAdapterModels, SceneAdapterModelsDiagnostics } from './models';
import type { GlbLoaderPort } from './visual';
import type { ShadowReason } from './lighting';
import type { ProbeGridsObservation } from './probe-grids';
import type { SurfaceCacheHostDiagnostics } from './surface-cache-host';
import type { ProbeLighting } from './probe-lighting';
import type { CachedShadowCounts } from './cached-shadow';
import type { EffectDefLike, EffectsDiagnostics, EffectsPlayerOptions } from './effects-player';
import type { AutoBatcherDiagnostics } from './batching';
import type { SceneGraphCounts } from './render-graph';
import type { SharedEncoderCounts } from './shared-encoder';
import type { TextureStreamer, TextureStreamingObservation } from './texture-streaming';
import type { AnyRenderer, RendererFactoryDeps, RendererInfo, RendererMemoryCounts, RendererPreference, RendererPreferenceSource } from './renderer-factory';

/**
 * What the adapter reads from whatever drives the world: a running game's
 * runtime, or an editing host's authored scene (the editor's Scene view),
 * which answers the same calls without a simulation. Everything the adapter
 * reads beyond these is optional (cast where read).
 */
export type SceneRuntime = Pick<Runtime, 'getInterpolatedState'> & Partial<Pick<Runtime, 'getDiagnostics' | 'forEachInterpolated' | 'forEachMoved' | 'readInterpolated' | 'sceneSet' | 'hiddenEntities' | 'entityLooks' | 'readCameraView' | 'writtenVisuals' | 'isPaused' | 'drawnSeconds'>>;

/** The runtime instance driving this scene (frame source + camera). */
export interface SceneAdapterOptions {
  runtime: SceneRuntime;
  /**
   * The view's worker script (`mesh-worker-script.ts` bundled): ground cover,
   * scatter sets and clipped decals are made and saved lighting is read off
   * the frame. Absent (or it fails to load): on the page.
   */
  meshWorkerUrl?: string;
  /**
   * A build's or the project's binary buffer by digest (splines' made data,
   * instance buffers; the game page's verified `manifest.buffers`, the
   * editor's content route).
   * Absent: the models' `resolveBuffer`, if any.
   */
  resolveBuffer?: (digest: string) => Promise<ArrayBuffer>;
  /** Draw the scatter rules' copies (default true; false: none, a diagnostic comparison). */
  scatter?: boolean;
  /** Keep the surface cache resident round the view (default true; false: none, a diagnostic comparison). */
  surfaceCache?: boolean;
  /** Draw what splines make, their meshes and pieces (default true; false: none, a diagnostic comparison). */
  splines?: boolean;
  /** The occlusion culling path the page pins (`?occlusion=`, a diagnostic comparison; absent or null: the setting's). */
  occlusion?: import('@thirdlight/runtime').OcclusionPath | null;
  /** The depth pyramid level drawn over the frame (`?occlusion=pyramid`; absent or null: the picture). */
  occlusionPyramid?: number | null;
  /** How the copies the depth pyramid admits late are drawn (`?lateCopies=same|tight`, a diagnostic comparison; absent: a frame late). */
  lateCopies?: import('./occlusion-instances-rule').LateCopies;
  /** Whether copy rows merge via `indirect-first-instance` when supported (`?rowMerge=off`: false; default true). */
  rowMerge?: boolean;
  /** Skip the poses of characters no view or shadow draws this frame (default true; `?poseSkip=off`: false, a diagnostic comparison). */
  poseSkip?: boolean;
  /** Swing the spring joints of posed characters and of what hangs (default true; `?springs=off`: false, a diagnostic comparison). */
  springs?: boolean;
  /** A problem for the game's author from occlusion culling (its setting on a renderer that cannot cull), once. */
  occlusionProblem?: (code: string, message: string) => void;
  /** A problem for the game's author from the GPU: work it refused (an uncaptured WebGPU error), once a message. */
  gpuErrorProblem?: (code: string, message: string) => void;
  /** A problem for the game's author from plants' impostors: a model whose atlas passes the level's budget (its far copies keep its last level), once a model. */
  impostorProblem?: (code: string, message: string) => void;
  /** A problem for the game's author from a material whose shader samples more textures than the GPU allows (it draws a plain fallback), once a material. */
  textureUnitProblem?: (code: string, message: string) => void;
  /** A problem for the game's author from a part a character could not wear (bones its rig lacks, binds that do not fit), once a part. */
  partProblem?: (code: string, message: string) => void;
  /**
   * Something the next frame would draw differently arrived on its own (a
   * model, an instance set, a cookie): a host that draws on demand draws again.
   */
  onChange?: () => void;
  /** The scene's background where no sky is drawn (absent: the clear colour, black). */
  background?: number;
  /** The runtime snapshot the runtime was instantiated from (read-only scene source). */
  snapshot: RuntimeSnapshot;
  /** Renderer antialiasing (default true). */
  antialias?: boolean;
  /**
   * The page's resource manager: the models, textures, clips, environment
   * maps and effect models this adapter loads are held there and freed when
   * no one holds them (the page settles it after each frame). Absent: a
   * manager of the adapter's own.
   */
  resources?: ResourceManager;
  /**
   * The page's texture streamer (streamed KTX2 textures come from it
   * through the texture decoder): before each frame it is told what the
   * camera sees, and it loads and drops mip levels inside its budget.
   */
  textureStreamer?: TextureStreamer;
  /** The injected model surface — the
   *  resolved model-asset rows, the committed per-`modelAnimation`-entity
   *  mappings and the wrapper's verified-bytes resolver. Absent ⇒ no
   *  model realization at all (byte-stable). Requires
   *  `modelsLoader` and a v3 snapshot (fail-fast `models_config_invalid`). */
  models?: SceneAdapterModels;
  /** The injected GLB loader port (the wrapper builds it from
   *  the `@thirdlight/three-adapter/gltf-loader` subpath; the root subpath
   *  stays loader-free). Required iff `models` is present. */
  modelsLoader?: GlbLoaderPort;
  /**
   * Project materials (the manifest's), the wind, and the texture
   * decoder (bytes come from the wrapper's verified content). Absent: files
   * and boxes keep their own materials.
   */
  materials?: {
    /** A library the host owns and keeps current (the editor's, which its panels share): used instead of one made from `defs`, never disposed here. */
    readonly library?: MaterialLibrary;
    readonly defs: readonly MaterialDefLike[];
    /** The material functions graph materials call (the manifest's). */
    readonly functions?: readonly MaterialFunctionLike[];
    readonly wind: WindLike | null;
    readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
    /** The texture assets a material draws with (a swapped material is loaded before it shows; absent: none waited for). */
    readonly textureRefs?: (materialId: string) => readonly string[];
  };
  /**
   * Sky, fog, fog volumes and post-processing (the manifest's
   * environment). Absent: the scene renders as before.
   */
  environment?: {
    readonly value: EnvironmentLike;
    readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
    /**
     * Each scene's look (sky, fog, post, wind) over `value` (the project's
     * quality and presets): the active scene's is drawn — `start` until the
     * runtime's environment view names another — and a change of active scene
     * blends the two looks by the view's share. `look` answers for the scenes
     * read so far (a scene's look arrives with its document).
     */
    readonly scenes?: { readonly start: string | null; look(sceneId: string): EnvironmentLayerLike | null };
  };
  /**
   * The texture decoder for spot light cookies (bytes from the
   * wrapper's verified content). Absent: the materials' or the environment's
   * decoder, else cookies are not drawn.
   */
  lights?: {
    readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
  };
  /** The scenes' bakes (lightmaps; the manifest's `lighting`). */
  lighting?: {
    readonly bakes: Readonly<Record<string, LightingBakeLike>>;
    readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
    /** An asset's verified bytes, as stored (the probe tiles' files are data, not images to decode); rejects with why not. Absent: no probe grids. */
    readonly loadBytes?: (assetId: string) => Promise<Uint8Array>;
    /** A problem for the game's author (probe tiles left out by the probe memory budget, a tile that failed to load), once per kind. */
    readonly onProblem?: (code: string, message: string) => void;
  };
  /**
   * Which renderer backend to use and where that choice came
   * from (the page's `?renderer=` flag, the project's `render_backend`
   * setting, or the default — see `resolveRendererPreference`). Absent: the
   * default (`auto`: WebGPU where it starts, else WebGL 2).
   */
  renderer?: {
    readonly preference: RendererPreference;
    readonly source: RendererPreferenceSource;
    /** The depth buffer (the project's `depth_buffer` setting; absent: standard). */
    readonly depthBuffer?: 'standard' | 'logarithmic' | 'reversed';
    /** Record GPU timestamp queries for `takeGpuTime` (used where the device has them). */
    readonly trackTimestamp?: boolean;
    /** Tests only: stubbed renderer constructors and WebGPU probe. */
    readonly deps?: Partial<RendererFactoryDeps>;
    /** Told on every renderer state change (initialising, ready, lost, rebuilt, failed): a host showing it. */
    readonly onChange?: (info: RendererInfo) => void;
  };
  /** The game's list of GPU programs to compile ahead, and where what it lacks is kept (absent: only what this page makes is known). */
  programs?: import('./program-list').ProgramListPort;
  /** The project's sprite sheets and their images (absent: sprites are not drawn). */
  sprites?: import('./sprite-sheets').SpritesOption;
  /**
   * The game's visual effects (the manifest's `effects`). The
   * adapter plays `effect` components (play on start; their signals) and the
   * runtime's effect requests (scripts, gameplay hooks) — on the WebGPU
   * compute executor when the renderer draws on WebGPU, else on the CPU
   * executor. Absent: effects are not drawn.
   */
  /** The project's LOD bias and hysteresis (`lod_bias`, `lod_hysteresis`; absent: the defaults). */
  lod?: { readonly bias?: number; readonly hysteresis?: number };
  /**
   * The render settings: ambient occlusion kind, render scale, dynamic
   * resolution and sharp pixels (the project's `ambient_occlusion`,
   * `render_scale`, `dynamic_resolution`, `sharp_pixels`; absent: SSAO, scale
   * 1, off, off) and their page diagnostics (`render-control.ts`). The
   * editor's Scene view gives no scale: it draws at full resolution.
   */
  render?: RenderControlOptions;
  /** A quality level pinned over a player's choice and the project's (the page's `?quality=`, a diagnostic comparison; absent: none). */
  qualityPinned?: QualityLevel | null;
  /**
   * Draw repeated objects (boxes, model pieces with the same
   * geometry, material and shadow flags) instanced (default true). Off: one
   * draw per object, as before (tests compare the two).
   */
  batching?: boolean;
  /**
   * Characters wearing parts drawn instanced from one palette pool (with
   * `batching` on; default true). Off: each skinned mesh draws alone, as
   * before (`?skinBatching=off`, a diagnostic comparison).
   */
  skinBatching?: boolean;
  /**
   * Instance sets of one model with nothing of their own drawn through the model's shared draws (default true). Off:
   * each set draws its own rows, as before (`?shareRows=off`, a diagnostic comparison).
   */
  shareRows?: boolean;
  /**
   * Instance sets cast into the key light's cached static shadow map unless they move (default true). Off: a set casts
   * there only when its entity is marked static, as before (`?setShadows=dynamic`, a diagnostic comparison).
   */
  staticSets?: boolean;
  /**
   * Static batching (with `batching` on): the meshes of static objects drawn
   * alone merged per material and world cell (`static-merge.ts`). `load`
   * (default: Play, the export) builds them before the frame is drawn;
   * `background` (the editor) within a time budget per frame, the objects
   * drawn alone until it is ready; `off` merges nothing (tests compare).
   */
  merging?: 'load' | 'background' | 'off';
  /**
   * A scene that joins or leaves the loaded ones while frames present is
   * realized or let go a few objects a frame (`adapter-scenes.ts`), and all
   * the page spreads over frames shares what each has left for it (the frame
   * arbiter's `grant`): a running game. Absent: at once, in the next sync,
   * for a host that reads what it just loaded (the editor's Scene view).
   */
  slicedScenes?: boolean;
  /**
   * Projected decals (`decal` components in `projected` mode) laid over the
   * lit surfaces under them (`decal-projectors.ts`; default true). False:
   * none drawn (`?decals=off`: their cost, by comparison). With `onProblem`:
   * drawn, and a cell over the overlap budget is reported (`decal_overlap`).
   */
  projectedDecals?: boolean | { readonly onProblem?: (code: string, message: string) => void };
  /**
   * Clipped decals (`decal` components in `clipped` mode): a mesh clipped
   * from the surfaces under each at load and when they change, on the
   * generator workers, kept by key (`clipped-decals.ts`; default true). False:
   * none drawn (`?decals=off`).
   */
  clippedDecals?: boolean;
  /**
   * Vertex paint (`vertexPaint`, an instance set's `paint`) drawn on models,
   * instance copies and generated meshes (`vertex-paint-draw.ts`; default
   * true). False: none drawn (`?paint=off`, a diagnostic comparison). With
   * `onProblem`: drawn, and a set or batch whose painted copies pass the
   * GPU's largest texture is reported (`vertex_paint_overflow`).
   */
  vertexPaint?: boolean | { readonly onProblem?: (code: string, message: string) => void };
  /**
   * See-through round the subjects (`see-through.ts`): the project's
   * settings (absent: the defaults, off) and where more subjects than a view
   * draws are reported (`see_through_subjects`). Off and never on, the
   * renderer builds and draws exactly as without it, unless `prebuild`: then
   * its programs carry the mask from the first frame (skipped while nothing
   * fades), so turning it on later rebuilds nothing; the host turns it on or changes it with
   * `seeThrough().set(…)`, and the game's scripts through the runtime's view
   * (`ctx.camera.setSeeThrough`, which then stands over the host's).
   * `pinned`: on or off whatever the project, the host or a script says (a
   * page's `?seethrough=on|off`, a look and cost comparison); `pinnedCut`:
   * cut-away on or off whatever the camera says (`?seethrough=cutaway`).
   * `rooms`: where the rooms the subjects stand in come from (a page's voxel
   * worlds): their shells thin, or are cut away, round the subjects.
   */
  seeThrough?: { readonly settings?: Partial<import('@thirdlight/runtime').SeeThroughSettings>; readonly pinned?: boolean; readonly pinnedCut?: boolean; readonly prebuild?: boolean; readonly rooms?: import('./see-through').SeeThroughRooms; readonly onProblem?: (code: string, message: string) => void };
  /**
   * The key light's shadow as a cached static map (static casters, drawn
   * only when they change) with a dynamic map on top (`cached-shadow.ts`;
   * default true). False: every caster drawn into one map every frame (tests
   * compare the two).
   */
  shadowCache?: boolean;
  /** Whether a step of the cached static shadow map shifts the previous target (`?staticShift=off|check`; default `'on'`). */
  staticShift?: import('./cached-shadow-shift').StaticShiftMode;
  /**
   * The levels the page draws its voxel worlds at (the batches' one mask, `VoxelWorldDraws.drawnLevelAt`): where a
   * stamped model or large plant draws instead of its cells. Absent: none known, each is cut at its world's detail ring
   * round the camera.
   */
  voxelLevels?: import('./stamped-draw-cut').VoxelDrawnLevels;
  /**
   * Called after each drawn frame, with the scenes that frame
   * attached (loaded scenes realized in it). The page's start and scene-load
   * timings read it; absent: nothing is called.
   */
  onFrameDrawn?: (info: FrameDrawnInfo) => void;
  effects?: {
    readonly defs: readonly EffectDefLike[];
    readonly wind?: EffectsPlayerOptions['wind'];
    readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
    /** A model asset's scene (mesh particles, mesh-surface shapes). */
    readonly loadModel?: (assetId: string) => Promise<THREE.Object3D | null>;
  };
}

/**
 * The longest a present waits for its precompile (ms). A
 * device that never answers must not hold the picture: past it the frame is
 * drawn and builds what is left itself.
 */
export const PRECOMPILE_WAIT_MS = 20_000;

/**
 * The longest a present waits for a precompile that has stopped moving (ms
 * since an object last finished building). A pipeline that fails to build
 * leaves three's compileAsync unsettled; the picture must not wait out
 * PRECOMPILE_WAIT_MS for it.
 */
export const PRECOMPILE_STALL_MS = 3_000;

/**
 * How long after a start's own programs are there the first picture still waits for what else is handed over kept from
 * the frames (ms): what came while they were built (the player's character) is in it, and content that goes on
 * streaming in does not put it off.
 */
export const FIRST_PICTURE_LATE_MS = 1_000;

/**
 * The present's hold a quality change aims at (ms): while the voxel worlds' draws (surfaces in every pass, kit pieces,
 * far draws) are built in their first groups the last picture stays; then frames present while the rest is built in
 * the background, hidden until built. A hold longer than this is counted (`qualityHoldsOver`); one past
 * PRECOMPILE_STALL_MS is given up and the frames draw. (A paused game's picture stays until the rest is built too.)
 */
export const QUALITY_HOLD_MS = 500;

/** What `onFrameDrawn` reports for a drawn frame. */
export interface FrameDrawnInfo {
  /** The scenes this frame attached (loaded scenes realized in it). */
  readonly realizedScenes: readonly string[];
  /** How long this frame's render call took (sync, update, draw; ms). */
  readonly renderMs: number;
  /** When the first render call of this adapter began (ms, `performance.now()`); frames before the renderer was ready were skipped. */
  readonly firstCallAt: number;
  /** The precompile this frame waited for (the first present, a scene attached): when it began (`performance.now()`) and how long it ran (ms). */
  readonly precompile?: { readonly startedAt: number; readonly ms: number };
  /** The frame's draw calls, and the scene set revision it drew (the runtime's; -1 without scenes). */
  readonly draws?: number;
  readonly sceneRevision?: number;
}

/** Adapter diagnostics block (runtime.md, separate block; the shadow
 * fields are presentation.md's — exactly two read-only fields). */
export interface SceneAdapterDiagnostics {
  /** The SELECTED graphics API: `"webgpu"` or `"webgl2"` (WebGPURenderer's
   *  backends; `"webgl1"` stays in the type for the contract but is never
   *  produced), or `null` when no backend has been selected
   *  yet (no successful render — e.g. a non-browser environment, or
   *  WebGPURenderer still initialising: the contract-prescribed absent value). */
  renderBackend: 'webgl2' | 'webgl1' | 'webgpu' | null;
  /** The renderer choice — requested backend and its source, the
   *  backend that draws, its state and why (absent until a renderer was
   *  asked for, i.e. before the first render). */
  renderer?: RendererInfo;
  /** The GPU's uncaptured errors (work it refused and did not draw): count, the newest, the frames they came at. */
  gpuErrors?: import('./gpu-errors').GpuErrorsDiagnostics;
  /** Renderer identity string, ≤ 128 chars (null until a backend exists). */
  rendererInfo: string | null;
  canvasSize: [number, number];
  pixelRatio: number;
  /** The shadow realization result for the
   *  current scene. `on` is the planned/realized state; the first-render
   *  probe may flip it to `off` / `shadow_unsupported`. Scenes
   *  without a shadow-casting light are `off` / `cast_shadow_false` (the
   *  author's own choice — not an error). */
  shadows: 'on' | 'off';
  /** Present iff `shadows === 'off'`; carries no path, token or
   *  device string. Recorded once per realized scene, never per frame. */
  shadowReason?: ShadowReason;
  /**
   * The key light's cached shadow: static and dynamic map draws in the last frame and in total (an idle scene
   * draws the static map 0 times a frame); ABSENT when the shadow is not cached or off.
   */
  shadowMaps?: CachedShadowCounts;
  /**
   * The lights that are on — the directional,
   * ambient and hemisphere light's entity (the most recently loaded scene's
   * of each kind; null: none), the point and spot lights of the loaded
   * scenes and how many of them are on (the budget), and the spot cookies
   * drawn.
   */
  lights?: { directional: string | null; ambient: string | null; hemisphere: string | null; local: number; cookies: number };
  /** The bounded model-realization
   *  counters block; ABSENT when the `models` option is absent (or after
   *  dispose). Counters only: no paths, tokens, asset IDs or byte lengths.
   */
  models?: SceneAdapterModelsDiagnostics;
  /**
   * The placed models with bones, wearing parts or not, and how they are drawn: the skinned `meshes` drawn now through
   * `batches` (a draw each a pass) or by themselves (`alone`, by reason in `aloneBy`), and what the last frame's poses
   * uploaded; ABSENT while there is none.
   */
  characters?: import('./pooled-characters').PooledCharacterCounts;
  /**
   * The parts characters wear (counters: of the skinned `draws`, `instanced` batches drawn from the palette pool and
   * meshes drawn `alone` by reason in `aloneBy`; `palettes` characters on the pool) and the parts that could not be
   * worn (at most 16); ABSENT while no character wears or failed a part.
   */
  parts?: import('./character-parts').CharacterPartsCounters & {
    readonly failures: readonly { readonly assetId: string; readonly code: string; readonly message: string }[];
    /**
     * Characters with an animator posed in the last frame, not posed (no view or shadow draws them), kept as they were
     * (in view, but nobody could tell: pose-seen.ts), and of those posed the ones in view that occlusion hid (absent:
     * `?poseSkip=off`).
     */
    readonly posed?: number;
    readonly poseSkipped?: number;
    readonly poseKept?: number;
    readonly poseOccluded?: number;
    /** Of those posed, the characters whose spring joints swung in the last frame, and their joints (spring-bones.ts; absent: none). */
    readonly springs?: number;
    readonly springJoints?: number;
  };
  /**
   * What swings without an animator (curtains, banners: hanging-cloth.ts): the objects, those that swung in the last frame
   * with their joints, and those somebody was in the way of; ABSENT while there is none.
   */
  cloth?: import('./hanging-cloth').HangingCounts;
  /** The renderer's live GPU resources (three's `renderer.info`); ABSENT
   *  until a renderer exists. Flat counts while a scene runs — growth means
   *  something is allocated per frame and never freed. */
  gpu?: RendererMemoryCounts;
  /** The effect player — the executor (webgpu | cpu) and its caps, what plays; ABSENT without the `effects` option. */
  effects?: EffectsDiagnostics;
  /** The sprites of the loaded scenes; ABSENT when the host has no sprite sheets. */
  sprites?: import('./adapter-sprites').SpriteDrawDiagnostics;
  /**
   * The automatic instancing of the last frame (groups, objects drawn through them, objects drawn alone); ABSENT when off or before the first drawn frame.
   * `programs` — the node programs the batches are drawn with (every pass; groups of one material and vertex layout share one).
   */
  batching?: AutoBatcherDiagnostics & { programs?: number };
  /**
   * Every instanced mesh drawn (automatic batches and CPU instance-set
   * chunks through instance-matrix columns, GPU copy sets' draws) and the
   * node programs they are drawn with (every pass); ABSENT before the first
   * drawn frame.
   */
  instanced?: { meshes: number; programs: number };
  /** Draws culled inside against the view (batches, instance-set chunks, merged cells) and those put in order again last frame; ABSENT before the first drawn frame. */
  viewCull?: ViewCullDiagnostics;
  /**
   * Levels of detail: the project's bias and hysteresis, the placed models' LODs and the instance-set copies that
   * changed level in the last frame, and the copies by what they draw (`instances`: the view's copies, those at
   * each level, culled past their size, thinned by distance; `sets`: the sets by how they load, the culled table's
   * rows of stored copies last frame and the sets drawn through their model's shared rows); ABSENT before the first
   * drawn frame.
   */
  lod?: { bias: number; hysteresis: number; switches: number; copySwitches: number; instances: InstanceSetStats & { readonly sets?: import('./models').InstanceSetCounters & { readonly rows: number; readonly shared: number } } };
  /**
   * The render settings and dynamic resolution's state; `upscale` is `taau` where the temporal upscale draws;
   * `internal`: the scene pass's size in pixels (null: drawn without a post pipeline); `taauHolding`: the temporal
   * upscale held a still picture on the last frame (null: none drawn).
   */
  render?: Omit<RenderControlDiagnostics, 'upscale'> & { upscale: RenderControlDiagnostics['upscale'] | 'taau'; internal: [number, number] | null; taauHolding: boolean | null };
  /** The quality level drawn and its renderer settings; `keyShadowMapSize`: the key light's shadow map as drawn (absent: none). ABSENT after dispose. */
  quality?: QualityDiagnostics & { keyShadowMapSize?: number };
  /** The splines' made meshes and pieces (present while an object carries a spline). */
  splines?: import('./spline-view').SplineViewDiagnostics;
  /** Occlusion culling: the setting, the path frames cull on, the draws that could be left out and what the last frame left out. ABSENT after dispose. */
  /** The local lights' cluster lists (present once a frame was drawn). */
  clusters?: import('./cluster-frame').ClusterDiagnostics;
  occlusion?: import('./occlusion').OcclusionDiagnostics;
  /** The frame's parts: scene passes' draws and their time, submits, canvas acquires, readbacks by owner (present on a page that writes captures). */
  frameParts?: import('./frame-parts').FramePartsDiagnostics;
  /** Rule scatter's stored copies drawn (a voxel world's large plants). */
  scatter?: import('./stored-scatter').StoredScatterDiagnostics;
  /** Ground cover made near the camera. */
  cover?: import('./cover-view').CoverViewDiagnostics;
  /**
   * Graph materials — the compiled ones alive (objects with
   * different parameter values share one) and the objects carrying values
   * scripts set, with their data textures; ABSENT without project materials.
   */
  /** `swapsApplied` / `swapsPending`: material swaps put on and waiting for their materials (only once a game made one). */
  materials?: { graphMaterials: number; swapsApplied?: number; swapsPending?: number } & RuntimeMaterialsDiagnostics;
  /** Texture streaming: resident texture bytes against the budget and each streamed texture's levels; ABSENT without a streamer. */
  textures?: TextureStreamingObservation;
  /** Draw calls and triangles of the last frame (three's renderer info); ABSENT until a frame was drawn. */
  frame?: { drawCalls: number; triangles: number };
  /**
   * The three.js scene's Object3Ds by kind (only drawables, lights and their targets belong there; `containers`
   * counts the rest) and the entity nodes kept outside it; ABSENT after dispose.
   */
  sceneGraph?: SceneGraphCounts;
  /** What was submitted to the graphics card since the start, and with how many encoders (absent: each pass has its own). */
  submits?: SharedEncoderCounts;
  /**
   * The stamped objects' models at the last frame (stamped-draw-cut.ts): those drawn (where the mask of the levels
   * drawn leaves their cells open, inside their end) and those cut (their cells drawn, or past their end; without a
   * mask, past their world's detail reach), and how many stood on each level the mask answered; ABSENT where the
   * loaded scenes hold none.
   */
  stampedModels?: { readonly drawn: number; readonly cut: number; readonly levels?: Readonly<Record<string, number>> };
  /**
   * The environment renderer — its post passes drawn (in order; `post` false: none), the quality level, the
   * MSAA samples, why it fell back to the direct path (null: it did not), and the image-based lighting re-bakes
   * of a sky changed in place (a blend, a moved sun light) so far — only when it moved past a threshold; ABSENT without one.
   */
  environment?: { iblRebakes: number; post: boolean; passes: string[]; quality: QualityLevel; samples: number; fallback: string | null };
  /** The loaded scenes' baked probe tiles: listed, loaded, their probes and GPU bytes, failed loads; ABSENT without any. */
  probes?: ProbeGridsObservation;
  /** The surface cache: its budget and what it holds round the view (`surface-cache.ts`); ABSENT when off or the loaded scenes have no static surface. */
  surfaceCache?: SurfaceCacheHostDiagnostics & { light?: SurfaceLightDiagnostics };
  /** The decal pages the loaded decals hold (`decal-pages.ts`; present while a loaded decal has a place on them). */
  decals?: DecalPagesObservation;
  /** The projected decals: loaded, drawn, the index's cells and entries, its last build (`decal-projectors.ts`); ABSENT without any. */
  projectedDecals?: DecalProjectorsObservation;
  /** Clipped decals: their meshes, what is still being made, where meshes came from and what a clip cost (only once a decal is clipped). */
  clippedDecals?: import('./clipped-decals').ClippedDecalsDiagnostics;
  /** Vertex paint drawn: painted meshes alone and merged, instanced draws reading a paint stream and their copies, GPU bytes; ABSENT without any. */
  vertexPaint?: import('./vertex-paint-draw').VertexPaintDiagnostics;
  /** See-through: whether it is on and armed, its subjects and their fades; ABSENT while it was never on. */
  seeThrough?: import('./see-through').SeeThroughDiagnostics;
  /** What presses into the interaction field now (each object with its ease in, 0–1) and the field's state; absent: nothing. */
  interaction?: {
    objects: { id: string; ease: number }[];
    field?: ReturnType<import('./interaction-field').InteractionField['state']>;
    fogPresence?: ReturnType<import('./fog-presence').FogPresence['state']>;
    /**
     * The field's stage on the page's thread as the frame profiler measured it over its last frames (gathering what
     * presses, submitting the pass, the ripples and fog presence that read it): frames it ran in, mean and largest ms.
     * Page time, not the GPU's; absent before a frame ran it.
     */
    pageTime?: { readonly frames: number; readonly meanMs: number; readonly maxMs: number };
  };
  /**
   * The precompiles (`renderer.compileAsync` before the first
   * present and after each scene attach): settled, failed (the frame then
   * built its programs itself), given up after PRECOMPILE_WAIT_MS, the last
   * one's time (ms), whether one runs now, and the group compiles of held draws started; ABSENT before the first.
   */
  precompile?: { runs: number; failed: number; gaveUp: number; lastMs: number; running: boolean; groups: number };
  /** The draws whose programs are built ahead (program-warmer.ts): warmed, waiting, handed by kind, groups asked for. */
  warm?: ProgramWarmerStats;
  /** Programs drawn frames built after the host's scenes were ready, by material and pass (programs-after-ready.ts; the aim is none). */
  programsAfterReady?: ProgramsAfterReadyReading;
}

export interface SceneAdapter {
  /** Sync interpolated transforms into the scene graph and render one
   *  frame. Runs as the runtime's `onFrame` (step → sync → render).
   *  `force`: also while its programs are still built (a capture). */
  renderFrame(force?: boolean): { ok: true } | { ok: false; error: AdapterError };
  /** Capture a bounded PNG (width ≤ `maxWidth`, default 1024). */
  captureScreenshot(maxWidth?: number): { ok: true; result: ScreenshotResult } | { ok: false; error: AdapterError };
  /** A downscaled picture of a freshly drawn frame (a save slot's thumbnail); null when nothing is drawn. */
  captureThumbnail(width: number, height: number, type: 'image/jpeg' | 'image/webp', quality: number): { dataUrl: string; width: number; height: number } | null;
  /** The renderer is still starting (it initialises asynchronously): a capture now draws nothing. False once it can draw or has failed. */
  rendererStarting(): boolean;
  /**
   * Named nodes (bones) of an animated object's model as drawn: world
   * position and rotation after the clips and the look-at turn (null: the
   * object has no animated model drawn). For observation and tests.
   */
  renderedNodes(entityId: string, names?: readonly string[]): Record<string, RenderedNodePose> | null;
  diagnostics(): { ok: true; diagnostics: SceneAdapterDiagnostics } | { ok: false; error: AdapterError };
  /** Constant-time frame draw and occlusion counters for periodic stats polling. */
  frameStats?(): { readonly frame?: { readonly drawCalls: number; readonly triangles: number }; readonly occlusion?: { readonly path: import('@thirdlight/runtime').OcclusionPath; readonly tested: number; readonly culled: number } };
  /** Idempotent (mirrors the runtime's dispose): second call ⇒
   *  `{ ok: true, alreadyDisposed: true }`. */
  dispose(): { ok: true; alreadyDisposed?: true } | { ok: false; error: AdapterError };
  /** Present iff the `models`
   *  option was given. Resolves (never rejects) when the model prepares
   *  have settled — all ready, the first hard failure, or the
   *  adapter disposed. The wrapper posts `tl.ready` on `ok: true`
   *  and `tl.error` (phase `"assets"`) on `ok: false`. */
  modelsSettled?(): Promise<ModelsSettledResult>;
  /** A player's or the game-control API's quality level over the project's (an editor's preview; null: none again); false when the project has no such level. */
  setQuality?(level: QualityLevel | null): boolean;
  /** The project's LOD bias and hysteresis (`lod_bias`, `lod_hysteresis`); unset parts keep their value. */
  setLodTuning?(tuning: { readonly bias?: number; readonly hysteresis?: number }): void;
  /** The project's render settings (AO kind, render scale, dynamic resolution, sharp pixels); unset parts keep their value. */
  setRenderSettings?(settings: RenderSettingsLike): void;
  /** What a player chose by themselves over the quality level, all of it each time (project-model graphics-settings.ts; an empty record: nothing). */
  setGraphics?(choices: GraphicsChoices): void;
  /** Those choices as last given (what the simulation's voxel worlds are told beside the level). */
  graphicsChoices?(): GraphicsChoices;
  /** The level a game starts at here while nobody picks one: the project's, else the one the device fits. */
  startingQuality?(): QualityLevel;
  /** The quality level drawn (the page's, else the chosen one, else the project's, else the device's; the highest without any). */
  qualityLevel?(): QualityLevel;
  /** The settings of the quality level drawn: what {@link qualityLevel} names, as the project or the engine lists it, with the player's own choices over it. */
  qualityLevelSettings?(): DrawnQualityLevel;
  /** Whether that level stays as it is once the renderer is up: false while nobody named one and the device that picks it is not known yet. */
  qualityLevelSettled?(): boolean;
  /** The page's machine figure the cache-like GPU budgets scale by, and its stop (page-memory-machine.ts). */
  pageMemory?(): import('./page-memory-machine').PageMemory;
  /** What the voxel worlds are held to at the level drawn on the page's machine: what the simulation is told. */
  worldBudgets?(): import('@thirdlight/project-model').VoxelWorldBudgets;
  /** The project materials' library the scene draws with (null: none), and its fluid side (the voxel liquid draws with it). */
  materialLibrary?(): import('./material-library').MaterialLibrary | null;
  /** The eye as the last frame drew it: in a fluid or just over one, and the fluid's muffle (null: none; what the listener's filter reads). */
  underwaterEye?(): import('./fluid-underwater').UnderwaterEye | null;
  /** The frame-rate cap of the quality level drawn (its `frameRateCap`; null: none). */
  qualityFrameRateCap?(): number | null;
  /** The programs asked for ahead of their first draw so far, the project's effects with them, and how many are built. */
  prepared?(): { readonly done: number; readonly total: number };
  /** Compile every listed GPU program of the quality level drawn, and of each level chosen after it (program-list.ts). */
  compileShaders?(): void;
  /** How far that is. */
  shadersCompiled?(): import('./program-list').ProgramListProgress;
  /** What this page has made (to record a game's list), what of it no list had, and how many listed ones the device refused. */
  shaderList?(): { readonly made: import('./program-list').ProgramListDoc; readonly missing: readonly string[]; readonly refused: number };
  /**
   * The lighting drawn: the level's tier (`low` on WebGL 2), whether the
   * static surfaces' light runs live, and whether it has settled (live:
   * nothing stale in the cache or the probes; else the saved light read; never
   * while the renderer or the live light is still starting). `nearSettled`:
   * the voxel light round the camera settled (absent: none drawn here; a
   * page that draws voxel worlds adds it from their light volume). `programs`: the programs it will draw built
   * (none wanted, none building; `far`: only far draws' waiting), what a scene's ready waits for.
   */
  lightingState?(): { readonly tier: LightingTier; readonly live: boolean; readonly settled: boolean; readonly nearSettled?: boolean; readonly programs?: ProgramsState };
  /** Build `d`'s programs ahead of its first draw (program-warmer.ts): a host's draws outside the adapter (voxel worlds). */
  warm?(d: WarmDraw): void;
  /** Whether the host's scenes are ready now (no transition waiting, none loading): programs frames build from then on are counted. */
  scenesReady?(ready: boolean): void;
  /**
   * Whether something of the page lies over the whole picture now (a loading screen, the view faded out), told before
   * each frame: nobody sees its frames, so what is made behind it (a scene put in its place, its programs) has the page.
   */
  pictureCovered?(covered: boolean): void;
  /** The page's local lights as the clusters gathered them last (point, spot, area and effect lights, world space; read, never written). */
  localLights?(): import('./cluster-build').ClusterLights;
  /** The GPU time (ms) and frames measured since the last call; null where nothing is measured (no timestamp queries). */
  takeGpuTime?(): { ms: number; frames: number; worst: number } | null;
  /** GPU ms per frame of the render and compute passes in the last timestamp resolve, taking nothing (null: none measured); shares, not milliseconds, at a frame-rate cap. */
  gpuPasses?(): { renderMs: number; computeMs: number | null } | null;
  /** A measuring run's GPU load added to every frame (gpu-headroom.ts): ballast, copies of chosen roots, shadows hidden, the post stack bypassed. */
  gpuLoad?(): import('./gpu-headroom').GpuLoad;
  /** What the page's GPU measurement drives (game-host gpu-measure.ts): ballast, GPU frame times, the passes' hides, the scale's hold. */
  gpuMeasure?(): import('./gpu-measure-target').GpuMeasureTargetLike;
  /**
   * Show an environment preset blend instead of the running
   * game's (an editor preview; null: the game's again).
   */
  previewEnvironmentBlend?(view: EnvironmentBlendView | null, tagBits?: ReadonlyMap<string, number>): void;
  /**
   * Project an entity's world position (or a world point), plus
   * a world offset, through the camera of the last rendered frame: `out` =
   * [x 0 (left)–1 (right), y 0 (top)–1 (bottom), 1 in front of the camera /
   * 0 behind (x and y then lie on the side one turns to for seeing it)].
   * False without a camera or for an unknown entity. The game host places
   * world-anchored UI widgets with it.
   */
  projectToScreen?(target: import('./adapter-pictures').PlaceTarget, out: number[]): boolean;
  /**
   * One more picture of the scene, on `canvas` and as `view` has it (a split screen: one for each further player), drawn
   * in every frame before the adapter's own. Everything there is to see is made and lit once for all pictures; each has
   * its camera, what is hidden in it, its image effects and its exposure. Four pictures at most.
   */
  addPicture?(canvas: unknown, view: import('./scene-picture').PictureRuntime): import('./adapter-pictures').FurtherPicture;
  /** The place of the camera of the last rendered frame (world metres; null: none yet): what streams by distance from the eye reads it. */
  cameraEye?(): readonly number[] | null;
  /**
   * Prepare a scene before it loads — its model files read
   * and parsed, instance buffers decoded, the textures `textures` names
   * decoded and its saved lighting read — and keep them until the scene is
   * realized (or `release`), so the frame that attaches it draws it whole.
   * `ready` never rejects.
   */
  prepareScene?(sceneId: string, entities: readonly { readonly id: string; readonly components: unknown }[], textures?: readonly string[]): { readonly ready: Promise<void>; release(): void };
  /**
   * Parse these model files and decode these textures into the page's
   * resource manager and hold them until `release` (a script's asset
   * handle takes its own holds on them first). `ready` never rejects: a
   * file that failed is simply not resident. Textures are decoded only when
   * the project has materials (the material library decodes them).
   */
  holdAssets?(models: readonly string[], textures: readonly string[]): { readonly ready: Promise<void>; release(): void };
  /** The runtime's scene set revision the last presented frame drew (-1: none drawn yet). */
  presentedSceneRevision?(): number;

  // ---- An editing host (the editor's Scene view draws through this adapter) ----
  /** Replace the project environment (sky, fog, fog volumes, post, presets, quality; null: none). */
  setEnvironment?(value: EnvironmentLike | null): void;
  /** Replace the bakes (lightmaps, and the lights they hold leave realtime): the scenes are realized again. Needs the `lighting` option. */
  setBakes?(bakes: Readonly<Record<string, LightingBakeLike>> | null): void;
  /**
   * "Bake lighting": the live lighting run on this page's WebGPU device until
   * it settles, then read back as the saved result (`adapter-surface-bake.ts`;
   * `frame` draws the page's next frame). Refused without WebGPU.
   */
  bakeLighting?(o: import('./adapter-surface-bake').SurfaceBakeOptions): Promise<import('./adapter-surface-bake').SurfaceBakeOutcome>;
  /** The lighting's debug views: cache texels, probes, rooms and portals, stale pages (`adapter-lighting-views.ts`). */
  setLightingView?(view: import('./adapter-lighting-views').LightingViewState): void;
  /** Hold the static surfaces' light to its saved result (false), or let it run live where the level lets it (true, the default). */
  setLiveLighting?(on: boolean): void;
  /** What the lighting does now, per pass, and what the debug views draw (null: no surface cache). */
  lightingReport?(): import('./adapter-lighting-views').LightingReport | null;
  /** A clipped decal's mesh as drawn now, in its entity's space (null: none, not made yet, or not a clipped decal): what "Bake to model" writes. */
  clippedDecalMesh?(entityId: string): THREE.Mesh | null;
  /** A clipped decal whose empty result is final at once (false: the editor's placement preview) or after the level's surfaces arrive (true, the default). */
  clippedDecalWaits?(entityId: string, wait: boolean): void;
  /**
   * The vertex paint brush (an editing host): a stroke's preview on an
   * object — a placed model's meshes, one copy of an instance set, one side
   * of a generated object's path — drawn at once and kept until the stored
   * stroke is drawn (vertex-paint-preview.ts). Null: nothing drawn to paint.
   */
  paintPreview?(entityId: string, target: import('./vertex-paint-preview').PaintPreviewTarget): import('./vertex-paint-preview').VertexPaintPreview | null;
  /** The object a drawn mesh's vertex paint belongs to (a model or set: its entity; a spline: its), or null. */
  paintOwnerOf?(object: THREE.Object3D): string | null;
  /** Show one vertex paint channel (0–3: R, G, B, A) as grey over the view; null: the materials again. */
  paintChannelView?(channel: number | null): void;
  /** The host's material library changed a material in place: the lightmapped copies follow it. */
  materialsChanged?(): void;
  /** Bring the scene set, transforms, world matrices and hidden objects up to date now, without drawing. */
  sync?(): void;
  /** An entity's world matrix as last composed (false: not realized). */
  worldMatrix?(entityId: string, out: THREE.Matrix4): boolean;
  /** What an entity shows (its node: box, light, model, instance set, overlays), or null when it shows nothing (`create`: made then, for something to follow it). */
  entityObject?(entityId: string, create?: boolean): THREE.Object3D | null;
  /** The entity a drawn object belongs to (up its logical parents to the entity's node), or null. */
  entityOf?(object: THREE.Object3D): string | null;
  /**
   * Draw only these entities' drawables in the view (an editor's edit mode; null: everything). The others
   * leave the view for the hidden layer: they still cast their shadows and nothing is realized again.
   */
  setIsolation?(entityIds: ReadonlySet<string> | null): void;
  /** What isolation hid at the last frame (zeros while off). */
  isolationDiagnostics?(): import('./isolation-view').IsolationDiagnostics;
  /** Occlusion culling's switch: its path (a pin), what a host keeps from it, its overlays and diagnostics (the same as `scene.userData.tlOcclusion`). */
  occlusion?(): import('./occlusion').OcclusionSwitch;
  /** The three.js scene drawn: the listed drawables, the lights, and what a host adds (its overlay group). */
  threeScene?(): THREE.Scene;
  /** What a ray picks among: the scene's drawables, those drawn through batches included (they are out of the scene's children). */
  pickables?(): THREE.Object3D[];
  /** Hang an object on an entity: it moves and hides with it, and stays on when the entity is realized again. */
  attachOverlay?(entityId: string, object: THREE.Object3D): void;
  detachOverlay?(entityId: string, object: THREE.Object3D): void;
  /** An entity's built instance set (picking one copy, previewing a moved copy), or null. */
  instanceSet?(entityId: string): BuiltInstanceSet | null;
  /** A loaded instance buffer (the copies' transforms), when here. */
  instanceBuffer?(digest: string): Float32Array | undefined;
  /** The model files that failed to load or build, with why (by asset id). */
  modelFailures?(): ReadonlyMap<string, { readonly code: string; readonly message: string }>;
  /** The view's see-through: its settings and subjects (a game's script, the editor's preview). */
  seeThrough?(): import('./see-through').SeeThroughControl;
  /** The scatter rules' drawn copies (tests read their meshes). */
  scatter?(): import('./stored-scatter').StoredScatter;
  /** The ground cover near the camera (tests read it). */
  cover?(): import('./cover-view').CoverView;
  /** The voxel worlds' large plants (their lists handed over by the host; drawn where the levels drawn leave their cells open). */
  plants?(): import('./voxel-plants-draw').VoxelPlants;
  /** The renderer drawing now (null before it is ready). */
  currentRenderer?(): AnyRenderer | null;
  /** Whether the canvas may not show the frame just drawn (GPU errors near it): why no picture is taken of it, or what is said with one. */
  captureCheck?(): { readonly refuse: string } | { readonly stale: string } | null;
  /** The probe light the materials sample (its packed tiles; the editor's probe debug view draws them), or null without probes. */
  probeLighting?(): ProbeLighting | null;
  /** The last frame was not drawn (the renderer starting, a precompile running): a host drawing on demand asks again. */
  frameSkipped?(): boolean;
  /** The picture of a paused game stays as it was until a quality change is ready to be drawn. */
  preparing?(): boolean;
  /** Whether the next frames bring more of the static surfaces' light (models not looked at or placed yet, stale texels or probes, a sky change or probe tiles not drawn yet, or texels its cache view has not drawn yet): a view drawn on demand draws again until they do not. */
  lightSettling?(): boolean;
  /** The last drawn frame's draw calls, triangles, MSAA samples and batches, without the whole diagnostics walk. */
  lastFrame?(): { drawCalls: number; triangles: number; samples: number; batching: AutoBatcherDiagnostics | null };
}
