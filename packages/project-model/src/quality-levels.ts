/**
 * Quality levels: named sets of graphics settings a player picks from (Unity's
 * Quality levels, Unreal's scalability groups). The project's environment
 * lists them (`environment.qualityLevels`, lowest first) and names the one a
 * game starts at (`environment.quality`); a project that lists none has the
 * engine's three (`DEFAULT_QUALITY_LEVELS`).
 *
 * A level changes how the scenes are drawn, never what they are:
 *
 * - `post`: the scene look's post-processing, per effect (bloom, ambient
 *   occlusion, depth of field, vignette) and the anti-aliasing kind. A level's effect
 *   fields lay over the scene's where the scene has the effect on (a smaller
 *   AO radius, a weaker bloom), and `enabled: false` turns it off; a level
 *   never turns on an effect, or anti-aliasing, that the scene's look leaves
 *   off (each scene's look stays the author's).
 * - renderer settings: the render scale, the most drawing-buffer pixels per
 *   CSS pixel, MSAA, the largest shadow map, the kind of ambient
 *   occlusion, the LOD bias, dynamic resolution and occlusion culling. Each one a level leaves out is the
 *   project's setting.
 * - `lighting`: the level's lighting tier (`low`, `medium`, `high`;
 *   `LIGHTING_TIER_SETTINGS` holds what each tier sets, the one place its
 *   values live). A level that names none is `DEFAULT_LIGHTING_TIER`. The
 *   tier sets the five lighting settings below; a level's own value of one
 *   lays over its tier's.
 * - `surfaceCacheMiB`: the memory the surface cache (the static surfaces'
 *   light) may hold around the view, in MiB: a budget, never a count of
 *   surfaces or lights.
 * - `surfaceLightMs`: the GPU time a frame may spend lighting the surface
 *   cache's stale texels, in ms (changes are lit within it, nearest first;
 *   a settled scene spends none). 0 draws only saved light, as WebGL 2
 *   always does.
 * - `contactShadows`: screen-space contact shadows on the sun's light (its
 *   map's missing fine detail), where the frame is drawn through the post
 *   stack.
 * - `reflections`: screen-space reflections on glossy surfaces (WebGPU,
 *   with the look's post effects), where they miss traced through the
 *   static world and lit from the surface cache: `off`, `medium` or `high`
 *   (more steps, more traced rays).
 * - `shadowAtlas`: the side of the shadow atlas (texels), the memory every
 *   shadowed local light's shadow shares: lights largest on screen get the
 *   larger tiles, and a light the atlas has no room for draws unshadowed (a
 *   quality budget, never a count of lights).
 * - `voxelRings`: how much every voxel world's ring distances are scaled at
 *   the level (load, collision, the detail levels; a scene may scale or set
 *   its own per level, `voxelWorld.quality`). Absent: the tier's
 *   (`VOXEL_RING_SCALES`: the area loaded halves or doubles from medium's).
 *   The voxel stream budget is the tier's (`VOXEL_STREAM_BUDGET_BYTES`).
 * - `voxelLight`: whether the voxel worlds are lit by the light volume or by
 *   direct light alone (`VOXEL_LIGHT_MODES`; absent: the tier's).
 * - `voxelBakedLight`: how much of the voxel worlds' baked light is drawn
 *   where there is a bake (`VOXEL_BAKED_LIGHT_MODES`; absent: all of it).
 * - `water`, `fog`: how finely liquids and the drifting fog are drawn, each by
 *   a tier's row of its own (`FluidTierSettings`, `FogTierSettings`; absent:
 *   the lighting tier's).
 * - `groundCover`: the share of the ground cover (grass, flowers, pebbles) a
 *   scene grows that is drawn (absent: all of it).
 * - `frameRateCap`: the most frames a second the page draws at the level
 *   (frame-rate-cap.ts). Under a game's own cap the lower of the two paces
 *   the frames; dynamic resolution budgets from it.
 *
 * Each tier also has a frame budget (`FRAME_BUDGET_BY_TIER`): what every
 * thread's frame may spend per category at the tier's frame rate, and the
 * time slices the frame arbiter hands out there. Engine constants, never part
 * of a project.
 *
 * A player's own choice of one of these (graphics-settings.ts) lays over the
 * level: it is the most specific.
 *
 * Pure: no I/O.
 */
import { FRAME_SLICE_DEFAULTS, MEMORY_BUDGET_IDS, type FrameSlice, type FrameSliceId, type MemoryBudgetId, type SpanCategory } from '@thirdlight/shared';
import { FAR_BUDGET_BYTES, FAR_ERROR_PIXELS_BY_TIER, FAR_FIELD_BY_TIER, FAR_FINE_HOLD_M_BY_TIER, FAR_GPU_BUDGET_BYTES_BY_TIER, PROP_CELLS_LEVEL_BY_TIER, RELIEF_RING_SCALES, RELIEF_STEPS_BY_TIER, SETTLE_SPANS_PER_TICK, UNDO_MEMORY_BUDGET_BYTES, VOXEL_REACH_SCALES, VOXEL_RING_SCALES, VOXEL_STREAM_BUDGET_BYTES, type FarFieldMode } from '@thirdlight/voxel';
import { TEXTURE_BUDGET_DEFAULT_MB, TEXTURE_BUDGET_MAX_MB } from './texture-streaming';
import type { DeviceGpuClass } from './quality-device';
import { voxelPoolSlotEdge, voxelPoolUsableBytes } from './voxel-pool-size';
import type { FrameRateCap } from './frame-rate-cap';
import type { PostConfig } from './materials';
import type { AmbientOcclusionKind, OcclusionCulling } from './render-settings';

/** A level's id: what `environment.quality`, a player's quality setting and the game-control command name. */
export const QUALITY_LEVEL_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;

/** What a player's quality setting holds for no level of their own: the project's starting level, else the one their device fits. */
export const QUALITY_AUTOMATIC = 'auto';

/**
 * MSAA sample counts a level may ask for. WebGPU multisamples only at 1 or 4
 * samples (its render targets take no other count), so 4 is the one count
 * both renderers draw; 0 draws without MSAA.
 */
export const MSAA_SAMPLE_COUNTS = [0, 4] as const;
export type MsaaSamples = (typeof MSAA_SAMPLE_COUNTS)[number];

/** Shadow map sizes, texels per side: a directional light's own size and a level's largest shadow map name one. */
export const SHADOW_MAP_SIZES: readonly number[] = Object.freeze([512, 1024, 2048, 4096]);

/**
 * Shadow atlas sides, texels: the one depth texture every shadowed local
 * light draws its shadow into, a tile each (the shadow map sizes and 8,192,
 * a discrete GPU's).
 */
export const SHADOW_ATLAS_SIZES: readonly number[] = Object.freeze([...SHADOW_MAP_SIZES, 8192]);

/**
 * The range of a level's pixel-ratio cap. Below 1 the render scale is the
 * knob (it upscales with FSR 1); above 2 a HiDPI display draws four times the
 * pixels of a 1080p one for a difference few players see.
 */
export const PIXEL_RATIO_CAP_MIN = 1;
export const PIXEL_RATIO_CAP_MAX = 2;

/** The range of a level's surface-cache budget (MiB): below 16 the terrain rings alone fill it; above 2 GiB no integrated GPU has it to spare. */
export const SURFACE_CACHE_MIB_MIN = 16;
export const SURFACE_CACHE_MIB_MAX = 2048;
/** The range of a level's GPU time a frame for live surface light (ms): above 8 a 60 Hz frame has little left to draw with. */
export const SURFACE_LIGHT_MS_MIN = 0;
export const SURFACE_LIGHT_MS_MAX = 8;

/** The range of a ring scale (a level's `voxelRings`, a scene's per level): a quarter to four times the distances a scene sets. */
export const VOXEL_RING_SCALE_MIN = 0.25;
export const VOXEL_RING_SCALE_MAX = 4;

/**
 * Texel densities a level may keep for the voxel surfaces (px/m on a
 * construction tile): powers of two, as the mip levels are.
 */
export const VOXEL_TEXEL_DENSITIES: readonly number[] = Object.freeze([64, 128, 256, 512, 1024, 2048, 4096]);

/**
 * A level's voxel texel density by its tier: an integrated GPU's low tier keeps half of the authored 1024 px/m, as
 * medium does (the arrays fit inside low's memory budget, `LOW_MEMORY_BUDGET_MIB`); high keeps all of it.
 */
export const VOXEL_TEXEL_DENSITY_BY_TIER: Readonly<Record<'low' | 'medium' | 'high', number>> = Object.freeze({ low: 512, medium: 512, high: 1024 });

/**
 * How far a ring scale moves the near field's reach (the load ring's radii, level 1): as the tiers do
 * (`VOXEL_REACH_SCALES`), never under medium's down to low's scale; a scale below low's brings the reach in with it.
 */
export function voxelReachScale(ringScale: number): number {
  return ringScale < VOXEL_RING_SCALES.low ? ringScale / VOXEL_RING_SCALES.low : Math.max(1, ringScale);
}

/** A level's reflections: none, or screen-space rays with traced fallback at a quality. */
export const REFLECTION_QUALITIES = ['off', 'medium', 'high'] as const;
export type ReflectionQuality = (typeof REFLECTION_QUALITIES)[number];

/**
 * What lights a level's voxel worlds beside the direct light (a level's `voxelLight`): `volume` the voxel light volume
 * (sky occlusion, bounce, glow lighting what is beside it), `off` direct light and shadows only, with the flat ambient
 * taken at the tier's `indoorShare` under a roof. A level without it has its tier's (`voxelLightVolume.enabled`).
 */
export const VOXEL_LIGHT_MODES = ['volume', 'off'] as const;
export type VoxelLightMode = (typeof VOXEL_LIGHT_MODES)[number];

/**
 * How much of a world's baked light a level draws (its `voxelBakedLight`; where a bake for the look shown exists):
 * `near` the near field's too (the light volume holds it and traces only what changed since), `far` the far field's
 * alone, `off` none.
 */
export const VOXEL_BAKED_LIGHT_MODES = ['near', 'far', 'off'] as const;
export type VoxelBakedLightMode = (typeof VOXEL_BAKED_LIGHT_MODES)[number];
export const DEFAULT_VOXEL_BAKED_LIGHT: VoxelBakedLightMode = 'near';

/**
 * Lighting tiers, lowest first: how much of the lighting runs live.
 *
 * - low: the saved light (cache pages and probes from the bake) and the
 *   sun's shadow map; nothing is lit live. What WebGL 2 always draws.
 * - medium: the cache and probes re-lit live within a GPU budget,
 *   screen-space reflections with a traced fallback, contact shadows (an
 *   integrated GPU).
 * - high: medium with twice the rays a cache texel casts, finer texels
 *   twice as far out, a larger budget and memory, traced glossy
 *   reflections at more of the pixels (a discrete GPU).
 */
export const LIGHTING_TIERS = ['low', 'medium', 'high'] as const;
export type LightingTier = (typeof LIGHTING_TIERS)[number];

