# Handoff: Explosive Destiny runs at 7–10 fps on an RTX 5090

Measured 2026-12-28 for the owner, who sees about 5 fps. **Profiling only: nothing is fixed.** Data:
[`handoff-fps-windows-2026-12-28.zip`](handoff-fps-windows-2026-12-28.zip) (its `README.txt` lists the files).

## In short

- A match is limited by the page's main thread: about 112 ms a frame at High. GPU render time is 35–43 ms.
- **Cause 1, an engine defect:** `MAX_OTHER_CAMERAS = 8` in `voxel-piece-batches.ts`, while the High level draws up to
  10 lamp shadow views a frame. Raising it live to 64 took the page from about 112 to 70 ms and the GPU from about 39 to 23 ms.
- **Cause 2:** drawing the lamp shadows costs about another 14 ms of page time and 15 ms of GPU time.
- **What is left:** about 56 ms (14 fps), more than half of it draw submission. 60 fps needs that reduced too.

## Setup

| | |
|---|---|
| Machine | Ryzen 7 9850X3D, RTX 5090 (driver 32.0.16.2147), Windows 11, 120 Hz display |
| Build | Windows desktop export, project revision 46419, exported 2026-12-28 00:45 UTC |
| Engine | The export does not name its commit. The deployed engine was `7eb15f42d`, so probably that one |
| Picture | 5120 × 1440 canvas, High chosen by the device check, no frame cap, TAAU, dynamic resolution on |
| Match | 108 characters, 81–84 drawn; 64–71 clustered lights, 21 of them shadowed; 1,488 voxel chunks |

`main` was at `c674c9fbc` when this was written, 171 commits past `7eb15f42d`. The limit is still 8 there, but
`voxel-piece-batches.ts`, the atlas and near-surface carving have changed since: **measure again on `main` first.**

## What was measured

