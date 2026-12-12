# Fix batch 3: player bounds, any-host servers, import fixes, small asks (owner, 2026-12-12)

From `docs/briefs/gap-triage-2026-12-12.md` (its ids and code reads). Lean run (`docs/briefs/lean-agent-brief.md`):
each fix with its unit tests (counts, never timings), no per-item checks, one `tools/gate.sh check` before the merge,
merge, deploy. Scope fixed; anything new is one line under the roadmap's "noted for after". Cursed Night is ignored
for now (owner). Order: W1, U4 first (the owner's), then the rows top to bottom. Each row: state, one line, commit.

| # | Fix | From | State |
|---|---|---|---|
| W1 | A `barrier` role: a cheap voxel way to mark player bounds. A new row in the role traits table (not drawn near or far, open to light, blocks walkers = collides; what `checkRoleTraits` already allows, shape `cover`); a bulk write of the role from a 1-bit mask between two heights as one undo step (a mask image or a polygon in metres); the editor shows barrier cells as an overlay in the world edit mode (off in Play); `queryVoxels` counts them | TOP W1; owner "a cheap voxel way to mark player bounds" | done — role `barrier` (12); `editVoxels` v9 fill `mask` (runs, polygon, image); `queryVoxels` `roles` counts; Barriers view forced on in world/structure edit (look unverified in a browser), 8933dc8e |
| U4 | A player may type any server: an endpoint can be declared player-chosen (`address: "player"`); `ctx.net.open(id, {url})` takes the URL then; the engine accepts only `wss://` (plain `ws://` only to localhost and private addresses, in Play), refuses userinfo, and names the reason; Play's policy (`static-routes.ts:75`) and the export's allow `wss:` for a project that declares such an endpoint, exact URLs otherwise. Design checked by the independent reviewer before it is built (U4.0) | TOP U4; owner (register 2026-12-12) | done — `address: 'player'` + `ctx.net.open(id, {url})`, checked in `NetHost` (Play: ws:// to loopback only), `wss:` in Play's policy, `network.json` `{endpoints, player}`, editor toggle; a real socket to a typed host from the Play page unverified (browser), 31066e0e |
| W3 | `importAssets {generateLods}` "internal error" on a 2-primitive GLB: in `glb-lods.ts` `levelsOf`, a primitive the simplifier gives no level reads `p[-1]`. Such a primitive keeps its own indices at every level; any other throw becomes a named reason. Test with a two-primitive file where one primitive cannot simplify | TOP W3 | done — a primitive with no level keeps its own indices; a simplifier throw is the node's skip reason, any other the file's named `error`, 0e900c80 |
| W5 | 4096² PNG to UASTC with mips: measure on this host (bench, not a unit test); then fix the manual's "about 40 s" (`assets.md:205`) or the encode (mips in parallel workers) if it is slower than intended. A cost goes to `docs/perf-recommendations.md` | TOP W5 | done — measured 157 s on one worker (manual said 40 s); stripes now separate pool jobs: 51 s on four, same bytes; manual fixed, perf row 59 (production's 8 GB pool is one worker), 1c6ac6f1 |
| W6 | Re-importing a folder re-imports a known path whose file changed (digest against `sourceDigest`), skips it only when unchanged (`folder-import.ts`) | TOP W6 | done — after the command (also on `no_change`), known files hashed against their versions; changed ones re-imported by the file check's path (`folderImport.reimported`), 849defaf |
| W7 | The full kit-check report (each T-row, triangles per slot, texture sizes) through a route and an MCP query (`tl_content_query`), not only its warn/err lines in Problems | TOP W7 | done — `GET content/voxel-kits[?voxelKitId=]` and `tl_content_query {target: "voxelKits"}`: the kit check's whole report (rows, pieces, totals, state), efc7b5af |
| W8 | T9 checks a kit's texture sizes and aspect against its `sheetLayout` through the texture set it names (`material`); the T9 text updated | TOP W8 | done — the material's map sizes read from their stored files; T9 err when not square, warn at another side or unread, info without a material; manual + trim-layout page, 4c3e2252 |
| N15 | `netTransform.ground` also stands snapshot-interpolated objects on the surface (as paths and the predicted object already do) | TOP N15 | done — snapshot objects with `ground` stand on the surface through the paths' `groundAt` (cache on the snapshot buffer); flat y only seeds the read, df2d9ce3 |
| U2 | `setUiDocument` accepts `{action:<id>}` placeholders in text for known action ids (`ui-documents.ts:656` `textRefs`); unknown ids keep their named refusal | TOP U2 | done — `{action:name}` in a text names one of the project's input actions (the defaults without settings), checked as a reference (an unknown one, or settings dropping a named one, refused by name); the host already draws its glyph, 81e4c76f |
| U3 | A virtual pad's frames (`tl_input_exercise`, playtests) set `anyPressed`, the last-used device and the glyphs, as a real pad does | TOP U3 | done — a pad step carries its fresh button (`press`, `button<i>`) and its use: the game's frame gets the pad as device once per exercise, the page's input owner `useVirtualPad()` (bindings, UI glyphs, observe) until a key; on a real Play page unverified (browser), 9d4ee0c9 |
| G47 | An encoded PNG keeps only its KTX2 in the game folder (the source PNG not copied in beside it); existing pairs untouched | Temporal G47 | done — an upload's encoded publish files the cache's KTX2 as `<name>.ktx2`, a plain KTX2 version (no `convertedFrom`, no PNG held or filed); integrity, file check (cache cleared) and re-import work on it; a PNG already in the folder stays its source, 4c87f20e |
| E87 | Play's diagnostics trim keeps the voxel world's row (drops other rows first) | Skyforge E87 | done — `runtime.voxelWorlds` is kept through the other lists, log lines and parts (the runtime's own fields too) and cut, oldest first, only before the errors, 9be77e93 |
| D1 | `ctx.effects.setParams(handle, values)` changes a running effect's exposed parameters | demo | done — `setParams` → `{ok, changed}` or `unknown_handle`/`unknown_param`/`invalid` (snapshot `effectParameters` from the manifest); player merges onto the play (CPU instance, GPU slot row); look in a browser unverified, 815f9f16 |
| D2 | Residency events (a region or chunk arriving, leaving) in `ctx.voxels.changes` | demo | done — `VoxelChange.kind` `edit`/`loaded`/`unloaded`: at most one entry each way a world a step, each piece (structures' too) once each way, resident when told; real-worker test, a85748fa |
| D3 | LOD screen sizes per stamped piece and per plant species (fields, absent = today's) | demo | done — optional `lod` {screenSizes, cullSize} on the model component, a scatter rule and a dressing species, over the asset's; templates keyed by it; scatter card rows unverified in a browser, 7baceaeaf |
| D4 | `interactor.strength` writable from scripts | demo | done — `set('interactor', {strength})` checked, saved, restored, cleared by a new run; the field presses with it the frame after (page and worker); bend not seen in a picture, d6d6adb86 |
| D5 | Wakes from scripted movers (an object moved by script through water makes a wake as a body does) | demo | done — an `interactor` object without a body is followed by its origin: fluid events, splash and wake from the one source, velocity between checks; real-world bench test; puffs not seen in a picture, 2f8350a35 |
| D6 | The interaction field's pass time through MCP (`tl_diagnostics`) | demo | done — `renderer.interaction.pageTime` {frames, meanMs, maxMs}: the profiler's measured page time of the field's stage (not GPU time); tested for presence and shape; not read on a live page, d11a6d230 |
| N12 | Recording a Play for tools: start and stop a recording of a Play's inputs and net events over MCP, the file kept in the session folder, replayable by `tl_playtest` | TOP N12 | done — `tl_game_control` `recordStart` (restarts) / `recordStop` → `.thirdlight/recordings/<play>-<n>.json`; `tl_playtest {recording}` + net `recording` source replay it; worker/page recorder replays to the same digests (Node); the page/editor path unverified in a browser, f6bb6c3a |
| A1 | Answers in `docs/requests/top-reborn-client-<date>.md` (W1, W3, W5–W8, N12, N15, U2–U4), `temporal-<date>.md` (G47), `skyforge-<date>.md` (E87), `demo-<date>.md` (D1–D6) | — | done — top-reborn-client, skyforge-tactics (the existing file name), temporal and demo answers for 2026-12-12, 7226acb3 |

Internal calls (the lead's defaults; format and security detail goes to the independent reviewer, whose verdict the
lead follows):
- W1: the barrier is invisible in Play and in exports; light, fog, water and plants pass through it (water may flow
  through: it is not a body). It is a role, so the brushes paint it like any role and hand edits land on a manual
  layer. A new role is a row whose traits' values already exist; if the table needs a new trait, stop and ask the
  reviewer.
- W1 (built): the row is `barrier` (12): `blocksWalkers`/`collides` true (any coverage blocks, not `whole`), `mip` never,
  dry. The bulk write is `editVoxels`' `fill` with a new `mask` (edit command v9, add-only): `{runs}` over the box's
  columns, `{polygon}` in metres, or `{image}` (one pixel a column from the box's min corner, set above half its range)
  read by the backend (undo timeline) into runs. A cell holds one value: water and fog do not enter a barrier cell
  (noted for after). Plants still grow under it; a stamp's no-collide box leaves a barrier blocking. Derived version
  not raised (no world before held role 12). `queryVoxels {world, roles: {min, max}}` counts cells by role name (at
  most 2^24 cells). The editor's View → Voxels → Barriers (magenta faces), on by itself in the world and structure
  editors; never in Play or exports (they ship the cells, which only block).
- U4: the owner wants any server a player types ("people that can host their own at any url"), as the revived game
  does today. Default design above; the reviewer checks the policy (a `wss:` scheme source vs a typed list), what the
  export does, and the refusals, before a line is built. No allowlist the owner keeps.
- U4 (built, as the reviewer's verdict): a typed url on a fixed endpoint that reaches the host (the runtime refuses it
  first) is refused with rule `fixed`; `network.json` without a `"player"` list reads its endpoints and says so in one
  line; `NetHost` adds no failure event under a replay's recorded transport (its `recorded` flag), any failure, not only
  a refusal. The backend and the editor read the model's rules through a new `project-model/net-endpoints` subpath
  (boundary commit). The editor's "Player chooses" off with no address leaves the backend's refusal on show.
- W5 is a measure first; nothing changes until the number is known.
- W6 (built): the re-import runs after the `importAssets` command, not before (re-imports move the revision the
  command was sent at); each is its own undo step, as the file check's.
- W8 (built): T9 compares each map with the layout's `size` only (square sheets); a kit with no `material` keeps its
  pieces' own images unchecked (info), as before.
- W5 (built): measured 157 s for a 4096² normal map on one worker (38 s a 2048²), about four times the manual's 40 s: the
  stripes ran one after another in one worker. A large image is now planned in a worker and its stripes (2 Mpix each)
  and the levels below are separate pool jobs, joined in a worker: 51 s on four workers, the same bytes. Production's
  8 GB cap sizes the pool to one worker (`KTX2_WORKER_MEMORY_BYTES`), so it stays about 2.5 min there: the manual says
  so, and the pool's sizing is perf-recommendations row 59, not changed here.
- G47 (built): only uploads change (the PNG is not the user's file there); a PNG already in the game folder imported with an
  encoding stays its source (deleting a user's file is not the import's call), and pairs made before stay pairs. A
  KTX2-only texture is re-encoded by uploading the image again; packing reads the KTX2 transcoded (reported re-encoded).
- D1 (built): on the effect player and the snapshot's tables (as `materialCatalog`), no new path: a `set` request beside
  play/stop. The runtime remembers a run's newest 1,024 script handles (a play that ends by itself is never told to the
  simulation); a set changes no component play; a pooled play is reused under its merged values' key. No graph node
  (values are named parameters). Without the table (a run not given it) only handles and value shapes are checked.
- D2 (built): on the streamer's own `loaded`/`unloaded` events and the world's change list (`VoxelChanges`), no new
  channel. A piece is a chunk (16 m), named by its box; a restore's swap re-landing a resident piece is not news. `kind`
  is a new field on every entry (`edit` for the changes there before), `edit` 0 on residency entries.
- D3 (built): on the model LOD rule (`ModelLodSettings`, `canonicalModelLod`) and the culled-instance table's template
  port (`blockInstance`), no new LOD path: the model component and a scatter rule (a species' `lod` passes into its rule)
  take an optional `lod` that overrides the asset's for that placement; a template is keyed by it. The scatter card's two
  LOD rows were not looked at in a browser (unverified).
- D4 (built): on the generic component writes (`ctx.entity().set`, descriptor marks, saves) and the interaction field's
  gather, as `fogVolume`: one more writable field; the renderer reads the written values beside the fog volumes'
  (`writtenVisuals()`, one read for both, mirrored from the worker). Radius and recovery stay authored. The bend itself was
  not looked at in a picture (unverified); D3's model `lod` re-pinned the script-access digest with it.
- D5 (built): on the fluid events' follow list (`RuntimeWater.track`) and the one wake source (`fluid-effects.ts`), no
  second path: an object with an `interactor` and no body is followed by its origin, so it splashes, wakes and fires
  `fluidEnter`/`fluidLeave` as a body does; its velocity is its move between two checks (`fluid-movers.ts`), as a
  script's write lands after the check. The puffs were not looked at in a picture (unverified).
- D6 (built): on the frame profiler's ring (`SpanRecorder`, the `interaction field` span the frame already records)
  and the adapter's diagnostics, no second timer: `renderer.interaction.pageTime` {frames, meanMs, maxMs}, page time as
  measured (the stage: gather, pass submit, ripples, fog presence); the GPU's share stays in the GPU measurement with the
  particles. Not read from a live `tl_diagnostics` call on a page here (unverified).
- N12 is the smallest form: inputs and net events with their steps, nothing drawn; a larger replay stays noted.
- N12 (built): on the runtime's recording hook (`ActionSource.record`) and the one recording format (`recordingText`), no
  second format: a `PlayRecorder` on the relay input source (page thread and worker), reached through `SimAccess.recording`;
  `recordStart` restarts the game and keeps the frames after the restart's own; at most 216,000 steps (`truncated`).
  The page's text rides beside the control result to the editor (bridge bound: a recording source's 64 MiB), which files it
  over HTTP (`PUT play/:id/recording`) before it answers. The "session folder" is the project's `.thirdlight/recordings/`
  (the folder the `recording` net source reads from). `tl_playtest {recording}` takes the actions and pointer as relay
  frames (`GET play-recording?file=`, steady runs merged); UI events, debug commands and dialogue inputs are counted, not
  sent. A restart keeps open connections, so a recording source times a connection open before the recording from its
  first step. The exact replay in a Play stays noted.
