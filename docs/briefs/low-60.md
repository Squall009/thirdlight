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
- Medium, plaza: 27.6 a second held at 30; 114 of 828 frames late, 3 of them by the page's own work. The GPU took
  28 of 33 ms.

## What the late frames on Low are (measured 2026-12-24)

- A late frame is about 36 ms against 13 normally. The page's thread is **running** nearly all of it, seldom waiting
  for a core and not blocked.
- Every step takes about 1.6 to 2 times as long at once; no one step explains it. Memory clean-up and shader
  building are the main cause of only a few.
- During late frames **the game's own other threads are about twice as busy** (fast cores 62-83 % against 43-55 %,
  slow cores 52-65 % against 25-30 %). Other programs on that computer are not: ruled out.
- The page core's clock is about 20 % lower in them (3.2 against 4.1 GHz). Cause or effect is not known.
- Frames on the slow cores were late 9 to 10 % of the time, on fast ones 0.3 to 1.5 %. Few frames land there, and
  holding the page to fast cores did not remove the late frames.
- Not explained: 15 to 20 ms of a late frame lies outside every named step (2 ms in a normal one).

## Next, in this order

1. **Name the threads that burst.** Per-thread CPU time beside a walk (voxel workers, simulation, texture decoding,
   the GPU process, shader compiling), lined up with the late frames, and what work they were given.
2. **Spread or lower that work** while the page is busy (fewer at once, smaller pieces, lower priority), and measure
   by alternation within a walk.
3. Name the 15 to 20 ms outside the steps.
4. Medium: more spare GPU time when the resolution is chosen; then the cost of each effect, one at a time.
5. The average on Low (page ms at the plaza with a profiler): drawing about 6, view culling 3, poses and matrices 1.4.
6. Fights, zone travel, the biggest maps, a truly empty project, Windows, a real 120 Hz display. None measured yet.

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
