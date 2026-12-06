# 49g — lighting, from the diagnosis

Plan `docs/plan-phase-49g.md` (§4 items, §7 decisions and the independent review, §9 results), approved 2026-12-04
with every default of §6 and your note on loading screens (49g.4b). The merge into main and the deploy follow this
close on your word in the phase prompt; the defaults below stand until you answer otherwise, and an answer changes
them in a later item.

## What changed
- **Low is direct light and shadows only** (G26, option B): no light volume at low; sun, lamps and their shadows lit per pixel as before; under a roof the flat ambient is taken at `indoorShare` 0.2 (the sun field's cover). No blotches and no settle at low (L2, L4, L6); low's GPU frame 18.96 → 11.06 ms (lighting 5.58 ms → none). A quality level may choose with `voxelLight: volume | off` (L1, the Quality panel's "Light volume / Direct only").
- **The volume fixed where it stays (medium, high)**: a wide update and a pacing that models its floor (49g.1); the sun patch aimed at by an extra ray (49g.2); a filter that holds until the noise is down and stops at walls, coarse levels filtered (49g.3); restarts blend, a look switch scales the old light at once, a start lights the eye's bricks first (49g.4). Seen at low with the volume on in the new pictures L42–L46, E27: the room's wall blobs fainter, the floor patches softer (L43 against L02).
- **Ready waits for the world and its light** (your note): `ctx.scenes.ready` (and a `waitReady` load, a loading screen bound to `$flow.scenes`) comes only once every chunk within 16 m of the focus is drawn by the page and the light within 8 m has settled (no volume: nothing to wait for); it holds once a load (never flashes off while a player digs). Room at Play: ready at 2.8 s with 8 chunks → 8.2–8.9 s with 212 chunks drawn and the room lit. Play's first scene is held when the game asks: `ctx.scenes.load(startScene, { waitReady: true })`.
- **Fixed**: D717 (coarse levels unfiltered), D731 (a jump into a room read the street's light), D1002, D1003, D1004. D835 (E6's settle race) traced to the light window following the orbiting eye and fixed in part: E6 and E27 settled in the phase run; the row stays open until it holds over more runs.

## What is wrong
- **D1000**: rooms at low (and a room's first 1–2 s at medium before its light) read at 0.2 of the outdoor ambient, which at the bench's fixed exposure looks like the street's shade, not a dim room (L2, L10; 0.05 drew the same room at 20–38 of 255 against 75–86). Sealed cellars and deep caves are never dark at low.
- **D1001**: at low a cave has a hard ring at its mouth where the roof cover switches on (L3, L39).
- The volume's settle at medium and high did not get faster on this host: 16–49 s after a jump (it is now bound by the GPU's throughput, about 0.05–0.1 ms a brick on the Iris Xe; a larger GPU now scales, unverified on target hardware). 49g.2's aimed ray made the model 33 % smoother but changed nothing visible in the town's room at noon (its blotches come from the sky through the windows) and costs 25–30 % more a brick.
- New looks at low not yet explained: L19's foreground shows a sun shadow no earlier pack had (likely low's shadow pass now drawn at its full resolution); L32 under the water reads grey and streaky instead of flat teal. L45 (volume on, night): about eight white specks on the dark slope (D1005).
- Motion is unverified everywhere (stills only); medium and high frame times unverified on target hardware.

## Numbers
- The phase run at 146476af was GREEN: units 1,049 files, boot 5, pictures 73 of 73 settled, 3,325 s, memory peak 11.7 GB. Read: 43 as before, 28 changed as expected (lighting), 2 wrong (E5 fixed and retaken after the run, D1004; L45, D1005 open).
- Perf (town, low, 720p, 30 Hz cap): 30 fps, frame p50/p95 33.1/41 ms, GPU frame 11.06 ms (49f-c 18.96), near 2.24 (5.91), far 3.46, shadows 0.73, lighting none (5.58), fluids 0.15 ms, page heap 609 MiB, GPU memory 958 MiB (1,026).
- Room `cells` spread with the volume on (lower is smoother): 0.348 before → 0.226–0.277; model at 64 updates 0.227 → 0.100.
- Test time about 135 min (over the hour's budget): 11 checks (about 75 min), the slow list at the opening (355 s, 29/29), the phase run 3,325 s.

## Questions
1. Rooms without their light read at `indoorShare` 0.2 of the outdoor ambient (all of low; medium's first seconds): bright, like the street's shade (D1000). Default: 0.2 kept as you chose; the alternative is a lower share (0.05 tried: a dim room), or a minimum brightness setting per level. Answer: the default stands (not answered at the 49h handoff, 2026-12-05: "Proceed with the build phase"; an unanswered default is approved).
2. The aimed sun ray (49g.2): smoother in the model, no visible change in the town at noon, 25–30 % more a brick at medium and high. Default: kept on; the alternative is off (one switch), leaving the volume's cost lower for the sky-through-window case that does show. Answer: the default stands (not answered at the 49h handoff, 2026-12-05: "Proceed with the build phase"; an unanswered default is approved).
3. The volume's settle at medium and high is still 16–49 s on this host after a jump, now bound by GPU throughput. Default: kept; next steps (restart less work after a jump, a larger share while the eye jumps) on the list after 49g, judged on a real medium or high GPU. Answer: the default stands (not answered at the 49h handoff, 2026-12-05: "Proceed with the build phase"; an unanswered default is approved).
4. Loading screens: ready waits for the near 16 m drawn and the near 8 m lit, once a load; Play's first scene is held only when the game calls `ctx.scenes.load(startScene, { waitReady: true })` (no new stored flag). Default: kept; holding every project's Play start automatically would need a stored project field (your word). Answer: the default stands (not answered at the 49h handoff, 2026-12-05: "Proceed with the build phase"; an unanswered default is approved).
5. The phase run was GREEN; one picture fault (E5's status line, a bench timing fault) was fixed and retaken after it without a second run; D1001, D1005 and the L19/L32 looks are open. Default: accepted as recorded; merged and deployed. Answer: the default stands (not answered at the 49h handoff, 2026-12-05: "Proceed with the build phase"; an unanswered default is approved).
