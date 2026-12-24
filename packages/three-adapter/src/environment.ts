/**
 * The environment renderer — sky, image-based lighting, fog, fog
 * volumes, tone mapping and the post stack — shared by the editor's Scene
 * view and Play/export. It replaces `renderer.render(scene, camera)`.
 *
 * Pass order (each only when the look enables it, after the quality level's changes):
 * render (ambient occlusion — SSAO or GTAO, `setRender` — darkening the
 * lit materials' indirect light) → fog volumes (from the scene pass's
 * depth) → depth of field → bloom → output (tone mapping + sRGB) → grading
 * (brightness/contrast/saturation/tint, LUT strip, vignette) → anti-aliasing
 * (SMAA/FXAA) → upscale (FSR 1, when the render scale is below 1 or dynamic
 * resolution may lower it). With nothing enabled it renders directly (the
 * renderer's own tone mapping).
 *
 * Capability fallback: if the post pipeline cannot be built, rendering falls
 * back to the direct path and `diagnostics().fallback` says why; gameplay
 * never depends on it.
 *
 * three's WebGPURenderer (WebGPU or its WebGL 2 backend)
 * draws every part from TSL (`environment-nodes.ts`): the physical sky is
 * three's `SkyMesh` (`physical-sky.ts`: its clouds drift with the wind), the gradient dome a node material, PMREM is
 * `three/webgpu`'s generator, and the post stack a `RenderPipeline` (TSL
 * display nodes for GTAO, depth of field, bloom, SMAA and FXAA; the fog
 * volume and grading passes ported line by line from the archived GLSL). The
 * quality level (project-model quality-levels.ts) changes the look's post
 * per effect, and a level without MSAA (the engine's low) draws through a
 * plain scene pass. The WebGLRenderer version
 * (EffectComposer, `Sky.js`, GLSL passes) is archived
 * (`archive/webgl-renderer-17/`).
 *
 * Pure three.js + examples; textures come from the injected loader.
 */
import * as THREE from 'three';
import { PMREMGenerator as NodePMREMGenerator, type WebGPURenderer } from 'three/webgpu';
import { SKY_DEFAULTS } from '@thirdlight/runtime';
import { AMBIENT_OCCLUSION_DEFAULT, BLOOM_DEFAULTS, levelLighting, levelPost, qualityLevelOf, qualityLevelsOf, type QualityLevelConfig } from '@thirdlight/project-model';

import { CloudDrift, type CloudWind } from './cloud-drift';

import { ScreenSpaceOcclusion } from './post-ao';

/** The PMREM calls the environment renderer uses (`three/webgpu`'s generator). */
import { pmremWithOutputsAside, type OwnTargetRenderer, type PmremLike } from './own-target-draw';
import { ContactShadowsLight } from './post-contact-shadows';
import { ReflectionsLight, reflectionsFlag, type ReflectionStats } from './post-reflections';
import { pageSearch } from './renderer-factory';
import type { UpscaleFilter } from './post-upscale';
import { taauFlag, type TaauFlag } from './post-taau';
import type { ScenePasses } from './occlusion-passes';
import { perfMark } from './perf-marks';
import { applySkyRotation, skyRotationRadians } from './sky-rotation';
import { createHeightFog, type HeightFogLike } from './height-fog';
import { fogLightKey, fogLightSources } from './fog-light';
import { PostStageHides } from './post-stage-hides';
import { buildPostPipeline, postSceneLights, cloudDriftUniform, compileIntoTarget, createSkyMesh, followCamera, SETTLED_PRECOMPILE as settledPrecompile, type Precompile, gradientSkyMaterial, gradientSkyUniforms, imageSkyMaterial, MAX_FOG_VOLUMES, type FogVolumeBox, type PostPipeline, type PostPlan, type SkyParams } from './environment-nodes';
import type { UnderwaterStage } from './fluid-underwater';
import type { FogMarchStage } from './fog-march';
import type { PhysicalSky } from './physical-sky';
import { EnvironmentExposure, type ExposureDiagnostics } from './environment-exposure';
import { countEnvironmentBake } from './surface-probe-sky';
import { heldDraw } from './quality-programs';
import { frameParts } from './frame-parts';
import { threadProfiler as P, type SpanId } from '@thirdlight/shared';

/** The post stack's render (its scene pass, shadow maps and post passes inside), on a page that measures the frame's parts. */
const POST_STACK_SPAN = P.span('post stack', 'render');
/** The scene drawn straight to the canvas (no post stack), on a page that measures the frame's parts. */
const PLAIN_RENDER_SPAN = P.span('scene render', 'render');

/** `draw` inside `span` where the frame's parts are measured (else just `draw`). */
function inPartSpan(span: SpanId, draw: () => void): void {
  if (!frameParts.on) return draw();
  P.begin(span);
  try {
    draw();
  } finally {
    P.end(span);
  }
}
import type { ExposureLook } from '@thirdlight/runtime';

/** Structural copies of the project-model environment types. */
export interface SkyLike {
  readonly mode: 'procedural' | 'gradient' | 'texture' | 'color';
  readonly turbidity?: number;
  readonly rayleigh?: number;
  readonly mieCoefficient?: number;
  readonly mieDirectionalG?: number;
  readonly sunFromLight?: boolean;
  readonly sunElevation?: number;
  readonly sunAzimuth?: number;
  readonly topColor?: string;
  readonly horizonColor?: string;
  readonly bottomColor?: string;
  readonly color?: string;
  readonly texture?: string;
  readonly cube?: readonly string[];
  /** A texture sky's turn about +Y (degrees; sky-rotation.ts). */
  readonly rotation?: number;
  /** The physical sky's clouds: the share of the sky they cover and how solid they are (0: clear), and seconds of travel behind them at the start. */
  readonly cloudCoverage?: number;
  readonly cloudDensity?: number;
  readonly cloudTime?: number;
  readonly intensity?: number;
  readonly environmentIntensity?: number;
}
export interface FogLike {
  readonly mode: 'none' | 'linear' | 'exp2';
  readonly color: string;
  readonly near?: number;
  readonly far?: number;
  readonly density?: number;
}
export interface PostLike {
  readonly toneMapping?: 'none' | 'aces' | 'agx' | 'neutral';
  readonly exposure?: number;
  readonly bloom?: { readonly enabled: boolean; readonly strength?: number; readonly radius?: number; readonly threshold?: number };
  readonly grading?: { readonly contrast?: number; readonly saturation?: number; readonly brightness?: number; readonly tint?: string; readonly lut?: string; readonly lift?: number; readonly gamma?: number; readonly gain?: number };
  readonly vignette?: { readonly enabled: boolean; readonly darkness?: number; readonly offset?: number };
  readonly ssao?: { readonly enabled: boolean; readonly radius?: number; readonly intensity?: number };
  readonly dof?: { readonly enabled: boolean; readonly focus?: number; readonly aperture?: number; readonly maxBlur?: number };
  readonly antialias?: 'none' | 'fxaa' | 'smaa' | 'taau';
}
export interface EnvironmentLike {
  readonly sky?: SkyLike;
  readonly fog?: FogLike;
  readonly heightFog?: HeightFogLike;
  readonly post?: PostLike;
  /** The level drawn, one of the levels' ids (absent: the highest). */
  readonly quality?: string;
  /** The project's quality levels (absent: the engine's low, medium and high). */
  readonly qualityLevels?: readonly QualityLevelConfig[];
  /** The environment presets (the renderer draws a blend of them through `setBlend`). */
  readonly presets?: readonly { readonly presetId: string; readonly [field: string]: unknown }[];
}

/**
 * A blended look (runtime `blendEnvironment`): one sky, or
 * several different skies cross-fading (`skyLayers`, null = the background),
 * the blended fog and post.
 */
export interface EnvironmentBlendLike extends EnvironmentLike {
  readonly skyLayers?: readonly { readonly sky: SkyLike | null; readonly weight: number }[];
}

/** A scene's look (`SceneV4.environment`), laid over the project environment (its quality and presets). */
export interface EnvironmentLayerLike {
  readonly sky?: SkyLike;
  readonly fog?: FogLike;
  readonly heightFog?: HeightFogLike;
  readonly post?: PostLike;
  readonly wind?: unknown;
  /** The scene's wetness (0–1; the materials' Scene wetness node). */
  readonly wetness?: number;
}

/**
 * The project environment with a scene's look laid over it: each part
 * the look gives — `sky`, `fog`, `heightFog`, `wind` and `wetness` replace the project's part whole
 * (a sky mode's fields only make sense together), `post` merges per effect
 * (a layer may change only its bloom or its grading). No layer: the base
 * unchanged.
 */
