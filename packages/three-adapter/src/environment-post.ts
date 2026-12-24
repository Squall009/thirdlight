/**
 * The environment's post stack: which passes and effects the drawn look, its quality level and the world want, the
 * stack built from them (`environment-nodes.ts` `buildPostPipeline`), and when another one is built.
 *
 * Building a stack makes every one of its full-screen programs in the frame that first draws it, so it is built for
 * what it holds, never for a number: a look's numbers and its colour table are put into the one there is. The effects
 * looks switch (bloom, the grading with its vignette, the depth of field) stay in a stack while anything is on the
 * screen and rest where the drawn look has them not, drawing nothing; those of the looks the game may go to as it
 * stands (`EnvironmentRendererOptions.ahead`) are in from the start. A stack that goes is let go once the next one
 * has drawn: three shares a program between passes of the same code, and most of the two are the same.
 */
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { BLOOM_DEFAULTS, levelLighting, levelPost, type QualityLevelConfig } from '@thirdlight/project-model';

import type { EnvironmentRendererOptions, FogVolumeLike, PostLike, RenderOptions } from './environment';
import type { EnvironmentExposure } from './environment-exposure';
import { buildPostPipeline, MAX_FOG_VOLUMES, postSceneLights, type FogVolumeBox, type PostNumbers, type PostPipeline, type PostPlan } from './environment-nodes';
import { fogLightHolds, fogLightKey, fogLightSources } from './fog-light';
import { NO_TURNS, type TurnsLike } from './light-abilities';
import { perfMark } from './perf-marks';
import { ScreenSpaceOcclusion } from './post-ao';
import { ContactShadowsLight } from './post-contact-shadows';
import { ReflectionsLight, reflectionsFlag, type ReflectionStats } from './post-reflections';
import { PostStageHides } from './post-stage-hides';
import { taauFlag, type TaauFlag } from './post-taau';
import { pageSearch } from './renderer-factory';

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
/** The largest scale a stack drawn with `o` steps to. */
const mostOf = (o: RenderOptions): number => Math.max(o.scale, o.most ?? o.scale);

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

/** The passes and effects a look at a level wants drawn. `fogMarch`: the march's tier row, null while no density window holds gas. */
interface PostWanted {
  readonly bloom: boolean;
  readonly ssao: boolean;
  readonly dof: boolean;
  readonly fogVolumes: boolean;
  readonly fogMarch: string | null;
  readonly underwater: boolean;
  readonly grading: boolean;
  readonly aa: 'none' | 'fxaa' | 'smaa' | 'taau';
  readonly contact: boolean;
  readonly reflections: 'medium' | 'high' | null;
  readonly traced: boolean;
  readonly meter: boolean;
}

/** The effects that come and go with a look or a scene and that a stack can hold at rest. */
const RESTING = ['bloom', 'grading', 'dof', 'fogVolumes'] as const;
type RestingEffect = (typeof RESTING)[number];

/** The mark of a post stack built (again), with what it is built from: what changed is told by the one before. */
const POST_STACK_MARK = 'tl:post-stack';

const anyPost = (w: PostWanted): boolean => w.bloom || w.ssao || w.dof || w.fogVolumes || w.fogMarch !== null || w.underwater || w.grading || w.aa !== 'none';

type LookEffects = Pick<PostWanted, 'bloom' | 'ssao' | 'dof' | 'grading'>;
/** The effects a look asks for by itself, whatever the level and the world hold. */
function lookEffects(p: PostLike | undefined, ao: boolean): LookEffects {
  const g = p?.grading;
  return {
    bloom: p?.bloom?.enabled === true,
    ssao: p?.ssao?.enabled === true && ao,
    dof: p?.dof?.enabled === true,
    grading: (g !== undefined && (g.brightness !== undefined || g.contrast !== undefined || g.saturation !== undefined || g.tint !== undefined || g.lut !== undefined || g.lift !== undefined || g.gamma !== undefined || g.gain !== undefined)) || p?.vignette?.enabled === true,
  };
}

/**
 * Whether the look itself post-processes: the temporal upscale a level lays on
 * a look without anti-aliasing draws through the stack but is no look effect,
 * so it brings no contact shadows or reflections the look would not draw.
 */
const lookPost = (w: PostWanted, post: PostLike | undefined): boolean => w.bloom || w.ssao || w.dof || w.fogVolumes || w.grading || (w.aa !== 'none' && (post?.antialias ?? 'none') !== 'none');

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

