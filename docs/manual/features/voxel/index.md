# Voxel worlds

A **voxel world** is ground and buildings made of cells half a metre on a
side, streamed round the camera while a scene that names it is loaded. A
game digs, builds and paints it at run time; the editor and AI agents edit
its files through the same commands. This chapter says what a world is, how
it is made, built on, streamed, shown at a distance, edited, exported and
scripted, and what is not built yet. It replaces block layers, heightfield
terrain and generated architecture: [the migration note](../migration.md#retired-level-systems).

## The chapter, in order

1. [What a voxel world is](world.md): cells, their roles, light and decals.
2. [Voxel materials](materials.md): the `voxel` part of a material, its
   texture sets, glow, physics and variants.
3. [Voxel kits](kits.md): the detail pieces on a world's edges, corners and
   roof edges, damage, the kit check and the kit test scene.
4. [Make a voxel kit and a material set](make-a-kit.md): the Blender
   templates, the slot sheets and the sample kit.
   [Walls that break in layers](breaking.md): cracks, broken materials, a
   hole and its rubble, and the script call that hits them.
5. [Create a world](creating.md): a large world from a heightmap (the
   first step for one), `createVoxelWorld` and the `voxelWorld` component
   that puts a world in a scene.
6. [The world editor](world-editor.md): sculpt, paint, fill, splines, the
   rules, plants and copy and paste in the Scene view.
   [Layers](layers.md): a world built as a stack of sculpt, height and paint
   layers, its splines and props, order deciding who wins, baked to plain
   voxels on export; the editor's Layers panel.
   [Biomes](biomes.md): ground materials by rule (slope, height, ...), a
   biome map imported with the heightmap so one import makes a world, the
   biome brush.
   [Cities from maps](cities.md): streets and tall buildings built from four
   images and a table, imported again when the maps change.
   [Material groups](material-groups.md): a repeating ground or wall broken
   up with other materials in natural patches, by percentage, in one call.
7. [Structures, openings and stairs](structures.md): buildings that write
   their own grid of a world.
8. [Water bodies](water.md): lakes and ponds whose shore follows the
   ground.
9. [Fluids](fluids.md): making a fluid (presets, the Fluid card), flow and
   flow guides, the sea and the water table, fluids moving while a game
   runs, far water and the quality tiers.
10. [Fluids in a game](fluids-in-games.md): swimming, buoyancy (not built),
    `ctx.water`, under the surface, water sound, splash, wake and mist, and
    a fluid drawn by your own graph (a lava example).
11. [Fog](fog.md): gas voxels, filled, painted and laid as fog bodies.
12. [Splines](splines.md): roads, paths and rivers written into the world.
13. [Props and plants](props-and-plants.md): stamped props, props that block
    light, and the large plants a scatter places.
14. [Scatter](scatter.md): what grows on a voxel material.
15. [The world map, cut-aways and views](map-and-views.md): the Scene view
    over a whole world, rooms cut away as Play cuts them, debug views.
16. [Streaming, levels and the far field](streaming.md): what loads, how it
    is drawn at a distance, and its memory.
17. [Edits, undo, copy and paste](edits.md): `editVoxels`, its kinds and
    refusals, and the project's one undo.
18. [Exports and saves](exports.md): what a build ships and what a game
    keeps.
19. [Script a voxel world](scripting.md): `ctx.voxels`.
20. [Build a voxel world through MCP](agents.md): an agent's guide, run as
    written by the engine's tests.
21. [Limits and what is not built](limits.md).
