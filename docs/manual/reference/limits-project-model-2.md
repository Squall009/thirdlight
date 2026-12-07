# Limits and defaults: project-model (part 2, from `materials.ts`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The limits and defaults `@thirdlight/project-model` defines, by source file. Values are the running build's.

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
| <a id="limit-model-rig-limits"></a>`MODEL_RIG_LIMITS` | `{"nodes":4096,"clips":64,"keyNumbers":262144}` | Engine limits of a rig as data. Nodes and clips match the importer's caps (4,096 nodes, 64 clips). Key numbers (times + values of every channel) bound what one model adds to a play/export manifest: 262,144 numbers is about 3 MB of JSON — a character with 60 bones × 12 clips × 3 channels of 30 keys fits with room; clips past the limit are left out and the rig is marked `truncated` (a socket on it then warns once in the play log). The budget is per model (its animation-only files included), never shared across the project, so a game's hundredth character is read like its first. |

<a id="limits-project-model--modes"></a>
## `modes.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-mode-defaults"></a>`MODE_DEFAULTS` | `{"ungrouped":"tick","pause":true,"timeScale":1,"physics":"run","fadeTime":0.5}` | Defaults, with their genre-neutral reasons. |
| <a id="limit-mode-limits"></a>`MODE_LIMITS` | `{"nameLength":64,"timeScaleMin":0.1,"timeScaleMax":4,"blendTimeMax":30,"fadeTimeMin":0.05,"fadeTimeMax":10}` | Engine limits on one mode's values. The lists (modes, behavior groups, a mode's maps, documents and groups) have no count: a game has as many modes and groups as it needs, a mode's lists name distinct things the project has, and each whole list is one command, bounded by the request's bytes. |

<a id="limits-project-model--paint-brush"></a>
## `paint-brush.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-brush-hardness-default"></a>`BRUSH_HARDNESS_DEFAULT` | `0.5` | A curve falloff's hardness when none is given. |
| <a id="limit-brush-mask-limits"></a>`BRUSH_MASK_LIMITS` | `{"scaleMin":0.05,"scaleMax":10000,"contrastMax":16,"octavesMax":5,"seedMax":2147483647}` |  |
| <a id="limit-paint-brush-limits"></a>`PAINT_BRUSH_LIMITS` | `{"radiusMin":0.25,"radiusMax":64,"strengthMax":1}` | The brush's size (in the target's units, e.g. cells) and strength (the blend per dab at the centre, 0–1). |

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

