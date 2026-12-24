# Brief: a solid 60 on Low, an even 30 on Medium

The one page a new lead starts from. Keep it current and short: replace what is no longer true, add no diary. Measured
history is in the ledger on the test machine (`~/perf-loop/ledger.md`; read its last two entries only). Updated
2026-12-24.

## Goal (owner, 2026-12-24)

Low holds 60 on the floor GPU (Iris Xe, 720p) through every movement in every area. Medium holds an even 30 where it
cannot hold 60. Phase 65 waits for this.

## State

- Deployed: 73c9df3a4. Low's cap is 60; levels without a cap fall to an even 30; draws with nodes are refreshed only
  when what they read changed (0.7 to 0.9 ms a frame). Top Reborn stores its own Low cap; its session reported it set
  to 60. Not known here: whether it made its new export.
- Low, busy plaza, no profiler: 0 to 7 late frames in 15 to 36 s walks before the frame-rate commit; the same evening's
  later walks had 3 to 37 in 30 s, and 74 to 104 on the 63 s way to the plaza. It varies a lot between walks: compare
  within one walk (`--alt`) or over several.
- **Medium, plaza: an even 30** (9089b6ee6, on main): long frames 77 to 7 per 1,000, 28.7 to 29.9 a second (4 switched
  sessions; interval -109 to -33). The light volume was updated at every refresh, twice a held picture, and its time was
  not counted when the resolution was chosen. Render scale .667 to .640. Other areas, High and fights not measured.
