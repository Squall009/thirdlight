# Plan — phase 53: the performance pass

**Status: APPROVED 2026-12-06 by the owner: §6 q1–q5 with their defaults; order 53.0 first (the baseline), then
phases 50, 51 and 52, then the rest of 53 (53.1–53.8 and the close) last, so the pass covers their features
(§6, §7).** Written from a read-only survey of main 7f4c8625 (49g
merged). Nothing here is built. Roadmap item 12, numbered 53 here: "Post-stack performance, then the performance pass
over the whole voxel world from the numbers every phase recorded (it also revisits occlusion culling on WebGPU: D282,
D286), starting from the measured list in `docs/perf-recommendations.md`", with the roadmap's edit-time costs of
props and plants (D860, D857, D858, D797).

## 1. Where this comes from

The survey, with every performance-list row, the cost rows of the audit, a table of the newest number a pass and its
source: `~/.cache/thirdlight-plans-50-53/survey-53-performance.md`. **Read it before building anything.** It ran and
measured nothing: every number below is from a doc or a kept log.

Rules that hold throughout: the floor GPU is the Intel Iris Xe (low at 720p upscaled, capped at 30 Hz, page 1,536 MiB
and GPU 2,560 MiB); medium and high are reported as pass shares and "unverified on target hardware"; measured at the
display cap, never uncapped; performance is recorded, never gating; this host is shared, so a number is a baseline.

## 2. What the survey found

### 2a. The newest numbers at low (town orbit, 49g's close, 2026-12-05)

From `~/.cache/thirdlight-logs/gate-phase-20261205-050956/perf-report.md`: one round, host load 9.

| Measure | Reading | Budget at low |
|---|---|---|
| GPU near | 2.24 ms (5.91 at 49f-c, with the light volume's read) | render 18.33 ms |
| GPU far | 3.46 ms | render 18.33 ms |
| GPU shadows | 0.73 ms | lighting 6.67 ms |
| GPU post | not readable (−1.63 ms) | other 4.00 ms |
| GPU frame | 11.06 ms; 7.6–23.3 ms at one commit (list row 50) | 33.3 ms |
| Page thread | 7.79 ms a frame (draw submit 4.73) | render 8.33 ms |
| Simulation thread | 77.5 ms a frame | scripts 8.33 ms, voxel streaming 6.67 ms |
| Page heap | 609 MiB | 1,536 MiB |
| GPU memory | 958 MiB | 2,560 MiB |

### 2b. Three things the numbers say before any tuning

- **The post stack has never been measured.** Its reading is negative in all twelve kept phase reports, because
  hiding the stack costs more than the stack (D661, open). The phase named for it starts with no number.
- **The simulation thread went from 3.5–5.0 ms a frame (47c, 48) to 105–108 ms (49b, 49f-c) and 77.5 ms (49g), and
  no doc records it.** The spans are `gameplay blocks` (48 ms mean) and `voxel streaming` (17 ms). The page still
  holds 30 Hz. The cause was not traced by the survey.
- **The GPU frame reading is not repeatable** (7.6–23.3 ms at one commit), and no travel run exists after 47b.9. A
  change under about 1–3 ms cannot be judged on this host.

### 2c. The largest recorded costs

1. The simulation thread, as above (logs only; cause unknown).
2. Cover's first draw: a 949 ms frame and two over 100 ms at 150 m/s (D844; phase 50's 50.6 if it runs first).
3. See-through on voxel cells: +3–5 ms `near` at a room camera (D950).
4. The longest simulation frame crossing a town of grids at 150 m/s: 223.9 ms (list row 7).
5. The light volume's per-pixel read: about +2 ms `near` at least, up to +8.8 ms (rows 3, 17); medium and high only
   since 49g.
6. Kit pieces across chunks: about 1.5 ms GPU (row 31).
7. A moving sun redrawing the static shadow map: 1–1.6 ms GPU, at low too (row 18).
8. The depth pyramid on voxel worlds: +0.6–1.2 ms of page time (rows 19, 32); `auto` turns it on wherever a far
   field draws, so every number above includes it.
9. Play's counts settling at 25–36 s, up from 9–16 s (row 52); grids filling in 10.4–13.8 s against 8.5 s (row 9).
10. Edit time: 311 s of plant tiles before D857's fix (D860), 12 s for a first material change, 5.2 s for a first
    1 km² forest, +8 ms a command (D797). Memory: up to 300–500 MiB of CPU copies in the editor (row 36); the far
    field at 473.7 against 384 MiB (D871).

