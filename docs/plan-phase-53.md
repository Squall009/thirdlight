# Plan — phase 53: the performance pass

**Status: APPROVED 2026-12-10** by the owner's delegate, the independent reviewer (the owner answers no plan question
this phase; its changes are in §3–§6 as it wrote them, §7). First approved 2026-12-06 by the owner (§6 q1–q5 with their
defaults; 53.0 first as the baseline, then 50, 51, 52, then the rest of 53); 53.0 done then. Branch `phase-53` from main
38f60d95 (52 merged and deployed); merged into main and deployed at the close (owner, 2026-12-10: no stop). Written
from a read-only survey of main 7f4c8625 (49g merged); §2e re-reads it at 38f60d95. Roadmap item 12, numbered 53 here: "Post-stack performance, then the performance pass
over the whole voxel world from the numbers every phase recorded (it also revisits occlusion culling on WebGPU: D282,
D286), starting from the measured list in `docs/perf-recommendations.md`", with the roadmap's edit-time costs of
props and plants (D860, D857, D858, D797).

## 1. Where this comes from

The survey, with every performance-list row, the cost rows of the audit, a table of the newest number a pass and its
source: `~/.cache/thirdlight-plans-50-53/survey-53-performance.md`. **Read it before building anything.** It ran and
measured nothing: every number below is from a doc or a kept log.

Rules that hold throughout: the floor GPU is the Intel Iris Xe (low at 720p upscaled, capped at 30 Hz, page 1,536 MiB
and GPU 2,560 MiB); medium and high are reported as pass shares and "unverified on target hardware"; measured at the
display cap, never uncapped; performance is recorded, never gating; this host is shared, so a number is a baseline.

## 2. What the survey found

### 2a. The newest numbers at low (town orbit, 49g's close, 2026-12-05)

From `~/.cache/thirdlight-logs/gate-phase-20261205-050956/perf-report.md`: one round, host load 9.

| Measure | Reading | Budget at low |
|---|---|---|
| GPU near | 2.24 ms (5.91 at 49f-c, with the light volume's read) | render 18.33 ms |
| GPU far | 3.46 ms | render 18.33 ms |
| GPU shadows | 0.73 ms | lighting 6.67 ms |
| GPU post | not readable (−1.63 ms) | other 4.00 ms |
| GPU frame | 11.06 ms; 7.6–23.3 ms at one commit (list row 50) | 33.3 ms |
| Page thread | 7.79 ms a frame (draw submit 4.73) | render 8.33 ms |
| Simulation thread | 77.5 ms a frame | scripts 8.33 ms, voxel streaming 6.67 ms |
| Page heap | 609 MiB | 1,536 MiB |
| GPU memory | 958 MiB | 2,560 MiB |

### 2b. Three things the numbers say before any tuning

- **The post stack has never been measured.** Its reading is negative in all twelve kept phase reports, because
  hiding the stack costs more than the stack (D661, open). The phase named for it starts with no number.
- **The simulation thread went from 3.5–5.0 ms a frame (47c, 48) to 105–108 ms (49b, 49f-c) and 77.5 ms (49g), and
  no doc records it.** The spans are `gameplay blocks` (48 ms mean) and `voxel streaming` (17 ms). The page still
  holds 30 Hz. The cause was not traced by the survey.
- **The GPU frame reading is not repeatable** (7.6–23.3 ms at one commit), and no travel run exists after 47b.9. A
  change under about 1–3 ms cannot be judged on this host.

### 2c. The largest recorded costs

1. The simulation thread, as above (logs only; cause unknown).
2. Cover's first draw: a 949 ms frame and two over 100 ms at 150 m/s (D844; phase 50's 50.6 if it runs first).
3. See-through on voxel cells: +3–5 ms `near` at a room camera (D950).
4. The longest simulation frame crossing a town of grids at 150 m/s: 223.9 ms (list row 7).
5. The light volume's per-pixel read: about +2 ms `near` at least, up to +8.8 ms (rows 3, 17); medium and high only
   since 49g.
6. Kit pieces across chunks: about 1.5 ms GPU (row 31).
7. A moving sun redrawing the static shadow map: 1–1.6 ms GPU, at low too (row 18).
8. The depth pyramid on voxel worlds: +0.6–1.2 ms of page time (rows 19, 32); `auto` turns it on wherever a far
   field draws, so every number above includes it.
9. Play's counts settling at 25–36 s, up from 9–16 s (row 52); grids filling in 10.4–13.8 s against 8.5 s (row 9).
10. Edit time: 311 s of plant tiles before D857's fix (D860), 12 s for a first material change, 5.2 s for a first
    1 km² forest, +8 ms a command (D797). Memory: up to 300–500 MiB of CPU copies in the editor (row 36); the far
    field at 473.7 against 384 MiB (D871).

### 2e. What 50, 51, 51b and 52 changed (re-read at approval, main 38f60d95; read §4 with it)

The full re-read with file:line at 38f60d95: `~/.cache/thirdlight-phase53/work/plan/reread.md`. The plan was written at
7f4c8625 and approved at d0cd9c0e; 194 commits and 342 files under `packages/` and `tools/` came since.

- **Stale lines.** §2a is 49g's reading; 53.0's before table (§9) replaces it, and §2b's first two points are done
  (D661 fixed 52c57d1d: post 0.99 ms at 53.0, 1.13 at 51b and 52; the simulation 77 → 6.3 ms, 7d7ad3e3). The survey's
  lines moved: `GPU_PASS_CATEGORIES` `quality-levels.ts:724` (nine: `plants` 50, `fog` 51), `GPU_PASS_BUDGET` `:733`,
  `FRAME_BUDGET_BY_TIER` `:684`, `MEMORY_BUDGET_BY_TIER` `:950`; `measureGpu` `gpu-measure.ts:269`; `FRAME_SLICE_IDS`
  `frame-arbiter.ts:27` (sixteen: `impostorBake`, `fogWindow`); `buildPostPipeline` `environment-nodes.ts:360`, the
  scene's outputs `:401-406`; the exposure meter is 16 × 8 (`exposure-meter.ts:44`), not the survey's 128 × 64.
  `tools/perf-report.mjs:21` lists seven categories, a second copy of the list without `plants` and `fog`: the phase
  run's report cannot show them.
- **D-rows.** D844 is fixed (50.6): 53.4's "D844 here" is void. D857 is fixed; its rest (a material list a tile) is
  still 53.7's. D282 and D797 were superseded into perf rows 22 and 13 (the items cite the rows). Open: D286, D858,
  D860, D871, D950; 52's D1300–D1302, D1304, D1305 (D1303 superseded: the host).
- **New foundations an item names, never rebuilds.** The resolved draw block `resolveVoxelWorld(c, level).draw`
  (`project-model` `voxel-world.ts:328`, `voxel-draw.ts:33-144`: every ring, the cover reach, `propCellsLevel`, the band
  end, `fadeS` 0.25 s, the band share 0.1, the pieces' end, `objectDrawEndM`): a distance a 53 item tunes goes through
  it. The GPU measure by ring (`GPU_PASS_RINGS` `quality-levels.ts:747`: level 0, mesh rings, pieces, fine and coarse
  bricks, stamped, cover; `--gpu-by ring`), readings inside the categories. The plant band and its fade copies
  (`part-fades.ts:31`, the presence word in `copy-rows-rule.ts`, `stamped-draw-cut.ts:138`; the page re-checks the
  plants' draw every 0.25 m, `voxel-plants-draw.ts:161`). Far cache format 6 (`far-tree.ts:49`, V2): an optional 53
  format step would be 7. The device rule (`quality-device.ts:84-92`): Intel integrated graphics start at low, so this
  host's editor and pictures draw at low (D1301 comes from it).
- **Counts.** GPU categories 9, rings 7, frame slices 16, memory entries 21 (53.0's table lacks `impostors`,
  `fogWindow`, `fogPresence`); the picture list holds 104 ids at its bound (`picture-list.test.ts:13`), in 17 runs.
- **Under the items.** 53.1: fog's march (51) and the fog volumes are post stages (`environment-nodes.ts:422-431`) with
  51b's lamp reads, so `post` holds them where gas draws, as `fog` does too (the categories overlap; the town has no
  gas). Post-taau, the motion target and the meter did not change. 53.2: see-through is unchanged. 53.3: the light
  volume is unchanged; the static shadow map redraws past 0.05° of sun (`cached-shadow.ts:70`), and since 52 also at
  each stamped model's fade start and end (`batching.ts:319`). 53.4: the streamer, ring and batch files changed in 52
  (mesh rings, one mask); 53.0's travel run predates them and is retaken as the before. 53.5: the pyramid is still
  asked for by the far field only; impostors, stamped models and cover rows are now in the culled table (more
  occludees). 53.6: far caches carry V2's coverage on leafy worlds (watch farGpu at high: 377.9 of 384 MiB before);
  the demo's memory was never read. 53.7: the backend plant-tile path is unchanged; the far jobs now read plant
  tiles. 53.8: impostor bakes and the fog window fill join the start; every model and plant fades in when a world
  opens.
- **D1305's likely mechanism** (inferred, for 53.0c): at low and medium the scene pass draws two outputs (`output`,
  `velocity`); three gives a program an output only for a texture of that name in the current target, so a pass that
  draws into a target of its own while the scene's outputs are still set builds an empty `OutputType` and its context
  is dropped. `compileIntoTarget` (`environment-nodes.ts:971-1027`) holds the scene's outputs across the precompile;
  the far field's palette draw (`voxel-far-palette.ts:132-137`, started between frames when the far looks change) sets
  its own target and never clears the outputs (fits "only once the far field draws"); the exposure meter, cookie
  decode, sky probe and decal pages draw the same way.
- **The phase run** (52's, `gate-phase-20261209-175457`): 5,565 s: pictures 4,129 (forest 1,800, cut at its limit;
  editor screens 706; day 416; water 314; cover 229), units 661, perf 621, lint 99, build 27, boot 26. Placed and
  undone every run: forest, cover, water, the stand, fires, cards, far glow, fog, indoor fog, 128 lamps, the editor
  screens' water, fog and map set. `loadAreaCached` (`tools/voxel-bench/world-cache.ts:94`) caches generated test
  grids for unit tests only; nothing caches staging's town with bench content in it.
- **Baseline numbers.** 52's phase run at low: GPU frame 10.15 (9.80–14.35), near 4.34, far 3.44, shadows 1.22, post
  1.13 ms; 29.9 fps; page heap 563, GPU 1,033 MiB. The demo at low after 52's deploy (plan-52 §9): 28.2 fps, GPU frame
  34.0 ms, post ≥ 22.78, plants ≥ 24.0 (stamped 12.8, cover 12.0), near 4.85; page and simulation each about a quarter
  busy; its numbers are of a frame missing D1305's pass.

## 3. Format entries (decided by the reviewer, §7)

**None.** No voxel record, region file, edit command, scene field or far cache format changes in 53
(`FAR_CACHE_FORMAT` stays 6). The two optional entries of the approved plan are not built as stored formats:

- **A tile's material list** (D857's rest): not a stored file. If 53.7's counts show a first material change still
  reads every region's palettes, the list is kept as a rebuildable cache under the project's `cache/`, keyed by the
  region files' stamps (`file-stamps.ts`); a missing or stale one is rebuilt and nothing validates or ships it. It is
  the first part of 53.7 to go if the item runs long.
- **A draw-only derive for mip nodes** (perf row 35): not built. No item of §4 needs it; the row stays in
  `docs/perf-recommendations.md`.

A tier table value (a quality level's code table, add-only) is not a format entry: 53.0e, 53.1 and 53.3 may change
one, each logged in §7 with its picture.

## 4. Items (the contract)

Every item records a before and an after at the cap with the same bench, in rounds with their spread; its unit tests
assert counts, bytes or ratios, never wall-clock time.

| Item | Builds | Proven by |
|---|---|---|
| 53.0 | **Measure first.** three.js check (assess only); `df`; the slow list once. The simulation's 77 ms traced to its cause (a fix inside this item if small, else its own item with the owner told). The post pass made readable (D661: measured without the hide costing more than the stack). The report run in rounds with the spread shown. A travel run and a Play start recorded as the before. A fresh memory table by entry (the last is 2026-11-20). | the cause named with its evidence; the post stack's first real number; the before table in §9 |
| 53.0c | **D1305: the demo's middle-distance sheet at low** (owner, 2026-12-10). Trace which material and which draw build the empty `OutputType` and which render context loses its command buffer once the far field draws (§2e's mechanism is a lead, not a finding: a draw into a target of its own made while the scene's outputs are still set on the renderer). Say whether 52 caused it, from the failing draw's history (no bisect across far cache formats). Fix it at its cause; if the lead holds, the fix is **one helper** in three-adapter that puts the renderer's target and outputs aside for a draw into its own target and puts them back, used by every such draw (the far palette, the exposure meter, the cookie decode, the sky probe, the decal pages and the ones that already do it by hand), never a line copied into each. The item is done when the takes show ground and trees where the sheet was; a sheet that stays after the error is gone is still this item. Then the demo's frame is measured once more (`--measure`, by category and ring): 53.0e's before. | unit: with the scene's outputs set, the failing draw is made with outputs that match its target and the renderer's target and outputs are as found after it (counts on a recording renderer); no draw in three-adapter sets a render target outside the helper and its listed owners (a source test); the demo's takes (52's cameras, both angles) at low before and after, opened; no WGSL or command-buffer error in a low play's log with the far field drawn; the town's L-pictures of the far field retaken (`--only`), as before |
| 53.0d | **The phase run's length** (owner, 2026-12-10; 93 min at 52's close, 28.5 at 47T). **(a) Cached bench worlds.** The forest, the cover run (meadow, road, reeds, stand) and the water run are each placed once into a bench project of their own in staging's data root (`bench-town-forest`, `bench-town-cover`, `bench-town-water`, beside `bench-sets-4095`): a copy of `voxel-slice` whose unchanged files are hard links, placed by the same bench code with no undo, the far cache settled, a `bench-world.json` holding its key. `run.mjs bench-world <name> [--rebuild]` makes one; the picture runs of those three take from them (`--project`, no placing, no undo) and make a missing or stale one first. Key: the bench's name and options, a digest of its placement modules' code (`codeDigest`, packages external), the engine's stored-format versions, and a digest of the town's region files. One folder a bench (a new key replaces it); the three together at most 2 GB of new bytes, refused under 4 GB free; `voxel-slice` is never written. The other runs keep place-and-undo; after the three, every run's place, take and undo seconds are listed, and one more placement is cached only where place plus undo passes 120 s. **(b) Pictures by what changed.** `tools/voxel-bench/picture-areas.ts`: one table from path patterns to picture runs and editor screens, and a pure function from a list of changed paths to the ids to take. A path that takes no picture is listed (docs, tests, `*.test.ts`, the MCP adapter, the protocol, the exporter's scan); an area's paths take its runs (fog, fluids, plants and cover, see-through, the light volume, effects, material sets, the editor); **every other path under `packages/`, the lockfile, and the picture code itself are the renderer's shared paths and take the whole set**, so a file nobody listed can never skip a picture. `tools/gate.sh phase` gives it `git diff --name-only` from the merge base with `main` (no difference, or `--pictures all`: the whole set), passes the ids to the picture command, and writes the choice and its reason into the run's summary and the pack. A picture not taken is `not taken: untouched` in `pictures.json` (not red), and the read and the review page say "as the previous pack" for it. **(c)** The bench writes the GPU category list into its JSON from the one list and `tools/perf-report.mjs` reads it there (its own copy goes). `docs/pictures.md`, the gate's usage text and AGENTS.md's gate lines change in the same commit. Aim: a whole-set run about 60 minutes, a chosen run 45 or under. | unit: the ids chosen from lists of changed paths (counts: a docs-only list none, a fog file the fog runs, an unlisted package file all 104, an empty list all); the key moves with the bench code, its options, a format version and the town's regions, and with nothing else; a bench project made from a small generated world on disk opens with its bench cells while the source's region files are byte-identical before and after (sha256), and holds links, not copies (inode counts); the forest's pictures from the cached world beside 52's, opened; the close's phase run length by step against 52's 5,565 s |
| 53.0e | **D1304: the demo's frame at low** (owner, 2026-12-10; its own item, the reviewer's call). From 53.0c's fresh measure (52's numbers are of a frame missing a pass). **Trace** both halves on the demo at its start view and one hand-over camera: post by stage (the stages as readings inside the category on the profiler's pass list, as the rings are; no budget row), the plants by ring with the drawn copies, triangles and levels, and the demo's memory by entry (never read). Name each cause as the engine's or the asset's (triangles a level, a missing level or `impostorSize`, texture sizes: those go to `docs/requests/demo-<date>.md`, the demo is not edited). **Fix the plant half here**, engine causes first; then, if the plants still do not fit low's frame on the demo, low's band takes the rule 52 approved and never applied to it (§6 q6), through the resolved draw block only. The post half's fix is 53.1. | the causes named with their numbers; unit: whatever the fix changes, by counts (copies and triangles drawn against distance at low; the draw block's values at each tier); the demo's frame at low before and after by category and ring, in rounds with the spread; the demo's hand-over takes and the bench forest's (cached) before and after, opened; medium "unverified on target hardware" |
| 53.1 | **The post stack at low, where it costs.** On the town it is about 1 ms (53.0, 51b, 52): left alone unless a stage's share shows outside the spread. On the demo it read 23 ms: from 53.0e's stage shares, each stage that holds over 2 ms at low is kept, cheapened or dropped at low by its measured share (the fog march's scale, steps and lamp reads, the fog volumes, underwater, grading, the temporal upscale's resolve and history, the exposure meter). The motion target's share is read once (a scene pass without it), then left or cut by the same rule. A cheaper stage at low is a tier table value; no stage is dropped where a picture shows it missed. `post` and `fog` overlap where gas draws: the report says so beside both. | the stage shares before and after on the demo and the town, in rounds; unit: the stages built at low for a look with and without gas (counts); the demo's start take, the fog pictures (every `fog-*` camera of the list and the fog screens E10, E31, E32) and the town's day pictures against the previous pack: a look change is named on the acceptance page |
| 53.5 | **Occlusion culling revisited** (D282 → perf row 22, D286). Before 53.2–53.4, so they measure with the setting that stays. A whole-frame A/B of the depth pyramid on voxel worlds (GPU frame, page thread, draws and triangles) at the orbit, street and room cameras, inside the cached bench forest and at the demo's start view. Then by §6 q1: `auto` culls nothing on voxel worlds, or the pyramid stays and its page upkeep (rows 19, 32) is cut. D286's adaptive rule is not built in 53. | the A/B table in rounds; unit: with `auto` deciding off no pyramid pass is built and no occludee waits on one (counts); `occlusion_culling: 2` still turns it on |
| 53.2 | **See-through on voxel cells** (D950; unchanged since 49f). Bisected to the term that costs (the mask's read in every voxel program is the lead), then a tile mask so pixels away from the cut pay nothing. Stopped and D950 left open with the table if the term found gives under 1 ms at the room camera. | unit: tiles marked against a made cut (counts); the room camera's `near` before and after, in rounds; the seeThrough run's pictures and E24–E26 |
| 53.3 | **The static shadow map's redraws.** Counted first at a fast day and at a flight through the bench forest: redraws by sun steps (0.05° today) and by stamped models' fade starts and ends (each regroups the static batches since 52). Then: at low the map is redrawn every 0.25° of sun, a tier value (q5); fades that start or end in one frame cost one regroup and one redraw, and a fade that changes no caster's presence none. The light volume's read at medium is not built (q2). | unit: redraws against sun steps and against fades in a frame (counts); `shadows` at a moving sun before and after, in rounds; a fast day's pictures; "a fading model casts no shadow" stays noted |
| 53.4 | **Streaming and settle.** The 150 m/s travel run retaken first as the before (53.0's predates 52's mesh rings), plain and across the town of grids, with the profiler's spans of its longest frames: where 57.6–59.5 missed frames a minute (13.7 at 47a.13) and the 223.9 ms frame (row 7) come from is named before anything is built. Then the two largest causes fixed, each inside its arbiter slice (the leads: swaps batched, grids stepped by rings, the walk graph's and the streamer's slices). From 52's loose ends: the editor's streamer resolves a world with the adapter's level, as its cut does; `resolveVoxelWorld` once a frame a world and the plants' 0.25 m re-check, cut only if their counts show in the page's spans. High's simulation frame (98 ms, the streamer) is recorded, not chased. | the causes named with their spans; unit: work a step within its slice, resolver calls a frame, level-0 chunks the editor loads at low (counts); the travel run's longest frame, frames over 100 ms, missed a minute, full detail and settle, before and after, two flights each |
| 53.8 | **Play start.** The bench sets its tier itself (53.0 found it did not). The counts' settle (21.8–23.8 s at 53.0; row 52) and the first round's draw submit, with what 50–52 added to a start: impostor bakes, the fog window's fill, and every model and plant fading in when a world opens. What is there at the first mask draws without a fade. | the Play start bench on the town and the cached forest before and after, three plays each; unit: no fade term on a copy present at the first mask, the ready flag's tests green (counts) |
| 53.7 | **Edit-time costs** (the roadmap's list), measured first: the town's command times today (D860's 311 s is from before D857's fix) and a plant edit's far follow-up (new since format 6). Then: perf row 13 (every scene read on each command); a cache of plant tile lists between steps; plant tiles made after the command answers, joined to its undo step, dropped whole by an undo or a newer step that lands first (D860, q3); the overlays rebuilt whole from the records by a command and after a refused write (D858); a material change remaking only the tiles that hold it (D857's rest, §3: a cache, last). | unit over HTTP against a real backend: tiles made a command, files read a step, scenes read a command (counts); the undo step whole after the follow-ups, and after an undo sent while they run; the overlay equal to a rebuild after a refused write; the town's command times before and after |
| 53.6 | **Memory.** The table by entry retaken with its three new rows (`impostors`, `fogWindow`, `fogPresence`) at low, and the demo's from 53.0e; the far caches' sizes and `farGpu` at high on the bench forest after V2 (377.9 of 384 MiB before). The far brick pool shrunk after a map jump and its overshoot shown in the table (D871, q4). The editor's CPU copies (row 36) only where one release frees over 50 MiB. | unit: bytes held after a release and after a map jump (counts); the memory table before and after |
| 53 close | Review by a fresh agent, fixes, the phase run (the whole picture set: 53 changes the renderer's shared paths), the read, the demo's takes and frame once more, the acceptance page with the before/after table and the run's length by step; the roadmap's first three "noted for after" lines replaced by what 53 left; D1304, D1305 and the rows 53 settles moved; merged and deployed on the owner's word of 2026-12-10 (no stop). | as every close |

Not in 53: the light volume's read at a lower rate (q2), D286's adaptive `auto`, a stored material-list file and
the mip nodes' draw-only derive (§3), D1300–D1302, the fading model's shadow, the pieces' end measured from the
focus, the copy chain's 30 levels, the paler far crowns and L5's hillside (looks; they stay under the roadmap's
"noted for after"). No picture id is added: the demo's takes are bench takes in the work folder.

## 5. How this phase is run

As 52 (`docs/briefs/voxel-agent-brief.md`, a "53" section): one item agent at a time in the foreground, a
`progress.txt` each, every green part committed and pushed. The owner answers no plan question; what would have
waited for him is the reviewer's call, logged in §7.

**Foundations named first** (design page §6), none rebuilt: the profiler, its pass list with the rings and the
budget table, and the frame arbiter's slices (row 7: every measure and every per-frame cost of 53; a new reading is a
row of the pass list, never a timer of its own); the resolved draw block `resolveVoxelWorld(c, level).draw` (every
distance, band and fade an item tunes); the culled-instance table and the copy rows with their fade (row 6: 53.0e,
53.5, 53.8); the far cache and its bake runner (row 3: read only, format 6); the level resolver and the near cover
mask (53.4); `dither-fade.ts`; the workspace's one write path and `file-stamps.ts` (53.7); for 53.0d the bench's own
`codeDigest` and cache folder rules (`world-cache.ts`), the one picture list and `tools/staging.sh`. 53.0c's helper
is the one new shared piece: it goes on the design page's "also shared" list in its commit.

**Measuring.** One bench at a time, alone in a memory-capped scope (low 6 G, medium 7 G, high 9 G), at the display
cap, in rounds with the spread; every command one blocking call under 10 minutes. A result inside the spread is
"no change measured", never a gain. Low is judged on this host; medium and high are pass shares, "unverified on
target hardware". Nothing gates on a number. An item that tunes a value keeps it only if its before and after differ
outside the spread or a picture shows why.

**The demo** (`~/projects/thirdlight-demo`) is used in place for 53.0c, 53.0e, 53.1, 53.5 and the close, as 52 did:
released by production first (the lead checks its ownership), opened on a fresh staging root, every bench object
removed by its own commands, its region files proven byte-identical (sha256), nothing committed to its repo, its
bake level and assets not changed. A cause that lies in its assets goes to `docs/requests/demo-<date>.md`.

**What cannot be decided here** is listed for the owner's hardware on the acceptance page: medium and high frame
times, low with real 4096² sets, any GPU change under 1–3 ms, anything in motion (upscale ghosting, shadow stepping
at 0.25°, fades at a world's open), the minute-long start on the RTX 5090, behaviour near 4 GB on an 8 GB machine.

**Tests**: one `tools/gate.sh check` each for 53.0c, 53.0d, 53.0e+53.1, 53.5+53.2, 53.3, 53.4, 53.8, 53.7+53.6 and
the close (nine), then one phase run. An item that shares a check proves itself by its own unit files until the
shared check. Test time is about 55 minutes of checks and about an hour of phase run: over the hour a phase is
given, said here and reported at the close with the run's length by step against 52's.

**Estimate** (agent time, unmeasured): 89–138 h. 53.0c 4–8, 53.0d 10–14, 53.0e 6–10, 53.1 6–10, 53.5 6–10, 53.2
6–10, 53.3 5–8, 53.4 16–24, 53.8 6–10, 53.7 14–20, 53.6 4–6, close 6–8.

**If the run must be cut short**, in this order, each as one line under the roadmap's "noted for after": 53.6
(every entry is inside its budget), 53.3, 53.5 past its A/B table, 53.2, 53.8. Never cut: 53.0c, 53.0d, 53.0e, 53.1,
53.4, 53.7 and the close.

## 6. Defaults (confirmed or changed by the reviewer, 2026-12-10, §7; the owner answers no plan question this phase)

1. **Occlusion `auto` on voxel worlds** (changed). The depth pyramid stays on only if the whole-frame A/B shows a
   gain outside the spread at one camera or more and no loss at any. Otherwise `auto` culls nothing on voxel worlds
   (a project can still turn it on), and D286 stays open, not built. In a game: nothing seen; a frame a little
   shorter or the same.
2. **The light read at medium and high** (changed: not built). The read stays at full rate at both. A lower rate
   shows only under a moving camera on hardware this host does not have; it is one line under "noted for after",
   for the owner's machine.
3. **D860** (confirmed). Plant tiles are made after the command answers, as follow-ups joined to its undo step. In
   the editor: the brush answers at once and the trees arrive over the next seconds; one undo takes all of it.
4. **D871** (confirmed). The far GPU budget stays soft; the brick pool shrinks after a map jump and any overshoot
   shows in the memory table.
5. **A moving sun at low** (confirmed). The static shadow map is redrawn every 0.25° of sun at low (0.05° stays at
   medium and high), a tier value. In a game: at low, far shadows move in small steps through a fast day; the owner
   looks at one.
6. **Low's plants on the demo** (new; 52's q5 applied). If the demo's plants do not fit low's frame once the engine
   causes are fixed, low draws models and impostors to the level-1 edge (128 m) and cells from there
   (`propCellsLevel` 2), and cover thins to the tier's reach sooner; medium and high keep 3. In a game at low: trees
   past about 130 m are the far field's shapes, not models. Before and after takes on the acceptance page.
7. **A phase run's pictures** (new). A phase run takes the pictures its changed files can touch, and the whole set
   when a shared renderer file changed or the table does not know a file. The page shows the others as "as the
   previous pack". 53's own close takes the whole set.
8. **Post at low** (new). A post stage is made cheaper at low only by its measured share on the demo; no stage is
   switched off where a picture shows it missed. Any look change at low is on the acceptance page with its pair.

The order question of 2026-12-06 (53.0 before 50) is done.

**Answers (owner, 2026-12-06):** "the defaults are accepted" for q1–q5. Order: 53.0 first, as the baseline; then 50
(vegetation), 51 (fog), 52 (draw rings and LODs); the rest of 53 last, so the performance pass covers those new
features. Plans 50, 51 and 52 are not approved by this.

## 7. Decision log

- 2026-12-05: plan proposed from the survey; no owner decision yet.
- 2026-12-05 (owner): "I think 53 first is fine but we need to finish the current phase first." 53 starts after
  49h closes, before 50. Read as 53.0 (the measuring item) first; whether all of 53 goes before 50 is to be
  confirmed. The plan itself is still not approved.
- 2026-12-06 (owner): plan APPROVED; q1–q5 defaults accepted. 53.0 runs now on branch `phase-53-0` (from main
  af0d04ef, 49h merged) as the baseline phases 50–52 and the rest of 53 measure against; 53.1–53.8 and the close
  run after phase 52. 53.0 has no format entry: anything stored, shipped or validated is an owner stop. D-rows from
  D1100 (block D1100–D1149).
- 2026-12-06 (53.0 part A; default chosen, owner to confirm): the simulation thread's fix landed inside 53.0 as a
  small one (no format, nothing a game sees: the same fall points in the same order, and the ambient sweep skipped
  only when no liquid names a sound, where nothing could sound). Its before and after are one run each in the same
  hour (the two measured attempts the hunt allows), not A B A B; the difference is about fourteen times the frame,
  far outside any spread this host has shown.
- 2026-12-06 (53.0 part B; default chosen, owner to confirm): the `post` category is "the stack less its present":
  hidden, the frame draws the stack's own scene pass and one quad onto the canvas, so the scene pass (and its motion
  target), the depth pyramid and the present stay out of the number. The motion target's own share is left to 53.1
  (it needs a scene pass without it: every scene program built again each way). The headroom report reads every
  round; the phase run stays at one round (`tools/gate.sh`), lead to decide on `--rounds 3`.
