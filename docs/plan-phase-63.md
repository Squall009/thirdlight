# Plan — phase 63: the frame on the owner's Steam-CT

**Status: PROPOSED 2026-12-18, waits for the owner's approval and an independent review (verdict after §9).** Written
from a read of `main` at `18378405e` (phase 62 merged and deployed) and the owner's four captures from Steam-CT. The
phase is built on branch `phase-63`. Lean run (owner 2026-12-10): one `tools/gate.sh check` before the merge; no close
review, acceptance page, pictures or perf rounds. Two steps need the owner's machine: a run after 63.1 and a run after
63.3.

## 1. Where this comes from

TOP Reborn's desktop export does not hold 30 Hz on the owner's machine, **Steam-CT**: i5-12600H, Iris Xe, 8 of 16
threads in a container, a headless Sway output of 1920 × 1080 at 60 Hz through XWayland, streamed by Sunshine (about
1.5 % CPU). Electron 45 export, low, 30 Hz cap, the engine with phase 62. Four captures (`--tl-capture=60`, each the
last 120 page frames of its minute) are in `~/.cache/thirdlight-voxel-bench/steamct/` (default) and `…/steamct/occl-off/`
(page `occlusion=off`).

- **Page.** Mean 26–30 ms a frame (p90 38–39); 20–34 of 120 frames own more than 33.3 ms. The window counts 76–218
  intervals a minute over 43.3 ms (worst 267–634 ms).
- **GPU.** 3.3 ms a frame (timestamps). The GPU idles: the frame is CPU-bound.
- **Render, 16–18 ms.** "draw submit" 13–14 ms: "two-pass first render" 8–9 (7.1 own, the dynamic shadow map 0.9),
  "two-pass second render" 4.4 (all own), pyramid and lists 0.3, "draw submit" own 0.4. "levels of detail and
  culling" 3.6–3.8.
- **Characters, 4.3–4.6 ms** ("animation poses", one span) for 69 characters; budget 1.3. Parts: 104 draws, all alone,
  103 "no partner", 1 transparent.
- **Props 0.9 ms. Draw calls 140–156** (occlusion tested 1,558, culled 753).
- **Occlusion off.** Page 31–32 ms, draws 215–514, and "draw submit" still about 13.7 ms. It does not scale with draws.
- **This host.** The Chrome export in open land spends about 11 ms on the whole page. So the 13 ms is specific to
  Steam-CT's setup or to TOP's content. Which one is unknown.

**What the captures say about pacing.** Every page frame starts on a 60 Hz refresh: the intervals are 16.7, 33.4 and
50.0 ms, never between (91–99 of 119 at two refreshes, 5–10 at three or more, 11–22 at one). The pacer already keeps
to the display's refreshes. The window's `intervalsOver` counts 1,402–1,642 of 1,683–1,865 intervals a minute "over"
because 33.4 > 33.33: a counting artifact, fixed in 63.1.

**What the captures cannot say.** The second render draws only what the first missed (a few draws) and costs 4.4 ms.
A pass with few draws and a 4 ms cost points at a fixed cost per render, not per draw. The candidates: a wait inside
the frame (the canvas texture's acquisition or the present, against a 60 Hz vblank under XWayland and a headless
output); the post stack's and the shadow pass's fixed setup; three's per-pass bookkeeping (render lists, render
context, bindings); GPU → CPU readbacks (occlusion, timestamps, exposure, the headroom meter, far feedback). The spans
stop at three's `render` call, so nothing inside is named.

**Aim.** First name the fixed cost on Steam-CT (63.1), then remove the largest part of it (63.2), then take the
unseen characters' poses out (63.3). If the fixed cost is the full 13 ms and goes, the page lands near 15 ms on
Steam-CT. That is a hope until 63.1 reads it. Poses: about 4.5 ms to the share of characters seen. No number is
promised before 63.1's reading.

