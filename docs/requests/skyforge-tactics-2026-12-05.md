# Thirdlight → Skyforge Tactics: answers (2026-12-05)

The engine's answers to Skyforge Tactics' `docs/engine-gaps.md` (committed 2026-12-05: E88–E106 are the voxel-era
rows), checked against the engine at `7f4c8625` (phase 49g merged and deployed). Thirdlight never edits the Skyforge
repo; Skyforge updates its own table after its own check. The fix pass is `docs/plan-phase-49h.md`: 49h-a (voxel
material textures streamed by material), then 49h-b (the rest); each is merged and deployed at its close on the
owner's word. Items named below are that plan's.

## Fixed on main: check, then close

- **E77** — Play diagnostics failed past 16 KiB: they are trimmed to the bound instead (`3e80c5a5`).
- **E87** — Play tools hid script errors in a large scene: errors are cut last, observe trims with a `trimmed` note
  and never refuses, and both tools take `sections` (`b681d599`). Still open beside it: the trim can drop the voxel
  world's row first in a large scene; ask for it with `sections`.
- **E78** — "Extract textures" kept WebP as WebP: extraction encodes every non-KTX2 image to KTX2 (`2bcceba2`).
- **E48** — textures embedded in GLBs were outside the texture budget: extracted textures are streamed and counted
  (the same extraction, `2bcceba2`).
- **E63** — shared textures cloned per model, no specular on graph PBR: one prepared texture a texture, colour space
  and tiling (`a8ba22f2`); specular intensity and colour on the graph PBR output (`22344db2`).

## Works as documented

- **E100** — large plants keep off stamped (Static) props only. That is the documented rule; your props are
  non-Static only because of E92. Once E92 is fixed (below), mark the props Static again and the plants keep off
  them. Keeping plants off every object with a collider would be a new rule, not planned.
- **E91, first half** — a stamped prop collides as whole 0.5 m cells. Rough collision from the voxels was accepted
  on 2026-11-26; the owner has now said yes to a change (below).

## What 49h builds

49h-a (voxel material textures):
- **E102** — the 16 × 4096² (64 × 2048²) array cap and the failed Play: fixed on main (49h-a fef9467b, 49h-s
  f002b0b9). The joined arrays are gone: voxel surface textures are KTX2 files shipped by material as stored (H1; the
  engine never encodes them, other images are refused at binding), and the page streams the materials near the camera
  into a pool sized by the quality level's memory, drawing a material's mean colour until its texture is in, never
  white. The target is a world's 4,095 material ids.
- **E105** — see-through turns the voxel world white on the iGPU: fixed on main (49h-a, 49h.3). Every voxel program
  binds at most 16 textures under the worst scene (the see-through mask and cut columns in one texture, the material
  table and clusters as storage buffers), and the plain fallback is no longer sticky and draws the material's colour,
  never white (D699).

49h-b (the rest):
- **E88** — the far shade samples 17 textures: fixed on main (49h-a, 49h.3): 16 with the far glow of 49h.8.
- **E92** — Static props not drawn in Play: not reproduced on 49h-a (49h.4): a test of the static merger under a
  Play camera and Play pictures of neutral Static, stamped props (several parts in one imported or one textured
  project material, low and medium) draw them merged. Play's renderer diagnostics now count merged cells whose view
  draw holds triangles (`batching.merging.viewDrawn` against `cells`); please mark the props Static again on the
  next engine and send that count, `?merging=off`'s look beside it, and the material of a prop that stays unseen.
  One candidate found since, not proven: a Static model whose row has a distance field reads the surface cache (two
  more textures, merged or not), which on `3d81468c` with see-through armed took your textured and `trim-sheet`
  materials past the iGPU's 16 textures (18 and 17; non-Static 16 and 15); on 49h-a they fit (16 and 15) unless a
  projected decal reaches the prop (D1051). So please also send `?surfaceRead=0`'s look, and whether see-through and
  decals were on in that run.
- **E97** — every ground-cover species takes a fixed pool: atlases start at what they hold and grow; a pool past the
  device's binding limit is refused with a Problems row naming the cover (49h.5).
- **E98** — `tl_screenshot` answers a stale or white frame: GPU errors are counted in diagnostics and Problems, and a
  capture after them or of a blank image answers `screenshot_failed` (49h.5).
- **E103** — 19 effects started in one step hang the Play page: new effect batches are built within a per-frame
  budget, and the page reports its last frame phase (49h.5).
- **E106** — effect textures not found when the build keeps them in the catalog: found in the catalog as every other
  reader does, with a Problems line when one can't load (49h.6).
- **E91, second half** — white stamp materials for a model drawn through a project material or with extracted
  textures: the stamp colour comes from the mapped material or the extracted texture's mean (49h.6).