/** The numbers of a look's effects, for those `w` has (null: an effect it has not). */
function postNumbers(post: PostLike | undefined, w: Pick<PostWanted, 'bloom' | 'grading' | 'dof' | 'ssao'>): PostNumbers {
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
    dof: w.dof ? { focus: post?.dof?.focus ?? 10, aperture: post?.dof?.aperture ?? 0.002, maxBlur: post?.dof?.maxBlur ?? 0.01 } : null,
    ao: w.ssao ? { radius: post?.ssao?.radius ?? 0.5, intensity: post?.ssao?.intensity ?? 1 } : null,
  };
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

/** A tone curve (not `none`): the no-post background is then laid under the frame; under `none` (linear: exposed, no curve) the renderer's own output already draws it so. */
function hasCurve(t: THREE.ToneMapping): boolean {
  return t !== THREE.NoToneMapping && t !== THREE.LinearToneMapping;
}

/** What the stack needs of the environment it draws. */
export interface EnvironmentPostHost {
  readonly renderer: WebGPURenderer;
  readonly scene: THREE.Scene;
  readonly options: EnvironmentRendererOptions;
  readonly exposure: Pick<EnvironmentExposure, 'wanted' | 'metering'>;
  /** The quality level drawn. */
  level(): QualityLevelConfig;
  /** The drawn look's post as its level leaves it. */
  post(): PostLike | undefined;
  /** The drawn look's post as it is authored. */
  authoredPost(): PostLike | undefined;
  /** A look's image (null: it cannot be read). */
  texture(assetId: string): Promise<THREE.Texture | null>;
}

export class EnvironmentPost {
  /** The stack frames are drawn through (null: the scene goes straight to the canvas). */
  stack: PostPipeline | null = null;
  /** The MSAA samples of the frame path there is. */
  samples: number;
  /** Why no stack is drawn though one is wanted (null: nothing went wrong). */
  fallback: string | null = null;
  /** The stages a measurement hides. */
  readonly stages: PostStageHides;
  private readonly screenLights: ScreenLights;
  private readonly turns: TurnsLike;
  /** What the stack is built from (`''`: build it again). */
  private key = '';
  /** The stack post-processes (a plain frame goes through one for its scale or its background alone). */
  private processes = false;
  /** The effects that stay in the stack. */
  private readonly kept: Record<RestingEffect, boolean> = { bloom: false, grading: false, dof: false, fogVolumes: false };
  /** What the stack's fog stages bind of the scene's lights (null: it has none). */
  private lights: string | null = null;
  /** The stack before this one, until this one has drawn. */
  private leaving: PostPipeline | null = null;
  /** The colour table in the stack or on its way there, and the last one that was read. */
  private lut: string | null = null;
  private lutRead: { readonly id: string; readonly image: THREE.Texture } | null = null;
  private volumes: readonly FogVolumeLike[] = [];
  private width = 1;
  private height = 1;
  /** The effects of the looks that may come, by their post at a level. */
  private readonly effects = new WeakMap<PostLike, { readonly level: QualityLevelConfig; readonly of: LookEffects }>();

  constructor(
    private readonly d: EnvironmentPostHost,
    /** The settings the stack is drawn with. */
    public render: RenderOptions,
  ) {
    this.samples = d.renderer.samples;
    this.screenLights = new ScreenLights(d.scene);
    this.turns = d.options.ahead?.turns ?? NO_TURNS;
    this.stages = new PostStageHides(() => this.stack?.passes ?? [], () => d.exposure.metering, () => (this.key = ''));
  }

  setRender(next: Partial<RenderOptions>): void {
    const was = this.render;
    this.render = { ...was, ...next };
    if (this.render.scale !== was.scale || mostOf(this.render) !== mostOf(was)) this.stack?.setScale(this.render.scale, mostOf(this.render));
  }

  /** Whether a frame goes through a stack for its scale, or may come to. */
  get scales(): boolean {
    return upscaled(this.render);
  }

  setFogVolumes(volumes: readonly FogVolumeLike[]): void {
    this.volumes = volumes.slice(0, MAX_FOG_VOLUMES);
  }

  resize(width: number, height: number): void {
    // The node passes follow the canvas size themselves (only the depth of field's pixel blur needs it).
    if (width === this.width && height === this.height) return;
    [this.width, this.height] = [width, height];
    this.stack?.setSize(width, height, this.d.renderer.getPixelRatio());
  }

  /** Whether the look drawn now has post effects of its own. */
  looksPost(): boolean {
    return lookPost(this.wanted(), this.d.post());
  }

