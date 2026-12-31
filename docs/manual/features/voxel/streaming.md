# Streaming, levels and the far field

A world is never loaded whole: it streams round the camera and the player
characters, is drawn in less detail with distance, and past its load ring
by its far field, as far as it reaches. The distances are the `voxelWorld`
component's ([Create a world](creating.md#the-voxelworld-component)). Part
of the [voxel chapter](index.md).

## Streaming and memory

- **The focus.** A world loads round where the live camera looks (its
  target, else the camera itself); with no camera, round the first object
  naming the world. Colliders are kept round the focus and round every
  player character.
- **Every player.** A player far from there keeps the ground round their own
  character loaded, about 90 m with the default collision distance, so everybody
  can go where they like. In an [online game](../playing-online.md#block-worlds)
  the server does this for all of them, and each machine for its own. Characters
  nobody plays wait where nothing is loaded.
- **A paused game** goes on loading: what was still on its way arrives behind
  the pause menu, and a distance changed in the
  [graphics menu](../graphics-settings.md) shows at once.
- **Nothing to fall through.** A character over voxel ground that has not
  loaded yet waits there until the ground's colliders are in, then lands.
- **Reads.** Chunks are read from the world's files nearest first, a ring
  of ground ahead of a moving camera read before it gets there. Loading,
  decoding and building meshes happen in background workers; drawing
  happens on the page.
- **A network that drops.** What cannot be reached (a line that drops, a
  server that restarts) is asked for again every two seconds for as long as
  it is wanted: the ground and the far view come in once the line is back,
  and the console says once that the world cannot be read just now. A file
  that is not there or is damaged is not waited for: its ground stays
  missing, and Problems names it.
- **Workers.** A page uses all of the machine's threads but three for this,
  at most 12 (an 8-thread laptop gets 5, a 16-thread desktop 12); the
  worlds open at once share them, and the project setting `voxel_workers`
  lowers the count, never raises it. A heavy chunk (dense, with many kit
  pieces) is built as several shorter jobs and shown once whole, so no job
  holds a worker for long and nothing draws half built. In the editor,
  while Play runs with the Game view in front, the Scene view hands its
  workers to Play and takes them back when it comes to the front again.
- **One memory budget a world** (768 MiB, the low tier's budget, until
  the page reports its quality level; then the level's tier's, above)
  holds everything the world keeps: its loaded cells, the game's changes,
  the meshes and shading data of every distance level, and the colliders at what the physics engine
  spends on them. Over budget, the farthest chunks go first, and loading
  stops short of them until there is room again. The game's own changes are
  never dropped to make room (a chunk that leaves gets them back when it
  loads again): a game that changes a great deal keeps a smaller ring
  loaded instead. This budget is the
  world's own ([streaming and budgets](../../concepts/streaming-and-budgets.md)).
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
  detail: they dissolve over the last few metres of the detail ring
  (about 41–45 m at low) and none are drawn past it, so a street's trim
  thins out instead of cutting off in a line (their shadows stay whole);
  from the 1 m ring out the edges are plain square voxels; fences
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

## Relief

**Off by default on every quality level** until its cost is known on players'
machines. A player turns it on with **Surface relief** in the
[graphics menu](../graphics-settings.md), and a quality level with the setting
of the same name in Project Settings → Quality (`voxelRelief`); on a game
page `?voxelRelief=4` (or 2 or 8; 0: none) sets it for every level, to
compare. Without it the heights still shade every surface through the normal
maps and the height blend.

With it, the walls, floors and ceilings near the camera are **carved**: the
graphics card splits their faces into small triangles and moves these inward
by each material's height (the albedo's alpha) times its **height depth** (see
[Voxel materials](materials.md#voxel-materials)). Joints, gaps and chips are
then really there, so the outline of a building's corner, a window's edge or a
step breaks at every joint, and outer corners look worn round. What collides,
what characters stand on and what scripts read stay the flat surfaces: relief
only ever recesses. It needs WebGPU.

- **What is carved.** The full cells of construction: walls, floors, ceilings
  and pillars, built in the world's own blocks or by a
  [structure](structures.md), wherever that stands, however it is turned and
  while it moves (a ship, a lift). Terrain, roof planes, kit pieces, liquids
  and the broken cells [round a hole](breaking.md#the-edge-of-a-hole) are not.
  Where a carved face meets one of those, it comes to rest over some
  centimetres, so nothing gapes; an edge that wears a kit piece stays straight
  under it. A material whose albedo has no height is drawn flat.
- **How fine, by quality level.** `voxelRelief`: 0, or 2, 4 or 8 points along
  16 pixels of the picture (absent: its tier's, 0 on every tier). So a wall is
  split by how large it is on screen, never finer than a point every 4 mm, and
  where a material's depth covers only a pixel or two, hardly at all.
- **How far.** The world's `levels.relief` from the camera (default 16 m,
  scaled by the quality level's own relief scale: medium 16 m, high 24 m; a
  level's **Detail distance** scales it like every distance when the level
  sets one), changed at run time with
  `ctx.voxels.setRings({ levels: { relief } })`. The carving fades out over the
  last 4 m, so it neither ends in a line nor pops.
- **What it costs.** **Measure GPU** in the [profiler](../profiler.md) (also in
  an exported game's overlay) reads it on the machine it runs on: `relief`, the
  milliseconds a frame takes longer than with flat walls.
- **Memory.** About 7 MB on the graphics card, whatever the world. Nothing is
  rebuilt or sent as the camera moves; a change to a wall sends that section's
  faces again. Where a dense town holds more faces than fit, the farthest
  chunks stay flat.
- A material paint (material or wetness), another height map or another height
  depth shows at once and rebuilds nothing.
- **Where it is drawn.** Play, exports and the editor's Scene view (at the
  view's quality level; a change of that level's **Surface relief** shows there
  as you make it). The voxel world page draws none.
- **Marks on a carved wall.** A [projected decal](../decals.md) (a bullet
  mark, a stain) runs over the stones and through the joints between them, and
  the wall round it stays carved; a clipped one lies [over the
  joints](world.md#decals).
- **What draws a chunk flat.** A [see-through](../rendering.md#see-through)
  circle that opens in it for someone behind it: the whole 16 m chunk is drawn
  flat until that closes, and the walls beside it come to rest toward it.
- **Shadows.** In Play and exports a voxel world's surfaces and kit pieces
  cast and receive shadows like any lit object: the sun's (its cached map,
  drawn again only where chunks change: an edit, or chunks arriving and
  leaving near the camera) and those of point, spot and area lights that
  cast (the shadow atlas: a lamp's tiles are drawn again when a change
  reaches them). The sun's shadow covers its light's **Shadow extent** round
  the camera, centred on the world's ground under the camera (the top solid
  cell there), so hills and caves are shadowed too, and what stands up to
  100 m from there toward the sun shades it. Past it, and in the far field,
  the sun is hidden by what stands toward it in the world's **sun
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
  shadows. The voxel world page casts with `?shadows=1`. A carved
  wall casts from its flat surfaces: relief only ever recesses the surface, so
  the flat shape holds it, and the shadow map draws a fraction of the
  triangles. The carved surface looks its shadow up where the flat one is. The
  small shadows inside the relief itself (a stone's side in its own joint at a
  low sun) are not in the map; near the camera the
  [contact shadows](../lighting.md#contact-shadows) of the medium and high
  levels draw those of joints more than a centimetre or two deep.

## The far field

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
runs, and the backend builds it again. A far cache from before the far keep
rule (format 5 or older), or from before its region column files (format 6),
is not read: the backend builds it again once, the far field appearing when it
lands.

**What a far build costs, and stopping one.** A build writes each region column
(256 m) to the cache's `columns/` folder as it is made, then the levels and
bricks from those files, a file at a time: its memory is about one region
column's nodes and one level file's, whatever the world's size (a 10 km world
no longer needs gigabytes). Each column file is named with a key of what it was
built from (the column's region files, the structures over it, the sea over
it), so a build only makes the columns that changed: a build cut part way (the
backend stopped) goes on from the columns it wrote, and a far cache left behind
its world (an edit's far update lost to a restart) is built again for the
changed columns only, the bricks no changed column reaches kept. The columns run
on the backend's bake threads (up to four). The far bake route
(`POST …/voxels/<world>/far/bake`) pauses a whole far build as well as a finer
bake (`{"run": false}`: its columns stay), resumes it (`{"run": true}`: it goes
on from them) or cancels it (`{"cancel": true}`: the build stops and its folder
is removed; it stays paused until resumed). Paused, the far cache does not
follow the world's writes either (each write answers it stale), and the pause
holds through a scripted build: imports, other whole-world writes and
`renameVoxelWorld` keep it (a rename moves it to the new name); deleting the
world or closing the project drops it. Resumed, a stale cache is built whole
once. The pause is held in the backend's memory only: a backend restart forgets
it. The editor shows these buttons for
the finer bake only. While a build runs, the far route's answer names how many
region columns are written and whether it is paused. The column files add
about a fifth to the cache's size and are never shipped.

**While you edit.** The far cache follows a change by itself, a moment after it
(0.25 s without another change) and beside the commands. While the editor has
the world's editor or a structure's open it waits instead, and everything
changed is built in one go when that is left
([The distant view](world-editor.md#the-distant-view)); a page that is closed
or loaded anew with an editor open lets go of it too. A program that reads the
far cache (`GET …/voxels/<world>/far`) gets it with every change built in; with
`?settle=unheld` it is told `far_cache_held` (202) while an editor holds the
world, and with `?settle=never` it gets the cache as it stands.

**After a layer change.** When a [layer](layers.md) or a [biome](biomes.md)
change compiles a large part of a world, the far cache follows the compile in
batches nearest the camera first (a rebuild once 256 chunk columns are
gathered, 10 s after the first, or when the compile is done), so the far
field round the camera changes before the horizon. A rebuild costs seconds
whatever it holds; it runs beside the compile, never in its way: on a 1 km
world a biome rule change showed round the camera after about 4 s, the
ground and plants of the whole world were done in under 40 s and the far
field in about 4 minutes, on the engine's shared test host. A world of
kilometres takes proportionally longer; the Layers panel's progress names the
regions left.

A stamped object's cells (a tree, a rock)
are kept in each coarser cell by how much of it they cover, and drawn where
they cover about a quarter of it or more, so a sparse crown thins with
distance and a dense one stays.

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
  `off` (nothing past the load ring); its **Distant detail**
  (`voxelFarError`) is how many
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
  A piece of ground that comes into the near field, or leaves it, dissolves
  from one to the other over a quarter of a second, pixel by pixel, as trees
  do between their levels. Ground with water or gas in it, a change between
  two near levels, the views of a split screen and moving structures change
  between two frames. The page flag `?voxelFade=off` turns the dissolve off,
  to compare.
- **Its light.** With a baked far light (Window → Lighting, [Bake far
  light](../lighting.md#the-far-light-of-voxel-worlds)) the shadows and the
  indirect light of everything out there are traced ones, for each of the
  game's looks, at every quality level. Without one, the sun's shadow is
  marched and the rest is a flat fill.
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
  drops a few frames while new nodes land. A lower **Distant detail**
  draws fewer.
- **Where the near field ends.** Within the near field's outermost chunk
  the far field draws too, and where its coarser surface lies higher it can
  show in front of the near ground there.
- **A camera under a coarse surface.** Flying low and fast, the camera can
  be under the surface of a coarse far stand-in (the near field not drawn
  there yet). The far field then shows what lies past that stand-in's solid,
  or, where the view never leaves it, a flat patch in the ground's colours,
  not the stand-in's cells seen from inside.

## In the editor and the backend

The editor works the same way: the Scene view streams each world round the
point it orbits, within the world's load ring, and drops what leaves it (its
[map](map-and-views.md#the-world-map) draws the far field alone, seen from
above). The backend opens a world with only its listings and reads a region
file's chunks when an edit or a read reaches them, so a world of any size is
edited in bounded memory.

Next: [Edits, undo, copy and paste](edits.md).
