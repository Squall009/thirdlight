/**
 * The environment on three's `WebGPURenderer` (its WebGPU and
 * WebGL 2 backends) — the TSL twins of the WebGL-only pieces of
 * `environment.ts`:
 *
 * - `createSkyMesh`: the physical sky (`physical-sky.ts`: three's `SkyMesh`
 *   with its clouds travelling by the renderer's drift, along the global wind);
 * - `gradientSkyMaterial`: the gradient dome, the archived (WebGL) shader line by line;
 * - `buildPostPipeline`: the post stack as a `RenderPipeline` (three's node
 *   post-processing, renamed from `PostProcessing` in r183) in the archived WebGL
 *   pass order: scene (its lit materials taking the last frame's ambient
 *   occlusion into their indirect light, `post-ao.ts`) → the voxel gas's march
 *   (`fog-march.ts`) → fog volumes → depth of
 *   field (`post-dof.ts`) → bloom → output (tone mapping + sRGB) → grading / LUT / vignette →
 *   SMAA / FXAA → upscale (render scale below 1, `post-upscale.ts`), or the
 *   temporal upscale in place of both (`post-taau.ts`). The fog
 *   volume and grading passes mirror the archived (WebGL) GLSL line by line;
 *   AO, bloom, SMAA, FXAA and FSR 1 are three's TSL display nodes.
 *
 * Pure three.js (`three/webgpu`, `three/tsl`, examples); nothing here needs a
 * GPU until a renderer builds the nodes.
 */
import { LIGHTING_TIER_SETTINGS, MAX_FOG_VOLUMES } from '@thirdlight/project-model';
import * as THREE from 'three';
import {
  abs,
  clamp,
  cubeTexture,
  dot,
  equirectUV,
  exp,
  float,
  floatBitsToUint,
  Fn,
  getViewPosition,
  If,
  int,
  length,
  Loop,
  luminance,
  max,
  min,
  mix,
  modelViewProjection,
  normalize,
  pass,
  positionLocal,
  pow,
  renderOutput,
  select,
  smoothstep,
  texture,
  toneMappingExposure,
  uint,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
  renderGroup,
} from 'three/tsl';
import { MeshBasicNodeMaterial, RenderPipeline, type WebGPURenderer } from 'three/webgpu';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { smaa } from 'three/examples/jsm/tsl/display/SMAANode.js';
import { fxaa } from 'three/examples/jsm/tsl/display/FXAANode.js';
import { drawnTexture } from './drawn-texture';
import type { MeterSource } from './exposure-meter';
import { worldPicture } from './held-draws';
import { PhysicalSky } from './physical-sky';
import { buildAmbientOcclusion, type AmbientOcclusionStage, type AoKind, type OcclusionNumbers, type ScreenSpaceOcclusion } from './post-ao';
import { buildContactShadows, type ContactShadowsLight, type ContactShadowsStage } from './post-contact-shadows';
import { buildDof, type DofStage } from './post-dof';
import { REFLECTION_LAYER, REFLECTION_LEVELS, type ReflectionsLight } from './post-reflections';
import { buildReflections, type ReflectionsStage } from './post-reflections-pass';
import { collectingDraws, pipelinesLeft } from './node-builds';
import type { ScenePasses } from './occlusion-passes';
import { ownPassOf } from './own-target-draw';
import { seenOf } from './aimed-camera';
import { drawInPart, drawsInPart, type PicturePart, pictureOf, PictureRooms, type ScenePicture, type TargetRoom } from './picture-part';
import { SeenTargets } from './seen-part';
import { keepSprites } from './sprite-mark';
import { atScale, buildUpscale, scaledTexture, type ScaledTexture, type UpscaleFilter, type UpscaleStage } from './post-upscale';
import { installMotionVectors, MOTION_TARGET } from './motion-vectors';
import { sceneOutputs, type SceneOutputsLayout } from './scene-outputs';
import { inRehearsal, OwnPrograms } from './stack-rehearsal';
import { buildTaau, type TaauStage } from './post-taau';
import type { FogMarchStage } from './fog-march';
import type { UnderwaterStage } from './fluid-underwater';
import { TSL_SCALAR_OPS } from './field-ops';
import { fogLitNode, gasLitColour } from './fog-light';
import { fogPixelJitter, fogStepShare, TSL_FOG_OPS } from './fog-march';
import { fogVolumeLampStep, fogVolumeOptical, fogVolumeSpan } from './fog-volume-ray';

/** TSL nodes are loosely typed here (three's node typings are generic-heavy); values stay three objects. */
type N = any;

/** The fog volumes drawn: the model's per-scene cap. */
export { MAX_FOG_VOLUMES };

export { AO_RESOLUTION_SCALE } from './post-ao';

/** The physical sky's parameters (the project's `sky` fields). */
export interface SkyParams {
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  sun: THREE.Vector3;
  cloudCoverage: number;
  cloudDensity: number;
}

/**
 * Puts a sky mesh round the camera. The physical sky's box and the gradient dome are finite meshes (a few km): a
 * camera outside one (high over a large world, or far from its origin) sees it as a slanted quad with nothing
 * round it. Both shade by view direction alone and draw on the far plane, so centring them on the eye changes no
 * pixel inside and leaves no outside; it also gives the sky a camera's own motion (none from translation) for the
 * temporal upscale.
 */
export function centreSkyOn(mesh: THREE.Object3D, camera: THREE.Camera): void {
  camera.getWorldPosition(mesh.position);
  mesh.updateMatrixWorld();
}

/** A sky mesh kept round whichever camera draws it (before its matrices are read for the draw). */
export function followCamera<T extends THREE.Object3D>(mesh: T): T {
  mesh.onBeforeRender = (_renderer, _scene, camera) => centreSkyOn(mesh, camera);
  return mesh;
}

/** The physical sky with the project's parameters; its clouds travel by `drift` (`cloudDriftUniform`, shared by every sky a renderer draws). */
export function createSkyMesh(p: SkyParams, drift: unknown): PhysicalSky {
  // A box of 4.5 km round the camera that draws it (on the far plane, so its size clips nothing).
  const s = followCamera(new PhysicalSky(drift));
  s.scale.setScalar(4500);
  s.turbidity.value = p.turbidity;
  s.rayleigh.value = p.rayleigh;
  s.mieCoefficient.value = p.mieCoefficient;
  s.mieDirectionalG.value = p.mieDirectionalG;
  (s.sunPosition.value as THREE.Vector3).copy(p.sun);
  s.cloudCoverage.value = p.cloudCoverage;
  s.cloudDensity.value = p.cloudDensity;
  return s;
}

/** The clouds' travel (x, z metres), one per renderer: one write a frame moves every sky it draws. */
export function cloudDriftUniform(): unknown {
  return uniform(new THREE.Vector2()).setGroup(renderGroup);
}

/**
 * The gradient dome: above the horizon horizon→top (h^0.6), below it
 * horizon→bottom ((−h)^0.5), h = the direction's height. Unlit, no fog (the
 * archived (WebGL) ShaderMaterial drew no fog either).
 */
export function gradientSkyMaterial(top: THREE.Color, horizon: THREE.Color, bottom: THREE.Color): THREE.Material {
  const m = new MeshBasicNodeMaterial();
  const uTop = uniform(top);
  const uHorizon = uniform(horizon);
  const uBottom = uniform(bottom);
  m.colorNode = Fn(() => {
    const h = normalize(positionLocal).y;
    return select(h.greaterThan(0), mix(uHorizon, uTop, pow(h, 0.6)), mix(uHorizon, uBottom, pow(h.negate(), 0.5)));
  })();
  // On the far plane (z = w, like three's sky): never clipped by a nearer far plane.
  m.vertexNode = Fn(() => {
    const p: N = modelViewProjection;
    p.z.assign(p.w);
    return p;
  })();
  m.side = THREE.BackSide;
  m.depthWrite = false;
  m.fog = false;
  // The colours are uniforms — a blend changes them without a new program.
  m.userData['skyUniforms'] = { top: uTop, horizon: uHorizon, bottom: uBottom };
  return m;
}

