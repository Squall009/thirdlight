/**
 * What each MCP tool does, in full, and the short description an agent sees
 * in `tools/list`.
 *
 * The full texts (`TOOL_DETAILS`) are the reference's MCP tools page
 * (tools/gen-reference.mjs reads them from here), so an agent reads them
 * with `tl_docs {topic: "tool.<name>"}` and people read the same page; the
 * descriptions stay short because every session loads them. Limits are
 * stated from their one definition, so the texts follow the build.
 */
import {
  CONTENT_ASSETS_LIMIT_DEFAULT,
  CONTENT_ASSETS_LIMIT_MAX,
  CONTENT_STAGE_MAX,
  GAME_OBSERVATION_MAX_BYTES,
  PLAY_DIAGNOSTICS_SECTIONS,
  INPUT_RELAY_MAX_BODY_BYTES,
  INPUT_RELAY_MAX_FRAMES,
  INPUT_RELAY_MAX_STEPS,
  INSTANCE_BUFFER_INLINE_MAX,
  PLAY_CONTENT_GRACE_SECONDS,
  PLAY_START_VARIABLES_MAX,
  PLAY_START_VARIABLE_MAX_CHARS,
  RELAY_MAX_UI_EDGES,
  RELAY_UI_EDGES,
  SCREENSHOT_DATA_URL_MAX,
  SCREENSHOT_MAX_WIDTH_MAX,
  SCREENSHOT_MAX_WIDTH_MIN,
  RESOURCE_CREATING_OPS,
} from '@thirdlight/protocol';
import {
  ENGINE_MATERIAL_PROFILES,
  PHYSICAL_LIMITS,
  VOXEL_MATERIAL_LIMITS,
  VOXEL_MATERIAL_USES,
  AMBIENT_OCCLUSION_KINDS,
  CAMERA_EXPOSURE_METERING,
  CAMERA_OCCLUSION_MODES,
  VIRTUAL_CAMERA_DEFAULTS,
  AUDIO_VOICE_CAP,
  AUDIO_VOICES_DEFAULT,
  DECAL_CELL_BUDGET,
  DECAL_TRANSIENT_BUDGET,
  EROSION_MAX_SAMPLES,
  INSTANCE_DENSITY_END_DEFAULT,
  INSTANCE_DENSITY_MIN_DEFAULT,
  INSTANCE_DENSITY_MIN_NEW,
  INSTANCE_DENSITY_START_DEFAULT,
  LOD_BIAS_DEFAULT,
  LOD_BIAS_MAX,
  LOD_BIAS_MIN,
  SURFACE_CACHE_MIB_MAX,
  SURFACE_CACHE_MIB_MIN,
  DEFAULT_LIGHTING_TIER,
  LIGHTING_TIERS,
  lightingTierValues,
  SURFACE_LIGHT_MS_MAX,
  SURFACE_LIGHT_MS_MIN,
  REFLECTION_QUALITIES,
  LOD_HYSTERESIS_DEFAULT,
  LOD_HYSTERESIS_MAX,
  LOD_SCREEN_SIZES_DEFAULT,
  MESH_LOD_RATIOS_DEFAULT,
  MSAA_SAMPLE_COUNTS,
  OCCLUSION_CULLING_MODES,
  OCCLUSION_CULLING_SETTING_VALUES,
  PIXEL_RATIO_CAP_MAX,
  PIXEL_RATIO_CAP_MIN,
  RENDER_SCALE_MAX,
  RENDER_SCALE_MIN,
  SHADOW_ATLAS_SIZES,
  SHADOW_MAP_SIZES,
  SKY_ROTATION_MAX,
  BEHAVIOR_GRAPH_LIMITS,
  EFFECT_LIMITS,
  KIT_LIMITS,
  VOXEL_KIT_FORMAT,
  DRESSING_CLASSES,
  DRESSING_FORMAT,
  DRESSING_LIMITS,
  VOXEL_KIT_LIMITS,
  KIT_STANDARD_SLOTS,
  GRAPH_LIMITS,
  MATERIAL_DATA_MAX,
  LIGHT_LAYER_COUNT,
  LIGHT_LAYERS_ALL,
  LOCAL_LIGHT_MODES,
  MAX_COLLISION_LAYERS,
  MAX_LIGHT_LAYER_NAME,
  AREA_LIGHT_DEFAULTS,
  AREA_LIGHT_SHAPES,
  AREA_LIGHT_SIZE_MAX,
  MAX_MATERIAL_INSTANCE_DEPTH,
  MAX_TAGS,
  MODE_LIMITS,
  PAINT_BRUSH_LIMITS,
  SAVE_LIMITS,
  SCRIPT_LIBRARY_LIMITS,
  SCULPT_LIMITS,
  INSTANCE_BRUSH_LIMITS,
  PATH_PAINT_CELL,
  PATH_PAINT_REACH,
  VERTEX_PAINT_BRUSH_LIMITS,
  TERRAIN_ADD_TILES_MAX,
  TERRAIN_BRUSH_LIMITS,
  INSTANCE_BRUSH_REACH,
  TEXTURE_BUDGET_DEFAULT_MB,
  STREAMING_BUDGET_DEFAULT_MB,
  STREAMING_BUDGET_MAX_MB,
  STREAMING_BUDGET_MIN_MB,
  TEXTURE_BUDGET_MAX_MB,
  TEXTURE_BUDGET_MIN_MB,
  TIMELINE_LIMITS,
  UI_LIMITS,
  SEE_THROUGH_DEFAULTS,
  SEE_THROUGH_LIMITS,
  SEE_THROUGH_SUBJECTS,
} from '@thirdlight/project-model/limits';

