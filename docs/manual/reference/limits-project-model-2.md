# Limits and defaults: project-model (part 2, from `graph.ts`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The limits and defaults `@thirdlight/project-model` defines, by source file. Values are the running build's.

<a id="limits-project-model--graph"></a>
## `graph.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-graph-curve-limits"></a>`GRAPH_CURVE_LIMITS` | `{"minKeys":2,"maxKeys":16,"minStops":1,"maxStops":8}` | The bounds of the `curve` and `gradient` field types. |
| <a id="limit-graph-limits"></a>`GRAPH_LIMITS` | `{"nodes":4096,"edgesPerNode":4,"groups":256,"comments":256,"reroutesPerEdge":16,"titleLength":64,"commentLength":2000,"coordinate":1000000,"size":100000,"ops":512}` | Engine limits that protect the editor and the backend (not tuning values). |

<a id="limits-project-model--impact-fields"></a>
## `impact-fields.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-impact-defaults"></a>`IMPACT_DEFAULTS` | `{"impactSpeed":1,"impactVolume":1,"impactFullSpeed":8,"impactRange":30}` | The values of absent fields (`impactSound` has none). |
| <a id="limit-impact-limits"></a>`IMPACT_LIMITS` | `{"impactSpeed":{"min":0,"max":100},"impactVolume":{"min":0,"max":1},"impactFullSpeed":{"min":0.1,"max":100},"impactRange":{"min":0.5,"max":500}}` |  |

<a id="limits-project-model--input"></a>
## `input.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-input"></a>`DEFAULT_INPUT` | `{"actions":[{"name":"move","type":"axis1d","map":"gameplay","bindings":[{"kind":"keys1d","negative":"KeyA","positive":"KeyD"},{"kind":"keys1d","negative":"ArrowLeft","positive":"ArrowRight"},{"kind":"gamepadButtons1d","negative":14,"positive":15},{"kind":"gamepadAxis","axis":0}]},{"name":"jump","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"Space"},{"kind":"gamepadButton","button":0}]},{"name":"attack","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyJ"},{"kind":"gamepadButton","button":2}]},{"name":"interact","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyE"},{"kind":"gamepadButton","button":3}]},{"name":"pause","type":"button","map":"ui","bindings":[{"kind":"key","code":"Escape"},{"kind":"gamepadButton","button":9}]},{"name":"submit","type":"button","map":"ui","bindings":[{"kind":"key","code":"Enter"},{"kind":"gamepadButton","button":0}]},{"name":"cancel","type":"button","map":"ui","bindings":[{"kind":"key","code":"Backspace"},{"kind":"gamepadButton","button":1}]},{"name":"navigate","type":"axis2d","map":"ui","bindings":[{"kind":"keys2d","up":"ArrowUp","down":"ArrowDown","left":"ArrowLeft","right":"ArrowRight"},{"kind":"keys2d","up":"KeyW","down":"KeyS","left":"KeyA","right":"KeyD"},{"kind":"gamepadStick","x":0,"y":1}]}]}` | The side-view controls (`move` along the plane), plus the actions menus and gameplay blocks use. |
| <a id="limit-default-input-3-d"></a>`DEFAULT_INPUT_3D` | `{"actions":[{"name":"move","type":"axis2d","map":"gameplay","bindings":[{"kind":"keys2d","up":"KeyW","down":"KeyS","left":"KeyA","right":"KeyD"},{"kind":"keys2d","up":"ArrowUp","down":"ArrowDown","left":"ArrowLeft","right":"ArrowRight"},{"kind":"gamepadStick","x":0,"y":1}]},{"name":"run","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"ShiftLeft"},{"kind":"key","code":"ShiftRight"},{"kind":"gamepadButton","button":10}]},{"name":"jump","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"Space"},{"kind":"gamepadButton","button":0}]},{"name":"attack","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyJ"},{"kind":"gamepadButton","button":2}]},{"name":"interact","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyE"},{"kind":"gamepadButton","button":3}]},{"name":"pause","type":"button","map":"ui","bindings":[{"kind":"key","code":"Escape"},{"kind":"gamepadButton","button":9}]},{"name":"submit","type":"button","map":"ui","bindings":[{"kind":"key","code":"Enter"},{"kind":"gamepadButton","button":0}]},{"name":"cancel","type":"button","map":"ui","bindings":[{"kind":"key","code":"Backspace"},{"kind":"gamepadButton","button":1}]},{"name":"navigate","type":"axis2d","map":"ui","bindings":[{"kind":"keys2d","up":"ArrowUp","down":"ArrowDown","left":"ArrowLeft","right":"ArrowRight"},{"kind":"keys2d","up":"KeyW","down":"KeyS","left":"KeyA","right":"KeyD"},{"kind":"gamepadStick","x":0,"y":1}]}]}` | The default actions of a free (not side-view) game without its own input — the side-view defaults with `move` as a 2D axis (W/A/S/D, the arrow keys and the left stick: forward, back and sideways) and a `run` button (Shift, the left-stick press — the usual sprint controls), which the character controller reads. |
| <a id="limit-input-hold-max"></a>`INPUT_HOLD_MAX` | `10` |  |
| <a id="limit-input-hold-min"></a>`INPUT_HOLD_MIN` | `0.05` | A binding's hold modifier — the binding counts only after it has been held this long (seconds): a hold instead of a tap. 0.05 s is about three frames at 60 Hz (shorter is indistinguishable from a tap); 10 s bounds a deliberate long hold. |
| <a id="limit-input-settings-max-bytes"></a>`INPUT_SETTINGS_MAX_BYTES` | `65536` | The input settings' size: no count of actions, maps or glyphs, since a game with many abilities, hotbar slots or modes names as many as it needs. The settings are one value that one `setInput` writes whole, so they are bounded by the request's bytes, and a project file is held to the same bytes so every bound derived from them holds for what is on disk too. |
| <a id="limit-max-action-value"></a>`MAX_ACTION_VALUE` | `10` | The most an action's value carries in a step, each way: a stick's full push is 1, a movement across a tenth of the view 10. |
| <a id="limit-max-input-bindings"></a>`MAX_INPUT_BINDINGS` | `8` |  |
| <a id="limit-max-pixel-amount"></a>`MAX_PIXEL_AMOUNT` | `100` | The most hundreds of pixels a pointer movement counted in pixels carries in a step, each way: a fine mouse flung across the desk passes a thousand pixels in a frame, and a cut there would turn a quick look short. |

