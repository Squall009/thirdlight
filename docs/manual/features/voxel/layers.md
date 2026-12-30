# Layers: a world built as a stack

A voxel world can be built as an ordered stack of **layers**, bottom to top: the
ground it started from, then sculpting, height and material paint, the roads
and rivers of its splines, and the stamped props on top. Order decides who
wins where two layers write: the higher one. The editor keeps the stack and
shows its result; an export ships only the result, plain voxels, so a game
never reads a layer. Part of the [voxel chapter](index.md).

## When a world becomes a stack

A world is its region files alone until its first layer command (adding a
layer in the editor's Layers panel, or `addVoxelLayer` over MCP). Then:

- its region files become the **base** layer (linked, not copied);
- what its splines, water bodies and fog bodies had written is taken out of
  the base, so the stack writes it again and a road moved later gives the
  ground back; a cell changed by hand on a road before is kept in the base
  and named in Problems (`layer_base_misfits`);
- it gets a **Hand edits** sculpt layer and a **Hand paint** paint layer,
  where hand edits land when no layer is chosen, a **Splines** layer when
  splines write it, and the **Props** row on top.

Nothing in the world looks different afterwards. The world's earlier strokes
can no longer be undone (they described the world before the stack).

## The kinds of layer

| Kind | What it holds | What it does | Edited by |
|---|---|---|---|
| Base | the world's first region files | the bottom of the stack | nothing: it is the world as it was when it became a stack |
| Sculpt | cells written, and cells dug to air | a written cell replaces what is under it, a dug cell makes it air | the Sculpt, Paint (cell paint), fog, Fill and Select tools |
| Height | per 0.5 m column: a raise or lower, and a flatten's target and weight | moves the ground's top surface up or down | the Sculpt tools with a height layer selected |
| Paint | per 0.5 m column: a material and a weight | gives the top surface's ground cells (to the layer's depth, 1 m by default) the material | the Paint tool with a paint layer selected |
| Heightmap | an image of the project, its placement, heights, material and bottom; the image's surface per 0.5 m column | in each column the image covers with data: ground of its material from its bottom up to the surface (the surface cell filled to its share, a soft slope), air above, as an import writes it | `importHeightmap` (a new image, placement, heights or material sets it again) |
| Biome | per 1 m column a biome of the project (a [biome](biomes.md) map) | gives the top surface's ground the material of its biome's first rule that holds, blended in patches at borders | `importBiomeMap`, the biome brush (`editLayer` `biome`), the biomes' own rules |
| City | the cells of a [city](cities.md)'s ground and buildings, made from its maps | in each column the maps cover, replaces the ground below from the city's lowest cell up, air included | `importCity` (the same folder imported again builds it anew) |
| Splines | nothing of its own | writes the scenes' roads, paths and rivers over the layers under it | the splines themselves (their points and Inspector) |
| Material groups | which materials are broken up with which others, in what percentages | gives the surface's cells of a grouped material one of its members, in patches, a metre deep; under the props row, over all else ([Material groups](material-groups.md)) | `setMaterialGroups` |
| Props | the stamped objects' overlay | composed over everything, always on top | the objects; off hides them in the editor only |

Height and paint layers act on a column's **top surface** only: under an
overhang that is the overhang, never the ground beneath it. A height layer
works in absolute height: lowering clears cells from the old top down to the
new height and leaves what is below (a target inside a cave leaves the cave's
floor as the top); raising fills air, water and fog with the top cell's
material, and stops under a built cell. A paint layer recolours ground (fill
role) cells; a wall top keeps its material. A biome layer gives each 1 m
column a biome: near a border of two biomes the columns mix in patches over
the layer's blend width (12 m by default, patches about 3 m), and each
biome's first rule that holds on the ground below the layer (its slope,
height, material, ...) picks the material of the top surface to the
biome's depth. Changing a biome's rules recompiles only the parts of the
world whose biome grids hold it ([Biomes](biomes.md)).

**Hand edits land only on manual layers** (sculpt, height, paint, stamp). A
generated layer (the base, a heightmap, the splines, the props row, a
biome layer, the material groups) changes only through its own sources: a stroke naming one is
refused with `layer_not_manual`.

**Masks.** A height, paint or heightmap layer may carry a mask: a weight per
0.5 m column, painted with the brush. A height result is blended by it (a
heightmap's surface goes that share of the way from the ground under it to the
image's); a paint is
kept where its weight wins a fixed per-column draw (a dither the shader's
material blend softens), so a half mask keeps about half the columns.

## The Layers panel

In the [world editor](world-editor.md), Sculpt, Paint, Fill and Select show
the **Layers** panel: the stack, top first, each row a kind's icon, its name
and an on/off switch.

- **Click a row** to select it as the brush's target (click again to let go).
  Each tool writes into the selected layer when the layer is of its kind:
  - Sculpt: a sculpt layer (cells added, dug, smoothed, flattened), or a
    height layer (Add raises the ground half a metre at the brush's middle a
    stroke, Dig lowers it, Smooth and Flatten as named);
  - Paint: a paint layer (its material; **Erase** takes paint away), or a
    sculpt layer (cell paint, for caves and walls; it keeps the wetness),
    or a biome layer (the **biome** picked under the list goes into the
    layer's map where the brush covers half a 1 m sample; a biome the
    layer has not named yet is added to it on the first stroke, its own
    undo step). A patch narrower than about twice the blend width mixes
    with the biome round it and shows only in part;
  - fog painting, fills and pastes: a sculpt layer.

  With nothing selected, a generated layer, or a layer of another kind, the
  stroke goes to the world's **Hand edits** layer. The line under the list
  says where the next stroke lands.
- **Mask** (a height, paint or biome layer selected): the Sculpt or Paint brush
  paints the layer's mask instead; Erase (or Sculpt's Dig) takes it away.