<a id="limits-project-model--quality-levels"></a>
## `quality-levels.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-contact-shadows"></a>`DEFAULT_CONTACT_SHADOWS` | `true` |  |
| <a id="limit-default-lighting-tier"></a>`DEFAULT_LIGHTING_TIER` | `"medium"` | The tier of a level that names none. |
| <a id="limit-default-quality-levels"></a>`DEFAULT_QUALITY_LEVELS` | `[{"id":"low","name":"Low","lighting":"low","post":{"bloom":{"enabled":false},"ssao":{"enabled":false},"dof":{"enabled":false},"antialias":"taau"},"renderScale":0.667,"dynamicResolution":true,"shadowMapSize":2048,"frameRateCap":30},{"id":"medium","name":"Medium","lighting":"medium","post":{"ssao":{"enabled":false},"dof":{"enabled":false},"antialias":"taau"},"renderScale":0.667,"dynamicResolution":true},{"id":"high","name":"High","lighting":"high","post":{"antialias":"taau"}}]` | The engine's levels, for a project that lists none, one per lighting tier: low draws no bloom, ambient occlusion or depth of field, at `UPSCALED_RENDER_SCALE` with dynamic resolution (and, like medium, MSAA where no post stack anti-aliases: an upscale wants an anti-aliased input), capped at `LOW_FRAME_RATE_CAP`, its largest shadow map 2048; medium drops ambient occlusion and depth of field and draws at `UPSCALED_RENDER_SCALE` with dynamic resolution (the scale and dynamic resolution are defaults under the project's own `render_scale` and `dynamic_resolution`, where it sets them: the adapter's quality control); high draws the look as authored at the project's render scale. Every level anti-aliases with temporal upscaling where the look anti-aliases (`ANTIALIAS_KINDS`: the look's own FXAA or SMAA in its place on WebGL 2 and in the editor's Scene view). |
| <a id="limit-default-reflections"></a>`DEFAULT_REFLECTIONS` | `"medium"` |  |
| <a id="limit-default-shadow-atlas"></a>`DEFAULT_SHADOW_ATLAS` | `4096` |  |
| <a id="limit-default-surface-cache-mib"></a>`DEFAULT_SURFACE_CACHE_MIB` | `64` | The settings of a level that names neither a tier nor the setting (the default tier's). |
| <a id="limit-default-surface-light-ms"></a>`DEFAULT_SURFACE_LIGHT_MS` | `1.5` |  |
| <a id="limit-fluid-ripple-budget-bytes-by-tier"></a>`FLUID_RIPPLE_BUDGET_BYTES_BY_TIER` | `{"low":327680,"medium":1114112,"high":4259840}` | The ripple field's GPU memory by tier (bytes): its targets at the tier's size and the rings' room. |
| <a id="limit-frame-budget-by-tier"></a>`FRAME_BUDGET_BY_TIER` | `{"low":{"tier":"low","hz":30,"intervalMs":33.333333333333336,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.105},"gpuIdle":{"lighting":0.0525},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2}},"settleCellsPerTick":2048},"medium":{"tier":"medium","hz":60,"intervalMs":16.666666666666668,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.18},"gpuIdle":{"lighting":0.09},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2}},"settleCellsPerTick":2048},"high":{"tier":"high","hz":60,"intervalMs":16.666666666666668,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.18},"gpuIdle":{"lighting":0.09},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2}},"settleCellsPerTick":2048}}` | Each tier's frame budget: the one place it is defined. |
| <a id="limit-gpu-pass-budget"></a>`GPU_PASS_BUDGET` | `{"near":"render","far":"render","shadows":"lighting","lighting":"lighting","post":"other","effects":"effects","fluids":"render","plants":"render"}` | The GPU budget row (`FrameBudget.gpu`) each measured category is held against: the draws are render, shadows join the lighting (a shadow is direct light, and the lighting choice is judged by both), the post stack is other, the fluids and plants are drawn surfaces (render). |
| <a id="limit-light-volume-budget-bytes-by-tier"></a>`LIGHT_VOLUME_BUDGET_BYTES_BY_TIER` | `{"low":37748736,"medium":37748736,"high":50331648}` | GPU memory the voxel light volume may take by tier (bytes): its pool of brick slots (each a brick's 64 cells' six faces, their colours and glows, and its lamp list), its index and the update's buffers. Its slots are as many as fit (the window's kept bricks: 8,977–9,910 of level 0 and the coarse levels at the town's views with ±48 m, measured in the phase plan), so the row is the pool's size, never a count of bricks a scene may have. |
| <a id="limit-low-frame-rate-cap"></a>`LOW_FRAME_RATE_CAP` | `30` | The engine's low level's frame-rate cap: low is the integrated-GPU target (an Iris Xe at 720p upscaled), and 30 frames a second leaves it the room a 60 Hz frame does not. |
| <a id="limit-low-memory-budget-mib"></a>`LOW_MEMORY_BUDGET_MIB` | `{"total":4096,"pageHeap":1536,"gpu":2560}` | The memory the engine's low level is designed to (MiB): the minimum spec is an 8 GB machine, not a phone, and about half of it is the game's, page and GPU together (an integrated GPU's memory is the system's). Split as the page's JavaScript heap (with the array buffers it holds) and the GPU memory the browser's GPU process holds (the driver's resident count): the GPU side holds the voxel meshes, the far atlas and the texture arrays, which grow with the tier's budgets, the page only the copies it keeps to draw them. The low tier's budgets (voxel stream, far field, textures, surface cache) are sized to fit inside it; the benches report what they measure against it. Medium and high have no budget of their own until they are measured on their own hardware, and none of their budgets is below low's. |
| <a id="limit-memory-budget-by-tier"></a>`MEMORY_BUDGET_BY_TIER` | `{"low":{"tier":"low","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":805306368,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":1073741824,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":33554432,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":37748736,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":33554432,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings)","side":"gpu","bytes":327680,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":0,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":{"page":1610612736,"gpu":2684354560},"sums":{"page":1484783616,"gpu":2303000576}},"medium":{"tier":"medium","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":805306368,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":1073741824,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":67108864,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":37748736,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":67108864,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings)","side":"gpu","bytes":1114112,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":7378560,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":null,"sums":{"page":1518338048,"gpu":2344720000}},"high":{"tier":"high","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":1073741824,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":2147483648,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":134217728,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":50331648,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":100663296,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings)","side":"gpu","bytes":4259840,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":16588800,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":null,"sums":{"page":1820327936,"gpu":3510509568}}}` | Each tier's memory budget: the one table of them (the frame budget's memory side). |
| <a id="limit-physics-memory-cap-bytes"></a>`PHYSICS_MEMORY_CAP_BYTES` | `536870912` | Engine limit: the physics engine's WebAssembly memory may grow to this many bytes; past it the simulation stops with `physics_memory_limit` instead of growing without bound (a runaway spawn loop, a leak). 512 MiB is far above any benchmark scene (the 16 000-entity one uses a few MiB). |
| <a id="limit-pixel-ratio-cap-max"></a>`PIXEL_RATIO_CAP_MAX` | `2` |  |
| <a id="limit-pixel-ratio-cap-min"></a>`PIXEL_RATIO_CAP_MIN` | `1` | The range of a level's pixel-ratio cap. Below 1 the render scale is the knob (it upscales with FSR 1); above 2 a HiDPI display draws four times the pixels of a 1080p one for a difference few players see. |
| <a id="limit-region-stitch-budget-bytes"></a>`REGION_STITCH_BUDGET_BYTES` | `8388608` |  |
| <a id="limit-scene-colour-budget-bytes-by-tier"></a>`SCENE_COLOUR_BUDGET_BYTES_BY_TIER` | `{"low":0,"medium":7378560,"high":16588800}` | The scene-colour copy's GPU memory by tier (bytes): none where the tier draws no refraction; else the frame's size at the engine's level's render scale. |
| <a id="limit-scene-object-budget-bytes"></a>`SCENE_OBJECT_BUDGET_BYTES` | `33554432` | The bytes one scene's document may take: about four times what 16,384 plain objects take (a box as createEntity makes it is about 530 bytes). Here, not with the scene's byte count (`scene-memory.ts`), so the budget table reads it without the serializer's imports. |
| <a id="limit-sun-field-budget-bytes"></a>`SUN_FIELD_BUDGET_BYTES` | `67108864` | Memory the default path of a voxel world holds beside its streaming (bytes; measured on the town inside the 8 km world): the sun field's tops and shade lines on the GPU (55 MB with its page copy), the occupancy walk's blocks on the GPU (8.5 MB), the open regions' stitch on the page (4.2 MB). Budgets the profiler weighs them against; they are sized with room above those readings, not caps the systems keep to. |
| <a id="limit-surface-cache-mib-max"></a>`SURFACE_CACHE_MIB_MAX` | `2048` |  |
| <a id="limit-surface-cache-mib-min"></a>`SURFACE_CACHE_MIB_MIN` | `16` | The range of a level's surface-cache budget (MiB): below 16 the terrain rings alone fill it; above 2 GiB no integrated GPU has it to spare. |
| <a id="limit-surface-light-ms-max"></a>`SURFACE_LIGHT_MS_MAX` | `8` |  |
| <a id="limit-surface-light-ms-min"></a>`SURFACE_LIGHT_MS_MIN` | `0` | The range of a level's GPU time a frame for live surface light (ms): above 8 a 60 Hz frame has little left to draw with. |
| <a id="limit-voxel-cover-budget-bytes-by-tier"></a>`VOXEL_COVER_BUDGET_BYTES_BY_TIER` | `{"low":33554432,"medium":67108864,"high":100663296}` | Memory voxel ground cover may take by tier (bytes): the chunk columns' point sets the page holds and their rows of the culled-instance table, {@link VOXEL_COVER_POINT_BYTES} a point. Sized from the low tier's target of about 100,000 clumps in view with three times as many resident round the camera; over it the cover thins evenly (each column keeps the share of its points with the lowest thresholds), it is never cut off by place. |
| <a id="limit-voxel-ring-scale-max"></a>`VOXEL_RING_SCALE_MAX` | `4` |  |
| <a id="limit-voxel-ring-scale-min"></a>`VOXEL_RING_SCALE_MIN` | `0.25` | The range of a ring scale (a level's `voxelRings`, a scene's per level): a quarter to four times the distances a scene sets. |
| <a id="limit-voxel-walk-gpu-budget-bytes"></a>`VOXEL_WALK_GPU_BUDGET_BYTES` | `16777216` |  |
| <a id="limit-walk-graph-budget-bytes"></a>`WALK_GRAPH_BUDGET_BYTES` | `16777216` | Memory a voxel world's walk graph holds where the world runs (bytes): every resident chunk's standable cells with their clearance and pieces (about 6 bytes a cell and a column table of 2 KB a chunk that has any), the exits between pieces and the path searches' arrays. 0.64 MB over the generated town's 108 chunks (6 × 3 × 6, 58,000 cells, 994 exits) in the phase plan's measurement; a budget the profiler weighs it against, with room above that, not a cap the graph keeps to. |

<a id="limits-project-model--render-settings"></a>
## `render-settings.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-ambient-occlusion-default"></a>`AMBIENT_OCCLUSION_DEFAULT` | `"gtao"` | The kind a project that does not set `ambient_occlusion` draws: GTAO, the only kind before the setting existed, so an existing game keeps its look. |
| <a id="limit-occlusion-culling-default"></a>`OCCLUSION_CULLING_DEFAULT` | `"auto"` |  |
| <a id="limit-render-scale-default"></a>`RENDER_SCALE_DEFAULT` | `1` |  |
| <a id="limit-render-scale-max"></a>`RENDER_SCALE_MAX` | `1` |  |
| <a id="limit-render-scale-min"></a>`RENDER_SCALE_MIN` | `0.5` | The render scale's range. Below half the resolution FSR 1 can no longer rebuild edges (AMD's lowest preset, "performance", is 0.5); 1 is the screen's own resolution (the render pixel ratio's cap still applies). |
| <a id="limit-render-settings-default"></a>`RENDER_SETTINGS_DEFAULT` | `{"ambientOcclusion":"gtao","renderScale":1,"dynamicResolution":false,"occlusionCulling":"auto"}` |  |

