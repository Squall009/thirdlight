# Review — plan phase 56 (layer stack, biomes)

**Verdict: approve with changes.** The shape is right: one stack per world, compiled into `grid-0/` so every reader
is unchanged, exports plain voxels, rules by the scatter's condition table, one undo. The eleven changes below go
into the plan before 56.1; none changes the owner's direction. Read at main `f003fedb`; nothing built or run.

## Required changes

1. **L3 decided: no value form 3; a sculpt layer is two form-2 stores.** The written bit cannot be stored as
   proposed: the chunk codec keeps a palette entry as four planes (material, role, shape, wetness) and "reserved
   bits are not stored" (spec §3.1); header byte 10 names the form of *uniform entries* only; "air written = the bit
   alone" breaks "air is one value, 0", which every reader refuses; and §2.2 says a new form is needed only when the
   value outgrows 32 bits. Form 3 would mean chunk codec v3 and a palette store that carries a fifth plane. Write
   instead: `layers/<id>/r.*.vxr` holds the cells written as something (plain region file v2, form 2: a non-air cell
   is a written cell); `layers/<id>/d.*.vxr` holds the cells written as air (region file v2 whose cells are air or
   the one value `LAYER_DUG_VALUE`, defined once in `@thirdlight/voxel`, any other value refused on write and read
   as `checkPropOverlayStore` does). Invariant, refused otherwise: no cell set in both. Nothing is stored twice, a
   dug-out chunk is a 12-byte uniform entry, and the store, staged write, canonical bytes, range reads and undo
   images are reused as they are. No region, codec or value-form version moves. A sculpt step's undo is two records
   (cells, dug) under one step; L9 keeps only the column-tile kind.
2. **L4: `TLVC` is tiled like a region file, not one zstd payload.** A table of chunk-column tiles (side × side;
   absent = the channel's default, i.e. the layer passes; uniform in the table; stored tiles each their own zstd
   frame with a CRC; sorted, canonical, no time). The evaluator's unit, the undo's "column tile" and the dirty box
   then are the same tile, a dab rewrites kilobytes and a uniform biome region is table entries. Say what an absent
   file means (pass) and that "a uniform region" is a file with a table and no data, listed like any other.
3. **L1 gaps.** Add `nextLayer` to the manifest (ids "never reused" cannot be read from the list after a delete).
   A `biome` layer's settings carry its id table `biomes: [{ id (u16, 0 = none, never reused), biome (resource id) }]`:
   the grid holds u16, the resource has a project id. Heights are in the surface fields' height unit, imported from
   `record.ts` / `surface-fields.ts`, not a literal 1/16. Every hash a 2D kind uses is `hash(world id, layer id,
   column)`, one function: two layers at half weight must not pick the same columns.
4. **L6: keys are content, written late, and nothing unchanged is copied.** A region's key is a digest of: the
   evaluator's version, each layer's entry (kind, settings, order, on), the digests of the source files over the
   region grown by reach, the biome resources and image digest read, and the media records in reach. Never a
   revision counter (two branches merged would both claim "current"). `compiled.json` is written after the region
   files, at a region's completion and at settle, not in every 250 ms batch (a missing key only costs a recompile).
   A compiled region whose bytes equal the layer file below it (an untouched base region) is a hard link to it, not a
   second file: git stores one blob, and Q5's "holds it twice" becomes "twice only where a layer changed it".
5. **One writer of `grid-0/`.** State it: in a layered world only the compile writes `grid-0/`, through `VoxelWorlds`'
   staged write (so `w.stamps`, the resident `RegionWorld` and the manifest's `regions` / `revision` stay true and no
   command after a batch is refused `world_changed`); workers return chunk bytes, they do not rename files. List
   every present writer and where it goes: `editVoxels` all kinds incl. `copy`, level fill and the water-table
   preview (the selected sculpt layer), `importHeightmap` (56a: the base layer's files, its box dirtied; 56b: a
   layer), spline writes (56.8), bodies (the tail), structure commands' ground writes if any, `regenerateAll`. A
   unit test in 56.5 refuses a direct `grid-0` write on a layered world. And: a change whose grown box is at most N
   chunk columns (N from 56.0) compiles **inside its command**, one staged write of layer files, compiled files and
   manifest, answered with its `voxelsChanged`; only larger boxes go to the runner. §3c and §3e disagree today.