<a id="limits-project-model--instance-brush"></a>
## `instance-brush.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-instance-brush-defaults"></a>`INSTANCE_BRUSH_DEFAULTS` | `{"radius":2,"density":1,"spacing":0.5,"scale":[0.8,1.2],"yaw":360,"align":0,"seed":1}` | A new brush's settings (the editor's starting point). |
| <a id="limit-instance-brush-limits"></a>`INSTANCE_BRUSH_LIMITS` | `{"dabs":256,"samples":1536,"radius":{"min":0.05,"max":50},"density":{"min":0.001,"max":100},"spacing":{"min":0,"max":50},"scale":{"min":0.01,"max":100},"yaw":{"min":0,"max":360},"align":{"min":0,"max":1},"extent":100000}` | What one stroke may carry. `dabs` and `samples` keep a stroke (with its surface, three numbers per candidate) inside one command request; the rest are the fields' sane ranges. |

<a id="limits-project-model--interactor"></a>
## `interactor.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-interactor-defaults"></a>`INTERACTOR_DEFAULTS` | `{"margin":0.3,"strength":1,"recovery":1,"ruleBend":1}` |  |
| <a id="limit-interactor-limits"></a>`INTERACTOR_LIMITS` | `{"radius":{"min":0.05,"max":50},"strength":{"min":0,"max":4},"recovery":{"min":0,"max":30},"ruleBend":{"min":0,"max":4}}` |  |

<a id="limits-project-model--light-layers"></a>
## `light-layers.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-light-layer-name"></a>`MAX_LIGHT_LAYER_NAME` | `32` | Longest layer name. |

