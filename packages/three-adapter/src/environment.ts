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
import type { WebGPURenderer } from 'three/webgpu';
import { SKY_DEFAULTS } from '@thirdlight/runtime';
import { AMBIENT_OCCLUSION_DEFAULT, levelPost, qualityLevelOf, qualityLevelsOf, type DrawnQualityLevel, type QualityLevelConfig } from '@thirdlight/project-model';

import { CloudDrift, type CloudWind } from './cloud-drift';

import type { ReflectionStats } from './post-reflections';
import type { UpscaleFilter } from './post-upscale';
import type { ScenePasses } from './occlusion-passes';
import { createSceneFog, type HeightFogLike } from './height-fog';
import type { TurnsLike } from './light-abilities';
import { EnvironmentPost, type NextPictureLike } from './environment-post';
import { cloudDriftUniform, compileIntoTarget, SETTLED_PRECOMPILE as settledPrecompile, type Precompile, withPipelines } from './environment-nodes';
import { EnvironmentSky } from './environment-sky';
import type { UnderwaterStage } from './fluid-underwater';
import type { FogMarchStage } from './fog-march';
import { EnvironmentExposure, type ExposureDiagnostics } from './environment-exposure';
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
import type { CameraFocus, ExposureLook } from '@thirdlight/runtime';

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
  readonly dof?: { readonly enabled: boolean; readonly focus?: number; readonly followTarget?: boolean; readonly aperture?: number; readonly maxBlur?: number };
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
  return Math.min(knownPixelRatio(devicePixelRatio), cap);
}

const knownPixelRatio = (devicePixelRatio: number | undefined): number => (typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1);

/**
 * The picture that is drawn at the display's own pixels whatever the display is scaled to: a full HD screen's, 1920 ×
 * 1200 with the taller kind. A laptop's panel comes scaled to 125 or 150 % and shows as many pixels as at 100 %.
 */
const FULL_SCREEN_PIXELS = 1920 * 1200;
/** How many times the pixels its quality level allows a sharp picture may have, past a full HD screen's. */
const SHARP_PIXELS_MOST = 2;

/** How a sharp picture lies on the display. */
export interface SharpFit {
  /** The display's pixels one drawn pixel covers, each way: a whole number, as part of one is drawn soft or uneven. */
  readonly step: number;
  /** The drawing buffer. */
  readonly width: number;
  readonly height: number;
  /** Drawn pixels a CSS pixel. */
  readonly ratio: number;
}

/**
 * The size a sharp picture is drawn at on a canvas that covers `width` × `height` of the display's own pixels.
 *
 * As fine as whole steps allow, but not much finer than the quality level draws (`cap`, its drawn pixels a CSS pixel):
 * that a scaled display has more is no reason to draw them all. On a 4K screen scaled to 150 % that means one for each
 * 2 × 2 of the display's; on a full HD one, one for each.
 */