/** The gradient dome's colour uniforms (null: not a gradient dome material). */
export function gradientSkyUniforms(m: THREE.Material): { top: { value: THREE.Color }; horizon: { value: THREE.Color }; bottom: { value: THREE.Color } } | null {
  return (m.userData['skyUniforms'] as { top: { value: THREE.Color }; horizon: { value: THREE.Color }; bottom: { value: THREE.Color } } | undefined) ?? null;
}

/**
 * A sky dome drawing a colour, an equirect image or a cube map
 * (a cross-fade layer; `opacity` is the layer's share — a material uniform, no
 * new program per frame). Drawn as a display colour (not tone mapped), like
 * the background these skies are when shown alone; on the far plane like the
 * gradient dome.
 */
export function imageSkyMaterial(source: { color: THREE.Color } | { equirect: THREE.Texture } | { cube: THREE.CubeTexture }): THREE.Material {
  const m = new MeshBasicNodeMaterial();
  if ('color' in source) m.color.copy(source.color);
  else {
    const image = 'equirect' in source ? texture(source.equirect, equirectUV(normalize(positionLocal))) : cubeTexture(source.cube, normalize(positionLocal));
    m.colorNode = image;
    m.userData['skyImage'] = image;
  }
  m.vertexNode = Fn(() => {
    const p: N = modelViewProjection;
    p.z.assign(p.w);
    return p;
  })();
  m.side = THREE.BackSide;
  m.depthWrite = false;
  m.fog = false;
  m.toneMapped = false;
  m.transparent = true;
  return m;
}

/** An image sky's dome shows `image`, one of the kind it was made for (a texture of the same program). */
export function setSkyImage(m: THREE.Material, image: THREE.Texture): void {
  (m.userData['skyImage'] as { value: THREE.Texture }).value = image;
}

/** What the post stack does (already reduced by the quality level). */
export interface PostPlan {
  /** Ambient occlusion on the lit materials' indirect light (`post-ao.ts`). */
  ao: ({ readonly kind: AoKind } & OcclusionNumbers) | null;
  /** Screen-space contact shadows on the key light's light (`post-contact-shadows.ts`; absent: none). */
  contactShadows?: boolean;
  /** Reflections on glossy surfaces at a quality, with traced rays where the screen misses or not (`post-reflections.ts`; absent or null: none). */
  reflections?: { quality: keyof typeof REFLECTION_LEVELS; traced: boolean; view?: boolean; always?: boolean } | null;
  fogVolumes: boolean;
  /** Points along each fog volume's span its lamps are read at (the tier's `fog.volumeLampPoints`; absent: medium's). */
  fogVolumeLampPoints?: number;
  /** Fog's march over the voxel gas (fog-march.ts; absent or null: none: no density window holds gas). */
  fogMarch?: FogMarchStage | null;
  /** The view under a fluid's surface (fluid-underwater.ts; absent or null: none: no view draws liquid). */
  underwater?: UnderwaterStage | null;
  dof: { focus: number; aperture: number; maxBlur: number } | null;
  bloom: { strength: number; radius: number; threshold: number } | null;
  grading: {
    brightness: number;
    contrast: number;
    saturation: number;
    tint: string;
    lift: number;
    gamma: number;
    gain: number;
    vignette: number;
    vignetteOffset: number;
  } | null;
  /** `taau`: the temporal upscale anti-aliases and upscales (motion vectors from the scene pass), in place of the upscale below. */
  aa: 'none' | 'fxaa' | 'smaa' | 'taau';
  /** The motion vectors shown instead of the picture (`?motionView=1`, with `taau`; absent: the picture). */
  motionView?: boolean;
  /**
   * With `taau`: false draws the scene pass without its motion target, and the upscale resolves with no motion (a
   * measurement's reading of what the target costs; a still camera's picture is the same). Absent: drawn.
   */
  motionTarget?: boolean;
  /** The game draws sprites: what the temporal upscale does beside them (`TaauInputs.pictures`), what `sharp` leaves alone, what throws no contact shadow. */
  pictures?: boolean;
  /** Sharp pixels: SMAA smooths the 3D world and leaves the sprites as they were drawn (absent: everything). */
  sharp?: boolean;
  /**
   * The scene's background (a colour or an sRGB sky image) is shown as a
   * display colour, not tone mapped — what the WebGL renderer does when it
   * draws straight to the canvas (no post stack). WebGPURenderer tone maps
   * the whole frame, so the background is laid under the tone-mapped
   * picture: an image drawn in its own pass, a colour as a uniform (no pass,
   * so it also holds under a render scale). Null: drawn with the scene.
   */
  displayBackground: 'color' | 'image' | null;
  /** MSAA samples of the scene pass (0: none). */
  samples: number;
  /**
   * Drawn at a share of the screen's resolution and upscaled (null: at the screen's; `scale` is the first frame's,
   * `setScale` moves it). `most`: the largest scale it steps to (absent: `scale`); its textures are made for that one,
   * and a step makes none again (picture-part.ts).
   */
  upscale: { filter: UpscaleFilter; scale: number; most?: number } | null;
  /** The scene pass's render drawn in two passes with a depth pyramid between them (occlusion-passes.ts; absent or null: one). */
  scenePasses?: ScenePasses | null;
  /** The pyramid shown instead of the picture (`?occlusion=pyramid`; absent or null: the picture). */
  pyramidView?: ReturnType<ScenePasses['view']>;
}

/**
 * The numbers of a look's effects, put into a built stack each frame. Null: the look has not the effect, and one the
 * stack holds rests: its passes are not drawn and the picture is as without it.
 */
export type PostNumbers = Pick<PostPlan, 'grading' | 'bloom' | 'dof'> & { readonly ao: OcclusionNumbers | null };

/** A fog volume in world space (min/max corners). */
export interface FogVolumeBox {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  color: string;
  density: number;
  falloff: number;
  heightFalloff: number;
}

export interface PostPipeline {
  /** The names of the passes it draws, in order (diagnostics; an effect at rest draws none). */
  readonly passes: readonly string[];
  /** Before a frame: the camera's matrices, the fog volumes and the key light's direction (away from the sun; the underwater view's sun). */
  update(camera: THREE.Camera, volumes: readonly FogVolumeBox[], keyLight?: readonly [number, number, number] | null): void;
  /** The LUT strip arrived (its height is the LUT size). */
  setLut(lut: THREE.Texture | null): void;
  /** The render scale, and the largest one it may step to (a pipeline built with `upscale`; else ignored): every scaled target follows at the next frame. */
  setScale(scale: number, most?: number): void;
  /** The scene pass's size in pixels as last drawn (null before the first frame). */
  internalSize(): [number, number] | null;
  /** Whether the temporal upscale held a still picture on the last frame (null: none in this stack). */
  temporalHolding(): boolean | null;
  /** Whether the temporal upscale may hold a still view's picture (not while something in view moves by itself, or the look changes). */
  setTemporalHold(allowed: boolean): void;
  /** What the auto-exposure meters: the scene pass's colour as last drawn (linear, before bloom, exposure and tone mapping) and the background laid under it. */
  meterSource(): MeterSource;
  /** The effects' numbers for the built passes (uniforms: no rebuild, no new program). */
  setParams(params: PostNumbers): void;
  render(): void;
  /**
   * Make what the stack's own passes draw with, about `ms` of it, before the stack draws (`stack-rehearsal.ts`): whether
   * all of it is there (asked again each frame until it is).
   */
  rehearse(ms: number): boolean;
  /** Make at once what the stack's own passes lack to draw their first frame, while no frame is drawn: what the driver has yet to make for it. */
  makeOwn(): readonly Promise<void>[];
  /**
   * The frame without the stack, for a measurement of what the stack costs (the `post` hide of gpu-headroom.ts):
   * the scene pass drawn into the target `render` draws it into (its size, samples, outputs and two-pass split, so
   * no scene program is built again; the screen stages are not armed, so lit materials skip their reads of them,
   * and an image background's pass is not drawn), then one quad that reads its colour onto the canvas, as the stack's own
   * last quad reads its picture. Nothing between the two is drawn: the screen stages, fog volumes, the
   * underwater stage, depth of field, bloom, the render-scale copy, grading, anti-aliasing and the upscale.
   */
  renderPlain(): void;
  /**
   * Build the scene pass's node programs and pipelines ahead of
   * its first draw (`renderer.compileAsync` into the pass's own target and
   * outputs, so the programs are the ones the pass draws with); `objects`: those alone (compileIntoTarget).
   */
  compileAsync(camera: THREE.Camera, objects?: readonly THREE.Object3D[]): Precompile;
  dispose(): void;
}

