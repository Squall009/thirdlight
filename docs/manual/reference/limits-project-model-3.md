# Limits and defaults: project-model (part 3, from `scene-v3.ts`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The limits and defaults `@thirdlight/project-model` defines, by source file. Values are the running build's.

<a id="limits-project-model--scene-v3"></a>
## `scene-v3.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-directional-shadow-defaults"></a>`DIRECTIONAL_SHADOW_DEFAULTS` | `{"mapSize":1024,"bias":-0.0005,"normalBias":0.02,"extent":24}` |  |
| <a id="limit-directional-shadow-limits"></a>`DIRECTIONAL_SHADOW_LIMITS` | `{"mapSizes":[512,1024,2048,4096],"bias":{"min":-0.01,"max":0.01},"normalBias":{"min":0,"max":1},"extent":{"min":1,"max":64}}` | The directional light's shadow settings (data; absent = the defaults below, which the renderer draws with too): - map size 1024²: over the default 48 m square a texel is 4.7 cm, a crisp shadow for a person-size object in a side, top-down or third-person view, at a quarter of the memory of 2048²; WebGL 2 guarantees 2048, WebGPU 8192 (4096 is the cap: the largest map worth its memory on common GPUs). - bias -0.0005: half a thousandth of the shadow depth range removes acne on surfaces facing the light without lifting the shadow off its caster. - normal bias 0.02 m: about half a texel at the defaults — removes the stripes on surfaces at a grazing angle (curved models, instance sets). - extent 24 m (half the side of the square that follows the camera in a v4 game): the previous engine constant, room for a screen of any common genre; a v3 game's level bounds decide its square instead. |
| <a id="limit-glow-mode-default"></a>`GLOW_MODE_DEFAULT` | `"baked"` | A static glowing box's light mode when its surface names none: saved by the bake, as a static object's light is in most engines (WebGL 2 and the low tier draw only saved light, so a realtime glow lights nothing there). |
| <a id="limit-max-emissive-intensity"></a>`MAX_EMISSIVE_INTENSITY` | `4` |  |
| <a id="limit-max-intensity"></a>`MAX_INTENSITY` | `8` |  |
| <a id="limit-min-direction-norm"></a>`MIN_DIRECTION_NORM` | `0.000001` | The shortest light or sun direction vector that still names a direction. |

<a id="limits-project-model--script-libraries"></a>
## `script-libraries.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-script-library-limits"></a>`SCRIPT_LIBRARY_LIMITS` | `{"files":16,"fileBytes":65536,"containerBytes":262144,"nameChars":64}` | Bounds. A library has a behavior source's bounds (16 files, 64 KiB per file, 256 KiB per container — the compiler's limits). A project has as many libraries as it needs: each is its own file and its own module. |

<a id="limits-project-model--see-through"></a>
## `see-through.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-see-through-defaults"></a>`SEE_THROUGH_DEFAULTS` | `{"enabled":false,"radius":0.2,"softness":0.4,"maxFade":0.75,"depthMargin":0.25,"fadeTime":0.25,"padding":0.3}` | The settings a project starts with: off; a circle of radius a fifth of the view's height, soft over 40 % of it, thinning to a 75 % dither. |
| <a id="limit-see-through-limits"></a>`SEE_THROUGH_LIMITS` | `{"radius":{"min":0,"max":1},"softness":{"min":0,"max":1},"maxFade":{"min":0,"max":0.95},"depthMargin":{"min":0,"max":100},"fadeTime":{"min":0,"max":10},"padding":{"min":0,"max":10}}` | The range of each number (max fade stays below 1: what is in front never vanishes). |

<a id="limits-project-model--shape-2d-3d"></a>
## `shape-2d-3d.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-collider-depth"></a>`DEFAULT_COLLIDER_DEPTH` | `1` | The depth (m) a 2D shape gets when its collider names none: a side-scroller's tile is about a metre deep. |
| <a id="limit-max-collider-depth"></a>`MAX_COLLIDER_DEPTH` | `128` | The deepest a 2D shape is made (m): the collider extent either side of its plane. |

