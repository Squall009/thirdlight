# Plan — phase 49f: the fix pass from the game projects

**Status: APPROVED 2026-12-02 by the owner with the revision's answers (§6) and two notes (see-through keeps its
round fade and the cut-away; no winner rule at seams).** Three sub-phases, each on its own branch in the worktree `~/projects/thirdlight-p45` from `main`
(`phase-49f-a`, then `-b`, `-c`), each merged and deployed at its close on the owner's word; then **49g**, lighting,
planned from 49f-a's diagnosis. Next free D-number: D936 (block D900–D949).

The owner, 2026-12-02, after accepting 49b: "I have concerns but since I have the game projects working again after the
merge we have some things to work on and fix … grab the engine gaps or limitations from the thirdlight demo and temporal
project folders. We need to organize and plan a fix pass for several things." His own concern (§6 answer 3): "I don't
want to see voxels... Anywhere."

## 1. Where the gaps come from

Read only, never edited (owner rule: game repos are hands-off):
- **Temporal** `docs/engine-gaps.md` (21 open, cleaned up 2026-12-01 against 78dc91a), `docs/ENGINE-2026-11-30.md`,
  `docs/external-issues.md` (Studio issues, not the engine's).
- **The demo** (Echo Lake, `thirdlight-demo`) `ENGINE-NOTES.md` (TL-DEMO-01 … 06 and its integration notes against
  b66473da / 78dc91a), `status.md`, `DEMO-PLAN.md`.

Each item was checked against today's code (f9414a5b, 49 included): `~/.cache/thirdlight-fixpass/survey.md` (file:line
for every row). Of 30 items: 5 bugs, 7 missing capabilities, 6 that need the owner, 4 already fixed, 6 not the
engine's, 2 unconfirmed.

## 2. Already fixed or not the engine's (answered, not built)

The engine's answers go to `docs/requests/temporal-2026-12-02.md` and `docs/requests/thirdlight-demo-2026-12-02.md`
(49f.0), so each game can drop a workaround:
- **Fixed already**: G4 (`updatePrefab {fromEntity}` replaces a prefab in use, id kept), G6 (Play content is renewed
  with the play's expiry), G12 (a prefab keeps every model field, `seeThrough` too), and G11's depth-plane fault (the in-front test follows each pixel's
  ray now; the see-through itself is rebuilt for voxels in 49f-c, owner 2026-12-02).
- **Not the engine's**: G19 (ETC1S albedo is transcoded once into the voxel arrays as documented; ship UASTC, or the
  source PNG named by `thirdlight.sourceSha256`), TL-DEMO-02 (the asset scan reads every `<id>.<kind>.json` outside
  dot-folders: keep raw drafts in a dot-folder; the scan boundary goes into `features/assets`), TL-DEMO-04 (software
  WebGPU is not a target; the fallback adapter is named in diagnostics), the request id form, `setTransform` on an
  upright controller (heading is `playerSpawn.yaw`), `ctx.lifecycle.restart`'s deprecation (scene reload and
  game-owned state).

## 3. Format entries (for approval with this plan)

Each is add-only; a project without them reads and draws as before.

| # | Entry | What changes |
|---|---|---|
| X1 | `setMaterial` without `voxel.id` (G24) | A command relaxation: a voxel material sent without an id gets the smallest free id (`freeVoxelId`, which skips ids world cells hold since D855) and the answer names it; the stored record always holds its id. |
| X2 | A trim table with cells and no rows (G17) | `rows: []` accepted when the table has `cells` and is used only as a decal source. |
| X3 | `deleteVoxelWorld`, `renameVoxelWorld` (G21) | Delete is refused while a scene names the world; rename rewrites every reference (`voxelWorld`, structures, water, fog, splines) and moves `voxels/<world>/` and its far cache, one undo step. |
| X4 | A strength on the smooth and flatten brushes | An optional edit-command field, 0 … 1, default 1 (today's result). |
| X5 | Kit pieces textured by a project material (G18) | A kit names a project material (`material`) whose texture set its pieces draw, so pieces need no embedded images; a GLB's own images still work when no material is named. |
| X6 | **Detail rules extensible and optional** (owner 2026-12-02) | The kit's slot list becomes an open, versioned table: every slot optional (an unfilled slot draws plain, as today), a slot an engine does not know is kept and reported, never refused; adding a slot later is a row of the case table plus its finder, with no kit file rewritten. |
| X7 | **Material seams on flat walls** (G28; owner 2026-12-02) | Two new optional slots, a horizontal and a vertical seam where two construction materials of the same role meet on one flat plane (a dado rail, a plinth, a splashback edge), 0.5 m pieces as every slot, dressed from the seam slot of the kit of each material that has one. **No winner rule** (owner 2026-12-02): where both materials' kits fill the slot, both draw and the editor warns (Problems: the two materials and the place) until the author fixes it; such kits are set on purpose on a few materials, so an overlap is rare and accidental. |
| X8 | **Heightmap import** (TL-DEMO-01; owner 2026-12-02) | `createVoxelWorld` gains a `heightmap` start and a new `importHeightmap` command over a box of an existing world (one undo step): an image asset (any greyscale the importer can read: PNG 8/16-bit, TIFF and GeoTIFF integer or float, JPEG, WebP, BMP, PGM/PFM, raw 16-bit `.r16`/`.raw` with its size, EXR), **metres per pixel**, the height mapping (black and white in metres, or metres per unit with an offset), the origin in the world, a no-data value, and the terrain material. Written region by region (never the whole world in memory), the far cache built after. |

Not format: the scene's readiness for loading screens (a `ready` state of `ctx.scenes` beside `loaded`) is runtime
API; the terrain mesher's look and the water's reach to the banks are derived (a derived version step each).

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime, adapter and host, then editor, tests, docs.

### 49f-a — fixes, Play start and readiness, the lighting diagnosis

| Item | Builds | Proven by |
|---|---|---|
| 49f.0 | **Opening.** three.js check; the slow list run once; the answer pages of §2 in `docs/requests/`. | the pages; the slow list's results |
| 49f.1 | **Small fixes.** G30 (`play(state, fade)` with no layer plays layer 0), G25 (a light picked by its icon, never its range circles), G16 (a stale retry record dropped on open with a Problems line, never blocking), X1, X2, X4. | unit at each boundary (over HTTP for the commands) |
| 49f.2 | **Bodies and structure grids on load** (G23): the hand-over lifts a body only when the fine ground holds it inside; `collisionReadyAt` counts structure grids. | unit with the real streamer and physics: no roof lift under a 3 m ceiling; a body waits for a grid floor |
| 49f.3 | **Walk graph for every resident chunk** (G29, G22): collision-only chunks walked (or `waiting`, never `unknown (from)`); rooms, portals and a path readable through `tl_game_observe` while Play runs. | unit: `findPath` inside a structure grid answers `found`; observe lists the bench house's rooms |
| 49f.4 | **Voxel world delete and rename** (X3), with the editor's world menu. | unit over HTTP: rename moves and rewrites, undo restores; delete refused while named |
| 49f.5 | **Time to the first voxels, and readiness** (owner 2026-12-02: about a minute before any voxel draws, on the Iris Xe and on an RTX 5090). Measure Play's start to its first drawn voxel chunk, stage by stage (the content closure, texture arrays and their encoding, workers, the derive, the far cache, shader compiles), on the town and the 3D starter, warm and cold; fix what the measure names; the start answer and the editor show the stage being prepared and which a timeout hit (TL-DEMO-03); `ctx.scenes` gains `ready` (voxels drawn and colliding round the player, far field in view) after `loaded`, and a transition can wait for it, so a loading screen lifts on a ready scene. | the stage table before and after (recorded, never a gate); unit: `ready` follows the world's own signals, a transition waits for it |
| 49f.6 | **The lighting diagnosis** (owner: GI "completely unusable in its current form": blotchy, a distracting settle, slow even on a 5090). Measure and picture the light volume's settle and its look on the town and a room (what blotches: rays, history, the read, the coarse levels, the indoor share; why the settle shows), with the A/B switches that exist; write the finding and **plan 49g**, the lighting phase, with its options (including direct light and shadows only at low, G26) for the owner. No lighting change in 49f. | the finding page and the proposed `plan-phase-49g.md` |
| 49f.7 | **Checks of the unconfirmed**: TL-DEMO-05 (an opening on a backward edge, neutral fixture), TL-DEMO-06 (the image behind the copy warning). | unit; a line each |
| 49f.8 | **Close of 49f-a**: review, fixes, the phase run, the read, the acceptance page, merged on the owner's word. | as every close |

### 49f-b — no voxels seen: ground, water and heightmaps

| Item | Builds | Proven by |
|---|---|---|
| 49f.9 | **A soft terrain mesher.** Terrain (fill-role) surfaces get smoothed, soft normals and a relaxed surface fit: no creases and no cell-row ridges on natural ground (the crease split kept for construction only), across section, chunk and level seams, the mesh rings and far bricks matched so the ground does not change character with distance. | unit: no crease vertex on terrain over the bench worlds; seams closed; normals continuous across chunk faces; pictures of the town's hills, the lake banks and a cave before and after, opened and read |
| 49f.10 | **Water runs to the banks.** The fluid's surface reaches the terrain and a little under it (the top extended into the bank cells and hidden by the ground), so no square water edge and no gap shows anywhere: lakes, rivers, the sea, ponds; the far channel's water alike; shore foam and depth follow the real shoreline. | unit: on the bench worlds no top face ends at a cell edge in the open; every shore column's water meets or passes under the ground surface; pictures of the lake, river and pond shores before and after |
| 49f.11 | **Heightmap import** (X8): the readers, `createVoxelWorld {start: heightmap}` and `importHeightmap`, the editor's import dialog (pick an image, metres per pixel, heights, origin, material, preview of the extent), the manual's "Make a world from a heightmap" as the first workflow for large worlds. | unit: each format read to the same heights; a 16-bit PNG and a float GeoTIFF of one field give equal cells; metres per pixel and the height map land where the control points say; a 4 km import written region by region within its memory bound; over HTTP with undo; a picture of an imported world |
| 49f.12 | **Close of 49f-b.** | as every close |

### 49f-c — kits and see-through on voxels

| Item | Builds | Proven by |
|---|---|---|
| 49f.13 | **Kits textured by a project material** (X5) and **extensible, optional detail rules** (X6). | unit: an image-free kit GLB with a named material draws its set; a kit naming an unknown slot loads and reports it; an unfilled slot draws plain; a picture of Temporal's case on a neutral kit |
| 49f.14 | **Material seams on flat walls** (X7): the finder, placement, the kit check, the editor's slot list. | unit: a wainscot wall gets seam pieces along its boundary from the lower material's kit; none where one material runs on; picture |
| 49f.15 | **See-through rebuilt for voxels** (G11, G27; owner 2026-12-02): the **round fade stays**, its diameter still a setting, its dither now cut from the voxel cells and wall runs that lie between the camera and the subject inside the circle (tracked by the cells, not whole wall sections), faded to clean edges; floors and anything beside or behind the subject stay solid; the **automatic cut-away stays**: roofs, and the walls and floors of storeys above the player, that hide the player from the camera are cut as today, read from the cells; the aim is a cost below today's at low (measured at the cap, recorded). D730 and D866 (room-shell boxes) with it. | unit: the cells chosen for a subject in the bench house under a steep and a level camera, nothing behind the subject chosen, the circle's diameter honoured, the storey above cut; pictures (E13 and new ones) opened and read; the cost before and after recorded |
| 49f.16 | **Close of 49f-c.** | as every close |

## 5. How this phase is run

As 49 (`voxel-agent-brief.md`, a "49f" section): one foreground agent an item with a written brief, a check an item,
generators, build and lint by hand before it, the lead reads each diff and opens each picture, the slow list run at
each sub-phase's opening, §4 never edited by an agent (the lead diffs it against the approval at each close).
Pictures: 49f-b and 49f-c are judged from pictures (new cameras for the shores and the hills, a heightmap world,
seams and see-through); motion and the settle are "unverified" in stills. **Estimate** (agent time): 49f-a 20–30 h,
49f-b 30–45 h (the mesher and the import the largest), 49f-c 20–30 h.

## 6. Questions and the owner's answers

The owner answered the first proposal's five questions on 2026-12-02:
1. **Kits**: "Of course we should allow this" (textures not embedded: X5); and a slot where two building materials
   meet on a flat wall, generic, with the detail rules kept extensible so missing pieces are easy to add later and
   stay optional (X6, X7).
2. **Lighting and loading** is "a systemic problem": about a minute after Play before any voxel draws, on an RTX 5090
   too; the scene's loaded flag may come before the voxels are ready; GI blotchy with a distracting settle,
   "completely unusable in its current form" (49f.5, 49f.6, then 49g).
3. **No voxels seen anywhere**: terrain with smoothed, soft normals and no creases; water running up to or a bit past
   the terrain's edge, no square water tiles and no gap (49f.9, 49f.10).
4. **Heightmap import** in now, "should have been the default workflow from the beginning", metres per pixel, any
   greyscale image format (X8, 49f.11); large feature stamping waits.
5. **See-through rebuilt for voxels**, with G11 (49f.15).
Fog's run-time colour and light shafts (G13, G15) stay with phase 51.

Questions left, answered by the owner the same day:
1. **Order**: "Order is fine": 49f-a → 49f-b → 49f-c → 49g → 50.
2. **Which kit dresses a seam**: neither wins: both draw and the editor warns until it is fixed (X7).
3. **See-through** (a note): keep the round fade, controllable in diameter; keep cutting roofs, and walls and floors
   above the player in multi-storey buildings, that occlude the camera; win performance from tracking voxels instead of
   whole wall sections (49f.15).

## 7. Decision log

- **49f.1, G16** (default chosen, owner to confirm): only a record whose historical entity payload fails today's scene
  rules is dropped on open (it went stale under a later model); a record that is malformed otherwise (fields, ids,
  revisions, digest) still blocks, as corruption. Dropped in memory and named in Problems (`retry_record_dropped`);
  the file keeps it until that file's next save. A v3 envelope's load is unchanged.
- **49f.1, X1** (default chosen, owner to confirm): a `setMaterial` without `voxel.id` for a material that already
  has one keeps that id; the answer names the id in `change.next.voxel.id` (no new answer field). World cells are read
  from the region files on disk (D855's `heldMaterialIds`), as the stamp's first materials are.
- **49f.1, X2** (default chosen, owner to confirm): no check that a rows-less sheet is used only as a decal source: a
  trim material without rows put on a mesh draws with no rows (every reader takes none), nothing refused.
- **49f.1, X4** (default chosen, owner to confirm): the edit command's step is version 6 (as `waterTable` was 5); a
  strength of 1 is left out canonically; 0 is accepted and refused `no_change` as any stroke that changes nothing; a
  gas smooth takes the strength too. The brush panel's Strength shows for Smooth and Flatten only, default 100 % (the
  voxel brush's settings default to 1; a page that saved the old shared 50 % keeps it for those two).

- **49f.2, G23** (default chosen, owner to confirm): "inside" is read from the cells (`ctx.voxels.get`'s rule: a
  structure's cell where it is not air, else the world's), a body role of the role traits table; the lift climbs at
  most `FLOOR_LIFT_M` (4 m) of solid from the feet, as far as the old ray looked, and does not ask that the body fits
  the open place it reaches. A body only in a grid's chunk column, but more than its collision ring's height over or
  under the grid's chunks, does not wait for that grid. A grid chunk counts once its ground was whole since it loaded,
  and stays counted until it unloads.

- **49f.3, G29** (default chosen, owner to confirm): the cause in the rig was not collision-only chunks but sections
  stranded at the load ring's height (a chunk counted ready, collided, never walked); such a section is read as not
  known and its cells stand nobody until it derives (a path does not go there, as the world's edge is drawn). A query
  waits for a resident chunk whose level-0 results are coming at most `WALK_QUERY_WAIT_SERVES` (then `stale`); near
  only, a chunk past the detail ring's reach (read for the far field alone) is not waited for and stays `unknown`.
- **49f.3, G22** (default chosen, owner to confirm): an observation section `voxels` (no request field): the 32 rooms
  nearest the first player (enclosed regions, as `regionAt` answers), their portals, the newest 8 path answers a world
  (64 points each, `pointCount`); no path is asked by the tool itself. Door objects without a `voxelPortal` stay outside
  the walk (documented).

- **49f.4, X3** (default chosen, owner to confirm): a delete moves the world's folder and far cache aside into the
  project's `cache/voxel-trash/<process>/` (not erased), so its undo is exact for any size; what an earlier backend
  process left there is removed at the first delete or rename of that project in a later one (its undo line is gone).
  A rename's scene edits are `setComponent`s on the project pipeline straight (no structure follow-up: no voxel is
  written), held by the rename's step on the undo line, not grouped as project entries. Neither takes
  `expectedRevision`. Both close the world in the backend: its queued commands and a far rebuild following them are
  waited for; a whole far cache build in flight is cancelled, not waited for (minutes on a large world, and an HTTP
  answer must not wait for it), lands nowhere and a later build into the same folder waits for it; a fine bake is
  stopped. The world's strokes made before still on the line are skipped and named at the next step (its undo store
  is closed with it). A name objects name without a folder counts as taken. The editor's world menu is the voxel
  world object's Inspector section: Rename world… renames the world it names; Delete a world… offers the project's
  other worlds (the named one cannot go) with an inline confirm.

- **49f.5, texture arrays at Play's start** (default chosen, owner to confirm): a Play (and the build made ahead of
  one) never waits for a voxel map's texture array to be encoded. A map whose array is not made draws the newest
  preview an editor view made of it (held in the backend's memory until the array lands, never stored), else every
  voxel map draws its plain look (near-white ground on the town: `~/.cache/thirdlight-phase49f/work/49f.5/shots-cold/
  play-1.png`); the array goes on being made and the next Play has it; a running Play does not take it when it lands.
  An export always waits. The start answer counts the maps not at full size (`textureStandIns`).
- **49f.5, level swaps** (default chosen, owner to confirm): the seams a level swap waits on go in the pool's near
  lane (they were in the mip lane, behind the load ring's outer loads and derives).
- **49f.5, TL-DEMO-03** (default chosen, owner to confirm): `GET /api/v1/projects/:projectId/play/progress` (protocol
  `PlayStartProgress`) names the stage a start is preparing (the start route's stages, the closure's inside), kept
  until the route ends even when its caller gave up; the editor reads it every 0.5 s while its start request is open,
  shows it beside the Play button (disabled meanwhile) and names it in a refused start's notice; `tl_play_start` adds
  `startProgress` when the start does not answer within its bound or answers 5xx (a proxy's 504).
- **49f.5, ready** (default chosen, owner to confirm): `ctx.scenes.ready(sceneId)` reads the simulation's side: the
  near field draws the chunk at each named world's focus (the camera's, else the world object's; the swap sent to the
  page, not acknowledged by it), every character's column collides, the far field's first nodes are drawn (a far cache
  still being built holds it). A scene with no voxel world is ready when loaded. A transition waits for it only with
  the load option `waitReady: true` (absent: as before); it then shows `settling` once its scene is in (its unloads done
  at arrival, as before) and the view fades back in when ready. A trigger's transition does not wait (a trigger field
  would be stored: owner).

- **49f.6** (default chosen, owner to confirm): the diagnosis measured only what the bench reaches on this host (the
  Iris Xe; medium and high at 60 Hz as shares, unverified on target hardware); the RTX 5090's slowness is inferred from
  the dispatch's latency floor, not measured. No lighting D-row opened: the pacing's collapse is D852's mechanism (the
  row stands, widened on the research page), the blotches D692's. Plan 49g's default path is the fixed volume at
  medium and high and direct light with the indoor share at low (its §6, question 1).

- **49f.7, TL-DEMO-05** (default chosen, owner to confirm): the engine is left as it is: a new structure's definition
  is anchored (moved by whole cells so cell 0 is the corner of all it writes, the overhang included) and its object's
  position is not moved with it, so a footprint sent from (0, 0) with an overhang stands that many cells further along
  x and z; the manual now says so (structures, the agents' guide). The other way, the backend moving the object back
  by the anchor's cells so the building stands where its definition put it (as the editor's drawn buildings already
  do), changes what `createEntity` stores and needs a second edit when a structure is added to an object by
  `setComponent`: for the owner.

- **49f.8, D930** (default chosen, owner to confirm): a `waitReady` transition holds its view faded out at most
  `SCENE_READY_WAIT_S` = 30 s of game time (runtime `runtime-scenes.ts`, the one definition; the slowest measured cold
  start drew its first voxels within 4 s); past it the view fades back in with the scene not ready, and the run
  reports `scene_ready_timeout` (a warning in the log, a Problems line). Game time, not wall time: a paused game does
  not time out. Readiness itself waits only for what can be drawn: a focus outside a world's box asks the box's nearest
  chunk, and nothing when that is past the load ring round the focus; a character outside the world waits for nothing;
  a world that could not be opened (warned) holds nothing up.
- **49f.8, D931** (default chosen, owner to confirm): `renameVoxelWorld` and `deleteVoxelWorld` (and their redo and a
  rename's undo) are refused `world_in_play`, the Play named, while a running Play reads the world (any world its scenes
  named at its start); the Play is not ended or followed. A start under way (not yet published) is not checked.
- **49f.8, D932** (default chosen, owner to confirm): with no preview held, a Play's voxel map draws its layers' mean
  colours (the backend's `base`, as the editor's Scene view first shows them; one 4 × 4 UASTC block a layer, encoded in
  the backend's own thread, never queued behind the encoder pool); a mean not known yet (never decoded on this
  project) draws mid grey for colour, the map's own neutral (flat normal, the absent ORM) otherwise; the start decodes
  nothing for it. Play content only: nothing stored, the export unchanged (it waits for the arrays). On a server with
  no KTX2 encoder every Play draws those stand-ins and the project's Problems say so once (`converter_unavailable`).

- **49f.10, bank tops** (default chosen, owner to confirm): the liquid's cells and their simulation are unchanged; the
  liquid part (derived 41) carries a top flat at its height over the natural ground (fill roles) beside it in its row:
  the first ring always (the soft ground's rounding of a steep bank lies inside the bank's cells), further rings only
  across a corner the ground does not cover (the four columns' fill from two rows under to three over the row, built
  bodies whole: the column lattice's own measure), at most 3 rings (the derive's pad: a wider reach costs every derive
  a wider apron). Never over air, a built body or a medium (a kerb or wall meets the water on its own face). The
  carried tops' shore is 0 (no waves over the bank) and their depth the mean of the tops meeting at the corner. The
  foam's shore is the farther of the cells' distance and the water's depth from the scene's depth, so the band follows
  the drawn waterline; the waves' fade still reads the cells' distance.
