/**
 * The environment's post stack: which passes and effects the drawn look, its quality level and the world want, the
 * stack built from them (`environment-nodes.ts` `buildPostPipeline`), and when another one is built.
 *
 * Building a stack makes every one of its full-screen programs in the frame that first draws it (where that frame is
 * held for the scene's programs, before it, with those: `makeOwn`), so it is built for what it holds, never for a number: a look's numbers and its colour table are put into the one there is. The effects
 * looks switch (bloom, the grading with its vignette, the depth of field, the ambient occlusion) stay in a stack while
 * anything is on the screen and rest where the drawn look has them not, drawing nothing; those of the looks the game may
 * go to as it stands (`EnvironmentRendererOptions.ahead`) are in from the start. For the occlusion that counts most:
 * every lit program reads it, so a look with it and one without would be other programs for all there is. A stack that
 * goes is let go once the next one has drawn: three shares a program between passes of the same code, and most of the
 * two are the same.
 *
 * No frame stands for a new stack: the one there is goes on being drawn while the next one makes what its passes draw
 * with beside the frames (`stack-rehearsal.ts`), and then that one takes over. The scene's programs are built for the
 * pass they are drawn in and for the screen's lights: where the next stack has others of these, everything in view is
 * made for it first as well (`next-picture.ts`). A quality change waits for nothing: it changes the programs as it is
 * (`quality-control.ts`).
 */
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { BLOOM_DEFAULTS, levelLighting, levelPost, type DrawnQualityLevel, type QualityLevelConfig } from '@thirdlight/project-model';
import type { CameraFocus } from '@thirdlight/runtime';
import { frameArbiter } from '@thirdlight/shared';

import type { EnvironmentRendererOptions, FogVolumeLike, PostLike, RenderOptions } from './environment';
import type { EnvironmentExposure } from './environment-exposure';
import { buildPostPipeline, compileIntoTarget, MAX_FOG_VOLUMES, postSceneLights, scenePassKey, type FogVolumeBox, type PostNumbers, type PostPipeline, type PostPlan } from './environment-nodes';
import { fogLightHolds, fogLightKey, fogLightSources } from './fog-light';
import { NO_TURNS, type TurnsLike } from './light-abilities';
import type { NextPicture } from './next-picture';
import { perfMark } from './perf-marks';
import { ScreenSpaceOcclusion } from './post-ao';
import { ContactShadowsLight } from './post-contact-shadows';
import { ReflectionsLight, reflectionsFlag, type ReflectionStats } from './post-reflections';
import { PostStageHides } from './post-stage-hides';
import { taauFlag, type TaauFlag } from './post-taau';
import { pageSearch } from './renderer-factory';

let reflectionsUrl: ReturnType<typeof reflectionsFlag> | undefined;
/** `?reflections=0` (none), `=screen` (no traced rays) or `=always` (never at rest): comparisons of what they cost and change. */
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
 *
 * The anti-aliasing a player named for themselves is drawn over any look, as
 * the level's temporal upscale is: it smooths the picture and brings no
 * effect the look leaves out.
 */
function drawnAntialias(look: NonNullable<PostLike['antialias']>, own: PostLike['antialias'], renderer: WebGPURenderer, render: RenderOptions, level: DrawnQualityLevel): 'none' | 'fxaa' | 'smaa' | 'taau' {
  const aa = look === 'none' && level.player?.antialias === true ? (level.post?.antialias ?? 'none') : look;
  const upscaleTaau = aa === 'none' && level.post?.antialias === 'taau' && upscaled(render);
  if (aa !== 'taau' && !upscaleTaau) return aa;
  const webgpu = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend === true;
  if (webgpu && render.temporal && taauFromUrl() !== 'off') return 'taau';
  if (upscaleTaau) return 'none';
  return own === 'fxaa' ? 'fxaa' : 'smaa';
}

/**
 * The anti-aliasing with sharp pixels: never one that smooths over time or moves a texel. The 3D world's edges keep
 * their multisampling where nothing else the frame draws needs a scene pass without samples; there SMAA smooths them,
 * also for a look that names no anti-aliasing (its other effect took the samples from it), and leaves alone what
 * sprites drew. `w`: what is wanted besides.
 */
