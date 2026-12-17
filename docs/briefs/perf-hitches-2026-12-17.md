# Walking hitches in an exported game on low (2026-12-17)

The owner's report: TOP Reborn's standalone Electron export on low cannot hold 30 Hz while walking and turning the
camera, with many hiccups. He suspects asset streaming. This page gives where the frame time goes in a TOP-shaped
export, ranked, and the fixes. No product code was changed; the bench is `tools/voxel-bench/top-shaped-cli.ts`.

**Short answer: it is not streaming.** Most of the lost time is a steady per-frame cost: the page (CPU) draws the
held instance sets (props) into the main passes and again into the sun's dynamic shadow map every frame. In a town
with about 270 held sets that is 38.6 of 49.6 ms a frame. The same place costs the same on a first visit and on a
revisit, and the same turning in place as walking. Streaming adds real but small spikes on top: node programs for
the sets' shadow pass are built in the frames where the sets arrive.

## Method

- Host: i5-12600H with Iris Xe (the floor GPU). The page is 1280×720 on low with upscaling, capped at 30 Hz. This is
  a shared dev box, so its numbers are a baseline. During most readings another session's headless TOP playtest
  (production's play browser) was on the same GPU, with load 4–8. Each report records `gpuProcesses` and
  `playtests`. The edge readings (12:00–12:05) had no playtest running.
- The world is `garner-import` (8192² heights and materials, 468 region files, ten terrain materials with 2048² KTX2
  sets) composed TOP-shaped by `top-shaped compose`:
  - 16 voxel-structure houses from kits `log` and `stone`.
  - 130 props, 512² albedo each, in 606 instance sets of 18 copies (10,908 copies): 30 sets per tile in a 3×3 town and
    12 per land tile around it.
  - A 48-character crowd (137 part draws).
  - Sky and height fog.
  - A follow camera 4.5 m behind and 2.2 m above a walker at 5 m/s. A turn route sweeps 90°/s.
- `top-shaped export` writes a static export. `top-shaped measure --dir` serves it with the backend stopped; `--play`
  measures Play in the editor on staging instead. Each route first goes to its start and waits until the voxel
  counts have been still for 4 s. It then runs the route, reading `__tlProfiler.read()` every 2 s (the page thread's
  own ms, spans, intervals over cap + 10 ms) and the counters every 10 s. With `--cpu-profile`, a Chrome CPU profile
  (CDP) is split by cause through the export's source map. A/B switches (`top-shaped variant`) were alternated in the
  same hour: props off, sets not casting, sets static.
- The bench's own reads cost 20–50 ms each, since the profiler read walks the diagnostics and the result is
  serialized to the bench. Those frames are counted apart. The CPU profile adds about 3 ms a frame.

**After (phase 62, fixes 1–4, 2026-12-17, plan-phase-62 §11 "62.7"):** the town on low went from about 42 ms of page a
frame (this build with the fixes' flags off; 49.6–57.7 at this page's reading) to 28–31 ms, intervals over the cap + 10 ms
from about 210 to about 55 a minute, no set's shadow program built after ready (edge 473 → 2); what is left is the main
passes' set draws (fix 5), the static map's steps (D1704) and voxel and kit refreshes (`perf-recommendations.md` row 61).

## Routes (60 s each unless noted)

| Route | What it is |
|---|---|
| open-walk / open-turn | open land, no props in reach (turn: 30 s of 90°/s sweeps) |
| town-walk / town-turn | through the town's props, crowd and houses / turning in place there |
| town-again | the town walk once more (a revisit) |
| edge-walk / edge-again | 150 s from open land 600 m outside the props into them; then again after the sets let go |

## Where the time goes (low, export)

Page own ms a frame (budget 33.3), means over the route:

| Variant (11:12–11:35, alternated) | town-walk | town-turn | open-walk |
|---|---|---|---|
| all on | 49.6 (51.0) | 57.7 (49.0) | 7.6–9 |
| sets cast no shadow | 36.2 | 38.8 | ~8 |
| sets static (static shadow map) | 42.0 (41.0) | 41.9 (43.8) | ~8 |
| props off | 11.0 | 10.4 | ~8 |
| Play in the editor, all on | 50.8–51.6 | – | 9.7 |

The causes, ranked by frame time lost in the town:

| # | Cause | ms a frame (share of 49.6) | Kind | Row |
|---|---|---|---|---|
| 1 | Held sets drawn in the main passes (two-pass first + second, about 270 sets, 796 rows, 85 lists) | ~14.6 (29 %) | steady | D1700 |
| 2 | Held sets drawn again into the dynamic sun shadow map every frame | ~13.4 (27 %) | steady | D1700 |
| – | inside 1 and 2: three's per-draw `needsRefresh` / `NodeMaterialObserver.equals`, since set meshes are not three-static | ~7 (15 % of the page) | steady | D1700 |
| 3 | Sets' culling and levels of detail | ~2.6 (5 %) | steady | D1700 |
| 4 | Everything else: voxel world, 48 characters, houses, UI | ~11 (22 %) | steady | – |
| 5 | Sets' shadow-pass node programs built as sets arrive (not warmed), plus a few voxel and crowd programs | 0.3 s lost per 150 s walk; frames of 20–34 ms build | spike | D1701 |
| 6 | Static map drawn again while turning when sets are static (blocks the cheap fix for 2) | 12–14 ms in 1 frame of 4 | spike | D1702 |

- **Steady vs spike.** In the town, 570–740 frames a minute go over the cap, about 15 s lost a minute. All of it is
  the steady cost: frames over 90 ms are rare. On the edge walk into the props, the arrival spikes lose 0.30 s
  (export) and 0.33 s (Play) in 150 s: 16 and 13 intervals over, worst 67–117 ms. Open land loses 2–7 frames a minute.
- **First visit vs revisit.** town-again matches town-walk. edge-again (after the sets were let go) matches edge-walk:
  15 against 16 frames over, the programs built again.
- **Turning alone** is as slow as walking: town-turn 49–58 ms against town-walk 50–51.
- **CPU profile of the town walk** (page busy about 100 %), in ms per second:
  - main-pass draws 472 and shadow-map draws 272;
  - culling 78, other 77, voxel results applied 25, material streaming 12, characters 11;
  - pipeline builds 8, GC 5, attaching sets 3.5, texture uploads 2.

  Inclusive, also ms per second: `NodeManager.needsRefresh` 147 (motion-vectors' wrap 114, `equals` 94);
  `WebGPUBackend.draw` 145; copy-rows-draw 128; `Bindings.updateForRender` 94.
- **Spikes seen, rarest last.** Pipeline and node builds (up to 68 ms, then a frame of about 66 ms page idle while the
  GPU process compiles); a static shadow map redraw (16 ms in open land); voxel draws made (up to 15–22 ms);
  first render objects of new draws (16 ms); GC (up to 20 ms); far bricks recoloured (5.6 ms in 24 frames).
- **The export's start** throws 16 page errors, a temporal-dead-zone `ReferenceError` in game-page.ts (D1703). Play
  throws none.

**Medium**, once (unverified on target hardware): town 56–58 ms page; open land 13.4 ms page but 292 intervals over in
60 s, with gaps up to 650 ms while the page was mostly idle. There the GPU and present are the bound on Iris Xe,
with the playtest contending.

## What the owner's machine (RTX 5090 class) would likely see

The GPU work here is small. The town is bound by page CPU work that scales with held sets × passes. A desktop CPU
perhaps 2–2.5× this laptop i5 would put the town at about 20–25 ms: it holds 30 Hz, but has little headroom and does
not reach 60. Any denser place, or more shadow-casting sets, crosses 33 ms, and every frame of it hitches. Shader and
pipeline builds on arrival stay visible there: node building is CPU work, and the driver's pipeline compile is a
separate stall. They show as single 15–40 ms hiccups when walking into new prop areas, and again on coming back.
So on that machine, the steady set cost explains "cannot hold 30 Hz in busy places", and the arrival builds
explain "hiccups when walking". Turning in place hitching too points at the steady cost, not streaming.

## Proposed fixes, ordered by gain

| # | Fix | Gain (town, low) | Size |
|---|---|---|---|
| 1 | Sets cast into the static shadow map by default (their copies never move), and the static map stops redrawing when held sets come and go within its reach (D1702); a far set casts only there | up to ~13 ms (of 13.4); measured 7.6 with today's redraws | 1.5–2 days |
| 2 | Held set meshes marked three-static, so three skips the per-draw refresh and `equals` (motion-vectors' wrap keeps its answer) | ~5–7 ms | 0.5–1 day |
| 3 | Fewer set draws in the main passes: merge a model's rows and lists across sets into one draw per model and level, and drop far sets' shadow and small far props by distance | ~5–8 ms (draw count ~800 → ~130 models) | 3–4 days |
| 4 | Warm a set's shadow and colour programs when it attaches, off the drawn frame, and keep them across let-go and revisit (D1701, D1553) | the 20–34 ms arrival frames (0.3 s / 150 s here) | 1–2 days |
| 5 | Fix the start's TDZ error (declare `adapterRef` before the voxel worlds use it) | correctness, no frame time | 0.1 day |

Fixes 1–3 together should take this town from about 50 ms to about 20–25 ms on this host. That holds 30 Hz on the
floor and leaves the owner's machine near 60. Measure each with `top-shaped measure` against the props-off line
(11.0 ms).

## The capture the owner can take

1. Turn on `stats_overlay` (1 or 2) in the project's settings and export again.
2. In the game, press F3 for the overlay, and Shift+F3 for the profiler view.
3. Walk where it hitches for 20–30 s: into a prop area, then turn in place. Press **Save capture**.

Look for:

- **Page ms against 33.3.** If it sits above the cap the whole time, including while turning in place, that is the
  steady set cost (D1700). Single tall bars when entering an area are arrival builds (D1701).
- **Spans.** "key light dynamic shadow map" and "two-pass first render" / "second render" are the sets' draws: they
  are large in busy places and small in open land. "levels of detail and culling" is the sets' culling.
- **Spike causes.** Node or pipeline builds (Programs after ready in the renderer diagnostics), "voxel draws made", and
  frames where the page is idle but the interval is long (the GPU process compiling a pipeline).
- The profiler view reads the profiler every 0.5 s, and that read walks the diagnostics. Close the view (Shift+F3)
  between captures, so its own cost does not show as a regular small spike.

## What could not be reproduced

- The owner's machine and the Electron shell: all readings are Chrome (WebGPU) on Iris Xe. Electron uses the same
  Chromium, but its frame pacing was not measured.
- TOP Reborn's own content and density: the props, kits and crowd are bench stand-ins of a guessed size.
- A quiet GPU for the town readings: production's headless playtest ran beside most of them (noted per reading).
- Medium and high on target hardware.

Reports (not in git): `~/.cache/thirdlight-voxel-bench/perf-hitches/{export,play}-<quality>-<tag>.json`.
