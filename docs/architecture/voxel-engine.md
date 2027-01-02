# The voxel engine as it stands

What is true now, in one place. Plans say what is being built and why; this page says what exists and what every
new system sits on. Owner decisions are in `docs/decisions/owner-decisions.md`; formats in
`voxel-format-spec.md`, `voxel-render-spec.md`, `voxel-role-spec.md`, `voxel-kit-format.md` and
`format-versions.md`; the order of work in `docs/roadmap.md`. When a phase changes something here, it edits this
page in the same commit.

## 1. Principles

- **Voxels are the single source of truth.** Terrain, buildings, water, fog, materials and physics are voxels;
  vegetation rules derive from the voxel and its material id. A system that needs world data derives it from
  voxels; it does not keep a second authored copy. In the editor a layered world's stack (§2 *The layer stack*) is
  the source and its world grid the compiled result every reader reads; in an export voxels stay the one source.
- **WebGPU is the renderer.** WebGL 2 is no longer checked or kept working (owner, 2026-11-25).
- **Targets.** The floor GPU (Intel Iris Xe) runs the low tier at 720p with a temporal upscale (render scale
  about 0.667), held at 60 Hz, in about 4 GB (page 1,536 MiB + GPU 2,560 MiB) of an 8 GB machine. Medium and
  high are unverified on target hardware. Travel up to 150 m/s is judged by hitches and by the settle after a
  stop; nothing falls through.
- **Generic capability only.** A game's behaviour lives in the game's repo.
- **Name the foundation first.** A new system says which shared foundation of §6 it sits on before it is built.

## 2. Data

- **Cell** 0.5 m; **chunk** 32³ cells (16 m), derived in 16³ sections; region files in 256 m tiles.
- **Record** (32 bits): material 12 bits, role 4 bits (12 of 16 assigned: air, terrain, liquid, wall, floor,
  roof, foundation, stair, pillar, opening, gas, prop), shape 4 bits (the fill for terrain, the fill level for liquid,
  the integrity for construction roles, the density for gas: 15 its material's full density, the coverage for a prop:
  15 a whole cell, 1–14 a part), wetness 3 bits (0 for a gas or a prop: refused otherwise), 9 reserved bits (two are
  held, unspent, for a vegetation density value).
  A material's voxel use is construction, terrain, liquid or gas; a gas material carries its plain look's two
  fields, a colour and a full density per metre (`voxel.gas`); a construction or terrain material may name a
  **dressing** (`voxel.dressing`), the asset that says what grows on its surfaces (§6 row 6).
- **What a role does is one row of the role traits table** (`@thirdlight/voxel` `role-rows.ts`, a row for each of
  the 16 values of the role bits; the three unassigned read as plain open space; the `barrier` row is a cover cell
  drawn nowhere that blocks walkers and collides at any shape and stops no light, kept in no coarser level: player
  bounds, written by a masked fill, shown by the editor's Barriers view; its collision boxes are their own run and
  a body of their own, which a camera's queries look through (`isUndrawnRole`, `isUndrawnBody`); `role-traits.ts` makes the predicates
  and lookups from the rows): drawn as a body **near** (`nearBody`: the near mesher, the rule sets, the kit cases, the
  surface fields) and **far** (`farBody`: the mips, the mesh rings, the far faces and bricks), stops light, blocks
  walkers and collides (each yes, no, or `whole`: only where the cell's shape is whole), closes the **regions** (open
  regions, rooms, sky columns, sun heights), the medium it holds (liquid, gas), what its shape bits mean (none, fill,
  level, integrity, density, **cover**: the share of the cell an object covers), a portal's gap, whether the
  placeholder rules read beams and rails from it, and how it holds a cell of a coarser level (by its cells, by any
  fill, **far**, by its share, as a gap, never) with its rank (bodies first, `far` after every other body; where no
  body holds, a liquid, then an opening, then a gas: `MIP_OPEN_ROLES`). Every consumer asks
  the table through its predicates (`isBodyRole` near, `isFarBodyRole`, `openRolesAt(level)`, `isMediumRole`,
  `isLiquidRole`, `isPortalRole`, `isFillRole`, `isCoverRole`, `isConstructionRole`, `roleStopsLight`, `roleBlocksAt`,
  `roleClosesRegions`, the per-role lookups a hot loop indexes, the mips' `MIP_ROLE_PRIORITY`, `MIP_FAR_ROLES` and
  `MIP_MEDIUM_ROLES` made from the rows) and none compares a role id; `npm run build` refuses a comparison outside the
  table and the files that own a role's own behaviour (`tools/check-role-traits.mjs`: the record's constants, the roof's
  words and its relay in the mips, the kit cases' vocabulary, catalogue and piece order, the building generator, the
  water fill and bodies; each entry names its roles and why, and one nothing needs fails). A role added later is a row:
  **gas** (47b.2) was one, and besides the row it met six places that named the liquid alone or assumed two media
  (plan-47b §9 "47b.2": the change feed, the coarser levels' order against openings, the level fill, the wetness a
  cell may hold, a flag sharing the new part's bit, the material uses). **What a row can be** is what the derive
  carries, and `checkRoleTraits` refuses the rest at load: (1) a body drawn near (a fill or an integrity) stops light,
  blocks walkers, collides, closes the regions and is drawn far, all read from the one class it derives to; (2) open
  space (air, a medium, an opening) is drawn nowhere and stops nothing; (3) since 47p.1, a **cover** row: not drawn
  near, open to the regions (they read the drawn occupancy), read by light, walkers and collision only through its
  shape (walkers and collision alike), and, where drawn far, held by `far`. Its cells derive to the assembly class
  `prop` (the Neighbourhood says the chunk-tree level its cells are read at): at level 0 no surface (a form base past
  the case vocabulary, so it hides no neighbour's face and is no hole), a collision box and a walk block where its row
  and shape say whole (a walker stands on it), its cover's share of the light listed in `light.undrawn` (absent, the
  derive's bytes are as before), never occupancy, regions or the near shader data; at a coarser level a body the base
  surface draws in its material, solid to nothing else (the walk's coarse levels pass it). The mips hold a `far` role
  where no other body holds with the **mean coverage** of the 8 (at least one step while any of them has cover), in the
  material most of them carry, so each level carries the coverage of the cells under it (V2, far cache format 6); the
  cell is drawn, whole, where that coverage reaches the far hold share (`MIP_FAR_HOLD_SHAPE` 4 of 15, the share nearest
  the covered volume over the test crowns at 2 m and 4 m), and one under it yields to a medium or an opening of the 8.
  Every coarse reader that draws or stands on such a cell reads it through `far-hold.ts` (`farDrawnFill`,
  `farDrawnValue`): the far bricks, the far floor, the far mesh's looks, the derive of a level that draws prop cells. A change only between open space
  and a cover cell feeds collision, navigation and
  light (`COVER_FEEDS`), and through them the coarser levels, never the mesh. The **`prop`** row (value 11, 47p.2) is
  the one cover row: a stamped object's cells (whole: collide, block walkers, stop light; partial: light by the share
  left), held far by `far` at rank 10, dry as a gas (`isDryRole`). What reads the near rows at every level: the roof words (a
  far-only body beside a roof reads as open to them), the kit and edge cases (level 0 only). The far faces read every
  cell that holds a material and is not a medium, so they build a cover cell as they build an opening's. Nothing on
  the GPU reads a role today (the walk reads what the CPU derives: the occupancy, and since 47p.5 the cells in
  `light.undrawn` by their coverage, packed into the same pages), so the 16-entry lookup made from the same rows (`roleTraitBits`, `roleTraitsWgsl`) has no shader reading
  it yet.
- **The prop overlay** (47p.2, P3): a stamped object's cells are a generated layer per lattice, never authored voxels:
  region files of prop values only in `voxels/<world>/props/` (the world grid) and `grid-<id>/props/` (a structure
  grid), in that lattice's cells, listed by the manifest's `props: { regions }` (within format 3; absent: none), read
  and written by the store layer only (workspace `voxel-world-props.ts`). Every reader composes it over the base by
  one function (`composePropValue`, `@thirdlight/voxel` `prop-overlay.ts`): a prop takes a cell whose base is air, a
  liquid or a gas, a body or an opening keeps its cell, two props: a whole one, else the higher coverage, then the
  lower material id. **Which lattice** (47p.4): an object whose middle (its stamp's box, placed) lies in a structure
  grid's box (its generator's cells where its object stands) is stamped into that grid's overlay on the grid's own
  lattice, its transform relative to the structure object's (the lower grid id where boxes overlap), else into the
  world grid's: a grid's overlay moves and turns with its house unwritten (a table that is the house's child keeps its
  place), and an object dragged out of the door moves to the world's overlay. A fog body takes the same rule (§6 row
  5): a structure's child is placed through the structure's frame and follows its house unwritten, a root body keeps
  its world place and is written again when the house moves. **Which objects** (P5): Static, a model
  whose file has a stamp, not `model.stamp: false`, never a portal's leaf, in its scene's one voxel world, at its whole
  transform (project-model `model-stamp.ts`: `stampedObjects`). **Its materials** (P4): the model asset's
  `voxelStamp` (`solid`, `cover`); absent, the model's first stamp makes two plain terrain materials in its parts' mean
  colours (two `setMaterial` and a `setAssetOptions`, grouped with the command into one undo step): each material's
  colour as the page draws it (its mapped project material's, else its extracted texture's, else the file's) over the
  texels it draws, a cut-out material's at or over its cutoff, a blended one's weighed by alpha, an opaque one's all
  (project-model `materialMeanAlbedo`), so a leaf card's clear texels never tint the far colour; a changed rule
  reaches a model at its next first stamp, not stamps already made. **Written** by the
  backend from the records, never by a stroke (workspace `voxel-props.ts`, `prop-commands.ts`, the store side
  `voxel-props-store.ts`, `VoxelWorlds.writeProps`): after every project command and every undo or redo, and after a
  model's re-import by any path, each world's placements before and after are compared and exactly the chunks a
  changed placement left or reaches are made again from every placement there (a box index by chunk), on no line of
  strokes (`writeProps`, `NO_STROKE`): a function of the records, so undo and redo give the files back byte for byte.
  **Read composed** by one function (`ComposedChunkSource`, `composedChunkCodec`, `@thirdlight/voxel` `prop-source.ts`):
  the Scene view's worker and Play (editor `range-world.ts` `latticeChunkSource`: `props/` beside `regions/`, a grid's
  under `grids/<id>/props/`), the far build and its follow-up (`FarWorldSource`); **an export** ships each region the
  overlay holds cells in written again composed, and no `props/` file. **In the running world** (47p.5; Play, exports
  and the Scene view alike): the near surface draws no face in a prop cell; whole cells collide as boxes (except
  inside the model bounds of an object whose model says `stampNoCollide`: the derive's collision alone leaves them
  out, from run-time boxes the streamer hands its derives, 49h.10) and block
  the walk graph (the world's, and a structure grid's own for one in its overlay); level 0's light stop reads the
  derive's `light.undrawn` cells by their coverage (whole stops, partial passes by the share left; the solid stop
  reads none); a structure grid's stamp takes a cover cell's coverage into the world's light byte, never its class
  (`stampCellOfValue`, `STAMP_COVER_BASE`); ground cover keeps off a surface a whole prop cell stands on and the
  surface fields read prop cells as open (a crown closes no sky). A stamped object is neither a lit prop nor a
  keep-clear box (runtime `RuntimeVoxels`, told the stamped models by the worlds' ports, `stampedModels`, from the
  build's asset facts; the Scene view's `staticModelBoxes`). **Its model is drawn exactly where its cells are not**
  (52.2, R2; three-adapter `stamped-draw-cut.ts`, beside the models' realization; the render graph's `setCut` takes
  the entity's own drawables out, not its children or lights; the model row's `stamped` from the asset row's
  `voxelStamp`). **One mask**: the batches' near cover carries each chunk's drawn level (`NearCoverWire.levels`: 0, 1,
  2, or none where the far field draws; sent with or without a far field), which the far liquid reads as level 0 and
  the cut and the water's hand-over read on the CPU (`FarCover.levelAt`). The derive of a level below the world's resolved `propCellsLevel` (3
  at every tier: levels 0, 1 and 2) reads prop cells as level 0 does, open (role-traits `propCellsOpenAt`,
  `openRolesAt`: no body, no face, no shader entry, the ground under a trunk closed; derived data v44; the streamer's
  jobs are told the level and its nodes derive again when it changes); from that level up, and in the far field,
  the cells are drawn, each whole where its coverage reaches the far hold share and nowhere under it (`farDrawnValue`,
  derived data v45; §2, the cover row). The model draws while the chunk its origin stands in is drawn at a level below
  `propCellsLevel`, inside the mesh rings also only to its end by size (`objectDrawEndM`, from its node's box's largest
  extent, so a long low wall or dock is not ended by its height; never cut on level 0). The mask is the streamer's own choice, so exactly one of model or cells draws for every object with
  a second focus and with level 0 held back at speed. On a world with no mesh rings (baked to 0.5 m or 1 m, near-only)
  the mask holds level 0 alone and the cut is its edge: the baked bricks keep the cells (hiding them there is a
  far-cache step, not built). **In the band a stamped scene model behaves as a large plant** (§3 *Large plants*):
  the render graph keeps its LODs' last level past the model's cull size (`setKeepLastLevel`), on level 0 too: level 0
  draws no face for its cells, so a cull there would open a hole nearer the camera than the coarser chunks that keep
  the model (the model's own cull setting is overridden wherever a mask is drawn); `StampedDrawCut` keeps
  each model's place against the mask and a presence word (the plants' `copyPresenceWord`, read on the CPU,
  `copyPresenceAt`), so a flip between model and cells fades in time over `fadeS` from where the last fade had come
  (a world has no mask until its first near cover is sent, `FarCover.sent`: what that cover finds drawn, models and
  plants alike, takes its place at once, no fade in at a world's open),
  and its end by size and the band's end thin it over `fadeBandShare` (the plants' `copyGoneSteps`, on level 0 no
  end); the share gone goes to the render graph with the frame's cut (`setCutAndFades`: each part enters or leaves the scene
  and its batch once, so the fades that start or end in a frame cost one regroup and one static shadow redraw, and a
  fade that changes no caster none), whose fader (`part-fades.ts`) draws each part of a
  fading model as a copy wearing its material's fade variant on the shared dither (`objectFade`), the part itself
  out of the scene and its batch; the copy casts no shadow, the cells under it are opaque. A page that draws no mask for the world cuts at
  the detail ring round the camera, as `?propCells=level0` does (a bench switch, never stored: the cut before the mask,
  prop cells drawn from level 1). Light, collision, the walk and the sun read cells, not the mesh: a coarser level's
  prop cells give no light coverage or occupancy whichever level draws them. The large plants follow the same rule (§3
  *Large plants*).
  **What it is written from: a model's prop stamp** (47p.3, P2): each model file voxelized once after its import into
  a box of 0.125 m cells in its own frame (cover by the drawn parts' fill and the cards' alpha, solid from its `_COL`
  parts by touch, or where filled to half without them, a part bit naming the solid or cover material), kept in the
  import cache by the file's digest (workspace `prop-stamps.ts`), never shipped; one resampler (`@thirdlight/voxel`
  `prop-stamp.ts`) writes it into a lattice's cells per placement at its full transform: whole where a solid stamp cell
  overlaps the cell at all (so a trunk thinner than a cell keeps a cell in every row), else the mean cover of 4³
  samples. The edit command's `stamp` kind (0.5 m shapes) is apart and unchanged.
  **Light past the detail ring and props**: the walk's coarse levels pass prop cells, but the sun heights' far tops
  and the walk's far nodes read the far bricks as drawn, which build prop cells; once an overlay is written a forest
  in the bricks shades them (D854).
- **Derived data is never stored**: meshes, collision, navigation, light coverage, occupancy, detail pieces, the
  liquid and gas parts (§3), ground cover's points (§3 *Ground cover*) and open regions (region labels, chunk face connectivity, sky columns) are rebuilt in workers from voxels; the surface
  fields (§6 row 1) are computed from voxels when asked and kept nowhere. The one stored derivative is the **far cache** (levels 2 and up of the mips,
  and baked bricks down to the world's bake level), built a region column at a time into files keyed by their content
  (`columns/`, far cache format 7), so a build holds one column's nodes and makes only the columns whose key changed.
- **The walk graph** (`@thirdlight/voxel` `walk-graph-cells.ts`, `walk-graph.ts`, `walk-graph-queries.ts`), derived
  where the world runs (the simulation's thread in Play and exports, the voxel world page's own), never stored: each
  storage chunk's standable cells (the derived navigation's: free, on a cell that supports) with their clearance
  counted to 8 m and, for walkers 2 to 4 cells across, their **footprint clearance** (a byte a span: the least, over
  the square of columns the walker stands on, of the free run from a step over its floor; read from column bits over
  a band of the neighbouring chunks, a chunk not known counting as free; a chunk whose face columns' blocking changed
  has the chunks beside and below-beside it made again), its **pieces** (cells joined by steps inside the chunk for the
  default walker: 2 m tall, two cells across, the default character's 0.3 m radius; a shut door's cells are pieces of
  their own, flagged) and between pieces of neighbouring chunks the **exits** (runs of crossing steps, an exit at a
  run's middle and, past six cells, its ends; with the steps into and out of a chunk's shut-door pieces as exits
  flagged `shut`), made in the derive slice after the open regions as chunks arrive, change and leave; a chunk made
  again with the same cells stands. Every resident chunk is walked: a section stranded at the load ring's edge (a chunk
  it reaches is not coming, `VoxelStreamer.sectionStranded`) is read as not known and the chunk is made from its other
  sections, so a house whose top sections reach past the ring's height is walked on its floor. A step goes to the eight columns round on the same level or one cell up or down,
  with room for the walker at both ends (its footprint's; a cell more at a step's lower end), diagonals only past two
  walkable sides and inside a chunk, drops off ledges only when a query allows them. **The walker** is `radius`
  (default `DEFAULT_CONTROLLER_CAPSULE.radius`, at most 1 m) as a square of ceil(2r / 0.5 m) cells (a disc fits it
  wherever its middle is between two cells it steps between: answers are conservative), so a 1 m door passes a 0.5 m
  radius and a 1.5 m door 0.75 m; its waypoints are where its middle stands (a cell's corner for an even span). Lit
  props are not in it; stamped objects' whole cells are (walk blocks, in the graph of the lattice they are stamped
  in), and shut portals are (`doors`). `ctx.voxels.findPath` and `reach` queue queries served in order within the
  simulation frame's `pathfinding` share (span `path finding`): for the default walker (through shut doors or not) one
  A* over the cells first, a long path over the pieces' exits (straight-line costs across a piece, exits into shut
  doors only through shut doors) and then the cells of the route's pieces and their neighbours; any other walker one A*
  over the cells. **A query reads the world as it is:** a chunk an edit was sent for and not swapped in, whose results
  are not made in the graph yet, or that is resident with its level-0 results still coming
  (`VoxelStreamer.resultsComing`: near only, within the detail ring's reach), is stale; a search that reads one waits (served again once it is made, then starts
  over), at most `WALK_QUERY_WAIT_SERVES` serves, after which it answers on what is made with `stale: true`; chunks not
  loaded are never waited for (past them the answer is `unknown`, never `unreachable`). With structure grids, each grid
  keeps a walk graph of its own in its own frame (exact floors, stairs and doors), the world's walker is blocked by the
  grids' stamps and stands nowhere inside a footprint (a section with the stamps over it is kept until its own result
  or its chunk's structure classes change, `walk-graph-stamp.ts`), and **links** join a grid's standable cell to the nearest world
  one a step away for each footprint span (both ends fit it, the way between read in the grid's own cells and the
  world's; a wider walker's reach a little longer: doorsteps, foundation edges), made again with either side's chunk
  (`walk-graph-links.ts`); a path between graphs takes the cheapest of the best three doors' legs, each graph's own
  query, after waiting for the grids it reads and their links to be made (`walk-graph-linked.ts`, runtime
  `voxel-world-paths.ts`); a reach runs from its start's graph through the links into the grids and back
  (`walk-graph-linked-reach.ts`, at most four passes). Both caps are fixed constants, so a building of separate rooms
  with more doors can answer `unreachable` wrongly (D795). While a game runs, a game observation's `voxels` section
  (runtime `voxel-observe.ts`, `tl_game_observe`) lists each world's rooms as `regionAt` answers them (nearest the
  player first, 32), their portals as `portalsOf` answers them and the newest 8 path answers the scripts were given.
- **Doors, windows and shutters: portal state** (F4, 47a.7): a prop with a `voxelPortal` (open; what it stops while
  shut: light, sight, walkers; `sight` is stored and reported and read by nothing yet, D792) stands in a structure's opening as the structure's child; the opening's record names it
  in the editor (`openings[].prop`, kept by the backend's follow-ups: `workspace/structure-prop-follows.ts`). Where
  the world runs it is joined to its opening by its place (its middle in a grid's `opening` cell, the face-joined
  opening cells joined to it, however far they run: the flood is bounded by the opening's own cells and the grid's
  resident chunks, waiting while the run goes on into one not resident; `runtime/voxel-portals.ts`), so an export needs no definition. Shut, the opening's cells
  are one more stamp in the prop channel (every world cell they reach stops light whole, at level 0 and at the walk's mip
  levels, `LitStamp.mipStop`; no structure class, so rooms keep the portal) and shut cells of the grid's walk graph (`WalkGraph.setShut`; `findPath` option `doors`; a shut
  cell keeps its link to the world, taken only by a walker through shut doors); a flip recombines only those cells.
  The sun's direct light follows too: a grid's shut openings that stop light (their cells) travel with the grid's
  draw batches (`ChunkDrawBatch.shut`, the whole set when it changes) and the page casts the key light's shadow over
  exactly those cells, a shadow-only static caster under the grid's view (`three-adapter/voxel-portal-casters.ts`;
  never in the colour pass, the cached map drawn again where it stands), so a prop with no model or one thinner than
  the map's texel and bias lets no sun in. The editor's Scene view runs no portal state and casts none.
  Two props whose middles lie in one run of opening cells (two openings side by side) each take the cells on their side
  of the cell boundary nearest the midpoint between them.
  The leaf itself is never stamped. Open or shut is state, never voxels; `portalsOf` names the prop and its state; a
  script writes `open`, a save keeps it. In the editor the structure mode's Openings column places, moves and deletes
  openings on walls and puts a prop from the project's models that fit (`queryAssets` answers a model's bounds).
