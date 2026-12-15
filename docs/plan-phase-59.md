# Plan — phase 59: streaming without hitches

**Status: APPROVED 2026-12-15 by the owner with all §7b defaults; building on branch `phase-59`.** Written from a read of main `76d00c97` (fix batch 7
merged and deployed). The format and protocol questions (§7a) went to the independent reviewer, the owner's delegate for
them (register 2026-12-07): approve with changes (§9, binding; its order and rules win over §5 where they differ). The owner answers only §7b. Lean run rules apply
(owner 2026-12-10): one `tools/gate.sh check` before the merge, no close review, acceptance page, pictures or perf
rounds. After it the work stops for the owner.

## 1. Where this comes from

TOP Reborn's requests W12–W16 (`top-reborn-client/docs/engine-gap.md`, 2026-12-15) and its issue I-7, from the owner's
profile on his RTX 5090 (editor Play, quality low chosen, 30 Hz cap):

- **Entering Argent**: about 30 s before the player can move; in the 6 s after the scene attached 7 frames over 250 ms
  (worst 1.84 s) and a 2.5 s watchdog stop. The slow spans are "draw submit" and "two-pass first render" at
  200–280 ms; the scene's precompile took 252 ms; voxel jobs ran up to 950 ms on a worker with the queue full (256)
  and 4 workers; CPU and GPU at 15–20 %.
- **A quality change** low → medium → low: one 4.5 s frame, then 22 s with no frame; the voxel material arrays
  (512 MiB, 41 sets at 2048²) went to 0 and were assembled again; 445 voxel batches queued.
- **Settled on high**: 117 fps, 7.4 ms CPU against 0.12 ms GPU; the page's render is the whole cost.

The owner's standard (2026-12-15): a world of hundreds of 4K-class materials streams without hitches; **no smaller
textures and no wider rings** as the answer.

Expected size: about five and a half days at phase 57's pace (§6). Order (by what removes the 30 s wait and the
hitches first): **59a → 59d → 59c → 59b → 59e**.

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| The voxel pool has at most 4 workers: `max(1, min(4, cores − 2))`; up to 256 jobs wait; a job unanswered in 5 s times out | `voxel/src/worker-pool.ts:74`, `:80-83` | On a 16-thread machine 12 threads idle while the queue is full: W15's 15–20 % CPU |
| One pool per opened world, sized by that rule, in exports, Play and the editor's view | `game-host/src/voxel-shipped.ts:52`, `editor/src/voxel-world/range-world.ts:318` | The count is a page-wide question: two open worlds would double it |
| A job's time is the worker's own (`workerUs`), recorded per kind as a span | `worker-pool.ts:505-513` | The 950 ms jobs are real compute on one worker, not queue time; which kind and level is not in the owner's digest |
| A derive job may name sections (8³, 16³) and the streamer swaps a group of them as one; today only edits and collision use it | `voxel/src/stream-job.ts:25-27`, `:158-164`; `stream-sections.ts`; `stream-collision.ts:270` | The cut of a heavy load-time derive into shorter jobs exists as machinery: no second splitter |
| Lanes `edit, near, far, mip`, then distance; far work runs as background with a quarter of the workers | `stream-job.ts:57`, `job-queue.ts:91`, `worker-pool.ts:76` | More workers keep this order |
| The voxel material pool **already streams**: a slot per (map, texture), levels written smallest first, means drawn before any level, the table points at the finest level written, residency by distance along the eye's path, budget the memory table's `voxelMaterials` | `three-adapter/src/voxel-material-pool.ts:1-48`, `voxel-material-residency.ts:1-18`, `voxel-slot-files.ts` | W14's "tail first, nearest first, sharpen when resident" exists; its gaps are below |
| Uploads are bounded by bytes (`VOXEL_POOL_UPLOAD_BYTES` 4 MiB a frame) but **at least one whole level is written** a frame | `voxel-world-looks.ts:39`, `voxel-material-pool.ts:623-648` | A 4096² BC7 level 0 is 16 MiB in one `writeTexture`: one frame takes all of it |
| The writes queue per map in load order: one texture's whole chain before the next texture's tail | `voxel-material-pool.ts:139-146`, `:624-646` | A near 4K texture's top level holds back other sets' small levels |
| An array grows by doubling (4 → … → slots) and copies every layer and level into the new one on the GPU in one frame | `voxel-map-pool.ts:94-107`, `region-texture.ts:105-111` | A grow at 256 MiB copies 256 MiB in one frame and allocates the next size at once |
| Every slot of an array has the pool's edge and its whole chain; slots = budget ÷ one set at that edge | `project-model/src/voxel-surface-textures.ts:48-60`; tier budgets 1 / 1 / 2 GiB, texel density 512 / 512 / 1024 a metre | At high (4096² slots) a set takes about 64 MiB: about 32 sets fit 2 GiB, whatever their distance |
| **A quality change disposes the pool** when its key (`edge:budget:layers`) changes, and makes it again from empty | `voxel-world-looks.ts:130-148` | W13's "512 → 0 MiB": the arrays and every resident level are thrown away |
| A quality change reselects the lights → `shadingChanged` → a precompile, and the precompile **holds the present** until it settles, up to `PRECOMPILE_WAIT_MS` = 20 s (3 s without progress) | `three-adapter/src/adapter.ts:158-160`, `:320-322`; `precompile-gate.ts:1-15`; `adapter-types.ts:284`, `:292` | 22 s with no frame ≈ the 20 s cap plus the frame around it: the leading hypothesis for W13, to be confirmed by 59c.0's trace |
| The voxel streamer takes a quality change in place: rings, prop-cell level, relief (re-derived and swapped as one), far view, fine bricks | `runtime/src/voxel-world-host.ts:706-721`, `voxel/src/world-streamer.ts:114-125`, `stream-relief.ts:74-78` | The world is not dropped; the 445 batches are the new level's re-derives, drawn when swapped |
| Ready (`ctx.scenes.ready`) waits for near chunks drawn, collision, the far field's first nodes, near light settled and near textures resident; **not for programs** | `docs/architecture/voxel-engine.md` §4 "Ready", `runtime/src/voxel-ready.ts`, `runtime-scenes.ts:41` (30 s) | Draws that stream in after attach build their programs in the frame that first draws them |
| The precompile compiles the scene as attached; a `ProgramWarmer` holds draws made later (cover rings, far levels) for a precompile, keyed by material and layout | `precompile-gate.ts`, `program-warmer.ts:1-31`, `adapter-level.ts:101` | The foundation for W12 exists; kit pieces, stamped models and streamed model copies are not all handed to it |
| three r187 (`node_modules/three` 0.187.0) creates pipelines async only inside `compileAsync` (`createRenderPipelineAsync`); a draw's own build is `createRenderPipeline`, synchronous; node building (TSL → WGSL) is page JS either way | `three/src/renderers/webgpu/utils/WebGPUPipelineUtils.js:262`, `:291` | A first draw always costs its node build plus a sync pipeline on the page; only a precompile moves it off the frame |
| r187 has `BundleGroup` (static by default) and render bundles on WebGPU; a bundle replays its draws but still runs each render object's refresh check and node updates every frame | `three/src/renderers/common/BundleGroup.js`, `StandardDrawingPipeline.js:275`, `Renderer.js:1723` | Bundles save encoding, not three's per-object updates: the gain is to be measured, not assumed |
| The page's per-frame slices are one table (`FRAME_SLICE_DEFAULTS`, 18 slices); no slice for material uploads | `shared/src/frame-arbiter.ts:27`, `:64` | 59b adds one slice there (§6 row 7), not a budget of its own |
| The model texture streaming (tail-first parts, `planMipLevels` under the `textures` budget) is a separate level planner from the voxel pool's residency | `texture-streaming.ts:1-46`, `texture-budget.ts:58` | 59b reuses `planMipLevels` for the voxel pool's level choice instead of growing a second planner |

## 3. The design

### 3a. Workers and job size (59a, W15) — on the voxel `WorkerPool` and `stream-sections.ts`

