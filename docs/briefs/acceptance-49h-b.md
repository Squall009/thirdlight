# 49h-b — the rest of the second fix pass from the game projects

Plan `docs/plan-phase-49h.md` (§4's 49h-b rows, §7 decisions and the independent review, §9 results), approved
2026-12-05 with every default and changed by you the same day (D-F: H4 an explicit flag). This is the last part of
49h. The merge into main and the deploy follow this close on your word in the phase prompt; the defaults below stand
until you answer otherwise, and an answer changes them in a later item.

## What changed
- **GPU failures are seen and named** (E97, E98, E103): ground-cover atlases start small and grow; a pool past the device's binding limit is refused with a Problems line instead of a black frame; the device's errors counted and named (`gpu_error`); a screenshot after GPU errors is refused once, then returned marked stale; at most 4 new effect plays are built a frame; a frame watchdog names where a page stalled. E103's hang was not reproduced.
- **Materials reach every drawer** (E106, E91, G34, E94, E95; D1051): effects find their textures in the catalog and name a missing one; a stamped model takes its colour from its mapped material or extracted texture, not white; kit pieces glow from their material's emissive and **take their cell material's colour** (your q5: a burnt instance burns its edges); the Blender kit template writes kit format 2 with `material`; Static props reached by decals are back within 16 textures.
- **Tools and answers** (E89, E90, E101, E104, E93): `tl_game_observe` takes `uiValues`; a dropped opening prop is answered with a warning; `tl_command` returns `nextExpectedRevision`; a Play lost to a backend restart answers `play_ended {reason: 'backend_restart'}`; E93's test passes (no fix needed).
- **The far field glows** (G32): glowing voxel materials light up past the mesh rings at night (L55); far brick memory +18 %.
- **Dressing `piece` and `area`** (H2, H3; L56), and **`stampNoCollide`** (H4): a stamped prop that keeps its own collider can stop colliding as 0.5 m cells, so a deck walks smoothly (a Problems line if it has no collider).

## What is wrong
- **D1053**: once in five takes, the bench world's 1 s still after a move (L51) shows a coarse flat slab at the eye before the near ground replaced it. Not traced.
- **The kit tint (q5) changes the town**: window frames and corner strips on brick walls are now brick red and blend into the wall (L12, L14, L19, L47, L48 and others); E22's timber pieces redder, E23's dado rails dark.
- **The far glow is coarse**: it spreads about 2 m onto the walls under a glowing roof, and takes the surface's hue rather than the glow colour (L55). The fine-brick and far-mesh glow paths appear in no picture (no fine bricks at low).
- E103 (19 effects hanging Play) and E92 (Static props unseen) are not reproduced; the answer page asks Skyforge for its counts on this engine. Motion is unverified: walking a `stampNoCollide` deck, streaming in, the watchdog on a real hang. Medium and high frame times are unverified on target hardware.

## Numbers
- The phase run at a8c7c30d: units 1,078 of 1,079 files (one RED: the resend helper's own test, not updated when its limit was raised; fixed in the test, dc66e3cf, check GREEN 372 s; the product code is unchanged, so the run was not repeated), boot 5, pictures 85 of 85 settled, 3,652 s, memory peak 12.5 GB. Read: 57 as before, 17 expected (the q5 tint), 5 a Problems count (the bench's refused duplicate publish, one a new run), 5 new ids that hold, 1 wrong (L51, D1053).
- Perf (town, low, 720p, 30 Hz cap, one run): 29.9 fps, GPU frame 9.14 ms (49h-s 10.2), near 4.31 ms (3.94), far 3.78 ms (2.8; the glow), page heap 587 MiB.
- Far GPU bytes on the town 80.6 → 95.0 MB with the glow (perf row 57); 20 ground-cover species take 34,304 places for 8,050 plants (the old start would have been 278,528).
- Test time about 135 min (over the hour's budget): eight checks and two `--failed` runs (about 55 min), the phase run 3,652 s.

## Questions
1. Kit pieces take their cell material's colour (your q5), so pale trims on brick walls now read brick red. Default: kept; the alternative is tinting only kits whose own material is untextured, or a per-kit opt-out (a stored field: a format entry).
2. The far glow on coarse bricks spreads onto neighbouring faces and takes the surface's hue. Default: kept for now; the glow's own hue kept off neighbouring faces is on the list after 49h.
3. A dressing `piece` the model file does not hold is refused at `setDressing` (not a warning); `stampNoCollide` picks the cells inside the object's bounds, so another object's cells there pass too. Default: both kept.
4. E92 and E103 were not reproduced; the engine now counts what would show them (`viewDrawn`, `gpu_error`, `frame_stalled`). Default: the games recheck on this engine and re-file with the counts.
5. The phase run's one red was a test-only fault, fixed without repeating the run; L51's slab is D1053, open. Default: accepted as recorded; merged and deployed.
