# Plan — phase 48: the old level systems retired, then the merge to main

**Status: APPROVED 2026-11-30 by the owner as written** (its five §10 defaults and format entry H1; no changes; 47c's acceptance: the defaults stand). Built 48.0–48.8; merged into main and deployed 2026-11-30. Branch `phase-45`. Start commit: the
commit that records the approval. Next free D-number: D872 (block D800–D899).

The roadmap's line (owner, order of 2026-11-12 and 2026-11-26, changed 2026-11-30): "**48**: retirement of block
layers, heightfield terrain and generated architecture, and the merge to main. **No converters or migration helper**:
a project holding the removed systems opens with each removed component reported and its data left untouched, and is
broken until it is rebuilt in the voxel workflow in its own repo."

What the records hand to 48, and this plan does not reopen:
- 2026-10-28: one 0.5 m voxel world replaces block layers, heightfield terrain and generated architecture; main frozen
  until the merge (`plan-phase-45.md` §1).
- 2026-11-30: no converters and no migration helper, not even a bake of block layers to models: "Any kind of migration
  helper is going to need its own validation pass. I think it's more trouble than it's worth. The projects will be
  broken until they fix it in each project. I'm fine with that." Placed objects, scripts and materials stay as they are
  (`owner-decisions.md`). This supersedes plan 45's 48a line and its "`ctx.grid` as a deprecated wrapper" (§5c).
- 2026-11-26: the order sticks through 48 and the merge, the priority; nothing is inserted; what comes up is noted for
  after the merge. Nothing on the roadmap's "noted for after the merge" list is pulled in.
- 2026-11-27: lighting is revisited as a whole after the merge; the pictures are a baseline for deviation.
- 2026-11-12: the demo project comes in after the merge, built on the merged version (not in 48).
- Plan 45 §4's 48c: the merge is "full gate, phase review, owner approval, merge to `main`, deploy". Since 47T the full
  gate is `tools/gate.sh phase`.
- Game repos are never edited from here; each game's port is its own session in its own repo.

## 1. Where things stand (read 2026-11-30 at 25f0f758; the survey in `~/.cache/thirdlight-phase48/survey.md`)

**What retires, by size.** About 264 files and 69.6k lines retire whole (255 under `packages/`, 56.8k source and 10.6k
tests, plus 9 architecture test files under `tests/`, 2.1k): block layers 27.7k (with block types, the block walk, live
blocks, the block mode and editor, `ctx.grid`), heightfield terrain 15.9k (tiles, CDLOD, terrain collision, the terrain
mode, erosion, terrain splines, texel cover), generated architecture 15.3k (rooms, buildings, styles, presets,
`keepGeneratedArchitecture`), level kits 3.7k (`content.kits`, the kit editor; not voxel kits). With them goes phase
26's world streaming (1.4k lines: it streams only terrain tiles, block chunks and stored scatter), `ctx.surface` and
`ctx.scatter` (they read block layers and terrain; the voxel answers are `ctx.voxels.surfaceAt` and the dressings), the
query targets `blocks`, `terrain` and `surface`, and 43 visual-script node types (`api.grid.*`, `api.surface.*`,
`api.scatter.*`). 148 staying files import retiring code and need edits (three-adapter 38, project-model 29, editor 27,
runtime 14, commands 11, workspace 8, exporter 6, backend 5, game-host 4, mcp-adapter 1, tools/perf 5). `@thirdlight/voxel`
imports none of it. No file over 2,000 lines is involved; four ratchet classes go with the code (`BlockEditor` 109,
`RuntimeGrid` 91, `TerrainView` 85, `BlockLayerView` 84).

**A project would stop opening, or lose its data, if the code were only deleted.** Validation refuses an unknown
component kind (`scene-v3.ts:722`), an unknown scene key (`:1298`), an unknown graph kind (`graph.ts:1175`) and a visual
script naming a removed node (`graph.ts:634`); the canonicalizers rebuild each component field by field
(`scene-v3.ts:1453–1518`), so a kind with no canonicalizer would be dropped at the next save of its scene. The retired
formats are: the components `blockLayer`, `blockFootprint`, `terrain`, `architecture`; the scene key `blocks` with the
scene-file keys `blockChunks`, `blockChunkFormat` and the chunk files `scenes/<id>.blocks/*`; the content keys
`blockTypes`, `cellFields`, `blockStamps`, `kits`; the graph kinds `architecture-style`, `architecture-preset`,
`room-program`, `furnishing-set`; the spline sections `terrain` and `scatter`; the settings `block_chunk_storage` and
`streaming_budget_mb`; the build manifest's `blockTypes`, `cellFields`, `architectureStyles`. Blobs (terrain tiles,
scatter cells, architecture blobs) are digests in `sources/sha256/`; unreferenced blobs are already kept
(`content-store.ts:1148`). The Problems log's closest pattern is `migrated-2d-problems.ts` (lines from scene content, one
per kind naming its objects, withdrawn when they change).

**Shared code lives in retiring files** and moves before anything is deleted: the cut-away layer
(`block-cutaway-view.ts`: `shadowSeesCutaways`, `CUTAWAY_LAYER`, `CUTAWAY_MESH_KEY`, read by every shadow path and the
voxel page), `CUTAWAY_FADE_*` (`block-cutaway.ts`, read by `see-through.ts`), `WORLD_UV_PERIOD_METRES` (`block-mesh.ts`,
read by `material-graph.ts`), `textDigest` (`block-lightmap.ts`, a generic helper for `@thirdlight/shared`), `KIT_LIMITS`
and `KitCheckState` (`kits.ts`, `kit-checks.ts`, read by voxel kits), `TERRAIN_LAYER_MAX` (`terrain-sizes.ts`, read by
splines, the scatter core, surface rules, materials, collider shapes), `TERRAIN_QUERY_POINTS_MAX` (read by 47c's
`queryVoxels`), `DEG` and `detSinCos` (`arch-math.ts`, read by decals), the `ArchitectureEndpoint` type (decal worker),
`BLOCK_EDGE_THICKNESS` (see-through occluders), `BLOCK_LIMITS`/`CHUNK_SIZE` (read by `lighting.ts`). **Mixed files** are
split, not deleted: model-face cover (stays, §6 row 6) inside `cover-view.ts`, `cover-worker.ts`, `mesh-scatter.ts`
(which also holds architecture floors); texel cover inside `cover-gpu.ts` (1,190 lines, whose point-set path voxel
cover uses); the spline mesh half of workspace `spline-follows.ts` (its terrain half retires); `StoredScatter` (the
voxel large plants draw through it: `voxel-plants-draw.ts:3`) loses only its terrain and block sources. **Stays,
despite the names**: the scatter core `scatter.ts`, `surface-rules.ts` (stripped of block and terrain conditions),
`cover-points.ts`, `paint-brush.ts`, `instance-brush.ts`, the spline format and `SplineCurve`, `layered-surface.ts` (a
generic graph material), the `trim` and `kit` shader kinds and `trim-sheet.ts`, the physics heightfield shape (the
voxel ground collides as heightfields), voxel `terrain-mesher.ts`/`terrain-rules.ts`/`ground-heightfield.ts` (the voxel
terrain role), and the gameplay "building blocks" (`project-model/src/blocks.ts`, `runtime/src/blocks.ts`: mover,
trigger, switch …), which `check-redefinitions.mjs`'s `RETIRED_AREAS` pattern `/(^|\/)blocks?[-.]/` already marks
retired by mistake (it also marks `spline-mesh.`, which no record retires).

**Phase 42's lighting stack** (surface cache, tracer, probes, model bricks; 64 files, 18.2k lines): plan 46e §1 says
"most of its scene kinds retire in 48"; the voxel light volume imports pieces of it and model drawing reads its
textures. Only its scene kinds for the retiring systems go here (`surface-cache-blocks.ts`, `-terrain.ts`, `-arch.ts`,
`tracer-terrain-rings.ts`, the architecture part of `model-bricks.ts`); the stack itself stays until the lighting
revisit after the merge (§10 q2).

**Room culling** (`room-culling.ts`, `surface-rooms.ts`) reads only architecture portals (`arch-portals.ts`); it is off
by default (D282).

**What is built on the retiring systems and must be rebuilt.** The 3D starter template (`templates/starter-3d`: "block
ground on the Basic Kit, a small terrain"; its `setup/pack.json` sends `createEntity(blockLayer)`, `editBlocks`,
`createEntity(terrain)`, `editTerrain` ×4). The Basic Kit (`packs/basic-kit/pack.json`: 7 block types, a level kit, 6
architecture presets and the `basic-trim` material beside the voxel dressings and plants); the world mode's starter
ground and picture E9 add it. The 2D upgrade's block step (`upgrade-planes.ts:29`, `blocks2DTo3D`). The perf benches
`village` (a block-layer ground), `level`, `meadow` (terrain) and eight more under `tools/perf`. The phase run's perf
report and every picture are voxel-only already.

**Tests.** 151 live test files exercise or name the systems (32.3k lines): 69 are wholly the retiring modules' own (12.6k),
57 others import retiring modules, 25 build them as JSON only. The boot check names none; the slow list holds none; the
old block and terrain e2e specs are already in `archive/tests-e2e/`.

**Docs.** Manual pages wholly about the retiring systems, about 3,750 lines: features `blocks.md`, `terrain.md`,
`architecture.md`, `streaming.md`; guides `block-editor.md`, `block-layers.md`, `generated-architecture.md`,
`interiors.md`, `kit-editor.md`, `terrain.md`, `meadow.md`, `trim-sheets.md`; concepts `kits-blocks-and-rooms.md`. To edit:
`features/migration.md` (still promises converters, `:320–338`), `lighting.md`, `level-editors.md`, `which-tool.md`,
`occlusion.md`, `streaming-and-budgets.md`, `first-project.md`, `brushes.md`, `trim-sheet-spec.md`. The generated
reference (41 pages name the systems; four graph pages go), `tool-docs.ts` (93 lines; sections `terrain`,
`architecture`, `block-layers`), `skills/thirdlight/traps.md`. About six open D-rows are about the old systems.