export function layerEnvironment<T extends EnvironmentLike & { readonly wind?: unknown }>(base: T | null, layer: EnvironmentLayerLike | null | undefined): (T & { readonly wind?: unknown }) | null {
  if (layer === null || layer === undefined) return base;
  const out: Record<string, unknown> = { ...(base ?? {}) };
  if (layer.sky !== undefined) out['sky'] = layer.sky;
  if (layer.fog !== undefined) out['fog'] = layer.fog;
  if (layer.heightFog !== undefined) out['heightFog'] = layer.heightFog;
  if (layer.wind !== undefined) out['wind'] = layer.wind;
  if (layer.wetness !== undefined) out['wetness'] = layer.wetness;
  if (layer.post !== undefined) out['post'] = { ...(base?.post ?? {}), ...layer.post };
  return out as T;
}

/** True when an environment has anything the renderer draws (sky, fog, post, a quality level or the levels). */
export function environmentHasLook(env: { readonly sky?: unknown; readonly fog?: unknown; readonly heightFog?: unknown; readonly post?: unknown; readonly quality?: unknown; readonly qualityLevels?: unknown; readonly wind?: unknown } | null | undefined): boolean {
  return env !== null && env !== undefined && (env.sky !== undefined || env.fog !== undefined || env.heightFog !== undefined || env.post !== undefined || env.quality !== undefined || env.qualityLevels !== undefined);
}
/**
 * The texture assets an environment may name (a sky, its faces, the grading
 * LUT: any string there but a colour could be one), sorted — a host that replaces the
 * environment compares them to know when the textures it holds change.
 */
export function environmentTextureIds(value: { readonly sky?: unknown; readonly post?: unknown } | null): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    // A colour is never an asset id (a colour edit keeps the textures held).
    if (typeof v === 'string') {
      if (!v.startsWith('#')) out.add(v);
    }
    else if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) walk(x);
  };
  walk(value?.sky);
  walk((value?.post as { grading?: unknown } | undefined)?.grading);
  return [...out].sort();
}

export interface FogVolumeLike {
  /** World-space centre and full size. */
  readonly center: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly density: number;
  readonly color: string;
  readonly falloff?: number;
  /** Density fades with height above the box bottom (per metre; 0 = even). */
  readonly heightFalloff?: number;
}

/** A quality level's id (the project's levels, or the engine's low, medium and high). */
export type QualityLevel = string;

/**
 * Most drawing-buffer pixels per CSS pixel a game view renders unless its
 * quality level raises it. A HiDPI or scaled display (device pixel ratio 2)
 * would otherwise draw four times the pixels, every post pass included: an
 * integrated GPU drops from a CPU-bound ~40 fps to ~15 fps on a lit 3D
 * scene. Anti-aliasing covers the edges.
 */
export const MAX_RENDER_PIXEL_RATIO = 1;

/** The pixel ratio a game view renders at on a display with `devicePixelRatio` (`cap`: the quality level's). */
export function renderPixelRatio(devicePixelRatio: number | undefined, cap: number = MAX_RENDER_PIXEL_RATIO): number {
  const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(dpr, cap);
}

/**
 * The render settings the environment renderer draws with (the project's
 * `ambient_occlusion`, `render_scale` and `dynamic_resolution`, or a
 * player's): the kind of ambient occlusion where the look turns it on, the
 * render scale, and whether the scale may change from frame to frame (then
 * the upscaling stage is kept even at scale 1, so a change builds nothing).
 */
export interface RenderOptions {
  readonly ao: 'off' | 'ssao' | 'gtao';
  readonly scale: number;
  readonly dynamic: boolean;
  readonly upscale: UpscaleFilter;
  /**
   * The view draws frame after frame (Play, an export), so the temporal
   * upscale can run where the look asks for it; a view drawn on demand (the
   * editor's Scene view, previews) draws the look's own FXAA or SMAA in its place.
   */
  readonly temporal: boolean;
}
export const RENDER_OPTIONS_DEFAULT: RenderOptions = Object.freeze({ ao: AMBIENT_OCCLUSION_DEFAULT, scale: 1, dynamic: false, upscale: 'fsr1', temporal: false });

export interface EnvironmentRendererOptions {
  loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
  /** A texture arrived or the sky was rebuilt: the host should draw a new frame. */
  onChange?: () => void;
  /**
   * The frame drawn in two passes with a depth pyramid between them
   * (occlusion culling's WebGPU path; null: one pass). While given, frames
   * draw through the post stack's scene pass, a plain one without post
   * effects: its depth is the pyramid's source.
   */
  scenePasses?: () => ScenePasses | null;
  /** The view under a fluid's surface (null: no view draws liquid): drawn through the post stack while some view does. */
  underwater?: (expected?: boolean) => UnderwaterStage | null;
  /** Fog's march (null: no view's density window holds gas): drawn through the post stack while some view's does. */
  fogMarch?: (expected?: boolean) => FogMarchStage | null;
}

export interface EnvironmentRenderer {
  /** The environment (null = none: the scene renders as before). */
  set(env: EnvironmentLike | null): void;
  /**
   * Draw a blended look over the environment (null: back to the
   * environment `set` gave). Called per frame while a blend runs: sky colours
   * and parameters, fog, exposure, grading, vignette and bloom numbers change
   * in place (uniforms: no rebuilt pass, no new program); a different sky
   * cross-fades as layers; image-based lighting follows at most every 30th frame.
   */
  setBlend(env: EnvironmentBlendLike | null): void;
  /** Where the sun is, from the scene's directional light (its `direction`, pointing away from the sun). */
  setKeyLightDirection(direction: readonly [number, number, number] | null): void;
  setFogVolumes(volumes: readonly FogVolumeLike[]): void;
  /** Draw at this level (a player's setting, a game-control command); null = the environment's. An id the levels lack: the highest. */
  setQuality(level: QualityLevel | null): void;
  /** The render settings (unset parts keep their value). A scale change alone rebuilds nothing when `dynamic` is on. */
  setRender(options: Partial<RenderOptions>): void;
  /** Whether frames go through the post pipeline for the render scale or the two-pass frame alone (a host draws through this renderer then). */
  needsPipeline(): boolean;
  /**
   * `withoutStack`: a measurement's frame without the post stack (gpu-headroom.ts's `post` hide): the scene pass as
   * the stack draws it and one quad onto the canvas, nothing between them, and no exposure meter read (the exposure
   * held stays). A frame drawn with no stack is the same either way.
   */
  render(camera: THREE.Camera, withoutStack?: boolean): void;
  /** Whether frames draw through a post stack now (what a `withoutStack` frame leaves out). */
  drawsStack(): boolean;
  /** Whether the look drawn now has post effects (its frames go through the stack whatever the render scale). */
  looksPost(): boolean;
  /**
   * Build the node programs and pipelines the next `render`
   * draws the scene with (its post stack's scene pass, or the canvas), ahead
   * of it (`renderer.compileAsync`; the renderer must be initialised); `objects`: those alone (compileIntoTarget).
   */
  compileAsync(camera: THREE.Camera, objects?: readonly THREE.Object3D[]): Precompile;
  /** Move the physical sky's clouds to the presentation clock `seconds` under the scene's global wind (one uniform write). */
  driftClouds(seconds: number, wind: CloudWind): void;
  /** Something in view moves by itself this frame (animated materials): the temporal upscale keeps its jitter. */
  setAnimating(on: boolean): void;
  /**
   * The auto-exposure of the camera on screen (null: the look's fixed exposure) and whether any loaded camera
   * has one (the stack then keeps the scene in a texture for the meter, so a camera switch builds nothing).
   */
  setExposure(look: ExposureLook | null, loaded: boolean): void;
  /** Canvas size in CSS pixels. */
  resize(width: number, height: number): void;
  /** `samples` = the MSAA samples the scene is drawn with (0: none — a level without MSAA, or a post stack with its own anti-aliasing). */
  diagnostics(): { post: boolean; passes: string[]; fallback: string | null; quality: QualityLevel; samples: number; iblRebakes: number; render: { ao: RenderOptions['ao']; scale: number; dynamic: boolean; upscale: UpscaleFilter | 'taau' | null; internal: [number, number] | null; taauHolding: boolean | null }; reflections: ReflectionStats | null; exposure: ExposureDiagnostics };
  /** The MSAA samples of the last frame path (allocation-free, for a per-frame read). */
  samples(): number;
  dispose(): void;
}

