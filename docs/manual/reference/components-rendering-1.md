# Components: Rendering (part 1)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Rendering components. Fields list the stored keys; paths with `[]` are list items and `{}` map values.

<a id="component-model"></a>
## model — Model

Shows an imported 3D model (a whole file or one named piece of it).

- Category: Rendering
- Added: from "+ Add component" after picking `asset/assetId` (the rest starts as `{"asset":{}}`)
- On prefab objects: yes
- Cannot share an object with `terrain`: a terrain is its own level geometry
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
| `scatter` | JSON: `ScatterRule[]` ([ScatterRule](types-p-t.md#type-scatter-rule)) |  |  | **Ground cover.** Cover rules ({cover: true, …}, the scatter rule format) on its faces that look up, made near the camera (the Ground cover panel). (written by a tool; scripts read) |
| `affectsLighting` | bool | `false` |  | **Affects lighting.** Blocks light in a voxel world: its shape is stamped into the world's lighting occupancy (never its voxels). On for large static props (boulders, trees); off for small ones, which only receive light. (stored only when not the default; scripts read) |
| `stamp` | bool | `true` |  | **Stamped.** Off: a Static object never stamps its model's cells into a voxel world's prop overlay (on, the default: a Static object whose model has a stamp does). (stored only when not the default; scripts read) |

<a id="component-box"></a>
## box — Box

A simple coloured box (blocking out a level, placeholders).

- Category: Rendering
- Added: from "+ Add component", starting as `{"size":[1,1,1],"material":{"color":"#b0b0b0"}}`
- On prefab objects: yes
- Cannot share an object with `terrain`: a terrain is its own level geometry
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
- Needs one of [`model`](#component-model), [`box`](#component-box), [`instances`](#component-instances), `terrain`, [`spline`](#component-spline), [`architecture`](#component-architecture) on the same object: materials dress a model, a box, an instance set, a terrain (its layered material: "*"), a spline's mesh ("spline") or generated architecture (its trim material: "architecture")

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `materials` | map materialSlot → material id, 1–32 entries |  |  | **Materials.** Material slot → project material. (scripts read and write) |

<a id="component-materialParams"></a>
## materialParams — Material parameters

This object's values for the public parameters of its graph materials (the materials keep their own values elsewhere).

- Category: Rendering
- Added: by a tool: Materials section of the Inspector (override a public parameter)
- On prefab objects: yes
- Needs one of [`model`](#component-model), [`box`](#component-box), [`instances`](#component-instances), `terrain`, [`spline`](#component-spline), [`architecture`](#component-architecture) on the same object: material parameters belong to the materials of a model, a box, an instance set, a terrain, a spline or generated architecture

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
- Cannot share an object with `terrain`: a terrain is its own level geometry
- Cannot share an object with [`box`](#component-box): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`model`](#component-model): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`collider`](components-physics.md#component-collider): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`controller`](components-physics.md#component-controller): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`modelAnimation`](components-animation.md#component-modelAnimation): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`playerSpawn`](components-gameplay.md#component-playerSpawn): an instance set is one model placed many times, with nothing of its own
- Cannot share an object with [`light`](components-lighting.md#component-light): an instance set is one model placed many times, with nothing of its own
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
| `paint` | JSON: `InstancePaint` ([InstancePaint](types-e-p.md#type-instance-paint)) |  |  | **Vertex paint.** The painted copies: {copies, painted, slots, meshes}: copies the SHA-256 of a table of (copy address, slot) entries, a copy's address its place in the buffer; per mesh a pool of slots, each 4 bytes (R, G, B, A) a vertex. Absent: no copy is painted (written by paintVertices; the table follows the copies when the brush or an edit takes some out). (written by a tool) |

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
| `meshes` | JSON: `VertexPaintMesh[]` ([VertexPaintMesh](types-u-w.md#type-vertex-paint-mesh)) |  |  | **Meshes.** A model's painted meshes: [{mesh, vertices, positions, paint}]: mesh the node path and primitive ("Body/Hull#0"), vertices and positions (a hash) what it was painted on, paint the SHA-256 of 4 bytes a vertex. A reimport that changes a mesh keeps its paint but does not draw it (Problems: paint_mismatch). (written by a tool) |
| `paths` | JSON: `PathPaintGrid[]` ([PathPaintGrid](types-p-t.md#type-path-paint-grid)) |  |  | **Paths.** Generated architecture's or a spline's paint in path space, which survives regeneration: [{path, side, origin, size, paint}]: path outline:<id>, building:<id>, element:<id> or spline; side left, right (wall faces) or top (faces looking up or down); a grid of points 0.25 m apart along the path and up or across it, origin and size in points; paint the SHA-256 of 4 bytes a point. (written by a tool) |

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

<a id="component-spline"></a>
## spline — Spline

A curve through points, each with its own width and roll: roads, paths and rivers carved and painted into terrain or written as voxels, meshes and models along it, and a path scripts read (ctx.splines).

- Category: Rendering
- Added: from "+ Add component", starting as `{"points":[{"at":[0,0,0]},{"at":[20,0,0]},{"at":[40,0,0]}]}`
- On prefab objects: yes
- Cannot share an object with `terrain`: a spline is its own object beside the level geometry it shapes
- Cannot share an object with [`architecture`](#component-architecture): a spline is its own object beside the level geometry it shapes
- Icon: river as River, road as Road, else spline (its tooltip counts points)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `points` | list of objects, 2–4096 items | `[{"at":[0,0,0]},{"at":[20,0,0]},{"at":[40,0,0]}]` |  | **Points.** 2-4096 points the curve passes through, in order. (required; Scene handle: spline; scripts read) |
| `points[].at` | vec3 [x, y, z] |  | -100000 – 100000, step 0.1, m | **At.** Metres from the object. (required) |
| `points[].tangent` | vec3 [x, y, z] |  | -100000 – 100000, step 0.1, m | **Tangent.** Direction and pull here (empty: smooth). |
| `points[].width` | number |  | 0 – 1000, step 0.1, m | **Width.** Metres across here (empty: the spline's width). |
| `points[].roll` | number |  | -89 – 89, step 1, deg | **Roll.** Degrees the cross-section turns here, right side up. |
| `closed` | bool | `false` |  | **Closed.** The curve runs back from the last point to the first (3 points or more). (stored only when not the default; scripts read) |
| `width` | number | `4` | 0 – 1000, step 0.1, m | **Width.** Metres across where a point names none. (scripts read) |
| `terrain` | object |  |  | **Terrain.** Shape and paint the terrains it crosses (never a block layer: it stops at its cells). (scripts read) |
| `terrain.shape` | enum: `flatten`, `carve`, `raise`, `none` | `"flatten"` |  | **Shape.** Flatten the ground to it, only lower, only raise, or only paint. (choices: `flatten` = Flatten, `carve` = Carve, `raise` = Raise, `none` = Paint only) |
| `terrain.falloff` | number | `4` | 0 – 1000, step 0.5, m | **Falloff.** Metres past the half width the change fades over. |
| `terrain.depth` | number | `0` | 0 – 1000, step 0.1, m | **Depth.** Metres the centre is cut below the points, shallowing to the edges (a channel). |
| `terrain.offset` | number | `0` | 0 – 1000, step 0.05, m | **Offset.** Metres the whole width lies below the points (a road's bed). |
| `terrain.paint` | object |  |  | **Paint.** A layer painted along it, over the rules, under hand paint. |
| `terrain.paint.layer` | int | `1` | 0 – 255, step 1 | **Layer.** The material layer painted. (required) |
| `terrain.paint.strength` | number | `1` | 0.01 – 1, step 0.05 | **Strength.** How much of the layer at the centre (0-1]. |
| `terrain.paint.width` | number |  | 0 – 1000, step 0.1, m | **Width.** Metres painted fully (empty: the width). |
| `terrain.paint.falloff` | number |  | 0 – 1000, step 0.5, m | **Falloff.** Metres it fades over (empty: the terrain falloff). |
| `terrain.order` | int | `0` | -1000000 – 1000000, step 1 | **Order.** Where splines cross, the higher order wins. |
| `scatter` | object |  |  | **Keep clear of scatter.** No scatter rule places a copy within the band. (scripts read) |
| `scatter.margin` | number | `1` | 0 – 1000, step 0.5, m | **Margin.** Metres past the half width kept clear. |
| `scatter.rules` | list of string, 1–32 chars |  |  | **Rules.** Only these scatter rules (empty: all). |
| `mesh` | object |  |  | **Mesh.** A mesh along it with levels of detail: a profile swept along, or a river's water. It wears Materials slot "spline" (or "*"). (scripts read) |
| `mesh.kind` | enum: `surface`, `water` | `"surface"` |  | **Kind.** A swept profile, or water with flow and foam. |
| `mesh.profile` | list of vec2 [across, up], 2–64 items |  |  | **Profile.** The cross-section, left to right: 64 points at most (empty: flat). |
| `mesh.offset` | number |  | -1000 – 1000, step 0.01, m | **Offset.** Metres above the points (empty: 0.05 for a surface, 0 for water). |
| `mesh.tiling` | number |  | 0.01 – 1000, step 0.5, m | **Tiling.** Metres along one texture repeat covers (empty: the width). |
| `mesh.step` | number | `1` | 0.05 – 100, step 0.05, m | **Step.** Metres between cross-sections. |
| `mesh.collision` | bool |  |  | **Collision.** Colliders from the mesh (empty: a surface yes, water no). |
| `mesh.castShadow` | bool | `true` |  | **Casts shadows.** Blocks the directional light. |
| `mesh.receiveShadow` | bool | `true` |  | **Receives shadows.** Shows the shadows falling on it. |
| `mesh.flow` | number | `1` | 0 – 100, step 0.1, m/s | **Flow.** Water: its speed along the curve. (applies when `kind` is `water`) |
| `mesh.foam` | number | `1.5` | 0 – 1000, step 0.1, m | **Foam.** Water: metres the foam reaches in from the banks. (applies when `kind` is `water`) |
| `pieces` | list of objects, ≤ 16 items |  |  | **Pieces.** Models repeated along it (fences, posts, walls), at most 16 kinds. (scripts read) |
| `pieces[].asset` | object |  |  | **Asset.** The model repeated. (required) |
| `pieces[].asset.assetId` | asset id (model) |  |  | **Model.** The model file. (required) |
| `pieces[].asset.piece` | string, name, 1–128 chars |  |  | **Piece.** A named piece of the file (empty: all of it). (format name) |
| `pieces[].spacing` | number | `2` | 0.05 – 1000, step 0.1, m | **Spacing.** Metres between pieces along the curve. (required) |
| `pieces[].start` | number | `0` | 0 – 100000, step 0.1, m | **Start.** Metres to the first piece. |
| `pieces[].offset` | vec2 [across, up] |  | -1000 – 1000, step 0.05, m | **Offset.** [across, up] metres from the curve. |
| `pieces[].yaw` | number | `0` | -360 – 360, step 1, deg | **Turn.** Degrees each piece turns about up. |
| `pieces[].upright` | bool | `true` |  | **Upright.** Upright (off: they lean with slope and roll). |
| `pieces[].collide` | bool | `true` |  | **Collides.** Pieces carry their model's _COL colliders. |
| `pieces[].castShadow` | bool | `true` |  | **Casts shadows.** Blocks the directional light. |
| `voxels` | object |  |  | **Voxels.** Voxels it writes into its scene's voxel world: a road or path (surface, bed, shoulders, air above) or a river (liquid down its depth over its bed). The ground it replaced comes back when it moves or goes; one undo step with the edit. Exports ship the voxels, never this section. |
| `voxels.kind` | enum: `road`, `path`, `river` | `"road"` |  | **Kind.** A road or a path at the curve's height, or a river whose surface is the curve. (required) |
| `voxels.material` | int | `1` | 1 – 4095, step 1 | **Material.** The surface's voxel material, or a river's liquid (its id, 1-4095). (required) |
| `voxels.bed` | object |  |  | **Bed.** What lies under a road (its depth), or a river's bed material and its depth. |
| `voxels.bed.material` | int | `1` | 1 – 4095, step 1 | **Material.** The bed's voxel material (1-4095). (required) |
| `voxels.bed.depth` | number | `1` | > 0, ≤ 1000, step 0.5, m | **Depth.** Metres: under a road's surface; a river's depth (empty bed: 1 m). (required) |
| `voxels.shoulder` | object |  |  | **Shoulders.** How the sides meet the ground: cut down or filled up to a slope. |
| `voxels.shoulder.width` | number | `2` | > 0, ≤ 1000, step 0.5, m | **Width.** Metres past the edge the ground is shaped. (required) |
| `voxels.shoulder.slope` | number | `1` | > 0, ≤ 100, step 0.1 | **Slope.** Metres up or down a metre across (1: 45°). (required) |
| `voxels.clear` | number |  | 0 – 1000, step 0.5, m | **Clear.** Metres of air cleared above it (a road through a hill). |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer. (stored only when not the default; scripts read) |
| `data` | string, sha256, 64 chars |  |  | **Made.** SHA-256 of the mesh and pieces made from it (written by the host). (written by a tool; scripts read; format sha256) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Spline | spline | points → `points` | local |  |

GameObject menu: Level → Spline, Level → Road, Level → River

<a id="component-architecture"></a>
## architecture — Architecture

Walls, mouldings, floors, vaults, roofs and repeated pieces generated at load from parameters: profiles swept along paths, things repeated along paths, and fills, on one trim sheet (Materials slot "architecture").

- Category: Rendering
- Added: from "+ Add component", starting as `{"profiles":{"wall":{"points":[[0.1,0],[0.1,3],[-0.1,3],[-0.1,0]],"slots":["lower_wall","bevel","upper_wall"]}},"elements":[{"id":"wall","kind":"sweep","path":{"points":[[0,0,0],[6,0,0]]},"profile":"wall"}]}`
- On prefab objects: yes
- Cannot share an object with `terrain`: generated architecture is its own object beside the level geometry
- Cannot share an object with [`spline`](#component-spline): generated architecture is its own object beside the level geometry
- Icon: building

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `elements` | JSON: `ArchitectureElement[]` ([ArchitectureElement](types-a-e.md#type-architecture-element)) |  |  | **Elements.** Sweeps {id, kind: "sweep", path, profile, openings?}, repeats {id, kind: "repeat", path, spacing, piece} and fills {id, kind: "fill", path, shape, slot}. (required; scripts read) |
| `profiles` | JSON: `Record<string, ArchitectureProfile>` ([ArchitectureProfile](types-a-e.md#type-architecture-profile)) |  |  | **Profiles.** Named cross-sections {points: [[across, up], …], slots: [row per segment], closed?, smooth?, chamfer?}. (scripts read) |
| `overrides` | JSON: `ArchitectureOverride[]` ([ArchitectureOverride](types-a-e.md#type-architecture-override)) |  |  | **Overrides.** Kit models in place of a segment or a corner: [{element, segment \| corner, model: {assetId}}]. (scripts read) |
| `outlines` | JSON: `ArchitectureOutline[]` ([ArchitectureOutline](types-a-e.md#type-architecture-outline)) |  |  | **Outlines.** Rooms (closed) and runs (open) styled by presets: [{id, path, preset, openings?, outside?, storeys?, storeyHeight?, holes?, stairs?, repeatModel?, roomType?, furnishing?, layoutSeed?, pins?}] (the preset's style graph makes their elements; a room with a roomType is furnished by its furnishing set, else the object's, else its block layer's; the block editor's Rooms & buildings draws them). (scripts read) |
| `buildings` | JSON: `ArchitectureBuilding[]` ([ArchitectureBuilding](types-a-e.md#type-architecture-building)) |  |  | **Buildings.** Rooms with a roof: [{id, path, preset, outside?, storeys?, openings?, roof?: {shape, rise?, overhang?, slot?}, interior?: {scene, offset?}}] (the block editor's Rooms & buildings draws them). (scripts read) |
| `masks` | JSON: `Record<string, ArchitectureMask>` ([ArchitectureMask](types-a-e.md#type-architecture-mask)) |  |  | **Masks.** Painted masks presets read: {name: {points: [[x, z, radius, weight], …]}}. (scripts read) |
| `chunkSize` | number | `16` | 4 – 1024, step 1, m | **Chunk size.** Metres a generated chunk covers (one draw per material each). (scripts read) |
| `seed` | int | `0` | 0 – 4294967295, step 1 | **Seed.** Seeds the variation of repeated copies. (scripts read) |
| `ao` | object |  |  | **Baked AO.** Vertex ambient occlusion in inside corners and where walls meet the ground. (scripts read) |
| `ao.strength` | number | `0.6` | 0 – 1, step 0.05 | **Strength.** How dark a right-angled inside corner gets (0: none). |
| `ao.radius` | number | `0.5` | 0.01 – 10, step 0.05, m | **Radius.** Metres the darkening reaches. |
| `lodDistance` | number | `40` | 0 – 100000, step 1, m | **Far level from.** Metres from the camera where detail (mouldings, frames, chamfers) is left out. (scripts read) |
| `castShadow` | bool | `true` |  | **Casts shadows.** Blocks the directional light. (scripts read) |
| `receiveShadow` | bool | `true` |  | **Receives shadows.** Shows the shadows falling on it. (scripts read) |
| `seeThrough` | bool | `true` |  | **See-through.** Thins to a dither between the camera and a subject (Rendering → See-through). Off: always solid. (stored only when not the default; scripts read) |
| `layer` | string, ≤ 128 chars |  |  | **Block layer.** The block layer object the rooms are drawn on: their walls block its grid walks, rooms are its regions, its wall paint shows on them. (scripts read) |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer. (stored only when not the default; scripts read) |
| `furnishing` | string, id, 1–64 chars |  |  | **Furnishing set.** The furnishing set (a furnishing-set graph, or an engine starter such as starter-furnishing) that furnishes its rooms drawn on their own that name none; absent: the block layer's. A room is furnished by its room type. (scripts read; format id) |
| `kitId` | kit id |  |  | **Kit.** The kit its rooms and buildings are styled from: the editor offers its presets and pieces. Editor-side: outlines name their presets and openings their models themselves. (scripts read) |
| `scatter` | JSON: `ScatterRule[]` ([ScatterRule](types-p-t.md#type-scatter-rule)) |  |  | **Ground cover.** Cover rules ({cover: true, …}, the scatter rule format) on its floors (flat fills facing up), made near the camera (the Ground cover panel). (written by a tool; scripts read) |
| `baked` | string, sha256, 64 chars |  |  | **Shipped meshes.** SHA-256 of the generated meshes an export shipped (written by the export). (written by a tool; scripts read; format sha256) |
