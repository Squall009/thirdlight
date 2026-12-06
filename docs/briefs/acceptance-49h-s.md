# 49h-s — voxel material textures streamed through a slot pool

Plan `docs/plan-phase-49h.md` (§4's 49h-s row, §7 decisions and the independent review, §9 results), as you changed
it on 2026-12-05 (D-B, D-C, D-E: 4,095 materials, mean colours while streaming, the pool its own sub-phase). The
merge into main and the deploy follow this close on your word in the phase prompt; the defaults below stand until you
answer otherwise, and an answer changes them in a later item.

## What changed
- **Voxel textures stream through a slot pool** (49h.2a): one GPU array a map, keyed by (map, texture) so variants share a slot; slots as large as the largest file within the level's size, their count from the tier's memory (1 GiB low and medium, 2 GiB high), never a material count, at most 256; the materials near the camera loaded nearest first, ahead along the travel, least-recently-near evicted; levels written smallest first, a mip at a time, so a slot sharpens as they arrive.
- **Never white while streaming** (D-C): every texture's mean colour is read from its file's smallest levels within seconds (nearest first); until then a neutral grey; a full pool or a refused file draws the mean with one Problems line (`voxel_pool_full`, `voxel_map_refused`); an image binding Play left out draws flat. The light volume's bounce reads the same means.
- **Loading screens still load correctly**: the ready flag waits for the near textures (not ready over flat near materials) and settles on a full pool or a refused file (never hangs).
- **Sets of different sizes are allowed again** (the one-size rule is gone); a non-square or non-power-of-two file is named in Problems; 49h-a's whole-array path is removed (one path for Play, the Scene view and the voxel world page).
- **A 4,095-material bench world** (neutral, generated) with five new pictures L49–L53: near, from 200 m, and stills 1, 2, 4 s after a move.

## What is wrong
- **D1052**: small coloured specks at face edges on textured voxels (the town and the bench pillars) when a slot is read through the widened derivatives; a guard reads whole slots with their own derivatives and the final pictures are clean, but the GPU cause is not found (branched derivatives ruled out). Slots still filling use the widened read.
- **Near pass cost**: about +0.6 ms at low in a same-hour A/B before the guard (perf row 56: three more table reads a material, explicit-gradient reads); the guard adds a second sample path (the final run read near 3.94 ms against 49h-a's 2.01, one run, under load: not measured A/B).
- Streaming in motion is unverified (stills only): the change from grey to mean to texture, at 150 m/s or on foot. The editor's Scene view through the pool appears in no picture.
- At 150 m/s on the bench world a wanted texture was missing for 5.1 s of a 27.6 s flight; all 4,095 means known after 24–34 s (one decoding worker).

## Numbers
- The final phase run at f1dde643 was GREEN: units 1,062 files, boot 5, pictures 80 of 80 settled, 3,488 s, memory peak 11.5 GB. Read: 69 as before, 6 changed not worse (the far ground a shade warmer), 5 better (L49–L53 against the first run), 0 wrong. A first run at 4c39af82 was RED on one slow test (its own cost, the same on main; fixed in the test) and its pictures showed the specks; fixed and run again.
- Perf (town, low, 720p, 30 Hz cap, one run): 30 fps, GPU frame 10.2 ms (49h-a 8.28), near 3.94 ms (2.01), far 2.8, page heap 636 MiB, GPU memory 985 MiB (958).
- Pool on the town: 18 textures in 1024² slots, 33.6 MB of arrays. On the 4,095-material bench world (16² sets): 256 slots, 0 remakes, 0 overflow at the cameras.
- Test time about 190 min (over the hour's budget): five checks (about 33 min), one slow file A/B, two phase runs (3,883 s and 3,488 s).

## Questions
1. Pool memory: 1 GiB at low and medium, 2 GiB at high, slots as large as the largest file within the level's size. Default: kept; tuned in the performance pass (53) on real game sets.
2. A texture whose mean is not yet known draws a neutral grey (sRGB 128) for its first seconds; means are read nearest first, about 120 a second on one worker. Default: kept; more workers only if a game shows grey at its start.
3. D1052's guard (whole slots read by their own derivatives) stays until the GPU cause is found; it costs a second sample path in the near program. Default: kept, D1052 open, its cost measured in the performance pass.
4. The editor may remake the pool's arrays when a larger file is bound while editing (Play never remakes: it sizes from the build's list). Default: kept.
5. The final run was GREEN with 0 wrong pictures; streaming in motion is unverified. Default: accepted as recorded; merged and deployed.
