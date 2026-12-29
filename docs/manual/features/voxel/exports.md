# Exports and saves

An exported game carries its worlds whole and plays them with no backend; a
player's changes to a world live in the game's own save. Part of the
[voxel chapter](index.md).

## Exports

An export ships each world its scenes name with all of the world's region
files, whole (about 4–10 MB per km² for the test worlds), and its far cache's
files (about half of that again with the baked bricks; 355 MB for the 8 km test world). An export waits up to two minutes for a far
cache still being built; past that it ships the world without one (the game
draws nothing past the load ring) and its warnings say so: export again once
the cache is built. Its [baked far
light](../lighting.md#the-far-light-of-voxel-worlds) ships with the far cache
(about 4 MB a look for a city of 700 m); a world with none is lit as without.
Each file is checked
against its digest when the game reads it. The exported game needs no
backend and makes no range requests. An export is refused when a world it
names is missing or has a missing or damaged region file. The project's
voxel kits ship whole in the build's catalog (`voxelKits`), with the model
versions their meshes name, and **every voxel material** ships (a world's
cells name materials by id, so a material only the world uses ships too;
Play builds the same way). The materials' texture sets ship as three
texture arrays (albedo, normal, ORM) the build assembles once and caches
(the catalog's `voxelTextures` names them); the sets' own textures ship
only when something else uses them.

## Saves

The world's files are the world as authored: an export ships them and the
editor's commands write them. While a game runs, its own changes (a dig, a
build, paint, wetness) are kept apart from the files, over them, and are
dropped when the game quits; the engine has no voxel section in a save.

- **The game saves them.** `ctx.voxels.save()` gives the game's changes as
  bytes (and the same as text) for the game's own save document, and
  `ctx.voxels.restore` puts them back after a load:
  [Save and restore](scripting.md#save-and-restore).
- **Which fields** are kept is the `voxelWorld` component's **Saved fields**
  (material, role and shape by default: wetness is left out, weather sets
  it again; [the component](creating.md#the-voxelworld-component)).
- **A new version of the world.** When a save names chunks whose files
  changed since it was made (the world was edited and shipped again), the
  game chooses for each: the player's changed cells over the new files, or
  the new files.
- **Play in the editor** follows edits made meanwhile: a save it makes after
  an edit names the world's files as they are then
  ([Edits](edits.md#edits-editvoxels)).

Next: [Script a voxel world](scripting.md).