Expected size: about 5.5 days of work, plus two owner runs (§5).

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| "draw submit" wraps `present`: the environment renderer's `render` (post stack, its scene pass, which runs the two-pass occlusion render) or `renderer.render` | `three-adapter` `adapter-frame.ts:340` (`FS.draw`), `:560` `present` | The 13 ms is inside three's `render` calls and the post stack; no span is inside them |
| The two-pass render times `render(scene, camera)` twice (`FIRST_RENDER_SPAN`, `SECOND_RENDER_SPAN`) and already sets a render object function on the renderer for each pass | `occlusion-passes.ts:58`, `:192–224` | The public `setRenderObjectFunction` is a place to count and time the per-draw share without a private hook |
| The page's profiler is `@thirdlight/shared` `profiler.ts` (spans, categories, frames); the page records it, captures write it | `shared/src/profiler.ts`, `game-host/src/page-profile.ts` | New spans go into the existing profiler; no second profiler |
| The frame pacer draws on the display's refreshes on a grid of the cap's interval; a callback at most half a refresh early draws | `runtime/src/frame-pacing.ts` | A 30 Hz cap on a 60 Hz display already skips every other refresh. The open question is not the grid but whether a wait sits inside the drawn frame |
| The rAF loop runs the frame inside the animation frame callback (`rafLoop` in `sim-remote.ts`) | `game-host/src/sim-remote.ts:271` | A canvas texture acquired late in a long callback may wait for the compositor |
| The desktop shell's switches: `tl-` flags are the shell's; every other line of `flags.txt` or the command line goes to Chromium (`planSwitches`); the default GPU flags on Linux are `--enable-unsafe-webgpu`, `--ignore-gpu-blocklist`, `--enable-features=Vulkan`, `--ozone-platform=x11` | `desktop-shell/src/switches.ts:20–31`, `:73` | The owner can test Chromium's vsync switches with a line in `flags.txt`, no build. X11 ozone is why the export runs through XWayland under Sway |
| `--tl-capture` installs the shell's `will-download` handler only with the flag; saves only a `blob:` of the game's origin under the exported name pattern, into `<user data>/captures/`, newest 30 kept | `desktop-shell/src/captures.ts`, `main.ts:79` | The CPU profile's file follows the same rules and folder |
| The game URL carries only the memory query and `capture=` | `desktop-shell/src/policy.ts:23` `gameUrlFor` | A page flag such as `occlusion=off` cannot be set from Steam's launch options today |
| A character's pose: one `THREE.AnimationMixer` per instance, set from the simulation's animator pose (times and weights, no time integration), look-at turns after it; `animate` then `poseAnimated` every frame, for every model | `animator-player.ts` header; `adapter-frame.ts:363–368` | The page's pose is presentation only. A pose skipped and set again later is exact: the animator's state lives in the simulation |
| Sockets: "the simulation's rig poser does the same for sockets" | `animator-player.ts:24` | What scripts read about bones comes from the simulation, not from the page's mixers (63.3 checks every reader) |
| Worn parts are drawn instanced across characters only when another character wears the same part, level and material (`aloneBy`) | `adapter-parts.ts`, `character-parts.ts`; phase 61 | TOP's NPCs each wear their own parts: "no partner". No batching can merge them |
| Owner default (phase 61): every character animates every frame; every character in shadow reach casts | `owner-decisions.md` 2026-12-17 | 63.3 keeps that for every character seen; it only skips characters nothing draws |

## 3. The design (foundations: §6 row 7, the profiler and the frame arbiter; the frame pacer; the culled-instance table's view and shadow tests, row 6; the desktop shell's flag and capture path)

No new profiler, budget, window or instance path.

