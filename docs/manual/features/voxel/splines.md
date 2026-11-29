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
  step. The heightfield `terrain` section of a spline works as before.

The spline's other fields (its points, widths, a mesh, the heightfield
`terrain` section):
[`spline`](../../reference/components-rendering-2.md#component-spline).

Next: [Props and plants](props-and-plants.md).