/** 1 × 1 stand-in for a LUT that has not arrived (never sampled: the size uniform is 0). */
function blankLut(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  // The same sampler as the LUT that replaces it (on WebGPU the sampler stays the first texture's).
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/**
 * A motion input that says nothing moved, for a temporal upscale drawn without the scene pass's motion target: one
 * texel of zero, which every load reads (a load past a texture's edge reads one of its texels or zero).
 */
function noMotion(disposables: { dispose(): void }[]): N {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  t.needsUpdate = true;
  disposables.push(t);
  return texture(t);
}

/** The grading of a picture, its LUT and its vignette (the archived (WebGL) TlGradingShader, line by line). */
interface GradingStage {
  readonly node: N;
  /** 0: the picture as it comes. */
  readonly drawn: N;
  /** Null: nothing is graded. */
  setNumbers(g: PostPlan['grading']): void;
  /** The LUT strip (its height is the LUT size); null: none. */
  setLut(lut: THREE.Texture | null): void;
  dispose(): void;
}

function buildGrading(input: N, numbers: NonNullable<PostPlan['grading']>): GradingStage {
  const lutNode: N = texture(blankLut());
  const lutSize = uniform(0);
  const drawn = uniform(1);
  const u = {
    brightness: uniform(0),
    contrast: uniform(0),
    saturation: uniform(0),
    lift: uniform(0),
    gamma: uniform(1),
    gain: uniform(1),
    vignette: uniform(0),
    vignetteOffset: uniform(1),
  };
  const tint = uniform(new THREE.Color());
  const setNumbers = (g: PostPlan['grading']): void => {
    drawn.value = g !== null ? 1 : 0;
    if (g === null) return;
    for (const k of Object.keys(u) as (keyof typeof u)[]) u[k].value = g[k];
    tint.value.set(g.tint);
  };
  setNumbers(numbers);
  const lutLookup = Fn(([cIn]: [N]) => {
    // A horizontal strip: lutSize tiles of lutSize × lutSize (blue picks the tile).
    const n = lutSize;
    const b = clamp(cIn.b, 0, 1).mul(n.sub(1)).toVar();
    const b0 = b.floor();
    const b1 = min(b0.add(1), n.sub(1));
    const inTile = clamp(cIn.rg, 0, 1).mul(n.sub(1)).add(0.5).div(vec2(n.mul(n), n)).toVar();
    const c0 = lutNode.sample(inTile.add(vec2(b0.div(n), 0))).rgb;
    const c1 = lutNode.sample(inTile.add(vec2(b1.div(n), 0))).rgb;
    return mix(c0, c1, b.sub(b0));
  });
  const node = Fn(() => {
    const texel = input.toVar();
    If(drawn.greaterThan(0), () => {
      const c = texel.rgb.add(u.brightness).toVar();
      c.assign(c.sub(0.5).mul(u.contrast.add(1)).add(0.5));
      const l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c.assign(mix(vec3(l), c, u.saturation.add(1)));
      // Lift raises the blacks (whites stay), gain scales, gamma bends the mid-tones.
      c.assign(c.add(u.lift.mul(vec3(1).sub(c))).mul(u.gain));
      c.assign(pow(max(c, vec3(0)), vec3(float(1).div(u.gamma))));
      c.mulAssign(tint);
      If(lutSize.greaterThan(1), () => {
        c.assign(lutLookup(c));
      });
      const d = uv().sub(0.5).mul(u.vignetteOffset);
      c.mulAssign(mix(float(1), float(1).sub(dot(d, d).mul(2)), u.vignette));
      texel.assign(vec4(clamp(c, 0, 1), texel.a));
    });
    return texel;
  })();
  return {
    node,
    drawn,
    setNumbers,
    setLut(lut) {
      const old = lutNode.value as THREE.Texture;
      lutNode.value = lut ?? blankLut();
      old.dispose();
      lutSize.value = lut === null ? 0 : ((lut.image as { height?: number } | null)?.height ?? 0);
    },
    dispose: () => (lutNode.value as THREE.Texture).dispose(),
  };
}

/** The screen-history stages a stack draws after its scene pass (ambient occlusion, contact shadows, reflections), driven as one. */
interface ScreenStages {
  /** Their nodes, built into the pipeline's output so it draws them. */
  readonly nodes: readonly N[];
  setScale(sceneScale: number): void;
  /** The ambient occlusion (null: the stack holds none). */
  readonly occlusion: AmbientOcclusionStage | null;
  beforeFrame(camera: THREE.Camera): void;
  afterFrame(camera: THREE.Camera): void;
}

/** The stages for the lights given (null: that stage is not drawn). */
function screenStages(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, scenePass: ScenePicture, lights: ScreenStageLights, plan: PostPlan, passes: string[], disposables: { dispose(): void }[], rooms: PictureRooms | null): ScreenStages {
  const { aoLight, contactLight, reflectionsLight } = lights;
  const stages: (AmbientOcclusionStage | ContactShadowsStage | ReflectionsStage)[] = [];
  const world = worldPicture(scenePass);
  // What they keep from frame to frame is this picture's.
  for (const l of [reflectionsLight, aoLight, contactLight]) l?.of(camera);
  // The contact shadows first: the occlusion's history draws them when it carries them.
  const contact = contactLight !== null ? buildContactShadows(renderer, world, scene, contactLight, rooms, plan.pictures === true) : null;
  const occlusion = aoLight !== null && plan.ao !== null ? buildAmbientOcclusion(renderer, plan.ao.kind, world, camera, aoLight, plan.ao, contact?.carried ?? null, rooms) : null;
  if (occlusion !== null) {
    stages.push(occlusion);
    passes.push(plan.ao!.kind);
  }
  if (contact !== null) {
    stages.push(contact);
    passes.push('contactShadows');
  }
  if (reflectionsLight !== null && plan.reflections) {
    const aoDrawsRow = aoLight !== null && plan.ao !== null && aoLight.host === reflectionsLight;
    stages.push(buildReflections(renderer, world, scene, reflectionsLight, REFLECTION_LEVELS[plan.reflections.quality], plan.reflections.traced, aoLight === null, plan.aa === 'taau' && plan.motionTarget !== false ? scenePass.getTextureNode(MOTION_TARGET) : null, !aoDrawsRow, rooms, plan.reflections.view === true || plan.reflections.always === true));
    passes.push('reflections');
  }
  disposables.push(...stages);
  return {
    nodes: stages.flatMap((st) => (st.passes !== null ? [st.passes] : [])),
    setScale: (sceneScale) => stages.forEach((st) => st.setScale(sceneScale)),
    occlusion,
    beforeFrame: (cam) => stages.forEach((st) => st.beforeFrame(cam)),
    afterFrame: (cam) => stages.forEach((st) => st.afterFrame(cam)),
  };
}

/** `pass` as a stack reads it: its picture in part of its textures (`rooms`), else three's own nodes. */
function inRooms(pass: N, rooms: PictureRooms | null): { picture: ScenePicture; part: PicturePart | null } {
  if (rooms === null) return { picture: pass, part: null };
  const part = drawInPart(pass.renderTarget as THREE.RenderTarget, rooms.at());
  return { picture: pictureOf(pass, part), part };
}

/** The scene's screen-history lights a plan feeds (null: none of that kind in the scene). */
export interface ScreenStageLights {
  aoLight: ScreenSpaceOcclusion | null;
  contactLight: ContactShadowsLight | null;
  reflectionsLight: ReflectionsLight | null;
}
const NO_SCREEN_LIGHTS: ScreenStageLights = { aoLight: null, contactLight: null, reflectionsLight: null };

/** The stages of `plan` that read what the scene pass writes beside its colour, and what it writes for them. */
function scenePassStages(renderer: WebGPURenderer, camera: THREE.Camera, plan: PostPlan, lights: { readonly ao: boolean; readonly reflections: boolean }): { wantsAo: boolean; wantsReflections: boolean; layout: SceneOutputsLayout } {
  const perspective = camera instanceof THREE.PerspectiveCamera;
  const wantsAo = plan.ao !== null && perspective && lights.ao;
  // A logarithmic depth buffer's depths are not the projection's: no reflections there.
  const wantsReflections = plan.reflections != null && perspective && lights.reflections && renderer.logarithmicDepthBuffer !== true;
  // The outputs are the renderer's for their layout, held by the pipeline (scene-outputs.ts). Reflections read each
  // pixel's roughness beside its normal (AO reads the normal's rgb only). The temporal upscale reads each pixel's motion.
  return { wantsAo, wantsReflections, layout: { normal: wantsReflections ? (wantsAo ? 'reflections' : 'reflections-packed') : wantsAo ? 'view' : null, motion: plan.aa === 'taau' && plan.motionTarget !== false } };
}

/** What the scene's programs are built for in the scene pass of a stack drawn by `plan` with all its lights: two of the same key share them. */
export function scenePassKey(renderer: WebGPURenderer, camera: THREE.Camera, plan: PostPlan): string {
  const { layout } = scenePassStages(renderer, camera, plan, { ao: true, reflections: true });
  return `${plan.samples}|${layout.normal}|${layout.motion}`;
}

/** `lights`: the scene's occlusion, contact-shadows and reflections lights, which a plan with `ao`, `contactShadows` or `reflections` feeds. */
export function buildPostPipeline(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, plan: PostPlan, lights: ScreenStageLights = NO_SCREEN_LIGHTS): PostPipeline {
  const { aoLight, contactLight, reflectionsLight } = lights;
  const disposables: { dispose(): void }[] = [];
  /** Precompiles into this stack's scene target not yet settled (its disposal waits for them). */
  const compiling = new Set<Precompile>();
  const passes: string[] = ['render'];
  const perspective = camera instanceof THREE.PerspectiveCamera;
  // Samples are always given: without them PassNode takes the renderer's MSAA, which multiplies the
  // scene pass's cost under a post stack that anti-aliases itself, and its multisampled depth is a
  // texture GTAO cannot sample on WebGPU (the AO pipeline fails to build).
  const scenePass: N = pass(scene, camera, { samples: plan.samples });
  disposables.push(scenePass);
  const upscaling = plan.upscale !== null;
  let scale = plan.upscale?.scale ?? 1;
  /** The sizes the scaled targets keep, their pictures drawn into part of them (null: made again at each step). */
  const rooms = plan.upscale !== null && drawsInPart(renderer) ? new PictureRooms(renderer, plan.upscale.most ?? scale) : null;
  const scaled: ScaledTexture[] = [];
  const scaledBy = (c: N, room: Readonly<TargetRoom> | null): ScaledTexture => {
    const t = scaledTexture(c, scale, room);
    scaled.push(t);
    return t;
  };
  /** The picture's size in the frame about to be drawn. */
  const drawnSize = (): Readonly<TargetRoom> => {
    renderer.getDrawingBufferSize(screenSize);
    drawn.width = Math.floor(screenSize.x * scale);
    drawn.height = Math.floor(screenSize.y * scale);
    return drawn;
  };
  const screenSize = new THREE.Vector2();
  const drawn: TargetRoom = { width: 1, height: 1 };
  /** `color` drawn into its own target at the scale (the input of a node that samples a texture and sizes itself by it). */
  const atRenderScale = (c: N): N => scaledBy(c, null).node;
  /**
   * `c` as a texture node a display node samples. Given anything else, three's display nodes (SMAA, FXAA) draw it
   * into a target of their own (`convertToTexture`) that their `dispose` never frees, so each rebuilt stack would
   * keep the last one's: the pipeline makes that target here and frees it with itself.
   */
  const asTexture = (c: N): N => {
    if (c.isTextureNode === true || c.isSampleNode === true) return c;
    if (c.isPassNode === true) return c.getTextureNode();
    const t: N = drawnTexture(c);
    disposables.push(t);
    return t;
  };
  const temporal = plan.aa === 'taau';
  const { wantsAo, wantsReflections, layout } = scenePassStages(renderer, camera, plan, { ao: aoLight !== null, reflections: reflectionsLight !== null });
  const motionDrawn = layout.motion;
  if (motionDrawn) installMotionVectors();
  const outputs = sceneOutputs(renderer, layout);
  const sceneMrt: N = outputs?.mrt ?? null;
  if (sceneMrt !== null) scenePass.setMRT(sceneMrt);
  // Without AO only the reflections read it: 8 bits a channel.
  if (wantsReflections && !wantsAo) (scenePass.getTexture('normal') as THREE.Texture).type = THREE.UnsignedByteType;
  const { picture, part } = inRooms(scenePass, rooms);
  const depth: N = picture.getTextureNode('depth');
  const sceneColor: N = picture.getTextureNode('output');
  let color: N = sceneColor;

  // Camera matrices of the drawn camera (the pipeline's own quad has another camera).
  const invProjection = uniform(new THREE.Matrix4());
  const cameraWorld = uniform(new THREE.Matrix4());

  const screen = screenStages(renderer, scene, camera, picture, { aoLight: wantsAo ? aoLight : null, contactLight: perspective && plan.contactShadows === true ? contactLight : null, reflectionsLight: wantsReflections ? reflectionsLight : null }, plan, passes, disposables, rooms);

  // ---- the voxel gas's march, then the fog volumes -----------------------------------------------
  // Over everything the scene pass drew (transparent draws too: none writes the depth it marches to).
  const march = plan.fogMarch != null ? plan.fogMarch.build({ color, depth, invProjection, cameraWorld, lights: () => postSceneLights(renderer, scene), scale, rooms, temporal: plan.aa === 'taau' }) : null;
  if (march !== null) {
    color = march.node;
    disposables.push(march);
    passes.push('fogMarch');
  }
  const fog = plan.fogVolumes ? fogVolumes(color, depth, invProjection, cameraWorld, () => postSceneLights(renderer, scene), plan.fogVolumeLampPoints ?? LIGHTING_TIER_SETTINGS.medium.fog.volumeLampPoints, temporal) : null;
  if (fog !== null) {
    color = fog.node;
    passes.push('fogVolumes');
  }
  // Under a fluid's surface, where the fog volumes are: its fog, tint, caustics and shafts, the waterline's split.
  if (plan.underwater != null) {
    color = plan.underwater.node(color, depth, invProjection, cameraWorld, renderer.reversedDepthBuffer === true);
    passes.push('underwater');
  }

  // ---- depth of field ----------------------------------------------------------------------------
  const own = new OwnPrograms(renderer, scene, () => {
    rooms?.follow();
    screen.beforeFrame(camera);
    drawFrame(renderer, scene, plan.displayBackground, bgScene, bgColor, pipeline);
  });
  /** The effects a stack may hold at rest: 0 while the look has it not, and the picture skips it. */
  const inPicture: Record<'fogVolumes' | 'dof' | 'bloom' | 'grading' | 'ao', N> = { fogVolumes: fog?.count, dof: uniform(1), bloom: uniform(1), grading: null, ao: { value: 1 } };
  const rests = (effect: string): boolean => effect in inPicture && inPicture[effect as keyof typeof inPicture].value === 0;
  /** `node`'s own passes are drawn while the look has the effect, and once in any case: its programs are there when it comes. */
  const drawnWhile = (effect: keyof typeof inPicture, node: N): void => {
    const draw = node.updateBefore.bind(node) as (frame: unknown) => unknown;
    let built = false;
    node.updateBefore = (frame: unknown): unknown => {
      if ((built || own.made) && rests(effect) && !inRehearsal()) return undefined;
      built ||= !inRehearsal();
      return draw(frame);
    };
  };
  if (screen.occlusion !== null) drawnWhile('ao', screen.occlusion.computed);
  let dof: DofStage | null = null;
  if (plan.dof !== null && perspective) {
    const sharp = color;
    // The scene pass's own picture where nothing was laid over it, else that drawn into a texture first.
    const input = upscaling && color !== sceneColor ? scaledBy(color, rooms?.at() ?? null) : { node: asTexture(color) };
    dof = buildDof({ color: input.node, picture, pictures: plan.pictures === true, size: drawnSize, rooms });
    disposables.push(dof);
    const drawing: N = 'drawn' in input ? input.drawn : input.node;
    if (drawing.isRTTNode === true) drawnWhile('dof', drawing);
    drawnWhile('dof', dof.drawn);
    color = select(inPicture.dof.greaterThan(0), dof.output, sharp);
    passes.push('dof');
  }

  let bloomNode: N = null;
  if (plan.bloom !== null) {
    // UnrealBloomPass scales its composite by 3 ("backwards compatibility with previous
    // alpha-based intensity"); BloomNode does not: the project's strength keeps its meaning.
    bloomNode = bloom(color, plan.bloom.strength * 3, plan.bloom.radius, plan.bloom.threshold);
    bloomNode.highPassFn = exposedBrightPass;
    disposables.push(bloomNode);
    drawnWhile('bloom', bloomNode);
    // UnrealBloom adds its glow onto the picture (alpha unchanged).
    color = vec4(color.rgb.add(select(inPicture.bloom.greaterThan(0), bloomNode.rgb, vec3(0))), color.a);
    passes.push('bloom');
  }

  color = renderOutput(color);
  passes.push('output');

  // The background as a display colour under the picture (premultiplied "over").
  if (plan.displayBackground !== null) {
    // The scene pass draws on transparent black (its alpha says where the background shows). Set for its own
    // draw: a pass drawn inside another node's render (an RTT, as the render scale's chain has) finds the clear
    // colour three's RTT reset to opaque black, and the background would never show.
    const draw = scenePass.updateBefore.bind(scenePass) as (frame: unknown) => unknown;
    const clear = new THREE.Color();
    scenePass.updateBefore = (frame: unknown): unknown => {
      renderer.getClearColor(clear);
      const alpha = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);
      try {
        return draw(frame);
      } finally {
        renderer.setClearColor(clear, alpha);
      }
    };
  }
  // The frame in two passes: the scene pass's one render (its target, outputs and clear set by three's PassNode)
  // is taken over for this frame and drawn as both passes, the pyramid between them.
  if (plan.scenePasses !== null && plan.scenePasses !== undefined) {
    const passes = plan.scenePasses;
    const draw = scenePass.updateBefore.bind(scenePass) as (frame: unknown) => unknown;
    const target = (scenePass as { renderTarget: THREE.RenderTarget }).renderTarget;
    const r = renderer as unknown as { render(scene: THREE.Object3D, camera: THREE.Camera): void };
    scenePass.updateBefore = (frame: unknown): unknown => {
      const own = r.render;
      r.render = (s, c) => {
        r.render = own;
        passes.draw((s2, c2) => own.call(renderer, s2, c2), s, c, target);
      };
      try {
        return draw(frame);
      } finally {
        r.render = own;
      }
    };
  }
  // Without the frame's draws the scene's textures are made at the frame's size, for the passes that read them.
  const drawScene = scenePass.updateBefore.bind(scenePass) as (frame: unknown) => unknown;
  scenePass.updateBefore = (frame: unknown): unknown => {
    if (!inRehearsal()) return drawScene(frame);
    renderer.getDrawingBufferSize(screenSize);
    scenePass.setSize(screenSize.x, screenSize.y);
    renderer.initRenderTarget((scenePass as { renderTarget: THREE.RenderTarget }).renderTarget);
    return undefined;
  };
  const bgScene = plan.displayBackground === 'image' ? new THREE.Scene() : null;
  // A colour background: the scene's colour (working space, as three clears with it), set each frame.
  const bgColor: N = plan.displayBackground === 'color' ? uniform(new THREE.Color()) : null;
  let bgPass: N = null;
  if (plan.displayBackground !== null) {
    let source: N;
    if (bgScene !== null) {
      bgPass = pass(bgScene, camera, { depthBuffer: false });
      disposables.push(bgPass);
      source = inRooms(bgPass, rooms).picture.getTextureNode('output');
    } else source = vec4(bgColor, 1);
    // Exposed with the picture (one exposure for the whole frame, fixed or adapted), but not tone mapped: at
    // exposure 1 the sky is the colour the project picked, as the archived WebGL renderer showed it.
    const bg: N = renderOutput(vec4(source.rgb.mul(toneMappingExposure), source.a), THREE.NoToneMapping);
    const fg = color;
    color = vec4(fg.rgb.add(bg.rgb.mul(float(1).sub(fg.a))), fg.a.add(bg.a.mul(float(1).sub(fg.a))));
  }

  // ---- grading, LUT, vignette -------------------------------------------------------------------
  const grading = plan.grading !== null ? buildGrading(color, plan.grading) : null;
  if (grading !== null) {
    color = grading.node;
    inPicture.grading = grading.drawn;
    passes.push('grading');
  }

  // Under a render scale the picture is drawn at the scale up to here (anti-aliasing included: FSR 1 wants an
  // anti-aliased input), then upscaled; the temporal upscale does both from the scaled picture.
  let taau: TaauStage | null = null;
  if (temporal) {
    const room = rooms?.at() ?? null;
    taau = buildTaau({ beauty: scaledBy(color, room), depth, motion: motionDrawn ? picture.getTextureNode(MOTION_TARGET) : noMotion(disposables), camera, pictures: plan.pictures === true, size: drawnSize, room });
    disposables.push(taau);
    color = vec4(taau.output.rgb, 1);
    passes.push('taau');
  } else if (plan.aa === 'smaa') {
    const jagged: N = upscaling ? atRenderScale(color) : asTexture(color);
    const n: N = upscaling ? atScale(smaa(jagged), () => scale) : smaa(jagged);
    disposables.push(n);
    if (upscaling) color = n.getTextureNode();
    else color = plan.sharp === true && plan.pictures === true ? keepSprites(sceneColor, jagged, n) : n;
    passes.push('smaa');
  } else if (plan.aa === 'fxaa') {
    const n: N = fxaa(upscaling ? atRenderScale(color) : asTexture(color));
    disposables.push(n);
    color = upscaling ? atRenderScale(n) : n;
    passes.push('fxaa');
  } else if (upscaling) color = atRenderScale(color);

  let upscale: UpscaleStage | null = null;
  if (plan.upscale !== null && !temporal) {
    upscale = buildUpscale(color, plan.upscale.filter, scale);
    disposables.push(upscale);
    color = upscale.output;
    passes.push(plan.upscale.filter);
  }
  for (const t of scaled) disposables.push(t);
  // The AO, the contact shadows, the reflections and their histories run each frame after the scene pass: their nodes are built into the output (adding
  // nothing: × 0) so the pipeline updates it. A bare statement would do, but WGSL has no expression statements.
  for (const node of screen.nodes) {
    const c = color;
    color = vec4(c.rgb, c.a.add(node.x.mul(0)));
  }

  /** The scale three's own node makes a glow's targets at: the largest, where the others stay too. */
  const nodeScale = (): number => rooms?.most ?? scale;
  const applyScale = (): void => {
    scenePass.setResolutionScale(scale);
    bgPass?.setResolutionScale(scale);
    screen.setScale(scale);
    march?.setScale(scale);
    for (const t of scaled) t.setScale(scale);
    bloomNode?.setResolutionScale(BLOOM_RESOLUTION_SCALE * nodeScale());
    upscale?.setScale(scale);
  };
  if (plan.dof !== null) dof?.set(plan.dof);
  if (upscaling) applyScale();

  // The resolved reflections instead of the picture (a debug view; the picture stays in the graph, × 0).
  if (wantsReflections && plan.reflections?.view === true && reflectionsLight !== null) {
    const c = color;
    const h: N = reflectionsLight.history.sample(uv()).depth(int(REFLECTION_LAYER));
    color = vec4(h.rgb.mul(h.a), c.a.mul(0).add(1));
    passes.push('reflectionsView');
  }
  // The motion vectors instead of the picture (a debug view): 0.5 grey is still, red and green each way.
  if (motionDrawn && plan.motionView === true) {
    const c = color;
    const v: N = picture.getTextureNode(MOTION_TARGET).sample(uv());
    color = vec4(v.xy.mul(MOTION_VIEW_GAIN).add(0.5), float(0.5), c.a.mul(0).add(1));
    passes.push('motionView');
  }
  // The pyramid instead of the picture; the picture stays in the graph (× 0) so its scene pass still draws.
  const viewNear = uniform(0.1);
  const viewFar = uniform(1000);
  if (plan.pyramidView !== null && plan.pyramidView !== undefined) {
    const c = color;
    const shown: N = plan.pyramidView.node({ near: viewNear, far: viewFar });
    color = vec4(shown.rgb, shown.a.add(c.a.mul(0)));
    passes.push('pyramid');
  }

  const pipeline = new RenderPipeline(renderer, color);
  // Tone mapping and sRGB happen at the output step above (grading and AA work on the display picture).
  pipeline.outputColorTransform = false;
  /** The frame without the stack (`renderPlain`), made on its first use: a frame that never hides the stack builds nothing for it. */
  let plainPipeline: RenderPipeline | null = null;
  const plain = (): RenderPipeline => (plainPipeline ??= plainFrame(renderer, sceneColor, bgColor));
  // (What is to be freed with the stack is what keeps its targets.)
  const seen = new SeenTargets(seenOf(camera), disposables);

  return {
    get passes() {
      return passes.filter((p) => !rests(p === plan.ao?.kind ? 'ao' : p));
    },
    update(cam, volumes, keyLight) {
      const lens = cam as { near?: number; far?: number };
      viewNear.value = lens.near ?? 0.1;
      viewFar.value = lens.far ?? 1000;
      invProjection.value.copy(cam.projectionMatrixInverse);
      cameraWorld.value.copy(cam.matrixWorld);
      fog?.setVolumes(volumes);
      plan.fogMarch?.update(cam, keyLight ?? null);
      plan.underwater?.update(cam, keyLight ?? null);
    },
    setLut: (lut) => grading?.setLut(lut),
    setParams(params) {
      for (const effect of ['dof', 'bloom', 'ao'] as const) inPicture[effect].value = params[effect] !== null ? 1 : 0;
      grading?.setNumbers(params.grading);
      const b = params.bloom;
      if (b !== null && bloomNode !== null) {
        bloomNode.strength.value = b.strength * 3;
        bloomNode.radius.value = b.radius;
        bloomNode.threshold.value = b.threshold;
      }
      if (params.dof !== null) dof?.set(params.dof);
      screen.occlusion?.setNumbers(params.ao);
    },
    setScale(next, most = next) {
      if (!upscaling || (next === scale && (rooms === null || most === rooms.most))) return;
      scale = next;
      if (rooms !== null) rooms.most = most;
      applyScale();
    },
    internalSize() {
      const t = (scenePass as { renderTarget: THREE.RenderTarget }).renderTarget;
      return t.width > 1 || t.height > 1 ? [t.width, t.height] : null;
    },
    meterSource: () => ({
      scene: scenePass.getTexture('output') as THREE.Texture,
      background: bgPass !== null ? (bgPass.getTexture('output') as THREE.Texture) : bgColor !== null ? (bgColor.value as THREE.Color) : null,
      part,
      seen: seenOf(camera),
    }),
    temporalHolding: () => taau?.holding() ?? null,
    setTemporalHold: (allowed) => taau?.setHoldAllowed(allowed),
    compileAsync(cam, objects) {
      const pc = compileIntoTarget(renderer, scene, cam, (scenePass as { renderTarget: THREE.RenderTarget }).renderTarget, (scenePass as { getMRT(): unknown }).getMRT(), objects);
      compiling.add(pc);
      void pc.done.catch(() => undefined).finally(() => compiling.delete(pc));
      return pc;
    },
    render() {
      rooms?.follow();
      seen.follow();
      screen.beforeFrame(camera);
      try {
        drawFrame(renderer, scene, plan.displayBackground, bgScene, bgColor, pipeline);
        own.drew();
      } finally {
        screen.afterFrame(camera);
      }
    },
    renderPlain() {
      rooms?.follow();
      seen.follow();
      drawFrame(renderer, scene, plan.displayBackground, bgScene, bgColor, plain());
    },
    rehearse: (ms) => own.make(ms),
    makeOwn: () => own.makeAll(),
    dispose() {
      const free = (): void => {
        pipeline.dispose();
        plainPipeline?.dispose();
        grading?.dispose();
        for (const d of disposables) d.dispose();
        outputs?.release();
      };
      // three builds a precompile's draws one at a time after compileAsync returns, each for the target it was
      // collected into: a target freed meanwhile gives its draws a pipeline without a depth format, which fails.
      if (compiling.size === 0) return free();
      const pending = [...compiling].map((c) => (c.release(), c.done.catch(() => undefined)));
      void Promise.all(pending).then(free);
    },
  };

}

