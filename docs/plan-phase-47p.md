# Plan — phase 47p: props in the world

**Status: DONE 2026-11-29 (phase run GREEN at 5fe08b67; `docs/briefs/acceptance-47p.md`, five questions). Approved by
the owner 2026-11-29, with one change: a prop standing in a structure grid is stamped into that grid's own lattice
(P3, §8 11). Every §10 default stands.** Branch `phase-45`. Start
commit: the commit that records the approval. Next free D-number: D854.

The roadmap's line (owner, 2026-11-26, with the corrections of 2026-11-27): "a `prop` role as one more row of the
role traits table; stamps voxelized from models at import; a prop's voxels as a generated overlay over the base
world (composed where the editor reads chunks, flattened at export, never authored voxels); rule-placed large
plants (the dressing's large class) and hand-placed large static objects stamped alike; the near mesher skips
prop cells and the object's own model is drawn, while light, paths and collision read the cells and the far bake
includes them, so forests and rocks show in the far bricks. Collision from the voxels, rough, for now. No fade
between model and brick: a known limitation until the rings phase."

What the owner has decided for it, and this plan does not reopen (register, `docs/decisions/owner-decisions.md`):
- 2026-11-26: large static objects are stamped into the voxel data under a `prop` role; the near mesher skips
  those cells and the model is drawn; light, paths, collision and the far bricks read them; collision from the
  voxels, rough; a prop's far colour is its cells' material ids, as terrain's; overlays: a prop's voxels are a
  generated overlay, flattened at export; splines move onto it in 48; structure grids keep their own lattice.
- 2026-11-26: draw rings, LOD stages and fades are a phase after 51; until then props turn to voxels where the
  bricks begin (about 45 m on the low tier). The order sticks through 48 and the merge; nothing is inserted.
- 2026-11-27: dressing **cover** is run-time placement only and never writes voxels. The **large** class stays in
  the same dressing asset, is placed by its rules in the editor at edit time, each plant stamped exactly as a
  hand-placed prop is. A turned prop is stamped by sampling its import-time stamp into the world's cells (a cell
  off at the edges accepted; thin parts need a rule).
- 2026-11-27: rule-placed large plants are a **generated set with overrides, never scene objects** ("otherwise you
  are going to have millions of objects in a large scene"); stamping honours each plant's own scale.
- 2026-11-27: lighting is revisited as a whole after the merge; the pictures are a baseline for deviation.

## 1. Where things stand (read 2026-11-29 at cb739481)

**What 47b's review found the table lacks for this row** (plan-47b §8, the review's note 12):
- `checkRoleTraits` refuses a row whose light stop, walkers or collision differ from `body`
  (`packages/voxel/src/role-traits.ts:125`), because the level-0 derive reads mesh, collision, navigation and light
  coverage from one assembly class.
- The rule sets map rows to four classes (`assembly.ts:290` `PLAIN_CLASS`: ground for a fill body, wall for any
  other body, liquid, empty); `ASSEMBLY_CLASS` (`assembly.ts:34`) has no class for "collides, not meshed".
- `RoleMipHold` (`role-traits.ts:37`: never, cells, fill, share, gap) has no kind for "not drawn near, kept far";
  `body` means both "the near mesher draws it" and "the far faces build it".
- `FIELD_FEEDS` (`record.ts:333`) is by field, not by role: a prop-only change would feed the mesh it never makes.
- Surface fields read sky as "a body closes it" (`surface-fields.ts:202`), so what a prop row says about `body`
  decides whether the starter Meadow (`sky: true`) grows under a stamped tree.
- Values 11–15 of the role bits are free (`role-traits.ts:89`, `VOXEL_ROLE_COUNT` 11).

**D849** (open, M): every cover job is handed the scene's whole keep-clear list (`cover-stream.ts:372`; the list is
every Static object with a model, `runtime/src/voxel-worlds.ts:79` and `:390–405`), and `clearedByProp`
(`dressing-rules.ts:161`) scans it per candidate per species. 47p brings thousands of props.

**The review's note 14**: `VoxelWorldHost` (`runtime/src/voxel-world-host.ts:376`), `VoxelChunkView`
(`three-adapter/src/voxel-chunk-view.ts:379`), `VoxelWorldDraws` (`three-adapter/src/voxel-world-draws.ts:308`)
and `VoxelStreamer` (`voxel/src/voxel-streamer.ts:432`) each stand at exactly 80 members; `createVoxelSurface`
(`three-adapter/src/voxel-surface.ts:922`) at 396 of 400 lines. 47p adds to all four classes.

**What 47p sits on:**
- **Stamps today.** `StampShape` (`stamp-shape.ts:10`): a box of 0.5 m cells, one coverage byte each, named by
  hash; the edit command's `stamp` kind samples it at the nearest cell centre (`edit-apply.ts:292`), writing
  authored voxels. Nothing makes a `StampShape` from a model yet.
- **Props' light today.** Objects whose model is `affectsLighting` are sampled at 4³ points a cell
  (`prop-coverage.ts:19`) from their collider or model bounds (`runtime/src/prop-light-shape.ts:144`) into the
  prop channel (`prop-channel.ts`), joined into the walk's light stop at level 0. "Props give no classes, so the
  regions and mips see no prop" (`prop-channel.ts:32`). Structure stamps use the same sampling with five rules
  (`structure-stamp.ts:51`: share, quarter, any, roles, majority; default share, `:65`).
- **Model import.** Bounds are computed at inspection (`asset-pipeline/src/inspect-glb-scene.ts:268`). A model's
  `_COL` nodes are its collision geometry, its LOD0 render geometry where it has none
  (`project-model/src/model-collision.ts:1–34`, `modelCollisionParts`). Distance-field bricks are already made
  per model file after each import and kept in the import cache by digest (`backend/src/model-bricks.ts`,
  `exporter/src/model-bricks.ts`): the pattern a stamp follows.
