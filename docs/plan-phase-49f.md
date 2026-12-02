# Plan — phase 49f: the fix pass from the game projects

**Status: APPROVED 2026-12-02 by the owner with the revision's answers (§6) and two notes (see-through keeps its
round fade and the cut-away; no winner rule at seams).** Three sub-phases, each on its own branch in the worktree `~/projects/thirdlight-p45` from `main`
(`phase-49f-a`, then `-b`, `-c`), each merged and deployed at its close on the owner's word; then **49g**, lighting,
planned from 49f-a's diagnosis. Next free D-number: D928 (block D900–D949).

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

(empty)

## 8. Progress

| Item | Status |
|---|---|
| 49f.0 | not started |
| 49f.1 | not started |
| 49f.2 | not started |
| 49f.3 | not started |
| 49f.4 | not started |
| 49f.5 | not started |
| 49f.6 | not started |
| 49f.7 | not started |
| 49f.8 | not started |
| 49f.9 | not started |
| 49f.10 | not started |
| 49f.11 | not started |
| 49f.12 | not started |
| 49f.13 | not started |
| 49f.14 | not started |
| 49f.15 | not started |
| 49f.16 | not started |

## 9. Results

(empty)
