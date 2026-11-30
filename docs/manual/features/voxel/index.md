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
5. [Create a world](creating.md): `createVoxelWorld` and the `voxelWorld`
   component that puts a world in a scene.
6. [The world editor](world-editor.md): sculpt, paint, fill, splines, the
   rules, plants and copy and paste in the Scene view.
7. [Structures, openings and stairs](structures.md): buildings that write
   their own grid of a world.
8. [Water bodies](water.md): lakes and ponds whose shore follows the
   ground.
9. [Fog](fog.md): gas voxels, filled, painted and laid as fog bodies.
10. [Splines](splines.md): roads, paths and rivers written into the world.
11. [Props and plants](props-and-plants.md): stamped props, props that block
    light, and the large plants a dressing places.
12. [Dressing](dressing.md): what grows on a voxel material.
13. [The world map, cut-aways and views](map-and-views.md): the Scene view
    over a whole world, rooms cut away as Play cuts them, debug views.
14. [Streaming, levels and the far field](streaming.md): what loads, how it
    is drawn at a distance, and its memory.
15. [Edits, undo, copy and paste](edits.md): `editVoxels`, its kinds and
    refusals, and the project's one undo.
16. [Exports and saves](exports.md): what a build ships and what a game
    keeps.
17. [Script a voxel world](scripting.md): `ctx.voxels`.
18. [Build a voxel world through MCP](agents.md): an agent's guide, run as
    written by the engine's tests.
19. [Limits and what is not built](limits.md).