Captures, 20 s windows (page = the page thread's own time):

| Where | Mean interval | Page | Note |
|---|---|---|---|
| Soldier menu, settled | 33.4 ms | 17–19 ms | Paced at 30 fps, though a frame's work is just over 16.7 ms |
| Match, as exported | 97.9 ms (worst 250) | 85.6 ms | 204 of 205 intervals long |

Live A/B in one match, each condition twice, 3.6 s each (`results/ab.csv`; mean of the two rounds):

| Condition | fps | Page | Lights span | LOD and culling | Draw submit | GPU render |
|---|---|---|---|---|---|---|
| base | 8.0 | 111.8 | 23.2 | 17.6 | 38.8 | 39.2 |
| cams64: limit 8 → 64 | 11.8 | 70.6 | 15.5 | 7.0 | 29.5 | 23.5 |
| noLamp: atlas draw skipped | 14.0 | 57.4 | 0.8 | 6.4 | 31.4 | 8.6 |
| both | 14.1 | 56.5 | 0.8 | 6.6 | 30.8 | 8.4 |

Times in ms. "both" equals "noLamp": without lamp views, the limit is not exceeded.

## Cause 1: the piece batches forget the lamp cameras

1. `atlasViewsAFrame` (`shadow-atlas.ts`) allows `2 + side / 1024` views. High's atlas is 8,192, so 10. Every sample
   showed 10 drawn. The interval scaling lowers this only on frames shorter than 16.7 ms, so a slow frame gets all 10.
2. `VoxelPieceBatches.countFor` keeps a `CullView` for each other camera, 8 at most, and evicts the oldest.
3. With 10 cameras in turn, entries are evicted before their next use. A miss returns `b.total`: **the pass draws every
   piece of the batch**, and a microtask is queued that runs `cull(true)`.
4. That cull classifies every chunk against every remembered camera. When a class changed, whole batches are written
   and uploaded again. In the CPU profile the microtask is 13.9% of all samples, `put` alone 9.6%.

What is proven: lifting the limit gives the gain above, and reorders fall to 0. What is **not** as clear:

- Reorders were only 0.1–0.5 a frame in base, so lists are *not* rewritten every frame. The split between the scan, the
  rewrites, the uploads and the extra drawing was not measured.
- The sampled triangle maximum (`max_mtri_sampled`) does not separate the conditions. "Draws too much" rests on
  the code and the GPU time, not on that counter.
- Why "levels of detail and culling" also falls by 10 ms was not traced. The likely path is that rewritten sources make
  the merged copy lists (`list`, `copy`, `flush`) copy again.

### Suggested fix

- Do not just write 64. The number of cameras follows from the atlas: up to one per held face (21 shadowed lights can
  mean over 100), and more than one frame's views must be kept because views take turns. Forget a camera when it has
  not drawn for some frames, or have the atlas say which cameras it holds.
- `classOf` tests each chunk against each remembered camera, so a much longer list has its own cost. Reject by a lamp's
  reach first, or keep classes per camera and update only the cameras that changed.
- `OTHER` is one class for all other cameras: even on a hit, each lamp view draws the view's pieces plus those of
  *every* lamp. A list per lamp view could save more. This is untested.
- Unit test, beside "each pass draws the leading part it needs" in `voxel-piece-batches.test.ts`: more than 8 still
  shadow cameras in turn over several frames; from the second round none draws the total and `reorders` stays still.

## Cause 2: lamp shadow views

With cause 1 removed, 10 views a frame still cost about 14 ms of page time (`cams64` against `both`). The census counts about 2,800 draw
calls a frame in the atlas passes, 779 of them one kind of prop batch. To look at, in order:

- Why 10 views are dirty in every sample. Moving characters near lamps are the likely reason (`moving`/`dirty` in
  `shadow-atlas-draw.ts`), but it was not confirmed.
- Fewer views when the page is over budget. Today a slow frame is allowed the most.
- Static casters kept apart from moving ones, so a soldier walking past does not redraw the buildings.

## What is left: about 56 ms

Draw submit about 31, LOD and culling 6.6, poses 5.5, lights 0.8; roughly 13 ms lies outside these spans. The census
(`results/draw-census.json`, 30 frames, lamp views off) counts about 2,120 main-view and 430 sun-shadow draw calls:

| Draws a frame | What |
|---|---|
| 468 | Broken glass, not instanced: `glass_flat_broken` 268, `glass_office_broken` 150, `glass_litter` 50 |
| about 220 | Fire effects: `fire_rubble` 100, `fire_room` 60, `fire_wreck` 40, `fire_window` 20 |
| about 165 | Prop batches (`tl-batch`) |
| 88 | Merged copies; the dearest group at 7.7 ms |
| 73 | Trees, not instanced |

- The batcher reported 1,739 batched and 1,832 single objects. Ask first why the glass stays single.
- The glass may be the game's to fix. Game repos are not edited from here: put the answer in `docs/requests/`.
- The simulation is not the limit: about 24 ms per frame message for about 10 fixed steps (120 Hz), 10 ms of it scripts.

## Suggested order

1. Measure a match on current `main` with a new export.
2. Fix cause 1 with its unit test. Expect about 40 ms of page time back in this scene.
3. Reduce lamp views and what each draws.
4. Batch the glass and trees, then the per-draw cost.
5. The owner exports the game again and plays a match on the same PC.

## Repeating it

- Start the export with `--tl-capture=20 --tl-cpu-profile=repeat` and enter a match: without `=repeat`, only the loading
  window gets a CPU profile. See `docs/manual/guides/desktop-export.md`, "Taking a capture".
- For the A/B, work on a **copy** of the export with `--remote-debugging-port`, and edit the copy's `main.js`: the limit
  reads `globalThis.__cams ?? 8`, the atlas `draw` returns at once when `globalThis.__noLamp` is set, and each reorder adds to
  `globalThis.__reo`. In `scripts/ab.js` replace `CONDS` with
  `[["base",8,1],["cams64",64,1],["both",64,0],["noLamp",8,0]]`; the result lands in `globalThis.__ab`.

## Limits of this data

- One PC, one map, about four minutes of matches. The owner's 5 fps was not reached; the lowest sample was 7.3.
- The raw CPU profile of the match *as exported* was overwritten; only a text summary is in the zip. The raw profile
  that is there has both causes switched off.
- `noLamp` freezes the lamp shadows; it shows their cost and is not a fix.
- The A/B ran with a debugger attached, so its base (112 ms) is dearer than the capture's (86 ms). Compare within a table.
- Census times include the counting wrapper and nested passes: use its counts, not its totals. It ran later in the match than
  the capture, with more broken. Its counts (about 2,120) and the engine's own (about 750 a frame) differ and were not reconciled.
- The engine's own GPU breakdown was stopped part-way: at 10 fps it was at step 13 of 117 after about a minute.
- Medium and Low, other resolutions and frame caps were not tried.
