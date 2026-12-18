# Plan — phase 63: the frame on the owner's Steam-CT

**Status: BUILT 2026-12-18 (63.0–63.4), check pending. APPROVED by the owner 2026-12-18 with the defaults of Q10 2–4; Q10 1 changed: every run is on this host (the same hardware as Steam-CT), none on Steam-CT. Reviewed (verdict binding).** Written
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

- **Page.** Mean 26–30 ms a frame (p90 38–39); 20–34 of 120 frames own more than 33.3 ms. (Corrected by the
  review: a frame is timed from its animation frame's time, so this holds 2.7–4.3 ms of waiting behind the frame
  before, p90 10–12; the work is 23–26 ms.) The window counts 76–218
  intervals a minute over 43.3 ms (worst 267–634 ms).
- **GPU.** 3.3 ms a frame (timestamps). The GPU idles: the frame is CPU-bound.
- **Render, 16–18 ms.** "draw submit" 13–14 ms: "two-pass first render" 8–9 (7.1 own, the dynamic shadow map 0.9),
  "two-pass second render" 4.4 (all own), pyramid and lists 0.3, "draw submit" own 0.4. "levels of detail and
  culling" 3.6–3.8.
- **Characters, 4.3–4.6 ms** ("animation poses", one span) for 69 characters; budget 1.3. Parts: 104 draws, all alone,
  103 "no partner", 1 transparent.
- **Props 0.9 ms. Draw calls 140–156** (occlusion tested 1,558, culled 753).
- **Occlusion off.** Page 31–32 ms, draws 215–514, and "draw submit" still about 13.7 ms. It does not scale with draws.
  (Corrected by the review: "draw submit" is 12.9–13.7 ms mean there, as one render of 9–10.6 ms own; with occlusion
  on it is two renders, 6.6–8.3 and 3.8–4.4 ms own, for 140–156 draws. The totals match because a second render went
  and draws came. The captures show about 4–5.5 ms fixed a scene render and a share by draws on top, not 13 ms fixed.)
- **This host.** The Chrome export in open land spends about 11 ms on the whole page. So the 13 ms is specific to
  Steam-CT's setup or to TOP's content. Which one is unknown.

**What the captures say about pacing.** Every page frame starts on a 60 Hz refresh: the intervals are 16.7, 33.4 and
50.0 ms, never between (91–99 of 119 at two refreshes, 5–10 at three or more, 11–22 at one). The pacer already keeps
to the display's refreshes. **(Corrected by the review: wrong.** A frame's start is the animation frame's time
(`document.timeline.currentTime`), a refresh by construction; it says nothing of the pacer. The pacer's 33.3 ms grid
allows a one-refresh interval only straight after a late one, yet 11–22 intervals of 119 are one refresh and only 2–4
of them follow an interval of three or more: runs of 2, 1, 2, 1 (40 Hz), a minute's mean interval of 32.6 ms and a
stats window at 36.9 fps under a 30 cap. **The cap is not holding on Steam-CT**: see Q1.) The window's `intervalsOver` counts 1,402–1,642 of 1,683–1,865 intervals a minute "over"
because 33.4 > 33.33: a counting artifact, fixed in 63.1.

**What the captures cannot say.** The second render draws only what the first missed (a few draws) and costs 4.4 ms.
(Corrected by the review: "a few draws" is not in the captures, which count no draws by pass; the second render takes
every transparent draw, every opaque draw that is no occluder and every whole draw hidden at its last answer. Also:
the "draw submit" span ends at every phase of the refresh, none piled at one, and every frame that began over 8 ms late
(92 of 94) followed a frame that ran into its refresh. Nothing in the captures shows a wait for the vblank inside the
callback.)
A pass with few draws and a 4 ms cost points at a fixed cost per render, not per draw. The candidates: a wait inside
the frame (the canvas texture's acquisition or the present, against a 60 Hz vblank under XWayland and a headless
output); the post stack's and the shadow pass's fixed setup; three's per-pass bookkeeping (render lists, render
context, bindings); GPU → CPU readbacks (occlusion, timestamps, exposure, the headroom meter, far feedback). The spans
stop at three's `render` call, so nothing inside is named.

**Aim.** First name the fixed cost on Steam-CT (63.1), then remove the largest part of it (63.2), then take the
unseen characters' poses out (63.3). If the fixed cost is the full 13 ms and goes, the page lands near 15 ms on
Steam-CT. That is a hope until 63.1 reads it. (Corrected by the review: the captures bound the fixed part at about
9–10 ms with two renders; the first aim is the cap holding, Q1.) Poses: about 4.5 ms to the share of characters seen. No number is
promised before 63.1's reading.

