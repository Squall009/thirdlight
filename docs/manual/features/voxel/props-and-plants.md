# Props and plants

Props are scene objects; a world takes them in without becoming a scene of
them. A static prop is **stamped** into the world's cells, so walkers go
round it, bodies rest on it and light stops at it; a large prop may also
just **block light**. Trees, bushes and rocks that grow by rule are the
**large plants** of a scatter: stamped the same way, but never scene
objects. Part of the [voxel chapter](index.md).

## Stamped props

An object marked **Static** whose model has a stamp (made once after the model's
import from its drawn parts and its `_COL` parts) is **stamped** into its scene's
voxel world: its cells are written as the world's *prop* cells (or, for an object
standing in a structure, into that structure's own grid), and the running world
reads them as follows, in Play, in an export and in the Scene view alike:

- **Drawn.** The model is drawn wherever its cells are not, and only there:
  near the camera and through the mesh rings (to about 192 m on a world baked to
  2 m), where the near surface and the level 1 and 2 meshes draw no face in a
  prop cell. Far off it keeps its model's last level of detail instead of
  vanishing at the model's own cull size, and a small model ends earlier, where
  its height is too small to see on the tier, thinning out by a dither over the
  last tenth of that distance. Past the mesh rings the model is cut and its
  cells are drawn by the far bricks in its two stamp materials' colours. Where
  its cells take over or give way as the rings move, the model thins out (or
  in) over a quarter of a second rather than swapping; while it thins it casts
  no shadow of its own. On a world baked to 0.5 m or 1 m (no mesh
  rings) the model is cut at the edge of the detail ring (its level-0 distance,
  about 45 m on the low tier) and the baked bricks draw its cells. The page
  query `?propCells=level0` draws the cut as it was before (models to the detail
  ring, cells in the mesh rings), to compare.
- **Collided** as rough boxes: each cell its collision parts touch is a whole
  cell, so a body rests on a rock's cells, up to a cell larger than its model.
  An object with a `collider` keeps its own body as well. To have bodies meet
  only that body (a deck, stairs or a railing that would turn into 0.5 m
  steps and walls), switch on **Stamped cells do not collide**
  (`stampNoCollide: true` on the model component, off by default): its cells
  are still drawn far, walked round, stop light and keep cover off, but its
  whole cells give no collision. The cells left out are the whole prop cells
  that meet its model's recorded bounds where it stands, turned or not, in the
  world's grid and in a structure's: another stamped object's cells inside
  those bounds pass too. With no recorded bounds (a piece of a model file) its
  cells collide, and Play warns once. Switched on for an object with no
  `collider`, bodies fall through it: Problems lists it
  (`stamp_pass_no_collider`) until it has one.
- **Walked round.** The walk graph (`ctx.voxels.findPath`, `reach`) treats whole
  prop cells as blocks: a path goes round a trunk, and in a house the house's own
  walk graph goes round a table standing in it.
- **Light.** A whole cell stops the light volume's rays and `ctx.voxels.raycast`
  with `stop: 'light'`; a partly covered cell (a sparse crown) lets light through
  by the share it leaves. A table in a house covers the house's light stamp into
  the world in the same way, and closes no room.
- **Ground cover** keeps off the ground under a whole prop cell (a trunk's foot,
  a rock) and grows under the partly covered cells of a crown, which close no sky.

