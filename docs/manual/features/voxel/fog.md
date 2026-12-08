# Fog: gas voxels

Fog, mist and smoke are **voxels**, like ground and water: cells whose role
is `gas`. A gas cell holds a material (which fog it is) and a **density** in
16 steps (0 none, 15 the material's full density). It is painted with the
voxel brush, filled to a level in a hollow, or held as a box by a **fog
body** in the [world editor](world-editor.md), or written with the same
commands over the API. A cell is
ground, water or gas, never two.

What a voxel world is: [What a voxel world is](world.md); part of the [voxel chapter](index.md).

Fog is see-through by how much of it lies behind each pixel and **lit**: the
sun lights it where the sun reaches it, the sky's light everywhere and lamps
round them, so it is bright by day, dark at night and glows round a lamp.
Near the camera it is drawn cell by cell; farther away from the far field,
coarser. A walker parts **interactive** fog as it passes (below).

## The gas material

A fog is a material whose **voxel use** is `gas` (the material Inspector's
Voxel use section; in a fresh project the world editor's Fill panel offers
**Make a mist material**). It has two fields of its own:

- **gas colour**: the fog's one colour (white when left out).
- **full density /m**: how much a cell at density 15 hides a metre (0–8;
  0.5 when left out: two metres of it hide about two thirds of what is
  behind).

Through the API it is a [`setMaterial`](../../reference/ops-detail-a-s.md#op-setMaterial):

```json
{"op": "setMaterial", "args": {"material": {"materialId": "mist", "name": "Mist",
  "shader": "standard", "params": {"color": "#dfe6ea"}, "textures": {},
  "voxel": {"id": 31, "use": "gas", "gas": {"color": "#dfe6ea", "density": 0.5}}}}}
```

A gas names no kit and no dressing. Changing the colour or the density is
live: nothing is remeshed.

## Filling a hollow

**In the editor**: the world editor's **Fill** rail, **Fog** (G). Press on a
point in a hollow, drag up or down to set the level, release. The fog fills
every open cell joined to that point under the level. **Fade** thins its top;
**Reach** bounds how far it may spread. A fill that would pass its reach or
leave the world is a **leak**: nothing is written and red marks show where.
**Drain** (R) takes fog and water out the same way. The details:
[Fill](world-editor.md#fill).

**Through the API**: one `flood` stroke of
[`editVoxels`](../../reference/ops-detail-a-s.md#op-editVoxels). Positions are
cells of 0.5 m; `level` is a height in cells, `reach` a distance in cells,
`fade` metres:

```json
{"op": "editVoxels", "args": {"world": "yard", "command":
  {"v": 3, "grid": 0, "kind": "flood", "seed": [40, -3, 12], "level": -1,
   "value": {"material": 31, "role": 10}, "reach": 32, "fade": 1}}}
```

A leak is refused with `flood_leaks`, and the error's `leaks` lists the
places in metres. To drain, send the same with
`"value": {"material": 0, "role": 0}` and no `fade`. One fill reaches about
60 m from its seed at most, and a fill that meets its reach is refused as a
leak: a fill is for small, closed hollows. For a valley, a moor or any open
ground, lay a fog body.

## A fog body (`fogBody`): a box of fog

A fog body is an object whose fog the editor writes: a **box** standing on
the object's position (its bottom centre), axis-aligned, with a **fog** (a
gas material), a **density** (1 to 15) and a **fade** in metres. Its fog
fills every open cell inside the box (air, or its own fog), never ground,
walls, doorways, water or another fog. The density thins toward the box's
four sides and its top over the fade (a cell `d` metres from the nearest of
them takes density × d / fade, rounded; 0 is a hard box). The bottom is not
faded: fog lies on the ground. It has no reach and never leaks, so a bank of
any width is one body.

**Patches**: `patchiness` (0 to 1) is the share of the body's ground left
clear of fog, by a noise pattern of `patchMetres` (default 8 m) laid on the
world's grid: 0 is an even fill, 0.3 a whole bank with a lumpy top and gaps,
0.6 separate banks with clear lanes, 0.9 scattered low tufts. A cleared
patch is clear from the ground to the box's top; around it the fog stands
lower and fainter (down to 40 % of the box's height), the fade measured to
that lower top. Two bodies side by side share the pattern. A body shows
patches only when it is several patches wide, and patches under 2 m blur at
low quality's 1 m fog texels.

It **follows the ground**: dig inside the box and the hole fills with fog in
the same undo step; raise ground there and it holds none. Moving the object,
changing its size, fog, density or fade, or deleting it writes the fog
again (or takes it away) as part of that one step. Two bodies over a cell:
the denser wins. Fog of the body's own material painted inside its box is
the body's: it is written over.

**In the editor**: the world editor's **Fill** rail, **Fog body** (B). Set
the **Height**, **Density** and **Fade** on the panel, then drag on the
ground from one corner of the box to the other; the box is drawn while you
drag and stands on the lower of the two ends. The Inspector's **Fog body**
section edits it afterwards. The details: [Fill](world-editor.md#fill).

**Through the API**: a [`fogBody`](../../reference/components-rendering-2.md#component-fogBody)
component on a root object of the world's scene (or on a structure's child,
below):

```json
{"op": "createEntity", "args": {"sceneId": "scene-main", "kind": "group", "name": "Moor fog",
  "transform": {"position": [0, 0, 0]},
  "components": {"fogBody": {"world": "yard", "size": [240, 4, 180],
    "material": 31, "density": 9, "fade": 2}}}}
```

An export ships the fog's voxels, never the record.

## Painting fog

**In the editor**: on the **Paint** rail, pick a gas in the palette and the
brush becomes the fog brush: **Fog** (P) paints it into the open cells under
the brush at the **Density** set, **Erase** (E) takes fog out, **Smooth** (S)
evens its density so an edge thins. Ground, walls and water under the brush
are never changed. The details:
[Fog with the brush](world-editor.md#fog-with-the-brush).

**Through the API**: the brush's gas modes. `gas` writes the gas into the
open cells under the brush (air, or cells of that same gas) at `density`
(1 to 15) times how much of each cell the brush covers, and never thins a
denser cell; `degas` lowers every fog cell under it, of any gas, by
`density` times the cover, emptying it at none. Both leave ground, walls,
doorways, water and (for `gas`) another fog as they are. `smooth: true`
fades them over the brush's rim; `false` writes whole cells. Smoothing is
the brush's `smooth` mode with the gas as its `voxel`:

```json
{"v": 3, "grid": 0, "kind": "brush", "shape": "sphere", "size": [9, 9, 9],
 "points": [11, 2, 10, 15, 2, 10], "mode": "gas", "smooth": true, "density": 8,
 "voxel": {"material": 31, "role": 10, "wetness": 0}}
```

```json
{"v": 3, "grid": 0, "kind": "brush", "shape": "sphere", "size": [9, 9, 9],
 "points": [11, 2, 10], "mode": "degas", "smooth": false, "density": 15}
```

```json
{"v": 3, "grid": 0, "kind": "brush", "shape": "sphere", "size": [9, 9, 9],
 "points": [11, 2, 10], "mode": "smooth", "smooth": true,
 "voxel": {"material": 31, "role": 10, "wetness": 0}}
```

A `set` of gas cells also works, but writes exactly the cells it lists,
whatever they held: list open cells only, or it replaces ground. A brush
in `add` mode is no substitute either: it writes full density and also
takes water's cells.

## Fog inside a structure

A structure (a `voxelStructure` building) keeps its own fog, the way it
keeps props placed in it: inside the structure's box (the cells its
definition can write, eaves to foundation), only fog painted into the
structure's own grid shows, and the world's fog around it does not. So a
house can hold a warm indoor haze while a cold mist lies in the street
outside.

- **Indoor fog is painted in the structure's grid**: in the editor, the
  structure editor's **Hand edits** column (select the house, **Edit
  structure**): **Fog** (G) paints the picked gas into the house's open
  cells at a density, **Erase fog** (E) and **Smooth fog** (S) work as the
  world editor's fog brush, and **Fill** (L) floods a room from the point
  clicked to the level dragged (its reach and fade on the column; an open
  door or window leaks past the reach, and the fill is refused and marked).
  Through the API, a gas stroke with `"grid"` set to the structure's grid id
  (`"grid": 7` in the brush commands above, cells in the structure's own
  frame). It turns and moves with the house.
- **World fog painted into a house says so**: a world editor fog stroke
  that reaches a structure's box is written all the same, and the status
  line names the structure ("Some of this fog lies in House's box: world fog
  does not show inside a structure ...").
- **A fog body whose box's middle lies inside the structure's box** fills
  the structure's own grid, not the world's: its box stands where it is in
  the house, on the house's axes (turned with the house), cut to the
  structure's box, in the house's open cells. Reshaping the house writes it
  again over the new rooms in the same undo step, and a hand edit of the
  house never keeps its fog as one of the house's edits.
- **A fog body that is the house's child carries with it**, as a table
  placed in the house does: its position is in the house's frame, so moving
  or turning the house writes nothing and the fog stays in its rooms. A body
  may be the child of a structure and of nothing else (`"parentId"` naming
  any other object is refused, `fog_body_parented`). A **root** fog body
  stays where it is in the world instead: moving or turning the house fills
  the rooms again where the body now stands in them, and once its middle is
  outside the house's box (dragged out of the door, or the house moved away)
  it fills the world's grid again. Where two structures' boxes overlap, the
  one with the lower grid id takes it.
- **Selected, a fog body shows where its fog goes**: the Scene view draws
  the box of the cells it fills, pale blue, level with the world in the
  open and on the house's axes (turned with it) inside a house. The
  Inspector's **Fog body** section starts with **Writes**: "The world's
  cells", or the house by name ("Turned house's own cells (grid 2)"), and
  under it whether the body is the house's child (it moves and turns with
  the house) or not ("it stays behind when the house moves"). Nothing
  makes a body a house's child for you: drag it onto the house in the
  Hierarchy.
- **A copied house keeps fog only from its child bodies**: a paste or a
  duplicate of a house with its children fills the copy with its child
  bodies' fog; a root body's fog standing in the first house is not copied.
- **World fog does not show inside the box**, open air included: under the
  eaves, in an L-shaped house's corner and in its yard within the box.
- On the low quality level the fog's cells are 1 m, so indoor and outdoor
  fog blend over about a metre at a wall.
- Indoor fog is not seen from beyond the camera's fog window (the far fog
  draws the world's fog only).

## How fog looks

Fog is drawn in the Scene view, in Play and in an exported game alike, in
its material's colour and full density, lit by the light that reaches it:

- **The sun** lights it in the sun's colour where the sun reaches it; fog in
  the shade of a wall, a rim or a hill is lit by the sky alone.
- **The sky's light**: on the low quality level the scene's ambient light
  (darker under a roof, as a room's walls are); on medium and high the light
  the world gathers round the camera, which also carries light bounced off
  walls and the glow of glowing materials.
- Lit fog is as bright as a matte surface of its colour facing the sun:
  never brighter than the ground beside it.
- A gas's **Lit** (0–1) says how much of its colour the light draws: 0
  keeps a flat colour by day and night (the look before fog took light),
  a half mixes the two. **Glow** adds light in its own colour, as much as
  the fog hides what is behind it (swamp gas, smoke over lava); it lights
  nothing else.
- **Lamps** light fog too: point lights and spot lights (inside their cone)
  by their colour, brightness and range, as they light the ground; an area
  light as a soft lamp at its centre, brighter in front of it (behind it
  only when it lights both sides). A lamp that **casts shadows** does not
  light fog behind a wall from it; one that casts none lights fog through
  walls, as it lights the ground through them. A spot's cookie image does
  not pattern fog. A light whose light layers leave out layer 1 does not
  light fog. On the low quality level the march reads lamps at every 4th of
  its steps (medium and high at each), so a small lamp's glow is a little
  softer there. Fog seen from far away and [fog volumes](../environment.md#grading-and-fog-volumes)
  take lamps the same way, read at several points along the view through
  them (4 on the low quality level, 8 above for a fog volume; 8 for far
  fog), so a lamp inside or beside them glows round its place and their
  box edges do not show.

- **From outside** a bank is see-through by how much of it lies behind each
  pixel: thin where it meets the ground at its edge, thick over its middle.
  A fill's fade makes its top thin.
- **From inside** the whole view is fogged: near things clearer than far
  ones, and clearer upward, where the view leaves the bank sooner.

The world editor can show fog by its density instead (**Fog in the view**:
Density), so fog too thin to see can be found and erased.

## Walking through fog

A gas whose material is **Interactive** (`interactive: true`) is parted by
whatever presses the [interaction field](../environment.md#foliage-gives-way-to-interactors):
an object with an `interactor` component, or the camera's subject (the
player the camera follows), the same that bends grass and ripples water.
Where it passes the fog thins, from its feet to its top, and fills back
over the material's **Regrow time** (`regrowSeconds`, 0.5–600 s, 4 when
left out), evenly from the moment it passed. So a walker leaves a lane
behind it that closes over that time, and one standing still parts
nothing. The lane drifts slowly downwind (a twentieth of the scene's wind
speed: about 0.3 m a second in the default breeze).

- **One storey.** Only the fog at the walker's own height is parted: fog
  on a storey above or below (a bank under a bridge it crosses) stays as
  it was.
- **Thinned, not pushed.** The fog does not flow round the walker or pile
  up beside it; it thins where the walker went.
- **Medium and high only.** The low quality level draws interactive fog
  as still fog (its cost does not fit low's frame); the page flag
  `?fogInteractive=on` turns it on at any level, `off` turns it off.
- **Near the camera.** The lane is kept within 32 m of the camera; past
  that it is let go.
- It is a look: scripts, the simulation and the fog's voxels never see
  it.

## Limits of today's look

- **Coarse far away.** Past the camera's fog window (about 32 m round the
  camera on the low and medium quality levels, 64 m on high) a bank is
  drawn from the far field in 2 m columns: soft boxes, the highest bank of
  a column only, no detail noise and no lanes.
- **Lamps light fog simply.** No cookie patterns; an area light by its
  centre; a lamp without shadows lights fog through walls.
- **Still** but for an interactive gas's lanes: banks do not drift with
  the wind.
- **The brush's gradient is its rim.** A soft-rimmed stroke thins over the
  brush's last cell or so; a hard one writes one density to its edge. Smooth
  evens a bank out further, and a fill's fade grades it under its level.
- **Fog standing free** (a blob in open air, not lying in a hollow or
  against a wall) looks as thick as the view behind it is far, and shows
  the cells it is made of. Fog reads best in or against something.
- **A fill does not follow the ground.** Dig the bank away later and the
  fog stays where it was. Fill again, or drain first. (A fog body does
  follow, as a lake's [water body](water.md) does.)
- Fog does not block light, walkers or collisions, and nothing grows or
  stops growing because of it.

## Reading fog from a script

[`ctx.voxels.surfaceAt`](scripting.md#surfaces-surfaceat)
answers the lowest bank of gas over the surface under a point: its `bottom`
and `top` (metres), mean `density` (0 to 1) and `material`. `ctx.voxels.get`
reads one cell (role 10 is gas; its shape is the density).

## Which to use

Use the editor: a bank is judged by eye, and the level gesture and the
fog body's box show where it will lie. A fog body for a bank that should
follow later ground edits or is wider than a fill reaches; a fill for a
small closed hollow; the brush for touches. Use the API to place fog from
data, a `fogBody` a bank.

Next: [Splines](splines.md).
