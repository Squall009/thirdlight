# Instance sets

How to dress a scene step by step: [the instance sets guide](../guides/instance-sets.md).

## Instance sets

An instance set is one object that draws many copies of one model (up to
65 536) with instancing. Use it for foliage, rocks and other repeated
detail. Copies have no ids, colliders or scripts.

- The copies' placements are a buffer: 10 float32 per copy (position xyz,
  rotation quaternion xyzw, scale xyz, local to the object). It is stored by
  its SHA-256 like an asset source. `POST .../content/buffers` publishes one
  from `{transforms: [...]}` (up to 4096 copies inline) or `{stageId}` (an
  uploaded stage); `GET .../content/buffers/<digest>` reads it.
- GameObject → **Instance set…** scatters copies of a model on the ground
  plane around the point the camera looks at. You choose the count, width,
  depth, scale range and random turn; a seed repeats the same layout. The
  object's transform moves, turns and scales the whole set.
- MCP: `tl_instance_buffer {transforms}` returns `{digest, count}`. Then
  `createEntity {kind: "group", components: {instances: {asset: {assetId},
  buffer, count}}}`.
- Single copies: with the set selected, click one of its copies
  in the Scene view. The gizmo then moves, turns or scales just that copy
  (W/E/R), **Del** (or **Delete copy**) removes it, **Whole set** goes back
  to the set. Every edit publishes a new buffer and stores it with one
  `setComponent instances {buffer, count}` — one undo step; the old buffer
  stays, so undo points back to it. MCP does the same: `tl_instance_buffer
  {digest}` reads a set's copies (`{digest, count, transforms}`, sets of up to
  4096 copies), edit the list, publish it, `setComponent`.
