# Limits and what is not built

What a voxel world does not do yet, in one place. Worlds made now keep
working when these arrive. Part of the [voxel chapter](index.md).

## Limits of today's features

Each page says the limits of what it describes:

- the world editor: [Limits to know](world-editor.md#limits-to-know);
- fog's look: [Limits of today's look](fog.md#limits-of-todays-look);
- ground cover: [What cover does and does not do](scatter.md#what-cover-does-and-does-not-do);
- the far field: the limits at the end of [The far field](streaming.md#the-far-field).

## Not built yet

- **Worlds**: a world generator (a new world starts empty or flat,
  [Create a world](creating.md)); a deleted world can be brought back only
  by its undo, while the backend that deleted it runs
  ([Rename or delete a world](creating.md#rename-or-delete-a-world)).
- **Kits**: a kit page in the editor (slots assigned by drag and drop; for
  now through `setVoxelKit`); the fringe pieces where buildings meet the
  ground.
  How to make a kit today: [Make a voxel kit and a material set](make-a-kit.md).
- **Materials**: texture sets in the material Inspector (set over the API),
  and the physical section in the Inspector (profiles are set over the API).
- **Lighting**: the far field's bounce light changing as you play (it is
  [baked](../lighting.md#the-far-light-of-voxel-worlds) for fixed looks).
- **Structures** that move (a ship, a moving building), and pillar or
  terrace options in a structure's definition (pillars are painted with the
  pillar role, terraces flattened with the brush).
- **Copy and paste** between structure grids, between worlds, or kept after
  the editor closes: a copy stays in one grid, and nothing is stored between
  commands ([Copy and paste](edits.md#copy-and-paste-a-box-of-cells)).
- **The world map**: saved places or bookmarks; its plant markers show the
  tiles the Scene view has read round where it looks, not the whole world
  ([The world map](map-and-views.md#the-world-map)).
- **Props**: a fade between a stamped prop's model and its cells where one
  hands over to the other ([Stamped props](props-and-plants.md#stamped-props)).
- **Plants**: ground cover farther than 40 m from the camera; a gizmo for a
  large plant (the world editor's Plants rail moves them).
- **Fluids** ([Fluids](fluids.md), [Fluids in a game](fluids-in-games.md)):
  loose objects that float in a flooded pipe or under a ceiling, or with
  their middle over dry ground ([Buoyancy](fluids-in-games.md#buoyancy)); a
  fluid's own switches for its splash, wake and mist (every fluid
  plays the Basic Kit's three, drawn as plain squares until they get a
  texture); caustics on the ground under shallow water seen from above;
  swimming in the sea past the world's region files (drawn to the horizon,
  but no water there for bodies or `ctx.water`); a river's current in its
  water far away (its waves stand there); far water in
  worlds baked finer than 2 m; fluids mixing (lava meeting water),
  temperature or damage (a game's, on `ctx.water`); a fluid's own pressure
  (water does not rise through a U-bend).
- **Fog**: drifting fog; far away only coarse (2 m columns); lamps light
  fog without cookie patterns, an area light by its centre
  ([Fog](fog.md#limits-of-todays-look)).
- **Agents**: an agent makes, edits and reads a world over MCP
  ([Build a voxel world through MCP](agents.md)); rooms, paths and light are
  read only in a running game (`ctx.voxels`).
