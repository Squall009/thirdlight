# Build a voxel world through MCP (an agent's guide)

**Goal:** an agent with no editor open makes a [voxel world](index.md),
gives it materials, shapes and paints its ground, builds a house with a door
and a flight of stairs, fills a pond, lays a bank of fog and a road, stamps a
rock into it, grows trees from a material's scatter, reads it all back, plays
it and exports it. Every change is a `tl_command` (the editor sends the same
commands) and one step on the project's undo line; every read is
`tl_content_query target="voxels"`.

The steps below are the exact calls, in order. The engine's own test sends
them as they are written here against a real backend, so they work as shown;
look up any op or component in `tl_docs` (`op.createVoxelWorld`,
`component.voxelStructure`, `tool.tl_content_query`, …) for everything it takes.

## Before you start

- A project open in the backend and its folder holding two models:
  `assets/props/rock.glb` (a rock) and `assets/props/tree.glb` (a tree).
  Any model will do; the names are what the steps below call them.
- Values written `$…` are yours to fill in:
  - `$revision`: the project's revision now (`tl_inspect {target: "project"}`
    answers it; each `tl_command` that is not a voxel world op needs it, and
    every change moves it);
  - `$sceneId`: the scene the world goes in (the start scene's id, from the
    same answer);
  - `$asset:<file>`: the asset id the import gave that file
    (`tl_content_query {target: "assets"}` lists them with their files);
  - `$playSessionId`: what `tl_play_start` answered;
  - `$projectId`: the project's id.
- Positions are metres in the scene; brush points and sizes in
  `editVoxels` are cells (0.5 m): cell `n` spans `n × 0.5` to `(n + 1) × 0.5` m.

## 1. Materials

A voxel holds a material by its voxel id. Give the project its materials
first: two grounds (terrain), two building materials (construction), a liquid
and a gas. The ids are given here so the steps below can name them; a
`setMaterial` that leaves `voxel.id` out gets the smallest free one, named in
its answer (`change.next.voxel.id`).

```json tl_command material-turf
{"op": "setMaterial", "expectedRevision": "$revision", "args": {"material": {"materialId": "turf", "name": "Turf", "shader": "standard", "params": {"color": "#52733a"}, "textures": {}, "voxel": {"id": 1, "use": "terrain"}}}}
```

```json tl_command material-gravel
{"op": "setMaterial", "expectedRevision": "$revision", "args": {"material": {"materialId": "gravel", "name": "Gravel", "shader": "standard", "params": {"color": "#8c857a"}, "textures": {}, "voxel": {"id": 2, "use": "terrain"}}}}
```

```json tl_command material-stone
{"op": "setMaterial", "expectedRevision": "$revision", "args": {"material": {"materialId": "stone", "name": "Stone", "shader": "standard", "params": {"color": "#999a9e"}, "textures": {}, "voxel": {"id": 3, "use": "construction"}}}}
```

```json tl_command material-plank
{"op": "setMaterial", "expectedRevision": "$revision", "args": {"material": {"materialId": "plank", "name": "Plank", "shader": "standard", "params": {"color": "#805c38"}, "textures": {}, "voxel": {"id": 4, "use": "construction"}}}}
```

```json tl_command material-water
{"op": "setMaterial", "expectedRevision": "$revision", "args": {"material": {"materialId": "pond-water", "name": "Pond water", "shader": "standard", "params": {"color": "#335966"}, "textures": {}, "voxel": {"id": 5, "use": "liquid"}}}}
```

```json tl_command material-mist
{"op": "setMaterial", "expectedRevision": "$revision", "args": {"material": {"materialId": "mist", "name": "Mist", "shader": "standard", "params": {"color": "#d9dee6"}, "textures": {}, "voxel": {"id": 6, "use": "gas"}}}}
```

## 2. Create the world and put it in the scene

`createVoxelWorld` makes the folder `voxels/vale/`: here flat turf with its
top at 0 m over 128 × 128 m (an empty world is `start: {kind: "empty"}`). It
is a voxel world op: no `expectedRevision`. A `voxelWorld` component on an
object of the scene draws the world there, in the editor, in Play and in an
export.

```json tl_command create-world
{"op": "createVoxelWorld", "args": {"world": "vale", "start": {"kind": "flat", "height": 0, "material": 1, "min": [-64, -64], "max": [64, 64]}}}
```

```json tl_command world-object
{"op": "createEntity", "expectedRevision": "$revision", "args": {"sceneId": "$sceneId", "kind": "group", "name": "Vale", "components": {"voxelWorld": {"world": "vale"}}}}
```

## 3. Sculpt and paint

One `editVoxels` command is one brush stroke (`command`: the voxel edit
command, `tl_docs "op.editVoxels"`). A soft sphere adds a low hill north of
the middle; a paint lays gravel over its top without changing its shape (a
paint names no role, so each cell keeps its own).

