# Splines: roads, paths and rivers

A spline can write into a voxel world: a road or a path laid along its
curve on a bed, its shoulders cut and filled to the ground, or a river dug
along it and filled with a liquid. Move a point and the old course gives its
ground back. Part of the [voxel chapter](index.md).

## In the editor

The world editor's **Road** (R), **Path** (P) and **River** (V) start one:
pick the surface material (a river: the liquid) and drag on the ground from
where it starts to where its first stretch ends; the editor closes with the
new spline selected, to shape with its handles and set in the Inspector
([Splines](world-editor.md#splines) in the world editor). The Inspector's
spline section has named pickers and says how many cells it holds.

## The `spline` component's `voxels` section

- **Roads, paths and rivers along a spline.** A `spline` object with a
  `voxels` section (`kind`: `road`, `path` or `river`; `material`: the
  surface's voxel material, or a river's liquid; `bed`: what lies under a
  road and its depth, or a river's bed material and its depth, default
  1 m; `shoulder`: a `width` and a `slope`, how the sides are cut down or
  filled up to the ground; `clear`: metres of air above, a road through a
  hill) writes into the voxel world its scene's `voxelWorld` object names
  (a scene naming none or two is refused). The per-point widths are used,
  and a river's surface follows the curve's height; where a river runs
  into a water body's reach under its level it is written as the body's
  water at that level, so the two meet. The backend keeps what the spline
  replaced (`structures/<object id>.tlvo` in the world's folder, never
  exported): moving a point, changing a width or the section, or deleting
  the spline gives that ground back and writes the new course, one undo
  step with the edit; the Inspector's spline section has named pickers
  and says how many cells it holds. A cell dug, added or painted by hand
  since it was written is kept where the spline still writes there and the
  fit rule allows (a hole in a road stays when the road is widened), and
  left as it is (and reported, marked red in the view) where the spline no
  longer runs. Water bodies round a spline it writes follow in the same
  step.

## Splines in a layered world

In a world built as a [stack of layers](layers.md) the splines are its
**Splines** layer: each spline is written over the layers under it, as a
road is laid over ground, and the layers above it (a hand sculpt, a paint)
are laid over the road. No `.tlvo` record is kept and there are no misfits:
moving a point compiles the old and the new course again, so the old course
gives back what the layers under it hold, and a hand edit in a layer above
stays where it was. Move the Splines layer in the Layers panel to let a layer
win over the roads, or the roads over it. `rewriteSplines` has nothing to do
for such a world (it is never stale).

## Splines an older writer wrote: `rewriteSplines`

A spline is written again only when it changes, so a river (or road) in a
project made before the spline writer changed keeps the older writer's
cells until it is edited; the project is never rewritten when it opens.
When it opens, the Problems name each spline whose voxels differ from what
the writer writes for it now (`splines_need_rewriting`: an older writer
version, or ground beside it changed since), and `rewriteSplines {world}`
(MCP `tl_command`) writes every spline of that world again as a change of
it would: one undo step, hand edits kept by the fit rule, `no_change` when
none differs. Water bodies meeting a rewritten river are not followed by
it: a later edit of the body or the river writes them round it.

## The spline itself: points, a mesh and pieces along it

A **spline** is one generic curve component: points, each with an optional
tangent, width and roll. Besides writing into a voxel world it can make a
mesh and place models along itself, and scripts read any spline as a path.

- **The component** (`spline`; GameObject → Level → **Spline**, **Road**,
  **River**; MCP `setComponent "spline"`): `points: [{at: [x, y, z], tangent?,
  width?, roll?}]` (2 or more; metres from the object's position — only the
  position places a spline), `closed?`, `width?` (where a point names none;
  default 4 m). Each segment is a cubic Hermite curve through its points; a
  point without a tangent takes the smooth (Catmull-Rom) one. Width and roll
  go linearly from point to point; roll turns the cross-section about the
  curve, right side up (a banked road). Absent parts mean "not used".
- **Scene-view handles** (select the object): each point has a grip on the
  curve (drag across the ground), one above it (its height), one at its
  right edge (its width) and one where its tangent pulls (Alt+click takes
  the tangent off: smooth again); the small grips between points add a
  point on the curve; Alt+click on a point deletes it. Each drag is one
  command and one undo step (the mesh and the voxels follow in the same
  step). Snapping follows the translate grid.
- **A mesh along it** (`mesh: {kind?: surface|water, profile?, offset?,
  tiling?, step?, collision?, castShadow?, receiveShadow?, flow?, foam?}`):
  `surface` sweeps the `profile` (`[[across, up], …]`, across in half widths
  −1…1, up in metres; default a flat strip) along the curve every `step` m
  (default 1), `offset` m above the points (default 0.05); `water` is a flat
  surface with points across that carries its flow (UV1: `flow` m/s along
  the curve) and its foam (COLOR_0 red: 1 at the banks, fading over `foam`
  m in). The backend makes it, cut into pieces about 64 m long, each with
  coarser levels (the pieces' ends kept, so they meet at every level),
  stored as one blob the spline's `data` names and shipped with the game. A
  surface collides (`collision`, default on; water off). It wears the
  object's material for slot `spline` (Materials `{"spline": id}`); without
  one a plain grey surface or a see-through blue water.
- **Pieces along it** (`pieces: [{asset, spacing, start?, offset?: [across,
  up], yaw?, upright?, collide?, castShadow?}]`): a model every `spacing` m
  (fence sections, posts, wall segments), its +X along the curve, upright
  unless told; drawn as an instance set, each copy carrying its model's
  `_COL` colliders (`collide`, default on).
- **Rivers as a mesh**: the **River (spline water)** material template
  reads the flow, the foam and the **Scene depth** graph node: ripples move
  along the flow, foam gathers at the banks and in the shallows, and the
  water fades out where the ground comes up to it (soft shores).
- **Scripts** (`ctx.splines`): `length(id)`, `at(id, distance)` (position,
  tangent, right, up, width, roll), `nearest(id, position, {level?})`
  (distance along, position, offset) — the loaded splines as placed.
- `?splines=off` on a game page draws nothing splines make (to measure what
  it costs); the adapter's diagnostics carry `splines` (mesh pieces,
  triangles, copies, blobs read), the simulation's `splines` (colliders,
  splines whose data has not arrived, the last build).

A spline's `terrain` and `scatter` sections belonged to the heightfield
terrain, which is retired: a project that holds them keeps them as stored,
and they do nothing ([Migration](../migration.md#retired-level-systems)).
Every field:
[`spline`](../../reference/components-rendering-1.md#component-spline).

Next: [Props and plants](props-and-plants.md).