/**
 * A frame drawn by `drawn` (the stack, or the frame without it). With a display background the scene pass draws on
 * transparent black without it, and the background pass (or colour) is only the background.
 */
function drawFrame(renderer: WebGPURenderer, scene: THREE.Scene, displayBackground: PostPlan['displayBackground'], bgScene: THREE.Scene | null, bgColor: N, drawn: RenderPipeline): void {
  if (displayBackground === null) {
    drawn.render();
    return;
  }
  const s = scene as THREE.Scene & { backgroundIntensity: number; backgroundBlurriness: number };
  const background = s.background;
  const b = bgScene as (THREE.Scene & { backgroundIntensity: number; backgroundBlurriness: number }) | null;
  if (b !== null) {
    b.background = background;
    b.backgroundIntensity = s.backgroundIntensity;
    b.backgroundBlurriness = s.backgroundBlurriness;
    b.backgroundRotation.copy(s.backgroundRotation);
  } else if ((background as THREE.Color | null)?.isColor === true) (bgColor.value as THREE.Color).copy(background as THREE.Color);
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  s.background = null;
  renderer.setClearColor(0x000000, 0);
  try {
    drawn.render();
  } finally {
    s.background = background;
    if (b !== null) b.background = null;
    renderer.setClearColor(clear, alpha);
  }
}

