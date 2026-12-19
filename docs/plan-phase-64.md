# Plan — phase 64: quit, fewer set draws, static map steps

**Status: APPROVED 2026-12-19 (all five §8 defaults). The independent reviewer approved it with changes (the verdict below, binding).** Written from a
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

Expected size: about 13.5 days (§5).

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| The engine actions are a frozen list; `quitToTitle` is deprecated (it restarts the run) | `project-model` `ui-documents.ts:391`, `:402` | `quit` is a new name on the list, checked like the others; nothing to do with `quitToTitle` |
| The game shell dispatches engine actions by name | `game-host` `shell.ts:330–420` | `quit` is one more case calling a host dependency |
| `ctx.system.browser` is `'desktop'` when the user agent says Electron | `shared` `system-families.ts:44`, `runtime` `script-context.ts:95` | A frozen start argument already reaches the simulation (page or worker); `ctx.app.canQuit` can come the same way |
| Saves: the simulation asks (`takeSaveRequests` after a step), the page writes IndexedDB slots in one transaction each; the settings document is in `localStorage` (synchronous) | `project-saves.ts` header, `host.ts:929`, `:1383`, `sim-remote.ts:555` | A quit request taken in the same drain as the step's save requests can wait for the save service before the window closes |
| The save service queues its work and holds a save with a picture while the renderer starts; the shell's `save` action writes through the same queue; slot transactions name no durability (Chromium's default is relaxed) | `project-saves.ts` (`enqueue`, `held`, `pictureWaits`, `transact`), `shell.ts:289` | The quit waits for the service to be idle, not for a list of writes; slot writes ask for strict durability |
| The shell: no preload, `contextIsolation`, `sandbox`; `window-all-closed` → `app.quit()`; `before-quit` → `flushStorageData()`; SIGTERM and SIGINT → `app.quit()` (Steam's Exit game) | `desktop-shell` `main.ts:46–60`, plan 58 §3 "The window" | The exit path with the storage flush exists. A page closing its own window enters it; no new channel is needed if `window.close()` closes an Electron window not opened by script (64.1 proves it under Xvfb) |
| Electron under Xvfb on this host runs the shell and writes files, but does not draw WebGPU | plan 62 §10 62.6, plan 63 §11 | Exit code, timing and a save on disk are checkable there; the picture is not needed for them |
| Copy rows: one render object a row; per-row values by `onObjectUpdate` uniforms (list base, cap, state, output, level, local, bend, shrink reach) | `three-adapter` `copy-rows-draw.ts:73–99` | Every such uniform moves into a per-draw table for rows to share a render object; mode and list follow the pass, not the row |
| A list (its base and cap) belongs to a model's level, and every mesh of that level is a row on it | `copy-rows.ts` (`Output.rows`, `makeOutputs`) | A list's base does not name a row: two meshes of one level in one material share it |
| A cached static map's pass draws a row directly (no arguments, `instanceCount` = cap, mode 1), and a static-only set has no row in the frame's table | `occlusion-instances.ts` `drawCopies`, `copy-rows.ts` `staticOnly` | A merged draw needs a static argument set a row, keyed by the row itself |
| A model's shared draws sit under a holder at the origin; a set drawing its own rows sits under its own world | `copy-share.ts` | Rows merge only under one world |
| The occlusion table sets `geometry.indirectOffset` per pass for each row (first, second, other cameras) | `occlusion-instances.ts:421–428`, `:804` | The array form fits the same place: one array per pass, set before the draw |
| `occlusion-whole.ts` already swaps `indirect` and `indirectOffset` around a draw (number or array typed) | `occlusion-whole.ts:213–221` | The engine already uses the public fields; no private member is needed to hand an offsets array |
| r187 leaves indirect draws out of `info.render.drawCalls` | plan 63 Q12 | The phase counts its own indirect draws issued |
| Rows are read by the surface cache, decal projectors, cover rows and the editor's scene assets | `adapter-surface-cache.ts`, `decal-projectors.ts`, `cover-rows.ts`, `editor` `scene-assets.ts` | Each is a reader fix 5 must keep right (64.5) |
| Static map: whole-texel grid in the light's frame, steps of a fraction of the square's half side, 1,288² at low (65.4 m, 5.08 cm texels, 13 m steps of 256 texels); the dynamic map takes the static depths by a full-map quad (`ShadowUnderlay`: offset, depth `× scale + shift`) | `cached-shadow.ts:8–40`, `:351`; plan 62 §11 "D1704" | The shift copy is the underlay's arithmetic again, from one static target to another |
| three's `updateShadow` sets `renderer.autoClear` true before `renderShadow`, and a WebGPU clear is the pass's load operation: a scissor does not bound it | r187 `RendererUtils.js:58`, `WebGPUBackend.js:1031` | Every pass run through `updateShadow` clears the whole map: the strips are drawn inside one `updateShadow`, by the overridden `renderShadow` |
| The static pass keeps the casters it drew (`drawnWith`), its count (`drawn`, which turns the underlay on) and the revision's kept changes, holds and arrivals, all reset or taken by a drawing | `cached-shadow.ts:295–310`, `:870–892` | A shift is not a drawing for them |
| One key-light map, no cascades; its side is a project's choice up to 4,096 | `cached-shadow.ts`, `scene-v3.ts:211` | The second static target is +6.6 MB at low and about +105 MB at a 4,096 map |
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
  inside the shell) and the page is not Play. Read once on the page (`location.origin`) and handed as a start argument
  like `ctx.system`, never simulation state; never the user agent. The scheme and host are defined once, in
  `@thirdlight/shared`, and the shell and game-host import them. A browser export and Play read false.
