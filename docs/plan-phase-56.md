# Plan — phase 56: the layer stack (56a) and world generators on it (56b)

**Status: DONE 2026-12-12** (56a merged; 56b built on `phase-56`, 56.7 moved to the roadmap's noted for after). **APPROVED 2026-12-11** by the owner, with one change (§7 q1: hand edits only ever land on manual layers); the other defaults stand. The formats (§4) were reviewed by a Fable reviewer,
the owner's delegate (`docs/briefs/review-plan-56.md`: approve with changes, all applied). Written from a read of main
`f003fedb` (fix batch 2 merged). Lean run rules apply when it is built (owner 2026-12-10): no close reviews, acceptance
pages or phase run; one `tools/gate.sh check` before each merge.

## 1. Where this comes from

The owner (2026-12-11, condensed): "We really need a layer system for all of this. One underlying layer system for
creation: splines, heightmaps, hand painting for materials, heights, sculpting, placement, that all gets baked down to
the world voxels on export so everything is still fast in a build." Hand painting is "a layer perhaps but one that can
be overwritten": order in the stack decides who wins. Biomes define materials by rules (slope, height, …: the scatter's
condition language, no second one), are assigned by a colour map imported with the heightmap (one import makes a
whole world: heights + biomes → materials → each material's scatter), blend at borders with jitter, are stored per
256 m region (a per-column grid, a uniform region one value) and painted by brush. "No one wants to update a slope
rule and wait 30 minutes": a change shows near the camera within seconds (each layer knows its area, the composite
below a layer is cached per region, rebuilt nearest first; measured first). Temperature is not in v1. In the editor the
stack is the source and voxels its compiled result; in an export voxels stay the single source. Existing worlds become
a single base layer, no converter. Register row 2026-12-11 ("A layer system for world creation").

