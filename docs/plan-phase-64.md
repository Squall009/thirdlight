# Plan — phase 64: quit, fewer set draws, static map steps

**Status: PROPOSED 2026-12-18. Waits for the owner's approval and the independent reviewer's verdict.** Written from a
read of `main` at `903916d6e` (phase 63 merged and deployed). The order is the owner's (2026-12-18): U15 first, then fix 5
(D1751, D1700), then D1704's step design. Built on branch `phase-64`. Lean run (owner 2026-12-10): one
`tools/gate.sh check` before the merge; no close review, acceptance page, pictures or perf rounds. Every test and bench
runs on this host (the same hardware as Steam-CT), never on Steam-CT (owner 2026-12-18).

## 1. Where this comes from

- **U15 (TOP Reborn, `engine-gap.md`).** A desktop build closes only by its window (Alt+F4) or by the launcher (Steam's
  Exit game). A game played with a pad (Big Picture, a Deck, a streamed session) cannot close itself from its own title
  screen. TOP asks for an engine action `quit` for UI buttons, a script call (`ctx.app.quit()`) that ends a desktop build
  after the saves are written, and a readable `canQuit` (false in a browser and in Play). Acceptance, as TOP wrote it: in
  a Linux desktop build a button `{engineAction: 'quit'}` closes the window and the process exits 0 within 2 s, with a
  save written in the same step on disk; the same from `ctx.app.quit()`; in Play and a browser export `canQuit` reads
  false and the action does nothing but report it. Every PC or console game has this Quit.