- **Light coverage with props**: objects whose model is marked `affectsLighting` are stamped into the world's prop
  coverage channel (`prop-channel.ts`, a byte a cell over the resident chunks, never saved): each prop sampled once
  into its own cells where it stands (its collider, else its model's bounds; 4³ samples a cell), a chunk its props
  combined as 1 − (1 − a)(1 − b), a move recombining only the cells it left and entered, the stamps spread over
  steps in the derive slice on the simulation's thread. The walk's light stop reads one occupancy: a level-0 cell
  stops light where the voxels' coverage joined with the props' is at least half (`coverageAt`'s rule), and a light ray
  keeps 1 − the coverage of each cell it passes that a body covers in part (props' and stamps' cells under half, construction
  damaged under half its integrity; in fifteenths, the walk's `trans`; the ground's cells over its surface pass whole: their
  fill places the surface), so the light volume's rays (sky, sun, lamps, glow, bounce) and `ctx.voxels.raycast`'s light stop
  see lit props, moving ones too (a changed chunk's walk block
  is sent again and the volume restarts what it reaches, as for an edit). Structure grids are stamped into the same
  channel (above); the mips see their stopping cells, never props'; the far nodes are the voxels' alone; kit pieces
  stamp nothing (the voxels they dress do). A stamped object (P5) is not in the channel: its cells are the voxels',
  read by the same level-0 stop through `light.undrawn`, so nothing is counted twice.
- **Edits** go through `editVoxels` strokes (command v4: set, dig, brush, fill, stamp, `copy` and `flood`, a medium filled
  to a level from a seed with the water bodies' level fill, refused with the places it leaks; a brush places, adds,
  digs, paints, with or without keeping each cell's role, writes a gas into open cells at a density by its coverage
  or lowers gas cells by it (the gas brush, `gas` and `degas` with `density`, G7: every change between air and a gas,
  so it feeds the gas part alone), and smooths or flattens the ground's surface a column at a time, or relaxes a
  gas's density; `edit-surface.ts`: computed whole from the voxels before the stroke, so every
  chunk a stroke can read is loaded first; `copy` (C2, `edit-copy.ts`) copies or moves a box of cells to another
  place of the same grid, turned by quarter turns and mirrored by index arithmetic, its whole source read before the
  first write, authored cells only (the prop overlay and the plants are their records'), its work bound the chunks of
  both boxes, a moving copy's two boxes answered apart, `boxes`, for what follows it; no clipboard is stored). The project's one `undo` /
  `redo` steps scene edits and strokes on one line in the order they were made (workspace `undo-timeline.ts`,
  in the backend, per project); a stroke's undo and redo write back the records its world's undo store keeps
  (redo exact, the same byte budget); a stroke whose world dropped it is skipped and named. A world made, renamed
  or deleted is a step of the line too (`createVoxelWorld`, `renameVoxelWorld`, `deleteVoxelWorld`; workspace
  `voxel-world-create.ts`, `voxel-world-names.ts`, X3): a delete is refused while an object names the world and moves
  its folder and far cache aside for its undo; a rename moves them and points the objects at the new name with
  `setComponent`s held in the same step; either closes the world first (a far build in flight is cancelled). A
  heightmap is a world's ground by command too (X8, 49f.11): a new world's `heightmap` start or `importHeightmap` into
  one; the backend's readers (`backend/heightmap-readers.ts`: PNG, TIFF/GeoTIFF by geotiff.js, JPEG, WebP, BMP, PGM,
  PFM, EXR by three's decoder, raw 16-bit) hand rows to the workspace's writer (`heightmap-write.ts`), which writes a
  region tile column at a time from a window of rows (the region writer, the fill rule `fillShapeAt`, the far cache's
  build after); an import closes the world, keeps the files it replaces aside and swaps them for its undo
  (`heightmap-import.ts`). The image work is a job of plain data (`landscape-jobs.ts`: a new world's folder, a
  heightmap, a biome map or a file of finished blocks (`importVoxels`, `voxel-boxes.ts`) over a world's files, a look at an image) and runs on a thread of its own
  (`backend/landscape-worker.ts`), which spreads the tiles over more threads of the same script
  (`landscapeTileThreads`: by the cores and by the memory a tile holds) and writes them in the tiles' order, so the
  files are the same however many there are. The command holds the world closed meanwhile (`VoxelWorlds.release`,
  `held`: whoever asks for it waits) and puts the folder back as it was when the job fails or its thread ends. A world
  is opened on the backend's own thread, its files read and hashed in turns of `READ_TURN_BYTES` (`read-turns.ts`), so
  hundreds of megabytes hold up nobody. Voxels written from a
  record follow the scene edit or the stroke that changes what they depend on, in the same undo step: a water
  body's liquid (F6) with its wet bank (the solid cells over its shore, 7 at the waterline fading over a metre,
  dried where a moved, lowered or deleted body no longer reaches; render spec §1 *Wet banks*), then a fog body's gas (G8, 47b.13: the open cells in a box at a density thinned toward its
  sides and top; §6 row 5).
- **The layer stack** (56a; spec §3.12, L1–L9; `@thirdlight/voxel` `layers/`, workspace `voxel-layer-*.ts`): a world
  grid may hold an ordered list of layers, bottom to top (the manifest's `layers` and `nextLayer`, within format 3;
  absent: the world is its region files alone, as before). Kinds, one row each of the kind table (`kinds.ts`: shape,
  the reach it reads of the composite below and of its own source, the brush ops it takes, what its change
  dirties): `base` (the region files the world started from; always the bottom), `sculpt` (two region-file stores:
  cells written as something, cells dug to air), `height` (per 0.5 m column a delta, a target and a weight: the top
  surface moved to lerp(h, target, weight) + delta), `paint` (a material and a weight per column: the top surface's
  fill-role cells to the layer's depth), `spline` (the splines' writer over the composite below), `props` (the stamped
  objects' overlay, composed at read, always the top row), `heightmap` (an imported image's surface), `biome` (a
  biome id per 1 m column, blended across its border with noise, each biome's first rule that holds on the composite
  below giving the material of the top surface to its depth; a biome's rule change recompiles the regions whose grid
  headers list it), `city` (the region files its import wrote from a city's maps, workspace `city-maps.ts` and
  `city-write.ts`: a column it holds a cell in is its own from its lowest cell up; it goes over the generated ground
  and under the splines, and its world is baked to 0.5 m so distant walls keep their windows), `groups` (material groups, `material-groups.ts`: a
  grouped material's body cells within 2 cells of the open become one of its members or stay, by a pure function of
  the cell and the seed: per member turned 3D gradient noise at five scales against a threshold read off the noise's
  own quantiles, members asked smallest patches first with `share / left`, so percentages hold for any count; over
  every layer but the props row; a structure's `materialGroups` runs the same picker over its generated cells);
  `stamp` has a row the
  compile does not fold yet. 2D layers keep `TLVC` column grids tiled a chunk column a tile, with an optional mask; they act on the
  column's top surface only (an overhang's top, never the ground under it), every dither by one column hash. **Hand
  edits land only on manual layers** (`sculpt`, `height`, `paint`, `stamp`): `editVoxels` v8 names a sculpt `layer`
  (absent: the world's edit layer, the Hand edits sculpt layer made with the stack), `editLayer` v1 is a column stroke
  on a height or paint layer or a mask; a generated layer named is refused `layer_not_manual`. Layer ops
  (`addVoxelLayer`, `setVoxelLayer`, `moveVoxelLayer`, `deleteVoxelLayer`, the deleted layer's folder aside for its
  undo) are steps on the one undo line. **One writer of the world grid**: in a layered world only the compile writes
  `grid-0/`, through the world's staged write. A change names a box, grown by the reach of every layer above it; up to
  16 chunk columns compile inside the command, more go to the compile runner (`voxel-layer-runner.ts`: chunk-column
  fold jobs on the far cache's worker threads, nearest the Scene view's camera first on the moving-focus queue, the
  ring round the camera first, then 64 columns or 250 ms a batch, one staged write and the `voxelsChanged` feed a
  batch; the next batch folds while one waits for the queue and is written, and a fold job reads each region file
  through one descriptor, so a batch renamed over it never moves its offsets). A fold answers its chunks as packed
  region entries, and the write puts them into the region files as they are (`RegionWorld.putPacked`): what the
  backend's own thread does for a batch is the files' writing, and a file is loaded into the store only where a body's
  media are followed into it. The media tail follows inside each batch's write: bodies' liquid and fog are carried through the fold and
  followed round the columns that moved in more than material, so no batch lands a lake without its water. The
  followers go by batch in the same order: the plant tiles a batch's columns meet (a run takes at most
  `PLANT_RUN_BATCH_COLUMNS`, 256, of the batches' columns, then the overlay write), the far follow in its own batches
  (`FarFollow.addBatch`: `FAR_FOLLOW_BATCH_COLUMNS` 256 chunk columns or `FAR_FOLLOW_BATCH_MS` 10 s gathered, or the
  compile settled; one rebuild coalesces its coarse levels; it reads the world's files hard-linked in the queue,
  `voxel-far-snapshot.ts`, and runs outside it, each world's on a thread of its own, so no batch or command waits
  behind it; an import, its undo, a rename and a delete stop one of a batch's size or more at its next node,
  `voxel-far-stop.ts`, and wait for a smaller one), and the page's far re-read (`FAR_REREAD_SLICE` nodes at
  a time nearest the eye, on the moving-focus queue). Region
  keys are content (`compiled.json`: the evaluator's version, the stack's entries, the source digests in reach), never
  a revision; a region whose key does not match is compiled at open; a region only the base writes is a hard link to
  it. The selected layer's composite below is cached in the project cache (`LAYER_CACHE_BUDGET_BYTES`, 1 GiB a world).
  A world becomes a stack at its first layer op (`adoptWorld`: its files linked as the base, what its splines and
  bodies wrote taken out by their removal paths, the misfits to Problems). Play waits for the ring round the editor's
  camera; an export settles the compile and ships the compiled regions only; a running game refuses a stroke naming
  a layer. The editor's world mode lists the stack in its Layers panel and routes each tool to the selected manual
  layer of its kind (manual `layers.md`).
- **Structure grids**: a world may hold structure grids beside the world grid (manifest format 3: `grids`, each
  grid's region files in `grid-<id>/`, ids 1 to `VOXEL_GRID_ID_MAX` = 2³² − 1, the region header's u32), each the same 0.5 m cells in a frame of its own, placed by a position and a
  yaw that are not stored with the voxels: its structure object's transform (a `voxelStructure` object, a turn about
  the vertical axis only). Play reads the places from the world's route (`grids[].place`, the objects' as stored when
  the world opens; an edit made while Play runs reads the changed chunks of the grids it streams, a grid made, moved
  or grown past its box shows at the next start), an export from its catalog's world row (`grids`: each grid's files and place); a bench's
  `?voxelGrids=` still places a world's grids over them (it moves the place only: the box stays the route's). Wherever a
  place is carried (the route's `grids[].place`, the catalog's `grids[]` row, the page's `GridPlaceWire` in every
  batch of the grid, the first sent before any of its chunks) it carries the structure's **box** (its generator's
  cells, inclusive, in the grid's own cells: project-model `structureGridBox`, the one rule the props' lattice reads
  too); a place without one is refused where it is read (an export made before it is exported again), and a regenerate
  that changes the box sends the place again. Fog's density window gives the box's texels to the grid (§3 *Gas*). A structure's voxels are its generator's (a pure function of
  its definition, whose numbers are the grid's own cells) plus its hand edits as overrides (`structures/`,
  foundation 5), written by the backend through the commands (workspace `structure-commands.ts`: a structure made,
  changed, copied or deleted writes its grid's region files, `grid-<id>/overrides.tlvo` and the manifest in one
  staged write, one undo step with the scene edit; a write that refuses takes the scene edit back by an undo, and the
  editors' feeds hear of both steps; once a project holds a structure, body or voxel spline every project command
  reads its scenes before and after on this path, about 8 ms a command with 131 houses, D797; a hand edit is
  `editVoxels` with `command.grid`; misfits are
  answered and held in memory; exports never ship a definition or overrides). A road, path or river along a spline (its `voxels` section) is written into the world grid itself over the ground, and keeps what it replaced, `structures/<object id>.tlvo` beside the region files, so moving it gives the ground back (47a.11, foundation 5); exports ship its voxels, and of the section only its kind and material (W5). A spline's `flow` section (W4) is a flow guide, shipped; a water body's record ships whole with its new `source` (W5), and a world's `sea` and `waterTable` (W3, W3b) with its `voxelWorld` (the sea's cells never stored: its mask is derived beside the far cache and composed by readers, §3 *Liquid*); a liquid material's `voxel.fluid` block (W1) and the graph's `fluid` input (W2) exist as data, drawn from 49b (format spec §3.10). In Play each is streamed by its own streamer in
  the world's pool under its job ids (one tracker: keys are (grid, chunk)), reading only round the chunks its files
  hold, the foci moved into its frame, its level choice, collision scan and section readiness cut to those chunks. A
  step runs a grid's streamer only when it has something to do: it could ask for work (`idle(true)`: jobs out end with
  a poke), something landed in it (`counters.activity`), or the focus moved past what its last plan holds (the least
  gap from its chunks and the nodes over them to a ring they are compared with, `stream-quiet.ts`
  `VoxelStreamer.quietReach`; at least the old share of the gap to the grid, 1/8); at speed every grid in reach is
  stepped every step; a grid out of reach that holds nothing is never stepped, and a grid is given only the bodies
  whose collision reaches it (runtime `voxel-grid-host.ts`; the Scene view tells its grids' streamers of the focus by
  its own copy of the 1/8 share, without the clamps, D796). The world grid and its grids share the world's one
  memory budget (grids first). Drawn under its place with its world's surface, its kit pieces in its world's piece
  batches turned and placed copy by copy (`voxel-world-draws.ts`, `VoxelPieceBatches`), so grids add chunk surfaces to
  a frame, not draws a kind; collided as one thing, whose bodies are a derive section's each (*Collision*, below). **Light, sun heights and rooms see a grid
  through its stamp** (`structure-stamp.ts`): its resident cells (a class a cell from its record: stopping, opening,
  open; a cover cell, a table stamped in its overlay, keeps its coverage and adds that share of light to the world
  cell under every rule, never a class) sampled into the world cells where it stands at 4³ points a cell by the share rule (as props: it stops at
  half; `?gridStamp=` names another rule or `off` for a bench), held in the world's prop channel (coverage bytes joined
  into the light stop; a class a cell read by the open regions as solid and portal cells, hence rooms, portals and
  the sky heights, and by the walk's mip levels as stopping cells), made again when a chunk of the grid arrives or
  leaves, sampled a row of world cells at a time in the derive slice (`GridStampSampler`; the cells are read in one
  piece); nothing is stored, and with no grid nothing is made. It is off by up to a cell:
  a turned door or window is moved by up to a cell at each edge (12–18 % of rays through a 1 m one stop at 30°–45°,
  and as many pass beside it: a room turned 30° takes about 1.2× the sky exact stepping gives it, 45° about the same),
  closed turned walls let nothing through (no ray of 19 million from inside sealed houses at 0°–45°), rooms are found
  whole. Exact stepping of each grid in its own frame exists on the CPU only
  (`grid-walk.ts` `walkWithGrids`: the reference). Paths walk each grid in its own graph, linked to the world's (the walk
  graph above). The far build reads a world's placed grids resampled into its cells (`grid-resample.ts`, workspace
  `FarWorldSource(dir, grids)`: the majority of 2 × 2 points a cell; the backend passes its objects' places to every
  far build and rebuild, the fine bake too, and a structure made, moved, turned or deleted builds again the world
  chunks it left and entered; the far build's columns and rows include the grids' boxes), so past its own rings a grid
  is drawn as far bricks a cell off. **A command's far rebuild follows its answer** (workspace `voxel-far-follow.ts`:
  an edit's or a structure step's world chunks gathered per world and built in one rebuild once no change came for
  250 ms, `FAR_FOLLOW_SETTLE_MS` in `@thirdlight/voxel`, on the world's files linked in its queue and built outside
  it, naming a revision last, once all of it is written, and never one with a change it was not given, so a cache cut
  short reads as stale; whatever else writes the far cache, a whole build landing, a fine bake's
  column, a sea change, takes a turn in the queue, `FarFollow.turn`; the far route and an export build what is
  gathered first; a structure move's rebuild lost with the process is not caught, D759). **An edit mode holds it**
  (owner 2026-12-26): while the editor has one open on a world (the world's own, or a structure's) every change of
  that world is gathered and none built (`FarFollow.hold`, `VoxelWorlds.farHold`), and leaving the mode builds them in
  one rebuild. The editor names the world over its socket (`voxels.editing`, null when the mode is left or the Game
  view or the world map is in front, where the far field is what is looked at), and the backend lets go by itself of
  the world of a page that went or was loaded anew, so nothing waits for an editor that is gone. A held world gathers
  `FAR_FOLLOW_HELD_COLUMNS` (4096) chunk columns at most, then they are built all the same. What a reader of the far
  route wants of the changes that wait it says itself (`?settle=`, `FarSettle`): all of them built first (absent: a page
  opening, Play, an export, "Update now"), none (`never`: the cache as it stands, for the sea's mask and the bake's
  progress), or all but a held world's, which it is told of instead (`unheld`: 202 `far_cache_held`).
  An open page follows it the same way (editor `range-world.ts`: once its far field read the cache, it asks the far
  route that long after its last change, with `unheld`, and re-reads the far nodes over the changed chunks once they
  are built, and only then; nothing near is derived for it, D761; a structure's far nodes follow a change of its cells
  and of its place). It hears of what waits (`FarView`: current, held, updating), which the edit mode's header shows.
  **Every change names the revisions it lies between** (`before` and `revision`, in the answer and on the feed): a
  layered stroke writes its layer and then the grid, a revision each, and a page or a far cache at `before` that takes
  in what the change names is at `revision`. One that is behind `before` missed a change and reads the world again.
  **`ctx.voxels` sees structures by one rule: a point lies in a structure where the structure's own cell holding it is
  not air, else in the world's own cells** (the lower grid id where structures overlap; runtime `voxel-grid-access.ts`).
  Reads answer from that grid; `raycast` walks the world and each grid along the ray in its own frame (`walkWithGrids`,
  the grids filed by 16 m tiles in `GridWalkIndex`) and names the grid met (`grid`, `cell`; the normal turned into the
  world); `dig` and `paint` act on every grid's cells whose centres lie in the region, `set` on a structure's solid
  cells and the world's elsewhere (world grid first, then grids by id, one change); a grid's change writes its overlay,
  derives its chunks again and reads its stamp again, its links and body following its swap; saves hold every grid's
  changes (entries by grid, each against its shipped chunk's hash), a removed structure's pieces reported and left out;
  `regionAt` names the structure whose box holds the point (its grid id: the object id is not known in an export,
  D756). **The editor's Scene view** draws every structure object's grid where the object stands (its worker streams
  each grid in its own frame; a move or a gizmo drag moves the draws at once, nothing derived; a change reads only the
  grid's changed chunks, `voxelsChanged.grids`), and a click on a grid's cells selects its object (the worker's walk
  through the worlds and their grids). Measured: plan-47a §8a "47a.5a".
- **Known limits to design around:** mips keep a non-solid cell only where no solid shares its parent, so water and
  fog are in the 2 m level only where their cells fall in a 2 m cell the ground does not hold (measured in 47b.4: a
  lake over its bed kept, the town's ponds sunk three cells into the ground all lost, mist two cells thick on a slope
  kept thinned in 41 of 64 columns; far water is drawn from the far liquid channel, far fog from the far gas channel, built from level-0 cells); a gas is kept
  there only where the cells without it give air, by the mean of its density, so nothing a coarser level draws,
  closes or stands on changes with it; a brick cannot
  hold rule-built crisp geometry exactly. A medium (`liquid`, `gas`) is open space by its row of the role traits table
  (above), which every consumer asks; the far ground alone reads every non-medium cell that holds a material as
  ground, an opening's too (as before the table). Since
  47a.9 (F7) every derived output but the liquid part reads a liquid cell as the air it stands in (proved on the
  test worlds' lakes and pools), so a change only between air and liquid, or of a liquid's fill or material, feeds
  the **liquid part** alone (`changeFeeds`, `EditOutcome.parts`): no mesh, collision, navigation, light, shader
  data, coarser level or fine far brick is derived again. Water blocks no light, collides with nothing (bodies
  fall through it to the bed) and walkers walk its bed; the coarser levels and the far nodes keep the liquid values a
  liquid-only edit left behind, and no draw reads them: far water is drawn from the far liquid channel (§3), which
  the backend's far cache rebuilds alone for such an edit (no node, no brick; D783 closed). **Gas** (47b.2) is the same with nothing drawn yet: every output reads a gas cell as air (proved on
  the town and the hard-case row with gas in their open cells: meshes, collision, navigation and the walk graph,
  light stop, occupancy, open regions and sky columns, shader data, liquid faces, the mesh rings' nodes, far faces
  and far ground, byte for byte), so a change only between air and gas, or of a gas cell's density or material,
  feeds the **gas part** alone (`DERIVED_PART.gas`; built since 47b.7, §3 *Gas*): such an edit derives the gas
  part of the sections holding its cells and nothing else (the part reads no cell round them), and the page
  replaces the chunks' gas alone; a change with no gas on either side (ground dug or built where no gas is) feeds no
  gas part, and the backend builds the far gas channel again only over chunks whose change fed it. The gas part reads a liquid cell as air (as the liquid part reads a gas cell), so neither medium's change
  feeds the other's part. Water written over gas takes its cells (the level fill passes gas as air); the coarser
  levels and the far nodes keep a gas-only edit's old gas, read by no draw: far fog is drawn from the far gas channel,
  which the backend's far cache rebuilds alone for such an edit (no node, no brick, no liquid channel; D782). Fog is
  marched inside the density window, lit by the fog term since 51.2 and marched since 51.4 (§3 *Gas*), and drawn past
  it by the far fog since 51.6 (§3 *Fog past the density window*). Fog is made three ways: painted with
  the fog brush (a stroke; through the brush kit's noise mask as a Paint, since 51.1), filled to a level in a
  closed hollow (a `flood` stroke, bounded by one stroke's work), or held by a **fog body** (a `fogBody` record, G8:
  a box of any width whose gas the backend writes and writes again when the ground in it changes, in a
  structure's grid when its middle lies in the structure's box (the props' lattice rule, 51b.4); its
  `patchiness` the share of its ground left clear in patches of `patchMetres`, F6 as corrected in 51.4; §6 row 5). A gas material carries, beside its
  colour and full density, `lit`, `glow`, `noiseMetres`, `interactive` and `regrowSeconds` (F1, 51.1: stored and
  validated, absent `lit` reads lit; render spec §1); the draw reads them from 51.2 on.

- **Fluids** are liquid cells (the liquid role; their shape bits the fill level, 15 a full cell) whose look and
  behaviour are their material's: a material whose voxel use is `liquid` carries a **fluid block** (`voxel.fluid`,
  W1, project-model `voxel-fluid.ts`: `look`, `waves`, `flow`, `foam`, `caustics`, `underwater`, `sound` and the
  `preset` it started from, every field optional over `FLUID_DEFAULTS`; a mesh material of the `water` shader kind
  reads its params as the block's defaults) and may name a graph drawn in its place that reads the material graph's
  `fluid` node (W2). The six presets (ocean, lake, river, swamp, lava, acid: project-model `fluid-presets.ts`) are
  full blocks. Liquid is placed by water bodies (`waterBody`, written again with their ground in the editor; a
  `source` body refills at run time, any other is finite), river splines and the brush's strokes (`flood` among
  them), and two optional world fields: the **sea** (`voxelWorld.sea`, W3: the open water connected to the world's
  edge below its level, composed where chunks are read from a mask of 2 m columns, `sea.bin` beside the far cache,
  never stored as cells) and the **water table** (`voxelWorld.waterTable`, W3b: ground a game digs open below it
  fills; in the editor only strokes made with its preview on). **Flow guides** are a spline's `flow` section (W4;
  a river spline is one by default). Exports ship the water bodies, a spline's `voxels.kind`, `material` and
  `flow`, the sea mask and both world fields (W5); nothing else of a fluid is saved: the run-time settle's state is
  its cells (W6). The far cache keeps each node's liquid surface (W7, §6 row 3). Lava, acid and the rest are fluids
  by material; mixing, temperature and damage are a game's (`ctx.water`, `ctx.voxels`).

## 3. Drawing, near to far

| Band | Drawn as | Built |
|---|---|---|
| The detail ring: level 0 to 64 m at medium, about 45 m at low; collision to 48 m (34 m at low) | the terrain mesher's surface and merged construction faces, kit detail pieces instanced across chunks (dithered out across the ground over the last tenth of the pieces' end, the detail ring, by a distance term in the piece material on the shared dither, and none drawn past it; their shadows whole), the voxel surface shader (triplanar texture sets, material blend, wetness) | workers, from resident voxels |
| Past it on a world baked to 2 m | level 1 meshes to 128 m and level 2 meshes to 192 m (the mesh rings), then bricks; stamped models and large plants as models to the mesh rings' end (their cells left out of levels 1–2 below `propCellsLevel`), then their cells in the bricks. Large plants: model levels by screen size, the impostor last where the species asks (`impostorSize`), else the model's last level kept; ended by size (the largest extent of its box) or at the band's end (the unload ring and half a chunk's diagonal, as far as a mesh node stays drawn), dithered over its last tenth; a swap at a node edge fades in time (0.25 s) | workers, from voxels downsampled at run time |
| Past it on a world baked to 0.5 m or 1 m | baked fine bricks, textured as the near surface; the read ring ends at the detail reach | decoded from the far cache, nothing built |
| Finer than the bake, where a world asks for it (`fineBuild: compute`) | fine bricks built on the GPU | compute, from the chunks' voxel grids |
| To the horizon | bricks at 2 m and coarser, chosen by screen error (8 px low, 4 medium, 3 high) | the far cache |

- **One authority for every distance** (52.1, R1; project-model `voxel-draw.ts`): `resolveVoxelWorld` answers, beside
  the scene's own distances, a resolved `draw` block holding every distance a world is drawn by at a quality level:
  the load and unload ring, collision, the detail ring (level 0 as the streamer draws it, never inside the collision
  ring and its hysteresis), level 1's edge, the mesh rings' end (the load ring), the level hysteresis (8 m), the far
  error, the baked 0.5 m hold and the fine fade (start share 0.5), the read ring of a world baked to 0.5 m, cover's
  reach (the detail ring) and thinning share (0.6), the lowest level drawing prop cells (`propCellsLevel`, 3 at every
  tier) and the plant band's end it gives, the fade time (0.25 s) and band share (0.1), and the kit pieces' end (the
  detail ring); `objectDrawEndM` gives an object's end by its height. Each value is a constant of the package that
  owns it (voxel `stream-ring.ts`, `far-field.ts`, `far-fine.ts`, project-model `scatter.ts`), composed there once;
  the stamped models' cut, the large plants, ground cover's cap, the kit pieces' end (the piece material's distance
  dither, `voxel-piece-tint.ts`), the fine fade and the streamer's level hysteresis read the block, and `tools/check-redefinitions.mjs` owns every name. Code tables by tier, nothing stored.
  A player's own detail distance (project-model `graphics-settings.ts`) is a factor over the level's scale, or over what
  the scene sets for the level (`LevelVoxels.playerScale`): it moves what is loaded and drawn, never the collision
  distances, and a shorter one never loads less than those. The simulation is told of it beside the quality level.
- **The far selection's view is nominal**: its screen error and an object's end by size are pixels of a 720-row,
  60° view (`FAR_VIEW_PIXELS_PER_RADIAN`), the floor GPU's, not the real viewport, render scale or field of view; no
  host passes its own.

- **Every voxel program within 16 textures** (the low tier's GPUs sample 16 a fragment stage; 49h.3,
  `voxel-texture-units.test.ts` holds it as a bound under the worst scene: near, near + decals, kit, kit + decals,
  far shade, liquid, gas, ground cover). Tables read by index are read-only storage buffers, not textures: the
  material table with the crack maps after it (`voxel-material-table.ts`), the light clusters' lists
  (`cluster-gpu.ts`), and on mesh programs the surface cache's lookup and the projected decals' data (49h.6, D1051:
  `lit-texture-units.test.ts` holds every lit kind ≤ 16 in the voxel scene with see-through); see-through's thinned cells and cut columns are one 3D texture; the far shade takes no
  clustered local light (its hits lie past their reach), and binds 16 with the far glow's store (below). A program still past the device's limit draws its
  material's own fallback while it is past (the voxel surface's: each pixel's table colours from the grid alone),
  asked again every draw (`texture-unit-guard.ts`).
- **Glow past the rings** (49h.8, G32; run time only): every far draw adds a glowing material's glow unlit, the
  light volume's one value a material (glow × the mean of what its glow draws), so a lit town shows at night from
  afar. It sits on the far palette and the brick bake (row 3's far channel is not used: nothing is stored): fine
  bricks and far meshes read it by material from a storage buffer, coarse bricks bake each sample's glow over its
  colour into a byte of their own beside the baked colours (their regions in step), so a coarse glow has its
  surface's hue and spreads about a sample as the colours do (`voxel-far-glow.ts`, `farGlowShare`; the far bricks'
  GPU bytes a sixth more).
- **Natural ground is drawn soft** (`terrain-mesher.ts`, `terrain-soft.ts`, 49f.9): no crease split, step or
  dual-contouring placement. Ground that is a height function round a dual cube, no steeper than about 39°, keeps
  the column lattice (one vertex a column at the columns' mean fill height, normals from the 4 × 4 column slope),
  which heightfield collision and the coarse levels take as they are; every other cube (a dig, a cave, an overhang, a
  cliff's lip and foot, a steep wall, whose columns' fill sums step unevenly and drew a comb) takes the
  mean crossing of a blurred copy of the fill (1-2-1 each axis, other bodies' cells counted whole so the ground closes
  into a building's foot) and that field's gradient as its normal, so a staircase of cells is a rounded surface and
  one position has one normal everywhere. The mesh rings (levels 1–2) run the same mesher on the downsampled fill,
  unblurred (the downsample's mean is their blur), so a coarse ring rounds an edge over about one of its own cells;
  the far bricks are not the mesher's: their samples are distances to the finer cells' columns (flat tops), short by
  about a quarter of the slope's sine above the surface and long below, so the field's surface leans toward each plane
  of samples it crosses. Their draw (`far-bricks-soft.ts`, `FarBrickTextures.softNormal`) shades with the samples'
  gradient over two cells either side, read across brick faces from the node's neighbours (the visibility texel names
  the hit's node page and brick), kept where it agrees with the cell-either-side normal within ground's noise (about
  6°; the narrow one past 10°, so edges and buildings stay as sharp as before), and reads baked occlusion over 0.75 as
  open (open slopes baked 0.72–1 in the same bands). The far cache is unchanged; faint broad bands remain (D830).
  Construction keeps its edges (base surface, roof mesher).
- **Seams between levels** (`lod-seam.ts`): where a level-0 chunk meets a level-1 node (and level 1 meets level 2) a
  seam joins the two levels' boundary edges; a coarse boundary vertex goes to the nearest fine edge, except that one
  whose nearest fine edge faces the other way (a thin slab's far side, cosine under −½) goes to the nearest fine edge
  facing its way (cosine over ½) when that lies at most a coarse cell farther, so a roof slab a fine cell thick that
  the two levels place a cell apart is closed side to side, never by a flap through it (plan-47l §8a 47L.2).

- **Fluids** (render spec §1): every liquid surface is drawn by one **fluid shader** (three-adapter `fluid-shader.ts`;
  one program for voxel liquid and mesh water, made per liquid material and again when the tier changes).
  **The surface.** Inside the detail ring each chunk's liquid part (`derived-liquid.ts`, render spec §1 *The liquid
  part*: the derive sections' liquid tops, the bottoms seen from below and the sides only where the liquid pours or
  steps down, its tops' corners at the mean of the joined surfaces round them so a surface stepping down column by
  column (a river) is a slope (`derived-liquid-smooth.ts`), each vertex with its depth to the bed, distance to the shore and flow, capped
  at the derive's 3-cell pad, its tops carried flat over the natural ground beside them until the ground drawn there
  covers them (`derived-liquid-bank.ts`, at most 3 rings: the ground hides them, so the waterline is where the soft
  ground crosses the surface, never a cell's edge, and no gap opens at a rounded bank; a beach gentler than the rings
  keeps its waterline at the third ring, and water written level with flat banks follows the ground's one-cell
  rounding along the cells), and the liquid's runs for the eye test) is one more mesh of the chunk's draw
  (`voxel-liquid-draw.ts`): its tops cut into 0.5 m cells so the waves have vertices, its quads grouped by
  material, each group that liquid material's program. The program is transparent and sorted before the other
  blended draws (`FLUID_RENDER_ORDER`), depth tested and written, both faces in one draw; its vertex stage moves the tops by the
  one wave sum (below), faded to nothing over the first metre from the shore; its pixels colour by depth from the
  scene's depth copy (absorption and scattering), refract a scene-colour copy where the tier has one (else the
  liquid blends over the scene untinted), reflect as a lit material does (the sky and the environment; the
  screen-space reflections are for opaque surfaces), drag their detail normals with the flow in two phases, foam
  at shores (the shore the farther of the cells' distance and the water's depth there, so the band follows the drawn
  waterline), in fast flow and where things move, and add the material's glow. A material's block is its
  `voxel.fluid` over its params read as a `water` material's; a material naming a graph draws the graph with the
  shader's terms as its `fluid` node (W2) and the waves still move its vertices. The programs draw with the material
  library's clock and the waves' wind (`MaterialLibrary.fluid`, `material-library-fluid.ts`), are made with the
  first liquid face (a world without liquid compiles nothing), receive shadows and cast none, and are replaced alone
  when only the liquid part changes (a chunk batch's `liquid` entry). A glowing liquid's cells reach the light
  volume's emitters through its glow grids (`voxel-light-volume-liquid.ts`: the shader grids with glowing liquid
  written in, read by the glows and emitters only); nothing else of the light volume reads liquid. Mesh water (a
  `water` material, a made spline's water) draws the same shader with no shore or flow of its own. Structure grids
  draw their liquid the same way (the same derive and chunk view; not looked at in a picture).
  **From near to far.** The far field's water (below, *Liquid past the detail ring*) is drawn with the same look: the
  shader's own functions at a pixel, over level faces (`fluid-far-shader.ts`). What a pixel is too wide to show of a wave
  or of the detail pattern leaves its normal and widens its roughness on both sides alike, and waves that are in the
  normal alone are read where a view ray would have met them raised (`fluid-filter.ts`), so flat water shows an eye
  what raised water does. The near water gives way to the far within the detail ring (`fluid-band.ts` in the shaders,
  `voxel-fluid-handover.ts` before each frame, `VoxelWorldDraws` holding both): over the last third of it its waves
  sink to the level, over the last eighth its pixels go by the fades' dither while the far water draws exactly those,
  and it ends short of every edge the near field cuts it at, so neither the ring's ragged rim nor a chunk still to
  stream in is seen; what the far field does not hold (a brook, water under a bridge) stays.
  **Ripples**: a ripple field round the camera (three-adapter `fluid-ripples.ts`, the material library's, on a
  `CameraWindow` of the tier's size × 0.125 m, §6 row 4), one compute step a frame of a damped wave equation, pushed
  by the interaction field's movers (a walker or swimmer moving through the water; one standing still makes none)
  and by a ring for each splash the runtime asks for; its slope bends the tops' normals by the fluid's
  `foam.interaction`, and a graph's `fluid` node reads its height and normal. It runs only while a fluid is drawn and
  something pressed or splashed in the last 5 s (WebGPU; nothing on WebGL 2).
  **Tiers** (the lighting tier table's `fluid` row, project-model `LIGHTING_TIER_SETTINGS[tier].fluid`; a level
  picks it by its tier, or by its own `water`, its own `reflections` laid over the tier's): low (the Iris Xe) draws no scene-colour copy and
  no refraction, no light shafts, a ripple field of 128² (16 m round the camera) and at most four waves a surface;
  medium and high the copy (at the frame's size: the level's render scale), shafts, 256² and 512² ripple fields and
  every row of the wave set (unverified on target hardware). Caustics under the surface are on at every tier where
  the fluid has them. A fluid with more waves than its tier draws its first ones: the simulation's waves and the
  underwater waterline sum the fluid's whole count at every tier, so a game's answers never depend on the player's
  level. The memory table counts the ripple field (`fluidRipples`) and the scene-colour copy (`sceneColour`) per
  tier (§6 row 7).
  **A world's sea** (W3, `@thirdlight/voxel` `sea.ts`): its cells are composed where chunks are read, never stored.
  The backend floods its mask (`sea.bin` beside the far cache, a bit a 2 m column, the flood over the 0.5 m cells of
  the surface row so a dike one cell thick holds; a gas is open to it) from the region files' edge before each whole
  far build, and after each edit over the changed chunks' columns (no flood when no column's openness moved),
  building again the rows of every column whose sea flipped; the edit's answer and the editor's feed name those
  chunks with its media side, a layered stroke's too. The mask is written with the edit, not with the far rebuild
  after it, so the sea round the camera is right at once however long an edit mode holds the far cache; a page reads
  it again after a change that moved water, and the chunks it read before the mask was there once more with it
  (`SeaChunkSource`'s `dry`). Setting the sea again in the scene (its level or material, set or taken away) floods
  the mask whole and builds again only the chunks of the columns sea under either sea: the world's revision moves on
  with no cell written (`seaChanged`) and the feed names them. A cell below the level is sea only where its cell
  column is air up to the level (a cave sealed under the sea bed stays dry); a stacked world's floor bounds it. The
  far build (`FarWorldSource`), the editor's page (Scene view and Play: `SeaChunkSource` over the world grid's
  lattice, the mask from the far route's `sea/sea.bin`) and an export (the sea job in its voxel workers,
  `SEA_COMPOSE_JOB`, from the shipped mask) compose it, one composition (`composeSeaColumn`).
  **Flow** (`@thirdlight/voxel` `water/flow.ts`; render spec §1 *Flow*): one function of the cells and the world's
  flow records (its scenes' flow guides, a spline's `flow` section or a river spline's, and each liquid's
  `flow.speedScale`: project-model `flowFieldOf`, made alike by the Scene view's page, the runtime from the shipped
  scene and materials, and tests). Guides move the fluid along their curve, a surface that is not level flows
  downhill, a side where it pours falls; a still body reads exactly 0. The liquid part's vertices carry it (the
  records reach a derive job cut to the guides' segments that reach its chunk, `StreamFlow`, beside the piece
  table; a changed guide derives again only the liquid part of the chunks its band reaches); the runtime's world
  host answers it at a point (`flowAt`, what `ctx.water` reads) and its falls and flowing surfaces over a box
  (`liquidCells`, what mist and ambient sound place from), byte for byte as the vertices; the world mode's flow
  arrows read its point form (`flowArrowsIn`). Water bodies and river splines wet the ground over their shore
  (`bankWetness`), in the same undo step as their liquid; the shared course arithmetic of a river's writer and the
  guides is `structures/course.ts`.
  **The settle** (`@thirdlight/voxel` `water/settle.ts`, runtime `voxel-world-settle.ts`; `plan-local-water.md`): liquid
  moves at run time only where the game runs (Play, exports), on the simulation thread, 20 ticks a second of game time on
  the fixed step (`SETTLE_TICK_HZ`), with momentum: shallow water over **spans** (a column's open run from floor to roof
  and the depth of one liquid in it) joined by **pipes** that keep their speed. Only what a change woke moves (the liquid
  in and beside a `ctx.voxels` edit's boxes, a restored save's cells, spans beside a chunk that was not resident once it
  arrives), by tiles of 4 m that sleep at rest; a world at rest never moves on its own. **Near only**: the full rate
  within `SETTLE_NEAR_M` (48 m) of what the world streams and collides round, a quarter of it out to `SETTLE_REACH_M`
  (96 m, or a chunk inside the loaded ring), and beyond it is frozen: its cells written, its spans let go, no work until
  somebody comes. **Bounded** in counts, the same at every tier: `SETTLE_SPANS_PER_TICK` (5,120, the frame budget's
  `settleSpansPerTick`), `SETTLE_READS_PER_TICK`, `SETTLE_CHUNK_WRITES_PER_TICK` (2 chunk columns, each at most every
  fourth tick); what waits has its turn next, so more water moves slower, not dearer. The `fluidSettle` slice (2 ms) stays
  a reading: a tick over it is counted, never cut. Sources stand at their level (the sea's, a `source` body's and a
  river's cells as shipped; ground the world ships that a dig opened under the water table), giving and taking; a
  liquid's flow rate (W1 `flow.flowRate`, else its profile's: water 1, lava 0.05) slows it and takes its momentum, 0 only
  falls; a full roofed span is under pressure, so water rises past a wall it passes under; the world's edge (the box its
  listed region files cover, `regionFilesColumns`) is a wall. Depths are integers (256 a fill step) and moves exact; the
  cells follow within a step, and `ctx.water` answers the held surface and speed while it moves (`levelAt`). Its writes
  are one change a tick, a write a chunk through the runtime overlay (`VoxelStreamer.editCells`: liquid-only cells feed
  the liquid part, the banks it wets the shader data), so they read at once and save as cells (W6: nothing else is
  saved; a restore wakes its cells). Between them the page draws the held surface: `FluidSettle.takeSurfaces` hands on the
  tiles that moved (`Runtime.takeWaterSurfaces`), and three-adapter's `moving-water.ts` keeps them in a table round the
  eye that the near fluid's vertex stage raises its tops to. In the editor bodies
  regenerate exactly when their ground is edited and the settle never runs; a stroke made with the water table's
  preview fills what it opened under the table in its own step (workspace `voxel-water-table.ts`).
  **Waves** (project-model `fluid-waves.ts`; render spec §1 *Waves*): one function (`waveAt`, `waveHeightAt`) of a
  fluid's `waves` block, the wind at the point and the clock: a Gerstner sum of up to eight rows of a fixed set,
  turned toward the wind and scaled by its strength with gusts, flat with no wind. The gusts are the renderer's
  (project-model `wind-gust.ts`: the noise bytes, its read and scroll, `windGust`); the simulation's wind is the
  runtime's `WaveWind` (the scene's and scripts' wind, the zones, the step clock; `RuntimeVoxels.wavesAt`), the
  scene's own wind reaching it through `VoxelWorldPorts.sceneWind`. The fluid shader sums the same function written
  over its arithmetic (`WaveMath`: numbers and TSL), its TSL evaluated on the CPU against
  `tests/fixtures/fluid-waves/`; the page draws them at the time of the step it draws (`MaterialLibrary.tick`'s `game`).
  In an online game every machine's waves go by the server's clock (`RuntimeOnline.clockAhead`), as that is shown
  there: a floating body the server moves lies on the waves it is drawn in.
  **Queries, events and swimming**: `ctx.water` (runtime `runtime-water.ts`, types `water-api.ts`) reads one path: a
  world's liquid column at a point (`@thirdlight/voxel` `liquidColumnAt`: in the liquid, or under the point within
  4 m through open cells; the cells' level, the bed, the flow function's answer; host `liquidAt`, the world grid's
  cells) with the fluid's waves laid on the level. `at` answers in-fluid, material, surface with waves, level,
  depth, bed, flow, normal and the fluid's density; `raycast` marches it by half voxels and halves the crossing;
  `events()` (and the owners' `ctx.events`, the primitives' channel) say when a player character's feet or a gravity
  body's underside went 0.1 m under the level or came 0.1 m over it (no waves: no chatter), after the step's physics;
  a loose body goes by the surface it rides, one another machine moves by where its box is (`LooseBodySystem.wades`), so
  its splashes, wakes and events come on every machine.
  The 3D controller (both profiles, free or on a plane) swims while the fluid over its feet stands at its
  `swimDepth` share of its height (optional controller fields: `swimDepth`, `swimFloat`, `swimSpeed`,
  `swimClimbOut`; runtime `character-swim.ts`): no gravity, its swim speed where the input points plus the flow,
  floating toward its `swimFloat` share under the surface; jump held lifts, the climb action pushed down dives;
  against a bank the character profile climbs out by its ledge climb, the arcade profile leaves with a jump.
  **Effects**: after each step's fluid events the runtime (`fluid-effects.ts`) asks the renderer for the Basic Kit's
  effects by id (project-model `FLUID_EFFECTS`: `basic-splash`, `basic-wake`, `basic-mist`; a project without them
  draws nothing for them): a splash once for each entry falling faster than 3 m/s (its strength also rings the
  ripple field), a wake puff every 0.25 s of moving through a fluid faster than 0.5 m/s against its flow, and a
  looping mist at the feet of the nearest six falls of 1 m or more within 24 m of the camera. Every fluid plays them:
  the fluid block has no field to turn one off or name another (an owner question). The velocity an event reads is
  the step's own; an object with an `interactor` and no body (what scripts move) is followed by its origin, and its
  velocity is its move between two steps' fluid checks (a script's write lands after the check: `fluid-movers.ts`).
  **Buoyancy**: a loose body (`physicsBody`) floats, sinks and drifts. Before each physics step the port asks the
  runtime (`FluidAt3D`, answered by `floating.ts` from the reading `ctx.water` gives) for the fluid round every body
  in motion, and four times a second round those at rest near a player: the surface over the body's middle and its
  slope (a body reaching further than 1 m from its middle lies on the plane through four points round it), the flow,
  how fast the surface rises and how much of that is waves, how deep the waves stir the fluid (wavelength / 2π),
  density and thickness. The port (`fluids3d.ts`) cuts the skin of the body's colliders with that plane
  (`wet-shape3d.ts`, exact for boxes and hulls) and puts four things on the body as forces the solver spreads over the
  step: the lift at the middle of what is under, a hold against the fluid's own motion that never overshoots it, the
  waves' own acceleration less the deeper the body lies, and the mass of fluid that moves with it (without which a box
  ten times lighter than water would leap out). A body that carries a character lets its capsule through in the solver
  (`groups3d.ts`), which would otherwise hold the body down as a wall does; the character rides on what the body did.
  What a player's animator and matched motion are told is their speed over what carries them (a mover, a loose body:
  `PlayerControllers.ride`). The runtime's gravity bodies sink to the bed.
