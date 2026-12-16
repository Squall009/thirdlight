# Plan — phase 60: instance sets loaded by tile

**Status: APPROVED 2026-12-16 (independent reviewer, approve with changes: §7b, binding; the owner approved building it through, register 2026-12-16).** Written from a read of `phase-60` at `766341a93` (fix batch 8 merged and deployed). TOP
Reborn's W20, second half (W20-B); the reviewer's rules T11 and T12 and the W20-B answers in
`docs/briefs/gap-triage-2026-12-16.md` are binding. Lean run rules (owner 2026-12-10): one `tools/gate.sh check`
before the merge; no close review, acceptance page, pictures or perf rounds. After it the work holds for the owner
before 61.

## 1. Where this comes from

TOP builds its 4 × 4 km map as one scene: about 5,600 instance sets, one a model a 256 m tile
(`top-reborn-client/docs/engine-gap.md` W20; `tools/build/garner.mjs:202`, each set a child of a plain group, made by
`createEntities`). Today every set's model and buffer load with the scene and stay. Fix batch 8 (8.3, W20-A) made a
set cost a frame only when some pass needs it (35.1 → 5.4 ms on the 300-set bench); what is left is residency: the
models and buffers of far sets, and the walk over their hidden draws (`docs/perf-recommendations.md` row 60). Past a
set's draw distance the game's choice stands (register 2026-12-16): stamped into the voxels, impostors held as far as
they draw, or nothing. TOP's acceptance: model assets resident only for sets in reach; a 2 km walk with no frame over
its interval plus 10 ms while sets load and leave.

Expected size: about 3 days (§5).

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| A set attaches when its model and buffer are both ready; built as a copy set under its entity's holder | `three-adapter/src/models.ts:1023-1045` | Hold and release are already two calls: attach / `disposeInstanceSet` |
| Every set's model is held and its buffer read at the realization's start and at `addEntities`; the buffers kept while any set or hold names them | `models.ts:1296-1306`, `:1441-1455`, `:1212-1232` | Residency changes *when* these run, not how |
| The start's model holds gate `settled()`; the present is held until it settles | `models.ts:750`, `:927-931`; `adapter-models.ts:98-100`; `adapter-frame.ts:326` | A tiled set must stay out of this gate ("sets never hold ready") |
| A scene prepared ahead holds every set's model and buffer | `scene-preparation.ts:55-57` | Tiled sets left out there too |
| A set's end: its scene's one voxel world's band by size (`objectDrawEndBand`), asked each cull; the whole-set test uses the band's max | `adapter.ts:92-98`, `:238`; `stamped-draw-cut.ts:224`; `copies-gpu.ts:340`, `:925-937`; `project-model/src/voxel-draw.ts:135-146` | The hold distance reuses this; a scene with no one world has no end (null) |
| The model's size is known only once loaded (`copies-gpu.ts` from its meshes); the import box (`metrics.bounds`) is in the asset record but not in the rows the page reads | `copies-gpu.ts:461-472`; `project-model/src/types-v2.ts:346`; `models.ts:98-122` | Before a model loads, a set's end is the band's max (§3, R2) |
| The plant tiles: `PLANT_TILE_M` 256, read-ahead `PLANT_TILE_MARGIN_M` 32, held to reach + 2 × margin, stale answers dropped by sequence; keyed by world with one reach a world, payload `ShippedPlant` | `voxel/src/plant-tiles.ts:23`, `:26`, `:90-104`, `:142` | The grid and the hold rule are general; the reader's key, reach and payload are plant-shaped (60.1) |
| `InstancesComponent`: no box; validator keys, canonicalizer field by field, command field order | `project-model/src/types-v3.ts:56-87`; `scene-v3.ts:291`, `:1517-1535`; `commands/src/v3.ts:49` | `bounds` is added in all three (T12) |
| Every command result whose set has a new buffer or count is checked against the stored blob at commit (setComponent, createEntity/-ies, paintInstances, undo, redo) | `workspace/src/command-v4.ts:318-327`; stroke `:228-240`; paint follows `:242-247` | The one place the backend reads every buffer a command writes |
| Buffers are published by digest; exports ship each as `content/sha256/<digest>`, read on demand through the closure's verified read | `backend/src/content.ts:1232`; `game-host/src/scene-catalog.ts:104-111`; `game-page.ts:410` | No export or protocol change: a buffer is already fetched when asked |
| Memory budgets: `sceneObjects` is a scene document's bytes (32 MiB), not what is drawn; no reader counts sets | `shared/src/resident-bytes.ts:15`; `project-model/src/quality-levels.ts:799`, `:951` | Sets need a budget id of their own (R5) |
| A model shown later is warmed with the present held; a hidden warm (draws hidden until built, frames presenting) exists | `program-warmer.ts:156`; `quality-programs.ts:88` | An arriving set is warmed hidden, never holding the present |