/** The fog volumes as world-space boxes (min/max corners) for the post stack. */
function fogVolumeBoxes(volumes: readonly FogVolumeLike[]): FogVolumeBox[] {
  return volumes.map((v) => ({
    min: [v.center[0] - v.size[0] / 2, v.center[1] - v.size[1] / 2, v.center[2] - v.size[2] / 2],
    max: [v.center[0] + v.size[0] / 2, v.center[1] + v.size[1] / 2, v.center[2] + v.size[2] / 2],
    color: v.color,
    density: v.density,
    falloff: v.falloff ?? 0.5,
    heightFalloff: v.heightFalloff ?? 0,
  }));
}

/** The gradient (or a cross-fading colour) sky's dome: never culled, round the camera. */
function gradientDome(material: THREE.Material): THREE.Mesh {
  const dome = followCamera(new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 16), material));
  dome.frustumCulled = false;
  return dome;
}

/** A sky's structure (its mode and images): skies with the same one blend field by field. */
function skyStruct(sky: SkyLike): string {
  return sky.mode === 'texture' ? `texture|${sky.texture ?? ''}|${(sky.cube ?? []).join(',')}` : sky.mode;
}

/** One cross-fade sky layer (null mesh: the background, or an image still loading). */
interface SkyLayer {
  mesh: THREE.Mesh | null;
  material: THREE.Material | null;
  env: { texture: THREE.Texture; dispose(): void } | null;
  image: THREE.Texture | null;
}

/**
 * `none` is three's linear tone mapping (the colour times the exposure, clamped to the display), not its
 * NoToneMapping: three skips the exposure without a tone mapping, and the exposure (fixed or adapted, which
 * bloom's threshold reads too) applies to the whole picture whatever the curve. The display clamps anyway.
 */
const TONE: Record<string, THREE.ToneMapping> = {
  none: THREE.LinearToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
};

/** A tone curve (not `none`): the no-post background is then laid under the frame; under `none` (linear: exposed, no curve) the renderer's own output already draws it so. */
function hasCurve(t: THREE.ToneMapping): boolean {
  return t !== THREE.NoToneMapping && t !== THREE.LinearToneMapping;
}

/**
 * How far a blended sky's inputs must move from the ones the
 * image-based lighting was last baked from before it is baked again: a
 * colour channel (0–1, sRGB) by more than `color`, a procedural sky number
 * by more than `relative` of itself, the sun by more than `sunDegrees`.
 * Smaller changes are not visible in diffuse and blurred reflections, and a
 * bake (a cube render and blur passes) is the only costly part of a blend.
 */
export const SKY_REBAKE_THRESHOLD = Object.freeze({ color: 0.01, relative: 0.01, sunDegrees: 0.5 });

/** "#rrggbb" → sRGB 0–1 channels into `out` at `at` (an invalid colour counts as white). */
function srgbInto(hex: string, out: number[], at: number): void {
  const v = /^#[0-9a-fA-F]{6}$/.test(hex) ? parseInt(hex.slice(1), 16) : 0xffffff;
  out[at] = ((v >> 16) & 255) / 255;
  out[at + 1] = ((v >> 8) & 255) / 255;
  out[at + 2] = (v & 255) / 255;
}

/**
 * Whether two skies' bake inputs differ past `SKY_REBAKE_THRESHOLD`
 * (gradient: the three colours as sRGB channels; procedural: turbidity,
 * rayleigh, Mie coefficient and direction, the unit sun direction, then the
 * clouds' coverage and density).
 */
export function skyInputsDiffer(mode: 'gradient' | 'procedural', a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return true;
  if (mode === 'gradient') {
    for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i]! - b[i]!) > SKY_REBAKE_THRESHOLD.color) return true;
    return false;
  }
  for (let i = 0; i < 4; i += 1) {
    const scale = Math.max(Math.abs(a[i]!), Math.abs(b[i]!), 1e-6);
    if (Math.abs(a[i]! - b[i]!) > SKY_REBAKE_THRESHOLD.relative * scale) return true;
  }
  // The clouds' coverage and density (shares, 0–1) as a colour channel is.
  for (let i = 7; i < a.length; i += 1) if (Math.abs(a[i]! - b[i]!) > SKY_REBAKE_THRESHOLD.color) return true;
  const dot = a[4]! * b[4]! + a[5]! * b[5]! + a[6]! * b[6]!;
  return dot < Math.cos(THREE.MathUtils.degToRad(SKY_REBAKE_THRESHOLD.sunDegrees));
}

/** A physical sky's numbers, its sun given (the key light's or its own angles). */
function physicalSkyParams(sky: SkyLike, sun: THREE.Vector3): SkyParams {
  return {
    turbidity: sky.turbidity ?? 6,
    rayleigh: sky.rayleigh ?? 1.5,
    mieCoefficient: sky.mieCoefficient ?? 0.005,
    mieDirectionalG: sky.mieDirectionalG ?? 0.8,
    sun,
    cloudCoverage: sky.cloudCoverage ?? SKY_DEFAULTS.cloudCoverage,
    cloudDensity: sky.cloudDensity ?? SKY_DEFAULTS.cloudDensity,
  };
}

/** A gradient or procedural sky's bake inputs into `out` (see `skyInputsDiffer`; a procedural sky's from its `params`). */
function skyInputs(sky: SkyLike, out: number[], params?: SkyParams): void {
  out.length = 0;
  if (sky.mode === 'gradient') {
    srgbInto(sky.topColor ?? '#3d7cd6', out, 0);
    srgbInto(sky.horizonColor ?? '#bfe3ff', out, 3);
    srgbInto(sky.bottomColor ?? '#757575', out, 6);
  } else if (sky.mode === 'procedural' && params !== undefined) {
    out.push(params.turbidity, params.rayleigh, params.mieCoefficient, params.mieDirectionalG, params.sun.x, params.sun.y, params.sun.z, params.cloudCoverage, params.cloudDensity);
  }
}

let reflectionsUrl: ReturnType<typeof reflectionsFlag> | undefined;
/** `?reflections=0` (none) or `?reflections=screen` (no traced rays): comparisons of what they cost and change. */
function reflectionsFromUrl(): ReturnType<typeof reflectionsFlag> {
  if (reflectionsUrl === undefined) reflectionsUrl = reflectionsFlag(pageSearch());
  return reflectionsUrl;
}

/** A grading LUT strip as the post stack samples it: data, not colour; one level, filtered. */
function lutTexture(t: THREE.Texture): THREE.Texture {
  const lut = t.clone();
  lut.colorSpace = THREE.NoColorSpace;
  lut.flipY = false;
  lut.generateMipmaps = false;
  lut.minFilter = THREE.LinearFilter;
  lut.needsUpdate = true;
  return lut;
}

/** The reflections a level draws on this renderer (null: none; WebGL 2 keeps the environment and probes). */
function reflectionsWanted(renderer: WebGPURenderer, level: QualityLevelConfig): 'medium' | 'high' | null {
  const q = levelLighting(level).reflections;
  const webgpu = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend === true;
  return q === 'off' || !webgpu || reflectionsFromUrl() === 'off' ? null : q;
}

/** Whether a stack drawn with `o` has the upscale stage (below scale 1, or under dynamic resolution). */
const upscaled = (o: RenderOptions): boolean => o.scale < 1 || o.dynamic;

let taauUrl: TaauFlag | undefined;
/** `?taau=0` (the look's own FXAA or SMAA in its place) or `?taau=motion` (the motion vectors shown). */
function taauFromUrl(): TaauFlag {
  if (taauUrl === undefined) taauUrl = taauFlag(pageSearch());
  return taauUrl;
}

/**
 * The anti-aliasing a kind draws as on this renderer: the temporal upscale
 * only on WebGPU and in a view drawn frame after frame. Elsewhere the look's
 * own kind (`own`: what the look names before its level laid TAAU over it),
 * so WebGL 2 and the Scene view keep the look's FXAA or SMAA; SMAA for a look
 * that names TAAU itself.
 *
 * A level that draws below the full resolution and names TAAU upscales by it
 * even where the look has no anti-aliasing (`aa` none): the spatial upscale
 * in its place sharpens the far field's fine contour bands and rims every
 * edge, where the temporal one resolves them. Where TAAU cannot draw such a
 * frame keeps the spatial upscale over MSAA it had (no FXAA or SMAA added).
 */