  /** The passes the frame draws besides the plain picture's. */
  passes(): string[] {
    return this.processes && this.stack !== null ? [...this.stack.passes] : [];
  }

  reflectionStats(): ReflectionStats | null {
    return this.screenLights.reflections?.stats ?? null;
  }

  /** The stack of the look as it is now, for the next frame of `camera`: another one only where it holds something else. */
  follow(camera: THREE.Camera): void {
    const now = this.wanted();
    this.build(camera, now, this.held(now));
    this.stack?.setParams(postNumbers(this.d.post(), now));
    this.followLut();
  }

  /** Before the stack draws a frame of `camera`. */
  update(camera: THREE.Camera, keyLight: readonly [number, number, number] | null): void {
    this.stack?.update(camera, fogVolumeBoxes(this.volumes), keyLight);
  }

  /** The stack drew a frame: the one before it is not read any more. */
  drawn(): void {
    this.leaving?.dispose();
    this.leaving = null;
  }

  dispose(): void {
    this.drawn();
    this.stack?.dispose();
    this.stack = null;
    this.screenLights.keep(false, false, false, false);
    this.stages.dispose();
  }

  /** What the look, the level and the world want drawn now. */
  private wanted(): PostWanted {
    const { d, render } = this;
    const { options, renderer } = d;
    const p = d.post();
    const level = d.level();
    const lighting = levelLighting(level);
    return {
      ...lookEffects(p, render.ao !== 'off'),
      fogVolumes: this.volumes.length > 0,
      underwater: options.underwater?.() != null,
      fogMarch: options.fogMarch?.()?.key ?? null,
      aa: drawnAntialias(p?.antialias ?? 'none', d.authoredPost()?.antialias, renderer, render, level),
      // Not a post effect of its own: drawn with the look's post effects (it needs the scene pass's depth).
      contact: !contactShadowsOff() && lighting.contactShadows,
      // As contact shadows: drawn with the look's post effects. WebGL 2 keeps the environment and probes.
      reflections: reflectionsWanted(renderer, level),
      traced: reflectionsFromUrl() !== 'screen',
      // Not a post effect: the scene drawn into the stack's texture for the auto-exposure meter (the picture as without).
      meter: d.exposure.wanted(),
    };
  }

  /**
   * What a stack drawn for `w` holds: with it the effects that stay (those it had, and those of the looks to come),
   * and a stage expected (its water or its fog is in the world, though no view is in it now). They are built with the
   * rest and rest, so that a look that has them, or walking into them, builds nothing.
   */
  private held(w: PostWanted): PostWanted {
    const { kept } = this;
    const { options } = this.d;
    if (!anyPost(w) || this.turns.over(Number.POSITIVE_INFINITY)) for (const e of RESTING) kept[e] = false;
    if (!anyPost(w)) return w;
    for (const e of RESTING) kept[e] ||= w[e];
    for (const look of options.ahead?.toCome() ?? []) {
      if (look.post === undefined) continue;
      const of = this.effectsOf(look.post);
      for (const e of ['bloom', 'grading', 'dof'] as const) kept[e] ||= of[e];
    }
    return { ...w, ...kept, underwater: w.underwater || options.underwater?.(true) != null, fogMarch: w.fogMarch ?? options.fogMarch?.(true)?.key ?? null };
  }

  private effectsOf(post: PostLike): LookEffects {
    const level = this.d.level();
    let e = this.effects.get(post);
    if (e === undefined || e.level !== level) this.effects.set(post, (e = { level, of: lookEffects(levelPost(post as Parameters<typeof levelPost>[0], level.post) as PostLike | undefined, false) }));
    return e.of;
  }

  /** What the fog's stages bind of the scene's lights. */
  private lightKey(): string {
    return fogLightKey(fogLightSources(postSceneLights(this.d.renderer, this.d.scene)));
  }