/**
 * What the voxel light volume's update does at a tier (three-adapter voxel-light-volume.ts; the light kept in the open
 * cells beside voxel surfaces round the camera). Set from measurement on the low tier's target (an Iris Xe at 720p,
 * drawn at 30 Hz); medium and high scaled from low, not measured on their own hardware. Engine settings, not a project's:
 * a level does not set them.
 */
export interface VoxelLightVolumeSettings {
  /**
   * The volume is the lighting store of the voxel worlds a game page draws at this tier (WebGPU only; WebGL 2 draws
   * them without it); without it they are lit by direct light and shadows, the flat ambient at `indoorShare` under a
   * roof. A level's `voxelLight` lays its own choice over it; a page's `?voxelLight=off|volume` overrides both for a
   * comparison.
   */
  readonly enabled: boolean;
  /**
   * Updates a moving sun's or sky's light is followed over: while the light keeps moving (a day) every kept brick is
   * refreshed in turn and each estimate blended in by at least 1 / this (an exponential mean: the light lags the sun by
   * about this many of a brick's refreshes, its noise held to a mean of this many updates' rays).
   */
  readonly followWindow: number;
  /**
   * Updates a brick past a changed lamp's reach (which saw only its bounce) takes from nothing to count as settled
   * again; the bricks in its reach take `settleUpdates`.
   */
  readonly outerSettle: number;
  /** Lamps a brick's lamp list holds at most (each slot of the pool keeps one list: memory against the volume's row). */
  readonly listEntries: number;
  /** Rays each cell face casts an update. */
  readonly rays: number;
  /** Metres a ray goes before what lies beyond counts (the sky, or the coarse levels' light there), and a walk toward the sun. */
  readonly rayReachM: number;
  readonly sunReachM: number;
  /** A ray that meets nothing within its reach takes the coarse levels' light at its end where they hold it (the far houses and hills), not the sky. */
  readonly reachCoarse: boolean;
  /** Updates a brick takes from nothing to settle. */
  readonly settleUpdates: number;
  /** Updates a brick is refined to while nothing changes; then the update stops. */
  readonly historyUpdates: number;
  /** Level 0's window across (2 m bricks; up is half of it): the 0.5 m cells kept round the camera, ±this metres. */
  readonly windowBricks: number;
  /**
   * Where the volume holds no light for a pixel (past its windows, before its bricks are lit, or with no volume drawn)
   * the flat ambient, sky and environment light stand in; under a roof (its column's sky height above it) they are
   * taken at this share (0 … 1; 1: as outdoors), so a room seen from afar, just arrived in, or lit without the volume
   * is not lit as the street is. Not a minimum: once the volume holds light there it alone lights the pixel.
   */
  readonly indoorShare: number;
}

/**
 * What the fluids draw at a tier (three-adapter fluid-shader.ts, fluid-ripples.ts, fluid-underwater.ts): the costly
 * terms, switched or sized per tier. Their reflections are the tier's `reflections` (the fluid is a lit surface the
 * screen-space reflections read where the tier draws them, the sky and environment elsewhere). Engine settings, not
 * a project's: a level picks them by its tier.
 */
export interface FluidTierSettings {
  /**
   * The scene-colour copy made before the blended draws and the refraction that reads it (else the liquid blends over
   * the scene, untinted by what it shows). The copy is three's viewport copy, at the size the frame is drawn: the
   * refraction's resolution is the level's render scale (medium's two thirds of the screen, high's the whole).
   */
  readonly refraction: boolean;
  /** Caustics on the ground seen from under a fluid's surface, where the fluid's block has them on. */
  readonly caustics: boolean;
  /** Light shafts gathered in screen space toward the sun, seen from under a fluid's surface. */
  readonly shafts: boolean;
  /** The ripple field's texels a side (a power of two; each 0.125 m, so 128 is 16 m round the camera). */
  readonly rippleTexels: number;
  /**
   * The most waves a fluid's surface sums in its vertex stage (rows of the wave set; a fluid's own `waves.count` past
   * it draws its first this many, its smallest left out). The simulation's waves (`ctx.water`, swimming) and the
   * underwater waterline sum the fluid's whole count at every tier: a game's answers never depend on the player's level.
   */
  readonly waveRows: number;
}

/**
 * What the fog draws at a tier: the march through the density window round the camera, its resolution and steps,
 * the window's cells, the sun samples that give shafts, and whether the interactive ground fog runs. Engine settings,
 * not a project's: a level picks them by its tier.
 */
export interface FogTierSettings {
  /** The march's resolution, a fraction of the render size a side. */
  readonly marchScale: number;
  /** Steps a pixel takes through the fog. */
  readonly marchSteps: number;
  /** Density samples toward the sun a step (the shafts); 0 none. */
  readonly sunSamples: number;
  /** The density window's cell (metres). */
  readonly windowCellM: number;
  /** The density window's cells [x, y, z]. */
  readonly windowCells: readonly [number, number, number];
  /** Whether the interactive ground fog runs. */
  readonly interactive: boolean;
  /**
   * How many march steps share one read of the local lights (1: each step has its own; up to 4: read where the pixel's
   * offset falls in the fog they hold, for all of them), 0: none are read.
   */
  readonly lampStride: number;
  /**
   * Points along each fog volume's span where the local lights are read (their mean weighed by the fog each holds):
   * a lamp in a volume changes too fast across it for one read a pixel.
   */
  readonly volumeLampPoints: number;
}

/** What a lighting tier sets. */
export interface LightingTierSettings {
  /** The surface cache's memory budget (MiB). */
  readonly surfaceCacheMiB: number;
  /** GPU time a frame for live surface light (ms; 0: saved light only). */
  readonly surfaceLightMs: number;
  readonly contactShadows: boolean;
  readonly reflections: ReflectionQuality;
  /** Rays a cache texel casts toward each light, as a multiple of the engine's counts (a power of two). */
  readonly surfaceRays: number;
  /** How far out each cache level's texels reach, as a multiple of the engine's distances. */
  readonly surfaceReach: number;
  /** The shadow atlas's side (texels, one of `SHADOW_ATLAS_SIZES`): 16-bit depth alone, so 8, 32 and 128 MiB. */
  readonly shadowAtlas: number;
  /**
   * Samples each column's march toward the sun takes over a voxel world's sun heights (run in compute a tile row a
   * frame, written as each column's shade line; lit pixels past the sun's shadow map read the line of their column,
   * not a march of their own: far mountains and houses shading valleys and streets; WebGPU), 0: off.
   */
  readonly voxelSunSteps: number;
  /**
   * How far the sun turns (degrees) before the key light's cached static shadow map is drawn again: a moving sun
   * redraws it at every such step, so its far shadows move in steps this large, and each redraw takes a slice of four
   * frames: at 60 Hz and a 20-minute day a step of 0.05° had one in 36 % of frames. 0.25° at low and medium (about a
   * texel's shift of a 10 m caster's edge; a slice in 8 % of frames), 0.1° at high (under half a texel; in 19 %).
   */
  readonly staticShadowTurnDeg: number;
  /** The voxel light volume's update. */
  readonly voxelLightVolume: Readonly<VoxelLightVolumeSettings>;
  /** What the fluids draw. */
  readonly fluid: Readonly<FluidTierSettings>;
  /** What the fog draws. */
  readonly fog: Readonly<FogTierSettings>;
}

/**
 * The flat term's share under a roof where the volume holds no light: the town's room camera read about a fifth as
 * bright settled as at its first half-second, lit then by the flat term. The same at every tier: it is a look, not a
 * cost.
 */
const INDOOR_SHARE = 0.2;

/**
 * The light volume by tier: on at medium and high (WebGPU); off at low, which draws direct light and shadows only with
 * the flat ambient at `indoorShare` under a roof (the update and its read took about 5 and 2 ms of the Iris Xe's 30 Hz
 * frame, and its settle and noise showed; the owner chose direct light there). Low's other settings stay, measured on
 * its target, for a level that turns the volume on (`voxelLight: 'volume'`); medium and high from them (unverified
 * on target hardware): high refines twice as far and lists 24 lamps (both cost memory or idle time only); more rays or
 * a longer reach cost every edit's settle and were not measured where they would run, so they stay low's (the Play test
 * runs at high on the integrated GPU). The surfaces' read has no tier setting: every face toward the normal, the eight
 * cells blended at every distance (one cell past a distance drew specks on roofs and by walls).
 */
const VOXEL_LIGHT_VOLUME_BY_TIER: Readonly<Record<LightingTier, Readonly<VoxelLightVolumeSettings>>> = Object.freeze({
  low: Object.freeze({ enabled: false, followWindow: 8, outerSettle: 2, listEntries: 16, rays: 4, rayReachM: 24, sunReachM: 48, reachCoarse: false, settleUpdates: 8, historyUpdates: 64, windowBricks: 48, indoorShare: INDOOR_SHARE }),
  medium: Object.freeze({ enabled: true, followWindow: 8, outerSettle: 2, listEntries: 16, rays: 4, rayReachM: 24, sunReachM: 48, reachCoarse: false, settleUpdates: 8, historyUpdates: 64, windowBricks: 48, indoorShare: INDOOR_SHARE }),
  high: Object.freeze({ enabled: true, followWindow: 8, outerSettle: 2, listEntries: 24, rays: 4, rayReachM: 24, sunReachM: 48, reachCoarse: false, settleUpdates: 8, historyUpdates: 128, windowBricks: 48, indoorShare: INDOOR_SHARE }),
});

/**
 * The fluids by tier. Low (the Iris Xe at 720p, 30 Hz) is the cheap set: no scene-colour copy (no refraction), no
 * shafts, the smallest ripple field (16 m round the camera) and four waves (the engine's default count, so a default
 * fluid draws the same at every tier); it keeps caustics, which only run while the camera is under a surface. Medium
 * and high (unverified on target hardware): the copy and its refraction, shafts, the ripple field over 32 m and 64 m,
 * every row of the wave set.
 */
const FLUID_BY_TIER: Readonly<Record<LightingTier, Readonly<FluidTierSettings>>> = Object.freeze({
  low: Object.freeze({ refraction: false, caustics: true, shafts: false, rippleTexels: 128, waveRows: 4 }),
  medium: Object.freeze({ refraction: true, caustics: true, shafts: true, rippleTexels: 256, waveRows: 8 }),
  high: Object.freeze({ refraction: true, caustics: true, shafts: true, rippleTexels: 512, waveRows: 8 }),
});

/**
 * The fog by tier. Low (the Iris Xe at 720p, 30 Hz) marches at half the render size a side with 32 steps (a
 * half-resolution march of 64 steps over the whole view read about 0.5 ms there), no sun samples, a 1 m window over
 * 64 × 32 × 64 m, and no interactive fog (its presence field's pass alone read about 0.36 ms there, a cost the
 * 30 Hz frame is not given; `?fogInteractive=on` shows what it would draw); it reads the local lights once every four
 * steps (16 lamps, half shadowed, every one listed at every step: 3.6 ms over the whole view read at every step there,
 * 1.9 at every second, 1.1 at every fourth). Medium and high (unverified on target hardware): 0.5 m cells, more
 * steps, sun samples for shafts, the lamps once every two steps, high over a window twice as wide, and interactive
 * fog. High marches at half the render size a side as the others do: at the full size it took 133 million steps a
 * frame at 1080p, medium 11, for a picture all but the same (the march's near and far texels keep thin things' edges).
 */
