# Plan — phase 49f: the fix pass from the game projects

**Status: PROPOSED 2026-12-02, waits for the owner.** Branch `phase-49f` in the worktree `~/projects/thirdlight-p45`
from `main` at f9414a5b (49 merged and deployed), merged and deployed at its close on the owner's word. Next free
D-number: D928 (block D900–D949).

The owner, 2026-12-02, after accepting 49b: "I have concerns but since I have the game projects working again after the
merge we have some things to work on and fix … grab the engine gaps or limitations from the thirdlight demo and temporal
project folders. We need to organize and plan a fix pass for several things."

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
  with the play's expiry), G12 (a prefab keeps every model field, `seeThrough` too), G11 (see-through's in-front test
  follows each pixel's own ray: Temporal's 1.0 m depth margin now only costs it; recheck by eye).
- **Not the engine's**: G19 (ETC1S albedo is transcoded once into the voxel arrays as documented; ship UASTC, or the
  source PNG named by `thirdlight.sourceSha256`), TL-DEMO-02 (the asset scan reads every `<id>.<kind>.json` outside
  dot-folders: keep raw drafts in a dot-folder; the scan boundary goes into `features/assets`), TL-DEMO-04 (software
  WebGPU is not a target; the fallback adapter is named in diagnostics), the request id form, `setTransform` on an
  upright controller (heading is `playerSpawn.yaw`), `ctx.lifecycle.restart`'s deprecation (scene reload and
  game-owned state).

## 3. Format entries (for approval with this plan)

Each is add-only; a project without them reads as before.

