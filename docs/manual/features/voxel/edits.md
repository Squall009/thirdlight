# Edits, undo, copy and paste

Every change to a world's files is a command: the editor's tools, the voxel
world page and an agent over MCP send the same ones, and each is one step of
the project's one undo line. A running game's own changes never reach the
files ([Script a voxel world](scripting.md)). Part of the
[voxel chapter](index.md).

## Edits: `editVoxels`

A world's files change through command ops, which the editor's pages
and MCP (`tl_command`) send alike:

- [`editVoxels`](../../reference/ops-detail-a-p.md#op-editVoxels)
  `{world, command}` applies one **stroke**: a brush drag (`brush`: a
  sphere, box or cylinder through one or more points, to `place`, `add`,
  `dig` or `paint`, or to `smooth` or `flatten` what is there), a box
  `fill`, a `stamp`, a `flood` (a liquid or a gas filled to a level), a
  `copy` of a box of cells to another place (below), or exact cells
  (`set`, `dig`). The command format:
  [`VoxelEditCommand`](../../reference/types-s-v.md#type-voxel-edit-command).
  **Positions here are cells (0.5 m), not metres.** A command names its
  format version: `"v": 4` for everything on this page (`"v": 3` for all
  but `copy`); `"v": 2` and `"v": 3` commands are read as before.
- [`importVoxels`](../../reference/ops-detail-a-p.md#op-importVoxels)
  `{world, file}` writes a whole level's finished blocks from one file
  ([below](#finished-blocks-from-a-file-importvoxels)).
- `writeKitTestScene` (below) writes the kit test scene as one stroke.
- **A layered world** ([Layers](layers.md)): a stroke lands on a layer, never
  on the compiled world grid. `"v": 8` adds `"layer"`, the id of a sculpt
  layer (absent: the world's Hand edits layer); a generated layer is refused
  `layer_not_manual`, a height or paint layer `layer_wrong_kind`. Height and
  paint layers and their masks take a column stroke,
  [`editLayer`](../../reference/ops-detail-a-p.md#op-editLayer); the layer ops
  (`addVoxelLayer`, `setVoxelLayer`, `moveVoxelLayer`, `deleteVoxelLayer`)
  change the stack. The answer's `layers` names the layer, the chunk columns
  left to compile after it (`queued`) and the layers over it that write where
  it landed (`over`). No stroke cap by chunks binds a column stroke (its undo
  is the column tiles it changed).

An answer gives the world's new `revision` and the one `before` the change
(a layered world's stroke moves it by more than one), the `cells` changed, the
changed `chunks`, the `box` of cells it can have touched, the rewritten
region files, how many of the world's edits can be undone and redone
(`undoable`, `redoable`) and the `stroke` it made; the
connected editor gets the same as a `voxelsChanged` event. A Play the
editor runs hears it too when it streams that world: the editor passes the
change on, and Play reads the changed chunks (and the changed large-plant
tiles) again, as the Scene view does, so an edit made in the editor or by an
agent shows in the running game within a moment, and a save the game makes
after it names the world's files as they are then. A structure placed, moved
or grown taller while Play runs shows when Play starts again. Over MCP, a dig
of a 1 m ball at cell (0, 4, 0):

```json
{"op": "editVoxels", "args": {"world": "slice", "command":
  {"v": 2, "grid": 0, "kind": "brush", "shape": "sphere", "size": [2, 2, 2],
   "points": [0, 4, 0], "mode": "dig", "smooth": false}}}
```

- **Flood: a liquid or a gas to a level.** `{"v": 3, "grid": 0, "kind":
  "flood", "seed": [x, y, z], "level": …, "value": {"material": …,
  "role": …}, "reach": …}` fills the open cells joined to the seed cell
  under `level` (a height in cells) with the value: a liquid (role 2: full
  cells, the top row filled to the level) or a gas (role 10: fog, at full
  density). With `"fade"` (metres, a gas only) the fog is at full density
  that far under the level and thins in a straight line to nothing at the
  level, so its top is soft. `reach` (cells) is how far the fill may run
  from the seed: sideways from its column, and downward in rows.
  - **It never spills.** A fill that would run past its reach or the
    world's edge is refused with `flood_leaks` and writes nothing; the
    error's `leaks` lists where, in metres (a place per 16 m of ground:
    `{at, kind: "reach" | "world", cells}`), the way a water body's leaks
    are told. Close the gap, lower the level or widen the reach, and send
    it again. `flood_blocked`: the seed cell is in ground, in a built
    cell or in another liquid.
  - **Air drains.** `"value": {"material": 0, "role": 0}` empties every
    liquid and gas cell the same walk reaches: the same seed and level
    take a flood back (and so does undo).
  - Water runs through fog and takes its cells; fog lies on water; one
    fog does not flow through another.
  - **A flood follows nothing.** Its cells are ordinary voxels: dig the
    bank back later and the water stays where it was. For a lake whose
    shore follows the ground, make a [water body](water.md). A flood of fog
    over a lake leaves the lake as it is; a drain of a water body's water
    is filled again by the body in the same stroke.
- **Smooth and flatten** are brush modes (`"v": 3`, no `voxel`):
  `"mode": "smooth"` relaxes the ground's surface under the brush toward
  the mean of the ground round each column; `"mode": "flatten", "height":
  …` moves it toward a level plane at that height (in cells).
  `"smooth": true` on the brush gives a soft rim (the pull falls off
  toward the edge); `false` moves everything under the brush the whole
  way. The surface moves only inside the brush's own rows, new ground
  takes the material of the ground it rises from, and built cells (walls,
  floors, roofs, stairs) and the ground under them are left alone.
  `smooth` with a `voxel` naming a gas (`{"material": …, "role": 10,
  "wetness": 0}`) blurs that fog's density instead and touches nothing
  else. From `"v": 6` both take a `"strength"` (0 … 1, absent 1): the share
  of the way to the target each column moves where the brush is whole (0
  moves nothing and is refused `no_change`, as any stroke that changes no
  voxel).
- **Paint that keeps roles.** A `paint` whose `voxel` leaves `role` out
  (`{"material": …, "wetness": …}`, `"v": 3`) changes material and wetness
  and leaves every cell's role and shape: a brush over a wall's top and
  the roof beside it repaints both and each stays what it is. With a
  `role`, a paint writes that one role into every cell it covers.
- **Paint leaves liquids and gases.** From `"v": 7` a `paint` (brush, fill
  or stamp) leaves liquid and gas cells as they are, so a band painted
  over a room's whole box keeps its fog and a lake its water. `"only"`
  (1 … 64 material ids) paints just the cells of those materials, a
  liquid or a gas named there too: `{"mode": "paint", "only": [193],
  …}` repaints one wall material and nothing beside it. Before `"v": 7`
  a paint changes every cell that is not air, as it always did.
- **A fill's mask.** From `"v": 9` a `fill` takes `"mask"`: the columns of
  its box it writes, each from the box's bottom row to its top (a 1-bit
  raster between two heights). `{"runs": [unset, set, unset, …]}` gives run
  lengths over the box's columns row by row (x fastest, then along +z; the
  first run is the unset one, 0 when the first column is set; they add up
  to the box's columns). `{"polygon": [x, z, x, z, …]}` gives corners in
  **metres** (at least three): a column whose centre lies inside is written
  (even-odd, so an outline that crosses back over itself leaves a hole).
  `{"image": "maps/bounds.png"}` names a file of the game folder (the
  heightmap readers': PNG of 1, 8 or 16 bits, TIFF, …), one pixel a column
  from the box's min corner (pixel (i, j) is column (min x + i, min z + j),
  rows top first along +z): its size must be the box's columns, and a pixel
  above half its range is set. The backend reads it into runs before the
  stroke runs; an image it cannot read, or of another size, is refused with
  `invalid_args` at `/args/command/mask/image`. Any mode masks alike, and
  a masked stroke lands where any stroke does (a layered world's Hand edits
  layer), one undo step.
- **What follows a stroke.** A [water body](water.md) whose reach a stroke
  meets writes its water again in the same step, and a [fog body](fog.md)
  whose box it meets its fog; a [spline](splines.md) that writes voxels
  keeps a cell dug, added or painted on it by hand where it still writes
  there. A stroke on a structure's own cells names
  its grid in `grid` ([Structures](structures.md)).

- **The world's revision.** A world keeps its own revision, apart from
  the project's: `expectedRevision` is optional on a voxel op, and when
  given it is the world's (a stale one is refused with `revision_conflict`
  and the world's `currentRevision`, as a project op is).
- **Refusals:** `no_change` (the stroke changed no cell), `outside_world`
  (it reaches past the world's bounds), `over_budget` (one stroke too large
  to undo, about 64 MiB of undo; a flood counts its whole reach, so about
  60 m of it at most), `flood_leaks` and `flood_blocked` (above),
  `revision_conflict`, `world_not_found`,
  and `invalid_args` naming the bad field. A request id sent again answers
  once and applies nothing.

## Player bounds: a barrier from a mask

The `barrier` role (12) marks where players may not go: nothing draws its
cells, near or far, and light, the open regions and the coarser levels read
them as air, but walkers (the walk graph, `ctx.voxels.findPath`, a character
controller) and bodies stop at them at any shape. Plants still grow on the
ground under them. A cell holds one value, so water and fog do not enter a
barrier cell: start a fence above the water, or leave the water's columns
out of the mask. Write bounds with a fill in `place` mode and a mask, from
the lowest row they cover to the highest, as one undo step:

```json
{"op": "editVoxels", "args": {"world": "slice", "command":
  {"v": 9, "grid": 0, "kind": "fill", "min": [0, 0, 0], "max": [511, 5, 703],
   "mode": "place", "voxel": {"material": 1, "role": 12, "wetness": 0},
   "mask": {"image": "maps/blocked.png"}}}}
```

The material is any material id; it is never drawn. A `dig` with the same
mask takes them away again (and everything else in those cells). Count them
back with `queryVoxels {world, roles: {min, max}}`
([Read a world](agents.md)); the editor shows them in the world editor
([Barriers](map-and-views.md)), never in Play or an export, which ship
them as cells that only stop walkers and bodies.

## Copy and paste: a box of cells

`{"v": 4, "grid": 0, "kind": "copy",
"min": [x, y, z], "max": [x, y, z], "to": [x, y, z]}` copies the cells of
the box from `min` to `max` (both included) so that the box's min corner
lands on `to`, in the same grid (`grid`: the world's 0, or a structure's
own; never from one grid or world to another). Options: `"turn": 1`, `2`
or `3` quarter turns about up (counter-clockwise seen from above: a cell
at (x, z) of a box W cells along x lands at (z, W − 1 − x), and the box's
x and z sizes swap), `"mirror": "x"` or `"z"` (across the turned box's
middle), `"move": true` (the cells left behind become air: a move), and
`"skipAir": true` (the box's air writes nothing, so what stands there
stays). Every cell of the box is read before any is written, so a move
by a few cells onto its own box is exact. It copies the world's own
cells: a stamped prop's cells belong to its object and large plants to
their scatter, so neither is copied; a water or fog body the copy
reaches follows it in the same step. Nothing is kept between commands:
to paste again, send the box again. A copy counts the chunks of both
boxes against the one-stroke bound (`over_budget`), however far apart
they are. In the editor this is the world editor's
[Select rail](world-editor.md#select-copy-and-paste).

## Finished blocks from a file: `importVoxels`

A level a tool of your own makes (a city, a dungeon) is thousands of strokes
through `editVoxels`. `importVoxels {world, file}` writes it all at once: the
tool puts the finished blocks in one file inside the game folder, and `file`
is its path from there. One undo step puts the world back.

The file is rows of ten 16-bit whole numbers, lowest byte first (20 bytes a
row). The first row is the header, every other row one box of cells:

| Row | Holds |
|---|---|
| Header | The 12 letters `TLVOXELBOXES`, then two 32-bit numbers, lowest byte first: the version (1) and the number of boxes. |
| Box | Its lowest cell's x, y, z; its highest cell's x, y, z (part of the box); then the material's voxel id, role, shape and wetness. |

- Positions are cells of 0.5 m, not meters, and may be negative.
- Later boxes go over earlier ones. Cells no box covers stay as they are.
- A box whose last four numbers are 0 is air: a doorway, a tunnel.
- In a layered world the blocks go into the Hand edits layer, or the sculpt
  layer `layer` names.
- It is refused while a Play reads the world, and when a box or material is
  wrong: nothing is written then, and the message names the box.

```js
const boxes = [
  // x0 y0 z0  x1 y1 z1  material role shape wetness
  [0, 0, 0, 39, 9, 39, 3, 0, 0, 0], // a block of 20 x 5 x 20 m
  [18, 0, 0, 21, 4, 0, 0, 0, 0, 0], // its doorway
];
const file = Buffer.alloc(20 * (boxes.length + 1));
file.write('TLVOXELBOXES', 0, 'latin1');
file.writeUInt32LE(1, 12);
file.writeUInt32LE(boxes.length, 16);
boxes.forEach((box, i) => box.forEach((n, k) => {
  const at = 20 * (i + 1) + 2 * k;
  if (k < 6) file.writeInt16LE(n, at);
  else file.writeUInt16LE(n, at);
}));
```

## One undo for scene and voxels

The project has one undo line: every scene edit and every voxel stroke, in
the order they were made. `undo` and `redo` (Edit → Undo / Redo, Ctrl+Z,
Ctrl+Shift+Z or Ctrl+Y in the editor; `tl_command` `undo` / `redo` with the
project's `expectedRevision` over MCP) step its newest edit, whichever kind
it is: move an object, dig, move it again, and three undos take back the
second move, the dig and the first move; three redos do them again in
order.

- **Redo is exact.** An undo keeps the voxels it took away; a redo writes
  those back (no brush is run again). A stroke's undo and redo are each a
  new revision of the world and rebuild what an edit would (meshes,
  collision, far cache).
- **A new edit of either kind ends the redo of both** (one line, the usual
  rule).
- **The answer** of a stroke's step is `{ok, op, revision (the project's,
  unchanged), voxels: the world's answer}`; a scene step answers as before.
- **Whose line.** The line is the backend's, for the project, shared by
  every client (the editor, other tabs, MCP agents), as the project
  history always was; a reconnecting editor reads its depths. It lives in
  the backend process: after a backend restart nothing is undoable, as
  before. An undo pressed before the editor has seen another client's
  scene edit is refused; another client's stroke does not move the
  project's revision, so it is undone like your own.
- **Strokes that are gone are skipped, never a wall.** A world whose files
  changed on disk (a checkout: it is read again and its undo records
  dropped), a world closed with its project or deleted, or a stroke whose
  record is lost, no longer holds its strokes: the next undo leaves them
  out, says so (`skipped`, each with the reason; the editor's status bar and
  the Problems list show it) and steps the next edit. A project history
  started afresh (an external change taken in) keeps the strokes on the
  line.
- **Memory.** Undo and redo records share the world's undo budget (64 MiB
  in memory per open world, the rest spilled to the project's cache
  folder); no count of steps.
- **Layers on the line.** A layered world's strokes, column strokes and layer
  ops are steps of the same line; an undo writes the layer's files back and
  the compile follows (a deleted layer's folder comes back from the project
  cache, where it was kept).
- Edits made this way change the authored world; a running game's changes
  never reach the files.

Next: [Exports and saves](exports.md).