export function sharpFit(width: number, height: number, devicePixelRatio: number | undefined, cap: number = MAX_RENDER_PIXEL_RATIO): SharpFit {
  const dpr = knownPixelRatio(devicePixelRatio);
  const allowed = Math.max(FULL_SCREEN_PIXELS, SHARP_PIXELS_MOST * width * height * (cap / dpr) ** 2);
  let step = Math.max(1, Math.floor(dpr / cap));
  if ((width * height) / step ** 2 > allowed) step += 1;
  return { step, width: Math.max(1, Math.round(width / step)), height: Math.max(1, Math.round(height / step)), ratio: dpr / step };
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
  /** The largest scale the stack is drawn at while its scale steps (absent: `scale`): its textures are made for that one and stay. */
  readonly most?: number;
  readonly upscale: UpscaleFilter;
  /**
   * The view draws frame after frame (Play, an export), so the temporal
   * upscale can run where the look asks for it; a view drawn on demand (the
   * editor's Scene view, previews) draws the look's own FXAA or SMAA in its place.
   */
  readonly temporal: boolean;
  /**
   * Sharp pixels (the project's `sharp_pixels`): nothing smooths the picture over time or moves a texel. The 3D
   * world's edges are multisampled where the frame keeps its samples, else smoothed by SMAA round what sprites drew.
   */
  readonly sharp: boolean;
}
export const RENDER_OPTIONS_DEFAULT: RenderOptions = Object.freeze({ ao: AMBIENT_OCCLUSION_DEFAULT, scale: 1, dynamic: false, upscale: 'fsr1', temporal: false, sharp: false });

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
  scenePasses?: (camera: THREE.Camera) => ScenePasses | null;
  /** The game has sprites: the temporal upscale looks after what lies beside them. */
  pictures?: boolean;
  /** The view under a fluid's surface (null: no view draws liquid): drawn through the post stack while some view does. */
  underwater?: (expected?: boolean) => UnderwaterStage | null;
  /** Fog's march (null: no view's density window holds gas): drawn through the post stack while some view's does. */
  fogMarch?: (expected?: boolean) => FogMarchStage | null;
  /**
   * When the programs of what is on the screen may change, and the looks the game may go to as it stands: what they
   * need of the sky's light, the fog and the post stack is there when they come (absent: it is built where it is first
   * drawn). `next` makes everything in view ready for another stack while the frames go on with the one there is
   * (absent: the first frame through it makes it).
   */
  ahead?: { readonly turns: TurnsLike; readonly next?: NextPictureLike; toCome(): Iterable<Pick<EnvironmentLayerLike, 'sky' | 'fog' | 'heightFog' | 'post'>> };
}