const FOG_BY_TIER: Readonly<Record<LightingTier, Readonly<FogTierSettings>>> = Object.freeze({
  low: Object.freeze({ marchScale: 0.5, marchSteps: 32, sunSamples: 0, windowCellM: 1, windowCells: Object.freeze([64, 32, 64] as const), interactive: false, lampStride: 4, volumeLampPoints: 4 }),
  medium: Object.freeze({ marchScale: 0.5, marchSteps: 48, sunSamples: 2, windowCellM: 0.5, windowCells: Object.freeze([128, 64, 128] as const), interactive: true, lampStride: 2, volumeLampPoints: 8 }),
  high: Object.freeze({ marchScale: 0.5, marchSteps: 64, sunSamples: 4, windowCellM: 0.5, windowCells: Object.freeze([256, 64, 256] as const), interactive: true, lampStride: 2, volumeLampPoints: 8 }),
});

/** Each tier's settings: the one place they are defined (a level may lay its own surface-cache, live-light, contact-shadow and reflection values over them). */
export const LIGHTING_TIER_SETTINGS: Readonly<Record<LightingTier, Readonly<LightingTierSettings>>> = Object.freeze({
  low: Object.freeze({ surfaceCacheMiB: 32, surfaceLightMs: 0, contactShadows: false, reflections: 'off' as const, surfaceRays: 1, surfaceReach: 1, shadowAtlas: 2048, voxelSunSteps: 12, staticShadowTurnDeg: 0.25, voxelLightVolume: VOXEL_LIGHT_VOLUME_BY_TIER.low, fluid: FLUID_BY_TIER.low, fog: FOG_BY_TIER.low }),
  medium: Object.freeze({ surfaceCacheMiB: 64, surfaceLightMs: 1.5, contactShadows: true, reflections: 'medium' as const, surfaceRays: 1, surfaceReach: 1, shadowAtlas: 4096, voxelSunSteps: 16, staticShadowTurnDeg: 0.25, voxelLightVolume: VOXEL_LIGHT_VOLUME_BY_TIER.medium, fluid: FLUID_BY_TIER.medium, fog: FOG_BY_TIER.medium }),
  high: Object.freeze({ surfaceCacheMiB: 128, surfaceLightMs: 3, contactShadows: true, reflections: 'high' as const, surfaceRays: 2, surfaceReach: 2, shadowAtlas: 8192, voxelSunSteps: 24, staticShadowTurnDeg: 0.1, voxelLightVolume: VOXEL_LIGHT_VOLUME_BY_TIER.high, fluid: FLUID_BY_TIER.high, fog: FOG_BY_TIER.high }),
});

/**
 * What is wrong with a light volume's settings (empty: nothing): every count a whole number of at least one, the
 * reaches positive metres, the window an even count of bricks of at least 8, the history at least the settle, the
 * switch a boolean.
 */
export function voxelLightVolumeSettingsProblems(v: VoxelLightVolumeSettings): string[] {
  const out: string[] = [];
  for (const k of ['followWindow', 'outerSettle', 'listEntries', 'rays', 'settleUpdates', 'historyUpdates', 'windowBricks'] as const) if (!Number.isInteger(v[k]) || v[k] < 1) out.push(`${k} is a whole number of at least 1`);
  for (const k of ['rayReachM', 'sunReachM'] as const) if (!(v[k] > 0)) out.push(`${k} is a positive number of metres`);
  if (v.outerSettle > v.settleUpdates) out.push('outerSettle is at most settleUpdates');
  if (v.historyUpdates < v.settleUpdates) out.push('historyUpdates is at least settleUpdates');
  if (v.windowBricks % 2 !== 0 || v.windowBricks < 8) out.push('windowBricks is an even number of at least 8');
  if (typeof v.enabled !== 'boolean') out.push('enabled is true or false');
  if (!(v.indoorShare >= 0 && v.indoorShare <= 1)) out.push('indoorShare is from 0 to 1');
  return out;
}

/** The tier of a level that names none. */
export const DEFAULT_LIGHTING_TIER: LightingTier = 'medium';
/** The settings of a level that names neither a tier nor the setting (the default tier's). */
export const DEFAULT_SURFACE_CACHE_MIB = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].surfaceCacheMiB;
export const DEFAULT_SURFACE_LIGHT_MS = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].surfaceLightMs;
export const DEFAULT_CONTACT_SHADOWS = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].contactShadows;
export const DEFAULT_REFLECTIONS: ReflectionQuality = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].reflections;
export const DEFAULT_SHADOW_ATLAS = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].shadowAtlas;
export const DEFAULT_STATIC_SHADOW_TURN_DEG = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].staticShadowTurnDeg;

/** One lighting setting across the tiers, for help texts ("low 32, medium 64, high 128"). */
export function lightingTierValues(pick: (t: LightingTierSettings) => string | number | boolean): string {
  return LIGHTING_TIERS.map((t) => `${t} ${String(pick(LIGHTING_TIER_SETTINGS[t]))}`).join(', ');
}

/** A tier's place, lowest first. */
export function lightingTierRank(tier: LightingTier): number {
  return LIGHTING_TIERS.indexOf(tier);
}

/** The tier's light volume settings with a level's `voxelLight` laid over its switch (the tier's own object where it changes nothing). */
function levelVolume(t: Readonly<VoxelLightVolumeSettings>, mode: VoxelLightMode | undefined): Readonly<VoxelLightVolumeSettings> {
  if (mode === undefined || (mode === 'volume') === t.enabled) return t;
  return Object.freeze({ ...t, enabled: mode === 'volume' });
}

/** A level's lighting: its tier's settings with the level's own values laid over them. */
export function levelLighting(level: Pick<QualityLevelConfig, 'lighting' | 'surfaceCacheMiB' | 'surfaceLightMs' | 'contactShadows' | 'reflections' | 'shadowAtlas' | 'voxelLight' | 'water' | 'fog'>): LightingTierSettings & { readonly tier: LightingTier } {
  const tier = level.lighting ?? DEFAULT_LIGHTING_TIER;
  const t = LIGHTING_TIER_SETTINGS[tier];
  return {
    tier,
    surfaceCacheMiB: level.surfaceCacheMiB ?? t.surfaceCacheMiB,
    surfaceLightMs: level.surfaceLightMs ?? t.surfaceLightMs,
    contactShadows: level.contactShadows ?? t.contactShadows,
    reflections: level.reflections ?? t.reflections,
    surfaceRays: t.surfaceRays,
    surfaceReach: t.surfaceReach,
    shadowAtlas: level.shadowAtlas ?? t.shadowAtlas,
    voxelSunSteps: t.voxelSunSteps,
    staticShadowTurnDeg: t.staticShadowTurnDeg,
    voxelLightVolume: levelVolume(t.voxelLightVolume, level.voxelLight),
    fluid: LIGHTING_TIER_SETTINGS[level.water ?? tier].fluid,
    fog: LIGHTING_TIER_SETTINGS[level.fog ?? tier].fog,
  };
}

/** The post effects a level may change (the costly passes, and the vignette, which some players want off; tone, exposure and grading are the look's). */
export const QUALITY_POST_EFFECTS = ['bloom', 'ssao', 'dof', 'vignette'] as const;
export type QualityPostEffect = (typeof QUALITY_POST_EFFECTS)[number];

/** A level's post-processing: per effect, the fields it changes (`enabled: false` turns the effect off). */
export interface QualityLevelPost {
  bloom?: Partial<NonNullable<PostConfig['bloom']>>;
  ssao?: Partial<NonNullable<PostConfig['ssao']>>;
  dof?: Partial<NonNullable<PostConfig['dof']>>;
  vignette?: Partial<NonNullable<PostConfig['vignette']>>;
  /** The anti-aliasing kind where the scene's look has anti-aliasing ('none': off). */
  antialias?: NonNullable<PostConfig['antialias']>;
}

export interface QualityLevelConfig {
  id: string;
  /** Shown in the editor and a game's settings screen (absent: the id). */
  name?: string;
  post?: QualityLevelPost;
  /** 0.5–1: the share of the screen's resolution the 3D view is drawn at (FSR 1 upscales). */
  renderScale?: number;
  /** 1–2: the most drawing-buffer pixels per CSS pixel (absent: 1). */
  pixelRatio?: number;
  /** MSAA samples (0 or 4; absent: the renderer's). */
  msaa?: MsaaSamples;
  /** The largest shadow map any light draws (a light's own larger size is lowered to it). */
  shadowMapSize?: number;
  ambientOcclusion?: AmbientOcclusionKind;
  /** 0.25–4: divides every LOD switch point and cull size (over the project's `lod_bias`). */
  lodBias?: number;
  dynamicResolution?: boolean;
  /** Occlusion culling at this level (absent: the project's `occlusion_culling`). */
  occlusionCulling?: OcclusionCulling;
  /** The lighting tier (absent: `DEFAULT_LIGHTING_TIER`): sets the five settings below where the level leaves them out. */
  lighting?: LightingTier;
  /** 16–2048: the surface cache's memory budget in MiB (absent: the tier's). */
  surfaceCacheMiB?: number;
  /** 0–8: the GPU time a frame may spend lighting stale surface-cache texels, ms (absent: the tier's; 0: saved light only). */
  surfaceLightMs?: number;
  /** Screen-space contact shadows on the sun's light (absent: the tier's). */
  contactShadows?: boolean;
  /** Reflections on glossy surfaces (absent: the tier's). */
  reflections?: ReflectionQuality;
  /** The shadow atlas's side in texels, one of `SHADOW_ATLAS_SIZES` (absent: the tier's). */
  shadowAtlas?: number;
  /** 0.25–4: scales every voxel world's ring distances (absent: the tier's, `VOXEL_RING_SCALES`). */
  voxelRings?: number;
  /** Texels a metre the voxel surfaces keep resident at most, one of `VOXEL_TEXEL_DENSITIES` (absent: the tier's, `VOXEL_TEXEL_DENSITY_BY_TIER`). */
  voxelTexelDensity?: number;
  /** How finely near voxel surfaces are carved to their materials' heights: points along 16 pixels of the picture, one of `RELIEF_STEPS` (0: they are drawn flat; absent: the tier's, `RELIEF_STEPS_BY_TIER`). */
  voxelRelief?: number;
  /** What lights voxel worlds beside the direct light, one of `VOXEL_LIGHT_MODES` (absent: the tier's, `voxelLightVolume.enabled`). */
  voxelLight?: VoxelLightMode;
  /** How much of the voxel worlds' baked light is drawn, one of `VOXEL_BAKED_LIGHT_MODES` (absent: `DEFAULT_VOXEL_BAKED_LIGHT`). */
  voxelBakedLight?: VoxelBakedLightMode;
  /** How voxel worlds are drawn past their near rings, one of `FAR_FIELD_MODES` (absent: the tier's, `FAR_FIELD_BY_TIER`). */
  voxelFarField?: FarFieldMode;
  /** The on-screen error (pixels) a far node's cell may make before finer nodes are drawn, `FAR_ERROR_PIXELS_RANGE` (absent: the tier's, `FAR_ERROR_PIXELS_BY_TIER`). */
  voxelFarError?: number;
  /** The tier whose row the liquids are drawn by: refraction, light shafts, ripples and waves (absent: the lighting tier's). */
  water?: LightingTier;
  /** The tier whose row the drifting fog is marched by: its steps, its cells, its shafts, whether what moves stirs it (absent: the lighting tier's). */
  fog?: LightingTier;
  /** 0–1: the share of a scene's ground cover drawn (absent: 1; 0: none). */
  groundCover?: number;
  /** The most frames a second drawn at the level, one of `FRAME_RATE_CAPS` (absent: none; the game's cap, where it sets one, still holds). */
  frameRateCap?: FrameRateCap;
}