- **One page-wide worker count**: `voxelWorkerCount(cores, cap)` = `cores − 3` (the page, the simulation and the
  browser's GPU process and transcoder), at least 1, at most the cap; default cap 12 (§7b Q1). A project setting
  `voxelWorkers` (§4 F1) lowers it, never raises it past `cores − 1`. Each world's pool gets the page count divided by
  the worlds open when it opens (one world: all of it). Defined once in `@thirdlight/voxel` beside the pool.
- `maxQueued` follows the workers (64 a worker, at least today's 256) so a full queue still means back-pressure, not a
  starved pool.
- **Find the long jobs first** (59a.1): the pool's stats keep the longest `workerUs` per kind, lane and level and the
  digest names them; the play-start bench on the demo and a generated city-sized bench world (cached,
  `loadAreaCached`) gives the list. The cut follows what it shows; the expected one is level-0 derives of dense chunks
  with many kit pieces.
- **The cut** (59a.2): a load-time derive whose cost estimate (cells not uniform × pieces placed, read from the
  chunk's summary before sending) is over `JOB_COST_UNITS` goes as section jobs (16³, 8 a chunk) through the same
  section groups edits use; the chunk swaps in once its group is whole, so nothing draws half. Mip, seam and cover
  jobs are cut the same way only if 59a.1 shows them over the line. Unit counts, not milliseconds, are the contract;
  the 33 ms line is a bench reading.

### 3b. Voxel material streaming inside a frame slice (59b, W14) — on the material pool, `region-texture.ts`, the memory table, the frame arbiter, `planMipLevels`

The pool stays; what changes is how its work lands on frames.

- **Writes by priority, not load order**: one queue across maps ordered by (level edge class: tails first, every set's
  levels up to 128² before any larger level; then need: nearest along the eye's path). The tail rule is W14's "the world
  draws at once, blurry".
- **A time slice, not a byte count**: a new `voxelMaterialUpload` slice (page, `share` of the interval) in
  `FRAME_SLICE_DEFAULTS`; bytes per frame follow from the slice and a measured bytes-per-ms on the page (the pool
  counts what it wrote and how long `writeTexture` took). A level larger than one frame's bytes is written in **row
  bands** (whole block rows, `uploadTextureRegion` with a smaller box): the slot's detail limit moves only when the
  level's last band is in, so nothing samples a half-written level. "At least one write a frame" becomes "at least
  one band".
- **Growth without a one-frame copy**: the array is grown ahead (at three quarters full) and its old layers copied a
  few layers a frame (`copyArrayLayers` per layer range) while the old array still draws; the surfaces are given the
  new array when the copy is whole. With known file edges (Play, exports) the first array is made at the slot count the
  named textures need, at most the budget, so most worlds never grow.
- **Level by need, inside the budget** (59b.3): each texture's wanted level comes from `planMipLevels` (the model
  textures' planner) over the residency's ranked uses: a set at 40 m wants a smaller level than one at 4 m. With one
  slot size a smaller level saves upload but not memory, so the pool gets **two slot classes** a map: the level's edge
  and a quarter of it (§4 F3, §7a R3); a set moves classes by a GPU copy of the levels both hold, the table switching
  when the copy is in. At high (about 64 MiB a set at 4096², 4 MiB at 1024²) 2 GiB holds for example 24 sets at full edge and
  128 at a quarter, instead of 32 in all.
  The budget entry stays `voxelMaterials`; the tails are never dropped.
- **Transcodes** stay on the page's KTX2 loader workers; their limit follows 59a's count (at most 4 today).

### 3c. A quality change without a rebuild (59c, W13)

- **59c.0 trace first**: one low → high → low switch on the demo with the frame profile, listing each system that
  rebuilds and its ms (precompile hold, pool, light volume and surface-light textures `adapter-surface-light.ts:120`,
  shadow atlas `shadow-atlas-draw.ts:309`, voxel re-derives). The plan's fixes below assume the 22 s is mostly the
  precompile hold; if the trace says otherwise, the decision log says so and the items follow the trace.
- **The pool keeps its arrays** across levels: the same edge and budget → nothing happens; a smaller edge → the slots
  keep their levels and the table's detail limit caps them (no array made); a larger edge or budget → the larger
  arrays fill in the background under 3b's rules while the old ones draw, swapped when their tails are in.
  `WorldLooks.frame` stops disposing on a key change.
- **No precompile when no program changed**: a quality change asks for one only when the programs' keys change (the
  lights' count by kind, shadow types, post stages); a shadow map size or render scale does not.
- **When programs change, the present is not held for long**: the precompile for a quality change holds at most
  `QUALITY_HOLD_MS` (500 ms, one constant beside `PRECOMPILE_WAIT_MS`) and then lets frames draw, each frame building at
  most a few programs (three builds a pipeline synchronously when a draw needs it; the rest wait hidden through the
  `ProgramWarmer`, so a draw not yet built is skipped for those frames rather than built all at once). What he sees:
  §7b Q2.
- The voxel streamer already swaps the new level's derives in when done (§2); 59a's workers shorten it.

### 3d. Programs ready before ready (59d, W12) — on the precompile gate and `ProgramWarmer`

- **Warm what a scene will draw at its load**, not when it streams in: the voxel kits' pieces (one held draw per piece
  program key, `programKeyOf`), the stamped models' and the scene's model assets' materials, the voxel surfaces in every
  pass (shadow, depth, colour, the occlusion two-pass), ground cover and the far draws. These go to the
  `ProgramWarmer` at the scene's load; one precompile builds them with async pipelines.
- **Ready waits for it**: `ctx.scenes.ready` adds "no program wanted and none building" (the gate idle, the warmer
  empty) to its conditions (§4 F4). A game's loading screen held on ready then covers the builds.
- **Counted after ready**: the adapter counts programs built inside a frame (not by a precompile) after the scene
  reported ready, in diagnostics (`programsAfterReady`); the play-start bench reports it. The aim is 0.
- The browser keeps compiled pipelines between runs (Chromium's GPU cache); three's node builds are not cached: the
  first entry of a session pays them in the loading screen.

### 3e. Render CPU, cheap parts first (59e, W16)

- **59e.0 measure**: on the demo settled at high and low (at the display cap), the page's render spans broken down by
  pass, with counts: render objects per pass, objects walked by three's projection per pass, node updates and uniform
  buffer writes a frame. Recorded, not gating.
- **Cheap parts, each only if 59e.0 shows its cost**: (1) static draws that never move or change (kit pieces of a
  drawn chunk, stamped models, static props after `staticMerge`) in `BundleGroup`s per draw ring, made again only when
  the ring's set changes (instanced draws culled on the GPU keep their bundle: the culled counts are indirect);
  (2) static objects' per-object uniforms not refreshed each frame; (3) the scene graph's walk per pass cut by keeping
  hidden and far-culled objects out of the walked groups (`view-cull.ts`).
- **Stop point**: after (1)–(3), the settled page render span is reported. Rendering from a worker (`OffscreenCanvas`,
  three in a worker, the adapter split from the page's UI, input and audio) is **researched only**: a page in §10
  with what would move, what the editor/runtime split allows, and a size. No build in 59 (§7b Q5).

### 3f. Memory budgets from the machine (59m, owner 2026-12-15) — on the memory table (`quality-levels.ts` `memoryEntries`, `memoryBudgetBytes`)

Owner (2026-12-15): raise high's budget, or better, make it follow the memory the machine has rather than a fixed cap.
Today every GPU budget is a constant a tier (`VOXEL_MATERIAL_POOL_BYTES_BY_TIER`: 1 / 1 / 2 GiB; streamed textures
`TEXTURE_BUDGET_DEFAULT_MB` 512 MiB at every tier); low's are set from the 8 GB minimum machine (register 2026-11-11),
medium's and high's were never measured on their hardware. What a page can know: the web gives no GPU memory
(WebGPU reports none; `navigator.deviceMemory` is coarse and stops at 8); the desktop build's main process can read
the system's memory and the GPU driver's report (`os.totalmem`, Electron `app.getGPUInfo('complete')`). Design:
- **The tier's table stays the floor.** The cache-like GPU budgets (streamed textures, voxel materials, far GPU,
  impostors) scale up from it with one machine figure: `memoryScale` from what the platform reports (desktop: the
  GPU's dedicated memory where reported, else system memory; web: `deviceMemory` as a hint), between 1 and a ceiling.
  Budgets that are sizes of fixed windows (fog, sun field, light volume) do not scale.
- *(Refused by the reviewer, §9 rule 26: no growth by probing; see rules 21–35 for the design as built.)* **Adaptive where nothing is reported:** a pool may grow past its floor in steps while GPU allocations succeed (a
  WebGPU `out-of-memory` error scope around each grow); one refused grow sets that page's ceiling below it and the
  pool shrinks to it. Counted in the memory report (`budget`, `scaledFrom`, `refusedGrows`).
- **A project and a player can lower it** (never raise past what the machine allows): the existing
  `texture_budget_mb` becomes an upper bound for its row, not the value.
- With this, 59b.3's quarter slot class is what happens when the scaled budget is full, not the default.

## 4. Format and protocol additions (add-only; reviewed)

| # | What | Where | Version step |
|---|---|---|---|
| F1 | `voxelWorkers` (integer ≥ 1, optional): the most voxel workers a page uses | project manifest settings (canonicalizer field by field) | none: absent = the engine default |
| F2 | A derive job for a load sent as section jobs; the worker's reply adds `workerStartUs` (its clock at start) | `stream-job.ts` (sections exist in v1) | none: `STREAM_JOB_VERSION` stays 1, the field is optional |
| F3 | The material table gains add-only blocks: the quarter albedo layer per side and each side's ORM mean (three); the albedo has two arrays (full and quarter edge), normal and ORM one | three-adapter material table (GPU data, never stored) | none on disk; the near surface binds four arrays (15 units, 16 with decals), the far shade the quarter albedo alone (14) |
| F4 | Ready's conditions add "programs warmed"; diagnostics `programsAfterReady`, the pool's `bands`, `growSteps`, `classMoves` (two albedo classes built, rules 50–61: `promotions`, `demotions`, `quarterPlanned`, `fullPlanned`) | runtime ready, `tl_diagnostics` | none: game-visible only as ready arriving later |
| F5 | `voxelMaterialUpload` in `FRAME_SLICE_IDS` / `FRAME_SLICE_DEFAULTS`; `QUALITY_HOLD_MS` | `shared/frame-arbiter.ts`, `adapter-types.ts` | none: constants |

No change to the voxel map files on disk: they are already KTX2 with mip parts read smallest first
(`voxel-slot-files.ts`). No region, far cache, scene or export format change.

## 5. Items (the contract)

Tests are unit tests in Node at the boundary each item changes: real workers (`worker_threads` through
`eventTargetWorker`) where workers are claimed, real files on disk, the pool's policy with a counting renderer. They
assert counts and orders, never time. GPU behaviour that Node cannot run (pipelines, bundles) is counted on the page and
read in the one before/after bench reading.

| Item | Builds | Proven by | Days |
|---|---|---|---|
| 59.0 | **Opening.** three.js check (assess only against `docs/three-upgrade-checklist.md`); `df -h /`; D1550–D1599 reserved for `phase-59`; one `run.mjs play-start` reading on the demo at low and high (the "before"). | decision log and Results | 0.25 |
| 59a.1 | Longest job per kind, lane and level in the pool's stats and the profile digest; `workerStartUs` (F2). | unit: a pool of real workers running stub jobs of set work reports the longest by kind and level from their own counts | 0.25 |
| 59a.2 | `voxelWorkerCount` and F1; pools share the page count; `maxQueued` per worker; the KTX2 transcoder limit from the same count. | unit: 16 cores → 12, 8 → 5, 4 → 1, cap 6 → 6, `cores − 1` ceiling; two worlds split 12 as 6 + 6; a 300-chunk bench load with 12 real workers sends jobs to all 12 (distinct workers busy counted) | 0.5 |
| 59a.3 | Load-time derives over `JOB_COST_UNITS` sent as section jobs through `stream-sections.ts`; the chunk swaps once whole. | unit: a dense chunk with pieces goes as 8 section jobs, a plain one as 1; the drawn result equals the whole-chunk derive byte for byte; no batch draws a chunk with a missing section; no job's cost estimate over the line | 0.5 |
| 59d.1 | The scene's programs warmed at its load: kit pieces by program key, model and stamped-model materials, voxel surfaces in every pass, cover, far draws. | unit: a scene with 3 kits of 40 pieces sharing 9 program keys hands 9 held draws to the warmer; a piece whose key is already built adds none | 0.5 |
| 59d.2 | Ready waits for the gate idle and the warmer empty (F4); `programsAfterReady` counted. | unit on the ready rule: ready stays false while the warmer holds a draw and turns true the frame after it is released; the wait never passes `SCENE_READY_WAIT_S` (counted, named) | 0.5 |
| 59c.0 | The quality-change trace (§3c), in the decision log. | the trace | 0.25 |
| 59c.1 | The pool kept across levels: same key nothing; smaller edge capped by the table; larger edge filled in the background. | unit (counting renderer): low → high → low: arrays made once each size, `remakes` 0 on the way down, every frame from the switch has arrays bound (no frame with none), resident textures stay resident | 0.5 |
| 59c.2 | Precompile only when program keys change; `QUALITY_HOLD_MS`; draws not yet built held by the warmer and built a few a frame. | unit: a shadow map size change asks for no precompile; a light-kind change asks one; frames presented during that precompile after the hold > 0; at most N programs built a frame | 0.5 |
| 59m | Machine-scaled GPU budgets (§3f): the floor table, `memoryScale` from the platform (desktop shell's GPU/system report, web hint), the desktop shell's two bucketed figures on the URL, a player "texture memory" field for the web, `out-of-memory` as a stop only; `texture_budget_mb` an upper bound (§9 rules 21–35; built after 59b.3 and 59c). | unit: §9 rule 35 | 1 |
| 59b.1 | One write queue across maps by (tail class, need); writes in row bands within the `voxelMaterialUpload` slice; the detail limit moves at a level's last band. | unit: 10 sets queued → every level ≤ 128² of all 10 written before any larger level; a 4096² level becomes ≥ 4 bands at a 4 MiB frame; the table never points at a level with a band missing | 0.5 |
| 59b.2 | Grow ahead, copied a few layers a frame, swapped when whole; first array sized from known edges. | unit: a grow from 64 to 128 layers takes ≥ 8 frames of copies at 8 layers a frame, the old array bound until the swap; Play with 41 known 2048² sets makes one array and grows 0 times | 0.5 |
| 59b.3 | Two slot classes a map (F3), levels by `planMipLevels`, moves between classes by GPU copy. | unit: 200 sets at 4096² under the high budget: the nearest ones (as many as fit) at full edge, the rest at a quarter, 0 at mean only within the near distance while they fit; a set walking away moves class once (hysteresis), its table switching after the copy | 1 |
| 59e.0 | The render-CPU measure (§3e). | Results table | 0.25 |
| 59e.1 | The cheap parts 59e.0 justifies; the worker-rendering research page (§10). | unit: a static ring's bundle is made again only when its set changes (adds, removals, material change counted), never by a camera move; static objects skip their uniform refresh (count) | 0.75 |
| 59.9 | Docs: `voxel-engine.md` §4 (ready, workers), §6 (rows 7 and the material pool line); the manual's performance and quality pages; register rows; the "after" reading. | the docs check | 0.25 |

## 6. How this phase is run

One branch `phase-59` from main, one worktree; merged after one `tools/gate.sh check` (lean). Every command bounded
under 10 minutes. Two bench readings in all (59.0 before, 59.9 after), on the demo and a cached generated bench world,
at the display cap, recorded beside each other and never gating; the owner's game sessions are the test.
`voxel-material-pool.ts` (660 lines) grows by 59b: its write queue moves into `voxel-material-writes.ts` first; no file
passes 2,000 lines and no ratchet unit grows. The worktree, branch and build output are removed after the merge.

**Estimate** (agent time, unmeasured): about 6.5 days (59m added by the owner). Largest: 59b.3, 59e.1, 59a.2/a.3. Gate time: two or three
checks. Disk: the bench world's cache, kept.

## 7. Questions

### 7a. For the independent reviewer (format, protocol; its verdict is followed)

1. **R1 — the worker setting (F1).** Default: a project setting `voxelWorkers` that only lowers the engine's count;
   the page-wide count split across open worlds. Alternatives: a quality-level field instead (per device class); no
   setting, the engine's rule alone.
2. **R2 — section jobs at load (F2).** Default: reuse v1's `sections` for load-time derives with an optional
   `workerStartUs` in the reply, no version step. Open: whether the cost estimate belongs to the chunk's stored summary
   (read before sending) or is counted after a first derive.
3. **R3 — two slot classes a map (F3).** Default: the level's edge and a quarter of it, a class bit in the table, six
   arrays bound for three maps. Alternatives: one class and a level cap only (fewer sets resident, W14's 200-set case
   draws most from means); more classes (more texture units). Within the register's "a GPU slot pool, not a larger
   joined array, not virtual texturing" (2026-12-05)?
4. **R4 — ready waits for programs (F4).** Default: yes, inside the 30 s ready wait. Alternative: a separate
   `ctx.scenes.warm` a game may wait for.
5. **R5 — the quality hold (§3c).** Default: hold the present at most 500 ms, then draw while held draws are built a
   few a frame. Alternative: never hold; or hold behind a short fade.

6. **R6 — machine-scaled budgets (§3f).** Default: tier table as floor, one `memoryScale` for cache-like GPU budgets, desktop reads the GPU/system report, web adapts by guarded grows. Where the figure lives (page-level, in the memory table), whether a learned ceiling is kept per page only, and whether this replaces the register's 2026-11-11 "budgets from the hardware target" or extends it.

### 7b. For the owner (what he would notice; the default stands if unanswered)

1. **How many background threads a game uses.** Default: all but three of the machine's threads, at most 12; a project
   can lower it. On the 5090 workstation worlds build about 3× as wide (fans louder while loading); an 8-thread laptop
   gets 5 (today 4), keeping room for the game's own frame.
2. **What a quality change looks like.** Default: the picture keeps moving; for up to half a second it may hold, then
   new shadows and effects come in over a second or two, the world's detail switches when rebuilt and the textures
   sharpen in place. No black screen, no 20-second freeze.
3. **Loading a scene a bit longer, then no stalls.** Default: the "ready" a loading screen waits on also waits until
   every shader the scene will draw is built (a second or two more the first time in a session); after ready there is
   no first-sight stall.
4. **Textures further away kept at a smaller copy.** Default: materials beyond the near few dozen metres are held at a
   quarter of their size (on screen they are already smaller than that) so hundreds of 4K materials fit; walking up to
   one sharpens it within a second or two. Every material near the camera at full size.
5. **Rendering on a second thread.** Default: not in this phase. 59 makes the page's own drawing cheaper and measures
   it; rendering from a worker is written up with its size, and built only if you ask after seeing the numbers.

## 8. Risks

- **The 22 s is not the precompile.** The hypothesis rests on the 20 s cap; 59c.0 traces it first. If another system
  (the light volume, the shadow atlas) rebuilds for seconds, 59c grows or names it for after.
- **Synchronous first draws remain possible.** three r187 builds a draw's pipeline synchronously when no precompile
  built it, and node building is page JS in both paths. Anything not handed to the warmer (a model copy streamed in
  later, a material variant made at run time) still stalls its first frame; `programsAfterReady` shows it.
- **More workers, more memory, and the page still applies the batches.** Each voxel worker holds its own heap and
  copies (tens of MB); 12 workers on a 16 GB Iris Xe laptop is why the default caps at `cores − 3`. The page applies
  batches inside `voxelBatch` (a quarter of the frame): if that is the bottleneck, loads speed up less than 3×.
- **Section jobs cost more in total** (aprons sent per section, about 10–20 % more work) to make each job shorter.
- **No partial residency in WebGPU.** No sparse textures and no per-layer allocation: a slot reserves its whole chain,
  which is why two classes exist. Six arrays sit near the per-stage texture limit on the voxel surface
  (`texture-unit-guard.ts` counts it); if they do not fit, R3's fallback is one class.
- **Iris Xe memory is the system's.** 1 GiB of voxel materials at low is shared RAM; growing ahead must not
  overshoot the budget (it grows only within it).
- **GPU copies have a cost too.** Spread growth and class moves are GPU copies the Iris Xe pays in its frame; their
  layers a frame are a constant to tune from the reading.
- **Render bundles may save little.** r187 still refreshes each render object in a bundle each frame (§2): 59e may
  show three's per-object work, not encoding, is the 7.4 ms, and W16's 3 ms target is then not met in 59.
- **Unverified on target.** The owner's 5090 and the Iris Xe floor are first seen in his sessions; this host's
  readings are a baseline.

## 9. Decision log

- 2026-12-15 (lead): plan drafted from the read in §2. W14 is mostly built (49h-s): the phase fixes how the pool's
  work lands on frames and how many sets fit, rather than building a second streamer. Worker rendering is research
  only. No smaller textures and no wider rings (owner 2026-12-15).
- 2026-12-15 (independent reviewer): **approve with changes.** Binding; where an item row above differs, these rules win
  (builders apply them, the row is updated as it is built).
  1. Order: 59.0 → 59a → 59d → 59b.1/b.2 → 59c → 59b.3 → 59e (59c.1 fills arrays under 59b's rules; the 16 MiB writes
     and one-frame grow copies hit every load, a quality change is rare).
  2. 59.0 first establishes whether the owner's "about 30 s" is `SCENE_READY_WAIT_S` (30) expiring and which condition
     `scene_ready_timeout` names (if so, that condition is fixed first; F4 would lengthen it); 59a.1's longest-job
     list and 59c.0's quality trace move into 59.0.
  3. `voxelWorkers` stays a project setting that only lowers the count (not a quality-level field); canonicalized field
     by field.
  4. The page count is a hard total over all open pools: one page-level budget in `@thirdlight/voxel` the pools lease
     from, earlier pools shrinking; the test asserts the sum.
  5. `hardwareConcurrency` unknown → today's 2 workers. The KTX2 transcoder limit is untouched in 59.
  6. `workerStartUs` optional, add-only in v1; the cost estimate computed on the page from the chunk payload it holds;
     nothing added to stored summaries or region files; unknown estimate + non-uniform payload → sections.
  7. Not 8 single-section jobs by rule: the fewest jobs whose estimate fits `JOB_COST_UNITS`, each naming several
     `ids`; payload and apron copies per chunk counted in the test; a group keeps its chunk's lane and distance through
     the existing `job-queue`.
  8. Two slot classes are still a slot pool (inside the register). 59b.3 starts with `voxel-texture-units.test.ts`
     counting the worst scene (near surface + decals, kit pieces) with six arrays; ladder without an owner question:
     six arrays if ≤ 16 units; else the quarter class for albedo only (four arrays; far normal flat, ORM neutral);
     else one class with a level cap.
  9. Samples per pixel on the surface must not rise: select the class with explicit-gradient samples in a branch or
     one select; count samples in `voxel-surface.test.ts`.
  10. `planMipLevels` the one planner under `voxelMaterials`; candidates' `levelBytes` are slot-class costs (a slot
      reserves its whole chain); at most two classes.
  11. Transient memory counted (old + new arrays during a spread grow, a class move or a quality fill in the memory
      table's `voxelMaterials`). Play and exports make the array once at its final slot count, behind ready; the spread
      grow is the editor's path; arrays kept after a switch down beyond the new budget shrink in the background.
  12. Cross-map write order from the residency's ranking and `FocusQueue` (§6 row 9), no new queue type; the slice is
      `voxelMaterialUpload` in the arbiter.
  13. No self-measured bytes-per-ms: one bytes-per-ms constant per tier beside `VOXEL_POOL_UPLOAD_BYTES`, tuned from
      the bench reading.
  14. No `ctx.scenes.warm`. The wait is bounded by the gate's give-up; `scene_ready_timeout` names "programs" when it is
      the last condition.
  15. r187's `compileAsync` builds every object's nodes in one synchronous task: the warmer hands the precompile bounded
      groups, one `compileAsync` per group, yielding between; unit test: no group over N draws.
  16. `programsAfterReady` names each program's material and pass, not only a count.
  17. "Skip draws not yet built" refused for lit world draws. First make the fewest changes rekey (59c.0 shows why a
      level change rekeys at all; local lights are clustered); when programs do change, voxel surfaces, kit pieces and
      far draws compile in the first group; the hold releases when that group is built (`QUALITY_HOLD_MS` 500 target,
      `PRECOMPILE_STALL_MS` cap); only props, cover and effects may stay hidden through the `ProgramWarmer` after; the
      last picture is presented during the hold, no fade.
  18. If 59c.0 shows the 22 s is the synchronous compile task, rule 15's grouping is the fix and the item is re-sized
      in this log.
  19. 59e.0 and the research page stay; 59e.1 conditional per part on 59e.0's shares, first dropped if 59b.3 overruns.
      three does not frustum-cull inside a bundle (`StandardDrawingPipeline.js` ~137–146): bundles per chunk group, only
      for draws already culled on the GPU. No new private three hooks.
  20. No item builds its own budget, window, derive or queue once 4, 10, 12, 13 apply; `voxel-engine.md` §4/§6 and the
      register row for two classes go in the same commits as the code.

- 2026-12-15 (independent reviewer, §3f / 59m / R6): **approve with changes.** Binding; rules 1–20 stand; the adaptive
  grow is refused (26). Not checked: which memory fields Electron's `getGPUInfo` returns on the pinned version; how
  `farGpu` reads its budget.
  21. Order: 59m after 59b.3 and 59c, before 59e (needs rule 11's background shrink and 59c's change without a
      rebuild). 59b.3's quarter class is still built and tested at scale 1: the floor machine is the target.
  22. Only the four cache-like gpu rows scale: `textures`, `voxelMaterials`, `farGpu`, `impostors`. Every page row,
      every fixed window (`lightVolume`, `sunField`, `fogWindow`, `fogPresence`, `fluidRipples`, `sceneColour`,
      `voxelWalk`, `surfaceCache`, `probes`) and `undo` never scale in 59. The tier is chosen as today; the scale is
      independent of it (low on a 16 GB Iris Xe scales too).
  23. One figure, one function: pure `memoryScale(tier, machine)` and `memoryBudgetBytes(level, id, machine?)` in
      `quality-levels.ts`; `MEMORY_BUDGET_BY_TIER` stays the frozen floor table (no report = exactly its values).
      `machine = { systemGiB?, gpuGiB?, gpuClass }`, held once per page beside the quality control, fixed before the
      first pool is made (`voxel-world-looks.ts` keys the pool on the budget).
  24. Scale from a target: `gpuTarget(machine)` a share of the machine; scale = clamp((gpuTarget − the tier's fixed gpu
      rows) / the four rows' floor sum, 1, `MEMORY_SCALE_MAX`) (one constant, start 4). Shared-memory classes
      (intel-integrated, integrated, mobile, unknown): low's own ratio of system memory (`LOW_MEMORY_BUDGET_MIB.gpu` /
      8 GiB), so 8 GB gives exactly 1. Discrete: three quarters of reported dedicated memory, else of
      `DISCRETE_ASSUMED_GIB` (4). Software: 1. `MemoryBudget.target` becomes this for medium and high. Each row also
      clamped to what it can use (`VOXEL_POOL_MAX_LAYERS` × slot bytes).
  25. No second budget path: every consumer of a scaled row reads `memoryBudgetBytes` with the page's figure
      (`game-page.ts` ~1133 and `scene-voxels.ts` ~231 `textureBudgetBytesOf`, `page-memory.ts` ~76 move; check the
      `farGpu` consumer). The four rows' `*_BY_TIER` constants imported only by `quality-levels.ts` and tests. Report
      `budget`, `floor`, `scale` (no `refusedGrows`).
  26. No growth by probing (lazy allocation, overcommit, shared memory, tab killed before a scope fails; the register's
      rejected "ceiling from that day's measurement"). `out-of-memory` scopes only as a stop signal around the pools'
      array creations (create, grow, class move): one failure sets the page's scale to 1 and shrinks through rule 11's
      background path, no dispose. `probeWebGpu`'s validation scope untouched.
  27. Web figure: `navigator.deviceMemory` (absent → 8) with the page's `deviceGpuClassOf`, nothing else (the web stays
      near the floor). A player engine settings field "texture memory" (save schema engine fields, like
      `dynamicResolution`) may raise the scale up to `MEMORY_SCALE_MAX` only when the machine reported nothing; it may
      always lower.
  28. Desktop: the main process reports two integers only: `os.totalmem()` rounded down to a power-of-two GiB, and GPU
      dedicated memory bucketed the same only if a field is verified on the pinned Electron for Windows and Linux (else
      left out, never guessed or parsed from driver strings). The load never waits on `getGPUInfo`. No GPU name, vendor,
      driver or serial through the shell.
  29. Transport: query fields on `GAME_URL` (`?sysmem=16&gpumem=8`) read via `pageSearch()`, clamped and bucketed again
      on the page; no preload, `contextBridge` or IPC; `webPreferences` unchanged; no `app.json` field, `SHELL_VERSION`
      stays 2. A web export honours the same fields. Never in a save, a net message or `ctx` (scripts see budgets in
      `ctx.stats`).
  30. The sim worker receives nothing (no scaled row lives there).
  31. The stop after an out-of-memory lives with the page in memory; after a device loss the next start is at scale 1
      through a `sessionStorage` flag. Never `localStorage` or the save.
  32. `texture_budget_mb`: no format step. Absent = the machine's budget; present = min(value, machine's). The schema row
      drops its `default` (keeps min/max); tooltip, manual, `tool-docs` say "upper bound"; a stored 512 behaves as today;
      a stored value over 512 now gets less where the machine reports nothing (accepted, noted in `migration.md`).
      `TEXTURE_BUDGET_DEFAULT_MB` stays the `textures` floor.
  33. With 8, 10, 11: the scale only changes the bytes given to `voxelPoolSlots` and `planMipLevels`; one planner, two
      classes, same units; transient arrays count inside the scaled `voxelMaterials`; Play and exports make the array
      once at its final count behind ready. Test: scaled gpu sum + largest transient ≤ `gpuTarget`.
  34. Register: extend, do not replace. Keep 2026-11-11 (the floor) and the "ceiling from that day's measurement —
      rejected" row; add 2026-12-15: "Above the floor, the cache-like GPU budgets (textures, voxel materials, far GPU,
      impostors) follow the machine's reported memory by the floor's own share; fixed windows never scale; never grown
      by allocating until refusal; a project or a player may lower." `voxel-engine.md` §4/§6 in the same commit.
  35. Tests (replace 59m's "refused grow" case): `quality-levels.test.ts` no report = the floor table row for row; a
      matrix 8/16/32/64 GiB × every GPU class × tier: non-scaled rows byte-identical, the four rows ≥ floor and ≤
      `MEMORY_SCALE_MAX` × floor, monotonic in memory, gpu sum ≤ target, shared 8 GiB exactly 1, a project bound lower
      wins and a higher does not raise; looks/pool: a 24 GiB discrete report gives more slots at high with the same
      arrays and units, a fake device scope `out-of-memory` → one shrink to the floor, `pools` unchanged; desktop-shell
      Node test: the URL carries only the two bucketed integers, nothing when unknown; a check that no file outside
      `quality-levels.ts` imports the four rows' tier constants.

- 2026-12-15 (builder, 59.0): three.js check: npm's latest `three` is 0.187.0, the version pinned; no newer release,
  nothing to assess, no update.
- 2026-12-15 (builder, 59a.1): a job's level is the `PoolJob`'s optional `level`, else its input's `level` (derive,
  far mesh), else 0; the mip producer names it (its input has none). `workerStartUs` is the worker's wall clock
  (`timeOrigin + now`, µs) so the page places the job span where it ran. The digest carries the list through the sim
  worker's `PoolQueues` (at most `LONGEST_JOBS_SHOWN` = 6), no new message.

- 2026-12-15 (builder, 59.0, rule 2): **the owner's "about 30 s" was not `SCENE_READY_WAIT_S`.** At his session TOP's
  director loaded `scene-argent` with `waitReady: false` (its `index.ts` at c28af31 / d92c157; waitReady came at
  3e5a646, after I-7 was filed) and Argent is no start scene, so no ready wait ran and no `scene_ready_timeout` could
  fire; the 30 s is the world streaming (I-7: ~25 s headless, queue full) plus the stalls (W12). Unproven on his
  machine beyond that: no profile of that entry names a ready wait. On the demo the timeout does fire when the far
  cache is being rebuilt (format 6 → 7: ~15 min here): it names **"the far field"** (`worldWaitAround`: the far
  index never resolves while the cache builds, `firsts.index` null, 0 reads). Not built (it reverses the ready rule
  "a far cache still being built holds this until it lands"): for the lead, D1550 — hold for the far field only once
  its index is read; a cache under construction releases ready (unit: a far source whose `index()` stays pending →
  ready true once near/collision are; one that resolves → waits for `firsts.drawn` as today). TOP now waits on ready,
  so an editor Play after a world rebuild could hit it.
- 2026-12-15 (builder, 59.0, before reading): demo `echo-watershed-survey`, editor Play on staging, WebGPU, Iris Xe,
  1280×720, vsync (the display cap), one play each, far cache current (rebuilt first); load 5–35 (shared host).
  Low at the project's own level (nothing written), high pinned in the page (`--pin-quality`: the demo's stored
  presets are ids, which `setEnvironment` refuses, so the tier was not written); high needed a 12 GiB scope (7 GiB
  OOM-killed the browser). Files `~/.cache/thirdlight-voxel-bench/play-start/demo-{low-switch-2,high}.json`. Bench
  additions (no production path): play-start `--folder`, `--pin-quality`, `--switch`, long frames, animation-frame
  gaps, the digest's longest jobs, the ready timeout's text (`play-quality-switch.ts`). Ready's own time is not
  exposed to a bench (only "before 30 s": no timeout logged).
- 2026-12-15 (builder, 59c.0 trace, rules 17/18): low → high → low in the same play (results below). **The long
  freezes are programs built synchronously inside the draw** ("two-pass first render": 4.2 s and 2.1 s frames on the
  way up, one 8.5 s frame on the way down) **plus, on the way down, the precompile holding the present until it gave
  up at `PRECOMPILE_WAIT_MS`** (sampled running 2–18 s, `gaveUp` +1, `failed` +1; 20 of 169 frames drawn over 36 s,
  9.9 s the longest stretch with none). The way up ran no precompile at all (runs unchanged), so its builds all landed
  in frames. The material pool was disposed both ways (voxelMaterials 0 B after the switch, refilled 64 → 128 MiB in
  ~14 s at low). Light volume and surface light stayed small (< 30 ms over each switch; no atlas span exists), the sun field
  ~250 ms on the way down; the
  static shadow map 139 ms up / 448 ms down (one 403 ms frame); re-derives 2.3 s of "voxel draws made" with the queue
  at 252. **Why a level change rekeys (rule 17):** low caps shadow maps at 2048, high has no cap, so `setLimits`
  replaces the casting suns (`replaceLight`: a map's size is fixed when made); three's `LightsNode.customCacheKey`
  hashes `light.id`, so every lit material's program key changes; high also adds post stages (bloom, SSAO). Resizing
  the existing light's shadow map in place (keeping its id) would leave the lit programs' keys alone. Rule 18: the
  freeze is not `compileAsync`'s task alone (its sync part is outside the profiled spans); the builds in the draw come
  first, so 59c.2 must make the switch want its precompile before the frame that draws the new state.

- 2026-12-15 (independent reviewer, D1550): **approve with changes**, binding; the trigger "index not yet read" refused
  (a pending index is every load's normal state; shipped games would lose their far wait).
  36. The source states the build: optional `building?(): boolean` on `FarNodeSource`; `rangeFarSource` sets it on a
      202 `far_cache_building`, clears it when the manifest arrives; region and shipped sources do not implement it.
  37. `FarField.holdsReady` (getter), asked by `worldWaitAround` instead of `firsts.drawn`: false when the source is
      building, `problem !== null`, `enabled === false`, or the index is read with nothing selectable; else
      `firsts.drawn === null`. A pending index on a source not building still holds (shipped games unchanged).
  38. No latch: a build landing while the scene still waits holds again until drawn; once ready, a later build never
      drops ready.
  39. No `scene_ready_timeout` for a building cache: one Problem per world per build, code `voxel_far_cache_building`
      (the exporter's), the backend's own words (columns written, paused), cleared when the index lands; no
      `WorldReadyWait` member; `building` in `FarField.metrics()` and host stats only, no `ctx.scenes` state.
  40. No stand-in from a stale cache while building (no second read path); past the rings is empty until the index lands.
  41. Built before 59d.2; 59d.2's program wait does not count far-draw programs of a far field released for building
      (they warm when the index lands, counted in `programsAfterReady`). `SCENE_READY_WAIT_S` stays 30.
  42. Unit tests in `packages/runtime` with a real `VoxelStreamer` and `FarField` over a test source (building + pending
      → ready, no timeout, one Problem; lands → draws, Problem clears, ready never false; not building + pending →
      waits, names "the far field"; rejected index and `enabled: false` → ready); `rangeFarSource` against a real
      backend over HTTP answering 202 then 200. Docs (`voxel-engine.md` §4 "Ready", `voxel-ready.ts` header, a manual
      line on the Problem) in the same commit; D1550 fixed naming the two extra holds.
- 2026-12-15 (builder, D1550): the backend's words reach the page through a second optional source member,
  `buildingWords?(): string | null`, beside rule 36's `building?()`; the per-build note lives on the far field
  (`buildingNote()`, the host's class is at its member limit). "Cleared when the index lands" is the far field's state
  (`building` false in metrics and host stats, the note re-armed): Play's Problems log is append-only, one line a kind
  and Play (runtime faults, backend), so the line stays and a second build in the same Play is not written again. The
  far field is asked only until the scene's first ready (rule 38's "never drops ready"), as the near field and light are.
  An index read with no node counts as "nothing selectable".
- 2026-12-15 (builder, 59a.2): F1's setting is stored as `voxel_workers` (the settings registry's keys are snake
  case: `voxel_piece_seed`, `texture_budget_mb`), default and max `VOXEL_WORKERS_CAP` (12), min 1; it is the cap
  passed to `voxelWorkerCount`, so it only lowers and the count stays at most threads − 3 (under the threads − 1
  ceiling for every machine of 2 threads and more; 1 thread gives 1). The budget is per thread (`pageVoxelWorkers`):
  Play's worlds lease in the simulation worker (the limit set from the manifest's settings there and on the page for
  a page-run simulation), the editor's Scene view in the editor page; the editor view and a Play preview therefore
  hold a count each. A closed world's share goes back to the open pools (they grow). Past as many open worlds as
  workers each pool keeps 1, so the sum may then pass the total. A pool made smaller lets a busy worker finish its job
  before it ends (for that job's span the threads running exceed the count by at most the busy ones). An explicit
  `workers` (benches, tests, the voxel world page's `?workers=`) makes a pool of exactly that size outside the budget.
- 2026-12-15 (independent reviewer, 59a.2 across Play): **acceptable with one change**, binding.
  43. Rule 4 restated: the count is a hard total per realm (one JS thread's `pageVoxelWorkers`); exports and a
      standalone Play have one realm; the editor plus its preview is the one two-realm case (rules 44–46).
  44. `VoxelWorkerBudget.setYielded(on)`: while on, `total` is 1 and open pools shrink through the existing share/resize
      path; off restores. No new class, no second budget.
  45. The editor calls it from its one visibility point (`useEditorModel.tsx`, beside `viewport.setHidden`): yielded =
      playing and the Game view in front and the canvas not lent (the Scene view is suspended then).
  46. The Scene tab in front during Play: the editor takes its count back, Play keeps its own (accepted overlap; both
      capped at threads − 3). Nothing crosses the bridge. Runtime, game-host and the sim worker never call it.
  47. Docs in the same commit: `worker-budget.ts` header, `voxel-engine.md` §4 (workers), this log.
  48. Tests: two pools at 16 threads `[6, 6]` → yielded `[1, 1]` (a busy worker finishes and answers, every queued job
      resolves) → back `[6, 6]`; `setLimit(4)` while yielded returns `[2, 2]`; the editor predicate's four cases.
- 2026-12-15 (builder, rules 43–48): `VoxelWorkerBudget.setYielded(on)` (total 1 while on; the same share/resize
  path; a limit set while yielded applies when it ends). The editor's lent state became React state through
  `useSceneViewLending`'s `onLent` (a setter); the predicate is `voxelWorkersYielded(playing, gameInFront, lent)` in
  `scene-visibility.ts`, called from the one effect beside `setHidden` (moved beside the lending hook).
- 2026-12-15 (builder, 59a.3): **the estimate and the line.** A Node reading on this host (hilly, cliff and vertical
  test worlds, eight 16³ sections a chunk, 180 chunks; a reading, not a test): a section with any surface costs about
  4.4 ms whatever its surface's size, a section one value through about 0.4 ms (≈ 10× less), the job's neighbourhood
  fill about 2.5 ms; the test kits added 2 %. So the unit is a **not-uniform cell** (a section counts all its cells when
  one brick is mixed or its bricks hold two values, else none), ×2 (`KIT_COST_FACTOR`) when it holds a kitted
  material; a packed payload counts every section (unknown → cut). 59.0's derive/near/0 245 ms ≈ 30 ms a kitted 16³
  section on the demo, so `JOB_COST_UNITS` = 8192: one kitted 16³ section a job (or two plain, eight kitted 8³);
  surface-free sections ride along. The ×2 is not measured (the test kits are cheap): the after reading checks it.
- 2026-12-15 (builder, 59a.3): **what is cut.** Streaming level-0 derives only (`stream-sections.ts` `send`: the
  existing section jobs and groups; a group flag `load` swaps without seams or a `swap` event; at most the pool's room,
  the rest stay wanted in the group; a cut load's queued jobs may be cancelled as before). Edits keep their split over
  the pool. Partial sends (sections unblocked as neighbours land) are mostly under the line already; the whole-chunk
  sends are those after a speed hold, a quality switch or a ring jump. **Not cut, for the lead** (no new path built):
  (1) `mip` downsamples — `MipInput` is 8 child payloads with no sections; smallest correct cut: an optional
  `octants` on `MipInput` (a job downsamples some children into their octants) and `StreamMips` adopting the node's
  cells once every octant is back (still v1, add-only). (2) Level ≥ 1 node derives — the worker refuses `sections`
  with a `level` (`stream-handlers.ts` ~213) and `StreamMips` keeps one `DerivedData` a node for its draw, seams and
  level choice; smallest correct cut: allow `sections` + `level` (+ `propCellsLevel`) in the worker
  (`deriveSectionsWithApron` already takes a level) and have `StreamMips` hold the sections' results and join them
  (`chunk-join.ts`) before its one commit. (3) `voxel-cover` — a column's job above this package (the scatter core),
  no sections; smallest cut: the column's footprint in quarters with the rules' reach as the apron, answers joined
  before the one hash compare. (4) `seam` (81 ms at high) — one face from derived surfaces; a cut by face strips.
  Each needs its own small protocol field and holding step: 59a.3 does not build them.

- 2026-12-15 (builder, 59d.1): a group compile is three's public `compileAsync(root, camera, scene)` over a root
  listing the group without reparenting (`compileIntoTarget`'s `objects`); held draws hidden or under hidden parents
  are shown for the synchronous collect only, so a shadow pass inside the compile sees only draws held in the scene
  (the voxel shadow and depth draws, kit pieces); models are warmed for the view pass alone. The groups wanted together
  share one `PRECOMPILE_WAIT_MS`. Kit pieces' culled view variant (the GPU culler adopts a piece draw at its first
  draw) is not warmed; the plain one is. The editor's Scene view hands nothing (Play only). Unverified in a browser:
  whether a static (cached) shadow map renders inside a compile, and the frame times.
- 2026-12-15 (builder, 59d.2): the programs' state rides the page's lighting report (`lighting.programs`:
  settled, far, waiting; scripts' stats drop it) and is asked only of worlds a page draws, until first ready, after the
  light; `far` holds unless a named world's far cache is being built. Programs after ready are heard from the build
  marks' drawn-frame builds while the page says no transition waits and none loads; a shadow pass's is named by the
  object's own material. Unverified in a browser: the count on a real start (the play-start bench reads it).
- 2026-12-15 (builder, 59b.1): the need order is the residency's place of each texture (the centre of the use that
  ranked it, `placeOf`) in a `FocusQueue` round the eye, rings of 16 m; the class is a fourth axis far past any ring,
  so a level over 128² never comes before a tail. A level begun is finished before another is taken (its rows stay in
  order; a slot's levels stay smallest first). The slice is `voxelMaterialUpload`, 6 % of the interval (2 ms at 30 Hz),
  bytes a ms by tier low 2 / medium 3 / high 4 MiB (`VOXEL_POOL_UPLOAD_BYTES_PER_MS`, low's 4 MiB a 30 Hz frame as
  before); unknown interval: the slowest cap's. Unverified in a browser: `writeTexture` of a band's box and the frame
  cost of a band (counted on a counting renderer only).
- 2026-12-15 (builder, 59b.2): `VoxelMapPool.step(renderer, highest)` a frame (before the writes): a grow begins when
  the highest slot held or loading reaches three quarters of the layers (doubled, at most the slots) and copies
  `VOXEL_POOL_GROW_LAYERS_A_FRAME` layers of every level a frame (`copyArrayLayers` with a first layer); a write into a
  layer already copied goes into both arrays; a write into a slot past the old layers is held (`blocked`) with its
  slot's other levels until the swap, and a held tail holds every larger level back (tails first stays strict). Play's
  pool (edges known) makes its array at the textures named for each map (at most the slots) at the first write and
  grows only if a slot ever passes it (records changed in Play), never ahead. Transient bytes are the map pool's
  `bytes` (old + new), so the memory report's `voxelMaterials` row counts them. Unverified in a browser: the copy's GPU
  cost a frame at 2048² and that three rebinds the swapped array on the surfaces without a program change.
- 2026-12-15 (builder, 59c.1): one switch (`MaterialPoolSwitch`, `voxel-material-switch.ts`) holds the drawn pool and at
  most one filling. A capped pool keeps loading whole chains at its own edge (a switch back up draws at once; no plan per
  cap). While a pool fills, the drawn one is held (no load, eviction or write; a texture entering view meanwhile draws its
  mean until the swap) and the fill takes the whole upload slice; "tails in" is every texture the new pool wants at its
  levels of 128² and less (or its file's finest). A shrink begins only for a pool kept from another target (one at its
  own target may pass its estimate by the smallest levels' block padding). A pool with nothing written is made again at
  once. Two asserts in `voxel-material-pool.test.ts` were stale since 59b (bands, grow ahead): fixed. Unverified in a
  browser: the swap's rebind and the frames around it.
- 2026-12-15 (builder, 59c.2): checked on three r187: `LightsNode.customCacheKey` hashes each light's id, castShadow and
  its light node's version (bumped when the light is disposed); the filters read `mapSize` as a uniform;
  `ShadowNode.renderShadow` calls `shadowMap.setSize(mapSize)` every draw and `RenderTarget.setSize` disposes the target
  on a new size (reallocated at the next use). So `setLimits` resizes each sun in place (`CachedShadowNode.resize`: both
  stand-ins, the static size and reach, the underlay's last texel now a uniform) and returns nothing; `reselectLights`
  is gone. The programs key is the level's tier, post, MSAA, AO, contact shadows, reflections, voxel light, occlusion
  culling and upscale stage (a post number change also asks: conservative). The held part is what sits under a
  `HELD_DRAW_KEY` root (voxel views, sky, fog domes): the rule's "voxel surfaces, kit pieces and far draws" plus the sky,
  which must not vanish; everything else shown is hidden (an LOD's level by its LOD) until the background groups are
  done, then all shown at once (the warmer's release). The hold ends when the held groups are built; past
  `PRECOMPILE_STALL_MS` since it began it is given up (its groups go to the background); `QUALITY_HOLD_MS` is the aim
  the diagnostics count against. A whole-scene precompile wanted for the shading in the same change is taken over.
  Unverified in a browser: the hold's length, that the resized maps draw right (static underlay alignment), the hidden
  props' frames, and that the tier's own changes (light volume, surface light) rekey only what the key names.
- 2026-12-15 (builder, 59b.3, rule 8): **rung 3, one class with a level cap.** Counted on the worst scene at high
  (`voxel-texture-units.test.ts`): the near surface binds 14 units with the pool's three arrays (15 with decals), the
  far shade 16, kit pieces none of the arrays. Six arrays: near 17, near + decals 18, far shade 19; four (albedo twice):
  near + decals 16 but the far shade 17. Both rungs pass 16, so the pool keeps one slot class a map and caps the levels
  of sets beyond the near distance (fewer sets resident than two classes would hold; the rest draw their means). Not
  built, for the reviewer: rung 2 would fit if the far shade read one albedo array alone (normal flat, ORM neutral there).
- 2026-12-15 (builder, 59b.3): with one class there is no class move or copy (rule 11 adds no transient bytes); the
  item becomes levels by need. `MaterialLevels` (`voxel-material-levels.ts`) runs `planMipLevels` a map a frame over
  the residency's ranked sets (its new `distanceOf`): `levelBytes` are slot costs (the step from the mean to the
  smallest level is the whole chain, `VoxelMapPool.slotBytes`; finer levels cost nothing in the slot), the budget the
  map's slots × that, `wanted` the file's finest within `VOXEL_POOL_NEAR_METRES` (64), `VOXEL_FAR_LEVELS` (2) coarser
  beyond, full size kept until `VOXEL_LEVEL_HYSTERESIS` (1.5) × the near distance. A load reads its parts down to that
  level and parks with its slot and file (the slot drawn, `loaded`); when the set's level drops below it reads on under
  the same load (`levelRaises`). The plan agrees with the residency on who holds a slot (both rank by distance); a set
  the residency holds and the plan does not reads to its asked level. Ready counts a set settled at its planned level.
  Rule 9: no shader change (three arrays, the samples counted as before). Unverified in a browser: the look of a quarter
  level at 64 m and past it, and the raise's writes on a GPU.
- 2026-12-15 (independent reviewer, 59b.3 rung): **rung 3 does not stand; rung 2 in a changed form**, binding (it misses
  the owner's §7b Q4 and his "hundreds of 4K materials" on the web floor). The far shade's 16 units: three are the pool's
  arrays; reading the quarter albedo array instead of them gives 14.
  50. Two classes for the albedo map only: a quarter-edge `VoxelMapPool` beside the full one; normal and ORM one class.
  51. The quarter class is the base: every texture holding any slot holds a quarter albedo slot; full is a promotion.
  52. Promotion loads the finer levels into a full slot, the table switching at the last band; demotion switches the
      table and frees the slot. No GPU copy, no transient bytes; `levelRaises` becomes the promotion count.
  53. The table gains one add-only block (the quarter albedo layer per side); no format step.
  54. The far shade binds the quarter albedo array only (`fineTexture` defaults to `'albedo'`; the `'full'` mode and its
      URL value removed); roughness from rule 56, normal the brick's; it counts 14 units.
  55. The near surface reads in one branch with explicit gradients (`limitedGrad`): a full-class set within the fade
      reads A, N, O from the full arrays, else one quarter albedo; samples per pixel never rise; 15 units, 16 with decals.
  56. ORM is not neutral (amends rule 8): where ORM is not read, roughness/metalness/AO come from a mean ORM per side in
      the table, read by `voxel-material-means.ts` from the same tail as the albedo mean.
  57. The look follows distance, not pool state: normal strength fades to flat and ORM to its mean between
      `VOXEL_POOL_NEAR_METRES` and × `VOXEL_LEVEL_HYSTERESIS` for every set; a class move changes only albedo sharpness.
  58. One planner: `planMipLevels` candidates carry two steps (mean → quarter: the quarter slot's bytes; quarter → full:
      the full slots' bytes over the three maps); quarter slots capped by the device's array layers, past that means.
  59. Ready counts a set settled at its planned class; tails first unchanged (quarter slots before any full level > 128²).
  60. No unit freed by merging in 59 (the far glows into the colours store is the first candidate later).
  61. Docs in the same commit (levels and pool headers, `voxel-engine.md` §6, a register row "two slot classes for
      albedo, quarter is the base", F3/F4 rows). Tests: units near 15 / near + decals 16 / far 14 with 4, 4, 1 pool
      arrays; WGSL sample counts (full branch = today, quarter branch one albedo read a projection, grad/level samples
      in the branch); 2 GiB, 4096² files, 300 sets → about 25 full, all 300 quarter; promotion/demotion with 0 copies and
      `voxelMaterials` never over budget, table after last band; a metal set's ORM mean in the table; far program holds
      no normal or ORM array.
- 2026-12-15 (builder, rules 50–61): built. `MaterialClasses` (`voxel-material-levels.ts`) replaces `MaterialLevels`
  (`VOXEL_FAR_LEVELS`, the parking and `levelRaises` gone): candidates are the first `VOXEL_POOL_MAX_LAYERS` ranked
  albedos, `levelBytes` [full slots of the three maps, quarter slot, 0]; past the plan, arrays' layers already held are
  kept and the least-needed quarter sets dropped while the two classes' layers pass the budget. Internal calls: a
  class the plan takes away frees its slots in the same update before any load is given one (`update(…, limit,
  release)`), so a load never waits on a slot past its array; each array's ceiling is its class's count, never below
  its highest held slot (`VoxelMapPool.setCeiling`); the full albedo's value is given only when whole (rule 52's
  "last band"), the quarter value sharpens by levels as before; relief displaces only full-class sets (the quarter's
  height is the blend's); the ORM means are three add-only blocks (a side each, A the glow mask); without
  `budgetBytes` the class memory is the slots × (three full + one quarter slot), and slot bytes before a format is known
  count BC7's 4×4 blocks (`slotBytesAt`), so a plan made before a file is read holds after. The neutral arrays are named
  by array so the unit test reads which a program binds. A near albedo is asked three times (quarter, full, mean).
- 2026-12-15 (builder, 59m, rules 21–35): built. `memoryScale` / `memoryBudgetOn` / `memoryBudgetBytes(level, id,
  machine)` in `quality-levels.ts`; the page's `PageMemory` (three-adapter) holds the figures, the player's scale and
  the stop. Internal calls: the shared classes' target is the low floor's own GPU sum × system GiB / 8 (the `gpu` target
  row would give 1.16 at 8 GiB, against "exactly 1"); half the floor `voxelMaterials` is reserved inside the scale for a
  transient array (a quality fill's second pool not counted); "reported" means the `?sysmem`/`?gpumem` URL fields only,
  `navigator.deviceMemory` is a hint a player may raise; `os.totalmem()` rounds down to a power of two, so a "16 GB"
  machine with 15.8 GiB reads as 8; desktop-shell may import the shared leaf (boundary rule in its own commit);
  Electron 45.7 (Chromium 156) `getGPUInfo` carries no dedicated-memory field (gpu_info.cc's GPUDevice), so the shell
  sends `sysmem` only; a refused first array stays, only a refused grow is dropped, a grow swaps only once its
  allocation is confirmed, and the class plan's layers are capped at the refused array's; the editor's Scene view
  streamer has the machine's budget, no project bound (as before). Open for the reviewer: `farGpu` is read in the sim
  worker, which rule 30 gives nothing, so Play and the editor keep it at the floor and the memory report shows it so
  (rule 22 scales it in the table only).
- 2026-12-15 (independent reviewer, 59m follow-up): binding.
  62. farGpu does not stay at the floor: rule 30 amended — the sim worker gets no machine figure, but it gets the page's
      scaled `farGpu` bytes (a budget `ctx.stats` may already show).
  63. Channel: the page's frame stats that carry the quality id (`runtime.ts` → `VoxelWorlds.setQuality`), the bytes
      beside the id (else one `voxels.*` scalar); `resolveVoxelWorld` takes them optionally (absent = floor); the
      `farGpu` special case in `page-memory.ts` goes. Test: 2× bytes → 2× `far.gpuBudgetBytes` and more nodes admitted;
      absent → floor; a stop → floor; no `MachineMemory` in runtime or the sim protocol.
  64. The shell buckets `sysmem = 2^floor(log2(GiB × SYSTEM_MEMORY_MARGIN))`, margin 1.25 (7.6–7.8 → 8, 15.8 → 16,
      13.9 → 16, 31.3 → 32, 12 → 8, 24 → 16); the page's re-bucket and `gpumem` stay strict round-down. Shell Node
      test over the table; shared 7.7 GiB → scale exactly 1.
  65. Discrete with no `gpuGiB`: assumed dedicated = max(`DISCRETE_ASSUMED_GIB`, `systemGiB` / 8), then three quarters
      (an eighth: a Windows overshoot spills to shared memory without an out-of-memory error).
  66. Rule 27 amended: "reported" is per figure; a discrete class with no `gpumem` lets the player's "texture memory"
      raise the scale up to `MEMORY_SCALE_MAX` (help text: only on a card with the memory); lowering always allowed.
  67. No other figure adopted (`GPUAdapterInfo.memoryHeaps` sits behind developer features: refused, noted in §10).
      Expected at high: 5090 + 64 GB → 1.40, + 128 GB → 2.90, player max → 4; 16 GB laptop and 32 GB discrete → 1.
      Matrix test adds discrete-without-gpuGiB at 16/32/64/128 (1/1/1.40/2.90, monotonic); rule 33's sum check only
      where scale > 1. Register 2026-12-15 row extended; `voxel-engine.md` §4 same commit; fix the `MEMORY_SCALE_MAX`
      comment ("a 24 GB card reaches it" is false).
- 2026-12-15 (builder, 59m follow-up, rules 62–67): built. The page's stats report carries `farGpuBudgetBytes` beside
  `quality` (adapter `farGpuBudgetBytes()`, the `farGpu` row on the page's machine); a worker gets it through
  `engineStatsReportOf`, scripts' `ctx.stats` never; `EngineStatsHolder.farGpuBytes()` → `VoxelWorlds.setQuality(id,
  bytes)` → `VoxelWorldHost.setQuality(level, bytes)` → `resolveVoxelWorld(c, level, farGpuBytes?)`; runtime no longer
  re-exports `MachineMemory`/`memoryScale`/`memoryBudgetOn`. `MachineMemory.reported` became `systemReported`
  (`playerMayRaise`: discrete reads `gpuGiB`, others `systemReported`). Expected scales match the code: high
  1/1/1.4019/2.9049 (16/32/64/128). The editor's Scene view runs no far field, so it takes no bytes. Found: D1551
  (`programs` dropped on the way to a worker).
- 2026-12-15 (builder, D1551): `engineStatsReportOf` keeps a valid `lighting.programs` beside the far bytes (no new
  message); `EngineStatsHolder` reads it as on the page; `engineStatsOf` (scripts' `ctx.stats`) still drops it.
- 2026-12-15 (builder, 59e.0): the measure is a bench capture (`play-start --render-cpu N`, `tools/voxel-bench/render-cpu.ts`):
  once the play settles, the page's renderer is wrapped on its instance (own properties, removed after) for N drawn
  frames; each `_renderScene` call is a pass (scene or quad → its target, camera), credited with its own ms (nested
  passes and computes taken out), the objects `project` walked (and those hidden), the items listed, the render objects
  drawn by kind (object type + material; indirect = GPU-culled), their refresh (none/shared/full), node updates
  (`nodeFrame.updateNode`), uniform bindings written (`backend.updateBinding`) and device buffer writes. The engine's
  one addition: the voxel play hook's `renderer()` (the page's renderer for a bench); no private three member is named
  in `packages/`. The wrappers cost little in the last high run (two-pass renders 11.8 ms plain, 12.1 ms wrapped), more
  in an earlier one; times in the table are the profiler's spans in the 5 s before the capture (no wrappers), counts the
  capture's.
- 2026-12-15 (builder, 59e.1, rule 19): **none of the three parts built**, by the shares. The page's render CPU at the
  settle is the main scene pass's two renders (two-pass occlusion): 7.2 ms of a 21.6 ms page frame at low, 11.8 of 29.8
  at high. Its own ms go to the draws (about 72 % of the pass at high, kinds summed) and the walk, list and sort (the
  rest). **(1) bundles**: the share is there (at high 799 of 820 listed draws are GPU-culled indirect draws: stored
  copies through the culled-instance table and chunks culled whole), but a bundle cannot serve the two-pass frame as
  three r187 makes it: both renders share one render context (same target, camera and depth), so one `BundleGroup`
  gives one bundle replayed in both, while which draws each render draws is chosen per render by the render-object
  function (occluders first, the rest second) and an instanced occluder draws in both with its own list (`list`/`mode`
  per-object uniforms refreshed per render). Built as asked it would draw the first render's set twice. Doing it right
  needs a pass-aware split (per-render bundle groups shown in their render only, the occluders' two lists kept apart),
  checked in pictures on a real GPU: more than 59e.1's size; noted for after (roadmap) with these shares.
  **(2) static uniforms**: the draws refreshed in full each frame are node materials (three's observer returns full for
  any material holding a node, whatever `object.static` says): voxel surfaces (227 a frame at high), kit pieces and
  basic node materials. Their per-object values change with the camera (camera-relative placement, the relief focus),
  so skipping them is wrong while the camera moves; the static draws (models, copies: 535 a frame) already skip their
  refresh (three's `none`). Nothing left to build without a rule that could draw stale places. **(3) walk cut**: the
  hidden objects the walk meets (654 of 3,572 at high, 228 of 1,470 at low, two renders) return at their first line;
  keeping them out of the walked groups saves a few hundredths of a millisecond. Seen beside it, not built: the dynamic
  shadow map walks 1,786 objects and lists 384 to draw 37 (its render-object function refuses the static casters after
  three listed them; 1.3 ms at high).

## Progress

| Item | State |
|---|---|
| 59.0 | done — three.js 0.187.0 current; 30 s verdict: not the ready timeout (TOP had no ready wait then); demo's timeout names "the far field" while its cache rebuilds (D1550, for the lead); before reading, longest jobs and the 59c.0 quality trace in Results; bench `--folder`/`--pin-quality`/`--switch` |
| D1550 | fixed — a far cache being built (202 `far_cache_building`: source `building()`) holds no ready (`FarField.holdsReady`; also a refused index, far off, an empty index); one `voxel_far_cache_building` Problem a build; far asked only until first ready; `building` in far metrics/host stats; runtime + HTTP tests, 5fb4b91aa |
| 59a.1–59a.3 | done — a.1 longest `workerUs` per kind/lane/level, `workerStartUs`; a.2 `voxelWorkerCount` (threads − 3, 1…12), `voxel_workers`, one page budget, editor yields to Play (rules 43–48), 3ad3860d0; a.3 level-0 streaming derives over `JOB_COST_UNITS` cut into the fewest section jobs, swapped whole, b80630e28; mip/node/cover/seam not cut (log) |
| 59d.1–59d.2 | done — d.1 07482a1e3: scene's draws warmed at load (world surfaces all passes, one kit piece a program key, far, models, cover, copies), compiled in groups of `WARM_GROUP_DRAWS` (16), a frame between; d.2 3602480f6: ready waits for no program wanted or building (timeout names `programs`; far's not while building), `programsAfterReady` by material and pass; browser unverified |
| 59c.0–59c.2 | done — c.0 in 59.0; c.1 8a05cf3f5: pool kept across levels (smaller slots capped, larger filled beside and swapped at tails, shrink in background, `transientBytes`); c.2: suns' shadow maps resized in place (ids kept), precompile only on `qualityProgramsKey`, world/sky held (`QUALITY_HOLD_MS`), rest hidden and built a group a frame, 352489e8f; browser-unverified |
| 59b.1–59b.3 | done — b.1 278522d71: write queue, row bands; b.2 f85dc45c9: grow ahead, 8 layers a frame; b.3 (rules 50–61): two albedo classes, quarter the base, full a promotion; far shade quarter albedo only (14 units, near 15/16); ORM means; normal/ORM fade 64–96 m. Browser-unverified: the fade band, metals at distance, WGSL on a real GPU |
| 59m | done — four rows scale with the reported memory (×1–4, shared 8 GiB = 1); far GPU too, its bytes beside the quality id to the worker; shell `sysmem` with a 1.25 margin; discrete without `gpumem` = max(4, sys/8) GiB, high 64/128 GB → 1.40/2.90, player may raise; de08f792e, rules 62–67 63ff7589a. Unverified: a real GPU OOM, error scopes, loss flag, the owner's 5090 |
| 59e.0–59e.1 | done — e.0 76abd3ed8: `play-start --render-cpu`, settled demo: two-pass renders 7.2/11.8 ms of 21.6/29.8 (low/high), 650/837 draws (94/95 % GPU-culled), 6.9k/10.2k node updates; e.1 by rule 19 none built: bundles break the two-pass frame (one context, per-render sets), full refreshes are camera-relative node materials, hidden walk tiny; worker-rendering research §10 (6–8 days) |
| 59.9 | done — docs: voxel-engine.md §4 (ready waits for shaders, far cache building releases it; workers, yield, section cut) and §6 (row 7 slices, the material pool line); manual: budgets follow the machine, workers, quality change, quarter-size far materials, `textureMemory`; register rows checked; after reading in Results; D1552 fixed, D1553 partly (holds give up at 3 s on this host) |

## Results

### 59.0 before (demo, this host, a baseline only)

Editor Play on staging, `echo-watershed-survey`, WebGPU on the Iris Xe, 1280×720 at the display cap (vsync), one cold
play each (the editor's own view settled first), far cache current. Times are ms from the Play press. "Frame own ms" is
the page's profiled own time a frame over the start (press to the near/far counts still 3 s). Shared host (load 5–35).

| | low (project's level) | high (pinned in the page) |
|---|---|---|
| Play answered / first frame | 2,424 / 13,524 | 2,826 / 6,475 |
| precompile at the start | 10,868–12,473 (1.6 s) | 5,659–6,197 (0.5 s) |
| first chunk / textured / first far | 11,796 / 10,027 / 16,824 | 6,129 / 5,630 / 11,632 |
| counts still (near/far/waiting) | 45,302 (100/537/0) | 84,157 (663/1,809/0) |
| ready | before 30 s (no `scene_ready_timeout`); exact time not exposed | same |
| page frames / own ms a frame (mean) | 334 / 104 | 692 / 64 |
| frames over 100 / 250 ms; worst | 138 / 13; 1,149 (two-pass renders 792) | 67 / 8; 2,741 (unattributed) |
| animation-frame gaps over 100 / 250 ms; worst | 161 / 18; 1,087 | 224 / 25; 12,774 at the settle |
| first 30 frames' draw submit (sum / worst) | 1,591 / 897 | 158 / 59 |
| watchdog stalls | 0 | 5 (last: slow 2.4 s, "voxel light volume") |
| voxel workers / jobs done / queue-full refusals | 4 / 3,354 / 16 (queue at 256) | 4 / 13,290 / 40 (queue at 256) |
| job run ms p50 / p95 (send to answer) | 8.4 / 259 | 3.4 / 136 |

Longest worker job by kind / lane / level (59a.1; ms, jobs of that key):
- low: derive/near/0 245 (718); mip/mip/1 224 (260); derive/mip/1 200 (145); derive/edit/0 123 (102);
  voxel-cover/mip/0 100 (18); mip/mip/2 87 (34).
- high: derive/near/0 152 (1,064); voxel-cover/mip/0 119 (282); seam/near/1 81 (744); derive/mip/1 76 (997);
  derive/far/0 76 (2,178); mip/mip/1 76 (1,063).
- In the same play after the switches: voxel-cover/mip/0 756 ms; derive/far/0 329 ms. Every listed kind is far over a
  33 ms frame: level-0 derives, level-1 mips and derives, and the cover job (59a.3's cut and rule 7 must cover the cover
  and mip kinds, not only load-time derives).

### 59c.0 quality trace (demo, low → high → low in one play)

| | low → high | high → low |
|---|---|---|
| control accepted after | 9.2 s (the page busy streaming) | 0.4 s |
| counts still again | 11.8 s | 36.4 s |
| frames drawn / profiled | 8 / 8 | 20 / 169 |
| longest stretch with no drawn frame | 5.5 s | 9.9 s |
| programs built in the draw ("two-pass first render") | 4,205 ms + 2,082 ms frames | one 8,505 ms frame |
| precompile | none ran | ran, held ~20 s, gave up (`gaveUp` +1, `failed` +1) |
| voxel material arrays | disposed (0 B 10 s after) | disposed, 0 → 64 → 107 → 128 MiB in ~14 s |
| static shadow map | 139 ms | 448 ms (one 403 ms frame) |
| voxel re-derives ("voxel draws made") | small | 2,310 ms over the switch, queue at 252 |
| light volume, surface light, sun | surface light 29 ms, sun march 15 ms, light volume < 8 ms | sun march 113 ms, sun tiles 112 ms, sun copy 24 ms, light volume < 24 ms |

### 59e.0 render CPU (demo settled, this host, a baseline only)

Editor Play on staging, `echo-watershed-survey`, WebGPU on the Iris Xe, 1280×720 at the display cap, each level pinned
in the page, read once the near/far counts were still (+5 s); host load 2–8. Times: the profiler's page spans (ms a
profiled frame, mean) over 5 s without the counting wrappers. Counts: a drawn frame's mean over 150 drawn frames.
Files `~/.cache/thirdlight-voxel-bench/play-start/demo-{low,high}-render-cpu.json`.

| | low (853×480 → TAAU 720p) | high (1280×720) |
|---|---|---|
| page frame (profiled own ms) | 21.6 | 29.8 |
| two-pass first / second render | 4.50 / 2.68 | 6.09 / 5.71 |
| dynamic shadow map / LOD and culling / draw submit / pyramid | 1.08 / 2.19 / 0.52 / 0.45 | 1.30 / 1.26 / 0.55 / 0.30 |
| passes a frame (renders + computes) | 10.8 (main 2, shadow 1, far-brick visibility 1, post quads, PMREM, 3.3 computes) | 13.2 (main 2, shadow 1, far visibility 1, post and reflection quads, 5.2 computes) |
| main pass: walked (hidden) / listed / drawn | 1,470 (228) / 716 / 650 | 3,572 (654) / 1,012 / 837 |
| main pass: drawn indirect (GPU-culled), of the kinds listed | 613 of 634 | 799 of 820 |
| main pass: refresh none / shared / full | 463 / 16 / 171 | 535 / 18 / 284 |
| main pass: node updates / uniform bindings written / device buffer writes | 6,860 / 50 / 73 | 10,178 / 1 / 4.7 |
| dynamic shadow: walked / listed / drawn | 735 / 371 / 37 | 1,786 / 384 / 37 |
| whole frame: node updates / uniform bindings / buffer writes (in passes + outside) | 7,565 / 57 / 82 + 0 | 11,206 / 6 / 13 + 27 |
| costliest draw kinds (main pass, wrapped ms) | voxel surfaces 64 draws 1.6 ms; bark, bedrock, cards (copies, refresh none) | voxel surfaces 227 draws 4.0 ms (all full refresh); copies |

Read: the main pass's two renders are 33 % (low) and 40 % (high) of the page frame; inside them the draws take about
three quarters (12–14 µs a draw, wrapped) and the walk, list and sort the rest. Node updates (about 36 a fully
refreshed draw) come from the node-material draws; uniform bindings actually written are few (three writes only what
changed). Not on target hardware; the owner's 5090 profile (7.4 ms CPU at 117 fps) is not compared here.

### 59.9 after (demo, this host, a baseline only)

Same bench and flags as 59.0 (`play-start --folder` the demo in place, one play, 1280×720 at the display cap; low at the
project's level with `--switch high,low`, high `--pin-quality`), branch head `dd90ac80e` (59a–59m built, D1552 and
D1553's fixes), host load 6–12 (59.0's was 5–35). Files
`~/.cache/thirdlight-voxel-bench/play-start/demo-{low-switch,high}-after.json`. The first after-run (head `fc1b3f21c`,
files `demo-{low-switch,high}-after-1.json`) logged WebGPU validation errors in the switch (two render pipelines
failed, invalid command buffers submitted: D1552) and froze 11.4 s on the way up (D1553); this run logged none (page
messages: four `CopyExternalImageToTexture` warnings in the editor, as before).

| | low before → after | high before → after |
|---|---|---|
| Play answered / first frame | 2,424 / 13,524 → 1,457 / 9,120 | 2,826 / 6,475 → 2,109 / 7,487 |
| precompile at the start | 1.6 s → 0.2 s | 0.5 s → 0.43 s |
| first chunk / textured / first far | 11,796 / 10,027 / 16,824 → 6,248 / 5,244 / 12,058 | 6,129 / 5,630 / 11,632 → 5,075 / 4,674 / 11,407 |
| counts still (near/far/waiting) | 45,302 (100/537/0) → 16,791 (99/537/0) | 84,157 (663/1,809/0) → 45,736 (393/1,809/0) |
| page frames / own ms a frame (mean) | 334 / 104 → 196 / 61 | 692 / 64 → 604 / 49 |
| frames over 100 / 250 ms; worst | 138 / 13; 1,149 → 34 / 4; 308 | 67 / 8; 2,741 → 49 / 6; 819 |
| animation-frame gaps over 100 / 250 ms; worst | 161 / 18; 1,087 → 35 / 5; 413 | 224 / 25; 12,774 → 100 / 15; 2,033 |
| first 30 frames' draw submit (sum / worst) | 1,591 / 897 → 115 / 15 | 158 / 59 → 1,075 / 768 |
| watchdog stalls | 0 → 0 | 5 → 0 |
| voxel workers / jobs done / queue-full refusals | 4 / 3,354 / 16 → 12 / 4,134 / 0 | 4 / 13,290 / 40 → 12 / 11,617 / 82 |
| most jobs in flight (1 s samples) | 4 → 12 | 4 → 12 |
| job run ms p50 / p95 | 8.4 / 259 → 9.6 / 210 | 3.4 / 136 → 7.4 / 303 |
| `cutDerives` / `cutJobs` | — → 342 / 1,015 | — → 636 / 1,930 |
| `programsAfterReady` | — → 0 | — → 0 (first after-run: 122) |
| material pool at the settle (per world view) | — → 224 slots at 2048², 131 MiB, quarter 8 / full 8, 378 bands, 23 grow steps, 8 promotions, 0 demotions, 0 remakes, ready | — → 67 slots at 4096², 523 MiB, quarter 8 / full 8, 525 bands, 32 grow steps, 8 / 0, 0 remakes, ready |

The ready time is still not exposed to a bench (only "no `scene_ready_timeout`"), as in 59.0.

| quality switch | low → high (before → after) | high → low (before → after) |
|---|---|---|
| control accepted after | 9.2 s → 1.6 s | 0.4 s → 0.3 s |
| counts still again | 11.8 s → 24.7 s | 36.4 s → 10.1 s |
| frames drawn / profiled | 8 / 8 → 116 / 327 | 20 / 169 → 62 / 141 |
| longest stretch with no drawn frame | 5.5 s → 4.9 s (one animation-frame gap of 4.7 s at ~6.4 s, outside any profiled frame; first after-run 11.4 s) | 9.9 s → 3.2 s (the hold) |
| quality hold (`qualityHolds`, `qualityHoldMs`) | — → 1, 3,029 ms (over `QUALITY_HOLD_MS` 500; given up) | — → 1, 3,028 ms (over; given up) |
| precompile runs / groups (in the switch) | 10 runs → 85 runs, 83 groups, `background` 3 | → 12 runs, 7 groups, `background` 6 |
| heaviest frames | draw submit 582, two-pass first render 615 and 475 → two-pass first render 756 and 257 (frames of 1,123 and 409 ms); 787 ms frame (voxel draws made 8 ms) | LOD and culling 946, two-pass pyramid and lists 1,210, two-pass first render 783 → two-pass first render 565 and 707 |
| programs after ready (cumulative) | 2 → 29 (first after-run 156) | → 86 (first after-run 233) |
| voxel material arrays | disposed (0 B) → bound throughout: 685 → 548 MB (2048² → 4096² slots swapped at ~17 s, remakes 0) | disposed, refilled in ~14 s → bound throughout at 548 MB (remakes 0) |
| page errors | none → none (first after-run: WebGPU validation errors, D1552) | none |

Read: no pipeline errors, and no programs built after ready at either start (122 at high in the first after-run). The
two causes found (D1552, D1553): a post stack rebuilt inside a frame drawn through a background precompile left the
renderer bound to the old scene pass target, and the post stack was rebuilt off and on whenever no frame drew for 2 s
(a hold, a long frame: the pyramid path's ask expired), each rebuild building every program of the scene again under
the scene pass's new outputs. The holds still last 3 s both ways (each world group's programs take seconds to build
here at load 6–12; a diagnostic run at a lower load held 2.2 s on the way up, not given up), and the way up still has
one 4.7 s animation-frame gap outside the profiled frames (cause not traced). A diagnostic run's high start counted 9
programs after ready (shadow passes of trees, the post stack's own after the underwater stage came in), this one 0.

## 10. Left out, noted for later

- **Rendering from a worker** (`OffscreenCanvas`, three and the adapter in a worker): researched in 59e.1 (below), built
  only on the owner's word.
- **Caching three's node builds** (generated WGSL) between sessions: three has no public hook for it.
- **Draw preparation (culling, LOD, instance lists) in workers** beyond what the GPU-culled instance table already does.
- **Virtual texturing or sparse residency**: declined by the register (2026-12-05).
- **A reported GPU memory figure on the desktop** (`GPUAdapterInfo.memoryHeaps`): behind WebGPU developer features; refused for 59 (rule 67).

### Rendering from a worker (research, 59e.1; §7b Q5: not built)

- **What would move.** The scene adapter (`three-adapter`: three, the renderer, the voxel draws, texture and material
  streaming, the cached shadows, the profiler's render spans) and the page's draw loop into a dedicated worker that owns
  an `OffscreenCanvas` (`canvas.transferControlToOffscreen()`); three's `WebGPURenderer` takes an `OffscreenCanvas`
  and WebGPU is exposed in dedicated workers (Chromium, Electron). The simulation worker's batches and transforms would
  go to the render worker on a `MessageChannel` (or the shared transform buffer where the page is cross-origin
  isolated) instead of the page; the KTX2 transcoder and mesh workers stay workers (nested workers or ports).
- **What stays on the page.** The DOM: UI documents and overlays (`ui-slice-canvas.ts` draws to its own canvas), input
  events (keyboard, pointer, gamepad, pointer lock: forwarded each frame as the sim's input is now), audio (an
  `AudioContext` lives on the page; listener and emitter places would come from the render worker's camera each frame),
  resize and device-pixel ratio, fullscreen. Everything the page reads from the adapter synchronously becomes a message:
  `worldToScreen` for overlays, picking rays, screenshots (`tl_screenshot`, the export's capture), diagnostics, the
  test hooks a bench uses.
- **What the split allows.** The runtime never imports the editor (boundary rule), so Play and exports could move
  first: their page is `game-host` (`game-page.ts` holds both the adapter and the UI/audio/input today; the adapter is
  made in one place, `createSceneAdapter`). The editor's Scene view stays on the page: its gizmos, selection outline,
  brushes and hover read the scene synchronously (47 editor files import the adapter) and would need a remote scene
  model; it is the editor, not what a player runs.
- **What it would gain and not.** The page thread would keep input, UI and audio smooth while a frame renders; the
  frame's own CPU (the 7–12 ms of two-pass renders above) does not shrink, it moves. Frames are still one thread's work
  each: the render worker's frame time bounds the frame rate as the page's does now. Long tasks in the page (UI layout,
  GC of UI) would stop stalling frames, and frames would stop stalling input.
- **Size.** About 6–8 days at this phase's pace: 1 the render worker and its start (canvas transfer, renderer start,
  resize, device loss), 2–3 the page↔worker ports (input, UI projection, audio places, screenshots, diagnostics, the
  play hooks benches use) and a page fallback when `OffscreenCanvas`/WebGPU-in-worker is missing, 1 the sim worker to
  render worker channel, 1–2 the tests (a real worker rendering to an `OffscreenCanvas` cannot run in Node: the boot
  check and pictures carry it), 1 the export path and Electron. The editor's Scene view is not in this size.