export const TOOL_DETAILS = {
  tl_inspect:
    'Bounded, read-only inspection of the project. target="project" returns counts and IDs only; ' +
    'target="entity" returns one entity (plus subtree only if includeSubtree=true); an object of a linked prefab copy also has prefabCopy ' +
    '{copyId, prefabId (the prefab the copy links, a variant\'s copy: the variant), part, root, overrides (every override of the copy), partIds}; ' +
    'target="entities" returns a paged list (limit ≤ 1024, default 100; sceneId limits it to one scene, and ' +
    'each page names every entity\'s scene in entitySceneIds); ' +
    'target="selection" returns the entities selected in the connected editor. ' +
    'target="engine" returns the engine the backend runs: version, commit and lockfileDigest (as it started), build (dist/build-info.json at start: builtAt, commit, dirty), ' +
    'startedAt, dist {build (now), newerThanProcess, reason} - newerThanProcess true: dist/ was rebuilt after the backend started, so the pages load the newer bundles while the backend still runs the old one until restarted - checkoutCommit when the checkout moved on, ' +
    'and manual {dir, pages, topics}: the manual tl_docs answers from (the copy the build put in dist/docs, read when the backend started; else the checkout\'s docs). A project has one or more scenes ' +
    '(one file each; target="project" lists scenes (each with entityCount; with memory=true objectBytes = what its objects take and objectBudgetBytes = its memory budget: a scene holds as many objects as fit, never a count; an edit growing it past the budget is refused, limit scene_bytes) and startScenes, with environments=true each scene\'s look; target="entity" names its sceneId). Never mutates.',
  tl_command:
    'Submit one undoable editing command to the project, with optimistic concurrency ' +
    '(expectedRevision). Scene ops: createEntity (kind group|box|model|folder), setTransform, ' +
    'updateEntity (rename/reparent/flags/tags: {entityId, name?, parentId?, active?, visible?, locked?, static?, tags?: [tag names]}; visible false: the game starts the object hidden (drawn once a script\'s setVisible / entity().set or a timeline activation key shows it; it still simulates, unlike active false; not on folders); a reparent keeps ' +
    'the world position), moveEntities (file entities with their subtrees, keeping world positions: ' +
    '{entityIds, parentId|null, beforeId?, sceneId? (into another scene: ids and references kept, one undo)}), deleteEntity ({entityId, entityIds?: more objects, one undo}), undo, redo. A folder has no transform and sits at the ' +
    'root or in another folder; folders pass active/locked/static and their tags down to their subtree. ' +
    `Tags: setTags {tags: [{bit?, name}]} replaces the project tag registry (up to ${MAX_TAGS}; a rename keeps the bit, a new ` +
    'name gets the lowest free bit, a tag still carried by an entity cannot be removed); the registry is in ' +
    'tl_inspect target="project" (tags) and each entity shows its own and effective tag names. Content ops: publishAsset, publishBehavior, ' +
    'setBehaviorProperties, setComponent {entityId, component, value} (a partial value: each top-level field present replaces that ' +
    'field, null removes an optional one; on an object without the component a complete value adds it; value null removes the ' +
    'component — every owned component, box/camera/model included; model {piece: name|null} changes the piece; entityIds: [ids] gives more objects the same value in one undo step, values: [one partial value per entityIds entry] their own), setSettings, acknowledgeBehaviorTrust, createPrefab, ' +
    'instantiatePrefab. Script properties: publishBehavior {behaviorId, displayName, mode: declaration-create|declaration-update, declaration: {properties: [{key, label, ' +
    'type: number|boolean|string|enum|vec3|entityRef|assetRef, default, min?, max?, step?, maxLength?, values? (enum), bounds? (vec3), visibility?: public|private (default public), ' +
    'group?, header?, tooltip?}]}}; public properties are shown in the Inspector of every object with the script and set per object with setBehaviorProperties ' +
    '{entityId, behaviorId, values}; private ones are not shown and not settable (property_private): the script always reads the default. A script may declare ' +
    'its properties in its src/index.ts instead (export const properties = {speed: property.number(3, {min: 0, group: "Movement"}), secret: property.private.number(1)}): ' +
    'the compiler derives the declaration from the code, which wins over a JSON declaration sent with the source. ' +
    'Visual scripts: publishBehavior {mode: "declaration-create", ..., graph: {nodes, edges}} creates a behavior whose logic is a node graph (graph kind "behavior"; ' +
    'its catalogue is in tl_content_query target="game" includeDescriptors (graphKinds.behavior)); edit it with graphEdit {owner: {kind: "behavior", id: behaviorId}, ops} ' +
    '(below). Exec ports (type exec) carry the flow from events along one wire per exec output (flow.sequence has several outputs). Events (field phase: intent, or ' +
    'transform for scripts that move objects): event.start (first step of every run), event.step, event.signal {signal}, event.trigger {when: enter|exit, trigger?} (triggers ' +
    'the script owns), event.overlap / event.raycast (a query around this object every step: enter|exit|each), event.input {action, when: pressed|released|held}, ' +
    'event.animator {event?, entity?}, event.timer {timer}, event.message {message, type} (sent with api.messages.send); callback events (intent phase, before the others): event.enable, event.disable, event.destroy (the object switched on, off, gone), event.contact {when: contact|separate, entity?} (hitboxes the script owns), event.ui {name?, type} (the step\'s UI events). Flow: flow.branch, sequence, for, foreach, while ' +
    `(loops: at most ${BEHAVIOR_GRAPH_LIMITS.loopIterationsPerStep} iterations per step in all, more is a script error with the node id), gate (enter/open/close/toggle), doonce (in/reset), delay {seconds} ` +
    '(step-counted, a timer "vs.delay.<n>"), switch {on: text|int, cases: "a, b, c" (comma separated, up to 32; outputs case1..caseN)} (+ default), select. Data ports: number, boolean, string, vector [x,y,z], list and map ' +
    `(bounded: ${BEHAVIOR_GRAPH_LIMITS.listItems} items, ${BEHAVIOR_GRAPH_LIMITS.mapEntries} entries; list/map nodes return new values) with conversions number→string, boolean→string, boolean→number, number→vector, vector→string; ` +
    'constants, maths, logic, text, vectors, random.* (a per-object deterministic sequence restarting each run). API nodes api.<ctx path> are generated from the runtime ' +
    'typings (every ctx call: game, signals, messages, timers, physics, tags, world, scenes, input, animator, audio, save, spawn/destroy, api.emit.* intents — Move/Pose ' +
    'object only in the transform phase, entity empty = this object, which makes the script own "@self"); an empty entity argument means this object; an unwired data ' +
    'input uses the node field of the same key; no cycles. Variables are var.number|boolean|string|vector|entity|enum|list|map nodes {name, default, visibility: ' +
    'public|private|local, …}: public/private ones of the property kinds are the behavior\'s properties (public ones set per object with setBehaviorProperties; a script may ' +
    'have none), local ones live for one event run; var.get / var.set {variable, value?} take the variable\'s type. Functions: graphEdit {owner: {kind: "behavior", id: ' +
    '"<behaviorId>#<functionId>"}} edits a script function (kind behavior-function: fn.entry, fn.input/fn.output {name, type} = the ports of fn.call {function}; created by ' +
    'the first edit that adds nodes, removed with its last node); shared functions are setGraph {kind: "behavior-library"} called with fn.library {function}. Publishing compiles the ' +
    'graph to TypeScript (the same compiler, limits and trust per digest) through the editor\'s Publish (HTTP POST content/behaviors/source {graph: true, ...}); ' +
    'the published source record has kind "graph". A script error in a graph behavior names its node (nodeId in tl_diagnostics errors). ' +
    'Prefabs: ' +
    'instantiatePrefab (a prefab holds anything a scene object carries: models, colliders, materials, animators, scripts, the gameplay components, a player controller, ' +
    'virtual cameras, lights, spawns, decals; a component naming an object of the prefab names that object of each copy. Only what the scene itself keeps stays out: ' +
    'block layer cells, instance sets, terrains, vertex paint and folders. Scene rules count copies\' parts: a player controller is a root object, one hemisphere light). ' +
    'Copies are linked: instantiatePrefab places one object naming the prefab; its parts are assembled from the prefab with ids derived from the copy\'s (the mapping ' +
    'in the result; queryEntities shows them, each part\'s components.prefab names its prefab part). Editing a copy\'s part with the ordinary commands (setComponent, ' +
    'setBehaviorProperties, setTransform, updateEntity name, createEntity under a part, deleteEntity of a part) stores an override on the copy (change type prefabLinkEdit); ' +
    'a part cannot move to another parent or take its own flags (prefab_override_unsupported: unpack, or edit the prefab). Editing the prefab reaches every copy except ' +
    'what a copy overrides. revertPrefabOverrides {entityId (the copy or a part), part? (a part path), path? (name, tags, components/<c>[/<field>]), all?} drops overrides; ' +
    'applyPrefabOverrides (same args) writes them into the prefab, all: true also the objects added to the copy; an object added to a copy (a linked copy too) named alone becomes a part of that copy\'s prefab (a nesting); ' +
    'unpackPrefab {entityId} turns a copy into plain objects (ids kept); createPrefabVariant {basePrefabId, prefabId, displayName} makes a prefab that is one linked copy of the base ' +
    '(it follows the base). A prefab nests another when its objects held a linked copy at capture (createPrefab, updatePrefab) or an added copy is applied; a prefab that ' +
    'would contain itself is refused (prefab_cycle). updatePrefab {prefabId, fromEntity?, displayName?} from a linked copy of that prefab applies all its overrides; from other ' +
    'objects it replaces the prefab\'s contents with their capture (keeping its id); without fromEntity it renames the prefab (displayName). Each is one undo step. ' +
    'Component fields, defaults, the GameObject menu\'s create entries (label, size, value) and icons: tl_content_query target="game" includeDescriptors. ' +
    'Generic primitives (fields in queryGameConfig {descriptors}): collectible {counter, amount?, size?, onCollect?, respawn?}, ' +
    'health {max, start?} on any object (scripts: ctx.health.get/damage/heal, damaged/healed/died events), patrol {mode: waypoints|edges, speed, ...}, ' +
    'hitbox {shape?, size|radius, damage?} (contact/separate events with the other object and the normal). ' +
    'climbVolume {size: [w, h] or [w, h, d]} (the character climbs in it — up/down along the object\'s +Y, sideways across, at its controller climbSpeed, no gravity; jump or moving out leaves), gravity {scale? 0-10, size?} (an object that is not a character — e.g. an edge patrol — falls under the project gravity onto colliders below; not with mover, collider or a waypoint patrol); an edges patrol direction on the 2D plane may have a y part (it walks up/down, no ledge probe). ' +
    'trigger.sceneTransition {scene, spawn? (a playerSpawn in that scene or the trigger\'s), unload? [sceneIds]} loads the scene and moves the character there on entry; ' +
    'switch.action (interact mode; default interact); faceMovement {mode: "velocity", yawOffset?, turnSeconds?} faces the motion in any direction; playerSpawn.yaw (degrees, 0 = +Z); ' +
    `every virtualCamera chooses occlusion? ${CAMERA_OCCLUSION_MODES.join('|')} (absent: seeThrough when the project's see_through setting is 1, else pullIn; none for an older camera with collision: false): pullIn moves a follow camera in front of the colliders (props with colliders too) a sphere of collisionRadius (${VIRTUAL_CAMERA_DEFAULTS.collisionRadius} m) meets from its target — in fast (pullInTime ${VIRTUAL_CAMERA_DEFAULTS.pullInTime} s across its distance; a collider that hides the target cuts it in at once, never behind or inside a wall), held pullHoldTime (${VIRTUAL_CAMERA_DEFAULTS.pullHoldTime} s) once clear, eased back out over pullOutTime (${VIRTUAL_CAMERA_DEFAULTS.pullOutTime} s); seeThrough leaves the camera put and thins what stands in front of its target (the see_through_* settings); cutAway does that and leaves out what stands above the target's head round the voxel room it is in (an enclosed region: roof and upper storeys; the roof still casts its shadow); none does neither; a blend takes the incoming camera's mode at its midpoint (tl_game_observe camera.occlusion); ` +
    `a virtualCamera may expose the picture itself: autoExposure? (false: the look's fixed post.exposure) meters the frame's log-average brightness every few frames (one read-back in flight; exposureMetering? ${CAMERA_EXPOSURE_METERING.join('|')}, default ${VIRTUAL_CAMERA_DEFAULTS.exposureMetering}) and moves the exposure toward middle grey offset by exposureCompensation? stops (${VIRTUAL_CAMERA_DEFAULTS.exposureCompensation}), rising at exposureBrightenSpeed? (${VIRTUAL_CAMERA_DEFAULTS.exposureBrightenSpeed}/s of the gap in stops) and falling at exposureDarkenSpeed? (${VIRTUAL_CAMERA_DEFAULTS.exposureDarkenSpeed}/s), held between exposureMin? (${VIRTUAL_CAMERA_DEFAULTS.exposureMin}) and exposureMax? (${VIRTUAL_CAMERA_DEFAULTS.exposureMax}) (exposure multipliers; bloom's threshold follows the exposure); the settings blend with the camera blend (tl_game_observe camera.exposure; tl_diagnostics renderer.environment.exposure {value, target}); ` +
    'virtualCamera rig "track" {target, trackOffset?, deadZone? [w,h,d], damping?, boundsMin?, boundsMax?, lookAhead? [x,y,z] s (a vertical look-ahead: [0,t,0]), lookAheadMax? m (3), lookAheadSmoothing? s (0.2)}; cameraRegion {size [w,h] or [w,h,d] (world axes, centred; no d: every depth), camera? (a track camera; absent: all), priority?, deadZone?, boundsMin?/boundsMax? (offsets from the region), distance? (along the camera offset), blendTime? (0.5)} - while a track camera\'s target is inside, those replace the camera\'s own, blended on enter/leave (tl_game_observe camera.region); setEventCues {cues: [{on: signal|event, name, entity?, assetId (audio), volume?, bus?, maxLateMs? (500: how late a sound whose file is not ready may still start, else dropped)}]} plays sounds for signals and ctx.events types; ' +
    `scripts: ctx.character.impulse([x,y,z]), ctx.look.set(id, {emissive?, emissiveIntensity?, tint?}) / clear(id) / get(id). Surface presets: applySurfacePreset {entityId, preset: matte-ground|signal-red|emissive-accent}. setSettings also takes the engine settings fixed_step_hz 60|120|240 (120), audio_voices 1-${AUDIO_VOICE_CAP} (${AUDIO_VOICES_DEFAULT}), music_fade_s 0-10 (1), animation_crossfade_s 0-2 (0.2), render_backend 1|2|3 (1: auto = WebGPU else WebGL 2, the default; 2: WebGPU; 3: WebGL 2; an old 0 means auto; a page URL flag ?renderer=auto|webgpu|webgl2 overrides it), sim_thread 1|2 (1: the simulation runs in a worker, the default; 2: on the main thread of the page; ?threads=off|on overrides it), every project runs on the one 3D backend (the retired physics_dimension is refused; 2D is a plane: setScenePlane {sceneId, plane: {axis: x|z, origin} | null} gives a scene a default plane its colliders and controllers without their own plane are locked to; 3D collider shapes: sphere {radius}, capsule {radius, height}, cylinder {radius, height}, convex {points [[x,y,z]...] 4-64}, mesh {vertices [[x,y,z]...] <=1024, triangles [[a,b,c]...] <=2048; static}; a box without hz and a polygon are the collider's depth deep; triggers: box size [w,h] or [w,h,d], sphere {radius}, capsule {radius, height}, circle {radius}), random_seed 0-4294967295 (0: the seed of ctx.random in scripts; the same seed gives the same numbers in every run and replay), audio_spatial 0|1|2 (0: automatic = 2D by X distance to the player, 3D panned; 1: by distance; 2: panned, the listener on the active camera), instance_chunk_m 1-4096 (32: instance sets are culled in chunks of this size; each block of copies draws one level of detail unless the set has lodPerCopy), texture_budget_mb ${TEXTURE_BUDGET_MIN_MB}-${TEXTURE_BUDGET_MAX_MB} (${TEXTURE_BUDGET_DEFAULT_MB}: GPU memory for textures in Play and the export; streamed textures load the mips their size on screen needs inside it, the least-needed dropped first), streaming_budget_mb ${STREAMING_BUDGET_MIN_MB}-${STREAMING_BUDGET_MAX_MB} (${STREAMING_BUDGET_DEFAULT_MB}: memory streamed terrain tiles, block chunks and scatter groups may take in Play and the export; what is kept past a ring goes first, rings that need more are reported, never cut), architecture_ship_meshes 0|1 (0: exports ship generated architecture's parameters and the game generates it at load; 1: they ship the generated meshes too), import_extract_textures 0|1 (0: new models extract their images, older imports keep theirs until re-imported; 1: every model, older imports extracted where their GLB file is), block_chunk_storage 0|1 (0: block chunk files as JSON text; 1: compressed binary, what new projects use; a change rewrites every chunk file), stats_overlay 0|1|2 (0: none; 1: the built-in stats overlay shown, F3 hides it; 2: hidden until F3 — Play and the export; scripts read ctx.stats, UI documents $flow.stats), frame_rate_cap 0|30|60|120 (0: none, the display's rate; the most frames per second Play and the export draw, game time unchanged; scripts ctx.display.frameRateCap / setFrameRateCap(fps|null), a saves settings field with engine frameRateCap, the UI action setSetting frameRateCap), occlusion_culling ${OCCLUSION_CULLING_SETTING_VALUES.join('|')} (${OCCLUSION_CULLING_MODES.join('|')}; on leaves out of the view what solid objects hide, the same picture, with a depth pyramid on WebGPU (WebGL 2 culls nothing; a Play there reports occlusion_culling_unavailable once); auto, also when absent, culls only where a voxel world's far field draws (elsewhere it costs an open view more than it saves in the scenes measured: turn it on where a measurement shows a gain); the page flag ?occlusion=off|hiz pins a path for a comparison); a quality level's occlusionCulling may set its own; models' <piece>_OCC stand-ins and an object's occluder: false say what hides; tl_diagnostics renderer.occlusion, scripts ctx.stats.occlusion), see_through 0|1 (0, the default: off; 1: the occlusion of every virtual camera that does not choose one is seeThrough: what stands between the camera and its target thins to a dither in a soft circle round it — only what stands between the camera and the target (not walls behind or beside it), above half its height over its feet, so floors never fade) with see_through_radius ${SEE_THROUGH_LIMITS.radius.min}-${SEE_THROUGH_LIMITS.radius.max} (${SEE_THROUGH_DEFAULTS.radius}: a share of the view's height), see_through_softness ${SEE_THROUGH_LIMITS.softness.min}-${SEE_THROUGH_LIMITS.softness.max} (${SEE_THROUGH_DEFAULTS.softness}), see_through_max_fade ${SEE_THROUGH_LIMITS.maxFade.min}-${SEE_THROUGH_LIMITS.maxFade.max} (${SEE_THROUGH_DEFAULTS.maxFade}: never fully gone), see_through_depth_margin_m ${SEE_THROUGH_LIMITS.depthMargin.min}-${SEE_THROUGH_LIMITS.depthMargin.max} (${SEE_THROUGH_DEFAULTS.depthMargin}), see_through_fade_s ${SEE_THROUGH_LIMITS.fadeTime.min}-${SEE_THROUGH_LIMITS.fadeTime.max} (${SEE_THROUGH_DEFAULTS.fadeTime}), see_through_padding_m ${SEE_THROUGH_LIMITS.padding.min}-${SEE_THROUGH_LIMITS.padding.max} (${SEE_THROUGH_DEFAULTS.padding}: metres the camera-to-body volume is widened by when occluders are found); scripts ctx.camera.setSeeThrough({enabled? (true|false holds over every camera's occlusion mode; null gives it back to the cameras), subjects?: [entity ids] | null, radius?, softness?, maxFade?, depthMargin?, fadeTime?}) change it while the game runs (a view fades round the nearest ${SEE_THROUGH_SUBJECTS}); box, model, instances, blockLayer, terrain, architecture and scatter rules take seeThrough: false to stay solid; ?seethrough=on|off pins it on a page; tl_diagnostics renderer.seeThrough). Scenes: createScene {name, sceneId?, environmentFrom? (a scene whose look the new one copies; absent: the engine defaults)}, ` +
    'renameScene {sceneId, name}, deleteScene {sceneId} (only an empty scene), setStartScenes {sceneIds} (the ' +
    `scenes the game starts with; a player may be in any scene: one in a scene loaded later arrives with it (keepLoaded: true on an object keeps it, its children and scripts across scene loads, unloads and reloads — createEntity/updateEntity/ctx.spawn take it); cameras are virtualCamera shots in any scene (the engine owns the view: none live → a default pose and a Play warning; their lens defaults are the camera_fov_deg/camera_near_m/camera_far_m settings); lights belong to any scene: the most recently loaded scene's directional, ambient and hemisphere light is on, every point, spot and area light of the loaded scenes is drawn (no count: per-cluster light lists); a spot light may carry cookie: a texture assetId projected through its cone; an area light {type: "area", shape? ${AREA_LIGHT_SHAPES.join('|')} (default ${AREA_LIGHT_DEFAULTS.shape}), width? and height? (rect only) in (0, ${AREA_LIGHT_SIZE_MAX}] m (default ${AREA_LIGHT_DEFAULTS.width} × ${AREA_LIGHT_DEFAULTS.height}), twoSided? (default ${AREA_LIGHT_DEFAULTS.twoSided}), castShadow? (default ${AREA_LIGHT_DEFAULTS.castShadow})} is a rect in its object's local XZ plane or a line along local X, shining toward local −Y, lit into the surface cache). ` +
    'createEntity/instantiatePrefab/pasteEntities/createEntities need sceneId (no default scene) or a parentId (the parent\'s scene); ' +
    `Where new things go: ${RESOURCE_CREATING_OPS.join(', ')} take folder: "assets/levels" (a folder of the game folder, the upload folder\'s rules; made when missing): ` +
    'a scene it creates is written as <folder>/<sceneId>.scene.json, a resource as <folder>/<id>.<kind>.json; a record the op only changes stays where its file is. ' +
    'Without folder a scene goes to scenes/ in the project folder and a resource to assets/<kind>/. Scenes and resources are found by their id wherever they are. ' +
    'one command edits one scene and entity ids are unique across scenes. An instance set is ' +
    'setComponent "instances" {asset:{assetId, piece?}, buffer:<sha256 of a staged buffer>, count}. ' +
    'paintInstances {entityId, mode: paint|erase, dabs: [[x, y, z] world points of the stroke, ' + `1-${INSTANCE_BRUSH_LIMITS.dabs}], ` +
    'brush: {radius (m), density (copies per m2), spacing (m, the least distance between copies across the ground), scale: [min, max], yaw (random turn 0-yaw degrees), ' +
    'align (0 upright - 1 along the surface normal), seed (whole number)}, surface?} is the editor\'s instance brush: one stroke, one command, one undo. ' +
    'Places come from the seed (a jittered grid of 1/density m2 cells in world XZ, the points inside any dab), so the same stroke gives the same copies and painting it again adds none; ' +
    `each drops straight down onto the surface within ${INSTANCE_BRUSH_REACH} radii above and below its dab: without surface onto the scene's block layers (other places get no copy); ` +
    `surface (the editor sends it: per candidate in that order [y, nx, nz] or null, up to ${INSTANCE_BRUSH_LIMITS.samples}) names the surface itself. ` +
    `erase removes the copies within the radius across and ${INSTANCE_BRUSH_REACH} radii up and down of any dab (a set keeps one copy). ` +
    'The copies stay in the set\'s chunks. ' +
    'paintVertices {entityId, dabs: [[x, y, z] world points, ' + `1-${VERTEX_PAINT_BRUSH_LIMITS.dabs}], brush: {radius (${VERTEX_PAINT_BRUSH_LIMITS.radius.min}-${VERTEX_PAINT_BRUSH_LIMITS.radius.max} m in the world), strength (0-1], channel (0-3: R, G, B, A), channels? (more channels painted alike: a layered surface's base erases R, G and B), falloff?: smooth|linear|constant, erase?, opacity?, mask?, hardness?}, ` +
    'mesh? ("Node/Path#primitive": one mesh of the model), copy? (an instance set: the copy\'s place in its buffer), path? + side? (generated architecture "outline:<id>", "building:<id>", "element:<id>", or "spline"; side left|right|top)} ' +
    'paints 4 bytes a vertex beside the mesh, never the model\'s COLOR_0 (what a channel means is the material\'s): one stroke, one command, one undo. Each dab moves the vertices within the radius toward 255 (erase: toward 0) by strength × falloff. ' +
    'A model stores per mesh a blob tied to its vertex count and position hash (component vertexPaint.meshes); a reimport that changes a mesh keeps the paint but does not draw it (Problems: paint_mismatch) and refuses strokes over it until that paint is removed (setComponent vertexPaint). ' +
    'An instance set keeps a copy table and a slot pool (instances.paint), following the copies when the brush or an edit takes some out. ' +
    `Generated meshes keep paint per path side in path space (vertexPaint.paths: a grid every ${PATH_PAINT_CELL} m along × up a wall face or across a top face, faces within ${PATH_PAINT_REACH} m of the path), so it survives regeneration; its dabs are read against the object's own position alone (it is drawn there: a parent, rotation and scale do not apply). ` +
    'A terrain is setComponent "terrain" {tileSamples: 17|33|65|129|257|513|1025 (2^n+1 samples a tile side), spacing (m between samples), heightRange: [low, high] (m above the object; 16-bit steps), ' +
    'tiles: [{x, z, data?}], lodDistance? m, collision?, macroDistance? m (past it, tiles are drawn from a baked top-down albedo and normal per tile: two texture reads instead of the material\'s), rules? (see bake), streaming? {render m, collision? m, scatter? m, hysteresis? m} (Play and the export keep only the tiles within these rings of the camera and its characters, the rest drawn from an overview the build makes; a blockLayer takes the same plus live? m for its chunks and live blocks; absent: everything loaded)} (the object\'s position is the min corner of tile [0, 0]; a tile without data is flat at 0 m; data digests are written by editTerrain). ' +
    `editTerrain {entityId, kind, ...} is one edit, one undo: kind raise|lower|smooth|flatten|noise with dabs [[x, z] world points, 1-${TERRAIN_BRUSH_LIMITS.dabs}], radius (m), strength (raise/lower/noise: m at the centre; smooth/flatten: blend 0-1], ` +
    'falloff? smooth|linear|constant, flatten height (world y), noise scale? (m) and seed?; kind ramp {from, to: [x, y, z] world, radius (half width m), strength 0-1, falloff?}; ' +
    'kind paint {dabs, radius, strength 0-1, layer 0-255, erase? (true: back to the baked layers)} paints hand paint over the rule-baked layer weights (each sample blends its strongest four layers); ' +
    'kind holes {dabs, radius, erase?} cuts cells out (erase fills them); kind import {stageId (tl_content_upload), format png16|raw16, size? [w, h] (raw16; absent: square), byteOrder? little|big, ' +
    'at? [tileX, tileZ], range? [low, high] m its 0 and 65535 stand for (absent: the terrain\'s)} lays a 16-bit heightmap one pixel per sample (rows go +z) and adds the tiles it reaches; ' +
    'kind fromBlocks {source: a block layer object} turns the layer\'s corner-height surface into tiles (cells over no column become holes, painted layers 0-3 come as hand paint). ' +
    `kind addTiles {tiles: [[x, z] tile coordinates, 1-${TERRAIN_ADD_TILES_MAX}]} makes tiles beside the terrain's: each takes its neighbours' nearest heights, so the ground carries on from their edges (no crack or cliff), and the rules bake it; a tile is removed with setComponent "terrain" {tiles} without it. ` +
    'Material rules (terrain and block layers alike): [{name? (the editor\'s label; paints nothing), layer, strength? 0-1, face? top|wall, height? (world m), slope? (degrees), cavity? (m the ground radius? m around lies above: + hollows), noise? {scale m, seed?}, weight? {layer} (its share 0-1 left by the rules before), ' +
    'blocks? [block type ids] and meta? {field: value} (block layers only)}], each condition a range {min?, max?, fade?} fading over fade past its ends; in order, each takes its share of every layer so far; where none applies, layer 0. ' +
    'kind bake {rules?, scatter?} sets a terrain\'s rules (absent: its own again — unless only scatter is given; []: none) and bakes them into every tile; a sculpt, ramp, import or conversion bakes them again where it moves the ground; hand paint stays over them (a setComponent of rules alone does not bake). ' +
    'Scatter rules (terrain and block layers alike) place models where conditions hold, their copies baked per terrain tile (tiles[].scatter, a blob) or block chunk: [{id (1-32 of A-Z a-z 0-9 _ -), asset: {assetId, piece?}, density (candidates per m² where every condition holds fully), spacing? m (no two copies closer), scale? [min, max], yaw? degrees (default 360), align? 0-1 (lean to the normal), sink? m, seed?, ' +
    'height?, slope?, cavity?, noise? (as material rules), layers? [{layer, min?, max?, fade?}] (the share 0-1 the ground shows of a material layer), blocks?/meta? (block layers), exclude? [block-layer region names kept clear], castShadow?, chunkSize? m (default 256), densityStart?/densityEnd?/densityMin? (as an instance set), lodPerCopy? (default true), collide? (each copy carries its model\'s _COL colliders)}]. ' +
    'editTerrain bake {scatter} sets and bakes them (an edit of the ground or the paint bakes them again around itself, the same copies as a whole bake); kind scatter {rule, dabs, radius, erase?} is the scatter brush: the rule\'s candidate places under it get a copy whatever the conditions (erase: none), kept over every later bake. ' +
    'Edit layers: terrain.layers [{id, kind: stamps|erosion|splines|blocks, name?, enabled? (false: off), strength? 0-1}] apply in order over the hand-made ground (tiles[].base) into the drawn tiles (the splines on top when none is listed); a setComponent of layers combines the ground again where the change reaches (one undo). ' +
    'A stamps layer has stamps [{asset (texture: its first channel is the shape), at [x, z] world centre, size m (a side), rotation? deg, height m (white), mode? add|max|min, y? (max/min: world height of the shape\'s 0), falloff? 0-0.5}]. ' +
    'A blocks layer {blockLayers? [block layer object ids] (absent: every one), mode? cut|flatten (default cut), blend? m (8), paint? (false: the blocks\' paint stays theirs)} makes the ground meet block layers: on their border it is their ground (the top of each column\'s lowest run of blocks), round it it fades back to its own over blend m, under them it is cut away (holes, a cell in from the border) or flattened 2 cm below them, their paint carries across; a block edit re-bakes the terrain round the columns it changed (a follow of the same command), and the terrain\'s uvOrigin is set to the first block layer\'s origin so textures line up. Its stored and ground-cover scatter keep off the blocks. ' +
    'editTerrain kind erode {rect [x0, z0, x1, z1] world, layerId? (default erosion; made when missing), hydraulic? {droplets?, erosion?, deposition?, capacity?, evaporation?, inertia?, lifetime?, radius?}, thermal? {iterations?, talus? deg, amount?}, seed?} erodes the ground below its layer there and keeps the result as that layer (deterministic; at most ' + `${Math.round(Math.sqrt(EROSION_MAX_SAMPLES))}² samples a run); only the combined heights ship. ` +
    'The result names the tiles it wrote in terrain {tiles, added, changed, clamped?, scatter? (tiles whose scatter changed)}; tl_content_query target="terrain" reads heights back. ' +
    'Generated architecture is setComponent "architecture" {elements, profiles? {name: {points [[across m (right of travel), up m]], slots [trim row per segment, "" open], closed?, smooth?, chamfer?}}, overrides? [{element, segment|corner, reach?, model {assetId, piece?}, stretch?}], chunkSize? m (16), seed?, ao? {strength? (0.6), radius? m (0.5)}, lodDistance? m (40), castShadow?, receiveShadow?}: '
    + 'elements are sweeps {id, kind: "sweep", path, profile, openings? [{id, at m along, width, bottom, top, reveal? slot, frame? profile, frameSides? outer|inner|both, model?}], material?, detail?, collide?}, repeats {id, kind: "repeat", path, spacing m, start?, end?, corners?, align?, offset? [across, up], yaw?, jitter? {yaw?, along?}, piece {elements [sweeps/fills made once and stamped]} | {model {assetId}}} and fills {id, kind: "fill", path (closed), shape: flat|coffered|barrel|groin|gable|hip|mansard (vaults and roofs need a rectangle), slot, trimSlot?, height?, rise?, face? up|down, axis? long|short, cell?, depth?, overhang?, breakRise?, inset?}; '
    + 'a path is {points [[x, y, z] m from the object], closed?, bulges? [per segment: tan(angle/4), + right], curve?, step?, offset? m right, chamfer? m}. Faces look right of a profile segment\'s direction. The object\'s materials {"architecture": trim material} give the row tables (any slot may name its own); only parameters are stored and the meshes are generated at load on workers (setting architecture_ship_meshes 1 ships them in exports too). '
    + 'Styled outlines: architecture.outlines [{id (≤48 chars), path, preset, openings?}] are made by the preset\'s style graph; masks? {name: {points [[x, z, radius m, weight 0-1]]}} are painted masks presets read. A style is a graph (setGraph kind "architecture-style": outline, parameter {name, default, min, max}, constant/add/multiply/mix, offset/raise/chamfer/square paths, wall/band/cove/shaft/frame profiles, sweep/repeat/fill, one output; every number field has an input port of its key); '
    + 'a preset is a graph (kind "architecture-preset": one preset node {style, base (a preset it derives from), sheet (a trim material)}, value nodes {parameter, value}, mask nodes {parameter, to, source noise|height|painted, mask, scale, seed, low, high}); the engine\'s starters (starter-room, starter-room-tall, starter-hall, starter-rail, starter-fence, starter-pipe and their -style graphs) are in every project. Restyle by changing outlines\' presets; scripts: ctx.grid.setArchitecturePreset(from, to|null). '
    + 'Rooms and paths: architecture.layer names the block layer they are drawn on (closed outlines = rooms, inside right of travel; open = rails, fences, pipes); outlines take outside? (a preset for the outer faces), storeys?, storeyHeight?, holes? [{storey?, path}], stairs? [{id, from [x,y,z], to [x,y,z], width, steps?}], openings with storey? and pane?. Rooms sharing a straight wall make it once (the first listed); a sweep\'s wall flag marks the room wall; walls on cell lines block the layer\'s ctx.grid walks (doorways pass), rooms are its regions, its wall paint shows on them. '
    + 'Buildings: architecture.buildings [{outline fields, roof? {shape flat|gable|hip|mansard, slot?, rise?, overhang?}, interior? {scene, offset?}, program?, furnishing?, layoutSeed?, pins? [{id, model {assetId, piece?}, position, facing deg, size? [w, d]}]}]: program names a graph of kind "room-program" (one program node {grid, minSide, doorWidth, doorHeight, entrance, filler}, room nodes {type, area share, count, storeys ground|upper|every, stairs, preset}; a wire between two room nodes asks for a door) that splits the footprint (sides along x and z) into rooms at load, seeded by layoutSeed; furnishing names a "furnishing-set" graph (furnishing node {doorClearance, pathWidth, wallGap}, prop nodes {room type, model, piece, place wall|corner|centre, width, depth, height, count, spacing}, light nodes {room type, color, intensity, range, height, on (false: places none)}) placing kit copies by room type and one point light per room a light node names; pins stay where they are; outlines with building and roomType are a locked plan\'s rooms (the program no longer runs). A room drawn on its own (no building) with roomType is furnished too: its outline\'s furnishing?, layoutSeed?, pins? (a pin without a model is a stand-in block {height}), else architecture.furnishing, else the layer\'s blockLayer.furnishing. A prop node without a model places a stand-in block of its size. The engine ships starters in every project: room program starter-house, furnishing set starter-furnishing (stand-in blocks for room types living, kitchen, bedroom, storage, hall, a light in each room); the game\'s own replace them. ' +
    'A spline is setComponent "spline" {points: [{at: [x, y, z] (m from the object\'s position; rotation and scale unused), tangent?, width?, roll? (deg, right side up)}] (2+), closed?, width? (default 4), ' +
    'terrain? {shape?: flatten|carve|raise|none, falloff? m (4), depth? m (a channel), offset? m (below the points), paint? {layer, strength?, width?, falloff?}, order?}, scatter? {margin? m (1), rules?} (stored and ground-cover scatter kept clear of the band), mesh? {kind?: surface|water, profile? [[across in half widths, up m]], offset?, tiling?, step?, collision?, flow?, foam?}, pieces? [{asset, spacing, start?, offset? [across, up], yaw?, upright?, collide?}]}: ' +
    'the same command shapes every terrain it crosses (heights, paint, scatter re-baked round the curve before and after; the change\'s follows name the terrains written; one undo; block layers are never changed: the carve stops at their cells); tiles[].base keeps the hand-made ground, so sculpting under a road keeps it and moving the road gives the ground back. Scripts read splines with ctx.splines.at/nearest/length. Models: createEntity kind "model" ' +
    'takes model {asset:{assetId}, piece?, occluder?} — piece names one piece of a multi-piece GLB (the base name of its <piece>_LOD0..n / ' +
    '<piece>_COL / <piece>_OCC nodes, or a top-level node); LOD nodes switch by screen size, _COL nodes are never drawn, and _OCC nodes are occluder stand-ins drawn into the view\'s depth only ' +
    '(never in colour or shadows; one with a vertex outside its piece\'s LOD0 bounds is ignored and reported, model_occluder_ignored). occluder: false (model or box) keeps an object from hiding what is behind it for occlusion culling. A folder create ' +
    'may carry children: [createEntity args without parentId] (up to 256, one undo). createEntity also takes active, visible, locked, static (booleans) ' +
    'and tags ([tag names]). createEntities {entities: [createEntity args + ref?], sceneId?} creates them all (as many as one request\'s 64 KiB holds) in one revision and one undo ' +
    '(a later item\'s parentId may name an earlier item\'s ref; the change lists the created entities in order). deleteAsset {assetId} and ' +
    'deletePrefab {prefabId} remove a record; refused (reference_in_use, the uses in details) while any object, prefab, asset, material, document ' +
    'or a script\'s string literal still names it; deleteAsset also deletes the asset\'s file and its .tlasset sidecar from the game folder ' +
    '(one undo restores all of it). deleteBehavior {behaviorId} removes a script (and its file) the same way, refused while an object or prefab ' +
    'carries it. revokeBehaviorTrust {sourceDigest} withdraws an acknowledgment (refused while a published script was built from that source or ' +
    'against that library version; the next publish of it asks again). setAssetOptions {assetId, vertexColors: ' +
    '"data"|"tint"|"trim"}: COLOR_0 is shader data by default, "tint" multiplies it into the base colour, "trim" reads it as trim data ' +
    'authored for a trim sheet (R occlusion, B wetness: moved off COLOR_0 as the model loads; an older project\'s first open sets it once on models mapped to a trim material); setAssetOptions {assetId, sourcePath} ' +
    'moves the asset\'s file (with its sidecar) to that path of the game folder, or records a move already made there; the id and ' +
    'every reference stay. Audio is one kind, any length: Ogg Vorbis/Opus, MP3, WAV (PCM or float, any rate, channels, bits) or FLAC; ' +
    'setAssetOptions {assetId, loadType?: "decode-on-load"|"decode-while-playing"|"stream"|null, preload?: bool} sets how the game holds it ' +
    '(null: the default by length — under 5 s decoded on load, over 60 s streamed, else decoded while playing) and whether it is read with its ' +
    'scene (true) or only when played; a format one browser does not play (Ogg in Safari older than 18.4) is imported and reported in Problems. ' +
    'setAssetOptions {assetId (a texture), streaming: bool|null} streams its mips in Play and the export: the mip tail (levels up to 128 px) is read first and larger levels as its size on screen needs them, inside the texture budget (setting texture_budget_mb); ' +
    `null: the default, on for a KTX2 texture over 1024 px; only a KTX2 mip chain streams (import a PNG/JPEG/WebP with ktx2 to stream it); queryAssets shows streaming {on, set, possible}. setAssetOptions {assetId (a model), occluder: auto|occ|none} says what of it hides what is behind it for occlusion culling (auto, the default: its _OCC nodes when it has any, else its opaque surfaces; occ: only its _OCC nodes; none: nothing). setAssetOptions {assetId (a model), lod: {screenSizes?: [n...], cullSize?: n}|null} sets its LOD group: the screen sizes (fraction of the screen height LOD0 covers, decreasing, in (0, 1]) where _LOD1, _LOD2, … take over (absent: ${LOD_SCREEN_SIZES_DEFAULT.join(', ')}) and the size below which it is not drawn (absent: never; block layers never cull; parts outside the _LOD groups are culled with it); null: the defaults; settings lod_bias ${LOD_BIAS_MIN}-${LOD_BIAS_MAX} (${LOD_BIAS_DEFAULT}; 2 keeps every level twice as far) and lod_hysteresis 0-${LOD_HYSTERESIS_MAX} (${LOD_HYSTERESIS_DEFAULT}; a level switches back that much closer) apply to every model; an instance set draws one level per block of up to 64 copies (picked at its centre; instances lodPerCopy true: each copy picks its own, at no extra draw) and thins copies out where they are small when densityMin is under 1 (instances densityStart/densityEnd screen sizes, densityMin share kept; absent: ${INSTANCE_DENSITY_START_DEFAULT}, ${INSTANCE_DENSITY_END_DEFAULT}, ${INSTANCE_DENSITY_MIN_DEFAULT} = no thinning; the editor's scatter makes new sets with densityMin ${INSTANCE_DENSITY_MIN_NEW}). Every imported file is kept in the game folder next to its .tlasset sidecar; uploaded bytes land in assets/, or in ` +
    'the folder publishAsset names with folder: "assets/props" (relative to the game folder; never a hidden folder or the project\'s own files). ' +
    'Extract textures (a model import setting, on for a new model unless publishAsset says extractTextures: false; a reimport keeps the model\'s setting or takes extractTextures: true|false; setting import_extract_textures 1 extracts every model, older imports where their GLB file is, and Problems (models_hold_images) lists models still holding images): ' +
    'the GLB\'s images become texture assets in <model folder>/<model>_textures/ (a PNG, JPEG or WebP encoded to KTX2 with mips — colour, normal map or data by what its materials sample it as — from a lossless PNG of the image\'s name and size beside the model (or in its textures/ folder) when the image is lossy; a KTX2 as it is; ' +
    'an image some texture asset already holds is that asset), the model names them in textures {image index: assetId}, and they count and stream like any texture; ' +
    'the result\'s textureExtraction lists each image. ' +
    `Generate LODs (a model import setting, off unless asked; publishAsset or importAssets generateLods: true; a reimport keeps a model's levels): a GLB without _LOD<n> levels gets _LOD1… at ${MESH_LOD_RATIOS_DEFAULT.join(', ')} of its triangles from the mesh simplifier, stored in the converted model (convertedFrom.lods); textureExtraction.lods reports the triangles per level and the nodes skipped. ` +
    'importAssets {folder, labels?: [label], ktx2?: "color"|"normal"|"data", extractTextures?: bool, generateLods?: bool} imports every supported file of a game-folder folder, subfolders ' +
    'included, in one command and one undo: each becomes an asset named after its file (assets/audio/voice/line-001.ogg → "line-001"; the id is the ' +
    'name made id-safe, -2, -3 … when taken; a file whose sidecar names an unused id keeps it), with the labels on every one (a label: a letter or ' +
    'digit, then letters, digits, _ - . /). Files already imported are skipped, and the result\'s ' +
    'folderImport lists them (skipped), files no importer takes (unsupported) and files an importer refused (rejected); undo forgets the assets, the files stay. ' +
    'Asset records and tl_content_query assets carry their labels. Addresses and labels are the names scripts load by: ' +
    'setLabels {items: [{kind, id}], add?: [label], remove?: [label]} labels any number of assets (kind "asset" or the asset kind) and resources ' +
    '(kind prefab, material, behavior, animator, graph, effect, library, ui, uitheme, dialogue, timeline, envpreset; not a kit: kits are editor-side and never loadable; not a voxelkit: shipped whole for the worlds that draw with it) in one command and one undo; ' +
    'setAddress {kind, id, address: string|null} gives one item its address (unique project-wide; refused when another asset or resource has it). ' +
    'The project window\'s file operations, each one command and one undo however many files: moveResources {items?: [{kind, id}] (kind asset or its kind, a resource kind, or scene), ' +
    'folders?: ["assets/old"], to: "assets/props" ("" the top of the game folder)} moves the files (an asset with its .tlasset sidecar, a resource file, a scene file) and whole folders ' +
    '(with every file in them) into to; renameFolder {folder, name} renames one folder in place; createFolder {folder} makes one. Ids never change, so no reference and no built ' +
    'content changes; a taken target, a folder moved into itself or an asset whose bytes are stored (no file) is refused; undo moves everything back. ' +
    'Anything with an address or a label is loadable: Play and export ship it even when no scene references it, and the runtime catalog lists it; ' +
    'scripts load it with ctx.assets.load(key) (key: an address, else an asset or resource id, else a label: every entry carrying it) → a handle at once (0: no such name), ' +
    'then ctx.assets.state(h) loading|ready|failed, ready(h), ids(h), error(h) — the simulation never waits, the answer arrives on a later step and replays with the recording — ' +
    'and ctx.assets.release(h) lets it go (what a handle holds stays in memory until then; tl_game_observe resources.open lists open handles); visual scripts: Load assets, Release assets, Assets state/ready/error. ' +
    'a script that names an asset by id in a string literal while that asset is not loadable is reported in Problems. pasteEntities {entities: [full entity ' +
    'values as tl_inspect returns them, parents with their children], parentId?: id|null, offset?: [x,y,z], sceneId?} copies them with ' +
    'new ids in one undo (references inside the copy are remapped; use it to duplicate or to copy between scenes). Materials: ' +
    'setMaterial {material: {materialId, name, shader: standard|foliage|kit|unlit|water|trim|decal, params: {...overrides}, textures: {slot: ' +
    'textureAssetId}}, assign?: {entityId, slots?}} creates or replaces one (on a model it starts from the file\'s own material and changes only what it sets); with assign the object also takes it for all of its materials (its materials "*" slot, and the named slots listed in slots, which draw before "*") in the same undo step; ' +
    'a layered material may name its texture-array layers for the layer palette with layerNames: [name or "" (its texture\'s name), …] (index i = layer i); ' +
    'Any material (or instance) may carry physical? {profile? (an engine profile ' + ENGINE_MATERIAL_PROFILES.map((p) => p.profileId).join('|') + ' or one of the project\'s), density? kg/m³ (0, ' + String(PHYSICAL_LIMITS.densityMax) + '], friction? [0, ' + String(PHYSICAL_LIMITS.frictionMax) + '], restitution? [0, 1], flowRate? (liquids, water = 1)} (absent numbers: the profile\'s, else density 1000, friction 0.5, restitution 0), gameData? (any JSON, the game\'s, never read) and ' +
    'voxel? {id 1-' + String(VOXEL_MATERIAL_LIMITS.idMax) + ' (its voxel material id, unique in the project: voxel_id_taken), use: ' + VOXEL_MATERIAL_USES.join('|') + ', kit? (a voxelKitId whose pieces its edges draw; kit_missing when none; never with liquid or gas), tileMetres? (' + String(VOXEL_MATERIAL_LIMITS.tileMetresMin) + '-' + String(VOXEL_MATERIAL_LIMITS.tileMetresMax) + ' m a texture repeat; absent 4 construction, 2 terrain/liquid), heightDepth? (0-' + String(VOXEL_MATERIAL_LIMITS.heightDepthMax) + ' m between its height map\'s 1 and 0; absent ' + String(VOXEL_MATERIAL_LIMITS.heightDepthDefault) + '), blendMetres? (0-' + String(VOXEL_MATERIAL_LIMITS.blendMetresMax) + ' m over which it blends into a neighbouring voxel material; absent: its voxelWorld\'s blendMetres, else ' + String(VOXEL_MATERIAL_LIMITS.blendMetresDefault) + '; the smaller of two wins where they meet; live, no remesh), surfaces? {wall?, floor?, ceiling?: {albedo?, normal?, orm? (plain texture assets)}} (floor and ceiling fall back to wall), gas? {color? "#rrggbb", density? 0-' + String(VOXEL_MATERIAL_LIMITS.gasDensityMax) + ' per metre at full density (absent ' + String(VOXEL_MATERIAL_LIMITS.gasDensityDefault) + ')} (only with use gas: fog or smoke, written as voxels of role gas whose shape is the density 1-15), dressing? (a dressingId: the species that grow on its surfaces; dressing_missing when none; never with liquid or gas; an instance that names another grows the same ground sparser, denser or with other plants)}: one record serves meshes and voxels. ' +
    'An instance inherits physical, gameData (top-level keys merged) and voxel fields and overrides any; a voxel variant gives its own voxel {id, …} (an instance without voxel is a mesh variant). A material naming a kit binds its id to that kit\'s pieces; a kit\'s own materials list binds only ids no material names. ' +
    'Physical profiles: setMaterialProfile {profile: {profileId, name, density?, friction?, restitution?, flowRate?, gameData?}} creates or replaces one of the project\'s (one with an engine profile\'s id overrides it field by field); deleteMaterialProfile {profileId} (refused while a material names a project-only profile). tl_content_query target="game" lists them (materialProfiles). ' +
    'a trim material carries trim {size, texelDensity, padding, rows, cells? [{name, rect: [x, y, w, h] px}] (decal cells)}; a decal material (params blend: blend|multiply|add, sortOrder -1000..1000, ' +
    'opacity, color, roughness, metalness, normalScale, aoIntensity, emissive, emissiveIntensity) draws its own map/normalMap/ormMap/emissiveMap or decal {sheet: trim materialId, cell: name} (not both). ' +
    'Mesh decals: any mesh wearing a decal material (a model mapped to one with setAssetOptions/materials, a box) draws over the surface under it — transparent, no depth written, no shadow cast, ' +
    'pushed toward the camera (lay it on or a few mm above the surface), blended by its blend, before other transparent surfaces in its sortOrder (higher on top); its UVs 0-1 cover the image. ' +
    'Static ones merge: one draw per cell per decal material. A model file\'s own material named *_decal draws as a decal with its own textures unless mapped to another material; ' +
    'a graph material is a decal when its output\'s decal field is blend|multiply|add (decalSortOrder orders it). ' +
    'Decals: a decal component {size [w,h,d] m (projects along the object\'s -Z), material (a decal material), mode?: projected|clipped, opacity? {albedo?, normal?, roughness?, metalness?, occlusion?, emission?} 0-1, ' +
    'normalFade? deg, edgeFade? [front, back], fadeDistance? m, sortOrder?, layers? (decal layer mask)}; box, model, instances, blockLayer, terrain, spline and architecture take decalLayers? (mask; absent: every layer, none on a skinned model). ' +
    'A projected decal (the default mode) is blended into the lit surfaces inside its box before they are lit, channel by channel (a channel its material has no image or value for is left alone): ' +
    `blocks, terrain, props, generated architecture, splines, instance copies alike. At most ${DECAL_CELL_BUDGET} overlap at any spot (past it the lowest sortOrder drops; Play's Problems say decal_overlap). ` +
    'A decal on a moving object (a mover, a parent) follows it. A prefab may carry a decal: scripts leave it on a surface with ctx.decals.spawn(prefabId, {position, normal, angle, scale, lifetime, entityId}) ' +
    `(presentation only, not in the simulation; past ${DECAL_TRANSIENT_BUDGET} spawned at once the oldest fade out) and ctx.decals.remove(handle | entityId). ` +
    'A clipped decal (mode clipped) is a mesh cut at load from the surfaces in its box (models, boxes, block chunks, generated architecture, splines; not terrain) and drawn as a mesh decal (its material\'s blend; albedo opacity scales it; ' +
    'sortOrder adds to the material\'s); it is clipped again when a surface under it changes, kept by a hash of its inputs, and static ones merge into the static cells; the editor\'s Inspector bakes one to a model asset (Bake to model: a GLB with a _DECAL_FADE attribute, the decal material mapped), one command: publishAsset {mode: create, kind: model, …the staged GLB\'s facts, bakeDecal: {entityId}} also maps the file\'s <material>_decal to the decal\'s material and swaps the object\'s decal for a model of the asset (one undo; refused, nothing changes, unless the object has a clipped decal and no model). ' +
    'deleteMaterial {materialId}; objects use them with setComponent "materials" {<source material name or "*">: materialId}, a ' +
    'model asset for every placement with setAssetOptions {assetId, materials: {...}|null}, a block type with setBlockType {block: {…, materials}}. ' +
    `A material instance is a material with instanceOf: <parent materialId> (a material or another instance, chains up to ${MAX_MATERIAL_INSTANCE_DEPTH}): it draws as its parent with ` +
    'the values it sets — params/textures over a shader material\'s, values: {<parameter key>: value} over a graph material\'s parameter defaults; its shader is ' +
    'its parent\'s, it has no graph or parameters of its own; any mapping, override, effect or timeline may name it, and a used instance ships resolved. A graph material adds graph: {nodes, edges, groups?, comments?} (graph kind ' +
    '"material": the graph replaces shader/params/textures at render time: it compiles to a node material in the Scene view, Play and exports; the file\'s own material is not used) and ' +
    `parameters: [{key (identifier), type: float|vec2|vec3|vec4|color|texture|data, default, min?, max?, size? (data: [w, h] cells 1-${MATERIAL_DATA_MAX}; default = the RGBA bytes every cell starts with; texture: an asset id, or per-layer slots — a list of plain texture ids, one per array layer ("" = the first filled slot\'s), assembled into one array for the views, Play and exports; an instance may change slots, an object override takes one texture), visibility?: public|private, label?, group?, tooltip?, extraLayers? (vec4 per-layer settings, e.g. the layered template's layerTiling: the values of texture-array layers 4, 5, … — a terrain reads each layer's own; absent or past its end: layer L takes component L % 4)}] ` +
    '(read by Parameter nodes {key}); its graph is then edited with graphEdit {owner: {kind: "material", id: materialId}, ops}; objects override public parameters ' +
    'with setComponent "materialParams" {<materialId>: {<key>: value}} (private ones are refused; data parameters are written by scripts: ctx.materials.setData, read by Sample data nodes). Material functions (reusable sub-graphs) are standalone graphs of kind ' +
    '"material-function" (setGraph; Function input {name, type, default} / Function output {name, type} nodes are the ports of every Function call {function: graphId} node; ' +
    'calls may not form a cycle; a function whose ports are wired in a material cannot drop them). Each scene has its own look: setEnvironment {sceneId, environment: {wind?: ' +
    `{direction: [x, z], strength, gust, gustFrequency, turbulence}, sky?: {mode: procedural|gradient|texture|color, ..., rotation? (texture skies: degrees about +Y, -${SKY_ROTATION_MAX}-${SKY_ROTATION_MAX}; turns background and sky lighting together)}, fog?: {mode: none|linear|exp2, color, near?, far?, density?}, ` +
    'post?: {toneMapping?, exposure?, bloom?, grading?: {brightness?, contrast?, saturation?, tint?, lut?, lift? -0.5..0.5, gamma? 0.2..5, gain? 0..4}, vignette?, ssao?, dof?, antialias? none|fxaa|smaa|taau (taau: temporal upscaling, WebGPU in Play and exports; SMAA elsewhere)}, wetness? (0-1: rain; materials with a Scene wetness node, the height-blended layers template, darken, shine and pool water; presets blend it), heightFog? {density (per m at its base, 0-1), color, height? (world m of the base, 0), falloff? (per m: thins with height, 0.05), start? (m from the camera with none, 0), inscatterColor? (a glow towards the sun), inscatterExponent? (1-64, 8)} (exponential height fog over the distance fog; it fogs the sky towards the horizon too; presets blend it)}} replaces that scene\'s look ({} = the engine defaults; with several scenes loaded the active scene\'s applies; tl_inspect target=project environments=true lists the looks); ' +
    `setEnvironment {environment: {quality?, qualityLevels?: [{id, name?, post?: {bloom?, ssao?, dof? (fields over the look\'s where the look has the effect on; enabled: false turns it off; never turns one on), antialias? (where the look anti-aliases; the engine's medium and high take taau)}, renderScale? ${RENDER_SCALE_MIN}-${RENDER_SCALE_MAX}, pixelRatio? ${PIXEL_RATIO_CAP_MIN}-${PIXEL_RATIO_CAP_MAX}, msaa? ${MSAA_SAMPLE_COUNTS.join('|')}, shadowMapSize? ${SHADOW_MAP_SIZES.join('|')} (largest shadow map), ambientOcclusion? ${AMBIENT_OCCLUSION_KINDS.join('|')}, lodBias? ${LOD_BIAS_MIN}-${LOD_BIAS_MAX}, dynamicResolution?, occlusionCulling? ${OCCLUSION_CULLING_MODES.join('|')} (on: cull, auto: none for now, off: draw everything in view), lighting? ${LIGHTING_TIERS.join('|')} (the level's lighting tier: low saved light only, medium live within a GPU budget, high more rays, reach and memory; sets the next five where the level leaves them out; absent: ${DEFAULT_LIGHTING_TIER}; a device with no level chosen starts at the highest level whose tier it fits: WebGL 2 low, an integrated GPU medium, a discrete one high), surfaceCacheMiB? ${SURFACE_CACHE_MIB_MIN}-${SURFACE_CACHE_MIB_MAX} (memory the surface cache, the static surfaces' light, holds around the view; absent: the tier's, ${lightingTierValues((t) => t.surfaceCacheMiB)}), surfaceLightMs? ${SURFACE_LIGHT_MS_MIN}-${SURFACE_LIGHT_MS_MAX} (GPU ms a frame lighting what changed in the surface cache, nearest first, none once settled; 0: saved light only, as on WebGL 2; absent: the tier's, ${lightingTierValues((t) => t.surfaceLightMs)}), contactShadows? (screen-space contact shadows on the sun's light with the look's post effects; absent: the tier's, ${lightingTierValues((t) => (t.contactShadows ? 'on' : 'off'))}), reflections? ${REFLECTION_QUALITIES.join('|')} (glossy surfaces reflect what the screen shows and, where a ray leaves it, the static world traced and lit from the surface cache within a GPU budget; WebGPU, with the look's post effects; absent: the tier's, ${lightingTierValues((t) => t.reflections)}), shadowAtlas? ${SHADOW_ATLAS_SIZES.join('|')} (texels a side of the depth texture every shadowed spot, point (six faces) and area light's shadow shares: largest on screen get the larger tiles, a light without room lights unshadowed; absent: the tier's, ${lightingTierValues((t) => t.shadowAtlas)})}] (lowest first; absent: low/medium/high; each unset setting is the project\'s), presets?: [{presetId, name, sky?, fog?, post?, lights?: [{entity|tag|type, color?, intensity?, direction?, groundColor?}], lightmap?: {intensity?, tint?}, wetness? 0-1}]}} (no sceneId; replaces the project\'s part whole) sets the project\'s quality levels, the level a game starts at and the presets (named looks laid over the active scene\'s, scripts switch/blend to them with ctx.environment.set(id, {blend, easing, override}) / blend(a, b, t); tl_game_observe reports environment {target, progress, weights}) ` +
    '(the foliage shader bends by COLOR_0.r); a fogVolume component {size, density, color, falloff?, heightFalloff? per m (density fades above the box bottom)}. A windZone component {shape: box|sphere, size? (box), radius? (sphere), blend? (m inside the edge), priority?, direction?, strength?, gust?, turbulence?, speed?, scale?} overrides the scene wind there (read from above; scripts: ctx.environment.setWind changes the global wind). An interactor component {radius? (m; absent: the body radius + 0.3), strength? 0-4 (1), recovery? s (1)} presses foliage-material vertices aside round any object that has it, any number of them (the camera target or ctx.camera.setSeeThrough subjects press with the defaults without it; visual only, WebGPU); a scatter or cover rule field bendAway 0-4 (1) scales how readily its copies give way. A voxelWorld component {world (a project voxel world, voxels/<world>/), ring? {loadRadius?, unloadRadius?, loadHeight?, unloadHeight?} m, collision? {radius?, height?} m, sectionEdge? 8|16|32, savedFields? [material|role|shape|wetness], decalLayers? (mask; its surfaces and kit pieces take projected and clipped decals)} names the world a scene streams (absent settings: the engine defaults); a model\'s affectsLighting? (false) stamps it into a voxel world\'s lighting occupancy. Cameras: a virtualCamera component {rig: follow|orbitPoint|topDown|fixed|rail, priority?, enabled?, target? (entity), targetOffset?, distance?, yaw?, pitch?, pitchMin/Max?, yawAction?/pitchAction?/zoomAction?/turnLeftAction?/turnRightAction? (input action names), yawStep?, turnTime?, point?, collision?, damping?, path? (rail: the entity with a cameraPath {points: [[x,y,z]...], closed?, smooth?}), progress?, railSpeed?, railMode?, fovY?, near?, far?, blend?: cut|linear|eased, blendTime?, letterbox?, shakeAmplitude?/Frequency?/Rotation?} — the enabled one with the highest priority is live (scripts: ctx.camera); tl_game_observe reports the resolved camera. Sockets: a socketAttach component {target (an entity with a model), node (a node/bone name of its model), position?, rotation?, scale? (offset in the node space), attached? (default true)} — the object rides on that node every step (scripts: ctx.sockets.attach/detach, ctx.animator(id).setSpeed); tl_game_observe reports sockets [{entityId, target, node, position}]. setLighting {sceneId, ' +
    'lighting: null} clears a scene\'s bake (bakes are made by "Bake lighting": the editor\'s Lighting window, or tl_bake_lighting; WebGPU); a probeVolume component {size [w,h,d] m, spacing? m} is kept for the earlier probe bake and not read now (the live probes stand where the scene\'s geometry and rooms put them). Animation: setAnimator {controller: ' +
    '{controllerId, name, parameters: [{name, type: float|int|bool|trigger, default?}], states: [{id, name, motion: {kind: "clip", clip: ' +
    '{assetId, clip, duration}} | {kind: "blend1d", parameter, children: [{threshold, clip, speed? (the ground speed in m/s it was authored for; with one on every child the tree reads the parameter as a ground speed and matches it)}]}, speed, speedParameter?, loop}], transitions: ' +
    '[{from: stateId|"*", to, conditions: [{parameter, op: greater|less|equals|notEquals|true|false|trigger, value?}], duration, exitTime?, ' +
    'interruption?: none|source}], entry, events: [{assetId, clip, time, name}], layers?: [{name, mask: [bone names] (empty = every ' +
    'bone), weight 0-1, weightParameter? (a float param it is multiplied by), states (motion may also be {kind: "empty"}: the layers ' +
    'under show through), transitions, entry}] (up to 3 override layers over the base layer, e.g. an upper-body attack while running; ' +
    'state ids are unique across layers), morphs?: [{target (a morph target name), parameter (a float param: its 0-1 value is the weight)}]}}; deleteAnimator {controllerId}; a model entity plays one ' +
    'with setComponent "animator" {controller, parameters?, startTime? (normalized 0-1), randomStart? (a start drawn from the random_seed and the object id), lookAt? {head: {bone, yaw, pitch (limits each way, degrees)}, neck?, chest?, target? (entity id) | point? [x,y,z], weight? 0-1, weightParameter? (float param), turnSpeed? deg/s (360)} (turns the head chain toward the target after the clips; scripts setLookTarget(id|null)/setLookPoint([x,y,z])/setLookWeight(w))}. An animation-only GLB (clips, no mesh needed) is marked with ' +
    'setAssetOptions {assetId, clipsFor: rigModelAssetId | null}; its clips then play on that model (matched by bone names) and ' +
    'controllers may name them. The old modelAnimation idle/run/airborne component becomes an animator controller when the project ' +
    'is opened. The player\'s animators get speed, grounded, velocityY and a landed trigger ' +
    'automatically; scripts use ctx.animator(entityId)?.set/trigger/state(layer?)/play(state, fade?, layer?, normalizedTime?). Input: setInput {input: {actions: [{name, type: ' +
    'button|axis1d|axis2d, map: gameplay|ui, bindings: [{kind: "key", code: KeyboardEvent.code} | {kind: "gamepadButton", button} | ' +
    '{kind: "gamepadAxis", axis} | {kind: "keys1d", negative, positive} | {kind: "keys2d", up, down, left, right} | {kind: ' +
    '"gamepadButtons1d", negative, positive} | {kind: "gamepadStick", x, y} | {kind: "pointerButton", button: left|right|middle} | ' +
    '{kind: "pointerPosition"} (axis2d: x, y 0-1 from the top left) | {kind: "pointerDelta"} (axis2d, up positive) | {kind: "pointerAxis", ' +
    'axis: x|y|wheel} (axis1d)], deadZone?, invert?, scale?}], cursor?: {gameplay?: free|locked, ui?: free|locked}} | null} (null = defaults: ' +
    'move, jump, attack, interact, pause, submit, cancel, navigate); scripts read ctx.input.value/pressed/released/held(name), ' +
    'ctx.input.pointer() / pointerPressed/Released/Held(button) and ctx.input.setCursor(free|locked|auto); the cursor hides while a gamepad drives. ' +
    'Queries: ctx.physics.raycast/overlapBox take [x, y, z] arrays in the world or {x, y} on the calling object\'s plane (setPlane; else z = 0), overlapCircle {x, y}; overlapSphere/overlapCapsule/pickAt/pickAtPointer; every one with a filter ' +
    `{tags?, layers?, exclude?}; setCollisionLayers {layers: [name...]} names up to ${MAX_COLLISION_LAYERS} collision layers ("default" is implicit) that ` +
    'collider {layers: [...]} lists. ' +
    `Light layers (${LIGHT_LAYER_COUNT}; masks are integers, bit n = layer n+1, ${LIGHT_LAYERS_ALL} = all, absent = all): box, model, instances and blockLayer take lightLayers (1-${LIGHT_LAYERS_ALL}: the layers it is in); ` +
    `a light takes lightMask (0-${LIGHT_LAYERS_ALL}: it lights only objects in one of these layers) and, directional/point/spot/area, shadowCasterMask (0-${LIGHT_LAYERS_ALL}: only objects in one of these cast its shadow); ` +
    `scripts set them with ctx.entity(id).set("light", {lightMask, shadowCasterMask}); setLightLayers {layers: [name...]} names up to ${LIGHT_LAYER_COUNT} layers by number (index 0 = layer 1, "" unnamed, up to ${MAX_LIGHT_LAYER_NAME} chars; editor labels only). ` +
    `Local lights: box, model and instances take localLights ${LOCAL_LIGHT_MODES.join('|')} (whether point, spot and effect lights reach it, per pixel, or none; absent: its material's localLights param, else pixel). The sun, ambient light and probes reach every object. ` +
    'Collider shapes: every primitive takes center? [x,y,z] m and rotation? [x,y,z,w] (its place in the object\'s frame); ' +
    '{type: "compound", shapes: [primitives]} puts several on one body; {type: "model"} is every convex part (each mesh) of the object\'s own model\'s <piece>_COL node, read when the game is built (Play/export warn collider_model when a model has none). ' +
    'A collider may sit on a child object: it follows its parents (kinematic once one of them is moved by a script, a timeline or a mover; a mesh collider stays static). ' +
    'colliderFromModel {entityId, kind: box|convex|mesh|polygon|compound} makes the object\'s collider from its model file, as the editor\'s button does (box around the render geometry, centred; convex/mesh from the _COL node, else the geometry; polygon: its XY outline as a prism; compound: one hull per _COL part) — one undo. ' +
    `Project saves (v4): setSaveSchema {schema: {version (1+), slots (1-${SAVE_LIMITS.slots}), migrations?: [{from, name}], sections?: [grid|materials|spawned|storage|dialogue], ` +
    `thumbnail?: {width, height (16-${SAVE_LIMITS.thumbnailSide} px), format: jpeg|webp, quality?}, settings?: [{key, type: bool|number|string|enum, default, label?, min?, max?, values?, ` +
    'engine?: music|sfx|ui|quality}]} | null}; scripts use ctx.saves.write(doc)/read()/save(slot, {title?, chapter?, location?, thumbnail?})/load(slot)/' +
    `delete(slot)/slots()/results()/migration(name, fn)/setting(key)/setSetting(key, value) (${SAVE_LIMITS.documentBytes / 1_048_576} MiB per slot; saves live in the browser). ` +
    'Gameplay blocks (v4; setComponent or createEntity components): mover {waypoints: [[dx, dy, dz]...] offsets, speed, mode: ' +
    'loop|pingpong|once, wait?, easing?: linear|smooth|gravity (gravity: from rest at each point, constant acceleration), startOn?: signal, stopOn?: signal (holds it), toggleOn?: signal (moves a held one, holds a moving one), reverseOn?: signal (back the way it came), active?: false (held), maxPush? 1-1000 m/s (60: how hard it shoves a player out of its way)} (with a box collider it is a moving platform that carries ' +
    'the player; startOn makes a door); trigger {size: [w, h] (box) | shape: "circle", radius m (instead of size), signal, once?, exitSignal? (sent on leaving), mode?: enter|stay (stay: the signal every step while the player is inside)}; switch {mode: interact|stand, signal, size [w, h] or [w, h, d], once?} (both dimensions); ' +
    'health {max, start?} (any object); collectible, patrol and hitbox (above); collider {oneWay: true} (jump up through, Down+Jump drops; holds only from the side its local +Y faces), depth? m (how deep a box without hz or a polygon is made; absent 1), a box shape\'s hz? m (half depth; absent: half the collider\'s depth), shape type cylinder {radius, height} (along its Y); controller {capsule: {radius 0.05-5 m, height 0.1-20 m (total, >= 2 x radius), offset? [x, y] or [x, y, z] m from the entity origin} | null} is the player\'s collision capsule (absent = radius 0.3, height 1.8, centred; every system uses it: physics, spawn clearance, triggers, collectibles, hitboxes), plus the optional movement tuning acceleration (40 m/s²), deceleration (60), coyoteTime (0.05 s), jumpBuffer (0.0667 s), jumpRelease (0.5), groundSnap (0.1 m), skin (0.01 m), autostep (false), autostepHeight (0.25 m), climbSpeed (2 m/s), climbAction? (an axis; absent: the move action\'s y), wallSlide (false), wallSlideSpeed (2 m/s), wallJump (false), wallJumpAway? (absent: run speed), wallJumpUp? (absent: jump speed), wallJumpLock? s (absent: no steering until the top of the jump) (null resets one); playerSpawn {yaw?} (v4; degrees about +Y, 0 = +Z; the character\'s face-movement models turn to it on arrival; null = none); audioSource ' +
    '{assetId (an audio asset), volume 0-1, range m, distanceModel?: linear|inverse|exponential, refDistance? m (range/4), rolloff? (1)} loops louder as the player comes near (along X), or, with setting audio_spatial 2 (or 0 in a game that does not start in a side view), through a panner with the listener on the active camera (range = its max distance). ' +
    'Scripts use ctx.signals.emit/on(name), ctx.game.counter/add/health()/setVisible(id, bool), ctx.physics.raycast/overlapBox(center, half)/overlapCircle(center, r) (1,024 queries/step), ctx.emit({kind: "pose", entityId, rotation?: {yaw?, pitch?, roll?} degrees, scale?: n | [x, y, z]}) in the transform phase for an owned entity and ctx.audio.play(audioAssetId, {volume?, loop?, pitch?, bus?: sfx|music|voice|ui, fadeIn?, entityId?, position?, distanceModel?, refDistance?, maxDistance?, rolloff?, owner?: object|scene|none, fadeOut?}) -> handle (a sound belongs to the script\'s object by default and stops, over fadeOut, when it leaves the game: its scene unloads or reloads; owner scene: with the object\'s scene, none: never) (then stop(h, fade?), fade(h, to, s), setVolume/setPitch/setLoop, playing(h), finished(h) the step after it ended; music(id|null, fade?, {owner?})/releaseMusic (scripts win over the flow\'s music until released), stinger(id, {duck?, fade?, owner?}), duck(level, s)/unduck, setBusVolume(bus, v, s), stopAll(bus?, fade?) every sound on a bus or all, returns how many), ctx.save.get/set/remove/keys (kept in the player\'s save), ctx.spawn(prefabId, {position: [x, y] | [x, y, z], rotation?: [x, y, z, w], scale?: n | [x, y, z]}) ' +
    '-> "spawn-<n>" root id or null (a copy of a project prefab in the running game only — its colliders, components and scripts work; it appears at the next step; ' +
    'at most 64 spawns per step and 16,384 spawned entities alive; a new run removes them all; saves never keep them) and ctx.destroy(spawnedId) (removes it and its children; ' +
    'an authored entity throws: hide it with setVisible); a script whose source container lists "@self" in ownedTransforms may move its own entity (each carrier, spawned copies included) with transform/pose intents in the transform phase. ' +
    'ctx.timers.after(name, seconds)/every(name, seconds) (step-counted; calling it again with the same length changes nothing, another length restarts it; ' +
    'at most 64 per script instance; a new run clears them), ctx.timers.fired(name) (true in the step it fires), ctx.timers.cancel(name); ' +
    'ctx.events also holds {type: "enter"|"exit", trigger: entityId, stepIndex} (seen the step after) for the triggers the script owns: on its own entity, below it, ' +
    'or named by one of its entityRef properties. ' +
    'Graphs (node graphs; one op set for every graph kind): setGraph {graph: {graphId, kind, name, graph: {nodes: [], edges: []}}} ' +
    'creates or renames a standalone graph (kind "test" is the framework\'s test kind; the kinds\' node catalogues, port types and conversions are in ' +
    'tl_content_query target="game" includeDescriptors (graphKinds); the graphs themselves in target="game" (graphs)); deleteGraph {graphId}; graphEdit {owner: {kind: "graph", id: graphId}, ' +
    `ops: [...]} applies up to ${GRAPH_LIMITS.ops} ops atomically as ONE undo step: addNodes {nodes: [{id, type, position: [x, y], collapsed?: true, data?: {field: value}}]}, ` +
    'removeNodes {ids} (also removes their edges), moveNodes {moves: [{id, position}]} (nodes, comments or groups), setNodeData {id, data} (replaces the node\'s data; {} = defaults), ' +
    'setCollapsed {ids, collapsed}, connect {edges: [{id, from: {node, port (an output)}, to: {node, port (an input)}, reroutes?: [[x, y]]}]}, disconnect {ids}, ' +
    'setReroutes {id, reroutes}, setGroups {groups: [{id, title, color: #rrggbb, rect: [x, y, w, h]}]} (add or replace), removeGroups {ids}, setComments {comments: [{id, text, ' +
    'position, size?}]}, removeComments {ids}. You choose the ids (1-64 of A-Z a-z 0-9 _ -, unique across the graph\'s nodes, edges, groups and comments). ' +
    'The result must follow the kind: known node types and fields, output → input between compatible port types (same type, "any", or a listed ' +
    'implicit conversion), one edge into an input unless it is multi, one edge out of a single output, fixed nodes kept, no cycles unless the kind allows them, the node budget. ' +
    'Animator controllers are graphs too (owner kind "animator"; the controllers are in tl_content_query target="game" (animators)): owner id "<controllerId>" = the base layer ' +
    '(kind animator), "<controllerId>@<n>" = override layer n (kind animator-layer), "<controllerId>#<stateId>" = a blend tree state\'s clips (kind animator-blend). ' +
    'A layer graph has the fixed nodes ENTRY (its one wire → the entry state) and ANY (Any State), one node per state (id = state id, lower case; type state {clip, asset, ' +
    'duration, name, speed, loop, speedParameter} | blend {parameter, name, speed, loop, speedParameter} | empty (override layers)) and one wire per state pair with ' +
    'transitions (connect adds one transition: exit time 1, crossfade 0.1 s; disconnect removes the pair\'s transitions; conditions and several transitions per pair ' +
    'are edited with setAnimator). A blend tree graph has the fixed OUT node and one clip node {threshold, clip, asset, duration} per child. Such an edit records the ' +
    'same setAnimators change as setAnimator (one undo step). ' +
    'A visual script is owner kind "behavior" (owner id = behaviorId, kind behavior; "<behaviorId>#<functionId>" = one of its functions, kind behavior-function; the change is graphEdit with the ops, one undo step). ' +
    'Visual effects (visual only, never part of the game simulation): setEffect {effect: {effectId, name, duration 0.01-3600 s (one cycle), loop, seed 0-4294967295, ' +
    'bounds: {center: [x, y, z], size: [x, y, z]} (culling box around the origin), parameters?: [{key, type: float|vec3|color, default, min?, max?, visibility?: public|private, label?, group?, tooltip?}], ' +
    `systems: [{systemId, name, maxParticles 1-${EFFECT_LIMITS.maxParticles}, space: local|world, graph}] (up to ${EFFECT_LIMITS.systems}, evaluation order)}} creates or replaces one (adding/removing a system = setEffect); ` +
    'deleteEffect {effectId} (refused while an effect component names it); renameEffect {effectId, name}. A system graph (kind "effect", catalogue in graphKinds) has the fixed ' +
    'context nodes spawn, initialize, update and output (a new system: those four nodes with ids = their types, no edges); each context runs a chain: connect the context\'s "then" ' +
    'output to a block\'s "in", that block\'s "then" to the next block (spawn.rate|burst|distance|event; init.position.point|sphere|box|circle|cone|line|mesh, init.velocity, ' +
    'init.velocity.direction, init.lifetime, init.size, init.color, init.color.gradient, init.rotation, init.mass; update.gravity|drag|wind|vortex|turbulence|attractor, ' +
    'update.collide.plane|depth, update.size.curve, update.color.gradient, update.velocity.curve, update.kill.plane|sphere|box|speed; output.billboard|mesh|ribbon|light); ' +
    'number/vector/colour fields of a block are also inputs of the same id fed by value nodes (value.float|vec3|color|parameter {key}|random|randomVec3|curve|gradient|attribute|time, ' +
    'math.*). Curve fields are [t0, v0, t1, v1, …] (t 0-1 ascending), gradient fields [t, r, g, b, a, …] (0-1). Edit a system graph with graphEdit {owner: {kind: "effect", ' +
    'id: "<effectId>/<systemId>"}, ops}. Objects play one with setComponent "effect" {effectId, playOnStart? (default true), params?: {<public key>: value}, signal? (restarts it), ' +
    'stopSignal? (stops spawning)}. Components may name an effect too (their descriptors\' effect fields); scripts call ctx.effects.play(effectId, {position?, entityId?, params?}) → handle and ctx.effects.stop(handle | entityId). ' +
    'Play and exports draw them (WebGPU compute on WebGPU, the CPU executor on WebGL 2 with lower caps; see tl_diagnostics renderer.effects). The effects are in ' +
    'tl_content_query target="game" (effects). ' +
    'Script libraries (shared TypeScript/JSON modules any script imports as @lib/<libraryId>, e.g. import { rules } from "@lib/combat"): setScriptLibrary {libraryId, name? (required for a new one), ' +
    'files?: [{path, text|null}]} creates a library or patches one (listed files are added or replaced, text null removes one, other files are kept; src/index.ts is what an import names; ' +
    `paths end in .ts or .json; up to ${SCRIPT_LIBRARY_LIMITS.files} files, ${SCRIPT_LIBRARY_LIMITS.fileBytes / 1024} KiB each); a changed library recompiles every published script that imports it in the same command (refused with the compile error ` +
    'naming the script if one no longer compiles, or behavior_trust_unacknowledged {sourceDigest} until acknowledgeBehaviorTrust acknowledges the library\'s new digest); ' +
    'deleteScriptLibrary {libraryId} (refused while a published script imports it). A script may also import .json files of its own source (import data from "./data.json"). ' +
    'Edits larger than one request (the 64 KiB cap) or across several libraries are staged: op stageScriptLibrary {stageId?, libraryId, name?, files?} (no expectedRevision; ' +
    'the setScriptLibrary patch shape, and a file larger than one request comes in pieces: {path, text, append: true} adds to the staged file; without stageId it opens a stage and answers its stageId, the libraries staged and their digests; {stageId, discard: true} drops it) adds ' +
    'one patch at a time without changing the project, then commitScriptLibraryStage {stageId} commits every staged library in one revision and one undo step, recompiling each ' +
    'published script that imports a changed library once (the answer\'s libraryStage.compiled); acknowledge the staged digests first as for setScriptLibrary. ' +
    'Each library is its own shared module in Play and exports (compiled once, minified and tree-shaken; scripts import it instead of carrying a copy). ' +
    'The libraries are in tl_content_query target="game" (scriptLibraries). ' +
    'Block layers (grid levels built from blocks): setBlockType {block: {blockId, name, variants: [{model: {assetId, piece?}} | {prefab} | {color: "#rrggbb"}, weight?, uv?], ' +
    'shape: full|half|ramp|stairs|custom|none (collision; ramps/stairs rise toward +Z), boxes? (custom: [x0,y0,z0,x1,y1,z1] in 0-1), solid?, footprint? [x,y,z] cells, ' +
    'rotations? [0,90,180,270], metadata? {field: value}, materials?, uv? model|world (world: texture coordinates from the layer position in metres, box-mapped per face, so a texture runs across cells; a variant may set its own; absent: the model\'s own), live? (each prefab look spawns its prefab per cell in the game), oneWay? (the player jumps up through it and lands on top; down + jump drops through), ' +
    'placement? cell|edge (edge: an edge piece standing on the edge between two cells — wall, door, window, fence; drawn at the edge\'s bottom centre with its +X along the edge and +Z facing across it; shape full|half (a slab across the edge) |custom|none; no footprint; rotations 0|180), blocking? (edge pieces: false lets passage through; an open edge never blocks and has no collider), kits? {themeName: {block, variant?, variants?: [look per own look]}} (themes in the editor: what it shows under a theme — another block type of the same placement and footprint; a theme is every type\'s entry under one name)}} / deleteBlockType {blockId}; setCellFields {fields: [{key, type: bool|enum|int|float|string, default?, values? (enum), min?, max?, color?, label?}]} ' +
    '(the cell metadata schema); an entity gets setComponent "blockLayer" {cellSize: [x,y,z] m (x = z: cells are square from above), bounds: {min: [x,y,z], max: [x,y,z]} cells (max exclusive), metadataOnly?, collision?, planeZ? (not read; kept from the removed 2D backend), ' +
    'maxSlope? (degrees: characters do not walk up steeper parts of the layer; surface queries call them not walkable), ' +
    'smoothAngle? (degrees 0-180, the crease angle of the tops: tops meeting at the same height at less than it are shaded smooth across cells and chunk edges, sharper edges stay hard; 0 or absent: flat-shaded), ' +
    'topSubdivision? 1|2 (2: sloped tops drawn cut 2×2 with the inner heights blended from the corners; collision keeps the corners\' two triangles), wallPaint? (true: walls have paint of their own, see editBlocks paint target walls; absent: walls show the top paint above them), ' +
    'cutaway? {regions?: [{region, when?}], planes?: [row], fade? seconds (default 0.25)} (drawing only: a listed region\'s cells are hidden, with a fade, while the camera\'s target stands under it — within its columns, below its lowest row — or, with when, while the target is inside that other region; a plane hides every cell from its row up while the target is below it; scripts force zones with ctx.grid.setCutaway(layer, region or "#row", true|false|null) and name the subject with ctx.grid.setCutawaySubject/setCutawayPoint; collision, queries and shadows are unchanged), ' +
    'kits? [{kit, region?}] (themes in the editor: one for the whole layer, one per region at most: its blocks are drawn, collide and spawn as their types\' theme swaps without changing the cells — a dungeon and its burnt state share one layout; a region\'s kit wins where it swaps; scripts change them with ctx.grid.setKit(layer, kit | null, region?), saved with the grid), ' +
    'walk? {from? region, maxStep? m, maxDrop? m, headroom? m, field? (a bool cell field: only tops where it is true are walked), diagonal?} (the defaults of ctx.grid.walkNeighbours/path/reachable — places to stand are block tops with headroom on a walkable slope, steps rise or drop at most maxStep/maxDrop where two tops meet and never cross an edge piece that blocks; absent: half a cell height up and down, one cell height of headroom — and from: the region the Problems check walks from, listing places that cannot be walked to), ' +
    'vertexAO? 0-1 (corner shading: per-vertex ambient occlusion where neighbouring blocks close a corner in, taken from the indirect light; 0 or absent: none), ' +
    'rules? [material rules, layers 0-3, see editTerrain] (painted at every vertex when chunks are meshed, walls and tops by their own slope; the paint\'s unpainted share — a top\'s layer 0, a wall point\'s layer 1 — shows them, hand paint stays over them), ' +
    'scatter? [scatter rules, layers 0-3, see editTerrain] (copies on the highest tops, baked into each chunk\'s scatter by the layer\'s edits; editBlocks {kind: "bakeScatter"} bakes every chunk after the rules changed; {kind: "scatter", rule, at: [x, z, …] columns, radius cells, erase?} is the scatter brush)} ' +
    '(its position is the min corner of cell 0; a root at identity rotation and unit scale). A prop may carry setComponent "blockFootprint" {layer?: layer entity id, size?: [x,z] cells, set: {field: value}} ' +
    '(the metadata the cells beneath it take: any command that places, moves, turns or deletes the prop, or sets this component, writes it into the cells it now stands on and clears it from the cells it left, in the same undo step; ' +
    'its result change lists footprints: [{entityId, chunks, regions}] for the layers written). editBlocks {entityId, edits: [...]} edits one layer as one undo step ' +
    '(its change: chunks, regions, cells changed, and rebased: the columns whose top row moved, when it had surface or sculpt edits) (cells are {block?, rot? 90|180|270, variant?, ' +
    'corners? [h, h, h, h] (a sloped top of a single-cell full block: the corner heights −x−z, +x−z, +x+z, −x+z in cell heights 0-4, steps of 1/64; above 1 reaches into the empty cells above), meta?}; ' +
    'boxes are [x0,y0,z0,x1,y1,z1] max exclusive): {kind:"fill", box, cell|null, mode?: set|keep|replace}, {kind:"cells", at: [x,y,z,...], cell|null}, ' +
    '{kind:"array", origin, size: [w,h,d], palette: [cell|null,...], data: [count, index, ...] run-length, x fastest then z then y, index -1 leaves a cell}, ' +
    '{kind:"replace", match: {block: id|null, rot?, variant?}, cell|null, box?}, {kind:"meta", set: {field: value|null}, box?|at?, occupiedOnly?} (paint metadata; empty cells become metadata-only cells), ' +
    '{kind:"flood", at, cell|null, connectivity?: xz|xyz}, {kind:"column", at: [x,z,...], delta: ±n, cell?} (raise/lower), {kind:"stamp", stampId, at, rot?, mirror?: x|z, mode?}, ' +
    '{kind:"copy", box, to, rot?, mirror?, move?, mode?} (copy/move/mirror a selection), {kind:"region", regionId, op: set|add|remove|delete|rename, boxes?, to?} (named regions), ' +
    '{kind:"heightmap", png: base64 greyscale PNG, origin: [x,z], y, scale (cells for white), cell, keepAbove?, colors?: {png, map: [{color, cell}]}} (import a heightmap; the colour map picks each column\'s cell), ' +
    '{kind:"surface", columns: [x, z, h, h, h, h, ...] (column top corner heights −x−z, +x−z, +x+z, −x+z in rows: 3.25 = a quarter cell over row 3\'s bottom), cell?} (sloped terrain: each column grows or shrinks to its corners), ' +
    `{kind:"sculpt", op: raise|lower|smooth|flatten, at: [x, z] (columns; vertices at whole numbers), radius (${SCULPT_LIMITS.radiusMin}-${SCULPT_LIMITS.radiusMax} cells), strength (raise/lower: cells at the centre; smooth/flatten: blend 0-1), height? (flatten: rows), cell? (grows empty columns)} (a terrain brush dab; the editor sends a stroke as its dabs). ` +
    `{kind:"paint", at: [x, z] (columns), radius (${PAINT_BRUSH_LIMITS.radiusMin}-${PAINT_BRUSH_LIMITS.radiusMax} cells), strength (0-1 per dab at the centre), channel (0-3: a material layer, its weight grows and the others give way; 4: wetness), falloff?: smooth|linear|constant, erase?, target?: tops|walls|both (absent: tops), y? (rows; the brush centre's height, needed for walls)} ` +
    '(the layer\'s surface paint, stored per chunk; a painted layer\'s chunk meshes carry it as COLOR_0 = the four layer weights and COLOR_1.r = wetness, which a graph material reads — e.g. the height-blended layers template on a block type mapped {"*": materialId}; ' +
    'walls: points about 0.5 m apart on exposed wall faces within the radius by 3D distance, drawn when the blockLayer has wallPaint: true — unpainted walls show layer 1 (the second, also where only top rules apply), the top\'s paint wraps over the lip and fades one point down). ' +
    '{kind:"edges", at: [x, y, z, axis, ...] (axis 0: the x line x = X, the −x side of cell (x, y, z); 1: the z line, its −z side; one past the bounds along the axis is the far border) | box (every edge on its outline or inside it), edge: {block (an edge piece type), rot? 0|180 (faces −x/−z), variant?, open? (a door: no passage blocked, no collider)} | null, mode?: set|keep} (edge pieces; ctx.grid.edge/blocked/setEdge/setEdgeOpen at run time; tl_content_query target="blocks" box lists them). ' +
    'The change names the chunks [cx,cz] (16×16 columns) and regions touched; read cells back with tl_content_query target="blocks". Keep each request under 64 KiB (use boxes and runs). ' +
    'setBlockStamp {stamp} or {stampId, name, entityId, box} (save a selection) / deleteBlockStamp {stampId}. ' +
    'Kits (editor-side: what a level style is built from, as one project item; a build does not ship them): setKit {kit: {kitId, name, description?, thumbnail? (texture asset), trimMaterial? (a trim sheet material), ' +
    'presets? [architecture preset graph ids], blockTypes? [blockIds], pieces? {slot: [{assetId (model), piece? (node name), weight?}, …]} (1-' + String(KIT_LIMITS.piecesPerSlot) + ' weighted pieces a slot; standard slots ' + KIT_STANDARD_SLOTS.map((s) => s.slot).join(', ') + ', or any id-syntax name)}} ' +
    'creates or replaces one (one undo); deleteKit {kitId}. A kit names its parts, never copies them: a part may be in several kits, deleting a part is never refused for a kit, and what a kit names that the project lacks is a problem (tl_diagnostics). ' +
    'A blockLayer and an architecture component may name their kit (kitId; absent: none). Not the same as a block type\'s kits (shown as Themes in the editor: the swaps a layer or region shows). ' +
    'Voxel kits (a material type\'s detail pieces for voxel worlds, one project item each, shipped whole with a build): setVoxelKit {kit: {kitFormat: ' + String(VOXEL_KIT_FORMAT) + ' (a newer format is refused), voxelKitId, name, version (the kit\'s own revision, a positive integer), materialType (id: wood, stone, …), ' +
    'materials? [voxel material ids 1-' + String(VOXEL_KIT_LIMITS.materialIdMax) + ': a test binding], slots {caseId: {meshes: [{mesh: {assetId (model), digest (the GLB version\'s 64-hex sourceDigest), node?}, rotation? (cube rotation 0-23, absent 0), weight? (0, ' + String(VOXEL_KIT_LIMITS.weightMax) + '], absent 1), mirror? (true: drawn mirrored across its case\'s run, a handed piece\'s other hand)}, …], gameData?}} (every case of the catalogue is a slot, every slot optional: one left out draws nothing; one mesh may fill every slot), ' +
    'jitter? (0-' + String(VOXEL_KIT_LIMITS.jitterMax) + ', absent 1: how far every piece moves into the solid and twists), trimLayout? (id; absent: no trim sheet), sheetLayout? (the kit\'s own sheet instead: {size px, pxPerMetre, regions: [{id, kind field|strip|profiled|cap, metres, y: [top, end), x? (caps)}]}; its strips get world-anchored U, the kit check reads it), wallTopFill? (a roof kit\'s: true closes the slabs of its roofs down onto the walls under them, the wall tops cut to the underside; absent false: stepped wall tops), gameData? (any JSON: the game\'s break, sound, physics … data, kept and shipped as given, never read by the engine)}} ' +
    'creates or replaces one (one undo); deleteVoxelKit {voxelKitId}. Slot ids are the case catalogue\'s; unknown fields are refused. A kit uses one texture set for every piece (the kit check). Which of a slot\'s meshes a piece draws follows the project setting voxel_piece_seed. A material without a kit draws plain voxel edges. tl_content_query target="game" lists them (voxelKits). ' +
    'Dressings (what grows on voxel materials, one project item each; a voxel material names one in voxel.dressing): setDressing {dressing: {dressingFormat: ' + String(DRESSING_FORMAT) + ' (a newer format is refused), dressingId, name, species: [{model (a model asset id), class: ' + DRESSING_CLASSES.join('|') + ' (cover: grass, flowers, reeds, pebbles, made near the camera from the voxels and never stored; large: trees, bushes, boulders, stored and placed by no engine code yet), ' +
    'density (' + String(DRESSING_LIMITS.density.min) + '-' + String(DRESSING_LIMITS.density.max) + ' candidates per m2), spacing? (m between its copies; a cover species at most ' + String(DRESSING_LIMITS.coverSpacingMax) + ', a large one ' + String(DRESSING_LIMITS.spacingMax) + '), scale? [min, max] (absent [1, 1]), yaw? (0-360 degrees of random turn, absent 360), align? (0 upright - 1 along the ground\'s normal, absent 0), seed? (a whole number), ' +
    'conditions? {material? [voxel material ids], role? [terrain|wall|floor|roof|foundation|stair|pillar], slope? range (degrees 0-' + String(DRESSING_LIMITS.slopeMax) + '), height? range (m), sky? (true: open sky only; false: under cover only), wetness? range (0-' + String(DRESSING_LIMITS.wetnessMax) + '), waterDepth? range (m of liquid standing on the surface; {max: 0}: dry ground only), materialEdge? range (m to the nearest surface of another material), construction? range (m to the nearest built cell; both distances 0-' + String(DRESSING_LIMITS.distanceMax) + ', and ' + String(DRESSING_LIMITS.distanceMax) + ' also means none nearer), noise? range (0-1) with scale (m) and seed?}}, …]}} ' +
    'creates or replaces one (one undo); deleteDressing {dressingId} (refused while a material names it: dressing_missing). A range is {min?, max?, fade?}: 1 inside, fading to 0 over fade past an end; a species grows at the product of its conditions as a share of its density; a condition left out is any. The species are ordered: an entry\'s place in the list is part of its seed. Unknown fields and conditions are refused. tl_content_query target="game" lists them (dressings). ' +
    'Project UI (drawn by the game host over the view, in Play and exports): setUiDocument {document: {uiDocumentId, name, layer? (-100..100), modal?, focus? (takes keyboard/gamepad focus; default modal), ' +
    'actionMap? (gameplay|ui: the only input map active while it has focus), theme? (uiThemeId), scale? {reference: [w, h], mode: fit|width|height|cover (fills the view, the box larger than it)|expand (fits, the box grown to the view\'s shape)}, styles? {name: style}, icons? {name: {asset: texture, rect?: [x, y, w, h]}}, ' +
    'tweens? {name: {kind: fade|slide|scale|stamp, duration 0.01-10 s, delay?, easing?: linear|easeIn|easeOut|easeInOut|back, from?, to?, direction?: left|right|up|down, distance?}}, showTween?, hideTween?, initialFocus? (widget id), onCancel? (action), root: widget}} ' +
    `creates or replaces one (whole JSON, ≤ ${UI_LIMITS.documentBytes / 1024} KiB, ≤ ${UI_LIMITS.widgets} widgets, depth ≤ ${UI_LIMITS.depth}); deleteUiDocument {uiDocumentId}; setUiTheme {theme: {uiThemeId, name, styles, icons?}}; deleteUiTheme {uiThemeId}. ` +
    'A widget: {type: panel|stack|grid|text|image|bar|button|list|input, id?, anchor? [0-1, 0-1], pivot?, offset? [x|{bind}, y|{bind}] (px), opacity? 0-1|{bind} (with its children, over the style), rotation? degrees|{bind} (about the pivot; a flowed child its centre), size? [w|null|{bind}, h|null|{bind}] (a bound axis is the px number the view model holds), stretch?: x|y|both, margin? [l, t, r, b], grow?, style?: name|[names], css?: style, ' +
    'visible?/enabled?: bool|{bind}, focusable?, sounds? {click?, hover?, focus?: audio assets played on the ui bus; also on a style (base) and the document (the default)}, nav? {up, down, left, right, next, prev: widget ids}, worldAnchor? {entity: id|{bind} | point: [x, y, z], offset?, clamp?, margin?, indicator?: child id}, onFocus?, children? (panel anchors them; stack direction row|column, gap, align, justify, wrap; grid columns, cellSize), ' +
    'text (rich: [b] [i] [color=#hex] [size=N] [icon=name], {path} values, {action:name} the glyph of an input action), image {image: texture|{bind}, slice? [t, r, b, l], fit?, tint?}, bar {value, min?, max? (numbers or {bind}), direction?: right|left|up|down, shape?: linear|radial, fillColor?, fillStyle?, startAngle? (radial, degrees, 0 = up: a number or {bind})}, ' +
    'button {text?, children?, onClick}, list {items: {bind}, template: widget ($item.x, $index in its bindings), itemKey? (a field of each item: the item keeps its widgets and focus wherever it moves; absent: kept by index), direction?: row|column|grid}, input {value?, placeholder?, maxLength?, onSubmit}}. ' +
    'A style (never raw CSS): color, background, backgroundImage (texture) + slice, opacity, font (a font asset or sans|serif|mono|rounded), fontSize, bold, italic, align, lineHeight, letterSpacing, padding, radius, borderWidth, borderColor, textShadow, shadow, and hover|focus|pressed|disabled variants. ' +
    'An action: {do: "event", name, value?} (a UI event for scripts on the next input frame), {do: "engine", action: resume|pause|reloadScene|loadScene|unloadScene|continue|settings|load|save|back|setSetting|mute|unmute|rebind|cancelRebind|resetBindings|open (restartLevel, newGame and quitToTitle are deprecated: they restart the whole run and write a Problems line; a game reloads, loads and unloads scenes and builds its own new game and title; nextScene, a move along the shell scene list, is deprecated too: a game changes levels with loadScene/unloadScene or ctx.scenes.load/unload and picks the look with ctx.scenes.setActive), screen? (open: title|pause|settings|controls|save|load), scene? (reloadScene: the scene to reload, absent: the active scene; loadScene/unloadScene: the scene, required), slot?, setting?, value?, step?, input? (rebind/resetBindings: the input action), device?, index?, part?, policy? swap|refuse|allow}, ' +
    '{do: "show"|"hide"|"toggle", doc}, {do: "play", tween, widget?}. Bindings read the scripts\' view model (ctx.ui.set(path, value)); $flow.* reads the host values (the shell screen, volumes, slots, counters, health, prompts). ' +
    'The game shell: setShell {shell: {screens?: {title|pause|settings|controls|save|load: uiDocumentId}, simulate?: {screen: pause (default: no steps) | scripts (the scripts outside behavior groups keep stepping, physics and grouped scripts held)}, hud?: [uiDocumentId], scenes?: [{scene, spawn?}], pause?, status?} | null} draws its menus and HUD with UI documents (save/load use the project saves); HUD bindings read $flow.counters.<name>, $flow.health.<objectId>.current|max, $flow.prompts (generated from the input actions) and $flow.shell (screen, scene, canContinue, saves.<n>.label, note); tl_game_observe reports shell {screen, scene, hud}. Scripts: ctx.ui.set/get/clear, show/hide/isShown, play, focus(doc, widget, index? (the list item)), view() {width, height, aspect, pixelRatio} (also $flow.view), events()/event(name). ' +
    'They are in tl_content_query target="game" (uiDocuments, uiThemes); tl_game_observe reports ui {shown, screen, focus, actionMap}. ' +
    'Text widgets may also take content: {bind} (rich text from the view model) and reveal: number|{bind} (a typewriter); an action {do: "dialogue", input: advance|choose|skip|auto|backlog, value?} is a dialogue input. ' +
    'Dialogue: setDialogue {dialogue: {dialogueId, name, graph?}} creates (graph absent: a Start node) or renames a conversation; its graph is owner kind "dialogue" (owner id = dialogueId, graph kind dialogue) edited with graphEdit: ' +
    'nodes start (fixed), entry {name}, line {speaker (speakerId|$binding|""), expression, text (rich text, {var}/{$binding} values, [pause=0.5]), voice (audio asset), auto: default|on|off}, choice (outputs options → option nodes, none), ' +
    'option {text, condition, effects, once}, branch {condition} (outputs true/false), set {effects}, signal {name, value, wait}, wait {seconds}, jump {dialogue, entry}, end; wires port "next". ' +
    'Conditions: variables, $bindings, numbers, "texts", true/false/null, ! not, * / %, + -, < <= > >=, == !=, && and, || or, seen("nodeId"); effects: "name = value; count += 1; x -= 2". ' +
    'deleteDialogue {dialogueId}; setSpeaker {speaker: {speakerId, name, color? #rrggbb, portraits? {expression: texture}, defaultExpression?, voiceProfile?, blip? (audio), blipEvery?, blipVolume?}}; deleteSpeaker {speakerId}; ' +
    'setDialogueSettings {settings: {textSpeed? (chars/s, 0 instant), autoAdvance?, autoDelay?, duck? (music/SFX level under a voice), backlog?, voiceMaxLateMs? (1000: how late the voice of a line whose file is not ready may still start, else the line plays silent), document? (uiDocumentId; absent: the engine document "tl-dialogue"), theme?} | null}. ' +
    'Scripts: ctx.dialogue.start(id, {entry?, node?, bindings?}), advance, choose, skip, setAuto, resume, stop, current, events, get/set variables, seen, history. ' +
    'Game modes: setModes {modes: [{modeId, name, inputMaps? (gameplay|ui|input.maps names; absent: every map — actions of other maps read as released), camera? (a virtualCamera object, live over priorities while the mode is), ' +
    'ui? (uiDocumentIds shown while active), groups? (behavior groups that tick; absent: all), ungrouped?: tick|pause, pause? (engine pause allowed, default true), pauseScreen? (uiDocumentId drawn while paused; absent: the engine panel), ' +
    `timeScale? (${MODE_LIMITS.timeScaleMin}-${MODE_LIMITS.timeScaleMax}), physics?: run|hold, enter? {blend?: cut|linear|eased, blendTime?, fade? (uiDocumentId shown for fadeTime s), fadeTime?}}]} replaces the whole list (the first is the start mode); ` +
    'setBehaviorGroups {groups: [names]}; an object joins a group with setComponent behaviorGroup {group}; setInput input.maps [names] adds project input maps. A UI action {do: "mode", mode} switches from a button. ' +
    'Scripts: ctx.modes.current/previous/is/switch(id, {blend?, blendTime?, fade?, fadeTime?})/events()/entered(id?)/exited(id?)/time() (a switch applies at the next step; enter/exit events in that step); ' +
    'ctx.lifecycle.respawn(spawnId?)/setSpawn/spawnPoint (restart() is deprecated: ctx.scenes.reload(sceneId) puts a scene back as authored - its copies gone, its scripts started over, its sounds stopped; kept objects, ctx.save and counters stay). tl_game_observe reports mode {current, previous, since, pending, pause, inputMaps, timeScale, physics, modes} and paused. ' +
    `Timelines (sequencer, played in the simulation step): setTimeline {timeline: {timelineId, name, duration (s, ≤ ${TIMELINE_LIMITS.duration}), slots? [{name, entity? (default binding)}], markers? [{name, time}], skipAction? (input action), playOnStart?, playOnSignal?, ` +
    `tracks: [{trackId, type, name?, muted?, target? (a slot: transform|animator|activation|material|materialSwap|character), keys: [{time, …}]}]}} creates or replaces one (≤ ${TIMELINE_LIMITS.bytes / 1024} KiB, ${TIMELINE_LIMITS.tracks} tracks, ${TIMELINE_LIMITS.keys} keys each); deleteTimeline {timelineId}. Track types and key fields: ` +
    'camera {camera: slot | release: true, blend: cut|linear|eased, blendTime, progress: [from, to] (rail), easing} (track end: release|keep, endBlend, endBlendTime); transform {position, rotation (quaternion), scale, easing}; ' +
    'animator {kind: set|trigger|play, name, value, fade, layer}; audio {kind: music|release|stinger|sfx, asset, fade, volume, loop, duration, at: slot} (track releaseMusic); dialogue {dialogue, node, wait}; effect {effect, duration, at, position, params}; ' +
    'activation {active}; signal {name, onSkip: fire|drop}; fade {value 0-1, color, easing}; letterbox {value 0-0.5, easing} (track hold); wait {action, timeout} (stops until the action is pressed); material {value} (track param, material); mode {mode, blend, blendTime} (switches the game mode like ctx.modes.switch; skip applies the last); environment {preset, blendTime}; ' +
    'character {mode: place|walk with position, facing (degrees about +Y), run (walk), enabled} (a player character: placed, walked to the mark by its own controller, turned, switched off/on; the player\'s input is held while the track plays unless track playerInput; skip lands walks on their marks; scripts: ctx.character.place/walkTo/walkState/stop/turn/setEnabled). ' +
    'Easing (linear|step|easeIn|easeOut|easeInOut) shapes the move from the previous key. Scripts: ctx.timeline.play(id, {slot: entityId}) → handle, pause/resume/stop/skip (every track\'s end state)/seek, state/time/isPlaying, events() (started, ended, marker; next step), ended(h), marker(name). ' +
    'They are in tl_content_query target="game" (timelines); tl_game_observe reports timeline {screen {fade, opacity, letterbox}, playing, events}. ' +
    'Voxel worlds (a project\'s folders voxels/<world>/): createVoxelWorld {world, start?} makes one (tl_docs "op.createVoxelWorld"): world a new folder name (lower case, digits, - and _; refused world_exists when that folder is there), in the engine\'s storage (32-cell chunks, stacked 256 m region tiles: not a choice); ' +
    'start absent or {kind: "empty"} writes a world with no voxels; {kind: "flat", height (m), material (a voxel material id whose use is terrain, else material_not_terrain), min [x, z], max [x, z] (m)} writes ground of that material over the rectangle with its surface at height, reaching down through the chunk the surface lies in and two chunks below (metres in whole 0.5 m cells); ' +
    'no expectedRevision (a new world has none; it starts at revision 0). It is one step on the project\'s undo line: undo removes the folder (refused world_in_use while the world holds an edit made after it: undo that first), redo writes the same bytes; its far cache is built after it. Point a scene at it with a voxelWorld component {world}; read it back with tl_content_query target="voxels" (a world built end to end over MCP: tl_docs "guides/voxel-world-agent"). ' +
    'editVoxels {world, command} applies one stroke (the voxel edit command format: ' +
    'v 4: brush, fill, stamp, set, dig, flood or copy; tl_docs "op.editVoxels" and type.VoxelEditCommand; v 2 and v 3 commands are read as before). ' +
    'copy {v: 4, grid, min [x, y, z], max [x, y, z] (the source cells, inclusive), to [x, y, z] (the cell the box\'s min corner lands on), turn? 0-3 (quarter turns about up, counter-clockwise from above: a cell at (x, z) of a box W cells along x lands at (z, W-1-x), the box\'s x and z extents swap), mirror? x|z (across the turned box\'s middle), move? true (the source cells the copy does not write over are left air), skipAir? true (air in the source writes nothing)} ' +
    'copies a box of cells within one grid (the world\'s, or a structure\'s: grid; never between grids or worlds, and nothing is kept between commands: send the box again to paste again); every source cell is read before the first write, so boxes that overlap are exact. ' +
    'It copies the world\'s own cells only: a stamped prop\'s cells are its object\'s (the prop overlay), large plants their dressing\'s, so neither is copied; a water or fog body whose reach the copy meets follows it in the same step. ' +
    'The work bound counts the chunks of both boxes (a copy 4 km away touches two sets, not the box round them): past it over_budget. One undo step; redo gives the same bytes. ' +
    'flood {seed [x, y, z] cell, level (cells), value {material, role: 2 liquid | 10 gas, or material 0 role 0 to drain}, reach (cells: sideways from the seed\'s column and in rows under it), fade? (metres, a gas: full density that far under the level, none at it)} fills the open cells joined to the seed under the level; ' +
    'one that would pass its reach or the world\'s edge is refused flood_leaks with leaks [{at [x, y, z] metres, kind reach|world, cells}] and writes nothing (flood_blocked: the seed is not in open space); it follows no later edit (a lake that follows the ground is a waterBody, a bank of fog of any width that follows it a fogBody). ' +
    'A brush\'s mode is place, add, dig, paint, smooth (no voxel: relaxes the ground\'s surface; a gas voxel: that gas\'s density) or flatten (height in cells, no voxel: the ground toward that plane); smooth true is a soft rim; built cells are never moved. ' +
    'The gas brush: gas {voxel: a gas (role 10), density 1-15} writes the gas into open cells only (air, or that same gas: ground, built cells, openings, liquids and another gas stay), each at density × its coverage (smooth true: the soft rim\'s; false: whole inside), never lowering a denser cell; ' +
    'degas {density 1-15, no voxel} lowers every gas cell under the brush, of any material, by density × its coverage (to air at none) and touches nothing else; both feed the gas part alone. ' +
    'A paint whose voxel leaves role out {material, wetness} keeps each cell\'s role. ' +
    'writeKitTestScene {world, origin [x, y, z], material} empties a box from origin and builds every case of the kit case catalogue in it from voxels (beams and banisters a row a role, a column a case; the edge, roof-edge and damage cases in a fixed sampler beside them: a notched block, gable, hip and L roofs, a wall with a cell at each damage stage; ' +
    'one change, one undo), all built cells in material (a kit\'s bound material draws its pieces); its answer adds scene {min, max, labels [{cell, roleName, caseId, section}]}. ' +
    'They change the world\'s files, not the project\'s: a world keeps its own revision, and expectedRevision is optional there (when given, the world\'s revision: a stale one is refused revision_conflict with currentRevision). ' +
    'The project\'s one undo and redo take them back and apply them again in order with scene edits: tl_command undo / redo (expectedRevision the project\'s) steps the newest edit of either kind; a voxel step answers {ok, op, revision (the project\'s, unchanged), voxels: the world\'s answer}; a stroke its world no longer holds (the world read again, closed or deleted) is skipped and listed in skipped; a new edit of either kind ends the redo of both. ' +
    'The answer names the world\'s revision, cells changed, the chunks [cx, cy, cz] to read again, the cell box the edit can have touched (and boxes, the two apart, for a copy that moves), the derived parts made stale, ' +
    'the region files rewritten with their tags, how many of the world\'s edits can be undone and redone, and its stroke id; a request id sent again answers the first answer (duplicated true). ' +
    'The connected editor gets the same as a voxelsChanged event. A stroke over the undo budget of one edit is refused (over_budget: split it), ' +
    'one that changes nothing with no_change, and files changed outside the backend with world_changed (the world is read again; send the edit again). ' +
    'Structures (buildings that write their own grid of a voxel world): a voxelStructure component {world, footprint [{id, points [[x, z], …]}], storeys, storeyHeight, foundationDepth, roof {shape flat|gable|hip, overhang, axis x|z}, materials {wall, floor, roof, foundation, stair}, openings [{id, polygon, edge, storey, at, width, height, sill, prop?}], stairs [{id, polygon, from, at [x, z], facing}]} (cells of its grid; tl_docs "component.voxelStructure") on an object in the scene holding its world\'s voxelWorld object: createEntity or setComponent with it makes one (the backend gives it the next free grid and anchors its definition), a setComponent of its fields regenerates its voxels (hand edits kept where they fit), pasteEntities copies its grid with its voxels and overrides, deleteEntity empties its grid; each is one undo step with its voxels, and the answer adds voxels [the world\'s stroke: structures [{grid, cells, kept, absorbed, misfits [{x, y, z, at}]}]]. ' +
    'Its transform is its grid\'s place (a turn about the vertical axis only: a tilt or a scale is refused); moving it rewrites no voxel. editVoxels with command.grid = its grid edits it by hand (kept as its overrides). regenerateStructures {} writes every structure an older generator wrote again (one undo step; no_change when none). ' +
    'Large plants: a material\'s dressing\'s large species grow on its ground as a generated set (lists a 256 m tile in voxels/<world>/plants/, each plant stamped into the prop overlay, never scene objects), made again when the ground, the dressings or the props round them change; overrides: plantsErase {world, plant}, plantsMove {world, plant, at, yaw, scale}, plantsAdd {world, dressing, species, at, yaw, scale}, plantsRestore {world, plant} (plant: a candidate key <dressing>:<species>:<ix>,<iz>, or +<n> for an added one; one undo step each). ' +
    'Water bodies: a waterBody component {world, level (metres), material (a liquid voxel material id), reach? (metres, default 256)} on a root object of its world\'s scene, the object\'s position its seed (tl_docs "component.waterBody"): making, changing, moving or deleting it writes its water as part of that one undo step (deleting takes its water with it), and a stroke or a structure written inside its reach writes it again in the same step; the answer\'s water {box, chunks, parts, bodies [{entityId, status filled|breached|seed_blocked, cells, leaks [{at, kind, cells}], via local|whole}]} says what the water did (breached: it would pass its reach or leave the world, so the basin holds none and the places it leaks are listed; nothing is written past the reach). ' +
    'Fog bodies: a fogBody component {world, size [width, height, depth] metres, material (a gas voxel material id), density 1-15, fade? (metres over which the density falls to none toward the box\'s four sides and top; 0 a hard box; default 1)} on a root object of its world\'s scene, the object\'s position the box\'s bottom centre, axis-aligned (rotation and scale not read; tl_docs "component.fogBody"): its gas fills the open cells in the box (air and its own gas; never ground, built cells, openings, water or another gas), each at round(density × min(1, d / fade)), d the metres to the nearest side or the top; two bodies over a cell: the denser wins. Making, changing, moving or deleting it writes its gas as a writeFog stroke after the water\'s in that one undo step (deleting takes its gas with it; fog of its gas painted inside its box is its own and written over), and a stroke, structure, spline or water written inside its box writes it again in the same step; no reach, no leak: a box of any width is one body. ' +
    'Splines that write voxels: a spline component\'s voxels section {kind road|path|river, material (the surface\'s voxel material, or a river\'s liquid), bed? {material, depth}, shoulder? {width, slope}, clear?} (tl_docs "component.spline") on a root object of a scene holding one voxelWorld object writes into that world: a road or path at the curve\'s height (its surface, its bed, its shoulders cut and filled to the ground by slope, air cleared above), a river from the curve\'s height down its depth (its mouth inside a water body\'s reach written as the body\'s water at its level); making, changing, moving or deleting the spline (or its section) gives back what it replaced and writes again, one undo step; hand edits on it are kept by the fit rule; the answer adds voxels [a writeSplines stroke: splines [{entityId, cells, putBack, written, recordBytes, kept, absorbed, leftAlone [{x, y, z, at}], misfits [{x, y, z, at}]}]], leftAlone naming cells edited since it wrote them (not put back). ' +
    'Returns the new revision on success, ' +
    'or a structured error (e.g. revision_conflict with currentRevision). Read-only queries use ' +
    'tl_inspect/tl_content_query, not this tool.',
  tl_content_query:
    `Bounded, read-only content queries. target="assets" pages the asset catalog (limit ≤ ${CONTENT_ASSETS_LIMIT_MAX}, default ${CONTENT_ASSETS_LIMIT_DEFAULT}); ` +
    'target="asset" returns one record with assetId (includeVersions optional); target="prefabs" pages prefab ' +
    'summaries (includeEntities optional; stage=true with prefabId returns the prefab opened on its own: its objects, whose ids ' +
    'tl_command edits name to change the prefab itself, as the editor\'s prefab edit mode does); target="behaviors" pages behavior summaries (includeDeclaration ' +
    'optional; includeTrust adds trust: every acknowledged script source digest with its revision); target="integrity" returns the bounded content-integrity report (each asset\'s file in the game folder is ' +
    'ok / changed / missing); with check=true the backend first brings the catalog in step with the game folder, as the editor\'s ' +
    '"check files" does (a file moved together with its .tlasset sidecar keeps its asset, a changed file is imported again, the ' +
    'import cache is made whole; the changes are ordinary undoable commands) and returns what it did as `check`; it checks the resource and scene files too ' +
    '(check.resources: a file moved outside the editor is followed, one added or copied comes in — a copy gets a new id from its file name, a copied scene\'s objects new ids — ' +
    'a changed resource file is reloaded and a removed one leaves the project, all in one undoable importResources; a changed or removed scene file, a resource file that no longer ' +
    'reads or validates, or one removed while something uses it pauses the project on that file as an external change does); the report pages with limit and offset ' +
    '(total and nextCursor), and problems=true keeps only the entries that are not ok; target="game" returns the ' +
    'full normalized `content.game` block (the v3 `queryGameConfig`, or null; includeDescriptors adds the ' +
    'component and content descriptor registry: every field\'s type, unit, range, default, label, tooltip and ' +
    'Scene handle, ~120 KB); target="projectFiles" lists one ' +
    'folder of the game folder (dir relative to the folder holding thirdlight.json; subfolders and .glb/.fbx/.wav/.ogg/.opus/.mp3/.flac/.png/… ' +
    'files) for tl_content_upload projectPath; target="blocks" reads block layers: without entityId the layers ' +
    '(component, cell count, memoryBytes = what its cells take in memory in a game, no count of layers or cells bounds it; chunks, regions; sceneId optional), with entityId one layer — chunks [[cx,cz],…] in their stored ' +
    'form, box [x0,y0,z0,x1,y1,z1] its cells as [x,y,z,paletteIndex] with each value\'s effective metadata, or region (its ' +
    'boxes and cells). target="terrain" reads terrains: without entityId each terrain (tileSamples, spacing, heightRange, tiles, tilesWithData, ' +
    'storedBytes, memoryBytes = what its tiles take decoded in a game; sceneId optional), with entityId one terrain with tileRows [{x, z, data, storedBytes, memoryBytes}] and, ' +
    'with points [[x, z], …] (world, up to 1024), the surface there {height, normal, slope, layers, weights, hole} (height null: off the terrain or a hole), with scatter {box?} its stored scatter copies. target="surface" reads the ground at points [[x, z] (the top) or [x, y, z] (at or below), …] (sceneId optional: absent, every scene) from whichever block layer or terrain is there, ' +
    'as a game\'s ctx.surface reads it: {source: blocks|terrain, object, height, point, normal, slope, layers, weights (0-1, strongest first), wetness, cell?, block?} or null. ' +
    'target="voxels" reads voxel worlds with no editor or game running, through the backend\'s own open worlds (a region file is read when a read reaches it; nothing is kept): without world the project\'s worlds [{world, revision, extent {min, max} metres (the box its listed region files span), regions, grids [{id, regions, overlay, place}], overlay (prop overlay files), bakeLevel, far {current, why?}, residency (what the backend holds of it)}]; ' +
    'with world: points [[x, y, z] (the cell there and the surface under it) | [x, z] (the top), …] (up to 1024) answers each {at, cell {grid (0 the world, else a structure\'s), cell, material, role, roleName, shape 0-15, wetness} (a structure\'s cell where it is not air, else the world\'s; stamped props composed), surface {grid, at, height, slope, material, role, roleName, wetness, sky, water {top, depth, material} | null, gas {bottom, top, density, material} | null, materialEdge?, construction? (distances: true)} | null, damaged? (a listed region file that cannot be read)}, as a game\'s ctx.voxels.get and surfaceAt read it; ' +
    'past the listed region files is air; heights {min [x, z], max [x, z], step} the top surface\'s height on that grid of columns (at most 1024; heights row by row in z, null where nothing stands); plants {tiles [[tx, tz], …]} the large plants of those 256 m tiles as the editor reads them (each plant\'s key for plantsErase/plantsMove). Rooms and paths are read in a running game (ctx.voxels). target="materials" pages the materials {materialId, name, graph, problems: [{nodeId?, severity, message}]} - ' +
    'a graph material\'s compile problems as the editor\'s Problems tab shows them, checked by the backend when it loads the project and after every change ' +
    '(materialId: one; withProblems: only broken ones; total, withProblems counts). target="index" pages the project index: every asset, ' +
    'resource (prefab, material, behavior, library, graph, ui, uitheme, dialogue, timeline, effect, animator, envpreset, kit, voxelkit — each its own file in the game folder) and scene ' +
    'as {kind, id, path, name, labels, address?, refs} (kind, id, label, address filter; loadable: true = only those with an address or a label; ' +
    'referencing: what names that id; text: a part of the name, id or file, any case; labels: [every one]; badges: [every one] the materials with those badges ' +
    '(mesh, voxel, kit, liquid, decal, graph: derived from the records); folder: "assets/props" the entries whose file is in that ' +
    'folder of the game folder ("" its top), recursive: true also in its subfolders; sort: name|kind|path, descending; folders: true adds folders: [{path, name, hasFolders}] ' +
    'the subfolders of folder). Never returns bytes.',
  tl_content_upload:
    'Stage and inspect a source file over the real backend content routes (no filesystem bypass): creates a ' +
    'bounded upload stage, uploads ≤ 1 MiB frames, and returns the bounded import proposal (or the structured ' +
    `import_rejected error carrying the ordered diagnostics). dataBase64 ≤ ${CONTENT_STAGE_MAX / 1_048_576} MiB decoded. The command that ` +
    'commits the content is submitted separately with tl_command (publishAsset), so dedup precedes any stage lookup. ' +
    'Every imported file is kept in the game folder next to a .tlasset sidecar (the asset\'s id, kind, import settings): uploaded bytes ' +
    'are written to assets/<name>.<ext> when publishAsset commits them (the change records the path). projectPath instead inspects a ' +
    'file already in the game folder where it is (nothing is copied): the result carries sourcePath, which the publishAsset args must ' +
    'include. Give exactly one of dataBase64 or projectPath. An FBX (either way) is converted to GLB by Blender on ' +
    'the server first: the result then carries convertedFrom (not sourcePath), which the publishAsset args must include; the GLB is kept ' +
    'in the import cache (git-ignored, made again from the FBX when missing). ' +
    'kind "texture" takes a PNG, JPEG, WebP or a Basis Universal KTX2 (ETC1S/UASTC with its mips; a 2D array is a texture array); ktx2 "color"|"normal"|"data" is an ' +
    'import setting of a PNG/JPEG/WebP: the image is the file, the KTX2 encoded from it is kept in the import cache. ' +
    'pack (instead of dataBase64/projectPath) makes a KTX2 texture from texture assets already in the project (PNG/JPEG/WebP/KTX2), channel by channel — ' +
    'several layers make a texture array (graph materials sample a layer: Sample texture / Normal map / Triplanar "layer"); layers that are each a whole UASTC KTX2 of one size and mip count are joined as stored (joined: true), ' +
    'otherwise a KTX2 is transcoded (or its lossless PNG read) and the layers encoded once, packedFrom.reencoded[i] true where layer i was encoded again from a lossy KTX2; the result carries packedFrom, which the publishAsset args (kind "texture") must include. ' +
    `kind "font" inspects a TrueType (.ttf), OpenType (.otf), WOFF2 or WOFF font (<= 4 MiB) for the project UI; publish it with kind "font". ` +
    'jobExport imports an asset tool\'s job export: a folder or a .zip holding a GLB and manifest.json {name, files: [{path, role, digest (sha256 hex)}], triangles?, lods?} ' +
    '(exactly one file with role "model", a .glb; every listed file is checked against its digest; other roles are checked, not imported). jobExport {path} names a folder or .zip in the game folder; ' +
    'jobExport {} with dataBase64 uploads a zip, whose listed files are written into a new assets/<name>/ folder. The result is the model\'s proposal (plus sourcePath: include it in the publishAsset args) and jobExport {name, files, triangles?, lods?, inspected {triangles}, warnings}; commit with publishAsset kind "model". ' +
    'writeTo "assets/voice/line-001.ogg" with dataBase64 writes the file into the game folder at that path instead of inspecting it (its folders are made; never over another file, ' +
    'never into a hidden folder or the project\'s own files): upload a folder file by file this way, then import it with tl_command importAssets {folder}. ' +
    'addPack "basic-kit" (alone) adds an engine content pack as the project\'s own items through ordinary commands — the Basic Kit: its trim sheet\'s maps and door and window models published into assets/basic-kit, the trim material, presets, block types and the kit — as one undo step; a project that already has any of its ids is refused (pack_present), so changed copies are never replaced.',
  tl_bake_lighting:
    'Bake a scene\'s lighting: the editor\'s Scene view (the connected browser, else a headless editor; WebGPU) runs the live lighting until it settles and saves it ' +
    'as the scene\'s bake — the surface cache\'s light of its static surfaces (block layers, generated architecture, static models) and its probes, in texture assets — ' +
    'what WebGL 2, the low quality tier and exports draw, and what live tiers start from. The same run as the Lighting window\'s "Bake lighting" (its changes go through the commands: ' +
    'publishAsset, setLighting). Lights\' modes decide what is saved: baked lights\' direct light and bounce, mixed lights\' bounce (their direct light stays per pixel), realtime lights nothing. ' +
    'sceneId must be the scene the editor has open (scene_not_open otherwise). Waits for the bake (timeoutMs, default 20 minutes) and returns what it saved; a bake still running when it stops ' +
    'waiting is reported with its jobId (call again with jobId to wait on). One bake at a time per project (bake_busy).',
  tl_content_job:
    'Read one bounded content job by its jobId (a bounded uploaded/inspected job record). Unknown jobs are ' +
    'job_not_found (404); an expired/late job is job_expired (503) and its result is never applied.',
  tl_input_exercise:
    'Run a bounded, step-indexed semantic action sequence against an explicitly presented play session in ' +
    'exclusive test-input mode (physical input is suppressed and cleared; it clears on completion/stop/disconnect). ' +
    `frames ≤ ${INPUT_RELAY_MAX_FRAMES} ascending by stepOffset, body ≤ ${INPUT_RELAY_MAX_BODY_BYTES / 1024} KiB; each frame {stepOffset, steps?, actions?, pointer?, gamepad?, ui?} (input frame version 2: ` +
    'no fixed move/jump channels). Gaps are neutral: a step no frame covers has no action, no pad and no new pointer sample. ' +
    `steps (run length, 1-${INPUT_RELAY_MAX_STEPS}): the frame holds for that many steps - its first step as written, the rest its continuation ` +
    '(pressed becomes held, released none; the pointer keeps its place and held buttons without movement, wheel or edges; ui only on the first step); ' +
    `frames must not overlap and the last frame ends by step ${INPUT_RELAY_MAX_STEPS} (60 s at 120 Hz). ` +
    'actions {<action name>: {v, x?, y?, p: none|pressed|held|released}} - the character ' +
    'controller reads its move and jump actions (default names move and jump: move {v: -1..1} walks along x, or {v, x, y} ' +
    'for a 2D move where a 3D character walks along (x, y) relative to the camera; jump {v: 0|1, p}), scripts read any action ' +
    'with ctx.input; an action absent from a frame is released. Optional pointer: {x, y (0-1 of the view, 0,0 top left), dx?, dy?, wheel?, buttons?, pressed?, released? ' +
    '(masks: 1 left, 2 right, 4 middle), over?, locked?} (a frame without one keeps the last position and held buttons; a button ' +
    'going down between frames is a click - ctx.input.pointerPressed, ctx.physics.pickAtPointer). The pointer goes through the UI hit test first: ' +
    'over a project UI element (a button, an input, a modal backdrop, the engine pause panel - tl_game_observe ui.elements lists their rectangles) ' +
    'the game reads ctx.input.pointer().overUi true and does not see that press; a left press and release on one button clicks it (its UI event rides the next frame). ' +
    'gamepad: a virtual standard gamepad {buttons: [0-1 by standard index: 0 A, 1 B, 9 start, 12-15 D-pad up/down/left/right; down at 0.5], axes: [left x, left y, right x, right y] -1..1} ' +
    'read through the project\'s input bindings like a real pad (its move/jump and every action bound to pad buttons or axes; its D-pad, A, B and start also drive menus); ' +
    `a frame without one: the pad at rest; explicit actions win over the pad's. ui: 1-${RELAY_MAX_UI_EDGES} of ${RELAY_UI_EDGES.join('|')} - ` +
    'menu edges on the frame\'s first step, as the keys: they move the focused UI document\'s focus, submit/cancel it, and pause (a game shell or a game mode). ' +
    'restart: true restarts the game first (the replay: start scenes, every object as authored) and the frames begin at the new run\'s first step - ' +
    'run the same frames with restart twice and compare tl_game_observe run.lastInput.digest (the run digest right after the last applied step) to check a run against its replay. ' +
    'hold: true holds the game right after the last step (run.lastInput.held) until the next exercise, which begins at exactly the next step - ' +
    'observe, decide and go on step-exactly whatever the time between calls (tl_game_control debugResume lets it go too). Returns the applied ' +
    'step range plus the pinned snapshotId/buildId, or the structured session_unavailable outcome when no browser is ' +
    'connected (never a simulated success). No DOM injection, no eval.',
  tl_instance_buffer:
    'Publish an instance-set buffer: the placements of many copies of one model, drawn with ' +
    'instancing as ONE entity (foliage, rocks, repeated detail). transforms is a flat list of 10 numbers per copy ' +
    `(position x y z, rotation quaternion x y z w, scale x y z; local to the entity), 1-${INSTANCE_BUFFER_INLINE_MAX} copies. Returns ` +
    '{digest, count}; then create the entity with tl_command createEntity {kind:"group", components:{instances:' +
    '{asset:{assetId}, buffer:digest, count}}} or setComponent "instances". Publishing changes no project state. ' +
    'Give digest instead (an instance set\'s buffer) to READ its copies ({digest, count, transforms}; sets of up to ' +
    `${INSTANCE_BUFFER_INLINE_MAX} copies) - to move, turn, scale, delete or add single copies, edit that list, publish it and setComponent "instances" ` +
    '{buffer, count} (one undo step; the editor\'s copy editing does exactly this; to paint or erase many copies on a surface use tl_command paintInstances).',
  tl_game_control:
    'Submit one bounded game-control command (replay (restart the game: the start scenes, every object as authored), mute, unmute, clearSave (forget the game\'s saves in this browser), or loadScene / unloadScene with ' +
    'sceneId - the same request a script makes with ctx.scenes; debugPause / debugResume / debugStep hold the simulation at a step boundary, ' +
    'release it, or run exactly one step while held - the visual-script debugger; tl_game_observe shows debug {paused, hit {behaviorId, entityId, nodeId, stepIndex}}; ' +
    'debugCommand with name and args runs a project debug command - one a script declared with ctx.debug.command(name, {description, args: [{name, type: number|string|boolean, optional}]}, handler?) - ' +
    'inside the next simulation step as part of its input (a recording replays it; tl_game_observe lists debugCommands {registered, applied [{stepIndex, name, args}]}); ' +
    'refused (game_command_invalid) when no script declared it or the args do not match); ' +
    'setQuality with level draws the play at that quality level from now on (one of the project\'s environment.qualityLevels ids, else low | medium | high) to compare levels in one session - presentation only (not the simulation\'s input, not the player\'s saved setting); refused (game_command_invalid) when the project has no such level; tl_diagnostics renderer.quality {level, levels, source, pixelRatioCap, shadowMapSize, shadowAtlas, lodBias, keyShadowMapSize}, renderer.render {ambientOcclusion, renderScale, occlusionCulling, …}, renderer.occlusion {setting, path, source, occludees, tested, culled, …} and renderer.environment {passes, samples} show what it draws; ' +
    '{signal: name} (command signal) emits a signal as a script\'s ctx.signals.emit would - switches, movers, timelines, effects, event sounds and scripts see it in the step the call rides on - sent as the engine\'s signal debug command (input of the next step: a recording replays it; debugCommands.applied lists it); signals carry no value, so value is refused; ' +
    'all go to an explicitly presented play ' +
    'session. expectedRunId is an optional optimistic guard (<snapshotId>#<replayEpoch>); a mismatch is refused ' +
    'with game_run_stale and no command is applied. The result is the preview\'s exact accepted result (identity ' +
    'tuple + play state running|paused|failed); replay restarts the game and answers once the restart is applied: runId is then the new run ' +
    '(<snapshotId>#<replayEpoch>, the epoch counting the restarts of this play, a script\'s too) and restart {state: applied, atStep (the step the new run began at)}; ' +
    'when the game takes no step in time (paused, held by the debugger, a busy page) it answers restart {state: pending} with the runId the restarted run will have - the restart still applies at the next step (tl_game_observe runId shows it); with no connected/presenting browser the contracted session_unavailable is returned - ' +
    'never a fabricated success. Body <= 4 KiB; no gameplay simulation, no eval.',
  tl_game_observe:
    `Read one bounded observation document (<= ${GAME_OBSERVATION_MAX_BYTES / 1024} KiB) from an explicitly presented play ` +
    'session: `state` running|paused|failed (paused: the engine pause holds the simulation: a menu, the pause panel, a game mode; failed: an engine error stopped the run - a physics or module failure, a script\'s prepare/instantiate at the start - and it takes no more steps, not even a replay: start a new play; `error` {code, message, stepIndex?, moduleId?} names it, tl_diagnostics runtime.errors has its source line; a script that throws while the game runs only switches that script off on that object: the state stays running and runtime.errors lists it once with its entityId), stepIndex, simTime, `player` {x, y, z} (the controller object\'s position; the first one\'s when there are several), `players` [{id, x, y, z}] (a game with several player controllers, local co-op: each one, in order), ' +
    '`scenes` {loaded, loading}; the observation is bounded and carries no ' +
    'GLB/WAV bytes, base64 media, authoring token or locator capability; `animators` maps each animated entity to its ' +
    'current animator state; `counters` the named counters (collectibles and scripts add to them); `health` every object\'s health {objectId: {current, max}}; `shell` {screen, scene, hud} the game shell; `spawned` {count, ids (first 64)} the live entities scripts spawned; `audio` (once scripts used ctx.audio or a panned audio source plays; the Web Audio graph state, not heard sound) voices [{handle (0: an audio source, see key), assetId, bus, state playing|pending|stopping, loop, gain, rate, pan? (-1 left..1 right of the listener), distanceGain?, distance?, position?}] (first 24; voiceCount all), music {owner script|shell, assetId, playing, duck}, buses {sfx, music, voice, ui}, listener {position, rotation} (the active camera), panningModel, late {started, dropped, recent: [{handle, assetId, outcome started|dropped, lateMs, maxLateMs, waitedFor? file|unlock}]} (script sounds whose file was not ready when played: started late, or dropped past their maxLateMs); with entityId, `behaviors` {entityId, scripts: [{behaviorId, properties: [{key, label, type, visibility, value}]}]} — the values the entity\'s running scripts read, private ones included (read-only); `renderer` {requested, source, backend, api, state, reason} the renderer backend that draws the play and why; `effects` {executor: webgpu|cpu, caps {particlesPerSystem, particlesTotal, instances, sortLimit}, playing, particles, refused, lights} the visual-effect player (WebGPU compute on WebGPU, the CPU fallback on WebGL 2; presentation only); `simulation` {mode: worker|single, transport: message|shared|null, isolated} where the play runs its simulation; `saves` (a project with a save schema) {slotCount, storage, slots: [{slot, title, chapter, location, playSeconds, savedAt, version, bytes, thumbnail? {type, width, height, bytes}, damaged?}] (the first 32 used slots), settings (the project settings document)}; `run` {stepIndex, runStep (steps since this run began: the start or the last restart), digest (the run digest now: transforms, counters, hidden and switched-off objects, script-written fields, looks, poses, loaded scenes and spawned copies, the camera, the UI model, materials, environment, mode), lastInput? {fromStep, toStep, runStep, digest, restarted, held? (the game holds there: an exercise with hold)} (the run digest right after the last tl_input_exercise\'s last step)} - the same input after a restart gives the same lastInput digest at the same runStep; `pointer` {x, y, buttons, over, locked, overUi?} the pointer the simulation read last (overUi: over a UI element); `ui` (a project with UI documents) {shown, screen, hud?, focus, actionMap, values|valueKeys, elements: [{doc, widget, type, index?, rect: [x, y, w, h] (fractions of the view, 0,0 top left), hit? (a pointer press there goes to the UI: buttons, inputs), disabled?, focused?}] (the shown widgets with an id or that take the pointer, first 48 within 4 KiB) - aim tl_input_exercise pointer clicks at a rect\'s centre}; `resources` {resident: {kind: {count, bytes}} (kinds bytes, model, texture, clip, audio (decoded), audio-bytes (kept compressed, decoded per play), audio-stream (streams playing), font, image, effect-model: what is loaded from assets now, freed when the last scene, object or sound holding it goes), loading, loads {kind: n}, frees {kind: n}, failed, waiting (let go, freed after this frame), handles (script asset handles open: ctx.assets.load until ctx.assets.release), open? [{handle, key, state loading|ready|failed, assets, error? (why it failed)}] (first 32), notReleased? [same] + notReleasedCount (handles a run ended with, e.g. a restart: released then; not releasing a handle keeps its assets in memory), textures? {budgetBytes, residentBytes (streamed textures, each GPU copy, plus fixedBytes: the textures that do not stream), streamedBytes, fixedBytes (incl. the images inside model files), embedded? {count, bytes, resources, largest: [{kind, key, count, bytes}]} (images inside model files; a model\'s own resident.model.textures), over, loading, upgrades, drops, textures: [{id, width, height, levels, tail, resident (the largest mip level held, 0 = full size), wanted (the level its size on screen asks for), copies, bytes}]} (texture streaming)}. timeoutMs 250-15000 (default 5000). ' +
    'sections [names] returns only those parts besides the header (ok, ids, runId, revision, observedAt, stepIndex, simTime, state, error, inputMode, sound), e.g. ["player", "mode", "scenes"]; ' +
    'an unknown name is refused (field_value) with the valid ones. An observation over the bound is trimmed rather than refused: copies of one row are folded into one row with count, firstStep, ' +
    'entityIds; then lists lose their oldest rows (longest list first); then whole parts are left out, largest first; the header never; trimmed {lists, omitted, merged} names what went, by path, with counts. ' +
    'With no connected/presenting browser the contracted session_unavailable is returned; a relay that exceeds ' +
    'timeoutMs is game_relay_timeout (503) - never a simulated value. A play that ended answers play_not_found with ended {reason, presented, at, detail?} and a message saying why (e.g. it ended before it was presented because the editor page reloaded).',
  tl_sessions:
    'List the (bounded) authoring sessions for the project.',
  tl_play_start:
    'Start a play session for the project from the current revision. Requires a connected editor ' +
    'browser (an active authoring session); with none, the backend opens a headless editor (else session_unavailable). ' +
    'Pass sessionId (from tl_sessions) to require a specific browser session. Returns ' +
    'playSessionId + the frozen snapshotId/revision on success. expiresAt is when the play ends unless something uses it (the inactivity limit, 30 minutes: an observe, input, screenshot or diagnostics ' +
    `call pushes it forward); playContent.expiresAt is the same time and moves with it, so the game can load scenes for as long as the play runs, and for ${PLAY_CONTENT_GRACE_SECONDS} s after it is stopped (one that ends by itself takes its content with it). ` +
    'Test/debug starts (the editor\'s "Play from..." sends the same): ' +
    'sceneId - start there (the scene loads with the start scenes and the character starts at its first player spawn); ' +
    `variables - {key: JSON value} the scripts read with ctx.save from step 0 (<= ${PLAY_START_VARIABLES_MAX} keys, <= ${PLAY_START_VARIABLE_MAX_CHARS} characters each); ` +
    'save - a project save document {format: "thirdlight.save", formatVersion: 2, version, playSeconds?, doc, sections?, world?: {scenes, activeSpawn, listedScene, character: {position, velocity, facing?} | null}} (a project with a save schema; <= 1 MiB; loaded at the first step, older versions migrated; world puts the game back at the saved scenes and where the character stood when the game keeps it: world in the save schema sections, or the deprecated default without legacyWorld: false; a document without world still loads) or saveSlot 1-99 (a project slot of the Play page); ' +
    'mode - the game mode the run starts in (checked against content.modes; ignored and noted in start.notes when the project has none). ' +
    'Variables apply at the start and again at every restart (replay, a shell\'s new game). threads - worker|single: where this play\'s simulation runs. ' +
    'The result echoes the resolved start; tl_game_observe reports start {ok, applied | reason}. ' +
    'Before building, the file check imports again every asset file changed on disk (as Unity refreshes before Play, without asking); the result\'s check is that check\'s report ' +
    '(as the file check\'s check): check.reimported [{assetId, file, version, reason file_changed|converted_again, oldDigest, newDigest}], check.failed, check.rebuilt; ' +
    'each re-import is also a Problems line (code asset_reimported, tl_diagnostics). ' +
    'A missing asset file a start scene draws refuses the start, naming every missing file at once in error.missingFiles [{assetId, kind, path, inStart, code}]; ' +
    'missing files no start scene draws are stood in for (magenta box, checker texture, silence) and listed in the result\'s placeholders.',
  tl_play_stop:
    'Stop an active play session by its playSessionId.',
  tl_diagnostics:
    'Without playSessionId: the project\'s recent problems (failed commands, import/compile/Play/' +
    'export failures, external file edits, a material whose graph has new problems, code material_graph_problems; asset files found missing or back, codes asset_files_missing / asset_files_found; ' +
    'assets a file check imported again with old and new digests, code asset_reimported; placeholders a Play stood in, code play_placeholders; a project upgraded on open, code project_upgraded) and whether editing is paused, ' +
    'plus materialProblems [{materialId, name, problems: [{nodeId?, severity, message}]}] - the graph materials that have problems now (the backend compiles them at load and after each change), ' +
    'and missingFiles {total, offset, files: [{assetId, displayName, kind, path, usedBy: [{kind scene|prefab|material|effect|animator|asset|project, id}]}]} - the asset files missing from the game folder now (listed at the first read and after each file check; ' +
    'the first page here, every page from GET problems/missing-files). A Play refused for missing files names every one in error.missingFiles [{assetId, kind, path, inStart, code}]; ' +
    'a Play whose missing files no start scene draws starts with placeholders (magenta box, checker texture, silence) listed in its result\'s placeholders. With playSessionId: bounded ' +
    `runtime diagnostics (≤ 16 KiB) from that play's connected preview; sections [names] returns only those parts (${PLAY_DIAGNOSTICS_SECTIONS.join(', ')}; ` +
    'runtime holds the errors and logs; an unknown name is refused with the valid ones). A longer report is trimmed, never refused, and keeps the errors longest: copies of one row (the same error on 16 objects, the same effect row) become one row with count, firstStep and entityIds; ' +
    'then the other lists lose their oldest rows (longest first); then runtime.errors its oldest log lines; then whole parts are left out, largest first; the oldest errors go only when the errors alone outgrow the bound. ' +
    'trimmed {logEntries, errorEntries, lists, omitted, merged} names what went, by path, with counts. Its renderer block names the backend ' +
    'that draws (renderer.backend legacy|webgpu|webgl2, renderer.state) and why (renderer.reason); renderer.effects is the ' +
    'visual-effect player: executor webgpu|cpu with its caps, what plays, refused plays, unknown effect ids, per-effect executor and why an effect runs on the CPU on WebGPU. ' +
    'startTimings is where the start went (stages in ms from the page\'s time origin, the first frame, slow frames after it, each scene loaded since) and buildTimings the backend\'s part. ' +
    'resources is what the play holds from assets (as tl_game_observe resources: resident count and bytes per kind, loads, frees, open and not released script handles, textures against the texture budget, textures.embedded the images inside model files counted there); ' +
    'profile (only when named in sections, e.g. sections ["profile"]): the frame profiler\'s digest (≤ 6 KiB) - tier, hz, frameRateCap, intervalMs; ' +
    'threads.page|sim|jobs {meanMs, categories [{category, meanMs, worstMs, budgetMs, use}]} (own ms a frame per budget category against the tier\'s frame budget; jobs: one worker\'s frame), overBudget ["thread/category"], ' +
    'counters {drawCalls, triangles, instances, pageHeapMiB, textureMiB, geometryMiB, voxels, queues}, gpu {timestamps, shares {render, compute} - pass shares, never ms at a cap - , room}, ' +
    'spikes {kept, worst {reason interval|page|sim, ms, thresholdMs, agoS, top.page|sim|jobs [{name, category, ms}]}} (the worst long frame kept and its longest spans per thread), cost {pageSpansPerFrame, nsPerSpan}; the editor\'s Profiler tab shows the whole profile. ' +
    'gpu and gpuMeasure (only when named): the GPU time per pass category on the play page (WebGPU; WebGL 2 answers state unavailable). sections ["gpuMeasure"] STARTS a measurement unless one runs (it takes about two minutes and loads the GPU past its frame-rate cap: measure nothing else meanwhile) and answers its state at once; sections ["gpu"] reads it, starting nothing. ' +
    'State {state idle|unavailable (reason)|running (step, steps, doing, runningS, last)|failed (error, last)|done}; a result (done, or last) is {agoS, seconds, intervalMs, resolutionMs (the smallest ms it tells from none), frameMs (the whole frame\'s GPU ms at the busy clock), ballast, ' +
    'categories [{category near|far|shadows|lighting|post|effects, ms (null: below resolution), medianMs, spreadMs, belowResolution, lowerBound, passes}], absent (categories with no pass on the page), budget {tier, rows [{budget render|lighting|effects|other, budgetMs, categories, ms}]}}. Poll gpu every few seconds until done. ' +
    'assetReads {reads, bytes} the asset files read so far and catalogReads {files, bytes} the runtime catalog files read so far (a scene load reads its scene and dependency file, an asset named by id its entry shard). ' +
    'runtime.errors holds the last script logs (code behavior_log) and errors (32 rows; copies of one are one row with count, firstStep and stepIndex the newest, entityIds the first 4 objects; log lines never take more than half when errors need the room); an entry with a compiled position (at, frames) also has source (and sources) ' +
    '{behaviorId | libraryId, path, line, column}: the place in the project\'s own script or library file. ' +
    'runtime.messageQueue (present once a ctx.messages.send was refused) {refused, firstRefusedStep, lastRefusedStep, perStepLimit, warning}. ' +
    'runtime.blockMemory (while a block layer is loaded) {bytes, layers: [{entityId, chunks, columns, cells, bytes}] largest first}: what the layers\' cells take in memory (a layer has no cell cap; this bounds it). ' +
    'audio is why a play is silent: unlock {state locked|unlocked|blocked|unsupported, reason?, context none|suspended|running|closed, muted, hidden} (locked until the player\'s first key press or click in the game), ' +
    'playing {music {assetId, playing, waitingFor? unlock|muted|file}, voices, byBus, loops, pending, list}, started (by bus), skipped (by why: muted, locked, not_ready, decode_failed, not_registered, voice_cap, context_closed, stale_run), late {started, dropped, recent} and notes (the newest, naming the sound). ' +
    'A play that ended answers play_not_found with ended {reason, presented, at, detail?} and why in the message; one that ended before it was presented is also in the problems.',
  tl_playtest:
    'A headless play-test - play the game from its start with an input script and report what happened as JSON ' +
    '(node tools/playtest.mjs <game folder> runs the same from the command line, and also runs a driver: the project\'s own Node module that plays step by step). ' +
    'With no editor open the backend plays in its headless editor. ' +
    'Each run begins with a restart of the game (start scenes, every object as authored, the start variables set again) and every exercise holds the game after it, so runs are step-exact; ' +
    'runs per threading mode (runs 1-8, default 2) and threads (project: the project setting (default), worker, single, both) - runs with the same input must agree, in the worker and on a single thread alike. ' +
    'frames: the input script - tl_input_exercise frames {stepOffset (from the run\'s first step, 0), steps?, actions?, pointer?, gamepad?, ui?}, ascending, over up to 432000 steps ' +
    '(sent as several exercises split between frames; gaps are neutral; a pad or pointer button held across a split presses again). ' +
    'observe: {fields? (dot paths into the tl_game_observe document; default state, player, counters, scenes, ui.values), atSteps? (also right after these run steps; not inside a frame\'s run), entityId?}. ' +
    'sceneId, mode, variables: the start (as tl_play_start). The game runs at its step rate (a minute of play takes a minute); timeoutMs bounds the whole test (default 600000). ' +
    'Returns {ok, input, runs: [{threads, run, simulation, playSessionId, observations: [{runStep, digest (the run digest), fields}], runStep, digest, errors (script errors and logs), errorCount}], deterministic, mismatches}; ' +
    'a failure {ok: false, error {code, message}, runs (finished before it)}. A game that starts paused (a title screen) is refused: start it past the title (sceneId); a game that fails (an engine error; a script that throws only switches itself off and is listed in the run\'s errors) ends the test with playtest_game_failed and the error.',
  tl_screenshot:
    `Capture a bounded screenshot (PNG data URL ≤ ${SCREENSHOT_DATA_URL_MAX / 1_048_576} MiB, maxWidth ${SCREENSHOT_MAX_WIDTH_MIN}–${SCREENSHOT_MAX_WIDTH_MAX}) from a play session's ` +
    'selected connected browser preview. Fails structurally if the play is not presented or the ' +
    'editor browser is not connected; a capture the preview cannot make says why (error.cause and ' +
    'message: e.g. screenshot_failed, bridge_message_refused, render_not_ready). A PNG over the bound comes back smaller (see width). ' +
    'A capture asked before the play\'s renderer drew its first frame (right after the start) waits for that frame within half the relay timeout; past it the answer is render_not_ready. ' +
    'The game\'s UI documents and overlays (fades, letterbox, menus) are drawn over the frame as the player sees them; ui: false captures the rendered frame alone. ' +
    'The answer is two content blocks: the capture\'s JSON (width, height, snapshotId …; image names the PNG\'s type and base64 length) and the PNG itself as an MCP image, ' +
    'so a client that shows images to the model can look at it.',
} as const;

