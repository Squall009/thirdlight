# Components: Rendering (part 2)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Rendering components. Fields list the stored keys; paths with `[]` are list items and `{}` map values.

<a id="component-voxelWorld"></a>
## voxelWorld — Voxel world

Streams one of the project's voxel worlds (voxels/<world>/) round the camera while this scene is loaded.

- Category: Rendering
- Added: from "+ Add component", starting as `{"world":"world"}`
- On prefab objects: no
- Rule: The world is the project's folder voxels/<world>/; it streams while the scene holding this object is loaded.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `world` | string, id, 1–64 chars | `"world"` |  | **World.** The world's name: its folder voxels/<world>/ in the project (lower-case letters, digits, - and _). (required; scripts read; format id) |
| `ring` | object |  |  | **Load ring.** Where chunks load round the focus and how far past it they stay (the hysteresis). (scripts read) |
| `ring.loadRadius` | number | `192` | 1 – 100000, step 1, m | **Load radius.** Metres across the ground within which chunks load. |
| `ring.unloadRadius` | number |  | 1 – 100000, step 1, m | **Unload radius.** Metres across the ground past which loaded chunks go (below the load radius: taken as it; empty: the load radius + 32 m). |
| `ring.loadHeight` | number | `96` | 1 – 100000, step 1, m | **Load height.** Metres above and below within which chunks load. |
| `ring.unloadHeight` | number |  | 1 – 100000, step 1, m | **Unload height.** Metres above and below past which loaded chunks go (below the load height: taken as it; empty: the load height + 32 m). |
| `collision` | object |  |  | **Collision ring.** Where loaded chunks have colliders round a focus (never past the load ring). (scripts read) |
| `collision.radius` | number | `48` | 1 – 100000, step 1, m | **Radius.** Metres across the ground. |
| `collision.height` | number | `24` | 1 – 100000, step 1, m | **Height.** Metres above and below. |
| `levels` | object |  |  | **Detail levels.** Where the world is drawn coarser, from full detail near the camera and characters to 2 m voxels far out (level 0 always covers the collision ring). (scripts read) |
| `levels.level0` | number | `64` | 1 – 100000, step 1, m | **Full detail.** Metres across the ground within which the world is drawn at full detail (0.5 m voxels) with its kit pieces; at least the collision radius + 8 m. |
| `levels.level1` | number | `128` | 1 – 100000, step 1, m | **Level 1.** Metres across the ground within which 1 m voxels are drawn; past it, 2 m voxels to the load ring (below full detail: taken as it). |
| `levels.relief` | number | `16` | 0 – 100000, step 1, m | **Relief.** Metres from the camera within which walls, floors and ceilings are drawn carved to their materials' heights, fading to flat toward it (0: none; past full detail: taken as it). How finely is the quality level's voxel relief; no tier carves any unless its level sets one. |
| `quality` | map key → object |  |  | **Per quality level.** The distances at a quality level, by the level's id: a scale of the distances above (absent: the level's own detail distance, `voxelRings`), or distances of its own (each one replaces the scaled one). (scripts read) |
| `quality{}.scale` | number |  | 0.25 – 4, step 0.05, × | **Scale.** Every distance above times this at the level. |
| `quality{}.ring` | object |  |  | **Load ring.** Where chunks load round the focus and how far past it they stay (the hysteresis). |
| `quality{}.ring.loadRadius` | number |  | 1 – 100000, step 1, m | **Load radius.** Metres across the ground within which chunks load. |
| `quality{}.ring.unloadRadius` | number |  | 1 – 100000, step 1, m | **Unload radius.** Metres across the ground past which loaded chunks go (below the load radius: taken as it; empty: the load radius + 32 m). |
| `quality{}.ring.loadHeight` | number |  | 1 – 100000, step 1, m | **Load height.** Metres above and below within which chunks load. |
| `quality{}.ring.unloadHeight` | number |  | 1 – 100000, step 1, m | **Unload height.** Metres above and below past which loaded chunks go (below the load height: taken as it; empty: the load height + 32 m). |
| `quality{}.collision` | object |  |  | **Collision ring.** Where loaded chunks have colliders round a focus (never past the load ring). |
| `quality{}.collision.radius` | number |  | 1 – 100000, step 1, m | **Radius.** Metres across the ground. |
| `quality{}.collision.height` | number |  | 1 – 100000, step 1, m | **Height.** Metres above and below. |
| `quality{}.levels` | object |  |  | **Detail levels.** Where the world is drawn coarser, from full detail near the camera and characters to 2 m voxels far out (level 0 always covers the collision ring). |
| `quality{}.levels.level0` | number |  | 1 – 100000, step 1, m | **Full detail.** Metres across the ground within which the world is drawn at full detail (0.5 m voxels) with its kit pieces; at least the collision radius + 8 m. |
| `quality{}.levels.level1` | number |  | 1 – 100000, step 1, m | **Level 1.** Metres across the ground within which 1 m voxels are drawn; past it, 2 m voxels to the load ring (below full detail: taken as it). |
| `quality{}.levels.relief` | number |  | 0 – 100000, step 1, m | **Relief.** Metres from the camera within which walls, floors and ceilings are drawn carved to their materials' heights, fading to flat toward it (0: none; past full detail: taken as it). How finely is the quality level's voxel relief; no tier carves any unless its level sets one. |
| `sectionEdge` | int (one of 8, 16, 32) | `16` | step 1 | **Section edge.** Voxels along the edge of the sections a chunk is rebuilt in after an edit: smaller rebuilds less per edit, larger draws fewer pieces. (scripts read) |
| `savedFields` | list of enum: `material`, `role`, `shape`, `wetness`, distinct | `["material","role","shape"]` |  | **Saved fields.** The fields of the game's changes to the world that a game save keeps; the rest are dropped on quit (wetness, by default, which weather sets again). (scripts read) |
| `decalLayers` | int | `255` | 0 – 255, step 1 | **Decal layers.** The decal layers projected decals mark it in: a decal marks it when their layers share one (none: no projected decal marks it). Absent: every layer. (stored only when not the default; scripts read) |
| `blendMetres` | number | `0.25` | 0 – 0.5, step 0.05, m | **Material blend.** Metres over which neighbouring voxel materials blend where neither sets its own blend (0: hard cell lines; the smaller wins where two meet). Changes live, no remesh. (scripts read) |
| `bakeLevel` | number (one of 2, 1, 0.5) | `2` | m | **Brick bake.** How fine the world's far bricks are baked into its cache: 2 m (the cache's own levels), 1 m or 0.5 m (baked too: more disk and a longer bake). Baked to 0.5 m round the camera, the world draws baked bricks past the detail ring; otherwise it keeps its level-1/2 mesh rings there unless Fine build is compute. A world two scenes name is baked to the finer. (scripts read) |
| `fineBuild` | enum: `off`, `compute` | `"off"` |  | **Fine build.** Whether the 0.5 m and 1 m bricks past the detail ring that the bake does not hold are built while playing: off (the mesh rings draw there) or compute (built on the GPU, WebGPU only; WebGL 2 keeps the mesh rings). With a 1 m bake, compute builds only the 0.5 m band. (scripts read) |
| `sea` | object |  |  | **Sea.** The world's sea: the open water connected to the world's edge below its level, composed where the world is read (never stored as cells). Ground below the level that the sea does not reach stays dry; a breach the game digs fills from the sea. (scripts read) |
| `sea.level` | number |  | -16384 – 16384, step 0.5, m | **Level.** The surface’s height in the scene (metres; the ring over the world object drags it). (required; Scene handle: height) |
| `sea.material` | int |  | 1 – 4095, step 1 | **Liquid.** The liquid's voxel material (its id, 1-4095; a material whose voxel use is liquid). (required) |
| `waterTable` | object |  |  | **Water table.** The world's water table: ground dug open below its level while playing fills with its liquid (in the editor only strokes made with its preview on). Open cells the world already has, a dry lake bed or a cave, stay dry. (scripts read) |
| `waterTable.level` | number |  | -16384 – 16384, step 0.5, m | **Level.** The surface’s height in the scene (metres; the ring over the world object drags it). (required; Scene handle: height) |
| `waterTable.material` | int |  | 1 – 4095, step 1 | **Liquid.** The liquid's voxel material (its id, 1-4095; a material whose voxel use is liquid). (required) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Sea level | height | height → `sea/level` | local |  |
| Water table level | height | height → `waterTable/level` | local |  |