**The merge.** `git merge-base main phase-45` is d4053cab (the freeze); the branch is 1,190 commits ahead, main 3
(reference images moved to `examples/`, AGENTS.md's sessions section, already on the branch). `git merge-tree` reports no
conflict. Production is `thirdlight.service` running the main checkout's `dist/` (data root `~/thirdlight`), so the merge,
a build and a restart are the deploy (`docs/deployment.md:78–90`). It serves cursed-night, demo, skyforge, sprout and
temporal; Sprout holds 29 block layers in 14 of 17 scenes and 2 architecture objects (read-only count). The main
checkout has one untracked file, `compose.mts`, not ours.

## 2. What exists at the end

The engine holds one way to build a level: the voxel world. A project that still holds block layers, terrain or
generated architecture opens as before; the Problems panel lists, a scene and a kind at a time, the objects whose
component was removed, says they draw and collide with nothing and that their data is kept, and links the voxel
chapter; saving the project writes their data back as it was read; deleting the object or its component clears the
line. Play and exports run without them. A new 3D project from the starter opens on a small voxel world with grass that
grows the Basic Kit's meadow. The manual and the MCP tools describe voxel worlds only, and the migration page says what
a project must rebuild. After the owner accepts the phase, the branch is merged into main and deployed; main is no
longer frozen.

## 3. Scope

**In:** the items of §5.

**Out, with where it goes:**
- Converters, a migration helper, a bake of block layers to models: never (owner, 2026-11-30).
- Porting any game (Sprout, Skyforge, Temporal, cursed-night, the demo): each in its own repo and session.
- Voxel splines moved onto a generated overlay: not in 48 by default (§10 q1); today's writer stays.
- Phase 42's lighting stack beyond the retiring systems' scene kinds: the lighting revisit after the merge (§10 q2).
  **Lighting is not changed**: nothing of the light volume, its walk or the lit look.
- Room culling from voxel regions and portals: noted for the performance pass after 49 (with D282, D286).
- Spline meshes and pieces (roads, rails, river meshes as models): they stay; only the `terrain` and `scatter` sections
  and the terrain re-shaping retire.
- Everything on the "noted for after the merge" list; the demo project (after the merge).
- A project schema version step: none (the retired data is kept as it is; nothing in a project is rewritten).

## 4. Format entry (for the owner's approval with this plan)

Add-only in meaning: nothing a project holds changes on disk. Anything a builder finds it needs beyond it is a stop.

| # | Entry | What changes |
|---|---|---|
| H1 | **Retired formats are kept, not read** | The formats listed in §1 (four component kinds, the scene key `blocks` with `blockChunks`, `blockChunkFormat` and the chunk files, the content keys `blockTypes`, `cellFields`, `blockStamps`, `kits`, the four architecture graph kinds, the spline sections `terrain` and `scatter`, the settings `block_chunk_storage` and `streaming_budget_mb`, the 43 removed visual-script node types) stay **known names**: validated only as JSON values within today's size bounds, canonicalized as the value read (a deep copy in key order, never field by field), stored where they are stored today (the store keeps splitting `blocks` into its chunk files and joining them, as opaque values). No command creates or edits them (refused `retired_format`, naming the voxel chapter) except removing them: `deleteEntity`, `removeComponent`, deleting a content entry or graph. Nothing draws, simulates, collides, streams or exports them; a build ships none (the manifest's `blockTypes`, `cellFields`, `architectureStyles` are no longer written). A visual script holding a removed node keeps it and fails to compile with a problem naming the node, as a TypeScript script calling `ctx.grid`, `ctx.surface` or `ctx.scatter` fails type-check today. The project schema stays 8. **Reported**: a `retired-systems` problem source, one line a scene and kind (objects named, at most as many as today's 2D-migration lines name) and one a content kind, withdrawn when the last of it goes. |

## 5. Items (the contract; status goes in §6)

Order inside an item: schema and commands, then runtime, adapter and host, then editor, exporter, tests, docs. Every
removed test file is archived with `git mv` into `archive/tests-retired-48/` (the 69 own-module files and the
architecture tests, by the groups below), never deleted; a test that only builds a retired system as JSON is rewritten
on a voxel or plain fixture where it proves something that stays, else archived with it.

| Item | Builds | Proven by |
|---|---|---|
| 48.0 | **Opening.** The three.js release check and its assessment against `docs/three-upgrade-checklist.md` (no update). **Moves and splits, behaviour unchanged**: every shared piece of §1 out of its retiring file into the staying module that owns it (`textDigest` to `@thirdlight/shared`; `KIT_LIMITS`, `KitCheckState` to the voxel kit modules; `TERRAIN_LAYER_MAX` renamed `MATERIAL_LAYER_MAX` where materials own it; `TERRAIN_QUERY_POINTS_MAX` to the query that keeps it; the cut-away layer and its fades to a `cutaway-layer` module; `DEG`, `detSinCos`, the endpoint type to decals' math; `WORLD_UV_PERIOD_METRES` and `BLOCK_EDGE_THICKNESS` to their staying readers; `lighting.ts`'s own bound); the mixed files split (model cover, point-set cover and texel cover apart; the spline mesh half of `spline-follows.ts` apart; `StoredScatter`'s sources apart); `RETIRED_AREAS` corrected (the gameplay blocks and `spline-mesh.` are not retired). After it, every retiring file is imported only by retiring files. | `check-redefinitions`, the size check and the build; the moved parts' own tests pass unchanged; a script listing each retiring file's importers prints none outside the retiring set (the list kept in §9 for 48.2–48.4) |
| 48.1 | **Retired formats kept and reported** (H1), before anything is removed: a fixture project made now by today's commands (`tests/fixtures/retired-systems/`: a scene with each of the four components, block chunks in both file formats, a terrain with its tiles, block types, cell fields, a stamp, a kit, the four graph kinds, a spline with `terrain` and `scatter`, a visual script with an `api.grid` node, the two settings), committed as files. The validators, canonicalizers, store and content paths switched to H1; the commands' `retired_format` refusal; the `retired-systems` problem source. | unit, over HTTP in Node, on a copy of the fixture: it opens; the problems list each kind with its objects; a save of an unrelated edit leaves every retired file byte for byte (hashes); deleting a block-layer object withdraws its line; an edit of a retired component is refused; Play's build and an export of the fixture succeed and hold none of it; the visual script reports its node. Run before and after 48.2–48.4: the same answers |
| 48.2 | **Block layers removed** (with block types, cell fields, stamps, `ctx.grid` and its nodes, the block walk, live blocks, block meshing and its worker, the block mode, editor and panels, block problems, the block-chunk data in Play and exports, the 2D upgrade's block step: a 2D project's block layers are reported like a 3D one's, `MESH_APPLY_BUDGET_MS`, their limits, budget rows and ratchet entries). Their tests archived (the group's list in §9). | the build (no file imports a removed one), the unit suite, 48.1's fixture test; the menus and the Inspector offer no block layer (unit on the menu table) |
| 48.3 | **Heightfield terrain removed** (tiles, CDLOD, the terrain view and material, terrain collision's runtime part, the terrain mode and editor, `editTerrain`, erosion and its workers, terrain splines and the splines' `terrain` and `scatter` code, texel cover, `ctx.surface` and `ctx.scatter` with their nodes, the `surface`, `terrain` and `blocks` query targets, stored scatter's terrain and block sources, phase 26's world streaming with its `streaming` fields' readers, `streaming_budget_mb`'s reader, the `worldStream` memory row, the `scatterBuild` slice and `STREAM_ARRIVAL_MS`). The physics heightfield shape, the spline format, `SplineCurve`, the spline mesh path and `StoredScatter` stay. | the build, the unit suite, 48.1's fixture test; the voxel large plants still drawn through `StoredScatter` (its own tests unchanged); the spline mesh tests unchanged |
| 48.4 | **Generated architecture and level kits removed** (the generator, styles, presets, rooms, buildings, furnishing, portals, the four graph kinds' code, the room and building tools, the Inspector's architecture section, `keepGeneratedArchitecture`, level kits and the kit editor, `trim-paint.ts`, the architecture part of `model-bricks.ts`, the phase-42 stack's block, terrain and architecture scene kinds, room culling with its only input). | the build, the unit suite, 48.1's fixture test; the voxel kits' tests unchanged; the lighting tests of what stays unchanged |
| 48.5 | **The 3D starter and the Basic Kit on voxels.** The starter's setup makes a voxel world by `createVoxelWorld` (flat, a small square), a grass and a gravel material with their `voxel` parts naming the Basic Kit's Meadow and Gravel, a light and a camera; the Basic Kit keeps its dressings, plants, starter tree, bush and rock, voxel kit pieces and the door, and loses its block types, level kit, architecture presets and `basic-trim`; `starterGround` and picture E9 keep working. Picture **E14**: a new project from the 3D starter, opened in the editor. | unit, over HTTP: a project made from the starter opens with no problem, its world reads back flat ground and cover; the kit adds with no retired content; E14 taken and read |
| 48.6 | **Docs, MCP and the reference.** The wholly-retired manual pages archived (`git mv`); `migration.md` rewritten to the owner's rule (what a project must rebuild, how the Problems lines read, the voxel chapter as the way); the other pages of §1 edited; `tool-docs.ts`'s retired sections and query targets out, the `tl_docs` examples voxel; the reference regenerated (the four graph pages go); `skills/thirdlight`; `voxel-engine.md`'s "retires in 48" lines; plan 45 §5c's `ctx.grid` wrapper marked superseded; AGENTS.md's "Where the project stands" ready for after the merge (one paragraph switched at 48.8). Picture **E15**: 48.1's fixture opened in the editor with the Problems panel showing the retired-systems lines. | the docs check; the manual chapter test (47c.8) and a test that no `tl_docs` topic, tool-docs entry or manual link names a removed op, component, query target or `ctx` member; E15 taken and read |
| 48.7 | **Close.** One independent review; fixes; `tools/gate.sh phase` once; the pictures (41 and E14, E15) each opened and read as a baseline for deviation; the register; the acceptance page with at most five questions. **Stop for the owner's approval of the merge.** | the review; the phase run; the read; the page |
| 48.8 | **Merge and deploy, on the owner's word after 48.7.** A copy of production's data root first (`~/thirdlight`, its size recorded; the game repos are not touched); `phase-45` merged into `main` (no fast-forward, main's 3 commits kept); the production build in the main checkout (`compose.mts` left alone); `thirdlight.service` restarted; the service answers, the manual serves the voxel chapter, each registered project opens (by its open answer and its Problems count, recorded, not fixed); AGENTS.md's standing paragraph switched (main is the working branch again); the branch kept, its worktree left as it is. | the service's answers recorded in §9; the boot check run once against the merged main checkout (`tools/gate.sh check` there) |

## 6. Progress

| Item | Status |
|---|---|
| 48.0 | done 2026-11-30: three.js still 0.187.0; shared pieces moved out of retiring files, cover, stored scatter and spline follows split; RETIRED_AREAS corrected; tools/retiring-importers.mjs over tools/retiring-files.json (blocks 74+39 tests, terrain 70+27, architecture 59+23): none outside the set and its cut lists. Check green (320 s). Results §9 |
| 48.1 | done 2026-11-30: fixture tests/fixtures/retired-systems/ (made by today's commands); H1 in validators, canonicalizers, store, Play/export; `retired_format` on any op that creates or changes retired data; `retired-systems` Problems source. Fixture test 7/7; 7 retiring test files archived, 2 cases extracted, 14 rewritten. Check red (3 files), fixed, --failed green (288 s + 46 s) |
| 48.2 | done 2026-11-30: block layers removed (76 source files, 23,165 lines; RuntimeLevel holds the non-block level half); 41 test files archived, block cases of 35 files extracted beside them, the rest rewritten; menus and Inspector offer no block layer (unit). Fixture test 7/7. Check red (28 files), fixed, --failed green (289 s + 45 s). Results §9 |
| 48.3 | done 2026-11-30: heightfield terrain removed (70 files and level-views.ts; RuntimeLevel: splines and architecture; editTerrain refused, terrain kept as stored; phase-42 stack fed no terrain); 26 test files archived, cases of 8 extracted, the rest rewritten. Fixture test 7/7. Check red (8 files), fixed, --failed red (3), fixed, files green run directly (278 s + 39 s). Results §9 |
| 48.4 | done 2026-11-30: generated architecture, level kits and room culling removed (56 source files, about 23,000 lines; RuntimeLevel gone, the runtime holds RuntimeSplines; phase-42 stack fed no architecture or rooms); 24 test files archived, cases of 9 extracted; retiring set empty. Fixture test 7/7. Check red (6 files), fixed, --failed green (268 s + 37 s). Results §9 |
| 48.5 | done 2026-11-30: the 3D starter's setup makes a flat 64 m voxel world by `createVoxelWorld` (a template setup runs voxel world ops on the undo line, forgotten after it), grass and gravel naming Meadow and Gravel; the Basic Kit keeps its door, plants and dressings (block types, kit, presets, trim out; files archived). Fixture 7/7; no check (48.6's). E14 taken and read. Results §9 |
| 48.6 | done 2026-11-30: 13 manual pages archived (what stays moved first), migration.md to the owner's rule with the real Problems lines, ~50 pages edited; tool-docs one retired area, voxel examples; reference regenerated (retired ops noted); skill, voxel-engine.md, plan 45. tools/retired-names.test.mjs. E15 taken and read. Check for 48.5+48.6 green (266 s). Results §9 |
| 48.7 | done 2026-11-30: review (D872–D876, fixed in the close), phase run at 03ee890a RED on E6 alone (did not settle in 120 s; units 972, boot 5, 42 of 43 settled, 2,390 s, 10.6 GB), picture read (40 as before; E14, E15 new; D877), acceptance-48 (5 q) on the review page. 48.8 waits for the owner |
| 48.8 | done 2026-11-30 on the owner's word: data root copied (286 MB, ~/backups/thirdlight-pre-48-20261130), phase-45 merged into main (b66473da, no fast-forward), built, service restarted; manual serves the voxel chapter; 4 of 5 projects open (Temporal: stale_ownership, D878); check on main GREEN 343 s; AGENTS.md switched |

## 7. How this phase is run

- **Tests** (`AGENTS.md` "Tests and the gate"): unit tests at each item's boundary; no new browser test (the boot check
  stays five); no pixel or timing bound. A test removed with its system is archived, never deleted, and only in the
  groups this plan names; any other test that goes red is fixed or archived with its reason as for any item.
- **Test time: about 75 min** (as 47c). **Six checks at about 4.7 min (28 min)**: one each for 48.0, 48.1, 48.2, 48.3,
  48.4, and one at the end of 48.6 for 48.5 and 48.6 together; the phase run at 48.7 (about 40 min; it shrinks with
  the archived files); 48.8's one check on main. Before each check the generators, the build and lint by hand. A
  `--failed` run after a real fix comes on top.
- **48.1 comes first and stays green**: its fixture test is the proof that a project survives each removal; a removal
  item that breaks it is not done.
- **Pictures**: two join the list, 43 in all: E14 (a new project from the 3D starter) and E15 (a project holding
  removed systems: the Problems panel), with the yard screens. Expected changes elsewhere, read as such: the editor's
  menus and modes without blocks, terrain and rooms (E1, E2, E7); none in Play.
- **Performance is recorded, never a gate**: the phase run's report beside 47c's; the build's size and the editor's
  first load beside 47c's.
- **Agents**: one at a time, in the foreground, with a written brief (the brief's "48" section); no timers; a
  `progress.txt` in `~/.cache/thirdlight-phase48/work/<item>/`; each green part committed and pushed at once.
- **No scope is added in the phase.** What comes up is a line in `roadmap.md` under "noted for after the merge".
- **Estimate: 30–45 hours of agent time** (48.0 4–6, 48.1 4–6, 48.2 5–8, 48.3 5–8, 48.4 4–6, 48.5 2–4, 48.6 3–4, 48.7
  3–4, 48.8 1–2). **The uncertain parts**: 48.0 (the moves must leave every retiring file imported only by retiring
  files; the mixed cover files are the hardest); 48.1 (the store's chunk split as opaque values; a visual script with
  unknown nodes); 48.3 (`StoredScatter` and the spline mesh path keep working when their terrain halves go); 48.8 (the
  first production run of the voxel engine on the owner's real projects: their opens are recorded, not fixed).
- **If the phase runs long, cut in this order** (each a logged decision): picture E15 (the fixture test stays); the
  rewrite of tests that only build a retired system as JSON (archived with it instead, their names listed); E14. 48.1,
  the removals, the starter, the docs and the merge are not cut.

## 8. Decision log

- **2026-11-30 — defaults chosen in this plan, owner to confirm** (lead, drafting):
  1. **Keep, don't read** (H1): the retired formats stay known names so a project opens and saves its data back
     unchanged; dropping them from the registry would stop the project opening, and dropping their canonicalizers
     would erase them at the next save.
  2. **No schema step**: nothing a project holds is rewritten, so the schema stays 8.
  3. **Commands refuse edits of retired data but allow removing it**, so a project can be cleaned up by hand and its
     Problems lines go.
  4. **`ctx.surface`, `ctx.scatter` and world streaming retire with `ctx.grid`**: each serves only the retired systems;
     `ctx.voxels` is the voxel answer.
  5. **Room culling retires with architecture**, its only input; culling from voxel portals is noted for the
     performance pass.
  6. **Spline meshes stay**; `RETIRED_AREAS` is corrected rather than followed.
  7. **Phase 42's stack loses only the retired systems' scene kinds** (§10 q2), so the lit look does not change.
  8. **Shared code moves first** (48.0), so each removal is a deletion of files only retiring files import.
  9. **The 3D starter is rebuilt on a voxel world** and the Basic Kit trimmed to what voxel worlds use.
  10. **The merge waits for the owner's word after the acceptance page** (48.7 stops), and production's data root is
      copied before the deploy.
  11. **Defect numbering**: rows found in the phase take D872 on, inside the branch's D800–D899 block; the open rows about
      the retired systems are closed as superseded when their system goes.
- **2026-11-30 — owner: plan approved as written**, its five §10 defaults and H1 stand; 47c's five defaults stand
  (`../archive/briefs/acceptance-47c.md`).
- **2026-11-30 — default chosen, owner to confirm** (lead): 47c's answer 2 carries D865 open into 48; no item of this plan
  builds its logging step (scope fixed), so D865 stays open through 48, and the lead brings staging's far cache current
  before the phase run (47c's lesson).

- **2026-11-30 — 48.0: defaults chosen, owner to confirm** (item agent):
  1. **"Imported only by retiring files" read as no shared piece left in one.** A staying file still imports a
     retiring one where the import serves only the retired system (a barrel line, a block-only branch, a menu entry,
     a type): 169 staying files for blocks, 82 for terrain, 77 for architecture (tests included), listed per group in
     `tools/retiring-files.json` `cuts`; the removal that deletes the group cuts those imports. The script fails on
     any other importer. A literal "none" would need the retired behaviour removed now.
  2. **Each system's phase-42 scene kind goes with its system** (`surface-cache-blocks.ts` in 48.2;
     `surface-cache-terrain.ts`, `tracer-terrain-rings.ts` in 48.3; `surface-cache-arch.ts`, `surface-rooms.ts`,
     `room-culling.ts` in 48.4), not all in 48.4: each imports its system's files.
  3. **Removal order blocks, terrain, architecture**: a later group's file that imports an earlier group's (rooms
     drawn on block layers, a terrain's blocks layers, `family-blocks-terrain.ts`: 59 files) is on the earlier cut list.
  4. **Mixed classes keep their public methods**, delegating to the moved part (`CoverView` → `LevelCover`,
     `CoverGenerator` → `LevelCoverSources`, `StoredScatter` → `stored-scatter-sources.ts`), so the moved parts'
     tests run unchanged. Left in place as cuts for 48.3: `CoverGpu`'s texel branch (its terrain source, masks and
     `updateTerrain`; only the vertex stage moved, to `cover-gpu-texels.ts`) and `StoredScatter`'s streaming.
  5. **`KIT_LIMITS` in `voxel-kit.ts` with its values written out** (8 pieces a slot, weight 1,000: the block
     limits they were tied to); the level kits read it there until 48.4.
  6. **Names**: `TERRAIN_QUERY_POINTS_MAX` → `QUERY_POINTS_MAX` (`voxel-world-query.ts`); the decal worker takes
     `worker-port.ts`'s `MeshEndpoint` for `ArchitectureEndpoint`; `BLOCK_EDGE_THICKNESS` stays with blocks (its one
     staying reader is the block-layer occluders of `see-through-occluders.ts`, a block-only branch: cut).
  7. **The decal clipper is started by the worker script itself** (the architecture worker started it). On the page,
     clipped decals still run on architecture's generator workers (`ArchitectureView`'s side jobs): 48.4 gives them
     workers of their own (`worker-port.ts`) or clips on the page. Named here, not built.
  8. **The store's chunk split**: workspace `chunk-files.ts` and `store-v4.ts` read `block-chunk-binary.ts`. H1 keeps
     the split, so 48.1 decides whether that file leaves the blocks list (it is listed) or the chunk files stay opaque
     bytes.

- **2026-11-30 — 48.1: defaults chosen, owner to confirm** (item agent):
  1. **The refusal is checked on what an op did**, not on its arguments (`commands/retired-format-check.ts`): every
     retired item an op leaves must be one the project held, unchanged and in its scene; removal passes; undo and redo
     are not checked. So a paste, a prefab, a pack command or a follow-up cannot slip one in. Props' block footprints
     no longer write cells, and splines no longer re-shape terrains (both edited retired data).
  2. **Packs and template setups leave out a command refused `retired_format`** (and any command naming what it would
     have made) and list them as `skipped`: the Basic Kit adds its dressings, plants, door and materials; the 3D starter
     makes everything but its block ground and terrain (and the terrain's material). 48.5 then takes those commands out
     of the packs. Without it the kit and the starter fail whole until 48.5.
  3. **"A deep copy in key order"** read as `canonicalJsonValue` (keys sorted): the retired values in a scene or
     content file are re-ordered at the first save (same value); the chunk files and blobs keep their bytes.
  4. **The store keeps each scene's chunk files in the form they are in**; the setting `block_chunk_storage` no longer
     converts them (it names the form only for a scene with none, which no command can make now). New projects and the
     two templates are made without it, so a new project lists no retired setting.
  5. **`block-chunk-binary.ts` stays** (48.0 default 8): the store reads and writes binary chunk files through it. It is
     off the blocks list and on the blocks cut list with its test: 48.2 moves the chunk types it reads (`BlockCell`,
     `BlockChunk`, `BlockEdge`, `CellMetaValue`) into it and rewrites its test on chunk values.
  6. **`retired-systems` is a Problems source** (beside `workspace`, `play` …; the editor's type and colour), code
     `retired_systems`. An export lists the same lines in its warnings (§10 q3); Play's build does not log them again.
  7. **A visual-script node of a retired family is accepted as stored** by graph validation already now (its data plain
     JSON, its edges unchecked), so 48.2–48.3 can drop the definitions; `checkBehaviorGraph` fails its compile naming it.
  8. **Not changed** (noted): the open-time `light-counts` upgrade still rewrites a schema-7 project's furnishing-set
     graphs (a retired kind) once; the fixture's maker no longer runs (the commands it sends are refused).
- **2026-11-30 — default chosen, owner to confirm** (lead, after 48.1): the `light-counts` step stays as it is. It is the
  existing schema 7→8 upgrade, not a new format, and H1 governs projects already at 8. When 48.4 removes the
  architecture code, the step keeps working on the graphs as plain JSON.
- **2026-11-30 — 48.2: defaults chosen, owner to confirm** (item agents):
  1. **`block-2d-3d.ts` stays**, off the blocks list: it names the gameplay blocks' 2D-to-3D notes, not block layers.
     The 2D upgrade's block step is gone (no `blockLayer:plane-cut` / `scatter-collides` notes): a 2D project's block
     layers are reported as retired, like a 3D one's.
  2. **Deleted as block parts** (moved onto the blocks list): project-model `trim-paint.ts` and `arch-room-grid.ts`
     (block wall paint and rooms on a layer's cells), workspace `prefab-footprints.ts`, editor `viewport/room-tool.ts`
     (the layer's Rooms tool; no importer was left). Cut from staying files: cell-top snapping, the terrain mode's
     From-a-block-layer panel, the Inspector's footprint buttons, rooms bound to a layer (`useRoomsBinding` keeps
     `derivePreset`), the kit editor's block types, the instance brush's block surfaces.
  3. **A save's `grid` section is written `{version: 1, layers: []}`** and a loaded save's grid is ignored (a save
     schema may still name it). `queryBlocks` and MCP's `blocks` target are removed now.
  4. **The runtime's non-block half of `grid.ts` is `RuntimeLevel`** (`level-sim.ts`: splines, terrain, scatter,
     architecture, stream, surface); it is on the terrain and architecture cut lists.
  5. **Phase 42's stack keeps its formats and shaders, fed no block layers** (lighting not changed): the surface
     scene's block input and tiles are gone, the lookup and resolve write a layer count of 0, `TRACE_CHUNK` = 16 is the
     tracer's own. The tracer, light and probe tests that read light through cells use a test-only cell grid
     (`three-adapter/src/trace-cells-fixture.ts`).
  6. **The kit preview's sample wall has plain metre UVs** (`KIT_PREVIEW_CELL` 1 m); ground cover is no longer kept
     off block regions; the kit check passes no cell size.
  7. **`setComponent` of a retired component is refused `retired_format` before its fields are read** (the block
     components have no descriptor left to read them by).
  8. **The scene-view bake's stale check no longer hashes block cells**: a bake made with a block layer reads stale.
  9. **The perf benches built on blocks**: the cache spike (a block room) archived; the tracer and relight benches on
     the test cell grid; the level bench's interior has no closed doors (they were block edges) and its classes still
     send block commands, now refused (noted for after the merge).
- **2026-11-30 — 48.3: defaults chosen, owner to confirm** (item agent):
  1. **The `scatterBuild` slice stays**: it is `StoredScatter`'s own time (the voxel large plants' sets), not terrain's;
     its copy states (`setCopyStates`, hide/show/remove in place) stay with it, unfed now that `ctx.scatter` is gone
     (its test unchanged). `STREAM_ARRIVAL_MS` went: architecture's view draws arrived chunks within its own 4 ms (48.4).
  2. **Phase 42's terrain ring section keeps its layout, fed nothing**: `TERRAIN_RING_TEXELS`, `TERRAIN_RINGS_MAX`,
     `TERRAIN_RING_BYTES` and `TERRAIN_RING_SHARE` moved to `surface-cache-atlas.ts`; the lookup and resolve write 0
     terrains, the tracer's terrain list is empty, the ring texture is one terrain's layers, a saved bake's rings are
     read with its file but not drawn; the bake's budget keeps its ring share (the pages it fits are unchanged).
  3. **Splines' made data reach the simulation through `game-host/spline-blobs.ts`** (the spline half of the deleted
     `scatter-blobs.ts`; protocol op `splineData`, `Runtime.addSplineData`): spline meshes and pieces still collide.
  4. **`family-blocks-terrain.ts` became `family-retired-blocks.ts`**: the retired block content ops stay (removing
     still passes); `editTerrain` is refused `retired_format` in validation and in the table, recording nothing.
  5. **`streaming_budget_mb` stays a known setting** (bounds written out, "read by nothing") so a project that set it
     opens and saves it; the `worldStream` memory row and its budget id went.
  6. **Terrain leaves the descriptors** (as block layers did in 48.2): no other component excludes or needs it, the
     spline's Inspector loses its terrain and scatter sections and the Road/River presets their terrain and scatter;
     the scene validator still accepts materials on a stored terrain object. The reference unlinks a retired
     component it names.
  7. **The export ships no terrain tiles, scatter blobs or overviews**; a scene's terrain component is kept as stored.
  8. **Texel-cover arithmetic left in `cover-placement.ts`** (planning, patch lists) is still exported and tested by
     nothing (its test archived): noted for after the merge.
- **2026-11-30 — 48.4: defaults chosen, owner to confirm** (item agent):
  1. **Clipped decals get workers of their own** (`three-adapter/decal-clip-workers.ts`: at most 2, each holding 2
     jobs, the view's worker script as before; the page clips when there is none). They keep no store now: the export's
     IndexedDB store went with `keepGeneratedArchitecture`, so an exported game clips its decals again each visit.
  2. **The moved-drawables list leaves room culling** for `three-adapter/scene-movers.ts` (the render graph's
     membership; a copy moved in place, a skinned or self-updating mesh): shadowed lamps still redraw their maps near
     what moved. Lights are not held to rooms (`roomSeen` is always true).
  3. **Phase 42's rooms section keeps its layout, readers and shaders, fed no rooms** (`surface-room-words.ts`; a light
     frame's `roomsAt` 0, the probe passes' rooms null); its architecture scene kind keeps its tracer input, resolve and
     lookup sections, fed nothing. The Scene view's "Rooms and portals" lighting view entry went; the switch stays in
     the report, drawing nothing.
  4. **Level kits keep H1 through the retired content ops** (`retired-block-ops.ts`: `setKit` refused, `deleteKit`
     passes and undoes); the editor no longer lists or opens kits (deleting one is over MCP).
  5. **Vertex paint on paths is a spline's only**: paint stored under an architecture path's key is kept and read by
     nothing. The build manifest and Play's snapshot no longer carry `architectureStyles`.
  6. **The trim tint warning stays** (a trim material with no colour), its old grey written out in
     `backend/material-problems.ts`; the presets' row-height warning went.
  7. **The perf benches**: the tracer run's district case and relight's `--rooms` went; the level bench's interior
     class keeps sending its outlines as plain JSON (refused; noted for after the merge).
- **2026-11-30 — 48.5: defaults chosen, owner to confirm** (item agent):
  1. **A template setup may send voxel world ops** (`createVoxelWorld`, a stroke): the pack installer runs them on the
     project's undo line through a runner only a new project's setup is given (`setupVoxels` in the admin routes), and
     the line is started afresh with the history after the setup (`UndoTimeline.forget`), so the world is no step to
     undo. A pack added to an existing project that holds one is refused `pack_invalid` before anything runs.
  2. **The starter's ground**: world `ground` (object "Ground"), grass up to y = 0 over x, z −32 … 32 m (the spawn as
     before); its materials are the world mode's own `starterGround` records (plain colours: `starter-grass` id 1
     naming `basic-meadow`, `starter-gravel` id 2 naming `basic-gravel`); no gravel is laid (the palette's second
     ground for the user to paint).
  3. **The door wears the grey material its file carries**: its mapping to `basic-trim` went with the sheet; its UVs
     stay on the sheet's rows (`source/layout.json` kept for its build). The window (used only by the level kit) and
     the sheet's three maps moved to `archive/removed-phase-48/`.
  4. **The starter's terrain material textures and its texel-cover grass** (`meadow-grass` model, colour, material,
     `grass.py`) moved to `archive/removed-phase-48/` too: the setup pack ships no file.
  5. **The template card's picture is a crop of E14's Scene view** (editor gizmos in it; the old one showed the block
     ground and the terrain). Both packs are written by their build tools: the door's GLB came out byte for byte, the
     kit's kept commands and assets unchanged.