/**
 * A level as it is drawn: one of the project's with a player's own choices laid over its fields (`drawnQualityLevel`,
 * graphics-settings.ts), and what of those choices a level has no field for. Made while a game runs, never stored.
 */
export interface DrawnQualityLevel extends QualityLevelConfig {
  readonly player?: {
    /** They named the anti-aliasing (`post.antialias`): it is drawn also where a scene's look names none. */
    readonly antialias?: true;
    /**
     * How much further than at the level they see the voxel worlds in detail (1: as at it). A factor beside the level's
     * own scale, since a scene may set distances of its own for the level, which it moves as well.
     */
    readonly distance?: number;
  };
}

/** What a level sets for the voxel worlds (`levelVoxels`). */
export interface LevelVoxels {
  readonly ringScale: number;
  readonly reachScale: number;
  readonly reliefScale: number;
  /** The scale of the collision distances: the level's, whatever a player chose to see (a game's ground does not depend on it). */
  readonly collisionScale: number;
  /** A player's own distance against the level's (1: they chose none), for the distances a scene sets of its own. */
  readonly playerScale: number;
  readonly budgetBytes: number;
  readonly texelDensity: number;
  readonly relief: number;
  readonly farField: FarFieldMode;
  readonly farError: number;
  readonly farGpuBudget: number;
  readonly farFineHoldM: number;
  readonly propCellsLevel: number;
}

/**
 * What a level sets for the voxel worlds: the scale of their ring distances, their stream memory budget (bytes), the
 * most texels a metre their surfaces keep resident, how finely their near surfaces are carved, how their far field
 * draws and the lowest level drawing prop cells, each by its tier unless the level sets it.
 */
export function levelVoxels(level: Pick<DrawnQualityLevel, 'lighting' | 'voxelRings' | 'voxelTexelDensity' | 'voxelRelief' | 'voxelFarField' | 'voxelFarError' | 'player'>): LevelVoxels {
  const tier = level.lighting ?? DEFAULT_LIGHTING_TIER;
  const own = level.voxelRings;
  const by = level.player?.distance ?? 1;
  const rings = own ?? VOXEL_RING_SCALES[tier];
  return {
    ringScale: rings * by,
    // The load ring and level 1 (the near field's reach): a level's own scale moves them too.
    reachScale: own !== undefined ? own * by : by === 1 ? VOXEL_REACH_SCALES[tier] : voxelReachScale(rings * by),
    // A level's own ring scale moves relief by the same factor against its tier's, keeping relief's own tier scale.
    reliefScale: (own !== undefined ? (own / VOXEL_RING_SCALES[tier]) * RELIEF_RING_SCALES[tier] : RELIEF_RING_SCALES[tier]) * by,
    collisionScale: rings,
    playerScale: by,
    budgetBytes: VOXEL_STREAM_BUDGET_BYTES[tier],
    texelDensity: level.voxelTexelDensity ?? VOXEL_TEXEL_DENSITY_BY_TIER[tier],
    relief: level.voxelRelief ?? RELIEF_STEPS_BY_TIER[tier],
    farField: level.voxelFarField ?? FAR_FIELD_BY_TIER[tier],
    farError: level.voxelFarError ?? FAR_ERROR_PIXELS_BY_TIER[tier],
    // The floor, as `budgetBytes`: a world runs where no machine figure is; the page's scaled bytes reach it beside the
    // quality id (`resolveVoxelWorld`'s `budgets`).
    farGpuBudget: memoryBudgetBytes(level, 'farGpu'),
    farFineHoldM: FAR_FINE_HOLD_M_BY_TIER[tier],
    propCellsLevel: PROP_CELLS_LEVEL_BY_TIER[tier],
  };
}

/**
 * The memory (MiB) a scene's saved lighting may take on the cache's pages:
 * the engine's low level's whole budget, so a low-tier device holds a
 * scene's saved light whole (a larger scene is saved at coarser texels).
 */
export const SAVED_SURFACE_CACHE_MIB = LIGHTING_TIER_SETTINGS.low.surfaceCacheMiB;

/**
 * The render scale of the engine's low and medium levels: a 1080p screen
 * drawn from 1280 × 720 (a 720p one from 853 × 480) and upscaled by TAAU,
 * with dynamic resolution below it (on an integrated GPU every measured
 * scene class holds 60 Hz there at medium, and the interior misses it at
 * full resolution).
 */
export const UPSCALED_RENDER_SCALE = 0.667;

/**
 * The least share of its render scale an engine level's dynamic resolution draws at, by lighting tier (low and medium:
 * down to the least scale there is, `RENDER_SCALE_MIN`). High is chosen for its look and keeps most of it: at 0.8 a
 * frame has 64 % of the pixels, room enough for a GPU a quarter over its budget. Without it high had no answer to such
 * a GPU but late frames or half the rate.
 */
const LEAST_SCALE_SHARE_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze({ low: 0, medium: 0, high: 0.8 });

/** The least share of the render scale the engine's level of this level's tier lowers it to. */
export function levelLeastScaleShare(level: Pick<QualityLevelConfig, 'lighting'>): number {
  return LEAST_SCALE_SHARE_BY_TIER[level.lighting ?? DEFAULT_LIGHTING_TIER];
}

/**
 * The engine's low level's frame-rate cap: the rate low is made to hold on the integrated-GPU target (an Iris Xe at
 * 720p upscaled). A level with a cap keeps to it; it is not halved when frames come late.
 */
export const LOW_FRAME_RATE_CAP: FrameRateCap = 60;

/**
 * The rate a level without a cap of its own is held at where the machine cannot keep up with the display: half of a
 * 60 Hz one's, evenly, rather than a mix of 60 and 30.
 */
export const HELD_FRAME_RATE = 30;

/**
 * The memory the engine's low level is designed to (MiB): the minimum spec is
 * an 8 GB machine, not a phone, and about half of it is the game's, page and
 * GPU together (an integrated GPU's memory is the system's). Split as the
 * page's JavaScript heap (with the array buffers it holds) and the GPU memory
 * the browser's GPU process holds (the driver's resident count): the GPU side
 * holds the voxel meshes, the far atlas and the texture arrays, which grow
 * with the tier's budgets, the page only the copies it keeps to draw them.
 * The low tier's budgets (voxel stream, far field, textures, surface cache)
 * are sized to fit inside it; the benches report what they measure against
 * it. Medium and high have no budget of their own until they are measured on
 * their own hardware, and none of their budgets is below low's.
 */
export const LOW_MEMORY_BUDGET_MIB: Readonly<{ readonly total: number; readonly pageHeap: number; readonly gpu: number }> = Object.freeze({ total: 4096, pageHeap: 1536, gpu: 2560 });

/**
 * The engine's levels, for a project that lists none, one per lighting
 * tier: low draws no bloom, ambient occlusion or depth of field, at
 * `UPSCALED_RENDER_SCALE` with dynamic resolution (and, like medium, MSAA
 * where no post stack anti-aliases: an upscale wants an anti-aliased input), capped at
 * `LOW_FRAME_RATE_CAP`, its largest shadow map 2048; medium drops ambient
 * occlusion and depth of field and draws at `UPSCALED_RENDER_SCALE` with
 * dynamic resolution (the scale and dynamic resolution are defaults under the
 * project's own `render_scale` and `dynamic_resolution`, where it sets them:
 * the adapter's quality control); high draws the look as authored at the
 * project's render scale, which dynamic resolution lowers only while the GPU
 * is over its budget and only so far (`levelLeastScaleShare`). Every level
 * anti-aliases with temporal upscaling where the look anti-aliases
 * (`ANTIALIAS_KINDS`: the look's own FXAA or SMAA in its place on WebGL 2 and
 * in the editor's Scene view).
 */
export const DEFAULT_QUALITY_LEVELS: readonly Readonly<QualityLevelConfig>[] = Object.freeze([
  Object.freeze({ id: 'low', name: 'Low', lighting: 'low' as const, post: { bloom: { enabled: false }, ssao: { enabled: false }, dof: { enabled: false }, antialias: 'taau' as const }, renderScale: UPSCALED_RENDER_SCALE, dynamicResolution: true, shadowMapSize: 2048, frameRateCap: LOW_FRAME_RATE_CAP }),
  Object.freeze({ id: 'medium', name: 'Medium', lighting: 'medium' as const, post: { ssao: { enabled: false }, dof: { enabled: false }, antialias: 'taau' as const }, renderScale: UPSCALED_RENDER_SCALE, dynamicResolution: true }),
  Object.freeze({ id: 'high', name: 'High', lighting: 'high' as const, post: { antialias: 'taau' as const }, dynamicResolution: true }),
]);

/**
 * Whether a level's render scale and dynamic resolution are the engine's
 * level's of the same id. They are then defaults under the project's own
 * `render_scale` and `dynamic_resolution`: a project that copied the engine's
 * levels to change another field (the editor's Lighting window does) keeps
 * its own scale, as with the engine's levels themselves. A copy of a level
 * the engine draws at the project's scale (high) may say nothing of either: it
 * was made when the engine's said nothing, and takes the engine's too.
 */
export function levelScalingIsEngineDefault(level: QualityLevelConfig): boolean {
  const engine = DEFAULT_QUALITY_LEVELS.find((l) => l.id === level.id);
  if (engine === undefined || engine.renderScale !== level.renderScale) return false;
  return engine.dynamicResolution === level.dynamicResolution || (engine.renderScale === undefined && level.dynamicResolution === undefined);
}

/** The project's levels (the engine's when it lists none). */
export function qualityLevelsOf(env: { readonly qualityLevels?: readonly QualityLevelConfig[] } | null | undefined): readonly QualityLevelConfig[] {
  const own = env?.qualityLevels;
  return own !== undefined && own.length > 0 ? own : DEFAULT_QUALITY_LEVELS;
}

/** The level with `id`, else the highest (the last) — a level a project no longer has falls back to it. */
export function qualityLevelOf(levels: readonly QualityLevelConfig[], id: string | null | undefined): QualityLevelConfig {
  const all = levels.length > 0 ? levels : DEFAULT_QUALITY_LEVELS;
  return all.find((l) => l.id === id) ?? all[all.length - 1]!;
}

/**
 * A scene's post-processing at a level: each effect the level names lays its
 * fields over the scene's where the scene has it on (`enabled: false` turns
 * it off); the anti-aliasing kind replaces the scene's where the scene has
 * anti-aliasing. The scene's own object when the level changes nothing.
 */