<a id="limits-project-model--lighting"></a>
## `lighting.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-baked-lights"></a>`MAX_BAKED_LIGHTS` | `64` |  |
| <a id="limit-max-lightmap-atlases"></a>`MAX_LIGHTMAP_ATLASES` | `16` | One scene bake's atlases, entries and baked lights: the bake format's own bounds (scalable lighting reworks the bake). |
| <a id="limit-max-lightmap-entries"></a>`MAX_LIGHTMAP_ENTRIES` | `4096` |  |
| <a id="limit-max-surface-bake-files"></a>`MAX_SURFACE_BAKE_FILES` | `64` | Most files of one saved surface bake (each up to `MAX_TEXTURE_EDGE` rows of the container's width). |

<a id="limits-project-model--manifest"></a>
## `manifest.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-manifest-content-file-max-bytes"></a>`MANIFEST_CONTENT_FILE_MAX_BYTES` | `33554432` | The most bytes one content file of a Play build or an export may hold; the play content store takes it as its single-artifact cap. |
| <a id="limit-runtime-content-manifest-max-bytes"></a>`RUNTIME_CONTENT_MANIFEST_MAX_BYTES` | `33554432` | The manifest document cap: the manifest is one file like the content files it lists, so it has their per-file cap. Asset rows, rigs and prefabs are still inline and grow with the game; a fixed cap below a file's would bound how many assets a game ships. |

<a id="limits-project-model--material-alpha"></a>
## `material-alpha.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-material-alpha-cutoff-default"></a>`MATERIAL_ALPHA_CUTOFF_DEFAULT` | `0.5` | The cutoff a cut-out material draws at when it names none (the material schema's default, and glTF's for MASK). |

<a id="limits-project-model--material-graph-kinds"></a>
## `material-graph-kinds.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-material-data-max"></a>`MATERIAL_DATA_MAX` | `64` | The largest data parameter, cells per side (engine limit): 64 × 64 RGBA8 is 16 KiB per object — enough for a per-cell overlay of a large board or map region, small enough to send whole on every change. |

<a id="limits-project-model--material-layers"></a>
## `material-layers.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-material-layer-max"></a>`MATERIAL_LAYER_MAX` | `255` | The most material layers a surface can index (one byte per index). |

<a id="limits-project-model--material-profiles"></a>
## `material-profiles.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-physical-defaults"></a>`PHYSICAL_DEFAULTS` | `{"density":1000,"friction":0.5,"restitution":0}` | What a material with no profile and no override has. |
| <a id="limit-physical-limits"></a>`PHYSICAL_LIMITS` | `{"densityMax":30000,"frictionMax":4,"restitutionMax":1,"flowRateMax":100}` | The ranges of the physical numbers (a validator's and a descriptor's). |

<a id="limits-project-model--material-schema"></a>
## `material-schema.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-wind"></a>`DEFAULT_WIND` | `{"direction":[1,0],"strength":0.5,"gust":0.4,"gustFrequency":0.3,"turbulence":0.3}` | The wind when a project sets none — a light breeze along +X (0.5 with 0.4 gusts every ~3 s, a little turbulence): foliage moves a little in any scene; 0 strength stills it. |

<a id="limits-project-model--materials"></a>
## `materials.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-bloom-defaults"></a>`BLOOM_DEFAULTS` | `{"strength":0.2,"radius":0.4,"threshold":0.85}` | What an absent bloom field means (the descriptor, the look blend and the renderer read these). The threshold is compared with the exposed colour's luminance, with a soft knee below it; strength scales the glow. |
| <a id="limit-bloom-limits"></a>`BLOOM_LIMITS` | `{"strength":3,"radius":1,"threshold":8}` | The bloom fields' upper bounds (the validator and the descriptor share them); every field starts at 0. |
| <a id="limit-height-fog-defaults"></a>`HEIGHT_FOG_DEFAULTS` | `{"density":0.02,"color":"#c8d2dc","height":0,"falloff":0.05,"start":0,"inscatterExponent":8}` | What an absent height fog field means (the renderer and the preset blend read these); a new height fog starts at `density` and `color`. |
| <a id="limit-height-fog-limits"></a>`HEIGHT_FOG_LIMITS` | `{"density":1,"height":10000,"falloff":10,"start":10000,"inscatterExponentMin":1,"inscatterExponentMax":64}` | The height fog's ranges (the validator and the descriptor share them). |
| <a id="limit-material-extra-layers-max"></a>`MATERIAL_EXTRA_LAYERS_MAX` | `252` | Layers past a vec4's four a per-layer setting holds values for: every layer a terrain sample can name. |
| <a id="limit-material-layer-name-max"></a>`MATERIAL_LAYER_NAME_MAX` | `64` | Longest layer name (`MaterialDef.layerNames`). |
| <a id="limit-max-fog-volumes"></a>`MAX_FOG_VOLUMES` | `16` | Fog volumes per scene: the fog shader reads them from a fixed-size uniform array. |
| <a id="limit-max-material-instance-depth"></a>`MAX_MATERIAL_INSTANCE_DEPTH` | `8` | The longest chain of instances (an instance of an instance of … a material), resolved at build and in the renderer per material. |
| <a id="limit-max-material-parameters"></a>`MAX_MATERIAL_PARAMETERS` | `64` | Most exposed parameters of one material. |
| <a id="limit-max-material-slots"></a>`MAX_MATERIAL_SLOTS` | `32` | Most material slots one object or asset maps. |
| <a id="limit-sky-cloud-defaults"></a>`SKY_CLOUD_DEFAULTS` | `{"cloudCoverage":0.4,"cloudDensity":0.4,"cloudTime":0}` | The physical sky's clouds when a sky sets none: three's sky as projects have always drawn it (coverage and density 0.4), at the start of their drift. |
| <a id="limit-sky-cloud-time-max"></a>`SKY_CLOUD_TIME_MAX` | `86400` | The latest start a sky's clouds take (`cloudTime`, seconds: a day of drift). |
| <a id="limit-sky-rotation-max"></a>`SKY_ROTATION_MAX` | `360` | The largest turn a sky's `rotation` takes either way (degrees; one full turn). |

<a id="limits-project-model--model-collision"></a>
## `model-collision.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-model-read-limits"></a>`MODEL_READ_LIMITS` | `{"depth":256,"positions":4000000}` | Bounds on what one read decodes (the importer's caps keep stored files far below them). |

<a id="limits-project-model--model-lod"></a>
## `model-lod.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-instance-density-end-default"></a>`INSTANCE_DENSITY_END_DEFAULT` | `0.005` |  |
| <a id="limit-instance-density-min-default"></a>`INSTANCE_DENSITY_MIN_DEFAULT` | `1` | The share kept where copies are smallest when a set does not set it: all (no thinning). |
| <a id="limit-instance-density-min-new"></a>`INSTANCE_DENSITY_MIN_NEW` | `0.25` | The share new instance sets are made with (the scatter dialog writes it into the component). |
| <a id="limit-instance-density-start-default"></a>`INSTANCE_DENSITY_START_DEFAULT` | `0.02` | Instance-set density falloff: full density down to 2 % of the screen height, a quarter of the copies at 0.5 % and smaller. A 0.5 m grass tuft starts thinning at ~27 m and reaches a quarter at ~107 m; a 6 m tree at ~320 m — so near and mid ground look the same and only what is a few pixels across thins. A set that does not set `densityMin` draws every copy (sets made before thinning existed keep their look); new sets are made with {@link INSTANCE_DENSITY_MIN_NEW} written out. |
| <a id="limit-lod-bias-default"></a>`LOD_BIAS_DEFAULT` | `1` | The project's LOD bias: 1 = the models' own switch points. |
| <a id="limit-lod-bias-max"></a>`LOD_BIAS_MAX` | `4` |  |
| <a id="limit-lod-bias-min"></a>`LOD_BIAS_MIN` | `0.25` |  |
| <a id="limit-lod-cull-size-default"></a>`LOD_CULL_SIZE_DEFAULT` | `0` | No culling: a model is drawn however small it is (the default). |
| <a id="limit-lod-hysteresis-default"></a>`LOD_HYSTERESIS_DEFAULT` | `0.1` | The project's LOD hysteresis: a tenth. A model standing still at a switch point does not flicker with the camera's sway, and a level shown one step coarser for 10 % of the switch distance is not noticed. |
| <a id="limit-lod-hysteresis-max"></a>`LOD_HYSTERESIS_MAX` | `0.5` |  |
| <a id="limit-lod-screen-sizes-default"></a>`LOD_SCREEN_SIZES_DEFAULT` | `[0.08,0.03,0.012,0.005]` | The screen sizes where levels 1, 2, 3, 4 take over (8 %, 3 %, 1.2 %, 0.5 % of the screen height); a model with more levels switches its later ones at the last. They were the engine-wide switch points before models had their own. |
| <a id="limit-lod-screen-sizes-max"></a>`LOD_SCREEN_SIZES_MAX` | `8` | Most switch points a model's settings may list (levels beyond use the last). |
| <a id="limit-mesh-lod-ratios-default"></a>`MESH_LOD_RATIOS_DEFAULT` | `[0.5,0.25,0.125]` | The triangle shares of the levels 1, 2, 3 the "generate LODs" import setting makes for a model without authored levels: each half the one before, as the default screen sizes roughly halve from level to level. |

<a id="limits-project-model--model-rig"></a>
## `model-rig.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-model-rig-limits"></a>`MODEL_RIG_LIMITS` | `{"nodes":4096,"clips":1024,"keyNumbers":4194304}` | Engine limits of a rig as data: a guard against a broken file, far above what a character needs (a body with 250 clips of 60 bones holds about a million numbers). Key numbers are those a clip stores once packed (times and values; 4,194,304 is 22 MB of text). Clips are per file. Clips past the limit are left out and the rig is marked `truncated` (a socket on it then warns once in the play log). The budget is per model (its animation-only files included), never shared across the project, so a game's hundredth character is read like its first. |

<a id="limits-project-model--modes"></a>
## `modes.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-mode-defaults"></a>`MODE_DEFAULTS` | `{"ungrouped":"tick","pause":true,"timeScale":1,"physics":"run","fadeTime":0.5}` | Defaults, with their genre-neutral reasons. |
| <a id="limit-mode-limits"></a>`MODE_LIMITS` | `{"nameLength":64,"timeScaleMin":0.1,"timeScaleMax":4,"blendTimeMax":30,"fadeTimeMin":0.05,"fadeTimeMax":10}` | Engine limits on one mode's values. The lists (modes, behavior groups, a mode's maps, documents and groups) have no count: a game has as many modes and groups as it needs, a mode's lists name distinct things the project has, and each whole list is one command, bounded by the request's bytes. |