## 3. The design (foundations: §6 row 6 the culled-instance table, row 7 budget table and profiler; the plant tiles)

- **What is tiled.** A set is tiled when it has `bounds`, its scene has an end for it (`instanceEnd` non-null), and
  neither it nor an ancestor moves by itself (R3). Every other set loads whole, as today, and keeps today's gates.
- **Its tiles.** The set's local box through its holder's world matrix gives a ground rectangle; its tiles are the
  `PLANT_TILE_M` squares that rectangle covers. A tile index (tile key → sets) is built at `addEntities` and updated
  at a focus for a set whose holder's world matrix changed (a 16-float compare). This is the culler bucket 8.3 left
  to 60: a set not held has no draws, so the culler and three's walk never meet it.
- **Held while** its nearest tile is within its end plus `PLANT_TILE_MARGIN_M` (32 m); let go past its end plus twice
  that (the plant reader's rule, one definition after 60.1). **Its end** = `objectDrawEndM` of its model's size times
  `bounds.scale` on its world's band; before the model's size is known on the page, the band's max (R2). No project
  radius, no per-set reach.
- **Focus** once a frame from the view camera's eye; only tiles within the largest end plus twice the margin are
  visited, plus the held sets (for release). Holding = today's `holdAsset` + `ensureBuffer`, attach when both are in;
  release = `disposeInstanceSet`, the entity's model holder released, the buffer dropped when nothing names it. An
  answer for a set let go meanwhile is dropped (today's `bufferInUse` rule).
- **Never holds ready.** Tiled sets are outside the start gate (`initial`) and `prepareScene`; ready and the ground
  never wait on them. An arriving set's draws are warmed hidden (`hiddenWarmDraw`), drawn once built.
- **Counted.** `residentBytes` reader under a new `instanceSets` budget (R5): held buffers' bytes plus the built sets'
  copy rows; diagnostics `renderer.lod.instances.sets` = `{total, tiled, held, whole, late}` (`late`: a set attached
  while already inside its end, the pop counter).
- **Editor and Play alike** (one realization); the editor's camera is the focus. Copy editing already reads a buffer
  over HTTP when the page has none (`useSceneEditing.ts:176`).

## 4. Format additions (add-only)

| # | What | Where | Version step |
|---|---|---|---|
| F1 | `instances.bounds = {min:[x,y,z], max:[x,y,z], scale}`: the box of the copies' positions in the set's frame and the largest scale component of any copy; written by the backend wherever a command writes the set (new buffer or count, or bounds absent), equal to the buffer's | `types-v3.ts`, `scene-v3.ts` validator and canonicalizer (field by field), `commands/v3.ts` field order, `command-v4.ts` | none: absent = loads whole |
| F2 | `instanceSets` memory budget id (a reading, never a cap) | `shared/resident-bytes.ts`, `quality-levels.ts` table | none: constants |
| F3 | Diagnostics `instances.sets` | adapter diagnostics, `tl_diagnostics` | none |

No change to buffers, exports, the manifest, the closure or the scan: buffers are already separate digest files read
on demand.

## 5. Items (the contract)

Unit tests in Node at the boundary each item changes; counts, never time.

| Item | Builds | Proven by | Days |
|---|---|---|---|
| 60.0 | **Opening.** three.js check (npm's latest is the pinned 0.187.0: nothing to assess); `df -h /`; D1600–D1649 reserved for `phase-60`; the "before": `run.mjs instance-sets` then `play-start --project bench-instance-sets --world ground --render-cpu 60` at low, fixed view and a flight of the scene camera across the 8 × 8 tiles at 150 m/s (`flight-camera.ts`'s line; the bench gains `--fly` if needed): frame, walked objects, assets and buffers resident. | Results | 0.25 |
| 60.1 | The tile grid's hold rule generalised in its own commit: `tileHeld(tiles, x, z, reach, wasHeld)` beside `PLANT_TILE_M` in `plant-tiles.ts`, the plant reader rewritten on it; nothing copied. | unit: the plant reader's tests unchanged and green; the rule's own: read at reach + 32, kept to reach + 64, let go past | 0.25 |
| 60.2 | F1 in the model: type, validator, canonicalizer field by field, field order; the Inspector shows none of it. | unit: canonicalizer round trip keeps `bounds` byte for byte; a set without it round-trips unchanged; a bad box (min > max, NaN, scale ≤ 0) refused | 0.25 |
| 60.3 | The backend writes F1 in `command-v4.ts` from the buffer it already reads, for every set a command writes; a client's own `bounds` replaced (R4). | over HTTP against a real backend: `createEntities` of 3 sets, `setComponent` with a new buffer, `paintInstances`, `setComponent castShadow` on a set without bounds: each stored `bounds` equals the box computed from the stored buffer; undo restores the old bounds with the old buffer | 0.5 |
| 60.4 | Residency in three-adapter (`instance-set-residency.ts`, models.ts calling it): tile index, focus, hold/release, end by size or band max, moving chain whole, out of the start gate and `prepareScene`, hidden warm on arrival. | unit, a real project on disk (made through the backend: 300 sets over 2 km, 30 models, buffers and GLBs read from the project folder): camera walked along the tiles: held sets, held models and buffers follow the tiles (exact sets per step from the rule), counts rise and fall, `settled()` resolves with 0 sets loaded; a set under a `mover` loads whole; old data without bounds loads and draws every set; a set let go while its buffer loads is not attached | 1 |
| 60.5 | F2 and F3: the `instanceSets` reader, `sets` diagnostics with `late`. | unit: in 60.4's walk `residentBytes.read().instanceSets` equals held buffers' bytes plus rows, rising and falling with the held count; 0 after the scene unloads | 0.25 |
| 60.6 | Docs: `voxel-engine.md` §6 (row 6, the plant tiles' rule shared), the manual's instance set page (bounds, what loads whole), the register's defaults (§7), the "after" reading (60.0's runs again). | the docs check; Results | 0.25 |
| — | One `tools/gate.sh check` before the merge. | gate | 0.25 |

## 6. Risks

- **Pop at speed.** 32 m read-ahead is 0.2 s at 150 m/s; a buffer read plus a model parse can take longer, so a set
  may appear inside its end. Counted (`late`), not hidden; the reviewer fixed the margin.
- **Empty holders.** A let-go set leaves its entity's holder in the scene graph; three still walks about 5,600 empty
  groups a pass. Measured in the "after"; if it shows, holders of let-go sets leave the graph (noted, not built).
- **Band max before size.** Until a model has loaded once on the page, its sets are held to the band's end, so a first
  walk holds more than later ones.
- **Editor tools** that assume every set is attached (picking, a copy brush on a far set) find none past its reach;
  such a set is not drawn there either.

## 7. Questions for the reviewer (format and protocol only)

- **R1 — the box.** (a) copy positions' box plus the largest copy scale (`scale`) — default; (b) positions only (the
  end then by model size at scale 1); (c) the box grown by the model's import box (ties the scene to a model version).
- **R2 — a set's end before its model is known.** (a) the band's max until the model loads once on the page, its size
  kept by asset after — default, no format change; (b) the model rows carry the import box (`metrics.bounds`) to the
  page, add-only, older imports falling back to (a).
- **R3 — "a moving parent".** The set or an ancestor carries (a) `mover`, `patrol`, `controller`, `socketAttach`,
  `netTransform` or a non-static collider body — default, a script's moves caught by the matrix compare at the next
  focus; (b) anything not `static`; (c) any `behavior` too.
- **R4 — a client's `bounds`.** (a) replaced by the backend's, a value identical to the stored one a `no_change` —
  default; (b) refused (`field_unexpected`).
- **R5 — where sets' bytes count.** (a) a new `instanceSets` budget id (a reading, sized from 60.0) — default;
  (b) under `textures`/none, models' bytes only through the asset count.

### 7b. The independent reviewer's verdict (2026-12-16): approve with changes (binding; wins over §3–§5)

- P1 (R1 a): `bounds` = the copies' position box + `scale` (largest absolute scale component); count 0 or any
  non-finite float → no `bounds`, loads whole. P2 (R2 b): the v5 model fact row already carries `bounds`
  (`manifest-v5.ts:336`); add it, optional, to `SceneAdapterModelAsset` (no manifest change); a set's end before its
  model loads uses the import box's largest extent; the band's max only when the row has no box.
- P3 (R3 a): the components that move an entity by themselves listed once in project-model, imported by the residency;
  the matrix compare stays as the net for script moves. P4 (R4 a): a client's `bounds` is stripped before the diff,
  never refused; `no_change` decided before the backend fills `bounds`. P5 (R5 a): `instanceSets` a reading, never a
  cap, out of `MEMORY_SCALED_IDS`; F3 gains `models` (model assets held by tiled sets).
- P6 (pop at speed): the 32 m margin stays one definition, no new window: the residency owns a `FocusMotion`
  (`voxel/src/stream-reads.ts`) fed the eye; a set is held within end + 32 m of the eye or of the lead point
  (`STREAM_PREFETCH_SECONDS`, capped at `PLANT_TILE_M`), let go past end + 64 m from both; `tileHeld` once per point.
- P7 (empty holders): accepted in 60; the "after" records walked objects and the cull span with every set let go;
  a cost goes to `docs/perf-recommendations.md`.
- P8–P10 (R6 yes): optional add-only `instances.impostorSize` with `SCATTER_LIMITS.impostorSize` imported; the one
  `ImpostorStore` (`scatter-host.ts`) through the models' context, `impostors` budget unchanged; the store's wanted
  predicate composed once in scatter-host (scatter rules or held sets with `impostorSize`), each attached set `hold()`s
  and releases at `disposeInstanceSet`; an impostor is a level inside the set's end (`keepLastLevel` when it has an
  end); over budget, today's last model level plus the Problems line.
