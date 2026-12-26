/**
 * The adapter's render settings: the kind of ambient occlusion, the render
 * scale, dynamic resolution and sharp pixels (the project's
 * `ambient_occlusion`, `render_scale`, `dynamic_resolution`, `sharp_pixels`,
 * or a player's settings fields), applied to the environment renderer, and
 * occlusion culling (`occlusion_culling`, read by the occlusion culler), with
 * dynamic resolution fed from each drawn frame's GPU time (`gpu-timing.ts`)
 * and frame interval, and what the GPU needs told to the pacing, which picks
 * the rate.
 *
 * Kept out of `adapter.ts`: the adapter creates one, tells it the settings and
 * each drawn frame, and draws through the environment renderer while
 * `needsEnvironment()` says the scale needs its pipeline.
 */
import { frameTargetMs, type FramePacingStats, type GpuNeeds } from '@thirdlight/runtime';
import { AMBIENT_OCCLUSION_DEFAULT, OCCLUSION_CULLING_DEFAULT, type OcclusionCulling, RENDER_SCALE_MAX, RENDER_SCALE_MIN, renderScaleOf } from '@thirdlight/project-model';

import { DynamicResolution, type DynamicResolutionState } from './dynamic-resolution';
import type { EnvironmentRenderer } from './environment';
import { gpuPassTimes } from './gpu-pass-times';
import type { GpuTiming } from './gpu-timing';
import type { UpscaleFilter } from './post-upscale';

/** The settings a host gives (structural: the project-model `RenderSettings` plus page diagnostics). */
export interface RenderSettingsLike {
  readonly ambientOcclusion?: 'off' | 'ssao' | 'gtao';
  /** 0.5–1 (out of range: clamped). */
  readonly renderScale?: number;
  readonly dynamicResolution?: boolean;
  /**
   * Every pixel drawn, whatever scale and dynamic resolution the project, the level and the player set: the picture is
   * not smoothed over time, and a scaled display shows it in whole pixels of its own (adapter-renderer.ts).
   */
  readonly sharpPixels?: boolean;
  /**
   * Of a level's `defaults`: the least share of the render scale the dynamic resolution they turn on draws at (absent
   * or 0: down to the least scale there is). A level that sets one draws the look as authored: a frame without post
   * effects goes straight to the canvas there, at its scale. Dynamic resolution a project or a player turned on asks no share.
   */
  readonly leastScaleShare?: number;
  /** Occlusion culling (the project's `occlusion_culling`, a quality level's). */
  readonly occlusionCulling?: OcclusionCulling;
}

/** The project's settings (the options' own fields; one left out takes the level's default, else the engine's) under the quality level's, under a player's, under the page's flags. */
export interface RenderControlOptions extends RenderSettingsLike {
  /** The page's flags (`?ao=`, `?renderScale=`, `?dynamicResolution=`, `?sharpPixels=`): over everything else (a diagnostic comparison). */
  readonly pinned?: RenderSettingsLike;
  /** Always draw at full resolution (the editor's Scene view: it is for editing; render scale and dynamic resolution are Play's and the export's). */
  readonly fixedScale?: boolean;
  /** How the scaled picture is upscaled (FSR 1; bilinear is a diagnostic comparison, `?upscale=bilinear`). */
  readonly upscale?: UpscaleFilter;
  /** A forced overload for dynamic resolution's first `slowFramesMs` (a diagnostic, `?slowFrames=`). */
  readonly slowFramesMs?: number;
  /**
   * How the frames are paced, asked after each drawn one: the budget dynamic resolution keeps to (`frameTargetMs`) and
   * the late frames the page was ready for (absent: 60 fps). It is told what the GPU needs for a frame, for the rate.
   */
  readonly pacing?: (gpu: GpuNeeds) => FramePacingStats | null | undefined;
  /**
   * The scale another adapter's frames are drawn at now, whose picture is drawn beside this one (a split screen): dynamic
   * resolution draws this one at the same scale and measures nothing of its own.
   */
  readonly follow?: () => number;
}

export interface RenderControlDiagnostics {
  readonly ambientOcclusion: 'off' | 'ssao' | 'gtao';
  /** The project's or player's scale (the most dynamic resolution draws at). */
  readonly renderScale: number;
  readonly dynamicResolution: boolean;
  /** Frames are drawn with sharp pixels. */
  readonly sharpPixels: boolean;
  /** Occlusion culling as set (the path it takes is the occlusion diagnostics'). */
  readonly occlusionCulling: OcclusionCulling;
  /** The scale frames are drawn at now. */
  readonly scale: number;
  readonly upscale: UpscaleFilter;
  readonly dynamic: DynamicResolutionState | null;
}