What it answers besides: the demo's missing raster paint (`thirdlight-demo/ENGINE-NOTES.md:41`: 0.54 km² took 48
strokes and 3.5 k dabs; a material map without changing heights is asked for) and Temporal's G42 (far cache of a
10 km world kills the backend, `temporal/docs/engine-gaps.md:122`).

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| A stroke is applied to the world's cells and only the cells are kept: region files are rewritten, the command itself is not stored | `workspace/src/voxel-worlds.ts:16-28`, `:1053-1078` | There is no stroke log to replay; a sculpt layer must keep its written cells, not its strokes |
| Undo keeps the before-image (or a cell delta) of each chunk a stroke changed, 64 MiB in memory then spilled to the project cache; it lasts while the world is open in this process | `voxel/src/undo-store.ts:1-16`, `voxel/src/edit-apply.ts:105`, `voxel-worlds.ts:37-40`, `:1246` | Layer strokes reuse the store; the compiled result needs no undo record (it is a function of the stack) |
| One undo line holds project entries and world strokes by id; a restart starts with nothing to undo | `workspace/src/undo-timeline.ts:1-25` | Layer ops (add, move, settings) and layer strokes are steps on that line |
| Region file v2: 64-byte header, 12-byte table entries, uniform chunks in the table, all-air absent, canonical bytes; the u32 at offset 56 is reserved and named by the unbuilt climate section. The chunk codec keeps a palette entry as four planes (material, role, shape, wetness); reserved bits are not stored; header byte 10 names the form of uniform entries only | `docs/architecture/voxel-format-spec.md:562-648`, `:411-441`; `voxel/src/record.ts:73-86` | Layer cells use the same file with form-2 values; a written flag cannot ride in a value (§4 L3). A biome grid does not go into the compiled region file (it ships; the grid is authoring only) |
| Manifest format 3 refuses unknown fields; `props` was added inside format 3, absent = none, written byte for byte as before | `workspace/src/voxel-world-manifest.ts:73-94`, spec `:650-655`, `:700-720` | `layers` follows the same add-only pattern |
| The world grid's prop overlay is already a layer in all but name: its own region files in `props/`, composed at every read by one function, flattened into the exported regions; its store refuses foreign values | `voxel/src/prop-overlay.ts:54` (`composePropValue`), `workspace/src/voxel-world-props.ts:15` (`checkPropOverlayStore`), `:42,56`, `voxel-world-open.ts:25` (`cache/voxel-flat`), `editor/src/voxel-world/range-world.ts:122` | It becomes the stack's top row unchanged; its read-time composition stays; the dug store (L3) checks its values the same way |
| Splines write into grid-0 and keep a TLVO record of the cells they replaced, so a move puts the ground back; hand edits over a road are kept or reported by the fit rule | `workspace/src/voxel-spline-writes.ts:1-14`, `voxel/src/structures/world-writer.ts:1-28`, `:218` | On the stack the composite below is the "before"; the record and the misfit reports go for layered worlds |
| A heightmap is written a region tile at a time from a window of image rows; nothing kept per chunk (G38's fix); the image is a project file path; the surface cell is filled by `fillShapeAt` in `SHAPE_FULL` steps of a cell | `workspace/src/heightmap-write.ts:1-24`, `:104`, `heightmap-import.ts:1-20`, `voxel/src/water/level-fill.ts:130`, manual `creating.md:68` | The heightmap layer is this writer reading from the composite below instead of a file; the image stays a project file the layer names |
| The full far build gathers every node of every level in memory (`byLevel`) before writing, then bakes on four threads | `workspace/src/voxel-far-cache.ts:850-911` | G42: 4.5 GB after the column pass, 8.1 GB in the bake (Temporal's 10 km world, 12,341 files, 1.39 GB) |
| A far rebuild after an edit builds exactly the changed chunks' ancestors, rewriting whole level files up to the top each time; the far follow gathers chunks and rebuilds once nothing came for 250 ms; a rebuild lost with the process leaves the cache at an older revision and the next read builds it again whole | `voxel-far-cache.ts:1054`, `voxel-far-follow.ts:1-20` (`:13-17`), `voxel/src/far-field.ts:176` | A world-wide biome rule change gathers every chunk: the follow must work in batches nearest the camera, and a restart mid-compile must not cost a whole far build (change 10, in 56.14) |
| The far recolour is `FarRecolourQueue`, stepped inside the arbiter's `farRecolour` slice (4 ms); it sorts its keys once in `start()` by distance to the eye and carries the bricks' counters | `three-adapter/src/voxel-far-recolour.ts:9-30`, `shared/src/frame-arbiter.ts:81` | Only a sort is reusable: the compile queue with a moving focus is new, a small structure in `@thirdlight/shared`, and the recolour is ported onto it |
| Derived data is never stored: every chunk's mesh, collision, light is derived in workers from voxels read by range; the far cache is the one stored derivative | `docs/architecture/voxel-engine.md:160-163` | Readers keep reading compiled region files: nothing downstream of the voxels changes |
| The scatter's eleven conditions are one table answered by `dressingShare` / `dressingWhyNot` over a `SurfacePoint`, made by the surface fields' per-point form | `voxel/src/dressing-rules.ts:47`, `:175`, `:220`; `voxel/src/surface-fields.ts:733` | Biome rules are those conditions read on the composite below the biome layer: no second evaluator; three of them read nothing there (§3h) |
| An edit is refused `over_budget` when its worst-case undo would pass the 64 MiB budget (the demo's "341 chunks a stroke") | `voxel/src/edit-apply.ts:604-616` (`checkBudget`) | `editLayer` strokes and layer ops do not inherit a chunk cap: their undo is column tiles, counted by bytes |
| A world-wide plant change holds the backend's thread 40–55 s, and its far follow ran over 35 min | `docs/roadmap.md:215-217` (from 53.7) | The followers of a compile (plant tiles, overlay, far) must go in nearest-first batches too, or a rule change waits on them |
| The demo world `echo-watershed-survey`: 774 stacked region files, 392 MB with its overlay and plants (ground 117 MB, `plants/` 85 MB of JSON, `props/` 191 MB: the followers' files are 70 %); far cache 119 MB | `~/projects/thirdlight-demo/thirdlight/voxels/` (read only) | 56.0's middle-size measurement world; the followers' write is the larger one |

## 3. The design

### 3a. One stack per world, compiled into the region files every reader already reads

A voxel world (its world grid) holds an ordered list of layers, bottom to top. The **compiled result** is the world
grid's region files in `grid-0/`, where they are today: the Scene view, Play, the far build, the surface fields,
`queryVoxels` and the export read them unchanged. The stack is stored beside them (§4). Structure grids keep their own
lattice and are not layers (owner 2026-11-26); they stand on the compiled ground as now.

Foundations named first (design page §6): the region file and palette store (rows 3, the far runner's files), the
surface fields (row 1) and the scatter's condition table (row 6) for rules, the regenerated-structure writers (row 5:
spline writer, water and fog writers, the prop overlay), the voxel brush tool (row 8) for every layer brush, the far
cache and its follow (row 3), the budget table (row 7), the `WorkerPool` and the far cache worker threads, the undo
store and the one undo line. New: the stack's evaluator, the column grid file, the compile runner and the moving-focus
queue (§6 row 9).

### 3b. Layer kinds

| Kind | Sub-phase | Shape | Its source | What it does to the composite below | Reach (composite / source) |
|---|---|---|---|---|---|
| `base` | 56a | 3D | cells (region files) | is the start of the fold; exactly one, always the bottom | 0 / 0 |
| `sculpt` | 56a | 3D | two stores: cells written as something, cells written as air (§4 L3) | a written cell replaces the composite's cell, a dug cell makes it air; other cells pass | 0 / 0 |
| `height` | 56a | 2D | per 0.5 m column: delta, target, weight | moves the column's top surface to lerp(h, target, weight) + delta (rules below) | 0 / 0 |
| `paint` | 56a | 2D | per 0.5 m column: material, weight | the top surface's fill-role cells down to the layer's depth take the material where the weight (times the mask) beats the column's hash | 0 / 0 |
| `stamp` | 56a (last, may move to 56b) | 3D | placements (stamp asset, cell, quarter turn, mirror, add or dig) | each placement written as the edit command's `stamp` kind writes it, so a stamp can be moved later | its boxes |
| `spline` | 56a | 3D | the scene's splines with a `voxels` section in this world | the spline writer over the composite below as its ground | the writer's box |
| `props` | 56a | 3D | the stamped objects (existing overlay files) | composed at read by `composePropValue`, as now; always the top row in v1 | — |
| `heightmap` | 56b | 2D | a project image, its placement, heights, material | in covered columns: ground from the layer's bottom to the height in its material (surface by `fillShapeAt`), air above, as the import writes today | 1 column / 0 |
| `biome` | 56b | 2D | per 1 m: a biome id; the biome assets | per column: the biome after the border blend, then its first rule that holds gives the material of the top surface's fill-role cells to the biome's depth | 16 columns (the 8 m distance conditions) / `widthM` + smoothing radius over its own grid (12 m = 24 columns by default) |

"Top surface" is the surface fields' highest surface of the column (a body cell whose cell above is not closed); 2D
layers act on it alone: under an overhang the top surface is the overhang, and a 2D layer never reaches the ground
below it. Role tests ask the role traits table (`isFillRole`), never an id. Every kind's evaluator is a pure function of
(the composite below over its box grown by its composite reach, its own source over its box grown by its source reach),
a chunk column at a time: the same bytes in any order, on any thread. Each kind is one row of a kind table (dimension,
the two reaches as functions of its settings, evaluator, brush ops, what its change dirties), as the role traits table
is, so a later kind is a row. Every hash a 2D kind uses is one function, `hash(world id, layer id, column)`, so two
layers at half weight never pick the same columns.

**Height semantics (each a 56.2 test).** (a) A height layer works in absolute height. Lowering clears cells from the
old top down to the new height and touches nothing under it, so a target inside a cave leaves the cave's floor as the
column's top. Raising fills air, liquid and gas cells only, with the top cell's material *and role*, and stops under a
body cell. (b) Dabs combine in one layer: effective = lerp(h, target, weight) + delta; a flatten dab of strength s sets
weight′ = w + (1 − w)s, target′ the weighted mean of the old target and the dab's, and scales delta by (1 − s);
raise and lower add to delta; smooth adds the delta that smooths the composite as it was at the stroke, so it goes
stale when the ground under it changes later (Problems does not report it; a fresh smooth fixes it).

**Masks.** A 2D layer (`height`, `paint`, `heightmap`, `biome`) may carry a mask: a 0.5 m column grid of weights
0–255 painted with the brush. A height result is blended by it; a material result is kept where weight beats the
column's hash (a dither, which the shader's material blend softens). 3D layers have no mask: their source is already
where they write.

**The media tail** is the fold's last stage, with its own reach. The stack's output holds no water, wet banks or fog,
and a body's fill is not column-local. Each body (water, river mouth, fog) and the sea mask has a box; a body whose box
meets a dirty box is written again once the chunk columns of the meeting are compiled, and a compiled chunk inside a
body's box is published only with that body's write (no lake blinks off). A change that moves materials only
(`changeFeeds`) skips the bodies. Play's start ring and the export wait for the tail too. Bodies are records, not
layers, and keep their own rules.

### 3c. Edits

- **A sculpt stroke** (`editVoxels`, command v8 names a `layer`; absent: the world's edit layer) is applied by the
  same `applyEdit` to a view of the composite at that layer (the cache below ⊕ the layer's stores); a changed cell
  that is non-air goes into the cells store, one made air into the dug store (cleared from the other). A cell paint or
  a smooth on a sculpt layer freezes the whole value of every cell it changed (shape and role too). Its undo is two
  records under one step (cells, dug), the store as today.
- **A column stroke** (`editLayer` v1, new): height raise, lower, smooth, flatten (with strength), paint and erase,
  mask paint and erase, biome paint (56b). Same brush tool, dabs and one command at release. Undo record: the layer's
  column tiles before (§4 L4's tile), budgeted by bytes, with no chunk cap of its own.
- **Layer ops** are voxel world ops on the one undo line: `addVoxelLayer`, `setVoxelLayer` (name, on/off, settings,
  mask on), `moveVoxelLayer`, `deleteVoxelLayer` (its folder moved aside for the undo, as a deleted world's). A
  biome's rules are a project resource (`setBiome`, project history), and its change dirties the regions holding it.
- **Hand edits land only on manual layers** (owner, 2026-12-11). The manual kinds are `sculpt`, `height`, `paint`
  and `stamp`; generated layers (`base`, `heightmap`, `biome`, `spline`, `props`) are changed only through their own
  sources and settings (an image, a rule, a spline's points, a placement), never by a brush, and `editVoxels` /
  `editLayer` naming one is refused (`layer_not_manual`). The editor routes the brush to the selected manual layer of
  the tool's kind (Sculpt and Select: a `sculpt` layer; height tools: a `height` layer; Paint: a `paint` layer, or cell
  paint into a `sculpt` layer for caves and walls); with a generated layer or nothing selected, it goes to the world's
  **Hand edits** manual layers (a sculpt and a paint layer made with the stack, under `props`). The biome brush edits
  the biome layer's own map (which biome where), not the voxels, as moving a spline's point edits its source. A stroke on a layer that a layer
  above overwrites in its box says so on the status line.
- **One writer of `grid-0/`.** In a layered world only the compile writes `grid-0/`, through `VoxelWorlds`' staged
  write, so `w.stamps`, the resident `RegionWorld` and the manifest's `regions` / `revision` stay true and no command
  after a batch is refused `world_changed`; workers return chunk bytes, they rename no file. Every present writer goes
  to a layer: `editVoxels` of every kind incl. `copy`, level fill and the water-table preview (the selected sculpt
  layer); `importHeightmap` (56a: the base layer's files, its box dirtied; 56b: a heightmap layer); spline writes
  (56.8); bodies (the tail); structure commands' ground writes, if any (56.5 lists them); `regenerateAll` (the compile
  of the whole stack). A change whose grown box is at most N chunk columns (N from 56.0) compiles **inside its
  command**: one staged write of layer files, compiled files and manifest, answered with its `voxelsChanged`. Only
  larger boxes go to the runner (§3e).

### 3d. Caching and its cost

A **cache below a layer** is the composite under it for one region, stored as region file v2 bytes in the project's
`cache/voxel-layers/<world>/<layer id>/` (derived, git-ignored, deleted freely). Its key is a content digest of the
same form as a compiled region's (§3e step 6) over the layers under it; a key that differs is a miss. 56a keeps the
selected layer's cache only, made when a layer is selected or edited, region by region nearest the camera first, under
a disk budget per world (`LAYER_CACHE_BUDGET_BYTES`, defined once in `@thirdlight/voxel`; least recently used
dropped). "The nearest cached layer under it" and several kept layers come only if 56.0 (a) shows a deep fold is slow.
The uncached fold stays the definition: tests compare the cached result to it. A cached region is about the compiled
region's size (Temporal's 10 km ground: about 113 KB a stacked file), so one cached layer over a whole 10 km world is
about 1.4 GB; 56.0 measured 627 KB a region mean on its 10 km world (about 1.0 GB a layer), and the deep fold is not
slow (11–24 ms a column uncached), so `LAYER_CACHE_BUDGET_BYTES` is 1 GiB a world and only the selected layer is cached. Memory holds only the chunk columns in flight (a column and its ring, per worker),
never a level or a region list; counted in tests.

### 3e. Invalidation and the nearest-first compile

1. A change names a box: a stroke its box; a layer op the layer's extent; a biome rule change the regions whose biome
   grid lists that biome (each grid file lists its distinct values, read from headers only).
2. The box grows by the reach of each layer above it as it goes up (box_k+1 = grow(box_k, reach_k+1), the composite
   reach for a layer above, the source reach for the layer whose source changed). Caches inside the grown boxes are
   dropped; the compiled chunk columns inside the top box are compiled in the command (at most N, §3c) or queued.
3. The **compile runner** (workspace, in the world's queue, on the far cache worker threads) takes queued chunk
   columns nearest the focus first (the editor's camera, sent by the Scene view as a hint; no revision; the queue is
   re-bucketed by rings of distance when the focus moves a chunk): for each, the cache below the changed layer, then
   each layer above it, then the media tail (§3b). Commands go before compile batches in the queue.
4. A **batch** (from 56.0: the camera ring first, up to 81 chunk columns, then 64 chunk columns or 250 ms, whichever
   first; in the command at most 16 chunk columns, never the media tail or plants) is one staged write of the touched
   compiled regions, then the existing `voxelsChanged` feed: the Scene view re-reads those chunks as for a stroke. The
   first batch is the chunk columns round the camera.
5. The **followers**: in 56a they run as they do after a stroke, per compiled box. In 56b (56.10) they run per batch,
   nearest first: plant tiles where materials changed (`plant-commands.ts`'s rule), the overlay write of those
   plants, the far follow in its own batches (at least 256 chunk columns or 10 s gathered: one call costs at least
   4.9 s, 56.0 (c)) and the page's far re-read through the moving-focus queue. A world-wide change
   thus reaches the camera first and the horizon last.
6. **Keys are content.** A compiled region's key is a digest of: the evaluator's version; each layer's entry (kind,
   settings, order, on); the digests of the source files over the region grown by reach; the biome resources and image
   digests read; the media records in reach. Never a revision counter (two merged branches would both claim
   "current"). `compiled.json` is written after the region files, at a region's completion and at settle, not in every
   batch (a missing key costs only a recompile). At open, a region whose key does not match the stack is queued (a
   compile cut by a restart finishes itself). A compiled region whose bytes equal the layer file below it (an
   untouched base region) is a hard link to it, not a second file: git stores one blob.

**Target** the numbers are judged by: the mesh rings round the camera, out to 64 m (the radius 56.20 tests), show a
change within 5 s on this host; the far field within minutes, named in the progress. **Decided at 56.0 (lead):** the 5 s
target is the ground; plants and water follow nearest-first after it, aiming at the near ring within about 10 s of the
ground once 56.9 and 56.10 bound the lake re-fill and the overlay's plant write to the dirty box and take them off the
backend's main thread (56.0 (d): 11 s and 20 s a step today, world-wide).

### 3f. What Play, scripts and exports see

- **Play** reads the compiled files as today; if a compile is pending it waits only for the chunk columns in the start
  focus's load ring and their media tail (first in the queue anyway) and shows "compiling layers: N regions".
- **Game scripts** edit voxels, never layers: `ctx.voxels` writes the run-time overlay over the compiled base and a
  save is made against the compiled chunks' hashes (spec §2.3), unchanged. A recompile changes those hashes; the
  game's mismatch choice already decides. A run-time apply (`ctx.voxels`, an export's host) refuses a command naming a
  `layer`; `editVoxels` with `grid` ≠ 0 and a `layer` is refused.
- **An export** first settles the compile, its media tail and then the far follow, then ships what it ships today
  (compiled regions, the overlay flattened, structures' grids, the sea mask, the far cache). No layer file, cache or
  `compiled.json` ships; the runtime manifest does not move. In the build, voxels are the single source.

### 3g. Existing worlds

A manifest without `layers` reads as a base-only stack whose compiled result is its base (nothing to compile). The
first layer op on it hard-links the `grid-0/` region files into `layers/0/` (files are only ever replaced by rename,
so a link is safe; a copy where links fail) and records the spline layer and media tail: each spline's TLVO record and
each body's writer takes its cells out of the base (the same paths as deleting it), so the stack writes them back and
a later move gives the ground back. Nothing else is rewritten. Problems lists a world whose hand edits over a road were
misfits, as they move into the base.

### 3h. Biomes (56b)

- **A biome** is a project resource (`content.biomes`): a name, a key colour, a surface depth (m), an ordered list of
  rules `{ material, conditions }` (the scatter's `DressingConditions`) and a fallback material. The first rule whose
  share (`dressingShare`) beats the column's hash wins (a rule's `fade` thins it into the next); none: the fallback.
  A biome with one rule and no conditions is a plain material zone: the demo's raster paint.
- **What each condition reads.** All are read on the composite below the biome layer, which is never circular, but
  under it there is no water (bodies are the tail), no wet bank and no structure. The condition table gains a column
  "answered below the media tail": `material`, `role`, `slope`, `height`, `sky`, `materialEdge`, `noise`, `area` are
  (`material` / `materialEdge` read the composite below); `wetness`, `waterDepth`, `construction` are not, and
  `setBiome` refuses a rule using one, by name. A shore rule from the body records and sea level waits (§10).
- **The grid**: a biome id per 1 m column per region (`TLVC`, u16, the layer's id table maps it to a resource), a
  uniform region a table with no data; painted by the biome brush, made by the colour-map import.
- **Border blend**: within `widthM` of a column of another biome, the column takes the other biome where the
  smoothed signed distance (0 at the border) beats value noise of `jitterM` scale (the shared `valueNoise01`, seeded),
  so the border breaks into patches of each biome's ground; the shader's material blend hides the cells. Defaults
  (engine defaults, logged): 1 m grid, `widthM` 12, `jitterM` 3.
- **One import makes a world**: `createVoxelWorld { start: { kind: 'layers', heightmap: {…}, biomes: { image,
  colours: [{ colour, biome }], tolerance } } }` makes a base (empty), a heightmap layer, a biome layer, the Hand
  edits layer and the props row; `importBiomeMap` fills an existing biome layer. Unknown colours are reported with
  their pixel counts and take the nearest listed colour within the tolerance, else biome 0 (none: the layer passes).
  Each material's scatter (cover and large plants) follows its material as today.

## 4. Format additions (versioned, add-only; reviewed)

| # | What | Where it is stored | Version step |
|---|---|---|---|
| L1 | `layers` in `world.json`: bottom to top, each `{ id, kind, name, on, mask?, settings }`, and `nextLayer` (ids u32, never reused in a world, which the list alone cannot show after a delete). Settings per kind: `paint.depthM`; `heightmap` image path, its digest, placement, heights, material, bottom; `biome.blend { widthM, jitterM, seed }` and `biome.biomes: [{ id (u16, 0 = none, never reused), biome (resource id) }]`. Heights are in the surface fields' unit (a cell's `SHAPE_FULL` fill steps, imported from `record.ts` / `surface-fields.ts`, not a literal). `base` id 0 first, `props` last | the world manifest | inside format 3, as `props` was: absent = base only, the file byte for byte as before; unknown kinds refused |
| L2 | A layer's files: `layers/<id>/` in the world's folder (`r.*.vxr` and `d.*.vxr` for a sculpt layer, `c.<x>.<z>.vxc` for 2D, `m.<x>.<z>.vxc` for its mask, `stamps.json` for a stamp layer), listed in its L1 entry by name as regions are. An absent grid file means the layer passes there | the world folder (committed) | new folder; a listed file missing is damage, never empty |
| L3 | Sculpt layer: `r.*.vxr` holds the cells written as something (region file v2, form 2: a non-air cell is a written cell); `d.*.vxr` holds the cells written as air (region file v2 whose cells are air or the one value `LAYER_DUG_VALUE`, defined once in `@thirdlight/voxel`; any other value refused on write and read, as `checkPropOverlayStore` does). No cell set in both, refused otherwise. A dug-out chunk is a 12-byte uniform entry; store, staged write, canonical bytes, range reads and undo images reused as they are | `layers/<id>/` | none: no region, codec or value-form version moves |
| L4 | Column grid `TLVC` v1, tiled like a region file: header (magic, version, channel type u8/u16/i16/i32, sample size in cells 1/2/4, channels, world id, layer id, rx, rz, the distinct values up to 64 else "many", CRC), then a table of chunk-column tiles (side × side): absent = the channel's default (the layer passes), uniform in the table, stored tiles each their own zstd frame with a CRC, row-major x fastest; sorted, canonical, no time. A uniform region is a file with a table and no data, listed like any other. The tile is the evaluator's unit, the undo's column tile and the dirty box's unit | `.vxc` files of L2 | new format, its own version register row |
| L5 | Channels by kind: `height` delta i16, target i32 (both in L1's height unit), weight u8; `paint` material u16, weight u8; mask u8; `biome` u16 at 2 cells (1 m), an id of L1's table | inside L4 | — |
| L6 | `compiled.json`: per compiled region file the content key it was made from (§3e step 6); written after the region files, at a region's completion and at settle | the world folder (committed, so a clone knows it is current) | new file, absent = compiled equals base |
| L7 | Cache below a layer: region file v2 bytes and a key file (the same digest form as L6) | `cache/voxel-layers/<world>/<id>/` (git-ignored) | derived, refused and rebuilt on any mismatch |
| L8 | Edit command v8: optional `layer` (absent: the edit layer; refused with `grid` ≠ 0 and at run time). `editLayer` v1: `{ v, world, layer, op, dabs, radius, rim, strength?, material?, biome?, target? }` | command route | add-only version step; v2–v7 read as before |
| L9 | Undo record v3: a chunk kind 3, a column tile (L4's) | the undo store (cache) | add-only kind; a sculpt step is two chunk records under one step |
| L10 | (56b) Biome resource format 1 `{ name, colour, depthM, rules: [{ material, conditions }], fallback }`, `setBiome` / `deleteBiome`, canonicalized field by field; rules with a condition not answered below the tail refused | `content.biomes` | new resource |
| L11 | (56b) Far cache records per region column the key it was built from (L6's digests), in its own manifest; a rebuild compares keys and builds only the columns that differ | the far cache folder (cache) | `FAR_CACHE_FORMAT` 6 → 7; a format-6 cache built again once |

The register row of 2026-11-12 ("voxels single source of truth") gains its editor-side change in the same commit as
L1: in the editor a world's stack is the source and its voxels the compiled result; in an export voxels stay the one
source.

## 5. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs. Unit tests
read and write real files and run real worker threads; they assert counts and bytes, never time.

### 56a — the stack (build order: 56.0–56.6, 56.8, 56.9, 56.11–56.13, then 56.7; 56.7 moves to 56b if 56a runs long)

| Item | Builds | Proven by |
|---|---|---|
| 56.0 | **Measure first, then decide.** three.js check (assess only); `df` before and after. On the demo world and a 10 km bench world (a generated heightmap; it and its caches capped and deleted at 56.0's end unless 56.20 reuses the cached world): (a) the whole fold of one chunk column with no cache, per kind and for the import stack (heightmap + biome prototype), incl. `surfacePoint` + `dressingShare` per column; (b) one batch end to end on the 10 km world: staged write of the touched region files, `world.json` (12 k names) and its fsyncs; (c) one far-follow batch there, and how coarse levels are coalesced; (d) the plant tiles and overlay write of one batch; (e) the page's re-read and derive of the batch; cache bytes a region; G42's far build peak memory in a capped scope. Sets N (§3c), the batch size and `LAYER_CACHE_BUDGET_BYTES`. | a "measured / decision" table in Results; a bench script, not a test. **Decision stop:** the lead judges the numbers against §3e's target; if it is missed, §3d–§3e are edited before 56.1 (the owner is told only if the target cannot be met) |
| 56.1 | **Formats** L1–L9: manifest `layers` and `nextLayer`, layer folders, the sculpt cells and dug stores, `TLVC` v1 tiles, `compiled.json`, cache keys, command v8, `editLayer` v1 parse, undo kind 3; spec §3.12, `format-versions.md`, the register row. | unit: round trips byte for byte; canonical bytes in any write order; each refusal named (a foreign value in a dug store, a cell in both stores); a world without `layers` reads and writes as before |
| 56.2 | **The evaluator** (`@thirdlight/voxel` `layers/`): the kind table with both reaches, the fold over a chunk column and its ring, the 2D-to-3D column writer on `fillShapeAt`, masks, the one column hash, the top surface from the surface fields. | unit per kind on built worlds: §3b's height semantics (a)–(b) and the overhang each a test; two orders give the two winners; any chunk order the same bytes; a region border with reach agrees with one evaluation over both; two half-weight layers pick different columns |
| 56.3 | **The compile runner**: dirty boxes grown by reach, in-command compile up to N, the selected layer's cache with keys and the budget, the moving-focus queue (new in `@thirdlight/shared`; the far recolour ported onto it), batches, content keys, `compiled.json` late, hard links for unchanged regions, recompile at open, the focus hint from the Scene view. | unit: a box dirties exactly its columns (counts); the first batch holds the columns nearest the focus, and a moved focus re-orders the rest; a cache hit evaluates only the layers above (counted) and equals the uncached fold; a runner stopped mid-way finishes the stale regions at open; an untouched region is a link (inode); resident columns stay under the bound |
| 56.4 | **Base layer and existing worlds** (§3g): the hard link, splines and bodies taken out by their own removal paths, Problems for misfits. | unit on a copy of a test world with a road, a lake, fog and a hand edit over the road: compiled after layering equals `grid-0/` before, byte for byte; a road moved afterwards gives the base ground back; the misfit listed |
| 56.5 | **Sculpt layers and the one writer**: command v8 `layer`, the layer view under `applyEdit`, the two stores, undo and redo of a step's two records with the compile following; the Hand edits layer; every present `grid-0/` writer (§3c) routed to a layer. | unit over HTTP: a stroke on a lower layer under a height raise shows through only where the raise does not cover; a dig is a dug cell; undo and redo give the layer and compiled bytes back; a direct `grid-0` write on a layered world is refused; a command after a batch is not refused `world_changed` |
| 56.6 | **Height and paint layers, masks, `editLayer`**: raise, lower, smooth, flatten, paint, erase, mask. | unit: a paint follows a raised hill; flatten holds its target over a changed base; a mask at half weight keeps half the columns' paint (counts); order swap changes the winner; a stroke over more than 341 chunks' worth of columns is not refused |
| 56.8 | **Splines on the stack**: the spline layer, the writer over the composite below; no TLVO record or misfit report for a layered world (an unlayered one keeps today's path). | unit: a road move gives the ground back; a hand edit in a layer above survives the move |
| 56.9 | **Props row and the media tail** (§3b): the overlay shown as the top row (on/off hides it in the editor only; an export always bakes it); bodies re-written where their boxes meet a dirty box, chunks in a body's box published with it, `changeFeeds` skipping bodies; Problems names hand-placed props left floating or buried by a change below. | unit: a height raise under a lake's shore re-fills it as a stroke does now, and no batch publishes the lake's chunks without its water; a fog body re-written after a compile in its box; a material-only change writes no body |
| 56.11 | **The Layers panel** (world mode): the list, add by kind, rename, drag to reorder, on/off, delete, select as the brush's target, mask paint, compile progress (regions pending, nearest done). Each a command; one undo. | unit on the session model (no browser): each control sends its command; the boot check stays green. Look **unverified** until the owner uses it |
| 56.12 | **Export and Play**: export settles compile, media tail and far follow; nothing of the stack ships; Play waits for its start ring and its tail only; run-time refusal of `layer`. | unit: an export of a layered world served statically holds the compiled bytes and no layer file (scan); a Play edit leaves every layer file unchanged; a run-time command naming a `layer` is refused, as is `grid` ≠ 0 with a `layer` |
| 56.13 | **Docs**: design page §2 and a §6 row 9 (the stack), the manual's `layers.md`, `edits.md`, `splines.md`, `creating.md`; the demo's answer line. | the docs check |
| 56.7 | **Stamp layer**: placements as records, moved, turned, deleted; written as the `stamp` kind writes. A stamp into a sculpt layer already works without it; only "move it later" waits. | unit: a moved stamp leaves the composite below exactly where it was |

### 56b — generators (build order: 56.14, 56.10, then 56.15–56.21)

| Item | Builds | Proven by |
|---|---|---|
| 56.14 | **G42: a bounded far build, and restarts that cost only what changed.** The full build writes each region column's nodes as made and builds coarser levels from the files written; the bake reads nodes from files; a pause and cancel command; L11: per region column keys, a rebuild only of the columns whose key differs (a lost rebuild is no longer a whole build); its memory in the manual. | unit: nodes held at once never exceed one column's plus one level's coarse set (counts); bytes equal the old build on the test worlds; a cancel leaves no `.building` folder; a cache whose keys match all but one column rebuilds that column only (counted) |
| 56.10 | **Followers in batches**: plant tiles, their overlay write and the far follow by batch nearest first, coarse levels coalesced as 56.0 (c) set; the page's far re-read through the moving-focus queue. | unit: a world-wide material change on the demo-sized bench writes its first batch's plant tiles and far nodes before any far one (order of writes recorded); the backend's thread never holds one batch's whole-world list (counts) |
| 56.15 | **Heightmap layer**: image, placement, heights, material, bottom as settings; `importHeightmap` adds or replaces one; `createVoxelWorld {start: heightmap}` makes a stack. | unit: cells equal today's import of the same image; a sculpt above survives a re-import with a changed image |
| 56.16 | **Biome resource** (L10): commands, canonicalizer, the Inspector's Biome card (the Scatter card's condition editors reused, conditions not answered below the tail left out), Problems for a missing material. | unit: canonicalizer keeps every field; unknown material refused; a `wetness` rule refused by name |
| 56.17 | **Biome layer**: grid with its id table, border blend with its source reach, rule choice, depth; regions dirtied by a biome's rule change found from grid headers. | unit: across a 12 m band the share of each biome's columns falls with distance (counts); a uniform region equals the same grid written column by column; a rule change dirties only regions holding that biome; a paint dirties the blend's reach (24 columns) |
| 56.18 | **Colour-map import and one-import worlds**: `createVoxelWorld {start: layers}`, `importBiomeMap`, the colour report. | unit over HTTP: a 2-biome map makes a world whose slopes over 40° take the rock rule's material; unknown colours counted |
| 56.19 | **Biome brush and the Rules rail**: biome paint (`editLayer`), the probe naming the biome, the rule that won and why the earlier ones did not (`dressingWhyNot`). | unit on the session model and the worker's surface read |
| 56.20 | **Speed on the 10 km world**: a slope rule changed with the camera in the middle; the runner's order and the followers' recorded; times written to Results as a bench against §3e's target, never asserted. | unit: the first batch holds the columns within 64 m of the focus; the bench numbers in Results |
| 56.21 | **Docs**: manual `biomes.md`, `creating.md` (one import), `streaming.md` (far build memory); answers to Temporal (G42) and the demo (raster paint). | the docs check |

## 6. How this phase is run

Two sub-phases, each merged after one `tools/gate.sh check` (lean run). 56a leaves every existing world working as a
base-only stack and adds layers on top, its followers as after a stroke; 56b adds the bounded far build, the batched
followers (world-wide changes only arrive with biomes) and the generators. Foundations named in §3a; nothing second is
built: no second rule evaluator, region format, brush, undo path, queue or writer. Files over 2,000 lines are split
first (`voxel-worlds.ts` is 1,720 lines: the layer ops go in their own module).

**Estimate** (agent time, unmeasured): 56a 90–140 h, 56b 60–95 h. Largest: 56.3, 56.5, 56.10, 56.14, 56.17. Gate
time: about eight checks a sub-phase. Disk: 33 GB free today; the 10 km bench world (about 1.4 GB, plus its caches) is
the one large item on this host, capped; `df` before and after, deleted at 56.0's end unless 56.20 reuses it.

## 7. Questions for the owner (each with the default that stands if unanswered)

1. **Where a hand stroke lands.** Answered 2026-12-11 by the owner: always on a manual layer, never on a generated
   (rule, heightmap, biome, spline, props) layer; the selected manual layer, else the Hand edits layers. A stroke a
   higher layer hides says so on the status line.
2. **Paint after the ground changes under it.** Default: the Paint brush paints a paint layer that follows the
   surface, so a raised hill keeps its path. Painting cave walls or a house keeps today's cell paint in a sculpt
   layer, and that freezes the painted cells whole: if the ground below later moves, those cells stay where they were
   (Problems names them floating or buried).
3. **Biome borders.** Default: blended over 12 m in patches of about 3 m, set per biome layer; you see ragged
   patches of both grounds across a border, softened by the material blend, never a straight line.
4. **Disk for speed.** Default: the cache that makes an edit show in seconds takes up to the budget 56.0 sets (about
   one world's size for the selected layer), outside git; the first edit of a layer far from where it was cached
   waits for that region's lower layers once. A world layered after this phase holds its ground twice in the project
   only where a layer changed it (an untouched region is one file).

## 8. Risks

- **Seams at region borders** from a layer's reach: the evaluator works a chunk column with its ring, and 56.2 tests
  borders against one evaluation over both sides.
- **The followers, not the stack, set the wait**: 53.7's 40–55 s overlay hold and 35-minute far follow for a
  world-wide plant change, and the demo's followers' files are 70 % of its world. 56.0 measures them; 56.10 batches
  them; if the far follow stays dominant, the horizon catches up minutes after the camera's surroundings, and Results
  says so.
- **Rule evaluation in JavaScript may be too slow for "seconds"** on a big ring: 56.0 measures; the fallback is more
  worker threads and a 1 m rule grid, never a second rule language.
- **Frozen cells in sculpt layers**: a written cell keeps its shape and role over any later change below (order wins);
  surprising when a lower heightmap moves. The status line and Problems name a sculpt layer whose cells float or are
  buried by more than a cell after a change below; Problems does the same for hand-placed props.
- **Stale smooth**: a smooth's delta was taken from the ground at the stroke; a later change below leaves it smoothing
  what is no longer there. Re-smoothing fixes it.
- **Disk**: layers × regions files, caches, and compiled regions that differ from their base; the budget, the links
  and 56.0's numbers bound it.
- **A long compile and the editor**: batches yield to commands; the view shows partly old ground until done, with the
  progress named.
- **Saves after a recompile** mismatch their chunks' hashes; games' own choice decides (games are on hold).
- **Layering an old world** takes splines and bodies out of its base by their removal paths: a misfit hand edit over a
  road moves into the base and is listed.

## 9. Decision log

- 2026-12-11 (owner): the direction in §1; two sub-phases; lean run rules; the plan approved before building; the
  formats reviewed by a Fable reviewer. Register row of the same date.
- 2026-12-11 (default chosen, planner): the compiled result stays `grid-0/` in the project (every reader unchanged, a
  clone opens without compiling); the props overlay stays composed at read and is the fixed top row in v1; structure
  grids, water and fog bodies are not layers (bodies are the media tail after the stack); 2D layers act on the top
  surface only; biome rules use the scatter conditions read on the composite below; one nearest-first queue in
  `@thirdlight/shared` serves the compile, the followers and the page's far re-read.
- 2026-12-11 (reviewer, the owner's delegate): approve with changes; changes 1–11 applied (docs/briefs/review-plan-56.md)
- 2026-12-11 (planner, from the review's optional suggestions): taken: 56a caches the selected layer only; the
  moving-focus queue is new and the recolour ported onto it; `world.json`'s listing measured in 56.0 (b), a per-layer
  `files.json` later if it shows; plant tiles' place in git noted in §10; Problems names floating or buried props; the
  56.4 misfit case; no chunk cap on `editLayer`; the biome grid's 1 m and the blend width are engine defaults (the
  former owner question 4 dropped). Shore conditions (`waterDepth` from body records) wait (§10).

- 2026-12-12 (56.0 agent): the 10 km bench world is the far-world bench's generated terrain (`far-world --size-km
  10`), not a heightmap import (same writer cost class, 4 threads, 15 min instead of ~30); it and its far cache were
  deleted at 56.0's end, not kept for 56.20 (1.5 GB on a shared disk for weeks, and 56.14's far cache format step
  rebuilds the cache anyway; the world regenerates in 15 min, its far build in 34 min at an 8.6 GB peak). The fold is
  timed as its steps on real chunks (no evaluator yet); the demo was measured on a copy (3.4 GB, deleted).
- 2026-12-11 (owner): plan approved; q1 changed: manual edits only ever land on manual layers (`sculpt`, `height`,
  `paint`, `stamp`), never on generated ones; q2–q4 defaults stand. Register row of the same date.

- 2026-12-12 (56.1 agent): L1 entries list their files (`files`, and `mask: { on, files }`), as the world grid's
  regions are; a biome layer's settings carry `nextBiome` so a deleted biome id is never given again (as `nextLayer`).
- 2026-12-12 (56.1 agent): a mask tile's default is 255 (stored in the `TLVC` header with every channel's default), so
  a mask switched on changes nothing until painted; every other channel's default is 0.
- 2026-12-12 (56.1 agent): `editLayer` heights are in height steps everywhere (`raise`/`lower` `strength` 1 … 32,767,
  `flatten` `target`); shares (0 … 1) for smooth, flatten, paint, erase and masks.
- 2026-12-12 (56.1 agent): until 56.5, a voxel stroke into a layered world is refused `layer_not_built` (only the
  compile writes `grid-0/`); a stroke naming a height, paint or stamp layer `layer_wrong_kind`; at most one spline layer.
- 2026-12-12 (56.1 agent): `LAYER_DUG_VALUE` is a whole dry terrain cell of material 4,095; a dug store's file names
  start `d.` (`regionFileName`'s prefix), its header the world grid's id 0.
- 2026-12-12 (56.2 agent): a height layer's raise gives a cell of another fill role (a wall top) whole when its share is at
  least half a cell, else none; a paint layer recolours fill-role cells only (a wall top stays as built).
- 2026-12-12 (56.2 agent): a dither keeps a column where weight × mask > (hash mod 255) × 255, the hash the one column
  hash of (x, layer id, z, world seed); a paint's depth in cells is ceil(depthM / 0.5 m), at least one.
- 2026-12-12 (56.2 agent): a biome layer's source reach is its blend width in columns (`widthM` / 0.5 m) until 56.17
  adds what else it reads; stamp and spline reach `boxes` (their own placed boxes), props none.

- 2026-12-12 (lead, 56.0 decision): budgets as above (in-command 16 columns; batches ring-first 81, then 64 or 250 ms;
  far follow ≥ 256 columns or 10 s; cache 1 GiB a world, selected layer only); the 5 s target is the ground, plants and
  water follow within about 10 s once bounded to the dirty box (56.9, 56.10). No owner stop: the ground meets the target.
- 2026-12-12 (56.3 agent): keys are per region column (L11's shape) and each compiled region file takes its column's
  key; a region with layer sources but no compiled key recompiles at open. A stack change writes its layer files and
  manifest in one staged write, then the compile writes `grid-0/` in its own (a cut between them recompiles at open).
- 2026-12-12 (56.3 agent): the selected layer's cache is made region by region by its own job when no column waits,
  and a change below a cached region drops it and queues it again; the fold of a column then starts from the cached
  composite. A region whose only source is the base is a hard link to its base file (tmp link then rename).
- 2026-12-12 (56.3 agent): a stack with an `on` layer of a kind not yet folded (stamp, spline, heightmap, biome) is
  refused by the runner (`LayerKindNotBuilt`) rather than compiled without it. Batches publish the `compileLayers` op
  with the far follow; plant tiles follow commands only until 56.10.
- 2026-12-12 (56.3 agent): the far recolour keeps its order with 32-cell rings on the shared queue; `VoxelWorlds.residency`
  moved to `VoxelWorlds.worlds.residency` (the class stays under 80 members); the Scene view's hint is sent per open
  world after a 16-cell-column move, the backend ignoring it for unlayered worlds.
- 2026-12-12 (56.5 agent): a stroke naming no layer lands on the world's edit layer, the sculpt layer of the lowest id
  (Hand edits, made with the stack); the view folds the target layer on even when it is off. A layer op's undo takes
  the layer out but never un-makes the stack (adoption is one way). An empty layer added or taken out re-keys every
  region instead of compiling (no compiled cell moves); one taken out holding files compiles its regions.
- 2026-12-12 (56.6/56.8 agent): `editLayer` args are `{world, command}`, the command's own `world` must match. Paint of the
  same material keeps the larger weight; another material replaces a column only at a weight at least the old one's;
  erase scales the weight down and clears the material at 0. Smooth reads the composite at the layer (itself
  included) over a 5×5 column kernel (`EDIT_LAYER_SMOOTH_COLUMNS` 2). A mask op on a layer without a mask switches
  one on; its undo takes it away when no mask file is left. A compile after a stroke's stores are saved never
  throws out of the stroke (`LayerCompiler.follow` requeues), so the stroke always has its undo step; a batch whose
  grid write fails puts the grid back, counts it, and stops the runner (`stats.stopped`); the reopen recompiles by keys.
  Splines of a layered world keep no record: a write compiles box(before) ∪ box(after); a spline layer is inserted
  above the base when missing, and adoption adds one when the scenes' splines write the world. Spline sources key as
  `spline:<entity id>`; `staleSplines` is empty for a layered world.
- 2026-12-12 (56.5 agent): until the media tail (56.9) and the spline layer (56.8), a write a layered world's grid would
  take directly is refused `world_grid_compiled` (cells put back), and a structure grid stroke there follows no body;
  a heightmap import into a layered world writes the base layer and the reopen compiles it (its step compares the
  stack, since the compile moves the manifest on).
- 2026-12-12 (56.12 agent): Play's start ring is the ring round the compile's focus (the Scene view's camera): the
  backend does not know where the game's player starts before the game runs, and the editor's camera is where the
  compile began anyway. With no camera it waits for the whole compile. The refusal of `layer` lives in the format
  package (`runtimeEditCommand`), the one apply a running game has.
- 2026-12-12 (56.9 agent): the media tail is carried, not re-filled: a column's fold keeps the media its compiled file
  held where the stack's cell under them did not move (bodies' zones only, so a moved river's liquid is not kept),
  and only columns moved in more than material are followed, in the batch's own write. A cold body (nothing held
  after an open) is read whole once by its first follow. A body's write in a layered world goes on the grid as it is,
  its step folding its columns again; the props row is made with every stack and switched by `setVoxelLayer`.
- 2026-12-12 (56.4 agent): making a world a stack removes splines first, then water bodies (read with no river cells,
  since no spline writes the base any more), then the world grid's fog bodies; keys before the manifest (a cut before
  the manifest leaves an unlayered world and a base folder made again next time). The world's stroke history is
  dropped (its strokes describe the world before the stack); the base's links are counted by inode, not assumed.

- 2026-12-12 (56.11 agent): with no layer (or a generated one) selected, Paint is cell paint into the Hand edits sculpt
  layer (wetness, walls and caves as before); the Hand paint layer takes column paint once selected. A height layer's
  Add / Dig raise / lower a cell (0.5 m, `LAYER_RAISE_STEPS`) at the brush's middle a stroke; a soft rim is half the
  radius. Mask and Erase are the panel's switches, not new tools (Dig erases a mask). `editLayerOf` moved to
  `@thirdlight/voxel` (the editor routes by it too).
- 2026-12-12 (56.11 agent): `moveVoxelLayer {layer, below?}` keeps the base at the bottom and the props row on top and
  compiles only the moved layer's regions (the one layer a move explains; else every layer whose place changed);
  `deleteVoxelLayer` takes manual layers only, never the stack's only sculpt layer, its folder aside in
  `cache/voxel-layer-trash/<process>/` (a later process removes it). A stroke's answer names the layers on above it
  holding anything where it landed (`layers.over`, at the grain they are stored: chunks, tiles, spline boxes); the
  panel reads `GET …/voxels/:world/layers` (stack, pending, ring) each second while compiling and posts its selection
  to `…/layers/select`. The panel shows on Sculpt, Paint, Fill and Select.
- 2026-12-12 (56.11 agent): 56.7 (stamp layer) moves to 56b, as §5 allows: 56a ran long. A stamp into a sculpt layer
  works today; only moving a placed stamp later waits. The demo's raster-paint answer points at 56b's image layers.

- 2026-12-12 (56.14 agent): L11's per-column key lives in each column file's header (`columns/c.<rx>.<rz>.far`, `TLFC`
  v1), not a separate list: the file is the column's build, so the key cannot drift from what it names. The key is a
  digest of the column's region files' bytes (world grid and prop overlay), the structure grids over it and the sea
  mask over it, not `compiled.json`'s L6 key: the far cache is built from the compiled files, so their bytes are the
  content it depends on, and unlayered worlds get keys too. A follow rebuild leaves the column files (its column's
  key then differs, so the next build makes it again); chunks changed while a build ran drop their columns' files
  when it lands. Bricks are taken from the cache in use per level file (same level-file bytes, no node reached by a
  changed column by `farBrickDirty`), nothing taken when over half the columns changed. The columns of a build run on
  the far threads (`column` jobs, `FAR_BAKE_THREADS`), each read by a `FarWorldSource` of its own. Pause and cancel are
  the far bake route's (`{run: false}` now also pauses a whole build; `{cancel: true}` removes its folder and stays
  paused); `fineBakeControl` became `farBakeControl`.
- 2026-12-12 (56.10 agent): a layered world's change whose columns are all queued wrote its revision with no chunk,
  so every batch after it found the far cache stale ("built at revision N") and no far follow ran in 56a; such a change
  now tells the far follow (no chunk gathered) so the batches build on the cache. The far batch rule is the far
  follow's own (`addBatch`, ≥ 256 chunk columns or 10 s, flushed when the compile settles); a command's 250 ms settle
  still stands beside it. Plant runs take every command's step and compile batches in order up to 256 chunk columns
  (a 256 m tile's area), a batch never stopping a run; a command compiled only in part makes the tiles of what it
  wrote now (in 56a it made the whole box's from the ground not yet compiled). The page re-reads an edit's far nodes
  64 at a time nearest the eye.

- 2026-12-12 (56.15 agent): a heightmap layer keeps the image read at the world's columns in its own grids
  (`c.<x>.<z>.vxc`, i32 in 1/4096 m, committed with the layer), not files 'none': the fold runs on worker threads
  that have no image readers, a clone compiles without them, and the grids key the compile as any 2D layer's do. The
  image stays the source: its digest is in the settings and setting the layer again reads it again. A heightmap reads
  no composite round a column (reach 0, was 1: the image's mix is in its grid). A heightmap start writes its compiled
  files with the import's writer (bounded, a tile column at a time) and keys them, rather than queuing a whole-world
  compile; the test proves the fold gives the same cells. A layered import compiles at the world's reopen, as the
  base import did in 56a.

- 2026-12-12 (56.16 agent): the condition table's new column is `DRESSING_ANSWERED_BELOW_TAIL` (voxel), the refused
  list derived from it; the model refuses a rule naming one (`biome_condition_refused`, the path names it). `setBiome`
  refuses a material id no terrain or construction material holds (`reference_missing`; a liquid or gas is no ground)
  only when the biome newly names it, so a biome left naming a deleted material is still edited; Problems lists it
  (`biome_material_missing`). `deleteBiome` is never refused: a layer naming a gone biome passes there (56.17). A biome
  is an editor-side resource (`unaddressed: 'editor'`: no address, never shipped). Depth 0.5–16 m in whole cells,
  default 1; colour lower-case `#rrggbb`. Its kind icon reuses the retired terrain object's picture (a grass block).

- 2026-12-12 (56.17 agent): the blend's distance is per 1 m sample to the nearest sample of another biome, minus half
  a sample (the border between their centres), with no further smoothing; the search stops where a sample's cells
  would lie past the kind's source reach (`blendColumns`, 24 columns at 12 m), so a biome paint moves no column
  farther than the dirty reach (tested). A column takes the other biome where `valueNoise01` at `jitterM` scale is
  under `0.5 · (1 − d / widthM)`. The mask's dither reads the column hash's high bits, the rules' threshold its low
  ones. Every column's choice is made before any paint lands, so a `materialEdge` rule reads the ground below only.
  The fold reads the biomes as the project holds them (`content.biomes`, by id); an id whose biome is gone passes.
  Keys: each biome a region's grid files in reach list in their headers (`columnGridDistinct`, header only; "many":
  the whole table) is a keyed resource by the digest of what the fold reads of it, so a `setBiome` (edit, delete,
  undo) queues exactly the open worlds' regions whose keys moved (`LayerCompiler.biomesChanged`, from the backend's
  change hook) and drops the selected layer's cache there; it never compiles inside the command.

- 2026-12-12 (56.18 agent): a biome map's sample takes the pixel under its centre (nearest, no mix: a mix of two
  colours names no biome); a colour off the table takes the nearest row within `tolerance` (RGB distance, default 32),
  else no biome. No biome blends at borders as a biome does, so the map's edge and an unmatched block break into
  patches over the blend's width. A layers start with a biome map writes its compiled files with the heightmap's
  writer but no keys: the world opened compiles the biomes' ground (nearest first). `importBiomeMap` is a step of the
  project's line like `importHeightmap` (its grids kept aside), not a world stroke. `addVoxelLayer` takes an empty
  biome layer and `setVoxelLayer {biomes}` adds table entries, so a brush can paint a biome no map named.
- 2026-12-12 (56.19 agent): the biome brush writes a 1 m sample where the dab covers at least half of its cells (no
  ids below 1: it paints, never clears; clearing is the layer's mask). A patch narrower than about twice the blend
  width (12 m) mixes with the biome round it and shows in part (a 3 m dab left its middle turf): the blend, not the
  brush. The Rules rail reads the biome for a held point only (each read folds a chunk column on the backend), from
  `GET …/voxels/<world>/layers/biome?x&z[&layer]` (world cells); the editor adds a missing biome by `setVoxelLayer`
  before the stroke (two undo steps).

- 2026-12-12 (56.20 agent): the speed bench ran on a 1 km world, not 10 km: the open compile ran at 13.5 columns a
  second, so a 10 km world's first compile alone was ~8.4 h. The target is missed (ring 42–47 s); the cause, batches
  waiting behind the far follow's rebuild in the world's queue, is noted for after rather than fixed in a bench item.

- 2026-12-12 (56.20 agent): 56.7 (stamp layer) moved to the roadmap's noted for after rather than started: its
  placements need stamp shapes on the fold threads, new ops with undo and keys and an editor gesture, well over the
  two hours left for it; a stamp into a sculpt layer works and stays where it landed.

## Progress

| Item | State |
|---|---|
| 56.0 | done — measured (Results 56.0): fold 11–24 ms a column, batch write ~0.1 s, ground ring in ~1.5–4 s; misses are followers (far ≥ 4.9 s a call, a dressed tile 30–47 s, water re-fill 11 s); G42 peak 8.6 GB; suggests N 16, ring-first batches, cache 1 GiB; bench `layer-costs`, 32bcb460 |
| 56.1 | done — formats L1–L9: manifest `layers`/`nextLayer`, sculpt cells + dug stores, `TLVC` v1, keys, command v8, `editLayer` v1, undo v3; spec §3.12; 27 unit tests, 3442024a |
| 56.2 | done — the evaluator in `layers/`: kind table with both reaches, chunk-column fold with its ring, column writer, masks, one column hash; 14 unit tests, 918b09c0 |
| 56.3 | done — compile runner (`voxel-layer-runner.ts`, fold jobs on the far threads, `FocusQueue` in shared with the far recolour on it, keys, links, cache, focus route + Scene view hint); 11 unit tests, 4b87470a |
| 56.4 | done — `adoptWorld` / `VoxelWorlds.layers.adopt`: base linked to `grid-0/`, splines, water and fog taken out of it by their removal paths, keys written, records gone, misfits to Problems; 1 unit test over HTTP, 04dcafb5 |
| 56.5 | done — strokes land on sculpt layers (view under `applyEdit`, cells/dug stores, two undo records, compile after), Hand edits layers with the stack, `addVoxelLayer` (adopts first), base-layer imports, direct grid writes refused `world_grid_compiled`; 3 unit tests, 1e16914e |
| 56.6 | done — `editLayer` on height and paint layers (raise, lower, smooth, flatten, paint, erase, mask) into TLVC grids, undo kind 3 tiles, compile following; a compile whose write fails keeps the stroke's undo step and requeues; 6 unit tests, 827dc48b |
| 56.8 | done — spline layer folded over the composite below; layered worlds keep no TLVO record or misfit, compile box(before)∪box(after); adopted spline worlds take strokes; 1 unit test over HTTP + 1 fold test, 827dc48b |
| 56.9 | done — media tail: folds carry bodies' media, bodies followed round the moved columns in the batch's write, paints skip them; body writes in layered worlds; props row + `setVoxelLayer`; overlay plant write bounded; Problems for floating props not built; 3 unit tests, d0ee662a6 |
| 56.12 | done — export settles the compile before the far field, ships its compiled regions and no stack file (same bytes as the voxels without layers); Play waits for the ring round the Scene view's camera ("compiling layers: N regions"); a running game refuses a stroke naming a layer; bdb7a5cf1 |
| 56.11 | done — Layers panel (`world-layers.tsx`, `session/voxel-layers.ts`): list, add, rename, drag/step move, on/off, delete, select as target, mask/erase, progress; `moveVoxelLayer`, `deleteVoxelLayer`, strokes routed, `over` on the status line; 9 unit tests + 1 HTTP; look unverified, 8848ac300 |
| 56.13 | done — design page §2 bullet + §6 row 9, manual `layers.md` (new) with `edits.md`, `splines.md`, `creating.md`, `world-editor.md`, index; demo answer `docs/requests/demo-2026-12-12.md`; docs check green, 4f06db130 |
| 56.7 | moved to noted for after (roadmap): scoped at more than 2 h (placement records, a stamp fold with shapes on the fold threads, ops, undo, keys, editor); a stamp into a sculpt layer works, moving it later waits |
| 56.14 | done — bounded far build (`voxel-far-build.ts`): columns written as made under content keys (`columns/`, format 7), levels a file group at a time, bricks as they land; keyed rebuild and resume; pause/cancel on the far bake route; 2 new unit tests; f76e543d6 |
| 56.10 | done — followers by batch nearest first: far follow in its own batches (256 columns/10 s/settle), queued-only changes no longer leave it stale; plant tiles a bounded run per batches; page far re-read 64 nodes a slice nearest the eye; 3 new tests; 3b4801f6b |
| 56.15 | done — heightmap layer (image read once into `HEIGHTMAP_GRID` grids, folded as the import writes); `importHeightmap` sets one in a layered world (undo by its kept files); a heightmap start makes a stack keyed current; 2 HTTP tests (cells equal today's import, recompiled under a surviving dig, undo); d72eecf3f |
| 56.16 | done — biome resource (format 1, canonical field by field, refused conditions by name, ground-material check, Problems `biome_material_missing`); Biome card with the Scatter card's condition rows (refused ones left out); Create, rename, delete; 3 HTTP + 9 unit tests; 7c5d6fccd |
| 56.17 | done — biome layer folded (`biome-fold.ts`: blend within the source reach, rule choice on the composite below, depth, mask); workspace jobs read `content.biomes`; keys list the biomes grid headers hold, a `setBiome` requeues only those regions; 7 voxel + 1 workspace tests; de1daf7a9 |
| 56.18 | done — `createVoxelWorld {start: layers}` (heightmap + biome map in one import), `importBiomeMap` (colour table, tolerance, placement from the heightmap), the colour report; the Import heightmap… form's biome map and colour table (look unverified); 2 HTTP + 1 session tests; 1bff6d37f |
| 56.19 | done — biome brush (`editLayer` op `biome`, picker in the Layers panel, table entry added first), probe route `GET …/layers/biome` and the Rules rail's Biome here (look unverified); 2 HTTP + 2 session tests; d48c9a5a0 |
| 56.20 | done — bench `layer-costs speed`, 1 km; fixed: far rebuild off the world's queue on linked files, folds pipelined; rule change → ring 4.0 s (was 42–47, target 5 s met), ground 37 s (was 13–14 min), far ~4 min; far build landing's catch-up moved to the follow after the run (unmeasured); 3 tests; 2e2aee27e, 5768a452f, e7ed5e501 |
| 56.21 | done — manual `biomes.md` (new), `creating.md` (one import), `streaming.md` (far follow after a layer change, measured), `layers.md` biome row, index; answers `temporal-2026-12-12.md` (G42, layers) and `demo-2026-12-12.md` (raster paint = biome map); docs check green; ff97c3f0d |

## Results

(56.0 writes its "measured / decision" table here; each item its numbers and what is unverified.)

### 56.0 — measured / decision (2026-12-12)

**Opening.** three.js: pinned 0.187.0, `npm view three` newest 0.187.0: nothing to assess, no update. `df -h /`: 33 G
free (65 %) before, 33 G free (65 %) after (bench data deleted). Host: 16 threads, load 4–13 during the runs (shared
box: a baseline). Bench: `node tools/voxel-bench/run.mjs layer-costs fold|batch|project|http` (`layer-costs-cli.ts`,
`layer-costs.ts`), each run in a capped scope (`systemd-run --scope -p MemoryMax=6G…10G`). No evaluator exists yet:
the fold is timed as the steps it is made of, on real chunks (head of `layer-costs.ts`). Single thread unless said.

**Worlds.** *Demo*: a copy of `echo-watershed-survey` (the demo repo only read): 774 files, 400 region columns, 120 MB,
a region column 301 KB mean (max 650 KB), `world.json` 29 KB / 774 names, open (every file hashed) 0.22 s. *10 km*:
`far-world --size-km 10` (10.24 km, 105 km², generated mountains, seed 97): 4,843 files, 1,600 region columns,
1,003 MB, a region column 627 KB mean / 1.03 MB max, `world.json` 104 KB / 4,843 names, open 1.6–1.8 s; written in
904 s on 4 threads. Deleted at the end (see the decision log).

**(a) Fold of one chunk column, no cache** (16 × 16 m, its surface band: 6 chunks median on the demo, 8 on the 10 km
world, p90 13; 64 columns at the heaviest region; ms median / p90, demo | 10 km):

| Step or kind | demo | 10 km |
|---|---|---|
| composite below + ring read into a box (decode) | 4.1 / 5.3 | 6.0 / 11.8 |
| top-surface table | 1.0 / 1.3 | 1.5 / 2.4 |
| height write / paint write | 0.1 / 0.4 | 0.1 / 0.1 |
| sculpt fold (two dense stores, upper bound) | 1.2 / 1.9 | 1.9 / 3.8 |
| heightmap column write (`fillShapeAt`) | 0.7 / 1.2 | 0.9 / 1.5 |
| per-point fields with distances, 1,024 columns (`surfaceFieldsOf`) | 2.6 / 4.2 | 1.9 / 4.1 |
| three rules' `dressingShare` | < 0.5 | < 0.5 |
| border blend (1 m grid, 12-cell smoothing, value noise) | 0.1 / 0.2 | 0.1 / 0.1 |
| encode the column's chunks (codec + zstd) | 0.9 / 1.4 | 1.5 / 2.3 |
| region file first load (a whole stacked file, decoded) | 147 a file | 110 a file |
| kind `base` / `sculpt` / `height` / `paint` | 4.1 / 5.4 / 5.2 / 5.3 | 6.0 / 8.5 / 7.6 / 7.6 |
| kind `heightmap` / `biome` | 0.7 / 8.1 | 0.9 / 9.9 |
| import stack (heightmap + biome + encode) | 5.8 / 8.2 | 6.3 / 8.7 |
| hand stack (base + sculpt + height + paint + encode) | 7.7 / 10.0 | 11.6 / 20.6 |
| every kind in one fold | 11.4 / 14.6 | 14.5 / 24.1 |

**(b) One batch's staged write** (top cell of each column given another material; touched region files and
`world.json` in one staged write with its fsyncs; 10 km, demo in brackets): 1 column: 3 chunks, encode 12 ms,
commit 12 ms. 16: 39–53 chunks, 1 file (0.6 MB), encode 28–53 ms, commit 8–10 ms [37 chunks, 33, 12]. 64: 154–171
chunks, 1 file, encode 86–91 ms, commit 8–9 ms [132, 81, 7]. 256: 860–878 chunks, 5 files (1.8 MB), encode 425–573 ms,
commit 11–23 ms [385, 3 files, 298, 13]. `world.json` alone as a staged write: 3 ms (104 KB; demo 2.8 ms). The batch's
first region loads (cold): 1.3–2.9 s; 0.3 ms once resident.

**(c) One far-follow batch** (`rebuildFarCache` of the batch's chunks on a hard-linked copy of the 10 km far cache):
1 column 4.9 s (8 nodes, 20 level files, 64 bricks rebaked in 4.5 s); 16: 5.4 s (12, 20, 78 bricks 5.1 s); 64: 7.9 s
(25, 23, 133 bricks 7.5 s); 256: 16.0 s (79, 30, 304 bricks 14.5 s). Over HTTP the far route answered 10.4 s after a
64 m stroke's answer (10 km), 2.0–9.1 s on the demo. Coalescing: one call dedupes the ancestors of all its chunks per
level and rewrites each touched level and brick file once, so one call a batch coalesces its coarse levels; ~90 % of
a call is the brick rebake, with a floor of ~4.5 s a call whatever its size. **G42**: the full far build of the 10 km
world took 2,034 s on 4 threads, scope peak **8,637 MB** (cgroup `memory.peak`, page cache included): ~5.2 GB at the
end of the column pass, the rest in the brick bake; cache 531 MB.

**(d) Plant tiles and overlay** (demo over HTTP, a real backend: a 64 m square painted with the dressed forest floor
at (1408, 3712), one 256 m tile, 530,038 plants): the stroke answered in 25.5–35.8 s and its tile landed 32.8–47.2 s
after the answer; its undo 19.8–36.7 s and 33.7–43.7 s. The same stroke on the 10 km world (no plants, no bodies):
1.2 s, undo 0.17 s. A CPU profile of the demo backend's thread (stroke + undo, 114 s sampled, 44 s idle): the water
body re-fill after the stroke 22 s (`waterReports` → `regenerateBody` / `levelFill`), the prop overlay placing the
tile's plants 19–27 s (`placementOf`, `propPlacements`, `writePropChanges`), the plant lists 6 s. Backend RSS peak
2.6 GB (demo), 0.47 GB (10 km).

**(e) The page's re-derive** (Node, world rules, every chunk the batch's change reaches through the apron): 16
columns 96 chunks in 1.0 s (demo 75, 0.9 s); 64 columns 234 chunks in 2.5 s (demo 203, 2.1 s); 256 columns 1,123 chunks
in 12.8 s; 9–11 ms a chunk. The page derives on up to 4 workers (`defaultVoxelWorkers`): about 0.6 s for 64 columns.
The page's far re-read is browser-only: unverified.

**Cache bytes a region** (a cache below a layer holds the compiled region's bytes): 301 KB mean on the demo, 627 KB
mean / 1.03 MB max on the 10 km mountains; one layer cached over the whole 10 km world ≈ 1.0 GB (Temporal's ground,
1.39 GB over 1,600 region columns, ≈ 0.87 MB).

**56.0 decision input** (the lead decides; §3d–§3e not edited). The 64 m ring is 64–81 chunk columns. Its compile:
fold at the every-kind p90, 24 ms × 81 ≈ 1.9 s on one thread, ≈ 0.5 s on the four far worker threads; staged write
≈ 0.1 s; the page's derive ≈ 0.6 s on its four workers; the cold region loads 1.3–2.9 s, the largest item (whole
stacked files at 110–150 ms each: a compile should read them on the workers, or ranges of them). So **ground meshes
meet the 5 s target** (≈ 1.5–4 s). **What misses is the followers**: a far rebuild costs ≥ 4.9 s a call, so the far
follow must not run per compile batch (gather per region or per several seconds; a world-wide change is cheaper as
the per-column rebuild of 56.14: 1,600 regions × 16 s ≈ 7 h on one thread against 34 min for a whole build on four);
one dressed tile's plants and overlay take 30–47 s and a lake's re-fill 11 s a step, both on the backend's thread and
both inside or right after the answer today, so near plants and water show tens of seconds after the ground unless
56.9 (media tail) and 56.10 (followers) take them off the command and split them. Suggested numbers: **in-command N
= 16 chunk columns** (fold ≈ 0.4 s at p90 + write 0.06 s + cold loads ≤ 0.6 s; 64 would pass 1.5 s on the command's
thread), with the media tail and plants never inside the command; **batch = the camera ring first (≤ 81 columns,
≈ 0.5 s on four threads), then 64 columns or 250 ms** (a batch's fixed write cost is ~13 ms, so size is set by
latency, not overhead); **far follow its own batch** (≥ 256 columns or ≥ 10 s gathered); **`LAYER_CACHE_BUDGET_BYTES`
= 1 GiB** a world (the whole 10 km world's one layer). A deep fold is not slow (each kind adds 0.1–4 ms to a 4–6 ms
read), so "the nearest cached layer under it" and several kept layers are not needed. `world.json`'s listing costs
3 ms at 4,843 names: no `files.json`.

### 56.1 — formats (2026-12-12)

Built as spec §3.12: `@thirdlight/voxel` `layers/` (`layer-format.ts` kinds, channel forms, `LAYER_DUG_VALUE`,
`LAYER_HEIGHT_STEPS`, `LAYER_CACHE_BUDGET_BYTES`; `column-grid.ts` `TLVC` v1; `sculpt-stores.ts`; `layer-key.ts`;
`edit-layer.ts`), stroke command v8, undo record v3; workspace `voxel-world-layers.ts` (L1 parse and bytes, the
stroke refusals) and `voxel-layer-files.ts` (sculpt stores, column grid files, `compiled.json`, cache keys). Unit
tests: `layers/layer-formats.test.ts` (18: round trips byte for byte, canonical bytes in any order, a uniform region a
table with no data, each refusal named, undo v2 read and v3 tiles) and `voxel-world-layers.test.ts` (9, real files and
a real `VoxelWorlds`: a manifest with a stack byte for byte and one without as before, stack refusals, both sculpt
stores in any write order, a foreign dug value and a cell in both refused on write and on read, zstd column grids, a
listed missing file as damage, keys, `layer_not_manual` / `layer_wrong_kind` / `layer_not_found` /
`layer_not_built` with `grid-0/` unchanged). Nothing visual; nothing unverified.

### 56.2 — the evaluator (2026-12-12)

`@thirdlight/voxel` `layers/`: `kinds.ts` (`LAYER_KIND_TABLE`, a row a kind: form, composite and source reach as
functions of the settings, brush ops, what it dirties, folded or not; `dirtyReach`), `fold.ts` (`foldLayers` over a
box, `foldChunkColumn` over a chunk column and its ring, `foldRing`, `columnReader` over `TLVC` tiles),
`column-writer.ts` (`moveColumnTop`, `paintColumnTop` on the top from `surfaceTopDown`), `height-dabs.ts` (§3b (b)'s
flatten and raise on a sample), `column-hash.ts` (`layerWorldSeed`, `layerColumnHash`). Unit tests
`layers/fold.test.ts` (14, built columns, counts and bytes): sculpt written and dug cells; lowering from the old top
with a cut cell; a target inside a cave leaves the cave floor the top; raising over water and stopping under a prop;
the overhang (height and paint act on it, the ground below unchanged); flatten/raise combination and a whole flatten
over two grounds; a half mask; paint depth and roles; two orders two winners (paint/paint and sculpt/paint); two chunk
columns either side of a border, folded alone in either order, equal one fold over both; two half-weight paints keep
about a quarter of columns in common (independent hashes); the kind table and dirty reach. Nothing visual; the
heightmap, biome, stamp and spline kinds have rows but no fold until their items.

### 56.3 — the compile runner (2026-12-12)

`@thirdlight/shared` `focus-queue.ts` (`FocusQueue`: Chebyshev rings around a focus, nearest first, re-bucketed when
the focus moves a ring); `three-adapter` `FarRecolourQueue` ported onto it (its test unchanged and green). Workspace:
`voxel-layer-keys.ts` (dirty columns from boxes grown by `dirtyReach`, region column keys from the layers and source
digests), `voxel-layer-column.ts` (the fold job of one chunk column over range reads of the region files, and the
cache job of one region), `voxel-layer-runner.ts` (`LayerCompiler`: in-command up to 16 columns, batches ring 4 first
then 64 columns or 250 ms, one staged write a batch, `compiled.json` once a region has no column outstanding, hard
links for regions whose only source is the base, recompile at open by key mismatch, the selected layer's cache
region by region under the 1 GiB budget, least recently used dropped), `voxel-world-layer-ops.ts` (`VoxelWorlds.layers`:
`change`, `focus`, `select`, `settled`; the `compileLayers` feed op with the far follow). Backend: the fold and cache
jobs on the far cache worker threads (`LayerThreads`, `FAR_BAKE_THREADS`), `POST …/voxels/:world/layers/focus`, and
the Scene view posting the camera's column after each chunk column's move. Unit tests: `focus-queue.test.ts` (3: the
first 81 of 169 items are ring ≤ 4; a moved focus re-orders the rest; no-focus order), `voxel-layer-runner.test.ts`
(7, real files, a 20 × 4 chunk-column world over two regions: a box dirties exactly its columns; an in-command change
of one column writes 1 chunk; the first batch's 36 columns all lie within ring 4 of the focus and after a focus move
the next 20 within ring 4 of the new one, later batches ≤ 64; a compile cut after its first batch finishes at reopen
(512 columns) and a third open compiles none; every compiled file equals an uncached fold; untouched regions are links
(same inode); a cache hit evaluates only the layer above (8 evaluations for 8 columns) and equals the uncached fold;
a change below drops its cached region; the budget drops the least recently used region; columns in flight 1 and
cells held 32,768 in this thread), `layer-compile-threads.test.ts` (1, real worker threads: the same `grid-0/` bytes
and `compiled.json` as in this thread, jobs in flight = `FAR_BAKE_THREADS`, the cache made there). Unverified: the
Scene view's focus post in a browser (typed and built only); the route has no HTTP test. Plant tiles are not remade by
a batch (56.10's followers); a stack holding an `on` stamp, spline, heightmap or biome layer is refused
`LayerKindNotBuilt` until their items.

### 56.4 — base layer and existing worlds (2026-12-12)

Workspace `voxel-layer-adopt.ts` (`adoptWorld`), reached as `VoxelWorlds.layers.adopt(projectId, world)` in the
world's queue (the first layer op will call it): the world grid's files hard-linked into `layers/0/` (a copy where a
link is refused), the splines' records put back, the water bodies cleared with their banks and the world grid's fog
bodies cleared, each by its own removal function writing into the base's files only; `compiled.json` keys written for
every compiled file, then the manifest names the stack `[base, spline]` (the spline layer only when splines wrote);
the spline records deleted, the world's stroke history dropped; misfits (cells a spline wrote that were changed since)
answered and recorded in Problems (`layer_base_misfits`, one line a world). Unit test
`tests/integration/voxel-world/voxel-layer-base.test.ts` (1, real backend over HTTP, a road with a cell painted on it,
a lake in a pit, a fog body, a field in a region of its own): `grid-0/` byte for byte unchanged; the base equals, cell
for cell, what deleting the road, lake and fog through their commands gives (11,383 cells taken out); the untouched
region's base file is a link (same inode), the 4 rewritten ones are not; every compiled file keyed and the open
compiles 0 columns; the record gone; the painted cell kept in the base and named (1 misfit) in Problems; a second
call refused `layers_exist`. Unverified / not yet possible: "a road moved afterwards gives the base ground back"
needs the spline layer's fold (56.8): until then the runner refuses a stack with an `on` spline layer, and a compile
of a region with a body would leave the body out until the media tail (56.9); no command calls `adopt` yet (56.5,
56.11). The sea and structure-grid fog are left as they are.

### 56.5 — sculpt layers and the one writer (2026-12-12)

Workspace `voxel-layer-strokes.ts` (`LayerStrokes`, as `VoxelWorlds.layers.strokes`): a stroke into a layered world folds
the layers up to and with its sculpt layer over the chunks the command can touch (`foldLayerView` in
`voxel-layer-column.ts`), applies it with the same `applyEdit` (all kinds, the water table's preview read and filled on
the view, the kit test scene), writes each changed cell into the layer's cells store or dug store (cleared from the
other), saves the stores with the manifest in one staged write (`VoxelWorlds.save` takes layer stores' saves), then
`LayerCompiler.change` from the layer up; the step holds two undo records (`HistoryEntry.layer`). `addVoxelLayer`
(command op, a stroke of the world) adopts an unlayered world first, inserts a manual layer under `below` or the props
row, writes the stack and re-keys `compiled.json` (`LayerCompiler.rekey`, no compile); its undo and redo set the
stack back (`HistoryEntry.stack`). `adoptWorld` makes the Hand edits sculpt and paint layers. `importHeightmap` of a
layered world writes the base layer's files, the compile following at the world's reopen; its steps check the stack,
not the manifest's hash. Every other `grid-0/` writer of a layered world (`writeWater`, `writeFog`, `writeSplines` /
`rewriteSplines`, a structure grid stroke's body follows) is refused `world_grid_compiled` with its cells put back;
structure commands write structure grids only (no world-grid ground writes found). Unit tests:
`tests/integration/voxel-world/voxel-layer-sculpt.test.ts` (2, real backend over HTTP: a 300-cell dig into Hand edits
under a 3-cell raise is 300 dug cells and no written ones, the base unchanged, the compiled pit only where the raise
does not cover (150 cells refilled); `layer_not_manual` / `layer_wrong_kind`; undo and redo give both stores and
`grid-0/` back byte for byte; a water body in the pit refused `world_grid_compiled` with `grid-0/` unchanged; a
40-column paint queued and written in batches, the next stroke answered; a water-table shaft seeps into the layer and
the grid; the kit scene lands in Hand edits; a heightmap import writes the base, the compile follows, its undo gives
the base and grid back), `voxel-world-layers.test.ts` (+1: `addVoxelLayer` adopts, places, undoes and redoes with ids
kept and nothing compiled, also after a reopen). Not built: the media tail (56.9), so bodies are not rewritten by a
layered compile and a body change in a layered world is refused; spline writes wait for 56.8 (a world adopted with
splines holds an `on` spline layer, so its strokes are refused `layer_not_built` until then); the editor's layer
target (56.11) and the status line for a hidden stroke. Nothing visual; nothing unverified beyond those.

### 56.6 — height and paint layers, masks, `editLayer` (2026-12-12)

Voxel `layers/column-dabs.ts` (`dabCoverage`, `editLayerForm`, `applyColumnOp`, `EDIT_LAYER_SMOOTH_COLUMNS`): dab
coverage per column (whole inside radius − rim, falling to 0 at the radius), and each op on a TLVC tile. Workspace
`voxel-layer-column-strokes.ts` (`LayerColumnStrokes`, as `VoxelWorlds.layers.columns`): `editLayer` (command op,
one path for browser and MCP) reads the layer's region grids, writes changed tiles, saves the grid files with the
manifest in one staged write, keeps undo kind 3 tiles (`HistoryEntry.columns`), then the compile follows (in command
up to 16 columns, else queued). Refusals: `layer_not_manual`, `layer_wrong_kind`, `layer_not_built`, `no_change`.
The 56.5 gap: `LayerCompiler.follow` replaces `change` after a save (sculpt, column and spline strokes) and never
throws; a failed batch write rolls the grid back, requeues and stops the runner. Unit tests
`packages/workspace/src/voxel-layer-columns.test.ts` (6, real files): paint follows a raised hill, flatten holds over
a dug and a piled base; a half mask keeps 211 of 448 painted columns; swapping two paint layers swaps the winner;
smooth evens a step, undo/redo byte for byte; a radius-330 stroke (over 341 chunks of columns) is queued, not
refused, and settles; refusals; a failed compile write keeps the undo step and a fresh open compiles it. Not built:
the editor's brush target (56.11), so nothing seen in the browser (unverified).

### 56.8 — splines on the stack (2026-12-12)

The spline kind is folded (`foldSpline` in `layers/fold.ts`): each spline's delta is computed over the composite
below, as `rewriteInWorld` does over a world. Spline definitions enter the column tasks, the stroke view and the
region keys. Workspace `voxel-layer-splines.ts` (`LayerSplines`): a spline write on a layered world compiles the
union of the old and new boxes and keeps no TLVO record; its undo and redo recompile those boxes. An unlayered world
keeps today's path. A world adopted with splines now compiles and takes strokes. Unit tests: `fold.test.ts` (+1, the
fold equals `rewriteInWorld` for two crossing roads), `voxel-layer-base.test.ts` (+1 over HTTP: moving the road gives
the old strip back as the base, 0 cells differ; a hand paint over the road survives; no `.tlvo`; undo brings the road
back). Not built: water and fog bodies along a moved road are not re-filled (media tail, 56.9; a lake's bank beside
the old road keeps its wet cells).

### 56.9 — props row and the media tail (2026-12-12)

Workspace `voxel-layer-media.ts`: `mediaZonesOf` (each water body's reach square up to its bank's top, each
world-lattice fog body's box), `carryMedia` (in the column fold, `foldLayerColumn`'s `media`: a compiled cell's body
liquid or fog gas kept where the stack's cell is air, a bank's wetness where the stack's cell is the same shape and
role, dry), `followMediaTail` (`WaterBodies.follow` round the moved columns, then `followFog`). `LayerCompiler.write`
runs the tail after a batch's chunks are decoded and before its staged write, over the columns whose cells moved in
more than material (`mediaBox`): the tail's chunks go out in the same write and answer (no batch lands a body's
chunks without its media); a material-only batch writes no body (`tailSkipped`). A compile's answer names the sea's
rows of the columns it flipped. `WaterBodies.follow` reads a body's bank only beside what the follow moved (it read
the whole shore before) and counts the columns its fill reads. `writeWater` / `writeFog` in a layered world are
written over the compiled grid (the 56.5 refusal lifted for them; their entry `media`): queued or in-flight columns
there are folded again, and a step of one folds all its columns again (`LayerCompiler.mediaWritten`). The props row
is made with every stack (`propsRowEntry`, last); `setVoxelLayer { layer, on?, name? }` (one undo step; a switched
layer holding files, or the spline layer, compiles its regions; the base stays on); with the props row off the
world's `info` lists no overlay, so the editor draws none; the export still ships it flattened (unchanged path).
Overlay: `propChangePlan` (voxel-props.ts) places the changed plants and only the unchanged plants whose stamp can
reach a dirty chunk (whole as before when a grid's place or a plant model changed, or a plant stands in a grid), and
`writePropChanges` reads the world's manifest, not its `info` (which ran each body's fill check). Unit tests:
`voxel-layer-media.test.ts` (1, real files, a lake in a pit and a fog body, a stack with Hills): a 2-cell raise under
the west shore leaves no hole, the fill read 883 columns at most (the moved chunk column inside the reach and the
seed's), under the lake's 1,024, never whole; a channel lowered by the east shore fills under the level; a dig under
the fog takes its gas inside its box; a world-wide paint in batches writes no body (`tailRuns` unchanged), lake and
gas unchanged; a world-wide 1-cell raise in batches: every landed batch's files hold the lake's top row (512 cells)
and no hole, no body written whole; a pond made in the layered world is written, kept through a paint, undone.
`voxel-props-plan.test.ts` (1: 4,096 plants, 4 changed: the same chunks and cells as the whole comparison, under
512 plants placed; nothing changed places none). `voxel-world-layers.test.ts` (+ `setVoxelLayer`: props row off,
rename, base refused, `no_change`, undo). Updated: the sculpt test's pond is now written (was refused). Not built:
Problems naming hand-placed props left floating or buried by a change below; the overlay and the lake re-fill still
run on the backend's thread (bounded to the box, not moved to a worker); a structure-grid stroke in a layered world
still follows no body. Nothing visual verified (the editor's props-row toggle needs its panel, 56.11).

### 56.12 — export and Play (2026-12-12)

`VoxelWorlds.shippedFiles` awaits the world's compile (`layers.settled`; each batch's media tail is in its write)
before the far gather settles, so an export ships the compiled result with the far field following it; the shipped
list is the manifest's regions, flattened overlay, grids and far cache as before (no layer file, cache or
`compiled.json` is listed, and the shipped world names no layers). Play: a stage `layers` between `closure` and
`publish` (`layerStartRing`, play-routes.ts) names the regions still compiling ("compiling layers: N regions" in the
start's progress) and waits for `VoxelWorldLayers.startRingReady` per world: `LayerCompiler.ringSettled` resolves
once no column within the start ring (4 columns each way) of the compile's focus waits or is in flight (woken after
each batch); with no focus it waits for the whole compile. A running game applies its commands through
`runtimeEditCommand` (voxel), which refuses a `layer` on any grid (`grid` ≠ 0 with a `layer` was already refused by
the format). Unit tests: `voxel-layer-export.test.ts` (2, HTTP, two projects): a world-wide paint queued in batches
(80 columns), the 20 columns of the ring round the camera painted once `startRingReady` answers; Play's locator serves
a compiled region and refuses `layers/…` and `compiled.json`; a dig in batches pending when the export is asked: the
export holds every compiled region's bytes and none of the layer files', the compile cache's or the keys', no such
name in the output; the same cells written plainly into a world without layers ship the same region names, digests
and lengths. `layer-formats.test.ts` (+1: `runtimeEditCommand`), `play-start.test.ts` (the `layers` stage and its
words). Not tested: a Play edit reaching no layer file is shown only by the path (the run-time apply writes the game's
memory; Play's locator serves no layer path), no Play started in a browser; Play's start ring is the Scene view's
camera, not the player's spawn.

### 56.11 — the Layers panel (2026-12-12)

Workspace: `moveVoxelLayer` and `deleteVoxelLayer` (`LayerStrokes.move` / `remove`, one undo step each through the
stack step; `toStack` compiles layers that move or come back, moving a deleted layer's folder aside or back with the
stack written), `layersOver` (`voxel-layer-over.ts`, the answer's `layers.over`), `VoxelWorldLayers.stack`; backend
`GET …/voxels/:world/layers` and `POST …/layers/select`. Editor: `session/voxel-layers.ts` (rows, each control's
command, `brushLayerTarget`, `layerStrokeRequest`: a brush stroke as a voxel stroke naming its sculpt layer or as an
`editLayer` column stroke, the status words), `ui/editmode/world-layers.tsx` (the panel), `useVoxelBrush` (strokes,
fills and pastes sent to the target; the panel's commands and reads). Unit tests: `voxel-layer-ops.test.ts` (2, real
files: two painted layers swap their winner on a move and back on undo/redo, a delete shows the lower paint and its
undo puts the folder back byte for byte, every refusal by code, `over` named and not named, the panel's read),
`voxel-layers.test.ts` (6: rows, each control's arguments, the routing of every rail and kind, each converted stroke
read by `canonicalEditLayer` / `canonicalEditCommand`, the words), `voxel-layer-sculpt.test.ts` (+1 over HTTP: the
route's stack and progress, select, 401 and 400, a move and a delete undone; the dig's answer names Hills over it).
**Unverified**: the panel in a browser (drag, rename, the status line); nothing looked at.

### 56.13 — docs (2026-12-12)

Design page: the layer stack in §2 and §6 row 9. Manual: `features/voxel/layers.md` (kinds, masks, the panel, `over`,
progress, the ops, game and export, files), with the stack named in `edits.md`, `splines.md`, `creating.md`,
`world-editor.md` and the index. The demo's answer: `docs/requests/demo-2026-12-12.md` (paint layers now, raster 56b).

### 56.14 — a bounded far build and keyed rebuilds (2026-12-12)

Workspace `voxel-far-build.ts` (`buildFarCache`, `buildFarCacheInto`, `farColumnKeys`, the `TLFC` column file,
`farBuildStop` / `stopFarBuild`, `forgetFarColumns`, `inThreadFarColumns`, `yieldingFarRunner`); `voxel-far-cache.ts`
keeps the readers and the edit rebuild; far cache format 7 (spec §3.13, register). The full build writes each region
column's nodes and channels to `columns/` as they land (one column held in this thread), the levels up to the column
level a level-file group at a time from those files, the levels above from the files written, the bricks file by file
as they land (the old build held every node of every level, then every baked brick of a level). A build into a
folder a cut build left keeps its column files whose keys match and its bricks files once its levels were written
from the same columns; a build beside the cache in use takes its matching column files (hard links) and the bricks
of unchanged level files no changed column reaches. Backend: the columns on the far threads (`column` jobs), the
build's stop flag in shared memory, `VoxelWorlds.farBakeControl` (pause, resume, cancel) and the route's
`{cancel: true}`; a far read while building names the columns written and a pause. Bytes: a scratch comparison of a
world with hills, a lake, gas, a turned structure grid and a sea (5 region columns, a level above the column
level) gave every level, bricks, liquid and gas file byte for byte as the build before this item (not kept as a
test). Unit tests `voxel-far-build.test.ts` (2, real files, 12 region columns): the column pass held exactly the
largest column's nodes and the levels one group's, both under the world's; a build stopped after 3 columns threw
`FarBuildStopped` with 3 column files written, the next built 9 and kept 3, equal to an unstopped build; one column's
region file changed: 1 built, 11 taken, bricks taken and fewer baked, equal to a build from nothing (column files
included); through `VoxelWorlds`: a cancel left no `.building` folder or cache, reads named "0 region columns written;
paused" until resumed, then 12 built; a dig whose far follow never ran, read by a fresh `VoxelWorlds` (a restart):
built 1, taken 11, equal to a clean build. Format asserts moved to 7 in the far tests; tests comparing caches skip
`columns/` as they skip `rebuilt/`. Not done: the editor shows pause/cancel for the fine bake only (route only for a
whole build, noted in the roadmap); a keyed rebuild still starts a fine bake from nothing (noted); the optional 10 km
re-measure was not run (the new peak on a 10 km world is unmeasured).

### 56.10 — followers in batches (2026-12-12)

Workspace: `FarFollow.addBatch` / `flush` (`voxel-far-follow.ts`; `FAR_FOLLOW_BATCH_COLUMNS` 256, `FAR_FOLLOW_BATCH_MS`
10 s in `@thirdlight/voxel`), the compile's batches gathered by it and flushed when no column waits; a layer change
or stroke whose columns are all queued tells the far follow (it found the cache stale in 56a, so compiled batches
never reached the far field until the next whole build). Plants: `StructureCommands.compiled` (backend
`onLayersCompiled`) makes each batch a plant step; `PlantFollowUps` runs take command steps and batches up to
`PLANT_RUN_BATCH_COLUMNS` (256) of their columns and start the next run themselves; `PlantFollow.regenerate` writes
tiles in the order their steps came; the state names the last 256 tile files written and the most batch columns a run
took. Page: `FarField` re-reads an edit's ancestors through `FocusQueue` at the eye, `FAR_REREAD_SLICE` (64) a read.
Tests: `voxel-layer-followers.test.ts` (80 columns, far cache built, camera at the +x end, rule 40 columns): the
first rebuild held the camera's ring, every later one no nearer, every column once, the last started at settle with no
one asking; `tests/integration/voxel-world/layer-plant-batches.test.ts` (backend over HTTP, 48 × 8 columns, three
plant tiles, grass painted world-wide): 5 runs, written tile 2, 2, 1, 0 (camera's first), the most batch columns a run
took 238 of 384; `far-fine.test.ts` (one more): a 64 × 64 column edit's 320 coarse nodes read 64 a call, no slice
nearer than the one before, the eye's node in the first. Not met as written: the proof ran on small worlds, not the
demo-sized bench (unmeasured there); each plant run still reads the project's whole plant set once (noted); the
page's slices are drawn as frames reach them, unverified in a browser.

### 56.15 — the heightmap layer (2026-12-12)

Voxel: `HEIGHTMAP_GRID` (level i32 in `HEIGHTMAP_STEP_M`, default `HEIGHTMAP_NO_LEVEL`), `heightmapLevelCells`, the
kind's form now keeps column grids, its row folded (composite reach 0: it reads only its own column),
`groundColumn` (column-writer.ts) and the fold's `heightmap` kind (mask: the surface lerped from the composite's top).
Workspace: `heightmap-layer.ts` (`writeHeightmapLevels`: the image a region tile row at a time through `RowWindow`,
the import's own `heightAt`; `heightmapSettings`, `heightmapLayerEntry`, `fileSha256`), the column job reading the
layer's grids and rows (bottom up to its highest surface in the chunk column), `importHeightmap` into a layered world
setting a heightmap layer (`layer`, else the lowest, else a new one above the base; `layer_wrong_kind`), its grids kept
aside for the undo as the region files are, and `createVoxelWorld {start: heightmap}` making `[base (empty),
heightmap, Hand edits, Hand paint, props]` with its compiled files written by the import's writer and keyed. Unit test
`tests/integration/voxel-world/voxel-heightmap-layer.test.ts` (2, real backend over HTTP, a 48 px raw image with a
no-data hole): the same image imported into a world without layers and into a layered one gives 0 differing cells
over the whole box (1.2 M cells); a dig into Hand edits, then the layer set again with an image 2 m lower in rock:
rock, exactly 4 rows lower, the dig still air; its undo gives the first import's cells back (bar the dig);
a heightmap start opens with 0 columns compiled and each chunk column's fold of its stack differs from its compiled
files in 0 cells. `voxel-layer-sculpt.test.ts` now imports into a heightmap layer (base unchanged, undo takes the
layer out). Nothing visual; the editor's import form sends the same command (no layer picker: unverified in a browser).

### 56.16 — the biome resource (2026-12-12)

Voxel: `DRESSING_ANSWERED_BELOW_TAIL` (the condition table's column) and `DRESSING_CONDITIONS_ABOVE_TAIL`.
Project model: `biome.ts` (`BiomeDef`, `BIOME_FORMAT` 1, `BIOME_LIMITS`, `BIOME_REFUSED_CONDITIONS`, validate and
canonical forms reusing the scatter's `validateConditions` / `canonicalConditions`, `biomeGroundIds`,
`biomeMissingMaterials`), `content.biomes` (validated, canonical, a resource file `assets/biomes/<id>.biome.json`), its
descriptor. Commands: `setBiome` / `deleteBiome` (biome-ops.ts, one undo each, change `setBiome {biomeId, previous,
next}`). Backend: biome-problems.ts (on load, after biome and material changes). Editor: `ConditionRows` (the
Scatter card's condition rows, moved out; a leave-out list), `BiomeCard` in the project item's Inspector (colour,
depth, ordered rules each a ground material and its conditions, fallback), Create → Biome, rename, delete. Tests:
`tests/integration/voxel-world/biome-resource.test.ts` (3, real backend over HTTP: every field kept in canonical form
in its own file, undo/redo; wetness, waterDepth and construction refused by name; a material id no ground holds and a
liquid fallback refused; a deleted material listed in Problems and withdrawn by the undo, the biome still edited),
`biome.test.ts` (5), `biome-edits.test.ts` (4), the descriptor probe. The card is unverified in a browser.

### 56.17 — the biome layer (2026-12-12)

Voxel: `layers/biome-fold.ts` (`blendedBiomeIds`, `foldBiome`, `BIOME_BLEND_DEFAULTS` {widthM 12, jitterM 3, seed
0}, `BiomeFoldEntry`), a `biome` row in the fold (kind table: folded), `columnGridDistinct` (a column grid header's
distinct list, header only), `blendColumns` exported. Workspace: column and cache jobs carry `biomes` (by resource
id, from the project's content), the stroke views and smooth reads fold them too; `regionColumnKey` keys each biome
a region's grid files in reach hold; `LayerCompiler.biomesChanged` / `VoxelWorldLayers.biomesChanged(projectId,
ids)`; the backend follows `setBiome` changes (`voxel-content-follow.ts`). Tests: `biome-fold.test.ts` (6: across the
12 m band the share of the other biome falls bin by bin from about half at the border to none past 12 m, counts over
96 × 512 columns; a one-sample paint moves columns only within 24 columns over four seeds; deterministic and seeded;
a box in parts equals the whole; first rule / fallback / depth; ids left out pass; a uniform tile equals the same ids
written column by column), the header read in `layer-formats.test.ts`, `voxel-layer-biome.test.ts` (real files, four
region columns: the compile equals the fold with the biomes; a change of no read field and an unnamed biome queue
nothing; a dunes rule change queues 2 regions (its own and the one whose reach meets it), the other two regions'
files unchanged; reopened all keys current; a deleted biome passes and its region compiles back to the base's
bytes). No picture: nothing in the editor paints a biome grid yet (56.18 import, 56.19 brush): unverified by eye.

### 56.18 — colour-map import and one-import worlds (2026-12-12)

Backend: `openHeightmap` reads a colour map (`colour: true`: PNG, JPEG, WebP, 24/32-bit BMP, whole under the same cap;
samples packed 0xRRGGBB). Workspace: `biome-map.ts` (`parseBiomeMapSpec`, `writeBiomeMapGrids`: the image's colours
counted in one strip pass, each classified once against the table, then a region tile row's rows at a time into
`BIOME_GRID` tiles; `BIOME_MAP_TOLERANCE_DEFAULT` 32, `BIOME_MAP_REPORT_COLOURS` 16), `importBiomeMap` on the project's
line (`HeightmapImports.importBiomes`: adopts an unlayered world, layer named / lowest / new above the highest
heightmap layer, table by `withBiomes`, grids kept aside for its step as an import's), `createVoxelWorld {start: {kind:
'layers', heightmap, biomes?}}` (`[base, heightmap, biome, Hand edits, Hand paint, props]`), `addVoxelLayer {kind:
'biome'}`, `setVoxelLayer {biomes}`. Editor: the Import heightmap… form's biome map, colour table (rows default to the
biomes' key colours) and tolerance; a new world sends one `createVoxelWorld`, this world `importHeightmap` then
`importBiomeMap`; the report's lines under the button. Tests: `voxel-biome-map.test.ts` (2, real backend over HTTP,
128 px heightmap with a 56° slope and a BMP map): every column of each checked box takes its expected top material
(meadow flat turf, both slopes rock, desert flat sand, the unlisted block the heightmap's loam; boxes kept
12 m off borders), report counts exact (red pixels, 5 near within tolerance 16, 900 unmatched green, samples 15,484), a map into a
heightmap start's world gives the same ground and its undo leaves the slope loam; `heightmap-import.test.ts` (+1). The
form is unverified in a browser.

### 56.19 — biome brush and the Rules rail (2026-12-12)

Voxel: `applyColumnOp` on `BIOME_GRID` (`BIOME_PAINT_COVER` 0.5), `biomeProbeAt` (the fold's own mask, blend, threshold
and winning rule read back; earlier rules' `dressingWhyNot` or `thinned`). Workspace: probe job (`LayerProbeTask`,
`runLayerTask` on the far threads or in process), `VoxelWorldLayers.probe`, `biome_not_found` on a stroke naming an id
off the table. Backend: the probe route. Editor: `biomeRulesText` / `biomeProbeColumn` (session/biome-rules.ts), the
biome target in session/voxel-layers.ts (`biomeTableArgs`, `biomeIdOf`), the Layers panel's biome picker and Mask on a
biome layer, the Rules rail's Biome here (ui/editmode/world-biome.tsx). Tests: `voxel-biome-map.test.ts` +2 over HTTP
(probe: meadow slope rock rule won, flat fallback with the rule's `slope` why, the unlisted block passes, each equal to
the compiled top; brush r 20 m: 0 of 65,536 columns changed past radius + sample + blend width, every core column
sand, undo restores all), `biome-rules.test.ts` (4), `voxel-layers.test.ts` +2. Editor visuals unverified.

### 56.20 — speed on a one-import world (2026-12-12)

**Bench**: `node tools/voxel-bench/run.mjs layer-costs speed [--size-km K] [--mpp M] [--keep]` (`layer-speed.ts`,
`layer-speed-run.ts`), in a capped unit (`systemd-run -p MemoryMax=12G`). A real backend (dist/) over HTTP: a generated
heightmap (hills, ridges and gullies, slopes 0° to about 60°, 2 m a pixel) and a three-biome BMP colour map (three wavy
sectors meeting in the middle: meadow turf with rock over 40°, highland loam / rock over 35°, desert sand / rock over
45°; turf grows sparse large trees) made into one world by `createVoxelWorld {start: layers}`; the camera's focus put
in the middle; the open compile, its plant tiles and the whole far build let finish; then `setBiome` lowers meadow's
rock rule to 25°. Recorded from the Layers panel's read (pending columns and the camera's ring, polled every 250 ms)
and from the files on disk (each compiled region file's, plant tile's and finest far file's first change, statted
every second, so nothing asked of the backend reorders it); never asserted. `df -h /` 31 G free before and after; the
data root, profiles and copies deleted.

**Not 10 km: 1 km.** The 1 km world's first compile ran at 13.5 chunk columns a second; a 10 km world's 409,600
columns would take about 8.4 h before the rule change could even start, past the hour this item had. Two runs of the
same 1 km world (the second with CPU profiles; numbers second in brackets). Host load 3.4–4.8 (shared box: a baseline).

| What | 1 km world (1,000 m, 4,096 chunk columns, 16 regions) |
|---|---|
| `createVoxelWorld {start: layers}` (heights written, biome grids) | 8.7 s [8.8] |
| open compile of the biomes' ground, whole world | 297 s [304] (13.5 columns a second) |
| whole far build after it | 6.9 s [16.6] |
| `setBiome` answer | 2.5 s [2.9] |
| queued by the rule change | 3,840 columns, 16 regions (every region holds meadow or its blend reach) |
| **ring round the camera (64 m, 81 columns) compiled** | **42.2 s [47.0]** (target: 5 s) |
| the camera's 256 m regions' files: first / all written | 42.0 / 85.9 s [40.6 / 79.7] |
| plant tiles round the camera: first / all written | 42.0 / 100.1 s [40.6 / 102.6] |
| far field: first follow landed / the finest far files over the camera | 37.4 s [39.6] / 93.2 s [87.2] |
| whole compile settled | 807 s [851] (4.8 columns a second) |
| plant tiles settled (154–155 runs) / far settled | 812 s / 813 s [855 / 856] |
| backend peak RSS / the unit's peak (page cache included) | 2.35 GB / 2.47 GB [2.82 / 3.07] |

**Order** (second run): nearest first throughout. Compiled region files: ring 0 (within 256 m of the camera) first written at 40.6
s, all by 79.7 s; ring 1 from 191 s (median 218 s, last 805 s). Plant tiles: the camera's three tiles 40.6–102.6 s, the
next ring's six 200–370 s. Far: the follow rebuilt 97 times (a rebuild every ~8.8 s, on its 10 s timer, each with the
40–80 columns compiled since); the finest far files (L2, 1 km) over the camera landed with the first batches.

**Against §3e's target: missed.** Ground round the camera 42–47 s, not 5 s; plants and far near the camera within
about a minute of it, not 10 s; the whole 1 km world in 13–14 min. **Why** (profiled): the backend's main thread was idle
96 % of the run (1,139 of 1,187 s), and a fold costs about 27 ms a column (timed alone on the compiled world), so
neither the thread nor the evaluator is the limit. Every batch's write waits for the world's queue, and the far
follow's rebuild runs inside that queue (`farFollowRun` → `queued(w, …)` awaiting its worker), 5–9 s each: the compile
lands one batch a rebuild, and the first batch waited 37 s behind the rebuild of what the open compile had gathered.
The open compile (no far cache yet) was slow too, at 13.5 columns a second against about 150 the folds allow; plant
runs hold the queue then (not traced further). The fix (rebuild off the world's queue, reading compiled files as
they stand, or compile batches given the queue before follower work) is noted for after in the roadmap; not done
here (this item measures). Unit test: `voxel-layer-biome.test.ts` +1 (a dunes rule change with the camera over its
region: the first batch is exactly the 9 × 2 columns within 64 m of it, no later batch holds any of them).

**The fix (2026-12-12, after the bench above).** The far follow's rebuild (`farFollowRun`) takes only a snapshot in
the world's queue: the manifest and every region file it lists hard-linked beside the far cache
(`voxel-far-snapshot.ts`; a staged write renames new files over old ones, so a link keeps the bytes of one revision),
the sea's mask over the chunks and a turn at the far cache (`FarFollow.turn`/`write`: whatever else writes the far
cache, a whole build landing, a fine bake's column, a sea change, takes a turn in the queue and waits for a rebuild
under way). It rebuilds outside the queue and records the revision it read; what landed meanwhile is gathered for the
next rebuild as before. The runner folds the next batch while one waits for the queue and is written (two batches'
answers held at most; a column changed since it was folded is written from its later answer; columns a media tail
wrote into while they were folded are folded again); a fold job reads each region file through one descriptor, so a
batch renamed over it never moves its offsets, and a compiled file a batch removed reads as air. A whole far build
landing hands what changed during it to the far follow instead of rebuilding it in the queue (found by the run below:
it held the queue 44.6 s during the open compile; built after the run, unmeasured). The backend traces who holds a
world's queue when a bench asks (`THIRDLIGHT_QUEUE_TRACE`, `queued(w, fn, holder)`); the bench writes it into its report.
Unit tests `voxel-layer-queue.test.ts` (3, real files): a far rebuild held open by the far jobs' hook stops neither the
compile (every batch written, 80 columns) nor a command (a one-column layer change answered) and the rebuild read the
snapshot; released, the far field followed every column to the world's revision and the compiled files equal an
uncached fold; a whole build landing with changes made during it gives its catch-up to the follow (read from the
snapshot; a command answered while it is held); with the world's queue held before the first write, folds in flight
reached the 4 threads, the ring (36) and a second batch were folded and no more (no batch written), then all 160
columns written equal to an uncached fold. All three fail on the code before the fix (a timeout; 36 folds).
`voxel-layer-runner.test.ts`: a focus moved while a batch folds ends that batch (the next is the new ring).

**Bench again** (once, the same 1 km world, commit 5768a452f, before the landing change; capped unit 12 G; host load
2.9–7.6; `df -h /` 31 G free before and after, the data root deleted):

| What | before the fix | after |
|---|---|---|
| open compile, whole world | 297 s [304] (13.5 columns a second) | 101.9 s (40 a second; 44.6 s of it the far build landing's hold, fixed since) |
| whole far build after it | 6.9 s [16.6] | 125.6 s (the far follow's rebuilds of what the compile wrote after the build landed) |
| `setBiome` answer | 2.5 s [2.9] | 2.4 s |
| **ring round the camera (81 columns) compiled** | **42.2 s [47.0]** | **4.0 s** (target 5 s: met) |
| the camera's 256 m regions' files: first / all | 42.0 / 85.9 s [40.6 / 79.7] | 3.4 / 6.7 s; ring 1 12.2–35.1 s |
| plant tiles round the camera: first / all | 42.0 / 100.1 s [40.6 / 102.6] | 4.5 / 7.8 s; ring 1 13.2–20.7 s |
| whole compile settled | 807 s [851] (4.8 columns a second) | 37.1 s (104 a second) |
| plant tiles settled | 812 s [855] (154–155 runs) | 38.1 s (84 runs) |
| far settled | 813 s [856] | 243.2 s (first follow landed 12.2 s) |
| backend peak RSS / the unit's peak | 2.35 / 2.47 GB [2.82 / 3.07] | 2.33 / 2.52 GB |

**Who held the queue** (the trace, whole run): compile batches 314 holds, 30.3 s in all, the longest 0.97 s; the far
follow's snapshots 47 holds, 59 ms in all (3 ms the longest); plant overlay writes 39 holds, 1.5 s in all, the longest
0.68 s; the far build landing 1 hold of 44.6 s, during the open compile, which every batch and command then waited
behind (the longest wait 44.4 s). **Plant runs** hold the queue only for their overlay write (the tiles are made on
threads outside it): not a cause. **What remains** past the target: the far field takes ~3.5 min after the ground on
1 km, its rebuilds on one thread at about 60 ms a chunk column (231 s for 3,840 columns); the batch write on the backend's
thread (~0.1 s a batch, up to 1 s) bounds the ground near 100 columns a second, so a 10 km world-wide change would take
roughly an hour past the camera's ring (unmeasured: noted for after). 10 km not run.

### 56.21 — docs (2026-12-12)

Manual: `features/voxel/biomes.md` (new: a biome and what its rules can read, the biome layer and its blend, one
import, the brush and Biome here, a rule change and what it costs, not built), `creating.md` (one import makes a
world; the `layers` start), `streaming.md` (the far field after a layer change, with 56.20's numbers; far build memory
and pause/cancel were written by 56.14), `layers.md` (a Biome row), the chapter index. Answers:
`docs/requests/temporal-2026-12-12.md` (G42 bounded far build, restarts, pause/cancel; heightmap and biome layers;
hand edits on manual layers only; 56.20's numbers) and `docs/requests/demo-2026-12-12.md` (raster/class-map paint is
the biome map). `tools/check-docs.mjs` green. Also fixed a red found on the way: `docs.test.ts` read a reference page
by its old split name (`types-a-g`, now `types-a-f` since the biome types).

## 10. Left out, noted for later

- Temperature and climate-picked biomes (the climate field of spec §2.4 stays specified, unbuilt).
- Biome conditions on water, wet banks and structures (`waterDepth` from body records and the sea level, with those
  records in the key; `wetness`, `construction`).
- Structure grids, water bodies and fog bodies as layers; a props row anywhere but the top.
- 2D layers acting on every surface of a column (cave floors, storeys), not the top alone.
- Blend modes and opacity beyond masks; layer groups; a layer shared between worlds or kept as an asset.
- Procedural generator layers (noise terrain, erosion) and masks made from rules.
- A biome's own scatter overrides (a biome gives materials; each material keeps its scatter).
- Plant tiles and the plant overlay of a layered world are as derived as `grid-0/`; their place in git (the demo:
  276 MB) is the next thing to look at, not solved here. A layer's file listing in its own `files.json`.
- Layers at run time: games and exports never see them; a game edits voxels.
- Evaluation on the GPU; undo across a backend restart (as today); two people editing one stack at once.