/** A further picture of the scene (a split screen's), drawn in the same frame. */
export interface PictureBeside {
  readonly camera: THREE.Camera;
  /** This frame draws it (false: nobody sees it now). */
  readonly shown: boolean;
  /** Draw it: `draw` with the renderer on its canvas. (Not called while what it is drawn with is still being made.) */
  draw(draw: () => void): void;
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
  /** Draw at this level (a player's, a game-control command's, the device's); null: the environment's own. */
  setQuality(level: DrawnQualityLevel | null): void;
  /** The render settings (unset parts keep their value). A scale change alone rebuilds nothing when `dynamic` is on. */
  setRender(options: Partial<RenderOptions>): void;
  /** Whether frames go through the post pipeline for the render scale or the two-pass frame alone (a host draws through this renderer then). */
  needsPipeline(): boolean;
  /**
   * `withoutStack`: a measurement's frame without the post stack (gpu-headroom.ts's `post` hide): the scene pass as
   * the stack draws it and one quad onto the canvas, nothing between them, and no exposure meter read (the exposure
   * held stays). A frame drawn with no stack is the same either way.
   * `beside`: the further pictures of the scene (the same list until one comes or goes), drawn before this one.
   * `enter`: told the camera of each picture before it is drawn, this one's last: what the scene has one of, and each
   * picture its own values for, takes that picture's.
   */
  render(camera: THREE.Camera, withoutStack?: boolean, beside?: readonly PictureBeside[], enter?: (camera: THREE.Camera) => void): void;
  /** Whether frames draw through a post stack now (what a `withoutStack` frame leaves out). */
  drawsStack(): boolean;
  /** Whether the look drawn now has post effects (its frames go through the stack whatever the render scale). */
  looksPost(): boolean;
  /**
   * Build the node programs and pipelines the next `render`
   * draws the scene with (its post stack's scene pass, or the canvas), ahead
   * of it (`renderer.compileAsync`; the renderer must be initialised); `objects`: those alone (compileIntoTarget).
   * `held`: no frame is drawn until it is through, so the post stack's own passes get theirs too.
   */
  compileAsync(camera: THREE.Camera, objects?: readonly THREE.Object3D[], held?: boolean): Precompile;
  /** The next picture waits for its programs, about to be built: the light of its sky is there first, which is part of every lit one. */
  settle(): void;
  /** Move the physical sky's clouds to the presentation clock `seconds` under the scene's global wind (one uniform write). */
  driftClouds(seconds: number, wind: CloudWind): void;
  /** The next frame shows the look as it is, whatever has to be made for it (a capture). */
  atOnce(): void;
  /** Something in view moves by itself this frame (animated materials): the temporal upscale keeps its jitter. */
  setAnimating(on: boolean): void;
  /**
   * The auto-exposure of the camera on screen (null: the look's fixed exposure) and whether any loaded camera
   * has one (the stack then keeps the scene in a texture for the meter, so a camera switch builds nothing).
   * `camera`: the picture's (absent: the first one's), here and below.
   */
  setExposure(look: ExposureLook | null, loaded: boolean, camera?: THREE.Camera): void;
  /** The adapted exposure drawn with last (null: none adapts). */
  adaptedExposure(camera?: THREE.Camera): number | null;
  /** Draw so near (0-1) to another picture's exposure (null: it has none). */
  exposeNear(value: number | null, share: number, camera?: THREE.Camera): void;
  /** Where the target of the camera on screen is (null: it has none): what a look whose depth of field follows it is focused on. */
  setFocus(focus: CameraFocus | null, camera: THREE.Camera): void;
  /** `samples` = the MSAA samples the scene is drawn with (0: none — a level without MSAA, or a post stack with its own anti-aliasing). */
  diagnostics(): { post: boolean; passes: string[]; fallback: string | null; quality: QualityLevel; samples: number; iblRebakes: number; render: { ao: RenderOptions['ao']; scale: number; dynamic: boolean; upscale: UpscaleFilter | 'taau' | null; internal: [number, number] | null; taauHolding: boolean | null }; reflections: ReflectionStats | null; exposure: ExposureDiagnostics };
  /** The MSAA samples of the last frame path (allocation-free, for a per-frame read). */
  samples(): number;
  dispose(): void;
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

const NONE_BESIDE: readonly PictureBeside[] = Object.freeze([]);
/** (Before the first frame: whether there are passes at all is the same for every picture.) */
const NO_CAMERA = new THREE.PerspectiveCamera();

export function createEnvironmentRenderer(renderer: WebGPURenderer, scene: THREE.Scene, options: EnvironmentRendererOptions): EnvironmentRenderer {
  let env: EnvironmentLike | null = null;
  /** The environment `set` gave (a blend draws over it; `setBlend(null)` goes back). */
  let baseEnv: EnvironmentLike | null = null;
  let blending = false;
  let qualityOverride: DrawnQualityLevel | null = null;
  let animating = false;
  /** The sky, the sun or the look changed since the last frame drawn (a still view may not hold its picture: `post-taau.ts`). */
  let changing = false;
  let keyLight: [number, number, number] | null = null;
  /** The clouds' travel every physical sky here reads (the ones on the screen, and the one its light is made from). */
  const cloudDrift = cloudDriftUniform() as { value: THREE.Vector2 };
  const drift = new CloudDrift();
  const driftNow: [number, number] = [0, 0];
  const textures = new Map<string, Promise<THREE.Texture | null>>();
  let disposed = false;
  const sceneFog = createSceneFog(scene, options.ahead);
  /** How bright each picture is: the first one's, and by their cameras the further ones'. */
  const exposure = new EnvironmentExposure();
  const beside = new Map<THREE.Camera, EnvironmentExposure>();
  const exposureOf = (camera: THREE.Camera | undefined): EnvironmentExposure => (camera === undefined ? exposure : (beside.get(camera) ?? exposure));
  let pictures: { readonly camera: THREE.Camera; readonly beside: readonly PictureBeside[]; readonly cameras: readonly THREE.Camera[] } | null = null;
  /** The cameras of the pictures there are, the first one's first. */
  const camerasOf = (camera: THREE.Camera, further: readonly PictureBeside[]): readonly THREE.Camera[] => {
    if (pictures?.camera === camera && pictures.beside === further) return pictures.cameras;
    for (const gone of beside.keys()) {
      if (further.some((q) => q.camera === gone)) continue;
      beside.get(gone)!.dispose();
      beside.delete(gone);
    }
    pictures = { camera, beside: further, cameras: [camera, ...further.map((q) => q.camera)] };
    return pictures.cameras;
  };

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
  const level = (): DrawnQualityLevel => {
    const project = baseEnv ?? env;
    return qualityOverride ?? qualityLevelOf(qualityLevelsOf(project), project?.quality);
  };
  /** The look's post at the level (the same object while neither changes: no allocation per frame). */
  let postMemo: { post: PostLike | undefined; level: DrawnQualityLevel; out: PostLike | undefined } | null = null;
  const postNow = (): PostLike | undefined => {
    const p = env?.post;
    const l = level();
    if (postMemo === null || postMemo.post !== p || postMemo.level !== l) postMemo = { post: p, level: l, out: levelPost(p as Parameters<typeof levelPost>[0], l.post) as PostLike | undefined };
    return postMemo.out;
  };
  /** The post stack. */
  const post = new EnvironmentPost({ renderer, scene, options, exposure: { wanted: () => exposure.wanted(), get metering() { return exposure.metering; } }, level, post: postNow, authoredPost: () => env?.post, texture }, RENDER_OPTIONS_DEFAULT);

  const sky = new EnvironmentSky({ renderer: renderer as unknown as ConstructorParameters<typeof EnvironmentSky>[0]['renderer'], scene, drift: cloudDrift, loadTexture: texture, ...(options.onChange !== undefined ? { onChange: options.onChange } : {}), ...(options.ahead !== undefined ? { ahead: options.ahead } : {}) });

  /** The drawn look's fogs, and the sun its height fog glows towards: the key light's, else a physical sky's. */
  const applyFog = (): void => {
    sceneFog.setSun(sky.towardSun()?.toArray() ?? null);
    sceneFog.apply(env);
  };

  const self: EnvironmentRenderer = {
    setBlend(next) {
      if (next === null) {
        if (!blending) return;
        blending = false;
        self.set(baseEnv);
        return;
      }
      changing = true;
      blending = true;
      env = next;
      const p = next.post;
      const tone = TONE[p?.toneMapping ?? 'agx'] ?? THREE.NoToneMapping;
      if (renderer.toneMapping !== tone) renderer.toneMapping = tone;
      renderer.toneMappingExposure = p?.exposure ?? 1;
      sky.show(next.skyLayers !== undefined && next.skyLayers.length > 0 ? next.skyLayers : [{ sky: next.sky ?? null, weight: 1 }]);
      applyFog();
      options.onChange?.();
    },
    set(next) {
      baseEnv = next;
      if (blending) return; // a blend draws over it; `setBlend(null)` goes back to it
      changing = true;
      env = next;
      const p = next?.post;
      renderer.toneMapping = TONE[p?.toneMapping ?? (next === null ? 'none' : 'agx')] ?? THREE.NoToneMapping;
      renderer.toneMappingExposure = p?.exposure ?? 1;
      sky.show([{ sky: next?.sky ?? null, weight: 1 }]);
      applyFog();
      // The pipeline's key holds everything it is built from (a sky colour edit
      // does not rebuild and recompile it).
      options.onChange?.();
    },
    setKeyLightDirection(direction) {
      const same = JSON.stringify(direction) === JSON.stringify(keyLight);
      keyLight = direction === null ? null : [direction[0], direction[1], direction[2]];
      if (same) return;
      changing = true;
      // A sun that follows the light moves in place (no new sky; its light is made again a little later).
      sky.setKeyLight(keyLight);
      applyFog();
    },
    atOnce: () => post.atOnce(),
    setAnimating(on) {
      animating = on;
    },
    driftClouds(seconds, wind) {
      const { physical } = sky;
      if (physical === null) return;
      drift.at(seconds, wind, physical.cloudTime ?? SKY_DEFAULTS.cloudTime, driftNow);
      cloudDrift.value.set(driftNow[0], driftNow[1]);
    },
    setFogVolumes(list) {
      post.setFogVolumes(list);
    },
    setQuality(next) {
      if (next === qualityOverride) return;
      // The next frame's key says whether the stack changes: at once, with the scene's programs (quality-control.ts).
      qualityOverride = next;
      post.atOnce();
    },
    setRender(next) {
      post.setRender(next);
    },
    needsPipeline: () => post.scales || (options.scenePasses?.(pictures?.camera ?? NO_CAMERA) ?? null) !== null,
    render(camera, withoutStack = false, further = NONE_BESIDE, enter) {
      if (disposed) return;
      const now = performance.now();
      const skyComes = sky.frame(now);
      if (sceneFog.frame(now) || skyComes) options.onChange?.();
      post.follow(camerasOf(camera, further));
      const picture = (of: THREE.Camera): void => {
        enter?.(of);
        const own = exposureOf(of);
        own.apply(renderer, postNow()?.exposure ?? 1, now);
        const stack = post.stackOf(of);
        if (stack === null) return inPartSpan(PLAIN_RENDER_SPAN, () => renderer.render(scene, of));
        post.update(of, keyLight);
        stack.setTemporalHold(!(animating || changing || skyComes));
        if (withoutStack) return inPartSpan(PLAIN_RENDER_SPAN, () => post.draw(of, true));
        inPartSpan(POST_STACK_SPAN, () => post.draw(of, false));
        if (post.stages.metered) own.afterFrame(renderer, () => stack.meterSource());
      };
      // The first picture last: what stays set for it (its lights' histories, the renderer's canvas) is what is found between frames.
      for (const q of further) if (q.shown && post.ready(q.camera)) q.draw(() => picture(q.camera));
      picture(camera);
      if (!withoutStack) post.drawn();
      changing = false;
      sky.frameDrawn();
    },
    drawsStack: () => !disposed && post.stack !== null,
    looksPost: () => post.looksPost(),
    compileAsync(camera, objects, held = false) {
      if (disposed) return settledPrecompile;
      const ahead = objects === undefined ? null : (options.ahead?.next?.take(objects) ?? null);
      if (ahead !== null) return ahead;
      sceneFog.frame(performance.now());
      post.follow(pictures?.camera === camera ? pictures.cameras : camerasOf(camera, NONE_BESIDE));
      if (post.stack === null) return compileIntoTarget(renderer, scene, camera, renderer.getRenderTarget(), renderer.getMRT(), objects);
      post.update(camera, keyLight);
      const { stack } = post;
      const job = stack.compileAsync(camera, objects);
      if (!held) return job;
      // The scene's lights are known now, and none of its programs is built: the stack's own passes come first, for the
      // driver takes longest for some of them and makes them beside the scene's.
      return withPipelines(
        job,
        job.aside(() => [...post.makeOwn(), ...(post.stages.metered ? exposure.makeOwn(renderer, () => stack.meterSource()) : [])]),
      );
    },
    settle() {
      if (!disposed) sky.settle(performance.now());
    },
    setExposure(look, loaded, camera) {
      if (camera !== undefined && !beside.has(camera)) beside.set(camera, new EnvironmentExposure());
      exposureOf(camera).set(look, loaded);
    },
    adaptedExposure: (camera) => exposureOf(camera).adapted,
    exposeNear: (value, share, camera) => exposureOf(camera).near(value, share),
    setFocus: (focus, camera) => post.setFocus(camera, focus),
    samples: () => post.samples,
    diagnostics() {
      const { stack, render } = post;
      const passes = post.passes();
      const upscaled = stack !== null && post.scales;
      return {
        post: passes.length > 0,
        passes,
        fallback: post.fallback,
        quality: level().id,
        samples: post.samples,
        iblRebakes: sky.remadeLights,
        render: { ao: render.ao, scale: render.scale, dynamic: render.dynamic, upscale: upscaled ? (passes.includes('taau') ? 'taau' : render.upscale) : null, internal: stack?.internalSize() ?? null, taauHolding: stack?.temporalHolding() ?? null },
        reflections: post.reflectionStats(),
        exposure: exposure.diagnostics(renderer.toneMappingExposure),
      };
    },
    dispose() {
      disposed = true;
      post.dispose();
      sky.dispose();
      sceneFog.dispose();
      for (const e of [exposure, ...beside.values()]) e.dispose();
    },
  };
  return self;
}