<a id="limits-project-model--sockets"></a>
## `sockets.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-socket-attach-limits"></a>`SOCKET_ATTACH_LIMITS` | `{"nodeName":128,"offset":10000,"scaleMin":0.001,"scaleMax":1000}` | Engine limits: node names as a GLB stores them (at most 128 characters); offsets within 10 km of the node (a socket is on or near its model); a scale 0.001–1000 per axis (a positive scale — the pose stays a rotation and scale, never a mirror or a collapse). |

<a id="limits-project-model--spline"></a>
## `spline.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-spline-falloff-default"></a>`SPLINE_FALLOFF_DEFAULT` | `4` | Metres past the half width over which a carve, flatten or paint fades out. |
| <a id="limit-spline-limits"></a>`SPLINE_LIMITS` | `{"minPoints":2,"maxPoints":4096,"coordinate":100000,"widthMax":1000,"rollMax":89,"distanceMax":1000,"profilePoints":64,"pieces":16}` | The bounds of one spline's values (per request: the 64 KiB command bounds a spline's points first). |
| <a id="limit-spline-mesh-step-default"></a>`SPLINE_MESH_STEP_DEFAULT` | `1` | Metres between the cross-sections of a spline's mesh (its finest level). |
| <a id="limit-spline-river-depth-default"></a>`SPLINE_RIVER_DEPTH_DEFAULT` | `1` | A river's depth (metres) when its `voxels` section names no bed. |
| <a id="limit-spline-scatter-margin-default"></a>`SPLINE_SCATTER_MARGIN_DEFAULT` | `1` | Metres past the half width kept clear of scatter. |
| <a id="limit-spline-surface-offset-default"></a>`SPLINE_SURFACE_OFFSET_DEFAULT` | `0.05` | Metres a surface mesh sits above its points (above ground the spline flattened to them). |
| <a id="limit-spline-water-flow-default"></a>`SPLINE_WATER_FLOW_DEFAULT` | `1` | A river's flow along the spline (m/s) and how far its foam reaches in from each bank (m). |
| <a id="limit-spline-water-foam-default"></a>`SPLINE_WATER_FOAM_DEFAULT` | `1.5` |  |
| <a id="limit-spline-width-default"></a>`SPLINE_WIDTH_DEFAULT` | `4` | A point without a width of its own, and a spline without `width`, is this wide (m): a lane and its verges. |

<a id="limits-project-model--springs"></a>
## `springs.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-spring-wind-max"></a>`SPRING_WIND_MAX` | `3` | The most of the wind that may reach an object's springs (1: as it blows). |

<a id="limits-project-model--sprite-sheet"></a>
## `sprite-sheet.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-sprite-limits"></a>`SPRITE_LIMITS` | `{"pixelsPerMetre":{"min":0.01,"max":4096},"fullMax":16384,"stepMs":{"min":1,"max":600000}}` |  |

<a id="limits-project-model--sprite"></a>
## `sprite.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-sprite-component-limits"></a>`SPRITE_COMPONENT_LIMITS` | `{"speed":{"min":0,"max":10},"flashAmount":{"min":0,"max":1},"cutoff":{"min":0,"max":1},"lightWrap":{"min":0,"max":1},"paletteRow":{"min":0,"max":4095}}` |  |
| <a id="limit-sprite-defaults"></a>`SPRITE_DEFAULTS` | `{"speed":1,"direction":"object","facing":"upright","tint":"#ffffff","flash":"#ffffff","flashAmount":0,"cutoff":0.5,"lightWrap":0.5,"paletteRow":0,"inFocus":false}` | The values a sprite has while its component leaves them out. |

<a id="limits-project-model--streaming-limits"></a>
## `streaming-limits.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-streaming-radius-limits"></a>`STREAMING_RADIUS_LIMITS` | `{"min":1,"max":100000}` | A ring's radius (metres). |