- **E94** — a burnt material instance keeps its parent's kit look: kit pieces are tinted by their cell material's
  colour (the owner's yes, 49h.6). Any kit whose voxel material's colour is not white will look different.
- **E95** — the Blender kit template writes kit format 1 without `material`: it writes kit format 2 with `material`
  (49h.6).
- **E89** — `tl_game_observe` withholds UI values past 4 KiB: built in 49h.7. `uiValues: ["battle"]` (1-16 top-level
  keys; also on `POST /play/<id>/observe`) returns those keys in `ui.values` whatever the whole model's size, with
  `ui.valueKeys` beside them; the rest of the observation is trimmed round them (the `trimmed` note says what went), and
  `ui.valuesLeftOut [{key, reason: absent|too_large, bytes?}]` names any key not returned. Your bots can read
  `ui.values.battle` again by asking for it.
- **E90** — an opening's `prop` given a model id is dropped silently: built in 49h.7. The command still applies and
  its answer carries `warnings: [{code: "opening_prop_dropped", entityId, openingId, prop, message}]`; the type doc,
  the component reference and `features/voxel/structures` say `prop` is the id of a child object of the structure
  with a `voxelPortal` standing in the opening (an opening without a prop names a new such child by itself). Your
  builder's way (model children with a `voxelPortal`) is the documented one.
- **E101** — `setDressing`'s follow-up commands and `revision_conflict`: built in 49h.7. The answer's `followed`
  `[{op, ok, requestId, revision}]` and `stepRevision` are documented (`concepts/editor-and-api`,
  `features/voxel/dressing`): send the next command at `stepRevision`. MCP `tl_command` answers
  `nextExpectedRevision` (the step's revision when it ran follow-ups, else the command's). The stamp materials stay
  their own commands in the same undo step, as before.
- **E104** — the backend restarts: the start script reports a backend killed by a signal as a failure and logs the
  stop's signal (49h.7a). Built in 49h.7: a Play lost to a restart answers `play_ended` (404) with
  `ended {reason: "backend_restart", presented, at}` for an hour after the restart, on every play tool, instead of
  `play_not_found` (the backend keeps its live plays' ids in its data folder, so a kill counts too). What stopped the
  backend was not found in the logs we can read; an out-of-memory kill of a headless Play browser inside the
  backend's 8 GiB cap fits best. Moving those browsers out of the cap is a host change for the owner, not in 49h.
- **E93** — a script `paint` of a structure's cells drew the old material: 49h.7's test (a script paints a whole
  house in Play; the draws sent to the page read) passes: the batch carrying the paint's swap draws the house in the
  new material and no draw of it keeps the old one after, so nothing was changed. The test draws the house at full
  detail only; your report had the houses' level nodes still building (`levels: nodes`), which it does not reach.
  Please retake your picture once after 49h-b and tell us if it still happens.
- **E96** — a dressing species naming one piece of a kit file: built in 49h.9 (H2). A species takes `piece` (the
  base name of the file's top-level `<piece>_LOD<n>` nodes, as model objects and scatter rules name one; left out:
  the whole file). The cover draws that piece alone and a large plant is stamped from it alone; `setDressing` refuses
  a piece the file does not hold (`reference_missing`, the file's pieces named), and the Dressing card lists the
  file's pieces. Your split card GLBs (`pieces/<card>.glb`) can go: name `env_foliage_thistledown` and its card.
- **E99** — an area condition for dressing: built in 49h.9 (H3). `conditions.area` is a list of boxes in world
  metres, `{grow: "inside" | "outside", min: [x, y, z], max: [x, y, z]}`: a species grows only in its `inside`
  boxes (when it lists any) and never in an `outside` box, read by cover and large species alike. One `outside` box
  over Battle 1's board (a metre past its edge, from under the ground to over the tallest plant) replaces
  `keep_clear()`'s erases; changing only the boxes makes again only the plant tiles they reach. Your old erase keys
  stay in `plants/overrides.json`, kept and reported as misfits once the box keeps their plants out. A painted mask
  is a later step.
- **E91, first half** — built on branch `phase-49h-b` (49h.10, not yet on main): switch on **Stamped cells do not
  collide** on a Static prop's model (`stampNoCollide: true`, off by default) and give it its own `collider`: its
  cells stop colliding (the cells inside its model's bounds), its collider is what bodies meet, and the light, walk
  graph, far colour and cover keep the stamp, so a deck walks smoothly. An explicit switch, not "has a collider" (the
  owner's change, D-F); without it a prop keeps colliding as cells. A prop drawn as a piece of a model file has no
  recorded bounds and keeps colliding.

## Please recheck yourselves

- **E93** (above): your own recheck drew the paint; tell us if you see it again.
- Every row marked fixed on main above: close it after your own check.

## Older rows (E1–E76): please re-file against main

Most of E1–E76 predate the voxel merge (phase 48) and were not surveyed again for this pass; many describe systems
that were retired (block layers, heightfield terrain, generated architecture) or were answered in earlier phases.
Please check the ones that still matter to Skyforge against main (`7f4c8625` or later) and file each again as a new
row with what you see today. Rows not re-filed are treated as closed or moot on the engine's side.