export function levelPost<P extends PostConfig>(post: P | undefined, level: QualityLevelPost | undefined): P | undefined {
  if (post === undefined || level === undefined) return post;
  let out: Record<string, unknown> | null = null;
  const put = (k: string, v: unknown): void => {
    const o = out ?? (out = { ...(post as Record<string, unknown>) });
    o[k] = v;
  };
  for (const k of QUALITY_POST_EFFECTS) {
    const l = level[k];
    const s = post[k];
    if (l === undefined || s === undefined || s.enabled !== true) continue;
    put(k, l.enabled === false ? { ...s, enabled: false } : { ...s, ...l, enabled: true });
  }
  const aa = level.antialias;
  if (aa !== undefined && post.antialias !== undefined && post.antialias !== 'none' && aa !== post.antialias) put('antialias', aa);
  return (out ?? post) as P;
}


/** What one thread's frame may spend per category, as shares of the tier's frame interval (categories left out: none planned). */
export type FrameBudgetShares = Readonly<Partial<Record<SpanCategory, number>>>;

/**
 * A tier's frame budget: the frame rate it is made for, and per thread what
 * each category may spend of that frame. Made from the hardware target (the
 * low tier is the Iris Xe at 60 Hz: 16.7 ms), never from what a scene uses
 * today. The profiler compares each category's use with it; the frame
 * arbiter's time slices (`slices`) are installed from it.
 */
export interface FrameBudget {
  readonly tier: LightingTier;
  /** The frame rate the budget is made for (the tier's target). */
  readonly hz: number;
  readonly intervalMs: number;
  /** The page's thread: the frame's sync, culling and draw submission, voxel draws made, the presentation's systems. */
  readonly page: FrameBudgetShares;
  /** The simulation's thread (a worker; the page's in single-thread mode): game logic and what steps with it. */
  readonly sim: FrameBudgetShares;
  /** One voxel job worker's frame. */
  readonly jobs: FrameBudgetShares;
  /** The GPU's frame, compared with pass shares (timestamps are not milliseconds at a cap). */
  readonly gpu: FrameBudgetShares;
  /**
   * What each measured GPU pass plans for within its row (`GPU_PASS_BUDGET`), as shares of the frame: a pass that
   * paces itself (the light volume's update under `lighting`) keeps to its own, leaving the others in its row theirs.
   */
  readonly gpuPasses: Readonly<Partial<Record<GpuPassCategory, number>>>;
  /**
   * What such a pass may spend while it only refines what it holds (nothing changed: the light volume converging while
   * the view stands still), as shares of the frame; less than its own share, so a still frame keeps room.
   */
  readonly gpuIdle: Readonly<Partial<Record<GpuPassCategory, number>>>;
  /** The frame arbiter's time slices at the tier. */
  readonly slices: Readonly<Record<FrameSliceId, FrameSlice>>;
  /**
   * The most columns of liquid the run-time settle moves a tick (its `fluidSettle` slice's work, counted, never cut by
   * time): the voxel package's one bound at every tier, since the cells a game settles to must not depend on the
   * player's level or machine.
   */
  readonly settleSpansPerTick: number;
}

/**
 * The shares every tier plans with (default chosen, owner to confirm). The
 * page keeps about a seventh of its frame for the browser itself (input,
 * compositing, garbage collection); the simulation a tenth for messages and
 * collection; the GPU a twentieth for the compositor.
 */
const FRAME_SHARES: Readonly<{ page: FrameBudgetShares; sim: FrameBudgetShares; jobs: FrameBudgetShares; gpu: FrameBudgetShares }> = Object.freeze({
  page: Object.freeze({ render: 0.25, voxelApply: 0.25, props: 0.08, characters: 0.04, effects: 0.04, lighting: 0.06, ui: 0.04, audio: 0.02, other: 0.07 }),
  sim: Object.freeze({ scripts: 0.25, physics: 0.15, pathfinding: 0.1, characters: 0.1, voxelStream: 0.2, audio: 0.02, other: 0.08 }),
  jobs: Object.freeze({ voxelMesh: 0.8, voxelStream: 0.1 }),
  gpu: Object.freeze({ render: 0.55, lighting: 0.2, effects: 0.08, other: 0.12 }),
});

/** The frame rate medium and high are planned at (their levels set no cap: a 60 Hz display's rate). */
const UNCAPPED_TIER_HZ = 60;

/**
 * The measured GPU passes' own shares within their rows: the shadow maps keep a fiftieth of the frame, the live light
 * (the light volume's update) the row less that. A smaller share than 3 ms a frame would never let it settle: the
 * update's fixed cost a dispatch (4–5 ms read for one brick on the integrated GPU) holds it to a brick a frame then.
 * Unverified on the medium and high tiers' target hardware.
 */
const GPU_PASS_SHARES: Readonly<Partial<Record<GpuPassCategory, number>>> = Object.freeze({ shadows: 0.02, lighting: 0.18 });

/**
 * The passes' shares while they only refine: the live light's, set as its live share is from what the row measures, so a view standing still converges in a minute or so and keeps most of the
 * light's row free.
 */
const GPU_IDLE_SHARES: Readonly<Partial<Record<GpuPassCategory, number>>> = Object.freeze({ lighting: 0.09 });

const frameBudget = (tier: LightingTier, hz: number): FrameBudget => Object.freeze({ tier, hz, intervalMs: 1000 / hz, ...FRAME_SHARES, gpuPasses: GPU_PASS_SHARES, gpuIdle: GPU_IDLE_SHARES, slices: FRAME_SLICE_DEFAULTS, settleSpansPerTick: SETTLE_SPANS_PER_TICK });

/** Each tier's frame budget: the one place it is defined. */
export const FRAME_BUDGET_BY_TIER: Readonly<Record<LightingTier, FrameBudget>> = Object.freeze({
  low: frameBudget('low', LOW_FRAME_RATE_CAP),
  medium: frameBudget('medium', UNCAPPED_TIER_HZ),
  high: frameBudget('high', UNCAPPED_TIER_HZ),
});

/** A level's frame budget (its tier's). */
export function levelFrameBudget(level: Pick<QualityLevelConfig, 'lighting'>): FrameBudget {
  return FRAME_BUDGET_BY_TIER[level.lighting ?? DEFAULT_LIGHTING_TIER];
}

/** What a category may spend on a thread (ms) in a frame of the budget's interval (0: nothing planned). */
export function frameBudgetMs(budget: FrameBudget, thread: 'page' | 'sim' | 'jobs' | 'gpu', category: SpanCategory): number {
  return (budget[thread][category] ?? 0) * budget.intervalMs;
}

/** What a measured GPU pass may spend (ms) in a frame of the budget's interval (0: nothing planned). */
export function gpuPassBudgetMs(budget: FrameBudget, pass: GpuPassCategory): number {
  return (budget.gpuPasses[pass] ?? 0) * budget.intervalMs;
}

/** What a measured GPU pass may spend (ms) in a frame while it only refines what it holds (0: nothing planned). */
export function gpuPassIdleBudgetMs(budget: FrameBudget, pass: GpuPassCategory): number {
  return (budget.gpuIdle[pass] ?? 0) * budget.intervalMs;
}

/**
 * The GPU's passes as the measured GPU time names them: each is read by
 * hiding every pass registered under it (three-adapter gpu-pass-hides.ts).
 * Near and far are the voxel worlds' draws, shadows the shadow maps, lighting
 * the live light's compute (the surface light, probes, tracer), post the post
 * stack, effects the particles and the interaction field, fluids the liquid
 * surfaces (near and far), the ripple compute and the underwater stage of the
 * post output: hidden together, so a frame's fluid share is read on its own
 * (near and far hide whole chunks and nodes, their liquid with them, so their
 * readings hold it too). Plants are the voxel worlds' large plants drawn as
 * stored copies (their models and impostors), apart from the near surfaces
 * whose cells they stand on. Fog is the march through the gas density round the
 * camera, a pass of its own. Relief is what carving the nearest surfaces adds to
 * drawing them flat, which is how they are drawn while it is hidden (near's
 * reading holds it too).
 */
export const GPU_PASS_CATEGORIES = ['near', 'far', 'shadows', 'lighting', 'post', 'effects', 'fluids', 'plants', 'fog', 'relief'] as const;
export type GpuPassCategory = (typeof GPU_PASS_CATEGORIES)[number];

/**
 * The GPU budget row (`FrameBudget.gpu`) each measured category is held
 * against: the draws are render, shadows join the lighting (a shadow is direct
 * light, and the lighting choice is judged by both), the post stack is other,
 * the fluids and plants are drawn surfaces and the fog a drawn volume (render).
 */
export const GPU_PASS_BUDGET: Readonly<Record<GpuPassCategory, SpanCategory>> = Object.freeze({ near: 'render', far: 'render', shadows: 'lighting', lighting: 'lighting', post: 'other', effects: 'effects', fluids: 'render', plants: 'render', fog: 'render', relief: 'render' });

/**
 * The draw rings a GPU measurement can read apart instead of by category (a
 * measurement `by: 'ring'`): what the frame saves with one ring's passes hidden.
 * Level 0 is the near surfaces of the detail ring, mesh rings the near surfaces
 * of levels 1 and 2 and their seams, pieces the kit pieces, fine and coarse
 * bricks the far field's brick nodes below and from level 2, stamped the
 * stamped models and the large plants drawn as models or impostors, cover the
 * ground cover. Each ring sits inside one category (`GPU_PASS_RING_CATEGORY`):
 * hiding the category hides its rings with the rest of it. The rings are a
 * reading of where the time goes before their distances are tuned, not budget
 * rows: a ring's reading is held against its category's row.
 */
export const GPU_PASS_RINGS = ['level0', 'meshRings', 'pieces', 'fineBricks', 'coarseBricks', 'stamped', 'cover'] as const;
export type GpuPassRing = (typeof GPU_PASS_RINGS)[number];

/** The category a draw ring is measured inside of. Stamped models and ground cover are plants' (drawn surfaces of the dressing). */
export const GPU_PASS_RING_CATEGORY: Readonly<Record<GpuPassRing, GpuPassCategory>> = Object.freeze({ level0: 'near', meshRings: 'near', pieces: 'near', fineBricks: 'far', coarseBricks: 'far', stamped: 'plants', cover: 'plants' });

/**
 * The post stack's stages a GPU measurement can read apart inside the `post` category (a measurement `by: 'stage'`):
 * what the frame saves with one stage left out of the stack. Fog march and fog volumes are the gas's and the fog
 * boxes' passes over the picture, underwater the fluids' stage under a surface, screen the screen-space light (AO,
 * contact shadows, reflections), antialias the anti-aliasing with the temporal upscale's resolve and history (left
 * out: the plain upscale at the same scale), grading the colour grade, LUT and vignette, bloom and dof their passes,
 * the exposure meter the auto exposure's read of the picture. What no stage holds (the render-scale copies, the
 * output's tone map, the last quad) is the category less its stages. Readings, not budget rows: a stage's reading is
 * held against `post`'s row, as a ring's is against its category's.
 *
 * The motion target is the one reading that is not post's own time: the scene pass's extra output the temporal
 * upscale reads (every scene draw writes it, so its time lies in the draws' categories). Left out, the scene pass
 * draws colour and depth only and the upscale resolves with no motion: a still camera's picture is the same. It is
 * read here because only the post stack asks for it; `antialias` left out leaves it out too.
 */
