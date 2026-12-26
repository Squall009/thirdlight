# The world editor: sculpt, paint, fill, read the rules, place the plants and copy cells of a voxel world

The world editor is the edit mode of a voxel world's ground. It works on the
live Scene view, in the same frame as every other editor (the header with
undo and **Done**, the rail on the left, the settings column on the right,
the status line with its keys). What a voxel world is: [What a voxel world is](world.md); the chapter: [Voxel worlds](index.md).

Every stroke is one `editVoxels` command, the same one a script or an AI
agent sends ([Edits: `editVoxels`](edits.md#edits-editvoxels)), and one
step of the project's undo (Ctrl+Z takes a stroke back, Ctrl+Shift+Z puts it
back). A water body and a spline made here are one object each, made by the
command that makes any object, and one undo step too.

The rail has seven parts: **Sculpt**, **Paint**, **Fill**, **Splines**,
**Rules**, **Plants** and **Select**. Fog has a page of its own ([Fog](fog.md)), and so has what grows
on the ground ([Scatter](scatter.md)).

## Opening it

- Select the scene's **voxel world object** (the one with the `voxelWorld`
  component) and press **Edit world** in the Inspector, or double-click the
  object in the Hierarchy.
- The whole scene stays drawn (structures, props, water). The brush acts on
  the world's own ground only: over a structure the cursor goes away and a
  drag orbits. A structure's own cells are edited in its **Structure editor**
  (Hand edits), with the same brush.
