# Structures, openings and stairs

A **structure** is a building that writes its own grid of a voxel world:
the same half-metre cells as the world's ground, in a frame of its own that
its object places and turns. You describe it (a footprint, storeys, a roof,
materials, doors and windows, flights of stairs) and the backend writes its
voxels; change a field and they are written again, your hand edits kept
where they still fit. Part of the [voxel chapter](index.md).

## Draw one in the editor

- **GameObject → Structure** with a voxel world object in the scene, then drag a
  rectangle on the ground: the release makes the building (one undo step).
  Esc leaves without one. With no voxel world object, or no voxel material
  for construction in the project, the editor says what is missing.
- Select the structure's object and press **Edit structure** to open its
  structure editor.

## The structure editor

The structure editor (select a structure object, **Edit structure**) has
four columns:

- **Shape**: corner and edge handles, the storey arrow, the turn knob,
  Extend for a wing, the structure's settings.
- **Hand edits**: dig, add and paint its own cells with the world editor's
  brush. Hand edits that a later change of the building no longer fits are
  listed (**list them**; a click shows the cell); undo brings them back. A
  hand edit that should follow its wall belongs in the definition (an
  opening). The same column fogs the building's rooms with its own fog:
  **Fog**, **Erase fog** and **Smooth fog** (the world editor's fog brush, a
  gas picked, a density) and **Fill** (click a room's floor, drag the level).
  World fog does not show inside a structure; this does, and it moves with
  the building ([Fog inside a structure](fog.md#fog-inside-a-structure)).
- **Openings**: a door or window size, a ghost on the wall under the
  pointer, a click places it; click to select, drag its handle along the
  wall, Delete. The selected opening's width, height and sill are typed in
  the column, its **prop** picked from the project's models that fit it
  ("none" leaves an open hole), and whether that prop is **glass**.
- **Stairs**: pick the storey a flight climbs from, then on that storey's
  floor drag from where the stairs start toward where they climb. The
  flight's foot is the cell pressed and it climbs the drag's longer way, a
  storey's height in steps of one cell (the drag's length only shows the
  way); its ghost is red where the building's checks refuse it (into a wall,
  out of its polygon, over another flight, from the top storey) and the
  reason is said, nothing sent. Click a flight to select it, drag it to move
  it by whole cells, Delete (or the list's delete) removes it.

Each change is one `setComponent` of the structure, one undo step; MCP sends
the same. The building shows as it is now round the camera; its look from far
away follows when you press **Done**, or **Update now** in the header
([The distant view](world-editor.md#the-distant-view)). When structures were written by an older building generator than
the engine's, the column offers **Regenerate all** (below).

## The `voxelStructure` component

All its fields:
[`voxelStructure`](../../reference/components-rendering-2.md#component-voxelStructure).
Every number is in cells of the structure's own grid (0.5 m), its object's
position its cell 0.

A new structure's definition is moved by whole cells when it is made, so its
grid's cell 0 on x and z is the corner of everything it writes (the roof's
overhang included); the object's position is not moved with it. A footprint
sent from (0, 0) with a 1-cell overhang is stored from (1, 1), and the
building stands half a metre further along x and z than the definition as
sent. Work out an opening's place (or anything else in cells) from the
definition the structure holds (the command's answer, or `tl_inspect`), not
from the one you sent. The editor's drawn buildings place their object to
allow for it.

- **`footprint`**: polygons `[{id, points: [[x, z], …]}]` with right-angled
  corners; a second polygon makes an L, a T or a wing.
- **`storeys`**, **`storeyHeight`** (cells a storey, its floor slab
  included: 6 is 3 m, a 2.5 m room under a floor) and **`foundationDepth`**
  (cells of foundation below the ground floor; the building leaves the
  ground alone: dig or fill the site).
- **`roof`**: `shape` (`flat`, `gable`, `hip`), `overhang` (cells past the
  walls) and `axis` (the way a gable's ridge runs).
- **`materials`**: one voxel material each for `wall`, `floor`, `roof`,
  `foundation` and `stair`; a material's kit draws it. A swap rewrites
  material ids only: painted cells keep their paint.
- **`openings`** and **`stairs`**: below.

Its object is a root object (or one in a folder) of the scene that holds its
world's `voxelWorld` object. Its transform is its grid's place: a position
and a turn about the vertical axis only (a tilt or a scale is refused);
moving or turning it rewrites no voxel. `createEntity` or `setComponent`
with the component makes one (the backend gives it the next free grid),
`pasteEntities` (Duplicate, Paste) gives a copy a grid of its own with the
same voxels and hand edits, and
`deleteEntity` empties its grid; each is one undo step with its voxels. The
answer adds the world's stroke under `voxels`: per structure the cells
written, the hand edits kept and absorbed, and the misfits (cells a hand
edit no longer fits, `{x, y, z, at}`).

**Hand edits over MCP** are `editVoxels` strokes whose `command.grid` is the
structure's grid ([Edits](edits.md#edits-editvoxels)); they are kept as the
structure's overrides.

## Openings: doors and windows

An opening `{id, polygon, edge, storey, at, width, height, sill, prop?}`
stands on an outside wall: edge `edge` of polygon `polygon` (from point k to
point k + 1), `at` cells from the edge's start toward its end (on an edge
that runs toward −x or −z the opening's cells run that way too), on storey
`storey`, `width` by `height` cells, `sill` cells over the storey's floor (0: a door). Its
cells have the opening role: open like air, the edge pieces round them cut
flush, and they separate rooms. A hole dug through a wall is not an opening.

- **`prop`**: the **id of a child object** of the structure that stands in
  the opening and has a
  [`voxelPortal`](../../reference/components-rendering-2.md#component-voxelPortal)
  (a door leaf, a window pane; its model is that object's), never a model's
  id. To add one over the API, `createEntity` the child (`parentId` the
  structure, placed in the opening, with a `voxelPortal`): an opening
  without a prop names a new portal child standing in it by itself, in the
  same step. A `prop` that names no such child is dropped: the opening is
  left an open hole and the command's answer carries a warning
  `{code: "opening_prop_dropped", entityId, openingId, prop, message}` in
  `warnings` (the rest of the command stands). The backend keeps the prop
  with its opening when the opening moves or the building changes.
- **Open and shut**: a prop with a
  [`voxelPortal`](../../reference/components-rendering-2.md#component-voxelPortal)
  component closes its opening while shut, exactly, whatever the prop's
  thickness, for what its **Stops** names: light, sight (rooms read the
  opening as closed) and walkers (a path through it is a path through a
  shut door, taken only when asked). A pane of glass stops walkers only.
  Open or shut is state, never voxels: a script flips `open` and a save
  keeps it. The editor's Scene view runs no portal state.
- A game reads rooms and their doors with
  [`regionAt` and `portalsOf`](scripting.md#regions-regionat).

## Stairs

A flight `{id, polygon, from, at: [x, z], facing}` stands in polygon
`polygon` and climbs from storey `from` to the next, its first step at the
cell `at`, climbing toward `facing` (`+x`, `-x`, `+z` or `-z`). It is two
cells wide and rises a storey's height in steps of one cell. The building's
checks refuse a flight into a wall, out of its polygon, over another flight
or from the top storey.

## A newer building generator: `regenerateStructures`

A structure remembers the building generator version that last wrote it.
When the engine's generator is newer, `regenerateStructures {}` (the
editor's **Regenerate all**) writes every such structure again with it, one
undo step (`no_change` when none is older). Its hand edits are kept where
they fit, as for any change.

## In a game and an export

- A script's `ctx.voxels` sees structures by one rule: a point lies in a
  structure where that structure's own cell there is not air, else in the
  world's own cells ([Script a voxel world](scripting.md)).
- Play places each structure where its object stood when the world opened:
  a structure made, moved or grown taller while Play runs shows when Play
  starts again; an edit of its cells shows at once.
- An export ships the voxels only, never the definition or the hand edits.
- Structures do not move while a game runs (a ship, a moving building):
  [not built](limits.md).

Next: [Water bodies](water.md).
