# Voxel worlds

A **voxel world** is ground and buildings made of cells half a metre on a
side, streamed round the camera while a scene that names it is loaded. A
game digs, builds and paints it at run time; the editor and AI agents edit
its files through two commands. This page says what a world is, how it is
set up, streamed, shown at a distance and edited, and what is not built yet. Scripting
it: [Script a voxel world](../guides/voxel-scripts.md). Next to block
layers and terrain: [the migration note](migration.md#voxel-worlds-beside-block-layers-and-terrain).

## What a voxel world is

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
    surface; nothing draws a gas yet). Edges, corners and roof edges are not
    roles: they follow from how the cells are arranged. Beams and banisters
    are not part of voxel worlds: cells laid as one are plain voxels. What
    collides, blocks walking and lets light through is the cells, never the
    look of a kit's piece;
  - **shape** — 0 to 15. For terrain and liquid, how full the cell is (15
    full), so ground can slope and round off instead of stepping. For the
    building roles (wall, floor, roof, foundation, stair, pillar) it is the
    cell's **integrity**: 15 intact, lower damaged (see *Damage* under
    [Voxel kits](#voxel-kits)); a building cell is always a whole block.
    For a gas it is the **density**: 15 is its material's full density;
  - **wetness** — 0 (dry) to 7 (a gas holds none: always 0): as it rises the surface darkens, gets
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
  saves ([saves](../guides/voxel-scripts.md#save-and-restore)). The editor's
  commands, by contrast, write the files.

A world is made by the `createVoxelWorld` command: in the Inspector, a
voxel world object's **New world…** (a name, and an empty start or flat
ground with its height, terrain material and size) makes it and points the
object at it; MCP sends the same command (`op.createVoxelWorld`). Flat
ground is one terrain material over a square on the world's origin (MCP:
any rectangle), its surface at the height, reaching down through the chunk
the surface lies in and two chunks below. Making a world is one undo step:
undo removes its folder (an edit made on it is undone first), redo writes
it again. There is no command yet to delete or rename a world, or to turn
terrain and block layers into one (that comes with the converters, later);
the engine's own test world still comes from
`node tools/voxel-bench/run.mjs slice-world --project-dir <project>`.

## The `voxelWorld` component

Put a **Voxel world** component (**+ Add component → Voxel world**) on an
object of a scene; the world streams while that scene is loaded and goes
when it unloads ([`ctx.scenes`](../reference/script-api.md#ctx-scenes) is
how a game changes levels). All its fields:
[`voxelWorld`](../reference/components-rendering-2.md#component-voxelWorld).

| Setting | Default | What it does |
|---|---|---|
| **World** (`world`) | — | The folder's name, `voxels/<world>/` (lower-case letters, digits, `-` and `_`). |
| **Load ring** (`ring`) | 192 m across, 96 m up and down; goes past 224 m / 128 m | Where chunks load round the focus, and how far past that a loaded chunk may be before it goes (so a camera at the edge does not load and drop the same chunks). An unload distance below its load distance is taken as the load distance. |
| **Collision ring** (`collision`) | 48 m across, 24 m up and down | Where loaded chunks have colliders. Further out the world is only drawn. Never reaches past the load ring. |
| **Detail levels** (`levels`) | full detail to 64 m, 1 m voxels to 128 m, 2 m voxels past it; relief to 16 m | How far the world is drawn at full detail (`level0`, 0.5 m voxels, with its kit pieces: this is also the detail-piece ring) and at 1 m voxels (`level1`); past that, 2 m voxels to the load ring. Full detail always reaches 8 m past the collision ring, so what a character touches is what is drawn. Where a coarser level is not built yet (the far edge of the load ring), the finer one stands in. A level-1 distance below the full-detail one is taken as it. Within `relief` of the focus (0: none; never past full detail) surfaces are drawn with [relief](#relief). |
| **Per quality level** (`quality`) | — | By quality level id: a `scale` of the distances above at that level, or distances of its own (`ring`, `collision`, `levels`; each one set replaces the scaled one). A level the scene does not name scales by its own **Voxel ring scale** (below). |
| **Section edge** (`sectionEdge`) | 16 | Cells along the edge of the pieces a chunk is rebuilt in after a change (8, 16 or 32): smaller rebuilds less a change, larger draws fewer pieces. Leave it at 16 unless you measure. |
| **Saved fields** (`savedFields`) | material, role, shape | Which fields of the game's changes a save keeps. Wetness is left out by default: weather sets it again. A script can change it for a run (`ctx.voxels.setSavedFields`). |
| **Decal layers** (`decalLayers`) | every layer | The [decal layers](decals.md#decal-layers) the world's surfaces and kit pieces are in: a decal marks them when its layers share one. A draw setting: changing it reloads nothing. |
| **Material blend** (`blendMetres`) | 0.25 m | Metres over which neighbouring voxel materials blend where neither sets its own (`voxel.blendMetres`, below), 0 (hard cell lines) to 0.5 m (one cell); where two meet the smaller wins. A draw setting: it changes live, nothing is remeshed. |
| **Brick bake** (`bakeLevel`) | 2 m | How fine the world's [far cache](#the-far-field) bakes its bricks: 2 m (its own levels), 1 m or 0.5 m. A finer bake costs disk and bake time (see below) and leaves nothing that fine to build while playing. A world two scenes name is baked to the finer of the two. |
| **Fine build** (`fineBuild`) | off | Whether the 0.5 m and 1 m bricks past the detail ring that the bake does not hold are built while playing: `off` (the world's level-1/2 mesh rings draw there) or `compute` (built on the GPU; WebGPU only, WebGL 2 keeps the mesh rings). With a 1 m bake, `compute` builds only the 0.5 m band; with a 0.5 m bake complete round the camera, nothing. |

Settings you leave empty follow the engine's defaults, so a later default
reaches every world that did not set its own. The component is not allowed
on prefab objects (a world streams per scene). One object names one world.

**Distances by quality level.** Every distance above (load, collision, the
detail levels) is scaled by the quality level the player runs: the level's
**Voxel ring scale** (`voxelRings` on a
[quality level](../reference/content-blocks-environment.md)), else its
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
player changes the level, without a reload.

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

### Props that block light

A model's **Affects lighting** (`affectsLighting`, on the
[model component](../reference/components-rendering-1.md#component-model))
marks it as blocking light in a voxel world: its collider's shape (else the
box of its model) is stamped into the world's light coverage, never into
its cells and never into a save. Turn it on for large props (boulders,
trees, carts, tables), leave it off for small ones. A cell at least half
covered stops the light volume's rays (below), so a table shades the floor
under it and a cart holds back a lamp's bounce behind it; a prop that moves
(a door, a cart) is stamped again where it goes, and the light follows as it
does after an edit. A scene's props are stamped a few at a time over the
first steps after they arrive, so a large scene's light settles over a
second or two. Scripts read the result with `ctx.voxels.coverageAt`, and
`ctx.voxels.raycast` with `stop: 'light'` stops at it. The sun's and
lamps' shadows still come from the drawn props themselves.

### Stamped props

An object marked **Static** whose model has a stamp (made once after the model's
import from its drawn parts and its `_COL` parts) is **stamped** into its scene's
voxel world: its cells are written as the world's *prop* cells (or, for an object
standing in a structure, into that structure's own grid), and the running world
reads them as follows, in Play, in an export and in the Scene view alike:

- **Drawn.** Near the camera the model is drawn and its cells are not (the near
  surface draws no face in a prop cell). Past the world's detail reach (its
  level-0 distance, about 45 m on the low tier) the model is cut and its cells are
  drawn by the mesh rings or the far bricks in its two stamp materials' colours:
  a pop, with no fade between the two, until a later phase brings one.
- **Collided** as rough boxes: each cell its collision parts touch is a whole
  cell, so a body rests on a rock's cells, up to a cell larger than its model.
  An object with a `collider` keeps its own body as well.
- **Walked round.** The walk graph (`ctx.voxels.findPath`, `reach`) treats whole
  prop cells as blocks: a path goes round a trunk, and in a house the house's own
  walk graph goes round a table standing in it.
- **Light.** A whole cell stops the light volume's rays and `ctx.voxels.raycast`
  with `stop: 'light'`; a partly covered cell (a sparse crown) lets light through
  by the share it leaves. A table in a house covers the house's light stamp into
  the world in the same way, and closes no room.
- **Ground cover** keeps off the ground under a whole prop cell (a trunk's foot,
  a rock) and grows under the partly covered cells of a crown, which close no sky.

A stamped object is not also a lit prop or a box ground cover keeps clear of:
its cells do both, so it is never counted twice, and **Affects lighting** does
nothing more for it. The model component's **Stamped** switch (`stamp: false`)
leaves an object out. Its model's two stamp materials are its asset's
`voxelStamp` (made on its first stamp when not set), set in the model's
**Stamp** section of the asset Inspector (the Project window → the model):
the material of its **whole cells** and of its **partial cells**, each a
ground or construction voxel material (one `setAssetOptions` each), or
**clear**, so the next stamp makes two plain ones from the model's colours.
A dressing's large species are stamped the same way ([Large
species](dressing.md#large-species)).

### Light in a voxel world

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

It runs at every [lighting tier](debugging.md#lighting-tiers) on WebGPU (the
tier's `voxelLightVolume` settings: how far round the eye a pixel blends
the cells round it, how many lamps a cell lists, how long it refines). On
WebGL 2 there is no volume: worlds keep the flat ambient term. The editor's
Scene view does not run it; Play and exports do. For a comparison a page's
query overrides the tier: `?voxelLight=off` or `?voxelLight=volume`.

## Streaming and memory

- **The focus.** A world loads round where the live camera looks (its
  target, else the camera itself); with no camera, round the first object
  naming the world. Colliders are kept round the focus and round every
  player character, so a character far from the camera still stands on
  built ground.
- **Nothing to fall through.** A character over voxel ground that has not
  loaded yet waits there until the ground's colliders are in, then lands.
- **Reads.** Chunks are read from the world's files nearest first, a ring
  of ground ahead of a moving camera read before it gets there. Loading,
  decoding and building meshes happen in background workers; drawing
  happens on the page.
- **One memory budget a world** (768 MiB, the low tier's budget, until
  the page reports its quality level; then the level's tier's, above)
  holds everything the world keeps: its loaded cells, the game's changes,
  the meshes and shading data of every distance level, and the colliders at what the physics engine
  spends on them. Over budget, the farthest chunks go first, and loading
  stops short of them until there is room again. The game's own changes are
  never dropped to make room (a chunk that leaves gets them back when it
  loads again): a game that changes a great deal keeps a smaller ring
  loaded instead. This budget is the
  world's own, apart from the project's streaming budget for terrain tiles
  and block chunks ([streaming and budgets](../concepts/streaming-and-budgets.md)).
- **There is no count limit** on a world's size, chunks or changes; the
  budget is the only bound.
- **Far from the origin.** Voxel draws stay steady kilometres out (each
  chunk is placed relative to the camera in double precision); physics
  stays in world coordinates.

## Distance levels

A world is drawn in less detail the further it is from the camera and the
player characters, so a large view costs a fraction of drawing every cell:

- **Three rings.** Within 64 m (by default, at the low tier) the world is
  drawn at full detail, from its 0.5 m cells. Out to 128 m it is drawn as if
  its cells were 1 m, past that as if they were 2 m, up to the load ring. Set
  the distances with the component's **Detail levels** (`levels`); the quality
  level scales them (above). A ring is measured
  across the ground from the camera's focus and from every player character,
  and full detail always reaches 8 m past the collision ring.
- **What a game sees.** Far away the shapes are coarser: a slope or a cliff
  keeps its line, small bumps, one-cell spikes and pits leave, and a
  one-cell wall, floor or roof is drawn as thick as the level's cell, so a
  house keeps its walls and roof and looks a little larger. A sloped roof
  stays one smooth slope at every distance, its eaves at one height. Kit
  pieces (edges, corners, roof edges, damage) are drawn only at full
  detail; from the 1 m ring out the edges are plain square voxels; fences
  and lone posts thinner than the level's cell leave; damage shows near by
  only.
  The ground's colours are the same at every distance.
- **Changing level.** A ring moves with the camera and switches with 8 m of
  slack, so standing still at its edge does not flip it. A switch happens
  between two frames, only once everything it needs is built: the old
  detail stays on screen until then, and the two levels are joined without
  cracks.
- **Edits far away.** A change in a coarse ring shows there too, a few
  frames later than it would at full detail (the coarse level is rebuilt
  after the full-detail one).
- **Collision is always full detail.** Colliders exist only in the collision
  ring, and they are built from the full-detail shape, never from a coarse
  level. Most open ground there collides as height grids (much lighter on
  the physics engine than triangles); cliff faces, overhangs, cave roofs and
  buildings keep exact triangles and boxes. Scripts' rays and sweeps hit the
  same ground the characters stand on.
- **Collision follows the characters.** The collision ring is kept round
  every player character and half a second ahead of each along the way it
  moves; round the camera only while the camera is not travelling fast (past
  40 m/s nothing stands on the camera's ground). Where a chunk has nothing
  drawn yet, its collision is built on its own, ahead of the drawing work,
  and the drawn chunk later takes it over with the same surface.
- **A coarse floor where collision is late.** Where a character's ground has
  no full-detail collision yet, it stands on a floor made of the far field's
  2 m ground (the world's far cache) instead of hanging in the air. The
  floor lies on or a little above the 2 m ground; when the full-detail
  ground arrives it replaces the floor where it stood: a character on a
  higher floor drops onto it (usually a few centimetres; where the 2 m cells
  closed a narrow gap or a cliff's foot, as far as the ground lies lower),
  one the full-detail ground holds inside it is lifted onto it. A character
  under the floor's surface where it is (at a cliff's foot the floor can lie
  metres over the ground, since it takes the higher ground's top; in a cave,
  under an overhang, or in a street under rooftops) is not given the floor:
  it moves only where full-detail collision lies right under it, and
  otherwise waits for its collision as before. A world without a far cache
  has no floor.
- Reading cells (`ctx.voxels`) always reads the full-detail cells, whatever
  ring they are drawn in.

### Relief

**Off by default on every quality level** (the owner's choice for now: fewer
triangles and a lighter mesher until the far field's bricks are done). No
relief mesh is made, streamed or drawn unless a quality level asks for it
with its own **Voxel relief**; the heights still shade every surface through
the normal maps and the height blend. What follows is what a level that sets
it gets.

Near the focus, surfaces are drawn **with relief**: their mesh is made finer
(per 8 m section of the world) so the vertex stage can move it inward by each
material's height (the albedo's alpha) times its **height depth**
(see [Voxel materials](#voxel-materials)), fading to none toward the relief
distance. What collides, what characters stand on and what scripts read stay
the plain surfaces: relief only ever recesses.

- **How fine, by quality level.** A quality level's **Voxel relief**
  (`voxelRelief`: 0, 2 = 25 cm, 4 = 12.5 cm or 8 steps a cell; absent: its
  tier's, 0 on every tier). At 0 no relief mesh is made at any distance; the
  normal maps still shade the heights everywhere.
- **How far.** The world's `levels.relief` (default 16 m, scaled by the quality
  level's own relief scale: medium 16 m, high 24 m; a level's **Voxel ring
  scale** scales it like every distance when the level sets one), changed at run time with
  `ctx.voxels.setRings({ levels: { relief } })`. The ring moves with the focus;
  a section turns relief or plain only where nothing of it is moved, and the
  sections that change swap in together between two frames, so its edge
  neither cracks nor pops.
- **Memory.** Relief has its own share of the world's stream budget (one
  eighth): the base world keeps the rest, so relief never pushes the world's
  own chunks out. When the relief meshes outgrow their share (a dense town at
  a fine setting), the relief ring shrinks to fit until the focus has moved
  on, and the displacement ends where it now stops.
- A material paint (material or wetness) never remeshes relief: heights and
  depths are shader data.
- **Where it is drawn.** Play (the simulation in its worker or on the page),
  exports, the editor's Scene view (at the view's quality level, round the
  point it orbits) and the voxel world page (the quality level's by default, none; `?relief=2` or `?relief=4` turns it on;
  `?relief=0` none; its **relief** switch, bottom right, draws the relief
  mesh flat to compare).
- **Shadows.** In Play and exports a voxel world's surfaces and kit pieces
  cast and receive shadows like any lit object: the sun's (its cached map,
  drawn again only where chunks change: an edit, or chunks arriving and
  leaving near the camera) and those of point, spot and area lights that
  cast (the shadow atlas: a lamp's tiles are drawn again when a change
  reaches them). The sun's shadow covers its light's **Shadow extent** round
  the camera, centred on the world's ground under the camera (the top solid
  cell there), so hills and caves are shadowed too. Past it, and in the far
  field, the sun is hidden by what stands toward it in the world's **sun
  heights**: the top of what is solid in each column round the camera
  (half-metre columns over 512 m from the near field, 4 m columns over 4 km
  from the far field), marched toward the sun into a shade line a column, so
  mountains shade valleys and houses the ground beside them. Inside the map's
  square the map shades and the heights add only what lies past its reach (a
  far mountain); across the square's edge one fades into the other. A shade
  line is a height field's: what stands over a column shades all of it, so
  past the map there is no sun under an arch, a bridge or eaves, nor through
  a window; near the camera it is read at the mesh's vertices, so its edges
  are as coarse as they are. Its samples are the quality level's lighting
  tier's (low 12, medium 16, high 24); a change (an edit, the far field
  arriving, the sun turning) is in it within 32 frames. Point, spot and area
  lights light the far field at the surface each pixel shows.
  `?voxelShadows=off` on the editor page draws Play without voxel shadows, and
  `?voxelSun=off` without the sun heights (to compare); the editor's Scene view draws the world without
  shadows. The voxel world page casts with `?shadows=1`. A relief
  chunk casts from its plain surfaces, not from the relief mesh: relief only
  ever recesses the surface, so the plain shape holds it, and the shadow map
  draws a fraction of the triangles. The relief surface looks its shadow up
  where the plain surface is. What is lost: the small shadows inside the
  relief itself (a stone's side in its own joint at a low sun); the
  surface's normals still shade it. `?reliefShadow=relief` casts from the
  relief meshes instead, to compare.

### The far field

Past the load ring the world is drawn by its **far field**, as far as the
world reaches: there is no distance past which nothing is drawn, and a
mountain kilometres away shows above the horizon. The far field draws the
world's coarser voxels (2 m cells and up, coarser with distance) from the
world's **far cache** as ray-marched distance bricks (or, as a fallback, meshed), which the backend builds beside the world (in the
project's `cache/` folder, never committed), keeps current with every edit
command, and an export ships with the world. A world's first build (minutes
for a world of kilometres) runs in the background: edits go on meanwhile and
are built into it when it lands, and the far field appears once it is there.
The far cache holds each node's bricks ready made (baked when it is built, and
built again for the nodes an edit changes), so a game only unpacks and uploads
them; a far cache from before baking still draws, its bricks made as the game
runs, and the backend builds it again.

- **Brick bake level.** A scene's voxel world chooses how fine its far cache
  bakes bricks (**Brick bake**, `bakeLevel`): 2 m by default, or 1 m, or
  0.5 m. The bake starts as soon as a scene asks for a finer level, after the
  far cache, a region column at a time on the backend's bake threads, while
  you keep editing. The voxel world's Inspector section shows it: per level
  the region columns baked of the world's, **baking**, **stale** (not done,
  not running), **paused** or **baked**, with **Pause bake** and **Resume
  bake** (a paused bake keeps the columns it wrote and goes on from them). A
  bake stopped part way (the backend stopped) goes on where it was, an edit
  bakes again only the bricks over what it changed, and an export ships the
  levels the scenes ask, whole (it waits for the bake like for the far cache,
  and says so if it had to ship without them).
  What it costs, measured on the 8 km test world: a km² of terrain 5.4 MB at
  2 m, 19.6 MB at 1 m, 71 MB at 0.5 m (town 3.8 / 10.6 / 30 MB); the whole
  world 355 MB, 1.4 GB, 5.0 GB, baked in 24 min, ~1.6 h, ~3.7 h on four
  threads.
  What it buys while playing: where the world is baked to 0.5 m for every
  region column round the camera, past the detail ring the baked fine bricks
  are read from the cache and uploaded, nothing is built (WebGL 2 draws them
  too, in the far palette's colours), the near field draws only its level-0
  ring, and the voxels are read only as far as the detail ring and collision
  need instead of the whole load ring. A tier holds baked 0.5 m bricks out to
  a set distance (low, medium and high 156 m) whatever its far detail says, so
  houses keep their window recesses and eaves farther out. Faster than 40 m/s
  no fine brick is read; they come back, nearest first, once the camera
  slows. A world baked to 1 m (or 2 m), and one whose bake is still under way
  or stale round the camera, draws as before the bake: its level-1/2 mesh
  rings past the detail ring and its whole load ring read, never 1 m or 2 m
  bricks where the rings draw 0.5 m. The baked levels are the world's: a
  scene asking 2 m of a world another scene baked to 0.5 m draws the baked
  bricks too. A world whose **Fine build** is `compute` builds the 0.5 m
  (and, at 2 m, 1 m) bricks the bake does not hold on WebGPU instead of
  keeping its rings: a 1 m bake plus `compute` draws 0.5 m bricks past the
  detail ring for a quarter of a 0.5 m bake's disk.

- **Mode and detail, by quality level.** A quality level's **Voxel far
  field** is `bricks` (default on every tier), `mesh` (the fallback) or
  `off` (nothing past the load ring); its **Voxel far detail** is how many
  pixels a far voxel may cover before finer ones are drawn (low 8, medium 4,
  high 3; smaller is sharper and draws more).
- **Bricks.** Each far node is kept as a sparse distance field (8³-cell
  bricks where its surface passes), built from the faces of the next finer
  level's voxels so roofs, rocks and ledges a voxel or two across keep a
  body, and part-full ground cells count by their fill, so a gentle slope
  stays a smooth slope instead of contour bands of the voxel steps while a
  cliff or a scarp keeps its edge; each sample carries its colour and a soft
  ambient occlusion, baked when the node is built. The GPU draws a box a node and marches each
  pixel's ray through the node's bricks to the surface: smooth slopes, no
  triangles, and it writes the surface's own depth.
- **Meshes (the fallback).** `mesh` draws each far node as triangles
  (terraced, like the near ground) from its coarse voxels. Both modes take
  the material's colour, light the same way and hand over to the near field
  the same way; a mode switch makes every far node again and swaps it in
  node by node.
- **Where it meets the near field.** The far field draws under the near
  field and is hidden wherever the near field draws, chunk by chunk, so
  ground the near rings have not streamed in yet shows its far stand-in,
  never a hole; along the near field's edge both draw for one chunk, the far
  field behind all of the near field there, so the near ground always wins
  where it has geometry and the far field only fills gaps.
- **What it shows.** Each far voxel takes its material's colour (its texture
  set's mean colour where it has one) and its wetness; kit pieces, relief
  and openings narrower than 1 m are not drawn there. A game's runtime edits
  (`ctx.voxels`) show in the near field only; edit commands reach the far
  field too.
- On the voxel world page, `?farField=bricks|mesh|off` and `?farError=` (pixels)
  override the quality level's; `?farShow=0` keeps the far draws hidden.

Limits today:

- **A rare gap between levels.** Where two caves meet in a saddle that the
  two levels join differently, a small hole (about 1 × 5 m) can show at a
  level boundary inside the cave.
- **Far field cost.** From the 8 km test world's town at medium the bricks
  hold about 44 k bricks in ~164 MB of GPU memory, which grows as the view
  travels and is not given back yet; they take about 50 s to fill after a
  world opens (the meshes ~15 s, with ~5 M triangles), and a fast flight
  drops a few frames while new nodes land. A larger **Voxel far detail**
  draws fewer.
- **Where the near field ends.** Within the near field's outermost chunk
  the far field draws too, and where its coarser surface lies higher it can
  show in front of the near ground there.
- **A camera under a coarse surface.** Flying low and fast, the camera can
  be under the surface of a coarse far stand-in (the near field not drawn
  there yet). The far field then shows what lies past that stand-in's solid,
  or, where the view never leaves it, a flat patch in the ground's colours,
  not the stand-in's cells seen from inside.

## In the editor

- **The Scene view draws the world** of every `voxelWorld` object in the
  open scenes, streamed round the point the view orbits (no colliders in
  the editor). Adding the component shows the world and deleting the
  object removes it at once, with no reload.
- **Edits show without a reload:** every applied `editVoxels`, and every
  undo or redo of one (from any client, or an AI agent), reaches the open
  editor, and the Scene view rebuilds the chunks it changed.
- **Edit → Undo / Redo** (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) take voxel strokes
  back and apply them again in turn with the scene's edits (below).
- **The world editor** sculpts and paints a world's ground with brushes,
  fills hollows with fog, makes water bodies and starts road, path and river
  splines (select the voxel world object, **Edit world**):
  [The world editor](world-editor.md). Edits are also sent by the voxel world
  page or over the API (below).
- **The structure editor** (select a structure object, **Edit structure**)
  has four columns: **Shape** (corner and edge handles, the storey arrow,
  the turn knob, Extend for a wing, the structure's settings), **Hand
  edits** (dig, add, paint its own cells), **Openings** (a door or window
  size, a ghost on the wall under the pointer, a click places it; click to
  select, drag its handle along the wall, Delete) and **Stairs**: pick the
  storey a flight climbs from, then on that storey's floor drag from where
  the stairs start toward where they climb. The flight's foot is the cell
  pressed and it climbs the drag's longer way, a storey's height in steps
  of one cell (the drag's length only shows the way); its ghost is red where
  the building's checks refuse it (into a wall, out of its polygon, over
  another flight, from the top storey) and the reason is said, nothing sent.
  Click a flight to select it, drag it to move it by whole cells, Delete (or
  the list's delete) removes it. Each change is one `setComponent` of the
  structure's `stairs` list, one undo step; MCP sends the same.
- **The voxel world page**, `/voxel-world.html?project=<id>&world=<name>`
  (optionally `&at=x,y,z`, `&renderer=webgl2`), opens one world on its own:
  drag to orbit, wheel to zoom, W A S D to move; a click digs a 1 m ball,
  shift-click adds one of the material picked bottom left (the picker lists
  the project's voxel materials only; with none it adds voxel id 2), Z is
  the project's one undo (it takes back the project's newest edit: a scene
  edit taken back shows nothing on this page). It sends the same commands as any client and
  never writes a file itself. It reads the material records again when the
  window gets the focus back.

## Edits: `editVoxels`

A world's files change through command ops, which the editor's pages
and MCP (`tl_command`) send alike:

- [`editVoxels`](../reference/ops-detail.md#op-editVoxels)
  `{world, command}` applies one **stroke**: a brush drag (`brush`: a
  sphere, box or cylinder through one or more points, to `place`, `add`,
  `dig` or `paint`, or to `smooth` or `flatten` what is there), a box
  `fill`, a `stamp`, a `flood` (a liquid or a gas filled to a level), a
  `copy` of a box of cells to another place (below), or exact cells
  (`set`, `dig`). The command format:
  [`VoxelEditCommand`](../reference/types-s-v.md#type-voxel-edit-command).
  **Positions here are cells (0.5 m), not metres.** A command names its
  format version: `"v": 4` for everything on this page (`"v": 3` for all
  but `copy`); `"v": 2` and `"v": 3` commands are read as before.
- `writeKitTestScene` (below) writes the kit test scene as one stroke.

An answer gives the world's new `revision`, the `cells` changed, the
changed `chunks`, the `box` of cells it can have touched, the rewritten
region files, how many of the world's edits can be undone and redone
(`undoable`, `redoable`) and the `stroke` it made; the
connected editor gets the same as a `voxelsChanged` event. A Play the
editor runs hears it too when it streams that world: the editor passes the
change on, and Play reads the changed chunks (and the changed large-plant
tiles) again, as the Scene view does, so an edit made in the editor or by an
agent shows in the running game within a moment, and a save the game makes
after it names the world's files as they are then. A structure placed, moved
or grown taller while Play runs shows when Play starts again. Over MCP, a dig
of a 1 m ball at cell (0, 4, 0):

```json
{"op": "editVoxels", "args": {"world": "slice", "command":
  {"v": 2, "grid": 0, "kind": "brush", "shape": "sphere", "size": [2, 2, 2],
   "points": [0, 4, 0], "mode": "dig", "smooth": false}}}
```

- **Flood: a liquid or a gas to a level.** `{"v": 3, "grid": 0, "kind":
  "flood", "seed": [x, y, z], "level": …, "value": {"material": …,
  "role": …}, "reach": …}` fills the open cells joined to the seed cell
  under `level` (a height in cells) with the value: a liquid (role 2: full
  cells, the top row filled to the level) or a gas (role 10: fog, at full
  density). With `"fade"` (metres, a gas only) the fog is at full density
  that far under the level and thins in a straight line to nothing at the
  level, so its top is soft. `reach` (cells) is how far the fill may run
  from the seed: sideways from its column, and downward in rows.
  - **It never spills.** A fill that would run past its reach or the
    world's edge is refused with `flood_leaks` and writes nothing; the
    error's `leaks` lists where, in metres (a place per 16 m of ground:
    `{at, kind: "reach" | "world", cells}`), the way a water body's leaks
    are told. Close the gap, lower the level or widen the reach, and send
    it again. `flood_blocked`: the seed cell is in ground, in a built
    cell or in another liquid.
  - **Air drains.** `"value": {"material": 0, "role": 0}` empties every
    liquid and gas cell the same walk reaches: the same seed and level
    take a flood back (and so does undo).
  - Water runs through fog and takes its cells; fog lies on water; one
    fog does not flow through another.
  - **A flood follows nothing.** Its cells are ordinary voxels: dig the
    bank back later and the water stays where it was. For a lake whose
    shore follows the ground, make a water body (below). A flood of fog
    over a lake leaves the lake as it is; a drain of a water body's water
    is filled again by the body in the same stroke.
- **Smooth and flatten** are brush modes (`"v": 3`, no `voxel`):
  `"mode": "smooth"` relaxes the ground's surface under the brush toward
  the mean of the ground round each column; `"mode": "flatten", "height":
  …` moves it toward a level plane at that height (in cells).
  `"smooth": true` on the brush gives a soft rim (the pull falls off
  toward the edge); `false` moves everything under the brush the whole
  way. The surface moves only inside the brush's own rows, new ground
  takes the material of the ground it rises from, and built cells (walls,
  floors, roofs, stairs) and the ground under them are left alone.
  `smooth` with a `voxel` naming a gas (`{"material": …, "role": 10,
  "wetness": 0}`) blurs that fog's density instead and touches nothing
  else.
- **Paint that keeps roles.** A `paint` whose `voxel` leaves `role` out
  (`{"material": …, "wetness": …}`, `"v": 3`) changes material and wetness
  and leaves every cell's role and shape: a brush over a wall's top and
  the roof beside it repaints both and each stays what it is. With a
  `role`, a paint writes that one role into every cell it covers.

- **Water bodies follow a stroke.** A stroke inside a water body's reach
  (a `waterBody` object: a seed, a `level` in metres, a liquid `material`,
  a `reach`, default 256 m) also writes the body's water in the same
  stroke, after the edit: dig a bank back and the shore follows, and one
  undo takes back the dig and the water together. The answer's `water`
  names the cells' `box`, `chunks` and `parts` (the liquid part alone) and
  each body's state (`filled`; `breached` with the places it leaks, the
  basin then holding no water: nothing is ever written past the reach;
  `seed_blocked` when the object stands in solid ground). Making, changing,
  moving or deleting a body (`createEntity`, `setComponent`,
  `setTransform`, `deleteEntity`), or a structure inside its reach, writes
  its water as part of that command's one undo step; deleting a body takes
  its water with it. The world's route answers each body's state under
  `bodies`. Exports ship the water, never the body's record; nothing
  regenerates while a game runs.

- **Roads, paths and rivers along a spline.** A `spline` object with a
  `voxels` section (`kind`: `road`, `path` or `river`; `material`: the
  surface's voxel material, or a river's liquid; `bed`: what lies under a
  road and its depth, or a river's bed material and its depth, default
  1 m; `shoulder`: a `width` and a `slope`, how the sides are cut down or
  filled up to the ground; `clear`: metres of air above, a road through a
  hill) writes into the voxel world its scene's `voxelWorld` object names
  (a scene naming none or two is refused). The per-point widths are used,
  and a river's surface follows the curve's height; where a river runs
  into a water body's reach under its level it is written as the body's
  water at that level, so the two meet. The backend keeps what the spline
  replaced (`structures/<object id>.tlvo` in the world's folder, never
  exported): moving a point, changing a width or the section, or deleting
  the spline gives that ground back and writes the new course, one undo
  step with the edit; the Inspector's spline section has named pickers
  and says how many cells it holds. A cell dug, added or painted by hand
  since it was written is kept where the spline still writes there and the
  fit rule allows (a hole in a road stays when the road is widened), and
  left as it is (and reported, marked red in the view) where the spline no
  longer runs. Water bodies round a spline it writes follow in the same
  step. The heightfield `terrain` section of a spline works as before.

- **Copy and paste: a box of cells.** `{"v": 4, "grid": 0, "kind": "copy",
  "min": [x, y, z], "max": [x, y, z], "to": [x, y, z]}` copies the cells of
  the box from `min` to `max` (both included) so that the box's min corner
  lands on `to`, in the same grid (`grid`: the world's 0, or a structure's
  own; never from one grid or world to another). Options: `"turn": 1`, `2`
  or `3` quarter turns about up (counter-clockwise seen from above: a cell
  at (x, z) of a box W cells along x lands at (z, W − 1 − x), and the box's
  x and z sizes swap), `"mirror": "x"` or `"z"` (across the turned box's
  middle), `"move": true` (the cells left behind become air: a move), and
  `"skipAir": true` (the box's air writes nothing, so what stands there
  stays). Every cell of the box is read before any is written, so a move
  by a few cells onto its own box is exact. It copies the world's own
  cells: a stamped prop's cells belong to its object and large plants to
  their dressing, so neither is copied; a water or fog body the copy
  reaches follows it in the same step. Nothing is kept between commands:
  to paste again, send the box again. A copy counts the chunks of both
  boxes against the one-stroke bound (`over_budget`), however far apart
  they are. In the editor this is the world editor's
  [Select rail](world-editor.md#select-copy-and-paste).

- **The world's revision.** A world keeps its own revision, apart from
  the project's: `expectedRevision` is optional on a voxel op, and when
  given it is the world's (a stale one is refused with `revision_conflict`
  and the world's `currentRevision`, as a project op is).
- **Refusals:** `no_change` (the stroke changed no cell), `outside_world`
  (it reaches past the world's bounds), `over_budget` (one stroke too large
  to undo, about 64 MiB of undo; a flood counts its whole reach, so about
  60 m of it at most), `flood_leaks` and `flood_blocked` (above),
  `revision_conflict`, `world_not_found`,
  and `invalid_args` naming the bad field. A request id sent again answers
  once and applies nothing.

## One undo for scene and voxels

The project has one undo line: every scene edit and every voxel stroke, in
the order they were made. `undo` and `redo` (Edit → Undo / Redo, Ctrl+Z,
Ctrl+Shift+Z or Ctrl+Y in the editor; `tl_command` `undo` / `redo` with the
project's `expectedRevision` over MCP) step its newest edit, whichever kind
it is: move an object, dig, move it again, and three undos take back the
second move, the dig and the first move; three redos do them again in
order.

- **Redo is exact.** An undo keeps the voxels it took away; a redo writes
  those back (no brush is run again). A stroke's undo and redo are each a
  new revision of the world and rebuild what an edit would (meshes,
  collision, far cache).
- **A new edit of either kind ends the redo of both** (one line, the usual
  rule).
- **The answer** of a stroke's step is `{ok, op, revision (the project's,
  unchanged), voxels: the world's answer}`; a scene step answers as before.
- **Whose line.** The line is the backend's, for the project, shared by
  every client (the editor, other tabs, MCP agents), as the project
  history always was; a reconnecting editor reads its depths. It lives in
  the backend process: after a backend restart nothing is undoable, as
  before. An undo pressed before the editor has seen another client's
  scene edit is refused; another client's stroke does not move the
  project's revision, so it is undone like your own.
- **Strokes that are gone are skipped, never a wall.** A world whose files
  changed on disk (a checkout: it is read again and its undo records
  dropped), a world closed with its project or deleted, or a stroke whose
  record is lost, no longer holds its strokes: the next undo leaves them
  out, says so (`skipped`, each with the reason; the editor's status bar and
  the Problems list show it) and steps the next edit. A project history
  started afresh (an external change taken in) keeps the strokes on the
  line.
- **Memory.** Undo and redo records share the world's undo budget (64 MiB
  in memory per open world, the rest spilled to the project's cache
  folder); no count of steps.
- Edits made this way change the authored world; a running game's changes
  never reach the files.

## Decals

Dirt, moss, stains and cracks on a voxel world are [decals](decals.md) and
whole-voxel material changes (paint a cell another material); voxels carry
no paint layer of their own. Both decal kinds mark a world in the Scene
view, in Play and in an exported game, on WebGPU and WebGL 2:

- **Projected decals** mark every surface of the world inside their box —
  terrain and construction faces at every distance level, and kit pieces —
  blended into the surface's material before it is lit. Use them for marks
  on terrain, for marks that must follow the surface whatever is dug or
  built under them, and for marks on kit pieces.
- **Clipped decals** are cut from the world's full-detail chunks (level 0,
  the near ring) and drawn as their own mesh. A dig, a build or a paint
  that changes a chunk under a mark cuts it again from the new surface
  (a few milliseconds a mark on a worker, 3–5 ms on this engine's test host; the old mark stays drawn
  until the new one is in, never both); a chunk drawn coarser (past the
  full-detail distance) has no clipped marks, they come back with level 0.
  Kit pieces take no clipped marks (they are instanced).

A world 8 km from the origin takes both: projected marks as exactly as at the origin, clipped marks within half a millimetre.
The voxel object's **Decal layers** choose which decals mark the world.

## Exports

An export ships each world its scenes name with all of the world's region
files, whole (about 4–10 MB per km² for the test worlds), and its far cache's
files (about half of that again with the baked bricks; 355 MB for the 8 km test world). An export waits up to two minutes for a far
cache still being built; past that it ships the world without one (the game
draws nothing past the load ring) and its warnings say so: export again once
the cache is built. Each file is checked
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

## Voxel kits

> **v1:** the case list (the role spec) and the texture layout are v1,
> approved by the owner; kit format 1 is final. A later format only adds
> fields, and a new case only adds a slot.

**Making one:** [Make a voxel kit and a material set](../guides/voxel-kits.md)
(Blender templates, one-click export, the kit check, a sample kit) and
[the slot sheets](../guides/voxel-kit-slots/index.md) (one page a slot: where it
sits, its envelope, which slots can share its mesh).

**What a kit is.** Cells store only a role (wall, floor, roof …), never
"corner" or "window sill". Walls, floors, stairs and flat roofs are plain
voxel faces: no piece ever stands on a flat face. A piece goes only where
faces meet, each its own instance a 0.5 m edge or corner: the engine reads
the cells round every edge and corner of a built cell and gives it a
**case** (an outer top, vertical or bottom edge, an inner one where a wall
meets a floor or ceiling, an outer or inner corner; where outer and inner
edges meet, as at a stair's side or a wall's foot on a wider foundation, the
outer or inner corner the shape there asks for), the ridge, eave,
verge, hip and valley of a sloped roof, and **damage** (the faces round a
damaged hole). Every case is a
**slot** of a kit (the case id is the slot's name): a kit fills a slot with
one or more 3D meshes, or leaves it empty, and **an empty slot draws
nothing** (that edge stays a plain voxel edge). So a kit can start empty:
check the textures on plain voxels first, then add pieces one slot at a
time. One mesh can fill many slots, each turned its own way. A material
**without a kit draws plain voxel faces**: there is no engine default kit.
What collides, what blocks walking and how much light passes come from the
cells, never from a kit's pieces, so every kit of a material type plays the
same.

**Roofs.** Roof cells laid as a 45° stair (each row one cell up and one
across) or a 1:2 stair (two cells along at each level, then one up) are
drawn as flat sloped planes over the steps, not as steps: gables, hips
(the planes meeting at an outside corner) and valleys (an inside corner)
all close; one roof keeps one slope. The roof is a slab half a metre thick
with its underside parallel to its top. Walls under a roof keep their
stepped tops (a gable shows its steps, with a small gap between each step
and the slope) unless the roof's kit sets **wall-top fill**
(`wallTopFill: true`): then a wall under a roof (or one cell under it) is
cut to that underside, so no step shows in the attic or under the eaves,
and a gable's end wall follows the slope. The roof shows its own material
up to the wall and the wall its own up to the roof: the two never blend.
A wall or chimney through a roof keeps its own faces. Characters stand and walk on the drawn
slope; light and walking routes still use the stepped cells. A flat roof,
or a stair of another slope, keeps its plain block faces. Pieces go along
the roof's edges only: ridge, eave, verge (the sloped gable edge), hip and
valley. A kit makes each of them once, for a 45° roof: on a 1:2 roof the
engine tilts the same piece onto the shallower slope. One verge piece
serves both sides of a gable (the other side is drawn mirrored).

**Damage:** a built cell's shape is its integrity (15
intact, lower damaged, air broken), shown in three stages its kit sets (the
default split below; a material without a kit uses it too):

| Stage | Integrity | Drawn |
|---|---|---|
| 1, cracks | 11–14 | the block with its edge pieces; its faces show a crack overlay, stronger as the integrity drops |
| 2 | 6–10 | not drawn: a hole with no edge pieces round it; each intact neighbour face toward it carries 6 pieces of its own kit's `damage-stage-2` slot, spread over the face |
| 3 | 1–5 | the same hole with 3 pieces of `damage-stage-3` a face |

A damaged cell with every face against solid stays a plain block. Whatever
its stage, it collides and is walked on as a whole block until it is air;
light passes it by its integrity (a cell at 5 lets two thirds through).
Damage shows in the nearest ring only (1 m cells and coarser are intact),
and terrain has none (its shape is its fill). How much damage a cell takes
and when is the game's to decide
([scripting it](../guides/voxel-scripts.md#change-set-dig-paint)); a smooth
build stroke always places whole blocks, so damage is only ever written on
purpose.

A voxel kit is one project item (its own file under `assets/voxel-kits/`,
a `voxelkit` in the project index) holding the detail pieces a material
type draws a world's cases with. It belongs to a material *type* (wood,
stone), never to one material, so every material of the type shares its
pieces. Make, change and delete one with `setVoxelKit {kit}` and
`deleteVoxelKit {voxelKitId}` (one undo each, the editor, MCP and scripts
alike); `queryGameConfig` (MCP: `tl_content_query target="game"`) lists
them as `voxelKits`.

- **`kitFormat`** is 1. A kit of a newer format is refused whole, as is any
  field this engine does not know; fields are only ever added.
- **`slots`**: per slot (case id), its `meshes`, one or more, each a
  `mesh` (`{assetId, digest, node?}`: a model asset and the SHA-256 of the
  GLB version it was made from, so it ships as every model does; pieces
  draw only near the camera, so there is no lower-detail mesh), a
  `rotation` (one of the 24 cube rotations, 0–23, absent 0: how the mesh is
  turned into the slot's case), a `weight` (absent 1) and `mirror` (true:
  the mesh is drawn mirrored across its case's run, its normal map
  flipped with it, so one carving serves a left and a right side). A slot left out
  is empty; a slot holds no empty list. Which of a slot's meshes a piece
  draws follows the project's **voxel detail seed** (the project setting
  `voxel_piece_seed`, 0 unless set) and the piece's place in the world, so
  a scene draws the same on every load; change the seed for another
  arrangement of the same meshes.
- **`jitter`** (0–4, absent 1): how far every piece of the kit (edges,
  corners, roof edges, damage) is moved into the solid and twisted, as a
  share of the engine's stagger (1: 1/64–1/32 of a cell in, up to 2°; 0: on
  the lattice), so a long rim does not read as a ruled line. Always into
  the solid, never out: no gap opens between a piece and its faces.
- **`damage`** (absent: the engine's stages): `stage1`, `stage2`,
  `stage3`, each `{min, max}` (an integrity range within 1–14, stages never
  sharing one; stages 2 and 3 also `pieces`, 1–16 a face) or `null` to
  leave that stage out (an integrity in no stage draws intact), and
  `crackTexture` (`{assetId, digest}`: an image asset whose red channel
  replaces the engine's crack pattern: 0 no crack, bright cracks show at
  the first crack stage, dimmer ones join as the integrity drops; one image
  covers a 4 × 4 m construction tile, laid on the build grid like the
  material's own texture, so cracked blocks side by side show one pattern;
  any size: read into 512² by the brightest texel of each, so cracks a
  pixel wide in a 4096² map, the base tile's 1024 px/m, still show; a PNG,
  imported as it is).
  For example
  `{"stage1": null, "stage2": {"min": 1, "max": 14, "pieces": 4}, "stage3": null}`
  makes every damaged block a hole with four pieces a face.
- **One texture set a kit**: every piece of a kit uses the same one
  material (one trim sheet or one material); a kit whose pieces use two is
  a kit-check error. Timber on stone is two kits. That material is the
  pieces' GLB material, as exported: its base colour, normal map and ORM
  (occlusion R, roughness G, metal B) images inside the file, which the
  model import extracts into KTX2 textures (streamed like any model's);
  a kit with a trim layout reads every map at the world-anchored U. A GLB
  whose material has no image draws a stand-in colour a kit; the voxel
  world page's `?trimDebug=1` draws the labelled UV debug textures
  instead of the sheets.
- **`gameData`** on the kit and on each slot: any JSON (break, sound,
  physics defaults). The engine keeps it, ships it and never reads it; a
  game's scripts read it.
- **`materials`** is the kit's own list of voxel material ids it draws, from
  before materials named their kit. A material record names its kit
  (`voxel.kit`, see [Voxel materials](#voxel-materials)) and decides for its
  id; the list still binds the ids no material record names (the kit check
  shows an info row, *Set the binding on the material*). **`trimLayout`** names the
  trim layout the pieces' UVs follow; **`sheetLayout`** instead declares the
  kit's own sheet (`{size, pxPerMetre, regions: [{id, kind: field, strip,
  profiled or cap, metres, y: [top, end], x (caps only)}]}`), so its
  strips run on along an edge and the kit check reads its regions. With
  neither, the kit uses no trim sheet (its UVs draw as authored). Voxel
  faces always use the 4 × 4 m tiling textures.

**How worlds draw them.** The voxel world page, Play, the Scene view and an
exported game draw every world with the project's kits: a cell's pieces are
its material's kit's meshes in the slot of each of its edges and corners
(where two roles meet, the higher one's kit dresses the edge — roof, wall,
pillar, stair, floor, foundation in that order, so a wall on a foundation
dresses its foot; where two kits of the same role meet, the edge stays
plain and the material blend draws the seam),
picked by the seed and the cell (an edit elsewhere never reshuffles them),
turned to fit and jittered by the kit. Pieces draw only in the near ring
(level 0); from the middle ring out the edges are plain square voxel faces.
The stagger is drawing only, collision never sees it. A piece wears its
cell's wetness as the surface does (darker, smoother, its fine relief
flatter; water never stands on a piece). Pieces are drawn per piece kind
for the whole near ring, not per chunk, so the draw count follows the kinds
in view, and each pass (the view, a shadow map) draws only the chunks it
sees; they draw after the world's surfaces, so a piece behind a wall is not
shaded. With [occlusion culling](occlusion.md) on, WebGPU also leaves out
each piece the walls in front hide (in the town about seven in ten);
WebGL 2 draws every piece of the chunks in view. Kit pieces wear their
kit's one texture set: the material of the kit's GLB (base colour, normal,
occlusion/roughness/metal), its images imported as texture assets; a kit
naming a trim layout reads them at the world-anchored U of its run faces. A
kit without images draws a stand-in colour. To check UVs, the voxel world
page's `?trimDebug=1` draws the layout's debug set instead (each region its
own colour and id, a 3 cm checker, a tick every 0.125 m along U). A kit mesh still loading draws when it arrives; one that fails
draws nothing (the page's status names it). In the Scene view an open
world follows a kit edit and a change of the voxel detail seed as they
are made.

Painting cells another material of the same kit (oak to pine of a wood
kit) only changes the shading; painting them a material of another kit (a
log wall to stone) also rebuilds the pieces of the painted cells.

**Kit check.** Every kit is checked when the project opens and after a kit
or a model it names changes; problems show in the editor's **Problems** (and
MCP's `tl_diagnostics`) as `voxel_kit_check` lines, one a rule:

- **error** — something draws wrong or not at all: a slot the case list
  does not have, a mesh whose model is missing, unreadable or has no such
  node, a piece whose pivot is off its cell (turned by its slot rotation),
  pieces using more than one texture set, trim rules T1, T2 and T4;
- **warning** — a mesh past half a cell round its cell, a mesh made from a
  model version the project no longer has; never an empty slot (every slot
  is optional);
- how many slots are filled, triangle counts and texture sizes are
  reported, never capped.

A kit passes when it has no error. Trim rules (T1–T7, T9, T10) run only for
kits with a trim layout: one naming the example layout `detail-trim` (marked
"(draft layout)"), or one declaring its own `sheetLayout` (marked "(the
kit's layout)" and checked against its own regions).

**Kit test scene.** `writeKitTestScene {world, origin [x, y, z], material}`
(the editor, MCP and scripts alike; one undo) empties a
box at `origin` and builds every case of the case list there from voxels,
all in `material`: a fixed sampler (a notched block for every edge and
corner case, a gable, a hip and an L-plan roof for the roof edges, a wall
with a cell at each damage stage), each case labelled at one cell that
has it. Pick a material your kit binds to see each slot drawn with its
meshes, and an empty one drawn as plain voxel edges. The answer lists each
label's cell, role and case; the voxel world page labels them
(`?kitScene=x,y,z,material`).
Writing the same scene again changes nothing (`no_change`).

## Voxel materials

A voxel material is an ordinary project material with a **`voxel`** part:
the same record dresses a prop and a wall, so there is one oak, not an
"oak (prop)" and an "oak (voxel)".

- **`voxel.id`** (1–4,095): the voxel material id cells store. Every world
  of the project shares the ids; two materials with one id are refused
  (`voxel_id_taken`).
- **`voxel.use`**: `construction` (grid-anchored tiles, 4 × 4 m by
  default), `terrain` (projected from three axes, 2 m), `liquid` or `gas`
  (fog, smoke: the material of cells with the gas role).
- **`voxel.gas`** (only with the use `gas`): `{color?, density?}`, the
  gas's colour (`"#rrggbb"`, lower case; white when left out) and its
  **full density** per metre (0–8, 0.5 when left out): what a cell of
  density 15 holds, a cell of density 5 a third of it. Fog as a whole:
  [Fog](fog.md).
- **`voxel.dressing`**: the dressing whose plants grow on its surfaces
  (grass, flowers, reeds, pebbles: [Dressing](dressing.md)). A dressing the
  project lacks is refused (`dressing_missing`); a liquid or a gas names
  none. An instance names its own, or grows its parent's.
- **`voxel.kit`**: the voxel kit whose pieces its edges draw (a kit the
  project has: `kit_missing` otherwise, and deleting a kit a material names
  is refused). A liquid or a gas has no kit. A material without one draws plain
  voxel edges.
- **`voxel.tileMetres`** (0.5–64 m) and **`voxel.heightDepth`** (0–0.25 m,
  the depth between its height map's white and black: sand shallow, rock
  deep). Where two materials meet, the one whose surface stands higher in
  metres shows (rock tops break through sand, sand fills rock's cracks), so
  a deep material wins over a shallow one with the same map values.
- **`voxel.blendMetres`** (0–0.5 m; absent: the world's **Material blend**,
  0.25 m by default): how far it blends into a neighbouring material. Where
  two meet the smaller wins, from both sides, so cut stone stays crisp beside
  soft grass; 0 draws hard cell lines. The Inspector's voxel section has it
  as **blend m**. A change is live and remeshes nothing.
- **`voxel.surfaces`**: `{wall, floor, ceiling}` texture sets, each
  `{albedo, normal, orm}` (plain texture assets: the albedo with the
  **height in its alpha** (white the surface, black `heightDepth` below it;
  an albedo without one gets a height from its brightness, as on
  [layered surfaces](../guides/height-in-alpha.md)); a tangent-space normal
  map with green up, its alpha unused; occlusion, roughness and metalness in
  R, G and B, and in its alpha the **glow mask**, below); floor and ceiling use the wall's when left out. A set needs its albedo; a normal or ORM map left out is
  flat. All textures of the sets should be one size (the engine joins them
  into arrays): a construction tile is authored at 4096 × 4096 for its
  4 × 4 m wall, the image's top up the wall.

- **Glow**: the material's **Glow colour** (`params.emissive`) and **Glow
  strength** (`params.emissiveIntensity`, 0–16), the same two fields meshes
  use. A voxel surface of a glowing material draws its glow times its colour
  (so it keeps its texture), blended into its neighbours as its colour is,
  and with the [voxel light volume](#light-in-a-voxel-world) (WebGPU) it lights
  the surfaces round it softly: there is no shadow from a glow and no
  highlight (add a lamp for a crisp pool of light). A switchable glow is two
  materials (the lit one an instance of the unlit with its own voxel id and a
  glow): the game changes the cell's material. Nothing glows past the mesh
  rings (the far field). A record edit is live.
- **Glow mask**: to make only parts of a surface glow (the cracks of a lava
  rock, the lit panes of a window texture), put the mask in the alpha of the
  occlusion-roughness-metal map: white glows fully, black not at all, grey
  in between (linear). An ORM image without alpha, a set without an ORM map
  and a material without a set glow whole. The mask changes only what is
  drawn (and so the bloom); the light the glow gives the room is its glow
  times the mean of what it draws, which the engine measures from the
  textures when they load (never set by hand), so a finer or coarser mask
  with the same mean lights the room the same. Paint the mask so it tiles
  like the rest of the map (an edge left white on one side and black on the
  other draws a thin glowing line at the tile's seam); a sharp mask costs
  more file bytes (a crack mask with hard edges +19 % on a 1024² ORM) and no
  GPU memory where the GPU takes BC7 (the arrays' format with or without
  alpha).

Any material may also carry **`physical`** (a profile and the numbers it
changes: `density` kg/m³, `friction`, `restitution`, `flowRate` for
liquids) and **`gameData`** (any JSON the game reads, such as a footstep
sound or block health; the engine never reads it). **Physical profiles**
hold the shared numbers: the engine has earth, glass, lava, metal, stone,
water and wood; `setMaterialProfile {profile: {profileId, name, density?,
friction?, restitution?, flowRate?, gameData?}}` adds the project's own (one
with an engine profile's id overrides it field by field) and
`deleteMaterialProfile {profileId}` removes one. A number a material leaves
out is its profile's, else density 1000, friction 0.5, restitution 0. A
build ships each material's physics with its profile's numbers filled in.

**Variants** are material instances: an instance takes its parent's
physics, game data and voxel fields and changes any. A voxel variant gives
its own `voxel: {id, …}` (an id is never inherited); an instance without a
`voxel` part is a mesh-only variant.

All of it goes through `setMaterial` (the editor, MCP's `tl_command` and
scripts send the same command; one undo).

**In the editor**, the material's Inspector has a **Voxel use** section:
its badges, the use (none, construction, terrain, liquid, gas; on an instance,
"a variant" with the parent's use), the voxel id (a new voxel material gets
the smallest free one), the kit, the tile in metres and the height depth,
and for a gas its colour and full density.
Wall, floor and ceiling texture sets are set over the API for now. The
project window shows each material's **badges**: `mesh` (draws on meshes),
`voxel` (has a voxel use: voxel tools list it), `kit` (its edges draw a
kit's pieces), `liquid`, `decal`, `graph` (a node graph that compiles its
own shader). Search with **`f:<badge>`** to list the materials that have it
(`f:voxel`, `f:kit stone`; several narrow it); MCP's index query takes
`badges: [...]`.

**What the world draws.** Each voxel id draws as its material record says:
its texture sets, its colour (the material's `color`: it tints the sets;
leave it out, or white, to draw them as authored), its tile (`tileMetres`,
on walls and terrain alike; a tile that does not divide the 512 m texture
phase is drawn at the nearest one that does, 3 m as 2.994 m) and its relief
depth. Construction faces looking up draw the floor set, faces looking down
the ceiling set, every other face (walls, roof slopes) the wall set, laid
on the build grid so a course at 2 m sits at 2 m on every wall; terrain
draws its wall set from three axes. Neighbouring materials blend in the
shader, their normal maps too. An id no material names, or a material
without sets, draws a flat colour (its stand-in's, or its `color`). A
material edit rewrites the world's material table only: nothing is derived,
meshed or uploaded again (the Scene view, Play, an export and the voxel
world page alike); a changed texture set loads the arrays again, and the
world keeps drawing the old ones until the new ones are there. The voxel
world page's `?patterns=1` draws the old test patterns instead.

**Texture detail by quality level.** Author one set, at 1024 texels a
metre (4096 × 4096 for a 4 × 4 m wall). Each quality level keeps the arrays
resident down to its **Voxel texel density** (`voxelTexelDensity` on a
[quality level](../reference/content-blocks-environment.md), 64–4096 in
powers of two; else its lighting tier's: low 256, medium 512, high 1024
texels a metre), so a 4096² set is drawn from its 1024², 2048² or 4096²
level. Within that the arrays stream like any large texture: the page's
[texture budget](tuning.md) (`texture_budget_mb`) keeps what fits, the
nearest surfaces' need first, and the smallest levels (128² and below)
always stay. Changing the level while the game runs drops the levels above
the new cap at once or streams the finer ones in, drawing the old ones
until they arrive, without a reload; Play, an export, the Scene view and
the voxel world page (`?quality=low|medium|high`, `?textureBudget=MiB`)
keep them the same way. A build ships each array cut into its mip levels,
as it ships any streamed texture.

**Scripts read the records:** `ctx.voxels.materialAt(x, y, z)` gives the
material of the voxel at a point and `ctx.voxels.materialOf(id)` the one a
voxel id is: `{id, materialId, name, use, kit, physical: {profile?,
density, friction, restitution, flowRate?}, gameData}`, as the build ships
it (null where the world is not loaded, the cell is air, or no material
has the id). Use it for footsteps, how much a block takes to break, or
what a liquid does. The engine itself reads none of it: chunk colliders
keep one friction (a triangle-mesh collider has no friction per
triangle).

## Not built yet

These come later; worlds made now keep working when they arrive:

- **Kits**: a kit page in the editor (slots assigned by drag and drop; for
  now through `setVoxelKit`); the fringe pieces where buildings meet the
  ground.
  How to make a kit today: [Make a voxel kit and a material set](../guides/voxel-kits.md).
- **Materials**: texture sets in the material Inspector (set over the API),
  and the physical section in the Inspector (profiles are set over the API).
- **Lighting**: the far field's bounce light, and what reads the light
  coverage props stamp; culling and navigation over voxels.
- **Structures** that move (a ship, a moving building). Over MCP an agent
  makes, edits and reads a world (`tl_content_query target="voxels"`):
  [Build a voxel world through MCP](../guides/voxel-world-agent.md); rooms
  and paths are read in a running game.
- **Plants**: trees, bushes and rocks placed by rule (a dressing's `large`
  species are stored and not placed yet), and ground cover farther than
  40 m from the camera.
- **Fog**: lit, drifting fog and fog seen from far away
  ([Fog](fog.md#limits-of-the-plain-look)).
- **Converters** from terrain and block layers, and `ctx.grid` over voxels
  ([migration note](migration.md#voxel-worlds-beside-block-layers-and-terrain)).