<a id="limits-project-model--net-endpoints"></a>
## `net-endpoints.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-net-url-max-length"></a>`NET_URL_MAX_LENGTH` | `512` | The longest address. |

<a id="limits-project-model--net-link"></a>
## `net-link.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-net-link-bandwidth-min"></a>`NET_LINK_BANDWIDTH_MIN` | `1024` | The lowest bandwidth a link takes (bytes a second): a little above a dial-up modem. |
| <a id="limit-net-link-default-seed"></a>`NET_LINK_DEFAULT_SEED` | `1` | The seed used when none is given. |
| <a id="limit-net-link-delay-max-ms"></a>`NET_LINK_DELAY_MAX_MS` | `10000` | The longest delay or jitter a link takes (ms). |
| <a id="limit-net-link-disconnect-max-s"></a>`NET_LINK_DISCONNECT_MAX_S` | `86400` | The latest forced disconnect (s): a day. |

<a id="limits-project-model--net-sources"></a>
## `net-sources.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-net-source-recording-max-bytes"></a>`NET_SOURCE_RECORDING_MAX_BYTES` | `67108864` | The largest recording a source reads (bytes). |

<a id="limits-project-model--online"></a>
## `online.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-online-defaults"></a>`ONLINE_DEFAULTS` | `{"port":27750,"rate":30,"menu":true}` | 27750: no registered service listens there, and a server somebody runs needs no privileges for it. 30 times a second: a player's step at a run is 20 cm, which the machines that show it fill in. |
| <a id="limit-online-limits"></a>`ONLINE_LIMITS` | `{"port":{"min":1024,"max":65535},"rate":{"min":5,"max":60},"label":64,"help":256,"text":256,"choices":32,"choice":64}` |  |