<a id="limits-project-model--surface-rules"></a>
## `surface-rules.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-surface-rule-limits"></a>`SURFACE_RULE_LIMITS` | `{"value":100000,"cavityRadiusMax":64,"noiseScaleMin":0.01,"noiseScaleMax":100000,"nameLength":64}` | Bounds of the values a rule holds (dimensions of a value, not counts). |

<a id="limits-project-model--texture-streaming"></a>
## `texture-streaming.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-texture-budget-default-mb"></a>`TEXTURE_BUDGET_DEFAULT_MB` | `512` | The streamed textures' floor (MiB): every page's budget where its machine reports nothing, scaled up from here by the machine's memory (quality-levels.ts `memoryScale`); a project's `texture_budget_mb` only bounds it. Unity's default streaming budget is 512 MB; a mid-range laptop (an integrated GPU sharing 8–16 GiB with the system, as the Iris Xe this engine is measured on) holds that beside the browser, the page and the game's geometry with room to spare. |
| <a id="limit-texture-budget-max-mb"></a>`TEXTURE_BUDGET_MAX_MB` | `65536` | The largest: more than any browser GPU process holds. |
| <a id="limit-texture-budget-min-mb"></a>`TEXTURE_BUDGET_MIN_MB` | `1` | The smallest budget a project may set (a test of the budget, a tiny page); the tails always stay. |
| <a id="limit-texture-streaming-default-above-px"></a>`TEXTURE_STREAMING_DEFAULT_ABOVE_PX` | `1024` | Streaming is on by default above this longer edge: a 1024² texture's whole chain is 1.3 MiB as BC7 (0.7 as BC1), too little to be worth the requests. |

<a id="limits-project-model--timelines"></a>
## `timelines.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-timeline-limits"></a>`TIMELINE_LIMITS` | `{"tracks":32,"keys":256,"slots":16,"markers":64,"duration":600,"bytes":49152,"nameChars":128,"playing":8,"params":16}` | Engine limits of timelines (documented in docs/manual/features/timelines.md). |

<a id="limits-project-model--trim-sheet"></a>
## `trim-sheet.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-trim-density-max"></a>`TRIM_DENSITY_MAX` | `65536` |  |
| <a id="limit-trim-density-min"></a>`TRIM_DENSITY_MIN` | `1` | Texel density bounds (pixels per metre). |
| <a id="limit-trim-padding-max"></a>`TRIM_PADDING_MAX` | `256` | The most padding a row may declare (pixels). |
| <a id="limit-trim-sheet-defaults"></a>`TRIM_SHEET_DEFAULTS` | `{"size":[2048,2048],"texelDensity":512,"padding":8}` | A new sheet's values: 2048², 512 px/m (a 4 m wide strip), 8 px of padding — the trim sheet spec's and the Texture Designer's. |
| <a id="limit-trim-sheet-size-max"></a>`TRIM_SHEET_SIZE_MAX` | `4096` | The largest sheet side (pixels): a sheet's textures are textures, so their import limit is the sheet's (a larger table would validate and then name pixels no texture of it can have). |

<a id="limits-project-model--types-v3"></a>
## `types-v3.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-instances"></a>`MAX_INSTANCES` | `65536` | Most copies in one instance set. |
| <a id="limit-max-tags"></a>`MAX_TAGS` | `32` | At most this many tags per project: one per bit of the 32-bit tag mask queries filter by. |
| <a id="limit-scene-limits-v3"></a>`SCENE_LIMITS_V3` | `{"playerSpawns":16,"lightsDirectional":1,"lightsAmbient":1,"audioVersions":8,"animationProfileBytes":4096}` | The v3/v4 scene limit values (contract material: fixtures reference them). |

