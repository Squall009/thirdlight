# Limits and defaults: project-model (part 3, from `quality-levels.ts`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The limits and defaults `@thirdlight/project-model` defines, by source file. Values are the running build's.

<a id="limits-project-model--quality-levels"></a>
## `quality-levels.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-contact-shadows"></a>`DEFAULT_CONTACT_SHADOWS` | `true` |  |
| <a id="limit-default-lighting-tier"></a>`DEFAULT_LIGHTING_TIER` | `"medium"` | The tier of a level that names none. |
| <a id="limit-default-quality-levels"></a>`DEFAULT_QUALITY_LEVELS` | `[{"id":"low","name":"Low","lighting":"low","post":{"bloom":{"enabled":false},"ssao":{"enabled":false},"dof":{"enabled":false},"antialias":"taau"},"renderScale":0.667,"dynamicResolution":true,"shadowMapSize":2048,"frameRateCap":60},{"id":"medium","name":"Medium","lighting":"medium","post":{"ssao":{"enabled":false},"dof":{"enabled":false},"antialias":"taau"},"renderScale":0.667,"dynamicResolution":true},{"id":"high","name":"High","lighting":"high","post":{"antialias":"taau"},"dynamicResolution":true}]` | The engine's levels, for a project that lists none, one per lighting tier: low draws no bloom, ambient occlusion or depth of field, at `UPSCALED_RENDER_SCALE` with dynamic resolution (and, like medium, MSAA where no post stack anti-aliases: an upscale wants an anti-aliased input), capped at `LOW_FRAME_RATE_CAP`, its largest shadow map 2048; medium drops ambient occlusion and depth of field and draws at `UPSCALED_RENDER_SCALE` with dynamic resolution (the scale and dynamic resolution are defaults under the project's own `render_scale` and `dynamic_resolution`, where it sets them: the adapter's quality control); high draws the look as authored at the project's render scale, which dynamic resolution lowers only while the GPU is over its budget and only so far (`levelLeastScaleShare`). Every level anti-aliases with temporal upscaling where the look anti-aliases (`ANTIALIAS_KINDS`: the look's own FXAA or SMAA in its place on WebGL 2 and in the editor's Scene view). |
| <a id="limit-default-reflections"></a>`DEFAULT_REFLECTIONS` | `"medium"` |  |
| <a id="limit-default-shadow-atlas"></a>`DEFAULT_SHADOW_ATLAS` | `4096` |  |
| <a id="limit-default-static-shadow-turn-deg"></a>`DEFAULT_STATIC_SHADOW_TURN_DEG` | `0.25` |  |
| <a id="limit-default-surface-cache-mib"></a>`DEFAULT_SURFACE_CACHE_MIB` | `64` | The settings of a level that names neither a tier nor the setting (the default tier's). |
| <a id="limit-default-surface-light-ms"></a>`DEFAULT_SURFACE_LIGHT_MS` | `1.5` |  |
| <a id="limit-default-voxel-baked-light"></a>`DEFAULT_VOXEL_BAKED_LIGHT` | `"near"` |  |
| <a id="limit-fluid-ripple-budget-bytes-by-tier"></a>`FLUID_RIPPLE_BUDGET_BYTES_BY_TIER` | `{"low":851968,"medium":1638400,"high":4784128}` | The GPU memory of what stirs the fluids by tier (bytes): the ripple field's targets at the tier's size, the rings' room and the moving water's table. |
| <a id="limit-fog-presence-budget-bytes-by-tier"></a>`FOG_PRESENCE_BUDGET_BYTES_BY_TIER` | `{"low":0,"medium":1048576,"high":1048576}` | Fog's presence field's GPU memory by tier (bytes): its targets where the tier runs interactive fog, else none. |
| <a id="limit-fog-window-budget-bytes-by-tier"></a>`FOG_WINDOW_BUDGET_BYTES_BY_TIER` | `{"low":262144,"medium":2097152,"high":8388608}` | The fog's density window's GPU memory by tier (bytes): its cells at the tier's size, two bytes a texel. |
| <a id="limit-frame-budget-by-tier"></a>`FRAME_BUDGET_BY_TIER` | `{"low":{"tier":"low","hz":60,"intervalMs":16.666666666666668,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.18},"gpuIdle":{"lighting":0.09},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2},"impostorBake":{"category":"props","thread":"page","ms":2},"fogWindow":{"category":"voxelApply","thread":"page","ms":1},"farRecolour":{"category":"voxelApply","thread":"page","ms":4},"netSpawn":{"category":"other","thread":"sim","ms":2},"voxelMaterialUpload":{"category":"voxelApply","thread":"page","share":0.06},"instanceAttach":{"category":"props","thread":"page","ms":2.5},"drawTurn":{"category":"render","thread":"page","share":0.08},"sceneRealize":{"category":"props","thread":"page","share":0.12},"skyLight":{"category":"lighting","thread":"page","ms":1},"postStack":{"category":"render","thread":"page","share":0.12},"surfaceTexels":{"category":"lighting","thread":"page","share":0.1},"probeTiles":{"category":"lighting","thread":"page","share":0.05},"firstTextures":{"category":"render","thread":"page","share":0.12}},"settleSpansPerTick":5120},"medium":{"tier":"medium","hz":60,"intervalMs":16.666666666666668,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.18},"gpuIdle":{"lighting":0.09},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2},"impostorBake":{"category":"props","thread":"page","ms":2},"fogWindow":{"category":"voxelApply","thread":"page","ms":1},"farRecolour":{"category":"voxelApply","thread":"page","ms":4},"netSpawn":{"category":"other","thread":"sim","ms":2},"voxelMaterialUpload":{"category":"voxelApply","thread":"page","share":0.06},"instanceAttach":{"category":"props","thread":"page","ms":2.5},"drawTurn":{"category":"render","thread":"page","share":0.08},"sceneRealize":{"category":"props","thread":"page","share":0.12},"skyLight":{"category":"lighting","thread":"page","ms":1},"postStack":{"category":"render","thread":"page","share":0.12},"surfaceTexels":{"category":"lighting","thread":"page","share":0.1},"probeTiles":{"category":"lighting","thread":"page","share":0.05},"firstTextures":{"category":"render","thread":"page","share":0.12}},"settleSpansPerTick":5120},"high":{"tier":"high","hz":60,"intervalMs":16.666666666666668,"page":{"render":0.25,"voxelApply":0.25,"props":0.08,"characters":0.04,"effects":0.04,"lighting":0.06,"ui":0.04,"audio":0.02,"other":0.07},"sim":{"scripts":0.25,"physics":0.15,"pathfinding":0.1,"characters":0.1,"voxelStream":0.2,"audio":0.02,"other":0.08},"jobs":{"voxelMesh":0.8,"voxelStream":0.1},"gpu":{"render":0.55,"lighting":0.2,"effects":0.08,"other":0.12},"gpuPasses":{"shadows":0.02,"lighting":0.18},"gpuIdle":{"lighting":0.09},"slices":{"voxelBatch":{"category":"voxelApply","thread":"page","share":0.25},"farSelect":{"category":"voxelStream","thread":"sim","ms":2},"voxelDerive":{"category":"voxelStream","thread":"sim","ms":2},"voxelEditDerive":{"category":"voxelStream","thread":"sim","ms":8},"voxelCollisionAdd":{"category":"physics","thread":"sim","ms":4},"staticMerge":{"category":"props","thread":"page","ms":4},"decalClip":{"category":"props","thread":"page","ms":4},"surfacePrepare":{"category":"lighting","thread":"page","ms":1},"probePlace":{"category":"lighting","thread":"page","ms":1},"scenePrep":{"category":"other","thread":"sim","ms":4},"scatterBuild":{"category":"props","thread":"page","ms":4},"farFinePack":{"category":"voxelStream","thread":"sim","ms":4},"voxelCover":{"category":"voxelApply","thread":"page","ms":1},"fluidSettle":{"category":"voxelStream","thread":"sim","ms":2},"impostorBake":{"category":"props","thread":"page","ms":2},"fogWindow":{"category":"voxelApply","thread":"page","ms":1},"farRecolour":{"category":"voxelApply","thread":"page","ms":4},"netSpawn":{"category":"other","thread":"sim","ms":2},"voxelMaterialUpload":{"category":"voxelApply","thread":"page","share":0.06},"instanceAttach":{"category":"props","thread":"page","ms":2.5},"drawTurn":{"category":"render","thread":"page","share":0.08},"sceneRealize":{"category":"props","thread":"page","share":0.12},"skyLight":{"category":"lighting","thread":"page","ms":1},"postStack":{"category":"render","thread":"page","share":0.12},"surfaceTexels":{"category":"lighting","thread":"page","share":0.1},"probeTiles":{"category":"lighting","thread":"page","share":0.05},"firstTextures":{"category":"render","thread":"page","share":0.12}},"settleSpansPerTick":5120}}` | Each tier's frame budget: the one place it is defined. |
| <a id="limit-gpu-pass-budget"></a>`GPU_PASS_BUDGET` | `{"near":"render","far":"render","shadows":"lighting","lighting":"lighting","post":"other","effects":"effects","fluids":"render","plants":"render","fog":"render","relief":"render"}` | The GPU budget row (`FrameBudget.gpu`) each measured category is held against: the draws are render, shadows join the lighting (a shadow is direct light, and the lighting choice is judged by both), the post stack is other, the fluids and plants are drawn surfaces and the fog a drawn volume (render). |
| <a id="limit-impostor-budget-bytes-by-tier"></a>`IMPOSTOR_BUDGET_BYTES_BY_TIER` | `{"low":50331648,"medium":83886080,"high":125829120}` | GPU memory the page's impostor atlases may take by tier (bytes): an atlas is one model's (a species or a loaded instance set asking for `impostorSize`; one atlas a model however many ask), about 10.7 MiB as drawn (two 1,024² RGBA8 targets with their mips) and a quarter of that once compressed (WebGPU), so low holds four models' at once as drawn, about fourteen compressed, and the higher tiers more. An atlas no set draws and no species or loaded set asks for is let go. Past it a model is not baked and its far copies keep the model's last level, until an atlas is let go; never a count of species or sets. |
| <a id="limit-light-volume-budget-bytes-by-tier"></a>`LIGHT_VOLUME_BUDGET_BYTES_BY_TIER` | `{"low":37748736,"medium":37748736,"high":50331648}` | GPU memory the voxel light volume may take by tier (bytes): its pool of brick slots (each a brick's 64 cells' six faces, their colours and glows, and its lamp list), its index and the update's buffers. Its slots are as many as fit (the window's kept bricks: 8,977–9,910 of level 0 and the coarse levels at the town's views with ±48 m, measured in the phase plan), so the row is the pool's size, never a count of bricks a scene may have. |
| <a id="limit-low-frame-rate-cap"></a>`LOW_FRAME_RATE_CAP` | `60` | The engine's low level's frame-rate cap: the rate low is made to hold on the integrated-GPU target (an Iris Xe at 720p upscaled). A level with a cap keeps to it; it is not halved when frames come late. |
| <a id="limit-low-memory-budget-mib"></a>`LOW_MEMORY_BUDGET_MIB` | `{"total":4096,"pageHeap":1536,"gpu":2560}` | The memory the engine's low level is designed to (MiB): the minimum spec is an 8 GB machine, not a phone, and about half of it is the game's, page and GPU together (an integrated GPU's memory is the system's). Split as the page's JavaScript heap (with the array buffers it holds) and the GPU memory the browser's GPU process holds (the driver's resident count): the GPU side holds the voxel meshes, the far atlas and the texture arrays, which grow with the tier's budgets, the page only the copies it keeps to draw them. The low tier's budgets (voxel stream, far field, textures, surface cache) are sized to fit inside it; the benches report what they measure against it. Medium and high have no budget of their own until they are measured on their own hardware, and none of their budgets is below low's. |
| <a id="limit-memory-budget-by-tier"></a>`MEMORY_BUDGET_BY_TIER` | `{"low":{"tier":"low","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":805306368,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"instanceSets","label":"instance sets' buffers and copy rows held round the camera (a reading, never a cap)","side":"page","bytes":16777216,"from":"INSTANCE_SETS_READING_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":1073741824,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":33554432,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":37748736,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":33554432,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings), and the table of moving water's surface","side":"gpu","bytes":851968,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":0,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"impostors","label":"impostor atlases (one a model asked for by a species' or an instance set's impostor size)","side":"gpu","bytes":50331648,"from":"IMPOSTOR_BUDGET_BYTES_BY_TIER"},{"id":"fogWindow","label":"fog's density window round the camera (a density and a material slot a cell)","side":"gpu","bytes":262144,"from":"FOG_WINDOW_BUDGET_BYTES_BY_TIER"},{"id":"fogPresence","label":"fog's presence field round the camera (where movers cleared interactive fog, the band and the regrow rate)","side":"gpu","bytes":0,"from":"FOG_PRESENCE_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":{"page":1610612736,"gpu":2684354560},"sums":{"page":1501560832,"gpu":2354118656}},"medium":{"tier":"medium","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":805306368,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"instanceSets","label":"instance sets' buffers and copy rows held round the camera (a reading, never a cap)","side":"page","bytes":16777216,"from":"INSTANCE_SETS_READING_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":1073741824,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":67108864,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":37748736,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":67108864,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings), and the table of moving water's surface","side":"gpu","bytes":1638400,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":7378560,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"impostors","label":"impostor atlases (one a model asked for by a species' or an instance set's impostor size)","side":"gpu","bytes":83886080,"from":"IMPOSTOR_BUDGET_BYTES_BY_TIER"},{"id":"fogWindow","label":"fog's density window round the camera (a density and a material slot a cell)","side":"gpu","bytes":2097152,"from":"FOG_WINDOW_BUDGET_BYTES_BY_TIER"},{"id":"fogPresence","label":"fog's presence field round the camera (where movers cleared interactive fog, the band and the regrow rate)","side":"gpu","bytes":1048576,"from":"FOG_PRESENCE_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":null,"sums":{"page":1535115264,"gpu":2432276096}},"high":{"tier":"high","entries":[{"id":"voxelStream","label":"voxel streaming (chunks, derived parts, overlay, tables, mips, kits)","side":"page","bytes":1073741824,"from":"VOXEL_STREAM_BUDGET_BYTES"},{"id":"regionStitch","label":"voxel open regions stitched across chunks","side":"page","bytes":8388608,"from":"REGION_STITCH_BUDGET_BYTES"},{"id":"walkGraph","label":"voxel walk graph (standable cells, pieces, exits, the path searches' arrays)","side":"page","bytes":16777216,"from":"WALK_GRAPH_BUDGET_BYTES"},{"id":"physics","label":"physics memory (the simulation stops past it)","side":"page","bytes":536870912,"from":"PHYSICS_MEMORY_CAP_BYTES"},{"id":"farSelection","label":"far nodes drawn at once (their stored bytes)","side":"page","bytes":50331648,"from":"FAR_BUDGET_BYTES"},{"id":"sceneObjects","label":"a scene's objects (each scene)","side":"page","bytes":33554432,"from":"SCENE_OBJECT_BUDGET_BYTES"},{"id":"instanceSets","label":"instance sets' buffers and copy rows held round the camera (a reading, never a cap)","side":"page","bytes":16777216,"from":"INSTANCE_SETS_READING_BYTES"},{"id":"farGpu","label":"far field on the GPU","side":"gpu","bytes":402653184,"from":"FAR_GPU_BUDGET_BYTES_BY_TIER"},{"id":"textures","label":"streamed textures (the project may set its own)","side":"gpu","bytes":536870912,"from":"TEXTURE_BUDGET_DEFAULT_MB"},{"id":"voxelMaterials","label":"voxel material pool (the slots of the texture sets drawn near the camera)","side":"gpu","bytes":2147483648,"from":"VOXEL_MATERIAL_POOL_BYTES_BY_TIER"},{"id":"surfaceCache","label":"surface cache","side":"gpu","bytes":134217728,"from":"LIGHTING_TIER_SETTINGS.surfaceCacheMiB"},{"id":"probes","label":"probe tiles","side":"gpu","bytes":134217728,"from":"PROBE_RESIDENT_BYTES"},{"id":"lightVolume","label":"voxel light volume (its pool of brick slots, index and lamp lists)","side":"gpu","bytes":50331648,"from":"LIGHT_VOLUME_BUDGET_BYTES_BY_TIER"},{"id":"sunField","label":"voxel sun field (columns' tops and shade lines)","side":"gpu","bytes":67108864,"from":"SUN_FIELD_BUDGET_BYTES"},{"id":"voxelWalk","label":"voxel occupancy walk's blocks on the GPU","side":"gpu","bytes":16777216,"from":"VOXEL_WALK_GPU_BUDGET_BYTES"},{"id":"voxelCover","label":"voxel ground cover (chunk columns' point sets and their rows of the culled-instance table)","side":"page","bytes":100663296,"from":"VOXEL_COVER_BUDGET_BYTES_BY_TIER"},{"id":"fluidRipples","label":"fluids' ripple field round the camera (its two height targets and splashes' rings), and the table of moving water's surface","side":"gpu","bytes":4784128,"from":"FLUID_RIPPLE_BUDGET_BYTES_BY_TIER"},{"id":"sceneColour","label":"the scene-colour copy fluids refract (a 1080p screen at the tier's render scale)","side":"gpu","bytes":16588800,"from":"SCENE_COLOUR_BUDGET_BYTES_BY_TIER"},{"id":"impostors","label":"impostor atlases (one a model asked for by a species' or an instance set's impostor size)","side":"gpu","bytes":125829120,"from":"IMPOSTOR_BUDGET_BYTES_BY_TIER"},{"id":"fogWindow","label":"fog's density window round the camera (a density and a material slot a cell)","side":"gpu","bytes":8388608,"from":"FOG_WINDOW_BUDGET_BYTES_BY_TIER"},{"id":"fogPresence","label":"fog's presence field round the camera (where movers cleared interactive fog, the band and the regrow rate)","side":"gpu","bytes":1048576,"from":"FOG_PRESENCE_BUDGET_BYTES_BY_TIER"},{"id":"undo","label":"voxel undo (each world, in the backend)","side":"backend","bytes":67108864,"from":"UNDO_MEMORY_BUDGET_BYTES"}],"target":null,"sums":{"page":1837105152,"gpu":3646300160}}}` | Each tier's memory budget with no machine figure: the frozen floor every page starts from and the one a page holds to where its platform reports nothing (the frame budget's memory side). |
| <a id="limit-memory-scale-max"></a>`MEMORY_SCALE_MAX` | `8` | The most a scaled budget grows past its floor on a graphics card with memory of its own. At high a 32 GB card gets about 5.9, a 24 GB one 4.3 and a 48 GB one this; the material pool's arrays end at their layers and bytes before that (`VOXEL_POOL_MAX_LAYERS`, `VOXEL_ARRAY_MAX_BYTES`). Nothing is grown by probing. |
| <a id="limit-physics-memory-cap-bytes"></a>`PHYSICS_MEMORY_CAP_BYTES` | `536870912` | Engine limit: the physics engine's WebAssembly memory may grow to this many bytes; past it the simulation stops with `physics_memory_limit` instead of growing without bound (a runaway spawn loop, a leak). 512 MiB is far above any benchmark scene (the 16 000-entity one uses a few MiB). |
| <a id="limit-pixel-ratio-cap-max"></a>`PIXEL_RATIO_CAP_MAX` | `2` |  |
| <a id="limit-pixel-ratio-cap-min"></a>`PIXEL_RATIO_CAP_MIN` | `1` | The range of a level's pixel-ratio cap. Below 1 the render scale is the knob (it upscales with FSR 1); above 2 a HiDPI display draws four times the pixels of a 1080p one for a difference few players see. |
| <a id="limit-player-memory-scale-max"></a>`PLAYER_MEMORY_SCALE_MAX` | `4` | The most a player's "texture memory" asks for, where the figure the GPU is judged by was not reported. It also means "as much as there is": a machine that is given more by itself keeps that. |
| <a id="limit-region-stitch-budget-bytes"></a>`REGION_STITCH_BUDGET_BYTES` | `8388608` |  |
| <a id="limit-scene-colour-budget-bytes-by-tier"></a>`SCENE_COLOUR_BUDGET_BYTES_BY_TIER` | `{"low":0,"medium":7378560,"high":16588800}` | The scene-colour copy's GPU memory by tier (bytes): none where the tier draws no refraction; else the frame's size at the engine's level's render scale. |
| <a id="limit-scene-object-budget-bytes"></a>`SCENE_OBJECT_BUDGET_BYTES` | `33554432` | The bytes one scene's document may take: about four times what 16,384 plain objects take (a box as createEntity makes it is about 530 bytes). Here, not with the scene's byte count (`scene-memory.ts`), so the budget table reads it without the serializer's imports. |
| <a id="limit-shared-memory-scale-max"></a>`SHARED_MEMORY_SCALE_MAX` | `4` | The most on a GPU that shares the system's memory (every other program needs it too), and on a card nothing is known of. |
| <a id="limit-sun-field-budget-bytes"></a>`SUN_FIELD_BUDGET_BYTES` | `67108864` | Memory the default path of a voxel world holds beside its streaming (bytes; measured on the town inside the 8 km world): the sun field's tops and shade lines on the GPU (55 MB with its page copy), the occupancy walk's blocks on the GPU (8.5 MB), the open regions' stitch on the page (4.2 MB). Budgets the profiler weighs them against; they are sized with room above those readings, not caps the systems keep to. |
| <a id="limit-surface-cache-mib-max"></a>`SURFACE_CACHE_MIB_MAX` | `2048` |  |
| <a id="limit-surface-cache-mib-min"></a>`SURFACE_CACHE_MIB_MIN` | `16` | The range of a level's surface-cache budget (MiB): below 16 the terrain rings alone fill it; above 2 GiB no integrated GPU has it to spare. |
| <a id="limit-surface-light-ms-max"></a>`SURFACE_LIGHT_MS_MAX` | `8` |  |
| <a id="limit-surface-light-ms-min"></a>`SURFACE_LIGHT_MS_MIN` | `0` | The range of a level's GPU time a frame for live surface light (ms): above 8 a 60 Hz frame has little left to draw with. |
| <a id="limit-system-memory-scale-max"></a>`SYSTEM_MEMORY_SCALE_MAX` | `4` | The most a page budget grows past its floor with the system's memory. |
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
| <a id="limit-render-settings-default"></a>`RENDER_SETTINGS_DEFAULT` | `{"ambientOcclusion":"gtao","renderScale":1,"dynamicResolution":false,"sharpPixels":false,"occlusionCulling":"auto"}` |  |

<a id="limits-project-model--repeated-rows"></a>
## `repeated-rows.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-repeated-row-entity-ids-max"></a>`REPEATED_ROW_ENTITY_IDS_MAX` | `4` | The objects a folded row names (the count says how many copies there were). |

<a id="limits-project-model--roster"></a>
## `roster.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-player-name"></a>`MAX_PLAYER_NAME` | `32` | The longest player name (it is drawn over a head or in a list). |
| <a id="limit-max-roster-entries"></a>`MAX_ROSTER_ENTRIES` | `128` | Roster entries one frame carries (a whole game coming in at once: everybody joins and is handed a character); more wait for the next. |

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

<a id="limits-project-model--senses"></a>
## `senses.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-senses-defaults"></a>`SENSES_DEFAULTS` | `{"sight":25,"angle":130,"near":1.2,"hearing":1,"notices":0.6,"remembers":20,"players":true}` | The values of absent fields (the header says why). |
| <a id="limit-senses-eyes-max"></a>`SENSES_EYES_MAX` | `100` |  |
| <a id="limit-senses-limits"></a>`SENSES_LIMITS` | `{"sight":{"min":0,"max":1000},"angle":{"min":1,"max":360},"near":{"min":0,"max":100},"hearing":{"min":0,"max":100},"notices":{"min":0,"max":600},"remembers":{"min":0,"max":3600}}` | The number fields' ranges, how far off its eyes may be (m), and how many tags it takes. |
| <a id="limit-senses-tags-max"></a>`SENSES_TAGS_MAX` | `8` |  |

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

<a id="limits-project-model--view-attach"></a>
## `view-attach.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-view-attach-limits"></a>`VIEW_ATTACH_LIMITS` | `{"offset":100,"scaleMin":0.001,"scaleMax":1000,"fovY":{"min":1,"max":179}}` | Engine limits: within 100 m of the camera (a cockpit's walls, a sign across the view; what is farther belongs to the scene); a scale as a socket's; a field of view as a camera's. |

<a id="limits-project-model--voxel-damage"></a>
## `voxel-damage.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-voxel-damage-limits"></a>`VOXEL_DAMAGE_LIMITS` | `{"looksMax":4,"integrityMin":1,"integrityMax":14,"cracksDefault":14,"rubbleShareDefault":0.35}` |  |
