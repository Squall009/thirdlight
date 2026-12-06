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

## 8. Progress

| Item | Status |
|---|---|
| 53.0 | not started |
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

Nothing yet.