- **49f.10, far water** (default chosen, owner to confirm): W7's channel is not changed (no format or cache step): the
  page draws each far rectangle one column of its level past its own on every side (`FAR_LIQUID_BANK_COLUMNS`), under
  the far ground beside it. A stored bank in the channel (a column's shore height beside its surface) would be a cache
  format step and an owner stop; not needed by what the pictures show. D922 (the river under the 1 m ring) and D927
  (ponds dull from above) are not touched: neither is a shore's edge.
- **49f.10, a river's banks** (default chosen, owner to confirm; D934): every river's surface lies 0.25 m under its
  course (`RIVER_SINK_M`; the course is the bank's top), its water as deep as the river under that, and its bed's
  ground is filled to a profile of the distance from the course: 1 in 2 a cell either side of the half width
  (`RIVER_BANK_SLOPE`, gentle enough to stay a height field), 1 in 1 under it to the bed, the bank past the half width
  cut to that line within 1 m (`RIVER_BANK_REACH_M`; a column whose ground rises past the course's reach up is left
  whole, never hollowed). Inside a water body's reach the bed stays whole cells as deep as the river (a bank raised
  there takes the body's cells). The wet bank is measured from the water's surface. No stored field: a per-river bank
  slope or sink would be one, and an owner stop; spline writer version 3 (rivers rewritten as they regenerate).

### 49f-a independent review (2026-12-02)

A fresh agent that built none of it read `195880e7..689a431b` (31 commits) against §3 X1–X4, §4 49f.0–49f.7, §7, §9,
AGENTS.md and the charter. Nothing was run (read only). Rows D930–D932 opened.

**Must**: none found. Every §4 row has code and a test at its boundary; nothing is stored, shipped or validated beyond
X1, X2, X3, X4 (the progress route, `waitReady`, the `voxels` observation section and `textureStandIns` are protocol or
runtime API, not stored). No file over 2,000 lines grew; the two ratchet entries shrank. No history comments in source,
no role compared by id (`riseAt` asks `isBodyRole`), no wall-clock assertion.

**Should**
- D930: `ctx.scenes.ready` can stay false for good, and a `waitReady` transition then stays faded out with no bound:
  `worldReadyAround` asks `nearFieldDraws` at the focus (`runtime/src/voxel-ready.ts:25`), and nodes outside the world's
  box are never drawn (`voxel/src/lod-select.ts:196`), so a focus outside the box (a camera with no target over the
  world's top, a scene naming a second world elsewhere) never reads ready; a world that does not open (`:22`) and a
  player in a column outside the world (the `collisionReadyAt` rule, `voxel-world-host.ts:807`) the same. The settling
  loop (`runtime-scenes.ts:376`) has no time or failure way out. Untested cases: no player, no world open, a focus
  outside the box.
- D931: `renameVoxelWorld` is not refused while a Play runs: the Play holds the world names of its start
  (`backend/src/play-routes.ts:416`) and the rename moves the folder (`workspace/src/voxel-world-names.ts:193`), so the
  running game's reads by the old name fail (by reading; not run).
- D932 (owner question): the first Play after a texture change draws every voxel map's plain look (near-white town,
  `shots-cold/play-1.png`) when any one map has no held preview (`exporter/src/closure-texture-slots.ts:118`), while the
  editor's own stand-in is the layers' mean colours (`editor/src/viewport/scene-assets.ts`, backend `base()`), which a
  Play could ship at no encode cost. With no encoder on the server (`converter_unavailable`) a Play no longer refuses: it
  starts plain, every time, with no Problems line (`closure-texture-slots.ts:177` drops the answer).
- The progress test over HTTP passes with the route broken: if `…/play/progress` always answered `starting: false`,
  `seen` stays empty and every assertion in the loop is skipped (`tests/integration/play-start/play-start.test.ts:98-106`;
  no `seen.length > 0`). Only the pure `playStartStage` test proves the stage. `tl_play_start`'s `startProgress` on a
  timeout has no test at all (§9 says so).
- A copied constant: `ANSWERS_KEPT = 256` is now in four files (`voxel-world-names.ts:53`, `voxel-world-create.ts:89`,
  `voxel-worlds.ts:112`, `undo-timeline.ts:94`); `check-redefinitions` misses unexported ones. One export, imported.
- The 49f.8 picture set may meet the stand-ins: pictures that add a material through commands and then Play (docs/
  pictures.md, the flood and lava cases) give a new array key, so that Play may draw previews or plain looks. Read each
  Play's `textureStandIns` in the run before judging a picture's colours.

**Notes**
- `held` previews (`backend/src/texture-slots.ts:225`, `:352`) are dropped only when that array is made; a key whose
  array never is (an encode refused, the layers changed before the editor asked for the array) stays in memory for the
  process. Small each; no bound.
- `textureStandIns` / `slotStandIns` are documented as array ids (`play-m3.ts:105`, `content-closure.ts:293`) but hold
  voxel map names.
- The Play button is disabled only from the first progress answer, 0.5 s after the press (`Toolbar.tsx:127`,
  `usePlaySession.ts:379`): a quick second press still starts a second request.
- X1 reads every region file of every world on the command thread (`command-v4.ts:157`, `heldMaterialIds`) when an id is
  left out: unmeasured; on 49f-b's large imported worlds that is the kind of long synchronous step §9 gives as the
  ECONNRESET cause.
- The lift reads "inside" from whole cells (`voxel-floor.ts:190`); a body under a collision surface that lies above
  its cell's top (49f.9's relaxed terrain fit) is not lifted. Recheck with 49f.9's mesher.
- `fluid-physics.test.ts:537` resets the ambience so the test no longer meets a product behaviour: a loop placed from a
  sweep made while a chunk was arriving keeps its place (0.5 m off) for good. Product unchanged; a row if it is heard.
- Deleted worlds stay whole under `cache/voxel-trash/<process>/` for the backend's life and go only at a later
  process's first delete or rename of that project (`voxel-world-names.ts:148`): disk is not freed by a delete.

**For the owner's eyes** (nobody has seen them): the Inspector's Rename world… / Delete a world… section and its
confirm; the Play button's stage label and a refused start's notice; the first-Play plain look and the softer preview
look in his own Play (the agent opened two bench shots only).

**Defaults in §7 worth a question** (at most five): (1) the first Play's stand-in: plain white vs the mean colours vs
waiting (D932); (2) a rename or delete closes the world's undo store, so its earlier strokes can no longer be undone,
even after the delete is undone; (3) a deleted world's disk kept until a later process; (4) `waitReady` with no time
bound and not on trigger transitions (D930); (5) TL-DEMO-05's anchor (already asked in §7).

- **49f.9, soft ground** (default chosen, owner to confirm): one softness for all natural ground, no per-material or
  per-world setting (a stored field is the owner's); the blur is 1-2-1 each axis at level 0 and none at the coarse
  levels (their fill is the downsample's mean already). Cliffs, terrace lips, overhangs and cave mouths are drawn
  round too: the terrain rules' features no longer place or split ground vertices (a sharp-rock option would be a
  material field: the owner's). The soft fit counts the cells of every other body whole, so ground closes into a
  wall's or footing's foot rather than pulling back from it.
- **49f.9, far bricks** (default chosen, owner to confirm): not changed. Their look is baked into the versioned far
  cache (normals and occlusion); the pictures (L5, L11, L16) show no change of character at the mesh rings' edges,
  and the far hills' contour bands (D830) are the same before and after. Softening them would be the far draw
  shader's normal (run time) or a far cache format step (an owner stop); neither is built.
- **49f.9, physics port** (default chosen, owner to confirm): a Rapier snap down onto contacts the port refuses as
  ground (all internal) no longer moves the character; the move is swept again without the snap. It threw the port's
  move bound where a heightfield patch met a soft triangle mesh in a shallow valley (the cave hill's foot).
- **49f.9, steep ground on the soft fit** (default chosen, owner to confirm): the column lattice draws ground up to
  a slope of 0.8 (about 39°); steeper is the soft fit's. At 45° the cave's lower walls kept 32 ridged vertices; at
  39° none, and the 8 km world's hills stay all lattice (9 929 of 9 929 vertices). The analytic cases' normals lean
  more on steep smooth ground (bumps p95 15.0° → 20.2°, the 1:1 bank's p50 0.3° → 0.5°): the price of no comb.
- **49f.9, ledge top** (default chosen, owner to confirm): a ledge climb (and a swimmer's climb out) lifts to the
  higher of the ground under the capsule's centre and under its front edge, so a rounded bank is climbed onto; a hard
  ledge reads the same top under both.
- **49f.9, far ground matched** (default chosen, owner to confirm): the far bricks' look is softened on the draw side
  only (the far cache, its bake and its occlusion unchanged): the shading normal is the samples' gradient two cells
  either side read across brick faces, kept where it agrees with the old cell-either-side normal within about 6° and
  the old one past 10° (an edge), so buildings and lips keep the look they had; baked occlusion over 0.75 reads open
  (open slopes baked 0.72–1 in bands; a 90° inner corner bakes about 0.71, so its mild darkening is mostly gone, deep
  recesses keep theirs). Owner stops, not built: (1) the cure at the source, far samples baked as the distance to the
  smooth surface the part-full tops describe rather than to their flat-topped columns (a far cache rebake, same format),
  which would take the remaining faint broad bands (D830) and the occlusion's bias with it; (2) construction told
  from ground in the coarse far words (a role bit beside the material, as fine words have it: a far cache format step),
  so the soft normal could ask the role traits table instead of the angle; (3) the far tint against the near ring
  (D937) is not traced to a number and nothing is changed for it.

- **49f.11, the image** (default chosen, owner to confirm): X8's "image asset" is a file of the project's folder named
  by its path (no asset record, no sidecar: a TIFF or a raw file is no importable asset kind); the import reads it when
  sent and keeps nothing of it. A redo of a new world reads the image again. The form's picker lists only the folder
  listing's kinds (PNG, JPEG, WebP); any other format's path is typed.
- **49f.11, placement and heights** (default chosen, owner to confirm): pixel (i, j)'s centre at origin + ((i + ½),
  (j + ½)) × metres per pixel, rows (top first) along +z; a column's height the bilinear mix round its centre over the
  samples with data, none when its nearest sample is no data; heights snapped to 1/4096 m (so one height stored two
  ways gives one cell; never halfway between steps for whole centimetres or millimetres); black and white map 0 and
  the format's largest sample (1.0 of a float). The ground reaches from two chunks under the lowest surface's chunk
  (as a flat start) to the surface, its cell filled by water's fill rule (`fillShapeAt`); in covered columns
  everything above is cleared to air, in every region stack the world holds.
- **49f.11, an import's undo** (default chosen, owner to confirm): an import is a project-line step like a rename (the
  world closed: its earlier strokes skipped and named at the next undo); its replaced region files are kept aside in
  the project's cache and swapped back, byte for byte; the manifest's revision moves on at every step. Water and fog
  bodies are not regenerated by it, nor plants and props past what a stroke's follow-ups do.
- **49f.11, whole-image formats** (default chosen, owner to confirm): PNG, JPEG, WebP, ASCII PGM and EXR are decoded
  whole by their decoders (none reads part of a file) up to `HEIGHTMAP_WHOLE_PIXELS_MAX` (8192², 128 MB a 16-bit
  sample a pixel); larger images are refused with the formats that read in strips named (TIFF, binary PGM, PFM, BMP,
  raw). The import's own bound (the window) holds for every format.

### 49f-b independent review (2026-12-02)

A fresh agent that built none of it read `c2e0ad71..f2cb4581` (31 commits) against §3 X8, §4 49f.9–49f.11, §7, §9,
AGENTS.md and the charter. Nothing was run (read only). Rows D939–D941 opened.

**Must**: none found. Every §4 row has code and a test at its boundary, each test shown red with its part removed
(§9). Nothing stored, shipped or validated beyond X8 (the import's undo files are cache; derived 40/41 and spline
writer v3 are version steps). No source file past 2,000 lines grew, no ratchet entry added, no history comment in
added source, no role compared by id (`FILL_ROLE`, `isFillRole`, `openRolesAt`), no wall-clock assertion. geotiff
3.0.5 pinned with its consumer (`check-deps.mjs:76`); EXRLoader is three's public loader behind its own entry, on the
reviewed list (`check-boundaries.mjs:213`), loaded only by the backend; no private hook added.

**Should**
- D939: existing rivers keep spline writer v2 (flat banks, the stepped waterline D934 fixed) until their spline is
  edited: a rewrite runs only when the definition's JSON differs between a command's scenes before and after
  (`workspace/src/spline-commands.ts:62`), and both sides carry the current `generator` (`project-model/src/spline-voxels.ts:89`);
  no open-time or regenerate-all path for splines, as buildings have. When an edit does rewrite one, the record puts
  v2's cells back and hand edits follow the fit rule (`world-writer.ts:10-20`); undo is the command's.
- D940: the heightmap readers decode an EXR whole before the pixel cap is checked (`backend/src/heightmap-readers.ts:202-209`,
  cap at `:59`; the decoder's float data, the buffer's `slice` copy at `three-adapter/src/exr-decode.ts:22` and the flipped
  copy, about 3 × 4 B a pixel), and an ASCII PGM's whole text is read and split before it (`:162-166`); a 16k² EXR (a
  common Gaea/World Machine export) can take gigabytes of the backend before its refusal. The header gives the size first.
- D941 (by reading, not seen): far water is carried a column of its level past every rectangle side whatever lies
  there (`three-adapter/src/voxel-far-liquid.ts:256-259`), so where the ground beside drops (a fall's step, a perched
  lake's rim, the world box's edge) a flat shelf of water stands over the drop, one far cell (metres at coarse
  levels) wide. The test checks only a pond's grown extent (`voxel-far-liquid.test.ts`).
- 49f.10's goal is not met on gentle shores and falls: the test asserts the sea beach's third-ring edges as the
  allowed exception (`tools/voxel-bench/liquid-bank.test.ts:306-307`, D935) and the fall is not in it (D936). Heightmap
  worlds, now the first workflow, make gentle coasts the common case; 49f.9's far tint step (D937, E19/E21) likewise
  leaves "the ground does not change character with distance" partly unmet. §8's DONE rows say so; the owner should weigh it.
- A copied constant: the bank's cover window `UNDER = 2`, `OVER = 3` (`voxel/src/derived-liquid-bank.ts:49-50`) is the
  terrain mesher's `LATTICE_WINDOW` and `+ 1` (`terrain-mesher.ts:63`), which its comment names; a change to one leaves
  the waterline measured on another ground than the one drawn. Import it.
- 49f-a's note not rechecked: the hand-over lifts only out of solid cells (`runtime/src/voxel-floor.ts:187`), while the
  soft fit's surface lies up to 0.56 cell over the cells' own in concave places (`soft-ground.test.ts:222-248`,
  `MAX_OFF_CELLS` 0.75): a body handed over in an open cell under a dug floor's fillet is under the collision and not
  lifted. No test of a hand-over onto soft ground; §9 does not mention it.

**Notes**
- The port's re-sweep after a refused snap (`physics-rapier/src/port3d.ts:1303`) sweeps with the character's own climb
  limit, skipping the stricter collider limit's second sweep (`:1264`): rare (a static spec's `maxSlope`), one step.
- The import's row window is bounded in rows, not bytes (`workspace/src/heightmap-source.ts:209-211`, Float64 rows, the
  read and its row copies both live): at 0.25 m a pixel a tile row is ~1,026 rows, so a 32k-wide TIFF holds ~0.5 GB.
- An import runs each tile row's tiles synchronously (`heightmap-write.ts:124-243`; one await a tile row): a 16 km import
  blocks the backend's event loop for seconds at a time (the 49f-a ECONNRESET kind). Unmeasured.
- The far soft normal ships as TSL (`voxel-far-brick-field.ts:167`) proven only through its CPU twin
  (`voxel/src/far-bricks-soft.ts`, constants shared) and a WGSL compile; §9 says so.
- §7 "49f.9, far bricks: not changed" is superseded by "far ground matched" below it; voxel-engine.md has the latter.
- An import erases stamped props' cells above the new surface and empties water bodies' cells there until a later
  stroke near them (no follow-ups, §7): the scene and the world disagree meanwhile. Logged as a default, not a row.
- `heightmap-fixtures.ts` (encoders for the readers' tests) lives in the backend's `src`, exported through `testing.ts`.

**For the owner's eyes** (nobody has seen them in motion or by hand): the Import heightmap… form (E20 only as a
still), a heightmap world walked at ground level, the soft banks and foam bands while the water moves, a swimmer
climbing out onto a soft bank, the far ground's tint step at the near ring (D937), the rivers' darker bank band (L40).

**Defaults in §7 worth a question** (at most five): (1) an import closes the world's undo line (earlier strokes no
longer undoable) and does not refill water, fog, props or plants; (2) rivers 0.25 m under the course with a 1 m bank
cut, and existing rivers left on v2 until edited (D939); (3) one softness for all natural ground: cliffs and terrace
lips rounded, no sharp-rock option; (4) far occlusion over 0.75 read open (inner corners lose their darkening) and the
far cache rebake that would cure D830/D937 at the source; (5) 3 bank rings (the derive's pad) against gentle beaches (D935).

**49f.12 close fixes, defaults** (each default chosen, owner to confirm):
- **D939, rivers an older writer wrote**: nothing is rewritten on open. When a project loads (once a backend run), the
  Problems name each spline whose record differs from what today's spline writer writes for it over the ground it
  reads (`splines_need_rewriting`, one line a spline: an older writer version, or ground beside it changed since; no
  version is stored, so the two are told apart by neither). The new voxel world op `rewriteSplines {world}` (a command,
  no stored field) writes every spline of that world again as a change of it does: one stroke, one undo step on the
  project's line, hand edits by the fit rule, `no_change` when none differs; the lines are checked again after it. Not
  followed: the water bodies round a rewritten river (a later edit of either writes them), an undo of the rewrite
  (its lines come back at the next load). No editor button: MCP and the command route send it; the Problems line says how.
- **D941, far water's bank**: the strip a column further is made in the far brick job from that node's own bricks (the
  ground at the strip's outer edge at or above the surface), so a rectangle on a node's box face is not carried past it
  (the neighbour's ground is not in the job): a shore exactly on a node's edge shows its column edge as before 49f.10.
- **Hand-over under soft ground**: feet in an open cell are lifted onto the fine collision met by a ray from one cell
  over them (the soft fit's vertices stay inside their dual cube), never when that cell is solid.
- **D935, D936 left open**: neither fix is bounded in a close (§9 49f.12 close fixes).

- **49f.13, X5** (default chosen, owner to confirm): the kit record is format 2 only when it names a `material`
  (written at the lowest format holding its fields; a kit sent as format 1 with a material is accepted and written as
  2), so every kit without one keeps its format-1 bytes. The pieces read the material's `map`, `normalMap` and `ormMap`
  and its colour, roughness, metalness, normal scale and occlusion strength; not its emissive or macro-normal maps,
  never a graph (its slots and values only). While the material's maps load, the pieces wait (pending, as for a mesh)
  rather than drawing the stand-in first. A missing material is a kit-check error (the models' own looks draw); a
  material with none of the three maps, or a graph material, a warning. A build ships the kit's material with the
  shipped materials when a voxel world is in a scene (as voxel materials ship). The kit check now also runs after
  `setMaterial` and `deleteMaterial`. The Scene view's `data-voxels` stamp gains `kits` (the kit meshes' and
  materials' load states; tests and pictures read it).
- **49f.13, X6** (default chosen, owner to confirm): a slot the table lacks is a kit-check **warning** (was an error):
  kept, never drawn by this engine. The table's version stays 3 (no row added; X7's rows will step it). The finders
  run in a fixed order (edges, roof edges, damage), append only; their order is part of what a derive writes.

- **49f.14, X7 where** (default chosen, owner to confirm): a seam is on a **wall** only: two solid construction cells
  of one role and two materials side by side (one over the other: horizontal; one beside the other along the face:
  vertical), both faces toward one horizontal direction open. Open is air or a liquid; a face before an `opening`
  (a door's or window's gap) or ground (a fill cell with any fill) takes none, and a hole or a roof plane cell on the
  other side makes none. A floor's or roof's top (two materials meeting on a horizontal plane) is no seam: X7's
  examples are all walls; a floor seam would be a row more.
- **49f.14, X7 pieces** (default chosen, owner to confirm): one anchor a seam (the lower cell; for a vertical one the
  cell with the other on its case +x side), one 0.5 m piece a cell edge, upright, yaw by the face; a horizontal seam
  on the anchor's top front edge, a vertical one on its +x front edge; both stagger straight into the wall. Each of
  the two materials' kits that fills the slot places its piece (no winner); **two materials of one kit draw it once**
  (one kit is not an overlap). Catalogue v4, rules `edges` v8; the finder `seams` runs after `damage`.
- **49f.14, the overlap in Problems** (default chosen, owner to confirm): `voxel_seam_overlap`, one warning line a
  pair of materials whose (different) kits both fill a seam slot, naming the two kits, the two materials and the
  **first** place found (world, grid, anchor cell in the grid's frame), withdrawn when it goes. Looked for only while
  such a pair exists, from the worlds on disk (palettes first, then the cells of chunks holding one material with
  the other in or round them; prop overlays not read), on load, after a kit or material change and 250 ms after a
  voxel edit (coalesced). It reads cells, not the derive, so it does not tell a hole or a roof plane cell apart and
  may name a place those leave bare. The editor shows it in Problems as every workspace line (no Scene view marker).
- **49f.14, tests and kit check** (default chosen, owner to confirm): the bench's full test kit leaves the seam slots
  out unless asked (a seam kit is set on purpose on a few materials; one bound to every material makes every
  material boundary a seam). The kit test scene's sampler gains a wainscot wall (its other material under the
  scene's, one column beside), so its box grows by one sampler slot; `case-finders.test.ts`'s CRCs were checked equal
  on the old scene at 0f158e9e's change and recorded again on the new one, with the bytes equal to the table without
  the seam rows. A kit filling a seam slot gets a kit-check info row `seams`.
- **49f.15, which cells thin** (default chosen, owner to confirm): the cells on rays from the eye to points over the
  body (half a cell apart) as far as each ray passes the body's upright axis less the depth margin (the shader's own
  rule), then grown across the faces the camera sees (a 26-neighbour whose cell on the camera's side along the seed's
  face axis is open) while inside the circle's cone (a cell's half diagonal allowed), in front of the body and above
  half its height; a wall's thickness behind a grown face (up to 4 cells, only where the run ends in an open cell);
  the open cells on the chosen cells' faces thinned with them (a structure's faces drawn off the world's cells). The
  diameter is the existing `see_through_radius` (no new field). Cells come from the open-region stitch (stamps
  included): a cell not stitched yet is never chosen (D928's rooms likewise get no cut).
- **49f.15, the bound and the box** (default chosen, owner to confirm): 65,536 cell reads a subject an answer
  (`SEE_THROUGH_CELL_READS`, rays nearest the body's middle first); the cells are given in a 48-cell box (24 m) round
  the subject, 12 cells under its feet: an occluder past 12 m beside it or 18 m over its feet is not thinned. The page
  asks again when the eye, the subject or the circle moves a quarter cell. A cell joins or leaves the mask at once; the
  fade over a cell at a run's edge and the circle's soft rim are the clean edge (motion unverified).
- **49f.15, cut-away** (default chosen, owner to confirm): whole columns (solid or open) from the head cell up over
  the room's own columns and `2 + ceil(padding / cell)` columns round them, never a column over another enclosed room;
  the cut ends at a cell's edge (read at half, a straight top on the walls). Placed models are no longer cut (today's
  cut boxes cut any draw they reached); they thin by their own bounds as before.
- **49f.16, the cut as columns** (default chosen, owner to confirm): cut-away's cells are a 2D mask of columns over
  the room's own box grown by the reach (two cells and the padding), from the head cell up with no top, read by every
  draw its columns reach (voxel chunks, kit pieces and placed models: a model over the head in those columns is cut
  with its floor, below the head it stays; the subject's own draws never). The page holds 128 × 128 columns a slot; a
  room's box wider than 64 m is held a texel to several columns (cut where any of them is), so it may cut a little past
  the room's own columns at its edge. The cut reads at most `seeThroughCutReads` cells (the room's box with the reach
  times its height), chosen before the thinned cells; the thinned cells take what is left of 65,536 and a stop is
  counted (`cellsTruncated`, the subject's `cells.truncated`). A hall's cut can take the whole bound (the test's
  60 × 40 m, 30 m hall does): its thinned cells are then none, said in the diagnostics.
- **49f.16, the seam overlap index** (default chosen, owner to confirm): the whole read (load, a kit or material change
  that changes the pairs) runs after the request is answered and yields between region files and chunks; a stroke
  reads only its chunks and those round them; a kit or material change that leaves the pairs as they were reads
  nothing. Until the first pass ends, Problems holds no seam line.
- **49f.16, motion** (default chosen, owner to confirm): the mask goes to the GPU as the box a change touched; a region
  update chooses again only the subjects whose read box (the cells' box with a wall's thickness, and the room's box)
  holds a changed chunk, or whose room or the regions their cut read changed (the stitch's log of changed chunks holds
  the last 4,096 changes, a memory bound; a reader further behind chooses everything again).

### 49f-c independent review (2026-12-03)

A fresh agent that built none of it read `c6fdcdb6..e95e4bcf` (26 commits) against §3 X5–X7, §4 49f.13–49f.15, §6's
notes, §7, §9, AGENTS.md and the charter. Nothing was run (read only). Rows D951–D954 opened.

**Must**: none found. Each §4 row has code and a test at its boundary, each shown red with its part out (§9); E13,
E22–E26 were taken and read. Stored, shipped or validated beyond X5–X7: nothing (kit format 2 only with `material`,
format-1 bytes kept, `voxel-kit.ts:84-87`; table v4 and rules `edges` v8 are version steps; the overlap line is a
Problems line). No file past 2,000 lines grew, no ratchet entry added, no history comment in added source, no role
compared by id (`seam-cases.ts:62-75` asks traits), no wall-clock assertion, no `vi.mock`, no private three hook.

**Should**
- 49f.15's aim (owner: "win performance from tracking voxels") is not met and its cause is not traced (D950): +3.4–4.9 ms
  near at lroom-above, none at house-above; the second pass shows the cells' work is not it. Only static cameras were
  measured: the moving cost (a whole 885 KB mask re-uploaded on each answer, `see-through-cell-mask.ts:80`; every
  subject reselected on each stitch update, `voxel/src/chunk-batch.ts:684`) is unmeasured. The owner should weigh it.
- D951: a see selection that reaches its read bound drops the cut-away whole (`see-through-cells.ts:299`, `:364`), and
  nothing says so (`truncated` is on the wire, read nowhere on the page). Only the rays' order is pinned by a test.
- D952: cut-away now stops at the 24 m mask box: storeys more than 18 m over the feet and a room's parts more than 12 m
  aside stay drawn (`see-through-cells.ts:31`, `:350`, `:376`); the room boxes cut every storey (`CUT_TOP` 1e6) and the
  whole room. The bound is defined once with its why, but it is a sample-sized per-object bound on what the owner
  asked to keep ("walls and floors above the player in multi-storey buildings").
- D953: placed models are no longer cut (§7 says so): a door's or window's portal prop, furniture or a lamp on a
  storey above stays drawn in the air where its walls and floor are cut (`see-through.ts:1306`, only
  `SEE_THROUGH_ROOM_DRAW_KEY` draws read the cut). A regression for games using cut-away; an owner question.
- D954: the seam overlap check reads every region file of every world (`readFileSync`, `voxel-far-cache.ts:315`) and
  decompresses every stored chunk for its palette (`voxel-seam-scan.ts:74`) synchronously on the backend's event loop,
  on load and 250 ms after every stroke while any pair exists (`voxel-seam-problems.ts:93`); a pair that never meets
  (the common case) never ends early. `CHUNKS_HELD` 1024 dense chunks is some hundreds of MB. §9 says "not measured".
- Copied code path: `FILL_ROLE` and `PORTAL_ROLE` lookups again in `seam-cases.ts:56-57` (also `edge-cases.ts:67-68`,
  `kit-cases.ts:595`, `terrain-mesher.ts:60`); export them once from `role-traits.ts` as `OPEN_ROLE` is.

**Notes**
- Stale cells: the mask keeps the last answer until the next one arrives (a few frames), so the hole trails a moving
  subject, and a slot given to a new subject shows the old subject's cells meanwhile (`voxel-focus-rooms.ts:66`).
  Motion is unverified (§7 says so).
- The shader read (`sampleNode`) is proven only through its CPU twin `sampleAt` and the pictures; no test ties the two.
- The rooms' part boxes are still worked out and sent with every answer (`chunk-batch.ts`), now read only for
  `inRoom` in diagnostics.
- The overlap line names the first place found, so a stroke that finds an earlier place withdraws one line and logs
  another; the scan reads cells only (holes and roof plane cells not told apart, §7).
- A kit material's texture copies pile up per changed key until dispose (`voxel-kit-pieces.ts:404`);
  bounded today by D947 (the Scene view does not reload).
- `seam-cases.ts` and `voxel-seam-*.ts` comments name "the owner": a reason, not history; fine.

**For the owner's eyes** (nobody has seen them in motion or by hand): see-through following a walking player and an
orbiting camera (E24–E26 are stills); cut-away in a building with windows, doors or furniture upstairs (D953) and in
a tall one (D952); the seam rails at play distance (E23 framed close); the kit material on a kit in Play; the
`voxel_seam_overlap` line in the editor's Problems.

**Defaults in §7 worth a question** (at most five): (1) placed models no longer cut by cut-away (D953); (2) the 24 m box,
12 cells under the feet and 65,536 reads a subject (D951, D952); (3) D950: keep the cells at a higher cost, or keep
them for the cut only and thin by the old shell boxes; (4) seams on walls only (no floor seam), the overlap found from
disk after each stroke (D954); (5) a missing kit material is a kit-check error, never a refusal of `deleteMaterial`.

## 8. Progress

| Item | Status |
|---|---|
| 49f.0 | DONE 2026-12-02: three.js r187 newest; answer pages `docs/requests/temporal-2026-12-02.md`, `thirdlight-demo-2026-12-02.md` (claims checked in today's code), scan boundary in `features/assets`; slow list run once: 29/29 green, 413 s (§9) |
| 49f.1 | DONE 2026-12-02: G30 play() layer 0; G25 light picked by its icon; G16 stale retry record dropped with a Problems row; X1 setMaterial assigns a free voxel id; X2 decal-page trim table; X4 smooth/flatten strength (edit command v6, brush panel); tests at each boundary, commands over HTTP (§9) |
| 49f.2 | DONE 2026-12-02: G23 both halves: the hand-over lifts only out of the solid cells a body's feet are in (no roof lift under a 3 m ceiling); `collisionReadyAt` waits for each structure grid's collision ring round the body (a grid chunk counted once its ground was whole, built into the grid's body); three tests with the real streamer and Rapier (§9) |
| 49f.3 | DONE 2026-12-02: G29 a chunk with a section stranded at the ring's edge is walked; a query waits for a resident chunk whose results are coming (no `unknown (from)` there); G22 `tl_game_observe` section `voxels` (rooms, portals, newest paths); D928 opened; real-worker tests (§9) |
| 49f.4 | DONE 2026-12-02: X3 `deleteVoxelWorld` (refused `world_in_use` naming the objects; folder and far cache moved aside, undo exact) and `renameVoxelWorld` (folders moved, every naming object re-pointed by `setComponent`, one step); a far build in flight cancelled; Inspector Rename world… / Delete a world… with a confirm; over HTTP and workspace tests (§9) |
| 49f.5 | DONE 2026-12-02: first voxels within 4 s of Play (town cold was 38.3 s: a start no longer waits for texture encodes; swap seams in the near lane); `GET …/play/progress`, the Play button shows the stage, a timed-out start names it (TL-DEMO-03); `ctx.scenes.ready` and `waitReady` transitions; tests at each boundary (§9) |
| 49f.6 | DONE 2026-12-02: diagnosis `docs/research/lighting-diagnosis-49f.md`: the update's dispatch is latency-bound (~2.8 ms for 3 bricks or 133) and the pacing collapses to 3–4 bricks a frame in a room (settle 16–32 s; 2–8 s at 3 × the share); blotches = 4-ray noise a face kept ~19–117 rays; `docs/plan-phase-49g.md` PROPOSED (§9) |
| 49f.7 | DONE 2026-12-02: TL-DEMO-05: frame, generated cells, point reads and colliders agree on edges either way (probe test); the offset is the create anchor (footprint moved by the overhang, object not), now in the manual; TL-DEMO-06 not reproduced in one bench editor Play, unconfirmed; D929 (a WGSL error in the starter's editor) opened (§9) |
| 49f.8 | DONE 2026-12-02: review (no must; D930–D932 fixed), phase run at bda991ab RED (walk path past the ring `unreachable`, fixed e899d63f; E6 unsettled, D835 race, retaken), read 51 as before / 2 expected / 1 wrong (L32, D933); `archive/briefs/acceptance-49f-a.md` on the review page; merged and deployed on the owner's overnight word |
| 49f.9 | DONE 2026-12-02: natural ground soft (no crease split/step/QEF; over ~39° a blurred fill's crossings and gradient); caves, banks rounded (L3, L38, L39); a swimmer climbs out onto a soft bank; far ground: a soft normal across bricks and open occlusion take most contour bands (D830, D937 tint open); check GREEN |
| 49f.10 | DONE 2026-12-02: tops carried under natural ground until the drawn ground covers them (3 rings, derived 41): lake, pond, sea waterlines follow the soft ground; far water a column past; rivers sloped through a surface 0.25 m under the course (writer v3): curved waterline (D934 fixed); a beach gentler than 3 rings ends at the third (D935), a fall's flat cell tops step (D936) |
| 49f.11 | DONE 2026-12-02: X8: readers for PNG, TIFF/GeoTIFF (geotiff 3.0.5), JPEG, WebP, BMP, PGM, PFM, EXR, raw; `createVoxelWorld` heightmap start and `importHeightmap` (one undo, files swapped), written a tile at a time from a window of rows (4 km: 258 rows, 1 region), far cache after; the Inspector's Import heightmap… with a preview; manual's first large-world step; E19, E20; D937, D938 |
| 49f.12 | DONE 2026-12-02: review (no must; D939–D941 fixed), phase run at 6f2758e7 RED (export case 180 s timeout: sea far build 138 → 51 s; E6 D835 race, retaken), read 19 as before / 30 expected / 13 wrong (D943 fixed 2c5763e2, L16 retaken); `../archive/briefs/acceptance-49f-b.md` on the review page; merged on the owner's overnight word |
| 49f.13 | DONE 2026-12-03: X5 kit format 2 `material`: an image-free kit GLB draws a project material's map/normal/ORM (kit look, editor picker, check rows, closure, MCP); X6 slots the case table keyed to its finders (`case-finders.ts`), unknown slot kept and warned, same instance bytes before/after; E22 new, E2/L11 retaken; D947 (§9) |
| 49f.14 | DONE 2026-12-03: X7 seam slots `seam-horizontal`/`seam-vertical` (table v4, rules edges v8, finder `seams`): two construction materials of one role on a flat wall, a 0.5 m piece from each material's kit that fills it (no winner); `voxel_seam_overlap` in Problems with both materials and a place; kit check row, slot list, slot sheets; E23 new, E2/E22 as before (§9) |
| 49f.15 | DONE 2026-12-03: see-through and cut-away read the cells (world chooses, one 3D mask read by voxel draws and kit pieces); room-shell boxes gone (D730, D866 fixed); E24–E26 new. Cost (D950 open): lroom-above near +3.4–4.9 ms from 2b40f9c5, house-above none; not the cells' reads, arming or focus (each off: no change); cause not traced (§9) |
| 49f.16 | DONE 2026-12-03: review (no must; D951–D954 fixed), phase run at c9f763a9 GREEN (67/67 settled); read 56 / 9 expected / 2 wrong (L6, L7: D955, an older streaming hang, fixed bf9fd9f3 and retaken); D950 (cost) open; `briefs/acceptance-49f-c.md` on the review page; merged on the owner's overnight word. 49f done |

## 9. Results

### 49f.0

**three.js**: npm's newest is 0.187.0 (2026-10-30), the pinned version; nothing newer, no assessment.

**Answer pages**: `docs/requests/temporal-2026-12-02.md` (the 21 open G-rows) and
`docs/requests/thirdlight-demo-2026-12-02.md` (TL-DEMO-01 … 06 and the integration notes), one entry a gap: fixed (with
what to use), not the engine's (why, what to do), or the 49f item / phase that builds it. Each "fixed" claim was read in
today's code: G4 `updatePrefab {fromEntity}` (`commands/src/types.ts:588-596`, `prefab-ops.ts:460-515`, test
`m38-prefab-update`); G6 play content renewed with the play's expiry (`backend/src/play-routes.ts:436-437`,
`play.ts:402-410` `touch` → `backend.ts:189` `onRenewed`); G12 the prefab keeps the whole model
(`project-model/src/content-prefabs.ts:312-315`); G11's ray test (`three-adapter/src/see-through.ts:21-31`,
`:384-412`; default margin 0.25, `project-model/src/see-through.ts:60`). Not the engine's, read the same way: G19
(`features/assets` KTX2 sources), the scan boundary (`workspace/src/resource-files.ts:66-72`, `:176-200`), the request
id (`concepts/editor-and-api.md:15`), the upright controller (`project-model/src/components.ts:862-863`), the
restart deprecation (`runtime/src/scene-control.ts:35`), the fallback adapter's name
(`three-adapter/src/renderer-factory.ts:185-196`). Not verified: G11 in a picture (code only; Temporal is asked to
look). `features/assets` gains "What the folder scan reads".

**The slow list, run once** (`TL_UNIT_SET=slow`, three batches in a `systemd-run` scope capped at 14 G, 1100 % CPU;
seconds are each file's own time in its batch): all green, 29 files, 316 tests, 413 s wall (200 + 119 + 94).

| File | Result | s |
|---|---|---|
| tools/voxel-bench/far-world.test.ts | green | 192 |
| tools/voxel-bench/stream-levels.test.ts | green | 164 |
| tools/voxel-bench/derived.test.ts | green | 122 |
| tests/integration/voxel-world/voxel-fluid-formats.test.ts | green | 168 |
| tools/voxel-bench/stream-speed.test.ts | green | 102 |
| tools/voxel-bench/collision.test.ts | green | 66 |
| tools/voxel-bench/stream.test.ts | green | 67 |
| tools/voxel-bench/level-materials.test.ts | green | 59 |
| tools/voxel-bench/mesh-cases.test.ts | green | 47 |
| tools/voxel-bench/liquid.test.ts | green | 65 |
| packages/three-adapter/src/voxel-light-volume-glow.test.ts | green | 42 |
| tools/voxel-bench/liquid-derive.test.ts | green | 69 |
| tools/voxel-bench/roof-mesher.test.ts | green | 60 |
| packages/voxel/src/far-fine.test.ts | green | 39 |
| tools/typecheck.test.mjs | green | 33 |
| tools/voxel-bench/far-liquid-channel.test.ts | green | 48 |
| packages/workspace/src/voxel-far-fine.test.ts | green | 32 |
| tools/voxel-bench/kit-pieces.test.ts | green | 39 |
| tools/voxel-bench/structure-grid.test.ts | green | 29 |
| tools/check-size.test.mjs | green | 22 |
| tools/voxel-bench/world-host.test.ts | green | 26 |
| tools/voxel-bench/relief.test.ts | green | 28 |
| tools/voxel-bench/walk.test.ts | green | 2 |
| packages/three-adapter/src/voxel-light-volume-reference.test.ts | green | 17 |
| tools/voxel-bench/relief-ring.test.ts | green | 18 |
| tools/voxel-bench/kit-cases.test.ts | green | 21 |
| tools/voxel-bench/large-plants-km.test.ts | green | 15 |
| tools/voxel-bench/case-forms.test.ts | green | 16 |
| packages/backend/src/fbx.test.ts | green | 9 |

`walk.test.ts` took 2 s here (its worlds came from the disk cache) against 22 s on the list; `fbx.test.ts` 9 s: both
may be candidates to leave the list after a whole-suite timing (not changed here).

**Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` RED, 319 s
(`gate-check-20261202-050925`, load mean 9.4): `voxel-guide.test.ts`, in its own process, `read-plants` answered
`fetch failed (cause: ECONNRESET)`, D870's sign at the same step. Fixed in the MCP adapter's `BackendClient` (edf4aa3d):
a GET or a command whose connection is reset before any answer is sent once more (harmless: a query changes nothing,
a mutation's request id is not applied twice), other POSTs surface it, one resend only; proven by
`tests/integration/mcp/backend-client-reset.test.ts` (a real server sending an RST; three of its five tests fail
without the fix). D870 marked fixed; why the backend reset the socket stays inferred. `check --failed` GREEN, 49 s
(`gate-check-20261202-051716`).

### 49f.1

Each fix has a unit test at the boundary it changes; each test was run with its fix taken out and failed as noted.

- **G30** (`ctx.animator(id).play(state, fade)`). Cause: the script handle mapped a missing layer to −1
  (`runtime/src/animator-system.ts`), and the machine has no graph −1, so every two-argument play answered false.
  Change: a missing layer is 0 (`layerArg`); a layer that is no index (−1, 0.5) still refuses. Test
  `animator-system.test.ts` "a play with no layer plays the base layer": without the fix `play('Talk', 0.2)` is false.
- **G25** (a light picked anywhere in its range). Cause: the range circles and direction line are `Line`s hung on the
  light's node, and three's default 1 m line threshold made any ray near a circle pick the light, nearest first.
  Change: the pick leaves out hits on `userData.gizmo === 'light'` lines (`viewport/scene-queries.ts`): a light is
  picked by its icon. Test `scene-queries.test.ts` "picks a light by its icon": a chair inside a 10 m lamp's range,
  behind the circle that crosses the view's axis, is picked; a click near the circle picks nothing; the icon picks
  the lamp. Without the fix the lamp is picked in place of the chair.
- **G16** (a stale retry record blocks the open). Cause: a record's historical entities are checked against today's
  scene rules and any failure blocked the project (`workspace/src/envelope.ts`). Change: in a v4 load, a record whose
  historical entity payload fails the rules is dropped (`validateRetryBlock`'s `dropped`; other record faults still
  block) and the open names it in Problems, `retry_record_dropped`, with its request id, file and the rule's words
  (`store-v4.ts`, `session-v4.ts`); the file keeps it until that scene's next save, which writes the block without
  it. Tests: `tests/integration/retry-records/stale-record.test.ts` (a project on disk whose scene record's entity
  holds an unknown field, opened over HTTP by a real backend: the session opens, Problems names the record, the
  object it made is there, the next save drops it; without the fix the open answers 503 `retry_records_invalid`);
  `request-json-validation.test.ts` R13b and R13c rewritten from "blocked at reopen" to "dropped, the project opens"
  (the behaviour G16 changes).
- **X1** (`setMaterial` without `voxel.id`). Change: the command fills the id before validation
  (`commands/src/material-ops.ts` `withVoxelId`): the material's own id if it has one, else `freeVoxelId` over the
  records and the ids the world cells hold, which the workspace reads from the region files only for such a command
  (`command-v4.ts`, `heldMaterialIds`); the stored record and the answer's `change.next` hold it. Test
  `tests/integration/voxel-world/material-voxel-id.test.ts` (over HTTP; cells hold ids 1 and 2 with no record, a
  record holds 3: the new material gets 4, stored on disk; a resend keeps 4; the next gets 5). Without the id fill
  the command is refused `field_missing`; without the cell read it takes 1.
- **X2** (a decal-only trim sheet). Change: `trimSheetErrors` accepts `rows: []` when the table has cells
  (`project-model/src/trim-sheet.ts`); every reader of `rows` iterates it, so each takes none (the safe mip level is
  the sheet's deepest, no row warnings, no slot found). Tests: `trim-sheet.test.ts` "a decal page" (valid only with
  cells, canonical, readers; the Texture Designer's decals-only layout imports) and `decals.test.ts` (a project whose
  decal material's sheet has no rows validates, ships the sheet, samples its cell). Without the fix all three fail.
- **X4** (strength on smooth and flatten). Change: edit command version 6 adds `strength` (0 … 1, absent 1, left out
  when 1) to a `smooth` or `flatten` brush (`voxel/src/edit-command.ts`); the surface stroke's weight is multiplied
  by it (`edit-surface.ts`). Strength 1 gives exactly today's cells; strength 0 is accepted and changes nothing, so
  the route refuses it `no_change` as any stroke that changes no voxel. The world mode's Sculpt panel shows Strength
  for Smooth and Flatten (default 100 %), and the brush tool sends it under 1. Tests: `edit-strokes.test.ts`
  "version 6" (fields; 1 equals v5 cells byte for byte; 0 writes nothing; a half flatten goes half way, equal cells
  twin and redo), `tests/integration/voxel-world/brush-strength.test.ts` (over HTTP: the oracle's cells on disk for
  0.25, equal cells again after an undo, today's cells at 1, `no_change` at 0), `voxel-brush.test.ts` and
  `voxel-brush-tool.test.ts` (the command and the panel's uses). Without the weight change the quarter stroke writes
  today's cells and the tests fail. The editor's own expected commands move from `v: 5` to `v: 6`.

Nothing stored, shipped or validated beyond X1, X2 and X4 as worded. Docs: `features/voxel/materials.md`,
`agents.md`, `edits.md`, `world-editor.md`, `features/decals.md`, `features/projects.md`, the MCP tool text, the
render spec (X1), the format spec's "Stroke command v6", `format-versions.md` (edit command 6, X2), `voxel-engine.md`.

**Check**: generators (references for the new fields), build, lint, docs check by hand; `tools/gate.sh check` RED,
327 s (`gate-check-20261202-054358`): `tools/voxel-bench/edits.test.ts` held version 6 as the next unknown edit
command version, which X4 makes a read one; the test now names 7. `check --failed` GREEN, 37 s
(`gate-check-20261202-054940`).

### 49f.2

**Cause.** Two halves of G23 (survey row; Temporal's `residence`). (1) `VoxelFloors.riseAt` (runtime
`voxel-floor.ts`) took the first hit of a ray down from 4 m over a body's feet and accepted every collider of the
world, a structure grid's `voxel:<world>:grid-N` among them: a body standing on a room's floor under a ceiling lower
than 4 m was lifted onto the roof when the world's fine ground replaced the coarse floor under it, though the comments
said "holds the body inside it". (2) `collisionReadyAt` (runtime `voxel-world-host.ts`) asked only the world grid's
collision ring, so a body placed in a house whose grid had not streamed in was let go on the world's ground under it
and fell through the house's floor.

**Change.** (1) `riseAt` takes a cell reader from its host: no lift unless the cell just over the feet (5 cm) is a body
(material not air, a body role by the role traits table; the structure's cell where it is not air, else the world's,
as `ctx.voxels.get` reads it); then it climbs half a cell at a time to the first open place (at most `FLOOR_LIFT_M`)
and meets the fine collision by a ray down from there, so the lift never crosses open space. (2) `VoxelGridHost
.collisionReadyAt` (runtime `voxel-grid-host.ts`): true where the grid's files hold nothing in the point's chunk
column (or nothing within the ring's height of the body); else the grid's collision ring's `columnSettled` over its
own chunks (`counts`, a new optional filter of `CollisionRing.columnSettled` in `voxel/collision-ring.ts`: chunks past
the box its files hold are never streamed), each chunk counted once its ground was whole (all sections' results, or
its collision-only result) and built into the grid's one body (`GridBody.built`: its parts go in at the end of the
task). The world's `collisionReadyAt` is the world's answer and every grid's. The ground is latched (kept until the
chunk unloads) because a grid chunk's `chunkReady` was seen to go false again: with the body lifted onto the roof (the
old lift), the chunk's top sections, stranded while the focus was low, read as waiting for the chunk over them once
the focus rose within the same chunk (the plan wants it, no read was asked: no replan), and the collision-only result
had already gone; without the latch the body stood held for good.

**Tests** (`tools/voxel-bench/collision-ready.test.ts`, the runtime's world host over region files on disk, real
workers, the far cache's floor from memory as before, Rapier; a flat 128 m world and a closed 6 × 5 m room by the
building generator, 3 m from floor to ceiling, in grid 1; neutral fixtures). Each was run with its fix taken out:
- "a body standing on a room's floor under a 3 m ceiling stays there": world reads held, the body rests on the room's
  floor (0.5 m) over the coarse floor; the world's chunks let in, the floor is handed over (4 hand-overs), no lift,
  the body stays within 0.1 m of the floor. With the old ray: lifted to 4.0 m (the roof); the test fails ("no lift").
- "a body the fine ground holds inside it ... is lifted out onto it": the far cache made from the same ground 2 m lower,
  the body rests at −1.99 m inside the fine ground; at the hand-over it is lifted once to 0 and rests there (today's
  case kept). With the lift taken out it stays inside and falls (−3.99 m, not grounded): the test fails.
- "a body placed in a room whose grid has not streamed in waits for the grid's floor": the room 3 m up on its own, the
  grid's reads held; with the world's ground in place the body is held 60 steps where it was placed
  (`collisionReadyAt` false), then the grid's reads let in, it is let go and rests on the room's floor (3.5 m), never
  lower. With the grid check taken out it is not held and falls: the test fails.

The rig opens the world round the body's place: opened at the origin and moved before its held reads were let go, the
world grid's chunk under the body's chunk (−16 … −32 m) was never read and the column never settled (the floor kept
holding the body); seen only with reads held across the move, not chased here (noted for after).

**Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` GREEN, 322 s
(`gate-check-20261202-061421`).

### 49f.3

**Cause (G29).** Reproduced with the runtime's world host, real workers and a neutral house by the building generator
in grid 1, the focus on a body on its floor (load ring 32 m high): the house's chunk was resident, collided and counted
ready, yet its walk graph had no chunk and `findPath` answered `unknown (from)`, as Temporal saw. `WalkGraph.make`
needs every section's result; the house's top sections reach the chunk over it, which is past the ring's height and
never coming, so they are stranded (drawn and collided as the world's edge, `chunkReady` true) and the chunk was never
made. The world's ground chunk had the same at its bottom (its lower sections reach the chunk under it): the world
grid's graph was empty too. Not collision-only results (the survey's inference): they are a body's stand-in until the
full results come. A second way to `unknown (from)`: a query asked while a resident chunk's results are still being
derived read it as not loaded (nothing waited for it).

**Change.** `WalkGraph.make` reads a stranded section as not known (`VoxelStreamer.sectionStranded`, from the section
derives' own rule) and makes the chunk from the sections that have results (none: not known). `WalkGraph.stale` also
holds a resident chunk with no part whose level-0 results are coming (`VoxelStreamer.resultsComing`: not ready, not
stranded, near only within the detail ring's reach), so a query reading it waits, as for an edit's chunk;
`anyStale` keeps those a query read until they are made, so a path across structure grids waits for the grid too.

**G22.** A game observation section `voxels` (`GAME_OBSERVATION_SECTIONS`; runtime `voxel-observe.ts`,
`RuntimeInstance.voxelObservation`, the sim access's `voxelObservation` over the worker's `voxels.observe` query, the
preview's observation): a world's rooms (enclosed regions as `regionAt` answers them, nearest the first player first),
the portals on their boundaries (as `portalsOf`, a door prop's state with each) and the newest path answers the scripts
were given. `OpenRegionStitch.regionList` lists the regions. Door objects stay outside the walk (documented in
`features/voxel/scripting`).

**Tests** (each run with its fix taken out):
- `tools/voxel-bench/grid-walk.test.ts` "walks a chunk whose sections at the load ring's height are stranded": the
  house's and the ground's chunks have stranded sections; both are walked; a path across the house's floor and one on
  the ground in front are `found`, the first inside the walls. With stranded sections read as before: no part for the
  house's chunk (the test fails at `chunkAt`).
- same file, "a path asked while the house's chunk is resident and still deriving waits": the house chunk's derives
  held in the gated worker; the path is not answered for 30 steps, then `found` once they land, not `stale`. Without
  the wait: answered at once `unknown`, reason `from` (Temporal's answer).
- `tools/voxel-bench/world-host-grids.test.ts` "a game observation lists the houses' rooms ...": three houses (0°,
  30°, 45°), a shut door prop in one: `voxelObservation` lists three rooms, each equal to `regionAt`'s answer from
  inside and naming its grid; each room's one portal joins it to the outdoors, the shut door's naming its prop; the
  three paths the script was given, as answered. Without the path record: no paths (fails); without the room listing:
  `roomCount` 0 (fails). The rig's ring is 64 m: at 40 m the 45° house's room is `unknown`, D928.

Nothing stored, shipped or validated beyond an observation section. Docs: the MCP tool text, `features/voxel/scripting`,
`voxel-engine.md`. D928 opened (regions skip a chunk with a stranded section).

**Check**: generators (the limits page's new observation bounds), build, lint, docs check by hand; `tools/gate.sh
check` RED, 322 s (`gate-check-20261202-064727`): `tests/integration/m28-coop/co-op.test.ts` reads the runtime's
private `captureWorld`, which this item had folded into its one caller to keep `RuntimeInstance` within its member
ratchet; restored, and `onInactiveChanged` (one caller, no reader) folded instead. `check --failed` GREEN, 36 s
(`gate-check-20261202-065525`).

### 49f.4

**Built (X3 as worded).** `deleteVoxelWorld {world}` and `renameVoxelWorld {world, to}`: voxel world ops (in
`VOXEL_WORLD_OPS`, so the editor, MCP and the wire carry them) applied on the project's undo line
(workspace `voxel-world-names.ts`, two new step kinds in `undo-timeline.ts`). The objects naming a world are read once,
project-model `worldReferences` over `WORLD_NAMING_COMPONENTS` (`voxelWorld`, `voxelStructure`, `waterBody`,
`fogBody`; splines and stamped objects take their scene's world). Delete refused `world_in_use` with `named`; rename
refused `world_exists` for a folder or a name objects use, `invalid_request` for a bad or the same name. The rename's
scene edits ride its answer (`scenes`) and each goes on the change feed (backend `voxel-routes.ts` `onScenes`,
`session-routes.ts` for a step); the structure follow-ups skip a step that only moved a folder (`moved`).
`VoxelWorlds.release` lets go of a world (queued commands waited for, a full far build cancelled, a fine bake stopped,
the world closed, its by-name state dropped); `renamed` keeps the bake level and sea last seen under the new name, so
a rename starts no bake and rewrites no sea. `VoxelWorlds` stayed within 80 members by moving five scene lookups
(placements, structures, sea, water and fog bodies) to module functions. Editor: `ui/VoxelWorldNames.tsx` beside New
world… (`session/voxel-world-names.ts`; the world list from `queryVoxels`). Manual (creating, limits), the op
reference, MCP text, the format spec (X3 entry) and voxel-engine.md updated. Nothing stored beyond X3.

**Proven by.** `tests/integration/voxel-world/voxel-world-names.test.ts` (real backend over HTTP, files on disk; a world
with ground, a structure grid and a built far cache, named in two scenes): rename moves folder and far cache (every
hash equal under the new name), rewrites all three objects, the old name is 404; one undo puts hashes and names back,
redo and undo again exact; refusals (taken folder, name only objects use, bad, same, missing); delete refused while
named, `named` lists all three objects; an unnamed world's delete removes folder and cache, undo restores every hash,
redo, undo. `packages/workspace/src/voxel-world-names.test.ts` (real service and line, the real far build held after it
read the world): a delete and a rename sent while the build is in flight answer at once; once the build ends nothing is
under either name; the world (undone, or renamed) builds its own. project-model `worldReferences` (all four components,
a scene given twice); editor `voxel-world-names.test.ts` (args, messages, the offered worlds). Broken on purpose, each
failed: the delete check skipped (refused test red), the rename undo's scene undos skipped (rename red), the undo not
moving the far cache back (delete red), the build's cancel skipped (both workspace tests red). Over HTTP the in-flight
case cannot be held (a source-run backend builds far caches in process, blocking for the whole build): it is the
workspace test. The world menu's look is unverified (no picture taken).

**Check**: generators (the op reference and MCP pages), build, lint, docs check by hand; `tools/gate.sh check` RED,
328 s (`gate-check-20261202-072434`): `tools/manual-voxel-chapter.test.mjs` wants a heading of the voxel chapter for
every voxel world op the MCP text names (`renameVoxelWorld`, `deleteVoxelWorld` were missing); the heading added
(`creating.md`, "Rename or delete a world"). `check --failed` RED, 31 s (`gate-check-20261202-073020`), by the gate's own
rule, not the test: the file passed alone, but the fix lies in `docs/`, which `tools/gate-failed.mjs` leaves out of the
code digest (`notCode`), so it judged the file unchanged and order-dependent. The failure was deterministic (the
assertion named the two ops) and the fixed file passes. For the lead: a unit test that reads the manual is not judged
right by `--failed` after a docs fix; not changed here.
The lead made `docs/manual/` count as code in `tools/gate-failed.mjs` (its test extended); `check --failed` then GREEN,
31 s (`gate-check-20261202-073347`).


### 49f.5

**Measured before (2026-12-02, this host, Intel Iris Xe, WebGPU, low tier, 1280 × 720 at the 30 Hz cap).** The bench
is new: `node tools/voxel-bench/run.mjs play-start [--starter] [--press-connected] [--plays N]` (`play-start-cli.ts`):
the editor opened on the project, Play pressed, stopped and pressed again, each play read on one clock from the
press: the start answer's `timings` (the backend; `closure.*` the content closure's stages), the page's own start
timings (play diagnostics `startTimings`), a recorder in the game's page each animation frame of the voxel draws
(`__tlVoxelPlay.stats()`: first batch, first near chunk, first far node, near and far counts still for 3 s) and the
simulation's streaming each second (reads, derives, swaps, the job pool). Staging ran under an 8 GiB cap as production
does (the texture encoder's pool is then **1 worker**: min(4, cores − 2, ⌊8 GiB / 4 / 1.25 GiB⌋)). JSON and logs in
`~/.cache/thirdlight-phase49f/work/49f.5/`.

- **Town, cold** (`town-cold-before-1`): staging stopped, the town's assembled texture arrays and what they are made
  from moved out of `cache/imported/` (every `texture-slots-2-*`, `texture-mean-1-*` and `height-alpha-2-*` folder,
  99 entries, 315 MB), staging started, the editor opened and Play pressed once it was connected. The browser's caches
  are cold on every run's first play (a fresh profile: the shader cache too). The far cache was current (not cleared:
  an 8 km whole build is minutes, made when the world is first opened, not per Play; Play draws near chunks while
  its far field waits).
- **Town, warm**: every cache in place, staging started fresh, Play pressed after the Scene view settled (two runs of
  two plays). **Starter**: a fresh backend with a project made from `templates/starter-3d` (cold by construction: no
  import cache, no far cache; the editor's Play build made ahead after its file check).

| ms from the press | town cold, play 1 | town cold, play 2 | town warm (4 plays) | starter, play 1 |
|---|---|---|---|---|
| start answer (backend total) | **35,884** | 79 | 56–289 | 139 |
| of it the closure's assets stage (texture arrays assembled) | **35,274** | 17 | 15–22 | 5 |
| game page made (iframe's time origin) | 35,903 | 81 | 55–352 | 142 |
| simulation worker ready | 36,538 | 341 | 669–1,029 | 754 |
| first frame (precompile 24–200 ms in it) | 36,851 | 537 | 919–1,365 | 1,313 |
| first voxel batch arrived | 36,742 | 782 | 817–1,240 | 991 |
| **first near chunk in view** | **38,320** | 1,397 | **2,284–13,814** | 3,132 |
| first far node in view | 40,567 | 1,850 | 2,689–3,739 | 1,328 |
| near and far counts still 3 s | 45,326 | 23,571 | 8,665–15,687 | 4,309 |

Read: (1) **the minute is the texture arrays**. A Play whose voxel (or slot) texture arrays are not in the import cache
waits in its start route for every array to be assembled and encoded, one after another (`closureSlotArrays` awaits
each), on the one encoder worker an 8 GiB process gets: 35 s on the town's placeholder sets, more with the demo's
eight original-resolution PBR sets (TL-DEMO-03). Nothing is drawn meanwhile and the editor shows nothing of it. The
encode runs on the backend's host, not the player's: on the RTX 5090 the owner played against this host's service,
so the GPU does not change it (inferred). It returns after any texture change of a voxel material (a new array key)
and after a cache is lost. (2) Once the content is there, the page's own stages are about 1 s to the first frame
(the bundle, the worker's start, the renderer, the precompile); the far field is in view 1.3–3.7 s after the press.
(3) **The first near chunk varies**: 1.4–3.1 s in four plays, 11.1 s and 13.8 s in two, with the first far node at
2.7–3.7 s in all; the simulation had read and derived the ring by then (derives rising past 1,000 a second): the
near chunks round the eye wait somewhere after the derive (next to measure). (4) The minute was not seen warm on this
host; shader and pipeline compiles are not on the critical path here (precompile 24–200 ms; the browser's shader
cache is cold on each run's first play).

**Fix 1: a Play waits for no texture encode** (exporter `closure-texture-slots.ts`, backend `texture-slots.ts`,
`play-m3.ts`). Every slot list's array is now asked for at once (they were awaited one after another), and a Play (or
the build made ahead of one) asks the assembler for a **stand-in** of each voxel map's array instead of waiting:
the array itself when it is made (or joinable from its layers as stored), else the newest preview an editor view had
made of it (held in memory until the array lands), else nothing; when one voxel map has no stand-in, no voxel map
ships and the worlds draw their plain looks. The array itself goes on being made in the background for the next Play;
the start answer counts the maps not at full size (`textureStandIns`). An export still waits for every array. A first
cut shipped the preview made at the start: measured, it waited 15 s behind the editor's queued encodes on the one
worker (`town-cold-after-2`, previews 14.9–16.2 s each), so the start now never asks for an encode. Proven by
`tests/integration/play-start/play-start.test.ts` (a real backend over HTTP, a fake editor on its socket, 512² PNG
textures imported, a voxel world and material): with nothing previewed the first Play answers `textureStandIns: 2`
and ships no voxel array; once the arrays are made the next Play ships them 512 wide and no stand-in; after a view
asked for previews of new surfaces, the next Play ships the two previews, 256 wide. Broken on purpose: with the
stand-ins off (`slotStandIns: false`) the first Play waits and answers no `textureStandIns` (red); with no preview held
the third Play ships no array (red).

**Fix 2: a level swap's seams go in the near lane** (voxel `stream-seams.ts`). A swap draws nothing new until every
seam it adds is built, and the swap that first draws the level-0 ring round the focus waited in the mip lane behind
the far lane's loads and derives of the whole load ring (the pool's queued kinds in the slow plays: `load/far` 40–89,
`mip/mip` 140–217, `seam/mip` 22 waiting for 10 s; the near chunks then landed 1–2 s after the far field finished,
`town-warm-diag-1..3`). Proven by `tools/voxel-bench/stream-first-swap.test.ts` (real workers, region files): the
levels first drawn without level 0, then one worker kept busy with far-lane jobs and level 0 let in: the swap that
draws it lands, seams built, while far-lane jobs still wait. With the seams back in the mip lane no swap draws level 0
in 400 updates (red).

**Measured after** (same host, cap, tier and bench; staging under 8 GiB; the town's texture caches moved aside again
for each cold run and every original put back after the last; `town-cold-after-4`, `-5`, `town-warm-after-lane-1`,
`starter-after-1`):

| ms from the press | town cold, play 1 | town cold, plays 2–3 | town warm (5 plays) | starter, plays 1–2 |
|---|---|---|---|---|
| start answer | 752–1,581 (was 35,884) | 85–165 | 78–1,486 | 56–155 |
| of it the texture arrays (`closure.assets.arrays`) | 29 (was 35,274 for the assets stage) | 24–28 | — | none (no voxel arrays) |
| first frame | 2,779 | 560–908 | 487–2,396 | 770–1,290 |
| **first near chunk in view** | **2,711–3,930** (was 38,320) | 1,429–2,129 | **1,434–3,662** (was 2,284–13,814) | 2,469–3,354 |
| first far node in view | 3,950–4,425 | 1,840–2,666 | 1,944–4,077 | 930–1,510 |
| near and far counts still 3 s | 36,654 | 24,555–33,451 | 25,519–35,931 (was 8,665–15,687) | 3,304–3,354 |

The first voxels draw within 4 s of the press on every start measured. The cold town's first Play draws its plain
looks (`shots-cold/play-1.png`, opened: the ground and walls near-white, the kit roofs coloured: a voxel material's
plain look is white where its surfaces have textures); its second Play drew the preview arrays an editor view had
asked for (`play-2.png`, opened: the town textured, softer). The counts settle later than before (25–36 s against 9–16
s): the near ring now arrives in more, smaller swaps while the outer ring loads, and each changes the counts the
settle reads; nothing is missing at the end (the same final counts). Not reproduced here: a minute warm; the owner's
RTX 5090 Play ran against this host's backend, whose encoder (one worker under 8 GiB) is what the minute was
(inferred, not measured on the owner's machine).

**TL-DEMO-03: the stage a start prepares** (backend `play-start-progress.ts`, protocol `PlayStartProgress`, editor
`session/play-start-watch.ts`, the toolbar, MCP `tools.ts`). Proven by `tests/integration/play-start/play-start.test.ts`
(the stage named from the stages ended so far, the closure's inside; over HTTP every reading taken while the first
start ran named a known stage, in the start's order; idle answers `starting: false`) and
`packages/editor/src/session/play-start-watch.test.ts` (read each interval until stopped, the stage shown in whole
seconds, a failed read skipped, a refused start's notice naming its stage). `tl_play_start`'s `startProgress` on a
timeout is not proven by a test: no start could be held long enough in Node to time out deterministically (a 2048²
texture changed on disk did not hold the check stage past 100 ms); the first cut dropped the progress when the
caller's connection closed, found while trying, and it now lives until the route ends.

**`ctx.scenes.ready`** (runtime `voxel-ready.ts`, `voxel-worlds.ts` `readyFor`, `runtime-scenes.ts`, `scene-control.ts`;
voxel `nearFieldDraws`). Proven by `tools/voxel-bench/world-host.test.ts` "a scene ready after it is loaded" (a runtime
with a world streaming region files through real workers, Rapier): the start scene's `ready` is false until the near
field draws its focus chunk and true from then on (never true while it did not), an empty scene loaded later is ready;
a load with `waitReady` shows `settling` while its world is in and not ready and ends on a ready scene. And
`collision-ready.test.ts`: a world is not ready round a body whose column is not settled, and is once it settles.
Broken on purpose: readiness ignoring the worlds (both runtime tests red); `waitReady` ignored at arrival (the
transition test red). Docs: the game-flow concept page, the Play tools page, the generated script reference, MCP text.

**Check**: generators (the script and graph reference, the behavior typings, MCP text), build, lint, docs check by
hand; `tools/gate.sh check` RED, 340 s (`gate-check-20261202-085436`): `tests/visual-script/catalogue.test.ts` (its
stand-in `ctx.scenes` had no `ready`: given one, as for the other scene reads) and `tools/manual-links.test.mjs` (the
reference generator paged the script types anew as `ctx.scenes` grew, and the voxel scripting page linked two pages by
their old names: relinked). `check --failed` GREEN, 35 s (`gate-check-20261202-090031`).

### 49f.6

Measured 2026-12-02 on staging's town at low (the Iris Xe, the 30 Hz cap) with the switches that exist
(`?voxelLight=off`, `?surfaceRead=level0|coarse`, `?voxelVolume=rays:16`, `liveMs:10,idleMs:5`), medium and high, the
cache edits and the headroom orbit; the far cache current (revision 1337 = the world's). The finding page:
`docs/research/lighting-diagnosis-49f.md` (runs, settle and dispatch tables, every picture by path with its reading,
the causes ranked, the cost per tier); raw output `~/.cache/thirdlight-phase49f/work/49f.6/`. In short: the settle is
the update's dispatch bound by one thread's latency (2.5–3 ms whatever it holds) read by the pacing as a cost a brick,
so it holds 3–4 bricks a frame in a room (settled 16–32 s at low; 2–8 s with the share at 10 ms); it shows because a
restart keeps the old light nearest first, an unlit brick reads the bright outdoor ambient, and refining runs for
minutes. The blotches are four rays a face of a small bright source with a quarter of the history kept and a filter
that fades first; level 0 holds them, the coarse levels leak; outdoors part is the placeholder textures. With the
volume off the sun and lamps are lit as before; rooms read the street's ambient. Cost at low: the update 5.29 ± 1.69
ms at the orbit, the read about +2 ms of near. The lighting phase: `docs/plan-phase-49g.md` (PROPOSED: options A fix
the volume, B direct only at low, C a screen-space hybrid, D a bake; five questions). No product code changed. Bench notes: the
headroom run with the volume off read no GPU numbers; a backend left by 49f.5's starter bench (pid 1774574, its own
scope) was running and was not touched.

**Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` RED, 321 s
(`gate-check-20261202-095202`, load mean 9.5): `tools/voxel-bench/fluid-physics.test.ts`, the ambient sound test, placed
the block's falls loop at x −14 against −14.5. Not this item's change (docs only): the test's wait for the four falls
steps the game, so the ambience swept meanwhile, and a sweep that ended while one side's chunk was arriving started the
loop where three falls pooled; a loop keeps the place it started at (49b's rule, kept). The test now begins the
ambience again once the block is loaded (`ambience.reset()`), so its loops are placed from the whole block; the
product is unchanged. `check --failed` GREEN, 113 s (`gate-check-20261202-095807`).

### 49f.7

**TL-DEMO-05** (`tools/voxel-bench/structure-opening-frame.test.ts`, 3 tests): a neutral 16 × 12-cell house authored
from (0, 0) with a 1-cell gable overhang, a 1 m door on each of its four edges (0 and 1 run forward, 2 and 3
backward), anchored as `createEntity` anchors it. (1) Each opening's `openingCells`, its generated `opening` cells and
its `openingFrame` equal the span counted apart from the engine (`at` cells from the edge's start toward its end) on
the stored outline, and the frame of the definition as sent lies exactly the overhang's cells off. (2, 3) Placed off
the origin, unturned and at 30°: the runtime's point read (`structureAt`, `ctx.voxels`' rule) answers opening inside
the frame's span and wall past it, and rays through the wall against the grid's colliders (each chunk derived and
given to the grid host's own `GridBody`, now exported for it, in the real Rapier port) pass inside the span and stop
1 m on at the wall's face past it. Broken: the backward edge's `a − 1 − j` made `a − j` turns (1) red (edge 2 one cell
off); the grid body placed 0.5 m off on x turns (2) and (3) red. The engine agrees with itself; the demo's offset is
the anchor: its pump station was sent from (0, 0) with `overhang: 1`, stored from (1, 1) (its scene file), so edge 0's
`at: 3` is grid cells 4–5, X 2842.0–2843.0 at the object's X 2840, as the demo measured. No product code changed for
it; the anchor is now written in `docs/manual/features/voxel/structures.md` and `agents.md` (§7: default chosen).

**TL-DEMO-06**: not reproduced. One bench editor Play (`run.mjs play-start --starter --plays 2`, capped scope, this
host's Iris Xe, WebGPU; the bench now also records any console line naming an external image, with its type and
frame) logged no `CopyExternalImageToTexture` warning. Read, with no closed or wrong-kind image found reaching an
upload: the editor's Scene view textures (`scene-assets.ts`, ImageBitmaps freed with their last holder), the game
page's (`material-library.ts` `decodeTexture`, the same holds; sampler copies are dropped before or with their
source), the model thumbnails (their bitmaps closed after the frame that drew them), the crack layers (a bitmap read
into bytes, never uploaded), the sky (its equirect copy made from the held texture, held for the environment's life),
the editor's icons (canvases). Left unconfirmed. The same run logged a different error in the editor's own page:
D929 (an empty fragment output struct, a node material's pipeline invalid), also in 49f.5's starter run; not traced.

**Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` GREEN, 326 s
(`gate-check-20261202-101151`).

### 49f.8 close fixes

The review's findings (§7, "49f-a independent review"), fixed on `phase-49f-a` (0719ab2a, 22845e06, 2ee01507). Each
test was run with its fix taken out and went red as said.

- **D930, readiness that always comes** (runtime `voxel-ready.ts`, `runtime-scenes.ts`, `voxel-world-host.ts`'s
  `opening` read). A world is ready round a focus outside its box once the box's nearest chunk draws, or at once when
  that chunk is past the load ring round the focus; a character outside the world waits for nothing; a world that
  could not be opened (warned) holds nothing up. A `waitReady` transition ends after `SCENE_READY_WAIT_S` (30 s of game
  time, §7) and reports `scene_ready_timeout`. Proven by `tools/voxel-bench/world-host.test.ts` (real workers, region
  files, Rapier): a scene naming a world whose open fails and a world whose focus is 10 km over its top ends its
  `waitReady` transition ready (red with a failed open read as not ready, and red with the focus chunk asked as before:
  the transition then ran to the bound, not ready); a world whose open never answers keeps the transition `settling`
  and then ends it at the bound, not ready, with the problem (red with the bound taken out: settling for twice the
  bound). Not tested: a character standing outside the world (the harness has no character). Docs: game flow, the
  script reference (`ready`, `waitReady`).
- **D931, rename or delete under a Play** (workspace `voxel-world-names.ts`, backend `backend.ts`). Refused
  `world_in_play`, naming the Play, while the running Play's content names the world; after the Play stops the rename
  goes through. Proven over HTTP in `tests/integration/play-start/play-start.test.ts` (a real backend, a fake editor):
  rename refused, the folder unmoved; with the object naming the world deleted, delete refused too; after stop, the
  rename moves the folder (red with the check taken out: the rename answered 200 during the Play). Docs: creating
  ("Rename or delete a world"), MCP text, the op's answer doc.
- **D932, the first Play's stand-in** (backend `texture-slots.ts` `standIn` and `base` sharing `baseColours`,
  `height-alpha.ts` `meanKnown`, `texture-encode.ts` `solidKtx2Array`; exporter `closure-texture-slots.ts` passes each
  voxel map's neutral via project-model `voxelMapAbsentLayer`). With no held preview a map ships its layers' mean
  colours, one 4 × 4 block a layer (§7); the plain look is left only for a map whose stand-in could not be encoded. On
  a server with no encoder, the first stand-in of a project writes a `converter_unavailable` Problems line. Proven by
  `packages/backend/src/texture-slots.test.ts` (real service and files, the inline encoder; texels read back by the
  pinned Basis transcoder): the stand-in's layers equal the `base` colours the editor's route answers, ±2; with no
  encoder and no means known the texture layer draws the neutral asked for and the constant its own, and Problems hear
  it once over two stand-ins (red with the stand-in left null: no stand-in; red with the line not told). And the
  play-start HTTP test: the first Play now ships both maps 4 wide, albedo layers the placeholder textures' sRGB means,
  normal layers a flat normal or their own mean (red with the stand-in left null: `{}` shipped). Docs: Play tools,
  MCP text; the stand-in fields documented as voxel map names (`play-m3.ts`, `content-closure.ts`).
- **The progress test** now needs one named stage read while the start ran (red with the route always answering
  `starting: false`: "no progress reading named a stage").
- **`ANSWERS_KEPT`** is defined once (workspace `voxel-world-answers.ts`), imported by the four users.
- **The Play button** is disabled from the press (editor `session/play-start-watch.ts` `startPlayOnce`, used by
  `usePlaySession`): the pressed state shows at once and a second press while a start is open sends nothing. Proven by
  `play-start-watch.test.ts` (red without the pressed state: nothing shown; red without the guard: a second start
  sent). The button itself is not rendered by any test (no editor UI test renders the toolbar).

**The picture** (`node tools/voxel-bench/run.mjs play-start --press-connected --plays 1 --shot …`, capped scope;
staging at 8 GiB, its far cache current (queryVoxels: `far` current) first; the town's 58 `texture-slots-2-*`,
`texture-mean-1-*` and `height-alpha-2-*` entries moved aside, staging started, Play pressed once connected; then
staging stopped, the 15 entries the run made removed and the 58 put back, the list checked equal):
`~/.cache/thirdlight-phase49f/work/49f.8-fix/shots-cold/play-1.png`, opened, against 49f.5's
`work/49f.5/shots-cold/play-1.png`. **Sees**: the cold first Play's town in colour: green grass on the valley and
hills, grey rock on the steep slope, brown-pink dirt patches, the river bed grey, brick-red and brown walls, one grey
stone house, red roofs; where 49f.5's was white ground, white hills and white walls with only the roofs (kit pieces)
coloured. **Wrong**: surfaces are flat colours with no texture detail (expected of a mean; the arrays land at the next
Play); a few gable ends and one house side still read white or near white (likely materials whose mean is light: not
traced); faint horizontal banding on the near grass (the terrain, not the stand-in: 49f.9's); the camera stood
elsewhere than in 49f.5's shot (a different start point in the bench's timing), so the two are not the same view.
**Sure**: that the ground and walls are no longer the plain white, yes; that they are the mean colours and not a
preview, likely, not proven: the start answered in 1.9 s (`closure.assets.arrays` 283 ms), long before a preview (15 s
each in 49f.5), and the bench does not record `textureStandIns`. First near chunk 4.1 s, first far node 4.6 s from the
press (`town-cold-means-1.json`), in the range 49f.5 measured after its fix.

**Check**: generators (the graph reference pages followed `ready`'s text), build, lint, docs check by hand;
`tools/gate.sh check` RED, 332 s (`gate-check-20261202-105434`): `tests/integration/voxel-world/voxel-sea.test.ts`, its
`editVoxels` POST right after a far build waited for failed in 28 ms with `UND_ERR_SOCKET` (other side closed): fetch
reused an idle keep-alive socket the server had closed meanwhile, as 49b.6 found for the file's GETs; nothing of
this change's. The file's `post` now sends once more on such a socket when the command carries a request id or is a
query (harmless: a kept answer is given again). `check --failed` GREEN, 55 s (`gate-check-20261202-110208`).

### 49f.8 phase run

**The run** (`gate-phase-20261202-110401`, at bda991ab): build 25 s, lint clean 90 s, unit RED (1 failed, 1021 passed,
4 skipped, 589 s: `tools/voxel-bench/world-host.test.ts`), boot 5 passed (26 s), perf recorded (30 fps, GPU frame
22.96 ms, page heap 599 MiB), pictures RED (53 of 54 taken and settled: E6 did not settle), 2961 s, memory peak 10.6 GB.

- **`world-host.test.ts`, the path past the ring answered `unreachable`** (expected `unknown`). Cause: 49f.3 walks a
  chunk whose sections are stranded (a chunk at the load ring's side: its outer sections reach the chunk past the
  ring), and its stranded cells stand nobody; a step from the chunk's known cells into them landed on nothing, so the
  ring's side had no frontier and a search out of the ring ran out of graph: `unreachable`, which a game reads as no
  path at all (the module's own rule: unknown is not unreachable). Fix (voxel `walk-graph-cells.ts`, `walk-graph.ts`):
  a chunk's part notes its sections not known (`unknownSections`); a step into one sets the stepper's `unknown`, as a
  step into a chunk not known does; the chunk's own cells that step into them (`innerFrontier`), and a neighbour's
  cells stepping into them across a face, are frontier. Test: `walk-graph.test.ts` "answers unknown, never
  unreachable, past a chunk at the ring's side whose outer sections are stranded": flat ground walled on three sides,
  chunk x 1's outer sections stranded; the path out (both levels) answers `unknown` ending at x 47, the reach
  `unknown`. With the section check taken out: `unreachable`, as the run saw.
- **Same file, the frame profile's pool had 4 workers** (expected 2): the path case failed before its
  `h.rt.dispose()`, so its pool stayed open and `livePoolQueues` summed both. No change of its own: green once the path
  case is.
- **The file run once after the fix** (capped, `TL_UNIT_SET=slow`): 16 of 16, 26 s. The walk files (`walk.test.ts`,
  `grid-walk`, `walk-feed`, `walk-graph-town`, `world-host-grids`, the voxel package's walk tests): 55 green.
- **E6 UNSETTLED** ("streaming (chunks/bricks 246/17992)" at its 120 s). Traced with the screen's own reading every
  poll and the Play's LOD counters (four runs, the trace not committed): the Perf far camera orbits and never stops, so
  the near field's levels flip every ~10.5 s (two level-1 nodes split into 8 level-0 chunks for ~3 s, then join
  again; `levelChanges` +1 a flip, no node lost, no derive: the levels' hysteresis against the orbit's 24 m sweep).
  Between flips the counts are still for 3 s, but the light volume's stale bricks rise again every ~10 s and drain at
  ~100–150 a second, so E6 settles only when a drain beats the next rise: 59 s, 100.5 s, 69.9 s and one unsettled run
  on the same code (E6 took 55–100 s in the last seven phase runs and was unsettled once before). With the swap seams
  back in the mip lane (49f.5's change undone, built and run once): 99.6 s, the same pattern: not 49f.5's. Not fixed
  here: the drain is the light volume's pacing (D852, plan 49g, proposed); D835 narrowed with this trace. The settle
  timeout is unchanged.
- **E6 retaken once** (e899d63f, capped, staging's far cache current: revision 1397 = 1397):
  `~/.cache/thirdlight-phase49f/work/49f.8-run/e6-retake/E06-play-profiler.png`, settled after 69.9 s; opened, against
  49b's (`gate-phase-20261202-011917`). **Sees**: Play running on the town, red-roofed houses with brick-red and brown
  walls, the grass valley and rocky hills, the Profiler under it: page and simulation bars, GPU render passes 95 %, the
  frame's spans; Problems 1 (49b's: 6). **Wrong**: the camera at another point of its orbit (it settled 30 s earlier),
  so not the same view; the nearest walls read softer than 49b's white-and-timber fronts (another side of the houses,
  not traced); the valley's banding (D830). Settled, so the run's red is not repeated in this retake; it stays a race.

**Check**: generators (nothing changed), build, lint, docs check by hand; `tools/gate.sh check` GREEN, 324 s
(`gate-check-20261202-122123`).

### 49f-b opening

**The slow list, run once** at 3fac05dd before any 49f-b change (`TL_UNIT_SET=slow`, three batches in a `systemd-run`
scope capped at 14 G, 1100 % CPU, 6 workers; seconds are each file's own time in its batch): all green, 29 files, 320
tests, 378 s wall (181 + 107 + 90). Against 49f.0: every file within its spread; the four largest 108–174 s
(far-world 174, stream-levels 146, voxel-fluid-formats 137, derived 108); `walk.test.ts` 1 s and `fbx.test.ts` 7 s
again (cached worlds), still candidates to leave the list after a whole-suite timing. No red, no D-row.

### 49f.9

**Method.** `terrain-mesher.ts` lost its crease split, straight-step placement and dual-contouring (QEF) placement.
The column lattice stays (ground that is a height function round a cube: one vertex a column, the 4 × 4 column slope
as normal), so open ground, heightfield collision and the coarse levels' lattice are as they were. Every other cube
takes the soft fit (`terrain-soft.ts`): the mean crossing of the fill blurred 1-2-1 along each axis (other bodies'
cells whole), its normal the 4 × 4 column slope where the ground round it is a heightfield, else the blurred field's
gradient; vertices stay off their cube's centre planes so chunk and node faces meet edge for edge. At levels 1–2 the
fill is read unblurred (the downsample's mean is its blur): with the blur there, level 1 showed another material than
level 0 on 0.81 % of the hard cases' columns and level 2 on 2.5 % (a coarse fillet a level-0 column wider at every
foot and lip); unblurred, 0.007 % and 1.2 %. Derived version 40. Far bricks unchanged (§7).

**Costs** (`work/49f.9/before` → `after2`, mesher bench, µs a 16³ section with ground p50; the reference control 229–245
both runs): hilly 256 → 307, caves 385 → 414, town 251 → 291, slice 238 → 310; all sections 83 → 96–98. Vertices:
caves 908 736 → 698 747, vertical 1 300 390 → 818 952. Heightfield nodes town L2 2 → 9. Production seams: one crack
ray before and after. The coarse levels' unblurred read is cheaper than `after2` measured; not re-benched.

**Tests.** `soft-ground.test.ts` (5, the 8 km world's hills, the dug cave and the lake bowl: no split vertex, faces'
normals continuous, house ground closed, seams closed, the offset bounded); with the old mesher the crease, the
faces' continuity and the house ground fail, the seam and offset pass both. `mesh-cases.test.ts`: the sharp
contract's tests removed (a straight step's edge on the true edge, lattice+dc equal to the terrain mesher), the
creases test inverted (every crease of natural ground keeps one normal a position), goldens given the soft fit's
rounding as slack, normal goldens re-recorded; the coarse levels' lost probes: level 1 as before 49f.9, level 2 also
loses the cliff's top edge (rounded over a 2 m cell). `derived.test.ts`: no crease at the coarse levels; the rules no
longer change the ground; a level-L node is a chunk of its cells derived at its level (the level is now a mesher
input). `lod-seams.ts`: the cliff's two levels meet without a seam at L0|L1 (`MEET_WITHOUT_SEAM`).

**The slow list's reds after the soft mesher**, each found and fixed: (1) `collision.test.ts` ledge: patches reached
the cells beside the ledge, which now hold nothing over the ground (the rim is rounded inside the ledge's cells); the
bound is the ledge's own cells 8–19 (it had a cell of slack for the sharp rim), and the patch rule itself refuses a
cell a rim triangle stands over; the block's corner refusal is `uncovered` (its foot is off the lattice) where it
was `layers`. (2) the hard cases' drops threw the port's move bound at (560, 52.7), field only: a capsule at the cave
hill's foot was snapped down 0.1 m by Rapier onto a heightfield patch and a soft mesh meeting in a 4° valley, contacts
the port's internal-edge rule refuses as ground; the port now sweeps such a move again without the snap
(`port3d.ts`; the test throws without it). (3) `level-materials.test.ts`: the coarse levels' blur (fixed as above);
level 2's remaining 1.2 % are ten straight lines along the hard cases' lips (three columns at the bank's, the first
terraces' and the overhang's, one at the second terraces'), where a 2 m cell's rounding shows the face's material: the
hard cases' level-2 bound is 0.005 + 480 / 42 240, written in the test with that count (the hills keep 0.005; level 1
keeps 0.005 everywhere). Then the slow list's three batches ran once more (capped, 6 workers): 26 files green at once, `derived`,
`mesh-cases` and `check-size` (the port's function had grown: the bound check moved into `assertMoveBound`) green on
their rerun after the fix, `collision`, `soft-ground` and the physics port's 12 files green on the final code.

**Pictures** (`node tools/voxel-bench/run.mjs pictures --only …`, capped; far cache current, 1439 = 1439; all taken and
settled), in `~/.cache/thirdlight-phase49f/work/49f.9/final/{a,b,c,c2,d}`, each opened beside its before (L37–L39:
`work/49f.9/before/pics1|2`; others: 49f-a's pack `gate-phase-20261202-110401`):
- **L37** hills close. Sees: the same rolling grass slope and rocky crest as before, pixel for pixel near the camera.
  Wrong: the fine contour striping up the far slope stands (D830, far field). Sure: open hills were lattice ground
  already, so unchanged is expected.
- **L39** cave mouth. Sees: the mouth's rim a smooth round lip (before: a ring of cell-sized teeth), the tube's floor
  smooth (before: rows of dark cube corners), the hillside's regular dimples gone. Wrong: the tube's side walls still
  show a fine vertical comb where they turn steep. Sure.
- **L3** cave from inside. Sees: a round smooth tube (before: faceted columns of cells, stepped floor). Wrong: the
  mouth's outer rim, seen against the sky, keeps small teeth; triplanar texture streaks on the walls. Sure.
- **L38** lake bank. Sees: the green sawtooth of grass tufts along the rim gone, the bank a soft lip with a thin earth
  band. Wrong: the water's edge is still stepped cell by cell (square water, 49f.10's). Sure.
- **L1** street at noon: as before. **L5** far view: as before but the dug pits in the lower right are softer
  (before: a sharp dark rim); the far hills' contour bands as before (D830); no change of look where the mesh rings
  meet level 0 or the bricks. Sure.
- **L11** houses from 60 m: the first take drew the middle band coarser (no fences); a second take of the same code
  (`c2`) matches the before, so it was the rings' state at capture. A dug pit in the before (765, 295) is absent in
  both takes (not traced: likely what the phase run's earlier pictures left). Unsure on the pit.
- **L16** town from 250 m: houses drawn coarse differ between two takes of the same code (left and right groups in
  the first, left only in the second) against the before's all-detailed houses: the rings' state at capture (the
  terrain mesher draws no house). Ground as before.

**Check**: generators (nothing changed), build, lint, docs check by hand; `tools/gate.sh check` RED, 466 s
(`gate-check-20261202-150416`): `fluid-physics.test.ts` "swimming" (both): the swimmer floats against the lake's far
bank (x 11.69, its feet at −0.95) and never climbs out; it fails with the old physics port too, so the soft bank is
the cause; not yet traced (a ledge probe a radius further did not fix it and was taken out).

**The swimmer's climb out** (traced by a log in the swim branch of `character3d.ts`): at x 11.69 against the bank the
wall contact was there and the ledge probe one capsule width ahead (x 12.30) hit the rounded bank 1.71 m over the feet
(under the 2.35 m the climb-out allows) on a walkable 36° normal; the landing's clearance then refused, because the
lift was measured at the capsule's centre while the bank still rose under its front half (to the flat top at 0 m).
`findLedge` now also casts under the capsule's front edge and lifts to the higher top. Both swimming tests pin it
(they failed before, pass now); the ledge and climb tests (`character-controller`, `climb-walls`,
`character-replay`, `collision`, `edge-cases`: 40) green. `tools/gate.sh check --failed` GREEN, 137 s
(`gate-check-20261202-152341`; 7d8a92ed).

**The comb** (probe in Node on the 8 km world's dug cave, the cells `soft-ground.test.ts` reads): the tube's lower
walls, 15°–75° under the axis's level, were the column lattice's (each column still a height function there): 198 of
251 vertices in the 60° band lattice; their normals tipped along the axis by over 0.25 on 18–69 % of them per band
(soft vertices 0–5 %), a ridge a cell apart across the wall: a column's fill sum steps unevenly from column to column
on a steep wall. So the mesher: the lattice now takes ground up to about 39° (§7), steeper is the soft fit's, and a
soft vertex there reads the blurred field's gradient too. Test: `soft-ground.test.ts` "draws the dug tube's steep
lower walls without a comb" (no lower-wall vertex tipping over 0.25 along the axis; 106 of 1 008 with the gate
taken out, 0 with it). `mesh-cases`' normal goldens re-recorded with the reason (bank-1:1 p50 0.5°, terraces-2 p95
and max 46.0°, cave max 64.3°, bumps p95 20.2°). Slow files after (capped, 6 workers): far-world, stream-levels,
derived, collision, level-materials, mesh-cases 193 s (green but the goldens, re-recorded, then 29 of 29 green with
soft-ground); relief, relief-ring, walk, case-forms, kit-cases, world-host, kit-pieces, structure-grid, roof-mesher,
large-plants-km, stream, liquid, liquid-derive, far-liquid-channel, far-fine (2), voxel-fluid-formats 212 s, 17 of
17 green.

**Pictures retaken** (`work/49f.9/final2`, capped, staging started for it at 6 G and stopped after, far cache
current; 165 s), each opened beside `final/a`:
- **L39** cave mouth. Sees: the walls' vertical ridges fainter. Wrong: a cell-sized grid of lighter and darker
  squares remains on the trench walls, and their top edge against the brown rim is still serrated. Not the mesher:
  the wall's surface cells hold rock with soil cells scattered among them (15 % inside the tube, 20–35 % at the
  mouth; the dig leaves whole cells), and the shader blends materials per cell from the shader grid, so the pattern
  and the toothed soil|rock edge follow the cells' materials. Sure on the geometry (the probe), unsure on how much of
  the grid is triplanar on the 45° wall.
- **L3** cave from inside. Sees: the lower walls' diagonal ribs gone, the walls round and even. Wrong: the mouth's
  outline against the sky keeps its small teeth (the hillside's cut, the same material edge). Sure.

**Check** (the item's final, after the comb's fix): generators (nothing changed), build, lint, docs check by hand;
`tools/gate.sh check` GREEN, 345 s (`gate-check-20261202-155212`: 994 unit files, the boot check 5 of 5).

**Noted for after:** a dig's walls show the cells' material mix cell by cell (soil scattered in rock, the toothed
soil|rock edge at a mouth): the surface shader's per-cell material blend, not the mesher (L39, L3's rim).

**Far ground matched** (follow-up, `work/49f.9-far`). *Causes* (traced on the CPU over a 30-cell hill of part-full
tops, the far build's own `farBricksFromFaces`, scratch probes kept in `work/49f.9-far/cpu/`): a far sample is the exact
distance to the finer cells' columns, each a flat top, so outside the surface it reads short and inside long, by about
a quarter of the slope's sine in node cells (measured −0.12 … +0.13 at 30°); the zero set the trilinear field draws
leans toward each horizontal plane of samples (height off by up to 0.11 cells), and the normal the draw took (a cell
either side, clamped inside the hit's brick) swung ±3° with every node cell of height and jumped up to 11° at brick
faces; the baked occlusion (the field one and two cells out) read 0.72–1 on open slopes in the same period. A CPU
render of the hill (`cpu/strip.png`, `cpu/x.png`, `cpu/dao.png`) shows rings from the occlusion alone (strongest), from
the normal alone, and brick-face lines. *Change* (draw only): `far-bricks-soft.ts` (CPU) and
`FarBrickTextures.softNormal` (TSL): central differences two cells either side, a tap past the brick's face read from
the node's neighbour brick through its page (the visibility texel's first float now names the hit's node page × 64 +
its place in the node instead of its region; the shade and the feedback pass read the region from the page), blended
to the old normal where they part by over 6–10°; baked occlusion over 0.75 reads open. *Tests*
(`far-bricks-soft.test.ts`): over the hill a tenth of a cell apart the normal turns under 2° everywhere and across
brick faces (the old: over 5° at faces), its swing about its ±1.5-cell mean under half the old (old 2.4° rms); the
block's roof and wall half to one cell from their edge within 1° of the old normal, its roof two cells in within 2°
of up; open slopes read over 0.99 open (baked under 0.85). Each red with its part removed (the gate always narrow:
the hill's; always soft: the block's; no remap: the occlusion's). `voxel-far-view.test.ts`: the texel's round trip by
page and place; the shade's top-level reads 7 → 13. No TSL parity test: the shade's reads are texture reads the CPU
evaluator does not run; its WGSL is compiled by `voxel-far-view.test.ts`. *Pictures* (capped; far cache current,
1495 = 1495), each opened beside its before:
- **E19** (`work/49f.9-far/after/E19-heightmap-world.png` vs `work/49f.11/pics2`). Sees: the far hills' concentric
  rings mostly gone, slopes shaded smoothly. Wrong: a few faint broad rings in the lower right and on the back crest;
  the far ground still greener-grey than the near ring's brown (D937, not traced); the near ring's fine grain stands.
  Sure.
- **E21** (new, `after/E21-heightmap-close.png`). Sees: the imported ground from 30 m: a smooth rolling surface, no
  cell rows, steps or ridges; the rock texture's 2 m tiles repeat as a regular pattern (that is E19's grain); the far
  crest behind in the grey-green far tint. Wrong: the tile repetition; the tint step at the horizon. Sure.
- **L5** (`after-l/L05-far-view.png`). Sees: the far valley's fine horizontal striping gone, the rock faces softer;
  houses as before. Wrong: faint streaks in the valley's middle. Sure.
- **L11**: the far grass's fine stripes behind the town gone; the far houses (top right) as blobby as before (their
  bricks' look, unchanged); middle fences and a pit differ from the before as in §9's earlier takes (the rings'
  state). Sure on the ground.
- **L16**: slopes behind the town smooth, broad shading only; far houses as before. Sure.
- **L17**: the contour bands across the valley floor and slopes mostly gone; faint wavy lines on the right slope. Sure.
- **L37**: the far slope's fine contour stripes replaced by a few broad soft streaks; the near grass as before. Sure.
*Cost* (headroom, low tier, 1280 × 720 at the 30 fps cap, load 2.2): GPU far 2.79 ms against 2.35 ms (11:19, load
9.2) and 1.91 ms (01:35) in the phase runs before: about +0.4–0.9 ms for the six more filtered reads and the page
loads; recorded, never a gate (`work/49f.9-far/perf-far-soft.json`). Slow files near the change (capped, 4 workers):
far-world, stream-levels, far-fine, voxel-far-fine 35 of 35 green, 169 s.
*Check*: generators (nothing changed), build, lint, docs check by hand; `tools/gate.sh check` GREEN, 352 s
(`gate-check-20261202-192202`: 1000 unit files, the boot check 5 of 5).

### 49f.10

**Method.** The liquid's cells, the settle, `ctx.water` and the far channel's bytes are unchanged; the liquid part
(derived 41) carries each top flat at its height over the natural ground beside it in its row
(`derived-liquid-bank.ts`, render spec *Bank tops*): the first ring of fill-role ground round the tops always, further
rings across a corner whose four columns' ground (the cells' fill two rows under to three over the row, built bodies
whole) lies under the surface, at most 3 rings (the derive's pad), never over air, a built body or a medium. A carried
top is a quad with spare byte 1 (`LIQUID_BANK`), shore 0, depth the mean of the tops at its corner. The drawn ground
hides it by depth, so the waterline is where the soft ground crosses the surface. A unit with no liquid of its own but
some within its reach now has a part (tops, no runs; `joinLiquid` keeps it). The fluid shader's foam reads the farther
of the cells' shore distance and the water's depth (voxel liquid only; mesh water unchanged, its WGSL digests too).
Far: `farLiquidGeometry` draws each rectangle one column past its own on every side (`FAR_LIQUID_BANK_COLUMNS`), the
channel unchanged (§7).

**Tests and what each does with the change removed** (log `work/49f.10/broken.log`):
- `tools/voxel-bench/liquid-bank.test.ts` (new, in the check, 13 s): on the town's ponds (256 m), the bench lake's
  bowl dug into the 8 km world and filled to its level, the bench river written by the spline writer into that world's
  flat ground, and the world's sea filled to 24 m at its west valley's beach, each chunk derived with its ground (the
  soft mesher's `ground` and the construction's `base`): every open edge of a drawn top against natural ground lies in
  or under the drawn ground (a point is under when the nearest drawn surface over it faces up); every shore column's
  water, walked out from its middle toward the bank, reaches under the ground before the drawn water ends (or stays
  over water: a rib under the surface); every carried top sampled under the ground lies within 1.5 cells of where its
  water shows (it never runs on under a hill); carried tops exist. Counts: ponds 180 carried, 180 edges, 160 shore
  columns, all met; lake 206 / 166 / 180; river 288 / 261 / 264; sea 294 carried, 97 edges of which 90 end at the
  third ring over ground 0.03–0.73 cells under the surface (D935: asserted to be exactly those, nothing nearer in).
  Determinism: the lake area's chunks derived forward and backward give the same quad and vertex bytes, and each
  chunk's eight 16³ sections joined carry the same tops as the chunk (over 100 carried cells). **Broken** (bank pass off):
  every world fails (no carried top; lake 180 of 180 edges open and 180 columns with a gap, river 264/264, sea 88/88;
  the ponds' edges were already under the ground at the cell faces, so the ponds fail only on "carried tops exist");
  the determinism test fails (no carried cells). **Broken** (the cover test off, every ring carried): the ponds and the
  lake fail the margin (5,520 and 3,261 samples under the ground past 1.5 cells); river, sea and determinism pass.
- `packages/three-adapter/src/voxel-far-liquid.test.ts`: the pond's far quad spans −2 … 14 by −2 … 10 m (its 12 by 8 m
  rectangle carried a 2 m column past it); with the carry at 0 it is 0 … 12 by 0 … 8, fails.
- Rewritten to read the liquid's own faces (bank quads skipped, the reason in each): `liquid-derive.test.ts` (its
  cell-by-cell reference has no bank), `liquid.test.ts` (`facesOf`; the sunk pool now also asserts its 28 carried
  cells; the 16³ sections' join compares with the banks in), `fluid-flow.test.ts` (a carried top stands over ground,
  where the point form answers no liquid). None archived.

**Slow files run once after the change** (capped, 14 G, 6 workers): far-world, derived, voxel-fluid-formats,
far-liquid-channel, check-size 167 s, 67 green; stream-levels, stream, mesh-cases, voxel-light-volume-glow,
world-host, liquid-derive, liquid, typecheck 153 s, 147 green. Before them liquid, liquid-derive, fluid-flow,
fluid-settle, world-host-grids, stream-core, sea, voxel-sea, worlds, fluid-gpu-hides, voxel-chunk-view: 5 reds (the
liquid's own-face counts and the flow comparison meeting bank quads), rewritten as above, green.

**Pictures** (`node tools/voxel-bench/run.mjs pictures --only L29,L30,L33,L35,L38,L40,L41`, capped; far cache current
1453 = 1453 before, 1467 = 1467 after; 7 of 7 settled each run: `work/49f.10/before` at 7c1b1314 + the new cameras,
389 s; `work/49f.10/after` at 816dcb28, 446 s), each opened beside its before. Motion unverified (stills).
- **L38** lake bank close. Sees: the waterline a smooth curve along the rounded bank, a pale foam band hugging it
  (before: the water's edge stepped cell by cell with the grey dug bank showing under each step). Wrong: nothing new;
  the far shore's brown rim above the water as before. Sure.
- **L29** lake from 17 m. Sees: the near shore's waterline smooth and curved (before: a run of small square steps at
  its lower left and a stepped notch at the right inlet). Wrong: none seen. Sure.
- **L41** pond (new). Sees: the water meets the ground under the stone rim all round, a soft foam band along it
  (before: a stepped white edge with a dark gap of bank under the kerb's notches). Wrong: the kerb's own steps (built,
  cell-faced) still zig-zag above the water. Sure.
- **L35** sea's shore. Sees: as before; the few square steps at the near shore's right end, by the rock, are gone.
  Wrong: the black sky (D900), unchanged. Sure.
- **L40** river bank close (new). Sees: the wet brown band between the grass and the water gone, the water reaching
  the grass; a pale foam band at its edge. Wrong: **the waterline is still stepped** along the cells, one cell further
  out (D934: the river is written level with its flat banks, so the ground's one-cell rounding meets the surface along
  the cells' corners). Sure.
- **L30** river from its start. Sees: as L40, the brown band gone, the edge a white sawtooth on both banks. Wrong:
  stepped (D934). Sure.
- **L33** waterline. Sees: the same bowl under the surface and the far shore above; the dark band of the surface seen
  from below sits higher this take (the waves at the instant, as earlier takes varied). Wrong: nothing of a carried
  top seen from below. Sure on the banks, unsure why the band moved.

**D-rows**: D934 (a river level with its flat banks keeps a stepped waterline: the writer's, not the liquid part's),
D935 (a beach gentler than the 3 rings ends at the third). D922, D927 not touched (§7).

**Check**: generators (nothing changed), build, lint, docs check by hand; `tools/gate.sh check` GREEN at 95e3d833, 332 s
(`gate-check-20261202-165546`: 995 unit files, 4 skipped, the boot check 5 of 5).

**Noted for after:** the town pond's stone kerb zig-zags along its cells over the water (built, cell-faced: L41); the
river's stepped waterline wants its writer's word (D934).

**Rivers (D934; a second agent, f9d72f8c).** Cause: the river was written level with its flat banks (liquid from the
course's height, the bench river's ground at that height), so the ground never crossed the surface: the bank tops ran
one ring under the soft ground's one-cell rounding of the channel's lip, along the cells' corners. Change (spline
writer v3, no stored field, §7): the surface 0.25 m under the course, the bed's ground filled to a profile of the
distance from the course (1 in 2 through the surface at the half width a cell either side, 1 in 1 under it to the
bed), the bank past the half width cut to that line within 1 m, so each column's ground is filled to its share and the
lattice ground crosses the surface along the course's curve; whole-cell bed inside a body's reach (else the lake of
`voxel-splines.test.ts` lost 29–125 cells to the raised bank); wet bank from the surface.
- `liquid-bank.test.ts` river: also measures the waterline: the drawn ground sampled every quarter cell, each crossing
  of the river's surface found, kept 3 m or more from the course's ends: every one within 0.25 cells of the half
  width. After: 1,061 crossings, 0.025–0.180 cells past it; with the writer as before (git stash): 1,058, 0.670–1.810,
  fails. Its other checks pass both ways.
- `spline-writer.test.ts`: "slopes its banks through the water's surface…" (a curving river on flat ground: within a
  cell of the half width each column's ground is the profile to its sixteenths, the water at the surface over it, over
  200 bank cells) and "writes the same sloped banks at any chunk edge and in any chunk order" (16- and 32-cell chunks,
  rolling and flat ground, reversed chunk order byte-equal, over 200 bank cells): with the writer as before both fail
  (no profile, no bank cells); with only the profile taken out (sink 0, flat bed to the edge) the first fails.
- Rewritten: `fluid-flow.test.ts` wet bank reads wetness from the surface (was the course); `voxel-splines.test.ts`
  unchanged, green with the whole-cell bed in a body's reach.
- The fall (probe, not kept): `liquid-bank`'s checks fail on the bench fall before and after (its flat cell tops on a
  0.8 slope stand over the ground at each cell's downstream end): D936.

**Slow files** (capped, 14 G, 6 workers, once): liquid-derive, voxel-fluid-formats, liquid, far-liquid-channel,
structure-grid, derived with spline-voxels, voxel-worlds, voxel-fill, descriptor-fields, spline-writer, liquid-bank,
fluid-flow, voxel-splines: 14 files, 156 tests green, 175 s.

**Pictures** (`run.mjs pictures --only L29,L30,L31,L38,L40,L41 --out work/49f.10/after2`, capped; far cache current
1481 = 1481 before, 1495 = 1495 after; 6 of 6 taken and settled, 339 s), each opened beside `work/49f.10/after` (L31
beside 49f-a's pack `gate-phase-20261202-110401`). Motion unverified (stills).
- **L40** river bank close. Sees: the waterline a smooth curve following the river's bend on both banks, a thin white
  foam line along it, the bank a short slope down to the water (before: a stair-stepped white band along the cell
  rows). Wrong: the bank's slope reads as a darker green band beside the water, its outer edge faintly lumpy at cell
  scale on the far bank (the slope's top meeting the flat ground, drawn by the column lattice). Sure.
- **L30** river from its start. Sees: both edges smooth curves the whole way to the bend (before: white sawtooth both
  sides). Wrong: the water reads paler and greyer than before (a wider foam share: the sloped edges are shallow); the
  far bank's dark slope band has a toothed outer edge from 900 px on. Sure on the edge, unsure on why it is paler.
- **L31** fall. Sees: the same stepped cascade as 49f-a's take; the dark gap beside the water mid-slope is gone. Wrong:
  the lower half is a white sawtooth of per-cell tops (D936, before and after). Sure.
- **L29** lake: as before; the river far behind it now a thin dark line (its sloped bank) rather than a pale one. Sure.
- **L38** lake bank, **L41** pond: as `after`, no change seen. Sure.

**Check** (rivers): generators (nothing changed), build, lint, docs check by hand; `tools/gate.sh check` GREEN at
bcfcfb0f, 329 s (`gate-check-20261202-173045`: 995 unit files, 4 skipped, the boot check 5 of 5).

### 49f.11

**Method.** Readers in the backend (`heightmap-readers.ts`): the format told by the file's first bytes (a raw image by
its `.r16`/`.raw` name and size); TIFF and GeoTIFF by geotiff.js 3.0.5 (MIT; pinned; its strips or tiles read for the
rows asked; the GDAL no-data tag), binary PGM, PFM, uncompressed BMP and raw 16-bit read a row band at a time from the
file; PNG (the model's one decoder, `channel16`), JPEG (jpeg-js), WebP (libwebp), ASCII PGM and EXR (three's
EXRLoader, behind three-adapter's own `exr-decode` entry, on its reviewed list) decoded whole. Anything else is
refused `heightmap_unreadable`, its format named (GIF, KTX2, DDS, Radiance HDR, PSD, JPEG 2000, QOI, AVIF/HEIF, PBM/PPM,
or "starts xx xx xx xx"). The workspace's writer (`heightmap-source.ts`, `heightmap-write.ts`) on the shared
foundations: the region writer and codec (`writeRegion`, the pick store), water's fill rule (`fillShapeAt`), the far
cache's build after a change, the project's undo line (`heightmap-import.ts` as `voxel-world-names.ts`). The form
(`session/heightmap-import.ts`, `ui/HeightmapImport.tsx`) sends the commands MCP sends; its preview is `queryVoxels
{heightmap}`. Nothing stored beyond X8.

**Memory bound** (counted, never timed): the tiles are written in rows of 256 m tiles top to bottom; the window holds
the image rows one tile row samples (256 m of pixels and one each side) and one region file at a time, with one tile's
column heights (512² floats, 1 MB). A 4 × 4 km image at 1 m (4096² samples): 258 rows held at most (of 4096), one
region file in memory, 256 tiles, each row read twice (the height pass in 256-row strips, then the write), 512 region
files; `heightmap-write.test.ts`.

**Tests and what each does with its feature removed** (tried for each):
- `backend/src/heightmap-readers.test.ts` (15): one neutral field written in every format (by its own encoder or by
  hand) read back within its precision (16-bit 0.5/65535, 8-bit 0.5/255, JPEG 3/255, floats 1e-6), a row window equal
  to the whole, the GeoTIFF's no-data tag; GIF and an unknown file refused by name, a raw image without (or with a
  wrong) size refused. PFM's and BMP's bottom-first rows taken as top-first: 3 red; EXR's flip removed: 1 red.
- `workspace/src/heightmap-write.test.ts` (8 s): the 4 km write's counts. The window keeping its rows: rows held 4096,
  red.
- `tests/integration/voxel-world/voxel-heightmap.test.ts` (5, over HTTP): control points (a 24 × 16 px 16-bit PNG at
  2 m from (−23.75, 10.25): the columns exactly −48 … 47 and 20 … 83, the column under pixel (10, 7) worked out from
  its height row by row, black/white and metres-a-unit); a 16-bit PNG in centimetres and a float GeoTIFF in metres of
  one field give the same cells (7 cells differed before the 1/4096 m snap); the form's preview read; a GIF refused,
  no folder; an import over flat ground with a GeoTIFF no-data block: no-data and uncovered columns keep their cells
  (the no-data rule removed: the import refused, its heights −9999 m), the far cache at the new revision, undo puts
  every region file's hash back, redo the import's (the undo's swap removed: red).
- `editor/src/session/heightmap-import.test.ts` (6): the form's commands with a fake host (a new world then
  `setComponent`; into this world; raw size; refusals send nothing; the preview's args and lines).

**Pictures** (`run.mjs pictures --only E19,E20 --out work/49f.11/pics`, capped; staging started and stopped by the
run, its project's files as before: the world undone, the image's folder removed; 2 of 2 settled, 46 s; E19 retaken
after the bench's undo went through `commandEnvelope` (`work/49f.11/pics2`, the same view, 43 s), and the caches the
backend made of the world by name, which a create's undo leaves (D938), removed by the bench):
- **E19** (`work/49f.11/pics/E19-heightmap-world.png`, new). Sees: the 512 m square of rolling hills made from the
  bench heightmap, from the south-west at 420 m: smooth rises and hollows, the square's edges and its west side's cut
  face, the near ring (a lighter, browner square in the middle) and the far field round it. Wrong: the far field
  draws concentric bands round each hill like contour lines, and its ground is greener-grey than the near ring's
  brown, so the near ring shows as a square patch (D937); the near ring's surface has a fine regular grain that this
  distance cannot tell from cell rows. Sure: the world is made and drawn from the image, its extent and relief as the
  image says; not sure whether the near surface is free of cell-row ridges (no close camera).
- **E20** (`work/49f.11/pics/E20-heightmap-dialog.png`, new). Sees: the editor on staging's town, Far world selected,
  the Inspector's Import heightmap… form filled (A new world, valley, bench-heightmap/hills.png, 1 m, black 0, white
  60, origin −256, −256, no data the file's own, Rock · 1) and its preview: "512 × 512 pixels (png)", "covers 512 ×
  512 m: x -256 … 256, z -256 … 256", "heights 1.73 … 51.79 m". Wrong: the Scene view is black (the town not yet
  drawn: the picture waits for the form, not the view). Sure.


**Check**: generators (the reference re-split its ops and types pages: 111 manual links repointed), build, lint, docs
check by hand; slow list: `voxel-far-fine.test.ts` (the one slow file near the change) green; `tools/gate.sh check`
RED at 95b4311d, 345 s (`gate-check-20261202-183206`: the pin table's test lacked geotiff; the voxel chapter had no
heading naming `importHeightmap`), both fixed at 5021ee4e; `check --failed` GREEN, 31 s (`gate-check-20261202-183810`).

### 49f.12 close fixes

The review's should-list, in its order, each with a test at its boundary shown red with its fix removed.
- **D940** (41412071): the readers take the size from the PNG (IHDR), JPEG (its frame header, segments walked through
  the file), WebP, ASCII PGM and EXR (`dataWindow`, header read alone, at most 64 KB) header and refuse an image over
  `HEIGHTMAP_WHOLE_PIXELS_MAX` before the file is read whole or decoded. Test (`heightmap-readers.test.ts`): headers
  claiming 9000 × 9000 with no pixels after them are refused with the cap's answer; without the fix the PNG answers the
  decoder's reason and the EXR three's ("Offset is outside the bounds of the DataView"), i.e. the decoder ran.
- **The copied window** (0a374ff0): the bank's column window imports `LATTICE_WINDOW` and `TERRAIN_MESHER_REACH`.
  No behaviour changes (the values are equal), so no test can fail with it undone; the copy is gone.
- **D941** (1ce35847): `farLiquidBankRects` (voxel `far-liquid-build.ts`, run in the far brick job beside
  `farLiquidRects`) adds a strip of a rectangle's height a column further only over runs of columns whose ground (the
  node's bricks, `farBricksInside`) stands at or above the surface at the column's outer edge, corners alike, never
  past the node; the page draws the rectangles as they come. Test (`far-liquid-build.test.ts`): a pool perched on a
  drop gets strips west, north, south and the two west corners and none east; with the ground test bypassed the east
  strip and its corners come back (red). The page's and the sea's tests now read the channel's rectangles first.
- **D939** (aab67f3f): `splines_need_rewriting` and `rewriteSplines` (§7). Test over HTTP
  (`voxel-splines-rewrite.test.ts`): a project whose river record holds another writer's cells, opened by a second
  backend, lists the river in its Problems; `rewriteSplines` gives the cells of the river written fresh, withdraws the
  line, answers `no_change` again, and one undo gives back every file of the world folder. With the check removed the
  Problems never list it (red after the wait).
- **The hand-over under soft ground** (290cd561): the test (`collision-ready.test.ts`, a body against a dug wall's
  foot on a coarse floor at the cells' surface) failed as written: the soft surface over the body's axis lay at
  −0.864 m, its feet at −0.95 m, not lifted (its feet in an open cell). `riseAt` now lifts such feet onto the fine
  collision met by a ray from a cell over them; the test ends on the surface (lifted 1); the 3 m ceiling case still
  lifts nothing.
- **D935, D936: not fixed, left open.** D935: the bank rings stop at the derive's pad (`LIQUID_BANK_RINGS` = the world
  rules' job radius every derive reads); following a gentle beach further needs a wider pad for every derive, or the
  last ring's top dipping its outer corners under the ground. D936: a liquid top is a quad of one height (the medium
  quad stores a box's two corners), so a falling column's top cannot slope. Both are a liquid-part layout step
  (derived) with the fluid shader reading sloped tops: a sub-phase item, not a close fix.

**The slow list's touched files**, once, capped: far-liquid-channel, far-world, world-host, collision, liquid-derive
(5 files, 47 tests, green, 287 s); voxel-fluid-formats (7 tests, green, 144 s).

**Pictures** (`run.mjs pictures --only L30,L31,L35,L38,L40,L41`, capped; far cache 1495 = 1495). The six-picture run
was cut by its 540 s bound during the pond (the five before it taken, read from the run's raw folder); the bench water
it left was taken out (`run.mjs bench-water remove`, revision 1511, far current), L41 taken alone: **UNSETTLED (the
light volume)**, a red not traced here (lighting untouched in 49f-b). Each opened beside `work/49f.10/after2` (L35
beside 49f-a's pack); motion unverified.
- **L30** river. Sees: the curved banks as before; the water bluer, a paler band along its far edge. Wrong: nothing new.
  Sure the edges are unchanged; the colour is the water's moment (near field, which the far change does not draw).
- **L31** fall. Sees: the same stepped white sawtooth down the slope (D936). Wrong: D936, as before. Sure.
- **L35** sea shore. Sees: the same as 49f-a's take: the near sea, the far sea's pale band to the horizon, black sky
  over it. Wrong: nothing new. Sure (no far shelf seen; no drop beside far water in this view: D941's case unverified
  in a picture).
- **L38** lake bank, **L40** river bank. Sees: waterlines and foam as 49f.10's; only the ripples' pattern differs. Sure.
- **L41** pond (UNSETTLED). Sees: the pond's curved waterline at the kerb's foot, foam along it. Wrong: not settled.

**The check** (generators, build, lint, docs check by hand first): `tools/gate.sh check` at 037e5c81 RED, 428 s
(`gate-check-20261202-203628`, load peak 20.6): (1) `manual-links`: 109 hand-written links to `ops-detail-a-u.md` /
`u-w.md`, pages the generator split again at `a-s` / `s-w` once `rewriteSplines` was added: repointed by their anchors;
(2) `manual-voxel-chapter`: `rewriteSplines` had no section: a heading of its own in `splines.md`; (3) `voxel-query`'s
4 km residency case: `fetch failed (ECONNRESET)` on the read after the 32 × 32 heights grid, the D870 kind: the 4 km
`createVoxelWorld` builds its far cache after it on the test backend's own thread, holding the loop past the server's
keep-alive timeout (inferred, as D870's); the test's reads are now sent once more on a reset before any answer (a read
changes nothing). Fixed at 0eb1fe06; `check --failed` GREEN, 46 s (`gate-check-20261202-204737`; voxel-query passed
alone, so whether its resend ran is not known).


### 49f.12 phase run

**The run** (`gate-phase-20261202-204902`, at 6f2758e7): build 27 s, lint clean 96 s, unit RED (1 failed, 1029 passed,
4 skipped, 623 s: `voxel-fluid-formats.test.ts`), boot 5 passed (26 s), perf recorded (30 fps, GPU frame 15.48 ms,
page heap 620 MiB), pictures RED (61 of 62 taken and settled: E6 did not settle), 3406 s, memory peak 10.9 GB, load
mean 5.5, peak 17.4.

- **`voxel-fluid-formats.test.ts`, the export case timed out at its 180 s** (182.5 s). Not 49f-b's: the case took
  169.9, 179.1 and 177.4 s in the three phase runs before (49a, 49b, 49f-a); it has ridden its bound since 49a.
  Measured alone at 6f2758e7 (timing marks, not committed): 124.6 s, of it 123.7 s waiting for the far cache and
  0.9 s the export; the far route's build took 115.9 s in the far job, its sea mask 81 ms. Without the case's sea
  (the case alone) the same build is 1.3 s. A bench of the world alone (`buildFarCache`, 512 m footprint, 80 m of
  ground): 0.7 s without the sea, 112.7–116.9 s with it at 6f2758e7 and 130.3 s at c2e0ad71 (a worktree of the base,
  the same bench; bricks 2.9–3.9 s against 3.1 s), so 49f-b's far changes (soft bricks, bank strips) are not the
  cost. Cause (CPU profile, 113 s): the sea's water fills whole chunks, a medium, so no uniform shortcut holds and
  `downsampleMip` worked out every parent cell of 8 water cells whole (75 s with `dominantCell`), then the sea's
  compose into each chunk read (17 s). A user pays it: a sea set on a world builds its far cache this long.
  Fix (e590d169, voxel `voxel-mips.ts`): within a downsample, the parent of 8 equal cells is worked out once a value
  and replayed (equal cells read no neighbour: no mixed materials, and their bodies are 0 or 8, never the sheet test's
  2–3). The bench: 137.8 s without it, 50.9 s with it in the same session; the far cache's files byte for byte the
  same (one digest of every file, both builds). What is left (the compose 20 s, the equal check 19 s) is perf row 53.
  Test (`far-tree.test.ts`): a patchwork of 2-cell blocks of ten values (water, thin water, gas, partial and empty
  terrain, a prop, a damaged wall and stair) among mixed blocks gives every equal block the parent its value gives
  alone, and a value thinning to air leaves the node air; red with the memo keyed by material only (block 0,0,2,
  empty terrain, came out as the partial terrain's parent, not air) and red with the node's not-air flag always set. The test's 180 s is unchanged.
- **The slow files the downsample feeds, once after the fix** (capped 14 G, 4 workers, `TL_UNIT_SET=slow`):
  voxel-fluid-formats (87.6 s, the export case 87.1 s), far-world (222.8), derived (155.2), stream-levels (190.5),
  far-fine (47.0), workspace voxel-far-fine (32.0), far-liquid-channel (20.8): 7 files, 84 tests, green, 231.6 s wall.
  The slow list's 178 s for voxel-fluid-formats stays until a whole-suite run times it again.
- **E6 UNSETTLED** ("streaming (chunks/bricks 253/17992)" at its 120 s; 49f-a's run: 246/17992): D835's race (the
  light volume's drain re-staled by the orbiting Perf camera's level flips, traced in "49f.8 phase run"). No sign 49f-b
  made it worse: the run's take was the same failure with the same counts, and the retake settled as 49f-a's did.
  Lighting not changed, the timeout not raised.
- **E6 retaken once** (e590d169, capped, staging's far cache current: revision 1585 = 1585):
  `~/.cache/thirdlight-phase49f/work/49f.12-run/e6-retake/E06-play-profiler.png`, settled after 71.4 s (49f-a's
  retake 69.9 s); opened beside 49f-a's pack E6 and the run's unsettled take. **Sees**: Play on the town from nearly
  49f-a's point of the orbit: red-roofed houses with brown and brick walls, the grass valley, the hills behind; the
  Profiler: page and simulation bars, GPU render passes 95 %, Problems 1 (the run's unsettled take: 6, as 49b's, the
  set's order). **Wrong**: the far hillside upper right shows fewer grey rock patches than 49f-a's (smoother green, the
  soft far bricks' look, not traced further); the valley's banding (D830). Settled: the run's red is not repeated.

**Check** (generators changed nothing; build, lint, docs check by hand first): `tools/gate.sh check` at e590d169 (with
this block uncommitted) GREEN, 353 s (`gate-check-20261202-222417`).

### 49f.12 D943

**Cause.** The far water's bank strips (`farLiquidBankRects`, D941's form of 49f.10's far carry). A town pond's surface
lies 0.11 m under the grass (stored −0.25 m at level 2, −0.5 m at 3: the channel's eighths), with flat grass and the
stone rim round it, so the ground at each strip's outer edge stood over the surface and every pond got a strip a column
wide on all four sides and its corners: 172 strip columns at levels 2–8; at level 2 a pond's 8 m square of 2 m columns
grew to 12 m, at level 3 its 12 m of 4 m columns to 20 m. On the CPU the node's bricks put the ground 0.22 m over that water across each strip (staging's
cache read at revision 1585: −0.03 m against −0.25 m at level 2, −0.06 against −0.5 at 3), yet from 180–250 m the strip
is drawn through it; why the far ground's depth does not hide water that close under it was not traced (the far
draws' depth path, not changed here). Shown by picture: L16 taken with the strips off (a build not committed,
`work/49f.12-d943/exp-nostrip`) has round ponds again. Not the coarse rings: the level 1–2 meshes draw no liquid (L15's
ponds there are dry brown discs in the run's take, 49f-a's and this retake alike).

**Fix** (2c5763e2, voxel `far-liquid-build.ts`): a column beside a rectangle is carried only where the node's ground
lies under the surface at that column's middle and stands at or over it at the outer edge (D941's test kept). Where the
ground at the middle already stands over the surface the drawn waterline lies in the rectangle's own column or the
strip's inner half, and a whole column of water a hair under flat ground is a plate from far. A bank sloping up through
the column beside keeps its strip. Render spec §4, voxel-engine §3 and the far draw's comment say so.

**Tests and what each does with the fix removed** (`git stash` of the one file):
- `tools/voxel-bench/far-liquid-bank.test.ts` (new, in the check, 4 s): the town's ponds (256 m) and the hilly world's
  lake built into far caches on disk; every kept level's nodes handed to the far brick job as the far field hands them
  (baked bricks, stored channel); every strip column's drawn ground (the bricks' highest inside point over its middle)
  must lie under the water. After: town 116 liquid columns, 0 strips; lake 1,907 columns, 51 strips, none over ground.
  Without the fix: town 172 strips, all 172 with the ground 0.22 m over the water (red); lake 84 strips, 33 with the
  ground 0.13–0.16 m over (red).
- `packages/voxel/src/far-liquid-build.test.ts`: D941's case rewritten on the rule's own terms (ground as heights): a
  bank sloping through the column beside gets its strip; flat ground 0.1 cell over the surface, a wall at the edge and a
  drop get none, the corners none; a rectangle on the node's face is carried inward only. A new case: a pool walled by the
  node's own bricks gets no strip. Without the fix both are red (the north and south strips and the two west corners
  come back; the walled pool gets 5 strips).
- `voxel-far-liquid.test.ts` (three-adapter) unchanged, green.

**Slow files** (capped, 14 G, 4 workers, once): far-liquid-channel, far-world, typecheck, voxel-fluid-formats: 4 files,
57 tests, green, 160 s.

**Pictures** (`run.mjs pictures --only L14,L15,L16,L38,L41 --out work/49f.12-d943/pics`, capped; far cache 1585 = 1585;
5 of 5 taken and settled, 412 s), each opened beside the phase run's take (`gate-phase-20261202-204902`) and 49f-a's
(`gate-phase-20261202-110401`; L38 and L41 are 49f-b's cameras, beside the run's only). Stills; motion unverified.
- **L16** town from 250 m. Sees: the four ponds as small round blue discs inside their rims, as 49f-a's; the facts' far
  water quads 18 (49f-a 18, the run 132). Wrong: nothing new. Sure.
- **L15** town from 150 m. Sees: as the run's take and 49f-a's; the two ponds right of the middle are dry brown discs
  (level 1–2 mesh rings draw no liquid; 49f-a's were darker holes, the run's the same brown as this one: 49f.9's soft
  ground). Wrong: no water in the mesh rings' ponds (not this fix's, as before). Sure.
- **L14** town from 100 m. Sees: the houses and streets as the run's take. Wrong: the lower right pond is a dry brown
  disc with its fences and rim missing, where the run's take and 49f-a's show its water, stone rim and fences: the
  retake was the run's first camera, 106 s after Play (the run's at 400 s), with 103 level-0 chunks against 107 and
  20,160 kit pieces against 28,109, so the pond's chunk was drawn at level 1 and its kit pieces were not in; the far
  water change draws neither. Unsure (the settle rule passed it: "streaming still after 37.2 s").
- **L38** lake bank close. Sees: the waterline and foam as the run's take; only the ripples differ. Sure.
- **L41** pond. Sees: the waterline at the kerb's foot as the run's take; the foam band narrower and bluer this instant
  (the waves' moment). Sure on the waterline.

**The check** (generators changed nothing; build, lint, docs check by hand first): `tools/gate.sh check` at 2c5763e2
(this block and the docs uncommitted) GREEN, 353 s (`gate-check-20261202-231109`: 1002 unit files, 4 skipped, the boot
check 5 of 5).

### 49f-c opening

**The slow list, run once** at bcfd4962 before any 49f-c change (`TL_UNIT_SET=slow`, three batches in a `systemd-run`
scope capped at 14 G, 1100 % CPU, 6 workers; seconds are each file's own time in its batch): all green, 29 files, 318
tests, 375 s wall (177 + 112 + 86). Against 49f-b's opening: every file within its spread; the four largest 58–170 s
(far-world 170, stream-levels 149, derived 110, stream-speed 105; voxel-fluid-formats 58 against 137); `walk.test.ts`
1 s and `fbx.test.ts` 9 s again (cached worlds). No red, no D-row.

### 49f.13

**X6, the case table and its finders** (9a43ca52). The edge catalogue's rows name the finder that places them
(`CaseDef.finder`); `@thirdlight/voxel` `case-finders.ts` holds the three finders moved out of `derive-pieces.ts`
unchanged (the edge pass, the roof edges, damage; `CASE_FINDERS`, append only) and `tableFinders(cat)` keys each to
the rows naming it; `cellPieces` runs them in order. `kitPieceList` names a slot the table lacks as "kept, never drawn
by this engine"; the kit check's `catalogue` row is a warning for it (was an error). No kit file, piece table byte or
derived version changed.

**X5, a kit textured by a project material** (27dd2614, 49e20434). Kit format 2 adds `material` (project-model
`voxel-kit.ts`: validate, canonical at the lowest format, `KIT_MATERIAL_TEXTURE_SLOTS`); three-adapter
`kitLookOfMaterial` builds a kit look from the material's maps and values (copies of the host's decoded textures,
released with the meshes) and `VoxelKitMeshes` loads it beside the meshes, `VoxelKitSet.resolve` drawing it in place of
the GLB's look (pending while it loads); the editor (`kit-pieces.ts`, instances resolved) and the game page
(`manifest.materials`) hand the materials over; the kit check's `material` row (backend runs it after material edits
too); the descriptor's material reference (the editor's kit section picker); `material-use.ts` ships a kit's material
with a voxel world; MCP's `setVoxelKit` text. Docs: `voxel-kit-format.md` (the new section "Kit format 2 and the open
case table"), `format-versions.md` (kit 2, the case table's row, the piece table's stale 5 corrected to 6),
`voxel-engine.md` §3, the manual's `kits.md` and `make-a-kit.md`.

**Tests, each run with its feature taken out:**
- `tools/voxel-bench/case-finders.test.ts` (new, fast set): the bench kits (log, stone, sample) and a kit filling every
  slot over the kit test scene in a busy world place 3,907 / 3,931 instances whose bytes' CRC-32s were recorded at
  bcfd4962 before the change: equal after it (a row moved to the wrong finder: 3,825 instances, red); an unknown slot
  is left out and named and changes nothing placed; a kit without `edge-out-top` places fewer; every row's finder runs
  (red with a row naming another finder). Moving the damage finder before the roof edges changed nothing (a roof plane
  cell is never a box), so the order is pinned by the comment, not this test.
- `packages/three-adapter/src/voxel-kit-look.test.ts` (one new): an image-free GLB (real bytes, the real loader) whose
  kit names a material draws a `MeshStandardNodeMaterial` with the material's map (sRGB), normal and ORM (data) and
  values, pending while they load, the emissive map not read; a missing material draws the stand-in; the copies are
  released on dispose and the host's textures are not. Red with the resolve's material taken out (the stand-in drew).
- `packages/project-model/src/voxel-kit.test.ts`, `voxel-kit-check.test.ts` (one new each, two updated): format 2 only
  with a material, byte-equal format 1 without; the material row's ok / err / warn / warn and its use as the one
  texture set (two GLB sets pass with a material); unknown slot a warning.
- `tests/integration/voxel-world/voxel-kit-material.test.ts` (new, over HTTP with a real backend and files on disk):
  an image-free GLB and three PNG maps imported, a material and a kit naming it with an unknown slot: stored at format
  2 with the slot kept, one Problems line (the unknown slot, a warning); an export of a scene with a voxel world ships
  the kit with its material, the material with its maps among the shipped materials and the maps' files; the material
  deleted, the check names it missing. Red with `material-use.ts`'s kit line taken out (the material not shipped).
  `voxel-world.test.ts`: the newer-format refusal now sends 3, the unknown-slot line reads as a warning.
- Slow-list files the change touches, once, capped (14 G, 6 workers): kit-pieces, kit-cases, case-forms, roof-mesher,
  mesh-cases 60 tests green (55 s); collision, stream, structure-grid 36 green (70 s).

**Pictures** (`run.mjs pictures`, capped, `~/.cache/thirdlight-phase49f/work/49f.13/`), against 49f-b's pack
`~/.cache/thirdlight-pictures/gate-phase-20261202-204902/`:
- **E22 (new)** `pics-e22c/E22-kit-material.png`, a kit textured by a project material on the yard's house (the
  bench stone kit's model: no image, no material; a timber sheet laid out on its trim layout as three PNG maps; the
  facts: `modelImages: 0`, `material:mat-kit-sheet: ready, sheet sheet-albedo`). Sees: the eave and verge pieces along
  the roof's edge in a light tan wood with lengthwise grain and a lit bevel, 0.5 m pieces meeting with a small notch,
  the window jambs' pieces in the same wood, the brick walls and roof plain. A control taken once with the kit's
  `material` left out (`pics-e22-control/…-UNSETTLED.png`, unsettled only because its wait asks for the material) draws
  the same pieces in a flat, darker olive stand-in tint with no grain: the sheet is what changed. Wrong: the gizmo
  icons of the selected marker sit over the roof (as on every yard screen); the grain reads only close. Sure: yes on
  "textured, not the stand-in" (the control and the facts agree).
- **E2** `pics/E02-structure.png`: the same picture as 49f-b's (the yard house in structure mode, handles, panel). No
  kit in it; nothing changed. Sure.
- **L11** `pics-l11/L11-house-60m.png`: the fronts, roofs, fences, the round pond and the town's kit edges as in 49f-b's.
  Changed: the bench fog's dug hollow (upper middle) is absent, since a `--only L11` run does not lay the day run's
  bench fog (its cameras L23/L24 were not asked); the top-right far houses read sharper than 49f-b's and 49f-a's
  rounded shapes (a finer level drawn there in this single-camera run, inferred; no kit or material change reaches the
  far field). Nothing reads as a regression of the kits. Sure on the kits; medium on why the far houses differ.

**The check** (generators changed only the generated reference; build, lint, docs check by hand first):
`tools/gate.sh check` at 08468a93 RED, 349 s (`gate-check-20261203-000520`: 1002 of 1004 unit files, the boot check
5 of 5): two tests still held kit format 2 as unknown (`voxel-kit-ops.test.ts` sent 2 as the newer format; the
descriptor registry's probe kit never set the new `material` reference); both now send 3 and set it.
`tools/gate.sh check --failed` GREEN, 35 s (`gate-check-20261203-001123`).

**D-rows**: D947 (the Scene view does not redraw kit pieces when the named material's maps change until the kit or
the world reloads; code read). Block D900–D949: D948 and D949 are the last free numbers.

**Noted for after**: a kit material's emissive map on pieces (not read today); D947's live update.

### 49f.14

**X7, the seam slots** (0f158e9e). Two rows appended to the case table (`EDGE_CASE_CATALOGUE` v3 → v4, the world
rules `edges` v7 → v8): `seam-horizontal` and `seam-vertical`, finder `seams` (`@thirdlight/voxel` `case-finders.ts`,
after `damage`); the rule is `seam-cases.ts` (`seamSides`: two solid construction cells of one role and two materials;
`seamFaceOpen`: the cell before the face open, not an opening, not ground; `forEachSeam` the same two predicates over
a box of cells for the backend). Frames (`piece-placement.ts`: horizontal (0, ½, ½), vertical (½, 0, ½) run y, both
out +z), the kit test scene's wainscot sampler, the role spec's §7a (owner note, both slots with diagrams), the slot
sheets and contract (family `seam`, ≤ 48 triangles, the vertical borrowing the horizontal at rotation 9), the Blender
template's family row. No stored format, kit file, instance byte or piece-table layout changed.

**The overlap in Problems, the kit check, the slot list** (d6195c33, a2fd3d5b). project-model `seamOverlapPairs`
(materials whose different kits, as bound, both fill a seam slot), workspace `seamOverlapPlaces` / `seamOverlaps`
(palettes, then cells of the chunks that can hold a pair, each grid in its frame; `RegionFolder` and `readCells`
exported from the far cache module, not copied), backend `voxel-seam-problems.ts` (`voxel_seam_overlap`: recorded,
withdrawn; on load, kit/material changes and voxel edits while a pair exists). The kit check's `seams` info row; the
kit section's slot list (descriptor) names every slot; MCP's `setVoxelKit` text names the seams and the overlap.

**Tests, each run with its feature taken out:**
- `tools/voxel-bench/seam-cases.test.ts` (new, fast set; the real derive with the world's rules): a wainscot wall (8
  cells, stone under plaster) gets 18 `seam-horizontal` pieces anchored on the lower row (both long faces and both
  ends) from the lower material's kit, the same places dressed from above by the upper material's kit, and
  `forEachSeam` names the same seams; none where one material runs on, where a wall stands on a foundation (two
  roles), where ground or an opening is before a face; a stone | brick wall gets 16 `seam-vertical` (two faces, two
  kits) anchored on the cell with the other on its case +x; both kits filling the slot → twice the pieces, the
  dressing cells on both sides; two materials of one kit → once; kits without the seam slots derive byte-equal to a
  table without the seam rows; a seam across a chunk's corner is placed once, the same bytes in either chunk order.
  Taken out: the finder (5 of 7 red), the second material's piece (4 red), the one-kit-once rule (2 red), the
  same-role test (1 red), the open-face test (1 red).
- `tools/voxel-bench/case-finders.test.ts`: at the finder's commit the recorded bytes of today's kits held on the old
  kit test scene (3,907 / 1197986590 and 3,931 / 4245580814); the scene since has its wainscot, recorded again
  (4,577 / 1279488790; 4,645 / 1160441333), and asserted equal to the table without the seam rows.
- `tests/integration/voxel-world/voxel-seam-overlap.test.ts` (new, over HTTP, a real backend and a world on disk): one
  kit filling the seam, or a third material's kit that never meets the wall, gives no line; both kits filling it
  give one line naming both kits, both materials and a cell on the seam (y 3, z 4); a paint stroke making one material
  run on withdraws it, the stroke back brings it again, one kit leaving the slot withdraws it. Red with the voxel-edit
  hook taken out, and with the withdraw taken out.
- `voxel-kit-check.test.ts` (the `seams` row, absent without a seam slot), `voxel-kit.test.ts` (the kit section names
  every slot, the seams among them), `kit-test-scene.test.ts` (19 cases labelled, a kit filling every slot draws each
  label's piece), `kit-cases.test.ts`, `role-spec-doc.test.ts`, `slot-sheets.test.ts`, `picture-list.test.ts` (64).
- Slow-list files the change touches, once, capped (14 G, 6 workers): kit-pieces, kit-cases, case-forms, roof-mesher,
  mesh-cases, collision, stream, structure-grid 8 files green (76 s); `derived.test.ts` RED (it pinned the rules at
  v7), read at v8, green (80 s).

**Asset (placeholder, made in code, `kit-seam-screen.ts` `dadoRailGlb`)**: a dado rail, one mesh for both seam slots:
18 triangles (5 sides, 2 end caps; the back inside the wall left open), LODs none (pieces draw in the near ring only,
as every piece), no texture (the model's own flat dark-wood colour, 0 texture bytes), GLB 2,072 bytes; collision from
the voxels (none of its own).

**Pictures** (`run.mjs pictures`, capped, `~/.cache/thirdlight-phase49f/work/49f.14/`), against 49f.13's takes:
- **E23 (new)** `pics2/E23-kit-seams.png`, material seams on a wainscot wall (the made yard; a first take framed
  farther, `pics/`, showed the rails only as lines). Sees: the long arm from the yard's edge (the house behind it), tan panelling under
  white plaster and a blue-grey tiled panel set into the plaster at the right; a dark-brown rail along the panelling's
  top under the plaster, up the tile's left side, along the tile's top under the plaster and along its foot over the
  panelling, each a row of 0.5 m pieces with small notches where they meet (the stagger); plaster, panelling and
  tile faces plain; no rail on the plain stretches. Wrong: the rail is small at this distance (4.5 cm proud by design);
  the return arm and the corner are behind the long arm from this view, so the corner is not seen. Sure: yes on
  "one rail along every seam, none elsewhere" (the tile, bound to the same kit as the panelling, has one rail at its
  foot, not two).
- **E22** `pics-e2-e22/E22-kit-material.png`: the same picture as 49f.13's (`pics-e22c/`): the house's eave and
  verge pieces in the timber sheet. Nothing changed. Sure.
- **E2** `pics-e2-e22/E02-structure.png`: the yard house in structure mode, handles and panel, as in 49f.13's. Sure.

**The check** (generators changed only the generated reference; build, lint, docs check by hand first):
`tools/gate.sh check` at 37871895 GREEN, 345 s (`gate-check-20261203-004818`: 1006 unit files, 4 skipped; the boot
check 5 of 5).

**D-rows**: none. **Noted for after**: a floor seam (two materials meeting on a horizontal plane) would be a third row
with its finder; the overlap scan reads every palette of every world while a pair exists, after each stroke (not
measured on a large world).

### 49f.15

**Method** (e4ba194f, 2b40f9c5, a8d89de1, d1aef677). `@thirdlight/voxel` `see-through-cells.ts` chooses, for one
subject, the thinned cells (rays from the eye to points over the body walked cell by cell up to where each passes the
body's upright axis less the depth margin; grown over the faces the camera sees inside the circle and in front; the
open cells on their faces) and, with cut-away, the cut cells (whole columns from the head up over the room and its
walls and overhang, never over another enclosed room), reading the open-region stitch (`OpenRegionStitch.solidAt`, new;
`regionIdAt`, `region`), bounded by `SEE_THROUGH_CELL_READS`. The world's `ChunkDrawBatcher.setFocus` takes each
subject packed (`packSeeThroughFocus`, 19 numbers) and answers its room and cells (`FocusRoomsWire.cells`). The page's
`VoxelFocusRooms` sends the foci at a quarter-cell grain; `see-through-cell-mask.ts` holds the cells in one RG8 3D
texture (48³ a slot, thinned red, cut green), read at the pixel's point a quarter cell into its face, filtered in the
face's plane only, the cut read at half. `see-through.ts`: a world's draw (`SEE_THROUGH_ROOM_DRAW_KEY`, chunks and kit
pieces) is never a whole occluder; it takes `SEE_THROUGH_CELL_BIT` where its bounds meet a slot's box and circle (the
cells read as the slot's occluder in the same circle, half-height and in-front steps) and `SEE_THROUGH_CUT_CELL_BIT`
while the slot cuts. Removed: `roomShellBoxes`, `roomCutBoxes`, `roomCutKey`, the cut boxes and `SEE_THROUGH_CUT_BIT`.

**Cost** (low, 1280 × 720, 30 Hz cap, `light-shots --rooms MODE --gpu --gpu-only near --gpu-repeats 3`, the town's
house-above and lroom-above cameras, ms of the near category, medians; the host shared, spreads 0.1–1.2 ms):

| | house-above off | see-through | cut-away | lroom-above off | see-through | cut-away |
|---|---|---|---|---|---|---|
| before (2b40f9c5^ code) | 7.92 | 8.96 | failed (no ballast) | 12.70 | 16.81 | 17.10 |
| after, first build (cells read for every pixel) | | 10.47 | 10.26 | | 20.93 | 20.04 |
| after, d1aef677 (thin read in the circle only) | 8.23 | 10.14 | | failed | 20.12 | |

The aim (below today's) is **not met**: see-through over off is +1.9 ms at house-above against +1.0 before, and
lroom-above's see-through is 3–4 ms over before. Not traced (the texture read and the world-space point a pixel in the
circle, or the mask program's size for every draw); D950. The CPU side: one subject's selection on the town house
2,594 reads (steep), 727 (level); the cut ~17,400 cells written (E13); the page writes the mask only when an answer
changes. Unit tests never time it.

**Tests** (each tried with its feature removed: red). `tools/voxel-bench/see-through-cells.test.ts` (9; the generated
town's three-storey house, regions stitched in process, and neutral fixtures): steep camera (cells hide the body, none
behind, slab over the head chosen, faces open and beside a chosen cell), level camera (the wall on the line to the body
chosen, nothing under it or behind; red without the half-height rule), the circle (smaller circle, fewer cells,
none past its rim; red without the cone test), cut-away of the storey above (slab and roof cut, nothing outdoors; red
with the cut removed), determinism (another stitch order, again), a wall beside the subject joined to the one in front
and a wall behind it never chosen (red with rays past the body or without the face test), a slab over the subject only
in front by the shader's rule (red without the in-front test), the read bound (red without it), cut-away of a room
beside a neighbour (walls, roof, 0.5 m overhang cut; the neighbour's columns kept; red without the reach or with
another room's columns taken). `see-through.test.ts` "a voxel world's cells" (4, rewritten from the rooms block): the
focus asked, the draw thinning only in its cells with a half fade at a run's edge (red with a nearest read) and never
under half height, the cut anywhere on screen (red without its fade), the bits (red without the cell bit).
`see-through-preview.test.ts` (the preview asks the world as Play does), `debug-overlay-geometry.test.ts` (the packed
focus), `chunk-batch.test.ts` (the answer carries cells) rewritten on the new wire. Archived: none (the L-shaped room's
box test proves what `roomCutBoxes` did; it was rewritten as the neighbour fixture above). `world-host-grids.test.ts` sends its
subjects packed (red in the check: the rooms' old cells-only list). Slow files touched (relief-ring, world-host): green,
27 s. **The check**: `tools/gate.sh check` at 89330ab3 RED 350 s (world-host-grids, the old focus list; fixed), then
`check --failed` GREEN 53 s (gate-check-20261203-021200).

**Pictures** (`run.mjs pictures --only E13,E24,E25,E26`, capped; `~/.cache/thirdlight-phase49f/work/49f.15/before`
on 2b40f9c5^'s packages, `.../after` on d1aef677's):
- **E13** cut-away. Sees: before, the storey above and the roof cut by boxes with the two gable verges standing as
  slanted strips (D866); after, the storey above, the roof and its verges all gone, the walls cut straight at the box's
  head, the floor and the stairs drawn. Wrong: a few dithered specks at the near wall's end by the box (the see-through
  of the same subject). Sure: yes.
- **E24** steep (55°). Sees: a round soft dithered hole in the roof round the box, the box seen through it; before and
  after alike (97 cells chosen). Wrong: none seen. Sure: yes.
- **E25** level (10°). Sees: a round dithered hole in the wall round the box, the floor inside seen through it; before
  and after alike (38 cells). Wrong: none seen. Sure: yes.
- **E26** two storeys (28°, framed). Sees: the house corner with the box seen through a soft round hole cut in the wall
  and the storey above; outside the circle solid (50 cells). Wrong: none seen. Sure: fairly (the box stands near the
  corner, so the storey above shows little). Motion (the cells following a moving camera) unverified.


**Cost, second pass (D950; 2026-12-03, a second agent; no code kept).** Method as above (`light-shots --rooms MODE
--gpu --gpu-only near`, low, 30 Hz cap, the town's house-above and lroom-above), interleaved builds of 2b40f9c5^
(before), 2b40f9c5 and d1aef677 (after) in one sitting, with temporary page switches (never committed) that left out
one part each: the cell reads (`stub`: no 3D texture in any program), the draws' cell bits (`bits0`: no voxel chunk or
kit piece draw ever armed), the focus to the worlds (`nofocus`: no cells chosen, no mask written) and the whole mask
(`nomask`: the step builds nothing). Logs and pictures: `~/.cache/thirdlight-phase49f/work/49f.15/cost2/`.
Findings:
- **The lroom-above readings of the first pass were lower bounds** ("≥" in the logs): with near hidden the frame fell
  under the cap at the routine's ballast (53 ms), so every reading near 16–20 ms there was clipped. With the ballast
  25 ms deeper (a temporary page change) the readings are whole: lroom-above see-through before **16.66** (6 samples,
  spread 1.55; 16.04 in another run), 2b40f9c5 **21.59** (6, 0.71), d1aef677 **19.97–20.96** (three runs). The gap at
  lroom-above is real, **+3.4–4.9 ms**, and starts at 2b40f9c5. house-above shows none (before 8.9–10.2, after
  9.7–10.6; spreads 0.4–2.0).
- **It is not the cells' work.** At lroom-above, deep ballast, d1aef677 with: the reads left out 18.44 and 20.04 (6
  samples), no draw armed 20.72, no focus 20.23 (6 samples); with the mask left out 12.63 (= off, 12.2–13.1). So the
  texture read, the world point, the draws armed by the mask box, the worker's selection and the mask's writes each
  cost nothing measurable; the draws' bits at lroom-above (page counters): 49 kit piece draws and 1 chunk armed, as
  the room shell's boxes armed them before. The program text: the fragment grew from 410 to 1,014 lines (eight inlined
  reads); the point worked out once a pixel and a branch-free read brought it to 476 lines and measured 20.05 (6
  samples) against 19.97: no gain, **not kept** (patch `cost2/probe-final-with-hoist.patch`, the probes stripped by
  hand if wanted). With the reads left out the program is the old one's but for a few lines, and costs the same as
  with them.
- **Not traced:** what 2b40f9c5 changed that costs 3–4 ms in the near category at lroom-above while every part of
  the cells is switched off. What is left in that commit and was not switched: the occluder search without the room's
  shell boxes (the subject's boxes now only member draws'), the uniform array's layout, and what a hidden near pass
  exposes (the far draws are armed whole for the subject and draw in near's place while it is hidden, so a cheaper far
  there reads as a dearer near). A near-and-far run (4 samples) read far below its 4 ms resolution. The routine's
  total frame GPU does not separate them (22–31 ms for before and after alike).

| GPU ms, near, low | house off | house see-through | house cut-away | lroom off | lroom see-through | lroom cut-away |
|---|---|---|---|---|---|---|
| before (2b40f9c5^), first pass | 7.92 | 8.96 | failed | 12.70 | ≥ 16.81 | ≥ 17.10 |
| before, second pass | 8.18 | 10.15 | | 12.20 | ≥ 16.14, ≥ 16.28; deep 16.04, 16.66 | |
| after-1 (d1aef677), first pass | 8.23 | 10.14–10.47 | 10.26 | failed | ≥ 20.12–20.93 | ≥ 20.04 |
| after-2 (d1aef677 again, second pass; no change kept) | 7.87 | 9.68 | | 13.07 | ≥ 19.12, ≥ 19.26; deep 19.97, 20.96 | |

(≥: a lower bound at the routine's ballast; deep: 25 ms more ballast, a temporary change. Cut-away was not measured
again: its reads are the same reads, and switching them off moved nothing.)
**The check** (docs only, the code at 5d993838): `tools/gate.sh check` GREEN 340 s (gate-check-20261203-041500).

### 49f.16 close fixes

The 49f-c review's should-items, fixed in its order (commits 0aa9b5d4, 34cb1a9d, d3cfc0f6, 34583a4f, e12d9f09). Each
test was run with its fix taken out (a temporary change, never committed) and went red as said.
- **D953, placed models cut again** (0aa9b5d4). Any draw whose bounds reach a slot's cut columns from the head up takes
  `SEE_THROUGH_CUT_CELL_BIT` and reads the cut at its pixels (`see-through.ts` `drawState`; before, only
  `SEE_THROUGH_ROOM_DRAW_KEY` draws). Test: `see-through.test.ts` "cut-away cuts placed models in the cut columns": a
  lamp on the storey above cut on its top and side, a chair under the head and a model past the room drawn, cut-away off
  drawn. Red with the bit kept to the world's draws (the lamp drawn).
- **D951, the cut never dropped at the read bound** (0aa9b5d4). `seeThroughCells` chooses the cut first on its own
  per-room bound (`seeThroughCutReads`); the thinned cells take what is left of `SEE_THROUGH_CELL_READS`; the answer's
  `truncated` is counted on the page (`SeeThroughDiagnostics.cellsTruncated`, the subject's `cells.truncated`). Tests:
  `see-through-cells.test.ts` "at its read bound the cut is chosen whole first" (a bound 40 over the cut's reads and one
  under them: the cut equal to the unbounded one, the stop said); red with the old order (the cut null when truncated).
  `see-through.test.ts` "an answer the world's read bound stopped is said": red with the count left out (0, not 1).
- **D952, every storey and the whole room** (0aa9b5d4). The cut is a 2D mask of columns (`SeeThroughCut`: the room's
  box grown by the reach, from the head cell up with no top) in its own 128 × 128 texture a slot
  (`SEE_THROUGH_CUT_EDGE`; a wider room a texel to several columns), apart from the 48³ box of thinned cells (now one
  byte a cell). Tests: `see-through-cells.test.ts` "cut-away over a hall wider and taller than the cells' box" (60 × 40
  m, six storeys: its far corner 55 m off and its walls cut, reads within `seeThroughCutReads`), red with the columns
  clipped to the 24 m box; the town house test now asks every column of the room cut; `see-through.test.ts` a storey 40
  m up cut, and "a room wider than the column band" (150 m, cut whole, nothing past it).
- **D954, the seam overlap check** (34cb1a9d). workspace `SeamOverlapIndex` keeps per grid the chunks holding a pair's
  material (palettes) and each chunk's first place of each pair; a stroke (`voxelsChanged` with the change's chunks and
  grids) reads its chunks' palettes and the seams of those and the 26 round each; the whole read (load, pairs changed)
  runs after the request (`setImmediate`) and yields between region files and chunks; one pass at a time a project.
  Test: `voxel-seam-overlap.test.ts` over HTTP on a world of 12 × 12 ground chunks: the whole read 146 chunks, the two
  strokes 1 and 2 (bound 28 each); red with a stroke reading the world again (145).
- **The copied role lookups** (d3cfc0f6): `FILL_ROLE` and `PORTAL_ROLE` exported once from `role-traits.ts` (its own
  `PORTAL`/`FILL` renamed), imported by `seam-cases.ts`, `edge-cases.ts`, `kit-cases.ts`, `terrain-mesher.ts`. A pure
  move: kit-cases, mesh-cases and case-forms (the CRCs of the case tables) green.
- **D950, the motion costs** (34583a4f, e12d9f09). The mask sends the box of cells and rows of columns a change touched
  (`SeeThroughCellMask.upload` through `uploadTextureRegion`; three's whole upload only before the GPU device is up):
  `see-through-cell-mask.test.ts` sends 12 + 768 bytes, then 30 + 768 for a move, against 507,904 a change whole (the
  old RG8 texture was 884,736), and the GPU's bytes equal the mask's after each; red with the whole uploads (507,904).
  `OpenRegionStitch.changedIn` (a ring of the last 4,096 changed chunks and columns) and `ChunkDrawBatcher.readRooms`
  choose a subject again only when it moved, its room or the regions its cut read changed, or a changed chunk lies in
  its read box (`seeThroughReadBox`); `chunk-batch.test.ts` counts `subjectsChosen` (2, then far chunks 0, a chunk by
  each subject 1 each, one subject moved 1); red with every subject chosen each update (6, not 2). `open-regions.test.ts`
  asks `changedIn` of the dug chunk (yes) and of chunks apart (no). The still-camera gap at lroom-above (3–5 ms) was not
  looked at again: D950 stays open for it; motion itself is not measured.
- **Slow files touched** (kit-cases, mesh-cases, world-host, case-forms; capped): green, 55 s.

**Pictures** (`run.mjs pictures --only E13,E23,E24,E25,E26`, capped, `~/.cache/thirdlight-phase49f/work/49f.16-fix/pics`,
against `.../49f.15/after` and `.../49f.14/pics` for E23; the cut-away and see-through screens now lay a placed model, an
orange 0.6 × 1.2 × 0.6 m "Upstairs lamp", on the storey above the box, `editor-screens.ts` `upstairsModel`):
- **E13** cut-away. Sees: as 49f.15's: the storey above, the roof and verges gone round the room, the walls cut straight
  at the head's height, the floor and the stairs drawn; the lamp, which stands on the cut storey's floor over the room,
  is not drawn (528 columns cut). A control taken without the model cut
  (`.../49f.16-fix/control-no-model-cut/E13-cutaway.png`) shows the lamp standing in the air over the room: D953 as the
  review said. Wrong: none seen. Sure: yes.
- **E24** steep. Sees: the round soft dithered hole in the roof round the box, as before (120 cells). Wrong: none seen.
  Sure: yes.
- **E25** level. Sees: the round dithered hole in the wall round the box, the floor and the stairs inside seen through
  it, the storey above solid; framed from a little higher than 49f.15's (the orbit's drag path), 54 cells. Wrong: none
  seen. Sure: yes.
- **E26** two storeys. Sees: the house corner with the soft hole round the box in the ground-floor wall, the storey above
  and the roof solid outside the circle (65 cells); the lamp is inside the house, not seen from here. Wrong: none seen.
  Sure: fairly (as 49f.15's).
- **E23** seams. Sees: the dado rails along the panelling's top on both arms and round the tiled panel, once each, the
  faces plain. Wrong: framed much closer than 49f.14's (the wall fills the view; the yard's screens before it on the same
  page moved the view), the picture's look otherwise the same. Sure: fairly (the corner and the far arm out of frame).
Motion (the cells following a moving camera, the stroke's seam line in the editor) unverified.
**The check** (at d9943341): `tools/gate.sh check` GREEN 374 s (gate-check-20261203-050141).

### 49f.16 D955

**Cause** (traced with the lamps run's own state, not by the bisect). A bisect on single runs pointed at e12d9f09 (a
one-line mask change that never runs in the lamps run: no see-through subject there); every later run was good on any
build, the old ones too, so the fault is intermittent: 3 bad of 19 lamps runs before the fix (the phase run, two of
this fix's; L6, L7 or L7 alone), never in a 49f-b run. A bad run's facts (a temporary dump of the page's swaps and the
streamer, never committed): of the paints' level-0 edit groups 2–23 only 14 swapped (5, 7, 10–14, 20, 21 never; a good
run swaps all), nothing queued or running, 5 region pieces short: their sections' new results were held for a swap that
never came, so level 0 never drew there and level 1 stayed (the room's floor as sheared 1 m tiles over the room below,
the fence's chunks gone with their kit pieces). The hold: `StreamMips.groupReady` tells every level-0 group that asked a
mip group of drawn nodes; the first told swaps and commits the mip group, which ends every ask (`over`), and the loop
skipped asks ended that way. Two edits in different sections under one drawn node beside level 0 (a seam reads it, so
the mip group is ready only after its seams are rebuilt in workers, after both asked) left the second never told.
Pre-existing code (stream-mips is not changed in 49f-c); which paints share a node depends on when each lands.

**Fix** (bf9fd9f3): who is told is chosen before anyone is; a level-0 group told after the commit swaps with its ask
already ended (its nodes went in with the first). **Test**: `tools/voxel-bench/stream-edit-asks.test.ts` (fast set,
real workers, region files on disk): two digs 44 cells apart in chunks z 0 and z 1 under the drawn level-1 node
(1, ny, 0) beside level 0 (a seam reads it): both groups swap once, apart, in one task, the node with them. With the
fix taken out: red, `edit group 2 swapped (swaps: [[1]])`. Slow files touched (stream-levels, stream, stream-speed;
capped): 33 tests green, 147 s.

**E6's Problems** (6 where 49f-b's pack showed 1): 49f-b's own phase-run take (`.raw/phase-run-takes/E06-…-UNSETTLED.png`)
shows 6 too; its pack's E6 is a retake taken alone. Read on staging (the cover and water runs then E6, the Problems tab's
text): `retired_systems` (right: the town keeps a removed setting), and the bench's refused commands: `publishBehavior: a
behavior record with this id already exists` once a run after the first on a backend (four in the phase's four runs) and
`deleteMaterial: no material with this id` once (a cleanup deleting a material already gone). Right as recorded (each
command was refused as sent); bench noise, not a product fault. E6 taken alone: 1 line. No `voxel_seam_overlap` (the
town's kits fill no seam slot) and no `splines_need_rewriting`.

**E22** (into a hole in the house instead of at the roof edges): not from this fault. E22 is new in 49f-c and its full
run is its first after the yard's other screens (its 49f.13 and 49f.14 takes were alone or after E2); F frames the house
from the view a fresh page starts with, which those screens change. Not traced further, not changed, not retaken.

**Pictures** (`run.mjs pictures --only L6,L7,L8`, capped, `~/.cache/thirdlight-phase49f/work/49f.16-d955/pics`, against
49f-b's pack): counts equal 49f-b's to the piece (L6 312 chunks, 189 at L0, 35,797 pieces; L7 357, 225, 42,647; L8
214, 97, 30,851).
- **L7** room. Sees: the flat tile floor to the bottom edge, the plaster walls with their windows, the log stair on the
  right, the plank ceiling; no tilted tiles, no terracotta under the floor. Wrong: none seen. Sure: yes (the same as
  49f-b's).
- **L6** street. Sees: the log fence across the street's far end between the first house and the second, the lit
  fronts, the glowing strip in the road, the green grass. Wrong: none seen. Sure: yes (the same as 49f-b's).
- **L8** from 45 m. Sees: the lit town from above, the light pools on the grass, the green glow at the left. Wrong: none
  new. Sure: yes (the same as 49f-b's).

**The check** (at 9325d31e; generators changed nothing; build, lint, docs check by hand first): `tools/gate.sh check`
GREEN 347 s (gate-check-20261203-075227: 1009 unit files, 4 skipped; the boot check 5 of 5).
