/**
 * The project settings registry: every settings key with its type, default,
 * bounds and editor labels, the resolvers hosts read, and settings validation.
 */

import {
  fieldType,
  fieldValue,
  isPlainObject,
  pointerSegment,
  withFound,
} from './validate';
import type { ModelErrorV2 } from './errors';
import type { SettingsMap } from './types-v2';
import type { SceneEnvironment } from './materials';
import { PROPERTY_KEY_RE } from './components';
import { AUDIO_VOICE_CAP, AUDIO_VOICES_DEFAULT } from './content-limits';
import { limitsError, sortedKeys } from './content-helpers';
import { TEXTURE_BUDGET_MAX_MB, TEXTURE_BUDGET_MIN_MB } from './texture-streaming';
import { VOXEL_WORKERS_CAP } from '@thirdlight/voxel';
import { VOXEL_PIECE_SEED_KEY, VOXEL_PIECE_SEED_MAX, VOXEL_WORKERS_KEY } from './voxel-world';
import { INSTANCE_CHUNK_METERS, LOD_BIAS_DEFAULT, LOD_BIAS_MAX, LOD_BIAS_MIN, LOD_HYSTERESIS_DEFAULT, LOD_HYSTERESIS_MAX, MAX_INSTANCE_CHUNK_SIZE } from './model-lod';
import { VIEW_LENS_DEFAULTS, VIRTUAL_CAMERA_LIMITS } from './cameras';
import { FRAME_RATE_CAPS } from './frame-rate-cap';
import { ANIMATION_RANGE_DEFAULT, ANIMATION_RANGE_KEY, ANIMATION_RANGE_MAX, ANIMATION_RANGE_MIN } from './animation-range';
import { BUMP_RANGE_DEFAULT, BUMP_RANGE_KEY, BUMP_RANGE_MAX, BUMP_RANGE_MIN } from './bump-range';
import { SEE_THROUGH_DEFAULTS, SEE_THROUGH_LIMITS, SEE_THROUGH_SETTING_KEYS } from './see-through';
import { AMBIENT_OCCLUSION_DEFAULT, AMBIENT_OCCLUSION_NEW_PROJECT, AMBIENT_OCCLUSION_SETTING_VALUES, ambientOcclusionSettingValue, OCCLUSION_CULLING_DEFAULT, OCCLUSION_CULLING_SETTING_VALUES, occlusionCullingSettingValue, RENDER_SCALE_DEFAULT, RENDER_SCALE_MAX, RENDER_SCALE_MIN } from './render-settings';

// ---- settings registry ------------------------------------------


/**
 * The simulation's step rate when a project sets none (`fixed_step_hz`), and
 * the rates it may choose. 120 Hz: two steps per 60 Hz display frame (smooth
 * on common displays, cheap for any 2D scene); 60 halves the cost, 240 halves
 * the step for fast motion. The runtime, the physics ports, the game page,
 * the worker and the exporter all read these.
 */
export const DEFAULT_FIXED_STEP_HZ = 120;
export const FIXED_STEP_HZ_CHOICES: readonly number[] = Object.freeze([60, 120, 240]);

/** A project's step rate: its `fixed_step_hz`, else the default. */
export function fixedStepHzOf(settings: { readonly fixed_step_hz?: number } | undefined): number {
  return settings?.fixed_step_hz ?? DEFAULT_FIXED_STEP_HZ;
}

/**
 * Frames a second a game runs while its page is hidden (another tab, the
 * window minimised; `hidden_step_hz`): the browser stops drawing it, but an
 * online game must keep reading its connection and answering the server.
 * Each such frame catches up the game time since the last one, so the game
 * and its keep-alives keep pace with real time; on return the drawn frames'
 * usual bound applies, so nothing is played out in a burst. The range ends at
 * 30 (above that, hiding saves little).
 */
export const DEFAULT_HIDDEN_STEP_HZ = 2;
export const HIDDEN_STEP_HZ_MIN = 1;
export const HIDDEN_STEP_HZ_MAX = 30;

/** A project's hidden-page frame rate: its `hidden_step_hz`, else the default. */
export function hiddenStepHzOf(settings: unknown): number {
  const v = isPlainObject(settings) ? settings['hidden_step_hz'] : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v >= HIDDEN_STEP_HZ_MIN && v <= HIDDEN_STEP_HZ_MAX ? v : DEFAULT_HIDDEN_STEP_HZ;
}

