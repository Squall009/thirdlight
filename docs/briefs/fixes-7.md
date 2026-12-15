# Fix batch 7: kit pieces that move with the camera, camera and barriers, job ids, Problems clear, pad button style, Play decals (owner, 2026-12-15)

From TOP Reborn's requests W9, W10, W11, P5, D1 and issue I-8 (`~/projects/top-reborn-client/docs/engine-gap.md` and
`docs/issues.md`, filed 2026-12-14/15; read only), the owner's video of W11 (below) and the lead's code read (leads
under each row; file:line are leads, verify them). Lean run (`docs/briefs/lean-agent-brief.md`): each fix with its unit
tests (counts, never timings), one `tools/gate.sh check` before the merge, merge, deploy. Scope fixed; anything new is
one line under the roadmap's "noted for after". The engine stays generic: no TOP-shaped behaviour. Order: rows top to
bottom. Each row: state, one line, commit. The loading and hitching requests (W12–W16) are phase 59, not this batch.

| # | Fix | From | State |
|---|---|---|---|
| K1 | Voxel kit pieces keep their place while the camera moves (find the cause first, prove it red, then fix; see "W11" below) | TOP W11, owner's video | cause not found: leads 1–4 tested at their layer, all green (kept as guards), 4396d005a; the GPU culler checked in WebGPU here, on = off pixel for pixel at two places and a swing; D1500 open |
| C1 | Camera occlusion (pull-in, see-through, cut-away) treats cells that draw nothing (barriers: no near or far body) as air; walkers and bodies still stop at them | TOP W10 / I-11 | done — barrier boxes their own run (derive v47) and chunk body; the camera's three queries skip them; see-through/cut-away were green (no change), fc93b6210 |
| J1 | Worker-pool job ids unique per pool: the pool hands them out (or each source gets its own range), the far field, far ground and the shipped sea stop counting from -1 on their own; a refused submit is counted in the pool's stats and shown in diagnostics, never thrown as a page error; diagnostics also show submitted, failed, timeouts, late replies, replaced | TOP W9 | done — `WorkerPool.nextJobId()` the one id source (tracker, far field, far ground, shipped sea); a live id answered `duplicate_id` and counted, never thrown; host stats spread `poolCounters`, eeb11e27a |
| P1 | Clear the Problems log: a backend command (and a button in the Problems panel) that withdraws the project's entries up to a sequence number (all by default); the editor and MCP lists update through the existing `problems.withdrawn` frame; new entries appear as before | TOP P5 | done — `POST problems/clear {upToSeq?}` (`ProblemLog.clear`), one withdrawn frame, checks forget on clear; panel Clear; `tl_diagnostics {clearProblems}`; button unverified in a browser, 311d4ce23 |
| G1 | Pad button style: a saved setting (engine binding) `auto` (detected, today's behaviour) / `xbox` / `playstation` / `switch` / `generic` that the glyphs, `{action:…}` text and `ctx.input` device family follow; a game's settings menu can bind it | TOP I-8 | done — engine binding `padStyle` (`PAD_STYLES`), one resolver `padFamily`, bindings/pad keyboard/virtual pad follow, `detectedFamily` on a forced gamepad, shell setSetting; on a real DualSense under Steam unverified, f80268197 |
| D1a | Decal diagnostics show `receiverDraws` and the reason `counted_not_drawn` when receivers > 0 and no receiver draw (verdict 19) | TOP D1 | done — each `reach` entry has `receiverDraws` (the last frame's decal-variant draws over objects its box reaches); `counted_not_drawn` when it reaches receivers and none drew with it; through the real draw hook at the adapter, a89bdb0f9 |
| D1b | A projected decal on an object marks its receivers in editor Play as in the export: the cause found with D1a in a real editor Play and proven red at the adapter boundary before any fix (verdict 19) | TOP D1 | open — not reproduced here: TOP's acceptance scene shows both rings in editor Play (3 Plays, a re-import between) and the export; found and fixed a false `counted_not_drawn` after a screenshot, 171794d37; TOP to send `receiverDraws`/`reason` from their Play |
| A1 | Answers in `docs/requests/top-reborn-client-2026-12-15.md` (W9, W10, W11, P5, D1, I-8; W12–W16 point at phase 59) | — | done — per row proven/seen/unverified; W11 and D1 ask for one run each |

## W11: what the video shows (lead, 2026-12-15)

The owner's clip (`Top-Reborn-VoxelDetailPopping.mp4`, 3.1 s, desktop build, Argent's fountain stairs, player standing
within 5 m) swings the camera between two positions about 1–2 m apart. Frames at 0.55 s and 2.05 s show one set of kit
pieces on the stone wall's top edge (a row of coping pieces down the wall's side edge, front coping joints at one set of
places); frames at 1.30 s and 2.80 s show another (the side pieces gone, the front joints elsewhere). The same camera
position gives the same set each time. So whole pieces appear, vanish or move with the camera, not shimmer from TAAU.
Not anti-aliasing: the game's high level already uses SMAA.

