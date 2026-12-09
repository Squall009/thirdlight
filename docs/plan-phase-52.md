# Plan — phase 52: draw rings and LODs

**Status: APPROVED 2026-12-09** by the owner's delegate, the independent reviewer (the owner answers no plan question
this phase; its changes are in §3–§6 as it wrote them, §7). Branch `phase-52` from main 5e20e6ac (51b merged and
deployed); merged into main and deployed at the close. Written from a read-only survey of main 7f4c8625 (49g merged);
§2d re-reads it at 5e20e6ac. Roadmap item 11 (owner, 2026-11-26), numbered 52 here: "the ring radii, LOD stages
and smooth fades between model, mesh ring and brick for terrain, props and plants; ground cover past the detail
ring; tuned on the demo scene's real assets."

## 1. Where this comes from

The survey, with file:line evidence, the open rows and the measurements it asks for:
`~/.cache/thirdlight-plans-50-53/survey-52-rings.md`. **Read it before building anything.** Sources it read: the
design page §3 and §6, the owner register (2026-11-11 travel, 11-12 the bake level, 11-26 rings, "mesh rings not
retired yet", "detail-piece LODs deferred"), the streaming and bake briefs, plan 46d, the performance list, the audit
and the picture list.

## 2. What the survey found

### 2a. Every distance today

Read from constants in code; low and high are arithmetic on them, not measurements.

| Distance | Low | Medium | High | Defined at |
|---|---|---|---|---|
| Load / unload radius | 192 / 224 m | 192 / 224 m | 271.5 / 316.8 m | `voxel/src/stream-ring.ts:39`, `:124` |
| Collision radius | 33.9 m | 48 m | 67.9 m | `stream-ring.ts:47`, `:112` |
| Level 0 (the detail ring; kit pieces; cover's host) | 45.3 m | 64 m | 90.5 m | `stream-ring.ts:84`, `world-streamer.ts:64` |
| Level 1 mesh edge (level 2 runs to the load ring) | 128 m | 128 m | 181 m | same |
| Level hysteresis | 8 m | 8 m | 8 m | `stream-ring.ts:84` (unscaled) |
| Stamped model and plant cut | level 0 | level 0 | level 0 | `three-adapter/src/stamped-draw-cut.ts:37-51` |
| Ground cover reach | 40 m, thinning from 24 m | same | same | `project-model/src/scatter.ts:156`, `cover-placement.ts:50` |
| Far brick error | 8 px | 4 px | 3 px | `voxel/src/far-field.ts:78` |
| Baked 0.5 m bricks held to | 156 m | 156 m | 156 m | `far-fine.ts:73` |
| Read ring, world baked to 0.5 m | 125 m | 144 m | 170.5 m | `stream-lod.ts:151` |

### 2b. Gaps (verified in code unless marked)

- **Radii outside the one resolver.** The far error, the baked hold, cover's reach, the fade share and the
  hysteresis are separate constants in three packages. Cover's 40 m sits inside low's 45.3 m only by coincidence.
- **No fade between representations.** Model to cells, level 0 to 1 to 2, mesh ring to brick and the kit pieces' end
  are all whole swaps. What exists to build on: the shared `dither-fade.ts`, the copy rows' 0.25 s cross-fade, and
  the fine bricks' fade from texture to palette.
- **The cut and the level choice disagree** (inferred from code, not seen in a picture). Level 0 is chosen for each
  32 m level-1 node by its box's distance to several foci (`lod-select.ts:202`); the cut is a circle round the
  camera. In a band up to about 45 m past the ring a prop can be drawn by neither; above 40 m/s, where level 0 is
  held back, by both. The design page says "a chunk's width".
- Kit pieces are level 0 only (`derived-mesh.ts:183`); cover is made only for columns drawn at level 0
  (`cover-stream.ts:15`).
- The far selection uses a nominal view (720 rows, 60°); no host passes the real one.
- The GPU measure splits only `near` and `far`, not by ring, so nothing here can be costed yet.
- No picture of the set stands at the cut distance.
- Reported only (open rows the phase reads again at its opening): D830, D937, D945, D871, D922, D462, D585, D594,
  D613, D620, D628, D629, D631, D632, D634, D1151, D1202, D1053. (D844 fixed in 50.6; D468, D601 superseded.)

### 2c. Owner notes 2026-12-07 (after phase 50; the plan's re-read against main builds them into §3–§6)

Phase 50 (merged e880c2e5) showed how a forest reads past the detail ring: the bench forest's trees are blocky cells
just past the ring, specks from about 100 m and gone past about 150 m (L57–L61; plan-50 §9 "50.1", D1151). The owner,
after reading it:

- **Impostors are a dedicated part of 52** ("impostors are absolutely necessary to bridge that gap"). Each tier gets
  three plant rings, chosen with the others in 52.1's one authority: **model** (near), an **impostor band**, then the
  **far voxels**. Inside the impostor band the stamped prop cells under a drawn impostor are not drawn (else both
  draw, as 50.1's `?plantsFar=` comparison showed), the same rule 52.2/52.3 make for model to cells.
- **The band's far end follows the plant's size**, not one fixed distance: a large tree keeps its cells to coarser
  levels and can hand over to the voxels sooner; a small tree or bush needs impostors farther out. (This touches q4's
  default "no distance of an asset's own": a band from the model's size is a derived value, not a stored field; say
  which at the re-read.)
- **Tree size matters to every far reading.** The Basic Kit tree is small (3.7 × 5.1 m at scale 1, the species 0.8–1.25):
  a worst case. 52's pictures and tuning use a realistic tree too (15–25 m, made by code in tools/voxel-bench beside the
  Basic Kit one, or the demo's forest when it exists), and report both.
- **The far keep rule for stamped props** (D1151): a coarse cell keeps a prop only where 4 of its 8 cells are prop
  cells at half cover or more, drawn whole, each level from the eroded level below (`voxel/src/voxel-mips.ts:759`),
  which loses thin crowns: the Basic Kit tree 185 → 12 → 1 → 0 cells at 1, 2, 4 m. Proposed fix, untested: decide each
  coarse cell from the level-0 coverage under it (not the level below) and draw it at that density, not whole. A
  far-cache format step: **an owner question at the re-read** (with a before/after of both tree sizes at 100 m, 300 m,
  1 km), not built without the owner's word. It sets how early voxels can take over and so how long (and how costly in
  memory) the impostor band is.
- **What 50 left to build on**: impostors are an opt-in species field (`impostorSize`), baked over frames by the
  arbiter's `impostorBake` slice within the per-tier `impostors` memory entry (48 / 80 / 120 MiB, released when
  unused); plants are drawn as models or impostors only out to the detail reach today (the cut at level 0); the bench
  forest (`tools/voxel-bench/bench-forest.ts`, `--impostor-size`, light-shots `--ways`) and the comparison switch
  `?plantsFar=models|impostors` (to the mesh rings' end, a bench switch only); a `plants` GPU category.

### 2d. What 49h, 53.0, 50, 51 and 51b changed (re-read at approval, main 5e20e6ac; read §4 with it)

The full re-read with file:line at 5e20e6ac: `~/.cache/thirdlight-phase52/work/plan/reread.md`. The ring files
(`stream-ring.ts`, `world-streamer.ts`, `lod-select.ts`, `stream-lod.ts`, `derived-mesh.ts`, `cover-stream.ts`,
`voxel-mips.ts`, `quality-device.ts`, `dither-fade.ts`, `copy-rows-rule.ts`, `lod-switch.ts`, `voxel-far-common.ts`)
did not change: every value in §2a's table stands at the same line.

- **Stale lines.** `chunk-batch.ts` `levelZero` is at `:160` (52.2 cites `:158`); `levelVoxels` `quality-levels.ts:471`;
  `GPU_PASS_BUDGET` `:732`; `cover-gpu.ts`' cover plan `:573`; far-tree lines +1; the design page's cut note `:118`, §6
  at `:937`. The survey's `voxel-chunk-view.ts` is three-adapter's, `gpu-measure.ts` game-host's. "A species has no
  distance of its own" is stale: a cover species has `coverDistance` since 50.2 (V1, `dressing.ts:114`), so 52.1's
  cover reach and q4 meet a stored per-species distance already. §2b's rows: D844 is fixed (50.6), D468 and D601 were
  superseded before the survey (perf rows 29, 35); D1151, D1202 (far fog a slab at 2 km) and D1053 (a coarse far shape
  at the eye before the near chunks) are open and on this phase's ground. No picture stands at the stamped-prop cut,
  the level-1 edge, the mesh rings' end, cover's end or the pieces' end; L57 stands at the plants' cut and L61 looks
  across it (50), L66 at the fog window's edge (51).
- **Counts that grew.** `FAR_CACHE_FORMAT` is **5** (51's gas channel): D1151's fix would be format 6. GPU categories are
  nine (`plants` 50, `fog` 51; none per ring yet); frame slices sixteen (`impostorBake`, `fogWindow`); memory entries 21
  (`voxelMaterials`, `impostors`, `fogWindow`, `fogPresence`). The picture list holds 99 ids and its bound test is at 99
  (`picture-list.test.ts:13`): 52.0's cameras raise it.
- **Impostors (50).** A large species' `impostorSize` makes an octahedral impostor the copies' last level
  (`stored-scatter.ts`), baked in the `impostorBake` slice within the `impostors` entry. Plants draw as copies only to
  the detail reach (`adapter-frame.ts:449`); `?plantsFar=models|impostors` draws them to `meshRingsReach` (the load
  ring, `stamped-draw-cut.ts:43`) with the cells under them still drawn, a bench switch. Stamped models that are not
  plants have no path past level 0. Wind fades by level (`wind-reach.ts`).
- **Fog (51, 51b).** The density window is filled from level-0 chunks' gas parts only, its size the tier's fog row (low
  1 m × 64 × 32 × 64, ±32 m; medium ±32 m; high ±64 m), not the ring; the far fog draws from the window's box edge out.
  Inferred, not run: a level-0 area narrower than the window (a smaller ring, or level 0 held back above 40 m/s) leaves
  window texels with no gas while the far fog is still cut there. Low's window corner (45.25 m) is about low's ring
  (45.3 m), with level 0 chosen by 32 m nodes. 52.1 keeps the detail ring at least the window's reach, or the far
  fog's hand-over follows `levelZero`.
- **Kit pieces** are `VoxelPieceBatches` / `PieceDraw` (one instanced draw a kind across chunks), adopted by the
  occlusion culler for its pyramid test only: they are not copy rows and carry no rank or fade word. 52.5's thinning
  adds a rank and a fade to the piece path (or moves pieces into the rows): new work, not reuse.
- **The device rule** (`quality-device.ts:70-76`): Intel integrated, Apple and AMD APUs are one class, `integrated` →
  medium. 52.0b splits it. The rule's words: `docs/manual/features/debugging.md:331`, `lighting.md:58`,
  `guides/lighting.md:37`, `mcp-adapter` `tool-docs.ts:297`.
- **The demo** (read only): start scene `scene-echo-watershed`; its world sets no ring, level or bake field, so it is a
  **2 m bake with `fineBuild: off`**: past its detail ring it draws the level 1–2 mesh rings, not 0.5 m bricks (q2's
  default says the demo is tuned on a 0.5 m bake). Its `environment.quality` is `low`, so it starts at low whatever the
  device. Real trees: `echo-forest`'s spruces and pines carry `impostorSize` 0.08; 9,038 large plants; three voxel kits.
- **Baseline numbers.** 53.0's before table (plan-53 §9: low near 3.89, far 3.80, shadows 1.53, post 0.99 ms) and 51b's
  phase run (near 4.25, far 3.11, shadows 1.83, post 1.13 ms at low; its intercept 17.4 ms host noise, 51's 10.8).

## 3. Format entries (decided by the reviewer, §7)

| # | Entry | What changes |
|---|---|---|
| R1 | The resolved `draw` block | No stored field. `resolveVoxelWorld` answers every draw distance of a world at a quality level (§4 52.1). Code tables by tier, add-only. |
| R2 | Prop cells in the mesh rings | No stored field. The derive of levels 1 and 2 leaves prop cells out below the resolved `propCellsLevel`, as level 0 does. The derived data's version steps. |
| V2 | The far keep rule (D1151) | A coarse cell of a body drawn only far carries the **mean coverage** of the cells under it (kept at least one step while any cell under it has cover), and is drawn where that coverage reaches the far hold share, not by "4 of 8 at half cover". The role table's `far` kind, the mips and the far build change together. `FAR_CACHE_FORMAT` 5 → 6; every far cache is built again once. Built in 52.7 only. |

No voxel record, region file, edit command, dressing or scene field changes. No distance field is added to a
model, a species, a world or a quality level (q4). The optional fields this section listed before are not built.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.

| Item | Builds | Proven by |
|---|---|---|
| 52.0 | **Opening.** three.js check (assess only); `df`; the slow list once; the GPU measure split by ring (level 0, level 1–2 meshes, kit pieces, fine bricks, coarse bricks, stamped models and plants, cover) on the profiler's existing pass list; five **hand-over cameras** added to the picture set (at the cut, at the level 1 edge, at the mesh rings' end, a cover edge, a street's far end; the list's bound raised 99 → 104), and the same on the demo scene (§5); **a realistic tree** made by code in `tools/voxel-bench` beside the Basic Kit one (about 20 m, trunk and a card crown under half cover, three levels, `impostorSize` set; its triangles a level reported) and the bench forest able to plant either; the demo's spruce and pine heights read from their models; the size of the both-or-neither band counted on a stand of stamped props; D945 traced (a ring seam or not); one picture of a fog bank at low with level 0 held back (the fog hole of §2d: seen or not). | the per-ring shares and the band's size in §9; the new pictures opened; both trees' sizes and triangles in §9 |
| 52.0b | **Low on the floor GPU, and the demo's 3 fps** (owner, 2026-12-09; quick). The device rule (project-model `quality-device.ts`) starts Intel integrated GPUs at **low**, as the floor GPU's tier is (it chose medium; Apple and AMD APUs keep medium); the manual's device list follows. Then the demo scene (`thirdlight-demo`, read only) measured once at low and at the level the device picks, at the cap: the frame, the GPU categories and the page's threads, and the cause of its ~3 fps named (a D-row) before 52.0's ring split is read against it. | unit: the rule's table gives low for an Intel integrated adapter and keeps the others; the demo's numbers and the named cause in §9; the demo's own `environment.quality` (low) stated beside the numbers, measured at low and at medium; the page's main-thread and worker spans read from the profiler so a CPU-bound cause is told from a GPU-bound one |
| 52.1 | **One authority for every distance.** `resolveVoxelWorld` answers a resolved `draw` block: every row of §2a's table, plus the plant rings (`propCellsLevel`: 3 at every tier to start, so models and impostors run to the mesh rings' end; the object end by size: height × pixels per radian ÷ the tier's far error, never inside level 0), the fade time and band share, the pieces' end and cover's reach (the detail ring). The cut, the plants, cover, the pieces, the fine fade and the hysteresis read it and their own constants go. A cover species draws to the smaller of its `coverDistance` and the tier's cover reach; absent, 40 m as today, clamped the same. The design page states the far selection's view is nominal (720 rows, 60°). | unit: one resolver call gives every radius a tier; the redefinition check finds no second copy; a species' `coverDistance` of 20 m draws to 20 m and one of 500 m to the tier's reach; at each tier's defaults the detail ring is at least the fog window's corner reach |
| 52.2 | **One mask, and prop cells out of the mesh rings** (R2). The near cover carries each chunk's drawn level (its `levelZero` readers read level 0 from it; one mask, not two). A stamped model or plant draws while its chunk's drawn level is below `propCellsLevel` and it is inside its end by size; the derive of levels 1–2 leaves prop cells out below that level; so exactly one of model or cells draws, at every tier, with a second focus and at speed. On a world with no mesh rings the cut is the level-0 edge of the same mask. | unit at a real batch and a real derive: for each object exactly one of the two across node edges, with a second focus and with detail held back (counts); a level-1 node's mesh holds no prop face and closes the ground under a trunk; a world baked to 0.5 m keeps today's cells |
| 52.3 | **Model → impostor → far voxels** (§2c). Plants draw as stored copies to the band's end by default: levels by screen size as today, the impostor last where the species has `impostorSize` (opt-in, as decided 2026-12-07), else the model's last level; stamped scene models keep their last level the same way. `?plantsFar=` and the `\|farthest` twin rule are removed (one path). A swap at a node edge is a cross-fade in time over the copies' existing fade length (the shared dither; cells are opaque under it); the end by size and the band's end dither out by distance over the band share. An atlas past the `impostors` budget keeps the last level and its problem line, as built in 50.4. | unit: copies listed by level and impostor against distance for both tree sizes (counts); a flipped object's row carries a fade term for the fade time and none after; none drawn past its end; picture pairs at the cut and at the rings' end on the bench forest (both trees) and the demo; the `plants` GPU share and the draw count at low before and after; **motion unverified** |
| 52.4 | **Not built in 52** (reviewer). Detail ring to bricks, faded, on worlds baked to 0.5 m or 1 m: noted for a later phase. | — |
| 52.5 | **Kit pieces' end.** The piece material dithers out by distance over the last band inside the detail ring and draws nothing past it (the resolved pieces' end; one shader term, the shared dither). No rank, no thinning, no instance-table change, no piece LODs. | unit: the term is 1 inside the band's start, 0 at the end, by counts of kept pixels on the CPU twin; picture of a street's far end, town and demo |
| 52.6 | **Ground colour past cover's end** (q3). Cover thins and shrinks to nothing at its resolved reach (52.1). The ground of a covered material is tinted toward its cover's mean colour by the cover's share, from where cover starts to thin and everywhere farther (near surface, mesh rings, far palette: a material-table value, no format step), so a meadow does not change colour where the grass ends. No cover geometry past the detail ring. | unit: no point drawn past the reach; the tint equals the cover's mean at the given share; pictures of a meadow across the ring, town and demo; clumps and triangles in view recorded |
| 52.7 | **The far keep rule** (V2; D1151). Built as §3 V2. The hold share is the one value that keeps the held volume nearest the true covered volume over 50.5's five test shapes at 2 m and 4 m. Before and after pictures of the bench forest with both tree sizes at 100 m, 300 m and 1 km, at low. **Stop rule:** if the after at 300 m does not read as a wood for the 20 m tree, or the town's far pictures change, the item is reverted whole (format stays 5) and D1151 stays open with the pictures. | unit: 50.5's crown table under the new rule (cells held a level); a region file reads the same; a format-5 cache is refused and built again; the six before/after pairs opened; the far caches' sizes before and after |
| 52.8 | **Tuning on real assets.** With 52.0's per-ring shares: `propCellsLevel`, the fade values, the pieces' band and cover's reach set at low within its frame, on the bench forest (both trees) and the demo as it is (2 m bake, mesh rings). If low's frame does not hold plants to the rings' end, low takes `propCellsLevel` 2 (models to the level-1 edge, cells from there). Medium and high recorded as pass shares, "unverified on target hardware". | the recorded shares before and after; the hand-over pictures read against 52.0's |
| 52 close | Review by a fresh agent, fixes, the phase run, the read, the acceptance page; merged and deployed (the owner's word of 2026-12-09: no stop). | as every close |

Not in 52: a cross-dissolve of terrain between the mesh rings (q2), the detail ring's fade into bricks (52.4), cover
geometry past the detail ring (q3), hiding prop cells in baked fine bricks (a far-cache step), real pixels per
radian in the far selection (the floor's 720p is the nominal view), detail-piece LODs (deferred 2026-11-11).

## 5. How this phase is run

As 51b (`docs/briefs/voxel-agent-brief.md`, a "52" section). Foundations named first (design page §6): the level
resolver (`resolveVoxelWorld`, `worldLevelRings`), the near cover mask, the role traits table and the derive (row 1),
the culled table and copy rows with their cross-fade (row 6), the shared dither fade, the far cache and its bake
runner (row 3, 52.7 only), the profiler's pass list and the budget table (row 7). No new window, budget, instance path
or mask. The design page's §3 band table and its cut note change in the commit that changes the behaviour.
**Stills cannot settle pops or stipple under the temporal upscale**: each fade is proven by counts and a picture
pair, and stays "motion unverified" until the owner flies it by hand; the acceptance page says so for each.

**The demo scene is the look's test scene** (owner, 2026-12-09), beside the bench town and forest. The demo project
(`~/projects/thirdlight-demo`) exists only to test the engine (owner, 2026-12-09): it is opened and played in place
(staging or a fresh backend), no copy. Every bench placement on it is undone by its own steps and its cells proven
unchanged, as on staging; nothing is committed to its repo. On it 52.0 places the same hand-over cameras as on the
town (at the cut, the level-1 edge, the mesh rings' end, a cover edge, a stand of its real trees), at low, two angles
each, plus a still over the demo's own start view: bench takes in the work folder (not the fixed picture list), opened
and read as every look picture. Every look item (52.3–52.6) retakes them beside its town pictures, 52.8 tunes on them,
and the close takes them once more for the acceptance page. The demo's frame at low is measured at 52.0b and at the
close against it.

The demo is tuned as it stands: a 2 m bake with mesh rings. Its bake level is not changed, even as a bench
placement. A 0.5 m world is pictured on the bench town only.

**Tests**: one `tools/gate.sh check` each for 52.0+52.0b, 52.1, 52.2, 52.3, 52.5+52.6, 52.7, and one at the close
(seven), then the phase run. 52.8 changes table values and rides the close's check.

**Estimate** (agent time, unmeasured): 60–88 h. 52.0 8–11, 52.0b 3–5, 52.1 5–7, 52.2 8–12, 52.3 10–16, 52.5 3–4,
52.6 6–9, 52.7 6–10, 52.8 6–8, close 5–6. If the run must be cut short, 52.7 goes first (D1151 stays open).

## 6. Defaults (confirmed by the reviewer, §7; the owner answers no plan question this phase)

1. **The fade's look: dither.** Not alpha blending. A swap at a node edge fades in time (the copies' fade length);
   an end by distance fades over a band. Seen in motion by the owner only.
2. **Mesh rings.** No cross-dissolve of terrain between levels 0, 1 and 2: whole swaps, joined by seams. The mesh
   rings do carry the plant and model band (52.2, 52.3). The demo is tuned as it is, on its 2 m bake.
3. **Ground cover past the ring: colour only.** Cover ends at the detail ring at the latest and the ground takes
   its colour past it. No plants past the ring this phase (changes the roadmap's line; on the acceptance page).
4. **Distances of its own for an asset: none stored.** An object's end comes from its size and the tier. The two
   species fields of phase 50 stand: `coverDistance` (the tier's reach caps it) and `impostorSize`.
5. **Low's spare frame time.** The 45 m detail ring stays. The time goes to plants in the band; if it does not
   fit, low's band ends at the level-1 edge (128 m). The ring is never shrunk under the fog window's reach; a fog
   hole at speed, if 52.0's picture shows one, is a D-row fixed by the far fog's hand-over following the mask.
6. **Three plant rings a tier** (§2c): model by screen size, then the impostor (species that ask for one) or the
   last model level, to the mesh rings' end or the object's end by size; then the far voxels. Cells under a drawn
   model or impostor are not drawn (R2). Impostors stay opt-in.
7. **Tree sizes.** A 20 m tree made by code stands beside the Basic Kit tree in every plant picture and number;
   the demo's own spruces and pines are the third.
8. **The far keep rule (D1151): built** as V2 in 52.7, with its stop rule; the before/after goes on the acceptance page.
9. **Cut or shrunk:** 52.4 not built; kit pieces end by a dither only; the far selection keeps its nominal view.

## 7. Decision log

- 2026-12-05: plan proposed from the survey; no owner decision yet.
- 2026-12-07 (owner, after phase 50): impostors are a dedicated part of 52 (model → impostor band → far voxels a tier, cells under an impostor not drawn, the band by the plant's size); realistic tree sizes beside the Basic Kit tree; the far keep rule for props (D1151) put to the owner at the re-read. §2c. The plan is still not approved.

- 2026-12-09 (owner): a quick item 52.0b added after the opening: Intel integrated GPUs start at low (the device rule put the floor GPU at medium), and the demo scene's ~3 fps measured and its cause named.

- 2026-12-09 (owner): the demo scene is the look's test scene beside the bench (§5), opened in place (the owner: it exists only to test the engine; a copy wastes disk), hand-over cameras on it from 52.0, retaken by every look item and at the close.

- 2026-12-09: §2d written (the lead's re-read at main 5e20e6ac, `~/.cache/thirdlight-phase52/work/plan/reread.md`): the
  demo is a 2 m bake with mesh rings, cover species carry `coverDistance`, kit pieces have no rank or fade, the far
  cache is at format 5, fog's window is filled from level 0.

- 2026-12-09 (the reviewer's call; a fresh Fable agent, the owner's delegate: the owner answers no plan question this
  phase and its answers to §6 stand as his): plan **APPROVED with changes**, followed as written
  (`~/.cache/thirdlight-phase52/work/plan/review-verdict.md`). §2c built into 52.1–52.3: plants and stamped models
  draw past the detail ring through the mesh rings (model → impostor or last level → far voxels), their cells left
  out of levels 1–2 by the derive below a resolved `propCellsLevel` (R2: run time, no far-cache step); an object's
  end by its size and the tier's far error (no stored field; "a large tree hands to cells sooner" cut: it would mean
  cells at 45 m); on worlds baked to 0.5 m or 1 m no band (cut at the level-0 edge of the one mask). The demo tuned
  as it is (2 m bake, mesh rings; no bake change, even as a bench placement). 52.4 not built (the costliest item, for
  a layout neither the demo nor the default world draws). 52.5 shrunk to a distance dither in the piece material.
  52.6 shrunk to the ground's colour (no cover geometry past the ring; a species' `coverDistance` capped by the
  tier's reach). Old 52.7 (the far selection's real view) cut to a sentence on the design page. D1151 built as V2
  (format 5 → 6) in a new 52.7 with a stop rule. A 20 m tree made by code in 52.0; one fog picture with level 0 held
  back. Seven checks and the phase run; 60–88 h. 52.0b and §5's demo paragraph unchanged (a line added to 52.0b's
  proof). For the acceptance page: trees and props as models or impostors to about 190 m; forests past 200 m (D1151);
  grass ends at the ring, the ground keeps its colour; terrain still swaps whole between rings; low on Intel graphics
  and the demo's frame rate. Approval commit on `phase-52`; §1–§6 are the contract from it. D-block D1300–D1349.

- 2026-12-09 — 52.0, defaults chosen, owner to confirm (item agent): the GPU measure reads seven draw rings inside
  the categories (no budget row); stamped scene models and ground cover, unmeasured before, read inside `plants`; the
  tall bench tree is a 20 m conifer (crown 4–20 m, 6 m across, 45 % leaf mask, 730 / 146 / 8 triangles, `impostorSize`
  0.1, 0.008 a m²); the hand-over cameras' poses as `HANDOVER_CAMERAS`; "level 0 held back" is a page switch
  `?voxelDetail=held` (bench only).

- 2026-12-09 — 52.0b, defaults chosen, owner to confirm (item agent): the device class `integrated` split: Intel's
  integrated graphics are `intel-integrated` → low, Apple and AMD APUs stay `integrated` → medium; Intel Arc stays
  discrete → high. The demo's cameras are bench data a run places and deletes (a fixed-rig camera object and a
  timeline each, cut to by an engine signal: no script published into the project).
- 2026-12-09 — the lead, default chosen, owner to confirm: production's backend (thirdlight.service) has held the demo
  since 00:33 (the owner's open session); a fresh backend's claim is refused (`ownership_conflict`) and releasing it
  needs production's token in ~/thirdlight, which this run may not touch. The phase goes on with the town and the bench
  forest; the lock is checked again before each look item and the demo's takes and frame are taken once it is free
  (at the latest after the close's deploy restart); 52.2 keeps a bench switch for today's cut so the demo's "before"
  can be pictured on the branch. The check's two reds were this item's own stale expectations (the cover run's new
  ids L69, L72; a medium test on an Intel device): fixed, `check --failed` green.
- 2026-12-09 — 52.1, defaults chosen, owner to confirm (item agent): the band share 0.1 (`DRAW_FADE_BAND_SHARE`, the
  last tenth of an end); `propCellsLevel` a voxel tier table (`PROP_CELLS_LEVEL_BY_TIER`, 3/3/3), read by nothing yet;
  the fade time and cover's thinning share moved to project-model unchanged (0.25 s, 0.6) so the resolver composes them;
  a mesh's cover (no world) keeps its rule's own distance; the read ring and fine fade reported for 16 m chunks and a
  0.5 m bake; the editor's bench page keeps its own level-ring setter.

## 8. Progress

| Item | Status |
|---|---|
| 52.0 | DONE 2026-12-09 on the town (e2ba5290+; check green 07b8bab8+): GPU by ring (low L0 2.3, mesh rings 0.5, pieces 0.9, coarse 3.4–3.8 ms), L69–L73, a 20 m tree, 132–633 of 1,681 props drawn by neither to 81.5 m, D945 superseded, no fog hole; the demo's takes wait (production holds it, §7) |
| 52.0b | part done 2026-12-09: Intel integrated GPUs start at low, Apple and AMD keep medium (e7050ff5; manual, reference); check green; the demo's frame not measured: production holds it (§7), taken when free |
| 52.1 | built 2026-12-09 (1567d67a+; the lead's check to come): `resolveVoxelWorld` answers a `draw` block (every §2a row, `propCellsLevel` 3, the band's end, fade 0.25 s and band 0.1, pieces' and cover's reach the detail ring, `objectDrawEndM`); the cut, plants, cover's cap, fine fade share and level hysteresis read it; redefinition check owns every name; no look change |
| 52.2 | not started |
| 52.3 | not started |
| 52.4 | not built (the reviewer, §7) |
| 52.5 | not started |
| 52.6 | not started |
| 52.7 | not started |
| 52.8 | not started |
| 52 close | not started |

## 9. Results

### 52.0

Work folder `~/.cache/thirdlight-phase52/work/52.0/` (`progress.txt`, `measure/` the headroom JSON and logs, `pics/`
the hand-over takes, `forest-tall/` and `fog-hole/` the light-shots takes, `tree-facts.json`, `demo-trees.json`).
2026-12-09, 01:37–03:20 UTC, uptime 18 d; the host shared (1-minute load 2–8, highest during the medium runs).
Commits `e2ba5290`, `7611313d`, `fb2d6b99`, `16d4e499`, `10223953`.

**three.js.** npm's newest is 0.187.0, the version pinned: nothing to assess, no update. **Disk.** `df -h /`: 95 G,
70 G used, 22 G free (77 %). **Slow list** (29 files), once, two parts, 10 G scope, 6 workers, `TL_UNIT_SET=slow`:
6 files 77 tests green 204 s; 23 files 244 tests green 146 s.

**The GPU measure by ring** (built). `GPU_PASS_RINGS` (project-model, beside the categories): `level0`, `meshRings`
(levels 1–2 and their seams), `pieces`, `fineBricks` (far nodes to the fine top), `coarseBricks` (every coarser far
draw), `stamped` (the large plants' copies and the stamped scene models), `cover`; `GPU_PASS_RING_CATEGORY` puts each
in a category, and a registered pass carries its ring (`gpu-pass-hides.ts`). `measureGpu(…, { by: 'ring' })` hides
one ring a window (benches: `headroom --gpu-by ring`, `light-shots --gpu-by ring`); hiding a category still hides its
rings. Default chosen: stamped scene models and ground cover, which no category measured, are read inside `plants`
(so `plants` is not comparable with 51b's). No budget row added. Tests: `gpu-pass-hides`, `gpu-measure` (rings read
apart inside their categories, absent rings listed), `voxel-chunk-view` (level 0, the node and its seam hidden apart),
`voxel-far-view` (coarse and fine apart; a group made while hidden starts hidden), `stamped-draw-cut`, `cover-view`.

**Per-ring GPU ms** (headroom, town orbit, WebGPU 1280 × 720, one round a run, 5 interleaved repeats; ms with the
interquartile spread; "br" below the run's resolution):

| run | level0 | meshRings | pieces | coarseBricks | stamped | cover | resolution |
|---|---|---|---|---|---|---|---|
| low ring A | 2.26 ± 1.03 | br (0.20) | br (0.59) | 3.37 ± 0.19 | — | — | 0.69 |
| low ring B | 2.34 ± 0.14 | 0.49 ± 0.44 | 0.89 ± 0.54 | 3.78 ± 0.21 | — | — | 0.37 |
| low, meadow orbit with the bench cover | br (0.82) | br (0.26) | br (0.65) | ≥ 1.84 ± 0.14 | — | ≥ 2.33 ± 0.97 | 0.17 |
| low, bench forest (20 m tree), forest-inside | 1.12 ± 0.14 | br (−0.33) | — | 0.92 ± 0.20 | 0.65 ± 0.12 | — | 0.21 |
| medium ring A (60 Hz, 7 G) | br (4.19) | br (1.69) | br (3.04) | 7.48 ± 1.29 | — | — | 4.95 |
| medium ring B | ≥ 7.25 ± 4.18 | br (0.80) | br (0.13) | ≥ 3.87 ± 1.27 | — | — | 1.21 |

Low by category between the two ring runs (same hour): near ≥ 3.94 ± 0.72, far ≥ 3.12 ± 1.07, shadows ≥ 1.49, post
≥ 1.28, fluids br (51b's: near 4.25, far 3.11, shadows 1.83, post 1.13). Shares of near at low (ring B): level 0 about
63 %, the mesh rings 13 %, pieces 24 %; the far category is all coarse bricks on the town (fine bricks absent: no fine
node drawn at low). Medium: shares only, unverified on target hardware; run B unusable (its frame was past the cap
with no ballast, load 7.8). The forest-ring camera's measurement read nothing (no frame past the cap at the most
ballast); not hunted. The frame intercept moved 9–35 ms while the rings held: host noise.

**Hand-over cameras** (L69–L73, `HANDOVER_CAMERAS`; the list's bound 104), taken alone, low, opened
(`pics/{day,cover,cut}`):
- L69 stamped-prop cut. Sees: the stand from 43 m east, 45 m up, over the roofs: a sphere-crowned tree, a small tree
  and a rock as models, one dark green block. Wrong: the stand's west half (past 45 m) is not drawn at all: no
  model and no cells (the band below). Sure: medium (part of the stand is under a roof).
- L70 level-1 edge. Sees: the town down the street from 130 m east, 20 m up. Wrong: no seam seen at 128 m; a pale
  box floats on the valley floor about 300 m off (not traced). Sure: medium.
- L71 mesh rings' end. Sees: the town from 190 m north. Wrong: the back rows' roofs turn into rounded far-brick
  blobs past the middle (the hand-over at 192 m); the same pale box. Sure: high.
- L72 cover edge. Sees: the meadow's clumps thinning toward the houses. Wrong: none ending in a line; no bare band
  past 40 m is plain at this angle. Sure: medium.
- L73 street's far end. Sees: the row's sills, beams and logs near, plain fronts farther. Wrong: nothing; the eye
  stands over a lot's fence row, not the street's middle. Sure: medium.

**Trees.** The tall tree (`bench-tall-tree.ts`, made by code): a 20 m conifer, crown 4–20 m, 6 m across; three
levels 730 / 146 / 8 triangles (trunk and tiers of branch cards; the last two crossed cone cards), `tree_COL` a
12-triangle box to the crown, no hidden face (trunk open at its foot, cards from the bark out); one 20 × 20 PNG leaf
mask in the file (45 % opaque speckle; compressed with the project's textures on import), bark a colour; the GLB
68,852 bytes. Its stamp: 32 whole cells (trunk), 1,293 partly covered, 69 of them at half cover or more, mean 0.18.
`impostorSize` 0.1 (about 170 m at 720 rows), 0.008 a m², spacing 8 m (`--forest-tree tall`; 5,080 trees on the
bench square). The Basic Kit tree: 718 / 318 / 120, 192,056 bytes, the kit's 256 px KTX2 atlas; 3.7 × 5.1 m; stamp 24
whole, 160 partial (93 at half or more), mean 0.58. The demo's (read from `vegetation-trees-dressing.glb`, 8,552,296
bytes, read only): Spruce_01 13.6 m (4.3 × 4.5 m), Spruce_02 10.4 m, Pine_01 15.0 m (7.0 × 6.5 m), Pine_02 11.5 m;
four levels each (Spruce_01 6,436 / 2,572 / 964 / 290). Tall-tree forest pictures (`forest-tall/`, low): inside,
the models read as tall stippled conifers to the reach; past it every tree is a pale grey-green pillar of cells
about a metre wide (the crown's cone lost), at 45 m and at 100 m. Sure: high.

**The both-or-neither band** (`prop-cut-band.ts`, unit-tested): 1,681 props every 2 m on an 80 × 80 m stand, the
camera 1.7 m up walking 48 m across the level-1 node edge, low's reach 45.25 m and rings (one focus, the previous
choice's hysteresis). Walking: drawn by neither 132 / 387 / 633 props a step (min / median / max), out to 81.5 m
(36 m past the reach); by both only a prop exactly on the reach (1). Level 0 held: none by neither, every prop
drawn (49–961) also by its cells. L69 shows the neither band.

**D945** traced: not a ring seam. L37 has read 0 specks and no dotted line since 49h's close (D1052's guard on the
widened derivatives, "lines on far grass"), in 51's and 51b's packs and at fb2d6b99 (67 level-0 and 89 level-1 chunks
as before). Set superseded (→ D1052).

**Fog hole** (`fog-hole/`, the far bank, L66's camera and fog-far-300, low): default against `?voxelDetail=held` (a
bench switch built here: every world's level 0 held as past the detail speed; 0 level-0 chunks drawn). Not seen:
with no level-0 chunk the density window is not made, the far fog is not cut, and it draws the bank to the eye
(coarser, a box edge or two in the near part). The partial case (a window made from a few chunks with level 0
narrower than its box) is not pictured. Sure: medium.

**Staging** after every run: the 3,056 region files of the 8 km world byte-identical to 51b's close list; the tall
tree's folder gone. **The demo's cameras: not taken** (handed on, §8).

**The pale box** in L70 and L71 (and in 51b's L14 and L16, among the town's back rows): the bench's floating L-shaped
room (`bench-rooms.ts` `L_ROOM`, plaster, 9 × 4 × 9 m, 24 m over the town at x 33–41, z −15 to −7), built by the day
run's camera behaviour with `ctx.voxels` at run time (`--rooms off`) and never written to the world: bench data, not a
product defect and not a staging leftover; no D-row.

**Demo** (2026-12-09, second item agent): the cameras are built and not taken. `DEMO_CAMERAS` (`scene-cameras.ts`,
unit-tested: ten poses, two a hand-over: the cut at 45 m, the level-1 edge, the mesh rings' end, cover's end, a stand
of spruces and pines; each aimed at a ground point read from the world's plant tiles) and `run.mjs scene-shots`
(the project used in place: registered and taken over on a fresh backend, the cameras placed as fixed-rig objects
with one timeline each played by an engine signal, deleted after; the start still with the game's camera; `--measure`
for the frame). Not taken: the production backend (pid 1952014) holds the demo since 00:33 and a takeover from a
live owner is refused (`ownership_conflict`); releasing it needs production's admin call. The demo's 1,775 voxel files
and its 1,801 project files hash the same before and after the try.

### 52.0b

**The device rule** (`quality-device.ts`): the class `intel-integrated` (Intel vendor, not an Arc or Xe-HP
architecture) starts at low; `integrated` (Apple, an AMD APU naming itself one) keeps medium; the rule's line names
the class (`WebGPU, intel gen-12lp: intel-integrated GPU → low`). Tests: `quality-device` (Iris Xe gen-12lp and
Xe-LPG and gen-9 low, Arc A770 high, Apple and AMD Radeon Graphics medium), `quality-control` (the adapter's level
from an Intel device low, from an Apple device medium as before). The manual (`debugging.md` device list,
`features/lighting.md` tiers, `guides/lighting.md`) and the MCP reference (`tool-docs.ts`, generated `mcp-tools-2.md`)
follow; a register row. **The demo's frame at low and at medium: not measured** (production holds the demo: §9
52.0's demo paragraph); `scene-shots --measure` is the run (presented frames, the profile's page, simulation and job
threads and their spans, the GPU by category and by ring).

### 52.1

**What reads the block now** (`ResolvedVoxelWorld.draw`, project-model `voxel-draw.ts`, composed once from the
constants where they are owned: voxel `stream-ring.ts` the rings, scales, hysteresis and `PROP_CELLS_LEVEL_BY_TIER`,
`far-field.ts` the error and the nominal view, `far-fine.ts` the hold and fade share, project-model `scatter.ts`
cover's 40 m and its 0.6 thinning share, `voxel-draw.ts` the fade time and band share):
- the stamped models' cut (`stampedDrawReach` = `draw.detailM`; it called `worldLevelRings` itself before);
- the large plants (their reach is the cut's, `StampedDrawCut.reachOf`; the bench switch's far reach `meshRingsReach` =
  `draw.meshRingsEndM`);
- ground cover: `CoverView.setReach` once a frame from the adapter (`coverReach` = `draw.coverReachM` of the species'
  world at the level drawn); `CoverGpu` plans each species to `coverReachOf(coverDistance, reach)`, the nearer of its
  own (absent 40 m) and the world's, and plans again when the reach changes;
- the fine fade: `farFineFade` takes the share, the far field's view carries `fineFadeShare` from the resolved `far`
  (whose error, hold and share are the block's);
- the level hysteresis: `worldLevelRings` takes the block's `levelHysteresisM` (streamer, structure grids,
  `applyWorldRings`);
- the read ring: the streamer's `detailReadReach` and the block's `readRingM` are one function
  (`detailReadReachCells`);
- not read yet (their consumers are 52.2, 52.3, 52.5): `propCellsLevel`, `bandEndM`, `objectDrawEndM`, `fadeBandShare`,
  `piecesEndM`. The fade time is the copies' `COPY_LEVEL_FADE_S`, the same constant (moved, value unchanged).

**The table per tier, as resolved** (`voxel-draw.test.ts`, a world with no distances of its own; metres):

| | low | medium | high |
|---|---|---|---|
| load / unload | 192 / 224 | 192 / 224 | 271.5 / 316.8 |
| collision | 33.9 | 48 | 67.9 |
| detail ring (level 0; cover's reach; pieces' end) | 45.25 | 64 | 90.5 |
| level 1 edge | 128 | 128 | 181 |
| mesh rings' end (= the plant band's end, `propCellsLevel` 3) | 192 | 192 | 271.5 |
| level hysteresis | 8 | 8 | 8 |
| far error (px, 720 rows over 60°) | 8 | 4 | 3 |
| baked 0.5 m hold | 156 | 156 | 156 |
| fine fade, 0.5 m bake (start–end) | 78–156 | 155.9–311.8 | 207.8–415.7 |
| read ring, 0.5 m bake, 16 m chunks | 125.25 | 144 | 170.5 |
| cover thinning from (share) | 0.6 | 0.6 | 0.6 |
| fade time / band share | 0.25 s / 0.1 | same | same |
| object end by size | 77.9 m a metre of height, within 45.25–192 | 155.9 m a metre, within 64–192 | 207.8 m a metre, within 90.5–271.5 |

A 1.5 m bush ends at 116.9 m at low; a 5 m and a 20 m tree reach the rings' end at every tier.

**Fog window**: the detail ring is at least the density window's corner reach at each tier's defaults; at low and
high they coincide exactly (45.25 m, 90.5 m), medium has 18.7 m to spare. A scene or level with a smaller ring goes
under it (not refused: a scene's own distance).

**Looks**: none changed on any world known. The cover clamp changes a species only where its `coverDistance` passes
its world's detail ring (45.25 m at low): no species in the engine's packs, the benches sets one, nor do the demo's meadow, shore
and rocky dressings (the plan's re-read, read only): they draw 40 m as before. A scene whose own level 0 resolves under 40 m (with its collision ring and
hysteresis) now ends its default cover there; cover is made only for level-0 columns anyway.

**Tests**: `voxel-draw.test.ts` (new: the table at each tier; the streamer's far view equals the block; a scene's
own level 0 and a level's own entry move the detail ring, cover's reach and the pieces' end together; the band's end
by `propCellsLevel`; an object's end by size; `coverReachOf`; the fog window corner); `stamped-draw-cut.test.ts` (the
cut, the plants' reach of the world and cover's reach are the block's detail ring at every level and a scene's own
level 0; the mesh rings' end); `voxel-cover.test.ts` (through the real cover view: a species' 20 m draws to 20 m, 500 m
to low's 45.25 m, absent 40 m, a 32 m scene ring clamps the default, another world's reach does not touch it);
`check-redefinitions.test.mjs` (each owner file defines its family's names; a second definition anywhere is a copy);
`voxel-world.test.ts` (the far view's share, `levelVoxels`' `propCellsLevel`). The build's redefinition check finds no
second copy of any of the 19 names. Slow-list files over the touched code run once, green: far-world, roof-mesher,
stream, far-fine, workspace voxel-far-fine, structure-grid.