<a id="limits-project-model--repeated-rows"></a>
## `repeated-rows.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-repeated-row-entity-ids-max"></a>`REPEATED_ROW_ENTITY_IDS_MAX` | `4` | The objects a folded row names (the count says how many copies there were). |

<a id="limits-project-model--save-schema"></a>
## `save-schema.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-save-limits"></a>`SAVE_LIMITS` | `{"slots":99,"documentBytes":1048576,"thumbnailBytes":65536,"thumbnailSide":512,"settingsText":256,"version":1000000,"metaText":128,"metaBytes":4096,"metaKeyChars":32}` | Engine limits of project saves (documented in docs/manual/features/saves.md). |
| <a id="limit-save-thumbnail-default"></a>`SAVE_THUMBNAIL_DEFAULT` | `{"width":256,"height":144,"format":"jpeg","quality":0.8}` | Defaults (genre-neutral): a 16:9 picture small enough for a slot list, JPEG (every browser encodes it). |
| <a id="limit-script-save-limits"></a>`SCRIPT_SAVE_LIMITS` | `{"keys":64,"valueChars":4096}` | A script's `ctx.save` store (and a play's injected variables, which fill it): keys, and a value's JSON characters. |

<a id="limits-project-model--scatter"></a>
## `scatter.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-scatter-bake-max-candidates"></a>`SCATTER_BAKE_MAX_CANDIDATES` | `33554432` | Candidates one command may look at (a per-request bound like the brushes' dabs: a bake of a large area at a high density is split by area or belongs in ground cover, which is never stored). |
| <a id="limit-scatter-chunk-meters-default"></a>`SCATTER_CHUNK_METERS_DEFAULT` | `2048` | The chunk size (m) a scatter rule's copies are drawn in when it sets none: few draws, culled inside each (view-cull). |
| <a id="limit-scatter-cover-distance-default"></a>`SCATTER_COVER_DISTANCE_DEFAULT` | `40` | How far (m) ground cover reaches from the camera when its rule says nothing. |
| <a id="limit-scatter-limits"></a>`SCATTER_LIMITS` | `{"idLength":32,"density":{"min":0.0001,"max":100},"spacingMax":100,"scale":{"min":0.01,"max":100},"sinkMax":100,"regionName":64,"coverDistance":{"min":1,"max":10000},"shadowDistance":{"min":1,"max":10000},"blobShadow":{"min":0.05,"max":100},"impostorSize":{"min":0.0001,"max":1}}` | Bounds of a rule's values (dimensions of a value, not counts). |
| <a id="limit-scatter-min-normal-y"></a>`SCATTER_MIN_NORMAL_Y` | `0.05` | A surface steeper than this (normal Y) takes no copy (a wall). |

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
| <a id="limit-texture-budget-default-mb"></a>`TEXTURE_BUDGET_DEFAULT_MB` | `512` | The texture budget a project gets unless its settings name one (MiB). Unity's default streaming budget is 512 MB; a mid-range laptop (an integrated GPU sharing 8–16 GiB with the system, as the Iris Xe this engine is measured on) holds that beside the browser, the page and the game's geometry with room to spare. |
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
| <a id="limit-voxel-material-limits"></a>`VOXEL_MATERIAL_LIMITS` | `{"idMin":1,"idMax":4095,"tileMetresMin":0.5,"tileMetresMax":64,"heightDepthMax":0.25,"heightDepthDefault":0.02,"blendMetresMax":0.5,"blendMetresDefault":0.25,"gasColorDefault":"#ffffff","gasDensityDefault":0.5,"gasDensityMax":8}` |  |

<a id="limits-project-model--voxel-portal"></a>
## `voxel-portal.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-voxel-portal-defaults"></a>`VOXEL_PORTAL_DEFAULTS` | `{"open":false,"stops":{"light":true,"sight":true,"walk":true}}` | A door: shut, stopping light, sight and walkers (what a new portal starts as). |