- **Climbing and parkour** (design: `docs/plan-climbing.md`): what a character may hold or jump over is said by marks
  and nothing else (project-model `climb-marks.ts`: `climbable` on an object for its colliders and those under it, a
  structure's whole grid; `ledge`, a line placed by hand; `voxel.climb` on a material). Where the edges and sides are
  is never derived, baked, stored or streamed: the character casts rays at the colliders it meets anyway when it needs
  one (runtime `climb-probe.ts`; up to 17 a step while it holds on), so an edge is right in ground that is dug and on
  what moves or stands turned. The rule of what counts as an edge is one (`CLIMB_TOP_MIN_Y`, `CLIMB_SIDE_MAX_Y`,
  `CLIMB_EDGE_MAX_Y`), read by the game and by the Scene view's guides. Whether a move has room is the physics port's
  clearance test and capsule sweep through its broad phase (`physics-rapier` `room3d.ts`), whose cost does not grow
  with the level. Both movement profiles ask one `CharacterParkour` once a step, before swimming, climb volumes and
  their own motion; while it swims or holds a climb volume it takes hold of nothing. A move its hands carry reaches the
  port as held (`stageCharacterMove`'s third argument, the older ledge climb's too): it is swept against what is in its
  way, but no floor close under it draws it down, so its height does not tremble and a camera at its eyes holds still.
- **Under a fluid** (render spec §1 *Under a fluid*): the chunk draws keep their liquid runs, and the views that draw
  liquid answer where the camera stands in it (voxel `liquid-eye.ts`, `liquidEyeIn`: in it, or up to 2 m over a
  surface) to the material library's fluid side (three-adapter `fluid-underwater.ts`, `Underwater`). The post stack
  draws an underwater pass after the fog volumes (a scene's `fogVolume` boxes, a post pass lit by the same fog term
  since 51.2: the sun and ambient once a pixel at the middle of its rays' fog, the lamps gathered along it (above),
  the scene's lights handed in, `lit` 1 and no glow; their
  `color` and `density` written by scripts since 51.1): the split where the near plane crosses the moving surface (the one
  wave sum, its height over a world point), the fluid's tint and fog by the metres of water a ray runs through,
  caustics on the ground and light shafts in screen space while the eye is in it (each by tier, above). The surface
  seen from below shows the world above inside Snell's window and mirrors the water outside it. The page's listener
  takes the eye's fluid's muffle as a low-pass on the sfx and voice buses (game-host `audio-buses.ts`); the
  simulation places ambient water sound from the falls, flowing surfaces and shores near the listener, pooled to 8
  loops of the fluid's `sound` set (runtime `fluid-ambience.ts`; the engine ships no water sound). Not built:
  caustics on the ground under shallow water seen from above; the eye in mesh water.
- **Gas** (47b.7; lit since 51.2; **marched since 51.4**, which replaced the hull and the eye's layer; the material's
  `interactive` and `regrowSeconds` exist since 51.1 and are read since 51.5 by **fog's presence field**, below): inside the detail ring each level-0
  chunk's gas part (`derived-gas.ts`: the sections' gas as runs up their columns with their per-cell densities, F3;
  the hull quads are no longer derived, derived version 43) feeds **the density window** (below), and **fog's march**
  (three-adapter `fog-march.ts`, `FogMarch`, held by the material library's fluid side beside the underwater view)
  draws it as a **stage of the post stack** after the scene pass and its screen stages, before the fog volumes and
  the underwater view. **The march**: each pixel's view ray from the eye (or where it enters) to the scene's depth
  behind it (the scene pass's own depth target: no copy of the depth buffer), clipped to the window's box tightened
  to the chunks holding gas (`FogDensityWindow.gasBounds`), the tier's `marchSteps` (32 / 48 / 64) spread evenly over
  that span, each started at a per-pixel offset (interleaved gradient noise) that changes every frame where the stack
  resolves frames over time (TAAU: every level in Play), a still one elsewhere (the Scene view); a ray stops once
  under 1 % shows through. A ray whose steps would lie closer than the window's texels (closer than 0.1 of optical depth
  of the densest gas near, or a quarter of the finest noise, where that is less: `fogFinestStep`) takes fewer, in whole
  runs of 4 (`fogRaySteps`); a gas whose full density holds under 0.15 of optical depth over all the reads toward the sun
  takes one read for them all (`fogSunWhole`). `?fogSpares=off` takes every step and read, to compare. A gas so thin that
  0.02 of optical depth of it spans two of the window's texels or more, and whose noise is as coarse (a haze over a
  street: `fogThinGas`), is read less often: one read stands for as many steps as that depth and a quarter of the noise
  allow (`fogThinStep`), as long as those stay clear of every gas that is not thin (`fogStepsAtOnce`; the window's empty
  air holds for each block how far the nearest such is, beside how far any is). `?fogThin=off` reads it at every step,
  to compare; a number sets that depth. Between two gases
  a ray goes over the air in one go, to the very step it would have come to one by one, so the picture is the same
  (`fog-empty-air.ts`: blocks of 8³ texels hold how many blocks away the nearest gas is, made anew when a fill brings gas
  where there was none or takes the last of it; `?fogAir=off` takes the steps in between, to compare). **Density**: the window's filtered (trilinear) read, so a bank thins over its last texel
  toward every edge and ends in the air, never at a cell's face; faded to none over the window's outer texel (the
  texture repeats); the slot (its gas) read nearest, or in a rim's outer half texel the highest of the eight texels
  the read blends; a gas's `noiseMetres` breaks the density up with noise of that size on the world's grid
  (`FOG_NOISE_STRENGTH` 0.7 either way: the engine's one strength), Perlin's gradient noise read from one repeating
  tile (`fog-noise.ts`: 16 noise lengths a side, 128³ bytes, made on the page with the first program that reads it:
  worked out in the shader it took about half of every read). **Light**: fog-light.ts's one term
  (`fogLightTerms`, over `ScalarOps`, the fog volumes' too): the key light's colour by the sun field's shade plus the
  ambient (the light volume's open-air read at medium and high, the flat term under the stand-in's share at low),
  through the Lambert factor, the material's `lit` share of its colour drawn by it and `glow` added. At medium and
  high the shade is read at every step and `sunSamples` (2 / 4) reads of the gas toward the sun a step (each twice as
  far as the last: 2, 4, 8, 16 texels) darken it (`exp(−τ)`), so fog under thicker fog and in a building's shadow is
  dark and the sun falls through gaps in shafts; at low the shade is read once a ray at the middle of the fog it
  crossed (no shafts). The ambient is read once a ray there. **Lamps** (51b.1, `fog-lamps.ts`): the local lights'
  irradiance at a step's point, added in the term beside the sun and the ambient (the same 1/π; `lit` applies), read
  through the clustered light grid lit surfaces read: the point into view space by the view matrix the lists were packed
  with (`ClusterGpu.view`, beside their projection: the post pass's quad is not the packing camera), its cell, its list;
  point and spot lights by three's falloff and cone, rect and line lights by their centre (colour × the cosine from
  their facing over d², both sides where two-sided, d² not below the half diagonal's square; no LTC), a shadowed light
  by one compare in the shadow atlas at the point (bias only), no cookie, no room test, a light whose mask leaves out
  layer 1 none; an unshadowed lamp lights fog through walls, as surfaces. Read once for every run of `lampStride` reads
  of the gas (the tier's fog row: 4 at low, 2 at medium and high; 0 none), at the run's end, the same round of the loop
  for every pixel (a pixel's own would keep its thread group reading in every one): where the pixel's offset falls in the fog the run holds
  (`fogLampReadAt`), and that light stands for the run's fog. A thin sheet is lit where it stands, a thick bank at its
  front, and over pixels and frames the reads mean what one in every step gives (D1914). A draw's
  program keys on the clusters' `shadows` and `areas` flags alone, a post pass's (the march, the fog volumes) on whether
  there are lamps: it reads all that lamps may be, so it is not built again for one. None binds the light tables. The far fog and the fog
  volumes read the sun and ambient once a pixel (the far fog an optical metre in, the fog volumes at the middle of the
  ray's fog weighed by each volume's share) and gather the same lamps along the ray, each point by its share of what
  the eye sees (`fogStepShare`): the far fog at its 8 density steps, a fog volume at the tier's `volumeLampPoints`
  (4 at low, 8 at medium and high) along each box's span, moved per pixel and frame (`fogPixelJitter`, the march's);
  one read a pixel drew a lamp-lit box's faces (D1250). The volumes' stack is built again when the first lamps come or
  the tier's points change (`fog-volume-ray.ts`). A ray crossing two gases
  takes their weighed mean colour, lit share and glow. **Resolution**: drawn into its own target at the tier's `marchScale` (0.5 at every tier) of
  the scene pass's size (half float: the colour premultiplied, what is let through; beside it how far the texel
  marched), then laid over the picture by a four-texel upsample weighed by how near that is to the pixel's depth. A texel
  marches to the nearest of the four pixels it covers and the next one to the farthest, as on a chessboard
  (`fogTexelDepth`), so a branch or a post thinner than a texel, and what is seen past it, each find a texel that ended
  there; with each texel's middle alone every other railing in fog was drawn as the fog behind it (D1914). The look's numbers per window slot
  (colour, extinction a metre, lit, glow, noise size) are uniform arrays set each frame from the surface's material
  table (`VoxelSurface.tableEntry`: `gas`, `gasLight` with the noise size in its third value), so a record's change
  reaches the fog with no part read again. **Cost and absence**: the stage is in the stack only while a view's window
  holds gas (`FogMarch.included`; the stack is built again when gas arrives or leaves the world and when the tier's fog row
  or, with gas in view, the kinds of light it reads change): a world without gas builds no program. GPU pass category `fog` (`voxel fog march`:
  its hide skips the stage's body). Texture units (`voxel-texture-units.test.ts`): the march 0 / 6 at medium and
  high (window, depth, shade lines, the volume's pool and index, the lamps' shadow atlas) and two storage buffers (the
  sun field's cover, the light lists), 0 / 4 at low (no volume) with the same two buffers; its composite 0 / 4. **Order**: over
  everything the scene pass drew, transparent draws too (none writes depth, so fog behind a pane is laid over the
  pane); liquid is opaque and in the depth, so fog over water is exact. One window is drawn a page (the first world
  whose window holds gas). **The density overlay** (`VoxelWorldDraws.setGasOverlay`, the world mode's fog view
  switch): each pixel coloured by the densest gas its ray crosses (blue, magenta, yellow), 0.85 opaque, a uniform.
  `?voxelGas=off` makes no window and so no march (a cost comparison). **Fog's presence field** (51.5; three-adapter
  `fog-presence.ts`, `FogPresence`, held by the march): where something pressing the interaction field (§6 row 4)
  passed through an `interactive` gas, a 2D state on a camera window of the interaction field's own texels (256² ×
  0.25 m, `WindowTargets`, rgba16float: the share cleared, and multiplied by it the band's feet and top relative to a
  base that follows the eye in whole metres, and the regrow rate). One compute pass a frame (WebGPU only) reads each
  texel upstream by **whole cells** (the window's move and the wind's drift, a twentieth of its speed carried over
  frames until it makes a cell: a fraction a frame through a filter smeared a lane to nothing within metres), lets it
  fill back at its rate, and clears it again where a mover presses by the press × its share of 1 m/s (one standing
  still clears nothing), taking the mover's band and the rate (1 / `regrowSeconds`) of the gas its band crosses,
  read from the density window at three heights up it (no interactive gas there: nothing cleared). No pressure solve,
  no drag: the fog is thinned where the mover went. The march thins an interactive gas's density by the field's
  filtered share within the band, fading out over 0.5 m past its feet and top (`FOG_WAKE_FADE_M`): one simulated
  layer, so fog on another storey is untouched. No pass is made until a drawn window holds an interactive gas and
  something presses; the march's program reads the field (key `/presence`) from the start in a world whose material
  records hold such a gas, by a uniform that is off while nothing was cleared, so a first step into it builds no
  program in a frame; the pass stops the window's longest regrow after the last press. The
  tier row's `interactive` runs it (medium and high; low off: its pass read about 0.36 ms stand-alone on this host; the
  row is the level's own `fog`'s where it has one);
  `?fogInteractive=on|off` sets it at any tier. Memory `fogPresence` (1 MiB where it runs); texture units, the march
  with it 0 / 6 (0 / 4 at low with the flag); GPU pass hide `fog presence field` (category `fog`). A CPU reference
  (`fog-presence-reference.ts`) runs the same steps (`ScalarOps`). **What it cannot do**: take a lamp's light
  (51.7's froxels, if built); drift as a bank with the wind (only an interactive gas's lanes drift); flow round a
  mover (it is thinned, not pushed); be seen past the window's edge (the far fog draws from
  there out, §3 *Fog past the density window*); fog a transparent draw per pixel by its own depth (it lies over them all);
  draw on the standalone voxel world page (it has no post stack). **A structure grid's gas** (51b.3) is in its world's
  window: a texel whose middle, moved into a grid's frame, lies in its structure's box (the lowest grid id where boxes
  overlap) holds that grid's gas, each of its k³ cell middles taking the grid cell it falls in (air outside the box;
  density their mean, slot the densest's: voxel `gas-window-grid.ts`), and none of the world's; a grid's gas
  arriving, changing or leaving, or its place or box changing, reads only the texels round its box (old and new). One
  window, one march: no texture or march step was added. World fog in a box's open air (an L's notch) is cut with it
  (51b's default 5); a grid's fog is not in the far fog's channel (default 3).
  Looked at: pictures L23, L24, E8 (plan-47b §9 "47b.7"); lit (plan-51 §9 "51.2"); marched (plan-51 §9 "51.4").
  **The density window** (51.3; the first GPU window of a derived field, §6 rows 1 and 4): a 3D texture of the gas
  round the eye, `rg8unorm`, two bytes a texel: the density (the mean of the texel's cells over the full density) and
  a material slot (0 no gas; else the window's slot of the densest cell's gas; `slotMaterials` names each slot's
  material id, which indexes the surface's table). Its shape is the tier's `fog` row (low 1 m texels, the mean of
  2 × 2 × 2 cells, over 64 × 32 × 64; medium 0.5 m over 128 × 64 × 128; high 0.5 m over 256 × 64 × 256), its bytes
  the `fogWindow` memory entry (256 KiB, 2 MiB, 8 MiB, counted in the resident bytes). Filled from the gas part's
  per-cell densities (the derived step 42, F3: a nibble a gas cell in the runs' order) by one arithmetic
  (`@thirdlight/voxel` `gas-window.ts`, `fillGasWindowBox`, the page's and the tests' reference), never from the
  voxels again. **Placed** by the camera window as a box (`CameraWindow` with `layers`), its origin in steps of 4
  texels round the eye; its height follows the eye only within the span of the gas chunks under its square (a step
  past it each way), so an eye high over a bank still holds the bank; **toroidal** (a world texel t at t mod n, the texture
  repeating), so a move reads and sends only the slabs it entered; a jump past its size clears it and reads every gas
  chunk again. **Fed** by the chunk view's gas draws (`VoxelGasDraws.window`): a level-0 chunk's draw shown, replaced
  or removed, or a batch's `gas` entry, touches the chunk (a chunk drawn empty, all air, keeps no draw on the page:
  the batcher sends gas arriving there as a whole draw, not a `gas` entry); each frame (`VoxelWorldDraws`' tick, round the page's eye)
  the touched chunks' boxes are read within the arbiter's `fogWindow` slice (1 ms, at least one a frame) and sent
  through `region-texture.ts`, the box alone. Made with the first chunk holding gas, made again when the tier's shape
  changes, let go when the last gas chunk leaves. For a shader the uniforms `box` (its first corner in the view root's
  local metres; w 1 while it holds gas) and `phase` (that corner's texel in the texture; w metres a texel);
  `fogWindowTexel` is the CPU form. Measured on the bench fog (4 chunks, plan-51 §9 "51.3"): 8 KiB sent a chunk
  arriving at low, up to 64 KiB at medium and high; the whole bank read in 0.4 / 0.9 / 1.5 ms (low / medium / high)
  of page CPU. Not in it: structure grids' gas; a page that names no eye (the window follows the page's eye: Play and
  the Scene view name one); more than 255 gases in one window's life (the rest drawn as the last slot, counted).
- **Ground cover** (47b.9): what a material's dressing grows (§6 row 6) is drawn on the world grid's chunks inside
  the detail ring, as rows of the culled-instance table through the point-set cover path; no draw path, culling,
  wind or bending of its own. **Made where the world runs** (`@thirdlight/voxel` `cover-stream.ts`,
  `ChunkCoverStream`): a `voxel-cover` job a chunk column (project-model `voxelCoverPoints`, served by every voxel
  worker entry), asked once a chunk of the column is drawn at level 0, for the rows of its drawn chunks, from the
  column and the eight round it as the game sees them (its changes laid over), the build's cover table, the
  keep-clear boxes within 8 m of the column (binned by column once when the list changes, each box named by its
  prop's id, `CoverClearBoxes`) and the structures' stamps. Not a derive part (the scatter core is above the voxel package).
  **Its turn**: a column within 64 m of a view (`COVER_NEAR_M`) that has had no cover yet goes in line with the chunks'
  own jobs, by the same distance, once every chunk of it and of the eight round it is loaded and its own are derived
  (`stream-columns.ts`), as many at a time as the pool has workers: the ground a level starts on is not seen bare
  until the whole ring has streamed. Every other column's job waits in the pool's background queue, at most a quarter of
  the workers, and is not asked while a load or a derive waits for a worker. **Carried by the chunk draw batch**
  (`ChunkDrawBatch.cover`, applied after the batch's chunks): a column's cover comes after its chunks' draws and
  goes in the batch that removes the last of them. **Made again** when a drawn chunk of the column or of the eight
  round it changes in shape, material, wetness or liquid (`COVER_FED_BY`; never for a gas-only change), the column
  that changed at once and the eight round it when the changes have rested a second (`COVER_REST_MS`; five at most
  while they don't, `COVER_LONGEST_REST_MS`), one after another: what is broken or dug changes many times in a row,
  each job reads the ground of nine columns, and beside the change plants only shift a little. Also when a
  chunk beside it loads that holds something (one of air changes nothing), when one of its chunks is drawn or no longer drawn, when a structure's stamp lands or
  leaves, when the table changes (a dressing, a material's dressing: every column, no chunk derived) and when a
  keep-clear box comes, goes or moves (the columns within 8 m); an answer equal to the one sent last is not sent.
  An edit inside one chunk is a job of about 13–24 ms of a worker, and eight more once it rests. **Drawn** by `three-adapter`
  `voxel-cover.ts` (`VoxelCover`, the scene's `CoverView`): each species of a world is a point source of
  `CoverGpu`, its columns' sets stored in the rule's point atlas and written as rows by `CoverRows`
  (`cover-row-writer.ts`: as many blocks of 256 points a frame as its slice has time for, the rest in the next ones,
  and copied from place to place when the atlas grows or is packed down), drawn with the species' model and its materials (wind and the interaction field where a
  material reads them), receiving shadows and casting none, out to the scatter rule's default cover distance
  (40 m, thinning from 60 % of it), or the species' own `coverDistance`, never past its world's cover reach at the
  level drawn (the draw block's `coverReachM`, the detail ring: `CoverView.setReach`, once a frame), the level's
  `groundCover` share of each set at most (`setDensity`; the ground takes the colour of the clumps left out), lowered by its
  `sink` and bent by its `bendAway` (a dressing species' drawing fields, render spec §1); a mesh's cover is in no
  world and keeps its rule's own distance. **Its end**: over the band from 60 % of the reach to the reach the
  share of clumps kept falls and each clump drawn is scaled down by the same ease (`coverFadeSteps`, the row
  placement's per-draw reach, the view only), to nothing at the reach. **The ground's colour past it**: a voxel
  material whose dressing grows cover tints its ground toward the cover's mean colour by the share of ground the
  cover hides, as much as the clumps have thinned away (`voxel-cover-tint.ts`: the material table's cover tint
  block, the near surface and mesh rings by distance, every far draw's `farColour` whole), and only where the view
  grazes the ground: the weight × `1 − smoothstep(0.05, 0.25, N·V)` (`coverGrazeSteps`, N the surface's own normal,
  V toward the eye), so from above and on hillsides facing the eye the ground keeps its own colour; the far palette
  (baked into the coarse bricks, no view) is face-on, untinted. The values are made at
  run time where a page makes its cover table, by one function Play and the Scene view both call (three-adapter
  `coverTintsOf` over project-model `voxelCoverTints`): a species' colour is what its model draws (the stamp's
  `stampColourPicks` for which colour and texture each material draws, the texture read at each triangle's UVs,
  `modelDrawnAlbedo`, not its mean: the kit's plants share one atlas; a texture's tail decoded as the material means
  read theirs), its share its density (at most one a spacing²) × its drawn level's footprint (its triangles' area projected on the ground) × its
  mean scale², the dressing's species weighed by share, summed and capped at 1, its reach the farthest species'
  `coverDistance` (the world's reach caps it where drawn). Nothing stored or shipped; conditions are not weighed. **First draw**: the path knows the page's scene, so the scene's table takes a species with its first sets
  and no ring of the other path is made; the rows' draws are handed to the program warmer and built by a
  precompile before any frame draws them (rules of one layout share one program: every foliage material of a library draws through one set of nodes, its
  wind, flutter and root-colour numbers read from the material drawn, `foliage-nodes.ts`). Both faces of a
  blade are shaded with the model's normal (the foliage program turns three's back-face normal back, D847).
  **Kept clear**: a surface a stamped object's whole cell stands on (a trunk's foot, a rock; its partial cells
  close no sky, so a crown has grass under it), and the boxes of the objects marked Static that have a model and are
  not stamped (a game: their light shape's box where they stand when their scene loads; the Scene view: the bounds of
  what it draws, again as objects change).
  **Structures**: a game's world reads a house through its stamp (nothing grows under its floor); the Scene view
  keeps each structure's box clear instead (D846); a structure grid's own surfaces grow nothing. **Budget**: the
  memory table's `voxelCover` entry (96 bytes a resident point; past it every set hands over the share of its
  points with the lowest thresholds, so cover thins evenly) and the frame arbiter's `voxelCover` slice for handing
  arrived sets to the path and for writing their points out. In Play, exports and the Scene view through the one batch and the one path. **What it
  cannot do**: be seen past its reach or the detail ring (the rings phase); cast a shadow; draw its first frame
  without a hitch (D844); follow a static prop a script moves. Looked at: pictures L25, L26 and the Scene view
  (plan-47b §9 "47b.9").
- **Large plants** (47p.7, P6, 52.3; drawn where their cells are not, by the one mask of the levels drawn, as a stamped
  object's model is, §2; three-adapter
  `voxel-plants-draw.ts`, `VoxelPlants`): never scene objects, each species of a world a set of stored copies of its
  model in the stored scatter's path (`StoredScatter.setCells`: rows of the culled-instance table, each copy's level by
  the model's LODs and the shared screen-size rule, §6 row 6), a copy at each plant's foot with its own turn and size,
  only the plants whose foot's chunk is drawn below `propCellsLevel` handed over, out to the plant band's end (the
  stamped objects' rule, `modelDrawnAt`, decided on the CPU a plant at a time: the copies' selection pass serves every
  set and has no binding to a world's mask), a 256 m tile's cell at a time, so a tile whose drawn plants did not change
  is not touched and a forest holds rows only round the camera; where the levels draw them, their cells are drawn.
  **They come and go in place** (`copy-places.ts`): a species' plants are one set, made with half as many places again as
  it has plants. A tile that changed writes those that are others: one that comes takes a place another left, one that
  goes leaves a copy of no size, one that fades has another presence word. So what is kept of a set holds (its programs,
  its rows, what is recorded of it), and only the lamps by a place that was written hear of it. A set is made for a
  species' first plant, for more than it has room for, and when its model or its impostor is ready; a species with no
  plant here has none.
  **Model, impostor, far voxels** (52.3): a plant's copies keep the model's levels by screen size with its own cull
  level left out (`keepLastLevel`: its last level, or the impostor where the species asks, kept), and end by the
  model's size (its level-0 box's height times the copy's scale, `objectDrawEndM` within the detail ring and the
  band's end: the world's `ScatterBand` on the source, the set's `CopyDrawEnd` in the selection's floats) or at the
  band's end, the last `fadeBandShare` of either dithered out by distance across the ground; past it nothing (a
  plant that small is not seen; past the band, its cells). **A swap at a node edge fades in time**: where the chunk's
  level flips, a plant leaving stays in the copies with a presence word (its pools' float 14, the page's clock in
  seconds, signed) and the selection thins it out over `COPY_LEVEL_FADE_S`, its cells opaque under it at once; one
  arriving thins in the same way; then the world is looked at again and the plant leaves the copies (or keeps a run-
  out word until its tile is next made). The share gone (presence and end) rides in the copy's state (6 bits beside
  its levels and its level fade) and the row draw ANDs it into the shared dither, in the view only. A world the page
  has no mask for keeps the cut by distance, with no fade and no end of its own. Stamped scene models follow the
  same band, faded on the CPU (§3 above, the cut). **Where
  the lists come from**: the backend's plants route (`…/voxels/<world>/plants`, by tile, overrides applied; Play's
  under its locator, `?tiles=`: the tiles within the plants' reach of where the adapter sees the world from, read as
  they come within it and let go as they leave, `@thirdlight/voxel` `plant-tiles.ts` `PlantTileReader`, game-host
  `voxel-plants-page.ts`; the Scene view the same way round the point it orbits, with the same reader, editor
  `scene-plants.ts`: never a world's whole list), the change feed's `plantTiles` (the Scene view and Play read the
  held ones of them again, Play's forwarded by the editor), and an export's world row
  (`plants`). The species' models come from the dressings the page holds (the build's, the project's), and with them
  each species' drawing fields as its stored rule's (`plantSpeciesRules`): a species with `castShadow` casts the key
  light's shadow, near the camera only with `shadowDistance` (the copies' near-shadow rows), `blobShadow` puts a disc
  under each plant, `impostorSize` asks the impostor store for the model's impostor (baked once its materials'
  textures are in, over frames by the arbiter's `impostorBake` slice, then compressed on the card to a quarter: `impostor-compress.ts`, held to the `impostors` memory entry, its quad's
  reach declared so its copies are culled; the plants keep their model level until it is), `bendAway` scales the push; a level every vertex of which is drawn past its
  foliage material's `windDistance` builds no wind term in its program (three-adapter `wind-reach.ts`: the draw is
  marked by a geometry attribute that keys its program, worked out from the level's switch for the smallest copy, the
  model's reach at the largest, the project's LOD bias and hysteresis at a zoom of 1, less the way a 150 m/s camera closes in while a level it left fades out (a frame and the cross-fade, 42.5 m); cover's levels alike), a level
  drawn on both sides of it keeps the sway and its fade, and the impostor's quad has no wind;
  absent, plants cast no key-light shadow (cover never does) and draw their meshes. A change of the drawing fields
  alone makes no tile again; `sink` lowers the stored foot and does. **What it costs**: a change of what the worlds' materials grow
  makes every plant tile of every world again before the command answers: 1,024 tiles of the 8 km town in 311 s for a
  species of 0.015 a m² (D857).
  Every kind the world's lists hold is made ready when they are read (a copy of no size of each, in a cell of its own
  that stays): its model, set, programs and impostor are there before anybody comes near one.
- **Liquid past the detail ring**: the far cache's **liquid channel** (§6 row 3; W7, render spec §4 *The far
  fluid draw*): per far node, where a liquid is the top of a 2 m column (its highest liquid surface; a coarser level the
  highest of the columns under it), built with the nodes from the chunks they read and alone after a change that moves
  only liquid (a stroke of water, a body regenerated without a bank to wet, an undo of one: no node or brick is built,
  `voxel-far-liquid-build.ts`). Each column keeps its **depth** too (channel version 2: a byte in 0.25 m steps, 255
  no bed in reach), read on down past the liquid top to the first far-body cell; a coarser level takes the mean of
  the columns under it holding its liquid. The far field reads it with each brick node as rectangles (merged by height,
  liquid and a log2-metre depth band, each carrying its four corners' depths), each a column further where the node's
  ground beside lies under it at the column's middle and stands at or above it at its outer edge (`farLiquidBankRects`: no
  square far shore, no shelf over a drop, no plate under flat ground round a pond), and draws them as level faces in the
  near water's look (three-adapter `voxel-far-liquid.ts`, `fluid-far-shader.ts`; §3 *From near to far*). **What it
  costs**: one buffer of rectangles a liquid whatever the nodes, written again in place by a far change, and two draws of
  it: its deep part, which no eye sees through, opaque (the depth pyramid culls the sea bed under it), and the rest
  blended; the programs of a liquid are made once and built ahead. The waves are worked out at its pixels alone, and what
  a pixel is too wide to show is not: the fine pattern is left out where none of it shows. Near and far water read that
  pattern from one small tile (`fluid-pattern.ts`); worked out at the pixel it was over half of all a water pixel took. **Where**: over the far field's ground,
  in the far draws' depth, and over the near field's (its coarser rings, which draw no liquid, and level-0 chunks past the
  hand-over), in the camera's own, so the waterline is where the drawn ground crosses it; hidden elsewhere in the chunks
  level 0 draws, whose water is the near one. Its open waves go over with the distance into bent ones, groups and a chop
  of longer and longer waves (`fluid-far-waves.ts`), or a wide view of the sea would show the same few waves in rows. Its
  rectangles lie at the level the near water of the place was seen to have, where that is within the channel's height
  step. The far field makes the nodes under the near field last, but those whose drawn stand-in holds water as any
  other (`FarField`): the near field covers their ground and not their water. The sea is in the channel where the far
  build composes it, to the world's edge, and past it to the horizon from the world's sea alone (three-adapter
  `voxel-far-sea.ts` `FarSeaView`, voxel `far-sea.ts`: rings of rectangles round the sea mask's box out to the far draws'
  reach, and the mask's sea columns of region columns no region file covers, merged into rectangles; laid out as far
  rectangles at the sea's level, deep, in the buffer of the sea's liquid; nothing stored, no region file read, a world
  with no sea draws none; drawn only: past the mask's box no cell is composed for swimmers or `ctx.water`). Not drawn: in
  fine nodes and the mesh fallback; the flow of a river, which the channel does not keep (its waves stand but for the
  drift, and it does not foam where it runs fast). The far nodes' and the stream mips' liquid cells are read by no draw.
- **Fog past the density window**: the far cache's **gas channel** (§6 row 3; F2, far cache format 5, `G<level>/`,
  format spec §3.11): per far node, one run of gas a 2 m column (bottom, top, mean density, gas; a coarser level the
  2 × 2 columns under it joined), built **from level-0 cells** with the nodes (the 2 m level keeps about half a deep
  bank's columns) and alone after a gas-only change (a fog stroke, a fog body written, their undo: no node, brick or
  liquid channel built, `voxel-far-gas-build.ts`). The far field reads it with each brick node (a node holding only a
  gas run's top is in its index for it) and the far fog (three-adapter `voxel-far-gas.ts`, `FarGasView`, beside the
  far water in `FarMediaViews`) draws its runs as **boxes** in their own program beside the far shade, adding no
  texture to it (0 / 5 textures at medium and high: see-through's mask, the sun field's shade lines, the volume's
  pool and index, the lamps' shadow atlas; 0 / 3 at low; the field's cover and the light lists two storage buffers):
  at each pixel the ray's span through the box (drawn with its faces toward the eye; one the eye stands in is turned
  inside out, so a ray takes a box once, and one that lies wholly in the density window, where the march draws its gas,
  has no pixel at all), its opacity 1 − e^(−the density gathered in 8 steps along
  the span × the gas's extinction). A box is **shaped**, not a slab: each side blends toward the columns past it (to
  their mean where gas goes on, at whatever level is drawn there; to none where they are empty) over 3 columns, its
  top thins over the upper 0.6 of its run (the run's amount kept), its bottom stands on its ground; so a bank thins
  toward its rim and top and node seams do not show. Lit by the fog term (fog-light.ts) an optical metre in, with the
  gas's `lit` and `glow`, the sun's part dimmed by the fog above that point toward the sun (through the top only:
  light through a side would draw box seams), and the lamps there as the march reads them (51b.2: the scene pass's
  own clusters through their pack's matrices, at every tier, no stride: one read a pixel; a point past the clusters'
  last depth slice, past every packed lamp's reach, finds no cell and takes none). **Where**:
  from the **density window's edge** out: the span inside the window's box (the march's) is taken off, so the
  hand-over has no gap and no double at whatever size the tier gives the window; no window (no gas near): every box
  whole. Not the detail ring's edge (fog between the window and the ring would be lost). Its depth is the far draws'
  own; it writes none and reads none (a run's box sits on its ground: a hill inside a coarse column is fogged through).
  GPU pass hide `voxel far fog` (category `fog`); diagnostics `far.fog`. **What it cannot do**: hold a bank under
  another in one column (the highest run only), a run's part below its top's node row (clipped at a node's bottom),
  fog of a structure grid (not in the channel, as not in the window), fine nodes and the mesh fallback (no far fog),
  a bank's detail noise or wake (the march's only). Looked at: pictures L64–L66 (plan-51 §9 "51.6").
- **Bricks**: 8³ cells with 9³ distance samples, 4³ bricks a node, a node 32³ cells of its level; two 3D
  atlases; drawn through a **visibility target** (brick id and depth) and **one deferred shade** with fog by
  the hit's depth (the shade names that pass as its own, `own-target-draw.ts` `OWN_PASS_KEY`: whoever builds its program
  ahead builds the bricks' too, for their target); node boxes are rows of the **culled-instance table** (frustum and depth pyramid in compute,
  indirect draws); what is seen feeds back to what is built. Occlusion `auto` takes the depth pyramid wherever a
  far field draws: at low on Iris Xe it cut the GPU frame from 15–20 to about 9 ms in the town and at the demo's
  start, for 1–6 ms of page time inside the page's own frame (plan-53 §9 "53.5").
- **Bake level** per voxel world: 2 m (default), 1 m or 0.5 m; by region, resumable; exports ship what the level
  says. Measured on the 8 km test world: 355 MB at 2 m, 1.36 GB at 1 m, 5.0 GB at 0.5 m.
- **Kit pieces** (`voxel-kit-format.md`): the slots are the **case table** (the edge catalogue), open and versioned:
  each row names the finder that places it (`@thirdlight/voxel` `case-finders.ts`: the edge pass, the roof edges,
  damage, seams), every slot is optional (an unfilled one draws plain), a slot the table lacks is kept in the kit and
  reported by the kit check, never refused; a new slot is a row appended with its finder, no kit file rewritten. A
  kit draws its GLBs' own material, or the texture set of a project material it names (kit format 2, `material`:
  three-adapter `kitLookOfMaterial`), so a kit's models may be image-free; its glow is the material's emissive masked
  by the ORM's alpha. Every piece is tinted by its cell material's colour from its world's surface table (the cell id
  rides with the wetness in the copy's fourth row; `voxel-piece-tint.ts`), as the faces beside it are.
  **Material seams** (X7, table v4, `seam-cases.ts`): where two construction materials of one role meet on a flat
  wall (one over the other, one beside the other), the seam slots `seam-horizontal` / `seam-vertical` dress the line
  with 0.5 m pieces from each of the two materials' kits that fills them (no winner: both draw where both fill it);
  the backend names such an overlap in Problems (`voxel_seam_overlap`, workspace `SeamOverlapIndex`: the worlds'
  palettes and cells read whole only when the project loads or the pairs change, in a pass that yields to the backend's
  other work, and after a stroke only its changed chunks and those round them; nothing read while no two seam kits
  could meet).
- **Breaking in layers** (`voxel.damage` on a material, `voxel-damage.ts`; `voxel-role-spec.md` §7): a built cell that
  loses integrity shows cracks, then is **drawn in** other voxel materials (the derive writes the look's material into the
  near shader data; the surface shader blends it as any), then is gone. `ctx.voxels.damage` (runtime `voxel-damage.ts`)
  works a hit out once, over the world's grid and every structure's: what each cell loses, the rim of a break worn to
  the last look, and the rubble (`voxel-rubble.ts`): grains thrown out to the open sides of what breaks, laid one by one
  as ground down each column and off to the lowest beside it. The cell of ground under it takes its material too, since a
  layer thinner than half a cell is drawn mostly in what it lies on. It writes cells and their values; online the server
  alone works it out and tells those. The pack `packs/breakable-concrete` is the example set.
- **The carved edge of a hole** (`voxel-role-spec.md` §7, "The edge of a hole"; `@thirdlight/voxel`
  `carved-break.ts`): a derive unit finds its **break** once, what is left of each damaged cell as 4³ points that
  stand or are gone (small pieces of them that hang on nothing taken away, the same ones in every unit), and
  everything reads that: the forms (`markBreak`: the base surface leaves those cells out), their own closed surface
  (`break-surface.ts`: a vertex a cube of eight points, where the planes between the nearest standing and gone chunks
  meet) or the torn sheets of a hollow wall (`break-sheets.ts`, a sheet a side of a cell, each worked out in its own
  plane), the steel bars (`break-bars.ts`), the collision (eighths of a cell), the walk's `cut` cells
  (`occupancy-walk.ts`) and the ground's soft fit (a cut cell counts by the share of it that stands). It goes into the
  base surface's own buffers, told apart by the crack byte (254 a broken face, 255 a bar), so there is no draw and no
  program more: `voxel-surface-damage.ts` picks the inside's texture set (its id beside the cell's in the material
  table) or rusty steel. A unit no damaged cell of a cut material is near pays a scan of its values. Measured on one
  32³ chunk with one bomb: about 18 ms against 10 ms with square cells, 5.5 ms the worst section; 5,450 triangles
  against 1,380; 44 collision boxes against 21; with torn sheets 18.5 ms, 5,000 triangles and 55 boxes. The coarser
  levels and the GPU's occupancy pages hold the cells whole.
- **Near surfaces drawn as one** (`voxel-ground-pool.ts`, `voxel-ground-rows.ts`): every chunk, mip node and seam stays
  a mesh of its own (picking, decals, occlusion), but the view draws them from shared geometry buffers, one
  draw a program and buffer: a list of indirect draws, nearest first, each surface's own values in a storage row its
  first instance names (read in the vertex stage, so the fragment stage binds no more). A city's ground is about ten
  draws in place of over a hundred: the buffers grow with the world, each later one as large as all before it, up to
  four times the first. The shared draws come after every other opaque draw but the kit pieces: each holds near and far
  surfaces, and drawn first or among the props they shade what the props hide (a quarter more GPU time
  in the first pass). Among themselves they go by how far off their surfaces in view are (the centre of the sphere a
  draw is sorted by lies there): in the order they were made, the far surfaces of one were shaded before the near ones
  of the next covered them, up a street 1.3 to 2.2 times a pixel, now 1.1 to 1.6 (each surface by itself in order: 1.1
  to 1.4). What the ground and the walls hide themselves was shaded all the same: the props behind a wall, and a wall
  behind another draw's. So the depth of the surfaces that begin within 64 m of the eye goes before every opaque draw
  (`voxel-ground-depth.ts`: one draw a buffer, no colour, one small program for all): in a city's streets the opaque
  draws before the depth pyramid shade 1.0 to 1.1 times the picture after it, and 1.3 to 1.8 times without it. It is
  taken from the shared draws' own lists as it is drawn, less those a live frame may leave out, so it never holds a
  surface the picture then lacks; and it lies a few of the depth's smallest steps behind the surfaces, so each still
  passes and ends in the depth as it is. `?groundDepth=off` leaves it out, to compare. Surfaces that decals reach have a shared draw beside it, a program and buffer too, which wears the
  decals: only their pixels look for any. A surface draws alone where a see-through subject fades it, and until
  the shared programs are built in the background (the one with the decals is asked for with the first surface that
  one reaches). A live frame
  leaves out a draw without its program (`first-draws.ts`), never the ground: the surfaces are drawn in place of their
  shared draw until it has one, and that goes on drawing a surface that is to draw alone and has none yet. They cast
  from the same buffers (`voxel-ground-casters.ts`): one static caster a buffer, of which each pass picks the surfaces
  its map takes, in place of over a thousand casters every lamp and every place of the key light's map asks about; one
  program does for all, since a shadow asks of a surface only where it stands. A frame follows the surfaces that came or
  changed, not the others: a player who walks toward a city gets a few of them in every other frame. What changed of a
  chunk's surface alone (a section's ground after an edit: `voxel-surface-geometry.ts`) is written into its place in the
  shared buffers and sent as those bytes (`CopyGeometryPools.rewrite`); a new buffer's room, tens of megabytes, is made by the
  graphics card and not sent at all (`storage-growth.ts` `makeRoomEmpty`). And no pass walks
  them: a surface the shared draws draw and cast stands aside (`standAside`, `flat-scene.ts`: in no render's list)
  until it draws alone again.
- **Near walls, floors and ceilings carved** to their materials' heights (on trial since 2026-12-27, WebGPU, off on every
  tier until the owner's verdict: a quality level's `voxelRelief`, a page's `?voxelRelief=`;
  [render spec §3](voxel-render-spec.md#3-relief-part)). A section's derive hands its bodies' faces out as patches
  (voxel `relief-patches.ts`); within `levels.relief` of the camera the ground pool leaves the bodies out of its draws
  and `voxel-relief-draw.ts` draws them from the patches: a compute pass splits each face by how much of the picture it
  takes (`voxel-relief-pass.ts`), the vertex stage moves its points by the heights (`voxel-relief-shape.ts`: corners
  notched, no crack by construction). Structures' own grids are carved with their world's surfaces, in the same pass and
  draw, each in its grid's frame (`voxel-relief-grid.ts`). Nothing is derived or sent as the camera moves; the flat mesh
  stays what collides, casts, is picked, takes decals and is drawn far off or for another camera.
- **Detail-piece LODs** do not exist: deferred by the owner. The **mesh far field** is a fallback behind a switch.
- **Lighting of voxels**: in Play and exports the near field's surfaces (level 0 and the level 1–2 mesh rings) and
  kit pieces cast and receive like any lit draw, as static casters of the key light's cached map and the shadow
  atlas, casting with their faces toward the sun (`shadowSide` front: with three's default, back faces, a wall's
  inner face shades the floor at its foot from within the shadow's bias, a lit line inside a shut room): each chunk, node or seam shown, replaced or taken away is reported where it stands (its sphere, and the box of its drawn meshes, which the cached map tests), and only that place of the cached map
  (`cached-shadow-patch.ts`) and the lamp faces it reaches are drawn again (the cached map once the followed square takes texels there: a change under the static map's rim waits for the square or the next drawing; one place at a time, the nearest to the eye first, and not in a frame that has no time left; the whole map where a place is a good part of it or many wait), once a frame whatever the count (a part that casts no shadow reports
  nothing); a lamp's view keeps the depth of the casters that stand in a second layer at its place in the atlas and
  draws only those that move over it (`shadow-atlas-draw.ts`, `scene-movers.ts`; a plant past its wind's reach and
  the interaction field's, `INTERACTION_REACH_M`, stands like any mesh, in the cached map as well), and of that layer
  only the rectangle in which something changed or stands no more is wiped and drawn again (`shadow-patch.ts`), while
  what comes to stand goes over it by itself (`stood-in-view.ts`; `?lampPatches=off` draws the layer whole each time,
  to compare); which copies of the batches a lamp reaches, and which of those stand, it reads from one list of all of
  them (`batch-members.ts`: a batch says which were written, and a copy that stands is not asked again until then); a
  moving sun draws the cached map again each time it has turned past the lighting tier's
  `staticShadowTurnDeg` (0.25° at low, where a fast day's far shadows move in small steps; 0.05° at medium and high);
  on a step across the light with no turn past `staticShadowTurnDeg`, the same depth window (across-the-light steps
  keep the current window while the followed point stays inside its pad so shifting never moves the near/far planes
  across casters; whole draws re-centre along the light, and a step past the pad draws whole), step smaller than
  the map, and no due change or missed caster (`cached-shadow-shift.ts`), the static map ping-pongs into a lazily
  allocated second target (counted in `shadowMaps.bytes`), clears once inside one `updateShadow`, copies the overlap
  with the `ShadowUnderlay` quad (texture node swapped with no new program), and
  draws only the newly uncovered strip(s) (1 for a one-axis step, 2 non-overlapping for two-axis) under the target's
  scissor with the map's own camera and tighter per-block/per-chunk reach bounds (`setCasterBoundsTest`), keeping
  `drawnWith`, keeping `drawn` non-zero when the overlap holds anything,
  and dropping only kept changes/arrivals wholly inside the strips (`StaticShadowRevision.mapShifted`);
  `?staticShift=off` draws whole maps, `?staticShift=check` (bench-only) compares shifted against whole depths
  (`shadowMaps.staticBy.shift`, `shiftStrips`, `shiftCasters`, `shiftTexelsOff`, `shiftRunOff`); the sun's square is
  centred on the voxel ground under the camera
  (sky heights), and its maps take what stands up to 100 m from there toward the sun (`SUN_CASTER_REACH_M`: the houses
  farther up the street; `?sunReach=near`, a comparison: 20 m). What stands still for now is in the static map as well,
  and what that map holds from before the dynamic one's near end is pressed onto that end. What came to stand
  goes over the static map by itself, found by what draws each thing (`batch-members.ts` `eachCastingOf`), not by a walk
  over all that casts; and of a strip, a patch or an addition the draws that are as they were the last time they were
  drawn into the map are recorded past three, a buffer of copies for all of them (`casters-at-once.ts` `forKept`). Past the square, and in the far field, the **sun heights** shade: the top of what is solid in each
  column round the camera (the sky heights, 0.5 m columns over 512 m; the far field's drawn bricks, 4 m columns over
  4 km), marched toward the sun in compute into two shade lines a column (every caster's; those past the map's reach),
  read by the key light's shadow node (near draws at their vertices, the far field's one shade at its pixels), the map
  fading into them across its edge (`voxel-sun-field.ts`, `sun-heights.ts`; the tier's `voxelSunSteps`); until the
  march's program is there and every row was marched once, the map alone shades. The far
  field's one shade lights every light at its hit. It casts nothing into the maps and carries baked occlusion. Sky
  occlusion and bounce from voxels come only from **the lighting store**, which is the **voxel light volume** (owner's choice
  after the 46e-a A/B; the surface cache's voxel port and the hybrid were removed, code at tag `ab-46e-a`), **on at
  the medium and high lighting tiers** on game pages (Play, exports; the tier's `voxelLightVolume.enabled`, with a
  quality level's `voxelLight: volume | off` laid over it (L1, absent the tier's), looked at each frame; not in the
  editor's Scene view). While the volume is read, the surface cache places no live probes (`SurfaceCacheHost.probesReplaced`:
  the volume lights every draw they would); where nothing reads the cache (no live-light budget, as at low, no saved light
  in the drawn scenes, no debug view) it rests: no distance file read, surface cut or probe placed
  (`SurfaceCacheHost.rest`); a frame's geometry changes are marked together, joined into a few boxes
  (`SurfaceChanges.geometriesChanged`). What it keeps of the static models (the lookup materials read, the table a ray's
  hit is found by, the scene rays walk, the order of what is to be lit, where probes stand) is changed where something
  changed, never made anew (but for the grid that lists the models for the rays), and in steps (`steps.ts`) within one
  slice a frame for all of it: a ray finds a whole scene
  in every frame, the one before until the new one is on the GPU (`surface-scene-gpu.ts`), and light waits for that one
  `SCENE_WAIT_MS` at most. The probes a change marks are looked through a part a frame, for all changes that wait at
  once (`ProbeMarksSweep`); until all are, the light is not settled. Placed again, probes take the memory of the
  placement before (`ProbeRecords`, `LatticeIndex.of`), and their records are copied a part a step. A lit texel holds the light of everything but the suns materials draw, and how much of those
  gets there (`SURFACE_TEXEL_LIT`, `sunLight`): a sun that only changes colour lights no texel again. A draw writes its
  surface's colour for the bounce in one frame of `COLOUR_TURNS`, each in its own. The probes' bricks, live or saved,
  are kept on the GPU the same way (`ProbeBrickKeeper`, out of the slice `probeTiles`): only those whose light changed
  are written, and a new one comes in once all its probes have light, the wider one round it lighting its place until
  then. And where probes are placed but none round a surface is lit yet the flat ambient
  stays (`probeLitShare`). Scenes' saved light stays where it is while others come and go: where no light is made, each
  bake's pages have layers of their own in one texture (`SavedPages`), sent in the same slice, and materials read the
  same textures from the first bake on; where light is made, a bake that comes gives its light to its own tiles only
  (`SurfaceSeeding.set`), a page of texels a frame, the nearest first (`SEEDED_BYTES`; all of it while no frame is
  shown). The view's worker reads a bake's files (`saved-light-worker.ts`), with the rest of its scene
  where that is prepared (`SavedBakes.prepare`), and what it hands over reaches the page a little at a time. What
  materials read before others took its place goes once nothing is drawn with it (`WornTextures`), as a draw keeps its
  program until the next one is there. **Low draws no volume** (owner 2026-12-04): direct light and shadows only, and in its place
  the volume read's stand-in with no cells, the flat ambient, sky and environment term at the tier's `indoorShare`
  (0.2) where the sun field covers a point (the same cover and share as the read's, below; `voxel-indoor-light.ts`,
  a light of the scene built where the volume's read is, present only while a voxel world is drawn and the volume is
  not the store): no pool, update, walk feed or read, rooms evenly dim, `nearSettled` true. `?voxelLight=off|volume`
  overrides the level and the tier for a comparison,
  the volume's light and its two textures outlive it (`voxel-light-volume-seat.ts`, owned with the sun field by
  `voxel-world-lights.ts`): they join as soon as an object names a voxel world, before the scene's programs are built,
  and stay between worlds with their windows set where nothing reads, since every light that joins or leaves rebuilds
  every lit program,
  the volume itself is one world's: the first one named or drawn, until it closes, or until another shows its first
  chunk in full detail within 32 m of the eye where the volume's own draws none (`VoxelWorldLights.comes`: a world kept
  open behind the one that is played in is not what is lit), and what a brick costs on the card is known from one
  volume to the next,
  `__tlVoxelPlay.light.setStore` changes it at run time, `?surfaceRead=0` lights it without reading it. WebGPU only
  (WebGL 2 never runs it): it
  keeps light in the open cells beside surfaces (a solid across a face or an edge: by a turned wall's staircase the notch cells hold light too, so a surface's read reaches four to six of its eight cells; `voxel-light-volume.ts`): six values a cell (an ambient cube), 2 m
  bricks in a pool texture round the camera, updated in compute by walk rays (the sky past 24 m; at a surface its
  colour (the look's tint times its albedo texture's mean for the side seen, read once from the texture's file by the material pool) times the sun and lamps seen by walks, the lamps from a list per kept brick built in compute from the clustered lights' record (compared whole, so what a lamp's kind has no use for is written the same for every lamp; the hit's level-0 brick, else its finest coarse one, else the whole table) and lit as the per-pixel light lights them: points by three's falloff, spots within their cone (no cookie), area lights (rect and line) by their diffuse form factor on their facing side, walked toward a point of them each ray picks; the ambient and hemisphere lights are in its sky term; glowing materials' glow (each open cell keeps the mean glow of the solid faces it borders, a material's glow × the mean of what it draws, its colour × the glow mask in its ORM map's alpha (the mask draws per pixel; the volume takes its mean, read with the texture means); and each kept brick's glowing faces are emitters in the lamp table that the cells of the bricks they reach aim at, each glow counted once); and the volume's own light there; the sun's first bounce under cover aimed at too: each kept level-0 brick keeps a record an axis of its sun-lit faces under cover (one plane, a mask and a power, written by its own update), each brick's face picks four from the bricks two round it, a cell under cover casts one ray more aimed at them and its rays take no sun on a face a pick counts, `voxel-light-volume-sun.ts`), and three coarse levels of 1, 2 and
  4 m cells for open air (a clipmap to ±24, ±48 and ±96 m), all in one pool made once (as many slots as the tier's
  `lightVolume` memory row holds); a lamp's change or a jump of the sun or sky (a look switched) restarts the
  bricks a ray can reach it from (half history while changes continue; past a changed lamp's reach, which saw only
  its bounce, to fewer updates); an edit restarts the two bricks round it as it comes, and a brick farther off keeps the
  more of its history the less of all directions round it the edits cover, up to three quarters, and is refined on, not
  lit again (`volumeEditKeeps`). Those are told of the first edit at once and of the ones after it together, once a
  second, and are refined to half their history until two seconds after the last (`VolumeEdits`), so a wall under fire
  does not keep the light of a whole street at work. An edit is what the walk sees change, and what a chunk made again
  gives the light otherwise (`volumeGridChange`): a cell open or closed, another bounce or glow; a wall that cracks into
  a look which bounces what the whole one does is none. A walk block arriving or leaving (the world streaming or a near
  node splitting and merging) restarts only its own bricks, and a start shows as a blend: a brick's first update after it blends its
  estimate in by ½ over its own light from before, a new brick's over the first coarser level's light at the cell (coarse
  bricks first in each nearest bucket), and a jump (or a followed darkening past 10 %) of the sun or sky scales every
  slot's light at once by what the known terms give now over then, only darker (`voxel-light-volume-start.ts`), while a sun or sky that moves (a day: no faster than 10° a second) is **followed**:
  nothing restarts, every kept brick is refreshed in turn (near the eye and in front more often) with its estimate
  blended in by at least 1 / the tier's follow window, so the light lags the sun by a few refreshes without
  shimmer, and once it stops the refining converges from there; the update dispatched wide (a workgroup a brick's
  face: the cells holding light listed, a face's rays dealt round four lanes of each and summed in the workgroup,
  `voxel-light-volume-lanes.ts` and its CPU twin) and paced to the live light's share of the GPU frame
  (`gpuPassBudgetMs`) by a fixed time a dispatch plus a cost a brick fitted to its own timestamps, never shrunk below
  the floor's worth, one dispatch a drawn frame however many refreshes the picture is held for, and less of the share a
  frame where they come faster than the budget plans for, so that it works as much a second (`VolumeTurns`;
  while a scene comes in unseen a turn at every refresh, with up to `VOLUME_UNSEEN_ROUNDS` updates of the same bricks:
  the scene is shown once the light round the eye has settled), its time
  counted into dynamic resolution's load (`gpu-pass-times.ts`: its encoder is outside the renderer's timed passes),
  batches' work in its frame slice, stale bricks nearest the eye first but those stale for half the
  tier's history count take up to half of each dispatch first, the longest waiting first (never starved while a moving
  eye's windows bring new rows, and the room round the eye not starved after a start or a jump, when the whole window
  waits that long within a second); round a moving eye (its
  windows moved within that count) it counts as settled once only bricks in its windows' edge rows (an eighth of a
  window at each side across) are stale (`voxel-light-volume-following.ts`); while nothing is
  stale it keeps refining settled bricks (the view in front first) within its idle share (`gpuPassIdleBudgetMs`: that
  much of every drawn frame, beside stale work too, where a small dispatch is worth its fixed time, so that one frame
  takes as long as the next; else in dispatches of the live share's size on a part of the frames, and beside stale
  work as many bricks as the idle share holds with the dispatch's fixed time paid by the others (`VolumePacing.beside`:
  round a moving eye a few new bricks always wait, and refining that filled their dispatch took the whole live share in
  every frame of a walk), `VolumeRefiner.room`; an order looks at every brick, so one made serves four dispatches, also where it holds all that are left, for each turn a frame has, and is made in even parts over the frames of the one before), all of that share for bricks short of 32 updates and less of it the more they have had
  (`VolumeRefiner.worth`), until each has had the tier's history of updates, a face's light the mean of about the last quarter of them, and each write filtered with
  the same face of the four cells beside it along the surface, at every level (`voxel-light-volume-filter.ts`): by a
  share of 1 / √(the rays its faces hold: the brick's rays an update over the variance of its blended mean, about 19 at
  the settle and 117 refined at low), so it keeps smoothing while the cells are noisy, and only from cells with a solid
  behind their face where the cell has one (one flat surface) on its side of the cover (a walk straight up within the
  rays' reach: a room's cells never with the street's; the open regions' portals are not read, so a doorway's threshold
  counts with the room). Its rays,
  reach, settle and history counts, follow window, lamp list size and level-0 window are the lighting tier's
  `voxelLightVolume` settings (project-model `VoxelLightVolumeSettings`); a brick's lamp list holds the lamps that can
  light it (a spot's cone, an area light's front) less those negligible against the rest; read per pixel by
  every lit draw (voxel surfaces, kit pieces, props, moving objects; the far shade opts out; lit particles once a
  vertex instead, below) in place of the flat ambient term (`voxel-light-volume-read.ts`): level 0, then each coarse level for what it left, a level read only
  where its window holds the point's bricks; the eight cells round the point half a cell off the surface at every
  distance (the far four of an axis face weigh 0: never across a wall), each with its own index load and
  its three faces toward the normal by n² (a cell and a level are each one function of a program, so a lit program's
  text stays small: written out at every cell the read was most of it); the levels are gone over
  in a loop that ends at a number of the frame (`readLoopsOf`), since a shader's compiler puts every call's body in its
  place and thirty-two cells were most of what it compiled of a lit material (a software GPU makes the programs of a
  town's start in a third of the time without them); of a level all eight cells' slots are asked for before any is waited
  for, then all their faces (`cellsAtOnce`): two waits a level and not sixteen, in a program that holds so much that the
  card keeps few pixels of it under way, and the text of a cell's read is small, its words staying as they are read
  until the cells that count are known; `?surfaceRead=loop` goes over the cells in a loop too, to compare, which loads a
  slot once for the cells of one brick and no face of a dark cell; on an Intel GPU, for what follows, and on one that does not say what it is, each level and
  cell is a call of its own; a surface counts only those of the eight reached from its point's cell a face
  step at a time through cells holding light (where that cell holds none, from the one beside it off the surface most
  toward the normal), so a thin solid whose cells touch by an edge (a roof's steps, a turned wall's staircase, a room's
  inner corner) is never read across, and a surface's level takes its share by the cells the level knows round the point
  where it reads some light (so the coarse levels, whose cells span a thin solid, do not light it from the other side;
  a particle's by its weight) (`volumeReadReach`; plan-47l §8a 47L.3). A shorter form (one loop, a shared index load, only the faces with a weight,
  one cell past a distance) drew white, green, magenta and black pixels at gables, ridges and wall feet on the Iris Xe
  with every value it computed sane; its cause was not found (plan-47l §8a 47L.1). Where no level holds light for a pixel (past the windows, or before its bricks are lit) the flat ambient, sky
and environment term stands in; under a roof (the sun field's near tops over the point taken two columns off its
surface, read at each vertex; where the near window does not know the column, its far window's tops, while the eye is
under a roof and within the level-0 window's half: `sunCoveredStandIn`) it is taken at the tier's `indoorShare` (0.2)
whatever the bricks' state, so a jump into a room does not read the street's ambient and a far house's rooms
seen through its windows are not lit as the street is; not a minimum (no light from the volume is changed). A voxel
surface or kit piece under a roof inside the level-0 window reads its coarse levels at most as bright as that stand-in
(`volumeCoarseCap`): there its level-0 bricks are not lit yet, and the coarse cells, lit over a world whose 0.5 m walls
had not arrived, read a room as the street (D1000, open: the cap holds only where the sun field's cover reads the
point covered on the GPU). Its floor on the Iris Xe is about 2 ms of `near` at a street (the read's presence in the lit program, not its
  loads: one cell costs what eight do); a lower-rate read is not built (D724). Lit particles (an effect output whose
  shading is `lit` or a lit project material) read it in the vertex stage at the particle's centre facing the eye (straight up at the eye itself, `towardEyeSteps`)
  (level 0's one cell there, the coarse levels' eight round it) and their pixels take that: particles overdraw, so a
  read a pixel would be paid many times; `?surfaceRead=particlepixel` reads them per pixel for a comparison. Unlit
  particles read nothing. The sun's and lamps' direct light stay per pixel. Measured: plan-46e §8a 46e.6b, §8b, §8d (46e.14).

## 4. Streaming

- A load ring around each focus (192 m by default; it ends at the detail reach on a world baked to its drawn
  level), a memory budget per tier (768 MiB at low), far GPU budget (384 MiB at low: it bounds the selection's
  estimate, not what is held; after a jump, a map jump or a teleport, the field fills past it by design until nodes
  close, 566 MiB measured on the town at low, and the memory table's `farGpu`, the far views' registry reading, shows
  it; once the field has rested a second the brick atlas moves a jump's leftover bricks down and gives its end back
  when that halves it, a few megabytes a frame, `voxel-far-trim.ts`, D871); both are entries of the one
  memory budget table (`MEMORY_BUDGET_BY_TIER`, §6 row 7), as are the default path's own: the open regions'
  stitch (`regionStitch`, page), the walk graph (`walkGraph`, page), the sun field's GPU side (`sunField`), the walk's GPU blocks (`voxelWalk`), the
  light volume (`lightVolume`) and ground cover's resident points (`voxelCover`, page: 32 MiB at low, 64 at
  medium, 96 at high).
- **Machine-scaled budgets:** the table is the floor. Above it, the four cache-like GPU rows (`textures`,
  `voxelMaterials`, `farGpu`, `impostors`) take `memoryScale(tier, machine)` (1 to `MEMORY_SCALE_MAX` = 8 on a card whose memory is known, else to 4) from the
  machine's reported memory by the floor's own share (shared GPUs: system GiB / 8 of the low floor's GPU sum; discrete:
  three quarters of the reported dedicated memory, else of the larger of 4 GiB and an eighth of the system's), with
  half the floor `voxelMaterials` kept for a transient array; fixed windows and undo never scale, and of the page's rows only `voxelStream` does, by the system's memory
  (`systemMemoryScale`: system GiB / 8, 1 to 4), so that a dense world or a player's further detail distance is not
  loaded short of its ring. At high a card with 24 GB gets 4.4, 32 GB 5.9 (18.1 GiB of budgets in all; `voxelMaterials` ends at 12.3 GiB, 191 full sets of 4096², because one array may hold `VOXEL_ARRAY_MAX_BYTES`: a 32 GB card made 191 layers and refused 192 with 28 GB free). The streamed textures also take what the other scaled budgets leave free of the target (`textureRoomBytes`, `texture-room.ts`), 48 GB 8; one whose memory nothing tells 1 at 16 and 32 GB of system memory, 1.40 at
  64, 2.90 at 128. The figures come from the desktop shell's `?sysmem` (`os.totalmem()` × 1.25 rounded down to a power
  of two, so 15.8 GiB reads 16) and `?gpumem` (the operating system's answer, `card-memory.ts`, as the size the card is
  sold with: 31.4 GiB reads 32), else from `navigator.deviceMemory` and the card's name as WebGL gives it
  (`graphics-cards.ts`: the least the card is sold with; a told figure is never taken past the named card's most). The
  name stays in the page and is not kept. A
  player's "texture memory" setting lowers it, and sets it where the figure the GPU is judged by was not reported (a
  discrete card's `gpumem`, a shared GPU's `sysmem`); `texture_budget_mb` is an upper bound. A WebGPU `out-of-memory`
  on a pool grow or a device loss (remembered for the tab in `sessionStorage`) drops the scale to 1; nothing grows by
  allocating until refusal. The simulation never gets the machine's figure: the page's frame stats carry the scaled
  `farGpu` and `voxelStream` bytes beside the quality id (`worldBudgets`, absent: the floor), which `resolveVoxelWorld`
  gives the far field and the streamer.
- **At speed:** no level 0 is built, stale queued work is dropped, the far field carries the view; level 0
  returns from the camera outward when the focus stops. A view put somewhere else (a player back at a start, another
  camera) has no speed: a step far longer than the way before it explains counts for nothing (`FocusMotion`), so what is
  drawn round both places stays.
- **Several views** (a split screen has one a player: `VoxelStreamer.setViews`, `stream-reads.ts`): each view has the
  load ring, the levels, the lead point and the narrowing at speed it would have alone. A chunk is read, a level drawn
  and a far node chosen for the nearest of them; the budget is one, and drops what is farthest from all. A page holds
  the draws once for all its pictures (`WorldPictures`). Each picture shows its own view's part of the near field
  (`view-parts.ts`: the draws whose ground comes within that view's ring, the centre following it in steps of 8 m) and
  the far field past it, so its near draws cost what one player's do, however far the others are. The batches say whose
  part is where, each with its near cover (`ViewPartWire`, told once several views look). A draw in some parts only is
  left out of the other pictures by their cameras' layers (`voxel-near-parts.ts`, `view-hidden.ts`), out of the lists of
  the ground drawn together, and of the water by each picture's own hand-over. The parts' covers lie in one texture, and
  every program reads its picture's slices (`FarCover`). A far node some pictures' near ground hides says so in its row,
  and the test after the pyramid leaves it out of those. The far field is one selection for every eye, drawn in every
  picture; its bricks' visibility target serves the pictures one after another, and its feedback is one round for all.
- **Players apart** (`VoxelStreamer.setViews`'s `round`, `StreamReadPlan.keep`): what a player's character touches
  (the collision ring's keep bounds and two chunks) stays loaded wherever the views are: read by the nearest of the
  points, unloaded past all of them. The host names the characters somebody plays (`VoxelWorldsView.keepsRound`: on a
  player's machine in an online game its own, on the server everybody's); one in the inner half of a view's ring
  adds nothing, and nobody else's character does. The levels drawn stay round the views.
- **Online** (`runtime` `online/worlds.ts`): a change is made at once where a script asked for it, asked of the
  server, and told by it to everybody, whoever asked too, so all make the same changes in one order; one whose cells
  are not loaded waits for them, and later ones on the same cells behind it. A machine whose world comes in asks for
  the server's changes (its voxel save, in pieces its line has room for); until they are in, nothing stands on the
  world there (`HeldWorld.awaited`) and the scene is not ready.
- **Near ground fades into far ground** (`voxel-near-fades.ts`): a level-0 chunk that comes where only the far field
  drew, or goes with nothing near in its place, changes over `COPY_LEVEL_FADE_S`. The far shade does it alone: the
  chunk counts as edge ring meanwhile, and the shade writes its depth in front of the near ground (by at most
  `FAR_BESIDE_NEAR_M` across it) at the pixels of the dither that are the far field's, behind it at the others. No near
  program has a discard for it (they would lose early depth on all ground, D950) and there is no program more; when each
  fade began is in the cover's texture. A chunk that goes keeps its draw until then (`LeavingChunks`). At once: chunks
  with liquid, changes between near levels, views with parts of their own, grids, and `?voxelFade=off`.
- **Level swaps** (`stream-lod.ts`) draw nothing new until the seams they add are built; those seams go in the
  pool's near lane, ahead of the ring's outer loads and derives and of the mip work, so the first near chunks round
  a start's focus come with its first swap, not after the whole load ring (voxel `stream-seams.ts`).
- **Ready.** A scene is ready (`ctx.scenes.ready`, runtime `voxel-ready.ts`) once every world its objects name draws
  every chunk within `SCENE_READY_NEAR_M` (16 m) of its focus at level 0 and the page has reported those draws back
  (the batcher's `pageDrew`, from the page's existing `drawn` answer), collides under every character
  (`collisionReadyAt`) and has its far field's first nodes drawn (`FarField.holdsReady`: nothing to wait for while the
  backend builds the cache — the source's `building()`, set on a 202 `far_cache_building` — nor with the far field off,
  its index refused or empty; one `voxel_far_cache_building` Problem a build, in the backend's words; a cache landing
  while the scene still waits holds it again until drawn); and, for a world a page draws, a stats report made
  after that says the light round the camera has settled (`lighting.nearSettled`: the volume's level-0 bricks within
  4 bricks of the eye at their settle count and no block beside the eye waiting to be looked at; true with no volume)
  and that no program is wanted or building (`lighting.programs`, from the adapter's program warmer and precompile
  gate; far draws' programs are not waited for while that world's far cache is being built), named `programs` in a
  `scene_ready_timeout`; a game's loading screen held on ready covers those builds. Start compiles deduplicate visible
  scene drawables by structural shader key (`dedupedSceneDrawables`), build node programs synchronously before the
  first present (`setPrecompileSyncBuild`), leave their pipelines to the driver's threads while the next held group is
  built (`pipelinesLeft`), and build all held groups that wait as one before releasing the frame, which waits for the
  last pipeline (`START_RUN_DRAWS`). While the start's models come in, a frame leaves the page to them but for about a
  tenth of the time (`AdapterFrame.leavesToModels`).
  The first picture also has in it what is kept from the frames until its programs are there (a character's batch) and
  came with the start, or within `FIRST_PICTURE_LATE_MS` of its own programs (`PrecompileGate.awaitsHidden`), and the
  stored copies and the effects (`AdapterFrame.passesHold`, at most `PRECOMPILE_STALL_MS`); it waits for no land that still streams in,
  nor for what grows on it (a loading screen held on ready does). The program
  warmer keeps a foreground built-key cache (`fgColourBuilt`) cleared on precompile generation changes (including
  failed compiles and give-ups) and evicted per object when build reuse finally releases a node build or pipeline
  (`listenBuildReleased`). The program that carves near surfaces is built in the background once a quality level asks
  for it, at the world's opening or later (`VoxelChunkView.setRelief`). A program a drawn frame still builds after ready is counted by material and pass in the
  adapter's diagnostics (`programsAfterReady`; the aim is none). What three keys every lit program by is there before
  the first is built (`adapter-frame.ts`: the scene's lights, the lamps' one light, its fog and the light of its sky, a
  black one while the sky's picture is on its way; the ambient lights the light volume replaces are marked,
  `VoxelWorldLights.beforePrograms`): one that came with the first picture would have all of them built
  again, and left out of the frames until then. A transition with `waitReady` ends on a ready scene; on a scene already loaded (the start scene) it holds the view
  the same way. All within `SCENE_READY_WAIT_S`. The volume's whole settle is not waited for. The near field, the far
  field and the light are asked only until the scene is first ready after its load; collision every time.
- **Workers.** A page's voxel workers are one count (`@thirdlight/voxel` `worker-budget.ts`, `voxelWorkerCount`): the
  machine's threads less three (the page, the simulation, the browser's GPU process and transcoder), at least 1, at
  most `VOXEL_WORKERS_CAP` (12); 2 when the browser does not say. Until the page shows its first
  picture `VOXEL_WORKERS_ARRIVING_THREADS` (2) more are left to it (`setArriving`; the page's `voxels.presented` ends it). A project's `voxel_workers` setting only lowers it.
  Every world's pool leases from the thread's one budget (`pageVoxelWorkers`): the open pools' sizes add up to the
  count, a world opening takes an even share as the earlier pools shrink (a busy worker past the new size finishes its
  job, then ends), a world closing gives its share back. A pool's queue bound follows its size (64 jobs a worker, at
  least 256). The KTX2 transcoder's workers are the page's loader's own, not counted here (`transcoder-workers.ts`: each
  has up to `TEXTURES_AHEAD` textures at a time, since the page hears of one that is done between two frames). The count is a hard total
  per realm (one JS thread); exports and a standalone Play are one realm. The editor and its Play frame are two: while
  Play runs with the Game view in front and the Scene view's canvas not lent, the editor yields
  (`VoxelWorkerBudget.setYielded`: its total is 1, its pools shrink to a worker each) and takes its count back when the
  Scene tab comes to the front or Play stops (both then capped at threads − 3; nothing crosses the bridge).
- **Work ahead of a worker** (`worker-pool.ts`). The thread that owns a pool hears its answers between its own tasks, and
  a frame or a step of a busy one is longer than many jobs. So each worker holds `aheadMs` (30 ms) of work, counted by
  what jobs of that kind and level have lately taken; the rest waits in the pool, where it can be moved or cancelled.
  An edit's job, or one a body waits for, is sent at once and goes before what the worker holds (`serveJobs` hears its
  messages after every job). The background's share of the workers is a share of that work. One that has answered
  nothing yet holds one job: it may never start. What asks only for spare workers (the ground cover) asks
  `WorkerPool.waiting`, which counts what waits at the workers as well.
- **Sections of one voxel** (`one-value.ts`). Most sections of a world are one voxel through and as far round about as the
  rules reach (open air, the inside of a hill), and each derives to what the first of its kind gave: that result is
  kept by its value and piece table, and the others take it without a job. An edit's sections, and those a passing box
  reaches, are always derived.
- **Order of the chunks waiting to be derived.** Nearest first round the views, their lead points and every body; put in
  order again only once one of these is `REST_ORDER_SLACK` (half a chunk) from where it was, or nothing of the order is
  left (`OrderStamp`): a crowd always moves a little, and the order of a town's thousands of chunks costs more than an
  update has to send them.
- **The streaming's rounds** (runtime `voxel-stream-rounds.ts`). A step of the world brings one round of streaming:
  what to load, derive and draw is planned, then what came is stitched. A simulation worker answers its page first and
  runs the rounds of the tick's steps after that, for a few ms, then one in each task of its own while it waits for the
  next tick (game-host `sim-streaming.ts`, `nextTask`: a tick that has come is heard before the next round), so a page
  whose frames are long while a level loads does not hold up the level. A round costs what changed: whether something
  became ready is asked only of what is not known to be, the levels are chosen again at most every `CHOICE_REST_MS` for
  a few nodes that became ready or a view that went a cell, at once for `READY_AT_ONCE` of them or a view that went
  `RUN_CELLS` (a swap of levels is drawn as a whole: a large one makes one long picture), and the far field puts its
  work in order again at most every `FAR_ORDER_MS` while the old order has some left (a view that moved it follows at
  once).
- **Job size.** A streaming level-0 derive's cost is estimated on the page from the payload it sends (`derive-cost.ts`:
  a section counts its cells when it is not uniform, twice when it holds a kitted material; a packed payload counts
  every section; nothing stored). Over `JOB_COST_UNITS` the chunk's sections go as the fewest section jobs that fit
  (`cutByCost`), each a payload and apron copy, in the chunk's lane and distance, as many as the pool has room for; they
  are held as one group (`stream-sections.ts`, a load group: no seams held, no `swap` reported) and the chunk is
  announced once all are in, so no draw shows it half built. Edits keep their split over the pool. Mip downsamples,
  level ≥ 1 node derives, seams and cover jobs are not cut (they have no sections; the plan's log names their cut).
- **Edits of a running game** (`stream-edits.ts`) write their cells at once and are asked for together when the task
  that made them ends: a step's hits on one place derive it once. An edit that reaches a section, or a drawn coarser
  node, an earlier edit still waits for waits for that edit's swap, and what was dug meanwhile goes together in the
  next, so digging without a pause shows each swap and throws no result away. No swap shows part of an edit: edits
  that share a section go or wait together, what an update had no time left to send goes out before the next edit writes
  there, and a waiting edit goes along with any other rebuild of a section it reaches. They keep no undo record.
- **Collision** is on its own path round moving bodies (`stream-collision.ts`): the full derive of a chunk within
  `GROUND_FIRST_CELLS` (32 m) of one is sent before all streaming work, and those farther off have theirs in the usual
  order; a job of the collision alone goes out only where no full derive is coming (round a view at speed, past where
  level 0 is drawn), so no chunk is derived twice. The ring of bodies looks through the chunks round a focus once that has
  gone 4 m (`COLLISION_RING_LOOK_CELLS`), and is told what comes and goes in between; the columns' floors are gone
  through every eighth step (`FLOOR_LOOK_STEPS`), one whose ground came in the next. A **coarse floor** from the 2 m data
  stops anything falling through when fine collision is late; a column has one once a body is within 32 m over it
  (`FLOOR_BELOW_M`), so whoever flies over the world asks for none, and what a look puts in and takes out is one change
  of the physics engine's world. Each floor corner is the mean of the four coarse tops round it where
  they span at most a coarse cell (2 m), else the highest (a cliff's edge). A column hands its floor over when the
  rows a body there can touch are in: from the floor's lowest corner (and each body's feet) less 4 m
  (`COLUMN_GROUND_DEPTH_CELLS`) to its top plus 4 m of reach, never the rows round a camera high over the ground; a
  chunk with a stranded section in the heights a body stands or walks in does not count (for one body's own release,
  only such a section within 4 m of it to the side, `COLUMN_BODY_SIDE_CELLS`: one at the load ring's edge across its
  chunk holds nobody), and a section waits only on chunks the read list holds. In the same step a body the floor held is put on the fine ground: lifted only out of the
  solid cells its feet are in (climbed from the feet to the first open place, the surface met from there), never
  onto a roof or ceiling over open space it stands in; set down on the fine top a ray meets within 4 m
  (`FLOOR_LIFT_M`) where it stood on the floor over the fine ground, so it never falls the difference (runtime
  `voxel-floor.ts`). A body in a structure grid's chunk
  columns waits for that grid's collision there as well as the world's (`collisionReadyAt`, runtime
  `voxel-grid-host.ts`): a chunk counts once it is in the ring and its ground has been whole since it loaded.
- **What collides is a static body a derive section** (16³ cells), the world grid's and each structure grid's alike
  (runtime `voxel-bodies.ts` `SectionBodies`; the editor's own page keeps a body a chunk). An edit derives every
  section in the rules' reach again, and most of them collide as they did: a body is made again only where its section's
  collision differs (`collisionStamp`: boxes, triangles, positions; never a normal or a colour), so a dig costs the
  sections it cuts and a hole in a wall costs that piece of the house. What a swap changes goes into the physics world as
  one change (`PhysicsPort3D.replaceStaticColliders`, on the last of the `chunk` events told together), so its queries
  are brought up to date once and nothing is seen without its ground. Each body is a piece of a whole
  (`StaticColliderSpec3D.partOf`: a chunk's ground, a house): what a ray, a contact or a character's ground names.
- **Under a map eye** (`VoxelStreamer.setMap`, the editor's world map): no chunk is read, every chunk and every
  level over level 0 is let go, and the far field is selected from the eye (the camera kilometres up) with no near
  ring; cleared, the focus is planned again from nothing. The world map is a mode of the Scene view's camera
  (editor `viewport/world-map.ts`: the pose over the worlds' listed regions at 60°, its planes round them,
  `world-map-pose.ts`; markers from the objects and plant tiles the view holds, `world-map-markers.ts`; a jump
  lands on the far nodes drawn, walked by the view's worker): no second renderer, nothing stored. On the 8 km town:
  622 far nodes drawn with the whole town in view (47c.5).
- Measured at 150 m/s on the low tier (export): longest frame 40–49 ms, ground solid 0.03 s after a stop, full
  detail 3.7–4.0 s on a world baked to 0.5 m.

## 5. Measuring

- Always at the display's cap; GPU timestamps are not usable there (D544). **GPU ms per pass category** (near,
  far, shadows, lighting, post, effects, fluids: a world's liquid near and far, the ripple pass, the underwater stage; relief: what carving the near walls adds to drawing them flat) come from the page's own measurement (game-host `gpu-measure.ts`, on
  WebGPU): ballast loads the frame past its cap, each category's registered passes (three-adapter
  `gpu-pass-hides.ts`; a pass registers how to hide itself) are hidden in windows interleaved with windows that
  hide nothing, frames are timed by the GPU's own completions, and each category is a median with its spread or
  "below resolution" against a control that hides nothing (resolution about 0.2 ms on the low tier's 8 km town,
  §4b of plan-46e). Read `by: 'ring'` (benches' `--gpu-by ring`), the same windows hide one **draw ring** at a time
  (`GPU_PASS_RINGS`: level 0, the level 1–2 meshes and seams, kit pieces, fine bricks, coarser far nodes, stamped
  models with the large plants, ground cover), each a pass registered inside its category (`GPU_PASS_RING_CATEGORY`;
  stamped models and cover are `plants`'); rings are readings, not budget rows. **Post** is the stack less its present: hidden, the frame draws the stack's own scene pass
  (motion target and depth pyramid included) and one quad onto the canvas (`PostPipeline.renderPlain`), so the
  number is everything between the two (render-scale copy, grading, bloom, the temporal upscale and its history,
  the screen stages and, where they are on, the lit materials' reads of them, an image background's pass, the
  exposure meter's read), never the scene pass's own drawing or the present (0.99 ms at low on the town,
  plan-53 §9). `tools/perf-report.mjs` gives each category and the frame as the median over a run's rounds with
  the lowest and highest (the phase run takes three). One routine for the Profiler's **Measure GPU**, the overlay, `tl_diagnostics` (`gpu`,
  `gpuMeasure`) and the benches (`run.mjs headroom`, `light-shots --gpu`, perf `village --gpu-measure`); about
  80–130 s a run. The **headroom meter** loads the frame until it misses and gives the room (`run.mjs headroom`,
  the routine's reading beside it); the **coverage bench** gives
  hitches, settle times and fall-throughs (`run.mjs coverage`). The **lighting cameras** (`run.mjs light-shots`,
  `tools/voxel-bench/lighting-cameras.ts`) take five fixed pictures of the 8 km world's town (street at noon, a room
  with a window, a dug cave, night with lamps, the far view) once streaming settles, with the profile at each and
  the edit-to-screen time.
  The **many-lamps scene** (`tools/voxel-bench/many-lamps.ts`, `--lamps 32|128|512` in `light-shots`, `headroom` and
  `coverage`) puts lamps of every type in the town from its own layout (street points, spots under the eaves, door
  panels, fence lines, room lamps, and glowing patches painted at run time), nearest the scene's middle first, as
  bench data taken out after the run; with it `light-shots` also takes three night cameras (`lamps-street`,
  `lamps-room`, `lamps-high`) and times the lamp-lit room's edits. `light-shots --day slow|fast` moves the sun as a
  game's script does (`ctx.environment.blend` over day looks, `day-cycle.ts`) and reads the light following it.
  The fluids' comparisons (passed to Play): `?voxelLiquid=off` draws no liquid, near or far; `?fluidUnderwater=off`
  leaves the underwater stage out of the post output; `?fluidLook=flat` draws the look without its detail pattern.
  `?surfaceRead=` names parts of the light volume's read for a comparison (`level0`, `coarse`, `index`, `nodecode`,
  `calls`, `cellcalls` and `loop` for how it goes over levels and cells, the draw kinds `surface`, `kit`, `prop`; the volume's diagnostics carry it; the read as first built is now the read).
- **Play's start** (`run.mjs play-start`, `play-start-cli.ts`): the editor's Play pressed, read on one clock from
  the press: the start answer's backend stages (`closure.*`), the page's start timings, the voxel draws each frame
  (first batch, first near chunk, first far node, counts still; the plants drawn and coming in), the simulation's
  streaming each second (the pool's queued kinds), and the page's profile from the press to the settle (each span's
  own ms and share, the impostor bakes, the fog window's fill, the first 30 frames' draw submit); `--quality` is set
  on the project for the run and its own tier put back after (`bench-tier.ts`); `--starter` on a fresh backend's project from the 3D starter; `--shot` a picture a play. While a
  start is answered, `GET …/play/progress` names the stage being prepared (the editor's Play button shows it).
- The **frame profile** (`window.__tlProfiler.read()` on a game page) gives each thread's CPU a frame (page,
  simulation worker, job workers) by budget category against the tier's budget, and the last long frames. It is
  shown in the editor's **Profiler** tab while Play runs, in the stats overlay (Shift+F3, Play and exports), saved
  as a capture file (`version: 1`) and read by agents as a digest (`tl_diagnostics` sections ['profile']).
- Tests: unit tests prove behaviour; `tools/gate.sh check` per commit (build, lint, the fast unit set, the five-test
  boot check), `tools/gate.sh phase` at a phase's close (AGENTS.md "Tests and the gate").

## 6. Shared foundations

| # | Foundation | Used by | State |
|---|---|---|---|
| 1 | Fields derived from voxels, one arithmetic for worker, page and tests (a shader port later) | vegetation rules (the dressing rules read them since 47b.8: `dressing-rules.ts`, row 6; the large-plant set by the per-point form, row 5), water, fog, `ctx.voxels`, far placement | exists (47b.4): `@thirdlight/voxel` `surface-fields.ts`. **A surface** is a cell drawn as a body whose cell above is not closed (open ground, a cave's floor, each storey, a roof; a prop cell closes nothing: it is no body near, so a crown neither closes the sky nor is a floor). **Its fields**: height (m: the row plus the fill), slope (degrees, from the ground in the four columns beside; a wall standing beside is left out, a cliff of ground is not), material, role and wetness of the surface cell, sky (0 or 1: nothing closed over it), the water standing on it (top, depth, material), the lowest bank of gas over it (bottom, top, mean density 0 … 1, material), and two distances in metres between column centres, searched and capped at 8 m (`SURFACE_DISTANCE_CAP_M`: 16 cells of 0.5 m): to another material and to construction (a block role or a structure's stamp), both on the surface's own **sheet** (a row up or down a column of distance, construction up to 2 m over it: a cave's floor does not read the meadow over it; a cone, not a walk, so a storey reads the ground outside from as many columns off as it lies rows under it). No spline distance: a road is a material. **Forms**: `surfaceFieldsOf` (one surface of a box's table), `surfaceFields` (the block form: that at each column's highest surface, typed arrays a column), `surfacePoint` (the per-point form: the surface under a point, reading only the cells the kernel reads for it). **Where it runs**: a `surface-fields` job in the derive workers on a chunk column and the eight round it (`surface-fields-job.ts`; level 0 from resident chunks' payloads, the far cache's 2 m nodes from stored bytes: `farGroundFields`, the coarse floor's decode read for every field), the same bytes in a worker and in the calling thread; and `ctx.voxels.surfaceAt` where the world runs (runtime `voxel-surface-read.ts`: a structure's surface under the point first, the world's cells reading structures through their stamps; the distances only when asked); and the backend's `queryVoxels` (MCP `tl_content_query target="voxels"`, workspace `voxel-world-query.ts`: the same structure-first read over the backend's open worlds, a region file loaded when a read reaches it, past the listed files air). **Never stored and not a derive part**: nothing is made a chunk by default and nothing is kept; a consumer asks for the columns it places on (47b.9's cover) and drops what it keeps when a change's parts are among mesh, shader, liquid, gas (`SURFACE_FIELDS_FED_BY`). No GPU window of these fields but fog's density window (51.3, §3 *Gas*: the gas part's per-cell densities in a camera window, filled by `gas-window.ts`; the ripple field, row 4, is a window of its own). **Fluids** are read the same way, one arithmetic each in the derive workers, the page, the simulation and the tests: the flow function (`water/flow.ts`: per vertex in the liquid part, at a point on the world host, `flowAt`, and on the Scene view's arrows, `flowArrowsIn`), the liquid column `ctx.water` reads (`liquidColumnAt`), the eye in a fluid (`liquid-eye.ts`) and the wave sum (project-model `fluid-waves.ts`: the simulation's numbers and the fluid shader's TSL, this row's shader port). At 2 m: ground agrees with the 0.5 m result within stated tolerances; thin construction and narrow materials, shallow water and thin gas are not in a 2 m cell (plan-47b §9 "47b.4") |
| 2 | Open-region labelling (a walk through connected non-solid cells) | rooms, cut-away, audio room size, stream priority, the water and fog fill, water bodies | exists: `@thirdlight/voxel` `open-regions.ts` (per level-0 unit in the derive job: open cells, i.e. not drawn as a body, labelled 6-connected, `opening` cells as portals apart, faces reached, face connectivity, the highest solid cell a column) and `open-region-stitch.ts` (`OpenRegionStitch`: chunks' components joined across faces into regions and portals as chunks arrive, change and leave, structure grids' stamps read with each unit, a stamped object's cells open to them; enclosed, complete, sky, volume, portals, each region's box and surface against solid cells, its parts' boxes; sky heights a column, sent to the page with the draw batches, `sky-columns.ts`); `ctx.voxels.regionAt` (a room, the outdoors, a portal or unknown; box, surface, mean free path 4V/S for a game's audio) and `portalsOf`; the Scene view's worker stitches each world's regions as a game's host does, its structure grids' stamps included (one stamp function, `structureLitStamp`; editor `scene-voxels-rooms.ts`), so its See-through and Cut-away previews use Play's rooms and boxes (subject: the selection, or a pinned point measured as a standing character); the debug overlays are one builder for the Scene view's View → Voxels (Regions over the near ring, Walk graph, Roles: an unlit tint from the role traits table) and the voxel world page's `?regions=1`, `?walk=1` (editor `debug-overlay-geometry.ts`, `debug-overlay-mesh.ts`). **See-through and cut-away read the cells** (the page sends each subject, the eye and the circle's size; the world's batches answer its room and the cells chosen from the stitch's solidity, `OpenRegionStitch.solidAt`: `@thirdlight/voxel` `see-through-cells.ts`, the cells hiding the body from the eye and the face runs on from them inside the circle and in front of the body, the open cells on their faces, and with cut-away the whole columns from the head up, to any height, over the room and two cells and the padding round it, never over another enclosed room, chosen first on a per-room bound, `seeThroughCutReads`; the thinned cells then in what is left of `SEE_THROUGH_CELL_READS` a subject, a stop counted in the view's diagnostics; `ChunkDrawBatcher.setFocus` chooses a subject again only when it moved, its room or the regions its cut read changed, or a chunk where it reads changed, `OpenRegionStitch.changedIn`; three-adapter `voxel-focus-rooms.ts`; the page holds the thinned cells and the cut's columns in one small 3D texture (the columns in slices past the cells'), `see-through-cell-mask.ts`, each change sent as the box it touched through `region-texture.ts`; the world's draws and kit pieces read the thinned cells through `see-through.ts`'s circle and in-front steps and `dither-fade.ts`, any draw the cut's columns reach, placed models too, reads the cut; a cell not stitched yet is never chosen) and by the light volume's indoor share (below; by the sky heights alone). The level fill walks the voxels itself (`water/level-fill.ts`, bounded by a level and a reach), not the regions' labels: one function for the water bodies and the `flood` stroke, so the fog fill is that walk with a gas as its value (47b.3); stream priority does not use the labels yet |
| 3 | Far-node side channels and one bake runner | far water, far fog, forest canopy, baked occlusion | exists: the runner (far cache) and two channels: the **liquid channel** (W7, far cache format 4, `Q<level>/`: a node's liquid surface and its depth (channel version 2; a cache of an older channel version is stale, built again once, `FAR_CACHE_FORMAT` unchanged), built with the nodes from the chunks they read, its coarser levels from the finer, rebuilt alone after a liquid-only change; drawn by the far field, §3 *Liquid past the detail ring*), with the world's sea mask `sea.bin` beside the cache; and the **gas channel** (F2, format 5, `G<level>/`: a node's gas runs from level-0 cells, built and rebuilt alone the same way through the same files' patch and the far jobs' channel switch; drawn by the far fog, §3 *Fog past the density window*); format 6 (V2) changes the coarse prop cells the nodes hold (their mean coverage), lists nothing new, and refuses every older cache (built again once; §2, the cover row) |
| 4 | Camera-following window helper | wind, interaction field, ripples, water info, fog density and presence | exists: `three-adapter` `camera-window.ts` (`CameraWindow`, `WindowTargets`; a box with `layers` follows the eye's height too); fog's density window (`fog-density-window.ts`, §3 *Gas*: 3D, toroidal, filled from the gas parts and sent a box at a time through `region-texture.ts`), the wind map (`wind-field.ts`, its sample public as `MaterialLibrary.windSample`; its gust pattern's bytes, read and scroll are project-model `wind-gust.ts`, which the simulation's waves read too) the interaction field (`interaction-field.ts`: 256² × 0.25 m, every `interactor` stamped by one compute pass, holding how hard and which way what it pressed lies; read by the ripple field, and by foliage at the foot of each stem of a plant's model, `plant-stems.ts`, so a stem leans as one and what it carries keeps its shape; WebGPU only) the ripple field (`fluid-ripples.ts`: the tier's 128², 256² or 512² × 0.125 m, made again at a tier's change, a damped wave equation a frame pushed by the interaction field and splashes, read by the fluid shader) and fog's presence field (`fog-presence.ts`, §3 *Gas*: the interaction field's texels, where movers cleared interactive fog, scrolled and drifted by whole cells, read by fog's march) sit on it |
| 5 | Regenerated structures (a definition → voxels + overrides) | buildings, road and river splines, water bodies and the sea's mask, fog bodies, stamped objects' prop overlays, the large-plant set | core exists: `@thirdlight/voxel` `structures/` (the generator contract: pure, a chunk at a time, a box, a version; the building record and its checks; the building generator: polygons' union, walls, floors, stairs, openings, 45° flat, gable and hip roofs; `regenerateStructure` with the fit rule, undo and redo records and the misfits; `captureOverrides`; `regenerateAll`); overrides `TLVO` v2 in use. Through the commands (47a.4): the `voxelStructure` component (project-model `voxel-structure.ts`), workspace `structure-commands.ts` (grid ids, anchor, the diff of a command's structures, one undo step with the scene edit, regenerate-all) and `voxel-structure-writes.ts` (write, copy, delete a grid; overrides captured after a hand edit). In the editor (47a.6): the structure mode (`ui/editmode/structure-mode.tsx`, the Scene view's `structure-tool.ts`): draw, reshape, extend, storeys, turn, a material a part, dig/add/paint on its grid (since 47b.5 with the voxel brush tool of row 8; a paint keeps each cell's role), the misfit list, openings (47a.7). Openings' props (47a.7): `structures/openings.ts` (an opening's cells and frame, the standard sizes, the fit rule), props kept with their openings by the backend's follow-ups, portal state where the world runs (`runtime/voxel-portals.ts`); the mode's Openings column (`session/structure-openings.ts`, `ui/structure/OpeningsPanel.tsx`: a size, a ghost on the wall, place, move along the wall, delete, a prop that fits, glass); the mode's Stairs column (47c.7, D775: `session/structure-stairs.ts`, `ui/structure/StairsPanel.tsx`: on a storey's floor a drag from foot to head draws a flight, its ghost red where the generator's own check refuses it, a click selects, a drag moves, Delete removes; each one `setComponent` of the existing `stairs[]`). Water bodies (47a.10): the level fill, one pure function (`@thirdlight/voxel` `water/level-fill.ts`: a seed, a level, a material, a reach; every leak reported; since 47b.3 its role, a gas's fade and a floor are parameters, a liquid by default, and the `flood` stroke calls the same function: a stroke follows no later edit, a body does), a body's regenerate and its local follow-up (`water/body.ts`), the `waterBody` component (F6), the backend's `voxel-water.ts` (a stroke in a body's reach rewrites it inside the stroke, a command's bodies and structures in a `writeWater` stroke after the structures', a breach drained and reported, never stored), the Inspector's water section, the level ring and the leak markers. A body's wet bank (`bankWetness`, the cells over its shore) is written in its step and dried where it no longer reaches; a `source` body is refilled at run time by the settle (§3 *Fluids*), never by the editor beyond its fill. The sea's mask (`sea.bin`) is regenerated from the ground as a body is (flooded again over the columns an edit changed, whole when the sea is set again), and a flow guide (a spline's `flow` section) writes no cell: a changed guide derives again only the liquid part in its band. Fog bodies (47b.13, G8): the writer, one pure function a chunk at a time (`@thirdlight/voxel` `fog/body.ts`: a box's open cells, air or a body's own gas, at round(density × min(1, d / fade)), d to the nearest side or the top; with patchiness p above 0 (F6, 51.1, its rule corrected in 51.4) a column's weight w from the shared 2D `valueNoise01` at its middle (its lattice the patch size, anchored to the world grid with one engine seed, so bodies side by side agree and the chunk-at-a-time rewrite is unchanged), smoothstep-remapped, 0 below p and 1 above p + min(p, 0.25): w 0 holds no gas, else the column's top is lowered to 40–100 % of the box's height by w, the fade measured to it, and each cell is round(density × fade × w); the denser of two bodies wins a cell; the cells a changed body left cleared of its gas), the `fogBody` component (project-model `fog-body.ts`), the backend's `voxel-fog.ts` and `fog-commands.ts` (a `writeFog` stroke after the water's in a command's undo step; a stroke, or the water following it, inside a box writes the box's part again in the same stroke; no reach, no leak, no stroke budget; its lattice by the props' rule (51b.4, S2, nothing stored: a body whose box's middle lies in a structure's box writes that grid's cells alone, its box on the grid's axes where it stands in the structure's frame, clipped to the box, the lowest grid id where boxes overlap; a body may be a structure's child (51b.4b: the scene rule `fog_body_parented` refuses any other parent; its position is in the structure object's frame, composed once by project-model `sceneFogBodies`), and then it follows its house unwritten, as a child prop does, while a root body is placed again when a structure moves or turns, or into the world's lattice once its middle leaves the box; a pasted structure's grid is cleared of its source grid's bodies' gas and written with its own pasted children's in the same `writeFog` stroke (D1253); written again after the structure's regenerate in the same step; its gas read as air by a hand edit's `captureOverrides`, never kept as overrides); else the world grid's, read as the water's fill reads it but to the world's bounds), the Fill rail's Fog body tool (row 8) and the Inspector's fog body section. Splines (47a.11): the world-writer core (`structures/world-writer.ts`: a writer over the ground of the world grid, a pure function of its definition and the ground, a chunk at a time; the record of what it replaced, F5, `TLVO` read as before and written, `voxels/<world>/structures/<object id>.tlvo`; a rewrite puts back what is still as written, writes the new course, keeps hand edits by the same fit rule, leaves the rest alone and reports it; chunks whose record comes out the same are not touched), the spline writer (`structures/spline-writer.ts`: roads and paths, surface, bed, shoulders cut and filled by slope, `clear`; rivers, liquid down their depth from a quarter metre under the course (`RIVER_SINK_M`) over a bed whose ground is filled to a profile of the distance from the course, rising through the surface at the half width at 1 in 2 and cut to that line within a metre past it, so the soft ground draws the waterline along the course's curve, never the cells' rows; the mouth written as a body's liquid at its level, its bed whole cells inside the body's reach), the spline's `voxels` section (project-model `spline.ts`, `spline-voxels.ts`: its world its scene's one voxel world), the backend's `voxel-spline-writes.ts` and `spline-commands.ts` (a `writeSplines` stroke after the structures' and before the water's, one undo step with the scene edit; bodies read a river's cells as ground but at their mouth), the Inspector's spline voxels section and its markers. Stamped objects' prop overlays (47p.4, P3–P5): the writer `voxel-props.ts` (each stamped object resampled into its lattice, the world grid's or the structure grid its middle stands in, a chunk at a time by a box index of the placements), `prop-commands.ts` (after the fog, last in a command's step, and after every undo or redo and a model's re-import: written again from the records, on no line of strokes; a model's first stamp materials grouped into the command's undo step; set or cleared in the model's Stamp section of the asset Inspector), the store's `writeProps`. The large-plant set (47p.6, P6): a dressing's `large` species on a world's ground, a generated list a 256 m tile (`voxels/<world>/plants/tile_<tx>_<tz>.json`) and overrides by the scatter core's candidate keys (`plants/overrides.json`: erased, moved, added; a key whose candidate is gone a misfit, kept and reported), never scene objects; a tile made by the scatter core (`bakeScatterCell`) through the voxel source read point by point (project-model `large-plants.ts`, `voxelPointScatterSurface`: the surface fields' per-point form, so a 100 m spacing reads no box of its reach), from the world's files and grids without any overlay and with the hand-placed props' whole cells laid in (workspace `voxel-plants.ts`, `plantTileJob`, on the far cache worker threads), the same in any tile order and on any thread; made again in the step of what changed its inputs (`plant-commands.ts`: when the worlds' large species change, the tiles where a material whose large plants two tables decide otherwise lies, grown by the reach, found from the region files' chunk palettes and held in memory by file, `plant-materials.ts`, none for a cover-only change; else the tiles a step's world cells meet grown by the reach; a candidate reads its column from the top down to its surface and no row under it), a tile whose list comes out the same not written; the override commands `plantsErase`, `plantsMove`, `plantsAdd`, `plantsRestore` voxel world ops on the one undo line (`voxel-plant-ops.ts`; in the editor the world mode's Plants rail, row 8); each plant a placement of the overlay writer at its own place, turn and size |
| 6 | One culled-instance table for every instanced draw | kit pieces, terrain and far nodes; stored copies (trees, rocks, instance sets); ground cover from point sets; impostors | exists (`occlusion-instances.ts`, on every occlusion path on WebGPU); stored copies and point-set ground cover (models' faces, and since 47b.9 voxel worlds' dressings: `cover-rows.ts`, a point expanded to a copy's 16 floats; since 47p.7 voxel worlds' large plants, `voxel-plants-draw.ts`, a species a set) are its rows (`copy-rows.ts`: level by the shared screen-size rule `lodLevelStep` with hysteresis and a cross-fade, thinning by rank or by the cover's share across the ground, a set's end by its model's size and a copy's presence word (the share gone, faded on the one dither: large plants past the detail ring, §3), frustum and depth pyramid, picked in compute). **Geometry pools, per-draw table and merged draws**: copy rows share fixed-size chunked vertex/index pools keyed by material and canonical layout (`copy-geometry-pool.ts`, refcounted single placements, free-list reuse, empty chunks disposed; `poolBytes`/`poolFree`/`poolChunks`); every per-row uniform (list base, cap, copies, state, output, level, range start, bend, shrink reach, local matrix) lives in one per-draw storage table (`copy-draw-table.ts`) beside a `rangeToRow` lookup (each row owns a non-overlapping `cap`-place range so meshes sharing a list get distinct entries) and a per-row static indirect argument set (populated for `staticOnly` sets too). A row's indirect arguments, the frame's (`occlusion-dispatches.ts` `ARGS_STRIDE`) and the static ones, are written twice: over its own geometry, by which its own mesh is drawn (a frame of one pass, another camera, a merged draw whose program is not there yet), and, `ARGS_POOLED` further on, over its place in the pool, which only its merged draw takes (D2073). On devices with `indirect-first-instance` (`mergedPath: 'first-instance'`; `?rowMerge=off` forces `'per-row'`), eligible rows sharing material, layout, pool chunk, world frame (origin shares merge across models; own sets stay isolated), occlusion role, shadow class, near-shadow, `receiveShadow`, layers, side and render order merge into one render object (`copy-merged-draws.ts`) drawn via refilled per-pass `indirectOffset` arrays (`first`, `second`, `other`, `static`), while `'per-row'` keeps one render object a row reading the same table via one row index. A set that joins a share the table already draws is taken at that frame's cull, never at a draw: a merged draw calls no shared draw's own hook. Both key-light shadow maps (`cached-shadow.ts`) and shadow-atlas tiles (`shadow-atlas-draw.ts`) route merged draws through `shadow-source.ts` (static pass selects in-reach rows under `withEmptyInstanceDraws`, dynamic pass omits held static rows); the warmer keys merged draws by `(material, layoutKey, mergedPath)`; adding/removing a wind mark (`tlWindStill`) relocates the row to the new layout's pool chunk; picking, surface cache, decal reach (bounding the group's members, never the raw pool; custom decal-layer masks stay unmerged) and editor scene assets never assume one render object a row. Not in it: nothing left of the heightfield's texel cover (retired with it in 48); on WebGL 2 copies and point-set cover keep their vertex-stage paths. **Cover on voxel worlds** (47b.8: the data, the rules and the point sets; 47b.9: made a chunk column at a time where the world runs and drawn as point sources of this path, §3 *Ground cover*): a construction or terrain material names a **dressing** (`voxel.dressing`, resolved along its instance chain as its kit is, so a variant that names another dressing is the same ground grown sparser, denser or with other plants); a dressing is a project resource of its own file (`content.dressings`, format 1, `setDressing` / `deleteDressing`; project-model `dressing.ts`): an ordered list of species entries, each a model, a class (`cover`, or `large`: placed in the editor by the large-plant set, row 5, stamped, and drawn as stored copies to the plant band's end, §3), a density, a spacing, a scale range, a yaw, an align, a seed and conditions. **The conditions are ten and no more** (material, role, slope, height, sky, wetness, water depth, distance to another material's edge, distance to construction, noise with its own scale and seed), each a set, a yes or no, or a range with a soft end, read from row 1's fields of the surface a candidate stands on; **one arithmetic** answers them (`@thirdlight/voxel` `dressing-rules.ts`: `dressingShare`, the product of the conditions as a share of the density; `dressingWhyNot`, the first that says no, from the same table of checks) for the page, the workers and the tests. **The voxel source of the scatter core** (project-model `voxel-dressing-source.ts`): a box of cells as a `ScatterSurface` whose `at` and `under` answer every surface of a column in turn (open ground, a cave's floor, each storey), and `voxelCoverPoints`, a pure job over a chunk column and the eight round it (the surface fields job's input with its ring widened to a chunk, plus the dressings as plain data and props' boxes), that gives for each cover species one point set of the existing point-set path (`bakeCoverPoints`, unchanged: the species is handed to the core as a ground cover rule, `dressingSpeciesRule`, and the surface answers whether it grows through the core's layer share). A share under 1 keeps that share of the candidates by a hash of each candidate's own point and floor; a point belongs to the chunk holding its surface's cell; neighbouring chunks agree with one bake over them all, and the same world gives the same bytes in any chunk order, in a worker as on the page (a worker entry serves it with `voxelCoverJobHandlers`). **Rule plants keep clear of props**: a surface a stamped object's whole cell stands on grows nothing (its row's `whole`, the table's `isCoverRole`, `roleBlocksAt`), and a point in an unstamped prop's box across the ground, from 0.5 m under its foot to its top, is not grown; the box is the prop's light shape's (`propBounds`: its collider, else its model's bounds), passed as numbers (`propClearances`), nothing stored. The props are the objects marked Static that have a model (runtime `coverKeepsClearOf`; the Scene view's `staticModelBoxes`). A build ships the dressings its shipped materials name (the catalog's `dressings` block) and their species' models. Limits: a cover species' spacing is at most 8 m (what the columns beside a 32-cell chunk hold past the fields' own reach; on 16-cell chunks a species with both a spacing and a distance condition is judged across a border from a shorter search, D842); an instance cannot name "no dressing" over a parent that names one; a species whose model the project lacks grows nothing, and Problems list it, as they list one whose model has one level only or a last level over its class's advised triangle count (a single level within it, none) (advice, never a refusal: workspace `dressing-models.ts`, the levels read by project-model `model-levels.ts`, the reader the Dressing card lists them with). **Instance sets held by tile** (phase 60, `three-adapter` `instance-set-residency.ts`): a set with `bounds` (its copies' box and largest scale, written by the backend at each write of the set), an end from its scene's one voxel world and nothing moving it by itself (project-model `SELF_MOVING_COMPONENTS`, the holder's matrix compared at each focus for script moves) is loaded by the plant tiles' grid and hold rule (`PLANT_TILE_M`, `tileHeld`: read within its end + 32 m of the eye or the eye's lead point, `FocusMotion` as the streamer's, let go past end + 64 m from both); its end by its model row's import box times its scale on the band, the band's end without a box. Holding is the stored copies' attach (model and buffer), letting go `disposeInstanceSet`; tiled sets stay out of the start gate and of `prepareScene`, and arrive warmed hidden. Every other set loads whole. A set with `impostorSize` draws the one `ImpostorStore` (`scatter-host.ts`, the `impostors` budget) as its last level inside its end, the store's wanted list composed once from the scatter rules and the held sets. The editor's Scene view runs the same realization with its camera as the focus. **Shared model rows** (`copy-share.ts`, the table's shares): held sets of one model with nothing of their own (`shareKey`: the same pieces, materials, shadow flags and render marks, levels, end and impostor; no paint; a holder rigid with one scale) draw through one row a mesh and level under one holder for the model; each set keeps its own copies' places, state, selection and cull, its own meshes parked hidden, and picking answers per set (`copyOf`). A set's selection data sits at fixed places of the table for its life (a still frame writes none; an arriving or moved set writes its own), and the page's cull reuses its blocks' spheres, tests blocks only where the set's sphere crosses the view and asks its end again only when its scene's draw revision moves. `?shareRows=off` keeps every set on its own rows (a bench comparison). **Skinned batch members**: the meshes of every placed model with bones, and the parts it wears, are on the palette pool (`pooled-characters.ts`; `skin-palettes.ts`: the numbers of three's own `boneMatrices` worked out straight into it once a character a frame, a this-frame and a last-frame half swapped by one uniform, a base a character for its life, only palettes that changed uploaded, grown to the device's storage binding limit, past it the character drawn alone; its bytes under `sceneObjects`) and join the automatic batches as rows of this kind (key marked `K`, no world cell): the instance columns and previous columns, the palette base in the culled marker's float 7, skinned with three's arithmetic in the listed `setupPosition` hook, a group culled by its members' largest character sphere. A face is an instance's own as its bones are (`batch-morphs.ts`): the weights of its morph targets that are not 0 lie in the pool, each with its target's number, in both halves, from the base in float 15 on; where the targets move the vertices is one half-float texture a geometry, shared by the levels that draw the same vertices, so heads of any shape and any number of targets draw with one program. The levels of a piece keep one list of weights, and so do those of a worn part. A shadow map draws the members it takes, picked before its pass from the group's own spheres (`pass-casters.ts`), not the whole group. A member stays alone for the reason `batchRefusal` gives, counted in `characters.aloneBy` and `parts.aloneBy` (not on the pool, `palette limit`, `bind`, `own material`, a graph material that reads object space or the instance's number, run-time values, see-through subject, morph targets of colours; `no partner`: its group is not drawn yet; skinned groups form from `BATCH_MIN_SKINNED_GROUP`, one member: a part drawn from the pool has one program a material shape whatever its rig's bone count; still geometry's from `BATCH_MIN_GROUP`, four). Batches' programs are warmed in the background, hidden (`kindBatchWarm`), and kept while the pool lives; their draws have no vertex bound, so occlusion never tests them. `?skinBatching=off` draws every character's meshes and parts alone (a bench comparison). **Sprites** (`adapter-sprites.ts`, `sprite-material.ts`, `sprite-rows.ts`) are the batches' third kind of member, from one member on: a quad whose matrix stays in the instance columns, with its row's number in float 7, and whose own values (the picture's rectangle on its page and round the pivot, the look, where it was drawn last) are a row of one texture. The vertex stage turns it to the view, so one program for each set of maps draws every sheet, and a new picture or a turning camera groups and compiles nothing; it says how it moved and how new its picture is (`OWN_FRESHNESS_KEY`), by which the temporal upscale drops what is old in it and beside it. Its shadow is drawn and looked up on a card turned to each light (`sprite-light.ts`; a material's `OWN_SHADOW_PLACE_KEY` in the lamps' lookup, its `SUN_FIELD_VERTEX_NORMAL_KEY` in the sun field's), the way its picture runs on it kept in its row in eighths of a turn; a picture of another outline is told to the kept maps, and one on an object that never moves casts into the static map while it shows one picture, in a batch apart from those that change. A sprite the view is opened for (a see-through subject) has a batch to itself: drawn by the same program as before, and never faded for itself. **Sets' shadows and refresh**: a held set casts into the key light's cached static map unless it moves by itself, its holder moved within `MERGE_QUIET_MS`, or its material moves its own shadow (`set-static-cast.ts`; `isStaticCaster` stays the one test; a model's shared draws static only while every member is; `lod.instances.sets.casters`); the static pass shows every hidden static set draw whose sphere meets its frustum (the one `withEmptyInstanceDraws` registry), so a turn draws the map no more; a set arriving in reach takes the revision's `hold` (the map's next drawing, or `MERGE_QUIET_MS` without an arrival), a let-go in reach draws it once, both reported with the set's sphere. Set and shared draws are three-static (`Object3D.static`, `markStaticDraw`); three's compare is skipped and the `static-draws` rule (`static-draws.ts`, innermost in `observer-refresh.ts`'s order) answers FULL in the pass after what it would have seen moved (the world, a material's refresh fields, version and textures, a geometry's attributes, index and range, the lights' shadow map sizes, the environment, the target's size; once more under motion vectors). A draw of any kind about which nothing changed goes to the graphics card again without three's steps for it (`kept-draws.ts`): what its answer hangs on is looked at for all who share it (a material, a geometry, a program, the lights) once a frame or a pass, so a refresh rule says by `watched` what its own answer hangs on (without it the rule's draws are asked every time), and an `onBeforeRender` that only chooses the range, copies or indirect arguments drawn is named by `choosesWhatIsDrawn` (`draw-hooks.ts`; any other keeps its draw with three). `?setShadows=dynamic`, `?setStatic=off`, `?keptDraws=off` (bench comparisons). **Late copies a frame later** (two-pass occlusion, `occlusion-passes.ts`, `occlusion-late.ts`, the rule in `occlusion-instances-rule.ts`): the second scene pass draws transparent draws, second-pass draws and box rows' late lists only; the other rows are lifted from three's walk for it (`TwoPassFrame`), and a copy the late test finds uncovered is drawn by the next frame's first pass. A copy's kept answer is 0 (seen) or the frame stamp of a hidden test, so the first pass leaves out only copies tested hidden in the frame before; a cut (another camera or lens, a move over 16 m, a turn over 45°) and bounds not wholly on the screen leave out none; the late test grows each sphere by the eye's travel; shadow cameras are untouched. Counted `occlusion.copies.late`; `?lateCopies=same` keeps the same-frame path (owner decision 5). **Poses by this table's tests** (`pose-seen.ts`): a character with an animator is posed only when its model's bind sphere at its entity's transform this frame meets the view's frustum, the key light's moving-caster reach (`ShadowCover.moving`) or a shadowed local light's reach (`AdapterClusters.shadowCasterReach`), or the sphere its last pose left does; occlusion is not asked (`parts.poseOccluded` counts what it would skip); others keep their last matrices and are posed from the runtime's newest pose the frame they are met or read (`nodePoses`). Counted `parts.posed`, `poseSkipped`; `?poseSkip=off`. Neither adds an instance path, a slice or a budget |
| 7 | Budget table, profiler and frame arbiter | everything | exists: spans on every thread (`threadProfiler`, shared), `__tlProfiler.read()` on game pages, `FRAME_BUDGET_BY_TIER`, `frameArbiter` (one table the per-frame slices read their ms from, and on a game's page, while its frames are shown, one frame they share: `grant` and `took`, `shared` `frame-arbiter.ts`: what drawing, as measured, leaves of the interval less a reserve, at least `PAGE_WORK_SHARE` of it, goes to those with work to do in proportion to their slices; one that ran over its part waits until its next ones made up for it, one whose steps are longer than what is left gets a frame kept for it, and only a voxel edit's draws do not wait; a page whose frames are late whatever they take, as a software renderer's are (without their time longer than `LATE_ANYWAY` intervals), gives each its slice whatever the others take, or what arrives would pile up there; the simulation's slices stay limits of their own; among them the voxel material pool's level writes `voxelMaterialUpload` (6 % of the interval, bytes from it by the tier's `VOXEL_POOL_UPLOAD_BYTES_PER_MS`), an impostor atlas's bake `impostorBake` (2 ms of views a frame, at least one, so no bake lands whole on a drawn frame), fog's density window's chunk reads `fogWindow` (1 ms), a sky's light and the cube of its picture `skyLight` (1 ms), what keeps up with the static models of the surface cache `surfacePrepare` (1 ms, one grant a frame for all its parts: `FrameSpending`), where its probes stand `probePlace` (1 ms), the probe bricks sent to the GPU `probeTiles` (5 % of the interval) and the texels it lights in a frame `surfaceTexels` (10 % of the interval), a picture stack's own programs `postStack` (12 % of the interval), the far bricks baked again after a far palette change `farRecolour` (4 ms, a step a frame, so a town's materials arriving no longer recolour every resident far node in one task; nodes nearest the eye first; before the first palette is read back a coarse brick bakes provisional colours made on the CPU, the light volume's bounce of each look, so none draws black; the editor page's settle waits for the recolour), the networked copies' queue `netSpawn` (2 ms a step on the simulation, spent by the copies' counted cost `SPAWN_COST_MS` a spawned object, not by a clock, so a replay releases the same copies in the same steps), the liquid settle's `fluidSettle` a reading only (its bound is cells a tick, the same at every tier and named in each tier's budget as `settleCellsPerTick`, so a tick over it is counted, never cut)); block layers', heightfield terrain's and generated architecture's own times and `STREAM_ARRIVAL_MS` went with them in 48); memory too: `MEMORY_BUDGET_BY_TIER` (the floor; `memoryBudgetOn(tier, machine)` scales its four cache-like GPU rows by the machine, see §4; the machine's figure stays on the page, the simulation is told only the scaled `farGpu` bytes beside the quality id; every memory budget as an entry, summed against the tier's page and GPU target; the fluids' ripple field, `fluidRipples`, and scene-colour copy, `sceneColour`, among them, sized from the tier table's `fluid` row; plants' impostor atlases, `impostors`, 48/80/120 MiB, an atlas no set draws and no species asks for let go, past which a model keeps its last level with an `impostor_budget` problem until there is room) and the resident-bytes report (`residentBytes` registries per thread, game-host `page-memory.ts`, the Profiler tab's Memory table); views and capture in game-host `profile-view.ts` / `profile-capture.ts`; editor Profiler tab (`editor/src/ui/profiler`), overlay Shift+F3, `tl_diagnostics` profile; GPU ms per pass category on demand (`gpu-measure.ts`, passes registered in three-adapter `gpu-pass-hides.ts`) against the GPU budget rows (near and far → render, shadows and lighting → lighting, post → other, effects → effects: `GPU_PASS_BUDGET`). **The frame pacer** (runtime `frame-pacing.ts`) draws on a grid of the cap's interval over the display's refreshes: the display's interval is the shortest cluster of the recent callback intervals, raised only by intervals after a skipped callback (a slow page cannot pass its own interval for the display's); a callback at most half a refresh early draws; a draw a whole refresh late restarts the grid there; captures record `window.pacing` and `intervalsByRefreshes`. **What draw submit is made of** (three-adapter `frame-parts.ts`, capture pages only): the post stack or scene render, queue submit and canvas acquire spans, and `counters.frameParts` (per scene pass the draws listed and handed to three with their calls' time, submits, acquires, readbacks by owner). Instance sets' bytes are the `instanceSets` reading (buffers the loaded sets name plus the built sets' copy rows; a reading, never a cap, not machine-scaled), their load counts the diagnostics' `lod.instances.sets` (`total`, `tiled`, `held`, `whole`, `late`, `models`, `rows`, `shared`), the crowd's the `parts` block (`instanced`, `alone`, `aloneBy`, `palettes`). Held sets still attach as phase 60 made them: in the frame their model and buffer are ready, every ready set at once, spending no slice (spending `scatterBuild` on them was measured at 1–2 % of a fast flight's over-bound time and dropped), so a set arriving inside its end appears at once, without a fade, and none is ordered by the camera's heading |
| 8 | One world edit mode on the brush kit, in the Scene view | sculpt, paint, fill, splines, rule preview | Sculpt and Paint exist (47b.5), Fill, the fog brush and the spline entry (47b.6), the Fill rail's fog body (47b.13), the Rules rail (47b.10), the Plants rail (47p.8) and the Select rail (47c.4). **The mode** is a scene-scope edit mode on a `voxelWorld` (`ui/editmode/world-mode.tsx`: the Inspector's Edit world, a double-click in the Hierarchy; the whole scene drawn, the world of the object it was opened on edited). **The distant view waits for Done**: a mode names the voxel world its edits write (`EditModeBase.voxelWorld`; the structure mode does too), and while it is open that world's far cache is held (`ui/shell/useHeldFarView.ts`; §2, the far rebuild), the header saying so once a stroke waits, with **Update now** (`DistantViewNote.tsx`); a stroke shows near the camera at once, which is all a brush reaches. **One voxel brush tool** on the Scene view (`viewport/voxel-brush-tool.ts`, arithmetic in `session/voxel-brush.ts`) for a world's lattice and a structure's grid (`command.grid`; the structure mode's hand edits are this tool, with no copy of their own): the worker's pick (`walkWithGrids`; only a hit on the armed grid is the tool's), the shared brush's store, keys, panel and cursor, dabs on cells (Add's on the cell in front of the face met), thinned to the brush's spacing in whole cells with gaps between picks filled along the line, **one `editVoxels` command (v3) a stroke at the release**, drawn when the change feed brings its chunks (`voxelsChanged`): nothing is written or previewed while dragging but the cursor and the dabs' trail. **Sculpt**: add (the palette's material; ground for a terrain material, wall blocks for a construction one), dig (Ctrl swaps the two), smooth, flatten (its plane the surface under the stroke's first dab: row plus fill); a ball, box or cylinder, a soft or hard rim (`smooth`). **Paint**: the palette (the project's terrain and construction voxel materials; a base with its material instances as its variants, `voxelPalette`; a gas or liquid palette is the same function asked for another use), a wetness level, and the brush kit's noise mask, which the command has no field for: a masked paint is laid as one-cell columns of the brush's height where the mask is at half weight or more, still one command. A paint names no role, so each cell keeps its own. **The fog brush** (Paint, a gas picked: `PAINT_PALETTE_USES` adds the gases): Fog writes the gas into the open cells under the dabs at a density (1 … 15), Erase takes gas cells out, Smooth is the command's `smooth` with the gas as its `voxel`. **A fog stroke is one brush command like the others** (47b.12), its dabs the points: Fog the command's `gas` with the picked gas at the panel's density, Erase its `degas` at the same slider (its strength), both by the brush's rim (soft: the coverage scales the density; hard: whole cells); a Fog stroke goes through the noise mask as a Paint does (51.1: one-cell columns of the brush's height, the soft rim kept up and down, one `gas` command), and the command keeps them to open cells and gas cells (ground, built cells, openings and liquids are never written; a denser cell is never thinned). No cell is read from the view first, so a stroke is exact against the backend's voxels, and the fog brush's size range is every voxel brush's (to 32 m). **On a structure's grid** (51b.5): the structure mode's Hand edits arm the same fog brush and Fill with the structure's grid (`session/structure-hand.ts`: Fog, Erase fog, Smooth fog, Fill), the fill's ring and leak marks drawn in the grid's frame; no second brush or fill path. A world fog stroke whose dabs reach a structure's box (the boxes the page knows, S1; `strokeStructures`) is sent as ever and says so on the status line: world fog does not draw there. **Fill** (`viewport/voxel-fill-gesture.ts`, owned by the brush tool: the same pointer, pick and grid): a press takes the open cell in front of the face met as the seed, the level starts a set depth over the surface clicked and follows the pointer up and down the screen in quarter metres (drawn as the water bodies' level ring, `heightRingLines`, with a post at the seed), the release sends one command: a `flood` (v3) with the picked gas, a reach and a fade for Fog, with air for Drain, and for Water one `createEntity` of a `waterBody` at the seed (never a liquid flood: a body follows later ground edits, a stroke does not). **Fog body** (47b.13): the press is a corner of the box's footprint, the drag's end (the pick under the pointer) the other, both cells whole; the box is drawn as its twelve edges standing on the lower of the two ends, the panel's Height high; the release is one `createEntity` of a `fogBody` (the picked gas, the fog brush's Density, the Fade, the box: `fogBodyCreate`), and the mode stays; a click lays nothing. Selected, a fog body's box is drawn where its gas is written (51b.5: editor `session/fog-body-box.ts` over project-model `sceneFogBodies`, `fogBodyGrids` and `fogBodyPlacement`, the one placement the backend writes by, the props' `latticeAt` in voxel `grid-place.ts`): the box of the cells it fills, on a structure's grid axes when it writes one (`viewport/fog-body-outline.ts`, and the world map's marker); the Inspector's section names the lattice (the world's cells, or the structure by name) and whether the body is the structure's child ("stays behind when the house moves" when it is not); nothing parents a body for the author. The reach's bound is asked of the command (`floodReachBoundM`: `editChunks` on the widest flood that fits one stroke's work, 63 m on 32-cell chunks) and said on the panel, which points to the fog body for wide fog: the flood is for small hollows. A refusal `flood_leaks` marks its places with the water bodies' markers (`WaterLeakMarkers`, group `flood-leaks`) until a fill is taken or the fill tools are put down; the editor's refusal keeps the error's `leaks`. **Splines**: a rail entry for Road, Path and River: a drag gives the first two points, one `createEntity` makes the spline with its `voxels` section preset (`splineStartVoxels`, the Inspector's own start), and the mode closes with it selected (`EditModeHost.handOver`) for the spline's handles. **The fog view switch** (47b.7; on the Fill panel and the fog brush's): As drawn, or Density (the gas draw's overlay, §3 *Gas*; `gasOverlayShown`: only while a rail with fog tools shows, never in Play). **Rules** (47b.10; `viewport/voxel-rules-probe.ts`, owned by the brush tool: the same pointer, pick and grid; `session/world-rules.ts`): the rail arms a probe in place of the brush. The pointer's pick is handed to the Scene view's worker as a `surface` message (beside `pick`; nothing stored), which answers the surface under that cell with its fields and both distances by the kernel's per-point form over the streamer's cells (`sceneSurfaceRead` over `streamerSurfaceSource`, the one source `ctx.voxels.surfaceAt` reads through too), or says the cells are not loaded. The column lists, for the material there, each species of its dressing as growing with its share (`dressingShare`) or not, naming the failing condition (`dressingWhyNot`, row 6's one arithmetic: no second evaluator; the keep-clear boxes are the view's own) with the value read beside the range asked, and the fields as numbers; a click holds the read, Esc lets go. It writes nothing: the rules are edited on the material's **Dressing card** (`ui/material/DressingCard.tsx`, in the Inspector's voxel section: which dressing the material names, `setMaterial`; the dressing's species and their ten conditions, `setDressing`, each edit a whole record from `session/dressing-edits.ts`), and the Scene view is the preview through the cover's re-make on a table change (§3 *Ground cover*). **Starter ground**: the mode offers to make a plain grass, shore or gravel material naming the Basic Kit's dressings (`starterGround`), as it offers a mist or a water material: the kit carries plants and dressings, never a voxel material (a voxel id is a project's own). **Rules for a large species** (47p.8): the same `dressingWhyNot` and `dressingShare` without the cover's keep-clear boxes (the large set keeps off a hand prop by its cells), worded as where the set may place one (its candidate area, spacing and share). **Plants** (47p.8; `viewport/voxel-plants-gesture.ts`, owned by the brush tool: the same pointer and grid, its pick asked with `props`, which the worker answers by the walk's light stop, so a prop's whole cells are met; `session/world-mode.ts` `PLANTS_TOOLS`, `largeSpeciesOptions`): the large plants as the Scene view read them, named (`ScenePlants.near`: the editor's plants route names each plant and the hand edits per tile, Play's and a build's never), the one nearest the point picked within 2.5 m across the ground; a drag of the picked plant's foot over the ground, Delete, Restore, a typed turn or size, an Add click of a large species: each one plant override command, sent as a voxel world op (no project revision). The Dressing card shows a large species with the cover's fields bar the lean (a plant stands upright), its spacing to the scatter core's 100 m. **Select** (47c.4; `viewport/voxel-select-gesture.ts`, owned by the brush tool: the same pointer and pick, on the world's lattice or any structure grid of the world, each box drawn in its own grid's frame; `session/voxel-select.ts`): a drag boxes the columns dragged over from the panel's Under to its Over (whole cells); Copy (Ctrl+C) or Cut (Ctrl+X) holds the box, never its cells; Paste (Ctrl+V) draws the held box as a ghost under the cursor (its middle on the cursor's column, its boxed row on the cursor's row) on the box's own grid only, R turns it a quarter, M mirrors it, Skip air is the panel's switch; a click is **one `copy` command (v4)**, with `move` for a cut (the held box then goes). **Flow** (`viewport/voxel-fill-gesture.ts`'s `flow` kind, `viewport/voxel-flow-arrows.ts`): a drag over the water lays a flow guide, one `createEntity` of a spline with only a `flow` section (speed, falloff, the spline's width: `flowGuideCreate`), and the mode stays; while the rail is in hand the flow round the pointer is drawn as arrows, a `flowArrows` message to the Scene view's worker answered by `@thirdlight/voxel` `flowArrowsIn` (the flow function's point form over the streamer's cells and the view's flow records: a column every 2 m within 16 m, nothing stored), read again after 2 m of pointer move and after a guide is laid. **The water table's preview** (W3b): Sculpt's Water table switch (off by default, disabled while the world sets no table); a dig, smooth or flatten of the world's lattice made with it on sends the command's `waterTable` (`voxelStrokeCommand`). The world object's Inspector sets the sea and the table (on, level, liquid: `ui/water/WorldWaterFields.tsx`), their levels also dragged by rings over it (the `voxelWorld` descriptor's height handles); a water body's section has its Source switch. A liquid material's **Fluid card** (`ui/material/FluidCard.tsx`, edits from `session/fluid-edits.ts`, each a whole `setMaterial`): the presets (project-model `fluid-presets.ts`), every W1 field, the look's graph (a graph material's copied in, or the built-in look); the mode's Make a water material opens on the presets. The Scene view draws fluids moving (the clock held running, the wind held); its settle signal does not count their frames, and it never steps the run-time settle. Unverified in the real editor: proven with a fake pick only. Smooth and Flatten have a Strength on the brush panel (whole by default), sent as the command's `strength` (v6, X4). Not in it: a fog body that follows ground edits, a wetness painted without a material (the command's paint writes both), a cursor that follows the ground's height (it is level, round the dab's cell) |
| 9 | The layer stack: its evaluator, the column grid, the compile runner and the moving-focus queue | hand edits of a layered world (sculpt, height and paint layers, masks), splines on the stack, the media tail, Play's start ring, exports; next heightmap and biome layers (56b) and stamp layers | exists (56a): `@thirdlight/voxel` `layers/` (`layer-format.ts` kinds and channels, `kinds.ts` the kind table, `fold.ts` the fold of a chunk column and its ring, `column-writer.ts`, `column-grid.ts` `TLVC` v1, `column-dabs.ts`, `column-hash.ts`, `edit-layer.ts`); `@thirdlight/shared` `focus-queue.ts` (`FocusQueue`, the far recolour on it too); workspace `voxel-layer-runner.ts` (`LayerCompiler`), `voxel-layer-strokes.ts`, `voxel-layer-column-strokes.ts`, `voxel-layer-splines.ts`, `voxel-layer-media.ts`, `voxel-layer-adopt.ts`, `voxel-world-layer-ops.ts`; the editor's Layers panel (`world-layers.tsx`, `session/voxel-layers.ts`). A generator of world ground is a kind row on it, not a second writer of `grid-0/` |

**What a frame looks at again.** The cost of a crowded view on the page's thread is mostly asking, not drawing, so
what a frame asks holds until something it reads changed:

- *One walk for all renders* (`pass-draw-list.ts`): the two passes and the key light's moving map look through flat
  lists found in one walk, handed to three as the scene's children until the render's first draw. Three still tests and
  sorts what it is handed, so a list may hold too much, never too little.
- *Kept draws* (`kept-draws.ts`): a draw three worked out is handed to the GPU again as it was, from the refresh on that
  worked it out, for as long as nothing it reads is another. On a walk that matters most: what comes into view is new or
  another once, and would otherwise go through three two or three times. A value all draws of its material are given
  alike (one a script sets, one counted up with the frames) is written into each draw's own copy of it; only another
  texture, buffer, light or setting has three work the draw out again.
- *Recorded draws* (`draw-packs.ts`, WebGPU): an opaque draw of either pass that was handed on unchanged for 10 frames
  joins a pack: up to 128 draws with one material, program, set of lights and render order, recorded once in a render
  bundle. From then on it is not listed, sorted or handed to three: the walk of the scene asks its record, which holds
  its sphere in the world and what it was recorded with. What a pack shares is looked at once a frame, of each draw only
  what is its own (its place, material, geometry, hooks, bind groups). A recorded draw reads its numbers from a buffer
  the page writes, so one out of view, hidden or left to the second pass is given no copies and nothing is recorded
  anew. A draw the GPU counts itself (kit pieces, batches, pooled ground) has a bundle to itself, executed in the frames
  that draw it, and recorded anew when its place in the GPU's buffer is another. One that moved stays: only what its program works
  out from its place is written, and once more in the frame after where motion is drawn. A draw that changed otherwise
  leaves its pack and is worked out anew by three; a pack whose shared state changed is dissolved, and one that names a destroyed buffer or
  texture is recorded again at once without the draws that read it. Where many
  of a pack's draws have been out of view for a while, those in view are recorded once more by themselves and that is
  executed, for as long as no other is seen (the whole one stays). A decal that comes or goes asks only the draws it can
  change: one that comes those it reaches that have no marks, one that goes those that are known to be marked by it. The one draw made for
  many rows of copy sets (`copy-merged-draws.ts`) is no object of the scene: the first pass hands it to its recordings in
  its rows' place, and they set it up once more as that pass has it, because a shadow map drawn between draws it from other
  numbers. Not recorded: meshes the GPU tests whole, rows of copy sets drawn by themselves, draws both passes make,
  see-through ones, skinned ones and the shadow maps. `?drawPacks=off` leaves them out, to compare.
- *Recorded casters* (`caster-draws.ts`, `caster-packs.ts`, where the card draws from a first copy on in an indirect
  draw): the key light's moving map is drawn in every frame, most of it batches of which a member or two move. A caster
  drawn there as it was for 10 frames joins a recording of up to 64 whose program, sides and source are the same (plain
  casters share one, and so do cut-outs: `shadow-source.ts`). In each frame the copies the map takes are picked as before
  (`pass-casters.ts`), but written one behind the other into one buffer for all, and how many each batch has and from
  where on into another: two writes and a few recordings in the place of a draw and a buffer for each. An object by
  itself is one copy, where it stands. What a caster's program reads of its material and of itself is asked as for any
  kept draw: another texture takes it out of its recording, a number is sent. Casters the map took nothing of for 240
  frames leave, and thin recordings are put together. Skinned casters, those the GPU counts and those whose program
  counts its copies go one by one.
- *Casters of lamps' views* (`casters-at-once.ts`): a view of a lamp takes other casters than the one drawn before it, so
  they are not recorded: a recording of all would have the card go through every one of them for each view. Those three
  drew twice as they were are set and drawn straight into the pass, after the tile's quad, their copies out of one buffer
  for all of them. `?casterPacks=off` leaves both out, to compare.
- *Panes that show both sides* (`transparent-runs.ts`): three draws a see-through object twice where its material shows
  both sides, first the triangles turned away and then the others. Here each pane's triangles are sorted that way as seen
  from the eye, on the page and only when one turned, so a run, and a pane by itself, is one draw. Materials that move
  their vertices on the card, and copy sets, are still drawn twice.
- *One encoder for many passes* (`shared-encoder.ts`; `?sharedEncoder=off`: a comparison): three gives every pass, group
  of compute steps and copy an encoder and a submit of its own, some forty a picture. What is asked of them is written
  down, a few words a call, and played into one real encoder when it is submitted, which takes on what is submitted after
  it: about five a picture. It goes to the card when the picture is done, once it waited 2 ms, or before what must not
  pass it (a large write to a texture, a buffer read). A buffer written meanwhile is a copy at its place between the
  passes, and so is a write of up to 64 KB to a texture, which a streaming world makes by the hundred. The
  order is the queue's, so the picture is the same. (Forty submits had one use: the browser's graphics process lets
  thirty-two wait for the card and then stops, so a page that is quicker than the card did not get far ahead of it. With
  five a picture nothing stops it any more, so the pacing does: `picture-line.ts`, `@thirdlight/runtime`.)
- *Rows that keep their places* (`table-rows.ts`, `occlusion-instances.ts`, `copy-merged-draws.ts`): the GPU writes the
  arguments of each draw it culls into a row of a table, and a recording names the row. A row has its place from the first
  frame that lists it until its draw is gone, so a draw that comes into view or leaves it moves none of the others: with
  rows numbered frame by frame, every recording that named one behind it had to be made again. A place this frame does not
  list is emptied and draws nothing, so the one draw made for many rows may go on naming those that left the view. Its list
  is made anew for a row in view that it lacks, and when most of what it names is out of view.
- *What a picture leaves behind* is cleared by the browser in one go: about once a minute it stops the page for some
  15 ms, and for the second after it lets go of every encoder, pass, recording and binding made since, on the page and in
  its graphics process, both of which then fall behind. So a picture makes as few of those as it can, and its lists leave
  nothing: a `Map` or `Set` that lives long and is cleared and filled again leaves a table behind each time which only
  such a clean-up takes, so it is replaced by a new one instead (`emptied`, `@thirdlight/shared`). What is read back from
  the card every few frames is read where it is mapped, in one kept buffer (`voxel-far-feedback.ts`,
  `occlusion-instances.ts`). And what goes to the card once, a texture's levels and the part of its file they were
  decoded from, lies outside the script's heap, where the browser counts it all the same until it looks who still holds
  it: it is given back as soon as it was sent (`giveBack`, `@thirdlight/shared`; whose reads are for one caller alone,
  `StreamSource.own`).
- *Effects drawn together* (`effect-runs.ts`; `?effectRuns=off`: a comparison): one program (`effect-run-nodes.ts`) draws the
  pictures of every effect system, each particle by its system's row: how it stands, its texture (up to six a program),
  lit or not, its blend written as one. Which of them are one draw, and when it is drawn, is the see-through runs'
  answer (`transparent-runs.ts`). A run is a part of one index buffer, so all of them read the same things. Lighting is
  worked out only for pixels whose row asks for it. Mesh particles, strips and project materials draw themselves.
- *Particles sorted together* (`effects-sort.ts`, only with `?sharedSort=on`): the systems of all playing effects whose
  particles blend are sorted by the same passes (`sort-together.ts`): a table names the list and the block each workgroup
  sorts, so lists of any length are one pass, and only rounds past 128 entries are more, over the longer lists alone.
- *A draw's copies by 256* (`occlusion-dispatches.ts`): the card tests a draw's copies for what hides them, and closes
  the list up, one workgroup after another, each waiting for the one before it, so all draws of a dispatch wait for the
  longest list. A workgroup is as wide as every card allows; `?cullGroup=64` is the narrow one, to compare.
- *Packed vertices* (`vertex-packs.ts`, only with `?vertexPacks=on`; `__tlPacks` counts them and the time they take): the card has a geometry's attributes side by side
  in one buffer, so a draw names one in place of up to seven. The page's attributes stay as they are; what is written
  into them is sent for the vertices written, whichever of its buffers three sent an attribute to before. Copies' columns, storage and dynamic
  attributes stay apart. The vertex layout is part of a pipeline, so a program can need one more of them for each layout.
- *Recordings of single draws* (`direct-draw.ts`, off with `?ownRecordings=off`): a kept draw that is of no pack and was
  made with the same things for 8 frames is recorded by itself (a render bundle of its one draw), and what follows it in
  the pass joins its call. It is made by its own calls again once any of them is another: its pipeline, its buffers, its
  geometry's range, and of each bind group both the group three keeps and the card's behind it
  (`shared-bind-groups.ts` `cardsGroup`: a texture that comes in another size is exchanged inside a group that is
  shared). How long it has to stand first doubles each time it did not last.
- *One shape for what there are many of*: a copy's row, a draw's row in the culler's table, a pack's member, a kept draw
  and an instanced draw are made by a class each, every field given in its constructor. An object literal with accessors
  made more than once at a place, and an object a key was deleted from, are looked up by name at every read from then
  on; a mark in `userData` that no longer holds is let go with `dropMark` (`user-marks.ts`).
- *Resting draws* (`resting-draws.ts`): a recorded draw, of either pass, that was what it was for 16 frames is not looked
  for in the scene any more, nor by the lamps' list of casters: both walks pass its place among the scene's children by.
  Its few own values (shown, material, geometry, order, shadows) are read once a frame; its sphere is tested against the
  view in one list with all others. The render graph wakes it when it places it, its geometry's buffers when they are
  written (`geometry-news.ts`; each is read once in 128 frames besides), a decal that comes to it, and the end of its
  recording. Only an object with no children whose matrices its
  owner writes can rest, and only with a program that reads nothing else of it. The walk that brings the scene's world
  matrices up to date passes it by as well (`flat-scene.ts` `restingIn`).
  A batch rests as well: it says when the view draws others of its copies (`object-news.ts` `TELLS_KEY`, `recounted`),
  and until then its hook and its columns are not asked. It rests on when it says so: how many there are is asked and
  written once it is in view. What a recording reads and ends takes the draws that read it out as the next frame begins;
  the others of that recording rest on. One whose copies the GPU may cull rests for as long as it is drawn whole
  (nearly all of small groups are: too few triangles in view to be worth the test); the culler says so when it lists it.
  The sun's moving map asks once whether the kept one holds a caster or a batch's copy: that it does stands until
  something left the kept map, that it does not until something came to it (`shadow-casters.ts` `HeldState`,
  `pass-draw-list.ts` `KnownHeld`, `batch-members.ts` `eachOver`), and who then draws the batch asks for no copy again
  (`pass-casters.ts` `KnownSlots`). What only stands for now in the kept map, thousands of things in a town, lies side
  by side with its spheres (`standing-list.ts`): a part of that map which is drawn again rules nearly all of them out by
  those.
  The kept map takes the static members of a batch that is not static as a whole as well (`cached-shadow-casters.ts`):
  what changes of them is reported as of any static caster. So something moving may join a batch or leave it, and no
  part of that map is drawn for it. A number of a draw's own that changed (`place-nodes.ts`
  `objectNumber`), or a value a node works out for it, is written as its new place is; the draw stays kept, and
  recorded, as long as its nodes bind the same textures and buffers: a batch binds the list of last places
  (`last-places.ts`) whether any of its copies moves or not.