- P11: the owner is told set impostors did not exist and are built in 60: flat stand-ins from `impostorSize` out to
  the prop's end by size, never past the band's end; beyond it only stamped voxels show; low holds about four models'
  atlases at once.
- Tests: P1 over HTTP (zero count, a NaN → no bounds); P2 held sets before any model loads equal the rule from import
  boxes, no box → band max; P3 every registered component kind classified, an unclassified kind fails; P4 a forged
  `bounds` stored as the buffer's, a re-sent component `no_change`, a no-op on a set without bounds `no_change`; P5
  `models` rises and falls, 0 after unload; P6 fake clock at 150 m/s: a set 100 m beyond end + 32 m ahead held, one
  behind not, stopped only the 32 m rule, a jump resets the lead, `late` 0 with reads within 1 s; P8 round trip, out
  of range refused, absent stays absent; P9/P10 a set-only model's atlas survives `update` until baked, `users` follow
  held/let-go sets, freed when none wants it, two sets + a rule on one model make one entry, the quad is the last level.
- Items: 60.2 + P1; 60.3 + P1, P4; 60.4 + P2, P3, P6 (1.25 days); 60.5 + `models`; **new 60.6 set impostors**
  (P8–P11, an Inspector field, the manual; 0.75 day); docs become 60.7 (P7's reading, P11's correction). About 4 days.
  Order: 60.0 → 60.1 → … → 60.7, one `tools/gate.sh check`, merge; hold before 61.

