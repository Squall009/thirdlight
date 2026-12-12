# The world map, cut-aways and views

The Scene view can rise over a whole voxel world, show a building's rooms as
Play will cut them away round a character, and tint the world by its rooms,
its walk graph or its cells' roles. None of it stores anything or changes
how Play draws. Part of the [voxel chapter](index.md); moving round the
Scene view in general: [the editor](../editor.md#moving-around-the-scene-view).

## The world map

**View → Map** (or **M** in the Scene view) lifts the Scene view's camera
over the whole of the scene's voxel worlds: it looks down at 60° (not
straight down, so hills read), and the worlds are drawn from their far
field alone, seen from the camera, so nothing of the detailed ring near the
ground is loaded up there. It is the same view and the same drawing, not a
picture: nothing is stored, and it closes with **M**, **Esc** or the
panel's **Close map**, back to where the view was.

- **Drag** pans across the ground, the **wheel** zooms toward the cursor;
  the map keeps over the worlds' extent and does not turn.
- **Markers** stand for what the scene holds: structures (their outline),
  water bodies (the seed and a ring at the level), fog bodies (their box),
  stamped props (a cross) and large plants (a square a 256 m tile, larger
  where more grow; only the tiles the view has read round where it looks).
  Each kind has a switch on the map's panel with its count; hovering a
  marker names it, clicking it selects its object.
- **A click on the ground** jumps there: the view drops to a working view
  of the point clicked (the ground under it as the far field draws it), the
  map closes and the detail streams in round the new point. **x, z** on the
  panel (metres) jumps to a typed place the same way.
- A world whose far cache is still being built has no far field to show:
  the map is then empty until the backend has built it.

## Cut-aways and voxel views

The Scene view shows a voxel room as Play will: its worlds' rooms are
worked out as Play works them out (the structures' walls, floors, doors and
windows included), so the toolbar's **See-through** preview thins a room's
walls round the subject, and **View → Cut-away preview** leaves out what
stands above the subject round its room, every storey over it, as a
camera's **Cut away** occlusion does in Play. The rooms under a cut-away
stay as dark as they are lit: the preview changes what is drawn, never the
light.

- **The subject** is the selected object when a camera could follow it
  (else the scene's camera target). **P** (or **View → Pin preview at the
  cursor**) pins the subject at the voxel point under the cursor instead,
  measured as a character standing there; **P** again lets it follow the
  selection. A pin on no voxel surface is refused with a notice.
- **View → Voxels** holds four debug views, each an unlit tint drawn over
  the near surfaces, never in Play or an export:
  - **Regions**: each enclosed room in a colour of its own, a region not
    yet known in grey, doors and windows (portals) in cyan; the outdoors is
    not tinted. Over the world's near ring round where the view looks.
  - **Walk graph**: each cell a walker can stand on as a small square in
    its piece's colour (grey: too low for the default walker), each way
    between two pieces as a yellow tick. Round where the view looks.
  - **Roles**: each surface of a cell drawn as a body near, in its role's
    colour (terrain, wall, floor, roof, foundation, stair, pillar; the
    colours come from the role table, so a new role gets one). Round where
    the view looks, structures included.
  - **Barriers**: the faces of the cells nothing draws but walkers and
    bodies meet (the `barrier` role: player bounds), in magenta. Round where
    the view looks, structures included. It is on by itself while the world
    editor or a structure editor is open (the menu reads *on in the
    editor*), so the bounds you mark show as you mark them.
- Nothing is saved; the voxel world page draws the same Regions and Walk
  graph overlays (`?regions=1`, `?walk=1`). The editor page's
  `?voxelViews=regions,walk,roles,barriers` and `?cutaway=1` start with them on.

Next: [Streaming, levels and the far field](streaming.md).