| # | Entry | What changes |
|---|---|---|
| X1 | `setMaterial` without `voxel.id` (G24) | A command field relaxation: a voxel material sent without an id gets the smallest free id (`freeVoxelId`, which skips ids world cells hold since D855) and the answer names it; the stored record always holds its id, as today. |
| X2 | A trim table with cells and no rows (G17) | `rows: []` accepted when the table has `cells` and is used only as a decal source; every reader of rows takes none. |
| X3 | `deleteVoxelWorld`, `renameVoxelWorld` (G21) | Two commands. Delete is refused while a scene names the world; rename rewrites every `voxelWorld.world`, `voxelStructure.world`, water, fog and spline reference and moves `voxels/<world>/` and its far cache in one undo step. |
| X4 | A strength on the smooth and flatten brushes (G31, roadmap 47b.3) | An optional edit-command field (0 … 1, default 1: today's result). |

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime, adapter and host, then editor, tests, docs.

| Item | Builds | Proven by |
|---|---|---|
| 49f.0 | **Opening.** three.js check; the slow list run once; the two answer pages of §2 in `docs/requests/`. | the pages; the slow list's results |
| 49f.1 | **Small fixes.** G30: `ctx.animator(id).play(state, fade)` with no layer plays layer 0, as documented (`animator-system.ts:113`). G25: a light is picked by its icon, never by its range circles (`scene-queries.ts`). G16: a stale retry record that no longer validates is dropped on open with a Problems line, never blocking the project (`envelope.ts`). X1 (G24), X2 (G17). | unit: a two-argument `play` plays; a click inside a light's range picks the object there; a project holding an invalid retry record opens and lists it; `setMaterial` without an id over HTTP answers the id; a rows-free decal sheet is accepted and draws its cell |
| 49f.2 | **Bodies and structure grids on load** (G23). The coarse floor's hand-over lifts a body only when the fine ground holds it inside (a test from the feet up, not the first hit 4 m over them), so a roof or lintel never takes a body; `collisionReadyAt` counts the structure grids' rings, so a body waits for a grid floor before it falls. | unit with the real streamer and physics: a body spawned under a 3 m ceiling while the world streams stays on its floor; a body over a structure's floor waits, then stands; a body inside a dug-in fine floor is lifted as before |
| 49f.3 | **Walk graph for every resident chunk** (G29, G22). A grid's (and the world's) walk graph is built for chunks that collide but are not drawn at level 0, or `findPath` answers `waiting` instead of `unknown (from)`; the rooms, portals and a path answer readable through `tl_game_observe` / diagnostics while Play runs (no backend computation). | unit: `findPath` inside a structure grid whose chunks are collision-only answers `found` (or `waiting`, then `found`); an observe read lists the rooms and portals of the bench house |
| 49f.4 | **Voxel world delete and rename** (X3). Commands, MCP docs, the world menu in the editor. | unit over HTTP: rename moves files, rewrites every reference, undo puts both back; delete refused while named, allowed after |
| 49f.5 | **Play start under texture encoding** (TL-DEMO-03). The start answer and the editor report the stage being prepared (texture arrays: n of m) and which stage a timeout hit; the encoder pool's size under a memory cap stated in the docs; the cost row in `perf-recommendations.md`. | unit: a cold start over HTTP reports its stages in order; a stage that times out is named |
| 49f.6 | **Smooth and flatten strength** (X4) on the brush panel and the command. | unit: strength 0.5 moves the surface half as far as 1 |
| 49f.7 | **Checks of the unconfirmed**: TL-DEMO-05 (an opening placed by a definition whose edge runs backward, on a neutral fixture: frame, cells, point reads and colliders agree, or the offset is found and fixed); TL-DEMO-06 (the image behind `CopyExternalImageToTexture`'s warning found, or a line saying where it is not). | unit; a result line each |
| 49f.8 | **Owner-approved larger items** from §6 (only those answered "in"). | per item |
| 49f.9 | **Close**: review, fixes, the phase run, the read, the acceptance page, merged and deployed on the owner's word. | as every close |

## 5. How this phase is run

As 49 (`voxel-agent-brief.md` "49a"/"49b" sections, adapted as "49f"): one foreground agent an item with a written
brief, a check an item, generators, build and lint by hand before it, the lead reads each diff and opens each picture,
the slow list run at the opening (49's lesson: a main change broke two slow tests unseen), §5 of the plan never
edited by an agent. Pictures: nothing in 49f.1–49f.7 changes a picture except the editor's light pick (none shows it);
49f.8's items add their own. **Estimate**: 49f.0–49f.7 about 15–25 agent hours; each §6 item adds its own.

## 6. Questions (at most five; each default stands if not answered)

1. **Kit textures and kit slots (G18, G28).** Temporal's kits are image-free GLBs (its rule: no embedded images), so
   they draw a stand-in colour; and a dado rail where two materials meet on a flat wall has no kit slot (the
   2026-11-04 decision keeps pieces to edges and corners). **Default**: 49f.8 adds a kit field naming a project
   trim material whose texture set the pieces draw (a kit format entry, "one set a kit" kept), and leaves the flat-face
   seam out (the edges-only decision stands).
2. **Low-quality lighting (G26).** The light volume is slow to settle and looks poor on a laptop; the game asks for
   low = direct light and shadows only. The volume is the only store of lamp light on voxels (2026-11-16), so "off"
   needs a direct lamp path on voxel surfaces. **Default**: not in 49f; the roadmap's "lighting revisited as a whole"
   becomes the next phase after 49f, with this as its first question.
3. **Softer terrain (G31).** The mesher's surface reads faceted (surface nets with a crease split). **Default**: in
   49f.8: smoothed normals across cells and a softer fit for terrain materials, with a per-material softness (a
   material format field, rock sharp, soil soft), its far bricks matched; pictures before and after.
4. **Surveyed terrain import (TL-DEMO-01).** The demo wants a GeoTIFF/heightmap world (a new start kind or import
   command, metric registration, height checks); the 2026-11-30 "no converters" decision covered retired systems.
   **Default**: not in 49f; noted beside "large stamps as a world feature" after the merge list.
5. **See-through by voxel cells (G27).** Fade the wall cells between camera and subject instead of a screen circle
   round them (it changes the occluder-plus-circle model of 2026-10-23). **Default**: not in 49f; with the draw
   rings phase, where the room-shell boxes (D730, D866) are reworked.

Fog's run-time colour and density (G15) and light shafts in air (G13) are 51's (fog), as planned.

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

## 9. Results

(empty)
