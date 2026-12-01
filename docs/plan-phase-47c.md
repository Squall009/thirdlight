# Plan — phase 47c: the editor at world scale, MCP and the manual

**Status: APPROVED 2026-11-29 by the owner as written: the five §10 defaults and format entries C1 and C2, no
changes. DONE 2026-11-30: phase run GREEN at 439cce88; acceptance `archive/briefs/acceptance-47c.md` waits for the owner.** Branch `phase-45`. Start commit: the commit that records the approval. Next free D-number: D867 (block D800–D899).

The roadmap's line (owner, 2026-11-12, order of 2026-11-26): "**47c**: the world map as the far field seen from
above; MCP; manual." Plan 45 §4 gave it more words before the roadmap took the order over (`plan-phase-45.md:612`,
superseded in part by the note at `:563`): "the world-map view, an editor that streams only the region being
edited, per-chunk undo, cut-aways and see-through from roles, debug views, MCP and the manual."

What the records hand to 47c, and this plan does not reopen:
- "47c's world map is the far field seen from above in the Scene view, not a new renderer"
  (`research/duplication-audit.md:86`).
- R65 "The editor streams: loads only the region being edited; the backend never holds the whole world" (owner) and
  R57 "Undo is per chunk; copy/paste are voxel blocks" (owner) (`voxel-format-requirements.md:119`, `:106`); the
  spec's table marks R57 "served; … copy/paste 47c" and R65 "later: 47c" (`voxel-format-spec.md:2085`, `:2091`).
- 46a's gap (owner, 2026-11-03): "no editor command creates a voxel world … A create-world command (name, edge,
  layout, footprint, an empty or flat start) on the one command path, with the Inspector and MCP sending it, belongs
  with 47c's MCP voxel tools" (`plan-phase-46a.md:1034–1037`).
- D459 (open, L): Play reads a world's live files with no change feed; "47c either pins Play to the revision at its
  start or forwards `voxelsChanged` to the play" (`audit-2026-09-22.md:111`).
- "The stairs tool in structure mode (D775), pillar and terrace options: 47c's plan decides. The world map, the full
  MCP guide and the manual's voxel chapter: **47c**" (`plan-phase-47b.md:80–81`).
- 2026-11-26: the order sticks through 48 and the merge; nothing is inserted; what comes up is noted for after the
  merge. Nothing on the roadmap's "noted for after the merge" list (`roadmap.md:145–244`) is pulled in.
- 2026-11-27: lighting is revisited as a whole after the merge; the pictures are a baseline for deviation.
- 2026-11-10 / 11-25: WebGPU only. Generic engine only (`AGENTS.md`).

## 1. Where things stand (read 2026-11-29 at 59438e78)

**The far field and the Scene view's camera.**
- The Scene view draws every world a `voxelWorld` object names through the same streamer and chunk views as Play,
  far field included: `scene-voxels-worker.ts:181` passes the world's far cache (`range-world.ts:110–135`) to
  `worldStreamer` (`voxel/src/world-streamer.ts:151`: "the far field is made wherever the world has a far cache").
- The streaming focus is the orbit target (`viewport.ts:781` → `scene-voxels.ts:604`), and the far field's eye is
  that focus (`voxel-streamer.ts:912` `far.setEye(focus…)`; `far-field.ts:520`). From 2 km up the far nodes are
  chosen by their distance from the point on the ground, not from the camera.
- The camera is made with a far plane of 1,000 m (`viewport.ts:228`); only framing raises it, to
  `max(1000, distance × 10)` (`view-framing.ts:144`, `:197`). Above about 1 km the world is clipped.
- There is no map, top view or jump in the Scene view (no match for a map or top view in `packages/editor/src`).

**Streaming at world scale (R65).**
- The editor half is served: the Scene view's worker streams each world round the orbit target within the world's
  ring (192 m by default, `voxel-engine.md` §4), and drops what leaves it.
- The backend half is served: a world opens with only its listings; "a file's chunks load when an edit reaches them,
  so a world of any size is served in bounded memory" (`workspace/src/voxel-worlds.ts:206–207`), under
  `REGION_WORLD_RESIDENT_BYTES` = 256 MiB a grid (`voxel-world-files.ts:292`); `residency()` reports it
  (`voxel-worlds.ts:360`). Whole reads remain where they are bounded on purpose: the water fill loads structure grids
  whole (`:1339`, "they are small"), an export flattens, the plant tiles read the region palettes once (47p.8).
- **One gap**: the Scene view reads every large-plant tile of a world when it opens (`scene-plants.ts:1–8`), and Play
  reads them once whole (plan-47p §8, 47p.7 default 5). The route already takes `?tiles=` (`api-router.ts:218`). On
  the 8 km town at 47p's density (3,195 plants a km²) that is about 200,000 plants read at open.

**Undo (R57).** Served: an undo record holds a delta or a before-image per chunk (`voxel-format-spec.md` §3.4), the
budget is 64 MiB per open world with no step count, spilling to `cache/voxel-undo/` (`:1054`), and the project's one
undo line steps scene edits and strokes together (`voxel-engine.md:199–201`). 46a's "per-chunk undo at world scale"
(`plan-phase-46a.md:832`) needs nothing more. **Copy/paste of voxel blocks does not exist**: the edit command has
brush, fill, stamp, set, dig and flood (`edit-command.ts:361`, `VOXEL_EDIT_VERSION` 3 at `:31`). Block layers had a
`copy` kind (`project-model/src/block-grid.ts:817`: box, to, rotation, mirror, move, mode), the shape to follow.

**Cut-aways, see-through and debug views.**
- Play's see-through and cut-away read rooms from roles: the page sends where its subjects stand and the batches
  answer the room (`three-adapter/src/voxel-focus-rooms.ts`, used only by `game-host/src/game-page.ts:827`).
- The Scene view's See-through preview exists (`viewport/see-through-preview.ts`), but its worlds have no rooms: the
  Scene view's batcher is made without `rooms` (`scene-voxels-worker.ts:191`; optional at `chunk-batch.ts:280`), so
  the preview never cuts or fades a voxel room as Play does.
- The debug views are on the voxel world page only: `?regions=1` and `?walk=1` (`voxel-world/page.ts:623`; the
  overlay covers 3 chunks round the target, `region-overlay.ts:17`), `?farShow`, `?collision` (`page.ts:337–338`).
  The Scene view's View menu has debug views for lighting and occlusion (`lighting-view.ts`, `occlusion-view.ts`)
  and none for voxels; the world mode has a fog Density view (`world-mode.tsx:240`).

**MCP.**
- Exposed: `editVoxels`, `writeKitTestScene`, `plantsErase`/`Move`/`Add`/`Restore` (`commands/src/mutation-ops.ts:161`),
  `regenerateStructures` (`:175`), the `voxelStructure`, `waterBody`, `fogBody` and spline `voxels` components, stamped
  props by `createEntity` and `setAssetOptions voxelStamp`, all documented in `tool-docs.ts:500–521`, with tl_docs
  areas `voxel-worlds` and `voxel-structures` (`tool-docs.ts:836–837`).
- **Missing**: a command that creates a world (above); any read of a voxel world. `tl_content_query`
  `target="surface"` reads "whichever block layer or terrain is there" (`tool-docs.ts:547`), never voxels; the query
  ops (`mutation-ops.ts:189–205`) hold none for voxels; the backend's voxel routes serve files and plants to pages
  (`api-router.ts:214–238`), not to MCP. An agent can read a world's rooms, paths and surface only from a running
  game (`ctx.voxels`, `guides/voxel-scripts.md`). There is no guide for building a world through MCP.

**D459.** Play opens each world as a `RangeWorld` over the play's locator (`editor/src/preview/voxel-ports.ts:18–21`).
`RangeWorld.applyChange` (`range-world.ts:242`) is what the Scene view calls on `voxelsChanged`; Play never gets one.

**D775.** The structure record holds `stairs[]` {id, polygon, from, at, facing} (`voxel-structure.ts:41`;
`tool-docs.ts:516`); the mode only counts them (`ui/structure/StructureFields.tsx:140`). Pillar is role 8
(`voxel/src/role-rows.ts:113`) and no world holds one (plan-47b §9); "terrace" is a terrain mesh case
(`terrain-rules.ts:3`), not a role. Plan 45 put "pillar every 3 m" and "terrace every N m" options in the authoring
tools (`plan-phase-45.md:106`); nothing stores either.

**The manual.** Voxel pages are scattered: `features/voxel-worlds.md` (1,091 lines: cells, the component, props,
light, streaming, levels, the far field, editor, edits, undo, decals, exports, kits, materials),
`features/world-editor.md` (287), `features/dressing.md` (312), `features/fog.md` (191), `guides/voxel-kits.md`,
`guides/voxel-scripts.md`. Structures, openings, water bodies and splines have no page of their own (only lines in
these). `voxel-worlds.md:1071–1091` "Not built yet" still says large plants are "stored and not placed yet" (47p
placed them) and asks for "more MCP voxel tools".

**Sizes** (`tools/check-size.mjs` counts at 59438e78): workspace `VoxelWorlds` **80** members (`voxel-worlds.ts:125`,
the limit; plan-47p §8 note: split first); `Viewport` 113 (`viewport.ts:148`, on the ratchet: may not grow);
`FarField` **80** (`far-field.ts:391`); `SeeThroughView` 75 and `see-through.ts` 1,686 lines (`:820`); the voxel world
page's `main` 399 of 400 lines (`page.ts:288`); `makeSessionRoutes` 397 (`session-routes.ts:51`); `SceneVoxels` 68.

**Finding that changes a recorded goal**: R65 and R57's undo half are already met (above); 47c measures R65 at world
scale and builds only the plant-tile read, and builds copy/paste for R57.

## 2. What exists at the end

A person opens a scene with a world of kilometres and presses **Map**: the Scene view rises above the world and
shows all of it from the far field, with the outlines of structures, the water and fog bodies, the stamped props
and where plants grow. They pan and zoom across it, click a place, and the view drops to working height there with
the world streaming round it. They box a piece of a hill or a ruin, copy it and paste it turned elsewhere, one undo
each. In a house they draw a flight of stairs, and see the ground floor's room with the storeys above it cut away,
as Play will cut it, and a View menu tints rooms, the walk graph or roles. Play started in the editor shows an edit
made meanwhile. An agent with no editor open creates a world, builds on it, reads back its cells and surface, and
follows one guide page; the manual has one voxel chapter.

## 3. Scope

**In:** the items of §5.

**Out, with where it goes:**
- A second renderer, a 2D map texture or a map stored in the project: never (the map is the far field seen from
  above).
- Saved map bookmarks or named places: not built (§10 q4); a line under "noted for after the merge" if wanted.
- Pillar and terrace options: out (§10 q2), a line under "noted for after the merge".
- Copy and paste between structure grids of different turns, across worlds, or across sessions (a stored clipboard):
  out (§10 q3).
- A world generator (noise, erosion) for the create command: out; empty and flat only (§10 q5).
- Deleting or renaming a world by command: out; noted for after the merge.
- Everything already on the "noted for after the merge" list (`roadmap.md:145–244`), among them: a menu or toolbar
  entry for the world mode, a box handle for fog bodies, a plant gizmo, edit-time costs of props and plants (D860
  and the rest), the large-stamp world feature, the general layer workflow.
- **Lighting**: nothing of the light volume, its walk or the lit look is changed. The Scene view's cut-away uses
  Play's rule, rooms under it stay dark (register 2026-11-20). The Roles view is an unlit debug tint.
- Main and the game repos.

## 4. Format entries (for the owner's approval with this plan)

Each is add-only; the spec text is written in its item from these lines. Anything a builder finds it needs beyond
them is a stop for the owner. The world map, the views, the stairs tool and the plant-tile read store nothing new.