## 8. Progress

| Item | State |
|---|---|
| 60.0 | done — three r187 is npm's latest (nothing to assess); D1600–D1649 reserved; before at low, 30 Hz: all 300 sets and 30 models resident fixed or flying, fixed view 5.6–6.4 ms page, 5,547 objects walked; 150 m/s flight 7.4–8.4 ms, 0–2 frames over 43 ms (§9); bench `--fly`, d5e5b81de |
| 60.1 | done — `tileHeld(tiles, x, z, reach, wasHeld)` and `tileHoldReach(reach, wasHeld)` in `voxel/plant-tiles.ts` (exported), the plant reader on them; its 5 tests unchanged and green, 2 new for the rule (read at reach + 32, kept to + 64, nearest of several tiles, no reach), b429dc6dd |
| 60.2 | done — `instances.bounds {min, max, scale}` in types-v3, validator (min ≤ max, finite, scale > 0, no other field), canonicalizer field by field, commands field order; `instanceBoundsOf(floats, count)` / `instanceBoundsOfBytes` (P1: no copies or a non-finite float → none) in `project-model/instance-bounds.ts`; 5 tests, project-model + commands 1,439 green, 5b6839410 |
| 60.3 | done — `workspace/instance-bounds-follows.ts`: `replaceSentBounds` (P4: client bounds stripped before the diff, stored carried) and `planInstanceBounds` as follow-ups in `command-v4.ts`; 6 HTTP tests (creates, new buffer + undo/redo, first fill, zero-scale/NaN → none, forged, re-sent and stored-without no-ops `no_change`, paint + undo); workspace 373 green, 7ab430b4b |
| 60.4 | done — `instance-set-residency.ts` (tiles, eye + `FocusMotion` lead, `tileHeld`, end by import box × scale or band max), wired in models.ts; out of the start gate and `prepareScene`; arrivals warmed hidden; `SELF_MOVING_COMPONENTS` in project-model; 7 rule tests + 4 on a 300-set project on disk + 3 table tests; 0a3f08c57 |
| 60.5 | done — `instanceSets` budget id (a reading, 16 MiB, never a cap, not machine-scaled): bytes of buffers the loaded sets name + built sets' copy rows (models.ts reader); diagnostics `lod.instances.sets {total, tiled, held, whole, late, models}`; the 300-set walk: reading = drawn sets' bytes each check, rises and falls, models too, 0 after unload; d3eaf5fa2 |
| 60.6 | done — `instances.impostorSize` (SCATTER_LIMITS, validator, canonicalizer, order, Inspector); sets draw the one store's quad via `ScatterHost.setImpostors.use`, wanted composed in scatter-host, released at dispose; `keepLastLevel` with an end; 2 model + 3 store/realization tests; manual, budget text; 500509d9f |
| 60.7 | done — D1600 fixed first (Play failed on bounded sets: models now made after the quality control, eed993335); after (§9): 29 of 300 sets, 23 of 30 models held at the start, 14–69 in flight, 0 away; walked 5,547 → 669 fixed, 3,875 → 751 flying; flight 0 frames over 43.3 ms at load 9–15, 51–72 in a run at 11–17; engine page §6, manual, Left out |

