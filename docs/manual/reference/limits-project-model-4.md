# Limits and defaults: project-model (part 4, from `voxel-pool-size.ts`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The limits and defaults `@thirdlight/project-model` defines, by source file. Values are the running build's.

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