Leads (from the code read; in order of fit):
1. The piece batches rewrite each kind's instance buffer in view-first, depth-sorted order when a chunk crosses the
   frustum edge (`three-adapter` `voxel-piece-batches.ts` ~16–34, ~395–412), while the WebGPU culler "adopts the draw at
   its first draw" (`voxel-piece-draw.ts` ~1–21, `occlusion-instances.ts`): a culled list or count against rewritten
   columns would draw the wrong copies. Test: the same cells, two camera positions, the set of drawn piece transforms is
   the same (and with occlusion culling off).
2. Two producers of level-0 pieces: section derives (`stream-sections.ts` ~1106) and mip-node derives
   (`stream-mips.ts` ~894–898); if their apron or neighbourhood differ at chunk edges, the edge cases differ, and a
   swap between them shows two sets.
3. The level-0 ring follows the camera (`runtime` `voxel-worlds.ts` ~553, `stream-lod.ts` ~144–197); only level 0 draws
   pieces (`derived-mesh.ts` ~183) and `level` is in the variant hash (`piece-placement.ts` ~164).
4. The speed hold drops level 0 while the focus moves fast (`stream-detail.ts`, `stream-lod.ts` ~18–23).
Placement itself hashes world cells (`piece-placement.ts`, `derive-pieces.ts`), so it is stable for the same producer.

## Leads for the other rows

- C1: `runtime/src/camera-pull-in.ts` ~135–179 casts through `world.castSphere/raycast/sphereOverlaps`
  (`runtime.ts` ~426–446, physics only, one collider ignored). Barrier row `voxel/src/role-rows.ts` ~120 (`OPEN`:
  no near/far body, no light). The camera asks the role traits table (`isBodyRole`/`isFarBodyRole`), never a role id
  (`tools/check-role-traits.mjs`). Either a query filter that skips voxel colliders of cells that draw nothing, or the
  voxel host's ray (`voxel-world-host.ts` ~1116) with a role mask for the voxel part.
- J1: `voxel/src/worker-pool.ts` ~250 (`PoolStats`), ~358 (throw); `far-field.ts` ~482/517/1036 (`nextId--`);
  far ground via `cache.jobId` (`voxel-world-host.ts` ~596); `game-host/src/voxel-shipped.ts` ~80–105 (`--seaJobId`,
  also from -1); `dirty-tracker.ts` ~67 counts up from 1. Diagnostics `voxel-world-host.ts` ~1072.
- P1: `backend/src/problems.ts` ~35–81 (`ProblemLog`, `seq`, 200 kept, `problems.withdrawn {seqs}`);
  `project-routes.ts` ~328 (route shows the last 50); session intercepts `session-routes.ts` ~193–315 (not an
  undoable op); `editor/src/ui/ProblemsPanel.tsx`; MCP `mcp-adapter/src/backend-client.ts` ~192.
- G1: no override today: `game-host/src/host.ts` ~413, `rebind.ts` ~113/155, `relay-input.ts` ~31 call
  `gamepadFamily`. Bindings `project-model/src/save-schema.ts` ~102 (+ validation ~205), applied
  `game-host/src/host-saves.ts` ~59, defaults `project-saves.ts` ~164.
- D1: `three-adapter/src/decal-projectors.ts` ~68–96 and `decal-reach.ts` (`drawn`/`receivers` do not prove a mark;
  `receiverDraws` in `projected-decals.ts` ~782 does); decals apply only when the scene passed to `render()` is the
  attached one, `overrideMaterial === null`, `receivesDecals(material)` (`renderer-factory.ts` ~377,
  `projected-decals.ts` ~473/508). Candidates: editor Play takes the view-page path (`decal-view-pages.ts`), renders a
  different scene object (editor viewport `viewport.ts` ~421–463 overlay), an `overrideMaterial` left set
  (`vertex-paint-channel-view.ts` ~46, `shadow-atlas-draw.ts` ~166), the page's `?decals=` flag, textures from the
  editor's asset-id loader arriving after the variant was built. TOP's Play run: Argent fountain plaza, ring under
  Senna; export shows it.

