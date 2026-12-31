/**
 * The parts `createSceneAdapter` composes, as the frame, the diagnostics and
 * the adapter's surface reach them: each subsystem behind its own module,
 * and the little state they share (disposed, the baked lightmaps, the view's
 * camera).
 */
import type * as THREE from 'three';

import type { AimedCamera } from './aimed-camera';
import type { AdapterEffects } from './adapter-effects';
import type { AdapterClusters } from './cluster-frame';
import type { AdapterEntities } from './adapter-entities';
import type { AdapterEnvironment, EnvironmentFrameHost } from './adapter-environment';
import type { AdapterLevel } from './adapter-level';
import type { AdapterMaterials } from './adapter-materials';
import type { AdapterModels } from './adapter-models';
import type { AdapterRenderer } from './adapter-renderer';
import type { AdapterScenes } from './adapter-scenes';
import type { AdapterSprites } from './adapter-sprites';
import type { SceneAdapterOptions } from './adapter-types';
import type { AutoBatcher } from './batching';
import type { Precompile } from './environment-nodes';
import type { GpuTiming } from './gpu-timing';
import type { IsolationView } from './isolation-view';
import type { LeftOutView } from './left-out-view';
import type { LightingTurns } from './lighting-turns';
import type { LightmapSet } from './lightmaps';
import type { SceneLights } from './lights-shadows';
import type { OcclusionCuller } from './occlusion';
import type { PrecompileGate } from './precompile-gate';
import type { ProgramsAfterReady } from './programs-after-ready';
import type { ProbeLightingHost } from './probe-grids';
import type { QualityControl } from './quality-control';
import type { TextureRoom } from './texture-room';
import type { RenderControl } from './render-control';
import type { RenderGraph } from './render-graph';
import type { AdapterSurfaceLight } from './adapter-surface-light';
import type { SurfaceCacheHost } from './surface-cache-host';
import type { AnyRenderer } from './renderer-factory';
import type { ViewCuller } from './view-cull';
import type { ScenePictures } from './scene-picture';
import type { SkinPalettes } from './skin-palettes';
import type { GpuLoad } from './gpu-headroom';
import type { HeldObjects } from './held-objects';
import type { UnseenScene } from './unseen-scene';

/** What the parts share and change. */
export interface AdapterState {
  disposed: boolean;
  /** The baked lightmaps (replaced when an editing host applies new bakes). */
  lightmaps: LightmapSet | null;
  /** The first picture's camera (null after dispose). */
  camera: AimedCamera | null;
  /** Entities the runtime hides (`ctx.game.setVisible`, a collected collectible), with their children. */
  hiddenIds: ReadonlySet<string>;
}

export interface AdapterParts {
  readonly opts: SceneAdapterOptions;
  readonly scene: THREE.Scene;
  readonly state: AdapterState;
  readonly graph: RenderGraph;
  readonly materials: AdapterMaterials;
  readonly effects: AdapterEffects;
  readonly entities: AdapterEntities;
  /** The sprites as they are drawn (null: the host has no sprite sheets). */
  readonly sprites: AdapterSprites | null;
  readonly scenes: AdapterScenes;
  readonly models: AdapterModels;
  readonly renderer: AdapterRenderer;
  /** What the scene is seen in: one picture, or a split screen's. */
  readonly pictures: ScenePictures;
  readonly environment: AdapterEnvironment;
  /** What else asks for the environment renderer and is set on it each frame. */
  readonly environmentFrame: EnvironmentFrameHost;
  readonly lights: SceneLights;
  /** The local lights' cluster lists, built and uploaded every frame for the camera drawn. */
  readonly clusters: AdapterClusters;
  readonly probes: ProbeLightingHost;
  readonly level: AdapterLevel;
  /** The surface cache (null: the host turned it off). */
  readonly surfaceCache: SurfaceCacheHost | null;
  /** The cache's live light on a WebGPU device (null: no cache). */
  readonly surfaceLight: AdapterSurfaceLight | null;
  /** Whether the light runs live where the level lets it (false: held to the saved light, as at a level without a live budget). */
  readonly liveLighting: { readonly on: boolean; set(on: boolean): void };
  readonly batcher: AutoBatcher | null;
  /** The palette pool characters' parts are drawn instanced from (null: batching or skin batching off). */
  readonly skinPalettes: SkinPalettes | null;
  readonly viewCull: ViewCuller;
  readonly isolation: IsolationView;
  /** The character a first person view is inside of, left out of the picture. */
  readonly leftOut: LeftOutView;
  /** The objects held in the view. */
  readonly held: HeldObjects;
  readonly occlusion: OcclusionCuller;
  readonly precompile: PrecompileGate;
  /** Whether what will be in the picture comes in unseen: no frame is missed, and what is made for it has the page. */
  readonly unseen: UnseenScene;
  /** The scene's lights as they change under the frames: what is on the screen keeps its programs until the others are built. */
  readonly turns: LightingTurns;
  /** Programs drawn frames built after the host's scenes were ready (counted by material and pass). */
  readonly afterReady: ProgramsAfterReady;
  readonly qualityControl: QualityControl;
  readonly textureRoom: TextureRoom | null;
  readonly renderControl: RenderControl;
  readonly gpuTiming: GpuTiming;
  /** A measuring run's GPU load (gpu-headroom.ts; off unless a host sets it). */
  readonly gpuLoad: GpuLoad;
  /** The page clock's start (material and effect time). */
  readonly clockStart: number;
  /** The loaded scenes' lights picked again (the most recent scene's, the local ones within the budget). */
  selectLights(): void;
  /** An entity's look, material or flags changed outside its realization: its meshes are grouped again. */
  regroupEntity(entityId: string): void;
  /** The scene compiled as the frame would draw it, or (`objects`) those alone; `held`: no frame is drawn until it is through. */
  compileFrame(renderer: AnyRenderer, objects?: readonly THREE.Object3D[], held?: boolean): Precompile;
}
