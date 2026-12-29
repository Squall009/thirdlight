# Content documents (environment to input)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The project's content blocks and their fields. Paths with `[]` are list items and `{}` map values.

<a id="content-environment"></a>
## environment — Environment

The quality levels, the default level and the environment presets (each scene has its own look).

- In every project: no
- Written by: [`setEnvironment`](ops-detail-p-w.md#op-setEnvironment)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `quality` | string, ≥ 1 chars |  |  | **Quality.** The quality level a game starts at, one of the levels' ids (players change it in Settings; absent: the highest level whose lighting tier the device fits, an untiered level counting as medium). |
| `qualityLevels` | list of objects, ≥ 1 items |  |  | **Quality levels.** The project's quality levels, lowest first (absent: the engine's low, medium and high, one per lighting tier: low draws no bloom, capped at 60 fps; low and medium no AO or depth of field, at a 0.667 render scale with dynamic resolution and temporal upscaling; high at the project's render scale, down to 80 % of it while the GPU is over budget). |
| `qualityLevels[]` | object |  |  | **Quality level.** Graphics settings players pick from. (rules: Level ids are unique.) |
| `qualityLevels[].id` | string, 1–32 chars |  |  | **Id.** Named by environment.quality, a player's setting and game-control setQuality. (required) |
| `qualityLevels[].name` | string, 1–64 chars |  |  | **Name.** Shown to players (absent: the id). |
| `qualityLevels[].post` | object |  |  | **Post-processing.** Per effect, what this level changes where the look has it on; Off turns it off (never on). |
| `qualityLevels[].post.antialias` | enum: `none`, `fxaa`, `smaa`, `taau` | `"none"` |  | **Anti-aliasing.** Smooths jagged edges. Temporal upscaling also draws a render scale below 1 at the full resolution. (choices: `none` = None, `fxaa` = FXAA, `smaa` = SMAA, `taau` = Temporal upscaling (TAAU)) |
| `qualityLevels[].post.bloom` | object |  |  | **Bloom.** Bright parts glow. |
| `qualityLevels[].post.bloom.enabled` | bool | `true` |  | **On.** Off: off at this level. |
| `qualityLevels[].post.bloom.strength` | number | `0.2` | 0 – 3, step 0.05 | **Strength.** Glow strength. |
| `qualityLevels[].post.bloom.radius` | number | `0.4` | 0 – 1, step 0.05 | **Radius.** Glow spread. |
| `qualityLevels[].post.bloom.threshold` | number | `0.85` | 0 – 8, step 0.05 | **Threshold.** The brightness after exposure where glow starts (fading in just below it); only the part above it glows. |
| `qualityLevels[].post.vignette` | object |  |  | **Vignette.** Darkened corners. |
| `qualityLevels[].post.vignette.enabled` | bool | `true` |  | **On.** Off: off at this level. |
| `qualityLevels[].post.vignette.darkness` | number | `0.5` | 0 – 1, step 0.05 | **Darkness.** How dark the corners get. |
| `qualityLevels[].post.vignette.offset` | number | `1` | 0 – 2, step 0.05 | **Size.** How far in it reaches. |
| `qualityLevels[].post.ssao` | object |  |  | **Ambient occlusion.** Contact shadows in creases. |
| `qualityLevels[].post.ssao.enabled` | bool | `true` |  | **On.** Off: off at this level. |
| `qualityLevels[].post.ssao.radius` | number | `0.5` | 0.01 – 4, step 0.01, m | **Radius.** How far it looks. |
| `qualityLevels[].post.ssao.intensity` | number | `1` | 0 – 4, step 0.05 | **Intensity.** How dark. |
| `qualityLevels[].post.dof` | object |  |  | **Depth of field.** Blur away from the focus distance. |
| `qualityLevels[].post.dof.enabled` | bool | `true` |  | **On.** Off: off at this level. |
| `qualityLevels[].post.dof.focus` | number | `10` | 0.1 – 1000, step 0.1, m | **Focus.** Sharp at this distance. |
| `qualityLevels[].post.dof.followTarget` | bool | `false` |  | **Focus on the camera's target.** Sharp at what the live camera follows or looks at, wherever that goes; at the focus distance where it has no target. |
| `qualityLevels[].post.dof.aperture` | number | `0.002` | 0 – 0.1, step 0.0005 | **Aperture.** Blur amount. |
| `qualityLevels[].post.dof.maxBlur` | number | `0.01` | 0 – 0.05, step 0.001 | **Max blur.** Blur limit. |
| `qualityLevels[].renderScale` | number |  | 0.5 – 1, step 0.05 | **Resolution scale.** Drawn at this share of the resolution, FSR 1 upscaled (absent: render_scale). |
| `qualityLevels[].pixelRatio` | number |  | 1 – 2, step 0.25 | **Pixel density.** Most pixels per CSS pixel on HiDPI displays (absent: 1). |
| `qualityLevels[].msaa` | int (one of 0 = Off, 4 = 4×) |  | step 1 | **MSAA.** Multisampling without a post stack (absent: 4). |
| `qualityLevels[].shadowMapSize` | int (one of 512, 1024, 2048, 4096) |  | step 1 | **Shadow resolution.** Larger light shadow maps are lowered to it (absent: each light's own). |
| `qualityLevels[].ambientOcclusion` | enum: `off`, `ssao`, `gtao` |  |  | **Ambient occlusion.** Where a look has AO (absent: ambient_occlusion). |
| `qualityLevels[].lodBias` | number |  | 0.25 – 4, step 0.05 | **Model detail.** Above 1 keeps finer LODs further (absent: lod_bias). |
| `qualityLevels[].dynamicResolution` | bool |  |  | **Dynamic resolution.** Lower the scale while the GPU is over budget (absent: dynamic_resolution). |
| `qualityLevels[].occlusionCulling` | enum: `off`, `auto`, `on` |  |  | **Occlusion culling.** Leave out what solid objects hide: On culls, Auto none yet (absent: occlusion_culling). |
| `qualityLevels[].lighting` | enum: `low`, `medium`, `high` |  |  | **Lighting tier.** How much light runs live: low the saved light only, medium live within a GPU budget, high more rays, reach and memory; sets the five settings below where the level leaves them out (absent: medium). A device starts at the highest level whose tier it fits. |
| `qualityLevels[].surfaceCacheMiB` | number |  | 16 – 2048, step 16 | **Surface cache (MiB).** Memory the static surfaces' light may hold around the view (absent: the tier's, low 32, medium 64, high 128). |
| `qualityLevels[].surfaceLightMs` | number |  | 0 – 8, step 0.25 | **Live light (ms).** GPU time a frame may spend lighting what changed, nearest first; 0 draws saved light only (absent: the tier's, low 0, medium 1.5, high 3). |
| `qualityLevels[].contactShadows` | bool |  |  | **Contact shadows.** Screen-space contact shadows on the sun's light, with the look's post effects (absent: the tier's, low off, medium on, high on). |
| `qualityLevels[].reflections` | enum: `off`, `medium`, `high` |  |  | **Reflections.** Glossy surfaces reflect what the screen shows, and where it misses the static world traced and lit from the surface cache; WebGPU, with the look's post effects (absent: the tier's, low off, medium medium, high high). |
| `qualityLevels[].shadowAtlas` | int (one of 512, 1024, 2048, 4096, 8192) |  | step 1 | **Lamp shadows.** Side in texels of the depth texture every shadowed point and spot light shares: lights largest on screen get the larger tiles, a light without room draws unshadowed (absent: the tier's, low 2048, medium 4096, high 8192). |
| `qualityLevels[].voxelRings` | number |  | 0.25 – 4, step 0.05, × | **Detail distance.** Scales every voxel world's distances at this level: where chunks load, where they collide and where each detail level is drawn (a scene may set its own per level). The stream memory budget is the tier's (absent: the tier's scale, low 0.71, medium 1.00, high 1.41, the area loaded halving or doubling from medium's; the tier's stream budget 768 MiB / 768 MiB / 1024 MiB; a tier never scales the load ring and level 1 under 1). |
| `qualityLevels[].voxelTexelDensity` | int (one of 64, 128, 256, 512, 1024, 2048, 4096) |  | step 1 | **Surface textures.** The most texels a metre the voxel surfaces' texture sets keep resident (authored at 1024; the texture budget may keep fewer; absent: the tier's, low 512, medium 512, high 1024). |
| `qualityLevels[].voxelRelief` | int (one of 0, 2, 4, 8) |  | step 1 | **Surface relief.** How finely each voxel world's walls, floors and ceilings near the camera (within its `levels.relief`) are carved to their materials' heights: points along 16 pixels of the picture (2: one every 8 pixels). The graphics card carves them as it draws (WebGPU); what characters stand on stays flat. 0 draws them flat, their normal maps still shade the heights (absent: the tier's, low 0, medium 0, high 0). |
| `qualityLevels[].voxelLight` | enum: `volume`, `off` |  |  | **Voxel light.** What lights voxel worlds beside the sun, lamps and their shadows (WebGPU): Light volume keeps sky occlusion, bounce and glow round the camera, settling over seconds after a start or a change; Direct only draws no volume, the sky's flat light taken at a share under a roof, so rooms are evenly dim (absent: the tier's, low off, medium volume, high volume). (choices: `volume` = Light volume, `off` = Direct only) |
| `qualityLevels[].voxelBakedLight` | enum: `near`, `far`, `off` |  |  | **Voxel baked light.** How much of a bake (Lighting window, Bake far light) is drawn: near, the light volume then traces only what changed since; or past the near field only (absent: Near and far). (choices: `near` = Near and far, `far` = Far only, `off` = Off) |
| `qualityLevels[].voxelFarField` | enum: `off`, `mesh`, `bricks` |  |  | **Voxel far field.** How each voxel world is drawn past its near rings, as far as the world reaches: bricks ray-marches the far tree's nodes as distance bricks built from their children's cells (the far field); mesh draws them meshed from their voxel mips (the fallback); off draws nothing past the load ring (absent: the tier's, low bricks, medium bricks, high bricks). (choices: `off` = Off, `mesh` = Meshes, `bricks` = Bricks) |
| `qualityLevels[].voxelFarError` | number |  | 0.5 – 16, step 0.5, px | **Distant detail.** How large a far node's cell may look on screen before finer nodes are drawn; smaller is sharper and costs more nodes (absent: the tier's, low 8, medium 4, high 3). |
| `qualityLevels[].water` | enum: `low`, `medium`, `high` |  |  | **Water quality.** Which tier's water and other liquids are drawn: refraction and light shafts from medium up, waves (low 4, medium 8, high 8) and how far ripples spread (absent: the lighting tier's). |
| `qualityLevels[].fog` | enum: `low`, `medium`, `high` |  |  | **Fog quality.** Which tier's drifting fog is drawn: the steps through it (low 32, medium 48, high 64), light shafts and what moves stirring it from medium up (absent: the lighting tier's). |
| `qualityLevels[].groundCover` | number |  | 0 – 1, step 0.05 | **Grass and ground cover.** The share of the grass, flowers and small stones a scene grows that is drawn; 0 draws none (absent: 1). |
| `qualityLevels[].frameRateCap` | int (one of 30, 60, 120) |  | step 1 | **Frame rate limit.** The most frames a second drawn at this level; under a game's own cap the lower one holds (absent: none). |
| `presets` | list of objects |  |  | **Presets.** Named looks scripts switch or blend to at run time (ctx.environment), laid over the active scene's look. |
| `presets[]` | object |  |  | **Preset.** A named look: sky, fog, post-processing, light values, a lightmap multiplier and the wetness. (rules: Preset ids are unique.) |
| `presets[].presetId` | string, identifier, 1–64 chars |  |  | **Id.** A stable id scripts use: a-z, 0-9, _ or -. (required; format identifier) |
| `presets[].name` | string, 1–128 chars |  |  | **Name.** Shown in the editor. (required) |
| `presets[].sky` | object |  |  | **Sky.** The background and the light it gives (image-based lighting). (rules: A texture sky needs an image or six cube faces.) |
| `presets[].sky.mode` | enum: `procedural`, `gradient`, `texture`, `color` | `"procedural"` |  | **Sky.** Physically based, a three-colour gradient, an image, or one colour. (required) |
| `presets[].sky.turbidity` | number | `6` | 1 – 20, step 0.1 | **Haze.** Atmospheric haze. (applies when `mode` is `procedural`) |
| `presets[].sky.rayleigh` | number | `1.5` | 0 – 4, step 0.05 | **Rayleigh.** Blue-sky scattering. (applies when `mode` is `procedural`) |
| `presets[].sky.mieCoefficient` | number | `0.005` | 0 – 0.1, step 0.001 | **Mie.** Haze around the sun. (applies when `mode` is `procedural`) |
| `presets[].sky.mieDirectionalG` | number | `0.8` | 0 – 1, step 0.01 | **Mie direction.** How tight the sun glow is. (applies when `mode` is `procedural`) |
| `presets[].sky.sunFromLight` | bool | `true` |  | **Sun from light.** Place the sun opposite the scene's directional light. (applies when `mode` is `procedural`) |
| `presets[].sky.sunElevation` | number | `35` | -10 – 90, step 1, deg | **Sun elevation.** Sun height above the horizon. (applies when `mode` is `procedural` and `sunFromLight` is `false`) |
| `presets[].sky.sunAzimuth` | number | `160` | -180 – 180, step 1, deg | **Sun azimuth.** Sun direction around the horizon. (applies when `mode` is `procedural` and `sunFromLight` is `false`) |
| `presets[].sky.cloudCoverage` | number | `0.4` | 0 – 1, step 0.01 | **Cloud cover.** How much of the sky the clouds cover (0: clear). They drift along the scene's global wind (wind zones do not move them). (applies when `mode` is `procedural`) |
| `presets[].sky.cloudDensity` | number | `0.4` | 0 – 1, step 0.01 | **Cloud density.** How solid the clouds are (0: none drawn). (applies when `mode` is `procedural`) |
| `presets[].sky.cloudTime` | number | `0` | 0 – 86400, step 1, s | **Cloud start.** Seconds of drift behind the clouds when the clock starts: every run and replay starts on the same sky. (applies when `mode` is `procedural`) |
| `presets[].sky.topColor` | color | `"#3d7cd6"` |  | **Top colour.** The sky overhead. (applies when `mode` is `gradient`) |
| `presets[].sky.horizonColor` | color | `"#bfe3ff"` |  | **Horizon colour.** The sky at the horizon. (applies when `mode` is `gradient`) |
| `presets[].sky.bottomColor` | color | `"#757575"` |  | **Bottom colour.** Below the horizon. (applies when `mode` is `gradient`) |
| `presets[].sky.color` | color | `"#7ec8ff"` |  | **Colour.** The one sky colour. (applies when `mode` is `color`) |
| `presets[].sky.texture` | asset id (texture) |  |  | **Image.** An equirectangular sky image. (applies when `mode` is `texture`) |
| `presets[].sky.cube` | list of asset id (texture), 6 items |  |  | **Cube faces.** Six images +x, −x, +y, −y, +z, −z (instead of one image). (applies when `mode` is `texture`) |
| `presets[].sky.rotation` | number | `0` | -360 – 360, step 1, deg | **Rotation.** Turns the sky image about the vertical axis (background and sky lighting alike). (applies when `mode` is `texture`) |
| `presets[].sky.intensity` | number | `1` | 0 – 8, step 0.05 | **Brightness.** Background brightness. |
| `presets[].sky.environmentIntensity` | number | `1` | 0 – 8, step 0.05 | **Sky lighting.** How much the sky lights the scene (0: none). |
| `presets[].fog` | object |  |  | **Fog.** Distance fog. |
| `presets[].fog.mode` | enum: `none`, `linear`, `exp2` | `"none"` |  | **Fog.** None, linear (near to far) or exponential (density). (required; choices: `none` = None, `linear` = Linear, `exp2` = Exponential) |
| `presets[].fog.color` | color | `"#c8d2dc"` |  | **Colour.** The fog colour. (required) |
| `presets[].fog.near` | number | `10` | 0 – 10000, step 1, m | **Start.** Fog starts here. (applies when `mode` is `linear`) |
| `presets[].fog.far` | number | `120` | 0 – 10000, step 1, m | **Full.** Fog is full here. (applies when `mode` is `linear`) |
| `presets[].fog.density` | number | `0.01` | 0 – 1, step 0.001 | **Density.** Exponential fog density. (applies when `mode` is `exp2`) |
| `presets[].heightFog` | object |  |  | **Height fog.** Exponential height fog: thickens with distance and lies low, thinning with height; it fogs the sky towards the horizon too, so the far edge of a level fades into it. Presets blend it. |
| `presets[].heightFog.density` | number | `0.02` | 0 – 1, step 0.0005 | **Density.** Fog per metre at the base height. (required) |
| `presets[].heightFog.color` | color | `"#c8d2dc"` |  | **Colour.** The fog colour. (required) |
| `presets[].heightFog.height` | number | `0` | -10000 – 10000, step 1, m | **Base height.** World height where the fog has its density. |
| `presets[].heightFog.falloff` | number | `0.05` | 0 – 10, step 0.005 | **Falloff.** How fast it thins with height (per metre: halves every 0.69 / falloff m). |
| `presets[].heightFog.start` | number | `0` | 0 – 10000, step 1, m | **Start distance.** No fog nearer than this to the camera. |
| `presets[].heightFog.inscatterColor` | color |  |  | **Sun glow.** Added towards the sun (absent: no glow). |
| `presets[].heightFog.inscatterExponent` | number | `8` | 1 – 64, step 1 | **Sun glow size.** Higher: a tighter glow round the sun. |
| `presets[].post` | object |  |  | **Post-processing.** Tone mapping, exposure and screen effects. |
| `presets[].post.toneMapping` | enum: `none`, `aces`, `agx`, `neutral` | `"agx"` |  | **Tone mapping.** How bright colours are mapped to the screen. |
| `presets[].post.exposure` | number | `1` | 0 – 8, step 0.05 | **Exposure.** Overall brightness. |
| `presets[].post.antialias` | enum: `none`, `fxaa`, `smaa`, `taau` | `"none"` |  | **Anti-aliasing.** Smooths jagged edges. Temporal upscaling also draws a render scale below 1 at the full resolution. (choices: `none` = None, `fxaa` = FXAA, `smaa` = SMAA, `taau` = Temporal upscaling (TAAU)) |
| `presets[].post.bloom` | object |  |  | **Bloom.** Bright parts glow. |
| `presets[].post.bloom.enabled` | bool | `true` |  | **On.** Turns bloom on. (required) |
| `presets[].post.bloom.strength` | number | `0.2` | 0 – 3, step 0.05 | **Strength.** Glow strength. |
| `presets[].post.bloom.radius` | number | `0.4` | 0 – 1, step 0.05 | **Radius.** Glow spread. |
| `presets[].post.bloom.threshold` | number | `0.85` | 0 – 8, step 0.05 | **Threshold.** The brightness after exposure where glow starts (fading in just below it); only the part above it glows. |
| `presets[].post.grading` | object |  |  | **Colour grading.** Contrast, saturation, tint, lift/gamma/gain and a LUT. |
| `presets[].post.grading.contrast` | number | `0` | -1 – 1, step 0.05 | **Contrast.** −1 to 1 (0: unchanged). |
| `presets[].post.grading.saturation` | number | `0` | -1 – 1, step 0.05 | **Saturation.** −1 to 1 (0: unchanged). |
| `presets[].post.grading.brightness` | number | `0` | -1 – 1, step 0.05 | **Brightness.** −1 to 1 (0: unchanged). |
| `presets[].post.grading.tint` | color | `"#ffffff"` |  | **Tint.** Multiplied over the image (white: none). |
| `presets[].post.grading.lut` | asset id (texture) |  |  | **LUT.** A colour lookup texture. |
| `presets[].post.grading.lift` | number | `0` | -0.5 – 0.5, step 0.01 | **Lift.** Raises the blacks (0: unchanged). |
| `presets[].post.grading.gamma` | number | `1` | 0.2 – 5, step 0.05 | **Gamma.** Mid-tones (above 1 brightens; 1: unchanged). |
| `presets[].post.grading.gain` | number | `1` | 0 – 4, step 0.05 | **Gain.** Scales the whites (1: unchanged). |
| `presets[].post.vignette` | object |  |  | **Vignette.** Darkened corners. |
| `presets[].post.vignette.enabled` | bool | `true` |  | **On.** Turns vignette on. (required) |
| `presets[].post.vignette.darkness` | number | `0.5` | 0 – 1, step 0.05 | **Darkness.** How dark the corners get. |
| `presets[].post.vignette.offset` | number | `1` | 0 – 2, step 0.05 | **Size.** How far in it reaches. |
| `presets[].post.ssao` | object |  |  | **Ambient occlusion.** Contact shadows in creases. |
| `presets[].post.ssao.enabled` | bool | `true` |  | **On.** Turns ambient occlusion on. (required) |
| `presets[].post.ssao.radius` | number | `0.5` | 0.01 – 4, step 0.01, m | **Radius.** How far it looks. |
| `presets[].post.ssao.intensity` | number | `1` | 0 – 4, step 0.05 | **Intensity.** How dark. |
| `presets[].post.dof` | object |  |  | **Depth of field.** Blur away from the focus distance. |
| `presets[].post.dof.enabled` | bool | `true` |  | **On.** Turns depth of field on. (required) |
| `presets[].post.dof.focus` | number | `10` | 0.1 – 1000, step 0.1, m | **Focus.** Sharp at this distance. |
| `presets[].post.dof.followTarget` | bool | `false` |  | **Focus on the camera's target.** Sharp at what the live camera follows or looks at, wherever that goes; at the focus distance where it has no target. |
| `presets[].post.dof.aperture` | number | `0.002` | 0 – 0.1, step 0.0005 | **Aperture.** Blur amount. |
| `presets[].post.dof.maxBlur` | number | `0.01` | 0 – 0.05, step 0.001 | **Max blur.** Blur limit. |
| `presets[].lights` | list of objects, ≤ 32 items |  |  | **Lights.** Light values (later entries win per field). |
| `presets[].lights[]` | object |  |  | **Light.** The values this preset gives the lights it names (one of entity, tag or type; none: every light). (rules: A light entry names at most one of entity, tag or type (none: every light).) |
| `presets[].lights[].entity` | object id (with `light`) |  |  | **Entity.** One light by its entity. |
| `presets[].lights[].tag` | string, identifier, 1–32 chars |  |  | **Tag.** Every light with this tag. (format identifier) |
| `presets[].lights[].type` | enum: `directional`, `ambient`, `point`, `spot`, `hemisphere`, `area` |  |  | **Type.** Every light of this type. |
| `presets[].lights[].color` | color |  |  | **Colour.** The light colour. |
| `presets[].lights[].intensity` | number |  | 0 – 1000, step 0.05 | **Intensity.** The light intensity (candela for point, spot and area lights). |
| `presets[].lights[].direction` | vec3 [x, y, z] |  | -1 – 1, step 0.05, not 0 | **Direction.** Where a directional or spot light shines (not all 0). |
| `presets[].lights[].groundColor` | color |  |  | **Ground colour.** A hemisphere light's ground colour. |
| `presets[].lightmap` | object |  |  | **Lightmap.** Multiplies baked lighting (a bake keeps the light of the moment it was baked). |
| `presets[].lightmap.intensity` | number | `1` | 0 – 8, step 0.05 | **Intensity.** Multiplies the baked light (1: as baked). |
| `presets[].lightmap.tint` | color | `"#ffffff"` |  | **Tint.** Tints the baked light (white: as baked). |
| `presets[].wetness` | number | `0` | 0 – 1, step 0.05 | **Wetness.** How wet the scene is (rain): materials with a Scene wetness node (the height-blended layers template) darken and shine as if wet, water pooling in low parts first. Presets blend it. |
| `graphicsMenu` | object |  |  | **Graphics menu.** The engine's in-game graphics menu: the quality levels as presets, and each setting by itself (absent: in the pause menu, with every setting the game has a use for). A button with the graphics action opens it whatever is set here. |
| `graphicsMenu.inPauseMenu` | bool | `true` |  | **In the pause menu.** The engine's pause panel has a Graphics button, and a game with no pause menu of its own has that panel (Escape or Start). |
| `graphicsMenu.hidden` | list of enum: `fullscreen`, `brightness`, `renderScale`, `dynamicResolution`, `frameRateCap`, `pixelRatio`, `antialias`, `sharpPixels`, `textureMemory`, `shadows`, `lampShadows`, `contactShadows`, `ambientOcclusion`, `indirectLight`, `reflections`, `bloom`, `depthOfField`, `vignette`, `fog`, `water`, `drawDistance`, `distantDetail`, `surfaceTextures`, `surfaceRelief`, `modelDetail`, `groundCover` |  |  | **Not offered.** Settings players do not find in the menu. |

<a id="content-input"></a>
## input — Input

Actions and their bindings.

- In every project: no
- Written by: [`setInput`](ops-detail-p-w.md#op-setInput)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `actions` | list of objects |  |  | **Actions.** The named actions (as many as the game needs). (required) |
| `actions[].name` | string, identifier, 1–32 chars |  |  | **Name.** The action name scripts and blocks read (a letter or _, then letters, digits or _). (required; format identifier) |
| `actions[].type` | enum: `button`, `axis1d`, `axis2d` | `"button"` |  | **Type.** A button, a 1D axis (left/right) or a 2D axis. (required; choices: `button` = Button, `axis1d` = Axis (1D), `axis2d` = Axis (2D)) |
| `actions[].map` | inputMap id | `"gameplay"` |  | **Map.** Read by the game (gameplay), the menus (ui) or one of the project's maps. (required) |
| `actions[].bindings` | list of objects, ≤ 8 items |  |  | **Bindings.** Up to 8 keys, buttons, axes or composites. (required) |
| `actions[].bindings[]` | object |  |  | **Binding.** One binding (it must fit the action type). (rules: A button takes keys, buttons, touchpad swipes and pointer buttons; a 1D axis keys, buttons (a gamepad's trigger gives how far it is pulled), pointer buttons, and two-key, two-button, axis and pointer-axis bindings; a 2D axis four keys, a stick, the movement on a touchpad, the pointer position or the pointer movement.) |
| `actions[].bindings[].kind` | enum: `key`, `gamepadButton`, `gamepadAxis`, `keys1d`, `keys2d`, `gamepadButtons1d`, `gamepadStick`, `gamepadSwipe`, `gamepadTouchMove`, `pointerButton`, `pointerPosition`, `pointerDelta`, `pointerAxis` | `"key"` |  | **Kind.** What is bound. (required; choices: `key` = Key, `gamepadButton` = Gamepad button, `gamepadAxis` = Gamepad axis, `keys1d` = Two keys (1D), `keys2d` = Four keys (2D), `gamepadButtons1d` = Two gamepad buttons (1D), `gamepadStick` = Gamepad stick, `gamepadSwipe` = Touchpad swipe, `gamepadTouchMove` = Touchpad movement (2D), `pointerButton` = Pointer button, `pointerPosition` = Pointer position (2D), `pointerDelta` = Pointer movement (2D), `pointerAxis` = Pointer axis (1D)) |
| `actions[].bindings[].code` | string, keyCode, 1–32 chars |  |  | **Key.** A keyboard key (KeyboardEvent.code). (required; applies when `kind` is `key`; format keyCode) |
| `actions[].bindings[].button` | int |  | 0 – 31, step 1 | **Button.** A gamepad button by its index in the standard layout: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 Back, 9 Start, 10 left stick press, 11 right stick press, 12 D-pad up, 13 D-pad down, 14 D-pad left, 15 D-pad right, 16 Home, 17 touchpad press. (required; applies when `kind` is `gamepadButton`) |
| `actions[].bindings[].axis` | int |  | 0 – 7, step 1 | **Axis.** A standard gamepad axis index. (required; applies when `kind` is `gamepadAxis`) |
| `actions[].bindings[].negative` | string, keyCode, 1–32 chars |  |  | **Negative key.** The key for −1. (required; applies when `kind` is `keys1d`; format keyCode) |
| `actions[].bindings[].positive` | string, keyCode, 1–32 chars |  |  | **Positive key.** The key for +1. (required; applies when `kind` is `keys1d`; format keyCode) |
| `actions[].bindings[].negative` | int |  | 0 – 31, step 1 | **Negative button.** The gamepad button for −1. (required; applies when `kind` is `gamepadButtons1d`) |
| `actions[].bindings[].positive` | int |  | 0 – 31, step 1 | **Positive button.** The gamepad button for +1. (required; applies when `kind` is `gamepadButtons1d`) |
| `actions[].bindings[].up` | string, keyCode, 1–32 chars |  |  | **Up.** The key for up. (required; applies when `kind` is `keys2d`; format keyCode) |
| `actions[].bindings[].down` | string, keyCode, 1–32 chars |  |  | **Down.** The key for down. (required; applies when `kind` is `keys2d`; format keyCode) |
| `actions[].bindings[].left` | string, keyCode, 1–32 chars |  |  | **Left.** The key for left. (required; applies when `kind` is `keys2d`; format keyCode) |
| `actions[].bindings[].right` | string, keyCode, 1–32 chars |  |  | **Right.** The key for right. (required; applies when `kind` is `keys2d`; format keyCode) |
| `actions[].bindings[].x` | int |  | 0 – 7, step 1 | **X axis.** The stick's horizontal axis index. (required; applies when `kind` is `gamepadStick`) |
| `actions[].bindings[].y` | int |  | 0 – 7, step 1 | **Y axis.** The stick's vertical axis index. (required; applies when `kind` is `gamepadStick`) |
| `actions[].bindings[].direction` | enum: `up`, `down`, `left`, `right` | `"up"` |  | **Swipe.** The way a finger swipes over the gamepad's touchpad (up: away from the player); the action is pressed for one step. Only a gamepad with a touchpad that the game uses directly tells of it. (required; applies when `kind` is `gamepadSwipe`) |
| `actions[].bindings[].button` | enum: `left`, `right`, `middle` | `"left"` |  | **Pointer button.** The mouse (or pen/touch) button. (required; applies when `kind` is `pointerButton`) |
| `actions[].bindings[].axis` | enum: `x`, `y`, `wheel` | `"x"` |  | **Pointer axis.** The pointer's movement along x or y (up positive; percent of the view per step), or the wheel (notches, positive towards the user). (required; applies when `kind` is `pointerAxis`) |
| `actions[].bindings[].unit` | enum: `view`, `pixels` | `"view"` |  | **Counts in.** What a movement counts in: percent of the view (dragging, pointing), or hundreds of pixels (looking around: the same movement of the hand turns as far in a window of any size; a locked cursor then reads the mouse without pointer acceleration). (applies when `kind` is `pointerDelta` or `pointerAxis`; choices: `view` = Percent of the view, `pixels` = Pixels) |
| `actions[].bindings[].hold` | number | `0.5` | 0.05 – 10, step 0.05, s | **Hold.** Hold instead of tap: the binding counts only after it has been held this long. (applies when `kind` is `key` or `gamepadButton` or `pointerButton`) |
| `actions[].bindings[].pad` | int |  | 0 – 3, step 1 | **Pad.** Only this gamepad (its slot, 0 for the first connected): each player of a local co-op game on a pad of their own. Absent: the pad used last. (applies when `kind` is `gamepadButton` or `gamepadAxis` or `gamepadButtons1d` or `gamepadStick` or `gamepadSwipe` or `gamepadTouchMove`) |
| `actions[].deadZone` | number | `0.2` | ≥ 0, < 1, step 0.05 | **Dead zone.** Axis values within this count as 0 (then rescaled). |
| `actions[].invert` | bool | `false` |  | **Invert.** Flip the axis. |
| `actions[].scale` | number | `1` | > 0, ≤ 10, step 0.1, × | **Scale.** Multiply the value. |
| `maps` | list of string, identifier, 1–32 chars, distinct |  |  | **Project maps.** Input maps besides gameplay and ui (game modes activate maps). |
| `cursor` | map inputMap id → enum: `free`, `locked` |  |  | **Cursor.** The cursor while each map is active (absent: free): free, or locked (hidden and held in the view; its movement still counts, its position is the view's centre). The ui map's applies while a menu is open; during play the first of the active maps that sets one (a game mode's maps in their order). It is hidden while a gamepad drives the game. |
| `glyphs` | map key → asset id (texture) |  |  | **Glyphs.** Glyph key → an image shown instead of the engine's generic icon. A key is an icon id (pad-south, pad-shoulder-left, mouse-left, key, …), optionally for one gamepad family (xbox:pad-south) or one key (key:Space). |