## 3. Format entries

**None required.** Two optional ones, built only on the owner's word: a tile's material list file (so a material
change remakes only the tiles that hold it), and a draw-only derive for mip nodes.

## 4. Items (the contract)

Every item records a before and an after at the cap with the same bench, in rounds with their spread; its unit tests
assert counts, bytes or ratios, never wall-clock time.

| Item | Builds | Proven by |
|---|---|---|
| 53.0 | **Measure first.** three.js check (assess only); `df`; the slow list once. The simulation's 77 ms traced to its cause (a fix inside this item if small, else its own item with the owner told). The post pass made readable (D661: measured without the hide costing more than the stack). The report run in rounds with the spread shown. A travel run and a Play start recorded as the before. A fresh memory table by entry (the last is 2026-11-20). | the cause named with its evidence; the post stack's first real number; the before table in §9 |
| 53.1 | **The post stack at low.** From 53.0's number: the temporal upscale's resolve, the motion-vector target, the exposure meter, the fog's depth copy; each kept, cheapened or dropped at low by its measured share. | the per-pass shares before and after; pictures against the previous pack (no look change unless the page says so) |
| 53.2 | **See-through on voxel cells** (D950). Bisected to the term that costs, then a tile mask so pixels away from the cut pay nothing. | unit: tiles marked against a made cut (counts); the room camera's `near` before and after; pictures E22–E26 |
| 53.3 | **The lighting read.** The light volume's per-pixel read at half rate at medium (q2); at low, the static shadow map redrawn only when the sun has moved a step (q5). | unit: reads a frame and shadow redraws against sun steps (counts); pass shares recorded, "unverified on target hardware"; a fast day's pictures |
| 53.4 | **Streaming and settle.** Swap batching, grids stepped by rings, the walk graph's and the streamer's slices against the 223.9 ms frame; D844 here if phase 50 has not taken it. | unit: work a step within its slice (counts); the travel run's longest frame, frames over 100 ms and settle, before and after |
| 53.5 | **Occlusion culling revisited** (D282, D286). A whole-frame A/B of the depth pyramid on voxel worlds at the orbit, street and room cameras; then its upkeep cut, or `auto` turned off for voxel worlds (q1). | the A/B table; unit: with `auto` off no pyramid pass is built (counts) |
| 53.6 | **Memory.** The editor's CPU copies (row 36); the far brick pool shrunk after a map jump and its overshoot shown in the memory table (D871, q4). | unit: bytes held after a release (counts); the memory table before and after |
| 53.7 | **Edit-time costs** (the roadmap's list). D797's read of every scene on each command; a cache of plant tile lists between steps; a material change remaking only the tiles that hold it (D857's rest); plant tiles made after the command answers, joined to its undo step (D860, q3); the overlay rebuilt whole when asked (D858). | unit over HTTP against a real backend: tiles made a command (counts), the undo step whole after the follow-up; the town's command times recorded |
| 53.8 | **Play start.** The counts' settle (row 52) and the first round's draw submit, on what 49h left of the texture path. | the Play start bench before and after; the ready flag's unit tests still green |
| 53 close | Review by a fresh agent, fixes, the phase run, the read, the acceptance page with the before/after table; merged on the owner's word. | as every close |

## 5. How this phase is run

As 49g and 49h (`docs/briefs/voxel-agent-brief.md`, a "53" section). Foundations named first (design page §6): the
profiler and its pass list, the budget table, the frame arbiter; no item adds a measure of its own beside them. One
bench at a time on this host, in a memory-capped scope. A result that is inside the spread is reported as "no change
measured", never as a gain. What cannot be decided here is listed for the owner's hardware: medium and high frame
times (every light-volume cost), low with real 4096² sets and forests, any GPU change under 1–3 ms, anything in
motion (upscale ghosting, a lower-rate light read under a moving camera, shadow stepping), the minute-long start on
the owner's RTX 5090, and behaviour near 4 GB on an 8 GB machine.

**Estimate** (agent time, unmeasured): 95–140 h. 53.0 10–14, 53.1 8–12, 53.2 6–10, 53.3 12–18, 53.4 16–24, 53.5
10–16, 53.6 6–10, 53.7 14–20, 53.8 6–10, close 6–8. It splits cleanly into 53-a (53.0–53.3: measuring and the GPU
frame), 53-b (53.4–53.6: streaming, culling, memory) and 53-c (53.7, 53.8: the editor and Play start).

## 6. Questions for the owner (each with the default that stands if unanswered)

1. **Occlusion `auto` on voxel worlds.** Default: kept only if the whole-frame A/B is no worse at the orbit, street
   and room cameras; otherwise `auto` culls nothing there and D286 is not built.
2. **The light read at medium and high.** Default: half rate at medium, full at high, low untouched; accepted from
   pictures and pass shares.
3. **D860.** Default: plant tiles may be made after the command answers, as follow-ups joined to its undo step.
4. **D871.** Default: the far GPU budget stays soft; the brick pool shrinks after a map jump and any overshoot shows
   in the memory table.
5. **A moving sun at low.** Default: the static shadow map redrawn every 0.25° of sun, as a tier setting; the owner
   looks at a fast day.

One more, about order rather than this plan: **53.0 could run now, before phase 50.** The simulation thread's 77 ms
and the unread post stack are facts every later phase measures against, and 53.0 changes no look. Default: 53.0 runs
as a short item right after 49h, and the rest of 53 keeps its place.

**Answers (owner, 2026-12-06):** "the defaults are accepted" for q1–q5. Order: 53.0 first, as the baseline; then 50
(vegetation), 51 (fog), 52 (draw rings and LODs); the rest of 53 last, so the performance pass covers those new
features. Plans 50, 51 and 52 are not approved by this.

## 7. Decision log

- 2026-12-05: plan proposed from the survey; no owner decision yet.
- 2026-12-05 (owner): "I think 53 first is fine but we need to finish the current phase first." 53 starts after
  49h closes, before 50. Read as 53.0 (the measuring item) first; whether all of 53 goes before 50 is to be
  confirmed. The plan itself is still not approved.
- 2026-12-06 (owner): plan APPROVED; q1–q5 defaults accepted. 53.0 runs now on branch `phase-53-0` (from main
  af0d04ef, 49h merged) as the baseline phases 50–52 and the rest of 53 measure against; 53.1–53.8 and the close
  run after phase 52. 53.0 has no format entry: anything stored, shipped or validated is an owner stop. D-rows from
  D1100 (block D1100–D1149).
- 2026-12-06 (53.0 part A; default chosen, owner to confirm): the simulation thread's fix landed inside 53.0 as a
  small one (no format, nothing a game sees: the same fall points in the same order, and the ambient sweep skipped
  only when no liquid names a sound, where nothing could sound). Its before and after are one run each in the same
  hour (the two measured attempts the hunt allows), not A B A B; the difference is about fourteen times the frame,
  far outside any spread this host has shown.
- 2026-12-06 (53.0 part B; default chosen, owner to confirm): the `post` category is "the stack less its present":
  hidden, the frame draws the stack's own scene pass and one quad onto the canvas, so the scene pass (and its motion
  target), the depth pyramid and the present stay out of the number. The motion target's own share is left to 53.1
  (it needs a scene pass without it: every scene program built again each way). The headroom report reads every
  round; the phase run stays at one round (`tools/gate.sh`), lead to decide on `--rounds 3`.
- 2026-12-06 (53.0 part C; default chosen by the lead, owner to confirm): the phase run's performance step runs the
  headroom bench with `--rounds 3` (`tools/gate.sh`), one page and one file with three rounds, so the report gives
  each reading as a median with its range; it adds about 7 minutes to a phase run. Medium and high headroom runs
  take a 7 G and a 9 G scope (6 G and 7 G were killed).

## 8. Progress

| Item | Status |
|---|---|
| 53.0 | DONE 2026-12-06: simulation 77 → 6.3 ms a frame (fluid fall sweeps, 7d7ad3e3); post readable, 0.99 ms at low (D661 fixed); before table by tier, memory by entry, 150 m/s, Play start, 49h's costs; slow list green; three 0.187.0 newest; phase run 3 rounds; review 0 MUST, fixes f1e06dea; check GREEN 363 s. §9 |
| 53.1 | not started |
| 53.2 | not started |
| 53.3 | not started |
| 53.4 | not started |
| 53.5 | not started |
| 53.6 | not started |
| 53.7 | not started |
| 53.8 | not started |
| 53 close | not started |

## 9. Results

### 53.0

Work folder `~/.cache/thirdlight-phase53/work/53.0-a/` (logs, the runs' JSON, `progress.txt`).

#### Slow list

`tests/slow-unit-files.json` (29 files) run once in two parts, each in a 10 G scope, 6 workers, `TL_UNIT_SET=slow`:
part 1 (far-world, stream-levels, derived, voxel-fluid-formats, stream-speed, collision: 6 files, 77 tests) GREEN
195 s; part 2 (the other 23 files, 244 tests) GREEN 149 s. Whole list 29 files, 321 tests, green, 344 s. No red.

#### Simulation thread

**The cause.** The fluid effects' two fall sweeps, added in 49b (2000deb5, the mist; 18edafcc, the ambient water
sound), run every simulation step inside `gameplay blocks` (`packages/runtime/src/runtime.ts:1378` →
`voxel-worlds.ts` `afterPhysics` → `fluid-effects.ts:174` and `fluid-ambience.ts:166` → `fallsIn` →
`packages/voxel/src/water/flow.ts:308` `fallPointsIn`). Each reads one row of a box round the camera a step, liquid or
not: the mist a 48 × 48 m box (97 × 97 cells a row), the sound a 64 × 64 m box (129 × 129) plus its surface columns.
`fallPointsIn` read each cell's liquid top once per side, four times, through the resident cells' lookup: about
108,000 cell reads a step (37,636 mist, 66,564 + 4,225 sound). The town holds no liquid, and no liquid in the build
names a sound, so all of it found nothing. 47c and 48 had neither sweep (3.46 and 5.02 ms a frame); every phase run
since 49b carries it (107.9 at 49b, 105.1 at 49f-c, 77.5 at 49g, 81.4 at 49h-b). It is a cost every game with a voxel
world and a camera paid, not the bench's orbit (the orbit's own script is `scripts` 0.1–0.4 ms).

