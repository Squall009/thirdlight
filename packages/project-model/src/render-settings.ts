/**
 * The render settings a game sets and a player may change: the kind of
 * ambient occlusion, the render scale (the share of the screen's resolution
 * the 3D view is drawn at, upscaled with FSR 1), dynamic resolution (the
 * scale lowered while the GPU runs over its frame budget, raised again when
 * it has room), sharp pixels (every pixel drawn, none smoothed over time or
 * by a scaled display) and occlusion culling (a game sets it; a quality level
 * may turn it off).
 *
 * Where a game sets them: the project settings `ambient_occlusion`,
 * `render_scale`, `dynamic_resolution`, `sharp_pixels` and `occlusion_culling`;
 * a player's settings field bound to `ambientOcclusion` (an enum of
 * off/ssao/gtao), `renderScale` (a number within 0.5–1), `dynamicResolution`
 * or `sharpPixels` (a bool), which scripts change through
 * `ctx.saves.setSetting` like any settings field.
 *
 * Sharp pixels lie over the render scale and dynamic resolution, whoever set
 * those (the project, a quality level, a player): a game that turns them on
 * is drawn sharp at every level, and a level trades shadows, light and
 * effects.
 *
 * Pure: no I/O.
 */

/**
 * The kinds of ambient occlusion. `ssao`: fast screen-space occlusion at half
 * resolution (what new projects are made with); `gtao`: ground-truth AO,
 * darker and more exact in creases, about twice the cost (what a project that
 * does not set the kind draws, as every project did before the setting
 * existed); `off`: none. Either darkens only the indirect light (ambient, sky
 * and probe light), never the
 * direct light of the sun and per-pixel lamps, and only where a scene's look
 * turns ambient occlusion on.
 */
export const AMBIENT_OCCLUSION_KINDS = ['off', 'ssao', 'gtao'] as const;
export type AmbientOcclusionKind = (typeof AMBIENT_OCCLUSION_KINDS)[number];
/** The `ambient_occlusion` setting's values, in `AMBIENT_OCCLUSION_KINDS` order. */
export const AMBIENT_OCCLUSION_SETTING_VALUES = [0, 1, 2] as const;
/**
 * The kind a project that does not set `ambient_occlusion` draws: GTAO, the
 * only kind before the setting existed, so an existing game keeps its look.
 */
export const AMBIENT_OCCLUSION_DEFAULT: AmbientOcclusionKind = 'gtao';
/** The kind new projects are made with (written into their settings): SSAO, about half GTAO's cost. */
export const AMBIENT_OCCLUSION_NEW_PROJECT: AmbientOcclusionKind = 'ssao';

/** An AO kind as its `ambient_occlusion` setting value. */
export function ambientOcclusionSettingValue(kind: AmbientOcclusionKind): number {
  return AMBIENT_OCCLUSION_SETTING_VALUES[AMBIENT_OCCLUSION_KINDS.indexOf(kind)]!;
}

/**
 * The anti-aliasing kinds a look draws with: none (MSAA only), FXAA, SMAA,
 * or temporal upscaling (`taau`: anti-aliased and upscaled from the render
 * scale over frames; where a view cannot run it, SMAA).
 */
export const ANTIALIAS_KINDS = ['none', 'fxaa', 'smaa', 'taau'] as const;
export type AntialiasKind = (typeof ANTIALIAS_KINDS)[number];

/**
 * Occlusion culling: what solid things in front hide is not drawn. `on`
 * culls with a depth pyramid on WebGPU (WebGL 2 has no culling path and
 * draws everything); `auto` (and a project that does not set it) culls where
 * a voxel world's far field draws: there the pyramid saves the GPU far more
 * than its two-pass frame costs the page; elsewhere it culls nothing; `off`
 * draws everything in view.
 * Culling draws the same picture as without it, so `on` changes cost, never
 * the look.
 */
export const OCCLUSION_CULLING_MODES = ['off', 'auto', 'on'] as const;
export type OcclusionCulling = (typeof OCCLUSION_CULLING_MODES)[number];
/** The `occlusion_culling` setting's values, in `OCCLUSION_CULLING_MODES` order. */
export const OCCLUSION_CULLING_SETTING_VALUES = [0, 1, 2] as const;
export const OCCLUSION_CULLING_DEFAULT: OcclusionCulling = 'auto';