Expected size: about 6 days of work (corrected by the review, Q9), plus two owner runs (§5).

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| "draw submit" wraps `present`: the environment renderer's `render` (post stack, its scene pass, which runs the two-pass occlusion render) or `renderer.render` | `three-adapter` `adapter-frame.ts:340` (`FS.draw`), `:560` `present` | The 13 ms is inside three's `render` calls and the post stack; no span is inside them |
| The two-pass render times `render(scene, camera)` twice (`FIRST_RENDER_SPAN`, `SECOND_RENDER_SPAN`) and already sets a render object function on the renderer for each pass | `occlusion-passes.ts:58`, `:192–224` | The public `setRenderObjectFunction` is a place to count and time the per-draw share without a private hook |
| The page's profiler is `@thirdlight/shared` `profiler.ts` (spans, categories, frames); the page records it, captures write it | `shared/src/profiler.ts`, `game-host/src/page-profile.ts` | New spans go into the existing profiler; no second profiler |
| The frame pacer draws on the display's refreshes on a grid of the cap's interval; a callback at most half a refresh early draws | `runtime/src/frame-pacing.ts` | A 30 Hz cap on a 60 Hz display already skips every other refresh. The open question is not the grid but whether a wait sits inside the drawn frame (corrected by the review: the display's rate is the median of the callbacks' intervals, and a cap within 10 % of it draws every callback, `frame-pacing.ts:141`; a page that works through refreshes can read 33 ms and lose its cap: Q1) |
| The rAF loop runs the frame inside the animation frame callback (`rafLoop` in `sim-remote.ts`) | `game-host/src/sim-remote.ts:271` | A canvas texture acquired late in a long callback may wait for the compositor |
| The desktop shell's switches: `tl-` flags are the shell's; every other line of `flags.txt` or the command line goes to Chromium (`planSwitches`); the default GPU flags on Linux are `--enable-unsafe-webgpu`, `--ignore-gpu-blocklist`, `--enable-features=Vulkan`, `--ozone-platform=x11` | `desktop-shell/src/switches.ts:20–31`, `:73` | The owner can test Chromium's vsync switches with a line in `flags.txt`, no build. X11 ozone is why the export runs through XWayland under Sway |
| `--tl-capture` installs the shell's `will-download` handler only with the flag; saves only a `blob:` of the game's origin under the exported name pattern, into `<user data>/captures/`, newest 30 kept | `desktop-shell/src/captures.ts`, `main.ts:79` | The CPU profile's file follows the same rules and folder |
| The game URL carries only the memory query and `capture=` | `desktop-shell/src/policy.ts:23` `gameUrlFor` | A page flag such as `occlusion=off` cannot be set from Steam's launch options today |
| A character's pose: one `THREE.AnimationMixer` per instance, set from the simulation's animator pose (times and weights, no time integration), look-at turns after it; `animate` then `poseAnimated` every frame, for every model | `animator-player.ts` header; `adapter-frame.ts:363–368` | The page's pose is presentation only. A pose skipped and set again later is exact: the animator's state lives in the simulation (corrected by the review: true of the animator players only; `realization.update(delta)` in `adapter-models.ts:182` steps the role controllers by the frame's time, and a posed part's matrices move only in `poseAnimated`: Q7) |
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

## Reviewer verdict (2026-12-18, binding)

From the four captures and the code they come from (the pacer, `rafLoop`, the frame, the two-pass render, the pose
path, the shell, three r187's `_renderScene` and WebGPU backend). Nothing was built or run. The rules win over §3, §5, §8.

**Decisions.** R1: (a) without "lists" and "encode"; the CPU profile names three's inside, no private hook (Q3).
R2: (a) under its own flag, and (b) as one opt-in window (Q4, Q5). R3: yes, names and values both from a list (Q6).
R4: none of (a), (b), (c) is chosen now; the pacer is fixed first and its grid stays the one pacing rule (Q1, Q2).
R5: the read is right for animator players; the seen test changes and occlusion leaves it (Q7). R6: about 6 days (Q9).

- **Q1 — the cap first (new, in 63.1).** The captures prove the grid is not kept (see §1's correction); the cause is
  not proven. The suspect is `sampleDisplay`: a median of callback intervals reads the page's own interval once the
  browser stops delivering the refreshes the page worked through, and `interval <= displayMs / DISPLAY_MATCH` then
  draws every callback. 63.1 makes the display's interval an estimate a slow page cannot raise (the short cluster of
  the intervals, not their median) and records `window.pacing` in each capture: `displayMs` (least, median, most),
  drawn, skipped, the cap paced by. Unit (pure pacer, counts): callbacks 33.3 ms apart with a 16.7 among every few
  keep `displayMs` at 16.7 and a 30 cap; a real 30 Hz display still draws every callback. The old estimate stays
  reachable for this phase only (`pacing=median`) for the owner's A/B and goes in 63.4. If `window.pacing` clears
  the estimate, §11 says so and no second guess is built.
- **Q2 — after a late frame.** Today a draw one refresh late is followed by a 16.7 ms frame to rejoin the grid. With
  23–26 ms of work that frame cannot finish in its refresh. Default: a draw a whole refresh or more late restarts the
  grid there (50, 33, 33, not 50, 17, 33); the half-refresh rule for jitter is unchanged. Owner decision 2.
- **Q3 — spans.** Pass spans from the engine's own render calls; per scene pass the render object function's calls
  counted and their time summed (a counter, never a span a draw); draws issued, and the opaque and transparent list
  sizes, by pass; `submit` and `acquire` by wrapping the instance methods of the device's queue and of
  `canvas.getContext('webgpu')` (public objects; no prototype patch; a checklist row only if `tools/three-hooks.mjs`
  lists the site). All of it installed only on a page with `capture=`: a player's frame is unchanged. "Lists" and
  "encode" as a remainder are cut: a remainder cannot tell bookkeeping from a wait. In r187 the canvas texture is
  acquired in the canvas pass's `beginRender` (`WebGPUBackend.js:483`), with the post stack already the last pass, so
  R4 (a) most likely changes nothing; 63.1 says which pass acquires before anyone designs on it. No new three hook
  in this phase.
- **Q4 — the CPU profile.** `--tl-cpu-profile`, valid only with `--tl-capture` (not on by default with it: it
  perturbs the capture, and a debugger is a larger thing than a download handler). `Profiler` domain only, 1 ms
  sampling (60,000 samples a window is ample; 200 µs costs more than it tells), the page's thread only (no `Target`
  domain, so no workers). Stop and start are driven by the capture's `will-download`, so the stall of serialising
  falls in the interval the window already marks `capture: true`; written async under the shell's own name; detached
  on DevTools opening (one client only), window close and quit, each a log line. The export's bundles are minified
  with linked maps without source text: the lead reads the profile against the same build's `.map`, and §11 names
  the build id. The shell's tests with a fake debugger prove only the rules (which window, which methods, the names,
  keep-30 pairs); the profile itself is "unverified" until a file from Steam-CT opens.