**Evidence** (headroom, low, WebGPU, 1280 × 720, its 30 Hz cap, one round, `--copies none --scales none`, staging's
8 km town, a 6 G scope; the `profile at no load` window, 120 frames):

| Run | Simulation ms a frame (busy) | scripts / gameplay blocks | voxelStream / voxel streaming self | walk graph stitched | Job workers | Page | Ballast held | Host load |
|---|---|---|---|---|---|---|---|---|
| 49h-b phase run (`gate-phase-20261206-143200`) | 81.4 (0.90) | 55.6 / 50.2 | 24.5 / 17.1 | 5.5 | 50.4 | 7.63 | 11 | 9 |
| 1: temporary spans (not committed) | 87.1 (0.90) | 0.3 / — (moved to the spans below) | 7.6 / — | 5.6 | 55.0 | 7.12 | 10 | 4.9 |
| 2: the fix (7d7ad3e3) | **6.30 (0.19)** | 2.07 / 1.98 | 3.76 / 3.73 | under 0.02 | 10.1 | 6.98 | 22 | 5.8 |

Run 1 wrapped the step's parts in spans of their own (category `other`): `ambience` 17.4 ms a frame, `mist and
splashes` 9.6, the streamer's `update` 14.0; `water step`, the blocks' own before and after, the feeds, the settle, the
ring and the waits each under 0.04. The kept spans under-read: the profiler keeps 128 spans a frame and the outer
ones end last, so a busy frame drops them (the category rows count every span: `other` read 79.2 ms). The scripts
category fell from 55.6 to 0.3 ms with only those spans moved out of it, which places the 50 ms in the sweeps.

**The fix** (7d7ad3e3; unit tests count reads: `packages/voxel/src/water/fall-points.test.ts`, a dry 20 × 5 × 20 box
read 2,000 times, 8,000 before; `fluid-ambience.test.ts`, no row swept in 100 steps when no liquid names a sound):
`fallPointsIn` reads each cell's top once for all four sides (the same points in the same order: lips still grouped
by side, then row, then along the lip); the ambient sound sweeps nothing when no liquid of the build names a sound
(`anySound`; nothing could sound). After it the sweeps read 9,409 cells a step on the town (the mist), 16,641 more
where a liquid names a sound.

**Streaming fell too.** `voxel streaming` 17.1 → 3.7 ms, `walk graph stitched` 5.5 → under 0.02, the job workers
55 → 10 ms, with no change to streaming: read as the saturated worker (busy 0.90, steps behind the page) keeping the
world still filling and stitching when the profile was taken. Not traced further (inferred from these two runs).
The page held 30 Hz in both (0/89 missed after, 2/89 before); the ballast the frame holds doubled (10 → 22): the
worker's load had been taking GPU-side room through the job workers. One run each, same hour; not A B A B (§7).

What remains is in roadmap's noted list: the sweeps still read every cell of their row away from water.

#### Post stack (D661)

Work folder `~/.cache/thirdlight-phase53/work/53.0-b/` (the runs' JSON and logs, `rounds.json`, `perf-report.md`,
`progress.txt`).

**Why it read negative.** The old hide drew the scene into a half-float target of its own with the renderer's plain
`render` and copied it to the canvas through a quad. That frame did work the stack does not: the copy went through
the renderer's output pass (tone mapping and sRGB on the canvas take three's frame-buffer target at the display's
size, then a second quad), and the scene was drawn outside the stack's scene pass (another render context, so other
programs, and none of the stack's two-pass split). It also left out the motion target. So the hide's frame was not
"the frame less the stack", and on the town at low it cost more than the stack (−1.6 … −6 ms in every kept report).

**The hide now** (52c57d1d; `environment-nodes.ts` `renderPlain`, `environment.ts` `render(camera, withoutStack)`,
`gpu-headroom.ts`): the frame draws the stack's own scene pass (its target, size, samples, outputs with the motion
target, the colour background's clear and the depth pyramid's two-pass split: no scene program is built again), then
one quad onto the canvas that reads its colour and tone maps it, as the stack's own last quad reads its picture. A
pipeline of its own, made at the first hidden frame, so the stack's pipeline is never touched; none of the stack's
per-frame callbacks (the temporal upscale's jitter and motion camera); no exposure-meter read. The hide draws nothing
of its own: the old target, copy and blit are gone, and `GpuLoad` only holds the flag. The category is present only
while frames draw through a stack (`drawsStack`). Proven by counts (`post-hide.test.ts`: the hidden frame is one
quad whose program reads exactly one drawing node, the stack's scene pass, where the stack's reads the scene pass,
the render-scale copy and the upscale's resolve; `environment-nodes.test.ts`: hidden frames draw the plain frame,
never the stack or the meter, and nothing is rebuilt; `gpu-headroom.test.ts`: the hide alone draws nothing). No
shipped frame changes: the plain pipeline does not exist until a measurement hides the stack.

**What `post` measures now**: the stack less the present every frame needs. At low on the town (`passes` render,
output, taau): the render-scale copy with tone mapping (and a colour or image sky laid under it, where the look
has one), the temporal upscale's resolve and its history copy at the display's size, and the exposure meter's read
where a camera adapts. Not in it: the scene pass
itself and what it writes (the motion target's extra output is part of every scene draw), the depth pyramid (drawn
in both frames), and one display-size quad (the present). At medium and high bloom, contact shadows, the
reflections and the rest of the plan join the stack and so the category.

**Readings** (headroom, low, WebGPU, 1280 × 720, its 30 Hz cap, `--copies none --scales none`, staging's 8 km town,
a 6 G scope, alone, host load 2.3–2.9; four one-round calls of the bench, each its own page load, one round at a
time to stay inside a 540 s call (a round takes about 3.5 min; three in one call do not fit), merged for the
report; `rounds.json`):

| Round | post ms (its repeats' spread) | near | far | shadows | fluids | GPU frame | resolution | ballast held |
|---|---|---|---|---|---|---|---|---|
| 1 | **0.99** (0.40) | 3.96 | 3.58 | 1.29 | below (0.24) | 10.50 | 0.47 | 52 |
| 2 | **1.22** (0.55) | 3.58 | 3.82 | 1.74 | below (0.46) | 10.81 | 0.46 | 7 |
| 3 | no GPU reading (D923's kind: windows from 512 ballast copies on held no frames) | | | | | | | 6 |
| 4 | **0.80** (0.35) | 3.89 | 3.80 | 1.53 | below (0.00) | 11.82 | 0.20 | 52 |
| Median (3 rounds) | **0.99 (0.80–1.22)** | 3.89 | 3.80 | 1.53 | below | 10.81 (10.50–11.82) | 0.46 | |

The post stack's first reading on the voxel town: **about 1 ms of GPU a frame at low** (3 % of the 33.3 ms frame,
a quarter of the `other` row's 4.00 ms), above the resolution in every round. The readable categories sum to
10.21 ms against the frame's 10.81 ms: about 0.6 ms of the frame is in no category (the scene pass's base: sky,
clear, what no hide owns; the present). The hide is the first attempt; it read positive, so no second was made.

**The report in rounds** (`tools/perf-report.mjs`, its test extended): every category and the GPU frame as the
median over the rounds with their lowest and highest (one round: its repeats' spread), the readable categories' sum
beside the frame, the control's resolution, and the rounds run against the rounds that gave a reading (a round with
no frame past the cap is not read as zeros). Frame rate and frame times stay the first round's. Reports kept before
this read as before.


#### The before table

What phases 50–52 and 53.1–53.8 measure against. Built at 52c57d1d (the post hide) and 7d7ad3e3 (the simulation's
fix); low's rounds are part B's (52c57d1d, 19:39–19:53 UTC), the rest at abb9aea2 (no code change between), 2026-12-06
20:03–20:44 UTC, uptime 15.7 d, 1-minute load 3.6–9.0 at the runs' starts (`*.uptime` beside each raw file). WebGPU,
1280 × 720, staging's 8 km town orbit (`run.mjs headroom --copies none --scales none`); low at its 30 Hz cap, medium
and high at 60 Hz; each run alone in its own capped scope (low 6 G; **medium needs 7 G and high 9 G**: at 6 G and 7 G
the scope killed them about a minute in). Rounds are one-round calls merged for `tools/perf-report.mjs` (a round
takes about 3.5 min). Work folder `~/.cache/thirdlight-phase53/work/53.0-c/` (`m3–m5`, `h2–h4`, `t-*`, `G1`, `G2`,
`ps-town.json`, the merged `{medium,high}-rounds.json` and their `perf-report-*.md`, `progress.txt`). Medium and
high frame times are **unverified on target hardware**: what they give is shares and scaling against low. Older
numbers are the survey's (§1 of `survey-53-performance.md`), one round each, a different hour: beside, never a
difference.

**GPU by tier** (median of 3 rounds, lowest–highest; scaling = this tier ÷ low; share = of the tier's frame at its
cap, 33.3 or 16.7 ms):

| ms | low (3 rounds) | share | medium (3) | × low | share | high (3) | × low | share | older (low: 49g 146476af; medium: 49g.0) |
|---|---|---|---|---|---|---|---|---|---|
| near | 3.89 (3.58–3.96) | 12 % | 8.34 (6.02–8.65) | 2.1 | 50 % | 16.90 (15.23–17.01) | 4.3 | 101 % | 2.24; medium below resolution |
| far | 3.80 (3.58–3.82) | 11 % | 4.54 (4.18–4.77) | 1.2 | 27 % | 8.94 (8.74–9.10) | 2.4 | 54 % | 3.46; 0.90 |
| shadows | 1.53 (1.29–1.74) | 5 % | 1.27 (1.22–1.32) | 0.8 | 8 % | 2.15 (1.51–2.55) | 1.4 | 13 % | 0.73; 0.59 |
| lighting | absent (direct only) | — | 2.87 (2.47–3.18) | — | 17 % | 3.44 (3.20–3.72) | — | 21 % | absent; 1.85 |
| post | 0.99 (0.80–1.22) | 3 % | 0.98 (0.83–1.11) | 1.0 | 6 % | not readable (−0.12; −0.24–0.27) | — | — | never read |
| fluids; effects | below resolution; absent | | below; absent | | | below; absent | | | below; absent |
| GPU frame (intercept) | 10.81 (10.50–11.82) | 32 % | 15.94 (15.54–16.87) | 1.5 | 96 % | 31.23 (29.92–40.63) | 2.9 | 187 % | 11.06; 31.09 |
| categories' sum | 10.21 | | 18.00 | | | 31.43 | | | |
| resolution | 0.46 (0.20–0.47) | | 0.33 (0.19–0.43) | | | 0.96 (0.28–1.22) | | | — |
| missed at no load | 1–3 of 89 | | 37–47 of 119–148 | | | 41–43 of 96–101; 18 of 20 | | | 4 of 89; 40 of 154 |

Medium and high do not hold 60 Hz on this host at no load (ballast held −1 in every round), so their categories
are read past the cap at a lower clock. High's post reads nothing past its resolution in all three rounds (bloom,
contact shadows and reflections sit in the stack there): not resolved, not looked into. h4's ballast line sloped
below zero (−0.08 ms a copy), so its 40.63 ms frame is the high end only; its far selection was smaller (2,428 nodes
against 4,392: the fill had not reached it), as was medium's first round (1,445 against 2,594).

**Threads** (the profile at no load, 120 frames, ms a frame; median, lowest–highest; low over all four of part B's
rounds):

| ms a frame | low | medium | high | older (low, 49g; part A's fix) |
|---|---|---|---|---|
| page | 8.39 (8.05–8.66), busy 0.25 | 12.61 (12.46–15.34) | 16.15 (15.12–29.45) | 7.79 |
| page render / draw submit | 7.11 / 5.77 (5.68–5.85) | 9.22 / 6.88 (6.25–7.13) | 11.78 / 7.81 (6.70–7.96) | 6.30 / 4.73 |
| simulation | 9.32 (6.35–10.40), busy 0.19–0.31 | 23.46 (21.25–65.13) | 98.53 (94.88–102.20), busy 0.41–0.78 | 77.5; 6.30 |
| gameplay blocks | 2.14 (2.07–2.21) | 2.66 (2.38–3.23) | 3.77 (3.45–3.81) | 48.3; 1.98 |
| voxel streaming (self); walk graph stitched | 5.72 (3.57–6.24); 0–1.17 | 13.67 (12.55–25.00); 4.1–5.9 | 55.40 (45.57–58.17); 3.8–4.6 | 17.1; 3.73 |
| job workers | 24.2 (6.5–25.2) | 59.9 (58.3–188.5) | 102.7 (102.4–162.9) | 11.5; 10.1 |

The simulation thread at high is a frame and more again (98.5 ms), all of it the streamer (`voxelStream` 84–90 ms,
its own `voxel streaming` span 46–58 ms) with the workers saturated: the far selection at high (4,392 nodes, 72,725
bricks) is four times low's. Not traced (noted for after: 53.4's).

**Memory by entry at low** (`--rounds 0 --memory-tally`, the page's memory report `counters.memory`,
`page-memory.ts`, every entry of `MEMORY_BUDGET_BY_TIER`; one reading after the fill, `t-low.json`; MiB):

| Entry | side | measured | budget | use | 46e.19 (2026-11-20) |
|---|---|---|---|---|---|
| voxelStream | page | 87.1 | 768 | 11 % | 98.6–144.7 |
| regionStitch | page | 2.1 | 8 | 27 % | 2.0–4.3 |
| walkGraph | page | 5.4 | 16 | 33 % | 5.1–10.0 |
| physics; farSelection; sceneObjects | page | no count on the page | 512; 48; 32 | — | — |
| voxelCover | page | 0 (no cover on the town) | 32 | 0 | — |
| farGpu | gpu | 90.6 (95,036,082 B) | 384 | 24 % | 76.9–92.2 |
| textures | gpu | 128.1 | 512 | 25 % | — |
| voxelMaterials | gpu | 32.0 | 1,024 | 3 % | (new in 49h) |
| sunField | gpu | 40.0 | 64 | 63 % | 40.0 |
| voxelWalk | gpu | 0 (no light volume at low) | 16 | 0 | 8.1 (volume on then) |
| lightVolume; surfaceCache; probes; sceneColour | gpu | no count (none at low) | 36; 32; 128; 0 | — | 34.8–35.0 (volume on then) |
| fluidRipples | gpu | 0 | 0.3 | 0 | — |
| undo | backend | not on the page | 64 | — | — |
| rows that count: page; GPU | | 94.6; 290.7 | 1,416; 2,196 | | |
| page heap; GPU process (target 1,536; 2,560) | | 636; 1,077 (part B's rounds 603–624; 1,024–1,088) | | 41 %; 42 % | 609; 958 (49g) |

At medium and high (one tally each, the rows the tiers add): voxelStream 135.4 / 231.8 of 768 / 1,024; **farGpu
195.6 of 384 at medium and 377.9 of 384 at high** (4,392 nodes); lightVolume 34.8 of 36 / 46.8 of 48; voxelWalk 4.1
/ 8.1 of 16; page heap and GPU process 719 / 1,624 MiB (medium; rounds 670–776 / 1,277–1,587) and 1,035 / 2,201 MiB
(high; rounds 809–1,056 / 1,731–2,002), renderers' resident set 2,796 and 3,587 MiB (low 2,521). Medium and high
have no hardware target of their own in the table.

**150 m/s travel** (`run.mjs coverage --export --keep-export --quality low`, then staging stopped, `coverage --dir
<export> --quality low --speed 150`, two flights of the same export, the export deleted after: 47a.13's route and
commands; plain run only, no cover or grids):

| | G1 | G2 | 47a.13 (6c1dec96, 2026-11-24) | 46e.19 |
|---|---|---|---|---|
| longest page frame; frames over 100 ms | 109.8; 1 | 92.6; 0 | 59.1; 0 | 48.6, 57.9; 0 |
| longest simulation frame (its top span) | 53.1 (voxel streaming 38.9) | 69.4 (voxel streaming 53.6) | — | — |
| missed a minute; flight p95 | **57.6**; 39.8 ms | **59.5**; 39.5 ms | 13.7 | 16.5, 11.0 |
| ground; full detail; nothing pending after the stop (s) | 0.03; 6.97; 11.91 | 0.02; 6.27; 12.17 | 0.03; 4.87; 9.27 | 0.03; 4.21–4.37; 8.45–8.59 |
| falls (of 34 drops); holes | through 0; 0 of 1,970 | through 0, one `lower`; 1 of 1,969 (one frame at 4,436 m) | through 0; 0 | through 0; 0 |

Ground and fall-throughs are as before. Missed frames a minute are about four times 47a.13's, and full detail and
nothing pending 1.4–2.9 s later: a different hour and twelve days of phases (47b–49h), so this is the before, not a
regression measured; where it went is 53.4's to read.

**Play start** (`run.mjs play-start --plays 3 --quality low`, the town warm, one page, `ps-town.json`; ms from the
press; cold first play not run: it needs the town's texture caches moved aside and back):

| | plays 1, 2, 3 | 49f.5 "Measured after", town warm (5 plays) |
|---|---|---|
| start answer | 370, 66, 70 | 78–1,486 |
| first frame | 1,569, 1,007, 549 | 487–2,396 |
| first near chunk in view | 2,394, 1,562, 1,034 | 1,434–3,662 |
| first far node in view | 2,639, 1,945, 1,425 | 1,944–4,077 |
| near and far counts still 3 s | **23,773, 22,238, 21,836** | 25,519–35,931 |

**The bench sets no tier**: `play-start --quality` only names one in its result; the page draws at the project's
quality, which the headroom bench sets and leaves. The first play-start run followed the high tally and so ran at
high (`ps-town-HIGH-by-mistake.json`: first near chunk 1.4–2.2 s, counts not still in 120 s); the run above
followed a low headroom run (`t-low2.json`), which left staging at low.

**49h's costs:**

- **The slot pool's near pass** (perf row 56): no run-time switch takes the pool's reads out. `limitedGrad`
  (`voxel-surface-sets.ts`) is always in the surface programs; `?surfaceRead` is the light volume's read, not the
  pool's; nothing draws means only. So `near` above (3.89 ms at low) includes the pool, unsplit. To split it a page
  flag would have to build the surface programs with plain `grad` reads (no widening), and one with the mean read
  only where no slot is held, as row 56 says; not built (53.0 measures only).
- **The far glow** (row 57): at low every reading of this item (part B's four rounds, `t-low`, `t-low2`) drew the
  same selection as row 57 (1,037 nodes, 17,953 bricks) and **95,036,082 far GPU bytes: row 57's 95.0 MB exactly**;
  `far` 3.80 ms (3.58–3.82, 3 rounds) against 3.42 at 49h.8 (a different hour, inside this host's run-to-run moves).
- **The pool's bytes per tier** (`fill.materialPool`, the device's tally): the same at all three, 256 slots of
  1,024² (the cap of 256; the town's sets are 1,024² files), 18 textures resident (6 sets × 3 maps), arrays of 8
  layers × 11 levels, **33,555,072 B (32.0 MiB)**, against the `voxelMaterials` entry's 1,024 MiB at low and medium
  and 2,048 MiB at high (3 % and 1.6 %). 49h-a's whole arrays were 25,166,304 B at every tier.

#### Close

three.js: npm's newest is 0.187.0, the version pinned; nothing to assess, no update. `df`: 17 G free (74 %) at the
start. Review by a fresh agent of `2eed18ce..HEAD` (packages and tools): no MUST. SHOULD, fixed in f1e06dea: the
report's sum counted a negative reading (now left out, tested); the post hide's comments and the design page now say
the hidden scene pass also skips the lit materials' reads of the screen stages (AO, contact shadows, reflections:
medium and high only, so at those tiers `post` includes those reads) and an image background's pass; a history
sentence left a source comment. Not done (noted): a test of the hidden frame over a colour or image background;
`anySound`'s wiring is proven by the code read (`sounds` is built once a Play), not by a test. NOTE: the first real
frame after a measurement's hide reprojects the temporal history from before it (measurement runs only). Check at
f1e06dea GREEN 363 s (four checks in 53.0).