export interface SettingsKeySpec {
  key: string;
  type: 'number';
  /** The value the engine uses where the project sets none (absent: the engine works it out, e.g. from the machine). */
  default?: number;
  min?: number;
  max?: number;
  minExclusive?: boolean;
  maxExclusive?: boolean;
  unit: string;
  /** Whole numbers only. */
  integer?: boolean;
  /** Exactly one of these values. */
  values?: readonly number[];
  /** Display text for each of `values` (same order), e.g. a backend name. */
  valueLabels?: readonly string[];
  /**
   * Values an older project may hold that stay valid (the engine
   * reads them as documented next to the setting) but are no longer offered.
   */
  legacyValues?: readonly number[];
  /**
   * An engine setting resolved only when the project sets it
   * (absent: the engine uses `default`), so a project that never sets it
   * keeps its exact resolved settings, manifest and digests.
   */
  optional?: boolean;
  /** The editor's increment (absent: 0.1, or 1 for whole numbers). */
  step?: number;
  /**
   * Read by nothing (a retired system's setting): a project that set it keeps
   * it and it validates as before, but neither Project Settings nor the
   * reference offers it.
   */
  retired?: true;
  /** Display text and Inspector group. */
  label?: string;
  tooltip?: string;
  group?: string;
}

/**
 * The settings group that draws the game (renderer, depth, instance chunks,
 * texture budget): the editor shows it with the quality, apart from gameplay.
 */
export const RENDERING_SETTINGS_GROUP = 'Rendering';