- **Fix 5 (D1751, D1700).** Phase 63's after on this host: a TOP-shaped town walk at low is 23 ms of page work a frame.
  The first scene render is 10–11 ms of it, 9–10 ms of which is three's per render object cost over about 940 render
  objects (63.1: 6.5–8.7 µs each; `_renderObjectDirect`, the backend's `draw`, buffer binds, `needsRenderUpdate`,
  `RenderObjects.get`, bindings, and the engine's per-draw hooks, about 2.5 ms). Most of those objects are copy rows: one
  row a mesh, level and set. The reviewer's ruling Q14 of plan 63 is the route (option B): rows sharing a material go
  into one render object with an array of indirect offsets, through r187's public `setIndirect(buffer, offsets[])`.
- **D1704.** The static shadow map is drawn whole again at each step of its region across the light: 31–33 times a
  minute at a walk, 12.5–25 ms a drawing, each such frame over the cap (63.4: 48–51 static drawings a minute, 32–35 of
  the 123–142 frames a minute whose own work passes 33.3 ms). Plan 62 §11 "D1704" wrote the fix: at a step, keep the
  overlapping texels and draw only the uncovered strips.

**Aim.** A quit that games can trust with their saves. Then the town's first render at a small share of today's render
objects, and a walk where a static map step no longer costs a whole map. Numbers are recorded, never gating.

Expected size: about 12 days (§5).

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| The engine actions are a frozen list; `quitToTitle` is deprecated (it restarts the run) | `project-model` `ui-documents.ts:391`, `:402` | `quit` is a new name on the list, checked like the others; nothing to do with `quitToTitle` |
| The game shell dispatches engine actions by name | `game-host` `shell.ts:330–420` | `quit` is one more case calling a host dependency |
| `ctx.system.browser` is `'desktop'` when the user agent says Electron | `shared` `system-families.ts:44`, `runtime` `script-context.ts:95` | A frozen start argument already reaches the simulation (page or worker); `ctx.app.canQuit` can come the same way |
| Saves: the simulation asks (`takeSaveRequests` after a step), the page writes IndexedDB slots in one transaction each; the settings document is in `localStorage` (synchronous) | `project-saves.ts` header, `host.ts:929`, `:1383`, `sim-remote.ts:555` | A quit request taken in the same drain as the step's save requests can wait for those writes' promises before the window closes |
| The shell: no preload, `contextIsolation`, `sandbox`; `window-all-closed` → `app.quit()`; `before-quit` → `flushStorageData()`; SIGTERM and SIGINT → `app.quit()` (Steam's Exit game) | `desktop-shell` `main.ts:46–60`, plan 58 §3 "The window" | The exit path with the storage flush exists. A page closing its own window enters it; no new channel is needed if `window.close()` closes an Electron window not opened by script (64.1 proves it under Xvfb) |
| Electron under Xvfb on this host runs the shell and writes files, but does not draw WebGPU | plan 62 §10 62.6, plan 63 §11 | Exit code, timing and a save on disk are checkable there; the picture is not needed for them |
| Copy rows: one render object a row; per-row values by `onObjectUpdate` uniforms (list base, cap, state, output, level, local, bend, shrink reach) | `three-adapter` `copy-rows-draw.ts:73–99` | Every such uniform moves into a per-draw table for rows to share a render object |
| The occlusion table sets `geometry.indirectOffset` per pass for each row (first, second, other cameras) | `occlusion-instances.ts:421–428`, `:804` | The array form fits the same place: one array per pass, set before the draw |
| `occlusion-whole.ts` already swaps `indirect` and `indirectOffset` around a draw (number or array typed) | `occlusion-whole.ts:213–221` | The engine already uses the public fields; no private member is needed to hand an offsets array |
| r187 leaves indirect draws out of `info.render.drawCalls` | plan 63 Q12 | The phase counts its own indirect draws issued |
| Rows are read by the surface cache, decal projectors, cover rows and the editor's scene assets | `adapter-surface-cache.ts`, `decal-projectors.ts`, `cover-rows.ts`, `editor` `scene-assets.ts` | Each is a reader fix 5 must keep right (64.5) |
| Static map: whole-texel grid in the light's frame, steps of a fraction of the square's half side, 1,288² at low (65.4 m, 5.08 cm texels, 13 m steps of 256 texels); the dynamic map takes the static depths by a full-map quad (`ShadowUnderlay`: offset, depth `× scale + shift`) | `cached-shadow.ts:8–40`, `:351`; plan 62 §11 "D1704" | The shift copy is the underlay's arithmetic again, from one static target to another |
| WebGPU copies of depth textures must cover the whole subresource (no offset) | WebGPU `copyTextureToTexture` rules for depth formats | The shifted copy is a quad draw writing depth, not a texture copy |
| No GPU in Node: the "real `WebGPURenderer` frame in Node" tests run three's walk on a backend that draws nothing | plan 62, 63 tests | Texel-for-texel equality is proven on a CPU reference in Node and counted on the GPU in the bench |
| three 0.187.0 is pinned and is the newest release (2026-12-18) | `npm view three version` | 64.0 checks again |

## 3. The design (foundations: the desktop shell's exit and storage flush; the save service; §6 row 6, the culled-instance table and its copy rows; the one program warmer; the key light's cached shadow and its underlay; row 7, the profiler)

No new profiler, budget, window, instance path or save path.

### Quit (64.1)

- **Script.** `ctx.app` (frozen): `canQuit` (boolean) and `quit()`. `quit()` with `canQuit` true records one quit
  request in the step's output and returns `{ ok: true }`; a second call in the same run returns `{ ok: true }` and adds
  nothing. With `canQuit` false it records nothing and returns `{ ok: false, code: 'cannot_quit' }`. Worker and page
  simulations alike (the request crosses with the step's other outputs, as save requests do).
- **UI.** `quit` joins `UI_ENGINE_ACTIONS`. The shell's case asks the host to quit when it can; else it writes one log
  line ("this build cannot quit: a browser page or Play") and counts `app.quitRefused`. The same through MCP's
  `tl_game_control` engine action, which answers `cannot_quit` in Play.
- **`canQuit`.** True only on a page served by the desktop shell: its origin is `tlgame://game` (the scheme exists only
  inside the shell) and the page is not Play. A start argument like `ctx.system`, never simulation state. A browser
  export and Play read false.
- **Order of a quit.** The step that asks is finished. Its save requests are handed to the save service first (the same
  drain, saves before the quit). The simulation stops stepping (no later step can start a save) and input is ignored.
  The host waits for every slot write started up to that step to settle (written or refused), at most
  `QUIT_SAVE_WAIT_MS` (1,500 ms, in game-host); a write still open then is counted (`app.quitSaveTimeouts`) and
  logged. The settings document is already written (synchronous). Then the page calls `window.close()`.
- **The shell's exit.** Unchanged path: the window closes, `window-all-closed` calls `app.quit()`, `before-quit` flushes
  storage, the process exits 0. No preload, no IPC, no new permission: a page could already close its own window, so
  the shell gives the page nothing new. If Electron 45 refuses `window.close()` from a page it did not open by script,
  the fallback is a sandboxed preload exposing one function over one IPC channel whose handler only calls
  `win.close()` (R2).

### Fix 5: rows that share a material in one render object (64.2–64.6)

- **Groups.** Rows join one **merged draw** when they share: material instance, vertex layout (attributes, formats,
  index format), occlusion role (first-pass, both-pass box, second-pass), shadow class (static caster, moving caster,
  no shadow), side and render order. Transparent rows and wind materials (each its own instance) stay one render
  object a row (today's path) unless rows share that one instance.
- **Pools (64.2).** One vertex pool and one index pool per material and layout: every mesh level that a group's rows
  draw is placed once in the pool (its first index and base vertex written into each row's indirect arguments). Grown
  by the one buffer grow (`grownCapacity`); a freed mesh's range goes on a free list; no compaction this phase
  (counted: `copyRows.poolBytes`, `poolFree`). A pool's growth replaces its geometry once (one refresh of its draws).
- **The per-draw table (64.3).** One storage array a table: a row's list base, cap, state, output, level, local matrix,
  bend, shrink reach, its last world for motion vectors, its fade. Written where today's `onObjectUpdate` values change.
  With `indirect-first-instance`: a row's arguments carry `firstInstance` = its list base, so `instance_index` indexes
  the shared list directly; a slot-to-row array (one `u32` a list slot, written when a row's list range is laid out)
  gives the row and its table entry. Without the feature: today's path (one render object a row, per-row uniforms),
  chosen once at device creation from `device.features`, counted `copyRows.mergedPath` (`first-instance` or
  `per-row`); `?rowMerge=off` (on the `--tl-page` list) forces today's path for the A/B.
- **Merged render objects (64.4).** A merged draw is one mesh on the pool's geometry with the group's material; before
  each pass's draw the table sets its `indirectOffset` to the array of its rows' argument offsets for that pass (rows
  with nothing listed this pass left out; an empty array: the draw is not handed). Three issues one indirect draw an
  offset in one `_renderObjectDirect`. Plan 63's late copies (rule Q13) are unchanged: what a pass lists is what the
  table already decides; only how many render objects carry it changes.
- **Integration (64.5).** Refresh: a merged draw answers FULL only when its program inputs change (material, pool
  geometry replaced); a row joining or leaving changes the offsets and the table, not the render object (the
  `copy-rows` and `static-draws` rules read the group, not the row). Shadows: both maps' passes take merged draws through
  the shadow source of the group's material; the static map's reach test and `withEmptyInstanceDraws` pick rows into
  the pass's offsets. Other cameras (probes, captures, bakes) read the rows' other-camera arguments as today. Picking,
  the surface cache, decal projectors and the editor's scene assets read rows from the table, never from a render
  object. The warmer keys a merged draw by material, layout and path (one held draw a key). Wind marks (an attribute
  added or removed) move a row to the pool of its new layout. Motion vectors read the table's last world.

### D1704: the static map shifted at a step (64.7)

- **Two static targets.** The static map is drawn into one of two targets of its size (ping-pong; +6.6 MB at low). The
  underlay reads the current one.
- **At a step across the light** (same light direction, same depth window within its pad): the new target is cleared;
  the overlap of the old map is drawn into it by a quad (the underlay's arithmetic: whole-texel offset, depth moved by
  `× scale + shift` when the place along the light moved); then only the uncovered strips (one for a one-axis step, two
  for a two-axis step: about 20 % and 36 % of the map) are drawn by the static pass with the map's own target, a
  viewport and scissor cut to each strip and a camera cut to each strip's frustum, the casters met by that frustum only
  (the static pass's reach test). Public API only.
- **A whole drawing stays** for a light turn past `staticShadowTurnDeg`, a depth window moved past its pad, a step
  larger than the map, a change within reach in the same frame (default; R8), quality changes and a new renderer.
- **Counted.** `shadowMaps.staticBy.shift` (drawings by shift), `shiftStrips`, `shiftCasters`; `?staticShift=off` (on
  the `--tl-page` list) draws whole maps; `?staticShift=check` (bench only, not on the shell's list) draws both once a
  step and counts differing texels (`shadowMaps.shiftTexelsOff`).

## 4. Format additions

None stored. No manifest or export field. Additions: the engine action name `quit` (UI documents, checked with the
others), `ctx.app` (script API), constants `QUIT_SAVE_WAIT_MS` (game-host). Run-time switches: page flags `rowMerge`,
`staticShift`. Diagnostics: `app.quitRefused`, `app.quitSaveTimeouts`, `copyRows.mergedPath`, `copyRows.mergedDraws`,
`copyRows.offsetsIssued`, `copyRows.poolBytes`, `poolFree`, `shadowMaps.staticBy.shift`, `shiftStrips`, `shiftCasters`,
`shiftTexelsOff`.

## 5. Items (the contract)

Unit tests in Node at the boundary each item changes; counts, never time.

| Item | Builds | Proven by | Days |
|---|---|---|---|
| 64.0 | **Opening.** three.js check: `npm view three version` (0.187.0 pinned); a newer release's notes read against `docs/three-upgrade-checklist.md` (rows `occlusion-instances.ts`, `occlusion-passes.ts`, `observer-refresh.ts`, `static-draws.ts`, `copies-gpu.ts`, `cached-shadow.ts` first) and whether r187 asks for `indirect-first-instance` when the adapter has it; assessment in §11, no update. Reserve `D1800–D1849 for branch phase-64` in `docs/audit-2026-09-22.md`. Whether this host's Iris Xe (Chromium, Vulkan) offers `indirect-first-instance`, read once from the bench page. `df -h /`. Branch `phase-64`. | Results | 0.1 |
| 64.1 | **U15: quit.** `ctx.app` (`canQuit`, `quit()`), the request in the step's output (page and worker); `quit` in `UI_ENGINE_ACTIONS`, the shell's case, MCP's engine action; the host's order (saves first, stepping stops, writes awaited up to `QUIT_SAVE_WAIT_MS`, `window.close()`); the shell's exit path proven. Manual: script API (`ctx.app`), UI engine actions, desktop export guide ("Quitting"), MCP tool docs. Acceptance per U15 on a Linux desktop build of a test project (not a game repo) under Xvfb: a title button `quit` clicked (xdotool) and a script `ctx.app.quit()` in the step that saves: exit code 0, time from the request to exit, and the save on disk (a second launch loads the slot and quits only if it holds the marker). A pad's A press: unverified on device. | unit: a step that saves then quits takes the save request before the quit request; a second `quit()` adds none (1); `canQuit` false: `cannot_quit`, no request, the shell's case logs and counts (1); the host with a save backend that answers late closes the window once, after the write settled; with a write that never settles, once at the wait's end, counted (2); the worker simulation carries the request with its saves (1); `canQuit` true only on the `tlgame://game` origin outside Play (1); the UI document check takes `quit` (1) | 1.5 |
| 64.2 | **Fix 5: pools.** Geometry pools per material and layout; mesh levels placed once, base vertex and first index in the rows' arguments; grow and free list; counted. | unit (real copy sets and table): 60 rows of 4 models × 3 levels over 2 materials and 2 layouts make 4 pools, each mesh level placed once; a set let go frees its ranges and a new set reuses them; a growth replaces the geometry once (2) | 1.5 |
| 64.3 | **Fix 5: the per-draw table.** Every per-row uniform moved into the table; the slot-to-row array; with `indirect-first-instance` the merged path, without it today's path; `?rowMerge=off`. Stored WGSL digests moved with the kernels and builds. | unit: a row's table entry equals today's uniforms for the same row (list base, cap, state, output, level, local, bend, shrink, last world, fade) after each of 8 changes (1); the slot-to-row array maps every listed slot to its row (1); a device without the feature, and `rowMerge=off`, build one render object a row as today (1); the stored WGSL (1) | 1.5 |
| 64.4 | **Fix 5: merged render objects.** One render object a group; the offsets array per pass from the table; empty groups not handed; own count of indirect draws issued. Plan 63's late-copy rule unchanged. | unit (a real two-pass frame in Node over 200 copy-set rows in 6 groups, a transparent and a role-`none` draw, a shadowed light): the first render hands 6 group objects plus the others, each with as many offsets as its rows listed; the second render's lifted rows stay lifted; with `rowMerge=off` 200 (2); a row's list emptied leaves it out of the offsets, an empty group is not handed (1) | 1.5 |
| 64.5 | **Fix 5: integration.** The refresh rule on groups; both shadow maps (shadow sources, static reach, `withEmptyInstanceDraws`); other cameras; picking, surface cache, decal projectors, the editor's scene assets reading the table; the warmer's keys; wind marks; motion vectors. Checklist rows changed where a hook's reliance moved. | unit: a still group gets FULL only on its first pass; a row joining or leaving gives no FULL, a pool growth one (1); the static map's pass over 50 static rows hands one merged draw a group with only the rows in reach; the dynamic map leaves static rows out (1); the warmer builds one program a group key, not a row (1); a pick at a copy finds its set and copy with merging on and off (1); a wind mark added moves the row to the other layout's pool (1) | 2 |
| 64.6 | **Fix 5: bench.** This host's TOP-shaped export, low, `rowMerge` on and off alternated in the same hour (§6). D1751 and D1700 closed or narrowed with the readings. | Results | 0.5 |
| 64.7 | **D1704: the static map shifted at a step.** Two targets, the overlap quad, the strips' pass and cameras, the whole-drawing cases, counts, `?staticShift=off`, `?staticShift=check`. | unit (CPU reference in Node: orthographic depth of boxes into texels): a one-axis and a two-axis step give strips covering exactly the uncovered texels, no overlap, no gap (1); shifted plus strips equals a whole drawing texel for texel, including a caster across the seam and a move along the light within the pad (1); the casters handed to the strips are those meeting a strip's frustum (1); a turn, a depth move past the pad, a step larger than the map and a change within reach draw whole (1); the underlay reads the current target after each swap (1) | 2.5 |
| 64.8 | **After and docs.** The after bench on this host (§6). `voxel-engine.md` (§3 shadows: the static map's shift; §6 row 6: merged draws and pools); the manual's script API, UI and desktop export pages; the register's rows (§8); D-rows closed or narrowed with readings; TOP's answer in `docs/requests/top-reborn-<date>.md` (U15). | the docs check; Results | 0.75 |
| — | One `tools/gate.sh check` before the merge. | gate | 0.25 |

Total about 12.1 days.

## 6. The bench (recorded, never gating)

- **This host only.** `top-shaped measure --dir <export>` (export served statically, the backend stopped), low,
  1280 × 720, 30 Hz cap, headless Chromium on the Iris Xe, page `capture=600`, the crowd at 70 characters as 63.4.
  Routes `town-walk`, `town-turn`, `town-strafe`, `edge-walk`. Host load, `gpuProcesses` and `playtests` beside each run.
  Data in `~/.cache/thirdlight-voxel-bench/p64/`.
- **Fix 5 (64.6).** `rowMerge` on, off, on, off in the same hour. Read: render objects handed by pass (first ~940
  today), indirect draws issued, first and second render own ms, the dynamic map's and the static map's drawing ms,
  page own mean and p90, intervals by refreshes, programs built after ready. Aim (not a gate): the first render's render
  objects under 200 and its own ms from 9–10 to about 4; page own on town-walk from 23 to about 17–18.
- **D1704 (64.7, in its item).** `staticShift` on and off alternated on `town-walk`: static drawings a minute by cause
  (shift, step whole, within, missed), a drawing's ms (shift against whole), frames over half a refresh late a minute,
  intervals by refreshes, `shiftTexelsOff` on a `check` run (expected 0). Aim: a step's drawing from 12.5–25 ms to
  about 6–9 ms.
- **The after (64.8).** The phase against all its flags off together, alternated new, old, new, old, all four routes:
  the 63.4 table's rows again plus render objects a pass and static drawings by cause.
- One medium town-walk after, "unverified on target hardware".
- **Quit (64.1).** Not a bench: exit code and time to exit, 5 runs each path, under Xvfb.

## 7. Risks

- **`window.close()` may not close the window.** Chromium closes only windows a script opened; Electron's behaviour for
  its own windows is to be proven in 64.1 under Xvfb. The fallback is the one-function preload (R2), about half a day
  more.
- **A save may not be on disk when the process ends.** A write's transaction `complete` means the browser process took
  it; whether it is on disk at exit depends on Chromium's IndexedDB commit and the shell's shutdown. The acceptance
  reads it back on a second launch. If it fails, the quit's writes ask for strict durability (R1).
- **Pools waste memory.** Freed ranges are not compacted this phase; a long session that lets many sets go may hold
  dead ranges. Counted (`poolFree`); compaction is a later item if the numbers say so.
- **The feature may be missing.** If this host's or a player's GPU lacks `indirect-first-instance`, fix 5 gives
  nothing there (today's path). 64.0 reads it on this host first; if missing here, the plan stops for the lead before
  64.2.
- **Merged draws change three's sorting.** One render object a group sorts once, by the group, not by each row's
  distance. Opaque rows only lose front-to-back order inside a group (more overdraw, GPU side; the GPU is idle today).
- **Fix 5 touches many readers.** Picking, the surface cache, decals, motion vectors, the warmer, both shadow maps.
  64.5 lists every reader it finds; one missed shows as a wrong pick or a stale shadow, not an error.
- **The static map shift can leave a seam.** A wrong offset or depth shift shows as a shadow line along a strip's
  edge. The CPU reference proves the arithmetic; the GPU count (`shiftTexelsOff`) is the bench's check; no picture is
  asked by the lean run, so a seam on Steam-CT is unverified until the owner plays.
- **Estimates.** Fix 5 is 7 days of the 12 (inside Q14's 5–8). A larger fix 5 is cut at 64.4 (merged objects in the
  main passes only), with the shadow integration a D-row.

## 8. Owner decisions (what he would notice in a game)

1. **Quit in a browser export.** Default: the Quit button does nothing there; the game reads `canQuit` and hides it.
   Alternative: the engine shows a short note "Close the tab to quit".
2. **Quit while testing in the editor (Play).** Default: does nothing and writes a log line, as in a browser.
   Alternative: it stops Play, as the Stop button does.
3. **Quit while a save is still being written.** Default: the game waits up to 1.5 s for the save, then closes anyway
   (a slow disk could lose that save; it is logged). Alternative: the window stays until the save is written, however
   long.
4. **Props one frame late round corners (plan 63, decision 5).** Fix 5 makes the second pass's copies far cheaper.
   Default: keep the one-frame-late props (the cheaper frame). Alternative: draw them in the same frame again
   (`lateCopies=same` as the default) if 64.6 shows the cost is under 1 ms.
5. **Shadows while walking in a town.** Default: the static shadow map shifts at a step (no hitch every couple of
   seconds) once its texel check reads 0 on this host. Alternative: off until he has walked a town himself.

## 9. Questions for the independent reviewer (architecture)

- **R1 — quit and saves ordering.** The step's saves handed before the quit; stepping stops; writes awaited up to
  1,500 ms; then `window.close()`. Is "settled" (written or refused) the right wait, or should the quit's writes ask
  for strict IndexedDB durability? Should the wait also cover a save requested by a script in the steps still in
  flight on a worker when the quit arrives (the worker's queue)? Is stopping the simulation before the close right,
  or should it step on (a game's exit animation) until the window goes?
- **R2 — the shell's exit path and safety.** (a) `window.close()` from the page, the existing `window-all-closed` →
  `app.quit()` → `before-quit` flush, no new channel — default; (b) a sandboxed preload with one `contextBridge`
  function and one IPC message whose handler only closes the game window; (c) a navigation to a reserved
  `tlgame://game/` path the shell's `will-navigate` turns into a close. Is (a) safe as "nothing new for the page"? Exit
  code 0 by `app.quit()` in every case? Steam's SIGTERM path unchanged? Windows: the same path, unverified on device.
- **R3 — `canQuit`'s source.** The page's origin `tlgame://game` and not Play (default), against the user agent's
  `Electron/` (`ctx.system.browser === 'desktop'`) or a query the shell adds. Which can a browser page not fake into a
  wrong true?
- **R4 — fix 5's pools.** One vertex and index pool per material and layout, base vertex in the arguments, free list
  without compaction. Is the group key (material, layout, role, shadow class, side, order) complete? Are levels and
  cross-fades right with a shared pool?
- **R5 — the per-draw table.** `firstInstance` = list base, a slot-to-row array for the row's entry: is that better
  than a row index packed in the list entry? Which of today's per-row uniforms can a row change without the table being
  written in the same frame (motion vectors' last world)?
- **R6 — the fallback without `indirect-first-instance`.** Today's path kept whole, chosen per device. Is keeping two
  paths right, or should rows without the feature merge another way (a per-draw vertex attribute offset)?
- **R7 — three hooks.** `setIndirect`'s offsets array and `indirectOffset` set per pass are public; the refresh rule
  and `static-draws` already hook `setupObserver`. Does r187 rebuild anything when an offsets array changes length? Is
  any new private member needed (each would be a checklist row)?
- **R8 — the static map shift's correctness.** At seams (a caster across a strip's edge drawn under the scissor), along
  the light (depth moved within the pad), at the dynamic square's edge and the underlay, at medium and high (larger
  maps, other step sizes). Should a change within reach use the same partial drawing (its box's footprint) in this
  phase, or stay a whole drawing?
- **R9 — estimates.** About 12 days: quit 1.5, fix 5 7, D1704 2.5, opening, after and gate 1.1.

## Reviewer verdict

(Empty: written by the independent reviewer before 64.1 starts; binding.)

## 10. Progress

| Item | State |
|---|---|
| 64.0 | not started |
| 64.1 | not started |
| 64.2 | not started |
| 64.3 | not started |
| 64.4 | not started |
| 64.5 | not started |
| 64.6 | not started |
| 64.7 | not started |
| 64.8 | not started |

## 11. Results

None yet.

## 12. Left out

- Skinned parts drawn another way for characters that wear their own parts ("no partner").
- Voxel surfaces' and kit pieces' full refresh every pass (`perf-recommendations.md` row 61).
- Compaction of the geometry pools.
- A change within the static map's reach drawn as a partial drawing (unless the reviewer moves it in, R8).
- Quit on Windows and with a pad on a Deck: the same path, unverified on device.
- Medium and high on target hardware.