function drawnAntialias(aa: NonNullable<PostLike['antialias']>, own: PostLike['antialias'], renderer: WebGPURenderer, render: RenderOptions, level: QualityLevelConfig): 'none' | 'fxaa' | 'smaa' | 'taau' {
  const upscaleTaau = aa === 'none' && level.post?.antialias === 'taau' && upscaled(render);
  if (aa !== 'taau' && !upscaleTaau) return aa;
  const webgpu = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend === true;
  if (webgpu && render.temporal && taauFromUrl() !== 'off') return 'taau';
  if (upscaleTaau) return 'none';
  return own === 'fxaa' ? 'fxaa' : 'smaa';
}

/** The passes and effects a look at a level wants drawn (the post stack's key). */
/**
 * `fogVolumes`: the tier's lamp points and what the fog volumes' light reads of the scene's lights (fog-light.ts
 * `fogLightKey`), null with no volume;
 * `fogMarch`: the march's tier row and what its light reads, null while no density window holds gas.
 */
interface PostWanted { bloom: boolean; ssao: boolean; dof: boolean; fogVolumes: string | null; fogMarch: string | null; underwater: boolean; grading: boolean; aa: 'none' | 'fxaa' | 'smaa' | 'taau'; contact: boolean; reflections: 'medium' | 'high' | null; traced: boolean; meter: boolean }

/** The mark of a post stack built (again), with what it is built from: what changed is told by the one before. */
const POST_STACK_MARK = 'tl:post-stack';

const anyPost = (w: PostWanted): boolean => w.bloom || w.ssao || w.dof || w.fogVolumes !== null || w.fogMarch !== null || w.underwater || w.grading || w.aa !== 'none';

/** The effects a look asks for by itself, whatever the level and the world hold. */
function lookEffects(p: PostLike | undefined, ao: boolean): Pick<PostWanted, 'bloom' | 'ssao' | 'dof' | 'grading'> {
  const g = p?.grading;
  return {
    bloom: p?.bloom?.enabled === true,
    ssao: p?.ssao?.enabled === true && ao,
    dof: p?.dof?.enabled === true,
    grading: (g !== undefined && (g.brightness !== undefined || g.contrast !== undefined || g.saturation !== undefined || g.tint !== undefined || g.lut !== undefined || g.lift !== undefined || g.gamma !== undefined || g.gain !== undefined)) || p?.vignette?.enabled === true,
  };
}

/**
 * The stages a stack drawn anyway holds besides what the look and the level want: a stage expected (its water or its
 * fog is in the world, though no view is in it now) is built with the rest and rests, so walking into it builds nothing.
 */
function createStagesAtRest(options: EnvironmentRendererOptions, lightKey: () => string): { held(w: PostWanted): PostWanted; marchKey(m: FogMarchStage | null): string | null; built(march: string | null, key: string): void } {
  let builtMarch: string | null = null;
  const marchKey = (m: FogMarchStage | null): string | null => (m === null ? null : `${m.key}/${lightKey()}`);
  // A march at rest stays as it was built: it draws nothing, so a lamp coming and going builds no stack again for it.
  const resting = (m: FogMarchStage | null): string | null => (m !== null && builtMarch?.startsWith(`${m.key}/`) === true ? builtMarch : marchKey(m));
  return {
    marchKey,
    held: (w) => (anyPost(w) ? { ...w, underwater: w.underwater || options.underwater?.(true) != null, fogMarch: w.fogMarch ?? resting(options.fogMarch?.(true) ?? null) } : w),
    built: (march, key) => {
      builtMarch = march;
      perfMark(POST_STACK_MARK, { key });
    },
  };
}

/**
 * Whether the look itself post-processes: the temporal upscale a level lays on
 * a look without anti-aliasing draws through the stack but is no look effect,
 * so it brings no contact shadows or reflections the look would not draw.
 */
const lookPost = (w: PostWanted, post: PostLike | undefined): boolean => w.bloom || w.ssao || w.dof || w.fogVolumes !== null || w.grading || (w.aa !== 'none' && (post?.antialias ?? 'none') !== 'none');

let contactOff: boolean | null = null;
/** `?contactShadows=0`: none at any level (a comparison of what they cost and change). */
function contactShadowsOff(): boolean {
  contactOff ??= new URLSearchParams(pageSearch()).get('contactShadows') === '0';
  return contactOff;
}

/**
 * The scene's screen-history lights (`screen-history.ts`): the occlusion
 * light (post-ao.ts), the contact shadows' (post-contact-shadows.ts) and the
 * reflections' (post-reflections.ts), each
 * in the scene only while a stack draws it, so lit programs sample no
 * history nobody writes. Their coming and going changes the lights' program
 * key: the lit programs build again on the next frame, as for a shadow map
 * size change.
 */
class ScreenLights {
  ao: ScreenSpaceOcclusion | null = null;
  contact: ContactShadowsLight | null = null;
  reflections: ReflectionsLight | null = null;

  constructor(private readonly scene: THREE.Scene) {}

  /**
   * The lights the next stack draws are in the scene, the others gone; `carried`: the occlusion's history carries
   * the contact shadows (its stage draws). With the reflections the occlusion's row is the reflections' history's
   * first layer (one texture for all three in a lit program).
   */
  keep(ao: boolean, contact: boolean, reflections: boolean, carried: boolean): void {
    this.reflections = this.hold(this.reflections, reflections, () => new ReflectionsLight());
    const host = ao ? this.reflections : null;
    // A light for each other way of keeping them (the lit programs read another texture: a new program key).
    if (this.ao !== null && this.ao.host !== host) this.ao = this.hold(this.ao, false, () => new ScreenSpaceOcclusion());
    this.ao = this.hold(this.ao, ao, () => new ScreenSpaceOcclusion(host));
    const carrier = carried ? this.ao : null;
    if (this.contact !== null && this.contact.carrier !== carrier) this.contact = this.hold(this.contact, false, () => new ContactShadowsLight());
    this.contact = this.hold(this.contact, contact, () => new ContactShadowsLight(carrier));
  }

  private hold<T extends THREE.Light>(light: T | null, wanted: boolean, make: () => T): T | null {
    if (wanted) {
      if (light !== null) return light;
      const made = make();
      this.scene.add(made);
      return made;
    }
    if (light !== null) {
      this.scene.remove(light);
      light.dispose();
    }
    return null;
  }
}

/** The post stack's uniform numbers (grading, vignette, bloom) of a look's post, for the passes `w` draws. */
function postNumbers(post: PostLike | undefined, w: { bloom: boolean; grading: boolean }): Pick<PostPlan, 'grading' | 'bloom'> {
  const g = post?.grading;
  return {
    grading: w.grading
      ? {
          brightness: g?.brightness ?? 0,
          contrast: g?.contrast ?? 0,
          saturation: g?.saturation ?? 0,
          tint: g?.tint ?? '#ffffff',
          lift: g?.lift ?? 0,
          gamma: g?.gamma ?? 1,
          gain: g?.gain ?? 1,
          vignette: post?.vignette?.enabled === true ? (post.vignette.darkness ?? 0.5) : 0,
          vignetteOffset: post?.vignette?.offset ?? 1,
        }
      : null,
    bloom: w.bloom ? { strength: post?.bloom?.strength ?? BLOOM_DEFAULTS.strength, radius: post?.bloom?.radius ?? BLOOM_DEFAULTS.radius, threshold: post?.bloom?.threshold ?? BLOOM_DEFAULTS.threshold } : null,
  };
}

/** The physical sky's uniforms (`PhysicalSky`). */
function setSkyUniforms(mesh: THREE.Mesh, p: SkyParams): void {
  const m = mesh as PhysicalSky;
  m.turbidity.value = p.turbidity;
  m.rayleigh.value = p.rayleigh;
  m.mieCoefficient.value = p.mieCoefficient;
  m.mieDirectionalG.value = p.mieDirectionalG;
  (m.sunPosition.value as THREE.Vector3).copy(p.sun);
  m.cloudCoverage.value = p.cloudCoverage;
  m.cloudDensity.value = p.cloudDensity;
}

/** Toward the sun: away from the key light when the sky follows it, else the sky's own elevation and azimuth. */
function sunDirectionOf(sky: SkyLike, keyLight: readonly [number, number, number] | null): THREE.Vector3 {
  if (sky.sunFromLight !== false && keyLight !== null) return new THREE.Vector3(-keyLight[0], -keyLight[1], -keyLight[2]).normalize();
  const phi = THREE.MathUtils.degToRad(90 - (sky.sunElevation ?? 35));
  const theta = THREE.MathUtils.degToRad(sky.sunAzimuth ?? 160);
  return new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
}