export interface RenderControl {
  /** New settings of the project's or a player's layer (the default; unset parts keep their value). */
  set(next: RenderSettingsLike, layer?: 'project' | 'player'): void;
  /**
   * A measurement's hold over the player's layer (null: let go, the layers
   * below as they were): the GPU measurement holds the scale and turns
   * dynamic resolution off, which would draw smaller under its load.
   */
  hold(settings: RenderSettingsLike | null): void;
  /**
   * The quality level's settings (in place of the last level's; what a level
   * leaves out is the project's), and `defaults`: settings that apply only
   * where the project sets none (the engine's levels' scale and dynamic
   * resolution: a project's own `render_scale` stays its own).
   */
  setLevel(level: RenderSettingsLike, defaults?: RenderSettingsLike): void;
  /** Whether frames must go through the environment renderer for the scale (a scene without a look draws directly otherwise). */
  needsEnvironment(): boolean;
  /** Apply the settings to an environment renderer (a new one, or after a change). */
  apply(env: EnvironmentRenderer): void;
  /** A frame was drawn (`cpuMs`: the adapter's own work for it): dynamic resolution picks the next frame's scale. */
  frameDrawn(env: EnvironmentRenderer | null, now: number, cpuMs: number, gpu: GpuTiming): void;
  /** Occlusion culling as the layers set it now. */
  occlusionCulling(): OcclusionCulling;
  /** Whether frames are drawn with sharp pixels: they are set, and no page flag draws at a scale of its own. */
  sharpPixels(): boolean;
  diagnostics(): RenderControlDiagnostics;
}


/**
 * Page flags over the project's render settings (a diagnostic comparison, as
 * `?probes=off`; the perf harness's `--switches`): `?ao=off|ssao|gtao`,
 * `?renderScale=0.5…1`, `?dynamicResolution=on|off`, `?sharpPixels=on|off`.
 */
export const RENDER_URL_PARAMS = { ao: 'ao', renderScale: 'renderScale', dynamicResolution: 'dynamicResolution', sharpPixels: 'sharpPixels' } as const;

/** The render settings a page's query string pins (only the flags it has). */
export function renderSettingsFromUrl(search: string): RenderSettingsLike {
  const q = new URLSearchParams(search);
  const ao = q.get(RENDER_URL_PARAMS.ao);
  const scale = renderScaleOf(Number(q.get(RENDER_URL_PARAMS.renderScale) ?? Number.NaN));
  const dynamic = q.get(RENDER_URL_PARAMS.dynamicResolution);
  const sharp = q.get(RENDER_URL_PARAMS.sharpPixels);
  return {
    ...(ao === 'off' || ao === 'ssao' || ao === 'gtao' ? { ambientOcclusion: ao } : {}),
    ...(scale !== undefined && q.has(RENDER_URL_PARAMS.renderScale) ? { renderScale: scale } : {}),
    ...(dynamic === 'on' || dynamic === 'off' ? { dynamicResolution: dynamic === 'on' } : {}),
    ...(sharp === 'on' || sharp === 'off' ? { sharpPixels: sharp === 'on' } : {}),
  };
}

/** Only the parts a layer sets (an explicit undefined is not a setting). */
const defined = (s: RenderSettingsLike): RenderSettingsLike => ({
  ...(s.ambientOcclusion !== undefined ? { ambientOcclusion: s.ambientOcclusion } : {}),
  ...(s.renderScale !== undefined ? { renderScale: s.renderScale } : {}),
  ...(s.dynamicResolution !== undefined ? { dynamicResolution: s.dynamicResolution } : {}),
  ...(s.sharpPixels !== undefined ? { sharpPixels: s.sharpPixels } : {}),
  ...(s.leastScaleShare !== undefined ? { leastScaleShare: s.leastScaleShare } : {}),
  ...(s.occlusionCulling !== undefined ? { occlusionCulling: s.occlusionCulling } : {}),
});

/** What sharp pixels put over the scale and the dynamic resolution of the project, the level and the player. */
const SHARP: RenderSettingsLike = { renderScale: RENDER_SCALE_MAX, dynamicResolution: false };

