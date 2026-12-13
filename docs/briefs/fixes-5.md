# Fix batch 5: pad and keyboard focus, axis glyph text, decals, WebGPU-only start (owner, 2026-12-13)

From TOP Reborn's requests of 2026-12-13 (`~/projects/top-reborn-client/docs/engine-gap.md`: U11, U12, U13, the U2
note, D1; read only) and the lead's code read (below each row). Lean run (`docs/briefs/lean-agent-brief.md`): each fix
with its unit tests (counts, never timings), one `tools/gate.sh check` before the merge, merge, deploy. Scope fixed;
anything new is one line under the roadmap's "noted for after". Each row: state, one line, commit.

| # | Fix | From | State |
|---|---|---|---|
| P1 | Menu edges are read every host frame, and dropped while no document has focus: a press belongs to what had focus when it went down. Today `host.ts` (~879) samples UI edges only while a document is focused, so a walk's stick edges queue in `relayEdges` (`game-page.ts` ~816, never drained, cap 64) and the physical pad's `prevUiPad` (`browser-ui.ts` ~107) goes stale: the first B after a walk lands late or is lost (U11), and an A held when a document opens clicks its focused button (U12). Tests: TOP's acceptances as unit tests over the host and the relay (20 Bs after stick walks give 20 `onCancel` in the step of the press; A held 10 steps while a document opens and focuses a button gives no click, a later press one) | TOP U11, U12 | done — host reads menu edges every frame, drops them (pad, keys, relay queue `RelayUiEdges`) without a focused document; 3 tests fail without it, b5f3f45fc |
| P2 | A text field's blur gives the keyboard back to the game: after the `input` widget's Enter/Escape `blur()` (`ui-layer.ts` ~434), or when a focused field is removed or hidden, the game surface takes focus again (keydown is listened for on the canvas, `browser.ts` ~376). Test: type, Enter, then a key bound to a gameplay action is pressed the next step, no click | TOP U13 | done — a field's blur to nowhere, a key/pad/script focus move, or the field hidden/removed focuses the game canvas (ui-field-focus.ts); 3 tests fail without it, e9693629c |
| P3 | `{action:<id>}` text for a pad axis binding names the stick ("Right stick"), not the axis ("Right stick X"); the controls screen keeps X/Y (`glyphs.ts` ~132, `host.ts` ~1167). Test: `{action:look_x}` with a pad gives "Right stick" | TOP U2 note | done — UI text glyphs of a stick axis say the stick (`promptLabel`); bindings/controls keep X/Y; test fails without it, 502ab49e8 |
| P4 | An exported game without WebGPU says so and stops ("This game needs WebGPU", with the browser's reason) instead of falling back to WebGL 2 and drawing no fine voxels (`renderer-factory.ts` ~578); Play and the editor unchanged unless the same path applies. Test: the start path with no `navigator.gpu` gives the message and no renderer | owner WebGPU-only rule; found in the D1 read | done — export start probes WebGPU first, shows "This game needs WebGPU: <reason>." and stops (`exportWebGpuCheck`); 3 tests; in-browser message unverified, fbc044db2 |
| P5 | Projected decals report what they mark: a per-decal count of receivers reached (voxel chunks, instance sets, meshes) in `tl_diagnostics` beside `drawn` and `receiverDraws`, and a named reason when a counted decal marks nothing (no receiver in its box, receiver not in its layers, page layer empty). Then TOP's acceptance scene (voxel floor + instance tile, a 1.7 m ring stuck to a box on each, the image re-imported, Play again) reproduced; fix what it shows | TOP D1 | done — `projectedDecals.reach` (receivers by kind, reason) + `marking`/`markingNothing`; TOP's scene: both rings in all 4 Plays (2 after a re-import), not reproduced, 93f2f364d |
| P6 | Their exported game drew models but no voxel ground or instance paving (WebGPU running, `data-tl-draws` 18). Reproduce with a fresh export of a test scene with a voxel world and an instance set, served statically, logging failed requests and console errors; fix what it shows, or record that it does not reproduce and what TOP should log | TOP D1 (export) | done — cause: TOP's page.route misses the sim worker's voxel-worker.js; the pool restarted it without end silently: now stops after 3 tries a worker, Problem `voxel_workers_failed`; desktop CSP lets Basis run (KTX2), 6f08f0400 |
| A1 | Answers in `docs/requests/top-reborn-client-2026-12-13.md` (add U11, U12, U13, U2 note, D1, the export ground) | — | done — U11, U12, U13, U2 note, D1, the export's ground and P4 answered (timing, message, limits, unverified), a972d7d4b |

Internal calls:
- P1 replaces no mechanism: U1's `withoutConfirm` (a confirm the UI used kept from game actions until released) stays;
  P1 is its mirror (a game-held press kept from a document that opens).
- P4: exports only refuse to start without WebGPU; no WebGL 2 work (owner 2026-11-25).
- P5/P6 are investigations first: no fix is invented before the repro shows the cause; what cannot be reproduced here
  is said so in the answer, with what TOP should log.
- P1: `sampleUi(drop)` is read every host frame; the browser queue and the relay queue (`RelayUiEdges`, game-host) are
  emptied while no document has the focus. A relayed edge still reaches the UI at the host frame after its step, so a
  close lands in the step after the press (as a key's does), not in the press's own step.
- P2: only keyboard, pad and script focus moves blur a typing field; a pointer hover does not.
- P4: an export with WebGPU still honours the Renderer setting and `?renderer=webgl2` (an explicit choice).
- P5: `reach` counts receivers from the scene's visible draws that take decals (bounds and layers, as a draw's hit
  test), read on demand only; it counts receivers, not pixels.
- P6: a pool stops when its workers fail before answering anything, `WORKER_START_TRIES` (3) times a worker in a row
  over the pool; a worker that answered and then crashes is replaced every time, as before. The desktop shell's CSP
  takes `'unsafe-eval'` always (Play adds it only for KTX2 plays): the shell cannot import the exporter's decoder list,
  and its scripts still come from the game's folder only.
- P6 follow-up (reviewer's binding call): the shell's `'unsafe-eval'` is conditional. The packager writes `allowEval`
  (the export holds `BASIS_TRANSCODER_PATH`) into `app.json` (shell version 2); the handler takes it per request.