- *Children no walk need come to* (`quiet-children.ts`): of what is in no recording most stands where it is and shows
  nothing in most pictures: panes behind the viewer, hidden levels of detail, plants of the ground that cull themselves,
  things no view has come to yet. One that kept its place among the scene's children for 32 walks (moving or not) is
  passed by like one that rests (`resting-draws.ts` `RestingChildren`). Where it is, is kept beside the others and
  worked out anew when the render graph says it placed it (`object-news.ts` `tellsMoves`); one of whose moves nobody
  tells is kept as long as no view culls it. Its own values (shown, casts, culled, geometry) are read once a look, and
  what is in view goes on as from the walk. What comes below one, or other bounds of its geometry, is noticed within 16
  frames. One a pass records is given to the walk again, where it may come to rest.
- *Asked where something changed*: what many draws wear is looked at once a frame, the material itself
  (`material-looks.ts`). A variant of it (`material-variant.ts`: decals, held things, local lights) is given its values
  again only where one is another, and once in 32 frames besides; until then the variant is not looked at. A pane in a
  see-through run is asked for what marks it (decals) when it was written into the run and where a decal came or went
  near it (`transparent-runs.ts` `lookAtOwn`). The sun's list looks at the casters nobody moves in rounds of 8 frames
  (`shadow-casters.ts` `STATIC_LOOKS_ROUND`): what is another of one is reported as it is found. A thing that stands where
  the graph put it is looked at once in 4 frames for what it wears and draws, however many maps ask whether it stands
  (`scene-movers.ts` `LOOKS_APART`): who changes either says so. Which draws of copies are
  worth the card's tests is asked of each that came (`occlusion.ts`), and of all once a walk of the scene finds that
  something changed in place; a draw that holds too few triangles to be tested whole is asked nothing more
  (`occlusion-whole.ts` `SMALL_FRAMES`). A draw that is taken out of the scene has the last child put in its place
  (`take-out.ts`): every other one is still where the walks know it.