<a id="limits-project-model--ui-documents"></a>
## `ui-documents.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-ui-input-max-chars"></a>`UI_INPUT_MAX_CHARS` | `256` | The most characters a text input holds (`maxLength` at most), and so a submitted, set or typed text. |
| <a id="limit-ui-input-max-keys"></a>`UI_INPUT_MAX_KEYS` | `8` | The most keys one input passes on. |
| <a id="limit-ui-limits"></a>`UI_LIMITS` | `{"documentBytes":49152,"widgets":512,"depth":16,"children":128,"styles":64,"tweens":32,"icons":64,"textChars":1024,"nameChars":64,"bindPathChars":128,"listItems":256,"layer":100,"px":16384,"degrees":3600}` |  |

<a id="limits-project-model--validate"></a>
## `validate.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-entity-depth"></a>`MAX_ENTITY_DEPTH` | `32` | The deepest an entity may sit in a scene's hierarchy (the root is depth 1). |
| <a id="limit-max-len"></a>`MAX_LEN` | `1000000` |  |
| <a id="limit-max-revision"></a>`MAX_REVISION` | `9007199254740991` |  |
| <a id="limit-name-max"></a>`NAME_MAX` | `128` |  |
| <a id="limit-name-min"></a>`NAME_MIN` | `1` |  |

<a id="limits-project-model--vertex-paint-stroke"></a>
## `vertex-paint-stroke.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-vertex-paint-brush-limits"></a>`VERTEX_PAINT_BRUSH_LIMITS` | `{"dabs":256,"radius":{"min":0.01,"max":64},"strengthMax":1}` | The vertex brush's bounds: a stroke fits one command. Strength is the shared brush's blend per dab (its bound is that brush's); the radius is metres in the world, not the block brush's cells, so it is bounded here. |

<a id="limits-project-model--vertex-paint"></a>
## `vertex-paint.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-vertex-paint-limits"></a>`VERTEX_PAINT_LIMITS` | `{"meshKey":512,"vertices":4000000,"along":400000,"across":4000}` | What one painted mesh and one path's paint grid may hold: a mesh's name, its vertices (as many as a model read decodes, so any mesh the engine draws can be painted), and a path grid's points along and across its path. Bounds of one record, not a cap on painted objects. |

<a id="limits-project-model--voxel-fluid"></a>
## `voxel-fluid.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-fluid-defaults"></a>`FLUID_DEFAULTS` | `{"look":{"deepColor":"#1d5f8a","shallowColor":"#4fb3c9","absorption":0.15,"scattering":0.05,"roughness":0.1,"refraction":0.3,"normalScale":0.6,"normalTiling":2,"fresnel":3,"glow":true},"waves":{"amplitude":0.05,"wavelength":4,"steepness":0.3,"count":4,"windTurn":1,"windDrive":1},"flow":{"speedScale":1,"stretch":1,"drift":[0,0]},"foam":{"shoreWidth":1.5,"speedThreshold":1.5,"interaction":1},"caustics":{"on":true,"strength":0.5,"scale":2},"underwater":{"fogColor":"#0d3b4f","density":0.1,"tint":"#5aa0c0","muffle":0.7}}` | The engine's defaults, one table (a field's reason beside it). Where the `water` shader kind has the same quantity, its default is read from that kind's params, so mesh water and a fluid saying nothing look alike. No default names an asset: absent textures and sounds are the engine's own. |
| <a id="limit-fluid-preset-max-length"></a>`FLUID_PRESET_MAX_LENGTH` | `64` | What a preset's name may be: a word or a few, as the editor names one. |

<a id="limits-project-model--voxel-kit"></a>
## `voxel-kit.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-kit-limits"></a>`KIT_LIMITS` | `{"descriptionChars":1024,"piecesPerSlot":8,"weightMax":1000}` | A kit's limits: its description's length, the weighted pieces a slot holds (as many as a block type has looks) and a piece's weight range (a block look's), which a voxel kit's slot meshes share. |
| <a id="limit-voxel-kit-limits"></a>`VOXEL_KIT_LIMITS` | `{"gameDataDepth":32,"materialIdMax":4095,"weightMax":1000,"jitterMax":4,"sheetSizeMin":16,"sheetSizeMax":16384}` |  |