- **Spans inside three's render (63.1).** Each pass the frame draws (shadow maps, the two scene passes, each post
  pass, the output to the canvas) is a span named by the pass. Inside each pass a few spans by phase, summed over
  the pass, never one a draw: **lists** (three's scene walk and sort), **objects** (the render object function's
  calls: the refresh, bindings and draw recording), **encode** (the pass's command encoding finished), **submit**
  (`queue.submit`), and for the canvas pass **acquire** (`GPUCanvasContext.getCurrentTexture`). The objects' share is
  timed through the public render object function the two-pass render already sets. Submit and acquire are timed by
  wrapping the methods on the device's queue and the canvas context the engine owns (web API objects, not three's).
  Lists and encode are what is left of the pass's time; three's private backend is not hooked unless the reviewer
  says a split needs it (Q-R1).
- **Readbacks counted (63.1).** Every `mapAsync` and `onSubmittedWorkDone` the page starts is counted by its owner
  (occlusion, timestamps, exposure, headroom, far feedback, other), with how many are in flight and how long the main
  thread waited on any of them in the frame (zero if none awaits). Counters in the capture's `counters.readbacks`.
- **Intervals counted by refreshes (63.1).** The capture's window counts an interval as over the cap when it is more
  than the cap's interval plus half a display refresh (`displayMs` from the pacer), not 33.34 ms. `intervalsByRefreshes`
  lists how many intervals took one, two, three and more refreshes.
- **A CPU profile beside each capture (63.1).** Only with `--tl-capture`, the shell attaches Electron's
  `webContents.debugger` (public) to the game's own page, starts V8's sampling profiler (`Profiler.start`, 200 µs
  sampling) and at each capture window stops it, writes `thirdlight-cpu-<date>.cpuprofile` into `<user data>/captures/`
  and starts the next. The page's capture and the profile share the window's index. Safety (as 62's R6): the
  debugger is attached only with the flag and only to the game window; no remote debugging port and no other
  protocol domain; the file name is the shell's, never the page's; the folder's keep-30 rule counts capture and
  profile together as one pair; nothing is sent anywhere; the request policy is not widened. A failure to attach
  is a log line and no profile; the game runs on. The file opens in Chrome's DevTools (Performance, Load profile).
- **Page flags from the shell (63.1).** A shell flag `--tl-page=<name>=<value>` (repeatable, `flags.txt` or launch
  options) adds a page query from an allowlist game-host exports (today's diagnostic flags: `occlusion`,
  `frameRateCap`, and those 63.2 adds). A name off the list is a problem line. The owner can then run an A/B from
  Steam without a build.
- **The fix (63.2).** One design, chosen from 63.1's reading and reviewed before it is built. The pacing hypothesis is
  tested first, with no code: Steam-CT runs with `flags.txt` lines `--disable-gpu-vsync` (and, apart,
  `--disable-frame-rate-limit`) and with `--tl-page=frameRateCap=60`. If "acquire" or "submit" holds the time and
  falls with vsync off, the wait is the present's. Then the design is one of: acquire the canvas texture at the end
  of the frame's work rather than at the start of the first pass that writes it (render the scene to the engine's
  own target and write the canvas last; 63.1 says whether the post stack's output pass is that place); or present on a 30 Hz grid
  that leaves the vblank's wait outside the callback. If the time is a readback: the readback moves a frame later
  (never awaited in the frame) or goes. If it is a pass's fixed setup: passes merged (the second scene pass skipped
  when its list is empty, the post passes the low tier does not need dropped there). If three's per-pass
  bookkeeping: its share is counted and the reading written; a three hook only with the reviewer's word.
- **Unseen characters' poses (63.3).** A character is **seen** in a frame when one of its drawables passes the view's
  frustum and is not occluded, or lies inside the key light's shadow reach (it casts, owner default 4 of 61). A seen
  character is posed every frame, as today. An unseen one is not posed: its mixer is not set and `poseAnimated` skips
  its hierarchy. The frame it becomes seen, it is posed from the simulation's newest animator pose before it is drawn
  (exact: the pose is set, not integrated). The test runs before `animate` from the previous frame's cull plus a
  margin (the bounds grown by one frame's travel at the camera's speed), so a character turning into view is posed
  in the frame it shows. Counted: `parts.posed`, `parts.poseSkipped`. Page flag `?poseSkip=off` for the A/B.