- **2026-11-30 — 48.6: defaults chosen, owner to confirm** (item agent):
  1. **What stays on an archived page moved first**: the spline's own section (points, handles, mesh, pieces, river
     water, `ctx.splines`) to `features/voxel/splines.md`; the foliage policy (rewritten without scatter rules) to
     `features/environment.md`; the local lights' shadow rules to `features/lighting.md`; the trim sheet's row table
     already lived in `features/material-graphs.md#trim-sheets`, which the trim links now name.
  2. **`trim-sheet-spec.md` stays** as the spec for models UVed against a trim sheet; voxel kits follow their own trim
     layout (`features/voxel/kits.md`), so its slot table for generated rooms and block layers, the wall-piece and
     cell-sizing rules and the kit editor's checklist went.
  3. **`lighting.md` describes the surface cache on static models**, points voxel worlds to the light volume, and its
     "Rooms, portals and leaks" section is now "Leaks through walls" (the probes' walls); numbers measured before the
     removal are kept and say so. No lighting behaviour was changed.
  4. **The retired ops stay in the reference with a note** (`RETIRED_EDIT_OPS` always refused `retired_format`,
     `RETIRED_REMOVE_OPS` pass), listed in project-model `retired-formats.ts` beside H1's lists; the names that left
     (`REMOVED_CTX_MEMBERS`, `REMOVED_QUERY_OPS`, `REMOVED_QUERY_TARGETS`) are listed there too and feed the test.
  5. **tool-docs keeps one `retired` area** (two lines, pointing to the migration page); the old `block-layers` area's
     other text (voxel kits and dressings) is now the area `voxel-kits`.
  6. **The perf page's benches built on the retired systems** (village, level, meadow, look) keep their text with a note
     that their numbers come from before the removal; their rebuild is noted for after the merge.
  7. **The docs follow the code where they disagreed**: the editor's instance brush lands only on objects with a
     collider (not on a voxel world's ground) and an MCP stroke without `surface` places nothing; written so, noted.

- **2026-11-30 — phase review** (fresh agent; read-only, at 3939fd77 against d4413ed4; no gate run):
  **Must-fix.**
  1. **H1 hole: `createPrefab` makes new retired data** (proposed D872). `PREFAB_V4_COMPONENTS` still admits
     `blockFootprint` and `architecture` (`project-model/content-prefabs.ts:86–88`, kept at `:337`), and
     `retiredFormatEdit` walks no `content.prefabs` (`commands/retired-format-check.ts:49`). Reproduced on the
     `prefab-scenario` fixture: `createPrefab` from a box carrying either component returns ok, and the new prefab holds
     it. Problems lists no prefab, and `contentWithoutRetired` (`exporter/closure-retired.ts:66`) does not strip prefab
     parts, so a build likely ships them (not run). Fix: check prefab parts in `contentItems` and strip them in the
     closure. No test covers the paste, prefab or pack paths of the refusal, and this case got through there.
  **Should-fix.**
  2. **The editor still offers retired settings** (D873). The settings table (`content-settings.ts:169,193,197`) puts
     `block_chunk_storage` and `streaming_budget_mb` in Project Settings, where any change is refused `retired_format`,
     and `architecture_ship_meshes` too, which now changes nothing (MCP `tool-docs.ts:185` still says what it ships).
     The Saves tab offers the "Block cells" section (`SavesPanel.tsx:37`, `ctx.grid`). Unverified in a browser.
  3. **Vertex paint mode lists generated architecture as paintable** (D874): `vertex-paint-mode.tsx:33,48`,
     `vertex-paint-tool.ts:322`, and `lighting-bake-run.ts:40` hands it to the bake. Paint lands on an object nothing draws.
  4. **Leftovers and a copied map** (D875). Each is harmless today:
     - `CoverView.setArchitecture` is kept alive only by its own test (`cover-view.ts:108`, `cover-view.test.ts:86`).
     - Nothing passes `ClippedDecalStore` (`clipped-decals.ts:106,124`).
     - `tools/retiring-importers.mjs`, its test and `retiring-files.json` run over an empty set (archive them).
     - `Hierarchy.tsx:191` `data-block-layer`; `light-layers.ts:114` `blockLayer`; `see-through-preview.ts:19`
       `LEVEL_PARTS` (right in effect: a retired object is never a subject).
     - `runtime/scene-set.ts:87–88` still makes a physics world for a scene holding only a block layer.
     - Stale comments: `chunk-files.ts:6–18` (the setting converts, `queryBlocks`), `held-blobs.ts:2`,
       `clipped-decals.ts:14–24` (architecture's workers), `scene-source.ts:269`.
     - The content entry-id map is defined twice (`retired-format-check.ts:32`, `retired-problems.ts:38`). It
       belongs once in `retired-formats.ts`.
  5. **`migration.md:388–389`**: "written back as they were … nothing in the project is rewritten". 48.1 default 3
     re-sorts a retired value's keys at the first save. The value is the same but the bytes change, which is diff
     noise in Sprout's repo (D876, docs only).
  **Notes (held).**
  - **H1** otherwise holds:
    - JSON-only validation; `retiredCopy` canonicalization (graph nodes keep the node envelope, as before).
    - The store splits chunks opaquely; the fixture's 11 retired files stay byte for byte.
    - Edits are refused and removal passes; Play and export are stripped; the manifest drops `blockTypes`,
      `cellFields` and `architectureStyles`; schema 8.
    - Nothing new is stored.
  - **The fixture test** is a real proof (the fixture was made by the old engine; real backend over HTTP; hashes). Run:
    7/7.
  - **Tests and rules:**
    - No test file was deleted outside a rename: 98 `git mv` and 54 extracted files are in `archive/tests-retired-48/`.
    - No weakened assertion found in the 66 changed test files (sampled).
    - check-size, check-redefinitions, check-docs and check-boundaries are OK, and the ratchets only shrank.
    - No history comment, no `eslint-disable` and no per-project cap was added (`DECAL_CLIP_WORKERS_MAX` 2 is a device
      pool).
  - **Lighting is unchanged on model and voxel paths.** The diffs only feed rooms, rings and block or terrain sections
    empty, and the shaders and layouts are the same. `applyBlockOcclusion` only acted on meshes with a `blockAO`
    attribute, and none is made now. A bake's budget is unchanged when a scene has no terrain.
  - **Merge**: `git merge-tree --write-tree --name-only main phase-45` is clean (tree 28110014).
  **For the owner's eyes.**
  - (a) **Game saves**: the `grid` section is written as an empty diff (`runtime/save-sections.ts:48,75`). A pre-48 save
    loses its block edits the next time its slot is saved, and nothing is logged.
  - (b) **Exported games re-clip decals on every visit** now that the store is gone. Two extra workers, each loading
    the full view worker script, start at the first clip (`decal-clip-workers.ts:13`).
  - (c) **Packs skip refused commands** (`backend/packs.ts:306–327`). The editor never shows `skipped`, and a command
    that mixes a retired part with a kept one (a prop with its footprint) is dropped whole.
  - (d) Refused `retired_format` (only deleting works): moving an object holding a retired component to another scene,
    and moving a retired node in a visual script.
  - (e) A template setup forgets the new project's voxel undo line (`admin-routes.ts:70–71`), alongside the existing
    `forgetHistory`. Low risk.

- **2026-11-30 — 48.7 close fixes** (D872–D876; defaults chosen, owner to confirm):
  1. **A copy of a prefab holding a retired part is refused too**: `instantiatePrefab` and `createPrefabVariant` of
     one, and a nested copy of one inside a new prefab (followed through nesting), count as making the retired
     part again (H1: no command creates one). Renaming or deleting the stored prefab passes.
  2. **Prefab Problems lines**: one per prefab and kind, after the content kinds' lines, naming the parts' local ids
     (`Block footprints were removed with the voxel world (prefab "hut", 1 part): …`). The fixture holds no prefab,
     so its lines (picture E15) are unchanged.
  3. **`architecture_ship_meshes` is a stored setting read by nothing**: still a known key (a project holding it
     opens and saves it back; `setSettings` still takes it, as H1 names only two refused settings), not offered. A
     `retired` mark on the settings table keeps all three such keys out of the settings descriptor, so Project
     Settings and the reference drop them. Its `api.settings` node and `ctx.settings` field stay (they return the
     stored value; removing a node would break a stored script beyond H1's 43), described as retired;
     `streaming_budget_mb`'s likewise. An export still carries its value, inert.
  4. **The Saves tab offers no Block cells**; a saves setup that names `grid` keeps it.
  5. **Left as they are** (not named in the rows): `lighting-bake-run.ts:40` still hands generated architecture to
     the bake (lighting is not changed); `see-through-preview.ts`'s `LEVEL_PARTS` (right in effect);
     `encodeDecalClipMesh`/`decodeDecalClipMesh` in project-model, used now only by their test (the decal store's
     return is the owner's item (b) above).

## 9. Results

### 48.0

- **three.js release check (2026-11-30):** `npm view three` dist-tag `latest` is 0.187.0 (published 2026-10-30) and
  `gh api repos/mrdoob/three.js/releases` ends at r187, the pinned version. No newer release, so no notes to read
  against `docs/three-upgrade-checklist.md`: no hook, pixel or fix to assess. Not updated. (The checklist's
  `builder.material` row now names `cover-gpu-texels.ts`, where that hook site moved.)
- **Moves** (each name moved, none copied; the moved parts' tests changed their import path only):
  `textDigest`, `hashText64` → `shared/text-hash.ts` (owned in `check-redefinitions`); `DEG`, `detSinCos` →
  `project-model/decal-math.ts`; `KIT_LIMITS` → `voxel-kit.ts`, `KitCheckState` → `voxel-kit-check.ts`;
  `TERRAIN_LAYER_MAX` → `MATERIAL_LAYER_MAX` (`material-layers.ts`, a leaf); `WORLD_UV_PERIOD_METRES` →
  `layered-surface.ts`; `STREAMING_RADIUS_LIMITS` → `streaming-limits.ts` (read by voxel worlds); the query bound →
  `voxel-world-query.ts`; `lighting.ts` (`LIGHTMAP_CHUNK_COORD_MAX` 256) and collider limits (`heightfieldCells`
  1,024) their own bounds; `CUTAWAY_LAYER`, `CUTAWAY_MESH_KEY`, `shadowSeesCutaways` → three-adapter
  `cutaway-layer.ts`, `CUTAWAY_FADE_*` → project-model `cutaway-layer.ts`; `FACE_PLANE_AXES` →
  `surface-cache-atlas.ts`; `GzipPort` → `export-types.ts`; worker ports (`MeshEndpoint`, `MeshWorkerPort`,
  `createBrowserMeshWorker`, `meshWorkerGlobalEndpoint`) → `worker-port.ts`; the worker script's handlers behind
  the subpath `./mesh-worker-script` (was `./block-mesh-worker`; the boundary rule renamed with it).
- **Splits**: ground cover — `cover-gpu-texels.ts` (the texel vertex stage), `cover-level.ts` (terrains' and block
  layers' sources), `cover-worker-level.ts` (their masks and point sets); `cover-view.ts` and `cover-worker.ts` keep
  model and mesh cover and the voxel point sets. `stored-scatter-sources.ts` (block-layer and terrain cells). Workspace
  `terrain-spline-follows.ts` (terrains re-shaped under splines) apart from `spline-follows.ts` (the spline mesh), and
  `held-blobs.ts` (a command's blobs, published) so the spline mesh no longer goes through `terrain-edits.ts`.
  `mesh-scatter.ts` needed no split: it holds no architecture code.
- **`RETIRED_AREAS`** no longer matches `blocks.` or `spline-mesh.`; two ratchet markers changed
  (`project-model/blocks.ts`, `spline-mesh.ts`). Every other marker agrees with the explicit list.
- **The importer script** `node tools/retiring-importers.mjs` (`--list` every edge with its names, `--files` the
  lists, `--update` drops cut entries that are gone): "importers outside the retiring set and its cut lists: none.
  Retiring: blocks 74+39 tests, terrain 70+27 tests, architecture 59+23 tests. Staying files each removal cuts an
  import from: blocks 169, terrain 82, architecture 77" (124, 66 and 66 of them source). Its unit test builds a
  small git workspace: a name through a barrel, a stale cut entry, a later group's importer, dynamic and worker
  imports.
- **The lists for 48.2–48.4** (`tools/retiring-files.json` is the source; `files` are deleted, `tests` archived with
  `git mv` into `archive/tests-retired-48/`; 48.1 may move `block-chunk-binary.ts` off, §8):
  - **blocks (48.2) files (74)**: `backend/` block-problems.ts; `commands/` block-ops.ts, block-patch.ts, footprint-ops.ts, room-walls.ts, terrain-blocks-ops.ts; `editor/session/` block-brush.ts, block-footprint.ts, block-layer-edits.ts, block-mode.ts, block-overlay.ts, block-tool-state.ts, block-type-edits.ts; `editor/ui/blocks/` BlockPalette.tsx, BlockTypeEditor.tsx, BlockView.tsx, BrushColumns.tsx, BuildColumn.tsx, BuildingSections.tsx, RegionsColumn.tsx, RoomFields.tsx, RoomInspector.tsx, RoomsColumn.tsx, RulesColumn.tsx, block-column.ts, block-host.ts, block-panels.tsx; `editor/ui/editmode/` block-mode.tsx; `editor/ui/shell/` useBlockLayers.ts; `editor/viewport/` block-editor.ts, viewport-blocks.ts; `exporter/` block-chunk-data.ts; `game-host/` block-chunk-data.ts; `project-model/` block-2d-3d.ts, block-ao.ts, block-checks.ts, block-chunk-binary.ts, block-connect.ts, block-cutaway.ts, block-descriptors.ts, block-edges.ts, block-footprint.ts, block-grid.ts, block-kit-view.ts, block-kit.ts, block-layers.ts, block-lightmap.ts, block-live.ts, block-mesh.ts, block-paint-mesh.ts, block-paint.ts, block-scatter.ts, block-sculpt.ts, block-surface.ts, block-walk-settings.ts, block-walk.ts, block-wall-cut.ts, block-wall-paint.ts, terrain-blocks.ts; `runtime/` grid-chunk-colliders.ts, grid-walk.ts, grid.ts, live-blocks.ts; `three-adapter/` block-ao-lighting.ts, block-cell-uv.ts, block-chunk-mesh.ts, block-cutaway-follow.ts, block-cutaway-view.ts, block-layer-prepare.ts, block-layers.ts, block-mesh-pool.ts, block-mesh-worker.ts, surface-cache-blocks.ts; `workspace/` block-checks.ts.
  - **blocks (48.2) tests (39)**: `backend/` block-problems.test.ts; `commands/` block-ops.test.ts, footprint-ops.test.ts, terrain-blocks-ops.test.ts; `editor/session/` block-brush.test.ts, block-mode.test.ts; `project-model/` block-2d-3d.test.ts, block-ao.test.ts, block-chunk-binary.test.ts, block-connect.test.ts, block-cutaway.test.ts, block-edges.test.ts, block-kit.test.ts, block-layers.test.ts, block-lightmap.test.ts, block-live.test.ts, block-paint.test.ts, block-sculpt.test.ts, block-smooth.test.ts, block-surface.test.ts, block-uv.test.ts, block-walk.test.ts, block-wall-paint.test.ts, terrain-blocks.test.ts; `runtime/` grid-edges.test.ts, grid-walk.test.ts, grid.test.ts, live-blocks.test.ts; `three-adapter/` block-cell-uv.test.ts, block-cutaway-view.test.ts, block-layers.test.ts; `tests/integration/3d/` block-layers.test.ts; `tests/integration/m3-export/` block-chunk-data.test.ts; `tests/integration/m30-live-blocks/` live-blocks.test.ts; `tests/integration/m38-block-plane/` block-plane.test.ts; `tests/integration/pointer/` block-pick.test.ts; `tests/perf/` block-layers.test.ts, block-walk.test.ts, live-blocks.test.ts.
  - **terrain (48.3) files (70)**: `backend/` erosion-runner.ts, erosion-worker.ts; `commands/` family-blocks-terrain.ts, scatter-ops.ts, terrain-erosion-ops.ts, terrain-ops.ts, terrain-spline-ops.ts; `editor/session/` terrain-brush.ts, terrain-rules-preview.ts, terrain-tool-state.ts; `editor/ui/editmode/` terrain-mode.tsx; `editor/ui/shell/` useTerrainTools.ts; `editor/ui/terrain/` BrushModes.tsx, RulesMode.tsx, ScatterMode.tsx, SettingsMode.tsx, StackMode.tsx, TilesMode.tsx, terrain-column.ts; `editor/viewport/` terrain-editor.ts, terrain-stamp-handles.ts, terrain-tile-grid.ts; `exporter/` terrain-overview-data.ts; `game-host/` scatter-blobs.ts, terrain-tiles.ts; `project-model/` scatter-surfaces.ts, surface-query.ts, terrain-descriptor.ts, terrain-edit.ts, terrain-erosion.ts, terrain-field.ts, terrain-import.ts, terrain-layers.ts, terrain-overview.ts, terrain-rules.ts, terrain-scatter.ts, terrain-sizes.ts, terrain-splines.ts, terrain-tile.ts, terrain.ts, world-streaming-descriptor.ts, world-streaming.ts; `runtime/` scatter-copies.ts, surface.ts, terrain-blob.ts, terrain-collision.ts, world-stream.ts; `three-adapter/` cover-gpu-texels.ts, cover-level.ts, cover-worker-level.ts, stored-scatter-sources.ts, surface-cache-terrain.ts, terrain-brush-gpu.ts, terrain-grid.ts, terrain-macro.ts, terrain-material.ts, terrain-node-culling.ts, terrain-pack-worker.ts, terrain-preview.ts, terrain-quadtree.ts, terrain-texels.ts, terrain-tile-store.ts, terrain-view.ts, tracer-terrain-rings.ts, world-stream.ts; `workspace/` surface-query.ts, terrain-edits.ts, terrain-layer-reads.ts, terrain-query.ts, terrain-spline-follows.ts.
  - **terrain (48.3) tests (27)**: `commands/` scatter-ops.test.ts, terrain-layers-ops.test.ts, terrain-ops.test.ts, terrain-spline-ops.test.ts; `editor/session/` terrain-rules-preview.test.ts; `project-model/` surface-query.test.ts, terrain.test.ts, world-streaming.test.ts; `runtime/` scatter-copies.test.ts, surface.test.ts, terrain-collision.test.ts, world-stream.test.ts; `three-adapter/` terrain-material.test.ts, terrain-node-culling.test.ts, terrain-quadtree.test.ts, terrain-stream.test.ts, terrain-texels.test.ts, tracer-terrain-rings.test.ts, world-stream.test.ts; `workspace/` terrain-edits.test.ts; `tests/integration/m30-terrain/` terrain-collision.test.ts, terrain-http.test.ts, terrain-preview.test.ts; `tests/perf/` surface-query.test.ts, terrain-blocks.test.ts, terrain-layers.test.ts, terrain.test.ts.
  - **architecture (48.4) files (59)**: `backend/` kit-check.ts, kit-problems.ts; `commands/` kit-ops.ts; `editor/session/` building-interiors.ts, kit-edits.ts, room-draw.ts; `editor/ui/architecture/` PresetSliders.tsx, PresetSwap.tsx, RoomsObjectSection.tsx, preset-choices.ts, useRoomsBinding.ts; `editor/ui/kit/` KitDocument.tsx, KitPanels.tsx, TrimChecker.tsx, kit-drop.ts, useKitEditor.ts; `editor/ui/preview/` KitPiecePreview.tsx; `editor/ui/project/` KitSummary.tsx; `editor/viewport/` preview-kit.ts, room-tool.ts; `exporter/` architecture-meshes.ts; `game-host/` architecture-store.ts; `project-model/` arch-blob.ts, arch-building-plan.ts, arch-buildings.ts, arch-fill.ts, arch-floor-plan.ts, arch-furnish.ts, arch-generate.ts, arch-groups.ts, arch-lights.ts, arch-math.ts, arch-mesh.ts, arch-opening.ts, arch-path.ts, arch-plan-kinds.ts, arch-portals.ts, arch-roof.ts, arch-room-grid.ts, arch-rooms.ts, arch-style-kinds.ts, arch-style-rows.ts, arch-style-starters.ts, arch-style.ts, arch-sweep.ts, architecture-descriptor.ts, architecture.ts, kit-checks.ts, kits.ts, trim-paint.ts; `runtime/` architecture.ts; `three-adapter/` architecture-adapter.ts, architecture-view.ts, architecture-worker.ts, room-culling.ts, surface-cache-arch.ts, surface-rooms.ts; `tests/` arch-plan-fixtures.ts, arch-test-style.ts.
  - **architecture (48.4) tests (23)**: `backend/` kit-check.test.ts; `commands/` kit-ops.test.ts; `editor/session/` building-interiors.test.ts, kit-edits.test.ts, room-draw.test.ts; `editor/ui/architecture/` preset-choices.test.ts; `project-model/` arch-rooms.test.ts, architecture-pieces.test.ts, kit-checks.test.ts, kits.test.ts, trim-paint.test.ts; `runtime/` architecture.test.ts; `three-adapter/` architecture-view.test.ts, room-culling.test.ts, surface-rooms.test.ts; `tests/` architecture-buildings.test.ts, architecture-floor-plans.test.ts, architecture-incremental.test.ts, architecture-portals.test.ts, architecture-rooms.test.ts, architecture-styles.test.ts, architecture.test.ts; `tests/perf/` architecture.test.ts.
- **Check**: `tools/gate.sh check` at 29aa9fa6 GREEN in 320 s (build 27 s, lint 18 s, unit 1,026 files 244 s, boot 5
  passed 30 s). `npm run build`, `npm run lint`, `node tools/check-docs.mjs` and the generators by hand before it.
- Nothing stored beyond H1; no D-row opened or closed; no picture.

### 48.1

- **The fixture** `tests/fixtures/retired-systems/` (project `retired-0001`, 17 files, 124 KB), made over HTTP by the
  commands of the engine at 576f4e00 (`tests/fixtures/retired-systems-make.ts`, run by its own vitest config; kept
  to be read): scene-main holds a block layer of 3 chunks in JSON files, a box with a block footprint, a 17-sample
  terrain with 2 tile blobs, a sweep of generated architecture and a spline with `terrain` and `scatter`; scene-two
  (written after `block_chunk_storage` 1) a block layer of 2 binary chunks; content holds 2 block types, a cell
  field, a stamp, a level kit, one graph of each architecture kind, a visual script with `api.grid.columnTop`, and
  both retired settings.
- **The fixture test** `tests/integration/retired-systems/retired-systems.test.ts` (7 tests, about 4 s): it opens
  (both chunk forms read); Problems lists 16 `retired-systems` lines (each scene and kind naming its objects, each
  content kind naming its entries, all ≤ 256 characters, each naming the voxel chapter and that the data is kept); an
  edit in each scene, a content edit and a spline edit leave all 11 retired files' hashes and every retired value as
  they were; 11 creating or changing ops are refused `retired_format`, and three removals pass and withdraw their
  lines; deleting scene-two's block layer withdraws its line and its chunk files; the export and Play's build
  (snapshot, content, every artifact) hold none of it, and the export's warnings list it; the visual script's compile
  fails with a diagnostic on node `top`. **48.2–48.4 run it before each removal commit; it must stay green.**
- **H1 where it lives**: project-model `retired-formats.ts` (the names, the JSON check, the copy) and
  `retired-problems.ts` (the lines); `scene-v3.ts`, `content.ts`, `content-prefabs.ts`, `graph.ts` validate and
  canonicalize them as stored; `project-v4.ts` composes nothing of them; `behavior-graph.ts` fails a retired node's
  compile; the store splits `blocks` keeping every entry key; exporter `closure-retired.ts` gives Play and the export
  views without them (the manifest no longer writes `blockTypes`, `cellFields`, `architectureStyles`); backend
  `retired-systems-problems.ts`. What it would do with the feature off: the fixture test's hash, refusal, build and
  problems checks each fail (the refusal list was red before the check existed: the ops were accepted).
- **Tests archived** with `git mv` into `archive/tests-retired-48/` (paths kept; taken off `tools/retiring-files.json`'s
  test lists): blocks — `commands/` block-ops, footprint-ops, `project-model/` block-layers; terrain — `commands/`
  scatter-ops, terrain-ops, `tests/integration/m30-terrain/` terrain-http; architecture — `commands/` kit-ops. Two
  cases of staying files moved into archive files beside them: v4-limits' block-layer cases
  (`packages/workspace/tests/v4-limits-block-layers.test.ts`) and prefab-commands' footprint case
  (`tests/integration/m39c-linked-prefabs/prefab-commands-footprints.test.ts`).
- **Tests rewritten** (each proves what stays): workspace `chunk-files` (on the fixture: both forms kept, codec round
  trip, a damaged file refused), `vertex-paint` and backend `export` (path paint on a spline, not a wall),
  `catalogue` (a retired node's compile fails naming it), `descriptors` (retired descriptors against their own
  validators while they exist), `inspector-fields`, `see-through-settings`, `material-instance-ops`, `prefab-runtime`
  (no live block), `packs` and `templates` (the skipped commands), `format-upgrade` (furnishing sets written as
  files), `api-surface` (the new code), `count-caps-http` (makes no block type or stamp).
- **Check**: `tools/gate.sh check` RED in 288 s (build, lint, boot 5 green; unit 3 files: the new-project corpus and
  create-scan still held `block_chunk_storage`, count-caps made a block type and a stamp); fixed (the corpus
  `fixtures/commands/envelope/valid/demo-0001-rev0/content.json` without the setting, count-caps makes neither), then
  `check --failed` GREEN in 46 s. The generators, build, lint and check-docs by hand before it.
- Nothing stored beyond H1; no D-row opened or closed; no picture.

### 48.2

- **Removed**: 76 source files, 23,165 lines (the blocks list of §9 48.0 less `block-2d-3d.ts`, plus `trim-paint.ts`,
  `arch-room-grid.ts`, `prefab-footprints.ts`, `room-tool.ts`); with them `ctx.grid` and its nodes, live blocks, the
  block walk and meshing worker, the block mode and panels, block problems, block chunks in Play and exports (the
  build manifest's `blockTypes`, `cellFields`), `MESH_APPLY_BUDGET_MS`, `BLOCK_LIMITS`, `SCULPT_LIMITS`, their limits
  rows, the size ratchet's `BlockEditor`, `applyBlockEdits`, `RuntimeGrid`, `BlockLayerView` entries and 8
  redefinition entries. New staying files: `runtime/level-sim.ts`, `commands/retired-block-ops.ts`,
  `editor/ui/architecture/PresetPick.tsx`, `three-adapter/trace-cells-fixture.ts` (test-only).
  `tools/retiring-files.json`: the blocks group and its cuts go; `retiring-importers.mjs` OK.
- **Archived whole** (`git mv`, paths kept under `archive/tests-retired-48/`, 41): the blocks list's tests (backend
  block-problems; commands terrain-blocks-ops; editor block-brush, block-mode; project-model block-ao, -connect,
  -cutaway, -edges, -kit, -lightmap, -live, -paint, -sculpt, -smooth, -surface, -uv, -walk, -wall-paint,
  terrain-blocks, trim-paint; runtime grid-edges, grid-walk, grid, live-blocks; three-adapter block-cell-uv,
  block-cutaway-view, block-layers; tests/integration 3d/block-layers, m3-export/block-chunk-data,
  m30-live-blocks, m38-block-plane, pointer/block-pick; tests/perf block-layers, block-walk, live-blocks), and
  `tests/perf/terrain-blocks`, `tests/integration/m25-terrain/sloped-terrain` (a block lane and `ctx.grid.surface`),
  `tests/integration/3d/suspended-bodies` (its streamed ground was a block floor), `tools/perf/cache-spike-{run,page,wgsl}`.
- **Cases extracted** into `<name>-block-layers.test.ts` beside the archived path (35 files): backend kit-check;
  commands terrain-spline-ops; editor room-draw; project-model architecture-pieces, descriptors, instance-brush,
  paint-brush, play-checks, surface-query, surface-rules, terrain; runtime architecture (`architecture-grid`),
  scatter-copies, surface, world-stream; three-adapter cover-placement, cover-view, dither-fade, material-swaps
  (`-block-types`), probe-bricks, room-culling, see-through, surface-cache, surface-relight, surface-rooms,
  world-stream; tests architecture-buildings, architecture-rooms, decal-clip, integration co-op, run-state; perf
  architecture, level, scatter, surface-query.
- **Rewritten** (each proves what stays): `block-chunk-binary` (on chunk values), `kit-edits` (no block types),
  three-adapter tracer, surface-light, tracer-terrain-rings, surface-rooms, probe-bricks (on the test cell grid),
  stored-scatter (on voxel cells); m39c `migration` (the run spawns the enemy only), `project-saves` (the grid section
  written empty, a v1 save's grid ignored), `architecture-incremental` (no wall paint), `decal-clip`,
  `architecture-floor-plans`, `upgrade-planes` (no block notes), `descriptors`, manifest-v2/-v5, `script-fields`
  (re-pinned), `op-table` (`editBlocks` always refused, records nothing), `editor-op-reach` (the block setters
  API-only), `catalogue`, backend `docs`, `three-hooks`, mcp `onboarding`; perf `run-start` on plain box meshes.
- **New test** `tests/integration/m15-inspector/no-block-layer.test.ts` (2): the real registry's add list and create
  entries, and the GameObject and Component menus, offer no block item; with a Block layer entry put back in the
  GameObject menu it fails.
- **Fixture test** 7/7, the same answers (after `setComponent` refused a retired component before reading its fields).
- **Check**: by hand the generators, build, lint, check-docs; `tools/gate.sh check` RED in 289 s (build, lint, boot 5
  green; unit 28 files, all from the removal, plus the fixture generator's stale new-project settings left by 48.1);
  fixed, rewritten or archived as above, then `check --failed` GREEN in 45 s (26 files).
- Nothing stored beyond H1; no D-row opened or closed (none open was only about block layers); no picture.
- **Noted for after the merge**: the perf level bench's classes build block layers and send block commands (refused
  now): they need a voxel rewrite; the manual's block-layer pages and mentions wait for 48.6.

### 48.3

- **Removed**: the terrain list of §9 48.0 (70 source files, 16,123 lines) and `three-adapter/level-views.ts` (terrains
  only); with them `ctx.surface`, `ctx.scatter`, `PhysicsHit.scatter`, the `terrain` and `surface` query ops and MCP
  targets, the terrain mode, tools and GameObject → Terrain, erosion and its worker (and its build entry), world
  streaming (`streaming` readers, the page and simulation streams, the `worldStream` memory row), terrain collision,
  texel cover (the `CoverGpu` texel branch, masks, `CoverView`/`CoverGenerator` level parts), stored scatter's terrain
  sources, blob reading and streaming, the export's terrain tiles, scatter blobs and overviews, `STREAM_ARRIVAL_MS`,
  `TerrainView` and two `contentOps`-size entries from the ratchets, 10 redefinition entries. New staying files:
  `game-host/spline-blobs.ts`, `commands/family-retired-blocks.ts` (renamed). `tools/retiring-files.json`: the terrain
  group and its cuts go; `retiring-importers.mjs` OK.
- **Archived whole** (`git mv`, paths kept under `archive/tests-retired-48/`, 26): the terrain list's 23 tests
  (commands terrain-layers-ops, terrain-spline-ops; editor terrain-rules-preview; project-model surface-query,
  terrain, world-streaming; runtime scatter-copies, surface, terrain-collision, world-stream; three-adapter
  terrain-material, -node-culling, -quadtree, terrain-stream, terrain-texels, tracer-terrain-rings, world-stream;
  workspace terrain-edits; tests/integration m30-terrain terrain-collision, terrain-preview; perf surface-query,
  terrain-layers, terrain), three-adapter `cover-placement` (texel cover on a terrain tile) and `root-colour`
  (the ground's albedo in a terrain cover draw), perf `scatter` (terrain scatter bakes).
- **Cases extracted** into `<name>-terrain.test.ts` beside the archived path (8): project-model surface-rules (the
  rules bake on tiles); three-adapter stored-scatter (a terrain's tile blobs), surface-cache (terrain rings),
  probe-bricks (terrain bricks round the eye), root-colour (the base blend), tracer (`tracer: terrain`); editor
  frame-view (a terrain stamp's box); perf splines (the road's terrain re-bake).
- **Rewritten** (each proves what stays): surface-cache (every kind but terrain: addressing, the GPU resolve, the
  drawn pixel, texel points), lit-texture-units (no terrain mesh), stored-scatter, voxel-plants-draw, voxel-cover,
  cover-view, architecture-view (no `read`, `tile`, `arrival` deps), frame-view (`unionBoxes` without ground),
  descriptors (terrain undescribed), quality-levels and page-memory (no `worldStream`), op-table (`editTerrain`
  always refused), editor-op-reach (`editTerrain` API-only), catalogue (no `scatter.changed` skip), perf run-start
  (16 heightfields built directly), perf splines (the spline mesh case only).
- **New check**: `no-block-layer.test.ts` now also asserts the GameObject menu offers no Terrain (red with the entry
  put back).
- **Fixture test** 7/7, the same answers; spline, spline-mesh, spline-voxels, runtime splines, stored-scatter and
  voxel-plants-draw tests pass (stored-scatter's cases unchanged but for its terrain case and the `read` dep).
- **Check**: by hand the generators, build, lint, check-docs; `tools/gate.sh check` RED in 278 s (build, lint, boot 5
  green; unit 8 files from the removal: the menu test, op reach, op table, catalogue, descriptors, memory tables,
  manual links after the reference re-split); fixed, then `check --failed` RED in 39 s (3: the spline presets still
  carried terrain, two memory sums); fixed, and the 8 files pass run directly (560 tests). The check call slipped to
  the background once (tool timeout not raised); it was waited for, not run twice.
- Nothing stored beyond H1; no D-row closed (D233, D244, D262 name terrain beside other subjects); no picture.
- **Noted for after the merge**: `cover-placement.ts`'s texel-cover planning is unused; the manual's terrain guide
  (`guides/terrain.md`) and streaming pages wait for 48.6; perf `relight-run`'s door case lost its terrain.

### 48.4

- **Removed**: the architecture list of §9 48.0 (55 files left after 48.2 took `trim-paint.ts`, `arch-room-grid.ts` and
  `room-tool.ts`) and `runtime/level-sim.ts` (`RuntimeLevel`; the runtime and its hosts hold `RuntimeSplines`): the
  generator, styles, presets, rooms, buildings, furnishing, portals, the four graph kinds' code (unregistered; their
  graphs kept as stored by H1), the room and building tools, the Inspector's architecture section and preset sliders,
  `keepGeneratedArchitecture` and its store, level kits' editor, document kind, summary, kit check route and problems,
  the architecture part of `model-bricks.ts` and the content closure (scene derivations, shipped meshes, styles),
  the build manifest's and snapshot's `architectureStyles`, room culling, the door read-ahead, the tracer's
  `traceArchitectureOf`, the cache host's architecture tiles and chart units, `architectureMarks`, MCP's
  architecture and kit docs (a retired note), about 24,000 lines. New staying files: `decal-clip-workers.ts`,
  `scene-movers.ts`, `surface-room-words.ts` (§8 48.4). `tools/retiring-files.json` holds no group;
  `retiring-importers.mjs` OK with nothing left. Ratchets shrank (4 size entries, 4 redefinition entries).
- **Archived whole** (`git mv`, paths kept under `archive/tests-retired-48/`, 24): the architecture list's 21 tests
  (backend kit-check; editor building-interiors, kit-edits, room-draw, preset-choices; project-model arch-rooms,
  architecture-pieces, kit-checks, kits; runtime architecture; three-adapter architecture-view, room-culling,
  surface-rooms; tests/ architecture, -buildings, -floor-plans, -incremental, -portals, -rooms, -styles; perf
  architecture), the helpers `tests/arch-plan-fixtures.ts`, `tests/arch-test-style.ts`, and perf `level-walls`.
- **Cases extracted** beside the archived path (9 files): project-model vertex-paint (architecture paths),
  mesh-scatter (generated floors); three-adapter surface-cache (a drawn pixel on architecture), tracer (the
  architecture describe); backend packs (the pack's trim and kit piece checks, its models read through the kit
  checks), material-problems (preset rows); editor vertex-paint-brush (an outline's path target); tests/
  decal-clip (wall corner and crown moulding cases); perf level (the interior class).
- **Rewritten** (each proves what stays): surface-cache (models only), descriptors (architecture undescribed, no kit
  block), manifest-v2/-v5 (no `architectureStyles`), script-fields (re-pinned for the same version), mesh-scatter,
  closure-materials (no styles), packs (the HTTP add), helper-goldens (no architecture copy), decal-clip cost (no wall
  row), editor-op-reach (`setKit`/`deleteKit` API-only), backend docs (the re-split type page). Probe-bricks: only
  `place`'s dropped rooms argument. The light, probe, relight, tracer and voxel-kit tests otherwise unchanged.
- **New check**: `no-block-layer.test.ts` also asserts no menu entry, add-component or create entry names a room, a
  building, architecture or a kit (red with "Rooms and portals" put back).
- **Fixture test** 7/7, the same answers, before the removal commit and after the fixes.
- **Check**: by hand the generators (the four architecture graph pages go), build, lint, check-docs; `tools/gate.sh
  check` RED in 268 s (build, lint, boot 5 green; unit 6 files: decal-clip, editor-op-reach, helper-goldens, manual
  links after the reference re-split, backend docs, material-problems); fixed or extracted, `check --failed` GREEN in
  37 s.
- D205 and D242 closed as superseded; nothing stored beyond H1; no picture.
- **Noted for after the merge**: the level bench's interior class (architecture outlines, refused); the export ships
  its view worker only for block or terrain data (clipped decals clip on the page otherwise); `CoverView.setArchitecture`
  is fed nothing; the manual's architecture, interiors, kit editor and trim-room pages wait for 48.6.

### 48.5

- **The 3D starter** (`templates/starter-3d`): its setup (written by `tools/build-template.mts`, rewritten) is six
  commands: the scene's look, the grass and gravel materials, `createVoxelWorld` (flat, 64 m square), the "Ground"
  object streaming it, the follow camera; the light and the player stay in the template's scene. No block layer,
  terrain, terrain material or file left in it; `template.json`'s line says what it is. Code: `packs.ts` runs a
  setup's voxel world ops through the runner the admin routes hand it (`backend.ts`: the structure commands' voxel
  route), `UndoTimeline.forget` after the setup (§8 48.5 1).
- **The Basic Kit** (`packs/basic-kit`, written by its tool, the retired half cut out of it): 13 files, 9 commands
  (the cover's and the large plants' materials, Meadow, Shore, Gravel, Woodland), 656 KB; the door kept. Gone: 7 block
  types, the level kit, 6 presets, `basic-trim`; its maps and the window moved to `archive/removed-phase-48/` with the
  starter's 9 ground maps, its grass model and colour and `grass.py` (README there). `starterGround` reads only the
  kit's dressing ids (`basic-meadow`, `basic-shore`, `basic-gravel`), all kept; E9's yard adds the kit and names
  Meadow and Gravel: unchanged.
- **Tests** (none archived): `templates.test` rewritten for the starter: the project opens with Problems empty (no
  `retired-systems` line), no kit, block type, preset, trim, terrain material; its two voxel materials name Meadow and
  Gravel; `queryVoxels` reads grass at height 0 at the square's middle and corners and nothing past its edge; undo
  answers `history_empty` and the world stays (red with the line not forgotten: the undo takes the world). `packs.test`:
  the kit adds with no `skipped` and only materials and dressings; an older pack with a block type, a kit and a preset
  still adds without them, each listed (48.1's skip); a pack with `createVoxelWorld` added to a project is refused
  before anything runs. `image-thumbnail.test` reads the kit's rock map (the trim map moved). Picture list bound 42.
- **Fixture test** 7/7. Build, lint, check-docs green; the touched unit files green; no check (48.6's, §7).
- **Pictures** (`~/.cache/thirdlight-phase48/work/48.5/pictures/`, E14 on its own; `…/pictures-e9/`, E9 alone):
  - E14 — A new project from the 3D starter. Sees: the editor on a project made from the starter; the Hierarchy holds
    Main camera, Player (selected), Spawn, Sun, Sky fill, Ground, Follow camera; the Scene view looks down over the
    player at a flat green square densely covered with grass clumps and scattered white flowers, its far corner a
    straight edge against a pale sky; two camera icons left of the player's gizmo; the Project window lists the kit's
    eight models (bush, door, flowers, grass, pebbles, reeds, rock, tree); no Problems badge (the facts: none, no
    console error, cover 30,351 points of 2 species). Wrong: the character is hardly seen under its gizmo from this
    far back; past the square's edge there is only sky (the square is all the ground there is). Sure: medium (the
    character too small to judge; the pale area read as sky past the edge).
  - E9 — The Dressing card beside a meadow, beside 47c's: the Scene view the same (grass, flowers, the lane's gravel,
    the card on Meadow with its first species open at 7 /m²); taken alone, so the Hierarchy lacks E7/E8's Hill view
    and Hollows view, one material tile instead of two and no Problems badge (47c: 1). The kit's add answered 29
    items; the card's density, clear and re-pick and the Rules rail read as before. Wrong: nothing seen. Sure: high.
- Nothing stored beyond H1; no D-row opened or closed. The manual's first-project line and MCP's `addPack` text say
  what the kit and the starter are now (48.6 does the rest of the manual).
- **Noted for after the merge**: the starter's card picture from Play rather than the Scene view; an edge to the
  starter's square (the player can walk off it); the perf benches `meadow-run` (its grass archived) and `pipe` (laid
  out on the old block ground); a voxel world op in a pack added to an existing project (one undo step with it).

### 48.6

- **Manual pages archived** with `git mv` into `archive/manual-retired-48/docs/manual/` (paths kept, a README there):
  features `blocks.md`, `terrain.md`, `architecture.md`, `streaming.md`; guides `block-editor.md`, `block-layers.md`,
  `generated-architecture.md`, `interiors.md`, `kit-editor.md`, `terrain.md`, `meadow.md`, `trim-sheets.md`; concepts
  `kits-blocks-and-rooms.md`. What stayed moved first (§8 48.6 1); every link repointed (the manual links test and
  check-docs green).
- **`features/migration.md`** "Retired level systems" (anchor `retired-level-systems`, which the voxel chapter, the
  tool texts and the reference link): no converters; what a project rebuilds and with what (block layers and their
  content, heightfield terrain, generated architecture and its four graph kinds, level kits, `ctx.grid` /
  `ctx.surface` / `ctx.scatter` and the three node families, the query targets, splines' `terrain` and `scatter`, the
  two settings); the Problems lines quoted as `retired-problems.ts` writes them for the fixture (seven lines, the
  other kinds' wording after them); the data kept and saved back unchanged, edits refused `retired_format` (the ops
  named), removal allowed, Play and exports without them, a visual script's compile. The old "beside block layers"
  section and its converter promise are gone; the 2D upgrade's block rows went.
- **Other pages edited** (about 50): lighting (both), level-editors, which-tool, occlusion, streaming-and-budgets,
  projects (the starter), brushes, trim-sheet-spec (§8 48.6 2), material-graphs (both), decals (both), vertex-paint
  (both), instance-sets (both), performance (both), tuning, editor, assets, scripting (`ctx.surface` section now
  points to `ctx.voxels.surfaceAt`), physics, rendering, scenes-and-cameras, input, saves, play-tools, environment,
  the concepts pages, prefabs, export, limits, height-in-alpha, switching-to-a-plane (its floor on the starter's
  voxel ground), the voxel chapter's index, creating, limits, splines, streaming, dressing, and both indexes. The
  first-project line was 48.5's.
- **MCP**: `tool-docs.ts`'s areas `terrain`, `architecture` and `block-layers` became one area `retired` (two lines,
  pointing to `features/migration#retired-level-systems`); the voxel kits and dressings text of the old block-layers
  area is the area `voxel-kits`; the `blocks`, `terrain` and `surface` query targets' text, the instance brush's
  "onto block layers", decals', light layers' and prefabs' retired kinds went; `tl_docs` and `tl_command` examples
  are `features/voxel/index`, `features/voxel/world-editor#sculpt`, `op.editVoxels`. `tools.ts`: the `tl_docs` topic
  examples and a texture example.
- **The reference** regenerated (`node tools/gen-reference.mjs`): the retired ops carry a note (§8 48.6 4), the
  `tool.tl_command.*` topics follow the areas, and four descriptor texts no longer name removed systems (the spline's
  tooltip, vertex paint's `paths`, the material graph's Vertex colour and Layer weights). The four graph pages went in
  48.4. `gen-behavior-api` and `gen-behavior-graph-api` changed nothing.
- **Also**: `skills/thirdlight` (traps: the 2D block levels section and the terrain, block and architecture traps out,
  one retired-systems trap in; SKILL: level geometry is a voxel world); `voxel-engine.md` (row 6's texel cover, row
  7's slices, the edit-mode shell's modes: prefab, structure, world, vertex paint, decal; `block-walk.ts` gone);
  plan 45 §5c's `ctx.grid` wrapper struck through as superseded. AGENTS.md names no removed system as present:
  unchanged.
- **AGENTS.md after the merge** (48.8 switches this in for the first bullet of "Where the project stands"; not
  switched now):

  > - Work happens on `main`. The voxel branch `phase-45` was merged at 48.8 and is production
  >   (`thirdlight.service` runs the main checkout's `dist/`). Levels are built as voxel worlds only: block layers,
  >   heightfield terrain, generated architecture and level kits were removed in phase 48, with no converter; a project
  >   that holds them opens, keeps their data unchanged and lists them in Problems (`retired-systems`), and is
  >   rebuilt by hand (`docs/manual/features/migration.md`, "Retired level systems").

- **The test** `tools/retired-names.test.mjs` (4 tests): with the names from `retired-formats.ts`, no `tl_docs`
  topic of the reference's index names a removed component, content kind, graph kind, node family, `ctx` member or
  read op; no MCP tool text or input schema reaches `ctx.grid` / `ctx.surface` / `ctx.scatter`, a removed query
  target or read op, or a removed component's, content kind's or graph kind's topic; no manual link reaches such a
  name or lands on an archived page. With the feature broken: the old tool texts (`target="blocks"`, `ctx.surface`)
  fail the third, a link to `../features/blocks.md` or `#ctx-grid` the fourth, a `component.blockLayer` topic the
  second. **Rewritten**: backend `docs.test` and mcp-adapter `onboarding.test` (their examples `op.editBlocks`,
  `tool.tl_command.terrain`, `guides/terrain` moved to `op.editVoxels`, `tool.tl_command.voxel-worlds`, the voxel
  chapter; the retired area is read for `retired_format` and the migration topic). None archived. The manual chapter
  test (47c.8) green.
- **Check for 48.5 + 48.6**: the generators, `npm run build`, `npm run lint` and `node tools/check-docs.mjs` by hand,
  then `tools/gate.sh check` GREEN in 266 s at f5d06fdf (build 24 s, lint 8 s, unit 945 files 208 s, boot 5 in 26 s).
  **Fixture test** 7/7.
- **Picture E15** (`~/.cache/thirdlight-phase48/work/48.6/pictures/E15-retired.png`, taken alone; the list holds 43):
  a project holding the removed level systems. Sees: the editor open on `retired-0001`; the Hierarchy holds Main
  camera, Sun, Ambient, Ground blocks, Hut (a box), Hills, Walls, Road; the Scene view shows only the grid, three
  object icons (a camera, a light and one more at the far edge) and a grey box (the Hut), nothing of the block
  ground, the terrain or the walls; the Problems tab is open with the badge 16, five lines in view, each tagged `retired-systems`: the visual
  script with nodes of block layers (`grid-reader`), the two settings (`block_chunk_storage`, `streaming_budget_mb`),
  the furnishing-set, room-program and architecture-preset graphs, each saying the data is kept and naming
  `tl_docs "features/voxel/index"`; the status bar connected, saved, revision 26. Facts: 16 `retired-systems` lines
  from the backend, no console error. Wrong: nothing seen; the tab lists newest first, so the block layer's and the
  terrain's lines are below the fold. Sure: high.
- Nothing stored beyond H1 (the new lists are names in code, not data). No D-row opened or closed: none open is
  wholly about the manual of the removed systems (D244's terrain part went with terrain; its sort-order and WGSL
  parts stay).
- **Unverified**: `?scatter=off` hiding the large plants (read from the page's code, not seen).
- **Noted for after the merge** (`roadmap.md`): the instance brush onto a voxel world's ground; the setting
  `architecture_ship_meshes`, its `api.settings` node and `architectureShipsMeshesOf` still there, read by nothing;
  the perf classes on the retired systems rebuilt on voxels; type doc comments still naming block layers or terrain
  (`ScatterRule`'s conditions, lightmap chunk entries); the editor's "Height-blended layers (painted terrain)" label;
  `body-suspension.ts`'s comment naming `SimWorldStream`.

### 48.7 close fixes

- **Commits**: 9b170bc5 (D872), 7bc398c7 (D873), 0e1ece6d (D874), eb26cad1 and e9c69706 (D875), 06bf9b8d (D876).
- **D872**: `retired-format-check.ts` reads prefab parts, placed copies and variants; `retired-problems.ts` lists a
  stored prefab per prefab and kind; `closure-retired.ts` strips prefab parts for Play and exports.
  `tests/integration/retired-systems/retired-prefabs.test.ts` (real backend over HTTP, a copy of the fixture given a
  prefab file written by hand as the old engine wrote one: a box part with a footprint and a child with generated
  architecture; the fixture itself unchanged): the stored prefab is kept and listed; `createPrefab` from the Hut and
  from the Walls, `instantiatePrefab`, `createPrefabVariant`, `pasteEntities` with a footprint and `updatePrefab`
  re-captured from the Hut are refused `retired_format`; a pack's `createPrefab` from the Hut is skipped and listed;
  an export ships the prefab without its retired parts. With the fix taken out all 4 cases fail.
- **D873**: `SettingsKeySpec.retired`; descriptors.test.ts gains a case (the three keys marked, no settings descriptor
  field names one, a project holding them validates); the probe skips the retired keys. Generators rerun
  (reference, typings, graph API).
- **D874**: `vertex-paint-mode.test.ts` (models, instance sets, splines yes; generated architecture no).
- **D875**: archived with `git mv`: `tools/retiring-importers.mjs`, `tools/retiring-files.json` →
  `archive/tools-retired-48/`, `tools/retiring-importers.test.mjs` → `archive/tests-retired-48/tools/`. Cases
  extracted: `archive/tests-retired-48/packages/three-adapter/src/cover-view-architecture.test.ts` (the floors half
  of cover-view.test.ts's mesh case) and `clipped-decals-store.test.ts` (the store's second-visit case). Rewritten:
  light-layers.test.ts (a model's layers read; a block layer's not).
- **Fixture test** 7/7; the new prefab file 4/4. `npm run build`, `npm run lint`, `node tools/check-docs.mjs` green.
- **Check**: `tools/gate.sh check` red in 264 s (light-layers.test.ts asserted the removed block-layer read),
  fixed, `--failed` green in 34 s. Boot check 5/5.
- **Pictures**: none changed (no Problems line of the fixture changes; E15 stands).

### 48.7 the phase run, the read, the page

- **Before the run**: staging's town far cache was 8 revisions behind (built at 607, world at 615: D865's kind); the far
  route rebuilt it whole in about 24 minutes (no edit made by the lead), then staging stopped.
- **The phase run** at 03ee890a (`gate-phase-20261130-113934`): build 23 s, lint 88 s, units 972 files green (458 s),
  boot 5 of 5, perf report, pictures 42 of 43 settled in 1,589 s: **RED** on E6 (Play with the Profiler on the town):
  "did not settle: the light volume settling (settled false, 332 stale, 136 waiting)". 2,390 s, memory peak 10.6 GB.
  Cause read without a rerun: the light volume's settle on the fixed cameras is as 47c's (day 3.2/4.7/12.1 s against
  3.2/5.4/12.0; lamps 12.8/4.5/5.7 against 13.2/4.5/5.6); E6's camera flies (the Perf far camera's behaviour) and in 47c
  E6 settled after 87.4 s of its 120; this run's host was slower (load 10.7 against 8.0 at the perf start; E5's page
  33.9 s against 19.9 s). No change of 48 touches the light volume (the review's Q5). **Default chosen, owner to
  confirm**: the run stands RED as recorded and is not run again; E6's wait under a moving camera is noted for after
  the merge (acceptance question 1).
- **The read** (fresh agent, `read.md` in the pack): 43 opened beside 47c's; 40 as before; E6 not settled (the town drawn
  whole from further along the flight); E10, E13: the Project list 13 items, not 17 (the trimmed Basic Kit: expected);
  E1, E2, E7 show no menu open, so no change seen; E14 (new): the grass square, the player hidden under its gizmo, no
  flower heads made out; E15 (new): 16 retired-systems lines, only the Hut box drawn, the Hierarchy header's selects cut
  (D877). The town's Problems count 3 → 4: its stored `block_chunk_storage` setting is now reported (read from staging's
  problems route: expected under H1).
- **Rows**: D877 opened; D205, D242, D872–D876 moved to `audit-closed.md`. Open from 47c: D864, D865, D866, D870, D871.
- **The page**: `archive/briefs/acceptance-48.md` (five questions), published with the pack (48 and 47c on the page;
  47p's section dropped, `acceptance-47p.md` archived).

### 48.8 the merge and deploy

- **The owner's word** (2026-11-30): "I think we are ready to merge"; E6 to the performance list (row 49).
- **The copy**: `~/thirdlight` (287 MB on disk) copied to `~/backups/thirdlight-pre-48-20261130` (286 MB; `diff -rq`
  clean). The game repos were not copied or touched by hand; no session or connection was working in them before the
  restart.
- **The merge**: `phase-45` (1394fba4) into `main` (a9ef030f), no fast-forward: b66473da; main's three commits kept (the
  reference images in `examples/`). `compose.mts` (untracked, not ours) left alone. The branch is kept; its worktree
  is left as it is.
- **The build**: `NODE_ENV=development npm ci --include=dev` (the lockfile changed), `npm run build` (14 built).
  `sudo systemctl restart thirdlight`: active, listening on 8501/8502; the editor answers 200; `tl_docs`
  `features/voxel/index` answers, `features/migration` holds "Retired level systems", `features/blocks` is not found.
- **Each registered project opened** (`queryProject` over HTTP, then its Problems log), recorded, not fixed:

  | Project | Open | Problems | Of them `retired-systems` |
  |---|---|---|---|
  | cursed-night | ok, revision 10495 | 17 (workspace 8) | 9 (block layers, terrain, architecture in three scenes) |
  | demo | ok | 4 (workspace 3) | 1 (a retired setting) |
  | skyforge | ok, revision 23004 | 23 (compile 5, workspace 8) | 10 (block layers, terrain, architecture, spline sections) |
  | sprout | ok, revision 474445 | 31 (compile 1, workspace 12) | 18 (block layers in its scenes and the rest) |
  | temporal | **refused** `project_unavailable`, `stale_ownership` | — | — |

  Temporal's ownership record names a backend (pid 1173872, opened 2026-10-24, lock epoch 12) that is no longer
  running; the automatic takeover of a dead holder did not take it, so it stays unopened (D878). The lock predates
  the merge.
- **What the opens wrote**: Skyforge (schema 7) took the open's one upgrade revision (schema 8, its recorded upgrade
  steps), 16 files changed in its working tree; its 40 retired values compared before and after are equal (key order
  only, H1, D876). Sprout's working tree gained one changed file (it held 145 uncommitted changes of the owner's
  before). Nothing in a game was committed or fixed from here.
- **The check on main** (`tools/gate.sh check`, b66473da with AGENTS.md's switch uncommitted): GREEN in 343 s (build
  24 s, lint 88 s, fast unit 946 files 206 s, boot 5 of 5; `gate-check-20261130-142641`).
- **AGENTS.md**: "Where the project stands" switched to the paragraph of §9 "48.6": work happens on `main`.

## 10. Questions (at most five; each default stands if not answered)

1. **Voxel splines onto the generated overlay in 48?** The register (2026-11-26) moves splines onto 47p's overlay "in
   48". It needs a format entry: a road replaces ground cells, so the overlay must hold "air here" apart from "nothing
   here" (a reserved bit or a second channel), and a hand edit on a road would need overrides on the overlay. Today's
   writer works (it writes the world grid and keeps what it replaced). **Default: not in 48; noted for after the
   merge**, so the merge is not held up by a new storage.
2. **Phase 42's lighting stack.** 46e said most of its scene kinds retire in 48; the stack itself (the surface cache,
   tracer and probes that light models) is still read by model drawing and parts of the voxel light volume. **Default:
   only the scene kinds for block layers, terrain and architecture go in 48; the rest waits for the lighting revisit
   after the merge**, so nothing you see lit changes.
3. **Exports of a project holding removed systems.** **Default: the export runs without them and its report lists them**
   (as Play does). The other way refuses the export until they are removed.
4. **2D projects.** Block layers were also 2D games' level tool; after 48 a 2D project has none (a voxel world can be
   played on the 2D plane, but it is a 3D world of 0.5 m cells). **Default: accepted; a 2D project's block layers are
   reported like a 3D one's**, and a 2D level tool, if wanted, is noted for after the merge.
5. **The deploy.** At 48.8 every registered project opens on the new engine: Sprout (29 block layers in 14 scenes),
   Skyforge, Temporal, cursed-night and the demo, broken where they use removed systems, with their data kept.
   **Default: after you accept 48, the lead copies the data root, merges, builds and restarts production, and records
   how each project opens**; nothing in a game is fixed from here.