- 2026-12-06 (53.0 part C; default chosen by the lead, owner to confirm): the phase run's performance step runs the
  headroom bench with `--rounds 3` (`tools/gate.sh`), one page and one file with three rounds, so the report gives
  each reading as a median with its range; it adds about 7 minutes to a phase run. Medium and high headroom runs
  take a 7 G and a 9 G scope (6 G and 7 G were killed).

- 2026-12-10 (owner): the rest of 53 runs now, on branch `phase-53` from main 38f60d95 (52 merged and deployed,
  acceptance-52 answered with every default), to the merge and the deploy without a stop. The owner answers no plan
  question this phase: every decision that would have waited for him goes to an independent Fable reviewer, followed
  and logged as "the reviewer's call". Three items added in front of 53.1, in this order: 53.0c (D1305, the demo's
  sheet at low), 53.0d (the phase run's length: cached bench worlds, pictures by what a phase touches; near 45 min),
  53.0e (D1304, the demo's frame at low; placement the reviewer's). §2e written from the lead's re-read at 38f60d95.

- 2026-12-10 (the reviewer's call, `~/.cache/thirdlight-phase53/work/plan/review-verdict.md`): the plan APPROVED
  with changes. Order 53.0c, 53.0d, 53.0e, 53.1, 53.5, 53.2, 53.3, 53.4, 53.8, 53.7, 53.6, close. 53.0e its own item
  (the trace and the plants; the post fix is 53.1). The light read's lower rate at medium not built (q2 changed);
  q1 tightened to "a gain outside the spread"; q6–q8 new. No format entry: the material list is a cache if built,
  the mip derive not built. 53.0d: three cached bench projects in staging's root as hard-linked copies, the picture
  runs chosen from a path table with the whole set as the default. Nine checks and one phase run; cut order 53.6,
  53.3, 53.5's second half, 53.2, 53.8.
- 2026-12-10 (the lead, before 53.0c): three.js npm newest is 0.187.0, the version pinned: nothing to assess, no
  update. `df -h /`: 10 G free. The demo's ownership reads `released`. D-block D1350–D1399 reserved for `phase-53`.
- 2026-12-10 (53.0c, default chosen, owner to confirm): the own-target helper takes the draw's target, its face or
  layer and level, and its own outputs (none by default, the impostor bake its own); it puts back the target, face,
  level and outputs found, and is synchronous (a read-back is awaited after it). The precompile (`compileIntoTarget`,
  the build hook in `node-builds.ts`) and the scene pass keep setting a target or outputs by hand: they are what the
  helper protects against, not draws into a target of their own. Clear colours and `autoClear` stay with each draw.
- 2026-12-10 (53.0c, default chosen, owner to confirm): a voxel world's near field is drawn to its near cover's
  reach whatever the lens's far plane: the frame sets the projection's far plane to the larger of the lens's and the
  reach over the far depth's split (the demo's 100 m lens becomes about 540 m at its cut camera). A game sees more
  of the near field (models, plants, kit pieces) past its lens's far plane where a voxel world draws, and the
  shadow and fog read that longer view; nothing stored changes. The other way, the far depth's split moved toward the
  far plane, would leave too few depth steps for the far draws to sort among themselves.
- 2026-12-10 (53.0c, the reviewer's call on the raised far plane, the owner's delegate;
  `~/.cache/thirdlight-phase53/work/53.0c/review-farplane.md`): keep ce6658dc as built. No replacement works: the near
  cover hides the far field out to its reach, so the near field must draw to it; one pass has one projection, so a
  shorter far for models and plants would be a second culling path; moving the split or the lens default only moves
  the bug; shrinking the cover hands coarse ground in from 100 m. Three additions (built, 53.0c-b): the frame's far
  plane from the lens's far kept apart (no ratchet), a shadow independence unit by counts, and the words (the
  `camera_far_m` tooltip, the manual's camera page) with one D-row for scripts' screen projection (D1350). The shadow
  rise was to be settled by one A/B in one play: equal counts accept it as shading of the wider near field.

- 2026-12-10 (53.0d, default chosen, owner to confirm): the picture areas (`tools/voxel-bench/picture-areas.ts`) read a
  file's name by words (`WaterBodyFields` is water, `voxel-seam-problems` is not the sea); tools outside the benches
  (`tools/check-*`, the gate, the review page) and every `.md` take no picture, every other path outside `packages/`
  (root configs, `tools/perf/`, `tools/voxel-bench/`) takes the whole set like the renderer's shared code. The editor
  area takes all 32 screens. A cached bench world drops its undo history (`cache/voxel-undo` removed after the
  placing) and is released in staging's backend, so its next open starts clean. Linking a file changes its inode's
  change time, so staging hashes `voxel-slice`'s files once more after a world is made (bytes unchanged).
- 2026-12-10 (53.0d, default chosen, owner to confirm): no fourth placement is cached. Only the forest, cover and
  water placements cost more than 120 s of place and undo; the day run's 418 s are its 27 cameras (its props and fog
  place and undo in well under a minute), and the editor screens' long steps are settles, not placements.
- 2026-12-10 (53.0d, default chosen, owner to confirm): a cached world counts as fresh only while its far cache is at
  its world's revision on disk, and the key's town digest leaves out the world manifest's revision (a place and undo
  on the town moves it and nothing else). A world left behind its far cache would be built whole at its next open,
  longer than a picture run waits; a key that read the revision would make the three worlds again in every whole-set
  run.
- 2026-12-10 (53.0e, default chosen, owner to confirm): the temporal upscale's jitter keeps the lens's own aspect
  (three's view offset set it to the input's rounded size, so every view-culled draw drew all it held). Fixed where
  the jitter is set, not by loosening the view's test: the test stays exact on every entry but the jitter's two. The
  picture changes by the input's rounding only (853 × 480 drew 0.04 % stretched). §6 q6 not applied: the plants fit
  low's frame on the demo once fixed (3.1 / 6.0 ms; frame under 10 ms). In a game: the same picture at low's cap.
- 2026-12-10 (53.1, default chosen, owner to confirm): nothing in the post stack is cut at low. On the demo and the
  town's day look no stage holds over 2 ms (antialias 0.3–1.0, the motion target 0.4–1.1, grading below resolution);
  the motion target stays. The fog march with the eye inside a bank reads 2.4–2.7 ms at low (1.4–1.6 with the bank
  in view) and is kept: §6 q8 cheapens a stage at low only by its share on the demo, which holds no gas, and that
  frame is 11–12 ms of low's 33.3. Its tier values (scale 0.5, 32 steps, lamps every 4th step) stay; a cheaper march
  would show as softer or banded mist in L24. The motion target became a measured reading (a tenth post stage) so
  its share is read by hiding it, not by comparing runs. In a game: nothing changes.
- 2026-12-10 (53.5, the item agent's reading, overruled, below): occlusion `auto` culls nothing on voxel worlds; the far field
  no longer asks for the depth pyramid; `occlusion_culling: 2` still takes it; D286 stays open, not built. §6 q1
  read with the page thread as part of the whole frame (the reviewer's point: page time is the pass's cost): the
  pyramid's GPU gain is outside the spread at every camera (town orbit, street, room, the bench forest, the demo's
  start), and so is its page loss (render +0.6–1.0 ms in the town, the demo's page frame 6.1–6.7 → 9.0–13.9 ms, its
  two-pass encode). Read on the GPU alone the pyramid would stay and rows 19, 32 and 22 would be cut instead: that is
  the reviewer's call if wanted. In a game at low on Iris Xe: nothing seen, both under the 30 Hz cap (29.9 fps).
- 2026-12-10 (the reviewer's call, ~/.cache/thirdlight-phase53/work/53.5/review-occlusion.md): the pyramid STAYS on
  `auto` for voxel worlds. q1's whole frame is the longer of the page and the GPU, each against its own 33.3 ms
  under the cap, not each thread a veto: the A/B's GPU gain is outside the spread at the orbit, street and demo
  (9.1–9.6 against 14.7–17.4 ms in the town, 9.2 against 15.1–19.6 at the demo) and no camera's frame grew; the page
  cost is the plan's other branch (cut its upkeep). Done: 1f08064c's behaviour reverted (the far field asks again),
  its off case rewritten (no far field drawn, or 2 s after its last draw); `draw submit` split into the two-pass
  frame's spans; cut 1 (the second render skips subtrees with nothing to draw in it) built; cut 2 not built (the
  occludee walk is a quarter of the culling span); rows 22 and 32 not built. D286 stays open. In a game: nothing
  changes from 52; the demo's page `render` aim (8.33 ms) is missed with load (§9).
- 2026-12-10 (the lead, default chosen, owner to confirm): cut 1 removed by §5's rule (no change measured, +0.15 ms
  list); the spans kept.
- 2026-12-10 (53.2, default chosen, owner to confirm): no tile mask is built, and D950 stays open. The mask's reads,
  which the row named and a tile mask would skip, measure no change at the room camera. The +1.3–1.8 ms that remains
  comes from every armed program carrying a discard (+0.5–1.5) and the mask's code (+0.1–0.75), even where no pixel
  takes the branch. A screen-tile test cannot remove that. Its remedy is a second program per material, built ahead,
  for the draws no subject can reach; that is noted for after, with perf row 54. In a game: nothing changes.
- 2026-12-10 (53.3, default chosen, owner to confirm): q5 applied as the lighting tier table's `staticShadowTurnDeg`
  (0.25° at low, 0.05° at medium and high); a frame's stamped cut and fades are set together, and a part that casts
  no shadow reports no static change. In a game at low: on a fast day the far shadows move in small steps (motion
  unverified, the owner looks by hand); GPU `shadows` about 1 ms less while the sun moves.