- **What a skipped pose must not change.** Root motion: none on the page (the simulation owns transforms). Animation
  events: raised by the simulation's animator, not by the page's mixers (63.3 checks every source). Sockets and
  attachments scripts read: the simulation's rig poser. An attachment drawn on a bone of an unseen character is not
  seen either; it follows the bone on the first seen frame. A crossfade's weights come with the pose. Any reader of a
  page-side bone matrix that 63.3 finds outside these is either moved to the seen test or keeps its character posed
  (counted `parts.poseKept`).
- **Why batching cannot help TOP's parts.** 103 of 104 part draws are "no partner": each NPC wears its own part. The
  instanced path needs two characters wearing the same part, level and material. TOP's cost per part draw stays until
  the game shares parts or the engine draws skins another way; neither is in this phase.

## 4. Format additions

None stored. No command, manifest or export field. Run-time switches only: the shell flag `--tl-page`, the page
queries `poseSkip` and whatever 63.2's design needs. Diagnostics only (F1): the pass spans, `counters.readbacks`,
`window.intervalsByRefreshes`, `parts.posed`, `parts.poseSkipped`, `parts.poseKept`, and the CPU profile file beside a
capture.

## 5. Items (the contract)

Unit tests in Node at the boundary each item changes; counts, never time.

| Item | Builds | Proven by | Days |
|---|---|---|---|
| 63.0 | **Opening.** three.js check: `npm view three version` (0.187.0 pinned); a newer release's notes read against `docs/three-upgrade-checklist.md` (rows `occlusion-passes.ts`, `observer-refresh.ts`, `cached-shadow.ts` first); assessment in §11, no update. Reserve `D1750–D1799 for branch phase-63` in `docs/audit-2026-09-22.md`. `df -h /`. Branch `phase-63`. | Results | 0.1 |
| 63.1 | **Measure inside "draw submit".** Pass spans and phase spans (lists, objects, encode, submit, acquire) in the existing profiler; readbacks counted by owner; intervals counted by refreshes; the shell's CPU profile beside each capture; `--tl-page`. Manual: the profiler page's span list and the desktop export guide's "Taking a capture" (the profile file, `--tl-page`). Then: an engine deploy, **a fresh TOP export made by the owner** (the engine never edits the game repo), the owner's run on Steam-CT with `--tl-capture=60` (default, then the three no-code pacing variants of §3), and the lead's reading in §11. | unit: a real `WebGPURenderer` frame in Node (as the stored-WGSL tests build) with a shadow map, two scene passes and a post output gives one span a pass and the phase spans under each, objects counted equal to the render objects drawn, no span a draw (1); readbacks counted by owner, in flight and awaited, with a fake device (1); a window of 33.4 / 50.0 / 16.7 ms intervals at a 16.7 ms display counts only the 50s as over and fills `intervalsByRefreshes` (1); the shell with the flag attaches the debugger to the game page only, writes a profile per window under the shell's name, keeps 30 pairs; without the flag nothing attaches; a failed attach is a log line (2); `--tl-page` passes allowlisted names into the URL, a name off the list is a problem line (1) | 1.75 |
| 63.2 | **Fix the fixed cost.** The pacing hypothesis read first (the owner's variants). One design from the reading, written into §3 and reviewed before building; then built with a page flag for the A/B. A cause the design does not reach is a D-row. | unit: by the design, at its boundary (e.g. the canvas texture acquired once a frame, after the scene and post passes are recorded; a readback never awaited in the frame; a pass with an empty list not run), counts only (2–3) | 2 |
| 63.3 | **Unseen characters' poses.** The seen test (view, occlusion, shadow reach, the travel margin); skipped poses; the exact pose on the first seen frame; every reader of page-side bones listed and kept right; counted; `?poseSkip=off`. | unit (real `AnimatorPlayer`s, the real view cull and shadow reach): 69 characters, 20 in view: 20 + those in shadow reach posed, the rest skipped (1); a character turning into view is posed in the frame it is first drawn, its bone matrices equal to an always-posed twin's (1); a character occluded and then shown gets the twin's pose (1); a character in shadow reach out of view is posed (1); an attachment on a skipped character's bone follows on its first seen frame; a script reading a socket reads the same value with skipping on and off (1) | 1.25 |
| 63.4 | **After and docs.** The owner's run on Steam-CT with `--tl-capture=60` (a fresh TOP export again), read in §11 against the before captures. This host's TOP-shaped export (`top-shaped measure`, low, 1280 × 720, 30 Hz), 63.2's flag and `?poseSkip=off` alternated in the same hour. `voxel-engine.md` (§5 Measuring: the pass spans; §6 row 7); the animation page's cost; the register's defaults (§8); D-rows closed or narrowed with readings. | the docs check; Results | 0.5 |
| — | One `tools/gate.sh check` before the merge. | gate | 0.25 |

## 6. The bench (recorded, never gating)

- **Steam-CT** (the owner's runs, three of them: after 63.1, its pacing variants, after 63.3). Each a fresh TOP export
  from the deployed engine, low, `--tl-capture=60`, two windows; captures and CPU profiles copied to
  `~/.cache/thirdlight-voxel-bench/steamct/p63-<step>/`. Read: page mean and p90, intervals by refreshes, the pass
  and phase spans, readbacks, poses posed and skipped, the CPU profile's top self functions in "draw submit".
- **This host.** `top-shaped measure --dir <export>` (export served statically, the backend stopped), low, 1280 × 720,
  30 Hz; routes `open-walk`, `town-walk`, `town-turn`; each flag on and off alternated in the same hour; host load,
  `gpuProcesses` and `playtests` beside each run. A crowd route with 69 characters (`top-shaped compose` gains a crowd
  count if it has none). Data in `~/.cache/thirdlight-voxel-bench/p63/`.
- One medium town-walk after, "unverified on target hardware".

## 7. Risks

- **The cost may be Steam-CT's setup, not the engine.** A headless Sway output, XWayland and Sunshine may add a
  present wait no engine change removes. Then 63.2's design is the frame order that keeps the wait outside the work
  (or a documented Chromium flag in the export's defaults), and §11 says how much is left to the setup.
- **The spans cost time.** Five spans a pass at about ten passes is about 50 spans a frame; the profiler's own cost
  is counted and reported. No span is made per draw.
- **The CPU profile changes what it measures.** V8's sampler at 200 µs costs a few per cent. Captures with and without
  it are compared once in 63.1's reading; a capture with a profile is marked so.
- **The debugger is a strong tool.** It is attached only with the flag, only to the game page, with one protocol
  domain; the tests prove it. A player never sees it without the flag.
- **A pose skipped wrongly shows.** A character that comes into view a frame late would show its old pose for a
  frame. The travel margin and the exact pose on the first seen frame cover it; a test turns a camera into a crowd.
- **The aim may not be met.** If 63.1 finds the 13 ms spread thinly over three's per-draw work, there is no single
  fixed cost to remove. §11 says so, and the next step is a D-row, not a second design in this phase.

## 8. Owner decisions (what he would notice in a game)

1. **Running the game three times on Steam-CT.** Default: after 63.1 you run TOP's new export with `--tl-capture=60`
   for two minutes, then three more short runs each with one line in `flags.txt` (`--disable-gpu-vsync`,
   `--disable-frame-rate-limit`, `--tl-page=frameRateCap=60`). Alternative: one run only; the pacing hypothesis is
   then read from the CPU profile alone.
2. **The CPU profile beside each capture.** Default: on whenever `--tl-capture` is set (a second file a minute, a few
   MB; the folder keeps the last 30 pairs). Alternative: its own flag, `--tl-cpu-profile`.
3. **Characters out of sight.** Default: characters behind you, behind walls and outside the shadow's reach stop
   animating until you see them, and are in the right pose the moment you do. Alternative: every character animates
   every frame, as today (about 4.5 ms a frame with 69 characters on Steam-CT).
4. **If the fix is a Chromium switch.** Default: a switch proven on Steam-CT goes into the Linux export's default
   flags (removable with `--tl-no-default-gpu-flags`). Alternative: it stays a line you add in `flags.txt`.

## 9. Questions for the independent reviewer (architecture)

- **R1 — where the spans go.** (a) pass spans from the render calls the engine makes, objects timed through the public
  render object function, submit and acquire by wrapping the engine's own `GPUQueue` and `GPUCanvasContext` methods,
  lists and encode as the rest — default; (b) wrap three's backend (`beginRender`, `finishRender`, `draw`,
  `updateBindings`) for exact phases: private hooks, each a checklist row. Is "lists + encode as the rest" good enough
  to tell three's bookkeeping from a wait?
- **R2 — the shell's CPU profile.** (a) `webContents.debugger` with the `Profiler` domain only, one profile a capture
  window, written by the shell — default; (b) Electron's `contentTracing` (sees the GPU process and the compositor,
  so a present wait shows directly; larger files, a whole-browser trace); (c) the page's own means (no
  function-level profile in Chromium without the debugger). Should (b) be one opt-in window
  (`--tl-capture-trace`)? Are the safety rules (flag only, game page only, one domain, shell names, keep-30 pairs,
  no port, no network) enough?