export type ToolName = keyof typeof TOOL_DETAILS | 'tl_docs' | 'tl_script_publish';

/** The one-paragraph summary each tool's description starts with. */
export const TOOL_SUMMARIES: Readonly<Record<ToolName, string>> = {
  tl_docs:
    'The Thirdlight manual and the generated engine reference of the running build. No topic: the contents. topic: a page ("guides/terrain", ' +
    '"concepts/game-flow", "reference/ops", "deployment"), a section ("guides/terrain#sculpting"; a link from a page works as written) or a reference ' +
    'topic ("op.editBlocks", "component.light", "ctx.grid", "node.material.pbr", "limit.MAX_TAGS", "tool.tl_command"). query: matching topic names. ' +
    'A long page comes in parts: the answer names the next part to ask for. Look an op, component or script call up here before using it. Answers without a project.',
  tl_inspect:
    'Bounded, read-only inspection. target="project": counts, ids, scenes and start scenes; "entity": one object (includeSubtree for its children); ' +
    '"entities": a paged list; "selection": what the connected editor has selected; "engine": the engine version, commit and build the backend runs ' +
    'and the manual it serves (which manual tl_docs reads). Never mutates.',
  tl_command:
    'Submit one undoable editing command {op, args, expectedRevision} — the same commands the editor sends (one mutation path). Returns the new ' +
    'revision and the change, or a structured error (e.g. revision_conflict with currentRevision; refusals name the field). Read-only questions ' +
    'go to tl_inspect / tl_content_query. Each op\'s argument shape: tl_docs topic "op.<op>" (e.g. op.editBlocks, op.setComponent); a ' +
    'component\'s fields: "component.<name>"; how ops behave by area (scenes, terrain, blocks, materials, UI, timelines …): "tool.tl_command" and its sections. ' +
    'Script source is published with tl_script_publish, not here. Voxel worlds: createVoxelWorld {world, start?} (no expectedRevision), editVoxels / writeKitTestScene {world, …} (expectedRevision optional: the world\'s); undo / redo step the newest edit, scene or voxel.',
  tl_content_query:
    'Bounded, read-only content queries: target="assets" | "asset" | "prefabs" | "behaviors" | "integrity" (check=true syncs the catalog with the game folder) | ' +
    '"game" (the content.game block; includeDescriptors adds every field\'s type, range and default, ~120 KB — tl_docs "component.<name>" is smaller) | ' +
    '"projectFiles" | "blocks" | "terrain" | "surface" | "materials" | "index" (every asset, resource and scene with its file, labels and references). Never returns bytes.',
  tl_content_upload:
    'Stage a source file (model, audio, texture, font) and return its import proposal — then commit it with tl_command publishAsset. dataBase64 uploads bytes; ' +
    'projectPath inspects a file already in the game folder; pack builds a KTX2 texture (array) from texture assets; jobExport imports an asset tool\'s export; ' +
    'writeTo writes a file into the game folder (then tl_command importAssets {folder}); addPack "basic-kit" adds the engine\'s Basic Kit as the project\'s own items.',
  tl_content_job: TOOL_DETAILS.tl_content_job,
  tl_bake_lighting: 'Bake a scene\'s lighting in the editor (WebGPU): the live lighting run until it settles and saved as the scene\'s bake (what WebGL 2, the low tier and exports draw). Waits for it and returns what it saved.',
  tl_input_exercise:
    'Drive a running play with step-indexed input: frames {stepOffset, steps?, actions?, pointer?, gamepad?, ui?} in exclusive test-input mode ' +
    '(physical input suppressed). restart begins at a new run\'s first step; hold makes consecutive exercises lockstep. Returns the steps it covered.',
  tl_instance_buffer:
    'Publish an instance-set buffer (10 numbers per copy: position, rotation quaternion, scale) and get its digest for setComponent "instances", ' +
    'or read one back by digest to edit single copies.',
  tl_game_control:
    'One bounded game-control command for a running play: replay, mute/unmute, clearSave, loadScene/unloadScene, debugPause/debugResume/debugStep, ' +
    'debugCommand (a command a script declared), setQuality, or {signal: name} — emitted as input of the next step, so a recording replays it.',
  tl_game_observe:
    'Read one bounded observation (≤ 16 KiB) of a running play: state (running, paused, or failed with the engine error that stopped it; a script error only switches that script off), step, player(s), scenes, counters, health, shell, UI, camera, audio, mode, timeline, ' +
    'resources and more; entityId adds that object\'s script properties and animator pose; sections picks parts (["player", "mode", "scenes"]). Over the bound it is trimmed (copies folded, oldest rows, then whole parts), with a trimmed note. waitFor/timeoutMs wait for a step.',
  tl_sessions: TOOL_DETAILS.tl_sessions,
  tl_play_start:
    'Start a play session from the current revision (in the connected editor, else a headless one). Optional start: sceneId, mode, variables, a save or ' +
    'saveSlot, threads. Returns playSessionId and the frozen snapshot.',
  tl_play_stop: TOOL_DETAILS.tl_play_stop,
  tl_diagnostics:
    'Without playSessionId: the project\'s recent problems (failed commands, imports, compiles, Play and export failures, material graph problems, missing files). ' +
    'With playSessionId: the play\'s bounded runtime diagnostics (≤ 16 KiB): script errors and logs with source lines, renderer, physics, streaming, memory; sections picks parts (["runtime"] for the errors and logs). A long report is trimmed with errors kept longest.',
  tl_playtest:
    'A headless play-test: play the game from its start with an input script (tl_input_exercise frames), several runs per threading mode, and report ' +
    'observations, run digests, script errors and whether the runs agree (deterministic).',
  tl_screenshot:
    'Capture a bounded PNG (≤ 1 MiB, maxWidth 256–2048) of a play session as the player sees it (ui: false for the rendered frame alone); the PNG comes back as an image block.',
  tl_script_publish:
    'Publish a script\'s TypeScript source (files: [{path, text}], the entry src/index.ts; imports @lib/<library> and its own .json files) or, with graph: true, ' +
    'a visual script from its stored graph; check: true compiles and type-checks without publishing (a type error: compiled false, behavior_type_error with file, line and column; a publish does not type-check). The same route as the editor\'s Publish; a new script needs its record first ' +
    '(tl_command publishBehavior, mode declaration-create). A source not yet trusted ' +
    'answers behavior_trust_unacknowledged with its sourceDigest: tl_command acknowledgeBehaviorTrust {sourceDigest}, then publish again.',
};

