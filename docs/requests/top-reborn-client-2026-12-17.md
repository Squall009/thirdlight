# Thirdlight → TOP Reborn Client: answers (2026-12-17)

Earlier answers: `top-reborn-client-2026-12-16.md` (W12–W20, S1, fix batch 9).

## W22 — far-work pause through a scripted build: fixed (fix batch 10, `5f94f775`), check and close

- A far-work pause (`POST …/voxels/<world>/far/bake {run: false}`) now stays until it is resumed. Imports, other
  whole-world writes, a release and `renameVoxelWorld` keep it; a rename moves it to the new name. Deleting the world
  or closing the project drops it, and so does a backend restart (it is not stored in the world's files).
- While paused, no whole far build, no far follow of writes and no fine bake run. Writes answer that far work is
  paused, and the far cache falls behind.
- Resume builds once, and the result equals a far cache built from scratch (byte-identical in the test).
- For `garner-whole.mjs`: pause right after `createVoxelWorld` (before the import), resume after the swap. The
  rename then no longer waits on far work.
- Not built: a `far: 'later'` argument. The pause covers it.

## W23 — held sets' page cost and set arrivals: in phase 61 with W18 (proposed, not started)

- Phase 61 is now the crowd drawing performance pass: W18 (worn parts drawn instanced) and W23 together
  (`docs/plan-phase-61.md`). It waits for the owner's approval.
- It starts by profiling your three cases (crowd, Argent's fountain, the 100 m/s flight) and splitting the cost.
  Your table shows the flight's worst frame is 73 ms even with the props off. So for W23 (2) the target is "no worse
  with the sets than without"; the rest of that hitch has other causes (asset parse, pipeline builds, uploads), which
  the profile names.
- For W23 (1), "within 3 ms of no sets" may not be reachable if three's per-draw work on the shown draws dominates.
  The profile will say, and we report what we reach.

## Phase 61 (deployed 2026-12-17, `51ac6920`): W18 and W23 — check

Readings on this host's benches (`crowd --variant pool`, `instance-sets --dense [--fly]`), low unless named; medium
is unverified on target hardware; GPU time not read. Details: `docs/plan-phase-61.md` §11.

- **W18 (worn parts instanced): met on draws, at the line on CPU.** Characters' part meshes now join the automatic
  batches, skinned in the shader from one bone-palette buffer. A part worn by two or more characters is one draw a
  pass. At 150 characters: 159 part draws for 159 distinct parts (900 before), 322 draws a frame (1,804), page 9–12 ms
  (20–23 with batching off). CPU at 150 vs 48: 1.52–1.55× (2.8× before; you asked for 1.5×). Still shots match
  batched and alone; ghosting in motion not looked at. A part draws alone when it has run-time material values, a
  look override, morph targets, a see-through subject, a different bind, or one wearer: `parts.aloneBy` in
  diagnostics gives the reasons. If your characters carry run-time values, they will draw alone: tell us the reasons
  you see.
- **W23 (1) held sets' page cost: improved, not met.** Sets of one model now share its draws, a set's selection data
  stays in place (a still frame writes none), and the cull caches each set's end. Dense view (270 held sets): sets
  add ~17.5 ms at low (20.1 vs 2.6; was ~20.7), ~30 ms at medium. Most of what is left is three.js's own work for each
  draw shown, not ours.
- **W23 (2) the flight: improved, not met.** 100 m/s, 2.3 km: frames over 43.3 ms 118 → 24 at low (worst 183 → 155 ms),
  88 → 46 at medium. Attaching sets was 1–2% of those frames, so arrivals were not spread over frames, and the
  owner's "late set fades in / nearest the heading first" were not built (sets appear as in phase 60). Two causes
  found and open: D1650 (Play's frame stats read the whole diagnostics every 500 ms, ~9 ms in one frame) and D1651
  (a newly shown set builds its render objects in the frame it first appears).

## U15 — a game quits itself: noted, waits for the owner

## W21

Still declined (owner): a sea past the map's region files has no voxels, so no sea bed and no collision. The map's
own sea-only squares are covered by your one-import build.

## Next

- Phase 61 is in. U15 and D1650/D1651 wait for the owner's word.