- **Player bounds** (cells of the `barrier` role, which nothing draws) show
  as magenta faces while the editor is open, round where the view looks
  (View → Voxels → Barriers; never in Play or an export). Write them with a
  masked fill ([Player bounds](edits.md#player-bounds-a-barrier-from-a-mask)).
- The editor opens with no tool in hand (**Navigate**: a drag orbits). Pick a
  tool or press its letter; Esc drops the tool, Esc again leaves; Space takes
  the last tool again. **Done** leaves.

## The brush

- **The cursor** is a ring on the ground at the brush's size, level, round
  the cell the stroke would start on. The size is a whole odd number of cells
  (0.5 m each), so a 4 m brush is 9 cells across.
- **A stroke**: press on the ground and drag. A line follows the dabs; the
  ground changes when you **release** (one command a stroke). Esc while
  dragging drops the stroke: nothing is changed.
- **Size**: the Brush panel, `[` and `]`, or F then a drag in the view (a
  click sets it, Esc puts it back). From 0.5 m to 32 m.
- **Spacing**: how far apart the dabs of a stroke lie, as a share of the size
  (25 % to start). A fast drag is filled in between, so it leaves no gaps.
- **Shape**: a ball, a box or a cylinder (as tall as it is wide).
- **Soft rim / Hard rim** (Sculpt): soft lets the stroke fade over the
  brush's rim, so ground joins smoothly; hard writes whole cells.

## The distant view

A stroke shows on the ground round the camera at once, which is all a brush
reaches. Ground farther away is drawn from a coarser copy of the world, the
[far cache](streaming.md#the-far-field), and making that again costs seconds.
So it waits while the editor is open: it is made again **once, when you press
Done** (or leave with Esc), over everything you changed.

- After the first stroke the header says **The distant view updates on Done**.
  Fly away from the place before that, and past the detailed ground you see it
  as it was.
- **Update now** (in the header) makes it again at once and leaves the editor
  open; the header says **Updating the distant view…** until it is there.
- The same holds in the [structure editor](structures.md#the-structure-editor),
  and for changes others make to the world meanwhile (an agent over MCP, an
  undo).
- It does not wait where the distant view is what you look at: in the Game
  view and on the world map it follows every change. Play and an export always
  start from the world as it is now.
- A change of a very large area (more than about a square kilometre) is not
  waited with. Without an editor open the distant view follows each change by
  itself, a moment after it.

## Layers

A world built as a [stack of layers](layers.md) takes each stroke into a
layer, never into its compiled voxels. Sculpt, Paint, Fill and Select show the
**Layers** panel: the stack top first, a row selected as the brush's target
(the selected manual layer of the tool's kind, else the **Hand edits**),
layers added, renamed, dragged, switched and deleted, a height or paint
layer's mask painted, and the compile's progress. Each is one undo step. The
status line says when a stroke lands under a layer that writes over it. A
world with no layers yet is edited as before; its first added layer makes it a
stack.

## Sculpt

| Tool | Key | What a stroke does |
|---|---|---|
| **Add** | A | Adds the picked material in front of the ground under the brush. It never replaces what is there. Hold Ctrl to dig for one stroke. |
| **Dig** | D | Takes ground (and anything else in the world's cells) out. Hold Ctrl to add for one stroke. |
| **Smooth** | S | Evens out the ground's surface under the brush, a little a stroke: go over a place again to smooth it more. **Strength** (the brush panel, 100 % by default) is how far a stroke goes; lower it to relax the ground by degrees. Walls and floors are left as they are. |
| **Flatten** | T | Brings the ground under the brush to one height: the height of the surface where the stroke **starts**. Start on the level you want and drag over what should meet it. **Strength** (100 % by default) is the share of the way a stroke brings it. |

Add writes the material picked under **Adds** (the same palette as Paint's).
A ground material is added as ground, a construction material as plain wall
blocks.

## Paint

- **Material**: the project's voxel materials for ground and construction.
  Materials that stand alone are listed under **Ground** and
  **Construction**; a material that has **variants** (material instances of
  it with a voxel id of their own, see [Voxel materials](materials.md#voxel-materials))
  is shown with them under its own name, the variants marked **V**. The
  number keys 1–9 pick a tile.
- **Wetness**: 0 (dry) to 7. Painted cells get the picked material **and**
  this wetness.
- A painted cell keeps what it is: ground stays ground, a wall a wall, water
  water. Only its material and wetness change. Air is never painted.
- **Noise mask** (its own panel): paint only where a noise pattern lets it
  through, for patches instead of a solid area. The cursor's fill shows where
  paint will land. The pattern stays put in the world, so strokes side by
  side meet without a seam.

## Fog with the brush

Paint's palette lists the project's **gases** after the ground and
construction materials (materials whose voxel use is gas). Pick one and the
brush becomes the fog brush:

| Tool | Key | What a stroke does |
|---|---|---|
| **Fog** | P | Writes the picked fog into the **open cells** under the brush, at the **Density** set. Ground, walls, doorways and water under the brush stay exactly as they are; another fog there is painted over. Hold Ctrl to erase for one stroke. |
| **Erase** | E | Takes fog out of the cells under the brush: fog only, of any kind. Ground and water are left. Hold Ctrl to paint for one stroke. |
| **Smooth** | S | Evens out the picked fog's density under the brush: a bank's edge thins into the air beside it. Other fogs and the ground are left. |

- **Density**: 1 to 15, shown as a share of the material's full density (a
  cell holds fog in 16 steps; 15 is the material's own density).
- The brush sits on the cell **over** the ground under the pointer, so half
  of a ball brush reaches into the ground and writes nothing there.
- The fog brush is as large as any brush (to 32 m) and keeps its own size.
- **Soft rim** (Shape): fog painted or erased fades over the brush's rim, so
  a patch thins at its edge; **Hard rim** writes whole cells to the edge.
  Smooth evens it out further.
- **Density** is Fog's thickness and Erase's strength: Erase at 15 with a
  hard rim empties the fog under the brush; lower takes part of it out.
  Painting never thins fog that is already denser.

## Fill

The Fill rail fills the open space joined to a point, up to a level, or lays
a box of fog that follows the ground.

- **Fog** (G): pick a gas, **press** on a point in a hollow and **drag up or
  down** to set the level, then release. The ring in the view shows the level;
  the status line reads it in metres. A press and release without a drag
  fills to the **Depth** set over the point. The fog fills every open cell
  joined to that point under the level: round a rock, into a cave, never
  through ground, walls or water.
  - **Depth**: the level a click gives, over the point clicked. A drag
    changes it, and the next click starts from where the last drag ended.
  - **Fade**: the metres under the level over which the fog thins to nothing
    at the level (0: full density up to the level).
  - **Reach**: how far from the point the fill may spread, and how deep.
    The panel says the most one fill can reach (about 60 m).
- **A leak**: when the fill would pass its reach or leave the world (the
  hollow is open on one side, or the level is over its rim), **nothing is
  written**. The status line says so and red marks in the view show where
  the fill crossed its bound. Close the gap, lower the level or shorten the
  reach, and fill again. The marks go with the next fill that is taken.
- **Drain** (R): the same press and drag; fog **and water** under the level,
  joined to the point, are taken out. Water that belongs to a water body
  comes back at once: delete or lower the body instead. Fog lying on open
  ground cannot be drained (it leaks as a fill would): erase it with the fog
  brush.
- **Water** (L): pick a liquid, press on a point in a basin and drag the
  level. This makes a **water body**: an object at that point which fills the
  basin, and fills it again whenever the ground there changes, so a shore
  follows your sculpting. Its level, liquid and reach are changed in the
  Inspector after **Done** (see [Water bodies](water.md)); where it
  leaks is marked as a fill's leak is. The editor stays open, so several can
  be made.
- **Fog body** (B): pick a gas, set the box's **Height**, the **Density**
  and the **Fade** on the panel, then **drag** on the ground from one corner
  of the box to the other. The box is drawn while you drag; it stands on the
  lower of the two ends (press in a hollow and release on the ground beyond
  it to fog the hollow and the ground round it). The release makes a **fog
  body**: an object whose fog fills the open cells in the box, thinning over
  the fade toward its sides and top, and fills them again whenever the ground
  in the box changes. It has no reach and never leaks: a valley or a moor is
  one body. Its size, fog, density and fade are changed in the Inspector's
  **Fog body** section after **Done**; move the object to move the box. A
  click without a drag lays nothing. See [A fog body](fog.md#a-fog-body-fogbody-a-box-of-fog).
- When the project has no gas or no liquid material yet, the panel offers
  **Make a mist material** or **Make a water material**: a plain material
  with the next free voxel id, to change in its material editor.

A fog fill is a stroke: it does not follow later ground edits (dig the bank
away and the fog stays where it was). Fill again, or drain it first. One fill
reaches about 60 m: it is for small hollows. For wide fog, or fog that should
follow the ground, lay a fog body.

## How fog looks

Fog is drawn in the Scene view, in Play and in an exported game alike, in
its material's colour and full density: see-through by how much of it lies
behind each pixel, one flat colour, unlit, near the camera only. What that
looks like from outside and inside, and its limits: [Fog](fog.md#how-fog-looks).

**Fog in the view** (on the Fill panel, and on the Paint panel while a gas
is picked) switches the Scene view between **As drawn** and **Density**: every
fog face in a colour for its density (blue the thinnest, magenta half,
yellow the full density), nearly opaque, so fog too thin to see can be found
and erased. It is an editing aid of this editor: it shows while the Fill
panel or the fog brush's panel is open, and never in Play.

## Splines

**Road** (R), **Path** (P) and **River** (V) start a spline that writes
voxels. Pick the surface material (a river: the liquid), then **drag on the
ground** from where it starts to where its first stretch ends. The spline is
made as an object with those two points and its voxels section already set
(a road or path on a metre of bed; a river of the liquid), and the editor
**closes with it selected**: move, add and remove its points with its handles
in the Scene view, and set its width, bed and shoulders in the Inspector. A
click without a drag makes nothing. What the spline writes and keeps:
[Splines](splines.md).

## Rules

The Rules rail reads; it changes nothing. It answers "what grows here, and
why not" for the plants a material's [scatter](scatter.md) grows.

- **Read** (I): move the pointer over the ground. A small ring marks the
  cell read. **Click** to hold the read where it is (so the pointer can go
  to the column); click elsewhere to move it; Esc lets go.
- **What grows here**: the material under the pointer and its scatter,
  then every species of that scatter in order:
  - ✓ **grows**, at its full density or at a share of it, with the
    conditions that thin it there;
  - ✗ **does not grow**, with the first condition that fails and the number
    read against what the condition asks ("the slope here is 41°; it grows
    where it is at most 35°"), or "a static prop stands here";
  - a `large` species is judged by the same conditions: where they hold it
    says the editor's set may place one here (its candidate area and
    spacing, the share kept where a condition fades), where not the
    failing condition and the number read. Whether a plant stands at this
    very point is the Plants rail's to show.
  A material that names no scatter says so.
- **Biome here** (a held read only): the biome the world's biome layer
  gives the column ([Layers](layers.md)), whether the border blend changed
  it, the rule that won and the material it gives, and why each earlier
  rule did not win: its first failing condition with the number read, or
  "fading here" where its share did not beat the column's draw. No biome,
  the layer's mask, or a biome the project lacks is said as such.
- **The ground here**: the numbers the conditions are checked against at
  that point: material, role, slope, height, open sky or under cover,
  wetness, water depth, the distance to another material and the distance
  to construction (8 m means "none within 8 m"). Read a spot where a plant
  should grow, and type what you see into the species' condition.
- **Starter ground**: while the Basic Kit's scatters have no material yet,
  buttons make a plain **grass**, **shore** or **gravel** material that
  names the kit's Meadow, Shore or Gravel. Without the kit in the project
  the panel says how to add it (Create → Basic Kit).

The rules themselves are edited on the material's **Scatter card**
(Project window → the material → Voxel use). The Scene view grows each
change at once, here too. Cover is drawn within about 40 m of where the
view looks.

The answer is the engine's own: the same check that decides where plants
are made. A script reads the same numbers with
[`ctx.voxels.surfaceAt`](scripting.md#surfaces-surfaceat).

## Plants

The Plants rail works on the **large plants** the rules grew (a scatter's
large species: [Large species](scatter.md#large-species)). They are not
scene objects, so the Hierarchy does not list them and the gizmo does not
move them; this rail does. Each gesture is one command and one undo step:

- **Pick**: click a tree, bush or rock (its trunk, or the ground under its
  crown: the plant standing nearest the point is picked). The column names
  it (its model, scatter and species, whether a hand edit stands on it),
  where it stands, its turn and size.
- **Move**: press on the picked plant and drag: its foot follows the ground
  under the pointer (a ring at the foot), and the release is one
  `plantsMove`. A plant stays on its ground: it is never lifted. Its
  **turn** and **size** are typed on the column (one `plantsMove` each,
  where it stands).
- **Delete** (the button or the Delete key): one `plantsErase`. An erased
  plant draws nothing; click where it stood to pick it again.
- **Restore**: one `plantsRestore`: a moved or erased plant back where its
  rules put it.
- **Add**: pick one of the project's large species, a turn and a size, and
  click the ground: one `plantsAdd` there.
- **Grow** (a brush): pick a species and a radius and click the ground: one
  `plantsAdd` with that radius grows the species round the click by its own
  density, spacing, size and turn, on ground whose material names its
  scatter, clear of the plants standing
  ([how hand edits last](scatter.md#large-species)).
- **Clear** (a brush): a radius and a click: one `plantsErase` with that
  radius takes out every plant whose foot stands in it, those the rules grew
  (each an erase the rules keep) and those added by hand (gone).

A hand edit is kept when the ground elsewhere is repainted or the rules
change; one whose plant the rules no longer grow is kept and reported, and
stands again if the ground is put back.

## Select: copy and paste

The Select rail copies a box of cells to another place: a piece of a hill,
a ruin, a wall. Each paste is one `copy` command
([Copy and paste](edits.md#copy-and-paste-a-box-of-cells)) and one undo step.

- **Box**: drag over the world's ground (or over a building's cells) to box
  them. The box covers the columns dragged over, from **Under** below the
  cells dragged on (so the ground under a surface goes with it) to **Over**
  above them. The column shows its size.
- **Copy** (Ctrl+C) holds the box; **Cut** (Ctrl+X) holds it to move.
- **Paste** (Ctrl+V) shows the held box as a ghost under the cursor: its
  middle on the cursor's column, the row it was boxed on at the row under
  the cursor. **R** turns it a quarter, **M** mirrors it. A click pastes it
  there. After a copy the paste stays for more clicks; after a cut the
  cells are moved (what was left behind is air) and the box is let go.
- **Skip air**: only the box's solid, liquid and fog cells are pasted, so
  what stands where the box held air stays. **Air too** (the default)
  pastes the box whole.
- Esc drops a drag, then the paste, then the box.

A box laid on the world pastes on the world, one laid on a building on that
building's own grid: a copy stays in one grid. The editor holds the box,
never its cells, and nothing is kept when the editor closes. Stamped props
and large plants are not copied (they follow their objects and their
rules); a water or fog body the paste reaches fills again in the same step.

## The same edits through the API

Every tool sends an ordinary command, which an agent sends with
`tl_command` ([Edits: `editVoxels`](edits.md#edits-editvoxels) has
every field). Positions are **cells of 0.5 m**; a brush's `size` is in
cells, its `points` are x, y, z triples.

| Tool | Command |
|---|---|
| Add | `{"v": 3, "grid": 0, "kind": "brush", "shape": "sphere", "size": [9, 9, 9], "points": [x, y, z, …], "mode": "add", "smooth": true, "voxel": {"material": 3, "role": 1, "wetness": 0}}` (role 1: ground) |
| Dig | the same with `"mode": "dig"` and no `voxel` |
| Smooth | `"mode": "smooth"`, no `voxel`; `"v": 6` and `"strength"` under 1 when the panel's Strength is |
| Flatten | `"mode": "flatten", "height": h` (the plane's height in cells), `"strength"` as Smooth's |
| Paint | `"mode": "paint", "smooth": false, "voxel": {"material": 3, "wetness": 2}` (no `role`: every cell keeps what it is) |
| Fog fill, Drain | a `flood`: [Fog](fog.md#filling-a-hollow) |
| Fog brush | a `brush` with `"mode": "gas"`, `"degas"` or `"smooth"`: [Fog](fog.md#painting-fog) |
| Water | `createEntity` of an object with `waterBody: {world, level, material}` at the point |
| Fog body | `createEntity` of an object with `fogBody: {world, size, material, density, fade}` at the box's bottom centre: [Fog](fog.md#a-fog-body-fogbody-a-box-of-fog) |
| Road, Path, River | `createEntity` of an object with a `spline` whose `voxels` section is set |
| Select: a paste | `{"v": 4, "grid": 0, "kind": "copy", "min": [x, y, z], "max": [x, y, z], "to": [x, y, z], "turn": 1, "mirror": "x", "move": true, "skipAir": true}` (all but the box and `to` optional) |

Each is wrapped as `{"op": "editVoxels", "args": {"world": "<world>",
"command": {…}}}`. One command is one undo step (`tl_command` `undo`).

## The world in the Scene view and on its own page

- **The Scene view draws the world** of every `voxelWorld` object in the
  open scenes, streamed round the point the view orbits (no colliders in
  the editor). Adding the component shows the world and deleting the
  object removes it at once, with no reload.
- **Edits show without a reload:** every applied `editVoxels`, and every
  undo or redo of one (from any client, or an AI agent), reaches the open
  editor, and the Scene view rebuilds the chunks it changed.
- **Edit → Undo / Redo** (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) take voxel strokes
  back and apply them again in turn with the scene's edits
  ([One undo for scene and voxels](edits.md#one-undo-for-scene-and-voxels)).
- **A structure's** own cells, openings and stairs are edited in its
  structure editor ([Structures, openings and stairs](structures.md)).
- **The voxel world page**, `/voxel-world.html?project=<id>&world=<name>`
  (optionally `&at=x,y,z`, `&renderer=webgl2`), opens one world on its own:
  drag to orbit, wheel to zoom, W A S D to move; a click digs a 1 m ball,
  shift-click adds one of the material picked bottom left (the picker lists
  the project's voxel materials only; with none it adds voxel id 2), Z is
  the project's one undo (it takes back the project's newest edit: a scene
  edit taken back shows nothing on this page). It sends the same commands as any client and
  never writes a file itself. It reads the material records again when the
  window gets the focus back.

## Limits to know

- The ground changes at the release, not under the pointer while you drag.
- A paste's ghost is a box's outline: the cells show once the paste is
  applied.
- Fog has a plain look for now: one flat colour, unlit, near the camera
  only ([How fog looks](#how-fog-looks)).
- Wetness cannot be painted alone: a Paint stroke always writes its material
  too.
- A fog stroke changes the cells the view has loaded. Wait for the view to
  settle after a big edit before painting fog over the same place.
- A world needs at least one voxel material for ground or construction
  before Add and Paint can write. With none, the palette offers **Make a
  grass material** (a plain green ground; it names the Basic Kit's Meadow
  when the kit is in the project). Any material becomes one in its
  **Voxel use** section.
- The Rules rail reads the world's own ground. Over a structure it reads
  nothing: a structure's floors grow nothing.

Next: [Structures, openings and stairs](structures.md).