/**
 * The frame without the post stack, for a measurement of what the stack costs: one quad onto the canvas that reads
 * the stack's own scene pass colour (`sceneColor`), as the stack's last quad reads its picture. A pipeline of its
 * own keeps the stack's untouched (no output swapped and rebuilt each way) and holds none of the stack's per-frame
 * callbacks (the temporal upscale's jitter and motion camera). A colour background is laid under it as the stack
 * lays it (a uniform, no pass); an image background's pass belongs to the stack and is not drawn.
 */
function plainFrame(renderer: WebGPURenderer, sceneColor: N, bgColor: N): RenderPipeline {
  let out: N = renderOutput(sceneColor);
  if (bgColor !== null) {
    const source: N = vec4(bgColor, 1);
    const bg: N = renderOutput(vec4(source.rgb.mul(toneMappingExposure), 1), THREE.NoToneMapping);
    out = vec4(out.rgb.add(bg.rgb.mul(float(1).sub(out.a))), out.a.add(bg.a.mul(float(1).sub(out.a))));
  }
  const p = new RenderPipeline(renderer, out);
  p.outputColorTransform = false;
  return p;
}

/**
 * The lights of `scene` as its last render handed them to its programs (three's lights node of the scene): what a post
 * pass lights by. The post stack is built again when what the fog volumes read of them changes (environment.ts).
 */