- **Order of a quit.** The step that asks is finished, and it is the last: the runtime latches at a quit request and
  runs no later step, on the page and in a worker alike. The host stops the simulation by the path dispose uses
  (`stop`, then `settled`: a worker's last output lands with its saves), hands the save requests to the save service
  (saves before the quit) and ignores input. It then waits for the save service to be idle (`idle()`: its queue empty
  and nothing held; a save held for its picture goes without it), at most `QUIT_SAVE_WAIT_MS` (1,500 ms, in
  game-host); work still open then is counted (`app.quitSaveTimeouts`) and logged. The settings document is already
  written (synchronous). Then the page calls `window.close()`. The UI action takes the same order. Slot writes ask
  for strict durability (every write, not only a quit's): a write that settled is on disk.
- **The shell's exit.** Unchanged path: the window closes, `window-all-closed` calls `app.quit()`, `before-quit` flushes
  storage, the process exits 0. No preload, no IPC, no new permission: a page could already close its own window, so
  the shell gives the page nothing new. The game host registers no `beforeunload` (Electron cancels a close on one,
  silently). If Electron 45 refuses `window.close()` from a page it did not open by script, the fallback is a
  sandboxed preload exposing one function without arguments over one IPC channel; its handler checks that the sender
  is the game window's main frame on `tlgame://game` and only calls `win.close()` (R2).

### Fix 5: rows that share a material in one render object (64.2–64.6)

- **Groups.** Rows join one **merged draw** when they share: material instance, vertex layout (attributes, formats,
  index format), pool chunk, the world they are drawn under (a model's shared draws, under holders at the origin,
  merge across models; a set drawing its own rows merges its own rows only), occlusion role (first-pass, both-pass
  box, second-pass), shadow class (static caster, moving caster, no shadow), near-shadow or not, `receiveShadow`,
  layers, side and render order. A row whose draw binds anything per object that is neither in the key nor in the
  table (a depth pyramid it reads, paint) stays one render object a row. Transparent rows and wind materials (each
  its own instance) stay one render object a row unless rows share that one instance.
- **Pools (64.2).** Vertex and index pools per material and layout, in chunks of one fixed size (a constant in
  three-adapter; a mesh larger than a chunk takes a chunk of its own): every mesh level that a group's rows draw is
  placed once (its first index and base vertex written into each row's indirect arguments, so a mesh keeps its index
  width). A pool grows by a new chunk, never by writing a larger buffer again: a new mesh uploads its own range only.
  A freed mesh's range goes on its chunk's free list; a chunk left empty is let go; no compaction this phase (counted:
  `copyRows.poolBytes`, `poolFree`, `poolChunks`).
- **The per-draw table (64.3).** One storage array, an entry a row (keyed by the row for its life): its list base, cap,
  copies' first place, state, output, level, local matrix, bend, shrink reach and its range's start. Every field is
  written in the place and frame the value it mirrors is (those that follow the frame's listing, with the frame's
  table); none waits for a draw hook. What follows the pass and not the row (the mode, whether the pass reads its
  list) is a value of the merged draw set before each pass. The world is not in the table (it is in the group key),
  so motion vectors need no last world. **Which row an instance is**: a row takes a range of `cap` places of its own
  in a range space (a list's base cannot name it: the meshes of one level share a list); its arguments carry
  `firstInstance` = the range's start, a `u32` a place of the range space names the row (written when ranges are laid
  out), and the vertex stage takes its place in the list as `instance_index` less the start. Every argument set of a
  row holds at most `cap` instances (asserted where arguments are written), so no draw reads into another row's
  range. A row has four argument sets: the two view passes', the other cameras' and a static one (instances = `cap`,
  none while the set is not placed) kept by the row itself, since a set placed for the static map alone has no row in
  the frame's table. **One table, two ways to find the row**: with `indirect-first-instance` the merged path above;
  without it one render object a row whose only per-object value is its row, reading the same table. Chosen once at
  device creation from `device.features`, counted `copyRows.mergedPath` (`first-instance` or `per-row`);
  `?rowMerge=off` (on the `--tl-page` list) forces `per-row` for the A/B.
- **Merged render objects (64.4).** A merged draw is one mesh on a pool chunk's geometry with the group's material; before
  each pass's draw the table sets its `indirectOffset` to the array of its rows' argument offsets for that pass (rows
  with nothing listed this pass left out; an empty array: the draw is not handed; the arrays are kept and refilled,
  not made a pass). Three issues one indirect draw an offset in one `_renderObjectDirect`. No pass draws a merged
  row directly: the static map's pass hands the static argument sets. Plan 63's late copies (rule Q13) are
  unchanged: what a pass lists is what the table already decides; only how many render objects carry it changes.
- **Integration (64.5).** Refresh: a merged draw answers FULL only when its program inputs change (material, pool
  geometry replaced); a row joining or leaving changes the offsets and the table, not the render object (the
  `copy-rows` and `static-draws` rules read the group, not the row). Shadows: both maps' passes take merged draws through
  the shadow source of the group's material; the static map's reach test and `withEmptyInstanceDraws` pick rows into
  the pass's offsets. Other cameras (probes, captures, bakes) read the rows' other-camera arguments as today. Picking,
  the surface cache, decal projectors and the editor's scene assets read rows from the table, never from a render
  object. The warmer keys a merged draw by material, layout and path (one held draw a key). Wind marks (an attribute
  added or removed) move a row to the pool of its new layout. Motion vectors: a merged draw's world is its group's
  (three's own previous world); the copies stand still, as today.

### D1704: the static map shifted at a step (64.7)

- **Two static targets.** The static map is drawn into one of two targets of its size (ping-pong; the second made at
  the first shift: +6.6 MB at low, about +105 MB at a 4,096 map, counted in the shadow maps' bytes). The underlay
  reads the current one (its texture's value swapped, no new program).
- **At a step across the light** (same light direction, same depth window within its pad), in one `updateShadow`
  whose overridden `renderShadow` makes two or three renders into the new target: the first clears it and draws only
  the overlap of the old map by a quad (the `ShadowUnderlay` class again, not a copy of it: whole-texel offset, depth
  moved by `× scale + shift` when the place along the light moved); then, with `renderer.autoClear` off (three's
  `updateShadow` turns it on, and a clear ignores a scissor), one render a strip (one for a one-axis step, two for a
  two-axis step, not overlapping: about 20 % and 36 % of the map) under the target's scissor set to the strip. The
  strips are drawn with the map's own camera and matrices (the same projection as a whole drawing, so a caster across
  a strip's edge is rasterized as it would be whole); only the reach test is cut to a strip (its box along the light,
  grown a texel), through the static pass's reach test and `withEmptyInstanceDraws`. Public API only.
- **A shift is not a drawing for the map's records.** The casters the map was drawn with (`drawnWith`) are kept and
  the strips' added; the map's count stays non-zero while the overlap holds anything (the underlay stays on); the
  revision gives a shift only the changes whose boxes lie wholly inside the strips: every other kept change, hold and
  waiting arrival stays as it was, and takes its whole drawing when it would have without the step.
- **A whole drawing stays** for a light turn past `staticShadowTurnDeg`, a depth window moved past its pad, a step
  larger than the map, a change within reach that is due (the square takes its texels), a missed caster, quality
  changes and a new renderer.
- **Counted.** `shadowMaps.staticBy.shift` (drawings by shift), `shiftStrips`, `shiftCasters`; `?staticShift=off` (on
  the `--tl-page` list) draws whole maps; `?staticShift=check` (bench only, not on the shell's list) draws both once a
  step and counts the texels whose depths differ by more than 1 cm along the light (`shadowMaps.shiftTexelsOff`) and
  the longest run of them in a row or column (`shiftRunOff`). Two drawings from two centres differ in single texels
  on casters' outlines (rounding); a seam is a run.

## 4. Format additions

None stored. No manifest or export field. Additions: the engine action name `quit` (UI documents, checked with the
others), `ctx.app` (script API), constants `QUIT_SAVE_WAIT_MS` (game-host). Run-time switches: page flags `rowMerge`,
`staticShift`. Diagnostics: `app.quitRefused`, `app.quitSaveTimeouts`, `copyRows.mergedPath`, `copyRows.mergedDraws`,
`copyRows.offsetsIssued`, `copyRows.poolBytes`, `poolFree`, `poolChunks`, `shadowMaps.staticBy.shift`, `shiftStrips`,
`shiftCasters`, `shiftTexelsOff`, `shiftRunOff`. Moved, not added: the shell's scheme and host into `@thirdlight/shared`.
Changed for every build: slot writes ask for strict durability.

## 5. Items (the contract)

Unit tests in Node at the boundary each item changes; counts, never time.

| Item | Builds | Proven by | Days |
|---|---|---|---|
| 64.0 | **Opening.** three.js check: `npm view three version` (0.187.0 pinned); a newer release's notes read against `docs/three-upgrade-checklist.md` (rows `occlusion-instances.ts`, `occlusion-passes.ts`, `observer-refresh.ts`, `static-draws.ts`, `copies-gpu.ts`, `cached-shadow.ts` first) and whether r187 asks for `indirect-first-instance` when the adapter has it; assessment in §11, no update. Reserve `D1800–D1849 for branch phase-64` in `docs/audit-2026-09-22.md`. Whether this host's Iris Xe (Chromium, Vulkan) offers `indirect-first-instance`, read once from the bench page. `df -h /`. Branch `phase-64`. | Results | 0.1 |
| 64.1 | **U15: quit.** `ctx.app` (`canQuit`, `quit()`), the request in the step's output (page and worker); `quit` in `UI_ENGINE_ACTIONS`, the shell's case, MCP's engine action; the runtime's latch (no step after the one that asked); the host's order (stop and settle, saves first, the save service's `idle()` awaited up to `QUIT_SAVE_WAIT_MS`, `window.close()`); slot writes with strict durability; the scheme and host moved to shared; the shell's exit path proven first, before the rest is built (`window.close()` under Xvfb; else the preload of R2). Manual: script API (`ctx.app`), UI engine actions, desktop export guide ("Quitting"), MCP tool docs. Acceptance per U15 on a Linux desktop build of a test project (not a game repo) under Xvfb: a title button `quit` clicked (xdotool) and a script `ctx.app.quit()` in the step that saves: exit code 0, time from the request to exit, and the save on disk (a second launch loads the slot and quits only if it holds the marker). A pad's A press: unverified on device. | unit: a step that saves then quits takes the save request before the quit request; a second `quit()` adds none; no step runs after it, page and worker (1); a save held for its picture is written without it before the close (1); `canQuit` false: `cannot_quit`, no request, the shell's case logs and counts (1); the host with a save backend that answers late closes the window once, after the write settled; with a write that never settles, once at the wait's end, counted (2); the worker simulation carries the request with its saves (1); `canQuit` true only on the `tlgame://game` origin outside Play (1); the UI document check takes `quit` (1) | 1.5 |
| 64.2 | **Fix 5: pools.** Geometry pools per material and layout, in fixed chunks; mesh levels placed once, base vertex and first index in the rows' arguments; a new chunk on growth, free lists, an empty chunk let go; counted. | unit (real copy sets and table): 60 rows of 4 models × 3 levels over 2 materials and 2 layouts make 4 pools, each mesh level placed once; a set let go frees its ranges and a new set reuses them; a pool past a chunk adds one and uploads only the new mesh's range; a chunk left empty is let go (2) | 1.5 |
| 64.3 | **Fix 5: the per-draw table.** Every per-row uniform moved into the table (both paths read it); a range of its own a row and the range-to-row array; `firstInstance` and base vertex in the arguments the kernels write; the static argument set a row; with `indirect-first-instance` the merged path, without it one render object a row; `?rowMerge=off`. Stored WGSL digests moved with the kernels and builds. | unit: a row's table entry equals today's uniforms for the same row (list base, cap, copies, state, output, level, local, bend, shrink) after each of 8 changes, in the frame of the change (1); two meshes of one level in one material get two ranges, and every place of a range names its row (1); no argument set holds more instances than its row's `cap`; a set placed for the static map alone has a static argument set (1); a device without the feature, and `rowMerge=off`, build one render object a row reading the same table (1); the stored WGSL (1) | 2 |
| 64.4 | **Fix 5: merged render objects.** One render object a group; the offsets array per pass from the table; empty groups not handed; own count of indirect draws issued. Plan 63's late-copy rule unchanged. | unit (a real two-pass frame in Node over 200 copy-set rows in 6 groups, a transparent and a role-`none` draw, a shadowed light): the first render hands 6 group objects plus the others, each with as many offsets as its rows listed; the second render's lifted rows stay lifted; with `rowMerge=off` 200 (2); a row's list emptied leaves it out of the offsets, an empty group is not handed (1); a set under its own world and a share's rows of the same material make two groups (1) | 1.5 |
| 64.5 | **Fix 5: integration.** The refresh rule on groups; both shadow maps (shadow sources, static reach, `withEmptyInstanceDraws`); other cameras; picking, surface cache, decal projectors, the editor's scene assets reading the table; the warmer's keys; wind marks; motion vectors. Checklist rows changed where a hook's reliance moved; `voxel-engine.md` §6 row 6 in the same commit. | unit: a still group gets FULL only on its first pass; a row joining or leaving gives no FULL, a pool growth one (1); the static map's pass over 50 static rows hands one merged draw a group with only the rows in reach; the dynamic map leaves static rows out (1); the warmer builds one program a group key, not a row (1); a pick at a copy finds its set and copy with merging on and off (1); a wind mark added moves the row to the other layout's pool (1) | 2.5 |
| 64.6 | **Fix 5: bench.** This host's TOP-shaped export, low, `rowMerge` on and off alternated in the same hour (§6). D1751 and D1700 closed or narrowed with the readings. | Results | 0.5 |
| 64.7 | **D1704: the static map shifted at a step.** Two targets, the overlap quad and the strips in one `updateShadow` (clear once, scissor a strip, the map's own camera), the map's records kept across a shift, the whole-drawing cases, counts, `?staticShift=off`, `?staticShift=check`. Checklist row `cached-shadow.ts` (what `updateShadow` resets, the clear, the target's scissor); `voxel-engine.md` §3 in the same commit. | unit (CPU reference in Node: orthographic depth of boxes into texels): a one-axis and a two-axis step give strips covering exactly the uncovered texels, no overlap, no gap (1); shifted plus strips equals a whole drawing texel for texel, including a caster across the seam and a move along the light within the pad (1); the casters handed to the strips are those meeting a strip's box (1); a turn, a depth move past the pad, a step larger than the map and a due change within reach draw whole (1); the underlay reads the current target after each swap (1). The real `CachedShadowNode` in the adapter's frame order: the pass clears once a shift (the renders after the first load); a caster drawn before a shift and changed after it draws the map again; empty strips leave the underlay on; a change kept under the rim in the overlap is still kept after a shift, one inside a strip is taken (2) | 3 |
| 64.8 | **After and docs.** The after bench on this host (§6). The register's rows (§8); D-rows closed or narrowed with readings; TOP's answer in `docs/requests/top-reborn-<date>.md` (U15). | the docs check; Results | 0.5 |
| — | One `tools/gate.sh check` before the merge. | gate | 0.25 |

Total about 13.4 days. Items are built in this order. 64.7 does not wait for fix 5's readings: if 64.5 runs past its
days, 64.7 is still built in this phase and fix 5's rest moves to the next; fix 5 is not merged half way (R9).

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
  intervals by refreshes, `shiftTexelsOff` and `shiftRunOff` on a `check` run (expected: single texels on outlines,
  no run over 8 texels). Aim: a step's drawing from 12.5–25 ms to about 6–9 ms.
- **The after (64.8).** The phase against all its flags off together, one alternated pair (new, old) on `town-walk`
  and `town-turn`: the 63.4 table's rows again plus render objects a pass and static drawings by cause. 64.6 and
  64.7 already hold each fix's own A/B.
- One medium town-walk after, "unverified on target hardware".
- **Quit (64.1).** Not a bench: exit code and time to exit, 5 runs each path, under Xvfb.

## 7. Risks

- **`window.close()` may not close the window.** Chromium closes only windows a script opened; Electron's behaviour for
  its own windows is to be proven in 64.1 under Xvfb. The fallback is the one-function preload (R2), about half a day
  more.
- **A save may not be on disk when the process ends.** A write's transaction `complete` means the browser process took
  it; whether it is on disk at exit depends on Chromium's IndexedDB commit and the shell's shutdown. The acceptance
  reads it back on a second launch. Slot writes ask for strict durability (R1), so a settled write is on disk.
- **Pools waste memory.** Freed ranges are not compacted this phase; a long session that lets many sets go may hold
  dead ranges in chunks that are not empty. Counted (`poolFree`); compaction is a later item if the numbers say so.
  The pools hold a second copy of each mesh level's vertices beside the set's own geometry (counted, `poolBytes`).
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
- **The static map becomes a mosaic of moments.** Its texels are no longer all of one drawing. Every caster change is
  still reported and takes its drawing as today; a record a shift forgets (the casters drawn, a kept change) shows as
  a stale shadow, not an error. 64.7's tests on the real node are for this.
- **The second static target at large maps.** About +105 MB of GPU memory at a 4,096 map; made at the first shift,
  counted, unverified on target hardware.
- **Estimates.** Fix 5 is 8 days of the 13.4 (the top of Q14's 5–8). It is not cut to the main passes only: a row
  drawn merged in the view and alone in the shadow maps keeps both paths alive in one frame. If it runs long, its
  rest moves to the next phase behind `rowMerge` and 64.7 is built (R9).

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
   seconds) once its texel check shows no run of differing texels on this host. Alternative: off until he has walked a town himself.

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

## Reviewer verdict (2026-12-18, binding)

Read: AGENTS.md, this plan, `voxel-engine.md` §6, plan 63's rulings (Q11–Q16) and §11, plan 62 §11 "D1704", the upgrade
checklist, D1700, D1704, D1751, TOP's U15; `desktop-shell` (`main.ts`, `policy.ts`, `serve.ts`), `game-host`
(`shell.ts`, `host.ts`, `project-saves.ts`, `sim-state.ts`, `sim-remote.ts`), the exporter's bootstrap, `ui-documents.ts`,
`copy-rows.ts`, `copy-rows-draw.ts`, `copy-share.ts`, `occlusion-instances.ts`, `occlusion-whole.ts`,
`cached-shadow.ts`, `own-target-draw.ts`, and r187's `WebGPUBackend.js`, `RenderObject.js`, `ShadowNode.js`,
`RendererUtils.js`. Nothing built or run. The rulings win over any text they contradict; §2, §3, §5–§8 are edited to
match.

**Approve with changes.** The three parts are the right ones in the owner's order. Four of the plan's claims do not
hold against the code as written, and each is fixed below: the quit's wait misses saves the service holds (R1); a
list's base does not name a row (R5); the static map's pass draws rows directly and has no arguments to merge (R5);
the strips' passes would clear the map they are added to, and a shift would drop the map's records (R8).

- **R1 — wait for the save service, strict writes, no step after the quit.** "Settled" is the right wait, but of the
  service, not of "writes started": `project-saves.ts` queues its work and holds a save with a picture while the
  renderer starts (`held`, `pictureWaits`), and the shell's own `save` action writes through the same queue. The
  service gains one `idle()` (queue empty, nothing held; at a quit a held save goes without its picture) and the quit
  awaits it up to `QUIT_SAVE_WAIT_MS`. Slot writes ask for strict durability always (one option on the readwrite
  transaction in `transact`; saves are rare): `complete` then means on disk and the quit leans on no exit flush. No
  steps are in flight: the runtime latches at the step that asked (page and worker), and the host stops by the path
  dispose already uses (`stop`, `settled`), so a worker's last output lands with its saves before the wait. The
  simulation does not step on: a game plays its exit animation, then calls `quit()`.
- **R2 — (a), proven first.** The shell is unchanged, so the page gains nothing it could not do today; the exit is
  `app.quit()`'s 0 through `window-all-closed` and `before-quit`; SIGTERM and SIGINT are untouched; the page never
  names an exit code and reaches no `app.exit`. 64.1 proves `window.close()` under Xvfb before it builds the rest.
  The game host registers no `beforeunload` (Electron cancels a close on one, silently); the exporter's `pagehide`
  dispose stays. (c) is rejected: a navigation used as a command gives `will-navigate` a second meaning. If (b) is
  needed: one function without arguments, the handler checks the sender is the game window's main frame on
  `tlgame://game`, and only calls `win.close()`. Windows: the same path, unverified on device.
- **R3 — the origin.** A browser page cannot be served from `tlgame://game`; a user agent is anyone's to set, and a
  wrong true stops the simulation in a tab that then stays open. Read once on the page, handed as a start argument.
  `GAME_SCHEME` and `GAME_HOST` move to `@thirdlight/shared` (defined once; the shell and game-host import them).
- **R4 — pools yes, in chunks; the key is not complete.** Add to the key: the world a row is drawn under (a share's
  holder is at the origin, a set drawing its own rows is under its own world: three applies the object's world after
  the placement, so rows merge only under one), `receiveShadow` and layers (both key three's programs or passes),
  near-shadow, and the pool chunk. A row that binds anything per object outside the key and the table stays alone.
  Pools grow by a fixed-size chunk, never by a larger buffer written again (a town arriving would upload the whole
  pool in a frame); an empty chunk is let go. Levels and cross-fades are right as planned: the two levels are two
  rows, two indirect draws of one pool, on complementary pixels of the one dither.
- **R5 — a range of its own a row, not the list base.** `copy-rows.ts` gives every mesh of a level the same list
  (`Output.base`, `Output.rows`): two meshes of one level in one material would carry the same `firstInstance`, and
  their local matrices differ. Each row takes a range of `cap` places in a range space; `firstInstance` is its start,
  a `u32` a place names the row, the place in the list is `instance_index` less the start. This is still better than
  a row index packed in the list entry (every kernel that writes a list would change, and a list serves several
  rows). No argument set may hold more instances than `cap` (asserted). No field may lag: each is written where and
  when the value it mirrors is, never in a draw hook. Mode and list follow the pass and are the merged draw's own
  values. No last world: the world is in the key. The static map's pass draws rows directly today (`drawCopies`:
  no arguments, `instanceCount` = cap) and a static-only set has no frame row: each row keeps a fourth, static
  argument set of its own.
- **R6 — two paths, one table.** Nothing else can tell draws apart inside one render object (a per-instance buffer is
  offset by `firstInstance` too), so the path without the feature stays one render object a row. It reads the same
  table through one per-object value (its row), not today's ten uniforms: one shader source for the row's values, and
  `rowMerge=off` then tests the table too. The fallback and the switch are real on those terms; r187 asks for every
  feature the adapter has (`WebGPUBackend.js:231–246`), so the device has it wherever the adapter does.
- **R7 — no new private member.** r187's `draw` reads `geometry.indirectOffset` at each draw and loops the array
  (`WebGPUBackend.js:2181–2217`); nothing is keyed or cached by its length, and the pipeline does not see it. A merged
  geometry must keep `instanceCount` above 0 (`getDrawParameters` returns null at 0 and the draw is skipped whole).
  The offsets arrays are kept and refilled. 64.7 adds reliances to the `cached-shadow.ts` checklist row (R8), all on
  public members.
- **R8 — the shift is sound with four changes; a change within reach stays a whole drawing.** (1) **One clear.**
  `updateShadow` sets `autoClear` true and a WebGPU clear ignores the scissor: quad and strips go in one
  `updateShadow`, by the overridden `renderShadow`, with `autoClear` off after the first render. (2) **The map's own
  camera for the strips**, the scissor for the texels, a strip's box only for the reach test: the same projection as
  a whole drawing, so a caster across a strip's edge meets its kept half. (3) **A shift is not a drawing for the
  records**: `drawnWith` kept and added to, `drawn` non-zero while the overlap holds anything, the revision's kept
  changes, holds and arrivals untouched unless wholly inside the strips. Without this a caster in the overlap that
  changes later is never drawn again, empty strips turn every static shadow off, and a change waiting under the rim
  is lost. (4) **The check is a tolerance and a run**, not 0: two drawings from two centres differ in single outline
  texels by rounding; a seam is a run. Along the light the depth move is exact to rounding and does not add up to
  anything seen (a texel lives a few steps; each adds under a depth step of error). The dynamic square and the
  underlay are unchanged: they read whichever target is current. One map, no cascades. Medium and high: the same
  arithmetic (the step is whole texels at every size); the second target's memory is the cost, counted, made at the
  first shift.
- **R9 — about 13.4 days.** Quit 1.5. Fix 5 8 (64.3 +0.5: ranges, the static argument set, one table for both paths;
  64.5 +0.5). D1704 3 (+0.5: the records and the pass order). After 0.5 (−0.25: one pair, not four routes twice).
  The order stands. Fix 5 is not cut to the main passes only (a row merged in the view and alone in the shadow maps
  keeps both paths in one frame); if it runs long its rest moves to the next phase and 64.7 is still built.
- **R10 — extras.** The design page's edits go in the commits that change what it says (64.5, 64.7), not in 64.8.
  If 64.0 finds no `indirect-first-instance` on this host, the plan stops for the lead as written, and 64.1 and 64.7
  can still be built. Owner decision 5's default reads "no run of differing texels", not "0". Nothing else is cut.

**Changes required**, all made in the text above: the quit's order and `idle()`, strict durability, the latch, the
scheme constants in shared (§3, 64.1); the group key, chunked pools, a range a row, the static argument set, one
table for both paths (§3, 64.2–64.5); one clear, the map's own camera, the records kept, the tolerance check (§3,
64.7, §6, §8); the days (§5).

## 10. Progress

| Item | State |
|---|---|
| 64.0 | done — three 0.187.0 latest (no update), D1800–D1849 reserved, Iris Xe offers `indirect-first-instance`, 49G free |
| 64.1 | done — `window.close()` exits 0 under Xvfb (no preload), `ctx.app`, `quit` action/MCP, latch, `idle({ withoutPicture })`, strict IDB; canvas click & Deck pad unverified |
| 64.2 | done — `copy-geometry-pool.ts` chunked pools keyed by material+layout, refcounted single placements, free-list reuse, empty-chunk disposal, `poolBytes`/`poolFree`/`poolChunks` on `copyRows` |
| 64.3 | done — `copy-draw-table.ts` per-draw table (`rDraws`), `rangeToRow` + `RangeAllocator`, static indirect args, clamped `firstInstance`/`baseVertex`/`firstIndex` kernels, `first-instance`/`per-row` paths, `rowMerge` page flag |
| 64.4 | done — `copy-merged-draws.ts` merged groups (full key, opt-outs, refilled `indirectOffset` arrays, `instanceCount >= 1`), pool leases wired into `copy-rows.ts`, `TwoPassFrame` hand-off, `mergedDraws`/`offsetsIssued` |
| 64.5 | done — merged refresh rules, both shadow maps + atlas `other` pass, reader audits (picking/surface cache/decals/cover/scene assets), warmer keys, wind-mark pool relocation, docs (`voxel-engine.md` §6.6, checklist); GPU render unverified until 64.6 |
| 64.6 | done — `rowMerge` on vs off alternated on `garner@r4058`: first render −2.23 ms (9.87 vs 12.10), static map −1.63 ms, page own −1.75 ms; pool 1 chunk / 2.88 MB; 639 groups / 795 rows |
| 64.7 | done — `cached-shadow-shift.ts` + ping-pong `CachedShadowNode` shift in one `updateShadow` (1 clear, scissored strips, kept records, `mapShifted`), `staticShift=off\|check`, docs & checklist; fixed `frame.scene`/`frame.camera` restore + `worldBoxOf` on `InstancedBufferGeometry`/unculled meshes; `inStrip: 0`, A/B −0.50 ms `pageOwn` (`on` 20.75 vs `off` 21.25), `D1800` open (`aSky` overlap `shiftRunOff: 161`) |
| 64.8 | done — low after pair (`new` vs `rowMerge=off&staticShift=off`) + medium walk (unverified on target hardware); `D1700`/`D1704`/`D1751` narrowed, `D1800` logged; TOP U15 answer in `docs/requests/top-reborn-client-2026-12-19.md` |

## 11. Results

### 64.0 Opening (2026-12-19)

- **three.js check:** `npm view three version` reports `0.187.0` (matches pin; no newer release to assess, no update).
  r187 (`WebGPUBackend.js`) requests every `GPUFeatureName` the adapter reports, including `'indirect-first-instance'`
  (`GPUFeatureName.IndirectFirstInstance`).
- **Host GPU probe (Chromium WebGPU, localhost):** `vendor: "intel"`, `architecture: "gen-12lp"` (Iris Xe);
  `adapter.features.has('indirect-first-instance') === true`, `device.features.has('indirect-first-instance') === true`.
  (Also lists `chromium-experimental-multi-draw-indirect`, not used by this plan.)
- **Audit block:** `D1800–D1849` reserved for branch `phase-64`.
- **Owner decisions (§8):** all five defaults approved and logged in `docs/decisions/owner-decisions.md`.
- **Disk:** `df -h /` showed 50G free before worktree setup, 49G free before build.

### 64.1 U15: quit (2026-12-19)

- **Shell exit path (R2, proven first under Xvfb):** Electron 45.7.0 loaded `tlgame://game/index.html` with `contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true` (no preload, no IPC). `window.close()` closed the window in ~1 ms, firing `win-closed` → `window-all-closed` → `app.quit()` → `before-quit` storage flush, exiting 0. Preload fallback (R2b) was not needed.
- **Built:** `GAME_SCHEME`/`GAME_HOST`/`GAME_ORIGIN`/`GAME_URL`/`canQuitFromOrigin` in `@thirdlight/shared` (imported by `desktop-shell` and exporter); `quit` in `UI_ENGINE_ACTIONS` (not deprecated) and `GAME_CONTROL_COMMANDS` (refused with `cannot_quit` in Play); `AppControl` + `ctx.app` (`canQuit`, `quit()`) and runtime latch in `@thirdlight/runtime`; `FrameState.quitReq` and `FrameMirror.quitReq` for worker simulations; `idle({ withoutPicture })` and strict durability (`{ durability: 'strict' }`) on readwrite IndexedDB transactions in `project-saves.ts`; `QUIT_SAVE_WAIT_MS` (1500 ms) and `createQuitController` in `game-host` (`quit()`, `app()` returning `{ quitRefused, quitSaveTimeouts }`, exposed in Play diagnostics); `shell.ts` `case 'quit':`; regenerated behavior API typings and manual reference docs; updated `docs/manual/guides/desktop-export.md` and `docs/manual/features/gameplay.md`.
- **Unit tests:** `game-origin.test.ts` (2), `policy.test.ts` (6), `ui-documents.test.ts` (16), `app-control.test.ts` (3), `shell.test.ts` (12), `project-saves.test.ts` (11), `quit.test.ts` (4) — 54/54 passed.
- **Xvfb acceptance (real built `packages/desktop-shell/dist/shell/main.cjs`, external JS matching CSP, no WebGPU):**
  - Button click → `window.close()` (5 runs): all exit 0; total 217–246 ms; request-to-exit **19–30 ms**.
  - Strict IDB save + `localStorage` + `window.close()` (5 sequential runs + launch 6 verify): all exit 0; total 172–220 ms; request-to-exit **23–29 ms**; launch 6 read back `{"run":5,"marker":"marker-5"}` and `localStorage` `saved_run=5` (`VERIFY_PERSIST ok=true`).
  - Unverified: triggering the `quit` button through a WebGPU-rendered game canvas (Xvfb on this host has no WebGPU), Windows exit path, and Steam Deck pad A press.

### 64.2 Fix 5: pools (2026-12-19)

- **Built:** `packages/three-adapter/src/copy-geometry-pool.ts` (`COPY_POOL_CHUNK_VERTICES` 65536, `COPY_POOL_CHUNK_INDICES` 196608, `COPY_POOL_CHUNK_KEY`, `describeGeometryLayout`, `geometryLayoutKey`, `CopyGeometryChunk`, `CopyGeometryPool`, `CopyGeometryPools`), exported from `@thirdlight/three-adapter`.
  - Pools keyed by material instance and canonical layout (sorted attributes, typed array kinds, item sizes, `normalized`, aliasing so `tlCopyRows` / `tlWindStill` reuse `position`'s buffer without duplicating bytes, and index format `none` / `uint16` / `uint32`).
  - Reuses `RangeAllocator` with fixed chunk limits for coalescing vertex and index free lists; oversized meshes take a dedicated chunk sized to themselves; empty chunks dispose their `BufferGeometry` and are removed from their pool (empty pools removed).
  - Reference-counted leases return `{ firstIndex, indexCount, baseVertex, vertexCount, vertexOffset, indexOffset, indexed, release() }`; each unique geometry is placed once per pool; only the new mesh's vertex/index sub-ranges are copied and queued for upload (`addUpdateRange` + `flushUploads(writer)` hook ready for WebGPU `queue.writeBuffer`), never re-uploading earlier chunks on growth.
  - Wired `CopyRowsTable.geometryPools`, `poolBytes`/`poolFree`/`poolChunks` on `CopyRowsDiagnostics` (disposed with `CopyRowsTable`), and optional forwarding on `ProfileCopyRows` (`packages/game-host/src/page-profile.ts`). Rendering path stays unchanged until 64.3/64.4 switch rows onto the pools, so no unused chunk buffers are allocated eagerly.
- **Unit tests:** `copy-geometry-pool.test.ts` (7), `copy-rows.test.ts` (12), `copy-share.test.ts` (13), `page-profile.test.ts` (9) — 41/41 passed. Caught and fixed a typo (`slice.indexOffset` → `alloc.indexOffset`) on the first run.
- **Build & lint:** `npm run build` (typecheck, history-comments, check-deps, check-docs, check-size, check-boundaries, check-redefinitions, check-role-traits, 15 bundles) and `npm run lint` passed.
- **Left for 64.3–64.5:** per-draw table with row ranges, `firstInstance`/`baseVertex`/`firstIndex` in indirect arguments, static argument sets, merged render objects, automatic leasing in `CopyRowsTable.adopt`/`forget`, `flushUploads` wired to WebGPU `queue.writeBuffer`, and wind-mark pool relocation.

### 64.3 Fix 5: the per-draw table (2026-12-19)

- **Built:** `packages/three-adapter/src/copy-draw-table.ts` (`CopyDrawTable`, `WrittenSpans`, `NO_COPY_ROW`, `COPY_DRAW_STRIDE` 28, `STATIC_ARGS_STRIDE` 5, `assertArgInstanceCount`, `assertArgsWithinCap`), exported from `@thirdlight/three-adapter`.
  - Moved every per-row uniform out of `copy-rows-draw.ts` into the per-draw storage table (`listBase`, `cap`, `copiesFirst`, `state`, `output`, `level`, `rangeStart`, `flags`, `bend`, `shrinkReach`, `local[16]`, `firstIndex`, `baseVertex`), written where/when each value changes (never in a draw hook); `uMode` and `uUseList` stay pass-level values.
  - Shared `RangeAllocator` range space assigns each row its own non-overlapping range of `cap` places (so two meshes of one level in one material get distinct ranges), mapped in `rangeToRow` (`u32`) and cleared to `NO_COPY_ROW` on release; freed row indices are reused.
  - Static indirect argument set per row (`staticArgs`, indexed by `tableIndex`) kept beside the table so static-only sets have `instanceCount = cap` (0 while unplaced) with no row in the frame's table; CPU writes assert `instanceCount <= cap`.
  - Extended `SelectTableLayout` (`flagNonIndexed`, `baseVertexField`, `firstInstanceField`) and `TABLE_STRIDE` slots 9–10 (`ROW_BASE_VERTEX`, `ROW_FIRST_INSTANCE`); `copy-rows-select.ts` `rows` and `occlusion-instances.ts` `early`/`late` kernels clamp `instanceCount <= cap` and write indexed vs non-indexed `firstIndex`/`baseVertex`/`firstInstance` (`0` on `per-row`).
  - `mergedPath` (`'first-instance' | 'per-row'`) selected once from `device.features.has('indirect-first-instance')` and `?rowMerge=off` (`rowMerge` added to `SHELL_PAGE_FLAGS`, `rowMergeFromUrl`/`selectCopyMergedPath` in `@thirdlight/three-adapter`, wired through `game-page.ts` → `adapter.ts` → `occlusion.ts` → `occlusion-instances.ts`); both paths read the exact same per-draw table (`first-instance` reads `rangeToRow[instance_index]`, zero per-row uniforms; `per-row` uses one `uRow` uniform). Exposed `copyRows.mergedPath` on `CopyRowsDiagnostics` and `ProfileCopyRows`.
  - Reused `WrittenSpans` from `copy-draw-table.ts` in `copy-rows.ts`; extracted module-level helpers in `copy-rows.ts` and `occlusion-instances.ts` so both classes stay within the 80-member size limit.
- **Unit tests:** `copy-draw-table.test.ts` (7), `copy-rows.test.ts` (12), `copy-geometry-pool.test.ts` (7), `copy-pool-limit.test.ts` (5), `copy-share.test.ts` (13), `occlusion-late-copies.test.ts` (3), `voxel-cover.test.ts` (8), `voxel-plants-draw.test.ts` (7), `cover-first-draw.test.ts` (3), `switches.test.ts` (8), `page-profile.test.ts` (9) — 82/82 passed (re-ran `copy-draw-table.test.ts` + `copy-rows.test.ts` 19/19 after size refactor and `rows` kernel WGSL check).
- **Build & lint:** `npm run build` (all typechecks, history-comments, check-deps, check-docs, check-size, check-boundaries, check-redefinitions, check-role-traits, 15 bundles) and `npm run lint` passed.
- **Left for 64.4–64.5:** merging render objects per group via `setIndirect(buffer, offsets[])`, wiring `CopyGeometryPools` leases into `firstIndex`/`baseVertex` on `CopyRow` and `flushUploads`, and updating refresh/shadow/picking/warmer/wind readers for merged draws.

### 64.4 Fix 5: merged render objects (2026-12-19)

- **Built:** `packages/three-adapter/src/copy-merged-draws.ts` (`COPY_MERGED_GROUP_KEY`, `SHARED_ORIGIN_WORLD_KEY`, `CopyMergedGroup`, `CopyMergedDraws`, `copyRowWorldKey`, `copyRowShadowClass`, `copyRowOcclusionRole`, `isCopyRowMergeEligible`, `copyMergedGroupKeyOf`), exported from `@thirdlight/three-adapter`.
  - Complete group key covering material instance (`materialId` + `uuid`), canonical vertex layout (`chunk.layout.key`), pool chunk (`chunk.id`), world frame (`'origin'` for identity model shares so different models merge; per-`Matrix4` id for own sets and moved shares), occlusion role (`first` / `both` / `second`), shadow class (`static` / `moving` / `none`), `nearShadow`, `receiveShadow`, `layers.mask`, `material.side`, and `renderOrder`.
  - Opt-outs stay individual render objects: multi-material meshes, transparent materials, paint streams (`PAINT_STREAM_KEY` / `PAINT_COPIES_KEY`), rows reading a depth pyramid (`row.depth !== null`), and unpooled rows. In `per-row` mode (`rowMerge=off` or lacking `indirect-first-instance`), zero merged groups are created or handed.
  - Each `CopyMergedGroup` owns one `THREE.Mesh` on a lightweight `THREE.InstancedBufferGeometry` wrapper sharing the pool chunk's attributes/index plus `COPY_ROWS_ATTRIBUTE`, keeps `geometry.instanceCount >= 1`, binds pass-level `uMode` / `uUseList`, and refills its kept `offsets.{first,second,other,static}` arrays in place (never reallocated). Empty groups are never handed to three; `takeForPass` handles `first`, `second`, `other`, and `static` (`staticArgsBuffer`, `mode = 1`).
  - Wired `CopyGeometryPools` leases into `CopyRowsTable.makeOutputs` on the `first-instance` path (populating `firstIndex`/`baseVertex`/`indexCount`/`indexed`, handling non-indexed `firstVertex = vertexOffset`), releasing leases in `freeOutputDrawRows`, and draining pending upload records in `list()` while keeping `addUpdateRange` + `needsUpdate` intact for three's WebGPU sub-range `queue.writeBuffer` uploads (never re-uploading earlier chunks on growth).
  - Wired `InstanceOcclusion.mergedDraws` (extracted `makeOcclusionPools` to keep `InstanceOcclusion` at 79 members; `CopyRowsTable` kept at 80 members) and `TwoPassFrame` (`beginPass` + `takeForPass` for `first`/`second`), leaving lifted rows (`lateCopies='next'`) unchanged. Exposed `copyRows.mergedDraws` and `copyRows.offsetsIssued` on `InstanceOcclusionDiagnostics` and forwarded both on `ProfileCopyRows` (`packages/game-host/src/page-profile.ts`).
  - Added `copy-rows-draw.ts` to the `builder.object` row in `docs/three-upgrade-checklist.md` §1 (no new private three.js members added).
- **Unit tests:** `copy-merged-draws.test.ts` (9), `copy-draw-table.test.ts` (7), `copy-geometry-pool.test.ts` (7), `copy-rows.test.ts` (12), `copy-share.test.ts` (13), `occlusion-late-copies.test.ts` (3), `page-profile.test.ts` (9), `tools/three-hooks.test.mjs` (3) — 63/63 passed.
- **Build & lint:** `npm run build` (all typechecks, history-comments, check-deps, check-docs, check-size, check-boundaries, check-redefinitions, check-role-traits, 15 bundles) and `npm run lint` passed.
- **Left for 64.5:** refresh rule on merged groups (FULL only on program-input changes / pool chunk replacement, not row join/leave), shadow-map pass integration (`shadow source`, static reach test, `withEmptyInstanceDraws`), other-camera pass integration (probes, captures, bakes), picking/surface-cache/decal/editor-scene-assets reading the table, warmer keys for merged draws, wind-mark pool relocation, and `voxel-engine.md` §6 row 6 update.

### 64.5 Fix 5: integration (2026-12-19)

- **Built:**
  - **Refresh rules (`copy-rows-draw.ts`, `copy-merged-draws.ts`):** moved `COPY_MERGED_GROUP_KEY` ownership to `copy-rows-draw.ts` (re-exported by `copy-merged-draws.ts`); `refreshOnRowChange` explicitly pins `tableIndex = -1` on merged group draws so row joins/leaves (and `draws.version` bumps) never trigger FULL, while bound storage-buffer replacements, pass flag changes, or geometry/material changes (via `static-draws.ts`) trigger one FULL.
  - **Both shadow maps & other cameras (`cached-shadow.ts`, `shadow-atlas-draw.ts`, `copy-merged-draws.ts`, `copy-rows.ts`):** added optional `isRowListed` predicate to `CopyMergedDraws.beginPass`; `PassShadowNode.draw` routes static shadow passes via `beginPass('static', ...)` inside `withEmptyInstanceDraws` (filtering by visibility, `castShadow`, `isStaticCaster`, caster mask, and `staticReach`, and setting `r.firstPass = firstPass(r.mesh)` on `extraStaticRows` so `staticOnly` rows merge into the same group as their material's view rows!) and dynamic passes via `beginPass('other', ...)` (omitting held static rows while recording every drawn/suppressed static row in `drawnWith`); both route merged draws through `withShadowSources`. `AtlasTarget.draw` (`shadow-atlas-draw.ts`) routes tile passes through `beginPass('other', ...)` filtered by light-layer mask.
  - **Opt-out & bounds safety (`copy-rows.ts`, `copy-merged-draws.ts`):** skipped pool lease allocation for transparent, paint-stream, and custom `DECAL_LAYERS_KEY` rows so unmerged rows keep their own geometry's `firstIndex`/`baseVertex`; marked `CopyMergedGroup.mesh` with `INSTANCE_SET_KEY = true`, `raycast = () => undefined`, and member-derived `syncBounds()` so decal reach classifies groups as `'instances'` and never bounds raw pool chunk buffers.
  - **Program warmer (`program-warmer.ts`):** `programKeyOf` and `shadowKeyOf` key merged/pooled copy-row draws by `(material/shadowSource, layoutKey, mergedPath)`, building one program per group key instead of one per row.
  - **Wind-mark relocation (`copy-rows.ts`, `occlusion-instances.ts`, `copies-gpu.ts`, `copy-share.ts`, `cover-rows.ts`):** added `CopyRowsTable.relocateRowPool` (exposed on `occ.copySets`; freed a class member via module-level `disposeCopyKernels` to stay at 80 members) and automatic `WIND_STILL_ATTRIBUTE` mismatch checks in `list()` plus immediate calls from `syncWind` when `syncWindStill` flips. Releases the old lease (disposing empty chunks), acquires the new layout's pool lease, updates `firstIndex`/`baseVertex`/`indexCount`/`indexed` in `CopyDrawTable`, and lets `CopyMergedDraws.sync()` move the row to the new layout's group.
  - **Motion vectors:** verified `CopyMergedGroup.syncWorld()` keeps identity for origin shares and `this.world` for own-world sets; `rowsPlacement` keeps `positionPrevious` stationary.
  - **Docs (R10):** updated `docs/architecture/voxel-engine.md` §6 row 6 and `docs/three-upgrade-checklist.md` (`observer-refresh.ts`/`static-draws.ts` and `cached-shadow.ts` rows).
- **Readers audited:**
  - Picking (`copies-gpu.ts`, `copy-share.ts`): raycasts hit original sets/shares, never `CopyMergedGroup.mesh` (which now also sets `raycast = () => undefined`).
  - Surface cache (`adapter-surface-cache.ts`): reads entity docs/`staticScopes` only and skips `INSTANCE_SET_KEY` meshes; safe.
  - Decal projectors / reach (`decal-projectors.ts`, `decal-reach.ts`, `projected-decals.ts`): found missing `INSTANCE_SET_KEY` and missing `boundingSphere` (which would call `computeBoundingSphere()` over raw pool chunk vertices) plus custom `DECAL_LAYERS_KEY` mismatch; fixed all three.
  - Cover rows (`cover-rows.ts`): already wired `mergedPath`, `draws`/`rangeToRow`, own-world `sharedWorld = false`; added `relocateRowPool` call on wind flip.
  - Editor scene assets (`packages/editor/src/viewport/scene-assets.ts`): asset/material/model loader only, never reads copy rows from render objects; safe.
- **Unit tests:** `copy-merged-integration.test.ts` (6), `copy-merged-draws.test.ts` (9), `copy-draw-table.test.ts` (7), `copy-rows.test.ts` (12), `copy-geometry-pool.test.ts` (7), `static-draws.test.ts`, `set-shadow-warm.test.ts`, `set-static-shadow.test.ts` (7), `cover-first-draw.test.ts`, `copy-share.test.ts` (13), `occlusion-late-copies.test.ts`, `observer-refresh.test.ts` (1), `tools/three-hooks.test.mjs` (3) — 84/84 passed (re-ran `copy-merged-integration.test.ts` + `copy-rows.test.ts` + `tools/three-hooks.test.mjs` 21/21 after fixing `extraStaticRows` `firstPass` and refresh test `RenderObjectRefreshType.SHARED`).
- **Build & lint:** `npm run build` (all typechecks, history-comments, check-deps, check-docs, check-size, check-boundaries, check-redefinitions, check-role-traits, 15 bundles) and `npm run lint` passed.
- **Unverified / left for 64.6:** live GPU frame rendering/timing A/B (`rowMerge` on vs off in Chromium on Iris Xe), end-to-end shadow/decal visual output in browser.

### 64.6 Bench regression fixes (2026-12-19)

- **Root causes found on real Iris Xe `garner@r4058` `town-walk` (`rowmerge-on-1.json`, `rowmerge-off-1.json` vs `p63/after-new-1.json`):**
  - **2.49 GB geometry pool explosion (`poolChunks: 865`, `poolBytes: 2,494,300,160`, 99.98% free):** `CopyGeometryPools` keyed pools by `material.uuid + ':' + layout.key` even though vertex/index buffers hold no material state; every distinct material allocated its own 2.88 MB fixed chunk. Fixed by keying `CopyGeometryPool` and `CopyGeometryPools` by **`layout.key` only** (groups with different materials share chunk buffers via independent `CopyMergedGroup.geometry` wrappers whose `dispose()` uses `disposeSharingGeometry`). Updated `copy-geometry-pool.test.ts` from 4 pools (2 materials × 2 layouts) to **2 pools (2 layouts)**.
  - **`copyRows.bytes` 71,680 → 866,304 (+794,624 bytes):** exact sum of `drawsU32` (2048 × 28 × 4 = 229,376) + `staticU32` (2048 × 5 × 4 = 40,960) + `rangeU32` (131,072 × 4 = 524,288). On `per-row` (`rowMerge=off`), `rangeToRow` is never read by shaders yet was allocated, grown, filled, and uploaded; `CopyDrawTable` now keeps a 4-word placeholder on `per-row` (saving 524 KB).
  - **Steady-frame `draws` upload thrash (`draw submit` 0.12 → 0.45 ms, `lod` +1.32 ms on `off`):** `CopyRowsTable.list()` cleared `o.index = -1` and then `place()` called `syncDrawRow()` (writing `DRAW_OUTPUT = 0`), then `list()` set `o.index = o.slot` and called `syncDrawRow()` again (writing `DRAW_OUTPUT = slot`), dirtying every row every frame and forcing full `tl-copy-draws` uploads. Fixed by updating `row.copies`/`row.stateAt` directly in `place()` (also dropping the `[...sel.levels, sel.ungrouped, sel.near]` allocation) and calling `syncDrawRow()` once after `o.index = o.slot` is set (and syncing unlisted shares once); removed per-call closures in `CopyDrawTable.writeRow`/`writeStaticArgs` and fast-pathed `CopyGeometryPools.flushUploads` when no uploads are pending.
  - **`lod` +4.15 ms / `second render` +0.61 ms on `on`:** `occlusion-instances.ts` called `collectOffsets()` for all 4 passes every frame only for `beginPass()` to re-collect them; `CopyMergedDraws.sync()` allocated `new Set()`, formatted key strings, and spread `[...keys]` every frame; `beginPass()` spread options and allocated closures; `CopyMergedGroup.preparePass()` reset identity matrices every call. Fixed by removing the redundant `collectOffsets()` call, tracking cached `RowState` + `syncStamp` in `CopyMergedDraws` with flat `groupList`/`memberList` indexed loops, reusing `collectOptsObj`, passing `isRowListed` directly, and skipping `syncWorld()` for origin groups.
  - **`garner` 639 merged draws vs 795 rows:** genuine. All 238/238 sets are origin shares (`copy-share.ts` uses `this.group.matrixWorld` at identity, so `worldKey === 'origin'` for 100% of them and never clones materials); `poolChunks: 865` under material+layout keying confirmed `garner`'s 130 models genuinely carry ~639+ distinct material instances across 795 active rows (156 rows merged).
- **Note on host load during the original bench:** `p63` ran at load 4.84 (`gpuProcesses: 1`), `p64 off` at 8.09 (`gpuProcesses: 2`), `p64 on` at 7.10 (`gpuProcesses: 2`); re-bench after these fixes on Iris Xe is still needed (`unverified` on GPU).

### 64.6 Fix 5 bench (`garner@r4058`, Iris Xe, low, 1280×720, 30 Hz, `town-walk`, 2026-12-19)

First `rowMerge=on` run immediately exposed three real issues, fixed in `8e9d41ea9` and `0fde5dd3b`:
1. `CopyGeometryPools` keyed by `(material, layout)` allocated **865 chunks (2.49 GB, 99.98% free)** for 574 KB of mesh data; keying by `layout` only reduced this to **1 chunk (2.88 MB, 2.31 MB free)**.
2. `CopyRowsTable.place()` → `list()` double-dirtied every row every frame (full `tl-copy-draws` uploads; `draw submit` 0.12 → 0.45 ms), and `per-row` allocated/filled unused `rangeToRow` (866 → 342 KB on `off`).
3. Eager 4-pass `collectOffsets()` and `beginPass()` scanned all 639 groups × 795 rows on passes that touched almost none (`second` +0.8 ms, `dynamic shadow` +0.75 ms); replaced with generation-stamped lazy per-group collection in `takeForPass`.

Final alternated `on / off / on / off` (`0fde5dd3b`, `~/.cache/thirdlight-voxel-bench/p64/lazy-*.json`, 0 errors, `gpuProcesses: 1`, `playtests: 1`):

| Run | Load | `pageOwn` mean / p90 | Intervals over | First render | Second render | Dynamic map | Static map | `lod` | `draw submit` | `merged` / `rows` | Pool |
|---|---|---|---|---|---|---|---|---|---|---|---|
| p63 `after-new-1` (ref) | 4.37 | 23.44 / 31.4 | 40 | 10.82 | 1.11 | 2.24 | 12.80 | 3.54 | 0.12 | — / 795 | — |
| `lazy-on-1` | 5.83 | 24.70 / 34.1 | 58 | 9.41 | 1.43 | 2.60 | 13.09 | 4.73 | 0.46 | 639 / 795 | 1 chunk, 2.88 MB |
| `lazy-off-1` | 5.80 | 27.32 / 38.3 | 76 | 11.93 | 1.29 | 2.70 | 14.71 | 4.37 | 0.46 | 0 / 795 | 0 |
| `lazy-on-2` | 6.49 | 27.80 / 41.9 | 93 | 10.32 | 1.56 | 2.89 | 14.22 | 4.95 | 0.52 | 639 / 795 | 1 chunk, 2.88 MB |
| `lazy-off-2` | 5.32 | 28.67 / 41.2 | 83 | 12.27 | 1.31 | 2.84 | 15.87 | 4.48 | 0.44 | 0 / 795 | 0 |

Means `on` vs `off`: first render **−2.23 ms** (9.87 vs 12.10, **~14.3 µs/object** over 156 merged rows), static map **−1.63 ms** (13.66 vs 15.29), second render +0.20 ms, dynamic map −0.03 ms, `lod` +0.42 ms, `pageOwn` **−1.75 ms** (26.25 vs 28.00). `programsAfterReady` unchanged (14–15). `garner` embeds distinct material instances per model GLB (~639 distinct materials across 795 active rows, all 238 sets are origin shares), bounding material-based merging there to 639 groups; real material-shared scenes merge further. Against p63 (`23.44 ms`, load 4.37, `gpuProcesses: 0`), the per-draw table's `draw submit` (+0.34 ms) and `lod` (+0.8–1.4 ms) offset the gain on `garner`. D1751 and D1700 stay **narrowed** (not closed).

### 64.7 D1704: the static map shifted at a step (2026-12-19)

- **Built:**
  - `packages/three-adapter/src/cached-shadow-shift.ts`: pure shift planner (`planStaticShift`, `captureStaticPlacement`, `createStaticPlacementSnapshot`, `worldBoxOf`, `targetDepthBytes`), depth-diff helper (`diffShadowDepths`, `SHADOW_SHIFT_TOLERANCE_M = 0.01`, `unpadShadowFloatRows`), `?staticShift=off|check` parsing (`STATIC_SHIFT_URL_PARAM`, `staticShiftFromUrl`), and bench-only `StaticShiftChecker` (lazy `RGBAFormat`/`FloatType` targets + `QuadMesh` copy + `readbackOwner('other', ...)` with busy guard and safe try/catch fallback).
  - `packages/three-adapter/src/cached-shadow.ts`: lazy second ping-pong static target (`ensureSpareTarget`, `targetBytes()`, disposed on teardown), `ShadowUnderlay` texture-node swap (`setSource`) and out-of-bounds `Discard()` guard (reused class, no copy), `PassShadowNode.drawShift` / `renderShift` inside ONE `updateShadow` (render 1 clears whole target with `autoClear = true` and draws overlap quad with `setRenderObjectFunction(null)`; strip renders set `autoClear = false`, `target.scissor` / `scissorTest = true`, map's own camera and matrices, reach test grown by 1 texel via `staticReach`, `withEmptyInstanceDraws`, and `mergedDraws.beginPass('static', ...)`; restores `autoClear`, `scissor`, `scissorTest`, `staticReach`, `scene.name`, render-object function in `finally`), `drawnWith` kept and added to, `drawn` kept non-zero while overlap holds anything, `StaticMapSchedule.canShift` / `shift` counter, `CachedShadowCounts` `bytes`/`shiftStrips`/`shiftCasters`/`shiftTexelsOff`/`shiftRunOff`, and `drawCheckWhole` for bench-only `?staticShift=check` (preserves shifted target and records).
  - `packages/three-adapter/src/shadow-casters.ts`: `StaticShadowRevision.mapShifted(inStrips)` removes only kept changes and waiting arrivals wholly inside the strips, leaving holds, `arriving`, and all other kept changes/arrivals untouched.
  - Flags & wiring: `staticShift: ['off']` added to `SHELL_PAGE_FLAGS` in `packages/shared/src/profile-capture-file.ts` (`check` deliberately excluded); wired `game-page.ts` → `adapter.ts` → `lights-shadows.ts` → `cached-shadow.ts`; exported shift helpers from `packages/three-adapter/src/index.ts`.
  - Docs: updated `docs/three-upgrade-checklist.md` row `cached-shadow.ts` (including `setRenderObjectFunction`, `updateShadow` resets, `autoClear`, `target.scissor`/`scissorTest`) and `docs/architecture/voxel-engine.md` §3.
- **Note on `readbackOwner`:** used `'other'` to avoid widening the diagnostics union outside this item's scope.
- **Unit tests:** `cached-shadow-shift.test.ts` (11, +2 regressions for `worldBoxOf` and `frame.scene`/`frame.camera` restore), `cached-shadow.test.ts` (8), `static-shadow-redraws.test.ts` (5), `static-map-reach.test.ts` (3), `copy-merged-integration.test.ts` (6), `tools/three-hooks.test.mjs` (3) — **36/36 passed**.
- **Build & lint:** `npm run build` (all typechecks, checks, 15 bundles) and `npm run lint` passed.
- **GPU check & fixes (`garner@r4058`, low, `town-walk`, `?staticShift=check`, 2026-12-19):**
  1. Initial `shift-check.json` reported `shiftTexelsOff: 1,658,944`, `shiftRunOff: 1,288` (every texel 1.0 in whole). Root cause: `StaticShiftChecker.captureShifted()` called `QuadMesh.render()`, overwriting `frame.scene` and `frame.camera` on the shared `NodeFrame`, so `drawCheckWhole(frame)` rendered an empty scene. Fixed in `cached-shadow.ts` by saving/restoring `frame.scene` and `frame.camera` around `captureShifted`, `compareWhole`, and `renderShift`.
  2. Re-run `shift-check-fixed.json` dropped to `shiftTexelsOff: 27,936`, `shiftRunOff: 161`; diagnostics showed `inStrip` diffs of 309–1,587 texels on 6 of 10 shifts (0 when `boxMeetsStrip` bypassed, while `sphereMeetsStrip` stayed 0). Root cause: `worldBoxOf()` bounded `InstancedBufferGeometry` meshes (`voxel-pieces`) by their un-instanced prototype geometry. Fixed in `cached-shadow-shift.ts` by returning `null` for `!object.frustumCulled` and `isInstancedBufferGeometry === true`.
  3. Final `shift-check-v2.json` (`~/.cache/thirdlight-voxel-bench/p64/shift-check-v2.json`, 0 errors, load 4.12→3.96, `gpuProcesses: 0`): `shiftTexelsOff: 26,319`, `shiftRunOff: 161` over 30 shifts. Diagnostics across shifts show **`inStrip: 0` on every shift** (no strip seam, exact 5-decimal depth match, 0–6 single outline texels on shifts without `aSky`). All large diffs are reproducible `aSky` overlap patches (`a = 1.0` where `prev` from an earlier whole draw had `1.0` at `y = 1134..1287` despite `moved` matching `bv` to 5 digits); logged as **D1800**. Because `shiftRunOff` is 161 (not ≤ 8), Owner Decision 5's "no run of differing texels" condition is **not** met on `garner` until D1800 is traced.
- **Alternated `staticShift` A/B (`garner@r4058`, low, 1280×720, 30 Hz, `town-walk`, `on/off/on/off`, 0 errors, `gpuProcesses: 0`, `playtests: 0`):**

| Run | Load | `pageOwn` mean / p90 | `intervalsOver` | `capOver` (static) | `staticMap` frames / mean / max | Static Δ (`shift` / `within` / `missed`) | Bytes |
|---|---|---|---|---|---|---|---|
| `shift-on-1` | 3.60 | 20.83 / 28.4 | 19 (worst 50.1) | 59 (20) | 63 / 11.20 / 24.6 | 63 (31 / 21 / 11) | 13.27 MB |
| `shift-off-1` | 3.00 | 21.36 / 28.7 | 19 (worst 66.7) | 79 (24) | 58 / 11.58 / 22.6 | 58 (0 / 20 / 8) | 6.64 MB |
| `shift-on-2` | 4.41 | 20.66 / 27.8 | 14 (worst 66.7) | 74 (25) | 63 / 11.22 / 21.6 | 63 (30 / 22 / 11) | 13.27 MB |
| `shift-off-2` | 4.31 | 21.13 / 28.3 | 21 (worst 83.4) | 77 (20) | 58 / 10.76 / 20.9 | 58 (0 / 19 / 8) | 6.64 MB |

  Means `on` vs `off`: `pageOwn` **−0.50 ms** (20.75 vs 21.25), `capOver` **66.5 vs 78**, `intervalsOver` **16.5 vs 20**, `staticMap.mapMean` unchanged (~11.2 ms: strips draw 25,675–27,408 casters ≈ 850/strip, mostly unculled/broad-sphere casters plus the overlap quad), memory **+6.64 MB** at low. D1704 stays **narrowed** (not closed).

### 64.8 After and docs (2026-12-19)

Export `garner@r4058` (70 characters), `top-shaped measure`, 1280×720, headless Chromium on Iris Xe, 0 errors, `gpuProcesses: 0`, `playtests: 0`. Data in `~/.cache/thirdlight-voxel-bench/p64/after-*.json`.

| Metric (per frame) | low `old` (`rowMerge=off&staticShift=off`) | low `new` (phase 64 defaults) | medium `new` (unverified on target hardware) |
|---|---|---|---|
| `town-walk` `pageOwn` mean (p90, max) | 22.51 ms (30.0, 84.4) | **21.66 ms** (30.0, 85.4) | 33.72 ms (41.9, 94.6) |
| `town-turn` `pageOwn` mean (p90, max) | 21.45 ms (24.6, 79.3) | **20.74 ms** (25.1, 61.2) | — |
| `town-walk` intervals 1 / 2 / 3+ (`over`) | 0 / 1,877 / 27 (27) | 0 / 1,822 / 25 (25) | 862 / 1,324 / 88 (1,412) |
| `town-turn` intervals 1 / 2 / 3+ (`over`) | 0 / 949 / 8 (8) | 0 / 958 / 4 (4) | — |
| `town-walk` `capOver` (static) | 117 (30) | **94 (20)** | 2,269 (53) |
| `town-walk` `drawSubmit` / `first` / `second` | 14.41 / 9.94 / 1.11 | **12.88 / 8.17** / 1.23 | 15.03 / 9.22 / 1.94 |
| `town-turn` `drawSubmit` / `first` / `second` | 14.10 / 10.03 / 1.07 | **12.62 / 8.42** / 1.18 | — |
| `town-walk` `lod` / `dyn` / `poses` | 3.71 / 2.19 / 1.62 | 4.27 / 2.26 / 1.79 | 4.67 / 2.71 / 1.70 |
| `town-walk` `staticMap` frames / mean / max | 52 / 12.64 / 19.9 | 60 / 11.49 / 18.7 | 53 / 12.05 / 20.6 |
| `town-walk` static Δ (`shift` / `within` / `missed`) | 52 (0 / 13 / 8) | 60 (28 / 21 / 11) | 54 (29 / 13 / 12) |
| `town-walk` static bytes / `programsAfterReady` | 6.64 MB / 14 | 13.27 MB / 16 | 13.27 MB / 17 |
| Host load | 4.48→3.15 | 2.98→4.48 | 3.15→4.70 |

**Verdict:** U15 quit works end-to-end under Xvfb (exit 0 in 19–30 ms, strict IDB save verified on second launch; canvas click, Windows, and Deck pad unverified). Fix 5 cuts `first render` by −1.61 to −2.23 ms and `drawSubmit` by −1.48 to −1.53 ms on `garner` (bounded by ~639 distinct embedded materials across 795 rows; scenes sharing materials merge further) while pool memory dropped to 1 chunk / 2.88 MB. Static shadow shifting cuts `pageOwn` by −0.50 ms and `capOver` frames by ~12/min with `inStrip: 0` across all shifts, though `D1800` (`aSky` overlap patch, `shiftRunOff: 161`) remains open and `staticMap.mapMean` stays ~11.2–11.5 ms because ~850 casters/strip remain in reach. Overall `town-walk` improved 22.51 → 21.66 ms (−0.85 ms) and `town-turn` 21.45 → 20.74 ms (−0.71 ms). TOP answer: `docs/requests/top-reborn-client-2026-12-19.md`.

## 12. Left out

- Skinned parts drawn another way for characters that wear their own parts ("no partner").
- Voxel surfaces' and kit pieces' full refresh every pass (`perf-recommendations.md` row 61).
- Compaction of the geometry pools.
- A change within the static map's reach drawn as a partial drawing (R8: a later item, once the shift has been played).
- Quit on Windows and with a pad on a Deck: the same path, unverified on device.
- Medium and high on target hardware.