export function createRenderControl(opts: RenderControlOptions = {}): RenderControl {
  let project: RenderSettingsLike = defined(opts);
  let level: RenderSettingsLike = {};
  let under: RenderSettingsLike = {};
  let player: RenderSettingsLike = {};
  let held: RenderSettingsLike = {};
  const pinned: RenderSettingsLike = defined(opts.pinned ?? {});
  const fixed: RenderSettingsLike = opts.fixedScale === true ? { renderScale: RENDER_SCALE_MAX, dynamicResolution: false } : {};
  const set = (): RenderSettingsLike => {
    const own = { ...project, ...level, ...player };
    return { ...own, ...((pinned.sharpPixels ?? own.sharpPixels) === true ? SHARP : {}), ...held, ...pinned, ...fixed };
  };
  const resolved = (): RenderSettingsLike => ({ ...under, ...set() });
  const first = resolved();
  let ao: 'off' | 'ssao' | 'gtao' = first.ambientOcclusion ?? AMBIENT_OCCLUSION_DEFAULT;
  let renderScale = renderScaleOf(first.renderScale) ?? RENDER_SCALE_MAX;
  /** The least share of the scale, while dynamic resolution is a level's default and not somebody's own setting. */
  let share = 0;
  /** Whether the look drawn has post effects, asked only for a level that keeps most of its scale. */
  let post = false;
  let dynamic = first.dynamicResolution === true;
  // A picture upscaled from a page flag's own scale has no sharp pixel to keep: it is drawn as any other.
  const sharpOf = (s: RenderSettingsLike): boolean => s.sharpPixels === true && s.dynamicResolution !== true && (renderScaleOf(s.renderScale) ?? RENDER_SCALE_MAX) === RENDER_SCALE_MAX;
  let sharp = sharpOf(first);
  const upscale: UpscaleFilter = opts.upscale ?? 'fsr1';
  // Without dynamic resolution the range is the one scale: it steps nowhere, and still says what the GPU needs.
  const leastScale = (): number => (dynamic ? Math.max(RENDER_SCALE_MIN, renderScale * share) : renderScale);
  let least = leastScale();
  const drs = new DynamicResolution(least, renderScale);
  if ((opts.slowFramesMs ?? 0) > 0) drs.stress(opts.slowFramesMs!);
  let applied: EnvironmentRenderer | null = null;
  let dirty = true;
  let lastFrameAt: number | null = null;
  let waitsSeen = 0;
  const needs: { -readonly [K in keyof GpuNeeds]: GpuNeeds[K] } = { nowMs: null, leastMs: null };
  /** The scale followed, as it was applied last. */
  let followed: number | null = null;
  const scaleNow = (): number => (dynamic ? (followed ?? drs.current()) : renderScale);
  /** Take the layers' settings now (a change of scale or of dynamic resolution starts dynamic resolution over). */
  const update = (): void => {
    const next = resolved();
    const kind = next.ambientOcclusion ?? AMBIENT_OCCLUSION_DEFAULT;
    const s = renderScaleOf(next.renderScale) ?? RENDER_SCALE_MAX;
    share = set().dynamicResolution === undefined ? (under.leastScaleShare ?? 0) : 0;
    const d = next.dynamicResolution === true && (share === 0 || post);
    const was = { renderScale, dynamic, least, sharp };
    renderScale = s;
    dynamic = d;
    least = leastScale();
    sharp = sharpOf(next);
    if (kind === ao && s === was.renderScale && d === was.dynamic && least === was.least && sharp === was.sharp) return;
    ao = kind;
    if (least !== was.least || s !== was.renderScale) drs.setRange(least, renderScale);
    if (s !== was.renderScale || d !== was.dynamic) drs.reset();
    dirty = true;
  };
  return {
    set(next, layer = 'player') {
      if (layer === 'project') project = { ...project, ...defined(next) };
      else player = { ...player, ...defined(next) };
      update();
    },
    hold(settings) {
      held = settings === null ? {} : defined(settings);
      update();
    },
    setLevel(next, defaults) {
      level = defined(next);
      under = defined(defaults ?? {});
      update();
    },
    needsEnvironment: () => renderScale < 1 || dynamic,
    apply(env) {
      if (share > 0 && env.looksPost() !== post) {
        post = !post;
        update();
      }
      if (opts.follow !== undefined && opts.follow() !== followed) {
        followed = opts.follow();
        dirty = true;
      }
      if (env === applied && !dirty) return;
      applied = env;
      dirty = false;
      // The editor's Scene view draws on demand: no temporal upscale there (it needs frame after frame).
      env.setRender({ ao, scale: scaleNow(), most: renderScale, dynamic, upscale, temporal: opts.fixedScale !== true, sharp });
    },
    occlusionCulling: () => resolved().occlusionCulling ?? OCCLUSION_CULLING_DEFAULT,
    sharpPixels: () => sharp,
    frameDrawn(env, now, cpuMs, gpu) {
      if (opts.follow !== undefined) return;
      const interval = lastFrameAt === null ? null : now - lastFrameAt;
      lastFrameAt = now;
      // Taken with dynamic resolution off too: turned on later it starts from its own frame, not from all that was sent since the start.
      const besideMs = gpuPassTimes.take();
      needs.nowMs = drs.gpuMs();
      needs.leastMs = drs.leastGpuMs();
      const pacing = opts.pacing?.(needs) ?? null;
      const waited = (pacing?.waitedFrames ?? 0) - waitsSeen;
      waitsSeen += waited;
      // Nothing follows the scale yet: it is not to step.
      if (dynamic && env === null) return;
      const before = drs.current();
      const s = drs.frame({ now, gpuMs: gpu.recent(), besideMs, measuresGpu: gpu.measuring(), intervalMs: interval, cpuMs, budgetMs: frameTargetMs(pacing), waited });
      if (s !== before) env?.setRender({ scale: s });
    },
    diagnostics: () => ({ ambientOcclusion: ao, renderScale, dynamicResolution: dynamic, sharpPixels: sharp, occlusionCulling: resolved().occlusionCulling ?? OCCLUSION_CULLING_DEFAULT, scale: scaleNow(), upscale, dynamic: dynamic ? drs.state() : null }),
  };
}