export const GPU_PASS_POST_STAGES = ['fogMarch', 'fogVolumes', 'underwater', 'screen', 'antialias', 'motionTarget', 'grading', 'bloom', 'dof', 'exposureMeter'] as const;
export type GpuPassPostStage = (typeof GPU_PASS_POST_STAGES)[number];

const MIB = 1024 * 1024;

/**
 * Engine limit: the physics engine's WebAssembly memory may grow to
 * this many bytes; past it the simulation stops with `physics_memory_limit`
 * instead of growing without bound (a runaway spawn loop, a leak). 512 MiB is
 * far above any benchmark scene (the 16 000-entity one uses a few MiB).
 */
export const PHYSICS_MEMORY_CAP_BYTES = 512 * MIB;

/**
 * The bytes one scene's document may take: about four times what 16,384
 * plain objects take (a box as createEntity makes it is about 530 bytes).
 * Here, not with the scene's byte count (`scene-memory.ts`), so the budget
 * table reads it without the serializer's imports.
 */
export const SCENE_OBJECT_BUDGET_BYTES = 32 * MIB;

/** GPU memory the resident probe tiles may take (bytes): the packed texture, as placed (each tile's column width and the deepest tile's depth). */
export const PROBE_RESIDENT_BYTES = 128 * MIB;

/**
 * GPU memory the voxel light volume may take by tier (bytes): its pool of brick slots (each a brick's 64 cells' six
 * faces, their colours and glows, and its lamp list), its index and the update's buffers. Its slots are as many as
 * fit (the window's kept bricks: 8,977–9,910 of level 0 and the coarse levels at the town's views with ±48 m,
 * measured in the phase plan), so the row is the pool's size, never a count of bricks a scene may have.
 */
export const LIGHT_VOLUME_BUDGET_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze({ low: 36 * MIB, medium: 36 * MIB, high: 48 * MIB });

/**
 * Memory the default path of a voxel world holds beside its streaming (bytes; measured on the town inside the 8 km
 * world): the sun field's tops and shade lines on the GPU (55 MB with its page copy), the occupancy
 * walk's blocks on the GPU (8.5 MB), the open regions' stitch on the page (4.2 MB). Budgets the profiler weighs them
 * against; they are sized with room above those readings, not caps the systems keep to.
 */
export const SUN_FIELD_BUDGET_BYTES = 64 * MIB;
export const VOXEL_WALK_GPU_BUDGET_BYTES = 16 * MIB;
export const REGION_STITCH_BUDGET_BYTES = 8 * MIB;

/**
 * GPU memory of the voxel material pool by tier: the slots holding the texture sets drawn near the camera (three maps
 * a set, their mips). The slots are as large as the largest file named (at most the level's slot size), and their
 * count is this over one set's bytes at that size (`voxelPoolSlots`), at most the device's array layers; never a
 * count of the project's materials. At the level's own slot size low and medium hold 64 sets of 2048², high 32 of
 * 4096²; smaller files hold more, up to the layers.
 */
export const VOXEL_MATERIAL_POOL_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze({ low: 1024 * MIB, medium: 1024 * MIB, high: 2048 * MIB });

/** Software renderers (SwiftShader) refuse texture arrays over ~512 MiB, so their voxel material pool stays below that limit. */
export const SOFTWARE_VOXEL_MATERIAL_POOL_BYTES = 384 * MIB;

/**
 * Memory voxel ground cover may take by tier (bytes): the chunk columns' point sets the page holds and their rows of
 * the culled-instance table, {@link VOXEL_COVER_POINT_BYTES} a point. Sized from the low tier's target of about
 * 100,000 clumps in view with three times as many resident round the camera; over it the cover thins evenly (each
 * column keeps the share of its points with the lowest thresholds), it is never cut off by place.
 */
export const VOXEL_COVER_BUDGET_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze({ low: 32 * MIB, medium: 64 * MIB, high: 96 * MIB });

/**
 * GPU memory the page's impostor atlases may take by tier (bytes): an atlas is one model's (a species or a loaded
 * instance set asking for `impostorSize`; one atlas a model however many ask), about 10.7 MiB as drawn (two 1,024² RGBA8
 * targets with their mips) and a quarter of that once compressed (WebGPU), so low holds four models' at once as drawn,
 * about fourteen compressed, and the higher tiers more. An atlas no set draws and no species
 * or loaded set asks for is let go. Past it a model is not baked and its far copies keep the model's last level, until
 * an atlas is let go; never a count of species or sets.
 */
export const IMPOSTOR_BUDGET_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze({ low: 48 * MIB, medium: 80 * MIB, high: 120 * MIB });

/**
 * What instance sets loaded by tile are expected to hold round the camera (bytes): their buffers and their copies'
 * rows. A reading beside the others, never a cap: a set is held by its tiles and end, whatever the bytes.
 */
export const INSTANCE_SETS_READING_BYTES = 16 * MIB;

/** Bytes a resident cover point is counted as: its 16 bytes as it arrived, as many in its rule's point atlas, and its 16 floats as a row of the culled-instance table. */
export const VOXEL_COVER_POINT_BYTES = 96;

/**
 * Memory a voxel world's walk graph holds where the world runs (bytes): every resident chunk's standable cells with
 * their clearance and pieces (about 6 bytes a cell and a column table of 2 KB a chunk that has any), the exits between
 * pieces and the path searches' arrays. 0.64 MB over the generated town's 108 chunks (6 × 3 × 6, 58,000 cells, 994
 * exits) in the phase plan's measurement; a budget the profiler weighs it against, with room above that, not a cap the
 * graph keeps to.
 */
export const WALK_GRAPH_BUDGET_BYTES = 16 * MIB;

/**
 * GPU bytes a texel of the ripple field holds: its two rgba16float targets (the height now and a step ago, 8 bytes each).
 * Its splashes' ring list is counted within {@link FLUID_RIPPLE_RING_ROOM_BYTES}.
 */
export const FLUID_RIPPLE_TEXEL_BYTES = 16;
/** Room the ripple field's budget keeps for its splashes' ring list (16 bytes a ring: 4,096 rings in a frame). */
export const FLUID_RIPPLE_RING_ROOM_BYTES = 64 * 1024;

/** Columns a side of the table the surface of moving water is drawn from (128 m), and its bytes: a height and which ground it is of, 32-bit floats. */
export const MOVING_WATER_TEXELS = 256;
export const MOVING_WATER_BYTES = MOVING_WATER_TEXELS ** 2 * 8;

/** The GPU memory of what stirs the fluids by tier (bytes): the ripple field's targets at the tier's size, the rings' room and the moving water's table. */
export const FLUID_RIPPLE_BUDGET_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze({
  low: LIGHTING_TIER_SETTINGS.low.fluid.rippleTexels ** 2 * FLUID_RIPPLE_TEXEL_BYTES + FLUID_RIPPLE_RING_ROOM_BYTES + MOVING_WATER_BYTES,
  medium: LIGHTING_TIER_SETTINGS.medium.fluid.rippleTexels ** 2 * FLUID_RIPPLE_TEXEL_BYTES + FLUID_RIPPLE_RING_ROOM_BYTES + MOVING_WATER_BYTES,
  high: LIGHTING_TIER_SETTINGS.high.fluid.rippleTexels ** 2 * FLUID_RIPPLE_TEXEL_BYTES + FLUID_RIPPLE_RING_ROOM_BYTES + MOVING_WATER_BYTES,
});

/** GPU bytes a texel of the fog's density window holds: the density and the gas's material slot beside it. */
export const FOG_WINDOW_TEXEL_BYTES = 2;

/** The fog's density window's GPU memory by tier (bytes): its cells at the tier's size, two bytes a texel. */
export const FOG_WINDOW_BUDGET_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze(
  Object.fromEntries(LIGHTING_TIERS.map((tier) => {
    const [x, y, z] = LIGHTING_TIER_SETTINGS[tier].fog.windowCells;
    return [tier, x * y * z * FOG_WINDOW_TEXEL_BYTES];
  })) as Record<LightingTier, number>,
);

/**
 * GPU bytes fog's presence field holds once made: the interaction field's window (256² texels of 0.25 m, three-adapter
 * `INTERACTION_TEXELS`), one pair of rgba16float targets (8 bytes a texel each).
 */
export const FOG_PRESENCE_BYTES = 256 * 256 * 2 * 8;

/** Fog's presence field's GPU memory by tier (bytes): its targets where the tier runs interactive fog, else none. */
export const FOG_PRESENCE_BUDGET_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze(
  Object.fromEntries(LIGHTING_TIERS.map((tier) => [tier, LIGHTING_TIER_SETTINGS[tier].fog.interactive ? FOG_PRESENCE_BYTES : 0])) as Record<LightingTier, number>,
);

/**
 * The screen the scene-colour copy's budget is sized for (CSS pixels at a pixel ratio of 1): a 1080p display, the
 * engine's levels' design screen ({@link UPSCALED_RENDER_SCALE}). A larger screen or pixel ratio holds more; the copy
 * is three's viewport copy, made at the size the frame is drawn, in the post stack's rgba16float (8 bytes a pixel).
 */
const SCENE_COLOUR_SCREEN: readonly [number, number] = [1920, 1080];
const SCENE_COLOUR_PIXEL_BYTES = 8;

/** The scene-colour copy's GPU memory by tier (bytes): none where the tier draws no refraction; else the frame's size at the engine's level's render scale. */
export const SCENE_COLOUR_BUDGET_BYTES_BY_TIER: Readonly<Record<LightingTier, number>> = Object.freeze(
  Object.fromEntries(
    LIGHTING_TIERS.map((tier) => {
      if (!LIGHTING_TIER_SETTINGS[tier].fluid.refraction) return [tier, 0];
      const scale = DEFAULT_QUALITY_LEVELS.find((l) => l.lighting === tier)?.renderScale ?? 1;
      return [tier, Math.round(SCENE_COLOUR_SCREEN[0] * scale) * Math.round(SCENE_COLOUR_SCREEN[1] * scale) * SCENE_COLOUR_PIXEL_BYTES];
    }),
  ) as Record<LightingTier, number>,
);

/**
 * One entry of a tier's memory budget: what it holds, where (`page`: the
 * page's and its workers' heaps; `gpu`: GPU memory; `backend`: the editor's
 * backend, not part of a game's memory), its bytes, and the constant (or
 * project setting) the system that keeps it to the budget reads.
 */
export interface MemoryBudgetEntry {
  readonly id: MemoryBudgetId;
  readonly label: string;
  readonly side: 'page' | 'gpu' | 'backend';
  readonly bytes: number;
  readonly from: string;
}