- *What a picture is to take* (`PacedAim` in `runtime`'s `frame-pacing.ts`; `frame-arbiter.ts` in `shared`): the systems
  that bring something in bit by bit (chunks, textures, models, lamps' tiles, light) share what a frame has for them. On
  a fast display that draws each picture as it comes, a frame has the display's refresh, and what the page waits for the
  card besides, however long it really takes: shares of the real time gave them more the later the page was, which made it
  later. Where the frames of a page usually take over six times that long it is a slow page, and what arrives has its
  whole slices.
- *What a picture waited for* (`PictureLog` in `runtime`'s `picture-line.ts`, only with `?pictureLog=on`): when each
  picture was wanted, begun and handed over, when the card was done with one, and when the simulation was asked and
  answered; `__tlPictureLog.read(since)` gives pairs of what and when.
- *In turns on a fast display* (`frame-turns.ts` in `shared`): whether something is as it was is asked in as many
  frames as go into 42 ms (every one up to 47 a second, every second from there, every third from 72, every fifth from
  120; each adapter by the frames it draws itself), one thing after the other so that no frame has more of it than the next. A material's own
  values have turns (`material-looks.ts`), a decal's place and its materials' images (`decal-projectors.ts`), the draws
  the view's culling and the rows leave to rest (`view-cull.ts` `restTurns`) and how sharp textures have to be. What was
  seen to change is asked in every frame for the next 60, and who knows that something changed says so and is heard at
  once (an object that was placed, a texture that was disposed: a draw that names one that is gone loses the frame's
  whole command buffer). **What has none**: places, poses, and every number or binding a program reads
  (`node-inputs.ts`): such a number may go with what a buffer holds or with the camera, and a frame late is another
  picture then. `?turns=off` asks everything in every frame, `?turns=3` in three whatever the rate.
- *What a figure's sphere is measured from* (`pose-seen.ts`): its own node says that something came or went below it
  (`EntityNode.changes`). Somebody comes, goes or fires in most frames of a crowded level, and the graph's own revision
  had all others measured anew each time.
- *Cloth nobody could tell from the frame before* (`hanging-cloth.ts`): one that nobody touches goes on once what moved
  on it since comes to half a pixel (`pace`), at the latest after 50 ms, and in the steps it always takes: a spring that
  takes longer ones swings differently. Who might walk into one is looked for only where the largest of those that give
  way would still do so in the picture.
- *What is kept of a thing that moves* (`object-news.ts` `MoveHearer`): its batch, the list of what moves near the lamps
  and the view's culling each keep something of it. The render graph asks for that once, as it first places the thing
  after it came into the scene (`batching.ts` `BatchMembership.hears`), and tells it at each placing; nothing is looked
  for by the thing itself, some ten times a frame for each. One of its levels of detail that is not in the scene is
  placed, and nobody is told until it comes in. The kept shadow maps hear that a thing sets off, not of every frame it
  is under way (`scene-movers.ts`).
- *A copy that moves* (`batching.ts` `MovedMembers`): in a scene of many moving things most of them are one of a batch,
  and what is another of that batch is this copy's matrix and its number in the list of last places. The copy is
  written where it lies in the drawn buffer and those 64 bytes are sent by themselves (`attribute-instancing.ts` `shift`,
  `region-texture.ts` `uploadBufferRegion`), with no new version of the buffer. The batch rests on, in its recordings
  and in the order its copies were put in for the view; the list of all members takes over that one row
  (`batch-members.ts`), so the shadow maps, the lamps and the view ask about it alone. Its bounds only grow so (`shifted`
  tells of it). A batch of which more is another (a member came or went, more than 8 of them moved, the copies wait to be
  put in order, or the card picks them) is sent whole, as before.
- *A sharper texture* (`texture-exchange.ts`): a streamed texture that comes in another size is another texture to the
  card, but not to its draws. The bind groups that name it are few, as draws of one material share them
  (`shared-bind-groups.ts`): those are made again for all who hold them, and the recordings that name it are recorded
  again with the draws they have. None of its draws goes to three for it (a town's atlas: 2,000 of them, for each of
  three pictures in five sizes). With `?sharedGroups=off` every one does, as before.
- *The guarded view* (`view-cull.ts` `GuardedView`): what only decides whether a draw may be needed (a table row whose
  copies the GPU culls exactly) asks a copy of the view held while the camera stays within 0.75 m and 0.06 rad of it,
  its tests grown by that much; the far plane, which follows the near field's reach with every step, has its own part
  of the band and does not end the hold. A draw whose own list is what the view sees asks the exact view. A set with nothing
  to do rests (one waiting for the shared table too): it is looked at one frame in four
  (on a fast display in four times as many as things have turns in), at once when it moved or changed. As the guard is
  taken again (at a run every fourth frame) one of a single level of detail tells from the spheres of its blocks whether
  the new view needs the same of it (`ViewCullable.asBefore`, `copies-cull.ts` `needs`), and rests on; so does one of
  several levels that no pass needs. Most of a level's sets lie out of view or past their end, and stay it.
  The sets rest in four parts, each with a guarded view of its own (`GuardParts`, `ViewCullRest.part`; the sets of one
  share are in one part), and the ground and what else asks read a fifth. A part's view is taken again a little early
  where several would leave their bands in one picture: with one for all, every step of 0.75 m and every turn of 3.4°
  made one picture that culled everything again, 6 to 7 ms longer than the others in a browser slowed four times.
- *An answer that stands while the view goes on* (`view-slack.ts`): a draw whose own list is what the view sees (a set's
  copies, a merged draw's parts, the wall pieces' chunks, a batch's copies) is culled by the exact view, but its members are not asked on
  every frame. The view counts how far its eye went and its planes turned (`CullView.gone`), each member is noted with how
  much of both its answer can bear, and it is asked again once that is used up: the same lists as with every member asked
  each frame, and no band. Only for one perspective camera; after a cut, or for another set of cameras, all are asked.
- *The copies of all batches in one list* (`batch-members.ts`): the view goes through the copies of all of a scene's
  batches in one go, and only a batch in which one came into the view or left it, or was written, is put in order again
  (nearest first) and sent to the GPU, once a frame. A batch in which nothing changed is not touched: that the list was
  gone through for this view (`CullView.settled`) says for all of them that their order holds. Which batches are worth
  testing copy by copy for what hides them is asked when the scene's draws change, and a material changed in place is
  found by the materials worn, not by the groups that wear them (`batching.ts` `Groups`). The lamps read the same list,
  and so do the sun's maps: the one of what moves takes the batches with a copy that is read there and that the kept one
  has not got (`eachOver`), a strip of the kept one those with a copy in it (`eachCasting`).
  How sharp a batch's textures have to be is asked of it as well: the copy that is largest on screen asks for all of
  them (`texture-needs.ts`).
- *Levels of detail* are picked again only once the camera has come far enough to reach an object's nearest switch
  (`lodSwitchGap`): exact, nothing changes level later than it did. All of them are gone through once every 2 m of
  travel; between, only those that come due before the next time.
- *The copy sets' rows* (`copy-rows-held.ts` `HeldListing`): each set is asked whether it is in the scene and wanted, one
  that tells of its news (`CopyRowsSource.told`: it was culled anew, written, came or left) only when it has some; its
  lists, places and table rows are gone through again only when an answer changed, and its selection data only when what
  it is made from did (`CopyRowsSource.changes`, its world, the tuning, the zoom, its vertices' reach). How far plants
  bend is asked of all only when the wind or what pushes through them starts, ends or is another (`vertex-reach.ts`
  `reachNews`).
- *Room for a large scene* (`occlusion-instances.ts`, `largeScenePools`): the copies of all culled draws lie in a few
  buffers they share, and a buffer that grows is another one, which each of those draws is bound to anew: 600 to 700 in a
  city, a tenth of a second in one picture. Buffers that double as the city streams in did that twice more after its
  loading screen had gone. A scene past 65,536 copies therefore gets its room in one step while it loads, a 48th of the
  graphics memory a game may take (`gpuTarget`) and at most 256 MiB; so do its rows' tables.
- *Documents* (`game-host` `ui-reads.ts`): a widget knows the view model's paths it and all below it read, so an
  output visits only the widgets it reaches. Anything else that changes a document (an asset, a glyph, `$flow`)
  visits them all.
- *Side by side* (`sphere-list.ts` `SphereList`): of thousands of things asked at once (the pool's ground surfaces: which
  are in view, which lie near a decal) the places and sizes lie one after the other in one array of numbers, and a thing
  itself is read only where the answer is about it.
- *Projected decals far from every eye* (`decal-looks.ts` `LevelDecals`) are not in the table the marked programs read:
  one that fades out with the distance is taken in 8 m before anything of it can be seen and let go of 24 m past that,
  asked for all of them once an eye has gone 4 m. What only such ones reach draws as if there were none, and with its
  plain program. One that comes, goes or moves writes its own row and the cells it left and entered, and only those are
  sent (`dirty-ranges.ts`); an index is built whole where its cells no longer suit those near (`decal-index.ts`), or an
  eye jumps. Which channels the programs have goes by all of a level's, those far off too: else a program would be made
  on the way.
- *Effects no picture sees* (`effects-player.ts` `UNSEEN_TURNS`) go on in one step for four frames, each play in its own
  turn, never in a longer one than any play may take; what they would be drawn with is not worked out. One that comes
  into view takes the step it is owed first.
- A ground surface is asked whether it draws itself when a surface changed (then all are) or a decal's box came to it or
  left it (`decalBoxesSince`); a node placed by hand and at rest costs the matrix walk a look at its flags.
- An occludee is followed as its draw comes or leaves (`followOccludees`). For what changes in place (shown, hidden,
  another material) the scene is gone through in even parts, all of it in six frames for each turn a frame has
  (`occludees.ts` `OccludeeRound`): thousands of draws at once made one frame a millisecond longer than the next. What a
  round did not meet is asked for once more before it is dropped, as others may have taken its place in the list. A
  surface the ground pool draws is none (the view makes no draw of it to leave out); the stamped models'
  cut holds 0.2 s or 0.25 m while nothing fades.

**Flocks are particles.** Birds, fish and other small life that keeps together is an effect whose particles steer (the
effect graph's Flock, Stay inside, Flee characters and Cruise blocks), not objects and not a system of its own: nothing
of it reaches the simulation, and a flock is one draw and no work a bird on the page's thread. What a particle knows of
its neighbours is a few whole numbers for each cell of space (`@thirdlight/effects` `flock.ts`: where they are, where
they go, which ones press), all of them sums or largest values, so the GPU makes them in any order and gets what the CPU
reference gets; its cost does not grow with how close they fly. What they keep away from is what presses the interaction field (row 4): the camera's subjects
and the objects with an `interactor`. They do not see the ground or walls.

Also shared already and to be reused, not rebuilt: the editor's brush settings, cursor, keys and panel; the
preview renderer; the node-graph canvas; asset pickers; the edit-mode shell (modes: prefab, structure, world, vertex paint, decal); the voxel brush tool (row 8: every hand edit of voxels in the Scene view); `paint-brush.ts`; the scatter rule
core (`scatter.ts`; its voxel source: row 6); the spline format and curve maths; the voxel `WorkerPool` (and its job ids: `nextJobId()`, the one id source of every job sent to a pool) and `job-queue`; `view-cull.ts`; the level-of-detail rule by screen size with hysteresis (`@thirdlight/shared` `lodLevelOf` / `lodLevelStep`, for the CPU and shaders; voxel rings keep their own);
`screen-history.ts`; a target whose size follows the render scale (`picture-part.ts`: its texture stays, the picture takes part of it), a picture larger than what is seen of it (`seen-part.ts`: every pass is cut to the box round that part, and what looks for things in view takes its sides from it: `seenFrustum`, never three's frustum of the camera) and a draw's read of the frame behind it (`frame-copy.ts`); `dither-fade.ts`; one search core for paths and reaches (`@thirdlight/shared` `PathSearch`: A* and Dijkstra over integer nodes, typed
arrays reused by generation, bounded and resumable runs, a graph that is still being read; the walk graph's searches and those of `ctx.nav`); one reading of the floors of a level from what is solid in it (`@thirdlight/nav` `WalkMap`: tiles of 16 m read from boxes, hulls, meshes and height fields in counted pieces of work, kept up as bodies come, go and move; the ways of `ctx.nav`; its bodies are those of the physics port's `solids`, so no second description of the level exists); one way of walking for whoever is no player (`@thirdlight/nav` `Walker`: along a way, round corners and others, whose turn it is at a door (`Passages`), another way when one is shut; the runtime's `WalkerSystem` for the `walker` component, which scripts and patrols send); one rule for what one sees from where (the runtime's `Sight`: a ray past what a collider lets through, a voxel world's light gets through or one of the two carries; for the `senses` component and the places of `ctx.nav.findPlaces`); one buffer grow (`@thirdlight/shared` `grownCapacity` / `grownArray`;
`grownGpuBuffer` for raw GPU scratch buffers); one region-texture helper for a texture three owns (`region-texture.ts`:
partial upload, grow by copy, the texture version rule; the private three hooks for it live there alone); one store of
regions in such a texture (`voxel-grid-store.ts`) and one buffer for passes of our own (`growing-gpu-buffer.ts`) that change
their size beside the frames: the larger one is begun before the last is full and filled a few megabytes a frame
(`STORE_COPY_BYTES`, all of them together), what is written meanwhile goes into both, and it is taken once it is whole; one occupancy walk for rays (`@thirdlight/voxel` `occupancy-walk.ts`, 6-connected, level 0 then the mips and far nodes; on the GPU `voxelWalkWgsl` over the blocks the draw batches carry while something on the page reads that walk (the light volume, a bench's check; none, and nothing is packed), to the mips only: a second copy of the loop sharing three step helpers (`walk-steps.ts`), held equal by a 1,200-ray check, not one definition; `ctx.voxels.raycast` and the editor's picks; light rays stop at half coverage, the voxels', lit props' and structure stamps' joined at level 0, and carry a transmittance through the cells a body covers in part under that (a block's cover, 4 bits a cell in two page slots beside its page, found by the table entry's fourth word; the GPU walk reads the same words); `walkWithGrids` walks a world and its structure grids each in its own frame, CPU only, the grids along a ray from a
tile index, `GridWalkIndex`: `ctx.voxels.raycast` and the Scene view's pick); one scene realizer for the editor and games; one bone palette a character
(`three-adapter` `model-parts.ts`: a placed model's skinned meshes and its worn parts on one skeleton in the
model's palette order, each part prepared once per part and rig, its joints remapped by name and its bind fitted by the one
rule of `@thirdlight/project-model` `part-binds.ts`, which the closure build applies too; what is drawn together reads it
from the pool of row 6, a mesh drawn alone from three's own bone buffer), with one `THREE.LOD` and
one cull sphere over the rig and its parts (`character-lod.ts`, `character-parts.ts`); one pose an animated character
(`model-pose.ts`: its clips, laid out once for all copies of the model (`pose-clips.ts`), are mixed over flat lists, and where
its nodes stand in the world is one more, from which its skeleton (`character-skeleton.ts`) has its bone matrices; a bone's own
world matrix is written only where something reads it, so a reader of bones calls the skeleton's `settle` first); one content closure for
Play and export; the voxel materials' texture files (KTX2 only, one a map of each texture a set names, shipped as stored and
never encoded, `voxel-map-files.ts`, as streamed textures with their mip parts; a set naming another refused at
binding, an old one flat and named: `voxel-set-files.ts`) and the one material pool every page draws them from
(`three-adapter` `voxel-material-pool.ts` through `WorldLooks`; render spec §2): its streaming window is the chunk view's
drawn chunks (`materialUses`, from the chunk derive's material lists), its budget the memory table's `voxelMaterials`
entry (scaled by the machine's memory, §4: the planner is given more bytes, never another path), its transcodes the page's KTX2 loader's workers, its writes `region-texture.ts` from one queue across the maps
(`voxel-material-writes.ts`: every set's levels up to 128² before any larger level, then nearest first, on the
residency's places and the shared `FocusQueue`; in row bands within the arbiter's `voxelMaterialUpload` slice times the
tier's `VOXEL_POOL_UPLOAD_BYTES_PER_MS`, at least one band a frame, a slot's detail limit moved only with a level's last
band; `bands` in its stats), a full slot holding the quarter class's levels and finer ones only as far as the pictures show
its nearest surface (`voxel-material-sight.ts`; `levels`, `sharpened`; render spec §2), its arrays grown ahead at three quarters in use and filled by GPU copies of
`VOXEL_POOL_GROW_LAYERS_A_FRAME` (8) layers a frame while the old array draws, swapped when whole, both counted in
`voxelMaterials` meanwhile (`growSteps`); where the edges are known (Play, exports) one array at the count named, never
grown ahead, each array no deeper than its class's planned sets; two slot classes for the albedo, the quarter class the base (`voxel-material-levels.ts` `MaterialClasses`: two steps a set: mean → quarter-edge slot, quarter → full slots of the three maps; every set drawn a quarter slot, of those within `fullClassReach` (where the near surface stops reading the full class, and the way the eye goes in the seconds a set takes to come in) the nearest under `voxelMaterials` promoted, a held one ranked as if 1.5 × nearer; behind a loading screen, once what it waits for is in, those farther off too and those of every other material the records name; a set whose slots are filled keeps them while there is room, also one nothing drawn holds any more (`MaterialsDrawn`: an eye that rises over a city or looks away comes back to what it left, a loading screen to what the scene before drew); quarter slots capped by the device's array layers (`VOXEL_POOL_MAX_LAYERS`, 256), past that means); normal and ORM one class, full only; a promotion loads the full slots and the table points at the full albedo only once it is whole, a demotion frees them at once (no copy, no transient bytes; `promotions`, `demotions`, `quarterPlanned`, `fullPlanned`); each side's ORM mean in the table (read with the albedo mean); the near surface reads one class a pixel in a branch by explicit gradients (full within the fade's end, else the quarter albedo, the side's ORM mean and the geometry normal), normal and ORM fading to those between 64 m and 96 m; the far shade binds the quarter albedo alone (14 units; near 15, with decals 16); a quality change never disposes it, `voxel-material-switch.ts`: the same target nothing, smaller slots the
arrays kept and the table capped at the level's edge, more memory at the same edge slots added in place, larger slots a
pool made at the target filled beside the held drawn one with the whole upload slice and drawn once every wanted
texture's tail is in, arrays kept past a smaller level's memory replaced the same way in the background, both pools
counted in `voxelMaterials` meanwhile: `transientBytes`, `fills`, `shrinks`), and every named albedo's mean
read once from its file's smallest levels (`voxel-material-means.ts`), the light volume's bounce colours too; one draw
into a target of its own (`three-adapter` `own-target-draw.ts`, `drawIntoOwnTarget`: the renderer's target, face, level and
outputs put aside and back, the draw given its own target's outputs, so one made while a scene pass or a precompile holds
the scene's outputs cannot build an empty output struct; every own-target draw in three-adapter goes through it, the
precompile and the scene pass alone set a target or outputs by hand); the far draws' depth (`three-adapter`
`far-depth.ts`: the camera's own up to the split of the projection's far plane, logarithmic past it), the frame keeping
that far plane at least the near cover's reach over the split (`farPlaneHolding`, the cover's `reachFrom`), so every
near surface sorts in front of the far hits behind it whatever the lens's far plane. One program warmer and one precompile gate
(`three-adapter` `program-warmer.ts`, `precompile-gate.ts`): what a scene will draw is handed to the warmer at its load,
not when the camera first reaches it (a world's surfaces in the view, the shadow maps and as plain casters, its kits'
pieces one held draw a program key, its far draws as made, each model an entity shows with every LOD level, ground
cover and stored copies), and the gate compiles them alone, in groups of at most `WARM_GROUP_DRAWS`, one
`compileAsync` a group and a frame between, the present held until the last or the one wait (`PRECOMPILE_WAIT_MS`)
passes. A group of which nothing came for `PRECOMPILE_STALL_MS` is given up on: the next one begins, its own compile goes
on, and whoever handed it is told when that ends, or once the one wait has passed since it began. A scene that joins or
leaves the loaded ones while frames present is realized and let go a few objects a frame (`adapter-scenes.ts`, the
arbiter's `sceneRealize` slice; its lights at once, the page's `ready` waits for all of it) and
holds no present; one that takes another's place does. While the start's content still arrives (`startWaits`) no surface light is computed: what came is brought to the
traced scene (`SurfaceLightRuntime.arrive`), and what comes next would have it lit again. Graph materials that differ only in the textures they read share one set of nodes, so one program
(`three-adapter` `graph-share.ts`: each draw's texture put in at its bind group); so do kit looks and their cell tints, and
effect outputs of one look (`effects-share.ts`: a play's particles are attributes of its own instanced geometry). What the projected decals
blend only grows, so a mark that comes and goes builds nothing again. An object a decal comes to reach is drawn with its
own program in live frames until the one with decals is built in the background (`decal-programs.ts`; past
`DECAL_PROGRAM_WAIT_MS` the draw builds it); behind a loading screen a precompile makes both, reached or not (`DecalPrograms.ahead`). The far field takes none (`DECALS_REACH_KEY`): it is shaded on a quad that goes
with the camera, whose place says nothing of what is drawn. A graph material whose texture is still loading reads one texel of its
absent value with the traits the texture will have (`material-library.ts`), so the program built ahead is the one it
keeps. Effects a script plays by id are named by no scene: once the scenes are ready and nothing else builds, the player
makes one play of each ahead, one every `EFFECT_PREPARE_GAP_MS` (`adapter-effects.ts`; not one that fills a batch by
itself). A build whose material changed while it ran (a texture landed between its steps) is its own object's alone,
never shared under the key it began with (`node-builds.ts` `unshareStaleBuild`); a frame that throws puts the
renderer and the scene back as they were (`own-target-draw.ts` `putBackOnThrow`). `ctx.stats.prepared` counts what is built ahead of what was asked for; a game draws its own bar from it.
Generated shader text is not stored between visits: measured on the floor GPU, three's set-up of the live nodes is two
thirds of a build and cannot be skipped, and a fifth of the texts differ from one visit to the next. If the live scene camera still encounters a new colour pipeline, the same three.js cache builds it
asynchronously, on the driver's threads: one made where it is asked for is compiled in the GPU process, and every
frame waits for it. Draws using that pipeline appear once ready, while other draws continue. The adapter counts
pending pipelines in `lighting.programs` and requests a redraw when each settles. From the first picture on the shadow
passes do the same: a map that is kept (the sun's static one, a lamp's tiles) notes which pipelines it was drawn without
(`left-out-draws.ts`) and is drawn again once they are there. Forced captures and probes make theirs at once. The
engine's compute passes are compiled beside the frames too, those written in WGSL (`compute-pipelines.ts`: the light
volume, the surface light, probes and reflections, the traced structure) and those in nodes (`compute-passes.ts`: the
interaction field, ripples, fog's presence field, the voxel page copies, the sun field's march, the depth pyramid with
the tests before and after it, the picks of stored copies, the far field's feedback, the reflections' watch), before the
first picture as well: one made where it is first run holds up every other program asked of the device. A pass whose
program is not there keeps its work for the frames until it is, and where a larger program is on the way the smaller one
runs on; a frame that lacks one of the pyramid's or the tests' is drawn in the same two passes with nothing tested. Live frames build
nothing themselves and take no long task
(`first-draws.ts`): a draw whose program is not there is left out of the frame, what it stands in for (a batch's or a
merged cell's members, `STAND_INS_KEY`) drawn in its place, and its program built in the background, in what the frames
leave (`build-pacer.ts`). What the picture lacks is built before what the warmer keeps from it until it is built, and that
before what may be drawn later (`BackgroundNeed`), a few draws a run, first come first; a draw shows as soon as its own
program is there, whatever is built with it, and a batch of characters is left to the frames as well as soon as any is
seen (`WarmDraw.leftOut`: its program is mostly there already). A draw whose copies the culler on the GPU takes is
taken before its program is first asked for (`BeforeProgram`, `draw-hooks.ts`), a set of stored copies as well, not only
at its first draw: three keeps the program a draw was asked for with, and only one made after that reads the copies the
culler lists. The marks this puts on a geometry key the program, and three does not see a column that came since it keyed
the draw: a draw still without a program is keyed again when its columns are others (`drawProgram`), or what is built for
it would be given up, and shared with no other draw. What has been missing for a quarter of a second
(`MISSED_MS`) has builds given time after every frame, whether it left any or not: a few milliseconds, or a quarter of a
frame where the frames are long. Past `FIRST_DRAW_WAIT_MS` the draw builds its program itself, one at a time. It waits for its textures the
same way (`first-textures.ts`): three sends all a draw wears in the frame that first draws it, so while a game's frames
are shown they go ahead of it, as many a frame as the arbiter's `firstTextures` slice holds (one larger than that in a
frame that sent nothing before it); those of a draw built ahead go before its turn. What is on the screen and is given
another look keeps the one it had until the new one was drawn: with its program there the device may still be making the
pipeline, and three leaves such a draw out. Three keys every lit program
by the scene's lights, fog and sky, so a lamp of a new kind or a light that begins to cast makes all of them others. No
frame waits for that either (`lighting-turns.ts`): what is on the screen goes on being drawn under the lights node it was
made with, whose key is kept, while the warmer builds the scene's programs for the lights as they are now in the
background; then each draw turns to them, as many a frame as the arbiter's `drawTurn` slice takes (making a draw again is
a tenth of a millisecond of the page), and what the old programs read (a sun's maps) is let go once nothing is drawn with
them (`retire`; a light that goes without it ends the turn, and the next picture waits as it did). New values reach both
sides alike; what only the new programs draw waits until the turn is over (`over`): the clusters hand out a lamp of a new
kind, a lamp's shadow and its cookie then (`light-abilities.ts`: what the lamps' code can do grows as a lamp asks for
it, and is dropped `ABILITY_KEPT_MS` after the last one that needs it left, so a zone crossed back and forth builds
nothing again). The loaded scenes' suns, ambient and sky lights are values, and the scene holds one light of each kind
that shines as the ones that are on (`shown-lights.ts`), so a border between two scenes, a hidden sun, a preset or an
edit builds nothing. The sun and its shadow change in one frame: a sun that jumps shines on as it was while the static
map for the next one is drawn beside the shown one, a slice a frame (`CachedShadowNode.takes`; at most
`SUN_WAIT_FRAMES`), and one that gives no light draws no map. The fog's post passes look for these lights in every
render (`fog-light.ts`). The scene's fog is one node with the kinds of fog the loaded scenes' looks and the project's
presets have as such abilities (`height-fog.ts`): they only grow while something is on the screen, one a look draws nothing of costs a
branch on a uniform, and one that comes rises once the turn is over. The light of the sky is one map for every sky the
scene has (`sky-light.ts`; only an image of another size takes another map, and a look without a light of its sky turns
it down): three's own generator makes it, handed a stand-in for the renderer that makes a few of its draws a frame and
passes over the others (`draw-slices.ts`, a large draw in squares; the arbiter's `skyLight` slice, and a bound on what
the GPU reads for it), into a second map, copied into the first once it is whole; in a fade the gaining sky's is made
ahead. The sky itself is a dome, or a colour or a cube three draws behind the scene (`environment-sky.ts`,
`sky-images.ts`): what was drawn for the sky before stands in until the next can be drawn. The page's share of such a build, a model file's assembly, an arriving model's
attachment and an effect's compute passes (`effects-passes.ts`: the play starts once it has them) run in steps after a
drawn frame, as far as the time to the next one lets them (`build-pacer.ts`; builds and arrivals wait in a line each and
take turns, so the one program a game's first picture lacks does not wait behind the dozens of models that arrive with
it); while no frame is drawn nothing waits,
and a compute pass's text is written in one piece (`compilePass`), a few ms of such pieces a task (`BuildPacer.unseen`):
a town's start asks for hundreds in one frame, and the page has its menu to show and its files to take in meanwhile.
A frame behind a loading screen is seen by nobody and costs what one in view does, so while programs, or the light and the
textures round the pictures' eyes (`VoxelDrawnLevels.arriving`), are still on their way it is drawn now and then only (a
quarter of the time, `ARRIVAL_SHARE`, `ARRIVAL_REST_MS`), with the shares of several frames for what is spread over them
(`STAGE_UNSEEN_SHARES`). Once they are there every frame is drawn again: what only drawing finds is made before the first
one in view.
Before the first picture every effect that plays starts
in one frame and has all its passes' programs asked for side by side, and the picture waits for them
(`EffectsPlayer.opening`); a play a forced capture steps first makes them at once (one made ahead never does).
One build is begun at a time (`precompile-turns.ts`: three keeps one build state a renderer), and one whose material
changed between two steps begins again under the key it has now; a draw that throws lets its program and render object go,
so the next frame builds them anew. A game's asset files are read and digested, and
its model files parsed, in the mesh worker (`model-file-worker.ts`), which hands the bytes over: the page compares length
and digest with the catalog's row, and reads a file itself only when that worker cannot run. The worker says how many
files are read at once (`FILE_READS_AT_ONCE`): a page would begin its next read only between two of its frames. The
occlusion pools hold copies and places apart (`pool-places.ts`), and a pool that grows is copied on the GPU, not sent
again (`storage-growth.ts`); the page's own copy of a large one lies in memory that grows where it is
(`growing-array.ts`), so nothing of it is copied at all. A streamed texture changes levels the same way where that sends more than a frame's share
(`texture-stages.ts`: an array, a large picture): the larger one is filled beside the drawn one over frames, then exchanged
for it. Once its levels are on the GPU only the mip tail stays on the CPU: one that joins is filled from another there, and
the last to leave keeps its GPU texture for who comes next (a plain texture drawn by more than the scene's materials, or in
plain pixels, keeps its data). Fog's march and the underwater view are built into the post stack while their gas or liquid
is in the world and rest, drawing nothing, until a view is in it. The stack (`environment-post.ts`) is built for what it
holds, never for a number or a colour table: bloom, the grading, the depth of field, the ambient occlusion (which every
lit program reads: a menu without it and a level with it are drawn with the same ones) and the fog volumes rest in it too,
those of the project's look, the presets and the loaded scenes' looks from the first picture, others from when a look or a
scene first had them until nothing is on the screen. Where a look or a scene needs another stack (another tone mapping or
anti-aliasing, the first fog volume), the one there goes on being drawn while the next goes through its frame
without the GPU and has its programs made, a few a frame (`stack-rehearsal.ts`, the arbiter's `postStack` slice); where
the scene's programs are others for it (its samples, its outputs, the screen's own lights) everything in view is built
for it beside the frames too (`next-picture.ts`), and then it takes over in one frame. A quality change and a capture
wait for nothing. A stack put in place while no frame is drawn (the first picture's, a quality change's) has all of its
programs made with that wait's compile, ahead of the scene's (`EnvironmentPost.makeOwn`; the exposure meter's too), for
the lights the compile found, which the fog binds; the wait lasts until the driver has them. A picture one pass draws for
others (`drawn-texture.ts`) has its pass built once, whichever programs sample it. With sharp pixels (`RenderSettings.sharpPixels`; the drawing buffer's size is `sharpFit`'s) every picture
is drawn at scale 1 without the temporal upscale, and the stack's SMAA leaves out what is or touches a sprite: a sprite's
pixel writes 2 into the scene colour's alpha (`sprite-mark.ts`), which also keeps it out of the contact shadows' march; one
that always stays in focus writes 3, and the depth of field (`post-dof.ts`, on `own-target-draw.ts` and `picture-part.ts`,
its arithmetic in `dof-gather.ts`) takes no such pixel into its blur. A draw that adds light leaves that alpha as it was
(`addLight`). A stack that goes is freed once the one in its place has drawn, so
passes of the same code share their programs. A program's text hangs on what it draws alone, not on what a start made
first (`program-text.ts`): browsers keep what a text was compiled to for the next start, and find it by the text; an
exported desktop game keeps enough of them for a large town (`desktop-shell`'s `SHADER_STORE_KIB`). Nor does a program
hand more values from its vertices to its pixels than the card takes, or it would be refused and what wears it not drawn:
the device is asked for all its card has (`page-gpu.ts` `requestPageDevice`: 28 on a desktop, 16 at least), and one that
still hands on more has its small values travel together, four numbers in one (`program-varyings.ts`). A precompile draws no shadow pass, so held draws' shadow programs (a
world's shadow stand-ins; an arriving instance set's casting draws, one a shadow key: `shadowKeyOf`) are built by a real
pass of the key light's two shadow maps, and of the lamps' atlas where a light has tiles in it, over them alone into a
one-texel stand-in of each target (`CachedShadowNode.warmCasters`, `AdapterShadowAtlas.warmCasters`; a pipeline is made
for a target's formats, so a lamp's is not the sun's), their pipelines on the driver's threads
(the gate reports a group when they are there and builds the next one meanwhile), a group of `WARM_SHADOW_GROUP_DRAWS` stand-ins a held frame before the
first picture, or of `WARM_SET_SHADOW_GROUP_DRAWS` (one) draw a presented frame, a set's or a later stand-in's, shadow and background groups in the order handed, those
the first picture waits for ahead of the rest; each
held draw shows once the groups it waits for are built (its own, and another's building a key it skipped), not when the
gate is idle, and a set shows once both kinds are built. Behind a loading screen one caster of each shadow key is drawn so
as well (`dedupedSceneCasters`), or the first lamp to come near has them all built in one picture. Both maps' and the atlas's passes, drawn and warm, hand three
each caster's shadow source (`shadow-source.ts` `shadowSourceOf`, counted in `shadowMaps.shadowSources`), and every
light's shadow material has the one plain colour (`withPlainShadow`), so the sun's two maps share a program: a plain look (nothing that
changes a shadow's coverage or shape) a shared source per sides, a cut-out one per sides and kind of map (its texture and threshold read from the caster
drawn), a mask that ends pieces by the eye's distance none (`WHOLE_SHADOW`), a look shaped by nodes (wind, a graph's alpha,
a mask) one per set of those nodes, so materials drawing through one graph bank share it, anything else its own
material, so a dozen looks over hundreds of props build a dozen shadow programs, not one a material instance; builds an instance set's
draws let go are kept past `RELEASED_BUILD_KEEP_MS` by a pin (`node-builds.ts` `pinBuilds`) until a scene is let go
(`?warmSetShadows=off`: neither). A quality change rekeys as few programs as it can: a sun's shadow maps of another size are drawn beside the shown ones
(`CachedShadowNode.takes`, the light and its id kept: three keys every lit program by its lights' ids), and a
precompile is asked only when the level changes what programs are built with (`qualityProgramsKey`: lighting tier,
post, MSAA, AO, contact shadows, reflections, voxel light, occlusion culling, the upscale stage; never a shadow map
size, render scale or budget). Then (`quality-programs.ts`) the draws below a `HELD_DRAW_KEY` root (the voxel worlds'
views, the sky and fog domes) compile first in groups while the last picture stays (`QUALITY_HOLD_MS` 500 the aim,
`PRECOMPILE_STALL_MS` the cap, `qualityHolds`/`qualityHoldsOver`), and the rest of the scene, hidden through the warmer,
in background groups a frame while frames present. A paused game's picture stands still anyway: it stays until all of
that is built too (`AdapterFrame.pausedHold`, at most `PRECOMPILE_WAIT_MS`; the graphics menu says so meanwhile), and a
change that follows another shows what that one hid and begins again with all of it.

**Several pictures of one scene** (owner 2026-12-27). However many players a split screen has, its page has one scene
adapter and one scene (`SceneAdapter.addPicture`, `adapter-pictures.ts`; on the page `page-pictures.ts` and
`picture-stage.ts` of `game-host`). What a frame works out for the scene it works out once: transforms, poses, levels of
detail, batches, texture levels, decals, effects, the lamps' shadow maps, the light and the probes, the voxel worlds'
draws, and what all of these send. A picture adds a camera (`scene-picture.ts`), the tests on the GPU of what that one
sees and what hides behind something, with lists of its own in the buffers of all, the lamps of its cells
(`cluster-frame.ts`), its draws, and its image effects with their history and exposure (`environment-post.ts`). A frame
draws the further pictures first and the first player's last, always (`adapter-frame.ts` `drawPictures`): what is left
set between frames is the first one's, so with one player no value is sent twice. What the scene has once:

- *by the nearest eye*, one store and one budget for all: levels, copies, cover, plants and voxel ground
  (`view-eyes.ts`), which of it is carved, the surface light, the probes and the voxel light volume (`eye-places.ts`);
- *by the players of one place*: a texture that lies in a square round the eye (wind, the interaction field, ripples,
  fog's density and presence, the sun's shadow maps, the sun field) serves all who are near each other, and one who
  walks off gets another that begins with what the shared one held (`picture-groups.ts`). The programs are built with
  the first one's nodes; before a picture is drawn `enter` puts its group's textures and numbers on them;
- *for each picture*: an object that one view hides, one's own body in first person or what another player holds in
  their hands, is left out by the cameras' layers and still throws its shadow (`view-hidden.ts`); see-through opens
  round that picture's player; a sprite shows the side its camera sees, from a copy of what differs of its row
  (`sprite-rows.ts`), and particles that blend are sorted again (`effects-views.ts`); carved walls are split for its
  own eye and size (`voxel-relief-pass.ts`); being under water is its eye's.

The renderer rests in the first picture's seat; a further one has it for as long as it draws, with a canvas and a
brightness of its own (`renderer-seats.ts`). three's records of what a draw was last given are each picture's own, the
programs everybody's. A lamp held in one player's view lights the scene for all, and an object held in two views at once
stands where the first has it. WebGL 2 draws the first picture only.

## 7. What is planned on top (see the roadmap)

Water and the other fluids are liquid-role voxels with their material's fluid block, drawn, moved, settled, queried and swum in, and carry loose bodies, as §2 and §3 *Fluids* say; fluid mixing, a sea past the far nodes and caustics under shallow water seen from above are noted for after the merge. Fog is the `gas` role with the shape bits as density
and the material id as fog type: the role, its mip rule, the `gas` material use and the narrowed feed exist (47b.2,
§2), and it is painted, erased and smoothed with the voxel brush and filled to a level by the fill shared with water
(47b.6, §6 row 8), held as a box by a fog body that follows ground edits (47b.13, §6 row 5), and drawn near the eye by a march through its density window (51.4, §3 *Gas*; lit since 51.2; the fields a rule reads exist: §6 row 1), an interactive gas parted by movers through a presence field on the interaction field's window (51.5, §3 *Gas*); fog past the detail ring comes later in 51. Vegetation is rules hanging off the
material record as a dressing (the asset, `voxel.dressing`, the rules' one arithmetic and the voxel source of the
scatter core exist: 47b.8, §6 row 6); a hand-placed prop is kept clear by its box; density by material variations
(an instance naming another dressing); cover drawn on voxel chunks inside its 40 m reach (47b.9, §3 *Ground cover*); the rules are authored on the material's Dressing card and read at a point by the world mode's Rules rail, and the engine's Basic Kit carries four starter cover plants with the dressings Meadow, Shore and Gravel (47b.10, §6 row 8; `packs/basic-kit`, the plants made by `tools/cover-plants.py` in Blender); large plants and every large static object stamped into the voxel data under a `prop`
role, read by light, paths, collision and the far bricks, drawn near as their own models (47p); LODs (50); draw
rings and fades between model, mesh ring and brick (after 51).