6. **§3b semantics to pin (each a 56.2 test).** (a) `height` works in absolute height: lowering clears cells from
   the old top down to the new height and touches nothing under it, so a target inside a cave leaves the cave's floor
   as the column's top; raising fills air, liquid and gas cells only, with the top cell's material *and role*, and
   stops under a body cell. (b) Under an overhang the "top surface" is the overhang: 2D layers never reach the ground
   below it (already in §10: say it in §3b). (c) How dabs combine in one height layer: effective = lerp(h, target,
   weight) + delta; a flatten dab of strength s sets weight′ = w + (1 − w)s, target′ the weighted mean, and scales
   delta by (1 − s); raise/lower add to delta; smooth adds the delta that smooths the composite as it was at the
   stroke (stale after the ground under it changes: say so). (d) A cell paint or a smooth on a sculpt layer freezes
   the whole value of every cell it changed (§8 has it; put the consequence in Q2's text).
7. **Biome rules: say what each condition reads, and fix the reach.** Under the biome layer there is no water
   (bodies are the tail), no wet banks and no structure: `waterDepth`, `wetness` and `construction` can never hold
   there. Add a column to the condition table ("answered below the media tail") and have `setBiome` refuse a rule
   using a condition that is not, by name; `material` / `materialEdge` read the composite below (state it). If
   shores matter in v1, `waterDepth` may be answered from the body records and the sea level (level minus surface
   height inside a body's box, no flood), with those records in the key; otherwise it waits. The biome kind's reach is
   not 16 columns: the border blend reads its own grid over `widthM` plus the smoothing radius (12 m = 24 columns at
   0.5 m by default). The kind table carries two reaches, each a function of settings: composite reach (16, the
   distance conditions) and source reach (the blend); the dirty box grows by the one that applies.
8. **The media tail is a last stage with its own reach, not "after the batch".** A recompiled column loses its
   water, wet banks and fog (the stack's output has none), and a body's fill is not column-local. Write: each body
   has a box; a body whose box meets a dirty box is written again once the columns of the meeting are compiled; a
   compiled chunk inside a body's box is published only with that body's write (no lake blinking off); a change that
   moves materials only (`changeFeeds`) skips the bodies; Play's start ring and the export wait for the tail too.
9. **56.0 measures the followers and ends in a decision.** Add: (a) the whole fold of one chunk column with no
   cache, per kind and for the import stack (heightmap + biome): this decides whether the cache below a layer is
   needed at all, and for how many layers; (b) one batch end to end on the 10 km world: staged write of the touched
   region files, `world.json` (12 k names) and its fsyncs; (c) one far-follow batch there (`rebuildFarCache` rewrites
   whole level files and every ancestor up to the top each time: say how coarse levels are coalesced); (d) the plant
   tiles and overlay write for one batch (the demo's `plants/` is 85 MB of JSON and `props/` 191 MB beside 117 MB of
   ground: they are the larger write); (e) the page's re-read and derive of the batch. State the target the
   numbers are judged by: the mesh rings round the camera (name the radius) show the change within 5 s on this host,
   the far field within minutes, named in the progress. 56.0 closes with a short table "measured / decision" and a
   stop if the target is missed: the plan's §3d–§3e are edited before 56.1. Disk: cap the bench world and its caches
   (33 GB free today) and delete them at 56.0's end, not the phase's, unless 56.20 reuses the cached world.
10. **A restart mid-compile must not cost a whole far build.** Today a far rebuild lost with the process leaves the
    cache at an older revision "and the next read builds it again whole" (`voxel-far-follow.ts:13-17`); a long compile
    moves the revision hundreds of times, so this becomes the common case and on a 10 km world it is G42. The far
    cache records what it was built from per region column (the same keys as L6, in its own manifest; a cache format
    step) and rebuilds only the columns whose key differs. This and the bounded far build (56.14) come **before**
    the batched followers (56.10).
11. **Item order, to keep 56a shippable.** 56a = 56.0–56.6, 56.8, 56.9, 56.11–56.13, then 56.7 (stamp layer) last
    and cut to 56b if 56a runs long (a stamp into a sculpt layer already works, only "move it later" waits). In 56a
    the followers run as they do after a stroke, per compiled box. 56b opens with 56.14 + change 10, then 56.10,
    then 56.15–56.21: world-wide changes only arrive with biomes, so the batching is built where it is needed and
    measured (56.20). 56.12 adds: a run-time apply (`ctx.voxels`, an export's host) refuses a command naming a
    `layer`; `editVoxels` with `grid` ≠ 0 and a `layer` is refused.

## Optional suggestions

- Cache below a layer: ship 56a with the selected layer's cache only (plus the byte budget); "the nearest cached
  layer under it" and several kept layers only if 56.0 (a) shows a deep fold is slow. The uncached fold stays the
  definition and the tests compare the cached result to it.
- The shared queue: write it as a new small structure in `@thirdlight/shared` that takes a moving focus (rings of
  distance, re-bucketed when the focus moves a chunk) and port the recolour onto it; do not move the class as is.
- `world.json` lists every file of every layer: on a 10 km world that is tens of thousands of names rewritten on each
  change. Measure in 56.0 (b); if it shows, a layer's listing may live in `layers/<id>/files.json` (a later step).
- Plant tiles and the plant overlay of a layered world are as derived as `grid-0/`; note in §10 that their place in
  git (the demo: 276 MB) is the next thing to look at, not solved here.
- A hand-placed prop does not follow the ground when a layer below moves it: Problems should name props left
  floating or buried, as §8 does for sculpt cells.
- Q4 (biome grid at 1 m) and the blend width are engine defaults the planner can keep; the owner page needs only
  Q1, Q2, Q3 and Q5 (reworded per change 4).
- 56.4's byte-for-byte test is the right proof for §3g; add a world with a hand edit over a road (the misfit case).
- The demo note names a bound of 341 chunks a stroke (`ENGINE-NOTES.md:41`; not checked here): `editLayer` strokes
  and layer ops must not inherit a per-stroke chunk cap, their undo is tiles.

## §2 claims checked

Confirmed at the lines given: edits kept as cells, no stroke log (`voxel-worlds.ts:16-28`, `:1053-1078`); undo store
and its 64 MiB budget (`undo-store.ts:1-16`, `edit-apply.ts:105`); the one undo line (`undo-timeline.ts:1-25`); region
file v2 layout and the reserved u32 at 56 named by the climate section (spec `:562-648`, `:411-441`); manifest
format 3 and `props` inside it; `composePropValue`, `props/`, `cache/voxel-flat`, the composed source; `byLevel`
holding every level before the write (`voxel-far-cache.ts:850-911`); the rebuild of ancestors (`:1054`), the 250 ms
settle (`far-field.ts:176`); `farRecolour` 4 ms (`frame-arbiter.ts:81`); the eleven conditions and their one table;
53.7's 40–55 s and 35 min (`roadmap.md:215-217`); the demo world's 774 files and 392 MB; `fillShapeAt` is
column-local, so the height kind's reach of 0 holds.

Wrong or incomplete:

- **L3 / row 4**: "a new value form in the header's byte 10; region version unchanged" does not hold a written bit
  in stored chunks (the codec drops reserved bits) and contradicts §2.2 (change 1).
- **Row "far recolour"**: there is no `NearestFirstQueue`; the class is `FarRecolourQueue`, which sorts once in
  `start()` and carries the bricks' counters. The reusable part is a sort; a compile queue with a moving focus is new.
- **§3b biome reach** (16 columns) leaves out the border blend's read of its own grid (change 7).
- **§3h "all eleven … none is circular"**: not circular, but three of them read nothing under the tail (change 7).
- **Row "far rebuild after an edit"** leaves out that a rebuild lost with the process is a whole build at the next
  read (change 10).
- **Row "demo world"**: right in total, but the ground is 117 MB of it; the followers' files are the other 70 %.