- Medium also lost its main pass after some walking (a lookup buffer over the GPU's limit, D1851): fixed, 2952c8c42.
- Medium's GPU cost, ms standing at scale .85: near surfaces 14, shadows 4.3 or more, antialiasing and upscaling 3.3,
  lighting 3, plants 1.8, reflections 1.7, far 1.5, fog 2.1, water 1.1. About 10 ms a frame lies outside the timed passes.

## What the late frames on Low are (measured 2026-12-24)

- A late frame is about 36 ms against 13 normally. The page's thread is **running** nearly all of it, seldom waiting
  for a core and not blocked.
- Every step takes about 1.6 to 2 times as long at once; no one step explains it. Memory clean-up and shader
  building are the main cause of only a few.
- **The threads that burst** (3 walks, 370 late of 12,857 frames; 100 = one core; normal / late / the 50 ms before):
  voxel workers 11 / 55 / 57, V8's background compiler 13 / 57 / 48, texture transcoders 2 / 42 / 13, simulation
  35 / 43 / 50. Before the first late frame 74 % had a burst, against 20 % of frames on time.
- **Partly the cause**: holding the voxel, transcoder and model workers on one slow core every other 3 s gave 24 late
  of 5,293 frames, against 64 of 5,223 free. It flatters the gain a little (held work may spill into the free spells).
- **Tried, not kept: at most 1 or 2 non-urgent voxel jobs at once.** Short alternation looked good (50 late against 19),
  whole walks showed no gain (plaza 1.21 % free, 2.04 % limited; the way there 1.80 and 1.90 %). The work only spreads
  over more frames: a frame with any voxel job is late 3 % of the time either way, one with none 0.3 to 0.5 %.
- So alternation of a few seconds flatters anything that delays work: judge such a change by whole walks, counting only
  seconds in which the character moved.
- The work: ground cover points 36 %, chunk derive 28 %, sea compose 10 %; up to 5 jobs at once. Whole-texture decodes
  come in packs of 6 to 7 with no limit (streamed ones: 2). About half the compiles are asked for by the voxel workers.
- **The page's own work for new content is not the lever** (2 profiled walks, 1 traced): in late frames the draw takes 21 to
  24 ms against 11, and an even slowdown explains 9 to 10 of the extra 10 to 13. Removing all one-off content work
  would save at most 14 of 126 late frames. Largest pieces, extra ms per late frame: static shadow slices 0.9, voxel
  draws made 0.9, texture streaming 0.6.
- **Tried, not kept: budgets counted from the display's frame time**, slices and draws waiting for room. Late 1.45 %
  before (6 walks), 1.49 % after (9); new batches showed after 32 ms instead of 0.2.
- A late frame is usually two overruns in a row (about 21, then 25 ms of work): most of the "15 to 20 ms outside the
  steps" is waiting for the previous frame. The unnamed 5 ms of a normal frame: 2.3 idle, 1.8 small scripts, 0.5 browser.
- What would help, by a queue model fed with the recorded frames (not tested live): 1 ms less page work in **every**
  frame, 126 late frames to 88; no file bodies read on the page, 104.
- Free walks vary up to tenfold (0.2 to 2.5 % late at the plaza): four against four cannot show a gain under about half.
- The test container has 8 CPUs (4 fast, 4 slow). A 16-thread PC gets 12 voxel workers and 8 transcoders.

## The measure (2026-12-24)

- A closed 101 m loop at the plaza, laps after the world has settled (`session.sh`, `labstat.py`; commands in the tools'
  README). Same build against itself: no false difference. A planted 0.3 ms was found in 2 sessions (13 min).
- For work that is **removed**: the 4 s switch (`--placealt 1`), judged by the median page ms; a third fewer late frames
  needs about 6 sessions. Two builds against each other only show 0.7 ms or more. New content needs whole walks: the loop
  runs over loaded ground.
- Baseline, engine 73c9df3a4, 132 laps: median 12.1 ms, mean 13.7, p95 23.4, late 13.2 per 1,000 frames.
- On main since that baseline (not deployed): the held culling view survives a walk (6a09b3c9e), median -0.47 +- 0.15 ms;
  listings and decal questions are asked only when something changed (83e3e1ab9), whole render frame -0.19 +- 0.13.
- Also on main: the page's worker reads and hashes asset files (e5b44252b): page file work 7.4 to 0.27 ms a second, a file is
  there 37 ms sooner; late frames 16.7 to 13.4 per 1,000, not proven (+- 7.6, 7 walks each way).
- Also on main, not deployed: an effect waits for passes another play is still building (D1850, e6e7f6be6). **Deploy waits**:
  on 2026-12-24 12:12 another project had a live play open (see `~/thirdlight/.live-plays.json`); build before restarting.
- **Before each session look at the test machine's load and temperature with nothing of ours running**: another
  tenant of its computer (not this one: a different machine) can slow it (load 4 when idle; 13.7 to 15.6 ms for old and new builds alike). Wait, or note it.
- The processor sits at 84 to 85 degrees there; sessions differ by up to 1 ms.

## Next, in this order

1. **Less page work in every frame** at the plaza. Map (ms, profiler on, 11.2 a frame): first render 2.8, second 1.3,
   shadows 0.8, draw lists 0.9, occlusion table 0.9, view cull 0.8, poses 0.6 (before the two changes above). Left, all
   small: held static casters walked for the moving-shadow map (at most 0.3), HUD scroll boxes read layout every frame
   (0.14), the hit-target walk (0.1). No use: poses (17 of 24 are skipped already), submits (at most 0.05), shadow
   casters outside the map, culling far draws.
2. Work for new content still on the page: worker messages 18 ms a second, about 3 ms per late pair, not split by kind yet;
   large streamed texture levels copied together (about 6 a walk, 4 ms each). Then whole-texture decodes at most 2 at once
   after the start (6 to 7 now, no limit). Judge by direct page cost and whole walks.
3. Medium: what the 10 ms of GPU time outside the timed passes is; then near surfaces (14 ms) with the same picture.
4. Fights, zone travel, the biggest maps, a truly empty project, Windows, a real 120 Hz display. None measured yet.

## Rules of this work

- Keep a change only if it measurably helps, with 0 console, page and GPU errors, 0 fog warnings, no regression, and a
  picture looked at. Unit tests for every fix; `tools/gate.sh check` before each commit; push; a ledger entry.
- One live walk at a time, with a throwaway character, confirmed deleted. Credentials over SSH stdin only, never printed.
- Never edit the game's folder or an original export: work on a hard-linked copy and replace files, never write into them;
  no `--delete` when laying js over one (the physics files must stay).
- Before deploying, check that no job uses the service. The game needs a new export to get an engine change.
- Tools and how to use them: `~/.cache/thirdlight-perf/low60/README.md`. Results that are only a reading stay in
  its `runs/` and are deleted once written down.
- `compose.mts` and `docs/plan-phase-65.md` are untracked and not this work's: leave them.