  /** The stack that holds `w` where the look wants `now` of it. */
  private build(camera: THREE.Camera, now: PostWanted, w: PostWanted): void {
    const { render, screenLights, stages } = this;
    const { renderer, scene, options } = this.d;
    const level = this.d.level();
    const post = this.d.post();
    // A level without MSAA (the engine's low) draws through a plain scene pass (no samples) even
    // without post effects: WebGPURenderer's own canvas pass always multisamples when it was made to.
    const noMsaa = level.msaa === 0;
    const isPost = anyPost(w);
    const looks = lookPost(now, post);
    // A render scale below 1 (or one dynamic resolution may lower) draws through the pipeline's upscale.
    const upscaling = this.scales;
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
    const displayBackground = !looks && hasCurve(renderer.toneMapping) && bgKind !== null && !(bgKind === 'image' && upscaling) ? bgKind : null;
    // A frame that needs no stack for anything else goes through one for the exposure meter.
    const needed = isPost || noMsaa || displayBackground !== null || upscaling || scenePasses !== null;
    // Neither the look's numbers nor its colour table are in the key, nor the exposure (a renderer setting) or the
    // scale: the built stack takes them as they are. Nor the level: what it changes (the wanted passes, the post,
    // MSAA) is, so a level that draws the same stack rebuilds nothing.
    const key = JSON.stringify({ w: { ...w, meter: !needed && w.meter }, lamps: w.fogVolumes ? levelLighting(level).fog.volumeLampPoints : null, looks, tone: post?.toneMapping ?? null, stages: stages.key(), cam: camera.uuid, noMsaa, displayBackground, ao: w.ssao ? render.ao : null, upscale: upscaling ? render.upscale : null, twoPass: scenePasses !== null, view: pyramidView?.key ?? null });
    // Fog at rest binds the lights it was built for: it draws nothing.
    const fogs = now.fogVolumes || now.fogMarch !== null;
    if (key === this.key && (!fogs || (this.lights !== null && fogLightHolds(this.lights, this.lightKey())))) return;
    this.key = key;
    this.lights = w.fogVolumes || w.fogMarch !== null ? this.lightKey() : null;
    perfMark(POST_STACK_MARK, { key, lights: this.lights });
    const before = this.stack;
    this.stack = null;
    this.lut = null;
    this.processes = isPost;
    this.samples = renderer.samples;
    const perspective = camera instanceof THREE.PerspectiveCamera;
    // With a post effect only: a frame through the stack for another reason (render scale, culling, no MSAA) looks as without.
    const contact = w.contact && perspective && looks;
    const reflections = w.reflections !== null && perspective && looks ? w.reflections : null;
    screenLights.keep(w.ssao && perspective, contact, reflections !== null, contact && w.ssao && render.ao !== 'off');
    if (!needed && !w.meter) {
      this.drawn();
      return void before?.dispose();
    }
    const n = postNumbers(post, w);
    const plan: PostPlan = {
      ao: n.ao !== null && perspective && render.ao !== 'off' ? { kind: render.ao, ...n.ao } : null,
      contactShadows: contact,
      reflections: reflections === null ? null : { quality: reflections, traced: w.traced, view: reflectionsFromUrl() === 'view' },
      fogVolumes: w.fogVolumes,
      fogVolumeLampPoints: levelLighting(level).fog.volumeLampPoints,
      underwater: w.underwater ? (options.underwater?.(true) ?? null) : null,
      fogMarch: w.fogMarch !== null ? (options.fogMarch?.(true) ?? null) : null,
      dof: perspective ? n.dof : null,
      bloom: n.bloom,
      grading: n.grading,
      aa: w.aa,
      motionView: taauFromUrl() === 'motion',
      displayBackground,
      // The post stack renders without MSAA (as the archived EffectComposer did); a plain frame keeps the renderer's.
      samples: isPost || noMsaa ? 0 : renderer.samples,
      upscale: upscaling ? { filter: render.upscale, scale: render.scale, most: mostOf(render) } : null,
      scenePasses,
      pyramidView,
    };
    try {
      const p = buildPostPipeline(renderer, scene, camera, stages.plan(plan), { aoLight: screenLights.ao, contactLight: screenLights.contact, reflectionsLight: screenLights.reflections });
      p.setSize(this.width, this.height, renderer.getPixelRatio());
      this.stack = p;
      this.samples = plan.samples;
      this.fallback = null;
    } catch (e) {
      this.fallback = `post-processing is off: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
    }
    this.drawn();
    if (this.stack === null) before?.dispose();
    else this.leaving = before;
  }

  /** The look's colour table into the stack: the one there stays until the next has been read. */
  private followLut(): void {
    const { stack } = this;
    const id = this.d.post()?.grading?.lut ?? null;
    if (stack === null || id === this.lut) return;
    this.lut = id;
    if (id === null) return stack.setLut(null);
    if (this.lutRead?.id === id) return stack.setLut(lutTexture(this.lutRead.image));
    void this.d.texture(id).then((image) => {
      if (this.stack !== stack || this.lut !== id) return;
      if (image !== null) this.lutRead = { id, image };
      stack.setLut(image === null ? null : lutTexture(image));
      this.d.options.onChange?.();
    });
  }
}