Builders' calls (one line each):

- 60.0: three.js check (2026-12-16): npm's latest `three` is 0.187.0, the pinned version; no newer release, nothing to assess.
- 60.0: the flight is the bench's own: `instance-sets-cli --fly` gives the scene camera a behaviour that holds its pose
  until the debug command `fly`, then flies x 0, 30 m up, z 140 → 2,198 m at 150 m/s looking north (12° down);
  `play-start --fly fly` sends it twice (page frames alone, then with the render CPU counted). `flight-camera.ts`'s
  line is the 8 km world's and needs a coverage path, so it is not reused; `publishCameraBehaviour` takes the camera's name.
- 60.1: `tileHoldReach(reach, wasHeld)` exported beside `tileHeld`: 60.4 visits tiles within the largest end's hold reach.
- 60.2: a buffer whose every scale is 0 also gives no bounds (the validator wants scale > 0); `instanceBoundsOf` lives in
  project-model so the backend and the page share it.
- 60.3: bounds are written as `applyFollows` follow-ups (as the splines' made data), so undo and redo need no rule of
  their own. A `setComponent` carries the stored bounds in place of the sent ones before the pure layer diffs (P4); a
  `setComponent` naming several sets is given one value a set for that. A zero count cannot be stored (count ≥ 1), so
  P1's zero case is the unit test's; over HTTP, every scale 0 and a NaN blob (written to the store directly: the
  publish route refuses non-finite values) are the "no bounds" cases.

- 60.4: a set's end by size uses its row's import box only (P2); a row without one ends at the band's end for good (no
  size learned from the loaded model), so the hold rule stays the same before and after a model loads.
- 60.4: a set held by tile holds its file as `set:<id>`, apart from its entity's holder, so letting it go leaves a model on
  the same entity alone. A set whose world goes (no end) loads whole from then on.
- 60.4: `prepareScene` leaves out sets with bounds and no self-moving component above them (`tiledSetsOf`); whether the
  scene gives them an end is known only once realized, so such a set without one loads then, not ahead.