```json tl_command sculpt-hill
{"op": "editVoxels", "args": {"world": "vale", "command": {"v": 3, "grid": 0, "kind": "brush", "shape": "sphere", "size": [12, 12, 12], "points": [0, -6, 70], "mode": "add", "voxel": {"material": 1, "role": 1, "wetness": 0}, "smooth": true}}}
```

```json tl_command paint-hilltop
{"op": "editVoxels", "args": {"world": "vale", "command": {"v": 3, "grid": 0, "kind": "brush", "shape": "sphere", "size": [6, 6, 6], "points": [0, 4, 70], "mode": "paint", "voxel": {"material": 2, "wetness": 0}, "smooth": false}}}
```

## 4. A house with a door and a flight of stairs

A structure is a `voxelStructure` component on an object of the world's
scene: its footprint (cells of its own grid, the object's position its cell
0), storeys, roof and materials; an opening is cut where it says; a flight of
stairs climbs from the storey `from`, its foot at `at`. The backend writes its
voxels into a grid of its own, in the same undo step. A new structure's
footprint is moved so cell 0 is the corner of all it writes (here by the
roof's 1-cell overhang: stored from (1, 1)); count openings from the stored
definition ([structures](structures.md#the-voxelstructure-component)).

```json tl_command house
{"op": "createEntity", "expectedRevision": "$revision", "args": {"sceneId": "$sceneId", "kind": "group", "name": "House", "transform": {"position": [20, 0, 20]}, "components": {"voxelStructure": {"world": "vale", "footprint": [{"id": "main", "points": [[0, 0], [16, 0], [16, 12], [0, 12]]}], "storeys": 2, "storeyHeight": 6, "foundationDepth": 2, "roof": {"shape": "gable", "overhang": 1, "axis": "x"}, "materials": {"wall": 3, "floor": 4, "roof": 4, "foundation": 3, "stair": 4}, "openings": [{"id": "door", "polygon": "main", "edge": 0, "storey": 0, "at": 6, "width": 2, "height": 4, "sill": 0}], "stairs": [{"id": "flight", "polygon": "main", "from": 0, "at": [1, 2], "facing": "+z"}]}}}}
```

## 5. A pond

Dig a hollow, then put a `waterBody` in it: its object's position is the
seed, `level` the water's surface in metres. The water fills the open cells
joined to the seed under the level, within its reach, and follows later
edits of the ground there.

```json tl_command dig-hollow
{"op": "editVoxels", "args": {"world": "vale", "command": {"v": 3, "grid": 0, "kind": "brush", "shape": "sphere", "size": [8, 8, 8], "points": [-60, 0, 60], "mode": "dig", "smooth": false}}}
```

```json tl_command pond
{"op": "createEntity", "expectedRevision": "$revision", "args": {"sceneId": "$sceneId", "kind": "group", "name": "Pond", "transform": {"position": [-29.75, -2.25, 30.25]}, "components": {"waterBody": {"world": "vale", "level": -1, "material": 5, "reach": 10}}}}
```

## 6. A bank of fog

A `fogBody` fills the open cells of a box with a gas (its object's position
the box's bottom middle), thinning over `fade` metres toward its sides and
top.

```json tl_command fog
{"op": "createEntity", "expectedRevision": "$revision", "args": {"sceneId": "$sceneId", "kind": "group", "name": "Morning mist", "transform": {"position": [0, 0, -30]}, "components": {"fogBody": {"world": "vale", "size": [20, 3, 20], "material": 6, "density": 8, "fade": 1}}}}
```

## 7. A road

A spline with a `voxels` section writes a road into the world along its
curve: a surface of one material, a bed under it, shoulders cut and filled
to the ground, the air above it cleared.

```json tl_command road
{"op": "createEntity", "expectedRevision": "$revision", "args": {"sceneId": "$sceneId", "kind": "group", "name": "Road", "components": {"spline": {"points": [{"at": [-50, 0, -8]}, {"at": [0, 0, -12]}, {"at": [50, 0, -8]}], "width": 4, "voxels": {"kind": "road", "material": 2, "bed": {"material": 3, "depth": 1}, "shoulder": {"width": 1, "slope": 1}, "clear": 3}}}}}
```

## 8. A stamped rock

Import the models of the game folder, then place the rock as a static model:
a static model is stamped into the world's prop overlay (the first stamp
makes its two materials), so the voxels know a rock stands there (light, the
walk, plants keep off it) without the rock being voxels itself.

```json tl_command import-models
{"op": "importAssets", "expectedRevision": "$revision", "args": {"folder": "assets/props"}}
```

```json tl_command rock
{"op": "createEntity", "expectedRevision": "$revision", "args": {"sceneId": "$sceneId", "kind": "model", "name": "Rock", "static": true, "transform": {"position": [36, 0, -40]}, "model": {"asset": {"assetId": "$asset:rock.glb"}}}}
```

## 9. Trees from a scatter

A scatter lists what grows on a material; a `large` species is placed by
the engine as a generated set (a list per 256 m tile, each plant stamped,
never a scene object), made again when the ground under it changes. Make the
scatter, then name it from the turf.

```json tl_command dressing
{"op": "setDressing", "expectedRevision": "$revision", "args": {"dressing": {"dressingFormat": 1, "dressingId": "woods", "name": "Woods", "species": [{"model": "$asset:tree.glb", "class": "large", "density": 0.02, "spacing": 6, "scale": [0.6, 1.4]}]}}}
```

```json tl_command turf-grows-woods
{"op": "setMaterial", "expectedRevision": "$revision", "args": {"material": {"materialId": "turf", "name": "Turf", "shader": "standard", "params": {"color": "#52733a"}, "textures": {}, "voxel": {"id": 1, "use": "terrain", "dressing": "woods"}}}}
```

The command answers before the trees: their tiles are made after it, as part of
its undo step. `tl_inspect target="project"` answers `followUps.plants.pending`
0 once they are all in (and `followUps.plants.reports`: the tiles made, a world
each); read the plants after that.

## 10. Read it back: `tl_content_query target="voxels"`

Without a world, `target="voxels"` lists the project's worlds (revision, the
box its region files span, its structure grids and where they stand, its far
cache, what the backend holds of it).

```json tl_content_query list-worlds
{"target": "voxels"}
```

Without a world, `heightmap` reads an image of the game folder as a
heightmap import reads it (its size and format; with `metresPerPixel`,
`origin` and `heights`, the extent and the heights it would write): check a
survey against its control points before [making a world from it](creating.md#make-a-world-from-a-heightmap).

With `world` and `points` (`[x, y, z]` metres, or `[x, z]` for the top), each
point answers the cell there (a structure's where it is not air, else the
world's, stamped props included: `roleName` `"prop"`) and the surface under it
with the fields a scatter's rules read: height, slope, material, role,
wetness, sky, the water standing on it, the gas over it, and with `distances`
the metres to another material and to anything built. Here: the house's
ground floor, the rock's middle, the pond, the hilltop and the road.

```json tl_content_query read-points
{"target": "voxels", "world": "vale", "points": [[24, 1.25, 24], [36, 1, -40], [-29.75, 30.25], [0, 35], [0, -12]], "distances": true}
```

`heights` reads the top surface on a grid of columns (at most 1,024 points);
`plants` the trees of the 256 m tiles asked, each with the key the plant
commands take (`plantsErase`, `plantsMove`); `roles` (`{"min": [x, y, z],
"max": [x, y, z]}`, metres) counts the world grid's cells in a box by role
name (`{"min", "max"` in cells, `"counts": {"barrier": …, "terrain": …}}`,
air left out, at most 16,777,216 cells): how a build checks the player
bounds it wrote ([Edits](edits.md#player-bounds-a-barrier-from-a-mask)).

`columns` (`{"min": [x, z], "max": [x, z], "step"}`, the step whole 0.5 m
cells) checks a whole box of a world in bulk: each column's top as the
`[x, z]` point read answers it, packed z then x into base64 little-endian
arrays: `height` (float32, NaN where nothing stands), `cell` (int16, the top
cell's row, −32768 none), `material` (uint16), `role`, `shape` and `over`
(uint8; `over` is the role of the cell over the top cell, a barrier or water
standing on the ground), `water` (float32, the water's top, NaN none), and
`damaged` (the columns meeting a region file that cannot be read, their
values none). It walks the box a 256 m region tile at a time. Over the
backend's HTTP command route (`POST /api/v1/projects/<project>/commands`,
`{"op": "queryVoxels", "projectId", "args": {"world", "columns"}}`) a read
takes up to 1,048,576 columns (a 512 m square at every cell; past it
`too_many_columns`); through `tl_content_query` at most 16,384, so a tool
result stays small.

```json tl_content_query read-heights
{"target": "voxels", "world": "vale", "heights": {"min": [-60, -60], "max": [60, 60], "step": 8}}
```

```json tl_content_query read-plants
{"target": "voxels", "world": "vale", "plants": {"tiles": [[-1, -1], [0, -1], [-1, 0], [0, 0]]}}
```

Rooms, portals and paths are not here: they are a running game's reads
(`ctx.voxels.regionAt`, `findPath`: [Script a voxel world](scripting.md)).

## 11. Play

`tl_play_start` plays the project as it stands (with no editor open the
backend opens its own headless one); watch it with `tl_game_observe` and
`tl_screenshot`, then stop it.

```json tl_play_start play
{"demo": false}
```

```json tl_play_stop stop
{"playSessionId": "$playSessionId"}
```

## 12. Export

An export is the owner's (an admin token): `POST
/api/v1/admin/projects/$projectId/export` writes a build that runs on its own
with the world's region files in it (the editor's File → Export does the same;
[Export a game](../../guides/export.md)).

```http export
POST /api/v1/admin/projects/$projectId/export
```

## Undo

Every step above is one step on the project's undo line: `tl_command {op:
"undo", expectedRevision}` takes back the newest (a stroke, a house, a
material), `redo` puts it back. Undoing the world's creation removes its
folder, once nothing made after it names it.

Next: [Limits and what is not built](limits.md).
