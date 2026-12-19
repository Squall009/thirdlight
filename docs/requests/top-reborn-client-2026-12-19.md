# Thirdlight → TOP Reborn Client: answers (2026-12-19)

Earlier answers: `top-reborn-client-2026-12-17.md` (W22, phase 61, U15 noted).

## U15 — a game quits itself: done (phase 64, 64.1)

- **Script API:** `ctx.app` (frozen) exposes `canQuit` (`boolean`) and `quit()`.
  - `canQuit` is `true` only on pages served by the desktop shell (`tlgame://game`) outside Play; in browser exports
    and Play it reads `false`.
  - Calling `ctx.app.quit()` when `canQuit` is `true` records one quit request in the step's output (a second call in
    the same run adds nothing) and returns `{ ok: true }`. When `canQuit` is `false` it records nothing and returns
    `{ ok: false, code: 'cannot_quit' }`.
- **UI engine action:** `{ engineAction: 'quit' }` joins `UI_ENGINE_ACTIONS` (distinct from the deprecated
  `quitToTitle`). In a browser export or Play it logs one line and counts `app.quitRefused` (no dialog, does not stop
  Play). MCP's `tl_game_control` answers `cannot_quit` in Play.
- **Save ordering and exit path:** the step that calls `quit()` is the last step (runtime latches on page and worker
  alike). The host stops and settles the simulation so the worker's last output delivers its saves, waits for the save
  service to be `idle({ withoutPicture: true })` up to `QUIT_SAVE_WAIT_MS` (1,500 ms; timeouts logged and counted in
  `app.quitSaveTimeouts`), and calls `window.close()` (proven under Xvfb without preload or IPC). All readwrite
  IndexedDB slot transactions now request `{ durability: 'strict' }` so a settled write is on disk.
- **Verified (Xvfb, Linux desktop shell, no WebGPU):** button click → `window.close()` exits 0 in 19–30 ms (5/5 runs);
  strict IDB save + `localStorage` + `window.close()` exits 0 in 23–29 ms (5/5 runs) and reads back on launch 6.
- **Unverified on device:** clicking a `quit` button through a WebGPU-rendered canvas, Windows exit path, and Steam
  Deck pad A press.

## Performance notes (phase 64, this host, low, 70 characters)

- **Fix 5 (merged copy rows, D1700/D1751):** rows sharing material, vertex layout, pool chunk, world frame, occlusion
  role, shadow class, near-shadow, `receiveShadow`, layers, side, and render order now share one render object via
  `setIndirect(buffer, offsets[])` (fallback `per-row` without `indirect-first-instance`, or `?rowMerge=off`). On
  `garner`, first render fell 9.94 → 8.17 ms (−1.77 ms; A/B −2.23 ms) and `drawSubmit` 14.41 → 12.88 ms (pool 1 chunk,
  2.88 MB). `garner` embeds ~639 distinct materials across 795 rows, limiting further merging there; scenes sharing
  materials merge further.
- **D1704 (static shadow map shifts):** `pageOwn` fell 21.25 → 20.75 ms (−0.50 ms) and `capOver` 78 → 66.5/min vs
  `?staticShift=off` (+6.64 MB at low). Strip checks match with `inStrip: 0` on all shifts; one overlap defect (`D1800`:
  reproducible `a = 1.0` patch at `y = 1134..1287`, `shiftRunOff: 161`) remains open (`?staticShift=off` reverts).

## W24 — Windows presentation stalls (D880, open)

I replayed the run2 trace in Perfetto. Fifteen CrGpuMain WebGPU flushes exceeded 100 ms
in 31.54 s, fourteen overlapping a draw-to-swap interval. The worst took 1416.509 ms
(1404.544 ms thread CPU) with a 1407.077 ms draw interval. The trace lacks native
Dawn scopes. The renderer CPU profiles cannot identify work on CrGpuMain.

A fresh desktop export records gpu.dawn under the same trace flag. On the pinned Linux
Electron with SwiftShader I measured a 2.229 ms flush containing 2.105 ms in
DeviceBase::APICreateComputePipeline. This checks the measurement only.

For cold and warm Windows runs, keep high and the same route, starting traversal
30 seconds after page load. Use
`--tl-page=frameRateCap=120 --tl-trace=30 --tl-capture=60 --tl-cpu-profile`.
Run `trace_processor query TRACE -f tools/perf/webgpu-flushes.sql` on each file.
It reports the worst complete flush and every other flush over 100 ms, with the
longest nested native scope and longest overlapping draw interval. A missing scope
leaves attribution open. Check steady frame intervals separately against 8.33 ms.
Both Windows checks remain outstanding on a fresh game export.

The 16:17 UTC trace identified nine synchronous pipeline creations taking 5576 ms
across six slow flushes. Two terrain variants alone took 1508 and 1206 ms in a
single 2848 ms draw interval. Kit and character variants accounted for other stalls.

The engine now requests asynchronous compilation on live scene colour misses.
Three skips users of a pending pipeline until ready, so a newly encountered
variant may appear late. Precompilation remains the first choice. No changes
to quality, shaders, or the display cap. A Linux Electron WebGPU bench showed
both new colour variants using native asynchronous creation and all three
meshes visible after completion. High frame times are unverified on target hardware.
A replacement shell alone cannot update this code. Re-export the game.
