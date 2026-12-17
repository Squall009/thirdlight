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

## W21

Still declined (owner): a sea past the map's region files has no voxels, so no sea bed and no collision. The map's
own sea-only squares are covered by your one-import build.

## Next

- Phase 61 (W18 + W23) after the owner approves the plan.
