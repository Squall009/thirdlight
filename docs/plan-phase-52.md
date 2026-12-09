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
- 2026-12-09 — 52.2, defaults chosen, owner to confirm (item agent): the mask is `NearCoverWire.levels` (a byte a chunk,
  255 none), sent with or without a far field; the derive's rule is one predicate (`propCellsOpenAt`: level 0, or
  below `propCellsLevel`) read by the open rows, the prop form and the shader entry, derived data v44; a stamped
  model's end by size from its node's bounds, a plant's not yet (no height on the page: the band's end); a page with
  no mask cuts by distance as before; the bench switch `?propCells=level0` (Play, passed from the editor page) gives
  the old cut and cells from level 1.
- 2026-12-09 — the lead: 52.2's check ran out of disk twice (the shared host's other projects' builds took the last
  free gigabytes mid-run): the first stopped at once, the second gave 1,079 files passed and 4 red with ENOSPC in their
  answers (an export's writes, an import's quota of free space); `check --failed` passed each alone. Not called green:
  the phase run is the whole proof; the lead's own work folders were trimmed (old phases' takes).

- 2026-12-09 — 52.3, defaults chosen, owner to confirm (item agent): the swap is decided on the CPU a plant at a time
  (the reviewer's check 2: the copies' selection pass serves every set and has no binding to a world's mask, so the
  mask stays 52.2's CPU twin); a flip is carried to the GPU as a presence word in the copy's pools (float 14, the page's
  clock in seconds, signed: in or out) and the share gone (presence and end, 6 bits) rides in the copy's state beside
  its levels (levels now 5 bits: 30 a group); the draw ANDs it into the one dither in the view only (shadows stay whole
  until the copy is listed nowhere); a plant's end is its model's level-0 box height times the copy's scale against the
  tier's far error, measured across the ground; the model's own cull level is left out for plants (`keepLastLevel`);
  a world the page has no mask for keeps the cut by distance with no fade and no end; plants only, stamped scene models
  are still cut whole.

- 2026-12-09 — 52.3 (second part), defaults chosen, owner to confirm (item agent): stamped scene models take the
  plants' band on the CPU, a model at a time (`StampedDrawCut`: its place against the mask and the plants' presence
  word, `copyGoneSteps` for the share gone; on level 0 no end); a fading model is drawn by **fade copies** (the shared
  dither's `FadeVariants`, `fadeCopy` and `objectFade`: `part-fades.ts`), its own parts out of the scene and their
  static batch meanwhile (a batch's one draw cannot carry a fade per object); a copy **casts no shadow** (the model's
  shadow is off while it fades; where it leaves for its cells they cast at once); a multi-material, skinned or
  instanced part cannot fade and is drawn whole until it is cut; a fade variant is held while its part is held (a
  second fade builds no program) but **is not precompiled** (the first fade of a material builds its program in that
  frame); the render graph keeps a stamped model's LOD's last level (`setKeepLastLevel`) only where the page has a mask
  for its world; the GPU "before" is `?propCells=level0` (the cut before 52.2, plants cut at the detail ring), not
  52.2's head (a second build and forest placing: about 35 minutes, not spent).
- 2026-12-09 — the lead: 52.3's check was red in one file (`adapter.test.ts`: an empty scene reported a container):
  the stamped models' fade group stood in the scene with nothing fading; it now joins the scene only while a copy is
  drawn (`PartFades.attachTo`); `check --failed` green.

- 2026-12-09 — 52.5, defaults chosen, owner to confirm (item agent): the pieces' end is measured across the ground from
  the camera (as the plants' copies), not from the streamer's focus; the band is the shared share (0.1: 40.7–45.25 m at
  low); the term is `endBandGone` in `@thirdlight/shared` (the copies' end by size now reads it too, the same steps);
  the end reaches the surface's tinted piece copies (`VoxelPieceTint.setEnd`, two uniforms) once a frame through the
  page's levels bridge (`VoxelDrawnLevels.setPiecesEnd`); **shadows keep the pieces whole** (the material's shadow mask
  is its own: the static shadow maps are cached for every view); a world with no resolved draw thins nothing.

- 2026-12-09 — 52.6 (first part), defaults chosen, owner to confirm (item agent): the tint is a table block
  (`COVER_TINT_BLOCK`, the table's eleventh: rgb the cover's mean colour, a = whole metres of the material's own cover
  reach + its share below 1), read twice more a near pixel (its two materials); the ramp is the cover's own thinning
  (`1 − coverShareSteps` from the cover's reach × 0.6 to its reach, the reach the nearer of the material's own and the
  world's `coverReachM`, a surface uniform), so tint plus clumps kept is the share at every distance; the far colour
  (palette, meshes, fine bricks' flat and textured reads) takes the whole share; the tints reach the surfaces with the
  pieces' end (`setDrawEnds(of, coverTints)`), written only when the map is a new one.

- 2026-12-09 — 52.6 (second part), defaults chosen, owner to confirm (item agent): the colour is what a species' model
  draws, not the stamp's mean reading: the stamp's picks (`stampColourPicks`), each triangle of the drawn level reading
  the texel under its UVs' middle (`modelDrawnAlbedo`; the tail's largest level, 128 px at most), because the kit's
  cover plants share one atlas whose mean turned the far ground khaki (first take); the share is density (at most one a
  spacing²) × what the drawn level hides seen from above (its triangles projected on the ground, not its box: the box
  gave the meadow a share of 1 and grey hills, second take) × mean scale², capped at 1; conditions are not weighed;
  the reach is the farthest species' `coverDistance`, the world's reach capping it in the shader. One function for
  Play and the Scene view (`coverTintsOf`, each host its own reads); the tints arrive when read (none before);
  `?coverTint=off` is the bench switch (Play passes it). The shrink scales each copy by the same ease the share thins
  by (`coverFadeSteps`), in the view only (cover casts no shadow). Large plants' stamp colours read the same shared
  atlas by its mean: not changed here.
- 2026-12-09 (the reviewer's call; a fresh Fable agent, the owner's delegate, on 52.6's pictures): the cover tint is
  **kept only where the view grazes the ground**. From 12 m up the tint drew a pale band at about 40 m and turned
  facing hills grey-sage (a duller world and a new line: it goes); at eye height it joined the meadow into one field
  (it stays). The tint weight on the near and far paths is multiplied by `1 − smoothstep(0.05, 0.35, N·V)` (one pure
  function on `ScalarOps` beside `coverTintSteps`, the edges code constants, nothing stored); if a band still shows
  from above, the upper edge goes to 0.25 once. For the acceptance page: "Ground past the grass takes the grass's
  colour only at shallow view angles; seen from above or on facing hillsides it keeps its own green."

- 2026-12-09 (52.7; default chosen, owner to confirm): the far hold share is 4 of 15, the share nearest the covered
  volume over 50.5's five crowns at 2 m and 4 m (5 by raw volume, nearly equal); the stop rule was not met (the bench
  forest reads as a wood at 300 m for the 20 m tree; the town's far pictures and far cache bytes unchanged), so V2
  stays: far cache format 6, D1151 fixed. For the acceptance page: far trees past the models are pale rounded shapes,
  lighter than the models in front of them.
- 2026-12-09 — the lead, default chosen, owner to confirm: production still holds the demo (15 h, the owner's open
  session). 52.8 tunes at low on the town and the bench forest (both trees); the demo's takes and frame are taken
  right after the close's deploy restart releases it, on the merged engine, against 52.0b's plan (no "before" on the
  demo: it was never free during the phase), and are read for the acceptance page.

- 2026-12-09 — 52.8, default chosen, owner to confirm (item agent): 52.1's draw values stand at every tier
  (`propCellsLevel` 3/3/3, fade 0.25 s, band share 0.1, cover's reach the detail ring): low's frame holds the plants to
  the rings' end (plants 0.6–1.3 ms, frame GPU 9–11 ms at the 30 Hz cap), and fades are the owner's to fly. The bench's
  20 m tree keeps its crown at a distance (its mask's clear texels at alpha 70) and draws its impostor from about 155 m
  (`impostorSize` 0.15). D1300 (cut-out mips lose coverage) open.

- 2026-12-09 — the close-fix agent, default chosen, owner to confirm (the review's findings, §9 "52 close"): (1) an
  object's end by size reads its box's largest extent, not its height (a 1 m fence 40 m long ends where a 40 m object
  would); (2) the band's end at `propCellsLevel` 3 is the unload ring plus half a chunk's diagonal (235 m at low and
  medium, 328 m at high), not the load ring: walking away, a mesh node stays drawn while its chunks stay resident and
  its cells are left open, so a model ended at the load ring left a ring of trees drawn by neither; the mask cuts the
  models where the far field takes over, so walking forward nothing changes; (3) on level 0 a stamped model keeps its
  last level whatever its own cull level: level 0 draws no face for its cells, so its cull there would open a hole
  nearer the camera than a coarser chunk that keeps the model (a dense clutter's small models draw to level 0's edge);
  (4) a copy set's level chain longer than 30 draws its first 30 and is named once in Problems (`copy_levels_limit`);
  (5) Intel's integrated "Arc Graphics" (Xe-LPG, Xe2-LPG) starts at low, an Arc A- or B-series card at high: the
  adapter's architecture decides first, the card's model number only without one.

- 2026-12-09 — the close's picture-fix agent, default chosen, owner to confirm (§9 "52 close", the four worse
  pictures): E17 and E18's green lake is low's water, not a 52 regression (bisected to e7050ff5, the device rule the
  owner set: this host's editor now starts at low, where water blends its bed untinted); low's water look is left as it
  is (a look change on every low lake is the owner's to see, not a close fix), and D1301 stays open on it. L55's row
  is run to run (one commit takes it both ways); D1302 stays open on the mesh rings' glow against the far palette's.
  D1303's stalls did not repeat: the host's. No code changed.

- 2026-12-09 — the demo's after-deploy agent, defaults chosen, owner to confirm (§9 "52 after the deploy: the
  demo"): the takes are kept as 960 × 540 JPEGs (the bench's PNGs are about 0.9 MB each; disk); the takes are read from
  the runs after the far cache's rebuild (the first ones drew no far field); the frame is measured at the start view
  only; the owner's ~3 fps, not reproduced in Play on this host's Iris Xe, is filed with what was measured (D1304) and
  the far field's flat sheet and dropped pass at low as their own row (D1305); neither is fixed here.

## 8. Progress

| Item | Status |
|---|---|
| 52.0 | DONE 2026-12-09 on the town (e2ba5290+; check green 07b8bab8+): GPU by ring (low L0 2.3, mesh rings 0.5, pieces 0.9, coarse 3.4–3.8 ms), L69–L73, a 20 m tree, 132–633 of 1,681 props drawn by neither to 81.5 m, D945 superseded, no fog hole; the demo's takes wait (production holds it, §7) |
| 52.0b | part done 2026-12-09: Intel integrated GPUs start at low, Apple and AMD keep medium (e7050ff5; manual, reference); check green; the demo's frame not measured: production holds it (§7), taken when free |
| 52.1 | DONE 2026-12-09 (1567d67a+; check green 6a94f513): `resolveVoxelWorld` answers a `draw` block (every §2a row, `propCellsLevel` 3, the band's end, fade 0.25 s and band 0.1, pieces' and cover's reach the detail ring, `objectDrawEndM`); the cut, plants, cover's cap, fine fade share and level hysteresis read it; redefinition check owns every name; no look change |
| 52.2 | DONE 2026-12-09 (91a0e394+): one mask (`NearCoverWire.levels`); levels 1–2 leave prop cells out below `propCellsLevel` (derived v44); models and plants draw where their chunk's level leaves cells open; neither 132/387/633 → 0; L69 whole; `?propCells=level0` the before; check: 1,079 files passed, 4 hit the host's full disk (ENOSPC), each passes alone |
| 52.3 | DONE but the demo 2026-12-09 (d1a10218+, bba59b1d+): plants and stamped models one band: last level/impostor kept, end by size dithered, node-edge swap faded 0.25 s; pictures (forest both trees, L69, L28, E30) as 52.2 but impostors past 155 m; `plants` at low 0.5–2.0 ms (before 0, the cut at the ring); check green (an empty fade group fixed); demo held |
| 52.4 | not built (the reviewer, §7) |
| 52.5 | DONE 2026-12-09 (42e99a28+): the piece material dithers kit pieces out across the ground over the last tenth of `piecesEndM` (40.7–45.25 m at low) and draws none past it (shared `endBandGone`, the copies' end too; shadows whole); unit by kept-pixel counts; L73 alone and L11 opened (far sills, a balcony, fence posts stippled); demo held; check green (9ebd58c5) |
| 52.6 | DONE 2026-12-09 (0a47aa7c, ef5aa55e–9c4a54ae; grazing only 29d6007b+): ground past cover tinted toward its drawn colour as clumps thin, only where the view grazes (1 − smoothstep(0.05, 0.25, N·V)); clumps shrink to nothing; from 12 m the band and grey hills gone, a faint paler patch on far flat ground left; L72, L25 kept; check green |
| 52.7 | DONE 2026-12-09 (9d7ea320): coarse prop cells carry their mean coverage, drawn at share 4 (nearest the covered volume over the five crowns); far cache 6 (staging rebuilt, 355 MB); far mesh looks fixed; the forest reads as a wood at 300 m for both trees, town's far pictures unchanged: stop rule not met, D1151 fixed; check green (09efd900) |
| 52.8 | DONE 2026-12-09 (0f2696e3+): 52.1's values stand at every tier (pcl 3, 0.25 s, band 0.1, cover the ring): low holds plants to 192 m (plants 0.6–1.3 ms, frame GPU 9–11 ms); town rings as 52.0's; bench 20 m tree keeps its crown (D1300: cut-out mips lose coverage), impostor 0.15; L69–L73 opened; L5's softer hill not bisected; demo held |
| 52 close | done 2026-12-09: review (1 MUST, 7 SHOULD fixed; notes to the roadmap); check green; phase run at 727d1ebc 5,565 s (8 forest/far-fog pictures retaken alone, the forest's limit raised); read 75 as before, 15 expected, 8 better, L55 worse (D1302), L69–L73 hold; D1301 low's water; acceptance-52 with 51b; demo after the deploy |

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


### 52.2

Work folder `~/.cache/thirdlight-phase52/work/52.2/` (`progress.txt`, `pics/` the takes, `far-before.sha`). Commits
`91a0e394`, `cc2888fc`, `6076f32f` and this one. The demo: production still holds it (`ownership.json` state `owned`,
pid 1952014): no demo takes.

**One mask.** `NearCoverWire.levels` (voxel `chunk-batch.ts`) replaces `levelZero`: a byte a storage chunk, the level the
near field draws it at (0, 1, 2; `NEAR_LEVEL_NONE` 255 where it draws none), as `cells` is laid out, not eroded; built
from the drawn nodes (a level-L node fills its 2^L chunks), or from the chunks sent where a world has no mip levels
(all 0). It is now sent with or without a far field (the cut needs it everywhere). Its readers: the far liquid's
level-0 test (`FarCover.levelZero`, its texture made from `levels === 0`; unchanged look), and the CPU twin
`FarCover.levelAt` (page metres → level or null), reached through `VoxelWorldDraws.farOf(world).cover`,
`drawnLevelsOf(draws)` → the scene adapter's new `voxelLevels` option (Play's game page, the Scene view's viewport) →
`StampedDrawCut` and `VoxelPlants`.

**The derive rule** (R2). One predicate, role-traits `propCellsOpenAt(level, propCellsLevel)`: level 0, or any level
below `propCellsLevel`. `openRolesAt(level, propCellsLevel)` reads the near rows there (the near and far rows differ
only in the bodies drawn only far: the prop role; a test holds it), `propForm` gives the level-0 form (no body; whole
box undrawn where it blocks) and `shaderEntry` no entry; the neighbourhood carries the level (`propCellsLevel`, set by
`fillNeighbourhood`), the derive job carries it (`DeriveInput.propCellsLevel`), the mip levels send it
(`StreamMips.setPropCellsLevel`: nodes of a level whose rule flips derive again), the streamer takes it from the
resolved draw block (`applyWorldRings`, `worldStreamer`: 3 at every tier). Light coverage and occupancy of a coarser
level's prop cells were already 0 and stay so (a test compares them at pcl 1 and 3): light, the sun heights, the walk
and collision read cells (level 0's derive, the far bricks), not the levels' meshes. **Derived data version 43 → 44.**
Levels from `propCellsLevel` up, and level 0, derive byte for byte as before (tested).

**The cut.** `modelDrawnAt(level, dist, end, propCellsLevel)`: on level 0 always; on a level below `propCellsLevel`
while inside its end; never where the cells draw (a level at or above it, or none). A stamped model's end by size is
`objectDrawEndM` of its node's bounds' height (cached once its mesh arrived; unknown: the band's end). Plants read the
same rule per plant at its foot, out to the band's end (no height on the page: their end by size is 52.3's, where the
copies' models are). A world the page has no mask for is cut by distance at the detail ring (as before).
**Bench switch** `?propCells=level0` (Play; the editor page passes it on): the cut by distance and prop cells from
level 1 up — today's look before 52.2. The stamped models' counts now name the level each stood on (`levels`).

**Proof (unit).** `prop-cells-level.test.ts` (a real mip tree and derive under the world rules): a trunk at levels 1
and 2 with the level at 3 has no face in its cells, no trunk material in the shader data, and the ground and base
surfaces are byte-identical to the same ground with no trunk (the ground under the trunk closed); at pcl 1 it draws.
`stamped-draw-cut-levels.test.ts` (real `chooseLevels`, a real `ChunkDrawBatcher`'s near cover, a real `FarCover`,
`StampedDrawCut` through `applyStampedCut`): 966 trees 20 m tall walked across the level-1 node edge at low, one focus,
a second focus 60 m aside, level 0 held back: drawn by neither 0 and by both 0 at every step, every tree a model; a
0.5 m model ends at its end by size (neither past it, never both); a near-only world (no mip levels) cuts at the
level-0 edge and the far field keeps the cells; the bench switch keeps the band. `chunk-batch.test.ts` (the levels
wire, no far field), `voxel-plants-draw.test.ts` (plants follow the mask and its changes; no mask: the reach),
`stream-levels.test.ts` (a running streamer told pcl 3 then 1 derives every node again, each equal to a fresh derive
told the level; the same level twice derives nothing). Slow files over the touched code run once, green:
stream-levels, derived, mesh-cases, roof-mesher, case-forms, kit-pieces, world-host, stream, structure-grid,
stream-speed, far-world.

**The band again** (`prop-cut-band.ts`, the same stand and walk as 52.0, 1,681 props, low): the cut by distance
(before) drawn by neither 132 / 387 / 633 a step to 81.5 m (as 52.0), with a second focus 482 / 804 / 1,039 to 124.6 m;
held, both 49 / 469 / 961. The mask (after): neither 0 and both 0 at every step walking, held and with the second
focus; every prop a model (all stand inside the mesh rings).

**Pictures** (light-shots on staging's town, low, WebGPU 1280 × 720 at its cap, one placing a run with two ways:
`before` = `?propCells=level0`, `after` = default; `pics/{cover,forest-kit,forest-tall}/{before,after}/`, all opened):
- L69 (`cover-stand-cut`). Before: the stand's west props missing, 4 of 10 cut on level-0 chunks (the neither band).
  After: all 10 models (every one on a level-0 chunk), nothing missing. Wrong: nothing seen. Sure: high.
- L28 (`cover-stand-far`, 150 m, 45° down). Before and after the same: the stand a pale speck of far-brick cells among
  the town's far-field roofs. The camera is so high that the near field draws one chunk (`l0 1`): all 10 props stand
  on chunks the far field draws (level none), so the models are cut and the bricks' cells show: exactly one, as the
  rule says. Wrong: nothing new. Sure: medium (a speck).
- Forest, Basic Kit tree, L57 (`forest-ring`). Before: the edge row past 45 m as dark blocky cell trees. After: the
  same row as the kit's models (trunks, round crowns; 235 plants drawn), no cell tree under any. Past the models, up
  the valley side beyond the mesh rings, the far bricks' specks as before. Sure: high.
- L61 (`forest-inside`). Before: models to the reach, blocky cell trees behind them. After: models all the way to the
  wood's back rows (391 drawn), no blocks. Sure: high.
- L58 (`forest-100m`). Before: the wood's edge row as blocky cells. After: the edge row and the rows behind it as
  small models (161 drawn) to the mesh rings' end, then the far bricks' specks up the hill: the hand-over at about
  192 m is a change from models to specks (no fade; 52.3, 52.7). Sure: high.
- L59 (`forest-300m`). Before and after the same: every tree past the mesh rings, far-brick specks (0 drawn, 601 on
  the far field's chunks). Sure: high.
- Forest, the 20 m tree (`--forest-tree tall`), the same four cameras. `forest-ring` before: pale grey-green pillars of
  cells; after: the conifer models (168 drawn), crowns and trunks. `forest-inside` before: models near, pillars behind;
  after: models throughout (282). `forest-100m` before: a row of pale pillars; after: the trees as models, but at 100 m
  and more they are bare trunks with faint crowns (the model's farther levels: the crossed cone cards nearly vanish
  at this size) — an impostor's job (52.3). `forest-300m`: the same both ways (far specks). Sure: high.
What shows past the cut: models to the mesh rings' end (at low about 192 m on the ground), then the far field's
specks; plants end only there (no end by size for plants yet, no fade). The pale box of 52.0 is not in these frames.

**Staging**: the 3,056 region files of the 8 km world byte-identical before and after the three runs (and to 51b's
close list); every bench placement taken out by its run's own undo. Staging stopped.

**Cost**: not measured (no GPU run in this item). The plants read now reaches to the band's end: the plant tiles read
and the copies drawn grew (forest-ring at low: 1,550 plants listed against 601, 235 drawn against 0) — the `plants`
share is 52.3's and 52.8's to measure.

**For 52.3**: (1) a plant's end by size needs its model's height where the copies' path knows it (the page's plants
have none); (2) the tall tree's last levels read as bare trunks at 100 m, so the impostor matters there more than the
fade; (3) a high camera (L28) has almost no near field (the load ring's height), so its plants are cells whatever the
band: the band is a ground-level thing; (4) at low the level-2 mesh draws almost nothing on the town (`l2 0` in every
take), so `propCellsLevel` 2 versus 3 changes little at low (52.8).


### 52.3

Work folder `~/.cache/thirdlight-phase52/work/52.3/` (`progress.txt`, `build.log`). Commits `d1a10218` (code, tests),
`6ed7608f` (design page, manual) and this one. The demo: production still holds it (`ownership.json` state `owned`, pid
1952014): no demo takes, no demo counts.

**The check first** (the reviewer's part 4, check 2): the copies' selection pass (`copy-rows-select.ts`) reads only the
table's pools and its selection data; a set has no world, and the mask is a world's (the far view's `FarCover`), so
the pass cannot read a copy's level. The cut stays on the CPU a plant at a time (52.2's `modelDrawnAt` over
`FarCover.levelAt`); the GPU gets what the CPU decided.

**How the band works now, end to end** (low): a plant whose foot's chunk is drawn at level 0, 1 or 2 (below
`propCellsLevel` 3) and within the band's end (192 m) is a copy in its species' set; the levels 1–2 meshes leave its
cells out (52.2). In the set its model keeps its levels by screen size (the shared rule, hysteresis, the 0.25 s level
cross-fade), its own cull level left out (`keepLastLevel`, instancing.ts), the impostor its last level where the
species has `impostorSize` (and is baked within the `impostors` entry; past it the last model level and the
`impostor_budget` line, unchanged from 50.4). The selection ends each copy at `objectDrawEndM` of its model's height
× its scale (the source's `ScatterBand` → the set's `CopyDrawEnd` → four selection floats, `SELECTION_F32` 28 → 32),
across the ground, and thins its last tenth by the dither; past it the copy is listed nowhere. When the mask flips a
plant's chunk (cells take over: a node to the far field or to a level at or above `propCellsLevel`), `VoxelPlants`
keeps it in the copies with a negative presence word (float 14 of its pools' row: since-time + 1, seconds of
`performance.now()`, the clock the selection's new `now` uniform reads) and the selection thins it out over 0.25 s
while its cells, opaque, draw under it; the world is looked at again when the fade is done and the plant leaves the
copies. A plant whose cells give way comes in with a positive word, from nothing to whole over 0.25 s. A flip in the
middle of a fade starts from where it had come (no jump). The share gone is kept in the copy's state (bits 10–15) and
the row draw keeps a pixel only at or past it on the shared dither (`copy-rows-draw.ts`, the view; level fades as
before). `?plantsFar=`, `PLANTS_FAR_URL_PARAM`, `farthestLevel` and the `|farthest` twin rule are gone (scatter-host,
adapter-frame, Play's query list, the light-shots `--ways` example).

**Proof (unit; counts).** `plant-band.test.ts` (new; the real plants, stored scatter and copies sets, then the
selection's CPU reference over each set's own rows: its copies' floats, switches and end), 50 plants every 5 m from 5 to
250 m, low's mask (level 0 to 45.25 m, 1 to 128, 2 to 192, the far field past it), trees with three levels at the
default screen sizes and a cull level at 0.045:

| Tree | switches (m) | model's cull | listed by level, impostor from 120 m | listed by level, no impostor | end |
|---|---|---|---|---|---|
| Basic Kit size, 3.7 × 5.1 m | 98, 261 | 174 m (left out) | L0 19, L1 4, impostor 15 | L0 19, L1 19 (the last kept past 174 m) | 192 m |
| 20 m tree, 6 × 20 m | 291, 777 | 518 m | L0 23, impostor 15 | L0 38 | 192 m |

Every plant past 192 m is cut (its cells); none listed at or past the end. A 1.5 m plant ends at 116.9 m: none
listed past it, whole to 105.2 m, thinning from there. A flip (nodes from 150 m to the far field): the 9 plants
150–190 m stay copies with a negative word, share gone 0 at the flip, 40–60 % at half the fade time, listed nowhere at
its end, out of the copies at the next look; the nearer plants never carry a word; flipped back, the 9 come in at
all-gone, half at half-time, whole (level 0) at the end; the plants count none coming or leaving after. Changed tests:
`copy-rows.test.ts` (the state's new fields), `voxel-plants-draw.test.ts` (the switch's tests gone; the mask's draw
block), `lighting-cameras.test.ts` (the `--ways` example). Run green with every test file of the modules changed (30
files, 246 tests: copy rows, copies, instancing, stored scatter, cover rows, impostor, plants, stamped cut, view cull,
wind reach, see-through, lights, the bench forest and cover). No stored WGSL digest covers the copies' select or row
draw (none retaken); the row draw adds no texture.

**What it means for the trees** (arithmetic on the engine's rule: an impostor or level switches where the model's
level-0 sphere covers the share of a 50° view): the bench's 20 m tree (`impostorSize` 0.1, sphere 10.9 m) switches to
its impostor at about 233 m, past low's and medium's band end (192 m): at low and medium it draws its level 0 (730
triangles) all the way to 192 m and hands to cells there with no impostor between (high's band, 271.5 m, shows it from
233 m). The bench's "about 170 m at 720 rows" (`bench-forest.ts`) is the tree's height over a 60° view, not the
engine's rule. The Basic Kit tree's levels switch at 98 and 261 m. For the impostor to show inside low's band the
tall tree needs `impostorSize` ≥ about 0.13 (52.8's choice; the species' own field).

**Not done (handed back)**: the picture pairs (bench forest, both trees, L57, L58, L61, E30, two angles, before = 52.2's
after takes), the `plants` GPU share and draw count at low before and after, the stamped scene models' fade in time
and their kept last level (they are still cut whole by the render graph's cut set; their cull level stands), the demo's
counts and takes (held). **Motion unverified.**


**Second part** (a second item agent; `progress.txt`, `far-before.sha` / `far-after.sha`, `pics/` in the same work
folder). Commits `bba59b1d` (code, tests), `47374c63` (design page, manual) and this one. The demo: production still
holds it (`ownership.json` state `owned`, pid 1952014): no demo takes or counts. The check was not run (the lead's).

**Stamped scene models in the band.** `StampedDrawCut` keeps, for each stamped model of a world the page has a mask for,
its place (its chunk drawn at a level below `propCellsLevel`) and a presence word (the plants' `copyPresenceWord`, now
read by both through `copyPresenceAt`, moved to `copy-rows-rule.ts`): a flip of its place starts a fade in or out over
the world's `fadeS` from where the last had come; a model seen first takes its place at once. The share gone is the
plants' own `copyGoneSteps` (presence, and off level 0 its end by size or the band's end, the last `fadeBandShare`
dithered across the ground). Gone whole: cut (the render graph's cut set, as before); partly: `fades` → the render
graph's `setFades`, whose fader (`part-fades.ts`) draws each part of the model as a copy wearing its material's fade
variant on the shared dither (`FadeVariants`, `fadeCopy`, `objectFade` from `dither-fade.ts`: no new pattern), the part
itself out of the scene and its batch while it fades. The models drawn under a mask are `keepLast` → the render graph's
`setKeepLastLevel`: their LODs pick among their levels without the empty cull level, so a model past its own cull
distance inside the band keeps its last level. A world with no mask (or `?propCells=level0`) keeps the cut by distance,
no fade, its cull size standing.

**Proof (unit; counts).** `stamped-band.test.ts` (new; a real render graph, its real fader, one stamped model under a
stand-in mask answering one level): a 20 m model on a level-1 chunk at 100 m whose node goes to the far field is whole
at the flip, drawn only by its copy at half the fade time (fade term 0.5, the mesh out of the scene), at the fade time
cut with no copy and no fade term (`fades` empty after); flipped back, from gone to 0.75 at a quarter, flipped out again
there it leaves from where it had come (0.75, then 0.875 an eighth later), whole and listed after the fade; level 0
never fades it. A 1.5 m model walked from the detail ring to the band's end: whole to 0.9 of its end (116.9 m at low),
drawn only by its copy with its share gone the distance into the last tenth, nowhere from its end on. A model of two
levels culled at 40 m: level 0 at 10 m, level 1 at 30, 45, 100 and 170 m inside the band (kept past its cull), cut past
the band's end; without a mask its cull stands (nothing drawn at 44 m) and nothing is kept. `stamped-draw-cut-levels
.test.ts`'s walk now reads each step once its fades are done (the cut looked at again a fade time later): neither and
both 0 at every step as before. Run green with the tests of every changed module (26 files, 225 tests: render graph,
stamped cut, plants, copy rows, LOD switch, dither fade, static merge, occlusion, see-through and the rest that import
them). Slow-list files over the touched code: none import the render graph, the cut or the fader.

**Pictures** (light-shots and the picture set on staging's town, low, WebGPU 1280 × 720 at its cap, all opened;
`pics/forest-kit/{before,after}/`, `pics/forest-tall/after/`, `pics/pack/`; before = 52.2's after takes):
- Forest, Basic Kit tree, L57 (`forest-ring`). Sees: the edge row and the wood behind it as the kit's models, the far
  bricks' specks up the slope. The same frame as 52.2's after, tree for tree (the kit tree's levels switch at 98 m and
  its end is the band's end, so nothing in this view reaches the kept level or a dither). Wrong: nothing new. Sure: high.
- L58 (`forest-100m`). Sees: the rows as small models to the mesh rings' end, then specks. Same as 52.2's after: the
  models' end at the band's end is a thin tenth whose dither does not read at this size, the hand-over to specks as
  before. Wrong: models to specks is still a change of look at about 192 m (52.7). Sure: high.
- L61 (`forest-inside`). Sees: models throughout, as 52.2's after. Sure: high. L59 (`forest-300m`, the second far angle):
  specks, as before. Sure: high.
- The way `?propCells=level0` of the same run (the GPU "before") draws the pre-52.2 look: the edge row past 45 m as dark
  blocky cell trees, as 52.2's before takes.
- Forest, the 20 m tree with `impostorSize` 0.15 (its switch at about 155 m at low). L57: near trees as models with
  their crowns, the mid rows as near-bare trunks with thin crown cards, the back rows as impostors (darker, fuller
  cones). L58: a row of near-bare trunks to about 155 m with solid dark impostor cones among and behind them (40
  impostors in view); 52.2's after had only the trunks. L61: models throughout (24 impostors at the back). L59: specks.
  Wrong: **the model's far levels and the impostor do not match**: past about 100 m the model's crown cards nearly
  vanish while the impostor beside it is a full dark cone, so a row reads as trunks and trees mixed (the crowns' look at
  distance, not the band; 52.8's `impostorSize` and the tree's levels). Sure: high.
- L69 (`cover-stand-cut`). Sees: all 10 stamped props as models (every one on a level-0 chunk; `fading` 0), the same
  frame as 52.2's after. L28 (`cover-stand-far`, the second angle): the stand a pale speck of far-brick cells, all 10 cut
  (level none), as before. Sure: high (L28 medium, a speck).
- E30 (`impostor-handover`). Sees: the kit tree at 35 m as its model and as its impostor, the impostor slightly darker
  and softer, trunk and outline whole: unchanged from 50.4. Sure: high.
- None of the takes holds a stamped model in a fade or past its cull distance (the town's stand stands on level 0 at
  L69 and in the far field at L28): **the stamped models' band is proven by the unit tests only. Motion unverified.**

**Staging**: the 3,056 region files of the 8 km world byte-identical before and after the three runs (and to 52.2's
after list); every bench placement taken out by its run's own undo; staging stopped.

**GPU and draws** (`plants`, low, 30 Hz cap, each run alone in a 10 GB scope, five rounds; before = `?propCells=level0`
in the same placing):

| Camera | before: plants ms, copies drawn | after, Basic Kit tree: ms (spread), listed / drawn, triangles | after, 20 m tree, impostor 0.15 |
|---|---|---|---|
| L57 `forest-ring` | absent (0 copies) | 0.88 (0.15), 235 / 197, 80,646 (L0 45, L1 152) | 1.96 (0.55), 168 / 140, 73,808 (L0 101, impostors 39) |
| L58 `forest-100m` | absent (0 copies) | 0.50 (0.04), 161 / 157, 51,126 (L0 3, L1 154) | 1.28 (0.47), 110 / 101, 44,610 (L0 61, impostors 40) |

The first round at `forest-ring` was a warm-up outlier both times (5.44, 8.13 ms; the median leaves it). The frame held
its cap meanwhile (windows' mean 33.3 ms). The 20 m tree costs about twice the kit tree for fewer copies: its level 0
(730 triangles) is drawn to its impostor's switch. Stamped models: none on the forest (the town's stand is 10 props).

**For 52.5–52.8**: (1) the fade copies are the shared dither's per-object path, which 52.5's kit-piece end can read the
same way only for placed meshes (pieces are instanced: its own shader term, as the plan says); (2) a stamped model's
shadow is off while it fades and its first fade compiles a variant in its frame (no precompile): if 52.8's tuning sees
a hitch at the level-1 edge, the fader's variants want the precompile gate; (3) the tall tree's crown at distance and
its impostor disagree (above): 52.8 chooses `impostorSize` with that in view; (4) the second angle for the forest
cameras was taken from the list's own forest cameras (L61 beside L57, L59 beside L58) and L28 beside L69: no camera was
added to the list.


### 52.5

Work folder `~/.cache/thirdlight-phase52/work/52.5/` (`progress.txt`, `pics/` the takes and crops, `far-before.sha` /
`far-after.sha`). Commit `42e99a28` (code, test, design page, manual) and this one. The demo: production still holds it
(`ownership.json` state `owned`, pid 1952014): no demo takes.

**The term** (three-adapter `voxel-piece-tint.ts`): the surface's tinted copy of each kit piece material (the material
every piece draw wears) ANDs `ditherKeep(piecesGone(end, share))` into its mask, where `piecesGone` is the pixel's
distance from the camera across the ground (`positionWorld.xz − cameraPosition.xz`) through `endBandGone` (new,
`@thirdlight/shared` `end-band.ts`, over `ScalarOps`: whole before `end × (1 − share)`, linear to gone at `end`, gone past
it). The copies' end by size (`copyGoneSteps`) now calls the same function (its steps unchanged). The end and share are
two uniforms of the surface's `VoxelPieceTint` (`setEnd`), set once a frame from the world's resolved `piecesEndM` and
`fadeBandShare` (`adapter-frame.ts` `cutStamped` → `VoxelDrawnLevels.setPiecesEnd` → `VoxelWorldDraws.setPiecesEnd`);
with no resolved draw the end stays at 1 km past any ring (nothing thins). The shadow pass keeps the piece whole
(`maskShadowNode` the material's own mask, or none). No texture, no new program per value, no rank, thinning, table or
LOD change. `VoxelWorldDraws` stays at 80 members (its liquid helper moved out to a function).

**Proof (unit; `voxel-piece-end.test.ts`).** The CPU twin (`endBandGone` on numbers against `ditherThresholdAt`, the
CPU form of the shared threshold) counts kept pixels of a 64 × 64 block at low's resolved end (45.25 m, share 0.1):
4,096 kept at 0 m and at the band's start (40.725 m), 0 at the end and 20 m past it, 45–55 % half-way, never more
kept a step farther across the band; with no end known all kept at 10 km. The real tinted material built to WGSL: the
dither and one discard in its fragment program, the same program digest for two ends (a uniform); a material's own mask
kept in the test and used alone for its shadow, a mask-less material's shadow mask a constant true; a plain material
untouched. Run green with every test file of the changed modules (31 files: copy rows, plants, stamped band and cut,
cover, dither fade, texture units, piece batches, kit pieces, adapter, chunk view, decals and paint digests, shared).
No stored WGSL digest covers the piece program (none retaken); `voxel-texture-units.test.ts` green (the pieces add no
texture). Slow-list files over the touched code: `voxel-light-volume-glow` green once (no other imports them).

**Pictures** (picture set on staging's town, low, WebGPU 1280 × 720 at its cap, opened; before = 52.0's L73 and 51b's
pack L11; crops enlarged and diff masks in `pics/`):
- L73 (`street-far-end`, taken alone: `pics/l73/`; 141 level-0 chunks as 52.0's). Sees: the street from its west end,
  near fronts with their beams and sills, the fence and pond, the far houses at the detail ring. Against 52.0's take the
  frame is the same but at the ring: the right-hand houses' balcony, window frames and the fence posts at their feet are
  stippled thin (a dither, about 41–45 m), the log house's window pieces down the left row gone; nearer pieces whole.
  Wrong: little shows at this angle (the street's far end past 45 m is level-1 mesh, which never had pieces); a take
  with L11 first held level 0 smaller (91 chunks) and is not a before/after pair (`pics/pieces/L73…`, kept as a
  caution). Sure: medium (a thin band at 1280 × 720; the dither under the upscale is motion's).
- L11 (`house-60m`, the second angle: the fronts from 60 m back and 40 m up). Sees: the town from above; the fence posts
  and the wooden house's sills at about 41–45 m across the ground stippled, farther pieces gone, nearer ones whole.
  Other changes from 51b's take are not this item's: the bench fog hollow is not placed in a pictures-only run, and the
  far-right roofs are meshes now where 51b had far bricks. Wrong: none from the pieces. Sure: medium.
**Motion unverified** (the stipple's crawl under the temporal upscale is the owner's to fly).

**Staging**: the 3,056 region files of the 8 km world byte-identical before and after (to 52.3's after list); the
pictures runs place nothing outside their own undo; staging stopped; raw takes deleted.

**For 52.6–52.8**: (1) at low the pieces' end equals the fog window's corner and cover's reach: the three end together
at 45.25 m; (2) a camera high over the town (L11) ends pieces by horizontal distance, so a roof under a high camera keeps
its eaves to 45 m across the ground whatever its height; 52.8 may prefer a 3D distance if the owner sees a line.


### 52.6

**First part** (item agent; work folder `~/.cache/thirdlight-phase52/work/52.5/`). Commit `0a47aa7c`. Not finished: the
second agent's list is below.

**Built** (three-adapter `voxel-cover-tint.ts`, `voxel-surface.ts`): the material table's cover tint block; the near
program (level 0 and the mesh rings) mixes its blended albedo toward the two materials' cover colours by
`coverTintSteps` (share × the clumps thinned away at the pixel's distance across the ground from the camera), before
the wetness; `farColour` (the far palette, far meshes, the fine bricks' flat read) and the fine bricks' textured albedo
take the whole share. The world's cover reach is a surface uniform set each frame from the resolved draw with the
pieces' end; with no tints written every material's share is 0 (no change). No texture: the block is in the table's
storage buffer (`voxel-texture-units.test.ts` green); the near program reads two table entries more
(`voxel-surface.test.ts`: 14 → 16 buffer reads). No stored WGSL digest covers the surface or far programs.

**Proof so far (unit; `voxel-cover-tint.test.ts`)**: none inside 0.6 of the reach, the whole share at it and at 50, 192
and 2,000 m, never less a step out; tint plus the share of clumps kept equals the share at every 0.25 m from 0 to 60 m;
past the reach the near twin and the far colour both equal ground × (1 − share) + mean × share; a species of 20 m tints
from 12 to 20 m; the cover plan's rings end at the species' reach capped by the world's (20, 40 → 40, 500 → 45.25 m at
low) with no share kept at it or past it (no clump drawn past the reach); the block's texels read back (colour, reach
10,000 m with the share to a thousandth); a surface writes a map once. The three-adapter fast set green (176 files).

**Left** (for the next agent): (1) the tints' source: the dressing's cover species' mean colour (the stamp's own
reading, project-model `modelColourSources` → `stampColourPicks` → `materialMeanAlbedo` → `modelStampAlbedo`, over the
species model's bytes and its mapped material's texture, decoded on the page by `decodeKtx2Rgba`), the share from the
species' density × footprint (1 − e^−Σ), the reach the largest of the species' own distances; computed by the host
where the cover table is made (`game-page.ts` `voxelCoverTable`, editor `kit-pieces.ts` / scene voxels) and handed to
`drawnLevelsOf(draws, tints)` so `setDrawEnds` passes them; (2) cover's shrink to nothing at the reach (today it thins
by count only, to none at the reach); (3) design page §3 *Ground cover* and the manual with the visible behaviour;
(4) pictures L72, L25 and a second angle, before (52.0's L72, 51b's L25) and after, clumps and triangles recorded.

**Second part** (item agent, 2026-12-09; commits `ef5aa55e`, `8809f25e`, `b43f4556`, `2aa856b6`, `9c4a54ae`). Built:
the tints' source, project-model `voxel-cover-tint-source.ts` (`voxelCoverTints`: a covered material's colour the
species' drawn colours weighed by share, share Σ density × top-down footprint × mean scale² capped at 1, reach the
farthest `coverDistance`; `modelDrawnAlbedo`, `modelFootprintM2`), read by three-adapter `voxel-cover-tint-reads.ts`
(`coverTintsOf`, one function the game page and the Scene view call with their own reads: the build's verified bytes
and mip parts, the backend's asset routes; `CoverTintsHeld` hands the map to `drawnLevelsOf`); the texture read shares
the material means' tail read (`tailRgba`). The shrink: `coverFadeSteps` (the end band, factored out of
`coverShareSteps`) scales each cover copy in `rowsPlacement` by its distance across the ground, the reach per draw
(`CopyRowDraw.shrinkReach`), the view only. Bench switch `?coverTint=off` (Play passes it); bench take `cover-edge-b`.

**Proof (unit)**: `tests/voxel-cover-tint-source.test.ts` (the kit's real GLBs): a meadow of grass and flowers tints to
their colours weighed by share, a large species never read, a material without cover none, a model that does not read
leaves the others; two plants sharing one atlas (grass, reeds) each read their own columns (0 and 1 red where the mean
is 12/32); the top-down footprint (a unit square 1 m², the grass tuft under a third of its box); the share's rule and
cap. `tests/voxel-cover-tint-reads.test.ts`: the KTX2 tail handed to the transcoder (a valid KTX2, disposed), the tint
its level's colour, a failed decode its factor, a late older read dropped, the switch. `voxel-cover-tint.test.ts`:
scale 1 to the band start, 0.5 mid-band, 0 at and past the reach (20, 40, 45.25 m), never growing; past the screen
share the share kept equals the scale. Play and the Scene view build the tints by the same call (structural: no
browser test). Fast sets of three-adapter, game-host, editor viewport/voxel-world and the cover benches green; no
slow-list file imports the touched code.

**Pictures** (staging's town, the cover run, low, WebGPU 1280 × 720 at its cap, opened; before = the same run with
`?coverTint=off`, the shrink on in both; `~/.cache/thirdlight-phase52/work/52.6/pics/final/`). Clumps / triangles in
view (cover rows, both ways alike): L72 6,112 / 74,518; L25 6,271 / 77,240; `cover-edge-b` 3,924 / 31,328.
- L72 (`cover-edge`). Sees: the meadow along its diagonal, clumps thinning toward the houses. Against before, the ground
  just past the cover's end and the strip at the houses' feet turn from saturated green to the clumps' sage, so the line
  where the grass ends is softer; the hills a little duller. Wrong: the far hills (the same grass material) lose some of
  their green. Sure: medium (the band is 40 m off at a grazing angle).
- L25 (`cover-meadow`). Sees: the meadow and the road; near clumps unchanged; the hills slightly duller sage. Wrong:
  none new. Sure: medium.
- `cover-edge-b` (bench take, 12 m over the meadow). Sees: before, the clumps from above read as the ground's own green
  and end with no visible line; after, the ground past about 40 m and the hills are a lighter, greyer green than the
  near carpet: a soft band the tint itself makes. Wrong: from above the tint shows where the cover ends (the clumps'
  drawn colour is paler than the ground's texture, and from above little of the ground is hidden). Sure: high. For the
  owner: keep, weaken (a share factor), or tint only at grazing views.
- No whole frame changed in exposure (the sky and roofs identical). The first way of a run holds fewer level-0 chunks
  (112 against 189) as 52.5 saw; the cover's 40 m is inside both. **Motion unverified** (the shrink's crawl at the
  band is the owner's to fly).
Earlier takes (not kept): the atlas-mean colour turned the far ground khaki; the box footprint gave share 1 and grey
hills; both fixed before the takes above.

**Staging**: the 3,056 region files of the 8 km world byte-identical before and after (equal to 52.5's after list);
every bench placement undone by the run; staging stopped; raw takes deleted. The demo is held by production (owned):
no demo take.

**Grazing only** (item agent, the reviewer's call in §7; commits `29d6007b` and the next). Built: the tint weight on the
near and far paths × `1 − smoothstep(0.05, 0.25, N·V)` (`coverGrazeSteps` over `ScalarOps` beside `coverTintSteps`, on
the shared `smoothstepSteps`, `falloff.ts`; the edges `COVER_GRAZE_FULL_NV`, `COVER_GRAZE_NONE_NV`), N the surface's own
normal (the one the lit normal is bent from: the texture sets' normal would speckle the ramp), V toward the eye: the
near program and mesh rings per pixel, far meshes per vertex, fine bricks per hit (both marches). The far palette has no
view (the coarse bricks bake it): drawn face-on, untinted. Nothing stored; texture units and table reads unchanged. The
upper edge was 0.35 first; from 12 m a paler band still showed behind the houses, so it went to 0.25 once (the rule).
**Proof (unit)**: the factor 1 at N·V ≤ 0.05, 0.5 midway (0.15), 0 at ≥ 0.25, never rising; tint plus clumps kept is the
share at every 0.25 m at N·V = 0; at N·V = 1 the far colour and the near past the reach are the untinted ground; the
shared steps equal `smoothstep` between differing edges. `voxel-cover-tint`, `voxel-surface`, `falloff`, the far
shading tests and both cover-tint test files green.
**Pictures** (the same run as above: staging's town, the cover run, low, WebGPU 1280 × 720 at its cap, before =
`?coverTint=off`; `~/.cache/thirdlight-phase52/work/52.6/graze/final/`, the 0.35 take as `after035-*`; all opened).
- `cover-edge-b`. Sees: the hills and the slope behind the town the before's green (top third unchanged, mean change
  under 1 of 765); the pale band behind the right-hand houses gone (it was still faint at 0.35). Wrong: on the far flat
  ground left of the brick tower (grazing from 12 m, about 100 m off) a faint paler patch stays; the pond's floor a
  shade paler. Sure: high for the band and hills, medium for the patch (seen in a 2× crop, hard in the whole frame).
- L72 (`cover-edge`). Sees: the strip at the houses' feet keeps the sage of the first take (a softer line where the
  grass ends); the hills now the before's green. Wrong: none new. Sure: medium (the strip is thin at eye height).
- L25 (`cover-meadow`). Sees: the meadow's far edge at the houses' feet a little paler, as in the first take; the hills
  no longer dulled. Wrong: none new. Sure: medium.
Motion unverified. Staging: every bench placement undone by the run; the 3,056 region files byte-identical before and
after; staging stopped; raw takes deleted.

### 52.7

Item agents (two; the first cut by a usage limit). Work folder `~/.cache/thirdlight-phase52/work/52.7/`. Commit
`9d7ea320` (code and docs). Built as §3 V2: voxel `far-hold.ts` (`MIP_FAR_HOLD_SHAPE`, `farDrawnFill`,
`farDrawnValue`), the mip's far kind in `voxel-mips.ts`, `FAR_CACHE_FORMAT` 6 (reads 6 only), derived data v45.

**Readers (the reviewer's check 4).** Every reader of a coarse level that draws or stands on a prop cell reads it
through `far-hold.ts`: the far bricks' cell block above level 0, the far floor's tops, the derive's neighbourhood at a
level that draws prop cells, and the far mesh's looks. The last one was found by the readers' test: a whole layer of
leaf cells held under the share over stone gave all 841 upward ground vertices of a level-1 far mesh the leaf
material; fixed (0 leaf, stone only). Light and collision read prop cells at level 0 only (derived-data's light term
and the chunk bodies), where a cell's shape is its own coverage; the liquid and gas channels and the fine bricks build
from level-0 cells. `far-hold.test.ts` (5 tests), `crown-mips.test.ts`, `role-traits-prop.test.ts`.

**The hold share: 4 of 15** (`tools/voxel-bench/far-keep-share.test.ts`). Chosen as the share whose drawn volume
(cells drawn × their size) is nearest the covered volume (each level-0 cell's coverage summed), as a share of each
crown's own volume, summed over 50.5's five crowns at 2 m and 4 m; the test fails if the constant is not that best.
Error by share: 1: 165.5, 2: 21.8, 3: 10.9, **4: 7.09**, 5: 7.13, 6–15: 8.4–10.0. Weighted by raw volume (the largest
crown weighs most) it would be 5; 4 stands as the plan's measure.

**Crown table** (coarse cells drawn, of those the crown passes through; "before" is the rule before, 4 of 8 at half
cover, counted in the same test on the same stamps; every passed cell is now held, at least one step):

| Crown (0.5 m cells, covered volume) | 1 m before → after | 2 m | 4 m |
|---|---|---|---|
| made shell, cover 14 (376, 351) | 61 → 94 of 122 | 3 → 9 of 38 | 0 → 0 of 11 |
| filled ball, cover 14 (902, 842) | 118 → 142 of 161 | 14 → 20 of 39 | 1 → 2 of 11 |
| Basic Kit tree (184, 117) | 11 → 28 of 46 | 0 → 2 of 12 | 0 → 0 of 8 |
| card tree, cards cut to half (248, 147) | 36 → 52 of 64 | 4 → 4 of 16 | 0 → 0 of 12 |
| dense tree (192, 137) | 12 → 36 of 52 | 0 → 4 of 16 | 0 → 0 of 12 |
| 20 m tree, cards under half (1,325, 267) | 0 → 64 of 288 | 0 → 0 of 80 | 0 → 0 of 24 |

The made crowns match 50.5's table exactly (61/3/0, 118/14/1); the Basic Kit tree stands at another placement here
(184 cells, before 11/0/0; 50.5's 185 cells 12/1/0). One 20 m tree alone draws nothing at 2 m; in the bench forest
(8 m spacing, scale 0.8–1.25) the crowns meet and the stand is drawn at 300 m (below): the summed coverage of
neighbouring crowns in one coarse cell reaches the share (inferred, not counted).

**Formats.** A format-5 cache is refused ("far cache format 5, expected 6: built again"), built again whole by the
backend on open, equal to a first build byte for byte, the world's region files unchanged (`voxel-far-gas.test.ts`);
older formats and 7 refused (`voxel-far-fine`, `voxel-far-liquid`). Build, lint, check-docs, generators (no diff), the
29 test files of the changed modules (172 tests) and the slow files over the far cache and mips (far-world, far-fine
×2, far-liquid-channel, voxel-fluid-formats, large-plants-km, case-forms, derived, stream-levels) green.

**Staging's far caches** (built again by the backend on the first far read, about 26 min): `far` 422,177,656 B
(format 5 as found) → 355,089,764 B (format 6); features 30,764 → 31,471, slice 828,615 → 829,289, town 217,053 →
217,405. The 67 MB drop is not the rule: a fresh format-5 build of the same world at the same revision (a5cc6b51) is
355,089,764 B and equal to the format-6 one file for file (457 files) but `far.json`. The town at rest holds no partly
covered prop cell, so the rule changes none of its far data; the found cache carried slack from incremental edits.

**Pictures** (staging, low, WebGPU, 1280 × 720; `light-shots --only forest-100m,forest-300m,forest-1km`, the tall
tree with `--forest-tree tall`, as the befores' `light-shots.json`; the same 30 strokes and plant counts before and
after; `pics/before-*`, `pics/after-*`, all opened):

- Tall tree, 300 m (`before-tall/forest-300m.png` → `after-tall/forest-300m.png`). Sees: before, a hillside of grass
  with scattered small specks; after, the slope covered by rows of tree shapes to the ridge: **a wood**. Both vanish
  with the voxels hidden (`*-voxels-hidden.png`): the far cells draw them. Wrong: the crowns are pale mint, rounded
  columns ("pills"), no conifer outline, much lighter than the models' dark green. Sure: high.
- Tall tree, 100 m. Sees: the near rows as models (trunks, dark crowns) in both; behind them before only specks, after
  the pale crowns from about the models' end on, filling the slope. Wrong: a colour step at the hand-over (dark models
  in front of pale cells); one camera's still, motion unverified. Sure: high.
- Tall tree, 1 km. Sees: before, the forest's square is bare grass; after, a speckled grey-green patch where the wood
  stands. Wrong: reads as ground texture more than trees. Sure: medium.
- Kit tree, 300 m. Sees: before, sparse small dark specks; after, more and larger dark-olive clumps over the same
  slope, a thin wood. Wrong: none new. Sure: high.
- Kit tree, 100 m. Sees: the models in front the same; behind them more and fuller far crowns than before. Wrong:
  none new (its settle took 64 s against 20 s before; the host's load not separated). Sure: high.
- Kit tree, 1 km. Sees: before nothing; after a faint texture on the far slope. Wrong: none. Sure: medium.
- The town's far pictures L5, L16, L17, L18 (`pictures --only`, `pics/after-town/`). Against a format-5 before taken on
  a5cc6b51 the same afternoon (`pics/before-town-f5/`): the same in each (L5 266 pixels off by more than 8 of 256,
  L16–L18 under 60, all in noise). Against 51b's pack: L16–L18 the same; L5's left hillside rock patches are softer
  than 51b's, the same in the format-5 before and with `coverTint=off` (`pics/L05-crop-tintoff-over-51b.png`): a change
  from before this item, not its own. Sure: high (the far cache is the same bytes).

**Stop rule: not met.** The after at 300 m reads as a wood for the 20 m tree, and the town's far pictures do not change
(the same far cache bytes, the same pictures as the format-5 before). D1151 fixed. Staging: every bench placement
undone by the runs; the 3,070 region files byte-identical to `regions-before.sha`; its far caches left at format 6;
staging stopped; uncited takes deleted.

### 52.8

Item agent, 2026-12-09, 15:40–17:40 UTC (uptime 18 d, 1-minute load 2–3 through the runs). Work folder
`~/.cache/thirdlight-phase52/work/52.8/` (`progress.txt`, `measure/` the headroom JSON and logs, `forest-kit/` and
`forest-tall/` the light-shots takes and JSON, `pics/` the hand-over set and `L05-crop-now-52.7-51b.png`). Commit
`0f2696e3` (bench) and this one. The demo: held by production (§7), not opened.

**Values chosen (default chosen, owner to confirm): 52.1's stand at every tier**; no table entry changed.
`propCellsLevel` 3 / 3 / 3; fade time 0.25 s; band share 0.1 (low: the pieces' band 40.7–45.25 m, the plant band's end
172.8–192 m); cover's reach the detail ring (45.25 / 64 / 90.5 m). Why: at low the forest's frame holds plants to the
rings' end (below: plants 0.6–1.3 ms, frame GPU 9.2–10.9 ms against the 33.3 ms cap, the ballast's room 42–46 ms), so
the plan's fall-back to 2 is not needed; at low level 2 draws almost nothing on the town (`l2` 0–1 in every take), so 2
against 3 would change little there; the fade time and the bands are motion questions stills cannot settle (§5) and are
left to the owner's flight; cover's 40 m default sits under low's ring, which is the fog window's corner.

**Bench data** (`0f2696e3`): the tall tree's leaf mask keeps its clear texels at alpha 70 of 255 (under the cutoff), so
its mean alpha (0.60) stays over 0.5 in the imported texture's mips: its crowns no longer thin to bare trunks from about
60 m (D1300). The stamp reads the cutoff, so its cells and 52.7's crown table are unchanged (`far-keep-share`,
`bench-tall-tree` green; a new test: the mask cuts at 0.45, its mean is over the cutoff). Levels 730 / 146 / 8
triangles, one 20 × 20 PNG mask in the file (compressed on import), bark a colour, the GLB 68,852 bytes as before. Its
species' `impostorSize` 0.1 → 0.15: the impostor from about 155 m, inside low's and medium's band (at 0.1 it switched at
233 m, past the band, 52.3).

**GPU by ring at low** (WebGPU 1280 × 720, 30 Hz cap, each run alone in a 10 G scope; ms, median and interquartile
spread of 5 interleaved repeats; "br" below the run's resolution). Town orbit (headroom, two rounds), before = 52.0:

| run | level0 | meshRings | pieces | coarseBricks | frame GPU | resolution |
|---|---|---|---|---|---|---|
| 52.0 ring A | 2.26 ± 1.03 | br (0.20) | br (0.59) | 3.37 ± 0.19 | — | 0.69 |
| 52.0 ring B | 2.34 ± 0.14 | 0.49 ± 0.44 | 0.89 ± 0.54 | 3.78 ± 0.21 | 9.07 | 0.37 |
| 52.8 round 0 | 2.32 ± 0.74 | 0.64 ± 0.51 | 0.95 ± 0.43 | 2.85 ± 0.07 | 10.66 | 0.37 |
| 52.8 round 1 | 1.92 ± 0.90 | br (0.05) | 0.65 ± 0.06 | 3.27 ± 0.26 | 12.20 | 0.32 |

The town orbit draws no plant or stamped model (`stamped`, `cover`, `fineBricks` absent), so 52 leaves its rings as they
were: the same within the spread. Round 0's edge (5 ballast units against round 1's 176 and 52.0's 88) while its GPU
measurement held 333 units: host noise. **By category** (two rounds): near 4.24 ± 0.48 / 3.66 ± 1.01, far 2.75 ± 1.06 /
3.69 ± 0.19, shadows 0.88 ± 0.23 / 0.78 ± 0.73, post 0.55 ± 0.24 / 0.62 ± 0.48, fluids br / 0.35 ± 0.24 ms (51b: near
4.25, far 3.11, shadows 1.83, post 1.13; 52.0: ≥ 3.94, ≥ 3.12, ≥ 1.49, ≥ 1.28). Near and far as before; shadows and post
read lower than both with nothing in 52 on their paths that I know of: not traced, a baseline difference (the host's load
was lower than at 52.0's runs).

Bench forest (light-shots `--gpu-by ring`, one measurement a camera; plants to the band's end at `propCellsLevel` 3):

| camera, tree | level0 | meshRings | coarseBricks | stamped (plants) | frame GPU | copies drawn |
|---|---|---|---|---|---|---|
| forest-inside, 20 m tree, 52.0 (cut at the ring) | 1.12 ± 0.14 | br | 0.92 ± 0.20 | 0.65 ± 0.12 | — | — |
| forest-inside, 20 m tree | 1.44 ± 0.28 | br (−0.17) | 0.74 ± 0.35 | 1.34 ± 0.28 | 9.27 | 159 (24 impostors), 98,598 triangles |
| forest-100m, 20 m tree | 3.39 ± 0.32 | br (0.16) | 2.73 ± 0.29 | 0.64 ± 0.55 | 9.23 | 103 (41 impostors), 45,342 |
| forest-inside, Basic Kit tree | 1.37 ± 0.14 | br (−0.31) | 1.06 ± 0.10 | 1.33 ± 0.07 | 9.26 | 391 |
| forest-100m, Basic Kit tree | 3.22 ± 0.21 | 0.32 ± 0.19 | 2.88 ± 0.10 | 0.73 ± 0.19 | 10.85 | 161 |

Plants drawn to the rings' end cost about 0.7 ms more than the cut at the ring inside the 20 m wood (1.34 against 0.65),
inside the spread of the frame's room. **Medium** (60 Hz, 7 G scope, one round; unverified on target hardware): level0
5.33 ± 0.85, meshRings 1.13 ± 0.58, pieces 1.73 ± 0.36, coarseBricks 4.17 ± 0.33, frame GPU 23.38 ms (past its 16.7 ms
cap); near's shares 65 / 14 / 21 % (low: 59 / 16 / 24 %), as 52.0's (whose medium run read the near rings under its
4.95 ms resolution). High not run.

**Pictures** (all opened; low, WebGPU 1280 × 720 at the cap; the forest from the light-shots runs above, the town from
`pictures --only L4,L5,L69,L28,L70,L71,L72,L25,L73,L11`; mean differences per pixel of 765):
- Forest, Basic Kit tree (`forest-kit/`: forest-ring = L57's camera, forest-inside, forest-100m, forest-300m). Sees:
  the kit's models to the band's end, dark-olive far cells up the slope; the same as 52.7's after takes. Wrong: none
  new. Sure: high.
- Forest, 20 m tree (`forest-tall/`). Sees: at the ring and inside, full conifer crowns of stippled cards (52.7's were
  near-bare trunks); at 100 m the rows as full conifers, the impostors from about 155 m as darker cones among them,
  pale mint far cells behind; at 300 m the pale far wood as 52.7. Wrong: the impostors read darker than the models
  (52.3's mismatch now the other way round); the far cells are still lighter than the models, a smaller step than
  52.7's. Sure: high.
- L69 (`cover-stand-cut`) and L28 (second angle). Sees: all 10 stamped props as models; 52.0's take had the west half
  missing (the neither band, gone since 52.2). L28 the stand a speck among far roofs (1.17 from 51b's). Sure: high.
- L70 (level-1 edge) and L71 (mesh rings' end): the same as 52.0's takes (0.68, 0.27): no seam at 128 m, the back rows
  as far-brick blobs past 192 m, the bench's floating room as before. Sure: high.
- L72 (cover edge) and L25: L72 as 52.0's (2.64); 52.6's take showed the right-hand houses with their windows (that run
  held more level-0 chunks), here they stand on level 1 without them; L25 as 52.6's after (1.61). Sure: medium.
- L73 (street's far end) and L11: as 52.5's (the pieces stippled out at 41–45 m). L4 as 51b's (0.20). Sure: medium.
Motion unverified. Staging: every bench placement undone by its run; the 3,070 region files byte-identical to 52.7's
`regions-before.sha` after each of the five runs; staging stopped; uncited takes deleted.

**The three looks.**
- *The 20 m tree's pale far crowns*: not the stamp's colour reading. The tree's leaves have their own texture (no shared
  atlas): opaque texels white, weighed by opacity, so the stamp's colour is the material's factor (linear 0.14, 0.27,
  0.12; sRGB about #688F61, a light sage) as the model's. The models read darker because their crowns had vanished:
  the mask, 45 % opaque, falls under the cutoff in its mips (D1300), leaving trunks and dark slivers. With the bench fix
  the models read sage and the step is smaller; what is left is lighting (a far cell's sunlit top and the haze against
  the cards' own shade). Sure: medium (inferred from the code and the takes; no colour was read off the far cells).
- *L5's softer left hillside*: not the run's order (L5 taken after L4 at 49 s equals 52.7's take alone: 0.57 in the
  hillside crop, both 1.9–2.3 from 51b's) and not the cover tint (52.7: the same with it off); 52.7's format-5 before on
  a5cc6b51 was the same, so it lies in the 20 code commits 5e20e6ac..a5cc6b51. Not bisected (a build and a format-5 far
  cache, about 26 min to rebuild, a take): for the close's read.
- *The 20 m tree's far levels losing their crown*: every level does (at low its level 0 draws to the band's end), the mipped
  mask (D1300);
  fixed in the bench asset as above.

### 52 close

**Review** (a fresh agent that built none of 52, read only, at 1936e953; its page
`~/.cache/thirdlight-phase52/work/52-close/review.md`). What was done to each finding (fixes in be2ccc1e):

- MUST M1 (a wide, low object vanishes between its height end and the load ring): **fixed.** `objectDrawEndM` takes a
  size, the stamped models' `nodeSize` and the copies' end (`GpuCopySet`, `metresPerSize`) read the box's largest
  extent. Test (`stamped-band`): a 1 × 1 × 40 m wall walked from the detail ring is whole at 120 m and to the band's last
  share, thinned over it, gone past it (by its height it ended at 78 m).
- SHOULD S1 (a stamped model's fade stalls in the Scene view): **fixed.** `StampedDrawCut.animating` (a presence word
  not done); `applyStampedCut` asks its host for a frame while it holds, and the frame's cut passes the adapter's
  `onChange`. Test by counts: none asked for when still; one at the flip; a host drawing each frame asked runs through the
  fade time (within a frame of 0.25 s), ends cut, and is asked for none after.
- SHOULD S2 (level 0 ignores a stamped model's own cull level): **kept**, the reason in the source and the design page
  (§3): level 0 draws no face for its cells, so its cull there opens a hole nearer the camera than a coarser chunk that
  keeps the model. §7.
- SHOULD S3 (the level cap not enforced): **fixed.** A set's selections hold at most `COPY_STATE_LEVELS` levels (its
  meshes past them are not drawn, the last kept level stands in), named once in Problems (`copy_levels_limit`, through
  the instance table's problem path as `copy_pool_limit`; the manual's debugging page); the pass clamps its target to
  the selection's levels and masks the state's level to its 5 bits. Tests: a 31-level chain is named once (a 30-level one
  not), its rows stop at level 29, its header says 30, the written state's WGSL is clamped and masked, every level packs
  without touching the other fields; through `InstanceOcclusion` one Problem line and nothing refused.
- SHOULD S4 (a second copy of the dither): **fixed.** The noise's three constants are one object read by
  `ditherThreshold` and its CPU twin `ditherThresholdAt` (the WGSL unchanged).
- SHOULD S5 (the "exactly one" test never crossed the swap edge): **done, and it found a defect, fixed.** A walk 96 m
  towards a stand of 20 m trees at 150–270 m and back, chunks resident as the streamer keeps them (read in the load ring
  by their centres, kept to the unload ring), a node drawn only over resident chunks, the cells' side read from what
  each field draws (the near field from `propCellsLevel` up, the far field where the cover does not hide it), both
  counted apart in the far cover's edge ring. Walking back, nodes held past the load ring carried trees past 192 m that
  the band's end had ended: 4–48 trees drawn by neither at x 48–32. The band's end at `propCellsLevel` 3 is now the unload
  ring and half a chunk's diagonal (§7): neither 0 and both 0 outside the edge ring at every step; `voxel-draw`'s and
  `plant-band`'s expectations moved with it (the plants' line drawn to the load ring, where its mask hands over).
- SHOULD S6 (the register lacked the tint call): the row added (`owner-decisions.md`, 2026-12-09, 52.6).
- SHOULD S7: both comments name the mask.
- NOTE N3: **fixed.** The plants' presence fades read the world's `fadeS` (`CopyDrawEnd.fadeS`, CPU flips and the GPU
  selection: one float more a selection, `SELECTION_F32` 33).
- NOTE N6: **fixed.** Intel: an HPG/HPC architecture is discrete, an LP one (Gen, Xe-LPG, Xe2-LPG) integrated; without
  one, an Arc card's model number (A770, B580, Pro A60) marks discrete; "Intel Arc Graphics" and "Arc 140V" integrated.
  Tests both ways; the manual's device rule.
- NOTEs N1, N2, N4, N5, N7–N9: left (the lead lists them under the roadmap's "noted for after").

**Found.** The band's end ring (S5 above), fixed here; no D-row. Not seen in a picture: a look at the rings' end walking
away is for the close's pictures. **Tests**: every touched file and the tests of every changed module (25 files, 143
tests, with `large-plants-km` and `prop-cut-band`), build and lint green; the check is the lead's.

**The four worse pictures (E12, E17, E18, L55), retaken alone at 30aa89fb.** Retakes in
`~/.cache/thirdlight-pictures/retake-52-*` (deleted by the lead after this record: disk) (the pack's PNGs kept; read.md's four blocks and its summary updated).
- **E17, E18 (D1301): real, not from 52's rendering.** The lake reads green in the retake too. With the cover tint
  switched off in a build (`retake-52-notint`) the same green: not the tint. 5e20e6ac draws it blue-teal
  (`retake-52-pre52`); bisected by E17 alone: 10223953 blue, e7050ff5 green (1567d67a, 91a0e394, 3d564cb3 green).
  e7050ff5 is 52.0b's device rule: the host's Intel graphics start the editor at low, and low's water has no scene copy,
  so the bed (the yard's grass) shows through the blend untinted where medium tints it toward the shallow colour
  (`fluid-shader.ts`). Verdicts `changed, expected`; D1301 open on low's look of shallow water over a coloured bed; no
  fix (§7).
- **L55 (D1302): real look, run to run.** The retake shows the same redder row (4 level-1 chunks). 9d7ea320 taken twice:
  0 chunks and one even glow, then 4 and the row; 1936e953: 5 and the row. The take, still streaming at 5 s, catches
  the mesh rings loaded or not; where they are, their roofs glow redder than the far palette's over dark walls (the
  near program glows by its texture's colour, the far palette by the mean: not traced further). Commits before
  9d7ea320 cannot be taken on staging (its far cache is format 6), so whether 52 makes the chunks load sooner is not
  known. Verdict `changed, worse`; D1302 open.
- **E12 (D1303): host load.** E6 and E27 (whose Play runs logged the stalls) retaken with E12: no `frame_stalled` in
  either Play, E12's Problems 1 (the retired-systems line). Verdict `as before`; D1303 closed (superseded: host load).
- Staging's region files byte-identical after every take (`regions-before.sha`); no code changed, so no build, lint or
  test beyond the takes' builds (the branch rebuilt at its head after the bisect).

### 52 after the deploy: the demo

Taken 2026-12-09 after production's restart released the demo (ownership `released`), on a fresh staging backend from
`phase-52` (f55bd8d9's code; `TL_STAGING_ROOT=work/52.0b/demo-root`), the demo registered, taken over, released and
unregistered by each run. Play, WebGPU, 1280 × 720, this host's Iris Xe (Alder Lake-P GT2), the weather held at `t` 0.
**The demo's own `environment.quality` is `low`**; medium is a play control (`--quality medium`), its frame times
unverified on target hardware. Each run alone in a 7G scope at the display cap.

**Bench fixes (scene-shots).** The camera lookup read a scene route that does not exist (the create's `createdId` is
used now; the failed first run left one camera object, deleted by its own `deleteEntity`); a camera kept after a
timeline's end loses to the game's higher-priority camera (each timeline now plays for `TIMELINE_LIMITS.duration`, the
latest play's camera winning); at most `TIMELINE_LIMITS.playing` (8) timelines play at once, so a run takes at most 8
cameras (refused above; the set taken in two runs, `--only`).

**The far cache (format 6).** Rebuilt across the first opens: the first two takes runs drew 0 far nodes (the files
written 21:17 and 21:21, about 19 minutes after the first open at 21:02, the demo's Play running meanwhile); from the
third open on, 537 nodes and 9,459 bricks at the start view. The takes below are from after it (the far field drawn).

**The frame at the start view** (`--measure`, 10 s of presented frames, the GPU by category and by ring, 5 repeats
each, median and spread):

| | low (30 Hz) | medium (60 Hz, unverified on target hardware) |
| --- | --- | --- |
| presented | 28.2 fps; median 35.8 ms, p10 8.9, p90 61.7, worst 83.2 | 20.7 fps; median 31.0 ms, p10 10.7, p90 106.1, worst 130.3 |
| GPU frame | 34.0 ms (resolution 0.86) | 48.0 ms (resolution 0.88) |
| near / far / shadows | 4.85 (2.73) / ≥ 2.29 (0.54) / 2.10 (1.61) | 5.53 (0.15) / below resolution / ≥ 2.86 (0.30) |
| lighting / post | absent / **≥ 22.78 (1.53)** | ≥ 2.72 (0.97) / **25.33 (0.20)** |
| plants | **≥ 24.0 (2.58)** | **≥ 31.17 (0.61)** |
| rings | level 0 4.74 (0.40), mesh rings, pieces, coarse bricks below resolution; stamped 12.76 (0.49), cover 11.95 (0.18) | stamped 38.69 (20.8), the rest below resolution (spreads 4 to 42 ms) |
| page thread | 9.5 ms a frame, 27 % busy: draw submit 7.6, culling 0.9 | |
| simulation | 16.4 ms a step, 25 % busy: gameplay blocks 5.5, voxel streaming 4.1, scripts 1.8, physics 1.5 | |
| drawn | 146 chunks (64 level 0, 82 level 1), 72 kit instances; plants 2,340 drawn of 10,713 | 306 chunks (228 / 78), far 1,244 nodes |

**The cause (D1304).** On this host, the floor GPU's class, the demo plays at 28 fps at low, not 3: GPU-bound just
over the cap, held by post (23 ms; the bench worlds' post at low is about 1 ms: 51b's 1.13, 53.0's 0.99) and the plants
(24 ms: stamped models 12.8, cover 12.0); the page and simulation threads are each about a quarter busy, so not
CPU-bound. Memory was not read. The owner's ~3 fps is not reproduced in Play; what was not measured: the editor's
Scene view, a play during the far cache's rebuild, and D1305's dropped pass (at low every play with the far field drawn
loses one render context's command buffer, so low's numbers are of a frame missing a pass). Why post costs twenty
times the bench worlds' is not traced.

**The takes** (`~/.cache/thirdlight-phase52/work/52.0/demo-baseline/`, 960 × 540 JPEG from 1280 × 720, `cameras.json`):

- `start`: Sees the ranger before the trailhead store, grass and dirt patches, forest both sides. Wrong: nothing seen.
  Sure: yes.
- `demo-cut-w`, `demo-cut-s` (30 m up): Sees the forest's trees as models to about 50 m on brown ground; past it a
  flat grey-green sheet with a grid of square dark holes, walled by grey far-field skirts, no trees on it; the far
  field's ground, bushes and (south) a blue lake beyond. Wrong: the sheet (D1305); no trees as cells past the cut.
  Sure: yes, the sheet; what it is (water, a ring drawn flat, a dropped pass): no.
- `demo-level1-w`, `demo-level1-sw` (20 m up): the same sheet at the level-1 edge, the far field past it continuous.
  Wrong: the sheet (D1305). Sure: yes.
- `demo-mesh-end-w`, `demo-mesh-end-s` (30 m up): the sheet fills the frame's middle; past the skirts the far field's
  plain, a sandy wash with bushes, hills and (south) the lake reading blue. Wrong: the sheet (D1305). Sure: yes.
- `demo-cover-w`, `demo-cover-s` (eye height): ferns and litter thinning toward the frame's middle, trunks with bark,
  grey skirts glimpsed between the trunks at the frame's left (west). Wrong: the skirts through the trees. Sure:
  mostly (the cover's end is hidden by trunks).
- `demo-trees-eye`: a stand of spruces and pines as models, ferns, the ground rising; Wrong: nothing seen. Sure: yes.
- `demo-trees-above` (25 m up): crowns as models; past them the same sheet and skirts. Wrong: the sheet (D1305).
  Sure: yes.

The first takes (no far field yet) drew continuous ground and trees to the crest in the same frames; their pictures were
deleted after the read (disk). **The demo after**: its 1,775 voxels region files byte-identical (sha256 before and
after); the bench cameras and timelines deleted by their own commands (none left: 30 objects in the start scene);
`content.json` and both scene files rewritten by the backend with the advanced revision (521 → 643; `scene-main.json`
at the first open, before any command); its far cache rebuilt to format 6 (119 MB). Staging stopped.
