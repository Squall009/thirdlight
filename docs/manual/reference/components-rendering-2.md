# Components: Rendering (part 2)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Rendering components. Fields list the stored keys; paths with `[]` are list items and `{}` map values.

<a id="component-fogBody"></a>
## fogBody — Fog body

A bank of fog as a box standing on the object: the editor writes its gas into the open cells inside the box, thinning toward its sides and top. Dig or build inside the box and the fog follows in the same undo step; it is never contained, so it never leaks.

- Category: Rendering
- Added: by a tool: The world editor’s Fill rail → Fog body (a drag on the ground lays the box), or createEntity / setComponent with the whole value
- On prefab objects: no
- Rule: A root object in the scene holding its world’s voxelWorld object; its position is the box’s bottom centre.
- Rule: The backend writes its gas voxels when it is made, changed, moved or deleted, and again after a ground edit or a structure written inside its box (ground, then buildings, then water, then fog); exports ship the voxels, never the definition.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `world` | string, id, 1–64 chars |  |  | **World.** The voxel world it fills (a voxelWorld object of this scene names it). (required; written by a tool; format id) |
| `size` | vec3 [w, h, d] |  | > 0, step 0.5, m | **Size.** The box’s width, height and depth in metres, axis-aligned on the world’s grid; it stands on the object’s position. (required) |
| `material` | int |  | 1 – 4095, step 1 | **Gas.** The gas's voxel material (its id, 1-4095). (required) |
| `density` | int |  | 1 – 15, step 1 | **Density.** The density inside the box, 1-15 (15: the material's full density). (required) |
| `fade` | number | `1` | ≥ 0, step 0.5, m | **Fade.** Metres over which the fog thins to none toward the box’s sides and top (0: a hard box). The bottom is not faded: fog lies on the ground. |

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