/** The description `tools/list` carries: the summary, and where the full text is when the summary is not all of it. */
export function toolDescription(name: ToolName): string {
  const summary = TOOL_SUMMARIES[name];
  const full: string | undefined = name in TOOL_DETAILS ? TOOL_DETAILS[name as keyof typeof TOOL_DETAILS] : undefined;
  return full === undefined || full === summary ? summary : `${summary} Everything it takes and returns: tl_docs {topic: "tool.${name}"}.`;
}

/**
 * The areas of tl_command's full text, each from the phrase it starts with
 * to the next one's (the reference's `tool.tl_command.<id>` topics).
 */
const COMMAND_AREAS: readonly { id: string; title: string; from: string }[] = [
  { id: 'scene-ops', title: 'Scene ops and folders', from: 'Submit one undoable editing command' },
  { id: 'tags', title: 'Tags', from: 'Tags: setTags' },
  { id: 'content-ops', title: 'Content ops and setComponent', from: 'Content ops: publishAsset' },
  { id: 'script-properties', title: 'Script properties', from: 'Script properties: publishBehavior' },
  { id: 'visual-scripts', title: 'Visual scripts', from: 'Visual scripts: publishBehavior' },
  { id: 'prefabs-and-gameplay', title: 'Prefabs and generic gameplay components', from: 'Prefabs: ' },
  { id: 'engine-settings', title: 'Engine settings (setSettings)', from: 'setSettings also takes the engine settings' },
  { id: 'scenes', title: 'Scenes, start scenes, cameras, lights and where new files go', from: 'Scenes: createScene' },
  { id: 'instance-sets', title: 'Instance sets and the instance brush', from: 'An instance set is ' },
  { id: 'terrain', title: 'Terrain: tiles, editTerrain, material and scatter rules, edit layers, erosion', from: 'A terrain is setComponent' },
  { id: 'architecture', title: 'Generated architecture: elements, styles, presets, rooms, buildings', from: 'Generated architecture is setComponent' },
  { id: 'splines', title: 'Splines', from: 'A spline is setComponent' },
  { id: 'models-and-assets', title: 'Models, bulk creation, deleting, asset options, imports, labels, addresses, files', from: 'Models: createEntity kind' },
  { id: 'materials', title: 'Materials, instances, graph materials and material functions', from: 'Materials: setMaterial' },
  { id: 'environment', title: 'Scene looks, quality levels and environment presets', from: 'Each scene has its own look' },
  { id: 'cameras-and-sockets', title: 'Cameras and sockets', from: 'Cameras: a virtualCamera component' },
  { id: 'lighting', title: 'Baked lighting and probes', from: 'setLighting {sceneId,' },
  { id: 'animation', title: 'Animation: animator controllers', from: 'Animation: setAnimator' },
  { id: 'input', title: 'Input actions and the cursor', from: 'Input: setInput' },
  { id: 'physics-queries', title: 'Physics queries and collision layers', from: 'Queries: ctx.physics.raycast/overlapBox' },
  { id: 'light-layers', title: 'Light layers and local lights', from: 'Light layers (' },
  { id: 'colliders', title: 'Collider shapes and colliderFromModel', from: 'Collider shapes: every primitive' },
  { id: 'saves', title: 'Project saves', from: 'Project saves (v4): setSaveSchema' },
  { id: 'gameplay-blocks', title: 'Gameplay blocks: mover, trigger, switch, controller, spawn, audio source', from: 'Gameplay blocks (v4;' },
  { id: 'script-api', title: 'Script calls: signals, physics, audio, save, spawn, timers, events', from: 'Scripts use ctx.signals.emit' },
  { id: 'graphs', title: 'Node graphs and graphEdit', from: 'Graphs (node graphs; one op set' },
  { id: 'animator-graphs', title: 'Animator controllers and visual scripts as graphs', from: 'Animator controllers are graphs too' },
  { id: 'effects', title: 'Visual effects', from: 'Visual effects (visual only' },
  { id: 'script-libraries', title: 'Script libraries and staged library edits', from: 'Script libraries (shared TypeScript' },
  { id: 'block-layers', title: 'Block layers: block types, the layer component, editBlocks, stamps', from: 'Block layers (grid levels built from blocks)' },
  { id: 'ui', title: 'Project UI: documents, widgets, styles, actions', from: 'Project UI (drawn by the game host' },
  { id: 'shell', title: 'The game shell', from: 'The game shell: setShell' },
  { id: 'dialogue', title: 'Dialogue', from: 'Text widgets may also take content' },
  { id: 'game-modes', title: 'Game modes and behavior groups', from: 'Game modes: setModes' },
  { id: 'timelines', title: 'Timelines', from: 'Timelines (sequencer' },
  { id: 'voxel-worlds', title: 'Voxel worlds: createVoxelWorld, editVoxels, writeKitTestScene, one undo', from: 'Voxel worlds (a project' },
  { id: 'voxel-structures', title: 'Structures: voxelStructure, regenerateStructures', from: 'Structures (buildings that write' },
  { id: 'result', title: 'What it returns', from: 'Returns the new revision on success' },
];

export interface ToolDocSection {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

/**
 * A tool's full text in its areas (one area for every tool but tl_command).
 * Throws when an area's opening phrase is missing or out of order, so the
 * text and its areas cannot drift apart unnoticed.
 */
export function toolDocSections(name: keyof typeof TOOL_DETAILS): ToolDocSection[] {
  const text: string = TOOL_DETAILS[name];
  if (name !== 'tl_command') return [{ id: 'all', title: name, text }];
  const starts = COMMAND_AREAS.map((a) => {
    const at = text.indexOf(a.from);
    if (at < 0 || text.indexOf(a.from, at + 1) >= 0) throw new Error(`tool-docs: the tl_command area "${a.id}" must start at one "${a.from}"`);
    return at;
  });
  if (starts[0] !== 0 || starts.some((at, i) => i > 0 && at <= starts[i - 1]!)) throw new Error('tool-docs: the tl_command areas are out of order');
  return COMMAND_AREAS.map((a, i) => ({ id: a.id, title: a.title, text: text.slice(starts[i], starts[i + 1] ?? text.length).trim() }));
}