- **+ Sculpt, + Height, + Paint** add an empty layer over the selected one
  (or under the props row).
- **Double-click** a manual layer's name to rename it (Enter keeps it, Esc
  drops it).
- **Drag** a row onto another to put it just over that one, or step it with
  its arrows. The base stays at the bottom and the props row on top.
- **The switch** turns a layer off (the world shows without it; the base is
  always on). The props row off hides the stamped objects in the editor only.
- **The bin** deletes a manual layer (never the only sculpt layer). Undo
  brings it back as it was.

Every control is one command and one step on the project's undo line.

**A stroke under a higher layer.** When a stroke lands under a layer that
writes in the same place, the status line says so ("Clay lies over this
stroke and writes here: it may not show"): select the higher layer, move this
one up, or switch the other off. It is read at the grain each layer is kept
in (a 16 m chunk for sculpt layers, a 16 m column for height and paint, a
spline's box), so it may name a layer that writes near the stroke rather than
on it.

**Compile progress.** A change is shown by compiling the stack again where it
changed: a small one inside the command (up to 16 chunk columns of 16 m), a
larger one in batches after it, the ground round the camera first. While it
runs the panel's heading says how many regions are still compiling, and its
foot whether the ground round the camera is done. What follows the ground
goes in the same order: the large plants of the tiles each batch reaches,
then the far field (a few seconds' rebuild about every 256 chunk columns or
10 s, and once the compile is done), so a change over the whole world
reaches the plants and distance round the camera before the horizon.

## Over MCP

| Op | Does |
|---|---|
| [`addVoxelLayer`](../../reference/ops-detail-a-p.md#op-addVoxelLayer) `{world, kind, name?, below?}` | a manual layer under `below` (a layer's id) or under the props row; the world made a stack first |
| [`setVoxelLayer`](../../reference/ops-detail-p-w.md#op-setVoxelLayer) `{world, layer, on?, name?}` | renamed, switched on or off |
| [`moveVoxelLayer`](../../reference/ops-detail-a-p.md#op-moveVoxelLayer) `{world, layer, below?}` | moved under `below`, or to the top under the props row |
| [`deleteVoxelLayer`](../../reference/ops-detail-a-p.md#op-deleteVoxelLayer) `{world, layer}` | a manual layer taken out (its folder kept aside for the undo) |
| [`editVoxels`](../../reference/ops-detail-a-p.md#op-editVoxels) with `"v": 8, "layer": id` | a voxel stroke into a sculpt layer (no `layer`: the Hand edits) |
| [`editLayer`](../../reference/ops-detail-a-p.md#op-editLayer) `{world, command}` | a column stroke on a height or paint layer or a mask: `raise`, `lower`, `smooth`, `flatten`, `paint`, `erase`, `maskPaint`, `maskErase` |
| [`setMaterialGroups`](../../reference/ops-detail-p-w.md#op-setMaterialGroups) `{world, groups, seed?}` | the world's [material groups](material-groups.md), set whole; the world made a stack first |

A stroke's answer carries `layers`: the layer it landed on, the chunk columns
left to compile in batches (`queued`), and `over`, the layers above it that
write where it landed. The stack is read with `GET
/api/v1/projects/<project>/voxels/<world>/layers` (the layers bottom to top,
and `pending`: the chunk columns and regions still compiling, `ring` those
round the camera).

**Heightmaps.** `importHeightmap` into a layered world sets a heightmap layer:
the one `layer` names, else the stack's lowest heightmap layer, else a new one
just above the base. The image is read once into the layer's grids (its
surface per 0.5 m column, the same heights an import writes) and its digest
kept in the layer's settings; importing again (another image, placement,
heights or material) replaces them, and the compile writes the change under
every layer above it, so a dig in Hand edits stays a dig. One undo step takes
it back. A world made with `createVoxelWorld {start: {kind: 'heightmap', …}}`
is a stack from the start: an empty base, the heightmap layer, the Hand edits
layers and the props row, its compiled ground written at once by the import's
writer (the same cells the heightmap layer folds to). A world without layers
keeps today's import, written into its region files.

## What a game and an export see

A game reads the compiled world, as any world: `ctx.voxels` edits voxels,
never layers, and a running game refuses a command naming a `layer`. Play
waits only for the ground round the editor's camera to compile ("compiling
layers: N regions" in its progress). An export waits for the whole compile
and ships the compiled region files: no layer, cache or `compiled.json`.

## Files

A layered world's folder holds, beside `grid-0/` (the compiled result, which
every reader reads): `layers/<id>/` a folder a layer (a sculpt layer's
`r.*.vxr` and `d.*.vxr`, a height or paint layer's `c.<x>.<z>.vxc` and mask
`m.<x>.<z>.vxc`), and `compiled.json` (what each compiled region was made
from, so a clone knows it is current). The cache below the selected layer
(`cache/voxel-layers/`, at most 1 GiB a world) and deleted layers kept for
their undo (`cache/voxel-layer-trash/`) are the project cache's: never
committed, removed freely. The formats: the voxel format spec, §3.12.

Next: [The world editor](world-editor.md).