- **Q5 — one trace window.** `--tl-trace=<10–30 s>`: `contentTracing`, once a run, from 30 s after the load, the
  compositor's, GPU process's and frame scheduling's categories only, into the captures folder under the shell's
  name and keep rule. Only it sees where Chromium would wait: in begin-frames held back behind an unacknowledged
  swap, not in `getCurrentTexture` or `submit`.
- **Q6 — `--tl-page`.** The list lives in `@thirdlight/shared` beside `PROFILE_CAPTURE_QUERY` (the shell imports
  nothing of game-host); each name has its listed values (`occlusion`: `off`; `frameRateCap`: 30, 60, 120, `none`;
  `poseSkip`: `off`; `pacing`: `median`), nothing free-form, nothing that widens the request policy, eval or saves.
  A name or value off the list is a problem line and is not passed.
- **Q7 — pose skipping.** (1) Only animator players are skipped; role controllers keep stepping. (2) Seen is tested
  in the same frame, before `animate`, with this frame's cameras, on the character's entity transform and a
  pose-independent bound of its model: never on its parts' last matrices (they stop moving when the pose is skipped,
  so a walking NPC would never be seen again) and never on the previous frame's cull; the travel margin goes. (3)
  Occlusion is out of the test: a whole draw hidden at its last answer is shown by this frame's pyramid on the GPU,
  before the page can know, and would show a stale pose. Characters in the frustum but occluded stay posed, counted
  `parts.poseOccluded`, so the next step is known. (4) Seen by any view drawn this frame (level views, probes and
  impostor bakes, a save's thumbnail, a forced capture) and by any shadowed light's caster test; for the key light
  that is the dynamic map's reach, the one that draws characters. (5) `renderedNodes` (`adapter-surface.ts:124`) poses
  the character it is asked about before it answers. (6) A skipped character still follows its entity: its transform
  and its palette are right the frame it is seen. Lights, effects and sounds hang on entity nodes, not bones (read
  in `adapter.ts`, `adapter-entities.ts`); the item still lists every reader it finds. The twin test moves the
  entity while skipped and cuts the camera to it.
- **Q8 — 63.2.** After the owner's run. Candidates in the order the captures point: the second scene render's fixed
  cost (skipped when it has nothing to draw, or its walk made cheaper), a scene render's fixed cost as the profile
  names it, the share by draws. A present wait only if the trace shows one; then a Chromium switch or the ozone
  platform, never a second pacing rule. One design, written into §3, read by a reviewer, as planned.
- **Q9 — estimates and the owner's runs.** 63.1 2.0 days (the pacer, the trace; less two span kinds), 63.2 1.5,
  63.3 1.5, the rest as written: about 6. The first run is: default (two windows); `--tl-page=pacing=median`;
  `--tl-cpu-profile`; `--tl-trace=20`; and before and after it, in the container, `cat /sys/fs/cgroup/cpu.max
  /sys/fs/cgroup/cpu.stat /sys/fs/cgroup/cpuset.cpus.effective` (a CPU quota's throttling, or the page on the
  i5-12600H's efficiency cores, would explain twice this host's frame and no engine change reaches it). The vsync
  switches are run only if the trace shows a wait.
- **Q10 — owner decisions (this list replaces §8's).** 1 the runs of Q9. 2 after a slow frame: steady (default) or
  one quick frame to catch up. 3 characters out of the view and of shadow reach stop animating (default); those
  behind walls keep animating in this phase. 4 a proven Chromium switch as a Linux default, never one that tears
  unless he has seen it. The profile's flag is no owner decision (Q4).

## Reviewer ruling on 63.2 (2026-12-18, binding)

Read: §10/§11, D1751, D1700, plan 62 §12, `occlusion-passes.ts`, `occlusion-instances.ts` and its rule file,
`copy-rows.ts`, `copy-rows-draw.ts`, `static-draws.ts`, `copy-share.ts`, r187's `WebGPUBackend.js` 2176–2220 and
`BufferGeometry.setIndirect`. Nothing built or run. The rules win over §3 and §11's candidate text.

- **Q11 — build A, alone, in 63.2 (1.5 days).** C is dropped: with A no row is handed twice, so its saving is inside
  A's. B is not in this phase (Q14). What is left of D1751 after A (the first render's ~940 objects and the engine's
  per-draw hooks there, about 2.5 ms) stays open under D1751 for fix 5.
- **Q12 — the builder's claims.** True: r187 leaves indirect draws out of `info.render.drawCalls` (`info.update` is
  only on the direct branches), so "280 draws" hides the rows' draws; and the page cannot know a late list's count in
  the frame (the late kernel writes it; the read-back is 1–2 frames late). **False: "copies new to the view count
  as seen in the early test".** `visible[base + slot]` is written only for the places tested (the first `n`, those
  in the frustum) and `fresh` is a row's first frame only: a copy that enters the view carries its last answer, or 0
  if never tested. Today the late list catches it; under A as written every unseen copy at the screen's edge would
  be missing for a frame on every turn. Guard 1 below is therefore part of A, not an extra.