- 2026-12-10 (53.4's agent; default chosen, owner to confirm): **the 150 m/s "missed a minute" is read as late draws,
  not lost frames.** The meter stamps a frame after its draw, so a frame whose page work grows by over 8.3 ms reads as
  missed while the page's frame starts hold 33.3 ms (48 of 52 in B3); the item's fixes aim at that growth and at the two
  stalls entering the town, and the table keeps the bench's number beside the start gaps. The town of grids is not
  retaken through `town-grids` (it deletes the world's grid folders and its placements are no longer drawn); a retake
  places the houses as structure objects by commands.
- 2026-12-10 (53.4, default chosen, owner to confirm): **the town of grids is not retaken**: placing the 131 houses as
  structure objects by commands on a linked copy is a bench of its own (noted for after in the roadmap); the 223.9 ms
  frame stays named from 47a.5b's spans. **The two fixes are slices**: a far palette change recolours the resident far
  nodes 4 ms a frame (a new arbiter row, `farRecolour`), so after a town's materials arrive its far colours catch up over
  about 3 s instead of in one 100 ms stall; a batch's far nodes are uploaded ahead in its `voxelBatch` slice, so a far
  change can show a frame or two later. In a game at low: no hitch entering a town at speed; far colours settle
  gradually (motion unverified, the owner looks by hand). `resolveVoxelWorld` a frame and the plants' re-check are not
  cut (no count in the spans).
- 2026-12-10 (53.8; default chosen, owner to confirm): a bench that names a tier writes it to the project only when
  the project is not at it, and puts the project's own block back after; staging and the cached worlds stay at low.
  A world now has no mask until its first near cover arrives: its models and plants are cut by distance for those
  first frames, then what the first cover finds draws at once (no fade in at a world's open; a later flip still
  fades). In a game: trees and stamped models round the start appear with the ground instead of dissolving in a
  quarter second after it (motion unverified). The first round's draw submit (the first frames' program builds,
  worst frame 129–284 ms at low) is the largest page cost of a start; left to the precompile, not cut here.

- 2026-12-10 (53.7, default chosen, owner to confirm): a project command goes past its own write only when the change
  it made names an object the voxel follow-ups read (a voxel world, structure, water or fog body, opening prop, a
  spline with voxels, a stamped object) or one above such an object, before or after it; every change of the content
  block (materials, dressings, models), a paste and a prefab go the whole way as before. An undo or redo of such a
  change likewise. In the editor: nothing seen; a camera or a light moved answers in milliseconds on a planted world.

- 2026-12-10 (53.7, default chosen, owner to confirm): q3 as written. A step's plant tiles are made after it answers,
  held while another step runs and stopped by a newer step that changes something (which makes both its own and the
  older's tiles, once); an undo is never held back by them. A refused overlay write is put right by rebuilding that
  world's overlays whole at its next overlay write. In the editor: the brush and the Dressing card answer at once and
  the trees arrive over the next seconds (minutes for a town-wide species); one undo takes them back. Over MCP an
  agent waits for `followUps.plants.pending` 0 before reading the plants.

- 2026-12-10 (the lead, default chosen, owner to confirm): 53.7 closes without its last two parts. The material
  list cache is §3's first part to go when the item runs long (it took three agents); the overlays' rebuild by a
  command needs a new world op, which §3 rules out, so it is skipped within the limits rather than sent to the
  reviewer: D858 stays open for that half (after a refused write the next write rebuilds whole, b59ea0c4). Both are one
  line under the roadmap's "noted for after".

- 2026-12-10 (53.6, default chosen, owner to confirm): q4 as written. The far atlas gives back a jump's leftovers
  by moving the few bricks still held at its end into its kept part, only when that halves it or more (a jump's drop,
  not a flight's turnover) and only with nothing in flight; the jump back into a full view still overshoots the soft
  budget (565.9 MiB on the town at low) until its nodes turn over, and `farGpu` shows it. In the editor: opening the
  world map gives about 300 MiB of GPU memory back; nothing seen. Row 36: the streamed textures' decoded levels (about
  128 MiB of page heap on the town at low) are one release over 50 MiB, so by the row it should be built; not built in
  53.6 (a change of how a texture changes level: from the GPU's copy, not the kept levels), for the lead to place.
  The far samples' release frees 12.5–55 MiB and has two readers; left.

- 2026-12-10 (the lead, default chosen, owner to confirm): row 36's streamed-texture release (about 128 MiB of decoded
  levels kept on the page at low) qualifies by 53.6's 50 MiB rule but is not built in 53: 53.6 is first in §5's cut
  order, and the change moves how a texture changes level (from the GPU's copy), a hitch risk this phase cannot see
  in motion. One line under the roadmap's "noted for after".

- 2026-12-10 (the reviewer's call, ~/.cache/thirdlight-phase53/work/53-close/review-d1353.md): D1353 is fixed before
  the merge by three parts, built as written: (A) no null bake: a coarse far brick added before the first palette bakes
  from a provisional `FarBake` made on the CPU (`volumeLookBounce(look, means, 0)` × `WET_DARKEN`'s darkening, both
  imported, glows zero), replaced by the first drawn palette through the existing re-bake paths; no shader or format
  change; (B) the recolour visits the nodes nearest the eye of the last far draw first; (C) the voxel world page's
  settle waits until the far palette is drawn and its recolour done, a stale palette at most 30 frames. Not built: any
  hold-back of far nodes, a larger start slice, a one-task start; the 4 ms `farRecolour` slice stays. A material whose
  texture mean is not read yet draws its tint (or the default grey for a white tint) until the first palette: grey
  for a moment is accepted, black is not.

## 8. Progress

| Item | Status |
|---|---|
| 53.0 | DONE 2026-12-06: simulation 77 → 6.3 ms a frame (fluid fall sweeps, 7d7ad3e3); post readable, 0.99 ms at low (D661 fixed); before table by tier, memory by entry, 150 m/s, Play start, 49h's costs; slow list green; three 0.187.0 newest; phase run 3 rounds; review 0 MUST, fixes f1e06dea; check GREEN 363 s. §9 |
| 53.0c | DONE 2026-12-10: error fixed by `drawIntoOwnTarget`; the sheet was far hits sorting in front of the near rings (lens far 100 m): the far plane now holds the near cover's reach, set from the lens each frame (no ratchet). Demo takes at low: ground and trees. Shadows A/B in one play: casters equal, raise on 3.19 / off 3.19 ms, no change. D1351 fixed bb34bd54; D1350 open. §9 |
| 53.0d | DONE 2026-12-10: (a) the forest, cover and water worlds made (110, 93, 102 MB; place 759, 104, 6 s once); their runs take 91, 91, 173 s warm against 1,800+, 229, 314 in 52; two faults fixed (far cache left a revision behind, key read the town's revision). (b), (c) built. 22 of 23 takes as before; L33 wave timing (D1352 superseded). §9 |
| 53.0e | DONE 2026-12-10: the 23 ms was the TAAU jitter setting the lens's aspect to its input's (853/480): view-culled draws took the view for another camera and drew every copy, both passes. Fixed (befdab1b). Demo at low, GPU frame 33.8 → 9.9 ms (plants 25.3 → 3.1, post 23.9 → 1.2), 29.9 fps at the cap; q6 not applied; takes same; check GREEN 397 s (with 53.1). §9 |
| 53.1 | DONE 2026-12-10: no stage over 2 ms at low; nothing changed. Demo start: post 1.1–1.4, antialias 0.3–1.0, motion target (read by a new hide) 0.4–1.0 ms; town: motion target 0.6, fog march 1.5 with gas in view, 2.6 inside a bank (kept, §7). Report notes post/fog overlap. 35 pictures as 52's (E10 needs E8 first); check GREEN 397 s. §9 |
| 53.5 | DONE 2026-12-10, reviewer's call: the pyramid stays on `auto` (1f08064c reverted). Draw submit split: second render 1.3 ms orbit, 2.4 demo. Cut 1 built, no change measured, removed (§5); cut 2 not built. After at low: orbit render 6.6–6.8, GPU 9.6–11.2; demo render 7.7–15.9 with load, aim 8.33 missed (row 22). Medium A/B once. L1, L14, demo start as before. §9; check GREEN 391 s. |
| 53.2 | STOPPED 2026-12-10 by the row's rule; nothing built, D950 open. At lroom-above, low: see-through +1.3–1.8 ms `near` (off 10.4–10.7, on 12.0–12.2; 49f's +3.4–4.9). The mask's reads: no change measured. A discard in every armed program +0.5–1.5, the mask's code +0.1–0.75: a tile mask cannot reach either. 3 rounds, temporary switches. §9; check GREEN 391 s (with 53.5). |
| 53.3 | DONE 2026-12-10: fast day at low 29.2 → 9.9 static map draws a second (0.25°, tier table `staticShadowTurnDeg`), GPU `shadows` 3.82–4.41 → 2.81–3.13 ms. Bench forest flight: 9 a second (steps, chunk changes), fades none (no stamped models). Found: a fade in's start entered and left the scene (one draw for nothing); cut and fades now set together. §9; check GREEN 400 s |
| 53.4 | DONE 2026-12-10: causes traced (browser trace): far palette recolour in one task (50–101 ms, the town-entry stalls) and the batch commit's far uploads (to 18 ms). Fixed in slices (76865a0f: `farRecolour` 4 ms; far nodes staged in `voxelBatch`): longest 63–120 → 57–59 ms, over 100 ms 0, missed 37–48 → 14–16 a minute; settle no change. Editor streams at the level. Check GREEN 394 s. §9 |
| 53.8 | DONE 2026-12-10: play-start sets its tier and puts the project's back (unit over HTTP). Town, forest, 3 plays before/after: no change measured (town still 10–17 s, forest 13–24 s: streaming jobs). Page shares: first render 16–29 %, voxel draws 14–21 %; impostor bakes, fog fill under 0.1 %; fades 0 (none in view). First mask draws without a fade (cf22d7e9). Check GREEN 420 s. §9 |
| 53.7 | DONE 2026-12-10 (cut by §3/§5: the material list cache; the rebuild by a command, a new op): perf row 13, plant lists held (fbcf9157); plant tiles after the answer, one undo step (D860 fixed, 65a17a3a): town paint 3.3 s → 188 ms; overlay rebuilt at the next write after a refusal (D858 in part, b59ea0c4). §9 Check GREEN 465 s (with 53.6). |
| 53.6 | DONE 2026-12-10: far atlas shrinks after a jump (33d00f5b: held bricks moved down; farGpu via the registry); E12 map 368.8 → 63.8 MiB, jump back 565.9 MiB (147 %, soft, q4). Table at low: all inside, new rows 0; forest at high farGpu 377.9 of 384; far caches 423–425 MB. Row 36: texture levels ~128 MiB qualify, not built (§7). §9; check GREEN 465 s (with 53.7) |
| 53 close | DONE 2026-12-10: review (1 MUST, 6 SHOULD) fixed; phase run 4,182 s (52: 5,565), 11 pictures retaken after a bench fix; read 7 worse → retaken, D1353 fixed (34398c60); demo at low 29.9 fps, GPU 8.3 ms (52: 34.0); acceptance-53 published; merged and deployed. §9 |

## 9. Results

### 53.0

Work folder `~/.cache/thirdlight-phase53/work/53.0-a/` (logs, the runs' JSON, `progress.txt`).

#### Slow list

`tests/slow-unit-files.json` (29 files) run once in two parts, each in a 10 G scope, 6 workers, `TL_UNIT_SET=slow`:
part 1 (far-world, stream-levels, derived, voxel-fluid-formats, stream-speed, collision: 6 files, 77 tests) GREEN
195 s; part 2 (the other 23 files, 244 tests) GREEN 149 s. Whole list 29 files, 321 tests, green, 344 s. No red.

#### Simulation thread

**The cause.** The fluid effects' two fall sweeps, added in 49b (2000deb5, the mist; 18edafcc, the ambient water
sound), run every simulation step inside `gameplay blocks` (`packages/runtime/src/runtime.ts:1378` →
`voxel-worlds.ts` `afterPhysics` → `fluid-effects.ts:174` and `fluid-ambience.ts:166` → `fallsIn` →
`packages/voxel/src/water/flow.ts:308` `fallPointsIn`). Each reads one row of a box round the camera a step, liquid or
not: the mist a 48 × 48 m box (97 × 97 cells a row), the sound a 64 × 64 m box (129 × 129) plus its surface columns.
`fallPointsIn` read each cell's liquid top once per side, four times, through the resident cells' lookup: about
108,000 cell reads a step (37,636 mist, 66,564 + 4,225 sound). The town holds no liquid, and no liquid in the build
names a sound, so all of it found nothing. 47c and 48 had neither sweep (3.46 and 5.02 ms a frame); every phase run
since 49b carries it (107.9 at 49b, 105.1 at 49f-c, 77.5 at 49g, 81.4 at 49h-b). It is a cost every game with a voxel
world and a camera paid, not the bench's orbit (the orbit's own script is `scripts` 0.1–0.4 ms).

**Evidence** (headroom, low, WebGPU, 1280 × 720, its 30 Hz cap, one round, `--copies none --scales none`, staging's
8 km town, a 6 G scope; the `profile at no load` window, 120 frames):

| Run | Simulation ms a frame (busy) | scripts / gameplay blocks | voxelStream / voxel streaming self | walk graph stitched | Job workers | Page | Ballast held | Host load |
|---|---|---|---|---|---|---|---|---|
| 49h-b phase run (`gate-phase-20261206-143200`) | 81.4 (0.90) | 55.6 / 50.2 | 24.5 / 17.1 | 5.5 | 50.4 | 7.63 | 11 | 9 |
| 1: temporary spans (not committed) | 87.1 (0.90) | 0.3 / — (moved to the spans below) | 7.6 / — | 5.6 | 55.0 | 7.12 | 10 | 4.9 |
| 2: the fix (7d7ad3e3) | **6.30 (0.19)** | 2.07 / 1.98 | 3.76 / 3.73 | under 0.02 | 10.1 | 6.98 | 22 | 5.8 |

Run 1 wrapped the step's parts in spans of their own (category `other`): `ambience` 17.4 ms a frame, `mist and
splashes` 9.6, the streamer's `update` 14.0; `water step`, the blocks' own before and after, the feeds, the settle, the
ring and the waits each under 0.04. The kept spans under-read: the profiler keeps 128 spans a frame and the outer
ones end last, so a busy frame drops them (the category rows count every span: `other` read 79.2 ms). The scripts
category fell from 55.6 to 0.3 ms with only those spans moved out of it, which places the 50 ms in the sweeps.

**The fix** (7d7ad3e3; unit tests count reads: `packages/voxel/src/water/fall-points.test.ts`, a dry 20 × 5 × 20 box
read 2,000 times, 8,000 before; `fluid-ambience.test.ts`, no row swept in 100 steps when no liquid names a sound):
`fallPointsIn` reads each cell's top once for all four sides (the same points in the same order: lips still grouped
by side, then row, then along the lip); the ambient sound sweeps nothing when no liquid of the build names a sound
(`anySound`; nothing could sound). After it the sweeps read 9,409 cells a step on the town (the mist), 16,641 more
where a liquid names a sound.

**Streaming fell too.** `voxel streaming` 17.1 → 3.7 ms, `walk graph stitched` 5.5 → under 0.02, the job workers
55 → 10 ms, with no change to streaming: read as the saturated worker (busy 0.90, steps behind the page) keeping the
world still filling and stitching when the profile was taken. Not traced further (inferred from these two runs).
The page held 30 Hz in both (0/89 missed after, 2/89 before); the ballast the frame holds doubled (10 → 22): the
worker's load had been taking GPU-side room through the job workers. One run each, same hour; not A B A B (§7).

What remains is in roadmap's noted list: the sweeps still read every cell of their row away from water.

#### Post stack (D661)

Work folder `~/.cache/thirdlight-phase53/work/53.0-b/` (the runs' JSON and logs, `rounds.json`, `perf-report.md`,
`progress.txt`).

**Why it read negative.** The old hide drew the scene into a half-float target of its own with the renderer's plain
`render` and copied it to the canvas through a quad. That frame did work the stack does not: the copy went through
the renderer's output pass (tone mapping and sRGB on the canvas take three's frame-buffer target at the display's
size, then a second quad), and the scene was drawn outside the stack's scene pass (another render context, so other
programs, and none of the stack's two-pass split). It also left out the motion target. So the hide's frame was not
"the frame less the stack", and on the town at low it cost more than the stack (−1.6 … −6 ms in every kept report).

**The hide now** (52c57d1d; `environment-nodes.ts` `renderPlain`, `environment.ts` `render(camera, withoutStack)`,
`gpu-headroom.ts`): the frame draws the stack's own scene pass (its target, size, samples, outputs with the motion
target, the colour background's clear and the depth pyramid's two-pass split: no scene program is built again), then
one quad onto the canvas that reads its colour and tone maps it, as the stack's own last quad reads its picture. A
pipeline of its own, made at the first hidden frame, so the stack's pipeline is never touched; none of the stack's
per-frame callbacks (the temporal upscale's jitter and motion camera); no exposure-meter read. The hide draws nothing
of its own: the old target, copy and blit are gone, and `GpuLoad` only holds the flag. The category is present only
while frames draw through a stack (`drawsStack`). Proven by counts (`post-hide.test.ts`: the hidden frame is one
quad whose program reads exactly one drawing node, the stack's scene pass, where the stack's reads the scene pass,
the render-scale copy and the upscale's resolve; `environment-nodes.test.ts`: hidden frames draw the plain frame,
never the stack or the meter, and nothing is rebuilt; `gpu-headroom.test.ts`: the hide alone draws nothing). No
shipped frame changes: the plain pipeline does not exist until a measurement hides the stack.

**What `post` measures now**: the stack less the present every frame needs. At low on the town (`passes` render,
output, taau): the render-scale copy with tone mapping (and a colour or image sky laid under it, where the look
has one), the temporal upscale's resolve and its history copy at the display's size, and the exposure meter's read
where a camera adapts. Not in it: the scene pass
itself and what it writes (the motion target's extra output is part of every scene draw), the depth pyramid (drawn
in both frames), and one display-size quad (the present). At medium and high bloom, contact shadows, the
reflections and the rest of the plan join the stack and so the category.

**Readings** (headroom, low, WebGPU, 1280 × 720, its 30 Hz cap, `--copies none --scales none`, staging's 8 km town,
a 6 G scope, alone, host load 2.3–2.9; four one-round calls of the bench, each its own page load, one round at a
time to stay inside a 540 s call (a round takes about 3.5 min; three in one call do not fit), merged for the
report; `rounds.json`):

| Round | post ms (its repeats' spread) | near | far | shadows | fluids | GPU frame | resolution | ballast held |
|---|---|---|---|---|---|---|---|---|
| 1 | **0.99** (0.40) | 3.96 | 3.58 | 1.29 | below (0.24) | 10.50 | 0.47 | 52 |
| 2 | **1.22** (0.55) | 3.58 | 3.82 | 1.74 | below (0.46) | 10.81 | 0.46 | 7 |
| 3 | no GPU reading (D923's kind: windows from 512 ballast copies on held no frames) | | | | | | | 6 |
| 4 | **0.80** (0.35) | 3.89 | 3.80 | 1.53 | below (0.00) | 11.82 | 0.20 | 52 |
| Median (3 rounds) | **0.99 (0.80–1.22)** | 3.89 | 3.80 | 1.53 | below | 10.81 (10.50–11.82) | 0.46 | |

The post stack's first reading on the voxel town: **about 1 ms of GPU a frame at low** (3 % of the 33.3 ms frame,
a quarter of the `other` row's 4.00 ms), above the resolution in every round. The readable categories sum to
10.21 ms against the frame's 10.81 ms: about 0.6 ms of the frame is in no category (the scene pass's base: sky,
clear, what no hide owns; the present). The hide is the first attempt; it read positive, so no second was made.

**The report in rounds** (`tools/perf-report.mjs`, its test extended): every category and the GPU frame as the
median over the rounds with their lowest and highest (one round: its repeats' spread), the readable categories' sum
beside the frame, the control's resolution, and the rounds run against the rounds that gave a reading (a round with
no frame past the cap is not read as zeros). Frame rate and frame times stay the first round's. Reports kept before
this read as before.


#### The before table

What phases 50–52 and 53.1–53.8 measure against. Built at 52c57d1d (the post hide) and 7d7ad3e3 (the simulation's
fix); low's rounds are part B's (52c57d1d, 19:39–19:53 UTC), the rest at abb9aea2 (no code change between), 2026-12-06
20:03–20:44 UTC, uptime 15.7 d, 1-minute load 3.6–9.0 at the runs' starts (`*.uptime` beside each raw file). WebGPU,
1280 × 720, staging's 8 km town orbit (`run.mjs headroom --copies none --scales none`); low at its 30 Hz cap, medium
and high at 60 Hz; each run alone in its own capped scope (low 6 G; **medium needs 7 G and high 9 G**: at 6 G and 7 G
the scope killed them about a minute in). Rounds are one-round calls merged for `tools/perf-report.mjs` (a round
takes about 3.5 min). Work folder `~/.cache/thirdlight-phase53/work/53.0-c/` (`m3–m5`, `h2–h4`, `t-*`, `G1`, `G2`,
`ps-town.json`, the merged `{medium,high}-rounds.json` and their `perf-report-*.md`, `progress.txt`). Medium and
high frame times are **unverified on target hardware**: what they give is shares and scaling against low. Older
numbers are the survey's (§1 of `survey-53-performance.md`), one round each, a different hour: beside, never a
difference.

**GPU by tier** (median of 3 rounds, lowest–highest; scaling = this tier ÷ low; share = of the tier's frame at its
cap, 33.3 or 16.7 ms):

| ms | low (3 rounds) | share | medium (3) | × low | share | high (3) | × low | share | older (low: 49g 146476af; medium: 49g.0) |
|---|---|---|---|---|---|---|---|---|---|
| near | 3.89 (3.58–3.96) | 12 % | 8.34 (6.02–8.65) | 2.1 | 50 % | 16.90 (15.23–17.01) | 4.3 | 101 % | 2.24; medium below resolution |
| far | 3.80 (3.58–3.82) | 11 % | 4.54 (4.18–4.77) | 1.2 | 27 % | 8.94 (8.74–9.10) | 2.4 | 54 % | 3.46; 0.90 |
| shadows | 1.53 (1.29–1.74) | 5 % | 1.27 (1.22–1.32) | 0.8 | 8 % | 2.15 (1.51–2.55) | 1.4 | 13 % | 0.73; 0.59 |
| lighting | absent (direct only) | — | 2.87 (2.47–3.18) | — | 17 % | 3.44 (3.20–3.72) | — | 21 % | absent; 1.85 |
| post | 0.99 (0.80–1.22) | 3 % | 0.98 (0.83–1.11) | 1.0 | 6 % | not readable (−0.12; −0.24–0.27) | — | — | never read |
| fluids; effects | below resolution; absent | | below; absent | | | below; absent | | | below; absent |
| GPU frame (intercept) | 10.81 (10.50–11.82) | 32 % | 15.94 (15.54–16.87) | 1.5 | 96 % | 31.23 (29.92–40.63) | 2.9 | 187 % | 11.06; 31.09 |
| categories' sum | 10.21 | | 18.00 | | | 31.43 | | | |
| resolution | 0.46 (0.20–0.47) | | 0.33 (0.19–0.43) | | | 0.96 (0.28–1.22) | | | — |
| missed at no load | 1–3 of 89 | | 37–47 of 119–148 | | | 41–43 of 96–101; 18 of 20 | | | 4 of 89; 40 of 154 |

Medium and high do not hold 60 Hz on this host at no load (ballast held −1 in every round), so their categories
are read past the cap at a lower clock. High's post reads nothing past its resolution in all three rounds (bloom,
contact shadows and reflections sit in the stack there): not resolved, not looked into. h4's ballast line sloped
below zero (−0.08 ms a copy), so its 40.63 ms frame is the high end only; its far selection was smaller (2,428 nodes
against 4,392: the fill had not reached it), as was medium's first round (1,445 against 2,594).

**Threads** (the profile at no load, 120 frames, ms a frame; median, lowest–highest; low over all four of part B's
rounds):

| ms a frame | low | medium | high | older (low, 49g; part A's fix) |
|---|---|---|---|---|
| page | 8.39 (8.05–8.66), busy 0.25 | 12.61 (12.46–15.34) | 16.15 (15.12–29.45) | 7.79 |
| page render / draw submit | 7.11 / 5.77 (5.68–5.85) | 9.22 / 6.88 (6.25–7.13) | 11.78 / 7.81 (6.70–7.96) | 6.30 / 4.73 |
| simulation | 9.32 (6.35–10.40), busy 0.19–0.31 | 23.46 (21.25–65.13) | 98.53 (94.88–102.20), busy 0.41–0.78 | 77.5; 6.30 |
| gameplay blocks | 2.14 (2.07–2.21) | 2.66 (2.38–3.23) | 3.77 (3.45–3.81) | 48.3; 1.98 |
| voxel streaming (self); walk graph stitched | 5.72 (3.57–6.24); 0–1.17 | 13.67 (12.55–25.00); 4.1–5.9 | 55.40 (45.57–58.17); 3.8–4.6 | 17.1; 3.73 |
| job workers | 24.2 (6.5–25.2) | 59.9 (58.3–188.5) | 102.7 (102.4–162.9) | 11.5; 10.1 |

The simulation thread at high is a frame and more again (98.5 ms), all of it the streamer (`voxelStream` 84–90 ms,
its own `voxel streaming` span 46–58 ms) with the workers saturated: the far selection at high (4,392 nodes, 72,725
bricks) is four times low's. Not traced (noted for after: 53.4's).

**Memory by entry at low** (`--rounds 0 --memory-tally`, the page's memory report `counters.memory`,
`page-memory.ts`, every entry of `MEMORY_BUDGET_BY_TIER`; one reading after the fill, `t-low.json`; MiB):

| Entry | side | measured | budget | use | 46e.19 (2026-11-20) |
|---|---|---|---|---|---|
| voxelStream | page | 87.1 | 768 | 11 % | 98.6–144.7 |
| regionStitch | page | 2.1 | 8 | 27 % | 2.0–4.3 |
| walkGraph | page | 5.4 | 16 | 33 % | 5.1–10.0 |
| physics; farSelection; sceneObjects | page | no count on the page | 512; 48; 32 | — | — |
| voxelCover | page | 0 (no cover on the town) | 32 | 0 | — |
| farGpu | gpu | 90.6 (95,036,082 B) | 384 | 24 % | 76.9–92.2 |
| textures | gpu | 128.1 | 512 | 25 % | — |
| voxelMaterials | gpu | 32.0 | 1,024 | 3 % | (new in 49h) |
| sunField | gpu | 40.0 | 64 | 63 % | 40.0 |
| voxelWalk | gpu | 0 (no light volume at low) | 16 | 0 | 8.1 (volume on then) |
| lightVolume; surfaceCache; probes; sceneColour | gpu | no count (none at low) | 36; 32; 128; 0 | — | 34.8–35.0 (volume on then) |
| fluidRipples | gpu | 0 | 0.3 | 0 | — |
| undo | backend | not on the page | 64 | — | — |
| rows that count: page; GPU | | 94.6; 290.7 | 1,416; 2,196 | | |
| page heap; GPU process (target 1,536; 2,560) | | 636; 1,077 (part B's rounds 603–624; 1,024–1,088) | | 41 %; 42 % | 609; 958 (49g) |

At medium and high (one tally each, the rows the tiers add): voxelStream 135.4 / 231.8 of 768 / 1,024; **farGpu
195.6 of 384 at medium and 377.9 of 384 at high** (4,392 nodes); lightVolume 34.8 of 36 / 46.8 of 48; voxelWalk 4.1
/ 8.1 of 16; page heap and GPU process 719 / 1,624 MiB (medium; rounds 670–776 / 1,277–1,587) and 1,035 / 2,201 MiB
(high; rounds 809–1,056 / 1,731–2,002), renderers' resident set 2,796 and 3,587 MiB (low 2,521). Medium and high
have no hardware target of their own in the table.

**150 m/s travel** (`run.mjs coverage --export --keep-export --quality low`, then staging stopped, `coverage --dir
<export> --quality low --speed 150`, two flights of the same export, the export deleted after: 47a.13's route and
commands; plain run only, no cover or grids):

| | G1 | G2 | 47a.13 (6c1dec96, 2026-11-24) | 46e.19 |
|---|---|---|---|---|
| longest page frame; frames over 100 ms | 109.8; 1 | 92.6; 0 | 59.1; 0 | 48.6, 57.9; 0 |
| longest simulation frame (its top span) | 53.1 (voxel streaming 38.9) | 69.4 (voxel streaming 53.6) | — | — |
| missed a minute; flight p95 | **57.6**; 39.8 ms | **59.5**; 39.5 ms | 13.7 | 16.5, 11.0 |
| ground; full detail; nothing pending after the stop (s) | 0.03; 6.97; 11.91 | 0.02; 6.27; 12.17 | 0.03; 4.87; 9.27 | 0.03; 4.21–4.37; 8.45–8.59 |
| falls (of 34 drops); holes | through 0; 0 of 1,970 | through 0, one `lower`; 1 of 1,969 (one frame at 4,436 m) | through 0; 0 | through 0; 0 |

Ground and fall-throughs are as before. Missed frames a minute are about four times 47a.13's, and full detail and
nothing pending 1.4–2.9 s later: a different hour and twelve days of phases (47b–49h), so this is the before, not a
regression measured; where it went is 53.4's to read.

**Play start** (`run.mjs play-start --plays 3 --quality low`, the town warm, one page, `ps-town.json`; ms from the
press; cold first play not run: it needs the town's texture caches moved aside and back):

| | plays 1, 2, 3 | 49f.5 "Measured after", town warm (5 plays) |
|---|---|---|
| start answer | 370, 66, 70 | 78–1,486 |
| first frame | 1,569, 1,007, 549 | 487–2,396 |
| first near chunk in view | 2,394, 1,562, 1,034 | 1,434–3,662 |
| first far node in view | 2,639, 1,945, 1,425 | 1,944–4,077 |
| near and far counts still 3 s | **23,773, 22,238, 21,836** | 25,519–35,931 |

**The bench sets no tier**: `play-start --quality` only names one in its result; the page draws at the project's
quality, which the headroom bench sets and leaves. The first play-start run followed the high tally and so ran at
high (`ps-town-HIGH-by-mistake.json`: first near chunk 1.4–2.2 s, counts not still in 120 s); the run above
followed a low headroom run (`t-low2.json`), which left staging at low.

**49h's costs:**

- **The slot pool's near pass** (perf row 56): no run-time switch takes the pool's reads out. `limitedGrad`
  (`voxel-surface-sets.ts`) is always in the surface programs; `?surfaceRead` is the light volume's read, not the
  pool's; nothing draws means only. So `near` above (3.89 ms at low) includes the pool, unsplit. To split it a page
  flag would have to build the surface programs with plain `grad` reads (no widening), and one with the mean read
  only where no slot is held, as row 56 says; not built (53.0 measures only).
- **The far glow** (row 57): at low every reading of this item (part B's four rounds, `t-low`, `t-low2`) drew the
  same selection as row 57 (1,037 nodes, 17,953 bricks) and **95,036,082 far GPU bytes: row 57's 95.0 MB exactly**;
  `far` 3.80 ms (3.58–3.82, 3 rounds) against 3.42 at 49h.8 (a different hour, inside this host's run-to-run moves).
- **The pool's bytes per tier** (`fill.materialPool`, the device's tally): the same at all three, 256 slots of
  1,024² (the cap of 256; the town's sets are 1,024² files), 18 textures resident (6 sets × 3 maps), arrays of 8
  layers × 11 levels, **33,555,072 B (32.0 MiB)**, against the `voxelMaterials` entry's 1,024 MiB at low and medium
  and 2,048 MiB at high (3 % and 1.6 %). 49h-a's whole arrays were 25,166,304 B at every tier.

#### Close

three.js: npm's newest is 0.187.0, the version pinned; nothing to assess, no update. `df`: 17 G free (74 %) at the
start. Review by a fresh agent of `2eed18ce..HEAD` (packages and tools): no MUST. SHOULD, fixed in f1e06dea: the
report's sum counted a negative reading (now left out, tested); the post hide's comments and the design page now say
the hidden scene pass also skips the lit materials' reads of the screen stages (AO, contact shadows, reflections:
medium and high only, so at those tiers `post` includes those reads) and an image background's pass; a history
sentence left a source comment. Not done (noted): a test of the hidden frame over a colour or image background;
`anySound`'s wiring is proven by the code read (`sounds` is built once a Play), not by a test. NOTE: the first real
frame after a measurement's hide reprojects the temporal history from before it (measurement runs only). Check at
f1e06dea GREEN 363 s (four checks in 53.0).

### 53.0c

**Reproduced** (2026-12-10, the demo in place on a fresh staging root from `phase-53`, Play at low, WebGPU,
1280 × 720, weather held at `t` 0; 52's cameras): the far field drawn (537 nodes, 9,459 bricks) and once a play the
errors 52 saw: `struct OutputType {}` in `renderPipeline_NodeMaterial_618`, then `renderContext_19`'s command buffer
invalid at submit. A temporary log in each own-target draw named the draw: the far palette's colour material (id
618) drawn with the renderer's outputs SET and a target bound, right before the errors; its other draws in the same
play were made with no outputs. So the lead's mechanism holds: `compileIntoTarget` holds the scene pass's two outputs
(`output`, `velocity`) and target across an async compile between frames, the palette's redraw (started between
frames when the far looks change, `voxel-far-mesh.ts` `checkPalette`) set its own target and kept the outputs, and
three's `MRTNode` keeps only outputs named as the target's textures: none, an empty struct.

**Not 52's.** The palette draw dates from 46d (d116bf13, 2026-11-10) and the held outputs from 2026-10-02
(d546cff5); 52 made the demo's far field draw (its far cache rebuilt to format 6), which is when a palette redraw
first fell inside a held precompile on the demo. No bisect.

**The fix** (one helper, `three-adapter` `own-target-draw.ts` `drawIntoOwnTarget`, on the design page's "also
shared" list): the renderer's target, face, level and outputs put aside, the draw given its own target's outputs,
all put back after (a throw too). Used by the far palette, exposure meter, cookie decode, sky probe, decal pages, far
visibility pass, occlusion oracle, GPU headroom (ballast and copies), impostor bake (its own outputs), shadow atlas and
the reflections' trace and resolve. Units (`own-target-draw.test.ts`, counts on a recording renderer): with the scene
pass's two outputs set, the palette's two draws and the meter's two are made into their own one-texture targets
with no outputs, and the target and outputs are as found after; the helper's face, level, own outputs and throw; a
source test: no file in three-adapter sets a target or outputs outside the helper and its three listed owners, and
each of the eleven draws goes through the helper. After it, the same seven takes: **no page error at all**.

**The sheet: its cause** (traced with temporary probes on a uniform in the far shaders, none committed; the demo in
place on a fresh staging root, the cut camera `demo-cut-w`). With the level 1–2 meshes hidden the frame is unchanged
(the ground there is not what shows); with the far shade's depth pushed to the far end the level-1 ground and its
trees show where the sheet was (the near ring is drawn and loses the depth test); discarding the inside hits changes
nothing; discarding far hits where the cover is 0 removes the sheet, discarding them where it is above 0 does not;
coloured by the cover and by height, the sheet's hits lie where the cover is 0, under the cover's box (below −48 m,
strips in its layer 0), about 90 m under the eye and 150–300 m away: far boxes' faces entered under the ground,
normally behind the near ground. They win because of the far depth: **the demo's camera far plane is 100 m** (no
`camera_far_m`, a virtual camera with no far: the lens default), and the far draws' depth (`far-depth.ts`) is the
camera's own only up to `FAR_DEPTH_SPLIT` (0.5) of it, 50 m; past it logarithmic over 50 m–64 km inside the same
depth range the near field writes from 50 to 100 m. A far hit at 150 m sorts as if 2 % of the way from 50 m to 100 m,
so in front of near ground past about 57 m: the sheet starts at the near rings' "about 50 m" D1305 names. The town's
camera far is 1,500 m (split 750 m, past its near field): no sheet there.

**Not 52's.** The far depth's split dates from 46d (ad8b9da3 / 73adedac, 2026-11-09/10) and the 100 m lens default
from the cameras' settings; 52 made the demo's far field draw (its far cache rebuilt to format 6), and the near
rings past 50 m first met far hits behind them there. No bisect.

**The fix** (at its cause, through the near cover and the far depth; no format): the frame keeps the projection's far
plane at least the near cover's reach over the split (`adapter-frame.ts`: `max(lens far, farPlaneHolding(reach))`;
`far-depth.ts` `farPlaneHolding`; the reach the cover's farthest corner from the eye, `FarCover.reachFrom`, the CPU
twin of `behindNear`'s reach, the most over the drawn worlds by `nearReachOf` through `VoxelDrawnLevels.nearReach`;
`VoxelWorldDraws.fars()` replaces `checkFarFeedback`, the class at its 80 members). The demo's cut camera: reach
271 m, far plane 542 m; the near field is drawn to its cover's reach whatever the lens. Units
(`near-reach-depth.test.ts`, counts): the reach is the farthest of the cover's 8 corners, null before a cover, the
most of two worlds; with the demo's cover and a 100 m far plane, pairs (near surface, far hit behind it) sorted the
wrong way exist past 50 m and none within it; with the frame's far plane none out to the reach; a 1,500 m lens kept.

**The takes after the fix** (all ten of 52's cameras, low, two runs of 8 and 2; 52's takes in
`~/.cache/thirdlight-phase52/work/52.0/demo-baseline/`): no page error in either play (`pageErrors` empty, no WGSL or
command-buffer line in the run or staging logs, the far field drawn: 537 nodes, 9,459 bricks).
- `demo-cut-w`, `demo-cut-s` (30 m up): Sees continuous brown ground and trees from the near models to the crest,
  the meadow patch and the lake shore (s) where 52 showed the sheet with its pits and skirts. Wrong: a faint thin
  straight line across the ground at the left of `cut-s` (present as a sky line in 52's too). Sure: yes.
- `demo-level1-w`, `demo-level1-sw` (20 m up): Sees trees and ground through the level-1 edge to the far field's
  crest, no skirts. Wrong: none seen. Sure: yes.
- `demo-mesh-end-w`, `demo-mesh-end-s` (30 m up): Sees the wood to the crest, the lake and the hills past it (s).
  Wrong: none seen. Sure: yes.
- `demo-trees-above` (25 m up): crowns as models over continuous ground, no sheet past them. `demo-trees-eye`: as 52.
  Sure: yes.
- `demo-cover-w`, `demo-cover-s` (eye height): Sees ground cover and trunks; past them pale ground where 52 showed a
  grey skirt band. Wrong: the far ground past the trees is pale (the fog's colour at the hit), as 52. Sure: mostly.
Kept: `~/.cache/thirdlight-phase53/work/53.0c/keep/` (before/after cut-w, fix-demo-cut-w, -cut-s, -mesh-end-w).

**The town's far L-pictures** (`--only`, against 52's pack `gate-phase-20261209-175457`): L05, L16 (retaken alone:
as 52's), L17, L18, L70: as before. L71: as before but the pool at the far end shows its water where 52's showed its
dry bowl (not a far-field change: the town's far plane, 1,500 m, is past what the reach asks; not traced further).

**The demo's frame at low after the fix** (`--measure`, start view, weather held, 5 repeats; median and spread; a 6 G
scope was OOM-killed at the start view, the run taken in 7 G as 52's): 53.0e's before.

| | 53.0c (far plane 542 m) | 52 after the deploy (100 m) |
| --- | --- | --- |
| presented | 25.3 fps; median 32.7 ms, p10 9.0, p90 69.2, worst 178.2 | 28.2 fps; median 35.8, p10 8.9, p90 61.7 |
| GPU frame | 34.22 ms (resolution 1.68) | 34.0 (0.86) |
| near / far / shadows | 4.76 (0.24) / below resolution / 4.64 (1.43) | 4.85 (2.73) / ≥ 2.29 (0.54) / 2.10 (1.61) |
| post / plants | ≥ 23.21 (0.74) / ≥ 24.41 (0.36) | ≥ 22.78 (1.53) / ≥ 24.0 (2.58) |
| rings | level 0 4.01 (0.76); mesh rings, pieces, coarse bricks below resolution; stamped ≥ 13.0 (0.72), cover 11.81 (0.6) | level 0 4.74; stamped 12.76, cover 11.95 |
| page / simulation | 9.2 ms a frame (26 % busy; draw submit 6.6) / 15.8 ms a step (23 %) | 9.5 (27 %; 7.6) / 16.4 (25 %) |
| drawn | 146 chunks (64 / 82), far 537 nodes; plants 2,340 of 10,713 | the same |

Post and plants hold the frame as before (D1304, 53.0e). Shadows 4.64 against 2.10 is outside the spreads: likely the
longer far plane (the follow shadow's casters past 100 m), not traced; the rest inside the spreads.

**The reviewer's call (far plane)** (2026-12-10, the owner's delegate, read only; `review-farplane.md` in the work
folder; §7): keep the raise as built, with three additions, built as 53.0c-b. (a) `far-depth.ts` `ViewFarPlane`: the
lens's far kept apart from the camera's, the frame's far plane `max(lens far, farPlaneHolding(reach))` from it each
frame, never from last frame's raised one; without a lens, the camera's far before the first raise (or one its host
set since). Unit (`near-reach-depth.test.ts`, counts): lens 100 with reach 271 → 542, reach gone → 100, a 1,500 lens
kept; no lens: reach 271, 100, none → 542, 200, 100; a far its host sets is the one raised from then on. (b)
`shadow-view-far.test.ts` (counts, a renderer culling each render by the camera it is handed): at a view far plane
of 100 and 542 m from the same eye, the key light's square and camera are equal (half extent 26, near 0.5, far 48,
its position), the boxes drawn into the dynamic (12) and static (19) maps are the same ones, and the atlas's
requests, tiles and records over 12 frames for shadowed lights at 30 m and 150 m are equal (the 150 m one ranks 0
either way); the same renderer draws more of the scene into the view at 542 than at 100. (c) The `camera_far_m`
tooltip and the manual's camera page ("Where a voxel world draws, the far plane is at least the detailed ground's
reach"); D1350 (scripts' `worldToScreen` reads the lens's far: a drawn point past it answers off screen), not built.

**The A/B** (the demo in place, a fresh staging root, one play at low, start view, weather held; 8 alternating
rounds, the raise on (even) and off (odd) through a temporary page switch, not committed; GPU by category, 2 repeats a
round; ms, each round's median):

| | raise on (far 5,721 m) | raise off (far 100 m) |
| --- | --- | --- |
| shadows | 3.30, 2.18, 3.08, 3.80 (median 3.19) | 2.14, 3.05, 3.49, 3.33 (median 3.19) |
| near | 4.09, 3.49, 3.37, 3.57 (3.53) | 5.43, 5.23, 4.18, 6.41 (5.33) |
| post (≥) | 23.10, 21.82, 22.11, 21.74 (21.97) | 22.67, 22.36, 23.31, 22.41 (22.54) |
| plants (≥) | 24.78, 24.72, 24.46, 24.91 (24.75) | 27.50, 23.25, 24.73, 24.96 (24.85) |
| far, fluids, effects | below resolution or under 1.2 | the same |
| frame GPU | 32.66, 31.03, 31.53, 33.46 (32.10) | 32.05, 33.83, 32.41, 34.11 (33.12) |
| key light; casters | half extent 26, near 0.5, far 48, the same position; dynamic map 261, static 45 | the same |

Counts equal in every round (the atlas had no shadowed local light to plan at this view). Shadows: no change measured
(the rounds overlap; 52's 2.10 and 53.0c's 4.64 both lie in this run's 2.1–3.8 ms): the "rise" was the reading's
spread, not the raise. Accepted as the verdict says; 53.0e's before for shadows is about 3.2 ms (spread about 1.6),
`docs/perf-recommendations.md` row 58. `near` reads about 1.8 ms LOWER with the raise on (not traced: with the far
plane at 100 m the measurement's near-hidden frame shows more far field). No page error; the demo's 1,775 voxels
region files byte-identical before and after, its revision 767 before and after (no bench object placed).

**Found in the A/B: the far plane at the demo's start view is 5,721 m, not about 540** (D1351, open, not fixed here):
`nearReachOf` takes every drawn world's cover, the structure grids' too (the store, grid 3; the pump station, grid
4), and a grid's cover corner is in the grid's own frame while the eye is in the page's, so its "reach" is about the
eye's distance from the page origin (2,860 m here). Nothing in the A/B moved with it (counts equal, no cost
measured); its depth precision over 0.1–5,721 m is not checked.
**D1351 fixed** (53.0c-c): `nearReachOf` takes the eye into each far view's frame through its root (under the grid's placed
root) before measuring its cover; grids kept (their near surfaces share the depth range). Units: a grid at 2,800 m reaches its own corners, the demo-like case gives 542.

**`demo-cut-s`'s two marks** (keep/fix-demo-cut-s.png, against 52's take; both are in 52's too, so not the raise):
- The small green blobs over the lake at top left: plants standing over open water with no bank drawn under them
  (crowns above the water's surface, nothing below), so floating plants or plants rooted on the lake bed, not trees
  on a far bank (none is in view). Not traced; the demo's dressing rules can set a `waterDepth` range, so its rules
  may admit submerged ground (a demo request, not an engine row, if so).
- The thin pale line across the ground at the left: one straight line over uneven ground, neither along a chunk row
  nor along the view (so not a chunk or ring seam that follows the ground); with the short straight line in the sky
  over the lake it reads as something drawn in the air, not identified (no wire, cable or line object in the demo's
  scene). Not a defect row until identified.

### 53.0d

**The write-path proof (before relying on links).** Every file the backend writes under a project folder goes through
the workspace's `writeAtomic` (a `wx` temp file renamed into place, `write.ts`: region files, the plants and props
overlays, the world manifest, content and scene files, assets, sidecars, the bake's brick files, the far cache's
single files) or into a fresh folder swapped in (the far cache's whole build, `swapFarCache`; a side channel's level
folder removed and written anew). A rename gives the copy a file of its own and leaves the town's link untouched.
Written in place, and so never copied: the voxel undo's spill files (`DiskUndoSpill`, `cache/voxel-undo`, emptied when
a world opens), the ownership claim (`.thirdlight/`, `ownership.ts` reclaim) and the held bytes' times (`utimes`,
`.thirdlight/held`). `admin-routes.ts:327` opens with `'w'` only inside the exporter's fresh `mkdtemp` folder under the
export root, outside every project. No backend copy command exists (`createProjectFrom` takes templates only); the
copy's identity is its folder (projects in `<root>/projects/<id>` need no registry), `project.json`'s id and name,
and every `projectId` in `content.json` and the scenes (their own and their command records': a record naming another
project makes the copy unopenable, `retry_records_invalid`, found by the unit test). Linked: everything else (voxels,
far cache, assets, sources, the import cache).

**What is built.** (b) `picture-areas.ts`: docs, tests, the MCP adapter, the protocol, the exporter's scan and tools
outside the benches take none; fog, fluids, plants and cover, see-through, the light volume, effects, material sets
and the editor take their ids (12, 15, 16, 5, 6, 1, 5 and 32); any other package path, the lockfile and the picture
code take all 104. `tools/gate.sh phase` writes `changed-paths.txt` from the merge base with main and the choice into
the summary (`pictures chosen: …`), `pictures.json` (`choice`, `untouched`, `runSeconds`) and the README;
`--pictures all` and `tools/gate.sh pictures [--only IDS]`. Untouched pictures: `not taken: untouched`, not failed,
one line in the read's skeleton, "as the previous pack" on the review page (unit: a 3-of-104 pack, 101 untouched,
2 failed; the page counts 3 cards). (c) the headroom JSON carries `gpuCategories`; the report shows all nine (plants,
fog) and reads older results by their measured categories. (a) `bench-world.ts`, `run.mjs bench-world <name>
[--rebuild]`, light-shots `--bench-world` (no placing, no undo; facts from the record; a way's `+impostorSize` refused),
the picture command makes a missing or stale world first (60 min) and falls back to place-and-undo on the town when
it cannot; the forest's 45-minute run limit is gone. Key parts: bench, options, `codeDigest` of its modules with
packages external, 13 stored-format versions, sha256 over `voxel-slice/voxels/`. Unit (bench-world.test.ts, real
backend over HTTP): a generated world copied (3 files written anew, the rest links, every voxel file `nlink` 2), the
bench lake placed into the copy: over 5,000 cells differ between copy and town, the town's voxel files sha256-equal
before and after, the untouched region files still shared, the rewritten ones not; the key moves with each of its five
parts and not with order or comments.

**The proof run (2026-12-10, staging, 17 GB free at the start, 6.1 at the lowest).** Before, from 52's run
(`gate-phase-20261209-175457/pictures.log`, seconds a run including place and undo): day 418, lamps 61, cover 229,
water 314, dayVolume 159, lampsVolume 79, seeThrough 40, staticProps 38, sets 75, fires 41, farGlow 20, cards 38,
forest 1,800 (cut at the then 30-minute limit), farFog 5, fogLamps 52, fogIndoor 54, staging screens 476, yard screens
230; 4,129 s in all.

*The worlds* (each `run.mjs bench-world <name>` detached in a 7 G scope; own bytes by `ownBytes`, links counted once,
`du` agrees): forest 110 MB, 699 s (place 682, far 13); cover 93 MB, 108 s (place 97, far 6); water 59 MB, 69 s
(place 9, far 40). Together 0.24 GB of the 2 GB allowed. Two faults found and fixed in the command
(bench-world-cli.ts, bench-world.ts, unit in bench-world.test.ts): (1) the water world was released one command
ahead of its far cache (world revision 5564, cache 5563; a follow-up landed 15 s after the single far read), so at
the next open the backend started a whole far build that had not landed after 25 minutes, and the first run's eleven
water takes drew no far field (0 far nodes, sea-far refused "no voxel draws"). Now the far cache is read until the
backend answers it built at the world's revision on disk twice 5 s apart, a world still behind after its release is
removed (exit 6), and a world is fresh only while its far cache is current. Replacing a world also needed a takeover
(the backend keeps the old one's release: `workspace_closed`). (2) The key's town digest hashed `world.json` with its
revision, which every place-and-undo run on the town moves (52's runs did too): every whole-set run would have made
the three worlds again. The manifest is now hashed without its revision. With the new key the three were made again:
forest 110 MB, 780 s (place 759, far 17); cover 93 MB, 119 s (place 104, far 11); water 102 MB, 90 s (place 6, far
79); together 0.29 GB. Then a water place-and-undo on the town (revision 5571 to 5585) and the command answered all
three "fresh, nothing to do" (1 s each).

*The takes* (`tools/gate.sh pictures --only` the forest's L57–L61, the cover's L25–L28, L69, L72, the water's
L29–L36, L38, L40, L41, and L37 for the day run's place and undo), seconds a run as total (place / take / undo):

| run | 52 (placed, undone) | first, from the cache | second, warm |
|---|---|---|---|
| forest (5) | 1,800 (cut) | 98 (2 / 94 / 1) | 91 (2 / 88 / 1) |
| cover (6) | 229 | 93 (1 / 91 / 0) | 91 (1 / 88 / 0) |
| water (11) | 314 | 223 (1 / 221 / 0), no far field | 173 (1 / 171 / 0) |
| day (L37 only) | 418 (27 cameras) | 53 (1 / 51 / 0) | 50 (1 / 48 / 0) |
| whole command | | 474 | 409 |

The second run took from the worlds the first used (each "ready (1 s)", no rebuild); water's first valid takes are
the second run's, after its world was made again. For the forest, cover and water the three placements cost 682, 97
and 9 s to make once, against 1,800+, about 200 and about 150 s of place and undo every run in 52.

*The read* (each take opened beside 52's pack, `read.md` of `gate-pictures-20261210-040745`; kept:
`work/53.0d/keep/`): 22 as before (the forest five, the cover six, ten of the water's, L37), differing only in the
waves' and the wind's moment; L33 (water-line) changed, worse: two grey bands where 52 showed the lake's blue surface
out to its rim. Retaken alone at the branch head (the same) and placed and undone on the town without the cache (the
same, `L33-town-placed.png`): not the cache's; D1352. No change from 53.0c's far plane shows in the other 22. The
cameras of the three runs see only their own world (separate projects; every placement is in its world, the town's
region files untouched).

*The town.* After every world and every picture run `voxel-slice/voxels/` was sha256-identical to the list at the
start (3,074 files). The two diagnostic place-and-undo runs on the town (L33 without the cache, then the key's proof)
moved only `far/world.json`'s revision (5557 to 5585), as every place-and-undo run of 52 did; the 3,073 other files,
every region file among them, are identical to the start's list. Staging stopped; no process left; raw takes deleted.

*Part 4, items 9–12.* (9) The three runs' cameras see nothing the others place: each run opens its own project, and
the forest's five takes match 52's. (10) A pack of fewer than 104: unit (07e7c8f7, a 3-of-104 pack with 101 untouched:
not red, the page counts 3); these `--only` packs of 23 and 1 ran GREEN. (11) The forest's run limit: no
`RUN_TIMEOUT_MS` left; a light-shots run has the picture command's default 30 minutes, making a world 60. (12) A way's
`+impostorSize` with `--bench-world` is refused (light-shots-cli.ts), so drawing-field runs stay on place-and-undo.

*One more placement cached where place plus undo passes 120 s.* None. From 52's run logs, the other runs' placements:
day and dayVolume place 2 props (1 s today, undo 0) and day the bench fog (two strokes of 5,150 and 4,372 cells and a
body, the whole fogLamps run with them 52 s); its 418 s are 27 cameras' takes (their settles alone 220 s). Lamps,
lampsVolume, staticProps, sets, fires, farGlow, cards, fogLamps and fogIndoor are 20–79 s whole runs. The editor
screens' 476 and 230 s are screens, not bench placements (the world map's longest step is a 65 s settle after a jump).


*D1352 (L33).* Cause: the camera, not the branch. L33's eye stands at the lake's level (-0.5 m, `water-line` in
`lighting-cameras.ts`, its unit pins it there) on a surface whose waves move it, so which side of the water the eye is
on, and where the near plane cuts the line, is the wave's moment at the take. Evidence, L33 alone from the cached water
world (`work/d1352/keep/`): with 53.0c's far-plane raise switched off by a temporary uncommitted switch, under the
surface (grey underside over the whole upper half); with `packages/` exactly at main 38f60d95 (52's engine, both 53.0c
changes out) and today's tools, the same grey bands as 53.0d's takes; at the branch head with nothing changed, above the
waves: the blue lake out to the far shore under the green hill, the waterline across the lower third, as 52's pack.
51's pack was above, 52's partly under (its read: "the eye landed below the waves this time"), 53.0d's three under, this
head take above. No engine change; nothing built. The other water pictures were read as before in 53.0d's warm run at
the same engine code. The region files sha256-identical to the list after every run; staging stopped.

### 53.0e

**Done (two agents, 2026-12-10): the cause is the engine's, in the temporal upscale's jitter; fixed in befdab1b.**
The demo in place on a fresh staging root (`phase-53`), Play at low, WebGPU, 1280 × 720, 30 Hz cap, weather held at
`t` 0, each run alone in a 7 G scope; GPU readings are medians of 5 interleaved rounds (spread = interquartile range).
The first agent's trace (below, to "The plants by rule") named the interaction; the second located it.

**The readings 52 and 53.0c gave were the load's room, not the categories' time.** The GPU measurement aimed its load
at 53.3 ms whatever the frame (`max(1.5 × cap, cap + 20)`); a category over about 20 ms left a hidden window under the
cap and read only that room, flagged `≥`. Post (≥ 23.21) and plants (≥ 24.41) both read it. Fixed (241f6a98,
`gpu-measure.ts` `loadAimMs`): the load is aimed again from the line's intercept so a window with the whole frame's own
time hidden stays past the cap (unit: two categories of 20 and 18 ms on a 46 ms frame read 20 and 18, no lower bound).
The town at low (frame about 10 ms) keeps the old aim.

**Post by stage** (new: `GPU_PASS_POST_STAGES` in project-model, one registered hide per stage, `post-stage-hides.ts`;
read `by: 'stage'` inside `post`, no budget row; a stage hidden is left out of the plan the stack is built from, the
meter skips its read). At low on the demo only two stages are built: `antialias` (the temporal upscale's resolve and
history with the scene pass's motion target; hidden, the plain upscale at the same scale) and `grading`. No fog march,
fog volumes, underwater, screen stages, bloom or DOF are built at low on the demo; the exposure meter is not metering.

| start view, low | frame GPU | near | far | shadows | post | plants | rings (plants) | stages |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| everything (before1) | 33.84 | 6.56 (1.03) | below res. | 4.18 (0.66) | 23.92 (1.46) | 25.30 (2.31) | stamped 13.70 (1.39), cover 11.47 (1.42) | antialias 22.81 (1.54), grading below res. |
| `antialias` held out (split1) | 11.11 | 3.96 (0.39) | 0.67 (0.26) | 3.50 (0.01) | 1.37 (0.72) | 3.31 (0.04) | | |
| plants held out (split1) | 7.05 | | | | | | | antialias below res. (−0.31, 0.08) |
| occlusion off (`?occlusion=off`) | 27.90 | 5.96 (0.61) | 3.25 (0.06) | 3.26 (0.22) | 10.07 (1.33) | 13.40 (0.76) | | |
| `demo-trees-eye` (before1) | 35.65 | below res. | below res. | 5.79 (2.08) | 26.15 (0.29) | 31.83 (1.82) | stamped 17.25 (0.59), cover 14.95 (0.62) | antialias 23.27 (1.73) |

**The cause: neither half alone.** With the temporal stage held out the categories add up to the frame (11.1 ms:
plants 3.3, post 1.4); with the plants held out the temporal stage reads nothing; with both drawn the frame is 34 ms.
About 23 ms is an interaction of the plants (stored copies and cover, the culled table's rows) with the temporal stack
(the motion target in the scene pass and the jittered resolve), and the depth pyramid's two passes double it: with
occlusion off the overlap is about 9 ms and the frame 27.9 ms (29.8 fps presented, at the cap). Engine, not asset: the
plants draw few triangles (GPU read-back at the start view: 614 copies in view, 473k triangles, by level 42 / 83 / 434 /
47 / 8 copies; cover 1,055 copies, 425k triangles; 574 indirect draws a frame by shadow cameras), the trees' LOD switch
points are the asset's own (`screenSizes` 0.5, 0.25, 0.1), and the copies' picks run on 159–170 frames of about 820
(the rest skipped as still): not a pick a frame. Not yet located inside the interaction: what of the plants' draw
costs more under the motion target and the jitter (their wind's previous place, the rows' previous place, the two
passes' lists under a jittered pyramid). The occlusion half is 53.5's A/B (§6 q1).

**The plants by rule** (CPU stats at the start view, stored copies 4,680 = 2,340 models + 2,340 blob discs; levels
0–4 = 176 / 322 / 1,826 / 127 / 33): the forest's spruces (rules 0–1: 494 copies, 30 at level 4, the impostor),
pines (3–4: 335), birches (5–6: 273), shrubs, snags, stumps and boulders at levels 1–2 of their own sets; every large
species draws mostly at its level 2 (1,100 triangles for the trees).

**Memory by entry** (the demo, first read; low; start view): page heap 1,223 MiB, GPU process resident 1,794 MiB,
renderer RSS 3,498 MiB (peak 3,951). The report's entries: page 101.7 MiB of 1,416 (voxelStream 85.9, walkGraph 9.7 of
16, regionStitch 1.9, voxelCover 2.4, physics 1.8); GPU 411.7 MiB of 2,244 (textures 148.1 of 512, voxelMaterials
128.0, farGpu 52.9 of 384, impostors 42.7 of 48, sunField 40.0 of 64). The device holds 566 MiB of textures (161): the
voxel material pool 3 × 42.7, `exposed_bedrock` at 4096² × 3 (64 MiB: the demo's, a 4K set at low), the sun's shade
lines 2 × 16, the temporal upscale's three 1280 × 720 half-float targets 3 × 7. About 1.4 GB of the GPU's resident
memory and 1.1 GB of the page heap are in no entry.

**The takes before** (before1, low): `demo-trees-eye`: spruces, pines and birches as models, ferns and litter, no gap;
Wrong: nothing seen; Sure: yes. `demo-trees-above`: crowns over continuous ground to the crest; Wrong: nothing seen;
Sure: yes. Kept: `work/53.0e/keep/before-demo-trees-eye.png`, `before-demo-trees-above.png`.

The demo: ownership `released` before each open; its 1,775 voxels region files sha256-identical before and after;
every camera and timeline deleted by its own command (30 objects in the start scene); revision 767 → 783 (the bench's
creates and deletes); no page error; staging stopped.

**The cause located (second agent).** A new instrument times every pass by its own timestamp queries
(`tools/voxel-bench/gpu-pass-tally.ts`, `scene-shots --pass-tally N`: per pass its GPU ms, draws, dispatches and
pipelines, the queue's writes and bind groups a frame; three's own query slots resolved where it times a pass). At
the start view (30 frames each): with the temporal upscale the GPU frame is 32.9 ms, the scene pass's first half
18.8 and its second 12.3 ms (the resolve 0.55: the view was holding, so the jitter did not move); with `?taau=off`
13.9 ms, 10.2 and 0.49. Same draws in both (336 and 314; 263 and 298 indirect), same writes a frame (5, 18 kB), so
nothing re-uploads or re-selects. What differs is the culled table's count of row draws by another camera: **554
a frame with the temporal upscale, 20 without** (the shadow map's). A probe (not committed) in the copies' camera
test read `notSame` on every row draw, the projection's entries 0, 8 and 9 apart. three's
`PerspectiveCamera.setViewOffset` sets the camera's aspect to the full size it is given, here the input's size in
whole pixels (853 × 480 = 1.7771 against the canvas's 1.7778). Entries 8 and 9 (the jitter) the view's test leaves
aside; entry 0 it does not. So on every frame drawn with the jitter, every draw that culls inside for the view (the
stored copies' and cover's rows, batches, merged cells) took the view's camera for another camera and drew every
copy its list held (2,264 listed against 614 in view), in both passes of the pyramid's frame. Plants held out, the
rows drew nothing; the temporal stage held out, no jitter: hence "only together". Engine, not asset; not the
temporal upscale's own cost (its resolve is 0.5 ms).

**The fix** (befdab1b, `post-taau.ts` `jitterKeepingAspect`): the jitter's view offset gives the lens its own aspect
back, so it moves the projection's entries 8 and 9 only (also no 0.04 % stretch from the input's rounding). No
new path: the copy rows, the culled table and the draw block are as they were. Unit (`copies-gpu.test.ts`, by
counts): the real TAAU node's jitter over three frames keeps `view.is()` and the view's draws list the copies in
view, fewer than all; three's own offset lists all (the test fails without the fix: aspect 1.77708). Units for the
first agent's diagnostics: `byRule` adds up to the whole with a rule's blob discs apart and triangles by level
(`stored-scatter.test.ts`), `trianglesByLevel` on two levels (`copies-gpu.test.ts`); the tally's summary
(`gpu-pass-tally.test.ts`).

| low, 5 rounds | frame GPU | near | far | shadows | post | plants | rings (plants) | stages | presented |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| start, before (before1) | 33.84 | 6.56 (1.03) | below res. | 4.18 (0.66) | 23.92 (1.46) | 25.30 (2.31) | stamped 13.70, cover 11.47 | antialias 22.81 (1.54) | 28.4 fps, p10 8.4 / p90 62.7 ms |
| start, after (after1) | 9.93 | 3.71 (0.37) | below res. | 1.92 (0.36) | 1.24 (0.24) | 3.05 (0.20) | stamped 1.84 (0.06), cover below res. | antialias 0.64 (0.25) | 29.9 fps, 29.9 / 36.9 |
| `demo-trees-eye`, before | 35.65 | below res. | below res. | 5.79 (2.08) | 26.15 (0.29) | 31.83 (1.82) | stamped 17.25, cover 14.95 | antialias 23.27 (1.73) | 27.5 fps, 8.1 / 64.6 |
| `demo-trees-eye`, after | 9.41 | 1.81 (0.10) | 0.51 (0.34) | 1.55 (0.38) | 1.16 (0.47) | 5.98 (0.18) | stamped 3.24 (0.24), cover 2.74 (0.05) | antialias below res. | 29.9 fps, 32.5 / 34.2 |

By pass at the start view after (30 frames): GPU 11.3 ms, the scene pass 9.3 + 0.45 ms, the resolve 0.49; row
draws by another camera 0. Copies in view unchanged (614, 473k triangles; cover 1,055, 425k; at trees-eye 696 and
640k, cover 1,437 and 668k). The frame is at its cap with room: the presented spread closed (the before's 8 / 63 ms
alternation went with a GPU frame over the cap). The ~4.6 ms the motion target still adds to the scene pass at the start
view (one tally each: 14.8 against 10.2 ms with `?taau=off`) is 53.1's (the post item).
**Medium once** (start view, 60 Hz cap, unverified on target hardware): the ballast measurement failed (no GPU frame
times: this host does not hold 60 Hz at medium, as 53.0 found); by pass 23.3 ms a frame (the scene pass 16.8 + 0.56
with its normal and motion targets, the voxel light volume 2.8, the shadow map 1.1), 40 fps presented, row draws by
another camera 20 (the shadow map's).

**§6 q6 not applied**: the plants fit low's frame (3.1 ms at the start view, 6.0 in the wood, frame 9.4–9.9 ms of
33.3). Low keeps `propCellsLevel` 3.

**The takes after** (after1, low; opened beside before1's and 52's baseline): `demo-trees-eye` and
`demo-trees-above`: Sees the same spruces, pines, birches, ferns and litter as before, every tree in place; Wrong:
nothing; Sure: yes (no difference seen). `demo-cover-w`: trees and cover continuous to the ridge; Wrong: nothing;
Sure: yes (52's take had a lighter band at the left horizon, from before this item). `demo-level1-w`: the forest
continuous to the ridge; Wrong: nothing; Sure: yes (52's had a grey step band there, from before this item). Kept:
`work/53.0e/keep/after-demo-trees-eye.png`, `after-demo-cover-w.png`, `after-demo-level1-w.png`. **The bench forest**
(L57–L61 from the cached `bench-town-forest`, `gate-pictures-20261210-062712`, GREEN 95 s) against 53.0d's
`gate-pictures-20261210-040745`: all five the same (Sure: yes); a still camera holds the jitter, so the fix shows in
the frame, not the picture. Motion unverified.

The asset causes go to `docs/requests/demo-2026-12-10.md`: `exposed_bedrock` at 4096² × 3 (64 MiB at low); no plant
asset cause. The demo: ownership `released` before each open; its 1,775 voxels files sha256-identical after both
sessions (`demo-voxels-run2-after.sha`, `-after2.sha`); cameras and timelines deleted by their commands (revision
783 → 799, then 799 → 799); no page error; staging stopped, no process left. Staging's `voxel-slice`: every region
file identical to 53.0d's list; `far/world.json` differs by its revision, moved at 04:39 by 53.0d's L33 place and
undo (its progress), before this item's runs.

### 53.1

**Done (2026-12-10): no stage over 2 ms at low on the demo or the town's day look; nothing changed in the frame.**
One stage over 2 ms on a gas look (the fog march with the eye inside a bank, 2.4–2.7 ms) is kept (§7). The motion
target's share, read for the first time with a scene pass without it, is 0.4–1.1 ms.

**The instrument** (3737bd11). The motion target is a reading of its own beside the post stages
(`GPU_PASS_POST_STAGES` gains `motionTarget`, ten): hidden, the stack is built with `PostPlan.motionTarget` false, so
the scene pass draws colour and depth only (no MRT, no motion refresh of every draw) and the temporal upscale
resolves with a motion input of zero (a still camera's picture is the same). Its time lies in the scene draws'
categories, not post's; `antialias` hidden leaves it out too. `headroom --gpu-by stage` reads the stages on the
town. Unit, by counts: the scene pass's outputs `output, velocity` with it and `output` alone without, one TAAU node
either way (`post-hide.test.ts`); the plan without the stage keeps `taau` (`post-stage-hides.test.ts`); at low the
stages built are `antialias, motionTarget` without gas and `fogMarch, fogVolumes, antialias, motionTarget` with gas in
the window and a fog box (`environment-nodes.test.ts`); the perf report says beside `post` and `fog` that both hold
the gas's march (`perf-report.test.mjs`).

**The demo** in place (`scene-shots --measure --measure-at demo-trees-eye --gpu-by category,stage`), low, WebGPU,
1280 × 720, its 30 Hz cap, weather held, 7 G scope; each reading the median of 5 interleaved repeats (its spread);
two runs (`work/53.1/before1`, `before2`). Built at low on the demo: `antialias`, `motionTarget`, `grading`; no fog
march, fog volumes, underwater, screen stages, bloom, DOF or exposure meter (no gas, no fog box, no camera that
adapts).

| demo, low | frame GPU | near | shadows | post | plants | antialias | motionTarget | grading |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| start, run 1 | 11.93 | 3.51 (0.40) | 1.85 (0.32) | 1.11 (0.10) | 3.32 (0.28) | below res. (0.34, 0.84) | 0.40 (0.07) | below res. (0.09) |
| start, run 2 | 12.62 | 3.71 (0.67) | 2.64 (0.36) | 1.40 (0.53) | 3.30 (0.26) | 0.97 (0.02) | 1.04 (0.18) | below res. |
| `demo-trees-eye`, run 2 | 14.81 | ≥ 1.59 | below res. | 1.29 (0.31) | ≥ 5.73 (0.34) | below res. (0.67, 0.52) | below res. (0.55, 0.40) | below res. |

Run 1's `demo-trees-eye` read nothing past its resolution (5.9 ms; host load 7.5): retaken as run 2. 29.9 fps
presented at the start view (p10 29.9, p90 37.4 ms). The 4.6 ms 53.0e's two tallies suggested (14.8 against 10.2 ms)
compared a TAAU frame with a `?taau=off` frame (SMAA, no history, no jitter), one tally each; the hide reads the
target alone: 0.40 and 1.04 ms.

**The town** (`headroom --quality low --copies none --scales none --rounds 3`, the orbit; 6 G scope; each round 5
repeats): rounds' medians, with the lowest and highest round.

| town, low, 3 rounds | frame GPU | fogMarch | antialias | motionTarget | below resolution |
| --- | --- | --- | --- | --- | --- |
| day orbit (`--gpu-by stage`) | 11.01 (9.69–11.49) | absent | 0.65 (0.32–0.82) | 0.61 (0.60–1.07) | underwater, exposureMeter |
| bench fog in view (`--fog`) | 12.24 (11.86–13.24) | 1.54 (1.41–1.56) | 0.64 (0.62–1.07) | 0.80 (0.59–0.92) | underwater, exposureMeter |
| eye inside the bank (`--fog-inside`) | 11.66 (10.72–12.27) | **2.61 (2.37–2.67)** | 0.44, then below res. twice | 0.45 (one round; 0.32, 0.44 below res.) | underwater, exposureMeter |

Fog volumes are absent on both worlds (no fog box in either look): not read. By category with the bench fog in view
(round 0; rounds 1 and 2 read nothing past a 15.5 and 10.6 ms resolution, host load 6.7): frame 11.90, near 6.16,
far 1.16, shadows 1.49, **post 2.40 (0.94), fog 1.53 (0.40)**: the march is in both, so post less the march is about
the town's 0.9 ms without gas, and the two do not add (the report now says so beside both rows).

**After = before**: no tier value changed, so no frame changed; the tables above are both.

**The pictures** at 3737bd11 (`gate-pictures-20261210-075336`, 35 ids: the day run's 27 with L23, L24, L62, the fog
runs L64–L68, E10, E31, E32), each opened beside 52's pack (`gate-phase-20261209-175457`):

- The day run (L1–L5, L9–L22, L37, L39, L70, L71, L73) — Sees: the same streets, rooms, cave, night lamps, town at
  every distance and the rings' hand-overs as 52's; mean pixel difference 0.08–0.49 of 255. Wrong: nothing seen.
  Sure: yes.
- Fog (L23, L24, L62, L64–L68, E31) — Sees: the hollow's bank, the view from inside, the free-standing body's thin
  edge, the far bank at 300 m and 2 km, the window's hand-over, the lamps' glow in mist, the house's orange smoke
  beside the pale mist, the walker's lane: as 52's (0.05–0.74). Wrong: nothing seen. Sure: yes.
- E10 — taken alone it did not settle twice ("the fog body section not in the Inspector": the page opened before
  the screen made its mist and listed no gas material); with E8 first it settled (`gate-pictures-20261210-081042`).
  Sees: the box laid by the drag over the hollow with its mist, the Inspector's fog body section (Mist · 31,
  density 10, fade 1.5) as 52's; the yard has no grass, hill or assets, which 52's earlier screens put there. Wrong:
  nothing of the fog. Sure: yes. E8 as 52's.
- E32 — Sees: the turned house, the fog body's box on its axes, "Writes: Turned house's own cells (grid 2)", as
  52's; the same bare yard. Wrong: nothing of the fog. Sure: yes.
- The demo's start take (`before1/start.png`) — Sees: the cabin, the ranger, the spruces and birches each side, as
  52's baseline and 53.0e's after. Wrong: nothing. Sure: yes.

Against the previous pack: the same; no look change for the acceptance page. Kept:
`work/53.1/keep/L24-fog-inside-52-vs-531.jpg`, `E10-fog-body-52-vs-531.jpg`, `demo-start-52-vs-531.jpg` (and
L01, L67). Motion unverified.

The demo: ownership `released` before the open (lock epoch 60); its 1,775 voxels region files sha256-identical
before and after (`work/53.1/demo-voxels-before.sha`, `-after.sha`); each run's camera and timeline deleted by their
commands (revision 799 → 803 → 807); no page error; released and unregistered; staging stopped. Staging's
`voxel-slice`: every region file identical to 53.0d's list after the four headroom runs (the bench fog undone 2 of 2
each); `far/world.json` differs by its revision only. No process left.

### 53.5

**The item agent's reading (2026-12-10), overruled by the reviewer (below, "The reviewer's call"): `auto` culls
nothing on voxel worlds (§6 q1); `occlusion_culling: 2` still takes the pyramid; D286 stays open, not built.** The pyramid saves GPU time outside the spread at every camera, but costs the page
thread more than the spread at every camera too, the demo's start view most (its page frame about doubles): q1 keeps
it only with no loss at any camera.

**How measured.** Low, WebGPU, 1280 × 720, its 30 Hz cap, each run alone in a capped scope (headroom 6 G, the others
7 G), weather held on the demo. A = as shipped (`auto`, the far field asked for the pyramid); B = `&occlusion=off`
(what `auto` draws now). Town orbit: `headroom --copies none --scales none --rounds 3`, one run each (5 repeats a
round). Street, room and the cached `bench-town-forest` (no placing): `light-shots --ways on1;off1;on2;off2;on3;off3
--gpu --gpu-repeats 3` (a Play a way, interleaved). The demo's start view: `scene-shots --measure --pass-tally 30`,
six runs interleaved A B. Each shot now keeps the frame's draws and triangles and the culler's facts (2ad14c5f,
`occlusion-ab.ts`). Readings are the rounds' values (lowest–highest); "failed" is the measurement's ballast never
drawing (`ballast 4096 × null`), seen on both paths, more on B; host load 1.7–7.7 (other projects' builds).

| camera | A: GPU frame | A: near / far (ms) | A: page / render (ms) | A: draws, triangles | B: GPU frame | B: near / far | B: page / render | B: draws, triangles |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| town orbit | 9.10–9.56 (15.15 at load 13.9) | 4.40–5.18 / 3.05–3.69 | 5.1–7.4 / 4.6–6.3 | 82, 108k | 14.72–17.39 (one failed) | 6.76–6.93 / 5.28–5.60 | 3.8–7.3 / 3.3–6.5 | 136, 374k |
| street-noon | unusable (−3.2, −1.2; 27.3 at load 7.7) | 3.0 (2.9 below res.) / 1.2–1.3 | 6.34–6.39 (9.59 at load 7.7) / 5.40–5.42 | 116, 177k | 16.93 (two failed) | 7.64 / 5.20 | 5.45–5.84 / 4.47–4.72 | 181, 520k |
| room-window | 9.81–10.10 | 0.78–0.84 / 0.82–0.88 | 4.87–5.13 / 4.21–4.51 | 83, 111k | 10.91 (22.6 at res. 4.3; one failed) | 7.11 / 6.63 | 3.95–5.50 / 3.26–4.57 | 176, 486k |
| forest-inside | 7.82–7.98 | 1.34–1.46 / 1.32–1.71 | 3.27–3.93 / 2.84–3.44 | 74, 91k | failed; 34.4 at res. 15.6; 48.6 at res. 0 | — | 3.20–3.83 / 2.72–3.30 | 96, 104k |
| forest-100m | 7.92 (two unusable) | 2.89–3.10 / below res. | 4.00–5.08 / 3.24–4.37 | 58, 84k | unusable | 3.90–4.27 / 3.35–4.39 | 3.53–4.19 / 2.77–3.45 | 81, 98k |
| demo start | 9.16–9.22 (12.46 at res. 10.2) | 3.69–3.75 / 0.76–0.79 | **9.0–13.9 / 8.0–12.7** | 92–109, 105–115k | 15.06–19.60 | 5.94–6.53 / 3.01–3.62 | **6.1–6.7 / 5.2–5.8** | 113–130, 126–136k |

The demo by pass (timestamps, 30 frames a run): A 13.46–15.71 ms, B 15.57–17.23; plants A 2.94–3.17, B 3.74–4.55;
29.9–30 fps presented on both. The page's cost is the two-pass frame's encode: `draw submit` 9.7–10.5 ms on A
against 4.6 on B at the demo; at the orbit `levels of detail and culling` 0.63–0.75 against 0.03–0.11 (the culler
itself 0.2–0.5 ms a frame on A, 0.5–1.0 at the demo). Draws fall less than the encode grows: the demo's start is an open
view (16 % fewer triangles), the town's street and room are where the pyramid hides most (a third and a quarter of the
triangles drawn). Plants read below resolution in the bench forest on both paths.

**By q1**: a GPU gain outside the spread at every camera (near and far 2–12 ms where read); a page loss outside the
spread at the street (render +0.7–1.0 ms), the orbit (+0.6 in its culling span) and the demo (+2.6–7.8 ms page): not
"no loss at any". Built (1f08064c): `occlusionPathOf` culls with the pyramid on `on` only; the far field's ask
(`wantPyramidPath`, its 2 s hold) is gone. Unit (`three-adapter` `occlusion.test.ts`, by counts; red without the
fix): a culler on WebGPU with a voxel far field's node draw drawn by the view every frame on `auto`: path `off`, no
two-pass frame (`scenePasses()` null, `needsEnvironment()` false), 0 occludees, 0 tested and moved to the second pass,
no pyramid; `on` takes `hiz` and lists occludees; back to `auto`, none. `runtime` `occlusion.test.ts`: `auto` is
`off` on every renderer. Rows 19 and 32 (the page upkeep) are not cut: the pyramid is opt-in again; row 22's encode
is what a project that turns it on pays. The design page (far bricks) and the manual (occlusion, editor) say so.

**The pictures** at 1f08064c (`gate-pictures-20261210-095800`, GREEN 235 s: L1, L2, L5, L14–L18, L57–L61, E24–E26),
each opened beside 52's pack (`gate-phase-20261209-175457`) and the town's also beside 53.1's
(`gate-pictures-20261210-075336`):

- L1, L2, L5, L15–L18 — Sees: the street, the room with its stairs and the window, the town from 40 m to 2 km, as
  52's and 53.1's (mean difference 0.05–1.14 of 255). Wrong: nothing seen. Sure: yes.
- L14 — Sees: the town from 100 m, every house; the lots' fences, the pond's water and some wall windows of the near
  houses are missing against 53.1's take (kits 20,160 against 28,109; taken 61 s after Play in a 16-picture run
  against 157 s in 53.1's 35). Retaken from one session with the pyramid pinned on (`&occlusion=hiz`, the old
  path) and with `auto` (`work/53.5/keep/L14-hiz-vs-auto-same-session.jpg`): the same picture both ways (mean 0.26;
  two `auto` takes 0.31): the run's timing, not culling. Wrong: nothing of culling. Sure: yes.
- L57–L61 — Sees: the bench forest at the ring, 100 m, 300 m, 1 km and inside, as 52's (0.08–0.70). Wrong: nothing.
  Sure: yes.
- E24–E26 — Sees: the box seen through the yard's house from steep, level and the two-storey house, as 52's; the yard
  bare (no grass, tree or assets: a fresh backend, as 53.1 found). Wrong: nothing of the see-through. Sure: yes.
- The demo's start (`demo-after`, `auto` at the head: path off by the setting, 614 copies in view and drawn) — Sees:
  the cabin, the ranger, spruces and birches each side, as 52's baseline. Wrong: nothing. Sure: yes. Its frame
  matched B: GPU 15.51 ms, page 6.57, 113 draws, 126k triangles, 29.9 fps.

Against the previous pack: the same; no look change for the acceptance page. Kept: `work/53.5/keep/` (5 JPEGs).

The demo: ownership `released` before each of the seven opens; its 1,775 voxels files sha256-identical before and
after (`work/53.5/demo-voxels-before.sha`, `-after.sha`, `-after2.sha`); no bench object (`--only none`, revision 807
→ 807); no page error; released and unregistered; staging stopped. Staging's `voxel-slice`: every region file
identical to 53.0d's list after the town, forest and picture runs (`slice-after.sha`, `slice-after2.sha`);
`far/world.json` differs by its revision only. No process left.

**Medium** (once at the orbit) was not read by the first agent: read after the reviewer's call (below).

**The reviewer's call (2026-12-10, `work/53.5/review-occlusion.md`, §7): the pyramid stays on `auto` for voxel worlds.**
The frame is the longer of page and GPU; the GPU gain above is outside the spread and no camera's frame grew. Built
after it, on the same rules (low, WebGPU, 1280 × 720, its 30 Hz cap, each run alone in a capped scope):

- **Reverted** (df684836): `occlusionPathOf(…, wanted)`, `wantPyramidPath` / `pyramidPathWanted` and the far field's
  two asks; the design page, the manual (occlusion, editor) and `render-settings.ts` say `auto` culls where a far
  field draws, with this A/B as the reason. Unit (`three-adapter` `occlusion.test.ts`, by counts): on `auto` with no
  far field drawn, with only a shadow draw of it, and 2 s after its view draw, no two-pass frame (`scenePasses()`
  null), 0 occludees, 0 tested, no pyramid; drawn, `hiz` with occludees; `on` takes `hiz`. `runtime`: `auto` with a
  far field's ask is `hiz` on WebGPU only.
- **Measured first** (220725d7): `draw submit` split into three spans of the page's profiler (`two-pass first
  render`, `two-pass pyramid and lists`, `two-pass second render`) and the culler's `occludee walk`. One run each,
  before the cut:

  | view | first render | pyramid and lists | second render | draw submit (own) | page / render | GPU frame |
  | --- | --- | --- | --- | --- | --- | --- |
  | demo start | 3.22 | 0.10 | 2.43 | 0.33 (B's whole: 4.6) | 7.78 / 6.94 | 8.19 |
  | town orbit | 3.09 | 0.13 | 1.30 | 0.59 | 7.60 / 6.44 | 9.19 |

  The pyramid's own page cost is 0.1 ms; the two-pass cost is the second render (1.3–2.4 ms). The first render is
  about B's whole encode less what moved to the second.
- **Cut 1 built** (220725d7, 0bede1ce; `occlusion-second-roots.ts`): before the second render every largest subtree
  with no second-pass draw and no light is hidden from three's walk, at any depth (a voxel world's root holds its
  far field, drawn after the pyramid, beside its near rings: top-level subtrees alone skipped nothing at the orbit);
  shown again at the second render's first draw and after a throw. The scene's shape is built again only on a
  registry change or an object added or removed; each draw's pass is asked each frame. Unit
  (`occlusion-second-roots.test.ts`, a real `TwoPassFrame`, a renderer counting its draws; red without the cut): 10
  first-pass-only draws (lone, a model whose parts have parts, rings under the far field's root) and 3 second-pass
  draws plus one both-pass draw: 11 drawn in the first render, exactly 4 in the second, only those 4 handed to the
  render-object function; a subtree with a lamp or one glass part is walked; every object visible at the second
  render's first draw and after a throw; 5 frames build once, a part made transparent in place is walked that
  frame with no build, a lamp added deep builds again. The culler's diagnostics say what was skipped
  (27efc1c4): at the demo 166 subtrees, 180 of 475 draws. **Result: no change measured** in the second render
  (orbit 1.29–1.35 against 1.30; demo 2.7 at load 5.6, 3.6 and 6.2 at load 4.5 and 7.4), and the list costs 0.14–0.16
  ms more in `pyramid and lists` (0.27–0.29 at the orbit). The second render's cost is what it draws: every
  instanced occluder is encoded in both passes (perf row 22), and three's walk of the skipped draws was not the cost.
- **Cut 2 not built**: the occludee walk is 0.09 of the culling span's 0.69–0.74 ms at the orbit and 0.17–0.27 of
  0.67–1.07 at the demo (the culler's table upkeep is the rest). **Not built**: row 22's single encoding, row 32 (the
  split shows no pools' write in the frame's parts).
- **After** (cut 1 in, the pyramid on `auto`), three runs each:

  | view | page / render (ms) | second render | GPU frame | categories | draws, fps | load |
  | --- | --- | --- | --- | --- | --- | --- |
  | town orbit | 7.97–8.01 / 6.64–6.78 | 1.29–1.35 | 9.60–11.17 | near 3.98–4.52, far 3.25–3.57 | — | 1.4–2.7 |
  | demo start | 8.62–17.50 / 7.71–15.93 | 2.69–6.20 | 11.55–15.29 (pass tally 12.5–16.8) | near 3.4–3.8, plants 2.8–4.2, shadows 2.1–3.3 | 92–109, 29.2–29.9 | 4.5–7.4 |

  The orbit's page is inside the first agent's A spread (5.1–7.4 / 4.6–6.3 at its rounds' load) at its top; the
  demo's render swings with the host (7.71–15.93, its worst at load 7.4). The demo's GPU frame jumped while its categories held
  (8.19 in the split run): noise, not chased. **The aim (the demo's page `render` at or under 8.33 ms) is missed**
  in two of three rounds; by the stop rule the pyramid stays and the rest is perf row 22.
- **Medium** (60 Hz, 7 G, once, unverified on target hardware), the town orbit: A (pyramid) GPU 20.64 ms (near
  9.62, far 4.70), page 12.50 / render 8.89; B (`&occlusion=off`) GPU 25.64 (near 11.11, far 8.30), page 9.99 /
  render 6.10. Both over medium's 16.7 ms; the pyramid's GPU gain holds at medium, its page cost too.
- **Pictures** (`gate-pictures-20261210-111219`, GREEN 62 s, L1 and L14, at 27efc1c4), opened beside 52's pack
  (`gate-phase-20261209-175457`) and the first agent's take:
  - L1 — Sees: the street at noon, the fence rail, the houses each side, the brick wall right, the cloud; as 52's
    (mean 0.20). Wrong: nothing. Sure: yes.
  - L14 — Sees: the town from 100 m, every house and roof; against 52's the pond's water, some lot fences and near
    windows missing, as in the first agent's take (2.15 against it): the subset run's timing, proven same-session
    on `hiz` and `auto` before (`keep/L14-hiz-vs-auto-same-session.jpg`). Wrong: nothing of culling. Sure: yes.
  - The demo's start (`f-demo2`) — Sees: the cabin, the ranger, spruces and birches each side, as the first agent's
    take and 52's baseline (mean 4.15, the plants 53.0e brought back). Wrong: nothing. Sure: yes.

  Against the previous pack: the same; no look change for the acceptance page. Kept: `work/53.5/keep2/` (4 JPEGs).
- **For the acceptance page**: occlusion culling stays on by itself in voxel worlds; nothing looks different. On the
  floor laptop at low the graphics card's work a frame is about 9–11 ms with it against 15–20 without, in the town
  and at the demo's start. It costs the main thread about 1 ms in the town and 3–7 ms at the demo's start (the
  second of its two drawing passes); this phase's cut did not reduce that, and the rest is perf row 22. Both ways
  run at the 30 fps cap today.
- **The demo**: `released` before each of its four opens (on the fresh root `work/53.5/demo-root`); its 1,775
  voxels files sha256-identical before and after (`demo-voxels-f-before.sha`, `-f-after.sha`); no bench object
  (`--only none`, revision 807 → 807); nothing committed, no hand edit. Staging's `voxel-slice`: every region file
  identical to 53.0d's list after the orbit and medium runs (`slice-f1.sha`, `slice-f2.sha`; `far/world.json` by its
  revision only). Staging stopped; no process left.
- **Cut 1 removed** (the lead, by §5's rule): `occlusion-second-roots.ts`, its hiding hook, the registry's version and the
  skipped-subtree diagnostics are gone, its test archived in `archive/removed-53-5/`; the two-pass spans and the
  occludee walk's span stay, and the pyramid stays on `auto`.

### 53.2

**Stopped by the row's rule; nothing built; D950 stays open.** The term the row named (the mask's read, what a tile
mask would skip) measures no change at the room camera. What see-through costs there now (+1.3–1.8 ms `near`, down
from 49f's +3.4–4.9) is in every armed program whether it reads or not: a discard, and the mask's code beside it. A
tile mask cannot remove either, because the discard stays in the program.

**How measured.** Low, WebGPU, 1280 × 720, its 30 Hz cap. The town's `lroom-above` (D950's camera: the floating L
room seen from 14 m up, the bench subject in its arm), `light-shots --rooms see-through --only lroom-above --edits 0
--gpu --gpu-only near --gpu-repeats 3`, one way a run, each run alone in a 7 G scope. Five ways run in one 6 G scope
were killed for memory at the second Play. The pyramid is on `auto` (53.5). The ways were switched by a temporary page
flag, never committed, forwarded to Play with `seethrough`:
- `off` (`&seethrough=off`): no renderer armed, the programs as without see-through.
- `nodiscard`: armed, and every program built again, but the step adds no mask.
- `discardonly`: armed, and every program carries one never-true discard (`positionView.z > 1e30`) and no mask.
- `nobits`: the mask in every program as shipped, but no draw is ever given a bit, so no pixel takes its branch.
- `on`: as shipped.

The GPU measure was changed for these runs too (temporary, never committed). Its ballast was aimed from a frame of at
least 20 ms with 30 ms room, because the fit's intercept read −0.2 to 8.7 ms and left `near` a lower bound (`≥`, as
49f's first pass; 49f's "deep ballast"). Its growth was ×1.5, stopped at a window under 4 frames: the ×2 growth went
from 256 to 512 units, after which no frame time arrived for the rest of the run (`ballast 4096 × null`, 53.5's
failures too). Host load 2.9–7.8.

| `near` ms (median of 3; spread) | round 1 | round 2 | round 3 |
| --- | --- | --- | --- |
| off | 10.55 (3.23) | 10.70 (3.06) | 10.36 (1.11) |
| nodiscard (armed, no mask) | 10.82 (0.05) | 10.78 (0.05) | 10.16 (0.69) |
| discardonly (a discard, no mask) | 11.34 (0.16) | 11.70 (0.30); one more run unusable at load 7.8 | 11.34 (8.78) |
| nobits (the mask, no pixel in its branch) | 11.79 (6.58) | 12.09 (2.49) | 11.91 (2.19) |
| on (as shipped) | 11.95 (0.08) | 12.18 (2.52) | 12.10 (0.17) |

Each run drew 136–137 draws and 208k triangles; the page frame was 6.2–8.4 ms on every way.

**The terms**, as ranges of rounds:
- **See-through on over off:** +1.3–1.8 ms (11.95–12.18 against 10.36–10.70).
- **Arming alone** (nodiscard against off): no change measured. This covers the programs built again, the subject
  drawn on its own, the search, the worker's cells and the mask's uploads.
- **A discard in every armed program** (discardonly against nodiscard): +0.5–1.5 ms. It holds even though no pixel
  ever discards, which is consistent with losing the early depth test. That is inferred, not read.
- **The mask's code beside the discard** (nobits against discardonly): +0.1–0.75 ms. This includes the face normal
  taken before the branch for every pixel, and the group's uniforms.
- **The mask's work where a draw is armed** (on against nobits): no change measured. This covers the cells' reads, the
  world point, the circle, the boxes and the cut. It is the term a tile mask would skip, and the "under 1 ms" of the
  row's stop rule.

**Why no tile mask.** In every voxel program the mask's reads already sit behind a per-draw branch, and only the draws
a slot reaches (49f: 49 kit pieces and 1 chunk at this camera) take it. That work measures nothing. The cost lies in
programs that never take the branch. A screen-tile test inside the shader would leave the discard and the code where
they are. What could remove it is a draw no slot can reach drawing a program without the mask. That means a second
program per material, built ahead so that a subject's arrival builds nothing (the design keeps one program per
material so the switch builds nothing). It is a different item, one line under the roadmap's "noted for after", with
perf row 54. D950's gap at this camera fell from +3.4–4.9 ms (49f: off 12.2, on 20.0) to +1.3–1.8 (off 10.4–10.7, on
12.0–12.2). Which change between 49f and now did that was not traced. The pyramid on `auto` and 52's rings are the
likely ones.

**Pictures:** none taken. No code changed, so the cut is the one 53.5's E24–E26 showed as 52's.

**Staging:** the killed five-way run never undid its placing. The bench subject was taken out by the next run's own
placing. The camera's `occlusion` had been left `seeThrough`; it was set back to `none` by a `setComponent` command
(revision 109443). The camera's behaviour is `light-shots-camera`; what it was before is unknown, and each bench sets
its own. `voxel-slice/voxels`: every region file is identical to 53.0d's list (`work/53.2/slice-after2.sha`);
`far/world.json` differs by its revision only. Staging is stopped and no process is left. Raw takes were deleted.

**The check** (shared with 53.5; the code at edceb136, unchecked since e754c552): `tools/gate.sh check` GREEN 391 s
(build 26, lint 6, the fast unit set 1,100 files 334, boot 25; `gate-check-20261210-121424`).

### 53.3

**Counted first** (2026-12-10, staging, low, WebGPU 1280 × 720 at the 30 Hz cap, each run alone in a 7 G scope; the
cached node now counts its static map's draws by cause: the sun turned, the map's region stepped, a caster changed,
anything else). *A fast day* (`light-shots --day fast --day-at street-noon --day-for 40`, the sun 3° a second): 29.2
static map draws a second in all three rounds, every frame at the cap, every one the sun's turn past 0.05°; casters
changed 34–44 times while the town settled, none during the day; batches regrouped 0 times; no stamped models (the
town holds none: `stampedModels` null, no merged cells). *A flight through the bench forest* (`--project
bench-town-forest --bench-world forest`, from `forest-300m` out and back along its view at 40 m/s for 30 s, the sun
still; new `--fly`): 269 draws (9 a second): region steps 142, casters changed 163 (chunks swapping their levels,
reported where they stand), turns 0; regroups 0; no stamped models. The forest's trees are plants, which fade inside
their copies and never enter the render graph or the static map: a stamped model's fade costs nothing in either run.

**What the count found in the code** (unit, `static-shadow-redraws.test.ts`): a frame's stamped cut was handed to the
render graph before its fades, so a model whose cells gave way (its cut ended as its fade in started) entered the
scene and its batch and left them again in the same frame: one static map draw for a model that cast nothing yet.
The cut and the fades now go in together (`setCutAndFades`) and each part is put in or taken out once. A part that
casts no shadow (no mesh of it `castShadow`) no longer reports a change at all (`castsAnyShadow`). Several reports in a
frame were already one draw (the revision is drained once a frame).

**Built.** The lighting tier table's `staticShadowTurnDeg` (`quality-levels.ts`, owned there; `levelLighting` hands it
on): 0.25° at low, 0.05° at medium and high. The quality control gives it to the lights with the level's limits
(`setLightLimits`), the lights to every key light's cached node; the node's schedule (`StaticMapSchedule`, in
`cached-shadow.ts`: placing, turn, causes, one pending flag) replaces the constant, which is gone. Units (counts):
a fast day of 300 frames at 0.1° a frame draws the map on 300 turns at medium and high and 100 at low; a still sun
once; a finer step takes effect at the next frame. Eight stamped models (one batch) fading out together cost one
regroup and one draw in that frame, the fade under way none, the end of the fade none; fading in, the start none and
the end one regroup and one draw; the same models casting no shadow cost their batch's regroup and no draw.

**Shadows at a moving sun** (GPU `shadows`, the shadow maps and the sun march, measured while the fast day runs; three
rounds each, 3 repeats a round):

| | round 1 | round 2 | round 3 | draws a second |
|---|---|---|---|---|
| before (0.05°) | 4.06 (spread 0.20) | 3.82 (0.27) | 4.41 (0.30) | 29.2 |
| after (0.25° at low) | 2.81 (0.48) | 3.06 (0.52) | 3.13 (0.14) | 9.9 |

About 1 ms less (3.82–4.41 against 2.81–3.13), outside the spread. Still (D722, 46e.14a) the town's shadows read
0.6–1.7 ms: a fast day at low still costs about twice a still sun's.

**Pictures** (the fast day's takes at street-noon, low; before `work/53.3/keep/before-fast-day-11s.png` and
`before-fast-day-31s.png`, after `after-fast-day-11s.png` and `after-fast-day-30s.png`). *Sees*: the street at
mid-morning and at evening light in both, the fence's shadow along the grass, the right house's wall shadow on the
lawn; before and after draw the same shadows at the same sun. *Wrong*:
nothing seen. *Sure*: a still frame cannot show a 0.25° step (about a texel's shift of a 10 m caster's edge); the
stepping is motion unverified, for the owner to look at on a fast day by hand. "A fading model casts no shadow"
stays noted (roadmap).

**Staging.** `voxel-slice/voxels` sha256-identical to 53.0d's list after the runs (`far/world.json`'s revision only);
the day runs' two props placed and undone by the bench; the forest run took from the cached world (no placing).
Staging stopped, no process left; raw takes deleted.

**The check** (the code at 4d4ce3c4, docs at 5da44e29): `tools/gate.sh check` GREEN 400 s (build 28, lint 6, the fast
unit set 1,101 files 341, boot 25; `gate-check-20261210-125633`).

### 53.4

**The before** at f0dcda5c (dist built after 53.3's last package commit), 2026-12-10 13:05–13:17 UTC, uptime 19.4 d,
1-minute load 1.7–2.8 at the runs' starts (`*.uptime`); low, WebGPU, 1280 × 720, the 30 Hz cap, each run alone in a
7 G scope. Plain: 53.0's commands (`coverage --export --keep-export --quality low`, staging stopped, three flights
`coverage --dir <export> --quality low --speed 150`, the export deleted after); B3 with the bench's new
`--frames-out` (every profiled frame of the run, for the trace below). Work folder
`~/.cache/thirdlight-phase53/work/53.4/` (`m/` raw runs, `missed.mjs`, `jitter.mjs`, `linkcopy.mjs`, `shacheck.sh`).

| | B1 | B2 | B3 | 53.0 G1, G2 |
|---|---|---|---|---|
| longest page frame; frames over 100 ms | 119.7; 1 | 63.4; 0 | 105.8; 1 | 109.8, 92.6; 1, 0 |
| longest simulation frame (its top spans) | 61.1 at 0.4 s (streaming 39.2, walk graph 10.6) | 59.4 at 0.4 s (streaming 41.9, open regions 5.9) | 46.5 at 0.3 s (streaming 30.3, walk graph 7.6) | 53.1, 69.4 |
| missed a minute; flight p95 | 43.0; 38.6 ms | 36.6; 38.6 ms | 47.6; 39.0 ms | 57.6, 59.5; 39.8, 39.5 |
| full detail; nothing pending after the stop (s) | 6.51; 11.10 | 6.85; 10.52 | 4.98; 10.28 | 6.97, 6.27; 11.91, 12.17 |
| falls (of 34); holes | through 0, 4 onto lower ground; 0 of 1,968 | 0, 0; 1 of 1,969 | 0, 0; 0 of 1,967 | 0 (one `lower` in G2); 0, 1 |

Inside 53.0's spread but the missed frames (36.6–47.6 against 57.6–59.5: a different hour, not claimed as a gain).
B1's four drops onto lower ground (0 in B2, B3) not traced.

**Where the missed frames come from** (B3, `jitter.mjs`). The bench's "missed" frame is an interval over 41.7 ms
between the meter's stamps, and the stamp is taken *after* the frame's draw (`adapter-frame.ts` `present`, the
`gpuLoad.presented` call). Of B3's 52: **2 are frames the page did not start on time** (the profiler's page frames
start every 33.3 ms through the flight: 1,962 of 1,966 gaps in 32–40 ms), and **48 are frames whose own page work grew
by more than 8.3 ms over the frame before while the cadence held** (those frames take 16.0 ms against 3.7 a frame on
average; +12.4 ms a miss, of which the named spans hold +4.1: `voxelApply / voxel draws made` +2.9, the key light's
static shadow map +0.5, the second render +0.4; about 8 ms of the growth is outside every span). So "missed a minute"
counts late draws, not lost frames: such a frame shows one vsync late at worst when its work and its GPU time pass
33.3 ms. The named cause is the page's voxel draw making (its `voxelBatch` slice is 0.25 of the frame interval; a step
may pass it, at least one draw a frame); the rest needs a browser trace of one late frame (not taken).

**The longest frames** (the two real stalls a flight): every export flight has them at the same place, 15.3–15.7 s in,
as the flight enters the town (the line's first leg is 2,433 m: the town's edge at about 15.4 s): a 100 ms and a 50 ms
gap between page frame starts whose page work is 2.7–3.4 ms, and in which the simulation and the job workers run
14.9–41.9 ms of streaming and 37.2–51.9 ms of mip jobs in other threads. The page is waiting outside its own code
(the GPU process): untraced, the lead is the town's houses drawn first (their kit pieces' programs and uploads): in the
town without houses (GB1 below) no stall comes there. The longest simulation frame is the flight's first half second
in every run (46.5–61.1 ms: the streamer's first plan, 30–42 ms, and the walk graph's or the open regions' stitch,
6–11 ms); it runs in the simulation worker and costs the page no frame.

**The town of grids could not be retaken.** `town-grids --variant g30` deletes every `grid-<n>` folder of the world
(staging's far world holds grid-1 to grid-3, bench data) and writes its manifest in place, so it was run on a hard-linked
copy of the project (`bench-town-grids`, its manifest a real copy, made by `linkcopy.mjs`; deleted after). The Play
flight on it (GB1, `--query` the placements) loaded **no grid**: since structures are scene objects, a bench's
`?voxelGrids=` placement only moves a grid the route already places with a box (game-host `voxel-play.ts`), and the
copy's town has none, so GB1 is the town *without houses* in Play: longest 114.0 ms, 1 over 100 (at 30.7 s, not the
town), 64.9 missed a minute, detail 7.50 s, nothing pending 12.88 s, falls 0, holes 0 of 1,964. The 223.9 ms frame
(perf row 7) stays named from 47a.5b's spans only: every grid in reach stepped every step (`structure grids streamed`
16.7–20.8 ms a step). Retaking it needs the 131 houses placed as structure objects by commands (and undone).

Staging's `voxel-slice/voxels` against 53.0d's list after every run: 3,074 files, identical (far/world.json's
revision excepted); the export and the copy deleted; staging stopped, no process left.

**The causes named** (two traced flights at the before's code, T1 and T2, in an export at 359206be's dist: the bench's
new `--trace-out` keeps a browser trace of 12–24 s and 13–22 s of the flight with CPU samples; a traced flight is no
table's flight; `trace.mjs`, `samples.mjs`, `bursts.mjs` in the work folder). The page's "unspanned" growth was
promise work (`RunMicrotasks`, 7.5 ms of the late frames' 11.3 ms growth in T1), and the town-entry stall was the page,
not the GPU process (the GPU's main thread ran 3–8 ms in each gap; the page's 84.7 ms):
1. **The far palette's recolour** (`voxel-far-mesh.ts` `refreshPalette`, a timer and a promise, outside every span and
   slice): when the surface's table changes (the town's materials arriving), the palette is drawn and read back, then
   every resident far brick node holding a changed word is scanned and baked again in one task. T2: 349 ms of it in
   15.50–16.07 s, in runs of 50, 14.6, 100.7, 99.0, 38.5, 22.3 and 23.4 ms: the two stalls entering the town, and 41 %
   of the late frames' samples there.
2. **The batch commit's far change** (`applyFar` inside `VoxelBatchStage.commit`): the far brick nodes' bakes and atlas
   uploads ran at the commit, after the staged draws had spent the `voxelBatch` slice: 76 runs of 2.5–11.7 ms in 8.8 s
   (568 ms, about 8.6 a second), commits up to 14.4–18.2 ms (`staging.commitMsMax` B1–B3, T2) against prepares of
   5.2–5.6 ms; 20 % of the late frames' samples.

**The fixes** (76865a0f), each in its slice: (1) the recolour visits the resident nodes a step a frame within a new
arbiter slice, `farRecolour` (page, `voxelApply`, 4 ms; at least one node a step; a node gone since is passed over; a
node baked from an older palette is baked again when its change is applied), spanned as `far bricks recoloured`
(`voxel-far-recolour.ts`); (2) a batch's far brick nodes are baked and uploaded in its stage's `prepare`, after its
chunks, within the `voxelBatch` slice, hidden until the commit takes them; a dropped batch gives them back
(`voxel-far-staging.ts`). Unit (counts): the recolour queue visits one node a step past its slice and the rest in order
(`voxel-far-recolour.test.ts`); a three-node far change stages one node a step past the slice, draws nothing until
applied, then draws as the unstaged change with no upload of its own, and a dropped change's regions are reused
(`voxel-far-view.test.ts`).

**After** at 76865a0f (export r109545, deleted after), 13:44–13:47 UTC, 1-minute load 3.0–3.2, as the before:

| | A1 | A2 | before B1–B3 |
|---|---|---|---|
| longest page frame; frames over 100 ms | 59.3; 0 | 56.6; 0 | 63.4–119.7; 0–1 |
| longest simulation frame | 46.3 at 0.5 s | 50.4 at 0.4 s | 46.5–61.1 |
| missed a minute; flight p95 | 15.5; 36.8 ms | 13.7; 36.7 ms | 36.6–47.6; 38.6–39.0 ms |
| start gaps over 41.7 ms (`jitter.mjs`) | 0 | 0 | 2 (B3) |
| commit, prepare ms (most) | 6.3, 7.2 | 5.7, 7.7 | 14.4–18.2, 5.2–18.3 |
| full detail; nothing pending after the stop (s) | 6.53; 10.85 | 6.33; 10.39 | 4.98–6.85; 10.28–11.10 |
| falls (of 34); holes | 0; 1 of 1,971 | 0; 0 of 1,968 | 0–4 lower; 0–1 |

The longest frame and the missed frames a minute are outside the before's spread (a gain: 13.7–15.5 a minute, near
47a.13's 13.7); the town's two stalls are gone (no start gap); settle, the simulation's first frame and holes are inside
it (no change measured). What is left of the late frames (14–17 a flight) grows by the key light's static shadow map
(1.5–1.6 ms a miss) and the voxel draws (1.6 in A2).

**The loose ends.** The Scene view streams a world at the adapter's quality level (`sceneWorldSettings`, the resolve its
cut, pieces' end and cover reach use; a level change opens a world again when its rings change): at low it loads the
level-0 chunks Play loads, fewer than the scene's own 64 m give (`scene-voxels-wire.test.ts`, counts). Not cut:
`resolveVoxelWorld` a frame and the plants' 0.25 m re-check: neither shows in the before's or the traced flights' page
spans or CPU samples (the late frames' top: the recolour, the far change, the render), so no count to cut by. The town
of grids is not retaken (above; a grids bench on structure objects is noted for after). High's simulation frame was not
taken (recorded, not chased: no high run in 53.4).

Staging's `voxel-slice/voxels` against 53.0d's list after the two exports: 3,074 files, identical (far/world.json's
revision excepted); both exports and the traces deleted; staging stopped, no process left.

The check at 503e4ad8: GREEN in 394 s (build, lint, 1,103 unit files, the boot check).

### 53.8

**The tier.** `play-start --quality` now sets the tier on the project for the run (`setEnvironment` with the
project's levels and presets kept; that command replaces the whole block) and puts the project's own back after
(`bench-tier.ts`); a project already at the tier is not written, so a cached bench world's files stay as they are.
Unit (real backend over HTTP, `bench-tier.test.ts`): medium → low for the run with every other field equal, medium
again after, two commands; at low already no command, the revision and `content.json` unchanged. Staging and the
forest were at low before every run below (`tier: {set: low, had: low}` in each result) and are left at low.

**What the bench reads now** (4d40f78d, cf22d7e9): the page's profile from the press to the counts' settle (every
span's own ms and its share of the page's; the profile's frames start on the wall clock), two new spans for the
costs 50–52 added to a start (`impostor bakes` inside `stored copies and cover`, `fog window fill` in
`voxelApply`), the first round's draw submit (the draw submit and two-pass render spans of the first 30 page frames
from the first frame), and the plants read each frame in the page (drawn, coming in: a fade lasts 0.25 s, a poll
misses it) with the stamped models' fading count four times a second. Two bench faults found on the way and fixed
before the tables (no table uses those runs): the profile was first read on the page clock (no frame in the start),
and the per-frame plants read threw before the page's adapter existed, which stopped the recorder (every play timed
out).

**Before and after** (`run.mjs play-start --plays 3 --quality low`, one page, 2026-12-10, each run alone in a 7 G
scope, WebGPU 1280 × 720, low at its 30 Hz cap; ms from the press; before at 4d40f78d's dist, after at cf22d7e9's;
1-minute load 5.0 / 3.0 before, 7.0 / 6.8 after; work folder `~/.cache/thirdlight-phase53/work/53.8/m/`):

| town (`voxel-slice`) | before, plays 1, 2, 3 | after, plays 1, 2, 3 | 53.0 |
|---|---|---|---|
| start answer | 387, 58, 68 | 506, 68, 62 | 370, 66, 70 |
| first frame | 1,724, 809, 893 | 1,725, 920, 545 | 1,569, 1,007, 549 |
| first near chunk in view | 2,220, 1,212, 1,187 | 2,261, 1,209, 838 | 2,394, 1,562, 1,034 |
| first far node in view | 2,837, 1,673, 1,538 | 3,017, 1,712, 1,271 | 2,639, 1,945, 1,425 |
| near and far counts still 3 s | 10,564, 11,725, 12,533 (chunks 224–226, far 1,019) | 10,227, 16,624, 13,219 (255–308, 1,019) | 21,836–23,773 |

| bench forest (`bench-town-forest`) | before, plays 1, 2, 3 | after, plays 1, 2, 3 |
|---|---|---|
| start answer | 278, 281, 70 | 216, 104, 79 |
| first frame | 1,570, 1,100, 491 | 1,276, 1,054, 647 |
| first near chunk in view | 2,112, 1,937, 975 | 2,065, 1,486, 1,361 |
| first far node in view | 2,351, 2,305, 1,428 | 2,617, 2,394, 1,685 |
| near and far counts still 3 s | 23,611, 22,640, 21,340 (chunks 240–244, far 1,040) | 23,068, 12,954, 19,120 (234–244, 1,037–1,040) |

No change measured: every reading but two is inside the other run's spread or within a few hundred ms of it, and
the two settles outside it (the town's 16.6 s, the forest's 13.0 s) end on different counts (308 chunks; 1,037 far
nodes, three short), so they are when a late trickle stopped, not a faster start. The town settles in 10–17 s
against 53.0's 22–24 s at an older code (52's rings, 53.4's slices); not this item's.

**The shares** (the page's own ms from the press to the settle; ranges over the three plays of each run, before and
after alike): the page worked 5.3–7.4 s of a 10–17 s start on the town (206–449 frames), 4.9–9.9 s of 13–24 s on the
forest (304–607 frames). Of it: the two-pass first render 16–24 % (town) and 22–29 % (forest), the voxel draws made
17–21 % and 14–19 %, the second render 9–14 % and 11–14 %, the draw submit 10–11 % and 8–11 %, the key light's static
shadow map 4–6 % on both, levels of detail and culling 4–6 %. **Impostor bakes** 0.01–0.04 % (0.6–3.6 ms: the
store's per-frame look; nothing baked, `baked 0` in every play: no species in view asks for one at the start).
**The fog window's fill** 0.03–0.08 % (1.8–7.2 ms: the per-frame check; neither world has gas, so no window is
made). **The fades at a world's open**: none to measure on either world from Play's camera: the plants drawn were 0
in every frame of every play (the forest's trees stand outside the band from where Play starts) and no stamped
model faded; the bench may not move the camera or place anything, so their share is not measured here (unit below).
**The first round's draw submit** (the first 30 frames from the first drawn): 464–892 ms of draw submit, its worst
frame 129–284 ms, against a page frame of 12–16 ms on average over the start: the first frames' program builds, the
largest single cost a start's page shows; not cut here (the precompile is its foundation, no count in this item to
cut it by).

**The settle** is the simulation's streaming, not the page: on the forest the near chunks reach about 240 by
12.5–13.6 s while the job pool holds 190–235 queued mip jobs for ten seconds; then a trickle: a second round of loads
at about 19 s (resident 4,671 → 4,842) and the far nodes 1,037 → 1,040 at 17–22 s, the last change the 3 s window
waits on. The page ran its frames at 27–30 a second through it. The mip derive's cost is §3's (no format here).

**Fixed: what the first mask finds draws without a fade** (cf22d7e9; 52's close review N2). Before a world's first
near cover was sent, the page's mask (`drawnLevelsOf`) answered from the empty cover: version 0 and "nothing drawn
here" everywhere, so every stamped model was first seen with no place and every plant tile's models were empty, and
the first cover flipped them all into a fade in. Now the far view's cover knows whether one was sent
(`FarCover.sent`) and the mask answers "no mask" until then (the models cut by distance, no fade); a stamped model is
first seen at the first cover and takes its place at once; a plant tile looked at without a mask keeps no models to
flip from, so the first mask starts no fade. Unit (counts): a stand of 966 stamped trees opened before its first
cover: none fading before it or half a fade time after it, 966 drawn, and with the empty cover read as a mask (the
old reading) all 966 fading (`stamped-draw-cut-levels.test.ts`); a line of plants opened before its first mask: no
presence word and none coming, against 29 fading in from the old reading (`plant-band.test.ts`, which fails with
the plants' half of the fix taken out). The ready flag's tests (`world-host`, `frame-stats`,
`voxel-light-volume-near`): green. Motion unverified (no plant in view at Play's start on either world).

Staging's `voxel-slice/voxels` against 53.0d's list after every run: 3,074 files, identical (far/world.json's
revision excepted); the forest's 3,115 voxel files and its `bench-world.json` sha256-identical before and after
(`forest-before.sha`, `forest-after.sha`); staging stopped, no process left.

The check at 1aefeb05: GREEN in 420 s (build, lint, 1,104 unit files, the boot check).

### 53.7

**Before** (2026-12-10, staging at 22d64719, `node tools/voxel-bench/run.mjs edit-times`, each on a hard-linked copy of
the town (`voxel-slice`, no plants) or of the cached forest town (`bench-town-forest`: 20 tiles, 6,993 trees), deleted
after; wall clock of the HTTP answer, one run; numbers in `work/53.7/before-*.json`):

| | town | forest town |
|---|---|---|
| a `setTransform` of a plain group (20 rounds, median, min–max) | 6.9 ms (4.9–10.5) | 116.1 ms (101–134) |
| a 2 × 2 m paint at (0, −850) | 30 ms, no plant | 4,089 ms: 2 tiles made in 3,118 ms, none changed |
| its undo | 25 ms | 3,324 ms |
| the large species on the grass (a 0.0005 a m² tree, the town's main ground: D860's case) | | 807 tile files written of the town's tiles in about 4.5 min, 20,539 trees; the overlay written by 5 min 15 s; the bench's wait (540 s) cut first |
| its far follow-up (the far route read after it) | | the far cache's worker rebuilt under the new overlay for over 35 min and was still running when staging was stopped (1,551 files rewritten) |

Where the 116 ms went (in-process timers round the structure path, 10 moves): the plant lists read twice a command
(every tile file decoded: 24.8 ms), the overlay writer comparing every placement before and after (86 ms), the
command itself 5.3 ms. Project reads (`readCapturedV3`) a command: 10; plant list files decoded a command: 4.

**Built** (fbcf9157). (1) Perf row 13: `command-targets.ts` decides from the change the command made: the objects
it names (and its envelope's `entityId`/`entityIds`), and every object under them, before and after, against the
objects the follow-ups read; a quiet change answers after its own write. The plants' files are read only once a
command is known to reach them; `heldOf` (the structures' JSON) only then too. An undo or redo of a quiet change the
same (it still reads the lists before it steps: a plant override's undo changes them). (2) Plant lists held between
steps (`voxel-plants.ts`), decoded again only where a file's stamp (`file-stamps.ts`: size, times, inode; the racy
rule) changed. Unit over HTTP (`tests/integration/voxel-world/edit-costs.test.ts`, a real backend): a plain move reads
no list and 4 project reads (10 before; red before the change), its undo each list once at most; a move of a stamped
object's parent still writes its overlay; after a first read a second step decodes no list. The structure, plant,
prop, spline, water and fog files under `tests/integration/voxel-world/`, the workspace units and the plant benches:
green.

**After** (staging at fbcf9157, the forest town's copy): the plain move 4.7 ms median (4.1–8.0); the paint 3,258 ms
(tiles 2,169 ms), its undo 2,194 ms. The paint's time is its two tile jobs; D860's case is unchanged.

**Not built** (handed over): plant tiles after the command answers as follow-ups joined to its undo step (q3, D860);
the overlay rebuilt whole from the records by a command and after a refused write (D858); a material change remaking
only the tiles that hold it (§3's cache, last). The far follow-up of a plant edit on the whole town (over 35 min) is
a cost of its own: the far rebuild under every overlay chunk the new trees touched.

Staging's `voxel-slice/voxels` against 53.0d's list after the runs: 3,074 files, identical (far/world.json's revision
excepted); the bench worlds never written (copies only); staging stopped, no process left.

**Built, second part** (65a17a3a, b59ea0c4). (3) Plant tiles after the step answers (D860, q3): a step (a command, a
stroke, a plant override, an undo or redo of any) answers after its own records, voxels and overlay cells; the tiles
whose inputs it changed are made next by `plant-follow-ups.ts` on the far cache's worker threads, held while another
step runs (`begin`/`end` round every step in the structure path), stopped before its next write by a newer step that
changed something, whose run then makes the older step's tiles and its own once, from the newest inputs
(`PlantFollow.regenerate` takes several steps' records and boxes). Their overlay cells are written on the undo line's
queue (`UndoTimeline.followUp`), from the plants the overlay last held; the tiles are no step of their own, so one undo
takes the command back and its undo's run makes them again. `queryProject` answers `followUps.plants` (pending steps,
runs finished and stopped, the last run's reports); the editor hears the tiles through the feed's overlay write as
before. The benches and the e2e backend wait on it (`tests/support/plants-settled.ts`). Unit over HTTP against a real
backend (`edit-costs.test.ts`, counts): at the answer the step is pending and no tile file changed; once in, 4 tiles
made, 2 written, one step on the line; undo and redo give the world's files back hash for hash; an undo sent at the
answer's revision leaves the files as before with one run finished for both steps; a newer step landing first leaves
two steps pending, then one run, each tile made once, and the newer step's undo and redo give the same files.
(4) The overlay out of step after a refused write (D858, in part): a refused overlay write marks its world, and the
world's next overlay write (any step's) rebuilds its overlays whole from the records (every chunk they hold and every
chunk a placement reaches). Building its test found that after a refused write every later write of that world was
refused `world_changed` (the overlay was read again with no files listed): it is read from the manifest's list now.
Unit (`voxel-props.test.ts`): a rock whose write was refused, then another rock: the second write holds both rocks'
chunks and nothing else, cell for cell the overlay the same two steps write unrefused (undone, redone); red before.
**Not built**: the rebuild by a command (a new world op is an edit command and op-table change, a stop under §3:
for the reviewer); §3's material list cache (left: the first to go).

**After, the town** (staging at b59ea0c4's code, `edit-times` on a hard-linked copy of `bench-town-forest`, one run,
deleted after): the 2 × 2 m paint answers in 188 ms and its 2 tiles land 3.5 s later (3,258 ms before, tiles inside);
its undo 106 ms, tiles 3.0 s later. D860's case (the sparse large tree on the town's grass): the command answers
before its first tile is written; read from the copy's file times (the bench's own numbers were lost when its run was
stopped at the undo, below): the dressing 15:54:34.4, the first tile 15:54:49.9 (the run's material read and worker
start), the last of 799 at 15:58:37, the overlay at 15:59:17 (about 4 min 43 s after the answer; 5 min 15 s inside the
command before). Two costs of their own, not this item's: the overlay write of those tiles holds the backend's thread
for about 40–55 s (a first run's settle read was cut by the server's header timer meanwhile; the bench's read retries
now), and the undo after it waited over 10 min behind the far rebuild under the new trees (the far follow-up, over
35 min before) before the run was stopped. Staging's `voxel-slice/voxels` identical to 53.0d's list after (3,074
files, far/world.json excepted); the bench worlds untouched (no file newer than the runs); copies deleted; staging
stopped, no process left.

### 53.6

**The jump** (D871, q4). Cause, from the code: a region store hands out its oldest part first, but a jump's new
nodes arrive while the old ones are still drawn, so they take regions at the atlas's grown end; when the old go,
those few keep the whole atlas, and its trim (which gave back only an end with nothing in use) could not shrink.
Built (33d00f5b), through the far view's own atlas and no new budget: a trim may move the regions still held past a
smaller size into that size's free regions (`VoxelShaderGrids.trim(renderer, moves)`: copied into the smaller texture
on the GPU, one command encoder and one submit on WebGPU, `copyTextureCubes`), only when that size is at most half the
texture (`GRID_MOVE_SHARE`: a jump's drop; a flight's turnover still gives its end back with nothing copied) and only
when every region's holder is a drawn node (no upload staged, fine build or held change in flight; else the plain
trim, tried again between frames). The far view takes the new origins (`voxel-far-trim.ts`): its regions and pages
by node, the feedback's owners at a new version, each moved node's brick table written again, its group's draw
rebuilt. The memory table's `farGpu` is now the far views' reading in the `residentBytes` registry (it was a
separate argument of the report), so the row shows what the views hold, overshoot included.
Unit (counts): `region-texture.test.ts` (both backends): of 200 regions, 10 at the start and the last 10 kept: the
plain trim cannot shrink; the trim with moves shrinks to 64 regions, moves 10, one submit on WebGPU, every kept
region's texels where its move says, the next 44 handed out none of the twenty's. `voxel-far-view.test.ts`: 40 nodes
held; a release (one node out, one in) keeps the atlas's bytes and moves nothing; 4 new nodes arrive with the 40
held, the 40 go with an upload staged: nothing moves and the bytes stay; once it lands, the bricks moved and the atlas
holds what a fresh view of the 4 holds, within the trim's slack (one growth step), under a sixth of the grown size;
every node's brick table names its bricks' new regions; the registry's `farGpu` gave back what the view gave back,
and all of it at dispose. Red without the move (0 bricks moved).

**The jump in the editor** (E12, the world map on staging's town at low, `tools/gate.sh pictures --only E12`, one run
each; before at ec6a73fe, `gate-pictures-20261210-161559`; after at 33d00f5b, `-163146`):

| far field | before: nodes, bricks, GPU bytes | after |
|---|---|---|
| the town opened | 4,412, 72,964, 369.0 MiB | 4,420, 73,101, 369.0 MiB |
| the map open (settled 4.3 / 5.0 s) | 622, 11,269, **368.8 MiB**, trims 0 | 622, 11,269, **63.8 MiB**, trims 3 (21,547 bricks and 1,120 pages moved) |
| jumped to the far side, settled (40.2 / 39.0 s) | 5,474, 91,415, **565.9 MiB** (147 % of 384) | the same: 5,474, 91,415, 565.9 MiB |

The jump back into the town is the field's soft budget (q4): 91,415 bricks need about 381 MiB with their pages, and
the rest is the atlas grown while the map's nodes and the town's were both held; the drop is under half, so nothing
moves and the overshoot stands until the view's nodes turn over. The table shows it: `farGpu` reads the views' bytes.

**Memory by entry, low, the town** (`headroom --quality low --rounds 0 --memory-tally`, 7 G scope, at 33d00f5b,
`work/53.6/t-low.json`; MiB) beside 53.0's (§9 "53.0") and the demo's at low from 53.0e (its start view, not reopened):

| Entry | side | town now | budget | use | town 53.0 | demo (53.0e) |
|---|---|---|---|---|---|---|
| voxelStream | page | 86.5 | 768 | 11 % | 87.1 | 85.9 |
| regionStitch | page | 2.1 | 8 | 27 % | 2.1 | 1.9 |
| walkGraph | page | 5.3 | 16 | 33 % | 5.4 | 9.7 |
| physics; farSelection; sceneObjects | page | no count | 512; 48; 32 | — | — | physics 1.8 |
| voxelCover | page | 0 (none on the town) | 32 | 0 | 0 | 2.4 |
| farGpu | gpu | 90.6 (17,953 bricks) | 384 | 24 % | 90.6 | 52.9 |
| textures | gpu | 128.1 | 512 | 25 % | 128.1 | 148.1 |
| voxelMaterials | gpu | 32.0 | 1,024 | 3 % | 32.0 | 128.0 |
| sunField | gpu | 40.0 | 64 | 62 % | 40.0 | 40.0 |
| voxelWalk; fluidRipples | gpu | 0; 0 | 16; 0.3 | 0 | 0; 0 | — |
| **impostors** (new) | gpu | 0 (no plants on the town) | 48 | 0 | — | 42.7 (89 %) |
| **fogWindow** (new) | gpu | no count (no gas: no window made) | 0.25 | — | — | — |
| **fogPresence** (new) | gpu | 0 | 0 (none at low) | — | — | — |
| rows that count: page; GPU | | 94.0; 290.7 | 1,416; 2,245 | | 94.6; 290.7 | 101.7; 411.7 |
| page heap; GPU process | | 616; 1,085 (renderers 2,520) | 1,536; 2,560 | 40 %; 42 % | 636; 1,077 | 1,223; 1,794 |

Every entry inside its budget at low; the town's numbers are 53.0's within a few MiB. The demo's page heap and GPU
process are twice the town's with about the same entries: 53.0e's "1.4 GB GPU and 1.1 GB heap in no entry" stands.

**farGpu at high on the cached bench forest** (`light-shots --project bench-town-forest --bench-world forest --quality
high --only forest-300m,forest-inside`, 9 G scope, 60 Hz, unverified on target hardware; the bench project's
environment and lamps set by the run as every picture run sets them, its world not placed or rebuilt;
`work/53.6/f-high/`): **377.9 of 384 MiB at both cameras** (72,462 and 79,304 bricks), as 53.0's 377.9 on the town:
V2's coverage (format 6) moves no byte, the selection fills to the budget at high wherever it stands. The same shots
read rows over their budgets at high: walkGraph 24.6 / 26.6 of 16, voxelWalk 16.5 / **64.5 of 16** (inside the
forest), regionStitch 8.0 / 8.3 of 8, lightVolume 46.8 of 48; page rows 371 / 365, GPU rows 641 / 689 MiB.

**The far caches on disk** (format 6, staging): the town (`voxel-slice/cache/voxel-far`) 423.2 MB: bricks by level
300.9 MB (B2 218.5, B3 61.9, B4 15.5, the rest 5.1), level lists 54.1 MB, the rebuilt store 67.1 MB (its 64 MiB
bound), 1,878 files; the forest 424.7 MB (bricks 302.2 MB): V2's coverage adds 1.5 MB on the forest. 52.7 read 355 MB
after its rebuild, before the rebuilt store filled.

**The editor's CPU copies** (perf row 36), measured by counts: a far brick holds 2,926 B on the page (samples 729,
looks 1,458, occlusion 729, blocks 4, bounds 6); dropping the samples after upload (the row's far release) frees 12.5
MiB in Play at low on the town (17,953 bricks), 50.8 MiB in the editor's town view at low (73,101 bricks, E12) and
55.1 MiB in Play at high in the forest (79,304); the sun field's far tops (`sun-heights.ts`) and the walk's sources
read them. The streamed textures keep every decoded level on the CPU (`texture-streaming.ts`, to upload a new chain at
a level change): on the town at low the six 4096² sheets, 128.1 MiB on the GPU, so about as much in the page heap: one
release over 50 MiB. Neither built here (the texture one is a change of how levels change: from the GPU's copy);
handed to the lead (§7).

### 53 close

**Review** (a fresh agent that built none of 53, read only; its page ~/.cache/thirdlight-phase53/work/53-close/review.md). What was done to each finding:

- MUST 1 (the low tier's 0.25° sun step lost when the level is applied before any sun exists): fixed, c2090e17 (and
  ef62e883 within the function's size): `setLimits` keeps the step with no sun; a unit applies low first, realizes a
  sun, turns it 0.1° a frame for 300 frames: 101 draws (one every third frame); the unit failed before the fix.
- SHOULD 1 (picture areas by name words): fixed, f04d3a49: an area owns a folder or an exact list of files; a file
  the shared material, shader, surface or stream code reads (height fog, the cover tint and its source, fog light,
  the light volume's layout, colours and read, the effects' curves and noise) takes the whole set, as does a new file
  until it is listed. The test asserts those named files take all 104; docs/pictures.md says the rule.
- SHOULD 2 (the own-target source check missed `?.(` calls): fixed, 48c3df70; the widened check finds no draw
  outside the helper and its owners.
- SHOULD 3 (the far plane ratcheting on a camera swap): fixed, 0eaa335b: the lens far is kept per camera; a unit
  swaps A → B → A with the reach shrinking (A back to 200 then 100 m, B to 300) and five more swaps ratchet neither.
- SHOULD 4 (the Scene view's level test checked only the resolver): fixed, 47abc494: the wrapper is gone; the real
  `SceneVoxels` with a recording worker posts one `open` at low's rings, none on a frame at the same level, and one
  close and one open at high's rings when the level changes.
- SHOULD 5 (the undo-while-tiles test accepted both outcomes): fixed, ad6b2456: the follow-ups' line holds its next
  run once begun (`holdNextRun`, reached through the backend's `_test`); the undo lands while it is held; the test
  asserts one stop and one finished run, the files as before.
- SHOULD 6 (decoded plant lists held for the backend's life): fixed, 02612f05 and 98d27fb6: dropped when the project
  closes (by the folder its worlds were read from; asking the service at close broke a release then takeover, the
  check's red) and when a world is deleted or renamed; units count the folders held.
- NOTE `holdPasses` before the `try`: fixed, 778ae847 (released when the keys throw).
- NOTE a throw in the far trim's timer: fixed, 778ae847 (caught, warned, the trim let go).
- NOTE one run's numbers in source comments (`frame-arbiter.ts`, `voxel-far-recolour.ts`, `voxel-far-staging.ts`):
  fixed, 778ae847 (say why, no numbers).
- NOTE bench world keys leave out engine code: said on docs/pictures.md beside the cached worlds, a31e4391.
- NOTE `nearReachOf` every frame, and `gpu-pass-tally.ts` as a second GPU timer: noted, one line each under the
  roadmap's "noted for after" (778ae847).
- NOTE 53.7's cut halves and row 36: already logged (§7, roadmap); nothing to do.


**The 11 pictures not taken** (L25–L28, L69, L72 of the cover run; L57–L61 of the forest run; the phase run at
d1784c56). Two causes. (1) The picture command remade the cover and forest worlds, and `bench-world` releases a world
at its end; the same backend then refuses the project `workspace_closed` until it is taken over, so light-shots'
first `queryProject` held no revision and `setEnvironment` went with a null one (water's world was fresh: not
released in that backend). (2) Their keys were stale because the cover and forest placements imported their places
from `lighting-cameras.ts`, so its whole code (the cameras, light-shots' options and behaviour) was in their code
digest; 53.3's `--fly` (4d4ce3c4) changed it. The old keys (a99f3b02…, 39cd9cc4…) recomputed at every commit from
9c3bb918 to 88572fc9 and changed at 4d4ce3c4; not 53.6–53.8's tier, environment, lamps or plant follow-ups (water's
key, with the same town digest, held). Fixed in 1831f632: light-shots and `bench-world` claim a bench world
(`claimBenchWorld`: one query, a takeover only when refused `workspace_closed`, asked again); the bench API's revision
read throws with the refusal instead of sending NaN; the places moved to `bench-places.ts` (both keys moved once).
Units in `bench-world.test.ts` (8 tests, with bench-cover and bench-forest's, build and lint green; the check is the
lead's): the claim by counted calls (release, refused read throws, query + takeover + query, then one query), the
cover and forest digests unchanged by a new camera in `lighting-cameras.ts` and moved by a change to the places
(water's not), and the town's key the same after its tier set and put back, its presets and a lamp in and out, an
asset, dressing and material recorded, and plants grown (tiles written) then taken out with their follow-ups
settled. Retaken alone at 1831f632: 11 of 11 taken and settled in 1,003 s (cover world remade 99 s, forest 724 s),
copied into the phase pack (`pictures.json` 104 taken, each marked `retaken`; README and read.md blocks). The
bench-world command after: all three fresh, nothing to do; `voxel-slice/voxels` identical to 53.0d's list
(far/world.json excepted). Each take beside 52's pack:
- L25 the meadow, road, pebbles and verge flowers: as in 52's pack, nothing wrong (sure: high).
- L26 reeds in the pond's shallow ring, open middle: as in 52's pack (high).
- L27 stamped trees and boxes whole, cover round their feet: as in 52's pack (high).
- L28 the stand from 150 m, a few pale cells among the roofs: as in 52's pack (medium: a few pixels).
- L69 the stand at the cut, round crowns and two dark cubes, no hole or double: as in 52's pack (high).
- L72 the meadow's cover thinning to nothing, no colour line: as in 52's pack (high).
- L57 the edge row whole, the wood as dark olive crowns: as in 52's pack (high).
- L58 the edge row and the wood's crowns from 100 m: as in 52's pack (high).
- L59 the wood as small dark crowns from 300 m: as in 52's pack (high).
- L60 from 1 km the wood only a faint darker grain up the valley: as in 52's pack (medium).
- L61 inside the forest, kit trees whole to the reach: as in 52's pack (high).

**The demo at the close** (2026-12-10, `phase-53` at d8d1e1a0 built in dist/). The demo in place on a fresh staging
root (`work/53-close/demo-root`, 8 G), ownership `released` before each open; Play at low, WebGPU, 1280 × 720, the
weather held at `t` 0, each run alone in a 7 G scope at the display cap (low 30 Hz, medium 60 Hz); GPU readings are
medians of 5 rounds (spread = interquartile range). One low run (the start view, then the six takes, measured again at
`demo-trees-eye`), one medium run (the start view only). Host load (1-minute, 16 threads, shared) at the low start
view's measurement 4.94, at `demo-trees-eye` 6.44, at medium's 5.89.

| | 52 after the deploy (low) | 53.0e after (low) | close, low | close, medium (unverified on target hardware) |
| --- | --- | --- | --- | --- |
| start: presented | 28.2 fps; median 35.8, p90 61.7 ms | 29.9 fps; p10 29.9, p90 36.9 | 29.9 fps; median 33.3, p10 28.4, p90 37.9, worst 62.5 | 38.3 fps; median 24.2, p10 18.3, p90 34.2, worst 87.0 |
| start: GPU frame | 34.0 (res. 0.86) | 9.93 | 8.28 (res. 0.64) | 25.12 (res. 0.65) |
| start: near / far / shadows | 4.85 / ≥ 2.29 / 2.10 | 3.71 / below res. / 1.92 | 3.83 (0.03) / below res. / 2.46 (0.43) | 6.67 (0.66) / below res. / 2.37 (0.65) |
| start: lighting / post / plants | absent / ≥ 22.78 / ≥ 24.0 | absent / 1.24 / 3.05 | absent / 1.12 (0.31) / 3.11 (0.42) | 2.07 (0.55) / 1.20 (0.72) / 8.66 (0.46) |
| start: rings | level 0 4.74; stamped 12.76, cover 11.95 | level 0 3.63; stamped 1.84, cover below res. | level 0 ≥ 3.77 (0.66), stamped ≥ 2.39 (1.89), cover below res. (3–4 rounds held; noisy) | not read |
| start: page / simulation | 9.5 ms, 27 % busy / 16.4 ms, 25 % | | 11.3 ms, 34 % busy (the two passes 4.6 + 3.9) / 8.4 ms, 26 % (gameplay blocks 2.8, streaming 2.4) | 11.7 ms, 48 % / 6.9 ms, 28 % |
| trees-eye: presented | | 29.9 fps; p10 32.5, p90 34.2 | 29.9 fps; median 33.3, p10 31.0, p90 35.3, worst 39.7 | |
| trees-eye: GPU frame | | 9.41 | 12.80 (res. 0.83) | |
| trees-eye: near / far / shadows / post / plants | | 1.81 / 0.51 / 1.55 / 1.16 / 5.98 | 2.19 (0.24) / below res. / 1.95 (0.34) / 0.85 (0.18) / 5.68 (0.21) | |
| trees-eye: rings (plants) | | stamped 3.24, cover 2.74 | level 0 1.63 (0.38); stamped 3.36 (0.50), cover 2.51 (0.27) | |
| trees-eye: page / simulation | | | 9.5 ms (busy share read 0.3 %, against its own ms: not trusted) / 7.6 ms, 23 % | |

At low the demo holds its 30 Hz cap at both views; the categories are 53.0e's within their spreads (no change
measured). The trees-eye GPU frame (12.8 against 9.41) moved while its categories held: the intercept, noise on a
loaded host. Medium (one run): the GPU measurement held this time, 25.1 ms a frame against 52's 48.0 (53.0e's ballast
failed; by pass 23.3), plants 8.7 and near 6.7 the largest; 38 fps presented, over the 60 Hz cap's 16.7 ms. Drawn at
the low start view as in 52: 146 chunks (64 / 82), 72 kit instances, far 537 nodes, plants 2,340 of 10,713; medium
304 chunks (228 / 76), far 1,244 nodes. No page error, nothing unsettled.

**The takes** (low, the six cameras of 52's D1–D6, 960 × 540 JPEG from 1280 × 720):
`~/.cache/thirdlight-phase53/work/53-close/demo/` `D1-start.jpg`, `D2-demo-trees-eye.jpg`, `D3-demo-cut-w.jpg`,
`D4-demo-level1-w.jpg`, `D5-demo-mesh-end-s.jpg`, `D6-demo-cover-w.jpg`; each decoded and not blank (luma 3–250);
not read here (a fresh reader reads them beside 52's). Raw PNGs deleted.

**The demo after**: its 1,775 voxels files (1,375 `.vxr`, 395 `.json`, 5 `.tlvo`) sha256-identical before and after
(`work/53-close/demo-voxels-before.sha`, `-after.sha`; also identical to 53.0e's last list); the bench cameras and
timelines deleted by their own commands (revision 807 → 827, then 827 → 827; no `Bench camera` left in its scenes);
released and unregistered by each run; nothing committed or hand-edited; staging stopped, no process left.

**The seven worse pictures, retaken alone** (the read of gate-phase-20261210-172643 flagged E13, E23–E26, E5 and
L41). First retaken alone at 86041b33 (`--only` the seven), each opened beside 52's pack:
- E13, E23, E24, E25, E26 (the stand's near tree gone): the cause is the bench. Alone, without E11, the yard grows no
  stand, so they were retaken with the editor screens' chain. E11's facts at d1784c56 and 52's hold the same six
  plants in the same order; the plants rail scans the view row by row with the solid pick, which passes a trunk the
  plants' own pick meets, and presses the first point by each plant. 53's scan found points higher in the view (its
  hovers answered sooner), where the bush `2:2,4` stands in front of the tree it aimed at, so it moved the bush; 52's
  press had missed too (it deleted a bush, leaving the tree it aimed to delete: the trunk in 52's E23). Fixed in
  cefa55d6 (`editor-screens.ts`, tools only, no test of its own): up to four points a plant, pressed in turn until
  the press takes that plant (Esc lets a wrong one go); E11's facts list the tries (the move took `2:2,4` three times,
  then the tree). Retaken at cefa55d6 with E1–E32: E13, E24, E25, E26 as 52's (the tree back); E23 changed, not
  worse (the tree the bench deletes is deleted). Copied into the phase pack (`retaken`, README, read.md).
- E5 (the far hillside black): alone on a warm staging (after the water run) as 52's; with the E chain and alone on a
  cold staging, black again. The cause, by the page's far counts in a temporary A/B (not committed): at the page's
  settle 0 bricks recoloured, 1 s later 4,225, all 17,919 by about 16 s (50 ms frames); with a 15 s wait the
  hillside is green. 53.4's recolour steps a slice a frame and the page's settle does not wait for it. Engine, from
  53, not fixed here (a wait on a stale palette needs a far draw to start it, so a plain wait can hang a page looking
  away): D1353, with the proposed settle and the question whether bricks before the first palette draw black. The
  verdict stays changed, worse; the phase run's picture kept.
- L41 (the pond's rim green-cyan): not the cache or the engine. The retake is the same, but its own take 1 s later
  shows the pale band, and the bench placed and undone on the town (light-shots without the cached world) shows it
  too: the band is the shore foam, which breathes on a 4.8 s cycle (the lapping), so the picture shows the moment.
  Verdict changed, not worse; the phase run's picture kept.
Staging: `voxel-slice/voxels` identical to 53.0d's list (far/world.json excepted) after every run; the town's
placement undone (7 of 7); the cached bench worlds untouched; staging stopped, no process left.

**D1353 (E5)** (the reviewer's call, §7). Cause: a coarse far brick added while no far palette existed uploaded zeros
(`FarBrickAtlas.bake`'s null branch), and the first palette is asked for only by a far draw and read back a frame
later, so on a cold world all 17,919 coarse bricks were black until 53.4's stepped recolour reached them (about 16 s
at 50 ms frames); the page's settle did not wait for it. Built (34398c60): (A) `farProvisionalPalette` in
`voxel-far-palette.ts` (per word the volume's bounce of its look, its wall mean where the CPU has read it, times
`farColour`'s wetness darkening; glow zero), made again while no palette is drawn when the table or the means change;
the atlas's bake takes a `FarBake` always; the looks reach it through a `farLooks` option (the world draws' looks and
pool means; the editor page's records and pool means). (B) `FarRecolourQueue` holds the eye of the last far draw and
orders a change's nodes by distance to it. (C) `settleFarPalette` (three-adapter) and the view's `paletteSettled`
reading (`drawn`, `stale` only while a coarse brick is resident, `working`); `settleAtRest` ends on it, a stale palette
after 30 frames with no draw started; Play's ready unchanged. The page reports `recolourPending` and `coarseBricks`
beside `recoloured`, and E5's facts carry them (ce3f9c93). Units (counts): a brick added before the first palette
uploads bytes equal to the provisional word's, none black, with the uploads of before (50 a node); after the first
palette's read-back each brick of a resident node and of a node staged before it and applied after is baked exactly
once more (32 of 32, 64 uploads), a later node once from the drawn palette, one provisional made; the palette's bytes
by word (tint, mean, wetness, the grey without looks); four nodes visited 2, 3, 1, 0 by an eye and in the order
given without one, a node a step past a spent slice; the settle: stale 3 then working 5 waits 8 frames, working past
the bound is waited out, never drawn ends at 30, nothing pending waits 0 (`voxel-far-view.test.ts`,
`voxel-far-recolour.test.ts`). The cold takes (staging started fresh by each run, at ce3f9c93): E5 alone (47 s run,
`~/.cache/thirdlight-pictures/gate-pictures-20261210-202531/`): the far hillside green with the path up it as in 52's
pack, no black or grey brick; at the settle (40.9 s) recolour pending 0, bricks recoloured 17,919 = resident coarse
bricks 17,919. Inside the E chain (E1–E32, 601 s, 32 of 32, `gate-pictures-20261210-202648`): the same picture and
counts. The early take at the first far frame (a temporary hook, not committed; 12.5 ms after the look, recoloured 0
of 17,919 at the shot, 4,399 just after; `work/53-close/d1353/early.png`): the hillside light grey (the grass's white
tint with no mean read yet: the volume's default grey) and the path's sand pale yellow, flat colours, no black brick.
Copied into the phase pack as a retake (E5 `retaken`, README, read.md: as before). The flight for the record (53.4's
coverage bench: export r110402 at ce3f9c93's dist, staging stopped, one flight at low, 150 m/s, 30 Hz, 7 G scope;
the export deleted after; 1-minute load 4.49): longest page frame 56.9 ms, 0 over 100, missed 28.4 a minute, p95
37.5 ms, full detail 8.88 s, nothing pending 16.42 s, falls 0 of 34, holes 1 of 1,969. Longest frame inside A1–A2's
56.6–59.3; missed 28.4 above A1–A2's 13.7–15.5 (below the before's 36.6–47.6), with every page span about 24 % over
A1's (render passes the change does not touch too: 4.16 ms a frame against 3.36) on a busier hour; the recolour's
span 0.061 ms a frame against 0.050. One run, recorded, not chased. Staging: `voxel-slice/voxels` identical to 53.0d's
list (far/world.json excepted) after every run; nothing placed outside the chain's own undone placements; staging
stopped, no process left. The check at 7ff57b47: GREEN in 465 s (build, lint, 1,106 unit files, the boot check).

**The phase run** (the lead; `tools/gate.sh start phase` at d1784c56, logs
`~/.cache/thirdlight-logs/gate-phase-20261210-172643/`, pack `~/.cache/thirdlight-pictures/gate-phase-20261210-172643/`):
**4,182 s (70 min) against 52's 5,565 s (93 min)**: build 27, lint 102, units 683 (1,135 files passed, 4 skipped), boot
31 (5 of 5), perf 615 (3 rounds), pictures 2,721 (the whole set: `packages/backend/src/backend.ts` is shared code; the
cover world remade 125 s and the forest world 768 s: their keys had moved, fixed 1831f632). What grew against 52: units
661 → 683 s (1,120 → 1,135 files), lint 99 → 102; what fell: pictures 4,129 → 2,721 s (forest 1,800 → a cached run,
water 314 → 193). RED on 11 pictures (cover and forest: the bench's claim of a released world), retaken alone (1,003 s)
into the pack. Perf at low (host load 13.7 at the start, the control's resolution 2.3 ms): near 4.34, far 3.87,
shadows 2.94, post 1.08 ms against 52's 4.34, 3.44, 1.22, 1.13; the intercept 19.41 ms (10.41–35.97) jumped while near
and post held: host noise, not chased; page heap 611 MiB (563), GPU 1,034 MiB (1,033), 8 of 89 frames missed (0).
**Read** (a fresh reader; the pack's read.md): 91 as before, 2 changed as expected, 4 better, 7 worse; after the
retakes none worse (E5's D1353 fixed). **Test time in 53**: 13 checks 5,306 s (88 min), the phase run 70 min, picture
runs and retakes 5,348 s (89 min): about 4.1 h against the hour. **Acceptance** `docs/briefs/acceptance-53.md`,
published with 52 (51b dropped; acceptance-51b archived). Closed rows D860, D871, D1303, D1304, D1305, D1351–D1353
moved to `docs/audit-closed.md`.
