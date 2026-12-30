/**
 * The model's limits and id syntax, gathered for the packages that check the
 * same bounds outside the model (commands, the editor, the protocol, the
 * importer, the backend, the physics ports, the game host).
 *
 * Each value is defined once, next to the rule that uses it, and only
 * re-exported here, so a limit changes (or goes) in one place. This module is
 * also the `@thirdlight/project-model/limits` subpath: plain constants, so
 * packages that may otherwise import project-model types only can read them.
 */

// The error message bound (the session layer clips with it too).
export { MESSAGE_LIMIT, clipMessage } from './errors';
export { ID_RE, MAX_ENTITY_DEPTH, MAX_LEN, MAX_REVISION, NAME_MAX, NAME_MIN } from './validate';
export * from './content-limits';
// A play's network link conditions (Play and playtest options).
export { NET_LINK_BANDWIDTH_MIN, NET_LINK_DELAY_MAX_MS, NET_LINK_DISCONNECT_MAX_S, netLinkConditionsOf } from './net-link';
export { NET_SOURCE_RECORDING_MAX_BYTES, netSourcesOf, type NetEndpointSource } from './net-sources';
// A recording file's header and frames (the backend reads recordings as playtest input and network sources).
export { recordingFileParts } from './recording-file';
// The simulation's step rate (default and choices).
export { DEFAULT_FIXED_STEP_HZ, FIXED_STEP_HZ_CHOICES } from './content-settings';
// The asset kinds (the editor's asset lists and pickers name them).
export { ASSET_KINDS } from './descriptor-types';
// The file extensions an import takes, by kind (the editor's drop check and file picker).
export { IMPORT_EXTENSIONS, importKindOf } from './descriptor-types';
// The resource kinds (the project window's search and kind menu name them).
export { RESOURCE_KIND_TABLE } from './loadable';
export { GROUND_NORMAL_TOLERANCE, MAX_COLLISION_LAYERS } from './components';
export { MAX_EMISSIVE_INTENSITY, MAX_INTENSITY, MIN_DIRECTION_NORM } from './scene-v3';
export { SCENE_OBJECT_BUDGET_BYTES } from './scene-memory';
// A fog body's patch size (the Inspector's fog body card checks it).
export { FOG_BODY_PATCH_METRES_DEFAULT, FOG_BODY_PATCH_METRES_MAX, FOG_BODY_PATCH_METRES_MIN } from './fog-body';
export { MAX_INSTANCES, SCENE_LIMITS_V3 } from './types-v3';
// The animation role keys and the built-in surface rows (the importer, the protocol and the editor name them).
export { ANIMATION_ROLE_KEYS, SURFACE_PRESET_NAMES, SURFACE_PRESETS } from './types-v3';
export { EVENT_CUE_LIMITS } from './event-cues';
// The virtual cameras' occlusion modes, defaults and ranges (the MCP docs name them).
export { CAMERA_EXPOSURE_METERING, CAMERA_OCCLUSION_MODES, FIRST_PERSON_PITCH_DEFAULTS, VIRTUAL_CAMERA_DEFAULTS, VIRTUAL_CAMERA_LIMITS } from './cameras';
export { MODE_LIMITS } from './modes';
export { MATCH_BLEND, MAX_ANIMATOR_LAYERS, MAX_MATCH_CLIPS } from './animator';
export { MATERIAL_DATA_MAX } from './material-graph-kinds';
export { drivingField, isLookBinding, isLookSwitch, isPadBinding, PROJECT_SAVE_FORMAT, SAVE_LIMITS, SAVE_SECTIONS, SCRIPT_SAVE_LIMITS, SETTINGS_ENGINE_BINDINGS, SETTINGS_PAD_BINDINGS } from './save-schema';
// Loose objects, people and animals, and what pushes them (the MCP docs name the defaults).
export { ANIMATION_RANGE_DEFAULT, ANIMATION_RANGE_MAX, ANIMATION_RANGE_MIN } from './animation-range';
export { BUMP_RANGE_DEFAULT, BUMP_RANGE_MAX, BUMP_RANGE_MIN } from './bump-range';
export { CHARACTER_BODY_DEFAULTS, CHARACTER_BODY_LIMITS } from './character-body';
export { WALKER_DEFAULTS, WALKER_LIMITS } from './walker';
export { SENSES_DEFAULTS, SENSES_LIMITS } from './senses';
export { DEFAULT_CONTROLLER_PUSH } from './controller-push';
export { PHYSICS_BODY_DEFAULTS, PHYSICS_BODY_TURNS } from './physics-body';
// The graphics settings: the table Project Settings → Quality shows, and the choices of a button that sets one.
export { editLevelGraphics, GRAPHICS_GROUPS, GRAPHICS_LEVEL_FIELDS, GRAPHICS_SETTING_KEYS, GRAPHICS_SETTINGS, graphicsBaseOf, graphicsSetting, graphicsText, graphicsValue, graphicsValueName, graphicsValueOf, isGraphicsSetting, levelSetsGraphics, levelWithOwnScaling, sameGraphicsValue } from './graphics-settings';
export { AMBIENT_OCCLUSION_DEFAULT, AMBIENT_OCCLUSION_KINDS, AMBIENT_OCCLUSION_NEW_PROJECT, OCCLUSION_CULLING_DEFAULT, OCCLUSION_CULLING_MODES, OCCLUSION_CULLING_SETTING_VALUES, RENDER_SCALE_MAX, RENDER_SCALE_MIN, renderSettingsOf, type RenderSettings } from './render-settings';
export { ENVIRONMENT_PRESET_LIMITS } from './environment-presets';
export { DEFAULT_LIGHTING_TIER, LIGHTING_TIERS, lightingTierValues, DEFAULT_CONTACT_SHADOWS, DEFAULT_QUALITY_LEVELS, DEFAULT_REFLECTIONS, REFLECTION_QUALITIES, VOXEL_LIGHT_MODES, VOXEL_BAKED_LIGHT_MODES, DEFAULT_SURFACE_CACHE_MIB, SAVED_SURFACE_CACHE_MIB, MSAA_SAMPLE_COUNTS, PIXEL_RATIO_CAP_MAX, PIXEL_RATIO_CAP_MIN, memoryBudgetBytes, MEMORY_SCALE_MAX, QUALITY_AUTOMATIC, QUALITY_LEVEL_ID_RE, qualityLevelsOf, DEFAULT_SHADOW_ATLAS, SHADOW_ATLAS_SIZES, SHADOW_MAP_SIZES, SURFACE_CACHE_MIB_MAX, SURFACE_CACHE_MIB_MIN, DEFAULT_SURFACE_LIGHT_MS, SURFACE_LIGHT_MS_MAX, SURFACE_LIGHT_MS_MIN, VOXEL_RING_SCALE_MAX, VOXEL_RING_SCALE_MIN, VOXEL_TEXEL_DENSITIES } from './quality-levels';
export { FRAME_RATE_CAPS } from './frame-rate-cap';
export { MAX_TRANSITION_FADE, MAX_TRANSITION_UNLOADS } from './blocks';
export { INPUT_ACTIONS_BOUND, INPUT_SETTINGS_MAX_BYTES, MAX_INPUT_BINDINGS, PAD_STYLES } from './input';
export { MATERIAL_LAYER_NAME_MAX, MATERIAL_SLOT_ALL, MAX_FOG_VOLUMES, MAX_MATERIAL_INSTANCE_DEPTH, SKY_CLOUD_DEFAULTS, SKY_CLOUD_TIME_MAX, SKY_ROTATION_MAX, WET_ALBEDO_SCALE, WET_ROUGHNESS } from './materials';
export { AREA_LIGHT_DEFAULTS, AREA_LIGHT_SHAPES, AREA_LIGHT_SIZE_MAX } from './area-lights';
// Kits: the standard piece slots and where their pieces stand (the kit editor lists them), a kit's bounds and slot
// names, the worst of a piece's checks; the block layer's default cell (what a piece is sized against).
export { KIT_LIMITS, VOXEL_KIT_FORMAT, VOXEL_KIT_LIMITS } from './voxel-kit';
export { DRESSING_CLASSES, DRESSING_FORMAT, DRESSING_LIMITS } from './dressing';
export { BIOME_FORMAT, BIOME_LIMITS, BIOME_REFUSED_CONDITIONS } from './biome';
export { SPRITE_COMPONENT_LIMITS, SPRITE_DEFAULTS, SPRITE_FACINGS, SPRITE_LOOK_FIELDS, SPRITE_TURNS } from './sprite';
export { SPRITE_DIRECTION_SETS, SPRITE_DIRECTIONS, SPRITE_LIMITS, SPRITE_SHEET_FORMAT } from './sprite-sheet';
// The material model's ranges and the engine's physical profiles.
export { ENGINE_MATERIAL_PROFILES, PHYSICAL_DEFAULTS, PHYSICAL_LIMITS } from './material-profiles';
export { DAMAGE_EDGES, VOXEL_DAMAGE_LIMITS } from './voxel-damage';
export { VOXEL_MATERIAL_LIMITS, VOXEL_MATERIAL_USES } from './voxel-materials';
export { LIGHT_LAYER_COUNT, LIGHT_LAYERS_ALL, MAX_LIGHT_LAYER_NAME, lightLayerLabel } from './light-layers';
export { DECAL_CELL_BUDGET, DECAL_LAYER_COUNT, DECAL_LAYERS_ALL, DECAL_LIMITS, DECAL_TRANSIENT_BUDGET, DECAL_TRANSIENT_FADE_SECONDS } from './decals';
export { DECAL_PAGE_ENCODINGS, DECAL_PAGE_LIMITS, DECAL_PAGE_SETS, decalPageArrays } from './decal-pages';
export { PATH_PAINT_CELL, PATH_PAINT_SIDES, VERTEX_PAINT_BYTES, VERTEX_PAINT_LIMITS } from './vertex-paint';
export { VERTEX_PAINT_BRUSH_LIMITS } from './vertex-paint-stroke';
export { PATH_PAINT_REACH } from './vertex-paint-paths';
export { LOCAL_LIGHT_MODES, MATERIAL_LOCAL_LIGHT_MODES } from './local-lights';
export { COLLIDER_3D_LIMITS, CONVEX_TOL, MAX_COLLIDER_EXTENT, MAX_POLYGON_VERTICES, MIN_POLYGON_AREA } from './components';
// The audio load-type defaults and the browser-support rules (pure data rules the editor applies too).
export { AUDIO_DECODE_ON_LOAD_BELOW_MS, AUDIO_FORMATS, AUDIO_LOAD_TYPES, AUDIO_PIPELINE_NAME, AUDIO_PIPELINE_VERSION, AUDIO_STREAM_ABOVE_MS, audioLoadOf, audioPlaybackGaps, audioSummaryOf, defaultAudioLoadType } from './audio-assets';
export { TEXTURE_BUDGET_DEFAULT_MB, TEXTURE_BUDGET_MAX_MB, TEXTURE_BUDGET_MIN_MB, TEXTURE_STREAM_TAIL_PX, TEXTURE_STREAMING_DEFAULT_ABOVE_PX, textureBudgetBoundOf, textureBudgetBytesOf, textureHasStreamableChain, textureStreamingOf } from './texture-streaming';
export { INSTANCE_DENSITY_END_DEFAULT, INSTANCE_DENSITY_MIN_DEFAULT, INSTANCE_DENSITY_MIN_NEW, INSTANCE_DENSITY_START_DEFAULT, LOD_BIAS_DEFAULT, LOD_BIAS_MAX, LOD_BIAS_MIN, LOD_ERROR_EXTRA, LOD_ERROR_SCREEN, LOD_HYSTERESIS_DEFAULT, LOD_HYSTERESIS_MAX, LOD_SCREEN_SIZES_DEFAULT, MESH_LOD_RATIOS_DEFAULT, MODEL_LOD_LEAST_TRIANGLES, MODEL_LOD_RATIOS, lodTuningOf } from './model-lod';
// The settings group the editor shows with the quality (Project Settings → Quality).
export { RENDERING_SETTINGS_GROUP, extractTexturesEverywhere } from './content-settings';
export { RUNTIME_CONTENT_MANIFEST_MAX_BYTES } from './manifest';
export { MANIFEST_CONTENT_FILE_MAX_BYTES } from './manifest-v2';
export { MAX_TAGS, INSTANCE_FLOATS } from './types-v3';
export { TRIM_DATA_GLTF_ATTRIBUTE } from './trim-sheet';
export { BEHAVIOR_GRAPH_LIMITS } from './behavior-graph-nodes';
export { EFFECT_LIMITS } from './effects';
export { GRAPH_LIMITS } from './graph';
export { PAINT_BRUSH_LIMITS } from './paint-brush';
export { SCRIPT_LIBRARY_LIMITS } from './script-libraries';
export { TIMELINE_LIMITS, TIMELINE_TARGET_TRACKS } from './timelines';
export { UI_INPUT_KEY_CODES, UI_INPUT_MAX_CHARS, UI_INPUT_MAX_KEYS, UI_LIMITS } from './ui-documents';
export { MAX_LIGHTMAP_ATLASES, MAX_LIGHTMAP_ENTRIES } from './lighting';
export { DIALOGUE_LIMITS } from './dialogue';
export { INPUT_PAD_SLOTS, PAD_BINDING_KINDS, PAD_BUTTON_NAMES, SWIPE_DIRECTIONS, UNIT_BINDING_KINDS } from './input';
// The players of a game (the Players panel and the MCP docs name the bounds).
export { completeRosterEntry, localJoin, MAX_PLAYER_NAME, MAX_ROSTER_ENTRIES, startingRoster, type RosterEntry, type RosterJoinEntry } from './roster';
export { isPlayerSlot, MAX_LOCAL_PLAYERS, MAX_PLAYERS, PLAYER_ARRIVE_PLACES, PLAYER_JOIN_WAYS, PLAYER_UNPLAYED_WAYS, resolvePlayers } from './players';
export { DYNAMIC_SCREEN_LIMITS, FOUR_PLAYER_LAYOUTS, PLAYER_SCREEN_DEFAULTS, PLAYER_SCREEN_MODES, SCREEN_LINE_MAX_PX, THREE_PLAYER_LAYOUTS, TWO_PLAYER_LAYOUTS, screenPartsOf, type ScreenPart } from './player-screens';
// Online play (the Online play panel and the MCP docs name the bounds).
export { GAME_OPTION_TYPES, ONLINE_DEFAULTS, ONLINE_LIMITS } from './online';
export { SHARING_WAYS } from './sharing';
export { GRAPH_CURVE_LIMITS } from './graph';
export { INSTANCE_BRUSH_LIMITS, INSTANCE_BRUSH_REACH } from './instance-brush';
// The deprecated UI engine actions and what replaces them (the editor marks them).
export { UI_DEPRECATED_ENGINE_ACTIONS } from './ui-documents';
// The engine actions, the shell screens an `open` action names and the save slots a load/save action names (the UI document editor offers them).
export { UI_ENGINE_ACTIONS, UI_SAVE_SLOTS } from './ui-documents';
export { SHELL_SCREENS } from './shell';
export { SEE_THROUGH_DEFAULTS, SEE_THROUGH_LIMITS, SEE_THROUGH_OCCLUDERS, SEE_THROUGH_SETTING_KEYS, SEE_THROUGH_SUBJECTS, seeThroughSettingsOfProject } from './see-through';
// The skins a model file may hold, the joints a skin may have, and the joint names a part is refused with.
export { MODEL_MAX_SKINS, MODEL_MAX_SKIN_JOINTS, PARTS_MAX_SLOTS, SKIN_JOINT_NAME_MAX } from './parts';
