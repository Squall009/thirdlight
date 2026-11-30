# Plan — phase 48: the old level systems retired, then the merge to main

**Status: APPROVED 2026-11-30 by the owner as written** (its five §10 defaults and format entry H1; no changes; 47c's acceptance: the defaults stand). Building 48.0–48.7; 48.8 only on the owner's word. Branch `phase-45`. Start commit: the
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
| 48.0 | not started |
| 48.1 | not started |
| 48.2 | not started |
| 48.3 | not started |
| 48.4 | not started |
| 48.5 | not started |
| 48.6 | not started |
| 48.7 | not started |
| 48.8 | not started |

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
  (`briefs/acceptance-47c.md`).
- **2026-11-30 — default chosen, owner to confirm** (lead): 47c's answer 2 carries D865 open into 48; no item of this plan
  builds its logging step (scope fixed), so D865 stays open through 48, and the lead brings staging's far cache current
  before the phase run (47c's lesson).

## 9. Results

(empty)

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