- **Q13 — A as built.** Engine-wide, every tier, no stored setting (§4 stands). The second render draws transparent
  draws, second-pass draws (role `none`, `AFTER_PYRAMID_KEY`, wholes hidden at their last answer) and nothing of a
  both-pass row; those rows are lifted (`liftedForSecondPass`) so three neither lists nor sorts them. Guards, all
  required: (1) **hidden only if tested hidden in the frame before**: the kept value becomes the table's frame
  stamp of the last hidden answer; a copy not tested last frame (out of the view, new, another level's list, a
  frame with no late dispatch) is drawn in the first pass. (2) **A cut draws everything**: another view camera or
  projection, a move over one constant (16 m, in the rule file) or a turn over 45° since the last frame makes every
  row fresh for that frame; fresh is always right, only dearer. (3) **Box rows stay both-pass** (`box`: terrain
  nodes, large surfaces): a missing one is a hole in the world, and they are few. Draws culled whole are unchanged
  (voxel chunks, kit cells, models drawn alone stay exact in the frame). (4) **The kept answer leans to visible**:
  the late test that writes it grows a copy's sphere by the camera's travel since the last frame (a heuristic, not a
  bound: a near corner's parallax can exceed it); what it draws shows this frame's answer at the next. (5) **Shadows
  untouched**: shadow cameras read the rows' other-camera arguments, which no occlusion answer writes; the second
  render still shows the lifted draws before its first draw (a nested shadow map sees every caster). (6) The late
  kernel keeps counting what it would have listed: read back as `copies.late` (today's `drawn2`), the phase's
  measure of how often a copy is a frame late. Page flag `lateCopies=same` (on the `--tl-page` list) keeps today's
  path for the A/B and goes in 63.4 if the owner takes the default.
- **Q14 — B.** r187 supports it publicly: `setIndirect(buffer, offsets[])` issues one indirect draw an offset in one
  `_renderObjectDirect`; no private hook. Its real size is not the offsets but what one render object shares: one
  vertex and index pool per material and layout (base vertex in the arguments), every per-row uniform of
  `copy-rows-draw.ts` (list base, cap, state, output, level, local, bend, shrink) moved into a table read per draw,
  which needs `indirect-first-instance` (three asks for it when the adapter has it; a path without it must stay),
  the row-change refresh rule, the static shadow map's and the other cameras' direct draws, picking, the warmer's
  keys and the wind marks. 5–8 days, both passes and the shadow maps gain. Its own phase with its own plan (fix 5);
  A does not get in its way (it removes the second pass's rows from B's problem).
- **Q15 — what the owner sees (owner decision 5, replaces nothing in Q10).** A prop drawn as copies (crates,
  barrels, fences, set dressing; never ground, walls, buildings, kit cells or characters) that was wholly hidden
  can appear one frame (1/30 s) after the place it stands on comes into sight: rounding a corner fast, or when a
  door or a large moving thing uncovers it. Not on turning in place, not on a camera cut or a scene's first frame.
  In exchange the town's frame drops about 5 ms (24.6 → about 19.5 on this hardware). Default: on. If he sees it in
  play, `lateCopies=same` becomes the default again and fix 5 is the route; no per-project setting is made.
- **Q16 — done when.** Unit, counts only: the rule's CPU reference (hidden at F and seen at F+1: in no list at F+1,
  first list at F+2; not tested at F: first list at F+1 whatever it held; a cut: every tested copy first; a box row
  keeps its late list) (2); the kernel's stored WGSL moved with it (1); a real two-pass frame in Node with 50
  both-pass rows, one transparent, one role-`none` draw and a shadowed light: the second render's function is called
  for 2 view draws, the rows are lifted and shown again, the nested shadow map counts every caster, and with
  `lateCopies=same` the rows are handed twice (2). Bench (recorded): this host's town-walk and town-turn, low,
  1280 × 720, 30 Hz, the flag alternated in the same hour: second render ms and objects handed (812 → a few tens),
  page own, intervals by refreshes, `copies.late` a frame and a minute with guard 4 on and off. One picture pair for
  the owner page: a fast strafe past a corner, flag on and off, the frame a prop is first due; an agent opens both
  and says what it sees. Without that look the pop is "unverified".

## 10. Progress

| Item | State |
|---|---|
| 63.0 | done — three 0.187.0 is the newest and pinned; D1750–D1799 reserved on main; 45 GB free |
| 63.1 | done — pacer fixed (dda1fa8a3, D1750), frame parts (613bfd0a7), shell profile/trace/page flags (59cb871f7); read on this host (§11): cap holds, scene render fixed cost < 1 ms, rest per render object (D1751); Steam-CT run not made (owner: none) |
| 63.2 | done — A with its six guards (f19a0feea, ba7d70f71): late copies drawn by the next frame's first pass, `?lateCopies=same` today's path; town-walk page own 24.6 → 19.6 ms, second render 5.9 → 1.05 ms, 812 → 42 drawn; one-frame pop unverified in stills (§11); D1751 narrowed |
| 63.3 | done — unseen characters' poses skipped (af50d37a8; seen test per Q7, occlusion counted, `?poseSkip=off`); town 70 characters: `animation poses` walk 1.95 → 1.66 ms, turn 1.90 → 1.09; page own −0.3 / −0.6 ms (§11) |
| 63.4 | built — the after on this host (§11): town-walk page own 32–39 → 23 ms, one-refresh intervals 14–36 % → 0, second render 6–7 → 1.1 ms, poses turning 1.9 → 1.1 ms; Steam-CT estimate only (no run there); docs, register (decision 5), D1751 narrowed; check pending |

## 11. Results

**63.0 (2026-12-18).** `npm view three version` = 0.187.0, the pinned version: no newer release, nothing to assess
against `docs/three-upgrade-checklist.md`. `D1750–D1799 for branch phase-63` reserved in the audit list (on main).
`df -h /`: 45 GB free. Branch `phase-63`.

**63.1 reading on this host (2026-12-18; the owner's word: every run here, none on Steam-CT).** Export `garner@r4052`
(staging, built from 59cb871f7), `top-shaped measure`, low, 1280 × 720, 30 Hz cap, page `capture=600` (the frame's
parts on, no capture written in a route), headless Chromium on the Iris Xe (WebGPU, its begin-frames at 60 Hz); host
load 2.8–4.4, no other GPU browser (`gpuProcesses` 1, ours). Data in `~/.cache/thirdlight-voxel-bench/p63/`.

- **Pacing reproduced, and fixed.** With `pacing=median` (the old estimate) town-walk shows Steam-CT's pattern: of
  2,023 intervals 375 are one refresh, 334 of them straight after a two (runs of 2, 1), mean 30.9 ms (32.4 fps under a
  30 cap; Steam-CT 32.6 ms, 11–22 of 119); town-turn 14 of 962. With the new pacer: 0 one-refresh intervals in either
  route (town-walk 1,814 two, 28 three, 2 four or more; mean 33.6 ms; town-turn 943 / 14 / 3). A headed Chrome under
  Xvfb does not draw WebGPU (the canvas texture is invalid), so only headless was run; its rAF is not XWayland's, and
  that the owner's machine pays the same is inferred from the pattern, not seen.
- **The page is Steam-CT's size here.** Page own 24.6 ms (town-walk), 24.4 (turn): render 21.3, characters 1.3, props
  0.4. So the cost is TOP-shaped content on this hardware, not Steam-CT's setup (§1's "11 ms here" was open land).
- **Where "draw submit" goes (per frame, town-walk).** Two-pass first render 9.11 ms own, second 5.87, key light
  dynamic map 1.66 (nested in the first), pyramid and lists 0.20, post stack own 0.23, queue submit 0.14 (17 submits),
  draw submit own 0.12, canvas texture acquire 0.02 (once a drawn frame): no wait at submit or
  acquire on this host. `counters.frameParts`: the first render lists 965 opaque + 1 transparent and hands 938 render
  objects to three in 8.16 ms; the second lists 875 + 1 and hands 812 in 5.31 ms; draw calls issued about 280. So a
  scene render's fixed cost (lists, sort, setup, encode) is 0.95 ms (first) and 0.56 ms (second); the ~4–5 ms read
  from Steam-CT's captures as fixed is per render object, about 6.5–8.7 µs each, over ~1,750 a frame, not per draw
  issued (D1751). Readbacks: 2.2 a frame started (occlusion 0.6, timestamps 0.8, exposure 0.6, far feedback 0.25),
  each answered about 24–33 ms later, at most 2 in flight, none awaited in a frame.
- **CPU profile** (town-walk with the browser's sampler; page own 26.0 ms, so the sampler costs about 1.4 ms): main
  passes' draws 15.0 ms a frame, shadow map pass 2.1, culling and levels of detail 3.2. Top self time a frame:
  three's `Renderer._renderObjectDirect` 1.39, `StandardDrawingPipeline.project` 1.34, `setVertexBuffer` 1.26 and
  `setIndexBuffer` 0.64 (native encoding), `WebGPUBackend.draw`/`_draw` 1.63, `needsRenderUpdate` 0.54,
  `RenderObjects.get` 0.49, `Bindings._update` 0.47, `needsGeometryUpdate` 0.45, `setBindGroup` 0.39,
  `UniformsGroup.updateByType` 0.34; the engine's per-draw hooks `static-draws` `pollMaterial` + `changedSince` 1.15,
  `ModelShare.beforeDraw` 0.49, `copy-rows-draw` 0.34, `motion-vectors` `needsRefresh` 0.28, `texture-unit-guard` 0.27,
  `InstanceOcclusion.drawCopies` 0.28; the frame-parts timer itself 0.39 (capture pages only). Per-render setup,
  bindings and render-object lookup are each well under 1 ms; the cost is their sum over the render objects.
- **For 63.2** (Q8's order): the second render's ~812 render objects for one transparent draw, at least 785 of them
  drawn in the first too, is the largest single part (5.3 ms); then the per-draw hooks (2–3 ms). No present wait to
  design around on this host.

**63.2 design (2026-12-18): stopped for the lead; nothing built.** The ask was a second pass that hands three only
what the first did not draw: the copies the pyramid admitted late, and the transparent draws. In this path the page
cannot know which those are. The ~785 both-pass draws are copy-set and instanced rows (`bothPasses`: a row the first
pass draws). Each has a second-pass indirect draw whose instance count the late dispatch writes on the GPU in this
frame (`occlusion-instances.ts`, late phase: `now && !was`). No CPU count exists before the second render, and
three r187 leaves indirect draws out of `info.render.drawCalls`. So "~280 draw calls issued" leaves out about 650
indirect draws; the handed objects do issue GPU draws, most of them with 0 copies. Doing the skip on the CPU needs
the GPU's answer. Waiting for it in the frame stalls; an answer a frame late misses copies seen for the first time.
Either way this changes how the second pass picks what it draws, which the brief reserves for the lead. Candidates,
in the order I would take them:
- **(A) Late copies drawn the next frame.** The second pass draws only the transparent and second-pass draws (no
  `bothPasses` rows). The late test already marks a copy seen (`visible[slot]`), so the next frame's first list
  draws it. Copies new to the view (out of it last frame) count as seen in the early test, so they are drawn in the
  first pass, never late. What remains late is only a copy coming out from behind something: it shows one frame
  (33 ms) late, which the player sees as a pop when he rounds a corner. That is an owner decision (picture plus a
  walk). Saves about 5 ms of the second render's 5.9.
- **(B) Fewer rows.** Rows of one material and vertex layout get one render object whose `indirectOffset` is an
  array: r187 draws each offset in one `_renderObjectDirect` (`WebGPUBackend.js` 2181–2191). That needs the share's
  meshes and levels in one geometry pool. It is phase 62's fix 5 (§12), larger than 63.2's 1.5 days, and it helps
  both passes.
- **(C) The cheaper hand-off, contained.** A both-pass row's second hand-off uses the same render object as its
  first. The engine's own per-draw hooks (`static-draws` `pollMaterial`/`changedSince`, `ModelShare.beforeDraw`,
  `motion-vectors` `needsRefresh`) can answer from this frame's first call. That is about 785/1,750 of their ~2.5
  ms, so about 1 ms. three's own path (bindings, buffers, `draw`) stays.
Not worth it: skipping render objects with no CPU-known instances (a copy row not listed this frame; it is rare)
saves almost nothing. D1751 stays open.

**63.2 built (2026-12-18): A, by the reviewer's ruling (Q11–Q16); f19a0feea, ba7d70f71.** The second render draws
transparent draws, second-pass draws and box rows' late lists; every other first-pass row (copy sets, instanced
draws tested as spheres) is lifted from three's walk with the registry's (`TwoPassFrame`, the table's
`lateCopies.leftToNextFrame`), its late copies drawn by the next frame's first pass. The kept answer per copy is 0
(seen) or the frame stamp of a hidden test (`occlusion-late.ts`, `occlusion-instances-rule.ts`): the first pass leaves
out only copies the frame before tested hidden; a cut (another camera or projection, a move over 16 m, a turn over 45°)
leaves out none; bounds not wholly on the screen keep no stamp (the first build stamped them, and a turn brought
copies at the edge in a frame late: town-turn 12.5 late copies a frame, now 7.0; fixed before the bench below). The
late test grows each sphere by the eye's travel; shadow cameras unchanged, the lifted rows are shown before the second
render's first draw. The late kernel's count is read back (`occlusion.copies.late`, the capture's `copyRows.late`).
`?lateCopies=same` (on the `--tl-page` list) keeps today's path; `tight` (page only, the bench's) drops the travel's
growth. Unit: the rule's CPU reference (hidden at F, seen at F+1: in no drawn list at F+1, first list at F+2; not
tested or across the edge at F: first at F+1; a cut; a box row's late list; `same`) 2, the kernels' WGSL 1, a two-pass
frame over 50 copy-set rows with a transparent and a role-`none` draw and a nested shadow walk 2.

Bench (this host, export `garner@r4054`/`r4056` from ba7d70f71's build, `top-shaped measure`, low, 1280 × 720, 30 Hz,
headless on the Iris Xe, page `capture=600`; `next`, `same`, `tight`, `next`, `same` in 25 minutes; host load 2.3–5.7,
no other GPU browser, `gpuProcesses` 1, ours; `~/.cache/thirdlight-voxel-bench/p63/late-*.json`):

| town-walk (turn) | default (`next`), 2 runs | `lateCopies=same`, 2 runs | `tight`, 1 run |
|---|---|---|---|
| page own, ms | 19.6 (20.0) | 24.6 (24.9) | 19.8 (19.8) |
| second render own, ms | 1.05 (1.0) | 5.8 (6.1) | 1.05 (1.0) |
| render objects handed a frame: first / second | 965 / 106 (1,058 / 99) | 965 / 876 (1,058 / 952) | same as default |
| drawn by three: first / second | 937 / 42 (1,025 / 46) | 937 / 812 (1,025 / 898) | same as default |
| intervals by refreshes [1, 2, 3, 4+] | [0, 1843, 17, 2], [0, 1829, 23, 1] ([0, 947, 4, 1], [0, 949, 6, 0]) | [0, 1814, 31, 5], [0, 1803, 36, 4] ([0, 934, 14, 1], [0, 949, 11, 1]) | [0, 1841, 17, 1] ([0, 955, 4, 0]) |
| `copies.late` a frame (a minute) | 2.3–2.6, ~4,000–4,600 (6.8–7.2, ~12,300–12,900) | 1.7–2.1 (6.7) | 1.5 (6.9) |

The first render is unchanged (9.1–9.7 ms, 965 handed). `copies.late` counts what the late test would list; under
`next` it is what shows a frame late, but the travel's growth also lists copies that are not seen, so `next` against
`tight` does not measure guard 4 (the counts are within the runs' spread). The bench's "turn" orbits the eye 4.5 m
round the standing character (about 7 m/s), so its late copies are the parallax's, not a turn in place's. No cut on
either route (3–4 a page, at its loads). A strafe (`town-strafe`, new: 10 m/s sideways through the town's props, 14 s,
one run each): page own 23.0 against 32.5 ms (`same`'s run at load 5.6), late copies 6.4 a frame against 3.6.

**The picture check.** `strafe-next/` and `strafe-same/` (3, 5, 7, 9, 11 s into the strafe). Opened: at 5 s both show
the same near prop boxes and a lighter box at a corner, the camera a little further along in the default's; at 7 s the
two are the same picture (the town's houses, props and five characters; only the characters' poses differ); at 9 s
the eye is against a prop's face in both. No prop missing in either: the one-frame pop is not seen in these stills
and stays **unverified** (a still is not timed to the frame a prop is first due; the owner's play is the check).
Left: the second render still hands three 106 objects a frame and draws 42 (64 returned unlisted: draws not lifted).

**63.3 built (2026-12-18; af50d37a8).** The seen test (`three-adapter` `pose-seen.ts`) runs in the frame once the
view's projection and the key light's maps are placed, before any pose: a character's sphere (every mesh of its model,
its own character sphere or its geometry's bind sphere, in its entity's frame, the character margin over it) at its
entity's transform this frame, against the frustum, the key light's moving-caster reach (`ShadowCover.moving`, √2 × the
dynamic map's half side; the static map's larger reach is not used) and every shadowed local light's reach as it stands
now (`AdapterClusters.shadowCasterReach`: point, spot and area lights, rooms not asked). The sphere its last pose left is
tested too: its drawables stay there while skipped, so when that place is drawn it is posed and its drawables move
(no stale pose drawn; no part unlisted, so no batch regroups). Skipped: no `apply` (mixer) and no hierarchy compose
(`RenderGraph.poseAnimated(skip)`); role controllers step every frame. Occlusion is out of the test; a character in view
whose every mesh the last whole-draw answer hid is counted `parts.poseOccluded` (characters drawn alone only: copies on
the palette pool have per-copy answers). Readers of page bones: `renderedNodes` → `AdapterModels.nodePoses` poses a
skipped character from the runtime's newest pose first (`poseNow`); sockets, animation events and transforms are the
simulation's (rig poser, animator, transforms), lights, effects and sounds hang on entity nodes; picking finds only
what the frustum holds (a skipped character is out of it); no page IK exists. Captures and thumbnails draw with the
view's camera, impostor bakes their own scene, probes no characters, so no other view is needed today. Counters
`parts.posed`, `poseSkipped`, `poseOccluded` (diagnostics, `tl_game_observe`, the capture's `parts`). Unit (real skinned
GLB, the realization, the animator players, the render graph; `tests/integration/parts/pose-skip.test.ts`, 5): 69
characters, 20 in view: 27 posed (20 + 5 in the key light's moving reach + 2 in a lamp's), the 42 others no mixer
update, no matrix written, bones unchanged; past the moving reach but inside the static map's: skipped; a character
walking away 12 frames is stale, then on the frame the view turns to it its bones and skinned meshes equal a twin posed
every frame (1e-5); the view turned to where a skipped one was left poses it there; occluded: posed and counted, twin
pose; `nodePoses` on a skipped one: the bone and an object hung on it equal the twin's; `poseSkip=off`: 69 mixers.

**TOP's crowd.** TOP's NPCs each wear their own parts, so every part draw is `no partner` and phase 61's skinned
batching joins none of them; skipping poses is the saving that reaches them (a part draw's own cost stays, §12).

Bench (this host, export `garner@r4058` from af50d37a8's build, `top-shaped measure`, the crowd made 70 characters
(`compose --crowd-count 70`: groups of six by the walk, 30 parts drawn alone `no partner`, the rest on 117 batches),
low, 1280 × 720, 30 Hz cap, headless on the Iris Xe, page `capture=600`; on, off, on, off between 02:49 and 02:58,
host load 2.3–3.2; `~/.cache/thirdlight-voxel-bench/p63/pose-*.json`; skipped and posed read from the counts every
10 s):

| town-walk (turn) | default, 2 runs | `poseSkip=off`, 2 runs |
|---|---|---|
| `animation poses` ms a frame | 1.68, 1.64 (1.09, 1.09) | 1.99, 1.90 (1.93, 1.86) |
| page own ms | 21.15, 21.17 (20.33, 20.53) | 21.42, 21.54 (21.13, 20.84) |
| characters posed / skipped a frame | 54 / 16 (22–28 / 42–48) | 70 / 0 (70 / 0) |
| intervals by refreshes [1, 2, 3, 4+] | [0, 1835, 15, 1], [0, 1827, 19, 2] ([0, 952, 3, 2], [0, 952, 6, 1]) | [0, 1838, 19, 0], [0, 1833, 21, 2] ([0, 951, 5, 0], [0, 949, 6, 0]) |

So about 0.018 ms a character a frame posed here (22 joints); the turn saves 0.8 ms, the walk 0.3 (the walk looks
down the line of the crowd: characters up to 300 m ahead are in the frustum and posed, however small they are or whether their
levels draw them at all, roadmap "noted for after"). The rest of the span (about 0.6 ms with 25 posed) is the posed characters, the role controllers, the instance
sets' focus and the test itself. Render is unchanged (17.2–17.9 ms). TOP's rigs have more bones, so its saving per
skipped character is larger; unverified on Steam-CT (no run there, owner). Not seen in a picture: the change draws
nothing new, and a stale pose cannot be drawn by construction (above); the owner's play is the look.

**63.4 the after (2026-12-18).** Export `garner@r4058` rebuilt from 6ccfb8afb's build (the crowd 70 characters as in
63.3), `top-shaped measure`, low, 1280 × 720, 30 Hz cap, headless Chromium on the Iris Xe, page `capture=600`; routes
`town-walk` (62 s), `town-turn` (32 s), `edge-walk` (152 s) a run. The phase (no flag) against the old behaviour
together (`pacing=median&lateCopies=same&poseSkip=off`), alternated: new, old, new, old between 03:05 and 03:25 (the
same hour); host load 3.0–7.1 (old run 1's town-walk at 7.1, the busiest), no other GPU browser (`gpuProcesses` 1,
ours). This host was busier than in 63.2/63.3 (load 2.3–3.2): the phase's town-walk reads 23.2–23.4 ms here against
21.2 then. Data `~/.cache/thirdlight-voxel-bench/p63/after-{new,old}-{1,2}.json`. The Steam-CT column is the owner's two
default captures of 2026-12-17 (TOP Reborn, 69 characters, phase 62's engine; the last 120 page frames of each minute;
`…/steamct/`, read only): another game and another walk, so it is set beside, not subtracted.

| per frame (two runs each) | Steam-CT before (TOP, 2 captures) | this host, old (all flags) | this host, the phase |
|---|---|---|---|
| town-walk page own ms, mean (p90) | 26.4 (38.1), 29.6 (39.4) | 38.5 (49.6), 32.2 (42.2) | 23.4 (31.4), 23.2 (30.5) |
| town-turn page own ms, mean (p90) | — | 39.4 (48.0), 35.1 (42.0) | 23.5 (33.4), 20.4 (22.9) |
| edge-walk page own ms, mean (p90) | — | 13.4 (18.5), 12.1 (16.3) | 12.2 (16.7), 10.9 (14.2) |
| intervals of 1 / 2 / 3+ refreshes, % (walk) | 12.6 / 81.5 / 5.9; 17.6 / 76.5 / 5.9 | 13.7 / 75.3 / 11.0; 22.0 / 74.8 / 3.2 | 0 / 97.8 / 2.2; 0 / 98.1 / 1.9 |
| the same, turn | — | 18.8 / 72.3 / 8.9; 36.3 / 60.4 / 3.3 | 0 / 97.6 / 2.4; 0 / 99.5 / 0.5 |
| the same, edge-walk | — | 0.6 / 98.9 / 0.5; 0.3 / 99.4 / 0.3 | 0 / 99.6 / 0.4; 0 / 99.9 / 0.1 |
| frames over half a refresh late, a minute (walk; turn; edge) | 7 and 7 of 120 frames (5.8 %) | 198, 64; 167, 71; 8.7, 5.1 | 38, 35; 43, 9; 7.9, 2.4 |
| draw submit ms (with all under it; walk, turn, edge) | 12.6, 14.4 (walk) | 22.4 / 18.9; 22.6 / 19.3; 8.2 / 7.3 | 15.2 / 15.2; 15.6 / 13.8; 7.1 / 6.4 |
| two-pass second render ms (walk, turn, edge) | 3.8, 4.4 | 7.1 / 5.9; 7.4 / 6.2; 1.8 / 1.6 | 1.1 / 1.1; 1.1 / 1.0; 0.9 / 0.8 |
| animation poses ms (walk, turn, edge) | 4.3, 4.6 | 2.0 / 1.9; 1.9 / 1.9; 1.9 / 1.9 | 1.8 / 1.7; 1.2 / 1.1; 2.0 / 1.7 |
| characters posed / skipped (mean over the route) | 69 / 0 | 70 / 0 | walk 54 / 16, turn 26–34 / 36–44, edge 63 / 7 |

How to read it. "Page own" is timed from the animation frame's time, so it holds any wait behind the frame before:
under the old pacing the page draws a refresh after a slow frame, so most frames start behind (old town-walk: 69 %
of frames own over 33.3 ms, the phase's 8 %) and its own and draw submit grow by that contention too, not only by the
second render and the poses. The old column reproduces Steam-CT's pattern on this hardware (one-refresh intervals 14–36
% against Steam-CT's 13–18 %, 40 Hz runs of 2, 1); in the phase there are none on any route. The town's second render
falls 5.9–7.4 → 1.0–1.1 ms, the poses 1.9 → 1.1 ms turning and 1.9 → 1.7–1.8 walking (the walk looks down the crowd's
line, 54 of 70 in the frustum); the edge walk, mostly open land, moves least. Frames three or more refreshes long
(the drops) are 0.5–2.4 % in the phase, 3.2–11 % old. What is left of a town frame here: the first render 10–11 ms
(9–10 of it the ~960 render objects, D1751), levels of detail and culling 3.4–3.8 ms, the dynamic shadow map 2.0–2.3,
the static map drawn again ~50 times a minute at ~12.7 ms (D1704: a quarter of the town-walk's frames over the cap).

**Verdict, in plain words.** On this host, which is Steam-CT's hardware, the phase turns the town from an uneven
30–40 fps (frames alternating 17 and 33 ms with a drop every 10 to 30 frames) into a steady 30 with one late frame in
about fifty; the edge walk, which held 30 before, is a little cheaper. **What the owner should feel on Steam-CT
(an estimate, unverified there; no run on Steam-CT by his word):** the judder goes, because the one-refresh frames
were the pacer's and it no longer draws them (his captures: 13–18 % of frames); the drops get rarer, because the town
frame's work falls by about 4–5 ms there (the second render's 3.8–4.4 ms to about 1, by this host's ratio, and part of
the poses' 4.3–4.6 ms, more when turning than walking down a crowd) from 23–26 ms of work, leaving a margin under
33.3 ms that the captures' p90 of 38–39 did not have. Frames that draw the static shadow map again (D1704) still miss
the cap, so a late frame every couple of seconds in a town remains. A prop that comes out from behind a corner may
appear a frame late (owner decision 5, unverified by eye). **What remains:** D1751, the first render's per-object
share (~960 render objects, 9–10 ms here): fix 5, fewer rows by indirect offsets, its own phase of 5–8 days (Q14);
D1704, the static map's whole redraw at each step across the light: the step design, its own item; and characters'
parts drawn alone (TOP: 103 of 104 part draws `no partner`), which no batching here reaches.

The old estimate's flag `?pacing=median` (and `--tl-page=pacing=median`) is removed after this reading, as Q1 rules;
`lateCopies=same` stays the revert path of owner decision 5, `poseSkip=off` the A/B of decision 3.

**Ruled out before the phase (the owner's captures, 2026-12-17/18).**

- **Occlusion.** Off is worse: page 31–32 ms against 26–30, draws 215–514 against 140–156, "draw submit" the same.
- **Props.** 0.9 ms a frame.
- **Streaming and the stream.** Sunshine about 1.5 % CPU; voxel apply 0.04–0.3 ms; the job queues empty.
- **The GPU.** 3.3 ms a frame and idle the rest: not GPU-bound.
- **The pacer's grid.** Every frame starts on a refresh; the cap keeps two refreshes a frame. (Corrected by the
  review: not ruled out; it is the first suspect, Q1.)

## 12. Left out

- Fix 5 of phase 62: fewer set draws in the main passes (a model's rows and lists merged across sets). Its own later
  item.
- D1704's step design: scrolling the static map at a step (plan-phase-62 §11 "D1704"). Its own later item.
- Skinned parts drawn another way for characters that wear their own parts ("no partner").
- Voxel surfaces' and kit pieces' full refresh every pass (`perf-recommendations.md` row 61).
- Medium and high on target hardware.