- **Instance brush**: with a set selected, the Inspector shows **Paint** and
  **Erase** and the brush's settings — **Radius** (m), **Density** (copies per
  m²), **Spacing** (no two copies closer across the ground, m), **Scale
  min/max** (a random size each), **Rotation** (a random turn about up, 0 to
  that many degrees), **Align** (0 upright, 1 leaning along the surface
  normal) and **Seed**; the settings are kept per browser. Drag in the Scene
  view: copies land on objects with a collider (their drawn shape; a voxel
  world's ground takes none yet) — straight
  down within two radii above or below the stroke; nothing lands where
  nothing collides. Erase takes away the copies within the radius (and two
  radii up and down). Alt+drag orbits, Esc drops a stroke. One stroke is one
  command, `paintInstances {entityId, mode: paint|erase, dabs: [[x, y, z]],
  brush: {radius, density, spacing, scale: [min, max], yaw, align, seed},
  surface?}`, and one undo. Where copies may go comes from the seed: the
  world's XZ plane is cut into cells of 1/density m², each with one point
  jittered by the seed, and a stroke takes the points inside its dabs — so
  the same stroke gives the same copies, painting it again adds none, and a
  long stroke is as dense as one dab. The backend makes the copies (in the
  set's own space, after its copies, within its chunking); the editor sends
  the surface it found under each place (`surface`, `[y, nx, nz]` or null),
  and an MCP caller without one places none. One stroke
  carries up to 256 dabs and 1,536 places (`INSTANCE_BRUSH_LIMITS`, so it fits
  one 64 KiB command); a longer drag in the editor goes on as the next
  stroke, so a long drag is several strokes and takes several undos to take
  back (one per stroke). A set has no count of its own beyond an instance
  set's 65,536 copies. GameObject → **Instance set…** (the rectangle fill) still makes a
  new set.
- **Chunks**: a set is culled in chunks, each hidden when out of
  view. The copies are split
  by count (about 2048 per chunk) and by extent: no chunk is wider than the
  chunk size, 32 m unless the project sets **Quality → Rendering → Instance chunk
  size** (`setSettings {instance_chunk_m}`, 1–4096 m) or the set its own
  (Inspector → Instance set → **Chunk size**, `instances.chunkSize`; `null`
  puts it back to the project's). A set needs at most 256 chunks; a wider one
  gets larger chunks. The Inspector says how many chunks the selected set is
  culled in. Smaller chunks cull more finely; the draws stay one per mesh and
  level of the model whatever the chunks. Play, the export and the Scene view
  chunk alike.
- **Drawing**: on WebGPU a set's draws are rows of the engine's culled-instance
  table: its copies sit once on the GPU, and each frame one compute pass picks
  every copy's level, thins it and tests it against the view, and lists it for
  the draws that draw it (a shadow map draws the copies out of view too); with
  occlusion culling on, the copies hidden behind what was drawn first are left
  out as well. A copy changing level cross-fades between the two over a quarter
  of a second (a dither), and keeps its level a little nearer than it switched
  (the project's LOD hysteresis), so a still view never flickers. On WebGL 2 the
  copies' places sit in a texture, the page lists the blocks of up to 64 copies
  each draw may draw, and the vertex stage places every copy, picks its level
  and thins it (no fade, no hysteresis per copy). The page does no work per copy
  to draw either way.
- **What a set costs**: a frame pays for the sets some pass needs, not for every
  set in the scene. A set's draws are left out while the view sees none of its
  chunks and, for a set that casts (`castShadow`), none lies where the sun's
  shadow maps reach (about the shadow square round the camera); such a set is not
  picked in compute either. So a scene of hundreds of sets over kilometres costs
  about what the sets in and near the view cost (a bench of 300 sets, ten in view:
  35 ms of page frame before, 5.4 ms after). A set loaded by tile (below) holds
  its model and copies only while the camera is near; every other set holds them
  while its scene is loaded.
- **A set's shadow and refresh**: a set that casts draws its shadow into the
  sun's cached (static) shadow map, not the map drawn every frame, unless it
  moves: a set something moves by itself, a set whose parent a script moved in
  the last moments (it rejoins once still), or a material that moves its own
  vertices (wind) casts every frame as before. The cached map holds every such
  set in its reach whether the view shows it or not, so turning the camera
  draws it no more often; a set arriving in reach casts every frame until the
  map's next drawing (or a moment with no arrivals), and a set let go there
  draws it once. On WebGPU a still set's draws are skipped by three's per-draw
  checks, and the engine tells it when one changed (moved, a material value or
  texture, the geometry, the shadow map size or the environment). A set's
  shadow shaders are built while it waits to show, from one shader a solid
  look's sides or a cut-out texture, and kept while the scene is loaded, so
  walking back builds none. On a town of about 270 held sets at low (export,
  this engine's bench) the page went from about 42 to 28–31 ms a frame;
  `?setShadows=dynamic` and `?setStatic=off` on the game page's address turn
  the first two back off, `?warmSetShadows=off` the third (comparisons for
  benches).
- **Sets of one model share their draws**: on WebGPU the held sets of one model
  that have nothing of their own draw through the same rows of the table, one
  row a mesh and level for all of them, instead of a row each. A set shares
  when its model's pieces, materials, shadow flags, levels, draw end and
  impostor size are the others' and it carries no vertex paint, under a parent
  that only moves, turns and scales evenly; a painted set, one with its own
  materials, one that moves by itself (below), or one under a stretched parent
  draws its own rows. Each set keeps its own copies, cull and selection, and a
  click on a shared draw picks the set and copy it hit. A still view writes
  nothing for any set; only a set that arrives or moves writes its places again.
  Its own rows are also what tells the [temporal
  upscaling](debugging.md) how a set moves: one that only a script moves draws
  through the shared rows, and its texture smears while it moves.
  (`?shareRows=off` on the game page's address keeps every set on its own rows:
  a comparison for benches.)
- **Loading by tile**: in a scene with one voxel world, a set whose copies' box
  is known (`bounds`) and that nothing moves by itself is loaded only near the
  camera. The ground is cut into 256 m tiles; the set's tiles are those its
  copies' box covers. It is read (model and copies) once one of its tiles comes
  within its draw end (below) plus 32 m of the camera, or of where the camera
  will be a moment later at its speed, and let go past its end plus 64 m from
  both. Within its end it draws as usual; past it, what the game chose shows:
  what is stamped into the voxels, the set's impostors out to its end, or
  nothing. A set arriving while the camera is already inside its end appears at once
  there (counted as `late` below); a jump of the camera brings its new
  surroundings in that way. The start's ready waits for none of these sets.
  `bounds` (`{min, max, scale}`: the copies' box in the set's frame and their
  largest scale) is written by the backend whenever a command writes the set (a
  value sent with it is replaced), never by hand; a set stored before it has
  none and loads whole until its next write (any edit of its copies, or a
  rebuild by the tool that made it). A set under an object that moves by itself
  (`mover`, `patrol`, `controller`, `faceMovement`, `gravity`, `socketAttach`,
  `netTransform`, `virtualCamera`) loads whole; a script that moves a set's parent is seen
  at the next frame and its tiles follow. In the editor's Scene view the same
  rule follows the editor camera: a far set is not drawn there and cannot be
  clicked in the view, but the hierarchy and the Inspector still select and
  edit it, and framing it brings it into reach and loads it. Play diagnostics
  `renderer.lod.instances.sets` count the sets (`total`, `tiled`, `held`,
  `whole`, `late`, `models` held by tiled sets, the culled table's `rows` of
  stored copies last frame, and the sets `shared` through their model's rows;
  the Profiler tab's counters show both); the profiler's memory
  table reads their bytes as `instanceSets` (a reading, never a limit).
- **Draw end**: in a scene with one voxel world, a set's copies end by their size
  as the world's large plants do: a copy fades out (the last share dithered)
  where its model's largest extent times its scale falls under the tier's far
  error, never inside the detail ring nor past the band's end. Nothing is drawn
  past it (a set with **Impostor size** draws its impostors out to it); a landmark
  meant to be seen from far is stamped into the voxels. A scene without a voxel
  world has no end beyond the model's own cull size.
- **Impostors**: **Impostor size** (`impostorSize`, a share of the screen
  height, absent = off; Inspector → Instance set) draws a copy smaller on screen
  than that as a flat stand-in: one quad showing the model from the side it is
  seen from, baked once from the model with its materials (an octahedral
  impostor, as a large plant species' `impostorSize`). From that size the copies
  are quads out to the prop's draw end by size, never past it; beyond the end
  only what is stamped into the voxels shows. In a scene without a voxel world
  the quads stop at the model's own cull size. One atlas a model, shared by every
  set and scatter rule of that model, is baked while some loaded set or rule asks
  for it (the copies draw the model's levels until it is in, its last level out
  to the end) and freed once none does. Atlases share the tier's `impostors`
  memory budget. On WebGPU an atlas is compressed on the graphics card as soon as
  it is drawn, from about 10.7 MiB a model to 2.7, with room for one uncompressed
  while it is made: low holds about fourteen models' atlases at once. On WebGL 2, on a
  card that reads no BC textures and with the page flag `?impostorCompress=off`
  (to compare) they stay as drawn, and low holds about four. Past it a model's far copies keep its last level and Problems says
  which model (`impostor_budget`).
- **Levels of detail and density**: each block of up to 64 copies draws
  one level of the model for all its copies, picked at its centre for the
  copies' mean size (against the model's switch points: [Levels of detail](assets.md#levels-of-detail)); **Level per copy**
  (`lodPerCopy`, default off) has every copy pick its own level by its own
  distance and size instead — truer where a block spans a switch point, at
  more draws there on WebGPU (both levels' draws are drawn) and more vertex
  work on WebGL 2. A copy past the model's cull size is not
  drawn; a block wholly past it is not listed. Copies thin out
  where they are small on screen: from
  **Thinning starts at** (`densityStart`, a share of the screen height,
  default 0.02) to **Thinnest at** (`densityEnd`, default 0.005) the share
  drawn falls to **Thinnest density** (`densityMin`; 1 or absent = no
  thinning, so a set made before thinning existed draws every copy as it
  did; the scatter dialog makes new sets with 0.25), linearly with distance,
  each copy keeping its place in the order (Inspector → Instance set). On
  WebGPU a copy about to be left out dissolves over the last stretch before its
  distance (a dither, over 0.15 of the density) instead of vanishing between two
  frames, and so do ground cover's; the page flag `?copyFade=off` turns that off,
  to compare. At
  0.25 a 0.5 m tuft starts thinning at ~27 m, a 6 m tree at ~320 m. Play diagnostics (`renderer.lod`) count the copies
  drawn, by level, culled and thinned, and the level switches of the last
  frame.
