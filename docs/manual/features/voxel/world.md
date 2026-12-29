# What a voxel world is

A voxel world is a grid of half-metre cells: ground, water, fog and
buildings in one store, streamed round the camera while a scene that names it
is loaded. This page says what a cell holds, how a surface is textured, where
a world's files are, and how a world is lit and marked with decals. Part of
the [voxel chapter](index.md).

## Cells, roles and files

- **Cells.** Every cell is 0.5 m on each side, the same everywhere in the
  world. Cell 0 sits at the world origin: a world does not move with the
  object that names it. A world reaches about ±16 km across and ±4 km up
  and down; empty sky and depth cost nothing.
- **What a cell holds.** One value with four fields:
  - **material** — 0 is air (the whole cell is then empty), 1 to 4,095 a
    material id: what the surface looks like;
  - **role** — what the cell is for: 0 air, 1 terrain, 2 liquid, 3 wall,
    4 floor, 5 roof, 6 foundation, 7 stair, 8 pillar, 9 opening (a door's
    or window's gap: open like air, but the edge pieces round it are cut
    flush with its faces, so nothing stands in the doorway; a dug hole is
    air and its edges are dressed as any other), 10 gas (fog or smoke: open
    like air to everything that collides, walks, stops light or draws a
    surface; it is drawn as fog: [Fog](fog.md)), 11 prop (a stamped
    object's cells: [Props and plants](props-and-plants.md)), 12 barrier
    (player bounds: drawn nowhere, near or far, open to light, but walkers
    and bodies are stopped by it at any shape; written in bulk from a mask:
    [Edits](edits.md#player-bounds-a-barrier-from-a-mask)). Edges, corners and roof edges are not
    roles: they follow from how the cells are arranged. Beams and banisters
    are not part of voxel worlds: cells laid as one are plain voxels. What
    collides, blocks walking and lets light through is the cells, never the
    look of a kit's piece;
  - **shape** — 0 to 15. For terrain and liquid, how full the cell is (15
    full), so ground can slope and round off instead of stepping. For the
    building roles (wall, floor, roof, foundation, stair, pillar) it is the
    cell's **integrity**: 15 intact, lower damaged (see *Damage* under
    [Voxel kits](kits.md#voxel-kits)); a building cell is always a whole block.
    For a gas it is the **density**: 15 is its material's full density; for
    a prop or a barrier the share of the cell it covers (a barrier blocks at
    any share);
  - **wetness** — 0 (dry) to 7 (a gas, a prop or a barrier holds none: always 0): as it rises the surface darkens, gets
    smoother and loses its fine relief, and water fills the low parts of its
    texture first (the cracks between stones, then more) until level 7
    stands as water in the low parts.
- **What a change rebuilds.** Shape and role change the world's form: its
  meshes and colliders are rebuilt round the change. Material and wetness
  only change how it looks: only the surface's shading data is rebuilt, no
  mesh or collider (rain over a whole valley is cheap).
- **How a surface is textured.** Terrain is projected from three axes, one
  repeat every 2 m. Walls, floors, roofs and the other building roles are
  mapped from the build grid in metres, one repeat every 4 m both ways (a
  full-size wall): a band of the texture sits at the same height on every
  wall, floors line up across the world, and a roof's texture runs up its
  slope, parallel to the eave. The voxel world page shows this with
  `?bands=1` (lines every 0.5 m, a thick red one at 0 m and a blue one at
  2 m of each 4 m tile, metres written beside them).
- **Files.** A world is the project folder `voxels/<world>/`: a
  `world.json` naming its region files and revision, and its region files
  (256 m a side each; inside them, chunks of 16 m). A region the world does
  not list is air. Scripts and the editor never see these files; they read
  and write cells.
- **Authored and runtime changes.** The files are the world as authored.
  While a game runs, its changes are kept apart from them, over the files,
  and are dropped when the game quits; what survives is what the game
  saves ([saves](scripting.md#save-and-restore)). The editor's
  commands, by contrast, write the files.

## Light in a voxel world

On WebGPU a voxel world is lit by the **voxel light volume**: the engine keeps
the soft light (the sky, the sun's and lamps' light bounced off walls and
ground, the glow of glowing materials) in the open half-metre cells beside
the world's surfaces round the camera, updates it on the GPU as the world,
the lamps and the sun change, and every lit draw reads it in place of the
flat ambient light: voxel surfaces, kit pieces, props and moving objects,
and lit particles (smoke and dust whose effect output is *lit*), which take
it once a particle, at its centre, so a smoke puff indoors is dark and one in
the sun is lit without a cost per pixel. Unlit and glowing particles are
not affected.
The sun's and lamps' own light and shadows are drawn as before. A room is
dark where no light gets in, a sunlit wall throws its colour on the floor,
and light never passes through a half-metre wall.

Past the cells the volume keeps (far from the eye) and just after the camera
arrives somewhere new, a surface takes the flat ambient and sky light; under a
roof (a room seen through a far house's window) only a share of it, the tier's
`indoorShare` (0.2), so far interiors are not lit as the street is. Once the
volume holds light there it alone lights the surface: there is no minimum
brightness indoors.

The volume follows the game: an edit, a lamp switched or moved, a look
changed at once relight what they reach within seconds; a sun a script
moves (`ctx.environment.blend`) is followed without starting over. Nothing
is saved: the light is worked out on the player's machine as it plays, so
there is nothing to bake and nothing new in `ctx`.

It runs at the medium and high [lighting tiers](../debugging.md#lighting-tiers)
on WebGPU (the tier's `voxelLightVolume` settings: how far round the eye a
pixel blends the cells round it, how many lamps a cell lists, how long it
refines). The **low tier draws no volume**: direct light only. The sun,
lamps, spots and area lights light each pixel with their shadows as at the
other tiers, and the flat ambient and sky light is taken at the tier's
`indoorShare` (0.2) wherever the sun field finds a roof over the point, so a
room is evenly dim (its corners and the floor under a window no different
from its middle) and the street is lit as before. Lost at low: the sky's
occlusion beyond "under a roof", every bounce, and glowing materials lighting
what is beside them (they still draw their own glow). Nothing settles, so
there is nothing to wait for and no blotches. A game raises its lamps or its
exposure for brighter rooms; there is no minimum brightness.

A project's quality level chooses for itself with `voxelLight`
(Project Settings → Quality, *Bounced light*; absent, the tier's): a game can
keep the volume at low, or draw
direct light only at medium or high. So can a player, with *Bounced light* in
the [graphics menu](../graphics-settings.md). On WebGL 2 there is no volume: worlds
keep the flat ambient term. The editor's Scene view does not run it; Play and
exports do. For a comparison a page's query overrides the level and the tier:
`?voxelLight=off` or `?voxelLight=volume`.

A game with fixed times of day can bake this light ([the near light of voxel
worlds](../lighting.md#the-near-light-of-voxel-worlds)): the volume then
starts settled, and traces only what changed since.

## Decals

Dirt, moss, stains and cracks on a voxel world are [decals](../decals.md) and
whole-voxel material changes (paint a cell another material); voxels carry
no paint layer of their own. Both decal kinds mark a world in the Scene
view, in Play and in an exported game, on WebGPU and WebGL 2:

- **Projected decals** mark every surface of the world inside their box —
  terrain and construction faces at every distance level, and kit pieces —
  blended into the surface's material before it is lit. Use them for marks
  on terrain, for marks that must follow the surface whatever is dug or
  built under them, and for marks on kit pieces. Where walls and floors are
  carved to their materials' heights ([Relief](streaming.md#relief)) such a
  mark runs over the stones and through the joints between them. The
  [far field](streaming.md#the-far-field) past the streamed levels shows none.
- **Clipped decals** are cut from the world's full-detail chunks (level 0,
  the near ring) and drawn as their own mesh. A dig, a build or a paint
  that changes a chunk under a mark cuts it again from the new surface
  (a few milliseconds a mark on a worker, 3–5 ms on this engine's test host; the old mark stays drawn
  until the new one is in, never both); a chunk drawn coarser (past the
  full-detail distance) has no clipped marks, they come back with level 0.
  Kit pieces take no clipped marks (they are instanced). On a carved wall a
  clipped mark stays where the flat wall is, over the joints, as a plate or a
  poster hangs: use a projected one there for dirt, cracks and paint.

A world 8 km from the origin takes both: projected marks as exactly as at the origin, clipped marks within half a millimetre.
The voxel object's **Decal layers** choose which decals mark the world.

Next: [Voxel materials](materials.md).
