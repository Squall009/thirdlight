# Create a world

A world is a folder of the project, `voxels/<world>/`, made by one command;
a scene shows it, streams it and lets a game play in it once one of its
objects carries a `voxelWorld` component naming it. Part of the
[voxel chapter](index.md).

<a id="make-a-world-from-a-heightmap"></a>
## Make a world from a heightmap: `importHeightmap`

A large world starts from a heightmap: a greyscale image whose pixels are
heights, from a survey (a GeoTIFF), a terrain tool or a painting. Import it
first, then sculpt, paint, build and dress on it. The ground is natural
ground (the terrain role), so it is drawn soft, its surface cells filled to
the share under the surface: slopes between samples are smooth, not steps.

1. **Put the image in the game folder** (the folder of `thirdlight.json`,
   where every asset path points), for example `maps/valley.tif`: the
   project window's upload, or MCP `tl_content_upload {dataBase64,
   writeTo}`, writes it there. `image` is its path from the game folder; a
   file in the project's own folder (`thirdlight/`) is not read. The readers take PNG (8 or 16 bit), TIFF and GeoTIFF (integer
   or float samples), JPEG, WebP, BMP, PGM, PFM, EXR, and raw 16-bit `.r16`
   / `.raw` (little-endian, with its width and height). A pixel's first
   channel is its sample. Any other file is refused, its format named
   (`heightmap_unreadable`). Prefer 16-bit or float: 8-bit gives 256 steps
   between black and white.
2. **Select the scene's voxel world object** and open **Import heightmap…**
   in its Inspector section. Choose *A new world* (a name) or *This world*
   (written over the world the object names).
3. **Say where it lies and how high it is**:
   - **Metres / pixel**: what one pixel covers on x and z (a 1 m survey: 1).
   - **Heights**: *Black and white* in metres (black is a sample of 0, white
     the format's largest: 255, 65 535, or 1.0 of a float image), or
     *Metres per unit* with an offset (a GeoTIFF in metres: 1 and 0; a
     16-bit PNG in centimetres: 0.01).
   - **Origin**: where the image's first pixel's outer corner lies (metres);
     its columns run along +x, its rows (top row first) along +z.
   - **No data**: a sample value whose columns are left as they are (empty:
     the file's own, a GeoTIFF's no-data tag; `none`: no such value).
   - **Material**: a voxel material whose use is terrain.
4. **Read the preview**: the image's size, the ground it will cover (x and z
   from … to, in metres) and its lowest and highest heights. Check them
   against the survey's control points before you send it.
5. **Create** (or **Import**). It is one undo step. A new world is pointed
   at by the object at once; its far cache is built after it.

How it is written: a pixel's centre stands at origin + ((i + ½), (j + ½)) ×
metres per pixel; a column between pixel centres takes the bilinear mix of
the four round it (heights snapped to 1/4096 m). The ground reaches from two
chunks under the lowest surface up to the surface; above it, in the
columns the image covers, everything is cleared to air (an import replaces
the ground of those columns; columns outside the image or under no-data
pixels keep what they held). The ground is made in tiles of 256 m, several side by
side: one on each core but one, as many as an eighth of the memory holds at
360 MiB each, eight at most. Only the image rows of the tiles in hand are
kept, so a 4 km map takes little more memory than one of 1 km; PNG, JPEG,
WebP, ASCII PGM and EXR are decoded whole first (up to 8192 × 8192 pixels;
use TIFF, PGM, PFM or raw for larger). An import's answer, its undo and redo and the editor's
`voxelsChanged` name the box written and the region files, never its chunks
(`chunks` is empty and `reread` is `"box"`: an 8 km map writes millions of
chunks): an editor reads again the chunks it holds in the box and the far
nodes over it once the far cache is built again. An import closes the world
in the backend: strokes made on it before are skipped (and named) at the
next undo, as after a rename; its undo puts every region file back as it
was. Whoever asks for the world while its files are written (an editor, a
tool, a command) waits for them and never meets one half written; other
worlds and other projects go on meanwhile, answered as at any time. An
import that fails, or that the backend's stop cuts off, leaves the world as
it was, and a new world's folder is taken away again. An undo of an import,
or another import, sent while the far cache still follows the last one stops
that work and does not wait for it: the far cache is then built for the
ground as it is now (done about 23 s after the undo at 512 × 512 m on four
cores, later over more ground), and an open editor keeps the far field it
shows until then. Water and fog bodies are not written
again by an import: an edit near them, or setting them again, does.

**A world made from a heightmap is a stack** ([Layers](layers.md)): an empty
base, a heightmap layer holding the image, the Hand edits layers and the props
row. Importing into a stack sets its heightmap layer (the one `layer` names,
else the lowest, else a new one above the base), never the compiled grid, and
the stack compiles over it (the ground round the camera first), so the
sculpting, paint and roads in the layers above stay on the new ground; import
again to change the image, placement, heights or material. Its undo sets the
layer back and compiles again. A world without layers takes the import into
its region files, as before.

**Materials by column, in the same import** (MCP and HTTP; the form does not
offer it): `materials: {image, depth?}` beside the heights is a second image of
the game folder, of the heights' pixel size and placement, each sample a
voxel material id whose use is terrain (0: the import's `material`). It is
read losslessly as integers (PNG 8 or 16 bit, integer TIFF, BMP, PGM, raw
16-bit with the heights' `size`); a JPEG, WebP or float image is refused
(`materials_unreadable`), one of another size `materials_size`. A column
takes the pixel nearest its centre (never a mix): that material fills its
surface cell (a partial one too) and the cells under it down to `depth`
metres (default 4, 0.5 … 32 in 0.5 m steps), the import's `material` below.
One pass reads every value before anything is written; an id no material
has (`material_not_found`) or one that is not terrain
(`material_not_terrain`) is refused naming the value. No-data columns keep
their cells; undo and redo are as any import's. The answer's `materials`
counts the columns each id took (`{"7": 512, "6": 512}`). A stack compiles
its heightmap layer in one material, so a materials image goes into a world
that is no stack: a layered world or a `layers` start refuses it
(`materials_layered`), and a heightmap start given one makes a world without
layers, the same cells an import into an empty world writes.

**One import makes a whole world.** Give the form a **Biome map** too (a
colour image placed as the heightmap is, a colour table naming a
[biome](biomes.md) a colour, a tolerance) and the one import makes the
heights, the biomes and, through the biomes' rules, the ground's materials;
each material then grows its scatter. The new world's stack is `[base,
heightmap, biomes, Hand edits, Hand paint, props]`: the heights are written
at once, the biomes' ground is compiled when the world opens, round the
camera first. The answer reports the map's colours (each row's pixels, those
taken within the tolerance, the colours no row took). Into an existing world
the form sends `importHeightmap`, then `importBiomeMap`. Over MCP:
`createVoxelWorld {world, start: {kind: "layers", heightmap: {…}, biomes:
{image, colours, tolerance?}}}` ([Biomes](biomes.md#one-import-makes-a-world)).

Over MCP: `{"op": "createVoxelWorld", "args": {"world": "valley", "start":
{"kind": "heightmap", "image": "maps/valley.tif", "metresPerPixel": 1,
"heights": {"metresPerUnit": 1}, "origin": [-2048, -2048], "material": 1}}}`,
or `{"op": "importHeightmap", "args": {"world": "valley", "image": …}}` with
the same fields (all of them: [`importHeightmap`](../../reference/ops-detail-a-r.md#op-importHeightmap)).
Read an image first as the import reads it: `queryVoxels {heightmap: {image,
metresPerPixel?, origin?, heights?}}` answers its size and format, and with
the placement the extent and heights it would write.

A whole city, streets and tall buildings, comes from maps too:
[Cities from maps](cities.md).

## Make one: `createVoxelWorld`

A world is made by the `createVoxelWorld` command: in the Inspector, a
voxel world object's **New world…** (a name, and an empty start or flat
ground with its height, terrain material and size) makes it and points the
object at it; MCP sends the same command (`op.createVoxelWorld`). Flat
ground is one terrain material over a square on the world's origin (MCP:
any rectangle), its surface at the height, reaching down through the chunk
the surface lies in and two chunks below. Making a world is one undo step:
undo removes its folder (an edit made on it is undone first), redo writes
it again. A world is renamed or deleted by command too
([below](#rename-or-delete-a-world)); the engine's own test world still comes from
`node tools/voxel-bench/run.mjs slice-world --project-dir <project>`.

Over MCP: `{"op": "createVoxelWorld", "args": {"world": "vale", "start":
{"kind": "flat", "height": 0, "material": 1, "min": [-256, -256], "max":
[256, 256]}}}` (all of its fields:
[`createVoxelWorld`](../../reference/ops-detail-a-r.md#op-createVoxelWorld)).

- **The name** is a new folder name: lower-case letters, digits, `-` and
  `_`. A name already taken is refused (`world_exists`).
- **The start**: none, or `{"kind": "empty"}`, makes a world with no cells;
  `{"kind": "flat", …}` lays the ground; `{"kind": "heightmap", …}` makes it
  from an image ([above](#make-a-world-from-a-heightmap)); `{"kind":
  "layers", "heightmap": {…}, "biomes": {…}}` from an image and a biome map. Its `height`, `min` and `max` are
  metres in whole 0.5 m cells, the rectangle from `min` up to (not
  including) `max`; its `material` must be a voxel material whose use is
  terrain (`material_not_terrain`; an unknown id `material_not_found`).
- **The storage is the engine's**: 32-cell chunks in 256 m region tiles,
  the same for every world; a create takes no grid settings. A command
  sends no `expectedRevision`: a new world starts at revision 0.
- The world's [far cache](streaming.md#the-far-field) is built after it, as
  after any change.

<a id="rename-or-delete-a-world"></a>
## Rename or delete a world: `renameVoxelWorld`, `deleteVoxelWorld`

In the Inspector, a voxel world object's **Rename world…** gives the world
it names a new name, and **Delete a world…** offers the project's other
worlds and deletes the one picked after a confirm. MCP sends the same
commands (`op.renameVoxelWorld`, `op.deleteVoxelWorld`). Each is one undo
step, and its undo puts every name and file back as it was.

- **A rename** (`{"world": "vale", "to": "lowlands"}`) moves the folder and
  its far cache to the new name and points every object naming the world at
  it: the scenes' `voxelWorld` objects, structures, water and fog bodies
  (splines and stamped objects take their scene's world and follow). A name
  a folder already holds, or that objects name, is refused
  (`world_exists`).
- **A delete** (`{"world": "vale"}`) is refused while any object of any
  scene names the world (`world_in_use`): the answer lists them, so point
  them at another world or delete them first. The folder and its far cache
  are moved aside into the project's `cache/voxel-trash/`, so the undo is
  exact however large the world; after a backend restart (the undo line is
  gone) the next delete or rename removes them.
  A folder a write left without its `world.json` (the machine lost power
  while a world was made) is no world yet holds the name (a create there is
  refused `world_exists`, saying so): `deleteVoxelWorld` removes it the same
  way, one undo step. The
  Inspector's list offers worlds only; send the command (MCP) for such a
  folder.
- While a Play runs, a world it reads (any world its scenes named when it
  started) is neither renamed nor deleted (`world_in_play`, the Play named):
  the running game reads the world's files by that name. Stop the Play
  first.
- Either one closes the world in the backend: its strokes made before, still
  on the undo line, are skipped (and named) at the next undo. A far cache
  being built at that moment, or following a change of a large part of the
  world, is stopped and built again for the world under its new name, or when
  the undo brings it back.

## The `voxelWorld` component

Put a **Voxel world** component (**+ Add component → Voxel world**) on an
object of a scene; the world streams while that scene is loaded and goes
when it unloads ([`ctx.scenes`](../../reference/script-api.md#ctx-scenes) is
how a game changes levels). All its fields:
[`voxelWorld`](../../reference/components-rendering-2.md#component-voxelWorld).

| Setting | Default | What it does |
|---|---|---|
| **World** (`world`) | — | The folder's name, `voxels/<world>/` (lower-case letters, digits, `-` and `_`). |
| **Load ring** (`ring`) | 192 m across, 96 m up and down; goes past 224 m / 128 m | Where chunks load round the focus, and how far past that a loaded chunk may be before it goes (so a camera at the edge does not load and drop the same chunks). An unload distance below its load distance is taken as the load distance. |
| **Collision ring** (`collision`) | 48 m across, 24 m up and down | Where loaded chunks have colliders. Further out the world is only drawn. Never reaches past the load ring. |
| **Detail levels** (`levels`) | full detail to 64 m, 1 m voxels to 128 m, 2 m voxels past it; relief to 16 m | How far the world is drawn at full detail (`level0`, 0.5 m voxels, with its kit pieces: this is also the detail-piece ring) and at 1 m voxels (`level1`); past that, 2 m voxels to the load ring. Full detail always reaches 8 m past the collision ring, so what a character touches is what is drawn. Where a coarser level is not built yet (the far edge of the load ring), the finer one stands in. A level-1 distance below the full-detail one is taken as it. Within `relief` of the camera (0: none; never past full detail) walls, floors and ceilings are carved where the quality level asks for [relief](streaming.md#relief). |
| **Per quality level** (`quality`) | — | By quality level id: a `scale` of the distances above at that level, or distances of its own (`ring`, `collision`, `levels`; each one set replaces the scaled one). A level the scene does not name scales by its own **Detail distance** (below). |
| **Section edge** (`sectionEdge`) | 16 | Cells along the edge of the pieces a chunk is rebuilt in after a change (8, 16 or 32): smaller rebuilds less a change, larger draws fewer pieces. Leave it at 16 unless you measure. |
| **Saved fields** (`savedFields`) | material, role, shape | Which fields of the game's changes a save keeps. Wetness is left out by default: weather sets it again. A script can change it for a run (`ctx.voxels.setSavedFields`). |
| **Decal layers** (`decalLayers`) | every layer | The [decal layers](../decals.md#decal-layers) the world's surfaces and kit pieces are in: a decal marks them when its layers share one. A draw setting: changing it reloads nothing. |
| **Material blend** (`blendMetres`) | 0.25 m | Metres over which neighbouring voxel materials blend where neither sets its own (`voxel.blendMetres`, below), 0 (hard cell lines) to 0.5 m (one cell); where two meet the smaller wins. A draw setting: it changes live, nothing is remeshed. |
| **Brick bake** (`bakeLevel`) | 2 m | How fine the world's [far cache](streaming.md#the-far-field) bakes its bricks: 2 m (its own levels), 1 m or 0.5 m. A finer bake costs disk and bake time (see below) and leaves nothing that fine to build while playing. A world two scenes name is baked to the finer of the two. |
| **Fine build** (`fineBuild`) | off | Whether the 0.5 m and 1 m bricks past the detail ring that the bake does not hold are built while playing: `off` (the world's level-1/2 mesh rings draw there) or `compute` (built on the GPU; WebGPU only, WebGL 2 keeps the mesh rings). With a 1 m bake, `compute` builds only the 0.5 m band; with a 0.5 m bake complete round the camera, nothing. |

Settings you leave empty follow the engine's defaults, so a later default
reaches every world that did not set its own. The component is not allowed
on prefab objects (a world streams per scene). One object names one world.

**Distances by quality level.** Every distance above (load, collision, the
detail levels) is scaled by the quality level the player runs: the level's
**Detail distance** (`voxelRings` on a
[quality level](../../reference/content-blocks-environment.md)), else its
lighting tier's — low 0.71, medium 1, high 1.41 (an integrated GPU such as
the Iris Xe starts at medium, where the defaults were measured), so the area loaded halves or
doubles from medium's. The tier's stream memory budget (768 MiB, 768 MiB, 1 GiB, which the
world takes at that level) is a bound, not a reason to load more: on the 8 km test world low
never fills it. A tier never scales the load ring and the
level-1 distance under 1: past them the far field draws in 2 m cells, which
turn buildings into blobs until they are far enough to be small on screen. A scene sets its base distances (an indoor
scene small, a large outdoor one large) and, where it needs, its own scale
or distances per level (`quality`). A world opens at its scene's own
distances; once the game page reports its quality level (within half a
second), the distances and the budget follow it, and again whenever the
player changes the level, without a reload. A player's own **Detail distance**
in the [graphics menu](../graphics-settings.md) scales what is loaded and drawn
the same way, over the level's; the collision keeps the level's distances, so
that a game plays alike whatever a player chose to see.

**Changing distances while the game runs.** A script reads the distances in
use with `ctx.voxels.rings()` and changes the scene's with
`ctx.voxels.setRings({ ring?, collision?, levels? })` (metres, `levels.relief`
included; each field it
gives replaces the scene's, the rest stay; `setRings(null)` goes back to the
component's own). The quality level still applies on top, and a distance the
scene sets for the running level wins over it. The change applies without a
reload: the levels drawn change in one swap between two frames, chunks past
a smaller load ring go (their colliders with them) and those inside a larger
one load. A field out of range refuses the whole change (`reason:
'invalid'`).

- **Two objects naming the same world** in the loaded scenes share one
  world, with the settings of the first to arrive; the Console warns when
  the second's settings differ.
- **Reloading the scene** that holds the world (`ctx.scenes.reload`) opens
  it again from its files: the game's changes go, as on a restart.
- **A world that cannot be opened** (no such folder, a damaged manifest)
  warns once in the Console and reads as not loaded; it holds nothing up.

### A damaged world file

A region file that is cut short, changed by a disk fault or gone while the
world lists it is never read as air and never written over. The world opens
round it: its ground is missing in the Scene view and in Play (past the load
ring the far cache may still show it), nothing stands on it, and an edit that
reaches it is refused. Problems names each such file with its folder and why
(`voxel_file_unreadable`), `world.json` included; one damaged chunk in a file
that otherwise reads is found when Play reads it (`voxel_chunk_unreadable`,
with the file's name). A scene's `ready` does not wait for ground that cannot
come. Put back a good copy of the file, from git or from a
[backup](../../../deployment.md#backup-and-restore), and reload the page: the
line goes with it. An export is refused until then
([Exports](exports.md)).

Next: [The world editor](world-editor.md).