/** The six-key gameplay settings registry (a fixed table). */
export const M2_SETTINGS_KEYS: readonly SettingsKeySpec[] = [
  // Reasons (these six are always resolved into the manifest, so they
  // stay the recorded contract values): gravity 2 g — the snappy fall most action
  // games use (1 g feels floaty); a 4 m/s run — an adult's jog; a 7 m/s jump —
  // 1.25 m high at 2 g, clearing obstacles up to chest height of the default
  // 1.8 m character; falls capped at 30 m/s (keeps landings catchable); climbs
  // slopes up to 45° (a steep ramp or hillside), slides on slopes from 30°.
  { key: 'gravity_y', type: 'number', default: -19.62, min: -100, max: -1, unit: 'm/s^2' },
  { key: 'run_speed', type: 'number', default: 4, min: 0, minExclusive: true, max: 50, unit: 'm/s' },
  { key: 'jump_velocity', type: 'number', default: 7, min: 0, max: 50, unit: 'm/s' },
  { key: 'max_fall_speed', type: 'number', default: -30, min: -100, max: 0, maxExclusive: true, unit: 'm/s' },
  { key: 'max_slope_climb_deg', type: 'number', default: 45, min: 0, max: 89.9, unit: 'degrees' },
  { key: 'min_slope_slide_deg', type: 'number', default: 30, min: 0, max: 89.9, unit: 'degrees' },
  // Engine settings (optional: resolved only when set). Defaults
  // are the values every project ran with before they became data.
  { key: 'fixed_step_hz', type: 'number', default: DEFAULT_FIXED_STEP_HZ, values: FIXED_STEP_HZ_CHOICES, integer: true, unit: 'Hz', optional: true, group: 'Engine', label: 'Fixed step', tooltip: 'Simulation steps per second (60, 120 or 240). Timings in seconds keep their length; replays are recorded at one rate.' },
  // How far from a player people and loose objects still bump into each other (bump-range.ts, where the reason is).
  { key: BUMP_RANGE_KEY, type: 'number', default: BUMP_RANGE_DEFAULT, min: BUMP_RANGE_MIN, max: BUMP_RANGE_MAX, step: 5, unit: 'm', optional: true, group: 'Physics', label: 'Bumping range', tooltip: 'How far from a player or a camera (metres along the ground) people, animals and loose objects still push each other. Farther away people walk through each other, an object that rolls on and on comes to a stop after a while, and neither costs anything, so a level can hold thousands of them. Raise it for a game that looks closely at what is far away (a telescope, a map from above).' },
  { key: 'audio_voices', type: 'number', default: AUDIO_VOICES_DEFAULT, min: 1, max: AUDIO_VOICE_CAP, integer: true, unit: 'voices', optional: true, group: 'Audio', label: 'Sound voices', tooltip: `How many sound effects play at once (the loudest, when there are more; at most ${AUDIO_VOICE_CAP}).` },
  { key: 'audio_muffling', type: 'number', default: 1, min: 0, max: 1, step: 0.05, unit: '', optional: true, group: 'Audio', label: 'Muffling by walls', tooltip: 'How much walls and closed doors between a sound and the listener muffle it (0: not at all, as in a game seen from above).' },
  { key: 'audio_echo', type: 'number', default: 1, min: 0, max: 1, step: 0.05, unit: '', optional: true, group: 'Audio', label: 'Room echo', tooltip: 'How strongly the place the listener is in echoes (0: not at all).' },
  // 1 s: a gentle crossfade between two music tracks.
  { key: 'music_fade_s', type: 'number', default: 1, min: 0, max: 10, unit: 's', optional: true, group: 'Audio', label: 'Music fade', tooltip: 'Seconds a music change crossfades (0: cut).' },
  // 0.2 s: a quick blend between two animation roles (idle, run, airborne).
  { key: 'animation_crossfade_s', type: 'number', default: 0.2, min: 0, max: 2, unit: 's', optional: true, group: 'Animation', label: 'Animation blend', tooltip: 'Seconds a model blends between its idle, run and airborne animations (animator transitions set their own).' },
  // How far from a player animators run in every step (animation-range.ts, where the reason is).
  { key: ANIMATION_RANGE_KEY, type: 'number', default: ANIMATION_RANGE_DEFAULT, min: ANIMATION_RANGE_MIN, max: ANIMATION_RANGE_MAX, step: 5, unit: 'm', optional: true, group: 'Animation', label: 'Animation range', tooltip: 'How far from a player or a camera (metres along the ground) animators run in every step. Farther away they run a few times a second and their clips play on smoothly in between: what somebody there does next begins up to a quarter of a second later, and they cost next to nothing, so a level can hold thousands of them. It is meant for somebody the size of a person; what is larger has a longer range in proportion. Raise it for a game that looks closely at what is far away (a scope, a telescope).' },
  // The renderer backend of Play, the export and the Scene view
  // (three-adapter RENDER_BACKEND_SETTING_VALUES). 1, auto — WebGPU
  // where the browser can start it, else WebGL 2: every browser with WebGL 2
  // draws and the faster API is used where it exists. 0 was the archived WebGL
  // renderer ("legacy"): still valid in an older project, read as auto.
  { key: 'render_backend', type: 'number', default: 1, values: [1, 2, 3], legacyValues: [0], valueLabels: ['Auto (WebGPU, else WebGL 2)', 'WebGPU', 'WebGL 2'], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Renderer', tooltip: 'Which backend draws the game and the Scene view: WebGPU where the browser has it (else WebGL 2), WebGPU, or WebGL 2. WebGPU needs https or localhost. A page URL flag ?renderer=auto|webgpu|webgl2 overrides it.' },
  // Where the game's simulation runs (game-host SIM_THREAD_SETTING_VALUES).
  // 1, a worker: runtime, physics and scripts run off the page's main thread, so
  // a long step never delays a frame or an input event — every genre gains and
  // none needs the page thread; the page falls back to it where the browser
  // cannot start a worker. Results are the same either way (determinism).
  { key: 'sim_thread', type: 'number', default: 1, values: [1, 2], valueLabels: ['Worker (off the main thread)', 'Main thread'], integer: true, unit: '', optional: true, group: 'Engine', label: 'Simulation thread', tooltip: 'Where the game simulation (physics, gameplay, scripts) runs in Play and the export: a worker (the page thread only draws and reads input) or the page\'s main thread. Results are identical. A page URL flag ?threads=off|on overrides it.' },
  // The seed of the scripts' ctx.random (every stream mixes it with the
  // script, object and stream name). 0: any fixed value keeps runs and replays
  // repeatable; a game changes it to reshuffle every random choice at once.
  // The in-game debug console in an exported game (Play always has
  // it). 0, off: a release build must never ship a console by accident; a
  // test or playtest build turns it on.
  { key: 'debug_console', type: 'number', default: 0, values: [0, 1], valueLabels: ['Off', 'On'], integer: true, unit: '', optional: true, group: 'Engine', label: 'Debug console in export', tooltip: 'Whether an exported game has the debug console (the ` key: the project\'s debug commands). Play always has it. Leave it off for a release build.' },
  { key: 'random_seed', type: 'number', default: 0, min: 0, max: 4294967295, integer: true, unit: '', optional: true, group: 'Engine', label: 'Random seed', tooltip: 'The seed of the scripts\' random numbers (ctx.random) and of animators\' random start times: the same seed gives the same numbers in every run, replay and export; change it to get a different, still repeatable, sequence (0 to 4294967295).' },
  // The depth buffer's precision (three-adapter DEPTH_BUFFER_SETTING_VALUES).
  // 1, standard: what every project drew with before; a level of any genre at
  // the usual near/far planes needs nothing else. Logarithmic or reversed-Z keep
  // near geometry sharp while far vistas (kilometres out) still sort — a
  // choice of the game (they cost a little: logarithmic writes depth per pixel,
  // reversed-Z needs WebGPU or WebGL 2's EXT_clip_control and falls back to
  // standard without it).
  { key: 'depth_buffer', type: 'number', default: 1, values: [1, 2, 3], valueLabels: ['Standard', 'Logarithmic (far vistas)', 'Reversed Z (far vistas)'], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Depth precision', tooltip: 'How depth is stored: standard, logarithmic or reversed Z. The last two keep close objects sharp while scenery kilometres away still draws in the right order (pair with a large camera far plane). Reversed Z needs WebGPU or a WebGL 2 browser with EXT_clip_control (else standard).' },
  // How audio sources are heard. 0, automatic: a game that starts in a side
  // view (a start scene with a default plane) keeps the distance model along
  // the plane (louder as the player comes near, no panning); a free one gets
  // a panner per source with the listener on the active camera. 1 and 2
  // force one or the other (a side-view game may want stereo panning).
  // The size (m) of an instance set's spatial chunks, each culled on its own
  // (a set's own chunkSize overrides it; no block of copies spans two chunks,
  // and each block draws one level of detail unless the set asks for a level
  // per copy).
  { key: 'instance_chunk_m', type: 'number', default: INSTANCE_CHUNK_METERS, min: 1, max: MAX_INSTANCE_CHUNK_SIZE, unit: 'm', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Instance chunk size', tooltip: 'Instance sets are culled in square chunks of about this size (m), each hidden when out of view. Smaller: finer culling (the draws stay one per mesh and level). A set can set its own.' },
  { key: 'audio_spatial', type: 'number', default: 0, values: [0, 1, 2], valueLabels: ['Automatic (side view: by distance to the player, else panned)', 'By distance to the player (X)', 'Panned (listener on the camera)'], integer: true, unit: '', optional: true, group: 'Engine', label: 'Audio sources', tooltip: 'How audio sources are heard: by their X distance to the player (the side-view default, no panning) or through a panner with the listener on the active camera (the default otherwise: left/right panning and each source\'s distance model). Script sounds with a position are always panned.' },
  // An upper bound on the texture budget of Play and the export (MiB): absent, the budget is the machine's (the
  // floor TEXTURE_BUDGET_DEFAULT_MB scaled by its memory, quality-levels.ts memoryScale); set, the smaller of the two.
  // No default: an absent value is the machine's, not a number.
  { key: 'texture_budget_mb', type: 'number', min: TEXTURE_BUDGET_MIN_MB, max: TEXTURE_BUDGET_MAX_MB, integer: true, unit: 'MiB', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Texture budget', tooltip: 'An upper bound on the GPU memory (MiB) for textures in Play and the export: the budget follows the machine (512 MiB on the smallest, more where it reports more memory) and never passes this. Streamed textures (large KTX2 textures; per texture in its import settings) load the detail their size on screen needs inside it; when it is full, the least-needed detail is dropped first.' },
  // The default lens of every virtual camera that sets none (cameras.ts VIEW_LENS_DEFAULTS, where the reasons are;
  // the ranges are a virtual camera's own lens limits).
  { key: 'camera_fov_deg', type: 'number', default: VIEW_LENS_DEFAULTS.fovY, min: VIRTUAL_CAMERA_LIMITS.fovY.min, max: VIRTUAL_CAMERA_LIMITS.fovY.max, unit: 'deg', optional: true, group: 'Camera', label: 'Field of view', tooltip: 'The vertical field of view of every camera that does not set its own (and of the view while no camera is live).' },
  { key: 'camera_near_m', type: 'number', default: VIEW_LENS_DEFAULTS.near, min: VIRTUAL_CAMERA_LIMITS.near.min, max: VIRTUAL_CAMERA_LIMITS.near.max, unit: 'm', optional: true, group: 'Camera', label: 'Near plane', tooltip: 'Nothing closer than this is drawn, for every camera that does not set its own near plane.' },
  { key: 'camera_far_m', type: 'number', default: VIEW_LENS_DEFAULTS.far, min: VIRTUAL_CAMERA_LIMITS.far.min, max: VIRTUAL_CAMERA_LIMITS.far.max, unit: 'm', optional: true, group: 'Camera', label: 'Far plane', tooltip: 'Nothing farther than this is drawn, for every camera that does not set its own far plane (beyond the near plane). Where a voxel world draws, the far plane is at least the detailed ground\'s reach (and its far field draws past it).' },
  // Which models' images are taken out into KTX2 texture assets ("extract
  // textures"). 0: a new import extracts unless asked not to, an older model
  // keeps its images until re-imported with the setting (no silent change to a
  // project on open). 1: every model, older imports included — the backend
  // extracts each GLB still holding images where its file is, and Problems
  // lists what is left (Godot extracts on import; Unity reimports when an
  // importer default changes).
  { key: 'import_extract_textures', type: 'number', default: 0, values: [0, 1], valueLabels: ['New models', 'Every model (older imports too)'], integer: true, unit: '', optional: true, group: 'Import', label: 'Extract model textures', tooltip: 'Which models have the images inside their files taken out into compressed (KTX2) texture assets they share: new imports only, or every model — older imports are then extracted where their GLB file is, and Problems lists any model still holding images.' },
  // How block-layer cells were stored (0 JSON text, 1 compressed binary chunk files). Block layers are a retired
  // format (retired-formats.ts RETIRED_SETTINGS): a project that has the setting keeps it as stored, the store
  // keeps each scene's chunk files in the form they are in, and no command sets it.
  { key: 'block_chunk_storage', type: 'number', default: 0, values: [0, 1], valueLabels: ['JSON text', 'Binary'], integer: true, unit: '', optional: true, retired: true, group: 'Project files', label: 'Block chunk files', tooltip: 'Retired with block layers: kept in the project, read by nothing.' },
  // The built-in stats overlay (game-host stats-overlay.ts): engine UI a game
  // opts into, so 0 (none, and no key) is the default; 1 shows it from the
  // start, 2 keeps it hidden until F3, in Play and the export alike.
  { key: 'stats_overlay', type: 'number', default: 0, values: [0, 1, 2], valueLabels: ['Off', 'Shown (F3 hides it)', 'Hidden until F3'], integer: true, unit: '', optional: true, group: 'Engine', label: 'Stats overlay', tooltip: 'A small box over the game with fps, frame, CPU and GPU times (average and worst), draw calls, triangles, texture memory against the budget, geometry, objects and the quality level, in Play and the export. F3 shows and hides it when on. Scripts read the same numbers in ctx.stats, UI documents in $flow.stats.' },
  // The most frames per second Play and the export draw (frame-rate-cap.ts): 0, none — the display's
  // rate, what every game drew at before; a game caps it to save a phone's battery (game time keeps its
  // fixed step either way), and a player's settings field or a script may change it while it runs.
  { key: 'hidden_step_hz', type: 'number', default: DEFAULT_HIDDEN_STEP_HZ, min: HIDDEN_STEP_HZ_MIN, max: HIDDEN_STEP_HZ_MAX, integer: true, unit: 'Hz', optional: true, group: 'Engine', label: 'Hidden page rate', tooltip: `Frames a second the game runs while its page is hidden (another tab, minimised): it draws nothing but keeps stepping and reading its network connections. Each hidden frame catches up the game time since the last one, so the game keeps pace with real time while hidden; on return nothing is played out in a burst (${HIDDEN_STEP_HZ_MIN} to ${HIDDEN_STEP_HZ_MAX}).` },
  { key: 'frame_rate_cap', type: 'number', default: 0, values: [0, ...FRAME_RATE_CAPS], valueLabels: ['None (the display\'s rate)', ...FRAME_RATE_CAPS.map((fps) => `${fps} fps`)], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Frame-rate cap', tooltip: 'The most frames per second Play and the export draw (none: the display\'s rate). Game time is unaffected: the simulation keeps its fixed step. A player\'s settings field bound to frameRateCap, the UI action setSetting frameRateCap and scripts (ctx.display.setFrameRateCap) change it while the game runs; a page URL flag ?frameRateCap=30|60|120|none overrides it.' },
  // Levels of detail (model-lod.ts, where the defaults' reasons are): a quality setting dividing every switch
  // point and cull size (2: each level kept to half the size), and the margin a level switches back by.
  { key: 'lod_bias', type: 'number', default: LOD_BIAS_DEFAULT, min: LOD_BIAS_MIN, max: LOD_BIAS_MAX, unit: '×', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'LOD bias', tooltip: 'Scales where every model switches to its coarser levels and stops being drawn: 2 keeps each level twice as far, 0.5 switches at half the distance (cheaper). Each model sets its own switch points in its import settings.' },
  { key: 'lod_hysteresis', type: 'number', default: LOD_HYSTERESIS_DEFAULT, min: 0, max: LOD_HYSTERESIS_MAX, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'LOD hysteresis', tooltip: 'A model switches back to its finer level only this share of the switch distance closer than where it switched, so one standing at a switch point does not flicker.' },
  // Ambient occlusion, render scale and dynamic resolution (render-settings.ts, where the reasons are). AO:
  // unset, GTAO (what every game drew before the setting, so none changes look); new projects are made with
  // SSAO (NEW_PROJECT_SETTINGS); drawn only where a scene's look turns it on.
  { key: 'ambient_occlusion', type: 'number', default: ambientOcclusionSettingValue(AMBIENT_OCCLUSION_DEFAULT), values: [...AMBIENT_OCCLUSION_SETTING_VALUES], valueLabels: ['Off', 'SSAO (fast, half resolution)', 'GTAO (quality)'], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Ambient occlusion', tooltip: 'The kind of ambient occlusion drawn where a scene\'s look turns it on (Post → Ambient occlusion). It darkens only the indirect light (ambient, sky and probe light) in creases and corners, never the sun or per-pixel lamps. SSAO is the fast one new projects start with; GTAO is darker and more exact, at about twice the cost, and what a project draws when it does not set this. A player\'s settings field bound to ambientOcclusion overrides it.' },
  { key: 'render_scale', type: 'number', default: RENDER_SCALE_DEFAULT, min: RENDER_SCALE_MIN, max: RENDER_SCALE_MAX, unit: '×', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Render scale', tooltip: 'The share of the screen\'s resolution Play and the export draw the 3D view at (0.5–1), upscaled to the screen with AMD FSR 1 (edge-adaptive upscaling and sharpening). 0.75 draws about half the pixels. The Scene view always draws at full resolution. A player\'s settings field bound to renderScale overrides it. No effect while sharp pixels are on.' },
  { key: 'dynamic_resolution', type: 'number', default: 0, values: [0, 1], valueLabels: ['Off', 'On'], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Dynamic resolution', tooltip: 'Lowers the render scale (down to 0.5) while the GPU takes longer than a frame (the frame-rate cap, else 60 fps) and raises it again, up to the render scale, when it has room. It changes slowly and waits longer after a change that did not hold, so it does not flicker. A player\'s settings field bound to dynamicResolution overrides it. No effect while sharp pixels are on.' },
  // Sharp pixels: off unless a game turns it on, so no project changes look or cost on an engine update. The cost in
  // the tooltip is the pixels' (a level's scale of 0.667 against full), not a measured time.
  { key: 'sharp_pixels', type: 'number', default: 0, values: [0, 1], valueLabels: ['Off', 'On'], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Sharp pixels', tooltip: 'Draws every pixel at every quality level, for sprites and pixel art: full render scale, no temporal anti-aliasing and no dynamic resolution, whatever the project, the level or the player sets for those, and on a scaled display (125 %, 150 %) a whole number of the display\'s own pixels for each one drawn. The edges of the 3D world stay smooth; sprites are left as drawn. Low and Medium then draw 2.25 times the pixels, so check the frame rate on the slowest machine the game is for. A player\'s settings field bound to sharpPixels overrides it.' },
  // Occlusion culling (render-settings.ts, where the reasons are): unset is auto, which culls nothing for now; on
  // is a project's choice (or a quality level's) once it measured a gain; off draws everything in view.
  { key: 'occlusion_culling', type: 'number', default: occlusionCullingSettingValue(OCCLUSION_CULLING_DEFAULT), values: [...OCCLUSION_CULLING_SETTING_VALUES], valueLabels: ['Off', 'Auto', 'On'], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'Occlusion culling', tooltip: 'Leaves out of the view what walls, hills and other solid objects hide (the picture stays the same). On: a depth pyramid on WebGPU; WebGL 2 culls nothing. Auto (unset): on only where a voxel far field draws; elsewhere turn it on where you measure a gain. Shadows always draw everything. A quality level may set its own; ?occlusion=off|hiz pins a path.' },
  // Retired with world streaming (retired-formats.ts RETIRED_SETTINGS): still a known key so a project that set it
  // opens and saves it back, but nothing reads it.
  { key: 'streaming_budget_mb', type: 'number', default: 768, min: 1, max: 65_536, integer: true, unit: 'MiB', optional: true, retired: true, group: RENDERING_SETTINGS_GROUP, label: 'Streaming budget', tooltip: 'Retired with world streaming (heightfield terrain and block layers): kept in the project, read by nothing.' },
  // Retired with generated architecture, which it shipped as meshes or parameters: still a known key so a project
  // that set it opens and saves it back, and setSettings still takes it, but nothing reads it.
  { key: 'architecture_ship_meshes', type: 'number', default: 0, values: [0, 1], valueLabels: ['Generate at load', 'Ship generated meshes'], integer: true, unit: '', optional: true, retired: true, group: 'Engine', label: 'Generated architecture', tooltip: 'Retired with generated architecture: kept in the project, read by nothing.' },
  // The voxel world's piece seed (voxel piece-table.ts): which of a kit slot's meshes each detail piece draws, and its
  // jitter, hash it with the piece's world position, so every scene of a project draws the same on every load; 0
  // (unset) is a seed like any other, so no project changes look when it is added.
  { key: VOXEL_PIECE_SEED_KEY, type: 'number', default: 0, min: 0, max: VOXEL_PIECE_SEED_MAX, integer: true, unit: '', optional: true, group: 'Engine', label: 'Voxel detail seed', tooltip: 'Which of a voxel kit slot\'s meshes each edge, corner and roof-edge piece draws, and how it is jittered, follow this number and the piece\'s place in the world: every scene draws the same on every load. Change it for another arrangement of the same kit meshes.' },
  // The most voxel workers a page of the game runs (voxel worker-budget.ts): unset, the engine's count from the
  // machine's threads (less three, at most the cap); a game lowers it to leave threads to its own work.
  { key: VOXEL_WORKERS_KEY, type: 'number', default: VOXEL_WORKERS_CAP, min: 1, max: VOXEL_WORKERS_CAP, integer: true, unit: '', optional: true, group: 'Engine', label: 'Voxel workers', tooltip: `The most background threads a page of the game uses to load and build its voxel worlds (Play and the export). Unset, the machine's threads less three, at most ${VOXEL_WORKERS_CAP}; this only lowers that, never raises it. The open worlds share them.` },
  // See-through (see-through.ts, where the defaults' reasons are): off unless a game turns it on, so no project
  // changes look on an engine update; the shape's numbers apply whenever it is on, here or from a script.
  { key: SEE_THROUGH_SETTING_KEYS.enabled, type: 'number', default: SEE_THROUGH_DEFAULTS.enabled ? 1 : 0, values: [0, 1], valueLabels: ['Off', 'On'], integer: true, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'See-through', tooltip: 'What stands between the camera and a subject (the camera\'s target, or the objects a script names with ctx.camera.setSeeThrough) thins to a dither in a soft circle round it, so rooms and paths behind walls stay readable. Only what stands between the camera and the subject fades (and only above half the subject\'s height over its feet): walls behind or beside it and floors never do. Each virtual camera chooses it with its Occlusion; On makes it the choice of the cameras that make none (and builds the mask at load). Objects opt out with their See-through field. Scripts turn it on and off while the game runs; a page URL flag ?seethrough=on|off overrides it.' },
  { key: SEE_THROUGH_SETTING_KEYS.radius, type: 'number', default: SEE_THROUGH_DEFAULTS.radius, min: SEE_THROUGH_LIMITS.radius.min, max: SEE_THROUGH_LIMITS.radius.max, step: 0.05, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'See-through radius', tooltip: 'The circle\'s radius as a share of the view\'s height (never smaller than covers the subject\'s body).' },
  { key: SEE_THROUGH_SETTING_KEYS.softness, type: 'number', default: SEE_THROUGH_DEFAULTS.softness, min: SEE_THROUGH_LIMITS.softness.min, max: SEE_THROUGH_LIMITS.softness.max, step: 0.05, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'See-through softness', tooltip: 'The share of the radius over which the circle\'s edge softens (0: a hard edge).' },
  { key: SEE_THROUGH_SETTING_KEYS.maxFade, type: 'number', default: SEE_THROUGH_DEFAULTS.maxFade, min: SEE_THROUGH_LIMITS.maxFade.min, max: SEE_THROUGH_LIMITS.maxFade.max, step: 0.05, unit: '', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'See-through max fade', tooltip: `How far what is in front thins at most (up to ${SEE_THROUGH_LIMITS.maxFade.max}): it stays a dither, never vanishes.` },
  { key: SEE_THROUGH_SETTING_KEYS.depthMargin, type: 'number', default: SEE_THROUGH_DEFAULTS.depthMargin, min: SEE_THROUGH_LIMITS.depthMargin.min, max: SEE_THROUGH_LIMITS.depthMargin.max, step: 0.05, unit: 'm', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'See-through depth margin', tooltip: 'Metres a placed model\'s surface must be nearer the camera than the subject\'s body, along its own view ray, to fade (a table the subject stands at stays solid); a voxel world\'s cells take none.' },
  { key: SEE_THROUGH_SETTING_KEYS.fadeTime, type: 'number', default: SEE_THROUGH_DEFAULTS.fadeTime, min: SEE_THROUGH_LIMITS.fadeTime.min, max: SEE_THROUGH_LIMITS.fadeTime.max, step: 0.05, unit: 's', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'See-through fade time', tooltip: 'Seconds the fade takes to ease in or out round a subject (0: at once).' },
  { key: SEE_THROUGH_SETTING_KEYS.padding, type: 'number', default: SEE_THROUGH_DEFAULTS.padding, min: SEE_THROUGH_LIMITS.padding.min, max: SEE_THROUGH_LIMITS.padding.max, step: 0.05, unit: 'm', optional: true, group: RENDERING_SETTINGS_GROUP, label: 'See-through padding', tooltip: 'Metres the space from the camera to the subject\'s body is widened by when the engine looks for what stands in front: a larger padding also fades pieces just beside that line.' },
];

/**
 * The settings a new project is made with (an empty one, or one from a
 * template, under the template's own): a setting whose default changed keeps
 * its old value for projects that do not set it, so an existing game never
 * changes look or behaviour on an engine update; new projects get the new
 * value written out.
 */
export const NEW_PROJECT_SETTINGS: Readonly<Record<string, number>> = Object.freeze({
  ambient_occlusion: ambientOcclusionSettingValue(AMBIENT_OCCLUSION_NEW_PROJECT),
});

/**
 * The look a new project's first scene is made with (an empty project's, and
 * a template's that sets none of its own): the physical sky — atmosphere and
 * a sun placed opposite the scene's directional light — so no new scene opens
 * on a black background. Its sky lighting is low because new scenes also have
 * a sun and fill light: at the sky's own default (1) the ground and characters
 * wash out and the sun's shadows fade. Only new scenes get this; a stored sky
 * without a value keeps the sky's default.
 */
export const NEW_PROJECT_ENVIRONMENT: Readonly<SceneEnvironment> = Object.freeze({ sky: Object.freeze({ environmentIntensity: 0.1, mode: 'procedural' as const }) });

/** The depth buffer the renderer uses (the `depth_buffer` setting; absent or unknown: standard). */
export function depthBufferOf(settings: unknown): 'standard' | 'logarithmic' | 'reversed' {
  const v = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>)['depth_buffer'] : undefined;
  return v === 2 ? 'logarithmic' : v === 3 ? 'reversed' : 'standard';
}

/**
 * How audio sources are heard (the `audio_spatial` setting):
 * 'legacy' (the distance to the player along the plane's right) or 'panner'
 * (a panner per source, the listener on the active camera). Absent or 0:
 * legacy when the game starts in a scene with a default plane (a side
 * view), else panner.
 */
export function audioSpatialOf(settings: unknown, startPlane: unknown = null): 'legacy' | 'panner' {
  const v = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>)['audio_spatial'] : undefined;
  if (v === 1) return 'legacy';
  if (v === 2) return 'panner';
  return startPlane !== null && startPlane !== undefined ? 'legacy' : 'panner';
}

/** Whether the project extracts every model's images, older imports included (`import_extract_textures` 1). */
export function extractTexturesEverywhere(settings: unknown): boolean {
  return typeof settings === 'object' && settings !== null && (settings as Record<string, unknown>)['import_extract_textures'] === 1;
}

/** How the editor writes block chunk files (`block_chunk_storage`; absent or 0: JSON text, 1: binary). */
export function blockChunkStorageOf(settings: unknown): 'json' | 'binary' {
  return typeof settings === 'object' && settings !== null && (settings as Record<string, unknown>)['block_chunk_storage'] === 1 ? 'binary' : 'json';
}

/** The project's instance-set chunk size (m) when it sets `instance_chunk_m`, else undefined (the engine default, 32 m). */
export function instanceChunkSizeOf(settings: unknown): number | undefined {
  const v = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>)['instance_chunk_m'] : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

const SETTINGS_BY_KEY = new Map(M2_SETTINGS_KEYS.map((s) => [s.key, s]));

function settingsValueError(path: string, spec: SettingsKeySpec, found: unknown): ModelErrorV2 {
  return withFound(
    {
      code: 'field_value',
      path,
      message: `setting "${spec.key}" must be a number within its declared range`,
      expected: spec.values !== undefined ? `one of ${spec.values.join(', ')}` : `${spec.integer === true ? 'integer' : spec.type} within the ${spec.key} range`,
    },
    found,
  );
}

export function validateSettings(settings: unknown, path: string, errors: ModelErrorV2[], registry = SETTINGS_BY_KEY): void {
  if (!isPlainObject(settings)) {
    errors.push(fieldType(path, settings, 'object'));
    return;
  }
  const keys = Object.keys(settings);
  // Every key must be the registry's, so its size is the bound (one less number kept by hand as settings are added).
  if (keys.length > registry.size) {
    errors.push(limitsError(path, 'settings_keys', keys.length, registry.size, `content.settings may declare at most ${registry.size} keys`));
  }
  for (const key of keys) {
    if (!PROPERTY_KEY_RE.test(key)) {
      errors.push(fieldValue(`${path}/${pointerSegment(key)}`, key, '^[a-z][a-z0-9_]{0,63}$', 'setting keys must match the declared key syntax'));
      continue;
    }
    const spec = registry.get(key);
    if (!spec) {
      errors.push(withFound({ code: 'setting_unknown', path: `${path}/${pointerSegment(key)}`, message: `setting "${key}" is not in the M2 settings registry`, expected: `one of: ${[...registry.keys()].join(', ')}` }, key));
      continue;
    }
    const value = settings[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(settingsValueError(`${path}/${pointerSegment(key)}`, spec, value));
      continue;
    }
    if (spec.min !== undefined && (spec.minExclusive ? value <= spec.min : value < spec.min)) {
      errors.push(settingsValueError(`${path}/${pointerSegment(key)}`, spec, value));
    } else if (spec.max !== undefined && (spec.maxExclusive ? value >= spec.max : value > spec.max)) {
      errors.push(settingsValueError(`${path}/${pointerSegment(key)}`, spec, value));
    } else if ((spec.integer === true && !Number.isInteger(value)) || (spec.values !== undefined && !spec.values.includes(value) && spec.legacyValues?.includes(value) !== true)) {
      errors.push(settingsValueError(`${path}/${pointerSegment(key)}`, spec, value));
    }
  }
  const climb = settings['max_slope_climb_deg'];
  const slide = settings['min_slope_slide_deg'];
  if (typeof climb === 'number' && typeof slide === 'number' && slide > climb) {
    errors.push(
      fieldValue(
        `${path}/min_slope_slide_deg`,
        slide,
        'min_slope_slide_deg <= max_slope_climb_deg',
        'min_slope_slide_deg must not exceed max_slope_climb_deg',
      ),
    );
  }
}

export function canonicalSettings(s: SettingsMap): SettingsMap {
  const out: SettingsMap = {};
  for (const k of sortedKeys(s as unknown as Record<string, unknown>)) {
    out[k] = (s as Record<string, SettingsMap[string]>)[k] as SettingsMap[string];
  }
  return out;
}
/** The project's steepest walkable slope in degrees (`max_slope_climb_deg`; absent: its default). */
export function maxSlopeClimbOf(settings: unknown): number {
  const v = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>)['max_slope_climb_deg'] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : (SETTINGS_BY_KEY.get('max_slope_climb_deg')!.default as number);
}