export function postSceneLights(renderer: WebGPURenderer, scene: THREE.Scene): readonly THREE.Object3D[] {
  const lighting = (renderer as { lighting?: { getNode(scene: unknown): { getLights(): THREE.Object3D[] } } }).lighting;
  return lighting?.getNode(scene).getLights() ?? [];
}

/**
 * The fog volumes over a picture (the archived (WebGL) TlFogVolumeShader's box, edge and height falloff, fog-volume-ray.ts):
 * its node and the volumes it draws. Lit by the fog term (fog-light.ts; a fog volume wholly lit and glowing not): the sun
 * and the ambient once a pixel, at the middle of its rays' fog weighted by how much each volume holds; the local lights
 * at `lampPoints` points along each volume's span, each by its share of what the eye sees (fog-volume-ray.ts), moved each frame
 * where the stack is `temporal`. `lights` are the scene's.
 */
function fogVolumes(base: N, depth: N, invProjection: N, cameraWorld: N, lights: () => readonly THREE.Object3D[], lampPoints: number, temporal: boolean): { node: N; /** How many are drawn. */ count: N; setVolumes(volumes: readonly FogVolumeBox[]): void } {
  const count = uniform(0, 'int');
  // Moves the lamps' points each frame (fog-march.ts fogPixelJitter); wrapped as the march's is.
  const frame = uniform(0);
  const vMin: N = uniformArray(Array.from({ length: MAX_FOG_VOLUMES }, () => new THREE.Vector3()), 'vec3');
  const vMax: N = uniformArray(Array.from({ length: MAX_FOG_VOLUMES }, () => new THREE.Vector3()), 'vec3');
  const vColor: N = uniformArray(Array.from({ length: MAX_FOG_VOLUMES }, () => new THREE.Color()), 'color');
  const vDensity: N = uniformArray(new Array<number>(MAX_FOG_VOLUMES).fill(0), 'float');
  const vFalloff: N = uniformArray(new Array<number>(MAX_FOG_VOLUMES).fill(0), 'float');
  const vHeight: N = uniformArray(new Array<number>(MAX_FOG_VOLUMES).fill(0), 'float');
  const fogged: N = Fn(([src]: [N]) => {
    const coord = uv();
    const d = depth.sample(coord).x;
    const view = getViewPosition(coord, d, invProjection);
    const world = cameraWorld.mul(vec4(view, 1)).xyz;
    // The ray starts on the near plane: right for perspective and orthographic cameras.
    const nearView = getViewPosition(coord, float(0), invProjection);
    const origin = cameraWorld.mul(vec4(nearView, 1)).xyz.toVar();
    const ray = world.sub(origin);
    const dist = length(ray).toVar();
    const dir = ray.div(max(dist, 1e-5)).toVar();
    const optical = float(0).toVar();
    const fogColor = vec3(0).toVar();
    // The fog's middle along the ray, weighted by each volume's share: where its light is read.
    const centre = vec3(0).toVar();
    const o = TSL_FOG_OPS;
    const xyz = (v: N): N[] => [v.x, v.y, v.z];
    Loop({ start: int(0), end: count, type: 'int', condition: '<' }, ({ i }: { i: N }) => {
      const lo = xyz(vMin.element(i));
      const hi = xyz(vMax.element(i));
      const [tin, tout] = fogVolumeSpan(o, xyz(origin), xyz(dir), dist, lo, hi).map((t) => t.toVar());
      If(tout.greaterThan(tin), () => {
        const a = fogVolumeOptical(o, xyz(origin), xyz(dir), tin, tout, lo, hi, vDensity.element(i), vFalloff.element(i), vHeight.element(i));
        const od = a.od.toVar();
        optical.addAssign(od);
        fogColor.addAssign(vColor.element(i).mul(od));
        centre.addAssign(vec3(...a.mid).mul(od));
      });
    });
    If(optical.greaterThan(0), () => {
      fogColor.divAssign(optical);
      const at = centre.div(optical).toVar();
      const light = fogLitNode(cameraWorld.mul(vec4(0, 0, 0, 1)).xyz, lights, 'vec3', (t) =>
        Fn(() => {
          if (!t.lamps) return t.light(t.shadeAt(at), t.ambientAt(at));
          // The lamps at points along each volume's span, each by its share of what the eye sees of that volume's fog.
          const lampSum = vec3(0).toVar();
          const lampWeight = float(0).toVar();
          const jitter = fogPixelJitter(temporal, frame).toVar();
          (Loop as N)({ start: int(0), end: count, type: 'int', condition: '<', name: 'fogVolume' }, ({ fogVolume: i }: { fogVolume: N }) => {
            const lo = xyz(vMin.element(i));
            const hi = xyz(vMax.element(i));
            const [tin, tout] = fogVolumeSpan(o, xyz(origin), xyz(dir), dist, lo, hi).map((v) => v.toVar());
            If(tout.greaterThan(tin), () => {
              const seen = float(1).toVar();
              (Loop as N)({ start: int(0), end: int(lampPoints), type: 'int', condition: '<', name: 'fogVolumeLamp' }, ({ fogVolumeLamp: j }: { fogVolumeLamp: N }) => {
                const s = fogVolumeLampStep(o, xyz(origin), xyz(dir), tin, tout, float(j), float(lampPoints), jitter, lo, hi, vDensity.element(i), vFalloff.element(i), vHeight.element(i));
                const share = fogStepShare(o, seen, s.od);
                const w = share.w.toVar();
                seen.assign(share.seen);
                lampSum.addAssign(t.lampsAt(vec3(...s.p)).mul(w));
                lampWeight.addAssign(w);
              });
            });
          });
          return t.light(t.shadeAt(at), t.ambientAt(at), lampSum.div(max(lampWeight, 1e-6)));
        })(),
      );
      fogColor.assign(gasLitColour(TSL_SCALAR_OPS, fogColor, light, float(1), float(0)));
    });
    const f = float(1).sub(exp(optical.negate()));
    return vec4(mix(src.rgb, fogColor, f), src.a);
  });
  const node: N = Fn(() => {
    const src = base.toVar();
    If(count.greaterThan(0), () => void src.assign(fogged(src)));
    return src;
  })();
  return {
    node,
    count,
    setVolumes(volumes) {
      frame.value = ((frame.value as number) + 1) % 1024;
      const n = Math.min(MAX_FOG_VOLUMES, volumes.length);
      count.value = n;
      for (let i = 0; i < n; i++) {
        const v = volumes[i]!;
        (vMin.array[i] as THREE.Vector3).set(v.min[0], v.min[1], v.min[2]);
        (vMax.array[i] as THREE.Vector3).set(v.max[0], v.max[1], v.max[2]);
        (vColor.array[i] as THREE.Color).set(v.color);
        vDensity.array[i] = v.density;
        vFalloff.array[i] = v.falloff;
        vHeight.array[i] = v.heightFalloff;
      }
    },
  };
}