- 60.4: `late` counts a tiled set attached while the eye is inside its end from its copies' box (not its tiles); sets read
  at the start count too (nothing holds ready for them). `faceMovement` and `virtualCamera` are listed as self-moving.
- 60.5: `INSTANCE_SETS_READING_BYTES` (16 MiB, page side) is the table's reference for the reading, set by judgement
  (60.0's 300 sets hold about 0.5 MiB; TOP's 5,600 an unknown share near the camera); nothing holds sets to it.
- 60.6: a set asks the store through `setImpostors.use(assetId, piece, onReady)` (wants the model, holds the quad when
  baked, one `release` at `disposeInstanceSet`); the wanted predicate is the rules' OR the loaded sets', composed once
  where the stored copies hand the store its per-frame step. A set made before the bake is made again once (its quad
  null); a failed bake also makes it again once, without a quad. `keepLastLevel` is fixed at attach from the end then.
- 60.6: the store's diagnostics gain `held` (sets drawing a quad, summed); the `impostors` budget's label and text name
  instance sets; the limit is unchanged.
- 60.6: the performance guide's "impostors on instance sets" was untrue before (no set had `impostorSize`); true now, the
  line names `impostorSize` and low's four atlases.
- 60.6 (for the lead): the editor's Scene view runs the same realization and its camera is the focus (scene-source
  `readCameraView` → `focusSets`), so sets past end + 64 m from the editor camera are let go there too: not drawn, not
  hit by a viewport click, no outline, no copy selection or copy brush (`instanceSet` null). They stay selectable in
  the hierarchy and editable in the Inspector; framing one (empty box) focuses its origin, which brings it into reach
  and it loads. Read from code; unverified in a browser.
- 60.7: D1600 (Play failed on a scene with bounded sets) fixed at its cause in `createSceneAdapter`: the models are made
  after the quality control, so a set realized at the start asks its end at a real level; the surface cache, made
  before them now, is read directly (its holder indirection went). The editor's Scene view was spared because its
  first snapshot holds no entities; Play and exports build the adapter the same way (game-page).
- 60.7: the bench read the `instanceSets` reading from a `counters.memory` list the profile digest does not carry; it
  reads `counters.memoryMiB.rows.instanceSets` (MiB) now (e3fbb4a13). The 2026-12-16 register row already holds 60's
  owner choices; no row added.
- 60.4: to stay inside the ratchet, the brush previews moved out of `createModelsRealization` into
  `model-paint-previews.ts` (912 → 888 lines).

## 9. Results

**Before (60.0, `phase-60` at c0bf9a4b6).** Staging, `run.mjs instance-sets --fly` (the 300 sets kept), then
`play-start --project bench-instance-sets --world ground --quality low --plays 1 --render-cpu 60 --fly fly`, 1280 × 720,
30 Hz cap, one play, in a 10G scope; host load 6–8 (shared). Two runs; the second's numbers (the first read the
profiler's short ring only, now read on from a cursor).