/** A tier's memory budget: every entry, and the hardware target the page and GPU entries must fit in (null: the tier has no target of its own yet). */
export interface MemoryBudget {
  readonly tier: LightingTier;
  readonly entries: readonly MemoryBudgetEntry[];
  /** The target's page and GPU memory (bytes; page null: none of its own; on a machine the GPU's is `gpuTarget`). */
  readonly target: { readonly page: number | null; readonly gpu: number } | null;
  /** The page and GPU entries' sums (bytes). */
  readonly sums: { readonly page: number; readonly gpu: number };
}

/**
 * Each budget's bytes at a tier: every one the value its system had (the
 * table gathers them; it changes none). Shown in this order.
 */
function memoryEntries(tier: LightingTier): readonly MemoryBudgetEntry[] {
  const e = (id: MemoryBudgetId, label: string, side: MemoryBudgetEntry['side'], bytes: number, from: string): MemoryBudgetEntry => Object.freeze({ id, label, side, bytes, from });
  const all: Readonly<Record<MemoryBudgetId, MemoryBudgetEntry>> = {
    voxelStream: e('voxelStream', 'voxel streaming (chunks, derived parts, overlay, tables, mips, kits)', 'page', VOXEL_STREAM_BUDGET_BYTES[tier], 'VOXEL_STREAM_BUDGET_BYTES'),
    regionStitch: e('regionStitch', 'voxel open regions stitched across chunks', 'page', REGION_STITCH_BUDGET_BYTES, 'REGION_STITCH_BUDGET_BYTES'),
    walkGraph: e('walkGraph', "voxel walk graph (standable cells, pieces, exits, the path searches' arrays)", 'page', WALK_GRAPH_BUDGET_BYTES, 'WALK_GRAPH_BUDGET_BYTES'),
    physics: e('physics', 'physics memory (the simulation stops past it)', 'page', PHYSICS_MEMORY_CAP_BYTES, 'PHYSICS_MEMORY_CAP_BYTES'),
    farSelection: e('farSelection', 'far nodes drawn at once (their stored bytes)', 'page', FAR_BUDGET_BYTES, 'FAR_BUDGET_BYTES'),
    sceneObjects: e('sceneObjects', "a scene's objects (each scene)", 'page', SCENE_OBJECT_BUDGET_BYTES, 'SCENE_OBJECT_BUDGET_BYTES'),
    instanceSets: e('instanceSets', "instance sets' buffers and copy rows held round the camera (a reading, never a cap)", 'page', INSTANCE_SETS_READING_BYTES, 'INSTANCE_SETS_READING_BYTES'),
    farGpu: e('farGpu', 'far field on the GPU', 'gpu', FAR_GPU_BUDGET_BYTES_BY_TIER[tier], 'FAR_GPU_BUDGET_BYTES_BY_TIER'),
    textures: e('textures', 'streamed textures (the project may set its own)', 'gpu', TEXTURE_BUDGET_DEFAULT_MB * MIB, 'TEXTURE_BUDGET_DEFAULT_MB'),
    voxelMaterials: e('voxelMaterials', "voxel material pool (the slots of the texture sets drawn near the camera)", 'gpu', VOXEL_MATERIAL_POOL_BYTES_BY_TIER[tier], 'VOXEL_MATERIAL_POOL_BYTES_BY_TIER'),
    surfaceCache: e('surfaceCache', 'surface cache', 'gpu', LIGHTING_TIER_SETTINGS[tier].surfaceCacheMiB * MIB, 'LIGHTING_TIER_SETTINGS.surfaceCacheMiB'),
    probes: e('probes', 'probe tiles', 'gpu', PROBE_RESIDENT_BYTES, 'PROBE_RESIDENT_BYTES'),
    lightVolume: e('lightVolume', 'voxel light volume (its pool of brick slots, index and lamp lists)', 'gpu', LIGHT_VOLUME_BUDGET_BYTES_BY_TIER[tier], 'LIGHT_VOLUME_BUDGET_BYTES_BY_TIER'),
    sunField: e('sunField', "voxel sun field (columns' tops and shade lines)", 'gpu', SUN_FIELD_BUDGET_BYTES, 'SUN_FIELD_BUDGET_BYTES'),
    voxelWalk: e('voxelWalk', "voxel occupancy walk's blocks on the GPU", 'gpu', VOXEL_WALK_GPU_BUDGET_BYTES, 'VOXEL_WALK_GPU_BUDGET_BYTES'),
    voxelCover: e('voxelCover', "voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)", 'page', VOXEL_COVER_BUDGET_BYTES_BY_TIER[tier], 'VOXEL_COVER_BUDGET_BYTES_BY_TIER'),
    fluidRipples: e('fluidRipples', "fluids' ripple field round the camera (its two height targets and splashes' rings), and the table of moving water's surface", 'gpu', FLUID_RIPPLE_BUDGET_BYTES_BY_TIER[tier], 'FLUID_RIPPLE_BUDGET_BYTES_BY_TIER'),
    impostors: e('impostors', "impostor atlases (one a model asked for by a species' or an instance set's impostor size)", 'gpu', IMPOSTOR_BUDGET_BYTES_BY_TIER[tier], 'IMPOSTOR_BUDGET_BYTES_BY_TIER'),
    fogWindow: e('fogWindow', "fog's density window round the camera (a density and a material slot a cell)", 'gpu', FOG_WINDOW_BUDGET_BYTES_BY_TIER[tier], 'FOG_WINDOW_BUDGET_BYTES_BY_TIER'),
    fogPresence: e('fogPresence', "fog's presence field round the camera (where movers cleared interactive fog, the band and the regrow rate)", 'gpu', FOG_PRESENCE_BUDGET_BYTES_BY_TIER[tier], 'FOG_PRESENCE_BUDGET_BYTES_BY_TIER'),
    sceneColour: e('sceneColour', "the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)", 'gpu', SCENE_COLOUR_BUDGET_BYTES_BY_TIER[tier], 'SCENE_COLOUR_BUDGET_BYTES_BY_TIER'),
    undo: e('undo', 'voxel undo (each world, in the backend)', 'backend', UNDO_MEMORY_BUDGET_BYTES, 'UNDO_MEMORY_BUDGET_BYTES'),
  };
  return Object.freeze(MEMORY_BUDGET_IDS.map((id) => all[id]));
}

const memoryBudget = (tier: LightingTier): MemoryBudget => {
  const entries = memoryEntries(tier);
  const sum = (side: MemoryBudgetEntry['side']): number => entries.filter((x) => x.side === side).reduce((n, x) => n + x.bytes, 0);
  // Low is the hardware target (an 8 GB machine); medium and high have none of their own until measured on their hardware.
  const target = tier === 'low' ? Object.freeze({ page: LOW_MEMORY_BUDGET_MIB.pageHeap * MIB, gpu: LOW_MEMORY_BUDGET_MIB.gpu * MIB }) : null;
  return Object.freeze({ tier, entries, target, sums: Object.freeze({ page: sum('page'), gpu: sum('gpu') }) });
};

/**
 * Each tier's memory budget with no machine figure: the frozen floor every page starts from and the one a page holds to
 * where its platform reports nothing (the frame budget's memory side).
 */
export const MEMORY_BUDGET_BY_TIER: Readonly<Record<LightingTier, MemoryBudget>> = Object.freeze({
  low: memoryBudget('low'),
  medium: memoryBudget('medium'),
  high: memoryBudget('high'),
});

/**
 * The budgets that follow the machine's memory above the floor: caches of GPU data that hold more of the same with
 * more room (streamed textures, voxel material slots, far nodes drawn, impostor atlases). Every
 * fixed window round the camera and the backend's undo keep the floor whatever the machine.
 */
export const MEMORY_SCALED_IDS = ['textures', 'voxelMaterials', 'farGpu', 'impostors'] as const satisfies readonly MemoryBudgetId[];
export type MemoryScaledId = (typeof MEMORY_SCALED_IDS)[number];
/**
 * The page budgets that follow the system's memory above the floor: the voxel chunks round the player, whose loading
 * stops short of the ring where they do not fit (a dense town, or a player's further detail distance: twice as far is
 * four times the ground). Nothing is held for being allowed: a ring that fits the floor takes what it took. The other
 * page budgets are windows of a fixed size, readings or guards against a leak, and gain nothing from room.
 */
export const MEMORY_SYSTEM_SCALED_IDS = ['voxelStream'] as const satisfies readonly MemoryBudgetId[];
/** The most a page budget grows past its floor with the system's memory. */
export const SYSTEM_MEMORY_SCALE_MAX = 4;
const isSystemScaled = (id: MemoryBudgetId): boolean => (MEMORY_SYSTEM_SCALED_IDS as readonly MemoryBudgetId[]).includes(id);
const isScaled = (id: MemoryBudgetId): id is MemoryScaledId => (MEMORY_SCALED_IDS as readonly MemoryBudgetId[]).includes(id);

/**
 * The most a scaled budget grows past its floor on a graphics card with memory of its own. At high a 32 GB card gets
 * about 5.9, a 24 GB one 4.3 and a 48 GB one this; the material pool's arrays end at their layers and bytes
 * before that (`VOXEL_POOL_MAX_LAYERS`, `VOXEL_ARRAY_MAX_BYTES`). Nothing is grown by probing.
 */
export const MEMORY_SCALE_MAX = 8;
/** The most on a GPU that shares the system's memory (every other program needs it too), and on a card nothing is known of. */
export const SHARED_MEMORY_SCALE_MAX = 4;
/**
 * The most a player's "texture memory" asks for, where the figure the GPU is judged by was not reported. It also means
 * "as much as there is": a machine that is given more by itself keeps that.
 */
export const PLAYER_MEMORY_SCALE_MAX = 4;
/** The least dedicated memory a discrete GPU is taken to have when its platform says nothing of it (GiB). */
export const DISCRETE_ASSUMED_GIB = 4;
/**
 * The share of the system's memory a discrete GPU that reports nothing is taken to have past {@link DISCRETE_ASSUMED_GIB}:
 * an eighth, low on purpose, since a budget past the card's memory spills into shared memory on Windows without an
 * out-of-memory error (slow, never refused).
 */
const DISCRETE_ASSUMED_SYSTEM_SHARE = 1 / 8;
/** The share of a discrete GPU's dedicated memory the game's GPU budgets may take (the rest: the browser, the desktop, other apps). */
const DISCRETE_SHARE = 0.75;
/** The system memory the low tier's floor is designed to (GiB): `LOW_MEMORY_BUDGET_MIB`'s 8 GB machine. */
const FLOOR_SYSTEM_GIB = 8;
const GIB = 1024 * MIB;

/**
 * What a page knows of its machine's memory, fixed before its first GPU pool is made. `systemGiB`: the system's memory
 * (the desktop shell's figure, a web page's `navigator.deviceMemory`, absent: the floor machine's 8); `gpuGiB`: a
 * discrete GPU's dedicated memory, from the platform's report, else by the card's name (`graphicsCardMemory`; then
 * `gpuByName`: the name may be a card sold with more, so a player may raise it); `gpuClass`: the adapter's class
 * (`deviceGpuClassOf`). `systemReported`: `systemGiB` came from the platform's own report (the desktop shell's query
 * field), not the browser's coarse hint. `player`: a player's "texture memory" setting (a scale 1 to
 * {@link PLAYER_MEMORY_SCALE_MAX}): it may always lower the scale, and raise it only where the figure the GPU's class is
 * judged by was not reported (a discrete GPU's `gpuGiB`, any other class's `systemGiB`): see {@link playerMayRaise}.
 */
