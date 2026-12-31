# Performance

How to measure your own game and what to aim for: [the performance guide](../guides/performance.md). This page describes the engine's own measuring tools.

## Performance

The engine is measured against written budgets with generated
benchmark projects and an automated harness. The budgets (frame time,
heap and GPU memory, load time, draw calls, simulation step cost and
garbage, editor command latency, per scene class) are in
`tools/perf/classes.ts`; they are for a mid-range desktop GPU at 1920×1080.

**The frame profile.** Every game page (Play and an export) keeps a profile of its last frames: named spans of the
page's thread (the host's and the renderer's stages), the simulation worker's (its steps: scripts, physics, voxel
streaming, animation, sent with each tick) and the voxel job workers' (each job's time on its worker), each
frame's draw calls, triangles and heap, the quality tier's frame budget per thread and category with each
category's use against it (`FRAME_BUDGET_BY_TIER` in project-model's `quality-levels.ts`), the time slices the
frame arbiter hands out (`frameArbiter` in `@thirdlight/shared`: one table every system that spreads work over
frames reads its milliseconds from; on a game's page, while its frames are shown, those with work to do share what
drawing leaves of the frame less 4 ms, at least 15 % of it: each in proportion to its slice, what one leaves passed
on, one that ran over waiting until its next parts made up for it; a player's voxel edit alone does not wait,
and where the frames last more than two and a half intervals without these systems, as with software graphics,
each has its slice whatever the others take; behind a solid loading screen each has 25 ms,
[Game flow](../concepts/game-flow.md)), the tier's memory budgets with the bytes each system holds now
(`MEMORY_BUDGET_BY_TIER` beside the frame budget: one entry per budget a system keeps, each the constant that
system reads, summed against the tier's page and GPU target; `counters.memory`, the Profiler tab's Memory
table), and the last long frames with what every thread did over them. A page's tools read all of it as plain
data through `window.__tlProfiler.read()`; the perf harness and `tools/voxel-bench` headroom print each thread's
CPU a frame from it. The GPU appears as pass shares only: at a frame-rate cap its timestamps are not
milliseconds, and the headroom meter (`run.mjs headroom`) measures its room on demand. Recording costs about a
microsecond a span (about 25 spans a page frame), and nothing is built until something reads it. The editor's
**Profiler** tab, the overlay's profiler view (Shift+F3), capture files and the `tl_diagnostics` profile digest
show it: [The frame profiler](profiler.md).

**Benchmark projects.** Five classes — small (100 entities), medium (2000
entities, 50 materials, 20 effects), large (16 000 entities over 10 scenes,
four instance sets of 50 000 copies, 200 colliders per scene), script-heavy (500 scripted objects),
effect-heavy (20 effects, 50 000 particles) — are generated
deterministically (`tools/perf/generate.ts`, seed 21) and built through the
real HTTP API into a throwaway data root under
`~/.cache/thirdlight-perf/runs/` (deleted after the run unless `--keep`).
Effects are generated with their emitter objects, and Play and exports draw them.

**Run the harness** (needs `dist/`; not part of `npm test` or the default
boot check):

```sh
npm run build
node tools/perf/run.mjs                                  # every class, WebGPURenderer on WebGL 2
node tools/perf/run.mjs --classes small,medium --quick   # a short smoke run
node tools/perf/run.mjs --renderers webgpu               # WebGPURenderer on (headless) WebGPU
node tools/perf/run.mjs --compare REPORT.json            # exit 1 on a regression against an earlier report
```

`--help` (or `-h`; after a command, its own options) prints the usage. A run
starts a backend and a browser, so it refuses to start outside a
memory-capped cgroup (at most 7 GiB, with that room plus 2 GiB available;
`tools/perf/memory-cap.mjs`): start it in
`sudo -n systemd-run --scope -p MemoryMax=7G -p MemorySwapMax=0 -- sudo -n -u "$USER" -- env HOME="$HOME" PATH="$PATH" node tools/perf/run.mjs …`,
or pass `--no-memory-cap` on a host where nothing else runs. The gate's
unit is capped already.