| | fixed view (first row, looking out) | 150 m/s flight across the 8 × 8 tiles (16 s) |
|---|---|---|
| sets resident (copies ÷ 20) | 300 of 300 | 300 of 300 at every 2 s sample |
| model assets resident | 30 of 30 | 30 of 30 |
| copies in view | 40 | 0–69 |
| page frame (profiled, no wrappers) | 5.6–6.4 ms | 8.4 ms mean, worst 51.9 ms; 7.4 ms, worst 25.5 ms with the render CPU counted |
| frames over the interval + 10 ms (43.3 ms) | — | 2 of 484; 0 of 496 |
| objects walked a frame (all passes) / of them hidden | 5,547 / 5,352 | 3,875 / 3,683 mean, 7,329 at most |
| draws a frame | 125 | 143 |
| levels of detail and culling span | 1.0–1.1 ms (8.3's) | 1.4–1.6 ms |
| browser memory: GPU driver-resident / renderer processes' RSS | 449 MiB / 1,288 MiB | 466 MiB / 1,241 MiB after |

Every set and model is held whatever the view: the residency 60.4 builds has all of it to take away. Worst flight
frames were the levels of detail and culling (15.5 ms) and the first render pass (15.3 ms) in one frame. Data:
`~/.cache/thirdlight-voxel-bench/p60/before2.json`.

**After (60.7, `phase-60` at e3fbb4a13).** The same command with `--away away --shot`, staging, 10G scope, one play a
run, two runs: the first at host load 11–17, the second at 9–15 (the before's: 7–8). The bench's 300 sets all carry
`bounds` and all are tiled. Data: `~/.cache/thirdlight-voxel-bench/p60/after{3,4}.json`, pictures `after{3,4}-shots/`.

| | fixed view (before → after) | 150 m/s flight (before → after, second run; first run) |
|---|---|---|
| sets resident (tiled ones held) | 300 → 29 of 300 | 300 → 14–69 at the 2 s samples (both runs) |
| model assets resident | 30 → 23 | 30 → 14–30 |
| `late` (a set arriving inside its end) | — → 20 (sets read at the start view) | +20 each flight (40, 60): at a guess the sets round the flight's start after the jump back to it (a jump resets the lead point); which sets, unverified |
| `instanceSets` reading | none → 1.4 MiB | 0.7–3.0 MiB |
| page frame (profiled) | 5.6–6.4 → 4.7–5.5 ms | 8.4 / 7.4 → 6.3 / 7.8 ms mean (worst 19.9 / 35.4); first run 21.4 / 28.5 ms (worst 99.6 / 121.5) |
| frames over 43.3 ms | — | 2 / 0 → 0 of 495 / 0 of 480; first run 51 of 487 / 72 of 494 |
| objects walked a frame / hidden | 5,547 / 5,352 → 669 / 474 | 3,875 / 3,683 mean, 7,329 max → 751 / 581, 1,737 max; first run 894 / 692, 1,785 |
| draws a frame | 125 → 125 | 143 → 123 (149 first run) |
| levels of detail and culling span | 1.0–1.1 → 0.31–0.36 ms | 1.4–1.6 → 0.70–0.73 ms (1.67–1.97 first run) |
| browser memory: GPU driver-resident / renderer RSS | 449 / 1,288 → 398 / 1,207 MiB | after the flights 466 / 1,241 → 432 / 1,182 MiB (501 / 1,227 first run) |

The first run's flights are slower in every span, those with no set in them too (the voxel sun march 0.14 → 0.41 ms,
the static shadow map 0.10 → 0.34 ms), at the highest host load of the three runs; the second run, two minutes
later, has none over. Which share of the first run's hitches comes from sets arriving is not split (`characters /
animation poses`, the span the focus and holds run in, worst 10–27 ms there, 4–5 ms in the second run). TOP's
criterion (a 2 km walk, no frame over its interval plus 10 ms while sets load and leave) held in the second run only.
`programsAfterReady` 0; no page errors.

**P7, every set let go** (`away`: the camera 1.5 km past the square, held 0 after 4.0 s): models 0, `instanceSets`
0 MiB, 99 objects walked a frame over all passes (52 hidden), 9 draws, levels of detail and culling 0.10–0.12 ms, page
3.1 ms. The 300 empty holders do not show in the walk count or the cull span: no `perf-recommendations.md` row.

**Pictures** (looked at, `after4-shots/`; the first run's are the same). `play-1.png`, the start view: a large
flat-shaded green block mid-frame, round it some forty mushroom-shaped copies (a green stem, a pale grey cap with a
soft darker rim), smaller with distance and fading into a pale haze; the ground is an even near-white with no visible
texture and no contact shadows under the copies; a few small copies show over the block's face (whether they stand in
front of it cannot be told from one frame). `flight.png`, half way along the flight: the same copies spread to the
horizon in rows, nearest at the bottom edge cut by the frame, nothing missing near the camera in this frame; one far
copy shows a stem without a visible cap. Nothing in either picture says whether sets popped in: that is the `late`
count, not a picture.

## 10. Left out

- Merging sets (only if a profile after 60 still shows per-set cost; reviewer).
- (Impostors for instance sets: built in 60.6 after the reviewer's P8–P11.)
- Holding sets round players other than the camera; a project radius; per-set reach (refused by the reviewer).
- Back-filling `bounds` into stored projects on open: a set gets them at its next write (TOP's builder rewrites its
  sets).
- Holders of let-go sets leaving the scene graph (P7: no cost seen on the 300-set bench; again only if TOP's 5,600
  show one).
- A set pop counter split by cause (a jump against motion): `late` counts both.
- The shadow rows' full refresh per pass (perf row 60, traced separately).