- **R3 — `--tl-page`.** A shell flag passing allowlisted page queries (default), or no page flags from the shell (the
  owner's A/B then needs builds).
- **R4 — the pacing design.** If 63.1 shows a wait at acquire or submit: (a) the scene drawn to the engine's target and
  the canvas written last, so the canvas texture is acquired at the end of the frame's work — default; (b) the frame's
  work started on the refresh before the grid's (half the frame early) so the present lands on the grid; (c) a
  Chromium switch only. Does the pacer's grid stay the one pacing rule?
- **R5 — pose skipping rules.** Seen = in the view's frustum and not occluded, or in the shadow reach; the test from
  the previous cull plus one frame's travel; the exact pose on the first seen frame. Root motion is the simulation's;
  animation events are the simulation's animator's; sockets are the simulation's rig poser's. Is that read right,
  and is there a page-side reader of bone matrices (attachments, look-at, IK, particles on a bone, sounds on a bone,
  the editor's selection) the list misses? Should a character's shadow reach be the static map's or the dynamic
  map's?
- **R6 — aim and estimates.** About 5.5 days plus two owner runs. 63.2 is bounded: one design, reviewed; anything
  larger is a D-row.

## Reviewer verdict

(empty: the independent reviewer writes it here; it wins over §3 and §5 where they differ)

## 10. Progress

| Item | State |
|---|---|
| 63.0 | not started |
| 63.1 | not started |
| 63.2 | not started |
| 63.3 | not started |
| 63.4 | not started |

## 11. Results

(none yet)

**Ruled out before the phase (the owner's captures, 2026-12-17/18).**

- **Occlusion.** Off is worse: page 31–32 ms against 26–30, draws 215–514 against 140–156, "draw submit" the same.
- **Props.** 0.9 ms a frame.
- **Streaming and the stream.** Sunshine about 1.5 % CPU; voxel apply 0.04–0.3 ms; the job queues empty.
- **The GPU.** 3.3 ms a frame and idle the rest: not GPU-bound.
- **The pacer's grid.** Every frame starts on a refresh; the cap keeps two refreshes a frame.

## 12. Left out

- Fix 5 of phase 62: fewer set draws in the main passes (a model's rows and lists merged across sets). Its own later
  item.
- D1704's step design: scrolling the static map at a step (plan-phase-62 §11 "D1704"). Its own later item.
- Skinned parts drawn another way for characters that wear their own parts ("no partner").
- Voxel surfaces' and kit pieces' full refresh every pass (`perf-recommendations.md` row 61).
- Medium and high on target hardware.