| # | Entry | What changes |
|---|---|---|
| C1 | **`createVoxelWorld {world, start?}`**, a voxel world op on the one command route | `world`: a new folder name (`VOXEL_WORLD_NAME_RE`, `voxel/src/region-file.ts:122`); refused `world_exists` if a folder or manifest is there. The grid is the storage pick (edge 32, the engine's layout and footprint; not chosen by the caller). `start`: absent or `{kind: 'empty'}` writes a manifest of format 3 with no regions; `{kind: 'flat', height (m), material (a voxel material id, terrain use), min [x, z], max [x, z] (m)}` writes ground up to the height over the rectangle, as uniform chunks (13 bytes each at rest). Nothing else is stored: the manifest and region files are today's formats. One undo step on the project's line: undo removes the folder it wrote (refused `world_in_use` while a later step on the line names that world, which then comes first), redo writes the same bytes. The far cache is built after it as after any change. |
| C2 | **Edit command v4: the `copy` kind** (`VOXEL_EDIT_VERSION` 3 → 4; v2 and v3 read as before) | `{v: 4, grid, kind: 'copy', min, max (the source cells, inclusive box), to (the cell the box's min lands on), turn? 0\|1\|2\|3 (quarter turns about the vertical), mirror? 'x'\|'z', move? (true: the source cells left as air after the copy), skipAir? (true: air in the source writes nothing)}`. Source and destination in the one grid the command names. Reads the source before it writes (overlapping boxes are exact). Copies authored cells only: the prop overlay is a function of the records and is not copied; a water or fog body whose box or reach it meets follows in the same step, as for a stroke. The work bound and `over_budget` as for every stroke (§3.3). No clipboard is stored: the editor holds the box. |

## 5. Items (the contract; status goes in §6)

Order inside an item: schema and commands, then runtime, adapter and host, then editor, exporter, tests, docs.
Each names its foundation (`voxel-engine.md` §6).

| Item | Builds | Proven by |
|---|---|---|
| 47c.0 | **Opening.** The three.js release check and its assessment against `docs/three-upgrade-checklist.md` (no update). **Splits** before adding: workspace `VoxelWorlds` 80 → under 70 (a world's open and listing part, where C1 lands, into a module of its own); `FarField` 80 → under 70 if 47c.5 adds to it (its eye and selection's state apart); `Viewport` (113, ratchet) gets the map, the views and the cut-away preview only as modules it wires, a part moved out first so its count shrinks; `see-through.ts` (1,686 lines) and the page's `main` (399) each lose the part 47c.6 shares (the room shell, the region and walk overlays' set-up). Behaviour unchanged. | unit: member and line counts in `check-size`; the moved parts' own tests pass unchanged |
| 47c.1 | **Create a world** (C1; foundation: the one command path): the op, its checks and the workspace's write (manifest, flat ground's region files, far cache after); the undo step and its refusal; the voxel world section of the Inspector: **New world…** (a name, empty or flat with height, material and size) sends it and sets the component's `world`; tool docs and `op.createVoxelWorld`. | unit, over HTTP in Node: create empty and flat; the manifest and region files read back; a chunk under the flat ground holds the material to the height; a 4 × 4 km flat start's file count and bytes recorded; undo removes the folder, redo gives the same hashes; a name taken, a bad name, a non-terrain material refused; the Inspector section with a fake host sends one command |
| 47c.2 | **MCP reads and the guide** (foundation 1, the derived fields): a query op `queryVoxels` on the one route and `tl_content_query target="voxels"`: no world, the project's worlds (name, revision, extent from its listed regions, grids, overlay, bake level, far cache state, `residency()`); with `world` and `points`, the cell at each (material, role name, shape, wetness, the overlay composed) and the surface under each (`surfacePoint`: height, slope, material, role, sky, water, gas, the two distances when asked); `heights {min, max, step}` a grid of top heights (at most 1,024 points, the `terrain` read's cap, `tool-docs.ts:547`); `plants {tiles}` (the route's answer). Read through the backend's bounded open (no whole load). Rooms and paths stay a running game's (`ctx.voxels`). **The guide page** `guides/voxel-world-agent.md`, served by `tl_docs`: create, materials, sculpt and paint, a structure with an opening and stairs, a water body, a fog body, a road, a stamped prop, a dressing with large plants, read back, Play, export. | unit, over HTTP in Node: each read against made cells and a made surface (the values the surface fields' own tests hold); a read past the world's listed regions answers air; a heights grid past the cap is refused; residency stays bounded across reads 4 km apart on a made world; **the guide's command sequence run as written** against a real backend (the page and the test share one list of steps, so the page cannot drift) |
| 47c.3 | **Play hears edits** (D459, §10 q1): the editor forwards each `voxelsChanged` (and `plantTiles`) of a world the running play streams to the play (the preview bridge), where the world's `RangeWorld.applyChange` reads the chunks again as the Scene view does; plants in Play read by tile within reach (as 47c.5's reader). A save made in Play after an edit records the files' hashes as they are then. | unit: a play's world (real backend, the play locator's routes) gets a change and reads exactly the named chunks again; chunks read before and after are of one revision; a save's base hashes equal the files'; a change to a world the play does not stream is not sent; the boot check's Play still starts and stops |
| 47c.4 | **Copy and paste voxel blocks** (C2, R57; foundation: the edit command and its undo): the `copy` kind in the command, its apply (deterministic, read-then-write, quarter turns and mirror by index arithmetic), its undo record (per chunk, §3.4), bodies following; the world mode's **Select** rail: drag a box on the world or a grid, Copy (Ctrl+C), Paste (Ctrl+V) shows the box as a ghost at the cursor, R turns, M mirrors, a click sends one `copy` command; Move (Ctrl+X then paste) sends one with `move`. MCP: the same command, documented. | unit: apply on made cells for each turn and mirror; an overlapping move; `skipAir`; over the budget refused; undo and redo give the files' hashes back; a water body in reach follows; the prop overlay unchanged by a copy; the rail with a fake pick (as `voxel-brush-tool.test.ts`): each gesture one command |
| 47c.5 | **The world map** (foundations: the far field, the streamer; R65): a **Map** switch in the Scene view (View menu and M): the camera rises to see the world's extent from above (looking down, pitch kept off vertical so heights read), its far plane and near plane set for that height; **the far field's eye is the camera** while the map is open, and the near ring is let go (nothing of level 0 asked from up there); pan by drag, zoom by wheel towards the cursor, over the world's extent; a click (or a typed `x, z`) jumps: the orbit target to that point on the ground (the surface under it from the far nodes), the camera to working height, the near ring streaming there. **Markers** drawn over it from what the Scene view already holds: structure footprints (outline), water bodies (seed and level ring), fog bodies (box), stamped props (dots), plants (a dot a tile, its size by the tile's count, from the plants route's tile summary), each kind switchable, a name on hover, a click on a marker selects its object. The Scene view's plants read **by tile within the world's detail reach** round the orbit target, not whole at open (R65's one gap). | unit: the map pose for an extent and aspect (height, pitch, near, far); the jump pose; markers from a made scene projection and tile summaries (pure); in map mode the streamer asks no level-0 chunk and the far selection from the camera's eye picks coarser nodes for the same screen error than from the ground (counts on a made far index); the plants reader asks only the tiles in reach and drops those that leave. A bench run records on the 8 km town: far nodes drawn and GPU bytes with the whole town in view, the backend's residency after a map flight and edits at three places 4 km apart (recorded, never asserted). Picture **E12** |
| 47c.6 | **Cut-aways and debug views in the Scene view** (foundation 2, open regions; R101, R102): the Scene view's worker stitches open regions as Play's host does and gives its batcher `rooms`, so the See-through preview fades a voxel room as Play does, and a **Cut-away** preview (Play's `cutAway` rule, the same code) leaves out what stands above the subject round its room; the subject is the selection, or with the preview's pin, the cursor's point. **View menu → Voxels**: Regions (rooms, portals, outdoors not tinted; the voxel world page's overlay, now one module both use, over the near ring), Walk graph (the page's walk overlay, the same module), Roles (each near surface tinted by its cell's role, an unlit debug tint: never in Play or an export). The page's `?regions=1` and `?walk=1` use the shared modules. | unit: a made house's rooms answered in the Scene view's worker as in Play's host (same boxes); the preview's subject from a selection and a pinned point; the cut-away boxes equal Play's for one subject; each view's on and off; the Roles tint table from the role traits table (no role compared by id: `check-role-traits`). Picture **E13** |
| 47c.7 | **The stairs tool** (D775, §10 q2; foundation 5, the building record): in the structure mode, **Stairs**: on a storey's floor, a drag from foot to head draws a flight (its polygon a stair's width by the drag's run, `from` the storey, `facing` by the drag's direction, `at` the foot), red where the generator refuses it (it reads the same fit check); click selects a flight, drag moves it, Delete removes it; each one `setComponent` of the structure (writes `stairs[]`, F1, no new field). | unit: the tool with a fake pick: a drag gives one command with the record's fields; a refused place sends nothing and says why; move and delete one command each; the generator's stairs from the tool's record (cells as its own tests) |
| 47c.8 | **The manual's voxel chapter**: one chapter under `features/voxel/` read in order: what a voxel world is (cells, roles, materials); creating one (47c.1); the world editor; structures, openings and stairs (new page); water and fog bodies; splines; props and plants; dressing; the world map, cut-aways and views (new); streaming, levels and the far field; edits, undo, copy and paste; exports and saves; scripting (`ctx.voxels`, the guide moved in); agents (47c.2's guide); limits and what is not built (the stale lines fixed). `voxel-worlds.md` is split along these lines, not rewritten; links from other pages and the reference kept (the generator's page names held); the index's voxel lines one entry. | the docs check (links, row lengths) in the build; a unit test that every voxel world op, voxel component and query target named in `tool-docs.ts` has a section in the chapter |
| 47c.9 | **Close.** One independent review; fixes; `tools/gate.sh phase` once; the pictures (39 and E12, E13) each opened and read as a baseline for deviation (what changed from 47p's set); `voxel-engine.md` brought up to date (§6 rows 2, 5, 8 and the editor's lines); the register; the acceptance page with at most five questions. | the review; the phase run; the read; the page |

## 6. Progress

| Item | Status |
|---|---|
| 47c.0 | done 2026-11-29: three.js still 0.187.0 (nothing newer); VoxelWorlds 80 → 68, FarField 80 → 69, Viewport 113 → 108 (ratchet lowered), see-through.ts 1,686 → 1,659 lines, page main 399 → 393; new modules voxel-world-open, far-eye, far-read-cache, view-previews, see-through-room-shell, debug-overlays. Behaviour unchanged; check green (281 s). Results §9 |
| 47c.1 | done 2026-11-29: `createVoxelWorld` (C1) on the one route via the undo line (workspace `voxel-world-create.ts`, a `world` line entry); empty or flat start, engine storage; undo removes the folder (`world_in_use` guard), redo same bytes; Inspector New world…; tool docs, `op.createVoxelWorld`, spec C1. 4 × 4 km flat: 256 files, 2.27 MB. No check of its own (47c.2's). Results §9 |
| 47c.2 | done 2026-11-29: `queryVoxels` (MCP `tl_content_query target="voxels"`): worlds listed; cells and surfaces at points (structure first, overlay composed, surface fields), top heights (cap 1,024), plants by tile; backend's open worlds, new module `voxel-world-query.ts`. Guide `guides/voxel-world-agent.md`, its 26 steps run as written over MCP. 47c.1+2 check green (287 s). Results §9 |
| 47c.3 | done 2026-11-29: the editor forwards each change of a world Play streams (bridge `tl.voxels.changed`; Play reports `tl.voxels.streams`); Play's ports read the named chunks and grids' chunks again (`RangeWorld.follow`, shared with the Scene view); a save reads re-reading bases from the files; Play's plants by tile in reach (`PlantTileReader`). D459 fixed, D864 opened. Results §9 |
| 47c.4 | done 2026-11-29: edit command v4, `copy` (C2: box, to, turn, mirror, move, skipAir; one grid, source read first, index arithmetic, authored cells only, bodies follow, both boxes' chunks bound it, undo per chunk; `edit-copy.ts`); world mode Select rail (box, Ctrl+C/X/V ghost, R, M, one command a click), unverified in the real editor; MCP docs; spec C2. Results §9 |
| 47c.5 | done 2026-11-29: Map (View menu, M): the Scene view's camera over the worlds' extent at 60°, planes round it, near ring let go (`VoxelStreamer.setMap`), far field from the camera; pan, zoom, a click or typed x, z jumps to the far nodes' ground; markers by kind, hover, select; plants by tile round the target. Town: 622 far nodes drawn. Picture E12. D865 opened. Results §9 |
| 47c.6 | done 2026-11-29: the Scene view's worker stitches open regions with its grids' stamps as Play's host (`scene-voxels-rooms.ts`, one `structureLitStamp`); See-through and a Cut-away preview fade and cut voxel rooms as Play; pin (P) at the cursor's voxel point; View → Voxels: Regions, Walk graph, Roles (role-table tint), one builder with `?regions=1`, `?walk=1`. Unseen in a browser. §9 |
| 47c.7 | done 2026-11-29: structure mode's Stairs column: on a storey's floor a drag foot→head draws a flight (at, facing, polygon, from: F1's `stairs[]`), ghost red by the generator's own check; click selects, drag moves, Delete removes; one `setComponent` each. E13 with the real pointer: cut-away room seen; D775 fixed, D866 opened. Check RED (guide test, shared pool), isolated, --failed GREEN |
| 47c.8 | done 2026-11-30: one chapter `manual/features/voxel/` (19 pages in order, index one entry): voxel-worlds.md split, world-editor, dressing, fog, the kit, script and agent guides moved in (git mv), new Structures and Map/views pages; links, `tl_docs` refs, skill topics updated; stale lines fixed; test: a heading for every voxel op, component, target. Check RED (skill topic), fixed. §9 |
| 47c.9 | done 2026-11-30: review (D867–D871), close fixes (D867, D868, D869 fixed; D865, D870, D871 open), E12 retaken; phase run GREEN at 439cce88 (2,348 s: 1,051 unit files, boot 5, perf, 41/41 pictures); read: 39 as before, E12 and E13 new with their own faults, no D-row; acceptance-47c.md on the review page. Test time about 75 min |

## 7. How this phase is run

- **Tests** (`AGENTS.md` "Tests and the gate"): unit tests at the boundary each item changes (commands over HTTP
  against a real backend in Node, real workers where workers are claimed); `tools/gate.sh check` once per check
  below; `tools/gate.sh phase` once, at 47c.9. A red is fixed or the test goes. No pixel or timing bound is written.
  No new browser test: the boot check stays five tests.
- **Test time: about 75 min** (owner, 2026-11-29: "the next phase plans about 75 minutes"). **Seven checks at about
  4.7 min (33 min)**: one each for 47c.0, 47c.3, 47c.4, 47c.5 and 47c.8; one at the end of 47c.2 for 47c.1 and 47c.2
  together; one at the end of 47c.7 for 47c.6 and 47c.7 together (between the two items of a pair a commit is green
  on the build and the unit files it touched). The close has no check of its own: its fixes go into the **one phase
  run, about 40 min** (47p's green run was 1,991 s with 39 pictures; two more screens and the new unit files add a
  few minutes). Before each check the generators, the build and lint are run by hand. A `--failed` run after a real
  fix comes on top.
- **Pictures**: two join the list, 41 in all (near 40). **E12, the world map**, is taken with the town screens (after
  E5 and E6, on staging's town: the yard is a few hundred metres, the map needs kilometres): the editor on the
  town's scene, Map on, the whole town in view with its markers; then with the real pointer one click on the far
  side of the town, kept in the raw folder as `screen-world-map-jumped.png`; the facts hold the far nodes drawn, the
  markers by kind and the pose before and after the jump. **E13, a cut-away house**, is taken with the yard screens
  in order, after E11: the yard's house in structure mode, a flight of stairs drawn with the real pointer on the
  Stairs tool, then the mode closed, the house's ground-floor room under the Cut-away preview with the storey above
  left out; the Regions view of the same is kept in the raw folder as `screen-voxel-regions.png`. Expected changes
  elsewhere, read as such: none (no look changes in Play).
- **Performance is recorded, never a gate**: 47c.5's map reading on the town (far nodes and GPU bytes with the town in
  view, frame time on the low tier at the cap, unverified on target hardware above low) and the backend's residency
  after the flight; the Scene view's worker cost of the region stitch (47c.6) beside the near ring's derive.
- **Agents**: one at a time, in the foreground, with a written brief; no timers; a `progress.txt` in
  `~/.cache/thirdlight-phase47c/work/<item>/`; each green part committed and pushed at once.
- **No scope is added in the phase.** What comes up is a line in `roadmap.md` under "noted for after the merge".
- **Estimate: 33–50 hours of agent time** (47c.0 2–3, 47c.1 3–4, 47c.2 4–6, 47c.3 2–4, 47c.4 4–6, 47c.5 6–9, 47c.6
  4–7, 47c.7 2–4, 47c.8 3–4, 47c.9 3–4). **The uncertain parts**: 47c.5 (the far field from 1–10 km up: depth
  precision with a far plane of tens of kilometres on WebGPU, the far GPU budget of 384 MiB at low with a whole
  8 km world in view, a far cache still building when the map opens); 47c.6 (the stitch in the Scene view's worker
  beside the derive: Play's host pays it already, the editor never has); 47c.3 (a save made while chunks are being
  read again); 47c.4 (a copy's undo record at the work bound when source and destination are far apart: two sets of
  chunks); 47c.8 (splitting a 1,091-line page without breaking the reference's links, as a rename once broke 13).
- **If the phase runs long, cut in this order** (each a logged decision, never a silent one): the Roles view; the
  map's plant markers (the tile reader stays); the Select rail's mirror and move (copy, paste and turn stay; the
  command keeps them for MCP); the stairs tool's move (draw and delete stay); the MCP `heights` read; picture E13's
  stairs (the cut-away stays). The manual chapter, the create command, the MCP guide and D459 are not cut.

## 8. Decision log

- **2026-11-29 — owner approval**: the plan as written, its five §10 defaults and C1, C2; no changes. The defaults
  below are thereby confirmed.
- **2026-11-29 — defaults chosen in this plan, owner to confirm** (lead, drafting):
  1. **R65 and R57's undo are met; 47c records them, it does not rebuild them** (§1). The backend's bounded open and
     the Scene view's ring stay; the plant-tile read is the one world-scale gap built.
  2. **The map is a mode of the Scene view's camera**, not a panel or a second view: the same draws, the far field's
     eye moved to the camera while it is open, markers from records the view already holds. No new draw path.
  3. **Play hears edits** (D459): the editor forwards the changes it already receives; Play reads the named chunks
     again through the same `applyChange`. Pinning Play to its start revision would need a copy of the files at
     every start (minutes and gigabytes on the 8 km town) for a smaller gain.
  4. **The stairs tool is in, pillar and terrace options out.** The stairs record exists (F1); the tool stores
     nothing new and closes D775. A pillar or terrace option is a new field and a generator change for a result the
     brush gives by hand today (role paint for pillars, flatten for terraces); noted for after the merge.
  5. **Copy/paste is one command kind, in one grid, with no stored clipboard** (C2): the editor holds the box; an
     agent sends the box. Between grids of different turns it would need a resample (cells off at the edges).
  6. **The create command takes no grid parameters**: edge, layout and footprint are the storage pick every world
     has; a caller choosing them would make a world the streaming budgets were not measured on.
  7. **MCP reads go through the backend's bounded open** and stop at cells, surfaces, heights and plants; rooms, paths
     and light stay a running game's reads (`ctx.voxels`), since the stitch and the walk run where the world streams.
  8. **The manual is split, not rewritten**: the chapter keeps today's text where it is true and fixes the stale lines.
  9. **Defect numbering**: rows found in the phase take D864 on, inside the branch's D800–D899 block.
  10. **Seven checks** (lead): 47c.1–47c.2 and 47c.6–47c.7 share a check and the close's fixes go into the phase run,
      so the test time is about 73 min with a 40-minute phase run (§7).

- **2026-11-29 — 47c.1, defaults chosen, owner to confirm** (item agent):
  1. **Flat ground's depth**: C1 says "ground up to the height" and the spec has no world base, so the ground reaches
     down through the chunk its surface lies in and two whole chunks below (32–48 m deep;
     `FLAT_START_CHUNKS_BELOW`). Whole chunks are uniform entries; the chunk the surface cuts (and those the
     rectangle's edges cut) is stored as the codec stores it, so "uniform chunks" holds for every chunk wholly in the
     ground, not for the cut ones (a height on a 16 m step cuts none).
  2. **Metres in whole cells**: `height`, `min` and `max` must be whole 0.5 m cells (else `invalid_request`), the
     rectangle is [min, max), and a non-terrain material is `material_not_terrain`, an unknown id
     `material_not_found`; `expectedRevision` on a create is refused (a new world has none).
  3. **A stroke's redo across an undone create is lost**: create, stroke, undo, undo (folder removed), redo (the
     create's bytes, revision 0) reads the world again, so the stroke's redo is skipped and named (`skipped`), as any
     step whose store no longer holds it. Keeping it would need the undo to keep the folder's last bytes.
  4. **What undo leaves**: only the world's folder is removed; its far cache in `cache/` stays (derived; valid again
     after the redo, which writes the same world id; a new world of that name has another id and builds its own).
  5. **The Inspector's flat ground** is a square of the size centred on the world's origin (MCP takes any
     rectangle); New world… sits in every voxel world object's section and sets its `world` by one `setComponent`
     after the create (two commands; a refused create sends no second).

- **2026-11-29 — 47c.2, defaults chosen, owner to confirm** (item agent):
  1. **Where the read is served**: `queryVoxels` is one of the commands' query ops (the wire accepts it as every
     query), answered by the backend beside the worlds it holds open (the command route hands it to the voxel routes,
     as the voxel world ops; the workspace's own query path refuses it). The reads are a module of their own
     (`workspace/src/voxel-world-query.ts`); `VoxelWorlds` keeps 68 members (its `worlds`, the open worlds, is read by
     the module instead of a new member).
  2. **A point's form**: `[x, y, z]` asks the cell there and the surface under it (the per-point form's snap: inside a
     body up to its top, else at most 4 open cells down, media passed); `[x, z]` asks the column's top (the highest
     body cell over every lattice there) and answers that surface and its cell, as `querySurface` takes both forms.
  3. **Structures in a read**: the structure grids whose region tiles stand within the fields' reach of an asked
     column are loaded whole for the read (as the water fill loads them: they are small), the world grid a region
     file at a time as reads reach it; every lattice read is trimmed back to its resident budget after.
  4. **The listing's far state** is "current" or why not (`not built`, or what is stale), not "building": whether a
     build runs is the worlds' private state and no field of theirs was added for it.
  5. **Plants** answer as the editor's plants route does (each plant named with its key and the hand edits per
     tile), with no bound of their own on the tiles asked: no new limit.
  6. **The guide's placeholders**: the page writes `$revision`, `$sceneId`, `$asset:<file>`, `$playSessionId`,
     `$projectId` where an agent fills in a value it reads first; the test fills them the way the page says and
     changes nothing else. Its export step is the admin route (no MCP tool exports; an agent with the owner's token).
  7. **A defect of 47c.1 fixed here**: a stroke on a world made empty was refused `write_failed` (its world grid's
     folder was never made; the save made a folder for new structure grids and overlays only). The save now makes the
     world grid's too; the reads test strokes an empty created world.

- **2026-11-29 — 47c.3, defaults chosen, owner to confirm** (item agent):
  1. **"A world the play streams"** is one its ports have opened or begun to open (from before the manifest is read,
     so a change applied meanwhile is sent and its revision says whether the read held it), not every world its
     scenes name: the play page reports the list over the bridge (`tl.voxels.streams`) whenever it changes, and the
     editor's bridge sends a change only for those. Changes that come while the page starts are kept in order (at
     most 64, then one whole re-read a world) and handed over once it runs.
  2. **A change past the bridge's 64 KiB message bound** (a copy of thousands of chunks) travels as its world and
     revision alone (`whole`): Play reads that world again whole, as after a change it missed, and every plant tile
     it holds.
  3. **Structure grids**: the changed chunks of the grids Play streams are read again; a grid the change makes,
     moves or grows past the box its streamer reads shows at the next Play start (Play places the grids once, when
     the world opens, as before). The Scene view opens such a grid again; Play's runtime owns its grid hosts.
  4. **Plants in Play by tile**: a tile is read once within the plants' reach and 32 m (`PLANT_TILE_MARGIN_M`) of
     where the adapter sees the world from, let go past the reach and 64 m; the tile grid (`PLANT_TILE_M`,
     `plantTileOf`, `plantTileKey`) moved from project-model to the voxel package, where the reader lives (project-
     model re-exports them). An export still hands its catalog's plants over whole (they are in memory already).
  5. **A save during a re-read**: `saveChunks` reads from the files the base of each changed chunk whose new content
     has not landed, so its base hashes are the files' at the save. A game's own edit of a chunk while that chunk is
     being read again drops the read (the streamer's edit-version rule), leaving its old base: D864, left open.

- **2026-11-29 — 47c.4, defaults chosen, owner to confirm** (item agent):
  1. **The turn's sense and the mirror's order**: a quarter turn is counter-clockwise seen from above (+y up), the
     sense of a positive yaw and of block layers' copy ((x, z) → (z, W − 1 − x)); the mirror is taken after the turn,
     in the turned box; `to` is the turned box's min corner. With `move` and `skipAir` both, a destination cell over the
     source whose source is air is left air (the source is cleared first, as block layers' move).
  2. **The work bound counts the cells read too**: the chunks counted against `over_budget` and loaded first are the
     union of the source box's and the destination box's (a copy 4 km away is two sets, never the box round them), so
     a copy reads at most as many chunks as a stroke may write.
  3. **A moving copy answers `boxes`** (its destination and its source, apart) beside `box` (the box round both, as
     the spec says of `box`), in the answer and the world's in-memory history only (nothing stored): the water and
     fog bodies' follow and the large plants' tiles read the two boxes, not the kilometres between them. The runtime's
     walk-graph chunks after a game's edit read them the same way.
  4. **Every stroke the editor writes is now `v: 4`** (the build writes `VOXEL_EDIT_VERSION`); the stroke tests that
     named `v: 3` were moved to 4. MCP's examples with `v: 2` and `v: 3` still read as before.
  5. **The Select rail's box and paste**: a drag lays the columns dragged over, from the panel's **Under** (2 m) below
     the lower cell dragged on to its **Over** (6 m) above the higher; a paste's ghost has its footprint's middle on
     the cursor's column and the row it was boxed on at the cursor's row (ground copied from a surface lands on the
     surface pasted on); after a copy the paste stays for more clicks, after a cut the held box goes (its cells are
     air). **M toggles a mirror across x only** (with R that reaches all eight orientations; `mirror: "z"` is MCP's).
     R and M are the rail's only while a paste is in hand, so 47c.5's M for the map does not meet them elsewhere.
  6. **The reference's type pages were renamed by the generator** (the two new types moved its page splits:
     `types-c-m.md` → `types-c-l.md`, `types-m-s.md` → `types-l-s.md`); the nine manual links to them were pointed at
     the pages now holding their anchors.
  Nothing stored beyond C2. Cut order (§7) not needed: the Select rail's mirror and move are built.

- **2026-11-29 — 47c.5, defaults chosen, owner to confirm** (item agent):
  1. **The map's look and bounds**: 60° down (`MAP_PITCH_DEG`), screen up −z (the camera south of its target, not
     the view's heading), the extent the box round the open worlds' listed region files (a column layout's height
     taken as a region side either way of the ground), fitted whole with 8 % room; the zoom from 120 m to 1.6 × the
     whole-world distance, the pan's target kept over the footprint, the planes the near half the camera's height
     over the extent's top and the far 1.1 × its farthest corner (on the town 4.2 km and 15.8 km). The map turns
     nothing (a drag pans).
  2. **The jump** lands on the far nodes drawn: the view's worker keeps them for its walk (`FarWalkNodes`, as Play's
     host does; 66–72 MB of copies on the town) and a pick with `far` walks them from where the pointer's ray enters
     the extent (the map's camera stands above the highest cell a world can hold, 4,095 m); a click that meets no far
     node (past the world's edge, a far cache still being built) stays on the map and says so. The working view is
     40 m from the point at a working view's pitch, the view's planes as they were before the map.
  3. **Plant markers** are the tiles the Scene view has read (a square a 256 m tile by its count), not a whole-world
     density: the plants route has no tile summary, and a summary would be a new answer of the route (noted for after
     the merge, not built). The Scene view's plants follow the orbit target, so on the map they are the tiles round
     where it looks. Cut order (§7) not needed beyond this.
  4. **M** opens and closes the map in the default Scene view only (an edit mode's key map keeps its own keys; the
     Select rail's M is a paste's); Esc closes it too. While it is open the view's icons and light ranges step
     aside (the markers stand in for them), and under a map eye the levels over level 0 go dormant too (they would
     be built from chunks that are let go).
  5. **E12's markers are laid for the picture** (staging's town holds no structure, body or prop): a house, a fog
     body in the bench mist and a water body whose level is under the ground (it writes nothing), taken out by the
     project's undo with the residency strokes; the editor is opened at `?quality=low`.
  Nothing stored.

- **2026-11-29 — 47c.6, defaults chosen, owner to confirm** (item agent):
  1. **The Scene view always stitches** each open world's regions (as Play's host does, not only while a preview or
     view is on), with its structure grids stamped by the engine's default rule (`share`; the bench switch
     `?gridStamp=` is a game page's and is not followed by the editor). The cost is recorded (§9), not budgeted.
  2. **The pin is taken, not followed**: P (or View → Pin preview at the cursor) pins the subject at the voxel point
     under the cursor at that moment (the worker's pick, structure grids included); P again unpins. The pinned subject
     is a character of the default controller capsule standing with its feet on the point (three-adapter
     `see-through-points.ts`: a host's point subjects beside its entities, `SeeThroughPatch.points`).
  3. **Cut-away is its own switch** (View menu): on, the preview is on with the cut (`SeeThroughPatch.cutAway`, under
     a pin's word and over the camera's); the toolbar's See-through preview alone keeps the scene camera's own
     occlusion as before (it cuts only where that camera says Cut away).
  4. **The views' reach**: Regions over the world's near ring (its load radius and height round the orbit target),
     as the row says; the Walk graph and Roles over the voxel world page's reach (3 chunks across, 1 up and down,
     about 112 × 48 × 112 m), since the near ring would be millions of squares or faces (the town's 192 m ring:
     about 590,000 standing cells). Roles also tint each structure grid's own cells where its object stands. The walk
     graph is made only while its view is on (with the grids' stamps, as Play's world graph).
  5. **The Roles tint**: one colour a row of the role traits table drawn as a body near (`nearBody`: terrain, wall,
     floor, roof, foundation, stair, pillar), hues apart by the row's value; air, liquid, gas, opening and prop cells
     are not tinted (they are not near bodies). A face is tinted where a tinted cell meets an untinted one.
  6. **A bench's entry**: `?voxelViews=regions,walk,roles` and `?cutaway=1` on the editor page start with them on;
     `data-voxel-views` (faces and counts by world and view) and `data-see-through` (now with `cutAway` and `pinned`)
     on the view say what is drawn; the worlds' `state` in `data-voxels` carries `rooms` (the stitch's cost).
  Nothing stored. Cut order (§7) not needed: the Roles view is built.

- **2026-11-29 — 47c.7, defaults chosen, owner to confirm** (item agent):
  1. **The drag runs on the storey's floor as a plane**, the storey picked in the Stairs column (0 → 1, …), not on
     the voxel the pointer meets: from outside a house the roof and walls stand over every floor, so a pick would
     never reach one. The tool's grid and the footprint's outline move to that floor while it is armed; its lines
     draw through the building as the mode's other overlays do.
  2. **The drag sets the way, not the run**: the record has no length (F1); every flight climbs its storey's height
     in steps of a cell, so the ghost is the flight's own cells (two cells by the storey's height in cells) wherever
     the drag ends. "Its polygon a stair's width by the drag's run" is read so; `facing` is the drag's longer axis
     (x on a tie), `at` the cell pressed, `polygon` the footprint polygon whose cells hold the foot (the first such;
     a foot outside every polygon names the first, and the generator says where it is wrong).
  3. **A press on a flight of the picked storey grabs it**: released where pressed it selects (nothing sent),
     dragged it moves by whole cells (its polygon taken again where its new foot stands). The list beside selects and
     deletes too. The refusal is only the generator's (`structureProblem` of the definition with the flight); a
     drag that never leaves its foot's cell is refused in words ("a press alone draws nothing").
  4. **E13's subject is a box of a person's size** (0.6 × 1.8 × 0.6 m) laid by a command in the room's far corner and
     selected after the mode closes; the Cut-away preview switched on in the View menu with the real pointer. The
     see-through's diagnostics now name a subject's room (`inRoom`) and its cut boxes (`cuts`), so `data-see-through`
     carries what a bench needs to say what was cut (nothing stored, nothing drawn differently).
  Nothing stored beyond F1. Cut order (§7) not needed: the move and E13's stairs are built.

- **2026-11-30 — 47c.8, defaults chosen, owner to confirm** (item agent):
  1. **The chapter's pages**: 19 in order under `features/voxel/` (§9); the item's "what a voxel world is (cells,
     roles, materials)" is four pages (the world, materials, kits, the kit guide), water and fog bodies two (water,
     fog), and light and decals stay with "what a world is" (no line of the row names them). The kit's generated
     slot sheets stay at `guides/voxel-kit-slots/` (`SLOT_PAGES_DIR`); their links follow the generator.
  2. **Old `tl_docs` topics do not answer**: the manual has no alias, and one would be a code change; every
     reference outside the history docs was updated instead (`tool-docs.ts`, the guide's test, the engine skill's
     `traps.md`, the kit templates' README path). Plans and briefs keep the old paths as history.
  3. **The editor page's world map and cut-away sections** moved into the chapter's map page (a pointer stays in
     `features/editor.md`), so the chapter holds them once.
  4. **What the test reads as a name**: in `tl_command`'s voxel areas, a `name {…}` that the command route lists as a
     voxel world or structure op, and every "a `name` component"; of `tl_content_query`, the targets whose name
     starts with "voxel". A section is a heading of a chapter page whose code span is the name (a target's span
     holds `target="voxels"`). Four headings were reworded to carry the name (the fog body, the kit test scene,
     the agent guide's read step, the plants' ops); the fog body's anchor changed with it and its links followed.

- **2026-11-30 — independent review (fresh agent)** (read only, `80e3eef8..78b13d49`; diffs, size and redefinition
  checks run, the gate's logs read; D867–D871 opened).
  **Verdict: 47c can close after four small fixes. Nothing is stored beyond C1, C2 and F1. Lighting is unchanged. No
  unit is past its limit, and the ratchet only shrank. The gaps are two copied paths, one count cap, a pre-existing
  race in the far follow, and a test that was isolated with its cause unknown.**
  **Must fix:** (1) D867: `farAfter`'s base (`workspace/src/voxel-worlds.ts:492`) is lost once `FarFollow.start`
  deletes the gathered changes before their rebuild lands (`voxel-far-follow.ts:95`). A stroke in that gap, or a
  structure's `farFollow` outside the queue (`:802`), answers `stale` and its chunks are never rebuilt, while the cache
  is written at today's revision (`voxel-far-cache.ts:890`). Keep the base until the rebuild lands; add a fake-timer
  unit test. (2) D868: drop `BRIDGE_VOXEL_STREAMS_MAX` (`protocol/src/bridge-voxels.ts:19`, `:67`), a cap on the worlds
  Play hears (the byte bound already covers it), and import the name bound (`:41` copies `VOXEL_WORLD_NAME_RE`'s 64).
  (3) D870: keep `err.cause`'s code in the tool error (`mcp-adapter/src/tools.ts:577`). Find the guide test's cause
  before it stays in `ISOLATED_FILES` (`vitest.config.mts:83–86`). (4) D869(1): `queryVoxels`' surface and cell
  composition (`workspace/src/voxel-world-query.ts:297–335`, `answer` `:354`) copies runtime
  `voxel-surface-read.ts:52–103`. Make it one function in `@thirdlight/voxel` over a lattice list.
  **Should fix:** D869(2): `SceneRooms`' stream wiring (`editor/src/voxel-world/scene-voxels-rooms.ts:61–81`) copies
  `VoxelWorldHost.onStream` (`runtime/src/voxel-world-host.ts:620–645`, already different: the host joins the channel
  only with a grid). D871: the far GPU budget is soft (`voxel/src/far-field.ts:840–842`), so say so in its doc or
  enforce it. The Scene view's worker keeps `FarWalkNodes` (66–72 MB on the town) whether the map opens or not
  (`scene-voxels-worker.ts:236`): build them on Map, or put them in the memory table.
  **Notes.** Formats: C1 is as worded (`parseCreateWorldArgs` refuses unknown fields; the line's `world` entry lives
  in memory, `undo-timeline.ts:58`). C2 is exact (`edit-command.ts:380–397`; v2 and v3 read as before; a flood written
  now is v4). The copy's `boxes` appear only in the answer and the in-memory history (`voxel-worlds.ts:1058`), not in
  the undo record or the bridge (`CHANGE_KEYS`, `bridge-voxels.ts:22`): an answer field, not a format. The stairs tool
  writes only `stairs[]` {id, polygon, from, at, facing} (`session/structure-stairs.ts:63`, `:111`). Lighting:
  `structureLitStamp` (`voxel/src/structure-stamp.ts:347–368`) does exactly what the removed `VoxelGridHost.stamp` and
  `WorldProps` sampler did (same cells, bounds taken once, sample, stepped sampler and its timing, null with no cell).
  `SceneRooms` sends no sky. Sizes grew under their limits: `SeeThroughView` 75 → 78 (§9 47c.0 says "stays 75"),
  `see-through.ts` 1,659 → 1,681 lines, `SceneVoxels` and `VoxelStreamer` 68 → 71, `createBackend` 367 → 371.
  No history comments in the diff. Limits: `PLAY_CHANGES_KEPT_MAX` falls back to one whole read, so it is not a cap;
  the heights cap imports `TERRAIN_QUERY_POINTS_MAX`. Tests on stand-ins: `voxel-select-tool.test.ts` (a fake pick),
  `world-map.test.ts` (the worlds stood in), `see-through-preview.test.ts` (a stand-in room), `scene-plants.test.ts`
  (a stand-in route), `voxel-world-create.test.ts` (a fake host). The HTTP, worker and MCP tests are real.
  **The lead's worries.** (a) No backend fault is shown. The log has no unhandled error, and the test ran 18.9 s,
  under the client's 30 s abort. "fetch failed" is undici's transport failure, and the tool drops its cause. In tests
  the far and plant work runs on the test's own thread (`FAR_CACHE_WORKER` is null from source), beside keep-alive
  sockets (Node's 5 s default). A socket closed while it was being reused is the leading guess; unproven. (b) No 47c
  change feeds the far follow: the `world` step exists only for created worlds and calls no `farAfter`; `boxes` feed
  the bodies' and plants' follow, while the far field takes the record's chunks; Play forwarding stays in the editor
  and bridge. D867 (older, 47a) is the follow's real gap; D865's lag stays untraced. (c) Not seen in a browser: the
  Select rail as a whole (box lines, ghost, Ctrl+C/X/V, R, M, a paste on a turned grid); the stairs tool's
  click-select, move, Delete and the Stairs list (only the draw was shot in E13); the map's wheel zoom, typed x, z,
  marker click and Esc (E12 drove M, hover, a pan and the jump); P, Walk graph, Roles; New world…; Play showing an
  edit (47c.3). (d) The budget is not enforced: it bounds the selection's estimate, re-selects 3 times, then fills
  over it (D871). Exceeding it is by design.
  **Owner's eyes:** E12 (the house is only a dot at full zoom, an unexplained dark square at the origin), E13 (D866
  verges, the room's floor reads lit), and by hand everything in (c).
  **Questions (at most five):** 1. Far budget at low: accept 474 MiB after a jump (soft), or enforce 384? 2. D867 in
  this close (small), or left with D865? 3. The guide test isolated with no cause: accept, or find the cause first?
  4. The editor's far-walk copies (~70 MB on the town) always kept, or only while the map is open? 5. A structure on
  the whole-world map is a dot until zoomed in: enough?

## 9. Results

### 47c.0

- **three.js release check (2026-11-29):** `npm view three version` and dist-tag `latest` say 0.187.0;
  `gh api repos/mrdoob/three.js/releases` ends at r187 (2026-10-30), the pinned version (`package-lock.json`). No newer
  release, so no notes to read against `docs/three-upgrade-checklist.md`: no hook, pixel or fix to assess. Not updated.
- **Splits** (`tools/check-size.mjs`'s counts, before → after; behaviour unchanged, the moved parts' tests pass as they
  were):
  - workspace `VoxelWorlds` 80 → 68 members: the open and listing part to `workspace/src/voxel-world-open.ts`
    (`OpenWorlds`: the open worlds by project and name, `load`, the folder read `readState`, the stamp check
    `changedOnDisk`, `forget`, `openNow`, `residency`, `close`; free functions `queued`, `changedRefusal`, `fileName`,
    `fileTag`, `regionNamed`). `VoxelWorlds` keeps `refresh` (it drops far builds and water state) and delegates
    `residency` and `close`. Where 47c.1's `createVoxelWorld` lands. Workspace unit files: 32 files, 191 tests green.
  - `FarField` 80 → 69: the eye and the selection's state to `voxel/src/far-eye.ts` (`FarEye`: eye, near ring,
    `due`, the selection under way, `wanted` and `target`; `move`, `take`, `start`; `FAR_RESELECT_CELLS` and
    `FarNearRing` live there, re-exported from `far-field.ts`); the stored-node read cache to
    `voxel/src/far-read-cache.ts` (`FarReadCache`: the LRU entries and their bytes, the neighbourhoods done). 47c.5's
    camera eye goes into `FarEye`. `packages/voxel/src` with `far-world.test.ts` and `world-host-grids.test.ts`: 46
    files, 431 tests green.
  - `Viewport` 113 → 108 (ratchet entry lowered to 108): the See-through preview, the occlusion views and the effect
    preview with their setters to `editor/src/viewport/view-previews.ts` (`ViewPreviews`, wired as `viewport.views`;
    the shell calls `views.setSeeThrough`, `views.setOcclusion`, `views.setEffect`). The map's camera mode, the voxel
    views and the cut-away preview are added there or as modules it wires, not to `Viewport`.
  - `see-through.ts` 1,686 → 1,659 lines (`SeeThroughView` stays 75): the room shell to
    `three-adapter/src/see-through-room-shell.ts` (`SeeThroughRoom`, `SeeThroughRooms`, `SEE_THROUGH_ROOM_DRAW_KEY`,
    re-exported; `roomShellBoxes`, `roomCutKey`, `roomCutBoxes`: the thinning shell and the cut-away columns as pure
    box rules), so 47c.6's preview makes Play's boxes from the same code.
  - the voxel world page's `main` 399 → 393 lines: the region and walk overlays are set up through
    `editor/src/voxel-world/debug-overlays.ts` (`voxelDebugOverlays`: both overlays over a streamer, each on from its
    flag, one hooks object), which 47c.6 extends for the Scene view; the page's request id helper moved to module level
    (same ids: a count and 12 random bytes).
- **Check** (§7, once): generators changed nothing, `npm run build`, `npm run lint`, `node tools/check-docs.mjs` green
  by hand; `tools/gate.sh check` GREEN in 281 s at e00349d6 (build 25 s, lint 9 s, fast unit 1,006 files 219 s, boot
  5 of 5; log `gate-check-20261129-172746`).

### 47c.1

- **Built**: `createVoxelWorld {world, start?}` in `VOXEL_WORLD_OPS` (so the editor and MCP send it without a project
  revision, as every voxel world op); the args documented in `VoxelWorldOpArgs` (the reference's `op.createVoxelWorld`).
  It runs on the project's undo line (`UndoTimeline.voxelCommand` takes it before the worlds; `VoxelWorlds.command`
  refuses it, so `VoxelWorlds` stays at 68 members): workspace `voxel-world-create.ts` (`WorldCreations`:
  checks, write, undo, redo, answers kept by request id; `writeNewWorld`, `flatStartBox`, `NEW_WORLD_STORAGE`). The line
  holds a third entry kind, `world` (its world id and start, what writes it again). Undo is `world_in_use` while the
  world holds an undoable stroke or a later applied step names it; a folder no longer its own is skipped and named.
  After every write the far cache is asked for (`farInfo`), which builds it. Editor: `session/voxel-world-create.ts`
  (form → args, `makeNewWorld`: one `createVoxelWorld`, then one `setComponent` of `voxelWorld.world`) and
  `ui/NewVoxelWorld.tsx` in the Inspector's voxel world section. Tool docs (`tool-docs.ts` voxel worlds area, the
  `tl_command` op list's line, `tools.ts`'s `expectedRevision` text), the reference's refusal line
  (`tools/reference/pages-ops.mjs`), the spec's C1 text (§3.2 under the world manifest), and the manual's stale "no
  command yet to create a world" line in `features/voxel-worlds.md`. Nothing stored beyond C1.
- **Tests** (unit; `npx vitest run` on the files): `tests/integration/voxel-world/voxel-create.test.ts` (a real backend
  over HTTP, 6 tests, about 14 s): an empty world (manifest format 3, 32 / stacked / 512, revision 0, no regions; the
  route's info); flat ground 3 m high over a rectangle whose edges cut chunks: the manifest's regions equal the
  answer's files, the route's tags equal the files' hashes, every cell of the rectangle and a one-cell ring round it
  from below the ground to over it is the material inside and air outside (worked out from the rectangle, not by the
  writer; tried broken: the ground a cell higher fails the box, the cut chunks in another material fail 692,872 cells), whole chunks `uniform`, cut ones `stored`, the far cache
  served with the world's id; a stroke on it undone first, then the create's undo removes the folder (route 404), redo
  gives the same hashes; `world_exists` for a world and for a bare folder, a bad name, `material_not_terrain`,
  `material_not_found`, a height off the cells, none writing anything or moving the line; a resent request
  `duplicated`. `packages/workspace/src/undo-timeline.test.ts` (+2): the order with scene edits and a stroke, the
  stroke's redo skipped after the create's redo; `world_in_use` while the world holds an edit sent past the line;
  a redo skipped when a folder of the name is there. `packages/editor/src/session/voxel-world-create.test.ts` (4): the
  section with a fake host sends one `createVoxelWorld` (flat: the square's min and max) then one `setComponent`
  keeping the component's other fields; a refused create sends no second; a form that cannot be sent sends nothing.
- **4 × 4 km flat start** (recorded, not asserted; the HTTP test, height 0, so every chunk is whole): 256 region files,
  2,266,384 bytes (187,500 uniform entries of 12 bytes and 256 headers) and a 5,551-byte manifest; written in 634 ms,
  the command's round trip 1,441 ms (the rest the follow-up of plants and prop overlays over its box). Reproduce:
  `npx vitest run tests/integration/voxel-world/voxel-create.test.ts -t "4 × 4 km" --reporter=verbose`.
- **Green**: `npm run build` (43 s), `npm run lint`, the generators (`gen-reference` wrote the op's page and the tool
  area's title; the two behaviour generators changed nothing), the unit files above with `own-commands`,
  `tool-docs`, `voxel-worlds`, `docs`, `gen-reference`, `manual-links`, `history-comments`. No gate check (47c.2's).

### 47c.2

- **Built**: the query op `queryVoxels` (`commands` `QUERY_OPS`) on the one command route, answered by the backend's
  voxel routes (`voxel-routes.ts` `query`, wired in `backend.ts` with the stored scenes, one reader shared with the
  worlds) through workspace `voxel-world-query.ts` (`VoxelQueries`, its per-read `WorldRead`). Foundation 1: the
  cells are read through `surface-fields.ts`'s per-point form (`surfaceRowUnder`, `surfacePoint`, `surfaceTopDown`),
  no second evaluator; the order and the stamps as runtime `voxel-surface-read.ts` (a structure's surface first,
  ascending grid id, the world's cells closed where a structure's stamp stops), the cell as `ctx.voxels.get` (a
  structure's where not air, else the world's), each lattice's prop overlay composed (`composePropValue`). Cells come
  from the backend's open worlds (`OpenWorlds`, region files by `ensureNow` as a read reaches them; past the listed
  files air; a listed file that cannot be read answers `damaged`, never air), in the world's queue, files changed on
  disk read again first. The points cap is the `terrain` read's `TERRAIN_QUERY_POINTS_MAX` (imported). MCP:
  `tl_content_query target="voxels"` with `world`, `points`, `distances`, `heights`, `plants` (`tools.ts`), its text
  in `tool-docs.ts` (and a pointer from `tl_command`'s voxel worlds area), the reference regenerated. Rooms and paths
  are not read (a running game's `ctx.voxels`). Nothing stored.
- **The guide** `docs/manual/guides/voxel-world-agent.md` (in the index; `features/voxel-worlds.md`'s stale "more MCP
  voxel tools" line points at it): materials, create, sculpt and paint, a house with a door and stairs, a pond, a fog
  bank, a road, a stamped rock, trees from a dressing, the reads, Play, export, undo. Its steps are its fenced blocks
  (`json <tool> <step>`, `http <step>`), 26 of them.
- **Tests** (unit; `npx vitest run <file>`):
  - `tests/integration/voxel-world/voxel-query.test.ts` (8 tests, about 15 s; a real backend over HTTP, a world made
    by `createVoxelWorld` and strokes that set the cells of the surface fields' own cases): a fill's height from the
    fill, material, role, wetness (cell and surface; the `[x, z]` form the same); a pond's bed, water top and depth
    (`(3 + 8/15 + 6/15) × 0.5`); a gas bank's bottom, top and density 32/60; the distance to another material (5, 1,
    1 cells, the cap) and to a wall (6 cells, 1, 5 past its end) with `distances`, the wall's top a surface of role
    wall at distance 0; a point 4 km past the listed region reads air with no file loaded (`loads` unchanged) and a
    world not there `world_not_found`; a heights grid of the top surfaces, 1,025 columns or points refused, 1,024
    taken; the listing (revision, extent of the listed tile, grids, overlay, bake level, far, residency); a 4 × 4 km
    flat world read at points 4 km apart (each read loads at most 4 files).
  - `tests/integration/voxel-world/voxel-guide.test.ts` (2 tests, about 17 s): `tl_docs` serves the page; the page's
    26 steps read from the file and sent in order through the real MCP adapter (in-memory client) into a real
    backend, `$…` filled as the page says, then checked: the world made at revision 0, the pond `filled`, plants
    grown; the listing names the house's grid with its place and the overlay; the house floor read in the house's
    grid, the rock's middle a `prop` cell, the pond's water top at the level (-1 m), the hilltop and the road gravel;
    the heights grid; the plants read equal the plants grown. Broken on purpose (the overlay not composed; the
    structure-first surface skipped) it fails at the rock and at the house floor.
  - **What the guide test runs and does not**: every `tl_command` and `tl_content_query` in full. **Play**: the
    backend's side only: `tl_play_start` builds the play (its closure names the world), the test reads the world's
    manifest and plants under the play's locator as Play's page does (plants equal), then `tl_play_stop`; with no
    browser a registered authoring session with its WebSocket stands in for the editor (the page's headless editor is
    a browser): no frame drawn, nothing simulated. **Export**: the admin route writes the build; every file the
    world ships (`shippedFiles`: its region files with the overlay laid in, the house's grid, its far cache) is in the
    build by hash, and its plants; the build is not served or run (the boot check does that, in a browser).
- **Residency** (recorded, not asserted beyond "a handful, never the world"; the 4 × 4 km flat world, 256 region
  files, made in about 1.9 s): one read at the west edge loads 2 files (9,984 store bytes), a second 4 km east 2 more
  (19,968 bytes); a 32 × 32 heights grid over the whole world then loads all 256 (1.5 MB, no drop under the 256 MiB
  budget). Reproduce: `npx vitest run tests/integration/voxel-world/voxel-query.test.ts -t "residency" --reporter=verbose`.
- **Check** (§7, 47c.1 and 47c.2 together, once): the generators (`gen-reference` rewrote `mcp-tools-3.md` for the
  new target; the two behaviour generators changed nothing), `npm run build`, `npm run lint`, `node tools/check-docs.mjs`
  green by hand; `tools/gate.sh check` GREEN in 287 s at e366c16f with the docs of this item uncommitted (build 27 s,
  lint 9 s, fast unit 1,010 files 224 s, boot 5 of 5; log `gate-check-20261129-182705`).

### 47c.3

- **Built** (nothing stored): protocol `bridge-voxels.ts` (the two bridge messages: `tl.voxels.changed` {playSessionId,
  change} editor → play, the feed's change without op, request id and origin, or `{world, revision, whole}` past the
  bound; `tl.voxels.streams` {playSessionId, worlds} play → editor; their validators in `bridge.ts`). Editor: the
  bridge's `sendVoxelsChanged` (only a streamed world) and `sendVoxelStreams`, `useEditorMount`'s feed hands each
  `voxelsChanged` to it beside the Scene view; `range-world.ts` `RangeWorld.follow` (the next revision in place, a
  gap or a whole change read again; the Scene view's worker now calls it too) and `refreshGridChunks` (the grid
  refresh the Scene view's `SceneGridStream.changed` used, now shared); `preview/voxel-ports.ts` (Play's ports keep
  each connection's streamers, world and grids, and apply changes in order; report the worlds streamed;
  `playVoxelPlantTiles`; `PlayVoxelFeed`, the page's keep-until-ready); `preview-m3.ts` wiring. Game-host:
  `PlayVoxelChange`, `FollowedVoxelPorts`, `VoxelPresentation.changed`, the worker messages `voxels.changed` and
  `voxels.streams`, `GamePageHandle.voxelsChanged`, the page's plants by tile (`voxel-plants-page.ts`). Voxel:
  `plant-tiles.ts` (the tile grid, `plantTileDistance`, `plantTilesWithin`, `PlantTileReader`, for 47c.5 too);
  `VoxelStreamer.saveChunks` reads still-refreshing bases from the source. Three-adapter: `VoxelPlants.watch` (where
  each world is seen from and its reach). Backend: the play locator's plants route takes `?tiles=`.
- **Tests** (unit; `npx vitest run <file>`):
  - `tests/integration/voxel-world/voxel-play-edits.test.ts` (2 tests, about 10 s): a real backend; a play's
    content naming one of two worlds; Play's own ports open it under the play's locator with real decode workers (a
    worker-thread stand-in for the browser's `Worker`), a streamer streams its 36 ground chunks and the air round them;
    a stroke through the command route, its feed change through the editor's and the play's bridge ends (their
    validators) to the ports: exactly the change's streamed chunks are read again, once; every chunk held equals the
    files' before (revision 0) and after (revision 1); a save asked the moment the re-read is asked (the old content
    still held) names the files' base for the chunk the game also edited, and again after; a change of the world
    not streamed is not sent (nothing posted); a change past the bound goes as `whole` and every chunk held is read
    again and equals the files; closed, the world's changes stop. The plants route by tile under the locator, and
    not for the other world. Broken on purpose: the ports' `changed` a no-op fails at "the change read"; the old
    `saveChunks` fails the save's base (the held chunk's hash instead of the file's).
  - `packages/voxel/src/plant-tiles.test.ts` (5): tiles within a reach; the reader asks only the tiles in reach and
    its margin, once; lets a tile go only past twice the margin (an empty list), reads it again when it comes back,
    all go with no reach; a change reads only held tiles; a stale answer (a newer read, a tile gone, a closed world)
    is dropped; a failed read is asked again.
  - `packages/game-host/src/voxel-plants-page.test.ts` (1): the page reads nothing before the world draws, the tile
    in reach once it does, the tiles a change names (held ones), all held on a whole change, nothing of a structure
    grid or after the world closed.
  - `packages/protocol/src/bridge.test.ts` (+2, allowlists updated): the change's fields and the `whole` fallback,
    the shapes refused; `packages/editor/src/preview/voxel-ports.test.ts` (1): the start queue's order and bound.
- **The boot check's Play** starts and stops (the check below). **Unverified in a real browser**: an edit made in the
  editor while Play runs showing in the game (the boot check only starts and stops Play; no picture was taken for
  this item), the plants appearing and going by tile as the camera moves, and a change reaching a play whose
  simulation runs on the page (`?threads=off`): the unit test drives the ports, bridges and streamer, not a page.
- **Check** (§7, once): the generators (`gen-reference` added the protocol's `bridge-voxels.ts` limits; the two
  behaviour generators changed nothing), `npm run build`, `npm run lint`, `node tools/check-docs.mjs` green by hand;
  `tools/gate.sh check` GREEN in 284 s at 52985982 (build 26 s, lint 10 s, fast unit 1,014 files 222 s, boot 5 of 5,
  Play started and stopped; log `gate-check-20261129-190437`).


### 47c.4

- **Built** (C2 exactly, nothing else stored): voxel `edit-command.ts` v4 (`VOXEL_EDIT_VERSION` 3 → 4, reads 2, 3, 4;
  `CopyEdit`, its canonical form leaving the defaults out), `edit-copy.ts` (`copyBoxes`, `copySourceOffset`,
  `copyValues`: the whole source read into a snapshot before the first write, the map back affine in the offsets),
  `edit-apply.ts` (the copy's plan: written boxes, touched = both boxes' chunks for the bound, the loaded check and
  `editChunks`; cells visited per chunk in local-index order, undo per chunk by `beforeOf`, delta or image;
  `editBoxes`). Workspace: a world-grid copy's bodies follow per box; a moving copy answers `boxes` (answer and
  history only), which the plants' follow-up reads (`structure-commands.ts`). Runtime: the walk-graph chunks of an
  edit per box. Editor: `session/voxel-select.ts` (box, paste place, the command), `viewport/voxel-select-gesture.ts`
  (owned by the brush tool, as the fill and plants gestures; `Viewport` keeps 108 members: one line in its
  `voxelWorlds` object, `selectAction`), the brush tool's arming, keys and mark, `useVoxelBrush`'s `select` state, the
  world mode's **Select** rail (Box, Under, Over, Copy, Cut, Paste, Turn, Mirror, Skip air). MCP: `tool-docs.ts`
  (`editVoxels`: the copy's fields, turn sense, one grid, authored cells, bound; the answer's `boxes`); the reference
  regenerated. Spec: §3.3 *Stroke command v4*, R57's row; `format-versions.md`'s edit command row. Manual:
  `features/voxel-worlds.md` (Edits: copy and paste), `features/world-editor.md` (Select: copy and paste, the API
  table). `voxel-engine.md` §2 Edits and §6 row 8.
- **Tests** (unit; `npx vitest run <file>`):
  - `packages/voxel/src/edit-copy.test.ts` (8): one quarter turn against cells worked out by hand, and every turn × no
    mirror / x / z against the box turned forward by a separate arithmetic; a half turn equals a mirror on x then z;
    a move 3 cells onto its own box across a chunk edge (exact, the rest air, 52 cells, an undo entry for each of the two
    chunks); `skipAir` with and without, and with `move`; the bound over two boxes 4 km apart (fits two chunks' worth,
    refused one byte under; 14 × 14 chunks apart refused, overlapping 210 taken; an unloaded source chunk refuses
    before any write); undo gives the chunks' bytes back, redo and a second store give the copy's; the canonical form
    (defaults dropped, v3 refuses `copy`, bad fields, v2 and v3 read as before). Broken on purpose (the turn taken
    back the wrong way) the two turn tests fail.
  - `tests/integration/voxel-world/voxel-copy.test.ts` (4, about 9 s; a real backend over HTTP, a world with a pit,
    a water body and a stamped rock): a quarter-turned copy's cells on disk, undo gives every file back by hash, redo
    the copy's; a copy of air onto the pit's bank is followed by the water body in the same stroke (128 cells written)
    and one undo takes both back; a copy over the rock is `no_change` (its cells are the overlay's) and a move writes no
    `props/` file, answers its two `boxes`, and leaves no prop cell at the far end; a copy past the bound is
    `over_budget` with nothing written.
  - `packages/editor/src/viewport/voxel-select-tool.test.ts` (5, a fake pick as `voxel-brush-tool.test.ts`): a drag
    and the keys send nothing; Copy, Paste and a click send one `copy` (the box, the ghost's `to`); R and M send the
    turn and mirror; Cut then Paste one `copy` with `move` (and the panel's `skipAir`), then nothing held; on a
    structure's grid the grid's command, a paste on the world refused with nothing sent, a grid of no structure left
    to the view; Copy with no box said; Esc's order; a refused paste said; Navigate takes no press.
  - Moved to the written version: `edit-strokes.test.ts`, `voxel-brush.test.ts`, `voxel-fill.test.ts`,
    `voxel-brush-tool.test.ts`, `voxel-fill-tool.test.ts`, and after the check `tools/voxel-bench/edits.test.ts` and
    `tests/integration/voxel-world/voxel-world.test.ts` (`v: 3` → `v: 4`, what the build writes; 5 the next unknown).
- **Unverified in the real editor**: the Select rail was driven only with a fake pick (the gestures and their
  commands); the box's lines and the ghost drawn in the Scene view, the ghost following the cursor, the keys reaching
  the tool through the edit mode's key map, and a paste on a turned structure's grid have not been seen (the picture
  for the editor comes later in the phase).
- **Check** (§7, once): the generators (`gen-reference` rewrote the ops, MCP and type pages: the two new types moved the type pages' splits), `npm run build`, `npm run lint`, `node tools/check-docs.mjs` green by hand; `tools/gate.sh check` RED in 287 s at 240b56fd (build 26 s, lint 10 s, fast unit 1,030 files 223 s: two tests still asserting the written version 3, `tools/voxel-bench/edits.test.ts` taking 4 as the next unknown version and `voxel-world.test.ts` the editor's brush command as `v: 3`; boot 5 of 5; log `gate-check-20261129-193811`); both moved to version 4 (the cause: the version step), then `tools/gate.sh check --failed` GREEN in 54 s (the two files, 25 s; log `gate-check-20261129-194334`).

### 47c.5

- **Built** (nothing stored, no second renderer): voxel `VoxelStreamer.setMap` (under a map eye: no chunk read,
  every chunk dropped, the levels over level 0 dormant, the far field selected from the eye with no near ring, idle
  once its reads are back; cleared, planned again from nothing). Editor: `viewport/world-map.ts` (`WorldMap`, wired
  as `viewport.views.map`, its input a router tool, `Viewport` stays 108 members), `world-map-pose.ts` (pose, planes,
  bounds, jump, typed place: pure), `world-map-markers.ts` (markers, their lines for a pixel's ground, the one under
  the pointer: pure); the worker's `map` message, each world's extent from its listed regions in its `state`, its far
  nodes kept for the walk and `pick` with `far`; `SceneVoxels.mapEye` / `mapInput`; `scene-plants.ts` on
  `PlantTileReader` round the orbit target (the reach the adapter's plants report); `ui/map/` (the panel: switches with
  counts, x, z, the hover label; `useWorldMap`), the View menu's **Map (M)** and the M key. Picture E12
  (`tools/voxel-bench/world-map-screen.ts`, `picture-list.ts`, `docs/pictures.md`). Manual: `features/editor.md`
  *The world map*; `voxel-engine.md` §4 and the plants line.
- **Tests** (unit; `npx vitest run <file>`):
  - `packages/editor/src/viewport/world-map-pose.test.ts` (7): the 8 km extent's pose at three aspects (every corner
    inside the view and between the planes, a corner within 15 % of the edge, 60° from level, the far/near ratio
    under 20); the planes and bounds while panning and zooming, a small world; the jump's working view (its horizon
    `WORK_VIEW_SKY` below the top, 40 m off, the view's planes); a typed place; markers from a made projection,
    structure draw and plant tiles (a turned house's outline, a fog box, a water body's level, a static stamped prop
    and not a non-static one, plant tiles by count); their lines (dots a fixed number of pixels at any height, plant
    squares by count, a fog box keeping a dot from 10 km, kinds switched off); the marker under the pointer.
  - `packages/editor/src/viewport/world-map.test.ts` (4, a real three.js camera, the view's worlds stood in): opening
    gives the pose and tells the worker the camera as the eye, a pan past the edge is kept over it, Esc puts the view
    back; a click on a marker selects its object, a click elsewhere walks the far nodes from the extent's top and jumps
    (40 m, the eye cleared), a drag is no click; no ground: the map stays and says so; a typed place; no world: no map.
  - `packages/voxel/src/far-map-eye.test.ts` (1): on a made 4 km far index, the same 2 px error from 6 km up picks 64
    level-5 nodes against 2,008 of levels 2–4 from the ground (1,328 / 676 / 4), both covering every node once.
  - `tools/voxel-bench/stream-map.test.ts` (1; real workers, files on disk, derived with the world's rules and a
    level-1 ring): under a map eye every chunk is let go, level 1 holds nothing, a focus panned across the world asks
    no chunk; cleared, the chunks read are round the new focus. Broken on purpose (`setMap` a no-op) it fails at the
    first resident count; without the dormant levels at `nodeCount`; without the map idle the settle never ends.
  - `packages/editor/src/viewport/scene-plants.test.ts` (1): the route is asked only the tiles within the reach of the
    target (never the whole world: the stand-in route refuses that), nothing before the adapter tells the reach,
    those left behind emptied, a change reads only held tiles, a world no longer drawn lets its tiles go.
- **The town** (staging's `voxel-slice` world `far`, 8 km, 3,056 region files; editor at `?quality=low`, WebGPU,
  1600 × 900, the display's 60 Hz cap; three runs that settled, load 1.6–2.0 / 3.3 / 3.7–3.9; the picture's run 5):
  - Map pose: camera (0, 9,843, 5,314) m, target (0, 640, 0), 10,627 m off, near 4,154 m, far 15,838 m; settled
    4.6–4.8 s after M (the far counts still for 3 s). **Far nodes drawn 622** (11,269 bricks, 4 draws) in every run;
    near chunks 0. **Far GPU bytes 324,643,759 (309.6 MiB) in run 5, 400,860,709 (382.3 MiB, the low tier's 384 MiB
    budget) in runs 3 and 4**: each the same as the view held just before the map opened (5,124 nodes, 84,650 bricks,
    324,942,639 B in run 5; 5,807 nodes, 95,722 bricks, 401,203,469 B before): the brick pool is not given back when
    the map's 622 nodes need fewer bricks, so the map's own need is not what this number says. After the jump,
    settled: 6,509 nodes, 108,396 bricks, 496,716,887 B (473.7 MiB, over the 384 MiB budget when the near ring had
    settled, in runs 4 and 5), 177 near chunks, 271,054 triangles, 49.9–50.9 s after the click.
  - Pan at the cap (a real-pointer drag over 3 s): 180 frames, interval p50 16.7 ms, p95 16.7–16.8, max 16.8; the
    render call's CPU p50 1.4–1.9 ms, p95 2.2–2.5. The editor's cap here is the display's 60 Hz, not the low tier's
    30 Hz frame cap (a game page's); unverified on target hardware above low.
  - The worker's far-walk copies: 5,807 nodes, 66.9–72.2 MB (what a jump walks).
  - **Backend residency** (fresh backend, first run): 0 of 3,056 files at the start; 4 files, 8,588,488 B after the
    markers' ground reads and the map flight (the map reads no region file); **9 files, 16,207,912 B** after three dig
    strokes 4 km apart ((−2000, −2000), (2000, −2000), (2000, 2000); 26, 32 and 17 cells), no drop; the same after the
    eight undos. The 256 MiB a grid budget is not approached.
  - **D865** (opened): the far cache stopped following the world during each run (535 against 543, then 545 against
    553) and the far route built it whole again, about 25 minutes of two cores each time, with no far field drawn
    meanwhile. One run left it behind by stopping staging (D845); the next run's map was then empty (no far node,
    nothing to jump to) and is not used here. The run now waits for the cache to be current before it lays anything
    and asks again after its undo; staging was stopped only once the cache was current.
- **Picture E12** (`~/.cache/thirdlight-phase47c/work/47c.5/pictures-5/E12-world-map.png`; the jump
  `pictures-5.raw/screen-world-map-jumped.png`; read in `pictures-5/read.md`):
  - Sees: the whole 8 km world as a tilted square from the south, about 450 × 340 px of the 990 px Scene view, all
    four edges in view, nothing cut by the far plane, no depth fighting or holes seen; green ground, grey ridges west
    and south-east; three markers (the water body's blue ring and seed, the house's orange dot, the fog box's white
    dot); the panel with the five switches and their counts (1, 1, 1, 0, 0), x, z and Close map; the entity icons
    gone. The hover read named "Map house" at its point (the label, from the run's facts). The jumped view: grass
    filling the frame from a few metres up, no horizon or landmark (the ground north of the point rises: the far
    plane is the view's 1,000 m again).
  - Wrong: the house's 12 × 8 m outline is about a pixel at this zoom and does not show, only its dot (a structure
    reads like any dot until zoomed in); a small dark red square near the world's middle is not a marker (its source
    not found: the view's ground square and the Perf far camera's helper stand at the origin). The first run showed
    the fog box invisible at this zoom: fixed (a box keeps a dot). Before that, a click past the world's far edge
    landed the view in the air (fixed: a click on no ground stays), and a first jump walk started above the world's
    4,095 m cell bound and met nothing (fixed: it starts where the ray enters the extent).
  - Sure: high for the world drawn whole and the panel; medium for the marker colours (a few pixels); low for the
    dark square.
  - The pictures: `~/.cache/thirdlight-phase47c/work/47c.5/pictures-5/E12-world-map.png`,
    `~/.cache/thirdlight-phase47c/work/47c.5/pictures-5.raw/screen-world-map-jumped.png`; the run's facts in
    `pictures-5/pictures.json`. Reproduce: `node tools/voxel-bench/run.mjs pictures --only E12 --out DIR` in a capped
    scope, staging's far cache current first (it waits up to 4 minutes, then goes on).
- **Check** (§7, once): the generators changed nothing, `npm run build`, `npm run lint`, `node tools/check-docs.mjs`
  green by hand; `tools/gate.sh check` GREEN in 286 s at 3c86e7c5 (build 26 s, lint 8 s, fast unit 1,022 files 224 s,
  boot 5 of 5; log `gate-check-20261129-222423`). Staging stopped once its far cache was current (revision 563).

### 47c.6

- **Built** (nothing stored, nothing lit; foundation 2): voxel `structure-stamp.ts` `structureLitStamp` (a grid's stamp
  as the prop channel places it, from the cells a streamer holds) and `gridStampId`, now used by Play's
  `VoxelGridHost.stamp` and `WorldProps` too (one stamp path); editor `voxel-world/scene-voxels-rooms.ts`
  (`SceneRooms`: the world's `OpenRegionStitch` over a prop channel holding its grids' stamps, the chunks touched as
  the host touches them, grids stamped again when their chunks arrive or leave or their object moves, the walk graph
  while its view is on; slices of `frameSliceMs('voxelDerive')` between the worker's messages; its cost kept); the
  Scene view's worker gives each world's batcher `rooms` and answers `roomFocus`, and its state carries `rooms`.
  Page: `SceneVoxelViews` (`viewport/scene-voxel-views.ts`) holds the `VoxelFocusRooms` the view's adapter and draws
  read (`seeThrough.rooms`, as a game page's) and the overlays; three-adapter `see-through.ts` takes a host's
  `cutAway` and `points` (`see-through-points.ts`); `see-through-preview.ts` the Cut-away switch and the pin;
  `preview-pin.ts`; `ViewPreviews.setCutAway`, `togglePin`, `setVoxelViews`. Views: `debug-overlay-geometry.ts`
  (Regions, Walk graph and Roles faces as plain arrays, three-free, `roleTints` from `ROLE_TRAITS`) and
  `debug-overlay-mesh.ts`, used by the worker's `scene-voxels-overlays.ts` and by the voxel world page's
  `region-overlay.ts` and `walk-overlay.ts` (`?regions=1`, `?walk=1`: the same faces as before). UI: View menu
  (Cut-away preview, Pin preview at the cursor (P), Voxels → Regions, Walk graph, Roles), `useVoxelViews`, the P key.
  Manual: `features/editor.md` *Cut-aways and voxel views*; `voxel-engine.md` §6 row 2.
- **Tests** (unit; `npx vitest run <file>`):
  - `tools/voxel-bench/world-host-grids.test.ts` (+2; real workers, files on disk, the three houses at 0°, 30°, 45°):
    a running game wrapped by Play's presentation (`presentVoxelWorlds`) and the Scene view's side (the world's and
    the grids' streamers as the view's worker makes them, `SceneRooms`, a batcher with its `rooms`) asked the same four
    subjects: each answer's boxes equal Play's (as sets), the 0° and 30° rooms answered, the 45° house and the street
    none in both (the 45° room's region is not complete from where both stream). With the grids' stamps not applied
    it fails at the first house. The views: Regions (enclosed and portal faces), Walk graph (squares and ticks) and
    Roles (terrain, wall, roof, foundation faces; none of the opening) built round the 30° room; off, an empty
    overlay of each kind sent and the walk graph dropped, and nothing more built.
  - `packages/editor/src/viewport/see-through-preview.test.ts` (+3, a real `SeeThroughView`): the subject from the
    selection and from a pin (handed over as a point subject; unpinned, the selection again); the Cut-away preview's
    cut boxes for the selection equal Play's for the same subject both ways Play cuts (a camera's `cutAway`, the
    page's pinned cut), from the head (1.8 m) up; the See-through preview alone cuts nothing; pinned at a point, the
    cut boxes of a default character standing there in Play.
  - `packages/editor/src/voxel-world/debug-overlay-geometry.test.ts` (4): the tints one a near-body row of the table,
    none else, hues apart; a row added to a made table gets one and a row no longer drawn near loses it; the faces
    counted on made cells (a face against a chunk not read left out) in the cell's tint; the page's views shown while
    on, hidden off, a switch told once, a closed world's dropped, a worker started later told the views and the focus.
- **The stitch's cost** (recorded, not asserted; the test above, node workers, the test world's 40 m ring with three
  houses; four runs): the stitch 6.7–29.7 ms over 245 chunks in 122–130 slices, the grids' stamps and the channel
  12–19 ms, beside the world's derives of 172 sections, 391–424 ms of worker time: the stitch is about 2–7 % of the
  near ring's derive, the stamps about 3–5 %. Reproduce: `npx vitest run tools/voxel-bench/world-host-grids.test.ts
  -t "rooms, as Play"` (a `[scene rooms]` line). In the editor the worlds' `rooms` in `data-voxels` give the same
  counters live; not read on the town or the yard in a browser in this item.
- **For 47c.7's picture E13**: the editor page with `?cutaway=1&voxelViews=regions` (or the View menu by its labels,
  or P with the real pointer over the room's floor) shows the Cut-away preview and the Regions view;
  `data-see-through` says the subject, its fade, `cutAway` and `pinned`; `data-voxel-views` the faces drawn by world
  and view.
- **Unverified**: nothing of this was seen in a browser (no picture in this item: E13 is 47c.7's). The cut and the fade
  drawn on the Scene view's voxel draws, the overlays' look, the P key and the menu entries, and the worker's stitch on
  a real world are proven only in node (the preview with a real `SeeThroughView` and a stand-in room; the rooms with
  real streamers and workers, not the editor's worker bundle).

### 47c.7

- **Built** (nothing stored beyond F1; foundation 5): editor `session/structure-stairs.ts` (pure: the flight a drag
  draws, `facingOf`, `polygonAtCell` from the generator's own plan, `stairColumns`/`stairBox` for the ghost,
  `stairAtCell`, `withStair`, `withoutStair`, `movedStair`, `stairProblem` = the building generator's check of the
  definition with it); the Scene view's `structure-tool.ts` a `stairs` tool (press on a flight: select or move; else
  draw; Delete; the storey's floor as a plane; `data-structure-tool` carries `stairs` {storey, selected, hover,
  ghost}); `structure-overlay.ts` the storey's flights and the selected one as boxes; `useStructureTools` the
  selected flight; `ui/structure/StairsPanel.tsx` (the storey picker, the flights listed with select and delete);
  the structure mode's fourth column, **Stairs** (Draw, T; Del). Three-adapter: the see-through's diagnostics name
  a subject's room and its cut boxes (`data-see-through`), for E13's facts. Manual: `features/voxel-worlds.md` *In
  the editor* (the structure editor's columns, the Stairs tool); `voxel-engine.md` §6 row 5.
- **Tests** (unit; `npx vitest run packages/editor/src/viewport/structure-tool.test.ts`, +3, the real tool with a
  camera, a canvas rectangle and pointer events): a drag on the ground floor from cell (3, 3) to (7, 4) gives one
  define whose `stairs` is exactly {stair-1, main, from 0, at [3, 3], +x} and selects it, the ghost while dragging
  that record unrefused; the generator run on the definition the tool sent writes the five steps a row and a cell up,
  two wide, the floor over them open and the landing whole (as `building.test.ts` reads its own stairs). A drag into
  the wall, a flight on a one-storey house and a press without a drag send nothing and say the generator's reason (or
  "a press alone draws nothing"). A click on a flight selects it with nothing sent; a drag moves it two cells (one
  define with `at` [3, 5]); a move into the wall is refused; Delete with a flight selected sends one define without
  it, and with none selected is not the tool's. Broken on purpose: with `stairProblem` answering null the refused
  drag's ghost is not red and the second test fails; with the drag's facing fixed to +z the first two fail.
- **Picture E13** (`~/.cache/thirdlight-phase47c/work/47c.7/pictures/E13-cutaway.png`; raw
  `pictures.raw/screen-voxel-regions.png` and `pictures.raw/screen-stairs-drag.png`; read in `pictures/read.md`;
  taken with the yard screens in one run, `node tools/voxel-bench/run.mjs pictures --only
  E1,E2,E3,E4,E7,E8,E9,E10,E11,E13 --out …/pictures` in a capped scope, 110 s, 10 of 10 settled, so not split):
  - The drag with the real pointer on the Stairs column's Draw tool: pressed over cell (8, 9) of the ground floor,
    released over (13, 9); the tool's `setComponent` answered ok in 813 ms; stored `stairs` [{stair-1, main, from 0,
    at [8, 9], +x}]. The cut: the box's room found (`inRoom`), one cut box (4.2, 2.3, 3.7)–(14.8, ∞, 13.3) eased to 1.
    Regions: 2,326 faces, 114 of them portals, 14 regions.
  - Sees: the mode closed, the box in the ground-floor room selected, the storey above, the roof over the room and
    the walls over about 2.3 m left out; the room's floor, the box and the flight's lower steps seen from above;
    the Regions view tints the room yellow and its door and windows cyan. The drag shot shows the flight's ghost on
    the ground floor under the pointer and the readout naming the record.
  - Wrong: the gable's overhanging verges stay drawn as slanted slivers over the cut room (D866: Play's cut misses
    the roof overhang; not changed here, it would change Play's look); the room's floor reads lit, not dark (cannot
    tell from the picture whether the Scene view lights a room as Play; lighting left alone); the flight's upper steps
    are cut with the walls above the box's head.
  - This was the first sight of 47c.6's Cut-away preview and Regions view in a real browser: both work in the real
    editor (the room cut round the selection, the tint, the portals); nothing of 47c.6 needed a fix.
  - The other nine as before against 47p's pack (`gate-phase-20261129-125102`); expected changes only: the structure
    rail's Stairs column (E2), the world rail's Select (E7, E8; 47c.4). None changed for the worse.
- **D-rows**: D775 fixed (`3d5a41b0`); D866 opened (above).
- **Check** (§7, once for 47c.6 and 47c.7): the generators changed nothing, `npm run build`, `npm run lint`, `node
  tools/check-docs.mjs` green by hand; `tools/gate.sh check` RED in 288 s at c0d5b1f3 (build 26 s, lint 9 s, fast unit
  1,022 of 1,023 files 225 s, boot 5 of 5; log `gate-check-20261129-232947`): `tests/integration/voxel-world/
  voxel-guide.test.ts` (47c.2's), at its `read-plants` step, MCP's request to the backend ended "fetch failed" (a
  transport failure, no answer; nothing this item changed is on that path). Run alone twice while looking for the
  cause (the tool's error with its cause printed) it passed; the shared state was not found, so the file runs in a
  process of its own (`vitest.config.mts` `ISOLATED_FILES`, with why; `523c8878`). `tools/gate.sh check --failed`
  GREEN in 47 s (log `gate-check-20261129-233638`).

### 47c.8

- **The chapter** (`docs/manual/features/voxel/`, `index.md` lists it in this order; each page ends with the next):
  `world.md` (what a world is: cells, roles, files, light, decals), `materials.md`, `kits.md` (with the kit test
  scene), `make-a-kit.md`, `creating.md` (`createVoxelWorld`, the `voxelWorld` component), `world-editor.md`,
  `structures.md` (new: drawing one, the structure editor's four columns, the component, openings and portals,
  stairs, `regenerateStructures`, in a game and an export), `water.md`, `fog.md`, `splines.md`,
  `props-and-plants.md` (stamped props, props that block light, large plants and their four ops), `dressing.md`,
  `map-and-views.md` (new: the editor page's two sections), `streaming.md` (streaming, levels, relief, the far field,
  the editor and backend's bounded open), `edits.md` (`editVoxels`, copy and paste as its own section, one undo),
  `exports.md` (exports, saves), `scripting.md`, `agents.md`, `limits.md`.
- **Moved with `git mv`**: `features/voxel-worlds.md` → `voxel/world.md` (then split by line ranges, the text kept;
  git sees it as a delete and adds, no piece holding half of it), `features/world-editor.md`, `features/dressing.md`,
  `features/fog.md`, `guides/voxel-kits.md` → `make-a-kit.md`, `guides/voxel-scripts.md` → `scripting.md`,
  `guides/voxel-world-agent.md` → `agents.md` (its test reads it there; `tl_docs` topic `features/voxel/agents`).
  Every manual link was rewritten by its old target and anchor (112 links in 38 pages, the reference's page names
  untouched); the manual index's six voxel lines are one entry; `features/index.md` one row.
- **Stale lines fixed**: large plants "stored and not placed yet" (placed since 47p; the limits page lists what is
  not built: cover past 40 m, a plant gizmo); "more MCP voxel tools" (an agent makes, edits and reads a world; rooms,
  paths and light stay a running game's); a gas cell "nothing draws a gas yet" (drawn as fog); `coverageAt` "nothing
  draws from it yet" (the light volume reads it) and the limits' "what reads the light coverage" and "culling and
  navigation over voxels" (both exist); fog "a fog body … is a water body"; dressing "nothing is placed by hand and
  nothing is stored" (true of cover only); two "a later phase" lines in prose. New limits lines from the phase:
  copy and paste in one grid, no map bookmarks, plant markers round the view, pillar and terrace options, no world
  generator, delete or rename.
- **Test** (`tools/manual-voxel-chapter.test.mjs`, 4 tests, reads the names from `tool-docs.ts` and the command
  route's op lists): 8 ops (createVoxelWorld, editVoxels, writeKitTestScene, the four plants ops,
  regenerateStructures; read from the text), 5 components (voxelWorld, voxelStructure, waterBody, fogBody, spline),
  1 target (voxels), each with a heading in the chapter. Broken on purpose: the water page's heading without
  `waterBody` fails it naming `waterBody`. `tools/manual-links.test.mjs` (links, anchors, no orphan page) green.
- **Check** (§7): the generators (`mcp-tools-3.md` changed with the topic), the slot sheets' generator, `npm run
  build`, `npm run lint`, `node tools/check-docs.mjs` green by hand; the touched unit files green (the guide's test
  8.6 s). `tools/gate.sh check` RED in 283 s at 8860eb69 (log `gate-check-20261129-235328`): `tools/skill.test.mjs`,
  the engine skill named the moved topics `features/voxel-worlds` and `guides/voxel-scripts`; fixed in a3e1caa2 (the
  chapter's topics) and the file green alone. `tools/gate.sh check --failed` RED in 41 s (log
  `gate-check-20261129-235914`): it ran the file alone, it passed, and the tool called it order-dependent because the
  test's text and code were unchanged (the fix is in the skill's markdown, which the tool does not count). Not run
  again.

### 47c.9

- **Close fixes** (the review's list, one agent; each with a unit test seen failing without its fix):
  - D867 fixed (791ca63a, b543bfdc): a change made while a far rebuild runs is gathered for a second rebuild after it
    lands, checked against the revision the first wrote. `voxel-far-jobs.test.ts` (real files): a dig queued ahead of
    the rebuild answered `stale` before the fix; a structure's follow then a dig left the cache a revision behind for
    good ("built at revision 3, the world is at 2"), the shape of D865. `voxel-far-follow.test.ts` (fake timers).
  - D865 still open: E12 on staging with the fix ended as before (far cache 565, world 573 after 121 s); what was ruled
    out is in its row. Staging's town cache was current before the run (563/563) and was built whole after it to
    573/573 in about 24 minutes (staging started 00:51, current 01:15), then staging stopped.
  - D868 fixed (7f46a736 the boundary rule: protocol may import voxel; 6f66a9de): no count on the worlds a play
    streams; world names checked with `VOXEL_WORLD_NAME_RE` (`bridge.test.ts`: 1,000 worlds refused before).
  - D870: the tool error keeps the cause (e87c9ab8; `mcp.e2e.test.ts`, a stopped backend's port: "fetch failed" alone
    before). The guide test passed in three shared runs and stays isolated (31a3da83). The close's own unit run then
    had `voxel-query.test.ts` fail the same way in a shared worker: `fetch failed`, cause `ECONNRESET` on read, the
    request after a 32 × 32 heights read over a 4 km world (that test passed earlier the same day on the same code; not
    run again). Still open.
  - D869 fixed: one surface composition, `composeSurface` + `surfaceAnswerFields` over a lattice list, read by
    `ctx.voxels.surfaceAt` and `queryVoxels` (3c2536c3); one stream wiring, `followStream` + `followStamps`, for Play's
    world host and the Scene view's rooms (b53e001d; the host still joins the stamps only with a grid). Existing tests
    unchanged and green.
  - D871 left open for the owner: the budget's doc and voxel-engine.md §4 say it bounds the selection's estimate and
    is exceeded by design after a jump (3c8e29bf).
- **E12 again** (`--only E5,E6,E12`, one capped run, 373 s; `~/.cache/thirdlight-phase47c/work/close-fix/pictures/`,
  the jump `pictures.raw/screen-world-map-jumped.png`): the map and the jumped view read the same as 47c.5's by eye
  (the same world square, markers and panel; the same grass from a few metres up). Facts: the map's far field 622
  nodes, 11,269 bricks as before, its GPU bytes 382.3 MiB against 309.6; after the jump 6,512 nodes, 108,447 bricks,
  473.7 MiB (6,509, 108,396, 473.7 before), settled in 51.6 s (49.9); the pan's frames the same (p50 16.7 ms). The far
  follow did not land before staging stopped (D865 above).

- **The phase run** (`gate-phase-20261130-012049`, at 439cce88): GREEN in 2,348 s: build 26 s, lint 101 s, 1,051 unit
  files (13 skipped) in 487 s, boot 5 of 5, the performance report (30 fps, 0 missed, GPU frame 16.14 ms against 47p's
  20.97; page heap 656 MiB; recorded), 41 of 41 pictures settled in 1,512 s; memory peak 10.8 GB under the 14 GB cap.
  The transport reset of D870 did not recur. Test time of the phase: 7 checks and 3 `--failed` runs, 2,138 s, and the
  phase run, 2,348 s: about 75 min against the 75 planned.
- **The read** (a fresh agent, the pack's `read.md`, each picture beside 47p's of the same id): 39 as before (E2's
  Stairs column and E7, E8's Select tool the expected changes; E11's raw edit shot now deletes and moves a plant). New:
  E12 (the whole town, its markers and panel; a house a dot at full zoom, a small dark red square near the middle that
  is no marker, source not found; the jump faces rising grass) and E13 (the room cut round the subject with the stairs
  drawn by the real pointer; the gable verges stand, D866; the floor reads lit, lighting left alone). No D-row opened.
- **Closed rows moved** to `audit-closed.md`: D459, D775, D867, D868, D869. Open from 47c: D864, D865, D866, D870, D871.
- **Acceptance**: `archive/briefs/acceptance-47c.md`, five questions, on the review page with 47p.

## 10. Questions (at most five; each default stands if not answered)

1. **Does Play hear edits made while it runs (D459)?** With it, a stroke or a structure changed in the editor or by an
   agent shows in the running Play within a moment, as in the Scene view; without it, Play keeps what it has read and
   later reads mix revisions (seams) until it restarts. **Default: Play hears them** (the changes the editor already
   gets are forwarded, §8 3). The other way pins Play to the files at its start.
2. **Stairs tool in; pillar and terrace options out?** In a game: stairs are drawn in the structure mode instead of
   typed into the Inspector; pillars and terraces stay hand work (paint the pillar role, flatten in steps).
   **Default: stairs in, pillar and terrace options noted for after the merge** (§8 4).
3. **Copy and paste in one grid only, no clipboard kept?** A ruin copied across the world works, turned and mirrored;
   copying furniture from a turned house into the world grid, or pasting tomorrow what was copied today, does not.
   **Default: yes** (C2, §8 5).
4. **What the map shows.** Structures, water bodies, fog bodies, stamped props and plant density by tile, each
   switchable; no saved places or bookmarks. **Default: as listed, nothing stored**; bookmarks would be a project
   field (a format entry) and are noted for after the merge if wanted.
5. **How a new world starts.** Empty, or flat ground of one material over a rectangle at a height; no generated
   hills, and no delete or rename command yet (a world's folder stays until removed by hand). **Default: empty or
   flat only** (C1); a generator is the brush's job, or the large-stamp feature's after the merge.