<a id="limits-project-model--voxel-materials"></a>
## `voxel-materials.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-voxel-material-limits"></a>`VOXEL_MATERIAL_LIMITS` | `{"idMin":1,"idMax":4095,"tileMetresMin":0.5,"tileMetresMax":64,"heightDepthMax":0.25,"heightDepthDefault":0.02,"blendMetresMax":0.5,"blendMetresDefault":0.25,"gasColorDefault":"#ffffff","gasDensityDefault":0.5,"gasDensityMax":8,"gasLitDefault":1,"gasGlowMax":4,"gasNoiseMetresMin":0.5,"gasNoiseMetresMax":64,"gasRegrowSecondsMin":0.5,"gasRegrowSecondsMax":600,"gasRegrowSecondsDefault":4}` |  |

<a id="limits-project-model--voxel-pool-size"></a>
## `voxel-pool-size.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-voxel-pool-max-layers"></a>`VOXEL_POOL_MAX_LAYERS` | `256` | The array layers a voxel material pool asks for at most where the device says nothing (WebGPU's default limit). |

<a id="limits-project-model--voxel-portal"></a>
## `voxel-portal.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-voxel-portal-defaults"></a>`VOXEL_PORTAL_DEFAULTS` | `{"open":false,"stops":{"light":true,"sight":true,"walk":true}}` | A door: shut, stopping light, sight and walkers (what a new portal starts as). |

<a id="limits-project-model--voxel-world"></a>
## `voxel-world.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-voxel-piece-seed-max"></a>`VOXEL_PIECE_SEED_MAX` | `4294967295` | The largest voxel piece seed (a voxel piece table holds a u32). |
| <a id="limit-voxel-world-defaults"></a>`VOXEL_WORLD_DEFAULTS` | `{"ring":{"loadRadius":192,"unloadRadius":224,"loadHeight":96,"unloadHeight":128},"collision":{"radius":48,"height":24},"levels":{"level0":64,"level1":128,"relief":16},"sectionEdge":16,"savedFields":["material","role","shape"],"blendMetres":0.25,"bakeLevel":2,"fineBuild":"off"}` | The voxel format's defaults in metres, as a world without its own settings streams. |
| <a id="limit-voxel-world-water-level-max"></a>`VOXEL_WORLD_WATER_LEVEL_MAX` | `16384` | A sea's or water table's level bound (metres either way): the voxel world's own height (cells of the region grid's 16-bit coordinates). |

<a id="limits-project-model--water-body"></a>
## `water-body.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-water-body-reach-default-m"></a>`WATER_BODY_REACH_DEFAULT_M` | `256` | A body's reach when none is set (metres): a lake of half a kilometre across. |

<a id="limits-project-model--wind"></a>
## `wind.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-wind-defaults"></a>`WIND_DEFAULTS` | `{"scale":20,"octave":{"scale":0.27,"speed":1.6},"zoneBlend":2,"zonePriority":0,"zoneSize":[20,10,20],"zoneRadius":10}` | Defaults of the optional values. A 20 m pattern is a field's gust size; the second layer is about a quarter of it and a little faster, at a ratio that is not a whole number so the two never line up. |
| <a id="limit-wind-limits"></a>`WIND_LIMITS` | `{"strengthMax":10,"gustMax":10,"gustFrequencyMax":10,"speedMax":100,"scaleMin":0.5,"scaleMax":10000,"octaveScaleMin":0.05,"octaveScaleMax":4,"octaveSpeedMax":8,"zoneSizeMax":100000,"blendMax":10000,"priorityMin":-1000,"priorityMax":1000}` | The bounds of the wind's values (validation, the editor's sliders). |
