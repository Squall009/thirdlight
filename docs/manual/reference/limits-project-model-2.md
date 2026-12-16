# Limits and defaults: project-model (part 2, from `manifest.ts`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The limits and defaults `@thirdlight/project-model` defines, by source file. Values are the running build's.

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
| <a id="limit-model-rig-limits"></a>`MODEL_RIG_LIMITS` | `{"nodes":4096,"clips":64,"keyNumbers":262144}` | Engine limits of a rig as data. Nodes and clips match the importer's caps (4,096 nodes, 64 clips). Key numbers (times + values of every channel) bound what one model adds to a play/export manifest: 262,144 numbers is about 3 MB of JSON — a character with 60 bones × 12 clips × 3 channels of 30 keys fits with room; clips past the limit are left out and the rig is marked `truncated` (a socket on it then warns once in the play log). The budget is per model (its animation-only files included), never shared across the project, so a game's hundredth character is read like its first. |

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
| <a id="limit-default-static-shadow-turn-deg"></a>`DEFAULT_STATIC_SHADOW_TURN_DEG` | `0.05` |  |
| <a id="limit-default-surface-cache-mib"></a>`DEFAULT_SURFACE_CACHE_MIB` | `64` | The settings of a level that names neither a tier nor the setting (the default tier's). |
| <a id="limit-default-surface-light-ms"></a>`DEFAULT_SURFACE_LIGHT_MS` | `1.5` |  |
| <a id="limit-fluid-ripple-budget-bytes-by-tier"></a>`FLUID_RIPPLE_BUDGET_BYTES_BY_TIER` | `{"low":327680,"medium":1114112,"high":4259840}` | The ripple field's GPU memory by tier (bytes): its targets at the tier's size and the rings' room. |
| <a id="limit-fog-presence-budget-bytes-by-tier"></a>`FOG_PRESENCE_BUDGET_BYTES_BY_TIER` | `{"low":0,"medium":1048576,"high":1048576}` | Fog's presence field's GPU memory by tier (bytes): its targets where the tier runs interactive fog, else none. |
| <a id="limit-fog-window-budget-bytes-by-tier"></a>`FOG_WINDOW_BUDGET_BYTES_BY_TIER` | `{"low":262144,"medium":2097152,"high":8388608}` | The fog's density window's GPU memory by tier (bytes): its cells at the tier's size, two bytes a texel. |
| <a id="limit-frame-budget-by-tier"></a>`FRAME_BUDGET_BY_TIER` | `{"low":{"tier":"low","hz":30,"intervalMs":33.333333333333336,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.105},"gpuIdle":{"lighting":0.0525},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2},"impostorBake":{"category":"props","thread":"page","ms":2},"fogWindow":{"category":"voxelApply","thread":"page","ms":1},"farRecolour":{"category":"voxelApply","thread":"page","ms":4},"netSpawn":{"category":"other","thread":"sim","ms":2},"voxelMaterialUpload":{"category":"voxelApply","thread":"page","share":0.06}},"settleCellsPerTick":2048},"medium":{"tier":"medium","hz":60,"intervalMs":16.666666666666668,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.18},"gpuIdle":{"lighting":0.09},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2},"impostorBake":{"category":"props","thread":"page","ms":2},"fogWindow":{"category":"voxelApply","thread":"page","ms":1},"farRecolour":{"category":"voxelApply","thread":"page","ms":4},"netSpawn":{"category":"other","thread":"sim","ms":2},"voxelMaterialUpload":{"category":"voxelApply","thread":"page","share":0.06}},"settleCellsPerTick":2048},"high":{"tier":"high","hz":60,"intervalMs":16.666666666666668,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.18},"gpuIdle":{"lighting":0.09},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2},"impostorBake":{"category":"props","thread":"page","ms":2},"fogWindow":{"category":"voxelApply","thread":"page","ms":1},"farRecolour":{"category":"voxelApply","thread":"page","ms":4},"netSpawn":{"category":"other","thread":"sim","ms":2},"voxelMaterialUpload":{"category":"voxelApply","thread":"page","share":0.06}},"settleCellsPerTick":2048}}` | Each tier's frame budget: the one place it is defined. |
| <a id="limit-gpu-pass-budget"></a>`GPU_PASS_BUDGET` | `{"near":"render","far":"render","shadows":"lighting","lighting":"lighting","post":"other","effects":"effects","fluids":"render","plants":"render","fog":"render"}` | The GPU budget row (`FrameBudget.gpu`) each measured category is held against: the draws are render, shadows join the lighting (a shadow is direct light, and the lighting choice is judged by both), the post stack is other, the fluids and plants are drawn surfaces and the fog a drawn volume (render). |
| <a id="limit-impostor-budget-bytes-by-tier"></a>`IMPOSTOR_BUDGET_BYTES_BY_TIER` | `{"low":50331648,"medium":83886080,"high":125829120}` | GPU memory the page's impostor atlases may take by tier (bytes): an atlas is one model's (a species asking for `impostorSize`), about 10.7 MiB (two 1,024² RGBA8 targets with their mips), so low holds four models' at once and the higher tiers more. An atlas no set draws and no species asks for is let go. Past it a model is not baked and its far copies keep the model's last level, until an atlas is let go; never a count of species. |
| <a id="limit-light-volume-budget-bytes-by-tier"></a>`LIGHT_VOLUME_BUDGET_BYTES_BY_TIER` | `{"low":37748736,"medium":37748736,"high":50331648}` | GPU memory the voxel light volume may take by tier (bytes): its pool of brick slots (each a brick's 64 cells' six faces, their colours and glows, and its lamp list), its index and the update's buffers. Its slots are as many as fit (the window's kept bricks: 8,977–9,910 of level 0 and the coarse levels at the town's views with ±48 m, measured in the phase plan), so the row is the pool's size, never a count of bricks a scene may have. |
| <a id="limit-low-frame-rate-cap"></a>`LOW_FRAME_RATE_CAP` | `30` | The engine's low level's frame-rate cap: low is the integrated-GPU target (an Iris Xe at 720p upscaled), and 30 frames a second leaves it the room a 60 Hz frame does not. |
| <a id="limit-low-memory-budget-mib"></a>`LOW_MEMORY_BUDGET_MIB` | `{"total":4096,"pageHeap":1536,"gpu":2560}` | The memory the engine's low level is designed to (MiB): the minimum spec is an 8 GB machine, not a phone, and about half of it is the game's, page and GPU together (an integrated GPU's memory is the system's). Split as the page's JavaScript heap (with the array buffers it holds) and the GPU memory the browser's GPU process holds (the driver's resident count): the GPU side holds the voxel meshes, the far atlas and the texture arrays, which grow with the tier's budgets, the page only the copies it keeps to draw them. The low tier's budgets (voxel stream, far field, textures, surface cache) are sized to fit inside it; the benches report what they measure against it. Medium and high have no budget of their own until they are measured on their own hardware, and none of their budgets is below low's. |
| <a id="limit-memory-budget-by-tier"></a>`MEMORY_BUDGET_BY_TIER` | `{"low":{"tier":"low","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":805306368,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"instanceSets","label":"instance sets' buffers and copy rows held round the camera (a reading, never a cap)","side":"page","bytes":16777216,"from":"INSTANCE_SETS_READING_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":1073741824,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":33554432,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":37748736,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":33554432,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings)","side":"gpu","bytes":327680,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":0,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"impostors","label":"plants' impostor atlases (one a model asked for by a species' impostor size)","side":"gpu","bytes":50331648,"from":"IMPOSTOR_BUDGET_BYTES_BY_TIER"},{"id":"fogWindow","label":"fog's density window round the camera (a density and a material slot a cell)","side":"gpu","bytes":262144,"from":"FOG_WINDOW_BUDGET_BYTES_BY_TIER"},{"id":"fogPresence","label":"fog's presence field round the camera (where movers cleared interactive fog, the band and the regrow rate)","side":"gpu","bytes":0,"from":"FOG_PRESENCE_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":{"page":1610612736,"gpu":2684354560},"sums":{"page":1501560832,"gpu":2353594368}},"medium":{"tier":"medium","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":805306368,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"instanceSets","label":"instance sets' buffers and copy rows held round the camera (a reading, never a cap)","side":"page","bytes":16777216,"from":"INSTANCE_SETS_READING_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":1073741824,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":67108864,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":37748736,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":67108864,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings)","side":"gpu","bytes":1114112,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":7378560,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"impostors","label":"plants' impostor atlases (one a model asked for by a species' impostor size)","side":"gpu","bytes":83886080,"from":"IMPOSTOR_BUDGET_BYTES_BY_TIER"},{"id":"fogWindow","label":"fog's density window round the camera (a density and a material slot a cell)","side":"gpu","bytes":2097152,"from":"FOG_WINDOW_BUDGET_BYTES_BY_TIER"},{"id":"fogPresence","label":"fog's presence field round the camera (where movers cleared interactive fog, the band and the regrow rate)","side":"gpu","bytes":1048576,"from":"FOG_PRESENCE_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":null,"sums":{"page":1535115264,"gpu":2431751808}},"high":{"tier":"high","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":1073741824,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"instanceSets","label":"instance sets' buffers and copy rows held round the camera (a reading, never a cap)","side":"page","bytes":16777216,"from":"INSTANCE_SETS_READING_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":2147483648,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":134217728,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":50331648,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":100663296,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings)","side":"gpu","bytes":4259840,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":16588800,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"impostors","label":"plants' impostor atlases (one a model asked for by a species' impostor size)","side":"gpu","bytes":125829120,"from":"IMPOSTOR_BUDGET_BYTES_BY_TIER"},{"id":"fogWindow","label":"fog's density window round the camera (a density and a material slot a cell)","side":"gpu","bytes":8388608,"from":"FOG_WINDOW_BUDGET_BYTES_BY_TIER"},{"id":"fogPresence","label":"fog's presence field round the camera (where movers cleared interactive fog, the band and the regrow rate)","side":"gpu","bytes":1048576,"from":"FOG_PRESENCE_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":null,"sums":{"page":1837105152,"gpu":3645775872}}}` | Each tier's memory budget with no machine figure: the frozen floor every page starts from and the one a page holds to where its platform reports nothing (the frame budget's memory side). |
| <a id="limit-memory-scale-max"></a>`MEMORY_SCALE_MAX` | `4` | The most a scaled budget grows past its floor, and what a player's "texture memory" may ask where the figure the GPU is judged by was not reported. At high a machine reaches it only with about 16.4 GiB of GPU target (a card reporting 22 GiB or more); the desktop shell reports no GPU memory, so a discrete card there needs 256 GB of system memory (an eighth of it assumed) or the player's setting. Nothing is grown by probing. |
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