- **Chunk reads.** Every reader goes through a `ChunkSource` (`region-source.ts:23`): the Scene view's worker and
  Play read the backend's region files by range; the far build reads `FarWorldSource` (`workspace/src/
  voxel-far-cache.ts:327`), which already lays placed grids over the world's cells (`grid-resample.ts`).
- **Records that write voxels.** Water bodies, fog bodies and splines are written by the backend from records in
  the scene edit's undo step (`voxel-engine.md` §6 row 5); a spline keeps what it replaced (F5,
  `structures/world-writer.ts`). No layer apart from the base exists.
- **The large class.** `class: 'large'` is stored, shipped and placed by nothing (`project-model/src/dressing.ts:58`,
  `voxel-dressing-source.ts:300`); a species has `scale` [min, max] (`dressing.ts:71`, bounds 0.01–100,
  `scatter.ts:134`) and `yaw` 0–n degrees (`dressing.ts:73`). The scatter core already keeps hand overrides per
  candidate cell (`scatter.ts:347`, `added` / `erased`).
- **Instanced draws.** Stored copies are rows of the culled-instance table with LOD levels by screen size and a
  cross-fade (`three-adapter/src/copy-rows.ts`; `voxel-engine.md` §6 row 6).

## 2. What exists at the end

A person places a rock or a tree in a scene with a voxel world, and the world has it: walkers go round it,
bodies rest on it, light stops at its trunk and passes partly through its crown, ground cover keeps off its foot,
and from far off it is part of the brick field in its own colours. They give a material's dressing a large
species, and trees grow on that ground in the editor at the sizes of the species' range; they move, delete or add
one tree by hand, and the hand edit survives when the ground elsewhere is repainted. None of these trees is a
scene object. Play and an export show the same props and trees, from the same flattened voxels and plant lists.

## 3. Scope

**In:** the items of §5.

**Out, with where it goes:**
- Fades and LOD stages between model, mesh ring and brick; how far a model is drawn: the **rings phase** after 51.
  Until then a stamped object's model is cut at the world's detail reach and its cells draw beyond it (a pop).
- Plant rendering: LODs tuned on real trees, impostors (only if the bricks do not carry the middle distance),
  hierarchical tree wind, canopy shading: **50**.
- Voxel splines onto the overlay: **48**, when the old terrain splines go.
- Mesh or per-trunk colliders for a forest: a line on the performance page, measured later (owner 2026-11-26).
- Trees a player fells, props a game moves: game state (register 2026-11-12); an export holds them as flattened
  cells, and `ctx.voxels.dig` there digs them like any cell.
- **Lighting**: nothing of the light volume, its walk, pacing or pictures' looks is changed (owner 2026-11-27).
  Prop cells reach the light only where the prop channel reaches it today (§4 P1). L3 stays a known red (D852).
- Main and the game repos.

## 4. Format entries (for the owner's approval with this plan)

Each is add-only. The exact spec text is written in 47p.2 from these lines; anything a builder finds it needs
beyond them is a stop for the owner.

| # | Entry | What changes |
|---|---|---|
| P1 | **Role `prop`, value 11** (`VOXEL_ROLE_COUNT` 12) | One more value of the existing 4 role bits (5 free): no bit added, record value form 2 stands, a world written before it holds no 11 and reads as before; an older build refuses a world that holds one. **Shape = coverage** in 16 levels: 15 a whole cell (collides, blocks walkers, stops light), 1–14 a partly covered cell (lets light through by 1 − coverage as the walk's `trans` does today, collides with nothing, blocks no walker); 0 is written as air. Material = a voxel material id (its far colour, as terrain's). Wetness and reserved bits 0 (refused as for a gas). Its row: not drawn near; drawn far; light stop, walkers and collision as above at level 0; no class for the open regions, rooms, sky columns or sun heights (as props have none today); held in coarser levels by the new mip kind `far` (P1b). |
| P1b | **Mip kind `far`** | A role held in a coarser cell as a body, after every other body by rank, when at least half of the 8 cells under it are prop cells of coverage 8 or more; the coarse cell takes the most common prop material. From level 1 up it is drawn and built as a body (the mesh rings, far faces, far bricks, the fine bake); the walk's coarse levels read it as open, so light past the detail ring is as today. A thin trunk is gone from 1 m up; a crown stays. |
| P2 | **The prop stamp, an import product** (`PROP_STAMP_VERSION` 1) | Made once per model file after its import, kept in the import cache keyed by the file's digest (as distance bricks are), never in the project's files and never shipped. A box of 0.125 m cells (a quarter of a world cell: the 4³ samples props and structure stamps already take) in the model's frame, one byte a cell: cover 0–15 (4 bits), a `solid` bit, a part bit (which of the two stamp materials). **Solid** cells are those the `_COL` parts touch at all (conservative); **cover** is the render geometry's: closed parts filled inside, open surfaces (leaf cards) by the share of the cell their triangles cross, times the material's mean alpha. A model with no `_COL`: solid where its render geometry fills half a cell. |
| P3 | **The prop overlay** | Per voxel world, `voxels/<world>/props/`, and per structure grid, `voxels/<world>/grid-<id>/props/` (owner 2026-11-29): region files (region file v2, in that lattice's own cells) holding only prop values. **Which lattice**: a stamped object whose middle lies in a structure grid's box (the extent of its cells, by its place) is resampled into that grid's frame (its transform taken relative to the structure object's), else into the world grid; the lower grid id where boxes overlap, as `ctx.voxels` rules. A grid's prop overlay moves, turns and goes with its structure object (nothing is rewritten when the house moves), and a structure regenerated rewrites its own overlay's chunks only where its cells changed under a prop. The files hold only prop values, written by the backend from the records (P5, P6) and the stamps, never by a stroke; listed in the manifest (`props: {regions}`, add-only inside world format 3). **Composition** (one function in `@thirdlight/voxel`, used by every reader): a prop value takes a cell whose base value is air, a liquid or a gas; a body keeps its cell; two props in a cell: a whole one first, else the higher coverage, then the lower material id. Readers: the Scene view's worker, Play, the far build and its follow-up, the cover and surface-fields jobs (as below). **An export flattens it into the shipped region files**; nothing of it ships apart. |
| P4 | **Stamp materials on a model asset** | Add-only on the model asset's record: `voxelStamp: { solid?: voxelId, cover?: voxelId }`, the two voxel materials its solid and cover cells carry (a rock names one; a tree bark and leaves). Absent: the first stamp of the model in a project makes both by one `setMaterial` each (plain terrain-use materials named after the model, the mean albedo of the parts' render materials, the next free voxel ids) in the same undo step (§10 q3). |
| P5 | **Which objects are stamped** | An object marked Static with a model whose file has a stamp, unless its `model` component says `stamp: false` (add-only field; the canonicalizer carries it); a portal's leaf never (its opening stops what it stops). Its whole transform is read (position, rotation, scale per axis), as `propLightShape` does. A stamped object leaves the prop light channel and the cover keep-clear list: its cells do both. |
| P6 | **The large-plant set and its overrides** | Per voxel world, `voxels/<world>/plants/`. **Definition**: no new record: the dressings' large species (G5) on the world's ground. **Generated list**, stored and rebuildable (as the far cache): a file a 256 m region tile, each plant's species (dressing id and index), candidate key, position, yaw and scale, format 1. **Overrides** (`plants/overrides.json`, format 1, authoring data): `erased` candidate keys, `moved` (key → position, yaw, scale), `added` (dressing id, species index, position, yaw, scale), keyed by the scatter core's own candidate keys. An override whose candidate is gone is a misfit: kept, reported. **Shipped**: the generated lists with overrides applied, as a world row's `plants` block (add-only inside manifest 5); overrides never ship. |

Nothing else in an approved spec changes. The two reserved bits held for vegetation density stay unspent.

## 5. Items (the contract; status goes in §6)

Order inside an item: schema and commands, then runtime, adapter and host, then editor, exporter, tests, docs.
Each names its foundation (`voxel-engine.md` §6).

| Item | Builds | Proven by |
|---|---|---|
| 47p.0 | **Opening.** The three.js release check and its assessment against `docs/three-upgrade-checklist.md` (no update). **Splits** before adding (note 14): the four 80-member classes each moved under 70 by taking out a part 47p touches (the host's prop and keep-clear handling, the view's and the draws' per-world sets, the streamer's source), `createVoxelSurface` under 380, `createModelsRealization` (973, ratchet) kept from growing by putting the model draw cut in a module of its own. **D849 fixed**: a cover column is handed only the boxes within its reach (the stream's own reach, binned by column once when the list changes, `setClear` keyed by id not string), and the scan exits on the material test first. Behaviour unchanged. | unit: the classes' member counts in `check-size`; a column's job input holds only the boxes within its reach; cover bytes equal before and after on the bench town with 5,000 made boxes (candidate scans counted, not timed) |
| 47p.1 | **The role traits table widened** (note 12; foundation: the table): `body` split into `nearBody` (mesher, rule sets, kit cases, surface fields) and `farBody` (coarser levels, mesh rings, far faces and bricks); `stopsLight`, `blocksWalkers`, `collides` carried apart from `nearBody` in the level-0 derive, read by the shape where a row says `whole` (a new assembly class `prop`: no mesh or kit case; collision box and walk block where whole; light coverage = shape); the mip kind `far`; a `regions` column (open regions, rooms, sky columns, sun heights); `checkRoleTraits`'s refusal replaced by checks of what the derive now carries; `FIELD_FEEDS` read per role where a change's two values are a prop or open (a prop-only change feeds collision, nav, light and the coarser levels, not the mesh). Rows 0–10 unchanged. | unit: all 16 values through every consumer; a test-only table with a prop-like row on value 11 against a hand-built expected derive; 688 derived digests of rows 0–10 equal before and after (as 47b.0); the build check's own test |
| 47p.2 | **Formats in the data** (P1, P1b, P3's composition, spec text, `format-versions.md`, derived 35 → 36): the `prop` row; the composition function; P3's manifest field and region folder read and written. | unit: conformance; a world with prop cells derives no mesh face in them, collision boxes and walk blocks where whole, light stop by coverage, no change to open regions or sky columns; mips hold a crown at 1 m and 2 m and drop a one-cell trunk; far faces build them in their material ids; composition on made cases (air, liquid, gas, a body, two props) |
| 47p.3 | **The import-time stamp** (P2; foundation: the import cache): voxelizing a model after import (solid from `_COL` by touch, cover from the render mesh filled and by surface share × alpha), its version and cache key; **one resampler** (`@thirdlight/voxel` `prop-stamp.ts`) into world cells for a full transform: a world cell is whole if any 0.125 m solid cell under any of its 4³ samples' footprints overlaps it (a conservative overlap, not a point sample, so no part thinner than a cell is lost), else its coverage is the mean cover of its samples, its material by the part bit of the majority. **One stamp resampled per placement**, not one per scale bucket: each plant has its own yaw too, so buckets save no work, and a bucket's voxels would differ from the model drawn at the exact scale. The edit command's `stamp` kind keeps its 0.5 m shape and nearest-sample path (approved format, read by nothing new). | unit, the thin-part and scale tests: **a 0.15 m `_COL` trunk at scale 0.6** (0.09 m) at yaw 0°, 30°, 45° and 7° tilt stamps a whole cell in every row from its foot to its crown, and a made ray at the trunk's height is stopped, a walker's path goes round it; **a 0.5× sapling** of the test tree: whole-cell count against the 1× stamp's within the edge allowance (about 1/8 of the volume, never 0 rows of trunk); a scale sweep 0.5–2.0 in steps gives monotone cell counts and a crown height that follows the scale; a sparse card crown (30 % alpha share) gives cells of coverage under 8, the walk passes 1 − coverage through each; a dense crown stops; no `_COL`: solid only where half filled; the same placement gives the same bytes in any order and in a worker |
| 47p.4 | **The prop overlay and hand-placed props** (P3, P4, P5; foundation 5): the backend's writer (`voxel-props.ts`, a chunk at a time, by the box index of the stamped objects) written in the scene edit's undo step when a stamped object is created, moved, turned, scaled, deleted or its model re-imported, into the world's overlay or, for an object standing in a structure grid, that grid's (P3's rule; moved between them when it crosses a grid's edge); undo and redo write the overlay again from the records (it is a function of them: nothing is kept between steps); the composed `ChunkSource` for the Scene view's worker and Play; `FarWorldSource` and the far follow-up composing it; the export flattening it; P4's materials made on a model's first stamp. | unit, over HTTP in Node: create, move, scale and delete a stamped rock: the overlay's chunks and only those change; undo and redo give the files' hashes back; the editor's read and Play's read of a chunk are the same bytes; an export's region file equals the composed read; the far build's nodes over the rock hold its material; a stroke never writes the overlay; **a table placed in a house turned 30° is written into the house's grid overlay on the house's lattice (its cells against the wall's, no cell over a wall cell), moves with the house without a rewrite, and goes back to the world's overlay when dragged out of the door**; the boot check's export still runs |
| 47p.5 | **Prop cells in the running world** (foundations 1, 2, 6): prop cells undrawn near (the table), collided as rough boxes, read by the walk graph and by the light stop at level 0 (a stamped object leaves the prop channel: never counted twice); ground cover kept off where a whole prop cell stands over the surface, and the surface fields read prop cells as open (§10 q1: no sky closed); the model of a stamped object drawn to the world's detail reach and cut there, beyond which its cells are drawn by the mesh rings or bricks. | unit: no mesh face in a prop cell; a body dropped on a rock's cells rests on them; `findPath` goes round a trunk; **in a house turned 30°, the grid's own walk graph routes round a table stamped in its overlay** (and through the room when the table is deleted); the cover job grows nothing at a trunk's foot and grows under its crown; the model's draw cut at the reach in Play and the Scene view; pictures **L27** (a stand of stamped trees and rocks in the town, 6 m off: models, cover round their feet) and **L28** (the same from 150 m: their bricks in their materials' colours) |
| 47p.6 | **The large-plant generated set** (P6; foundations 1, 5): generated in the backend's workers by the scatter core through the voxel source (its ring widened to the large species' spacing), on the world's ground without the overlay (base and structures: so the set does not read its own trees); kept clear of hand-placed props' whole cells and of each other by the core's spacing; each plant's scale and yaw from the species' ranges by the core's hash; each plant stamped into the overlay by the resampler of 47p.3 at its own scale. **Regenerated**, tile by tile, when a dressing's large species change, a material's dressing changes, or ground is painted or sculpted within a species' reach (the stroke's box widened by the largest large spacing); a tile whose list comes out the same is not written. Overrides through commands (`plantsErase`, `plantsMove`, `plantsAdd`, `plantsRestore`), one undo step each. | unit: the same set from the same world in any tile order and in a worker; a stroke far off moves nothing; a paint under one species' reach rewrites only its tiles; a moved plant stays moved after a regeneration elsewhere and its stamp moves with it; a plant whose candidate is gone is a reported misfit; plants of a [0.5, 1.5] species stamp at their own scales (the 47p.3 sapling check run through the set) |
| 47p.7 | **Drawing the large set** (foundation 6): each species of a world a set of stored copies in the culled-instance table (rows from the generated lists, the model's LOD levels by the shared screen-size rule), the plants within the world's detail reach; the same lists in the Scene view, Play and exports (the export ships them, P6, and their models); a tile's rows replaced when its list changes. | unit: the rows of a made tile; an export's `plants` block and models, the bundle scan passing; picture **L27** holds rule-grown trees beside the hand-placed ones |
| 47p.8 | **Authoring**: the Dressing card's large species (its fields as cover's, a spacing up to the core's 100 m); the world mode's **Plants** rail (pick a generated plant by its cells, delete, move by the gizmo, add one of a species at the cursor, restore; each the command of 47p.6) and the Rules rail naming a large species' "why not"; the model's **Stamp** section in the asset Inspector (on or off, its two materials, the stamp's whole and partial cells shown on the preview); a starter tree, bush and rock with `_COL` in the Basic Kit (game-ready, reported with triangle counts, LODs, texture and file sizes); manual pages and reference entries. | unit: the rail with a fake pick (as `voxel-brush-tool.test.ts`): each gesture is one command; the Stamp section's commands; picture **E11** (the Dressing card with a large species beside a grown stand on the yard; after it, with the real pointer, one plant deleted and one moved, kept in the raw folder) |
| 47p.9 | **Close.** One independent review; fixes; `tools/gate.sh phase` once; the pictures (36 and L27, L28, E11) each opened and read as a baseline for deviation (what changed from 47b's set); the reading against 47b's performance report with a forest in view; `voxel-engine.md` brought up to date; the acceptance page with at most five questions. | the review; the phase run; the read; the page |

## 6. Progress

| Item | Status |
|---|---|
| 47p.0 | done 2026-11-29: three.js still 0.187.0 (nothing newer); VoxelWorldHost, VoxelChunkView, VoxelWorldDraws, VoxelStreamer 80 → 68 members each, createVoxelSurface 396 → 369 lines, model draw cut left to 47p.5 (no seam yet); D849 fixed: a cover job gets its column's boxes only, 5,000 made boxes give the same bytes for 1.21 M box tests of 160.7 M. Results §9 |
| 47p.1 | done 2026-11-29 (checked with 47p.2, green): rows in role-rows.ts; nearBody/farBody, light/walkers/collision by cover (`whole`), regions, shape cover, mip far; class prop (no face, box and walk block where whole, light = cover, `light.undrawn`); far holds a crown, drops a trunk; cover changes feed no mesh. 688 digests of rows 0–10 equal; test-only row 11 proven. Results §9 |
| 47p.2 | done 2026-11-29: row 11 `prop` (count 12, dry as a gas); `composePropValue`, `strongerProp`; manifest `props: {regions}` within format 3, world and grid entries (`props/`, `grid-<id>/props/`, prop values only), `voxel-world-props.ts`; derived 36; 694 digests equal but the version. Far sun tops and far light nodes read the prop bricks: stopped, D854. Results §9 |
| 47p.3 | done 2026-11-29: stamp v1 made per model file after import into the import cache by digest (never in project files or exports; workspace `prop-stamps.ts`); `buildPropStamp` (cover by fill and card alpha, solid from `_COL` by touch); one resampler `prop-stamp.ts` (whole by box overlap, else mean of 4³). Thin trunk, sapling, sweep, crowns, worker proven. Results §9 |
| 47p.4 | done 2026-11-29: writer `voxel-props.ts` (a stamped object into the world's or its structure grid's overlay by its middle, written again from the records after every command, undo, redo and re-import; no undo record); first stamp's two materials in one undo step; one composition for Scene view, Play, far build; export flattened. 8 HTTP tests, each broken once. Results §9 |
| 47p.5 | done 2026-11-29: level 0's light stop reads undrawn prop cells by coverage (GPU pages too); a grid's stamp takes a table's coverage, no class; cover off whole prop cells; stamped objects leave the lit props and keep-clear boxes; models cut at the detail reach (`stamped-draw-cut.ts`); a build ships `voxelStamp`; L27, L28; D855, D856. Results §9 |
| 47p.6 | done 2026-11-29 (green with 47p.7): `plants/` tile lists by the scatter core through the voxel source read point by point (far cache worker threads; no overlay read, hand props' whole cells in), overrides `plantsErase`/`Move`/`Add`/`Restore` a step each, tiles made again in the step of what changed them, each plant a placement at its own size. 1 km²: 3,195 plants, 1.5 s. Results §9 |
| 47p.7 | done 2026-11-29 (with 47p.6's check: 283 s GREEN): a species a stored copies set of the stored scatter (table rows, model LODs), cut at the detail reach by the stamped rule; plants route by tile, feed `plantTiles`, Play's read, export row `plants` (no override). L27 4 plants drawn, L28 4 cut; woods placed around the run (D857: 1,024 tiles in 311 s). Results §9 |
| 47p.8 | done 2026-11-29: D857 fixed (tiles where a changed material lies, by region palettes; none for cover-only; candidates read top down: town 311 s → 12 s cold); Plants rail, Rules large why-not, card's large species, Stamp section (cell preview cut); Basic Kit tree, bush, rock with `_COL` and Woodland; E11. Results §9 |
| 47p.9 | done 2026-11-29: review; fixes; phase run GREEN at 5fe08b67 (1,991 s, 39 of 39 pictures; two runs before it cut by the gate's memory cap, now 14 GB); D862's fix reverted after E11 picked nothing, E11 retaken; 39 pictures read; acceptance-47p, five questions. Test time about 92.5 of 70 min. Results §9 |

## 7. How this phase is run

- **Tests** (`AGENTS.md` "Tests and the gate"): unit tests at the boundary each item changes; `tools/gate.sh check`
  once an item, at its end; `tools/gate.sh phase` once, at 47p.9. A red is fixed or the test goes. No pixel or
  timing bound is written.
- **Test time: about 70 min.** Seven checks at about 4.5 min (32 min): one each for 47p.0, 47p.3, 47p.4, 47p.5
  and 47p.8, one at the end of 47p.2 for 47p.1 and 47p.2 together, one at the end of 47p.7 for 47p.6 and 47p.7
  (inside an item, and between the two items of a pair, a commit is green on the build and the unit files it
  touched). The close has no check of its own: its fixes go into the one phase run, about 38 min (47b's was 38.1
  min with 35 pictures; three more pictures add a minute or two). Before each check the generators, the build and
  lint are run by hand (four of 47b's checks went red on stale generated files). Over the owner's hour by about a
  sixth, as AGENTS.md's "about eight checks and one phase run" gives; a `--failed` run after a real fix comes on top.
- **Pictures**: three join the list (L27, L28, E11), 39 in all. L27 and L28 run in the cover run (`bench-cover.ts`:
  the stand placed through the commands before Play and taken out after by the project's undo), so the day and
  lamp runs keep their scenes. Expected changes elsewhere, to be read as such: the day run's two lit props are
  Static with a model, so they become stamped (P5) and their light comes from their cells.
- **Performance is recorded, never a gate**: the headroom reading on the town with the bench stand and a rule
  forest of a few thousand trees in view, beside 47b's report; the backend's regeneration time for the forest's
  tiles; the overlay's bytes on disk. Soft targets from the research (`vegetation.md` §3): mesh trees in view
  ≤ 400 and ≤ 600k triangles on the low tier (unverified on target hardware).
- **Agents**: one at a time, in the foreground, with a written brief; no timers; a `progress.txt` in
  `~/.cache/thirdlight-phase47p/work/<item>/`; each green part committed and pushed at once.
- **Art**: the starter tree, bush and rock follow the art pipeline's rules (triangle budget, baked normals, LODs,
  `_COL` collision, compressed textures) and are reported with their counts and sizes.
- **No scope is added in the phase.** What comes up is a line in `roadmap.md` under "noted for after the merge".
- **Estimate**: 31–43 hours of agent time (the grids' overlays add 3–5). The uncertain parts: 47p.1 (carrying the traits apart touches the
  mesher's classes, collision, navigation and light in one derive: 47b.0's 688-digest check is the guard);
  47p.3 (voxelizing open leaf-card meshes by surface share and alpha, never done here); 47p.6 (regeneration cost
  and reach on a large world: about 9 ms of surface fields a chunk column, so a 1 km² world's full set is tens of
  seconds of backend work on a dressing change); the model draw cut (it sits beside a ratchet function); a save in
  Play in the editor is made against composed chunks (its hashes must match the export's flattened ones).
- **If the phase runs long, cut in this order** (each a logged decision, never a silent one): the starter tree,
  bush and rock (a test model stands in); the Stamp section's cell preview; the Plants rail's add and move (delete
  and restore stay; the commands exist for MCP); the Rules rail's large "why not"; picture E11.

## 8. Decision log

- **2026-11-29 — defaults chosen in this plan, owner to confirm** (lead):
  1. **A prop's two kinds of cell are told apart by the shape bits, not by two roles**: 15 whole (collides, blocks
     walkers, stops light), 1–14 partial (light by share only). One role, as decided; a crown's leaves never
     collide and a trunk always does.
  2. **The thin-part rule is the collider's**: whole cells come from the `_COL` parts by a conservative overlap,
     so a trunk thinner than a cell still stops walkers and light where it stands, a cell wide (two where it
     straddles a boundary: the accepted cell off at the edges). A model without `_COL` has no such guarantee; the
     art rule already asks every model for one. Through a sparse crown light passes by 1 − coverage per cell; a
     dense crown stops it as a wall does.
  3. **Props reach the light only as the prop channel reaches it today**: the walk's light stop at level 0. No
     regions, rooms, sky columns or sun heights; the walk's coarse levels read prop cells as open. This keeps the
     owner's "lighting after the merge" and has a cost: past the detail ring a forest does not darken the light
     volume (§10 q4).
  4. **One import-time stamp, resampled per placement** at the plant's or object's own transform (47p.3), at
     0.125 m. Per-scale buckets were weighed and left: every placement has its own yaw anyway.
  5. **The set reads the world without the overlay** (base and structures), so trees never read their own cells
     and a regeneration does not depend on the order tiles are made in. Hand-placed props keep it clear by their
     whole cells.
  6. **The overlay is written again from the records on undo and redo**, not kept as undo records (it is a function
     of the records and the stamps); the files' hashes are the proof.
  7. **A stamped object with a `collider` component keeps its own body**: nothing of an existing scene's physics is
     taken away; the voxels add the rough shell round it.
  8. **The model of a stamped object, and the large set, are drawn to the world's detail reach and cut there**:
     "props turn to voxels where the bricks begin". On a world baked to 2 m the mesh rings draw the cells from
     there to 192 m, then the bricks.
  9. **Defect numbering**: rows found in the phase take D854 on, inside the branch's D800–D899 block.
  10. **Seven checks, not ten** (lead): items 47p.1–47p.2 and 47p.6–47p.7 share a check, and the close's fixes are
      proven by the phase run, so the test time is about 70 min with a 38-minute phase run (§7).
  11. **Props in structure grids are stamped into the grid** (owner, 2026-11-29, on reading the plan: a world-grid
      stamp leaves the grid's own walk graph blind to furniture, sits a cell off in a turned house, and must be
      rewritten whenever the house moves). P3 widened to a per-grid overlay; the lattice is chosen by where the
      object's middle stands, as a portal prop joins the opening it stands in. About 3–5 more agent hours in 47p.4
      and 47p.5.

- **2026-11-29 — 47p.0, defaults chosen, owner to confirm** (item agent): (1) **the seams**: the host's props
  (lit shapes, grid stamps, portals: `WorldProps`), the view's kit pieces (`ChunkKits`), the draws' looks and texture
  arrays (`WorldLooks`), the streamer's reads from its source (`StreamSource`); each is a part 47p touches or sits
  beside, and each holds state nothing else writes. (2) **The model draw cut is not split out now**:
  `createModelsRealization` holds no distance cut to move (its LOD switch is `lod-switch.ts` already); 47p.5 puts
  the cut in a module of its own and calls it. (3) **A cover column's reach for keep-clear boxes is 8 m**
  (`SURFACE_DISTANCE_CAP_M`), the reach the stream already marked columns by; 5,000 made boxes give the same bytes
  with it, and fewer metres (0) do not. (4) **The Scene view names a structure's keep-clear box
  `structure:<object id>`**, apart from the same object's model box. (5) D849 moved to `audit-closed.md` now (the
  row asked it), not at the phase's end.

- **2026-11-29 — 47p.1, defaults chosen, owner to confirm** (item agent): (1) **the rows in a module of their own**
  (`role-rows.ts`, no imports), so a test mocks one module and every consumer is made from its table; the real table
  holds no cover row yet. (2) **A held far cell is whole** (shape 15, as a construction parent is intact), so a crown
  that held level 1 holds level 2. (3) **Ground too thin to round to a level holds nothing**, so the prop cells over it
  take the parent (bodies first only where they hold). (4) **Structure stamps read the `regions` column**: a cover cell
  in a structure grid stamps as open (no room closed, and so no light stop through the world's stamp either: a stamp
  class is one for both); 47p.4–5 decide what a table in a house stops in the world. (5) **The far faces are left as
  they were** (every cell with a material that is no medium is built, an opening's too), so a cover cell is built far
  at any level, also at a 0.5 m bake (level 0 cells; partly covered cells by their density). (6) **The roof words read
  the near rows at every level** (a far-only body beside a roof is open to its words). (7) **Sun heights' far half
  reads the far bricks as drawn**: once 47p.2 adds the row, forests in the bricks shade the far sun heights (a
  lighting change the owner left for after the merge): flagged for 47p.2 to keep or cut.

- **2026-11-29 — 47p.2, defaults chosen, owner to confirm** (item agent): (1) **an opening keeps its cell** against a
  prop, as a body does (P3 names air, a liquid and a gas as what a prop takes; an opening is a portal's gap). (2) **A
  base cell that is itself a prop** (an export's flattened cells under a live overlay) meets the overlay's by the
  two-props rule. (3) **A grid's overlay is listed in its grid entry** as `props: { regions }`, the world grid's field
  in the same form; a command's save keeps every listing as it was, and keeps a grid entry that holds only an
  overlay. (4) **A prop of coverage 0 is not refused** by the checks (it is written as air, as a gas of density 0 is);
  wetness on a prop is refused by a table predicate (`isDryRole`: a gas or a cover row), the error naming the row.
  (5) **Strokes may still name the prop role**: the edit command refuses no assigned role, and refusing one would be
  a command change; 47p.4's writer is the one meant to write prop cells. (6) **An overlay is opened whole** and checked
  cell by cell when read (a stand of props, not a world's ground). (7) **The keep-out of far light is stopped**: the
  sun heights' far tops and the walk's far nodes read the drawn bricks, which hold no role, so no table read keeps a
  forest out of them; nothing changes until 47p.4 writes an overlay (D854, for the owner).

- **2026-11-29 — D854, the lead's default, owner to confirm**: the far bricks build prop cells (P1b, the owner's
  "forests and rocks show in the far bricks"), and the sun heights' far tops and the light walk's far nodes read
  those bricks with no role in them, so once 47p.4 writes props, forests past the detail ring shade far light.
  §10 q4's default ("light past the detail ring sees no props") cannot be kept by a table read; keeping it would be a
  lighting change, which the owner put after the merge. **Default chosen: forests shade far light as the bricks
  draw them; no lighting code is changed in 47p**; the acceptance page asks it, and the lighting revisit after the
  merge owns D854.

- **2026-11-29 — 47p.3, defaults chosen, owner to confirm** (item agent): (1) **homes**: the stamp's format and the
  resampler in `@thirdlight/voxel` `prop-stamp.ts`, the voxelizer in project-model `prop-stamp-build.ts` (it reads the
  GLB), the import product in workspace `prop-stamps.ts` (the backend may not import voxel or project-model values),
  made in the backend's one model import queue after the distance bricks. (2) **Closed or open** is per primitive:
  every edge shared by exactly two of its triangles once welded by place; a closed shape split over primitives counts
  as open surfaces. (3) **An open surface's share** is its triangles' area inside the cell over the cell's face (one
  card spanning a cell covers it), times the alpha, summed and held to 1; a card lying on a cell face counts in both.
  (4) **Mean alpha** is over the whole base colour texture of the file's own glTF material (a cut-out: the share kept
  at its cutoff; a blend: the mean), not the texels the cards' UVs use, and not an asset's material map; a texture
  that does not decode gives the factor (logged). (5) A closed part's cover is weighed by its alpha too; the rule for
  a model without `_COL` reads the fill alone. (6) **Part bit** 1 where open surfaces give more cover than closed
  parts; a whole cell's material by the part bits of the solid stamp cells overlapping it, a partial one's by its
  non-empty samples; a tie the solid. (7) **The overlap** is exact (separating axes of the turned, scaled stamp cell
  against the lattice cell), not the turned cell's bounding box, which would add cells past the edge allowance; a
  touch under 10⁻⁷ of a cell is none. (8) **A stamp holds at most 2²⁴ cells** (16 MB, a 32 × 32 × 16 m model is half
  of it): a per-object memory bound, not a count; a model past it is not stamped and the import log says why.
  (9) **One stamp per model file, all its pieces**: an object showing one `piece` of a file is 47p.4's to decide.
  (10) The thin-trunk proof also runs at **scale 0.3**: at 0.6 the stamp's touch rule already makes the solid 0.15 m,
  wider than a cell's sample spacing, so a point-sampling resampler passed there too; at 0.3 only the overlap holds it.

- **2026-11-29 — 47p.4, defaults chosen, owner to confirm** (item agent): (1) **the overlay is on no line of strokes**:
  its write (`writeProps`, `NO_STROKE`) follows each command, undo, redo and re-import from the records, so it is
  never undone or redone itself (default 6). (2) **An object's middle** is its stamp's box placed at its transform; the
  grid's box is its generator's cells (`box(def)`), not the chunks its files hold. (3) **A scene naming several voxel
  worlds stamps nothing** (one world, as a spline's). (4) **`stamp` is a boolean** (`true` as absent), as the
  Inspector's switch writes it. (5) **The first stamp's materials** are named `<model> solid` and `<model> cover`, each
  the mean albedo (factor × texture mean) of the closed or the open render parts weighed by triangles, both made for
  a model of one kind; run after the command and grouped into its undo step, the answer's `followed`; a refused one
  takes back those made, and the model is stamped once they can be made. (6) **The undo group goes through the
  structures' step** entry by entry, so the overlay follows each. (7) **A re-import by any path** (files check, MCP)
  is followed from the feed's `publishAsset` change, after the answer, its records before being today's with the
  change's previous record. (8) **`voxelStamp` ships** in the runtime manifest's asset row, where 47p.5 tells a stamped
  object in an export. (9) **An export's flattened regions** are written into `cache/voxel-flat/<world>/`. (10) **The
  command for P4's field** is `setAssetOptions` `voxelStamp` (null clears it). (11) A transform the resampler refuses
  (a zero scale) stamps nothing.

- **2026-11-29 — 47p.5, defaults chosen, owner to confirm** (item agent): (1) **How the running world knows a stamped
  object**: P5's rule (`isStampedObject`) and its model's `voxelStamp` (set on its first stamp): the worlds' ports name
  the build's stamped models (`stampedModels`, from the asset facts, which now copy the catalog entry's `voxelStamp`:
  P4's field where the simulation reads assets from its first step), the adapter's model rows say `stamped`, and the
  Scene view reads `voxelStamp` from `queryAssets`' summary (echoed as `lod` and `occluder` are). No field is new; a
  model whose stamp could not be made has no `voxelStamp` and stays a lit prop. (2) **The draw cut's reach** is the
  world's level-0 ring as its streamer resolves it at the page's quality level (`worldLevelRings`: the level-0
  distance, never inside the collision ring), measured across the ground from the camera to the object's origin; only
  the entity's own drawables leave (its children and lights stay); objects of a scene naming one voxel world only,
  spawned objects never (the overlay never stamps them). (3) **The light stop reads undrawn cells at level 0 only**;
  the solid stop (picks, `raycast` solid) reads none, as they occupy nothing drawn. (4) **A grid's stamp** adds a cover
  cell's coverage to the world cell's light byte under every rule (the share rule with its stopping samples; a
  conservative rule's byte, 0 or 255, else the cover's share) and never a class. (5) **Cover keeps off** where the cell
  right over the surface is a whole prop cell. (6) **The content closure** carried no `voxelStamp` (47p.4's "ships"
  held for the v4 rows only): added with the closure's model extras moved out of the ratchet function. (7) **The
  bench stand** sets its own stamp materials at voxel ids 200–202 (D855), and the bench reads the play diagnostics'
  runtime section alone (the whole answer outgrew the 16 KiB relay bound with the stand, and its trim drops the
  world's row first).

- **2026-11-29 — 47p.6, defaults chosen, owner to confirm** (item agent): (1) **homes**: the set's arithmetic and its
  files' formats in project-model `large-plants.ts` (pure), the voxel source read point by point beside the box form
  (`voxelPointScatterSurface`, `voxel-dressing-source.ts`: the same grows, keep-off and share rules; the surface
  fields' per-point form, so a 100 m spacing holds no box of its reach), a tile's job and the files in workspace
  `voxel-plants.ts` (the world read as the far build reads it, `FarWorldSource` with its overlays left out, a bounded
  number of decoded chunks held), the follow-up of a step in `plant-commands.ts`, the override ops in
  `voxel-plant-ops.ts`; the tile jobs are the far cache jobs' fourth kind (`FarCacheJobs.plants`, `plants` messages
  to the far cache worker's threads). (2) **A plant stands upright**: P6 holds a yaw and no lean, so a species'
  `align` is not read. (3) **The highest surface of a column** only (as the stored scatter reads), every structure
  composed into the world's cells as the far build composes it (so a roof is a surface; a roof material names no
  dressing). (4) **Hand-placed props keep plants off by their whole cells in the world lattice** (the cover's rule: a
  whole cell over the surface); a prop in a structure grid keeps none off. (5) **A tile is made whole** when its inputs
  change (not only the candidates near the change): its list comes out the same where nothing moved, and only then is
  it written. (6) **Every tile of every world is made again when the worlds' large table changes** (any dressing's
  large species, any material's dressing), not only the tiles holding the changed material. (7) **A structure grid's
  hand edit makes no tile again** (a grid stroke's world box is empty); a structure written, moved or deleted does. (8)
  **An added plant is named `+<n>`** by its place in `added` (no id is stored: P6's entry holds none), and erasing one
  renumbers those after it. (9) **`plantsAdd` checks the form only**: a dressing or species the project lacks stamps
  nothing (as a species whose model is missing grows nothing). (10) **A model of a large species gets its first
  stamp materials** with the objects' (`firstStampCommands`), once a world's materials grow it. (11) **The overrides
  file is written in the world's staged write** (its bytes before and after in the step's record, the manifest's
  revision moving), not stamped for changes from outside; the tile lists are written outside it (replaced whole, as
  the far cache's files), never undo records: a step makes them again from the same inputs. (12) **The 1 km² bench is
  on the slow list** (14 s, a real-scale world) and drives the backend's own worker script, bundled.

- **2026-11-29 — 47p.7, defaults chosen, owner to confirm** (item agent): (1) **the plants are a source of the stored
  scatter's path** (`StoredScatter.setCells`: cells made by the caller, a 256 m tile each, groups of 2,048 m), not a
  path of their own: the same sets, worker preparation, model LODs and table rows as a terrain's stored trees.
  (2) **Only the plants within the detail reach are handed over**, a tile's cell at a time, by the stamped objects'
  reach and cut (`StampedDrawCut.reachOf`, `cutBeyondReach`); the stats count a plant drawn when it is within the reach
  (a species the page lacks draws nothing). (3) **The shipped block** is a flat list after `far` and `grids`, by
  tile (z then x), each plant `{dressing, species, at, yaw, scale}`: no key or name (overrides never ship). (4) **The
  Scene view reads** `…/plants` when a world opens and `?tiles=` for the tiles a change names (`plantTiles` on the
  overlay write's answer and the feed, from the plants before and after the step); a step that changes plants but no
  overlay cell (a species whose model has no stamp) names nothing. (5) **Play reads a world's plants once**, when its
  first draws arrive (no feed in Play, as for its region files). (6) **Plants cast no key-light shadow** (a dressing's
  species, as cover; lighting left alone). (7) **The bench's woods are placed around the cover run** (`run.mjs
  stand-woods place|remove`), not inside it: naming their dressing makes every tile of the 8 km town again (D857),
  longer than a picture run's step may wait; their ground names only the large species, so no grass grows there.

- **2026-11-29 — 47p.8, defaults chosen, owner to confirm** (item agent): (1) **D857's tiles come from the region
  files' chunk palettes** (every material a chunk holds, buried ones too, so never fewer tiles than the surface
  meets), held in the backend's memory by file and read again when a file's size or time changes: no stored list
  (a per-tile material list would be a new file); a structure grid's materials count over its whole placed box.
  (2) **A material changes** when the large species its dressing holds (with their places in the list, which the
  keys name) differ, or it names another dressing with large species; a cover-only edit changes none. (3) **The
  pick meets a plant by its whole cells** (the walk's light stop, asked by the pick's `props`), and takes the plant
  standing nearest that point within 2.5 m across the ground: a crown's partial cells are passed, so a click on a
  crown picks by the ground under it. (4) **"Move by the gizmo" is a drag of the plant's foot over the ground**
  (a ring at the foot, one `plantsMove` at the release), its turn and size typed on the rail: P6 holds a plant
  upright on its surface, and the object gizmo would lift it off the ground. (5) **The editor's plants route
  names each plant and the hand edits per tile** (`ids`, `moved`, `erased`); Play's locator and a build are never
  told (a route's answer, nothing stored). (6) **Plant overrides are sent as voxel world ops** with no project
  revision, as a stroke is (the first E11 take found them refused with `revision_conflict`). (7) **A large species
  on the card hides the lean** (a plant stands upright). (8) **The Stamp section's cell preview is cut** (§7's
  order, the first cut after the art): the section sets and clears the two materials and says what the cells do.
  (9) **The Basic Kit's large plants**: a 5.1 m broadleaf tree (a trunk `_COL` of 0.2 m radius, 2.6 m), a 1 m bush
  (stems `_COL`), a 1.7 m rock (its own low hull as `_COL`); faceted crowns (the kit's painted low-poly look, no
  cards); the rock's normal and colour baked from a sculpt at 512², the bark's grooves in the plants' 256² atlas;
  the **Woodland** dressing grows them with grass (trees 7 m apart, bushes in noise patches, a rare rock, none in
  water, on steep ground or near construction); no starter-ground button for it. (10) **The bench's cover run takes
  the kit's cover-only dressings** (the Woodland is the large set's).

- **2026-11-29 — the independent review** (a fresh agent that built none of it; read only, `dbb36605..ee9ee4d3`+docs;
  the lead's actions after it: must-fix 1–5 given to the close's fix agent, with D859 and D862 fixed there, D858's
  dropped error reported there and its whole rebuild left open, D860 and D861 opened; the five questions folded into
  the acceptance page). Its page, condensed by the lead:

  **Verdict: 47p can close after a short list of fixes. No stored format beyond P1–P6, but one shipped field goes past
  P4's approved text and was never stopped for the owner (`voxelStamp` in the runtime manifest's asset row). The
  owner's rules hold in the code. Two real defects in the overlay's bookkeeping. Mostly honest.**

  **Must fix before close:** (1) history comments: `runtime/src/voxel-worlds.ts:281` ("P5's rule"),
  `tools/voxel-bench/large-plants.test.ts:111` ("The 47p.3 sapling check"), `picture-list.test.ts:12`,
  `world-host-grids.test.ts:18`; "until the rings phase" in `stamped-draw-cut.ts`. (2) `workspace/src/voxel-worlds.ts:866`
  claims a failed save is put right by the next write (it is not: only changed placements are rewritten), and
  `structure-commands.ts:303` drops the overlay writer's error so the command answers ok. (3) Copied constants:
  `world-mode.tsx:486` hard-codes `DRESSING_LIMITS.scale` and 360; `prop-stamp-build.ts:36` `COVER_STEPS = 15` copies
  `PROP_STAMP_COVER_MASK`. (4) The "own scale" proof is one-sided: the HTTP test checks a plant's expected whole cells are
  present (a plant stamped too large passes); the bench test builds its placement itself and never goes through
  `propPlacements`. The code is right (`voxel-props.ts:139-142`); the proof should compare a lone plant's cells for
  equality. (5) Texts: D857's closed row omits that the 12 s run made no tile; §9 47p.8 says three bushes, its read four.

  **Defect rows proposed:** D858 (M) the overlay is written only as a step's difference and a refused write is dropped,
  so it can stay out of step with the records; nothing rebuilds it whole. D859 (M) "stamped" read from `voxelStamp`
  being present, not from a stamp existing: a model over the stamp's cap with materials set loses its light shape and
  keep-clear box and is cut past the reach with no cells in its place. D860 (M) a large species added to a widely used
  material still remakes nearly every tile inside the command step (311 s on the town; D857's fix helps only materials
  in few places). D861 (L) hand-added plants are named by their place in the list and renumber on erase; plant ops
  carry no revision. D862 (L) the Plants rail picks within a fixed 2.5 m whatever the plant's size.

  **Owner questions:** (1) D854's default: forests in the far bricks shade far light; no lighting code changed (the diff
  agrees: only level-0 undrawn cells and the grid stamp). (2) `voxelStamp` shipped in the runtime manifest (P4 approved
  it on the asset record only; missing from `format-versions.md`). (3) The stamp's 2²⁴-cell cap (about 32 × 32 × 16 m):
  cliffs and big rocks silently not stamped. (4) Rule-grown plants cast no shadow; a hand-placed copy does. (5) Strokes
  can still write role 11 into the base world.

  **Notes:** stored things judged (`stamp`: P5; the tile and overrides files: exactly P6; the `plants` block: P6; the
  route's ids: an answer; `cache/voxel-flat/`: a derived cache; `voxelStamp` in the content view changes project
  digests once set). Rules held: cover writes no voxels; plants are never scene objects (asserted over HTTP); the lattice
  from the middle (`latticeAt`); a table in a 30° house seen by the grid's walk graph and light stamp (real workers and
  Rapier); no lighting file changed beyond the level-0 undrawn read. Partial cells of coverage 8–14 stop light fully as
  body partials do (`walk-sources.ts:139`): P1's "1 − coverage" holds below 8. Limits: spacing 100 m is the core's;
  two voxel materials per stamped model in 4,095 ids is a soft ceiling of about 2,000 models, failing silently
  (`prop-commands.ts:163`). Copies: one composition, one draw-cut rule; the overlay follows records and copies no
  `StepWrites`. Sizes: ratchets unchanged; the four classes at 68; workspace `VoxelWorlds` went 77 → **80** members
  (split first next phase); `light-shots-cli main` held at 400; `makeSessionRoutes` 394 → 397. Tests: no `vi.mock`, no
  skips, one `spyOn(performance.now)` for determinism, timings logged never asserted. Honesty: five claims checked, all
  hold but the bush count. Art: budgets, three LODs, `_COL`, baked normals, KTX2 and sizes reported; the rock's 512²
  bake blocky up close.

  **Still needs the owner's eyes:** anything in motion (the pop at the cut, the trunk gone from 1 m up, walking a
  stamped forest, bodies on rough collision); Add on the Plants rail with a real pointer; the Stamp section and the
  Rules rail's large lines in a browser; kit plants in Play, an export, at night, in wind; forests' colours in the far
  bricks (L28 a pale blob); D856's specks; the light round stamped trees; E11's 2 Problems; an existing scene's Static
  props now stopping light and walkers.

- **2026-11-29 — the phase run's memory cap, the lead's default, owner to confirm**: the first phase run at 8b1da37c
  was killed by the gate's 12 GB cap in its unit step (build and lint green; about 170 of 1,040 files done; every
  slow-list file had finished). 47b's run had peaked at 10.9 GB. Measured one shared worker alone: the new HTTP files
  peak at 780–790 MiB, as the older water and fog files do (829), so no file leaks; the suite's total under six
  workers outgrew the cap. **The gate's default cap is raised to 14 GB** (`tools/gate.sh`; the host keeps about 28 GB
  free; staging starts only after the unit step). The killed run counts in the test time; the phase run is made once
  more on the same code with the new cap, not to see whether it passes. The second run (d1386162) was green on unit (1,032 files, peak 12.9 GB) and boot, and RED at
  once on perf and pictures: the benches refuse a cap above `MAX_CAP_BYTES` (`tools/perf/memory-cap.mjs`, a second copy
  of the gate's 12 GB the lead had not changed). Both now say 14 GB and name each other; the phase run is made a third
  time on the final code, so one run holds every step.

## 9. Results

### 47p.0

- **three.js release check (2026-11-29):** `npm view three versions` and `gh release list -R mrdoob/three.js` both end at
  0.187.0 / r187 (2026-10-30), the pinned version. No newer release, so no notes to read against
  `docs/three-upgrade-checklist.md`: no hook, pixel or fix to assess. Not updated.
- **Splits** (members by `tools/check-size.mjs`'s count, before → after; nothing in `tools/size-ratchet.json` changed:
  none of these was on it, `createModelsRealization` stays at 973):
  - `VoxelWorldHost` 80 → 68: the props part to `runtime/src/voxel-world-props.ts` (`WorldProps`: the lit shapes by
    object, the channel, the portals, the grid stamps' rule, sampling and spans, the light walk without stamps,
    `coverageAt`); the four memory-report unregisters as one list; the one-line `collisionFeed` inlined. Why: 47p.4–5
    add stamped props beside exactly these, and the host keeps the stream, bodies and `ctx.voxels`.
  - `VoxelChunkView` 80 → 68: the kit pieces to `three-adapter/src/voxel-chunk-kits.ts` (`ChunkKits`: the kit set,
    crack layers, a draw's piece runs and their place, the batch flush). Why: pieces read only the instance words and
    where a draw stands, never its surfaces, grid region or seams.
  - `VoxelWorldDraws` 80 → 68: the material tables and texture arrays to `three-adapter/src/voxel-world-looks.ts`
    (`WorldLooks`, with `capVoxelArrays` and `VoxelTextureResidency`). Why: they hold nothing of a world; 47p.4's
    stamp materials arrive through them.
  - `VoxelStreamer` 80 → 68: what it reads from its `ChunkSource` to `voxel/src/stream-source.ts` (`StreamSource`: the
    read order, reads in flight, first loads, decodes, landing, refresh reads and swaps; the chunk record and its
    helpers). Why: 47p.4 composes the source; the streamer sees chunks land and swap.
  - `createVoxelSurface` 396 → 369 lines: the table write to `writeMaterialLooks` (same file).
  - Behaviour unchanged: the derive was not touched (no digest run needed). By hand before the check: 17 unit files
    of the touched classes (127 tests) and the streamer's bench files `stream`, `world-host`, `structure-grid`,
    `relief-ring`, `walk-feed`, `collision-ready` (45 tests) green.
- **D849 fixed** (`voxel/src/cover-stream.ts`): `setClear` takes the boxes with their props' ids (`CoverClearBoxes`;
  runtime, Play and the Scene view pass them) and diffs by id; when the list changes the boxes are binned once by the
  columns each reaches (`binClearBoxes`, `clearBoxColumns`: the same 8 m the marking uses) and a column's job gets
  its own bin (none: no `clear`). `clearedByProp` already ran after the material test's exit
  (`voxel-dressing-source.ts`: `grows()` first), unchanged. On the made world (16 columns) with 5,000 made boxes over
  a 400 m square: bins of 25–48 boxes, every column's bytes equal to the whole list's, 325 points kept clear, box tests
  (the list's length reads in `clearedByProp`, counted) 1,212,528 against 160,655,589.
- **Tests** (`tools/voxel-bench/cover-stream.test.ts`, two new): a column's job input holds exactly the boxes within
  its reach, a box moved far off asks nothing; the same bytes binned and whole, with fewer than a twentieth of the box
  tests. **Broken on purpose**: the whole list handed to every job: both red (5,000 boxes against 38; the jobs' box
  tests as many as the whole list's, 160.7 M); a reach of 0 m: both red (column 2,1's meadow bytes differ); boxes never equal by id: the cart test
  and the reach test red (26 and 48 jobs where 22 and 32 were).
- **Gate**: generators, `npm run build` (79 s), `npm run lint`, `node tools/check-docs.mjs` by hand, green;
  `tools/gate.sh check` 266 s RED (`tests/voxel-texture-residency.test.ts` imported `capVoxelArrays` from its old
  file; the import fixed); `tools/gate.sh check --failed` 39 s GREEN. Test time 305 s.

### 47p.1

- **The table** (`packages/voxel/src/role-rows.ts`, the rows and their kinds; `role-traits.ts` the predicates and
  lookups): `body` split into `nearBody` and `farBody`; `blocksWalkers` and `collides` take `true`, `false` or `whole`;
  `regions`; shape `cover`; mip kind `far`. Rows 0–10 hold the same answers (`nearBody = farBody = regions` = the old
  `body`). `checkRoleTraits` now checks what the derive carries (§2 of the design page: a near body is all of them;
  open space none; a cover row is open to the regions, one shape for walkers and collision, held far by `far` after
  every other body's rank) in place of refusing any row that differs from `body`.
- **The derive**: `Neighbourhood.level` (set where its cells are filled and by `deriveChunk`/`deriveCollision`;
  `openRolesAt(level)`: near rows at 0, far rows above) read by the placeholder rules, the terrain rules' fill, the
  hole test and the shader data; `ASSEMBLY_CLASS.prop` (6) for cover rows; `propForm`: level 0 `FORM_PROP_WHOLE` (box,
  base `FORM_BASE_UNDRAWN`: no face, hides none, not `FORM_HOLE`) where `roleBlocksAt(role, shape 15)`, else none;
  a coarser level `FORM_BODY` where drawn far. Render occupancy (and so the regions and the walk) never holds a prop
  cell; light coverage is its density at level 0 where it stops light, 0 above; `LightOut.undrawn` (a bit a cell)
  only where a unit has prop cells, so the canonical bytes are unchanged without them. The mips: `MIP_FAR_ROLES`,
  `MIP_FAR_HOLD_SHAPE` 8. `changeFeeds`: open space ↔ cover cell, or a cover cell's role or shape, feeds
  `COVER_FEEDS` (collision, nav, light; with a medium's part where one leaves or comes), a cover cell's material the
  shader data (the levels' colour). Grid stamps read `regions` (§8 47p.1 (4)).
- **Rows 0–10 unchanged, measured**: 47b.0's one-off digest file (`role-before-after.tmp.test.ts`, kept in
  `~/.cache/thirdlight-phase47b/work/47b.0/`; the values loop widened to the eleven roles), run on the tree at
  1dabaa3a (`before.json`) and after (`after.json`, again after the last change to `record.ts`), copied into
  `tools/voxel-bench/` for each run and removed: the town (128 m), the hills and the hard-case row, each chunk under
  four rule sets and as sections, the mips to level 3 under two, far bricks from faces at two scales, the value-level
  answers; 694 entries (47b.0's 688 digests), **0 differ**. A Python diff of the two JSON files, key by key.
- **Tests**: `tools/voxel-bench/role-traits-prop.test.ts` (5, new; the rows module mocked with a prop-like row on
  value 11, name null so the record still knows eleven roles): the lookups from the row; the hand-built derive (ground,
  a wall, a five-cell trunk, a crown of 18 cells at cover 5, a rock, a cell against the wall) under the placeholder,
  terrain and edge rules: drawn and open parts byte-equal to the world without props, per cell collision, walk block,
  light and `undrawn` as built by hand, standing on the rock and the trunk; the mips at levels 1 and 2 (crown held in
  material 6, trunk dropped; the half rule and its edges) and the level-1 node drawn with no occupancy, no light, the
  walk's light and solid stops passing it; the feeds; all 16 values through the derive near and far and the
  placeholder class. `role-traits.test.ts`: new columns for rows 0–10 and 11–15, the new refusals. `gas.test.ts`: the
  gas row's new columns. **Broken on purpose, each once**: a whole prop drawn near (`FORM_BODY`): 3 red; the far
  hold at 9: the mip test red; no cover feeds: the feeds test red; prop cells render solid: 3 red; the regions check
  removed: the refusal test red; the prop's material in the near shader data: 3 red.
- **Green by hand** (no `tools/gate.sh check`: it is 47p.2's, with this item's): `npm run build` (87 s,
  check-role-traits 1,760 files), `npm run lint`; `packages/voxel/src` (44 files), `role-traits`, `role-traits-prop`,
  `check-role-traits.test.mjs` (the build check's own test, unchanged and green), `gas`, `case-forms`, `kit-cases`,
  `edge-cases`, `open-regions-town`, `edits`, `coverage`: 474 tests; `derived`, `mesh-cases`, `surface-fields`,
  `collision-ready`, `kit-house`, `voxel-chunk-view`, `voxel-light-volume-rooms`, `walk-feed`: 102 tests.
- **Left for later items**: the walk's light stop reading `light.undrawn` (47p.5); the real `prop` row, the
  spec text and the derived version (47p.2).

### 47p.2

- **P1, the row** (`role-rows.ts` row 11, `record.ts` `VOXEL_ROLE.prop` = 11, `VOXEL_ROLE_COUNT` 12): 47p.1's test row
  made real (`prop`: not drawn near, drawn far, stops light, walkers and collision `whole`, no regions, shape `cover`,
  mip `far` at rank 10). Wetness refused as a gas's by a table predicate (`isDryRole`: a gas or a cover row) in
  `heldWetness`, `checkVoxel`, `checkRecordValue` and the edit command's voxel; the errors name the row.
- **P3, composition and files**: `composePropValue`, `strongerProp`, `isPropOverlayValue`, `checkPropOverlayValue`
  (`@thirdlight/voxel` `prop-overlay.ts`); the manifest's `props: { regions }` (world grid after `regions`, a grid's in
  its entry), parsed, written in order and left out where absent (`voxel-world-manifest.ts`, `propsFolder`), kept by a
  command's save (`voxel-worlds.ts`); `openPropOverlay`, `writePropOverlay`, `checkPropOverlayStore` (workspace
  `voxel-world-props.ts`). Nothing but tests writes an overlay (the writer is 47p.4).
- **Derived 35 → 36.** A world without role 11 derives as before, measured: 47p.1's one-off digest file run on this
  tree against 47p.1's `after.json`: with the version held at 35, 694 of 694 equal; at 36 the 680 that carry the
  version differ by it alone. The existing stored-digest tests stayed green in the check.
- **Lighting kept, one part stopped (D854).** The walk's coarse levels pass prop cells (47p.1) and the near sun heights
  read the sky columns (no regions), so neither changes. The sun heights' far tops (`farBrickTops`) and the runtime
  light walk's far nodes (`FarWalkNodes`) read the far bricks as drawn, a distance field with no role in it, which
  P1b's far faces build from prop cells: no table read keeps a forest out of them. Nothing writes prop cells yet, so
  no light changes today; once 47p.4 does, forests shade the far light unless the owner accepts it or a lighting
  change builds those reads without props.
- **Tests**: `role-traits-prop.test.ts` on the real row (the mock gone; 12 tests): the row and its answers, the
  hand-built derive under three rule sets, mips (a crown at 1 m and 2 m, a one-cell trunk dropped), feeds, all 16
  values; new: a prop value through the checks, codec and a stroke's voxel; composition on made cases (air, liquid,
  gas, ground, a damaged wall, an opening, two props both ways); a stand of nine trees composed into the test town
  (trunks whole, crowns at 9): no mesh, pieces, occupancy, regions with their sky columns or shader data changed in
  any chunk round them, a box and a walk block in each whole cell, light by coverage, a walker on each trunk; the far
  faces at ×2 and ×4 carry the crown's material only with the stand. `voxel-world-props.test.ts` (4, new, real files
  and `VoxelWorlds`): both listings and the bytes round-trip, each overlay read in its lattice (grid id 3 in its
  header), a command's save keeps them, a world written before reads and writes as before (format 2 too), malformed
  listings, a ground cell and a file of another lattice refused. `role-traits.test.ts` (twelve roles, prop's
  refusals on the real row) and `gas.test.ts` (count 12) follow the row. **Broken on purpose, each once**: a prop
  holding wetness: 1 red; a prop taking a body's cell: 1 red; the higher material winning: 1 red; any value an
  overlay value: 2 red; the row stopping no light: 3 red; far faces skipping prop cells: 1 red; `props` not written:
  2 red; a save dropping a grid's `props`: 1 red; the listing not parsed: 1 red; an overlay not checked when read:
  1 red; `props` written for every world: 1 red. Restored after each.
- **Gate**: generators by hand (no change), `npm run build` (88 s, then 24 s after the docs), `npm run lint` (98 s),
  `node tools/check-docs.mjs`, green; `tools/gate.sh check` 263 s GREEN at 1b28b374 (unit 992 files, boot 5), the
  one check for 47p.1 and 47p.2. Test time 263 s.


### 47p.3

- **What was built.** `@thirdlight/voxel` `prop-stamp.ts`: `PROP_STAMP_VERSION` 1, `PROP_STAMP_CELL_M` 0.125, the
  byte's bits, `encodePropStamp` / `decodePropStamp` (`TLPS`), `propStampBox` (the lattice cells a placement can
  write) and `resamplePropStampInto` (one placement into one chunk's cells, keeping the stronger prop): what 47p.4
  needs and nothing else. Project-model `prop-stamp-build.ts`: `buildPropStamp`, `modelAlphaSources`,
  `materialMeanAlpha`, `pngAlphaTexels`; `readModelGeometry` names each primitive's material index, and
  `modelCollisionPrimitives` is exported. Workspace `prop-stamps.ts`: `propStampKey` (importer `prop-stamp`, the
  version, the file's digest), `propStampBlob`, `ensurePropStamp`; the backend's model import queue makes it after the
  bricks with its texture decoder (PNG, JPEG, WebP, KTX2). The `stamp` edit kind is untouched. Spec text: format
  spec §3.2 *The prop stamp* and the §3.8 row, `format-versions.md`, design page §2.
- **Test models** (GLB written by `tools/voxel-bench/prop-stamp-models.ts`): the thin trunk (a 0.15 m trunk 3 m tall,
  its `_COL` a box as wide, a 1 m crown) 7,532 B, stamp 16 × 40 × 16 (10,240 cells); the test tree, dense crown (0.6 m
  trunk 4 m, `_COL` box, a 1.5 m sphere) 8,100 B, 24 × 56 × 24 (32,256); the same with upright cards every 0.125 m cut
  to 30 % (or 100 %) of a 10 × 10 PNG's texels 4,976 B, 24 × 56 × 24; the rock with a fern card 1,628 B, 11 × 8 × 6.
- **Bake time per model, recorded (never a bound)**: in Node, warm, on the shared host: thin trunk 6.7 ms, dense tree
  15.8 ms, card tree 21.3 ms (30 %) and 16.1 ms (100 %), rock 0.7 ms. A placement's resample 1–8 ms (the dense tree at
  2×: 1,436 cells, 5 ms).
- **What the proofs found.** Thin trunk at 0.6: whole cells a row 1 at yaw 0° (4 rows: 4 cells), 2 at 30° and 45° (8),
  7 tilted 7°; every row from foot to crown holds one, each within a cell of the axis. The stamp's own rule widens the
  0.15 m `_COL` to two 0.125 m cells, so the case at 0.6 also passes with point samples; at 0.3 it does not (§8 47p.3
  (10)). The test tree: 1× 48 whole cells at yaw 0° and 56 at 30°, the 0.5× sapling 8 and 12 (1/8 would be 6 and 7;
  the allowance, a one-cell layer round the sapling's trunk box, is 20), every trunk row whole. Sweep 0.5–2.0 by 0.25
  at 30°: whole 12, 36, 56, 100, 144, 210, 304; all cells 40 to 1,436; the crown's top row follows 2 m + 7 m × scale.
  Scale (2, 1, 0.5): the trunk's whole cells 1.5 m × 4 m × 0.5 m. Card crown at 30 %: 328 cells, partial ones of
  coverage 1–5 in the cover material; at 100 % and as a sphere: the middle of the crown 13–14, a ray stopped.
- **Tests** (`tools/voxel-bench/prop-stamp.test.ts`, 11, 3 s; `tests/integration/prop-stamps/prop-stamps-http.test.ts`,
  3, over HTTP with the real backend, 10 s): the format (round trip, version, reserved bits); the thin trunk at 0.6
  at 0°, 30°, 45°, 7° tilt and at 0.3 at 30° and 45° tilted: rows, a ray through the derived light stopped at the
  trunk at five headings (passing the bare ground), the walk graph's path round it (through it without the stamp);
  the sapling; the sweep; a scale per axis; the crowns by alpha (the derive's light = the coverage's density, under
  the stop); no `_COL`: solid exactly where half the sub-points are inside, the fern's cards never; with `_COL`: solid
  exactly where a part touches, 5 mm in; the same bytes in two orders and in a `worker_threads` worker running the
  package bundled by esbuild; the import cache: made after import, by digest, equal to the file's own stamp, under
  `cache/imported/<digest>`, no other project file holds it, made again for a re-import (the editor's check files)
  with another digest, the first kept, no file of an export holds it. **Broken on purpose, each once**: whole cells
  from point samples: the rows test red (0.3 tilted, row 5 empty); alpha ignored: sparse crown red (11 ≥ 8); no
  `_COL` solid on any fill: rock red; part vote reversed: material red; overwrite in place of the stronger prop: the
  order test red; scale buckets of 0.5: rows and sweep red; the scale per axis read as x's: per-axis red; closed
  parts not filled: crowns and rock red; `_COL` touch off: the touch test red; whole cells written at 7: rows, ray,
  walker (no trunk cells left), sapling, per-axis red; the queue making no stamp: all three HTTP red; one key for
  every file: the first two red; the export shipping the stamp (as the bricks' key): all three red. Restored after
  each.
- **Gate**: generators by hand (no change), `npm run build` (29 s warm), `npm run lint`, `node tools/check-docs.mjs`,
  green; `tools/gate.sh check` 255 s RED: four structure-grid unit files and the boot check, one cause: the new
  export line in the voxel index came before `prop-coverage`'s, so the package's import cycle reached
  `structure-stamp.ts` before `PROP_SAMPLES_PER_AXIS` was set (a TDZ error at load). Fixed by placing the export
  after it, with the reason. `tools/gate.sh check --failed` 113 s: the four files green; the boot step RED with "No
  tests found" (the boot had failed at load, so the run left no failed test to rerun); the boot check run by hand the
  gate's way once: 5 passed, 26 s. Test time 394 s.

### 47p.4

- **What was built.** project-model `model-stamp.ts`: P5's rule (`isStampedObject`, `stampedObjects`: Static, a model,
  not `stamp: false`, never a `voxelPortal`, its scene's one world, its world matrix through its parents), P4's field
  (`ModelVoxelStamp`, `validateVoxelStampField`, `canonicalVoxelStamp`; in content records, the runtime manifest's row,
  `setAssetOptions`), `stampMaterialRecord`; `freeVoxelId` and `newMaterialId` moved from the editor into
  `voxel-materials.ts` (one definition); `modelColourSources`, `materialMeanAlbedo`, `modelStampAlbedo`. The model
  component's `stamp` (type, validation, descriptor, field order, null clears). `@thirdlight/voxel` `prop-source.ts`:
  `composePropCells`, `composedChunkCodec`, `ComposedChunkSource`. Workspace: `voxel-props.ts` (lattice rule
  `latticeAt`, `propPlacements`, `propChunkWrites`: the changed placements' old and new chunks made again from every
  placement there, a box index by chunk), `prop-commands.ts` (records, stamps from the import cache, first-stamp
  commands, `writePropChanges`), `voxel-props-store.ts` (`applyPropWrites`, `flattenedFiles`), `VoxelWorlds.writeProps`
  (one staged write with the manifest, the overlays listed by their files; far follow-up over the world chunks and
  under a grid where it stands), overlays in the world's state, stamps, `info` and `regionFile`; `FarWorldSource`
  composes each lattice before the grids' resample (its content key reads composed bytes, its columns include the
  overlay's); `StructureCommands` writes props last in a command's step and after every undo or redo, and follows a
  re-import (`assetChanged`). Backend: `props/` routes on the editor's origin and a play's locator; the undo group's
  entries through the structures' step; the answer's `followed`, `stepRevision`, `props`. Editor `range-world.ts`
  `latticeChunkSource`: the world's and each grid's source composed (Scene view and Play), change names `props/…`.
- **Writer's time, recorded (never a bound)**, `[props]` lines of the test, alone on the shared host: rock made (its
  stamp read, one placement) 22.2 ms of a 76.6 ms command; rock moved 5.0 ms of 18.8 ms; table placed in the house
  1.2 ms of 35.1 ms. In the check (load mean 11): 86.4, 24.0 and 2.7 ms.
- **Tests** (`tests/integration/voxel-world/voxel-props.test.ts`, 8, one backend over HTTP, about 12 s): a rock's first
  stamp makes `mat-rock-solid` and `mat-rock-cover` (terrain) and its `voxelStamp`, writes only `props/` (8 × 6 × 8
  whole cells in the solid material, in its box's chunks), one undo takes rock, cells and both materials back and a
  redo gives the folder's hashes back; a move and a scale change only the chunks it left and reaches (16 × 6 × 8 cells
  scaled), no ground file moves, two undos and two redos give each state's hashes back; one chunk read through the
  editor's route and a play's locator is the same composed bytes (a prop over its cells) and the export's region file
  holds the same cells, no `props/` shipped; the far cache's level-2 node holds the rock's material, not once the rock
  moves away (the follow-up), again after the undo; a stroke over the rock writes no overlay file; `stamp: false` then
  Static writes nothing, a second rock of the model makes no material; a table as the child of a house turned 30°
  goes into the house's overlay on its lattice (its cells x 6–9 in the house's frame, some over the back wall's cells
  in the overlay, none composed over a wall), the house moved and turned to 45° writes no overlay file, the table out
  of the door empties the grid's overlay (its listing goes) and fills the world's, an undo puts it back; a re-import
  of the rock 1 m taller (files check) adds 16 × 2 × 8 cells. Descriptor and script-access pins follow the `stamp`
  field. **Broken on purpose, each once**: composition off (editor/Play and the house: 2 red); every object in the
  world lattice (the house: 1); the first-stamp commands not grouped (2); the far build not composing (1); the export
  not flattened (1); a changed placement's old chunks not written (6); `stamp: false` ignored (1); a stroke writing
  into the overlay (1); the grid frame absolute (1); steps writing no props (6); re-imports not followed (1). Restored.
- **Gate**: generators by hand (the reference pages for `stamp`, `voxelStamp`), `npm run build` (twice: a boundary
  refusal of the editor's value import of project-model's root fixed by moving the helpers to `voxel-materials`),
  `npm run lint`, `node tools/check-docs.mjs`, green; `tools/gate.sh check` 279 s RED: `script-fields.test.ts`'s
  pinned script-access digest (the model's new optional `stamp`), re-pinned for the same schema version as the file
  says; `tools/gate.sh check --failed` 35 s GREEN. Boot 5 passed (the export runs). Test time 314 s.
- **Unverified**: the Scene view and Play drawing the composed cells in a browser (the same source function is proven
  in Node; drawing prop cells is 47p.5's). No picture is named by the row.

### 47p.5

- **What was built.** `@thirdlight/voxel`: `derivedWalkView` reads a result's `light.undrawn` cells by their coverage
  for the light stop (whole stops, partial joins the walk's `partial`, made once a result), so `packWalkBlock`'s pages
  carry them to the GPU walk unchanged; the solid stop reads none. `structure-stamp.ts`: `stampCellOfValue`,
  `STAMP_COVER_BASE` (a grid cell's byte holds a cover cell's coverage), the sampler adding that share to the light
  byte under every rule, never to the class. Project-model `voxel-dressing-source.ts`: a surface a whole prop cell
  stands on grows nothing (the row's `whole`, asked of the table); the surface fields already read prop cells as open.
  Runtime: `VoxelWorldPorts.stampedModels`, `RuntimeVoxels` leaving stamped objects out of the lit props and the
  keep-clear boxes; game-host passes the build's stamped models (asset facts) to the worker and the page's own
  simulation; the v5 facts row copies `voxelStamp`; the content closure ships it (it did not: `modelRowExtras`, out of
  the ratchet function). Three-adapter `stamped-draw-cut.ts` (`StampedDrawCut`, `stampedDrawReach`, `cutBeyondReach`,
  `applyStampedCut`), `RenderGraph.setCut` (an entity's own drawables), the model row's `stamped` (Play from the asset
  row, the Scene view from `queryAssets`' summary, which now echoes `voxelStamp`), `stampedModels` in the adapter's
  diagnostics and the play hook. Editor: the Scene view's keep-clear boxes leave stamped objects out.
- **Tests.** `tools/voxel-bench/prop-cells.test.ts` (6, new; the small stamped world moved to `prop-world.ts`, shared
  with the stamp's tests): no surface in a prop cell (every section's ground, base and pieces byte-equal to the bare
  world's) and a full collision box in each whole cell; level 0's light walk stopped at a trunk and a rock at four
  headings, the bare world passing, the solid stop passing; a sparse crown passing with a transmittance under 0.95;
  the GPU walk's packed pages holding the same stop and cover per prop cell; the cover job growing nothing in a trunk's
  columns and as much under its crown as the bare ground; the surface fields' one surface under the crown with sky;
  a table in a house turned 30° covering the world's light by its coverage under all five rules, the classes kept.
  `world-host-grids.test.ts` (3, new, a running game over files with real workers and Rapier): a stamped tree whose
  path goes round its trunk, a light ray stopped at it at three headings and not by the solid stop, coverage 0 inside
  its model's bounds (no lit prop), cover none at its foot and grown under its crown while an unstamped crate's box is
  kept clear, the prop channel empty; a body dropped on a rock's cells resting at 1.5 m (on the bare world at 0); the
  30° house with a table in its grid: the grid's own walk graph routes round it into the room, and through where it
  stood without it, longer with it. `stamped-draw-cut.test.ts` (4, new): the reach from the level-0 ring; for Play's
  given rows and the Scene view's live rows, the drawn stamped models counted against the camera's place at four
  places (7, 11, 1, 11 of 20 within 40 m), every unstamped, `stamp: false`, not Static and spawned model and a cut
  rock's child drawn; no cut with no world or two. `m3-closure.test.ts` (1 new): a build's catalog entry and facts
  carry `voxelStamp`. `bench-cover.test.ts` (2 new) and the picture list's bound (39). **Broken on purpose, each once**:
  the walk's undrawn read off: 2 red; whole-cell cover keep-off off: 1 red; cover cells adding no light to the grid
  stamp: 1 red; stamped objects kept as lit props and boxes: the tree test red (the ray stopped 1.55 m off by the
  model's box); props blocking nothing (`roleBlocksAt` whole off): all three game tests red; the render graph ignoring
  the cut: 2 red; a reach four times wider: 2 red; the closure without `voxelStamp`: red; the facts without it: red.
- **Pictures** (`~/.cache/thirdlight-phase47p/work/47p.5/pictures-3/`, read in its `read.md`; `pictures --only
  L25,L26,L27,L28`, 142 s, all settled): L27 the stand from 6 m: four trunks and a rock as models, grass and flowers up
  to their feet and under the crowns, no voxel face; the page counted 10 drawn, 0 cut. L28 from 150 m: 10 cut, 0
  drawn; the stand is a small pale cluster with green points in the far field, its materials not told apart at that
  size. L25 and L26 against 47b's: new coloured specks on kit pieces' roof and window edges (clusters 2 → 30, 1 → 11):
  the code-made test models drawn at all put them there (the same with the objects not Static; none with them imported
  and not placed): D856. The first take drew L26's pond green: a model's first stamp took voxel id 5, the town's
  water's, which no record names (D855); the bench now sets its own stamp materials at 200–202. On the way: the bench
  shots never settled because Play's diagnostics outgrew the relay's 16 KiB bound with the stand and the trim dropped
  the world's row (the bench reads the runtime section alone now), and a 10 × 10 mask texture was refused by the GPU's
  compressed format (the test mask is 20 × 20, with normals and coordinates). **The day run** (not taken): its two lit
  props are made by `benchPropEntity` without `static`, so they are not stamped and their pictures should not change.
- **Gate**: generators by hand (no change), `npm run build` (24 s), `npm run lint` (100 s), `node tools/check-docs.mjs`,
  green; `tools/gate.sh check` 278 s GREEN at e1c8490f (unit 997 files, boot 5). Test time 278 s.
- **Unverified**: Play in the editor and the Scene view drawing the cut by eye (the counts are the page's, the Scene
  view's are the same adapter path proven in Node); the light volume's look round a stamped tree (lighting is read
  as a baseline after the merge).

### 47p.6

- **What was built.** Project-model `large-plants.ts` (P6): `PLANTS_FORMAT` 1, `PLANT_TILE_M` 256, a tile's list and
  the overrides as files (`encodePlantTile`/`decodePlantTile`, `encodePlantOverrides`/`decodePlantOverrides`, strict:
  another format, an unknown field or a malformed value refused), `plantKey`, `largePlantTable` (the large species the
  worlds' materials grow), `plantReachM`, `largePlantsOfTile` (each large species through `bakeScatterCell`, size and
  turn by `scatterCandidateTurn`, now the core's one definition), `effectivePlants` (overrides applied, misfits).
  `voxel-dressing-source.ts`: `voxelPointScatterSurface`, `bakedSpeciesRule`, the share pick in one function.
  Workspace `voxel-plants.ts` (`plantCellSource`, `plantTileJob`, `worldPlantTiles`, the files), `plant-commands.ts`
  (`PlantFollow`: a step's tiles due, the hand props' whole cells, the jobs, the lists written where they differ),
  `voxel-plant-ops.ts`; `voxel-props.ts` places the plants among the objects (`PropPlant`, `plantPlacementId`);
  `prop-commands.ts` reads them with the records; `StructureCommands.voxelCommand` and its step follow a stroke and a
  plant op; `VoxelWorlds` writes the overrides in its staged save and steps them; `FarWorldSource` without overlays;
  the far cache worker's `plants` kind. Commands `plantsErase`, `plantsMove`, `plantsAdd`, `plantsRestore`
  (`VOXEL_WORLD_OPS`), their reference entries (generated) and the MCP tool text. Spec text: format spec §3.2 *The
  large-plant set* and the §3.8 row, `format-versions.md`, design page §6 rows 1, 5, 6.
- **Time and count, recorded (never a bound)**, the 1 km² plain world (plain terrain, grass, made once and cached under
  `~/.cache/thirdlight-voxel-bench/plant-worlds/`), a species of density 0.004, spacing 9 m, scale 0.5–1.5, load 1.8:
  16 tiles, **3,195 plants**, **1,522 ms** on the far cache worker's four threads (a tile 277–415 ms); stamping all of
  them at once, the overlay writer's `propChunkWrites`, 3,405 chunks in 5,186 ms. Over HTTP (35 plants on two tiles):
  the growth 108 ms of a 289 ms command; the made 2 × 2 tiles of the unit test 103–133 ms a tile.
- **Tests.** `tools/voxel-bench/large-plants.test.ts` (3; a 128 m square of the plain world round the corner of four
  tiles, on disk): the four tiles the same bytes made forward, in reverse and in a `worker_threads` worker running the
  workspace's tile job bundled, each plant in its own tile, no two closer than the spacing across the tiles; sizes over
  the [0.5, 1.5] range and turns over 360°, each plant's stamp at its own size against the 1× stamp's within the
  sapling check's edge allowance with its trunk whole in every row; a hand-placed rock's whole cells keep the plants
  off their feet. `tools/voxel-bench/large-plants-km.test.ts` (1, slow list): the 1 km² set on the backend's worker
  script's threads, two tiles the same as in this thread, the writer's time. `tests/integration/voxel-world/
  large-plants.test.ts` (5, one backend over HTTP): a dressing named by no material grows nothing; the material
  naming it grows plants on two tiles, the tree's first stamp materials made, every trunk a whole cell of its solid
  material, each plant's whole cells its own size's (sizes 0.5–1.5), the scene's objects unchanged, one undo and redo
  giving the folder's hashes back; a stroke 45 m off the grass makes its tile again and writes nothing, a paint under
  the reach writes tile (0, 0) alone and changes the overlay only near it, its undo putting both back; a moved plant's
  cells go with it and stay through a paint in the other tile, undo and redo by hashes; erase, restore, add and an
  added plant's move, each refusal (`plant_not_found`, `no_change`) and every undo and redo by the folder's hashes; an
  erased plant whose ground is painted over is a misfit, kept in the overrides, standing again under its erase once
  undone. **Broken on purpose, each once**: the surface cut at its tile (spacing across tiles red); a turn counted
  across tiles (the order test red); every size the range's least (the range test red); the hand props' cells not
  laid in (keep-off red); plants stamped at size 1 (own size red); no tile made on a table change (4 red); a list
  written though unchanged (2 red); a stroke's box grown by no reach (3 red); moves not applied (1 red); an override
  step not putting its file back (3 red); no misfit reported (1 red). Restored after each.
- **Green by hand** (no `tools/gate.sh check`: 47p.7's, with this item's): the generators (`gen-reference`: the four
  ops' entries and the MCP tool page), `npm run build`, `npm run lint`, `node tools/check-docs.mjs`; the new files and
  `voxel-props`, `voxel-world`, `scatter`, `voxel-dressing-source`, `dressing-cover`, `tool-docs` green.
- **Unverified**: nothing is drawn (47p.7): the plants' cells are in the overlay and so in the near collision, walks,
  light and the far bricks, not looked at in a picture.

### 47p.7

- **What was built.** `@thirdlight/voxel` `shipped-world.ts`: `ShippedPlant`, a world row's `plants` (add-only, after
  `far` and `grids`), its canonical form and its checks. Project-model `large-plants.ts`: `shippedPlantOf`,
  `plantsByTile`, `changedPlantTiles`, `plantTileKey`. Workspace: `worldPlants` (lists with overrides, the one read
  of them; `PlantFollow` uses it), `plantTilesAnswer`, `parsePlantTilesQuery`, `plantWorldDir`; `shippedFiles` ships
  the world's plants; the overlay write's answer names the tiles whose plants a step changed (`plantTiles`, from the
  records' plants before and after). Backend: `GET …/voxels/<world>/plants[?tiles=]` and Play's
  `/play-content/<id>/voxels/<world>/plants`; the feed's `voxelsChanged` carries `plantTiles`. Exporter: the row's
  `plants`; the bootstrap hands them to the page. Three-adapter `voxel-plants-draw.ts` (`VoxelPlants`,
  `plantSpeciesRules`, `plantTileCopies`), `StoredScatter.setCells`, `StampedDrawCut.reachOf`, the scatter host's
  `plants` and the adapter's `plants()`, updated each frame beside the stamped cut. Game-host `voxel-plants-page.ts`
  (a world's plants read when its first draws arrive, with the build's dressings), the play hook's `plants`. Editor
  `scene-plants.ts` (the Scene view's reads and the feed's tiles), Play's `playVoxelPlants`. Bench: `run.mjs
  stand-woods place|remove` (`stand-woods-cli.ts`, `STAND_WOODS` in `bench-stand.ts`), the shots' `plants`.
- **Tests.** `three-adapter/src/voxel-plants-draw.test.ts` (3, new; a real `StoredScatter` with a 2 × 4 × 1 m test
  model): a tile's rows, one copy a plant of a large species (a cover species and a missing dressing none), each copy's
  box at the plant's foot, 4 m × its size tall, its footprint turned by its yaw, the rows' ten floats; a tile's list
  changed replaces its group's set and leaves the other group's the same object, the same list sent again makes
  nothing, an emptied tile's set goes; 40 plants on a line counted drawn against the camera at five places with the
  reach `StampedDrawCut.reachOf` gives (equal to `stampedDrawReach`), the copies the same count, none past the reach,
  none with no scene naming the world. `project-model/src/large-plants-shipped.test.ts` (3, new): by tile, the
  changed tiles (a move across a tile edge names both), the row's block and its checks. `tests/integration/voxel-world/
  large-plants.test.ts` (1 new, the same backend): the route by tile equal to the lists, 401 without a token; an
  erase's and a move's answers naming [0, 0] and [0, 0], [1, 0]; overrides applied; `?tiles=` with an empty tile,
  400 on a bad query; Play's locator the same; an export over the admin route (its bundle scanned) whose world row's
  `plants` equal the route's, the tree model among its dependencies, no shipped file the overrides' bytes and no data
  file naming `erased` or `moved`. `bench-cover.test.ts`: the woods' patch on the lot's grass ahead of the near camera,
  its paint. **Broken on purpose, each once**: yaw dropped (rows red); every tile resent on a change (replace red);
  the reach ignored (cut red); the route without overrides (HTTP red, 35 against 34); no `plantTiles` (red); the
  closure without `plants` (red). Restored after each.
- **Pictures** (`~/.cache/thirdlight-phase47p/work/47p.7/pictures-3/`, read in its `read.md`; `pictures --only
  L27,L28`, 120 s, both settled; the woods placed before by `stand-woods place` and taken out after): L27 shows four
  smaller test trees behind the stand, drawn as stored copies (page: 4 plants drawn, 0 cut; 10 stamped models
  drawn), on a patch with no grass (the woods' ground grows only them); L28 cuts all of them (4 cut, 0 drawn) and the
  stand's far cluster is a little larger. **On the way**: the first two takes failed: with the woods inside the run,
  naming their dressing made every plant tile of the 8 km town again (a 0.12 a m² species about 52 CPU-minutes; the
  bench's client gave up at 560 s and at undici's 300 s header timeout); staging was set back by hand both times
  (each step the runs had made undone, the bench lamps deleted, the folders removed). D857.
- **Time and count, recorded**: naming the woods' dressing (0.015 a m², staging's town) made 1,024 tiles again in
  311 s on the far cache's threads; the paint after it made 2 tiles; `stand-woods remove` (a table without large
  species runs no tile job) 3 s.
- **Gate** (47p.6 and 47p.7 together): generators by hand (no change), `npm run build` 26 s, `npm run lint` 100 s,
  `node tools/check-docs.mjs` green; `tools/gate.sh check` 283 s GREEN at 14d60069 (unit 1,001 files, boot 5).
- **Unverified**: the Scene view drawing the plants and replacing a tile on an override by eye (the same adapter path
  proven in Node, the route and the feed over HTTP); Play reading the plants on a page other than the bench's.

### 47p.8

- **D857 fixed** (`audit-closed.md`). project-model `changedLargeMaterials` (the materials whose large plants two
  tables decide otherwise); workspace `plant-materials.ts` (`tilesOfMaterials`: each region file's materials and the
  box of chunks holding each, from its chunks' palettes, `@thirdlight/voxel` `paletteMaterials`, held by file);
  `PlantFollow.regenerate` makes again the tiles where a changed material lies grown by the reach (the larger of the
  two tables'), none for a cover-only edit; `voxelPointScatterSurface` reads a candidate's column from the top down
  (`surfaceTopDown`) to its surface, its material before any row under it. **Times, recorded (never a bound)**, the
  bench woods on staging's 8 km town (`run.mjs stand-woods place`, a fresh backend): naming the dressing 311 s
  (47p.7) → **12 s** cold (the palettes of 3,056 region files, 5.8 M chunk entries, no tile made: the instance's
  material lies nowhere yet) → **under 1 s** held (the second place); the paint after it made 2 tiles in about 2 s.
  The first form read each chunk's codec bytes with their body checksum twice: 62.7 s cold; reading the palette
  after the region's own stored-bytes check, 12.1 s. Staging left as it was (the woods removed, the far read).
- **Plants rail** (`viewport/voxel-plants-gesture.ts`, the brush tool's; `session/world-mode.ts` `PLANTS_TOOLS`,
  `largeSpeciesOptions`; `ui/editmode/world-mode.tsx` `PlantsColumn`): Pick (by a pick with `props`: the worker's
  walk by the light stop, so a trunk's whole cells are met; the nearest plant within 2.5 m), a drag of the foot,
  Delete (button or key), Restore, turn and size typed, Add at the cursor; each one override command.
  `ScenePlants` keeps each world's named plants (`near`, `nearestPlant`); the editor's plants route answers
  `ids`, `moved`, `erased` a tile (`plantTilesAnswer(…, names)`), Play's not. **Rules rail**: a large species judged
  by `dressingWhyNot`/`dressingShare` without the cover's boxes, worded as where the set may place one. **Dressing
  card**: large species with the cover's fields bar the lean, spacing to 100 m. **Stamp section** (model asset
  Inspector, `session/model-stamp-edits.ts`): the whole and partial cells' materials, one `setAssetOptions`
  `voxelStamp` each, clear; the cell preview cut (§8). `WORLD_REVISION_OPS` is every voxel world op.
- **The starter art** (`packs/basic-kit/tools/large-plants.py`, headless Blender 5.2 through `bpipe`, 20 s a run,
  three runs; manifest `packs/basic-kit/source/large-plants.json`; budgets checked by the script: a level over its
  budget or with a face of no area fails the run; vertices a few millimetres under the ground lifted onto it):

  | Asset | Triangles LOD0 / 1 / 2 (budget) | `_COL` | Size (m) | GLB |
  |---|---|---|---|---|
  | `basic-tree` (trunk, three limbs, a crown of three lobes) | 718 / 318 / 120 (900 / 360 / 120) | 28 tris, trunk cylinder 0.2 × 2.6 | 3.7 across, 5.13 tall | 192,056 B |
  | `basic-bush` (three stems, a round crown) | 324 / 132 / 44 (360 / 140 / 48) | 20 tris, stems 0.14 × 0.45 | 1.5 across, 1.03 tall | 91,148 B |
  | `basic-rock` (a sculpt decimated, no underside) | 312 / 116 / 38 (320 / 120 / 40) | 48 tris, its own hull | 1.68 × 1.24, 0.62 tall | 46,516 B |

  Textures (KTX2, mipmapped): the plants' atlas 256² colour **9,879 B** (ETC1S sRGB, from a 42,424 B PNG) and
  normal **1,522 B** (UASTC, the bark's grooves); the rock's 512² colour **28,124 B** (ETC1S sRGB) and normal
  **233,889 B** (UASTC), both baked from a 20k-triangle sculpt (cracks, chips). Vertex data: position, normal,
  UV, tangent; COLOR_0 foliage data on the tree and bush. Materials: `basic-bark` (standard, atlas + normal),
  `basic-leaves` (foliage), `basic-rock-stone` (standard, rock maps). The kit: 17 files, **3,386,445 B** (was
  2,783,311), 24 commands; the **Woodland** dressing (grass cover, tree 0.012 /m² spacing 7 m, bush 0.03 /m²
  spacing 2.5 m in noise patches, rock 0.004 /m² spacing 5 m). Looked at in the script's renders: the three in a
  row at three levels read as a low-poly broadleaf, bush and boulder; the rock's baked texture is blocky close up
  (512² over many small UV islands).
- **Tests** (new: `project-model/src/large-plants-regrow.test.ts` 4, `tools/voxel-bench/plant-regrowth.test.ts` 1,
  `viewport/voxel-plants-tool.test.ts` 6, `session/model-stamp-edits.test.ts` 3, `tools/voxel-bench/
  starter-large.test.ts` 3; added to: `world-rules.test.ts`, `own-commands.test.ts`, `packs.test.ts` (4),
  `tests/integration/voxel-world/large-plants.test.ts`; changed: `starter-cover.test.ts`, `bench-cover.ts`): a
  cover-only edit and a material moved between dressings without large species change no material; a large
  species, a cover species put in front of it, a material naming the woods: those materials; a candidate on stone
  reads its own column from row 64 down to 39 and no row under (28 reads, counted), one on grass the cells round
  it; through `PlantFollow` on 16 tiles: a tree on heath (in 2 tiles) makes those 2 and reads 16 files, a cover edit
  none, a sparser tree the same 2 with no file read again, a tree on the grass all 16 (tile jobs counted); the rail
  with a fake pick: a pick sends nothing, a drag one `plantsMove` at the cell under the release, Esc drops it,
  Delete one `plantsErase`, a turn one `plantsMove` in place, Restore one `plantsRestore`, an erased plant picked
  where it stood, Add one `plantsAdd` with the species, turn and size (none without a species), nothing in Navigate,
  the pick asked with props until a drag; the Rules rail's large species (the failing condition, the candidate
  area and spacing, the fade, no prop box); the Stamp section's commands; a plant op sent with no project revision;
  the route naming plants, the moved and the erased one, Play's not; the kit's three models (levels in budget, a
  `_COL`, on the ground, the script's bytes), its four maps, its three materials; the Woodland valid and canonical
  with no material id; the kit's tree stamping a whole trunk from its foot and partial crown cells over it, the bush
  whole stems under partial leaves, the rock whole. **Broken on purpose, each once**: every known tile made on a
  table change (regrowth red); palettes read as none (red); a bottom-up column read (counting red); cover species in
  the signature (red); a click sending a move (4 red); a drag not following the pointer (red); Delete not erasing
  (red); the large species judged with the cover's boxes (red); the pick never asked with props (red); gas and
  liquid offered as stamp materials (red); a same pick sending again (red); plant ops with the project's revision
  (red); a material id in the Woodland and a tree without its leaves' material (2 red); the rock's file in the
  tree's place (stamp red). Restored after each.
- **Pictures** (`~/.cache/thirdlight-phase47p/work/47p.8/pictures-2/`, read in its `read.md`; `pictures --only
  E1,E2,E3,E4,E7,E8,E9,E10,E11`, 100 s, all settled): **E11** the yard's painted patch with two Basic Kit trees and
  four bushes grown (the route's six plants; the read's count), grass and flowers round them, the card on Woodland with the tree species open (large,
  0.012, spacing 7, scale 0.8–1.25); the raw `screen-large-plants-edited.png`: the left tree deleted by the Delete
  key (gone from the route) and a bush dragged 7.9 m toward the house, the rail saying "moved by hand", Restore
  enabled. Wrong: the Stand view group used to frame is selected, its gizmo over the stand; no rock grew on 224 m²;
  no shadows under the plants (47p.7's default). The first take (`pictures-1`) found the overrides refused
  (`revision_conflict`: the editor sent the project's revision): fixed, default 6. E1–E10 not opened (settled).
- **Gate**: generators by hand (`gen-reference`: the four ops' entries name the Plants rail), `npm run build` (25 s),
  `npm run lint` (99 s), `node tools/check-docs.mjs`, green; `tools/gate.sh check` **282 s GREEN** at ee9ee4d3 (unit 1,006 files, boot 5; the docs uncommitted). Test time 282 s.
- **Unverified**: the Stamp section and the Rules rail's large lines in a browser (unit-tested only); Add on the rail
  with the real pointer; the kit's rock in the editor (none grew in E11); the plants at night, in wind, in Play and
  in an export's page with the kit's models; the tree's LOD switch distances.

### 47p.9 — the close's fixes

The review's must-fix list and its two fixable rows, before the one phase run (generators, build, lint and the docs
check by hand; the touched unit files run; no `gate.sh check`, the phase run runs every unit test). Each new test was
broken once against the code and went red.

- **History comments** (`runtime/src/voxel-worlds.ts` `isStamped`, `large-plants.test.ts`, `picture-list.test.ts`,
  `world-host-grids.test.ts`, `stamped-draw-cut.ts`'s "until the rings phase"): each says why, no item or phase.
- **A refused overlay write** (`structure-commands.ts`): `commandProps` keeps the writer's refusal and the command's
  answer ends `followed` with it (`{op: 'writeProps', ok: false, error}`), as a refused first-stamp command is
  answered; the backend's `stepRevision` is the last follow-up that moved the revision. `voxel-worlds.ts`'s comment
  says nothing puts the cells back. Test (`voxel-props.test.ts`): the overlay's folder made unwritable, a stamped rock
  made: 200, its id, `followed`'s last entry `writeProps` not ok `write_failed`, no overlay file changed. Broken
  (the refusal dropped as before): red, `followed` undefined. **D858** opened for the rest (no whole rebuild; an
  undo, redo, stroke follow-up or re-import answers no refusal: their answers carry none, and a field is a stop).
- **Copied constants**: the Plants rail's size field reads `DRESSING_LIMITS.scale`, its turn `DRESSING_LIMITS.yawMax`
  (new, 360: the dressing's random turn and a plant's pose read it, so the dressing check, its canonical default and
  `plantPoseError` lost their inline 360s); `prop-stamp-build.ts` steps cover by `PROP_STAMP_COVER_MASK`.
- **"Own scale" made exact** (`tests/integration/voxel-world/large-plants.test.ts`): through the backend's plant
  tiles, a lone plant (no other plant's resampled cells within its box) under 0.8 and one over 1.2 of the [0.5, 1.5]
  species: the overlay's cells in its box equal the resampler's cells at its own place, turn and size, key for key
  and shape and part for each; then a hand-placed tree at scale 0.6, turned 30°, the same. Broken: plants stamped
  ×1.08 red (56 cells against 51 for a 0.52 plant), the old one-sided check still green; objects ×1.08 red (76
  against 64).
- **D859 fixed**: `propStampKey` moved to project-model (`model-stamp.ts`, with `PROP_STAMP_IMPORTER`); a build
  (`content-closure.ts` `hasPropStamp`) ships `voxelStamp` only where the import cache holds the model's stamp (the
  presence joins the catalog's key); one rule `isStampedModelRow` read by the game page's model rows and its worlds'
  stamped models and by the Scene view's rows; the Scene view's keep-clear boxes by `isStampedObject` (its partial
  copy gone; boundary: `project-model/model-stamp` a value subpath for the editor, its own commit). Tests: the closure
  with a fake import cache (stamp held: shipped, row stamped; none: no `voxelStamp`, not stamped), and over HTTP a
  48 × 20 × 48 m cliff whose stamp the import refuses, given stamp materials and placed Static beside the tree: the
  export's facts hold the tree's `voxelStamp`, not the cliff's. Broken (shipped whenever set): both red. The Scene
  view still reads the record's `voxelStamp` from the asset summaries: knowing the stamp exists there needs an
  answer field (an owner stop): **D863** opened.
- **D862 fixed, then reverted after the phase run** (3a55ff1a; see "47p.9 — the close"): the rail picked a plant whose own box (its species' model's recorded bounds at its size and turn, a
  cell round it) stands over the point, the nearest by its foot (`plantCovers`; no box known: its foot's cell).
  Test (`voxel-plants-tool.test.ts`): a tree at scale 3 picked 2.9 m off its foot, nothing at 3.8 m; a sapling at
  0.5 not picked 1.5 m off, picked at 0.3 m. Broken (a fixed 2.5 m): red.
- **The picture run self-contained**: `placeStandWoods` and `removeStandWoods` (bench-stand.ts) hold the
  `stand-woods` logic; light-shots' cover run places the woods first (when a stand camera is in the run) and removes
  them by their commands after every undo-taken part, the far cache read last (D845); `stand-woods-cli.ts` is the
  by-hand form. Test (`bench-cover.test.ts`): the seven placing commands in order with their arguments, the removal's
  six commands newest first then the far read, a left folder refused before any command, a refused step taking out
  what was made. Broken (no far read): red. No pictures taken.
- **Texts**: D857's closed row says the 12 s run made no tile; 47p.8's bush count is the read's (four);
  `format-versions.md`'s runtime manifest row names a model row's `voxelStamp`.
- **D-rows**: opened D858, D860, D861, D863; closed D859, D862.

### 47p.9 — the close

- **Order**: the independent review (§8), its fixes (above), then the phase run on the final code, then the read, then
  the acceptance page.
- **Phase runs** (logs `~/.cache/thirdlight-logs/gate-phase-20261129-*`): at 8b1da37c killed by the gate's 12 GB cap
  in the unit step (540 s; build and lint green); at d1386162 (cap 14 GB) unit 1,032 files and boot green, peak 12.9
  GB, perf and pictures refused at once by the benches' own copy of the cap (`tools/perf/memory-cap.mjs`, 620 s); at
  5fe08b67 (one cap, 14 GB, in both places) **GREEN in 1,991 s**: build 27 s, lint 100 s, unit 466 s (1,032 passed, 13
  skipped), boot 27 s, perf 181 s, pictures 1,190 s (39 of 39 settled, L3 included), memory peak 11.4 GB, load mean 4.6.
- **The read** (a fresh agent, every picture beside 47b's; pack `~/.cache/thirdlight-phase47p/work/final-pack/`, the
  phase run's with E11 retaken): 32 as before, E3 changed (its gizmo) not for the worse; worse: L25, L26 (D856's
  specks), E4 (a small white sawtooth under a roof edge, not traced), and E11's after-edit shot: the Plants rail picked
  nothing under the real pointer. **D862's fix (9670e3f6) reverted** (3a55ff1a): in the editor the plant's box was not
  found and only its foot's cell picked (probable cause, not traced); D862 is open again with the finding. Check after
  the revert GREEN (281 s); E11 retaken with the yard screens in order (100 s, 9 of 9 settled), opened by the lead: the
  tree deleted and a bush moved by the real pointer.
- **Performance** (town, low, 720p, 30 Hz cap; load 9.6 against 8.1): 30 fps, 0 missed in both; GPU frame 20.97 ms
  against 17.52 (near 4.55 / 4.89, far 3.58 / 3.43, lighting 4.95 / 5.69; shadows and post not readable this run); page
  heap 646 / 640 MiB; GPU memory 1,020 / 1,003 MiB. The rise is in passes the bench cannot isolate: recorded, not traced.
- **Test time about 92.5 min against the 70 planned**: checks 2,187 s (eight), `--failed` and a boot by hand 213 s,
  phase runs 3,151 s (three: two cut by the memory cap before the green one).
- **Defects**: D854–D863 opened in the phase (D857, D859 fixed; 8 open); 230 open in all.
- **Acceptance**: `docs/briefs/acceptance-47p.md` on the review page (47p, 47b), five questions; 47t's text archived.

## 10. Questions (at most five; each default stands if not answered)

1. **Do a prop's cells close the sky for the dressing rules?** With the starter Meadow (`sky: true`): if they do,
   no grass grows under any tree's crown or a rock's overhang, a bare patch under every stamped tree; if they do
   not, grass grows under the crown up to the trunk, whose foot is kept clear by its whole cells. **Default: they
   do not close the sky** (a crown is not a roof; "outdoors" stays the rule's meaning). A dressing can still
   exclude ground near props by its other conditions.
2. **Which objects are stamped?** **Default: every object marked Static with a model**, unless its model component
   says `stamp: false` (P5). What changes in existing scenes: a static prop that was not marked `affectsLighting`
   now stops light at its cells, and walkers and bodies meet its cells (rough, up to a cell larger than its
   collider). Small props (a cup) are stamped as partial cells only, unless their `_COL` makes a whole cell.
3. **Far colour materials of a model's stamp** (P4). Voxel materials are a project's own (a kit carries none,
   47b.6), so a kit's tree cannot bring its far colours. **Default: a model's first stamp in a project makes two
   plain materials from its render materials' mean colours** (solid and cover), editable in the Stamp section.
   The alternative is that a model without them is not stamped and Problems says so.
4. **Light past the detail ring sees no props** (§8 default 3): far forests do not shade the light volume, as
   props do not today. **Default: left so until lighting is revisited after the merge**; the other way is a
   lighting change in this phase.