<a id="limits-project-model--paint-brush"></a>
## `paint-brush.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-brush-hardness-default"></a>`BRUSH_HARDNESS_DEFAULT` | `0.5` | A curve falloff's hardness when none is given. |
| <a id="limit-brush-mask-limits"></a>`BRUSH_MASK_LIMITS` | `{"scaleMin":0.05,"scaleMax":10000,"contrastMax":16,"octavesMax":5,"seedMax":2147483647}` |  |
| <a id="limit-paint-brush-limits"></a>`PAINT_BRUSH_LIMITS` | `{"radiusMin":0.25,"radiusMax":64,"strengthMax":1}` | The brush's size (in the target's units, e.g. cells) and strength (the blend per dab at the centre, 0–1). |

<a id="limits-project-model--parts"></a>
## `parts.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-model-max-skin-joints"></a>`MODEL_MAX_SKIN_JOINTS` | `128` |  |
| <a id="limit-model-max-skins"></a>`MODEL_MAX_SKINS` | `4` | Skins a model file may hold and joints a skin may have: the importer's caps, so every stored joint list fits them. |
| <a id="limit-parts-max-slots"></a>`PARTS_MAX_SLOTS` | `32` | The most slots one object wears. A slot is a skinned draw per material per pass for every character that wears it: the bound is what a character may cost to draw, not a count of the project's parts (a game has any number). |
| <a id="limit-skin-joint-name-max"></a>`SKIN_JOINT_NAME_MAX` | `256` | A joint's name as the file names it (three.js's sanitized node name). |