export interface MachineMemory {
  readonly systemGiB?: number;
  readonly gpuGiB?: number;
  readonly gpuByName?: boolean;
  readonly gpuClass: DeviceGpuClass;
  readonly systemReported?: boolean;
  readonly player?: number;
}

/**
 * Whether a player's "texture memory" may raise the scale past the machine's own: reported is per figure, so a
 * discrete GPU with no dedicated memory reported, or only its card's name, may (only a card with the memory should), as may a shared one whose
 * system memory is the browser's hint.
 */
export function playerMayRaise(machine: MachineMemory): boolean {
  return machine.gpuClass === 'discrete' ? machine.gpuGiB === undefined || machine.gpuByName === true : machine.systemReported !== true;
}

/** Classes whose GPU memory is the system's (an unknown adapter is taken as one: the safer guess). */
const SHARED_CLASSES: ReadonlySet<DeviceGpuClass> = new Set(['intel-integrated', 'integrated', 'mobile', 'unknown']);
const gpuSum = (entries: readonly MemoryBudgetEntry[], pick: (e: MemoryBudgetEntry) => boolean): number => entries.reduce((n, e) => (e.side === 'gpu' && pick(e) ? n + e.bytes : n), 0);
/** The low tier's floor on the GPU: what the 8 GB floor machine's GPU budgets hold at scale 1. */
const LOW_FLOOR_GPU_BYTES = gpuSum(MEMORY_BUDGET_BY_TIER.low.entries, () => true);

/**
 * The GPU memory the game's budgets may take on a machine (bytes): on a GPU sharing the system's memory, the floor's
 * own share of its 8 GB machine (the low tier's GPU budgets over 8 GiB) of the system's memory, so the floor machine
 * gets exactly the floor; on a discrete GPU three quarters of its dedicated memory, or where none is reported of the
 * larger of {@link DISCRETE_ASSUMED_GIB} and an eighth of the system's; on a software adapter the low floor.
 */
export function gpuTarget(machine: MachineMemory): number {
  if (machine.gpuClass === 'software') return LOW_FLOOR_GPU_BYTES;
  if (machine.gpuClass === 'discrete') return DISCRETE_SHARE * (machine.gpuGiB ?? Math.max(DISCRETE_ASSUMED_GIB, DISCRETE_ASSUMED_SYSTEM_SHARE * (machine.systemGiB ?? FLOOR_SYSTEM_GIB))) * GIB;
  return ((machine.systemGiB ?? FLOOR_SYSTEM_GIB) / FLOOR_SYSTEM_GIB) * LOW_FLOOR_GPU_BYTES;
}

/**
 * The share of the voxel material pool's budget its arrays may hold twice for a while: a grow (the editor's; Play and
 * exports make each array once at its count) keeps every old array beside its doubled successor until the copy is
 * whole, and the plan counts only the successor's layers, so the old ones, at most half of the row, come on top.
 */
const TRANSIENT_SHARE = 0.5;
const floorOf = (tier: LightingTier, id: MemoryBudgetId): number => MEMORY_BUDGET_BY_TIER[tier].entries.find((e) => e.id === id)!.bytes;

/** The largest transient GPU bytes a level's budgets may add on a machine (the voxel material arrays during a grow). */
export function largestTransientBytes(level: Pick<QualityLevelConfig, 'lighting' | 'voxelTexelDensity'>, machine?: MachineMemory | null): number {
  return Math.ceil(TRANSIENT_SHARE * memoryBudgetBytes(level, 'voxelMaterials', machine));
}

/**
 * The scale of a tier's cache-like GPU budgets on a machine: the room its target leaves past the tier's fixed GPU
 * budgets over the scaled budgets' floor and their largest transient ({@link largestTransientBytes}), between 1 and {@link MEMORY_SCALE_MAX} ({@link SHARED_MEMORY_SCALE_MAX}); then a player's setting (see
 * {@link MachineMemory}). No machine: 1 (the floor table).
 */
export function memoryScale(tier: LightingTier, machine?: MachineMemory | null): number {
  if (machine === undefined || machine === null) return 1;
  const entries = MEMORY_BUDGET_BY_TIER[tier].entries;
  const fixed = gpuSum(entries, (e) => !isScaled(e.id));
  const scaled = gpuSum(entries, (e) => isScaled(e.id));
  const most = machine.gpuClass === 'discrete' && machine.gpuGiB !== undefined ? MEMORY_SCALE_MAX : SHARED_MEMORY_SCALE_MAX;
  // The room past the fixed budgets holds the scaled ones and their largest transient (a share of voxelMaterials).
  const own = machine.gpuClass === 'software' ? 1 : Math.min(most, Math.max(1, (gpuTarget(machine) - fixed) / (scaled + TRANSIENT_SHARE * floorOf(tier, 'voxelMaterials'))));
  const player = machine.player;
  if (player === undefined || !Number.isFinite(player)) return own;
  const asked = Math.max(1, player);
  if (asked >= PLAYER_MEMORY_SCALE_MAX) return playerMayRaise(machine) ? Math.max(own, PLAYER_MEMORY_SCALE_MAX) : own;
  return playerMayRaise(machine) ? asked : Math.min(own, asked);
}

/** The scale of the page budgets that follow the system's memory: its share of the 8 GB machine's, 1 to {@link SYSTEM_MEMORY_SCALE_MAX} (no machine: 1). */
export function systemMemoryScale(machine?: MachineMemory | null): number {
  return Math.min(SYSTEM_MEMORY_SCALE_MAX, Math.max(1, (machine?.systemGiB ?? FLOOR_SYSTEM_GIB) / FLOOR_SYSTEM_GIB));
}

/**
 * What a page holds a voxel world to on its machine (bytes), told to the simulation, which streams the world but is
 * told nothing of the machine: the `farGpu` and `voxelStream` rows.
 */
export interface VoxelWorldBudgets {
  readonly farGpu: number;
  readonly stream: number;
}

/** A level's {@link VoxelWorldBudgets} on a machine. */
export function voxelWorldBudgets(level: Pick<QualityLevelConfig, 'lighting' | 'voxelTexelDensity'>, machine?: MachineMemory | null): VoxelWorldBudgets {
  return { farGpu: memoryBudgetBytes(level, 'farGpu', machine), stream: memoryBudgetBytes(level, 'voxelStream', machine) };
}

/** The most a scaled budget can use at a level, whatever the machine (null: no bound of its own). */
function usableBytes(level: Pick<QualityLevelConfig, 'lighting' | 'voxelTexelDensity'>, id: MemoryScaledId): number | null {
  if (id === 'voxelMaterials') return voxelPoolUsableBytes(voxelPoolSlotEdge(level.voxelTexelDensity ?? VOXEL_TEXEL_DENSITY_BY_TIER[level.lighting ?? DEFAULT_LIGHTING_TIER]));
  if (id === 'textures') return TEXTURE_BUDGET_MAX_MB * MIB;
  return null;
}

/**
 * A level's bytes for one entry of the memory budget table on a machine: the tier's floor; a scaled entry
 * ({@link MEMORY_SCALED_IDS}) times {@link memoryScale}, at most what it can use and never below its floor. No machine:
 * exactly the floor table. A page's entry ({@link MEMORY_SYSTEM_SCALED_IDS}): times {@link systemMemoryScale}.
 */
export function memoryBudgetBytes(level: Pick<QualityLevelConfig, 'lighting' | 'voxelTexelDensity'>, id: MemoryBudgetId, machine?: MachineMemory | null): number {
  const tier = level.lighting ?? DEFAULT_LIGHTING_TIER;
  const floor = floorOf(tier, id);
  if (id === 'voxelMaterials' && machine?.gpuClass === 'software') return Math.min(floor, SOFTWARE_VOXEL_MATERIAL_POOL_BYTES);
  if (isSystemScaled(id)) return Math.floor(floor * systemMemoryScale(machine));
  if (!isScaled(id)) return floor;
  const scale = memoryScale(tier, machine);
  if (scale === 1) return floor;
  const usable = usableBytes(level, id);
  return Math.max(floor, Math.floor(Math.min(usable ?? Infinity, floor * scale)));
}

/** What a budget that is growing may add before it is read again: kept free beside what it holds. */
const GROWING_BYTES = 256 * MIB;

/**
 * The bytes the streamed textures may take on a machine while the budgets hold `held` (bytes by budget): their own
 * share ({@link memoryBudgetBytes}), and on a graphics card whose memory is known also what the other cache-like
 * budgets leave free of the card's target ({@link gpuTarget}; the rest of the card is Windows', other programs' and
 * the pictures' own). The fixed budgets count whole, the cache-like ones what they hold and a little to grow by. A
 * player who set less texture memory gets less.
 */
export function textureRoomBytes(level: Pick<QualityLevelConfig, 'lighting' | 'voxelTexelDensity'>, machine: MachineMemory | null | undefined, held: Readonly<Partial<Record<MemoryBudgetId, number>>>): number {
  const own = memoryBudgetBytes(level, 'textures', machine);
  if (machine === undefined || machine === null || machine.gpuClass !== 'discrete' || machine.gpuGiB === undefined) return own;
  if (machine.player !== undefined && machine.player < PLAYER_MEMORY_SCALE_MAX) return own;
  let room = gpuTarget(machine);
  for (const e of MEMORY_BUDGET_BY_TIER[level.lighting ?? DEFAULT_LIGHTING_TIER].entries) {
    if (e.side !== 'gpu' || e.id === 'textures') continue;
    const bytes = memoryBudgetBytes(level, e.id, machine);
    room -= isScaled(e.id) ? Math.min(bytes, (held[e.id] ?? 0) + GROWING_BYTES) : Math.max(bytes, held[e.id] ?? 0);
  }
  return Math.max(own, Math.floor(room));
}

/** A tier's memory budget on a machine: the scaled entries' bytes, and the machine's GPU target (the floor table without one). */
export function memoryBudgetOn(tier: LightingTier, machine?: MachineMemory | null): MemoryBudget {
  const floor = MEMORY_BUDGET_BY_TIER[tier];
  if (machine === undefined || machine === null) return floor;
  const entries = Object.freeze(floor.entries.map((e) => (isScaled(e.id) || isSystemScaled(e.id) ? Object.freeze({ ...e, bytes: memoryBudgetBytes({ lighting: tier }, e.id, machine) }) : e)));
  const sum = (side: MemoryBudgetEntry['side']): number => entries.filter((x) => x.side === side).reduce((n, x) => n + x.bytes, 0);
  const target = Object.freeze({ page: floor.target?.page == null ? null : floor.target.page * systemMemoryScale(machine), gpu: Math.max(gpuTarget(machine), floor.target?.gpu ?? 0) });
  return Object.freeze({ tier, entries, target, sums: Object.freeze({ page: sum('page'), gpu: sum('gpu') }) });
}