Internal calls:
- K1: leads tested at their layers, all green. Lead 1 (`voxel-piece-camera.test.ts`): 24 chunks, a planter across a chunk border and a material joint, cameras 1.5 m apart swung six times (draws rewritten in a new order each swing), shadow pass first; culling off and on, world grid and a grid turned 30°: every copy in the frustum is drawn, as derived, and the culler's pools hold exactly those copies with spheres that hold them. Lead 2 (`piece-producers.test.ts`): whole chunk, sections of 8 and 16 cut from it, sections read from the store place identical pieces; mip nodes (level ≥ 1) place none (`levelDrawsPieces`), so there is one producer. Lead 3 (`piece-camera-levels.test.ts`): chunks within 5 m of either place stay level 0 at every tier's rings, A/B/A/B with hysteresis. Lead 4: a 1.5 m swing in 0.75, 0.25 and 0.1 s with double ticks 0.2 ms apart never holds level 0. No fix made (verdict 18). Not run: the culler's early/late WGSL dispatches and the vertex stage's list read (GPU only); TOP can tell by setting `occlusion_culling` Off (or `?occlusion=off`) for one run.
- K1 (second pass): the GPU culler in a real WebGPU browser (voxel world page, staging's `voxel-slice` world `far`, `?occlusion=hiz` against `off`, Iris Xe): house walls with their base trim, fences, the pond's stone rim with coping, from 4.5 m at two targets 1.5 m apart, three angles each, and an A/B/A/B swing with 3 frames per stop: 24 on/off pairs pixel-identical, the swing's A and B repeat exactly. Read in code: copies tested as spheres (the piece's bounds through each matrix, plus vertex reach), nearest point against the farthest depth of this frame's pyramid (built from the first pass), so a piece half inside its wall is never judged hidden by it. No red test possible, no fix (verdict 18). Not covered: TOP's own scene and GPU (RTX 5090, desktop build).
- J1: ids from the pool, not per-source ranges: `DirtyTracker(jobIds = counting from 1)` (the workspace's tracker has no pool), a streamer's own tracker and the far field (`FarFieldHost.jobId`) wired to `pool.nextJobId()`; the far cache's `cache.jobId` removed (far ground takes the pool's). Every streamer section, mip, seam, load, cover and edit job took the tracker's ids already, so the sea (from -1) and the far field (from -1) were the colliding pair. Refusal handling: seams and the shipped sea retry a `duplicate_id` like `queue_full` (fresh id); the far field counts it `unrun` and asks again next pump; the rest treat any non-done as "ask again". Real-worker test in `tools/voxel-bench/pool-job-ids.test.ts` (2 tests, 2,000 jobs).
- P1: `validation_failed` is a new session error code (none existed); the body is strict (`{upToSeq?}` only). Every check that remembers what it logged has `forget(projectId)` (16 checkers plus the material checker; the material one also drops its last rows, so the next Problems read checks again); `ProjectChecks.cleared` calls them only when the clear took something. A partial clear (`upToSeq` below the newest) still makes checks forget all they logged, so a line above the cut that still holds is logged a second time at the next run: kept simple (the panel always sends the newest seq). Tests: `tests/integration/problems/problems-clear.test.ts` (3: HTTP + frames, retired systems red without its forget, MCP).
- G1: the host holds the style (`createPadStyleHolder` in `rebind.ts`): saved settings and the shell may set it before the bindings exist. `detectedFamily` rides on a gamepad only while a style is forced (auto's device stays byte for byte, tested against the detected-family frames). The `padStyle` field's default applies at start like the volumes (auto changes nothing). The shell's `setSetting padStyle` takes a value or steps the list and is kept in its settings like the cap; a game without a shell has no engine setSetting (as before, for every binding). The relay's virtual pad hears the style (page relay, and `relay.padStyle` to the worker's). `GamepadFamily` is now `(typeof GAMEPAD_FAMILIES)[number]`. `$flow.input` gains `padStyle`. The regenerated reference moved some script-type pages; the manual's links follow.
- D1a: per decal, not per frame alone: the draw hook keeps each frame's decal-variant draws by object (`ProjectedDecals.drawnObjects`, a map of counts; `takeDraws()` swaps it to `lastDrawnObjects` when the host reads `draws`), and the reach read tests those objects' bounds and layers against each box (`receiverDrawsOf`), on demand. `page_layer_empty` still comes first; `counted_not_drawn` also names a decal whose receivers were out of view in the last frame (the read cannot tell that from a draw that took another path). Tests: `decal-projectors.test.ts` (12: the reach test now draws its two boxes through the hook; new: two passes → 2, an override pass → `counted_not_drawn`, a frame with no draws → both).
- D1b: TOP's acceptance scene built through the commands and MCP in a throwaway backend (a 64 m voxel floor, a 3 × 3 instance set of flattened spheres, a box on each under a group the script spawns the 1.7 × 1.7 × 1.2 m ring on with `{entityId, position: [0,0,0], normal: [0,1,0]}`; TOP's material and decal values: albedo + emission, normalFade 75, sortOrder 50), its image imported twice: published PNG, then TOP's way (`importAssets {ktx2: 'color'}`, ETC1S), and changed on disk between Plays (the start's file check re-imported it). Editor open in Chromium WebGPU (Iris Xe, low tier, TAAU), `tl_play_start` playing in it: three Plays each, both rings drawn every time, the re-imported colour picked up by the next Play; the export served statically shows the same. Ruled out here: the view-page path (Play's `viewPageBytes` 0, build pages), the `?decals=` flag (absent), late textures (reason never `image_not_arrived`), the spawn target (rings on both groups). Found: `receiverDraws` 0 and `counted_not_drawn` on reads right after a `tl_screenshot` (4 of 9 before the fix), the ring in the picture. An instrumented bundle showed the frame before the read drew the scene with no `renderObject` call: three's pass node renders the scene once per three frame (`NodeUpdateType.FRAME`, advanced per animation frame), so a capture forced in the same frame re-presents the last scene pass. Fix: the hook counts every draw of the attached scene without an override (`sceneDraws`); `takeDraws` keeps the last drawn frame's draws and objects when a frame drew none of the scene. A frame that draws the scene but not a decal's receivers is still `counted_not_drawn` (the D1a test now draws a third box for that). Red → green: `decal-projectors.test.ts` (13: new, a draw, an override-only frame, a capture frame keeps 1 and reason null, the next drawn frame counts 2). After the fix, 27 reads each right after a screenshot: all `receiverDraws` 8, reason null. Not covered: TOP's world and GPU; a net object as the target (here a plain group).
- C1: `isUndrawnRole` = `!nearBody && !farBody` (air too, which has no box). The collision derive merges undrawn whole cells apart, after the drawn ones, as the full run's last `undrawnBoxes` (optional field, absent when 0; canonical bytes get it as a negative tail word), `DERIVED_FORMAT_VERSION` 46 → 47. `PortBodies` puts them in a second compound body `voxel:<world>:undrawn:cx,cy,cz`; the host's answer is the id test `isUndrawnBody(id)` (like the floor's `:floor:`; world names hold no colon), not a per-host lookup: `VoxelWorldHost` and `RuntimeVoxels` sit at the 80-member limit. The camera's queries moved to `camera-physics.ts`. Structure grids' one body (`GridBody`) keeps barriers with drawn cells: noted for after. See-through and cut-away: test green before any change (the open regions read barriers as open: no barrier cell thinned, no cut over a barrier room), unchanged.

## Reviewer's verdict

Independent reviewer, 2026-12-15: **approve with changes**. Binding for the builders. No row dropped; D1 split (19).

**P1 Problems clear**
1. **Where:** the log is backend memory, not project state: a plain route beside the GET,
   `POST /api/v1/projects/:id/problems/clear {upToSeq?}`, with `ProblemLog.clear(projectId, upToSeq?)`. Not an op-table
   op, not a session intercept: no revision, no `requestId`, no history, no `mutation.applied`.
2. **`upToSeq`:** integer ≥ 0, else `validation_failed`; removes this project's entries with `seq ≤ upToSeq`; absent =
   all held now (all 200, not the 50 the GET shows). Never renumber or reset `problemSeq`. Answer `{ok, cleared: n}`;
   0 cleared is ok.
3. **Withdraws, no read state:** entries removed, one `problems.withdrawn {seqs}` frame (none when 0). No read flag, no
   new frame type.
4. **Live problems:** clear touches only the log (`materialProblems`, `missingFiles` stay; no check runs because of a
   clear). A checker that remembers what it recorded forgets it for that project on clear, so its next ordinary trigger
   re-records what still holds; a unit test proves it for `retired-systems` (record, clear, trigger, recorded again once).
5. **Editor:** one "Clear" button in the Problems panel, disabled when empty; sends the newest `seq` it shows as
   `upToSeq`; the list updates from the frame only.
6. **MCP:** `tl_diagnostics {clearProblems: true | <seq>}`, without `playSessionId` only; returns `cleared` and the list
   after. No new tool, no `tl_command` op; fix a read-only annotation and the tool docs if present.

**G1 pad button style**
7. **Setting:** engine binding `padStyle` appended to `SETTINGS_ENGINE_BINDINGS`; enum from one list
   `PAD_STYLES = ['auto', ...the one GamepadFamily list]` in project-model, imported everywhere. No save version step.
   Absent or `auto` = today's behaviour, byte for byte.
8. **One resolver:** `padFamily(style, gamepadId)` in `glyphs.ts`; `host.ts`, `rebind.ts`, `relay-input.ts` call it,
   nothing else calls `gamepadFamily`. The relay's virtual pad follows a forced style too.
9. **Display only:** labels and icons, never button indices, bindings or confirm/cancel positions. A style change bumps
   the bindings revision and resends the actions.
10. **Script:** `ctx.input.device().family` = the family shown (forced, else detected); new optional `detectedFamily` on
    a gamepad only (`InputDeviceStatus`, its validator key list, regenerated typings). Keyboard/mouse carry neither.
11. **Observation:** `family`, `detectedFamily`, `padStyle` in the host observation's input part. Tests: each style × one
    detected id, keyboard unchanged.

**J1 job ids**
12. **The pool hands out ids:** `WorkerPool.nextJobId()`, positive, counting up, the only source for jobs sent to that
    pool; `submit(job)` keeps its shape. Far field, shipped sea and `DirtyTracker` take an id source `() => number`
    wired to the pool. No per-source ranges, no sign conventions.
13. **Duplicate id:** `submit` never throws for one; returns new status `duplicate_id`, counts
    `PoolStats.duplicateIds`, live job untouched. Not `queue_full`. Callers treat it as a refusal and resubmit with a
    fresh id next pass.
14. **Diagnostics:** pool part of `VoxelHostStats`/`tl_diagnostics` shows submitted, done, failed, timeouts,
    lateReplies, replaced, queueFull, duplicateIds, cancelledQueued, cancelledSent, spread from `PoolStats` through one
    helper. Test: two sources on one pool, 1,000 jobs each, no duplicate, all settled.

**C1 camera and barriers**
15. **Trait:** "draws nothing" = `!nearBody && !farBody`, one lookup `isUndrawnRole` in `role-traits.ts`; no new column,
    no role id. Not `stopsLight`.
16. **Where:** in the physics query, not a second voxel ray. The collision derive keeps boxes of undrawn cells out of
    merges with drawn cells and emits them as their own counted run (derived-data version step, not a save format
    change). `PortBodies` registers that run under its own collider ids; the host answers `isUndrawnBody(id)`; the
    camera's `raycast`, `castSphere`, `sphereOverlaps` in `runtime.ts` compose that with `ignoring()`. No role lookup at
    a hit point.
17. **Scope:** only the camera's three queries change; characters, bodies, `ctx.physics` queries and brushes still hit
    barriers. See-through and cut-away: first prove by test whether a barrier cell is ever chosen as an occluder; change
    them only if red, and say which in the row.

**K1, D1 investigations**
18. **K1:** no fix without a red unit test at the layer of the cause (same cells, two camera positions, the set of drawn
    piece transforms differs). Leads in order; lead 1 tested with occlusion culling on and off. Forbidden as fixes:
    culling or depth sort off, wider rings, pinning level 0. If two producers or the level in the variant hash: one
    producer rule wins and the derive version steps. If no lead goes red in a day: commit the passing tests as guards,
    "cause not found" in the row and A1, file a D-row. "Fixed" = red turned green plus two `tl_screenshot` frames of one
    wall from two camera positions the lead opened; "unverified on the owner's scene" until the owner looks.
19. **D1 split.** D1a: `receiverDraws` and reason `counted_not_drawn` (receivers > 0, receiverDraws 0), unit-tested at
    the adapter; ships regardless. D1b: the cause found with D1a in a real editor Play, named as one of the candidates by
    a red test at the adapter boundary before any fix. No per-frame re-apply "to be safe". Not proven: D1b stays open
    and A1 says so.
20. **All rows:** counts and sets, never timings. A1 states per row what a test proved, what a picture showed, what is
    unverified.