Options: `--classes`, `--renderers webgl2,webgpu,auto` (`legacy` is accepted and draws with WebGL 2, as `?renderer=legacy` does), `--surfaces
play,export,editor,sim`, `--threads worker,off` (Play and the export with the simulation in the worker and/or with `?threads=off`), `--record-ms`, `--warmup-ms`, `--commands`,
`--sim-steps`, `--viewport WxH` (default 1280x720), `--seed`, `--keep`,
`--out FILE`, `--write-baseline FILE`, `--plays N` (N Plays in
the same editor page, each start split into its stages in the report and the
log; a class with scenes that do not start also loads one during the first
Play) and `--gpu` (draw on the host's GPU instead of SwiftShader). The
`asset-heavy` class has 48 distinct model files and 24 textures over
four scenes, one of which starts. For each class and renderer it
measures:

- **Play** (the editor's preview iframe) and the **export** (served by a
  plain static server): first-frame time, rendered-frame intervals
  (p50/p95/p99), draw calls and triangles per frame, live programs or
  pipelines, textures, buffers and an estimate of GPU memory — counted at
  the WebGL / WebGPU API, so WebGL 2 and WebGPU are
  measured the same way — the JS heap after a forced collection
  (`performance.memory`; `measureUserAgentSpecificMemory` needs a
  cross-origin-isolated page and is reported unavailable), and for Play
  three's own renderer counts from the play diagnostics;
- the **editor**: time to the Scene view's first frame, frame intervals while
  orbiting, heap, and the p95 round trip of `setTransform` commands with the
  project open; and (once per class) the Hierarchy — rows in the
  page, click-to-Inspector and rename latency, scrolling — and what each
  command costs after its response: the delay until the editor's second
  frame after the `mutation.applied` arrived, long tasks, WebSocket bytes per
  change, the bytes and files the backend writes (stat diff of the project
  folder, plus the process's `/proc` write counter), and the bytes one
  material edit puts on the socket;
- the **simulation** in Node (runtime, character controller, Rapier and the project's
  scripts, headless, `--expose-gc`): step cost percentiles and the bytes
  allocated per steady step.

The JSON report goes to `~/.cache/thirdlight-perf/reports/<time>.json`
(and `latest.json`) with the machine, its load average at start and end, the
calibrations and every number above.

**Regression check.** The village class at the display's 60 Hz cap,
against `tests/perf/village-baseline.json`, at the end of every fast gate
(below). `--compare FILE` checks a run against an earlier report's relative
metrics (counts, memory, and times divided by a calibration measured in the
same run; `tools/perf/stats.ts`: counts +10 %, memory +25 %, calibrated times
+75 %), and `--write-baseline FILE` writes them. No baseline of these is
checked in: the one recorded on SwiftShader (WebGL 2, September 2026) said
nothing about a GPU and was retired with its opt-in test. The always-on
check of the harness itself is `tests/perf/plumbing.test.ts` (generator and
comparison).
Frame and load times on a real GPU: owner look pending.

**Perf classes built on the retired level systems.** The village class's
block ground, the level classes' block interiors and terrain, the meadow
class's terrain and the look scenes' block room, generated house and hilly
terrain were built on block layers, heightfield terrain and generated
architecture. Since those were removed ([Retired level
systems](migration.md#retired-level-systems)) that part of each class draws
nothing; the numbers below were measured before the removal. Their rebuild
on voxel worlds is noted for after the merge; the voxel benches are
`tools/voxel-bench`.

**The village class against plain three.js.** `node tools/perf/run.mjs
village` builds the village class (`tools/perf/village.ts`: ~1,000 entities,
650 placed models with `_LOD` levels, 50 instance sets, 20 animated skinned
figures, a block ground, 16 effect lights, the shadowed sun and the full post
stack; generated, no game content) through a private backend, exports it and
measures the export on the host's GPU at 1920×1080, DPR 1, on WebGPU and
WebGL 2 (by default uncapped, for the comparison with plain three.js only:
numbers you record or compare between runs are taken with `--vsync`, at the
display's cap): fps and frame p50/p95/p99, the main thread's time per frame and
its split by package (a CPU profile), the Object3Ds three walks, draws,
triangles, uniform buffers and GPU time per render pass (three's timestamp
queries; WebGPU only — on WebGL 2 three times just the outermost pass). It
then dumps the drawn frame and measures the same content as a plain three.js
page (`tools/perf/bare/`) the same way. `--ablation` adds the per-draw
ablation on the plain page (+16 dark point lights, +per-object material
copies, +the engine's node materials, each alone); `--no-bare`,
`--renderers webgpu`, `--keep` (keep the run folder with screenshots and the
dump), `--vsync` (draw at the display's rate, as a player's browser does,
instead of uncapped: dropped frames show as intervals of two refreshes). Each
page's line also gives the frame max and a histogram (share of frames below
8.3, 11.1, 16.7, 25, 33.3, 50 ms and above). Reports go to `~/.cache/thirdlight-perf/reports/village-<time>.json`.
`tools/perf/games.sh [game-folder …]` (local, not in the gate) measures copies
of game projects the same way (default: the game folders the script names; the copy is what
gets registered, never the game's folder).

**The village frame-time check** (run by hand; the gate records performance
but never gates on it: `tools/gate.sh phase` writes the headroom bench's frame
rate, frame time, GPU time and memory beside the previous phase's). On a host
with a usable GPU (`gpuAvailable()` in `tests/e2e/browser-env.mjs`):
`node tools/perf/run.mjs village --gate --renderers webgpu --check tests/perf/village-baseline.json`
(about 30 s; WebGPU only, the product's renderer). `--gate` measures the export at the display's 60 Hz cap (vsync),
never uncapped: uncapped frame times read how hard this host's shared CPU/GPU
power budget was pushed, and by what else. At the cap every frame is one
refresh, so the check reads what a player sees and the work behind a frame. It
fails when more than 10 % of a renderer's frames missed a refresh
(`CAP_MISSED_SHARE` in `tools/perf/village-run.ts`: a frame over budget misses
most refreshes, a busy host a few percent), when the main thread's CPU time per
frame (CDP `ThreadTime`; not task wall time, which grows with the time the
thread waited for a core) is more than 60 % above the baseline's
(`CAP_MAIN_REGRESSION`: generous, as a busy neighbour still slows the thread by
up to half), or when a renderer was not measured. Without a GPU it is skipped. The baseline holds this
host's main-thread times, so it is re-recorded (on an idle host) when the class
changes (`VILLAGE_VERSION`), on another machine, or when a change makes the
village faster on purpose:

```sh
npm run build
node tools/perf/run.mjs village --gate --write-baseline tests/perf/village-baseline.json
```

and the new file is committed with the change that moved it.

**The frame path: limits, constants and switches.** Each number below is
defined once, in the package named, and imported wherever else it is used:

| What | Value | Defined in | Why |
|---|---|---|---|
| Catch-up per frame (`MAX_CATCHUP_SECONDS`, `catchUpSteps`) | 100 ms of game time (12 steps at 120 Hz, 24 at 240 Hz; the rest dropped) | `runtime/src/frame-clock.ts`; the page's runtime, the simulation worker and the editor's dialogue preview | A slow frame must not make the next one slower; a time, so a 240 Hz game keeps real-time speed at 30 fps |
| Worker pipeline | One tick per drawn frame, sent on the animation frame before the draw; the page never blocks on it (Play diagnostics `simulation.pipeline`) | `game-host/src/sim-remote.ts` | Simulation and drawing overlap; one frame of latency accepted |
| Frame-rate cap (`FRAME_RATE_CAPS`) | 30, 60, 120 or none | `project-model/src/frame-rate-cap.ts` | The values a game, a player setting and the UI action may set |
| Frame pacing (`EARLY_SHARE`, `DISPLAY_MATCH`, `DISPLAY_SAMPLES`, `DISPLAY_MIN_SAMPLES`) | A frame up to a quarter of the cap's interval and at most half a refresh early draws; a cap at ≥ 0.9× the display's rate draws every frame; the display's rate is the shortest cluster of the last 30 intervals, then what those of one and two refreshes come to over how many they are; pacing starts after 5 | `runtime/src/frame-pacing.ts` (the loop that uses it: `runtime/src/frame-loop.ts`) | vsync jitter must not move a draw to the neighbouring refresh |
| Even frames (`WINDOW`, `LATE_SHARE`, `MISSED_SHARE`, `HOLD_MS`; `FAST_DISPLAY_MS`, `EVEN_COST`, `EVEN_COST_MOST`) | Under 95 Hz a page that misses more than one refresh in ten of 120 frames draws every second, third or fourth, down to 30 a second, and as they come where a fifth miss that too. From 95 Hz on frames are drawn as they come, and wait for an even 60 or more only where that costs at most one in eight, until it costs one in four | `runtime/src/steady-rate.ts` | 17 and 33 ms by turns look worse than an even 33; at 120 Hz a frame a refresh late is hardly told from the others, and waiting costs up to half of the frames |
| Variable refresh (`UNEVEN_SHARE`, `EVEN_SHARE`, `EVEN_CHECKS`) | A display is taken for a variable one (G-SYNC, FreeSync) once more than 12 % of the last 120 animation-frame intervals are no whole number of refreshes, however long one is; for a fixed one again after about 450 even ones. On a variable one frames are drawn as they come at any rate, and a cap is kept by the clock | `runtime/src/variable-refresh.ts` | No browser tells; held at every second refresh, a game that makes 56 frames a second on a 75 Hz variable display showed 35 |
| Instancing and merge cell (`createAutoBatcher` options) | An instanced group needs 2 members, or 4 where they could merge into a static cell instead (`BATCH_MIN_UNMERGED_GROUP`, `BATCH_MIN_GROUP`); merged cells are 64 m; where copies are not culled one by one (WebGL 2), geometry from 256 triangles is split by the same cells | `three-adapter/src/batching.ts` (static merging gets the cell size from the batcher) | Off-screen copies and cells are left out while a draw still holds many objects |
| Culling inside a draw (`ViewCuller`, `VIEW_SAME_TOLERANCE`) | The members of a batch, the copies of an instance-set chunk and the objects of a merged cell are tested against the view one by one; those in view lead the draw nearest first and the view draws only them, shadow maps draw all; a draw is put in order again only when what is in view changes (camera matrices equal within 1e-9 count as still) | `three-adapter/src/view-cull.ts` | three culls a whole draw: a batch spread over the scene drew its members out of view too (the village class: 204k → 107k triangles a frame). The cell size then barely matters: 16, 32, 64 and 128 m measured within noise on the class and on a game's copy, so 64 m stays |
| Merged cells (`MIN_MERGE`, `MERGE_QUIET_MS`, the frame arbiter's `staticMerge` slice, `MERGED_RENDER_ORDER`) | At least 2 members; a moved static member rejoins after 500 ms still; the editor builds 4 ms of cells a frame (Play and the export at load); cells draw first (render order −1); block-layer chunks merge per layer, material and 64 m square (the landscape class: 106 chunk draws → 14) | `three-adapter/src/static-merge.ts` | Cells are the level's occluders; a cell's centre would otherwise sort it behind what stands in front of it |
| Cached sun shadow (`STATIC_SHADOW_STEP`, the lighting tier's `staticShadowTurnDeg`) | The static map follows the camera in steps of half the shadow square's half side (1,288² texels at the default 1,024² map); drawn again at a turn of the sun past the tier's step (0.25° at low and medium, 0.1° at high); at a step only the strips it uncovers are drawn, and for a change within its reach only the place it lies in: one at a time, the nearest to the eye first, 30 ms apart and each every 120 ms at most, in a later frame where this one has no time left; the whole map where a place is more than 35 % of it, or more than 12 wait. Another level of detail waits: it is drawn with a change over it, or by itself within 20 m of the eye, one place a second. What may move and has not for 20 frames (a door, a crate, a pane, a curtain that hangs still) is in it too, longer each time it pauses; once it moves, its old place is drawn without it first | `three-adapter/src/cached-shadow.ts`, `cached-shadow-patch.ts` | What stands is drawn once, not every frame; texels line up with the dynamic map. In a town something changes in most frames as one walks, and the whole map is every wall of it; the frames that take in new pieces have enough to do |
| Effect lights | No count: listed by the light clusters like any local light | `three-adapter/src/effect-lights.ts` | A new effect light never recompiles; each costs the pixels its cells reach |
| Light clusters (`CLUSTER_TILES_X`, `CLUSTER_SLICES`, `CLUSTER_INDEX_MIB`) | 16 tiles across × rows by the aspect × 24 depth slices per drawing camera, built on the CPU each frame; the index lists within 16 MiB (past it the lowest-ranked lights leave the cells that did not fit; `renderer.clusters.overflow`) | `three-adapter/src/cluster-build.ts`, `cluster-pack.ts` | A fixed cell count, so render scale and TAAU change nothing; a memory budget, not a count of lights. The many-lights class (`node tools/perf/run.mjs lights`, 64/256/1,000 lights) measures it ([Lighting](lighting.md#what-the-lighting-does-not-cover)) |
| Shadow atlas (`shadowAtlas`, `SPOT_TILE_MIN`/`MAX`, `FACE_TILE_MIN`/`MAX`, `ATLAS_HOLD_FRAMES`, `atlasViewsAFrame`, `ATLAS_REDRAW_SHARE`, `ATLAS_DUE_TEXELS`) | One 16-bit depth texture per renderer, side by quality level (2,048 / 4,096 / 8,192); spot tiles 128–1,024, point and area faces 64–512; a size held 30 frames; 2 / 3 / 4 views (tiles) drawn a frame at most (as many a second above 60 Hz, two a frame at least; one that all its casters are drawn into counts as three), and half the atlas's texels; a view is due once what moves in it can have gone a texel of its tile, and those that look most wrong on screen go first | `three-adapter/src/shadow-atlas.ts` | A quality budget: lights largest on screen get the larger tiles, one without room lights unshadowed. Each view is a pass of its own on the page's thread, however small its tile, so a frame's work is bounded by their number. In a town there is always more due than that (people, banners and cloth by a few lamps), and a shadow that comes a frame or two late under a lamp is not seen |
| See-through subjects (`SEE_THROUGH_SUBJECTS`) | 4 per view, the nearest to the camera kept | `project-model/src/see-through.ts` | One fixed uniform array in every shader that carries the mask: more subjects never recompile; what it costs is in [Rendering → See-through](rendering.md#see-through) |
| Perf check (`CAP_MISSED_SHARE`, `CAP_MAIN_REGRESSION`) | At the 60 Hz cap: at most 10 % of the frames miss a refresh, main-thread CPU per frame at most +60 % over `tests/perf/village-baseline.json`, either renderer | `tools/perf/village-run.ts` | See [the frame-time gate](#performance) above; re-record with the command there |

Switches, for comparisons (on the editor's URL they are passed on to Play;
on an export's URL they apply directly):

- `?batching=off` — no automatic instancing and no static merging: one draw
  per object;
- `?merging=off` — instancing kept, static merging off (Play's renderer
  diagnostics count the merged cells under `batching.merging`: `cells` drawn,
  `viewDrawn` those whose view draw holds triangles, `merged` objects; Static
  objects in view with `viewDrawn` at 0 draw only their shadows, and this
  switch is the comparison);
- `?atRest=off` — only objects marked Static count as static. Without it Play
  and exports treat a scene's model as static too when nothing on it or above
  it moves it or may (no script, animation, body, mover or network component;
  not one spawned or kept loaded): it is merged and its shadow kept. One that
  another object's script moves all the same counts as moving from then on.
  Lighting reads the mark alone, so mark what a bake or the surface cache is
  to hold;
- `?turns=off` — everything is looked at in every picture. Without it what is
  at rest is looked at in its turn on a fast display (whether a material, a
  mark on a wall or a texture's sharpness is another): in every second picture
  from 48 a second on, in every third from 72, in every fifth from 120. A
  change is seen 42 ms late at most, and what goes on changing in every
  picture. `?turns=3` gives turns in
  three pictures whatever the rate;
- `?ownRecordings=off` — an object that is drawn by itself and stays as it is
  is drawn by its own calls in every picture (a comparison; WebGPU's pictures
  with the depth pyramid record it once);
- `?transparentRuns=off` — every see-through object is a draw of its own
  (a comparison; WebGPU's pictures with the depth pyramid draw them in runs);
- `?effectRuns=off` — every system of every playing effect is a draw of its
  own (a comparison; the pictures of effects that follow one another from far
  to near are one draw; needs `transparentRuns`);
- `?sharedSort=on` — the particles of all effects that blend are put in order
  by one pass of the graphics card, not some for each effect (off unless asked
  for);
- `?vertexPacks=on` — a model's points, normals and texture places lie in one
  buffer on the graphics card (off unless asked for; `split`: the points in one
  of their own);
- `?shadowcache=off` — the sun's whole shadow map drawn every frame;
- `?groundDepth=off` — a voxel world's near ground and walls no longer go into
  the depth before everything else of a picture is drawn (a comparison: what
  stands behind a wall is then shaded for nothing);
- `?casterPacks=off` — what casts a shadow that moves, from the sun or near a
  lamp, is a draw of its own each (a comparison);
- `?sunReach=near` — the sun's maps take what stands up to 20 m toward the sun
  (100 m without it), so houses farther up a street do not shade it, and what
  may move (a door, a crate) is drawn into the map every frame, however long it
  has stood still (a comparison);
- `?shadowView=off` — the map with the moving casters drawn whole every frame,
  instead of only the part of it the view looks up (about a third in a
  street view; `renderer.shadowMaps.viewShare` in the diagnostics);
- `?staticReach=sphere|box` — the sun's cached map drawn again for every
  change whose sphere (`sphere`, which also keeps the map's depth place on
  its step grid) or box (`box`) lies within its reach, instead of only once
  the followed shadow square reaches the change (a comparison);
- `?threads=off` — the simulation on the page's main thread (a debug
  switch; also a play's `threads` and the `sim_thread` setting);
- `?textures=all` — every texture the game has opened is read to its full size
  in the background while the card has room, not only as sharp as it is seen
  (WebGPU; a comparison);
- `?frameRateCap=none|30|60|120` — pins the frame-rate cap;
- `?lateCopies=same|tight` — on the depth pyramid's occlusion path, copies
  uncovered this frame (a prop behind a corner you round) are drawn in this
  frame's second pass (`same`, every copy set handed to the renderer twice),
  instead of by the next frame's first pass; `tight` keeps the frame late but
  does not grow the test by the camera's travel. Diagnostics: the late copies
  a frame under `occlusion.copies.late`;
- `?probes=off` — draws without the probe grids (the flat ambient light);
- `?paint=off` — draws without vertex paint (models, instance copies,
  generated walls and roads as if unpainted);
- `?seethrough=on|off` — see-through round the camera's target on or off
  over the project's setting (its look and cost, by comparison; `off` also
  builds the shaders without it, as a project with the setting off);
- `?quality=<id>` — pins a quality level;
- `?ao=off|ssao|gtao`, `?renderScale=0.5…1`, `?dynamicResolution=on|off`,
  `?sharpPixels=on|off` — pin the render settings over the project's (an export's URL; the perf
  harness's `--switches`);
- `?upscale=bilinear` — a render scale below 1 upscaled with plain bilinear
  filtering instead of FSR 1;
- `?taau=0` — the look's own FXAA or SMAA (and FSR 1 under a render scale) where temporal upscaling
  would draw; `?taau=motion` shows each pixel's motion instead of the picture
  (0.5 grey still, more red moving right, more green moving up);
- `?slowFrames=N` — dynamic resolution counts the first N seconds' frames as
  two frames slower than they were (a forced overload: the scale steps down,
  and back up after);
- `?simDelayMs=N` — slows the simulation worker by N ms a frame (tests of the
  pipeline);
- `?buildKeep=N` — holds a released node program or pipeline N ms (0 to the
  default 30,000) for a re-bake to reuse, then releases it (leak tests read
  the renderer's counts back sooner). At the default, the 512 node programs
  and 256 pipelines let go last stay on: the programs until the second scene
  let go since, so what a loading screen made is there when it is first seen;
- `?workers=off` (editor only) — the editor's jobs inline.

`node tools/perf/run.mjs village --switches 'batching=off,merging=off,shadowcache=off,threads=off'`
measures the export again with each switch in the same browser after its own
run (each one's share).
`--vsync --busy 5000 --switches 'frameRateCap=60,frameRateCap=30'` measures what a
frame-rate cap saves: busy time per second of the page's main thread, its
workers and the GPU process (a Chrome trace; three's pass timestamps include
the waits between passes, so they do not measure GPU busy time at a capped
rate).

**What the view draws that no pixel shows.** `--oracle` (village and level
runs) ends each export run by drawing the view once more with an id per
drawable, instance copy and merged member, and counts the ids left with a
visible pixel: the share of draws, items and triangles that are hidden (the
most occlusion culling could save), by kind (instanced, merged, single,
transparent); then it leaves the wholly hidden draws out of the view and
measures the frames again (what an ideal culling of whole draws saves).
`--view street` (the village and the outdoor level classes) and
`--view valley` (the level classes with a terrain) also export the same
build seen from an occluded view at eye height and measure it after the
open view, with the oracle (`node tools/perf/run.mjs level --classes area
--view street`). The oracle counts per item, so a draw with one copy in
sight counts as drawn; transparent items are counted over the opaque depth
only (one hidden behind another transparent one counts as hidden).
`--switches occlusion=hiz` (WebGPU) measures
the same page again with occlusion culling on, `occlusion=off` with it off
where a project turned it on ([Occlusion culling](occlusion.md)).

<a id="meadow-class"></a>
**The meadow class and the grass density sweep.** `node tools/perf/run.mjs
meadow` builds the meadow class (`tools/perf/meadow.ts`: a 1 × 1 km terrain
of rolling hills wearing the level classes' four-layer material, blended by
48 painted patches, and one ground-cover rule of tall blade clumps over it —
a generated stand-in of about 60, 20 and 6 triangles a level, 8 clumps a m²
out to 60 m, thinning on the other layers and on steep ground) and exports
it with its grass and without, each measured on both renderers at the
display's 60 Hz cap (always: uncapped runs throttle). Then it sweeps grass
density on the GPU: a plain three.js page (`tools/perf/bare/grass.js`)
draws the same heights and clump in rings round the camera (density, reach
and level per ring), every clump placed in the vertex shader from its
instance index, the patch it falls in and a heights texture, one draw per
ring. The log ends with the budget proposed from the sweep: the heaviest
config that held the cap, at most half the triangles of the lightest one
that missed it (`--safety`). `--density`, `--cover-distance`, `--sweep
id,…`, `--no-export` and `--no-sweep` narrow a run; `--grass template`
covers the meadow with the 3D starter's grass asset instead of the stand-in
(one rule per clump piece, the density shared). `--wind S` sets the
scene's wind, `--wind-zone` adds a calm zone ahead of the camera, `--walker`
a box walking through the grass as the view's subject (`--walker-strength`,
`--walker-radius`, `--walker-speed`), and `--clouds C` puts the scene under
the physical sky with that cloud cover. GPU timestamps at the cap follow
the GPU's clock, which the governor lowers until the passes fill most of
the frame, so runs log the clock (`gpuClock`) and pass times are compared
at full clock (ms × clock ÷ max); the sweep is read by frames at the cap.

The ground cover target: `meadow --grass template --wind 3 --walker
--clouds 0.6` (Iris Xe, 1920 × 1080, at the cap) holds the cap on both
renderers (p95 16.7 ms, no missed frame in three rounds), with 13 cover
draws (budget 64), cover's main thread about +0.5 ms over the bare ground
(budget 0.5 ms; met within the runs' ±0.1 ms noise) and WebGPU GPU 13.0 ms
at full clock (the ground alone 5.8 ms). The split, by switching parts off: the grass's vertices and
rasterising about 2.4 ms, its fragments 3.3 ms, its received shadows
0.9 ms, the sky dome 0.65 ms. Cover rules, wind and bending: [Ground
cover](voxel/scatter.md), [Wind](environment.md#wind).

<a id="look-scenes"></a>
**The look-reference scenes.** `node tools/perf/run.mjs look` builds four
small scenes that test a lighting model (`tools/perf/look.ts`): a block room
lit only through its door, a generated house under a low sun, a closed
corridor of ceiling panels and a wall strip (soft spots and a row of point
lights standing in for rectangle and line lights), and an emissive sign on
hilly terrain at night. Each is baked in the editor ("Bake lighting",
timed; `--no-bake` keeps the lights realtime and bakes
nothing), exported, measured on both renderers at the 60 Hz cap and
photographed (`--shots DIR`, `--shot-prefix P`). `node tools/perf/run.mjs
gpu-features` lists what the host's WebGPU adapter offers in the same
browser: features, limits, WGSL language features and which storage-texture
formats compute can read, write or read and write. The lighting phase's cache spike (a block room) was archived with block
layers.

**Instance sets cast no shadow unless they say so.** An instance set's
`castShadow` is off when absent (the Inspector's "Casts shadows" on an instance
set; `setComponent instances … castShadow: true`). Older engines had instance
sets cast the sun's shadow by default, so an existing game's foliage, scatter, rocks
and trees placed as instance sets stop casting unless the set turns it on;
boxes and models still cast by default.

**Instance sets' shadows are cached.** A set that casts, and that nothing
moves, is drawn into the sun's static shadow map (drawn again only at a step
of the camera, a turn of the sun or a change in its reach) and not into the
map drawn every frame ([Instance sets](instance-sets.md#instance-sets): a
set's shadow and refresh). What it still costs every frame is its draws in the
main passes, one a mesh and level of each model and set; on the bench town
(about 270 sets, low, Iris Xe) those are about 15.6 of 28–31 ms of page a
frame, and each drawing of the static map with every set in it about 12.5 ms
(about 48 a minute at a walk, most at the camera's steps). Fewer, larger sets
of the same model draw cheaper than many small ones.

**Runtime and simulation.** The fixed step does not allocate per
entity: the step's backup and the committed state are reused copies that are
overwritten in place (one pass over index-aligned arrays), the motion segments
are numbers (the frozen segment objects are made only when a module asks for
one), and the state views, step contexts and script contexts are made once
per module, phase and script instance and read the step's values live. Intent
checks, action frames, timers, trigger events, messages, trigger decisions and
the committed game view avoid per-step collections; the
physics port visits only its one-way and moving colliders. Garbage per steady
step is a constant 13–60 KiB whatever the size (what is left: Rapier's JS
glue, the physics results and scripts' own intents; per-entity copies once
cost ~1.4 KiB an entity), and a 16 000-entity step takes ~1.4 ms. The render
side reads the interpolated transforms through `forEachInterpolated` (reused
arrays; no per-frame copy of every transform) and the host reads the
committed game view without copying it each frame. The per-step intent cap
grows with the script instances (see
[Engine limits](tuning.md#engine-limits-constants)). `tests/perf/alloc.test.ts` (always on; needs
`dist/`) builds the medium benchmark and fails when its steady step allocates
64 KiB or more; `node tools/perf/run.mjs --surfaces sim` measures every
class, and the sim child's `profile` input (tools/perf/sim.ts) writes the
steady loop's allocation sites.

**Large projects in the editor.**

- *Play of a large project.* The editor gets `play.started` over its
  WebSocket, whose messages are at most 1 MiB. A runtime snapshot that does
  not fit (a few thousand entities and up) is not sent inline: the message
  carries a reference, and the editor fetches the snapshot from
  `GET /api/v1/projects/<id>/play/<playSessionId>/snapshot` (owner token)
  and hands it to the preview. If that fails, the editor shows the
  error and the play stops. Nothing waits silently on the frame bound: an
  oversized change record makes the editor re-read the project instead, and
  any other oversized message is dropped with an entry under Problems.
- *Changes on the socket.* A `mutation.applied` carries the change without
  its "before" side (the HTTP result and the undo history keep it), and a
  change to a keyed list (materials, animators) carries only the items that
  changed plus the order, so one material edit in a project with 500
  materials is one material on the wire. When linked prefab copies change
  (a copy edited, its prefab edited, a copy deleted), the change also
  carries `assembled`: only the copies' objects that differ, whole, and the
  ids of those that are gone.
- *The editor's projection* updates incrementally: a change replaces only the
  entities it touched, the Hierarchy rebuilds its rows only when the tree's
  shape or names change and draws only the rows in view (above 400 rows),
  and the editor's panels keep what did not change, so a transform edit does
  not redraw every panel. The Scene view syncs only the changed objects
  (below).
- *Commands.* A command runs against its one scene; only that scene's file
  (and, when content changed, `content.json`) is written, in the one-item-per-
  line layout above. Unchanged scenes are no longer re-serialized to find out
  they did not change.
- *Thumbnails.* The cache keeps its per-project count (a write no longer lists
  the cache) and answers revalidation (`ETag` / `If-None-Match`) with 304.
- The editor bundle uses React's production build.

**Editor workers.** Heavy editor jobs run in a worker
(`dist/editor/editor-worker.js`, loaded next to the editor page on first
use), so the page keeps answering input while they run:

- *Asset thumbnails:* the model is still drawn on the page (the loaded models
  live there), but the PNG is encoded in the worker from a snapshot of the
  canvas instead of a synchronous read-back.
- *Instance set scatter:* the placements are computed in the worker.
- *Problems tab:* the diagnostics of graphs and graph materials (the kind's
  rules and the material compiler's problems) are computed in the worker and
  appear a moment after an edit. The open graph editor checks its own graph
  on the page.

Every job gives the same result on the page: add `?workers=off` to the
editor URL (like `?renderer=webgl2`) to run them all inline. The editor does so by itself when the browser has no
`Worker` or `OffscreenCanvas`, when the worker script does not load (it is
not tried again until the page reloads), when a worker stops during a job,
and — for the bake — when the worker's canvas gets no renderer. The editor
page needs no extra headers for this (no SharedArrayBuffer is used).
`tests/editor-workers.test.ts` checks the jobs across a real worker boundary in Node; the main-thread long tasks in a real page are not measured by any test.

**Rendering.**

- *Automatic instancing.* Play, exports and the Scene view draw repeated
  objects together: boxes, and the meshes of placed models, that share a
  geometry, a material and their shadow flags become one instanced draw
  (boxes of any size share one unit box scaled by their size; boxes with the
  same colour or surface values share one material). Nothing to set up and
  nothing changes in the picture: every object stays an object — selection,
  picking, the gizmo, bounds, bakes and per-object looks (the selection
  tint, a look override, a fade, a lightmap, per-object graph material
  parameters) work as for any object; an object with its own look is drawn on its
  own. A group needs two members, or four of a static object that may merge
  with its neighbours instead; transparent objects are in none (see
  the next point), and those with morph targets but no bones are always drawn on
  their own. On WebGPU copies out of view are left out one by one; on WebGL 2
  detailed geometry (256 triangles and up) is grouped per 64 m cell, so
  off-screen parts are still culled. Characters are grouped too, copies of a model and the parts they wear,
  faces and all ([Crowds](animation.md#crowds)).
  `?batching=off` on the editor, Play or export URL draws one object per
  draw call (for comparisons).
- *Glass and other see-through objects* have to be drawn from the far ones to
  the near ones, or what lies behind a pane is drawn over it. On WebGPU, those
  that share a material (whatever their shapes) are drawn together all the
  same wherever no other see-through object covers their place on the screen in
  between: a street of windows is a few draws, and the picture is the one of a
  draw each. One that moves is a draw of its own until it rests, and so is one
  behind which a see-through subject may stand; one with 2048 triangles or more
  always is. Let panes share one material: a second one for the same look keeps
  them apart. Particle effects are not drawn together: each layer of one lies
  over the others. They are drawn in their turn with the glass by where the
  middle of their bounds is.
- *Instance sets* are drawn in chunks of about 2048 copies (at most 64 per
  set by count, 256 when also split by extent; see
  [Instance sets](instance-sets.md#instance-sets)): chunks out of view are
  culled, and a model with levels of detail draws each chunk at the level
  its distance asks for.
- *Render on demand.* The Scene view draws only when something changed: an
  edit, a camera move, a selection, an arriving model or texture, an
  animated material (wind, water) or a playing effect preview. Left alone it
  draws nothing (three's own animation-frame tick still runs, drawing
  nothing). After an edit it syncs only the objects the edit touched.
- *Play is not paid for twice.* While the Game view is in front the Scene
  view draws nothing at all, animated materials and effect previews
  included; shown again (its tab during Play, or after Stop) it draws from
  the next frame. A Scene view lent to an editor window's preview pane keeps
  drawing there.
- *MSAA is the quality level's choice.* The environment's (or the player's)
  quality level decides: the engine's levels draw with it where no post
  stack anti-aliases, and a project's level says with `msaa` (a post stack uses its own
  anti-aliasing instead). The Scene view follows the project's level with the
  editor lighting too, and Play applies a player's level also in projects
  without an environment.
- *Textures.* Decoded textures get mipmaps (three's default trilinear
  filtering); imported GLB files may carry KTX2/Basis textures (read by the
  importer and transcoded in the browser). The backend encodes PNG/JPEG
  textures to KTX2 on import and packs texture arrays; see
  [KTX2 textures](assets.md#ktx2-textures).
- *What the view reports.* The Scene view's canvas carries `data-frames`
  (frames drawn), `data-draw-calls` and `data-triangles` (the last frame),
  `data-batches` (instanced groups, objects drawn through them, marked
  objects drawn alone), `data-msaa` (samples) and `data-sync` (what the last
  sync touched). Play's diagnostics (`tl_diagnostics`) carry `batching` and
  `frame` (draw calls, triangles); an export's canvas carries
  `data-tl-draws` and `data-tl-msaa`. The harness adds the Scene view's
  frames while idle and its draw calls while orbiting.

**Memory.** What is opened and closed again gives its memory
back: an editor session with many tab, preview and Play round trips, and a
game that loads and unloads scenes or spawns and destroys objects for a long
time, stay at the memory they started with.

- *Closed windows and previews* (the editor window's preview pane, which
  draws materials, effects, models with their animator, timelines,
  conversations and UI documents, and the asset preview) release their
  renderer at once — also the WebGL context or the WebGPU device (browsers keep up
  to ~16 WebGL contexts and then drop the oldest, which could be the Scene
  view's) — and nothing keeps the closed pane reachable.
  Switching the renderer backend (the project setting) replaces the Scene
  view's canvas the same way.
- *Play stop and new Play snapshots* release the game's input listeners, its
  sound (the audio context, looping sounds, music) and the page listeners; the
  simulation worker ends with the play.
- *Scene unloads, level restarts and destroyed spawns* release their objects
  in the renderer (render objects, shadow maps, instancing buffers, per-object
  material copies of fades and look overrides) as well as the objects
  themselves; a project material's built copy goes with its last object.
- *The Scene view* releases what a closed editor scene or a removed object
  used (also lightmapped material copies) and the edit-mode effect preview's
  material holders.
- Three.js itself keeps a few GPU objects until something disposes their
  geometry (buffers the node system made for instanced copies, the buffers
  the near ground and copies' shapes are drawn from together, the render
  contexts of a rebuilt post stack) and would free buffers a disposed
  geometry shares with others; the engine releases these explicitly through
  the renderer's internals of the pinned three version (guarded: another
  version would only lose the early release). Left to the garbage collector
  they would come back when the browser's own heap fills, however full the
  graphics card is.
- *The pools copies are drawn from* grow to twice what is in use when a scene
  comes in, and keep their size: scenes that come and go reuse it.

**The long play** checks it for a game (`node tools/perf/run.mjs long-play`;
`--help` lists its options). A game built on the 3D starter is played lap after
lap. A lap carries the character 942 m round a hilly voxel world, so ground,
grass and far view stream in and out; it loads and unloads a second scene
(props, lamps, figures, a fire), spawns and destroys 40 copies of a prefab,
leaves effects, sounds and marks on the ground behind, opens and closes an
interface document, asks for a path, digs a pit and fills it, and saves a
value. Every lap does the same and takes back what it made: once the streaming
rests and the garbage is collected, the game must hold what it held a lap
before.

Looked at after each lap: the heaps and buffers of the page and of its workers,
DOM nodes, listeners, audio nodes, graphics buffers and textures, the
renderer's geometries, textures and programs, and what each system says it
holds. A heap is counted without its compiled code, which the browser makes
more of for as long as a game runs. Graphics memory is counted twice, as *held*
and as *dropped*: what the garbage collector took because nobody freed it,
which comes back only when the browser's own heap fills. The first two laps are
left out, and the others are compared as if as many chunks of ground stood at
the end of each (`tools/perf/long-play.ts`). A counter **creeps up** when
nearly every later lap stands above nearly every earlier one, it still rises at
the end, and its line rises over the compared laps by more than it may: 1 MiB
of a heap, a quarter of that where a system or the graphics memory is counted
exactly, 2 of a number of things. The run then ends with exit code 1 and says
by how much a lap and an hour; of a heap also which kinds of objects there are
more of after every lap, and of the page's and the graphics memory which calls
made them. Frame times, compiled code and the browser's processes are told with
their trend and never fail it.

- GitHub plays ten laps every night after a change
  (`.github/workflows/long-play.yml`); a red night opens an issue.
- `--dir EXPORT --every 60` watches any other game's export, left to itself,
  with a look every minute in place of a lap.
- `--snapshots DIR` writes the page's heap after the warm-up and at the end:
  the Memory panel of Chrome's DevTools compares the two.

**The work of a frame** (`node tools/perf/run.mjs frame-work`; `--help` lists
its options) shows whether a change made a game's frames dearer. It plays two
laps of the same game at each quality level and counts, frame by frame, what is
asked of the graphics card (`tools/perf/frame-work.ts`): passes and the pixels
each may draw to, draws, compute dispatches, bind groups, bytes written,
uploaded and copied, buffers and textures made, and the programs built, with
those a frame had to wait for. A frame's time says little on a machine without
a graphics card, or on one that is busy; these counts say the same everywhere.
They do not see what a draw covers inside its part of the picture, what its
program costs for a pixel, or the processor's own time: a dearer shader or a
slower script changes none of them.

With `--check` they are compared with the level stored for each quality
(`tests/perf/frame-work/`), and a run that is dearer ends with exit code 1:

- a frame's usual work where the camera stands and nothing streams,
- its mean over the second lap,
- the most of all but one in a hundred of that lap's frames: what is meant to
  be spread over frames and is not shows here,
- the programs built by the end of the first lap,
- the programs a frame waited for, which must be none: each is a stutter.

A level holds the counts of several runs side by side, for what a frame gets of
the ground depends on how fast the machine makes it. A count is dearer when it
is over the most of them by more than 15 % or twice what they are apart,
whichever is more, and a little on top for the counts that are next to nothing:
64 workgroups, 16 KB, 1,024 pixels, one of anything else. One as far below is
told and fails nothing. A run with a dearer count is played once more, and only
what is dearer in both plays is a fault: now and then a machine makes a frame
dear that the game does not.

Drawn in software a frame takes a third of a second, and a page that late does
at once what it would have spread over frames. So the page has a clock of its
own there on which a frame comes every thirtieth of a second and drawing takes
no time (`tools/perf/steady-clock.ts`). After a walk ground still comes in for
about a thousand frames, most of it never seen (rock, air, the heights of
ground far off), and the sun's shadows are worked out again for it: the frames
that count as standing begin when nothing comes any more. Both plays draw
nothing while they wait for that (`tools/perf/undrawn.ts`), which takes a tenth
of the time.

- GitHub counts every night after a change, beside the long play; a red night
  opens an issue for that quality level.
- Where a frame is meant to cost more than it did (a new effect that is on by
  default), store the level anew with the change that raises it. Start the
  night's workflow by hand on the branch with *levels*: it counts six times at
  each quality level, or at the one chosen, an hour at the longest. Give the
  reports it leaves (`frame-work-<time>.json`) to
  `frame-work --store A,B,…`: the level is compared with runs of those
  machines, so it is of them too.
- A saving's level is stored again the same way, or a later rise hides under it.

The editor's own round trips (document tabs, previews, Play started and
stopped) have no test: the archived `archive/tests-e2e/memory.e2e.ts` did each
20 to 50 times. The Scene view's canvas carries the renderer's counts in
`data-memory`, and Play's diagnostics (`tl_diagnostics` renderer.gpu) the same,
so a leak shows there.

**Scale bench.** A project of a full game's size — 10,000 voice lines
(Ogg Opus, 1–15 s), 1,000 other sounds, 5,000 textures, 2,000 models, 5,000
prefabs, 2,000 materials, 300 scenes, 2,000 voiced dialogue lines — is
generated deterministically (`tools/perf/scale-generate.ts`) straight into the
backend's on-disk format, every file distinct and every asset record the one
the backend's own inspector makes from its bytes. The bench
(`tools/perf/scale.ts`) opens it with a real backend and the editor in
Chromium and measures the open, one command's latency (a scene edit and a
content edit), the Play start, 50 scenes loaded and unloaded one after
another (load times, heap, graphics objects, asset bytes read, the backend's
resident set), a 500-line voiced dialogue played through (each line's start
to its voice playing, and the silence between voices) and the export (time,
files, bytes, the exported page's first frame). It also checks the game
folder's files (`files`), drives the editor at that size (`editor`: open to
usable, a scroll through every tile, a picker search, a placement, a line's
voice, and the project window labelling and moving 1,000 files and undoing
both), loads the labelled assets through a script's handle and releases them
(`handles`), and, when named, imports a folder of new voice files (`import`)
and streams large KTX2 textures under a small budget (`stream`). The
renderer that drew Play is in the report. A step that cannot be taken
records why (a refused open, a Play build that fails).

```sh
npm run build
node tools/perf/run.mjs scale --preset full --gpu        # the full size (about 25 min today)
node tools/perf/run.mjs scale --preset small             # a few of each (seconds)
node tools/perf/run.mjs scale --factor 0.1 --lines 200   # the full size × 0.1
node tools/perf/scale-summary.mjs ~/.cache/thirdlight-perf/reports/scale-*.json
```

Presets: `full`, `caps` (every kind at the count caps older engines had), `half-caps`,
`small`, `starter` (the 2D starter template, nothing generated). Options:
`--steps files,open,commands,editor,import,play,walk,handles,dialogue,stream,export`
(export last: it stops the backend), `--import N`, `--stream N --budget MB`,
`--walk N`, `--lines N`, `--commands N`, `--seed N`,
`--renderer webgl2|webgpu`, `--gpu`, `--keep`, `--out FILE`.
The generated project is kept under `~/.cache/thirdlight-perf/scale/<preset>/`
and copied for each run. `tests/integration/count-caps` (in the check) runs
the files, open, commands and export steps over HTTP on a project over every
old count cap; Play and the walk of that project are not checked by a test.
