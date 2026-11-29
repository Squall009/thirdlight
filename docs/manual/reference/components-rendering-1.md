# Components: Rendering (part 1)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Rendering components. Fields list the stored keys; paths with `[]` are list items and `{}` map values.

<a id="component-model"></a>
## model — Model

Shows an imported 3D model (a whole file or one named piece of it).

- Category: Rendering
- Added: from "+ Add component" after picking `asset/assetId` (the rest starts as `{"asset":{}}`)
- On prefab objects: yes
- Cannot share an object with [`terrain`](#component-terrain): a terrain is its own level geometry
- Cannot share an object with [`blockLayer`](#component-blockLayer): a block layer is its own level geometry
- Cannot share an object with [`box`](#component-box): an object shows one model or box
- Cannot share an object with [`instances`](#component-instances): an instance set places its own model many times
- Icon: model

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `asset` | object |  |  | **Asset.** The model asset. (required; scripts read) |
| `asset.assetId` | asset id (model) |  |  | **Model.** The imported model file. (required) |
| `piece` | string, name, 1–128 chars |  |  | **Piece.** One named piece of a multi-piece file (absent: the whole file). (scripts read; format name) |
| `castShadow` | bool | `true` |  | **Casts shadows.** Blocks the directional light: casts a realtime shadow (off for decals, glows, backdrops). (stored only when not the default; scripts read) |
| `receiveShadow` | bool | `true` |  | **Receives shadows.** Shows the realtime shadows falling on it. (stored only when not the default; scripts read) |
| `lightLayers` | int (light layer mask) | `255` | 1 – 255, step 1 | **Light layers.** The light layers it is in: only lights whose light mask shares one of them light it, and it casts shadows only for lights whose shadow caster mask shares one. (stored only when not the default; scripts read) |
| `localLights` | enum: `pixel`, `none` |  |  | **Local lights.** Point, spot and effect lights per pixel or none (—: as its material says, else per pixel). (scripts read; choices: `pixel` = Per pixel, `none` = None) |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer, none for a skinned model: a projector fixed in the world slides over a moving skin. (scripts read) |
| `occluder` | bool | `true` |  | **Occluder.** Hides what is behind it from the view for occlusion culling. Off for what should never hide anything (it is drawn after the occluders are tested). (stored only when not the default; scripts read) |
| `seeThrough` | bool | `true` |  | **See-through.** Thins to a dither between the camera and a subject (Rendering → See-through). Off: always solid. (stored only when not the default; scripts read) |
| `scatter` | JSON: `ScatterRule[]` ([ScatterRule](types-l-s.md#type-scatter-rule)) |  |  | **Ground cover.** Cover rules ({cover: true, …}, the scatter rule format) on its faces that look up, made near the camera (the Ground cover panel). (written by a tool; scripts read) |
| `affectsLighting` | bool | `false` |  | **Affects lighting.** Blocks light in a voxel world: its shape is stamped into the world's lighting occupancy (never its voxels). On for large static props (boulders, trees); off for small ones, which only receive light. (stored only when not the default; scripts read) |
| `stamp` | bool | `true` |  | **Stamped.** Off: a Static object never stamps its model's cells into a voxel world's prop overlay (on, the default: a Static object whose model has a stamp does). (stored only when not the default; scripts read) |

<a id="component-box"></a>
## box — Box

A simple coloured box (blocking out a level, placeholders).

- Category: Rendering
- Added: from "+ Add component", starting as `{"size":[1,1,1],"material":{"color":"#b0b0b0"}}`
- On prefab objects: yes
- Cannot share an object with [`terrain`](#component-terrain): a terrain is its own level geometry
- Cannot share an object with [`blockLayer`](#component-blockLayer): a block layer is its own level geometry
- Cannot share an object with [`model`](#component-model): an object shows one model or box
- Cannot share an object with [`instances`](#component-instances): an instance set places its own model many times
- Icon: box

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `size` | vec3 [w, h, d] | `[1,1,1]` | > 0, ≤ 1000000, step 0.1, m | **Size.** Width, height and depth in metres. (Scene handle: box3; scripts read) |
| `material` | object | `{"color":"#b0b0b0"}` |  | **Material.** The box colour (a project material overrides it). (scripts read) |
| `material.color` | color | `"#b0b0b0"` |  | **Colour.** The box colour. |
| `castShadow` | bool | `true` |  | **Casts shadows.** Blocks the directional light: casts a realtime shadow (off for decals, glows, backdrops). (stored only when not the default; scripts read) |
| `receiveShadow` | bool | `true` |  | **Receives shadows.** Shows the realtime shadows falling on it. (stored only when not the default; scripts read) |
| `lightLayers` | int (light layer mask) | `255` | 1 – 255, step 1 | **Light layers.** The light layers it is in: only lights whose light mask shares one of them light it, and it casts shadows only for lights whose shadow caster mask shares one. (stored only when not the default; scripts read) |
| `localLights` | enum: `pixel`, `none` |  |  | **Local lights.** Point, spot and effect lights per pixel or none (—: as its material says, else per pixel). (scripts read; choices: `pixel` = Per pixel, `none` = None) |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer. (stored only when not the default; scripts read) |
| `occluder` | bool | `true` |  | **Occluder.** Hides what is behind it from the view for occlusion culling. Off for what should never hide anything (it is drawn after the occluders are tested). (stored only when not the default; scripts read) |
| `seeThrough` | bool | `true` |  | **See-through.** Thins to a dither between the camera and a subject (Rendering → See-through). Off: always solid. (stored only when not the default; scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Size | box3 | size → `size` | local (follows transform) |  |

<a id="component-materials"></a>
## materials — Materials

Which project material each of the object's materials uses ("*": all of them).

- Category: Rendering
- Added: from "+ Add component" after picking `*` (the rest starts as `{}`)
- On prefab objects: yes
- Needs one of [`model`](#component-model), [`box`](#component-box), [`instances`](#component-instances), [`terrain`](#component-terrain), [`spline`](components-rendering-2.md#component-spline), [`architecture`](components-rendering-2.md#component-architecture) on the same object: materials dress a model, a box, an instance set, a terrain (its layered material: "*"), a spline's mesh ("spline") or generated architecture (its trim material: "architecture")

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `materials` | map materialSlot → material id, 1–32 entries |  |  | **Materials.** Material slot → project material. (scripts read and write) |

<a id="component-materialParams"></a>
## materialParams — Material parameters

This object's values for the public parameters of its graph materials (the materials keep their own values elsewhere).

- Category: Rendering
- Added: by a tool: Materials section of the Inspector (override a public parameter)
- On prefab objects: yes
- Needs one of [`model`](#component-model), [`box`](#component-box), [`instances`](#component-instances), [`terrain`](#component-terrain), [`spline`](components-rendering-2.md#component-spline), [`architecture`](components-rendering-2.md#component-architecture) on the same object: material parameters belong to the materials of a model, a box, an instance set, a terrain, a spline or generated architecture

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `materialParams` | map material id → map identifier → JSON (typed by materialParameter), 1–64 entries, 1–32 entries |  |  | **Material parameters.** Graph material → its overridden parameters. (scripts read and write) |
| `materialParams{}` | map identifier → JSON (typed by materialParameter), 1–64 entries |  |  | **Parameters.** Parameter → value (only public parameters). |

<a id="component-effect"></a>
## effect — Effect

Plays a visual effect (particles) from this object. Visual only: it never changes the game simulation.

- Category: Rendering
- Added: from "+ Add component" after picking `effectId` (the rest starts as `{}`)
- On prefab objects: yes
- Icon: effect

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `effectId` | effect id |  |  | **Effect.** The project effect. (required; scripts read) |
| `playOnStart` | bool | `true` |  | **Play on start.** Starts when the scene starts (off: a trigger or script plays it). (stored only when not the default; scripts read) |
| `params` | map identifier → JSON (typed by effectParameter), ≤ 32 entries |  |  | **Parameters.** Values for the effect's public parameters (absent: the effect's defaults). (scripts read) |
| `signal` | signal name |  |  | **Play on signal.** Starts (or restarts) the effect when this signal is sent (a switch, trigger or script). (scripts read) |
| `stopSignal` | signal name |  |  | **Stop on signal.** Stops spawning when this signal is sent; living particles finish. (scripts read) |

<a id="component-surface"></a>
## surface — Surface

Simple look overrides for a box or model: colour, roughness, metalness and glow.

- Category: Rendering
- Added: from "+ Add component", starting as `{"color":"#b0b0b0","roughness":0.9,"metalness":0,"emissive":"#000000","emissiveIntensity":0}`
- On prefab objects: yes
- Needs one of [`box`](#component-box), [`model`](#component-model) on the same object: a surface colours a box or a model

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `color` | color | `"#b0b0b0"` |  | **Colour.** Base colour. (scripts read) |
| `roughness` | number | `0.9` | 0 – 1, step 0.05 | **Roughness.** 0: mirror-like, 1: matte. (scripts read) |
| `metalness` | number | `0` | 0 – 1, step 0.05 | **Metalness.** 0: plastic/wood/stone, 1: metal. (scripts read) |
| `emissive` | color | `"#000000"` |  | **Glow colour.** Light it gives off. (scripts read) |
| `emissiveIntensity` | number | `0` | 0 – 4, step 0.1 | **Glow strength.** How strongly it glows. (scripts read) |
| `emissiveMode` | enum: `realtime`, `baked`, `mixed` | `"baked"` |  | **Glow mode.** A static glowing box lights its surroundings as a light of this mode: baked (saved by the lighting bake, drawn on WebGL 2 and the low tier), mixed (its bounce saved, its direct light live only) or realtime (live only). (stored only when not the default; scripts read) |

<a id="component-instances"></a>
## instances — Instance set

One model placed many times (grass, rocks, trees), stored as a binary transform buffer.

- Category: Rendering
- Added: by a tool: instance brush or instance import
- On prefab objects: no
- Cannot share an object with [`terrain`](#component-terrain): a terrain is its own level geometry
- Cannot share an object with [`box`](#component-box): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`model`](#component-model): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`collider`](components-physics.md#component-collider): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`controller`](components-physics.md#component-controller): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`modelAnimation`](components-animation.md#component-modelAnimation): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`playerSpawn`](components-gameplay.md#component-playerSpawn): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`light`](components-lighting.md#component-light): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`blockLayer`](#component-blockLayer): a block layer is its own level geometry
- Icon: instances (its tooltip counts copies)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `asset` | object |  |  | **Asset.** The model placed. (required) |
| `asset.assetId` | asset id (model) |  |  | **Model.** The model file. (required) |
| `asset.piece` | string, name, 1–128 chars |  |  | **Piece.** One named piece of a multi-piece file (absent: the whole file). (format name) |
| `buffer` | string, sha256, 64 chars |  |  | **Buffer.** The SHA-256 of the copies' transforms (written by the brush and import tools). (required; written by a tool; format sha256) |
| `count` | int |  | 1 – 65536, step 1 | **Copies.** How many copies the buffer holds. (required; written by a tool) |
| `castShadow` | bool | `false` |  | **Casts shadows.** Blocks the directional light: casts a realtime shadow (off unless set: foliage and scatter rarely need one). (stored only when not the default) |
| `receiveShadow` | bool | `true` |  | **Receives shadows.** Shows the realtime shadows falling on it. (stored only when not the default) |
| `lightLayers` | int (light layer mask) | `255` | 1 – 255, step 1 | **Light layers.** The light layers it is in: only lights whose light mask shares one of them light it, and it casts shadows only for lights whose shadow caster mask shares one. (stored only when not the default) |
| `localLights` | enum: `pixel`, `none` |  |  | **Local lights.** Point, spot and effect lights per pixel or none (—: as the material says, else per pixel). (choices: `pixel` = Per pixel, `none` = None) |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer. (stored only when not the default) |
| `seeThrough` | bool | `true` |  | **See-through.** Thins to a dither between the camera and a subject (Rendering → See-through). Off: always solid. (stored only when not the default) |
| `chunkSize` | number |  | 1 – 4096, step 1, m | **Chunk size.** The copies are culled in chunks about this wide, each hidden when out of view (absent: the project's Instance chunk size). The draws stay one per mesh and level of the model. |
| `lodPerCopy` | bool | `false` |  | **Level per copy.** Each copy picks its own level of detail by its own distance and size, instead of the level its block of copies picks at its centre: truer where a block spans a switch point, at more vertex work there (no more draws). (stored only when not the default) |
| `densityStart` | number |  | 0.0001 – 1, step 0.001 | **Thinning starts at.** Copies start thinning out where they cover less than this share of the screen height (absent: 0.02). |
| `densityEnd` | number |  | 0.0001 – 1, step 0.001 | **Thinnest at.** Below this share of the screen height only the "Thinnest density" share of copies is drawn (absent: 0.005). |
| `densityMin` | number |  | 0 – 1, step 0.05 | **Thinnest density.** The share of copies drawn where they are smallest (1 or absent: no thinning; new sets from the scatter dialog start at 0.25). |
| `paint` | JSON: `InstancePaint` ([InstancePaint](types-c-l.md#type-instance-paint)) |  |  | **Vertex paint.** The painted copies: {copies, painted, slots, meshes}: copies the SHA-256 of a table of (copy address, slot) entries, a copy's address its place in the buffer; per mesh a pool of slots, each 4 bytes (R, G, B, A) a vertex. Absent: no copy is painted (written by paintVertices; the table follows the copies when the brush or an edit takes some out). (written by a tool) |

<a id="component-fogVolume"></a>
## fogVolume — Fog volume

A box of fog (mist in a valley, smoke in a room).

- Category: Rendering
- Added: from "+ Add component", starting as `{"size":[6,3,4],"density":0.25,"color":"#dfe7ef","falloff":0.5}`
- On prefab objects: yes
- Icon: fog
- Rule: At most 16 fog volumes per scene.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `size` | vec3 [w, h, d] | `[6,3,4]` | > 0, ≤ 1000, step 0.5, m | **Size.** Width, height and depth. (required; Scene handle: box3; scripts read) |
| `density` | number | `0.25` | 0 – 1, step 0.01 | **Density.** How thick the fog is. (required; scripts read) |
| `color` | color | `"#dfe7ef"` |  | **Colour.** The fog colour. (required; scripts read) |
| `falloff` | number | `0.5` | 0 – 1, step 0.05 | **Soft edges.** 0: a hard box, 1: fades from the centre. (scripts read) |
| `heightFalloff` | number | `0` | 0 – 10, step 0.05, 1/m | **Height falloff.** How fast the fog thins with height above the bottom (0: even). (scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Size | box3 | size → `size` | local |  |

GameObject menu: Light → Fog volume

<a id="component-probeVolume"></a>
## probeVolume — Probe volume

A box the earlier probe bake filled with light probes. Not read now: the live probes, and what Bake lighting saves of them, stand where the scene's geometry and rooms put them.

- Category: Rendering
- Added: from "+ Add component", starting as `{"size":[16,6,16]}`
- On prefab objects: yes
- Icon: probes

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `size` | vec3 [w, h, d] | `[16,6,16]` | > 0, ≤ 100000, step 1, m | **Size.** Width, height and depth (axis-aligned in the world). (required; Scene handle: box3; scripts read) |
| `spacing` | number | `2` | 0.25 – 32, step 0.25, m | **Spacing.** Meters between probes horizontally (half that vertically near the bottom). Absent: the bake's spacing. (scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Size | box3 | size → `size` | local |  |

GameObject menu: Light → Probe volume

<a id="component-decal"></a>
## decal — Decal

A box that marks the surfaces inside it with a decal material (dirt, cracks, stains, signs), projected along the object's −Z.

- Category: Rendering
- Added: from "+ Add component" after picking `material` (the rest starts as `{"size":[1,1,1]}`)
- On prefab objects: yes
- Icon: decal

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `size` | vec3 [w, h, d] | `[1,1,1]` | > 0, ≤ 1000, step 0.05, m | **Size.** Width and height of the mark, and depth of the box it reaches through (metres; the object's scale applies). (required; Scene handle: box3; scripts read) |
| `mode` | enum: `projected`, `clipped` | `"projected"` |  | **Mode.** Projected: the surfaces under it blend it in channel by channel before they are lit. Clipped: a mesh cut from the surfaces under it at load, drawn as a mesh decal (its material's blend). (stored only when not the default; scripts read) |
| `material` | material id |  |  | **Material.** A decal material: its textures (or a trim sheet's decal cell) and its blend. (required; scripts read) |
| `opacity` | object |  |  | **Channel opacity.** Projected decals: how much of each surface channel it changes (empty: all of it). Mesh and clipped decals blend their lit colour instead. (scripts read) |
| `opacity.albedo` | number | `1` | 0 – 1, step 0.05 | **Albedo.** How much of its colour covers the surface's. |
| `opacity.normal` | number | `1` | 0 – 1, step 0.05 | **Normal.** How much of its normal map bends the surface's (cracks, seams). |
| `opacity.roughness` | number | `1` | 0 – 1, step 0.05 | **Roughness.** How much of its roughness replaces the surface's (a wet patch: roughness only). |
| `opacity.metalness` | number | `1` | 0 – 1, step 0.05 | **Metalness.** How much of its metalness replaces the surface's. |
| `opacity.occlusion` | number | `1` | 0 – 1, step 0.05 | **Occlusion.** How much of its occlusion darkens the surface's indirect light. |
| `opacity.emission` | number | `1` | 0 – 1, step 0.05 | **Emission.** How much of its glow is added to the surface. |
| `normalFade` | number | `90` | 1 – 180, step 1, deg | **Normal fade.** Surfaces turned further than this from facing the projector take no mark; it fades out over the last fifth of the angle (180: back faces too). (scripts read) |
| `edgeFade` | vec2 [front, back] | `[0.3,0.3]` | 0 – 1, step 0.05 | **Edge fade.** The share of the box depth it fades over near its front and back ends, so a mark ends softly where a surface leaves the box. (scripts read) |
| `fadeDistance` | number |  | > 0, ≤ 100000, step 1, m | **Fade distance.** Metres from the camera where it has faded out, over the last fifth (empty: never). (scripts read) |
| `sortOrder` | int | `0` | -1000 – 1000, step 1 | **Sort order.** Where decals overlap, the higher order is drawn over the lower. (stored only when not the default; scripts read) |
| `layers` | int | `255` | 1 – 255, step 1 | **Layers.** The decal layers it marks: only objects whose decal layers share one take it. (stored only when not the default; scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Size | box3 | size → `size` | local (follows transform) |  |

<a id="component-vertexPaint"></a>
## vertexPaint — Vertex paint

Paint on the object's vertices, 4 bytes (R, G, B, A) each, beside the mesh: its materials read it (colour, wetness, blend weights). Painted with paintVertices.

- Category: Rendering
- Added: by a tool: paintVertices (the vertex paint brush)
- On prefab objects: no
- Rule: meshes need the object's model component
- Rule: paths need the object's architecture or spline component

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `meshes` | JSON: `VertexPaintMesh[]` ([VertexPaintMesh](types-s-v.md#type-vertex-paint-mesh)) |  |  | **Meshes.** A model's painted meshes: [{mesh, vertices, positions, paint}]: mesh the node path and primitive ("Body/Hull#0"), vertices and positions (a hash) what it was painted on, paint the SHA-256 of 4 bytes a vertex. A reimport that changes a mesh keeps its paint but does not draw it (Problems: paint_mismatch). (written by a tool) |
| `paths` | JSON: `PathPaintGrid[]` ([PathPaintGrid](types-l-s.md#type-path-paint-grid)) |  |  | **Paths.** Generated architecture's or a spline's paint in path space, which survives regeneration: [{path, side, origin, size, paint}]: path outline:<id>, building:<id>, element:<id> or spline; side left, right (wall faces) or top (faces looking up or down); a grid of points 0.25 m apart along the path and up or across it, origin and size in points; paint the SHA-256 of 4 bytes a point. (written by a tool) |

<a id="component-windZone"></a>
## windZone — Wind zone

A box or sphere where the wind differs from the scene's: any value it sets replaces the wind around it, fading in over its blend distance inside the edge. Read from above (its height is ignored).

- Category: Rendering
- Added: from "+ Add component", starting as `{"shape":"box","size":[20,10,20]}`
- On prefab objects: yes
- Rule: Zones are read from above: a box turns with its object about up; a sphere is its circle on the ground.
- Rule: Direction, gust speed and gust size are the pattern's; the noise texture and its second layer are the scene's only.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `shape` | enum: `box`, `sphere` | `"box"` |  | **Shape.** A box (turns with the object about up) or a sphere (its footprint, a circle). (required; scripts read) |
| `size` | vec3 [w, h, d] | `[20,10,20]` | > 0, ≤ 100000, step 0.5, m | **Size.** Width, height and depth (the object's scale applies). (applies when `shape` is `box`; Scene handle: box3; scripts read) |
| `radius` | number | `10` | > 0, ≤ 100000, step 0.5, m | **Radius.** The sphere's radius (the object's largest scale applies). (applies when `shape` is `sphere`; Scene handle: radius; scripts read) |
| `blend` | number | `2` | 0 – 10000, step 0.5, m | **Blend.** Metres inside the edge over which the zone fades in from the wind around it (0: a hard edge, as sharp as the wind map's texels). (scripts read) |
| `priority` | int | `0` | -1000 – 1000, step 1 | **Priority.** Where zones overlap, the higher priority is laid over the lower. (stored only when not the default; scripts read) |
| `direction` | vec2 [x, z] |  | -1 – 1, step 0.05, not 0 | **Direction.** Horizontal direction [x, z] (not both 0). (scripts read) |
| `strength` | number |  | 0 – 10, step 0.05 | **Strength.** Base strength (0: still air). (scripts read) |
| `gust` | number |  | 0 – 10, step 0.05 | **Gusts.** Extra strength the gust pattern adds at its peaks. (scripts read) |
| `turbulence` | number |  | 0 – 1, step 0.05 | **Turbulence.** Small-scale variation over space. (scripts read) |
| `speed` | number |  | 0 – 100, step 0.5, m/s | **Gust speed.** Metres per second the gust pattern travels. (scripts read) |
| `scale` | number |  | 0.5 – 10000, step 0.5, m | **Gust size.** Metres the gust pattern spans before it repeats. (scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Size | box3 | size → `size` | local | `shape` is `box` |
| Radius | radius | radius → `radius` | local | `shape` is `sphere` |

GameObject menu: Light → Wind zone

<a id="component-interactor"></a>
## interactor — Interactor

Presses into what this object moves through: foliage bends away round it and stands up again behind it, for any number of objects. The camera's target (or objects a script names with ctx.camera.setSeeThrough({subjects})) presses with the defaults without it.

- Category: Rendering
- Added: from "+ Add component", starting as `{"strength":1}`
- On prefab objects: yes
- Rule: Every object with it presses; the camera's target and scripted subjects press with the defaults.
- Rule: Drawn in a 64 m square round the camera on WebGPU (none on WebGL 2).
- Rule: A scatter or cover rule's bendAway scales how readily its plants give way.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `radius` | number |  | 0.05 – 50, step 0.05, m | **Radius.** Metres round the body it presses within (absent: the body's radius plus 0.3 m). (scripts read) |
| `strength` | number | `1` | 0 – 4, step 0.05 | **Strength.** How far foliage lies down at the body: 1 bends a plant's tip by its own height; 0 presses nothing. (scripts read) |
| `recovery` | number | `1` | 0 – 30, step 0.1, s | **Recovery.** Seconds what it pressed takes to stand up again behind the object. (scripts read) |

<a id="component-blockLayer"></a>
## blockLayer — Block layer

A grid of blocks for building levels (terrain, buildings, a tactics map); its cells are painted and edited with block commands.

- Category: Rendering
- Added: from "+ Add component", starting as `{"cellSize":[1,1,1],"bounds":{"min":[0,0,0],"max":[64,16,64]}}`
- On prefab objects: no
- Cannot share an object with [`model`](#component-model): a block layer is its own level geometry
- Cannot share an object with [`box`](#component-box): a block layer is its own level geometry
- Cannot share an object with [`collider`](components-physics.md#component-collider): a block layer is its own level geometry
- Cannot share an object with [`controller`](components-physics.md#component-controller): a block layer is its own level geometry
- Cannot share an object with [`instances`](#component-instances): a block layer is its own level geometry
- Cannot share an object with [`terrain`](#component-terrain): a block layer is its own level geometry
- Cannot share an object with [`spline`](components-rendering-2.md#component-spline): a block layer is its own level geometry
- Cannot share an object with [`architecture`](components-rendering-2.md#component-architecture): a block layer is its own level geometry
- Icon: blocks
- Rule: A block layer is a root object (a folder may hold it) at identity rotation and unit scale.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `cellSize` | vec3 [x, y, z] | `[1,1,1]` | 0.05 – 64, step 0.05, m | **Cell size.** Metres per cell along x, y and z (a half-metre step: [1, 0.5, 1]). Cells are square from above: x and z are one value, only the height y differs. (required) |
| `bounds` | object |  |  | **Bounds.** The cells the layer may hold (max exclusive; at most 1024 × 256 × 1024 cells, within ±4096 across and ±1024 up). The block editor's Regions, Layer size changes it too. (required; rules: To is past From on every axis; a layer cannot shrink past a block it holds.) |
| `bounds.min` | vec3 [x, y, z] |  | step 1 | **From.** The first cell, in whole cells. (required) |
| `bounds.max` | vec3 [x, y, z] |  | step 1 | **To.** One past the last cell, in whole cells. (required) |
| `metadataOnly` | bool | `false` |  | **Metadata only.** Cells carry data only (deploy zones, no-walk areas, trigger ids): no blocks, nothing drawn. |
| `collision` | bool | `true` |  | **Collision.** The blocks' collision shapes are colliders. |
| `planeZ` | number | `0` | -262144 – 262144, step 0.05, m | **Play plane z.** Not read: a layer's blocks collide as they are. Kept from the plane cut of the removed 2D backend (an upgraded project lists it to check). |
| `castShadow` | bool | `true` |  | **Cast shadows.** The blocks cast the directional light's shadow. |
| `receiveShadow` | bool | `true` |  | **Receive shadows.** Shadows fall on the blocks. |
| `maxSlope` | number |  | 1 – 89, step 1, deg | **Max slope.** The steepest part of the layer's surface that counts as ground: characters do not walk up steeper slopes whatever their own limit, and surface queries call steeper ground not walkable (absent: each character's own limit; queries use the project's max_slope_climb_deg). |
| `smoothAngle` | number | `0` | 0 – 180, step 1, deg | **Smoothing angle.** The crease angle of the layer's tops: where tops meet at the same height at less than this angle (across cells and chunk edges) they are shaded smooth; sharper edges, cliffs and walls stay hard. 0: flat-shaded tops. The collision shape does not change. |
| `topSubdivision` | int (one of 1 = 1 × 1, 2 = 2 × 2) | `1` |  | **Top subdivision.** How finely sloped tops are drawn: 1 × 1 is the corners' two flat triangles; 2 × 2 cuts each top in four with the inner heights blended from the corners, so hills read as rolling ground. The collision shape stays the corners' two triangles. |
| `wallPaint` | bool | `false` |  | **Wall paint.** Walls have paint of their own (Paint mode, Walls): an unpainted wall shows material layer 2 (`layer: 1` in rules), also where rules name only tops, the top's paint wraps over the lip and fades one row down, and wall faces get vertices about every 0.5 m so the paint shows. Off: walls show the paint of the top above them. |
| `lightLayers` | int (light layer mask) | `255` | 1 – 255, step 1 | **Light layers.** The light layers its blocks are in: only lights whose light mask shares one of them light the blocks, and the blocks cast shadows only for lights whose shadow caster mask shares one. (stored only when not the default) |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer. (stored only when not the default) |
| `seeThrough` | bool | `true` |  | **See-through.** Thins to a dither between the camera and a subject (Rendering → See-through). Off: always solid. (stored only when not the default) |
| `cutaway` | object |  |  | **Cut-away.** What is hidden from the view while the camera's target (or a subject a script names) is under or inside it: roofs and upper floors over the player, the walls round the room it is in, the floors above a dungeon level. Drawing only: collision, queries and shadows stay. |
| `cutaway.regions` | list of objects, ≤ 256 items |  |  | **Regions.** Regions of the layer whose cells are hidden while the subject stands under them (within their columns, below their lowest row), or, with When, while it is inside another region. |
| `cutaway.regions[].region` | string, 1–64 chars |  |  | **Region.** The region whose cells are hidden. (required) |
| `cutaway.regions[].when` | string, 1–64 chars |  |  | **When inside.** Hide it while the subject is inside this region instead (a room round the player); empty: while the subject is under it. |
| `cutaway.planes` | list of int, ≤ 256 items, distinct |  |  | **Height planes.** Rows: every cell from the row up is hidden while the subject is below it (the floors above a level). |
| `cutaway.fade` | number | `0.25` | 0 – 10, step 0.05, s | **Fade.** Seconds a cut-away takes to fade out or back in (0: at once). |
| `kits` | list of objects, ≤ 257 items |  |  | **Themes.** The themes it shows: its block types drawn as each type's swap under the theme (the Themes of the block type), without changing the cells — a dungeon and its burnt state share one layout. One theme for the whole layer and one per region at most; a region's wins where it swaps a block. Scripts change them with ctx.grid.setKit (stored as kits). |
| `kits[].kit` | string, id, 1–64 chars |  |  | **Theme.** A theme name the block types swap by. (required; format id) |
| `kits[].region` | string, 1–64 chars |  |  | **Region.** The region it covers (empty: the whole layer). |
| `furnishing` | string, id, 1–64 chars |  |  | **Furnishing set.** The furnishing set (a furnishing-set graph, or an engine starter such as starter-furnishing) that furnishes the rooms drawn on the layer when neither the room nor its rooms object names one (absent: none). (format id) |
| `kitId` | kit id |  |  | **Kit.** The kit the layer is built from: the block editor offers its block types and pieces. Editor-side: the cells name their block types themselves. |
| `walk` | object |  |  | **Walk.** How the layer is walked by ctx.grid's walk queries (walkNeighbours, path, reachable) unless a query sets its own, and the region the Problems check walks from: places to stand there that cannot be walked to are listed. |
| `walk.from` | string, identifier, 1–64 chars |  |  | **From region.** The region the Problems check walks from (empty: no check). (format identifier) |
| `walk.maxStep` | number |  | 0 – 64, step 0.05, m | **Step up.** How far a step may rise where two tops meet (absent: half a cell height). |
| `walk.maxDrop` | number |  | 0 – 64, step 0.05, m | **Step down.** How far a step may drop (absent: half a cell height). |
| `walk.headroom` | number |  | 0 – 64, step 0.05, m | **Headroom.** The free height a place to stand needs above it, and under which no wall or closed door may stand across a step (absent: one cell height). |
| `walk.field` | string, identifier, 1–32 chars |  |  | **Walkable field.** A yes/no cell field: only tops whose cell has it on are walked (empty: every top). (format identifier) |
| `walk.diagonal` | bool | `false` |  | **Diagonal.** Steps across cell corners too, where both ways round the corner walk. |
| `rules` | JSON: `SurfaceRule[]` ([SurfaceRule](types-s-v.md#type-surface-rule)) |  |  | **Material rules.** Layers 0-3 by slope, height, cavity, noise, top or wall, block type and cell metadata, painted at every vertex when chunks are meshed: [{name?, layer, strength?, face?, height?, slope?, cavity?, noise?, weight?, blocks?, meta?}] (the block editor's Rules). Hand paint stays over them. |
| `scatter` | JSON: `ScatterRule[]` ([ScatterRule](types-l-s.md#type-scatter-rule)) |  |  | **Scatter rules.** Models placed on the tops by rules, their copies baked per chunk by the layer's edits: [{id, asset, density, spacing?, scale?, yaw?, align?, sink?, seed?, height?, slope?, cavity?, noise?, layers?, blocks?, meta?, exclude?, castShadow?, seeThrough?, chunkSize?, density falloff, lodPerCopy?, impostorSize?, collide?}] (the block editor's Rules). The scatter brush's hand edits stay over them. |
| `vertexAO` | number | `0` | 0 – 1, step 0.05 | **Corner shading.** How dark the blocks' corners and creases get from per-vertex ambient occlusion: where neighbouring blocks close a corner in, that much of its indirect light is taken away. 0: none. Cheap (worked out when a chunk is meshed); a layer with baked lightmaps has its shading in the bake. |
| `streaming` | object |  |  | **Streaming.** Rings around the camera (in Play and the export) within which its chunks are loaded, measured across the ground; past them they are let go, within the project's streaming budget (streaming_budget_mb). Empty: everything loaded. |
| `streaming.render` | number | `256` | 1 – 100000, step 1, m | **Render ring.** Metres within which chunks are drawn. (required) |
| `streaming.collision` | number |  | 1 – 100000, step 1, m | **Collision ring.** Metres around the camera, its target and every character within which chunks have colliders (empty: the render ring). |
| `streaming.scatter` | number |  | 1 – 100000, step 1, m | **Scatter ring.** Metres within which stored scatter is drawn (empty: the render ring). |
| `streaming.live` | number |  | 1 – 100000, step 1, m | **Live ring.** Metres around the camera, its target and every character within which live blocks' objects are in the game (empty: the collision ring). |
| `streaming.hysteresis` | number |  | 0 – 10000, step 1, m | **Hysteresis.** Metres something loaded may be past its ring before it is let go (empty: a tenth of each ring). |

<a id="component-terrain"></a>
## terrain — Terrain

A heightfield of square tiles for landscape reaching the horizon, sculpted, painted and cut in the terrain editor (the editTerrain commands).

- Category: Rendering
- Added: by a tool: terrain commands (editTerrain)
- On prefab objects: no
- Cannot share an object with [`model`](#component-model): a terrain is its own level geometry
- Cannot share an object with [`box`](#component-box): a terrain is its own level geometry
- Cannot share an object with [`collider`](components-physics.md#component-collider): a terrain is its own level geometry
- Cannot share an object with [`controller`](components-physics.md#component-controller): a terrain is its own level geometry
- Cannot share an object with [`instances`](#component-instances): a terrain is its own level geometry
- Cannot share an object with [`blockLayer`](#component-blockLayer): a terrain is its own level geometry
- Cannot share an object with [`spline`](components-rendering-2.md#component-spline): a terrain is its own level geometry
- Cannot share an object with [`architecture`](components-rendering-2.md#component-architecture): a terrain is its own level geometry
- Icon: terrain (its tooltip counts tiles)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `tileSamples` | int (one of 17, 33, 65, 129, 257, 513, 1025) | `257` | 17 – 1025, step 1 | **Tile samples.** Samples along a tile side: 17, 33, 65, 129, 257, 513, 1025 (2^n + 1; neighbouring tiles share their edge samples). Fixed once tiles hold data. (required) |
| `spacing` | number | `1` | 0.05 – 64, step 0.05, m | **Spacing.** Metres between samples. (required) |
| `heightRange` | vec2 [low, high] | `[-128,384]` | -100000 – 100000, step 1, ascending, m | **Height range.** The lowest and highest height a sample can hold, metres above the object (16-bit steps between them: a narrower range is finer). (required) |
| `tiles` | JSON: `TerrainTileRef[]` ([TerrainTileRef](types-s-v.md#type-terrain-tile-ref)) |  |  | **Tiles.** The tiles: [{x, z, data?, scatter?, base?}], data the SHA-256 of the tile's heights, layers, holes and paint (absent: flat at 0 m), scatter of its scatter rules' copies, base of the tile as made by hand before splines shaped it (written by the terrain commands). (required; written by a tool) |
| `lodDistance` | number |  | 1 – 100000, step 1, m | **Detail distance.** Metres the finest level of detail reaches from the camera; each coarser level reaches twice as far (a quality level's LOD bias divides it). Empty: the nearest the tile size allows, also the least it takes. |
| `collision` | bool | `true` |  | **Collision.** The tiles are heightfield colliders; off for scenery the player never reaches (a background behind a side view). |
| `macroDistance` | number |  | 1 – 100000, step 10, m | **Macro distance.** Metres past which each tile is drawn from its macro texture — its look baked from above (albedo and normal, a few metres a texel) — instead of its material's layers: two texture reads instead of a dozen for the far ground. Empty: the layers everywhere. |
| `rules` | JSON: `SurfaceRule[]` ([SurfaceRule](types-s-v.md#type-surface-rule)) |  |  | **Material rules.** Layers by slope, height, cavity and noise, baked into the tiles: [{name?, layer, strength?, face?, height?, slope?, cavity?, noise?, weight?}] (set and baked in the terrain editor's Material rules mode, or editTerrain bake; hand paint stays over them). (written by a tool) |
| `scatter` | JSON: `ScatterRule[]` ([ScatterRule](types-l-s.md#type-scatter-rule)) |  |  | **Scatter rules.** Models placed by rules, their copies baked per tile: [{id, asset, density, spacing?, scale?, yaw?, align?, sink?, seed?, height?, slope?, cavity?, noise?, layers?, exclude?, castShadow?, seeThrough?, chunkSize?, density falloff, lodPerCopy?, impostorSize?, collide?}] (set and baked in the terrain editor's Scatter mode, or editTerrain bake; the scatter brush's hand edits stay over them). (written by a tool) |
| `layers` | JSON: `TerrainLayer[]` ([TerrainLayer](types-s-v.md#type-terrain-layer)) |  |  | **Edit layers.** Layers over the hand-made ground, applied in order and combined into the tiles: [{id, kind: stamps\|erosion\|splines\|blocks, name?, enabled?, strength?, stamps?: [{asset, at, size, rotation?, height, mode?, y?, falloff?}], tiles?, settings?, blockLayers?, mode?: cut\|flatten, blend?, paint?}] (the terrain editor's Stack mode; erosion is run by editTerrain erode; a blocks layer makes the ground meet block layers: their border followed over blend metres, cut away or flattened under them, their paint carried across; absent: one base layer with the splines on top). (written by a tool) |
| `streaming` | object |  |  | **Streaming.** Rings around the camera (in Play and the export) within which its tiles are loaded, measured across the ground; past them they are let go, within the project's streaming budget (streaming_budget_mb). Empty: everything loaded. |
| `streaming.render` | number | `1500` | 1 – 100000, step 1, m | **Render ring.** Metres within which tiles are drawn at full detail (never less than where they reach their coarsest level); past it they are drawn from the overview a build ships. (required) |
| `streaming.collision` | number |  | 1 – 100000, step 1, m | **Collision ring.** Metres around the camera, its target and every character within which tiles have colliders (empty: the render ring). |
| `streaming.scatter` | number |  | 1 – 100000, step 1, m | **Scatter ring.** Metres within which stored scatter is drawn (empty: the render ring). |
| `streaming.hysteresis` | number |  | 0 – 10000, step 1, m | **Hysteresis.** Metres something loaded may be past its ring before it is let go (empty: a tenth of each ring). |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer. (stored only when not the default) |
| `seeThrough` | bool | `true` |  | **See-through.** Thins to a dither between the camera and a subject (Rendering → See-through). Off: always solid. (stored only when not the default) |
| `uvOrigin` | vec2 [x, z] |  | -10000000 – 10000000, step 1, m | **Texture origin.** The world x, z its material's texture coordinates count from (empty: the object's position). A terrain with a blocks layer takes the block layer's origin, so textures line up across the border. |
| `overview` | JSON |  |  | **Overview.** The SHA-256 of every tile at its coarsest level, which a streamed terrain draws past its render ring (written by a build, never in the editor). (written by a tool) |