A stamped object is not also a lit prop or a box ground cover keeps clear of:
its cells do both, so it is never counted twice, and **Affects lighting** does
nothing more for it. The model component's **Stamped** switch (`stamp: false`)
leaves an object out. Its model's two stamp materials are its asset's
`voxelStamp` (made on its first stamp when not set), set in the model's
**Stamp** section of the asset Inspector (the Project window → the model):
the material of its **whole cells** and of its **partial cells**, each a
ground or construction voxel material (one `setAssetOptions` each), or
**clear**, so the next stamp makes two plain ones from the model's colours.
The two it makes take the highest voxel material ids free (from 4095 down,
skipping any a world's cells hold), so they stay out of the low ids a project
numbers its own materials in.
Those colours are the model as the page draws it, each of its materials by
triangle count: the project material the asset's mapping gives the slot (its
colour × the mean of its `map`), else the texture asset its image was
extracted into (its mean × the file's factor; the file keeps only a one-texel
stand-in), else the file's own image and factor.
A scatter's large species are stamped the same way ([Large
species](scatter.md#large-species)).

## Props that block light

A model's **Affects lighting** (`affectsLighting`, on the
[model component](../../reference/components-rendering-1.md#component-model))
marks it as blocking light in a voxel world: its collider's shape (else the
box of its model) is stamped into the world's light coverage, never into
its cells and never into a save. Turn it on for large props (boulders,
trees, carts, tables), leave it off for small ones. A cell at least half
covered stops the light volume's rays (below), so a table shades the floor
under it and a cart holds back a lamp's bounce behind it; a prop that moves
(a door, a cart) is stamped again where it goes, and the light follows as it
does after an edit. A scene's props are stamped a few at a time over the
first steps after they arrive, so a large scene's light settles over a
second or two. Scripts read the result with `ctx.voxels.coverageAt`, and
`ctx.voxels.raycast` with `stop: 'light'` stops at it. The sun's and
lamps' shadows still come from the drawn props themselves.

## Large plants: `plantsMove`, `plantsErase`, `plantsRestore`, `plantsAdd`

A material's [scatter](scatter.md) may hold `large` species (a tree, a
bush, a boulder). The backend places their plants on the world's ground by
the scatter's rules and stamps each one into the world's cells, as a static
prop is stamped; it places them again where the ground, the scatters or the
props round them change, as part of the step of the command that changed
them. The command (a brush stroke too) answers at once and the trees arrive
over the next seconds; one undo takes the command and its trees back, and an
edit made before they arrive replaces them (`tl_inspect target="project"`
answers `followUps.plants.pending` 0 once they are all in). They
are kept by 256 m tile in the world's folder (`voxels/<world>/plants/`), never
as scene objects, so the Hierarchy does not list them: where they grow and
why is in [Large species](scatter.md#large-species).

A hand edit on a plant is kept through every later placement (one whose
plant the rules no longer grow is kept and reported, and stands again if the
ground is put back). In the editor the world editor's **Plants** rail picks,
moves, deletes, restores and adds them
([Plants](world-editor.md#plants)). Over MCP each is one voxel world op and
one undo step:

| Op | Arguments | What it does |
|---|---|---|
| [`plantsMove`](../../reference/ops-detail-a-r.md#op-plantsMove) | `{world, plant, at, yaw, scale}` | Moves a plant, turns it or sizes it; it stays on its ground. |
| [`plantsErase`](../../reference/ops-detail-a-r.md#op-plantsErase) | `{world, plant}` | Takes the plant out: it draws nothing; picked again where it stood, it can be restored. |
| [`plantsRestore`](../../reference/ops-detail-a-r.md#op-plantsRestore) | `{world, plant}` | A moved or erased plant back where its rules put it. |
| [`plantsAdd`](../../reference/ops-detail-a-r.md#op-plantsAdd) | `{world, dressing, species, at, yaw, scale}` | Adds a plant of a large species there. |
| [`plantsAdd`](../../reference/ops-detail-a-r.md#op-plantsAdd) | `{world, plants: [{dressing, species, at, yaw, scale}, …]}` | Adds many at once, for places another tool worked out: as many as one request holds (some 600), one undo step. |
| [`plantsAdd`](../../reference/ops-detail-a-r.md#op-plantsAdd) | `{world, file}` | The same list from a JSON file of the game folder: a whole forest in one undo step. |

A forest whose places a tool of your own worked out goes in by `file`: every
tree collides and is drawn like any other large plant, with no object or body
of its own. A ground material has to name the scatter; where only your own
places should grow, name it on a material you paint nowhere. A list naming a
species no material grows is refused. Some 20,000 trees took about two minutes
on a development machine, with the backend busy until it was done.

`plant` names a placed plant by its key, `<dressing>:<species>:<ix>,<iz>`,
or an added one by `+<n>`. `tl_content_query target="voxels"` with
`plants {tiles}` reads the plants of some tiles as the editor reads them
([Build a voxel world through MCP](agents.md)).

**Drawn** as models, by their levels of detail, wherever their cells are not
drawn (as a stamped prop's model is, above): to the mesh rings' end on a world
baked to 2 m, to the detail reach on one baked finer; beyond it their cells are
drawn. Far off a plant keeps its model's last level (its impostor, where the
species has an `impostorSize`) instead of vanishing at the model's own cull
size, and ends where it gets too small to see (its height against the quality
level's far error: at low a 1.5 m bush at about 117 m, a 5 m or a 20 m tree at
the mesh rings' end), thinning out by a dither over the last tenth of that
distance. Where its cells take over or give way as the rings move, the model
thins out (or in) over a quarter of a second rather than swapping. The
Scene view and Play read the plants a tile at a time, round where they look,
not the whole world at once.

Next: [Scatter](scatter.md).