function sharpAntialias(w: PostWanted, named: boolean, level: QualityLevelConfig): 'none' | 'smaa' {
  // Contact shadows and reflections are drawn with a look's effects and read the depth of a pass without samples.
  const withLook = named && (w.contact || w.reflections !== null);
  return anyPost({ ...w, aa: 'none' }) || withLook || (named && level.msaa === 0) ? 'smaa' : 'none';
}

/** Whether a look names an anti-aliasing of its own. */
const namesAntialias = (post: PostLike | undefined): boolean => (post?.antialias ?? 'none') !== 'none';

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

/** A frame's interval while no host set one (ms). */
const FRAME_MS = 1000 / 60;

/** The effects of a look that a stack can hold at rest. */
const OF_LOOKS = ['bloom', 'grading', 'dof', 'ssao'] as const;
/** All that come and go with a look or a scene and that a stack can hold at rest. */
const RESTING = [...OF_LOOKS, 'fogVolumes'] as const;
type RestingEffect = (typeof RESTING)[number];

/** The mark of a post stack built (again), with what it is built from: what changed is told by the one before. */
const POST_STACK_MARK = 'tl:post-stack';

const anyPost = (w: PostWanted): boolean => w.bloom || w.ssao || w.dof || w.fogVolumes || w.fogMarch !== null || w.underwater || w.grading || w.aa !== 'none';

type LookEffects = Pick<PostWanted, (typeof OF_LOOKS)[number]>;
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
const lookPost = (w: PostWanted, post: PostLike | undefined): boolean => w.bloom || w.ssao || w.dof || w.fogVolumes || w.grading || namesAntialias(post);

let contactOff: boolean | null = null;
/** `?contactShadows=0`: none at any level (a comparison of what they cost and change). */
function contactShadowsOff(): boolean {
  contactOff ??= new URLSearchParams(pageSearch()).get('contactShadows') === '0';
  return contactOff;
}

/** Which lights of the screen a stack feeds. */
interface ScreenKind {
  readonly ao: boolean;
  readonly contact: boolean;
  readonly reflections: boolean;
  /** The occlusion's history carries the contact shadows (its stage draws). */
  readonly carried: boolean;
}
const kindKey = (k: ScreenKind): string => `${k.ao ? 'a' : ''}${k.contact ? 'c' : ''}${k.reflections ? 'r' : ''}${k.carried ? 'h' : ''}`;

/**
 * A stack's screen-history lights (`screen-history.ts`): the occlusion light (post-ao.ts), the contact shadows'
 * (post-contact-shadows.ts) and the reflections' (post-reflections.ts), in the scene only while a stack draws them, so
 * lit programs sample no history nobody writes. With the reflections the occlusion's row is the reflections'
 * history's first layer (one texture for all three in a lit program). Others are other programs for all that is lit.
 */
class ScreenLights {
  readonly key: string;
  readonly ao: ScreenSpaceOcclusion | null;
  readonly contact: ContactShadowsLight | null;
  readonly reflections: ReflectionsLight | null;
  private readonly all: THREE.Light[];

  constructor(
    private readonly scene: THREE.Scene,
    kind: ScreenKind,
  ) {
    this.key = kindKey(kind);
    this.reflections = kind.reflections ? new ReflectionsLight() : null;
    this.ao = kind.ao ? new ScreenSpaceOcclusion(this.reflections) : null;
    this.contact = kind.contact ? new ContactShadowsLight(kind.carried ? this.ao : null) : null;
    this.all = [this.reflections, this.ao, this.contact].filter((l) => l !== null);
    if (this.all.length > 0) scene.add(...this.all);
  }

  /** The scene is lit by them, or as if they were not there. */
  show(on: boolean): void {
    for (const l of this.all) l.visible = on;
  }

  /** The picture seen through `camera` is drawn no more. */
  forget(camera: THREE.Camera): void {
    for (const l of [this.reflections, this.ao, this.contact]) l?.forget(camera);
  }

  dispose(): void {
    for (const l of this.all) {
      this.scene.remove(l);
      l.dispose();
    }
  }
}

/** How far from the camera is sharp (m): the look's own distance, or where the view has its target, as far as it has one. */
function focusDistance(dof: PostLike['dof'], view: CameraFocus | null): number {
  const own = dof?.focus ?? 10;
  return dof?.followTarget === true && view !== null ? own + (view.distance - own) * view.share : own;
}