/** An occlusion culling mode from a setting value (0/1/2) or a name ('off'/'auto'/'on'); undefined when it is neither. */
export function occlusionCullingOf(v: unknown): OcclusionCulling | undefined {
  if (typeof v === 'number') {
    const i = (OCCLUSION_CULLING_SETTING_VALUES as readonly number[]).indexOf(v);
    return i < 0 ? undefined : OCCLUSION_CULLING_MODES[i];
  }
  return (OCCLUSION_CULLING_MODES as readonly unknown[]).includes(v) ? (v as OcclusionCulling) : undefined;
}

/** An occlusion culling mode as its `occlusion_culling` setting value. */
export function occlusionCullingSettingValue(mode: OcclusionCulling): number {
  return OCCLUSION_CULLING_SETTING_VALUES[OCCLUSION_CULLING_MODES.indexOf(mode)]!;
}

/**
 * The render scale's range. Below half the resolution FSR 1 can no longer
 * rebuild edges (AMD's lowest preset, "performance", is 0.5); 1 is the
 * screen's own resolution (the render pixel ratio's cap still applies).
 */
export const RENDER_SCALE_MIN = 0.5;
export const RENDER_SCALE_MAX = 1;
export const RENDER_SCALE_DEFAULT = 1;

export interface RenderSettings {
  readonly ambientOcclusion: AmbientOcclusionKind;
  /** 0.5–1: the scale the 3D view is drawn at (with dynamic resolution, the most it is drawn at). */
  readonly renderScale: number;
  readonly dynamicResolution: boolean;
  readonly sharpPixels: boolean;
  readonly occlusionCulling: OcclusionCulling;
}

export const RENDER_SETTINGS_DEFAULT: Readonly<RenderSettings> = Object.freeze({ ambientOcclusion: AMBIENT_OCCLUSION_DEFAULT, renderScale: RENDER_SCALE_DEFAULT, dynamicResolution: false, sharpPixels: false, occlusionCulling: OCCLUSION_CULLING_DEFAULT });

/** An AO kind from a setting value (0/1/2) or a player's choice ('off'/'ssao'/'gtao'); undefined when it is neither. */
export function ambientOcclusionOf(v: unknown): AmbientOcclusionKind | undefined {
  if (typeof v === 'number') {
    const i = (AMBIENT_OCCLUSION_SETTING_VALUES as readonly number[]).indexOf(v);
    return i < 0 ? undefined : AMBIENT_OCCLUSION_KINDS[i];
  }
  return (AMBIENT_OCCLUSION_KINDS as readonly unknown[]).includes(v) ? (v as AmbientOcclusionKind) : undefined;
}

/** A render scale clamped to its range; undefined when `v` is not a finite number. */
export function renderScaleOf(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(RENDER_SCALE_MAX, Math.max(RENDER_SCALE_MIN, v)) : undefined;
}

/**
 * The render settings as a page applies them under the quality level: the
 * render scale and dynamic resolution only where the project names them, so
 * the engine's levels' own (medium's scale, its dynamic resolution) apply
 * where it does not.
 */
export function ownRenderSettingsOf(settings: unknown): Pick<RenderSettings, 'ambientOcclusion' | 'sharpPixels' | 'occlusionCulling'> & Partial<Pick<RenderSettings, 'renderScale' | 'dynamicResolution'>> {
  const s = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>) : {};
  const all = renderSettingsOf(s);
  return { ambientOcclusion: all.ambientOcclusion, sharpPixels: all.sharpPixels, occlusionCulling: all.occlusionCulling, ...(s['render_scale'] !== undefined ? { renderScale: all.renderScale } : {}), ...(s['dynamic_resolution'] !== undefined ? { dynamicResolution: all.dynamicResolution } : {}) };
}

/** The project's render settings (the defaults for what it leaves out or sets out of range). */
export function renderSettingsOf(settings: unknown): RenderSettings {
  const s = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>) : {};
  return {
    ambientOcclusion: ambientOcclusionOf(s['ambient_occlusion']) ?? AMBIENT_OCCLUSION_DEFAULT,
    renderScale: renderScaleOf(s['render_scale']) ?? RENDER_SCALE_DEFAULT,
    dynamicResolution: s['dynamic_resolution'] === 1,
    sharpPixels: s['sharp_pixels'] === 1,
    occlusionCulling: occlusionCullingOf(s['occlusion_culling']) ?? OCCLUSION_CULLING_DEFAULT,
  };
}