/** How much the motion view magnifies motion (NDC per frame) around its 0.5 grey: one pixel of a 1080p frame reads about 12 of 255. */
export const MOTION_VIEW_GAIN = 50;

/** Bloom's own share of the picture's resolution (three's default; under a render scale, of the scaled picture). */
const BLOOM_RESOLUTION_SCALE = 0.5;

/** The soft knee's width as a share of the threshold: glow fades in from threshold × (1 − knee) (Unity's default). */
const BLOOM_SOFT_KNEE = 0.5;

/** The exponent's bits of a float: all of them are set where it is no number, or more than one can hold. */
const FLOAT_EXPONENT = 0x7f800000;

/**
 * Bloom's bright-pass on the exposed colour. Bloom runs before tone mapping,
 * on the scene's HDR colour, so its luminance is scaled by the renderer's
 * exposure first: the threshold then means the same brightness whatever the
 * exposure, and lowering the exposure (by hand or by adaptation) calms the
 * glow with the picture. Only the part above the threshold passes (with a
 * quadratic soft knee below it, so the edge does not band); three's own
 * high-pass passes the whole colour of anything over the threshold, which
 * made a bright sky glow at its full brightness over the whole frame.
 * The colour that passes stays unexposed: the output step exposes it with
 * the picture. A colour that is no number (a model's normal of no length)
 * does not pass: it is one pixel of the picture, and the blur would make a
 * large black square of it.
 */