/** The numbers of a look's effects, for those `w` has (null: an effect it has not), in a view of `focus`. */
function postNumbers(post: PostLike | undefined, w: Pick<PostWanted, 'bloom' | 'grading' | 'dof' | 'ssao'>, focus: CameraFocus | null): PostNumbers {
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
    dof: w.dof ? { focus: focusDistance(post?.dof, focus), aperture: post?.dof?.aperture ?? 0.002, maxBlur: post?.dof?.maxBlur ?? 0.01 } : null,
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

/** What makes another picture ready beside the frames, as the stacks use it. */
export type NextPictureLike = Pick<NextPicture, 'begin' | 'ready' | 'land' | 'cancel' | 'take'>;

/** What the stack needs of the environment it draws. */
export interface EnvironmentPostHost {
  readonly renderer: WebGPURenderer;
  readonly scene: THREE.Scene;
  readonly options: EnvironmentRendererOptions;
  readonly exposure: Pick<EnvironmentExposure, 'wanted' | 'metering'>;
  /** The quality level drawn. */
  level(): DrawnQualityLevel;
  /** The drawn look's post as its level leaves it. */
  post(): PostLike | undefined;
  /** The drawn look's post as it is authored. */
  authoredPost(): PostLike | undefined;
  /** A look's image (null: it cannot be read). */
  texture(assetId: string): Promise<THREE.Texture | null>;
}

/** What the look, the level and the world come to, as a stack is built from it. */
interface PostNeed {
  readonly key: string;
  readonly w: PostWanted;
  /** The look post-processes by itself. */
  readonly looks: boolean;
  /** A frame of it goes through a stack for something else than the exposure meter. */
  readonly needed: boolean;
  /** Without MSAA. */
  readonly noMsaa: boolean;
  readonly displayBackground: PostPlan['displayBackground'];
}

/** The stack one picture is drawn through. */
interface PictureStack {
  readonly stack: PostPipeline;
  /** What it draws with is made (it need not be while the game is still loading: its first frame makes it). */
  ready: boolean;
  /** The colour table in it or on its way there. */
  lut: string | null;
}

/** A way to draw the frame. */
interface PostWay {
  readonly key: string;
  readonly need: PostNeed;
  readonly plan: PostPlan | null;
  /** The stack of each picture, by its camera (none: the scene goes straight to the canvas). */
  readonly stacks: Map<THREE.Camera, PictureStack>;
  /** The pictures it is for, and those no stack could be built for. */
  cameras: readonly THREE.Camera[];
  readonly refused: Set<THREE.Camera>;
  /** The lights of the screen its stages feed. */
  readonly screen: ScreenLights;
  /** What its fog stages bind of the scene's lights (null: it has none), of those there were when their programs were built. */
  fog: string | null;
  /** The programs of its stages were built, or are being. */
  built: boolean;
  /** What the scene's programs for it are built for: the pass they are drawn in, and the lights of the screen. */
  readonly programs: string;
  /** It post-processes (a plain frame goes through a stack for its scale or its background alone). */
  readonly processes: boolean;
  /** The tone curve its last pass was built with. */
  tone: THREE.ToneMapping;
}

/**
 * The stacks the frame's pictures are drawn through: one for each picture (what its passes keep from frame to frame is
 * of what it shows), all built alike, and fed to the one set of screen lights that every picture's draws are lit by.
 */
export class EnvironmentPost {
  /** Why no stack is drawn though one is wanted (null: nothing went wrong). */
  fallback: string | null = null;
  /** Where a picture's view has its target, by its camera (null: it has none). */
  private readonly focus = new WeakMap<THREE.Camera, CameraFocus>();
  /** The stages a measurement hides. */
  readonly stages: PostStageHides;
  private readonly turns: TurnsLike;
  /** What frames are drawn by (null: none was). */
  private way: PostWay | null = null;
  /** What they will be drawn by, once everything in view is made for it. */
  private coming: PostWay | null = null;
  /** The next frame is drawn as it is wanted, whatever that takes. */
  private cut = false;
  /** The effects that stay in the stack. */
  private readonly kept: Record<RestingEffect, boolean> = { bloom: false, grading: false, dof: false, ssao: false, fogVolumes: false };
  /** The stacks before those there are, until these have drawn. */
  private leaving: PostPipeline[] = [];
  /** The colour table that was read last. */
  private lutRead: { readonly id: string; readonly image: THREE.Texture } | null = null;
  private volumes: readonly FogVolumeLike[] = [];
  /** The effects of the looks that may come, by their post at a level. */
  private readonly effects = new WeakMap<PostLike, { readonly level: QualityLevelConfig; readonly of: LookEffects }>();

  constructor(
    private readonly d: EnvironmentPostHost,
    /** The settings the stack is drawn with. */
    public render: RenderOptions,
  ) {
    this.turns = d.options.ahead?.turns ?? NO_TURNS;
    this.stages = new PostStageHides(() => this.stack?.passes ?? [], () => d.exposure.metering, () => this.atOnce());
  }

  /** The stack the first picture is drawn through (null: the scene goes straight to the canvas). */
  get stack(): PostPipeline | null {
    return this.stackOf(this.way?.cameras[0]);
  }

  /** The stack of the picture seen through `camera`. */
  stackOf(camera: THREE.Camera | undefined): PostPipeline | null {
    return camera === undefined ? null : (this.way?.stacks.get(camera)?.stack ?? null);
  }

  /**
   * Whether the picture seen through `camera` can be drawn as the next frame stands: one that joined others waits for
   * what its stack draws with, which is made beside their frames.
   */
  ready(camera: THREE.Camera): boolean {
    return this.way?.stacks.get(camera)?.ready !== false;
  }

  /** Where the target of the view seen through `camera` is (null: it has none). */
  setFocus(camera: THREE.Camera, focus: CameraFocus | null): void {
    if (focus === null) this.focus.delete(camera);
    else this.focus.set(camera, focus);
  }

  /** The MSAA samples of the frame path there is. */
  get samples(): number {
    return this.stack !== null ? this.way!.plan!.samples : this.d.renderer.samples;
  }

  /** What changes now is to be on the screen with the next frame: nothing goes on as it was meanwhile. */
  atOnce(): void {
    this.cut = true;
  }

  setRender(next: Partial<RenderOptions>): void {
    const was = this.render;
    this.render = { ...was, ...next };
    if (this.render.scale === was.scale && mostOf(this.render) === mostOf(was)) return;
    for (const w of [this.way, this.coming]) for (const { stack } of w?.stacks.values() ?? []) stack.setScale(this.render.scale, mostOf(this.render));
  }

  /** Whether a frame goes through a stack for its scale, or may come to. */
  get scales(): boolean {
    return upscaled(this.render);
  }

  setFogVolumes(volumes: readonly FogVolumeLike[]): void {
    this.volumes = volumes.slice(0, MAX_FOG_VOLUMES);
  }

  /** Whether the look drawn now has post effects of its own. */
  looksPost(): boolean {
    return lookPost(this.wanted(), this.d.post());
  }

  /** The passes the frame draws besides the plain picture's. */
  passes(): string[] {
    return this.stack !== null && this.way!.processes ? [...this.stack.passes] : [];
  }

  reflectionStats(): ReflectionStats | null {
    return this.way?.screen.reflections?.stats ?? null;
  }

  /** The stacks of the look as it is now, for the next frame of the pictures seen through `cameras` (the first one's first): others only where they hold something else. */
  follow(cameras: readonly THREE.Camera[]): void {
    const now = this.wanted();
    this.build(cameras, now, this.held(now));
    const post = this.d.post();
    for (const [camera, { stack }] of this.way!.stacks) stack.setParams(postNumbers(post, now, this.focus.get(camera) ?? null));
    this.followLut();
  }

  /** Before the stack of `camera`'s picture draws a frame. */
  update(camera: THREE.Camera, keyLight: readonly [number, number, number] | null): void {
    this.stackOf(camera)?.update(camera, fogVolumeBoxes(this.volumes), keyLight);
  }

  /** The frame of `camera`'s picture drawn through the stack it has (`plain`: without its effects). */
  draw(camera: THREE.Camera, plain: boolean): void {
    const stack = this.stackOf(camera)!;
    this.builds(this.way!);
    this.inItsTone(() => (plain ? stack.renderPlain() : stack.render()));
  }

  /**
   * What the stacks there are lack to draw their first frame is made now, all of it: what the driver has yet to make
   * for it. For the time before a frame that is held for the scene's programs: a stack that took its place at once
   * (the first one, and that of another quality level) would have that frame stand for its own.
   */
  makeOwn(): readonly Promise<void>[] {
    const { way } = this;
    if (way === null) return [];
    this.builds(way);
    const left: Promise<void>[] = [];
    this.inItsTone(() => {
      for (const { stack } of way.stacks.values()) left.push(...stack.makeOwn());
    });
    return left;
  }

  /** The programs of `way`'s stages are built from here on: for the lights there are now. */
  private builds(way: PostWay): void {
    if (way.built) return;
    way.fog = this.fogOf(way.plan);
    way.built = true;
  }

  /** Run `draw` in the tone the stacks were built for: a look's own comes with its stack. */
  private inItsTone(draw: () => void): void {
    const { renderer } = this.d;
    const { toneMapping } = renderer;
    if (this.way !== null) renderer.toneMapping = this.way.tone;
    try {
      draw();
    } finally {
      renderer.toneMapping = toneMapping;
    }
  }

  /** The stacks drew a frame: those before them are not read any more. */
  drawn(): void {
    for (const stack of this.leaving) stack.dispose();
    this.leaving = [];
  }

  dispose(): void {
    this.forgo();
    this.drawn();
    for (const { stack } of this.way?.stacks.values() ?? []) stack.dispose();
    this.way?.screen.dispose();
    this.way = null;
    this.stages.dispose();
  }

  /** What the look, the level and the world want drawn now. */
  private wanted(): PostWanted {
    const { d, render } = this;
    const { options, renderer } = d;
    const p = d.post();
    const level = d.level();
    const lighting = levelLighting(level);
    const w: PostWanted = {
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
    return render.sharp ? { ...w, aa: sharpAntialias(w, namesAntialias(p), level) } : w;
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
      for (const e of OF_LOOKS) kept[e] ||= of[e];
    }
    // Read by every lit program, and so not held where the settings or the quality level leave it out of every look.
    if (this.render.ao === 'off' || this.d.level().post?.ssao?.enabled === false) kept.ssao = false;
    return { ...w, ...kept, underwater: w.underwater || options.underwater?.(true) != null, fogMarch: w.fogMarch ?? options.fogMarch?.(true)?.key ?? null };
  }

  /**
   * Whether frames go through a stack where the look needs none: those on the screen did, or a look to come needs one
   * for its sky. Drawn straight to the canvas the scene has other programs, all of them.
   */
  private goesThrough(): boolean {
    if (this.stack !== null && !this.turns.over(Number.POSITIVE_INFINITY)) return true;
    for (const { sky } of this.d.options.ahead?.toCome() ?? []) if (sky?.mode === 'color' || sky?.mode === 'texture') return true;
    return false;
  }

  private effectsOf(post: PostLike): LookEffects {
    const level = this.d.level();
    let e = this.effects.get(post);
    if (e === undefined || e.level !== level) this.effects.set(post, (e = { level, of: lookEffects(levelPost(post as Parameters<typeof levelPost>[0], level.post) as PostLike | undefined, true) }));
    return e.of;
  }

  /** What the fog's stages bind of the scene's lights. */
  private lightKey(): string {
    return fogLightKey(fogLightSources(postSceneLights(this.d.renderer, this.d.scene)));
  }

  /** The stacks that hold `w` where the look wants `now` of it. */
  private build(cameras: readonly THREE.Camera[], now: PostWanted, w: PostWanted): void {
    const camera = cameras[0]!;
    const need = this.needOf(now, w, camera);
    const next = this.d.options.ahead?.next;
    const atOnce = this.cut || this.way === null || next === undefined || this.turns.over(Number.POSITIVE_INFINITY);
    this.cut = false;
    const { way } = this;
    // Fog at rest binds the lights it was built for: it draws nothing.
    const fogs = now.fogVolumes || now.fogMarch !== null;
    if (way?.key === need.key) {
      this.forgo();
      if (fogs && !this.fogHolds(way)) return this.take(this.make(need, cameras, way.screen));
      this.fill(way, cameras, atOnce);
      this.makeReady(way);
      return;
    }
    if (this.coming?.key !== need.key) {
      this.forgo();
      const plan = this.planOf(need, camera);
      const kind = this.screenOf(need, camera);
      const same = way !== null && this.programsOf(plan, kind, camera) === way.programs;
      const made = this.make(need, cameras, same || (atOnce && way?.screen.key === kindKey(kind)) ? way.screen : null, plan);
      if (atOnce) return this.take(made);
      this.bring(made, next);
    }
    const coming = this.coming!;
    // Other lights its fog reads: the same passes, made ready from their start. (Another picture: its own.)
    if (fogs && !this.fogHolds(coming)) this.remake(coming, cameras);
    else this.fill(coming, cameras, false);
    if (way !== null && !atOnce && !this.comes(coming, next)) {
      // What goes on being drawn follows as well.
      if (way.fog !== null && fogs && !this.fogHolds(way)) this.remake(way, cameras);
      else this.fill(way, cameras, false);
      this.makeReady(way);
      return this.d.options.onChange?.();
    }
    this.coming = null;
    if (way !== null && coming.programs !== way.programs) {
      way.screen.show(false);
      coming.screen.show(true);
      if (atOnce) next?.cancel();
      else next.land();
    }
    this.take(coming);
  }

  /** `way` is drawn once everything it draws with is made. */
  private bring(way: PostWay, next: NextPictureLike): void {
    const { renderer, scene } = this.d;
    this.coming = way;
    if (way.programs === this.way!.programs) return;
    way.screen.show(false);
    const camera = (): THREE.Camera => way.cameras[0]!;
    next.begin({
      scene,
      get camera() {
        return camera();
      },
      lit: (take) => {
        const shown = this.way!.screen;
        shown.show(false);
        way.screen.show(true);
        try {
          return take();
        } finally {
          way.screen.show(false);
          shown.show(true);
        }
      },
      // (Every picture draws with the same programs: the first one's are all of theirs.)
      compile: (objects) => {
        const stack = way.stacks.get(camera())?.stack;
        return stack === undefined ? compileIntoTarget(renderer, scene, camera(), renderer.getRenderTarget(), renderer.getMRT(), objects) : stack.compileAsync(camera(), objects);
      },
    });
  }

  /** Whether `way` can take over: its own passes have their programs, and everything in view is made for it. */
  private comes(way: PostWay, next: NextPictureLike): boolean {
    return this.makeReady(way) && (way.programs === this.way!.programs || next.ready());
  }

  /** What the stacks of `way` draw with, made a little in each frame: whether all of it is there. */
  private makeReady(way: PostWay): boolean {
    for (const s of way.stacks.values()) {
      if (s.ready) continue;
      const ms = frameArbiter.grant('postStack', frameArbiter.intervalMs ?? FRAME_MS);
      if (ms <= 0) return false;
      const t0 = performance.now();
      this.builds(way);
      s.ready = s.stack.rehearse(ms);
      frameArbiter.took('postStack', performance.now() - t0);
      if (!s.ready) return false;
    }
    return true;
  }

  /** What was to come does not. */
  private forgo(): void {
    const { coming } = this;
    if (coming === null) return;
    this.coming = null;
    this.d.options.ahead?.next?.cancel();
    for (const { stack } of coming.stacks.values()) stack.dispose();
    if (coming.screen !== this.way?.screen) coming.screen.dispose();
  }

  /** `way` draws the next frame. */
  private take(way: PostWay): void {
    const before = this.way;
    this.way = way;
    for (const s of way.stacks.values()) s.ready = true;
    if (before === null) return;
    if (before.screen !== way.screen) before.screen.dispose();
    this.drawn();
    const stacks = [...before.stacks.values()].map((s) => s.stack);
    if (way.stacks.size > 0) this.leaving = stacks;
    else for (const stack of stacks) stack.dispose();
  }

  /** What the look, the level and the world come to where the stack is to hold `w`. */
  private needOf(now: PostWanted, w: PostWanted, camera: THREE.Camera): PostNeed {
    const { render, stages } = this;
    const { renderer, scene, options } = this.d;
    const level = this.d.level();
    const post = this.d.post();
    // A level without MSAA (the engine's low) draws through a plain scene pass (no samples) even
    // without post effects: WebGPURenderer's own canvas pass always multisamples when it was made to.
    const noMsaa = level.msaa === 0;
    const looks = lookPost(now, post);
    // A render scale below 1 (or one dynamic resolution may lower) draws through the pipeline's upscale.
    const upscaling = this.scales;
    const scenePasses = options.scenePasses?.(camera) ?? null;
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
    const needed = anyPost(w) || noMsaa || displayBackground !== null || upscaling || scenePasses !== null || this.goesThrough();
    // Neither the look's numbers nor its colour table are in the key, nor the exposure (a renderer setting) or the
    // scale: the built stack takes them as they are. Nor the level: what it changes (the wanted passes, the post,
    // MSAA) is, so a level that draws the same stack rebuilds nothing.
    const key = JSON.stringify({ w: { ...w, meter: !needed && w.meter }, sharp: render.sharp, lamps: w.fogVolumes ? levelLighting(level).fog.volumeLampPoints : null, looks, tone: post?.toneMapping ?? null, stages: stages.key(), noMsaa, displayBackground, ao: w.ssao ? render.ao : null, upscale: upscaling ? render.upscale : null, twoPass: scenePasses !== null, view: scenePasses?.view()?.key ?? null });
    return { key, w, looks, needed, noMsaa, displayBackground };
  }

  /** The lights of the screen a stack for `need` feeds. With a post effect only: a frame through the stack for another reason (render scale, culling, no MSAA) looks as without. */
  private screenOf(need: PostNeed, camera: THREE.Camera): ScreenKind {
    const { w, looks } = need;
    const perspective = camera instanceof THREE.PerspectiveCamera;
    const contact = w.contact && perspective && looks;
    return { ao: w.ssao && perspective, contact, reflections: w.reflections !== null && perspective && looks, carried: contact && w.ssao };
  }

  /** The plan of a stack for `need` (null: the scene goes straight to the canvas). */
  private planOf(need: PostNeed, camera: THREE.Camera): PostPlan | null {
    const { render } = this;
    const { renderer, options } = this.d;
    const { w } = need;
    if (!need.needed && !w.meter) return null;
    const kind = this.screenOf(need, camera);
    const perspective = camera instanceof THREE.PerspectiveCamera;
    const n = postNumbers(this.d.post(), w, this.focus.get(camera) ?? null);
    const scenePasses = options.scenePasses?.(camera) ?? null;
    return {
      ao: n.ao !== null && perspective && render.ao !== 'off' ? { kind: render.ao, ...n.ao } : null,
      contactShadows: kind.contact,
      reflections: kind.reflections ? { quality: w.reflections!, traced: w.traced, view: reflectionsFromUrl() === 'view', always: reflectionsFromUrl() === 'always' } : null,
      fogVolumes: w.fogVolumes,
      fogVolumeLampPoints: levelLighting(this.d.level()).fog.volumeLampPoints,
      underwater: w.underwater ? (options.underwater?.(true) ?? null) : null,
      fogMarch: w.fogMarch !== null ? (options.fogMarch?.(true) ?? null) : null,
      dof: perspective ? n.dof : null,
      bloom: n.bloom,
      grading: n.grading,
      aa: w.aa,
      sharp: render.sharp,
      motionView: taauFromUrl() === 'motion',
      pictures: options.pictures === true,
      displayBackground: need.displayBackground,
      // The post stack renders without MSAA (as the archived EffectComposer did); a plain frame keeps the renderer's.
      samples: anyPost(w) || need.noMsaa ? 0 : renderer.samples,
      upscale: this.scales ? { filter: render.upscale, scale: render.scale, most: mostOf(render) } : null,
      scenePasses,
      pyramidView: scenePasses?.view() ?? null,
    };
  }

  private programsOf(plan: PostPlan | null, kind: ScreenKind, camera: THREE.Camera): string {
    return `${plan === null ? 'canvas' : scenePassKey(this.d.renderer, camera, this.stages.plan(plan))}|${kindKey(kind)}`;
  }

  /** The way to draw `need`: with the lights of the screen `screen`, else with its own. */
  private make(need: PostNeed, cameras: readonly THREE.Camera[], screen: ScreenLights | null, plan = this.planOf(need, cameras[0]!)): PostWay {
    const kind = this.screenOf(need, cameras[0]!);
    const way: PostWay = { key: need.key, need, plan, stacks: new Map(), cameras, refused: new Set(), screen: screen ?? new ScreenLights(this.d.scene, kind), fog: this.fogOf(plan), built: false, programs: this.programsOf(plan, kind, cameras[0]!), processes: anyPost(need.w), tone: this.d.renderer.toneMapping };
    perfMark(POST_STACK_MARK, { key: way.key, lights: way.fog });
    this.fill(way, cameras, false);
    return way;
  }

  /** `way` for other lights its fog reads: the same stages again, and the scene's programs for them. */
  private remake(way: PostWay, cameras: readonly THREE.Camera[]): void {
    const before = [...way.stacks.values()];
    way.stacks.clear();
    way.refused.clear();
    way.fog = this.fogOf(way.plan);
    way.built = false;
    way.tone = this.d.renderer.toneMapping;
    const drawn = way === this.way;
    perfMark(POST_STACK_MARK, { key: way.key, lights: way.fog });
    this.fill(way, cameras, drawn);
    if (drawn) this.drawn();
    for (const { stack } of before) {
      if (drawn) this.leaving.push(stack);
      else stack.dispose();
    }
  }

  /**
   * A stack for each of these pictures, and none for one that is gone. `atOnce`: a new one draws the next frame,
   * whatever it has to make for it, as the first picture's always does (the canvas is never without one).
   */
  private fill(way: PostWay, cameras: readonly THREE.Camera[], atOnce: boolean): void {
    if (way.cameras === cameras && way.stacks.size > 0) return;
    way.cameras = cameras;
    const drawn = way === this.way;
    const gone: PostPipeline[] = [];
    for (const [camera, { stack }] of way.stacks) {
      if (cameras.includes(camera)) continue;
      way.stacks.delete(camera);
      gone.push(stack);
      way.screen.forget(camera);
    }
    if (way.plan !== null) {
      for (const camera of cameras) {
        if (way.stacks.has(camera) || way.refused.has(camera)) continue;
        const stack = this.stackFor(way, camera);
        if (stack === null) way.refused.add(camera);
        else way.stacks.set(camera, { stack, ready: atOnce || (drawn && camera === cameras[0]), lut: null });
      }
    }
    // One that drew stays until the others have: they take the programs it was drawn with.
    if (drawn) this.leaving.push(...gone);
    else for (const stack of gone) stack.dispose();
  }

  private stackFor(way: PostWay, camera: THREE.Camera): PostPipeline | null {
    const { renderer, scene, options } = this.d;
    const { screen } = way;
    // Each picture has passes of its own over the scene: what is hidden in one is not in the other.
    const scenePasses = options.scenePasses?.(camera) ?? null;
    const plan = { ...way.plan!, scenePasses, pyramidView: scenePasses?.view() ?? null };
    try {
      const p = buildPostPipeline(renderer, scene, camera, this.stages.plan(plan), { aoLight: screen.ao, contactLight: screen.contact, reflectionsLight: screen.reflections });
      this.fallback = null;
      return p;
    } catch (e) {
      this.fallback = `post-processing is off: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
      return null;
    }
  }

  /** What the fog stages of `plan` bind of the scene's lights now (null: it has none). */
  private fogOf(plan: PostPlan | null): string | null {
    return plan !== null && (plan.fogVolumes || plan.fogMarch != null) ? this.lightKey() : null;
  }

  /** Whether the fog of `way` reads the lights there are. (Not built yet, it will: a stack is made before the scene's first draws are looked through, and its lights are not known then.) */
  private fogHolds(way: PostWay): boolean {
    if (!way.built) way.fog = this.fogOf(way.plan);
    return way.fog !== null && fogLightHolds(way.fog, this.lightKey());
  }

  /** The look's colour table into the stacks: the one there stays until the next has been read. */
  private followLut(): void {
    const id = this.d.post()?.grading?.lut ?? null;
    for (const [camera, s] of this.way!.stacks) {
      if (id === s.lut) continue;
      s.lut = id;
      if (id === null) s.stack.setLut(null);
      else if (this.lutRead?.id === id) s.stack.setLut(lutTexture(this.lutRead.image));
      else {
        void this.d.texture(id).then((image) => {
          if (this.way?.stacks.get(camera) !== s || s.lut !== id) return;
          if (image !== null) this.lutRead = { id, image };
          s.stack.setLut(image === null ? null : lutTexture(image));
          this.d.options.onChange?.();
        });
      }
    }
  }
}