export function createEnvironmentRenderer(renderer: WebGPURenderer, scene: THREE.Scene, options: EnvironmentRendererOptions): EnvironmentRenderer {
  /** The post stack (a RenderPipeline). */
  let pipeline: PostPipeline | null = null;
  let env: EnvironmentLike | null = null;
  /** The environment `set` gave (a blend draws over it; `setBlend(null)` goes back). */
  let baseEnv: EnvironmentLike | null = null;
  let blending = false;
  /** The built sky's structure (mode and images): a sky with the same one changes in place. */
  let builtStruct = '';
  /** The gradient dome's material (its colour uniforms; the image-based lighting is re-baked from it). */
  let gradientMat: THREE.Material | null = null;
  /** Image-based lighting to re-bake (a blend moved the sky past the threshold); frames since the last bake. */
  let iblDirty = false;
  /**
   * The scene the image-based lighting of a gradient or procedural
   * sky is baked from, kept while the sky is: a re-bake renders the same
   * objects (their uniforms updated) into the same target, so the scene's
   * environment texture stays the same object (a new one would rebuild every
   * lit material's nodes) and nothing is allocated or compiled per bake.
   */
  let bake: { scene: THREE.Scene; mesh: THREE.Mesh; mode: 'gradient' | 'procedural' } | null = null;
  /** The sky inputs of the last bake, and the sky's inputs now (`skyInputsDiffer`). */
  let bakedInputs: number[] = [];
  const inputsNow: number[] = [];
  let framesSinceBake = 0;
  /** Image-based lighting re-bakes of a sky changed in place (a blend, a moved sun light; diagnostics). */
  let iblRebakes = 0;
  /** The cross-fade layers by sky structure (a mesh per sky; null: the background). */
  const layers = new Map<string, SkyLayer>();
  let qualityOverride: QualityLevel | null = null;
  let render: RenderOptions = RENDER_OPTIONS_DEFAULT;
  let animating = false;
  const screenLights = new ScreenLights(scene);
  let keyLight: [number, number, number] | null = null;
  let volumes: readonly FogVolumeLike[] = [];
  let width = 1;
  let height = 1;
  let composerKey = '';
  let fallback: string | null = null;
  let passNames: string[] = [];
  /** The MSAA samples of the last built frame path. */
  let samplesNow = renderer.samples;
  // three's PMREM is a cube with a mip chain per roughness: lit surfaces read it with one lookup per term.
  const pmrem = pmremWithOutputsAside(renderer as unknown as OwnTargetRenderer, new NodePMREMGenerator(renderer) as unknown as PmremLike);
  let skyMesh: THREE.Mesh | null = null;
  /** The clouds' travel every physical sky here reads (the live one, cross-fade layers, the lighting bake's copy). */
  const cloudDrift = cloudDriftUniform() as { value: THREE.Vector2 };
  const drift = new CloudDrift();
  const driftNow: [number, number] = [0, 0];
  let skyDome: THREE.Mesh | null = null;
  let envMap: { texture: THREE.Texture; dispose(): void } | null = null;
  /** The cube/equirect background built from a sky texture (freed with the sky). */
  let skyTexture: THREE.Texture | null = null;
  let skyKey = '';
  const textures = new Map<string, Promise<THREE.Texture | null>>();
  let disposed = false;
  /** The scene's own background, put back when a sky goes (a look without a sky after one with a colour sky). */
  const baseBackground = scene.background;
  const heightFog = createHeightFog(scene);
  const exposure = new EnvironmentExposure();
  const stages = new PostStageHides(() => pipeline?.passes ?? [], () => exposure.metering, () => (composerKey = ''));

  const texture = (id: string): Promise<THREE.Texture | null> => {
    let p = textures.get(id);
    if (p === undefined) {
      p = options.loadTexture(id).catch(() => null);
      textures.set(id, p);
    }
    return p;
  };
  /**
   * The level drawn: the override, else the project's (the environment `set`
   * gave carries the levels; a blend's look need not).
   */
  const level = (): QualityLevelConfig => {
    const project = baseEnv ?? env;
    return qualityLevelOf(qualityLevelsOf(project), qualityOverride ?? project?.quality);
  };
  /** The look's post at the level (the same object while neither changes: no allocation per frame). */
  let postMemo: { post: PostLike | undefined; level: QualityLevelConfig; out: PostLike | undefined } | null = null;
  const postNow = (): PostLike | undefined => {
    const p = env?.post;
    const l = level();
    if (postMemo === null || postMemo.post !== p || postMemo.level !== l) postMemo = { post: p, level: l, out: levelPost(p as Parameters<typeof levelPost>[0], l.post) as PostLike | undefined };
    return postMemo.out;
  };

  // ---- sky ---------------------------------------------------------------------
  /**
   * What the built sky is built from: its fields but the turn (a turn is two
   * rotation uniforms, never a new sky, image upload or PMREM bake) and the
   * clouds' start (the drift uniform each frame reads it), and, for a
   * sun that follows it, the key light.
   */
  const skyKeyOf = (sky: SkyLike | undefined): string => {
    if (sky === undefined) return 'null';
    return JSON.stringify(sky, (k, v: unknown) => (k === 'rotation' || k === 'cloudTime' ? undefined : v)) + (sky.sunFromLight !== false ? JSON.stringify(keyLight) : '');
  };
  const sunDirection = (sky: SkyLike): THREE.Vector3 => sunDirectionOf(sky, keyLight);
  const clearSky = (): void => {
    if (skyMesh !== null) {
      scene.remove(skyMesh);
      skyMesh.geometry.dispose();
      (skyMesh.material as THREE.Material).dispose();
      skyMesh = null;
    }
    if (skyDome !== null) {
      scene.remove(skyDome);
      skyDome.geometry.dispose();
      (skyDome.material as THREE.Material).dispose();
      skyDome = null;
    }
    envMap?.dispose();
    envMap = null;
    if (bake !== null) {
      bake.mesh.geometry.dispose();
      // The gradient probe shares the dome's material (disposed with the dome); the procedural bake has its own sky.
      if (bake.mode === 'procedural') (bake.mesh.material as THREE.Material).dispose();
      bake = null;
    }
    bakedInputs = [];
    if (skyTexture !== null) {
      if (scene.background === skyTexture) scene.background = null;
      skyTexture.dispose();
      skyTexture = null;
    }
    scene.environment = null;
    scene.background = baseBackground;
    const s = scene as THREE.Scene & { environmentIntensity?: number; backgroundIntensity?: number };
    s.environmentIntensity = 1;
    s.backgroundIntensity = 1;
    gradientMat = null;
    builtStruct = '';
    iblDirty = false;
  };
  const applyEnvIntensity = (sky: SkyLike): void => {
    const s = scene as THREE.Scene & { environmentIntensity?: number; backgroundIntensity?: number };
    s.environmentIntensity = sky.environmentIntensity ?? 1;
    s.backgroundIntensity = sky.intensity ?? 1;
  };
  const buildSky = (): void => {
    const sky = env?.sky;
    applySkyRotation(scene, skyRotationRadians(sky));
    const key = skyKeyOf(sky);
    if (key === skyKey) return;
    skyKey = key;
    clearSky();
    if (sky === undefined) return;
    builtStruct = skyStruct(sky);
    applyEnvIntensity(sky);
    if (sky.mode === 'color') {
      scene.background = new THREE.Color(sky.color ?? '#7ec8ff');
      return;
    }
    if (sky.mode === 'procedural') {
      // three's TSL sky, and image-based lighting from a copy of it.
      const params = procParams(sky);
      skyMesh = createSkyMesh(params, cloudDrift);
      scene.background = null;
      scene.add(heldDraw(skyMesh));
      const tmp = new THREE.Scene();
      const clone = createSkyMesh(params, cloudDrift);
      tmp.add(clone);
      bake = { scene: tmp, mesh: clone, mode: 'procedural' };
      bakeIbl(sky);
      return;
    }
    if (sky.mode === 'gradient') {
      const top = new THREE.Color(sky.topColor ?? '#3d7cd6');
      const horizon = new THREE.Color(sky.horizonColor ?? '#bfe3ff');
      const bottom = new THREE.Color(sky.bottomColor ?? '#757575'); // neutral grey below the horizon: no ground colour is assumed
      // On the far plane: a camera whose far plane is nearer than the dome still sees the sky.
      const mat = gradientSkyMaterial(top, horizon, bottom);
      gradientMat = mat;
      skyDome = gradientDome(mat);
      scene.background = null;
      scene.add(heldDraw(skyDome));
      const tmp = new THREE.Scene();
      const probe = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), mat);
      tmp.add(probe);
      bake = { scene: tmp, mesh: probe, mode: 'gradient' };
      bakeIbl(sky);
      return;
    }
    // texture: an equirect image or six faces.
    if (sky.cube !== undefined && sky.cube.length === 6) {
      void Promise.all(sky.cube.map((id) => texture(id))).then((faces) => {
        if (disposed || key !== skyKey || faces.some((f) => f === null)) return;
        const cube = new THREE.CubeTexture(faces.map((f) => (f as THREE.Texture).image));
        cube.colorSpace = THREE.SRGBColorSpace;
        cube.needsUpdate = true;
        skyTexture = cube;
        scene.background = cube;
        envMap = pmrem.fromCubemap(cube);
        scene.environment = envMap.texture;
        options.onChange?.();
      });
    } else if (sky.texture !== undefined) {
      void texture(sky.texture).then((t) => {
        if (t === null || disposed || key !== skyKey) return;
        // The sky image goes through a canvas: WebGL ignores flipY for an
        // ImageBitmap but applies it to a canvas, and the equirect lookup
        // wants the image flipped (v = 1 at the top row) like any three
        // texture.
        let image: unknown = t.image;
        const src = image as { width?: number; height?: number };
        if (typeof document !== 'undefined' && src.width !== undefined && src.height !== undefined && typeof HTMLCanvasElement !== 'undefined' && !(image instanceof HTMLCanvasElement)) {
          const c = document.createElement('canvas');
          c.width = src.width;
          c.height = src.height;
          const g = c.getContext('2d');
          if (g !== null) {
            g.drawImage(image as CanvasImageSource, 0, 0);
            image = c;
          }
        }
        const eq = new THREE.Texture(image as HTMLImageElement);
        eq.mapping = THREE.EquirectangularReflectionMapping;
        eq.colorSpace = THREE.SRGBColorSpace;
        eq.flipY = true;
        eq.needsUpdate = true;
        skyTexture = eq;
        scene.background = eq;
        envMap = pmrem.fromEquirectangular(eq);
        scene.environment = envMap.texture;
        options.onChange?.();
      });
    }
  };

  // ---- Blends (the sky in place, cross-fade layers) ----------------------------
  const procParams = (sky: SkyLike): SkyParams => physicalSkyParams(sky, sunDirection(sky));
  /**
   * Bake the image-based lighting from the bake scene (its sky as `sky` is
   * now): into the target of the last bake when there is one.
   */
  const bakeIbl = (sky: SkyLike): void => {
    if (bake === null) return;
    const params = bake.mode === 'procedural' ? procParams(sky) : undefined;
    if (params !== undefined) setSkyUniforms(bake.mesh, params);
    envMap = pmrem.fromScene(bake.scene, 0, 0.1, bake.mode === 'procedural' ? 10000 : 100, envMap !== null ? { renderTarget: envMap } : {});
    scene.environment = countEnvironmentBake(envMap.texture);
    skyInputs(sky, bakedInputs, params);
  };
  /** Re-bake the image-based lighting from the sky as it is now (a blend moved it past the threshold). */
  const rebakeIbl = (): void => {
    iblDirty = false;
    framesSinceBake = 0;
    const sky = env?.sky;
    if (sky === undefined || layers.size > 0 || bake === null || bake.mode !== sky.mode) return;
    iblRebakes += 1;
    bakeIbl(sky);
  };
  /** The built sky takes this sky's numbers (same structure): uniforms, a background colour, intensities. */
  const updateSkyInPlace = (sky: SkyLike): void => {
    applyEnvIntensity(sky);
    if (sky.mode === 'gradient' && gradientMat !== null) {
      const u = gradientSkyUniforms(gradientMat);
      u?.top.value.set(sky.topColor ?? '#3d7cd6');
      u?.horizon.value.set(sky.horizonColor ?? '#bfe3ff');
      u?.bottom.value.set(sky.bottomColor ?? '#757575');
      skyInputs(sky, inputsNow);
      iblDirty = skyInputsDiffer('gradient', inputsNow, bakedInputs);
    } else if (sky.mode === 'procedural' && skyMesh !== null) {
      const p = procParams(sky);
      setSkyUniforms(skyMesh, p);
      skyInputs(sky, inputsNow, p);
      iblDirty = skyInputsDiffer('procedural', inputsNow, bakedInputs);
    } else if (sky.mode === 'color' && (scene.background as THREE.Color | null)?.isColor === true) {
      (scene.background as THREE.Color).set(sky.color ?? '#7ec8ff');
    }
    applySkyRotation(scene, skyRotationRadians(sky));
    // The static path's key follows (a later `set` with this sky changes nothing).
    skyKey = skyKeyOf(sky);
  };
  const disposeLayer = (l: SkyLayer): void => {
    if (l.mesh !== null) {
      scene.remove(l.mesh);
      l.mesh.geometry.dispose();
    }
    l.material?.dispose();
    l.env?.dispose();
    l.image?.dispose();
  };
  const disposeLayers = (): void => {
    for (const l of layers.values()) disposeLayer(l);
    layers.clear();
  };
  /** One cross-fade layer's mesh (built once per sky structure; its numbers updated per frame). */
  const layerFor = (key: string, sky: SkyLike | null): SkyLayer => {
    const had = layers.get(key);
    if (had !== undefined) return had;
    const rec: SkyLayer = { mesh: null, material: null, env: null, image: null };
    layers.set(key, rec);
    if (sky === null) return rec;
    const addDome = (material: THREE.Material): void => {
      material.transparent = true;
      material.opacity = 0;
      rec.material = material;
      rec.mesh = gradientDome(material);
      scene.add(heldDraw(rec.mesh));
    };
    if (sky.mode === 'gradient') {
      const mat = gradientSkyMaterial(new THREE.Color(sky.topColor ?? '#3d7cd6'), new THREE.Color(sky.horizonColor ?? '#bfe3ff'), new THREE.Color(sky.bottomColor ?? '#757575'));
      addDome(mat);
      const tmp = new THREE.Scene();
      const probe = new THREE.SphereGeometry(10, 32, 16);
      tmp.add(new THREE.Mesh(probe, mat));
      rec.env = pmrem.fromScene(tmp, 0, 0.1, 100);
      probe.dispose();
    } else if (sky.mode === 'color') {
      addDome(imageSkyMaterial({ color: new THREE.Color(sky.color ?? '#7ec8ff') }));
    } else if (sky.mode === 'procedural') {
      const params = procParams(sky);
      const mesh = createSkyMesh(params, cloudDrift);
      const material = mesh.material as THREE.Material;
      material.transparent = true;
      material.opacity = 0;
      rec.material = material;
      rec.mesh = mesh;
      scene.add(heldDraw(mesh));
      const tmp = new THREE.Scene();
      const clone = createSkyMesh(params, cloudDrift);
      tmp.add(clone);
      rec.env = pmrem.fromScene(tmp, 0, 0.1, 10000);
      clone.geometry.dispose();
      (clone.material as THREE.Material).dispose();
    } else if (sky.cube !== undefined && sky.cube.length === 6) {
      void Promise.all(sky.cube.map((id) => texture(id))).then((faces) => {
        if (disposed || layers.get(key) !== rec || faces.some((f) => f === null)) return;
        const cube = new THREE.CubeTexture(faces.map((f) => (f as THREE.Texture).image));
        cube.colorSpace = THREE.SRGBColorSpace;
        cube.needsUpdate = true;
        rec.image = cube;
        addDome(imageSkyMaterial({ cube }));
        rec.env = pmrem.fromCubemap(cube);
        options.onChange?.();
      });
    } else if (sky.texture !== undefined) {
      void texture(sky.texture).then((t) => {
        if (t === null || disposed || layers.get(key) !== rec) return;
        const eq = new THREE.Texture(t.image as HTMLImageElement);
        eq.colorSpace = THREE.SRGBColorSpace;
        eq.flipY = true;
        eq.needsUpdate = true;
        rec.image = eq;
        addDome(imageSkyMaterial({ equirect: eq }));
        const refl = eq.clone();
        refl.mapping = THREE.EquirectangularReflectionMapping;
        refl.needsUpdate = true;
        rec.env = pmrem.fromEquirectangular(refl);
        options.onChange?.();
      });
    }
    return rec;
  };
  /**
   * Cross-fade: every sky a dome over the background, drawn in order with
   * opacity = its weight over the weights drawn so far (so the picture is the
   * weighted mix); the image-based lighting is the heaviest sky's.
   */
  const applyLayers = (list: readonly { readonly sky: SkyLike | null; readonly weight: number }[]): void => {
    if (builtStruct !== '' || skyMesh !== null || skyDome !== null || envMap !== null || skyTexture !== null) {
      clearSky();
      skyKey = '';
    }
    const wantedKeys = new Set<string>();
    let drawn = 0;
    let heaviest: { key: string; weight: number; sky: SkyLike | null } = { key: '-', weight: -1, sky: null };
    list.forEach((entry, i) => {
      const key = entry.sky === null ? '-' : skyStruct(entry.sky);
      wantedKeys.add(key);
      const l = layerFor(key, entry.sky);
      if (entry.weight > heaviest.weight) heaviest = { key, weight: entry.weight, sky: entry.sky };
      drawn += entry.weight;
      if (entry.sky === null) return;
      const opacity = drawn <= 0 ? 0 : entry.weight / drawn;
      if (l.material !== null) {
        l.material.opacity = opacity;
        if (entry.sky.mode === 'gradient') {
          const u = gradientSkyUniforms(l.material);
          u?.top.value.set(entry.sky.topColor ?? '#3d7cd6');
          u?.horizon.value.set(entry.sky.horizonColor ?? '#bfe3ff');
          u?.bottom.value.set(entry.sky.bottomColor ?? '#757575');
        } else if (entry.sky.mode === 'color') (l.material as THREE.Material & { color: THREE.Color }).color.set(entry.sky.color ?? '#7ec8ff');
      }
      if (l.mesh !== null) {
        l.mesh.renderOrder = -1000 + i;
        l.mesh.visible = opacity > 0;
        // A dome samples by its local direction: turning the mesh turns the image as the background's rotation does.
        const turn = skyRotationRadians(entry.sky);
        if (l.mesh.rotation.y !== turn) {
          l.mesh.rotation.y = turn;
          l.mesh.updateMatrixWorld(true);
        }
      }
    });
    for (const [key, l] of [...layers.entries()]) {
      if (wantedKeys.has(key)) continue;
      disposeLayer(l);
      layers.delete(key);
    }
    scene.environment = layers.get(heaviest.key)?.env?.texture ?? null;
    applySkyRotation(scene, skyRotationRadians(heaviest.sky));
    const s = scene as THREE.Scene & { environmentIntensity?: number };
    s.environmentIntensity = heaviest.sky?.environmentIntensity ?? 1;
    scene.background = baseBackground;
  };

  // ---- fog -----------------------------------------------------------------------
  const applyFog = (): void => {
    const f = env?.fog;
    // The height fog (with the classic one in its node when both are on); its sun: the key light's, else a physical sky's.
    const sky = env?.sky;
    heightFog.setSun(keyLight !== null ? [-keyLight[0], -keyLight[1], -keyLight[2]] : sky?.mode === 'procedural' ? sunDirection(sky).toArray() : null);
    heightFog.apply(f, env?.heightFog);
    if (f === undefined || f.mode === 'none') {
      scene.fog = null;
      return;
    }
    // The same kind of fog changes in place (a new fog object would mean new programs).
    const cur = scene.fog as THREE.Fog | THREE.FogExp2 | null;
    if (f.mode === 'linear' && cur instanceof THREE.Fog) {
      cur.color.set(f.color);
      cur.near = f.near ?? 10;
      cur.far = f.far ?? 120;
      return;
    }
    if (f.mode === 'exp2' && cur instanceof THREE.FogExp2) {
      cur.color.set(f.color);
      cur.density = f.density ?? 0.01;
      return;
    }
    scene.fog = f.mode === 'linear' ? new THREE.Fog(f.color, f.near ?? 10, f.far ?? 120) : new THREE.FogExp2(f.color, f.density ?? 0.01);
  };

  // ---- post ----------------------------------------------------------------------
  const resting = createStagesAtRest(options, () => fogLightKey(fogLightSources(postSceneLights(renderer, scene))));
  const wanted = (): PostWanted => resting.held(wantedNow());
  const wantedNow = (): PostWanted => {
    const p = postNow();
    return {
      ...lookEffects(p, render.ao !== 'off'),
      fogVolumes: volumes.length > 0 ? `${levelLighting(level()).fog.volumeLampPoints}/${fogLightKey(fogLightSources(postSceneLights(renderer, scene)))}` : null, underwater: options.underwater?.() != null, fogMarch: resting.marchKey(options.fogMarch?.() ?? null),
      aa: drawnAntialias(p?.antialias ?? 'none', env?.post?.antialias, renderer, render, level()),
      // Not a post effect of its own: drawn with the look's post effects (it needs the scene pass's depth).
      contact: !contactShadowsOff() && levelLighting(level()).contactShadows,
      // As contact shadows: drawn with the look's post effects. WebGL 2 keeps the environment and probes.
      reflections: reflectionsWanted(renderer, level()),
      traced: reflectionsFromUrl() !== 'screen',
      // Not a post effect: the scene drawn into the stack's texture for the auto-exposure meter (the picture as without).
      meter: exposure.wanted(),
    };
  };

  const takePipeline = (): PostPipeline | null => { const p = pipeline; pipeline = null; passNames = []; return p; };
  const disposePipeline = (): void => { takePipeline()?.dispose(); };
  const buildPipeline = (camera: THREE.Camera): void => {
    const w = wanted();
    // A level without MSAA (the engine's low) draws through a plain scene pass (no samples) even
    // without post effects: WebGPURenderer's own canvas pass always multisamples when it was made to.
    const noMsaa = level().msaa === 0;
    const isPost = anyPost(w);
    // A render scale below 1 (or one dynamic resolution may lower) draws through the pipeline's upscale.
    const upscaling = render.scale < 1 || render.dynamic;
    const scenePasses = options.scenePasses?.() ?? null;
    const pyramidView = scenePasses?.view() ?? null;
    // Without a post stack a colour or sRGB image background is exposed (fixed or adapted) but not tone mapped,
    // as the archived WebGL renderer drew it at exposure 1; WebGPURenderer tone maps the whole frame, so the
    // background is laid under the picture (and metered so, `meterSource`): a colour as a uniform (at any render
    // scale, so Play under a render scale or dynamic resolution shows the sky the Scene view does), an image in
    // its own pass (before a level's TAAU, no look effect). Not yet an image under a render scale (no pixel test
    // of it there): an upscaled frame draws an image background as a post stack does (tone mapped).
    const bg = scene.background as (THREE.Color | THREE.Texture | null) & { isColor?: boolean; isTexture?: boolean };
    const bgKind = bg === null ? null : bg.isColor === true ? 'color' : bg.isTexture === true && (bg as THREE.Texture).colorSpace === THREE.SRGBColorSpace ? 'image' : null;
    const displayBackground = !lookPost(w, postNow()) && hasCurve(renderer.toneMapping) && bgKind !== null && !(bgKind === 'image' && upscaling) ? bgKind : null;
    const post = postNow();
    // The numbers the passes take as uniforms (grading, vignette, bloom) are not part of
    // the key (nor the exposure, a renderer setting): a blend or an edit of them updates the built stack
    // (postParams) instead of rebuilding it.
    const structure = [post?.toneMapping ?? null, post?.grading?.lut ?? null, post?.ssao ?? null, post?.dof ?? null, post?.antialias ?? null];
    // The scale itself is not in the key: the built stack follows it in place.
    // The level is not in the key: what it changes (the wanted passes, the post, MSAA) is, so a level that draws the
    // same stack rebuilds nothing.
    const key = JSON.stringify({ w, stages: stages.key(), structure, cam: camera.uuid, noMsaa, displayBackground, ao: w.ssao ? render.ao : null, upscale: upscaling ? render.upscale : null, twoPass: scenePasses !== null, view: pyramidView?.key ?? null });
    if (key === composerKey) return;
    composerKey = key;
    resting.built(w.fogMarch, key);
    const prevPipeline = takePipeline();
    samplesNow = renderer.samples;
    const perspective = camera instanceof THREE.PerspectiveCamera;
    // With a post effect only: a frame through the stack for another reason (render scale, culling, no MSAA) looks as without.
    const contact = w.contact && perspective && lookPost(w, post);
    const reflections = w.reflections !== null && perspective && lookPost(w, post) ? w.reflections : null;
    screenLights.keep(w.ssao && perspective, contact, reflections !== null, contact && w.ssao && render.ao !== 'off');
    if (!isPost && !noMsaa && displayBackground === null && !upscaling && scenePasses === null && !w.meter) return void prevPipeline?.dispose();
    const g = post?.grading;
    const plan: PostPlan = {
      ao: w.ssao && perspective && render.ao !== 'off' ? { kind: render.ao, radius: post?.ssao?.radius ?? 0.5, intensity: post?.ssao?.intensity ?? 1 } : null,
      contactShadows: contact,
      reflections: reflections === null ? null : { quality: reflections, traced: w.traced, view: reflectionsFromUrl() === 'view' },
      fogVolumes: w.fogVolumes !== null, fogVolumeLampPoints: levelLighting(level()).fog.volumeLampPoints, underwater: w.underwater ? (options.underwater?.(true) ?? null) : null, fogMarch: w.fogMarch !== null ? (options.fogMarch?.(true) ?? null) : null,
      dof: w.dof && perspective ? { focus: post?.dof?.focus ?? 10, aperture: post?.dof?.aperture ?? 0.002, maxBlur: post?.dof?.maxBlur ?? 0.01 } : null,
      ...postNumbers(post, w),
      aa: w.aa,
      motionView: taauFromUrl() === 'motion',
      displayBackground,
      // The post stack renders without MSAA (as the archived EffectComposer did); a plain frame keeps the renderer's.
      samples: isPost || noMsaa ? 0 : renderer.samples,
      upscale: upscaling ? { filter: render.upscale, scale: render.scale } : null,
      scenePasses,
      pyramidView,
    };
    try {
      const p = buildPostPipeline(renderer, scene, camera, stages.plan(plan), { aoLight: screenLights.ao, contactLight: screenLights.contact, reflectionsLight: screenLights.reflections });
      p.setSize(width, height, renderer.getPixelRatio());
      pipeline = p;
      samplesNow = plan.samples;
      // A plain frame (the background pass, no MSAA at low quality, or only the upscale) is not post-processing.
      passNames = isPost ? [...p.passes] : [];
      fallback = null;
      if (plan.grading !== null && g?.lut !== undefined) {
        void texture(g.lut).then((t) => {
          if (t === null || disposed || pipeline !== p) return;
          p.setLut(lutTexture(t));
          options.onChange?.();
        });
      }
    } catch (e) {
      disposePipeline();
      fallback = `post-processing is off: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
    } finally {
      prevPipeline?.dispose();
    }
  };
  /** The uniform numbers of the post stack from the drawn environment. */
  const postParams = (): Pick<PostPlan, 'grading' | 'bloom'> => postNumbers(postNow(), wanted());
  const volumeBoxes = (): FogVolumeBox[] => fogVolumeBoxes(volumes);

  const self: EnvironmentRenderer = {
    setBlend(next) {
      if (next === null) {
        if (!blending) return;
        blending = false;
        disposeLayers();
        clearSky();
        skyKey = '';
        self.set(baseEnv);
        return;
      }
      blending = true;
      env = next;
      const p = next.post;
      const tone = TONE[p?.toneMapping ?? 'agx'] ?? THREE.NoToneMapping;
      if (renderer.toneMapping !== tone) renderer.toneMapping = tone;
      renderer.toneMappingExposure = p?.exposure ?? 1;
      applyFog();
      if (next.skyLayers !== undefined && next.skyLayers.length > 1) applyLayers(next.skyLayers);
      else {
        if (layers.size > 0) disposeLayers();
        const sky = next.sky;
        if (sky !== undefined && builtStruct !== '' && builtStruct === skyStruct(sky)) updateSkyInPlace(sky);
        else buildSky();
      }
      options.onChange?.();
    },
    set(next) {
      baseEnv = next;
      if (blending) return; // a blend draws over it; `setBlend(null)` goes back to it
      env = next;
      const p = next?.post;
      renderer.toneMapping = TONE[p?.toneMapping ?? (next === null ? 'none' : 'agx')] ?? THREE.NoToneMapping;
      renderer.toneMappingExposure = p?.exposure ?? 1;
      buildSky();
      applyFog();
      // The pipeline's key holds everything it is built from (a sky colour edit
      // does not rebuild and recompile it).
      options.onChange?.();
    },
    setKeyLightDirection(direction) {
      const same = JSON.stringify(direction) === JSON.stringify(keyLight);
      keyLight = direction === null ? null : [direction[0], direction[1], direction[2]];
      if (same) return;
      applyFog();
      // A sun that follows the light moves in place (no new sky; the lighting is re-baked a little later).
      const sky = env?.sky;
      if (sky !== undefined && sky.mode === 'procedural' && sky.sunFromLight !== false && skyMesh !== null && layers.size === 0) updateSkyInPlace(sky);
      else if (layers.size === 0) buildSky();
    },
    setAnimating(on) {
      animating = on;
    },
    driftClouds(seconds, wind) {
      const sky = env?.sky;
      if (sky === undefined || sky.mode !== 'procedural') return;
      drift.at(seconds, wind, sky.cloudTime ?? SKY_DEFAULTS.cloudTime, driftNow);
      cloudDrift.value.set(driftNow[0], driftNow[1]);
    },
    setFogVolumes(list) {
      const changedCount = (list.length > 0) !== (volumes.length > 0);
      volumes = list.slice(0, MAX_FOG_VOLUMES);
      if (changedCount) composerKey = '';
    },
    setQuality(id) {
      // The next frame's key says whether the stack changes.
      qualityOverride = id;
    },
    setRender(next) {
      const was = render;
      render = { ...render, ...next };
      // What the stack is built with: the AO kind, the upscale stage, the temporal upscale's view kind.
      if (render.ao !== was.ao || upscaled(render) !== upscaled(was) || render.upscale !== was.upscale || render.temporal !== was.temporal) composerKey = '';
      else if (render.scale !== was.scale) pipeline?.setScale(render.scale);
    },
    needsPipeline: () => render.scale < 1 || render.dynamic || (options.scenePasses?.() ?? null) !== null,
    render(camera, withoutStack = false) {
      if (disposed) return;
      // The lighting of a sky a blend changed, at most every 30th frame (a PMREM bake is not free: a cube render and blur passes);
      // Only once the sky moved past SKY_REBAKE_THRESHOLD from the last bake.
      framesSinceBake += 1;
      if (iblDirty && framesSinceBake >= 30) rebakeIbl();
      buildPipeline(camera);
      pipeline?.setParams(postParams());
      exposure.apply(renderer, postNow()?.exposure ?? 1, performance.now());
      if (pipeline === null) return inPartSpan(PLAIN_RENDER_SPAN, () => renderer.render(scene, camera));
      const stack = pipeline;
      stack.update(camera, volumeBoxes(), keyLight);
      stack.setTemporalHold(!animating);
      if (withoutStack) return inPartSpan(PLAIN_RENDER_SPAN, () => stack.renderPlain());
      inPartSpan(POST_STACK_SPAN, () => stack.render());
      if (stages.metered) exposure.afterFrame(renderer, () => pipeline?.meterSource() ?? null);
    },
    drawsStack: () => !disposed && pipeline !== null,
    looksPost: () => lookPost(wanted(), postNow()),
    compileAsync(camera, objects) {
      if (disposed) return settledPrecompile;
      buildPipeline(camera);
      pipeline?.setParams(postParams());
      if (pipeline === null) return compileIntoTarget(renderer, scene, camera, renderer.getRenderTarget(), renderer.getMRT(), objects);
      pipeline.update(camera, volumeBoxes(), keyLight);
      return pipeline.compileAsync(camera, objects);
    },
    setExposure: (look, loaded) => exposure.set(look, loaded),
    resize(w, h) {
      const nw = Math.max(1, Math.floor(w));
      const nh = Math.max(1, Math.floor(h));
      if (nw === width && nh === height) return; // a same-size resize must not rebuild the post stack
      [width, height] = [nw, nh];
      // The node passes follow the canvas size themselves (only the depth of field's pixel blur needs it).
      pipeline?.setSize(width, height, renderer.getPixelRatio());
    },
    samples: () => samplesNow,
    diagnostics() {
      const upscaled = pipeline !== null && (render.scale < 1 || render.dynamic);
      return {
        post: passNames.length > 0,
        passes: [...passNames],
        fallback,
        quality: level().id,
        samples: samplesNow,
        iblRebakes,
        render: { ao: render.ao, scale: render.scale, dynamic: render.dynamic, upscale: upscaled ? (passNames.includes('taau') ? 'taau' : render.upscale) : null, internal: pipeline?.internalSize() ?? null, taauHolding: pipeline?.temporalHolding() ?? null },
        reflections: screenLights.reflections?.stats ?? null,
        exposure: exposure.diagnostics(renderer.toneMappingExposure),
      };
    },
    dispose() {
      disposed = true;
      disposePipeline();
      screenLights.keep(false, false, false, false);
      disposeLayers();
      clearSky();
      for (const d of [heightFog, stages]) d.dispose();
      exposure.dispose();
      pmrem.dispose();
    },
  };
  return self;
}