export const exposedBrightPass = Fn(({ input, threshold }: { input: N; threshold: N }) => {
  const exposure: N = toneMappingExposure;
  const brightness: N = luminance(input.rgb).mul(exposure);
  const knee: N = threshold.mul(BLOOM_SOFT_KNEE).max(1e-4);
  const soft: N = clamp(brightness.sub(threshold).add(knee), 0, knee.mul(2));
  const curve: N = soft.mul(soft).div(knee.mul(4));
  const share = max(curve, brightness.sub(threshold)).div(brightness.max(1e-4));
  // Asked of the bits: a compiler may take every value for a number, and drop a comparison that asks.
  const number: N = (floatBitsToUint(brightness) as N).bitAnd(uint(FLOAT_EXPONENT)).notEqual(uint(FLOAT_EXPONENT));
  return select(number, vec4(input.rgb.mul(share), input.a), vec4(0));
});

/**
 * A precompile running: `done` settles once every collected object's
 * pipeline is built; `lastProgressAt` is when the last object finished (the
 * start before the first), so a holder can tell a slow compile from one that
 * stopped moving.
 */
export interface Precompile {
  readonly done: Promise<void>;
  lastProgressAt(): number;
  /** A synchronous draw while the compile still holds the renderer's target and outputs: drawn with the renderer's own. */
  aside<T>(draw: () => T): T;
  /** Give the renderer its own target and outputs back now (the holder stopped waiting; what is left builds at its first draw). */
  release(): void;
  /** What it leaves to the device's own threads when `done` settles: what it built is there once this settles too (absent: nothing). */
  readonly pipelines?: Promise<unknown>;
}

/** `job` with more for the device's own threads to make (`pipelines`) until all it was asked for is there. */
export function withPipelines(job: Precompile, pipelines: readonly Promise<void>[]): Precompile {
  if (pipelines.length === 0) return job;
  let last = 0;
  const moved = (): void => void (last = performance.now());
  const own = job.done.then(
    () => job.pipelines,
    () => undefined,
  );
  return { ...job, lastProgressAt: () => Math.max(last, job.lastProgressAt()), pipelines: Promise.all([own, ...pipelines.map((p) => p.then(moved, moved))]) };
}

/** Nothing to compile (a disposed renderer). */
export const SETTLED_PRECOMPILE: Precompile = {
  done: Promise.resolve(),
  lastProgressAt: () => performance.now(),
  aside: (draw) => draw(),
  release: () => undefined,
};

/**
 * `renderer.compileAsync(scene, camera)` for a pass that draws
 * into `target` with `mrt`, every object of the scene in or out of the
 * camera's view. compileAsync collects the objects synchronously
 * but builds each one's nodes and pipeline later, one per yield to the main
 * thread, and a material reads its outputs from the renderer's MRT at that
 * build: the target and outputs stay the pass's until the compile settles
 * (or `release`), else a material is built with one output for a target with
 * two and its pipeline fails, which leaves compileAsync unsettled.
 *
 * `objects`: those alone are compiled (three's `compileAsync(object, camera,
 * targetScene)`: the scene's lights, background and render list as the
 * scene's), each shown for the compile whatever its own `visible` says (a
 * draw held for its programs may be hidden, or below a hidden parent), from
 * a root that lists them without taking them from their parents and moves
 * none of their matrices. One that draws a pass of its own ({@link ownPassOf})
 * has that pass's draws compiled with it.
 */
export function compileIntoTarget(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.RenderTarget | null, mrt: unknown, objects?: readonly THREE.Object3D[]): Precompile {
  const own: Precompile[] = [];
  // What an object draws in a pass of its own, for the frame that first draws the object: it reads that pass then.
  for (const o of objects ?? []) {
    const pass = ownPassOf(o);
    const draws = pass?.draws(scene) ?? [];
    if (draws.length === 0) continue;
    const job = compilePass(renderer, pass!.scene, camera, pass!.target, null, draws);
    // Collected: each is built with the state it was collected in, and the renderer's own is the frame's pass's next.
    job.release();
    own.push(job);
  }
  const frame = compilePass(renderer, scene, camera, target, mrt, objects);
  if (own.length === 0) return frame;
  const all = [...own, frame];
  return {
    ...frame,
    // Whatever becomes of one, the others are built with the state the renderer has until then.
    done: Promise.allSettled(all.map((j) => j.done)).then((ends) => {
      for (const end of ends) if (end.status === 'rejected') throw end.reason;
    }),
    lastProgressAt: () => Math.max(...all.map((j) => j.lastProgressAt())),
    ...(frame.pipelines === undefined ? {} : { pipelines: Promise.allSettled(all.map((j) => j.pipelines)) }),
  };
}

/** {@link compileIntoTarget} of one pass's draws. */
function compilePass(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.RenderTarget | null, mrt: unknown, objects?: readonly THREE.Object3D[]): Precompile {
  const r = renderer as unknown as {
    getRenderTarget(): THREE.RenderTarget | null;
    setRenderTarget(t: THREE.RenderTarget | null): void;
    getMRT(): unknown;
    setMRT(m: unknown): void;
    compileAsync(s: THREE.Object3D, c: THREE.Camera, target?: THREE.Object3D | null, onProgress?: (() => void) | null): Promise<void>;
  };
  const target0 = r.getRenderTarget();
  const mrt0 = r.getMRT();
  let held = true;
  let last = performance.now();
  const release = (): void => {
    if (!held) return;
    held = false;
    r.setRenderTarget(target0);
    r.setMRT(mrt0);
  };
  r.setRenderTarget(target);
  r.setMRT(mrt);
  // The whole scene, not only what the camera frames now (compileAsync culls to its frustum while it
  // collects): a material first framed later — a camera turned to a side view, a mover come into view —
  // would build its pipeline in the frame that first draws it.
  const root = objects === undefined ? scene : objectsRoot(objects);
  const framed: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (!o.frustumCulled) return;
    o.frustumCulled = false;
    framed.push(o);
  });
  const shown: THREE.Object3D[] = [];
  for (const o of objects ?? []) {
    if (o.visible) continue;
    o.visible = true;
    shown.push(o);
  }
  const left = pipelinesLeft(renderer);
  let job: Promise<void>;
  try {
    // Three's scene lighting cache key (`callHashCache`) keys by `renderer.info.calls`, which `render()` and
    // `compute()` increment but `compileAsync()` does not; bumping it here ensures a compile after scene lights
    // changed computes a fresh lighting cache key instead of reusing the prior compile's key.
    const info = (renderer as unknown as { info?: { calls?: number } }).info;
    if (typeof info?.calls === 'number') info.calls += 1;
    // Its draws are collected before it first waits: as the next frames draw them, whatever the screen shows now.
    job = collectingDraws(renderer, () => r.compileAsync(root, camera, objects === undefined ? null : scene, () => void (last = performance.now())));
  } catch (e) {
    release();
    throw e;
  } finally {
    for (const o of framed) o.frustumCulled = true;
    for (const o of shown) o.visible = false;
  }
  const moved = (): void => void (last = performance.now());
  return {
    done: job.finally(release),
    lastProgressAt: () => last,
    ...(left === null ? {} : { pipelines: job.then(() => Promise.all(left.map((p) => p.then(moved, moved))), () => undefined) }),
    aside<T>(draw: () => T): T {
      if (!held) return draw();
      r.setRenderTarget(target0);
      r.setMRT(mrt0);
      try {
        return draw();
      } finally {
        // The draw can let this compile go (a post stack rebuilt inside it disposes the stack whose pass this compiles
        // into): its target is then not bound again, or every later frame would draw its last quad into that pass's
        // target under another stack's outputs (a pipeline without the target's second output fails).
        if (held) {
          r.setRenderTarget(target);
          r.setMRT(mrt);
        }
      }
    },
    release,
  };
}

/**
 * A root whose children are `objects` as they are (their parents and matrices untouched): three walks a compile's
 * root by its children, and with its matrix update off a root that is not a scene moves none of them.
 */
function objectsRoot(objects: readonly THREE.Object3D[]): THREE.Object3D {
  const root = new THREE.Object3D();
  root.matrixWorldAutoUpdate = false;
  (root as { children: THREE.Object3D[] }).children = [...objects];
  return root;
}