<a id="component-voxelStructure"></a>
## voxelStructure — Voxel structure

A building that writes its own grid of a voxel world: change a field and the backend writes its voxels again (one undo with the change), keeping your hand edits where they still fit. Move and turn it as any object; it never tilts.

- Category: Rendering
- Added: never by hand: a structure is made with its definition (createEntity or setComponent with the building, or the structure mode); the backend gives it its grid and writes its voxels
- On prefab objects: no
- Rule: A root object (or in a folder) in the scene holding its world's voxelWorld object; its transform is its grid's place: a position and a turn about the vertical axis only, at unit scale.
- Rule: Its voxels are written by the backend from the definition; hand edits on its grid are kept as overrides; exports ship the voxels, never the definition.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `world` | string, id, 1–64 chars |  |  | **World.** The voxel world it is built in (a voxelWorld object of this scene names it). (required; written by a tool; format id) |
| `grid` | int |  | 1 – 4294967295, step 1 | **Grid.** Its own grid of the world (given by the backend when the structure is made; its files are voxels/<world>/grid-<id>/). (required; written by a tool) |
| `footprint` | JSON: `FootprintPolygon[]` ([FootprintPolygon](types-f-n.md#type-footprint-polygon)) |  |  | **Footprint.** Polygons [{id, points: [[x, z], …]}] with right-angled corners in cells; a second polygon makes an L, a T or a wing. (required) |
| `storeys` | int | `1` | ≥ 1, step 1 | **Storeys.** Floors stacked on the ground floor. (required) |
| `storeyHeight` | int | `6` | ≥ 2, step 1 | **Storey height.** Cells a storey, its floor slab included (6 = 3 m: a 2.5 m room under a floor). (required) |
| `foundationDepth` | int | `2` | ≥ 0, step 1 | **Foundation depth.** Cells of foundation below the ground floor (the building leaves the ground alone: dig or fill the site). (required) |
| `roof` | object |  |  | **Roof.** Its shape, the cells it reaches past the walls and a gable's ridge direction. (required) |
| `roof.shape` | enum: `flat`, `gable`, `hip` | `"gable"` |  | **Shape.** Flat, gable (ridge along the axis) or hip (sloping on every side). (required) |
| `roof.overhang` | int | `1` | ≥ 0, step 1 | **Overhang.** Cells past the walls on every side. (required) |
| `roof.axis` | enum: `x`, `z` | `"x"` |  | **Ridge axis.** The direction a gable's ridge runs (kept for every shape). (required) |
| `materials` | object |  |  | **Materials.** One voxel material a part (a swap rewrites material ids only; painted cells keep their paint). (required) |
| `materials.wall` | int |  | 1 – 4095, step 1 | **Walls.** The voxel material (its id, 1-4095) of the walls and openings; a material's kit draws it. (required) |
| `materials.floor` | int |  | 1 – 4095, step 1 | **Floors.** The voxel material (its id, 1-4095) of the upper floors; a material's kit draws it. (required) |
| `materials.roof` | int |  | 1 – 4095, step 1 | **Roof.** The voxel material (its id, 1-4095) of the roof; a material's kit draws it. (required) |
| `materials.foundation` | int |  | 1 – 4095, step 1 | **Foundation.** The voxel material (its id, 1-4095) of the foundation and ground floor slab; a material's kit draws it. (required) |
| `materials.stair` | int |  | 1 – 4095, step 1 | **Stairs.** The voxel material (its id, 1-4095) of the stairs; a material's kit draws it. (required) |
| `openings` | JSON: `StructureOpening[]` ([StructureOpening](types-s-v.md#type-structure-opening)) |  |  | **Openings.** Doors and windows [{id, polygon, edge, storey, at, width, height, sill, prop?}] on an outside wall, in cells. (required) |
| `stairs` | JSON: `StructureStair[]` ([StructureStair](types-s-v.md#type-structure-stair)) |  |  | **Stairs.** Flights [{id, polygon, from, at: [x, z], facing}] from a storey to the next, two cells wide. (required) |
| `materialGroups` | JSON: `MaterialGroups` ([MaterialGroups](types-f-n.md#type-material-groups)) |  |  | **Material groups.** Its materials broken up with others in patches {seed?, groups: [{material, members: [{material, percent, patchM?}]}]}: each member covers its percent of that material in patches about patchM metres wide (12 when left out). Give two like buildings different seeds. |
| `generator` | int |  | ≥ 1, step 1 | **Generator.** The building generator version that last wrote its voxels; a newer engine regenerates every structure in one undoable step (Regenerate structures). (required; written by a tool) |

<a id="component-waterBody"></a>
## waterBody — Water body

A lake or pond whose water the editor writes as liquid voxels: from the object (the seed, inside the basin) through the open cells under the level, bounded by the ground and the reach. Dig or build inside its reach and the shore follows in the same undo step; a leak is flagged, never spilled.

- Category: Rendering
- Added: by a tool: Add component → Water body in the Inspector (the scene’s voxel world, the object’s height as the level, the project’s first liquid material), or createEntity / setComponent with the whole value
- On prefab objects: no
- Rule: A root object in the scene holding its world’s voxelWorld object; its position is the seed, a point inside the basin.
- Rule: The backend writes its liquid voxels when it is made, changed, moved or deleted, and again after a ground edit or a structure written inside its reach (ground, then buildings, then water); exports ship the voxels and the definition (a game's settle reads it), never regenerating it.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `world` | string, id, 1–64 chars |  |  | **World.** The voxel world it fills (a voxelWorld object of this scene names it). (required; written by a tool; format id) |
| `level` | number |  | step 0.5, m | **Level.** The water surface’s height in the scene (metres); the cells under it fill, the top ones partly. (required; Scene handle: height) |
| `material` | int |  | 1 – 4095, step 1 | **Liquid.** The liquid's voxel material (its id, 1-4095). (required) |
| `reach` | number | `256` | > 0, step 1, m | **Reach.** How far from the seed the water may spread (metres, across the ground). Water that would pass it is a leak: flagged, nothing written. |
| `source` | bool | `false` |  | **Source.** Whether it refills to its level when the game drains it (a spring, a lake fed from outside); off, it is finite: breached while playing, it drains into what it reaches and stays lower. |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Level | height | height → `level` | local |  |

<a id="component-fogBody"></a>
## fogBody — Fog body

A bank of fog as a box standing on the object: the editor writes its gas into the open cells inside the box, thinning toward its sides and top. Dig or build inside the box and the fog follows in the same undo step; it is never contained, so it never leaks.

- Category: Rendering
- Added: by a tool: The world editor’s Fill rail → Fog body (a drag on the ground lays the box), or createEntity / setComponent with the whole value
- On prefab objects: no
- Rule: A root object in the scene holding its world’s voxelWorld object, or a structure’s child (no other parent); its position is the box’s bottom centre, in the structure’s frame when it is one’s child.
- Rule: The backend writes its gas voxels when it is made, changed, moved or deleted, and again after a ground edit or a structure written inside its box (ground, then buildings, then water, then fog); exports ship the voxels, never the definition.
- Rule: A body whose box’s middle lies in a structure’s box fills that structure’s own grid, not the world’s, as a prop placed there does (the lowest grid id where boxes overlap); a structure’s child follows its house unwritten, a root body is placed again where it now stands when the structure moves or turns; a pasted structure keeps only its child bodies’ fog.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `world` | string, id, 1–64 chars |  |  | **World.** The voxel world it fills (a voxelWorld object of this scene names it). (required; written by a tool; format id) |
| `size` | vec3 [w, h, d] |  | > 0, step 0.5, m | **Size.** The box’s width, height and depth in metres, axis-aligned on its grid (the world’s, or a structure’s when its middle lies in the structure’s box); it stands on the object’s position. (required) |
| `material` | int |  | 1 – 4095, step 1 | **Gas.** The gas's voxel material (its id, 1-4095). (required) |
| `density` | int |  | 1 – 15, step 1 | **Density.** The density inside the box, 1-15 (15: the material's full density). (required) |
| `fade` | number | `1` | ≥ 0, step 0.5, m | **Fade.** Metres over which the fog thins to none toward the box’s sides and top (0: a hard box). The bottom is not faded: fog lies on the ground. |
| `patchiness` | number | `0` | 0 – 1, step 0.05 | **Patchiness.** The share of the ground left clear of fog: 0 an even fill, 0.3 a bank with gaps, 0.6 separate banks, 0.9 scattered low tufts. A body shows patches only when it is several patches wide; patches under 2 m blur at low quality (1 m fog texels). |
| `patchMetres` | number | `8` | 1 – 256, step 1, m | **Patch size.** The size of a patch in metres (read while patchiness is above 0). |

<a id="component-voxelPortal"></a>
## voxelPortal — Portal

Open or shut state of a prop standing in an opening of a voxel structure (a door, a pane, a shutter). Shut, it closes its opening exactly for what it stops, whatever the prop's thickness; the opening's voxels never change. A script flips Open; how a door swings is the game's.

- Category: Rendering
- Added: from "+ Add component", starting as `{"open":false,"stops":{"light":true,"sight":true,"walk":true}}`
- On prefab objects: yes
- Rule: Joined to the opening it stands in by its place: a child of the structure object, inside the opening's cells.
- Rule: Open or shut is state, never voxels; a prop with a portal is not stamped into the light by its shape (its opening does the stopping).

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `open` | bool | `false` |  | **Open.** Open: the opening passes light, sight and walkers. Shut: it stops what Stops names. (required; scripts read and write) |
| `stops` | object |  |  | **Stops while shut.** What the shut prop closes its opening to. A pane of glass stops walkers only. (required; scripts read) |
| `stops.light` | bool | `true` |  | **Light.** The opening's cells stop the light's rays whole while shut (off: light passes, as through glass). (required) |
| `stops.sight` | bool | `true` |  | **Sight.** Rooms and their portals read the opening as closed while shut (off: it is seen through). (required) |
| `stops.walk` | bool | `true` |  | **Walkers.** Paths through the opening are marked as through a shut door, which a path query takes only when asked. (required) |
