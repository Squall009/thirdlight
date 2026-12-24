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
- New content is a shared cause: 58 % of late frames had some on the page, against 21 % of all.
- A late frame is usually two overruns in a row (about 21, then 25 ms of work): most of the "15 to 20 ms outside the
  steps" is waiting for the previous frame. About 5 ms a frame is still unnamed.
- The test container has 8 CPUs (4 fast, 4 slow). A 16-thread PC gets 12 voxel workers and 8 transcoders.

## Next, in this order

1. **The page's own work for new content**: what it is in the late frames that had it, and make it smaller or spread it.
2. Whole-texture decodes at most 2 at once after the start (6 to 7 now, no limit). Judge it by whole walks.
3. Name the 5 ms outside the steps (mostly between the fog window's fill and the scene requests).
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
