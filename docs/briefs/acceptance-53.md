# 53 — the performance pass

Plan `docs/plan-phase-53.md` (§4 the items, §7 decisions, §9 results). Every plan question was decided by the
independent reviewer at your word, and four calls during the phase went to it too: the far plane (53.0c), occlusion
(53.5) and the far field's colours at a cold start (D1353). Nothing in a stored format changed. The merge into main and
the deploy follow this close; the defaults below stand until you answer otherwise.

## What changed
- **The demo at low**: the middle-distance sheet is gone, ground and trees in its place (D1305, pictures D3–D5). The frame went from 34 ms to 8–10 ms of GPU, 28 → 30 fps at the cap (D1304: the upscale's jitter made every plant and cover draw skip its culling).
- **Flying at 150 m/s**: missed frames 37–48 a minute → 14–16, and the two stalls entering the town are gone (the far field's recolour and uploads now spread over frames).
- **Plant edits answer at once**: the trees arrive over the next seconds and one undo takes all of it (town paint 3.3 s → 0.19 s, D860); moves and other plain commands no longer read every plant list.
- **At low a moving sun redraws the static shadows a third as often** (about 1 ms less on a fast day); the far field gives memory back after a world-map jump (D871).
- **The phase run is 70 minutes, down from 93**: the forest, cover and water bench worlds are cached on disk, and a run takes only the pictures its changed files can touch (all of them this time: 53 touched shared code).

## What is wrong
- Test time about 4.1 h against the hour: 13 checks (88 min), the phase run (70 min), picture runs and retakes (89 min); the 45-minute phase run was not reached (the whole set with cached worlds is about 70).
- See-through still costs 1.3–1.8 ms at a room camera (D950 open; the remedy is noted); the demo's main thread at low is over its 8.33 ms render row with occlusion on (perf row 22); a script's "is this point on screen" check uses the lens's far plane, not the raised one (D1350).
- Left for later (roadmap "noted for after"): about 128 MiB of texture levels kept on the page at low, a tile material cache and an overlay rebuild command (D858's other half), high's over-budget memory rows, L33's camera at the lake's level.
- Motion is unverified: near content drawn farther, shadow steps of 0.25°, far colours settling after a world opens, worlds opening without fade-ins, trees arriving after a plant edit. Medium and high frame times are unverified on target hardware.

## Numbers
- Phase run at d1784c56: 1,135 unit files, boot 5, perf (3 rounds), 104 pictures (11 cover and forest ones retaken alone after a bench fix, 6 more and E5 after the read); 4,182 s (52: 5,565). Read: 91 as before, 2 changed as expected, 4 better, 7 worse, all retaken: 5 were a bench pick miss (fixed), L41 a foam pulse, E5 a real fault (D1353, fixed: the far field was black for up to 16 s at a cold start).
- Perf (town, low, 720p, 30 Hz cap; host load 13.7, the control's noise 2.3 ms): near 4.34, far 3.87, shadows 2.94, post 1.08 ms (52: 4.34, 3.44, 1.22, 1.13); the GPU frame's intercept 19.4 ms (10.4–36.0) is host noise while the categories hold; page heap 611 MiB (563), GPU 1,034 MiB (1,033).
- The demo at low (start view): 29.9 fps, GPU frame 8.28 ms (52 after its deploy: 28.2 fps, 34.0 ms); among the trees 12.8 ms. Medium once: 25.1 ms (52: 48.0), unverified on target hardware.
- Occlusion on vs off at low: GPU frame about 9 against 15–20 ms in the town and at the demo; the main thread pays about 1 ms in the town and 3–6 ms at the demo.

## Questions
1. **Near content past a short camera far plane**: in a voxel world, models, plants and kit pieces now show to where the detailed ground ends (about 190–270 m at low) even when the camera's far setting is shorter; that is what fixed the demo's sheet. Default: kept as built.
   Answer: default approved (owner, 2026-12-10).
2. **Shadows at low step every 0.25° of sun** (medium and high 0.05°): on a fast day, far shadows move in small steps. Default: kept; look at a fast day by hand.
   Answer: default approved (owner, 2026-12-10).
3. **Occlusion culling stays on by itself in voxel worlds**: the graphics card does about half the work, the main thread a little more. Default: kept.
   Answer: default approved (owner, 2026-12-10).
4. **Plant edits**: the brush and grow answer at once and the trees appear over the next seconds; one undo takes the edit and its trees. Default: kept.
   Answer: default approved (owner, 2026-12-10).
5. **Far colours at a world's open**: the far hills show their materials' flat colours first and settle to their exact colours over a few seconds (up to about 16 s at a cold start), never black. Default: kept.
   Answer: default approved (owner, 2026-12-10).