<a id="limits-project-model--physics-body"></a>
## `physics-body.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-physics-body-defaults"></a>`PHYSICS_BODY_DEFAULTS` | `{"density":100,"friction":0.5,"bounce":0.1,"drag":0.05,"spinDrag":0.5,"buoyancy":1,"fluidDrag":1,"gravityScale":1,"turn":"free","startAsleep":false,"impactSpeed":1,"impactVolume":1,"impactFullSpeed":8,"impactRange":30}` | The values of absent fields (the header says why; `mass` has none). |
| <a id="limit-physics-body-limits"></a>`PHYSICS_BODY_LIMITS` | `{"mass":{"min":0.001,"max":1000000},"density":{"min":1,"max":25000},"friction":{"min":0,"max":2},"bounce":{"min":0,"max":1},"drag":{"min":0,"max":100},"spinDrag":{"min":0,"max":100},"buoyancy":{"min":0,"max":10},"fluidDrag":{"min":0,"max":10},"gravityScale":{"min":-10,"max":10},"impactSpeed":{"min":0,"max":100},"impactVolume":{"min":0,"max":1},"impactFullSpeed":{"min":0.1,"max":100},"impactRange":{"min":0.5,"max":500}}` | The number fields' ranges. A gram to a thousand tonnes covers what a game throws about; the densest matter is under 23 000 kg/m³; the level itself grips at 2, so more would change nothing; a drag of 100 stops a body within a few steps; a fluid that lifts and holds ten times as strongly makes a raft of a stone, and a wall of water. |

<a id="limits-project-model--player-screens"></a>
## `player-screens.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-dynamic-screen-limits"></a>`DYNAMIC_SCREEN_LIMITS` | `{"backAway":{"min":1,"max":4},"joinTime":{"min":0,"max":5}}` | Engine limits of a dynamic screen: past four times its distance a camera shows the players too small to play, and a screen that takes longer than a few seconds to part leaves them without a picture of their own while they need it. |
| <a id="limit-player-screen-defaults"></a>`PLAYER_SCREEN_DEFAULTS` | `{"mode":"shared","two":"sideBySide","three":"firstWide","four":"quarters","line":4,"lineColor":"#000000","backAway":1.5,"joinTime":0.6,"lineTurns":true}` |  |
| <a id="limit-screen-line-max-px"></a>`SCREEN_LINE_MAX_PX` | `64` | Engine limit: the line between two pictures (px); past it the line would take a visible part of a quarter. |

<a id="limits-project-model--players"></a>
## `players.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-local-players"></a>`MAX_LOCAL_PLAYERS` | `4` | Engine limit: players on one machine. A browser gives a page four gamepads (`INPUT_PAD_SLOTS`), and a quarter of the screen is the smallest view a player can still read. |
| <a id="limit-max-players"></a>`MAX_PLAYERS` | `64` | Engine limit: players in one game, every machine counted. Each player's input is part of the step's input and is checked every step, so the number is bounded; 64 is a full server of a large co-op or arena game. |

<a id="limits-project-model--png-decode"></a>
## `png-decode.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-png-decode-max-pixels"></a>`PNG_DECODE_MAX_PIXELS` | `1048576` | At most this many pixels (a 1024 × 1024 map): an engine limit. |

<a id="limits-project-model--probe-grids"></a>
## `probe-grids.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-probe-spacing"></a>`DEFAULT_PROBE_SPACING` | `2` | Default horizontal distance between probes (meters). |
| <a id="limit-max-probe-bounces"></a>`MAX_PROBE_BOUNCES` | `8` | Most bounce passes an earlier probe bake's record may name (such bakes still draw until their scene is baked again). |
| <a id="limit-probe-spacing-max"></a>`PROBE_SPACING_MAX` | `32` |  |
| <a id="limit-probe-spacing-min"></a>`PROBE_SPACING_MIN` | `0.25` | The spacings a bake or a volume may ask for (meters). |
